// mountLayout(rootEl, host): draws the IDE's panes in the layout the customer picked and keeps the drawing in step
// with the layout state. Panes come from the plugin host (host.panes.add(id, { title, icon, render, defaultDock }));
// each pane's render(el, ctx) runs once, the first time the pane is shown, and its element is then moved between
// docks, windows and layouts without being rebuilt, so an editor keeps its cursor and a preview keeps running.

import { createLayoutController } from './controller.mjs';
import { DOCK_SIZE, FLOAT_MIN, FOCUS_SPLIT, SIDE_DOCKS } from './state.mjs';
import { drag, glyph, h, iconButton, paneIcon } from './dom.mjs';
import { createPaneMenu } from './menu.mjs';

const STYLE_ID = 'axb-layout-styles';
/** Below this many root ems of width the phone layout takes over (the framework's small-viewport cut-off wins when it is stamped). */
const PHONE_EMS = 40;
/** Share of the workspace along each edge where a dragged window docks. */
const DOCK_EDGE = 0.045;
const TEAR_DISTANCE = 28;
const KEY_STEP = 0.02;
const WINDOW_EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
const DOCK_NAME = { left: 'Left', center: 'Workspace', right: 'Right', bottom: 'Bottom' };
const COLLAPSE_GLYPH = { left: 'left', right: 'right', bottom: 'down' };
const EXPAND_GLYPH = { left: 'right', right: 'left', bottom: 'up' };

