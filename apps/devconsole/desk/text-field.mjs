/* ---- the shared text field (text-field@1), and text that is only read ---- */

/**
 * Every text field of the desktop, its pages and its plugins' pages is made here, never an `<input>` or a `<textarea>`
 * of a page's own (an `<input>` never wraps: a long name runs off its side). The rules are the framework's
 * (framework/core/text-field.ts); a part of the page's script imports nothing, so they are carried here in plain
 * script, and framework/core/text-field.test.ts runs both over the same cases and fails when they differ.
 *
 *   deskField({ kind, value, … })   a field. `kind` is what the page calls it (`text`, `area`, `number`, `search`,
 *                                   `password`, or `value` / `lines` / `line` outright); `multiline: true` says it
 *                                   outright too. It answers `value` and sends `input` and `change` like the
 *                                   `<input>` or `<textarea>` it takes the place of, so a form reads it the same way.
 *       one value (a name, a title)   wraps and grows, stays one value: Enter runs `onEnter` and never makes a line
 *                                     break; a pasted line break is a space.
 *       lines (step text, notes, …)   Enter makes a new line (Ctrl or the command key with Enter runs `onEnter`);
 *                                     line breaks are kept; the box grows with the text.
 *       one line (search, number, …)  an `<input>` as before: wrapping does nothing for it.
 *   deskCode(text, { label, address })   code or a log: it wraps, with a small Wrap switch for the lines whole.
 *   deskName(text, { compact })          a name that is only read: whole, wrapped. `compact`: it may stop after three
 *                                        lines, and opens whole on a tap.
 *   deskShort(node, name)                a tab, a dock item or a small chip may still shorten: the whole name is its
 *                                        tip, and a held finger says it.
 *
 * A field starts one line high and grows to eight lines, then scrolls inside (the stylesheet does it where the
 * browser sizes a field by what is in it; elsewhere the lines are counted here). While something is typed, the
 * cursor and the scroll place are noted; a draw that makes the field again hands them to the new one, so a live
 * update never moves them. Nothing is kept beyond the page: no browser storage.
 */
const TEXT_FIELD_MAX_LINES = 8;
const TEXT_ONE_LINE_KINDS = ['search', 'number', 'date', 'time', 'datetime', 'datetime-local', 'month', 'week', 'password', 'color', 'range'];
const TEXT_LINES_KINDS = ['lines', 'area', 'textarea', 'multiline', 'text-long', 'step', 'steps', 'note', 'notes', 'description', 'rule', 'rules', 'reason', 'message', 'prompt', 'body', 'comment', 'code', 'log'];
const TEXT_BREAKS = /[ \t]*(?:\r\n|[\n\r\u000b\u000c\u0085\u2028\u2029])+[ \t]*/g;

/** The kind of field something is drawn as: `value`, `lines` or `line`. */
function textFieldKind(ask) {
  const a = typeof ask === 'string' ? { kind: ask } : ask ?? {};
  const names = [a.kind, a.type].map((n) => String(n ?? '').trim().toLowerCase()).filter(Boolean);
  if (names.some((n) => TEXT_ONE_LINE_KINDS.includes(n))) return 'line';
  if (a.multiline === true) return 'lines';
  if (a.multiline === false) return 'value';
  if (names.some((n) => TEXT_LINES_KINDS.includes(n))) return 'lines';
  return 'value';
}

/** Text as a field of this kind holds it: one value has no line break (a run of them is one space), lines keep theirs. */
function textFieldClean(kind, text, max) {
  let t = text === null || text === undefined ? '' : String(text);
  if (kind === 'lines') t = t.replace(/\r\n?/g, '\n');
  else t = t.replace(TEXT_BREAKS, ' ');
  if (typeof max === 'number' && max > 0 && t.length > max) t = t.slice(0, max);
  return t;
}

