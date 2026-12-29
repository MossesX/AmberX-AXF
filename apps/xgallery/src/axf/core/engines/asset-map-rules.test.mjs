/**
 * asset-map-rules@1 test, and the CI check of the build rule "Every interface is an asset, in the skins' asset map":
 * a build fails when it draws an app, page, settings page, dialog, pop-up, menu, logo, icon, banner or badge in code
 * instead of as a mapped asset, or adds an asset type without its map in the map of maps.
 *
 * Three parts:
 *   1. one example that passes (every drawn piece is a mapped asset) and one that must fail (the same code, the
 *      assets not registered), plus one failing case for each kind the rule names;
 *   2. an asset type added to the registry without its map fails;
 *   3. the real thing: the new console's drawing code (apps/devconsole, framework/core/amberx-*) against the real
 *      maps (the framework's, the console's, the notification looks). What it still draws in code is listed in
 *      STILL_IN_CODE below; that list only comes down, and anything not on it fails.
 *
 *   node framework/core/engines/asset-map-rules.test.mjs          the test (CI)
 *   node framework/core/engines/asset-map-rules.test.mjs --list   every finding in the real code, with file and line
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAssetMaps } from './asset-map.mjs';
import { createFrameworkMaps } from './asset-maps.mjs';
import { registerConsoleAssets } from './console-assets.mjs';
import { registerNotifyLooks } from './notify-engine.mjs';
import { ASSET_MAP_RULES_CONTRACT, DRAWN_KINDS, assetTypeMapErrors, checkAssetMapRules, drawnInCode, isDrawingFile, namedAssets, selectorHooks } from './asset-map-rules.mjs';

const fw = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const repo = join(fw, '..');
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const assetTypes = read(join(fw, 'schemas', 'asset-types.json')).types;
const tokens = read(join(fw, 'schemas', 'token-registry.json')).tokens;

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok ${n} ${name}`); };

/* ------------------------------------------------------------------ 1. one that passes, one that must fail */

/** A small app's drawing code: a page with a dialog, a toast, a menu, a logo, an icon, a banner and a badge. */
const NOTES_CODE = [
  "export function draw(el, state) {",
  "  const page = el('section', 'notes-page', { 'data-axf-page': 'notes' });",
  "  const logo = el('img', 'notes-logo', { alt: 'Notes' });",
  "  const banner = el('div', 'fx-banner', {}, logo, state.title);",
  "  const count = el('span', 'fx-badge', {}, String(state.count));",
  "  const pen = el('svg', 'fx-icon', { 'aria-hidden': 'true' });",
  "  const menu = el('ul', 'fx-menu', { role: 'menu', 'aria-label': 'Note' });",
  "  const ask = el('div', 'fx-dialog', { role: 'dialog', 'aria-label': 'Delete this note?' });",
  "  const said = el('div', 'fx-toast', { role: 'status' }, 'Saved');",
  "  const settings = el('section', 'fx-stack', { 'data-axf-settings': 'notes' });",
  "  page.append(banner, count, pen, menu, ask, said, settings);",
  "  return page;",
  "}",
].join('\n');
const NOTES_FILES = [{ path: 'apps/notes/main.mjs', text: NOTES_CODE }];
const OWNER = 'app:notes';
const NOTES_ASSETS = [
  { map: 'app', id: 'notes', label: 'Notes', holds: ['page:notes.home'] },
  { map: 'page', id: 'notes.home', label: 'Notes', in: 'app:notes', parts: [{ id: 'menu', label: 'Note menu', control: 'menu' }],
    holds: ['logo:notes.logo', 'banner:notes.banner', 'badge:notes.count', 'icon:notes.pen', 'dialog:notes.delete', 'popup:notes.saved', 'settings-page:notes.settings'],
    meta: { selector: '[data-axf-page="notes"]' } },
  { map: 'settings-page', id: 'notes.settings', label: 'Notes settings', meta: { selector: '[data-axf-settings]' } },
  { map: 'logo', id: 'notes.logo', label: 'Notes logo', meta: { selector: '.notes-logo' } },
  { map: 'banner', id: 'notes.banner', label: 'Notes banner', meta: { selector: '.notes-page .fx-banner' } },
  { map: 'badge', id: 'notes.count', label: 'How many notes', meta: { selector: '.fx-badge' } },
  { map: 'icon', id: 'notes.pen', label: 'Pen', meta: { selector: '.fx-icon' } },
  { map: 'dialog', id: 'notes.delete', label: 'Delete this note?', meta: { selector: '.fx-dialog' } },
  { map: 'popup', id: 'notes.saved', label: 'Saved', control: 'toast', meta: { selector: '.fx-toast' } },
];
const notesMaps = (assets = NOTES_ASSETS) => {
  const { maps, problems } = createFrameworkMaps({ assetTypes, tokens });
  assert.deepEqual(problems, []);
  if (assets.length) assert.deepEqual(maps.register(assets, { owner: OWNER }).problems, []);
  return maps;
};