const pct = (n) => `${Math.round(n * 100000) / 1000}%`;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const esc = (s) => String(s).replace(/["\\]/g, '\\$&');

function ensureStyles(doc) {
  if (doc.getElementById(STYLE_ID) || doc.querySelector('link[href*="layouts/layouts.css"]')) return;
  const link = doc.createElement('link');
  link.id = STYLE_ID;
  link.rel = 'stylesheet';
  link.href = new URL('./layouts.css', import.meta.url).href;
  doc.head.append(link);
}

/**
 * Mounts the layout into rootEl and returns the controller (setLayout, show, hide, float, dock, reset, subscribe,
 * getState, getView, …) with destroy() added. options: { layout, storage, userId, saveDelay, persist, styles: false }.
 */
export function mountLayout(rootEl, host, options = {}) {
  if (!rootEl || rootEl.nodeType !== 1) throw new TypeError('mountLayout(rootEl, host): rootEl must be an element');
  const doc = rootEl.ownerDocument;
  const win = doc.defaultView;
  const controller = createLayoutController(host, options);
  const bodies = new Map(); // pane id → { el, rendered, dispose }
  const disposers = [];
  let structure = null;
  let frame = null; // the element holding the current drawing
  let dropEl = null;

  if (options.styles !== false) ensureStyles(doc);
  rootEl.classList.add('axb-layout');
  const menu = createPaneMenu({ doc, host, controller, container: rootEl });

  const titleOf = (id) => controller.getPane(id)?.title ?? id;
  const workRect = () => (frame?.querySelector('.axb-work') ?? rootEl).getBoundingClientRect();

  // ---- pane bodies -------------------------------------------------------------------------------------------------

  function bodyOf(id) {
    let body = bodies.get(id);
    if (!body) {
      body = { el: h(doc, 'div', { class: 'axb-pane', role: 'tabpanel', 'aria-label': titleOf(id), dataset: { pane: id } }), rendered: false, dispose: null };
      bodies.set(id, body);
    }
    return body;
  }

  function renderBody(id) {
    const body = bodyOf(id);
    if (body.rendered) return;
    body.rendered = true;
    const pane = controller.getPane(id);
    try {
      if (typeof pane?.render !== 'function') throw new Error(`pane "${id}" has no render function`);
      const out = pane.render(body.el, { host, paneId: id, layout: controller });
      if (typeof out === 'function') body.dispose = out;
      else if (out && typeof out === 'object' && out.nodeType) body.el.append(out);
      else if (typeof out === 'string') body.el.append(doc.createTextNode(out));
      else if (out && typeof out.dispose === 'function') body.dispose = () => out.dispose();
      else if (out && typeof out.destroy === 'function') body.dispose = () => out.destroy();
    } catch (err) {
      console.error(`[layout] pane "${id}" failed to render`, err);
      body.el.replaceChildren(h(doc, 'div', { class: 'fx-empty', role: 'alert' }, `${titleOf(id)} could not be shown. Hide it and show it again, or reload the builder.`));
    }
  }

  function dropBody(id) {
    const body = bodies.get(id);
    if (!body) return;
    try { body.dispose?.(); } catch (err) { console.error(`[layout] pane "${id}" failed to clean up`, err); }
    body.el.remove();
    bodies.delete(id);
  }

  /** Move a live node without resetting it where the browser can (moveBefore keeps iframes and focus alive). */
  function adopt(container, el) {
    if (el.parentNode === container) return;
    if (el.isConnected && container.isConnected && typeof container.moveBefore === 'function') {
      try { container.moveBefore(el, null); return; } catch { /* different tree: fall through */ }
    }
    container.append(el);
  }

  // ---- chrome ------------------------------------------------------------------------------------------------------

  const openMenuAt = (e, paneId) => { e.preventDefault(); e.stopPropagation(); menu.open(e.clientX, e.clientY, paneId ?? null); };
  const menuButton = (paneId) => iconButton(doc, 'more', 'Panes and layout', (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    menu.open(r.left, r.bottom, typeof paneId === 'function' ? paneId() : paneId, e.currentTarget);
  }, { attrs: { 'aria-haspopup': 'menu' } });

  function tabKeys(e) {
    const tabs = [...e.currentTarget.querySelectorAll('[role="tab"]')];
    const at = tabs.indexOf(doc.activeElement);
    if (at < 0) return;
    const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const next = tabs[(to + tabs.length) % tabs.length];
    next.focus();
    next.click();
  }

  function tabButton(id, active, onPick, tearable) {
    const pane = controller.getPane(id);
    let torn = false;
    const btn = h(doc, 'button', {
      type: 'button', class: `fx-tab${active ? ' is-active' : ''}`, role: 'tab', 'aria-selected': String(active), tabindex: active ? '0' : '-1',
      title: titleOf(id), dataset: { pane: id },
      onclick: () => { if (torn) { torn = false; return; } onPick(id); },
      oncontextmenu: (e) => openMenuAt(e, id),
    }, paneIcon(doc, host, pane), h(doc, 'span', { class: 'fx-tab__text' }, titleOf(id)));
    if (tearable) {
      btn.addEventListener('pointerdown', (e) => {
        let ghost = null;
        drag(e, {
          move(ev, dx, dy) {
            if (!ghost && Math.hypot(dx, dy) < TEAR_DISTANCE) return;
            if (!ghost) { ghost = h(doc, 'div', { class: 'fx-dragghost' }, titleOf(id)); rootEl.append(ghost); }
            ghost.style.left = `${ev.clientX + 12}px`;
            ghost.style.top = `${ev.clientY + 12}px`;
          },
          end(ev) {
            if (!ghost) return;
            ghost.remove();
            torn = true;
            win.setTimeout(() => { torn = false; }, 0);
            const r = workRect();
            const saved = controller.getState().panes[id]?.rect ?? { w: 0.3, h: 0.4 };
            controller.float(id, { x: (ev.clientX - r.left) / r.width - saved.w / 2, y: (ev.clientY - r.top) / r.height - 0.02 });
          },
          cancel() { ghost?.remove(); },
        });
      });
    }
    return btn;
  }

  /** A docked group: a tab per pane, the group's buttons and the panes' bodies (only the front one shown). */
  function dockGroup(view, dock, info, placements) {
    const floatingOn = view.layout === 'floating';
    const active = () => controller.getView().docks?.[dock]?.active ?? info.active;
    const body = h(doc, 'div', { class: 'fx-tabgroup__body axb-dock__body' });
    const bar = h(doc, 'div', { class: 'fx-tabgroup__bar', oncontextmenu: (e) => openMenuAt(e, active()) },
      h(doc, 'div', { class: 'axb-tabs', role: 'tablist', 'aria-label': `${DOCK_NAME[dock]} panes`, onkeydown: tabKeys },
        info.panes.map((id) => tabButton(id, id === info.active, (pid) => controller.activate(dock, pid), floatingOn))),
      h(doc, 'span', { class: 'fx-tabgroup__spacer' }),
      h(doc, 'div', { class: 'axb-dock__tools', role: 'toolbar', 'aria-label': `${DOCK_NAME[dock]} pane tools` },
        info.panes.length ? iconButton(doc, 'float', 'Float as a window', () => { const id = active(); if (id) controller.float(id); }) : null,
        info.panes.length ? iconButton(doc, 'hide', 'Hide this pane', () => { const id = active(); if (id) controller.hide(id); }) : null,
        dock !== 'center' ? iconButton(doc, COLLAPSE_GLYPH[dock], `Collapse the ${DOCK_NAME[dock].toLowerCase()} column`, () => controller.collapse(dock, true)) : null,
        menuButton(active)));
    if (!info.panes.length) body.append(h(doc, 'div', { class: 'fx-empty' }, 'Nothing is docked here. Right-click to show a pane.'));
    else placements.push({ container: body, ids: info.panes, active: info.active });
    return h(doc, 'section', { class: 'fx-tabgroup axb-dock', 'aria-label': `${DOCK_NAME[dock]} panes`, dataset: { dock, fxTabs: info.panes.length } }, bar, body);
  }

  /** A collapsed side column: a slim rail with a button per pane and one to open it again. */
  function dockRail(dock, info) {
    const open = (id) => controller.update((s) => {
      const withTab = id ? { ...s, docks: { ...s.docks, [dock]: { ...s.docks[dock], active: id } } } : s;
      return { ...withTab, docks: { ...withTab.docks, [dock]: { ...withTab.docks[dock], collapsed: false } } };
    });
    return h(doc, 'div', {
      class: 'fx-tabgroup axb-rail', role: 'toolbar', 'aria-label': `${DOCK_NAME[dock]} panes, collapsed`, 'aria-orientation': dock === 'bottom' ? 'horizontal' : 'vertical',
      dataset: { dock }, oncontextmenu: (e) => openMenuAt(e, null),
    },
    iconButton(doc, EXPAND_GLYPH[dock], `Expand the ${DOCK_NAME[dock].toLowerCase()} column`, () => open(null), { attrs: { 'aria-expanded': 'false' } }),
    info.panes.map((id) => h(doc, 'button', {
      type: 'button', class: 'fx-iconbtn', title: titleOf(id), 'aria-label': `Show ${titleOf(id)}`, dataset: { pane: id },
      onclick: () => open(id), oncontextmenu: (e) => openMenuAt(e, id),
    }, paneIcon(doc, host, controller.getPane(id)))));
  }

  /**
   * A splitter between two cells. `read(event, rect)` turns a pointer position into the new size (a fraction), `apply`
   * shows it while dragging and `commit` saves it. Arrow keys nudge it.
   */
  function splitter({ orientation, label, limits, value, read, apply, commit, sign = 1 }) {
    const el = h(doc, 'div', {
      class: 'fx-splitter', role: 'separator', tabindex: '0', 'aria-orientation': orientation, 'aria-label': label,
      'aria-valuemin': Math.round(limits.min * 100), 'aria-valuemax': Math.round(limits.max * 100), 'aria-valuenow': Math.round(value() * 100),
      onpointerdown: (e) => {
        e.preventDefault();
        const rect = workRect();
        let latest = value();
        el.classList.add('is-active');
        rootEl.classList.add('is-dragging');
        const done = () => { el.classList.remove('is-active'); rootEl.classList.remove('is-dragging'); commit(latest); };
        drag(e, {
          move(ev) { latest = clamp(read(ev, rect), limits.min, limits.max); apply(latest); },
          end: done,
        });
      },
      onkeydown: (e) => {
        const grow = orientation === 'vertical' ? { ArrowRight: 1, ArrowLeft: -1 } : { ArrowDown: 1, ArrowUp: -1 };
        if (!(e.key in grow)) return;
        e.preventDefault();
        commit(clamp(value() + grow[e.key] * sign * KEY_STEP, limits.min, limits.max));
        frame?.querySelector(`.fx-splitter[aria-label="${label}"]`)?.focus();
      },
      oncontextmenu: (e) => openMenuAt(e, null),
    });
    return el;
  }

  function dockSplitter(dock) {
    const size = () => controller.getState().docks[dock].size;
    return splitter({
      orientation: dock === 'bottom' ? 'horizontal' : 'vertical',
      label: `Resize the ${DOCK_NAME[dock].toLowerCase()} column`,
      limits: DOCK_SIZE[dock],
      value: size,
      sign: dock === 'left' ? 1 : -1,
      read: (ev, r) => (dock === 'left' ? (ev.clientX - r.left) / r.width : dock === 'right' ? (r.right - ev.clientX) / r.width : (r.bottom - ev.clientY) / r.height),
      apply: (v) => { const el = frame?.querySelector(`.axb-cell[data-dock="${dock}"]`); if (el) el.style.flexBasis = pct(v); },
      commit: (v) => controller.resizeDock(dock, v),
    });
  }

  function floatWindow(item, placements) {
    const id = item.id;
    const pane = controller.getPane(id);
    const body = h(doc, 'div', { class: 'fx-window__body axb-float__body' });
    placements.push({ container: body, ids: [id], active: id });
    const rectNow = () => controller.getState().panes[id].rect;
    const el = h(doc, 'section', {
      class: 'fx-window axb-float', role: 'group', 'aria-label': `${titleOf(id)} window`, dataset: { pane: id },
      style: { left: pct(item.rect.x), top: pct(item.rect.y), width: pct(item.rect.w), height: pct(item.rect.h), 'z-index': String(item.z) },
      onpointerdown: () => { setFocused(id); controller.raise(id); },
    });
    const show = (r) => { el.style.left = pct(r.x); el.style.top = pct(r.y); el.style.width = pct(r.w); el.style.height = pct(r.h); };

    const title = h(doc, 'div', {
      class: 'fx-window__title', tabindex: '0', title: 'Drag to move. Drag to an edge to dock. Arrow keys move, Shift and arrow keys resize.',
      'aria-label': `${titleOf(id)}: move window`, 'aria-roledescription': 'window title bar',
      ondblclick: () => controller.dock(id),
      oncontextmenu: (e) => openMenuAt(e, id),
      onkeydown: (e) => {
        const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!dir || e.target !== title) return;
        e.preventDefault();
        const r = rectNow();
        controller.move(id, e.shiftKey ? { w: r.w + dir[0] * KEY_STEP, h: r.h + dir[1] * KEY_STEP } : { x: r.x + dir[0] * KEY_STEP, y: r.y + dir[1] * KEY_STEP });
      },
      onpointerdown: (e) => {
        if (e.target.closest('button')) return;
        const start = rectNow();
        const work = workRect();
        let next = start;
        let zone = null;
        const begun = drag(e, {
          move(ev, dx, dy) {
            next = { ...start, x: clamp(start.x + dx / work.width, 0, 1 - start.w), y: clamp(start.y + dy / work.height, 0, 1 - start.h) };
            show(next);
            zone = Math.hypot(dx, dy) > TEAR_DISTANCE / 2 ? dockZone(ev, work) : null;
            showDrop(zone, work);
          },
          end() {
            rootEl.classList.remove('is-dragging');
            showDrop(null);
            if (zone) controller.dock(id, zone); else controller.move(id, next);
          },
        });
        if (begun) rootEl.classList.add('is-dragging');
      },
    },
    paneIcon(doc, host, pane),
    h(doc, 'span', { class: 'fx-window__name' }, titleOf(id)),
    iconButton(doc, 'dock', 'Dock this window', () => controller.dock(id)),
    menuButton(id),
    iconButton(doc, 'close', 'Hide this pane', () => controller.hide(id)));

    const edges = WINDOW_EDGES.map((edge) => h(doc, 'div', {
      class: `axb-edge axb-edge--${edge}`, 'aria-hidden': 'true',
      onpointerdown: (e) => {
        e.preventDefault();
        e.stopPropagation();
        setFocused(id);
        controller.raise(id);
        const start = rectNow();
        const work = workRect();
        const style = win.getComputedStyle(el);
        const minW = Math.max(FLOAT_MIN.w, (parseFloat(style.minWidth) || 0) / work.width);
        const minH = Math.max(FLOAT_MIN.h, (parseFloat(style.minHeight) || 0) / work.height);
        let next = start;
        const begun = drag(e, {
          move(ev, dx, dy) {
            const fx = dx / work.width;
            const fy = dy / work.height;
            let { x, y, w, h: hh } = start;
            if (edge.includes('e')) w = clamp(start.w + fx, minW, 1 - start.x);
            if (edge.includes('s')) hh = clamp(start.h + fy, minH, 1 - start.y);
            if (edge.includes('w')) { const right = start.x + start.w; x = clamp(start.x + fx, 0, right - minW); w = right - x; }
            if (edge.includes('n')) { const bottom = start.y + start.h; y = clamp(start.y + fy, 0, bottom - minH); hh = bottom - y; }
            next = { x, y, w, h: hh };
            show(next);
          },
          end() { rootEl.classList.remove('is-dragging'); controller.move(id, next); },
        });
        if (begun) rootEl.classList.add('is-dragging');
      },
    }));

    el.append(title, body, ...edges);
    return el;
  }

  function setFocused(id) {
    for (const w of frame?.querySelectorAll('.axb-float') ?? []) w.classList.toggle('is-focused', w.dataset.pane === id);
  }

  /** The dock a pointer is over while a window is dragged: the strip along each edge of the workspace. */
  function dockZone(ev, work) {
    const fx = (ev.clientX - work.left) / work.width;
    const fy = (ev.clientY - work.top) / work.height;
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;
    if (fx <= DOCK_EDGE) return 'left';
    if (fx >= 1 - DOCK_EDGE) return 'right';
    if (fy >= 1 - DOCK_EDGE) return 'bottom';
    if (fy <= DOCK_EDGE) return 'center';
    return null;
  }

  function showDrop(zone, work) {
    if (!zone) { dropEl?.remove(); dropEl = null; return; }
    if (!dropEl) {
      dropEl = h(doc, 'div', { class: 'fx-dock-drop', 'aria-hidden': 'true' }, h(doc, 'span', { class: 'fx-dock-drop__label' }));
      rootEl.append(dropEl);
    }
    const docks = controller.getState().docks;
    const side = zone === 'center' ? null : docks[zone].size;
    const box = zone === 'left' ? { x: 0, y: 0, w: side, h: 1 }
      : zone === 'right' ? { x: 1 - side, y: 0, w: side, h: 1 }
      : zone === 'bottom' ? { x: 0, y: 1 - side, w: 1, h: side }
      : { x: 0.25, y: 0, w: 0.5, h: 0.5 };
    dropEl.style.left = `${work.left + box.x * work.width}px`;
    dropEl.style.top = `${work.top + box.y * work.height}px`;
    dropEl.style.width = `${box.w * work.width}px`;
    dropEl.style.height = `${box.h * work.height}px`;
    dropEl.firstChild.textContent = zone === 'center' ? 'Dock in the middle' : `Dock ${zone}`;
  }

  // ---- the four layouts --------------------------------------------------------------------------------------------

  function buildDocked(view, placements) {
    const side = (dock) => {
      const info = view.docks[dock];
      if (!info.panes.length) return [];
      const cell = info.collapsed
        ? h(doc, 'div', { class: 'axb-cell axb-cell--rail', dataset: { dock } }, dockRail(dock, info))
        : h(doc, 'div', { class: 'fx-split__cell axb-cell', dataset: { dock }, style: { 'flex-basis': pct(info.size) } }, dockGroup(view, dock, info, placements));
      const bar = info.collapsed ? null : dockSplitter(dock);
      return dock === 'left' ? [cell, bar] : [bar, cell];
    };
    const middle = h(doc, 'div', { class: 'fx-split fx-split--v axb-middle' },
      h(doc, 'div', { class: 'fx-split__cell axb-cell axb-cell--grow', dataset: { dock: 'center' } }, dockGroup(view, 'center', view.docks.center, placements)),
      side('bottom'));
    const work = h(doc, 'div', { class: 'axb-work', oncontextmenu: (e) => openMenuAt(e, null) },
      h(doc, 'div', { class: 'fx-split fx-split--h axb-docks' }, side('left'), middle, side('right')));
    for (const item of view.floats) work.append(floatWindow(item, placements));
    return work;
  }

  function buildFocus(view, placements) {
    const cell = (id, grow) => {
      const body = h(doc, 'div', { class: 'fx-tabgroup__body axb-dock__body' });
      placements.push({ container: body, ids: [id], active: id });
      return h(doc, 'div', { class: `fx-split__cell axb-cell${grow ? ' axb-cell--grow' : ''}`, dataset: { slot: grow ? 'secondary' : 'primary' }, style: grow ? {} : { 'flex-basis': pct(view.split) } },
        h(doc, 'section', { class: 'fx-tabgroup axb-dock', 'aria-label': titleOf(id), dataset: { pane: id } },
          h(doc, 'div', { class: 'fx-tabgroup__bar', oncontextmenu: (e) => openMenuAt(e, id) },
            h(doc, 'div', { class: 'axb-tabs axb-focus__title' }, paneIcon(doc, host, controller.getPane(id)), h(doc, 'span', { class: 'fx-window__name' }, titleOf(id))),
            h(doc, 'span', { class: 'fx-tabgroup__spacer' }),
            h(doc, 'div', { class: 'axb-dock__tools', role: 'toolbar', 'aria-label': `${titleOf(id)} tools` },
              iconButton(doc, 'hide', 'Hide this pane', () => controller.hide(id)), menuButton(id))),
          body));
    };
    const work = h(doc, 'div', { class: 'axb-work', oncontextmenu: (e) => openMenuAt(e, null) });
    if (!view.primary) { work.append(emptyState()); return work; }
    const split = h(doc, 'div', { class: 'fx-split fx-split--h axb-docks' });
    if (!view.secondary) split.append(cell(view.primary, true));
    else {
      split.append(cell(view.primary, false), splitter({
        orientation: 'vertical', label: 'Resize the two panes', limits: FOCUS_SPLIT, value: () => controller.getState().focus.split,
        read: (ev, r) => (ev.clientX - r.left) / r.width,
        apply: (v) => { const el = frame?.querySelector('.axb-cell[data-slot="primary"]'); if (el) el.style.flexBasis = pct(v); },
        commit: (v) => controller.setFocusSplit(v),
      }), cell(view.secondary, true));
    }
    work.append(split);
    return work;
  }

  function buildPhone(view, placements) {
    const body = h(doc, 'div', { class: 'axb-phone__body' });
    if (view.panes.length) placements.push({ container: body, ids: view.panes, active: view.active });
    else body.append(emptyState());
    const tabs = h(doc, 'div', {
      class: 'fx-tabs fx-tabs--group axb-phone__tabs', role: 'tablist', 'aria-label': 'Panes', onkeydown: tabKeys,
      dataset: { fxTabs: 'underline', fxTabsPosition: 'bottom', fxTabsOverflow: 'scroll', fxTabsDisplay: 'both', fxTabsDivider: 'off' },
    }, view.panes.map((id) => tabButton(id, id === view.active, (pid) => controller.switchTo(pid), false)));
    return h(doc, 'div', { class: 'axb-work axb-phone' }, body,
      h(doc, 'div', { class: 'axb-phone__bar', oncontextmenu: (e) => openMenuAt(e, controller.getView().active) }, tabs,
        h(doc, 'div', { class: 'axb-dock__tools', role: 'toolbar', 'aria-label': 'Pane tools' }, menuButton(() => controller.getView().active))));
  }

  const emptyState = () => h(doc, 'div', { class: 'fx-empty' }, controller.getPanes().length
    ? 'Every pane is hidden. Right-click, or use the Panes and layout button, to show one.'
    : 'No panes yet. Plugins add panes to the builder.');

  // ---- drawing -----------------------------------------------------------------------------------------------------

  /** What decides the element tree. Sizes, positions, stacking and front tabs are patched in place instead. */
  function signature(view) {
    if (view.layout === 'phone') return JSON.stringify(['phone', view.panes]);
    if (view.layout === 'focus') return JSON.stringify(['focus', view.primary, view.secondary]);
    return JSON.stringify([view.layout, SIDE_DOCKS.map((d) => view.docks[d].collapsed), ['left', 'center', 'right', 'bottom'].map((d) => view.docks[d].panes), view.floats.map((f) => f.id).sort()]);
  }

  function activate(container, ids, active) {
    for (const id of ids) {
      const body = bodyOf(id);
      body.el.hidden = id !== active;
      if (id === active) renderBody(id);
    }
    for (const tab of container.closest('.axb-dock, .axb-phone')?.querySelectorAll('[role="tab"]') ?? []) {
      const on = tab.dataset.pane === active;
      tab.classList.toggle('is-active', on);
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
    }
  }

  function patch(view) {
    if (view.layout === 'phone') {
      const body = frame.querySelector('.axb-phone__body');
      if (body && view.panes.length) activate(body, view.panes, view.active);
      frame.querySelector('.axb-phone__tabs [aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      return;
    }
    if (view.layout === 'focus') {
      const cell = frame.querySelector('.axb-cell[data-slot="primary"]');
      if (cell) cell.style.flexBasis = pct(view.split);
      const bar = frame.querySelector('.axb-docks > .fx-splitter');
      if (bar) bar.setAttribute('aria-valuenow', String(Math.round(view.split * 100)));
      return;
    }
    for (const dock of ['left', 'center', 'right', 'bottom']) {
      const info = view.docks[dock];
      const cell = frame.querySelector(`.axb-cell[data-dock="${dock}"]`);
      if (!cell) continue;
      if (dock !== 'center' && !info.collapsed) {
        cell.style.flexBasis = pct(info.size);
        const bar = dock === 'left' ? cell.nextElementSibling : cell.previousElementSibling;
        if (bar?.classList.contains('fx-splitter')) bar.setAttribute('aria-valuenow', String(Math.round(info.size * 100)));
      }
      const body = cell.querySelector('.axb-dock__body');
      if (body && info.panes.length && !info.collapsed) activate(body, info.panes, info.active);
    }
    const top = view.floats.length ? view.floats[view.floats.length - 1].id : null;
    for (const item of view.floats) {
      const el = frame.querySelector(`.axb-float[data-pane="${esc(item.id)}"]`);
      if (!el) continue;
      el.style.left = pct(item.rect.x);
      el.style.top = pct(item.rect.y);
      el.style.width = pct(item.rect.w);
      el.style.height = pct(item.rect.h);
      el.style.zIndex = String(item.z);
      el.classList.toggle('is-focused', item.id === top);
    }
  }

  function draw(view) {
    const registered = new Set(controller.getPanes().map((p) => p.id));
    for (const id of [...bodies.keys()]) if (!registered.has(id)) dropBody(id);

    const sig = signature(view);
    rootEl.dataset.layout = view.layout;
    if (sig !== structure || !frame) {
      structure = sig;
      const focused = doc.activeElement && rootEl.contains(doc.activeElement) ? focusKey(doc.activeElement) : null;
      const placements = [];
      const next = view.layout === 'phone' ? buildPhone(view, placements) : view.layout === 'focus' ? buildFocus(view, placements) : buildDocked(view, placements);
      const old = frame;
      frame = next;
      rootEl.append(next);
      for (const p of placements) for (const id of p.ids) adopt(p.container, bodyOf(id).el);
      old?.remove();
      for (const p of placements) activate(p.container, p.ids, p.active);
      if (focused) refocus(focused);
    }
    patch(view);
  }

  // Keep keyboard focus on the same control across a rebuild (a tab, a header button, a splitter).
  function focusKey(el) {
    if (el.closest('.axb-pane') || el.closest('.axb-menu')) return null;
    const holder = el.closest('[data-pane], [data-dock]');
    return { label: el.getAttribute('aria-label'), role: el.getAttribute('role'), pane: holder?.dataset.pane ?? null, dock: holder?.dataset.dock ?? null, tabPane: el.dataset?.pane ?? null };
  }
  function refocus(key) {
    if (doc.activeElement && doc.activeElement !== doc.body && doc.activeElement.isConnected) return;
    const all = [...frame.querySelectorAll('button, [tabindex]')];
    const hit = (key.role === 'tab' && all.find((el) => el.getAttribute('role') === 'tab' && el.dataset.pane === key.tabPane))
      || all.find((el) => el.getAttribute('aria-label') === key.label && (el.closest('[data-pane], [data-dock]')?.dataset.pane ?? null) === key.pane)
      || all.find((el) => el.getAttribute('aria-label') === key.label);
    hit?.focus?.();
  }

  // ---- phone-width screens -----------------------------------------------------------------------------------------

  function checkWidth() {
    const de = doc.documentElement;
    const stamped = de.hasAttribute('data-fx-small') || de.hasAttribute('data-fx-tiny');
    const em = parseFloat(win.getComputedStyle(de).fontSize) || 16;
    const narrow = rootEl.clientWidth > 0 && rootEl.clientWidth / em < PHONE_EMS;
    controller.force(stamped || narrow ? 'phone' : null);
  }
  if (typeof win.ResizeObserver === 'function') {
    const ro = new win.ResizeObserver(checkWidth);
    ro.observe(rootEl);
    disposers.push(() => ro.disconnect());
  }
  if (typeof win.MutationObserver === 'function') {
    const mo = new win.MutationObserver(checkWidth);
    mo.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-fx-small', 'data-fx-tiny'] });
    disposers.push(() => mo.disconnect());
  }

  disposers.push(controller.subscribe((view) => draw(view)));
  checkWidth();
  draw(controller.getView());

  return Object.assign(controller, {
    root: rootEl,
    openMenu: (x, y, paneId) => menu.open(x, y, paneId ?? null),
    destroy: ((destroyController) => () => {
      menu.close(false);
      for (const fn of disposers.splice(0)) { try { fn(); } catch { /* keep tearing down */ } }
      for (const id of [...bodies.keys()]) dropBody(id);
      showDrop(null);
      frame?.remove();
      frame = null;
      rootEl.classList.remove('axb-layout', 'is-dragging');
      delete rootEl.dataset.layout;
      destroyController();
    })(controller.destroy),
  });
}

export { glyph };
