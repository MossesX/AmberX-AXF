/* ------------------------------------------------------------------ the screen the windows fit on */

let fitted = '';

/** Tell the shell how big the screen is and which part of it windows may use (everything above the dock). */
function fit(view, commands) {
  const command = commands.get('amberx.windows.fit');
  if (!command) return;
  const box = $('amberx-main').getBoundingClientRect();
  const size = { width: Math.round(window.innerWidth), height: Math.round(window.innerHeight), work: { x: Math.round(box.left), y: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) } };
  const now = JSON.stringify(size);
  // while another command is on its way this one would be dropped: the next draw asks again
  if (busy || now === fitted || !size.work.width || !size.work.height) return;
  fitted = now;
  void run(command.id, size, true);
}
let settle = 0;
const resettle = () => { clearTimeout(settle); settle = setTimeout(() => { stamp(); void draw(); }, 200); };
window.addEventListener('resize', resettle);
// the room above the dock can change with no resize of the page: a tab of the Android console app laid out before it
// is shown, the keyboard, the dock growing a row of dots. Watching the room itself catches them all.
if (typeof ResizeObserver === 'function') new ResizeObserver(resettle).observe($('amberx-main'));

/** What the shell last said, and when; `paint` draws it again without asking (a menu opening, a press being armed). */
let shown = null;
let shownAt = 0;
/** The screens whose failure was already logged (said once each, however often they are drawn). */
const reportedScreens = new Set();

/** How many times in a row the shell did not answer, and the timer of the next try. */
let away = 0;
let again = 0;

/** What the shell last said, as text: a page's own refresh that brought nothing new draws nothing (nothing jumps, nothing starts again). */
let shownKey = '';

async function draw(onlyIfChanged = false) {
  const view = await ask('api/shell');
  if (view.away) {
    // the shell is away: what is on screen stays (a desktop is never wiped for a blip), and it is asked again by itself
    away += 1;
    pageErrors.report('shell', 'The shell did not answer (GET api/shell).');
    // said once, and not on top of what a command that just failed already said
    // an open screen says it itself, at its top (and keeps saying it until the shell is back): painted once, when it starts
    endLoading();
    if (!shown?.ok) { shown = view; paint(); } else if (away === 1) { if (!busy && !Object.values(shown.appScreens ?? {}).some((x) => x?.ok)) toast(view.message, 'warning'); paint(); }
    clearTimeout(again);
    again = setTimeout(() => { void draw(); }, retryDelay(away));
    return;
  }
  const key = JSON.stringify(view);
  if (onlyIfChanged && !away && key === shownKey && !busy) { schedulePageRefresh(shown); return; }
  shownKey = key;
  away = 0;
  clearTimeout(again);
  endLoading();
  shown = view;
  shownAt = Date.now();
  if (view.deskLeave) heardLeave(view.deskLeave);
  paint();
  // the desktop opened on this page: the tips come up if it is time (once a load, never over something open)
  arriveSoon();
  // what could not be logged while the shell was away goes now
  void pageErrors.flush();
}
// the network came back, or the tab is in front again: ask now instead of waiting for the timer
const wake = () => { if (document.visibilityState === 'hidden') return; if (away) void draw(); else if (shown?.ok) schedulePageRefresh(shown); };
window.addEventListener('online', wake);
document.addEventListener('visibilitychange', wake);

/* ---- the on-screen keyboard (touch screens only): it comes up when a field is pressed, and stays closed when closed ---- */

/**
 * On a touch screen, giving a field the keyboard's focus from the page can bring the on-screen keyboard up. So the
 * page keeps note of whether the keyboard is the person's: it is from the moment they press (or step into) a field,
 * until they close it (the screen gets its room back while the field still has the focus) or leave the field. While
 * it is not theirs, a draw or a dialog that puts the focus in a field does it quietly: the field has the focus and
 * the caret, and no keyboard comes up until it is pressed. A computer never takes this path.
 */
let keysUp = false;
/** The least room the screen had while the keyboard was the person's, and how wide it was then (a turned phone starts again). */
let keysLow = 0;
let keysWide = 0;
/** Whether the page itself is moving the focus right now (not the person). */
let placing = false;
/** The field that had the focus when the page went out of sight: coming back to it is not a press. */
let awayField = null;
/** Fields given the focus quietly, with the `inputmode` each had before. */
const quietFields = new WeakMap();
/** How much room has to come back before the keyboard counts as closed (an address bar sliding away is far less). */
const KEYS_SHUT_ROOM = 120;

