/**
 * icon-pack@1, grown: reading a pack, drawing one icon of it in the theme's colors, and loading packs only when they
 * are first needed. The format is written down at the top of `icon-names.ts`; the rules a pack is held to are in
 * `framework/spec/check-icon-packs.mjs`.
 *
 *   readIconPack(raw)                  an asset (or its data) -> a pack every field of which is filled in. A pack of
 *                                      before (one path per icon, `fill`, `secondary`) reads as it always drew.
 *   drawIcon(pack, name, opts)         one icon as an SVG string, or null when the pack has no such name (never
 *                                      another pack's icon). No theme given = the colors are the page's own theme
 *                                      tokens (var(--fx-…) and currentColor), so a theme or light / dark switch
 *                                      recolors every icon with nothing drawn again. A theme given (its tokens) =
 *                                      those colors written out, for a picture that leaves the page (a tab's icon,
 *                                      a preview card).
 *   createIconLoader({ fetchPack })    packs by id, each fetched once, the first time one of its icons is asked for.
 *
 * Nothing here holds a color: a pack names theme tokens for its color parts (main, second, glow, edge) and theme
 * transparency tokens for see-through parts. Nothing is stored anywhere: a loaded pack lives in memory only.
 */
import { ICON_NAME } from './icon-names';

export const ICON_PACK_FRAME = 'icon-pack@1';

export const ICON_STYLES = ['outline', 'filled', 'duotone', 'sharp', 'rounded'] as const;
export type IconStyle = (typeof ICON_STYLES)[number];
export const ICON_LOOKS = ['line', 'solid', 'two-tone', 'neon', 'glass', 'sticker'] as const;
export type IconLook = (typeof ICON_LOOKS)[number];
/** The named color parts of an icon. */
export const ICON_PARTS = ['main', 'second', 'glow', 'edge'] as const;
export type IconPart = (typeof ICON_PARTS)[number];
/** What a color part may be: the color of the text around the icon, or one of the theme's color tokens. */
export const ICON_COLORS = ['current', 'text', 'muted', 'accent', 'accentText', 'accentSoft', 'bg', 'surface', 'surface2', 'surface3', 'border', 'danger', 'success', 'warning', 'info', 'focus'] as const;
export type IconColor = (typeof ICON_COLORS)[number];
/** The theme's transparency tokens a part may take (--fx-opacity-…). */
export const ICON_OPACITIES = ['disabled', 'muted', 'hover', 'tint', 'scrim', 'glass'] as const;
export type IconOpacity = (typeof ICON_OPACITIES)[number];
/** Licenses a pack may ship under; "own" = drawn for AmberX from nothing. */
export const ICON_LICENSES = ['MIT', 'ISC', 'Apache-2.0', 'CC0-1.0', 'own'] as const;
export const ICON_PACK_LIMITS = { grid: [16, 48], stroke: [0.5, 4], glyphs: 600, pathChars: 2000, parts: 8, blur: [0.2, 6], edge: [0.25, 6] } as const;
export const ICON_PART_MAX = ICON_PACK_LIMITS.parts;
export const ICON_PACK_ID = /^[a-z0-9][a-z0-9-]{1,47}$/;
const PATH_DATA = /^[MmZzLlHhVvCcSsQqTtAa0-9 ,.\-+eE\n\r\t]+$/;

const DEFAULT_COLORS: Readonly<Record<IconPart, IconColor>> = Object.freeze({ main: 'current', second: 'accent', glow: 'accent', edge: 'border' });

/** One shape of an icon, as drawn. */
export interface IconShape {
  d: string;
  part: IconPart;
  /** a filled shape (else a line) */
  fill: boolean;
  /** stroked (always true for a line; true on a filled shape = filled and outlined) */
  line: boolean;
  /** a theme transparency token, or '' = solid */
  opacity: IconOpacity | '';
}

export interface IconLicense { set: string; name: string; source: string; text: string }

