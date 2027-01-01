/**
 * asset-map@1 end to end: the new console, run the way its container runs it, clicked through screen by screen in
 * light and in dark under every preset skin. Every screen looks and works as before, and switching skins changes the
 * layout as well as the colour.
 *
 *   npx -y tsx framework/core/engines/asset-map-e2e.test.mjs
 *
 * Nothing is mocked but the database (rows in memory, the same store calls) and the sign-in wall's secret: the host
 * (`apps/devconsole/server/host.ts`) is made from the files the image ships (`loadHostFiles`), wired the way
 * `server/main.ts` wires it, and asked over its own HTTP handler as a signed-in hub admin. The live run in a real
 * browser, at phone and desktop width, is `apps/devconsole/clickthrough.test.mjs` (on the VPS, after a deploy).
 *
 * Fails when:
 *   - a screen the host answers is not in the map of maps, or names a part its asset has not got
 *   - under any preset skin, on its light or its dark side, a screen is not what it was before the skin was picked:
 *     a section, setting, button, menu item, nav entry or address is gone, new, renamed or moved (the app's own skin
 *     in its settings, and the skin tried on in the preview)
 *   - anything that can be pressed on any screen is not one of the shell's commands with words to say (voice)
 *   - a skin's side does not draw that side's own colours, its text is not readable on them (WCAG AA), or the two
 *     sides of one skin do not share one layout
 *   - two preset skins differ in colour only: every pair must differ in layout too (the layout tokens of the token
 *     map: spacing, sizes, widths, and the shape and type that go with them)
 *   - a skin that carries an arrangement (skin-layout@1, data only) does not reach the page through the host:
 *     the preview's answer for it, and the settings page drawn in its order with every setting still on it
 *   - the walk leaves anything behind: a row saved, a window open, edit mode on, a skin tried on
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAssetRef } from './asset-map.mjs';
import { createFrameworkMaps } from './asset-maps.mjs';
import { CONSOLE_APP, CONSOLE_ASSET_REFS, registerConsoleAssets } from './console-assets.mjs';
import { DEFAULT_SETTINGS_LAYOUT } from './default-settings.mjs';
import { skinSettingsArrangement } from './skin-assets.mjs';
import { createAppRegistry } from '../amberx-apps.ts';
import { DESKTOP_LAYOUT_ASSETS, DESKTOP_LAYOUT_DEFAULT, desktopLayout } from '../desktop-layout.ts';
import { layoutVars } from './layout.ts';
import { createAppEdit } from '../amberx-edit.ts';
import { createEditLand } from '../amberx-edit-land.ts';
import { STARTER_SKIN, lookCss, previewLook } from '../amberx-look.ts';
import { createPluginLoader } from '../amberx-plugin-loader.ts';
import { PRESET_SKINS, createAppSettings } from '../amberx-settings.ts';
import { createAmberxShell } from '../amberx-shell.ts';
import { createSkinPreview } from '../amberx-skins.ts';
import { LANDED_DIR, loadHostFiles } from '../../../apps/devconsole/server/files.ts';
import { HOST_DOMAIN, HOST_ENV, createHost, wallSign } from '../../../apps/devconsole/server/host.ts';
import { pluginSource } from '../../../apps/devconsole/server/plugins.ts';

const fw = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const assetTypes = read(join(fw, 'schemas', 'asset-types.json')).types;
const tokens = read(join(fw, 'schemas', 'token-registry.json')).tokens;
const all = readdirSync(join(fw, 'assets'), { withFileTypes: true }).filter((d) => d.isDirectory())
  .flatMap((d) => readdirSync(join(fw, 'assets', d.name)).filter((f) => f.endsWith('.json')).map((f) => read(join(fw, 'assets', d.name, f))));
const clone = (v) => JSON.parse(JSON.stringify(v));

let n = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const SIDES = ['light', 'dark'];
const APP = CONSOLE_APP;
const SETTINGS = CONSOLE_ASSET_REFS.settings;

/* ------------------------------------------------------------------ the map of maps */

const { maps, problems } = createFrameworkMaps({ assetTypes, tokens, assets: all });
const registered = registerConsoleAssets(maps);
const partIds = (ref) => maps.partsOf(ref).map((p) => p.id);

/* ------------------------------------------------------------------ the host, wired the way server/main.ts wires it */

const SECRET = 'e2e-wall-secret-0123456789abcdef0123456789';
const NOW = 1_800_000_000;
const SHA = '89abcdef0123456789abcdef0123456789abcdef';
const files = loadHostFiles();