function touchScreen() {
  try { return window.matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints > 0 && window.matchMedia('(hover: none)').matches); } catch { return false; }
}
const NOT_TYPED_IN = ['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image', 'hidden'];
/** Whether the on-screen keyboard comes up for this control. */
const typesIn = (n) => Boolean(n) && (n.tagName === 'TEXTAREA' || (n.tagName === 'INPUT' && !NOT_TYPED_IN.includes(n.type)) || n.isContentEditable === true);
const roomNow = () => window.visualViewport?.height ?? window.innerHeight;
const keysMine = () => { keysUp = true; keysLow = roomNow(); keysWide = window.innerWidth; };
/** A quiet field is an ordinary one again (it is being pressed). */
function wakeField(n) {
  if (!quietFields.has(n)) return;
  const was = quietFields.get(n);
  quietFields.delete(n);
  if (was === null) n.removeAttribute('inputmode'); else n.setAttribute('inputmode', was);
}
/**
 * Give a control the focus as the page (never counted as a press). On a touch screen a field gets it without the
 * keyboard, unless the keyboard is already up because the person pressed a field.
 */
function placeFocus(node) {
  placing = true;
  try {
    if (touchScreen() && typesIn(node) && !keysUp && !quietFields.has(node)) {
      quietFields.set(node, node.getAttribute('inputmode'));
      node.setAttribute('inputmode', 'none');
    }
    node.focus({ preventScroll: true });
  } finally { placing = false; }
}
document.addEventListener('pointerdown', (e) => {
  const field = e.target?.closest?.('input, textarea, [contenteditable]');
  if (!typesIn(field)) return;
  wakeField(field);
}, true);
// (a tap, not a finger sliding over the field to scroll)
document.addEventListener('click', (e) => { if (typesIn(e.target?.closest?.('input, textarea, [contenteditable]')) && touchScreen()) keysMine(); }, true);
document.addEventListener('focusin', (e) => {
  if (e.target === awayField) { awayField = null; return; }
  if (placing || quietFields.has(e.target) || !typesIn(e.target) || !touchScreen()) return;
  keysMine();
});
document.addEventListener('focusout', (e) => {
  // (a field a draw takes away was not left; neither was one the page moves the focus from)
  if (painting || placing || !typesIn(e.target)) return;
  if (!document.hasFocus()) { awayField = e.target; return; }
  if (!typesIn(e.relatedTarget)) keysUp = false;
});
/** The room changed: with the keyboard up, much more room than its least means the person closed it. */
function keysRoom() {
  if (!keysUp) return;
  const room = roomNow();
  if (window.innerWidth !== keysWide) { keysWide = window.innerWidth; keysLow = room; return; }
  if (room < keysLow) keysLow = room;
  else if (room - keysLow > KEYS_SHUT_ROOM) keysUp = false;
}
window.addEventListener('resize', keysRoom);
window.visualViewport?.addEventListener?.('resize', keysRoom);

/**
 * Everything is drawn again with every answer. What must outlive a draw is noted before it and put back after: the
 * control that had the keyboard keeps it (with its caret; on a touch screen whose keyboard the person closed, it keeps
 * the focus and the keyboard stays closed), and the filters stay scrolled where they were. Never the
 * reason a draw fails: whatever goes wrong here is skipped.
 */
