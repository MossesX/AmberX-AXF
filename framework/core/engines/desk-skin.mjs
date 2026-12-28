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
export const DESK_WALL_STYLES = Object.freeze(['aurora', 'mesh', 'horizon', 'grid', 'dots', 'solid', 'scan', 'dune', 'paper', 'glass']);

/**
 * The parts a skin sets, in the order a preview shows them. Each field lists its choices; the first is the
 * framework's own. `label` and `hint` are the plain words a settings page or a report uses.
 */
export const DESK_SKIN_PARTS = Object.freeze([
  { id: 'titlebar', label: 'Title bar', hint: 'How tall, its fill, where the name sits, and how a window that is not on top looks',
    fields: { height: ['standard', 'compact', 'tall'], fill: ['surface2', 'surface', 'bg', 'accent', 'glass', 'tint'], name: ['start', 'center'], weight: ['strong', 'medium', 'body'], divider: ['line', 'none', 'accent'], inactive: ['dim', 'same', 'flat'] } },
  { id: 'buttons', label: 'Window buttons', hint: 'Close, Minimize and Maximize: their shape and drawing, on hover and press',
    fields: { shape: ['lights', 'round', 'square', 'glyph', 'pill'], hover: ['tint', 'fill', 'ring', 'lift'] } },
  { id: 'frame', label: 'Window edge', hint: 'The window\'s edge, corners, shadow and see-through',
    fields: { edge: ['hairline', 'bold', 'accent', 'none'], corners: ['round', 'soft', 'square', 'xl'], shadow: ['deep', 'soft', 'none', 'float'], glass: ['solid', 'frosted', 'clear'] } },
  { id: 'icons', label: 'App icons', hint: 'On the desktop and in the dock: tile shape, fill, depth and how the names are drawn; the glyphs are the skin\'s icon pack',
    fields: { tile: ['squircle', 'circle', 'square', 'rounded', 'bare'], fill: ['gradient', 'tone', 'outline', 'glass', 'mono'], depth: ['raised', 'flat', 'deep'], label: ['shadow', 'plate', 'plain', 'caps'] } },
  { id: 'dock', label: 'Dock', hint: 'Floating, edge to edge or a pill, and its marks for an app that is open and the one on top',
    fields: { style: ['floating', 'edge', 'pill'], marks: ['dot', 'bar', 'glow', 'ring'] } },
  { id: 'menus', label: 'Menus', hint: 'The menu bar inside a window and the right-click menus',
    fields: { bar: ['surface', 'surface2', 'transparent', 'tint'], corners: ['asset', 'square', 'soft', 'round'] } },
  { id: 'dialogs', label: 'Dialogs', hint: 'A dialog\'s corners and what is laid over the screen behind it',
    fields: { corners: ['asset', 'square', 'soft', 'xl'], scrim: ['asset', 'dim', 'blur', 'clear'] } },
  { id: 'scrollbars', label: 'Scroll bars', hint: 'How wide, and the colour of the thumb',
    fields: { width: ['thin', 'auto'], thumb: ['muted', 'accent', 'text', 'border'] } },
  { id: 'statusbar', label: 'Status bar and badges', hint: 'The status bar of an app that has one, and the row of badges',
    fields: { fill: ['surface2', 'surface', 'bg', 'tint'], divider: ['line', 'none', 'accent'], badges: ['pill', 'square', 'dot'] } },
  { id: 'phone', label: 'Phone bars', hint: 'In the phone app: the phone\'s own status and navigation bars, and the tab bar',
    fields: { status: ['bg', 'surface', 'surface2', 'accent'], nav: ['bg', 'surface', 'surface2'], tabs: ['surface', 'surface2', 'bg', 'accent'] } },
  { id: 'wallpaper', label: 'Wallpaper', hint: 'The skin\'s own wallpaper for light and for dark (a wallpaper of the person\'s own wins)',
    fields: { light: DESK_WALL_STYLES, dark: DESK_WALL_STYLES } },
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
/** A fill as a plain colour; the stylesheet mixes it with its surface's transparency token (and the part's own see-through). */
const FILL = {
  surface2: 'var(--fx-surface2)',
  surface: 'var(--fx-surface)',
  bg: 'var(--fx-bg)',
  accent: 'var(--fx-accent)',
  glass: 'var(--fx-surface)',
  tint: 'color-mix(in srgb, var(--fx-accent) calc(var(--fx-opacity-tint) * 100%), var(--fx-surface))',
  transparent: 'transparent',
};
/** How see-through a fill is, on top of its surface's own transparency token: glass lets the desktop through. */
const FILL_ALPHA = (fill) => (fill === 'glass' ? 'var(--fx-opacity-glass)' : '1');
const TEXT_ON = (fill) => (fill === 'accent' ? 'var(--fx-accent-text)' : 'var(--fx-text)');
const LINE = { line: 'var(--fx-border)', none: 'transparent', accent: 'var(--fx-accent)' };
const TITLE_SCALE = { standard: '1', compact: '0.85', tall: '1.25' };
const BTN_RADIUS = { lights: '999px', round: '999px', square: 'var(--fx-radius-sm)', glyph: 'var(--fx-radius-md)', pill: '999px' };
const WIN_RADIUS = { round: 'calc(var(--fx-radius-lg) * 1.6)', soft: 'var(--fx-radius-lg)', square: '0', xl: 'calc(var(--fx-radius-lg) * 2.4)' };
const WIN_SHADOW = { deep: ['var(--fx-shadow-lg)', 'var(--fx-shadow-md)'], soft: ['var(--fx-shadow-md)', 'var(--fx-shadow-sm)'], none: [NO_SHADOW, NO_SHADOW], float: ['var(--fx-shadow-lg), var(--fx-shadow-md)', 'var(--fx-shadow-sm)'] };
/** The window's see-through (on top of the settings surface's own token) and what is blurred behind it. */
const WIN_GLASS = {
  solid: ['1', 'var(--fx-backdrop-settings)'],
  frosted: ['var(--fx-opacity-glass)', 'blur(var(--fx-blur)) saturate(1.3)'],
  clear: ['calc(var(--fx-opacity-glass) * 0.7)', 'blur(calc(var(--fx-blur) * 1.6)) saturate(1.5)'],
};
const TILE_ROUND = { squircle: '0.26', circle: '0.5', square: '0.08', rounded: '0.16', bare: '0.26' };
const TILE_SHADOW = { raised: 'var(--fx-shadow-md)', flat: NO_SHADOW, deep: 'var(--fx-shadow-lg)' };
const MENU_BAR = { surface: FILL.surface, surface2: FILL.surface2, transparent: 'transparent', tint: FILL.tint };
const CORNERS = { square: '0', soft: 'var(--fx-radius-md)', round: 'var(--fx-radius-lg)', xl: 'calc(var(--fx-radius-lg) * 1.8)' };
const THUMB = { muted: 'var(--fx-muted) transparent', accent: 'var(--fx-accent) transparent', text: 'var(--fx-text) transparent', border: 'var(--fx-border) transparent' };
const BADGE_RADIUS = { pill: '999px', square: 'var(--fx-radius-sm)', dot: '999px' };
const PHONE = { bg: 'var(--fx-bg)', surface: 'var(--fx-surface)', surface2: 'var(--fx-surface2)', accent: 'var(--fx-accent)' };

/**
 * Put a skin's parts on: the variables the look compiles with (every `--fx-desk-*` token, always all of them, so a
 * port never reads a gap) and the root attributes the stylesheet draws shapes from. The scroll-bar variables are the
 * framework's own (`--fx-scrollbar-*`), so every app's scroll bars follow.
 */
export function deskSkin(skin) {
  const { parts: p, from } = deskSkinParts(skin);
  const t = p.titlebar;
  const back = t.inactive === 'same' ? [FILL[t.fill], TEXT_ON(t.fill)]
    : t.inactive === 'flat' ? [FILL.surface, 'var(--fx-muted)']
      : [t.fill === 'accent' ? FILL.surface2 : FILL[t.fill], 'var(--fx-muted)'];
  const edge = p.frame.edge;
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
    '--fx-desk-win-edge-w': edge === 'none' ? '0' : edge === 'bold' ? 'calc(var(--fx-border-w) * 2)' : 'var(--fx-border-w)',
    '--fx-desk-win-edge': edge === 'accent' ? 'color-mix(in srgb, var(--fx-accent) calc(var(--fx-opacity-muted) * 100%), var(--fx-border))' : 'var(--fx-border)',
    '--fx-desk-win-edge-top': 'var(--fx-accent)',
    '--fx-desk-win-shadow': WIN_SHADOW[p.frame.shadow][0],
    '--fx-desk-win-shadow-back': WIN_SHADOW[p.frame.shadow][1],
    '--fx-desk-win-alpha': WIN_GLASS[p.frame.glass][0],
    '--fx-desk-win-blur': WIN_GLASS[p.frame.glass][1],
    '--fx-desk-tile-round': TILE_ROUND[p.icons.tile],
    '--fx-desk-tile-shadow': TILE_SHADOW[p.icons.depth],
    '--fx-desk-dock-bg': p.dock.style === 'edge' ? mix('--fx-surface', '--fx-opacity-toolbar') : 'color-mix(in srgb, var(--fx-surface) calc(var(--fx-opacity-glass) * var(--fx-opacity-toolbar) * 100%), transparent)',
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
  };
  const attrs = {};
  for (const part of DESK_SKIN_PARTS) for (const k of Object.keys(part.fields)) attrs[`data-fx-desk-${part.id}-${k}`] = p[part.id][k];
  return { $axf: DESK_SKIN_FRAME, parts: p, from, vars, attrs };
}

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
  return c(fill);
}
/** The text on a fill choice, on one colour theme. */
const textColor = (tokens, fill) => parseColor(fill === 'accent' ? tokens?.accentText : tokens?.text);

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
