/**
 * App registration on the AmberX shell: an app is a manifest, and uninstalling leaves nothing (amberx-app@1).
 *
 *   npx -y tsx framework/core/amberx-apps.test.ts
 *
 * Fails when:
 *   - something that is not an app manifest (name, icon, plugins) is installed
 *   - installing a manifest does not give the app its desktop icon, its own window, its own nav, its own app menu and
 *     its voice commands, with nothing else written
 *   - an app's menu or nav holds anything that is not this app's, a dead entry, or a flat list where items group
 *   - a plugin that is missing, or that belongs elsewhere, breaks the install instead of being reported
 *   - an action cannot be done by voice (open, close, the menu, the nav, install, uninstall)
 *   - an uninstall runs without being confirmed, or leaves anything behind: the icon, the window, the pin, a command,
 *     a plugin, a saved row, the app's line in the saved list
 *   - the list of installed apps is kept anywhere but the shell's part of the store on axHub, or does not survive a
 *     restart (an uninstalled app coming back by itself included)
 *
 * Node is not needed: the store is the real data-store client, in memory.
 */
import {
  APPS_DOC, APP_COMMANDS, APP_FRAME, APP_MANIFEST_KEYS, appManifestProblems, appMenu, appMenuId, appNav, appNavId, createAppRegistry, installAddress,
  type AppManifest, type AppMenu,
} from './amberx-apps';
import { DESKTOP_DOC, DOCK_DOC, windowAddress } from './amberx-desktop';
import { SHELL_STORE_OWNER, createAmberxShell, type ShellStore } from './amberx-shell';
import { editFixedOf, pluginManifestProblems } from './amberx-plugin-contract';
import { PLUGIN_FRAME, createPluginLoader, type PluginFolder, type PluginManifest, type PluginModule, type PluginStore } from './amberx-plugin-loader';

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

/* ------------------------------------------------------------------ the store on axHub (the real client, in memory) */

const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `./data-store.${'mjs'}`);
const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
const asked = new Set<string>();
const store = (owner: string): PluginStore => { asked.add(owner); return ownerStore(data, owner); };
const keysOf = async (owner: string): Promise<string[]> => (await ownerStore(data, owner).list()).items.map((i: { path: string }) => i.path);
const shellDoc = (rel: string) => ownerStore(data, SHELL_STORE_OWNER).value(rel, null);

/* ------------------------------------------------------------------ an app and its plugins */

const NOTES: AppManifest = { $axf: APP_FRAME, id: 'notes', name: 'Notes', icon: 'layers', version: '1.0.0', description: 'Notes, kept on axHub.', plugins: ['notes-list', 'notes-tags', 'ghost', 'loner'] };
const TODO: AppManifest = { $axf: APP_FRAME, id: 'todo', name: 'To Do', plugins: [] };

const manifest = (m: Partial<PluginManifest> & { id: string }): PluginManifest => ({ $axf: PLUGIN_FRAME, label: m.id, version: '1.0.0', ...m });
const folders: PluginFolder[] = [
  {
    folder: 'notes-list',
    manifest: manifest({
      id: 'notes-list', label: 'Notes list', app: 'notes', nav: { label: 'All notes', command: 'show', icon: 'grid' },
      commands: [
        { id: 'show', label: 'Show the notes', phrases: ['show the notes', 'my notes'] },
        { id: 'add', label: 'Add a note', phrases: ['add a note *'] },
        { id: 'clear', label: 'Clear the notes', phrases: ['clear the notes'], group: 'Edit' },
      ],
      settings: [{ key: 'sort', label: 'Sort', type: 'choice', options: ['newest', 'oldest'], default: 'newest' }],
      tables: [{ id: 'notes', label: 'Notes' }],
    }),
    files: { 'index.ts': 'export const commands = {};\n' },
    load: (): PluginModule => ({
      commands: {
        show: async (_a, ctx) => ({ notes: await ctx.table('notes').rows() }),
        add: async (args, ctx) => { const id = `n${(await ctx.table('notes').rows()).length + 1}`; await ctx.table('notes').put(id, { text: args.words ?? '' }); return { id }; },
        clear: async (_a, ctx) => { for (const r of await ctx.table('notes').rows()) await ctx.table('notes').delete(r); return {}; },
      },
    }),
  },
  {
    folder: 'notes-tags',
    manifest: manifest({ id: 'notes-tags', label: 'Tags', app: 'notes', nav: { label: 'Tags', command: 'list', group: 'Organize' }, commands: [{ id: 'list', label: 'List the tags', group: 'Edit' }] }),
    files: { 'index.ts': 'export const commands = {};\n' },
    load: (): PluginModule => ({ commands: { list: () => ({ tags: [] }) } }),
  },
  // stands as an app of its own: no app's manifest gets it by naming it
  { folder: 'loner', manifest: manifest({ id: 'loner', label: 'Loner', commands: [{ id: 'go', label: 'Go alone' }] }), files: { 'index.ts': 'export const commands = {};\n' }, load: (): PluginModule => ({ commands: { go: () => 1 } }) },
];

