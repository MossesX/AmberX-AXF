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
 *   - uninstalling an app leaves a command, a listener, a plugin or a desktop tile of it behind
 *   - the shell keeps data anywhere but the store it is given
 *
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework and has
 * no Node types.
 */
import { DESKTOP_COMMANDS, DESKTOP_DOC, DESKTOP_FRAME, DESKTOP_SCREEN, arrangementProblems, desktopModel, findApp, moveTile, normalizeArrangement, tileOrder } from './amberx-desktop';
import { ENGINE_HOST, ENGINE_IDS, ENGINE_MODULES, ENGINES_DIR, EngineNotAvailable, engineCatalog, engineIdOfFile } from './amberx-engines';
import { SKIN_COMMANDS } from './amberx-skin';
import { SHELL_ID, SHELL_STORE_OWNER, appSpecProblems, createAmberxShell, type ShellContext, type ShellStore } from './amberx-shell';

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

const files: string[] = fs.readdirSync(path.join(here, 'engines')).filter((f: string) => /\.(ts|mjs)$/.test(f) && !f.endsWith('.d.mts'));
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
check('it starts on the desktop', same(shell.state(), { screen: DESKTOP_SCREEN, app: null }));
check('every desktop and skin action is a registered command', same(shell.commands(SHELL_ID).map((c) => c.id), [...DESKTOP_COMMANDS, ...SKIN_COMMANDS].map((c) => c.id).sort()));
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
check('voice: opening an app', opened.ok === true && same(shell.state(), { screen: 'app', app: 'notes' }) && heard.includes('opened:notes'));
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
check('the shell went back to the desktop', same(shell.state(), { screen: DESKTOP_SCREEN, app: null }));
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

/* ------------------------------------------------------------------ the desktop model */

const three = [{ id: 'b', label: 'Bravo' }, { id: 'a', label: 'Alpha' }, { id: 'c', label: 'Charlie' }, { id: 'p', label: 'Plug', kind: 'plugin' as const }];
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
