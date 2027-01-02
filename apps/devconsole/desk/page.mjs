/* ------------------------------------------------------------------ a plugin's or an app's own page: page@1 */

/** What is typed into a field of a page and not sent yet, by the field's address: a draw meanwhile does not wipe it. Gone with the page. */
const typedPage = new Map();
/**
 * The key what is typed is kept by: the field's address, and for a second window of an app (New window) its window
 * too, so two windows of one app each keep what is typed in them. The first window keeps the bare address.
 */
const typedKey = (P, address) => (P?.w?.key && P.w.key !== P.w.app ? `${P.w.key}|${address}` : address);
let pageSearchTimer = 0;
/** The dialogs the last draw put over the windows, and the rows that already flashed. */
let pageOverlays = [];
const pageFlashed = new Set();
let pageRefreshTimer = 0;

/** A word in a pill: a status, a kind, a count. Its tone and what is going on are the stylesheet's to draw; the word always stays. */
function pageChip(c) {
  // axf-asset: badge:amberx.page-status
  return el('span', 'fx-chip', { 'data-tone': c.tone || undefined, 'data-fx-anim': c.anim || undefined }, c.label);
}

/** The items of a row's menu or a drop-down, as the context menu takes them: a press, a group of presses, a line. */
function pageMenuItems(items) {
  return (items ?? []).map((it) => (it.separator ? { separator: true }
    : it.items ? { id: it.id, label: it.label, items: pageMenuItems(it.items) }
      : { id: it.id, label: it.label, command: it.command, args: it.args ?? {}, on: it.on, hint: it.hint, confirm: it.confirm, say: it.say, disabled: it.disabled }));
}

/**
 * A press of a page: one of the shell's commands with its arguments. One that cannot be pressed now says why when it
 * is pressed (it is never just grey); one that destroys asks first; one of a form takes what is typed with it.
 */
function pageButton(a, P, className, o = {}) {
  const command = P.commands.get(a.command);
  const address = o.address ?? a.address ?? `${P.base}/button:${o.scope ? `${o.scope}-` : ''}${a.id}`;
  const waiting = Boolean(a.confirm) && armed === address;
  const kids = o.children ?? parts(a.icon ? icon(a.icon) : null, words(waiting ? `${a.label}: press again` : a.label));
  const b = el('button', `${className}${a.on || waiting ? ' is-active' : ''}`, {
    type: 'button', 'data-axf-target': address, 'data-axf-command': command?.id, title: a.disabled || a.hint || a.label, 'aria-label': o.label,
    'aria-pressed': a.on === undefined ? (a.confirm ? String(waiting) : undefined) : String(Boolean(a.on)), 'aria-disabled': a.disabled ? 'true' : undefined,
  }, ...kids);
  if (!command) { b.disabled = true; return b; }
  b.addEventListener('click', (e) => { e.stopPropagation(); pagePress(a, address, o.form, b); });
  return b;
}

/**
 * What a press of a page does, wherever it is drawn (a page's own button, a button of a dialog's buttons row): one
 * that cannot be pressed now says why, one that destroys asks first, one of a form takes what is typed with it.
 */
function pagePress(a, address, form, node) {
  if (a.disabled) { toast(a.disabled, 'warning'); return; }
  let args = a.args ?? {};
  let after = null;
  if (a.fields?.length && form) {
    const got = form.read(a.fields);
    if (got.missing) { toast(`${got.missing.label} is needed first.`, 'warning'); got.missing.node.focus(); return; }
    args = { ...args, ...got.args };
    after = got.clear;
  }
  if (a.confirm) { pressItem({ ...a, address, args, after }); return; }
  if (node && (!busy || busyQuiet)) node.setAttribute('data-axf-waiting', '');
  void run(a.command, args, false, Boolean(a.say), after);
}
const pageButtonClass = (a, base = 'fx-btn') => (a.tone === 'primary' ? `${base} fx-btn--primary` : a.tone === 'danger' ? `${base} fx-btn--danger` : a.tone === 'quiet' ? `${base} fx-btn--quiet` : base);

