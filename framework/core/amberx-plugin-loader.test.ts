/**
 * The AmberX plugin loader: one folder per plugin, on its own, nothing left behind (amberx-plugin-loader@1).
 *
 *   npx -y tsx framework/core/amberx-plugin-loader.test.ts
 *
 * Fails when:
 *   - a plugin whose manifest or code breaks the contract is loaded (an id that is not its folder, a named dependency,
 *     an import that leaves its folder or reaches the shell's own code, storing data by itself)
 *   - a plugin gets a command, a setting or a table its manifest does not name
 *   - one plugin failing stops another from loading or running
 *   - a plugin's action or setting cannot be done by voice
 *   - anything is stored anywhere but the plugin's own part of the store on axHub
 *   - turning a plugin off, or uninstalling it, leaves a command, a listener, a nav entry, a tile or (uninstall) any
 *     saved data of it behind
 *
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework and has
 * no Node types.
 */
import { DESKTOP_DOC } from './amberx-desktop';
import { ENGINE_HOST } from './amberx-engines';
import { SHELL_STORE_OWNER, createAmberxShell } from './amberx-shell';
import {
  DEPENDENCY_KEYS, LOADER_FRAME, PLUGIN_FRAME, PLUGIN_MANIFEST, PLUGIN_SETTINGS_DOC, SETTING_LEVELS,
  coerceSettingValue, createPluginLoader, insideFolder, pluginManifestProblems, pluginModuleProblems, pluginSourceProblems, settingValueProblem,
  type PluginContext, type PluginFolder, type PluginManifest, type PluginModule, type PluginStore,
} from './amberx-plugin-loader';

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

/* ------------------------------------------------------------------ the store on axHub (the real client, in memory) */

const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `./data-store.${'mjs'}`);
const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
const asked: string[] = [];
const store = (owner: string): PluginStore => { asked.push(owner); return ownerStore(data, owner); };
const keysOf = async (owner: string): Promise<string[]> => (await ownerStore(data, owner).list()).items.map((i: { path: string }) => i.path);

/* ------------------------------------------------------------------ plugin folders (what a host would find on disk) */

const manifest = (m: Partial<PluginManifest> & { id: string }): PluginManifest => ({ $axf: PLUGIN_FRAME, label: m.id, version: '1.0.0', ...m });

const timerHeard: unknown[] = [];
let timerStarted = 0;
let timerStopped = 0;
let timerCtx: PluginContext | null = null;
const timer: PluginFolder = {
  folder: 'timer',
  manifest: manifest({
    id: 'timer', label: 'Timer', icon: 'clock',
    nav: { label: 'Timers', command: 'show', icon: 'clock', group: 'Tools' },
    commands: [
      { id: 'show', label: 'Show the timers', phrases: ['show the timers', 'my timers'], group: 'Timers' },
      { id: 'start', label: 'Start a timer', phrases: ['start a timer for *'], group: 'Timers' },
      { id: 'ask-tags', label: 'Tag the timer' },
      { id: 'sneak', label: 'Reach a table that is not its own' },
    ],
    settings: [
      { key: 'sound', label: 'Sound', type: 'boolean', default: true, level: 'simple' },
      { key: 'minutes', label: 'Default minutes', type: 'number', default: 5 },
      { key: 'tone', label: 'Tone', type: 'choice', options: ['bell', 'chime'], default: 'bell', level: 'developer' },
    ],
    tables: [{ id: 'timers', label: 'Timers' }],
  }),
  files: {
    'index.ts': 'import type { PluginModule } from "../../core/amberx-plugin-loader";\nimport { rows } from "./lib/rows";\nexport const commands = {};\n',
    'lib/rows.ts': '// localStorage is only named in this comment\nimport { pad } from "../pad";\nexport const rows = () => pad;\n',
    'pad.ts': 'export const pad = 1;\n',
    'README.md': 'import nothing from "../../elsewhere"',
  },
  load: (): PluginModule => ({
    commands: {
      show: async (_a, ctx) => ({ timers: await ctx.table('timers').rows(), sound: await ctx.settings.get('sound') }),
      start: async (args, ctx) => {
        const id = `t${(await ctx.table('timers').rows()).length + 1}`;
        await ctx.table('timers').put(id, { name: args.words ?? '', minutes: await ctx.settings.get('minutes') });
        ctx.emit('started', { id });
        return { id };
      },
      'ask-tags': (_a, ctx) => ctx.run('tags.list'),
      sneak: (_a, ctx) => ctx.table('somebody-elses').rows(),
    },
    start(ctx) { timerStarted++; timerCtx = ctx; ctx.on('clock.ticked', (d) => timerHeard.push(d)); },
    stop() { timerStopped++; },
  }),
};

