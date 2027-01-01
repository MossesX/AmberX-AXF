/**
 * icon-pack@1, grown: reading, drawing, loading and the packs' check.
 *
 *   npx -y tsx framework/core/icon-pack.test.ts
 *
 * The packs in framework/assets/icon-pack are filled by other steps; the check runs on them in CI
 * (`node framework/spec/check-icon-packs.mjs`). Here the same check runs on packs this test makes itself.
 *
 * Fails when:
 *   - a pack of before (one path per icon, 12 icons) no longer reads or draws as it did
 *   - a grown pack is refused by the rules of before (the asset validator every app still runs)
 *   - a pack that misses a name, carries a color of its own or has no license passes the check
 *   - a pack with two parts, filled shapes and glow does not draw at small and large size, in light and dark, in the
 *     theme's colors, or draws any color that is not the theme's
 *   - a pack is fetched before one of its icons is asked for, or more than once
 *   - the check's lists differ from the ones the drawer reads
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time; the framework has no @types/node
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ICON_NAMES, ICON_NAMES_FIRST } from './icon-names';
import {
  ICON_COLORS, ICON_LICENSES, ICON_LOOKS, ICON_OPACITIES, ICON_PACK_LIMITS, ICON_PARTS, ICON_STYLES, IconPackError, createIconLoader, drawIcon, iconColor, iconPackNames, readIconPack, type IconTheme,
} from './icon-pack';
import { iconPackErrors, normalizeIconPack } from './engines/brand-rules.mjs';

/* eslint-disable @typescript-eslint/no-explicit-any */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const readJson = (p: string): any => JSON.parse(readFileSync(resolve(ROOT, p), 'utf8'));

