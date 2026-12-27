/* ---- a finger held on anything else that has a right-click menu: the same menu ---- */

/**
 * An icon on the desktop, a window's bar, a menu of a menu bar, a nav entry, a row of a page: what a right-click opens
 * with a mouse, a hold opens with a finger or a pen. The page does not wait for the browser to make a right-click of
 * a long press (not every one does, and the app's own view may not): after the hold it asks for the menu itself, where
 * the finger is. The empty desktop and the dock have their own hold above; a field keeps the device's own (select, paste).
 */
let anyHold = null;
let anyHoldTimer = 0;
let anyHeldAt = 0;
const dropAnyHold = () => { clearTimeout(anyHoldTimer); anyHold = null; };
document.addEventListener('pointerdown', (e) => {
  dropAnyHold();
  const t = e.target;
  if (e.pointerType === 'mouse' || !e.isPrimary || !t?.closest || emptySpot(t) || dockNode?.contains(t) || t.closest('input, textarea, select, [contenteditable], .fx-ctx')) return;
  anyHold = { x: e.clientX, y: e.clientY, id: e.pointerId, target: t };
  anyHoldTimer = setTimeout(() => {
    const at = anyHold;
    anyHold = null;
    if (!at || !at.target.isConnected) return;
    const before = ctxMenu;
    const beforeRow = rowMenu;
    at.target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, view: window }));
    // a menu opened: nothing the hold began is kept, and the tap the finger lifts into is not a press on what is under it
    if ((ctxMenu && ctxMenu !== before) || (rowMenu && rowMenu !== beforeRow)) { window.getSelection?.()?.removeAllRanges(); anyHeldAt = Date.now(); swallowUntil = Date.now() + 800; }
  }, HOLD_MS);
}, true);
document.addEventListener('pointermove', (e) => { if (anyHold && e.pointerId === anyHold.id && Math.hypot(e.clientX - anyHold.x, e.clientY - anyHold.y) > HOLD_SLOP) dropAnyHold(); }, true);
for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, (e) => { if (anyHold && e.pointerId === anyHold.id) dropAnyHold(); }, true);
// the browser's own long-press menu that comes after a hold which already opened ours is only kept away
document.addEventListener('contextmenu', (e) => { if (e.isTrusted && Date.now() - anyHeldAt < 1000) { e.preventDefault(); e.stopPropagation(); } }, true);

