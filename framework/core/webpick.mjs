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
import { DROPDOWN_WORDS, closeOpenDropdown, createDropdown, matches, normalizeOptions, placeList, rowsOf, timeOptions } from './dropdown.mjs';

export const WEBPICK = 'webpick@1';
/** The object the apps talk to on the page's `window`. */
export const WEBPICK_GLOBAL = 'axfWebPick';
/** Input types whose picker is the phone's own dialog. */
export const PICKER_TYPES = Object.freeze(['date', 'time', 'datetime-local', 'month', 'week']);

const str = (v) => (v === undefined || v === null ? '' : String(v));
const pad2 = (n) => String(n).padStart(2, '0');

/**
 * What a control is, for this file: `select`, a picker input type (`date`, `time`, `datetime-local`, `month`,
 * `week`), `datalist` (a text field with a list of suggestions), or '' (left alone: anything else, a disabled control,
 * a read-only field). `el` is anything with `tagName`, `type`, `disabled`, `readOnly` and `getAttribute` (a DOM element).
 */
export function controlKind(el) {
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
export function selectChoices(items, { multiple = false } = {}) {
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
export function weekOf(day) {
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
export function mondayOf(week) {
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
export function dateOf(kind, { value = '', min = '', max = '' } = {}) {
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
export function inputValue(kind, { day = '', time = '' } = {}) {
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
export function timeChoices({ value = '', step = '', min = '', max = '', hours = 24 } = {}) {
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
export function suggestions(items, typed) {
  const opts = normalizeOptions(items.filter((it) => !it.disabled).map((it) => ({ value: str(it.value), label: str(it.value), hint: str(it.label) !== str(it.value) ? str(it.label) : '' })));
  const t = str(typed).trim();
  // the one suggestion that is exactly what is typed is not offered again
  return opts.filter((o) => matches(o, t)).filter((o, _i, all) => !(all.length === 1 && o.value === t));
}

/** Whether a key opens a closed control's list (the keys Android's own list opens on). */
export function opensOn(key, { alt = false } = {}) {
  return key === 'Enter' || key === ' ' || key === 'F4' || (alt && (key === 'ArrowDown' || key === 'ArrowUp'));
}

/**
 * The accessible name of a control, from what the page gave it: aria-label, then its labels, then aria-labelledby,
 * title, placeholder, name. Plain data in (`{ ariaLabel, labels: [text], labelledBy, title, placeholder, name }`).
 */
export function nameOf({ ariaLabel = '', labels = [], labelledBy = '', title = '', placeholder = '', name = '' } = {}) {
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
export function installWebPick(win, { css = '' } = {}) {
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
export const rowsOfChoices = (items, o) => rowsOf(normalizeOptions(selectChoices(items, o).options));