/** The page's own navigation: a bar of entries; one with more under it drops them down (never a row of tabs). */
function pageNav(b, P) {
  const bar = el('div', 'fx-pagenav__bar', { role: 'menubar', 'aria-label': b.label });
  const navAt = `${P.base}/toolbar:${b.id}`;
  for (const it of b.items) {
    const address = `${navAt}/button:${it.id}`;
    // axf-asset: badge:amberx.page-count
    const count = it.badge ? el('span', 'fx-badge', { 'data-axf-count': '', 'aria-label': `${it.badge}` }, String(it.badge)) : null;
    const kids = parts(it.icon ? icon(it.icon) : null, words(it.label), count, it.items ? el('span', 'fx-pagenav__chev', { 'aria-hidden': 'true' }, '▾') : null);
    const cls = `fx-btn fx-btn--quiet fx-pagenav__btn${it.on ? ' is-current' : ''}`;
    if (!it.items) {
      const node = pageButton(it.action, P, cls, { address, children: kids });
      node.setAttribute('role', 'menuitem');
      if (it.on) node.setAttribute('aria-current', 'page');
      bar.append(node);
      continue;
    }
    const isOpen = ctxMenu?.owner === address;
    const btn = el('button', `${cls}${isOpen ? ' is-open' : ''}`, { type: 'button', role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': String(isOpen), 'aria-current': it.on ? 'page' : undefined, 'data-axf-target': address, 'data-axf-menu-for': address, title: it.hint ?? it.label }, ...kids);
    const open = (e) => {
      if (ctxMenu?.owner === address) { ctxMenu = null; paint(); return; }
      const r = btn.getBoundingClientRect();
      const items = it.items.map((sub) => (sub.separator ? { separator: true } : { ...pageMenuItems([{ ...sub.action, id: sub.id, label: sub.label }])[0], on: sub.on, badge: sub.badge, hint: sub.hint ?? sub.action.hint }));
      openCtx(e, it.label, address, items, P.commands, { x: r.left, y: r.bottom, back: address, owner: address });
    };
    btn.addEventListener('click', (e) => { e.stopPropagation(); open(e); });
    btn.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' && ctxMenu?.owner !== address) { e.preventDefault(); open(e); } });
    bar.append(btn);
  }
  // left and right move along the bar, as in any menu bar
  bar.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const all = [...bar.querySelectorAll('.fx-pagenav__btn:not(:disabled)')];
    const at = all.indexOf(document.activeElement);
    if (at < 0) return;
    e.preventDefault();
    all[(at + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length].focus();
  });
  return el('nav', 'fx-pagenav', { 'aria-label': b.label, 'data-axf-nav': `${P.screen.screen}-${b.id}`, 'data-axf-target': navAt }, bar);
}

function pageToolbar(b, P) {
  const groups = [];
  for (const g of b.groups) {
    const nodes = [];
    for (const it of g.items) {
      if (it.kind === 'text') { nodes.push(el('span', 'fx-text fx-text--sm fx-muted', { role: 'status' }, it.text)); continue; }
      if (it.kind === 'search') {
        const address = `${P.base}/setting:${b.id}-${it.id}`;
        const tk = typedKey(P, address);
        const command = P.commands.get(it.action.command);
        // a search box stays one line (the shared field's one-line kind): wrapping does nothing for it
        const input = deskField({ kind: 'search', className: 'fx-input', size: 'sm', placeholder: it.placeholder ?? it.label, label: it.label, address, command: command?.id, enterHint: 'search', value: typedPage.get(tk) ?? it.value, disabled: !command, onEnter: () => send() });
        const send = () => {
          clearTimeout(pageSearchTimer);
          const text = input.value;
          whenFree(() => { void run(it.action.command, { ...(it.action.args ?? {}), [it.arg ?? 'q']: text }, true).finally(() => { if (typedPage.get(tk) === text) typedPage.delete(tk); }); });
        };
        input.addEventListener('click', (e) => e.stopPropagation());
        input.addEventListener('input', (e) => { e.stopPropagation(); typedPage.set(tk, input.value); clearTimeout(pageSearchTimer); pageSearchTimer = setTimeout(send, 220); });
        nodes.push(el('div', 'fx-grow fx-pagetool__search', {}, input));
        continue;
      }
      if (it.kind === 'select') {
        const address = `${P.base}/setting:${b.id}-${it.id}`;
        const command = P.commands.get(it.action.command);
        nodes.push(deskPick({
          label: it.label, size: 'sm', address, command: command?.id, options: it.options, value: it.value, disabled: !command,
          onPick: (v) => { void run(it.action.command, { ...(it.action.args ?? {}), [it.arg ?? 'value']: v }); },
        }));
        continue;
      }
      nodes.push(pageButton(it, P, pageButtonClass(it.tone ? it : { tone: 'quiet' }), { scope: b.id }));
    }
    // a group can say what it is in a word in front of its presses (Status, Type, App)
    if (nodes.length) groups.push(el('div', 'fx-toolbar__group', { role: 'group', 'aria-label': g.label }, ...(g.caption ? [el('span', 'fx-pagetool__caption', { 'aria-hidden': 'true' }, g.caption)] : []), ...nodes));
  }
  return el('div', 'fx-toolbar', { role: 'toolbar', 'aria-label': `${P.screen.title}: ${b.label}`, 'data-axf-toolbar': `${P.screen.screen}-${b.id}`, 'data-axf-target': `${P.base}/toolbar:${b.id}` }, ...groups);
}

/** A row of badges: each says its name and what it is doing in words; a busy one scrolls the whole of it across. */
function pageBadges(b, P) {
  const at = `${P.base}/panel:${b.id}`;
  const row = el('div', 'fx-statusbadges', { role: 'group', 'aria-label': b.label, 'data-axf-target': at });
  for (const it of b.items) {
    const kids = [el('span', 'fx-statusbadge__name', {}, it.label),
      // a busy one runs its words twice in a row (the second only for the eye), so the badge never scrolls empty
      el('span', 'fx-statusbadge__text', {}, it.ticker
        ? el('span', 'fx-ticker', {}, el('span', 'fx-ticker__run', {}, it.ticker), el('span', 'fx-ticker__run', { 'aria-hidden': 'true' }, it.ticker))
        : el('span', 'fx-ticker is-still', {}, it.text))];
    const say = `${it.label}: ${it.ticker ?? it.text}`;
    // axf-asset: badge:amberx.page-badge
    const node = it.action
      ? pageButton(it.action, P, 'fx-statusbadge', { address: `${at}/button:${it.id}`, children: kids, label: `${say}. ${it.action.label}` })
      : el('span', 'fx-statusbadge', { role: 'status', 'aria-label': say }, ...kids);
    node.setAttribute('data-tone', it.tone ?? '');
    if (it.anim) node.setAttribute('data-fx-anim', it.anim);
    node.setAttribute('data-axf-badge', it.id);
    node.title = say;
    row.append(node);
  }
  return row;
}

/** A cell of a grid. Its words are shown whole and wrapped (a long name, link or id breaks); a compact cell, the row's name, may stop after three lines and opens whole on a tap. */
function pageCell(c, compact = false) {
  const nodes = [];
  if (c.text) nodes.push(deskName(c.text, { compact, className: `fx-pagegrid__text${c.mono ? ' fx-text--mono' : ''}` }));
  for (const chip of [c.chip, ...(c.chips ?? [])]) if (chip) nodes.push(pageChip(chip));
  if (c.meter && c.meter.max > 0) {
    // one cell per part (a step), lit when it is done: no size is set here
    const cells = Math.min(24, Math.round(c.meter.max));
    const lit = Math.round((Math.min(c.meter.value, c.meter.max) / c.meter.max) * cells);
    nodes.push(el('span', 'fx-meter fx-meter--segments fx-pagegrid__meter', { role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': String(c.meter.max), 'aria-valuenow': String(c.meter.value), 'aria-label': `${c.meter.value} of ${c.meter.max}` },
      ...Array.from({ length: cells }, (_, i) => el('span', `fx-meter__cell${i < lit ? ' is-lit' : ''}`, {}))));
  }
  if (c.sub) nodes.push(deskName(c.sub, { className: 'fx-pagegrid__sub' }));
  return nodes;
}

/** The states of a row that mean it is at work now (what glows as running). */
const PAGE_RUNNING = new Set(['running', 'building', 'splitting', 'ci', 'fixing', 'merging']);

/** Whether a grid's rows had a More button the last time it was drawn, by the grid's address. */
const pageGridMenus = new Map();

/**
 * A grid that is loading: the real table, its real header and rows made of the real row's own cells with a line of
 * grey in each, so every row is exactly as tall as a real one and nothing under the grid moves when the rows arrive.
 * The whole of it is one shape of the polish library's shimmer: it shows only past the blink, and one light sweeps it.
 */
function pageGridLoading(b, gridAt) {
  // (a row with a More button is as tall as that button: as this grid's rows were the last time, else with one, as most have)
  const hasMenu = pageGridMenus.get(gridAt) ?? true;
  const more = () => el('td', 'fx-pagegrid__more', {}, el('button', 'fx-iconbtn', { type: 'button', tabindex: '-1', 'aria-hidden': 'true', 'data-axf-polish-ghost': '' }, '⋯'));
  const head = el('tr', '', {}, ...b.columns.map((c) => el('th', '', { scope: 'col', 'data-size': c.size, 'data-align': c.align }, c.label)), ...(hasMenu ? [el('th', 'fx-pagegrid__more', { scope: 'col' })] : []));
  const row = (_, n) => el('tr', '', {}, ...b.columns.map((c, i) => el('td', '', { 'data-size': c.size, 'data-align': c.align, 'data-label': c.label },
    // (the first cell holds the row's own button, as a real row's does: it is what makes a row as tall as it is)
    i === 0 ? el('button', 'fx-pagegrid__open', { type: 'button', 'data-fx-row': '', tabindex: '-1', 'aria-hidden': 'true' }, polishLineBone(document, n % 2 ? 'short' : 'long')) : polishLineBone(document, 'short'))), ...(hasMenu ? [more()] : []));
  const table = el('table', 'fx-table fx-pagegrid', { 'aria-label': b.label, 'data-axf-grid': b.id }, el('thead', '', {}, head), el('tbody', '', {}, ...Array.from({ length: 6 }, row)));
  return polishWear(el('div', 'fx-tablewrap', { 'aria-busy': 'true', 'data-axf-target': `${gridAt}/part:loading` },
    polishLoadingGroup(document, [polishLoadingIn(el('div', '', {}, table))], { label: b.empty.title || b.label })), 'grid', { layer: pageNest <= 1 });
}

/**
 * Rows in columns. A row opens in place (its own blocks under it), and has a menu with only what works on that row:
 * on its More button, a right-click, the menu key and a hold-down. One that was just asked for flashes once.
 */
function pageGrid(b, P) {
  const gridAt = `${P.base}/grid:${b.id}`;
  // the app says it is loading (its empty state is `loading`): shimmers in the rows' place, under the real header
  if (!b.rows.length && b.empty?.state === 'loading') return pageGridLoading(b, gridAt);
  // nothing in it: what the app says goes there and how to add it; an app that says nothing gets the usual words, never a blank grid
  if (!b.rows.length) return b.empty ? polishState(pageState(b.empty, P, `${gridAt}/button:empty`)) : polishListEmpty(document, {});
  const hasMenu = b.rows.some((r) => r.menu?.length);
  pageGridMenus.set(gridAt, hasMenu);
  const head = el('tr', '', {});
  for (const c of b.columns) {
    const th = el('th', '', { scope: 'col', 'data-size': c.size, 'data-align': c.align, 'aria-sort': c.sorted ? (c.sorted === 'asc' ? 'ascending' : 'descending') : c.sort ? 'none' : undefined });
    if (c.sort) {
      const btn = pageButton(c.sort, P, 'fx-pagegrid__sort', { address: `${P.base}/button:${b.id}-sort-${c.id}`, children: [words(c.label), el('span', 'fx-pagegrid__arrow', { 'aria-hidden': 'true' }, c.sorted === 'asc' ? '▲' : c.sorted === 'desc' ? '▼' : '')] });
      btn.setAttribute('data-fx-row', '');
      th.append(btn);
    } else th.append(c.label);
    head.append(th);
  }
  if (hasMenu) head.append(el('th', 'fx-pagegrid__more', { scope: 'col' }, el('span', 'fx-sr', {}, 'More')));
  const body = el('tbody', '', { 'data-axf-polish-list': `${gridAt}${P.dialog ? `@${P.dialog}` : ''}` });
  for (const r of b.rows) {
    const rowAt = `${gridAt}/row:${r.id}`;
    const title = r.cells[0]?.text ?? r.id;
    const menu = r.menu?.length ? pageMenuItems(r.menu) : null;
    const tr = el('tr', r.flash ? 'fx-flash' : '', { 'data-axf-row': r.id, 'data-press': r.action ? '' : undefined, 'data-axf-target': rowAt, 'aria-selected': r.selected || r.open ? 'true' : undefined, 'data-fx-anim': r.anim || undefined, 'data-open': r.open ? '' : undefined });
    // (its name in the grid, for the polish library: it comes in once, glides when it moves, and glows as what it is)
    polishMarkRow(tr, r.id, { picked: Boolean(r.selected || r.open), fresh: Boolean(r.flash), running: PAGE_RUNNING.has(r.anim) });
    r.cells.forEach((c, i) => {
      const col = b.columns[i] ?? {};
      const td = el('td', '', { 'data-size': col.size, 'data-align': col.align, 'data-label': col.label });
      if (i === 0 && r.action) {
        const open = pageButton(r.action, P, 'fx-pagegrid__open', { address: `${rowAt}/button:open`, children: pageCell(c, true), label: `${title}. ${r.action.label}` });
        open.setAttribute('data-fx-row', '');
        if (r.detail) open.setAttribute('aria-expanded', String(Boolean(r.open)));
        td.append(open);
      } else td.append(...pageCell(c, i === 0));
      tr.append(td);
    });
    if (hasMenu) {
      const td = el('td', 'fx-pagegrid__more', {});
      if (menu) {
        const more = el('button', 'fx-iconbtn', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': String(ctxMenu?.owner === rowAt), 'aria-label': `More for ${title}`, title: 'More', 'data-axf-target': `${rowAt}/button:menu`, 'data-axf-menu-for': rowAt }, '⋯');
        more.addEventListener('click', (e) => {
          e.stopPropagation();
          if (ctxMenu?.owner === rowAt) { ctxMenu = null; paint(); return; }
          const box = more.getBoundingClientRect();
          openCtx(e, title, rowAt, menu, P.commands, { x: box.right, y: box.bottom, back: `${rowAt}/button:menu`, owner: rowAt });
        });
        td.append(more);
      }
      tr.append(td);
    }
    // a press anywhere on the row is the row's own press; what is inside it (a button, a field) keeps its own
    if (r.action && P.commands.get(r.action.command)) tr.addEventListener('click', (e) => { if (e.target.closest('button, a, input, select, textarea')) return; e.stopPropagation(); if (r.action.disabled) { toast(r.action.disabled, 'warning'); return; } void run(r.action.command, r.action.args ?? {}, false, Boolean(r.action.say)); });
    if (menu) tr.addEventListener('contextmenu', (e) => openCtx(e, title, rowAt, menu, P.commands, { x: e.clientX, y: e.clientY, back: r.action ? `${rowAt}/button:open` : `${rowAt}/button:menu`, owner: rowAt }));
    body.append(tr);
    if (r.flash) {
      // asked for just now: into view and under the keyboard, once (the flash itself is the stylesheet's)
      const key = `${rowAt}@${P.dialog ?? ''}`;
      if (!pageFlashed.has(key)) { pageFlashed.add(key); focusNext = `${rowAt}/button:${r.action ? 'open' : 'menu'}`; requestAnimationFrame(() => tr.scrollIntoView({ block: 'nearest' })); }
    } else pageFlashed.delete(`${rowAt}@${P.dialog ?? ''}`);
    if (r.open && r.detail?.length) body.append(el('tr', 'fx-pagegrid__detail', { 'data-axf-detail-of': r.id }, el('td', '', { colspan: String(b.columns.length + (hasMenu ? 1 : 0)) }, el('div', 'fx-stack', {}, ...pageBlocks(r.detail, P)))));
  }
  const table = el('table', 'fx-table fx-pagegrid', { 'aria-label': b.label, 'data-axf-target': gridAt, 'data-axf-grid': b.id }, el('thead', '', {}, head), body);
  // (a grid that stands by itself on the page has a card's frame; one in a section's card is part of that card)
  const nodes = [polishWear(el('div', 'fx-tablewrap', {}, table), 'grid', { layer: pageNest <= 1 })];
  if (b.count || b.more) nodes.push(el('div', 'fx-row fx-row--between fx-row--wrap', {}, el('span', 'fx-text fx-text--sm fx-muted', { role: 'status' }, b.count ?? ''), ...(b.more ? [pageButton(b.more, P, 'fx-btn', { scope: b.id })] : [])));
  return nodes.length === 1 ? nodes[0] : el('div', 'fx-stack fx-stack--sm', {}, ...nodes);
}

function pageState(b, P, address) {
  const at = address ?? `${P.base}/button:state`;
  // a page that loads (polish@1): the page shimmer in the real page's shape, only past a blink, saying what it is doing
  // on a long wait; drawn again while it loads it keeps its time, so a live update never makes it flash
  if (b.state === 'loading') {
    const { node } = pageLoading(document, { key: at, label: b.title, doing: b.text || b.title });
    node.setAttribute('data-axf-target', at);
    return node;
  }
  pageLoaded(at);
  const acts = (b.actions ?? []).map((a) => pageButton(a, P, pageButtonClass(a), { scope: 'state' }));
  // a page that failed says what happened and has Try again: the page is read again (the plugin's own press, when it gave one)
  if (b.state === 'error' && !acts.length) {
    const again = el('button', 'fx-btn fx-btn--primary', { type: 'button', 'data-axf-target': `${at}/button:try-again`, title: 'Read this page again' }, words('Try again'));
    again.addEventListener('click', (e) => { e.stopPropagation(); again.disabled = true; void draw(); });
    acts.push(again);
  }
  return stateBlock(b.state, b.title, b.text, acts, { address: at, detail: b.detail });
}

/**
 * What the shared text field draws a field of a page as: `number` stays one line; `area`, and a `text` field that
 * says it is multi-line or whose name is one for longer text (step, note, description, rule, reason, message, prompt,
 * and their like: textFieldKind's list), is `lines`; any other is `text`, one value.
 */
function fieldKindOf(f) {
  if (f.kind === 'number') return 'number';
  if (f.kind === 'area' || f.multiline === true) return 'lines';
  if (f.multiline === false) return 'text';
  const names = String(f.id ?? '').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  return names.some((n) => textFieldKind(n) === 'lines') ? 'lines' : 'text';
}

/** Fields and the presses that send them. What is typed is kept across draws until the shell took it. */
function pageForm(b, P) {
  const made = new Map();
  const form = {
    read(ids) {
      const args = {};
      let missing = null;
      for (const id of ids) {
        const m = made.get(id);
        if (!m) continue;
        const v = m.value();
        if (m.field.required && (v === '' || v === null) && !missing) missing = { label: m.field.label, node: m.node };
        args[m.field.arg ?? m.field.id] = v;
      }
      return { args, missing, clear: () => { for (const id of ids) { const m = made.get(id); if (m) typedPage.delete(m.tk); } } };
    },
  };
  const nodes = [];
  const primary = (b.actions ?? []).find((a) => a.tone === 'primary') ?? (b.actions ?? [])[0];
  for (const f of b.fields) {
    const address = `${P.base}/setting:${b.id}-${f.id}`;
    const tk = typedKey(P, address);
    const id = `axf-page-${++fieldIds}`;
    const saveCommand = f.save ? P.commands.get(f.save.command) : null;
    const typed = typedPage.get(tk);
    const common = { id, 'data-axf-target': address, 'data-axf-command': saveCommand?.id, 'aria-describedby': f.hint || f.disabled ? `${id}-hint` : undefined, 'aria-required': f.required ? 'true' : undefined };
    let node;
    let value;
    if (f.kind === 'check') {
      node = el('input', 'fx-check', { ...common, type: 'checkbox' });
      node.checked = typed !== undefined ? typed === true : f.value === true;
      value = () => node.checked;
    } else if (f.kind === 'select') {
      // the framework's drop-down: it answers `value` and sends `input` and `change` as the select did
      node = deskPick({ id, label: f.label, className: 'fx-field__input', address, command: saveCommand?.id, describedBy: common['aria-describedby'], required: f.required, options: f.options, value: String(typed ?? f.value ?? '') });
      value = () => node.value;
    } else {
      // the shared text field (text-field@1): an `area`, and a `text` field whose name says it holds longer text (a
      // note, a description, a reason, a message, a prompt), is a real multi-line box that grows with its text; any
      // other `text` field is one value that wraps on the screen; a number stays one line
      const kind = fieldKindOf(f);
      // Enter in one value (Ctrl or the command key with Enter in a multi-line box) saves a field that saves by itself
      // (it is left), else it sends the form: the same press as its main button
      const enter = () => {
        if (f.save) { node.blur(); return; }
        [...(node.closest('[data-axf-form]')?.querySelectorAll('[data-axf-form-send]') ?? [])][0]?.click();
      };
      node = deskField({ kind, id, address, command: saveCommand?.id, describedBy: common['aria-describedby'], required: f.required, placeholder: f.placeholder, max: f.max, value: String(typed ?? f.value ?? ''), enterHint: kind === 'lines' ? undefined : f.save ? 'done' : primary ? 'send' : undefined, onEnter: enter });
      value = () => (kind === 'number' ? (node.value.trim() !== '' && Number.isFinite(Number(node.value)) ? Number(node.value) : '') : kind === 'lines' ? node.value : node.value.trim());
    }
    node.disabled = Boolean(f.disabled) || (Boolean(f.save) && !saveCommand);
    made.set(f.id, { field: f, node, value, address, tk });
    node.addEventListener('click', (e) => e.stopPropagation());
    const keep = () => { const v = f.kind === 'check' ? node.checked : node.value; if (v === (f.kind === 'check' ? f.value === true : String(f.value ?? ''))) typedPage.delete(tk); else typedPage.set(tk, v); };
    node.addEventListener('input', (e) => { e.stopPropagation(); keep(); });
    node.addEventListener('change', (e) => {
      e.stopPropagation();
      keep();
      // a field that saves by itself: sent when it is left, and only when it changed. A field the page draws again
      // while it is typed in is not left (the browser says `change` as it takes the old one away): the one drawn in its
      // place has the keyboard and what is typed, and saves when it is left (else half a word was sent, a colour code
      // missing its last letter)
      if (painting || !node.isConnected) return;
      if (!f.save || !saveCommand || !typedPage.has(tk)) return;
      const v = value();
      if (f.required && v === '') { toast(`${f.label} cannot be empty.`, 'warning'); typedPage.delete(tk); paint(); return; }
      whenFree(() => { void run(f.save.command, { ...(f.save.args ?? {}), [f.arg ?? f.id]: v }, false, Boolean(f.save.say), () => typedPage.delete(tk)); });
    });
    const hint = f.disabled || f.hint ? el('p', 'fx-field__hint', { id: `${id}-hint` }, f.disabled || f.hint) : null;
    if (f.kind === 'check') nodes.push(el('div', 'fx-field', {}, el('label', `fx-checkrow${node.disabled ? ' is-disabled' : ''}`, {}, node, words(f.label)), ...parts(hint)));
    else nodes.push(el('div', 'fx-field', { 'data-kind': f.kind, 'data-wide': f.wide ? '' : undefined }, el('label', 'fx-field__label', { for: id }, f.label, ...(f.required ? [el('span', 'fx-field__required', { 'aria-hidden': 'true' }, ' *')] : [])), node, ...parts(hint)));
  }
  const acts = (b.actions ?? []).map((a) => {
    const btn = pageButton(a, P, pageButtonClass(a), { scope: b.id, form });
    if (a === primary) btn.setAttribute('data-axf-form-send', '');
    return btn;
  });
  return el('div', 'fx-pageform', { role: 'form', 'aria-label': b.label, 'data-axf-form': b.id, 'data-inline': b.inline ? '' : undefined, 'data-axf-target': `${P.base}/panel:${b.id}` },
    el('div', 'fx-pageform__fields', {}, ...nodes), ...(acts.length ? [el('div', 'fx-row fx-row--wrap fx-pageform__acts', {}, ...acts)] : []));
}

/** The blocks of a page, a section, an opened row or a dialog, in order. A kind this port does not know is not drawn. */
function pageBlocks(blocks, P) {
  // (how deep in a page's blocks the drawing is: a grid knows by it whether it sits in a section's card)
  pageNest += 1;
  try { return pageBlocksOf(blocks, P); } finally { pageNest -= 1; }
}
let pageNest = 0;
function pageBlocksOf(blocks, P) {
  const out = [];
  const acts = (list, scope) => (list?.length ? [el('div', 'fx-row fx-row--wrap', {}, ...list.map((a) => pageButton(a, P, pageButtonClass(a), { scope })))] : []);
  for (const b of blocks ?? []) {
    if (b.kind === 'nav') out.push(pageNav(b, P));
    else if (b.kind === 'head') {
      out.push(el('header', 'fx-pagehead', { 'data-axf-part': 'head' },
        el('div', '', {}, ...(b.eyebrow ? [el('p', 'fx-eyebrow', {}, b.eyebrow)] : []), deskName(b.title, { tag: 'h2', className: 'fx-heading fx-heading--3' }), ...(b.text ? [deskName(b.text, { tag: 'div', className: 'fx-text fx-muted', lines: true })] : [])),
        ...acts(b.actions, 'head')));
    } else if (b.kind === 'note') {
      out.push(el('div', `fx-note${b.tone && b.tone !== 'accent' && b.tone !== 'muted' ? ` is-${b.tone}` : ''}`, { role: b.tone === 'danger' ? 'alert' : 'status', 'data-axf-part': b.id ? `note-${b.id}` : 'note' },
        el('div', 'fx-note__body fx-stack fx-stack--sm', {}, ...(b.title ? [deskName(b.title, { tag: 'p', className: 'fx-text fx-text--strong' })] : []), deskName(b.text, { tag: 'p', className: 'fx-text', lines: true }), ...acts(b.actions, b.id ?? 'note'))));
    } else if (b.kind === 'toolbar') out.push(pageToolbar(b, P));
    else if (b.kind === 'badges') out.push(pageBadges(b, P));
    else if (b.kind === 'grid') out.push(pageGrid(b, P));
    else if (b.kind === 'facts') {
      out.push(el('dl', 'fx-facts', {}, ...b.items.flatMap((f) => [el('dt', 'fx-facts__label', {}, f.label), el('dd', 'fx-facts__value', {}, ...parts(f.value ? deskName(f.value, { className: 'fx-text' }) : null, f.chip ? pageChip(f.chip) : null))])));
    } else if (b.kind === 'section') {
      const fold = b.fold ? pageButton({ ...b.fold, label: b.folded ? 'Show' : 'Hide' }, P, 'fx-btn fx-btn--ghost fx-card__toggle', { address: `${P.base}/button:${b.id}-fold` }) : null;
      if (fold) fold.setAttribute('aria-expanded', String(!b.folded));
      // axf-asset: badge:amberx.page-count
      const count = b.badge ? el('span', 'fx-badge', { 'data-axf-count': '' }, String(b.badge)) : null;
      out.push(el('section', 'fx-card', { 'aria-label': b.title, 'data-axf-section': b.id, 'data-fx-collapsible': b.fold ? (b.folded ? 'closed' : 'open') : undefined },
        el('div', 'fx-card__head', {}, deskName(b.title, { tag: 'h3', className: 'fx-heading' }), ...parts(count), ...(b.actions?.length ? [el('div', 'fx-card__actions', {}, ...b.actions.map((a) => pageButton(a, P, pageButtonClass(a, 'fx-btn fx-btn--sm'), { scope: b.id })))] : []), ...parts(fold)),
        ...(b.folded ? [] : [el('div', 'fx-card__body fx-stack', {}, ...(b.text ? [el('p', 'fx-text fx-muted', {}, b.text)] : []), ...(b.live?.stream ? [pageLive(b.live, P)] : []), ...pageBlocks(b.blocks, P))])));
    } else if (b.kind === 'form') out.push(pageForm(b, P));
    else if (b.kind === 'state') out.push(pageState(b, P, b.id ? `${P.base}/button:state-${b.id}` : undefined));
    // code and logs wrap too, with a small Wrap switch for the lines whole; other text is shown whole, its line breaks kept
    else if (b.kind === 'text') out.push(b.mono
      ? deskCode(b.text, { label: b.label ?? 'Text', address: `${P.base}/part:${b.id ?? 'text'}`, className: `fx-pagetext--pre${b.tone === 'muted' ? ' fx-muted' : b.tone ? ` is-${b.tone}` : ''}` })
      : deskName(b.text, { tag: 'p', className: `fx-text${b.tone === 'muted' ? ' fx-muted' : b.tone ? ` is-${b.tone}` : ''}`, lines: true }));
    else if (b.kind === 'actions') out.push(el('div', `fx-row fx-row--wrap${b.align === 'end' ? ' fx-row--end' : ''}`, {}, ...b.items.map((a) => pageButton(a, P, pageButtonClass(a), { scope: b.id ?? 'actions' }))));
    // skin cards, each a live picture in that skin's own tokens (desk/skin-cards.mjs)
    else if (b.kind === 'skins') out.push(pageSkins(b, P));
  }
  return out;
}

/* ---- a live picture of a page (page@1 `live` on a section): the RunPod app's Website first ---- */

/**
 * A section that says `live` is a live picture: a stream of JPEG frames the page reads itself (`live.stream`, a
 * `multipart/x-mixed-replace` address of the host; `live.boundary`), with every tap, drag, wheel and key sent back as
 * the app's own commands (`live.input`: `tap {x,y}`, `scroll {x,y,dy}`, `type {text}`, `key {key}`, in the picture's
 * own pixels, `live.site` its size). Two fingers zoom the picture (and move it while zoomed), Ctrl and the wheel on a computer; the site is
 * never changed by it. A lost connection comes back by itself (`live.again`: 1, 2, 4, 8, then every 15 seconds, a
 * frame resets it). While it is in sight the page asks `live.watch` every `live.every` ms: where the ring is (the spot
 * the app is about to press, `ring {x, y, says, phase}`), and a `mark` that is drawn again when it changes (who drives,
 * the site asking for a person); an answer with `openUrl` is honoured as any answer is (desk/answer.mjs).
 *
 * The picture, the ring and the zoom are one SVG: the frame is its image, the ring a circle over it, the zoom its
 * view box, so nothing on the page is sized or placed by the script. The keyboard's field is a hidden text box
 * (`data-axf-keyboard`: the answer's `keyboard` opens it). One viewer per place, kept across draws: a draw moves it
 * into the new section, never starts it again; one no draw put back is stopped.
 */
const pageLives = new Map();
const SVG_NS = 'http://www.w3.org/2000/svg';
const svgOf = (tag, attrs = {}) => { const n = document.createElementNS(SVG_NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); return n; };

/** The size of a JPEG frame from its header (its start-of-frame marker), or null. */
function jpegSize(b) {
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) { i += 1; continue; }
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] };
    i += 2 + ((b[i + 2] << 8) | b[i + 3]);
  }
  return null;
}
function jpegUrl(b) {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return `data:image/jpeg;base64,${btoa(s)}`;
}
const liveIndex = (hay, needle, from = 0) => {
  outer: for (let i = from; i <= hay.length - needle.length; i++) { for (let k = 0; k < needle.length; k++) if (hay[i + k] !== needle[k]) continue outer; return i; }
  return -1;
};

