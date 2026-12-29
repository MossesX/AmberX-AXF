/**
 * The preset skins (twenty-five: the library's two groups) and the skin preview that tries them on (amberx-skin-preview@1).
 *
 *   npx -y tsx framework/core/amberx-skins.test.ts
 *
 * Fails when:
 *   - the presets are not the skins library's (twenty-five), one does not ship whole (a light and a dark colour theme, a style theme), two
 *     of them are the same look, or one leaves a colour token of the look unfilled on either side
 *   - a preset names a control asset (button, container, dialog, popup, tab group, context menu, toolbar, type scale)
 *     the framework does not ship
 *   - the preview does not show every kind of element on one screen: text, buttons, fields, tables, collapsible rows,
 *     menus, tabs, dialogs, toolbars, cards
 *   - something on the preview is not a registered command with an address and words to say, or cannot be done by voice
 *   - the page does not wear the skin tried on (and only while the preview is open), or its light / dark side
 *   - looking saves anything; a pick is saved anywhere but axHub's appearance document in Postgres (the shell's own
 *     part of the store), or loses another key of that document
 *   - a restarted shell does not wear the pick, or starts with the preview open
 *   - what is picked is not what was on screen: the side the skin was shown in (Light or Dark) is lost when the
 *     preview is closed, or the preview opens on the side the last one was left on instead of the one in force
 *   - Use is not offered where it stays on screen (`screen.pick`, beside Back to desktop)
 *   - a pick is not logged as its own row in the shell's own part of Postgres, or does not come to a valid skin asset
 *     a landing can write; a host whose image ships a landed pick does not wear it, wears it again over a later
 *     pick made there, or takes on its own pick a second time
 *
 * Postgres here is a stand-in that knows the statements of `AMBERX_SQL` this needs and refuses any other.
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import { AMBERX_DB_SCHEMA, AMBERX_SQL, DB_FRAME, createAmberxDb, type AmberxSql } from './amberx-db';
import { standInWalls } from './amberx-db-standin';
import { LOOK_ASSET_TYPES, LOOK_DOC, STARTER_SKIN, lookCss, previewLook, shellLook, skinShips, type LookAsset, type LookAssets } from './amberx-look';
import { PRESET_SKINS, createAppSettings } from './amberx-settings';
import { SHELL_STORE_OWNER, createAmberxShell } from './amberx-shell';
import { validateAsset } from './validate';
import {
  SKIN_LANDED_DOC, SKIN_PICKS_TABLE, SKIN_PICK_FRAME, landedSkinPick, skinLandId, skinPickAsset, skinPickOf,
  SKIN_COMMANDS, SKIN_PICKED_EVENT, SKIN_PREVIEW_ADDRESS, SKIN_PREVIEW_FRAME, SKIN_PREVIEW_SCHEMES, SKIN_SAMPLES, SKIN_SAMPLE_KINDS, SKIN_TOGGLE_ADDRESS,
  createSkinPreview, type SkinAction, type SkinPreviewScreen, type SkinPreviewView,
} from './amberx-skins';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = (name: string): Promise<any> => import(/* @vite-ignore */ `node:${name}`);

// one async function: a .ts file with no module package around it may not await at the top
async function main() {
const fsNs = await node('fs');
const fs = fsNs.default ?? fsNs;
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

/* ------------------------------------------------------------------ the assets a look is made of (read only) */

const byRef = new Map<string, LookAsset>();
for (const type of LOOK_ASSET_TYPES) {
  const dir = path.join(here, '../assets', type);
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!name.endsWith('.json')) continue;
    const a = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as LookAsset;
    byRef.set(`${type}/${a.id}`, a);
  }
}
const assets: LookAssets = (type, id) => byRef.get(`${type}/${id}`) ?? null;

/* ------------------------------------------------------------------ Postgres (a stand-in that knows only these statements) */

function postgres() {
  const docs = new Map<string, unknown>();
  const rows = new Map<string, unknown>();
  const settings = new Map<string, unknown>();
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
        case 'docGet': return { rows: docs.has(k(owner, a)) ? [{ data: docs.get(k(owner, a)) }] : [] };
        case 'docPut': docs.set(k(owner, a), JSON.parse(b)); return { rows: [] };
        case 'docDelete': docs.delete(k(owner, a)); return { rows: [] };
        case 'docNames': return { rows: of(docs, owner).map((x) => ({ name: x.split('\u0000')[1] })) };
        case 'rowGet': return { rows: rows.has(k(owner, a, b)) ? [{ data: rows.get(k(owner, a, b)) }] : [] };
        case 'rowPut': rows.set(k(owner, a, b), JSON.parse(params[3] as string)); return { rows: [] };
        case 'rowDelete': rows.delete(k(owner, a, b)); return { rows: [] };
        case 'rowsOf': return { rows: of(rows, owner).map((x) => ({ tbl: x.split('\u0000')[1], id: x.split('\u0000')[2] })) };
        default: throw new Error(`the skin preview has no business sending ${name}`);
      }
    },
  };
  const sql: AmberxSql = standInWalls(inner);
  return {
    sql,
    /** every saved document: "owner/path" */
    docs: () => [...docs.keys()].sort().map((x) => x.split('\u0000').join('/')),
    doc: (owner: string, rel: string) => docs.get(k(owner, rel)) as any,
    /** every saved row: [owner, table, id], in id order */
    rows: () => [...rows.keys()].sort().map((x) => x.split('\u0000')),
    put: (owner: string, rel: string, data: unknown) => { docs.set(k(owner, rel), data); },
  };
}