/* ------------------------------------------------------------------ the manifest */

check('an app manifest holds a name, an icon and its plugins', same(appManifestProblems(NOTES), []) && same(appManifestProblems(TODO), []) && ['name', 'icon', 'plugins'].every((k) => (APP_MANIFEST_KEYS as readonly string[]).includes(k)));
const wrong: Array<[string, unknown]> = [
  ['not an object', 'notes'], ['no frame', { ...NOTES, $axf: 'amberx-plugin@1' }], ['no name', { ...NOTES, name: ' ' }], ['a bad id', { ...NOTES, id: 'Notes App' }],
  ['the shell\'s id', { ...NOTES, id: 'amberx' }], ['no plugins list', { $axf: APP_FRAME, id: 'x', name: 'X' }], ['a plugin twice', { ...NOTES, plugins: ['a', 'a'] }],
  ['itself as a plugin', { ...NOTES, plugins: ['notes'] }], ['a key the contract does not name', { ...NOTES, commands: [] }], ['a bad icon', { ...NOTES, icon: '<svg>' }],
];
for (const [name, m] of wrong) check(`a manifest with ${name} is refused`, appManifestProblems(m).length > 0);

// edit mode: the pieces that may not be moved, read the same as a plugin's manifest reads them
check('an app manifest without "edit" is fine, and fixes nothing', !('edit' in NOTES) && same(appManifestProblems(NOTES), []) && same(editFixedOf(NOTES), []));
const FIXED = { ...NOTES, edit: { fixed: [{ piece: 'id', reason: 'why' }] } };
check('an app manifest with a fixed piece and its reason is accepted, and the list is read back', same(appManifestProblems(FIXED), []) && same(editFixedOf(FIXED), [{ piece: 'id', reason: 'why' }]) && (APP_MANIFEST_KEYS as readonly string[]).includes('edit'), JSON.stringify(appManifestProblems(FIXED)));
const unreasoned = appManifestProblems({ ...NOTES, edit: { fixed: [{ piece: 'record-button' }] } });
check('an app\'s piece without a reason is refused in plain words: it names the piece and says a reason is needed', unreasoned.length === 1 && unreasoned[0]!.includes('"record-button"') && /needs a reason/.test(unreasoned[0]!), JSON.stringify(unreasoned));
const sameWords = (edit: unknown) => same(appManifestProblems({ ...NOTES, edit }), pluginManifestProblems({ $axf: PLUGIN_FRAME, id: 'p', label: 'P', version: '1.0.0', edit }));
check('an app and a plugin refuse the same edit with the same words', [{ fixed: [{ piece: 'a' }] }, { fixed: 'a' }, { locked: [] }, [], { fixed: [{ piece: 'a b', reason: 'x' }] }, { fixed: [{ piece: 'a', reason: 'x' }, { piece: 'a', reason: 'y' }] }].every((e) => sameWords(e) && appManifestProblems({ ...NOTES, edit: e }).length > 0));

