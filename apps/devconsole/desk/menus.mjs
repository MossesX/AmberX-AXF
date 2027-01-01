/* ------------------------------------------------------------------ a right-click menu: only what works on what was clicked */

/**
 * How the page's menus and the dialogs it draws itself move and sit in depth: the polish library's part for a page
 * that draws them again with every update (lib-polish, `createRedrawn`, from the window library's bundle). A menu
 * unfolds from its button the first time it is drawn and folds back when a draw has it no more; drawn again in
 * between (a live value, a submenu opening) it stays as it is. `paint` says when a draw is over (`deskPolish.done()`).
 * The framework's drop-down gets the same moves through its dress.
 */
const deskPolish = createRedrawn(document);
setDropdownDress(dropdownDress);

/** A right-click menu opens where the press was: the one place the page sets besides a window's and a pane's. */
function placeMenu(node, x, y) {
  for (const [side, value] of [['left', x], ['top', y]]) node.style.setProperty(side, `${Math.max(0, Math.round(Number(value) || 0))}px`);
}

/**
 * What the desktop says of each installed app and plugin, as of the last draw: whether it is a plugin with a screen of
 * its own (it may have an icon) and whether its icon is on. The right-click menus of a nav entry and of an icon read it.
 */
let onDesktop = { apps: new Map(), tiles: new Set() };
/** Show on desktop for a plugin of an app that has a screen of its own: the item a right-click menu offers (none for one with no screen). */
function desktopItem(plugin, label) {
  const a = onDesktop.apps.get(plugin);
  if (!a || a.kind !== 'plugin' || !a.screen) return [];
  const on = onDesktop.tiles.has(plugin);
  return [{ id: 'desktop', label: on ? `Take ${label} off the desktop` : `Show ${label} on the desktop`, command: 'amberx.settings.icon', args: { owner: plugin, on: !on } }];
}