/** Reads the multipart stream and hands over each whole frame, however the bytes come. Ends with the stream. */
async function liveFrames(body, boundary, onFrame) {
  const reader = body.getReader();
  const te = new TextEncoder();
  const mark = te.encode(`--${boundary}\r\n`);
  const headEnd = te.encode('\r\n\r\n');
  let buf = new Uint8Array(0);
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    if (value?.length) { const n = new Uint8Array(buf.length + value.length); n.set(buf); n.set(value, buf.length); buf = n; }
    for (;;) {
      const at = liveIndex(buf, mark);
      if (at < 0) break;
      const he = liveIndex(buf, headEnd, at + mark.length);
      if (he < 0) break;
      const len = Number(/content-length:\s*(\d+)/i.exec(new TextDecoder().decode(buf.subarray(at + mark.length, he)))?.[1]);
      const start = he + headEnd.length;
      if (!Number.isFinite(len)) { buf = buf.subarray(start); continue; }
      if (buf.length < start + len) break;
      onFrame(buf.slice(start, start + len));
      buf = buf.subarray(start + len);
    }
  }
}

/** What the phone's keyboard did to the hidden field, as typing and keys (Backspace for what was taken away). */
function liveKeys(before, after) {
  let same = 0;
  while (same < before.length && same < after.length && before[same] === after[same]) same++;
  const out = [];
  for (let i = 0; i < before.length - same; i++) out.push({ key: 'Backspace' });
  after.slice(same).split(/\r?\n/).forEach((text, i) => { if (i > 0) out.push({ key: 'Enter' }); if (text) out.push({ text }); });
  return out;
}
const LIVE_KEYS = new Set(['Enter', 'Backspace', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete', 'Home', 'End', 'PageUp', 'PageDown']);

function liveViewer(key, base, app) {
  const v = { key, live: null, frame: { width: 0, height: 0 }, zoom: 1, panX: 0, panY: 0, state: 'off', gen: 0, tries: 0, timer: 0, abort: null, watch: 0, queue: Promise.resolve(), typed: '', stopped: false, ring: null, seen: 0 };
  const node = el('div', 'fx-splitter', { role: 'application', tabindex: '0', 'data-axf-live': key, 'data-axf-target': `${base}/part:live`, 'data-axf-picture': 'off', 'aria-label': 'The site, live. Tap to press, drag to scroll, pinch to zoom.' });
  const svg = svgOf('svg', { width: '100%', viewBox: '0 0 16 10', preserveAspectRatio: 'xMidYMid meet', 'aria-hidden': 'true', focusable: 'false' });
  const image = svgOf('image', { x: 0, y: 0, width: 16, height: 10, preserveAspectRatio: 'none' });
  const ringG = svgOf('g', { class: 'fx-link', visibility: 'hidden', 'data-axf-ring': '' });
  const ring = svgOf('circle', { cx: 0, cy: 0, r: 1, fill: 'none', stroke: 'currentColor' });
  ringG.append(ring);
  svg.append(image, ringG);
  const said = el('span', 'fx-sr', { role: 'status', 'aria-live': 'polite', 'data-axf-ring-says': '' });
  const field = el('textarea', 'fx-sr', { 'aria-label': 'Type on the site', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'send', 'data-axf-keyboard': '', 'data-axf-target': `${base}/setting:live-keys` });
  node.append(svg, said, field);
  v.node = node;

  const setState = (s) => { v.state = s; node.setAttribute('data-axf-picture', s); };
  const box = () => { const w = v.frame.width / v.zoom; const h = v.frame.height / v.zoom; const cx = v.frame.width / 2 - v.panX * v.frame.width; const cy = v.frame.height / 2 - v.panY * v.frame.height; return { x: cx - w / 2, y: cy - h / 2, w, h }; };
  const view = () => { if (!v.frame.width) return; const b = box(); svg.setAttribute('viewBox', `${b.x} ${b.y} ${b.w} ${b.h}`); drawRing(); };
  const clamp = () => { v.zoom = Math.min(4, Math.max(1, v.zoom)); const most = (v.zoom - 1) / (2 * v.zoom); v.panX = Math.min(most, Math.max(-most, v.panX)); v.panY = Math.min(most, Math.max(-most, v.panY)); };
  /** a point on the screen to the picture's own pixels (the SVG's view box does the fit, the zoom and the move) */
  const toSite = (cx, cy) => {
    const m = svg.getScreenCTM?.();
    if (!m || !v.frame.width) return null;
    const p = new DOMPoint(cx, cy).matrixTransform(m.inverse());
    if (p.x < 0 || p.y < 0 || p.x > v.frame.width || p.y > v.frame.height) return null;
    return { x: Math.round(p.x), y: Math.round(p.y) };
  };
  function drawRing() {
    const r = v.ring;
    if (!r || !v.frame.width) { ringG.setAttribute('visibility', 'hidden'); node.removeAttribute('data-axf-ring-at'); return; }
    const size = Math.max(Number(r.width) || 0, Number(r.height) || 0, v.frame.width * 0.05) / 2 + v.frame.width * 0.01;
    ring.setAttribute('cx', String(r.x)); ring.setAttribute('cy', String(r.y)); ring.setAttribute('r', String(Math.round(size)));
    ring.setAttribute('stroke-width', String(Math.max(2, Math.round(v.frame.width * 0.005))));
    ringG.setAttribute('visibility', 'visible');
    ringG.setAttribute('data-phase', r.phase === 'pressing' ? 'pressing' : 'before');
    node.setAttribute('data-axf-ring-at', `${r.x},${r.y}`);
  }
  const setRing = (r) => {
    const had = v.ring ? `${v.ring.x},${v.ring.y},${v.ring.phase}` : '';
    v.ring = r && Number.isFinite(Number(r.x)) && Number.isFinite(Number(r.y)) ? { ...r, x: Number(r.x), y: Number(r.y) } : null;
    const now = v.ring ? `${v.ring.x},${v.ring.y},${v.ring.phase}` : '';
    if (now !== had) { drawRing(); if (v.ring && v.ring.phase !== 'pressing') said.textContent = v.ring.says ? `Claude is about to press ${v.ring.says}.` : 'Claude is about to press here.'; else if (!v.ring) said.textContent = ''; }
  };

  /* what is sent back: the app's own commands, one after the other, never drawn again for each (the picture shows it) */
  const send = (kind, args) => {
    const command = v.live?.input?.[kind];
    if (!command || v.stopped) return;
    v.queue = v.queue.then(async () => {
      const r = await ask('api/shell/run', { command, args });
      if (r && r.ok === false && !r.away) toast(r.message || 'That did not reach the site.', 'warning');
      else if (r?.ok) honourAnswer(r, command);
    }).catch(() => undefined);
  };

  /* the picture: read, and read again after a lost connection */
  async function connect() {
    if (v.stopped || !v.live?.stream) return;
    const mine = ++v.gen;
    if (v.state !== 'reconnecting') setState('connecting');
    v.abort = new AbortController();
    let res = null;
    try { res = await fetch(v.live.stream, { credentials: 'same-origin', cache: 'no-store', signal: v.abort.signal, headers: { accept: 'multipart/x-mixed-replace' } }); } catch { res = null; }
    if (mine !== v.gen || v.stopped) return;
    if (res?.ok && res.body) {
      try {
        await liveFrames(res.body, v.live.boundary || 'axfframe', (jpeg) => {
          if (mine !== v.gen) return;
          v.tries = 0;
          // the site's own size (what taps are in); else the frame's own
          const site = v.live?.site;
          const size = site && site.width > 0 && site.height > 0 ? { width: Number(site.width), height: Number(site.height) } : jpegSize(jpeg);
          if (size && (size.width !== v.frame.width || size.height !== v.frame.height)) {
            v.frame = size;
            image.setAttribute('width', String(size.width)); image.setAttribute('height', String(size.height));
            view();
          }
          image.setAttribute('href', jpegUrl(jpeg));
          v.seen += 1;
          node.setAttribute('data-axf-frames', String(v.seen));
          setState('live');
        });
      } catch { /* the connection broke: the same as it ending */ }
    } else { try { await res?.body?.cancel(); } catch { /* nothing to read */ } }
    if (mine !== v.gen || v.stopped) return;
    const again = Array.isArray(v.live?.again) && v.live.again.length ? v.live.again : [1000, 2000, 4000, 8000, 15000];
    const wait = Number(again[Math.min(v.tries, again.length - 1)]) || 15000;
    v.tries += 1;
    setState('reconnecting');
    v.timer = setTimeout(() => { v.timer = 0; void connect(); }, wait);
  }

  /* while it is in sight: where the ring is, and whether the app changed under it */
  async function watch() {
    v.watch = 0;
    if (v.stopped || !v.live?.watch) return;
    if (document.visibilityState !== 'hidden') {
      const r = await ask('api/shell/run', { command: v.live.watch, args: {} });
      if (v.stopped) return;
      if (r?.ok) {
        setRing(r.ring ?? null);
        if (r.openUrl) honourAnswer(r, v.live.watch);
        if (typeof r.mark === 'string' && v.live.mark !== undefined && r.mark !== v.live.mark && !busy) { v.live = { ...v.live, mark: r.mark }; void draw(true); }
      }
    }
    if (!v.stopped) v.watch = setTimeout(() => { void watch(); }, Math.max(250, Number(v.live?.every) || 400));
  }

  /* touch, mouse, wheel and keys */
  const down = new Map();
  let moved = false; let pinch = null; let carry = 0;
  const two = () => [...down.values()].slice(0, 2);
  const on = (n, ev, fn, opts) => n.addEventListener(ev, fn, opts);
  on(node, 'pointerdown', (e) => {
    node.setPointerCapture?.(e.pointerId);
    down.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
    if (down.size === 1) { moved = false; carry = 0; }
    if (down.size === 2) { const [a, b] = two(); moved = true; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: v.zoom, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, pan: { x: v.panX, y: v.panY } }; }
  });
  on(node, 'pointermove', (e) => {
    const p = down.get(e.pointerId);
    if (!p) return;
    const dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    const rect = node.getBoundingClientRect();
    if (pinch && down.size >= 2) {
      const [a, b] = two();
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      v.zoom = pinch.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d);
      v.panX = pinch.pan.x + (mid.x - pinch.mid.x) / (rect.width || 1);
      v.panY = pinch.pan.y + (mid.y - pinch.mid.y) / (rect.height || 1);
      clamp(); view();
      return;
    }
    if (!moved && Math.hypot(e.clientX - p.sx, e.clientY - p.sy) < 8) return;
    moved = true;
    const scale = v.frame.width ? (rect.width / v.frame.width) * v.zoom : 1;
    carry += -dy / (scale || 1);
    if (Math.abs(carry) >= 1) {
      const at = toSite(e.clientX, e.clientY) ?? { x: Math.round(v.frame.width / 2), y: Math.round(v.frame.height / 2) };
      send('scroll', { x: at.x, y: at.y, dy: Math.round(carry) });
      carry -= Math.round(carry);
    }
  });
  const lift = (e, cancel) => {
    const p = down.get(e.pointerId);
    down.delete(e.pointerId);
    if (down.size < 2) pinch = null;
    if (cancel) { moved = true; return; }
    if (!p || moved || down.size) return;
    const at = toSite(e.clientX, e.clientY);
    if (at) { send('tap', at); field.focus({ preventScroll: true }); }
  };
  on(node, 'pointerup', (e) => lift(e, false));
  on(node, 'pointercancel', (e) => lift(e, true));
  on(node, 'wheel', (e) => {
    e.preventDefault();
    if (e.ctrlKey) { v.zoom *= e.deltaY > 0 ? 0.9 : 1.1; clamp(); view(); return; }
    const at = toSite(e.clientX, e.clientY);
    if (at) send('scroll', { x: at.x, y: at.y, dy: Math.round(e.deltaY) });
  }, { passive: false });
  on(field, 'input', () => {
    const now = String(field.value ?? '');
    for (const k of liveKeys(v.typed, now)) { if (k.text) send('type', { text: k.text }); else send('key', { key: k.key }); }
    v.typed = now;
    if (now.length > 200) { field.value = ''; v.typed = ''; }
  });
  on(field, 'keydown', (e) => {
    if (!LIVE_KEYS.has(e.key) || (e.key === 'Backspace' && field.value)) return;
    if (e.key === 'Enter') { field.value = ''; v.typed = ''; }
    e.preventDefault();
    send('key', { key: e.key });
  });
  on(node, 'keydown', (e) => { if (e.target === node && (e.key.length === 1 || LIVE_KEYS.has(e.key))) field.focus({ preventScroll: true }); });
  on(node, 'contextmenu', (e) => e.preventDefault());

  v.update = (live) => {
    const was = v.live;
    v.live = live;
    if (Object.prototype.hasOwnProperty.call(live, 'ring')) setRing(live.ring);
    if (!was || was.stream !== live.stream) { clearTimeout(v.timer); v.abort?.abort(); v.tries = 0; void connect(); }
    if (!v.watch && live.watch) v.watch = setTimeout(() => { void watch(); }, 0);
  };
  v.stop = () => { v.stopped = true; v.gen += 1; clearTimeout(v.timer); clearTimeout(v.watch); try { v.abort?.abort(); } catch { /* gone */ } setState('stopped'); answerKeyboardFor(app, null); };
  // the answer's `keyboard` (the section's Keyboard press) opens this field: the phone's keyboard types on the site
  answerKeyboardFor(app, { open: () => field.focus({ preventScroll: true }), close: () => field.blur() });
  return v;
}