/* ------------------------------------------------------------------ install: everything comes with the manifest */

const shell = createAmberxShell({ store });
const loader = createPluginLoader({ shell, source: () => folders, store });
const registry = createAppRegistry({ shell, loader, store, catalog: [NOTES, TODO, { nonsense: true }] });
const before = shell.commands().map((c) => c.id);
check('the registry adds the shell\'s own commands for apps, with addresses and words to say', ['amberx.app.install', 'amberx.app.available'].every((id) => { const c = shell.commands().find((x) => x.id === id); return !!c && c.owner === 'amberx' && c.address.startsWith('view:amberx-desktop/') && c.phrases.length > 0; }));
check('a second registry on one shell is refused, not doubled', (() => { try { createAppRegistry({ shell }); return false; } catch { return true; } })());
check('before anything is installed the host\'s manifests are on offer, a wrong one never', same(registry.available().map((m) => m.id), ['notes', 'todo']) && registry.apps().length === 0);

for (const [name, m] of wrong.slice(0, 3)) check(`installing ${name} is refused and adds nothing`, (await registry.install(m)).ok === false && same(shell.commands().map((c) => c.id), before));

const inst = await registry.install(NOTES);
check('installing a manifest works', inst.ok === true && inst.app === 'notes' && inst.saved === true, JSON.stringify(inst));
const desk = await shell.desktop();
check('it gets its desktop icon', same(desk.tiles.map((t) => [t.id, t.label, t.icon]), [['notes', 'Notes', 'layers']]));
check('its plugins are loaded with it, and only the ones that name it', same(registry.apps()[0]!.loaded, ['notes-list', 'notes-tags']) && !shell.apps().some((a) => a.id === 'loner'));
check('a plugin that is not there, or belongs elsewhere, is reported and breaks nothing', same(((inst as any).missing as any[]).map((m) => [m.plugin, m.code]), [['ghost', 'not_available'], ['loner', 'invalid']]));

const opened = await shell.voice('notes');
const work = await shell.workspace();
check('saying its name opens it in its own window', opened.ok === true && opened.command === 'notes.open' && same(work.windows.map((w) => [w.app, w.label, w.focused]), [['notes', 'Notes', true]]), JSON.stringify(opened));

const nav = registry.nav('notes')!;
check('it has its own nav: its plugins\' entries, the grouped ones in sections', nav.id === appNavId('notes') && nav.id === 'default-notes-nav' && same(nav.sections.map((s) => [s.label ?? null, s.items.map((i) => i.label)]), [[null, ['All notes']], ['Organize', ['Tags']]]), JSON.stringify(nav));
check('every nav entry runs a registered command of the app\'s own plugins', nav.sections.flatMap((s) => s.items).every((i) => shell.commands(i.plugin).some((c) => c.id === i.command && c.address === i.address)));

