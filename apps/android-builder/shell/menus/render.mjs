/**
 * Menu rendering for the IDE shell: the popup menu (used by the application menu, the context menu and overflow
 * menus), the application menu bar and the navigation menu. Trees come from ./build.mjs; markup is the
 * framework's menu controls (fx-menubar, fx-dropdown, fx-ctx, fx-menu, fx-nav).
 */
import { el, icon, clear, isNarrow, placeAt } from './dom.mjs';

let openPopup = null;

/** Closes whatever popup menu is open. */
export function closeMenus() { openPopup?.close(); }
export const menuIsOpen = () => !!openPopup;

/**
 * Opens a popup menu.
 *   nodes     built tree (buildMenu / buildContextMenu)
 *   at        { x, y } or { anchor: Element } (opens under the anchor)
 *   kind      'dropdown' | 'context'
 *   onRun     (node) => void, called for an item with an action
 *   onClose   () => void
 *   onSibling (dir) => void, ArrowLeft / ArrowRight at the top level (menu bar roving)
 * On a phone-width viewport submenus drill down in place; on desktop they open beside their row.
 */
export function openMenu({ nodes, at, kind = 'dropdown', label = 'Menu', onRun, onClose, onSibling, title = '' }) {
  closeMenus();
  const layers = []; // desktop: one box per open level
  const drill = isNarrow();
  const stack = [{ title, nodes }]; // phone: drill-down path
  const restore = document.activeElement;
  let closed = false;

  const close = (refocus = true) => {
    if (closed) return;
    closed = true;
    layers.forEach((l) => l.box.remove());
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('blur', onResize);
    if (openPopup === api) openPopup = null;
    if (refocus && restore instanceof HTMLElement && restore.isConnected) restore.focus();
    onClose?.();
  };
  const api = { close };

  const run = (node) => {
    if (node.disabled) return;
    close();
    onRun?.(node);
  };

  const rowFor = (node, level) => {
    if (node.type === 'separator') return el('li', { class: 'fx-menu__sep', role: 'separator' });
    const sub = node.type === 'submenu';
    const checkable = node.checked !== undefined;
    const btn = el('button', {
      class: ['fx-menu__item', node.checked && 'is-checked'], type: 'button', tabindex: '-1',
      role: checkable ? 'menuitemcheckbox' : 'menuitem', disabled: node.disabled || undefined,
      aria: { haspopup: sub ? 'menu' : null, expanded: sub ? 'false' : null, checked: checkable ? String(!!node.checked) : null },
      title: node.missing ? 'This command is not available yet' : node.description || null,
      dataset: { id: node.id, danger: node.danger || undefined },
    },
      checkable ? el('span', { class: 'fx-menu__check' }, node.checked ? icon('check', 14) : null) : el('span', { class: 'fx-menu__icon' }, icon(node.icon, 16)),
      el('span', { class: 'fx-menu__label', text: node.title }),
      node.badge !== null && node.badge !== undefined && node.badge !== '' ? el('span', { class: 'fx-menu__badge', text: node.badge }) : null,
      !sub && node.shortcutLabel ? el('kbd', { class: 'fx-kbd', text: node.shortcutLabel }) : null,
      sub ? el('span', { class: 'fx-menu__chevron' }, icon('chevron-right', 14)) : null,
    );
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (sub) openSub(node, btn, level, true); else run(node);
    });
    if (!drill) {
      btn.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'touch') return;
        btn.focus({ preventScroll: true });
        if (sub) openSub(node, btn, level, false); else closeFrom(level + 1);
      });
    }
    return el('li', { class: 'fx-menu__li', role: 'none' }, btn);
  };

  const boxFor = (levelNodes, level, heading) => {
    const list = el('ul', { class: 'fx-menu fx-menu__scroll', role: 'menu', aria: { label: heading || label } });
    if (drill && level > 0) {
      const back = el('button', { class: 'fx-menu__item', type: 'button', tabindex: '-1', role: 'menuitem', dataset: { back: '1' } },
        el('span', { class: 'fx-menu__icon' }, icon('chevron-left', 16)), el('span', { class: 'fx-menu__label', text: heading || 'Back' }));
      back.addEventListener('click', (e) => { e.stopPropagation(); goBack(); });
      list.append(el('li', { class: 'fx-menu__li', role: 'none' }, back), el('li', { class: 'fx-menu__sep', role: 'separator' }));
    }
    for (const n of levelNodes) list.append(rowFor(n, level));
    if (!levelNodes.length) list.append(el('li', { class: 'fx-menu__row', text: 'Nothing here yet' }));
    return el('div', { class: ['fx-popover', kind === 'context' ? 'fx-ctx' : 'fx-dropdown', 'ab-menu'], dataset: { level } }, list);
  };

  const items = (box) => [...box.querySelectorAll('.fx-menu__item:not(:disabled)')];
  const focusFirst = (box) => items(box)[0]?.focus({ preventScroll: true });

  const closeFrom = (level) => {
    while (layers.length > level) {
      const l = layers.pop();
      l.box.remove();
      l.owner?.setAttribute('aria-expanded', 'false');
    }
  };

  function openSub(node, btn, level, focus) {
    if (drill) {
      stack.push({ title: node.title, nodes: node.children });
      renderDrill();
      return;
    }
    if (layers[level + 1]?.owner === btn) { if (focus) focusFirst(layers[level + 1].box); return; }
    closeFrom(level + 1);
    const box = boxFor(node.children, level + 1, node.title);
    document.body.append(box);
    const r = btn.getBoundingClientRect();
    placeAt(box, r.right, r.top, { flipX: r.left });
    btn.setAttribute('aria-expanded', 'true');
    layers.push({ box, owner: btn });
    if (focus) focusFirst(box);
  }

  function goBack() {
    if (stack.length > 1) { stack.pop(); renderDrill(); }
  }

  function position(box) {
    if (at?.anchor) {
      const r = at.anchor.getBoundingClientRect();
      placeAt(box, r.left, r.bottom, { flipY: r.top });
    } else placeAt(box, at?.x ?? 0, at?.y ?? 0);
    if (drill && kind !== 'context') { box.style.left = ''; } // phone dropdowns span the screen edge to edge (framework rule)
  }

  function renderDrill() {
    layers.forEach((l) => l.box.remove());
    layers.length = 0;
    const top = stack[stack.length - 1];
    const box = boxFor(top.nodes, stack.length - 1, top.title);
    document.body.append(box);
    position(box);
    layers.push({ box, owner: null });
    focusFirst(box);
  }

  function onOutside(e) {
    if (layers.some((l) => l.box.contains(e.target))) return;
    if (at?.anchor && at.anchor.contains(e.target)) { e.preventDefault(); e.stopPropagation(); close(); return; }
    close(false);
  }
  function onResize() { close(false); }

  function onKey(e) {
    const layer = layers[layers.length - 1];
    if (!layer) return;
    const list = items(layer.box);
    const i = list.indexOf(document.activeElement);
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    switch (e.key) {
      case 'Escape': stop(); if (drill && stack.length > 1) goBack(); else if (layers.length > 1) { const owner = layer.owner; closeFrom(layers.length - 1); owner?.focus(); } else close(); break;
      case 'ArrowDown': stop(); list[(i + 1) % list.length]?.focus(); break;
      case 'ArrowUp': stop(); list[(i - 1 + list.length) % list.length]?.focus(); break;
      case 'Home': stop(); list[0]?.focus(); break;
      case 'End': stop(); list[list.length - 1]?.focus(); break;
      case 'ArrowRight':
        if (list[i]?.getAttribute('aria-haspopup')) { stop(); list[i].click(); }
        else if (onSibling) { stop(); onSibling(1); }
        break;
      case 'ArrowLeft':
        if (drill && stack.length > 1) { stop(); goBack(); }
        else if (layers.length > 1) { stop(); const owner = layer.owner; closeFrom(layers.length - 1); owner?.focus(); }
        else if (onSibling) { stop(); onSibling(-1); }
        break;
      case 'Tab': stop(); close(); break;
      default:
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          // type-ahead: jump to the next row starting with the typed letter
          const ch = e.key.toLowerCase();
          const next = [...list.slice(i + 1), ...list.slice(0, i + 1)].find((b) => b.querySelector('.fx-menu__label')?.textContent.trim().toLowerCase().startsWith(ch));
          if (next) { stop(); next.focus(); }
        }
    }
  }

  if (drill) renderDrill();
  else {
    const box = boxFor(nodes, 0, title);
    document.body.append(box);
    position(box);
    layers.push({ box, owner: null });
    focusFirst(box);
  }
  document.addEventListener('pointerdown', onOutside, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onResize);
  window.addEventListener('blur', onResize);
  openPopup = api;
  return api;
}