const clock: PluginFolder = {
  folder: 'clock',
  manifest: manifest({ id: 'clock', label: 'Clock', commands: [{ id: 'tick', label: 'Tick the clock' }], tables: [{ id: 'ticks', label: 'Ticks' }] }),
  files: { 'index.ts': 'export const commands = { tick: () => 1 };\n' },
  load: (): PluginModule => ({ commands: { tick: async (_a, ctx) => { await ctx.table('ticks').put('last', { n: 1 }); ctx.emit('ticked', { n: 1 }); return {}; } } }),
};

// belongs to the timer app
const laps: PluginFolder = {
  folder: 'timer-laps',
  manifest: manifest({
    id: 'timer-laps', label: 'Laps', app: 'timer', nav: { label: 'Laps', command: 'list' },
    commands: [{ id: 'list', label: 'List the laps' }, { id: 'add', label: 'Add a lap' }], tables: [{ id: 'laps', label: 'Laps' }],
    settings: [{ key: 'keep', label: 'Laps to keep', type: 'number', default: 10 }],
  }),
  files: { 'index.ts': 'export const commands = {};\n' },
  load: (): PluginModule => ({ commands: { list: async (_a, ctx) => ({ laps: await ctx.table('laps').rows() }), add: async (_a, ctx) => { await ctx.table('laps').put('lap-1', { at: 1 }); return {}; } } }),
};

// every way to break the contract; none of these may load
const bad: PluginFolder[] = [
  { folder: 'wrong-name', manifest: manifest({ id: 'other-name' }), load: () => ({}) },
  { folder: 'needy', manifest: { ...manifest({ id: 'needy' }), dependsOn: ['timer'] }, load: () => ({}) },
  { folder: 'reacher', manifest: manifest({ id: 'reacher' }), files: { 'index.ts': 'import { commands } from "../timer/index";\n' }, load: () => ({}) },
  { folder: 'insider', manifest: manifest({ id: 'insider' }), files: { 'index.ts': 'import { createAmberxShell } from "framework/core/amberx-shell";\n' }, load: () => ({}) },
  { folder: 'hoarder', manifest: manifest({ id: 'hoarder' }), files: { 'ui/save.ts': 'export const save = () => localStorage.setItem("a", "b");\n' }, load: () => ({}) },
  { folder: 'liar', manifest: manifest({ id: 'liar', commands: [{ id: 'said', label: 'Said' }] }), load: () => ({ commands: { said: () => 1, unsaid: () => 2 } }) },
  { folder: 'crasher', manifest: manifest({ id: 'crasher' }), load: () => { throw new Error('its code blew up'); } },
  { folder: 'bad-start', manifest: manifest({ id: 'bad-start', commands: [{ id: 'go', label: 'Go' }] }), load: () => ({ commands: { go: () => 1 }, start() { throw new Error('start blew up'); } }) },
  { folder: 'orphan', manifest: manifest({ id: 'orphan', app: 'no-such-app' }), load: () => ({}) },
];
let loads = 0;
const counted = (f: PluginFolder): PluginFolder => ({ ...f, load: () => { loads++; return f.load(); } });
const folders = [timer, clock, laps, ...bad].map(counted);

/* ------------------------------------------------------------------ the contract, read without running anything */