test('PASSES: an app whose every drawn piece is a mapped asset', () => {
  const r = checkAssetMapRules({ files: NOTES_FILES, maps: notesMaps(), assetTypes, tokens });
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
});

test('MUST FAIL: the same code with nothing registered: every kind is named with its file and line', () => {
  const r = checkAssetMapRules({ files: NOTES_FILES, maps: notesMaps([]), assetTypes, tokens });
  assert.equal(r.ok, false);
  assert.deepEqual(r.findings.map((f) => `${f.line} ${f.kind}`), ['2 page', '3 logo', '4 banner', '5 badge', '6 icon', '7 menu', '8 dialog', '9 popup', '10 settings-page']);
  assert.match(r.problems[0], /^apps\/notes\/main\.mjs:2: a page is drawn in code \(attribute data-axf-page\) and no asset in the page map answers for it: register it/);
  assert.match(r.problems[6], /a dialog is drawn in code \(class fx-dialog\).*register it in the dialog map/);
});

test('MUST FAIL: one piece left out of the maps fails on its own, the rest still pass', () => {
  for (const [map, kind] of [['dialog', 'dialog'], ['popup', 'popup'], ['logo', 'logo'], ['icon', 'icon'], ['banner', 'banner'], ['badge', 'badge'], ['settings-page', 'settings-page']]) {
    const without = NOTES_ASSETS.filter((a) => a.map !== map).map((a) => ({ ...a, holds: (a.holds ?? []).filter((h) => !h.startsWith(`${map}:`)) }));
    const found = drawnInCode({ files: NOTES_FILES, maps: notesMaps(without) });
    assert.deepEqual(found.map((f) => f.kind), [kind], map);
  }
});

test('every kind the rule names is checked', () => {
  assert.equal(ASSET_MAP_RULES_CONTRACT, 'asset-map-rules@1');
  assert.deepEqual(DRAWN_KINDS.map((k) => k.kind), ['app', 'page', 'settings-page', 'dialog', 'popup', 'menu', 'nav-menu', 'logo', 'icon', 'banner', 'badge']);
  const mapIds = createAssetMaps().types().map((t) => t.id);
  for (const k of DRAWN_KINDS) for (const m of k.maps) assert.ok(mapIds.includes(m), `${k.kind} → ${m}`);
  const draws = {
    app: "<div data-axf-app=\"x\">", page: "<div class=\"fx-window\">", 'settings-page': "el('div', 'fx-settings')", dialog: "<dialog open>",
    popup: "el('div', 'fx-popover', {})", menu: "<div role=\"menubar\">", 'nav-menu': "el('nav', 'side')", logo: "<img class=\"brand-logo\">",
    icon: "document.createElementNS(SVG, 'svg')", banner: "<Banner title=\"x\" />", badge: "<Badge>3</Badge>",
  };
  const bare = notesMaps([]);
  for (const k of DRAWN_KINDS) {
    const found = drawnInCode({ files: [{ path: 'apps/x/view.tsx', text: draws[k.kind] }], maps: bare });
    assert.deepEqual(found.map((f) => f.kind), [k.kind], `${k.kind}: ${draws[k.kind]}`);
  }
});

