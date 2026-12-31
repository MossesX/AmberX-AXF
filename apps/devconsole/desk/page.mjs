/* ------------------------------------------------------------------ a plugin's or an app's own page: page@1 */

/** What is typed into a field of a page and not sent yet, by the field's address: a draw meanwhile does not wipe it. Gone with the page. */
const typedPage = new Map();
/**
 * The key what is typed is kept by: the field's address, and for a second window of an app (New window) its window
 * too, so two windows of one app each keep what is typed in them. The first window keeps the bare address.
 */
const typedKey = (P, address) => (P?.w?.key && P.w.key !== P.w.app ? `${P.w.key}|${address}` : address);
let pageSearchTimer = 0;
/** The dialogs the last draw put over the windows, the dialog that last took the keyboard, and the rows that already flashed. */
let pageOverlays = [];
let pageDialogShown = '';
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
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    if (a.disabled) { toast(a.disabled, 'warning'); return; }
    let args = a.args ?? {};
    let after = null;
    if (a.fields?.length && o.form) {
      const got = o.form.read(a.fields);
      if (got.missing) { toast(`${got.missing.label} is needed first.`, 'warning'); got.missing.node.focus(); return; }
      args = { ...args, ...got.args };
      after = got.clear;
    }
    if (a.confirm) { pressItem({ ...a, address, args, after }); return; }
    if (!busy || busyQuiet) b.setAttribute('data-axf-waiting', '');
    void run(a.command, args, false, Boolean(a.say), after);
  });
  return b;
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
        const input = el('input', 'fx-input fx-input--sm', { type: 'search', placeholder: it.placeholder ?? it.label, 'aria-label': it.label, 'data-axf-target': address, 'data-axf-command': command?.id, autocomplete: 'off', enterkeyhint: 'search' });
        input.value = typedPage.get(tk) ?? it.value;
        input.disabled = !command;
        const send = () => {
          clearTimeout(pageSearchTimer);
          const text = input.value;
          whenFree(() => { void run(it.action.command, { ...(it.action.args ?? {}), [it.arg ?? 'q']: text }, true).finally(() => { if (typedPage.get(tk) === text) typedPage.delete(tk); }); });
        };
        input.addEventListener('click', (e) => e.stopPropagation());
        input.addEventListener('input', (e) => { e.stopPropagation(); typedPage.set(tk, input.value); clearTimeout(pageSearchTimer); pageSearchTimer = setTimeout(send, 220); });
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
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

