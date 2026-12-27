/* ---- the desktop's own menu (desktop-menu@1): a right-click, a hold, the menu key on an empty spot of it ---- */

/** How long a finger is held still on the desktop before its menu opens, and how far it may wander meanwhile. */
const HOLD_MS = 500;
const HOLD_SLOP = 10;
const DESK_MENU_BUTTON = 'view:amberx-desktop/button:menu';
/** An empty spot of the desktop: not an icon, a control, the Settings place or the skin preview drawn on it. */
const emptySpot = (t) => Boolean(t?.closest?.('#amberx-main')) && !t.closest('.amberx-tile, .amberx-viewing, [data-axf-settings-place], [data-axf-skin-preview], button, input, select, textarea, a, label, [contenteditable]');
/**
 * Open the desktop's menu as the shell said it (only what works now: a hidden icon to show, windows to fit, the
 * desktop back as it was when it differs) where the press was; `back` is where the keyboard goes when it closes.
 */
function openDeskMenu(e, x, y, back) {
  const menu = shown?.ok ? shown.desktopMenu : null;
  if (!menu?.items?.length) return false;
  const commands = new Map((shown.commands ?? []).map((c) => [c.id, c]));
  openCtx(e ?? { preventDefault() {}, stopPropagation() {} }, menu.label, menu.address, menu.items.filter(forHere), commands, { x, y, back: back ?? menu.address, owner: menu.address });
  return ctxMenu?.base === menu.address;
}
/** A finger held on an empty spot: `{ x, y, id }` while it waits, and when a hold last opened the menu. */
let deskHold = null;
let deskHoldTimer = 0;
let deskHeldAt = 0;
const dropHold = () => { clearTimeout(deskHoldTimer); deskHold = null; };
const deskMain = $('amberx-main');
deskMain.addEventListener('pointerdown', (e) => {
  dropHold();
  // a mouse has its right button for this; a finger or a pen holds still instead
  if (e.pointerType === 'mouse' || !e.isPrimary || !emptySpot(e.target)) return;
  deskHold = { x: e.clientX, y: e.clientY, id: e.pointerId };
  deskHoldTimer = setTimeout(() => {
    const at = deskHold;
    deskHold = null;
    if (!at) return;
    // nothing the hold began is kept: no text picked, and the tap the finger lifts into is not a press
    window.getSelection?.()?.removeAllRanges();
    if (openDeskMenu(null, at.x, at.y)) { deskHeldAt = Date.now(); swallowUntil = Date.now() + 800; }
  }, HOLD_MS);
});
deskMain.addEventListener('pointermove', (e) => { if (deskHold && e.pointerId === deskHold.id && Math.hypot(e.clientX - deskHold.x, e.clientY - deskHold.y) > HOLD_SLOP) dropHold(); });
for (const ev of ['pointerup', 'pointercancel']) deskMain.addEventListener(ev, (e) => { if (deskHold && e.pointerId === deskHold.id) dropHold(); });
// a hold never starts a drag of what is under the finger
deskMain.addEventListener('dragstart', (e) => { if (deskHold || Date.now() - deskHeldAt < 1000) e.preventDefault(); });
// right-click on an empty spot (and the browser's own long-press menu, which is never shown over the desktop)
deskMain.addEventListener('contextmenu', (e) => {
  if (!emptySpot(e.target)) return;
  const touch = Boolean(deskHold) || e.pointerType === 'touch' || e.pointerType === 'pen';
  dropHold();
  // the hold already opened it: the browser's menu that comes after is only kept away
  if (Date.now() - deskHeldAt < 1000) { e.preventDefault(); e.stopPropagation(); return; }
  if (openDeskMenu(e, e.clientX, e.clientY) && touch) { deskHeldAt = Date.now(); swallowUntil = Date.now() + 800; }
});
// the menu key (or Shift+F10) with nothing in particular focused: the menu opens at the top of the desktop
const keyMenuAt = () => { const r = deskMain.getBoundingClientRect(); const gap = parseFloat(getComputedStyle(deskMain).fontSize) || 0; return { x: r.left + gap, y: r.top + gap }; };
document.addEventListener('contextmenu', (e) => {
  if (e.defaultPrevented || ctxMenu) return;
  const t = e.target;
  if (t !== document.body && t !== document.documentElement && t?.id !== 'root' && t !== deskMain) return;
  const at = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : keyMenuAt();
  openDeskMenu(e, at.x, at.y, DESK_MENU_BUTTON);
});