/* ------------------------------------------------------------------ the presets (the skins library's) */

check('there are twenty-five preset skins (ten professional, ten new professional and fun ones in two groups), and the starter is not one of them', PRESET_SKINS.length === 25 && new Set(PRESET_SKINS).size === 25 && !PRESET_SKINS.includes(STARTER_SKIN));
check('every preset ships whole: the skin, a light and a dark colour theme, its style theme', PRESET_SKINS.every((id) => skinShips(assets, id)), PRESET_SKINS.filter((id) => !skinShips(assets, id)).join());
const looks = PRESET_SKINS.filter((id) => skinShips(assets, id)).map((id) => shellLook(assets, null, id));
check('each is compiled as itself, by the framework\'s engines', looks.every((l, i) => l.skin.id === PRESET_SKINS[i] && l.source === 'app' && l.mode === 'system'));
check('no two presets share a light theme, a dark theme or a style theme: every one its own look',
  new Set(looks.map((l) => l.themes.light)).size === PRESET_SKINS.length && new Set(looks.map((l) => l.themes.dark)).size === PRESET_SKINS.length && new Set(looks.map((l) => l.styleTheme)).size === PRESET_SKINS.length,
  looks.map((l) => `${l.skin.id}=${l.themes.light}/${l.themes.dark}/${l.styleTheme}`).join(' '));
check('the light side is a light theme and the dark side a dark one', looks.every((l) => assets('color-theme', l.themes.light)!.data.scheme === 'light' && assets('color-theme', l.themes.dark)!.data.scheme === 'dark'));
// every colour token the starter fills, every preset fills on both sides; every shared variable too
const starter = shellLook(assets, null);
const missing = (l: typeof starter) => [
  ...Object.keys(starter.vars.light).filter((v) => !l.vars.light[v]).map((v) => `light ${v}`),
  ...Object.keys(starter.vars.dark).filter((v) => !l.vars.dark[v]).map((v) => `dark ${v}`),
  ...Object.keys(starter.vars.base).filter((v) => !l.vars.base[v]).map((v) => `base ${v}`),
];
check('every preset fills every token of the look, in light and in dark', looks.every((l) => missing(l).length === 0), looks.map((l) => `${l.skin.id}: ${missing(l).join(', ')}`).filter((x) => !x.endsWith(': ')).join(' | '));
check('light and dark fill the same tokens in every preset', looks.every((l) => same(Object.keys(l.vars.light).sort(), Object.keys(l.vars.dark).sort())));
const SLOTS = ['button', 'container', 'dialog', 'popup', 'tab-group', 'context-menu', 'toolbar', 'typography', 'density', 'sizing'];
const unshipped = PRESET_SKINS.flatMap((id) => { const a = (assets('skin', id)?.data.assets ?? {}) as Record<string, string>; return SLOTS.filter((t) => !a[t] || !assets(t, a[t]!)).map((t) => `${id}: ${t}`); });
check('every preset names a control asset of every kind, and each one ships', unshipped.length === 0, unshipped.join(', '));
check('every preset draws its buttons, cards, dialogs, tabs and menus its own way (the root attributes the stylesheet keys off)',
  looks.every((l) => ['data-fx-btn', 'data-fx-card', 'data-fx-dialog', 'data-fx-tabs', 'data-fx-ctx', 'data-fx-toast'].every((a) => typeof l.attrs[a] === 'string' && l.attrs[a])), looks.map((l) => Object.keys(l.attrs).length).join());
check('every preset has a name, a caption and an icon pack with glyphs', PRESET_SKINS.every((id) => { const a = assets('skin', id)!; return !!a.name && typeof (a.data.preview as any)?.caption === 'string' && (a.data.preview as any).caption.length > 10; }) && looks.every((l) => Object.keys(l.icons.glyphs).length > 0));
check('the presets an app offers in its Appearance settings are these, in this order', same(createAppSettings({ shell: createAmberxShell(), assets }).presets().map((p) => p.id), [...PRESET_SKINS]));

/* ------------------------------------------------------------------ a shell with the preview */

const pg = postgres();
const db = createAmberxDb({ sql: pg.sql });
const shell = createAmberxShell({ db });
const preview = createSkinPreview({ shell, assets, now: () => '2026-12-23T12:00:00.000Z' });
check('an app installs', shell.install({ id: 'notes', label: 'Notes', kind: 'app' }).ok);
const heard: any[] = [];
shell.on(`amberx.${SKIN_PICKED_EVENT}`, (d) => heard.push(d));
const { parseAddress } = shell.engines.get('console-control');
const parses = (address: string) => { try { parseAddress(address); return true; } catch { return false; } };
const commands = () => new Map(shell.commands().map((c) => [c.id, c]));
const run = async (id: string, args: Record<string, unknown> = {}) => (await shell.run(`amberx.${id}`, args)) as any;
const say = async (text: string) => (await shell.voice(text)) as any;
const viewNow = async () => (await preview.view()) as SkinPreviewView;
const screenNow = async () => (await viewNow()).screen as SkinPreviewScreen;

