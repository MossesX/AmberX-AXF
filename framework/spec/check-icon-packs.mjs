/**
 * The icon packs' check (icon-pack@1, format at the top of framework/core/icon-names.ts).
 *
 *   node framework/spec/check-icon-packs.mjs                 every pack in framework/assets/icon-pack
 *   node framework/spec/check-icon-packs.mjs <id> [<id> …]   only those packs (while a pack is being drawn)
 *   node framework/spec/check-icon-packs.mjs --dir <folder>  the packs of another folder
 *
 * Fails a pack when:
 *   - it misses a name of the one list (framework/core/icon-names.ts), so an icon would fall back to another style
 *   - an icon carries a color of its own: a hex, rgb(), a color name, a style, or any field the format does not have;
 *     colors come only from the theme, through the pack's named parts (main, second, glow, edge)
 *   - it has no license fields: the set it started from, the license name, the source address, the license text
 *   - a path is not path commands and numbers, or a number is outside what the format allows
 *
 * The rules are `iconPackProblems` below; framework/core/icon-pack.test.ts runs the same function on packs it makes
 * itself and holds this file's lists to the ones in framework/core/icon-pack.ts.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');

export const PACKS_DIR = 'framework/assets/icon-pack';
export const ICON_STYLES = ['outline', 'filled', 'duotone', 'sharp', 'rounded'];
export const ICON_LOOKS = ['line', 'solid', 'two-tone', 'neon', 'glass', 'sticker'];
export const ICON_PARTS = ['main', 'second', 'glow', 'edge'];
export const ICON_COLORS = ['current', 'text', 'muted', 'accent', 'accentText', 'accentSoft', 'bg', 'surface', 'surface2', 'surface3', 'border', 'danger', 'success', 'warning', 'info', 'focus'];
export const ICON_OPACITIES = ['disabled', 'muted', 'hover', 'tint', 'scrim', 'glass'];
export const ICON_LICENSES = ['MIT', 'ISC', 'Apache-2.0', 'CC0-1.0', 'own'];
export const ICON_PACK_LIMITS = { grid: [16, 48], stroke: [0.5, 4], glyphs: 600, pathChars: 2000, parts: 8, blur: [0.2, 6], edge: [0.25, 6] };
export const ICON_NAMES_MIN = 100;
const PATH_DATA = /^[MmZzLlHhVvCcSsQqTtAa0-9 ,.\-+eE\n\r\t]+$/;
const NAME = /^[a-z][a-z0-9-]{0,47}$/;
const DATA_KEYS = ['style', 'grid', 'stroke', 'linecap', 'fallback', 'look', 'colors', 'glow', 'edge', 'tokens', 'license', 'glyphs', 'tags'];
const GLYPH_KEYS = ['d', 'fill', 'secondary', 'parts'];
const PART_KEYS = ['d', 'part', 'fill', 'line', 'opacity'];
/** anything that reads as a color or a way to bring one in */
const COLOR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\s*\(|\burl\s*\(|gradient|\bvar\s*\(/i;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const inRange = (v, [lo, hi]) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

/** The names of the one list, read from framework/core/icon-names.ts (one row per line between its two markers). */
export function iconNames(file = join(repo, 'framework/core/icon-names.ts')) {
  const src = readFileSync(file, 'utf8');
  const start = src.indexOf('// icon-names:start');
  const end = src.indexOf('// icon-names:end');
  if (start < 0 || end < start) throw new Error(`${file}: the "// icon-names:start" and "// icon-names:end" lines are gone`);
  const names = [];
  for (const line of src.slice(start, end).split('\n').slice(1)) {
    if (!line.trim()) continue;
    const m = /^\s*\['([^']+)', '(?:[^'\\]|\\.)+', '[a-z]+'\],\s*$/.exec(line);
    if (!m) throw new Error(`${file}: this line of the list is not ['name', 'Plain name', 'group'],\n  ${line.trim()}`);
    names.push(m[1]);
  }
  return names;
}

function pathProblem(d) {
  if (typeof d !== 'string' || !d.trim()) return 'has no path';
  if (!PATH_DATA.test(d)) return 'is not only path commands and numbers';
  if (d.length > ICON_PACK_LIMITS.pathChars) return `is longer than ${ICON_PACK_LIMITS.pathChars} characters`;
  return '';
}

/** Every string in a value, with where it is. */
function strings(value, where, out = []) {
  if (typeof value === 'string') out.push([where, value]);
  else if (Array.isArray(value)) value.forEach((v, i) => strings(v, `${where}[${i}]`, out));
  else if (isObj(value)) for (const [k, v] of Object.entries(value)) { out.push([`${where}.${k} (the field's name)`, k]); strings(v, `${where}.${k}`, out); }
  return out;
}

/**
 * What is wrong with one pack, in plain words; empty = the pack passes. `names` = the one list of names.
 * `asset` is the whole asset@1 file.
 */
export function iconPackProblems(asset, names) {
  const out = [];
  if (!isObj(asset) || !isObj(asset.data)) return ['is not an icon pack (no data)'];
  if (asset.type !== 'icon-pack') out.push(`type is "${asset.type}", not "icon-pack"`);
  const data = asset.data;

  // the format's own fields
  for (const k of Object.keys(data)) if (!DATA_KEYS.includes(k)) out.push(`has a field the format does not have: data.${k}`);
  if (!ICON_STYLES.includes(data.style)) out.push(`data.style must be one of: ${ICON_STYLES.join(', ')}`);
  if (!inRange(data.grid, ICON_PACK_LIMITS.grid)) out.push(`data.grid must be ${ICON_PACK_LIMITS.grid.join('-')}`);
  if (data.stroke !== undefined && !inRange(data.stroke, ICON_PACK_LIMITS.stroke)) out.push(`data.stroke must be ${ICON_PACK_LIMITS.stroke.join('-')}`);
  if (data.linecap !== undefined && !['round', 'square', 'butt'].includes(data.linecap)) out.push('data.linecap must be round, square or butt');
  if (data.look !== undefined && !ICON_LOOKS.includes(data.look)) out.push(`data.look must be one of: ${ICON_LOOKS.join(', ')}`);
  if (data.colors !== undefined) {
    if (!isObj(data.colors)) out.push('data.colors must name a theme color for main, second, glow or edge');
    else for (const [part, token] of Object.entries(data.colors)) {
      if (!ICON_PARTS.includes(part)) out.push(`data.colors.${part}: the color parts are ${ICON_PARTS.join(', ')}`);
      else if (!ICON_COLORS.includes(token)) out.push(`data.colors.${part} is "${token}": a color part takes a theme color (${ICON_COLORS.join(', ')}), never a color of its own`);
    }
  }
  if (data.glow !== undefined) {
    if (!isObj(data.glow)) out.push('data.glow must be { blur, auto, opacity }');
    else {
      for (const k of Object.keys(data.glow)) if (!['blur', 'auto', 'opacity'].includes(k)) out.push(`has a field the format does not have: data.glow.${k}`);
      if (data.glow.blur !== undefined && !inRange(data.glow.blur, ICON_PACK_LIMITS.blur)) out.push(`data.glow.blur must be ${ICON_PACK_LIMITS.blur.join('-')}`);
      if (data.glow.auto !== undefined && typeof data.glow.auto !== 'boolean') out.push('data.glow.auto must be true or false');
      if (data.glow.opacity !== undefined && !ICON_OPACITIES.includes(data.glow.opacity)) out.push(`data.glow.opacity must be a theme transparency: ${ICON_OPACITIES.join(', ')}`);
    }
  }
  if (data.edge !== undefined) {
    if (!isObj(data.edge)) out.push('data.edge must be { width, auto }');
    else {
      for (const k of Object.keys(data.edge)) if (!['width', 'auto'].includes(k)) out.push(`has a field the format does not have: data.edge.${k}`);
      if (data.edge.width !== undefined && !inRange(data.edge.width, ICON_PACK_LIMITS.edge)) out.push(`data.edge.width must be ${ICON_PACK_LIMITS.edge.join('-')}`);
      if (data.edge.auto !== undefined && typeof data.edge.auto !== 'boolean') out.push('data.edge.auto must be true or false');
    }
  }
  if (data.tokens !== undefined) {
    if (!isObj(data.tokens)) out.push('data.tokens must be { stroke, corners }');
    else for (const [k, v] of Object.entries(data.tokens)) {
      if (!['stroke', 'corners'].includes(k)) out.push(`has a field the format does not have: data.tokens.${k}`);
      else if (typeof v !== 'boolean') out.push(`data.tokens.${k} must be true or false`);
    }
  }

  // the license
  const lic = data.license;
  if (!isObj(lic)) out.push('has no license: data.license needs set (the set it started from), name, source and text');
  else {
    if (typeof lic.set !== 'string' || !lic.set.trim()) out.push('license: "set" (the icon set the pack started from) is missing');
    if (!ICON_LICENSES.includes(lic.name)) out.push(`license: "name" must be one of ${ICON_LICENSES.join(', ')}${typeof lic.name === 'string' && lic.name ? ` (it is "${lic.name}")` : ''}`);
    if (lic.name !== 'own' && (typeof lic.source !== 'string' || !/^https:\/\/[^\s]+\.[^\s]+$/.test(lic.source))) out.push('license: "source" (the https address the set came from) is missing');
    if (typeof lic.text !== 'string' || lic.text.trim().length < 40) out.push('license: "text" (the license text itself) is missing');
  }

  // the icons
  const glyphs = isObj(data.glyphs) ? data.glyphs : null;
  if (!glyphs) { out.push('has no icons (data.glyphs)'); return out; }
  if (Object.keys(glyphs).length > ICON_PACK_LIMITS.glyphs) out.push(`has more than ${ICON_PACK_LIMITS.glyphs} icons`);
  const missing = names.filter((name) => !Object.prototype.hasOwnProperty.call(glyphs, name));
  if (missing.length) out.push(`misses ${missing.length} of the ${names.length} names: ${missing.slice(0, 12).join(', ')}${missing.length > 12 ? `, and ${missing.length - 12} more` : ''}`);

  for (const [name, raw] of Object.entries(glyphs)) {
    const at = `icon "${name}"`;
    if (!NAME.test(name)) out.push(`${at}: a name is a lowercase word with dashes`);
    const g = typeof raw === 'string' ? { d: raw } : raw;
    if (!isObj(g)) { out.push(`${at} is not drawn`); continue; }
    for (const k of Object.keys(g)) if (!GLYPH_KEYS.includes(k)) out.push(`${at} carries "${k}", which the format does not have (an icon takes its color from the theme, never its own)`);
    const bad = pathProblem(g.d);
    if (bad) out.push(`${at}: its main shape "d" ${bad}`);
    if (g.fill !== undefined && typeof g.fill !== 'boolean') out.push(`${at}: "fill" is true or false, never a color`);
    if (g.secondary !== undefined && pathProblem(g.secondary)) out.push(`${at}: "secondary" ${pathProblem(g.secondary)}`);
    if (g.parts !== undefined) {
      if (!Array.isArray(g.parts) || !g.parts.length) out.push(`${at}: "parts" must be a list of shapes`);
      else {
        if (g.parts.length > ICON_PACK_LIMITS.parts) out.push(`${at} has ${g.parts.length} parts; at most ${ICON_PACK_LIMITS.parts}`);
        g.parts.forEach((p, i) => {
          const pat = `${at}, part ${i + 1}`;
          if (!isObj(p)) { out.push(`${pat} is not a shape`); return; }
          for (const k of Object.keys(p)) if (!PART_KEYS.includes(k)) out.push(`${pat} carries "${k}", which the format does not have (a part takes its color from the theme, never its own)`);
          const pb = pathProblem(p.d);
          if (pb) out.push(`${pat}: "d" ${pb}`);
          if (p.part !== undefined && !ICON_PARTS.includes(p.part)) out.push(`${pat}: "part" must be one of ${ICON_PARTS.join(', ')}`);
          if (p.fill !== undefined && typeof p.fill !== 'boolean') out.push(`${pat}: "fill" is true or false, never a color`);
          if (p.line !== undefined && typeof p.line !== 'boolean') out.push(`${pat}: "line" is true or false, never a color`);
          if (p.opacity !== undefined && !ICON_OPACITIES.includes(p.opacity)) out.push(`${pat}: "opacity" must be a theme transparency (${ICON_OPACITIES.join(', ')}), never a number of its own`);
        });
      }
    }
  }

  // no color of its own anywhere (the license's words aside)
  const { license: _license, ...rest } = data;
  const colored = strings(rest, 'data').filter(([, s]) => COLOR.test(s));
  for (const [where] of colored.slice(0, 8)) out.push(`carries a color of its own at ${where}`);
  if (colored.length > 8) out.push(`and ${colored.length - 8} more colors of its own`);
  return out;
}

/** Every pack file of a folder: [{ id, file, asset | error }]. */
export function readPacks(dir = join(repo, PACKS_DIR), only = []) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
    const file = join(dir, f);
    const id = f.replace(/\.json$/, '');
    try { return { id, file, asset: JSON.parse(readFileSync(file, 'utf8')) }; } catch (e) { return { id, file, error: `cannot be read: ${e.message}` }; }
  }).filter((p) => !only.length || only.includes(p.id));
}