/** What a field holds after something was typed or pasted, and where the cursor is then (on the letter it was on). */
function textFieldSettle(kind, text, place, max) {
  const raw = text === null || text === undefined ? '' : String(text);
  const value = textFieldClean(kind, raw, max);
  const at = (n) => Math.min(value.length, textFieldClean(kind, raw.slice(0, Math.max(0, Math.min(raw.length, n)))).length);
  return { value, start: at(place.start), end: at(place.end), changed: value !== raw };
}

/** What a key does in a field: `send`, `line` (a new line) or `pass` (the key's own). */
function textFieldKey(kind, k) {
  if (k.key !== 'Enter' || k.composing) return 'pass';
  if (kind === 'lines') return k.ctrl || k.meta ? 'send' : 'line';
  return 'send';
}

/** How high a field is for text that takes `lines` lines on the screen, and whether it scrolls inside. */
function textFieldRows(lines, max = TEXT_FIELD_MAX_LINES) {
  const top = Math.max(1, Math.floor(Number.isFinite(max) ? max : TEXT_FIELD_MAX_LINES));
  const n = Math.max(1, Math.ceil(Number.isFinite(lines) ? lines : 1));
  return { rows: Math.min(n, top), scrolls: n > top };
}

/** Where the cursor and the scroll were, fitted to the field a draw made. */
function textFieldPlace(place, length) {
  const len = Math.max(0, Math.floor(length));
  const clamp = (n) => Math.max(0, Math.min(len, Math.floor(Number.isFinite(n) ? n : 0)));
  const start = clamp(place.start);
  return { start, end: Math.max(start, clamp(place.end)), direction: place.direction ?? 'none', scrollTop: Math.max(0, Number.isFinite(place.scrollTop) ? place.scrollTop : 0) };
}

/* ---- the field ---- */

/** Every field made here: its kind and what it was made from. */
const deskFields = new WeakMap();
/** Where the cursor and the scroll are in the field being typed in, by its address in its window. */
const deskTyping = new Map();
let deskFieldWatch = null;
let deskFieldSizes = null;

/** Whether the browser sizes a field by what is in it (then the stylesheet alone grows the field). */
function textFieldSizesItself() {
  if (deskFieldSizes === null) { try { deskFieldSizes = Boolean(globalThis.CSS?.supports?.('field-sizing', 'content')); } catch { deskFieldSizes = false; } }
  return deskFieldSizes;
}

/** Where the browser does not grow a field by itself: count the lines its text takes and show that many, up to eight. */
function fitTextField(node) {
  try {
    if (textFieldSizesItself() || !node.isConnected || !deskFields.has(node)) return;
    const cs = getComputedStyle(node);
    const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5;
    const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const had = node.rows;
    const top = node.scrollTop;
    node.rows = 1;
    const { rows } = textFieldRows(Math.round((node.scrollHeight - pad) / line));
    node.rows = rows;
    if (rows === had) node.scrollTop = top;
  } catch { /* the field stays as high as it was */ }
}

const textFieldKeyOf = (node) => `${node.closest?.('[data-axf-window-key]')?.getAttribute('data-axf-window-key') ?? ''}|${node.getAttribute('data-axf-target') ?? node.id ?? ''}`;

/** Note where the cursor and the scroll are in the field that has the keyboard. */
function noteTyping(node) {
  try {
    if (!node.isConnected || document.activeElement !== node) return;
    deskTyping.set(textFieldKeyOf(node), { node, start: node.selectionStart ?? 0, end: node.selectionEnd ?? 0, direction: node.selectionDirection ?? 'none', scrollTop: node.scrollTop });
  } catch { /* nothing noted */ }
}

/** A field a draw made in place of the one being typed in takes its cursor and its scroll place. */
function takeTyping(node) {
  try {
    const key = textFieldKeyOf(node);
    const was = deskTyping.get(key);
    if (!was || was.node === node) return;
    if (was.node.isConnected) { deskTyping.delete(key); return; }
    const p = textFieldPlace(was, node.value.length);
    const put = () => { fitTextField(node); node.setSelectionRange(p.start, p.end, p.direction); node.scrollTop = p.scrollTop; };
    put();
    deskTyping.set(key, { node, ...p });
    // (the draw may set the cursor itself after handing the keyboard over: the scroll place is put back after it too)
    queueMicrotask(() => { try { if (node.isConnected && document.activeElement === node) { put(); } } catch { /* as it is */ } });
  } catch { /* the new field starts at its beginning */ }
}