/**
 * One running console: the shell, the shipped apps and plugins, settings, edit mode, the selection matrix, the skin
 * preview and the host over them. `over` = what a case hands in on top (the maps, skins with a layout, a settings
 * layout); with none it is the process as it ships.
 */
async function consoleHost(over = {}) {
  const rows = new Map();
  const db = { store: (owner) => ({
    value: async (rel, fallback = null) => rows.get(`${owner}/${rel}`) ?? fallback,
    set: async (rel, data) => { rows.set(`${owner}/${rel}`, clone(data)); return null; },
    delete: async (rel) => { rows.delete(`${owner}/${rel}`); return null; },
    list: async (q = {}) => ({ items: [...rows.keys()].filter((k) => k.startsWith(`${owner}/${q.prefix ?? ''}`)).map((k) => ({ path: k.slice(owner.length + 1) })) }),
  }) };
  const assets = over.assets ?? files.assets;
  const shell = createAmberxShell({ db });
  const loader = createPluginLoader({ shell, source: pluginSource(files.plugins) });
  let registry = null;
  const settings = createAppSettings({ shell, assets, info: (id) => registry?.apps().find((a) => a.id === id) ?? null, build: () => SHA, ...(over.layout ? { layout: over.layout } : {}) });
  const apps = createAppRegistry({ shell, catalog: files.apps, loader });
  registry = apps;
  const restored = await apps.restore();
  assert.equal(restored.ok, true, 'the shipped apps install');
  const edit = createAppEdit({ shell, apps, settings, landed: () => files.landed });
  const land = createEditLand({ shell, edit, dir: LANDED_DIR, host: () => HOST_DOMAIN });
  const skins = createSkinPreview({ shell, assets, ...(over.maps ? { maps: over.maps } : {}) });
  const env = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: SHA };
  const host = createHost({ shell, apps, settings, edit, land, skins, env: (name) => env[name], now: () => NOW, page: files.page, assets });
  const session = { host: HOST_DOMAIN, 'x-auth-via': 'session', 'x-auth-user': 'brett', 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, 'brett', 'admin', '*', HOST_DOMAIN, NOW) };
  const get = async (url) => host.handle({ method: 'GET', url, headers: session, body: '' });
  const post = async (url, body) => JSON.parse((await host.handle({ method: 'POST', url, headers: { ...session, origin: `https://${HOST_DOMAIN}` }, body: JSON.stringify(body) })).body);
  return {
    rows,
    view: async () => JSON.parse((await get('/api/shell')).body),
    css: async () => (await get('/look.css')).body,
    page: async (path) => get(path),
    /** A press: the command and args of something the view drew. */
    press: async (item) => { const r = await post('/api/shell/run', { command: item.command, args: item.args ?? {} }); assert.equal(r.ok, true, `${item.command}: ${JSON.stringify(r).slice(0, 200)}`); return r; },
    say: async (text) => { const r = await post('/api/shell/voice', { text }); assert.equal(r.ok, true, `"${text}": ${JSON.stringify(r).slice(0, 200)}`); return r; },
  };
}

/* ------------------------------------------------------------------ reading a screen */

/** Everything on a view that can be pressed: an object with the command it runs and the address it has. */
function pressables(node, out = []) {
  if (Array.isArray(node)) for (const x of node) pressables(x, out);
  else if (node && typeof node === 'object') {
    if (typeof node.command === 'string' && typeof node.address === 'string') out.push(node);
    for (const [k, v] of Object.entries(node)) if (k !== 'commands') pressables(v, out);
  }
  return out;
}

/** What only says which skin or side is on (and so may differ between skins); everything else is the screen itself. */
const LOOK_ONLY = new Set(['look', 'lookKey', 'appLooks', 'skins', 'on', 'value', 'skin', 'mode']);
/** A window's place in the stack counts up with every focus, and the shell's turn with every command (an open page
 * watches it to hear changes made elsewhere); neither says anything of what is on the screen. */
const STACK_ONLY = new Set(['z', 'turn']);
/** A screen without its look: what is on it, in its order, with every label, command, address and map part. */
const shapeOf = (view) => JSON.stringify(view, (k, v) => (LOOK_ONLY.has(k) || STACK_ONLY.has(k) ? undefined : v));
/** Two shapes are the same; when not, the message shows where they part instead of both screens whole. */
function sameShape(now, was, what) {
  if (now === was) return;
  let i = 0;
  while (i < now.length && now[i] === was[i]) i++;
  assert.fail(`${what}\n  was: …${was.slice(Math.max(0, i - 80), i + 120)}\n  now: …${now.slice(Math.max(0, i - 80), i + 120)}`);
}

