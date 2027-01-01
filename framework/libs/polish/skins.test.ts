/**
 * lib-polish (ai.amberx.axf.polish, polish@1): every skin sets its own polish tokens.
 *
 *   npx -y tsx framework/libs/polish/skins.test.ts
 *
 *   every skin      every skin in the skins library (framework/assets/skin, the presets and the rest) sets every
 *                   polish token itself, on its light and on its dark side, with nothing wrong in its block
 *   the limits      every value is inside the contract's limits: no one-off motion over POLISH_MAX_MS (about a
 *                   third of a second), every choice on its list
 *   sound           each skin's sound set is its own id
 *   readable        text stays easy to read on every layer background a skin picks (WCAG AA), light and dark
 *   character       Terminal stays sharp and quick, the loud skins bounce and glow, and no two skins are the same
 *   the middle      a made-up new skin that says nothing resolves to the middle setting, in its look too
 *   skins check     framework/spec/check-skins-library.mts is still green
 *
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import {
  POLISH_CHOICES, POLISH_MAX_MS, POLISH_MIDDLE, POLISH_TOKENS, POLISH_VARS, polishProblems, polishValueOk, polishValues, polishVars,
} from './index';
import { shellLook, type LookAssets } from '../../core/amberx-look';

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
async function main(): Promise<void> {
const fs = await import('node:' + 'fs');
const path = await import('node:' + 'path');
const url = await import('node:' + 'url');
const cp = await import('node:' + 'child_process');
const proc = (globalThis as any).process;

const here = path.dirname(url.fileURLToPath(import.meta.url));
const fw = path.join(here, '..', '..');
const root = path.join(fw, '..');

let failed = 0;
let passed = 0;
function check(what: string, ok: boolean, detail?: unknown) {
  if (ok) { passed += 1; return; }
  failed += 1;
  console.log(`FAIL ${what}${detail === undefined ? '' : `\n     ${Array.isArray(detail) ? detail.join('\n     ') : String(detail)}`}`);
}

const assetFile = (type: string, id: string) => path.join(fw, 'assets', type, `${id}.json`);
const assets: LookAssets = (type, id) => (id && fs.existsSync(assetFile(type, id)) ? JSON.parse(fs.readFileSync(assetFile(type, id), 'utf8')) : null);
const SIDES = ['light', 'dark'] as const;
type Skin = { id: string; data: { polish?: Record<string, any> } & Record<string, unknown> };

/* ================================================================== every skin there is */

