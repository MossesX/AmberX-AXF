// The layout controller: owns the layout state, keeps it saved per user, knows which panes plugins have registered and
// registers the layout's actions and menu entries with the plugin host. No DOM in here (mount.mjs draws it), so the
// same controller runs under the unit tests and in the browser.

import {
  DOCKS, LAYOUTS, LAYOUT_IDS,
  computeView, createState, dockPane, floatPane, hidePane, movePane, normalizeDock, raisePane, reconcile, resetState,
  restore, serialize, setActive, setCollapsed, setDockSize, setFocusSplit, setLayout, setPhoneActive, showPane, togglePane,
} from './state.mjs';
import { createLayoutStore } from './store.mjs';

const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Pane records from whatever shape the host keeps them in (list(), all(), a Map, an array, an id → pane object). */
export function readPanes(host) {
  const reg = host?.panes;
  if (!reg) return [];
  let raw;
  if (reg instanceof Map) raw = reg;
  else {
    for (const name of ['list', 'all', 'getAll', 'entries', 'values']) {
      if (typeof reg[name] === 'function') { raw = safe(() => reg[name](), undefined); if (raw !== undefined) break; }
    }
    if (raw === undefined) raw = reg.items ?? reg.registry ?? (typeof reg[Symbol.iterator] === 'function' ? reg : undefined);
  }
  if (raw === undefined || raw === null) return [];
  if (raw instanceof Map) raw = [...raw.entries()];
  else if (!Array.isArray(raw) && typeof raw[Symbol.iterator] === 'function') raw = [...raw];
  else if (isObject(raw)) raw = Object.entries(raw);
  const out = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (Array.isArray(item) && typeof item[0] === 'string' && isObject(item[1])) out.push({ ...item[1], id: item[1].id ?? item[0] });
    else if (isObject(item) && typeof item.id === 'string') out.push(item);
  }
  return out;
}

/**
 * createLayoutController(host, options) → controller.
 * options: { storage, userId, layout (first-run layout), saveDelay (ms, 0 saves at once), persist (false to never save) }.
 */
