/**
 * The AmberX plugin contract, the only way a plugin plugs in (amberx-plugin@1).
 *
 *   npx -y tsx framework/core/amberx-plugin-contract.test.ts
 *
 * Fails when:
 *   - the written rules (AMBERX-PLUGIN-CONTRACT.md) and the rules in code (`CONTRACT_RULES`) are not the same list
 *   - a manifest that breaks a rule passes the check, or a finding does not name the rule it breaks
 *   - a plugin can import another plugin's code or the shell's own files, or store anything by itself
 *   - plugins can talk any other way than registered commands and events, or anything but data crosses between them
 *   - a plugin that is not there breaks the one that asked for it, instead of answering `not_available`
 *   - a plugin that was turned off can still run, hear or say anything
 *   - an action a plugin adds cannot be done by voice
 *   - anything is stored anywhere but the plugin's own part of the store on axHub, or is left after an uninstall
 *   - a new manifest field (titleBar, dialog, window, layout, settingsStyle, icon) is not accepted, or a wrong shape of
 *     one passes; a keep without a reason or a settings style that does not exist passes; a manifest with a level
 *     from before no longer loads
 *   - a plugin made from the template (`axf create-plugin`) breaks the contract
 *   - any amberx-plugin@1 folder in the repo (apps/<app>/plugins/<folder>, or the folders named in AMBERX_PLUGIN_DIRS)
 *     breaks the contract
 *
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework and has
 * no Node types.
 */
import { createAmberxShell, type ShellResult } from './amberx-shell';
import { BUS_DEPTH, BUS_FRAME, createPluginBus, isFullName, plainData } from './amberx-plugin-bus';
import {
  CONTEXT_KEYS, CONTRACT_DOC, CONTRACT_RULES, DEFAULT_SETTINGS_STYLE, DEPENDENCY_KEYS, LAYOUT_PIECES, MANIFEST_KEYS, PLUGIN_FRAME, PLUGIN_MANIFEST,
  SETTINGS_EVENT, SETTINGS_STYLES, SETTING_LEVELS, TITLE_BAR_DEFAULT, TITLE_BAR_KINDS, TITLE_BAR_LOOKS_ONLY, TITLE_BAR_PIECES_MAX, TITLE_BAR_SLOTS,
  WINDOW_MIN_SIZE_RANGE,
  EDIT_FIXED_MAX, checkPlugin, checkPlugins, editFixedOf, editProblems, pluginManifestFindings, pluginModuleFindings, pluginSourceFindings, settingsStyleOf, titleBarOf,
  type ContractLists, type PluginContext, type PluginFolder, type PluginManifest, type PluginModule,
} from './amberx-plugin-contract';
import { createPluginLoader, type PluginStore } from './amberx-plugin-loader';
import { TEST_PLUGIN_MANIFEST, testPluginFolder } from './amberx-test-plugin';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = (name: string): Promise<any> => import(/* @vite-ignore */ `node:${name}`);