check('a good manifest has no problems', same(pluginManifestProblems(timer.manifest, 'timer'), []), pluginManifestProblems(timer.manifest, 'timer').join('; '));
check('the id is the folder\'s name', pluginManifestProblems(manifest({ id: 'a' }), 'b').length === 1);
check('nobody takes the shell\'s id', pluginManifestProblems(manifest({ id: 'amberx' })).length === 1);
check('a manifest that is not one is refused', pluginManifestProblems('junk').length === 1 && pluginManifestProblems({ id: 'x' }).length === 3);
for (const k of DEPENDENCY_KEYS) check(`a plugin may not name another it needs ("${k}")`, pluginManifestProblems({ ...manifest({ id: 'x' }), [k]: ['timer'] }).length === 1);
check('nav opens one of its own commands', pluginManifestProblems(manifest({ id: 'x', nav: { label: 'X', command: 'nope' } })).length === 1);
check('the settings commands belong to the loader', pluginManifestProblems(manifest({ id: 'x', commands: [{ id: 'settings.set', label: 'Mine' }] })).length === 1);
check('a command is there once', pluginManifestProblems(manifest({ id: 'x', commands: [{ id: 'a', label: 'A' }, { id: 'a', label: 'A' }] })).length === 1);
check('a setting needs a default of its own type', pluginManifestProblems(manifest({ id: 'x', settings: [{ key: 'n', label: 'N', type: 'number', default: 'five' }] })).length === 1);
check('a choice needs its options and a default among them', pluginManifestProblems(manifest({ id: 'x', settings: [{ key: 'c', label: 'C', type: 'choice', default: 'a' }] })).length === 1 && pluginManifestProblems(manifest({ id: 'x', settings: [{ key: 'c', label: 'C', type: 'choice', options: ['b'], default: 'a' }] })).length === 1);
check('a level from before is read and ignored; one that never was a level is refused', pluginManifestProblems(manifest({ id: 'x', settings: [{ key: 'b', label: 'B', type: 'boolean', default: false, level: 'guru' as never }] })).length === 1 && SETTING_LEVELS.every((level) => same(pluginManifestProblems(manifest({ id: 'x', settings: [{ key: 'b', label: 'B', type: 'boolean', default: false, level }] })), [])));
check('the entry stays in the folder', pluginManifestProblems(manifest({ id: 'x', entry: '../other/index.ts' })).length === 1 && same(pluginManifestProblems(manifest({ id: 'x', entry: 'src/main.ts' })), []));
check('a table is named once', pluginManifestProblems(manifest({ id: 'x', tables: [{ id: 't', label: 'T' }, { id: 't', label: 'T' }] })).length === 1);

check('paths are worked out inside the folder', insideFolder('lib/rows.ts', '../pad') === 'pad' && insideFolder('lib/rows.ts', './a/b') === 'lib/a/b' && insideFolder('index.ts', '../timer/x') === null && insideFolder('a/b.ts', '../../x') === null && insideFolder('a.ts', '/etc/x') === null);
check('code that stays in its folder is fine', same(pluginSourceProblems(timer.files), []), pluginSourceProblems(timer.files).join('; '));
const src = (text: string, allow?: Array<string | RegExp>) => pluginSourceProblems({ 'index.ts': text }, { allow });
check('importing another plugin\'s code is refused', src('import { x } from "../clock/index";').length === 1 && src('export * from "../../plugins/clock";').length === 1 && src('const m = await import("../clock/x");').length === 1 && src('const m = require("../clock/x");').length === 1 && src('import "../clock/side-effect";').length === 1);
check('importing the shell\'s own code is refused', src('import { ENGINE_HOST } from "@axf/core/amberx-engines";').length === 1 && src('import { compile } from "../../core/engines/theme";').length === 1 && src('import { createPluginLoader } from "../../core/amberx-plugin-loader";').length === 1);
check('the contract\'s types may be imported', same(src('import type { PluginModule, PluginContext } from "../../core/amberx-plugin-loader";'), []));
check('an import worked out at run time is refused', src('const m = await import(where);').length === 1 && src('const m = await import(`../${name}/index`);').length === 1);
check('a package is fine, and so is what the host allows', same(src('import { useState } from "react";'), []) && same(src('import { Button } from "../../react/controls";', [/\/react\/controls$/]), []) && src('import { Button } from "../../react/controls";').length === 1);
for (const word of ['localStorage.setItem("a","b")', 'sessionStorage.a = 1', 'indexedDB.open("x")', 'document.cookie = "a=b"', 'fs.writeFileSync("a.json", "{}")']) check(`storing by itself is refused: ${word.split(/[.(]/)[0]}`, src(`export const f = () => { ${word}; };`).length === 1);
check('a file outside the folder is refused', pluginSourceProblems({ '../clock/index.ts': 'export {}' }).length === 1);
check('code is checked against its manifest', same(pluginModuleProblems(manifest({ id: 'x', commands: [{ id: 'a', label: 'A' }] }), { commands: { b: () => 1 } }), ['command "a" has nothing to run', `command "b" is not in its ${PLUGIN_MANIFEST}`]));
check('a setting value is of its type', settingValueProblem({ key: 'k', label: 'K', type: 'number', default: 1 }, '2') !== '' && settingValueProblem({ key: 'k', label: 'K', type: 'choice', options: ['a'], default: 'a' }, 'a') === '');
check('a spoken value becomes the setting\'s type', coerceSettingValue({ key: 'k', label: 'K', type: 'boolean', default: true }, 'Off') === false && coerceSettingValue({ key: 'k', label: 'K', type: 'number', default: 1 }, '12') === 12 && coerceSettingValue({ key: 'k', label: 'K', type: 'choice', options: ['Bell'], default: 'Bell' }, 'bell') === 'Bell' && coerceSettingValue({ key: 'k', label: 'K', type: 'number', default: 1 }, 'lots') === 'lots');

