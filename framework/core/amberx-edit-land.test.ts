/**
 * The selection matrix of edit mode (amberx-edit-landing@1): every logged tweak with a checkbox; pick any combination
 * and land just those pieces.
 *
 *   npx -y tsx framework/core/amberx-edit-land.test.ts
 *
 * Fails when:
 *   - a logged tweak is missing from the matrix, or a checkbox, a button or a spoken phrase is not a registered command
 *     with an address
 *   - a landing holds anything of a tweak that was not checked, or is not asset@1 documents the framework's own
 *     validator passes, named as files of the one folder a landing may write
 *   - a landing is asked anywhere but one row in Postgres on axHub under the app's own owner (`apps/<app>`), or the
 *     shell merges, writes a file or reaches git itself
 *   - a reset can be checked, a tweak on its way or landed can be checked again, or two landings of an app are asked
 *     at once
 *   - a landed tweak is not how the app ships in the next shell, or an edit cannot change it back
 *   - uninstalling an app leaves a landing behind
 *   - a landed asset in the repo (`apps/devconsole/assets`) is not a valid asset written exactly as a landing writes it:
 *     this is the check every landing's pull request passes in CI before it merges
 *
 * Postgres here is a stand-in that knows the statements of `AMBERX_SQL` this needs and refuses any other.
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import { APP_FRAME, createAppRegistry, type AppManifest } from './amberx-apps';
import { AMBERX_DB_SCHEMA, AMBERX_SQL, DB_FRAME, createAmberxDb, type AmberxSql } from './amberx-db';
import { standInWalls } from './amberx-db-standin';
import { windowAddress } from './amberx-desktop';
import { EDIT_COMMANDS, EDIT_DOC, createAppEdit, editAssetIds, pieceIds, sectionKey, type AppEditView, type EditAsset, type EditChange } from './amberx-edit';
import {
  LAND_COMMANDS, LAND_EVENT, LAND_FRAME, LAND_ID_RE, LAND_TABLE, LAND_TYPES, createEditLand, landAssets, landFilePath, landFileText, landingOf, landingPlan, matrixView, notLandable, sameAssets,
  type EditLanding, type MatrixView,
} from './amberx-edit-land';
import { appSettingsOwner, createAppSettings } from './amberx-settings';
import { SHELL_STORE_OWNER, createAmberxShell, type AmberxShell } from './amberx-shell';
import type { PluginLoader, PluginNavEntry } from './amberx-plugin-loader';
import { validateAsset } from './validate';

/* eslint-disable @typescript-eslint/no-explicit-any */

async function main() {
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const DIR = 'apps/devconsole/assets';

/* ------------------------------------------------------------------ Postgres (a stand-in that knows only these statements) */

const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().map((key) => [key, sorted((v as any)[key])])) : v;