const menu = registry.menu('notes', { pinned: false, maximized: false })!;
const labels = (m: AppMenu) => m.menus.map((s) => [s.label, s.items.map((i) => i.label)]);
check('it has its own app menu, in submenus', menu.id === appMenuId('notes') && menu.id === 'default-notes-appmenu' && same(labels(menu), [
  ['Notes', ['Show the notes', 'Uninstall Notes']],
  ['Edit', ['Clear the notes', 'List the tags']],
  ['Settings', ['Notes list settings', 'Reset Notes list settings']],
  ['Window', ['Minimize', 'Maximize', 'Pin to the dock', 'Close']],
]), JSON.stringify(labels(menu)));
const items = menu.menus.flatMap((s) => s.items);
const known = new Map(shell.commands().map((c) => [c.id, c]));
check('every menu item is a registered command: no dead entry', items.every((i) => known.has(i.command)));
check('the menu holds only this app\'s: its plugins\' commands, its window and itself', items.every((i) => ['notes-list', 'notes-tags', 'notes'].includes(known.get(i.command)!.owner) || (known.get(i.command)!.owner === 'amberx' && i.args.app === 'notes')));
check('a command that needs words said after it is left to voice', !items.some((i) => i.command === 'notes-list.add' || i.command === 'notes-list.settings.set'));
check('every menu item has its own address inside the app\'s window', new Set(items.map((i) => i.address)).size === items.length && items.every((i) => i.address.startsWith(`${windowAddress('notes')}/button:menu-`)));
check('only the item that removes something asks first', same(items.filter((i) => i.confirm).map((i) => i.command), ['notes.uninstall']));
check('the menu follows the window: pinned and maximized', same(registry.menu('notes', { pinned: true, maximized: true })!.menus.at(-1)!.items.map((i) => [i.label, i.command]), [['Minimize', 'amberx.window.minimize'], ['Restore', 'amberx.window.maximize'], ['Unpin from the dock', 'amberx.unpin'], ['Close', 'amberx.window.close']]));
check('a port gets the nav and menu of every open window', same(Object.keys(registry.views(work.windows)), ['notes']) && same(registry.views(work.windows).notes!.menu, menu) && same(registry.views([]), {}));
check('an app with no plugins has an empty nav and a menu of itself and its window only', appNav('todo', []).empty && same(labels(appMenu(TODO, [], shell.commands())), [['Window', ['Minimize', 'Maximize', 'Pin to the dock', 'Close']]]));

/* ------------------------------------------------------------------ voice */

const byVoice = async (text: string) => { const r = await shell.voice(text); return [r.ok, r.command]; };
check('its commands are there by its name', same(shell.commands('notes').map((c) => c.id), Object.values(APP_COMMANDS).map((c) => `notes.${c}`).sort()) && shell.commands('notes').every((c) => c.phrases.length > 0 && c.address));
const spokenMenu = await shell.voice('notes menu');
check('"notes menu" answers the app menu', spokenMenu.ok === true && same((spokenMenu.menu as AppMenu).menus.map((m) => m.label), ['Notes', 'Edit', 'Settings', 'Window']));
const spokenNav = await shell.voice('where can i go in notes');
check('"where can i go in notes" answers the nav', spokenNav.ok === true && same(spokenNav.nav, nav));
check('its plugins answer by voice too', same(await byVoice('my notes'), [true, 'notes-list.show']) && same(await byVoice('add a note buy coffee milk'), [true, 'notes-list.add']) && (await keysOf('plugins/notes-list')).includes('tables/notes/n1.json'));
check('"close notes" closes its window, "open notes" brings it back', same(await byVoice('close notes'), [true, 'notes.close']) && (await shell.workspace()).windows.length === 0 && same(await byVoice('open notes'), [true, 'notes.open']) && (await shell.workspace()).windows.length === 1);
await shell.run('amberx.pin', { app: 'notes' });
await shell.run('amberx.tile.hide', { app: 'notes' });
await shell.run('amberx.tile.show', { app: 'notes' });

check('"what can i install" lists what is left', same((((await shell.voice('what can i install')) as any).available as any[]).map((a) => [a.id, a.address]), [['todo', installAddress('todo')]]));
const second = await shell.voice('install to do');
check('"install to do" installs the other app the host ships', second.ok === true && second.command === 'amberx.app.install' && same((await shell.desktop()).tiles.map((t) => t.id), ['notes', 'todo']) && registry.available().length === 0, JSON.stringify(second));
check('installing it twice is refused: one instance per app', (await registry.install(TODO)).ok === false && (await shell.run('amberx.app.install', { app: 'todo' })).ok === false);
check('an app nobody ships cannot be installed by name', (await shell.voice('install sandwiches')).ok === false);

/* ------------------------------------------------------------------ where the list is kept, and a restart */

