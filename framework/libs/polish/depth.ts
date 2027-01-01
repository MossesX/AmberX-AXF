/**
 * lib-polish: depth and glow (polish@1). Layers that read as layers, a soft glow on what is focused, picked, running
 * or new, hover lift and press sink, headers, dividers and accents with some character, and the helper that picks a
 * text colour that is always easy to read on an accent or status colour. Every value is a token of the contract
 * (tokens.ts) or of the look, light and dark; nothing here defines a token. Loading this file registers the pieces.
 *
 *   import './depth';                        // registers the pieces below
 *   import { polishCss } from './index';     // their stylesheet (with every other registered piece's)
 *
 * ---------------------------------------------------------------------------------------------- how to put one on
 *
 * Every piece is a class, and most have a data attribute that does the same (for code that sets attributes only).
 * The class names are the API later steps use in the shared drawing code:
 *
 * | Piece           | Put on                                   | What it does |
 * | ---             | ---                                      | --- |
 * | depth.page      | `.axf-depth-page`   `[data-fx-depth=page]`   | the page: its background, shadow and edge light |
 * | depth.card      | `.axf-depth-card`   `[data-fx-depth=card]`   | a card, grid, list, tile or photo frame |
 * | depth.raised    | `.axf-depth-raised` `[data-fx-depth=raised]` | a card that stands out (a picked tile, a pinned card) |
 * | depth.menu      | `.axf-depth-menu`   `[data-fx-depth=menu]`   | a menu, drop-down or pop-up |
 * | depth.window    | `.axf-depth-window` `[data-fx-depth=window]` | a window or dialog |
 * | depth.lift      | `.axf-depth-lift`   `[data-fx-lift]`         | lifts under the pointer (mouse and pen only): a transform and a ready shadow that fades in |
 * | depth.sink      | `.axf-depth-sink`   `[data-fx-sink]`         | sinks while pressed (finger too) |
 * | glow.focus      | `.axf-glow-focus` (shows on `:focus-visible`), or `[data-fx-glow~=focus]` set while it has the focus | a soft accent glow on what has the focus (the framework's focus ring stays) |
 * | glow.picked     | `.axf-glow-picked`  `[data-fx-glow~=picked]`  | what is picked |
 * | glow.running    | `.axf-glow-running` `[data-fx-glow~=running]` | what is running |
 * | glow.new        | `.axf-glow-new`     `[data-fx-glow~=new]`     | what is new |
 * | depth.header    | `.axf-depth-header`, its icon `.axf-depth-header-icon` | a header: an accent bar on the start side, a soft accent wash, the icon on an accent disc |
 * | depth.divider   | `.axf-depth-divider` (on an `<hr>` or an empty block) | a divider that fades in from the sides, with the accent in its middle; never a bare grey line |
 * | depth.accent    | `.axf-depth-accent`, its icon `.axf-depth-accent-icon` | the accent look of an empty screen (and anything that wants one): a soft accent glow from the top, the icon on an accent disc |
 * | depth.readable  | no class: `readableInk(background, lookVars)` | the text colour that is easy to read on an accent or status colour, in every skin, light and dark |
 *
 * A glow piece and a layer may sit on the same element (`class="axf-depth-card axf-glow-picked"`): the glow joins the
 * layer's shadow and tints its edge. A glow on anything else draws only the glow.
 *
 * ----------------------------------------------------------------------------------------------- what each reads
 *
 *   layers    `--fx-depth-<layer>-bg` (background), `--fx-depth-<layer>-edge` (edge light) and `--fx-depth-<layer>-shadow`
 *             in one box-shadow (glow first, then the edge, then the shadow), and a plain readable edge
 *             (`outline` of `--fx-border-w` in `--fx-border`, drawn inside, so nothing moves) that is always there:
 *             a skin that says no shadow and no glow (Terminal) still reads as layers, by that edge and the
 *             background. The outline takes the glow's colour while a glow is on.
 *   lift      `--fx-depth-lift` × `--fx-depth-amount`, the ready shadow is `--fx-depth-raised-shadow` on `::after`
 *             whose opacity fades (so only transform and opacity change: cheap on a phone). It uses `::after`, and
 *             the element gets `position: relative; isolation: isolate` at no specificity (its own position wins);
 *             an element that clips (`overflow: hidden`) clips the ready shadow too, so put lift on its frame.
 *   sink      `--fx-depth-sink` × `--fx-depth-amount`; the ready shadow of a lift fades out while pressed.
 *   glow      `--fx-glow-size` and `--fx-glow-<state>` × `--fx-glow-amount`, in `--fx-glow-<state>-color`.
 *   header, divider, accent   `--fx-accent`, `--fx-accent-soft`, `--fx-border`, `--fx-border-w`, `--fx-dens-gap-sm|lg`,
 *             `--fx-radius-md`, `--fx-opacity-tint` × `--fx-depth-amount` (the wash); the bar and the disc stay
 *             at any level, so a header never falls back to a bare line of grey text.
 *   times     `--fx-motion-short` and `--fx-motion-spring` only.
 *
 * -------------------------------------------------------------------------------------------------- the switches
 *
 *   glow off (`data-fx-polish-glow="off"` from setPolish) every glow piece draws nothing; layers keep their edge,
 *             background and shadow.
 *   motion off (`data-fx-polish-motion="off"`), reduced motion (`data-fx-motion="reduced"`, prefers-reduced-motion)
 *             lift and sink do not move and nothing fades; the lift's shadow still shows under the pointer.
 *   level     calm to loud scales lift, sink, glow and the header wash through the group's amount; the layers'
 *             shadow steps one layer down at calm and one layer up at loud (a shadow is the skin's, it is not a
 *             number to multiply).
 *   app turns an app's manifest turns a piece (`"depth.card": "down"`, `"glow.new": "off"`) or a whole group up or down:
 *             a group through its amount, a piece through its name on the app's root (`data-fx-polish-off|down|up`):
 *             a layer steps one down or up (off: no shadow, the edge and background stay), a glow is multiplied by
 *             the turn's number, lift and sink likewise.
 *
 * Kotlin twin deferred (Android on hold, framework/spec/PORTING.md).
 */