function postgres() {
  const settings = new Map<string, unknown>();
  const docs = new Map<string, unknown>();
  const rows = new Map<string, unknown>();
  const names = new Map<string, string>(Object.entries(AMBERX_SQL).map(([k, v]) => [v, k]));
  const k = (...parts: unknown[]) => parts.map(String).join('\u0000');
  const of = (m: Map<string, unknown>, owner: unknown) => [...m.keys()].filter((x) => x.split('\u0000')[0] === owner).sort();
  const inner = {
    async query(text: string, params: unknown[] = []) {
      if (AMBERX_DB_SCHEMA.includes(text)) return { rows: [] };
      const name = names.get(text);
      if (!name) throw new Error(`not a statement of ${DB_FRAME}: ${text}`);
      if (params.some((p) => p !== null && typeof p !== 'string')) throw new Error('every parameter is text');
      const [owner = '', a = '', b = ''] = params as string[];
      switch (name) {
        case 'settingsAll': return { rows: of(settings, owner).map((x) => ({ key: x.split('\u0000')[1], value: settings.get(x) })) };
        case 'settingsReplace': { for (const x of of(settings, owner)) settings.delete(x); for (const [key, v] of Object.entries(JSON.parse(a))) settings.set(k(owner, key), v); return { rows: [] }; }
        case 'settingsClear': for (const x of of(settings, owner)) settings.delete(x); return { rows: [] };
        case 'docGet': return { rows: docs.has(k(owner, a)) ? [{ data: docs.get(k(owner, a)) }] : [] };
        case 'docPut': docs.set(k(owner, a), JSON.parse(b)); return { rows: [] };
        case 'docDelete': docs.delete(k(owner, a)); return { rows: [] };
        case 'docNames': return { rows: of(docs, owner).map((x) => ({ name: x.split('\u0000')[1] })) };
        case 'rowGet': return { rows: rows.has(k(owner, a, b)) ? [{ data: rows.get(k(owner, a, b)) }] : [] };
        // like jsonb, it keeps no key order: what is read back has its keys sorted
        case 'rowPut': rows.set(k(owner, a, b), sorted(JSON.parse(params[3] as string))); return { rows: [] };
        case 'rowDelete': rows.delete(k(owner, a, b)); return { rows: [] };
        case 'rowsOf': return { rows: of(rows, owner).map((x) => ({ tbl: x.split('\u0000')[1], id: x.split('\u0000')[2] })) };
        default: throw new Error(`the selection matrix has no business sending ${name}`);
      }
    },
  };
  const sql: AmberxSql = standInWalls(inner);
  return {
    sql,
    /** every landing row: [owner, table, id], in id order */
    landings: () => [...rows.keys()].sort().map((x) => x.split('\u0000')).filter((x) => x[1] === LAND_TABLE),
    /** every row that is not under one of these owners */
    foreign: (...owners: string[]) => [...rows.keys(), ...docs.keys()].map((x) => x.split('\u0000')[0]!).filter((o) => !owners.includes(o) && o !== SHELL_STORE_OWNER),
    landing: (owner: string, id: string) => rows.get(k(owner, LAND_TABLE, id)) as EditLanding,
    /** what the VPS's tick does: write back where a landing stands */
    mark: (owner: string, id: string, patch: Partial<EditLanding>) => { rows.set(k(owner, LAND_TABLE, id), { ...(rows.get(k(owner, LAND_TABLE, id)) as object), ...patch }); },
    doc: (owner: string, name: string) => docs.get(k(owner, name)) as any,
  };
}

/* ------------------------------------------------------------------ a plugin loader stand-in */

const NAV: PluginNavEntry[] = [
  { plugin: 'todo-list', app: 'todo', label: 'Lists', command: 'todo-list.open', address: `${windowAddress('todo')}/button:nav-lists` },
  { plugin: 'todo-list', app: 'todo', label: 'Archive', group: 'Tools', command: 'todo-list.archive', address: `${windowAddress('todo')}/button:nav-archive` },
  { plugin: 'todo-tags', app: 'todo', label: 'Tags', group: 'Tools', command: 'todo-tags.open', address: `${windowAddress('todo')}/button:nav-tags` },
  { plugin: 'todo-tags', app: 'todo', label: 'Export', group: 'Share', command: 'todo-tags.export', address: `${windowAddress('todo')}/button:nav-export` },
];
function loaderFor(shell: AmberxShell): PluginLoader {
  const loaded = new Set<string>();
  const specs: Record<string, Array<{ id: string; label: string; group?: string }>> = {
    'todo-list': [{ id: 'open', label: 'Show the lists' }, { id: 'archive', label: 'Show the archive', group: 'Tools' }, { id: 'sort', label: 'Sort the lists', group: 'Tools' }],
    'todo-tags': [{ id: 'open', label: 'Show the tags', group: 'Tools' }, { id: 'export', label: 'Export everything', group: 'Share' }],
  };
  return {
    frame: 'amberx-plugin-loader@1' as any,
    scan: async () => [],
    load: async (folder: string) => {
      const r = shell.install({ id: folder, label: folder, kind: 'plugin', app: 'todo', commands: (specs[folder] ?? []).map((c) => ({ ...c, run: () => ({ ran: `${folder}.${c.id}` }) })) });
      if (r.ok) loaded.add(folder);
      return r;
    },
    unload: async (id: string) => { loaded.delete(id); return shell.uninstall(id); },
    uninstall: async (id: string) => { loaded.delete(id); return shell.uninstall(id); },
    plugins: () => [...loaded].map((id) => ({ id, folder: id, label: id, version: '1.0.0', app: 'todo' })),
    nav: (app?: string) => NAV.filter((n) => loaded.has(n.plugin) && (app === undefined || n.app === app)),
    leftovers: async (id: string) => ({ id, clean: true, loaded: false, installed: false, commands: [], nav: false, data: null }),
    idle: async () => {},
    dispose: () => {},
  } as unknown as PluginLoader;
}