async function main() {
// the packs' check is a plain .mjs file outside framework/core: loaded by its place in the repo
const checkFile: any = await import(/* @vite-ignore */ pathToFileURL(resolve(ROOT, 'framework/spec/check-icon-packs.mjs')).href);
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const problems = (asset: unknown): string[] => checkFile.iconPackProblems(asset, ICON_NAMES);

/* ------------------------------------------------------------------ a pack this test makes: two parts, filled shapes, glow */

const MIT = 'MIT License. Permission is hereby granted, free of charge, to any person obtaining a copy of this software, to deal in the Software without restriction.';
function made(change: (data: any) => void = () => {}, id = 'test-neon'): any {
  const glyphs: Record<string, unknown> = {};
  ICON_NAMES.forEach((name, i) => {
    const x = 3 + (i % 5);
    glyphs[name] = {
      d: `M${x} 4h12v16H${x}z`,
      parts: [
        { d: 'M2 2h20v20H2z', part: 'second', fill: true, opacity: 'tint' },
        { d: `M${x} 4h12v16H${x}z`, part: 'main' },
        { d: 'M9 9h6v6H9z', part: 'main', fill: true, line: true },
        { d: 'M12 2v20', part: 'edge' },
      ],
    };
  });
  const data = {
    style: 'duotone', grid: 24, stroke: 2, linecap: 'round', fallback: 'none', look: 'neon',
    colors: { main: 'text', second: 'accent', glow: 'info', edge: 'border' },
    glow: { blur: 1.5, auto: true, opacity: 'muted' },
    tokens: { stroke: true, corners: true },
    license: { set: 'Test set', name: 'MIT', source: 'https://example.com/icons', text: MIT },
    glyphs,
  };
  change(data);
  return { $axf: 'asset@1', type: 'icon-pack', id, name: 'Test neon', version: '1.0.0', data };
}

/** A pack as they were before the list: 12 icons, one path each, no parts, no license (the shapes of amberx-outline). */
const TODAY: Record<string, string> = {
  home: 'M3 11 12 3l9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z', settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 2v3M12 19v3M2 12h3M19 12h3', search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',
  bell: 'M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0', star: 'm12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z', check: 'M20 6 9 17l-5-5', x: 'M18 6 6 18M6 6l12 12',
  plus: 'M12 5v14M5 12h14', menu: 'M3 6h18M3 12h18M3 18h18', grid: 'M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z', layers: 'M12 2 2 7l10 5 10-5zM2 17l10 5 10-5M2 12l10 5 10-5', package: 'M21 16V8l-9-5-9 5v8l9 5zM3.3 7 12 12l8.7-5M12 22V12',
};
const today = (style = 'outline', id = 'test-today'): any => ({
  $axf: 'asset@1', type: 'icon-pack', id, name: 'A pack of today', version: '1.0.0',
  data: { style, grid: 24, stroke: 1.75, linecap: 'round', fallback: 'framework', glyphs: Object.fromEntries(Object.entries(TODAY).map(([name, d]) => [name, { d }])) },
});

/* ------------------------------------------------------------------ the check, on packs made here */

check('a full pack with parts, fills, glow and a license passes the check', problems(made()).length === 0, problems(made()));
const short = made((d) => { delete d.glyphs.pipeline; delete d.glyphs['dock-edit']; });
check('a pack that misses a name fails, and the names are said', problems(short).length === 1 && problems(short)[0].includes('misses 2 of') && problems(short)[0].includes('pipeline') && problems(short)[0].includes('dock-edit'), problems(short));
check('a pack of before (12 icons) fails: it misses the rest', same(Object.keys(TODAY), [...ICON_NAMES_FIRST]) && problems(today()).some((p: string) => p.includes(`misses ${ICON_NAMES.length - 12} of the ${ICON_NAMES.length} names`)) && problems(today()).some((p: string) => p.includes('no license')), problems(today()));

const colored: Array<[string, (d: any) => void]> = [
  ['a fill color on a part', (d) => { d.glyphs.home.parts[0].fill = '#ff0000'; }],
  ['a stroke color on a part', (d) => { d.glyphs.home.parts[1].stroke = 'red'; }],
  ['a color field on an icon', (d) => { d.glyphs.star.color = 'rgb(1,2,3)'; }],
  ['a style on a part', (d) => { d.glyphs.star.parts[0].style = 'fill:blue'; }],
  ['a color instead of a theme color for a part', (d) => { d.colors.main = '#112233'; }],
  ['a color name for a part', (d) => { d.colors.glow = 'hotpink'; }],
  ['a number of its own for transparency', (d) => { d.glyphs.home.parts[0].opacity = 0.3; }],
  ['a gradient brought in', (d) => { d.gradient = 'linear-gradient(red, blue)'; }],
  ['a hex hidden in a tag', (d) => { d.tags = ['#abc']; }],
  ['a color on an icon of before', (d) => { d.glyphs.bell = { d: 'M1 1h2', fill: 'currentColor' }; }],
];
for (const [what, change] of colored) check(`no color of its own: ${what} fails the check`, problems(made(change)).length > 0);
check('…and the check says where', problems(made((d) => { d.glyphs.home.parts[1].stroke = 'red'; })).some((p: string) => p.includes('icon "home", part 2') && p.includes('"stroke"')));

check('a pack with no license fails', problems(made((d) => { delete d.license; })).some((p: string) => p.includes('no license')));
for (const field of ['set', 'name', 'source', 'text']) check(`a license without its ${field} fails`, problems(made((d) => { delete d.license[field]; })).some((p: string) => p.includes(`"${field}"`)), problems(made((d) => { delete d.license[field]; })));
check('a license that does not let it ship fails', problems(made((d) => { d.license.name = 'GPL-3.0'; })).length === 1 && problems(made((d) => { d.license.name = 'CC-BY-NC-4.0'; })).length === 1);
check('MIT, ISC, Apache and CC0 pass; a pack drawn from nothing needs no source', ['MIT', 'ISC', 'Apache-2.0', 'CC0-1.0'].every((name) => problems(made((d) => { d.license.name = name; })).length === 0) && problems(made((d) => { d.license = { set: 'Drawn for AmberX', name: 'own', text: 'Drawn for AmberX AXF by its builds; no outside set was used.' }; })).length === 0);
check('a path that is not a path fails', problems(made((d) => { d.glyphs.home.parts[0].d = 'M0 0"/><script>'; })).length > 0 && problems(made((d) => { d.glyphs.home.d = ''; })).length > 0);
check('too many parts fail', problems(made((d) => { d.glyphs.home.parts = Array.from({ length: ICON_PACK_LIMITS.parts + 1 }, () => ({ d: 'M1 1h2' })); })).some((p: string) => p.includes('at most')));

// the whole check, over a folder of packs made here
const dir = mkdtempSync(join(tmpdir(), 'axf-icon-packs-'));
try {
  writeFileSync(join(dir, 'test-neon.json'), JSON.stringify(made()));
  writeFileSync(join(dir, 'test-short.json'), JSON.stringify({ ...short, id: 'test-short' }));
  const all = checkFile.checkIconPacks({ dir });
  check('the check over a folder: the full pack passes, the short one fails, the run fails', !all.ok && all.packs.length === 2 && all.packs.find((p: any) => p.id === 'test-neon').problems.length === 0 && all.packs.find((p: any) => p.id === 'test-short').problems.length === 1, all);
  const one = checkFile.checkIconPacks({ dir, only: ['test-neon'] });
  check('…and one pack can be checked by itself', one.ok && one.packs.length === 1 && one.names.length === ICON_NAMES.length);
  check('a pack asked for that is not there fails the run', !checkFile.checkIconPacks({ dir, only: ['nope'] }).ok);
  writeFileSync(join(dir, 'other-name.json'), JSON.stringify(made()));
  check('a pack whose id is not its file name fails', checkFile.checkIconPacks({ dir, only: ['other-name'] }).packs[0].problems.some((p: string) => p.includes('file name')));
} finally { rmSync(dir, { recursive: true, force: true }); }

check('the check and the drawer read the same lists', same(checkFile.ICON_STYLES, ICON_STYLES) && same(checkFile.ICON_LOOKS, ICON_LOOKS) && same(checkFile.ICON_PARTS, ICON_PARTS) && same(checkFile.ICON_COLORS, ICON_COLORS) && same(checkFile.ICON_OPACITIES, ICON_OPACITIES) && same(checkFile.ICON_LICENSES, ICON_LICENSES) && same(checkFile.ICON_PACK_LIMITS, ICON_PACK_LIMITS));

/* ------------------------------------------------------------------ packs of before still read */

for (const style of ['outline', 'filled', 'duotone', 'sharp', 'rounded']) {
  const asset = today(style);
  const pack = readIconPack(asset);
  const old = normalizeIconPack(asset.data);
  check(`a ${style} pack of today reads: id, style, grid, line width, all 12 icons`, pack.id === 'test-today' && pack.style === old.style && pack.grid === old.grid && pack.stroke === old.stroke && pack.linecap === old.linecap && same(iconPackNames(pack), Object.keys(old.glyphs)) && iconPackNames(pack).length === 12);
  check(`…and every one of them draws`, iconPackNames(pack).every((n) => (drawIcon(pack, n, { size: 16 }) ?? '').startsWith('<svg ')));
}
// whatever is in the real folder right now (packs of today, or packs other steps have filled) reads and draws too
const packDir = resolve(ROOT, 'framework/assets/icon-pack');
for (const f of readdirSync(packDir).filter((x) => x.endsWith('.json'))) {
  const pack = readIconPack(readJson(`framework/assets/icon-pack/${f}`));
  const names = iconPackNames(pack);
  check(`${f}: reads, and every icon it has draws`, pack.id === f.replace(/\.json$/, '') && names.length >= 12 && ICON_NAMES_FIRST.every((n) => names.includes(n)) && names.every((n) => (drawIcon(pack, n, { size: 16 }) ?? '').startsWith('<svg ')));
}
const outline = readIconPack(today());
const oldDuo = readIconPack({ id: 'old-duo', data: { style: 'duotone', grid: 24, glyphs: { home: { d: 'M3 3h18v18H3z', secondary: 'M1 1h22v22H1z' }, dot: { d: 'M5 5h2v2H5z', fill: true }, bare: 'M1 1h5' } } });
check('a two-tone icon of before: its soft second shape under its line', same(oldDuo.glyphs.home.map((s) => [s.part, s.fill, s.opacity]), [['second', true, 'tint'], ['main', false, '']]) && oldDuo.look === 'two-tone');
check('an icon of before that asked for a fill is filled; a bare path is a line', oldDuo.glyphs.dot[0].fill && !oldDuo.glyphs.dot[0].line && oldDuo.glyphs.bare[0].line);
const oldFilled = readIconPack({ data: { style: 'filled', grid: 24, glyphs: { search: { d: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3' } } } });
check('a filled pack of before fills closed shapes and keeps open lines as lines', same(oldFilled.glyphs.search.map((s) => [s.fill, s.line]), [[true, false], [false, true]]));
check('a grown pack still passes the rules of before, and a reader of before draws its main shape', iconPackErrors(made().data).length === 0 && Object.keys(normalizeIconPack(made().data).glyphs).length === ICON_NAMES.length);
check('what cannot be read is left out, never thrown', iconPackNames(readIconPack(null)).length === 0 && iconPackNames(readIconPack({ data: { glyphs: { 'Bad Name': 'M1 1', ok: 'M1 1h2', evil: 'M1 1"/><script>' } } })).join() === 'ok');

/* ------------------------------------------------------------------ drawing: small and large, light and dark, the theme's colors */

const pack = readIconPack(made());
const light = readJson('framework/assets/color-theme/fresh-light.json').data;
const dark = readJson('framework/assets/color-theme/fresh-dark.json').data;
check('the two themes are a light and a dark one', light.scheme === 'light' && dark.scheme === 'dark' && light.tokens.text !== dark.tokens.text);
const opacity = { disabled: 0.38, muted: 0.62, hover: 0.08, tint: 0.14, scrim: 0.5, glass: 0.72 };
/** every color written in a drawing */
const colorsIn = (svg: string): string[] => [...svg.matchAll(/(?:fill|stroke)="([^"]+)"/g)].map((m) => m[1]).filter((c) => c !== 'none');

for (const [scheme, theme] of [['light', light], ['dark', dark]] as const) {
  const t: IconTheme = { colors: theme.tokens, opacity };
  for (const size of [16, 96]) {
    const svg = drawIcon(pack, 'pipeline', { size, theme: t })!;
    const at = `${scheme}, ${size}px`;
    check(`${at}: the icon draws at that size, on the pack's grid`, svg.startsWith('<svg ') && svg.includes(`width="${size}" height="${size}"`) && svg.includes('viewBox="0 0 24 24"'), svg);
    check(`${at}: main, second, glow and edge are the theme's text, accent, info and border`, [theme.tokens.text, theme.tokens.accent, theme.tokens.info, theme.tokens.border].every((c: string) => svg.includes(`"${c}"`)), svg);
    check(`${at}: no color that is not the theme's`, colorsIn(svg).every((c) => Object.values(theme.tokens).includes(c)), colorsIn(svg));
    check(`${at}: two parts and filled shapes: the soft second shape filled, a line, a filled and outlined shape`, svg.includes(`<path d="M2 2h20v20H2z" fill="${theme.tokens.accent}" opacity="0.14"/>`) && new RegExp(`fill="none" stroke="${theme.tokens.text}" stroke-width="2"`).test(svg) && new RegExp(`d="M9 9h6v6H9z" fill="${theme.tokens.text}" stroke="${theme.tokens.text}"`).test(svg), svg);
    check(`${at}: the glow is drawn under the icon, blurred, in the glow color`, /<filter id="fxi-test-neon-pipeline"[^>]*><feGaussianBlur stdDeviation="1.5"\/>/.test(svg) && new RegExp(`stroke="${theme.tokens.info}"[^>]*opacity="0.62" filter="url\\(#fxi-test-neon-pipeline\\)"`).test(svg) && svg.indexOf('filter="url(') < svg.indexOf(`fill="${theme.tokens.accent}"`), svg);
  }
}
const small = drawIcon(pack, 'pipeline', { size: 16, theme: { colors: light.tokens, opacity } })!;
const large = drawIcon(pack, 'pipeline', { size: 96, theme: { colors: light.tokens, opacity } })!;
check('small and large are the same drawing, only the size differs', small.replace(/width="16" height="16"/, '') === large.replace(/width="96" height="96"/, ''));
check('light and dark differ only in their colors', small !== drawIcon(pack, 'pipeline', { size: 16, theme: { colors: dark.tokens, opacity } }));

const live = drawIcon(pack, 'pipeline')!;
check('with no theme given the colors are the page\'s live theme tokens', same([...new Set(colorsIn(live))].sort(), ['var(--fx-accent)', 'var(--fx-border)', 'var(--fx-info)', 'var(--fx-text)']) && live.includes('opacity="var(--fx-opacity-tint)"') && live.includes('opacity="var(--fx-opacity-muted)"'), colorsIn(live));
check('…with no fallback colors and no size of its own (it follows the text size)', !/var\([^)]*,/.test(live) && live.includes('width="1em" height="1em"') && !/#[0-9a-f]{3,8}/i.test(live.replace(/url\(#[^)]*\)/g, '')));
check('a one-color pack follows the text around it', iconColor(outline, 'main') === 'currentColor' && iconColor(outline, 'main', { colors: dark.tokens }) === dark.tokens.text && iconColor(outline, 'main', { colors: { ...dark.tokens, current: dark.tokens.accentText } }) === dark.tokens.accentText);
check('a token with two words is the theme\'s own variable', iconColor(readIconPack(made((d) => { d.colors.main = 'accentText'; })), 'main') === 'var(--fx-accent-text)');
check('a theme value that is not a color never reaches the drawing', iconColor(pack, 'main', { colors: { text: '"/><script>alert(1)</script>' } }) === 'var(--fx-text)');

check('a name the pack does not draw is null, never another icon', drawIcon(pack, 'not-in-the-pack') === null && drawIcon(readIconPack(short), 'pipeline') === null && drawIcon(pack, 'constructor') === null);
check('the line width is the theme\'s where the pack allows it', drawIcon(pack, 'home', { stroke: 1 })!.includes('stroke-width="1"') && drawIcon(readIconPack(made((d) => { d.tokens.stroke = false; })), 'home', { stroke: 1 })!.includes('stroke-width="2"'));
check('corner softness is the theme\'s where the pack allows it', drawIcon(pack, 'home', { soft: false })!.includes('stroke-linejoin="miter"') && drawIcon(pack, 'home', { soft: true })!.includes('stroke-linejoin="round"') && !drawIcon(readIconPack(made((d) => { d.tokens.corners = false; })), 'home', { soft: false })!.includes('miter'));
check('a sharp pack keeps its corners unless it says otherwise', drawIcon(readIconPack(made((d) => { d.style = 'sharp'; delete d.tokens; })), 'home', { soft: true })!.includes('stroke-linejoin="miter"'));
const sticker = readIconPack(made((d) => { d.look = 'sticker'; d.glow = { auto: false }; d.edge = { width: 1.5, auto: true }; }));
const stuck = drawIcon(sticker, 'home', { size: 48 })!;
check('a sticker pack draws its rim under the icon, in the edge color, and no glow', /stroke="var\(--fx-border\)" stroke-width="5"/.test(stuck) && stuck.indexOf('stroke-width="5"') < stuck.indexOf('var(--fx-accent)') && !stuck.includes('<filter'));
check('a title is said by a screen reader; without one the icon is decoration', drawIcon(pack, 'home', { title: 'Home & "more"' })!.includes('role="img" aria-label="Home &amp; &quot;more&quot;"') && drawIcon(pack, 'home')!.includes('aria-hidden="true"'));
check('an icon says its name and pack', live.includes('data-icon="pipeline"') && live.includes('data-icon-pack="test-neon"') && live.includes('class="fx-icon fx-icon--pack"'));
check('every name of the list draws', ICON_NAMES.every((n) => drawIcon(pack, n, { size: 24 })) && ICON_NAMES_FIRST.every((n) => drawIcon(pack, n)));
check('a pack handed in as it was fetched draws the same', drawIcon(made(), 'home', { size: 20 }) === drawIcon(pack, 'home', { size: 20 }));

/* ------------------------------------------------------------------ loading: only when first needed, once */

const asked: string[] = [];
const files: Record<string, unknown> = { 'test-neon': made(), 'test-line': today('outline', 'test-line'), 'not-a-pack': { hello: 1 } };
let down = false;
const loader = createIconLoader({
  fetchPack: async (id) => {
    asked.push(id);
    await new Promise((r) => setTimeout(r, 5));
    if (down) throw new Error('offline');
    if (!files[id]) throw new IconPackError('not_found', `no pack ${id}`);
    return files[id];
  },
});
check('making the loader fetches nothing', asked.length === 0 && loader.fetched().length === 0 && loader.peek('test-neon') === null && loader.drawNow('test-neon', 'home') === null);
const [a, b, c] = await Promise.all([loader.draw('test-neon', 'home', { size: 16 }), loader.draw('test-neon', 'star', { size: 16 }), loader.pack('test-neon')]);
check('the first icon asked of a pack fetches it, once, however many ask at the same time', same(asked, ['test-neon']) && a!.includes('data-icon="home"') && b!.includes('data-icon="star"') && c.id === 'test-neon');
check('the other packs are still not fetched', loader.peek('test-line') === null && same(loader.fetched(), ['test-neon']));
await loader.draw('test-neon', 'trash');
check('later icons of that pack fetch nothing', same(asked, ['test-neon']) && loader.drawNow('test-neon', 'trash', { size: 16 })!.startsWith('<svg '));
check('switching packs fetches the new one when its first icon is asked for', (await loader.draw('test-line', 'home'))!.includes('data-icon-pack="test-line"') && same(asked, ['test-neon', 'test-line']));
check('an icon the loaded pack lacks is null, with no other pack fetched', (await loader.draw('test-line', 'pipeline')) === null && asked.length === 2);
const refused = async (p: Promise<unknown>): Promise<string> => p.then(() => '', (e) => (e instanceof IconPackError ? e.code : String(e?.message ?? e)));
check('an id that is not a pack\'s is refused before any fetch', (await refused(loader.pack('../../etc/passwd'))) === 'bad_id' && (await refused(loader.pack(''))) === 'bad_id' && asked.length === 2);
check('a file that is not a pack says so', (await refused(loader.pack('not-a-pack'))) === 'not_a_pack' && (await refused(loader.pack('gone-pack'))) === 'not_found');
down = true;
const before2 = asked.length;
check('a fetch that failed is said', (await refused(loader.draw('test-late', 'home'))) === 'offline');
down = false;
files['test-late'] = made(undefined, 'test-late');
check('…and tried again the next time the icon is asked for', (await loader.draw('test-late', 'home'))!.startsWith('<svg ') && asked.length === before2 + 2);
loader.forget('test-neon');
await loader.draw('test-neon', 'home');
check('a forgotten pack is fetched again when next needed', asked.filter((id) => id === 'test-neon').length === 2);

// the default fetch: one file per pack, from where the packs are served
const realFetch = globalThis.fetch;
const urls: string[] = [];
globalThis.fetch = (async (url: any) => { urls.push(String(url)); return String(url).endsWith('/test-neon.json') ? { ok: true, status: 200, json: async () => made() } : { ok: false, status: 404, json: async () => ({}) }; }) as any;
try {
  const web = createIconLoader({ base: '/axf/assets/icon-pack/' });
  check('the page\'s loader fetches no file until an icon is asked for', urls.length === 0);
  await web.draw('test-neon', 'home');
  await web.draw('test-neon', 'star');
  check('…then one file for the pack, once', same(urls, ['/axf/assets/icon-pack/test-neon.json']));
  check('a pack that is not served says so', (await refused(web.pack('test-none'))) === 'not_found');
} finally { globalThis.fetch = realFetch; }

console.log(`icon-pack: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