import { POLISH_TURNS, registerPiece, type PolishPiece } from './index';

/* ================================================================== small builders */

/** The layers, lowest first: a layer steps down or up along this ladder. */
export const DEPTH_LAYERS = Object.freeze(['page', 'card', 'raised', 'menu', 'window'] as const);
export type DepthLayer = (typeof DEPTH_LAYERS)[number];
export const GLOW_STATES = Object.freeze(['focus', 'picked', 'running', 'new'] as const);
export type GlowState = (typeof GLOW_STATES)[number];

const NONE = '0 0 0 0 transparent';
const amountD = 'var(--fx-depth-amount)';
const amountG = 'var(--fx-glow-amount)';
const ease = 'var(--fx-motion-short) var(--fx-motion-spring)';
const mixPct = (color: string, pct: string, other = 'transparent') => `color-mix(in srgb, ${color} ${pct}, ${other})`;

/** `:is(…)` of the class and the data attribute of a piece. */
const layerSel = (l: DepthLayer) => `:is(.axf-depth-${l}, [data-fx-depth='${l}'])`;
const glowSel = (s: GlowState) => (s === 'focus' ? `:is(.axf-glow-focus:focus-visible, [data-fx-glow~='focus'])` : `:is(.axf-glow-${s}, [data-fx-glow~='${s}'])`);
/** Inside an app's root (or on the page's root) that turned this piece: off, down or up. */
const turned = (how: 'off' | 'down' | 'up', piece: string) => `:is(:root[data-fx-polish-${how}~='${piece}'], :root [data-fx-polish-${how}~='${piece}'])`;
const level = (id: string) => `:root[data-fx-polish-level='${id}']`;
const still = (sel: string) => `[data-fx-polish-motion='off'] ${sel}, [data-fx-motion='reduced'] ${sel}`;

const shadowOf = (l: DepthLayer) => `var(--fx-depth-${l}-shadow)`;
const step = (l: DepthLayer, by: number): DepthLayer => DEPTH_LAYERS[Math.min(DEPTH_LAYERS.length - 1, Math.max(0, DEPTH_LAYERS.indexOf(l) + by))]!;
const layerShadow = (l: DepthLayer, shadow: string) => `box-shadow: var(--axf-glow-ring), var(--fx-depth-${l}-edge), ${shadow};`;

/* ================================================================== the five layers */

const WORD: Record<DepthLayer, string> = { page: 'page', card: 'card', raised: 'raised card', menu: 'menu', window: 'window' };

