/**
 * The skins library's check (ai.amberx.axf.skins, framework/libs/skins/library.json; desk-skin@1):
 *
 *   the library     a name, a version, a description file; every preset ships whole (the skin, both colour themes, its
 *                   style theme) and the apps' preset list is the library's
 *   every preset    sets every part of the desktop or marks it "framework", every value on its list; the title bar,
 *                   menu bar, status bar and the phone's tab bar read at WCAG AA on its light and its dark side, the
 *                   window buttons at 3:1; a window button on a phone is never under a finger's 44 px; and it is
 *                   really different from every other preset
 *   put on          the compiled look of every preset carries every part's token and attribute, on both sides, and
 *                   the phone app's values are plain on both sides
 *   the desktop     its stylesheet reads only tokens the parts set and only choices on their lists, and has no rule
 *                   for one skin
 *   every app       every app and plugin on the desktop wears the skin through the tokens only: a colour, size or font
 *                   of its own fails, named by file and line (framework/cli/check-theme.mjs on their sources)
 *
 *   npx -y tsx framework/spec/check-skins-library.mts
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookCss, shellLook, skinShips, type LookAssets } from '../core/amberx-look';
import { DESK_SKIN_ATTRS, DESK_SKIN_PARTS, DESK_SKIN_VARS, DESK_WALLS, DESK_WALL_SIDE, DESK_WALL_STYLES, deskSkinDistance, deskSkinProblems } from '../core/engines/desk-skin.mjs';
import { SKIN_FONTS, fontFaceCss, fontsOf } from '../core/amberx-look';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FW = join(ROOT, 'framework');
const readJson = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
const assetFile = (type: string, id: string) => join(FW, 'assets', type, `${id}.json`);
const assets: LookAssets = (type, id) => (id && existsSync(assetFile(type, id)) ? readJson(assetFile(type, id)) : null);

let failed = 0;
let passed = 0;
function check(what: string, ok: boolean, detail?: unknown) {
  if (ok) { passed += 1; return; }
  failed += 1;
  console.log(`FAIL ${what}${detail === undefined ? '' : `\n     ${Array.isArray(detail) ? detail.join('\n     ') : String(detail)}`}`);
}

/* ---------------- the library ---------------- */
const libDir = join(FW, 'libs', 'skins');
const lib = readJson(join(libDir, 'library.json'));
check('the library has its id, a name, a version and a description', lib.$axf === 'library@1' && lib.id === 'ai.amberx.axf.skins' && typeof lib.name === 'string' && /^\d+\.\d+\.\d+$/.test(lib.version) && String(lib.description).length > 80);
check('the library has its description file (README.md) and its web entry (index.ts)', existsSync(join(libDir, 'README.md')) && existsSync(join(libDir, 'index.ts')));
check('the library lists its settings or says why it has none', Array.isArray(lib.settings) && (lib.settings.length > 0 || String(lib.settingsNone ?? '').length > 20));
const presets: string[] = lib.skins?.presets ?? [];
check('the library names its presets, at least ten, no id twice', presets.length >= 10 && new Set(presets).size === presets.length, presets.join(', '));
check('the skins live in one place, the asset files (no second copy)', lib.skins?.dir === 'framework/assets/skin' && !readdirSync(libDir).some((f) => f.endsWith('.json') && f !== 'library.json'));
check('every part the library lists is a part the engine sets, in the same order', JSON.stringify((lib.parts ?? []).map((p: { id: string }) => p.id)) === JSON.stringify(DESK_SKIN_PARTS.map((p) => p.id)));
for (const [k, f] of Object.entries(lib.engines ?? {})) check(`the library's ${k} is where it says (${f})`, existsSync(join(ROOT, String(f))));
const settingsSrc = readFileSync(join(FW, 'core', 'amberx-settings.ts'), 'utf8');
check('the apps\' preset list is the library\'s (framework/core/amberx-settings.ts reads it, lists none of its own)', /from '\.\.\/libs\/skins\/library\.json'/.test(settingsSrc) && /PRESET_SKINS[^=]*=\s*Object\.freeze\(\[\.\.\.skinsLibrary\.skins\.presets\]\.filter\(\(id\) => !\(skinsLibrary\.skins\.declined as string\[\]\)\.includes\(id\)\)\)/.test(settingsSrc));
check('the starter ships whole', skinShips(assets, lib.skins?.starter));