/* ------------------------------------------------------------------ a shell with an app, and some tweaks made in edit mode */

const TODO: AppManifest = { $axf: APP_FRAME, id: 'todo', name: 'To Do', plugins: ['todo-list', 'todo-tags'] };
const OWNER = appSettingsOwner('todo');
let tick = Date.UTC(2026, 11, 23, 6, 0, 0);
const now = () => new Date((tick += 1000));

async function start(pg: ReturnType<typeof postgres>, landed: EditAsset[] = []) {
  const shell = createAmberxShell({ db: createAmberxDb({ sql: pg.sql }) });
  const settings = createAppSettings({ shell });
  const registry = createAppRegistry({ shell, catalog: [TODO], loader: loaderFor(shell) });
  const edit = createAppEdit({ shell, apps: registry, settings, now, landed: () => landed });
  const land = createEditLand({ shell, edit, dir: DIR, host: () => 'sandbox.amberxai.com', now });
  const installed = await registry.install(TODO);
  await shell.run('amberx.open', { app: 'todo' });
  return { shell, registry, edit, land, installed };
}

const pg = postgres();
const { shell, registry, edit, land, installed } = await start(pg);
check('the app installs', installed.ok);
const run = (id: string, args: Record<string, unknown> = {}) => shell.run(`amberx.${id}`, args);
const heard: any[] = [];
shell.on(`amberx.${LAND_EVENT}`, (d) => heard.push(d));
const section = (await edit.base('todo'))!.sections[0];

await run(EDIT_COMMANDS.on);
const tweaks = [
  await run(EDIT_COMMANDS.rename, { app: 'todo', piece: pieceIds.navSection('tools'), label: 'Utilities' }),
  await run(EDIT_COMMANDS.hide, { app: 'todo', piece: pieceIds.menu('share') }),
  await run(EDIT_COMMANDS.nav, { app: 'todo', side: 'right' }),
  await run(EDIT_COMMANDS.collapse, { app: 'todo', piece: pieceIds.navSection('tools') }),
  await run(EDIT_COMMANDS.earlier, { app: 'todo', piece: pieceIds.menu('window') }),
  await run(EDIT_COMMANDS.rename, { app: 'todo', piece: pieceIds.menu('tools'), label: 'Kit' }),
  await run(EDIT_COMMANDS.reset, { app: 'todo', piece: pieceIds.menu('tools') }),
  ...(section ? [await run(EDIT_COMMANDS.collapse, { app: 'todo', piece: pieceIds.section(section.id) })] : []),
];
check('the tweaks are made and logged', tweaks.every((t) => t.ok && (t as any).change), JSON.stringify(tweaks.filter((t) => !t.ok)));
const logged = await edit.changes('todo');
const idOf = (change: string, n = 0) => logged.filter((c) => c.change === change).reverse()[n]!.id;

/* ------------------------------------------------------------------ the matrix: every logged tweak, a checkbox each */

const { parseAddress } = shell.engines.get('console-control');
const parses = (address: string) => { try { parseAddress(address); return true; } catch { return false; } };
const registered = new Map(shell.commands().map((c) => [c.id, c]));

check('the matrix is closed until it is asked for', (await land.views([{ app: 'todo' }])).apps.todo?.matrix === null && (await land.views([{ app: 'todo' }])).apps.todo?.toggle.command === `amberx.${LAND_COMMANDS.matrix}`);
const opened = await run(LAND_COMMANDS.matrix, { app: 'todo' });
let m = (opened as any).matrix as MatrixView;
check('the matrix lists every logged tweak, latest first, numbered', opened.ok && m.$axf === LAND_FRAME && m.open && same(m.rows.map((r) => r.id), logged.map((c) => c.id)) && same(m.rows.map((r) => r.n), logged.map((_c, i) => i + 1)) && m.rows.length === tweaks.length);
check('each row says what changed, on which screen and when', m.rows.every((r, i) => r.summary === logged[i]!.summary && r.screen === logged[i]!.screen.label && r.at === logged[i]!.at && r.state === 'logged'));
check('every tweak but a reset has a checkbox, unchecked', m.checked === 0 && m.rows.every((r) => (r.change === 'reset') === !r.landable && r.landable === !!r.toggle && !r.checked) && m.rows.some((r) => !r.landable && !!r.why));
check('every checkbox and button is a registered command with an address', [...m.rows.flatMap((r) => (r.toggle ? [r.toggle] : [])), m.bar.checkAll!, m.bar.close].every((a) => registered.has(a.command) && parses(a.address)) && parses(m.address) && parses(m.bar.address) && m.rows.every((r) => parses(r.address)),
  JSON.stringify(m.rows.map((r) => r.address).filter((a) => !parses(a)).slice(0, 2)));