function layerPiece(l: DepthLayer): PolishPiece {
  const s = layerSel(l);
  const name = `depth.${l}`;
  const css = [
    // what a glow on the same element changes (no specificity, so a glow piece wins), reset so nothing is inherited
    `:where(${s}) { --axf-glow-ring: ${NONE}; --axf-glow-edge: var(--fx-border); outline: var(--fx-border-w) solid var(--axf-glow-edge); outline-offset: calc(var(--fx-border-w) * -1); }`,
    `${s} { background-color: var(--fx-depth-${l}-bg); ${layerShadow(l, shadowOf(l))} }`,
    // the person's level: calm one layer down, loud one layer up
    `${level('calm')} ${s} { ${layerShadow(l, shadowOf(step(l, -1)))} }`,
    `${level('loud')} ${s} { ${layerShadow(l, shadowOf(step(l, 1)))} }`,
    // the app's turn of this piece (after the level, so it wins)
    `${turned('down', name)} ${s} { ${layerShadow(l, shadowOf(step(l, -1)))} }`,
    `${turned('up', name)} ${s} { ${layerShadow(l, shadowOf(step(l, 1)))} }`,
    `${turned('off', name)} ${s} { box-shadow: var(--axf-glow-ring); }`,
  ].join('\n');
  return {
    name,
    label: `A ${WORD[l]} reads as its own layer: its own background, edge light and shadow, and a plain edge that is always there`,
    tokens: [`--fx-depth-${l}-bg`, `--fx-depth-${l}-edge`, `--fx-depth-${l}-shadow`, `--fx-depth-${step(l, -1)}-shadow`, `--fx-depth-${step(l, 1)}-shadow`, '--fx-border', '--fx-border-w'],
    css,
    layer: l,
    className: `axf-depth-${l}`,
    attribute: { 'data-fx-depth': l },
  };
}

/* ================================================================== hover lift and press sink */

const LIFT = `:is(.axf-depth-lift, [data-fx-lift])`;
const SINK = `:is(.axf-depth-sink, [data-fx-sink])`;
const turnK = (piece: string, v: string) => (['down', 'up', 'off'] as const).map((how) => `${turned(how, piece)} ${v} { --axf-depth-k: ${POLISH_TURNS[how]}; }`).join('\n');

const liftPiece: PolishPiece = {
  name: 'depth.lift',
  label: 'Lifts a little under the pointer, with a shadow that fades in underneath',
  tokens: ['--fx-depth-lift', '--fx-depth-amount', '--fx-depth-raised-shadow', '--fx-motion-short', '--fx-motion-spring'],
  css: [
    `:where(${LIFT}) { position: relative; isolation: isolate; --axf-depth-k: 1; }`,
    turnK('depth.lift', LIFT),
    `${LIFT} { transition: transform ${ease}; }`,
    `${LIFT}::after { content: ''; position: absolute; inset: 0; border-radius: inherit; pointer-events: none; z-index: -1; box-shadow: var(--fx-depth-raised-shadow); opacity: 0; transition: opacity ${ease}; }`,
    `@media (hover: hover) {`,
    `  ${LIFT}:hover { transform: translateY(calc(var(--fx-depth-lift) * ${amountD} * var(--axf-depth-k) * -1)); }`,
    `  ${LIFT}:hover::after { opacity: min(1, calc(${amountD} * var(--axf-depth-k))); }`,
    `}`,
    `${still(LIFT)}, ${still(`${LIFT}::after`)} { transition: none; }`,
    `@media (hover: hover) { ${still(`${LIFT}:hover`)} { transform: none; } }`,
    `@media (prefers-reduced-motion: reduce) { ${LIFT}, ${LIFT}::after { transition: none; } ${LIFT}:hover { transform: none; } }`,
  ].join('\n'),
  className: 'axf-depth-lift',
  attribute: { 'data-fx-lift': '' },
};

const sinkPiece: PolishPiece = {
  name: 'depth.sink',
  label: 'Sinks a little while it is pressed',
  tokens: ['--fx-depth-sink', '--fx-depth-amount', '--fx-motion-short', '--fx-motion-spring'],
  css: [
    `:where(${SINK}) { --axf-sink-k: 1; }`,
    (['down', 'up', 'off'] as const).map((how) => `${turned(how, 'depth.sink')} ${SINK} { --axf-sink-k: ${POLISH_TURNS[how]}; }`).join('\n'),
    `${SINK} { transition: transform ${ease}; }`,
    `${SINK}:active { transform: translateY(calc(var(--fx-depth-sink) * ${amountD} * var(--axf-sink-k))); }`,
    `${LIFT}${SINK}:active::after { opacity: 0; }`,
    `${still(SINK)} { transition: none; }`,
    `${still(`${SINK}:active`)} { transform: none; }`,
    `@media (prefers-reduced-motion: reduce) { ${SINK} { transition: none; } ${SINK}:active { transform: none; } }`,
  ].join('\n'),
  className: 'axf-depth-sink',
  attribute: { 'data-fx-sink': '' },
};