check('the preview lists every preset', same(preview.skins().map((s) => s.id), [...PRESET_SKINS]));
check('the Skin list puts each preset under its group, Professional or Fun (the library\'s groups)', preview.skins().every((s) => s.group === (['funnies', 'crayon', 'webring', 'eightbit', 'diner', 'rosewood', 'daybreak', 'coral', 'neon'].includes(s.id) ? 'Fun' : 'Professional')) && preview.skins().filter((s) => s.group === 'Fun').length === 9);
const closed = await viewNow();
check('it starts closed: nothing is tried on, and the shell wears its starter', closed.$axf === SKIN_PREVIEW_FRAME && closed.open === false && closed.screen === null && preview.trying() === null && closed.inForce.id === STARTER_SKIN && closed.inForce.source === 'starter' && closed.inForce.picked === false);
check('the dock has a Skins button: a registered command with an address', closed.toggle.command === `amberx.${SKIN_COMMANDS.open}` && closed.toggle.address === SKIN_TOGGLE_ADDRESS && parses(SKIN_TOGGLE_ADDRESS) && commands().has(closed.toggle.command) && closed.toggle.on === false);
check('every command of the preview is registered with an address and words to say', Object.values(SKIN_COMMANDS).every((id) => { const c = commands().get(`amberx.${id}`); return !!c && c.phrases.length > 0 && parses(c.address); }));
check('what only the preview shows is refused while it is closed', (await run(SKIN_COMMANDS.tab, { tab: 'activity' })).code === 'invalid' && (await run(SKIN_COMMANDS.scheme, { scheme: 'dark' })).code === 'invalid' && (await run(SKIN_COMMANDS.press)).code === 'invalid');

/* ------------------------------------------------------------------ open it: every element on one screen */

check('an app is open before the preview is', (await shell.run('amberx.open', { app: 'notes' })).ok && (await shell.workspace()).focused === 'notes');
const opened = await run(closed.toggle.command.replace('amberx.', ''), closed.toggle.args);
const s0 = await screenNow();
check('the Skins button opens the preview on the first preset', opened.ok === true && opened.open === true && s0.skin.id === PRESET_SKINS[0] && s0.skin.n === 1 && s0.skin.of === PRESET_SKINS.length && same(preview.trying(), { skin: PRESET_SKINS[0], mode: 'system' }));
check('it is drawn on the desktop: every window is put away first', (await shell.workspace()).focused === null && (await shell.workspace()).windows.every((w) => w.minimized));
check('the button now closes it', (await viewNow()).toggle.command === `amberx.${SKIN_COMMANDS.close}` && (await viewNow()).toggle.on === true);
const WANTED = ['buttons', 'fields', 'tables', 'rows', 'menus', 'tabs', 'dialogs', 'toolbars', 'cards'];
check('one screen holds every kind of element: buttons, fields, tables, collapsible rows, menus, tabs, dialogs, toolbars, cards', WANTED.every((k) => (SKIN_SAMPLE_KINDS as readonly string[]).includes(k)) && same(Object.keys(s0.samples), [...SKIN_SAMPLE_KINDS]) && SKIN_SAMPLE_KINDS.every((k) => SKIN_SAMPLES[k].label.length > 0));
check('the specimens show every state: button tones, a disabled button, an error, a disabled field, a selected row, a checked item, a disabled tab',
  ['primary', 'neutral', 'ghost', 'quiet', 'success', 'danger'].every((t) => SKIN_SAMPLES.buttons.items.some((b) => b.tone === t)) && SKIN_SAMPLES.buttons.items.some((b) => 'disabled' in b && b.disabled)
  && SKIN_SAMPLES.fields.items.some((f) => 'error' in f) && SKIN_SAMPLES.fields.items.some((f) => 'disabled' in f && f.disabled) && ['text', 'select', 'area', 'check', 'switch', 'choice'].every((k) => SKIN_SAMPLES.fields.items.some((f) => f.kind === k))
  && SKIN_SAMPLES.tables.rows.length >= 4 && SKIN_SAMPLES.tables.rows.some((r) => 'selected' in r && r.selected) && SKIN_SAMPLES.menus.items.some((m) => m.items.some((i) => 'checked' in i && i.checked)) && SKIN_SAMPLES.tabs.items.some((t) => 'disabled' in t && t.disabled));