/** The live picture of a section, kept across draws; one that a draw did not put back is stopped. */
function pageLive(live, P) {
  const key = `${P.w?.key ?? P.screen.screen}|${live.viewer ?? 'live'}`;
  let v = pageLives.get(key);
  if (!v || v.stopped) { v = liveViewer(key, P.base, P.w?.app ?? P.screen.screen); pageLives.set(key, v); }
  v.update(live);
  clearTimeout(pageLiveSweep);
  pageLiveSweep = setTimeout(() => { for (const [k, x] of [...pageLives]) if (!x.node.isConnected) { x.stop(); pageLives.delete(k); } }, 1500);
  return v.node;
}
let pageLiveSweep = 0;

/**
 * A page with a section `beside` the rest (page@1 section with `beside: { layout, share }`): wide (`side`), the
 * section is a column at the end taking its share of the width and the rest of the page keeps the other; on a phone
 * (`drawer`) it is the lower part of the window, over the tab, the tab scrolling above it. Each part scrolls by itself;
 * the page never scrolls sideways because of it.
 */
function pageBeside(page, P, main, aside) {
  const sideBlocks = pageBlocks([{ ...aside, beside: undefined }], P);
  if (aside.beside?.layout === 'drawer') {
    page.append(el('div', 'fx-page__body', { 'data-axf-beside': 'drawer', 'data-axf-part': `beside-${aside.id}` }, el('div', 'fx-stack', {}, ...sideBlocks)));
    return;
  }
  const cell = el('aside', 'fx-split__cell', { 'data-axf-beside': 'side', 'data-axf-part': `beside-${aside.id}`, 'aria-label': aside.title }, el('div', 'fx-page__body', {}, el('div', 'fx-stack', {}, ...sideBlocks)));
  main.classList.add('fx-split__cell');
  const split = el('div', 'fx-split fx-split--h', {}, main, cell);
  page.append(split);
  // its share of the width (the panel's own small / half / large), measured once the page is on screen
  const share = Math.min(0.8, Math.max(0.2, Number(aside.beside?.share) || 0.5));
  requestAnimationFrame(() => { if (split.isConnected) placePane(cell, split.clientWidth * share); });
}

