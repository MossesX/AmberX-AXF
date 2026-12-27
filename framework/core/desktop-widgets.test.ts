/**
 * Tests of the desktop's widgets (desktop-widget@1 the asset type and its rules, desktop-widgets@1 the running half).
 * Run: npx -y tsx framework/core/desktop-widgets.test.ts
 *
 * It fails when:
 *   - the asset type is not in the registry with its schema, its map, its default settings interface, or the two
 *     validators (core and the build engine) say different things about one asset
 *   - a widget that is not data passes the check, or one that names a command that does not exist does
 *   - a widget leaves the screen, covers another, or jumps when the screen turns or changes size
 *   - adding, moving, sizing, removing or setting a widget is not a command, does not work by voice, or is not kept
 *   - a widget that cannot be read takes the others down, or does not say so on itself
 *   - an app or a plugin that is removed leaves a widget, or anything saved about one, behind
 *   - two people see each other's widgets, places or settings; a user gets a widget that is the owner's
 *   - anything is kept anywhere but the person's own row on axHub
 *   - a card (what a read answers: an icon, pages, an X, lines in its menu, snug, away) is taken from anything but a
 *     read, runs a command that is not there, is drawn while it is away, is listed or removed like a widget, or
 *     takes the whole width of a narrow screen while it has a narrower size
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time; the framework has no @types/node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { userMayRunShell } from './amberx-access';
import { APP_MANIFEST_KEYS, appManifestProblems } from './amberx-apps';
import { MANIFEST_KEYS, pluginManifestFindings } from './amberx-plugin-contract';
import { createAppSettings } from './amberx-settings';
import { SHELL_STORE_OWNER, createAmberxShell, type ShellStore } from './amberx-shell';
import {
  DESK_WIDGETS_COMMANDS, DESK_WIDGETS_DOC, DESK_WIDGETS_HOST, DESK_WIDGET_ASSET, WIDGETS_WORDS, WIDGET_SIZES, WIDGET_SIZE_IDS,
  dropCell, fitSize, forgetWidgets, layoutWidgets, manifestWidgetProblems, normalizeDeskWidgets, normalizeWidget, shippedWidgets, widgetContent, widgetFindings, widgetsFromAssets, widgetsMenuItem, widgetsSettings,
  type DeskWidgetsView,
} from './desktop-widgets';
import { contentCommands, desktopWidgetErrors, widgetAway, widgetDataErrors } from './engines/desktop-widget-rules.mjs';
import { createFrameworkMaps, mapForAssetType } from './engines/asset-maps.mjs';
import { consoleAsset, registerConsoleAssets } from './engines/console-assets.mjs';
import { appearanceBox, desktopMenu, desktopSettingAddress, desktopSettingsButton, type DesktopMenuItem } from './desktop-settings';
import { createSettingsPages, type SettingsOwner } from './settings-page';
import { validateAsset } from './validate';
import { ASSET_TYPES } from './types';
import { spawnSync } from 'node:child_process';

async function main() {
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const flat = (items: DesktopMenuItem[]): DesktopMenuItem[] => items.flatMap((i) => [i, ...flat(i.items ?? [])]);
const here = path.dirname(fileURLToPath(import.meta.url));
const json = (rel: string) => JSON.parse(fs.readFileSync(path.join(here, '..', rel), 'utf8'));

/* ------------------------------------------------------------------ the asset type, like every other */

const registry = json('schemas/asset-types.json');
const own = json('schemas/asset-types.amberx.json');
const type = own.types['desktop-widget'];
check('desktop-widget is an asset type of its own, in the registry of the types only the AmberX shell draws', !!type && own.$id === 'axf/asset-types.amberx' && own.frameworkVersion === registry.frameworkVersion);
check('…so the shared registry, and every list and fixture made from it, is as it was', !('desktop-widget' in registry.types) && !(ASSET_TYPES as readonly string[]).includes('desktop-widget'));
check('…it is not a banner or toolbar widget, never rolled, never shared', type.widget !== true && type.attachable !== true && type.roll.slot === false && type.roll.asset === false && type.shared === false);
check('…a skin reaches it: it says how', type.skin?.by === 'none' && /tokens/.test(type.skin.why));
const schema = json('schemas/json/desktop-widget.schema.json');
const dataProps = schema.properties?.data?.properties ?? {};
check('its schema is generated, with every field of the contract', ['owner', 'icon', 'sizes', 'shows', 'read', 'settings', 'for', 'refresh', 'starts'].every((k) => dataProps[k]), Object.keys(dataProps).join(','));
const iface = json('assets/settings/default-desktop-widget.json');
check('its default settings interface ships, built for it', iface.type === 'settings' && iface.data.builtFor === 'asset:desktop-widget');
const maps = createFrameworkMaps({ assetTypes: registry.types, tokens: json('schemas/token-registry.json').tokens }).maps;
const reg = registerConsoleAssets(maps);
check('it has its own map in the map of maps, defined when the shell\'s assets are registered', maps.mapOfMaps().maps.some((m: any) => m.id === 'desktop-widget' && m.assetTypes.includes('desktop-widget')) && mapForAssetType(maps, 'desktop-widget') === 'desktop-widget');
check('…registering twice, or after the type was adopted with the others, is the same map', registerConsoleAssets(maps).ok && registerConsoleAssets(createFrameworkMaps({ assetTypes: { ...registry.types, ...own.types }, tokens: [] }).maps).ok && maps.mapOfMaps().maps.filter((m: any) => m.id === 'desktop-widget').length === 1);
check('…and the console registers the widget every widget is drawn from, with its parts', reg.ok && maps.has(DESK_WIDGET_ASSET) && ['frame', 'name', 'icon', 'text', 'number', 'state', 'rows', 'row', 'buttons', 'button', 'problem', 'again', 'empty'].every((p) => maps.has(`${DESK_WIDGET_ASSET}#${p}`)), JSON.stringify(reg.problems));
check('…held by the desktop page, which has a part for the widgets', consoleAsset('page:amberx.desktop').holds.includes(DESK_WIDGET_ASSET) && consoleAsset('page:amberx.desktop').parts.some((p: any) => p.id === 'widgets'));