/**
 * One text field. It answers `value` and sends `input` and `change` like the element it takes the place of.
 *   kind         what the page calls the field (see the top of this file); `multiline` says many lines outright
 *   value        what is in it            placeholder, max (characters), required, disabled
 *   id, address, command, label, describedBy   the same as every control: its id, its console-control address, the
 *                command it runs, its name for a screen reader (when no <label for> names it), its hint's id
 *   className    the framework's classes (`fx-input fx-field__input` unless said), size: 'sm' for the small field
 *   enterHint    the phone keyboard's Enter key (`done`, `send`, `search`)
 *   onEnter(node, event)   Enter in a value or a one-line field; Ctrl or the command key with Enter in a lines field
 *   onInput(value, node), onChange(value, node)   as the events of the same names
 */
function deskField({ kind = 'text', multiline, value = '', id, className = 'fx-input fx-field__input', size, address, command, label, describedBy, placeholder, max, required, disabled, enterHint, onEnter, onInput, onChange } = {}) {
  const k = textFieldKind({ kind, multiline });
  const limit = typeof max === 'number' && max > 0 ? Math.floor(max) : undefined;
  const cls = `${className}${size === 'sm' ? ' fx-input--sm' : ''}`;
  const common = { id, 'data-axf-target': address, 'data-axf-command': command, 'aria-label': label, 'aria-describedby': describedBy, 'aria-required': required ? 'true' : undefined, placeholder, autocomplete: 'off', enterkeyhint: enterHint };
  const made = { kind: k, onEnter, onInput, onChange };
  let node;
  if (k === 'line') {
    const named = String(kind ?? '').trim().toLowerCase();
    // a date or a time is typed as text here: its picker is the framework's own, never the browser's
    const type = named === 'number' || named === 'range' ? 'number' : named === 'search' || named === 'password' ? named : 'text';
    node = el('input', cls, { ...common, type, 'data-axf-textfield': 'line', inputmode: type === 'number' ? 'numeric' : undefined, maxlength: limit && type !== 'number' ? String(limit) : undefined });
    node.value = String(value ?? '');
    node.addEventListener('keydown', (e) => {
      if (textFieldKey('line', { key: e.key, composing: e.isComposing || e.keyCode === 229 }) !== 'send') return;
      if (made.onEnter) { e.preventDefault(); made.onEnter(node, e); }
    });
  } else {
    node = el('textarea', `${cls} amberx-textfield`, { ...common, rows: '1', wrap: 'soft', 'data-axf-textfield': k, 'aria-multiline': k === 'lines' ? 'true' : 'false', maxlength: limit ? String(limit) : undefined, enterkeyhint: enterHint ?? (k === 'lines' ? 'enter' : undefined) });
    // `value` is the field's own: what is put in is cleaned for its kind, so one value never holds a line break
    const own = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value');
    const read = () => own.get.call(node);
    const write = (v) => own.set.call(node, v);
    Object.defineProperty(node, 'value', { configurable: true, enumerable: true, get: () => textFieldClean(k, read()), set: (v) => { write(textFieldClean(k, v, limit)); fitTextField(node); } });
    write(textFieldClean(k, value, limit));
    let composing = false;
    const settle = () => {
      const raw = read();
      const s = textFieldSettle(k, raw, { start: node.selectionStart ?? raw.length, end: node.selectionEnd ?? raw.length }, limit);
      if (s.changed) { const top = node.scrollTop; write(s.value); node.setSelectionRange(s.start, s.end); node.scrollTop = top; }
    };
    node.addEventListener('compositionstart', () => { composing = true; });
    node.addEventListener('compositionend', () => { composing = false; settle(); fitTextField(node); noteTyping(node); });
    node.addEventListener('keydown', (e) => {
      const does = textFieldKey(k, { key: e.key, shift: e.shiftKey, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey, composing: composing || e.isComposing || e.keyCode === 229 });
      if (does !== 'send') return;
      // Enter never makes a line break in one value; what it does instead is the page's (save, or send the form)
      e.preventDefault();
      made.onEnter?.(node, e);
    });
    // (this listener is the first on the field, so whoever listens after it reads the cleaned text)
    node.addEventListener('input', () => { if (!composing) settle(); fitTextField(node); noteTyping(node); });
    for (const name of ['keyup', 'pointerup', 'select', 'scroll']) node.addEventListener(name, () => noteTyping(node), { passive: true });
    let byHand = false;
    node.addEventListener('pointerdown', () => { byHand = true; }, { passive: true });
    node.addEventListener('focus', () => {
      // a tap puts the cursor where the finger is; only a field a draw handed the keyboard to takes the old place
      if (byHand) { byHand = false; deskTyping.delete(textFieldKeyOf(node)); } else takeTyping(node);
      fitTextField(node);
      noteTyping(node);
    });
    node.addEventListener('blur', () => {
      byHand = false;
      // left by the person: the place is forgotten. Taken away by a draw: it is kept for the field drawn in its place
      if (node.isConnected && !(typeof painting !== 'undefined' && painting) && deskTyping.get(textFieldKeyOf(node))?.node === node) deskTyping.delete(textFieldKeyOf(node));
    });
    if (!textFieldSizesItself() && typeof ResizeObserver !== 'undefined') {
      deskFieldWatch ??= new ResizeObserver((all) => { for (const e of all) fitTextField(e.target); });
      deskFieldWatch.observe(node);
    }
  }
  node.addEventListener('input', () => made.onInput?.(node.value, node));
  node.addEventListener('change', () => made.onChange?.(node.value, node));
  if (disabled) node.disabled = true;
  deskFields.set(node, made);
  return node;
}

