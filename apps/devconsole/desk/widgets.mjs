/* ------------------------------------------------------------------ widgets on the desktop (desktop-widgets@1) */

/**
 * The widgets sit over the wallpaper, beside the icons and under every window, in a layer of their own that takes no
 * press itself (what is under it stays reachable) and ends where the dock begins. The shell says which are on, what
 * each shows and where the person put it; where each sits on this screen is the framework's layout
 * (`layoutWidgets`), asked again whenever the screen turns or changes size. Sizes and places are cells of a grid the
 * stylesheet makes from the look's tokens: nothing here is a length.
 */
const widgetProbe = el('span', 'amberx-widgets__probe', { 'aria-hidden': 'true' });
const widgetLayer = el('div', 'amberx-widgets', { id: 'amberx-widgets', role: 'region', 'aria-label': 'Widgets', 'data-axf-target': 'view:amberx-desktop/part:widgets', hidden: '' }, widgetProbe);
// what a card says is told to a screen reader quietly, when it comes up and when it is paged (never by taking the focus)
const widgetSay = el('p', 'amberx-widgets__say', { role: 'status', 'aria-live': 'polite', 'data-axf-target': 'view:amberx-desktop/part:widgets-said' });
$('amberx-main').parentElement.append(widgetLayer, widgetSay);
let widgetReadTimer = 0;
let widgetSaid = new Map();

/** The grid this screen has above the dock: how many cells across and down, and how big one is (the probe is one cell wide and one gap high). */
function widgetGrid() {
  const p = widgetProbe.getBoundingClientRect();
  const cell = p.width || 1;
  const gap = p.height || 0;
  const W = widgetLayer.clientWidth - gap * 2;
  const H = widgetLayer.clientHeight - gap * 2;
  const cols = Math.max(1, Math.floor((W + gap) / (cell + gap)));
  const rows = Math.max(1, Math.floor((H + gap) / (cell + gap)));
  return { cols, rows, pad: gap, stepX: (W + gap) / cols, stepY: (H + gap) / rows };
}
/** The cells the icons have, so a widget nobody placed keeps clear of them. */
function iconCells(g) {
  const L = widgetLayer.getBoundingClientRect();
  return [...document.querySelectorAll('#amberx-view .amberx-tile')].map((n) => {
    const r = n.getBoundingClientRect();
    const c0 = Math.max(0, Math.floor((r.left - L.left - g.pad) / g.stepX));
    const r0 = Math.max(0, Math.floor((r.top - L.top - g.pad) / g.stepY));
    return { col: c0, row: r0, w: Math.max(1, Math.ceil((r.right - L.left - g.pad) / g.stepX) - c0), h: Math.max(1, Math.ceil((r.bottom - L.top - g.pad) / g.stepY) - r0) };
  });
}
/**
 * The one place the widgets set anything on an element: counts of cells, as custom properties the stylesheet turns
 * into a place and a size from the look's tokens (a widget's column, row, width and height; the layer's columns and
 * rows). Never a length, a colour or a font.
 */
function placeCells(node, cells) {
  for (const [k, n] of Object.entries(cells)) node.style.setProperty(`--amberx-w${k}`, String(Math.round(Number(n) || 0)));
}
const placeWidget = (node, b) => placeCells(node, { col: b.col, row: b.row, w: b.w, h: b.h });

/** A widget's menu (its sizes, where to put it, its own settings, Remove): a right-click, a hold, the menu key, or its More button. */
function openWidgetMenu(e, w, commands, at = null) {
  if (!w.menu?.length) return;
  openCtx(e, `${w.name} widget`, w.address, w.menu, commands, at ? { ...at, back: `${w.address}/button:more`, owner: w.address } : { x: e.clientX, y: e.clientY, back: `${w.address}/button:more`, owner: w.address });
}

/**
 * Drag a widget by finger or mouse: it follows the pointer cell by cell, never leaves the screen, and where it is let
 * go is kept (the cell, and the grid of this screen). A press that did not move is not a drag; a press on one of its
 * buttons is that button's. A widget with pages is swiped: a finger or mouse that sets off sideways over what it
 * shows (not its top line) goes to the next (to the left) or the one before, and the widget stays where it is.
 */