const asset = (data: unknown, id = 'hello', name = 'Hello') => ({ $axf: 'asset@1', type: 'desktop-widget', id, name, version: '1.0.0', data });
const GOOD = { icon: 'star', sizes: ['small', 'wide'], shows: { text: 'Hello.', state: { label: 'Ready', tone: 'success' } }, starts: 'on' };
/** The build engine's validator, run as the CLI runs it (plain node): what it says about one asset. */
const buildValidate = (a: unknown) => JSON.parse(spawnSync('node', ['--input-type=module', '-e', `import { validateAsset } from ${JSON.stringify(path.join(here, '../cli/build-engine.mjs'))}; const r = validateAsset(${JSON.stringify(a)}); console.log(JSON.stringify(Array.isArray(r) ? r : r.errors ?? []));`], { encoding: 'utf8' }).stdout || '["the build engine did not answer"]');
const errorsOf = (r: any): string[] => (Array.isArray(r) ? r : r.errors ?? []);
const both = (a: unknown) => [errorsOf(validateAsset(a)), buildValidate(a)].map((e: string[]) => e.filter((x) => /sizes|icon|shows|refresh|for is|settings|read|starts|owner/.test(x)).map((x) => x.replace(/^data\./, '')).sort());
check('a good widget asset passes both validators', both(asset(GOOD)).every((e) => e.length === 0), JSON.stringify(both(asset(GOOD))));
const BAD = { icon: 'rocket', sizes: ['huge'], shows: { html: '<b>x</b>', state: { label: 'x', tone: 'pink' } }, refresh: 1, for: 'me', settings: [{ key: 'a', label: 'A', type: 'choice', options: [{ id: 'one', label: 'One' }] }] };
const bad = both(asset(BAD));
check('a bad one is named by both, the same', bad[0].length >= 6 && same(bad[0], bad[1]), JSON.stringify(bad));
check('…what is wrong is said in plain words', ['sizes lists', 'icon "rocket"', 'for is one of', 'refresh is seconds', 'shows.html is not something a widget shows', 'shows.state', 'settings[0]'].every((w) => desktopWidgetErrors('desktop-widget', BAD).some((e) => e.includes(w))), desktopWidgetErrors('desktop-widget', BAD).join(' | '));
check('a widget shows something: no shows and no read is refused', widgetDataErrors({ sizes: ['small'] }).some((e) => /shows or read/.test(e)));
check('the validator leaves every other type alone', desktopWidgetErrors('dialog', BAD).length === 0);
check('the desktop\'s own widgets are read from assets of the type, and only those', same(widgetsFromAssets([asset(GOOD), asset(BAD, 'bad'), { $axf: 'asset@1', type: 'dialog', id: 'x', name: 'X', data: GOOD }, null]).map((w) => [w.id, w.name, w.owner, w.starts]), [['hello', 'Hello', 'desktop', 'on']]));

/* ------------------------------------------------------------------ pure: what it shows, made safe to draw */

const c = widgetContent({ text: '  Two\n lines ', number: 7, state: { label: 'Late', tone: 'pink' }, rows: [{ label: 'A', value: 3, command: 'notes.open', args: { id: 1 } }, { label: '' }, 'x', { label: 'B', icon: 'rocket', command: 'not a command' }], buttons: [{ label: 'Go', command: 'notes.new' }, { label: 'No command' }], html: '<script>' });
check('what a widget shows is only the five kinds, cleaned', c && c.text === 'Two lines' && c.number.value === 7 && c.state.tone === 'neutral' && c.rows.length === 2 && c.rows[0].command === 'notes.open' && c.rows[0].value === '3' && !c.rows[1].command && !c.rows[1].icon && c.buttons.length === 1 && !('html' in c), JSON.stringify(c));
check('nonsense shows nothing instead of breaking', widgetContent('x') === null && widgetContent({ rows: 'x', buttons: [null] }) === null && widgetContent(null) === null);
check('a long list is cut to the most a widget shows', widgetContent({ rows: Array.from({ length: 80 }, (_, i) => ({ label: `Row ${i}` })) })!.rows!.length === 24);

/* ------------------------------------------------------------------ pure: shipped widgets and the check */