/* ================================================================== the glows */

const GLOW_WORD: Record<GlowState, string> = { focus: 'has the focus', picked: 'is picked', running: 'is running', new: 'is new' };
const ANY_LAYER = DEPTH_LAYERS.map((l) => `.axf-depth-${l}`).concat(`[data-fx-depth]`).join(', ');

function glowPiece(s: GlowState): PolishPiece {
  const sel = glowSel(s);
  const name = `glow.${s}`;
  const strength = `min(100%, calc(var(--fx-glow-${s}) * ${amountG} * var(--axf-glow-k) * 100%))`;
  // the edge takes twice the glow's strength, so a skin with no shadow (the glow's halo drawn with it) still shows the state
  const edgeStrength = `min(100%, calc(var(--fx-glow-${s}) * ${amountG} * var(--axf-glow-k) * 200%))`;
  const color = `var(--fx-glow-${s}-color)`;
  const css = [
    `:where(${sel}) { --axf-glow-k: 1; }`,
    (['down', 'up'] as const).map((how) => `${turned(how, name)} ${sel} { --axf-glow-k: ${POLISH_TURNS[how]}; }`).join('\n'),
    `${sel} { --axf-glow-ring: 0 0 calc(var(--fx-glow-size) * ${amountG} * var(--axf-glow-k)) calc(var(--fx-border-w) * ${amountG} * var(--axf-glow-k)) ${mixPct(color, strength)}; --axf-glow-edge: ${mixPct(color, edgeStrength, 'var(--fx-border)')}; }`,
    // on anything that is not a layer the glow is its only shadow
    `${sel}:not(${ANY_LAYER}) { box-shadow: var(--axf-glow-ring); transition: box-shadow ${ease}; }`,
    // glow off (the person's switch) or this piece turned off by the app: nothing
    `[data-fx-polish-glow='off'] ${sel}, ${turned('off', name)} ${sel} { --axf-glow-ring: ${NONE}; --axf-glow-edge: var(--fx-border); }`,
    `${still(`${sel}:not(${ANY_LAYER})`)} { transition: none; }`,
    `@media (prefers-reduced-motion: reduce) { ${sel}:not(${ANY_LAYER}) { transition: none; } }`,
  ].join('\n');
  return {
    name,
    label: `A soft glow on what ${GLOW_WORD[s]}`,
    tokens: ['--fx-glow-size', `--fx-glow-${s}`, `--fx-glow-${s}-color`, '--fx-glow-amount', '--fx-border', '--fx-motion-short', '--fx-motion-spring'],
    css,
    state: s,
    className: `axf-glow-${s}`,
    attribute: { 'data-fx-glow': s },
  };
}

/* ================================================================== headers, dividers, accents */

const wash = `calc(var(--fx-opacity-tint) * min(1, ${amountD}) * 100%)`;
const bar = 'calc(var(--fx-border-w) * 3)';

const headerPiece: PolishPiece = {
  name: 'depth.header',
  label: 'A header with some character: an accent bar on the start side, a soft accent wash and its icon on an accent disc',
  tokens: ['--fx-accent', '--fx-accent-soft', '--fx-opacity-tint', '--fx-depth-amount', '--fx-border-w', '--fx-dens-gap-sm', '--fx-radius-md'],
  css: [
    `.axf-depth-header { background-image: linear-gradient(var(--fx-accent), var(--fx-accent)), linear-gradient(to right, ${mixPct('var(--fx-accent)', wash)}, transparent); background-size: ${bar} 100%, 100% 100%; background-position: 0 0, 0 0; background-repeat: no-repeat; }`,
    `[dir='rtl'] .axf-depth-header, .axf-depth-header[dir='rtl'] { background-image: linear-gradient(var(--fx-accent), var(--fx-accent)), linear-gradient(to left, ${mixPct('var(--fx-accent)', wash)}, transparent); background-position: 100% 0, 0 0; }`,
    `.axf-depth-header-icon { display: inline-grid; place-items: center; padding: var(--fx-dens-gap-sm); border-radius: var(--fx-radius-md); background: var(--fx-accent-soft); color: var(--fx-accent); }`,
  ].join('\n'),
  className: 'axf-depth-header',
  parts: { icon: 'axf-depth-header-icon' },
};