check('every matrix command has an address and words to say', Object.values(LAND_COMMANDS).every((id) => { const c = registered.get(`amberx.${id}`); return !!c && parses(c.address) && c.phrases.length > 0; }));
check('the open matrix is in the views a port draws, with the button that closes it', (await land.views([{ app: 'todo' }])).apps.todo?.matrix?.rows.length === m.rows.length && (await land.views([{ app: 'todo' }])).apps.todo?.toggle.command === `amberx.${LAND_COMMANDS.close}`);
check('nothing to land yet: no Land button, nothing saved', !m.bar.land && !m.bar.uncheckAll && pg.landings().length === 0);

/* ------------------------------------------------------------------ checking: by press, by number, by what it did, all */

const rename = idOf('rename'); const navRight = idOf('nav'); const hide = idOf('hide'); const fold = idOf('collapse'); const move = idOf('earlier'); const reset = idOf('reset');
let r = await run(LAND_COMMANDS.check, { app: 'todo', change: rename });
check('a press checks one tweak', r.ok && (r as any).checked === 1 && same((r as any).changes, [rename]));
r = await run(LAND_COMMANDS.check, { app: 'todo', change: reset });
check('a reset cannot be checked', !r.ok && r.code === 'invalid' && notLandable({ change: 'reset' }) !== '' && notLandable({ change: 'rename' }) === '');
r = await run(LAND_COMMANDS.check, { app: 'todo', change: 'nope' });
check('a tweak that is not logged answers not_available', !r.ok && r.code === 'not_available');
const nOf = (id: string) => m.rows.find((x) => x.id === id)!.n;
let said = await shell.voice(`check number ${nOf(navRight)}`);
check('by voice: "check number N" checks the Nth row', said.ok && (said as any).checked === 2 && (said as any).changes.includes(navRight), JSON.stringify(said));
said = await shell.voice('check hid share menu');
check('by voice: a tweak is checked by what it did', said.ok && (said as any).changes.includes(hide), JSON.stringify(said).slice(0, 300));
said = await shell.voice('uncheck hid share menu');
check('by voice: and unchecked', said.ok && !(said as any).changes.includes(hide) && (said as any).checked === 2);
r = await run(LAND_COMMANDS.check, { app: 'todo', all: true });
check('check all checks every tweak that can be landed, never a reset', r.ok && (r as any).checked === m.rows.filter((x) => x.landable).length && !(r as any).changes.includes(reset));
r = await run(LAND_COMMANDS.uncheck, { app: 'todo', all: true });
check('uncheck all', r.ok && (r as any).checked === 0);
check('with nothing checked, Land is refused and nothing is saved', (await run(LAND_COMMANDS.land, { app: 'todo' })).code === 'invalid' && pg.landings().length === 0);

/* ------------------------------------------------------------------ land just the checked ones */