test('a menu may be a named part of the asset it sits in; a dialog never', () => {
  // the page above lists its menu as a part: no menu asset, no finding
  assert.deepEqual(drawnInCode({ files: NOTES_FILES, maps: notesMaps() }).filter((f) => f.kind === 'menu'), []);
  // drop the part: the menu is now drawn in code
  const noPart = NOTES_ASSETS.map((a) => (a.id === 'notes.home' ? { ...a, parts: [] } : a));
  assert.deepEqual(drawnInCode({ files: NOTES_FILES, maps: notesMaps(noPart) }).map((f) => f.kind), ['menu']);
  // a menu changed on its own is an asset in the menu map
  const own = [...noPart, { map: 'menu', id: 'notes.note-menu', label: 'Note menu', meta: { selector: '.fx-menu' } }];
  assert.deepEqual(drawnInCode({ files: NOTES_FILES, maps: notesMaps(own) }), []);
  // a dialog as a part is refused by the map itself, so it can never pass this way
  const r = notesMaps([]).register({ map: 'page', id: 'notes.x', label: 'X', parts: [{ id: 'ask', label: 'Ask', control: 'dialog' }] }, { owner: OWNER });
  assert.equal(r.ok, false);
});

test('a line may say which asset it is; a ref that is in no map, or in the wrong map, still fails', () => {
  const maps = notesMaps([{ map: 'dialog', id: 'notes.rename', label: 'Rename' }, { map: 'page', id: 'notes.home', label: 'Notes' }]);
  const at = (text) => drawnInCode({ files: [{ path: 'apps/notes/a.mjs', text }], maps });
  assert.deepEqual(at("el('div', 'fx-dialog', { 'data-axf-asset': 'dialog:notes.rename' })"), []);
  assert.deepEqual(at("// axf-asset: dialog:notes.rename\nhost.append(el('div', 'fx-dialog'))"), []);
  assert.deepEqual(at("<Dialog data-axf-asset=\"dialog:notes.rename\" />"), []);
  assert.match(at("el('div', 'fx-dialog', { 'data-axf-asset': 'dialog:notes.ghost' })")[0].problem, /it names dialog:notes\.ghost, which is in no map/);
  assert.match(at("el('div', 'fx-dialog', { 'data-axf-asset': 'page:notes.home' })")[0].problem, /it names page:notes\.home, which is not a dialog/);
  assert.deepEqual(namedAssets("x 'data-axf-asset': 'badge:a.b' /* axf-asset: icon:c */"), ['badge:a.b', 'icon:c']);
});

test('only drawing is counted: not a selector, a longer class, a comment, a test or a stylesheet', () => {
  const bare = notesMaps([]);
  const quiet = [
    "box.querySelector('.fx-dialog').focus();",
    "el('div', 'fx-dialog__head', {})",
    "// el('div', 'fx-dialog') was here",
    " * a dialog (fx-dialog) is always an asset",
    "const cls = `fx-badge--${tone}`;",
    "el('div', 'fx-toasts', {})",
  ].join('\n');
  assert.deepEqual(drawnInCode({ files: [{ path: 'apps/x/a.mjs', text: quiet }], maps: bare }), []);
  assert.deepEqual(drawnInCode({ files: [{ path: 'apps/x/a.test.mjs', text: NOTES_CODE }, { path: 'apps/x/a.css', text: '.fx-dialog {}' }, { path: 'apps/x/a.d.mts', text: NOTES_CODE }], maps: bare }), []);
  assert.equal(isDrawingFile('apps/x/index.html'), true);
  assert.equal(isDrawingFile('apps/x/View.tsx'), true);
  assert.equal(isDrawingFile('apps/x/README.md'), false);
});

test('an asset answers by the last step of its selector; a class on the same line as another piece does not', () => {
  assert.deepEqual(selectorHooks('#amberx-toasts .fx-toast'), { classes: ['fx-toast'], ids: [], attrs: [] });
  assert.deepEqual(selectorHooks('[data-axf-plugin="sandbox"] [data-axf-review]'), { classes: [], ids: [], attrs: ['data-axf-review'] });
  assert.deepEqual(selectorHooks('main > #view.fx-page[data-axf-page="a b"]'), { classes: ['fx-page'], ids: ['view'], attrs: ['data-axf-page'] });
  assert.deepEqual(selectorHooks(undefined), { classes: [], ids: [], attrs: [] });
  // a mapped chip next to an unmapped badge: the chip's asset does not cover the badge
  const maps = notesMaps([{ map: 'badge', id: 'notes.state', label: 'State', meta: { selector: '.fx-chip' } }]);
  const found = drawnInCode({ files: [{ path: 'apps/notes/a.mjs', text: "row.append(el('span', 'fx-chip', {}, 'New'), el('span', 'fx-badge', {}, '3'));" }], maps });
  assert.deepEqual(found.map((f) => f.signal), ['class fx-badge']);
  // an id counts when it is stamped, not when it is only spoken of
  const byId = notesMaps([{ map: 'popup', id: 'notes.tip', label: 'Tip', meta: { selector: '#notes-tip' } }]);
  assert.deepEqual(drawnInCode({ files: [{ path: 'a.html', text: '<div class="fx-popover" id="notes-tip"></div>' }], maps: byId }), []);
  assert.equal(drawnInCode({ files: [{ path: 'a.html', text: '<div class="fx-popover" data-for="notes-tip"></div>' }], maps: byId }).length, 1);
});

/* ------------------------------------------------------------------ 2. an asset type without its map */

test('PASSES: every registered asset type has its map in the map of maps', () => {
  const { maps } = createFrameworkMaps({ assetTypes, tokens });
  assert.deepEqual(assetTypeMapErrors({ maps, assetTypes, tokens }), []);
});

test('MUST FAIL: an asset type added to the registry without its map', () => {
  const { maps } = createFrameworkMaps({ assetTypes, tokens });
  const added = { ...assetTypes, 'future-widget': { label: 'Future widget' } };
  // the map of maps a build ships was made before the type was added
  const r = checkAssetMapRules({ files: [], maps, assetTypes: added, tokens });
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, ['asset type "future-widget" has no map in the map of maps']);
  // adopting the registry gives it its map, and the check passes again
  const again = createFrameworkMaps({ assetTypes: added, tokens });
  assert.deepEqual(checkAssetMapRules({ files: [], maps: again.maps, assetTypes: added, tokens }).problems, []);
});

test('MUST FAIL: a map of maps that lost a map the rule names, or holds a ref to nothing', () => {
  const { maps } = createFrameworkMaps({ assetTypes, tokens });
  const mom = maps.mapOfMaps();
  const lost = assetTypeMapErrors({ maps, mapOfMaps: { ...mom, maps: mom.maps.filter((m) => m.id !== 'dialog') }, assetTypes, tokens });
  assert.ok(lost.includes('the map of maps has no dialog map'));
  assert.ok(lost.includes('asset type "dialog" has no map in the map of maps'));
  maps.register({ map: 'page', id: 'x.home', label: 'X', owner: 'app:x', holds: ['dialog:x.gone'] });
  assert.deepEqual(assetTypeMapErrors({ maps, assetTypes, tokens }), ['page:x.home: holds "dialog:x.gone", which is not in any map']);
  assert.equal(checkAssetMapRules({ files: [] }).ok, false);
});

/* ------------------------------------------------------------------ 3. the real console */

/**
 * What the new console still draws in code: `<file> | <kind> | <signal>` → how many times. This list only comes
 * down: a piece is taken off it by registering its asset (console-assets.mjs), never added to. Anything drawn in
 * code that is not here fails the build.
 */