function pageCell(c) {
  const nodes = [];
  if (c.text) nodes.push(el('span', `fx-pagegrid__text${c.mono ? ' fx-text--mono' : ''}`, {}, c.text));
  for (const chip of [c.chip, ...(c.chips ?? [])]) if (chip) nodes.push(pageChip(chip));
  if (c.meter && c.meter.max > 0) {
    // one cell per part (a step), lit when it is done: no size is set here
    const cells = Math.min(24, Math.round(c.meter.max));
    const lit = Math.round((Math.min(c.meter.value, c.meter.max) / c.meter.max) * cells);
    nodes.push(el('span', 'fx-meter fx-meter--segments fx-pagegrid__meter', { role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': String(c.meter.max), 'aria-valuenow': String(c.meter.value), 'aria-label': `${c.meter.value} of ${c.meter.max}` },
      ...Array.from({ length: cells }, (_, i) => el('span', `fx-meter__cell${i < lit ? ' is-lit' : ''}`, {}))));
  }
  if (c.sub) nodes.push(el('span', 'fx-pagegrid__sub', {}, c.sub));
  return nodes;
}

/**
 * Rows in columns. A row opens in place (its own blocks under it), and has a menu with only what works on that row:
 * on its More button, a right-click, the menu key and a hold-down. One that was just asked for flashes once.
 */
function pageGrid(b, P) {
  const gridAt = `${P.base}/grid:${b.id}`;
  if (!b.rows.length && b.empty) return pageState(b.empty, P, `${gridAt}/button:empty`);
  const hasMenu = b.rows.some((r) => r.menu?.length);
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
  const body = el('tbody', '', {});
  for (const r of b.rows) {
    const rowAt = `${gridAt}/row:${r.id}`;
    const title = r.cells[0]?.text ?? r.id;
    const menu = r.menu?.length ? pageMenuItems(r.menu) : null;
    const tr = el('tr', r.flash ? 'fx-flash' : '', { 'data-axf-row': r.id, 'data-press': r.action ? '' : undefined, 'data-axf-target': rowAt, 'aria-selected': r.selected || r.open ? 'true' : undefined, 'data-fx-anim': r.anim || undefined, 'data-open': r.open ? '' : undefined });
    r.cells.forEach((c, i) => {
      const col = b.columns[i] ?? {};
      const td = el('td', '', { 'data-size': col.size, 'data-align': col.align, 'data-label': col.label });
      if (i === 0 && r.action) {
        const open = pageButton(r.action, P, 'fx-pagegrid__open', { address: `${rowAt}/button:open`, children: pageCell(c), label: `${title}. ${r.action.label}` });
        open.setAttribute('data-fx-row', '');
        if (r.detail) open.setAttribute('aria-expanded', String(Boolean(r.open)));
        td.append(open);
      } else td.append(...pageCell(c));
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
  const nodes = [el('div', 'fx-tablewrap', {}, table)];
  if (b.count || b.more) nodes.push(el('div', 'fx-row fx-row--between fx-row--wrap', {}, el('span', 'fx-text fx-text--sm fx-muted', { role: 'status' }, b.count ?? ''), ...(b.more ? [pageButton(b.more, P, 'fx-btn', { scope: b.id })] : [])));
  return nodes.length === 1 ? nodes[0] : el('div', 'fx-stack fx-stack--sm', {}, ...nodes);
}

function pageState(b, P, address) {
  return stateBlock(b.state === 'loading' ? 'empty' : b.state, b.title, b.text, (b.actions ?? []).map((a) => pageButton(a, P, pageButtonClass(a), { scope: 'state' })), { address: address ?? `${P.base}/button:state`, detail: b.detail });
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
    } else if (f.kind === 'area') {
      node = el('textarea', 'fx-input fx-field__input', { ...common, rows: String(f.rows ?? 4), placeholder: f.placeholder, maxlength: f.max ? String(f.max) : undefined });
      node.value = String(typed ?? f.value ?? '');
      value = () => node.value;
    } else {
      node = el('input', 'fx-input fx-field__input', { ...common, type: f.kind === 'number' ? 'number' : 'text', inputmode: f.kind === 'number' ? 'numeric' : undefined, placeholder: f.placeholder, maxlength: f.max && f.kind !== 'number' ? String(f.max) : undefined, autocomplete: 'off', enterkeyhint: f.save ? 'done' : primary ? 'send' : undefined });
      node.value = String(typed ?? f.value ?? '');
      value = () => (f.kind === 'number' ? (node.value.trim() !== '' && Number.isFinite(Number(node.value)) ? Number(node.value) : '') : node.value.trim());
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
    if (f.kind === 'text' || f.kind === 'number') node.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (f.save) { node.blur(); return; }
      // Enter sends the form: the same press as its main button
      [...(node.closest('[data-axf-form]')?.querySelectorAll('[data-axf-form-send]') ?? [])][0]?.click();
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
  const out = [];
  const acts = (list, scope) => (list?.length ? [el('div', 'fx-row fx-row--wrap', {}, ...list.map((a) => pageButton(a, P, pageButtonClass(a), { scope })))] : []);
  for (const b of blocks ?? []) {
    if (b.kind === 'nav') out.push(pageNav(b, P));
    else if (b.kind === 'head') {
      out.push(el('header', 'fx-pagehead', { 'data-axf-part': 'head' },
        el('div', '', {}, ...(b.eyebrow ? [el('p', 'fx-eyebrow', {}, b.eyebrow)] : []), el('h2', 'fx-heading fx-heading--3', {}, b.title), ...(b.text ? [el('p', 'fx-text fx-muted', {}, b.text)] : [])),
        ...acts(b.actions, 'head')));
    } else if (b.kind === 'note') {
      out.push(el('div', `fx-note${b.tone && b.tone !== 'accent' && b.tone !== 'muted' ? ` is-${b.tone}` : ''}`, { role: b.tone === 'danger' ? 'alert' : 'status', 'data-axf-part': b.id ? `note-${b.id}` : 'note' },
        el('div', 'fx-note__body fx-stack fx-stack--sm', {}, ...(b.title ? [el('p', 'fx-text fx-text--strong', {}, b.title)] : []), el('p', 'fx-text', {}, b.text), ...acts(b.actions, b.id ?? 'note'))));
    } else if (b.kind === 'toolbar') out.push(pageToolbar(b, P));
    else if (b.kind === 'badges') out.push(pageBadges(b, P));
    else if (b.kind === 'grid') out.push(pageGrid(b, P));
    else if (b.kind === 'facts') {
      out.push(el('dl', 'fx-facts', {}, ...b.items.flatMap((f) => [el('dt', 'fx-facts__label', {}, f.label), el('dd', 'fx-facts__value', {}, ...parts(f.value ? words(f.value) : null, f.chip ? pageChip(f.chip) : null))])));
    } else if (b.kind === 'section') {
      const fold = b.fold ? pageButton({ ...b.fold, label: b.folded ? 'Show' : 'Hide' }, P, 'fx-btn fx-btn--ghost fx-card__toggle', { address: `${P.base}/button:${b.id}-fold` }) : null;
      if (fold) fold.setAttribute('aria-expanded', String(!b.folded));
      // axf-asset: badge:amberx.page-count
      const count = b.badge ? el('span', 'fx-badge', { 'data-axf-count': '' }, String(b.badge)) : null;
      out.push(el('section', 'fx-card', { 'aria-label': b.title, 'data-axf-section': b.id, 'data-fx-collapsible': b.fold ? (b.folded ? 'closed' : 'open') : undefined },
        el('div', 'fx-card__head', {}, el('h3', 'fx-heading', {}, b.title), ...parts(count), ...(b.actions?.length ? [el('div', 'fx-card__actions', {}, ...b.actions.map((a) => pageButton(a, P, pageButtonClass(a, 'fx-btn fx-btn--sm'), { scope: b.id })))] : []), ...parts(fold)),
        ...(b.folded ? [] : [el('div', 'fx-card__body fx-stack', {}, ...(b.text ? [el('p', 'fx-text fx-muted', {}, b.text)] : []), ...pageBlocks(b.blocks, P))])));
    } else if (b.kind === 'form') out.push(pageForm(b, P));
    else if (b.kind === 'state') out.push(pageState(b, P, b.id ? `${P.base}/button:state-${b.id}` : undefined));
    else if (b.kind === 'text') out.push(el('p', `fx-text${b.tone === 'muted' ? ' fx-muted' : b.tone ? ` is-${b.tone}` : ''}${b.mono ? ' fx-text--mono fx-pagetext--pre' : ''}`, {}, b.text));
    else if (b.kind === 'actions') out.push(el('div', `fx-row fx-row--wrap${b.align === 'end' ? ' fx-row--end' : ''}`, {}, ...b.items.map((a) => pageButton(a, P, pageButtonClass(a), { scope: b.id ?? 'actions' }))));
    // skin cards, each a live picture in that skin's own tokens (desk/skin-cards.mjs)
    else if (b.kind === 'skins') out.push(pageSkins(b, P));
  }
  return out;
}

/** The dialog of a page, over the screen: its blocks, its presses, and the press that closes it (its ✕, Escape, a press beside it). */
function pageDialog(d, P0) {
  const base = `${P0.base}/panel:${d.id}`;
  const P = { ...P0, base, dialog: d.id };
  const closeAt = `${base}/button:close`;
  const close = pageButton(d.close, P, 'fx-iconbtn', { address: closeAt, label: d.close.label, children: parts(icon('x')) });
  // axf-asset: dialog:amberx.page-dialog
  const box = el('div', 'fx-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': d.title, 'data-axf-target': base, 'data-axf-page-dialog': d.id, 'data-fx-dialog-size': d.size === 'wide' ? 'wide' : undefined, 'data-size': d.size, 'data-axf-asset': d.asset },
    el('div', 'fx-dialog__head', {}, el('h2', 'fx-heading', {}, d.title), close),
    el('div', 'fx-dialog__body fx-stack', {}, ...(d.text ? [el('p', 'fx-text fx-muted', {}, d.text)] : []), ...pageBlocks(d.blocks, P),
      ...(d.actions?.length ? [el('div', 'fx-row fx-row--wrap fx-row--end', {}, ...d.actions.map((a) => pageButton(a, P, pageButtonClass(a), { scope: 'dialog' })))] : [])));
  const back = el('div', 'fx-backdrop', { 'data-axf-dialog-of': P.screen.screen });
  back.append(box);
  const shut = () => { if (P.commands.get(d.close.command)) void run(d.close.command, d.close.args ?? {}); };
  back.addEventListener('click', (e) => { if (e.target === back) { e.stopPropagation(); shut(); } });
  box.addEventListener('click', (e) => e.stopPropagation());
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !ctxMenu) { e.preventDefault(); e.stopPropagation(); shut(); return; }
    if (e.key !== 'Tab') return;
    // the keyboard stays inside the dialog while it is open
    const all = [...box.querySelectorAll('button, input, select, textarea, a[href]')].filter((n) => !n.disabled);
    if (!all.length) return;
    const first = all[0]; const last = all[all.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  // a dialog that just opened takes the keyboard, once: its first field, else its close (a flashing row asked for it itself)
  const key = `${P.screen.screen}/${d.id}`;
  if (pageDialogShown !== key) {
    pageDialogShown = key;
    if (!focusNext) focusNext = box.querySelector('.fx-dialog__body :is(input, select, textarea):not(:disabled)')?.getAttribute('data-axf-target') ?? closeAt;
  }
  return back;
}

/**
 * A page an app or a plugin answers with `<id>.screen` in the page@1 shape (`framework/core/engines/page.ts`): its
 * navigation on top, then its blocks, and its dialog over the screen. The plugin said what is there; this draws it
 * with the framework's controls, and every press is one of the shell's commands.
 */
function drawPage(w, screen, commands) {
  const P = { w, screen, commands, base: screen.address };
  const navs = screen.blocks.filter((b) => b.kind === 'nav');
  const rest = screen.blocks.filter((b) => b.kind !== 'nav');
  if (screen.dialog) pageOverlays.push(pageDialog(screen.dialog, P));
  else if (pageDialogShown.startsWith(`${screen.screen}/`)) pageDialogShown = '';
  // axf-asset: page:amberx.plugin-page
  return el('div', 'fx-page', { 'data-axf-page': screen.screen, 'data-axf-target': screen.address, 'data-axf-asset': screen.asset, 'data-narrow': screen.narrow ? '' : undefined },
    ...navs.map((b) => pageNav(b, P)),
    el('div', 'fx-page__body', {}, el('div', 'fx-stack fx-page__blocks', {}, ...pageBlocks(rest, P))));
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