const NOTES = { plugins: ['notes-list'], widgets: [
  { id: 'today', name: 'Today', icon: 'star', sizes: ['small', 'wide', 'large'], read: { command: 'notes.today' }, refresh: 60, starts: 'on', settings: [{ key: 'done', label: 'Show done', type: 'switch', default: false }, { key: 'order', label: 'Order', type: 'choice', default: 'newest', options: [{ id: 'newest', label: 'Newest first' }, { id: 'oldest', label: 'Oldest first' }] }] },
  { id: 'count', name: 'Note count', icon: 'layers', sizes: ['small'], shows: { number: { value: 3, label: 'notes' }, buttons: [{ label: 'New note', command: 'notes.new' }] } },
  { id: 'boss', name: 'Boss only', icon: 'bell', sizes: ['small'], shows: { text: 'Only the owner sees this.' }, for: 'owner', starts: 'on' },
] };
const shipped = shippedWidgets('notes', NOTES);
check('a widget an app ships is its own: its id carries the app, and it may run the app\'s plugins\' commands', same(shipped.map((w) => [w.id, w.owner]), [['notes.today', 'notes'], ['notes.count', 'notes'], ['notes.boss', 'notes']]) && same(shipped[0]!.family, ['notes-list']));
check('…what is not a widget is left out', shippedWidgets('notes', { widgets: [{ id: 'x' }, 'y', { id: 'ok', name: 'OK', sizes: ['small'], shows: { text: 'x' } }] }).length === 1);
check('the check passes widgets that name commands that exist', widgetFindings(shipped, { commands: ['notes.today', 'notes.new'] }).length === 0);
check('…and fails one that names a command that does not exist', widgetFindings(shipped, { commands: ['notes.new'] }).some((f) => f.widget === 'notes.today' && /"notes.today", which does not exist/.test(f.problem)));
check('…and one that runs another owner\'s command', widgetFindings(shippedWidgets('notes', { widgets: [{ id: 'spy', name: 'Spy', sizes: ['small'], shows: { buttons: [{ label: 'Go', command: 'mail.send' }] } }] }), { commands: ['mail.send'] }).some((f) => /not a command of notes/.test(f.problem)));
check('a manifest that lists widgets is checked: a good one passes', manifestWidgetProblems('notes', NOTES, ['notes.today', 'notes.new']).length === 0, manifestWidgetProblems('notes', NOTES, ['notes.today', 'notes.new']).join(' | '));
check('…a bad one is named', manifestWidgetProblems('notes', { widgets: [{ id: 'Bad Id', name: 'x' }, { id: 'ok', name: 'OK', sizes: ['giant'], shows: { text: 'x' } }, { id: 'mine', name: 'Mine', owner: 'desktop', sizes: ['small'], shows: { text: 'x' } }] }).length === 3 && manifestWidgetProblems('notes', { widgets: 'x' })[0] === 'widgets is a list');
check('widgets is a key of an app\'s and of a plugin\'s manifest', (APP_MANIFEST_KEYS as readonly string[]).includes('widgets') && (MANIFEST_KEYS as readonly string[]).includes('widgets'));
check('…an app manifest with a bad widget is refused', appManifestProblems({ $axf: 'amberx-app@1', id: 'notes', name: 'Notes', plugins: [], noSettings: 'Nothing to choose.', widgets: [{ id: 'ok', name: 'OK', sizes: ['giant'], shows: { text: 'x' } }] }).some((p) => /sizes lists/.test(p)));
const pluginFindings = (widgets: unknown) => pluginManifestFindings({ $axf: 'amberx-plugin@1', id: 'notes-list', label: 'Notes list', version: '1.0.0', app: 'notes', entry: 'index.ts', noSettings: 'Nothing to choose.', commands: [{ id: 'show', label: 'Show the notes' }], widgets, builtWith: { model: 'claude-fable-5-2', builtAt: '2026-12-27' } }).map((f: any) => f.message ?? String(f));
check('…a plugin manifest whose widget names a command the plugin does not have is refused', pluginFindings([{ id: 'w', name: 'W', sizes: ['small'], read: { command: 'notes-list.gone' } }]).some((m: string) => /"notes-list.gone", which does not exist/.test(m)) && !pluginFindings([{ id: 'w', name: 'W', sizes: ['small'], read: { command: 'notes-list.show' } }]).some((m: string) => /widget/.test(m)), pluginFindings([{ id: 'w', name: 'W', sizes: ['small'], read: { command: 'notes-list.gone' } }]).join(' | '));

/* ------------------------------------------------------------------ pure: where they sit */

const W = (id: string, size = 'small', place?: unknown, sizes: string[] = [...WIDGET_SIZE_IDS]) => ({ id, sizes, size, ...(place ? { place } : {}) });
const inGrid = (boxes: any[], g: { cols: number; rows: number }) => boxes.every((b) => b.col >= 0 && b.row >= 0 && b.col + b.w <= g.cols && b.row + b.h <= g.rows);
const apart = (boxes: any[]) => boxes.every((a, i) => boxes.every((b, j) => i === j || !(a.col < b.col + b.w && b.col < a.col + a.w && a.row < b.row + b.h && b.row < a.row + a.h)));
const COMPUTER = { cols: 16, rows: 8 };
const PHONE = { cols: 4, rows: 7 };
const PHONE_TURNED = { cols: 9, rows: 3 };
const fresh = layoutWidgets([W('a'), W('b', 'wide'), W('c', 'large')], COMPUTER);
check('a widget nobody placed starts at the top right, the next ones beside it, none over another', fresh[0]!.col === 14 && fresh[0]!.row === 0 && inGrid(fresh, COMPUTER) && apart(fresh), JSON.stringify(fresh));
check('…and keeps clear of the icons', (() => { const b = layoutWidgets([W('a', 'wide')], PHONE, [{ col: 0, row: 0, w: 4, h: 2 }])[0]!; return b.row >= 2 && inGrid([b], PHONE); })());
const dropped = layoutWidgets([W('a', 'small', dropCell(3, 2, 2, 2, COMPUTER)), W('b', 'wide', dropCell(40, 40, 4, 2, COMPUTER))], COMPUTER);
check('a widget dropped on a cell is there, and one dropped outside is pulled back inside the screen', dropped[0]!.col === 3 && dropped[0]!.row === 2 && dropped[0]!.placed && dropped[1]!.col === 12 && dropped[1]!.row === 6 && inGrid(dropped, COMPUTER));
const pile = layoutWidgets([W('a', 'wide', dropCell(5, 3, 4, 2, COMPUTER)), W('b', 'wide', dropCell(6, 3, 4, 2, COMPUTER)), W('c', 'large', dropCell(5, 2, 4, 4, COMPUTER))], COMPUTER);
check('two dropped on the same cells never overlap: the first keeps them, the next moves beside it', pile[0]!.col === 5 && pile[0]!.row === 3 && apart(pile) && inGrid(pile, COMPUTER), JSON.stringify(pile));
check('…of two put on the same cells, the one placed last keeps them', (() => { const b = layoutWidgets([{ ...W('a', 'wide', dropCell(5, 3, 4, 2, COMPUTER)), rank: 1 }, { ...W('b', 'wide', dropCell(5, 3, 4, 2, COMPUTER)), rank: 2 }], COMPUTER); return b[1]!.col === 5 && b[1]!.row === 3 && apart(b) && b[0]!.id === 'a'; })());
const edge = W('a', 'wide', dropCell(12, 6, 4, 2, COMPUTER));
check('when the window gets smaller, one at the bottom right stays at the bottom right', (() => { const b = layoutWidgets([edge], { cols: 10, rows: 5 })[0]!; return b.col === 6 && b.row === 3; })());
check('when the screen turns, every widget is still whole inside it and apart', [PHONE, PHONE_TURNED, { cols: 1, rows: 1 }, { cols: 3, rows: 2 }].every((g) => { const b = layoutWidgets([edge, W('b', 'large', dropCell(0, 0, 4, 4, COMPUTER))], g); return inGrid(b, g) && (g.cols * g.rows < 12 || apart(b)); }));
check('a size that does not fit the screen is cut to the biggest of its sizes that does', fitSize(['small', 'wide', 'large'], 'large', PHONE_TURNED).size === 'wide' && fitSize(['large'], 'large', { cols: 3, rows: 3 }).w === 3 && fitSize(['small', 'tall'], 'tall', PHONE).size === 'tall');
check('a named spot is that spot on any screen', [COMPUTER, PHONE, PHONE_TURNED].every((g) => { const [tl, br, mid] = layoutWidgets([W('a', 'small', { anchor: 'top-left' }), W('b', 'small', { anchor: 'bottom-right' }), W('c', 'small', { anchor: 'center' }, ['small'])], g); return tl!.col === 0 && tl!.row === 0 && br!.col + br!.w === g.cols && br!.row + br!.h === g.rows && inGrid([mid], g); }));
check('the same screen gives the same places every time', same(layoutWidgets([W('a'), W('b', 'wide'), edge], COMPUTER), layoutWidgets([W('a'), W('b', 'wide'), edge], COMPUTER)));
check('with no room at all it is still shown', layoutWidgets([W('a'), W('b'), W('c')], { cols: 2, rows: 2 }).length === 3);

