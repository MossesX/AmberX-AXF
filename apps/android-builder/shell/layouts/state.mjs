// Layout state for the Android Builder IDE: a pure, serializable model of which
// panes are shown, where they are docked, which ones float and how the four
// customer-pickable layouts arrange them. No DOM in here: mount.mjs renders
// whatever computeView() returns, and every change goes through one of the
// transitions below, each of which returns a new state (or the same object when
// nothing changed).

export const STATE_VERSION = 1;

/** Customer-pickable layouts, in menu order. */
export const LAYOUTS = Object.freeze([
  Object.freeze({ id: 'floating', title: 'Floating windows', description: 'Every pane is a window you can float, drag, resize and dock.' }),
  Object.freeze({ id: 'columns', title: 'Columns', description: 'Collapsible tree and resizable, collapsible columns.' }),
  Object.freeze({ id: 'focus', title: 'Focus', description: 'Editor and preview side by side, nothing else.' }),
  Object.freeze({ id: 'phone', title: 'Phone', description: 'One pane at a time with a switcher.' }),
]);
export const LAYOUT_IDS = Object.freeze(LAYOUTS.map((l) => l.id));
export const DEFAULT_LAYOUT = 'columns';

/** Dock areas a pane can live in. `center` is the workspace and never collapses. */
export const DOCKS = Object.freeze(['left', 'center', 'right', 'bottom']);
export const SIDE_DOCKS = Object.freeze(['left', 'right', 'bottom']);

/** Side dock sizes and the focus split are fractions of the workspace, so a saved layout fits any screen. */
export const DOCK_SIZE = Object.freeze({
  left: Object.freeze({ initial: 0.2, min: 0.1, max: 0.45 }),
  right: Object.freeze({ initial: 0.26, min: 0.12, max: 0.5 }),
  bottom: Object.freeze({ initial: 0.28, min: 0.1, max: 0.7 }),
});
export const FOCUS_SPLIT = Object.freeze({ initial: 0.6, min: 0.2, max: 0.8 });
/** Smallest floating window, as a fraction of the workspace (the framework window adds its own pixel minimum). */
export const FLOAT_MIN = Object.freeze({ w: 0.12, h: 0.12 });

const DOCK_ALIASES = Object.freeze({
  left: 'left', west: 'left', start: 'left', tree: 'left', sidebar: 'left',
  center: 'center', centre: 'center', main: 'center', editor: 'center', middle: 'center',
  right: 'right', east: 'right', end: 'right', inspector: 'right',
  bottom: 'bottom', south: 'bottom', panel: 'bottom',
});
const FLOAT_WORDS = new Set(['float', 'floating', 'window']);
const RECT_KEYS = Object.freeze(['x', 'y', 'w', 'h']);
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const round = (n) => Math.round(n * 10000) / 10000;
const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** A dock name from anything a plugin or a caller may pass ('Left', 'main', 'inspector'); undefined when it is not one. */
export function normalizeDock(value) {
  if (typeof value !== 'string') return undefined;
  const key = value.trim().toLowerCase();
  return own(DOCK_ALIASES, key) ? DOCK_ALIASES[key] : undefined;
}

/**
 * Pane definitions as the layout needs them: [{id, dock, startsFloating, startsVisible}] in registration order.
 * Accepts the plugin host's pane records ({id, title, icon, render, defaultDock}); a defaultDock of 'float' starts the
 * pane as a window, `defaultVisible: false` (or `hidden: true`) starts it hidden.
 */
export function normalizePaneDefs(panes) {
  const out = [];
  const seen = new Set();
  for (const p of Array.isArray(panes) ? panes : []) {
    if (!isObject(p) || typeof p.id !== 'string' || p.id === '' || UNSAFE_KEYS.has(p.id) || seen.has(p.id)) continue;
    seen.add(p.id);
    const raw = typeof p.defaultDock === 'string' ? p.defaultDock.trim().toLowerCase() : '';
    out.push({
      id: p.id,
      dock: normalizeDock(raw) ?? (own(p, 'dock') ? normalizeDock(p.dock) : undefined) ?? 'right',
      startsFloating: FLOAT_WORDS.has(raw) || p.startsFloating === true,
      startsVisible: !(p.defaultVisible === false || p.hidden === true || p.startsVisible === false),
    });
  }
  return out;
}