const dividerPiece: PolishPiece = {
  name: 'depth.divider',
  label: 'A divider that fades in from the sides with the accent in its middle, never a bare grey line',
  tokens: ['--fx-accent', '--fx-border', '--fx-border-w', '--fx-opacity-muted'],
  css: [
    `.axf-depth-divider { border: 0; height: var(--fx-border-w); background: linear-gradient(to right, transparent, var(--fx-border) 20%, ${mixPct('var(--fx-accent)', 'calc(var(--fx-opacity-muted) * 100%)', 'var(--fx-border)')} 50%, var(--fx-border) 80%, transparent); }`,
    `.axf-depth-divider[aria-orientation='vertical'] { height: auto; width: var(--fx-border-w); align-self: stretch; background: linear-gradient(to bottom, transparent, var(--fx-border) 20%, ${mixPct('var(--fx-accent)', 'calc(var(--fx-opacity-muted) * 100%)', 'var(--fx-border)')} 50%, var(--fx-border) 80%, transparent); }`,
  ].join('\n'),
  className: 'axf-depth-divider',
};

const accentPiece: PolishPiece = {
  name: 'depth.accent',
  label: 'The accent look of an empty screen: a soft accent glow from the top and its icon on an accent disc',
  tokens: ['--fx-accent', '--fx-accent-soft', '--fx-opacity-tint', '--fx-depth-amount', '--fx-border-w', '--fx-dens-gap-lg', '--fx-radius-lg'],
  css: [
    `.axf-depth-accent { background-image: radial-gradient(ellipse at top, ${mixPct('var(--fx-accent)', wash)}, transparent 70%); }`,
    `.axf-depth-accent-icon { display: inline-grid; place-items: center; padding: var(--fx-dens-gap-lg); border-radius: var(--fx-radius-lg); background: var(--fx-accent-soft); color: var(--fx-accent); box-shadow: inset 0 0 0 var(--fx-border-w) ${mixPct('var(--fx-accent)', 'calc(var(--fx-opacity-tint) * 100%)')}; }`,
  ].join('\n'),
  className: 'axf-depth-accent',
  parts: { icon: 'axf-depth-accent-icon' },
};

/* ================================================================== readable text on accent and status colours */

/** The colours a background can be: the accent and the status colours of the look. */
export const INK_BACKGROUNDS = Object.freeze(['accent', 'success', 'warning', 'danger', 'info'] as const);
export type InkBackground = (typeof INK_BACKGROUNDS)[number];
/** The look's colours a text may take, in the order they are tried (the skin's own text-on-accent first). */
export const INK_CANDIDATES = Object.freeze(['accent-text', 'text', 'bg', 'surface', 'surface2', 'surface3'] as const);
/** WCAG AA for ordinary text. */
export const READABLE_MIN = 4.5;

type Rgb = [number, number, number];
/** The look's compiled variables of one side (`{ ...look.vars.base, ...look.vars[scheme] }`). */
export type LookColors = Record<string, string | undefined>;

/** A colour of the look as red, green and blue (0 … 255): hex, the rgb and rgba functions, or a var() of another look colour. Null when it cannot be read. */
export function colorOf(value: string | undefined, vars: LookColors = {}, depth = 0): Rgb | null {
  if (typeof value !== 'string' || depth > 8) return null;
  const v = value.trim();
  const ref = v.match(/^var\((--fx-[a-z0-9-]+)\)$/i);
  if (ref) return colorOf(vars[ref[1]!], vars, depth + 1);
  const hex = v.match(/^#([0-9a-f]{3,8})$/i);
  if (hex) {
    let h = hex[1]!;
    if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
  }
  const fn = v.match(/^rgba?\(([^)]+)\)$/i);
  if (fn) {
    const n = fn[1]!.split(/[\s,/]+/).filter(Boolean).slice(0, 3).map((x) => (x.endsWith('%') ? parseFloat(x) * 2.55 : parseFloat(x)));
    return n.length === 3 && n.every(Number.isFinite) ? (n.map((x) => Math.max(0, Math.min(255, x))) as Rgb) : null;
  }
  return null;
}

