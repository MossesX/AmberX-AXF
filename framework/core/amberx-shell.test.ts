/**
 * The AmberX shell runs every engine, hands them out, and has one screen of its own (amberx-shell@1).
 *
 *   npx -y tsx framework/core/amberx-shell.test.ts
 *
 * Fails when:
 *   - an engine module in framework/core/engines is not run by the shell, or the shell lists one that is not there
 *     (the only ones left out are the modules a retired asset type owns, worked out from the archive engine)
 *   - the shell hands out anything but the framework's own engine modules (a copy)
 *   - the shell or the desktop loads an engine by itself instead of through the one registry
 *   - the shell has a screen besides the desktop, or a desktop action that is not a command with spoken phrases
 *   - a missing command, app or store breaks something instead of answering `not_available`
 *   - uninstalling an app leaves a command, a listener, a plugin, a desktop tile, a window or a dock pin of it behind
 *   - an app does not open in a window of the framework's windows engine, the dock does not show the pinned and the
 *     open apps, or the pins are kept as anything but a dock@1 snapshot in the store
 *   - the shell keeps data anywhere but the store it is given
 *
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework and has
 * no Node types.
 */
import {
  DESKTOP_COMMANDS, DESKTOP_DOC, DESKTOP_FRAME, DESKTOP_SCREEN, DOCK_DOC, DOCK_GROUP, WINDOW_MOVES, WINDOW_PLACES_DOC, WINDOW_SIZE, WORKSPACE_FRAME, arrangementProblems, desktopModel, dockAddress, findApp,
  moveTile, normalizeArrangement, pinApp, pinnedIds, screenSize, tileOrder, unpinApp, windowAddress, workspaceModel,
} from './amberx-desktop';
import { ENGINE_HOST, ENGINE_IDS, ENGINE_MODULES, ENGINES_DIR, EngineNotAvailable, engineCatalog, engineIdOfFile } from './amberx-engines';
import { SHELL_ID, SHELL_STORE_OWNER, WINDOW_PLACE_COMMAND, appSpecProblems, createAmberxShell, type ShellContext, type ShellStore } from './amberx-shell';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = (name: string): Promise<any> => import(/* @vite-ignore */ `node:${name}`);