const skinsLib = JSON.parse(fs.readFileSync(path.join(fw, 'libs', 'skins', 'library.json'), 'utf8'));
const dir: string = path.join(root, skinsLib.skins.dir);
const ids: string[] = fs.readdirSync(dir).filter((f: string) => f.endsWith('.json')).map((f: string) => f.slice(0, -5)).sort();
const skins: Skin[] = ids.map((id) => JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8')));
check('the skins library has skins, and every preset and the starter are among them', ids.length > 0 && [skinsLib.skins.starter, ...skinsLib.skins.presets].every((p: string) => ids.includes(p)), [skinsLib.skins.starter, ...skinsLib.skins.presets].filter((p: string) => !ids.includes(p)));

{
  const short: string[] = [];
  for (const s of skins) {
    if (!s.data.polish) { short.push(`${s.id}: says nothing`); continue; }
    for (const side of SIDES) {
      const v = polishValues(s as never, side);
      const middle = POLISH_TOKENS.filter((t) => v.from[t.id] !== 'skin').map((t) => t.id);
      if (middle.length) short.push(`${s.id} ${side}: left to the middle: ${middle.join(', ')}`);
    }
    const p = s.data.polish;
    if (!p.level) short.push(`${s.id}: no loudness of its own`);
    for (const side of SIDES) if (!p[side] || typeof p[side] !== 'object') short.push(`${s.id}: no ${side} side of its own`);
  }
  check(`every skin (${skins.length}) sets every polish token (${POLISH_TOKENS.length}) itself, light and dark`, short.length === 0, short);
}

{
  // what the middle keeps per side (the look compiles a token into its light and dark sides only when they differ)
  const perSide = POLISH_TOKENS.filter((t) => t.middle.light !== t.middle.dark).map((t) => t.id);
  const flat = skins.flatMap((s) => { const l = polishValues(s as never, 'light').values; const d = polishValues(s as never, 'dark').values; return perSide.filter((id) => l[id] === d[id]).map((id) => `${s.id}: ${id}`); });
  check('every skin gives a day and a night value wherever the middle does (edge lights, the shimmer\'s light)', perSide.length > 0 && flat.length === 0, flat);
}
check('and nothing in any skin\'s block is wrong', skins.every((s) => polishProblems(s as never).length === 0), skins.flatMap((s) => polishProblems(s as never).map((x) => `${s.id}: ${x}`)));

/* ================================================================== the limits */

{
  const out: string[] = [];
  for (const s of skins) for (const side of SIDES) {
    const v = polishValues(s as never, side).values;
    for (const t of POLISH_TOKENS) {
      if (!polishValueOk(t, v[t.id])) out.push(`${s.id} ${side}: ${t.id} = ${String(v[t.id])}`);
      if (t.kind === 'ms' && !t.loop && !((v[t.id] as number) <= POLISH_MAX_MS)) out.push(`${s.id} ${side}: ${t.id} = ${String(v[t.id])}ms is over ${POLISH_MAX_MS}ms`);
    }
  }
  check(`every value of every skin is inside the contract's limits, no motion over ${POLISH_MAX_MS}ms`, out.length === 0, out);
}
check('the contract holds every one-off time to about a third of a second', POLISH_MAX_MS <= 340 && POLISH_TOKENS.filter((t) => t.kind === 'ms' && !t.loop).every((t) => (t.max ?? Infinity) <= POLISH_MAX_MS));
check('the times of each skin go short, medium, long', skins.every((s) => { const m = s.data.polish?.motion ?? {}; return m.short <= m.medium && m.medium <= m.long; }), skins.filter((s) => { const m = s.data.polish?.motion ?? {}; return !(m.short <= m.medium && m.medium <= m.long); }).map((s) => s.id));

/* ================================================================== sound: the skin's own set */

check('each skin\'s sound set token is its own id', skins.every((s) => SIDES.every((side) => polishValues(s as never, side).values['--fx-sound-set'] === s.id && polishVars(s as never, side)['--fx-sound-set'] === `"${s.id}"`)), skins.filter((s) => s.data.polish?.sound?.set !== s.id).map((s) => `${s.id}: ${String(s.data.polish?.sound?.set)}`));

/* ================================================================== readable: text on every layer */

const hex = (c: string): number[] | null => {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? m[1]!.split('').map((x) => x + x).join('') : m[1]!;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
};
const lum = (rgb: number[]) => { const [r, g, b] = rgb.map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
const contrast = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
{
  const out: string[] = [];
  const layers = POLISH_TOKENS.filter((t) => t.kind === 'choice' && t.choices === 'bg');
  for (const s of skins) {
    const look = shellLook(assets, null, s.id);
    if (look.skin.id !== s.id) { out.push(`${s.id}: its look is not worn`); continue; }
    for (const side of SIDES) {
      const vars = { ...look.vars.base, ...look.vars[side] } as Record<string, string>;
      const v = polishValues(s as never, side).values;
      const text = hex(vars['--fx-text'] ?? '');
      for (const t of layers) {
        const bg = hex(vars[`--fx-${String(v[t.id])}`] ?? '');
        if (!text || !bg) { out.push(`${s.id} ${side}: ${t.id} (${String(v[t.id])}) has no plain colour to measure`); continue; }
        const c = contrast(text, bg);
        if (c < 4.5) out.push(`${s.id} ${side}: text on ${t.id} (${String(v[t.id])}) is ${c.toFixed(2)}:1`);
      }
    }
  }
  check('text stays easy to read (WCAG AA) on every layer background every skin picks, light and dark', out.length === 0, out);
}
check('shadows, edge lights, glows and shimmers name only the look\'s own colours', ['shadow', 'edge', 'color', 'fill', 'shine'].every((k) => Object.values(POLISH_CHOICES[k]!).every((css) => !/#[0-9a-f]{3,8}\b|rgba?\(/i.test(css))));

/* ================================================================== character */

const of = (id: string) => skins.find((s) => s.id === id)!.data.polish!;
{
  const t = of('terminal');
  const m = t.motion;
  check('Terminal stays sharp and quick: short times, no spring, no travel, no shadow on its cards, little glow', t.level === 'calm' && m.spring === 0 && m.long <= 150 && m.travel === 0 && t.depth.cardShadow === 'none' && ['focus', 'picked', 'running', 'fresh'].every((g) => t.glow[g] <= 0.3) && t.glow.size <= 0.5, t);
  check('and it is the quickest of them all', skins.every((s) => s.data.polish!.motion.long >= m.long), skins.filter((s) => s.data.polish!.motion.long < m.long).map((s) => s.id));
  const loud = skins.filter((s) => s.data.polish!.level === 'loud');
  check('the loud skins glow, and bounce unless they are pixel-stepped', loud.length >= 3 && loud.every((s) => { const p = s.data.polish!; return p.glow.fresh >= 0.8 && p.glow.focus >= 0.7 && (p.motion.spring >= 0.8 || s.id === 'eightbit'); }), loud.map((s) => s.id));
  check('neon glows the most', skins.every((s) => s.data.polish!.glow.size <= of('neon').glow.size));
  check('the calm skins never bounce', skins.filter((s) => s.data.polish!.level === 'calm').every((s) => s.data.polish!.motion.spring <= 0.1));
  const seen = new Map<string, string>();
  const twins: string[] = [];
  for (const s of skins) { const { sound, ...rest } = s.data.polish!; const k = JSON.stringify(rest); if (seen.has(k) && s.id !== 'amberx-starter') twins.push(`${s.id} = ${seen.get(k)}`); seen.set(k, s.id); void sound; }
  check('each skin is its own: no two set the same polish', twins.length === 0, twins);
}

/* ================================================================== a new skin that says nothing: the middle */

{
  const NEW = { $axf: 'asset@1', type: 'skin', id: 'brand-new', data: { layoutTheme: 'classic-ide', colorTheme: 'linen-slate', colorThemes: { light: 'linen-slate', dark: 'graphite-lime' }, styleTheme: 'sharp-terminal' } };
  for (const side of SIDES) {
    const v = polishValues(NEW as never, side);
    check(`a made-up new skin that says nothing resolves to the middle (${side})`, v.level === POLISH_MIDDLE && v.k === 1 && POLISH_TOKENS.every((t) => v.from[t.id] === 'middle' && v.values[t.id] === t.middle[side]));
  }
  check('it plays the middle sound set', polishValues(NEW as never, 'dark').values['--fx-sound-set'] === POLISH_MIDDLE);
  check('and it has nothing wrong with it', polishProblems(NEW as never).length === 0);
  const withNew: LookAssets = (type, id) => (type === 'skin' && id === NEW.id ? NEW : assets(type, id));
  const look = shellLook(withNew, null, NEW.id);
  check('its look wears the middle, light and dark, with nothing to add', look.skin.id === NEW.id && SIDES.every((side) => { const all = { ...look.vars.base, ...look.vars[side] } as Record<string, string>; const mid = polishVars(null, side); return POLISH_VARS.every((x) => all[x] === mid[x]); }));
}

/* ================================================================== the skins check stays green */

{
  let out = '';
  let ok = true;
  try { out = String(cp.execFileSync('npx', ['-y', 'tsx', path.join(fw, 'spec', 'check-skins-library.mts')], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })); } catch (e) { ok = false; out = String((e as { stdout?: string }).stdout ?? e); }
  check('the skins check (framework/spec/check-skins-library.mts) is green', ok && /✓ skins library/.test(out), out.trim().split('\n').slice(-12));
}

console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ polish skins (polish@1): ${passed} checks, ${skins.length} skins, ${POLISH_TOKENS.length} tokens each, light and dark`);
if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });


