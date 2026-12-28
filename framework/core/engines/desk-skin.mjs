/**
 * desk-skin@1: the parts of the desktop a skin sets (Brett, Dec 26 2026, voice: "I want some skins ... make a bunch of
 * them ... change everything from icons to the title bars, whatever you call them. Status bars." And: "when you select
 * the skin, all the apps you run from the desktop need to follow it.").
 *
 * A skin (skin@1) already names its colour, style and layout themes and the assets of its control slots. This engine
 * adds the desktop's own parts, read from the skin's `data.desktop`:
 *
 *   titlebar    the window's title bar: how tall, its fill, where the name sits, how heavy, the line under it, and how
 *               it looks when the window is not on top
 *   buttons     the window's buttons: their shape and drawing, and what a hover or a press does
 *   frame       the window's edge, corners, shadow and see-through
 *   icons       the app icons on the desktop and in the dock: tile shape, fill, depth, how the names are drawn (the
 *               glyph set is the skin's icon pack, `data.iconPack`)
 *   dock        floating, edge to edge or a pill; its marks for open and on top
 *   menus       the menu bar inside a window and the right-click menus
 *   dialogs     the corners of a dialog and what is laid over the screen behind it
 *   scrollbars  how wide, and the colour of the thumb
 *   statusbar   the status bar of an app that has one and the badges row
 *   phone       in the phone app: the colour of the phone's own status and navigation bars, and of its tab bar
 *   wallpaper   the skin's own wallpaper, one for light and one for dark
 *
 * Every field is a choice from a fixed list (`DESK_SKIN_PARTS`); the first choice of each is the framework's own, which
 * is what the desktop looked like before skins set these parts. A part the skin leaves out, or one it marks with the
 * string `"framework"`, is the framework's own; a field it leaves out, or a value not on the list, is the field's
 * framework value. Nothing here is a colour, size or font: every value a choice comes to is one of the look's tokens
 * (`var(--fx-…)`) or a plain number, so a part changes with the skin's colour and style themes, light and dark.
 *
 * `deskSkin(skin)` puts a skin's parts on: the variables (`--fx-desk-*`) that join the look's compiled variables, and
 * the root attributes (`data-fx-desk-<part>-<field>`) a port's stylesheet draws the shapes from. A user's own picks
 * (window bar size, the side of the window buttons, their own wallpaper, dock and icon sizes) are not skin parts: they
 * are kept apart (desktop-look@1, dock-prefs@1) and win over the skin where the two meet.
 *
 * `deskSkinProblems(skin, ctx)` is how one is checked: every part set or marked as the framework's, every value on its
 * list, the title bar, the phone's tab bar and the status bar readable (WCAG AA) on both of the skin's colour themes,
 * the window buttons at least 3:1 against the bar, and a window button on a phone never under a finger's 44 px.
 *
 * Pure: no DOM, no file system. Part of the skins library (framework/libs/skins/library.json). Kotlin twin deferred
 * (Android on hold, spec/PORTING.md).
 */

export const DESK_SKIN_FRAME = 'desk-skin@1';
/** What a part is marked with to say it takes the framework's own. */
export const DESK_SKIN_FRAMEWORK = 'framework';

/** The skin's own wallpapers: each drawn by a port from the look's colour tokens only. */
export const DESK_WALL_STYLES = Object.freeze([
  'aurora', 'mesh', 'horizon', 'grid', 'dots', 'solid', 'scan', 'dune', 'paper', 'glass',
  // Dec 28 2026 (the fifteen new skins): quiet ones for work, and the five funny ones' own
  'studio', 'pinstripe', 'brushed', 'bloom', 'ticker', 'stone', 'blocks', 'void', 'blueprint',
  'halftone', 'construction', 'tiles', 'pixels', 'checker',
]);

/**
 * The parts a skin sets, in the order a preview shows them. Each field lists its choices; the first is the
 * framework's own. `label` and `hint` are the plain words a settings page or a report uses.
 */