/* ---------------- every preset ---------------- */
const px = (v: string, vars: Record<string, string>): number => {
  let s = v;
  for (let i = 0; i < 8 && /var\(/.test(s); i += 1) s = s.replace(/var\((--fx-[a-z0-9-]+)\)/g, (_, n) => vars[n] ?? 'NaN');
  const plain = /^\s*([\d.]+)px\s*$/.exec(s);
  if (plain) return Number(plain[1]);
  const m = /^\s*calc\(\s*([\d.]+)px\s*\*\s*([\d.]+)\s*\)\s*$/.exec(s);
  return m ? Number(m[1]) * Number(m[2]) : NaN;
};
const shipped: Array<{ id: string; data: Record<string, unknown> }> = [];
for (const id of presets) {
  const skin = assets('skin', id);
  check(`${id}: ships whole (the skin, both colour themes, its style theme)`, skinShips(assets, id));
  if (!skin) continue;
  shipped.push(skin as never);
  const look = shellLook(assets, null, id);
  const themes = { light: assets('color-theme', look.themes.light), dark: assets('color-theme', look.themes.dark) };
  const all = { ...look.vars.base, ...look.vars.light };
  const buttonHeightPx = px(all['--fx-size-button-height'] ?? '', all);
  check(`${id}: a button's height under its scale can be worked out (for a finger's size)`, Number.isFinite(buttonHeightPx), all['--fx-size-button-height']);
  const problems = deskSkinProblems(skin as never, { themes: themes as never, buttonHeightPx, strict: true });
  check(`${id}: sets every part (or marks it the framework's), every value on its list, readable light and dark, finger-sized on a phone`, problems.length === 0, problems);
  check(`${id}: brings its own wallpaper for light and dark`, (skin.data as { desktop?: { wallpaper?: unknown } }).desktop?.wallpaper !== 'framework');
  // put on: every part's token on both sides, every attribute on the root, the phone app's values plain
  const css = lookCss(look);
  const missing = DESK_SKIN_VARS.filter((v) => !css.includes(`${v}: `));
  check(`${id}: its compiled look carries every part's token`, missing.length === 0, missing.join(', '));
  check(`${id}: its compiled look stamps every part's attribute`, DESK_SKIN_ATTRS.every((a) => typeof look.attrs[a] === 'string'), DESK_SKIN_ATTRS.filter((a) => !(a in look.attrs)).join(', '));
  for (const side of ['light', 'dark'] as const) {
    const p = look.phone[side];
    check(`${id}: ${side}: the phone app gets its tab bar's colours as plain values`, /^(#|rgb)/.test(p['--fx-surface'] ?? '') && /^(#|rgb)/.test(p['--fx-text'] ?? ''), JSON.stringify(p));
  }
}
// really different: every preset differs from every other in a good part of its fields
const fields = DESK_SKIN_PARTS.reduce((n, p) => n + Object.keys(p.fields).length, 0);
const MIN_APART = Math.ceil(fields / 4);
const close: string[] = [];
for (let i = 0; i < shipped.length; i += 1) for (let j = i + 1; j < shipped.length; j += 1) {
  const d = deskSkinDistance(shipped[i] as never, shipped[j] as never);
  if (d < MIN_APART) close.push(`${shipped[i]!.id} and ${shipped[j]!.id} differ in ${d} of ${fields} fields (at least ${MIN_APART})`);
}
check('every preset is really different from every other in the desktop\'s parts', close.length === 0, close);
check('every preset differs from the framework\'s own', shipped.every((s) => deskSkinDistance(s as never, null) >= MIN_APART), shipped.map((s) => `${s.id}: ${deskSkinDistance(s as never, null)}`).join(', '));

/* ---------------- the check itself catches what it should ---------------- */
{
  const light = { data: { tokens: { surface: '#ffffff', surface2: '#f4f4f4', bg: '#fafafa', text: '#111111', muted: '#666666', accent: '#ffff00', accentText: '#ffffff' } } };
  const dark = { data: { tokens: { surface: '#111111', surface2: '#1a1a1a', bg: '#000000', text: '#f4f4f4', muted: '#999999', accent: '#3355ff', accentText: '#ffffff' } } };
  const half = { id: 'probe', data: { desktop: { titlebar: { height: 'huge' }, buttons: 'framework' } } };
  const p1 = deskSkinProblems(half as never, { strict: true });
  check('the check names a part that is not set, a field that is not set and a value not on its list', p1.some((x) => /frame.*not set/.test(x)) && p1.some((x) => /titlebar\.fill is not set/.test(x)) && p1.some((x) => /"huge"/.test(x)), p1);
  const yellow = { id: 'probe', data: { desktop: { titlebar: { fill: 'accent' } } } };
  const p2 = deskSkinProblems(yellow as never, { themes: { light, dark } as never });
  check('the check fails white words on a yellow title bar, on the light side only', p2.some((x) => /light: the title bar name reads/.test(x)) && !p2.some((x) => /dark: the title bar name/.test(x)), p2);
  check('the check fails a window button under a finger\'s size', deskSkinProblems(null, { buttonHeightPx: 20 }).some((x) => /under a finger/.test(x)));
  check('a skin that sets no parts wears the framework\'s own, all of them', deskSkinDistance(null, { data: {} } as never) === 0);
}

/* ---------------- wallpapers, groups, the fonts that ship ---------------- */
check('every wallpaper on the list is drawn, from tokens only', DESK_WALL_STYLES.every((w) => typeof (DESK_WALLS as Record<string, string>)[w] === 'string' && !/#[0-9a-f]{3,6}\b|\b\d+(?:\.\d+)?(?:px|rem|em)\b|rgba?\(/i.test((DESK_WALLS as Record<string, string>)[w]!)), DESK_WALL_STYLES.filter((w) => !(DESK_WALLS as Record<string, string>)[w]).join(', '));
const groups = lib.skins?.groups ?? {};
const grouped = [...(groups.professional ?? []), ...(groups.fun ?? [])];
check('every preset is in one group, Professional or Fun, and no group names a skin that is not a preset', presets.every((id) => grouped.filter((g: string) => g === id).length === 1) && grouped.every((id: string) => presets.includes(id)), presets.filter((id) => !grouped.includes(id)).join(', '));
const declined: string[] = lib.skins?.declined ?? [];
check('a skin Brett turned down is offered nowhere (not a preset of the apps)', declined.every((id) => !presets.includes(id) || /\.filter\(\(id\) => !\(skinsLibrary\.skins\.declined/.test(settingsSrc)));
check('the starter is not one of the presets (it stays the default until Brett picks)', !presets.includes(lib.skins?.starter));
const fontsDir = join(libDir, 'fonts');
const fontProblems: string[] = [];
for (const f of SKIN_FONTS) {
  if (!existsSync(join(fontsDir, f.licenceFile))) fontProblems.push(`${f.family}: no licence beside it (${f.licenceFile})`);
  else if (!/SIL OPEN FONT LICENSE|Apache License/i.test(readFileSync(join(fontsDir, f.licenceFile), 'utf8'))) fontProblems.push(`${f.family}: its licence is not one that lets it ship (OFL or Apache)`);
  for (const face of f.faces) if (!existsSync(join(fontsDir, face.file))) fontProblems.push(`${f.family}: ${face.file} is missing`);
}
check(`every bundled font ships with its file and its licence beside it (${SKIN_FONTS.length} families)`, SKIN_FONTS.length > 0 && fontProblems.length === 0, fontProblems);
const proposed: string[] = lib.skins?.proposed ?? [];
const unbundled: string[] = [];
for (const id of proposed) {
  const skin = assets('skin', id);
  const style = skin ? assets('style-theme', String(skin.data.styleTheme)) : null;
  if (!style) { unbundled.push(`${id}: no style theme`); continue; }
  for (const k of ['fontFamily', 'fontDisplay']) {
    const first = /^\s*'([^']+)'/.exec(String(style.data[k] ?? ''))?.[1];
    if (!first || !fontsOf({ [k]: `'${first}'` }).length) unbundled.push(`${id}: its ${k} '${first ?? '?'}' is not bundled`);
  }
  if (!fontFaceCss(fontsOf(style.data)).includes('@font-face')) unbundled.push(`${id}: its look writes no @font-face`);
}
check('every new skin\'s type is bundled with the app (its body and display fonts), never taken from the device or the web', unbundled.length === 0, unbundled);
check('no bundled font is Comic Sans (it is not free to ship)', SKIN_FONTS.every((f) => !/comic sans/i.test(f.family)));

/* ---------------- the desktop's stylesheet ---------------- */
const desk = join(ROOT, 'apps', 'devconsole');
const walk = (dir: string, out: string[] = []): string[] => {
  if (!existsSync(dir)) return out;
  for (const n of readdirSync(dir)) {
    if (n === 'node_modules' || n.startsWith('.')) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
};
const deskCssFiles = walk(join(desk, 'desk')).filter((f) => f.endsWith('.css')).concat(join(desk, 'desktop.css'));
const deskCss = deskCssFiles.map((f) => readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')).join('\n');
const used = new Set([...deskCss.matchAll(/var\((--fx-desk-[a-z0-9-]+)\)/g)].map((m) => m[1]!));
// (and the side's wallpaper, `--fx-desk-wall`, which names the side's own wallpaper token)
const SIDE_VARS = Object.keys(DESK_WALL_SIDE.light);
check('the desktop reads only tokens the parts set', [...used].every((v) => DESK_SKIN_VARS.includes(v) || SIDE_VARS.includes(v)), [...used].filter((v) => !DESK_SKIN_VARS.includes(v) && !SIDE_VARS.includes(v)).join(', '));
for (const side of ['light', 'dark'] as const) for (const [k, v] of Object.entries(DESK_WALL_SIDE[side])) used.add(/var\((--fx-desk-[a-z0-9-]+)\)/.exec(v)![1]!), void k;
const look = readFileSync(join(FW, 'core', 'amberx-look.ts'), 'utf8');
const unused = DESK_SKIN_VARS.filter((v) => v.startsWith('--fx-desk-') && !used.has(v) && !look.includes(`'${v}'`));
check('every token the parts set is drawn with somewhere (the desktop, or the phone app through the look)', unused.length === 0, unused.join(', '));
const bad: string[] = [];
for (const m of deskCss.matchAll(/data-fx-desk-([a-z]+)-([a-z]+)='([a-z0-9-]+)'/g)) {
  const part = DESK_SKIN_PARTS.find((p) => p.id === m[1]);
  if (!part || !part.fields[m[2]!]?.includes(m[3]!)) bad.push(m[0]);
}
for (const m of deskCss.matchAll(/data-fx-desk-wall='([a-z0-9-]+)'/g)) if (!DESK_SKIN_PARTS.find((p) => p.id === 'wallpaper')!.fields.light!.includes(m[1]!)) bad.push(m[0]);
check('every choice the desktop draws is one on its part\'s list', bad.length === 0, bad);
const oneSkin: string[] = [];
for (const f of [...deskCssFiles, ...walk(join(desk, 'plugins')).filter((x) => /\.(css|ts|tsx|mjs)$/.test(x) && !/\.test\./.test(x))]) {
  readFileSync(f, 'utf8').split('\n').forEach((line, i) => { if (/data-fx-skin\s*[=~|^$*]?=|\[data-fx-skin\b/.test(line)) oneSkin.push(`${relative(ROOT, f)}:${i + 1}  ${line.trim()}`); });
}
check('no rule for one skin: neither the desktop nor any app or plugin on it styles by the skin\'s id', oneSkin.length === 0, oneSkin);

/* ---------------- every app and plugin on the desktop: the tokens only ---------------- */
const sources = [
  ...walk(join(desk, 'desk')), join(desk, 'main.mjs'), join(desk, 'desktop.css'),
  ...walk(join(desk, 'plugins')),
].filter((f) => /\.(css|mjs|ts|tsx)$/.test(f) && !/\.(test|clickthrough|bench)\.|\.d\.m?ts$|[\\/]server[\\/]/.test(f));
let themeOut = '';
let themeOk = true;
try { themeOut = execFileSync(process.execPath, [join(FW, 'cli', 'check-theme.mjs'), ...sources], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
catch (e) { themeOk = false; themeOut = String((e as { stdout?: string }).stdout ?? e); }
check(`every app and plugin on the desktop wears the skin through the tokens only (${sources.length} files: no colour, size or font of its own)`, themeOk, themeOut.trim().split('\n').slice(0, 40));

console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ skins library (desk-skin@1): ${passed} checks, ${presets.length} presets, ${DESK_SKIN_PARTS.length} parts`);
process.exit(failed ? 1 : 0);