function dragWidget(e, node, w, box, g, commands) {
  if (e.button !== 0 || !e.isPrimary || e.target.closest('button, a, input, select, textarea')) return;
  const x0 = e.clientX; const y0 = e.clientY;
  let moved = false;
  let cell = { col: box.col, row: box.row };
  const pages = w.content?.pages;
  const mayPage = Boolean(pages) && !e.target.closest('.amberx-widget__head');
  let paging = false;
  const move = (m) => {
    if (m.pointerId !== e.pointerId) return;
    if (!moved && !paging && Math.hypot(m.clientX - x0, m.clientY - y0) <= HOLD_SLOP) return;
    if (!moved && !paging && mayPage && Math.abs(m.clientX - x0) > Math.abs(m.clientY - y0) * 1.5) { paging = true; try { node.setPointerCapture(e.pointerId); } catch { /* the pointer is gone */ } }
    if (paging) { m.preventDefault(); return; }
    if (!moved) { moved = true; dragging = true; node.classList.add('is-dragging'); try { node.setPointerCapture(e.pointerId); } catch { /* the pointer is gone */ } }
    m.preventDefault();
    cell = dropCell(box.col + Math.round((m.clientX - x0) / g.stepX), box.row + Math.round((m.clientY - y0) / g.stepY), box.w, box.h, g);
    placeWidget(node, { ...box, ...cell });
  };
  const up = (u) => {
    if (u.pointerId !== e.pointerId) return;
    window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', up, true);
    if (paging) {
      swallowUntil = Date.now() + 400;
      const dx = u.clientX - x0;
      const to = u.type !== 'pointerup' || Math.abs(dx) < HOLD_SLOP * 3 ? null : dx < 0 ? pages.next : pages.previous;
      if (to && commands.get(to.command)) void run(to.command, to.args ?? {});
      return;
    }
    if (!moved) return;
    node.classList.remove('is-dragging');
    dragging = false;
    // the tap the finger lifts into is not a press on what is under it
    swallowUntil = Date.now() + 400;
    const dropped = u.type === 'pointerup' && (cell.col !== box.col || cell.row !== box.row);
    if (!dropped) { placeWidget(node, box); if (paintLater) { paintLater = false; paint(); } return; }
    paintLater = false;
    void run(shown?.deskWidgets?.move ?? 'amberx.widget.move', { widget: w.id, col: cell.col, row: cell.row, cols: g.cols, rows: g.rows });
  };
  // (heard on the window: a small widget is left by a quick hand before it has taken hold of the pointer)
  window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', up, true);
}

