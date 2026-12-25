/**
 * Every app and every plugin has a full settings page, made by the framework from its settings list
 * (settings-list@1, settings-page@1).
 *
 *   npx -y tsx framework/core/settings-page.test.ts
 *
 * Fails when:
 *   - a kind of setting (switch, choice, number, text, color, time, list, file, key) takes a value that is not its
 *     own, or a spoken value is not read as its kind
 *   - a manifest that lists no settings and does not say why, or a setting without a plain name, default or level,
 *     passes the rule
 *   - an app, a plugin of an app or a plugin on its own has no page, or its page lacks its listed sections,
 *     Appearance, or (a plugin with a screen) Opens in
 *   - a listed setting is not drawn with the control of its kind, does not say whether it differs from its default,
 *     or has no Reset of its own when it does
 *   - a key kept on axHub is ever sent to a screen
 *   - search, changed only, reset one, reset all, Opens in or the desktop icon does not work, or not by voice
 *   - the Settings place does not list every app and plugin
 *   - anything is saved anywhere but the owner's own part of the store on axHub, a default leaves a row behind, or
 *     an uninstalled app leaves its listed values behind
 */
import { createAppSettings } from './amberx-settings';
import { createAmberxShell, type ShellStore } from './amberx-shell';
import { createPluginLoader, type PluginFolder, type PluginModule } from './amberx-plugin-loader';
import {
  LISTED_DOC, PAGE_COMMANDS, PAGE_DOC, SETTINGS_PAGE_FRAME, createSettingsPages, hasScreen, itemMatches, opensChoices, pageWindow,
  type ListedItem, type SettingsOwner, type SettingsPageScreen,
} from './settings-page';
import {
  NO_SETTINGS_KEY, OPENS_IN, SETTING_KINDS, SETTING_LEVELS, coerceListedValue, listedValueProblem, plainNameProblem, settingEntryProblems, settingSections,
  settingValueWords, settingsListOf, settingsListProblems, type ListedSetting,
} from './settings-list';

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

/* ------------------------------------------------------------------ the list (pure) */

const S = (type: string, more: Record<string, unknown> = {}): ListedSetting => ({ key: 'k', label: 'Thing', type, default: '', level: 'basic', ...more } as ListedSetting);
check('the nine kinds, the four levels', same(SETTING_KINDS, ['boolean', 'choice', 'number', 'text', 'color', 'time', 'list', 'file', 'secret']) && same(SETTING_LEVELS, ['simple', 'basic', 'developer', 'administrator']));
const good: Array<[ListedSetting, unknown]> = [
  [S('boolean'), true], [S('choice', { options: ['a', 'b'] }), 'b'], [S('number', { min: 1, max: 9 }), 5], [S('text'), 'x'], [S('color'), '#2266cc'],
  [S('time'), '07:30'], [S('list'), ['a', 'b']], [S('list'), []], [S('file'), ''], [S('file'), 'f_123'], [S('secret'), 'sk-abc'],
];
for (const [spec, v] of good) check(`${spec.type} takes ${JSON.stringify(v)}`, listedValueProblem(spec, v) === '', listedValueProblem(spec, v));
const bad: Array<[ListedSetting, unknown]> = [
  [S('boolean'), 'on'], [S('choice', { options: ['a', 'b'] }), 'c'], [S('number', { min: 1, max: 9 }), 10], [S('number', { min: 1 }), 0], [S('number'), '5'], [S('text'), 5],
  [S('color'), 'red'], [S('color'), '#26c'], [S('time'), '7:30'], [S('time'), '24:00'], [S('list'), 'a'], [S('list'), ['a', 'a']], [S('list', { max: 1 }), ['a', 'b']],
  [S('list'), ['']], [S('file'), '../x'], [S('secret'), 5],
];
for (const [spec, v] of bad) check(`${spec.type} refuses ${JSON.stringify(v)}`, listedValueProblem(spec, v) !== '');
check('spoken values are read as their kind', coerceListedValue(S('boolean'), 'Off') === false && coerceListedValue(S('number'), ' 12 ') === 12 && coerceListedValue(S('choice', { options: ['Bell', 'chime'] }), 'bell') === 'Bell'
  && coerceListedValue(S('color'), '26C') === '#2266cc' && coerceListedValue(S('color'), '#AABBCC') === '#aabbcc' && coerceListedValue(S('time'), '7:30') === '07:30' && coerceListedValue(S('time'), '7 pm') === '19:00'
  && coerceListedValue(S('time'), '12 am') === '00:00' && same(coerceListedValue(S('list'), 'red, green and blue'), ['red', 'green', 'blue']) && same(coerceListedValue(S('list'), 'nothing'), []));