function keepPlace() {
  try {
    const had = document.activeElement?.getAttribute?.('data-axf-target') ? document.activeElement : null;
    const key = had?.getAttribute('data-axf-target');
    const caret = had && typeof had.selectionStart === 'number' ? [had.selectionStart, had.selectionEnd] : null;
    const screen = had?.closest?.('[data-axf-screen]')?.getAttribute('data-axf-screen');
    const hadWin = had?.closest?.('[data-axf-window-key]')?.getAttribute('data-axf-window-key') ?? '';
    // (each by the window it is in: two windows of one app keep their own scroll)
    const winOf = (n) => n.closest?.('[data-axf-window-key]')?.getAttribute('data-axf-window-key') ?? '';
    const scrolled = [...document.querySelectorAll(':is([data-axf-pane="side"], [data-axf-pane="list"], [data-axf-pane="detail"]) > .fx-panes__body')].map((n) => [n.closest('[data-axf-screen]')?.getAttribute('data-axf-screen'), n.parentElement.getAttribute('data-axf-pane'), n.scrollTop, n.parentElement.getAttribute('data-axf-item') ?? '', winOf(n)]);
    // a page (page@1) and its dialog, and a settings page's dialog, stay scrolled where they were
    const pages = [...document.querySelectorAll('[data-axf-page] > .fx-page__body, [data-axf-page-dialog] > .fx-dialog__body, [data-axf-settings-dialog] > .fx-dialog__body, .fx-statusbadges, .fx-pagenav__bar')].map((n) => [n.parentElement.getAttribute('data-axf-page') ?? n.parentElement.getAttribute('data-axf-page-dialog') ?? n.parentElement.getAttribute('data-axf-settings-dialog') ?? n.getAttribute('data-axf-target') ?? n.parentElement.getAttribute('data-axf-target'), n.className, n.scrollTop, n.scrollLeft, winOf(n)]);
    return () => {
      try {
        for (const [id, cls, top, left, win] of pages) {
          if (!top && !left) continue;
          const n = [...document.querySelectorAll('[data-axf-page] > .fx-page__body, [data-axf-page-dialog] > .fx-dialog__body, [data-axf-settings-dialog] > .fx-dialog__body, .fx-statusbadges, .fx-pagenav__bar')].find((x) => x.className === cls && winOf(x) === win && (x.parentElement.getAttribute('data-axf-page') ?? x.parentElement.getAttribute('data-axf-page-dialog') ?? x.parentElement.getAttribute('data-axf-settings-dialog') ?? x.getAttribute('data-axf-target') ?? x.parentElement.getAttribute('data-axf-target')) === id);
          if (n) { n.scrollTop = top; n.scrollLeft = left; }
        }
        for (const [app, pane, top, item, win] of scrolled) { const n = top && [...document.querySelectorAll(`[data-axf-screen="${app}"] [data-axf-pane="${pane}"] > .fx-panes__body`)].find((x) => winOf(x) === win); if (n && (n.parentElement.getAttribute('data-axf-item') ?? '') === item) n.scrollTop = top; }
        if (!had || had.isConnected) return;
        // a control that is gone (a chip taken off, Clear all) hands the keyboard to the next chip, else the first row
        const same = [...document.querySelectorAll('[data-axf-target]')].filter((n) => n.getAttribute('data-axf-target') === key && !n.disabled);
        const next = (same.find((n) => winOf(n) === hadWin) ?? same[0])
          ?? (screen ? document.querySelector(`[data-axf-screen="${screen}"] .fx-panes__chips button`) ?? document.querySelector(`[data-axf-screen="${screen}"] .fx-panes__rows .fx-panes__open`) : null);
        if (!next) return;
        // (on a touch screen with the keyboard closed, the field has the focus again and the keyboard stays closed)
        placeFocus(next);
        if (caret && typeof next.setSelectionRange === 'function') next.setSelectionRange(Math.min(caret[0], next.value.length), Math.min(caret[1], next.value.length));
      } catch { /* the draw stands as it is */ }
    };
  } catch { return () => {}; }
}

/**
 * How much of a row fits is the screen's to say (`fit`), counted for the default scale. A skin with a roomier scale
 * makes every column wider, and the name (the one column that gives way) could be left with no room at all. So after
 * a draw, before it is seen, the name's column is measured and columns are dropped, the same steps the screen uses
 * (wide, mid, narrow, and one more of the page's own, tiny, where the state goes under the name too: what a dropped
 * column said goes under the name), until the name has its room.
 */
const FIT_STEPS = ['wide', 'mid', 'narrow', 'tiny'];
const NAME_MIN_EM = 12;
function fitRows() {
  // (never the reason a draw fails: whatever goes wrong here is skipped, and the screen's own `fit` stands)
  try { fitRowsNow(); } catch { /* the draw stands as it is */ }
}
function fitRowsNow() {
  for (const rows of document.querySelectorAll('.fx-panes__rows[data-fit]')) {
    const name = rows.querySelector('.fx-panes__row--head .fx-panes__main');
    let at = FIT_STEPS.indexOf(rows.getAttribute('data-fit'));
    if (!name || at < 0) continue;
    const least = parseFloat(getComputedStyle(rows).fontSize) * NAME_MIN_EM;
    while (at < FIT_STEPS.length - 1 && name.getBoundingClientRect().width < least) rows.setAttribute('data-fit', FIT_STEPS[++at]);
  }
}