await run(LAND_COMMANDS.check, { app: 'todo', change: rename });
await run(LAND_COMMANDS.check, { app: 'todo', change: navRight });
m = (await land.matrix('todo'))!;
check('with boxes checked the bar offers Land for just those', m.checked === 2 && m.bar.land?.label === 'Land 2 changes' && registered.has(m.bar.land.command) && parses(m.bar.land.address) && !!m.bar.uncheckAll);
const before = JSON.stringify(pg.doc(OWNER, EDIT_DOC));
const asked = await run(LAND_COMMANDS.land, { app: 'todo' });
const rowIds = pg.landings();
const first = rowIds.length === 1 ? pg.landing(OWNER, rowIds[0]![2]!) : null;
check('Land asks for one landing: one row under the app\'s own owner on axHub', asked.ok && rowIds.length === 1 && rowIds[0]![0] === OWNER && !!first && landingOf(first)?.id === first.id && LAND_ID_RE.test(first.id) && first.state === 'asked' && first.app === 'todo' && first.from === 'sandbox.amberxai.com', JSON.stringify(asked).slice(0, 300));
check('nothing else is written: no row outside the app, the saved edits untouched', pg.foreign(OWNER).length === 0 && JSON.stringify(pg.doc(OWNER, EDIT_DOC)) === before, JSON.stringify(pg.foreign(OWNER)));
const ids = editAssetIds('todo');
const fileOf = (l: EditLanding, id: string) => l.files.find((f) => f.path.endsWith(`/${id}.json`));
const assetOf = (l: EditLanding, id: string) => { const f = fileOf(l, id); return f?.now ? (JSON.parse(f.now) as EditAsset) : null; };
check('the landing holds the picked tweaks, in the order they were made', !!first && same(first.changes.map((c) => c.id), [rename, navRight]) && first.skipped.length === 0 && first.title === 'To Do: land 2 edit-mode tweaks');
check('its files are only what the picks come to: the nav and the layout, never the menu that was not picked', !!first && same(first.files.map((f) => f.path).sort(), [landFilePath(DIR, { type: 'layout', id: ids.layout }), landFilePath(DIR, { type: 'nav-menu', id: ids.nav })].sort()) && first.files.every((f) => f.was === null && f.path.startsWith(`${DIR}/`)));
const navLanded = first ? assetOf(first, ids.nav) : null;
check('just those pieces: the rename is in, the collapse of the same section (not picked) is not', !!navLanded && same((navLanded.data as any).sections.find((x: any) => x.id === 'tools'), { id: 'tools', label: 'Utilities' }) && !(navLanded.data as any).sections.some((x: any) => 'collapsed' in x), JSON.stringify(navLanded?.data));
check('the layout says the nav on the right and nothing else changed', first ? (assetOf(first, ids.layout)?.data as any)?.nav === 'right' && (assetOf(first, ids.layout)?.data as any)?.showMenubar === true : false);
check('every file is an asset@1 document the framework\'s validator passes, written as a landing writes it', !!first && first.files.every((f) => { const a = JSON.parse(f.now!) as EditAsset; return validateAsset(a).ok && (LAND_TYPES as readonly string[]).includes(a.type) && landFileText(a) === f.now && f.path === landFilePath(DIR, a); }));
check('the landing is told, and the boxes are cleared', heard.length === 1 && heard[0].app === 'todo' && heard[0].landing === first?.id && heard[0].state === 'asked' && (await land.matrix('todo'))!.checked === 0);

m = (await land.matrix('todo'))!;
const rowOf = (id: string) => m.rows.find((x) => x.id === id)!;
check('the picked tweaks stand as asked and cannot be checked again; the others still can', rowOf(rename).state === 'asked' && !rowOf(rename).landable && rowOf(navRight).landing?.id === first?.id && rowOf(hide).state === 'logged' && rowOf(hide).landable);
check('a tweak on its way is refused a check', (await run(LAND_COMMANDS.check, { app: 'todo', change: rename })).code === 'invalid');
await run(LAND_COMMANDS.check, { app: 'todo', change: hide });
r = await run(LAND_COMMANDS.land, { app: 'todo' });
check('one landing of an app at a time', !r.ok && r.code === 'invalid' && pg.landings().length === 1 && !(await land.matrix('todo'))!.bar.land && !!(await land.matrix('todo'))!.bar.cancel);

/* ------------------------------------------------------------------ cancel, and ask again */

said = await shell.voice('cancel the landing');
check('by voice: a landing nobody started is cancelled', said.ok && pg.landing(OWNER, first!.id).state === 'cancelled' && heard.at(-1)?.state === 'cancelled', JSON.stringify(said).slice(0, 200));
m = (await land.matrix('todo'))!;
check('its tweaks can be checked again', rowOf(rename).state === 'logged' && rowOf(rename).landable);
check('with none waiting, cancel answers not_available', (await run(LAND_COMMANDS.cancel, { app: 'todo' })).code === 'not_available');
await run(LAND_COMMANDS.uncheck, { app: 'todo', all: true });
await run(LAND_COMMANDS.check, { app: 'todo', change: rename });
await run(LAND_COMMANDS.check, { app: 'todo', change: navRight });
said = await shell.voice('land them');
const second = pg.landing(OWNER, pg.landings().at(-1)![2]!);
check('by voice: "land them" lands the checked ones', said.ok && pg.landings().length === 2 && second.state === 'asked' && same(second.changes.map((c) => c.id), [rename, navRight]), JSON.stringify(said).slice(0, 300));