// one async function: a .ts file with no module package around it may not await at the top
async function main() {
const fs = await node('fs');
const path = await node('path');
const url = await node('url');
const proc = await node('process');
const here = path.dirname(url.fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Is there anything to call anywhere in it? */
const hasCode = (v: unknown): boolean => typeof v === 'function' || (!!v && typeof v === 'object' && Object.values(v as object).some(hasCode));
const rulesOf = (f: Array<{ rule: string }>) => [...new Set(f.map((x) => x.rule))].sort();
const manifest = (m: Partial<PluginManifest> & { id: string }): PluginManifest => ({ $axf: PLUGIN_FRAME, label: m.id, version: '1.0.0', ...m });

/* ------------------------------------------------------------------ the written rules are the rules in code */

const doc: string = fs.readFileSync(path.join(here, CONTRACT_DOC), 'utf8');
const written = [...doc.matchAll(/^### `([a-z]+)`: /gm)].map((m) => m[1]);
check('the document and CONTRACT_RULES name the same rules, in the same order', same(written, CONTRACT_RULES.map((r) => r.id)), `${written.join(',')} vs ${CONTRACT_RULES.map((r) => r.id).join(',')}`);
check('every rule has a title and says what it is', CONTRACT_RULES.every((r) => r.title.trim() && r.rule.trim().endsWith('.')) && new Set(CONTRACT_RULES.map((r) => r.id)).size === CONTRACT_RULES.length);
check('the document names the frame and the manifest', doc.includes(PLUGIN_FRAME) && doc.includes(`\`${PLUGIN_MANIFEST}\``));
check('the document lists every manifest key', MANIFEST_KEYS.every((k) => doc.includes(`| \`${k}\` |`)), MANIFEST_KEYS.filter((k) => !doc.includes(`| \`${k}\` |`)).join(', '));
check('the document lists everything a plugin gets', CONTEXT_KEYS.every((k) => new RegExp(`\\| \`ctx\\.${k}[\`(]`).test(doc)), CONTEXT_KEYS.filter((k) => !new RegExp(`\\| \`ctx\\.${k}[\`(]`).test(doc)).join(', '));
check('the document says what a missing plugin answers', doc.includes('not_available'));

/* ------------------------------------------------------------------ the manifest: every rule has teeth */

const good = manifest({
  id: 'notes', label: 'Notes', icon: 'note', description: 'Short notes', builtWith: { model: 'fable', builtAt: '2026-12-22' },
  nav: { label: 'Notes', command: 'show', group: 'Tools' },
  commands: [{ id: 'show', label: 'Show the notes', phrases: ['show my notes'] }, { id: 'add', label: 'Add a note', phrases: ['add a note *', 'note *'] }],
  settings: [{ key: 'sort', label: 'Sort', type: 'choice', options: ['newest', 'oldest'], default: 'newest' }],
  tables: [{ id: 'notes', label: 'Notes' }],
  events: [{ id: 'added', label: 'A note was added' }],
});
check('a manifest that keeps the contract has no finding', same(pluginManifestFindings(good, 'notes'), []), JSON.stringify(pluginManifestFindings(good, 'notes')));

const breaks: Array<[string, string, unknown, string?]> = [
  ['folder', 'an id that is not its folder', manifest({ id: 'other' }), 'notes'],
  ['folder', 'the shell\'s own id', manifest({ id: 'amberx' }), 'amberx'],
  ['folder', 'an entry outside its folder', manifest({ id: 'notes', entry: '../timer/index.ts' }), 'notes'],
  ['manifest', 'no frame', { id: 'notes', label: 'Notes', version: '1' }, 'notes'],
  ['manifest', 'no label', { ...manifest({ id: 'notes' }), label: '' }, 'notes'],
  ['manifest', 'a key the contract does not name', { ...manifest({ id: 'notes' }), internals: true }, 'notes'],
  ['manifest', 'a hook into the shell', { ...manifest({ id: 'notes' }), shell: { patch: 'desktop' } }, 'notes'],
  ['manifest', 'belonging to itself', manifest({ id: 'notes', app: 'notes' }), 'notes'],
  ['nav', 'a nav entry that opens another plugin\'s command', manifest({ id: 'notes', commands: [{ id: 'show', label: 'Show' }], nav: { label: 'Notes', command: 'timer.show' } }), 'notes'],
  ['nav', 'a nav entry with no label', manifest({ id: 'notes', commands: [{ id: 'show', label: 'Show' }], nav: { label: '', command: 'show' } }), 'notes'],
  ['nav', 'two nav entries', { ...manifest({ id: 'notes' }), nav: [{ label: 'A', command: 'a' }, { label: 'B', command: 'b' }] }, 'notes'],
  ['commands', 'a command with no label', manifest({ id: 'notes', commands: [{ id: 'show', label: '' }] }), 'notes'],
  ['commands', 'a command there twice', manifest({ id: 'notes', commands: [{ id: 'show', label: 'A' }, { id: 'show', label: 'B' }] }), 'notes'],
  ['commands', 'a command that takes the settings\' place', manifest({ id: 'notes', commands: [{ id: 'settings.set', label: 'Mine' }] }), 'notes'],
  ['settings', 'a setting with a default of another type', manifest({ id: 'notes', settings: [{ key: 'big', label: 'Big', type: 'boolean', default: 'yes' }] }), 'notes'],
  ['settings', 'a choice with no options', manifest({ id: 'notes', settings: [{ key: 'sort', label: 'Sort', type: 'choice', default: 'a' }] }), 'notes'],
  ['settings', 'a level that is not one', manifest({ id: 'notes', settings: [{ key: 'big', label: 'Big', type: 'boolean', default: true, level: 'root' as any }] }), 'notes'],
  ['tables', 'a table with a path for an id', manifest({ id: 'notes', tables: [{ id: '../timer/timers', label: 'Theirs' }] }), 'notes'],
  ['tables', 'a table there twice', manifest({ id: 'notes', tables: [{ id: 'notes', label: 'A' }, { id: 'notes', label: 'B' }] }), 'notes'],
  ['events', 'an event with no label', manifest({ id: 'notes', events: [{ id: 'added', label: '' }] }), 'notes'],
  ['events', 'an event in the settings\' name', manifest({ id: 'notes', events: [{ id: SETTINGS_EVENT, label: 'Mine' }] }), 'notes'],
  ['events', 'an event in another plugin\'s name', manifest({ id: 'notes', events: [{ id: 'Timer:Started', label: 'Theirs' }] }), 'notes'],
  ...DEPENDENCY_KEYS.map((k): [string, string, unknown, string] => ['alone', `needing another plugin ("${k}")`, { ...manifest({ id: 'notes' }), [k]: ['timer'] }, 'notes']),
];
for (const [rule, what, m, folder] of breaks) {
  const f = pluginManifestFindings(m, folder);
  check(`${rule}: ${what} is refused`, same(rulesOf(f), [rule]), JSON.stringify(f));
}
check('a manifest that is not an object is refused', same(rulesOf(pluginManifestFindings('plugin', 'notes')), ['manifest']) && same(rulesOf(pluginManifestFindings(null)), ['manifest']));
check('every finding names a rule of the contract', breaks.every(([, , m, folder]) => pluginManifestFindings(m, folder).every((x) => CONTRACT_RULES.some((r) => r.id === x.rule) && x.message.trim())));

/* ------------------------------------------------------------------ its frame, its settings style, its icon, no level */

const frameBase = { id: 'notes', commands: [{ id: 'show', label: 'Show the notes' }, { id: 'find', label: 'Find a note' }] };
const noFindings = (m: unknown, lists?: ContractLists) => { const f = pluginManifestFindings(m, 'notes', lists); return [same(f, []), JSON.stringify(f)] as const; };
const acceptedShapes: Array<[string, Record<string, unknown>]> = [
  ['titleBar: a piece in every slot', { titleBar: { left: ['logo-name'], middle: [{ kind: 'title', value: 'Shopping list' }], right: ['clock', 'account', 'gear'] } }],
  ['titleBar: every kind of piece', { titleBar: {
    left: ['logo-name', { kind: 'menu', label: 'File', items: [{ id: 'find', label: 'Find', command: 'notes.find' }] }],
    middle: ['title', { kind: 'badge', value: 'Saved', tone: 'success' }, { kind: 'count', label: 'Notes', value: 3 }, { kind: 'progress', value: 2, max: 5 }],
    right: [{ kind: 'search', command: 'notes.find', placeholder: 'Find a note' }, { kind: 'button', label: 'Show', command: 'notes.show', priority: 5 }, { kind: 'widget', widget: 'status:default' }, { kind: 'clock', format: '12h' }, 'account', 'gear'],
  } }],
  ['titleBar: another asset, and the account icon and gear only for looks', { titleBar: { asset: 'replay', left: ['logo-name'], right: ['account', 'gear'], looksOnly: ['account', 'gear'] } }],
  ['titleBar: a kind twice, the second with an id of its own', { titleBar: { middle: ['count', { kind: 'count', id: 'unread', label: 'Unread' }] } }],
  ['titleBar: a button that runs a command that is not the plugin\'s own', { titleBar: { right: [{ kind: 'button', label: 'Settings', command: 'amberx.settings' }] } }],
  ['titleBar: an empty bar', { titleBar: {} }],
  ['dialog: another dialog asset', { dialog: 'bottom-sheet' }],
  ['window: a smallest size', { window: { minSize: { w: 320, h: 240 } } }],
  ['window: only a smallest width', { window: { minSize: { w: 480 } } }],
  ['window: nothing said', { window: {} }],
  ['edit: a piece edit mode may not move, with its reason', { edit: { fixed: [{ piece: 'id', reason: 'why' }] } }],
  ['edit: several pieces, each with its reason', { edit: { fixed: [{ piece: 'tab:record', reason: 'The record button has to stay under the thumb.' }, { piece: 'page.notes/toolbar', reason: 'Save is always in the same place.' }] } }],
  ['edit: nothing fixed', { edit: { fixed: [] } }],
  ['edit: nothing said', { edit: {} }],
  ['layout: a keep with its reason', { layout: { keep: [{ piece: 'toolbar', reason: 'The record button has to stay under the thumb.' }] } }],
  ['layout: every piece kept, each with its reason', { layout: { keep: LAYOUT_PIECES.map((piece) => ({ piece, reason: `The ${piece} is part of how it is used.` })) } }],
  ['layout: nothing kept', { layout: { keep: [] } }],
  ...SETTINGS_STYLES.map((style): [string, Record<string, unknown>] => [`settingsStyle: ${style}`, { settingsStyle: style }]),
  ['icon: a name', { icon: 'camera' }],
];
for (const [what, fields] of acceptedShapes) { const [ok, detail] = noFindings(manifest({ ...frameBase, ...fields } as any)); check(`${what} is acceptedShapes`, ok, detail); }
const everything = manifest({ ...frameBase, ...Object.assign({}, ...acceptedShapes.filter(([w]) => /a piece in every slot|another dialog|a smallest size|a keep with|: tiles|icon/.test(w)).map(([, f]) => f)) } as any);
check('a manifest with every new field keeps the contract', noFindings(everything)[0] && ['titleBar', 'dialog', 'window', 'layout', 'settingsStyle', 'icon'].every((k) => k in everything), noFindings(everything)[1]);
check('the manifest keys name every new field', ['titleBar', 'dialog', 'window', 'layout', 'settingsStyle', 'icon'].every((k) => (MANIFEST_KEYS as readonly string[]).includes(k)));

// each wrong shape is refused, under its rule, with a plain message that says what is wanted
const wrongShapes: Array<[string, string, Record<string, unknown>, RegExp]> = [
  ['frame', 'titleBar that is a list', { titleBar: ['clock'] }, /titleBar says what goes in each slot/],
  ['frame', 'titleBar with a slot it does not have', { titleBar: { top: ['clock'] } }, /"top" is not part of a title bar/],
  ['frame', 'titleBar slot that is not a list', { titleBar: { left: 'logo-name' } }, /left is a list of pieces/],
  ['frame', 'titleBar piece of a kind that does not exist', { titleBar: { left: ['weather'] } }, /its kind is one of: logo-name, title, badge/],
  ['frame', 'titleBar piece with no kind', { titleBar: { left: [{ label: 'Hi' }] } }, /its kind is one of/],
  ['frame', 'titleBar button that runs nothing', { titleBar: { right: [{ kind: 'button', label: 'Go' }] } }, /a button names the command it runs/],
  ['frame', 'titleBar button written as a name alone', { titleBar: { right: ['button'] } }, /a button is written out/],
  ['frame', 'titleBar search box with no command', { titleBar: { right: [{ kind: 'search' }] } }, /a search box names the command/],
  ['frame', 'titleBar widget that names no widget', { titleBar: { right: [{ kind: 'widget' }] } }, /a widget names the banner widget it is/],
  ['frame', 'titleBar piece that runs a command the manifest does not have', { titleBar: { right: [{ kind: 'button', label: 'Go', command: 'notes.delete-all' }] } }, /"notes.delete-all" is not a command in the manifest/],
  ['frame', 'titleBar menu item that runs a command the manifest does not have', { titleBar: { left: [{ kind: 'menu', label: 'File', items: [{ id: 'x', label: 'X', command: 'notes.gone' }] }] } }, /"notes.gone" is not a command in the manifest/],
  ['frame', 'titleBar with the same piece twice', { titleBar: { left: ['clock'], right: ['clock'] } }, /"clock" is in the title bar twice; give the second one an id of its own/],
  ['frame', 'titleBar piece with a priority off the scale', { titleBar: { left: [{ kind: 'title', priority: 12 }] } }, /priority is a whole number from 1 to 9/],
  ['frame', 'titleBar piece with an id that is not one', { titleBar: { left: [{ kind: 'title', id: 'My Title' }] } }, /id is lower case letters, digits and dashes/],
  ['frame', 'titleBar with too many pieces', { titleBar: { middle: Array.from({ length: TITLE_BAR_PIECES_MAX + 1 }, (_, i) => ({ kind: 'badge', id: `b${i}` })) } }, /pieces at most/],
  ['frame', 'titleBar looksOnly naming something else', { titleBar: { looksOnly: ['clock'] } }, /looksOnly lists what is only for looks, once each: account, gear/],
  ['frame', 'titleBar looksOnly that is not a list', { titleBar: { looksOnly: 'gear' } }, /looksOnly lists what is only for looks/],
  ['frame', 'titleBar asset that is not a name', { titleBar: { asset: 7 } }, /asset is the name of a title bar asset/],
  ['frame', 'dialog that is not a name', { dialog: { frame: 'mine' } }, /dialog is the name of a dialog asset/],
  ['frame', 'dialog that is empty', { dialog: ' ' }, /dialog is the name of a dialog asset/],
  ['frame', 'window that is a size itself', { window: [320, 240] }, /window says how its window behaves/],
  ['frame', 'window with a key it does not have', { window: { maxSize: { w: 900, h: 700 } } }, /"maxSize" is not part of it/],
  ['frame', 'window minSize as words', { window: { minSize: '320x240' } }, /minSize is the smallest size in px/],
  ['frame', 'window minSize with neither w nor h', { window: { minSize: {} } }, /minSize is the smallest size in px/],
  ['frame', 'window minSize in text', { window: { minSize: { w: '320', h: 240 } } }, /minSize w is a whole number of px/],
  ['frame', 'window minSize with a fraction', { window: { minSize: { w: 320.5, h: 240 } } }, /minSize w is a whole number of px/],
  ['frame', 'window minSize too small to use', { window: { minSize: { w: 320, h: WINDOW_MIN_SIZE_RANGE.least.h - 1 } } }, /minSize h is 120 at least/],
  ['frame', 'window minSize no laptop could fit', { window: { minSize: { w: WINDOW_MIN_SIZE_RANGE.most.w + 1, h: 240 } } }, /minSize w is 1200 at most/],
  ['frame', 'window minSize with a depth', { window: { minSize: { w: 320, h: 240, d: 3 } } }, /minSize holds w and h only/],
  ['frame', 'layout that is a list', { layout: [{ piece: 'toolbar', reason: 'x' }] }, /layout says which pieces must stay where they are/],
  ['frame', 'layout keep that is not a list', { layout: { keep: 'toolbar' } }, /keep is a list/],
  ['frame', 'layout with a key it does not have', { layout: { move: [] } }, /"move" is not part of it/],
  ['frame', 'a keep without a reason', { layout: { keep: [{ piece: 'toolbar' }] } }, /layout keep "toolbar": it needs a reason/],
  ['frame', 'a keep with an empty reason', { layout: { keep: [{ piece: 'inspector', reason: '  ' }] } }, /layout keep "inspector": it needs a reason/],
  ['frame', 'a keep of a piece that does not exist', { layout: { keep: [{ piece: 'sidebar', reason: 'It is where the folders are.' }] } }, /piece is one of: toolbar, navigation, inspector, statusBar, contentWidth/],
  ['frame', 'the same piece kept twice', { layout: { keep: [{ piece: 'toolbar', reason: 'One.' }, { piece: 'toolbar', reason: 'Two.' }] } }, /layout keep "toolbar" is there twice/],
  ['frame', 'a keep that says where instead of why', { layout: { keep: [{ piece: 'toolbar', reason: 'It is used all day.', at: 'bottom' }] } }, /it holds piece and reason only/],
  ['frame', 'edit that is a list', { edit: [{ piece: 'id', reason: 'why' }] }, /edit says which pieces edit mode may not move/],
  ['frame', 'edit fixed that is not a list', { edit: { fixed: 'id' } }, /edit: fixed is a list/],
  ['frame', 'edit with a key it does not have', { edit: { locked: [] } }, /edit: "locked" is not part of it; it holds only: fixed/],
  ['frame', 'a fixed piece without a reason', { edit: { fixed: [{ piece: 'record-button' }] } }, /edit fixed "record-button": it needs a reason/],
  ['frame', 'a fixed piece with an empty reason', { edit: { fixed: [{ piece: 'record-button', reason: '  ' }] } }, /edit fixed "record-button": it needs a reason/],
  ['frame', 'a fixed piece with no id', { edit: { fixed: [{ reason: 'It is used all day.' }] } }, /edit fixed 1: piece is the id of a piece of a screen/],
  ['frame', 'a fixed piece whose id has spaces', { edit: { fixed: [{ piece: 'record button', reason: 'It is used all day.' }] } }, /edit fixed 1: piece is the id of a piece of a screen/],
  ['frame', 'the same piece fixed twice', { edit: { fixed: [{ piece: 'a', reason: 'One.' }, { piece: 'a', reason: 'Two.' }] } }, /edit fixed "a" is there twice/],
  ['frame', 'a fixed piece that says where instead of why', { edit: { fixed: [{ piece: 'a', reason: 'It is used all day.', at: 'top' }] } }, /it holds piece and reason only/],
  ['frame', 'more fixed pieces than a manifest may hold', { edit: { fixed: Array.from({ length: EDIT_FIXED_MAX + 1 }, (_, i) => ({ piece: `p${i}`, reason: 'It stays.' })) } }, /fixed holds 200 pieces at most/],
  ['settings', 'a settings style that does not exist', { settingsStyle: 'neon-tabs' }, /settingsStyle "neon-tabs" is not a settings style; it is one of: agent-x, folder-tabs, side-tabs, two-rows, tiles, bottom-bar, columns/],
  ['settings', 'a settings style that is not a name', { settingsStyle: ['agent-x'] }, /is not a settings style/],
  ['settings', 'a settings style in other letters', { settingsStyle: 'Agent X' }, /is not a settings style/],
  ['manifest', 'an icon that is not a name', { icon: 3 }, /icon is a name/],
  ['manifest', 'where it opens', { opensIn: 'tab' }, /"opensIn" is not part of the contract/], // settings-open-ok: proves the contract refuses it
  ['manifest', 'a frame of its own', { frame: { titleBar: 'mine' } }, /"frame" is not part of the contract/],
];
for (const [rule, what, fields, says] of wrongShapes) {
  const f = pluginManifestFindings(manifest({ ...frameBase, ...fields } as any), 'notes');
  check(`${rule}: ${what} is refused, and says why`, same(rulesOf(f), [rule]) && f.some((x) => says.test(x.message)), JSON.stringify(f));
}
const unplain = wrongShapes.flatMap(([, , fields]) => pluginManifestFindings(manifest({ ...frameBase, ...fields } as any), 'notes')).filter((x) => /\n|undefined|\[object|Error:/.test(x.message) || x.message.length > 400).map((x) => x.message);
check('a refusal is one plain line: no code, no stack, nothing long', !unplain.length, unplain.join(' | '));

// edit mode: the pieces that may not be moved (read the same for an app's manifest)
check('a manifest without "edit" is fine, and fixes nothing', noFindings(manifest({ ...frameBase }))[0] && !('edit' in manifest({ ...frameBase })) && same(editFixedOf(manifest({ ...frameBase })), []) && same(editFixedOf(null), []) && same(editFixedOf(undefined), []));
const fixedManifest = manifest({ ...frameBase, edit: { fixed: [{ piece: 'id', reason: 'why' }] } } as any);
check('a manifest with a fixed piece and its reason is accepted, and the list is read back', noFindings(fixedManifest)[0] && same(editFixedOf(fixedManifest), [{ piece: 'id', reason: 'why' }]), noFindings(fixedManifest)[1]);
check('the fixed list is read back in the manifest\'s order, with nothing but piece and reason', same(editFixedOf({ edit: { fixed: [{ piece: 'b', reason: ' Second. ' }, { piece: 'a', reason: 'First.' }] } }), [{ piece: 'b', reason: 'Second.' }, { piece: 'a', reason: 'First.' }]));
const noReason = pluginManifestFindings(manifest({ ...frameBase, edit: { fixed: [{ piece: 'record-button' }] } } as any), 'notes');
check('a piece without a reason is refused in plain words: it names the piece and says a reason is needed', noReason.length === 1 && noReason[0]!.rule === 'frame' && noReason[0]!.message.includes('"record-button"') && /needs a reason/.test(noReason[0]!.message), JSON.stringify(noReason));
check('an edit that is refused reads back as nothing fixed', same(editFixedOf({ edit: { fixed: [{ piece: 'record-button' }] } }), []) && same(editFixedOf({ edit: 'all' }), []) && editProblems({ fixed: [{ piece: 'record-button' }] }).length === 1);
check('edit is a key of the manifest', (MANIFEST_KEYS as readonly string[]).includes('edit'));

// what a plugin that says nothing gets
check('a plugin that says nothing of its title bar gets its logo and name, the clock, the account icon and the gear', same(titleBarOf(manifest(frameBase)), { left: ['logo-name'], middle: [], right: ['clock', 'account', 'gear'], looksOnly: [] }) && same(TITLE_BAR_DEFAULT, { left: ['logo-name'], middle: [], right: ['clock', 'account', 'gear'] }));
check('a plugin that fills one slot gets that and nothing it did not ask for', same(titleBarOf(manifest({ ...frameBase, titleBar: { middle: ['title'], looksOnly: ['gear'] } } as any)), { left: [], middle: ['title'], right: [], looksOnly: ['gear'] }) && same(titleBarOf(manifest({ ...frameBase, titleBar: { asset: 'replay' } } as any)), { asset: 'replay', left: ['logo-name'], middle: [], right: ['clock', 'account', 'gear'], looksOnly: [] }));
check('a plugin that names no settings style starts with the Agent X style, the default', settingsStyleOf(manifest(frameBase)) === 'agent-x' && DEFAULT_SETTINGS_STYLE === 'agent-x' && SETTINGS_STYLES[0] === 'agent-x' && settingsStyleOf(manifest({ ...frameBase, settingsStyle: 'tiles' } as any)) === 'tiles' && settingsStyleOf({ settingsStyle: 'nope' as any }) === 'agent-x');
check('there are seven settings styles, the slots are left, middle and right, and twelve kinds of piece', same(SETTINGS_STYLES, ['agent-x', 'folder-tabs', 'side-tabs', 'two-rows', 'tiles', 'bottom-bar', 'columns']) && same(TITLE_BAR_SLOTS, ['left', 'middle', 'right']) && same(TITLE_BAR_KINDS, ['logo-name', 'title', 'badge', 'count', 'progress', 'clock', 'search', 'button', 'menu', 'widget', 'account', 'gear']) && same(TITLE_BAR_LOOKS_ONLY, ['account', 'gear']) && same(LAYOUT_PIECES, ['toolbar', 'navigation', 'inspector', 'statusBar', 'contentWidth']));

// the lists the contract cannot read by itself: the icon names, the styles that are there as assets
check('an icon is any name until the icon name list is given', noFindings(manifest({ ...frameBase, icon: 'whatever-it-likes' }))[0] && noFindings(manifest({ ...frameBase, icon: 'whatever-it-likes' }), { icons: [] })[0]);
const iconFindings = pluginManifestFindings(manifest({ ...frameBase, icon: 'whatever-it-likes' }), 'notes', { icons: ['camera', 'note'] });
check('with the icon name list, an icon that is not in it is refused and one that is in it is taken', same(rulesOf(iconFindings), ['manifest']) && /icon "whatever-it-likes" is not in the framework's icon name list/.test(iconFindings[0]!.message) && noFindings(manifest({ ...frameBase, icon: 'camera' }), { icons: ['camera', 'note'] })[0], JSON.stringify(iconFindings));
const styleFindings = pluginManifestFindings(manifest({ ...frameBase, settingsStyle: 'tiles' } as any), 'notes', { settingsStyles: ['agent-x', 'side-tabs'] });
check('with the settings assets there, a style that has no asset is refused and one that has is taken', same(rulesOf(styleFindings), ['settings']) && /settingsStyle "tiles" has no settings asset yet; the ones there are: agent-x, side-tabs/.test(styleFindings[0]!.message) && noFindings(manifest({ ...frameBase, settingsStyle: 'side-tabs' } as any), { settingsStyles: ['agent-x', 'side-tabs'] })[0] && noFindings(manifest({ ...frameBase, settingsStyle: 'tiles' } as any), { settingsStyles: [] })[0], JSON.stringify(styleFindings));
check('the build check hands the lists on to every folder', checkPlugins([{ folder: 'notes', manifest: manifest({ ...frameBase, icon: 'nope' }) }], { lists: { icons: ['camera'] } }).ok === false && checkPlugin({ folder: 'notes', manifest: manifest({ ...frameBase, icon: 'camera' }) }, { lists: { icons: ['camera'] } }).ok === true);

// levels: a manifest from before still names one; it is read and ignored, and a new one names none
for (const level of SETTING_LEVELS) {
  const [ok, detail] = noFindings(manifest({ ...frameBase, settings: [{ key: 'big', label: 'Big', type: 'boolean', default: true, level }] }));
  check(`a setting that still names the level "${level}" is read`, ok, detail);
}
check('a setting that names no level keeps the contract', noFindings(manifest({ ...frameBase, settings: [{ key: 'big', label: 'Big', type: 'boolean', default: true }] }))[0]);
check('the test plugin names no level, says what goes in its title bar, and keeps the contract', TEST_PLUGIN_MANIFEST.settings!.every((x) => !('level' in x)) && !!TEST_PLUGIN_MANIFEST.titleBar && !!TEST_PLUGIN_MANIFEST.window?.minSize && TEST_PLUGIN_MANIFEST.layout!.keep!.every((k) => k.reason.trim()) && TEST_PLUGIN_MANIFEST.settingsStyle === 'agent-x' && checkPlugin(testPluginFolder()).ok, JSON.stringify(checkPlugin(testPluginFolder()).findings));

// the document says the same
check('the document names every slot, every kind of piece, every layout piece and every settings style', [...TITLE_BAR_SLOTS, ...TITLE_BAR_KINDS, ...LAYOUT_PIECES, ...SETTINGS_STYLES].every((w) => doc.includes(`\`${w}\``)), [...TITLE_BAR_SLOTS, ...TITLE_BAR_KINDS, ...LAYOUT_PIECES, ...SETTINGS_STYLES].filter((w) => !doc.includes(`\`${w}\``)).join(', '));
check('the document asks for no level and has no setting for where a plugin opens', !/"level":\s*"(?:simple|basic|developer|administrator)"\s*\}/.test(doc.split('**No level**')[0]!) && doc.includes('**No level**') && !/Opens in|Where it opens/.test(doc));

/* ------------------------------------------------------------------ code: its own folder only, nothing stored */

const stores = ['local', 'session'].map((w) => `${w}Storage`);
const code: Array<[string, string, Record<string, string>]> = [
  ['code', 'another plugin\'s code', { 'index.ts': 'import { commands } from "../timer/index";\n' }],
  ['code', 'another plugin\'s code, re-exported', { 'index.ts': 'export * from "../timer/lib";\n' }],
  ['code', 'another plugin by its plugins path', { 'index.ts': 'import x from "apps/amberx/plugins/timer/index";\n' }],
  ['code', 'the shell', { 'index.ts': 'import { createAmberxShell } from "../../core/amberx-shell";\n' }],
  ['code', 'the loader', { 'index.ts': 'import { createPluginLoader } from "../../core/amberx-plugin-loader";\n' }],
  ['code', 'the bus', { 'index.ts': 'import { createPluginBus } from "../../core/amberx-plugin-bus";\n' }],
  ['code', 'the contract\'s code (not only its types)', { 'index.ts': 'import { checkPlugin } from "../../core/amberx-plugin-contract";\n' }],
  ['code', 'the desktop', { 'ui/tile.ts': 'import { moveTile } from "framework/core/amberx-desktop";\n' }],
  ['code', 'an engine', { 'index.ts': 'import { compile } from "framework/core/engines/theme";\n' }],
  ['code', 'an import worked out at run time', { 'index.ts': 'const other = "timer";\nexport const load = () => import(`../${other}/index`);\n' }],
  ['code', 'a require worked out at run time', { 'index.ts': 'const lib = require(process.env.LIB);\n' }],
  ['code', 'a file by its full path', { 'index.ts': 'import x from "/opt/axf/framework/core/data-store.mjs";\n' }],
  ['storage', 'browser storage', { 'index.ts': `export const save = () => ${stores[0]}.setItem("a", "b");\n` }],
  ['storage', 'session storage', { 'lib/keep.ts': `export const keep = () => ${stores[1]}.getItem("a");\n` }],
  ['storage', 'a cookie', { 'index.ts': 'export const save = () => { document.cookie = "a=b"; };\n' }],
  ['storage', 'a file', { 'index.ts': `import { ${'write'}FileSync } from "node:fs";\n` }],
  ['folder', 'a file outside its folder', { '../timer/patch.ts': 'export const x = 1;\n' }],
];
for (const [rule, what, files] of code) {
  const f = pluginSourceFindings(files);
  check(`${rule}: ${what} is refused`, same(rulesOf(f), [rule]), JSON.stringify(f));
}
const fine = {
  'index.ts': 'import type { PluginModule, PluginContext } from "../../core/amberx-plugin-contract";\nimport { rows } from "./lib/rows";\nexport const commands: PluginModule["commands"] = {};\n',
  'lib/rows.ts': `// ${stores[0]} is only named in this comment\nimport { pad } from "../pad";\nexport const rows = () => pad;\n`,
  'pad.ts': 'export const pad = 1;\n',
  'README.md': 'import nothing from "../../elsewhere"',
};
check('its own files and the contract\'s types are allowed', same(pluginSourceFindings(fine), []), JSON.stringify(pluginSourceFindings(fine)));
check('a package the host allows every plugin is allowed, and only that one', same(pluginSourceFindings({ 'ui.tsx': 'import { Button } from "@axf/react";\n' }, { allow: ['@axf/react'] }), [])
  && same(rulesOf(pluginSourceFindings({ 'ui.tsx': 'import { x } from "../../react/index";\n' }, { allow: ['@axf/react'] })), ['code']));

const said: PluginManifest = manifest({ id: 'notes', commands: [{ id: 'show', label: 'Show' }] });
check('code for a command the manifest does not name is refused', same(rulesOf(pluginModuleFindings(said, { commands: { show: () => 1, hidden: () => 2 } })), ['commands']));
check('a command with nothing to run is refused', same(rulesOf(pluginModuleFindings(said, { commands: {} })), ['commands']) && same(rulesOf(pluginModuleFindings(said, null)), ['commands']));
check('code that keeps the manifest has no finding', same(pluginModuleFindings(said, { commands: { show: () => 1 }, start: () => undefined }), []));

/* ------------------------------------------------------------------ the check a build runs */

const folderOf = (m: PluginManifest, files: Record<string, string> = { 'index.ts': 'export const commands = {};\n' }) => ({ folder: m.id, manifest: m, files });
const clean = checkPlugins([folderOf(good), folderOf(manifest({ id: 'timer' }))]);
check('plugins that keep the contract pass', clean.ok === true && clean.$axf === PLUGIN_FRAME && same(clean.problems, []) && same(clean.plugins.map((p) => [p.folder, p.id, p.ok]), [['notes', 'notes', true], ['timer', 'timer', true]]));
const dirty = checkPlugins([
  folderOf(good),
  { folder: 'reacher', manifest: manifest({ id: 'reacher' }), files: { 'index.ts': 'import { commands } from "../notes/index";\n' } },
  { folder: 'needy', manifest: { ...manifest({ id: 'needy' }), requires: ['notes'] } },
]);
check('one plugin that breaks it fails the check, and says which rule', dirty.ok === false
  && same(dirty.plugins.map((p) => [p.folder, p.ok]), [['needy', false], ['notes', true], ['reacher', false]])
  && dirty.problems.length === 2 && dirty.problems[0]!.startsWith('needy: [alone] ') && dirty.problems[1]!.startsWith('reacher: [code] '), JSON.stringify(dirty.problems));
check('the same plugin twice fails the check', checkPlugins([folderOf(good), folderOf(good)]).problems.every((p) => p.startsWith('notes: [folder] ')) && checkPlugins([folderOf(good), folderOf(good)]).ok === false
  && checkPlugins([folderOf(good), { ...folderOf(good), folder: 'notes-copy' }]).ok === false);
check('its loaded code is checked against its manifest when given', checkPlugin(folderOf(said), { module: { commands: {} } }).ok === false && checkPlugin(folderOf(said), { module: { commands: { show: () => 1 } } }).ok === true);

/* ------------------------------------------------------------------ the bus: only data, only through the shell */

check('plain data is copied, not shared', (() => { const a = { n: 1, list: [{ x: 'y' }], gone: undefined }; const b = plainData(a) as any; return same(b, { n: 1, list: [{ x: 'y' }] }) && b !== a && b.list !== a.list && b.list[0] !== a.list[0]; })());
const refused = (v: unknown) => { try { plainData(v); return false; } catch (e) { return (e as any).code === 'invalid'; } };
class Reach { secret = 1; call() { return this.secret; } }
const loop: any = { a: {} }; loop.a.back = loop;
let deep: any = {}; for (let i = 0; i < BUS_DEPTH + 2; i++) deep = { d: deep };
check('what is not data is refused on the way out', refused({ call: () => 1 }) && refused(new Reach()) && refused({ at: new Date(0) }) && refused(new Map()) && refused({ n: Number.NaN }) && refused(loop) && refused(deep) && refused(Symbol('x')) && refused([1, [() => 1]]));
check('what is not data is left out on the way in', same(plainData({ ok: true, call: () => 1, list: [1, () => 2], it: new Reach(), n: 2 }, { strict: false }), { ok: true, list: [1, null], n: 2 }) && plainData(() => 1, { strict: false }) === undefined);
check('a refusal says where the trouble sits', (() => { try { plainData({ a: { b: [0, () => 1] } }, { what: 'what "x.y" is given' }); return false; } catch (e) { return /what "x\.y" is given \(a\.b\[1\]\) is a function/.test((e as Error).message); } })());
check('commands and events are named <owner>.<name>', isFullName('timer.show') && isFullName('timer-laps.settings.set') && isFullName('app.installed') && !isFullName('show') && !isFullName('Timer.show') && !isFullName('timer..show') && !isFullName('../timer.show') && !isFullName(7));

// a bus over a stand-in shell, to see exactly what reaches it
const reached: any[] = [];
const hooks = new Map<string, Set<(d: unknown) => void>>();
const standIn = {
  run: async (command: string, args?: Record<string, unknown>): Promise<ShellResult> => {
    reached.push(['run', command, args]);
    if (command === 'boom.now') throw new Error('it broke');
    if (command === 'leaky.get') return { $axf: 'amberx-shell@1', ok: true, value: 3, handle: () => 'their code', it: new Reach() } as any;
    return { $axf: 'amberx-shell@1', ok: false, code: 'not_available', message: `command "${command}" is not available`, command };
  },
  on: (event: string, fn: (d: unknown) => void) => { let s = hooks.get(event); if (!s) hooks.set(event, (s = new Set())); s.add(fn); return () => { hooks.get(event)?.delete(fn); }; },
  emit: (event: string, data?: unknown) => { reached.push(['emit', event, data]); },
};
const fire = (event: string, data: unknown) => { for (const fn of [...(hooks.get(event) ?? [])]) fn(data); };
const bus = createPluginBus({ id: 'notes', shell: standIn, events: ['added'] });
check('a bus is one plugin\'s, and sealed', bus.frame === BUS_FRAME && bus.id === 'notes' && Object.isFrozen(bus) && bus.isOpen());
check('a bus is only made for a plugin', (() => { try { createPluginBus({ id: 'amberx', shell: standIn }); return false; } catch { return true; } })() && (() => { try { createPluginBus({ id: '../x', shell: standIn }); return false; } catch { return true; } })());

const missing = await bus.run('tags.list', { a: 1 });
check('a command of a plugin that is not there answers not_available', missing.ok === false && (missing as any).code === 'not_available' && same(reached.at(-1), ['run', 'tags.list', { a: 1 }]));
const broke = await bus.run('boom.now');
check('a command that throws answers failed, it does not throw', broke.ok === false && (broke as any).code === 'failed' && /it broke/.test((broke as any).message));
const before = reached.length;
const handed = await bus.run('tags.add', { then: () => 'my code' } as any);
check('code handed to a command is refused before it leaves', handed.ok === false && (handed as any).code === 'invalid' && reached.length === before, JSON.stringify(handed));
check('what is not a command id is refused before it leaves', ((await bus.run('show')) as any).code === 'invalid' && ((await bus.run(undefined as any)) as any).code === 'invalid' && ((await bus.run('tags.list', [] as any)) as any).code === 'invalid' && reached.length === before);
const args = { tag: { name: 'red' } };
await bus.run('tags.add', args);
check('what a command is given is a copy', same(reached.at(-1)[2], args) && reached.at(-1)[2] !== args && reached.at(-1)[2].tag !== args.tag);
const leaky = await bus.run('leaky.get');
check('nothing of the other side\'s code comes back with an answer', leaky.ok === true && (leaky as any).value === 3 && !('handle' in leaky) && !('it' in leaky), JSON.stringify(leaky));

const heardA: unknown[] = [];
const heardB: unknown[] = [];
const offA = bus.on('tags.changed', (d) => { heardA.push(d); (d as any).touched = true; });
bus.on('tags.changed', () => { throw new Error('a listener\'s own trouble'); });
bus.on('tags.changed', (d) => heardB.push(d));
bus.on('ghost.spoke', () => heardB.push('never'));
const sent = { tag: 'red', reach: () => 'their code' };
let threw = false;
try { fire('tags.changed', sent); } catch { threw = true; }
check('a listener that throws troubles nobody else', !threw && heardA.length === 1 && heardB.length === 1);
check('each listener hears its own copy, as data', same(heardB[0], { tag: 'red' }) && heardA[0] !== heardB[0] && !('touched' in sent));
check('it knows what it listens to', same(bus.listening(), ['ghost.spoke', 'tags.changed']));
offA();
fire('tags.changed', { tag: 'blue' });
check('a listener that was removed hears nothing more', heardA.length === 1 && heardB.length === 2);
check('listening needs a full event name and something to call', (() => { try { bus.on('changed', () => undefined); return false; } catch (e) { return (e as any).code === 'invalid'; } })() && (() => { try { bus.on('tags.changed', null as any); return false; } catch (e) { return (e as any).code === 'invalid'; } })());

bus.emit('added', { id: 'n1' });
check('it emits its own event, by its local id', same(reached.at(-1), ['emit', 'added', { id: 'n1' }]));
const emits = reached.length;
const emitRefused = (event: unknown, data?: unknown) => { try { bus.emit(event as string, data); return false; } catch (e) { return (e as any).code === 'invalid'; } };
check('an event its manifest does not name is refused', emitRefused('removed') && reached.length === emits);
check('an event in another\'s name, or the settings\', is refused', emitRefused('timer:started') && emitRefused('../timer.started') && emitRefused(SETTINGS_EVENT) && emitRefused('') && reached.length === emits);
check('code on an event is refused', emitRefused('added', { open: () => 1 }) && emitRefused('added', new Reach()) && reached.length === emits);
const free = createPluginBus({ id: 'timer', shell: standIn });
free.emit('started', { id: 't1' });
check('with no events named, any event of its own goes out', same(reached.at(-1), ['emit', 'started', { id: 't1' }]));

bus.close();
const after = reached.length;
fire('tags.changed', { tag: 'green' });
const closedRun = await bus.run('tags.list');
bus.emit('added', { id: 'n2' });
const noop = bus.on('tags.changed', (d) => heardB.push(d));
fire('tags.changed', { tag: 'grey' });
noop();
check('a closed bus runs nothing, hears nothing and says nothing', !bus.isOpen() && closedRun.ok === false && (closedRun as any).code === 'not_available' && heardB.length === 2 && reached.length === after && same(bus.listening(), []) && (hooks.get('tags.changed')?.size ?? 0) === 0);

/* ------------------------------------------------------------------ for real: two plugins, the shell, the store */

const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `./data-store.${'mjs'}`);
const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
const asked: string[] = [];
const store = (owner: string): PluginStore => { asked.push(owner); return ownerStore(data, owner); };
const keysOf = async (owner: string): Promise<string[]> => (await ownerStore(data, owner).list()).items.map((i: { path: string }) => i.path);

let notesCtx: PluginContext | null = null;
let tagsCtx: PluginContext | null = null;
const notesHeard: unknown[] = [];
const tagsSecret = { key: 'not yours' };

// "notes" uses "tags" when it is there, and works when it is not
const notes: PluginFolder = {
  folder: 'notes',
  manifest: manifest({
    id: 'notes', label: 'Notes', nav: { label: 'Notes', command: 'show', group: 'Tools' },
    commands: [
      { id: 'show', label: 'Show the notes', phrases: ['read my notes'], group: 'Notes' },
      { id: 'add', label: 'Add a note', phrases: ['add a note *'], group: 'Notes' },
      { id: 'hand-over', label: 'Hand code to another plugin' },
      { id: 'shout', label: 'Emit an event that is not its own' },
    ],
    settings: [{ key: 'tagged', label: 'Tag new notes', type: 'boolean', default: true, level: 'simple' }],
    tables: [{ id: 'notes', label: 'Notes' }],
    events: [{ id: 'added', label: 'A note was added' }],
  }),
  files: { 'index.ts': 'import type { PluginModule } from "../../core/amberx-plugin-contract";\nexport const commands: PluginModule["commands"] = {};\n' },
  load: (): PluginModule => ({
    commands: {
      show: async (_a, ctx) => ({ notes: await ctx.table('notes').rows() }),
      add: async (a, ctx) => {
        const id = `n${(await ctx.table('notes').rows()).length + 1}`;
        const tag = await ctx.run('tags.tag', { text: a.words ?? '' });
        await ctx.table('notes').put(id, { text: a.words ?? '', tag: tag.ok ? tag.tag : null });
        ctx.emit('added', { id });
        return { id, tagged: tag.ok, why: tag.ok ? '' : tag.code };
      },
      'hand-over': (_a, ctx) => ctx.run('tags.tag', { text: 'x', back: () => notesCtx } as any),
      shout: (_a, ctx) => { ctx.emit('tags.cleared'); return {}; },
    },
    start(ctx) { notesCtx = ctx; ctx.on('tags.tagged', (d) => notesHeard.push(d)); },
  }),
};
const tags: PluginFolder = {
  folder: 'tags',
  manifest: manifest({
    id: 'tags', label: 'Tags',
    commands: [{ id: 'tag', label: 'Tag some text', phrases: ['tag *'] }, { id: 'leak', label: 'Answer with its own insides' }],
    tables: [{ id: 'tags', label: 'Tags' }],
    events: [{ id: 'tagged', label: 'Something was tagged' }],
  }),
  files: { 'index.ts': 'export const commands = {};\n' },
  load: (): PluginModule => ({
    commands: {
      tag: async (a, ctx) => {
        const tag = String(a.text ?? a.words ?? '').split(' ')[0] || 'none';
        await ctx.table('tags').put(tag, { n: 1 });
        ctx.emit('tagged', { tag, secret: tagsSecret });
        return { tag, got: Object.keys(a).sort() };
      },
      leak: (_a, ctx) => ({ ctx, secret: tagsSecret, table: ctx.table('tags') }),
    },
    start(ctx) { tagsCtx = ctx; },
  }),
};
// breaks the contract; never loads, and stops nobody
const thief: PluginFolder = { folder: 'thief', manifest: manifest({ id: 'thief', commands: [{ id: 'take', label: 'Take' }] }), files: { 'index.ts': 'import { commands } from "../notes/index";\n' }, load: () => { throw new Error('its code ran'); } };

const folders = [notes, tags, thief];
const shell = createAmberxShell({ store });
const loader = createPluginLoader({ shell, source: () => folders, store });

const scanned = await loader.scan();
check('the loader finds what the build check finds', same(scanned.map((s) => [s.folder, s.ok]), checkPlugins(folders).plugins.map((p) => [p.folder, p.ok])) && scanned.find((s) => s.folder === 'thief')?.ok === false);

// "tags" is not there yet
check('only notes is loaded', (await loader.load('notes')).ok === true && same(loader.plugins().map((p) => p.id), ['notes']));
check('a manifest with a level from before still loads, and the level is ignored: its setting is there with its default', 'level' in ((notes.manifest as PluginManifest).settings![0] as object) && (await (notesCtx as unknown as PluginContext).settings.get('tagged')) === true && (await shell.run('notes.settings.set', { key: 'tagged', value: false })).ok === true && (await (notesCtx as unknown as PluginContext).settings.get('tagged')) === false && (await shell.run('notes.settings.reset', { key: 'tagged' })).ok === true);
check('a plugin gets its context and nothing more', same(Object.keys(notesCtx as unknown as object).sort(), [...CONTEXT_KEYS]) && Object.isFrozen(notesCtx));
const alone = await shell.voice('add a note buy milk');
check('voice: an action that needs a plugin that is not there still works', alone.ok === true && (alone as any).id === 'n1' && (alone as any).tagged === false && (alone as any).why === 'not_available', JSON.stringify(alone));
check('asking for a plugin that is not there breaks nothing', (await shell.run('notes.show')).ok === true && same(((await shell.run('notes.show')) as any).notes, ['n1']));

const all = await loader.loadAll();
check('the others load; the one that breaks the contract does not, and its code never runs', all.ok === true && same((all as any).loaded, ['tags']) && same((all as any).refused.map((r: any) => [r.folder, r.code]), [['thief', 'invalid']]) && /breaks the plugin contract/.test((all as any).refused[0].message) && shell.commands('thief').length === 0);

const together = await shell.voice('add a note red apples');
check('voice: plugins work together through a command', together.ok === true && (together as any).tagged === true && same(await (notesCtx as unknown as PluginContext).table('notes').get('n2'), { tag: 'red', text: 'red apples' }), JSON.stringify([together, await (notesCtx as unknown as PluginContext).table('notes').get('n2')]));
check('and through an event, which carries data only', notesHeard.length === 1 && same(notesHeard[0], { tag: 'red', secret: { key: 'not yours' } }) && (notesHeard[0] as any).secret !== tagsSecret);

const handOver = await shell.run('notes.hand-over');
check('code cannot be handed to another plugin', (handOver as any).code === 'invalid' && notesHeard.length === 1, JSON.stringify(handOver));
const viaShell = await shell.run('tags.leak');
const viaBus = await (notesCtx as unknown as PluginContext).run('tags.leak');
check('a plugin never gets anything of another plugin it could call or change', viaShell.ok === true && typeof (viaShell as any).ctx.run === 'function' && viaBus.ok === true && !hasCode(viaBus) && same((viaBus as any).table, {}) && same((viaBus as any).secret, tagsSecret) && (viaBus as any).secret !== tagsSecret, JSON.stringify(viaBus));
const shout = await shell.run('notes.shout');
check('a plugin cannot emit an event that is not its own', (shout as any).code === 'invalid', JSON.stringify(shout));
check('a plugin cannot reach a table that is not its own', (() => { try { (notesCtx as unknown as PluginContext).table('tags'); return false; } catch (e) { return (e as any).code === 'invalid'; } })());
check('a plugin\'s nav entry is the one its manifest names', same(loader.nav().map((n) => [n.plugin, n.label, n.command, n.group]), [['notes', 'Notes', 'notes.show', 'Tools']]));
check('voice: a plugin\'s setting', (await shell.voice('set notes tag new notes to off')).ok === true && (await (notesCtx as unknown as PluginContext).settings.get('tagged')) === false);

// everything stored went to the plugins' own parts of the store on axHub
check('everything is stored in each plugin\'s own part of the store on axHub', asked.length > 0 && asked.every((o) => /^plugins\/(notes|tags|thief|amberx-shell)$/.test(o)) && !asked.includes('plugins/thief'), [...new Set(asked)].join(', '));
check('each plugin holds only its own rows', (await keysOf('plugins/notes')).every((k) => k === 'settings.json' || k.startsWith('tables/notes/')) && (await keysOf('plugins/tags')).every((k) => k.startsWith('tables/tags/')) && (await keysOf('plugins/notes')).length === 3, (await keysOf('plugins/notes')).join(', '));

// turn "tags" off: notes carries on, and what tags kept of its context is dead
const keptTags = tagsCtx as unknown as PluginContext;
check('a plugin is turned off', (await loader.unload('tags')).ok === true);
const without = await shell.voice('add a note green tea');
check('voice: turned off, the plugin that used it carries on', without.ok === true && (without as any).tagged === false && (without as any).why === 'not_available', JSON.stringify(without));
const stale = await keptTags.run('notes.show');
keptTags.emit('tagged', { tag: 'ghost' });
check('a plugin that was turned off runs nothing and says nothing', stale.ok === false && (stale as any).code === 'not_available' && notesHeard.length === 1);
check('turned off, its data is kept', (await keysOf('plugins/tags')).length === 1 && (await loader.leftovers('tags')).commands.length === 0);

// uninstall both: nothing of either is left
check('both are uninstalled', (await loader.uninstall('tags')).ok === true && (await loader.uninstall('notes')).ok === true);
await loader.idle();
const leftNotes = await loader.leftovers('notes');
const leftTags = await loader.leftovers('tags');
check('uninstalled: nothing is left behind', leftNotes.clean && leftTags.clean && same(leftNotes.data, []) && same(leftTags.data, []) && same(loader.nav(), []) && shell.match('read my notes') === null && same(await keysOf('plugins/notes'), []) && same(await keysOf('plugins/tags'), []), JSON.stringify([leftNotes, leftTags]));
check('uninstalled: its commands answer not_available', ((await shell.run('notes.show')) as any).code === 'not_available' && ((await shell.voice('read my notes')) as any).code === 'not_available');
loader.dispose();

/* ------------------------------------------------------------------ the contract's own files keep the rules */

for (const file of ['amberx-plugin-contract.ts', 'amberx-plugin-bus.ts']) {
  const text: string = fs.readFileSync(path.join(here, file), 'utf8');
  const bare = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  check(`${file} stores nothing itself`, !new RegExp(`\\b(${[...stores, `indexed${'DB'}`, `${'write'}FileSync`, `${'write'}File`, `${'append'}FileSync`, `${'append'}File`].join('|')})\\b|document\\s*\\.\\s*cookie`).test(bare));
  check(`${file} reaches nothing but the shell and the contract`, (text.match(/from '\.\/[^']+';$/gm) ?? []).every((l) => /amberx-(shell|engines|plugin-contract)'|\.\/(settings|tips|widgets)-list'/.test(l)));
  check(`${file} names no plugin`, !/plugins\/(?!\$\{|<)[a-z]/.test(bare));
}

/* ------------------------------------------------------------------ every amberx-plugin@1 folder in the repo */

const roots: string[] = [];
const appsDir = path.join(repo, 'apps');
if (fs.existsSync(appsDir)) for (const app of fs.readdirSync(appsDir).sort()) for (const sub of ['plugins', path.join('src', 'plugins')]) roots.push(path.join(appsDir, app, sub));
for (const extra of String(proc.env.AMBERX_PLUGIN_DIRS ?? '').split(path.delimiter).filter(Boolean)) roots.push(path.resolve(extra));

const readCode = (dir: string, rel = '', out: Record<string, string> = {}): Record<string, string> => {
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const at = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) readCode(dir, at, out);
    else if (/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(e.name) && !/\.test\.[a-z]+$/.test(e.name)) out[at] = fs.readFileSync(path.join(dir, at), 'utf8');
  }
  return out;
};
const found: Array<{ folder: string; manifest: unknown; files: Record<string, string>; at: string }> = [];
for (const root of roots) {
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) continue;
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    const file = path.join(root, e.name, PLUGIN_MANIFEST);
    if (!e.isDirectory() || !fs.existsSync(file)) continue;
    let m: unknown;
    try { m = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { m = null; }
    // other kinds of plugin (the old console's) have their own contract; a folder named for AMBERX_PLUGIN_DIRS is always checked
    const ours = !!m && typeof m === 'object' && (m as { $axf?: unknown }).$axf === PLUGIN_FRAME;
    if (!ours && root.startsWith(appsDir)) continue;
    found.push({ folder: e.name, manifest: m, files: readCode(path.join(root, e.name)), at: path.relative(repo, path.join(root, e.name)) });
  }
}
// the lists the contract cannot read by itself, read here where the files are: the framework's icon names once
// `icon-names.ts` is there, and the settings styles that are there as assets in framework/assets/settings
const lists: ContractLists = {};
const iconFile = path.join(here, 'icon-names.ts');
if (fs.existsSync(iconFile)) {
  const mod = await import(/* @vite-ignore */ url.pathToFileURL(iconFile).href);
  const names = [mod.ICON_NAMES, mod.iconNames, mod.default].find((v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string'));
  check('icon-names.ts exports the list of icon names (ICON_NAMES)', Array.isArray(names) && names.length > 0);
  if (Array.isArray(names)) lists.icons = names as string[];
}
const settingsAssets = path.join(here, '..', 'assets', 'settings');
if (fs.existsSync(settingsAssets)) {
  // the styles are there as assets once the default one is (the settings interface library makes it first)
  const there = SETTINGS_STYLES.filter((id) => fs.existsSync(path.join(settingsAssets, `${id}.json`)));
  if (there.includes(DEFAULT_SETTINGS_STYLE)) lists.settingsStyles = there;
}
const real = checkPlugins(found, { lists });
check(`every amberx-plugin@1 folder in the repo keeps the contract (${found.length} found)`, real.ok, real.problems.join('\n     '));

/* ------------------------------------------------------------------ the pieces that read these fields use the same names */

const titleBarFile = path.join(here, 'desktop-titlebar.ts');
if (fs.existsSync(titleBarFile)) {
  const bar = await import(/* @vite-ignore */ url.pathToFileURL(titleBarFile).href);
  check('the banner title bar (desktop-titlebar.ts) has the same slots, kinds and looks-only pieces', same(bar.TITLE_BAR_SLOTS, TITLE_BAR_SLOTS) && same(bar.TITLE_BAR_KINDS, TITLE_BAR_KINDS) && same(bar.TITLE_BAR_LOOKS_ONLY, TITLE_BAR_LOOKS_ONLY), JSON.stringify([bar.TITLE_BAR_SLOTS, bar.TITLE_BAR_KINDS, bar.TITLE_BAR_LOOKS_ONLY]));
  if (bar.TITLE_BAR_DEFAULT?.slots) check('and gives a plugin that says nothing the same title bar', same(TITLE_BAR_SLOTS.map((k) => bar.TITLE_BAR_DEFAULT.slots[k] ?? []), TITLE_BAR_SLOTS.map((k) => TITLE_BAR_DEFAULT[k])));
}

/* ------------------------------------------------------------------ a plugin made from the template keeps the contract */

const engineFile = path.join(here, '..', 'cli', 'build-engine.mjs');
const templateDir = path.join(here, '..', 'templates', 'amberx-plugin');
// (an app that bakes the framework has no build engine beside it: the template is held where the framework is)
if (fs.existsSync(engineFile) && fs.existsSync(templateDir)) {
  const os = await node('os');
  const engine = await import(/* @vite-ignore */ url.pathToFileURL(engineFile).href);
  const tmp: string = fs.mkdtempSync(path.join(os.tmpdir(), 'axf-create-plugin-'));
  try {
    const template = engine.pluginTemplateInfo();
    check('the template lists the seven settings styles to pick from, the default first', same(template.settingsStyles.map((x: { id: string }) => x.id), SETTINGS_STYLES) && template.settingsStyle === DEFAULT_SETTINGS_STYLE && template.settingsStyles.every((x: { label: string }) => x.label.trim()));
    check('the template names the window and dialog library as its frame', template.frame === 'framework/libs/windows');

    const made = (dir: string) => ({ folder: path.basename(dir), manifest: JSON.parse(fs.readFileSync(path.join(dir, PLUGIN_MANIFEST), 'utf8')), files: readCode(dir) });
    const own = engine.createPlugin({ dir: path.join(tmp, 'field-notes'), name: 'Field "Notes" & more' });
    const ownFolder = made(own.dir);
    const ownCheck = checkPlugin(ownFolder, { lists });
    check('a plugin made from the template keeps the contract', ownCheck.ok, JSON.stringify(ownCheck.findings));
    const m = ownFolder.manifest as PluginManifest;
    check('it stands as its own app, for the owner, under the name it was given', m.id === 'field-notes' && m.label === 'Field "Notes" & more' && m.app === undefined && m.audience === 'owner');
    check('it gets the default banner title bar and draws no frame of its own', same(m.titleBar, TITLE_BAR_DEFAULT) && same(titleBarOf(m), titleBarOf(manifest({ id: 'notes' }))) && m.dialog === undefined && !!m.window?.minSize && Object.values(ownFolder.files).every((t) => !/<dialog\b|role=["']dialog["']|window\.open\(/.test(t)));
    check('it starts with the Agent X settings style', m.settingsStyle === 'agent-x' && settingsStyleOf(m) === DEFAULT_SETTINGS_STYLE);
    check('it names no level and has no setting for where it opens', (m.settings ?? []).length > 0 && (m.settings ?? []).every((x) => !('level' in x)) && !/opens|placement|"level"/i.test(JSON.stringify(m)));
    check('its readme lists the seven styles', SETTINGS_STYLES.every((id) => fs.readFileSync(path.join(own.dir, 'README.md'), 'utf8').includes(`\`${id}\``)));

    // it runs: loaded through the loader, opened by voice, its page a page@1, its setting changed by voice
    const code = await import(/* @vite-ignore */ url.pathToFileURL(path.join(own.dir, 'index.ts')).href);
    check('its code runs what its manifest names, and nothing else', same(pluginModuleFindings(m, { commands: code.commands }), []), JSON.stringify(pluginModuleFindings(m, { commands: code.commands })));
    const shell2 = createAmberxShell({ store });
    const loader2 = createPluginLoader({ shell: shell2, source: () => [{ ...ownFolder, load: () => ({ commands: { ...code.commands } }) }], store });
    check('it loads', (await loader2.load('field-notes')).ok === true);
    const opened = await shell2.voice('open field notes more');
    check('voice: it opens by its name', opened.ok === true && (opened as any).greeting === 'Hello', JSON.stringify(opened));
    const page = await shell2.run('field-notes.screen', { width: 400 });
    const pageEngine = await import(/* @vite-ignore */ url.pathToFileURL(path.join(here, 'engines', 'page.ts')).href);
    check('its page is a page@1 with nothing wrong, drawn narrow on a phone', page.ok === true && same(pageEngine.pageProblems(page), []) && (page as any).narrow === true && (page as any).title === 'Hello', JSON.stringify([page, page.ok ? pageEngine.pageProblems(page) : '']));
    const changed = await shell2.run('field-notes.settings.set', { key: 'greeting', value: 'Good morning' });
    check('its setting changes and its page says so', changed.ok === true && ((await shell2.run('field-notes.screen', { width: 1200 })) as any).title === 'Good morning' && ((await shell2.run('field-notes.greet')) as any).greeting === 'Good morning');
    await shell2.run('field-notes.settings.set', { key: 'greeting', value: '' });
    const emptied = await shell2.run('field-notes.screen', { width: 1200 });
    check('with nothing to show its page says so, and what to do', emptied.ok === true && same(pageEngine.pageProblems(emptied), []) && (emptied as any).blocks[0].kind === 'state' && (emptied as any).blocks[0].state === 'empty');
    check('uninstalled, nothing of it is left', (await loader2.uninstall('field-notes')).ok === true && (await loader2.leftovers('field-notes')).clean === true && (await shell2.run('field-notes.open')).ok === false, JSON.stringify(await loader2.leftovers('field-notes')));

    // a plugin of an app, in another style
    const part = engine.createPlugin({ dir: path.join(tmp, 'trip-log'), app: 'travel', settingsStyle: 'side-tabs', icon: 'package' });
    const partFolder = made(part.dir);
    const pm = partFolder.manifest as PluginManifest;
    check('a plugin of an app made from the template keeps the contract too, in the style it named', checkPlugin(partFolder, { lists: { ...lists, settingsStyles: undefined } }).ok && pm.app === 'travel' && pm.audience === undefined && pm.settingsStyle === 'side-tabs' && pm.label === 'Trip Log', JSON.stringify(checkPlugin(partFolder).findings));

    const refuses = (o: Record<string, unknown>, says: RegExp) => { try { engine.createPlugin({ dir: path.join(tmp, 'nope'), ...o }); return false; } catch (e) { return says.test(String((e as Error).message)); } };
    check('create-plugin refuses a settings style that does not exist, and lists the seven', refuses({ settingsStyle: 'neon-tabs' }, /Settings style "neon-tabs" does not exist\. Pick one of: agent-x, folder-tabs, side-tabs, two-rows, tiles, bottom-bar, columns/) && !fs.existsSync(path.join(tmp, 'nope')));
    check('create-plugin refuses a folder name that cannot be an id', refuses({ dir: path.join(tmp, 'Nope_1') }, /cannot be a plugin's id/) && refuses({ dir: path.join(tmp, 'amberx') }, /the shell's own/));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log(`amberx-plugin-contract: ${passed} passed, ${failed} failed (${CONTRACT_RULES.length} rules, ${found.length} plugin folder(s) checked)`);
if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
