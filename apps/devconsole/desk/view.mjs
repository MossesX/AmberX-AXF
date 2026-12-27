function paintView() {
  const view = shown;
  if (!view) return;
  const area = $('amberx-view');
  area.removeAttribute('aria-busy');
  if (!view.ok || !view.desktop || !view.workspace) {
    // no desktop to draw: what happened and the way on. Signed out, loading the page again goes through axHub's sign-in
    const reload = (label) => el('a', 'fx-btn fx-btn--primary', { href: './', 'data-axf-target': 'view:amberx-desktop/link:load-again' }, words(label));
    const retry = el('button', 'fx-btn fx-btn--primary', { type: 'button', 'data-axf-target': 'view:amberx-desktop/button:try-now', title: 'Ask the shell again now' }, words('Try now'));
    retry.addEventListener('click', () => { retry.disabled = true; void draw(); });
    const block = view.away ? stateBlock('away', navigator.onLine === false ? 'You are offline' : 'The shell did not answer', `${navigator.onLine === false ? 'This device has no connection.' : 'It may be restarting.'} It is asked again by itself, and the desktop comes back as soon as it answers.`, [retry])
      : view.code === 'not_signed_in' ? stateBlock('denied', 'You are signed out', 'Your sign-in on axHub has ended. Sign in again and the desktop comes back as you left it: nothing was lost.', [reload('Sign in on axHub')])
        : view.code === 'view_ended' ? stateBlock('away', 'This look has ended', 'Looking at somebody\'s desktop ends by itself after half an hour, or when you stop it. Nothing was changed on it.', [reload('Back to my desktop')])
        : view.code === 'not_allowed' ? stateBlock('denied', 'Not allowed', `${view.message || 'This account may not use the AmberX shell.'} Sign in on axHub as an admin, then load this page again.`, [reload('Load the page again')])
          : stateBlock('error', 'The desktop could not be shown', `${view.message || 'The shell did not answer.'} Load the page again; if it stays like this, it needs a fix.`, [reload('Load the page again')]);
    area.replaceChildren(el('div', 'amberx-empty', {}, el('div', 'fx-card', {}, el('div', 'fx-card__body', {}, block))));
    $('amberx-windows').replaceChildren();
    $('amberx-dock').replaceChildren();
    return;
  }
  applyLook(view.look);
  refreshLook(view.lookKey);
  // the wallpaper (each person's own): the side worn now, again when the device goes dark or light
  walls = view.deskLook?.walls ?? null;
  applyWall();
  const commands = new Map(view.commands.map((c) => [c.id, c]));
  onDesktop = { apps: new Map((view.apps ?? []).map((a) => [a.id, a])), tiles: new Set(view.desktop.tiles.map((t) => t.id)) };
  // the desktop's icons, or, while it is open, the skin preview in their place
  const icons = drawIcons(view, commands);
  skinOverlay = null;
  skinBack = null;
  pageOverlays = [];
  area.replaceChildren(...viewingNote(view), ...(view.settingsPlace?.screen ? drawPlace(view.settingsPlace.screen, commands) : view.skins?.screen ? drawSkins(view.skins.screen, commands) : icons));
  // how the dock looks and behaves (desktop-dock@1): desktop.css sizes and moves it from these and the look's tokens
  const dp = view.dock?.prefs;
  if (dockRow) {
    for (const k of ['size', 'spacing', 'show', 'motion', 'side']) dockRow.setAttribute(`data-amberx-dock-${k}`, String(dp?.[k] ?? { size: 'medium', spacing: 'normal', show: 'always', motion: 'full', side: 'start' }[k]));
    // hiding by itself it floats over the windows, so it sits on the page itself; else it is the desktop's bottom row
    const home = dockAuto() ? document.body : $('root');
    if (dockRow.parentElement !== home) home.append(dockRow);
    if (!dockAuto()) revealDock(false);
    else if (dockEdge && !dockRow.classList.contains('is-revealed')) dockEdge.hidden = false;
  }
  $('amberx-dock').replaceChildren(...drawDock(view, commands));
  // the app on top is in sight in the dock, however many are open
  $('amberx-dock').querySelector('.is-top')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  // a window that fills the screen is over the skin preview: its own title bar has the way back, so the preview's
  // Back to desktop does not sit on its controls
  // a settings page that came up by itself (from the Settings place, an icon's menu, by voice): only its dialog is
  // drawn, over what was there; the window that carries it stays out of sight and goes with the page
  const open = view.workspace.windows.filter((w) => !w.minimized && !carriesPage(view, w.app));
  // screens that open as a tab (Opens in, in their settings) share the desktop: the one on top is drawn, with a tab for each
  const tabbed = open.filter((w) => opensInOf(view, w) === 'tab');
  const topTab = tabbed.reduce((top, w) => (!top || w.z > top.z ? w : top), null);
  const shownWindows = open.filter((w) => !tabbed.includes(w) || w === topTab);
  const covered = shownWindows.some((w) => w.focused && (w.maximized || w === topTab));
  // the windows engine's stacking numbers only ever grow (every open and every focus adds one); what is drawn is the
  // order alone (1, 2, 3…), so a window never climbs over the menus, dialogs and toasts that sit above every window
  const stack = [...shownWindows].sort((a, b) => a.z - b.z);
  const stacked = shownWindows.map((w) => ({ ...w, z: stack.indexOf(w) + 1 }));
  const windowNodes = stacked.flatMap((w) => drawWindow(view, commands, w, tabbed));
  const carried = new Set();
  for (const w of view.workspace.windows) {
    if (w.minimized || !carriesPage(view, w.app) || carried.has(w.app)) continue;
    carried.add(w.app);
    drawWindow(view, commands, w, tabbed);
  }
  // the desktop's own settings page: a dialog over whatever is open, like every other settings page
  if (view.desktopSettings) { const page = settingsForHere(view.desktopSettings); pageOverlays.push(settingsDialog(page, commands, drawSettings(null, page, commands, null, null, { bare: true }))); }
  if (!pageOverlays.some((n) => n.hasAttribute('data-axf-settings-dialog-of'))) settingsDialogShown = '';
  // the tips (desktop-tips@1): asked for, they show on every page of the person; come up by themselves, only on the page the desktop opened on
  const tips = view.deskTips?.screen;
  if (tips && (!tips.for || tips.for === PAGE_KEY) && !view.desktopSettings) pageOverlays.push(tipsDialog(tips, commands));
  else tipsDialogShown = '';
  $('amberx-windows').replaceChildren(...windowNodes, ...(skinBack && !covered ? [skinBack] : []), ...(skinOverlay ? [skinOverlay] : []), ...pageOverlays, ...(ctxMenu ? [drawCtx()] : []));
  const deskMenu = $('amberx-deskmenu');
  if (deskMenu) { deskMenu.hidden = !view.desktopMenu?.items?.length; deskMenu.setAttribute('aria-expanded', String(Boolean(ctxMenu) && ctxMenu.owner === view.desktopMenu?.address)); }
  fit(view, commands);
  syncAddress(view);
  schedulePageRefresh(view);
}