check('it lists every preset, the one tried on marked', same(s0.skins.map((k) => k.id), [...PRESET_SKINS]) && s0.skins.filter((k) => k.on).map((k) => k.id).join() === PRESET_SKINS[0] && s0.skins.every((k) => k.caption.length > 0));
check('it says which themes the skin is made of', s0.skin.themes.light.length > 0 && s0.skin.themes.dark.length > 0 && s0.skin.styleTheme.length > 0 && s0.skin.description.length > 20);
const pressesOf = (s: SkinPreviewScreen): SkinAction[] => [...s.skins, ...s.schemes, s.bar.previous, s.bar.next, s.bar.close, ...(s.bar.use ? [s.bar.use] : []), ...(s.bar.reset ? [s.bar.reset] : []), ...s.tabs, ...s.rows, ...s.menus, s.dialog, s.press];
check('everything pressed on the preview is one of the shell\'s commands, with words to say and an address on the preview', pressesOf(s0).length >= 25 && pressesOf(s0).every((a) => (commands().get(a.command)?.phrases.length ?? 0) > 0 && a.address.startsWith(`${SKIN_PREVIEW_ADDRESS}/`) && parses(a.address)) && parses(s0.bar.address) && s0.address === SKIN_PREVIEW_ADDRESS,
  pressesOf(s0).filter((a) => !commands().has(a.command) || !parses(a.address)).map((a) => `${a.command} ${a.address}`).join(' '));
check('every address on the preview is its own', new Set(pressesOf(s0).map((a) => a.address)).size === pressesOf(s0).length);

/* ------------------------------------------------------------------ the page wears the skin tried on */

const tried = previewLook(assets, PRESET_SKINS[0]!, 'system')!;
const harborLight = assets('color-theme', tried.themes.light)!.data.tokens as Record<string, string>;
const harborDark = assets('color-theme', tried.themes.dark)!.data.tokens as Record<string, string>;
check('the skin tried on is the skin as it ships, on the root, following the device', tried.source === 'preview' && tried.skin.id === PRESET_SKINS[0] && lookCss(tried).includes(`--fx-bg: ${harborLight.bg};`) && lookCss(tried).includes('@media (prefers-color-scheme: dark)') && lookCss(tried).includes(`--fx-bg: ${harborDark.bg};`) && !lookCss(tried).includes('data-axf-window'));
check('a skin the host does not ship cannot be tried on', previewLook(assets, 'not-shipped') === null);

const next = await run(s0.bar.next.command.replace('amberx.', ''), s0.bar.next.args);
check('Next tries the next preset on', next.ok && (await screenNow()).skin.id === PRESET_SKINS[1] && preview.trying()!.skin === PRESET_SKINS[1]);
for (let i = 0; i < PRESET_SKINS.length - 1; i++) await run(SKIN_COMMANDS.next);
check('after the last comes the first again', (await screenNow()).skin.id === PRESET_SKINS[0]);
check('Previous goes back, past the first to the last', (await run(SKIN_COMMANDS.previous)).ok && (await screenNow()).skin.id === PRESET_SKINS[PRESET_SKINS.length - 1]);
const card = (await screenNow()).skins.find((k) => k.id === 'sage')!;
check('a tap on a skin\'s card tries that one on', (await run(card.command.replace('amberx.', ''), card.args)).ok && (await screenNow()).skin.id === 'sage' && (await screenNow()).skins.find((k) => k.on)!.id === 'sage');
check('a skin that is not a preset is not here', (await run(SKIN_COMMANDS.show, { skin: 'clinic' })).code === 'not_available' && (await screenNow()).skin.id === 'sage');

const darkOpt = (await screenNow()).schemes.find((m) => m.id === 'dark')!;
check('the sides are Device, Light and Dark', same((await screenNow()).schemes.map((m) => m.label), SKIN_PREVIEW_SCHEMES.map((m) => m.label)) && (await screenNow()).schemes.find((m) => m.on)!.id === 'system');
check('Dark shows the dark side of the skin whatever the device is in', (await run(darkOpt.command.replace('amberx.', ''), darkOpt.args)).ok && same(preview.trying(), { skin: 'sage', mode: 'dark' }) && (await screenNow()).scheme === 'dark');
const sageDark = previewLook(assets, 'sage', 'dark')!;
check('pinned to a side the stylesheet holds that side only', sageDark.mode === 'dark' && lookCss(sageDark).includes(`--fx-bg: ${(assets('color-theme', sageDark.themes.dark)!.data.tokens as any).bg};`) && !lookCss(sageDark).includes('@media') && lookCss(sageDark).includes('color-scheme: dark;'));
check('a side that is not one is refused', (await run(SKIN_COMMANDS.scheme, { scheme: 'sepia' })).code === 'invalid' && (await screenNow()).scheme === 'dark');

/* ------------------------------------------------------------------ the specimens open and close by command */