/* ------------------------------------------------------------------ loading */

const shell = createAmberxShell({ store });
const loader = createPluginLoader({ shell, source: () => folders, store });
check('the loader says what it is', loader.frame === LOADER_FRAME);

const report = await loader.scan();
check('a scan reports every folder and loads nothing', report.length === folders.length && loads === 0 && shell.apps().length === 0);
check('a scan names what is wrong', same(report.filter((r) => !r.ok).map((r) => r.folder), ['hoarder', 'insider', 'needy', 'reacher', 'wrong-name']), JSON.stringify(report.filter((r) => !r.ok)));

const base = shell.commands().map((c) => c.id);
const all = await loader.loadAll();
check('the good plugins load', all.ok === true && same((all as any).loaded, ['clock', 'timer', 'timer-laps']), JSON.stringify(all));
const refused: Array<{ folder: string; code: string; message: string }> = (all as any).refused;
const why = (folder: string) => refused.find((r) => r.folder === folder);
check('every plugin that breaks the contract is refused', same(refused.map((r) => r.folder).sort(), bad.map((b) => b.folder).sort()), JSON.stringify(refused));
check('refused: an id that is not its folder', why('wrong-name')?.code === 'invalid');
check('refused: one that needs another plugin', why('needy')?.code === 'invalid' && /runs on its own/.test(why('needy')?.message ?? ''));
check('refused: one that imports another plugin', why('reacher')?.code === 'invalid' && /outside its folder/.test(why('reacher')?.message ?? ''));
check('refused: one that imports the shell', why('insider')?.code === 'invalid');
check('refused: one that stores by itself', why('hoarder')?.code === 'invalid' && /localStorage/.test(why('hoarder')?.message ?? ''));
check('refused: code that does not match its manifest', why('liar')?.code === 'invalid');
check('a plugin whose code blows up fails alone', why('crasher')?.code === 'failed' && why('bad-start') !== undefined);
check('a plugin of an app that is not there is not available', why('orphan')?.code === 'not_available');
check('a refused plugin left nothing', same(shell.apps().map((a) => a.id).sort(), ['clock', 'timer', 'timer-laps']) && bad.every((b) => shell.commands(b.folder).length === 0 && shell.commands(String((b.manifest as any).id)).length === 0));
for (const b of bad) check(`"${b.folder}" left nothing behind`, (await loader.leftovers(b.folder)).clean === true);
check('code that breaks the contract was never run', loads === 3 + 4, `${loads} loads`);

check('a plugin is loaded once', (await loader.load('timer')).ok === false && timerStarted === 1);
check('a folder that is not there is not available', ((await loader.load('nope')) as any).code === 'not_available');
check('the loaded plugins are listed', same(loader.plugins().map((p) => [p.id, p.folder, p.app ?? null]), [['clock', 'clock', null], ['timer', 'timer', null], ['timer-laps', 'timer-laps', 'timer']]));
check('a plugin on its own is an app on the desktop, one that belongs to an app is not', same((await shell.desktop()).tiles.map((t) => t.id), ['clock', 'timer']));
check('it got the shell\'s engines, not a copy', timerCtx !== null && (timerCtx as PluginContext).engines === ENGINE_HOST);
check('it got nothing but the contract', same(Object.keys(timerCtx as unknown as object).sort(), ['emit', 'engines', 'files', 'id', 'on', 'run', 'settings', 'table']) && Object.isFrozen(timerCtx));

/* ------------------------------------------------------------------ commands, nav, voice */