check('what cannot be read comes back and fails', listedValueProblem(S('time'), coerceListedValue(S('time'), 'noon-ish')) !== '' && listedValueProblem(S('number'), coerceListedValue(S('number'), 'many')) !== '');
check('a value in words never says a key', settingValueWords(S('secret'), 'sk-abc') === 'Set' && settingValueWords(S('secret'), '') === 'Not set' && settingValueWords(S('boolean'), true) === 'On' && settingValueWords(S('number', { unit: 'minutes' }), 5) === '5 minutes' && settingValueWords(S('list'), []) === 'Nothing');

check('a plain name is words, not a name out of the code', plainNameProblem('Row height', 'rowHeight') === '' && plainNameProblem('rowHeight', 'rowHeight') !== '' && plainNameProblem('row_height') !== '' && plainNameProblem('rows.height') !== '' && plainNameProblem('') !== '' && plainNameProblem('Sound') === '');
const entry = (more: Record<string, unknown>) => ({ key: 'tone', label: 'Tone', type: 'text', default: '', level: 'basic', ...more });
check('a sound entry passes, strict or not', same(settingEntryProblems(entry({}), { strict: true }), []));
check('an entry needs a plain name, a default and a level (strict)', settingEntryProblems(entry({ label: 'tone' }), { strict: true }).length === 1 && settingEntryProblems({ key: 'tone', label: 'Tone', type: 'text', level: 'basic' }, { strict: true }).length === 1
  && settingEntryProblems({ key: 'tone', label: 'Tone', type: 'text', default: '' }, { strict: true }).length === 1 && settingEntryProblems({ key: 'tone', label: 'Tone', type: 'text', default: '' }).length === 0);
check('a key never ships in a manifest, and a file is picked on the page', settingEntryProblems(entry({ type: 'secret', default: 'sk-abc' })).length === 1 && settingEntryProblems(entry({ type: 'file', default: 'f1' })).length === 1 && settingEntryProblems(entry({ type: 'secret' })).length === 0);
check('a choice needs its options, a range is a range', settingEntryProblems(entry({ type: 'choice', default: 'a' })).length === 1 && settingEntryProblems(entry({ type: 'number', default: 5, min: 9, max: 1 })).length >= 1 && settingEntryProblems(entry({ type: 'bogus' })).length === 1);
check('the rule: it lists its settings or says why it has none', settingsListProblems({ id: 'x' }).length === 1 && same(settingsListProblems({ [NO_SETTINGS_KEY]: 'It only shows a clock and has nothing to choose.' }), []) && same(settingsListProblems({ settings: [entry({})] }), [])
  && settingsListProblems({ settings: [entry({})], [NO_SETTINGS_KEY]: 'It only shows a clock and has nothing to choose.' }).length === 1 && settingsListProblems({ [NO_SETTINGS_KEY]: 'none' }).length === 1 && settingsListProblems({ settings: [] }).length === 1);
check('a list may not name the framework\'s own Opens in, or a key twice', settingsListProblems({ settings: [entry({ key: 'placement' })] }).length === 1 && settingsListProblems({ settings: [entry({}), entry({})] }).length === 1);
check('settings sit in their sections, General when they name none', same(settingSections(settingsListOf({ settings: [entry({ key: 'a' }), entry({ key: 'b', section: 'Sound' }), entry({ key: 'c' })] }).settings).map((s) => [s.id, s.label, s.settings.map((x) => x.key)]), [['general', 'General', ['a', 'c']], ['sound', 'Sound', ['b']]]));
check('search looks at the name, the hint, the section and the value, never a key', itemMatches({ label: 'Row height', hint: 'How tall', value: 'compact' }, 'Screen', 'row tall') && itemMatches({ label: 'A', value: 'compact' }, 'Screen', 'COMPACT screen') && !itemMatches({ label: 'A', value: 'sk-abc', kind: 'secret' }, 'S', 'sk-abc') && !itemMatches({ label: 'A' }, 'S', 'zzz'));