// one async function: a .ts file with no module package around it may not await at the top
async function main() {
const fs = await node('fs');
const path = await node('path');
const url = await node('url');
const here = path.dirname(url.fileURLToPath(import.meta.url));

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/* ------------------------------------------------------------------ every engine, not a short list */

const files: string[] = fs.readdirSync(path.join(here, 'engines')).filter((f: string) => /\.(ts|mjs)$/.test(f) && !f.endsWith('.d.mts') && !/\.test\.(ts|mjs)$/.test(f)); // a test beside its engine is not an engine
const { retiredOwnerOf } = ENGINE_HOST.get('retired-assets-archive');
const retired = files.filter((f) => retiredOwnerOf(`${ENGINES_DIR}/${f}`));
const expected = files.filter((f) => !retired.includes(f)).map(engineIdOfFile).sort();

check('the engines folder was read', files.length > 50, `${files.length} modules found`);
check('every engine module in the folder is run by the shell', same(expected.filter((id) => !ENGINE_HOST.has(id)), []), `missing: ${expected.filter((id) => !ENGINE_HOST.has(id)).join(', ')}`);
check('the shell lists no engine that is not in the folder', same(ENGINE_IDS.filter((id) => !expected.includes(id)), []), `extra: ${ENGINE_IDS.filter((id) => !expected.includes(id)).join(', ')}`);
check('no engine a retired asset type owns is run', retired.every((f) => !ENGINE_HOST.has(engineIdOfFile(f))));
check('only retired modules are left out', files.length - retired.length === ENGINE_IDS.length, `${files.length} in the folder, ${retired.length} retired, ${ENGINE_IDS.length} run`);
check('engine ids are unique file names', new Set(expected).size === expected.length);

const hollow = engineCatalog().filter((e) => !e.exports.length).map((e) => e.id);
check('every engine loaded with something in it', same(hollow, []), `empty: ${hollow.join(', ')}`);

/* ------------------------------------------------------------------ the framework's engines, never a copy */

// The same loaded module: the same names, and every function and object in it the very same one (not an equal copy).
// A runner may load a module two ways (required or imported); the shell's must be one of the loader's own.
const requireHere = (await node('module')).createRequire(path.join(here, 'amberx-shell.test.ts'));
const names = (m: Record<string, unknown>) => Object.keys(m).filter((k) => k !== 'default' && k !== '__esModule').sort();
for (const f of files.filter((x) => !retired.includes(x))) {
  const id = engineIdOfFile(f);
  const spec = `./engines/${f.endsWith('.mjs') ? f : id}`;
  const mine = (ENGINE_HOST.find(id) ?? {}) as Record<string, unknown>;
  const loaded: Array<Record<string, unknown>> = [await import(/* @vite-ignore */ spec)];
  try { loaded.push(requireHere(spec)); } catch { /* a runner with no require for this module */ }
  const ok = loaded.some((direct) => same(names(direct), names(mine)) && names(direct).every((k) => mine[k] === direct[k]));
  check(`engine "${id}" is the framework's own module`, ok, `${names(mine).length} names handed out, ${names(loaded[0]!).length} in the module`);
}
check('get and find answer the same module', ENGINE_HOST.get('theme') === ENGINE_HOST.find('theme') && ENGINE_HOST.get('theme') === ENGINE_MODULES.theme && createAmberxShell().engines.get('theme') === ENGINE_MODULES.theme);
check('an unknown engine is not available', ENGINE_HOST.find('no-such-engine') === null && !ENGINE_HOST.has('no-such-engine'));
let thrown: unknown = null;
try { ENGINE_HOST.get('no-such-engine' as never); } catch (e) { thrown = e; }
check('asking for an unknown engine by get says not_available', thrown instanceof EngineNotAvailable && thrown.code === 'not_available');
check('providers finds who exports a name', ENGINE_HOST.providers('cleanPhrase').includes('console-control-voice'));
check('the engine host is frozen', Object.isFrozen(ENGINE_HOST) && Object.isFrozen(ENGINE_MODULES));

// the shell and the desktop load engines only through the registry
for (const f of ['amberx-shell.ts', 'amberx-desktop.ts']) {
  const text: string = fs.readFileSync(path.join(here, f), 'utf8');
  check(`${f} loads no engine by itself`, !/from\s+['"]\.\/engines\//.test(text) && !/import\(\s*['"`]\.\/engines\//.test(text));
  check(`${f} stores nothing itself`, !/\b(localStorage|sessionStorage|indexedDB|writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream)\b|document\s*\.\s*cookie/.test(text));
}
const registry: string = fs.readFileSync(path.join(here, 'amberx-engines.ts'), 'utf8');
check('the registry imports each engine once', (registry.match(/^import \* as \w+ from '\.\/engines\//gm) ?? []).length === ENGINE_IDS.length);

/* ------------------------------------------------------------------ a store on axHub (the real client, in memory) */

const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `./data-store.${'mjs'}`);
const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
const asked: string[] = [];
const store = (owner: string): ShellStore => { asked.push(owner); return ownerStore(data, owner); };

/* ------------------------------------------------------------------ the shell */

const shell = createAmberxShell({ store });
check('the shell hands out the one engine host', shell.engines === ENGINE_HOST);
check('the only screen of the shell is the desktop', same(shell.screens(), [DESKTOP_SCREEN]));
check('it starts on the desktop', same(shell.state(), { screen: DESKTOP_SCREEN, app: null, window: null }));
// (the desktop's own, the moves of a floating window, and the one a page keeps a window's place with)
check('every desktop action is a registered command', same(shell.commands(SHELL_ID).map((c) => c.id), [...DESKTOP_COMMANDS.map((c) => c.id), ...WINDOW_MOVES.map((c) => c.id), WINDOW_PLACE_COMMAND].sort()));
check('every command has an address and words to say', shell.commands().every((c) => c.address && c.phrases.length > 0));
const { parseAddress } = ENGINE_HOST.get('console-control');
check('every command address is a console-control@1 address', shell.commands().every((c) => { try { parseAddress(c.address); return true; } catch { return false; } }));
check('an empty desktop says so', (await shell.desktop()).empty === true);

const heard: string[] = [];
shell.on('app.installed', (d) => heard.push(`installed:${(d as { id: string }).id}`));
shell.on('app.uninstalled', (d) => heard.push(`uninstalled:${(d as { id: string }).id}`));
shell.on('app.opened', (d) => heard.push(`opened:${(d as { id: string }).id}`));

let notesCtx: ShellContext | null = null;
let notesStopped = 0;
const notesHeard: unknown[] = [];
const notes = shell.install({
  id: 'notes', label: 'Notes', icon: 'note',
  commands: [
    { id: 'add', label: 'Add a note', phrases: ['add a note *', 'new note'], run: async (args, ctx) => { await ctx.store.set('items/n1.json', { text: args.words ?? '' }); ctx.emit('added', { text: args.words ?? '' }); return { saved: true }; } },
    { id: 'count', label: 'Count my notes', run: () => 3 },
    { id: 'boom', label: 'Break', run: () => { throw new Error('it broke'); } },
  ],
  start(ctx) { notesCtx = ctx; ctx.on('files.changed', (d) => notesHeard.push(d)); },
  stop() { notesStopped++; },
});
check('an app installs', notes.ok === true && same((notes as any).commands, ['notes.add', 'notes.count', 'notes.boom']), JSON.stringify(notes));
check('the app got the shell\'s engines, not a copy', notesCtx !== null && (notesCtx as ShellContext).engines === ENGINE_HOST && (notesCtx as ShellContext).engines.get('skin-rules') === ENGINE_MODULES['skin-rules']);
check('installing it again is refused', shell.install({ id: 'notes', label: 'Notes' }).ok === false);
check('nobody takes the shell\'s id', shell.install({ id: SHELL_ID, label: 'Fake' }).ok === false);
check('a bad app is refused with the reason', appSpecProblems({ id: 'Bad Id', label: '' }).length === 2);
check('a plugin of a missing app is not available', (shell.install({ id: 'orphan', label: 'Orphan', kind: 'plugin', app: 'nope' }) as any).code === 'not_available');
check('a refused install leaves nothing', shell.apps().length === 1 && shell.commands('orphan').length === 0);

const files2 = shell.install({
  id: 'files', label: 'Files',
  commands: [{ id: 'touch', label: 'Touch a file', run: (_a, ctx) => { ctx.emit('changed', { n: 1 }); return {}; } }],
});
const tags = shell.install({ id: 'notes-tags', label: 'Note tags', kind: 'plugin', app: 'notes', commands: [{ id: 'list', label: 'List the tags', run: () => ({ tags: [] }) }] });
check('a second app and a plugin install', files2.ok && tags.ok);
check('a command with no phrases is said by its label', same(shell.commands('notes').find((c) => c.id === 'notes.count')?.phrases, ['count my notes']));
check('a bad address fails the whole install', shell.install({ id: 'bad', label: 'Bad', commands: [{ id: 'ok', label: 'Fine', run: () => 1 }, { id: 'x', label: 'X', address: 'nonsense:::', run: () => 1 }] }).ok === false && shell.commands('bad').length === 0 && !shell.apps().some((a) => a.id === 'bad'));

// the desktop: a tile per app, none for a plugin
let desk = await shell.desktop();
check('the desktop has a tile per app and none per plugin', same(desk.tiles.map((t) => t.id), ['files', 'notes']), JSON.stringify(desk.tiles));
check('a tile carries its command and address', desk.tiles[0]?.command === 'amberx.open' && desk.tiles[0]?.address === 'view:amberx-desktop/button:files');

// commands: run, not available, a failure that breaks nothing
const count = await shell.run('notes.count');
check('a command runs', count.ok === true && (count as any).value === 3);
const missing = await shell.run('gone.anything');
check('a missing command answers not_available', missing.ok === false && missing.code === 'not_available');
const boom = await shell.run('notes.boom');
check('a failing command answers failed and breaks nothing', boom.ok === false && boom.code === 'failed' && (await shell.run('notes.count')).ok === true);

// apps talk through commands and events only
await shell.run('files.touch');
check('an app hears another app\'s event', same(notesHeard, [{ n: 1 }]));
check('an app runs another app\'s command through the shell', (await (notesCtx as unknown as ShellContext).run('files.touch')).ok === true && notesHeard.length === 2);

// voice
check('voice: an exact phrase beats a pattern', same(shell.match('Hey Amber, show the desktop'), { command: 'amberx.desktop', args: {} }));
check('voice: a phrase with an argument', same(shell.match('open notes'), { command: 'amberx.open', args: { words: 'notes' } }));
check('voice: the more exact pattern wins', shell.match('hide the notes tile')?.command === 'amberx.tile.hide' && shell.match('hide the notes tile')?.args.words === 'notes');
check('voice: an app\'s own command', same(shell.match('add a note buy milk'), { command: 'notes.add', args: { words: 'buy milk' } }));
check('voice: nothing matches nonsense', shell.match('') === null && (await shell.voice('fhqwhgads')).ok === false);
for (const c of DESKTOP_COMMANDS) {
  const said = (c.phrases[0] ?? '').replace('*', 'notes');
  check(`voice: "${said}" reaches ${c.id}`, shell.match(said)?.command === c.id, JSON.stringify(shell.match(said)));
}
const opened = await shell.voice('open notes');
check('voice: opening an app', opened.ok === true && same(shell.state(), { screen: 'app', app: 'notes', window: 'notes' }) && heard.includes('opened:notes'));
check('voice: an app that is not installed is not available', ((await shell.voice('open calculator')) as any).code === 'not_available');
check('voice: back to the desktop', (await shell.voice('go home')).ok === true && shell.state().app === null);
const added = await shell.voice('add a note buy milk');
check('voice: an app command saves to its part of the store', added.ok === true && same(await ownerStore(data, 'plugins/notes').value('items/n1.json'), { text: 'buy milk' }));

// the arrangement is saved to the store on axHub, and nowhere else
check('voice: hide a tile', (await shell.voice('hide the notes tile')).ok === true);
desk = await shell.desktop();
check('a hidden tile leaves the desktop', same(desk.tiles.map((t) => t.id), ['files']) && same(desk.hidden, [{ id: 'notes', label: 'Notes' }]));
const savedDoc = await ownerStore(data, SHELL_STORE_OWNER).value(DESKTOP_DOC);
check('the arrangement is in the shell\'s part of the store', same(arrangementProblems(savedDoc), []) && same(savedDoc.hidden, ['notes']), JSON.stringify(savedDoc));
check('a second shell on the same store shows the same desktop', await (async () => {
  const other = createAmberxShell({ store });
  other.install({ id: 'notes', label: 'Notes' });
  other.install({ id: 'files', label: 'Files' });
  return same((await other.desktop()).tiles.map((t) => t.id), ['files']);
})());
await shell.run('amberx.tile.show', { app: 'notes' });
await shell.run('amberx.tile.first', { app: 'notes' });
check('show and move a tile', same((await shell.desktop()).tiles.map((t) => t.id), ['notes', 'files']));
await shell.voice('reset the desktop');
check('reset puts the tiles back', same((await shell.desktop()).tiles.map((t) => t.id), ['files', 'notes']));
check('the store was asked only for the shell\'s and the apps\' own parts', asked.every((o) => o === SHELL_STORE_OWNER || /^plugins\/(notes|files|notes-tags)$/.test(o)), [...new Set(asked)].join(', '));

// uninstalling leaves nothing behind
await shell.run('amberx.tile.first', { app: 'notes' });
await shell.voice('open notes');
const gone = await shell.uninstall('notes');
check('uninstalling an app removes its plugins with it', gone.ok === true && same((gone as any).removed, ['notes-tags', 'notes']));
check('none of its commands are left', shell.commands().every((c) => c.owner !== 'notes' && c.owner !== 'notes-tags'));
check('its commands answer not_available', ((await shell.run('notes.count')) as any).code === 'not_available' && shell.match('add a note x') === null);
check('its stop ran once', notesStopped === 1);
const before = notesHeard.length;
await shell.run('files.touch');
check('none of its listeners are left', notesHeard.length === before);
check('its tile left the saved arrangement', !JSON.stringify(await ownerStore(data, SHELL_STORE_OWNER).value(DESKTOP_DOC)).includes('notes'));
check('the shell went back to the desktop', same(shell.state(), { screen: DESKTOP_SCREEN, app: null, window: null }));
check('everyone was told', same(heard.filter((h) => h.startsWith('uninstalled')), ['uninstalled:notes-tags', 'uninstalled:notes']));
check('uninstalling what is not there is not available', ((await shell.uninstall('notes')) as any).code === 'not_available');
check('the other app is untouched', (await shell.run('files.touch')).ok === true && same((await shell.desktop()).tiles.map((t) => t.id), ['files']));

// no store: the shell still runs, saving answers not_available, nothing is kept anywhere
const bare = createAmberxShell();
bare.install({ id: 'notes', label: 'Notes', commands: [{ id: 'save', label: 'Save', run: (_a, ctx) => ctx.store.set('a.json', {}) }] });
check('with no store the desktop still shows', same((await bare.desktop()).tiles.map((t) => t.id), ['notes']));
check('with no store, saving the arrangement is not available', ((await bare.run('amberx.tile.hide', { app: 'notes' })) as any).code === 'not_available');
check('with no store, an app\'s save is not available', ((await bare.run('notes.save')) as any).code === 'not_available');
check('with no store, nothing was hidden in memory', same((await bare.desktop()).tiles.map((t) => t.id), ['notes']));
check('with no store, uninstall still works', (await bare.uninstall('notes')).ok === true);

/* ------------------------------------------------------------------ windows and the dock */

const three = [{ id: 'b', label: 'Bravo' }, { id: 'a', label: 'Alpha' }, { id: 'c', label: 'Charlie' }, { id: 'p', label: 'Plug', kind: 'plugin' as const }];

const ws = createAmberxShell({ store });
for (const a of [{ id: 'mail', label: 'Mail', icon: 'bell' }, { id: 'notes', label: 'Notes' }, { id: 'files', label: 'Files' }]) ws.install(a);
const dockEngine = ENGINE_HOST.get('dock');
let space = await ws.workspace();
check('nothing open and nothing pinned: no window, an empty dock', space.$axf === WORKSPACE_FRAME && space.windows.length === 0 && space.dock.length === 0 && space.focused === null && space.viewport === null);
await ws.voice('open mail');
await ws.voice('open notes');
space = await ws.workspace();
check('each app opens in its own window, the last one on top', same(space.windows.map((w) => w.app), ['mail', 'notes']) && space.focused === 'notes' && space.windows[1]!.focused && !space.windows[0]!.focused && same(ws.state(), { screen: 'app', app: 'notes', window: 'notes' }));
check('the windows are placed by the windows engine: the size a window asks for, cascaded', space.windows.every((w) => w.width === WINDOW_SIZE.width && w.height === WINDOW_SIZE.height && !w.maximized && !w.minimized) && space.windows[1]!.x > space.windows[0]!.x && space.windows[1]!.y > space.windows[0]!.y);
check('a window and its icon carry the app\'s label, icon and address', space.windows[0]!.label === 'Mail' && space.windows[0]!.icon === 'bell' && space.windows[0]!.address === windowAddress('mail') && space.windows[1]!.icon === 'grid');
check('the dock lists the open apps in the order they were opened', same(space.dock.map((d) => [d.id, d.open, d.pinned, d.focused]), [['mail', true, false, false], ['notes', true, false, true]]) && space.dock[0]!.address === dockAddress('mail') && space.dock[0]!.command === 'amberx.open');
check('window and dock addresses are console-control@1 addresses', [...space.windows.map((w) => `${w.address}/button:close`), ...space.dock.map((d) => d.address)].every((a) => { try { parseAddress(a); return true; } catch { return false; } }));
await ws.voice('open mail');
check('opening an app that is open brings its window to the top, never a second one', (await ws.workspace()).windows.length === 2 && ws.state().app === 'mail');

check('voice: pin an app that is not open, and one that is', (await ws.voice('pin files')).ok === true && (await ws.voice('pin notes to the dock')).ok === true);
space = await ws.workspace();
check('pinned apps come first in the dock, open or not', same(space.dock.map((d) => [d.id, d.pinned, d.open]), [['files', true, false], ['notes', true, true], ['mail', false, true]]) && space.windows.find((w) => w.app === 'notes')!.pinned);
const dockDoc = await ownerStore(data, SHELL_STORE_OWNER).value(DOCK_DOC);
check('the pins are a dock@1 snapshot in the shell\'s part of the store', dockDoc.$axf === dockEngine.DOCK_CONTRACT && same(dockDoc.groups[DOCK_GROUP].tabs.map((t: any) => t.id), ['files', 'notes']) && same(pinnedIds(dockEngine.restoreDock(dockDoc, 'x')?.groups[DOCK_GROUP]?.tabs), ['files', 'notes']), JSON.stringify(dockDoc));
check('a second shell on the same store has the same pins', await (async () => {
  const other = createAmberxShell({ store });
  for (const id of ['mail', 'notes', 'files']) other.install({ id, label: id });
  const o = await other.workspace();
  return same(o.dock.map((d) => d.id), ['files', 'notes']) && o.dock.every((d) => d.pinned && !d.open) && o.windows.length === 0;
})());
await ws.voice('pin files');
check('pinning twice pins once', same((await ws.workspace()).dock.map((d) => d.id), ['files', 'notes', 'mail']));

check('voice: minimize a window', (await ws.voice('minimize mail')).ok === true);
space = await ws.workspace();
check('a minimized window stays open in the dock, and the next window takes the top', ws.state().app === 'notes' && space.dock.find((d) => d.id === 'mail')!.minimized && space.dock.find((d) => d.id === 'mail')!.open && space.windows.find((w) => w.app === 'mail')!.minimized);
check('voice: show the desktop puts every window away', (await ws.voice('show the desktop')).ok === true && same(ws.state(), { screen: DESKTOP_SCREEN, app: null, window: null }) && (await ws.workspace()).windows.every((w) => w.minimized) && (await ws.workspace()).windows.length === 2);
await ws.voice('open mail');
check('opening a minimized app brings its window back', ws.state().app === 'mail' && !(await ws.workspace()).windows.find((w) => w.app === 'mail')!.minimized);

// a port says how big the screen is; a screen too small for a window gets it filling the screen
const work = { x: 0, y: 0, width: 412, height: 850 };
check('fit: a port reports its screen', (await ws.run('amberx.windows.fit', { width: 412, height: 915, work })).ok === true);
space = await ws.workspace();
const rectOf = (w: any) => ({ x: w.x, y: w.y, width: w.width, height: w.height });
check('on a phone every window fills the room above the dock', same(space.viewport, { width: 412, height: 915 }) && space.windows.every((w) => w.maximized && same(rectOf(w), work)) && ws.state().app === 'mail');
await ws.voice('open files');
check('a window opened on a phone opens filling it', same(rectOf((await ws.workspace()).windows.find((w) => w.app === 'files')), work) && ws.state().app === 'files');
const bigWork = { x: 0, y: 0, width: 1920, height: 1000 };
await ws.run('amberx.windows.fit', { width: 1920, height: 1080, work: bigWork });
space = await ws.workspace();
check('on a big screen they get their own size back, inside the room, in the same order', space.windows.every((w) => !w.maximized && w.width === WINDOW_SIZE.width && w.height === WINDOW_SIZE.height && w.x >= 0 && w.y >= 0 && w.x + w.width <= bigWork.width && w.y + w.height <= bigWork.height) && ws.state().app === 'files' && same(space.windows.map((w) => w.app), ['notes', 'mail', 'files']), JSON.stringify(space.windows));
check('a screen size that is not one changes nothing', (await ws.run('amberx.windows.fit', { width: 'wide', height: -1 })).ok === true && same((await ws.workspace()).viewport, { width: 1920, height: 1080 }) && screenSize({ width: 0, height: 5 }) === null && same(screenSize({ width: 10.4, height: 5 }), { width: 10, height: 5 }));
check('voice: maximize a window', (await ws.voice('maximize files')).ok === true && same(rectOf((await ws.workspace()).windows.find((w) => w.app === 'files')), bigWork) && (await ws.workspace()).windows.find((w) => w.app === 'files')!.maximized);
check('maximize again gives it its size back', (await ws.voice('maximize files')).ok === true && (await ws.workspace()).windows.find((w) => w.app === 'files')!.width === WINDOW_SIZE.width);
check('voice: close a window', (await ws.voice('close files')).ok === true && same((await ws.workspace()).windows.map((w) => w.app), ['notes', 'mail']) && ws.state().app === 'mail');
check('a closed app that is pinned stays in the dock, not open', same((await ws.workspace()).dock.map((d) => [d.id, d.open]), [['files', false], ['notes', true], ['mail', true]]));
check('closing or minimizing what is not open is not available', ((await ws.voice('close files')) as any).code === 'not_available' && ((await ws.run('amberx.window.minimize', { app: 'files' })) as any).code === 'not_available' && ((await ws.run('amberx.window.maximize', { app: 'nobody' })) as any).code === 'not_available');
check('voice: unpin', (await ws.voice('unpin files')).ok === true && same((await ws.workspace()).dock.map((d) => d.id), ['notes', 'mail']));

await ws.uninstall('notes');
space = await ws.workspace();
check('uninstalling an app closes its window and takes its pin out of the dock', same(space.windows.map((w) => w.app), ['mail']) && same(space.dock.map((d) => d.id), ['mail']) && !JSON.stringify(await ownerStore(data, SHELL_STORE_OWNER).value(DOCK_DOC)).includes('notes'));
await ws.uninstall('mail');
check('with the last window gone the shell is back on the desktop', same(ws.state(), { screen: DESKTOP_SCREEN, app: null, window: null }) && (await ws.workspace()).windows.length === 0);

const loose = createAmberxShell();
loose.install({ id: 'notes', label: 'Notes' });
check('with no store an app still opens in a window and shows in the dock', (await loose.run('amberx.open', { app: 'notes' })).ok === true && same((await loose.workspace()).dock.map((d) => [d.id, d.open, d.pinned]), [['notes', true, false]]));
check('with no store, pinning is not available and nothing is pinned in memory', ((await loose.run('amberx.pin', { app: 'notes' })) as any).code === 'not_available' && (await loose.workspace()).dock.every((d) => !d.pinned));

/* ---- floating windows (window-float@1): where each was left is kept on axHub; a move asked for is passed on to the page ---- */
{
  const rows = new Map<string, unknown>();
  const asks: string[] = [];
  const fs = createAmberxShell({ store: (owner: string): ShellStore => ({
    value: async (rel, fallback = null) => { asks.push(`${owner}/${rel}`); return rows.has(`${owner}/${rel}`) ? JSON.parse(JSON.stringify(rows.get(`${owner}/${rel}`))) : fallback; },
    set: async (rel, v) => { rows.set(`${owner}/${rel}`, JSON.parse(JSON.stringify(v))); },
    delete: async (rel) => { rows.delete(`${owner}/${rel}`); },
  }) });
  fs.install({ id: 'mail', label: 'Mail' });
  const place = { $axf: 'window-float@1', x: 40, y: 60, width: 320, height: 400, fullScreen: false, screen: { width: 412, height: 915 } };
  const doc = `${SHELL_STORE_OWNER}/${WINDOW_PLACES_DOC}`;
  check('nothing kept yet: the workspace says no place and no move', (await fs.workspace()).places === undefined && (await fs.workspace()).asked === undefined);
  const kept = await fs.run(WINDOW_PLACE_COMMAND, { key: 'me/mail/phone', place });
  check('a page says where a window was left and it is one row in the shell\'s own part of the store on axHub', kept.ok === true && same(rows.get(doc), { 'me/mail/phone': place }), JSON.stringify([kept, [...rows]]));
  check('the workspace hands the places to the page that draws the windows', same((await fs.workspace()).places, { 'me/mail/phone': place }));
  await fs.run(WINDOW_PLACE_COMMAND, { key: 'me/mail/wide', place: { ...place, fullScreen: true, screen: { width: 1920, height: 1080 } } });
  check('each screen size keeps its own: a phone\'s and a wide screen\'s side by side', same(Object.keys(rows.get(doc) as object).sort(), ['me/mail/phone', 'me/mail/wide']) && (rows.get(doc) as any)['me/mail/wide'].fullScreen === true);
  for (const [name, args] of [['no key', { place }], ['a key that is no place key', { key: '../etc', place }], ['a place that is not one', { key: 'me/mail/phone', place: { x: 1 } }], ['a place with no size', { key: 'me/mail/phone', place: { ...place, width: 0 } }]] as const) {
    const r = await fs.run(WINDOW_PLACE_COMMAND, args as Record<string, unknown>);
    check(`a place is refused: ${name}`, r.ok === false && (r as any).code === 'invalid' && same(Object.keys(rows.get(doc) as object).sort(), ['me/mail/phone', 'me/mail/wide']), JSON.stringify(r));
  }
  // a second shell on the same rows (the page was loaded again, the host restarted): what was kept is read back, and junk in the row is left out
  rows.set(doc, { ...(rows.get(doc) as object), 'me/junk/phone': { x: 'no' }, 'not a key': place });
  const again = createAmberxShell({ store: (owner: string): ShellStore => ({ value: async (rel, fallback = null) => (rows.has(`${owner}/${rel}`) ? JSON.parse(JSON.stringify(rows.get(`${owner}/${rel}`))) : fallback), set: async (rel, v) => { rows.set(`${owner}/${rel}`, v); }, delete: async (rel) => { rows.delete(`${owner}/${rel}`); } }) });
  check('after a restart the places are read from axHub again, and a row that is no place is left out', same(Object.keys((await again.workspace()).places ?? {}).sort(), ['me/mail/phone', 'me/mail/wide']));
  const before = asks.filter((a) => a === doc).length;
  await fs.workspace(); await fs.workspace();
  check('the places are read from axHub once, not with every look at the workspace', asks.filter((a) => a === doc).length === before);
  // the moves: said anywhere (voice, REST, MCP), done by the page that draws the window
  check('every move of a floating window is a command of the shell, with an address and words to say', WINDOW_MOVES.every((m) => fs.commands(SHELL_ID).some((c) => c.id === m.id && c.address === m.address && c.phrases.length > 0)));
  const closed = await fs.run('amberx.window.bigger', { app: 'mail' });
  check('a move of a window that is not open says so and asks nothing', closed.ok === false && (closed as any).code === 'not_available' && (await fs.workspace()).asked === undefined, JSON.stringify(closed));
  await fs.run('amberx.open', { app: 'mail' });
  const bigger = await fs.run('amberx.window.bigger', { app: 'mail' });
  const ask1 = (await fs.workspace()).asked;
  check('"make mail bigger" is passed on to the page: which move, which window, and a number that only grows', bigger.ok === true && ask1?.command === 'amberx.window.bigger' && ask1.window === 'mail' && ask1.n > 0, JSON.stringify([bigger, ask1]));
  const said = await fs.voice('full screen mail');
  const ask2 = (await fs.workspace()).asked;
  check('by voice: "full screen mail" is passed on the same way, after the first', said.ok === true && ask2?.command === 'amberx.window.fullscreen' && ask2.window === 'mail' && ask2.n > ask1!.n, JSON.stringify([said, ask2]));
  check('a move is only meant when its words name an app: "make it smaller" is not a window move', fs.match('make it smaller')?.command !== 'amberx.window.smaller' && fs.match('make mail smaller')?.command === 'amberx.window.smaller', JSON.stringify([fs.match('make it smaller'), fs.match('make mail smaller')]));
  await fs.run('amberx.window.maximize', { app: 'mail' });
  const ask3 = (await fs.workspace()).asked;
  check('Maximize (full screen and back) is passed on to the page too', ask3?.command === 'amberx.window.maximize' && ask3.window === 'mail' && ask3.n > ask2!.n);
  await fs.run('amberx.window.minimize', { app: 'mail' });
  await fs.run('amberx.window.left', { app: 'mail' });
  check('a move brings the window to the top first, so what was asked is seen', (await fs.workspace()).windows.find((w) => w.app === 'mail')?.minimized === false && (await fs.workspace()).focused === 'mail');
  check('with no store a place cannot be kept and says so; the moves still work', ((await loose.run(WINDOW_PLACE_COMMAND, { key: 'me/notes/phone', place })) as any).code === 'not_available' && (await loose.run('amberx.window.smaller', { app: 'notes' })).ok === true && (await loose.workspace()).places === undefined);
}

const win = (app: string, z: number, o: object = {}) => ({ app, window: `w-${app}`, x: 0, y: 0, width: 10, height: 10, z, minimized: false, maximized: false, ...o });
const model = workspaceModel(three, ['c', 'gone', 'p'], [win('a', 2), win('b', 1, { minimized: true }), win('zzz', 3)], 'w-a');
check('the model draws windows bottom first and leaves out apps that are not installed', same(model.windows.map((w) => w.app), ['b', 'a']) && model.focused === 'a' && same(model.dock.map((d) => d.id), ['c', 'a', 'b']));
check('a minimized window is never the one on top', workspaceModel(three, [], [win('b', 1, { minimized: true })], 'w-b').focused === null);
check('pins: add once, remove, read from a dock group\'s tabs', same(pinApp(['a'], 'a'), ['a']) && same(pinApp(['a'], 'b'), ['a', 'b']) && same(unpinApp(['a', 'b'], 'a'), ['b']) && same(pinnedIds([{ id: 'a', kind: 'app' }, { id: 'x', kind: 'file' }, 'junk', { id: 'a', kind: 'app' }]), ['a']) && same(pinnedIds('junk'), []));

/* ------------------------------------------------------------------ the desktop model */

check('tiles sort by label until arranged', same(tileOrder(three, normalizeArrangement(null)), ['a', 'b', 'c']));
check('a saved order comes first, new apps after it', same(tileOrder(three, normalizeArrangement({ order: ['c', 'gone'] })), ['c', 'a', 'b']));
check('moving clamps', same(moveTile(three, null, 'a', 99).order, ['b', 'c', 'a']) && same(moveTile(three, null, 'c', -5).order, ['c', 'a', 'b']));
check('moving an unknown app changes nothing', same(moveTile(three, null, 'zzz', 0).order, ['a', 'b', 'c']));
check('a broken saved arrangement reads as empty', same(normalizeArrangement('junk'), { $axf: DESKTOP_FRAME, order: [], hidden: [] }) && arrangementProblems('junk').length === 1);
check('the model is the same for the same input', same(desktopModel(three, { hidden: ['b'] }), desktopModel(three, { hidden: ['b'] })) && desktopModel(three, { hidden: ['b'] }).tiles.length === 2);
check('an app is found by id, label or the start of its label', findApp(three, 'the alpha app')?.id === 'a' && findApp(three, 'char')?.id === 'c' && findApp(three, 'Plug') === null && findApp(three, '') === null);
check('desktop command ids are unique and all the shell\'s', new Set(DESKTOP_COMMANDS.map((c) => c.id)).size === DESKTOP_COMMANDS.length && DESKTOP_COMMANDS.every((c) => c.id.startsWith(`${SHELL_ID}.`)));

console.log(`amberx-shell: ${passed} passed, ${failed} failed (${ENGINE_IDS.length} engines run, ${retired.length} retired left out)`);
if (failed) (globalThis as any).process.exit(1);
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