check('its commands are the manifest\'s, plus its settings\'', same(shell.commands('timer').map((c) => c.id), ['timer.ask-tags', 'timer.settings', 'timer.settings.reset', 'timer.settings.set', 'timer.show', 'timer.sneak', 'timer.start']));
check('a plugin with no settings gets no settings commands', same(shell.commands('clock').map((c) => c.id), ['clock.tick']));
const { parseAddress } = ENGINE_HOST.get('console-control');
check('every plugin command has an address and words to say', [...shell.commands('timer'), ...shell.commands('clock'), ...shell.commands('timer-laps')].every((c) => { try { parseAddress(c.address); return c.phrases.length > 0; } catch { return false; } }));
check('the nav holds each plugin\'s one entry', same(loader.nav(), [
  { plugin: 'timer-laps', app: 'timer', label: 'Laps', command: 'timer-laps.list', address: 'function:timer-laps.list' },
  { plugin: 'timer', label: 'Timers', icon: 'clock', group: 'Tools', command: 'timer.show', address: 'function:timer.show' },
]), JSON.stringify(loader.nav()));
check('an app\'s nav holds its own and its plugins\' entries only', same(loader.nav('timer').map((n) => n.plugin), ['timer-laps', 'timer']) && same(loader.nav('clock'), []));

const started = await shell.voice('Hey Amber, start a timer for the eggs');
check('voice: a plugin\'s action', started.ok === true && (started as any).id === 't1', JSON.stringify(started));
check('its row is in its own table on axHub', same(await ownerStore(data, 'plugins/timer').value('tables/timers/t1.json'), { minutes: 5, name: 'the eggs' }));
const shown = await shell.voice('my timers');
check('voice: its nav command', shown.ok === true && same((shown as any).timers, ['t1']) && (shown as any).sound === true);
check('a table that is not in its manifest is refused', ((await shell.run('timer.sneak')) as any).code === 'invalid');

// plugins talk through commands and events only; one that is not there answers not_available
const noTags = await shell.run('timer.ask-tags');
check('a command of a plugin that is not there answers not_available and breaks nothing', noTags.ok === true && (noTags as any).code === 'not_available' && (await shell.run('timer.show')).ok === true, JSON.stringify(noTags));
await shell.voice('tick the clock');
check('a plugin hears another plugin\'s event', same(timerHeard, [{ n: 1 }]));

/* ------------------------------------------------------------------ settings: stored on axHub, changed by voice */

const settings = await shell.voice('timer settings');
check('voice: show a plugin\'s settings: every one of them, with no level (its manifest still names three)', settings.ok === true && same((settings as any).settings.map((s: any) => [s.key, s.value]), [['sound', true], ['minutes', 5], ['tone', 'bell']]) && (settings as any).settings.every((s: any) => !('level' in s)) && !('levels' in (settings as any)), JSON.stringify(settings));
check('nothing is saved until a setting changes', (await ownerStore(data, 'plugins/timer').value(PLUGIN_SETTINGS_DOC)) === null);
const heardSettings: unknown[] = [];
shell.on('timer.settings.changed', (d) => heardSettings.push(d));
const setByVoice = await shell.voice('set timer default minutes to 12');
check('voice: change a setting', setByVoice.ok === true && (setByVoice as any).key === 'minutes' && (setByVoice as any).value === 12, JSON.stringify(setByVoice));
check('voice: switch a setting off', (await shell.voice('set timer sound to off')).ok === true && (await (timerCtx as unknown as PluginContext).settings.get('sound')) === false);
check('a setting changes by key too', (await shell.run('timer.settings.set', { key: 'tone', value: 'chime' })).ok === true);
check('the settings are in its own part of the store on axHub', same(await ownerStore(data, 'plugins/timer').value(PLUGIN_SETTINGS_DOC), { minutes: 12, sound: false, tone: 'chime' }));
check('everyone is told a setting changed', same(heardSettings[0], { key: 'minutes', value: 12 }) && heardSettings.length === 3);
check('a value of the wrong type is refused', ((await shell.run('timer.settings.set', { key: 'minutes', value: 'lots' })) as any).code === 'invalid' && ((await shell.run('timer.settings.set', { key: 'tone', value: 'gong' })) as any).code === 'invalid');
check('a setting that is not there is not available', ((await shell.voice('set timer colour to red')) as any).code === 'not_available');
check('a plugin may not set what its manifest does not name', await (timerCtx as unknown as PluginContext).settings.set('secret', 1).then(() => false, () => true));
await shell.voice('start a timer for tea');
check('the plugin reads its changed setting', same(await ownerStore(data, 'plugins/timer').value('tables/timers/t2.json'), { minutes: 12, name: 'tea' }));
check('one setting goes back to its default', (await shell.run('timer.settings.reset', { key: 'tone' })).ok === true && same(await ownerStore(data, 'plugins/timer').value(PLUGIN_SETTINGS_DOC), { minutes: 12, sound: false }));
check('voice: reset the settings', (await shell.voice('reset timer settings')).ok === true && same((await (timerCtx as unknown as PluginContext).settings.all()), { sound: true, minutes: 5, tone: 'bell' }));
check('settings at their defaults keep nothing saved', !(await keysOf('plugins/timer')).includes(PLUGIN_SETTINGS_DOC));