let s = await screenNow();
check('the first tab is picked, the first row open, no menu and no dialog open', s.tab === SKIN_SAMPLES.tabs.items[0].id && same(s.rows.map((r) => r.on), [true, false, false]) && s.menus.every((m) => !m.on) && s.dialog.on === false);
const tabB = s.tabs.find((t) => t.id === 'activity')!;
check('a tap on a tab picks it', (await run(tabB.command.replace('amberx.', ''), tabB.args)).ok && (await screenNow()).tab === 'activity' && (await screenNow()).tabs.find((t) => t.on)!.id === 'activity');
check('the disabled tab cannot be picked', (await run(SKIN_COMMANDS.tab, { tab: 'archive' })).code === 'invalid' && (await screenNow()).tab === 'activity');
const rowB = s.rows.find((r) => r.id === 'network')!;
check('a row expands, and collapses again', (await run(rowB.command.replace('amberx.', ''), rowB.args)).ok && (await screenNow()).rows.find((r) => r.id === 'network')!.on === true
  && (await run(SKIN_COMMANDS.row, (await screenNow()).rows.find((r) => r.id === 'network')!.args)).ok && (await screenNow()).rows.find((r) => r.id === 'network')!.on === false);
const menuB = s.menus.find((m) => m.id === 'view')!;
check('a menu opens, one at a time, and closes on a second press', (await run(menuB.command.replace('amberx.', ''), menuB.args)).ok && same((await screenNow()).menus.filter((m) => m.on).map((m) => m.id), ['view'])
  && (await run(SKIN_COMMANDS.menu, { menu: 'file' })).ok && same((await screenNow()).menus.filter((m) => m.on).map((m) => m.id), ['file'])
  && (await run(SKIN_COMMANDS.menu, (await screenNow()).menus.find((m) => m.id === 'file')!.args)).ok && (await screenNow()).menus.every((m) => !m.on));
check('the sample dialog opens over the screen and closes', (await run(s.dialog.command.replace('amberx.', ''), s.dialog.args)).ok && (await screenNow()).dialog.on === true && (await run(SKIN_COMMANDS.dialog, (await screenNow()).dialog.args)).ok && (await screenNow()).dialog.on === false);
const pressed = await run(s.press.command.replace('amberx.', ''), { what: 'Save' });
check('a specimen\'s press says what was pressed and changes nothing', pressed.ok && /save/i.test(pressed.said) && same(await screenNow(), { ...(await screenNow()) }) && pg.docs().length === 0);

/* ------------------------------------------------------------------ by voice */

const VOICE: Array<[string, string]> = [
  ['skins', SKIN_COMMANDS.open], ['preview the terminal skin', SKIN_COMMANDS.show], ['next skin', SKIN_COMMANDS.next], ['previous skin', SKIN_COMMANDS.previous],
  ['preview in light', SKIN_COMMANDS.scheme], ['show it in dark', SKIN_COMMANDS.scheme], ['list the skins', SKIN_COMMANDS.list], ['open the sample dialog', SKIN_COMMANDS.dialog],
  ['close the sample dialog', SKIN_COMMANDS.dialog], ['sample tab settings', SKIN_COMMANDS.tab], ['sample row danger zone', SKIN_COMMANDS.row], ['open the view sample menu', SKIN_COMMANDS.menu],
  ['close the sample menu', SKIN_COMMANDS.menu], ['press the sample button', SKIN_COMMANDS.press], ['use this skin', SKIN_COMMANDS.use], ['use the coral skin', SKIN_COMMANDS.use],
  ['back to the default skin', SKIN_COMMANDS.reset], ['close the skin preview', SKIN_COMMANDS.close], ['wear the dark side', SKIN_COMMANDS.side],
];
check('every command of the preview is reached by what is said', VOICE.every(([text, id]) => shell.match(text)?.command === `amberx.${id}`), VOICE.filter(([text, id]) => shell.match(text)?.command !== `amberx.${id}`).map(([text]) => `"${text}" -> ${shell.match(text)?.command}`).join(', '));
check('every command of the preview has something said for it here', Object.values(SKIN_COMMANDS).every((id) => VOICE.some(([, c]) => c === id)));
const v1 = await say('preview the terminal skin');
check('by voice: "preview the terminal skin" tries Terminal on', v1.ok && v1.command === `amberx.${SKIN_COMMANDS.show}` && (await screenNow()).skin.id === 'terminal' && /terminal/i.test(v1.said));
const v2 = await say('preview in light');
check('by voice: "preview in light" shows its light side', v2.ok && same(preview.trying(), { skin: 'terminal', mode: 'light' }));
const v3 = await say('sample tab settings');
check('by voice: "sample tab settings" picks the tab', v3.ok && (await screenNow()).tab === 'settings');
const v4 = await say('open the sample dialog');
check('by voice: "open the sample dialog" opens it, "close the sample dialog" closes it', v4.ok && (await screenNow()).dialog.on === true && (await say('close the sample dialog')).ok && (await screenNow()).dialog.on === false);
const v5 = await say('list the skins');
check('by voice: "list the skins" names every one', v5.ok && v5.skins.length === PRESET_SKINS.length && PRESET_SKINS.every((id) => v5.said.includes(assets('skin', id)!.name!)));

/* ------------------------------------------------------------------ nothing is saved by looking; a pick is saved on axHub */