/* ------------------------------------------------------------------ the tick writes back: CI, then merged */

pg.mark(OWNER, second.id, { state: 'ci', pr: 1301, url: 'https://github.com/MossesX/AmberX-AXF/pull/1301', branch: `land/todo-${second.id}` });
m = (await land.matrix('todo'))!;
check('in CI: the rows say so with the pull request, and it can no longer be cancelled', rowOf(rename).state === 'ci' && rowOf(rename).landing?.pr === 1301 && m.landing?.state === 'ci' && /CI/.test(m.hint) && !m.bar.cancel && (await run(LAND_COMMANDS.cancel, { app: 'todo' })).code === 'invalid');
pg.mark(OWNER, second.id, { state: 'merged', sha: 'a'.repeat(40) });
m = (await land.matrix('todo'))!;
check('merged: the tweaks are landed and have no checkbox any more', rowOf(rename).state === 'merged' && !rowOf(rename).landable && rowOf(rename).why === 'It is landed.' && m.landing?.state === 'merged');
said = await shell.voice('did it land');
check('by voice: "did it land" says where the last landing stands', said.ok && /merged/.test(String((said as any).message)) && (said as any).landings.length === 2 && (said as any).landings[0].files.every((f: unknown) => typeof f === 'string'));

/* ------------------------------------------------------------------ the next landing builds on the merged one */

await run(LAND_COMMANDS.check, { app: 'todo', change: hide });
await run(LAND_COMMANDS.check, { app: 'todo', change: fold });
r = await run(LAND_COMMANDS.land, { app: 'todo' });
const third = pg.landing(OWNER, pg.landings().at(-1)![2]!);
check('a later landing starts from what was merged (this image predates it), byte for byte though Postgres keeps no key order', r.ok && same(third.base, second.landed) && third.landed.length === 3 && same(third.base, [fileOf(second, ids.layout)?.now, fileOf(second, ids.nav)?.now]) && sameAssets(landAssets(third.base), landAssets(second.landed)));
check('its files say what main holds now and what it will: the nav changes, the menu is new, the layout is left alone', fileOf(third, ids.nav)?.was === fileOf(second, ids.nav)?.now && fileOf(third, ids.menu)?.was === null && !fileOf(third, ids.layout)
  && same((assetOf(third, ids.nav)?.data as any).sections.find((x: any) => x.id === 'tools'), { id: 'tools', label: 'Utilities', collapsed: true }) && same((assetOf(third, ids.menu)?.data as any).menus.filter((x: any) => x.hidden).map((x: any) => x.id), ['share']), JSON.stringify(third.files.map((f) => f.path)));
pg.mark(OWNER, third.id, { state: 'failed', note: 'CI did not pass' });
m = (await land.matrix('todo'))!;
check('a failed landing says why, and its tweaks can be picked again', rowOf(hide).state === 'logged' && rowOf(hide).landable && /CI did not pass/.test(m.hint));

/* ------------------------------------------------------------------ the plan (pure) */