/** The menu that is open: where, what it is about, and its items (`{ id, label, command, args }`, or `{ id, label, items }` for a submenu). Gone at the next command. */
let ctxMenu = null;
function openCtx(e, label, base, items, commands, at = null) {
  // only what the shell can do here is offered; a submenu with nothing left is left out, and so is a line with nothing on one side of it
  const able = (list) => list.map((it) => (it.items ? { ...it, items: able(it.items) } : it)).filter((it) => (it.separator ? true : it.items ? it.items.length : commands.get(it.command)))
    .filter((it, i, all) => !it.separator || (i > 0 && i < all.length - 1 && !all[i - 1].separator));
  const offered = able(items);
  if (!offered.some((it) => !it.separator)) return;
  e.preventDefault();
  e.stopPropagation();
  // `at`: it hangs from a button (a drop-down of a page's navigation, a row's More) instead of where the press was;
  // `back` is where the keyboard goes when it closes
  // `above`: it opens upward from where it was asked (the dock, at the bottom of the screen)
  // (`from`: where it unfolds from, kept as it was when it opened: a menu that is pulled back inside the screen or drawn again still came from there)
  ctxMenu = { x: at ? at.x : e.clientX, y: at ? at.y : e.clientY, label, base, items: offered, sub: '', back: at?.back ?? base, owner: at?.owner ?? '', above: Boolean(at?.above) };
  ctxMenu.from = { x: ctxMenu.x, y: ctxMenu.above ? ctxMenu.y + (window.innerHeight || 0) : ctxMenu.y, width: 0, height: 0 };
  focusNext = `${base}/menu:${offered.find((it) => !it.separator && !it.disabled)?.id ?? offered[0].id}`;
  paint();
}
function drawCtx() {
  const m = ctxMenu;
  const ticks = m.items.some((it) => it.on !== undefined);
  const item = (it, inSub) => {
    if (it.separator) return el('li', 'fx-menu__sep', { role: 'separator' });
    const address = `${m.base}/menu:${it.id}`;
    const li = el('li', 'fx-menu__li', { role: 'none' });
    if (it.items) {
      const isOpen = m.sub === it.id;
      const b = el('button', `fx-menu__item${isOpen ? ' is-active' : ''}`, { type: 'button', role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': String(isOpen), 'data-axf-target': address },
        // (in a menu where anything can be ticked, a submenu keeps the tick's column too, so the names line up)
        ...(ticks ? [el('span', 'fx-menu__check', { 'aria-hidden': 'true' }, '')] : []),
        el('span', 'fx-menu__label', {}, it.label), el('span', 'fx-menu__chevron', { 'aria-hidden': 'true' }, '›'));
      const toggle = () => { ctxMenu = { ...m, sub: isOpen ? '' : it.id }; focusNext = isOpen ? address : `${m.base}/menu:${it.items.find((x) => !x.separator)?.id}`; paint(); };
      b.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
      b.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight' && !isOpen) { e.preventDefault(); e.stopPropagation(); toggle(); } });
      li.append(b);
      // axf-asset: popup:amberx.context-menu
      if (isOpen) li.append(el('div', 'fx-popover fx-menu__sub', {}, el('ul', 'fx-menu', { role: 'menu', 'aria-label': it.label }, ...it.items.map((x) => item(x, it.id)))));
      return li;
    }
    // one that is on (where the person is, a filter in force) is marked with a tick, never a colour alone; one that
    // destroys asks first: the first press says what it does and arms it, the second sends it
    const waiting = Boolean(it.confirm) && armed === address;
    const b = el('button', `fx-menu__item${it.on ? ' is-checked' : ''}`, { type: 'button', role: it.on === undefined ? 'menuitem' : it.toggle ? 'menuitemcheckbox' : 'menuitemradio', 'aria-checked': it.on === undefined ? undefined : String(Boolean(it.on)), 'data-axf-target': address, 'data-axf-command': it.command, title: it.disabled || it.hint || undefined, 'aria-pressed': it.confirm ? String(waiting) : undefined },
      // (a menu where anything can be ticked keeps the tick's column on every item, so the names line up)
      ...(it.on === undefined && !ticks ? [] : [el('span', 'fx-menu__check', { 'aria-hidden': 'true' }, it.on ? '✓' : '')]),
      el('span', 'fx-menu__label', {}, waiting ? `${it.label}: press again` : it.label),
      // axf-asset: badge:amberx.page-count
      ...(it.badge ? [el('span', 'fx-badge', { 'data-axf-count': '' }, String(it.badge))] : []));
    b.disabled = Boolean(it.disabled);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (it.confirm) { const keep = ctxMenu; pressItem({ ...it, address, args: it.args ?? {} }); if (armed === address) { ctxMenu = keep; paint(); } else ctxMenu = null; return; }
      ctxMenu = null; void run(it.command, it.args ?? {}, false, Boolean(it.say));
    });
    if (inSub) b.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); ctxMenu = { ...m, sub: '' }; focusNext = `${m.base}/menu:${inSub}`; paint(); } });
    li.append(b);
    return li;
  };
  // axf-asset: popup:amberx.context-menu
  const menu = el('div', 'fx-popover fx-ctx', { 'data-axf-ctxmenu': '', 'data-axf-target': `${m.base}/menu`, ...(m.flip ? { 'data-amberx-flip': '' } : {}) }, el('ul', 'fx-menu', { role: 'menu', 'aria-label': m.label }, ...m.items.map((it) => item(it, ''))));
  // where the press was, pulled back inside the screen once its size is known
  placeMenu(menu, m.x, m.y);
  // it unfolds from where it was asked: the button it hangs from, the press (one that opens upward: from under it)
  deskPolish.menu(menu, m.from ?? { x: m.x, y: m.above ? m.y + (window.innerHeight || 0) : m.y, width: 0, height: 0 }, `menu:${m.base}`);
  // (one that opens upward is not shown where the press was first: it would jump once it knows its height)
  if (m.above && !m.placed) menu.setAttribute('data-amberx-placing', '');
  // (the place it was pulled back to is kept, so a submenu opening draws it again there, not where the press was)
  requestAnimationFrame(() => {
    // (sizes as laid out: the menu pops in with a short scale, and a scaled size would leave it a little outside)
    const W = document.documentElement.clientWidth || window.innerWidth;
    const H = document.documentElement.clientHeight || window.innerHeight;
    const x = Math.max(0, Math.min(m.x, W - menu.offsetWidth));
    // (one that opens upward does so once: where it was pulled to is kept, so a submenu opening does not lift it again)
    let y = Math.max(0, Math.min(m.above && !m.placed ? m.y - menu.offsetHeight : m.y, H - menu.offsetHeight));
    // an open submenu stays inside the screen too: it opens on the left when the right has no room, and lifts the menu
    const sub = menu.querySelector('.fx-menu__sub');
    if (sub && getComputedStyle(sub).position === 'absolute') {
      const r = menu.getBoundingClientRect();
      const s = sub.getBoundingClientRect();
      const scale = r.width && menu.offsetWidth ? r.width / menu.offsetWidth : 1;
      const right = x + (s.right - r.left) / scale;
      const bottom = y + (s.bottom - r.top) / scale;
      if (right > W && x - sub.offsetWidth >= 0) { menu.setAttribute('data-amberx-flip', ''); if (ctxMenu === m) m.flip = true; }
      if (bottom > H) y = Math.max(0, y - (bottom - H));
    }
    placeMenu(menu, x, y);
    menu.removeAttribute('data-amberx-placing');
    if (ctxMenu === m) { m.x = x; m.y = y; m.placed = true; }
  });
  menu.addEventListener('click', (e) => e.stopPropagation());
  menu.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });
  menu.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault(); e.stopPropagation();
    // (every item that can be pressed: a plain one, and one that is ticked or not)
    const all = [...menu.querySelectorAll('[role^="menuitem"]:not(:disabled)')];
    const at = all.indexOf(document.activeElement);
    all[(at + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
  });
  return menu;
}