check('nothing was saved by looking', pg.docs().length === 0 && heard.length === 0);
check('the skin in force is still the starter while another is tried on', (await viewNow()).inForce.id === STARTER_SKIN && shellLook(assets, pg.doc(SHELL_STORE_OWNER, LOOK_DOC) ?? null).skin.id === STARTER_SKIN);
// axHub's document may already hold other things: a pick keeps them
pg.put(SHELL_STORE_OWNER, LOOK_DOC, { $axf: 'appearance@1', defaultSkin: { id: 'clinic' }, spacing: 'compact' });
check('a skin axHub names is the one in force, and it is not a pick made here', (await viewNow()).inForce.id === 'clinic' && (await viewNow()).inForce.source === 'axhub' && (await viewNow()).inForce.picked === false && (await screenNow()).bar.reset === null);
s = await screenNow();
check('the bar offers to use the skin tried on', s.bar.use?.command === `amberx.${SKIN_COMMANDS.use}` && s.bar.use.args.skin === 'terminal' && /terminal/i.test(s.bar.use.label));
const used = await run(SKIN_COMMANDS.use, s.bar.use!.args);
const doc = pg.doc(SHELL_STORE_OWNER, LOOK_DOC);
check('Use this skin saves the pick in axHub\'s appearance document, in the shell\'s own part of the store, and nowhere else', used.ok && same(pg.docs(), [`${SHELL_STORE_OWNER}/${LOOK_DOC}`]) && doc.$axf === 'appearance@1' && doc.skin.id === 'terminal');
check('the rest of the document is kept', doc.defaultSkin.id === 'clinic' && doc.spacing === 'compact' && doc.updatedAt === '2026-12-23T12:00:00.000Z');
check('everyone is told, with the side it was picked on', same(heard, [{ skin: 'terminal', side: 'light' }]));
// what is picked is what was on screen: Terminal was shown on its light side
const terminalLook = shellLook(assets, null, 'terminal');
check('the side the skin was shown in is picked with it: that side\'s colour theme, inside the skin', doc.skin.colorTheme === terminalLook.themes.light && shellLook(assets, doc).mode === 'light' && shellLook(assets, doc).themes.light === terminalLook.themes.light);
check('so the page looks the same once the preview is closed: the stylesheet in force holds that side only', !lookCss(shellLook(assets, doc)).includes('@media') && lookCss(shellLook(assets, doc)).includes(`--fx-bg: ${(assets('color-theme', terminalLook.themes.light)!.data.tokens as any).bg};`) && (await viewNow()).inForce.mode === 'light');
check('the pick is logged as its own row, in the shell\'s own part of Postgres and nowhere else', same(pg.rows().map((r) => [r[0], r[1]]), [[SHELL_STORE_OWNER, SKIN_PICKS_TABLE]]) && used.pick === pg.rows()[0]![2]);
const logged1 = await preview.picks();
check('the log says what was picked, on which side, in plain words', logged1.length === 1 && logged1[0]!.$axf === SKIN_PICK_FRAME && logged1[0]!.skin === 'terminal' && logged1[0]!.side === 'light' && /terminal/i.test(logged1[0]!.summary) && /light/.test(logged1[0]!.summary) && skinPickOf(logged1[0]) !== null);
check('the picked skin is in force: the look the shell is drawn with', shellLook(assets, doc).skin.id === 'terminal' && shellLook(assets, doc).source === 'axhub' && (await viewNow()).inForce.id === 'terminal' && (await viewNow()).inForce.picked === true);
s = await screenNow();
check('the skin in force is not offered again; the bar offers the way back', s.bar.use === null && s.pick === null && s.skin.inForce === true && s.bar.reset?.command === `amberx.${SKIN_COMMANDS.reset}` && s.skins.find((k) => k.inForce)!.id === 'terminal');
// the same skin on its other side is not the look in force: it can still be picked
await run(SKIN_COMMANDS.scheme, { scheme: 'dark' });
s = await screenNow();
check('the other side of the skin in force can be picked', s.skin.inForce === false && s.bar.use?.args.skin === 'terminal' && s.bar.use.args.scheme === 'dark' && /dark/i.test(s.bar.use.label));
check('Use is also offered where it stays on screen, beside Back to desktop: the same press at its own address', s.pick?.command === s.bar.use!.command && same(s.pick.args, s.bar.use!.args) && s.pick.address !== s.bar.use!.address && s.pick.address !== s.back.address && s.pick.address.startsWith(`${SKIN_PREVIEW_ADDRESS}/`) && parses(s.pick.address) && commands().has(s.pick.command));
check('the preview says a skin tried on is kept only when Use is pressed', /only when Use is pressed/.test(s.hint));
await run(SKIN_COMMANDS.scheme, { scheme: 'light' });
const v6 = await say('use the coral skin');
check('by voice: "use the coral skin" picks Coral without trying it on first, and the page wears it at once: the preview stops trying Terminal on and shows Coral', v6.ok && v6.command === `amberx.${SKIN_COMMANDS.use}` && pg.doc(SHELL_STORE_OWNER, LOOK_DOC).skin.id === 'coral' && (await screenNow()).skin.id === 'coral' && (await screenNow()).skin.inForce === true && same(preview.trying(), { skin: 'coral', mode: 'system' }) && same(heard.at(-1), { skin: 'coral', side: 'system' }));
check('a skin picked without being tried on follows the device', pg.doc(SHELL_STORE_OWNER, LOOK_DOC).skin.colorTheme === undefined && (await viewNow()).inForce.mode === 'system');
check('a skin that is not a preset cannot be picked', (await run(SKIN_COMMANDS.use, { skin: 'not-shipped' })).code === 'not_available' && pg.doc(SHELL_STORE_OWNER, LOOK_DOC).skin.id === 'coral');