const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
/** WCAG relative luminance. */
export const luminance = (c: Rgb): number => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
/** WCAG contrast ratio of two colours (1 … 21). */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** `a` laid over `b` at `alpha` (what color-mix(in srgb, a x%, transparent) over b shows). */
export const over = (a: Rgb, b: Rgb, alpha: number): Rgb => a.map((v, i) => v * alpha + b[i]! * (1 - alpha)) as Rgb;

export interface Ink {
  /** the look variable the text takes */
  token: string;
  /** as CSS: `var(--fx-…)` */
  css: string;
  /** its contrast on the background */
  ratio: number;
  /** whether it reaches READABLE_MIN */
  ok: boolean;
}

/**
 * The text colour that is easy to read on an accent or status colour of the look, in this skin and this side: the
 * first of INK_CANDIDATES that reaches the minimum (the skin's own text-on-accent when it does), else the one that
 * reads best. `tint: true` is the soft form of the colour (the colour at `--fx-opacity-tint` over `--fx-surface`,
 * the way a soft status badge is drawn). `background` may also be any colour the look can read (hex or the rgb function).
 */
export function readableInk(background: InkBackground | string, vars: LookColors, o: { tint?: boolean; min?: number } = {}): Ink {
  const min = o.min ?? READABLE_MIN;
  let bg = colorOf((INK_BACKGROUNDS as readonly string[]).includes(background) ? vars[`--fx-${background}`] : background, vars);
  if (bg && o.tint) {
    const surface = colorOf(vars['--fx-surface'], vars);
    const a = Number.parseFloat(String(vars['--fx-opacity-tint'] ?? ''));
    bg = surface && Number.isFinite(a) ? over(bg, surface, Math.max(0, Math.min(1, a))) : null;
  }
  const first = INK_CANDIDATES[0];
  if (!bg) return { token: `--fx-${first}`, css: `var(--fx-${first})`, ratio: Number.NaN, ok: false };
  let best: Ink | null = null;
  for (const c of INK_CANDIDATES) {
    const ink = colorOf(vars[`--fx-${c}`], vars);
    if (!ink) continue;
    const ratio = contrastRatio(bg, ink);
    const here: Ink = { token: `--fx-${c}`, css: `var(--fx-${c})`, ratio, ok: ratio >= min };
    if (here.ok) return here;
    if (!best || ratio > best.ratio) best = here;
  }
  return best ?? { token: `--fx-${first}`, css: `var(--fx-${first})`, ratio: Number.NaN, ok: false };
}

/** Every accent and status colour of a look with its readable text, solid and soft. */
export function readableInks(vars: LookColors): Record<InkBackground, { solid: Ink; tint: Ink }> {
  return Object.fromEntries(INK_BACKGROUNDS.map((b) => [b, { solid: readableInk(b, vars), tint: readableInk(b, vars, { tint: true }) }])) as Record<InkBackground, { solid: Ink; tint: Ink }>;
}

/** The style of a badge, chip or banner on an accent or status colour: its background and a text that reads on it. */
export function inkStyle(background: InkBackground, vars: LookColors, o: { tint?: boolean } = {}): { background: string; color: string } {
  const fill = o.tint ? mixPct(`var(--fx-${background})`, 'calc(var(--fx-opacity-tint) * 100%)', 'var(--fx-surface)') : `var(--fx-${background})`;
  return { background: fill, color: readableInk(background, vars, o).css };
}

const readablePiece: PolishPiece = {
  name: 'depth.readable',
  label: 'Text on an accent or status colour that is always easy to read, in every skin, light and dark',
  tokens: ['--fx-accent', '--fx-success', '--fx-warning', '--fx-danger', '--fx-info', '--fx-accent-text', '--fx-text', '--fx-bg', '--fx-surface', '--fx-surface2', '--fx-surface3', '--fx-opacity-tint'],
  readableInk,
  readableInks,
  inkStyle,
};

/* ================================================================== registered */

/** Every piece of this file, in the order they are registered (the glows after the layers, so a glow joins a layer). */
export const DEPTH_PIECES: readonly PolishPiece[] = Object.freeze([
  ...DEPTH_LAYERS.map(layerPiece),
  liftPiece,
  sinkPiece,
  ...GLOW_STATES.map(glowPiece),
  headerPiece,
  dividerPiece,
  accentPiece,
  readablePiece,
]);
export const DEPTH_PIECE_NAMES = Object.freeze(DEPTH_PIECES.map((p) => p.name));

for (const p of DEPTH_PIECES) registerPiece(p);