/** The screens of the walk: how each is reached from the desktop with the app's window open, and put away again. */
const SCREENS = [
  { id: 'desktop', open: async (c) => { await c.say('show the desktop'); }, close: async (c) => { await c.press({ command: `${APP}.open` }); } },
  { id: 'app', open: async () => {}, close: async () => {} },
  { id: 'settings', open: async (c) => { await c.press({ command: 'amberx.settings.open', args: { app: APP } }); }, close: async (c) => { await c.press((await c.view()).appSettings[APP].close); } },
  { id: 'edit', open: async (c) => { await c.press((await c.view()).edit.toggle); }, close: async (c) => { await c.press((await c.view()).edit.toggle); } },
  { id: 'matrix', open: async (c) => { await c.press((await c.view()).landing.apps[APP].toggle); }, close: async (c) => { await c.press((await c.view()).landing.apps[APP].toggle); } },
];

/** Every screen of the walk, as the host answers it now: its shape, and what can be pressed on it. */
async function walk(c) {
  const out = {};
  for (const s of SCREENS) {
    await s.open(c);
    const view = await c.view();
    out[s.id] = { shape: shapeOf(view), presses: pressables(view), commands: new Map(view.commands.map((x) => [x.id, x])), view };
    await s.close(c);
  }
  return out;
}

/* ------------------------------------------------------------------ colour */