export const DESK_SKIN_PARTS = Object.freeze([
  { id: 'titlebar', label: 'Title bar', hint: 'How tall, its fill, where the name sits, its lettering, and how a window that is not on top looks',
    fields: { height: ['standard', 'compact', 'tall'], fill: ['surface2', 'surface', 'bg', 'accent', 'glass', 'tint', 'gradient'], name: ['start', 'center'], weight: ['strong', 'medium', 'body'], divider: ['line', 'none', 'accent'], inactive: ['dim', 'same', 'flat'], font: ['ui', 'display', 'mono'], case: ['asis', 'caps'] } },
  { id: 'buttons', label: 'Window buttons', hint: 'Close, Minimize and Maximize: their shape and drawing, on hover and press',
    fields: { shape: ['lights', 'round', 'square', 'glyph', 'pill', 'bevel', 'pixel', 'sketch', 'block'], hover: ['tint', 'fill', 'ring', 'lift'] } },
  { id: 'frame', label: 'Window edge', hint: 'The window\'s edge, corners, shadow and see-through',
    fields: { edge: ['hairline', 'bold', 'accent', 'none', 'double', 'bevel', 'chunky', 'sketch', 'pixel', 'ink', 'neon'], corners: ['round', 'soft', 'square', 'xl', 'wobbly'], shadow: ['deep', 'soft', 'none', 'float', 'offset'], glass: ['solid', 'frosted', 'clear'] } },
  { id: 'icons', label: 'App icons', hint: 'On the desktop and in the dock: tile shape, fill, depth and how the names are drawn; the glyphs are the skin\'s icon pack',
    fields: { tile: ['squircle', 'circle', 'square', 'rounded', 'bare', 'wobbly'], fill: ['gradient', 'tone', 'outline', 'glass', 'mono', 'bevel', 'ink', 'neon'], depth: ['raised', 'flat', 'deep', 'offset'], label: ['shadow', 'plate', 'plain', 'caps', 'bubble'] } },
  { id: 'dock', label: 'Dock', hint: 'Floating, edge to edge, a pill or a shelf, and its marks for an app that is open and the one on top',
    fields: { style: ['floating', 'edge', 'pill', 'shelf'], marks: ['dot', 'bar', 'glow', 'ring'] } },
  { id: 'menus', label: 'Menus', hint: 'The menu bar inside a window and the right-click menus',
    fields: { bar: ['surface', 'surface2', 'transparent', 'tint'], corners: ['asset', 'square', 'soft', 'round', 'bubble', 'wobbly'] } },
  { id: 'dialogs', label: 'Dialogs', hint: 'A dialog\'s corners and what is laid over the screen behind it',
    fields: { corners: ['asset', 'square', 'soft', 'xl', 'wobbly'], scrim: ['asset', 'dim', 'blur', 'clear'] } },
  { id: 'scrollbars', label: 'Scroll bars', hint: 'How wide, and the colour of the thumb',
    fields: { width: ['thin', 'auto'], thumb: ['muted', 'accent', 'text', 'border'] } },
  { id: 'statusbar', label: 'Status bar and badges', hint: 'The status bar of an app that has one, and the row of badges',
    fields: { fill: ['surface2', 'surface', 'bg', 'tint'], divider: ['line', 'none', 'accent'], badges: ['pill', 'square', 'dot', 'stamp'] } },
  { id: 'phone', label: 'Phone bars', hint: 'In the phone app: the phone\'s own status and navigation bars, and the tab bar',
    fields: { status: ['bg', 'surface', 'surface2', 'accent'], nav: ['bg', 'surface', 'surface2'], tabs: ['surface', 'surface2', 'bg', 'accent'] } },
  { id: 'wallpaper', label: 'Wallpaper', hint: 'The skin\'s own wallpaper for light and for dark (a wallpaper of the person\'s own wins)',
    fields: { light: DESK_WALL_STYLES, dark: DESK_WALL_STYLES } },
  // Dec 28 2026: the edge every control on the desktop is drawn with (buttons, fields, chips, cards, menus, dialogs)
  // and how a button's words are set. `asset` keeps what the skin's control assets say.
  { id: 'controls', label: 'Controls', hint: 'The edge of buttons, fields, chips, cards, menus and dialogs, and how a button\'s words are set',
    fields: { edge: ['asset', 'ink', 'sketch', 'bevel', 'pixel', 'glow'], labels: ['asset', 'caps'] } },
]);
export const DESK_SKIN_PART_IDS = Object.freeze(DESK_SKIN_PARTS.map((p) => p.id));

/** The framework's own value of every field: the first choice. */
export const DESK_SKIN_DEFAULTS = Object.freeze(Object.fromEntries(DESK_SKIN_PARTS.map((p) => [p.id, Object.freeze(Object.fromEntries(Object.entries(p.fields).map(([k, list]) => [k, list[0]])))])));

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const partOf = (id) => DESK_SKIN_PARTS.find((p) => p.id === id);

/**
 * A skin's parts as they are worn: every part, every field, each the skin's value where it is on the list and the
 * framework's otherwise. `from[part]` says whose it is: `skin`, or `framework` (marked so, or left out).
 */
export function deskSkinParts(skin) {
  const d = isObj(skin?.data?.desktop) ? skin.data.desktop : {};
  const parts = {};
  const from = {};
  for (const p of DESK_SKIN_PARTS) {
    const own = isObj(d[p.id]) ? d[p.id] : null;
    from[p.id] = own ? 'skin' : DESK_SKIN_FRAMEWORK;
    parts[p.id] = Object.fromEntries(Object.entries(p.fields).map(([k, list]) => [k, own && list.includes(own[k]) ? own[k] : list[0]]));
  }
  return { parts, from };
}

/* ------------------------------------------------------------------ what each choice comes to (tokens only) */

