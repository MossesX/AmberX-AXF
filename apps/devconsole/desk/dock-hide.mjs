/* ---- a dock that hides by itself: it comes back at the bottom edge (the pointer, or a finger there) ---- */

const dockEdge = $('amberx-dockedge');
let dockHideTimer = 0;
const dockAuto = () => dockRow?.getAttribute('data-amberx-dock-show') === 'auto';
function revealDock(on) {
  clearTimeout(dockHideTimer);
  if (!dockRow) return;
  dockRow.classList.toggle('is-revealed', on);
  dockEdge?.toggleAttribute('hidden', on || !dockAuto());
}
/** Hide it again a moment later, unless it is in use (the pointer on it, the keyboard in it, one of its menus open). */
function hideDockSoon(ms = 1200) {
  clearTimeout(dockHideTimer);
  if (!dockAuto()) return;
  dockHideTimer = setTimeout(() => {
    const busyNow = dockRow.matches(':hover') || dockRow.contains(document.activeElement) || (ctxMenu && String(ctxMenu.base).startsWith('view:amberx-desktop/toolbar:dock'));
    if (busyNow) { hideDockSoon(ms); return; }
    revealDock(false);
  }, ms);
}
dockEdge?.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { revealDock(true); hideDockSoon(2500); } });
// a finger on the bottom edge brings it up; that touch is not a press on what is under it
dockEdge?.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); revealDock(true); hideDockSoon(4000); swallowUntil = Date.now() + 600; });
dockRow?.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hideDockSoon(); });
dockRow?.addEventListener('pointerdown', () => { if (dockAuto()) hideDockSoon(4000); });
dockRow?.addEventListener('focusin', () => { if (dockAuto()) revealDock(true); });
dockRow?.addEventListener('focusout', () => hideDockSoon());