/* ---- the dialogs of the desktop: drawn by the window and dialog library (framework/libs/windows) ---- */

/**
 * The layer the desktop's dialogs are drawn in: the window and dialog library's own, the same one the windows are
 * drawn in (served whole as /windows.mjs). It gives every dialog its title, its Close, its buttons row, Escape and Back, a press beside it, the
 * keyboard kept inside it and going back to where he was; what is inside a dialog is the page's. One per page.
 */
let deskLayerMade = null;
function deskWindowLayer() {
  if (deskLayerMade) return deskLayerMade;
  // the page has one layer, the windows' own (`windowsLayer`, desk/windows.mjs): a press of a dialog's buttons row
  // comes back from it as the page's own press (`pageDialogPress`: it says why when it cannot be pressed, asks
  // before it destroys)
  deskLayerMade = windowsLayer();
  // every draw puts back the dialogs it still has (pageOverlays); one a draw left out is closed, as the shell said
  new MutationObserver(() => pageDialogsSweep()).observe($('amberx-windows'), { childList: true });
  return deskLayerMade;
}

/** The page dialogs open in the library, by their key (the dialog's address, and the window for a second window of an app). */
const pageDialogsOpen = new Map();
/** The dialogs he closed whose close press has not reached the shell yet: a draw meanwhile does not bring them back. */
const pageDialogsClosing = new Set();