/** (no shadow is a shadow of nothing, so it can be listed with another one, the tile's inset edge) */
const NO_SHADOW = '0 0 0 0 transparent';
const mix = (token, opacity) => `color-mix(in srgb, var(${token}) calc(var(${opacity}) * 100%), transparent)`;
/** A colour token laid over transparent at `k` times the look's tint (a wallpaper's soft colour). */
const tint = (token, k) => `color-mix(in srgb, var(${token}) calc(var(--fx-opacity-tint) * ${k}%), transparent)`;
/** The look's border width times `k` (every line of a part is a multiple of it). */
const bw = (k) => (k === 1 ? 'var(--fx-border-w)' : `calc(var(--fx-border-w) * ${k})`);
/** A fill as a plain colour; the stylesheet mixes it with its surface's transparency token (and the part's own see-through). */
const FILL = {
  surface2: 'var(--fx-surface2)',
  surface: 'var(--fx-surface)',
  bg: 'var(--fx-bg)',
  accent: 'var(--fx-accent)',
  glass: 'var(--fx-surface)',
  tint: 'color-mix(in srgb, var(--fx-accent) calc(var(--fx-opacity-tint) * 100%), var(--fx-surface))',
  // a gradient is drawn over its accent (--fx-desk-title-image); its plain colour is the accent
  gradient: 'var(--fx-accent)',
  transparent: 'transparent',
};
/** How see-through a fill is, on top of its surface's own transparency token: glass lets the desktop through. */
const FILL_ALPHA = (fill) => (fill === 'glass' ? 'var(--fx-opacity-glass)' : '1');
const TEXT_ON = (fill) => (fill === 'accent' || fill === 'gradient' ? 'var(--fx-accent-text)' : 'var(--fx-text)');
const LINE = { line: 'var(--fx-border)', none: 'transparent', accent: 'var(--fx-accent)' };
const TITLE_SCALE = { standard: '1', compact: '0.85', tall: '1.25' };
const TITLE_FONT = { ui: 'var(--fx-font)', display: 'var(--fx-font-display)', mono: 'var(--fx-font-mono)' };
/** The gradient of a `gradient` title bar: the accent into the accent half way to the info colour. */
const TITLE_GRADIENT = 'linear-gradient(90deg, var(--fx-accent), color-mix(in srgb, var(--fx-accent), var(--fx-info)))';
/** A hand-drawn edge: corners a little different from each other, as a pen draws them (shares of the box's own size). */
const WOBBLY = '1.4% 3.8% 2% 3.2% / 4.6% 1.8% 5.2% 2.4%';
const BTN_RADIUS = { lights: '999px', round: '999px', square: 'var(--fx-radius-sm)', glyph: 'var(--fx-radius-md)', pill: '999px', bevel: 'var(--fx-radius-sm)', pixel: '0', sketch: '42% 50% 38% 52% / 52% 40% 50% 42%', block: '0' };
const WIN_RADIUS = { round: 'calc(var(--fx-radius-lg) * 1.6)', soft: 'var(--fx-radius-lg)', square: '0', xl: 'calc(var(--fx-radius-lg) * 2.4)', wobbly: WOBBLY };
/** A raised edge of `k` border widths: lit from the top left, shaded at the bottom right (the look's own colours). */
const bevel = (k) => `inset ${bw(k)} ${bw(k)} 0 0 ${mix('--fx-accent-text', '--fx-opacity-muted')}, inset calc(var(--fx-border-w) * -${k}) calc(var(--fx-border-w) * -${k}) 0 0 var(--fx-shadow)`;
/** Pixel steps: a line on each side with the corner pixels left out, so the corners are stepped like an old game's. */
const pixelEdge = (token) => `0 ${bw(-2)} 0 0 var(${token}), 0 ${bw(2)} 0 0 var(${token}), ${bw(-2)} 0 0 0 var(${token}), ${bw(2)} 0 0 0 var(${token})`;
const neonGlow = (opacity) => `0 0 calc(var(--fx-space) * 1.4) ${mix('--fx-accent', opacity)}, inset 0 0 calc(var(--fx-space) * 0.8) ${mix('--fx-accent', '--fx-opacity-tint')}`;
/**
 * A window's edge: its width, colour and line style, and what is drawn with it as shadows (a bevel, a second pen
 * stroke, pixel steps, a neon tube), for the window on top and the ones behind.
 */
const WIN_EDGE = {
  hairline: { w: bw(1), color: 'var(--fx-border)', style: 'solid', ring: [NO_SHADOW, NO_SHADOW] },
  bold: { w: bw(2), color: 'var(--fx-border)', style: 'solid', ring: [NO_SHADOW, NO_SHADOW] },
  accent: { w: bw(1), color: 'color-mix(in srgb, var(--fx-accent) calc(var(--fx-opacity-muted) * 100%), var(--fx-border))', style: 'solid', ring: [NO_SHADOW, NO_SHADOW] },
  none: { w: '0', color: 'var(--fx-border)', style: 'solid', ring: [NO_SHADOW, NO_SHADOW] },
  double: { w: bw(3), color: 'color-mix(in srgb, var(--fx-accent) calc(var(--fx-opacity-muted) * 100%), var(--fx-border))', style: 'double', ring: [NO_SHADOW, NO_SHADOW] },
  bevel: { w: bw(1), color: 'var(--fx-border)', style: 'solid', ring: [bevel(1.5), bevel(1.5)] },
  chunky: { w: bw(1), color: 'var(--fx-text)', style: 'solid', ring: [bevel(3), bevel(3)] },
  sketch: { w: bw(2), color: 'var(--fx-text)', style: 'solid', ring: [`${bw(1.5)} ${bw(-1)} 0 ${bw(-0.5)} ${mix('--fx-text', '--fx-opacity-muted')}`, `${bw(1)} ${bw(-1)} 0 ${bw(-0.5)} ${mix('--fx-text', '--fx-opacity-muted')}`] },
  pixel: { w: '0', color: 'var(--fx-text)', style: 'solid', ring: [pixelEdge('--fx-text'), pixelEdge('--fx-text')] },
  ink: { w: bw(2.5), color: 'var(--fx-text)', style: 'solid', ring: [NO_SHADOW, NO_SHADOW] },
  neon: { w: bw(1.5), color: 'var(--fx-accent)', style: 'solid', ring: [neonGlow('--fx-opacity-muted'), neonGlow('--fx-opacity-tint')] },
};
/** A hard shadow with no blur, set off to the bottom right, as printed (`k` border widths). */
const offset = (k) => `${bw(k)} ${bw(k)} 0 0 ${mix('--fx-text', '--fx-opacity-muted')}`;
const WIN_SHADOW = { deep: ['var(--fx-shadow-lg)', 'var(--fx-shadow-md)'], soft: ['var(--fx-shadow-md)', 'var(--fx-shadow-sm)'], none: [NO_SHADOW, NO_SHADOW], float: ['var(--fx-shadow-lg), var(--fx-shadow-md)', 'var(--fx-shadow-sm)'], offset: [offset(5), offset(3)] };
/** The window's see-through (on top of the settings surface's own token) and what is blurred behind it. */
const WIN_GLASS = {
  solid: ['1', 'var(--fx-backdrop-settings)'],
  frosted: ['var(--fx-opacity-glass)', 'blur(var(--fx-blur)) saturate(1.3)'],
  clear: ['calc(var(--fx-opacity-glass) * 0.7)', 'blur(calc(var(--fx-blur) * 1.6)) saturate(1.5)'],
};
const TILE_ROUND = { squircle: '0.26', circle: '0.5', square: '0.08', rounded: '0.16', bare: '0.26', wobbly: '0.4' };
/** A tile's corners as shares of its own size (a hand-drawn tile has four different ones). */
const TILE_SHAPE = { squircle: '26%', circle: '50%', square: '8%', rounded: '16%', bare: '26%', wobbly: '38% 48% 34% 44% / 44% 34% 48% 38%' };
const TILE_SHADOW = { raised: 'var(--fx-shadow-md)', flat: NO_SHADOW, deep: 'var(--fx-shadow-lg)', offset: offset(3) };
const MENU_BAR = { surface: FILL.surface, surface2: FILL.surface2, transparent: 'transparent', tint: FILL.tint };
const BIG = 'calc(var(--fx-radius-lg) * 1.8)';
/** Corners of a menu or a dialog. A bubble is round with the corner by the pointer sharp, like a speech bubble's. */
const CORNERS = { square: '0', soft: 'var(--fx-radius-md)', round: 'var(--fx-radius-lg)', xl: BIG, bubble: `var(--fx-radius-sm) ${BIG} ${BIG} ${BIG}`, wobbly: '3% 7% 4% 8% / 8% 4% 9% 5%' };
const THUMB = { muted: 'var(--fx-muted) transparent', accent: 'var(--fx-accent) transparent', text: 'var(--fx-text) transparent', border: 'var(--fx-border) transparent' };
const BADGE_RADIUS = { pill: '999px', square: 'var(--fx-radius-sm)', dot: '999px', stamp: '0' };
const PHONE = { bg: 'var(--fx-bg)', surface: 'var(--fx-surface)', surface2: 'var(--fx-surface2)', accent: 'var(--fx-accent)' };
/**
 * The edge every control is drawn with (desk-skin@1 controls.edge): width, colour, corners and what is drawn under it.
 * A sketched control's corners differ a little from each other in the look's own radius (never shares of its size: a
 * tall card would turn into a blob).
 */
