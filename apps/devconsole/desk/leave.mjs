/* ---- leaving the desktop in the AXF Console app (desktop-leave@1): a triple tap, Back, the hold menu, voice ---- */

/**
 * The bridge the page and the app share (`window.axfNativeHost`). Only inside the app is there anything to leave to:
 * in a plain browser none of it is offered (the menu item and the setting say `onlyIn: 'app'` and are left out).
 */
const nativeHost = window.axfNativeHost ?? null;
const inApp = Boolean(nativeHost);
let nativeInfo;
function leaveSupport() {
  const words = shown?.deskLeave?.words;
  if (!nativeHost) return { can: false, why: words?.browser ?? '' };
  if (nativeInfo === undefined) { try { nativeInfo = JSON.parse(nativeHost.info?.() ?? 'null'); } catch { nativeInfo = null; } }
  const feature = shown?.deskLeave?.bridge?.feature ?? 'leave';
  const known = typeof nativeHost[shown?.deskLeave?.bridge?.method ?? 'leave'] === 'function' && Array.isArray(nativeInfo?.features) && nativeInfo.features.includes(feature);
  return known ? { can: true } : { can: false, why: words?.oldApp ?? '' };
}
/** What only works inside the app is left out of a plain browser's menus and settings. */
const forHere = (it) => inApp || it?.onlyIn !== 'app';
function settingsForHere(page) {
  if (inApp || !page?.sections) return page;
  return { ...page, sections: page.sections.map((sec) => ({ ...sec, settings: (sec.settings ?? []).filter(forHere) })) };
}
/** Put the desktop away: the floating full screen folds to its button, the app goes to what was behind it. An older app says why it cannot. */
function leaveDesktop() {
  if (!inApp) return false;
  const can = leaveSupport();
  if (!can.can) { toast(can.why || 'This AXF Console app cannot put the desktop away.', 'warning'); return false; }
  let raw = null;
  try { raw = nativeHost[shown?.deskLeave?.bridge?.method ?? 'leave'](); } catch { raw = null; }
  let r = null;
  try { r = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { r = null; }
  if (r?.ok === true) return true;
  toast(`${shown?.deskLeave?.words?.failed ?? 'The AXF Console app did not put the desktop away'}: ${r?.error || 'it gave no answer'}.`, 'warning');
  return false;
}

/** The leaves a command asked (voice, REST, MCP) this page has already acted on, or seen when it loaded. */
let leaveSeen = -1;
function heardLeave(dl) {
  const asked = dl?.asked;
  if (!asked) return;
  const n = Number(asked.n) || 0;
  // the first answer is where this page starts: what was asked before it loaded is not news; a host that started again counts from 0
  if (leaveSeen < 0 || n < leaveSeen) { leaveSeen = n; return; }
  if (n > leaveSeen && asked.agoMs >= 0 && asked.agoMs <= (dl.freshMs ?? 10000)) { leaveSeen = n; leaveDesktop(); } else if (n > leaveSeen) leaveSeen = n;
}
// a change made somewhere else is heard within a moment (one small read, only while the desktop is on screen): in the
// app a leave said anywhere; in the app and in a browser, a command run on another device, by voice through Phone
// Connect, REST or MCP (a skin said to the phone is worn on the computer at once, every window and what is typed kept)
const LEAVE_POLL_MS = 2000;
// (only in a page: a test that loads this script in Node has no document to watch, or a stand-in that goes away, and
// the timer never keeps such a test running)
const leaveWatch = typeof document === 'undefined' ? null : setInterval(async () => {
  if (typeof document === 'undefined' || document.visibilityState === 'hidden' || !shown?.ok) return;
  if (!inApp && typeof shown.turn !== 'number') return;
  const r = await ask('api/shell/leave');
  if (!r?.ok) return;
  if (inApp && r.deskLeave) heardLeave(r.deskLeave);
  // the tips asked for, paged or put away somewhere else ("show me the tips" said to the phone): the desktop is drawn again
  const tips = inApp && shown.deskLeave && typeof r.tipsOpen === 'boolean' && (r.tipsOpen !== Boolean(shown.deskTips?.card) || (typeof r.tipsShowing === 'string' && r.tipsShowing !== (shown.deskTips?.card?.tip?.id ?? '')));
  // (never in the middle of a press or a drag: the next look, a moment later, catches it. An open menu or drop-down
  // does not hold it back: a draw keeps them open where they are)
  const elsewhere = typeof r.turn === 'number' && typeof shown.turn === 'number' && r.turn !== shown.turn && !dragging && !rowMenu;
  if ((tips || elsewhere) && !busy) void draw(true);
}, LEAVE_POLL_MS);
leaveWatch?.unref?.();

/** Whether something covers the desktop: a dialog, the Settings place, the skin preview, a menu. Taps there are not on empty desktop. */
const deskCovered = () => Boolean(ctxMenu || rowMenu || shown?.settingsPlace?.screen || shown?.skins?.screen || document.querySelector('#amberx-windows .fx-backdrop:not([data-axf-polish-leaving], [data-axf-polish-leaving] *)'));

/* the triple tap: three quick taps on an empty spot, close together; one or two do nothing, a slow or far one starts again */
let taps = [];
let tapDown = null;
deskMain.addEventListener('pointerdown', (e) => {
  tapDown = null;
  if (!inApp || !e.isPrimary || !shown?.deskLeave?.tripleTap || dragging || deskCovered() || !emptySpot(e.target)) { taps = []; return; }
  tapDown = { x: e.clientX, y: e.clientY, at: Date.now(), id: e.pointerId };
}, true);
deskMain.addEventListener('pointerup', (e) => {
  const d = tapDown;
  tapDown = null;
  const T = shown?.deskLeave?.tap ?? { taps: 3, gapMs: 450, slop: 48 };
  // a hold is not a tap (it opens the menu), nor a press that wandered (a drag), nor one under something else
  const held = !d || e.pointerId !== d.id || Date.now() - d.at >= HOLD_MS || Date.now() - deskHeldAt < 1000;
  if (held || Math.hypot(e.clientX - d.x, e.clientY - d.y) > HOLD_SLOP || dragging || !emptySpot(e.target)) { taps = []; return; }
  const last = taps[taps.length - 1];
  if (last && (d.at - last.at > T.gapMs || Math.hypot(d.x - taps[0].x, d.y - taps[0].y) > T.slop)) taps = [];
  taps.push(d);
  if (taps.length < T.taps) return;
  taps = [];
  leaveDesktop();
}, true);
deskMain.addEventListener('pointercancel', () => { tapDown = null; taps = []; }, true);

/**
 * The phone's Back, asked by the app before its own: the menu closes first, then a dialog, then the window on top is
 * put away; with nothing left the answer is `leave` and the app puts the desktop away. An older page that has no
 * answer leaves the app to do what it always did.
 */
window.axfDesktopBack = () => {
  try {
    // an open drop-down closes first (dropdown@1)
    if (closeOpenDropdown()) return 'menu';
    if (ctxMenu || rowMenu) { focusNext = ctxMenu ? (ctxMenu.back ?? ctxMenu.base) : ''; ctxMenu = null; rowMenu = null; paint(); return 'menu'; }
    const backs = [...document.querySelectorAll('#amberx-windows .fx-backdrop:not([data-axf-polish-leaving], [data-axf-polish-leaving] *)')];
    const top = backs[backs.length - 1]?.querySelector('.fx-dialog');
    if (top) { top.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return 'dialog'; }
    const place = shown?.settingsPlace?.screen?.close ?? shown?.skins?.screen?.bar?.close;
    if (place?.command) { void run(place.command, place.args ?? {}); return 'dialog'; }
    const open = (shown?.workspace?.windows ?? []).filter((w) => !w.minimized);
    if (open.length) {
      const w = open.reduce((a, b) => (b.z > a.z ? b : a));
      void run('amberx.window.minimize', { window: w.key ?? w.app });
      return 'window';
    }
    return 'leave';
  } catch { return 'none'; }
};

