// The pane context menu: show or hide any pane, float or dock the pane under the pointer, pick a layout, reset.
// Opens on right-click (long-press on touch) over any pane's header, tab strip, window title or the empty workspace,
// and from the "Panes and layout" button every header carries. Built from the framework's menu controls.

import { DOCKS } from './state.mjs';
import { glyph, h, paneIcon } from './dom.mjs';

const DOCK_LABEL = { left: 'Dock left', center: 'Dock in the middle', right: 'Dock right', bottom: 'Dock at the bottom' };

/** The menu's entries for a controller and an optional target pane; pure data, so it is unit-testable. */
export function paneMenuItems(controller, paneId) {
  const state = controller.getState();
  const view = controller.getView();
  const panes = controller.getPanes();
  const items = [];
  const target = paneId ? panes.find((p) => p.id === paneId) : null;
  const saved = target ? state.panes[target.id] : null;

  if (target && saved) {
    const floating = view.layout === 'floating' && saved.floating && saved.visible;
    items.push({ kind: 'heading', label: target.title ?? target.id });
    if (!floating && view.layout !== 'phone') items.push({ kind: 'item', id: 'float', glyph: 'float', label: 'Float as a window', run: () => controller.float(target.id) });
    if (view.layout === 'floating' || view.layout === 'columns') {
      for (const dock of DOCKS) {
        if (!floating && saved.dock === dock) continue;
        items.push({ kind: 'item', id: `dock.${dock}`, glyph: `dock-${dock}`, label: DOCK_LABEL[dock], run: () => controller.dock(target.id, dock) });
      }
    }
    if (saved.visible) items.push({ kind: 'item', id: 'hide', glyph: 'hide', label: 'Hide', run: () => controller.hide(target.id) });
    items.push({ kind: 'separator' });
  }

  items.push({ kind: 'heading', label: 'Panes' });
  if (!panes.length) items.push({ kind: 'note', label: 'No panes yet' });
  for (const p of panes) {
    items.push({
      kind: 'check', id: `pane.${p.id}`, pane: p, label: p.title ?? p.id, checked: !!state.panes[p.id]?.visible, keepOpen: true,
      run: () => controller.toggle(p.id),
    });
  }
  items.push({ kind: 'separator' }, { kind: 'heading', label: 'Layout' });
  for (const l of controller.layouts) {
    items.push({ kind: 'radio', id: `layout.${l.id}`, glyph: l.id, label: l.title, hint: l.description, checked: state.layout === l.id, run: () => controller.setLayout(l.id) });
  }
  items.push({ kind: 'separator' }, { kind: 'item', id: 'reset', glyph: 'reset', label: 'Reset layout', run: () => controller.reset() });
  return items;
}

/** createPaneMenu({ doc, host, controller, container }) → { open(x, y, paneId, returnFocusTo), close(), isOpen() } */
export function createPaneMenu({ doc, host, controller, container }) {
  const win = doc.defaultView;
  let el = null;
  let target = null;
  let returnTo = null;
  let unsubscribe = null;

  const buttons = () => (el ? [...el.querySelectorAll('.fx-menu__item')] : []);

  function fill(keepFocusId) {
    const list = h(doc, 'ul', { class: 'fx-menu', role: 'none' });
    for (const item of paneMenuItems(controller, target)) {
      if (item.kind === 'separator') { list.append(h(doc, 'li', { class: 'fx-menu__sep', role: 'separator' })); continue; }
      if (item.kind === 'heading') { list.append(h(doc, 'li', { class: 'fx-eyebrow axb-menu__heading', role: 'presentation' }, item.label)); continue; }
      if (item.kind === 'note') { list.append(h(doc, 'li', { class: 'fx-muted axb-menu__heading', role: 'presentation' }, item.label)); continue; }
      const checkable = item.kind === 'check' || item.kind === 'radio';
      const btn = h(doc, 'button', {
        type: 'button', class: `fx-menu__item${item.checked ? ' is-checked' : ''}`, tabindex: '-1', title: item.hint,
        role: item.kind === 'check' ? 'menuitemcheckbox' : item.kind === 'radio' ? 'menuitemradio' : 'menuitem',
        'aria-checked': checkable ? String(!!item.checked) : undefined,
        dataset: { item: item.id },
        onclick: () => {
          try { item.run(); } catch (err) { console.error('[layout] menu action failed', err); }
          if (item.keepOpen && el) fill(item.id); else close();
        },
      },
      checkable ? h(doc, 'span', { class: 'fx-menu__check', 'aria-hidden': 'true' }, item.checked ? glyph(doc, 'check', 14) : null) : null,
      h(doc, 'span', { class: 'fx-menu__icon', 'aria-hidden': 'true' }, item.pane ? paneIcon(doc, host, item.pane) : glyph(doc, item.glyph ?? 'pane')),
      h(doc, 'span', { class: 'fx-menu__label' }, item.label));
      list.append(h(doc, 'li', { class: 'fx-menu__li', role: 'none' }, btn));
    }
    el.replaceChildren(list);
    if (keepFocusId) (buttons().find((b) => b.dataset.item === keepFocusId) ?? buttons()[0])?.focus();
  }

  function place(x, y) {
    const vw = doc.documentElement.clientWidth || win.innerWidth;
    const vh = doc.documentElement.clientHeight || win.innerHeight;
    el.style.maxHeight = `${vh}px`;
    // Layout size, not the painted box: the menu's opening animation scales it while it is measured.
    el.style.left = `${Math.max(0, Math.min(x, vw - el.offsetWidth))}px`;
    el.style.top = `${Math.max(0, Math.min(y, vh - el.offsetHeight))}px`;
  }

  function onKey(e) {
    const list = buttons();
    const at = list.indexOf(doc.activeElement);
    const go = (i) => { e.preventDefault(); list[(i + list.length) % list.length]?.focus(); };
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at <= 0 ? list.length - 1 : at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(list.length - 1);
    else if (e.key === 'Tab') { e.preventDefault(); close(); }
  }
  const onOutside = (e) => { if (el && !el.contains(e.target)) close(false); };
  const onLeave = () => close(false);

  function close(restoreFocus = true) {
    if (!el) return;
    doc.removeEventListener('pointerdown', onOutside, true);
    win.removeEventListener('resize', onLeave);
    win.removeEventListener('blur', onLeave);
    unsubscribe?.();
    unsubscribe = null;
    el.remove();
    el = null;
    if (restoreFocus && returnTo?.isConnected) returnTo.focus?.();
    returnTo = null;
  }

  function open(x, y, paneId = null, focusBack = null) {
    close(false);
    target = paneId;
    returnTo = focusBack ?? (doc.activeElement !== doc.body ? doc.activeElement : null);
    el = h(doc, 'div', { class: 'fx-popover fx-ctx axb-menu', role: 'menu', 'aria-label': 'Panes and layout', onkeydown: onKey, oncontextmenu: (e) => e.preventDefault() });
    container.append(el);
    fill();
    place(x, y);
    buttons()[0]?.focus();
    doc.addEventListener('pointerdown', onOutside, true);
    win.addEventListener('resize', onLeave);
    win.addEventListener('blur', onLeave);
    // An action from somewhere else (voice, API) while the menu is up: keep its ticks true.
    unsubscribe = controller.subscribe(() => { if (el) fill(doc.activeElement?.dataset?.item); });
  }

  return { open, close, isOpen: () => !!el };
}