const savedNow = (await shellDoc(APPS_DOC)) as { $axf: string; apps: AppManifest[] };
check('the list of installed apps is one row in the shell\'s part of the store on axHub', savedNow.$axf === APP_FRAME && same(savedNow.apps.map((m) => m.id), ['notes', 'todo']) && same(appManifestProblems(savedNow.apps[0]), []) && savedNow.apps[0]!.name === 'Notes' && same(savedNow.apps[0]!.plugins, NOTES.plugins), JSON.stringify(savedNow));
check('nothing is kept under any other owner', [...asked].every((o) => o === SHELL_STORE_OWNER || o === 'plugins/notes-list' || o === 'plugins/notes-tags' || o === 'plugins/loner'), [...asked].join(', '));

const restart = async () => {
  const s = createAmberxShell({ store });
  const l = createPluginLoader({ shell: s, source: () => folders, store });
  const r = createAppRegistry({ shell: s, loader: l, store, catalog: [NOTES, TODO] });
  return { s, l, r, said: await r.restore() };
};
const again = await restart();
check('after a restart the saved apps are back, with their plugins, commands and pin', again.said.ok === true && again.said.first === false && same(again.said.installed, ['notes', 'todo']) && same(again.r.apps().map((a) => [a.id, a.loaded]), [['notes', ['notes-list', 'notes-tags']], ['todo', []]])
  && (await again.s.workspace()).dock.some((d) => d.id === 'notes' && d.pinned) && (await again.s.voice('my notes')).ok === true, JSON.stringify(again.said));

/* ------------------------------------------------------------------ uninstall: all of it goes */

const asking = await shell.voice('uninstall notes');
check('"uninstall notes" asks first and removes nothing', asking.ok === true && asking.needsConfirm === true && shell.apps().some((a) => a.id === 'notes') && /confirm uninstall notes/i.test(String(asking.message)), JSON.stringify(asking));
const pressed = await shell.run('notes.uninstall', {});
check('a press without the confirm removes nothing either', pressed.ok === true && pressed.needsConfirm === true && (await registry.leftovers('notes')).installed);
const dirty = await registry.leftovers('notes');
check('while it is installed the leftovers say everything that is there', !dirty.clean && dirty.installed && dirty.tile && dirty.window && dirty.dock && dirty.saved === true && dirty.commands.length === 5 && same(dirty.plugins, ['notes-list', 'notes-tags']));

const gone = await shell.voice('confirm uninstall notes');
check('"confirm uninstall notes" uninstalls it', gone.ok === true && gone.command === 'notes.uninstall' && same(gone.removed, ['notes-list', 'notes-tags', 'notes']), JSON.stringify(gone));
const left = await registry.leftovers('notes');
check('nothing of it is left', left.clean && same(left, { id: 'notes', clean: true, installed: false, commands: [], tile: false, window: false, dock: false, saved: false, plugins: [] }), JSON.stringify(left));
check('its icon, window and pin are gone', !(await shell.desktop()).tiles.some((t) => t.id === 'notes') && (await shell.workspace()).windows.length === 0 && (await shell.workspace()).dock.length === 0);
check('every command of it and of its plugins is gone', !shell.commands().some((c) => ['notes', 'notes-list', 'notes-tags'].includes(c.owner)) && same(shell.commands().map((c) => c.id).filter((id) => !id.startsWith('todo.')), before));
check('its plugins are gone, and every row they saved', (await loader.leftovers('notes-list')).clean && (await loader.leftovers('notes-tags')).clean && same(await keysOf('plugins/notes-list'), []) && same(await keysOf('plugins/notes-tags'), []));
check('it left the saved list, the desktop arrangement and the dock', same(((await shellDoc(APPS_DOC)) as any).apps.map((m: AppManifest) => m.id), ['todo']) && !JSON.stringify(await shellDoc(DESKTOP_DOC)).includes('notes') && !JSON.stringify(await shellDoc(DOCK_DOC)).includes('notes'));
check('nothing answers to it any more, and nothing breaks', same(await byVoice('notes menu'), [false, undefined]) && (await shell.run('notes.open')).ok === false && (await shell.voice('my notes')).ok === false && (await shell.voice('list the apps')).ok === true);
check('it is on offer again', same(registry.available().map((m) => m.id), ['notes']));