/** A press of a dialog's buttons row, as the library hands it over: the dialog's own action, pressed the page's way. */
function pageDialogPress(from) {
  const open = pageDialogsOpen.get(from?.dialog);
  const a = open?.actions.get(from?.id);
  if (!a) return;
  const node = open.handle.box.querySelector(`[data-axf-dialog-button="${from.id}"]`);
  pagePress(a, `${open.base}/button:${from.id}`, null, node);
}

/** The library is closing a dialog (Close, Escape, Back, a press beside it): the shell is told with the dialog's close press. */
function pageDialogClosing(key, how) {
  const open = pageDialogsOpen.get(key);
  if (!open) return true;
  // the shell already has it closed (a draw left it out): it just goes
  if (how === 'command') { pageDialogsOpen.delete(key); return true; }
  const c = open.d.close;
  if (!c || !open.P.commands.get(c.command)) return false;
  pageDialogsOpen.delete(key);
  // back to where he was: the control he opened it from, drawn again
  if (open.opener && !focusNext) focusNext = open.opener;
  // (a press still on its way, the Save just pressed: the close goes right after it, never dropped)
  pageDialogsClosing.add(key);
  whenFree(() => { void Promise.resolve(run(c.command, c.args ?? {})).finally(() => pageDialogsClosing.delete(key)); });
  return true;
}