const STILL_IN_CODE = {
  // the skin preview's sample badge ("12")
  'apps/devconsole/main.mjs | badge | class fx-badge': 1,
  // the drop-down under a menu bar: the app menu's, and the skin preview's sample menu
  'apps/devconsole/main.mjs | popup | class fx-popover': 2,
};

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.name === 'node_modules' || d.name === 'dist' || d.name.startsWith('.') ? []
  : d.isDirectory() ? walk(join(dir, d.name)) : [join(dir, d.name)]));
const realFiles = () => [...walk(join(repo, 'apps', 'devconsole')), ...readdirSync(join(fw, 'core')).filter((f) => f.startsWith('amberx-')).map((f) => join(fw, 'core', f))]
  .filter(isDrawingFile).map((p) => ({ path: relative(repo, p).split('\\').join('/'), text: readFileSync(p, 'utf8') }));
const realMaps = () => {
  const assets = readdirSync(join(fw, 'assets'), { withFileTypes: true }).filter((d) => d.isDirectory())
    .flatMap((d) => readdirSync(join(fw, 'assets', d.name)).filter((f) => f.endsWith('.json')).map((f) => read(join(fw, 'assets', d.name, f))));
  const { maps, problems } = createFrameworkMaps({ assetTypes, tokens, assets });
  assert.deepEqual(problems, []);
  assert.deepEqual(registerConsoleAssets(maps).problems, []);
  assert.deepEqual(registerNotifyLooks(maps).problems, []);
  return maps;
};

const real = checkAssetMapRules({ files: realFiles(), maps: realMaps(), assetTypes, tokens });
if (process.argv.includes('--list')) {
  for (const p of real.problems) console.log(p);
  console.log(`${real.findings.length} drawn in code, ${real.maps.length} map problem(s)`);
  process.exit(0);
}

test('the real console: the drawing code was read', () => {
  const files = realFiles();
  assert.ok(files.some((f) => f.path === 'apps/devconsole/main.mjs'));
  assert.ok(files.some((f) => f.path === 'apps/devconsole/index.html'));
  assert.ok(files.every((f) => !/\.test\./.test(f.path)));
});

test('the real console: every asset type has its map, the map of maps is sound', () => assert.deepEqual(real.maps, []));

test('the real console: nothing new is drawn in code (what is left is listed, and only comes down)', () => {
  const now = {};
  for (const f of real.findings) { const key = `${f.file} | ${f.kind} | ${f.signal}`; now[key] = (now[key] ?? 0) + 1; }
  const fresh = real.findings.filter((f) => (now[`${f.file} | ${f.kind} | ${f.signal}`] ?? 0) > (STILL_IN_CODE[`${f.file} | ${f.kind} | ${f.signal}`] ?? 0));
  assert.deepEqual(fresh.map((f) => f.problem), [], 'drawn in code instead of as a mapped asset');
  for (const [key, count] of Object.entries(STILL_IN_CODE)) {
    assert.equal(now[key] ?? 0, count, `${key}: ${now[key] ?? 0} left, the list says ${count}: lower the number in STILL_IN_CODE (or take the line out at 0)`);
  }
});

test('the real console: what it draws is found through its mapped assets', () => {
  // the console's dialog, toast, icons and window are drawn in main.mjs and pass only because console-assets maps them
  const { maps } = createFrameworkMaps({ assetTypes, tokens });
  const unmapped = drawnInCode({ files: realFiles(), maps });
  const kinds = new Set(unmapped.map((f) => f.kind));
  for (const kind of ['dialog', 'popup', 'icon', 'page', 'settings-page', 'menu', 'nav-menu', 'badge']) assert.ok(kinds.has(kind), `${kind} is drawn by the console`);
  assert.ok(unmapped.length > real.findings.length);
});

console.log(`asset-map-rules: ${n} passed`);