/** One widget, drawn from what it shows: its name, then a state, a number, words, rows and buttons, whichever it has. */
function drawWidget(w, box, g, dw, commands, viewing) {
  // axf-asset: desktop-widget:amberx.widget
  const part = (id) => ({ 'data-axf-part': id });
  const press = (x, className, address, label, partId) => {
    const b = commandButton(viewing ? null : commands.get(x.command), x.args ?? {}, className, { address, title: label }, words(label));
    b.setAttribute('data-axf-part', partId);
    return b;
  };
  const more = el('button', 'fx-iconbtn amberx-widget__more', { type: 'button', 'aria-haspopup': 'menu', 'aria-label': `${w.name} widget: size, place, settings, remove`, title: 'Size, place, settings, remove', 'data-axf-target': `${w.address}/button:more`, ...part('more') }, el('span', 'fx-text', { 'aria-hidden': 'true' }, '⋯'));
  more.addEventListener('click', (e) => { const r = more.getBoundingClientRect(); openWidgetMenu(e, w, commands, { x: r.left, y: r.bottom }); });
  const c = w.problem ? null : w.content;
  // a card (desktop-widget@1): which of its pages this is, in its top line, and an X in its corner that puts it away
  const count = c?.pages ? [el('span', 'fx-text fx-muted amberx-widget__count', part('count'), `${c.pages.at} of ${c.pages.of}`)] : [];
  const shut = c?.close && !viewing && commands.get(c.close.command) ? [commandButton(commands.get(c.close.command), c.close.args ?? {}, 'fx-iconbtn amberx-widget__close', { address: `${w.address}/button:close`, title: c.close.label, label: c.close.label }, ...parts(icon('x')))] : [];
  for (const b of shut) {
    b.setAttribute('data-axf-part', 'close');
    // closed by the keyboard, the keyboard is not left nowhere: it goes to the desktop's own menu button
    b.addEventListener('click', (e) => { if (e.detail === 0) focusNext = DESK_MENU_BUTTON; }, true);
  }
  const head = el('header', 'amberx-widget__head', part('head'),
    el('span', 'amberx-widget__icon', { 'aria-hidden': 'true', ...part('icon') }, ...parts(icon(c?.icon ?? w.icon))),
    el('h2', 'fx-heading amberx-widget__name', part('name'), w.name),
    ...count,
    ...(w.menu?.length && !viewing ? [more] : []), ...shut);
  const body = el('div', 'amberx-widget__body', {});
  if (w.problem) {
    // it could not be read: it says so on itself, with the way to ask again; the others are drawn as ever
    body.append(el('p', 'fx-text amberx-widget__problem', { role: 'status', ...part('problem') }, el('span', 'fx-chip', { 'data-tone': 'warning' }, 'Not read'), ' ', w.problem));
    if (w.again && !viewing) body.append(press(w.again, 'fx-btn', `${w.address}/button:again`, 'Try again', 'again'));
  } else if (!c || !(c.state || c.number || c.text || c.rows?.length || c.buttons?.length)) {
    body.append(el('p', 'fx-text fx-muted', { role: 'status', ...part('empty') }, dw.words?.empty ?? 'Nothing to show right now.'));
  } else {
    if (c.state) body.append(el('p', 'amberx-widget__state', part('state'), el('span', 'fx-chip', { 'data-tone': c.state.tone === 'neutral' ? 'muted' : c.state.tone }, c.state.label)));
    if (c.number) body.append(el('p', 'amberx-widget__number', {}, el('span', 'amberx-widget__value', part('number'), String(c.number.value)), ...(c.number.label ? [el('span', 'fx-text fx-muted', part('number-label'), c.number.label)] : [])));
    if (c.text) body.append(el('p', 'fx-text amberx-widget__text', part('text'), c.text));
    if (c.rows?.length) {
      // as many rows as its box has room for (`fitWidget` measures); the rest is a count, never a cut-off line
      const most = c.rows.length;
      const list = el('ul', 'amberx-widget__rows', { 'aria-label': `${w.name}: ${c.rows.length} ${c.rows.length === 1 ? 'row' : 'rows'}`, ...part('rows') });
      for (const r of c.rows.slice(0, most)) {
        const address = `${w.address}/row:${r.id}`;
        const label = el('span', 'fx-text amberx-widget__rowlabel', part('row-label'), r.label);
        const value = r.value ? [el('span', 'fx-text fx-muted amberx-widget__rowvalue', part('row-value'), r.value)] : [];
        const glyph = r.icon ? [el('span', 'amberx-widget__rowicon', { 'aria-hidden': 'true' }, ...parts(icon(r.icon)))] : [];
        // a row with a named press has it as a button at its end; one without a name is pressed itself
        const li = el('li', 'amberx-widget__row', { 'data-axf-target': address, ...part('row') });
        if (r.command && !r.press && !viewing && commands.get(r.command)) {
          const b = rowButton(commands.get(r.command), r.args ?? {}, 'amberx-widget__rowpress', { address: `${address}/button:open`, title: r.label }, ...glyph, label, ...value);
          b.setAttribute('data-axf-part', 'row-press');
          li.append(b);
        } else {
          li.append(...glyph, label, ...value);
          if (r.command && r.press) li.append(press(r, 'fx-btn fx-btn--ghost amberx-widget__rowbtn', `${address}/button:open`, r.press, 'row-press'));
        }
        list.append(li);
      }
      body.append(list);
      // (how many rows there are and how many are drawn: `fitWidget` drops the ones this box has no room for)
      list.setAttribute('data-amberx-rows', String(c.rows.length));
      if (c.rows.length > most) body.append(el('p', 'fx-text fx-muted amberx-widget__rest', part('rest'), `${c.rows.length - most} more`));
    }
  }
  // its buttons keep their own line at the bottom, whatever its words and rows need
  // its pages: the one before and the next, two presses at the start of its bottom line (and a swipe, `dragWidget`)
  const turn = (to, id, label, glyph) => {
    const b = commandButton(viewing || !to ? null : commands.get(to.command), to?.args ?? {}, 'fx-iconbtn amberx-widget__turn', { address: `${w.address}/button:${id}`, title: label, label }, el('span', 'fx-text', { 'aria-hidden': 'true' }, glyph));
    b.setAttribute('data-axf-part', id);
    return b;
  };
  const pager = c?.pages ? [turn(c.pages.previous, 'previous', 'The one before', '‹'), turn(c.pages.next, 'next', 'The next one', '›')] : [];
  const foot = pager.length || c?.buttons?.length ? [el('div', 'fx-row amberx-widget__buttons', part('buttons'), ...pager, ...(c.buttons ?? []).map((b) => press(b, 'fx-btn', `${w.address}/button:${b.id}`, b.label, 'button')))] : [];
  const node = el('section', 'amberx-widget', { 'data-axf-widget': w.id, 'data-axf-asset': dw.asset, 'data-axf-target': w.address, 'data-amberx-wsize': box.size, 'data-axf-part': 'frame', 'aria-label': `${w.name} widget${w.owner === 'desktop' ? '' : `, from ${w.ownerLabel}`}`, tabindex: '0', ...(w.problem ? { 'data-amberx-wstate': 'problem' } : {}), ...(c?.snug ? { 'data-amberx-wsnug': '' } : {}) }, head, body, ...foot);
  placeWidget(node, box);
  if (viewing) return node;
  node.addEventListener('pointerdown', (e) => dragWidget(e, node, w, box, g, commands));
  node.addEventListener('contextmenu', (e) => openWidgetMenu(e, w, commands));
  // the keyboard: the menu key (or Shift+F10) on the widget opens its menu under its name; on a card the arrows turn
  // its pages and Escape is its X
  node.addEventListener('keydown', (e) => {
    const key = e.key === 'ArrowRight' ? c?.pages?.next : e.key === 'ArrowLeft' ? c?.pages?.previous : e.key === 'Escape' && !ctxMenu ? c?.close : null;
    if (key && commands.get(key.command) && !e.defaultPrevented && !e.target.closest('input, select, textarea')) {
      e.preventDefault(); e.stopPropagation();
      focusNext = e.key === 'Escape' ? DESK_MENU_BUTTON : w.address;
      void run(key.command, key.args ?? {});
      return;
    }
    if (e.target !== node || !(e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey) || e.key === 'Enter')) return;
    const r = head.getBoundingClientRect();
    openWidgetMenu(e, w, commands, { x: r.left, y: r.bottom });
  });
  return node;
}