function clampRect(rect) {
  const w = clamp(num(rect.w, 0.3), FLOAT_MIN.w, 1);
  const h = clamp(num(rect.h, 0.4), FLOAT_MIN.h, 1);
  return { x: round(clamp(num(rect.x, 0.1), 0, 1 - w)), y: round(clamp(num(rect.y, 0.1), 0, 1 - h)), w: round(w), h: round(h) };
}

/**
 * Where a pane's window opens the first time it floats: tiled along the side it docks to, so a fresh floating layout
 * has the tree on the left, properties on the right and the rest along the bottom with the workspace clear between them.
 * `index` / `count` are the pane's place among the panes that share its dock.
 */
export function defaultFloatRect(dock, index = 0, count = 1) {
  const n = Math.max(1, count);
  const i = clamp(index, 0, n - 1);
  if (dock === 'left' || dock === 'right') {
    const x = dock === 'left' ? 0.015 : 0.745;
    if (n <= 3) { const h = 0.94 / n; return clampRect({ x, y: 0.03 + i * h, w: 0.24, h: h - 0.02 }); }
    return clampRect({ x: x + (dock === 'left' ? 1 : -1) * 0.02 * i, y: 0.03 + 0.05 * i, w: 0.24, h: 0.55 });
  }
  if (dock === 'bottom') {
    if (n <= 3) { const w = 0.46 / n; return clampRect({ x: 0.27 + i * w, y: 0.64, w: w - 0.01, h: 0.33 }); }
    return clampRect({ x: 0.27 + 0.02 * i, y: 0.5 + 0.03 * i, w: 0.4, h: 0.33 });
  }
  return clampRect({ x: 0.2 + 0.025 * i, y: 0.06 + 0.04 * i, w: 0.56, h: 0.78 });
}

function defaultPane(def, defs, z) {
  const peers = defs.filter((d) => d.dock === def.dock);
  return {
    visible: def.startsVisible,
    dock: def.dock,
    // In the floating layout everything but the workspace opens as a window; the workspace stays put behind them.
    floating: def.startsFloating || def.dock !== 'center',
    rect: defaultFloatRect(def.dock, peers.indexOf(def), peers.length),
    z,
  };
}

function defaultDocks() {
  return {
    left: { size: DOCK_SIZE.left.initial, collapsed: false, active: null },
    center: { active: null },
    right: { size: DOCK_SIZE.right.initial, collapsed: false, active: null },
    bottom: { size: DOCK_SIZE.bottom.initial, collapsed: false, active: null },
  };
}

/** The default state for a set of panes. */
export function createState(panes, options = {}) {
  const defs = normalizePaneDefs(panes);
  const state = {
    version: STATE_VERSION,
    layout: LAYOUT_IDS.includes(options.layout) ? options.layout : DEFAULT_LAYOUT,
    panes: {},
    docks: defaultDocks(),
    focus: { primary: null, secondary: null, split: FOCUS_SPLIT.initial },
    phone: { active: null },
  };
  defs.forEach((def, i) => { state.panes[def.id] = defaultPane(def, defs, i + 1); });
  return state;
}

/**
 * Brings a state in line with the panes registered right now: a pane a plugin added since the layout was saved gets
 * its defaults. Entries for panes that are not registered are kept, so disabling a plugin and enabling it again puts
 * its panes back where the user left them.
 */
export function reconcile(state, panes) {
  const defs = normalizePaneDefs(panes);
  const missing = defs.filter((d) => !own(state.panes, d.id));
  if (!missing.length) return state;
  let z = topZ(state);
  const next = { ...state, panes: { ...state.panes } };
  for (const def of missing) next.panes[def.id] = defaultPane(def, defs, ++z);
  return next;
}

const topZ = (state) => Object.values(state.panes).reduce((m, p) => Math.max(m, p.z), 0);
const has = (state, id) => typeof id === 'string' && own(state.panes, id);