/**
 * The application menu bar. `getMenus()` returns buildAppMenu() output and is read fresh each time a menu opens,
 * so plugins that register late always show. On a phone the bar folds into one menu button (drill-down).
 */
export function mountAppMenu(root, { getMenus, onRun, label = 'Application menu' }) {
  let open = -1;
  const menusEl = el('div', { class: 'fx-menubar__menus', role: 'menubar', aria: { label } });
  const burger = el('button', { class: 'fx-iconbtn ab-menubar__burger', type: 'button', title: label, aria: { label, haspopup: 'menu' } }, icon('menu', 18));
  root.append(burger, menusEl);

  const buttons = () => [...menusEl.querySelectorAll('.fx-menubar__btn')];

  function show(index, menus = getMenus()) {
    const btns = buttons();
    if (!menus.length || !btns.length) return;
    const i = (index + menus.length) % menus.length;
    const btn = btns[i];
    open = i;
    btns.forEach((b, bi) => { b.classList.toggle('is-open', bi === i); b.setAttribute('aria-expanded', String(bi === i)); });
    openMenu({
      nodes: menus[i].items, at: { anchor: btn }, label: menus[i].title, onRun,
      onSibling: (dir) => show(i + dir),
      onClose: () => { if (open === i) { open = -1; btn.classList.remove('is-open'); btn.setAttribute('aria-expanded', 'false'); } },
    });
  }

  burger.addEventListener('click', () => {
    const menus = getMenus();
    openMenu({ nodes: menus.map((m) => ({ type: 'submenu', id: m.id, title: m.title, icon: m.icon, children: m.items })), at: { anchor: burger }, label, onRun });
  });

  function render() {
    const menus = getMenus();
    clear(menusEl);
    menus.forEach((m, i) => {
      const btn = el('button', { class: 'fx-menubar__btn', type: 'button', role: 'menuitem', tabindex: i === 0 ? '0' : '-1', aria: { haspopup: 'menu', expanded: 'false' }, dataset: { menu: m.id }, text: m.title });
      btn.addEventListener('click', () => { if (open === i) closeMenus(); else show(i); });
      btn.addEventListener('pointerenter', (e) => { if (open >= 0 && open !== i && e.pointerType !== 'touch') show(i); });
      btn.addEventListener('keydown', (e) => {
        const btns = buttons();
        if (e.key === 'ArrowRight') { e.preventDefault(); btns[(i + 1) % btns.length].focus(); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length].focus(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); show(i); }
      });
      menusEl.append(el('div', { class: 'fx-menubar__item', role: 'none' }, btn));
    });
  }
  render();
  return { render, open: (idOrIndex = 0) => { const menus = getMenus(); const i = typeof idOrIndex === 'number' ? idOrIndex : Math.max(0, menus.findIndex((m) => m.id === idOrIndex)); show(i, menus); } };
}