export function createLayoutController(host, options = {}) {
  const store = options.persist === false ? null : createLayoutStore(host, options);
  const listeners = new Set();
  const cleanups = [];
  const captured = new Map(); // panes seen through host.panes.add after we started, for hosts with no way to list them
  const contributed = new Set();
  let forced = null; // a layout the screen imposes (a phone-width window), never saved
  let saveTimer = null;
  let touched = false;
  let destroyed = false;

  const panes = () => {
    const byId = new Map();
    for (const p of readPanes(host)) byId.set(p.id, p);
    for (const [id, p] of captured) if (!byId.has(id)) byId.set(id, p);
    return [...byId.values()];
  };

  let state = restore(store?.load() ?? null, panes(), { layout: options.layout });
  let hasSaved = !!store?.load();

  const emit = (name, payload) => safe(() => host?.events?.emit?.(name, payload));
  const view = () => computeView(state, panes(), forced ? { layout: forced } : {});

  function persist() {
    if (!store || destroyed) return;
    const write = () => { saveTimer = null; store.save(serialize(state)); hasSaved = true; };
    const delay = options.saveDelay ?? 200;
    if (saveTimer !== null) clearTimeout(saveTimer);
    if (delay <= 0) write(); else saveTimer = setTimeout(write, delay);
  }

  function notify(prev) {
    const v = view();
    for (const fn of [...listeners]) safe(() => fn(v, state, prev));
    emit('layout:changed', { layout: v.layout, visible: v.visible, hidden: v.hidden });
  }

  /** Apply a transition (state → state). Returns true when something changed. */
  function update(fn, { save = true, user = true } = {}) {
    const prev = state;
    const next = fn(state);
    if (next === prev) return false;
    state = next;
    if (user) touched = true;
    if (save) persist();
    notify(prev);
    return true;
  }

  /** A pane id from an id or a title, case-insensitively ('Preview', 'file tree'); throws on no match. */
  function resolvePane(ref) {
    const list = panes();
    const want = String(ref ?? '').trim();
    if (want === '') throw new Error(`Say which pane. Panes: ${list.map((p) => p.id).join(', ') || 'none registered'}.`);
    const lower = want.toLowerCase();
    const squash = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const hit = list.find((p) => p.id === want)
      ?? list.find((p) => p.id.toLowerCase() === lower || String(p.title ?? '').toLowerCase() === lower)
      ?? list.find((p) => squash(p.id) === squash(want) || squash(p.title) === squash(want))
      ?? list.find((p) => squash(p.id).endsWith(squash(want)) || (squash(want) !== '' && squash(p.title).includes(squash(want))));
    if (!hit) throw new Error(`No pane called "${want}". Panes: ${list.map((p) => p.id).join(', ') || 'none registered'}.`);
    return hit.id;
  }

  const sync = (opts) => update((s) => reconcile(s, panes()), { save: false, user: false, ...opts });

  const api = {
    layouts: LAYOUTS,
    docks: DOCKS,
    getState: () => state,
    getView: view,
    getPanes: panes,
    getPane: (id) => panes().find((p) => p.id === id) ?? null,
    serialize: () => serialize(state),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    update,

    setLayout(layout) {
      const id = String(layout ?? '').trim().toLowerCase();
      const hit = LAYOUTS.find((l) => l.id === id || l.title.toLowerCase() === id || l.title.toLowerCase().startsWith(id + ' '));
      if (!hit || id === '') throw new Error(`Unknown layout "${layout}". Layouts: ${LAYOUT_IDS.join(', ')}.`);
      update((s) => setLayout(s, hit.id));
      return { layout: hit.id, shown: view().layout };
    },
    show(pane) { const id = resolvePane(pane); sync(); update((s) => showPane(s, id)); return { pane: id, visible: true }; },
    hide(pane) { const id = resolvePane(pane); sync(); update((s) => hidePane(s, id)); return { pane: id, visible: false }; },
    toggle(pane) { const id = resolvePane(pane); sync(); update((s) => togglePane(s, id)); return { pane: id, visible: state.panes[id].visible }; },
    float(pane, rect) { const id = resolvePane(pane); sync(); update((s) => floatPane(s, id, rect)); return { pane: id, floating: true, layout: state.layout }; },
    dock(pane, dock) {
      const id = resolvePane(pane);
      const target = dock === undefined || dock === null || dock === '' ? undefined : normalizeDock(String(dock));
      if (dock !== undefined && dock !== null && dock !== '' && !target) throw new Error(`Unknown dock "${dock}". Docks: ${DOCKS.join(', ')}.`);
      sync();
      update((s) => dockPane(s, id, target));
      return { pane: id, floating: false, dock: state.panes[id].dock };
    },
    move: (id, rect) => update((s) => movePane(s, id, rect)),
    raise: (id) => update((s) => raisePane(s, id)),
    activate: (dock, id) => update((s) => setActive(s, dock, id)),
    resizeDock: (dock, size) => update((s) => setDockSize(s, dock, size)),
    collapse: (dock, collapsed) => update((s) => setCollapsed(s, dock, collapsed)),
    switchTo: (id) => update((s) => setPhoneActive(s, id)),
    setFocusSplit: (split) => update((s) => setFocusSplit(s, split)),
    /** Everything back to defaults for the layout that is on. */
    reset() { update((s) => resetState(s, panes())); return { layout: state.layout, reset: true }; },
    /** A layout the screen imposes without changing what the customer picked (null lifts it). */
    force(layout) {
      const next = LAYOUT_IDS.includes(layout) ? layout : null;
      if (next === forced) return;
      forced = next;
      notify(state);
    },
    /** Pick up panes registered since the last look. */
    refresh() { contribute(); if (!sync()) notify(state); },
    destroy() {
      if (destroyed) return;
      if (saveTimer !== null) { clearTimeout(saveTimer); saveTimer = null; if (store) store.save(serialize(state)); }
      destroyed = true;
      for (const fn of cleanups.splice(0)) safe(fn);
      listeners.clear();
    },
  };

  // ---- actions: everything the UI can do is an action, so voice, API, MCP and CLI drive it too --------------------

  const arg = (args, ...names) => {
    const src = isObject(args) ? (isObject(args.params) ? { ...args, ...args.params } : args) : {};
    for (const n of names) if (src[n] !== undefined && src[n] !== null) return src[n];
    return typeof args === 'string' ? args : undefined;
  };
  const paneParam = { type: 'string', required: true, description: 'Pane id or title, for example "tree", "preview" or "properties".' };

  const actions = {
    'layout.set': {
      title: 'Set IDE layout',
      description: 'Switch the IDE between floating windows, columns, focus and phone.',
      params: { layout: { type: 'string', enum: [...LAYOUT_IDS], required: true, description: 'floating, columns, focus or phone.' } },
      voice: ['switch to {layout} layout', 'use the {layout} layout', '{layout} layout', 'change layout to {layout}'],
      run: (args) => api.setLayout(arg(args, 'layout', 'id', 'value')),
    },
    'layout.reset': {
      title: 'Reset layout',
      description: 'Put every pane back where it started.',
      params: {},
      voice: ['reset layout', 'reset the layout', 'put the windows back'],
      run: () => api.reset(),
    },
    'pane.show': {
      title: 'Show pane', params: { pane: paneParam },
      voice: ['show {pane}', 'show the {pane}', 'open {pane}', 'open the {pane} pane'],
      run: (args) => api.show(arg(args, 'pane', 'id')),
    },
    'pane.hide': {
      title: 'Hide pane', params: { pane: paneParam },
      voice: ['hide {pane}', 'hide the {pane}', 'close {pane}', 'close the {pane} pane'],
      run: (args) => api.hide(arg(args, 'pane', 'id')),
    },
    'pane.toggle': {
      title: 'Show or hide pane', params: { pane: paneParam },
      voice: ['toggle {pane}', 'toggle the {pane}'],
      run: (args) => api.toggle(arg(args, 'pane', 'id')),
    },
    'pane.float': {
      title: 'Float pane',
      description: 'Pop a pane out as a window. Switches to the floating layout when another one is on.',
      params: { pane: paneParam },
      voice: ['float {pane}', 'float the {pane}', 'pop out {pane}', 'pop out the {pane}'],
      run: (args) => api.float(arg(args, 'pane', 'id')),
    },
    'pane.dock': {
      title: 'Dock pane',
      params: { pane: paneParam, dock: { type: 'string', enum: [...DOCKS], required: false, description: 'left, center, right or bottom. Leave out to dock where the pane was.' } },
      voice: ['dock {pane}', 'dock the {pane}', 'dock {pane} {dock}', 'dock the {pane} on the {dock}', 'dock {pane} to the {dock}'],
      run: (args) => api.dock(arg(args, 'pane', 'id'), isObject(args) ? (args.dock ?? args.params?.dock) : undefined),
    },
  };

  for (const [id, def] of Object.entries(actions)) {
    const off = safe(() => host?.actions?.add?.(id, def));
    if (typeof off === 'function') cleanups.push(off);
    else if (typeof host?.actions?.remove === 'function') cleanups.push(() => host.actions.remove(id));
  }

  // ---- menus: the shell's own context and application menus list the same entries ----------------------------------

  function addMenu(menuId, item) {
    if (contributed.has(`${menuId}:${item.id}`)) return;
    contributed.add(`${menuId}:${item.id}`);
    const off = safe(() => host?.menus?.add?.(menuId, item));
    if (typeof off === 'function') cleanups.push(off);
  }

  function contribute() {
    if (typeof host?.menus?.add !== 'function') return;
    panes().forEach((p, i) => {
      addMenu('context', {
        id: `layout.pane.${p.id}`, title: p.title ?? p.id, label: p.title ?? p.id, icon: p.icon, group: 'panes', section: 'Panes', order: 100 + i,
        type: 'checkbox', action: 'pane.toggle', params: { pane: p.id },
        get checked() { return !!state.panes[p.id]?.visible; },
        run: () => api.toggle(p.id),
      });
    });
    LAYOUTS.forEach((l, i) => {
      for (const menuId of ['context', 'app']) {
        addMenu(menuId, {
          id: `layout.set.${l.id}`, title: l.title, label: l.title, description: l.description, group: 'layout', section: 'Layout', path: ['View', 'Layout'], order: 200 + i,
          type: 'radio', action: 'layout.set', params: { layout: l.id },
          get checked() { return state.layout === l.id; },
          run: () => api.setLayout(l.id),
        });
      }
    });
    for (const menuId of ['context', 'app']) {
      addMenu(menuId, {
        id: 'layout.reset', title: 'Reset layout', label: 'Reset layout', group: 'layout', section: 'Layout', path: ['View', 'Layout'], order: 290,
        action: 'layout.reset', params: {}, run: () => api.reset(),
      });
    }
  }
  contribute();

  // ---- panes that arrive later ---------------------------------------------------------------------------------------

  if (host?.panes && typeof host.panes.add === 'function') {
    const original = host.panes.add;
    const wrapped = function add(id, def) {
      const result = original.apply(this, arguments);
      if (typeof id === 'string' && isObject(def)) captured.set(id, { ...def, id });
      else if (isObject(id) && typeof id.id === 'string') captured.set(id.id, id);
      if (!destroyed) queueMicrotask(() => { if (!destroyed) api.refresh(); });
      return result;
    };
    const patched = safe(() => { host.panes.add = wrapped; return host.panes.add === wrapped; }, false);
    if (patched) cleanups.push(() => { if (host.panes.add === wrapped) host.panes.add = original; });
  }
  for (const name of ['panes:changed', 'panes:added', 'panes:removed', 'pane:added', 'pane:removed', 'plugins:changed']) {
    const off = safe(() => host?.events?.on?.(name, () => { if (!destroyed) api.refresh(); }));
    if (typeof off === 'function') cleanups.push(off);
  }

  // A host whose settings load asynchronously: take the saved layout when it arrives, unless the user already moved something.
  if (store && !hasSaved) {
    store.loadAsync().then((doc) => {
      if (destroyed || touched || !doc) return;
      hasSaved = true;
      update(() => restore(doc, panes(), { layout: options.layout }), { save: false, user: false });
    }, () => {});
  }

  return api;
}

export { createState };
