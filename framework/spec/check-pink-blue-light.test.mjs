#!/usr/bin/env node
/**
 * Test for the pink-blue-light colour theme (framework/assets/color-theme/pink-blue-light.json):
 *  1. it loads: a valid asset@1 color-theme, id = file name, light scheme, and the framework validator accepts it;
 *  2. every token is present: the same token keys as every other shipped colour theme, each a colour;
 *  3. text passes WCAG AA: text / muted / accent / danger / success / warning / info at 4.5:1 on bg and surface,
 *     accentText on accent at 4.5:1, focus on bg at 3:1 (and check-theme-contrast.mjs reports nothing for it);
 *  4. it swaps in without changing the skin or layout: it compiles to exactly the colour variables another colour
 *     theme compiles to (so a swap replaces them one for one), none of them is a style-theme or layout variable, the
 *     theme.json / appearance.json fixtures match what it compiles to, no skin is changed to name it, and every app
 *     that ships the shared set carries an identical copy.
 *
 *   node framework/spec/check-pink-blue-light.test.mjs
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const THEMES = join(ROOT, 'framework/assets/color-theme');
const ID = 'pink-blue-light';
const FILE = join(THEMES, `${ID}.json`);
let n = 0;
const ok = (c, what) => { if (!c) { console.error(`✗ ${what}`); process.exit(1); } n++; };
const json = (p) => JSON.parse(readFileSync(p, 'utf8'));

// --- 1. loads ---------------------------------------------------------------------------------------------------------
ok(existsSync(FILE), `${ID}.json exists`);
const a = json(FILE);
ok(a.$axf === 'asset@1', 'asset@1');
ok(a.type === 'color-theme', 'type color-theme');
ok(a.id === ID, 'id matches the file name');
ok(typeof a.name === 'string' && a.name.trim(), 'has a name');
ok(/^\d+\.\d+\.\d+$/.test(a.version ?? ''), 'semver version');
ok(a.data?.scheme === 'light', 'light scheme');
const out = execFileSync(process.execPath, [join(ROOT, 'framework/cli/axf.mjs'), 'validate', '--framework'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
ok(!new RegExp(`${ID}[^\\n]*(error|invalid)`, 'i').test(out), 'framework validator accepts it');

// --- 2. every token present -------------------------------------------------------------------------------------------
const t = a.data.tokens ?? {};
const others = readdirSync(THEMES).filter((f) => f.endsWith('.json') && f !== `${ID}.json`).map((f) => json(join(THEMES, f)));
ok(others.length > 0, 'other colour themes to compare with');
const keysOf = (x) => Object.keys(x.data?.tokens ?? {}).sort().join(',');
const want = keysOf(others.find((x) => x.id === 'fresh-light') ?? others[0]);
ok(keysOf(a) === want, `same token keys as the shipped themes (${want})`);
for (const o of others) ok(keysOf(o) === want, `${o.id} has the same key set (comparison is sound)`);
const COLOUR = /^(#[0-9a-f]{3}|#[0-9a-f]{6}|rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*(,\s*(0|1|0?\.\d+))?\s*\))$/i;
for (const [k, v] of Object.entries(t)) ok(COLOUR.test(v), `${k} is a colour ("${v}")`);

// --- 3. AA ------------------------------------------------------------------------------------------------------------
const rgb = (v) => {
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v);
  if (m) { const s = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1]; return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16)); }
  m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(v);
  return m ? [m[1], m[2], m[3]].map(Number) : null;
};
const lum = (c) => { const [r, g, b] = c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (x, y) => { const p = lum(rgb(x)), q = lum(rgb(y)); return (Math.max(p, q) + 0.05) / (Math.min(p, q) + 0.05); };
ok(Math.abs(contrast('#000000', '#ffffff') - 21) < 0.01, 'contrast maths sane');
for (const fg of ['text', 'muted', 'accent', 'danger', 'success', 'warning', 'info']) {
  for (const bg of ['bg', 'surface']) { const r = contrast(t[fg], t[bg]); ok(r >= 4.5, `${fg} on ${bg} ${r.toFixed(2)}:1 >= 4.5`); }
}
ok(contrast(t.accentText, t.accent) >= 4.5, `accentText on accent ${contrast(t.accentText, t.accent).toFixed(2)}:1 >= 4.5`);
if (t.focus !== t.accent) ok(contrast(t.focus, t.bg) >= 3, `focus on bg ${contrast(t.focus, t.bg).toFixed(2)}:1 >= 3`);
let report;
try { report = execFileSync(process.execPath, [join(ROOT, 'framework/spec/check-theme-contrast.mjs'), '--json'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
catch (e) { report = String(e.stdout ?? ''); }
const parsed = JSON.parse(report.slice(0, report.lastIndexOf('}') + 1));
ok(parsed.themes.some((r) => r.id === ID), 'check-theme-contrast sees it');
ok(!parsed.problems.some((p) => p.startsWith(`${ID}:`)), `check-theme-contrast: no problems for ${ID}`);

// --- 4. swaps in without changing skin / layout -----------------------------------------------------------------------
const kebab = (s) => s.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
const vars = Object.fromEntries(Object.entries(t).map(([k, v]) => [`--fx-${kebab(k)}`, v]));
const themeFx = json(join(ROOT, 'framework/spec/fixtures/theme.json'));
ok(JSON.stringify(themeFx[`color-theme:${ID}`]) === JSON.stringify(vars), 'theme.json fixture = what the engine compiles');
const otherVars = Object.keys(themeFx['color-theme:fresh-light'] ?? themeFx[Object.keys(themeFx).find((k) => k.startsWith('color-theme:') && k !== `color-theme:${ID}`)]).sort();
ok(Object.keys(vars).sort().join() === otherVars.join(), 'compiles to the same variables as another colour theme (one-for-one swap)');
const nonColour = new Set(Object.entries(themeFx).filter(([k]) => !k.startsWith('color-theme:')).flatMap(([, v]) => Object.keys(v)));
ok(nonColour.size > 0, 'style / layout variables to compare with');
for (const v of Object.keys(vars)) ok(!nonColour.has(v), `${v} is not a style-theme / layout variable`);
ok(Object.keys(a.data).sort().join() === 'scheme,tokens', 'carries only scheme + tokens (no layout, skin or style data)');
const pal = json(join(ROOT, 'framework/spec/fixtures/appearance.json'));
const palette = JSON.stringify(pal).includes(`"${ID}"`) ? findKey(pal, ID) : null;
ok(palette && palette.bg === t.bg && palette.fg === t.text && palette.accent === t.accent && palette.scheme === 'light', 'appearance palette fixture matches');
for (const f of readdirSync(join(ROOT, 'framework/assets/skin')).filter((x) => x.endsWith('.json'))) {
  const s = readFileSync(join(ROOT, 'framework/assets/skin', f), 'utf8');
  ok(!s.includes(`"${ID}"`), `skin ${f} unchanged (does not name ${ID})`);
}
const baked = readdirSync(join(ROOT, 'apps')).map((app) => join(ROOT, 'apps', app, 'src/axf/assets/color-theme')).filter((d) => existsSync(join(d, 'fresh-light.json')));
ok(baked.length > 0, 'apps that ship the shared set');
const src = readFileSync(FILE, 'utf8');
for (const d of baked) ok(existsSync(join(d, `${ID}.json`)) && readFileSync(join(d, `${ID}.json`), 'utf8') === src, `${d.slice(ROOT.length + 1)} carries an identical copy`);

function findKey(o, k) {
  if (!o || typeof o !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(o, k) && o[k] && typeof o[k] === 'object' && 'bg' in o[k]) return o[k];
  for (const v of Object.values(o)) { const r = findKey(v, k); if (r) return r; }
  return null;
}

console.log(`${ID}.test: ok (${n} checks: loads, every token, WCAG AA, swaps without touching skin or layout)`);