const raw = (await edit.base('todo', { raw: true }))!;
const app = { id: 'todo', label: 'To Do' };
const pick = (...list: string[]) => logged.filter((c) => list.includes(c.id));
const p1 = landingPlan({ app, raw, landed: [], picks: pick(move, reset), dir: DIR });
check('a move lands as the new order; a reset picked with it is left out and says why', p1.done.length === 1 && p1.skipped.length === 1 && p1.skipped[0]!.id === reset && p1.files.length === 1 && p1.files[0]!.path === landFilePath(DIR, { type: 'app-menu', id: ids.menu }));
check('the same picks always give the same files', same(landingPlan({ app, raw, landed: [], picks: pick(reset, move), dir: DIR }), p1));
const p2 = landingPlan({ app, raw, landed: landAssets(second.landed), picks: pick(rename), dir: DIR });
check('a tweak the app already ships comes to nothing', p2.files.length === 0 && p2.done.length === 0 && /already ships/.test(p2.skipped[0]!.why));
const gone: EditChange = { ...logged.find((c) => c.id === rename)!, piece: { id: pieceIds.navSection('nope'), kind: 'nav-section', name: 'Nope section', address: 'x' } };
check('a tweak of a piece the app no longer has is left out', landingPlan({ app, raw, landed: [], picks: [gone], dir: DIR }).skipped.length === 1);
if (section) {
  const foldSection = logged.find((c) => c.piece?.id === pieceIds.section(section.id))!;
  const p3 = landingPlan({ app, raw, landed: [], picks: [foldSection], dir: DIR });
  check('a collapsed settings section lands as its own container asset', p3.files.length === 1 && p3.files[0]!.path === landFilePath(DIR, { type: 'container', id: ids.container(sectionKey(section.id)) }) && (JSON.parse(p3.files[0]!.now!) as EditAsset).data.collapsed === true);
}
check('the matrix is the same for the same log, landings and boxes', same(matrixView({ app, changes: logged, landings: [], checked: new Set([rename]), open: true }), matrixView({ app, changes: logged, landings: [], checked: new Set([rename]), open: true })));
check('a row that is not a landing is not read as one', landingOf({ ...second, id: '../x' }) === null && landingOf({ ...second, state: 'done' }) === null && landingOf(null) === null);
let refused = false;
try { createEditLand({ shell: createAmberxShell({}), edit, dir: '../etc' }); } catch { refused = true; }
check('a landing folder outside the repo is refused', refused);

/* ------------------------------------------------------------------ a landed tweak is how the app ships */

const pg2 = postgres();
const next = await start(pg2, landAssets(second.landed));
const view = async (s: typeof next) => (await s.edit.view('todo')) as AppEditView;
let v = await view(next);
check('the next image ships the landed tweaks: the name and the side, with nothing edited and nothing saved', v.nav!.sections.find((s) => s.id === 'tools')?.label === 'Utilities' && v.layout.nav === 'right' && v.changed === false && pg2.doc(OWNER, EDIT_DOC) === undefined, JSON.stringify(v.layout));
check('what was not landed is not there: the Share menu shows, the section is open', v.menu!.menus.some((x) => x.id === 'share') && v.nav!.sections.find((s) => s.id === 'tools')?.collapsed === false);
const nrun = (id: string, args: Record<string, unknown> = {}) => next.shell.run(`amberx.${id}`, args);
await nrun(EDIT_COMMANDS.on);
r = await nrun(EDIT_COMMANDS.nav, { app: 'todo', side: 'left' });
v = await view(next);
check('an edit changes a landed piece back, saved as its own asset change', r.ok && v.layout.nav === 'left' && v.changed && (pg2.doc(OWNER, EDIT_DOC).assets as EditAsset[]).some((a) => a.type === 'layout' && a.data.nav === 'left'));
const again = createAppEdit({ shell: createAmberxShell({ db: createAmberxDb({ sql: pg2.sql }) }), landed: () => landAssets(second.landed) });
check('and it is read back the same against what ships', (await next.edit.edits('todo')).layout.nav === 'left' && same(await next.edit.assets('todo'), pg2.doc(OWNER, EDIT_DOC).assets));
again.dispose();
r = await nrun(EDIT_COMMANDS.reset, { app: 'todo', piece: pieceIds.layout });
v = await view(next);
check('put back, it is as the app ships now (the landed side), with no row', r.ok && v.layout.nav === 'right' && !v.changed && pg2.doc(OWNER, EDIT_DOC) === undefined);
r = await nrun(EDIT_COMMANDS.rename, { app: 'todo', piece: pieceIds.navSection('tools'), label: 'Utilities' });
check('the landed name is the shipped name: renaming to it is no change', r.ok && !(r as any).change && pg2.doc(OWNER, EDIT_DOC) === undefined);