const CONTROL_EDGE = {
  asset: { w: bw(1), color: 'var(--fx-border)', radius: 'var(--fx-radius-md)', shadow: NO_SHADOW },
  ink: { w: bw(2), color: 'var(--fx-text)', radius: 'var(--fx-radius-md)', shadow: offset(2) },
  sketch: { w: bw(2), color: 'var(--fx-text)', radius: 'calc(var(--fx-radius-md) * 1.1) calc(var(--fx-radius-md) * 2) calc(var(--fx-radius-md) * 1.4) calc(var(--fx-radius-md) * 2.3) / calc(var(--fx-radius-md) * 2.2) calc(var(--fx-radius-md) * 1.2) calc(var(--fx-radius-md) * 2) calc(var(--fx-radius-md) * 1.5)', shadow: `${bw(1)} ${bw(-1)} 0 ${bw(-0.5)} ${mix('--fx-text', '--fx-opacity-muted')}` },
  bevel: { w: bw(1), color: 'var(--fx-border)', radius: 'var(--fx-radius-sm)', shadow: bevel(2) },
  pixel: { w: '0', color: 'var(--fx-text)', radius: '0', shadow: pixelEdge('--fx-text') },
  glow: { w: bw(1.5), color: 'var(--fx-accent)', radius: 'var(--fx-radius-md)', shadow: `0 0 calc(var(--fx-space) * 1.2) ${mix('--fx-accent', '--fx-opacity-muted')}` },
};

/**
 * The skin's wallpapers, one for each of DESK_WALL_STYLES, as a `background` value drawn from the look's colour and
 * size tokens only. A port lays the side's one on the desktop (`--fx-desk-wall`); the skin cards draw it too.
 */