/* ---- code and logs: wrapped, with a small Wrap switch ---- */

/** Whether a block of code wraps, by its address: as it was last switched on this page (wrapped unless switched off). */
const deskCodeWrap = new Map();

/**
 * Code or a log. It wraps (a long line, link, path or id breaks instead of pushing the page sideways); the small Wrap
 * switch above it shows the lines whole, scrolled sideways inside the block. `text` is the text or a node that holds
 * it; `label` names the block ("Log", "Diff"); `address` is its console-control address (the switch is
 * `<address>/switch:wrap`), and what was switched stays through the page's draws.
 */
function deskCode(text, { label = 'Code', address, className = '', wrap } = {}) {
  const on = address && deskCodeWrap.has(address) ? deskCodeWrap.get(address) : wrap !== false && wrap !== 'off';
  const block = el('pre', 'fx-code', { tabindex: '0', role: 'group', 'aria-label': label });
  block.append(text ?? '');
  const input = el('input', 'fx-switch__input', { type: 'checkbox', role: 'switch', 'aria-label': `Wrap the lines of ${label}`, 'data-axf-target': address ? `${address}/switch:wrap` : undefined });
  input.checked = on;
  const box = el('div', `amberx-code${className ? ` ${className}` : ''}`, { 'data-wrap': on ? 'on' : 'off', 'data-axf-target': address },
    el('div', 'amberx-code__bar', {},
      el('label', 'fx-switchrow fx-switchrow--bare', { title: 'Wrap: on, long lines break to fit. Off, lines stay whole and the block scrolls sideways.' },
        el('span', 'fx-switchrow__label', {}, 'Wrap'),
        el('span', 'fx-switch', {}, input, el('span', 'fx-switch__track', { 'aria-hidden': 'true' }, el('span', 'fx-switch__thumb', {}))))),
    block);
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('change', (e) => {
    e.stopPropagation();
    box.setAttribute('data-wrap', input.checked ? 'on' : 'off');
    if (address) deskCodeWrap.set(address, input.checked);
  });
  return box;
}