/**
 * The mark on somebody's desktop while the owner looks at it as they see it: whose it is, that nothing can be changed,
 * and the press that goes back. It is the owner's own command (the one press that works while looking).
 */
function viewingNote(view) {
  const v = view.desk?.for === 'viewing' ? view.desk.viewing : null;
  if (!v) return [];
  const stop = el('button', 'fx-btn fx-btn--primary', { type: 'button', 'data-axf-target': 'view:amberx-desktop/button:stop-viewing', 'data-axf-command': v.stop, title: 'Go back to your own desktop' }, words('Stop viewing'));
  stop.addEventListener('click', async (e) => {
    e.stopPropagation();
    stop.disabled = true;
    await ask('api/shell/run', { command: v.stop, args: {} });
    window.location.assign('./');
  });
  // axf-asset: banner:amberx.viewing-as
  return [el('div', 'amberx-viewing', { role: 'status', title: v.text, 'data-axf-target': 'view:amberx-desktop/part:viewing', 'data-axf-asset': 'banner:amberx.viewing-as' },
    el('p', 'fx-text amberx-viewing__text', {}, el('strong', 'fx-text--strong', {}, `Viewing as ${view.desk.name}`), ' Nothing can be changed here.'), stop)];
}

/** Before the shell's first answer: grey shapes where the desktop's icons will be, so the page is never blank. */
function paintLoading() {
  const cell = () => el('div', 'amberx-icons__cell', { 'aria-hidden': 'true' }, el('span', 'amberx-tile', { 'data-fx-row': '' }, el('span', 'amberx-art fx-skel', { 'data-tone': 'system' }), skel(5)));
  $('amberx-view').setAttribute('aria-busy', 'true');
  $('amberx-view').replaceChildren(el('div', 'amberx-icons', { 'data-axf-target': 'view:amberx-desktop/part:loading' }, el('div', 'amberx-icons__list', { role: 'list', 'aria-label': 'Apps, loading' }, ...Array.from({ length: 4 }, cell))));
}