/* ------------------------------------------------------------------ pure: what is saved */

const savedDoc = normalizeDeskWidgets({ on: { 'notes.today': false, '../etc': true, x: 'yes' }, sizes: { 'notes.today': 'large', y: 'giant' }, places: { wide: { 'notes.today': { col: 3, row: 1, cols: 16, rows: 8 }, z: { anchor: 'moon' } }, narrow: { 'notes.today': { anchor: 'top-left' } } }, values: { 'notes.today': { done: true, order: 'oldest', big: { a: 1 } } } });
check('what is saved is cleaned: unknown keys, sizes and places are dropped', same(savedDoc.on, { 'notes.today': false }) && same(savedDoc.sizes, { 'notes.today': 'large' }) && same(Object.keys(savedDoc.places.wide), ['notes.today']) && same(savedDoc.values, { 'notes.today': { done: true, order: 'oldest' } }));
check('forgetting an owner\'s widgets leaves nothing of them', (() => { const f = forgetWidgets(savedDoc, (k) => k.startsWith('notes.')); return !Object.keys(f.on).length && !Object.keys(f.sizes).length && !Object.keys(f.places.wide).length && !Object.keys(f.places.narrow).length && !Object.keys(f.values).length; })());

/* ------------------------------------------------------------------ live: one person's desktop */

const data = new Map<string, unknown>();
const storeOf = (person: string) => (owner: string): ShellStore => ({
  value: async (rel, fallback = null) => (data.has(`${person}|${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${person}|${owner}|${rel}`))) : fallback),
  set: async (rel, v) => { data.set(`${person}|${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
  delete: async (rel) => { data.delete(`${person}|${owner}|${rel}`); },
});
const OWN = widgetsFromAssets([asset({ icon: 'home', sizes: ['small', 'wide'], shows: { text: 'Welcome.' } }, 'welcome', 'Welcome')]);
function deskOf(person: string, who: 'owner' | 'user') {
  const store = storeOf(person);
  const shell = createAmberxShell({ store });
  const owners: SettingsOwner[] = [];
  let clock = 1_000_000;
  const state = { fail: '', hang: false, reads: 0, got: null as any };
  const pages = createSettingsPages({ shell, settings: createAppSettings({ shell, store }), owners: () => owners, store, tips: { who }, widgets: { own: () => OWN } });
  const install = () => {
    shell.install({ id: 'notes', label: 'Notes', kind: 'app', commands: [
      { id: 'new', label: 'New note', phrases: ['new note'], run: async () => ({ made: true }) },
      { id: 'today', label: 'Today\'s notes', effect: 'read', run: async (args) => {
        state.reads++; state.got = args;
        if (state.hang) await new Promise(() => {});
        if (state.fail) throw new Error(state.fail);
        return { widget: { text: `${person}'s day`, rows: [{ label: 'Call Sam', value: '9:00', command: 'notes.new' }, { label: 'Ghost', command: 'notes.gone' }], buttons: [{ label: 'New note', command: 'notes.new' }, { label: 'Spy', command: 'amberx.desktop' }] } };
      } },
    ] });
    owners.push({ id: 'notes', label: 'Notes', kind: 'app', manifest: { noSettings: 'Notes has nothing to choose.', ...NOTES } });
  };
  install();
  const row = () => data.get(`${person}|${SHELL_STORE_OWNER}|${DESK_WIDGETS_DOC}`) as Record<string, any> | undefined;
  const view = async () => (await pages.deskWidgets()) as DeskWidgetsView;
  const run = async (id: string, args: Record<string, unknown> = {}) => (await shell.run(id, args)) as Record<string, any>;
  const say = async (text: string) => (await shell.voice(text)) as Record<string, any>;
  const one = async (id: string) => (await view()).widgets.find((w) => w.id === id);
  return { shell, pages, owners, row, view, run, say, one, state, install, tick: (ms: number) => { clock += ms; } };
}
const on = (v: DeskWidgetsView) => v.widgets.map((w) => w.id);

const A = deskOf('brett', 'owner');
let v = await A.view();
check('the desktop is a widget host of the host engine, taking desktop widgets only', same(A.shell.engines.get('widgets').hostSpec(DESK_WIDGETS_HOST.host)?.types, ['desktop-widget']));
check('a new desktop has the widgets that start on, and lists every widget there is', same(on(v), ['notes.today', 'notes.boss']) && same(v.list.map((w) => [w.id, w.on]), [['welcome', false], ['notes.today', true], ['notes.count', false], ['notes.boss', true]]), JSON.stringify(v.list));
check('…and nothing is saved while everything is as it started', A.row() === undefined && v.changed === false);
const today = v.widgets[0]!;
check('a widget says whose it is, its sizes and where it is addressed', today.owner === 'notes' && today.ownerLabel === 'Notes' && same(today.sizes, ['small', 'wide', 'large']) && today.size === 'small' && today.address === 'view:amberx-desktop/panel:widget-notes-today');
check('what it shows is what its command answered now, given its settings and size', today.content?.text === 'brett\'s day' && A.state.got.size === 'small' && same(A.state.got.settings, { done: false, order: 'newest' }) && A.state.got.widget === 'notes.today');
check('…a press that names a command the desktop lacks is not offered, nor one of another owner', today.content!.rows!.length === 2 && today.content!.rows![0]!.command === 'notes.new' && !today.content!.rows![1]!.command && same(today.content!.buttons!.map((b) => b.label), ['New note']));
check('it is read again only when it is due', await (async () => { const n = A.state.reads; await A.view(); await A.view(); return A.state.reads === n && typeof (await A.one('notes.today'))!.dueMs === 'number'; })());