/* ---- names that are only read ---- */

const NAME_ROW = 'button, a, summary, [data-fx-row], [role="button"], [role="tab"], [role="menuitem"], [role="option"]';
let deskNameWatch = null;

/** A compact name that is cut off and in no row of its own can be opened: it says so to the keyboard and a screen reader. */
function markName(node) {
  try {
    if (!node.isConnected) return;
    const open = node.hasAttribute('data-open');
    const cut = !open && node.scrollHeight > node.clientHeight + 1;
    const inRow = Boolean(node.parentElement?.closest(NAME_ROW));
    if ((cut || open) && !inRow) {
      node.setAttribute('data-cut', '');
      node.setAttribute('tabindex', '0');
      node.setAttribute('role', 'button');
      node.setAttribute('aria-expanded', open ? 'true' : 'false');
      node.setAttribute('title', open ? 'Show less' : 'Show the whole name');
    } else for (const a of ['data-cut', 'tabindex', 'role', 'aria-expanded', 'title']) node.removeAttribute(a);
  } catch { /* the name stays as it is */ }
}

/**
 * A name (or any text) that is only read: shown whole and wrapped, never cut off with dots. `compact` (a dense list):
 * it may stop after three lines; a tap, Enter or Space opens it whole, and again closes it. In a row that is pressed
 * itself (it opens the item, where the name is whole) the name takes no press of its own. `lines: true` keeps the
 * text's own line breaks.
 */
function deskName(text, { compact = false, tag = 'span', className = '', lines = false } = {}) {
  const node = el(tag, `${className ? `${className} ` : ''}amberx-wrap`, { 'data-lines': compact ? '3' : undefined, 'data-keep-lines': lines ? '' : undefined }, String(text ?? ''));
  if (!compact) return node;
  const flip = (e) => {
    if (!node.hasAttribute('data-cut')) return;
    e.preventDefault();
    e.stopPropagation();
    node.toggleAttribute('data-open');
    markName(node);
  };
  node.addEventListener('click', flip);
  node.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') flip(e); });
  if (typeof ResizeObserver !== 'undefined') {
    deskNameWatch ??= new ResizeObserver((all) => { for (const e of all) markName(e.target); });
    deskNameWatch.observe(node);
  }
  return node;
}

/**
 * What may still shorten (a tab, a dock item, a small chip): one line, cut off with dots, and the whole name is its
 * tip for a mouse and is said when a finger is held on it. Give it the element that holds the name.
 */
function deskShort(node, name) {
  const whole = String(name ?? node.textContent ?? '');
  node.classList.add('amberx-short');
  node.setAttribute('data-axf-whole', whole);
  if (!node.getAttribute('title')) node.setAttribute('title', whole);
  return node;
}

let shortHold = 0;
const dropShortHold = () => { clearTimeout(shortHold); shortHold = 0; };
/** A finger held on a shortened name says the whole of it (only when it is cut off). */
function watchShortNames(doc = document) {
  doc.addEventListener('pointerdown', (e) => {
    dropShortHold();
    const node = e.pointerType === 'mouse' ? null : e.target?.closest?.('[data-axf-whole]');
    if (!node || node.scrollWidth <= node.clientWidth) return;
    shortHold = setTimeout(() => { shortHold = 0; if (node.isConnected) toast(node.getAttribute('data-axf-whole'), 'info'); }, 600);
  }, { passive: true });
  for (const name of ['pointerup', 'pointercancel', 'pointermove', 'scroll']) doc.addEventListener(name, (e) => { if (name !== 'pointermove' || Math.abs(e.movementX) + Math.abs(e.movementY) > 6) dropShortHold(); }, { passive: true, capture: true });
}
if (typeof document !== 'undefined') watchShortNames();