export interface IconPack {
  id: string;
  name: string;
  style: IconStyle;
  look: IconLook;
  grid: number;
  stroke: number;
  linecap: 'round' | 'square' | 'butt';
  /** which theme color each named part takes */
  colors: Record<IconPart, IconColor>;
  glow: { blur: number; auto: boolean; opacity: IconOpacity | '' };
  edge: { width: number; auto: boolean };
  /** may the theme's line width / corner softness restyle this pack */
  tokens: { stroke: boolean; corners: boolean };
  license: IconLicense;
  /** name -> its shapes, bottom first */
  glyphs: Record<string, IconShape[]>;
}

/** The theme an icon is drawn in when its colors are written out: the color theme's tokens, and the style theme's transparencies. */
export interface IconTheme {
  /** color-theme tokens (text, accent, border, …); `current` = the color main takes when the pack says "current" (else text) */
  colors?: Readonly<Record<string, string>>;
  /** transparency by token name (tint, muted, …), 0-1 */
  opacity?: Readonly<Record<string, number>>;
}

export interface DrawOptions {
  /** px; left out = 1em, so the icon follows the font size of where it sits */
  size?: number;
  /** left out = the page's live theme tokens */
  theme?: IconTheme;
  /** the theme's line width, in grid units; used only where the pack allows it */
  stroke?: number;
  /** the theme's corner softness: true = round joins and ends, false = square; used only where the pack allows it */
  soft?: boolean;
  /** said by a screen reader; left out = the icon is decoration */
  title?: string;
  /** set when the same icon is on a page twice with different themes: makes its glow's id its own */
  id?: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown, lo: number, hi: number, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const oneOf = <T extends string>(v: unknown, list: readonly T[], d: T): T => (list.includes(v as T) ? (v as T) : d);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const path = (v: unknown): string => {
  const d = typeof v === 'string' ? v.trim() : '';
  return d && d.length <= ICON_PACK_LIMITS.pathChars && PATH_DATA.test(d) ? d : '';
};
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
/** 1.50 -> "1.5": numbers as short as they can be said */
const n = (v: number): string => String(Math.round(v * 1000) / 1000);

/** packs readIconPack made: drawIcon takes them as they are and reads anything else first */
const READ = new WeakSet<object>();

const LOOK_OF_STYLE: Record<IconStyle, IconLook> = { outline: 'line', sharp: 'line', rounded: 'line', filled: 'solid', duotone: 'two-tone' };

/**
 * A path of before in a filled pack, split into its closed shapes (filled) and its open lines (kept as lines, or a
 * check mark would vanish). A path with a relative `m` after its start cannot be split safely and is kept whole.
 */
function splitPath(d: string): { closed: string; open: string } {
  if (/m/.test(d.slice(1))) return /[zZ]\s*$/.test(d) ? { closed: d, open: '' } : { closed: '', open: d };
  const subs = d.split(/(?=M)/).map((x) => x.trim()).filter(Boolean);
  return { closed: subs.filter((x) => /[zZ]$/.test(x)).join(''), open: subs.filter((x) => !/[zZ]$/.test(x)).join('') };
}

function readShapes(raw: unknown, style: IconStyle): IconShape[] {
  const g: Obj = isObj(raw) ? raw : typeof raw === 'string' ? { d: raw } : {};
  if (Array.isArray(g.parts) && g.parts.length) {
    const out: IconShape[] = [];
    for (const p of g.parts.slice(0, ICON_PART_MAX)) {
      if (!isObj(p)) continue;
      const d = path(p.d);
      if (!d) continue;
      const fill = p.fill === true;
      out.push({ d, part: oneOf(p.part, ICON_PARTS, 'main'), fill, line: !fill || p.line === true, opacity: oneOf(p.opacity, ICON_OPACITIES, '' as IconOpacity) || '' });
    }
    if (out.length) return out;
  }
  // a glyph of before: one path, perhaps filled, perhaps with a soft second shape under it
  const d = path(g.d);
  if (!d) return [];
  const out: IconShape[] = [];
  const second = path(g.secondary);
  if (second) out.push({ d: second, part: 'second', fill: true, line: false, opacity: 'tint' });
  if (g.fill === true) out.push({ d, part: 'main', fill: true, line: false, opacity: '' });
  else if (style === 'filled') {
    const { closed, open } = splitPath(d);
    if (closed) out.push({ d: closed, part: 'main', fill: true, line: false, opacity: '' });
    if (open) out.push({ d: open, part: 'main', fill: false, line: true, opacity: '' });
  } else out.push({ d, part: 'main', fill: false, line: true, opacity: '' });
  return out;
}

/** An icon-pack asset (or just its data) as a pack with every field filled in. Never throws; what it cannot read is left out. */
export function readIconPack(raw: unknown): IconPack {
  const asset: Obj = isObj(raw) ? raw : {};
  const o: Obj = isObj(asset.data) ? asset.data : asset;
  const style = oneOf(o.style, ICON_STYLES, 'outline');
  const colorsIn: Obj = isObj(o.colors) ? o.colors : {};
  const glowIn: Obj = isObj(o.glow) ? o.glow : {};
  const edgeIn: Obj = isObj(o.edge) ? o.edge : {};
  const tokensIn: Obj = isObj(o.tokens) ? o.tokens : {};
  const licenseIn: Obj = isObj(o.license) ? o.license : {};
  const glyphs: Record<string, IconShape[]> = {};
  if (isObj(o.glyphs)) {
    for (const [name, g] of Object.entries(o.glyphs).slice(0, ICON_PACK_LIMITS.glyphs)) {
      if (!ICON_NAME.test(name)) continue;
      const shapes = readShapes(g, style);
      if (shapes.length) glyphs[name] = shapes;
    }
  }
  const pack: IconPack = {
    id: ICON_PACK_ID.test(String(asset.id ?? '')) ? String(asset.id) : '',
    name: text(asset.name, 120),
    style,
    look: oneOf(o.look, ICON_LOOKS, LOOK_OF_STYLE[style]),
    grid: num(o.grid, ICON_PACK_LIMITS.grid[0], ICON_PACK_LIMITS.grid[1], 24),
    stroke: num(o.stroke, ICON_PACK_LIMITS.stroke[0], ICON_PACK_LIMITS.stroke[1], 1.75),
    linecap: oneOf(o.linecap, ['round', 'square', 'butt'] as const, 'round'),
    colors: {
      main: oneOf(colorsIn.main, ICON_COLORS, DEFAULT_COLORS.main),
      second: oneOf(colorsIn.second, ICON_COLORS, DEFAULT_COLORS.second),
      glow: oneOf(colorsIn.glow, ICON_COLORS, DEFAULT_COLORS.glow),
      edge: oneOf(colorsIn.edge, ICON_COLORS, DEFAULT_COLORS.edge),
    },
    glow: { blur: num(glowIn.blur, ICON_PACK_LIMITS.blur[0], ICON_PACK_LIMITS.blur[1], 1.2), auto: glowIn.auto === true, opacity: oneOf(glowIn.opacity, ICON_OPACITIES, '' as IconOpacity) || '' },
    edge: { width: num(edgeIn.width, ICON_PACK_LIMITS.edge[0], ICON_PACK_LIMITS.edge[1], 1.5), auto: edgeIn.auto === true },
    tokens: { stroke: tokensIn.stroke !== false, corners: tokensIn.corners === undefined ? style !== 'sharp' : tokensIn.corners === true },
    license: { set: text(licenseIn.set, 200), name: text(licenseIn.name, 40), source: text(licenseIn.source, 400), text: text(licenseIn.text, 20000) },
    glyphs,
  };
  READ.add(pack);
  return pack;
}

/** The names a pack draws. */
export function iconPackNames(pack: IconPack): string[] {
  return Object.keys(pack.glyphs);
}

/* ------------------------------------------------------------------ drawing */

const kebab = (token: string): string => token.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
/** A color a theme hands in, kept only when it is a plain color value (it goes into markup). */
const SAFE_COLOR = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,30}|(rgba?|hsla?|oklch|oklab|lab|lch|color|color-mix)\([a-zA-Z0-9#%.,/ +()-]{1,160}\))$/;

/** The color a named part is drawn in: the theme's own value when a theme is given, else the page's live token. */
export function iconColor(pack: IconPack, part: IconPart, theme?: IconTheme): string {
  const token = pack.colors[part];
  const given = theme?.colors;
  if (given) {
    const v = token === 'current' ? given.current ?? given.text : given[token];
    if (typeof v === 'string' && SAFE_COLOR.test(v.trim())) return v.trim();
  }
  return token === 'current' ? 'currentColor' : `var(--fx-${kebab(token)})`;
}

function iconOpacity(name: IconOpacity | '', theme?: IconTheme): string {
  if (!name) return '';
  const v = theme?.opacity?.[name];
  return typeof v === 'number' && Number.isFinite(v) ? n(Math.min(1, Math.max(0, v))) : `var(--fx-opacity-${name})`;
}

/**
 * One icon of a pack as an SVG string, or null when the pack does not draw that name. Bottom to top: the edge
 * (a pack with `edge.auto`), the glow (a pack with `glow.auto`), then the icon's own shapes in their order.
 */
export function drawIcon(packIn: IconPack | unknown, name: string, opts: DrawOptions = {}): string | null {
  const pack = isObj(packIn) && READ.has(packIn) ? (packIn as unknown as IconPack) : readIconPack(packIn);
  const shapes = Object.prototype.hasOwnProperty.call(pack.glyphs, name) ? pack.glyphs[name] : undefined;
  if (!shapes || !shapes.length) return null;
  const theme = opts.theme;
  const stroke = pack.tokens.stroke && typeof opts.stroke === 'number' && Number.isFinite(opts.stroke) ? Math.min(ICON_PACK_LIMITS.stroke[1], Math.max(ICON_PACK_LIMITS.stroke[0], opts.stroke)) : pack.stroke;
  const soft = pack.tokens.corners && typeof opts.soft === 'boolean' ? opts.soft : pack.style !== 'sharp';
  const join = soft ? 'round' : 'miter';
  const cap = pack.tokens.corners && typeof opts.soft === 'boolean' ? (opts.soft ? 'round' : 'square') : pack.linecap;
  const glowId = `fxi-${pack.id || 'pack'}-${name}${opts.id ? `-${opts.id.replace(/[^a-zA-Z0-9_-]/g, '')}` : ''}`;
  let usesGlow = false;

  const shape = (s: IconShape, o: { color: string; extra?: number; opacity?: string; glow?: boolean; join?: string } ): string => {
    const width = (s.line ? stroke : 0) + (o.extra ?? 0);
    const attrs = [
      `d="${s.d}"`,
      `fill="${s.fill ? o.color : 'none'}"`,
      ...(width > 0 ? [`stroke="${o.color}"`, `stroke-width="${n(width)}"`, `stroke-linecap="${cap}"`, `stroke-linejoin="${o.join ?? join}"`] : []),
      ...(o.opacity ? [`opacity="${o.opacity}"`] : []),
      ...(o.glow ? [`filter="url(#${glowId})"`] : []),
    ];
    if (o.glow) usesGlow = true;
    return `<path ${attrs.join(' ')}/>`;
  };

  const mains = shapes.filter((s) => s.part === 'main');
  const out: string[] = [];
  if (pack.edge.auto) for (const s of mains) out.push(shape(s, { color: iconColor(pack, 'edge', theme), extra: pack.edge.width * 2, join: 'round' }));
  if (pack.glow.auto) for (const s of mains) out.push(shape(s, { color: iconColor(pack, 'glow', theme), opacity: iconOpacity(pack.glow.opacity, theme), glow: true }));
  for (const s of shapes) out.push(shape(s, { color: iconColor(pack, s.part, theme), opacity: iconOpacity(s.opacity, theme), glow: s.part === 'glow' }));

  const size = typeof opts.size === 'number' && opts.size > 0 ? n(opts.size) : '1em';
  const said = opts.title ? ` role="img" aria-label="${esc(opts.title)}"` : ' aria-hidden="true"';
  const defs = usesGlow ? `<defs><filter id="${glowId}" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${n(pack.glow.blur)}"/></filter></defs>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" class="fx-icon fx-icon--pack" data-icon="${name}"${pack.id ? ` data-icon-pack="${pack.id}"` : ''} viewBox="0 0 ${n(pack.grid)} ${n(pack.grid)}" width="${size}" height="${size}" fill="none"${said}>${defs}${out.join('')}</svg>`;
}

/* ------------------------------------------------------------------ loading */

export interface IconLoaderOptions {
  /** how one pack is fetched by id; left out = `<base>/<id>.json` with the page's fetch */
  fetchPack?: (id: string) => Promise<unknown>;
  /** where the pack files are served, for the default fetch */
  base?: string;
}

export interface IconLoader {
  /** the pack, fetched the first time it is asked for and never again (a failed fetch is tried again next time) */
  pack(id: string): Promise<IconPack>;
  /** one icon; fetches its pack if this is the first icon asked of it. null = the pack has no such name */
  draw(id: string, name: string, opts?: DrawOptions): Promise<string | null>;
  /** one icon of a pack that is already here, with no waiting; null = not loaded yet, or no such name */
  drawNow(id: string, name: string, opts?: DrawOptions): string | null;
  /** the pack if it is already here */
  peek(id: string): IconPack | null;
  /** ids of the packs fetched so far, in order */
  fetched(): string[];
  /** drop one pack (or all) from memory, so a changed pack is fetched again */
  forget(id?: string): void;
}

export class IconPackError extends Error {
  constructor(public readonly code: 'bad_id' | 'not_found' | 'not_a_pack', message: string) {
    super(message);
    this.name = 'IconPackError';
  }
}

/** Icon packs by id, each fetched only when one of its icons is first needed, so a page starts with none of them. */
export function createIconLoader(options: IconLoaderOptions = {}): IconLoader {
  const base = String(options.base ?? '/assets/icon-pack').replace(/\/+$/, '');
  const fetchPack = options.fetchPack ?? (async (id: string): Promise<unknown> => {
    const res = await fetch(`${base}/${id}.json`);
    if (!res.ok) throw new IconPackError('not_found', `Icon pack "${id}" could not be loaded (${res.status}).`);
    return res.json();
  });
  const ready = new Map<string, IconPack>();
  const coming = new Map<string, Promise<IconPack>>();
  const order: string[] = [];

  function pack(id: string): Promise<IconPack> {
    const here = ready.get(id);
    if (here) return Promise.resolve(here);
    const already = coming.get(id);
    if (already) return already;
    if (!ICON_PACK_ID.test(id)) return Promise.reject(new IconPackError('bad_id', `"${id}" is not an icon pack's id.`));
    order.push(id);
    const p = Promise.resolve()
      .then(() => fetchPack(id))
      .then((raw) => {
        const read = readIconPack(raw);
        if (!Object.keys(read.glyphs).length) throw new IconPackError('not_a_pack', `Icon pack "${id}" has no icons that can be drawn.`);
        if (!read.id) read.id = id;
        ready.set(id, read);
        return read;
      })
      .finally(() => { coming.delete(id); });
    coming.set(id, p);
    return p;
  }

  return {
    pack,
    draw: async (id, name, opts) => drawIcon(await pack(id), name, opts),
    drawNow: (id, name, opts) => { const p = ready.get(id); return p ? drawIcon(p, name, opts) : null; },
    peek: (id) => ready.get(id) ?? null,
    fetched: () => [...order],
    forget: (id) => { if (id === undefined) ready.clear(); else ready.delete(id); },
  };
}
