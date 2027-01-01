/* ------------------------------------------------------------------ an app's own screen: panes@1 */

/** A part of a panes@1 screen gets the width the panes engine gave it (or the one under the finger while dragged): the only size the page sets besides a window's place. */
function placePane(node, width) {
  node.style.setProperty('width', `${Math.round(Number(width) || 0)}px`);
}

/* What is being typed into a screen's search, kept across draws: the field is drawn again with every answer, and what
   the person typed since the last one must not be lost. `sent` is what the shell was last asked for. */
let typing = null;
let typeTimer = 0;
/** The name being typed for a view that is about to be saved, per app (not data: gone with the page). */
const viewNames = new Map();

/* What is being typed into an item edited in place (a rule) or into a form (a new rule), kept across draws like the
   search: the fields are drawn again with every answer. It is sent a moment after the last key, and always before any
   other command (`run`), so the shell holds it (and keeps it on axHub) and nothing typed is lost to a press, a lost
   connection or a reload. `command` is the app's command that takes it (`edit.type`, `new.type`). */
let editTyping = null;
let editTimer = 0;
const EDIT_FLUSH = 'page:edit-flush';
function typeEdit(app, id, field, value, command = 'edit.type') {
  if (!editTyping || editTyping.app !== app || editTyping.id !== id) editTyping = { app, id, command, values: {}, sent: {}, waiting: false, flying: false };
  editTyping.values[field] = value;
  editTyping.waiting = true;
  clearTimeout(editTimer);
  editTimer = setTimeout(sendEdit, 250);
}
function sendEdit() {
  clearTimeout(editTimer);
  if (!editTyping?.waiting) return;
  whenFree(() => { if (editTyping?.waiting) void run(EDIT_FLUSH, {}, true); });
}
/** Send what was typed since the last time. A shell that is away is asked again; what is typed stays on screen. */
async function flushEdit() {
  const t = editTyping;
  if (!t?.waiting) return { ok: true };
  clearTimeout(editTimer);
  t.waiting = false; t.flying = true;
  const values = { ...t.values };
  const r = await ask('api/shell/run', { command: `${t.app}.${t.command}`, args: values });
  t.flying = false;
  if (r.ok) t.sent = values;
  else if (r.away) { t.waiting = true; clearTimeout(editTimer); editTimer = setTimeout(sendEdit, 2000); }
  else if (editTyping === t) editTyping = null;
  return r;
}
// the page going away (a reload, the tab closed): what was typed in the last moment is still sent
window.addEventListener('pagehide', () => {
  const t = editTyping;
  if (!t?.waiting) return;
  try { void fetch('api/shell/run', { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command: `${t.app}.${t.command}`, args: t.values }) }); } catch { /* the shell kept all but the last moment */ }
});
/* ---- a file in, a file out: a picked file is read here and handed to the app's command, which shows what it would
   change before anything is brought in; an export is the command's answer, saved by the browser as a download ---- */

const FILE_MAX = 2_000_000;
/** Open the file picker for a JSON file and run `action` with what it holds (`file`) and its name. */
function pickFile(action) {
  const input = el('input', '', { type: 'file', accept: '.json,application/json', 'aria-label': action.label, tabindex: '-1', hidden: '' });
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('change', async () => {
    const f = input.files?.[0];
    input.remove();
    if (!f) return;
    if (f.size > FILE_MAX) { toast(`"${f.name}" is too big to be a rules file (2 MB at most). Pick one that Export made.`); return; }
    let doc = null;
    try { doc = JSON.parse(await f.text()); } catch { toast(`"${f.name}" could not be read as a rules file. Pick one that Export made.`); return; }
    // what is not a document at all is still looked at by the app, which says what is wrong with it
    const file = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
    whenFree(() => { void run(action.command, { ...action.args, file, name: f.name }); });
  });
  document.body.append(input);
  input.click();
}
/** Run an export command and hand its file to the browser as a download. */
async function saveFile(action) {
  const r = await ask('api/shell/run', { command: action.command, args: action.args ?? {} });
  if (!r.ok || !r.file) { toast(r.away ? 'The shell did not answer, so nothing was exported. Try it again in a moment.' : r.message || 'That could not be exported.'); return; }
  toast(`${r.said ?? 'Exported.'} Saved as ${downloadFile(r)}.`, 'success');
}
/** Hand the file a command answered (`file`, `name`) to the browser as a download; answers the name it was saved under. */
function downloadFile(r) {
  const name = typeof r.name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._ -]{0,119}$/.test(r.name) ? r.name : 'export.json';
  const url = URL.createObjectURL(new Blob([`${JSON.stringify(r.file, null, 2)}\n`], { type: 'application/json' }));
  const a = el('a', '', { href: url, download: name, hidden: '' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return name;
}
/**
 * Open an address a command answered (`openUrl`) in a new tab: a path of this console (somebody's desktop as they see
 * it), or an https page of the same family of sites as this one (axHub's own users page). Anything else is not opened.
 */
function openAnswered(address) {
  let u = null;
  try { u = new URL(address, window.location.origin); } catch { return false; }
  const family = (h) => h.split('.').slice(-2).join('.');
  if (u.protocol !== 'https:' && u.origin !== window.location.origin) return false;
  if (u.origin !== window.location.origin && family(u.hostname) !== family(window.location.hostname)) return false;
  const w = window.open(u.href, '_blank', 'noopener');
  // a browser that holds a new tab back still gets there: the way is said, with a press of the person's own
  if (!w) toast('This browser held the new tab back.', 'warning', { label: 'Open it', title: u.href, command: '', address: 'view:amberx-desktop/link:open-answered', press: () => { window.open(u.href, '_blank', 'noopener'); } });
  return true;
}

/** Long lists of the opened item that were unfolded ("Show all"), until the page goes (not data). */
const unfoldedLists = new Set();

/** Run something as soon as no other command is on its way (a command sent meanwhile would be dropped). */
function whenFree(fn) {
  if (busy) { setTimeout(() => whenFree(fn), 50); return; }
  fn();
}

/** Search as it is typed: the list is asked for a moment after the last key, never once per key held down. */
function typeSearch(app, value, args) {
  typing = { app, value, args, sent: typing?.app === app ? typing.sent : undefined, waiting: true };
  clearTimeout(typeTimer);
  typeTimer = setTimeout(sendSearch, 160);
}
function sendSearch() {
  clearTimeout(typeTimer);
  const t = typing;
  if (!t?.waiting) return;
  whenFree(() => {
    if (typing !== t) return;
    t.waiting = false;
    t.sent = t.value;
    searched.add(t.app);
    t.flying = true;
    void run(`${t.app}.open`, { ...t.args, ...(t.value.trim() ? { search: t.value } : {}) }, true).finally(() => { t.flying = false; });
  });
}

/** Text with the words of a search marked in it (whatever the case); with no words, the text as it is. */
function marked(text, marks, className) {
  const node = el('span', className);
  const found = (marks ?? []).filter(Boolean).sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!found.length) { node.append(text); return node; }
  const re = new RegExp(`(${found.join('|')})`, 'ig');
  String(text).split(re).forEach((piece, i) => { if (piece) node.append(i % 2 ? el('mark', 'fx-mark', {}, piece) : piece); });
  return node;
}

/* ---- the address: the search and filters of a screen are in the page's address (`?rules.state=on&rules.search=…`),
   so a link opens the same list, and the back button brings the last one back */

