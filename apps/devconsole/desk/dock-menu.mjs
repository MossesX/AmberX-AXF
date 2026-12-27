/* ---- the dock's menus (desktop-dock@1): a hold or a right-click on the dock, or on one of its apps ---- */

const dockNode = $('amberx-dock');
const dockRow = $('amberx-dockrow');
/** Open the dock's menu, or one app's menu on it, upward from where it was asked. */
function openDockMenu(target, x, y) {
  const d = shown?.ok ? shown.dock : null;
  if (!d?.menu) return false;
  const commands = new Map((shown.commands ?? []).map((c) => [c.id, c]));
  const app = target?.closest?.('[data-amberx-dock-app]')?.getAttribute('data-amberx-dock-app');
  const mine = app ? d.items?.[app] : null;
  const back = target?.closest?.('[data-axf-target]')?.getAttribute('data-axf-target') ?? 'view:amberx-desktop/toolbar:dock';
  const none = { preventDefault() {}, stopPropagation() {} };
  // it opens upward from the dock's top edge, never over the dock itself
  y = Math.min(y, dockNode.getBoundingClientRect().top);
  if (mine?.items?.length) openCtx(none, mine.label, mine.address, mine.items, commands, { x, y, back, owner: mine.address, above: true });
  else openCtx(none, d.menu.label, d.menu.address, d.menu.items, commands, { x, y, back, owner: d.menu.address, above: true });
  return Boolean(ctxMenu);
}
let dockHold = null;
let dockHoldTimer = 0;
let dockHeldAt = 0;
const dropDockHold = () => { clearTimeout(dockHoldTimer); dockHold = null; };
dockNode?.addEventListener('pointerdown', (e) => {
  dropDockHold();
  if (e.pointerType === 'mouse' || !e.isPrimary) return;
  dockHold = { x: e.clientX, y: e.clientY, id: e.pointerId, target: e.target };
  dockHoldTimer = setTimeout(() => {
    const at = dockHold;
    dockHold = null;
    if (!at) return;
    window.getSelection?.()?.removeAllRanges();
    // nothing the hold began is kept: the tap the finger lifts into is not a press on the icon under it
    if (openDockMenu(at.target, at.x, at.y)) { dockHeldAt = Date.now(); swallowUntil = Date.now() + 800; }
  }, HOLD_MS);
});
dockNode?.addEventListener('pointermove', (e) => { if (dockHold && e.pointerId === dockHold.id && Math.hypot(e.clientX - dockHold.x, e.clientY - dockHold.y) > HOLD_SLOP) dropDockHold(); });
for (const ev of ['pointerup', 'pointercancel']) dockNode?.addEventListener(ev, (e) => { if (dockHold && e.pointerId === dockHold.id) dropDockHold(); });
dockNode?.addEventListener('dragstart', (e) => { if (dockHold || Date.now() - dockHeldAt < 1000) e.preventDefault(); });
dockNode?.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  e.stopPropagation();
  dropDockHold();
  if (Date.now() - dockHeldAt < 1000) return;
  // the menu key on a focused button opens it at that button
  const r = (e.target?.closest?.('button') ?? dockNode).getBoundingClientRect();
  const keyed = !e.clientX && !e.clientY;
  openDockMenu(e.target, keyed ? r.left : e.clientX, keyed ? r.top : e.clientY);
});