/* add */
let r = await A.run('amberx.widget.add', { widget: 'notes.count' });
check('add: a widget is put on the desktop by a command, and it is kept on axHub', r.ok && on(r.deskWidgets).includes('notes.count') && same(A.row()?.on, { 'notes.count': true }) && /Note count is on the desktop/.test(r.message));
check('…what it shows is its own data when it has no read', (await A.one('notes.count'))!.content!.number!.value === 3 && !(await A.one('notes.count'))!.again);
r = await A.say('add the welcome widget');
check('…by voice too: "add the welcome widget"', r.ok && r.command === 'amberx.widget.add' && on(r.deskWidgets).includes('welcome'), JSON.stringify(r.message));
check('a widget nobody has is said plainly', (await A.say('add the weather widget')).ok === false && /No widget called/.test((await A.say('add the weather widget')).message));

/* move */
r = await A.run('amberx.widget.move', { widget: 'notes.today', col: 3, row: 2, cols: 16, rows: 8 });
check('move: a drop is kept as the cell and the screen it was dropped on, for that shape of screen only', r.ok && same(A.row()?.places.wide['notes.today'], { col: 3, row: 2, cols: 16, rows: 8 }) && !A.row()?.places.narrow['notes.today']);
check('…the port lays it out there', (() => { const w = r.deskWidgets.widgets.find((x: any) => x.id === 'notes.today'); const b = layoutWidgets([{ id: w.id, sizes: w.sizes, size: w.size, place: w.places.wide }], COMPUTER)[0]!; return b.col === 3 && b.row === 2; })());
r = await A.say('move the today widget to the top left');
check('…by voice: "move the today widget to the top left" (a named spot, on every screen)', r.ok && r.command === 'amberx.widget.move.top-left' && same(A.row()?.places.wide['notes.today'], { anchor: 'top-left' }) && same(A.row()?.places.narrow['notes.today'], { anchor: 'top-left' }), JSON.stringify(r));
check('…the widget placed last is ranked last, so it keeps its cells', same(A.row()?.moved, ['notes.today']) && (await A.one('notes.today'))!.rank === 1 && (await A.one('notes.count'))!.rank === 0);
check('…a place that is no place is refused', (await A.run('amberx.widget.move', { widget: 'notes.today', to: 'the moon' })).code === 'invalid');

/* size */
r = await A.run('amberx.widget.size', { widget: 'notes.today', size: 'large' });
check('size: set to one of its sizes, kept, and its command is asked for that size', r.ok && A.row()?.sizes['notes.today'] === 'large' && (await A.one('notes.today'))!.size === 'large' && A.state.got.size === 'large');
check('…a size it does not have is refused, in plain words', (await A.run('amberx.widget.size', { widget: 'notes.count', size: 'large' })).code === 'invalid' && /Note count can be Small/.test((await A.run('amberx.widget.size', { widget: 'notes.count', size: 'large' })).message));
r = await A.say('make the today widget wide');
check('…by voice: "make the today widget wide"', r.ok && r.command === 'amberx.widget.size.wide' && A.row()?.sizes['notes.today'] === 'wide', JSON.stringify(r.message));
r = await A.say('make the today widget small');
check('…back at the size it starts at, nothing is kept about its size', r.ok && A.row()?.sizes['notes.today'] === undefined);

/* its own settings */
r = await A.run('amberx.widget.set', { widget: 'notes.today', key: 'done', value: true });
check('a widget\'s own setting is changed by a command and handed to its read', r.ok && A.row()?.values['notes.today'].done === true && A.state.got.settings.done === true);
r = await A.say('widget setting today order oldest first');
check('…by voice: "widget setting today order oldest first"', r.ok && A.row()?.values['notes.today'].order === 'oldest' && /Order is Oldest first/.test(r.message), JSON.stringify(r.message));
r = await A.run('amberx.widget.set', { widget: 'notes.today', key: 'done', value: false });
check('…back at its default it is not kept', r.ok && A.row()?.values['notes.today'].done === undefined);
check('…one with no settings says so', /has no settings of its own/.test((await A.run('amberx.widget.set', { widget: 'notes.count', key: 'x', value: true })).message));

/* its menu */
const menu = (await A.one('notes.today'))!.menu as DesktopMenuItem[];
check('a widget\'s menu has its sizes, where to put it, its own settings, Read it again and Remove', same(menu.filter((i) => !i.separator).map((i) => i.id), ['size', 'move', 'set-done', 'set-order', 'read', 'remove']) && menu.find((i) => i.id === 'size')!.items!.find((i) => i.on)!.id === 'size-small' && menu.find((i) => i.id === 'set-order')!.items!.find((i) => i.on)!.id === 'set-order-oldest');
const cmds = new Set(A.shell.commands().map((x) => x.id));
check('…every item is a command the desktop has', flat(menu).filter((i) => i.command).every((i) => cmds.has(i.command!)));
check('…one with one size and no read has no Size and no Read it again', same(((await A.one('notes.count'))!.menu as DesktopMenuItem[]).filter((i) => !i.separator).map((i) => i.id), ['move', 'remove']));

