/* ---- tips when the desktop opens (desktop-tips@1): a small card among the desktop's widgets, one tip at a time (drawn by `drawWidget`) ---- */

/** This load of the page (said with `amberx.tips.arrive`). */
const PAGE_KEY = (() => { try { return crypto.randomUUID(); } catch { return `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`; } })();
/** Where the desktop is open: the phone app or a browser, with a touch screen or not, and what the app says it can do. */
function tipDevice() {
  if (nativeHost && nativeInfo === undefined) { try { nativeInfo = JSON.parse(nativeHost.info?.() ?? 'null'); } catch { nativeInfo = null; } }
  let touch = false;
  try { touch = navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches; } catch { touch = false; }
  return { where: inApp ? 'app' : 'browser', touch, features: Array.isArray(nativeInfo?.features) ? nativeInfo.features.filter((f) => typeof f === 'string') : [] };
}
/**
 * Say once that the desktop opened here, with where it runs and whether anything is over it. The shell decides: tips
 * off, something open, or shown within the hour, and nothing comes up. Asked again a little later while the page is
 * busy or out of sight; never while the owner only looks at somebody's desktop.
 */
let arrived = false;
let arriveTimer = 0;
function arriveSoon() {
  if (arrived || VIEW_PASS || !shown?.ok || !shown.desktop || !shown.deskTips) return;
  // a browser driven by a test is not somebody opening their desktop: no tips by themselves over what it clicks
  // through (a test of the tips says so itself); asked for, they open as anywhere
  if (navigator.webdriver && !window.axfTipsWhenDriven) return;
  clearTimeout(arriveTimer);
  arriveTimer = setTimeout(() => {
    if (arrived || !shown?.ok || !shown.deskTips) return;
    if (busy || dragging || document.visibilityState === 'hidden') { arriveSoon(); return; }
    arrived = true;
    const covered = deskCovered() || Boolean(loading) || (shown.workspace?.windows ?? []).some((w) => !w.minimized);
    void run('amberx.tips.arrive', { device: tipDevice(), covered, page: PAGE_KEY }, true);
  }, 400);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'hidden') arriveSoon(); });

/** Open the menu a tip is about, where a hold would: the desktop's at the top of the desktop, the bottom bar's above it. */
function openTipMenu(which) {
  if (which === 'dock') {
    const r = dockNode.getBoundingClientRect();
    if (dockAuto()) revealDock(true);
    if (!openDockMenu(dockNode, r.left + r.width / 2, r.top)) return;
  } else {
    const at = keyMenuAt();
    if (!openDeskMenu(null, at.x, at.y, DESK_MENU_BUTTON)) return;
  }
  paint();
}

