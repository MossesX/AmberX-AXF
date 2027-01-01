/* axf-webpick.js: made by framework/cli/webpick-bundle.mjs from framework/core/dropdown.mjs, framework/core/webpick.mjs
 * and the fx-pick rules of framework/ui/axf.css. Do not edit: change those, then run the bundle again. (webpick@1) */
(function () {
'use strict';
if (window.axfWebPick && window.axfWebPick.contract === 'webpick@1') return;
var dropdown = (function () {
/**
 * dropdown@1: the framework's drop-down (spec: framework/spec/DROPDOWN.md; shared cases: spec/fixtures/dropdown.json).
 *
 * One file, plain JavaScript, no imports, so every web host can use it as it is: the React port
 * (`framework/react/components/Dropdown.tsx`, under `SelectField` and the settings library's fields) and the AmberX
 * desktop, which draws without React (served beside the page as `/dropdown.mjs`). The Kotlin twin is
 * `ai.amberx.axf.kernel.dropdown.DropdownRules` (pure rules) drawn by axf-ui's `AxfDropdown` (Compose) and
 * `AxfDropdownView` (a plain View, for overlay windows); both replay the same fixture.
 *
 * Two halves:
 *   - the rules (pure, no DOM): options and groups, search, keyboard moves, what a pick does, the words on the field,
 *     list or sheet, where the list goes, screen-reader attributes, what a spoken choice means, the time and date
 *     pickers' lists, the yes-or-no question's and message box's buttons. Every one is pinned by the fixture.
 *   - the DOM controller (`createDropdown`, `askYesNo`, `tellMessage`): draws the field and its list inside the page it
 *     is in (a layer of the page, never a window of its own), so a scrolling box, the screen's edge or the on-screen
 *     keyboard never cuts it off; on a phone a long list opens as a sheet sized for a thumb.
 *
 * Every colour, size, shape and motion is the theme's (`fx-pick*` in framework/ui/axf.css reads `--fx-*` only); this
 * file writes nothing on an element but where the list is (its rectangle, measured from the page).
 */

const DROPDOWN = 'dropdown@1';

/**
 * The numbers the rules use. `searchAt`: a list this long or longer gets a search box. `sheetAt`: on a phone a list
 * this long or longer opens as a sheet. `phoneMax`: the widest screen that counts as a phone (CSS px, the layout
 * engine's phone breakpoint). `gap`: between the field and its list. `minList`: the list is never shorter than this
 * while there is room (else it flips to the other side). `page`: rows a Page Up / Page Down moves.
 */
const DROPDOWN_DEFAULTS = Object.freeze({ searchAt: 8, sheetAt: 7, phoneMax: 600, gap: 4, minList: 120, page: 8 });

/** The plain words every port uses for the same thing (one word for one thing everywhere). */
const DROPDOWN_WORDS = Object.freeze({
  placeholder: 'Choose…', none: 'None', loading: 'Loading…', empty: 'Nothing to choose from', noMatch: 'No match for',
  search: 'Search', chosen: 'chosen', done: 'Done', clear: 'Clear', yes: 'Yes', no: 'No', ok: 'OK',
  today: 'Today', previousMonth: 'Previous month', nextMonth: 'Next month', notAChoice: 'is not one of the choices', several: 'matches more than one choice',
});

const str = (v) => (v === undefined || v === null ? '' : String(v));

/** Text as it is compared: small letters, accents dropped, runs of spaces as one. */
function fold(text) {
  return str(text).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * The choices, one shape. An option is a string or `{ value, label?, group?, icon?, hint?, disabled? }`. `none` (a
 * label) adds the None choice first (value ""). Two options with the same value: the first counts.
 */
function normalizeOptions(options, { none } = {}) {
  const out = [];
  const seen = new Set();
  if (none !== undefined && none !== null && none !== false) {
    out.push({ value: '', label: typeof none === 'string' && none ? none : DROPDOWN_WORDS.none, none: true, disabled: false, group: '' , icon: '', hint: '' });
    seen.add('');
  }
  for (const o of Array.isArray(options) ? options : []) {
    const v = typeof o === 'object' && o !== null ? o : { value: o };
    const value = str(v.value);
    if (seen.has(value)) continue;
    seen.add(value);
    out.push({ value, label: str(v.label ?? v.value) || value, group: str(v.group), icon: str(v.icon), hint: str(v.hint), disabled: Boolean(v.disabled), none: false });
  }
  return out;
}

/** Does the option answer the search? Every word of the query is somewhere in its label, hint or group. */
function matches(option, query) {
  const q = fold(query);
  if (!q) return true;
  const hay = fold(`${option.label} ${option.hint ?? ''} ${option.group ?? ''}`);
  return q.split(' ').every((w) => hay.includes(w));
}

/**
 * The rows the list shows, in order: options with no group first, then each group (in the order it first appears)
 * with its heading. A search keeps the None choice and drops groups left empty. Each option row carries its index in
 * `options` and its place in what is shown (`pos`, from 1) for screen readers.
 */
function rowsOf(options, query = '') {
  const keep = options.map((o, i) => ({ o, i })).filter(({ o }) => o.none || matches(o, query));
  const loose = keep.filter(({ o }) => !o.group);
  const groups = [];
  const byGroup = new Map();
  for (const k of keep) {
    if (!k.o.group) continue;
    if (!byGroup.has(k.o.group)) { byGroup.set(k.o.group, []); groups.push(k.o.group); }
    byGroup.get(k.o.group).push(k);
  }
  const rows = loose.map(({ i }) => ({ kind: 'option', index: i }));
  for (const g of groups) { rows.push({ kind: 'group', label: g }); for (const { i } of byGroup.get(g)) rows.push({ kind: 'option', index: i }); }
  const size = rows.filter((r) => r.kind === 'option').length;
  let pos = 0;
  for (const r of rows) if (r.kind === 'option') { pos += 1; r.pos = pos; r.size = size; }
  return rows;
}

/** The option indexes the rows show, in order. */
function shownIndexes(rows) { return rows.filter((r) => r.kind === 'option').map((r) => r.index); }

/**
 * Where the highlight goes for a key, among the options shown (`shown`: option indexes in order; `active`: the one lit
 * now, or -1). Disabled options are skipped. Keys: ArrowDown, ArrowUp, Home, End, PageDown, PageUp. No wrap at the ends.
 */
function moveActive(options, shown, active, key, page = DROPDOWN_DEFAULTS.page) {
  const on = (i) => !options[i]?.disabled;
  const ok = shown.filter(on);
  if (!ok.length) return -1;
  const pos = shown.indexOf(active);
  // walk `steps` enabled options from where the highlight is (or from before the start / after the end)
  const walk = (dir, steps) => {
    let at = pos < 0 ? (dir > 0 ? -1 : shown.length) : pos;
    let got = pos >= 0 && on(active) ? active : -1;
    for (let n = 0; n < steps;) {
      at += dir;
      if (at < 0 || at >= shown.length) break;
      if (on(shown[at])) { got = shown[at]; n += 1; }
    }
    return got >= 0 ? got : dir > 0 ? ok[ok.length - 1] : ok[0];
  };
  switch (key) {
    case 'Home': return ok[0];
    case 'End': return ok[ok.length - 1];
    case 'ArrowDown': return walk(1, 1);
    case 'ArrowUp': return walk(-1, 1);
    case 'PageDown': return walk(1, Math.max(1, page));
    case 'PageUp': return walk(-1, Math.max(1, page));
    default: return active;
  }
}

/** Type-to-find: the next enabled option shown whose label starts with what was typed (after the lit one for a single letter). */
function typeahead(options, shown, active, typed) {
  const t = fold(typed);
  if (!t) return active;
  const ok = shown.filter((i) => !options[i]?.disabled);
  const start = t.length === 1 ? ok.indexOf(active) + 1 : Math.max(0, ok.indexOf(active));
  for (let k = 0; k < ok.length; k++) {
    const i = ok[(start + k) % ok.length];
    if (fold(options[i].label).startsWith(t)) return i;
  }
  return active;
}

/**
 * What a key does. `open`: is the list open; `multiple`: many choices; `inSearch`: the key was pressed in the search
 * box (Space then types). Answers one of: open, close, pick, toggle, move, tab, type, none.
 */
function keyIntent(key, { open = false, multiple = false, inSearch = false, alt = false } = {}) {
  if (!open) {
    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ' || (alt && key === 'ArrowDown')) return 'open';
    if (key === 'Home' || key === 'End') return 'open';
    return key.length === 1 ? 'type' : 'none';
  }
  if (key === 'Escape') return 'close';
  if (key === 'Tab') return 'tab';
  if (alt && key === 'ArrowUp') return 'close';
  if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp'].includes(key)) return inSearch && (key === 'Home' || key === 'End') ? 'none' : 'move';
  if (key === 'Enter') return multiple ? 'toggle' : 'pick';
  if (key === ' ') return inSearch ? 'none' : multiple ? 'toggle' : 'pick';
  return key.length === 1 && !inSearch ? 'type' : 'none';
}

/**
 * The value after a pick. Single: the option's value (the list closes). Many: the option is added or taken out,
 * the None choice clears them all. A disabled option changes nothing. The value of many choices keeps the options' order.
 */
function pick(options, value, index, { multiple = false } = {}) {
  const o = options[index];
  if (!o || o.disabled) return { value, close: false, changed: false };
  if (!multiple) return { value: o.value, close: true, changed: o.value !== value };
  const now = new Set(Array.isArray(value) ? value.map(str) : []);
  if (o.none) return { value: [], close: false, changed: now.size > 0 };
  if (now.has(o.value)) now.delete(o.value); else now.add(o.value);
  const next = options.filter((x) => now.has(x.value)).map((x) => x.value);
  return { value: next, close: false, changed: true };
}

/** The words on the closed field: the chosen label, or for many "A", "A, B" or "3 chosen"; nothing chosen = the placeholder. */
function summary(options, value, { multiple = false, placeholder } = {}) {
  const ph = placeholder === undefined ? DROPDOWN_WORDS.placeholder : str(placeholder);
  if (!multiple) {
    const o = options.find((x) => x.value === str(value));
    return o ? { text: o.label, empty: Boolean(o.none) && !o.label } : { text: ph, empty: true };
  }
  const chosen = options.filter((x) => !x.none && (Array.isArray(value) ? value.map(str) : []).includes(x.value));
  if (!chosen.length) return { text: ph, empty: true };
  if (chosen.length <= 2) return { text: chosen.map((x) => x.label).join(', '), empty: false };
  return { text: `${chosen.length} ${DROPDOWN_WORDS.chosen}`, empty: false };
}

/** Does the list get a search box: asked for (true / false), or `auto` and the list is long. */
function wantsSearch(count, search = 'auto', at = DROPDOWN_DEFAULTS.searchAt) {
  if (search === true || search === false) return search;
  return count >= at;
}

/** List (under or over the field) or sheet (a phone and a long list, or asked for). */
function presentation({ width, count, sheet = 'auto', phoneMax = DROPDOWN_DEFAULTS.phoneMax, sheetAt = DROPDOWN_DEFAULTS.sheetAt }) {
  if (sheet === true) return 'sheet';
  if (sheet === false) return 'list';
  return Number(width) <= phoneMax && Number(count) >= sheetAt ? 'sheet' : 'list';
}

/**
 * Where the list goes. `anchor`: the field's box; `bounds`: what can be seen now (the window less the on-screen
 * keyboard, and less any box the page says the list must stay in); `want`: the list's own height. Answers the side
 * (below, or above when below has too little room and above has more), the list's box (never past an edge) and
 * `hidden` when the field itself is out of sight (the list then closes).
 */
function placeList({ anchor, bounds, want, minWidth = 0, gap = DROPDOWN_DEFAULTS.gap, minList = DROPDOWN_DEFAULTS.minList }) {
  const a = { top: +anchor.top, left: +anchor.left, width: +anchor.width, height: +anchor.height };
  const b = { top: +bounds.top, left: +bounds.left, width: +bounds.width, height: +bounds.height };
  const aBottom = a.top + a.height;
  const bBottom = b.top + b.height;
  const bRight = b.left + b.width;
  const hidden = aBottom <= b.top || a.top >= bBottom || a.left + a.width <= b.left || a.left >= bRight;
  const below = Math.max(0, bBottom - aBottom - gap);
  const above = Math.max(0, a.top - b.top - gap);
  const need = Math.max(0, +want);
  const side = need <= below || below >= Math.min(need, minList) || below >= above ? 'below' : 'above';
  const room = side === 'below' ? below : above;
  const height = Math.max(0, Math.min(need, room));
  const width = Math.min(b.width, Math.max(a.width, +minWidth || 0));
  const left = Math.min(Math.max(a.left, b.left), bRight - width);
  const top = side === 'below' ? aBottom + gap : a.top - gap - height;
  return { side, top, left, width, maxHeight: height, hidden };
}

/** Screen-reader attributes: the field (a combobox that opens a listbox) and each option (selected, disabled, place in the list). */
function ariaOf({ open = false, listId, label, multiple = false, activeId = null, disabled = false }) {
  const field = { role: 'combobox', 'aria-haspopup': 'listbox', 'aria-expanded': open ? 'true' : 'false', 'aria-controls': listId };
  if (label) field['aria-label'] = str(label);
  if (disabled) field['aria-disabled'] = 'true';
  if (open && activeId) field['aria-activedescendant'] = activeId;
  const list = { role: 'listbox', id: listId };
  if (label) list['aria-label'] = str(label);
  if (multiple) list['aria-multiselectable'] = 'true';
  return { field, list, option: ({ selected, disabled: off, pos, size }) => ({ role: 'option', 'aria-selected': selected ? 'true' : 'false', ...(off ? { 'aria-disabled': 'true' } : {}), 'aria-posinset': String(pos), 'aria-setsize': String(size) }) };
}

const CLEAR_WORDS = new Set(['none', 'nothing', 'clear', 'no choice', 'empty']);

/**
 * What a spoken choice means. The value of the option whose label (or value) is what was said, else the one it is the
 * start of, else the one that holds it; the None choice for "none", "nothing" or "clear". Disabled options are never
 * picked by voice. More than one match, or none: an error in plain words, with the near ones.
 */
function voicePick(options, spoken) {
  const s = fold(spoken).replace(/^(?:choose|pick|select|set( it)? to|use)\s+/, '');
  if (!s) return { error: `"${str(spoken)}" ${DROPDOWN_WORDS.notAChoice}`, near: [] };
  const live = options.filter((o) => !o.disabled);
  if (CLEAR_WORDS.has(s)) {
    const none = live.find((o) => o.none);
    return none ? { value: none.value, label: none.label } : { value: '', label: DROPDOWN_WORDS.none, clear: true };
  }
  const tiers = [
    (o) => fold(o.label) === s || fold(o.value) === s,
    (o) => fold(o.label).startsWith(s),
    (o) => fold(o.label).includes(s) || fold(o.hint).includes(s),
  ];
  for (const t of tiers) {
    const hit = live.filter(t);
    if (hit.length === 1) return { value: hit[0].value, label: hit[0].label };
    if (hit.length > 1) return { error: `"${str(spoken)}" ${DROPDOWN_WORDS.several}`, near: hit.slice(0, 5).map((o) => o.label) };
  }
  return { error: `"${str(spoken)}" ${DROPDOWN_WORDS.notAChoice}`, near: [] };
}

const pad2 = (n) => String(n).padStart(2, '0');
const toMin = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(str(t)); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

/** The time picker's choices: every `step` minutes from `from` to `to` (24-hour "HH:MM" values; labels in 24 or 12 hours). */
function timeOptions({ step = 30, from = '00:00', to = '23:59', hours = 24 } = {}) {
  const a = toMin(from) ?? 0;
  const b = toMin(to) ?? 1439;
  const s = Math.max(1, Math.floor(Number(step) || 30));
  const out = [];
  for (let m = a; m <= b; m += s) {
    const h = Math.floor(m / 60), mm = m % 60;
    const value = `${pad2(h)}:${pad2(mm)}`;
    const label = hours === 12 ? `${((h + 11) % 12) + 1}:${pad2(mm)} ${h < 12 ? 'AM' : 'PM'}` : value;
    out.push({ value, label });
  }
  return out;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const iso = (y, m, d) => `${String(y).padStart(4, '0')}-${pad2(m + 1)}-${pad2(d)}`;

/**
 * The date picker's month: its title, the day names from `weekStart` (0 Sunday, 1 Monday) and six weeks of days
 * ("YYYY-MM-DD", the day's number, in this month or not, outside `min`..`max` or not). Months count from 1.
 */
function monthGrid({ year, month, weekStart = 1, min = '', max = '' }) {
  const m0 = Number(month) - 1;
  const first = new Date(Date.UTC(Number(year), m0, 1));
  const lead = (first.getUTCDay() - weekStart + 7) % 7;
  const weeks = [];
  for (let w = 0; w < 6; w++) {
    const row = [];
    for (let d = 0; d < 7; d++) {
      const at = new Date(Date.UTC(Number(year), m0, 1 - lead + w * 7 + d));
      const date = iso(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
      row.push({ date, day: at.getUTCDate(), inMonth: at.getUTCMonth() === ((m0 % 12) + 12) % 12, disabled: Boolean((min && date < min) || (max && date > max)) });
    }
    weeks.push(row);
  }
  const names = Array.from({ length: 7 }, (_, i) => DAYS[(i + weekStart) % 7]);
  return { title: `${MONTHS[((m0 % 12) + 12) % 12]} ${first.getUTCFullYear()}`, days: names, weeks };
}

/** The month before or after ("YYYY-MM" in, "YYYY-MM" out). */
function shiftMonth(ym, by) {
  const [y, m] = str(ym).split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
}

/**
 * The yes-or-no question's and the message box's buttons (they stand in for alert, confirm and prompt), and what
 * Escape, Back or a tap outside answers: no for a question, OK for a message. `danger`: the yes button is the red one.
 */
function questionButtons(kind, { yes, no, ok, danger = false } = {}) {
  if (kind === 'message') return { buttons: [{ id: 'ok', label: str(ok) || DROPDOWN_WORDS.ok, primary: true }], dismiss: 'ok', focus: 'ok' };
  return {
    buttons: [{ id: 'no', label: str(no) || DROPDOWN_WORDS.no, primary: false }, { id: 'yes', label: str(yes) || DROPDOWN_WORDS.yes, primary: true, danger: Boolean(danger) }],
    dismiss: 'no', focus: danger ? 'no' : 'yes',
  };
}

/* ================================================================== the DOM controller */

let seq = 0;
let openOne = null;
const live = new Map();

/**
 * What dresses a list as it opens and closes, and the question box with it: the polish library's moves and layers
 * (framework/libs/polish/windows-polish.ts `dropdownDress`), handed in by the page, because this file imports
 * nothing. None: a list opens with the stylesheet's own short animation and closes at once, as before.
 *
 *   opened(panel, field, { sheet })                 the list is on the page, placed: it unfolds from its field
 *   closing(panel, field, then, { sheet, scrim })   it folds back; `then()` takes the panel away (the dress takes the scrim)
 *   asked(box, doc)                                 a question or a message was opened; answers what it opened from
 *   answered(box, back, then, { doc, origin })      it was answered; `then()` takes it away
 */
let dress = null;
function setDropdownDress(d) { dress = d && typeof d === 'object' ? d : null; }
/** Never lets the dress break a list: what it throws is dropped, and the list does what it would without one. */
const dressed = (fn, plain) => { try { if (fn()) return; } catch { /* the list works without its dress */ } plain?.(); };

/** Close the drop-down that is open, if any (Back, a host's own Escape). True when one was closed. */
function closeOpenDropdown() {
  if (!openOne) return false;
  openOne.close(true);
  return true;
}

/** A drop-down on the page by its address (`data-axf-target`) or id: what voice and commands open and set. */
function dropdownAt(address) { const d = live.get(str(address)); return d && d.isConnected() ? d : null; }

/** Every drop-down on the page now: address, label and value (what voice can reach). */
function listDropdowns() { return [...live.values()].filter((d) => d.isConnected()).map((d) => ({ address: d.address, label: d.label(), value: d.value() })); }

const h = (doc, tag, cls, attrs = {}) => {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? '' : String(v));
  return n;
};

/** What can be seen now: the window less the on-screen keyboard (visualViewport), within an optional box. */
function visibleBounds(win, within) {
  const vv = win.visualViewport;
  let b = vv ? { top: vv.offsetTop, left: vv.offsetLeft, width: vv.width, height: vv.height } : { top: 0, left: 0, width: win.innerWidth, height: win.innerHeight };
  if (within) {
    const r = within.getBoundingClientRect();
    const top = Math.max(b.top, r.top), left = Math.max(b.left, r.left);
    b = { top, left, width: Math.max(0, Math.min(b.left + b.width, r.right) - left), height: Math.max(0, Math.min(b.top + b.height, r.bottom) - top) };
  }
  return b;
}

/**
 * A drop-down field. Answers `{ el, update, open, close, value, setValue, say, destroy }`; `el` is the field to put in
 * the page. Options:
 *   options, value (a string; an array of strings with `multiple`), multiple, none (the None choice's label),
 *   placeholder, label (the accessible name), id, describedBy, invalid, required, disabled, loading, empty (words
 *   for no choices), search ('auto' | true | false; searchAt: how long a list gets one), sheet ('auto' | true | false), size ('sm'), className, bare
 *   (no fx-input look: the className styles the field, as a settings field does),
 *   kind ('select' | 'time' | 'date'; time: `time` = timeOptions' input; date: `min`, `max`, `weekStart`),
 *   address (data-axf-target: what voice and commands reach), command (data-axf-command), onChange(value, option),
 *   onClose(refocus) (the list closed: picked, Escape, Back, a tap outside, the field gone),
 *   layer (the element the list is drawn in; default the page's body), within (a box the list must stay in),
 *   doc (the document; default the page's).
 */
function createDropdown(input = {}) {
  let o = { search: 'auto', sheet: 'auto', kind: 'select', ...input };
  const doc = o.doc ?? globalThis.document;
  const win = doc.defaultView ?? globalThis;
  const uid = `fx-dd-${++seq}`;
  let options = [];
  let value = o.multiple ? [] : '';
  let isOpen = false;
  let query = '';
  let active = -1;
  let typed = '';
  let typedAt = 0;
  let month = '';
  let panel = null, list = null, searchBox = null, scrim = null;
  const listId = `${uid}-list`;

  const field = h(doc, 'button', '', { type: 'button', id: o.id || uid });
  const valueEl = h(doc, 'span', 'fx-pick__value');
  const chev = h(doc, 'span', 'fx-pick__chev', { 'aria-hidden': 'true' });
  field.append(valueEl, chev);
  // the field answers `value` as the <select> it stands in for did (many choices: the values joined by commas)
  Object.defineProperty(field, 'value', { configurable: true, get: () => (Array.isArray(value) ? value.join(',') : value), set: (v) => api.setValue(o.multiple ? str(v).split(',').filter(Boolean) : str(v)) });

  const optionsFor = () => {
    if (o.kind === 'time') return normalizeOptions(timeOptions(o.time ?? {}), { none: o.none });
    return normalizeOptions(o.options ?? [], { none: o.none });
  };

  function paintField() {
    options = optionsFor();
    if (o.multiple) value = Array.isArray(o.value) ? o.value.map(str) : value;
    else if (o.value !== undefined) value = str(o.value);
    field.className = [o.bare ? '' : 'fx-input', 'fx-pick', o.size === 'sm' ? 'fx-input--sm' : '', o.className ?? '', isOpen ? 'is-open' : ''].filter(Boolean).join(' ');
    const words = o.kind === 'date' ? (value ? { text: value, empty: false } : { text: o.placeholder ?? DROPDOWN_WORDS.placeholder, empty: true }) : summary(options, value, { multiple: o.multiple, placeholder: o.placeholder });
    valueEl.textContent = o.loading && !options.length ? DROPDOWN_WORDS.loading : words.text;
    valueEl.classList.toggle('is-placeholder', words.empty);
    const a = ariaOf({ open: isOpen, listId, label: o.label, multiple: o.multiple, activeId: active >= 0 ? `${uid}-o${active}` : null, disabled: o.disabled });
    for (const k of ['role', 'aria-haspopup', 'aria-expanded', 'aria-controls', 'aria-label', 'aria-disabled', 'aria-activedescendant']) {
      if (a.field[k] === undefined) field.removeAttribute(k); else field.setAttribute(k, a.field[k]);
    }
    if (o.kind === 'date') field.setAttribute('aria-haspopup', 'dialog');
    field.disabled = Boolean(o.disabled);
    for (const [k, v] of [['aria-describedby', o.describedBy], ['aria-invalid', o.invalid ? 'true' : null], ['aria-required', o.required ? 'true' : null], ['data-axf-target', o.address], ['data-axf-command', o.command], ['title', o.title]]) {
      if (v) field.setAttribute(k, v); else field.removeAttribute(k);
    }
    field.setAttribute('data-axf-dropdown', o.multiple ? 'many' : o.kind);
    field.setAttribute('data-value', Array.isArray(value) ? value.join(',') : value);
  }

  function commit(next, option) {
    value = next;
    o = { ...o, value: next };
    paintField();
    o.onChange?.(Array.isArray(next) ? [...next] : next, option ?? null);
    // and tells the page, as a <select> does, so code that listened to one still hears it
    field.dispatchEvent(new win.Event('input', { bubbles: true }));
    field.dispatchEvent(new win.Event('change', { bubbles: true }));
  }

  function drawList() {
    if (!panel) return;
    list.replaceChildren();
    if (o.kind === 'date') { drawMonth(); return; }
    const rows = rowsOf(options, query);
    const shown = shownIndexes(rows);
    if (!shown.includes(active)) active = shown.find((i) => !options[i].disabled) ?? -1;
    const chosen = new Set(o.multiple ? value : [value]);
    if (o.loading && !options.length) {
      list.setAttribute('aria-busy', 'true');
      list.append(h(doc, 'li', 'fx-pick__state', { role: 'presentation' }));
      list.lastChild.append(h(doc, 'span', 'fx-pick__spinner', { 'aria-hidden': 'true' }), doc.createTextNode(DROPDOWN_WORDS.loading));
      return;
    }
    list.removeAttribute('aria-busy');
    if (!shown.length) {
      const words = options.length ? `${DROPDOWN_WORDS.noMatch} "${query}"` : (o.empty || DROPDOWN_WORDS.empty);
      const li = h(doc, 'li', 'fx-pick__state', { role: 'presentation' });
      li.textContent = words;
      list.append(li);
      return;
    }
    const a = ariaOf({ listId, label: o.label, multiple: o.multiple });
    let groupUl = null;
    for (const r of rows) {
      if (r.kind === 'group') {
        const g = h(doc, 'li', 'fx-pick__group', { role: 'presentation' });
        const head = h(doc, 'div', 'fx-pick__grouphead', { id: `${uid}-g${list.children.length}`, 'aria-hidden': 'true' });
        head.textContent = r.label;
        groupUl = h(doc, 'ul', 'fx-pick__groupitems', { role: 'group', 'aria-label': r.label });
        g.append(head, groupUl);
        list.append(g);
        continue;
      }
      const opt = options[r.index];
      const on = chosen.has(opt.value) && !(o.multiple && opt.none);
      const li = h(doc, 'li', `fx-pick__option${on ? ' is-selected' : ''}${r.index === active ? ' is-active' : ''}${opt.disabled ? ' is-disabled' : ''}${opt.none ? ' is-none' : ''}`, { id: `${uid}-o${r.index}`, ...a.option({ selected: on, disabled: opt.disabled, pos: r.pos, size: r.size }), 'data-value': opt.value });
      const mark = h(doc, 'span', `fx-pick__mark${o.multiple ? ' fx-pick__mark--box' : ''}`, { 'aria-hidden': 'true' });
      li.append(mark);
      if (opt.icon) { const ic = h(doc, 'span', 'fx-pick__icon', { 'aria-hidden': 'true', 'data-icon': opt.icon }); ic.textContent = o.iconText?.(opt.icon) ?? ''; li.append(ic); }
      const text = h(doc, 'span', 'fx-pick__text');
      const lab = h(doc, 'span', 'fx-pick__label'); lab.textContent = opt.label; text.append(lab);
      if (opt.hint) { const hi = h(doc, 'span', 'fx-pick__hint'); hi.textContent = opt.hint; text.append(hi); }
      li.append(text);
      li.addEventListener('pointerdown', (e) => e.preventDefault());
      li.addEventListener('click', (e) => { e.stopPropagation(); choose(r.index); });
      (groupUl && opt.group ? groupUl : list).append(li);
    }
    searchBox?.setAttribute('aria-activedescendant', active >= 0 ? `${uid}-o${active}` : '');
    list.setAttribute('aria-activedescendant', active >= 0 ? `${uid}-o${active}` : '');
    list.querySelector('.is-active')?.scrollIntoView?.({ block: 'nearest' });
  }

  function drawMonth() {
    const today = new Date();
    const todayIso = iso(today.getFullYear(), today.getMonth(), today.getDate());
    if (!month) month = (str(value) || todayIso).slice(0, 7);
    const [y, m] = month.split('-').map(Number);
    const g = monthGrid({ year: y, month: m, weekStart: o.weekStart ?? 1, min: o.min ?? '', max: o.max ?? '' });
    const li = h(doc, 'li', 'fx-pick__month', { role: 'presentation' });
    const bar = h(doc, 'div', 'fx-pick__monthbar');
    const prev = h(doc, 'button', 'fx-btn fx-btn--ghost fx-btn--sm', { type: 'button', 'aria-label': DROPDOWN_WORDS.previousMonth }); prev.textContent = '‹';
    const next = h(doc, 'button', 'fx-btn fx-btn--ghost fx-btn--sm', { type: 'button', 'aria-label': DROPDOWN_WORDS.nextMonth }); next.textContent = '›';
    const title = h(doc, 'span', 'fx-pick__monthtitle', { 'aria-live': 'polite' }); title.textContent = g.title;
    prev.addEventListener('click', (e) => { e.stopPropagation(); month = shiftMonth(month, -1); drawList(); });
    next.addEventListener('click', (e) => { e.stopPropagation(); month = shiftMonth(month, 1); drawList(); });
    bar.append(prev, title, next);
    const grid = h(doc, 'table', 'fx-pick__days', { role: 'grid', 'aria-label': g.title });
    const head = h(doc, 'tr');
    for (const d of g.days) { const th = h(doc, 'th', '', { scope: 'col', abbr: d }); th.textContent = d.slice(0, 2); head.append(th); }
    grid.append(head);
    for (const w of g.weeks) {
      const tr = h(doc, 'tr');
      for (const d of w) {
        const td = h(doc, 'td', '', { role: 'gridcell' });
        const b = h(doc, 'button', `fx-pick__day${d.inMonth ? '' : ' is-out'}${d.date === value ? ' is-selected' : ''}${d.date === todayIso ? ' is-today' : ''}`, { type: 'button', 'aria-pressed': d.date === value ? 'true' : 'false', 'aria-label': d.date, 'data-date': d.date });
        b.textContent = String(d.day);
        b.disabled = d.disabled;
        b.addEventListener('click', (e) => { e.stopPropagation(); commit(d.date, null); close(true); });
        td.append(b); tr.append(td);
      }
      grid.append(tr);
    }
    li.append(bar, grid);
    list.append(li);
  }

  function choose(index) {
    const r = pick(options, value, index, { multiple: o.multiple });
    if (r.changed) commit(r.value, options[index]);
    if (r.close) close(true); else drawList();
  }

  function place() {
    if (!panel) return;
    const sheet = panel.classList.contains('fx-pick__panel--sheet');
    const b = visibleBounds(win, o.within);
    if (sheet) {
      // the sheet sits on the bottom of what can be seen, above the on-screen keyboard
      panel.style.left = `${b.left}px`; panel.style.width = `${b.width}px`;
      panel.style.top = ''; panel.style.bottom = `${Math.max(0, win.innerHeight - (b.top + b.height))}px`;
      panel.style.maxHeight = `${Math.round(b.height * 0.7)}px`;
      return;
    }
    panel.style.maxHeight = '';
    const want = panel.scrollHeight;
    const r = field.getBoundingClientRect();
    const p = placeList({ anchor: { top: r.top, left: r.left, width: r.width, height: r.height }, bounds: b, want, minWidth: o.minWidth ?? 0 });
    if (p.hidden) { close(false); return; }
    panel.dataset.side = p.side;
    // a month is as wide as its seven days need, not as wide as a wide field
    const width = o.kind === 'date' ? Math.min(p.width, (parseFloat(win.getComputedStyle(panel).fontSize) || 14) * 22) : p.width;
    panel.style.top = `${p.top}px`; panel.style.left = `${p.left}px`; panel.style.width = `${width}px`; panel.style.maxHeight = `${p.maxHeight}px`; panel.style.bottom = '';
  }

  // the page drew again and the field is gone: its list goes with it
  let watch = 0;
  const onOutside = (e) => { if (panel && !panel.contains(e.target) && !field.contains(e.target)) close(false); };
  // the list scrolling inside itself moves nothing: placing it again then would reset its scroll under the pointer
  const onMove = (e) => { if (e?.type === 'scroll' && panel && panel.contains(e.target)) return; place(); };

  function open() {
    if (isOpen || o.disabled) return;
    if (openOne && openOne !== api) openOne.close(false);
    isOpen = true; openOne = api; query = ''; month = '';
    active = o.multiple ? -1 : options.findIndex((x) => x.value === value);
    const layer = o.layer ?? doc.body;
    const count = o.kind === 'date' ? 0 : options.length;
    const mode = o.kind === 'date' ? presentation({ width: win.innerWidth, count: 99, sheet: o.sheet }) : presentation({ width: win.innerWidth, count, sheet: o.sheet });
    panel = h(doc, 'div', `fx-pick__panel${mode === 'sheet' ? ' fx-pick__panel--sheet' : ''}`, { 'data-axf-dropdown-panel': uid });
    if (mode === 'sheet') {
      scrim = h(doc, 'div', 'fx-pick__scrim', { 'aria-hidden': 'true' });
      scrim.addEventListener('click', () => close(true));
      layer.append(scrim);
      const head = h(doc, 'div', 'fx-pick__sheethead');
      const t = h(doc, 'span', 'fx-pick__sheettitle'); t.textContent = o.label || '';
      head.append(h(doc, 'span', 'fx-pick__grip', { 'aria-hidden': 'true' }), t);
      if (o.multiple) { const done = h(doc, 'button', 'fx-btn fx-btn--primary fx-btn--sm', { type: 'button' }); done.textContent = DROPDOWN_WORDS.done; done.addEventListener('click', () => close(true)); head.append(done); }
      panel.append(head);
    }
    if (o.kind !== 'date' && wantsSearch(count, o.search, o.searchAt ?? DROPDOWN_DEFAULTS.searchAt)) {
      searchBox = h(doc, 'input', 'fx-input fx-input--sm fx-pick__search', { type: 'search', 'aria-label': `${DROPDOWN_WORDS.search} ${o.label ?? ''}`.trim(), placeholder: DROPDOWN_WORDS.search, 'aria-controls': listId, 'aria-autocomplete': 'list', autocomplete: 'off', spellcheck: 'false' });
      searchBox.addEventListener('input', () => { query = searchBox.value; active = -1; drawList(); place(); });
      searchBox.addEventListener('keydown', (e) => onKey(e, true));
      panel.append(searchBox);
    }
    const a = ariaOf({ listId, label: o.label, multiple: o.multiple });
    list = h(doc, 'ul', 'fx-pick__list', o.kind === 'date' ? { id: listId, role: 'presentation' } : { ...a.list, tabindex: '-1' });
    list.addEventListener('keydown', (e) => onKey(e, false));
    panel.append(list);
    panel.addEventListener('pointerdown', (e) => e.stopPropagation());
    panel.addEventListener('click', (e) => e.stopPropagation());
    layer.append(panel);
    paintField();
    drawList();
    place();
    // (a list that closed while it was being placed, its field out of sight, has no panel any more)
    if (panel && dress?.opened) { const p = panel; dressed(() => { dress.opened(p, field, { sheet: mode === 'sheet' }); return true; }); }
    // the current choice in sight once the list has its height (drawList ran before the list was sized)
    list?.querySelector('.is-active')?.scrollIntoView?.({ block: 'nearest' });
    doc.addEventListener('pointerdown', onOutside, true);
    win.addEventListener('resize', onMove);
    win.addEventListener('scroll', onMove, true);
    win.visualViewport?.addEventListener('resize', onMove);
    win.visualViewport?.addEventListener('scroll', onMove);
    watch = win.setInterval(() => { if (!field.isConnected) close(false); }, 250);
    const focusTo = searchBox ?? (o.kind === 'date' ? panel.querySelector('.fx-pick__day.is-selected, .fx-pick__day.is-today, .fx-pick__day') : list);
    focusTo?.focus?.({ preventScroll: true });
  }

  function close(refocus) {
    if (!isOpen) return;
    isOpen = false;
    if (openOne === api) openOne = null;
    doc.removeEventListener('pointerdown', onOutside, true);
    win.removeEventListener('resize', onMove);
    win.removeEventListener('scroll', onMove, true);
    win.visualViewport?.removeEventListener('resize', onMove);
    win.visualViewport?.removeEventListener('scroll', onMove);
    win.clearInterval(watch);
    // closed from here on; with a dress the list folds back to its field first (it takes no tap meanwhile)
    const gone = panel; const dim = scrim;
    const away = () => { gone?.remove(); dim?.remove(); };
    if (gone && dress?.closing) dressed(() => { dress.closing(gone, field, () => gone.remove(), { sheet: gone.classList.contains('fx-pick__panel--sheet'), scrim: dim }); return true; }, away); else away();
    panel = list = searchBox = scrim = null;
    active = -1;
    paintField();
    if (refocus) field.focus({ preventScroll: true });
    o.onClose?.(Boolean(refocus));
  }

  function onKey(e, inSearch) {
    const intent = keyIntent(e.key, { open: isOpen, multiple: o.multiple, inSearch, alt: e.altKey });
    if (o.kind === 'date') { if (intent === 'close' || intent === 'tab') { if (intent === 'close') e.preventDefault(); close(intent === 'close'); } return; }
    const shown = shownIndexes(rowsOf(options, query));
    switch (intent) {
      case 'open': e.preventDefault(); open(); if (e.key === 'End' || e.key === 'Home') { active = moveActive(options, shown, active, e.key); drawList(); } break;
      case 'close': e.preventDefault(); e.stopPropagation(); close(true); break;
      case 'tab': close(false); break;
      case 'move': e.preventDefault(); active = moveActive(options, shown, active, e.key, o.page ?? DROPDOWN_DEFAULTS.page); drawList(); break;
      case 'pick': case 'toggle': e.preventDefault(); if (active >= 0) choose(active); break;
      case 'type': {
        const now = Date.now();
        typed = now - typedAt > 700 ? e.key : typed + e.key; typedAt = now;
        const next = typeahead(options, shown, active, typed);
        if (!isOpen && !o.multiple) { if (next >= 0 && next !== options.findIndex((x) => x.value === value)) choose(next); }
        else { active = next; drawList(); }
        break;
      }
      default: break;
    }
  }

  field.addEventListener('click', (e) => { e.stopPropagation(); if (isOpen) close(true); else open(); });
  field.addEventListener('keydown', (e) => onKey(e, false));

  const api = {
    el: field,
    get address() { return o.address || field.id; },
    label: () => str(o.label),
    isConnected: () => field.isConnected,
    isOpen: () => isOpen,
    value: () => (Array.isArray(value) ? [...value] : value),
    options: () => options.map((x) => ({ ...x })),
    open,
    close: (refocus = false) => close(refocus),
    /** set the value from code (no onChange) */
    setValue(v) { o = { ...o, value: v }; paintField(); drawList(); },
    /** set it as if picked (onChange runs): a value, or with `spoken` what was said */
    choose(v) {
      if (o.kind === 'date') { commit(str(v), null); return { value: str(v) }; }
      const i = options.findIndex((x) => x.value === str(v) && !x.disabled);
      if (i < 0) return { error: `"${str(v)}" ${DROPDOWN_WORDS.notAChoice}` };
      choose(i); return { value: options[i].value };
    },
    say(spoken) {
      const r = voicePick(options, spoken);
      if (r.error) return r;
      if (o.multiple) { if (r.clear || options.find((x) => x.value === r.value)?.none) { commit([], null); return { value: [] }; } const i = options.findIndex((x) => x.value === r.value); choose(i); return { value: [...value] }; }
      if (r.clear) { commit('', null); return { value: '' }; }
      return api.choose(r.value);
    },
    update(next) { o = { ...o, ...next }; paintField(); if (isOpen) { drawList(); place(); } registerLive(); },
    destroy() { close(false); live.delete(api.address); field.remove(); },
  };
  let liveKey = '';
  function registerLive() {
    if (liveKey && liveKey !== api.address) live.delete(liveKey);
    // only one with a name of its own is listed (an address, or an id the page gave it): the page draws again often,
    // and the next one drawn with the same name takes its place
    if (!o.address && !o.id) return;
    liveKey = api.address; live.set(liveKey, api);
  }
  paintField();
  registerLive();
  return api;
}

/** Draws a question or a message in the page (the framework's dialog classes), answers a Promise of the button's id. */
function questionBox(kind, { title, message, yes, no, ok, danger, layer, doc: d } = {}) {
  const doc = d ?? globalThis.document;
  const spec = questionButtons(kind, { yes, no, ok, danger });
  return new Promise((resolve) => {
    const back = h(doc, 'div', 'fx-backdrop fx-pick__ask', { role: 'presentation' });
    const id = `fx-ask-${++seq}`;
    const box = h(doc, 'div', 'fx-dialog', { role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': `${id}-t`, 'aria-describedby': `${id}-m` });
    const head = h(doc, 'div', 'fx-dialog__head'); const t = h(doc, 'h2', '', { id: `${id}-t` }); t.textContent = str(title) || (kind === 'message' ? 'Message' : 'Are you sure?'); head.append(t);
    const body = h(doc, 'div', 'fx-dialog__body'); const m = h(doc, 'p', '', { id: `${id}-m` }); m.textContent = str(message); body.append(m);
    const foot = h(doc, 'div', 'fx-pick__askfoot');
    const before = doc.activeElement;
    let origin = null; let answered = false;
    const done = (answer) => {
      if (answered) return;
      answered = true;
      doc.removeEventListener('keydown', onKey, true);
      // answered from here on; with a dress the box shrinks back to what it was opened from first
      if (dress?.answered) dressed(() => { dress.answered(box, back, () => back.remove(), { doc, origin }); return true; }, () => back.remove()); else back.remove();
      before?.focus?.({ preventScroll: true }); resolve(answer);
    };
    let first = null;
    for (const b of spec.buttons) {
      const btn = h(doc, 'button', `fx-btn ${b.danger ? 'fx-btn--danger' : b.primary ? 'fx-btn--primary' : 'fx-btn--ghost'}`, { type: 'button', 'data-answer': b.id });
      btn.textContent = b.label;
      btn.addEventListener('click', () => done(b.id));
      foot.append(btn);
      if (b.id === spec.focus) first = btn;
    }
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(spec.dismiss); }
      if (e.key === 'Tab') { const all = [...foot.querySelectorAll('button')]; const i = all.indexOf(doc.activeElement); e.preventDefault(); all[(i + (e.shiftKey ? all.length - 1 : 1)) % all.length]?.focus(); }
    };
    back.addEventListener('click', (e) => { if (e.target === back) done(spec.dismiss); });
    box.append(head, body, foot);
    back.append(box);
    (layer ?? doc.body).append(back);
    if (dress?.asked) dressed(() => { origin = dress.asked(box, doc) ?? null; return true; });
    doc.addEventListener('keydown', onKey, true);
    first?.focus();
  });
}

/** The yes-or-no question (instead of confirm): resolves true for yes, false for no, Escape, Back or a tap outside. */
function askYesNo(o = {}) { return questionBox('question', o).then((a) => a === 'yes'); }
/** The message box (instead of alert): resolves when it is closed. */
function tellMessage(o = {}) { return questionBox('message', o).then(() => undefined); }

return { DROPDOWN, DROPDOWN_DEFAULTS, DROPDOWN_WORDS, fold, normalizeOptions, matches, rowsOf, shownIndexes, moveActive, typeahead, keyIntent, pick, summary, wantsSearch, presentation, placeList, ariaOf, voicePick, timeOptions, monthGrid, shiftMonth, questionButtons, setDropdownDress, closeOpenDropdown, dropdownAt, listDropdowns, createDropdown, askYesNo, tellMessage };
})();
(function () {
var DROPDOWN_WORDS = dropdown.DROPDOWN_WORDS, closeOpenDropdown = dropdown.closeOpenDropdown, createDropdown = dropdown.createDropdown, matches = dropdown.matches, normalizeOptions = dropdown.normalizeOptions, placeList = dropdown.placeList, rowsOf = dropdown.rowsOf, timeOptions = dropdown.timeOptions;
/**
 * webpick@1: a page's own pickers in a WebView that has no activity (spec framework/spec/WEBPICK.md).
 *
 * Android draws the list of a page's `<select>`, its date and time pickers and a `<datalist>`'s suggestions in a
 * dialog or popup of its own, and it can only do that while an activity shows the WebView. In an overlay window (the
 * console app's floating full screen, Phone Connect's bubble panels and pop-up cards) there is none, so a tap on them
 * did nothing (Brett, Dec 26 2026: "none of the drop-down menus work"). The apps inject this file (as the classic
 * script framework/android/webpick/assets/axf-webpick.js, made by framework/cli/webpick-bundle.mjs) into those
 * WebViews and switch it on while no activity shows the page; it then opens every one of them as the framework's own
 * drop-down (dropdown@1), drawn in the page in the page's theme. In an activity it is off and the phone's own list is
 * used as before.
 *
 * Imports only the drop-down rules and controller, so the bundle is these two files and nothing else.
 */

const WEBPICK = 'webpick@1';
/** The object the apps talk to on the page's `window`. */
const WEBPICK_GLOBAL = 'axfWebPick';
/** Input types whose picker is the phone's own dialog. */
const PICKER_TYPES = Object.freeze(['date', 'time', 'datetime-local', 'month', 'week']);

const str = (v) => (v === undefined || v === null ? '' : String(v));
const pad2 = (n) => String(n).padStart(2, '0');

/**
 * What a control is, for this file: `select`, a picker input type (`date`, `time`, `datetime-local`, `month`,
 * `week`), `datalist` (a text field with a list of suggestions), or '' (left alone: anything else, a disabled control,
 * a read-only field). `el` is anything with `tagName`, `type`, `disabled`, `readOnly` and `getAttribute` (a DOM element).
 */
function controlKind(el) {
  if (!el || typeof el.tagName !== 'string' || el.disabled) return '';
  const tag = el.tagName.toUpperCase();
  if (tag === 'SELECT') return 'select';
  if (tag !== 'INPUT' || el.readOnly) return '';
  const type = str(el.type || el.getAttribute?.('type')).toLowerCase();
  if (PICKER_TYPES.includes(type)) return type;
  if (['', 'text', 'search', 'email', 'url', 'tel', 'number'].includes(type) && str(el.getAttribute?.('list'))) return 'datalist';
  return '';
}

/**
 * The choices of a `<select>` as dropdown@1 options, plain data in and out: `items` is its options in order, each
 * `{ value, label, disabled, hidden, group, groupDisabled, selected }`. Hidden options are left out; an option in a
 * disabled group is disabled. Two with one value: the first counts (dropdown@1), and `index` maps each kept option back
 * to its place in `items`. `value` is what is chosen now (an array with `multiple`).
 */
function selectChoices(items, { multiple = false } = {}) {
  const kept = [];
  const index = [];
  const seen = new Set();
  items.forEach((it, i) => {
    if (it.hidden) return;
    const value = str(it.value);
    if (seen.has(value)) return;
    seen.add(value);
    kept.push({ value, label: str(it.label).trim() || value, group: str(it.group), disabled: Boolean(it.disabled || it.groupDisabled) });
    index.push(i);
  });
  const chosen = items.filter((it) => it.selected && !it.hidden).map((it) => str(it.value));
  return { options: kept, index, value: multiple ? [...new Set(chosen)] : (chosen[0] ?? '') };
}

/** ISO week of a `YYYY-MM-DD` day, as an `<input type="week">` value (`YYYY-Www`). */
function weekOf(day) {
  const [y, m, d] = str(day).split('-').map(Number);
  if (!y || !m || !d) return '';
  const t = new Date(Date.UTC(y, m - 1, d));
  const dow = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dow); // the Thursday of that week names its year
  const year = t.getUTCFullYear();
  const week = Math.ceil(((t - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return `${year}-W${pad2(week)}`;
}

/** The Monday of an ISO week (`YYYY-Www`), as `YYYY-MM-DD`; '' when it is not one. */
function mondayOf(week) {
  const m = /^(\d{4})-W(\d{2})$/.exec(str(week));
  if (!m) return '';
  const jan4 = new Date(Date.UTC(+m[1], 0, 4));
  const monday = new Date(jan4);
  monday.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() || 7) - 1) + (+m[2] - 1) * 7);
  return monday.toISOString().slice(0, 10);
}

/**
 * The day the date list opens on and its limits, for a picker input of `kind` holding `value` with `min` / `max`
 * (each in that input type's own format). Answers `{ day, min, max }` as `YYYY-MM-DD` ('' when there is none).
 */
function dateOf(kind, { value = '', min = '', max = '' } = {}) {
  const day = (v, end) => {
    const s = str(v);
    if (kind === 'month') {
      if (!/^\d{4}-\d{2}$/.test(s)) return '';
      if (!end) return `${s}-01`;
      const [y, mo] = s.split('-').map(Number);
      return `${s}-${pad2(new Date(Date.UTC(y, mo, 0)).getUTCDate())}`;
    }
    if (kind === 'week') { const mon = mondayOf(s); if (!mon || !end) return mon; const t = new Date(`${mon}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + 6); return t.toISOString().slice(0, 10); }
    return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : '';
  };
  return { day: day(value, false), min: day(min, false), max: day(max, true) };
}

/** The value a picker input of `kind` takes for a picked `day` (`YYYY-MM-DD`) and, for `datetime-local`, `time`. */
function inputValue(kind, { day = '', time = '' } = {}) {
  if (kind === 'month') return str(day).slice(0, 7);
  if (kind === 'week') return weekOf(day);
  if (kind === 'datetime-local') return day && time ? `${day}T${time}` : '';
  if (kind === 'time') return str(time);
  return str(day);
}

/**
 * The time list for an `<input type="time">`: every `step` seconds (the input's own; none = 15 minutes, never under a
 * minute) between `min` and `max`, in 12 or 24 hours, with the time it holds now kept in the list (in its place) when
 * the steps pass it by, so the current choice is always marked.
 */
function timeChoices({ value = '', step = '', min = '', max = '', hours = 24 } = {}) {
  const s = Number(step);
  const minutes = Number.isFinite(s) && s > 0 ? Math.max(1, Math.round(s / 60)) : 15;
  const hm = (v) => (/^\d{2}:\d{2}/.test(str(v)) ? str(v).slice(0, 5) : '');
  const list = timeOptions({ step: minutes, from: hm(min) || '00:00', to: hm(max) || '23:59', hours });
  const now = hm(value);
  if (now && !list.some((o) => o.value === now)) {
    const one = timeOptions({ step: 1, from: now, to: now, hours })[0];
    const at = list.findIndex((o) => o.value > now);
    list.splice(at < 0 ? list.length : at, 0, one);
  }
  return { options: list, value: now };
}

/** The suggestions a `<datalist>` gives for what is typed: every word typed is in the suggestion's value or label. */
function suggestions(items, typed) {
  const opts = normalizeOptions(items.filter((it) => !it.disabled).map((it) => ({ value: str(it.value), label: str(it.value), hint: str(it.label) !== str(it.value) ? str(it.label) : '' })));
  const t = str(typed).trim();
  // the one suggestion that is exactly what is typed is not offered again
  return opts.filter((o) => matches(o, t)).filter((o, _i, all) => !(all.length === 1 && o.value === t));
}

/** Whether a key opens a closed control's list (the keys Android's own list opens on). */
function opensOn(key, { alt = false } = {}) {
  return key === 'Enter' || key === ' ' || key === 'F4' || (alt && (key === 'ArrowDown' || key === 'ArrowUp'));
}

/**
 * The accessible name of a control, from what the page gave it: aria-label, then its labels, then aria-labelledby,
 * title, placeholder, name. Plain data in (`{ ariaLabel, labels: [text], labelledBy, title, placeholder, name }`).
 */
function nameOf({ ariaLabel = '', labels = [], labelledBy = '', title = '', placeholder = '', name = '' } = {}) {
  for (const v of [ariaLabel, ...labels, labelledBy, title, placeholder, name]) { const t = str(v).replace(/\s+/g, ' ').trim(); if (t) return t; }
  return '';
}


// ---- in the page ----

/** The value setter a page's framework listens behind (React keeps its own copy of a field's value). */
function setValue(el, v) {
  const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
  if (d?.set) d.set.call(el, v); else el.value = v;
}

/** And tells the page, as a pick in the phone's own list does: `input`, then `change`. */
function announce(el) {
  const win = el.ownerDocument.defaultView;
  el.dispatchEvent(new win.Event('input', { bubbles: true, composed: true }));
  el.dispatchEvent(new win.Event('change', { bubbles: true }));
}

function labelOf(el) {
  const doc = el.ownerDocument;
  const by = str(el.getAttribute('aria-labelledby')).split(/\s+/).filter(Boolean).map((id) => doc.getElementById(id)?.textContent ?? '').join(' ');
  // a label around the control: its own words, not the control's (a <select>'s options are text in it too)
  const words = (l) => { const c = l.cloneNode(true); c.querySelectorAll('select, input, textarea, datalist, button').forEach((n) => n.remove()); return c.textContent; };
  return nameOf({ ariaLabel: el.getAttribute('aria-label'), labels: [...(el.labels ?? [])].map(words), labelledBy: by, title: el.title, placeholder: el.getAttribute('placeholder'), name: el.name });
}

function itemsOf(select) {
  return [...select.options].map((op) => {
    const g = op.parentElement?.tagName === 'OPTGROUP' ? op.parentElement : null;
    return { value: op.value, label: op.label || op.textContent, disabled: op.disabled, hidden: op.hidden, selected: op.selected, group: g ? g.label : '', groupDisabled: Boolean(g?.disabled) };
  });
}

/** What can be seen now: the window less the on-screen keyboard. */
function seen(win) {
  const vv = win.visualViewport;
  return vv ? { top: vv.offsetTop, left: vv.offsetLeft, width: vv.width, height: vv.height } : { top: 0, left: 0, width: win.innerWidth, height: win.innerHeight };
}

/** Is the framework's drop-down stylesheet on the page? (An older page has none: the bundle then adds its copy.) */
function hasPickStyles(doc) {
  const probe = doc.createElement('div');
  probe.className = 'fx-pick__panel';
  probe.hidden = true;
  doc.body.append(probe);
  const fixed = doc.defaultView.getComputedStyle(probe).position === 'fixed';
  probe.remove();
  return fixed;
}

/** Adds `css` through the CSSOM: a page's CSP drops a `<style>` with text in it, never a constructed sheet. */
function addStyles(doc, css) {
  const win = doc.defaultView;
  try {
    const sheet = new win.CSSStyleSheet();
    sheet.replaceSync(css);
    doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
    return true;
  } catch { /* no constructed sheets here: rule by rule into an empty <style> */ }
  try {
    const el = doc.createElement('style');
    doc.head.append(el);
    for (const rule of css.split(/\n(?=[.@])/)) { try { el.sheet.insertRule(rule, el.sheet.cssRules.length); } catch { /* a rule this engine can't read */ } }
    return true;
  } catch { return false; }
}

/**
 * Puts the stand-in on `win`'s page, once (a second call answers the one already there). It is off until
 * `set({ active: true })`. `css` is the framework's drop-down stylesheet, added only when the page has none. Answers
 * the object the apps call:
 *   set({ active, keys })  on or off (off closes what is open); keys: false = the window takes no typing (Phone
 *                          Connect's windows), so a long list gets no search box
 *   back()                 the phone's Back: closes an open list → true; nothing open → false (the page's own Back runs)
 *   close()                closes whatever is open (the window is going away)
 *   state()                { active, keys, open: '' | the open control's kind }
 */
function installWebPick(win, { css = '' } = {}) {
  if (win[WEBPICK_GLOBAL]?.contract === WEBPICK) return win[WEBPICK_GLOBAL];
  const doc = win.document;
  let active = false;
  let keys = true;
  let styled = false;
  /** the control whose list is open and its drop-down */
  let open = null;
  /** the control whose list was open when this tap began: the tap closes it, as the phone's own list does */
  let tappedOpen = null;
  /** a datalist's suggestions on screen */
  let suggest = null;

  const ensureStyles = () => { if (!styled && doc.body) { styled = true; if (css && !hasPickStyles(doc)) addStyles(doc, css); } };

  /** The control a tap or key is for: the element itself, or the <select> of an <option> in it. */
  const controlOf = (target) => {
    let n = target;
    while (n && n.nodeType === 1 && (n.tagName === 'OPTION' || n.tagName === 'OPTGROUP')) n = n.parentElement;
    if (!n || n.nodeType !== 1) return null;
    const kind = controlKind(n);
    return kind ? { el: n, kind } : null;
  };

  function closeAll() {
    const was = Boolean(open || suggest);
    if (open) open.handle.close(false);
    if (suggest) suggest.close();
    return was;
  }

  /**
   * Opens `el`'s list as the framework's drop-down. Its field is laid over the control, unseen, so the list is placed
   * from the control (under it, over it, or a sheet on a phone) and follows it when the page scrolls. `day`: the date
   * of a datetime-local already picked, so this is its time.
   */
  function openFor(el, kind, day = '') {
    closeAll();
    ensureStyles();
    const label = labelOf(el);
    let then = '';
    let cfg;
    if (kind === 'select') {
      const multiple = el.multiple;
      const c = selectChoices(itemsOf(el), { multiple });
      cfg = {
        options: c.options, value: c.value, multiple,
        onChange: (v) => {
          const items = [...el.options];
          if (multiple) { const on = new Set(v); c.index.forEach((i, k) => { items[i].selected = on.has(c.options[k].value); }); }
          else { const k = c.options.findIndex((o) => o.value === v); if (k >= 0) el.selectedIndex = c.index[k]; }
          announce(el);
        },
      };
    } else if (kind === 'time' || day) {
      const hours = new win.Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12 ? 12 : 24;
      const t = kind === 'time'
        ? timeChoices({ value: el.value, step: el.getAttribute('step'), min: el.min, max: el.max, hours })
        : timeChoices({ value: str(el.value).slice(11, 16), step: el.getAttribute('step'), hours });
      cfg = { options: t.options, value: t.value, onChange: (v) => { setValue(el, kind === 'time' ? v : inputValue(kind, { day, time: v })); announce(el); } };
    } else {
      const d = dateOf(kind, { value: el.value, min: el.min, max: el.max });
      cfg = {
        kind: 'date', value: d.day, min: d.min, max: d.max,
        onChange: (picked) => {
          if (kind === 'datetime-local') { then = picked; return; } // its time comes next
          setValue(el, inputValue(kind, { day: picked })); announce(el);
        },
      };
    }
    const handle = createDropdown({
      ...cfg, label, title: label, bare: true, search: keys ? 'auto' : false,
      onClose: () => {
        win.removeEventListener('scroll', follow, true);
        win.removeEventListener('resize', follow);
        win.visualViewport?.removeEventListener('resize', follow);
        win.visualViewport?.removeEventListener('scroll', follow);
        win.clearInterval(gone);
        host.remove();
        if (open?.handle === handle) open = null;
        if (!el.isConnected) return;
        if (then) { const d = then; win.setTimeout(() => openFor(el, kind, d), 0); return; }
        el.focus({ preventScroll: true });
      },
    });
    const field = handle.el;
    // the field lives in a closed shadow root: the input and change it sends never reach the page, only the control's
    const host = doc.createElement('span');
    host.setAttribute('data-axf-webpick-field', kind);
    host.attachShadow({ mode: 'closed' }).append(field);
    field.tabIndex = -1;
    field.setAttribute('aria-hidden', 'true');
    field.setAttribute('data-axf-webpick', kind);
    Object.assign(field.style, { position: 'fixed', margin: '0', padding: '0', border: '0', opacity: '0', pointerEvents: 'none' });
    const follow = () => {
      const r = el.getBoundingClientRect();
      Object.assign(field.style, { top: `${r.top}px`, left: `${r.left}px`, width: `${r.width}px`, height: `${r.height}px` });
    };
    doc.body.append(host);
    follow();
    // registered before the drop-down's own, so the field has moved when the list is placed again
    win.addEventListener('scroll', follow, true);
    win.addEventListener('resize', follow);
    win.visualViewport?.addEventListener('resize', follow);
    win.visualViewport?.addEventListener('scroll', follow);
    // the page drew again and the control is gone: its list goes with it
    const gone = win.setInterval(() => { if (!el.isConnected) handle.close(false); }, 250);
    open = { el, kind, handle };
    handle.open();
  }

  /** A datalist's suggestions under (or over) its field; the field keeps the focus and the keyboard. */
  function suggestFor(el) {
    const items = [...(el.list?.options ?? [])].map((o) => ({ value: o.value, label: o.label || o.textContent, disabled: o.disabled }));
    const shown = suggestions(items, el.value);
    if (!shown.length) { suggest?.close(); return; }
    ensureStyles();
    if (suggest?.el !== el) { suggest?.close(); suggest = suggestBox(el); }
    suggest.draw(shown);
  }

  let suggestSeq = 0;
  function suggestBox(el) {
    const id = `axf-webpick-s${++suggestSeq}`;
    const before = Object.fromEntries(['aria-expanded', 'aria-controls', 'aria-activedescendant', 'aria-autocomplete'].map((k) => [k, el.getAttribute(k)]));
    const panel = doc.createElement('div');
    panel.className = 'fx-pick__panel';
    panel.setAttribute('data-axf-webpick', 'datalist');
    const list = doc.createElement('ul');
    list.className = 'fx-pick__list';
    list.id = id;
    list.setAttribute('role', 'listbox');
    const name = labelOf(el);
    if (name) list.setAttribute('aria-label', name);
    panel.append(list);
    doc.body.append(panel);
    let shown = [];
    let activeAt = -1;
    const place = () => {
      const r = el.getBoundingClientRect();
      panel.style.maxHeight = '';
      const p = placeList({ anchor: { top: r.top, left: r.left, width: r.width, height: r.height }, bounds: seen(win), want: panel.scrollHeight });
      if (p.hidden) { box.close(); return; }
      panel.dataset.side = p.side;
      Object.assign(panel.style, { top: `${p.top}px`, left: `${p.left}px`, width: `${p.width}px`, maxHeight: `${p.maxHeight}px` });
    };
    const choose = (o) => { setValue(el, o.value); announce(el); box.close(); };
    const paintActive = () => {
      [...list.children].forEach((li, i) => li.classList.toggle('is-active', i === activeAt));
      if (activeAt >= 0) { el.setAttribute('aria-activedescendant', `${id}-${activeAt}`); list.children[activeAt]?.scrollIntoView?.({ block: 'nearest' }); }
      else el.removeAttribute('aria-activedescendant');
    };
    const onOutside = (e) => { if (!panel.contains(e.target) && e.target !== el) box.close(); };
    // the list scrolling inside itself moves nothing: placing it again then would reset its scroll under the pointer
    const onScroll = (e) => { if (!panel.contains(e.target)) place(); };
    const box = {
      el,
      draw(next) {
        shown = next;
        activeAt = -1;
        list.replaceChildren(...next.map((o, i) => {
          const li = doc.createElement('li');
          li.className = 'fx-pick__option';
          li.id = `${id}-${i}`;
          li.setAttribute('role', 'option');
          li.setAttribute('aria-selected', 'false');
          li.setAttribute('aria-posinset', String(i + 1));
          li.setAttribute('aria-setsize', String(next.length));
          const text = doc.createElement('span'); text.className = 'fx-pick__text';
          const lab = doc.createElement('span'); lab.className = 'fx-pick__label'; lab.textContent = o.label; text.append(lab);
          if (o.hint) { const hi = doc.createElement('span'); hi.className = 'fx-pick__hint'; hi.textContent = o.hint; text.append(hi); }
          li.append(text);
          li.addEventListener('pointerdown', (e) => e.preventDefault()); // the field keeps the focus
          li.addEventListener('mousedown', (e) => e.preventDefault());
          li.addEventListener('click', (e) => { e.stopPropagation(); choose(o); });
          return li;
        }));
        el.setAttribute('aria-expanded', 'true');
        el.setAttribute('aria-controls', id);
        el.setAttribute('aria-autocomplete', 'list');
        paintActive();
        place();
      },
      key(e) {
        if (e.key === 'Escape') { e.preventDefault(); box.close(); return; }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); activeAt = Math.max(0, Math.min(shown.length - 1, activeAt + (e.key === 'ArrowDown' ? 1 : -1))); paintActive(); return; }
        if (e.key === 'Enter' && activeAt >= 0) { e.preventDefault(); choose(shown[activeAt]); }
      },
      close() {
        panel.remove();
        doc.removeEventListener('pointerdown', onOutside, true);
        win.removeEventListener('scroll', onScroll, true);
        win.removeEventListener('resize', place);
        win.visualViewport?.removeEventListener('resize', place);
        for (const [k, v] of Object.entries(before)) { if (v === null) el.removeAttribute(k); else el.setAttribute(k, v); }
        if (suggest === box) suggest = null;
      },
    };
    doc.addEventListener('pointerdown', onOutside, true);
    win.addEventListener('scroll', onScroll, true);
    win.addEventListener('resize', place);
    win.visualViewport?.addEventListener('resize', place);
    return box;
  }

  // ---- the page's own taps, keys and calls, taken while on ----

  /** A finger opens the list when it lifts (a cancelled touch may send no click); the click that follows is dropped. */
  let down = null;
  let swallow = null;
  const SLOP = 10;
  const toggle = (c) => {
    const was = tappedOpen;
    tappedOpen = null;
    if (was === c.el) return; // the tap closed its own list
    openFor(c.el, c.kind);
  };
  win.addEventListener('pointerdown', (e) => {
    if (!active) return;
    tappedOpen = open?.el ?? null;
    const c = controlOf(e.target);
    down = c && c.kind !== 'datalist' && e.pointerType !== 'mouse' ? { c, x: e.clientX, y: e.clientY, id: e.pointerId } : null;
    // no focus and no list of the phone's own
    if (c && c.kind !== 'datalist') e.preventDefault();
  }, true);
  // nor the browser's own pick on the touch itself (a list box picks on a tap even when its pointerdown was cancelled).
  // A listener that may cancel a touch slows every scroll, so it is there only while the stand-in is on.
  const onTouch = (e) => {
    const c = controlOf(e.target);
    if (c && c.kind !== 'datalist' && e.cancelable) e.preventDefault();
  };
  const TOUCH = { capture: true, passive: false };
  win.addEventListener('pointercancel', () => { down = null; }, true);
  win.addEventListener('pointerup', (e) => {
    const d = down;
    down = null;
    if (!active || !d || d.id !== e.pointerId) return;
    if (Math.abs(e.clientX - d.x) > SLOP || Math.abs(e.clientY - d.y) > SLOP) return; // a scroll, not a tap
    e.preventDefault();
    swallow = { until: e.timeStamp + 800, x: e.clientX, y: e.clientY };
    toggle(d.c);
  }, true);
  win.addEventListener('mousedown', (e) => {
    if (!active) return;
    const c = controlOf(e.target);
    if (c && c.kind !== 'datalist') e.preventDefault();
  }, true);
  win.addEventListener('click', (e) => {
    if (!active) return;
    const sw = swallow;
    swallow = null;
    if (sw && e.timeStamp <= sw.until && Math.abs(e.clientX - sw.x) <= SLOP && Math.abs(e.clientY - sw.y) <= SLOP) {
      // the click a lifted finger sends after the list opened: it must not land on the list, its scrim or the page
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    const c = controlOf(e.target);
    if (!c || c.kind === 'datalist') return;
    e.preventDefault();
    toggle(c);
  }, true);
  win.addEventListener('keydown', (e) => {
    if (!active) return;
    const c = controlOf(e.target);
    if (!c) return;
    if (c.kind === 'datalist') { if (suggest?.el === c.el) suggest.key(e); else if (e.key === 'ArrowDown') suggestFor(c.el); return; }
    if (opensOn(e.key, { alt: e.altKey })) { e.preventDefault(); openFor(c.el, c.kind); }
  }, true);
  for (const type of ['focusin', 'input']) {
    win.addEventListener(type, (e) => { if (active) { const c = controlOf(e.target); if (c?.kind === 'datalist') suggestFor(c.el); } }, true);
  }
  win.addEventListener('focusout', (e) => { if (suggest && e.target === suggest.el) suggest.close(); }, true);

  // a page that opens a picker from its own code (showPicker) gets the same list
  for (const C of [win.HTMLSelectElement, win.HTMLInputElement]) {
    const own = C?.prototype?.showPicker;
    if (typeof own !== 'function') continue;
    C.prototype.showPicker = function showPicker() {
      const kind = active ? controlKind(this) : '';
      if (kind === 'datalist') { suggestFor(this); return undefined; }
      if (kind) { openFor(this, kind); return undefined; }
      return own.call(this);
    };
  }

  const api = {
    contract: WEBPICK,
    set({ active: on, keys: k } = {}) {
      if (on !== undefined && Boolean(on) !== active) {
        active = Boolean(on);
        if (active) win.addEventListener('touchstart', onTouch, TOUCH); else win.removeEventListener('touchstart', onTouch, TOUCH);
      }
      if (k !== undefined) keys = Boolean(k);
      if (!active) closeAll();
      return api.state();
    },
    back() { return closeAll() || closeOpenDropdown(); },
    close() { closeAll(); },
    state() { return { active, keys, open: open ? open.kind : suggest ? 'datalist' : '' }; },
    /** the words it shows (the drop-down's), for the apps' tests */
    words: DROPDOWN_WORDS,
  };
  Object.defineProperty(win, WEBPICK_GLOBAL, { value: api, configurable: true });
  return api;
}

/** Exported for the checks only: the rows a `<select>`'s choices make (groups after the loose ones, as dropdown@1). */
const rowsOfChoices = (items, o) => rowsOf(normalizeOptions(selectChoices(items, o).options));

installWebPick(window, { css: ".fx-pick-host { display: contents; }\n.fx-pick { display: inline-flex; align-items: center; gap: var(--fx-dens-gap-md); text-align: left; cursor: pointer; font: inherit; min-height: var(--fx-row-h); }\n.fx-pick.fx-input--sm { min-height: 0; }\n.fx-pick:disabled { cursor: not-allowed; opacity: var(--fx-opacity-disabled); }\n.fx-pick:focus-visible { border-color: var(--fx-accent); box-shadow: 0 0 0 calc(var(--fx-border-w) * 3) var(--fx-accent-soft); }\n.fx-pick[aria-invalid='true'] { border-color: var(--fx-danger); }\n.fx-pick__value { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fx-text); }\n.fx-pick__value.is-placeholder { color: var(--fx-muted); }\n.fx-pick__chev { flex: none; width: calc(var(--fx-font-size) * 0.5); height: calc(var(--fx-font-size) * 0.5); border-right: calc(var(--fx-border-w) * 2) solid var(--fx-muted); border-bottom: calc(var(--fx-border-w) * 2) solid var(--fx-muted); transform: translateY(-25%) rotate(45deg); transition: transform var(--fx-motion) var(--fx-ease); }\n.fx-pick.is-open .fx-pick__chev { transform: translateY(25%) rotate(225deg); }\n.fx-pick__panel {\n  position: fixed; z-index: 90; display: flex; flex-direction: column; overflow: hidden; box-sizing: border-box;\n  background: var(--fx-surface); color: var(--fx-text); border: var(--fx-border-w) solid var(--fx-border);\n  border-radius: var(--fx-radius-md); box-shadow: var(--fx-shadow-lg); font-size: var(--fx-type-scale-md);\n  animation: fx-pick-in var(--fx-motion) var(--fx-ease) both;\n}\n@keyframes fx-pick-in { from { opacity: 0; transform: translateY(calc(var(--fx-dens-gap-md) * -1)); } }\n.fx-pick__panel[data-side='above'] { animation-name: fx-pick-up; }\n@keyframes fx-pick-up { from { opacity: 0; transform: translateY(var(--fx-dens-gap-md)); } }\n.fx-pick__panel--sheet { top: auto; border-radius: var(--fx-radius-lg) var(--fx-radius-lg) 0 0; border-bottom: 0; padding-bottom: var(--fx-safe-bottom); animation-name: fx-pick-sheet; }\n@keyframes fx-pick-sheet { from { transform: translateY(100%); } }\n.fx-pick__scrim { position: fixed; inset: 0; z-index: 89; background: var(--fx-scrim); animation: fx-fade var(--fx-motion) ease both; }\n.fx-pick__sheethead { display: flex; align-items: center; gap: var(--fx-dens-gap-xl); padding: var(--fx-dens-gap-xl) var(--fx-dens-gap-2xl); border-bottom: var(--fx-border-w) solid var(--fx-border); position: relative; }\n.fx-pick__grip { position: absolute; top: var(--fx-dens-gap-sm); left: 50%; width: calc(var(--fx-space) * 4); height: calc(var(--fx-border-w) * 4); border-radius: var(--fx-radius-sm); background: var(--fx-border); transform: translateX(-50%); }\n.fx-pick__sheettitle { flex: 1; font-weight: 600; }\n.fx-pick__search { margin: var(--fx-dens-gap-md); width: auto; flex: none; }\n.fx-pick__list { list-style: none; margin: 0; padding: var(--fx-dens-gap-md); overflow-y: auto; overscroll-behavior: contain; outline: 0; flex: 1; min-height: 0; }\n.fx-pick__groupitems { list-style: none; margin: 0; padding: 0; }\n.fx-pick__grouphead { padding: var(--fx-dens-gap-lg) var(--fx-dens-gap-xl) var(--fx-dens-gap-sm); font-size: var(--fx-type-scale-xs); font-weight: 600; color: var(--fx-muted); text-transform: uppercase; letter-spacing: var(--fx-tracking); }\n.fx-pick__option { display: flex; align-items: center; gap: var(--fx-dens-gap-xl); padding: var(--fx-dens-gap-lg) var(--fx-dens-gap-xl); border-radius: var(--fx-radius-sm); cursor: pointer; min-height: var(--fx-dens-row-menu); }\n.fx-pick__option.is-active { background: var(--fx-accent-soft); }\n.fx-pick__option.is-selected { color: var(--fx-accent); font-weight: 600; }\n.fx-pick__option.is-disabled { cursor: not-allowed; opacity: var(--fx-opacity-disabled); }\n.fx-pick__option.is-none .fx-pick__label { color: var(--fx-muted); font-style: italic; }\n.fx-pick__mark { flex: none; width: calc(var(--fx-font-size) * 0.9); height: calc(var(--fx-font-size) * 0.9); display: inline-flex; align-items: center; justify-content: center; }\n.fx-pick__option.is-selected .fx-pick__mark::after { content: ''; width: calc(var(--fx-font-size) * 0.3); height: calc(var(--fx-font-size) * 0.55); border-right: calc(var(--fx-border-w) * 2) solid currentColor; border-bottom: calc(var(--fx-border-w) * 2) solid currentColor; transform: translateY(-15%) rotate(45deg); }\n.fx-pick__mark--box { border: var(--fx-border-w) solid var(--fx-border); border-radius: var(--fx-radius-sm); }\n.fx-pick__option.is-selected .fx-pick__mark--box { background: var(--fx-accent); border-color: var(--fx-accent); color: var(--fx-accent-text); }\n.fx-pick__icon { flex: none; display: inline-flex; color: var(--fx-muted); }\n.fx-pick__text { display: flex; flex-direction: column; min-width: 0; flex: 1; }\n.fx-pick__label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.fx-pick__hint { font-size: var(--fx-type-scale-xs); color: var(--fx-muted); font-weight: normal; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.fx-pick__state { display: flex; align-items: center; gap: var(--fx-dens-gap-lg); padding: var(--fx-dens-gap-xl); color: var(--fx-muted); }\n.fx-pick__spinner { width: var(--fx-font-size); height: var(--fx-font-size); border-radius: 50%; border: calc(var(--fx-border-w) * 2) solid var(--fx-border); border-top-color: var(--fx-accent); animation: fx-pick-spin calc(var(--fx-motion) * 6) linear infinite; }\n@keyframes fx-pick-spin { to { transform: rotate(360deg); } }\n.fx-pick__monthbar { display: flex; align-items: center; justify-content: space-between; gap: var(--fx-dens-gap-md); padding-bottom: var(--fx-dens-gap-md); }\n.fx-pick__monthtitle { font-weight: 600; }\n.fx-pick__days { border-collapse: collapse; width: 100%; }\n.fx-pick__days th { font-size: var(--fx-type-scale-xs); color: var(--fx-muted); font-weight: 600; padding: var(--fx-dens-gap-sm); }\n.fx-pick__days td { padding: 0; text-align: center; }\n.fx-pick__day { all: unset; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; width: 100%; min-height: calc(var(--fx-row-h) * 0.9); border-radius: var(--fx-radius-sm); cursor: pointer; }\n.fx-pick__day:hover:not(:disabled) { background: var(--fx-accent-soft); }\n.fx-pick__day:focus-visible { outline: calc(var(--fx-border-w) * 2) solid var(--fx-focus); outline-offset: calc(var(--fx-border-w) * -2); }\n.fx-pick__day.is-out { color: var(--fx-muted); }\n.fx-pick__day.is-today { font-weight: 600; box-shadow: inset 0 0 0 var(--fx-border-w) var(--fx-accent); }\n.fx-pick__day.is-selected { background: var(--fx-accent); color: var(--fx-accent-text); }\n.fx-pick__day:disabled { cursor: not-allowed; opacity: var(--fx-opacity-disabled); }\n.fx-pick__ask { z-index: 95; }\n.fx-pick__askfoot { display: flex; justify-content: flex-end; gap: var(--fx-dens-gap-xl); padding: var(--fx-dens-gap-2xl) var(--fx-dens-gap-3xl); border-top: var(--fx-border-w) solid var(--fx-border); }\n@media (pointer: coarse) {\n  .fx-pick, .fx-pick.fx-input--sm, .fx-pick__option, .fx-pick__day { min-height: max(var(--fx-row-h), 2.75rem); }\n  .fx-pick__sheethead .fx-btn, .fx-pick__monthbar .fx-btn { min-height: max(var(--fx-row-h), 2.75rem); min-width: max(var(--fx-row-h), 2.75rem); }\n}\n@media (prefers-reduced-motion: reduce) {\n  .fx-pick__panel, .fx-pick__scrim, .fx-pick__spinner { animation: none; }\n  .fx-pick__chev { transition: none; }\n}" });
})();
})();