/**
 * Whether the window is too short for the top line and a list under it is the screen's to say too (`room`), counted
 * for the default scale. In a roomy skin, or with large text, the top line can still leave the list less than a few
 * rows. So after a draw the list's room is measured, and where it is under `ROWS_IN_SIGHT` rows the top line is put
 * at the start of the list (the same place a short window has it), where it scrolls away with the rows.
 */
const ROWS_IN_SIGHT = 5;
function fitRoom() {
  try { fitRoomNow(); } catch { /* the draw stands as it is */ }
}
function fitRoomNow() {
  for (const panes of document.querySelectorAll('.fx-panes[data-room="tall"]')) {
    const top = panes.querySelector(':scope > .fx-panes__top');
    const body = panes.querySelector('[data-axf-pane="list"] > .fx-panes__body');
    if (!top || !body) continue;
    const row = body.querySelector('.fx-panes__row:not(.fx-panes__row--head)')?.getBoundingClientRect().height || parseFloat(getComputedStyle(body).fontSize) * 3;
    if (body.clientHeight >= row * ROWS_IN_SIGHT) continue;
    body.prepend(top);
    panes.setAttribute('data-room', 'short');
  }
}

/**
 * Back closes an open right-click menu: while one is open the page has one more step in its history, which Back takes
 * (and a menu closed another way gives back). Nothing else of the history is touched.
 */
let menuStep = false;
function syncMenuHistory() {
  if (ctxMenu && !menuStep) { history.pushState({ ...(history.state ?? {}), axfMenu: true }, '', location.href); menuStep = true; }
  else if (!ctxMenu && menuStep) { menuStep = false; if (history.state?.axfMenu) history.back(); }
}
window.addEventListener('popstate', () => {
  if (!menuStep || history.state?.axfMenu) return;
  menuStep = false;
  if (ctxMenu) { focusNext = ctxMenu.back ?? ctxMenu.base; ctxMenu = null; paint(); }
});

/**
 * An animation plays once, when a thing opens (framework/ui/axf.css, `[data-fx-shown]`). Every draw makes the open
 * dialogs, backdrops and menus again, so their opening animation would play again with each one. The stylesheet says
 * which things open with an animation; this only reads what the page is playing: whatever finished its animation is
 * marked as shown, what is shown (or still opening) is noted before a draw by what it is, its address and the window
 * it is in, and after the draw the same ones are marked again, so they stay solid instead of coming in once more.
 */
const SHOWN_ATTRS = ['data-axf-target', 'data-axf-dialog-of', 'data-axf-sample-dialog', 'data-axf-page-dialog', 'data-axf-settings-dialog', 'data-axf-settings-dialog-of', 'data-axf-rowmenu', 'data-axf-window-key', 'aria-label'];
const shownAttrs = (x) => SHOWN_ATTRS.map((a) => x.getAttribute?.(a) ?? '');
function openKey(n) {
  const parts = [[n.localName, n.getAttribute('class') ?? '', ...shownAttrs(n)].join('|')];
  for (let x = n.parentElement; x && x !== document.body; x = x.parentElement) {
    const attrs = shownAttrs(x);
    if (attrs.some(Boolean)) parts.push(attrs.join('|'));
  }
  return parts.join('>');
}
/** What is coming in right now: the things an animation that ends (never a spinner, which goes round for good) plays on. */
function opening() {
  const out = new Set();
  try {
    for (const a of document.getAnimations()) {
      const n = a.effect?.target;
      if (n?.nodeType === 1 && !a.effect.pseudoElement && Number.isFinite(a.effect.getComputedTiming().iterations)) out.add(n);
    }
  } catch { /* nothing kept */ }
  return out;
}
document.addEventListener('animationend', (e) => { if (!e.pseudoElement && e.target?.nodeType === 1) e.target.setAttribute('data-fx-shown', ''); }, true);
function openNow() {
  const seen = new Map();
  const kinds = new Set();
  try {
    for (const n of new Set([...document.querySelectorAll('[data-fx-shown]'), ...opening()])) {
      const k = openKey(n);
      seen.set(k, (seen.get(k) ?? 0) + 1);
      if (n.classList[0]) kinds.add(n.classList[0]);
    }
  } catch { /* nothing kept */ }
  return { seen, kinds };
}
/** After a draw: the things of the same kinds as what was open, each marked when it was there before (in page order). */
function markShown({ seen, kinds }) {
  try {
    const now = new Set();
    for (const kind of kinds) for (const n of document.getElementsByClassName(kind)) now.add(n);
    for (const n of [...now].sort((x, y) => (x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))) {
      const k = openKey(n);
      const left = seen.get(k) ?? 0;
      if (left > 0) { n.setAttribute('data-fx-shown', ''); seen.set(k, left - 1); }
    }
  } catch { /* the draw stands as it is */ }
}

