/**
 * Edit mode on the AmberX shell (amberx-edit@1): flip it on, pick a piece of a screen, change it there; the change
 * shows at once and is saved as an asset change on axHub.
 *
 *   npx -y tsx framework/core/amberx-edit.test.ts
 *
 * Fails when:
 *   - a piece of an open app's screen (a menu, a menu item, a nav section, a nav entry, the layout, a section) cannot
 *     be picked and changed, or offers a change that does not work on it
 *   - a change does not show in the very next view of the app (no build, no restart)
 *   - a change is saved as anything but an asset@1 document the framework's own validator passes, or anywhere but one
 *     row in Postgres on axHub under the app's own owner (`apps/<app>`); the database is sent nothing but its own
 *     statements
 *   - a piece put back as it shipped leaves an asset, or an app with no change leaves a row
 *   - something on the edit bar is not a registered command with an address and words to say, or cannot be done by voice
 *   - anything changes while edit mode is off
 *   - one app's edit changes another app, or what was saved is not what a restarted shell draws
 *   - uninstalling an app leaves its row behind
 *
 * Postgres here is a stand-in that knows the statements of `AMBERX_SQL` this needs and refuses any other.
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import { APP_FRAME, appMenuId, appNavId, createAppRegistry, type AppManifest } from './amberx-apps';
import { AMBERX_DB_SCHEMA, AMBERX_SQL, DB_FRAME, createAmberxDb, type AmberxSql } from './amberx-db';
import { windowAddress } from './amberx-desktop';
import {
  APP_CONTAINER, APP_LAYOUT, EDIT_COMMANDS, EDIT_DOC, EDIT_EVENT, EDIT_FRAME, EDIT_TOGGLE_ADDRESS, NAV_SIDES,
  appEditView, createAppEdit, editAssetIds, editAssets, editBarAddress, editsEmpty, editsOfAssets, emptyEdits, parsePiece, pieceIds, sectionKey,
  type AppEditView, type EditAsset, type EditPiece,
} from './amberx-edit';
import { appSettingsOwner, createAppSettings } from './amberx-settings';
import { SHELL_STORE_OWNER, createAmberxShell, type AmberxShell } from './amberx-shell';
import type { PluginLoader, PluginNavEntry } from './amberx-plugin-loader';
import { validateAsset } from './validate';

/* eslint-disable @typescript-eslint/no-explicit-any */

