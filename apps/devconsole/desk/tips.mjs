/* ---- tips when the desktop opens (desktop-tips@1): one dialog, at most five lines, Got it / More tips / Don't show tips ---- */

/** This load of the page: tips that came up because the desktop opened here are drawn here, not on the person's other pages. */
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

/** The tips dialog: a short list, each line with its icon and, where it helps, Show me. Escape, Back or a press beside it is Got it. */
let tipsDialogShown = '';
function tipsDialog(screen, commands) {
  const shut = () => { if (commands.get(screen.close.command)) void run(screen.close.command, screen.close.args ?? {}); };
  const press = (a, className, part) => {
    const b = actionButton(a, commands, className, {}, words(a.label));
    b.setAttribute('data-axf-part', part);
    return b;
  };
  const rows = screen.tips.map((t) => el('li', 'amberx-tip', { 'data-axf-target': t.address, 'data-axf-tip': t.id, 'data-axf-part': 'tip' },
    el('span', 'amberx-tip__icon', { 'aria-hidden': 'true', 'data-axf-part': 'tip-icon' }, ...parts(icon(t.icon))),
    el('p', 'fx-text amberx-tip__text', { 'data-axf-part': 'tip-text' }, t.text),
    ...(t.show ? [press(t.show, 'fx-btn fx-btn--sm amberx-tip__show', 'show-me')] : [])));
  // axf-asset: dialog:amberx.desktop-tips
  const box = el('div', 'fx-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': screen.label, 'data-axf-target': screen.address, 'data-axf-tips-dialog': '', 'data-axf-asset': screen.asset },
    el('div', 'fx-dialog__head', {}, el('h2', 'fx-heading', { 'data-axf-part': 'heading' }, screen.label),
      ...(screen.count ? [el('span', 'fx-text fx-muted', { 'data-axf-part': 'count', role: 'status' }, screen.count)] : [])),
    el('div', 'fx-dialog__body fx-stack', {},
      el('p', 'fx-text fx-muted', { 'data-axf-part': 'text' }, screen.text),
      screen.tips.length ? el('ul', 'amberx-tips', { 'aria-label': 'Tips', 'data-axf-part': 'tips' }, ...rows) : stateBlock('empty', 'No tips right now', screen.empty ?? '', [], { address: `${screen.address}/part:empty` }),
      el('div', 'fx-row fx-row--wrap fx-row--end amberx-tips__acts', { 'data-axf-part': 'actions' },
        ...(screen.off ? [press(screen.off, 'fx-btn fx-btn--ghost', 'off')] : []),
        ...(screen.more ? [press(screen.more, 'fx-btn', 'more')] : []),
        press(screen.close, 'fx-btn fx-btn--primary', 'close'))));
  const back = el('div', 'fx-backdrop', { 'data-axf-tips-dialog-of': 'desktop' });
  back.append(box);
  back.addEventListener('click', (e) => { if (e.target === back) { e.stopPropagation(); shut(); } });
  box.addEventListener('click', (e) => e.stopPropagation());
  box.addEventListener('contextmenu', (e) => e.stopPropagation());
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !ctxMenu && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); shut(); return; }
    if (e.key !== 'Tab') return;
    // the keyboard stays inside the dialog while it is open
    const all = [...box.querySelectorAll('button')].filter((n) => !n.disabled);
    if (!all.length) return;
    const first = all[0]; const last = all[all.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  // a dialog that just opened takes the keyboard, once: Got it (More tips keeps it while the tips change under it)
  if (tipsDialogShown !== screen.address) {
    tipsDialogShown = screen.address;
    if (!focusNext) focusNext = screen.close.address;
  }
  return back;
}

