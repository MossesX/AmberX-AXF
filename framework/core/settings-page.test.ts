/**
 * Every app and every plugin has a full settings page, made by the framework from its settings list
 * (settings-list@1, settings-page@1).
 *
 *   npx -y tsx framework/core/settings-page.test.ts
 *
 * Fails when:
 *   - a kind of setting (switch, choice, number, text, color, time, list, file, key) takes a value that is not its
 *     own, or a spoken value is not read as its kind
 *   - a manifest that lists no settings and does not say why, or a setting without a plain name or a default,
 *     passes the rule; or a manifest that still names a level (from before Dec 31 2026) is not read
 *   - an app, a plugin of an app or a plugin on its own has no page, or its page lacks its listed sections or
 *     (a plugin with a screen of its own) Show on desktop
 *   - any page has a level toolbar, a level command or a setting held back by a level: every setting always shows
 *   - any page has Where it opens, its command or its voice words are still there, or a choice saved before is
 *     read, breaks a page or stays on axHub
 *   - on the desktop any page shows Appearance (the shared Skin and Light or dark): an app's, a plugin's on its own,
 *     a plugin's of an app, an app added later; a look an app was given before is worn there, or is deleted; a
 *     setting an owner lists that only happens to be about looks is taken off its page; or an app opened on its
 *     own, outside the desktop, loses its Appearance
 *   - a listed setting is not drawn with the control of its kind, does not say whether it differs from its default,
 *     or has no Reset of its own when it does
 *   - a key kept on axHub is ever sent to a screen
 *   - search, changed only, reset one, reset all or the desktop icon does not work, or not by voice
 *   - the Settings place does not list every app and plugin
 *   - anything is saved anywhere but the owner's own part of the store on axHub, a default leaves a row behind, or
 *     an uninstalled app leaves its listed values behind
 */