const U = 'var(--fx-size-button-height)';
const u = (k) => `calc(${U} * ${k})`;
export const DESK_WALLS = Object.freeze({
  aurora: `radial-gradient(ellipse at 12% 8%, ${tint('--fx-accent', 300)}, transparent 55%), radial-gradient(ellipse at 92% 18%, ${tint('--fx-info', 300)}, transparent 50%), radial-gradient(ellipse at 70% 105%, ${tint('--fx-success', 300)}, transparent 55%), radial-gradient(ellipse at 0% 100%, ${tint('--fx-danger', 100)}, transparent 45%), linear-gradient(165deg, var(--fx-surface2), var(--fx-bg))`,
  mesh: `radial-gradient(at 18% 22%, ${tint('--fx-accent', 400)}, transparent 48%), radial-gradient(at 82% 28%, ${tint('--fx-info', 350)}, transparent 46%), radial-gradient(at 55% 92%, ${tint('--fx-danger', 250)}, transparent 50%), conic-gradient(from 200deg at 60% 40%, var(--fx-surface2), var(--fx-bg), var(--fx-surface2))`,
  horizon: `radial-gradient(ellipse 60% 30% at 50% 62%, ${tint('--fx-accent', 250)}, transparent 70%), linear-gradient(180deg, color-mix(in srgb, var(--fx-info) calc(var(--fx-opacity-tint) * 180%), var(--fx-bg)) 0%, var(--fx-bg) 60%, color-mix(in srgb, var(--fx-accent) calc(var(--fx-opacity-tint) * 120%), var(--fx-bg)) 100%)`,
  grid: `linear-gradient(${mix('--fx-border', '--fx-opacity-muted')} var(--fx-border-w), transparent var(--fx-border-w)) 0 0 / ${u(1.5)} ${u(1.5)}, linear-gradient(90deg, ${mix('--fx-border', '--fx-opacity-muted')} var(--fx-border-w), transparent var(--fx-border-w)) 0 0 / ${u(1.5)} ${u(1.5)}, radial-gradient(ellipse at 50% 0%, ${tint('--fx-accent', 120)}, transparent 70%), var(--fx-bg)`,
  dots: `radial-gradient(circle, ${tint('--fx-accent', 250)} ${bw(1.4)}, transparent ${bw(2)}) 0 0 / ${u(0.8)} ${u(0.8)}, radial-gradient(ellipse at 80% 10%, ${tint('--fx-info', 200)}, transparent 55%), linear-gradient(170deg, var(--fx-surface2), var(--fx-bg))`,
  solid: 'radial-gradient(ellipse at 50% 35%, var(--fx-surface2), var(--fx-bg) 75%)',
  scan: `repeating-linear-gradient(0deg, ${tint('--fx-accent', 50)} 0, ${tint('--fx-accent', 50)} var(--fx-border-w), transparent var(--fx-border-w), transparent ${bw(3)}), radial-gradient(ellipse at 50% 45%, ${tint('--fx-accent', 120)}, transparent 70%), var(--fx-bg)`,
  dune: `radial-gradient(ellipse 140% 55% at 25% 100%, ${tint('--fx-warning', 260)}, transparent 62%), radial-gradient(ellipse 120% 45% at 85% 100%, ${tint('--fx-accent', 220)}, transparent 60%), linear-gradient(180deg, var(--fx-surface2), var(--fx-bg))`,
  paper: `radial-gradient(ellipse at 0% 0%, ${tint('--fx-success', 120)}, transparent 50%), radial-gradient(ellipse at 100% 100%, ${mix('--fx-text', '--fx-opacity-hover')}, transparent 55%), linear-gradient(180deg, var(--fx-surface), var(--fx-surface2))`,
  glass: `radial-gradient(circle at 22% 30%, ${tint('--fx-info', 380)}, transparent 34%), radial-gradient(circle at 76% 62%, ${tint('--fx-accent', 380)}, transparent 38%), radial-gradient(circle at 60% 12%, ${tint('--fx-success', 260)}, transparent 28%), linear-gradient(135deg, var(--fx-surface2), var(--fx-bg))`,
  // one soft light from above, the rest left quiet (lots of room)
  studio: 'radial-gradient(ellipse 120% 70% at 50% -10%, var(--fx-surface), transparent 70%), linear-gradient(180deg, var(--fx-surface2), var(--fx-bg))',
  // fine upright rules, as on a good suit
  pinstripe: `repeating-linear-gradient(90deg, ${mix('--fx-border', '--fx-opacity-muted')} 0 var(--fx-border-w), transparent var(--fx-border-w) ${u(0.6)}), radial-gradient(ellipse at 50% 0%, ${tint('--fx-accent', 80)}, transparent 70%), linear-gradient(180deg, var(--fx-surface2), var(--fx-bg))`,
  // brushed metal: close level streaks
  brushed: `repeating-linear-gradient(0deg, ${mix('--fx-text', '--fx-opacity-hover')} 0 var(--fx-border-w), transparent var(--fx-border-w) ${bw(3)}), repeating-linear-gradient(0deg, transparent 0 ${bw(7)}, ${mix('--fx-text', '--fx-opacity-hover')} ${bw(7)} ${bw(8)}), linear-gradient(170deg, var(--fx-surface3), var(--fx-bg))`,
  // large soft blooms of colour under glass
  bloom: `radial-gradient(ellipse 55% 45% at 24% 32%, ${tint('--fx-accent', 520)}, transparent 70%), radial-gradient(ellipse 50% 50% at 78% 70%, ${tint('--fx-info', 460)}, transparent 72%), radial-gradient(ellipse 40% 30% at 62% 8%, ${tint('--fx-success', 300)}, transparent 70%), linear-gradient(135deg, var(--fx-surface2), var(--fx-bg))`,
  // a chart's grid: close level lines and wide upright ones
  ticker: `linear-gradient(${mix('--fx-border', '--fx-opacity-muted')} var(--fx-border-w), transparent var(--fx-border-w)) 0 0 / 100% ${u(0.75)}, linear-gradient(90deg, ${mix('--fx-border', '--fx-opacity-muted')} var(--fx-border-w), transparent var(--fx-border-w)) 0 0 / ${u(3)} 100%, radial-gradient(ellipse at 100% 0%, ${tint('--fx-success', 100)}, transparent 50%), var(--fx-bg)`,
  // warm stone: a few soft veins and patches
  stone: `radial-gradient(circle at 18% 28%, ${mix('--fx-text', '--fx-opacity-hover')}, transparent 26%), radial-gradient(circle at 72% 58%, ${tint('--fx-warning', 140)}, transparent 34%), radial-gradient(circle at 38% 86%, ${mix('--fx-text', '--fx-opacity-hover')}, transparent 30%), linear-gradient(115deg, transparent 46%, ${mix('--fx-text', '--fx-opacity-hover')} 46.4%, transparent 47%), linear-gradient(170deg, var(--fx-surface2), var(--fx-bg))`,
  // big flat blocks of colour, no shading
  blocks: `linear-gradient(var(--fx-accent), var(--fx-accent)) 100% 100% / 38% 34% no-repeat, linear-gradient(var(--fx-info), var(--fx-info)) 100% 0 / 14% 66% no-repeat, linear-gradient(var(--fx-danger), var(--fx-danger)) 62% 100% / 12% 22% no-repeat, var(--fx-bg)`,
  // the page colour and nothing else (true black on an OLED phone)
  void: 'var(--fx-bg)',
  // a drawing office's paper: a fine grid inside a coarse one
  blueprint: `linear-gradient(${tint('--fx-accent', 160)} var(--fx-border-w), transparent var(--fx-border-w)) 0 0 / ${u(2)} ${u(2)}, linear-gradient(90deg, ${tint('--fx-accent', 160)} var(--fx-border-w), transparent var(--fx-border-w)) 0 0 / ${u(2)} ${u(2)}, linear-gradient(${tint('--fx-accent', 60)} var(--fx-border-w), transparent var(--fx-border-w)) 0 0 / ${u(0.5)} ${u(0.5)}, linear-gradient(90deg, ${tint('--fx-accent', 60)} var(--fx-border-w), transparent var(--fx-border-w)) 0 0 / ${u(0.5)} ${u(0.5)}, var(--fx-bg)`,
  // a comic's printed dots, with a burst of rays behind the corner (still: nothing moves)
  halftone: `radial-gradient(circle, ${tint('--fx-accent', 320)} 24%, transparent 26%) 0 0 / ${u(0.6)} ${u(0.6)}, radial-gradient(circle, ${tint('--fx-accent', 320)} 24%, transparent 26%) ${u(0.3)} ${u(0.3)} / ${u(0.6)} ${u(0.6)}, repeating-conic-gradient(from 0deg at 88% 12%, ${tint('--fx-warning', 40)} 0 7deg, transparent 7deg 20deg), var(--fx-bg)`,
  // construction paper: the colour of the page with its fibres
  construction: `repeating-linear-gradient(33deg, ${mix('--fx-text', '--fx-opacity-hover')} 0 var(--fx-border-w), transparent var(--fx-border-w) ${bw(9)}), repeating-linear-gradient(-58deg, ${mix('--fx-surface', '--fx-opacity-tint')} 0 var(--fx-border-w), transparent var(--fx-border-w) ${bw(13)}), radial-gradient(ellipse at 50% 50%, transparent 60%, ${mix('--fx-text', '--fx-opacity-hover')}), var(--fx-bg)`,
  // a home page's tiled background: diamonds in two colours, over and over
  tiles: `conic-gradient(from 45deg, ${tint('--fx-accent', 220)} 25%, transparent 0 50%, ${tint('--fx-info', 220)} 0 75%, transparent 0) 0 0 / ${u(1.2)} ${u(1.2)}, radial-gradient(circle, ${tint('--fx-warning', 400)} 12%, transparent 14%) ${u(0.6)} ${u(0.6)} / ${u(1.2)} ${u(1.2)}, var(--fx-bg)`,
  // an old game's screen: big pixels in two shades, a ground of blocks along the bottom
  pixels: `linear-gradient(0deg, ${tint('--fx-success', 320)} 0 ${u(1.5)}, transparent ${u(1.5)}), conic-gradient(${tint('--fx-success', 160)} 25%, transparent 0 50%, ${tint('--fx-success', 160)} 0 75%, transparent 0) 0 100% / ${u(0.75)} ${u(0.75)} repeat-x, conic-gradient(${tint('--fx-accent', 90)} 25%, transparent 0 50%, ${tint('--fx-accent', 90)} 0 75%, transparent 0) 0 0 / ${u(0.5)} ${u(0.5)}, var(--fx-bg)`,
  // a diner: the wall's colour with a neon glow up top, a checkerboard floor below
  checker: `radial-gradient(ellipse 46% 26% at 50% 22%, ${tint('--fx-accent', 280)}, transparent 72%), linear-gradient(var(--fx-bg) 0 56%, transparent 56%), conic-gradient(${mix('--fx-text', '--fx-opacity-muted')} 25%, var(--fx-surface) 0 50%, ${mix('--fx-text', '--fx-opacity-muted')} 0 75%, var(--fx-surface) 0) 0 0 / ${u(1.4)} ${u(1.4)}`,
});