/**
 * What a widget's box has no room for is left out whole, never cut through: rows go from the end, and the count of
 * the ones not drawn says so; then its words are held to one line. Measured, so it holds in every skin and scale.
 */
function fitWidget(node) {
  const body = node.querySelector('.amberx-widget__body');
  const list = body?.querySelector('.amberx-widget__rows');
  const tight = () => body.scrollHeight > body.clientHeight + 1;
  if (!body || !tight()) return;
  if (list) {
    const all = Number(list.getAttribute('data-amberx-rows')) || list.children.length;
    let rest = body.querySelector('.amberx-widget__rest');
    while (tight() && list.children.length > 1) {
      list.lastElementChild.remove();
      if (!rest) { rest = el('p', 'fx-text fx-muted amberx-widget__rest', { 'data-axf-part': 'rest' }, ''); body.append(rest); }
      rest.textContent = `${all - list.children.length} more`;
    }
  }
  if (tight()) node.setAttribute('data-amberx-wtight', '');
}

/** Draw the widgets that are on, each where the layout puts it on this screen; none while a place of the desktop is drawn in the icons' stead. */
function paintWidgets(view, commands) {
  clearTimeout(widgetReadTimer);
  const dw = view?.ok ? view.deskWidgets : null;
  const off = !dw?.widgets?.length || Boolean(view.settingsPlace?.screen || view.skins?.screen);
  widgetLayer.hidden = off;
  // a card that came up or turned its page is said once, quietly; one that went is forgotten, so it is said when it comes back
  const cards = new Map((off ? [] : dw.widgets).filter((w) => w.content?.close && w.content.text && !w.problem).map((w) => [w.id, `${w.name}: ${w.content.text}`]));
  const news = [...cards].filter(([id, text]) => widgetSaid.get(id) !== text).map(([, text]) => text);
  widgetSaid = cards;
  if (news.length) widgetSay.textContent = news.join(' ');
  else if (!cards.size) widgetSay.textContent = '';
  if (off) { widgetLayer.replaceChildren(widgetProbe); return; }
  const g = widgetGrid();
  const form = widgetForm(g.cols);
  placeCells(widgetLayer, { cols: g.cols, rows: g.rows });
  const boxes = layoutWidgets(dw.widgets.map((w) => ({ id: w.id, sizes: w.sizes, size: w.size, place: w.places?.[form], rank: w.rank, snug: Boolean(w.content?.snug) })), g, iconCells(g));
  const viewing = view.desk?.for === 'viewing';
  widgetLayer.replaceChildren(widgetProbe, ...dw.widgets.map((w, i) => drawWidget(w, boxes[i], g, dw, commands, viewing)));
  for (const node of widgetLayer.querySelectorAll('[data-axf-widget]')) fitWidget(node);
  // one that is read by the clock is asked again when it is due (never while something is being pressed, dragged or typed)
  const due = dw.widgets.map((w) => w.dueMs).filter((n) => typeof n === 'number');
  if (!due.length) return;
  const again = () => {
    const at = document.activeElement;
    if (busy || dragging || ctxMenu || rowMenu || armed || (at && ['INPUT', 'TEXTAREA', 'SELECT'].includes(at.tagName)) || document.visibilityState === 'hidden') { widgetReadTimer = setTimeout(again, 5000); return; }
    void draw(true);
  };
  widgetReadTimer = setTimeout(again, Math.max(5000, Math.min(...due) + 250));
}
