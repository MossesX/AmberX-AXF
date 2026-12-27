/* ------------------------------------------------------------------ the look */

let viewports = [];
let mode = 'system';
/** The glyphs of the skin's icon pack, as the look hands them over. */
let icons = null;
const dark = window.matchMedia('(prefers-color-scheme: dark)');

/** The scheme and viewport attributes the stylesheet keys off, the way the framework's runtime stamps them. */
function stamp() {
  root.setAttribute('data-fx-scheme', mode === 'system' ? (dark.matches ? 'dark' : 'light') : mode);
  for (const v of viewports) {
    if (window.innerWidth <= v.maxWidth) root.setAttribute(v.attr, '1'); else root.removeAttribute(v.attr);
  }
}

/** The attributes the look in force stamped on the root; another look takes away the ones it does not set. */
let stamped = [];

function applyLook(look) {
  if (!look || typeof look !== 'object') return;
  mode = look.mode === 'light' || look.mode === 'dark' ? look.mode : 'system';
  viewports = Array.isArray(look.viewports) ? look.viewports.filter((v) => v && /^data-fx-[a-z]+$/.test(v.attr) && Number.isFinite(v.maxWidth)) : [];
  const attrs = Object.entries(look.attrs ?? {}).filter(([k]) => /^data-fx-[a-z-]+$/.test(k));
  for (const k of stamped) if (!attrs.some(([name]) => name === k)) root.removeAttribute(k);
  for (const [k, v] of attrs) root.setAttribute(k, String(v));
  stamped = attrs.map(([k]) => k);
  if (look.skin?.id) root.setAttribute('data-fx-skin', look.skin.id);
  icons = look.icons && typeof look.icons === 'object' ? look.icons : null;
  stamp();
}

/** The stylesheet of the look is read again when the look changed: another skin on axHub, or an app's own pick. */
let lookKey = null;
let lookTurn = 0;
function refreshLook(key) {
  if (typeof key !== 'string') return;
  if (lookKey !== null && key !== lookKey) $('amberx-look').setAttribute('href', viaPass(`look.css?turn=${++lookTurn}`));
  lookKey = key;
}
dark.addEventListener('change', stamp);
window.addEventListener('resize', stamp);

const SVG = 'http://www.w3.org/2000/svg';
const DEFAULT_ICON = 'grid';

/** A glyph of the skin's icon pack, drawn in the text colour; a name the pack lacks gets the default one, or nothing. */
function icon(name) {
  const glyph = icons?.glyphs?.[name] ?? icons?.glyphs?.[DEFAULT_ICON];
  if (!glyph || typeof glyph.d !== 'string') return null;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'fx-icon');
  svg.setAttribute('viewBox', `0 0 ${Number(icons.grid) || 24} ${Number(icons.grid) || 24}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', glyph.d);
  if (glyph.fill) path.setAttribute('fill', 'currentColor');
  else {
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', String(Number(icons.stroke) || 2));
    path.setAttribute('stroke-linecap', ['round', 'square', 'butt'].includes(icons.linecap) ? icons.linecap : 'round');
    path.setAttribute('stroke-linejoin', 'round');
  }
  svg.append(path);
  return svg;
}
const parts = (...nodes) => nodes.filter(Boolean);

/**
 * The tone of an app's tile: one of the look's colours (`desktop.css` maps each name to its tokens), picked from the
 * app's id so an app keeps its colour everywhere it is drawn (desktop, dock, window).
 */
const TONES = ['accent', 'info', 'success', 'warning', 'danger', 'sea', 'ember', 'plum'];
function toneOf(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return TONES[h % TONES.length];
}
/** An app's coloured tile with its glyph; `tone` = a tone name, or `system` / `offer` for the glass tile. */
const art = (glyph, tone) => el('span', 'amberx-art', { 'data-tone': tone, 'aria-hidden': 'true' }, ...parts(icon(glyph)));
/** A button that runs a command, drawn as the framework's bare tappable row (no control chrome) and laid out by `desktop.css`. */
function rowButton(command, args, className, o, ...children) {
  const b = commandButton(command, args, className, o, ...children);
  b.setAttribute('data-fx-row', '');
  return b;
}