/* ------------------------------------------------------------------ closing puts the look in force back; a restart keeps the pick */

const shut = await say('close the skin preview');
check('by voice: "close the skin preview" closes it: nothing is tried on', shut.ok && shut.command === `amberx.${SKIN_COMMANDS.close}` && preview.trying() === null && (await viewNow()).open === false && (await viewNow()).screen === null);
const again = createSkinPreview({ shell: createAmberxShell({ db: createAmberxDb({ sql: pg.sql }) }), assets });
check('a restarted shell starts with the preview closed and wears the pick', again.trying() === null && (await again.view()).open === false && (await again.view()).inForce.id === 'coral' && (await again.view()).inForce.picked === true);
check('"next skin" with the preview closed opens it where it was', (await say('next skin')).ok && (await screenNow()).skin.id === 'coral' && (await viewNow()).open === true);
check('it opens on the side the shell is wearing, not the side the last preview was left on', (await screenNow()).scheme === 'system' && preview.trying()!.mode === 'system');
const back = await say('back to the default skin');
check('by voice: "back to the default skin" takes the pick away and keeps the rest of the document', back.ok && back.command === `amberx.${SKIN_COMMANDS.reset}` && pg.doc(SHELL_STORE_OWNER, LOOK_DOC).skin === undefined && pg.doc(SHELL_STORE_OWNER, LOOK_DOC).defaultSkin.id === 'clinic' && (await viewNow()).inForce.id === 'clinic' && (await viewNow()).inForce.picked === false && same(heard.at(-1), { skin: null, side: 'system' }));
// (the default here is a skin the preview cannot show, so the preview closes: the page wears the default, not Coral)
check('back to the default while a skin is tried on shows the default at once', preview.trying() === null && (await viewNow()).open === false);
const logged3 = await preview.picks();
check('every pick is its own row, latest first: back to the default, Coral, Terminal', same(logged3.map((p) => p.skin), [null, 'coral', 'terminal']) && same(logged3.map((p) => p.id), [...logged3.map((p) => p.id)].sort().reverse()) && pg.rows().every((r) => r[0] === SHELL_STORE_OWNER && r[1] === SKIN_PICKS_TABLE));

/* ------------------------------------------------------------------ a pick lands as a skin asset; a host that ships it wears it */

const todo = { id: 'todo', label: 'To-do' };
const coralPick = logged3[1]!;
const landedAsset = skinPickAsset(assets, todo, coralPick)!;
check('a pick comes to a skin asset the framework\'s validator passes: the preset whole, and the pick', !!landedAsset && validateAsset(landedAsset as never).ok && landedAsset.type === 'skin' && landedAsset.id === skinLandId('todo') && landedAsset.data.styleTheme === assets('skin', 'coral')!.data.styleTheme && same((landedAsset.data.pick as any).id, coralPick.id) && same(skinPickAsset(assets, todo, coralPick), landedAsset));
check('going back to the default, or a skin the host does not ship, comes to no asset', skinPickAsset(assets, todo, logged3[0]!) === null && skinPickAsset(assets, todo, { ...coralPick, skin: 'not-shipped' }) === null);
const darkPick = { ...coralPick, id: '99999999999999-0001', skin: 'sage', side: 'dark' as const };
const shipped = [JSON.parse(JSON.stringify(landedAsset)), JSON.parse(JSON.stringify(skinPickAsset(assets, { id: 'notes', label: 'Notes' }, darkPick))), { $axf: 'asset@1', type: 'layout', id: 'default-todo-layout', data: {} }, null, 'x'];
check('of the landed picks an image ships, the latest is the one', landedSkinPick(shipped)?.pick.id === darkPick.id && landedSkinPick([shipped[0]])?.pick.skin === 'coral' && landedSkinPick([]) === null && landedSkinPick([{ ...shipped[0], data: {} }]) === null);
// the live console: its own database, where Terminal was picked before this image came
const live = postgres();
live.put(SHELL_STORE_OWNER, LOOK_DOC, { $axf: 'appearance@1', skin: { id: 'terminal' }, spacing: 'compact' });
const liveStart = () => createSkinPreview({ shell: createAmberxShell({ db: createAmberxDb({ sql: live.sql }) }), assets, landed: () => shipped, now: () => '2026-12-26T09:00:00.000Z' });
const live1 = liveStart();
check('a host whose image ships a landed pick wears it from its first start, on the side it was picked on', (await live1.adopt()) === true && live.doc(SHELL_STORE_OWNER, LOOK_DOC).skin.id === 'sage' && shellLook(assets, live.doc(SHELL_STORE_OWNER, LOOK_DOC)).mode === 'dark' && live.doc(SHELL_STORE_OWNER, LOOK_DOC).spacing === 'compact' && live.doc(SHELL_STORE_OWNER, SKIN_LANDED_DOC).id === darkPick.id);
check('it is taken on once: asked again, and after a restart, nothing changes', (await live1.adopt()) === false && (await liveStart().adopt()) === false);
live.put(SHELL_STORE_OWNER, LOOK_DOC, { ...live.doc(SHELL_STORE_OWNER, LOOK_DOC), skin: { id: 'harbor' } });
const live2 = liveStart();
check('a skin picked there afterwards stays over a restart', (await live2.adopt()) === false && (await live2.view()).inForce.id === 'harbor');
check('the landed asset of an app is the one a later landing is compared with', live2.landed('todo')?.id === skinLandId('todo') && same(live2.landed('todo'), shipped[0]) && live2.landed('devconsole') === null);
// the sandbox, where the pick was made: its own pick coming back with an image is not taken on over what was picked since
const again2 = createSkinPreview({ shell: createAmberxShell({ db: createAmberxDb({ sql: pg.sql }) }), assets, landed: () => [shipped[0]] });
check('the host the pick was made on does not take it on again over what was picked since', (await again2.adopt()) === false && pg.doc(SHELL_STORE_OWNER, LOOK_DOC).skin === undefined && (await again2.view()).inForce.id === 'clinic');
const viewAdopts = createSkinPreview({ shell: createAmberxShell({ db: createAmberxDb({ sql: postgres().sql }) }), assets, landed: () => [shipped[0]] });
check('a landed pick not taken on at the start is taken on by the first view', (await viewAdopts.view()).inForce.id === 'coral' && (await viewAdopts.view()).inForce.picked === true);
check('with no pick there is nothing to take away', (await run(SKIN_COMMANDS.reset)).ok && heard.length === 3);
await run(SKIN_COMMANDS.open, { skin: 'terminal' });
check('back to the default with no pick, said while a skin is tried on, still ends the try-on', (await run(SKIN_COMMANDS.reset)).ok && heard.length === 3 && preview.trying() === null);
await run(SKIN_COMMANDS.open, { skin: 'terminal' });