const after = await restart();
check('an uninstalled app stays away after a restart', same((after.said as any).installed, ['todo']) && !after.s.apps().some((a) => a.id === 'notes') && same(after.r.available().map((m) => m.id), ['notes']));
const back = await shell.voice('install notes');
check('it can be installed again, and starts with nothing saved', back.ok === true && same(registry.apps().map((a) => a.id), ['notes', 'todo']) && same(await keysOf('plugins/notes-list'), []) && same(((await shell.voice('my notes')) as any).notes, []), JSON.stringify(back));

// the shell told directly: the registry still forgets it and the saved list follows
await shell.uninstall('todo');
await registry.idle();
check('an app the shell removed itself leaves the registry and the saved list too', same(registry.apps().map((a) => a.id), ['notes']) && same(((await shellDoc(APPS_DOC)) as any).apps.map((m: AppManifest) => m.id), ['notes']) && (await registry.leftovers('todo')).clean);

/* ------------------------------------------------------------------ a first start, and no store at all */

const freshData = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
const freshStore = (owner: string): ShellStore => ownerStore(freshData, owner);
const fresh = createAmberxShell({ store: freshStore });
const freshRegistry = createAppRegistry({ shell: fresh, store: freshStore, catalog: [TODO] });
const first = await freshRegistry.restore();
check('on a first start the host\'s apps are installed and written down', first.ok === true && first.first === true && same(first.installed, ['todo']) && first.saved === true && same(((await ownerStore(freshData, SHELL_STORE_OWNER).value(APPS_DOC, null)) as any).apps.map((m: AppManifest) => [m.id, m.name]), [['todo', 'To Do']]));
check('an app whose plugins are not there still installs and says which are missing', (await freshRegistry.install({ ...NOTES, plugins: ['notes-list'] })).ok === true && same(freshRegistry.apps().find((a) => a.id === 'notes')!.missing.map((m) => m.code), ['not_available']) && (await fresh.voice('open notes')).ok === true);

const bare = createAmberxShell();
const bareRegistry = createAppRegistry({ shell: bare, catalog: [TODO] });
const bareStart = await bareRegistry.restore();
check('with no store the apps still install, and nothing claims to be saved', bareStart.ok === true && same(bareStart.installed, ['todo']) && bareStart.saved === false && (await bare.voice('to do')).ok === true && (await bareRegistry.leftovers('todo')).saved === null);
const bareGone = await bare.voice('yes uninstall to do');
check('and uninstall the same way', bareGone.ok === true && (await bareRegistry.leftovers('todo')).clean && bare.apps().length === 0, JSON.stringify(bareGone));

// a store that fails: an app that cannot be written down is not installed
const broken = createAmberxShell();
const failing = (): ShellStore => ({ value: async () => null, set: async () => { throw new Error('postgres is away'); }, delete: async () => null });
const brokenRegistry = createAppRegistry({ shell: broken, store: failing });
const refused = await brokenRegistry.install(TODO);
check('an install that cannot be saved leaves nothing behind', refused.ok === false && refused.code === 'failed' && broken.apps().length === 0 && (await brokenRegistry.leftovers('todo')).installed === false && !broken.commands().some((c) => c.owner === 'todo'));

/* ------------------------------------------------------------------ an app with no icon: its plugins each have their own */