const pg3 = postgres();
const folded = await start(pg3, landAssets(third.landed));
v = await view(folded);
check('a landed collapse and a landed hide ship too', v.nav!.sections.find((s) => s.id === 'tools')?.collapsed === true && !v.menu!.menus.some((x) => x.id === 'share') && !v.changed);
await folded.shell.run(`amberx.${EDIT_COMMANDS.on}`);
r = await folded.shell.run(`amberx.${EDIT_COMMANDS.expand}`, { app: 'todo', piece: pieceIds.navSection('tools') });
v = await view(folded);
check('a section that ships collapsed is opened again by an edit, and stays open', r.ok && v.nav!.sections.find((s) => s.id === 'tools')?.collapsed === false && v.changed && (await folded.edit.edits('todo')).nav.find((x) => x.id === 'tools')?.collapsed === false, JSON.stringify(await folded.edit.edits('todo')));
r = await folded.shell.run(`amberx.${EDIT_COMMANDS.collapse}`, { app: 'todo', piece: pieceIds.navSection('tools') });
check('collapsed again it is as shipped: no edit left', r.ok && !(await view(folded)).changed && pg3.doc(OWNER, EDIT_DOC) === undefined);
check('a landed asset that is not valid, or not this app\'s, never counts', (await start(postgres(), [{ ...landAssets(second.landed)[0]!, data: { nav: 'sideways' } } as EditAsset, { ...landAssets(second.landed)[0]!, id: 'default-other-layout' }])).edit.landed('todo').length === 0);

/* ------------------------------------------------------------------ uninstall leaves nothing */

check('before the uninstall the landings are there', (await land.leftovers('todo')).landings === 3 && (await land.leftovers('todo')).clean === false);
check('the app uninstalls', (await registry.uninstall('todo')).ok);
await land.idle();
const left = await land.leftovers('todo');
check('uninstalling the app removes its landings, its checked boxes and its open matrix', left.clean && left.landings === 0 && left.checked === 0 && !left.open && pg.landings().length === 0, JSON.stringify(left));
check('a matrix command about an app that is gone answers not_available', (await run(LAND_COMMANDS.matrix, { app: 'todo' })).code === 'not_available' && (await land.matrix('todo')) === null);

const bareShell = createAmberxShell({});
const bareEdit = createAppEdit({ shell: bareShell });
const bareLand = createEditLand({ shell: bareShell, edit: bareEdit, dir: DIR });
bareShell.install({ id: 'solo', label: 'Solo', kind: 'app' });
check('with no store on axHub the matrix is empty and nothing breaks', (await bareLand.matrix('solo'))?.rows.length === 0 && (await bareLand.leftovers('solo')).landings === null && same(await bareLand.landings('solo'), []));

/* ------------------------------------------------------------------ the landed assets in the repo: what CI checks on every landing */

const g = globalThis as any;
const fs = await import('node:' + 'fs');
const path = await import('node:' + 'path');
const url = await import('node:' + 'url');
const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '../..', DIR);
let files = 0;
if (fs.existsSync(root)) {
  for (const type of fs.readdirSync(root, { withFileTypes: true }) as any[]) {
    if (!type.isDirectory()) continue;
    check(`${DIR}/${type.name} is a folder of a type a landing writes`, (LAND_TYPES as readonly string[]).includes(type.name));
    for (const name of fs.readdirSync(path.join(root, type.name)) as string[]) {
      files++;
      const text = fs.readFileSync(path.join(root, type.name, name), 'utf8') as string;
      let a: EditAsset | null = null;
      try { a = JSON.parse(text) as EditAsset; } catch { a = null; }
      const v2 = a ? validateAsset(a) : { ok: false, errors: ['not JSON'] };
      check(`${DIR}/${type.name}/${name} is a valid ${type.name} asset, named as its file and written as a landing writes it`,
        !!a && v2.ok && a.type === type.name && `${a.id}.json` === name && /^default-[a-z0-9-]+$/.test(a.id) && landFileText(a) === text, (v2 as any).errors?.join('; ') ?? '');
    }
  }
}

edit.dispose(); land.dispose(); next.edit.dispose(); next.land.dispose(); folded.edit.dispose(); folded.land.dispose(); bareEdit.dispose(); bareLand.dispose();
console.log(`${failed ? 'FAILED' : 'ok'}: amberx-edit-land ${passed} passed, ${failed} failed (${files} landed asset file(s) in the repo checked)`);
if (failed) { g.process.exitCode = 1; throw new Error(`${failed} check(s) failed`); }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); (globalThis as any).process.exitCode = 1; });