/** After a draw: a dialog it did not put back is one the shell closed (a command, the page gone). The keyboard a draw took from a dialog's own buttons is given back. */
function pageDialogsSweep() {
  for (const [key, open] of [...pageDialogsOpen]) {
    if (open.handle.node.isConnected) {
      const had = open.focus;
      open.focus = null;
      if (had?.isConnected && document.activeElement !== had && (document.activeElement === document.body || !document.activeElement)) had.focus({ preventScroll: true });
      continue;
    }
    if (!open.handle.open) { pageDialogsOpen.delete(key); continue; }
    if (open.opener && !focusNext) focusNext = open.opener;
    open.handle.close('command');
  }
}

/**
 * The dialog of a page, over the screen. It is the library's dialog: its title, the line under it, its buttons row
 * (the page's actions, each the page's own press), its Close (the page's close press) and Escape or Back. What is in
 * it is the page's blocks, drawn again with every draw, so what was typed stays (it is kept by its field's address)
 * and the dialog itself is never made again while it is open. `pageDialog` keeps its name and what it answers: the
 * node the draw puts over the windows.
 */
function pageDialog(d, P0) {
  const base = `${P0.base}/panel:${d.id}`;
  const P = { ...P0, base, dialog: d.id };
  const key = typedKey(P0, base);
  if (pageDialogsClosing.has(key)) return null;
  const actions = new Map((d.actions ?? []).map((a) => [`dialog-${a.id}`, a]));
  const buttons = (d.actions ?? []).map((a) => {
    const id = `dialog-${a.id}`;
    const waiting = Boolean(a.confirm) && armed === `${base}/button:${id}`;
    return { id, label: waiting ? `${a.label}: press again` : a.label, kind: ['primary', 'danger', 'quiet'].includes(a.tone) ? a.tone : undefined, command: a.command, args: a.args ?? {}, closes: false, disabled: !P.commands.get(a.command) };
  });
  const fill = (body) => body.replaceChildren(el('div', 'fx-stack', {}, ...pageBlocks(d.blocks, P)));
  let open = pageDialogsOpen.get(key);
  if (open && !open.handle.open) { pageDialogsOpen.delete(key); open = null; }
  if (!open) {
    // where he was: the control that had the keyboard when it opened (drawn again by the time it closes)
    const opener = document.activeElement?.closest?.('[data-axf-target]')?.getAttribute('data-axf-target') ?? '';
    open = { key, base, P, d, actions, opener, focus: null, handle: null };
    pageDialogsOpen.set(key, open);
    // axf-asset: dialog:amberx.page-dialog
    open.handle = deskWindowLayer().dialog({
      id: key, title: d.title, text: d.text ?? '', address: base, owner: P.screen.screen, size: d.size === 'wide' ? 'wide' : undefined,
      closeLabel: d.close?.label ?? 'Close', buttons, content: fill, onClose: (how) => pageDialogClosing(key, how),
    });
    // a dialog that just opened takes the keyboard, once: its first field, else its close (a flashing row asked for it itself)
    if (!focusNext) focusNext = open.handle.body.querySelector(':is(input, textarea):not(:disabled)')?.getAttribute('data-axf-target') ?? `${base}/button:close`;
  } else {
    Object.assign(open, { P, d, actions });
    open.handle.update({ title: d.title, text: d.text ?? '', buttons });
    fill(open.handle.body);
  }
  const { box, node } = open.handle;
  // what the page's own code and a skin know a page dialog by
  box.setAttribute('data-axf-page-dialog', d.id);
  if (d.size) box.setAttribute('data-size', d.size); else box.removeAttribute('data-size');
  if (d.asset) box.setAttribute('data-axf-asset', d.asset);
  box.querySelector('.fx-dialog__head .fx-heading')?.classList.add('amberx-wrap');
  // a press that cannot be pressed now says why when it is pressed (it is never just grey)
  for (const [id, a] of actions) {
    const b = box.querySelector(`[data-axf-dialog-button="${id}"]`);
    if (!b) continue;
    b.title = a.disabled || a.hint || a.label;
    if (a.disabled) b.setAttribute('aria-disabled', 'true');
  }
  // the draw takes the dialog out and puts it back: the keyboard on its own buttons is given back after it
  const had = document.activeElement;
  open.focus = had && node.contains(had) && !open.handle.body.contains(had) ? had : null;
  return node;
}