/** What the address was last seen to say per app, the apps whose list is being set from the address, and the apps whose last change was typed. */
const addressed = new Map();
const landing = new Map();
const searched = new Set();
const addressKey = (filter) => JSON.stringify(Object.entries(filter ?? {}).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]).sort());
function readAddress(app) {
  const out = {};
  for (const [k, v] of new URLSearchParams(location.search)) if (k.startsWith(`${app}.`) && v) out[k.slice(app.length + 1)] = v;
  return out;
}
function writeAddress(app, filter, push) {
  const q = new URLSearchParams(location.search);
  for (const k of [...q.keys()]) if (k.startsWith(`${app}.`)) q.delete(k);
  for (const [k, v] of Object.entries(filter ?? {})) if (v !== '' && v != null) q.set(`${app}.${k}`, String(v));
  const query = q.toString();
  history[push ? 'pushState' : 'replaceState'](null, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash}`);
}
/** Set an app's list from the address (a link opened, or the back button). */
function openFromAddress(app) {
  const filter = readAddress(app);
  // until the list asked for is the one drawn, the address is left alone (a draw that was already on its way, the
  // window being fitted at load, still shows the old list)
  landing.set(app, 'waiting');
  addressed.set(app, addressKey(filter));
  whenFree(() => { void run(`${app}.open`, filter, true).finally(() => { landing.set(app, 'here'); if (shown?.ok) syncAddress(shown); }); });
}
/** After a draw: the address follows the list; the first time a screen is seen, a link's list wins. */
function syncAddress(view) {
  for (const [app, screen] of Object.entries(view.appScreens ?? {})) {
    if (!screen?.ok || !screen.address || typeof screen.address !== 'object') continue;
    const now = addressKey(screen.address);
    if (!addressed.has(app)) {
      const linked = addressKey(readAddress(app));
      if (linked !== now && linked !== '[]') { openFromAddress(app); continue; }
      writeAddress(app, screen.address, false);
      addressed.set(app, now);
      continue;
    }
    if (landing.get(app) === 'waiting') continue;
    const from = landing.delete(app);
    const byTyping = searched.delete(app);
    if (now === addressed.get(app)) { if (byTyping) typedLast.add(app); continue; }
    // a list set from the address, and every key after the first of a search, replace the entry: back never walks letters
    writeAddress(app, screen.address, !from && !(byTyping && typedLast.has(app)));
    if (byTyping) typedLast.add(app); else typedLast.delete(app);
    addressed.set(app, now);
  }
}
const typedLast = new Set();
window.addEventListener('popstate', () => {
  for (const app of addressed.keys()) if (addressKey(readAddress(app)) !== addressed.get(app)) { typing = typing?.app === app ? null : typing; openFromAddress(app); }
});

/* ---- a list's rows: drag to reorder, and a row's menu ---- */

/**
 * Drag a row by its grip: the row follows as a marked gap, the row under the finger shows where it would go (above or
 * below it), the list scrolls near its edges, and letting go sends the new place (`onDrop(to)`). Only rows of the same
 * group (`data-axf-drag`: the numbers count per group) take it. Nothing is drawn again until it is let go.
 */
function dragRow(e, grip, row, from, onDrop) {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const box = row.parentElement;
  const body = box?.closest('.fx-panes__body');
  if (!box || !body) return;
  grip.setPointerCapture(e.pointerId);
  dragging = true;
  const y0 = e.clientY;
  let target = null; let after = false; let moved = false;
  row.classList.add('is-dragging'); box.classList.add('is-dragging');
  const mark = () => {
    for (const n of box.querySelectorAll('.is-drop-before, .is-drop-after')) n.classList.remove('is-drop-before', 'is-drop-after');
    if (target) target.classList.add(after ? 'is-drop-after' : 'is-drop-before');
  };
  const move = (m) => {
    if (Math.abs(m.clientY - y0) > 4) moved = true;
    const hit = [...box.querySelectorAll('[data-axf-drag]')].find((n) => { const b = n.getBoundingClientRect(); return m.clientY >= b.top && m.clientY < b.bottom; });
    target = hit && hit !== row && hit.getAttribute('data-axf-drag') === row.getAttribute('data-axf-drag') ? hit : null;
    if (target) { const b = target.getBoundingClientRect(); after = m.clientY > b.top + b.height / 2; }
    mark();
    // near the top or bottom of the list it scrolls, a quarter of a row a move
    const edge = row.getBoundingClientRect().height; const b = body.getBoundingClientRect();
    if (m.clientY < b.top + edge) body.scrollTop -= edge / 4; else if (m.clientY > b.bottom - edge) body.scrollTop += edge / 4;
  };
  const up = (u) => {
    grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up);
    row.classList.remove('is-dragging'); box.classList.remove('is-dragging');
    const place = target && u.type === 'pointerup' ? Number(target.getAttribute('data-axf-place')) : NaN;
    target = null; mark();
    dragging = false;
    // dropped above or below a row: the place it takes, counted with this row already out of the list
    const to = Number.isFinite(place) ? (from < place ? (after ? place : place - 1) : (after ? place + 1 : place)) : from;
    if (moved && to !== from) { paintLater = false; void onDrop(to); return; }
    if (paintLater) { paintLater = false; paint(); }
  };
  grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
}

/**
 * The open row's menu: its items as the plugin gave them, a group as a submenu (beside it on a computer, folded in
 * under its name on a phone). A press that removes or unprotects something asks first (press again). It hangs from
 * its row's end, upward when there is no room for it below the row. Up and down move through it, right opens a
 * submenu, left and Escape close.
 */
function drawRowMenu(r, rowAddress, cmd, press) {
  const m = rowMenu;
  const item = (it, inSub) => {
    const address = `${rowAddress}/menu:${it.id}`;
    const li = el('li', 'fx-menu__li', { role: 'none' });
    if (it.items) {
      const isOpen = m.sub === it.id;
      const b = el('button', `fx-menu__item${isOpen ? ' is-active' : ''}`, { type: 'button', role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': String(isOpen), 'data-axf-target': address },
        el('span', 'fx-menu__label', {}, it.label), el('span', 'fx-menu__chevron', { 'aria-hidden': 'true' }, '›'));
      const toggle = () => { rowMenu = { ...m, sub: isOpen ? '' : it.id }; focusNext = isOpen ? address : `${rowAddress}/menu:${it.items.find((x) => !x.disabled)?.id ?? it.items[0]?.id}`; paint(); };
      b.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
      b.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight' && !isOpen) { e.preventDefault(); e.stopPropagation(); toggle(); } });
      li.append(b);
      // axf-asset: popup:rules.row-menu
      if (isOpen) li.append(el('div', 'fx-popover fx-menu__sub', {}, el('ul', 'fx-menu', { role: 'menu', 'aria-label': it.label }, ...it.items.map((x) => item(x, it.id)))));
      return li;
    }
    const command = it.command ? cmd(it.command) : null;
    const waiting = armed === address;
    const radio = it.checked !== undefined;
    const b = el('button', `fx-menu__item${it.checked ? ' is-checked' : ''}`, { type: 'button', role: radio ? 'menuitemradio' : 'menuitem', 'aria-checked': radio ? String(Boolean(it.checked)) : undefined, 'data-axf-target': address, 'data-axf-command': command?.id, 'aria-pressed': it.confirm ? String(waiting) : undefined },
      ...(radio ? [el('span', 'fx-menu__check', { 'aria-hidden': 'true' }, it.checked ? '✓' : '')] : []),
      el('span', 'fx-menu__label', {}, waiting ? `${it.label}: press again` : it.label));
    b.disabled = !command || Boolean(it.disabled);
    if (command) b.addEventListener('click', (e) => { e.stopPropagation(); pressItem(press(it, address)); });
    if (inSub) b.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); rowMenu = { ...m, sub: '' }; focusNext = `${rowAddress}/menu:${inSub}`; paint(); } });
    li.append(b);
    return li;
  };
  // axf-asset: popup:rules.row-menu
  const menu = el('div', 'fx-popover fx-ctx fx-panes__menu', { 'data-axf-rowmenu': r.id, 'data-axf-target': `${rowAddress}/menu`, 'data-up': m.up ? '' : undefined },
    el('ul', 'fx-menu', { role: 'menu', 'aria-label': `Rule ${r.number}, ${r.title}` }, ...(r.menu ?? []).map((it) => item(it, ''))));
  // it unfolds from its row's More button, once (lib-polish; a draw makes it again, it does not come in again)
  deskPolish.menu(menu, () => [...document.querySelectorAll('[data-axf-target]')].find((n) => n.getAttribute('data-axf-target') === `${rowAddress}/button:menu`), `rowmenu:${rowAddress}`);
  menu.addEventListener('click', (e) => e.stopPropagation());
  menu.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });
  menu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); rowMenu = null; focusNext = `${rowAddress}/button:menu`; paint(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault(); e.stopPropagation();
    const items = [...menu.querySelectorAll('.fx-menu__item:not(:disabled)')];
    const at = items.indexOf(document.activeElement);
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  });
  return menu;
}

/**
 * A screen the app answers with `<app>.screen` in the panes@1 shape: the filters, the list and the opened item side by
 * side, or one page at a time on a phone. The shell worked out which parts show and how wide; the page draws that,
 * and every press is one of the app's commands (`<app>.layout.*`, `<app>.back`, `<app>.filters`, `<app>.show`, …).
 * Dragging a splitter moves the edge under the finger and sends the width when it is let go; arrow keys move it a step.
 */
function drawPanes(w, screen, commands) {
  const app = w.app;
  // a rule being opened: the screen as it will be laid out with it (the shell said so beforehand), the rule as grey shapes
  const wait = loading?.app === app ? loading : null;
  const waitDetail = wait?.part === 'detail' && screen.layoutOpen;
  const waitList = wait?.part === 'list';
  const L = waitDetail ? screen.layoutOpen : screen.layout;
  const cmd = (id) => commands.get(`${app}.${id}`);
  // the rows that are pieces of the app's own screen (edit mode can pick them), by row id; none while edit mode is on
  const rowPieces = new Map(shown?.edit?.on ? [] : (editedOf(shown ?? {}, app)?.screen?.regions ?? []).flatMap((g) => g.parts ?? []).filter((p) => p.kind === 'row').map((p) => [p.id, p.piece]));
  const base = `view:${app}`;
  const at = (kind, id) => `${base}/${kind}:${id}`;
  // a tool is a glyph of the skin's pack where it has one that says it (close, filters), else a short word
  const tool = (id, args, glyph, label, o = {}) => (glyph
    ? commandButton(cmd(id), args, 'fx-iconbtn', { address: at('button', o.address ?? id.replace(/\./g, '-')), label, title: label }, ...parts(icon(glyph)))
    : commandButton(cmd(id), args, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', o.address ?? id.replace(/\./g, '-')), label, title: label }, words(o.text ?? label)));
  const tools = (name, ...nodes) => el('div', 'fx-panes__tools', { role: 'toolbar', 'aria-label': name, 'data-axf-toolbar': `${app}-${name.toLowerCase().replace(/[^a-z]+/g, '-')}` }, ...nodes.filter(Boolean));
  const head = (title, level, ...nodes) => el('header', 'fx-panes__head', {}, el(level, 'fx-panes__title fx-text fx-text--strong amberx-wrap', {}, title), ...nodes);
  const part = (name, label, width, ...nodes) => {
    const node = el('section', `fx-panes__part fx-panes__part--${name}`, { 'aria-label': label, 'data-axf-target': at('part', name), 'data-axf-pane': name }, ...nodes);
    if (width) placePane(node, width);
    return node;
  };
  const list = screen.list ?? {};
  const rule = waitDetail ? null : screen.rule?.rule ?? null;

  // ---- the filters: the search, then each filter's values with what a press would leave, then the saved views; each
  // a press of `<app>.open` with the whole filter the press gives
  const filterRow = (label, count, args, on, address, o = {}) => {
    const b = commandButton(cmd('open'), args, `fx-panes__filter${on ? ' is-on' : ''}`, { address: at('button', address), label: `${o.say ?? label}${count === undefined || count === null ? '' : `, ${count}`}${on ? ', on' : ''}`, title: o.title, pressed: on },
      words(label, 'fx-text fx-text--sm'), ...(count === undefined || count === null ? [] : [words(String(count), 'fx-panes__count')]));
    b.setAttribute('data-fx-row', '');
    if (o.disabled) b.disabled = true;
    return b;
  };
  const filtered = Object.keys(list.filter ?? {}).length > 0;
  const same = (a, b) => JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b ?? {}).sort());
  const S = list.search;
  const marks = S?.marks ?? [];
  // the search: the list follows as it is typed; Enter asks at once, Escape clears it
  const searchBox = () => {
    // what is being typed wins over what the shell last heard, until the shell's answer is about something else
    const mine = typing?.app === app && (typing.waiting || typing.flying || typing.sent?.trim() === S.value);
    if (typing?.app === app && !mine) typing = null;
    // a filter pressed while a search waits to be sent stays on: the search goes out with the filters as they are now
    if (mine) typing.args = S.args;
    // the shared text field's one-line kind: a search box stays one line (Enter asks at once)
    const input = deskField({ kind: 'search', className: '', value: mine ? typing.value : S.value, placeholder: S.placeholder, label: S.label, address: at('field', 'search'), command: cmd('open')?.id, enterHint: 'search', onEnter: () => sendSearch() });
    // (the search's own clear button is drawn beside it, so the browser's own is not wanted)
    input.type = 'text';
    input.setAttribute('role', 'searchbox');
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('spellcheck', 'false');
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('input', () => typeSearch(app, input.value, S.args));
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape' && input.value) { e.preventDefault(); input.value = ''; typeSearch(app, '', S.args); sendSearch(); }
    });
    if (!cmd('open')) input.disabled = true;
    const clear = input.value ? el('button', 'fx-search__clear', { type: 'button', 'aria-label': 'Clear the search', title: 'Clear the search', 'data-axf-target': at('button', 'search-clear'), 'data-axf-command': cmd('open')?.id }, ...parts(icon('x'))) : null;
    clear?.addEventListener('click', (e) => { e.stopPropagation(); typing = null; void run(`${app}.open`, S.args); });
    return el('div', 'fx-search fx-panes__search', { role: 'search', 'data-axf-target': at('part', 'search') }, ...parts(icon('search'), input, clear));
  };
  // a saved view of his own can be deleted: the first press asks, the second does it
  const viewRow = (v) => {
    const row = filterRow(v.name, v.count, v.on ? {} : { view: v.id }, Boolean(v.on), `view-${v.id}`, { title: v.on ? 'Show every rule' : `Show the view ${v.name}` });
    if (v.builtIn || !cmd('view.delete')) return row;
    const item = { address: at('button', `view-delete-${v.id}`), command: `${app}.view.delete`, args: { id: v.id }, confirm: `Delete the saved view "${v.name}"?` };
    const waiting = armed === item.address;
    const del = el('button', `fx-iconbtn${waiting ? ' is-active' : ''}`, { type: 'button', 'data-axf-target': item.address, 'data-axf-command': item.command, 'aria-label': waiting ? `Delete the view ${v.name}: press again` : `Delete the view ${v.name}`, title: waiting ? 'Press again to delete' : 'Delete this view', 'aria-pressed': String(waiting) }, ...parts(icon('x')));
    del.addEventListener('click', (e) => { e.stopPropagation(); pressItem(item); });
    return el('div', 'fx-panes__filterrow', {}, row, del);
  };
  // a list that is no saved view yet can be kept as one: a name, then Save (or Enter)
  const saveView = () => {
    // a name: one value that wraps, Enter saves it
    const input = deskField({ kind: 'text', className: 'fx-input', size: 'sm', value: viewNames.get(app) ?? '', max: 60, placeholder: 'Name this view', label: 'Name for this view', address: at('field', 'view-name'), enterHint: 'done', onEnter: () => send() });
    const b = el('button', 'fx-btn fx-btn--sm', { type: 'button', 'data-axf-target': at('button', 'view-save'), 'data-axf-command': cmd('view.save')?.id, title: 'Save this search and these filters as a view' }, words('Save view'));
    const send = () => { const name = input.value.trim(); if (!name) return; viewNames.delete(app); void run(`${app}.view.save`, { name }, false, true); };
    b.disabled = !cmd('view.save') || !input.value.trim();
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('input', () => { viewNames.set(app, input.value); b.disabled = !cmd('view.save') || !input.value.trim(); });
    input.addEventListener('keydown', (e) => e.stopPropagation());
    b.addEventListener('click', (e) => { e.stopPropagation(); send(); });
    return el('div', 'fx-panes__save', {}, input, b);
  };
  const filterBody = (withSearch) => el('div', 'fx-panes__body', {},
    ...(withSearch && S ? [searchBox()] : []),
    el('div', 'fx-panes__group', { role: 'group', 'aria-label': 'All' }, filterRow('All rules', list.total, {}, !filtered, 'filter-all')),
    ...(list.facets ?? []).map((f) => el('div', 'fx-panes__group', { role: 'group', 'aria-label': f.label, 'data-axf-filter': f.id }, el('span', 'fx-panes__label', {}, f.label),
      ...f.options.map((o) => filterRow(o.label, o.count, o.args, o.on, `filter-${f.id}-${String(o.id).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        { say: `${f.label}: ${o.label}`, disabled: Boolean(o.none), title: o.on ? 'Take this filter off' : o.none ? 'No rule would be left' : `Would leave ${o.count}` })))),
    el('div', 'fx-panes__group', { role: 'group', 'aria-label': 'Saved views' }, el('span', 'fx-panes__label', {}, 'Saved views'),
      ...(list.views ?? []).map(viewRow), ...(list.canSave ? [saveView()] : [])));
  // the search sits with the filters while they are on the left; with them folded, or on a phone, it is above the list
  const searchOnSide = L.mode === 'columns' && L.side.shown;
  const filters = (inSheet) => part('side', 'Filters', inSheet ? 0 : L.side.width,
    head('Filters', 'h2', tools('Filters tools', inSheet ? tool('filters.close', {}, 'x', 'Put the filters away') : tool('layout.fold', { part: 'filters' }, null, 'Fold the filters away', { address: 'fold-filters', text: 'Fold' }))),
    filterBody(!inSheet && searchOnSide));

  // ---- the top line: one sentence that answers "are we good?", the word for it, then the numbers; each number is a
  // press of `<app>.open` with the filter that lists what it counts (a second press goes back to every rule), and a
  // broken rule has a button straight to it
  const T = list.top;
  const number = (n) => {
    const on = same(n.filter, list.filter);
    const known = n.count !== null && n.count !== undefined;
    const b = commandButton(cmd('open'), on ? {} : n.filter, `fx-panes__number${on ? ' is-on' : ''}`, { address: at('button', `number-${n.id}`), label: `${n.label}, ${known ? n.count : 'not known'}`, title: on ? 'Show every rule' : `Show these: ${n.label.toLowerCase()}`, pressed: on },
      words(known ? String(n.count) : '–', 'fx-panes__figure'), words(n.label, 'fx-panes__label'));
    b.setAttribute('data-fx-row', '');
    if (n.alert) b.setAttribute('data-alert', '');
    return b;
  };
  const topLine = () => el('section', 'fx-panes__top', { 'aria-label': 'Are we good?', 'data-axf-target': at('part', 'top'), 'data-status': T.status },
    el('p', 'fx-panes__line', {},
      el('span', 'fx-panes__status', { 'data-status': T.status }, T.word),
      words(T.line, 'fx-panes__say fx-text'),
      ...(T.action ? [commandButton(cmd(T.action.command), T.action.args, 'fx-btn fx-btn--primary', { address: at('button', 'top-broken'), label: T.action.label, title: T.action.label }, words(T.action.label))] : [])),
    el('div', 'fx-panes__numbers', { role: 'group', 'aria-label': 'The rules in numbers' }, ...(T.numbers ?? []).map(number)));
  // in a short window (a phone held sideways) the top line is the first thing in the list and scrolls away with the
  // rows, so the list keeps the room; the column names stay in sight
  const short = screen.room === 'short';
  const topIn = short && L.list.shown && T ? [topLine()] : [];
  const top = T && !topIn.length ? [topLine()] : [];
  const cols = (...nodes) => el('div', 'fx-panes__cols', {}, ...nodes);

  // ---- the list: one row per rule. Every cell sits in one column across the rows (one grid template, header
  // included), so everything lines up; how many columns fit is the screen's to say (`fit`). The number and the name
  // open the rule; the switch is the usual press; the rest is in the row's menu (its ⋯ button, right-click,
  // hold-down). The grip drags a row to a new place, or moves it with the arrow keys.
  const fit0 = waitDetail && screen.fitOpen ? screen.fitOpen : screen.fit;
  const fit = ['wide', 'mid', 'narrow'].includes(fit0) ? fit0 : 'wide';
  const showFilters = L.mode === 'pages' ? tool('filters', {}, 'menu', 'Show the filters') : (!L.side.shown ? tool('layout.unfold', { part: 'filters' }, 'menu', 'Show the filters', { address: 'unfold-filters' }) : null);
  const foldList = L.mode === 'columns' && L.detail.shown ? tool('layout.fold', { part: 'list' }, null, 'Fold the list away to read the rule wide', { address: 'fold-list', text: 'Fold' }) : null;
  const H = list.heights;
  const tall = H?.value === 'comfortable';
  const heightTool = H && cmd('rows.height')
    ? commandButton(cmd('rows.height'), { height: tall ? 'compact' : 'comfortable' }, `fx-btn fx-btn--ghost fx-btn--sm${tall ? ' is-active' : ''}`, { address: at('button', 'row-height'), label: tall ? 'Rows: comfortable. Press for compact rows' : 'Rows: compact. Press for comfortable rows', title: tall ? 'Compact rows: one line each' : 'Comfortable rows: what each rule says under its name', pressed: tall }, words(tall ? 'Compact rows' : 'Comfortable rows'))
    : null;
  const when = (at) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };
  const press = (it, address) => ({ address, command: `${app}.${it.command}`, args: it.args, confirm: it.confirm, say: it.say });
  const openMenuAt = (r, node) => {
    // it hangs below its row, or above it when the room below the row is too short for it and there is more above
    const body = node.closest('.fx-panes__body')?.getBoundingClientRect();
    const row = node.closest('.fx-panes__row')?.getBoundingClientRect();
    const needs = row ? (r.menu?.length ?? 1) * Math.min(row.height, node.closest('.fx-panes__rows')?.querySelector('.fx-panes__open')?.getBoundingClientRect().height ?? row.height) : 0;
    const below = body && row ? body.bottom - row.bottom : 0; const above = body && row ? row.top - body.top : 0;
    rowMenu = { app, id: r.id, up: Boolean(body && row && below < needs && above > below), sub: '' }; focusNext = `${at('row', r.id)}/menu:${r.menu?.[0]?.id ?? 'open'}`; paint(); };
  const ticks = list.selection;

  const rowTick = (r) => {
    const address = `${at('row', r.id)}/check:tick`;
    const command = cmd('select');
    const box = el('input', 'fx-check', { type: 'checkbox', 'aria-label': `Tick rule ${r.number}, ${r.title}`, 'data-axf-target': address, 'data-axf-command': command?.id });
    box.checked = Boolean(r.ticked);
    box.disabled = !command;
    box.addEventListener('click', (e) => e.stopPropagation());
    if (command) box.addEventListener('change', () => { void run(command.id, { id: r.id, on: box.checked }); });
    return el('label', 'fx-panes__tick', { title: r.ticked ? 'Untick' : 'Tick to change it with others' }, box);
  };
  const rowSwitch = (r, where) => {
    const t = r.toggle;
    const address = where ?? `${at('row', r.id)}/switch:on`;
    const command = t ? cmd(t.command) : null;
    const waiting = armed === address;
    const input = el('input', 'fx-switch__input', { type: 'checkbox', role: 'switch', 'aria-label': t ? (waiting ? `${t.label}: press again` : `${t.label}${t.asks ? `. ${t.asks}` : ''}`) : `Rule ${r.number} is ${r.stateLabel}`, 'data-axf-target': address, 'data-axf-command': command?.id });
    input.checked = r.state === 'on';
    input.disabled = !command;
    input.addEventListener('click', (e) => e.stopPropagation());
    // the switch shows the state the shell says until it answers: a press that asks first leaves it as it is
    if (command) input.addEventListener('change', () => { input.checked = r.state === 'on'; pressItem(press(t, address)); });
    return el('label', `fx-switch fx-panes__switch${waiting ? ' is-armed' : ''}`, { title: t ? (waiting ? 'Press again to turn it off' : `${t.label}${t.asks ? `. ${t.asks}` : ''}`) : 'Nothing can be changed until the rules store is back' },
      input, el('span', 'fx-switch__track', { 'aria-hidden': 'true' }, el('span', 'fx-switch__thumb', {})));
  };
  const rowGrip = (r, node) => {
    if (!r.drag || !cmd('move')) return el('span', 'fx-panes__grip', { 'aria-hidden': 'true' });
    const command = cmd('move');
    const g = el('button', 'fx-iconbtn fx-panes__grip', { type: 'button', 'data-axf-target': `${at('row', r.id)}/handle:move`, 'data-axf-command': command.id, 'aria-roledescription': 'drag handle', 'aria-label': `Move rule ${r.number}, ${r.title}: drag it, or use the up and down arrow keys`, title: 'Drag to move it; the arrow keys move it one place' }, ...parts(icon('menu')));
    g.addEventListener('click', (e) => e.stopPropagation());
    g.addEventListener('keydown', (e) => {
      const to = { ArrowUp: r.number - 1, ArrowDown: r.number + 1, Home: 1, End: Number.MAX_SAFE_INTEGER }[e.key];
      if (to === undefined) return;
      e.preventDefault(); e.stopPropagation();
      if (to >= 1) void run(command.id, { id: r.id, to }, false, true);
    });
    g.addEventListener('pointerdown', (e) => dragRow(e, g, node, r.number, (to) => run(command.id, { id: r.id, to }, false, true)));
    return g;
  };
  const rowMore = (r) => {
    const address = `${at('row', r.id)}/button:menu`;
    const isOpen = rowMenu?.app === app && rowMenu.id === r.id;
    const b = el('button', `fx-iconbtn fx-panes__more${isOpen ? ' is-active' : ''}`, { type: 'button', 'data-axf-target': address, 'data-axf-rowmenu-for': r.id, 'aria-haspopup': 'menu', 'aria-expanded': String(isOpen), 'aria-label': `More for rule ${r.number}, ${r.title}`, title: 'More: state, move, copy, delete' }, words('⋯', 'fx-panes__dots'));
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isOpen) { rowMenu = null; focusNext = address; paint(); return; }
      openMenuAt(r, b);
    });
    return b;
  };
  const rowNode = (r) => {
    const isOpen = waitDetail ? wait.id === r.id : rule && rule.id === r.id;
    const menuOpen = rowMenu?.app === app && rowMenu.id === r.id;
    const node = el('div', `fx-panes__row${isOpen ? ' is-open' : ''}${r.ticked ? ' is-ticked' : ''}${menuOpen ? ' is-menu' : ''}`, { role: 'listitem', 'data-axf-target': at('row', r.id), 'data-axf-row': r.id, 'aria-current': isOpen ? 'true' : undefined, ...(r.drag ? { 'data-axf-drag': r.drag.group, 'data-axf-place': String(r.drag.place) } : {}) });
    // (its name in the list, for the polish library: it comes in once and glides when it moves; the opened row keeps
    // its own accent bar and tint, which say "picked" here already)
    polishMarkRow(node, r.id);
    // a long name wraps here and may stop after three lines (a compact list); all of it shows on hover, and in full when it is opened
    const name = marked(r.title, marks, 'fx-panes__name fx-text amberx-wrap');
    name.setAttribute('data-lines', '3');
    const open = commandButton(cmd('show'), { id: r.id }, 'fx-panes__open', { address: `${at('row', r.id)}/button:open`, label: `Rule ${r.number}, ${r.title}, ${r.stateLabel}, ${r.checkedLabel}, last result: ${r.lastLabel}`, title: r.title, pressed: Boolean(isOpen) },
      words(String(r.number), 'fx-panes__num'),
      el('span', 'fx-panes__main', {}, name,
        // what a column that does not fit would have said, under the name
        el('span', 'fx-panes__meta', {}, words(r.stateLabel, 'fx-panes__m fx-panes__m--state'), words(r.applies, 'fx-panes__m fx-panes__m--applies'), words(r.checkedLabel, 'fx-panes__m fx-panes__m--checked'), words(r.lastLabel, 'fx-panes__m fx-panes__m--last')),
        ...(tall && r.says ? [marked(r.says, marks, 'fx-panes__says')] : []),
        // found outside its name: the words around the hit, and where they are
        ...(r.match ? [el('span', 'fx-panes__hit', {}, `${r.match.where}: `, marked(r.match.snippet, marks, ''))] : [])));
    open.setAttribute('data-fx-row', '');
    node.append(rowTick(r), rowGrip(r, node), open,
      words(r.applies, 'fx-panes__cell fx-panes__cell--applies'),
      el('span', 'fx-panes__cell fx-panes__cell--state', {}, el('span', 'fx-panes__state', { 'data-state': r.state }, r.stateLabel)),
      el('span', 'fx-panes__cell fx-panes__cell--checked', { 'data-checked': r.checked ? 'yes' : 'no' }, r.checkedLabel),
      el('span', 'fx-panes__cell fx-panes__cell--last', { 'data-result': r.last ?? 'none', title: r.lastBuild ? `Build ${r.lastBuild}${r.lastAt ? `, ${new Date(r.lastAt).toLocaleString()}` : ''}` : undefined },
        words(r.lastLabel, 'fx-panes__result'), ...(r.lastAt ? [words(when(r.lastAt), 'fx-panes__when')] : [])),
      rowSwitch(r), rowMore(r));
    // right-click, the menu key, and a hold-down all open the same menu as the ⋯ button
    node.addEventListener('contextmenu', (e) => {
      e.preventDefault(); e.stopPropagation();
      openMenuAt(r, node);
    });
    let hold = 0; let x0 = 0; let y0 = 0;
    node.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch' || e.target.closest?.('input, .fx-panes__grip, [data-axf-rowmenu]')) return;
      x0 = e.clientX; y0 = e.clientY;
      clearTimeout(hold);
      hold = setTimeout(() => { swallowUntil = Date.now() + 800; openMenuAt(r, node); }, 500);
    });
    node.addEventListener('pointermove', (e) => { if (Math.hypot(e.clientX - x0, e.clientY - y0) > 10) clearTimeout(hold); });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) node.addEventListener(ev, () => clearTimeout(hold));
    if (menuOpen) {
      // a row that is a piece of the app's own screen (amberx-edit@1) keeps its menu, with Edit this at the end
      const piece = rowPieces.get(r.id);
      const more = piece ? editThis(app, piece, `this row`).map((x) => ({ ...x, shell: true })) : [];
      node.append(drawRowMenu({ ...r, menu: [...(r.menu ?? []), ...more] }, at('row', r.id), (id) => (id.startsWith('amberx.') ? commands.get(id) : cmd(id)), (it, address) => (it.shell ? { address, command: it.command, args: it.args } : press(it, address))));
    }
    return node;
  };
  // the header names the columns (each cell also says what it is to a screen reader); its tick ticks every row shown
  const head0 = () => {
    const T0 = list.tickAll;
    const command = T0 ? cmd(T0.command) : null;
    const box = el('input', 'fx-check', { type: 'checkbox', 'aria-label': T0?.label ?? 'Tick all', 'data-axf-target': at('check', 'tick-all'), 'data-axf-command': command?.id });
    box.checked = Boolean(T0?.on);
    box.indeterminate = Boolean(T0?.some);
    box.disabled = !command;
    box.addEventListener('click', (e) => e.stopPropagation());
    if (command) box.addEventListener('change', () => { void run(command.id, {}); });
    const label = (text, cls) => el('span', `fx-panes__cell ${cls}`, { 'aria-hidden': 'true' }, text);
    return el('div', 'fx-panes__row fx-panes__row--head', {},
      el('label', 'fx-panes__tick', { title: T0?.label }, box), el('span', 'fx-panes__grip', { 'aria-hidden': 'true' }),
      el('span', 'fx-panes__open', { 'aria-hidden': 'true' }, el('span', 'fx-panes__num', {}, 'No.'), el('span', 'fx-panes__main', {}, 'Name')),
      label('Applies to', 'fx-panes__cell--applies'), label('State', 'fx-panes__cell--state'), label('Checked', 'fx-panes__cell--checked'), label('Last result', 'fx-panes__cell--last'),
      label('On', 'fx-panes__cell--on'), el('span', 'fx-panes__more', { 'aria-hidden': 'true' }));
  };
  // ticked rows: what can be done with them together, each press with how many rules it would really change
  const bulk = () => {
    const button = (a) => {
      const address = at('button', `ticked-${a.id}`);
      const command = cmd(`selected.${a.id}`);
      const waiting = armed === address;
      const b = el('button', `fx-btn fx-btn--sm${waiting ? ' is-active' : ''}`, { type: 'button', 'data-axf-target': address, 'data-axf-command': command?.id, 'aria-pressed': a.confirm ? String(waiting) : undefined,
        'aria-label': waiting ? `${a.label}: press again` : `${a.label}: changes ${a.touches} of the ${ticks.count} ticked`, title: a.touches ? `Changes ${a.touches} of the ${ticks.count} ticked${a.asks ? `. ${a.asks}` : ''}` : 'All of them already are' },
        words(waiting ? `${a.label}: press again` : a.label), words(String(a.touches), 'fx-panes__count'));
      b.disabled = !command || Boolean(a.disabled);
      b.addEventListener('click', (e) => { e.stopPropagation(); pressItem({ address, command: command.id, args: a.args ?? {}, confirm: a.confirm, say: true }); });
      return b;
    };
    return el('div', 'fx-panes__bulk', { role: 'toolbar', 'aria-label': 'Ticked rules', 'data-axf-toolbar': `${app}-ticked-rules`, 'data-axf-target': at('part', 'ticked') },
      el('span', 'fx-panes__bulkcount fx-text', { role: 'status' }, ticks.words),
      el('span', 'fx-panes__bulkacts', {}, ...ticks.actions.map(button)),
      commandButton(cmd('select.none'), {}, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', 'untick-all'), title: 'Untick every rule' }, words(ticks.none?.label ?? 'Untick all')));
  };
  // the list being asked for again (a filter, a view, a number): its rows as grey shapes on the same grid, as many
  // as were there, so the header, the tools and everything around stay where they are
  const loadingRow = (_, i) => polishOwnShape(el('div', 'fx-panes__row is-loading', { 'aria-hidden': 'true' },
    el('span', 'fx-panes__tick', {}, skel(0, 'dot')), el('span', 'fx-panes__grip', {}),
    el('span', 'fx-panes__open', {}, skel(6), el('span', 'fx-panes__main', {}, skel(3 + (i % 3)), ...(fit === 'wide' && !tall ? [] : [skel(2)]))),
    el('span', 'fx-panes__cell fx-panes__cell--applies', {}, skel(4)), el('span', 'fx-panes__cell fx-panes__cell--state', {}, skel(4)),
    el('span', 'fx-panes__cell fx-panes__cell--checked', {}, skel(4)), el('span', 'fx-panes__cell fx-panes__cell--last', {}, skel(5)),
    el('span', 'fx-panes__switch', {}, skel(0, 'pill')), el('span', 'fx-panes__more', {})));
  const loadingRows = () => el('div', `fx-panes__rows${tall ? ' is-tall' : ''}`, { role: 'list', 'aria-label': 'Rules, loading', 'aria-busy': 'true', 'data-fit': fit, 'data-axf-target': at('part', 'loading') },
    head0(), polishLoadingGroup(document, Array.from({ length: Math.min(14, Math.max(3, list.rows?.length || 8)) }, loadingRow), { label: 'the list', shown: true }));
  // nothing to list: what happened, and the press that is the way on (a new rule, the filters off, asking again)
  const emptyBlock = () => {
    const E0 = list.emptyState;
    if (!E0) return el('p', 'fx-empty', { role: 'status' }, list.empty ?? 'Nothing to show.');
    return polishState(stateBlock('empty', E0.title, E0.text, (E0.actions ?? []).map((a) => {
      const b = commandButton(cmd(a.command), a.args ?? {}, `fx-btn${a.primary ? ' fx-btn--primary' : ''}`, { address: at('button', `empty-${a.id}`), label: a.label, title: a.title ?? a.label }, words(a.label));
      if (a.focus) b.addEventListener('click', () => { focusNext = at('field', a.focus); }, true);
      return b;
    }), { address: at('part', 'empty') }));
  };
  // a long list: the first stretch of rows (and always as far as the opened rule), then the press that brings the next
  // stretch; it presses itself when it comes near the bottom of the list, and the new rows are added under the others
  const every = list.rows ?? [];
  const listKey = JSON.stringify(list.filter ?? {});
  const kept = rowsDrawn.get(app)?.key === listKey ? rowsDrawn.get(app).n : 0;
  const openAt = rule ? every.findIndex((r) => r.id === rule.id) : waitDetail && wait.id ? every.findIndex((r) => r.id === wait.id) : -1;
  let upto = Math.min(every.length, Math.max(ROWS_AT_ONCE, kept, openAt + 1));
  rowsDrawn.set(app, { key: listKey, n: upto });
  const moreRows = () => {
    const said = () => `Showing ${upto} of ${every.length}. Show more`;
    const b = el('button', 'fx-btn fx-btn--ghost fx-panes__morerows', { type: 'button', 'data-axf-target': at('button', 'more-rows'), title: 'Show the next rules of the list' }, words(said()));
    const grow = () => {
      const from = upto;
      upto = Math.min(every.length, from + ROWS_AT_ONCE);
      rowsDrawn.set(app, { key: listKey, n: upto });
      const next = every.slice(from, upto).map(rowNode);
      b.before(...next);
      if (upto >= every.length) { rowsWatch?.disconnect(); const had = document.activeElement === b; b.remove(); if (had) next[0]?.querySelector('.fx-panes__open')?.focus({ preventScroll: true }); return; }
      b.firstChild.textContent = said();
      // still near the bottom after the new rows (a fast scroll, a tall screen): looked at again, so the next stretch comes too
      if (rowsWatch && b.isConnected) { rowsWatch.unobserve(b); rowsWatch.observe(b); }
    };
    b.addEventListener('click', (e) => { e.stopPropagation(); grow(); });
    rowsWatch?.disconnect();
    rowsWatch = null;
    // watched against the list's own scrolling part, from one screenful before it comes into sight
    if (typeof IntersectionObserver === 'function') requestAnimationFrame(() => {
      const root = b.closest?.('.fx-panes__body');
      if (!root || !b.isConnected) return;
      rowsWatch?.disconnect();
      rowsWatch = new IntersectionObserver((seen) => { if (seen.some((x) => x.isIntersecting) && !dragging) grow(); }, { root, rootMargin: '100%' });
      rowsWatch.observe(b);
    });
    return b;
  };
  const rows = waitList ? loadingRows() : el('div', `fx-panes__rows${tall ? ' is-tall' : ''}`, { role: 'list', 'aria-label': upto < every.length ? `Rules, ${every.length}` : 'Rules', 'data-fit': fit, 'data-axf-polish-list': at('part', 'rows') }, head0(), ...every.slice(0, upto).map(rowNode), ...(upto < every.length ? [moreRows()] : []));
  const listPart = part('list', 'Rules', 0,
    head(`Rules${waitList ? ' · loading' : list.total === undefined ? '' : ` · ${list.shown ?? list.total} of ${list.total}`}`, 'h2', tools('List tools',
      // the last change can be taken back from here: it says what goes back
      list.undo && cmd(list.undo.command) ? (() => { const b = el('button', 'fx-btn fx-btn--ghost fx-btn--sm', { type: 'button', 'data-axf-target': at('button', 'undo'), 'data-axf-command': cmd(list.undo.command).id, title: list.undo.label, 'aria-label': list.undo.label }, words('Undo'));
        b.addEventListener('click', (e) => { e.stopPropagation(); void run(cmd(list.undo.command).id, list.undo.args ?? {}, false, true); }); return b; })() : null,
      // a new rule: the form opens where an opened rule would be (one started and not saved comes back)
      list.add && cmd(list.add.command) ? (() => {
        const b = commandButton(cmd(list.add.command), list.add.args ?? {}, `fx-btn fx-btn--sm${list.add.waiting ? '' : ' fx-btn--primary'}`, { address: at('button', 'new-rule'), label: list.add.label, title: list.add.title ?? list.add.label }, words(list.add.label));
        b.addEventListener('click', () => { focusNext = at('field', 'new-title'); }, true);
        return b;
      })() : null,
      heightTool, showFilters, foldList, L.mode === 'columns' && L.open && !L.detail.shown ? tool('layout.unfold', { part: 'rule' }, null, 'Show the opened rule', { address: 'unfold-rule', text: 'Show rule' }) : null)),
    ...(S && !searchOnSide ? [searchBox()] : []),
    // the filters in use stay in sight above the list: a chip each (a press takes that one off), and all off at once
    ...(list.chips?.length ? [el('div', 'fx-panes__chips', { role: 'group', 'aria-label': 'Filters in use', 'data-axf-target': at('part', 'chips') },
      ...list.chips.map((c) => commandButton(cmd('open'), c.args, 'fx-chip is-on', { address: at('chip', c.id), label: `${c.label}: take this filter off`, title: 'Take this filter off' }, words(c.label, 'fx-panes__chiptext'), ...parts(icon('x')))),
      ...(list.clear ? [commandButton(cmd('open'), list.clear.args, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', 'clear-filters'), label: 'Clear all filters', title: 'Take every filter off' }, words(list.clear.label))] : []))] : []),
    ...(list.notice ? [el('div', 'fx-panes__note', { role: 'status', 'data-axf-target': at('part', 'notice') }, words(list.notice, 'fx-panes__notesay fx-text fx-text--sm'),
      ...(list.retry && cmd(list.retry.command) ? [commandButton(cmd(list.retry.command), list.retry.args ?? {}, 'fx-btn fx-btn--sm', { address: at('button', 'store-retry'), label: list.retry.label, title: list.retry.title ?? list.retry.label }, words(list.retry.label))] : []))] : []),
    ...(ticks ? [bulk()] : []),
    el('div', 'fx-panes__body', {}, ...topIn, waitList || list.rows?.length ? rows : emptyBlock()));

  // ---- the opened rule, top to bottom: its name, state and switch; what it says; why; a good and a bad example; how
  // to fix it; what a build reads; its checks and how each did last; the builds that passed or broke it; who changed
  // what and when. Two versions side by side sit right under its name. Edited in place, the same parts are fields,
  // what a build will read follows the typing, and Save and Cancel stay under the part, always in sight.
  // axf-asset: page:rules.rule
  const D = waitDetail ? null : screen.rule ?? null;
  const E = D?.edit ?? null;
  // the new rule's form, where an opened rule would be (and, with it, a file being looked at before it is brought in)
  const A = waitDetail ? null : screen.adding ?? null;
  const NEW_FORM = 'new';
  if (editTyping?.app === app && !(E && editTyping.id === rule?.id) && !(A && editTyping.id === NEW_FORM)) editTyping = null;
  /** What a field shows: what is being typed wins over what the shell last heard, until the shell's answer is about something else. */
  const typedValue = (id, field, server) => {
    const t = editTyping?.app === app && editTyping.id === id ? editTyping : null;
    if (!t || !(field in t.values)) return server;
    if (t.waiting || t.flying || t.sent[field] === server || t.values[field] === server) return t.values[field];
    delete t.values[field];
    return server;
  };
  /** One side of a part that differs: the left side shows what went, the right side what is new; what stayed is plain on both. */
  const diffCell = (f, side) => {
    const node = el('div', 'fx-panes__cmpcell', { 'data-side': side });
    if (!f.parts) { node.append(f[side] ? el(side === 'a' ? 'del' : 'ins', `fx-diff fx-diff--${side === 'a' ? 'gone' : 'new'}`, {}, f[side]) : el('span', 'fx-panes__none', {}, 'Nothing')); return node; }
    const mine = f.parts.filter((x) => x.t === 'same' || x.t === (side === 'a' ? 'gone' : 'new'));
    if (!mine.some((x) => x.text.trim())) { node.append(el('span', 'fx-panes__none', {}, 'Nothing')); return node; }
    for (const x of mine) node.append(x.t === 'same' ? x.text : el(x.t === 'gone' ? 'del' : 'ins', `fx-diff fx-diff--${x.t}`, {}, x.text));
    return node;
  };
  const whenFull = (t) => { const d = new Date(t); return !t || Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };
  const time = (t) => (whenFull(t) ? el('time', 'fx-panes__when', { datetime: t }, whenFull(t)) : null);
  // a press that asks first (`confirm`): the first press says what it does and arms it, the second sends it
  const pressButton = (it, address, className, o = {}) => {
    const command = cmd(it.command);
    const waiting = armed === address;
    const text = o.text ?? it.label;
    const b = el('button', `${className}${waiting ? ' is-active' : ''}`, { type: 'button', 'data-axf-target': address, 'data-axf-command': command?.id, 'aria-pressed': it.confirm ? String(waiting) : undefined, 'aria-label': waiting ? `${it.label}: press again` : it.label, title: waiting ? 'Press again to go ahead' : o.title ?? it.label }, words(waiting ? `${text}: press again` : text));
    b.disabled = !command || Boolean(it.disabled);
    if (command) b.addEventListener('click', (e) => { e.stopPropagation(); if (o.focus) focusNext = o.focus; pressItem({ address, command: command.id, args: it.args ?? {}, confirm: it.confirm, say: o.say !== false }); });
    return b;
  };
  const sec = (id, label, ...nodes) => el('section', 'fx-panes__sec', { 'aria-label': label, 'data-axf-target': at('part', `rule-${id}`), 'data-part': id }, el('h4', 'fx-panes__sechead', {}, label), ...nodes.filter(Boolean));
  const prose = (text) => el('p', 'fx-panes__prose fx-text', {}, marked(text, marks, ''));
  const none = (text) => el('p', 'fx-panes__none', {}, text);
  const result = (key, label) => el('span', 'fx-panes__res', { 'data-result': key ?? 'none' }, label);
  const build = (x, address) => {
    if (!x.build) return null;
    if (!x.url) return words(`Build ${x.build}`, 'fx-panes__build');
    const a = el('a', 'fx-link fx-panes__build', { href: x.url, target: '_blank', rel: 'noopener noreferrer', 'data-axf-target': address, title: `Open build ${x.build}` }, `Build ${x.build}`);
    a.addEventListener('click', (e) => e.stopPropagation());
    return a;
  };
  // a long list shows its first few; "Show all" unfolds it (until the page goes)
  const folded = (key, items, draw, label) => {
    const max = 6;
    const open = unfoldedLists.has(`${app}/${key}`) || items.length <= max;
    const list = el('ol', 'fx-panes__events', { 'aria-label': label }, ...(open ? items : items.slice(0, max)).map(draw));
    if (items.length <= max) return [list];
    const b = el('button', 'fx-btn fx-btn--ghost fx-btn--sm', { type: 'button', 'data-axf-target': at('button', `rule-${key}-all`), 'aria-expanded': String(open) }, words(open ? 'Show fewer' : `Show all ${items.length}`));
    b.addEventListener('click', (e) => { e.stopPropagation(); if (open) unfoldedLists.delete(`${app}/${key}`); else unfoldedLists.add(`${app}/${key}`); paint(); });
    return [list, b];
  };

  // ---- a change that waits for his answer: what it is, what it would have stopped (each build with its link) or what
  // is no longer protected, then yes and no. Escape is no. Beside the rule it is about, else over the list.
  const Q = screen.question ?? null;
  // a build a rule on Watch would have stopped: the build (a link where it gave one) and when; under it the check and what it said
  const caughtRow = (x, address, named) => el('li', 'fx-panes__event', {},
    el('span', 'fx-panes__eventmain', {}, ...parts(named && x.number ? words(`Rule ${x.number}:`, 'fx-text') : null, build(x, address) ?? words('A build that gave no name', 'fx-panes__build'))),
    el('span', 'fx-panes__eventmeta', {}, ...parts(time(x.at))),
    ...(x.check || x.note ? [el('span', 'fx-panes__eventnote', {}, ...parts(x.check ? el('code', 'fx-panes__check', {}, x.check) : null, x.check && x.note ? ' ' : null, x.note || null))] : []));
  const askBlock = () => {
    const keep = pressButton(Q.keep, at('button', 'ask-keep'), 'fx-btn', { say: false, title: `${Q.keep.label} (Escape)` });
    const go = pressButton(Q.go, at('button', 'ask-go'), Q.tone === 'danger' ? 'fx-btn fx-btn--danger' : 'fx-btn fx-btn--primary');
    const several = (Q.ids?.length ?? 1) > 1;
    const node = el('section', 'fx-panes__ask', { role: 'group', 'aria-label': Q.title, 'data-tone': Q.tone, 'data-kind': Q.kind, 'data-axf-target': at('part', 'ask') },
      el('div', 'fx-panes__asksay', { role: 'alert' },
        el('strong', 'fx-panes__asktitle fx-text', {}, Q.title), ...(Q.id && Q.where !== 'rule' && Q.name ? [words(Q.name, 'fx-panes__askname fx-text')] : []),
        el('p', 'fx-panes__askwords fx-text', {}, Q.words)),
      ...(several && Q.protects?.length ? [el('ul', 'fx-panes__events', { 'aria-label': 'What is no longer protected' }, ...Q.protects.map((x) => el('li', 'fx-panes__event', {},
        el('span', 'fx-panes__eventmain', {}, words(`Rule ${x.number}, ${x.title}`, 'fx-text')), el('span', 'fx-panes__eventnote', {}, `Protects ${x.protects}.`))))] : []),
      ...(Q.caught?.length ? folded('ask-caught', Q.caught, (x) => caughtRow(x, at('link', `ask-build-${Q.caught.indexOf(x)}`), several), 'Builds it would have stopped, newest first') : []),
      el('div', 'fx-panes__askacts', {}, keep, go));
    node.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); keep.click(); } });
    // a question that just came up takes the keyboard, on its safe answer
    const key = `${app}/${Q.kind}/${Q.ids?.join(',')}`;
    if (askedFor !== key) { askedFor = key; focusNext = at('button', 'ask-keep'); }
    return node;
  };
  if (!Q && askedFor.startsWith(`${app}/`)) askedFor = '';
  if (Q && Q.where !== 'rule') listPart.querySelector(':scope > .fx-panes__body')?.before(askBlock());

  // ---- its name, state and switch: the state it is in as a word with its colour, since when and by whom, Undo right
  // after a change, the switch; then the three states, each with its word, its colour and a short line on what it
  // does (one tap puts the rule there); on Watch, what it would have stopped in the last builds, each with its link
  const stateLine = () => {
    const S0 = D.state;
    const upper = (t) => (t ? `${t[0].toUpperCase()}${t.slice(1)}` : '');
    const press = (id, args) => (e) => { e.stopPropagation(); void run(id, args, false, true); };
    const pick = el('div', 'fx-panes__states', { role: 'radiogroup', 'aria-label': 'State', 'data-axf-target': at('part', 'rule-state') },
      ...S0.options.map((o) => {
        const address = at('button', `rule-state-${o.id}`);
        const command = cmd(o.command);
        const b = el('button', `fx-panes__stateopt${o.on ? ' is-on' : ''}`, { type: 'button', role: 'radio', 'aria-checked': String(Boolean(o.on)), 'data-state': o.id, 'data-axf-target': address, 'data-axf-command': command?.id,
          'aria-label': `${o.label}: ${o.does}${o.on ? '. It is in this state now' : ''}${o.asks ? `. ${o.asks}` : ''}`, title: o.on ? `It is ${o.label} now` : o.asks ?? `${o.label}: ${o.does}` },
          el('span', 'fx-panes__state fx-panes__state--word', { 'data-state': o.id }, o.label), el('span', 'fx-panes__does', {}, `${upper(o.does)}.`));
        // the state it is in stays readable (not greyed): it is only not a press
        if (o.on) b.setAttribute('aria-disabled', 'true');
        else if (!command || o.disabled) b.disabled = true;
        else b.addEventListener('click', press(command.id, o.args));
        return b;
      }));
    const since = whenFull(S0.since?.at) ? el('span', 'fx-panes__since', {}, 'since ', time(S0.since.at), S0.since.by ? `, by ${S0.since.by}` : '') : null;
    const undo = S0.undo && cmd(S0.undo.command) ? (() => {
      const b = el('button', 'fx-btn fx-btn--sm', { type: 'button', 'data-axf-target': at('button', 'rule-state-undo'), 'data-axf-command': cmd(S0.undo.command).id, title: S0.undo.label, 'aria-label': S0.undo.label }, words('Undo'));
      b.addEventListener('click', press(cmd(S0.undo.command).id, S0.undo.args ?? {}));
      return b;
    })() : null;
    const W = S0.watching;
    return el('div', 'fx-panes__statepart', {},
      el('div', 'fx-panes__stateline', {},
        el('span', 'fx-panes__state fx-panes__state--word', { 'data-state': S0.value, role: 'status' }, S0.label), ...parts(since, undo),
        el('span', 'fx-panes__statepick', {}, rowSwitch({ ...rule, toggle: D.toggle }, at('switch', 'rule-on')))),
      pick,
      ...(Q && Q.where === 'rule' ? [askBlock()] : W ? [el('div', 'fx-panes__watching', { 'data-axf-target': at('part', 'rule-watching') },
        el('p', 'fx-panes__docmeta', { role: 'status' }, W.words),
        ...(W.caught.length ? folded('watch-caught', W.caught, (x) => caughtRow(x, at('link', `rule-watch-build-${W.caught.indexOf(x)}`), false), 'Builds it would have stopped, newest first') : []))] : []));
  };
  const docHead = () => el('header', 'fx-panes__dochead', {},
    el('div', 'fx-panes__docname', {},
      el('h3', 'fx-heading fx-heading--2', {}, marked(rule.title, marks, 'amberx-wrap')),
      ...(D.canEdit && cmd('edit') ? [(() => {
        const b = commandButton(cmd('edit'), { id: rule.id }, 'fx-btn fx-btn--sm', { address: at('button', 'rule-edit'), label: `Edit rule ${rule.number}`, title: 'Edit this rule here' }, words(D.draftWaiting ? 'Edit (changes not saved)' : 'Edit'));
        b.addEventListener('click', () => { focusNext = at('field', 'edit-text'); }, true);
        return b;
      })()] : [])),
    el('p', 'fx-panes__docmeta', {}, [`Applies to ${rule.applies}`, rule.checkedLabel, rule.kind === 'gate' ? 'Gate' : null, rule.owner === 'framework' ? null : `Owner: ${rule.owner}`, rule.differs ? 'Changed from its default' : null].filter(Boolean).join(' · ')),
    stateLine());

  // ---- two versions side by side, the differences marked; the older one can be restored from here
  const compareBlock = () => {
    const C = D.compare;
    const pick = (side, label) => {
      return deskPick({
        label, size: 'sm', className: 'fx-field__input', address: at('field', `compare-${side}`), command: cmd('compare')?.id, disabled: !cmd('compare'),
        options: C.versions.map((v) => ({ id: String(v.v), label: v.label })), value: String(C[side].v),
        onPick: (v) => { void run(cmd('compare').id, { ...C.pick.args, a: side === 'a' ? Number(v) : C.a.v, b: side === 'b' ? Number(v) : C.b.v }); },
      });
    };
    return el('section', 'fx-panes__cmp', { 'aria-label': 'Two versions side by side', 'data-axf-target': at('part', 'rule-compare') },
      el('div', 'fx-panes__cmphead', {}, el('h4', 'fx-panes__sechead', {}, 'Two versions side by side'),
        el('div', 'fx-panes__tools', { role: 'toolbar', 'aria-label': 'Comparison', 'data-axf-toolbar': `${app}-comparison` },
          ...C.restore.map((r0) => pressButton(r0, at('button', `compare-restore-${r0.v}`), 'fx-btn fx-btn--sm')),
          commandButton(cmd('compare.close'), {}, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', 'compare-close'), title: 'Close the comparison' }, words('Close')))),
      el('p', 'fx-panes__docmeta', { role: 'status' }, C.words),
      el('div', 'fx-panes__cmpgrid', {},
        el('div', 'fx-panes__cmpside', {}, words('Older', 'fx-panes__label'), pick('a', 'The older version')),
        el('div', 'fx-panes__cmpside', {}, words('Newer', 'fx-panes__label'), pick('b', 'The newer version')),
        ...C.fields.flatMap((f) => [el('h5', 'fx-panes__cmplabel', {}, f.label), diffCell(f, 'a'), diffCell(f, 'b')])),
      ...(C.fields.length && C.same > 0 ? [el('p', 'fx-panes__none', {}, 'Everything else is the same in both.')] : []));
  };

  // ---- reading it
  const reading = () => {
    const part = (id) => D.sections.find((x) => x.id === id);
    const text = (id) => { const p0 = part(id); return sec(id, p0.label, p0.text ? prose(p0.text) : none(p0.empty)); };
    const T1 = D.timeline;
    return [
      ...(D.warnings?.length ? [el('ul', 'fx-panes__warn', { 'aria-label': 'Warnings' }, ...D.warnings.map((w0) => el('li', 'fx-text fx-text--sm', {}, `Careful: ${w0.words}.`)))] : []),
      text('text'), text('why'),
      el('div', 'fx-panes__pair', {}, text('good'), text('bad')),
      text('fix'),
      sec('reads', 'What a build reads', el('p', 'fx-panes__reads', {}, D.reads), el('p', 'fx-panes__none', {}, D.readsNote)),
      sec('checks', 'Checks', D.checks.length
        ? el('ul', 'fx-panes__events', {}, ...D.checks.map((c, i) => el('li', 'fx-panes__event', {},
          el('span', 'fx-panes__eventmain', {}, el('code', 'fx-panes__check', {}, c.id), result(c.last, c.lastLabel)),
          el('span', 'fx-panes__eventmeta', {}, ...parts(build(c, at('link', `rule-check-${i}`)), time(c.at))))))
        : none(D.checksNote)),
      sec('builds', 'Builds', ...(T1.items.length ? [
        el('p', 'fx-panes__docmeta', {}, `${T1.words}${T1.total > T1.items.length ? ` The last ${T1.items.length} are listed.` : ''}`),
        ...folded('builds', T1.items, (x) => el('li', 'fx-panes__event', {},
          el('span', 'fx-panes__eventmain', {}, result(x.result, x.label), ...parts(build(x, at('link', `rule-build-${x.n}`)))),
          el('span', 'fx-panes__eventmeta', {}, ...parts(x.check ? el('code', 'fx-panes__check', {}, x.check) : null, time(x.at))),
          ...(x.note ? [el('span', 'fx-panes__eventnote', {}, x.note)] : [])), 'Builds, newest first'),
      ] : [none(T1.empty)])),
      sec('changes', 'Who changed what', ...(!D.changes.length ? [none(D.changesEmpty)] : folded('changes', D.changes, (v) => el('li', 'fx-panes__event', { 'aria-current': v.current ? 'true' : undefined },
        el('span', 'fx-panes__eventmain', {}, words(v.words, 'fx-text'), ...(v.current ? [words('Now', 'fx-panes__now')] : [])),
        el('span', 'fx-panes__eventmeta', {}, words(`Version ${v.v}`, 'fx-panes__when'), ...parts(time(v.at))),
        ...(v.compare || v.compareNow || v.restore ? [el('span', 'fx-panes__eventacts', {},
          ...(v.compare ? [commandButton(cmd(v.compare.command), v.compare.args, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', `version-${v.v}-compare`), label: v.compare.label, title: v.compare.label }, words('What changed'))] : []),
          ...(v.compareNow ? [commandButton(cmd(v.compareNow.command), v.compareNow.args, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', `version-${v.v}-compare-now`), label: v.compareNow.label, title: v.compareNow.label }, words('Compare with now'))] : []),
          ...(v.restore ? [pressButton(v.restore, at('button', `version-${v.v}-restore`), 'fx-btn fx-btn--ghost fx-btn--sm', { text: 'Restore' })] : []))] : [])), 'Versions, newest first'))),
    ];
  };

  // ---- editing it in place
  let saveButton = null;
  const editing = () => {
    const values = Object.fromEntries(['title', 'text', 'why', 'good', 'bad', 'fix'].map((k) => [k, typedValue(rule.id, k, E.fields[k] ?? '')]));
    // what a build will read follows the typing at once (the shell says the same a moment later)
    const readsOf = () => `${values.title.trim()}: ${values.text}`;
    const preview = el('p', 'fx-panes__reads', { 'aria-live': 'polite' }, readsOf());
    const field = (id, label, hint, o = {}) => {
      const fid = `axf-rule-${app}-${id}`;
      // the shared text field: the name is one value that wraps (Enter saves); the rule's text, why, good, bad and fix
      // are multi-line boxes that grow with the text (Enter is a new line, Ctrl or the command key with Enter saves)
      const input = deskField({ kind: o.single ? 'text' : 'lines', id: fid, className: o.single ? 'fx-input fx-field__input' : 'fx-input fx-field__input fx-panes__area', address: at('field', `edit-${id}`), command: cmd('edit.type')?.id, describedBy: `${fid}-hint`, max: o.max, value: values[id], disabled: !cmd('edit.type'), enterHint: o.single ? 'done' : undefined, onEnter: () => { if (saveButton && !saveButton.disabled) saveButton.click(); } });
      input.addEventListener('click', (e) => e.stopPropagation());
      input.addEventListener('input', () => {
        values[id] = input.value;
        typeEdit(app, rule.id, id, input.value);
        if (id === 'title' || id === 'text') preview.textContent = readsOf();
        if (saveButton) saveButton.disabled = !cmd('edit.save') || !values.title.trim() || !values.text.trim();
      });
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') { e.preventDefault(); document.querySelector(`[data-axf-screen="${app}"] [data-axf-edit-cancel]`)?.click(); }
      });
      return el('div', 'fx-field', {}, el('label', 'fx-field__label', { for: fid }, label), input, el('p', 'fx-field__hint', { id: `${fid}-hint` }, hint));
    };
    const part = (id) => { const p0 = D.sections.find((x) => x.id === id); return field(id, p0.label, p0.hint, { lines: p0.lines, max: E.limits.text }); };
    return [
      ...(E.stale ? [el('p', 'fx-panes__warn fx-text fx-text--sm', { role: 'status' }, E.stale)] : []),
      el('div', 'fx-panes__editmain', {},
        el('div', 'fx-panes__editfields', {}, field('title', 'Name', 'Short, and said the same way everywhere.', { single: true, max: E.limits.title }), part('text')),
        el('aside', 'fx-panes__preview', { 'aria-label': 'What a build will read', 'data-axf-target': at('part', 'rule-preview') },
          el('h4', 'fx-panes__sechead', {}, 'What a build will read'), preview, el('p', 'fx-panes__none', {}, D.readsNote))),
      el('div', 'fx-field', { role: 'group', 'aria-label': 'Applies to' }, el('span', 'fx-field__label', {}, 'Applies to'),
        el('div', 'fx-panes__scopes', {}, ...E.scopes.map((sc) => commandButton(cmd(sc.command), sc.args, `fx-chip${sc.on ? ' is-on' : ''}`, { address: at('chip', `edit-scope-${sc.id}`), label: `${sc.label}${sc.on ? ', on' : ''}`, title: sc.on ? `Take ${sc.label.toLowerCase()} off` : `Add ${sc.label.toLowerCase()}`, pressed: Boolean(sc.on) }, words(sc.label, 'fx-panes__chiptext'))))),
      part('why'),
      el('div', 'fx-panes__pair', {}, part('good'), part('bad')),
      part('fix'),
    ];
  };
  // Save and Cancel, always in sight under the part; asked to go somewhere else with changes not saved, the question is here
  const editBar = () => {
    const Lv = E.leaving;
    const say = Lv ? Lv.words : E.problems[0] ?? E.words;
    const buttons = Lv
      ? [pressButton(Lv.stay, at('button', 'edit-stay'), 'fx-btn fx-btn--ghost', { say: false }), pressButton(Lv.discard, at('button', 'edit-discard'), 'fx-btn'), pressButton(Lv.save, at('button', 'edit-save'), 'fx-btn fx-btn--primary')]
      : [pressButton(E.cancel, at('button', 'edit-cancel'), 'fx-btn', { focus: at('button', 'rule-edit'), title: 'Stop editing (Escape)' }), pressButton(E.save, at('button', 'edit-save'), 'fx-btn fx-btn--primary', { focus: at('button', 'rule-edit'), title: 'Save the changes (Ctrl + Enter)' })];
    // Escape in a field is the first of them: Cancel, or Keep editing
    buttons[0].setAttribute('data-axf-edit-cancel', '');
    saveButton = buttons[buttons.length - 1];
    // a key typed since the shell last answered may already have made it worth saving
    if (!Lv && editTyping?.app === app && (editTyping.waiting || editTyping.flying)) saveButton.disabled = !cmd('edit.save');
    return el('div', 'fx-panes__editbar', { role: 'toolbar', 'aria-label': 'Save or cancel', 'data-axf-toolbar': `${app}-rule-edit`, 'data-axf-target': at('part', 'rule-edit-bar'), 'data-leaving': Lv ? '' : undefined },
      el('span', 'fx-panes__editsay fx-text fx-text--sm', { role: Lv ? 'alert' : 'status', 'data-problem': !Lv && E.problems.length ? '' : undefined }, say),
      el('span', 'fx-panes__editacts', {}, ...buttons));
  };

  // ---- adding a rule: one short form (its name, what it says, why, what it applies to, the state it starts in), what
  // a build will read beside it as it is typed, and under it what it runs into (a rule that says the same or the
  // opposite, a parked plan that goes against it), each with its link. Save and Discard stay under the part. Import
  // and Export are in its tools; a picked file is shown here first: what it would add and change, then yes or no.
  // axf-asset: page:rules.new
  const addForm = () => {
    const values = Object.fromEntries(A.parts.map((p0) => [p0.id, typedValue(NEW_FORM, p0.id, A.fields[p0.id] ?? '')]));
    const readsOf = () => `${values.title.trim()}: ${values.text}`;
    const preview = el('p', 'fx-panes__reads', { 'aria-live': 'polite' }, readsOf());
    const field = (p0) => {
      const fid = `axf-rule-${app}-new-${p0.id}`;
      // the shared text field: a one-line part (the name) is one value that wraps, Enter saves; the others are
      // multi-line boxes that grow with the text (Ctrl or the command key with Enter saves)
      const one = p0.lines === 1;
      const input = deskField({ kind: one ? 'text' : 'lines', id: fid, className: one ? 'fx-input fx-field__input' : 'fx-input fx-field__input fx-panes__area', address: at('field', `new-${p0.id}`), command: cmd(A.type.command)?.id, describedBy: `${fid}-hint`, max: p0.max, value: values[p0.id], disabled: !cmd(A.type.command), enterHint: one ? 'done' : undefined, onEnter: () => { if (saveButton && !saveButton.disabled) saveButton.click(); } });
      input.addEventListener('click', (e) => e.stopPropagation());
      input.addEventListener('input', () => {
        values[p0.id] = input.value;
        typeEdit(app, NEW_FORM, p0.id, input.value, A.type.command);
        if (p0.id === 'title' || p0.id === 'text') preview.textContent = readsOf();
        if (saveButton) saveButton.disabled = !cmd(A.save.command) || !values.title.trim() || !values.text.trim();
      });
      input.addEventListener('keydown', (e) => e.stopPropagation());
      return el('div', 'fx-field', {}, el('label', 'fx-field__label', { for: fid }, p0.label), input, el('p', 'fx-field__hint', { id: `${fid}-hint` }, p0.hint));
    };
    const byId = (id) => A.parts.find((p0) => p0.id === id);
    const upper = (t) => (t ? `${t[0].toUpperCase()}${t.slice(1)}` : '');
    // the state it starts in: the three states as in an opened rule, each with its word, its colour and what it does
    const starts = el('div', 'fx-panes__states', { role: 'radiogroup', 'aria-label': 'It starts', 'data-axf-target': at('part', 'new-state') },
      ...A.states.map((o) => {
        const command = cmd(o.command);
        const b = el('button', `fx-panes__stateopt${o.on ? ' is-on' : ''}`, { type: 'button', role: 'radio', 'aria-checked': String(Boolean(o.on)), 'data-state': o.id, 'data-axf-target': at('button', `new-state-${o.id}`), 'data-axf-command': command?.id,
          'aria-label': `${o.label}: ${o.does}${o.on ? '. It starts in this state' : ''}`, title: o.on ? `It starts ${o.label}` : `Start it ${o.label}: ${o.does}` },
          el('span', 'fx-panes__state fx-panes__state--word', { 'data-state': o.id }, o.label), el('span', 'fx-panes__does', {}, `${upper(o.does)}.`));
        if (o.on) b.setAttribute('aria-disabled', 'true');
        else if (!command) b.disabled = true;
        else b.addEventListener('click', (e) => { e.stopPropagation(); focusNext = at('button', `new-state-${o.id}`); void run(command.id, o.args); });
        return b;
      }));
    // what it runs into, as it is typed: the words, what the other one says, and the press (or link) that opens it
    const warning = (w0) => el('li', 'fx-panes__event', { 'data-kind': w0.kind },
      el('span', 'fx-panes__eventmain', {}, words(w0.words, 'fx-text fx-text--strong')),
      ...(w0.detail ? [el('span', 'fx-panes__eventnote', {}, w0.detail)] : []),
      ...(w0.link ? [el('span', 'fx-panes__eventacts', {}, w0.link.url
        ? (() => { const a = el('a', 'fx-link fx-text fx-text--sm', { href: w0.link.url, target: '_blank', rel: 'noopener noreferrer', 'data-axf-target': at('link', `new-warning-${w0.id}`), title: w0.link.label }, 'Open the plan'); a.addEventListener('click', (e) => e.stopPropagation()); return a; })()
        : commandButton(cmd(w0.link.command), w0.link.args, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', `new-warning-${w0.id}`), label: w0.link.label, title: `${w0.link.label}. What you typed is kept` }, words(w0.link.label)))] : []));
    return [
      el('header', 'fx-panes__dochead', {}, el('p', 'fx-panes__docmeta', {}, A.spoken ? 'This is what was heard. Change anything, then save it. Nothing changes for a build until it is saved.' : 'Nothing changes for a build until it is saved.')),
      el('div', 'fx-panes__editmain', {},
        el('div', 'fx-panes__editfields', {}, field(byId('title')), field(byId('text'))),
        el('aside', 'fx-panes__preview', { 'aria-label': 'What a build will read', 'data-axf-target': at('part', 'new-preview') },
          el('h4', 'fx-panes__sechead', {}, 'What a build will read'), preview, el('p', 'fx-panes__none', {}, A.readsNote))),
      field(byId('why')),
      el('div', 'fx-field', { role: 'group', 'aria-label': 'Applies to' }, el('span', 'fx-field__label', {}, 'Applies to'),
        el('div', 'fx-panes__scopes', {}, ...A.scopes.map((sc) => {
          const b = commandButton(cmd(sc.command), sc.args, `fx-chip${sc.on ? ' is-on' : ''}`, { address: at('chip', `new-scope-${sc.id}`), label: `${sc.label}${sc.on ? ', on' : ''}`, title: sc.on ? `Take ${sc.label.toLowerCase()} off` : `Add ${sc.label.toLowerCase()}`, pressed: Boolean(sc.on) }, words(sc.label, 'fx-panes__chiptext'));
          b.addEventListener('click', () => { focusNext = at('chip', `new-scope-${sc.id}`); }, true);
          return b;
        }))),
      el('div', 'fx-field', {}, el('span', 'fx-field__label', {}, 'It starts'), starts),
      sec('new-warnings', 'Before you save', ...(A.warnings.length
        ? [el('ul', 'fx-panes__warn fx-panes__events', { 'aria-label': 'What it runs into', 'aria-live': 'polite' }, ...A.warnings.map(warning)), none(A.warningsNote)]
        : [el('p', 'fx-panes__none', { role: 'status' }, A.warningsNote)])),
      none(A.later),
    ];
  };
  const addBar = () => {
    const typedNow = editTyping?.app === app && editTyping.id === NEW_FORM && (editTyping.waiting || editTyping.flying);
    const cancel = pressButton(A.cancel, at('button', 'new-discard'), 'fx-btn', { say: Boolean(A.cancel.confirm), focus: at('button', 'new-rule') });
    saveButton = pressButton(A.save, at('button', 'new-save'), 'fx-btn fx-btn--primary', { title: 'Save the rule (Ctrl + Enter)' });
    // a key typed since the shell last answered may already have made it worth saving
    if (typedNow) saveButton.disabled = !cmd(A.save.command);
    return el('div', 'fx-panes__editbar', { role: 'toolbar', 'aria-label': 'Save or discard the new rule', 'data-axf-toolbar': `${app}-new-rule`, 'data-axf-target': at('part', 'new-bar') },
      el('span', 'fx-panes__editsay fx-text fx-text--sm', { role: 'status', 'data-problem': A.typed && A.problems.length ? '' : undefined }, A.words),
      el('span', 'fx-panes__editacts', {}, cancel, saveButton));
  };
  // a file being looked at: what is wrong with it, the rules it would add, the rules it would change (now beside what
  // the file says, the differences marked); nothing is brought in before the yes under it
  const importLook = (I) => [
    el('header', 'fx-panes__dochead', {}, el('h3', 'fx-heading fx-heading--2', {}, I.name), el('p', 'fx-panes__docmeta', { role: 'status' }, I.words)),
    ...(I.problems.length ? [sec('import-problems', 'What is wrong with it', el('ul', 'fx-panes__warn', { 'aria-label': 'What is wrong with this file' }, ...I.problems.slice(0, 20).map((x) => el('li', 'fx-text fx-text--sm', {}, x))),
      ...(I.problems.length > 20 ? [none(`And ${I.problems.length - 20} more.`)] : []), none('Pick a file that Export made, or put these right in the file and pick it again.'))] : []),
    ...(I.add.length ? [sec('import-add', `New: ${I.add.length}`, ...folded('import-add', I.add, (x) => el('li', 'fx-panes__event', {},
      el('span', 'fx-panes__eventmain', {}, words(x.title, 'fx-text fx-text--strong')),
      el('span', 'fx-panes__eventmeta', {}, words(`${x.stateLabel} · ${x.applies}`, 'fx-panes__when')),
      el('span', 'fx-panes__eventnote', {}, x.text)), 'Rules it would add'))] : []),
    ...(I.change.length ? [sec('import-change', `Changed: ${I.change.length}`, ...folded('import-change', I.change, (c) => el('li', 'fx-panes__event', {},
      el('span', 'fx-panes__eventmain', {}, words(c.number ? `Rule ${c.number}, ${c.title}` : c.title, 'fx-text fx-text--strong')),
      el('span', 'fx-panes__eventmeta', {}, words(c.what, 'fx-panes__when')),
      el('div', 'fx-panes__eventnote fx-panes__cmpgrid', {},
        el('div', 'fx-panes__cmpside', {}, words('Now', 'fx-panes__label')), el('div', 'fx-panes__cmpside', {}, words('In the file', 'fx-panes__label')),
        ...c.fields.flatMap((f) => [el('h5', 'fx-panes__cmplabel', {}, f.label), diffCell(f, 'a'), diffCell(f, 'b')])),
      ...(c.link ? [el('span', 'fx-panes__eventacts', {}, commandButton(cmd(c.link.command), c.link.args, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', `import-open-${c.id}`), label: c.link.label, title: `${c.link.label}. The file stays picked` }, words(c.link.label)))] : [])), 'Rules it would change'))] : []),
    ...(I.same && (I.add.length || I.change.length) ? [none(`${I.same} ${I.same === 1 ? 'rule is' : 'rules are'} the same in the file and here.`)] : []),
  ];
  const importBar = (I) => el('div', 'fx-panes__editbar', { role: 'toolbar', 'aria-label': 'Bring the file in, or not', 'data-axf-toolbar': `${app}-import`, 'data-axf-target': at('part', 'import-bar') },
    el('span', 'fx-panes__editsay fx-text fx-text--sm', { 'data-problem': I.problems.length ? '' : undefined }, I.problems.length ? 'This file cannot be brought in.' : I.apply.disabled ? 'Nothing would change.' : 'Nothing has changed yet.'),
    el('span', 'fx-panes__editacts', {},
      pressButton(I.cancel, at('button', 'import-cancel'), 'fx-btn', { say: false }),
      pressButton(I.apply, at('button', 'import-apply'), 'fx-btn fx-btn--primary')));
  const fileTool = (action, id, title, press) => {
    const command = cmd(action.command);
    const b = el('button', 'fx-btn fx-btn--ghost fx-btn--sm', { type: 'button', 'data-axf-target': at('button', id), 'data-axf-command': command?.id, title, 'aria-label': title }, words(action.label));
    b.disabled = !command;
    if (command) b.addEventListener('click', (e) => { e.stopPropagation(); press({ ...action, command: command.id }); });
    return b;
  };
  const addPart = () => {
    const I = A.importing;
    const title = I ? 'Import rules' : 'New rule';
    const node = part('detail', title, L.mode === 'columns' ? L.detail.width : 0,
      head(title, 'h2', tools('New rule tools',
        fileTool(A.file.import, 'import', 'Import rules from a file: you are shown what it would change first', pickFile),
        fileTool(A.file.export, 'export', 'Export every rule as a file', (a) => { void saveFile(a); }),
        L.mode === 'pages' ? null : (L.list.shown ? null : tool('layout.unfold', { part: 'list' }, null, 'Bring the list back', { address: 'unfold-list', text: 'Show list' })),
        L.mode === 'pages' ? null : tool('layout.fold', { part: 'rule' }, null, 'Fold the new rule away', { address: 'fold-rule', text: 'Fold' }),
        L.mode === 'pages' ? null : tool('back', {}, 'x', I ? 'Close' : 'Close the new rule: what is typed is kept'))),
      el('div', 'fx-panes__body', {}, el('article', 'fx-panes__doc is-editing', { 'data-axf-asset': 'page:rules.new', 'data-new': I ? 'import' : 'form' }, ...(I ? importLook(I) : addForm()))),
      I ? importBar(I) : addBar());
    node.setAttribute('data-axf-item', I ? 'import' : 'new');
    return node;
  };

  const stepButton = (st, id, text) => (cmd('show') ? (() => {
    const b = commandButton(st ? cmd('show') : null, st?.args ?? {}, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', `rule-${id}`), label: st?.label ?? `No ${id} rule in this list`, title: st?.label ?? `No ${id} rule in this list` }, words(text));
    return b;
  })() : null);
  // a rule on its way: its part where it will be and as wide as it will be, its name, states and parts as grey shapes
  const loadingDetail = () => {
    const node = part('detail', 'Rule, loading', L.mode === 'columns' ? L.detail.width : 0,
      head('Rule', 'h2', tools('Rule tools', L.mode === 'pages' ? null : tool('back', {}, 'x', 'Close the rule'))),
      el('div', 'fx-panes__body', { 'aria-busy': 'true' }, el('article', 'fx-panes__doc is-loading', { 'data-axf-asset': 'page:rules.rule', 'data-axf-target': at('part', 'rule-loading') },
        el('p', 'fx-panes__docmeta', { role: 'status' }, 'Opening the rule.'),
        el('header', 'fx-panes__dochead', {}, skel(5, 'title'), skel(3)),
        el('div', 'fx-panes__states', { 'aria-hidden': 'true' }, skel(6, 'block'), skel(6, 'block'), skel(6, 'block')),
        ...[[6, 6, 4], [6, 3], [5, 2], [6, 5, 3]].map((ws) => el('div', 'fx-panes__skelsec', { 'aria-hidden': 'true' }, skel(1), ...ws.map((n) => skel(n)))))));
    node.setAttribute('data-axf-item', 'loading');
    return node;
  };
  const detailPart = () => {
    if (waitDetail) return loadingDetail();
    if (A) return addPart();
    const node = part('detail', rule ? `Rule ${rule.number}` : 'Rule', L.mode === 'columns' ? L.detail.width : 0,
      head(rule ? `Rule ${rule.number}${D.step?.of > 1 ? ` · ${D.step.words}` : ''}` : 'Rule', 'h2', tools('Rule tools',
        rule ? stepButton(D.step?.previous, 'previous', 'Previous') : null,
        rule ? stepButton(D.step?.next, 'next', 'Next') : null,
        L.mode === 'pages' ? null : (L.list.shown ? null : tool('layout.unfold', { part: 'list' }, null, 'Bring the list back', { address: 'unfold-list', text: 'Show list' })),
        L.mode === 'pages' ? null : tool('layout.fold', { part: 'rule' }, null, 'Fold the opened rule away', { address: 'fold-rule', text: 'Fold' }),
        L.mode === 'pages' ? null : tool('back', {}, 'x', 'Close the rule'))),
      el('div', 'fx-panes__body', {}, rule ? el('article', `fx-panes__doc${E ? ' is-editing' : ''}`, { 'data-axf-asset': 'page:rules.rule' },
        ...(D.notice ? [el('p', 'fx-panes__note fx-text fx-text--sm fx-muted', { role: 'status' }, D.notice)] : []),
        ...(E ? [el('header', 'fx-panes__dochead', {}, el('p', 'fx-panes__docmeta', {}, `Editing rule ${rule.number}. Nothing changes for a build until it is saved.`), stateLine()), ...editing()]
          : [docHead(), ...(D.compare ? [compareBlock()] : []), ...reading()]))
        : el('p', 'fx-empty', {}, 'Pick a rule in the list to read it here.')),
      ...(E ? [editBar()] : []));
    if (rule) node.setAttribute('data-axf-item', `${rule.id}${E ? '/edit' : ''}`);
    return node;
  };

  // ---- a splitter: drag (the width under the finger, sent when let go) or arrow keys (a step)
  const splitter = (name, label) => {
    const p = name === 'side' ? 'filters' : 'rule';
    const info = L[name];
    const s = el('div', 'fx-splitter', { role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': label, 'aria-valuenow': String(info.width), 'aria-valuemin': String(info.min), 'aria-valuemax': String(info.max), 'data-axf-target': at('splitter', name) });
    // the filters grow to the right, the opened rule to the left
    const sign = name === 'side' ? 1 : -1;
    s.addEventListener('keydown', (e) => {
      const grow = e.key === 'ArrowRight' ? sign : e.key === 'ArrowLeft' ? -sign : 0;
      if (!grow) return;
      e.preventDefault();
      void run(`${app}.layout.${grow > 0 ? 'wider' : 'narrower'}`, { part: p });
    });
    s.addEventListener('pointerdown', (e) => {
      const target = s.parentElement?.querySelector(`[data-axf-pane="${name}"]`);
      if (!target) return;
      e.preventDefault();
      s.setPointerCapture(e.pointerId);
      const x0 = e.clientX; const w0 = target.getBoundingClientRect().width;
      let width = w0;
      s.classList.add('is-active'); s.parentElement.classList.add('is-dragging');
      const move = (m) => { width = Math.min(info.max, Math.max(info.min, w0 + sign * (m.clientX - x0))); placePane(target, width); };
      const up = () => {
        s.removeEventListener('pointermove', move); s.removeEventListener('pointerup', up); s.removeEventListener('pointercancel', up);
        s.classList.remove('is-active'); s.parentElement?.classList.remove('is-dragging');
        if (Math.round(width) !== Math.round(w0)) void run(`${app}.layout.resize`, { part: p, width: Math.round(width) });
      };
      s.addEventListener('pointermove', move); s.addEventListener('pointerup', up); s.addEventListener('pointercancel', up);
    });
    return s;
  };

  // the scrim is a bare press (no control chrome): a tap beside the sheet puts it away
  const scrim = (b) => { b.setAttribute('data-fx-row', ''); return b; };
  const attrs = { 'data-axf-target': base, 'data-axf-screen': app, 'data-mode': L.mode, 'data-density': list.rowHeight === 'comfortable' ? 'comfortable' : 'compact', 'data-room': short ? 'short' : 'tall' };
  // the shell is away: said at the top of the screen, with since when what is shown is from, and the way to ask now.
  // What is on screen stays and can be read; a press is not sent until it is back, and what was typed is kept
  const awayStrip = () => {
    if (!away) return [];
    const offline = navigator.onLine === false;
    const since = shownAt ? new Date(shownAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '';
    return [el('div', 'fx-panes__away', { role: 'status', 'data-axf-target': at('part', 'away'), 'data-away': offline ? 'offline' : 'no-answer' },
      el('span', 'fx-panes__status', {}, offline ? 'Offline' : 'No answer'),
      words(`${offline ? 'This device has no connection.' : 'The shell did not answer; it may be restarting.'}${since ? ` This is the screen as it was at ${since}.` : ''} Nothing is sent until it is back; what you typed is kept.`, 'fx-panes__awaysay fx-text fx-text--sm'),
      commandButton(cmd('open'), list.filter ?? {}, 'fx-btn fx-btn--sm', { address: at('button', 'try-now'), label: 'Try now', title: 'Ask the shell again now' }, words('Try now')))];
  };
  if (L.mode === 'pages') {
    if (L.page === 'detail') {
      const page = detailPart();
      page.querySelector('.fx-panes__head').prepend(commandButton(cmd('back'), {}, 'fx-btn fx-btn--ghost', { address: at('button', 'back'), label: 'Back to the rules', title: 'Back to the rules' }, words('Back to the rules')));
      return el('div', 'fx-panes', attrs, ...awayStrip(), cols(page));
    }
    return el('div', 'fx-panes', attrs, ...awayStrip(), ...top, cols(listPart), ...(L.sheet ? [
      scrim(commandButton(cmd('filters.close'), {}, 'fx-panes__scrim', { address: at('button', 'sheet-scrim'), label: 'Put the filters away', title: 'Put the filters away' })),
      el('div', 'fx-panes__sheet', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Filters', 'data-axf-target': at('sheet', 'filters') }, el('span', 'fx-panes__grabber', { 'aria-hidden': 'true' }), filters(true)),
    ] : []));
  }
  return el('div', 'fx-panes', attrs, ...awayStrip(), ...top, cols(
    ...(L.side.shown ? [filters(false), splitter('side', 'Resize the filters')] : []),
    ...(L.list.shown ? [listPart] : []),
    ...(L.detail.shown ? [splitter('detail', 'Resize the opened rule'), detailPart()] : [])));
}