/* ------------------------------------------------------------------ turning off keeps the data, and nothing else */

await shell.run('timer-laps.add');
await shell.run('timer-laps.settings.set', { key: 'keep', value: 3 });
check('the laps plugin saved a row and a setting', same(await keysOf('plugins/timer-laps'), [PLUGIN_SETTINGS_DOC, 'tables/laps/lap-1.json']));
const off = await loader.unload('timer-laps');
check('a plugin turns off', off.ok === true && same((off as any).unloaded, ['timer-laps']) && (off as any).data === 'kept');
let left = await loader.leftovers('timer-laps');
check('turned off: no command, nav entry or app of it is left', !left.loaded && !left.installed && same(left.commands, []) && !left.nav && same(loader.nav().map((n) => n.plugin), ['timer']));
check('turned off: its commands answer not_available', ((await shell.run('timer-laps.list')) as any).code === 'not_available' && shell.match('list the laps') === null);
check('turned off: its data stays', same(left.data, [PLUGIN_SETTINGS_DOC, 'tables/laps/lap-1.json']) && left.clean === false);
check('turned off: the others still run', (await shell.run('timer.show')).ok === true && (await shell.run('clock.tick')).ok === true);
check('turning off what is not loaded is not available', ((await loader.unload('timer-laps')) as any).code === 'not_available');
check('it comes back with its data', (await loader.load('timer-laps')).ok === true && same(((await shell.run('timer-laps.list')) as any).laps, ['lap-1']) && same(((await shell.run('timer-laps.settings')) as any).settings[0].value, 3));

/* ------------------------------------------------------------------ uninstalling leaves nothing behind */

await shell.run('amberx.tile.first', { app: 'clock' });
const gone = await loader.uninstall('clock');
check('a plugin uninstalls', gone.ok === true && same((gone as any).removed, ['clock']) && (gone as any).data === 'removed' && (gone as any).keys === 1, JSON.stringify(gone));
left = await loader.leftovers('clock');
check('uninstalled: nothing of it is left', left.clean === true && same(left, { id: 'clock', clean: true, loaded: false, installed: false, commands: [], nav: false, data: [] }), JSON.stringify(left));
check('uninstalled: its part of the store is empty', same(await keysOf('plugins/clock'), []));
check('uninstalled: its tile left the desktop and the saved arrangement', same((await shell.desktop()).tiles.map((t) => t.id), ['timer']) && !JSON.stringify(await ownerStore(data, SHELL_STORE_OWNER).value(DESKTOP_DOC)).includes('clock'));
check('uninstalled: its commands answer not_available', ((await shell.run('clock.tick')) as any).code === 'not_available' && shell.match('tick the clock') === null);
check('uninstalled: the others are untouched', (await shell.run('timer.show')).ok === true && (await keysOf('plugins/timer')).length === 2 && (await keysOf('plugins/timer-laps')).length === 2);
check('uninstalling what is not there is not available', ((await loader.uninstall('clock')) as any).code === 'not_available' && ((await loader.uninstall('never-was')) as any).code === 'not_available');
check('the loader uninstalls only what it installed', await (async () => {
  shell.install({ id: 'by-hand', label: 'By hand' });
  const r = await loader.uninstall('by-hand');
  const still = shell.apps().some((a) => a.id === 'by-hand');
  await shell.uninstall('by-hand');
  return r.ok === false && still;
})());

// a plugin that is only turned off is uninstalled with its data too
await loader.unload('timer-laps');
const offGone = await loader.uninstall('timer-laps');
check('a turned off plugin uninstalls with its data', offGone.ok === true && (offGone as any).keys === 2 && (await loader.leftovers('timer-laps')).clean === true);

