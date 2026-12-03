// Small DOM helpers for the layout engine: an element builder, the engine's own glyphs, pane icons and pointer drags.
// Everything is built from framework classes (fx-*) so the theme, style and density assets restyle it.

const SVG_NS = 'http://www.w3.org/2000/svg';

/** h(doc, 'button', { class, title, dataset: {…}, style: {…}, onclick, 'aria-label': … }, ...children) */
export function h(doc, tag, attrs, ...children) {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') for (const [dk, dv] of Object.entries(v)) { if (dv !== undefined && dv !== null) el.dataset[dk] = String(dv); }
    else if (k === 'style') for (const [sk, sv] of Object.entries(v)) el.style.setProperty(sk, String(sv));
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c.nodeType ? c : doc.createTextNode(String(c)));
  }
  return el;
}

// 16-unit stroke glyphs; they take the control's own colour.
const GLYPHS = {
  float: ['M6 2.5h7.5V10', 'M2.5 6h7.5v7.5H2.5z'],
  dock: ['M2.5 3h11v10h-11z', 'M6.5 3v10'],
  'dock-left': ['M2.5 3h11v10h-11z', 'M6 3v10'],
  'dock-right': ['M2.5 3h11v10h-11z', 'M10 3v10'],
  'dock-bottom': ['M2.5 3h11v10h-11z', 'M2.5 9.5h11'],
  'dock-center': ['M2.5 3h11v10h-11z', 'M5.5 6h5v4h-5z'],
  close: ['M4 4l8 8', 'M12 4l-8 8'],
  hide: ['M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4z', 'M3 13L13 3'],
  more: ['M3.5 8h.01', 'M8 8h.01', 'M12.5 8h.01'],
  check: ['M3.5 8.5l3 3 6-7'],
  dot: ['M8 8h.01'],
  left: ['M10 3.5L5.5 8l4.5 4.5'],
  right: ['M6 3.5L10.5 8 6 12.5'],
  down: ['M3.5 6L8 10.5 12.5 6'],
  up: ['M3.5 10L8 5.5 12.5 10'],
  reset: ['M3 8a5 5 0 1 0 1.6-3.7', 'M3 3v3h3'],
  pane: ['M2.5 3h11v10h-11z', 'M2.5 6h11'],
  floating: ['M2.5 2.5h7v5.5h-7z', 'M6.5 8v5.5h7V6h-4'],
  columns: ['M2.5 3h11v10h-11z', 'M6 3v10', 'M10 3v10'],
  focus: ['M2.5 3h11v10h-11z', 'M9.5 3v10'],
  phone: ['M5 2h6v12H5z', 'M7.5 12h1'],
};

/** One of the engine's glyphs as an inline SVG. */
export function glyph(doc, name, size = 16) {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'fx-icon');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', name === 'more' || name === 'dot' ? '2.2' : '1.4');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of GLYPHS[name] ?? GLYPHS.pane) {
    const p = doc.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

function cleanSvg(doc, markup) {
  if (typeof doc.defaultView?.DOMParser !== 'function') return null;
  const parsed = new doc.defaultView.DOMParser().parseFromString(markup, 'image/svg+xml');
  const svg = parsed.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== 'svg' || parsed.querySelector('parsererror')) return null;
  for (const bad of svg.querySelectorAll('script, foreignObject, iframe, object, embed')) bad.remove();
  for (const el of [svg, ...svg.querySelectorAll('*')]) {
    for (const a of [...el.attributes]) {
      if (/^on/i.test(a.name) || (/href$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) el.removeAttribute(a.name);
    }
  }
  const out = doc.importNode(svg, true);
  out.classList.add('fx-icon');
  out.setAttribute('aria-hidden', 'true');
  if (!out.getAttribute('width')) out.setAttribute('width', '16');
  if (!out.getAttribute('height')) out.setAttribute('height', '16');
  return out;
}

/**
 * A pane's icon. Plugins pass what they have: a node, a function returning one, SVG markup, a short glyph (an emoji)
 * or an icon name the host can draw (host.icons.render(name)). Anything else falls back to the generic pane glyph.
 */
export function paneIcon(doc, host, pane) {
  let icon = pane?.icon;
  try {
    if (typeof icon === 'function') icon = icon();
    if (icon && typeof icon === 'object' && icon.nodeType) return icon.cloneNode(true);
    if (typeof icon === 'string' && icon.trim() !== '') {
      const text = icon.trim();
      if (text.startsWith('<svg')) return cleanSvg(doc, text) ?? glyph(doc, 'pane');
      const drawn = typeof host?.icons?.render === 'function' ? host.icons.render(text) : null;
      if (drawn && typeof drawn === 'object' && drawn.nodeType) return drawn;
      if (typeof drawn === 'string' && drawn.trim().startsWith('<svg')) return cleanSvg(doc, drawn) ?? glyph(doc, 'pane');
      if (GLYPHS[text]) return glyph(doc, text);
      if ([...text].length <= 2 && /[^\w\s]/u.test(text)) return h(doc, 'span', { class: 'fx-icon', 'aria-hidden': 'true' }, text);
      return h(doc, 'span', { class: 'fx-icon axb-icon', 'aria-hidden': 'true', dataset: { icon: text } }, glyph(doc, 'pane'));
    }
  } catch { /* a broken icon never breaks the pane */ }
  return glyph(doc, 'pane');
}

/** An icon button (framework fx-iconbtn) with a tooltip and an accessible name. */
export function iconButton(doc, name, label, onclick, extra = {}) {
  return h(doc, 'button', {
    type: 'button', class: `fx-iconbtn ${extra.class ?? ''}`.trim(), title: label, 'aria-label': label,
    onclick, onpointerdown: (e) => e.stopPropagation(), ...(extra.attrs ?? {}),
  }, glyph(doc, name));
}

/**
 * Follow a pointer from a pointerdown until it lifts: handlers get (event, dx, dy). The pointer is captured, so the
 * drag keeps going over iframes and outside the window. Returns false when the event is not a primary press.
 */
export function drag(e, { move, end, cancel }) {
  if (e.button !== undefined && e.button !== 0) return false;
  const target = e.currentTarget;
  const x0 = e.clientX;
  const y0 = e.clientY;
  const id = e.pointerId;
  try { target.setPointerCapture?.(id); } catch { /* not a live pointer (synthetic event) */ }
  const onMove = (ev) => { if (ev.pointerId === id) move?.(ev, ev.clientX - x0, ev.clientY - y0); };
  const stop = (ev, fn) => {
    if (ev.pointerId !== id) return;
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', onUp);
    target.removeEventListener('pointercancel', onCancel);
    try { target.releasePointerCapture?.(id); } catch { /* already released */ }
    fn?.(ev, ev.clientX - x0, ev.clientY - y0);
  };
  const onUp = (ev) => stop(ev, end);
  const onCancel = (ev) => stop(ev, cancel ?? end);
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', onUp);
  target.addEventListener('pointercancel', onCancel);
  return true;
}