/* ------------------------------------------------------------------ the way out: Desktop gives the icons back */

const iconsBack = async () => {
  const v = await viewNow();
  return v.open === false && v.screen === null && preview.trying() === null && shell.state().screen === 'amberx-desktop' && (await shell.desktop()).tiles.some((t) => t.id === 'notes');
};
check('the preview is open before the way out is tried', (await viewNow()).open === true);
const dockDesktop = await shell.run('amberx.desktop');
check('open Skins, press Desktop in the dock: the preview closes and the icons are back', dockDesktop.ok && (await iconsBack()));
await run(SKIN_COMMANDS.open);
const sb = await screenNow();
check('the preview has a Back to desktop button: the desktop command, at its own address on the preview', sb.back.label === 'Back to desktop' && sb.back.command === 'amberx.desktop' && commands().has(sb.back.command) && sb.back.address.startsWith(`${SKIN_PREVIEW_ADDRESS}/`) && parses(sb.back.address)
  && ![...pressesOf(sb)].some((a) => a.address === sb.back.address));
check('Back to desktop closes the preview and the icons are back', (await shell.run(sb.back.command, sb.back.args)).ok && (await iconsBack()));
await run(SKIN_COMMANDS.open);
const saidDesktop = await say('show the desktop');
check('by voice: "show the desktop" closes the preview and the icons are back', saidDesktop.ok && saidDesktop.command === 'amberx.desktop' && (await iconsBack()));
await run(SKIN_COMMANDS.open);
check('an app opened over the preview and closed again leaves the preview open (only the desktop asked for closes it)',
  (await shell.run('amberx.open', { app: 'notes' })).ok && (await shell.run('amberx.window.close', { app: 'notes' })).ok && (await viewNow()).open === true);
check('opening the preview after the way out shows it again', (await viewNow()).screen !== null);

/* ------------------------------------------------------------------ with no store, and with no presets */

const bare = createAmberxShell();
const barePreview = createSkinPreview({ shell: bare, assets });
check('with no store on axHub a skin can be tried on', (await bare.run(`amberx.${SKIN_COMMANDS.open}`)).ok && barePreview.trying()?.skin === PRESET_SKINS[0] && (await barePreview.view()).inForce.id === STARTER_SKIN);
check('but not picked: nothing is kept anywhere else', (await bare.run(`amberx.${SKIN_COMMANDS.use}`)).code === 'not_available');
const none = createAmberxShell();
const nonePreview = createSkinPreview({ shell: none, assets, presets: ['not-shipped'] });
check('a host that ships no preset has nothing to try on', nonePreview.skins().length === 0 && (await none.run(`amberx.${SKIN_COMMANDS.open}`)).code === 'not_available' && (await nonePreview.view()).screen === null);
check('the preview\'s commands cannot be added twice', (() => { try { createSkinPreview({ shell, assets }); return false; } catch { return true; } })());
preview.dispose();

console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ ${SKIN_PREVIEW_FRAME}: ${passed} checks`);
if (failed) (globalThis as any).process.exit(1);
}

void main();