/* remove */
r = await A.run('amberx.widget.remove', { widget: 'notes.today' });
check('remove: it is off the desktop, kept in the list, with the way back', r.ok && !on(r.deskWidgets).includes('notes.today') && A.row()?.on['notes.today'] === false && r.undo.command === 'widget.add' && /off the desktop/.test(r.said) && r.deskWidgets.list.find((w: any) => w.id === 'notes.today').on === false);
check('…its place and settings are kept for when it comes back', same(A.row()?.places.wide['notes.today'], { anchor: 'top-left' }) && A.row()?.values['notes.today'].order === 'oldest');
r = await A.say('turn on the today widget');
check('…and it comes back by voice', r.ok && on(r.deskWidgets).includes('notes.today'));
r = await A.say('remove the welcome widget');
check('…"remove the welcome widget"', r.ok && r.command === 'amberx.widget.remove' && !on(r.deskWidgets).includes('welcome'));

/* the desktop's menu and settings */
const deskMenu = await A.pages.desktopMenu();
const widgetsItem = deskMenu.items.find((i) => i.id === 'widgets');
check('the desktop\'s menu has Widgets: a switch for each widget there is', !!widgetsItem && same(widgetsItem!.items!.filter((i) => i.toggle).map((i) => [i.label, i.on, i.command]), [['Welcome', false, 'amberx.widget.add'], ['Today', true, 'amberx.widget.remove'], ['Note count', true, 'amberx.widget.remove'], ['Boss only', true, 'amberx.widget.remove']]), JSON.stringify(widgetsItem));
check('…and the way back to how they started, asked first, only while something differs', widgetsItem!.items!.some((i) => i.id === 'widgets-reset' && i.confirm === WIDGETS_WORDS.resetConfirm) && !widgetsMenuItem({ list: v.list, changed: false })!.items!.some((i) => i.id === 'widgets-reset'));
check('…a desktop with no widgets has no such item; menu ids stay unique', widgetsMenuItem({ list: [], changed: false }) === null && !desktopMenu({ appearance: appearanceBox(null), tiles: [], windows: 0, widgets: { list: [], changed: false } }).items.some((i) => i.id === 'widgets') && new Set(flat(deskMenu.items).map((i) => i.id)).size === flat(deskMenu.items).length);
await A.run('amberx.desktop.settings');
const page = (await A.pages.desktop())!;
const section = page.sections.find((s) => s.id === 'desktop-widgets');
check('Desktop settings has a Widgets section with the same switches', !!section && section!.settings.length === 4 && section!.settings.every((s: any) => s.kind === 'switch' && s.level === 'simple' && cmds.has(s.flip.command)), JSON.stringify(section?.settings.map((s: any) => s.label)));
check('…what differs from how it started says so and can be reset', (() => { const s = section!.settings.find((x: any) => x.label === 'Note count') as any; return s.changed && s.default === 'Off' && s.reset.command === 'amberx.widget.remove'; })());
check('…its switches are made by the same function a port can call', widgetsSettings((await A.view()).list, { setting: desktopSettingAddress, button: desktopSettingsButton, base: (key) => ({ key, level: 'simple', shown: true, address: desktopSettingAddress(key), part: 'x' }) }).length === 4);
await A.run('amberx.desktop.settings.close');

/* a broken widget */
A.state.fail = 'the notes are locked';
v = (await A.run('amberx.widget.read', { widget: 'notes.today' })).deskWidgets;
check('a broken widget says so on itself, in plain words', (() => { const w = v.widgets.find((x) => x.id === 'notes.today')!; return w.content === null && w.problem === 'Today could not be read: the notes are locked' && w.again?.command === 'amberx.widget.read'; })(), JSON.stringify(v.widgets.find((x) => x.id === 'notes.today')));
check('…and never takes the others down', v.widgets.find((x) => x.id === 'notes.count')!.content!.number!.value === 3 && v.widgets.find((x) => x.id === 'notes.boss')!.content!.text === 'Only the owner sees this.');
A.state.fail = '';
r = await A.say('refresh the today widget');
check('…Read it again brings it back', r.ok && r.command === 'amberx.widget.read' && r.deskWidgets.widgets.find((x: any) => x.id === 'notes.today').content.text === 'brett\'s day');
const started = Date.now();
const hung = await (async () => {
  const { createDeskWidgets } = await import('./desktop-widgets');
  const shell = createAmberxShell({ store: storeOf('hang') });
  shell.install({ id: 'notes', label: 'Notes', kind: 'app', commands: [{ id: 'today', label: 'Today', run: () => new Promise(() => {}) }, { id: 'new', label: 'New', run: () => ({}) }] });
  const w = createDeskWidgets({ shell, store: storeOf('hang'), shipped: () => shippedWidgets('notes', NOTES), readMs: 60 });
  return w.view();
})();
check('one that never answers is given up on, said on itself, and the rest is drawn', Date.now() - started < 3000 && /took too long/.test(hung.widgets.find((x) => x.id === 'notes.today')!.problem ?? '') && hung.widgets.some((x) => x.id === 'notes.boss' && x.content), JSON.stringify(hung.widgets.map((x) => [x.id, x.problem])));

/* two people apart; a user never gets the owner's */
const B = deskOf('sam', 'user');
const vb = await B.view();
check('a user has their own desktop: the widgets as they start, none of the owner\'s changes', same(on(vb), ['notes.today']) && B.row() === undefined && vb.widgets[0]!.content!.text === 'sam\'s day');
check('…a widget that is for the owner is not a user\'s: not on the desktop, not in the list', !vb.list.some((w) => w.id === 'notes.boss') && (await B.run('amberx.widget.add', { widget: 'notes.boss' })).ok === false);
await B.run('amberx.widget.size', { widget: 'notes.today', size: 'large' });
await B.run('amberx.widget.move', { widget: 'notes.today', to: 'bottom-right' });
await B.run('amberx.widget.set', { widget: 'notes.today', key: 'done', value: true });
check('what one person does is theirs alone: the other\'s widgets, places and settings are as they were', B.row()?.sizes['notes.today'] === 'large' && same(B.row()?.places.wide['notes.today'], { anchor: 'bottom-right' }) && A.row()?.sizes['notes.today'] === undefined && same(A.row()?.places.wide['notes.today'], { anchor: 'top-left' }) && (await A.one('notes.today'))!.size === 'small' && A.row()?.values['notes.today'].done === undefined);
check('everything is kept in the person\'s own row on axHub and nowhere else', [...data.keys()].filter((k) => k.includes('desk-widgets')).sort().join() === [`brett|${SHELL_STORE_OWNER}|${DESK_WIDGETS_DOC}`, `sam|${SHELL_STORE_OWNER}|${DESK_WIDGETS_DOC}`].join());
check('every widget command is one a user may run on their own desktop', A.shell.commands().filter((x) => /^amberx\.widgets?\./.test(x.id)).length === 17 && A.shell.commands().filter((x) => /^amberx\.widgets?\./.test(x.id)).every((x) => userMayRunShell(x.id)), String(A.shell.commands().filter((x) => /^amberx\.widgets?\./.test(x.id)).length));
check('every widget command has words to say and an address', A.shell.commands().filter((x) => /^amberx\.widgets?\./.test(x.id)).every((x) => x.phrases.length > 0 && x.address.startsWith('view:amberx-desktop/function:widgets-')));
r = await B.say('widgets');
check('"widgets" says which are on and which are off', r.ok && r.command === 'amberx.widgets.list' && /On the desktop: Today\. Off: Welcome, Note count\./.test(r.message), r.message);