/**
 * A page an app or a plugin answers with `<id>.screen` in the page@1 shape (`framework/core/engines/page.ts`): its
 * navigation on top, then its blocks, and its dialog over the screen. The plugin said what is there; this draws it
 * with the framework's controls, and every press is one of the shell's commands.
 */
function drawPage(w, screen, commands) {
  const P = { w, screen, commands, base: screen.address };
  const navs = screen.blocks.filter((b) => b.kind === 'nav');
  // a section beside the rest (the Website beside a RunPod tab): a column wide, the lower part on a phone
  const aside = screen.blocks.find((b) => b.kind === 'section' && b.beside && (b.beside.layout === 'side' || b.beside.layout === 'drawer'));
  const rest = screen.blocks.filter((b) => b.kind !== 'nav' && b !== aside);
  const dialog = screen.dialog ? pageDialog(screen.dialog, P) : null;
  if (dialog) pageOverlays.push(dialog);
  // axf-asset: page:amberx.plugin-page
  const page = el('div', 'fx-page', { 'data-axf-page': screen.screen, 'data-axf-target': screen.address, 'data-axf-asset': screen.asset, 'data-narrow': screen.narrow ? '' : undefined },
    ...navs.map((b) => pageNav(b, P)));
  const main = el('div', 'fx-page__body', {}, el('div', 'fx-stack fx-page__blocks', {}, ...pageBlocks(rest, P)));
  if (aside) pageBeside(page, P, main, aside); else page.append(main);
  // what the page says its title bar pieces show now (a badge's words and tone, a count), by piece id: written into the
  // window's bar in place (the windows library keeps the other values, nothing is redrawn)
  pageTitleBarValues(w, screen);
  // a keyboard the app's answer asked for (amberx-answer@1, desk/answer.mjs) goes to this page's place to type, once it is drawn
  answerDrawn(page, w?.app ?? screen.screen);
  return page;
}

/**
 * A page's `titleBar` (`{ <piece id>: value }`, page@1) into its window's title bar: only the values of pieces its
 * manifest put there (a badge's `{ text, tone }`, a count); the bar says each piece's name with its words. A value that is not one is left out.
 */
function pageTitleBarValues(w, screen) {
  const bar = screen?.titleBar;
  if (!bar || typeof bar !== 'object' || Array.isArray(bar)) return;
  const win = typeof deskWindows !== 'undefined' && deskWindows ? deskWindows.get(w?.key ?? w?.app) : null;
  if (!win) return;
  const values = {};
  for (const [id, v] of Object.entries(bar)) {
    if (typeof v === 'string' || typeof v === 'number') values[id] = v;
    else if (v && typeof v === 'object' && !Array.isArray(v) && (typeof v.text === 'string' || typeof v.value === 'number')) {
      values[id] = { ...(typeof v.text === 'string' ? { text: v.text } : {}), ...(typeof v.value === 'number' ? { value: v.value } : {}), ...(typeof v.tone === 'string' ? { tone: v.tone } : {}) };
    }
  }
  if (Object.keys(values).length) win.values(values);
}

/**
 * A page that shows something moving asks to be read again by itself (`refresh`, in seconds), while it is in sight.
 * What is open or half done does not hold it back and is not lost to it: a draw keeps an open drop-down (`keepOpenPick`),
 * an open menu, what is typed in a field with its caret, and where the page is scrolled (`keepPlace`).
 */
function schedulePageRefresh(view) {
  clearTimeout(pageRefreshTimer);
  const secs = Object.values(view?.appScreens ?? {}).map((x) => (x?.ok && x.kind === 'page' ? Number(x.refresh) : 0)).filter((n) => n >= 2);
  if (!secs.length) return;
  pageRefreshTimer = setTimeout(() => {
    if (busy || dragging || rowMenu || armed || document.visibilityState === 'hidden') { schedulePageRefresh(shown); return; }
    void draw(true);
  }, Math.min(...secs) * 1000);
}

