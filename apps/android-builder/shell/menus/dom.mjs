/**
 * Small DOM helpers for the shell. Everything drawn uses the framework's control classes (fx-*) so the active
 * assets style it; the shell's own classes (ab-*) only lay things out.
 */
import { ICON_GRID, ICON_PATHS, ICON_STROKE } from '../settings/tokens/icons.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** el('button', { class: 'fx-btn', onclick, dataset: { id } , aria: { label } }, ...children) */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
    else if (k === 'dataset') for (const [dk, dv] of Object.entries(v)) { if (dv !== undefined && dv !== null && dv !== false) node.dataset[dk] = String(dv); }
    else if (k === 'aria') for (const [ak, av] of Object.entries(v)) { if (av !== undefined && av !== null) node.setAttribute(`aria-${ak}`, String(av)); }
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'text') node.textContent = String(v);
    else if (k in node && typeof v !== 'string') node[k] = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  append(node, children);
  return node;
}

export function append(node, children) {
  for (const c of children.flat(Infinity)) {
    if (c === undefined || c === null || c === false || c === '') continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export const clear = (node) => { node.replaceChildren(); return node; };

/** A framework icon by name (falls back to nothing for an unknown name, so a typo never breaks a menu). */
export function icon(name, size = 16) {
  const d = ICON_PATHS[name];
  if (!d) return null;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'fx-icon');
  svg.setAttribute('viewBox', `0 0 ${ICON_GRID} ${ICON_GRID}`);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', String(ICON_STROKE));
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

export const hasIcon = (name) => Object.prototype.hasOwnProperty.call(ICON_PATHS, name);
export const isNarrow = () => document.documentElement.hasAttribute('data-fx-narrow');

/** Keeps a fixed-position box inside the viewport, preferring (x, y) as its top-left corner. */
export function placeAt(box, x, y, { flipX = null, flipY = null } = {}) {
  const edge = 8;
  const vw = window.innerWidth, vh = window.innerHeight;
  const r = box.getBoundingClientRect();
  let left = x, top = y;
  if (left + r.width > vw - edge) left = flipX !== null ? flipX - r.width : vw - edge - r.width;
  if (top + r.height > vh - edge) top = flipY !== null && flipY - r.height >= edge ? flipY - r.height : vh - edge - r.height;
  box.style.left = `${Math.max(edge, left)}px`;
  box.style.top = `${Math.max(edge, top)}px`;
  box.style.maxHeight = `${vh - edge * 2}px`;
}

/** Tab / Shift+Tab stay inside `root` while it is open. Returns a release function that restores focus. */
export function trapFocus(root) {
  const previous = document.activeElement;
  const focusable = () => [...root.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter((n) => !n.disabled && n.offsetParent !== null);
  const onKey = (e) => {
    if (e.key !== 'Tab') return;
    const list = focusable();
    if (!list.length) { e.preventDefault(); return; }
    const first = list[0], last = list[list.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  root.addEventListener('keydown', onKey);
  return () => { root.removeEventListener('keydown', onKey); if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
}