/* put back */
r = await B.say('put the widgets back');
check('put the widgets back: everything as it started, and the row is gone', r.ok && B.row() === undefined && r.deskWidgets.changed === false && r.deskWidgets.widgets[0].size === 'small');

/* a removed app takes its widgets with it */
A.owners.splice(0, A.owners.length);
const gone = await A.shell.uninstall('notes');
await new Promise((ok) => setTimeout(ok, 20));
v = await A.view();
check('an app that is removed takes its widgets with it: off the desktop and out of the list', gone.ok && same(on(v), []) && same(v.list.map((w) => w.id), ['welcome']));
check('…what was saved about them is cleared, the desktop\'s own kept', A.row() === undefined || (!JSON.stringify(A.row()).includes('notes.') ), JSON.stringify(A.row()));
check('…the desktop\'s menu and settings follow', !(await A.pages.desktopMenu()).items.find((i) => i.id === 'widgets')!.items!.some((i) => /Today|Note count/.test(i.label)));
check('…its commands answer not available, and nothing breaks', (await A.run('amberx.widget.add', { widget: 'notes.today' })).code === 'not_available' && (await A.view()).widgets.length === 0);
A.install();
check('installed again, its widgets are back as they start', same(on(await A.view()), ['notes.today', 'notes.boss']));

/* nothing there */
const empty = createAmberxShell({});
const emptyPages = createSettingsPages({ shell: empty, settings: createAppSettings({ shell: empty }), owners: () => [] });
check('a desktop with no widgets and no store draws none, has no Widgets item, and says so when asked', (await emptyPages.deskWidgets()).widgets.length === 0 && !(await emptyPages.desktopMenu()).items.some((i) => i.id === 'widgets') && ((await empty.run('amberx.widgets.list')) as any).message === WIDGETS_WORDS.none);
check('…with no store, a change says it cannot be saved instead of pretending', await (async () => {
  const shell = createAmberxShell({});
  const pages = createSettingsPages({ shell, settings: createAppSettings({ shell }), owners: () => [], widgets: { own: () => OWN } });
  const x = (await shell.run('amberx.widget.add', { widget: 'welcome' })) as any;
  return x.ok === false && x.code === 'not_available' && (await pages.deskWidgets()).list.length === 1;
})());
check('the sizes are whole cells, and every size has a name', WIDGET_SIZE_IDS.every((s) => Number.isInteger(WIDGET_SIZES[s].w) && Number.isInteger(WIDGET_SIZES[s].h) && WIDGET_SIZES[s].label) && normalizeWidget({ id: 'a', name: 'A', sizes: ['small'] })!.starts === 'off');