function withPane(state, id, patch) {
  const cur = state.panes[id];
  if (Object.keys(patch).every((k) => (k === 'rect' ? sameRect(cur.rect, patch.rect) : cur[k] === patch[k]))) return state;
  return { ...state, panes: { ...state.panes, [id]: { ...cur, ...patch } } };
}
const sameRect = (a, b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

function withDock(state, dock, patch) {
  const cur = state.docks[dock];
  if (Object.keys(patch).every((k) => cur[k] === patch[k])) return state;
  return { ...state, docks: { ...state.docks, [dock]: { ...cur, ...patch } } };
}

/** Pick one of the four layouts. */
export function setLayout(state, layout) {
  if (!LAYOUT_IDS.includes(layout) || state.layout === layout) return state;
  return { ...state, layout };
}

/** Bring a pane's window to the front. */
export function raisePane(state, id) {
  if (!has(state, id)) return state;
  const top = topZ(state);
  return state.panes[id].z === top && Object.values(state.panes).filter((p) => p.z === top).length === 1 ? state : withPane(state, id, { z: top + 1 });
}

/**
 * Show a pane and bring it forward in whatever layout is on: front tab of its dock (which opens if it was collapsed),
 * top window, the phone's current pane, or a slot of the focus layout (workspace panes take the main slot, every
 * other pane the side slot).
 */
export function showPane(state, id) {
  if (!has(state, id)) return state;
  let next = withPane(state, id, { visible: true });
  const pane = next.panes[id];
  next = withDock(next, pane.dock, pane.dock === 'center' ? { active: id } : { active: id, collapsed: false });
  if (pane.floating) next = raisePane(next, id);
  if (next.phone.active !== id) next = { ...next, phone: { ...next.phone, active: id } };
  if (next.layout === 'focus' && next.focus.primary !== id && next.focus.secondary !== id) {
    next = { ...next, focus: { ...next.focus, [pane.dock === 'center' ? 'primary' : 'secondary']: id } };
  }
  return next;
}

/** Hide a pane. Its dock, window position and size are kept for when it is shown again. */
export function hidePane(state, id) {
  if (!has(state, id) || !state.panes[id].visible) return state;
  let next = withPane(state, id, { visible: false });
  const dock = next.panes[id].dock;
  if (next.docks[dock].active === id) next = withDock(next, dock, { active: null });
  if (next.phone.active === id) next = { ...next, phone: { ...next.phone, active: null } };
  return next;
}

export function togglePane(state, id) {
  if (!has(state, id)) return state;
  return state.panes[id].visible ? hidePane(state, id) : showPane(state, id);
}

/**
 * Float a pane as a window (optionally at `rect`, fractions of the workspace). Windows only exist in the floating
 * layout, so floating a pane from any other layout switches to it.
 */
export function floatPane(state, id, rect) {
  if (!has(state, id)) return state;
  let next = withPane(state, id, { floating: true, visible: true, ...(isObject(rect) ? { rect: clampRect({ ...state.panes[id].rect, ...pickNumbers(rect, RECT_KEYS) }) } : {}) });
  const dock = next.panes[id].dock;
  if (next.docks[dock].active === id) next = withDock(next, dock, { active: null });
  next = raisePane(next, id);
  if (next.phone.active !== id) next = { ...next, phone: { ...next.phone, active: id } };
  return setLayout(next, 'floating');
}

/** Dock a pane into `dock` (its current dock when omitted), in front of the panes already there. */
export function dockPane(state, id, dock) {
  if (!has(state, id)) return state;
  const target = normalizeDock(dock) ?? state.panes[id].dock;
  const from = state.panes[id].dock;
  let next = withPane(state, id, { floating: false, visible: true, dock: target });
  if (from !== target && next.docks[from].active === id) next = withDock(next, from, { active: null });
  next = withDock(next, target, target === 'center' ? { active: id } : { active: id, collapsed: false });
  if (next.phone.active !== id) next = { ...next, phone: { ...next.phone, active: id } };
  return next;
}

/** Move and / or resize a pane's window; `rect` is {x,y,w,h} in fractions of the workspace, any subset. */
export function movePane(state, id, rect) {
  if (!has(state, id) || !isObject(rect)) return state;
  return withPane(state, id, { rect: clampRect({ ...state.panes[id].rect, ...pickNumbers(rect, RECT_KEYS) }) });
}

/** Front tab of a dock. */
export function setActive(state, dock, id) {
  const d = normalizeDock(dock);
  if (!d || !has(state, id) || state.panes[id].dock !== d) return state;
  return withDock(state, d, { active: id });
}

/** Size of a side dock as a fraction of the workspace. */
export function setDockSize(state, dock, size) {
  const d = normalizeDock(dock);
  if (!d || d === 'center' || typeof size !== 'number' || !Number.isFinite(size)) return state;
  return withDock(state, d, { size: round(clamp(size, DOCK_SIZE[d].min, DOCK_SIZE[d].max)) });
}

/** Collapse or expand a side dock (`collapsed` omitted toggles it). */
export function setCollapsed(state, dock, collapsed) {
  const d = normalizeDock(dock);
  if (!d || d === 'center') return state;
  return withDock(state, d, { collapsed: collapsed === undefined ? !state.docks[d].collapsed : !!collapsed });
}

/** The pane the phone layout shows. */
export function setPhoneActive(state, id) {
  if (!has(state, id) || !state.panes[id].visible || state.phone.active === id) return state;
  return { ...state, phone: { ...state.phone, active: id } };
}

/** Share of the focus layout the main pane takes. */
export function setFocusSplit(state, split) {
  if (typeof split !== 'number' || !Number.isFinite(split)) return state;
  const s = round(clamp(split, FOCUS_SPLIT.min, FOCUS_SPLIT.max));
  return s === state.focus.split ? state : { ...state, focus: { ...state.focus, split: s } };
}

/** Everything back to defaults. The layout the customer picked stays unless `keepLayout` is false. */
export function resetState(state, panes, options = {}) {
  return createState(panes, { layout: options.keepLayout === false ? DEFAULT_LAYOUT : state.layout });
}

// ---- what to draw --------------------------------------------------------------------------------------------------

const EDITOR_LIKE = /(^|[.\-_:/])(editor|code)($|[.\-_:/])/i;
const PREVIEW_LIKE = /(^|[.\-_:/])(preview|phone|device)($|[.\-_:/])/i;

/**
 * The arrangement to draw for a state and the panes registered right now.
 *   floating / columns → { layout, docks: { left|center|right|bottom: { panes, active, size, collapsed } }, floats: [{ id, rect, z }] }
 *   focus              → { layout, primary, secondary, split }
 *   phone              → { layout, panes, active }
 * `visible` (shown ids, registration order) and `hidden` are on every view. Panes without a state entry or without a
 * registration are left out. `options.layout` overrides the saved layout (a narrow screen forces 'phone').
 */
export function computeView(state, panes, options = {}) {
  const defs = normalizePaneDefs(panes).filter((d) => own(state.panes, d.id));
  const layout = LAYOUT_IDS.includes(options.layout) ? options.layout : state.layout;
  const visible = defs.filter((d) => state.panes[d.id].visible).map((d) => d.id);
  const hidden = defs.filter((d) => !state.panes[d.id].visible).map((d) => d.id);
  const base = { layout, visible, hidden };
  const dockOf = (id) => state.panes[id].dock;

  if (layout === 'phone') {
    const active = visible.includes(state.phone.active) ? state.phone.active : (visible.find((id) => dockOf(id) === 'center') ?? visible[0] ?? null);
    return { ...base, panes: visible, active };
  }

  if (layout === 'focus') {
    const pick = (saved, like, fallback) => (visible.includes(saved) ? saved : (visible.find((id) => like.test(id)) ?? fallback() ?? null));
    let primary = pick(state.focus.primary, EDITOR_LIKE, () => visible.find((id) => dockOf(id) === 'center'));
    let secondary = pick(state.focus.secondary === primary ? null : state.focus.secondary, PREVIEW_LIKE, () => visible.find((id) => id !== primary && dockOf(id) === 'right'));
    if (secondary === primary) secondary = null;
    if (primary === null) { primary = secondary ?? visible[0] ?? null; secondary = null; }
    return { ...base, primary, secondary, split: state.focus.split };
  }

  const floatingOn = layout === 'floating';
  const docks = {};
  for (const dock of DOCKS) {
    const ids = visible.filter((id) => dockOf(id) === dock && !(floatingOn && state.panes[id].floating));
    const saved = state.docks[dock];
    docks[dock] = {
      panes: ids,
      active: ids.includes(saved.active) ? saved.active : (ids[0] ?? null),
      size: dock === 'center' ? null : saved.size,
      collapsed: dock === 'center' ? false : saved.collapsed,
    };
  }
  const floats = floatingOn
    ? visible.filter((id) => state.panes[id].floating).map((id) => ({ id, rect: { ...state.panes[id].rect }, z: state.panes[id].z })).sort((a, b) => a.z - b.z)
    : [];
  return { ...base, docks, floats };
}

// ---- save and restore ----------------------------------------------------------------------------------------------

/** A plain JSON document of the state. Window stacking is renumbered 1..n so it never grows without bound. */
export function serialize(state) {
  const order = Object.keys(state.panes).sort((a, b) => state.panes[a].z - state.panes[b].z);
  const panes = {};
  for (const id of Object.keys(state.panes)) {
    const p = state.panes[id];
    panes[id] = { visible: p.visible, dock: p.dock, floating: p.floating, rect: { ...p.rect }, z: order.indexOf(id) + 1 };
  }
  return {
    version: STATE_VERSION,
    layout: state.layout,
    panes,
    docks: {
      left: { ...state.docks.left }, center: { ...state.docks.center }, right: { ...state.docks.right }, bottom: { ...state.docks.bottom },
    },
    focus: { ...state.focus },
    phone: { ...state.phone },
  };
}

/**
 * A state from a saved document (object or JSON text), checked field by field: anything missing, mistyped, out of
 * range or from a newer version falls back to the default for that field, so a damaged or hand-edited save can never
 * break the IDE. The result is reconciled with the panes registered now.
 */
export function restore(saved, panes, options = {}) {
  const base = createState(panes, options);
  let doc = saved;
  if (typeof doc === 'string') { try { doc = JSON.parse(doc); } catch { return base; } }
  if (!isObject(doc) || doc.version !== STATE_VERSION) return base;

  const state = { ...base, panes: { ...base.panes } };
  if (LAYOUT_IDS.includes(doc.layout)) state.layout = doc.layout;

  const defs = normalizePaneDefs(panes);
  const savedPanes = isObject(doc.panes) ? doc.panes : {};
  let z = 0;
  const ids = Object.keys(savedPanes)
    .filter((id) => !UNSAFE_KEYS.has(id) && isObject(savedPanes[id]))
    .sort((a, b) => num(savedPanes[a].z, 0) - num(savedPanes[b].z, 0));
  for (const id of ids) {
    const s = savedPanes[id];
    const def = defs.find((d) => d.id === id);
    const fallback = base.panes[id] ?? { visible: true, dock: 'right', floating: true, rect: defaultFloatRect('right') };
    state.panes[id] = {
      visible: typeof s.visible === 'boolean' ? s.visible : fallback.visible,
      dock: (DOCKS.includes(s.dock) ? s.dock : undefined) ?? def?.dock ?? fallback.dock,
      floating: typeof s.floating === 'boolean' ? s.floating : fallback.floating,
      rect: isObject(s.rect) ? clampRect({ ...fallback.rect, ...pickNumbers(s.rect, RECT_KEYS) }) : { ...fallback.rect },
      z: ++z,
    };
  }
  for (const def of defs) if (!ids.includes(def.id)) state.panes[def.id] = { ...base.panes[def.id], z: ++z };

  const savedDocks = isObject(doc.docks) ? doc.docks : {};
  const docks = defaultDocks();
  for (const dock of DOCKS) {
    const s = isObject(savedDocks[dock]) ? savedDocks[dock] : {};
    if (typeof s.active === 'string' && own(state.panes, s.active) && state.panes[s.active].dock === dock) docks[dock].active = s.active;
    if (dock === 'center') continue;
    if (typeof s.size === 'number' && Number.isFinite(s.size)) docks[dock].size = round(clamp(s.size, DOCK_SIZE[dock].min, DOCK_SIZE[dock].max));
    if (typeof s.collapsed === 'boolean') docks[dock].collapsed = s.collapsed;
  }
  state.docks = docks;

  const f = isObject(doc.focus) ? doc.focus : {};
  const known = (id) => (typeof id === 'string' && own(state.panes, id) ? id : null);
  state.focus = {
    primary: known(f.primary),
    secondary: known(f.secondary),
    split: typeof f.split === 'number' && Number.isFinite(f.split) ? round(clamp(f.split, FOCUS_SPLIT.min, FOCUS_SPLIT.max)) : FOCUS_SPLIT.initial,
  };
  state.phone = { active: known(isObject(doc.phone) ? doc.phone.active : null) };
  return state;
}

function pickNumbers(obj, keys) {
  const out = {};
  for (const k of keys) if (typeof obj[k] === 'number' && Number.isFinite(obj[k])) out[k] = obj[k];
  return out;
}