/* ------------------------------------------------------------------ a shell with an app, its plugin, and a plugin on its own */

const data = new Map<string, unknown>();
const store = (owner: string): ShellStore & { list(o?: { prefix?: string }): Promise<{ items: Array<{ path: string }> }> } => ({
  value: async (rel, fallback = null) => (data.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${owner}|${rel}`))) : fallback),
  set: async (rel, v) => { data.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
  delete: async (rel) => { data.delete(`${owner}|${rel}`); },
  list: async (o = {}) => ({ items: [...data.keys()].filter((k) => k.startsWith(`${owner}|${o.prefix ?? ''}`)).map((k) => ({ path: k.slice(owner.length + 1) })) }),
});
const keys = () => [...data.keys()].sort();

const manifestOf = (m: Record<string, unknown>) => ({ $axf: 'amberx-plugin@1', version: '1.0.0', builtWith: { model: 'claude-fable-5-2', builtAt: '2026-12-25' }, ...m });
const heard: unknown[] = [];
const chimes: PluginFolder = {
  folder: 'chimes',
  manifest: manifestOf({
    id: 'chimes', label: 'Chimes', icon: 'bell',
    commands: [{ id: 'open', label: 'Open the chimes', phrases: ['chimes'] }, { id: 'key', label: 'Does it have its key' }],
    settings: [
      { key: 'sound', label: 'Sound', type: 'boolean', default: true, level: 'simple', hint: 'Play a sound when a chime is due.' },
      { key: 'tone', label: 'Tone', type: 'choice', options: ['bell', 'chime', 'gong', 'beep'], default: 'bell', level: 'simple', section: 'Sound' },
      { key: 'side', label: 'Side', type: 'choice', options: ['left', 'right'], default: 'left', level: 'basic' },
      { key: 'minutes', label: 'Default minutes', type: 'number', default: 5, min: 1, max: 120, step: 1, unit: 'minutes', level: 'basic', preview: 'A new chime rings after {value}.' },
      { key: 'title', label: 'Title', type: 'text', default: 'Chime', level: 'basic' },
      { key: 'tint', label: 'Tint', type: 'color', default: '#2266cc', level: 'developer' },
      { key: 'quiet', label: 'Quiet from', type: 'time', default: '22:00', level: 'developer' },
      { key: 'days', label: 'Days', type: 'list', default: ['monday'], max: 7, level: 'developer' },
      { key: 'sample', label: 'Sound file', type: 'file', default: '', level: 'administrator', accept: 'audio/*' },
      { key: 'apiKey', label: 'Service key', type: 'secret', default: '', level: 'administrator' },
    ],
  }),
  files: { 'index.ts': 'export const commands = {};\n' },
  load: (): PluginModule => ({
    commands: { open: () => ({}), key: async (_a, ctx) => ({ has: (await ctx.settings.get('apiKey')) === 'sk-live-1' }) },
    start(ctx) { ctx.on('chimes.settings.changed', (d) => heard.push(d)); },
  }),
};
const helper: PluginFolder = {
  folder: 'helper',
  manifest: manifestOf({ id: 'helper', label: 'Helper', app: 'notes', nav: { label: 'Helper', command: 'open' }, commands: [{ id: 'open', label: 'Open the helper' }], settings: [{ key: 'tips', label: 'Tips', type: 'boolean', default: true, level: 'simple' }, { key: 'depth', label: 'Depth', type: 'number', default: 2, level: 'administrator' }] }),
  files: { 'index.ts': 'export const commands = {};\n' },
  load: (): PluginModule => ({ commands: { open: () => ({}) } }),
};
const quiet: PluginFolder = {
  folder: 'quiet',
  manifest: manifestOf({ id: 'quiet', label: 'Quiet', app: 'notes', commands: [{ id: 'ping', label: 'Ping' }], [NO_SETTINGS_KEY]: 'It only answers a ping and has nothing to choose.' }),
  files: { 'index.ts': 'export const commands = {};\n' },
  load: (): PluginModule => ({ commands: { ping: () => ({}) } }),
};
const folders = [chimes, helper, quiet];
const NOTES = { id: 'notes', name: 'Notes', settings: [{ key: 'autosave', label: 'Save as I type', type: 'boolean', default: true, level: 'simple' }, { key: 'token', label: 'Sync key', type: 'secret', default: '', level: 'administrator' }] };

const shell = createAmberxShell({ store });
// a file store's two commands, as the host has them: an upload starts and a file has a name
const uploads: Array<Record<string, unknown>> = [];
shell.extend([
  { id: 'files.upload.begin', label: 'Start an upload', run: (args) => { uploads.push(args); return { upload: { owner: args.owner, id: `f_${uploads.length}`, url: '/api/files/x', chunk: 1024, received: 0 } }; } },
  { id: 'files.get', label: 'A file', run: (args) => ({ file: { id: args.id, name: uploads[Number(String(args.id).slice(2)) - 1]?.name } }) },
]);
shell.install({ id: 'notes', label: 'Notes', kind: 'app' });
const loader = createPluginLoader({ shell, source: () => folders, store });
let pagesLate: ReturnType<typeof createSettingsPages> | null = null;
const appSettings = createAppSettings({
  shell, store, sections: async (app, shown) => (pagesLate ? pagesLate.sections(app, shown) : []),
  listed: { changed: async (id) => (pagesLate ? pagesLate.listed.changed(id) : false), reset: async (id) => { await pagesLate?.listed.reset(id); } },
});
const ownersNow = (): SettingsOwner[] => [
  { id: 'notes', label: 'Notes', kind: 'app', manifest: NOTES },
  ...folders.map((f): SettingsOwner => { const m = f.manifest as any; return { id: m.id, label: m.label, kind: 'plugin', ...(m.app ? { app: m.app } : {}), ...(m.icon ? { icon: m.icon } : {}), manifest: m }; }),
];
const pages = createSettingsPages({ shell, settings: appSettings, owners: ownersNow, store });
pagesLate = pages;
const loaded = await loader.loadAll();
check('the plugins load', loaded.ok, JSON.stringify(loaded));
check('it says what it is, and every owner has a page', pages.pageFrame === SETTINGS_PAGE_FRAME && same(pages.owners().map((x) => x.id), ['notes', 'chimes', 'helper', 'quiet']));
check('every page command is registered with an address and words to say', Object.values(PAGE_COMMANDS).every((id) => { const c = shell.commands().find((x) => x.id === `amberx.${id}`); return !!c && !!c.address && c.phrases.length > 0; }));
check('where each owner shows and opens', pageWindow(ownersNow()[0]!) === 'notes' && pageWindow(ownersNow()[1]!) === 'chimes' && pageWindow(ownersNow()[2]!) === 'notes'
  && same(opensChoices(ownersNow()[1]!), ['window', 'tab', 'dialog']) && same(opensChoices(ownersNow()[2]!), ['app']) && hasScreen(ownersNow()[1]!) && hasScreen(ownersNow()[2]!) && !hasScreen(ownersNow()[3]!) && !hasScreen(ownersNow()[0]!));

const run = async (id: string, args: Record<string, unknown> = {}) => shell.run(id, args);
const windows = async () => (await shell.workspace()).windows.map((w) => ({ app: w.app }));
const pageOf = async (win: string) => (await pages.views(await windows()))[win] as SettingsPageScreen;
const items = (p: SettingsPageScreen) => p.sections.flatMap((s) => s.settings as unknown as ListedItem[]);
const item = (p: SettingsPageScreen, key: string) => items(p).find((i) => i.key === key)!;
const press = async (a: { command: string; args: Record<string, unknown> }, more: Record<string, unknown> = {}) => run(a.command, { ...a.args, ...more });

/* ------------------------------------------------------------------ a plugin on its own: its page in its own window */

let r = await shell.voice('chimes settings');
check('"chimes settings" opens the page in its own window', r.ok && (r as any).page === true && (await shell.workspace()).windows.some((w) => w.app === 'chimes'), JSON.stringify(r).slice(0, 300));
let p = await pageOf('chimes');
check('the page is open, with the level toolbar', p.open && p.levelBar && p.levels.length === 4 && p.owner.id === 'chimes' && p.owner.kind === 'plugin');
check('its sections: Appearance, its own (General, Sound), Opens in, then the rest', same(p.sections.map((s) => s.id).slice(0, 4), ['appearance', 'chimes-general', 'chimes-sound', 'chimes-opens']) && p.sections.some((s) => s.id === 'reset'), p.sections.map((s) => s.id).join(','));
const kinds = Object.fromEntries(items(p).filter((i) => i.owner === 'chimes').map((i) => [i.setting, i.kind]));
check('each kind has its control', same(kinds, { sound: 'switch', side: 'segmented', minutes: 'number', title: 'text', tint: 'color', quiet: 'time', days: 'words', sample: 'file', apiKey: 'secret', tone: 'select', placement: 'segmented', desktopIcon: 'switch' }), JSON.stringify(kinds));
check('a setting shows from its level up', item(p, 'chimes.sound').shown && item(p, 'chimes.minutes').shown && !item(p, 'chimes.tint').shown && !item(p, 'chimes.apiKey').shown);
check('every listed item has an address, its part of the asset, and says it is on its default', items(p).filter((i) => i.owner === 'chimes').every((i) => i.address.includes('/setting:') && i.part.startsWith('settings-page:') && i.changed === false && !i.reset));
check('a number carries its range and unit, and its preview', item(p, 'chimes.minutes').min === 1 && item(p, 'chimes.minutes').max === 120 && item(p, 'chimes.minutes').unit === 'minutes' && item(p, 'chimes.minutes').preview === 'A new chime rings after 5 minutes.');
check('the page says nothing differs', p.differs?.count === 0 && p.differs.words === 'Every setting is on its default' && p.search?.found === items(p).length);

// change one of each kind, the way the page does: the item's command, with a value
r = await press(item(p, 'chimes.sound').flip!);
check('a switch flips', r.ok && (await pageOf('chimes')).sections.length > 0 && item(await pageOf('chimes'), 'chimes.sound').value === false, JSON.stringify(r).slice(0, 200));
r = await press(item(p, 'chimes.tone').options!.find((x) => x.id === 'gong')!);
r = await press(item(p, 'chimes.minutes').change!, { value: '12' });
check('a number typed as text is read as a number', r.ok && (r as any).value === 12 && (r as any).message === 'Default minutes: 12 minutes.');
r = await press(item(p, 'chimes.minutes').change!, { value: 500 });
check('a number outside its range is refused, in words', !r.ok && r.code === 'invalid' && /120 at most/.test(r.message));
await press(item(p, 'chimes.tint').change!, { value: '#AA3311' });
await press(item(p, 'chimes.quiet').change!, { value: '9 pm' });
await press(item(p, 'chimes.days').change!, { value: ['monday', 'friday'] });
r = await press(item(p, 'chimes.apiKey').change!, { value: 'sk-live-1' });
check('a key is kept, and the answer does not carry it', r.ok && !JSON.stringify(r).includes('sk-live-1') && (r as any).set === true);
check('the plugin itself reads its key', ((await run('chimes.key')) as any).has === true);
check('the plugin hears every change', heard.length >= 6 && same(heard[0], { key: 'sound', value: false }));
r = await press(item(p, 'chimes.sample').actions![0]!, { name: 'ding.mp3', size: 2048, type: 'audio/mpeg' });
check('a file starts its upload in the plugin\'s own files and the setting holds its id', r.ok && (r as any).upload.id === 'f_1' && uploads[0]!.owner === 'plugins/chimes' && uploads[0]!.name === 'ding.mp3');

await run('amberx.settings.level', { app: 'chimes', level: 'administrator' });
p = await pageOf('chimes');
check('what changed says so, with what the default is and a Reset of its own', ['sound', 'tone', 'minutes', 'tint', 'quiet', 'days', 'sample', 'apiKey'].every((k) => item(p, `chimes.${k}`).changed && item(p, `chimes.${k}`).reset) && !item(p, 'chimes.title').changed && item(p, 'chimes.minutes').default === '5 minutes' && item(p, 'chimes.minutes').reset!.hint === 'Put Default minutes back to 5 minutes');
check('the values on the page are the saved ones', item(p, 'chimes.tone').value === 'gong' && item(p, 'chimes.minutes').value === 12 && item(p, 'chimes.tint').value === '#aa3311' && item(p, 'chimes.quiet').value === '21:00' && same(item(p, 'chimes.days').words, ['monday', 'friday']) && item(p, 'chimes.sample').value === 'ding.mp3');
check('a key is never on the page: only Set', item(p, 'chimes.apiKey').value === 'Set' && !JSON.stringify(p).includes('sk-live-1') && !JSON.stringify(await run('chimes.settings', { quiet: true })).includes('sk-live-1'));
check('the page counts what differs', p.differs?.count === 8 && p.differs.words === '8 settings differ from their defaults');
check('saved under the plugin\'s own owner, only what differs', same(Object.keys(data.get('plugins/chimes|settings.json') as object).sort(), ['apiKey', 'days', 'minutes', 'quiet', 'sample', 'sound', 'tint', 'tone']) && keys().every((k) => /^(plugins\/(chimes|helper|amberx-shell)|apps\/(notes|chimes))\|/.test(k)), keys().join(' '));

// search, and only what differs
r = await press(p.search!.find, { text: 'quiet' });
p = await pageOf('chimes');
check('search filters every section', r.ok && (r as any).found === 1 && same(items(p).map((i) => i.key), ['chimes.quiet']) && p.search!.text === 'quiet' && p.sections.length === 1);
await press(p.search!.find, { text: 'zzzz' });
p = await pageOf('chimes');
check('nothing found says so and what to do next', p.sections.length === 0 && /No setting matches "zzzz"/.test(p.search!.none ?? '') && p.search!.clear.label === 'Clear the search');
await press(p.search!.clear);
await shell.voice('show only changed settings');
p = await pageOf('chimes');
check('"show only changed settings" shows only what differs', p.search!.changedOnly && items(p).length === 8 && items(p).every((i) => i.changed));
await shell.voice('show every setting');
p = await pageOf('chimes');
check('"show every setting" brings the rest back', !p.search!.changedOnly && items(p).length > 8);
await run('amberx.settings.level', { app: 'chimes', level: 'simple' });
await shell.voice('search the settings for tint');
p = await pageOf('chimes');
check('a search looks through every level', items(p).length === 1 && item(p, 'chimes.tint').shown === true);
await shell.voice('clear the settings search');
await run('amberx.settings.level', { app: 'chimes', level: 'administrator' });

// reset one (with Undo), a key (asked first), then all
p = await pageOf('chimes');
r = await press(item(p, 'chimes.minutes').reset!);
check('reset one puts it back and offers Undo', r.ok && (r as any).reset === true && typeof (r as any).said === 'string' && (r as any).undo?.args.value === 12 && item(await pageOf('chimes'), 'chimes.minutes').value === 5);
await run(`amberx.${(r as any).undo.command}`, (r as any).undo.args);
check('Undo brings it back', item(await pageOf('chimes'), 'chimes.minutes').value === 12);
r = await press(item(p, 'chimes.apiKey').reset!);
check('removing a key is asked first', r.ok && (r as any).needsConfirm === true && item(await pageOf('chimes'), 'chimes.apiKey').value === 'Set' && !!item(p, 'chimes.apiKey').reset!.confirm);
r = await press(item(p, 'chimes.apiKey').reset!, { confirm: true });
check('confirmed, the key is gone', r.ok && (r as any).reset === true && !(r as any).undo && item(await pageOf('chimes'), 'chimes.apiKey').value === 'Not set' && ((await run('chimes.key')) as any).has === false);
r = await shell.voice('change the setting title to Wake up');
check('"change the setting title to wake up" changes it by voice', r.ok && item(await pageOf('chimes'), 'chimes.title').value === 'wake up', JSON.stringify(r).slice(0, 200));
r = await shell.voice('reset the setting title');
check('"reset the setting title" puts it back by voice', r.ok && item(await pageOf('chimes'), 'chimes.title').value === 'Chime');

// Opens in, and the icon on the desktop
p = await pageOf('chimes');
check('a plugin on its own opens in its own window, a tab or a dialog', same(item(p, 'chimes.placement').options!.map((x) => x.id), ['window', 'tab', 'dialog']) && item(p, 'chimes.placement').value === 'window' && p.placement === 'window');
r = await press(item(p, 'chimes.placement').options!.find((x) => x.id === 'dialog')!);
p = await pageOf('chimes');
check('a pick is saved and the window is told', r.ok && p.placement === 'dialog' && same(data.get(`plugins/chimes|${PAGE_DOC}`), { placement: 'dialog' }) && item(p, 'chimes.placement').changed && !!item(p, 'chimes.placement').reset && (await pages.placement('chimes')) === 'dialog');
r = await shell.voice('opens in a tab');
check('"opens in a tab" picks it by voice', r.ok && (await pageOf('chimes')).placement === 'tab', JSON.stringify(r).slice(0, 200));
r = await run('amberx.settings.opens', { owner: 'chimes', in: 'app' });
check('inside an app is refused for a plugin on its own, in words', !r.ok && r.code === 'not_available' && /stands on its own/.test(r.message));
r = await shell.voice('opens in its own window');
check('the default leaves no row', r.ok && !data.has(`plugins/chimes|${PAGE_DOC}`));
r = await press(item(p, 'chimes.desktopIcon').flip!);
check('the icon comes off the desktop', r.ok && (r as any).icon === false && !(await shell.desktop()).tiles.some((t) => t.id === 'chimes') && item(await pageOf('chimes'), 'chimes.desktopIcon').value === false && item(await pageOf('chimes'), 'chimes.desktopIcon').changed);
r = await shell.voice('show the desktop icon');
check('"show the desktop icon" puts it back by voice', r.ok && (await shell.desktop()).tiles.some((t) => t.id === 'chimes'));

// Reset settings (the default interface's) covers the listed ones too
await run('amberx.settings.opens', { owner: 'chimes', in: 'dialog' });
r = await run('amberx.settings.reset', { app: 'chimes' });
check('Reset settings asks first when only listed settings differ', r.ok && (r as any).needsConfirm === true && item(await pageOf('chimes'), 'chimes.tone').value === 'gong');
r = await run('amberx.settings.reset', { app: 'chimes', confirm: true });
p = await pageOf('chimes');
check('confirmed, every listed setting and Opens in are back on their defaults, with no row left', r.ok && p.differs?.count === 0 && p.placement === 'window' && !data.has('plugins/chimes|settings.json') && !data.has(`plugins/chimes|${PAGE_DOC}`), keys().join(' '));

/* ------------------------------------------------------------------ an app: its own listed settings and its plugins */

r = await shell.voice('notes settings');
p = await pageOf('notes');
check('an app\'s page has its listed section and lists its plugins', r.ok && p.open && p.owner.kind === 'app' && same(p.sections.map((s) => s.id).slice(0, 3), ['appearance', 'notes-general', 'notes-plugins']) && !p.sections.some((s) => s.id.endsWith('-opens')), p.sections.map((s) => s.id).join(','));
check('each plugin of the app has the way to its page, and says what it has', same(items(p).filter((i) => i.setting === 'page').map((i) => [i.owner, i.hint]), [['helper', 'Helper: 2 settings of its own.'], ['quiet', 'Quiet: It only answers a ping and has nothing to choose.']]));
r = await press(item(p, 'notes.autosave').flip!);
await run('amberx.settings.set', { owner: 'notes', key: 'token', value: 'tok-9' });
check('an app\'s listed values are a document under its own owner, only what differs', r.ok && same(data.get(`apps/notes|${LISTED_DOC}`), { autosave: false, token: 'tok-9' }) && (await pages.value('notes', 'token')) === 'tok-9' && !JSON.stringify(await pageOf('notes')).includes('tok-9'));
await run('amberx.settings.restore', { owner: 'notes', key: 'autosave' });
check('back on its default, the row is gone', same(data.get(`apps/notes|${LISTED_DOC}`), { token: 'tok-9' }));

/* ------------------------------------------------------------------ a plugin of an app: its page in the app's window */

r = await press(item(p, 'helper.page').action!);
p = await pageOf('notes');
check('a plugin of an app has its page in the app\'s window', r.ok && (r as any).app === 'notes' && p.open && p.label === 'Helper settings' && p.owner.id === 'helper' && p.owner.app === 'notes');
check('its sections: its own, Appearance (its app\'s), Opens in, Reset', same(p.sections.map((s) => s.id), ['helper-general', 'appearance', 'helper-opens', 'helper-reset']) && /wears its look/.test(p.sections[1]!.settings[0]!.hint));
check('it opens inside its app and says so', item(p, 'helper.placement').kind === 'info' && item(p, 'helper.placement').value === 'Inside Notes' && p.placement === 'app');
check('the app\'s level toolbar is the page\'s', p.levels.length === 4 && !item(p, 'helper.depth').shown && item(p, 'helper.tips').shown);
await press(item(p, 'helper.tips').flip!);
r = await press(item(p, 'helper.reset').action!);
check('Reset asks first', r.ok && (r as any).needsConfirm === true && item(await pageOf('notes'), 'helper.tips').value === false);
r = await press(item(p, 'helper.reset').action!, { confirm: true });
check('then puts every setting of the plugin back', r.ok && (r as any).reset === true && item(await pageOf('notes'), 'helper.tips').value === true && !data.has('plugins/helper|settings.json'));
r = await press(p.close);
p = await pageOf('notes');
check('Back closes the plugin\'s page', r.ok && !p.open && p.owner.id === 'notes');
r = await shell.voice('helper settings');
check('"helper settings" opens it by voice', r.ok && (await pageOf('notes')).label === 'Helper settings', JSON.stringify(r).slice(0, 200));
await run('amberx.settings.open', { app: 'notes' });
check('a right-click on the window offers its page, its plugins\' pages in a submenu, and all settings', same((await pageOf('notes')).menu.map((m) => [m.id, m.label, (m.items ?? []).map((x) => x.label)]), [['settings', 'Notes settings', []], ['plugins', 'Plugin settings', ['Helper settings', 'Quiet settings']], ['all', 'All settings', []]]));
check('the app\'s own gear shows the app\'s page again', (await pageOf('notes')).owner.id === 'notes' && (await pageOf('notes')).open);
r = await shell.voice('quiet settings');
p = await pageOf('notes');
check('a plugin with no settings has its page too, and says why it has none', r.ok && p.label === 'Quiet settings' && p.none === 'It only answers a ping and has nothing to choose.' && same(p.sections.map((s) => s.id), ['appearance']));
r = await run('amberx.settings.show', { owner: 'nobody' });
check('something that is not installed answers not available, in words', !r.ok && r.code === 'not_available' && /all settings/.test(r.message));

/* ------------------------------------------------------------------ the Settings place */

check('the place is closed until asked for', (await pages.place()).toggle.on === false && !(await pages.place()).screen);
r = await shell.voice('all settings');
const place = await pages.place();
check('"all settings" lists every app and plugin, apps first with their plugins', r.ok && place.toggle.on && same(place.screen!.rows.map((x) => [x.id, x.kind, x.where]), [['notes', 'App', 'An app'], ['helper', 'Plugin', 'Part of Notes'], ['quiet', 'Plugin', 'Part of Notes'], ['chimes', 'Plugin', 'A plugin on its own']]));
check('each row says what it has', same(place.screen!.rows.map((x) => x.words), ['2 settings, 1 changed', '2 settings, all on their defaults', 'It only answers a ping and has nothing to choose.', '10 settings, all on their defaults']));
r = await press(place.screen!.rows[3]!.open);
check('a row opens that page and the place closes', r.ok && (r as any).app === 'chimes' && !(await pages.place()).screen && (await pageOf('chimes')).open);
await shell.voice('all settings');
r = await shell.voice('close all settings');
check('"close all settings" closes it', r.ok && !(await pages.place()).screen);
await shell.voice('all settings');
const back = (await pages.place()).screen!.close;
check('its Back to desktop is the desktop\'s own command, and showing the desktop closes it', back.command === 'amberx.desktop' && (await press(back)).ok && !(await pages.place()).screen);
await shell.voice('all settings');
check('something else on the desktop (the skin preview) closes it', !(await pages.place({ covered: true })).screen && !(await pages.place()).screen);

/* ------------------------------------------------------------------ what leaves, leaves whole */

check('before: the app has its listed values', (await pages.listedLeft('notes')) === true);
await shell.uninstall('notes');
await pages.idle();
await loader.idle();
check('an uninstalled app leaves no listed value, and its plugins no page', (await pages.listedLeft('notes')) === false && same(pages.owners().map((x) => x.id), ['chimes']), keys().join(' '));
await loader.uninstall('chimes');
check('an uninstalled plugin leaves nothing', !keys().some((k) => k.startsWith('plugins/chimes|')) && pages.owners().length === 0, keys().join(' '));
check('the Opens in choices are the four of the list', same(OPENS_IN.map((c) => c.id), ['window', 'tab', 'dialog', 'app']));

console.log(`settings-page: ${passed} passed, ${failed} failed`);
if (failed) (globalThis as any).process.exit(1);
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