/* ------------------------------------------------------------------ a card: what only a read answers */
{
  const card = widgetContent({ snug: true, text: 'One thing at a time.', icon: 'star', pages: { at: 2, of: 5, next: { command: 'cards.next' }, previous: { command: 'cards.previous', args: { by: 1 } } }, close: { command: 'cards.close', label: 'Close the cards' },
    menu: [{ label: 'Don\'t show these', hint: 'They stay in the menu', command: 'cards.off', args: { on: false } }, { label: 'No command' }, { label: 'B', command: 'cards.b' }, { label: 'C', command: 'cards.c' }, { label: 'D', command: 'cards.d' }, { label: 'E', command: 'cards.e' }] })!;
  check('a card: the glyph beside its words, which page of how many with the next and the one before, its X, lines for its menu, snug', card.icon === 'star' && same(card.pages, { at: 2, of: 5, next: { command: 'cards.next', args: {} }, previous: { command: 'cards.previous', args: { by: 1 } } })
    && same(card.close, { command: 'cards.close', args: {}, label: 'Close the cards' }) && card.menu!.length === 4 && same(card.menu![0], { id: 'item-1', label: 'Don\'t show these', hint: 'They stay in the menu', command: 'cards.off', args: { on: false } }) && card.snug === true, JSON.stringify(card));
  check('…made safe: a page past the end is the last, pages with no command are none, an X is called Close unless it says, an icon needs words', widgetContent({ text: 'A', pages: { at: 9, of: 3, next: { command: 'a.b' } } })!.pages!.at === 3 && !widgetContent({ text: 'A', pages: { at: 1, of: 3 } })!.pages
    && widgetContent({ text: 'A', close: { command: 'a.b' } })!.close!.label === 'Close' && !widgetContent({ text: 'A', close: 'x' })!.close && widgetContent({ number: 3, icon: 'star' })!.icon === undefined && widgetContent({ text: 'A', icon: 'rocket' })!.icon === undefined && widgetContent({ snug: true }) === null);
  check('…every command a card would run is named, so the check finds one that does not exist', same(contentCommands(card).sort(), ['cards.b', 'cards.c', 'cards.close', 'cards.d', 'cards.next', 'cards.off', 'cards.previous']));
  check('away: a read says it has nothing to show now', widgetAway({ away: true }) && !widgetAway({ away: 'yes' }) && !widgetAway(null) && !widgetAway({ text: 'A' }));
  check('MUST FAIL: a card is what a read answers, never what an asset or a manifest says it shows', widgetDataErrors({ sizes: ['small'], shows: { text: 'A', pages: { at: 1, of: 2, next: { command: 'a.b' } } } }).some((e) => /shows\.pages is not something a widget shows/.test(e)) && widgetDataErrors({ sizes: ['small'], shows: { text: 'A', close: { command: 'a.b' } } }).some((e) => /shows\.close/.test(e)));
  check('a snug one never takes the whole width of a narrow screen while it has a narrower size; any other widget may', same(fitSize(['tall', 'wide'], 'wide', { cols: 4, rows: 8 }, true), { size: 'tall', w: 2, h: 4 }) && fitSize(['tall', 'wide'], 'wide', { cols: 4, rows: 8 }).size === 'wide' && fitSize(['wide'], 'wide', { cols: 4, rows: 8 }, true).size === 'wide'
    && fitSize(['tall', 'wide'], 'wide', { cols: 12, rows: 8 }, true).size === 'wide' && layoutWidgets([{ id: 'a', sizes: ['tall', 'wide'], size: 'wide', snug: true }], { cols: 4, rows: 8 })[0]!.w === 2 && layoutWidgets([{ id: 'a', sizes: ['tall', 'wide'], size: 'wide' }], { cols: 4, rows: 8 })[0]!.w === 4);

  // live: a card of the desktop's own, beside a widget that is listed
  const { createDeskWidgets } = await import('./desktop-widgets');
  const shell = createAmberxShell({ store: storeOf('cards') });
  const state = { up: false, at: 1, reads: 0 };
  shell.install({ id: 'cards', label: 'Cards', kind: 'app', commands: [] });
  const CARD = normalizeWidget({ id: 'card', name: 'Card', icon: 'star', sizes: ['tall', 'wide'], read: { command: 'amberx.card.read' }, starts: 'on' })!;
  const w = createDeskWidgets({ shell, store: storeOf('cards'), own: () => OWN, cards: () => [CARD] });
  shell.extend([
    { id: 'card.read', label: 'Read the card', effect: 'read', run: async () => { state.reads++; return { widget: state.up ? { snug: true, text: `Page ${state.at}`, icon: 'bell', pages: { at: state.at, of: 3, next: { command: 'amberx.card.next' }, previous: { command: 'amberx.ghost' } }, close: { command: 'amberx.card.close' }, menu: [{ label: 'Don\'t show these', command: 'amberx.card.close' }, { label: 'Ghost', command: 'amberx.ghost' }] } : { away: true } }; } },
    { id: 'card.next', label: 'Next', run: async () => { state.at++; w.stale('card'); return {}; } },
    { id: 'card.close', label: 'Close', run: async () => { state.up = false; w.stale('card'); return {}; } },
  ]);
  let v = await w.view();
  check('a card that is away is not drawn, and is in no Widgets list: it has no switch', !v.widgets.some((x) => x.id === 'card') && !v.list.some((x) => x.id === 'card') && v.list.length === OWN.length && v.changed === false);
  state.up = true; w.stale('card');
  v = await w.view();
  const c = v.widgets.find((x) => x.id === 'card')!;
  check('…it says it is there, and is drawn with the others, as the desktop\'s own', !!c && c.owner === 'desktop' && c.content?.text === 'Page 1' && c.content.icon === 'bell' && c.content.snug === true && !v.list.some((x) => x.id === 'card'));
  check('…only the presses that work: a page turn or a menu line that names a command the desktop lacks is left out', !!c.content!.pages?.next && !c.content!.pages?.previous && same(c.content!.menu!.map((m) => m.label), ['Don\'t show these']) && c.content!.close?.command === 'amberx.card.close');
  check('…its menu has what it shows\' own lines, and no Remove or Read it again', same(c.menu.filter((m) => !m.separator).map((m) => m.label), ['Size', 'Move to', 'Don\'t show these']) && c.menu.find((m) => m.label === 'Don\'t show these')!.command === 'amberx.card.close');
  let r = (await shell.run('amberx.widget.remove', { widget: 'card' })) as any;
  check('MUST FAIL: a card is not removed or switched on like a widget', !r.ok && r.code === 'invalid' && /its X puts it away/.test(r.message) && ((await shell.run('amberx.widget.add', { widget: 'card' })) as any).ok === false && (await w.view()).widgets.some((x) => x.id === 'card'));
  const reads = state.reads;
  await shell.run('amberx.card.next');
  check('whoever changes what a widget shows says so, and it is read again with the next draw (not held for the two seconds between reads)', (await w.view()).widgets.find((x) => x.id === 'card')!.content!.text === 'Page 2' && state.reads === reads + 1 && (await w.view()).widgets.find((x) => x.id === 'card')!.content!.text === 'Page 2' && state.reads === reads + 1);
  r = (await shell.run('amberx.widget.move', { widget: 'card', to: 'bottom-left' })) as any;
  check('a card is moved and sized like any widget, kept in the person\'s own row', r.ok && same((data.get(`cards|${SHELL_STORE_OWNER}|${DESK_WIDGETS_DOC}`) as any).places.narrow.card, { anchor: 'bottom-left' }) && ((await shell.run('amberx.widget.size', { widget: 'card', size: 'wide' })) as any).ok && (await w.view()).widgets.find((x) => x.id === 'card')!.size === 'wide' && (data.get(`cards|${SHELL_STORE_OWNER}|${DESK_WIDGETS_DOC}`) as any).on.card === undefined);
  await shell.run('amberx.card.close');
  v = await w.view();
  check('its X ran: it is away again, the others are drawn as ever, and its place is kept for when it comes back', !v.widgets.some((x) => x.id === 'card') && same((data.get(`cards|${SHELL_STORE_OWNER}|${DESK_WIDGETS_DOC}`) as any).places.narrow.card, { anchor: 'bottom-left' }));
  w.dispose();
}
void DESK_WIDGETS_COMMANDS;

console.log(`desktop-widgets: ${passed} passed, ${failed} failed`);
if (failed) (globalThis as any).process.exitCode = 1;
(globalThis as any).process.exit(failed ? 1 : 0);
}
void main();