/** Whether a draw ever went through: until one has, what is on the page is only the first load's grey shapes. */
let painted = false;
/** Whether a draw is under way: a field taken away by it was not left by the person, and saves nothing. */
let painting = false;

/** Draw what the shell last said. A draw that throws is logged and says so; it never leaves an empty page. */
function paint() {
  if (dragging) { paintLater = true; return; }
  const putBack = keepPlace();
  const pickBack = keepOpenPick();
  const wasOpen = openNow();
  polishBefore();
  // a menu that hangs from a button (a page's navigation, a row's More) goes when a draw has that button no more
  const menuFor = (owner) => [...document.querySelectorAll('[data-axf-menu-for]')].some((n) => n.getAttribute('data-axf-menu-for') === owner);
  const hung = ctxMenu?.owner && menuFor(ctxMenu.owner) ? ctxMenu : null;
  painting = true;
  try {
    paintView();
    if (hung && ctxMenu === hung && !menuFor(hung.owner)) { ctxMenu = null; paintView(); }
    markShown(wasOpen); painted = true; fitRoom(); fitRows();
    // the draw is over: a menu or a dialog that is new comes in, one this draw no longer has goes out (lib-polish)
    deskPolish.done();
  } catch (e) {
    pageErrors.report('draw', e);
    // (the grey shapes of the first load are no page: they go too)
    if (!painted || !$('amberx-view').childElementCount) $('amberx-view').replaceChildren(el('div', 'amberx-empty', {}, el('div', 'fx-card', {}, el('div', 'fx-card__body', {}, el('p', 'fx-empty', {}, 'The desktop could not be drawn. What went wrong is logged on axHub.')))));
  }
  painting = false;
  putBack();
  // (after the scroll is back where it was: the open drop-down's list is placed from where its field is now)
  pickBack();
  // (after the scroll is back: what moves is measured where it really is)
  polishDraw();
  syncMenuHistory();
  if (focusNext) {
    // where the keyboard goes next is kept until that control is really there and has it: a draw that lands in
    // between (the window being fitted, the shell asked again) cannot lose it. Given up after a moment, so a control
    // that never comes does not take the keyboard later
    const want = focusNext;
    if (focusWant !== want) { focusWant = want; focusSince = Date.now(); }
    if (Date.now() - focusSince > FOCUS_KEEP_MS) { focusNext = ''; focusWant = ''; } else requestAnimationFrame(() => {
      const node = [...document.querySelectorAll('[data-axf-target]')].find((n) => n.getAttribute('data-axf-target') === want && !n.disabled);
      if (!node) return;
      placeFocus(node);
      // in a settings page (Dock settings opens Desktop settings at its Dock section) the setting comes into sight
      if (node.closest('[data-axf-settings-dialog-of]')) node.scrollIntoView({ block: 'center', inline: 'nearest' });
      if (focusNext === want) { focusNext = ''; focusWant = ''; }
    });
  }
  // last of all (after the scroll is back, and after the keyboard's place is asked for above: the lists are looked
  // at with the next frame, once the keyboard is where it goes, so the page is styled once)
  polishAfter();
}
// an open right-click menu closes on a press anywhere else, and on Escape
// (the button a menu hangs from closes it itself: drawn again under the finger, its own press would be lost)
document.addEventListener('pointerdown', (e) => { if (ctxMenu && !e.target.closest?.('[data-axf-ctxmenu], [data-axf-menu-for]')) { ctxMenu = null; paint(); } }, true);
document.addEventListener('keydown', (e) => { if (ctxMenu && e.key === 'Escape') { e.stopPropagation(); focusNext = ctxMenu.back ?? ctxMenu.base; ctxMenu = null; paint(); } }, true);
// an open row menu closes on a press anywhere else (its own ⋯ button toggles it), and on Escape
document.addEventListener('pointerdown', (e) => {
  if (!rowMenu || e.target.closest?.('[data-axf-rowmenu], [data-axf-rowmenu-for]')) return;
  rowMenu = null; paint();
}, true);
document.addEventListener('keydown', (e) => { if (rowMenu && e.key === 'Escape') { focusNext = `view:${rowMenu.app}/row:${rowMenu.id}/button:menu`; rowMenu = null; paint(); } });