// one async function: a .ts file with no module package around it may not await at the top
async function main() {
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/* ------------------------------------------------------------------ Postgres (a stand-in that knows only these statements) */

function postgres() {
  const settings = new Map<string, unknown>();
  const docs = new Map<string, unknown>();
  const sent: Array<{ name: string; owner: string }> = [];
  const names = new Map<string, string>(Object.entries(AMBERX_SQL).map(([k, v]) => [v, k]));
  const k = (...parts: unknown[]) => parts.map(String).join('\u0000');
  const of = (m: Map<string, unknown>, owner: unknown) => [...m.keys()].filter((x) => x.split('\u0000')[0] === owner).sort();
  const sql: AmberxSql = {
    async query(text: string, params: unknown[] = []) {
      if (AMBERX_DB_SCHEMA.includes(text)) return { rows: [] };
      const name = names.get(text);
      if (!name) throw new Error(`not a statement of ${DB_FRAME}: ${text}`);
      if (params.some((p) => p !== null && typeof p !== 'string')) throw new Error('every parameter is text');
      const [owner = '', a = '', b = ''] = params as string[];
      sent.push({ name, owner });
      switch (name) {
        case 'settingsAll': return { rows: of(settings, owner).map((x) => ({ key: x.split('\u0000')[1], value: settings.get(x) })) };
        case 'settingsReplace': { for (const x of of(settings, owner)) settings.delete(x); for (const [key, v] of Object.entries(JSON.parse(a))) settings.set(k(owner, key), v); return { rows: [] }; }
        case 'settingsClear': for (const x of of(settings, owner)) settings.delete(x); return { rows: [] };
        case 'docGet': return { rows: docs.has(k(owner, a)) ? [{ data: docs.get(k(owner, a)) }] : [] };
        case 'docPut': docs.set(k(owner, a), JSON.parse(b)); return { rows: [] };
        case 'docDelete': docs.delete(k(owner, a)); return { rows: [] };
        default: throw new Error(`edit mode has no business sending ${name}`);
      }
    },
  };
  return {
    sql, sent,
    /** every row of saved edits: [owner, name] (the shell's own docs, its apps and pins, are not edits) */
    docs: () => [...docs.keys()].sort().map((x) => x.split('\u0000')).filter((x) => x[1] === EDIT_DOC),
    /** the owner of every doc row that is not the shell's own */
    foreign: () => [...new Set([...docs.keys()].map((x) => x.split('\u0000')[0]!))].filter((o) => o !== SHELL_STORE_OWNER).sort(),
    doc: (owner: string, name: string) => docs.get(k(owner, name)) as any,
    settingsRows: () => settings.size,
  };
}

/* ------------------------------------------------------------------ a plugin loader stand-in: two plugins' commands and nav entries */

const NAV: PluginNavEntry[] = [
  { plugin: 'todo-list', app: 'todo', label: 'Lists', command: 'todo-list.open', address: `${windowAddress('todo')}/button:nav-lists` },
  { plugin: 'todo-list', app: 'todo', label: 'Archive', group: 'Tools', command: 'todo-list.archive', address: `${windowAddress('todo')}/button:nav-archive` },
  { plugin: 'todo-tags', app: 'todo', label: 'Tags', group: 'Tools', command: 'todo-tags.open', address: `${windowAddress('todo')}/button:nav-tags` },
  { plugin: 'todo-tags', app: 'todo', label: 'Export', group: 'Share', command: 'todo-tags.export', address: `${windowAddress('todo')}/button:nav-export` },
];
function loaderFor(shell: AmberxShell): PluginLoader {
  const loaded = new Map<string, { id: string; folder: string; label: string; version: string; app: string }>();
  const specs: Record<string, Array<{ id: string; label: string; group?: string }>> = {
    'todo-list': [{ id: 'open', label: 'Show the lists' }, { id: 'archive', label: 'Show the archive', group: 'Tools' }, { id: 'sort', label: 'Sort the lists', group: 'Tools' }],
    'todo-tags': [{ id: 'open', label: 'Show the tags', group: 'Tools' }, { id: 'export', label: 'Export everything', group: 'Share' }],
  };
  const good = { $axf: 'amberx-shell@1', ok: true } as const;
  return {
    frame: 'amberx-plugin-loader@1' as any,
    scan: async () => [],
    load: async (folder: string) => {
      const r = shell.install({ id: folder, label: folder, kind: 'plugin', app: 'todo', commands: (specs[folder] ?? []).map((c) => ({ ...c, run: () => ({ ran: `${folder}.${c.id}` }) })) });
      if (r.ok) loaded.set(folder, { id: folder, folder, label: folder, version: '1.0.0', app: 'todo' });
      return r;
    },
    unload: async (id: string) => { loaded.delete(id); return shell.uninstall(id); },
    uninstall: async (id: string) => { loaded.delete(id); return shell.uninstall(id); },
    plugins: () => [...loaded.values()],
    nav: (app?: string) => NAV.filter((n) => loaded.has(n.plugin) && (app === undefined || n.app === app)),
    leftovers: async (id: string) => ({ id, clean: true, loaded: false, installed: false, commands: [], nav: false, data: null }),
    idle: async () => {},
    dispose: () => {},
    ...({ good } as object),
  } as unknown as PluginLoader;
}

/* ------------------------------------------------------------------ a shell with two apps */

const pg = postgres();
const TODO: AppManifest = { $axf: APP_FRAME, id: 'todo', name: 'To Do', plugins: ['todo-list', 'todo-tags'] };
const NOTES: AppManifest = { $axf: APP_FRAME, id: 'notes', name: 'Notes', plugins: [] };

async function start() {
  const db = createAmberxDb({ sql: pg.sql });
  const shell = createAmberxShell({ db });
  const settings = createAppSettings({ shell });
  const registry = createAppRegistry({ shell, catalog: [TODO, NOTES], loader: loaderFor(shell) });
  const edit = createAppEdit({ shell, apps: registry, settings });
  return { shell, settings, registry, edit };
}
let { shell, registry, edit } = await start();
check('the apps install', (await registry.install(TODO)).ok && (await registry.install(NOTES)).ok);
const heard: any[] = [];
shell.on(`amberx.${EDIT_EVENT}`, (d) => heard.push(d));

const { parseAddress } = shell.engines.get('console-control');
const parses = (address: string) => { try { parseAddress(address); return true; } catch { return false; } };
const windows = async () => (await shell.workspace()).windows;
const viewOf = async (app: string) => (await edit.views(await windows())).apps[app] as AppEditView;
const piece = (v: AppEditView, id: string) => v.pieces.find((p) => p.id === id) as EditPiece;
const run = (id: string, args: Record<string, unknown> = {}) => shell.run(`amberx.${id}`, args);
const saved = (app: string): EditAsset[] => pg.doc(appSettingsOwner(app), EDIT_DOC)?.assets ?? [];
const menuIds = (v: AppEditView) => v.menu!.menus.map((m) => m.id);
const navIds = (v: AppEditView) => v.nav!.sections.map((s) => s.id);

await shell.run('amberx.open', { app: 'notes' });
await shell.run('amberx.open', { app: 'todo' });

/* ------------------------------------------------------------------ off: nothing can be tapped, nothing changes */

let v = await viewOf('todo');
const shippedMenus = menuIds(v);
const shippedNav = navIds(v);
check('edit mode starts off', edit.on() === false && (await edit.views(await windows())).on === false);
check('off: the screen is as the app shipped it, and no piece is offered', v.$axf === EDIT_FRAME && v.pieces.length === 0 && v.bar === null && v.picked === null && v.changed === false
  && same(v.layout.nav, APP_LAYOUT.nav) && v.layout.showMenubar === true && same(shippedMenus, ['app', 'share', 'tools', 'window']) && same(shippedNav, ['main', 'share', 'tools']), JSON.stringify([shippedMenus, shippedNav]));
const offTries = await Promise.all([
  run(EDIT_COMMANDS.collapse, { app: 'todo', piece: pieceIds.navSection('tools') }), run(EDIT_COMMANDS.later, { app: 'todo', piece: pieceIds.menu('app') }),
  run(EDIT_COMMANDS.rename, { app: 'todo', piece: pieceIds.menu('tools'), label: 'X' }), run(EDIT_COMMANDS.hide, { app: 'todo', piece: pieceIds.menu('tools') }),
  run(EDIT_COMMANDS.nav, { app: 'todo', side: 'right' }), run(EDIT_COMMANDS.menubar, { app: 'todo', show: false }), run(EDIT_COMMANDS.pick, { app: 'todo', piece: pieceIds.layout }),
]);
check('off: every change is refused and nothing is saved', offTries.every((r) => !r.ok && r.code === 'invalid' && /edit mode is off/i.test(r.message)) && pg.docs().length === 0);
const toggle = (await edit.views(await windows())).toggle;
check('the switch is a registered command with an address', toggle.command === `amberx.${EDIT_COMMANDS.on}` && toggle.on === false && toggle.address === EDIT_TOGGLE_ADDRESS && parses(toggle.address) && shell.commands().some((c) => c.id === toggle.command));

/* ------------------------------------------------------------------ on: every piece can be picked */

check('flipping it on is one command', (await run(EDIT_COMMANDS.on)).ok && edit.on() === true);
const views = await edit.views(await windows());
check('on: the switch now switches it off', views.on === true && views.toggle.on === true && views.toggle.command === `amberx.${EDIT_COMMANDS.off}`);
v = views.apps.todo!;
const kinds = new Set(v.pieces.map((p) => p.kind));
check('on: menus, menu items, nav sections, nav entries, the layout and the sections are all pieces', ['menu', 'menu-item', 'nav-section', 'nav-item', 'layout', 'section'].every((k) => kinds.has(k as any)), [...kinds].join(', '));
check('every menu and every item drawn has its piece', v.menu!.menus.every((m) => v.menuPieces[`${windowAddress('todo')}/button:menu-${m.id}`] === pieceIds.menu(m.id) && m.items.every((it) => v.menuPieces[it.address] === pieceIds.menuItem(m.id, it.id))));
check('every nav section and entry drawn names its piece', v.nav!.sections.every((s) => s.piece === pieceIds.navSection(s.id) && s.items.every((it) => it.piece === pieceIds.navItem(s.id, it.id) && !!piece(v, it.piece))));
check('every piece has a name, an address console-control takes and the asset its change is saved in', v.pieces.every((p) => p.name && p.label && parses(p.address) && !!parsePiece(p.id) && ['layout', 'app-menu', 'nav-menu', 'container'].includes(p.asset.type) && validateAsset({ $axf: 'asset@1', type: p.asset.type, id: p.asset.id, name: 'x', version: '1.0.0', data: {} }).errors.every((e) => !/"id"/.test(e))),
  v.pieces.filter((p) => !parses(p.address)).map((p) => p.address).join(' '));
const ids = shell.commands().map((c) => c.id);
const everyAction = v.pieces.flatMap((p) => p.actions);
check('every change offered is a registered command with an address and words to say', everyAction.length > 20 && everyAction.every((a) => ids.includes(a.command) && parses(a.address) && a.label) && shell.commands().filter((c) => c.id.startsWith('amberx.edit.')).every((c) => c.phrases.length > 0 && parses(c.address) && c.group === 'Edit'));
check('every edit command is registered', Object.values(EDIT_COMMANDS).every((id) => ids.includes(`amberx.${id}`)));
check('a piece offers only what works on it', !piece(v, pieceIds.layout).actions.some((a) => ['collapse', 'rename', 'hide'].includes(a.id))
  && !piece(v, pieceIds.section('appearance')).actions.some((a) => a.id !== 'collapse')
  && !piece(v, pieceIds.menu(shippedMenus[0]!)).actions.some((a) => a.id === 'earlier') && piece(v, pieceIds.menu(shippedMenus[0]!)).actions.some((a) => a.id === 'later')
  && !piece(v, pieceIds.menu('window')).actions.some((a) => a.id === 'later' || a.id === 'collapse' || a.id === 'reset')
  && piece(v, pieceIds.navSection('tools')).actions.some((a) => a.id === 'collapse') && !piece(v, pieceIds.navSection('tools')).actions.some((a) => a.id === 'hide'));
check('with nothing picked the bar says to tap a piece', v.bar!.title === 'Edit mode' && /tap any piece/i.test(v.bar!.hint) && v.bar!.actions.length === 0 && v.bar!.resetAll === undefined && v.bar!.address === editBarAddress('todo') && parses(v.bar!.done.address) && v.bar!.done.command === `amberx.${EDIT_COMMANDS.off}`);

let r = await run(EDIT_COMMANDS.pick, { app: 'todo', piece: pieceIds.navSection('tools') });
v = await viewOf('todo');
check('tapping a piece picks it, and the bar shows its changes', r.ok && v.picked === pieceIds.navSection('tools') && v.bar!.title === 'Editing: Tools section' && same(v.bar!.actions.map((a) => a.id), ['collapse', 'earlier', 'rename']), JSON.stringify(v.bar));
check('picking saves nothing', pg.docs().length === 0 && heard.length === 0);
check('a piece that is not there is not picked', !(await run(EDIT_COMMANDS.pick, { app: 'todo', piece: 'nav-section:nope' })).ok && !(await run(EDIT_COMMANDS.pick, { app: 'todo', name: 'nothing like it' })).ok && (await viewOf('todo')).picked === pieceIds.navSection('tools'));

/* ------------------------------------------------------------------ make a row collapse */

r = await run(EDIT_COMMANDS.collapse, { app: 'todo' });
v = await viewOf('todo');
check('the picked nav section collapses, and it shows at once', r.ok && (r as any).edit.nav.sections.find((s: any) => s.id === 'tools').collapsed === true && v.nav!.sections.find((s) => s.id === 'tools')!.collapsed === true && piece(v, pieceIds.navSection('tools')).changed);
check('it is saved as a nav-menu asset the validator passes', saved('todo').length === 1 && saved('todo')[0]!.type === 'nav-menu' && saved('todo')[0]!.id === appNavId('todo') && saved('todo')[0]!.$axf === 'asset@1' && validateAsset(saved('todo')[0]).ok
  && same((saved('todo')[0]!.data.sections as any[]).find((s) => s.id === 'tools'), { id: 'tools', collapsed: true }), JSON.stringify(saved('todo')));
check('in one row in Postgres, under the app\'s own owner', same(pg.docs(), [[appSettingsOwner('todo'), EDIT_DOC]]) && pg.doc(appSettingsOwner('todo'), EDIT_DOC).$axf === EDIT_FRAME && pg.settingsRows() === 0);
check('everyone is told', heard.length === 1 && heard[0].app === 'todo' && heard[0].assets.length === 1);
check('a collapsed piece now offers Expand, and Put it back', same(piece(v, pieceIds.navSection('tools')).actions.map((a) => a.id), ['expand', 'earlier', 'rename', 'reset']) && !(await run(EDIT_COMMANDS.collapse, { app: 'todo', piece: pieceIds.navSection('tools') })).ok);

r = await run(EDIT_COMMANDS.collapse, { app: 'todo', piece: pieceIds.section('appearance') });
v = await viewOf('todo');
const boxId = editAssetIds('todo').container(sectionKey('appearance'));
check('a section of a screen collapses too, saved as a container asset', r.ok && v.sections.appearance!.collapsed === true && v.picked === pieceIds.section('appearance') && saved('todo').some((a) => a.type === 'container' && a.id === boxId && a.data.collapsible === true && a.data.collapsed === true && a.data.variant === APP_CONTAINER.variant && validateAsset(a).ok));
r = await run(EDIT_COMMANDS.expand, { app: 'todo' });
check('expanding it takes the asset away again', r.ok && (await viewOf('todo')).sections.appearance!.collapsed === false && !saved('todo').some((a) => a.type === 'container') && saved('todo').length === 1);

/* ------------------------------------------------------------------ move a layout */

r = await run(EDIT_COMMANDS.nav, { app: 'todo', side: 'right' });
v = await viewOf('todo');
const layoutAsset = () => saved('todo').find((a) => a.type === 'layout');
check('the navigation moves to the right, at once', r.ok && v.layout.nav === 'right' && v.picked === pieceIds.layout && piece(v, pieceIds.layout).actions.find((a) => a.id === 'nav-right')!.on === true);
check('saved as a layout asset the validator passes', layoutAsset()?.id === editAssetIds('todo').layout && layoutAsset()!.data.nav === 'right' && validateAsset(layoutAsset()).ok && layoutAsset()!.data.navWidth === APP_LAYOUT.navWidth, JSON.stringify(validateAsset(layoutAsset())));
check('every side the layout asset knows can be picked, and no other', same([...NAV_SIDES], ['left', 'right', 'top']) && (await run(EDIT_COMMANDS.nav, { app: 'todo', side: 'top' })).ok && (await viewOf('todo')).layout.nav === 'top' && !(await run(EDIT_COMMANDS.nav, { app: 'todo', side: 'bottom' })).ok && (await viewOf('todo')).layout.nav === 'top');
r = await run(EDIT_COMMANDS.menubar, { app: 'todo', show: false });
check('the menu bar hides and shows', r.ok && (await viewOf('todo')).layout.showMenubar === false && layoutAsset()!.data.showMenubar === false && validateAsset(layoutAsset()).ok && (await run(EDIT_COMMANDS.menubar, { app: 'todo', show: true })).ok && (await viewOf('todo')).layout.showMenubar === true);
r = await run(EDIT_COMMANDS.nav, { app: 'todo', side: 'left' });
check('back where it shipped, the layout asset is gone', r.ok && !layoutAsset() && (await viewOf('todo')).layout.nav === 'left' && !piece(await viewOf('todo'), pieceIds.layout).changed);

/* ------------------------------------------------------------------ move or change a menu */

r = await run(EDIT_COMMANDS.later, { app: 'todo', piece: pieceIds.menu('app') });
v = await viewOf('todo');
const menuAsset = () => saved('todo').find((a) => a.type === 'app-menu');
check('a menu moves right, at once', r.ok && same(menuIds(v), ['share', 'app', 'tools', 'window']), menuIds(v).join(' '));
check('saved as an app-menu asset the validator passes: the order and nothing else', menuAsset()?.id === appMenuId('todo') && validateAsset(menuAsset()).ok && same(menuAsset()!.data.menus, [{ id: 'share' }, { id: 'app' }, { id: 'tools' }, { id: 'window' }]), JSON.stringify(menuAsset()));
r = await run(EDIT_COMMANDS.earlier, { app: 'todo', piece: pieceIds.menu('app') });
check('moved back, the asset is gone: the shipped order says nothing', r.ok && !menuAsset() && same(menuIds(await viewOf('todo')), shippedMenus));
check('the first cannot go earlier, the last cannot go later', !(await run(EDIT_COMMANDS.earlier, { app: 'todo', piece: pieceIds.menu('app') })).ok && !(await run(EDIT_COMMANDS.later, { app: 'todo', piece: pieceIds.menu('window') })).ok);

r = await run(EDIT_COMMANDS.rename, { app: 'todo', piece: pieceIds.menu('tools'), label: '  Utilities ' });
v = await viewOf('todo');
check('a menu is renamed, at once', r.ok && v.menu!.menus.find((m) => m.id === 'tools')!.label === 'Utilities' && piece(v, pieceIds.menu('tools')).name === 'Utilities menu' && (menuAsset()!.data.menus as any[]).find((m) => m.id === 'tools').label === 'Utilities');
check('a name is 1 to 64 characters', !(await run(EDIT_COMMANDS.rename, { app: 'todo', piece: pieceIds.menu('tools'), label: '  ' })).ok && !(await run(EDIT_COMMANDS.rename, { app: 'todo', piece: pieceIds.menu('tools'), label: 'x'.repeat(65) })).ok);
const firstTool = v.menu!.menus.find((m) => m.id === 'tools')!.items[0]!;
const lastTool = v.menu!.menus.find((m) => m.id === 'tools')!.items.at(-1)!;
r = await run(EDIT_COMMANDS.later, { app: 'todo', piece: pieceIds.menuItem('tools', firstTool.id) });
v = await viewOf('todo');
check('a menu item moves down inside its menu', r.ok && v.menu!.menus.find((m) => m.id === 'tools')!.items[1]!.id === firstTool.id && validateAsset(menuAsset()).ok);
check('a moved item still runs its own command', v.menu!.menus.find((m) => m.id === 'tools')!.items[1]!.command === firstTool.command && same(v.menu!.menus.find((m) => m.id === 'tools')!.items[1]!.args, firstTool.args));
r = await run(EDIT_COMMANDS.hide, { app: 'todo', piece: pieceIds.menuItem('tools', lastTool.id) });
v = await viewOf('todo');
check('a menu item hides, and is offered back on the bar', r.ok && !v.menu!.menus.find((m) => m.id === 'tools')!.items.some((it) => it.id === lastTool.id) && v.picked === null
  && v.bar!.hidden.length === 1 && v.bar!.hidden[0]!.command === `amberx.${EDIT_COMMANDS.show}` && v.bar!.hidden[0]!.args.piece === pieceIds.menuItem('tools', lastTool.id) && parses(v.bar!.hidden[0]!.address));
check('what is hidden cannot be picked', !(await run(EDIT_COMMANDS.pick, { app: 'todo', piece: pieceIds.menuItem('tools', lastTool.id) })).ok);
r = await shell.run(v.bar!.hidden[0]!.command, v.bar!.hidden[0]!.args);
check('Show brings it back', r.ok && (await viewOf('todo')).menu!.menus.find((m) => m.id === 'tools')!.items.some((it) => it.id === lastTool.id) && (await viewOf('todo')).bar!.hidden.length === 0);
r = await run(EDIT_COMMANDS.hide, { app: 'todo', piece: pieceIds.menu('share') });
check('a whole menu hides', r.ok && !menuIds(await viewOf('todo')).includes('share') && (await viewOf('todo')).bar!.hidden.some((a) => a.args.piece === pieceIds.menu('share')));

r = await run(EDIT_COMMANDS.earlier, { app: 'todo', piece: pieceIds.navSection('tools') });
v = await viewOf('todo');
check('a nav section moves up', r.ok && same(navIds(v), ['main', 'tools', 'share']) && validateAsset(saved('todo').find((a) => a.type === 'nav-menu')).ok);
r = await run(EDIT_COMMANDS.rename, { app: 'todo', piece: pieceIds.navItem('tools', 'todo-tags-open'), label: 'Labels' });
v = await viewOf('todo');
check('a nav entry is renamed and still runs its command', r.ok && v.nav!.sections.find((s) => s.id === 'tools')!.items.find((it) => it.id === 'todo-tags-open')!.label === 'Labels' && v.nav!.sections.find((s) => s.id === 'tools')!.items.find((it) => it.id === 'todo-tags-open')!.command === 'todo-tags.open', JSON.stringify(r));
check('the collapsed section is still collapsed after all of that', v.nav!.sections.find((s) => s.id === 'tools')!.collapsed === true);

/* ------------------------------------------------------------------ one app's edits are its own */

const notesView = await viewOf('notes');
check('another app is untouched', notesView.changed === false && saved('notes').length === 0 && same(pg.docs().map((d) => d[0]), [appSettingsOwner('todo')]) && notesView.bar!.resetAll === undefined);
check('an app with no nav offers no nav change, and one with a menu bar its layout', notesView.nav !== null && notesView.nav.empty && !notesView.pieces.some((p) => p.kind === 'nav-item') && !!piece(notesView, pieceIds.layout));

/* ------------------------------------------------------------------ what was saved is what a restarted shell draws */

const before = await viewOf('todo');
const again = await start();
await again.registry.restore();
await again.shell.run('amberx.open', { app: 'todo' });
const after = (await again.edit.views((await again.shell.workspace()).windows)).apps.todo!;
check('a restarted shell starts with edit mode off', again.edit.on() === false && after.pieces.length === 0 && after.bar === null);
check('and draws every edit, from the row on axHub alone', after.changed && same(after.menu, before.menu) && same(after.nav, before.nav) && same(after.layout, before.layout) && same(after.sections, before.sections), `${JSON.stringify(after.nav)}\n     ${JSON.stringify(before.nav)}`);
check('the saved assets read back as the same edits', same(editAssets({ id: 'todo', label: 'To Do' }, editsOfAssets('todo', saved('todo'))), saved('todo')) && editsEmpty(editsOfAssets('todo', [{ nonsense: true }, null, 'x'])) && editsEmpty(editsOfAssets('notes', saved('todo'))));

/* ------------------------------------------------------------------ by voice */

const say = (text: string) => shell.voice(text);
check('"edit mode off" and "edit mode" flip it', (await say('edit mode off')).ok && edit.on() === false && shell.match('edit mode')?.command === `amberx.${EDIT_COMMANDS.on}` && (await say('Edit mode')).ok && edit.on() === true);
check('"what can i edit" lists the pieces', ((await say('what can i edit')) as any).pieces?.length > 8);
r = await say('edit the share section');
check('"edit the share section" picks it', r.ok && r.command === `amberx.${EDIT_COMMANDS.pick}` && (r as any).piece === pieceIds.navSection('share'), JSON.stringify(r).slice(0, 300));
r = await say('collapse it');
check('"collapse it" collapses the piece picked', r.ok && (await viewOf('todo')).nav!.sections.find((s) => s.id === 'share')!.collapsed === true);
r = await say('expand the share section');
check('"expand the share section" opens it again', r.ok && r.command === `amberx.${EDIT_COMMANDS.expand}` && (await viewOf('todo')).nav!.sections.find((s) => s.id === 'share')!.collapsed === false, JSON.stringify(r).slice(0, 300));
r = await say('put the navigation on the right');
check('"put the navigation on the right" moves the layout', r.ok && r.command === `amberx.${EDIT_COMMANDS.nav}` && (await viewOf('todo')).layout.nav === 'right');
r = await say('move the window menu left');
check('"move the window menu left" moves a menu', r.ok && r.command === `amberx.${EDIT_COMMANDS.earlier}` && menuIds(await viewOf('todo')).indexOf('window') === menuIds(before).indexOf('window') - 1, JSON.stringify(r).slice(0, 300));
r = await say('rename utilities menu to Tools');
check('"rename utilities menu to tools" renames it back, and the rename is forgotten', r.ok && (await viewOf('todo')).menu!.menus.find((m) => m.id === 'tools')!.label === 'Tools' && !piece(await viewOf('todo'), pieceIds.menu('tools')).changed);
r = await say('show the share menu');
check('"show the share menu" brings a hidden menu back', r.ok && r.command === `amberx.${EDIT_COMMANDS.show}` && menuIds(await viewOf('todo')).includes('share'), JSON.stringify(r).slice(0, 300));
r = await say('hide the menu bar');
check('"hide the menu bar" hides it; "show the menu bar" shows it', r.ok && r.command === `amberx.${EDIT_COMMANDS.menubar}` && (await viewOf('todo')).layout.showMenubar === false && (await say('show the menu bar')).ok && (await viewOf('todo')).layout.showMenubar === true);
check('the desktop\'s own words still mean the desktop', shell.match('hide notes')?.command === 'amberx.tile.hide' && shell.match('move notes first')?.command === 'amberx.tile.first' && shell.match('show the to do menu')?.command === 'todo.menu');

/* ------------------------------------------------------------------ put it back */

await run(EDIT_COMMANDS.pick, { app: 'todo', piece: pieceIds.navSection('tools') });
r = await say('put it back');
v = await viewOf('todo');
check('"put it back" puts the picked piece back as it shipped', r.ok && v.nav!.sections.find((s) => s.id === 'tools')!.collapsed === false && !piece(v, pieceIds.navSection('tools')).changed);
check('the bar offers a reset of everything once something is changed', v.bar!.resetAll?.command === `amberx.${EDIT_COMMANDS.resetAll}` && !!v.bar!.resetAll.confirm && parses(v.bar!.resetAll.address));
r = await say('reset the edits');
check('resetting everything is asked twice', r.ok && (r as any).needsConfirm === true && saved('todo').length > 0);
r = await say('confirm reset the edits');
v = await viewOf('todo');
check('confirmed, every piece is back as shipped', r.ok && !v.changed && same(menuIds(v), shippedMenus) && same(navIds(v), shippedNav) && v.layout.nav === 'left' && v.pieces.every((p) => !p.changed && !p.hidden));
check('and no row is left: an app with no change has none', pg.docs().length === 0 && same(await edit.assets('todo'), []));

/* ------------------------------------------------------------------ the pure view */

const pure = appEditView({ id: 'x', label: 'X' }, { nav: null, menu: null, sections: [] }, emptyEdits(), { on: true, picked: null });
check('an app with nothing to edit offers no piece', pure.pieces.length === 0 && pure.nav === null && pure.menu === null);
check('assets of no edits are none', same(editAssets({ id: 'x', label: 'X' }, emptyEdits()), []));

/* ------------------------------------------------------------------ uninstall leaves nothing */

await run(EDIT_COMMANDS.nav, { app: 'todo', side: 'top' });
await run(EDIT_COMMANDS.pick, { app: 'todo', piece: pieceIds.layout });
check('before the uninstall there is a row', pg.docs().length === 1 && (await edit.leftovers('todo')).clean === false);
check('the app uninstalls', (await registry.uninstall('todo')).ok);
await edit.idle();
const left = await edit.leftovers('todo');
check('uninstalling the app removes its edits', left.clean && left.saved === false && left.picked === false && pg.docs().length === 0, JSON.stringify(left));

/* ------------------------------------------------------------------ nothing but Postgres, and only its own statements */

check('nothing was saved anywhere but docs rows, and no app but the edited one ever had one', pg.sent.length > 20 && pg.sent.every((s) => /^(doc|settings)/.test(s.name)) && same(pg.foreign(), []) && pg.sent.filter((s) => s.name === 'docPut' && s.owner !== SHELL_STORE_OWNER).every((s) => s.owner === appSettingsOwner('todo')));
const bareShell = createAmberxShell();
const bareEdit = createAppEdit({ shell: bareShell });
bareShell.install({ id: 'solo', label: 'Solo', kind: 'app' });
await bareShell.run('amberx.open', { app: 'solo' });
await bareShell.run(`amberx.${EDIT_COMMANDS.on}`);
check('with no store on axHub edit mode still runs, and a change answers not_available', bareEdit.on() && (await bareEdit.view('solo'))?.changed === false && (await bareEdit.leftovers('solo')).saved === null && (await bareEdit.view('nobody')) === null);

edit.dispose(); again.edit.dispose(); bareEdit.dispose();
console.log(`${failed ? 'FAILED' : 'ok'}: amberx-edit ${passed} passed, ${failed} failed`);
if (failed) throw new Error(`${failed} check(s) failed`);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); (globalThis as any).process.exitCode = 1; });