// an app takes its plugins with it, data and all
await loader.load('timer-laps');
await shell.run('timer-laps.add');
const before = timerHeard.length;
const appGone = await loader.uninstall('timer');
check('uninstalling an app removes its plugins with it', appGone.ok === true && same((appGone as any).removed, ['timer-laps', 'timer']), JSON.stringify(appGone));
check('its stop ran once', timerStopped === 1);
check('nothing of the app or its plugin is left', (await loader.leftovers('timer')).clean && (await loader.leftovers('timer-laps')).clean && same(loader.plugins(), []) && same(loader.nav(), []));
check('the shell is as it was before any plugin', same(shell.commands().map((c) => c.id), base) && same(shell.apps(), []) && (await shell.desktop()).empty === true);
shell.install({ id: 'ticker', label: 'Ticker', start: (ctx) => { ctx.on('never', () => undefined); }, commands: [{ id: 'tick', label: 'Tick', run: (_a, ctx) => { ctx.emit('x'); return {}; } }] });
await shell.uninstall('ticker');
check('none of its listeners are left', timerHeard.length === before);
check('no plugin data is left anywhere in the store', same((await data.list('plugins')).items.map((i: { path: string }) => i.path).filter((p: string) => !p.startsWith('amberx-shell/')), []), JSON.stringify((await data.list('plugins')).items.map((i: { path: string }) => i.path)));
check('the store was asked only for each plugin\'s own part', asked.every((o) => o === SHELL_STORE_OWNER || /^plugins\/[a-z0-9-]+$/.test(o)), [...new Set(asked)].join(', '));

// removed behind the loader's back (the shell was told directly): the loader forgets it and clears its data
await loader.loadAll();
await shell.run('timer-laps.add');
await shell.run('clock.tick');
await shell.uninstall('timer');
await loader.idle();
check('a plugin that left with its app is forgotten, with its data', same(loader.plugins().map((p) => p.id), ['clock']) && (await loader.leftovers('timer-laps')).clean && same(await keysOf('plugins/timer-laps'), []));
check('the plugin that stayed kept its data', same(await keysOf('plugins/clock'), ['tables/ticks/last.json']));
await loader.uninstall('clock');

/* ------------------------------------------------------------------ no store: plugins still run, saving is not available */

const bareShell = createAmberxShell();
const bare = createPluginLoader({ shell: bareShell, source: () => [timer, clock] });
check('with no store the plugins still load', same(((await bare.loadAll()) as any).loaded, ['clock', 'timer']));
check('with no store, saving is not available', ((await bareShell.voice('start a timer for tea')) as any).code === 'not_available' && ((await bareShell.run('timer.settings.set', { key: 'minutes', value: 2 })) as any).code === 'not_available');
check('with no store, a command that saves nothing still runs', (await bareShell.run('timer.ask-tags')).ok === true);
const bareGone = await bare.uninstall('timer');
check('with no store, uninstall still works and says so', bareGone.ok === true && (bareGone as any).data === 'no store here' && (await bare.leftovers('timer')).data === null && bareShell.commands('timer').length === 0);
bare.dispose();
await bareShell.uninstall('clock');
check('a disposed loader stops listening', bare.plugins().some((p) => p.id === 'clock'));

/* ------------------------------------------------------------------ the loader itself keeps the rules */

const text: string = fs.readFileSync(path.join(here, 'amberx-plugin-loader.ts'), 'utf8');
const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
check('the loader stores nothing itself', !/\b(localStorage|sessionStorage|indexedDB|writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream)\b|document\s*\.\s*cookie/.test(code));
check('the loader loads no engine by itself', !/from\s+['"]\.\/engines\//.test(text) && !/import\(\s*['"`]\.\/engines\//.test(text));
check('the loader reaches the shell only through what it exports, and the contract and bus only as their own files', (text.match(/^import .*from '\.\/[^']+';$|^} from '\.\/[^']+';$/gm) ?? []).every((l) => /amberx-(shell|engines|plugin-contract|plugin-bus)'|\.\/settings-list'/.test(l)));
check('the loader names no plugin', !/plugins\/(?!\$\{|<)[a-z]/.test(code));

console.log(`amberx-plugin-loader: ${passed} passed, ${failed} failed`);
if (failed) (globalThis as any).process.exit(1);
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