/**
 * Put a skin's parts on: the variables the look compiles with (every `--fx-desk-*` token, always all of them, so a
 * port never reads a gap) and the root attributes the stylesheet draws shapes from. The scroll-bar variables are the
 * framework's own (`--fx-scrollbar-*`), so every app's scroll bars follow. `walls` is the wallpaper of each side as
 * a background value: a port sets it as `--fx-desk-wall` with that side's colours.
 */
export function deskSkin(skin) {
  const { parts: p, from } = deskSkinParts(skin);
  const t = p.titlebar;
  const dim = t.fill === 'accent' || t.fill === 'gradient';
  const back = t.inactive === 'same' ? [FILL[t.fill], TEXT_ON(t.fill), t.fill === 'gradient' ? TITLE_GRADIENT : 'none']
    : t.inactive === 'flat' ? [FILL.surface, 'var(--fx-muted)', 'none']
      : [dim ? FILL.surface2 : FILL[t.fill], 'var(--fx-muted)', 'none'];
  const edge = WIN_EDGE[p.frame.edge];
  const shadow = WIN_SHADOW[p.frame.shadow];
  const ctl = CONTROL_EDGE[p.controls.edge];
  const vars = {
    '--fx-desk-title-scale': TITLE_SCALE[t.height],
    '--fx-desk-title-bg': FILL[t.fill],
    '--fx-desk-title-alpha': FILL_ALPHA(t.fill),
    '--fx-desk-title-text': TEXT_ON(t.fill),
    '--fx-desk-title-bg-back': back[0],
    '--fx-desk-title-text-back': back[1],
    '--fx-desk-title-weight': `var(--fx-type-weights-${t.weight})`,
    '--fx-desk-title-divider': LINE[t.divider],
    '--fx-desk-btn-radius': BTN_RADIUS[p.buttons.shape],
    '--fx-desk-win-radius': WIN_RADIUS[p.frame.corners],
    '--fx-desk-win-edge-w': edge.w,
    '--fx-desk-win-edge': edge.color,
    '--fx-desk-win-edge-top': p.frame.edge === 'ink' || p.frame.edge === 'sketch' || p.frame.edge === 'chunky' ? 'var(--fx-text)' : 'var(--fx-accent)',
    '--fx-desk-win-shadow': `${edge.ring[0]}, ${shadow[0]}`,
    '--fx-desk-win-shadow-back': `${edge.ring[1]}, ${shadow[1]}`,
    '--fx-desk-win-alpha': WIN_GLASS[p.frame.glass][0],
    '--fx-desk-win-blur': WIN_GLASS[p.frame.glass][1],
    '--fx-desk-tile-round': TILE_ROUND[p.icons.tile],
    '--fx-desk-tile-shadow': TILE_SHADOW[p.icons.depth],
    '--fx-desk-dock-bg': p.dock.style === 'edge' || p.dock.style === 'shelf' ? mix('--fx-surface', '--fx-opacity-toolbar') : 'color-mix(in srgb, var(--fx-surface) calc(var(--fx-opacity-glass) * var(--fx-opacity-toolbar) * 100%), transparent)',
    '--fx-desk-menubar-bg': MENU_BAR[p.menus.bar],
    '--fx-desk-menu-radius': p.menus.corners === 'asset' ? 'var(--fx-radius-lg)' : CORNERS[p.menus.corners],
    '--fx-desk-dialog-radius': p.dialogs.corners === 'asset' ? 'var(--fx-radius-lg)' : CORNERS[p.dialogs.corners],
    '--fx-scrollbar-width': p.scrollbars.width,
    '--fx-scrollbar-color': THUMB[p.scrollbars.thumb],
    '--fx-desk-status-bg': FILL[p.statusbar.fill],
    '--fx-desk-status-divider': LINE[p.statusbar.divider],
    '--fx-desk-badge-radius': BADGE_RADIUS[p.statusbar.badges],
    '--fx-desk-phone-status': PHONE[p.phone.status],
    '--fx-desk-phone-nav': PHONE[p.phone.nav],
    '--fx-desk-phone-tabs': PHONE[p.phone.tabs],
    '--fx-desk-phone-tabs-text': TEXT_ON(p.phone.tabs),
    // Dec 28 2026: the title bar's lettering, a gradient bar, a tile's corners, the shelf, the controls' edge, the wallpapers
    '--fx-font-titlebar': TITLE_FONT[t.font],
    '--fx-desk-title-case': t.case === 'caps' ? 'uppercase' : 'none',
    '--fx-desk-title-tracking': t.case === 'caps' ? 'calc(var(--fx-font-size) * 0.06)' : 'normal',
    '--fx-desk-title-image': t.fill === 'gradient' ? TITLE_GRADIENT : 'none',
    '--fx-desk-title-image-back': back[2],
    '--fx-desk-win-edge-style': edge.style,
    '--fx-desk-tile-shape': TILE_SHAPE[p.icons.tile],
    '--fx-desk-dock-edge': p.dock.style === 'shelf' ? bevel(2) : NO_SHADOW,
    '--fx-desk-ctl-edge-w': ctl.w,
    '--fx-desk-ctl-edge': ctl.color,
    '--fx-desk-ctl-radius': ctl.radius,
    '--fx-desk-ctl-shadow': ctl.shadow,
    '--fx-desk-wall-light': DESK_WALLS[p.wallpaper.light],
    '--fx-desk-wall-dark': DESK_WALLS[p.wallpaper.dark],
  };
  const attrs = {};
  for (const part of DESK_SKIN_PARTS) for (const k of Object.keys(part.fields)) attrs[`data-fx-desk-${part.id}-${k}`] = p[part.id][k];
  return { $axf: DESK_SKIN_FRAME, parts: p, from, vars, attrs };
}