const hex = (c) => { const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c).trim()); if (!m) return null; const h = m[1].length === 3 ? [...m[1]].map((x) => x + x).join('') : m[1]; return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
function contrast(a, b) {
  const lum = (rgb) => { const [r, g, bl] = rgb.map((x) => { const v = x / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * bl; };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const asset = (type, id) => files.assets(type, id);
const themeOf = (skin, side) => asset('color-theme', asset('skin', skin).data.colorThemes[side]);

/** The tokens a look sets, by the area the token map files each under (colour, layout, style, behaviour). */
const AREA = new Map(tokens.map((t) => [t.id, t.area]));
const cssVars = (css) => { const m = new Map(); for (const x of css.matchAll(/(--fx-[a-z0-9-]+):\s*([^;]+);/g)) if (!m.has(x[1])) m.set(x[1], x[2].trim()); return m; };
const lookVars = (skin, side) => cssVars(lookCss(previewLook(files.assets, skin, side)));
const differing = (a, b, area) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k) && (AREA.get(k) === area));

/* ================================================================== the tests */

let live; // the console as it ships
let before; // every screen before any skin was picked
let startRows; // the rows on axHub once the console is up

test('the map of maps is sound and holds every screen of the console', () => {
  assert.deepEqual(problems, []);
  assert.equal(registered.ok, true, registered.problems?.join('; '));
  for (const [name, ref] of Object.entries(CONSOLE_ASSET_REFS)) {
    assert.ok(maps.has(ref), `${name}: ${ref} is in its map`);
    assert.ok(maps.mapOfMaps().maps.some((m) => m.id === parseAssetRef(ref).map), `${ref}: its map is in the map of maps`);
  }
});

test('the console starts as it ships: the page and its files, the starter skin, the desktop with an icon per plugin of the app', async () => {
  live = await consoleHost();
  for (const path of ['/', '/main.mjs', '/page-errors.mjs', '/axf.css', '/desktop.css', '/look.css']) {
    const r = await live.page(path);
    assert.equal(r.status, 200, path);
    assert.ok(r.body.length > 0, `${path} is not empty`);
  }
  const view = await live.view();
  assert.equal(view.look.skin.id, STARTER_SKIN);
  // the Dev Console has no icon (Brett, Dec 26 2026): each of its plugins has its own, and it still opens by its name
  assert.deepEqual(view.desktop.tiles.map((t) => t.id), ['build-studio', 'sandbox']);
  assert.deepEqual(view.workspace.windows, []);
  await live.say('open dev console');
  assert.equal((await live.view()).workspace.focused, APP);
  startRows = [...live.rows.keys()].sort();
});

test('every screen the host answers is a mapped asset, and names only parts its asset has', async () => {
  before = await walk(live);
  const screen = before.settings.view.appSettings[APP];
  assert.equal(screen.asset, SETTINGS);
  const parts = new Set(partIds(SETTINGS));
  const named = [...screen.sections.map((s) => s.part), ...screen.sections.flatMap((s) => s.settings.map((x) => x.part))];
  assert.ok(named.length >= 8, 'the sections and settings each name their part');
  for (const ref of named) {
    const at = parseAssetRef(ref);
    assert.equal(`${at.map}:${at.id}`, SETTINGS, ref);
    assert.ok(parts.has(at.part), `${ref} is a part of the settings page's map entry`);
  }
  assert.deepEqual(screen.sections.map((s) => s.id), DEFAULT_SETTINGS_LAYOUT.sections.map((s) => s.id), 'the sections are the asset\'s, in its order');
  assert.deepEqual(screen.sections.flatMap((s) => s.settings.map((x) => x.key)).sort(), DEFAULT_SETTINGS_LAYOUT.sections.flatMap((s) => s.settings).filter((k) => !k.endsWith('*')).sort(), 'every setting of the asset is on the page, once (one per notification type: this app sends none)');
});

test('everything that can be pressed, on every screen, is a command of the shell with words to say', () => {
  for (const [id, s] of Object.entries(before)) {
    assert.ok(s.presses.length > 0, `${id}: something can be pressed`);
    for (const p of s.presses) {
      const command = s.commands.get(p.command);
      assert.ok(command, `${id}: ${p.address} runs ${p.command}, which the shell has`);
      assert.ok(command.phrases?.length > 0, `${id}: ${p.command} can be said`);
    }
    assert.ok(s.commands.get('amberx.desktop')?.phrases.length > 0, `${id}: there is a way back to the desktop`);
  }
  // the screens differ from one another: the walk really stood on each
  assert.equal(new Set(Object.values(before).map((s) => s.shape)).size, SCREENS.length);
  // no levels: the settings screen has no level toolbar, and every setting on it shows
  const settingsScreen = before.settings.view.appSettings[APP];
  assert.ok(!('levelBar' in settingsScreen) && !('levels' in settingsScreen) && !('level' in settingsScreen));
  assert.ok(settingsScreen.sections.every((s) => s.settings.every((i) => !('level' in i) && !('shown' in i))));
  assert.equal(before.edit.view.edit.on, true);
  assert.ok(before.matrix.view.landing.apps[APP].matrix, 'the selection matrix opened');
});

test('under every preset skin, light and dark, the app wears it and every screen is what it was before', async () => {
  assert.equal(PRESET_SKINS.length, 25);
  for (const skin of PRESET_SKINS) {
    await live.press({ command: 'amberx.settings.skin', args: { app: APP, skin } });
    for (const side of SIDES) {
      const at = `${skin} ${side}`;
      await live.press({ command: 'amberx.settings.mode', args: { app: APP, mode: side } });
      const view = await live.view();
      assert.equal(view.appLooks[APP].skin.id, skin, at);
      assert.equal(view.appLooks[APP].mode, side, at);
      assert.equal(view.look.skin.id, STARTER_SKIN, `${at}: the shell keeps the look in force`);
      // its own colours, in its own window only
      const css = await live.css();
      const scope = css.indexOf(`[data-axf-window="${APP}"]`);
      assert.ok(scope > 0, `${at}: the app's look is scoped to its window`);
      const theme = themeOf(skin, side);
      assert.equal(theme.data.scheme, side, at);
      for (const t of ['bg', 'surface', 'text']) assert.ok(css.slice(scope).includes(`--fx-${t}: ${theme.data.tokens[t]};`), `${at}: draws its ${side} ${t}`);
      // readable on them
      const [bg, surface, text] = ['bg', 'surface', 'text'].map((t) => hex(theme.data.tokens[t]));
      assert.ok(bg && surface && text, `${at}: bg, surface and text are plain colours`);
      assert.ok(contrast(text, bg) >= 4.5 && contrast(text, surface) >= 4.5, `${at}: text is readable on bg and surface (WCAG AA)`);
      // every screen as before
      const now = await walk(live);
      for (const s of SCREENS) sameShape(now[s.id].shape, before[s.id].shape, `${at}: ${s.id} is not what it was before`);
      const picked = now.settings.view.appSettings[APP];
      assert.deepEqual([picked.skin, picked.mode], [skin, side], `${at}: the settings page says what is picked`);
    }
  }
  await live.say('reset settings');
  await live.say('confirm reset settings');
  assert.deepEqual((await live.view()).appLooks, {}, 'reset: the app follows axHub again');
});

test('each preset skin tried on in the preview, light and dark, dresses the whole page and leaves every screen as it was', async () => {
  const closed = await live.view();
  await live.press(closed.skins.toggle);
  const shown = (await live.view()).skins.screen;
  assert.deepEqual(shown.skins.map((s) => s.id), [...PRESET_SKINS]);
  for (const card of shown.skins) {
    await live.press(card);
    for (const side of SIDES) {
      const at = `${card.id} ${side}`;
      await live.say(`preview in ${side}`);
      const view = await live.view();
      assert.deepEqual([view.look.skin.id, view.look.mode, view.look.source], [card.id, side, 'preview'], at);
      assert.equal(await live.css(), lookCss(previewLook(files.assets, card.id, side)), `${at}: the stylesheet is the skin's own, on that side only`);
      for (const p of pressables(view.skins)) assert.ok(view.commands.find((x) => x.id === p.command)?.phrases.length > 0, `${at}: ${p.command} can be said`);
      assert.equal(view.skins.screen.arrange, null, `${at}: as shipped the preview hands on no arrangement: each screen keeps its asset's own`);
      // the preview stands over the desktop: under it the desktop, the dock and the app are the ones from before
      sameShape(shapeOf(view), before.desktop.shape, `${at}: the desktop under the preview is not what it was before`);
    }
  }
  await live.say('preview the meadow skin');
  assert.equal((await live.view()).look.skin.id, 'meadow', 'a skin is tried on by voice');
  await live.say('close the skin preview');
  const after = await live.view();
  assert.equal(after.skins.open, false);
  assert.equal(after.look.skin.id, STARTER_SKIN, 'closing puts the look in force back');
});

test('the walk left nothing behind', async () => {
  // closing the preview gives the desktop back; the dock brings the app back as it was
  sameShape(shapeOf(await live.view()), before.desktop.shape, 'the desktop is not what it was before the walk');
  await live.press({ command: `${APP}.open` });
  const view = await live.view();
  assert.equal(view.edit.on, false);
  assert.equal(view.landing.apps[APP].matrix, null);
  assert.equal(view.appSettings[APP]?.open ?? false, false);
  assert.deepEqual(view.appLooks, {});
  sameShape(shapeOf(view), before.app.shape, 'the app\'s window is not what it was before the walk');
  assert.deepEqual([...live.rows.keys()].sort(), startRows, 'no row is saved that was not there at the start: no setting, no look, no edit');
});

// desktop-layout@1 (Brett, Dec 31 2026: "make sure you remove that from the skins, the layout thing"): where things sit
// comes from the desktop's one layout setting, never from the skin, so switching skins changes the colour and moves
// nothing, and picking another layout moves things under every skin.
test('switching skins changes the colour and not the layout; the desktop layout setting changes the layout under every skin', () => {
  const looks = new Map(PRESET_SKINS.map((id) => [id, { light: lookVars(id, 'light'), dark: lookVars(id, 'dark') }]));
  const OTHER_LAYOUT = DESKTOP_LAYOUT_ASSETS.find((id) => id !== DESKTOP_LAYOUT_DEFAULT && files.assets('layout', id));
  assert.ok(OTHER_LAYOUT, 'the host ships a layout other than the default');
  // the tokens that say where things sit: the ones the layout engine writes from the layout in force (a skin's own
  // style may still file a token of its look under layout, e.g. its scrollbar width or its phone nav style)
  const PLACED = new Set(Object.keys(layoutVars(desktopLayout(files.assets).data)));
  assert.ok(PLACED.size > 5, 'the layout engine writes where things sit');
  const placed = (keys) => keys.filter((k) => PLACED.has(k));
  for (const [id, l] of looks) {
    assert.ok(differing(l.light, l.dark, 'colour').length >= 3, `${id}: its two sides differ in colour`);
    assert.deepEqual(differing(l.light, l.dark, 'layout'), [], `${id}: its two sides share one layout`);
    const filled = tokens.filter((x) => x.area === 'layout' && l.light.has(x.id));
    assert.ok(filled.length > 0, `${id}: it sets layout tokens`);
    for (const t of filled) assert.ok(l.light.get(t.id), `${id}: ${t.id} is filled`);
    for (const side of SIDES) {
      const moved = cssVars(lookCss(previewLook(files.assets, id, side, { layout: OTHER_LAYOUT })));
      assert.ok(placed(differing(l[side], moved, 'layout')).length > 0, `${id}: the ${OTHER_LAYOUT} layout moves things (${side})`);
      assert.deepEqual(differing(l[side], moved, 'colour'), [], `${id}: and leaves the colour as it was (${side})`);
    }
  }
  for (let i = 0; i < PRESET_SKINS.length; i++) for (let j = i + 1; j < PRESET_SKINS.length; j++) {
    const [a, b] = [PRESET_SKINS[i], PRESET_SKINS[j]];
    for (const side of SIDES) {
      assert.ok(differing(looks.get(a)[side], looks.get(b)[side], 'colour').length > 0, `${a} and ${b} differ in colour (${side})`);
      const layout = placed(differing(looks.get(a)[side], looks.get(b)[side], 'layout'));
      assert.deepEqual(layout, [], `${a} and ${b} share one layout: the skin moves nothing (${side})`);
    }
  }
});

test('a skin that carries an arrangement rearranges the settings page through the host, with no code edit', async () => {
  const sectionIds = DEFAULT_SETTINGS_LAYOUT.sections.map((s) => s.id);
  const arranged = new Map(PRESET_SKINS.map((id, i) => {
    const skin = clone(asset('skin', id));
    const turned = [...sectionIds.slice((i + 1) % sectionIds.length), ...sectionIds.slice(0, (i + 1) % sectionIds.length)];
    skin.data.arrange = { [SETTINGS]: { title: `Settings by ${skin.name ?? id}`, sections: turned.map((s) => ({ id: s })), direction: 'row', schemes: { dark: { columns: 2 } } } };
    return [id, skin];
  }));
  const assets = (type, id) => (type === 'skin' && arranged.has(id) ? arranged.get(id) : files.assets(type, id));

  // the preview hands the page each skin's arrangement, both sides
  const c = await consoleHost({ assets, maps });
  await c.say('open dev console');
  await c.press((await c.view()).skins.toggle);
  const orders = new Set();
  for (const id of PRESET_SKINS) {
    await c.press({ command: 'amberx.skins.show', args: { skin: id } });
    const { arrange } = (await c.view()).skins.screen;
    assert.deepEqual(arrange.light.problems, [], id);
    assert.equal(arrange.light.settings.arrangement.skinned, true, id);
    assert.deepEqual([arrange.light.settings.arrangement.direction, arrange.light.settings.arrangement.columns, arrange.dark.settings.arrangement.columns], ['row', 1, 2], `${id}: the dark side's own columns win there only`);
    assert.deepEqual([...arrange.light.settings.arrangement.order].sort(), partIds(SETTINGS).sort(), `${id}: no part is skinned away`);
    orders.add(arrange.light.settings.layout.sections.map((s) => s.id).join());
  }
  assert.equal(orders.size, sectionIds.length, 'the skins lay the page out in different orders');

  // and the settings page itself is drawn in the skin's order: same settings, same commands, another layout
  for (const id of [PRESET_SKINS[0], PRESET_SKINS[1]]) {
    const { layout } = skinSettingsArrangement(maps, arranged.get(id), SETTINGS, 'light');
    const skinned = await consoleHost({ assets, maps, layout });
    await skinned.say('dev console settings');
    const screen = (await skinned.view()).appSettings[APP];
    const plain = before.settings.view.appSettings[APP];
    assert.deepEqual(screen.sections.map((s) => s.id), layout.sections.map((s) => s.id), `${id}: the page is in the skin's order`);
    assert.notDeepEqual(screen.sections.map((s) => s.id), plain.sections.map((s) => s.id), `${id}: which is not the asset's own`);
    assert.equal(screen.label.startsWith('Settings by '), true, `${id}: under the skin's title`);
    const flat = (s) => s.sections.flatMap((x) => x.settings.map((y) => `${y.key}|${y.kind}|${y.address}|${y.part}`)).sort();
    assert.deepEqual(flat(screen), flat(plain), `${id}: every setting is still there, with its address and its part`);
    assert.deepEqual(pressables(screen).map((p) => p.command).sort(), pressables(plain).map((p) => p.command).sort(), `${id}: and everything on it still runs the same commands`);
  }
});

for (const [name, fn] of tests) { await fn(); n++; console.log(`ok ${n} ${name}`); }
console.log(`asset-map-e2e: ${n} passed`);