import { createAppSettings } from './amberx-settings';
import { createAmberxShell, type ShellStore } from './amberx-shell';
import { createPluginLoader, type PluginFolder, type PluginModule } from './amberx-plugin-loader';
import { pluginManifestFindings } from './amberx-plugin-contract';
import {
  LISTED_DOC, PAGE_COMMANDS, RETIRED_PAGE_DOC, SETTINGS_PAGE_FRAME, createSettingsPages, hasScreen, itemMatches, pageWindow,
  type ListedItem, type SettingsOwner, type SettingsPageScreen,
} from './settings-page';
import {
  NO_SETTINGS_KEY, RETIRED_PLACEMENT_KEY, RETIRED_SETTING_LEVELS, SETTING_KINDS, coerceListedValue, listedValueProblem, plainNameProblem, settingEntryProblems, settingSections,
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

const S = (type: string, more: Record<string, unknown> = {}): ListedSetting => ({ key: 'k', label: 'Thing', type, default: '', ...more } as ListedSetting);
check('the nine kinds; the four levels are only what an old manifest may still say', same(SETTING_KINDS, ['boolean', 'choice', 'number', 'text', 'color', 'time', 'list', 'file', 'secret']) && same(RETIRED_SETTING_LEVELS, ['simple', 'basic', 'developer', 'administrator']));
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
const entry = (more: Record<string, unknown>) => ({ key: 'tone', label: 'Tone', type: 'text', default: '', ...more });
check('a sound entry passes, strict or not', same(settingEntryProblems(entry({}), { strict: true }), []));
check('an entry needs a plain name and a default (strict); it needs no level', settingEntryProblems(entry({ label: 'tone' }), { strict: true }).length === 1 && settingEntryProblems({ key: 'tone', label: 'Tone', type: 'text' }, { strict: true }).length === 1
  && same(settingEntryProblems({ key: 'tone', label: 'Tone', type: 'text', default: '' }, { strict: true }), []) && settingEntryProblems({ key: 'tone', label: 'Tone', type: 'text', default: '' }).length === 0);
check('a level from before is read and ignored: the entry is sound and what the framework keeps of it has no level', RETIRED_SETTING_LEVELS.every((level) => same(settingEntryProblems(entry({ level }), { strict: true }), []) && !('level' in settingsListOf({ settings: [entry({ level })] }).settings[0]!))
  && settingEntryProblems(entry({ level: 'guru' })).length === 1);
check('a key never ships in a manifest, and a file is picked on the page', settingEntryProblems(entry({ type: 'secret', default: 'sk-abc' })).length === 1 && settingEntryProblems(entry({ type: 'file', default: 'f1' })).length === 1 && settingEntryProblems(entry({ type: 'secret' })).length === 0);
check('a choice needs its options, a range is a range', settingEntryProblems(entry({ type: 'choice', default: 'a' })).length === 1 && settingEntryProblems(entry({ type: 'number', default: 5, min: 9, max: 1 })).length >= 1 && settingEntryProblems(entry({ type: 'bogus' })).length === 1);
check('the rule: it lists its settings or says why it has none', settingsListProblems({ id: 'x' }).length === 1 && same(settingsListProblems({ [NO_SETTINGS_KEY]: 'It only shows a clock and has nothing to choose.' }), []) && same(settingsListProblems({ settings: [entry({})] }), [])
  && settingsListProblems({ settings: [entry({})], [NO_SETTINGS_KEY]: 'It only shows a clock and has nothing to choose.' }).length === 1 && settingsListProblems({ [NO_SETTINGS_KEY]: 'none' }).length === 1 && settingsListProblems({ settings: [] }).length === 1);
check('a list may not name a setting for where it opens (there is none), the framework\'s own Show on desktop, or a key twice', RETIRED_PLACEMENT_KEY === 'placement' && settingsListProblems({ settings: [entry({ key: 'placement' })] }).length === 1 && settingsListProblems({ settings: [entry({ key: 'desktopIcon' })] }).length === 1 && settingsListProblems({ settings: [entry({}), entry({})] }).length === 1);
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
// (the pages are the desktop's: the app settings under them are made for the desktop)
// Notes was given a look of its own before the desktop set the look for everything on it
data.set('apps/notes|settings.json', { 'appearance.mode': 'dark' });
const appSettings = createAppSettings({
  shell, store, desktop: true, sections: async (app) => (pagesLate ? pagesLate.sections(app) : []),
  listed: { changed: async (id) => (pagesLate ? pagesLate.listed.changed(id) : false), reset: async (id) => { await pagesLate?.listed.reset(id); } },
});
const laterOwners: SettingsOwner[] = [];
const ownersNow = (): SettingsOwner[] => [
  { id: 'notes', label: 'Notes', kind: 'app', manifest: NOTES },
  ...laterOwners,
  ...folders.map((f): SettingsOwner => { const m = f.manifest as any; return { id: m.id, label: m.label, kind: 'plugin', ...(m.app ? { app: m.app } : {}), ...(m.icon ? { icon: m.icon } : {}), manifest: m }; }),
];
const pages = createSettingsPages({ shell, settings: appSettings, owners: ownersNow, store });
pagesLate = pages;
const loaded = await loader.loadAll();
check('the plugins load', loaded.ok, JSON.stringify(loaded));
check('it says what it is, and every owner has a page', pages.pageFrame === SETTINGS_PAGE_FRAME && same(pages.owners().map((x) => x.id), ['notes', 'chimes', 'helper', 'quiet']));
check('every page command is registered with an address and words to say', Object.values(PAGE_COMMANDS).every((id) => { const c = shell.commands().find((x) => x.id === `amberx.${id}`); return !!c && !!c.address && c.phrases.length > 0; }));
check('where each owner\'s page shows', pageWindow(ownersNow()[0]!) === 'notes' && pageWindow(ownersNow()[1]!) === 'chimes' && pageWindow(ownersNow()[2]!) === 'notes'
  && hasScreen(ownersNow()[1]!) && hasScreen(ownersNow()[2]!) && !hasScreen(ownersNow()[3]!) && !hasScreen(ownersNow()[0]!));

const run = async (id: string, args: Record<string, unknown> = {}) => shell.run(id, args);
const windows = async () => (await shell.workspace()).windows.map((w) => ({ app: w.app }));
const pageOf = async (win: string) => (await pages.views(await windows()))[win] as SettingsPageScreen;
const items = (p: SettingsPageScreen) => p.sections.flatMap((s) => s.settings as unknown as ListedItem[]);
const item = (p: SettingsPageScreen, key: string) => items(p).find((i) => i.key === key)!;
/** No shared look on a page: no Appearance section, and no Skin or Light or dark setting in any section. */
const noLook = (pg: SettingsPageScreen | null | undefined) => !!pg && !pg.sections.some((s) => s.id === 'appearance' || s.label === 'Appearance') && !pg.sections.some((s) => s.settings.some((i) => i.key.startsWith('appearance.'))) && pg.skin === null && pg.mode === null;
const press = async (a: { command: string; args: Record<string, unknown> }, more: Record<string, unknown> = {}) => run(a.command, { ...a.args, ...more });

/* ------------------------------------------------------------------ a plugin on its own: its page in its own window */

// saved before Dec 31 2026: where Chimes opens, and the level Chimes' page was at with its level toolbar hidden
data.set(`plugins/chimes|${RETIRED_PAGE_DOC}`, { [RETIRED_PLACEMENT_KEY]: 'dialog' });
data.set('apps/chimes|settings.json', { level: 'simple', levelBar: false });
const gone = (id: string) => !shell.commands().some((c) => c.id === id);
check('there is no level command, no level toolbar command and no Where it opens command', gone('amberx.settings.level') && gone('amberx.settings.levelbar') && gone('amberx.settings.opens') && gone('amberx.desktop.settings.level') && gone('amberx.desktop.settings.levelbar'));
check('no command is said with the words of a level or of Where it opens', !shell.commands().some((c) => c.phrases.some((ph) => /\blevel toolbar\b|\bsettings level\b|\blevel settings\b|^opens? (?:it |this )?in\b/.test(ph))), shell.commands().filter((c) => c.phrases.some((ph) => /level|opens? (?:it |this )?in\b/.test(ph))).map((c) => c.id).join(' '));

let r = await shell.voice('chimes settings');
check('"chimes settings" opens the page in its own window', r.ok && (r as any).page === true && (await shell.workspace()).windows.some((w) => w.app === 'chimes'), JSON.stringify(r).slice(0, 300));
let p = await pageOf('chimes');
check('the page is open, and has no level toolbar and no level', p.open && !('levelBar' in p) && !('levels' in p) && !('level' in p) && p.owner.id === 'chimes' && p.owner.kind === 'plugin');
check('a level and a hidden level toolbar saved before break nothing: the page is whole, and a save keeps neither', items(p).length >= 11 && !('placement' in p));
check('its sections: its own (General, Sound), Desktop (its icon), then the rest; none is Opens in', same(p.sections.map((s) => s.id).slice(0, 3), ['chimes-general', 'chimes-sound', 'chimes-desktop']) && p.sections.some((s) => s.id === 'reset') && !p.sections.some((s) => /opens/i.test(s.id) || /opens in/i.test(s.label)), p.sections.map((s) => s.id).join(','));
check('on the desktop a plugin on its own has no Appearance', noLook(p), p.sections.map((s) => s.id).join(','));
check('a setting of its own that only happens to be about looks (its tint) stays on its page', item(p, 'chimes.tint')?.kind === 'color' && p.sections.some((s) => s.id === 'chimes-general' && s.settings.some((i) => i.key === 'chimes.tint')));
const kinds = Object.fromEntries(items(p).filter((i) => i.owner === 'chimes').map((i) => [i.setting, i.kind]));
check('each kind has its control', same(kinds, { sound: 'switch', side: 'segmented', minutes: 'number', title: 'text', tint: 'color', quiet: 'time', days: 'words', sample: 'file', apiKey: 'secret', tone: 'select', desktopIcon: 'switch' }), JSON.stringify(kinds));
check('every setting shows, whatever level its manifest still names, and none says a level', ['sound', 'minutes', 'tint', 'quiet', 'days', 'sample', 'apiKey'].every((k) => !!item(p, `chimes.${k}`)) && p.sections.every((sec) => sec.settings.every((i) => !('level' in i) && !('shown' in i))), JSON.stringify(p.sections.flatMap((sec) => sec.settings.filter((i) => 'level' in i || 'shown' in i).map((i) => i.key))));
check('Where it opens is on no page, and a choice saved before is not read and is taken off axHub', !items(p).some((i) => /placement$/.test(i.key) || /where it opens/i.test(i.label)) && !data.has(`plugins/chimes|${RETIRED_PAGE_DOC}`), keys().join(' '));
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
await shell.voice('search the settings for tint');
p = await pageOf('chimes');
check('a search finds a setting an old manifest put at Developer', items(p).length === 1 && item(p, 'chimes.tint').kind === 'color');
await shell.voice('clear the settings search');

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

// no Where it opens; the icon on the desktop
p = await pageOf('chimes');
r = await shell.voice('opens in a tab');
check('"opens in a tab" is not a command any more, and nothing is saved by it', (!r.ok || (r as any).command !== 'amberx.settings.opens') && !data.has(`plugins/chimes|${RETIRED_PAGE_DOC}`) && !('placement' in (await pageOf('chimes'))), JSON.stringify(r).slice(0, 200));
r = await run('amberx.settings.opens', { owner: 'chimes', in: 'dialog' });
check('the command itself is gone: it answers that there is no such command', !r.ok && !data.has(`plugins/chimes|${RETIRED_PAGE_DOC}`), JSON.stringify(r).slice(0, 200));
r = await press(item(p, 'chimes.desktopIcon').flip!);
check('the icon comes off the desktop', r.ok && (r as any).icon === false && !(await shell.desktop()).tiles.some((t) => t.id === 'chimes') && item(await pageOf('chimes'), 'chimes.desktopIcon').value === false && item(await pageOf('chimes'), 'chimes.desktopIcon').changed);
r = await shell.voice('show the desktop icon');
check('"show the desktop icon" puts it back by voice', r.ok && (await shell.desktop()).tiles.some((t) => t.id === 'chimes'));

// Reset settings (the default interface's) covers the listed ones too
r = await run('amberx.settings.reset', { app: 'chimes' });
check('Reset settings asks first when only listed settings differ', r.ok && (r as any).needsConfirm === true && item(await pageOf('chimes'), 'chimes.tone').value === 'gong');
r = await run('amberx.settings.reset', { app: 'chimes', confirm: true });
p = await pageOf('chimes');
check('confirmed, every listed setting is back on its default, with no row left (the old level rows went with it)', r.ok && p.differs?.count === 0 && !data.has('plugins/chimes|settings.json') && !data.has('apps/chimes|settings.json') && !data.has(`plugins/chimes|${RETIRED_PAGE_DOC}`), keys().join(' '));

/* ------------------------------------------------------------------ an app: its own listed settings and its plugins */

r = await shell.voice('notes settings');
p = await pageOf('notes');
check('an app\'s page has its listed section and lists its plugins', r.ok && p.open && p.owner.kind === 'app' && same(p.sections.map((s) => s.id).slice(0, 2), ['notes-general', 'notes-plugins']) && !p.sections.some((s) => s.id.endsWith('-opens') || s.id.endsWith('-desktop')), p.sections.map((s) => s.id).join(','));
check('on the desktop an app has no Appearance', noLook(p), p.sections.map((s) => s.id).join(','));
check('the look the app was given before is not worn on the desktop, and not deleted', same(await pages.looks(), {}) && same(await pages.skins(), {}) && same(await pages.ownLooks(), { notes: { skin: null, mode: 'dark' } }) && same(data.get('apps/notes|settings.json'), { 'appearance.mode': 'dark' }));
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
check('its sections: its own, Reset (it has no window of its own, so no icon to show)', same(p.sections.map((s) => s.id), ['helper-general', 'helper-reset']));
check('on the desktop a plugin of an app has no Appearance', noLook(p));
check('it has no Where it opens, not even to say Inside Notes', !items(p).some((i) => /placement$/.test(i.key)) && !('placement' in p));
check('it has no level toolbar, and a setting its manifest put at Administrator shows', !('levels' in p) && !('levelBar' in p) && item(p, 'helper.depth')?.kind === 'number' && item(p, 'helper.tips')?.kind === 'switch');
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
check('a plugin with no settings has its page too, and says why it has none', r.ok && p.label === 'Quiet settings' && p.none === 'It only answers a ping and has nothing to choose.' && same(p.sections.map((s) => s.id), []) && noLook(p));
r = await run('amberx.settings.show', { owner: 'nobody' });
check('something that is not installed answers not available, in words', !r.ok && r.code === 'not_available' && /all settings/.test(r.message));

/* ------------------------------------------------------------------ the Settings place */

check('the place is closed until asked for', (await pages.place()).toggle.on === false && !(await pages.place()).screen);
r = await shell.voice('all settings');
const place = await pages.place();
check('"all settings" lists Desktop settings first, then every app and plugin, apps first with their plugins', r.ok && place.toggle.on && same(place.screen!.rows.map((x) => [x.id, x.kind, x.where]), [['amberx-desktop', 'Desktop', 'This desktop'], ['notes', 'App', 'An app'], ['helper', 'Plugin', 'Part of Notes'], ['quiet', 'Plugin', 'Part of Notes'], ['chimes', 'Plugin', 'A plugin on its own']]));
check('each row says what it has', same(place.screen!.rows.slice(1).map((x) => x.words), ['2 settings, 1 changed', '2 settings, all on their defaults', 'It only answers a ping and has nothing to choose.', '10 settings, all on their defaults']));
// (its Polish section has quiet hours: the plugin called quiet can only be told from them by what is around it, so
// the section is looked through for the other three)
const { polish: lookPolish, ...lookBox } = place.screen!.appearance ?? ({} as NonNullable<typeof place.screen>['appearance'] & object);
check('Appearance is first of all, in a box of its own, and names no app or plugin', place.screen!.appearance?.id === 'appearance' && !/notes|helper|quiet|chimes/i.test(JSON.stringify(lookBox)) && !/\b(?:notes|helper|chimes)\b/i.test(JSON.stringify(lookPolish ?? {})));
check('…with Polish under the skin and its side (polish-panel@1)', lookPolish?.$axf === 'polish-panel@1' && lookPolish.look[0]!.key === 'polish.level');
r = await press(place.screen!.rows[4]!.open);
// its window is not open: the page comes up by itself, a dialog over the list, which stays; a window is made only to carry it
const chimesWindows = async () => (await shell.workspace()).windows.filter((w) => w.app === 'chimes');
check('a row opens that page by itself, over the place, which stays open', r.ok && (r as any).app === 'chimes' && Boolean((await pages.place()).screen) && (await pageOf('chimes')).open && (await pageOf('chimes')).alone?.made === true && (await pageOf('chimes')).close.hint === 'Back to Settings' && (await chimesWindows()).length === 1, JSON.stringify((await pageOf('chimes')).alone));
r = await press((await pageOf('chimes')).close);
check('its Back closes the page and the window made for it: nothing anybody did not ask for is left open, and the place is still there', r.ok && (await chimesWindows()).length === 0 && Boolean((await pages.place()).screen), JSON.stringify(await chimesWindows()));
r = await press(place.screen!.rows[4]!.open);
r = await shell.voice('close settings');
check('"close settings" does the same', r.ok && (await chimesWindows()).length === 0 && Boolean((await pages.place()).screen), JSON.stringify([r.message, await chimesWindows()]));
// a window that was put away (the place puts every window away) is put away again
await run('amberx.open', { app: 'chimes' });
await shell.voice('all settings');
r = await press(place.screen!.rows[4]!.open);
check('a window that was put away carries the page without coming up', r.ok && (await pageOf('chimes')).alone?.made === false);
r = await press((await pageOf('chimes')).close);
check('and is put away again when the page closes', r.ok && !(await pageOf('chimes')).open && (await chimesWindows()).length === 1 && (await chimesWindows()).every((w) => w.minimized), JSON.stringify(await chimesWindows()));
for (const w of await chimesWindows()) await run('amberx.window.close', { window: w.key ?? w.app });
r = await press(place.screen!.rows[4]!.open);
r = await press(place.screen!.rows[1]!.open);
check('one settings page at a time: the next one replaces it, and the window made for the first goes', r.ok && (await chimesWindows()).length === 0 && (await pageOf((r as any).app)).open, JSON.stringify(await chimesWindows()));
await press((await pageOf((r as any).app)).close);
await run('amberx.open', { app: 'chimes' });
r = await run('amberx.settings.show', { owner: 'chimes' });
check('asked for while its window is in sight, the page is over its window as before (not by itself), and the place closes', r.ok && (await pageOf('chimes')).open && (await pageOf('chimes')).alone === undefined && !(await pages.place()).screen);
await press((await pageOf('chimes')).close);
check('and closing it leaves that window open', (await chimesWindows()).some((w) => !w.minimized));
await shell.voice('all settings');
r = await shell.voice('close all settings');
check('"close all settings" closes it', r.ok && !(await pages.place()).screen);
await shell.voice('all settings');
const back = (await pages.place()).screen!.close;
check('its Back to desktop is the desktop\'s own command, and showing the desktop closes it', back.command === 'amberx.desktop' && (await press(back)).ok && !(await pages.place()).screen);
await shell.voice('all settings');
check('something else on the desktop (the skin preview) closes it', !(await pages.place({ covered: true })).screen && !(await pages.place()).screen);

/* ------------------------------------------------------------------ on the desktop the look is the desktop's alone */

// an app added later has no Appearance either
shell.install({ id: 'later', label: 'Later', kind: 'app' });
laterOwners.push({ id: 'later', label: 'Later', kind: 'app', manifest: { id: 'later', name: 'Later', settings: [{ key: 'rowHeight', label: 'Row height', type: 'choice', options: ['compact', 'comfortable'], default: 'compact', level: 'simple' }] } });
r = await shell.voice('later settings');
p = await pageOf('later');
check('an app added later has its page on the desktop with no Appearance', r.ok && p.open && noLook(p) && same(p.sections.map((s) => s.id), ['later-general', 'notifications', 'about', 'reset']), p?.sections.map((s) => s.id).join(','));
check('its own row height, which only happens to be about looks, is on its page', item(p, 'later.rowHeight')?.kind === 'segmented');
// every page there is, one after the other: none shows it
{
  const shows: string[] = [];
  for (const ow of pages.owners()) {
    const opened = await run('amberx.settings.show', { owner: ow.id });
    const pg = (opened as any).settings as SettingsPageScreen | null;
    if (!opened.ok || !pg?.open || pg.owner.id !== ow.id || !noLook(pg)) shows.push(ow.id);
  }
  check('no settings page on the desktop shows Appearance: every app and every plugin', same(shows, []) && pages.owners().length === 5, shows.join(','));
}
check('Appearance is only at the top of the Settings place', ((await run('amberx.settings.all')) as any).place.screen.appearance?.id === 'appearance' && appSettings.onDesktop === true && pages.onDesktop === true);
// by voice the skin and the side are the whole desktop's: the app on top is not given one
r = await run('amberx.settings.mode', { app: 'notes', mode: 'light' });
check('"dark mode" for an app is the desktop\'s now: this desktop has no skins, so it says so and the app\'s own stays as it was', !r.ok && r.code === 'not_available' && same(data.get('apps/notes|settings.json'), { 'appearance.mode': 'dark' }), JSON.stringify(r).slice(0, 200));
await shell.uninstall('later');
laterOwners.length = 0;
await pages.idle();

/* ------------------------------------------------------------------ what leaves, leaves whole */

check('before: the app has its listed values', (await pages.listedLeft('notes')) === true);
await shell.uninstall('notes');
await pages.idle();
await loader.idle();
check('an uninstalled app leaves no listed value, and its plugins no page', (await pages.listedLeft('notes')) === false && same(pages.owners().map((x) => x.id), ['chimes']), keys().join(' '));
await loader.uninstall('chimes');
check('an uninstalled plugin leaves nothing', !keys().some((k) => k.startsWith('plugins/chimes|')) && pages.owners().length === 0, keys().join(' '));


/* ------------------------------------------------------------------ Show on desktop: a plugin of an app with a screen of its own */

{
  const data2 = new Map<string, unknown>();
  const store2 = (owner: string): ShellStore & { list(o?: { prefix?: string }): Promise<{ items: Array<{ path: string }> }> } => ({
    value: async (rel, fallback = null) => (data2.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(data2.get(`${owner}|${rel}`))) : fallback),
    set: async (rel, v) => { data2.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
    delete: async (rel) => { data2.delete(`${owner}|${rel}`); },
    list: async (o = {}) => ({ items: [...data2.keys()].filter((k) => k.startsWith(`${owner}|${o.prefix ?? ''}`)).map((k) => ({ path: k.slice(owner.length + 1) })) }),
  });
  const page = (label: string) => ({ kind: 'page', label });
  const folder = (m: Record<string, unknown>, screen: boolean): PluginFolder => ({
    folder: m.id as string,
    manifest: manifestOf({ app: 'studio', nav: { label: m.label, command: 'open' }, noSettings: 'It only shows a board and has nothing to choose.', ...m,
      commands: [{ id: 'open', label: `Open ${m.label}`, phrases: [`open the ${String(m.label).toLowerCase()} page`] }, ...(screen ? [{ id: 'screen', label: `The ${m.label} page` }] : [])] }),
    files: { 'index.ts': 'export const commands = {};\n' },
    load: (): PluginModule => ({ commands: { open: () => ({}), ...(screen ? { screen: () => page(String(m.label)) } : {}) } }),
  });
  // Board: on the desktop by default (like Build Studio). Pad: a screen, off until it is put on. Plain: no screen of its own.
  const folders2 = [folder({ id: 'board', label: 'Board', icon: 'layers', desktop: true }, true), folder({ id: 'pad', label: 'Pad' }, true), folder({ id: 'plain', label: 'Plain' }, false)];
  const sh = createAmberxShell({ store: store2 });
  sh.install({ id: 'studio', label: 'Studio', kind: 'app' });
  const ld = createPluginLoader({ shell: sh, source: () => folders2, store: store2 });
  let late: ReturnType<typeof createSettingsPages> | null = null;
  const as2 = createAppSettings({ shell: sh, store: store2, desktop: true, sections: async (app) => (late ? late.sections(app) : []), listed: { changed: async () => false, reset: async () => {} } });
  const owners2 = (): SettingsOwner[] => [
    { id: 'studio', label: 'Studio', kind: 'app', manifest: { id: 'studio', name: 'Studio', noSettings: 'Its screens are plugins.' } },
    ...folders2.map((f): SettingsOwner => { const m = f.manifest as any; return { id: m.id, label: m.label, kind: 'plugin', app: 'studio', manifest: m }; }),
  ];
  const pg = createSettingsPages({ shell: sh, settings: as2, owners: owners2, store: store2 });
  late = pg;
  const l2 = await ld.loadAll();
  check('desktop: the plugins of the app load', l2.ok, JSON.stringify(l2));
  const tiles = async () => (await sh.desktop()).tiles.map((t) => t.id);
  const ws = async () => sh.workspace();
  check('desktop: the shell says which plugins have a screen of their own, and which are on by default', same(sh.apps().filter((x) => x.kind === 'plugin').map((x) => [x.id, x.screen === true, x.desktop === true]), [['board', true, true], ['pad', true, false], ['plain', false, false]]));
  check('desktop: a plugin on by default has its icon; one put on by hand and one with no screen do not', same(await tiles(), ['board', 'studio']) && (await sh.desktop()).hidden.some((h) => h.id === 'pad') && !(await sh.desktop()).hidden.some((h) => h.id === 'plain'));
  let q = await sh.run('amberx.open', { app: 'board' });
  let w = await ws();
  check('desktop: its icon opens it in a window of its own, in the dock', q.ok && same(w.windows.map((x) => x.app), ['board']) && w.focused === 'board' && w.dock.some((d) => d.id === 'board' && d.open), JSON.stringify(q).slice(0, 200));
  await sh.run('amberx.open', { app: 'studio' });
  q = await sh.run('amberx.open', { app: 'board' });
  w = await ws();
  check('desktop: open again, it comes to the front instead of opening twice', q.ok && w.windows.filter((x) => x.app === 'board').length === 1 && w.focused === 'board' && w.windows.length === 2);
  check('desktop: it stays in its app\'s nav', ld.nav('studio').some((n) => n.plugin === 'board'));
  check('desktop: a plugin with no screen of its own cannot be opened in a window', !(await sh.run('amberx.open', { app: 'plain' })).ok);

  // its settings page: the switch is in Desktop, on for Board, off for Pad, and not there for Plain
  const pageOf2 = async (win: string) => (await pg.views((await ws()).windows.map((x) => ({ app: x.app }))))[win] as SettingsPageScreen;
  const settingOf = async (owner: string, key: string) => { await sh.run('amberx.settings.show', { owner }); return items(await pageOf2('studio')).find((i) => i.key === `${owner}.${key}`); };
  const sw = await settingOf('board', 'desktopIcon');
  check('settings: Board has Show on desktop, on, on its default', !!sw && sw.kind === 'switch' && sw.label === 'Show on desktop' && sw.value === true && sw.default === 'On' && !sw.changed && /own window/.test(sw.hint ?? ''), JSON.stringify(sw).slice(0, 300));
  const swPad = await settingOf('pad', 'desktopIcon');
  check('settings: Pad has it too, off by default', !!swPad && swPad.value === false && swPad.default === 'Off' && !swPad.changed);
  check('settings: a plugin with no screen of its own is not offered the switch', !(await settingOf('plain', 'desktopIcon')) && (await sh.run('amberx.settings.icon', { owner: 'plain', on: true })).code === 'not_available');

  // turning it off takes the icon away and nothing else; its place is kept
  await sh.run('amberx.tile.first', { app: 'board' });
  check('desktop: a moved icon keeps its place', (await sh.desktop()).tiles.find((t) => t.id === 'board')?.index === 0);
  const flip = (await settingOf('board', 'desktopIcon'))!.flip!;
  q = await sh.run(flip.command, flip.args);
  w = await ws();
  const after = await settingOf('board', 'desktopIcon');
  check('off: the icon goes, and nothing else (its window, its nav, its commands stay)', q.ok && (q as any).icon === false && !(await tiles()).includes('board') && w.windows.some((x) => x.app === 'board') && ld.nav('studio').some((n) => n.plugin === 'board') && sh.commands('board').length > 0
    && !!after && after.value === false && after.changed && !!after.reset, JSON.stringify(q).slice(0, 200));
  q = await sh.voice('put board on the desktop');
  check('"put board on the desktop" puts it back by voice, in the place it had', q.ok && (await sh.desktop()).tiles.find((t) => t.id === 'board')?.index === 0, JSON.stringify(q).slice(0, 200));
  q = await sh.voice('put pad on the desktop');
  check('"put pad on the desktop" gives a plugin that was off its icon, and it is saved on axHub', q.ok && (q as any).command === 'amberx.tile.show' && (await tiles()).includes('pad') && same((data2.get('plugins/amberx-shell|desktop.json') as any)?.shown, ['pad']) && (await settingOf('pad', 'desktopIcon'))!.changed, `${JSON.stringify(q).slice(0, 200)} ${JSON.stringify(data2.get('plugins/amberx-shell|desktop.json'))} ${await tiles()}`);
  q = await sh.voice('take pad off the desktop');
  check('"take pad off the desktop" takes it off again', q.ok && !(await tiles()).includes('pad') && !((data2.get('plugins/amberx-shell|desktop.json') as any)?.shown ?? []).includes('pad'));
  q = await sh.run('amberx.window.close', { app: 'board' });
  check('its window closes like any other', q.ok && !(await ws()).windows.some((x) => x.app === 'board'));

  // contract: desktop is for a plugin of an app with a screen of its own
  const finds = (m: Record<string, unknown>) => pluginManifestFindings(manifestOf({ id: 'x', label: 'X', commands: [{ id: 'open', label: 'Open' }], noSettings: 'It has nothing to choose at all.', ...m }), 'x').map((f) => f.message).join('; ');
  check('contract: desktop needs a screen command, an app, and is true or false', /screen of its own/.test(finds({ app: 'studio', desktop: true })) && /plugin of an app/.test(finds({ desktop: true })) && /true or false/.test(finds({ app: 'studio', desktop: 'yes' }))
    && !/desktop/.test(finds({ app: 'studio', desktop: true, commands: [{ id: 'open', label: 'Open' }, { id: 'screen', label: 'Page' }] })));

  // uninstalling the app leaves nothing of the icons behind
  await sh.run('amberx.open', { app: 'board' });
  await sh.uninstall('studio');
  const arr = data2.get('plugins/amberx-shell|desktop.json') as any;
  check('uninstalled: no icon, window or saved place of its plugins is left', (await sh.desktop()).tiles.length === 0 && (await ws()).windows.length === 0 && !JSON.stringify(arr ?? {}).match(/board|pad/), JSON.stringify(arr));
}

/* ------------------------------------------------------------------ opened on its own, outside the desktop: Appearance stays */

{
  const data3 = new Map<string, unknown>([['apps/notes|settings.json', { 'appearance.mode': 'dark' }]]);
  const store3 = (owner: string): ShellStore & { list(o?: { prefix?: string }): Promise<{ items: Array<{ path: string }> }> } => ({
    value: async (rel, fallback = null) => (data3.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(data3.get(`${owner}|${rel}`))) : fallback),
    set: async (rel, v) => { data3.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
    delete: async (rel) => { data3.delete(`${owner}|${rel}`); },
    list: async (o = {}) => ({ items: [...data3.keys()].filter((k) => k.startsWith(`${owner}|${o.prefix ?? ''}`)).map((k) => ({ path: k.slice(owner.length + 1) })) }),
  });
  const sh = createAmberxShell({ store: store3 });
  sh.install({ id: 'notes', label: 'Notes', kind: 'app' });
  const ld = createPluginLoader({ shell: sh, source: () => [helper, quiet], store: store3 });
  let late: ReturnType<typeof createSettingsPages> | null = null;
  // no `desktop`: the app is opened on its own
  const own = createAppSettings({ shell: sh, store: store3, sections: async (app) => (late ? late.sections(app) : []), listed: { changed: async () => false, reset: async () => {} } });
  const pg = createSettingsPages({
    shell: sh, settings: own, store: store3,
    owners: () => [{ id: 'notes', label: 'Notes', kind: 'app', manifest: NOTES }, ...[helper, quiet].map((f): SettingsOwner => { const m = f.manifest as any; return { id: m.id, label: m.label, kind: 'plugin', app: m.app, manifest: m }; })],
  });
  late = pg;
  await ld.loadAll();
  const at = async () => (await pg.views((await sh.workspace()).windows.map((w) => ({ app: w.app })))).notes as SettingsPageScreen;
  await sh.voice('notes settings');
  let q = await at();
  check('on its own: the app\'s page keeps Appearance, first, with the look it was given', own.onDesktop === false && q.sections[0]!.id === 'appearance' && same(q.sections[0]!.settings.map((i) => i.key), ['appearance.skin', 'appearance.mode']) && q.mode === 'dark' && same(await pg.looks(), { notes: { skin: null, mode: 'dark' } }), q.sections.map((x) => x.id).join(','));
  await sh.run('amberx.settings.show', { owner: 'helper' });
  q = await at();
  check('on its own: a plugin of the app has its app\'s Appearance, and says a change changes the app', same(q.sections.map((x) => x.id), ['helper-general', 'appearance', 'helper-reset']) && /wears its look/.test(q.sections[1]!.settings[0]!.hint));
  const lit = await sh.run('amberx.settings.mode', { app: 'notes', mode: 'light' });
  check('on its own: light or dark is the app\'s own pick', lit.ok && same(data3.get('apps/notes|settings.json'), { 'appearance.mode': 'light' }));
  pg.dispose(); ld.dispose(); sh.dispose();
}

console.log(`settings-page: ${passed} passed, ${failed} failed`);
if (failed) (globalThis as any).process.exit(1);
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