/**
 * The wallpaper token of each side (`--fx-desk-wall`): it names the side's own wallpaper token, so a look written for
 * one side (or a card scoped to one side) lays that side's wallpaper with that side's colours.
 */
export const DESK_WALL_SIDE = Object.freeze({ light: Object.freeze({ '--fx-desk-wall': 'var(--fx-desk-wall-light)' }), dark: Object.freeze({ '--fx-desk-wall': 'var(--fx-desk-wall-dark)' }) });

/** Every variable `deskSkin` sets, in the order it sets them (the same for every skin). */
export const DESK_SKIN_VARS = Object.freeze(Object.keys(deskSkin(null).vars));
/** Every root attribute `deskSkin` stamps. */
export const DESK_SKIN_ATTRS = Object.freeze(Object.keys(deskSkin(null).attrs));

/* ------------------------------------------------------------------ how a skin is checked */

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
/** A colour token's value as [r, g, b, a] (hex or rgb/rgba), or null. */
export function parseColor(v) {
  const s = String(v ?? '').trim();
  if (HEX.test(s)) {
    const h = s.length === 4 ? s.slice(1).split('').map((c) => c + c).join('') : s.slice(1);
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
  }
  const m = s.match(/^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+%?))?\s*\)$/i);
  if (!m) return null;
  const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
  return [Number(m[1]), Number(m[2]), Number(m[3]), a];
}
const over = (top, under) => top.slice(0, 3).map((c, i) => c * top[3] + under[i] * (1 - top[3])).concat(1);
const lum = (c) => {
  const [r, g, b] = c.slice(0, 3).map((x) => { const v = x / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** WCAG contrast of two colours (the first laid over the second where it is see-through). */
export function contrast(fg, bg) {
  const b = bg[3] < 1 ? over(bg, [255, 255, 255, 1]) : bg;
  const f = fg[3] < 1 ? over(fg, b) : fg;
  const [x, y] = [lum(f), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

/** What a fill choice is on one colour theme, as a colour (glass and tint as they sit on the theme's surface). */
function fillColor(tokens, fill) {
  const c = (k) => parseColor(tokens?.[k]);
  if (fill === 'tint') { const a = c('accent'); const s = c('surface'); return a && s ? over([...a.slice(0, 3), 0.14], s) : null; }
  if (fill === 'glass' || fill === 'transparent') return c('surface');
  if (fill === 'gradient') return c('accent');
  return c(fill);
}
/** The text on a fill choice, on one colour theme. */
const textColor = (tokens, fill) => parseColor(fill === 'accent' || fill === 'gradient' ? tokens?.accentText : tokens?.text);

/** AA for text, 3:1 for the window buttons' glyphs (a part of a control), 44 px for a finger. */
export const DESK_SKIN_MIN = Object.freeze({ text: 4.5, control: 3, tapPx: 44 });

/**
 * What is wrong with a skin's desktop parts, in plain words (empty = it passes). `ctx.themes` = the skin's colour
 * themes by scheme (`{ light, dark }`, asset@1 colour themes); `ctx.buttonHeightPx` = the height of a button under
 * the skin's scale, in px (the phone's window buttons are 1.65 of it). `ctx.strict` = a shipped preset: every part
 * must be set or marked as the framework's, and every value must be on its list.
 */
export function deskSkinProblems(skin, ctx = {}) {
  const out = [];
  const id = skin?.id ?? '(no id)';
  const d = skin?.data?.desktop;
  if (ctx.strict) {
    if (!isObj(d)) out.push(`${id}: sets none of the desktop's parts (data.desktop): set each, or mark it "framework"`);
    else {
      for (const p of DESK_SKIN_PARTS) {
        const v = d[p.id];
        if (v === DESK_SKIN_FRAMEWORK) continue;
        if (!isObj(v)) { out.push(`${id}: the ${p.label.toLowerCase()} (desktop.${p.id}) is not set: set it, or mark it "framework"`); continue; }
        for (const [k, list] of Object.entries(p.fields)) {
          if (v[k] === undefined) out.push(`${id}: desktop.${p.id}.${k} is not set (one of ${list.join(', ')})`);
          else if (!list.includes(v[k])) out.push(`${id}: desktop.${p.id}.${k} is "${v[k]}", not one of ${list.join(', ')}`);
        }
        for (const k of Object.keys(v)) if (!(k in p.fields)) out.push(`${id}: desktop.${p.id}.${k} is no field of the ${p.label.toLowerCase()}`);
      }
      for (const k of Object.keys(d)) if (!partOf(k)) out.push(`${id}: desktop.${k} is no part a skin sets (${DESK_SKIN_PART_IDS.join(', ')})`);
    }
  }
  const { parts } = deskSkinParts(skin);
  for (const scheme of ['light', 'dark']) {
    const tokens = ctx.themes?.[scheme]?.data?.tokens;
    if (!tokens) { if (ctx.themes) out.push(`${id}: no ${scheme} colour theme to check against`); continue; }
    const pairs = [
      ['title bar name', fillColor(tokens, parts.titlebar.fill), textColor(tokens, parts.titlebar.fill), DESK_SKIN_MIN.text],
      ['phone tab bar', fillColor(tokens, parts.phone.tabs), textColor(tokens, parts.phone.tabs), DESK_SKIN_MIN.text],
      ['status bar', fillColor(tokens, parts.statusbar.fill), parseColor(tokens.text), DESK_SKIN_MIN.text],
      ['menu bar', fillColor(tokens, parts.menus.bar), parseColor(tokens.text), DESK_SKIN_MIN.text],
      ['window buttons', fillColor(tokens, parts.titlebar.fill), parts.buttons.shape === 'glyph' ? parseColor(tokens.muted) : textColor(tokens, parts.titlebar.fill), DESK_SKIN_MIN.control],
    ];
    // a gradient bar ends half way to the info colour: its name reads there too
    if (parts.titlebar.fill === 'gradient') {
      const a = parseColor(tokens.accent); const i = parseColor(tokens.info);
      pairs.push(['title bar name at the gradient\'s end', a && i ? a.map((x, n) => (n < 3 ? (x + i[n]) / 2 : 1)) : null, parseColor(tokens.accentText), DESK_SKIN_MIN.text]);
    }
    // the focus ring is seen on the page and on a window (3:1, a part of a control)
    pairs.push(['focus ring on the page', parseColor(tokens.bg), parseColor(tokens.focus), DESK_SKIN_MIN.control]);
    pairs.push(['focus ring on a window', parseColor(tokens.surface), parseColor(tokens.focus), DESK_SKIN_MIN.control]);
    for (const [what, bg, fg, min] of pairs) {
      if (!bg || !fg) { out.push(`${id}: ${scheme}: the ${what}'s colours are not plain colours, so they cannot be checked`); continue; }
      const r = contrast(fg, bg);
      if (r < min) out.push(`${id}: ${scheme}: the ${what} reads at ${r.toFixed(2)}:1, under ${min}:1`);
    }
  }
  if (Number.isFinite(ctx.buttonHeightPx)) {
    const tap = ctx.buttonHeightPx * 1.65;
    if (tap < DESK_SKIN_MIN.tapPx) out.push(`${id}: a window button on a phone is ${tap.toFixed(1)} px, under a finger's ${DESK_SKIN_MIN.tapPx} px`);
  }
  return out;
}

/** How different two skins' parts are: the fields whose values differ (a preset should differ from every other). */
export function deskSkinDistance(a, b) {
  const x = deskSkinParts(a).parts;
  const y = deskSkinParts(b).parts;
  let n = 0;
  for (const p of DESK_SKIN_PARTS) for (const k of Object.keys(p.fields)) if (x[p.id][k] !== y[p.id][k]) n += 1;
  return n;
}