/**
 * The navigation menu: a rail (or list) at the side on desktop, a bottom bar on a phone (the framework's narrow
 * rules lay the same markup out as a bar). `getNav()` returns buildNav() output.
 */
export function mountNav(root, { getNav, onRun, getStyle = () => 'rail', label = 'Navigation' }) {
  const nav = el('nav', { class: 'fx-nav fx-nav--rail', aria: { label }, 'data-axf-nav': 'android-builder.nav' });
  root.append(nav);
  function render(activeId = '') {
    const { sections } = getNav();
    const style = getStyle() === 'list' ? 'list' : 'rail';
    nav.className = `fx-nav fx-nav--${style}`;
    clear(nav);
    for (const s of sections) {
      const sec = el('div', { class: 'fx-nav__section' }, s.title ? el('div', { class: 'fx-nav__label', text: s.title }) : null);
      for (const n of s.items) {
        const active = n.active || (!!activeId && n.id === activeId);
        const btn = el('button', {
          class: ['fx-nav__item', active && 'is-active'], type: 'button', disabled: n.disabled || undefined, title: n.shortcutLabel ? `${n.title} (${n.shortcutLabel})` : n.title,
          aria: { current: active ? 'page' : null }, dataset: { id: n.id },
        }, icon(n.icon || 'grid', 18), el('span', { class: 'ab-nav__text', text: n.title }),
          n.badge !== null && n.badge !== undefined && n.badge !== '' ? el('span', { class: 'fx-nav__badge', text: n.badge }) : null);
        btn.addEventListener('click', () => onRun?.(n));
        sec.append(btn);
      }
      nav.append(sec);
    }
    root.toggleAttribute('data-empty', !sections.length);
  }
  render();
  return { render, el: nav };
}

/** Describes what was right-clicked: the nearest pane, context kind and any data the layout put on the element. */
export function contextFor(target) {
  const node = target instanceof Element ? target : null;
  const kindEl = node?.closest('[data-ctx-kind]');
  const paneEl = node?.closest('[data-pane-id], [data-pane]');
  const kinds = [];
  for (let cur = node?.closest('[data-ctx-kind]'); cur; cur = cur.parentElement?.closest('[data-ctx-kind]')) {
    if (!kinds.includes(cur.dataset.ctxKind)) kinds.push(cur.dataset.ctxKind);
  }
  if (paneEl && !kinds.includes('pane')) kinds.push('pane');
  kinds.push('ide');
  return {
    kind: kindEl?.dataset.ctxKind ?? (paneEl ? 'pane' : 'ide'), kinds,
    paneId: paneEl?.dataset.paneId ?? paneEl?.dataset.pane ?? '', target: node,
    data: { ...(kindEl?.dataset ?? {}) },
  };
}

/** True when the browser's own context menu should stay (text fields, selections, links with Ctrl held). */
export function keepsNativeMenu(e) {
  const t = e.target instanceof Element ? e.target : null;
  if (!t || e.shiftKey) return true;
  if (t.closest('input, textarea, [contenteditable="true"], [contenteditable=""], [data-native-context]')) return true;
  return false;
}