{
  // a desktop as it was before the app's icon went: the app in the tile order, hidden once, and pinned to the dock
  const oldData = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const oldStore = (owner: string): PluginStore => ownerStore(oldData, owner);
  const SUITE: AppManifest = { $axf: APP_FRAME, id: 'suite', name: 'Suite', icon: 'layers', plugins: ['suite-board', 'suite-log', 'suite-quiet'] };
  const page = (id: string) => ({ kind: 'page', screen: id, title: id, address: `view:amberx-desktop/panel:${id}`, blocks: [] });
  const suiteFolders: PluginFolder[] = [
    { folder: 'suite-board', manifest: manifest({ id: 'suite-board', label: 'Board', app: 'suite', desktop: true, nav: { label: 'Board', command: 'open' }, commands: [{ id: 'open', label: 'Open the board', phrases: ['board'] }, { id: 'screen', label: 'The board page', phrases: ['board page'] }] }),
      files: { 'index.ts': '' }, load: (): PluginModule => ({ commands: { open: () => ({}), screen: () => page('suite-board') } }) },
    // says nothing of the desktop: on by itself, because its app has no icon
    { folder: 'suite-log', manifest: manifest({ id: 'suite-log', label: 'Log', app: 'suite', nav: { label: 'Log', command: 'open' }, commands: [{ id: 'open', label: 'Open the log', phrases: ['log'] }, { id: 'screen', label: 'The log page', phrases: ['log page'] }] }),
      files: { 'index.ts': '' }, load: (): PluginModule => ({ commands: { open: () => ({}), screen: () => page('suite-log') } }) },
    // no page of its own: nothing to put on the desktop
    { folder: 'suite-quiet', manifest: manifest({ id: 'suite-quiet', label: 'Quiet', app: 'suite', commands: [{ id: 'ping', label: 'Ping', phrases: ['ping the suite'] }] }),
      files: { 'index.ts': '' }, load: (): PluginModule => ({ commands: { ping: () => ({}) } }) },
  ];
  const start = async (m: AppManifest) => {
    const sh = createAmberxShell({ store: oldStore });
    const ld = createPluginLoader({ shell: sh, source: () => suiteFolders, store: oldStore });
    const reg = createAppRegistry({ shell: sh, catalog: [m], loader: ld, store: oldStore });
    const r = await reg.restore();
    return { sh, reg, r };
  };
  const tilesOf = async (sh: ReturnType<typeof createAmberxShell>) => (await sh.desktop()).tiles.map((t) => t.id);

  const before = await start(SUITE);
  await before.sh.run('amberx.pin', { app: 'suite' });
  await before.sh.run('amberx.pin', { app: 'suite-board' });
  await before.sh.run('amberx.tile.first', { app: 'suite' });
  check('before: the app has its icon and its pin, and a plugin its own only where its manifest says so', before.r.ok === true && same(await tilesOf(before.sh), ['suite', 'suite-board']) && same((await before.sh.workspace()).dock.map((d) => d.id), ['suite', 'suite-board']));
  before.sh.dispose();

  check('a manifest may say desktop: false, and nothing else', appManifestProblems({ ...SUITE, desktop: false }).length === 0 && appManifestProblems({ ...SUITE, desktop: true }).length === 1 && appManifestProblems({ ...SUITE, desktop: 'no' }).length === 1);

  // the same saved desktop, started on the manifest that takes the icon away
  const NOICON: AppManifest = { ...SUITE, desktop: false };
  const { sh, reg, r } = await start(NOICON);
  check('the app is still installed, with its plugins', r.ok === true && same(r.installed, ['suite']) && r.first === false && sh.apps().some((a) => a.id === 'suite' && a.kind === 'app' && a.desktop === false) && same(reg.apps()[0]!.loaded.sort(), ['suite-board', 'suite-log', 'suite-quiet']));
  const desk = await sh.desktop();
  check('a desktop that had its icon has it no more, shown or hidden', !desk.tiles.some((t) => t.id === 'suite') && !desk.hidden.some((t) => t.id === 'suite'), JSON.stringify(desk));
  check('each of its plugins with a page has its own icon; one with no page has none', same(desk.tiles.map((t) => t.id), ['suite-board', 'suite-log']), JSON.stringify(desk.tiles));
  check('its pin is gone from the dock and the others stay', same((await sh.workspace()).dock.map((d) => d.id), ['suite-board']));
  const reset = await sh.voice('reset the desktop');
  check('putting the desktop back does not bring the icon back', reset.ok === true && same(await tilesOf(sh), ['suite-board', 'suite-log']));
  for (const [said, command] of [['show suite', 'amberx.tile.show'], ['pin suite', 'amberx.pin'], ['move suite to the front', 'amberx.tile.first'], ['put suite on the desktop', 'amberx.tile.show']] as const) {
    const no = await sh.voice(said);
    check(`"${said}" is refused and says where its screens are`, no.ok === false && no.command === command && no.code === 'not_available' && /no icon/.test(no.message) && /Board and Log each have their own/.test(no.message), JSON.stringify(no));
  }
  check('and nothing of that was saved', same(await tilesOf(sh), ['suite-board', 'suite-log']) && same((await sh.workspace()).dock.map((d) => d.id), ['suite-board']));
  await sh.run('amberx.pin', { app: 'suite-log' });
  const dockDoc = JSON.stringify(await ownerStore(oldData, SHELL_STORE_OWNER).value('dock.json', null));
  check('the next save of the dock drops the old pin for good', !dockDoc.includes('"suite"') && dockDoc.includes('suite-board') && dockDoc.includes('suite-log'), dockDoc);

  // every way in
  const top = async () => (await sh.workspace()).focused;
  const openOf = async () => (await sh.workspace()).windows.map((w) => w.app).sort();
  check('a plugin\'s icon opens it in its own window', (await sh.run('amberx.open', { app: 'suite-log' })).ok === true && (await top()) === 'suite-log');
  const navRun = await sh.voice('board');
  check('its nav command, by voice, opens the plugin\'s own window, not the app\'s', navRun.ok === true && navRun.command === 'suite-board.open' && (await top()) === 'suite-board' && same(await openOf(), ['suite-board', 'suite-log']), JSON.stringify(navRun));
  const byWho = await sh.run('suite-log.open', { by: 'pipeline' });
  check('a command that names who asked moves no window', byWho.ok === true && (await top()) === 'suite-board');
  const named = await sh.voice('open suite');
  check('"open suite" by voice still opens the app', named.ok === true && (await top()) === 'suite' && same(await openOf(), ['suite', 'suite-board', 'suite-log']), JSON.stringify(named));
  const work = await sh.workspace();
  check('while it is open it is in the dock, unpinned, so there is a way back to it', work.dock.some((d) => d.id === 'suite' && d.open && !d.pinned));
  const view = reg.views(work.windows).suite!;
  check('its window shows no plugin\'s page (each is in its own window)', reg.page('suite') === null && view.page === undefined);
  check('its window keeps the nav and the menu, without Pin to the dock', view.nav.sections.flatMap((x) => x.items).length === 2 && !JSON.stringify(view.menu).includes('amberx.pin') && JSON.stringify(view.menu).includes('amberx.window.close'));
  check('the app is still listed as an app', ((await sh.run('amberx.apps')) as any).apps.some((a: any) => a.id === 'suite'));

  // a new desktop: nothing saved before
  const newData = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const newStore = (owner: string): PluginStore => ownerStore(newData, owner);
  const sh2 = createAmberxShell({ store: newStore });
  const reg2 = createAppRegistry({ shell: sh2, catalog: [NOICON], loader: createPluginLoader({ shell: sh2, source: () => suiteFolders, store: newStore }), store: newStore });
  const first2 = await reg2.restore();
  check('a new desktop starts with the plugins\' icons and no icon or pin of the app', first2.ok === true && first2.first === true && same(await tilesOf(sh2), ['suite-board', 'suite-log']) && (await sh2.workspace()).dock.length === 0);
  check('a plugin\'s icon can still be taken off and put back by hand', (await sh2.voice('take log off the desktop')).ok === true && same(await tilesOf(sh2), ['suite-board']) && (await sh2.voice('put log back on the desktop')).ok === true && same(await tilesOf(sh2), ['suite-board', 'suite-log']));
  const gone = await sh2.voice('confirm uninstall suite');
  check('uninstalling it still removes everything', gone.ok === true && (await reg2.leftovers('suite')).clean && (await tilesOf(sh2)).length === 0, JSON.stringify(gone));
}

console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ amberx-app@1: ${passed} checks`);
if (failed) (globalThis as any).process.exit(1);
}

void main();