/** The whole check: { ok, packs: [{ id, problems }], names, problems (of the list or the run itself) }. */
export function checkIconPacks({ dir = join(repo, PACKS_DIR), only = [], names = iconNames() } = {}) {
  const problems = [];
  if (names.length < ICON_NAMES_MIN) problems.push(`the list has ${names.length} names; it needs at least ${ICON_NAMES_MIN}`);
  const doubles = names.filter((n, i) => names.indexOf(n) !== i);
  if (doubles.length) problems.push(`the list names these twice: ${[...new Set(doubles)].join(', ')}`);
  const found = readPacks(dir, only);
  for (const id of only) if (!found.some((p) => p.id === id)) problems.push(`there is no pack "${id}" in ${dir}`);
  if (!found.length && !only.length) problems.push(`there are no packs in ${dir}`);
  const packs = found.map((p) => {
    const list = p.error ? [p.error] : iconPackProblems(p.asset, names);
    if (!p.error && p.asset?.id !== p.id) list.unshift(`its id "${p.asset?.id}" is not its file name "${p.id}"`);
    return { id: p.id, problems: list };
  });
  return { ok: !problems.length && packs.every((p) => !p.problems.length), packs, names, problems };
}

function main(argv) {
  const only = [];
  let dir;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dir') { dir = resolve(argv[i + 1] ?? ''); i += 1; } else if (!argv[i].startsWith('--')) only.push(argv[i]);
  }
  let res;
  try { res = checkIconPacks({ ...(dir ? { dir } : {}), only }); } catch (e) { console.error(`✗ ${e.message}`); process.exit(1); }
  for (const p of res.problems) console.error(`✗ ${p}`);
  for (const pack of res.packs) {
    if (!pack.problems.length) { console.log(`✓ ${pack.id}: all ${res.names.length} names, the theme's colors only, license kept`); continue; }
    console.error(`✗ ${pack.id}`);
    for (const p of pack.problems.slice(0, 40)) console.error(`   - ${p}`);
    if (pack.problems.length > 40) console.error(`   - and ${pack.problems.length - 40} more`);
  }
  const bad = res.packs.filter((p) => p.problems.length).length;
  if (!res.ok) { console.error(`\nicon packs: ${bad} of ${res.packs.length} fail (the format is at the top of framework/core/icon-names.ts)`); process.exit(1); }
  console.log(`\nicon packs: ${res.packs.length} packs, ${res.names.length} names each`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv.slice(2));
