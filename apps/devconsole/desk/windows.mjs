/** One open app in its window. The app draws its own screens; until it has a page here, the window says what is coming and has a button back to the desktop. */
/**
 * Where a window opens (Opens in, in its settings): its own window, a tab or a dialog. A window that fills the screen
 * (a phone, or one that was maximized) is drawn as it is: there is no room for anything else.
 */
const opensInOf = (view, w) => (w.maximized ? 'window' : ['tab', 'dialog'].includes(view.appSettings?.[w.app]?.placement) ? view.appSettings[w.app].placement : 'window');

function drawWindow(view, commands, w, tabbed = []) {
  const placement = opensInOf(view, w);
  // which of its app's windows this is (New window): the app's id for its first, `<app>--<n>` for another one. Its
  // page, scroll and what is typed are its own; the app's data, settings and look are shared
  const key = w.key ?? w.app;
  const self = { window: key };
  const open = commands.get('amberx.open');
  const address = (button) => `${w.address}/button:${button}`;
  const pin = w.pinned ? commands.get('amberx.unpin') : commands.get('amberx.pin');
  // every app has a settings screen of its own (amberx-app-settings@1); it shows inside the app's window
  const settings = view.appSettings?.[w.app];
  const settingsButton = settings
    ? [settings.open
      ? actionButton(settings.close, commands, 'fx-iconbtn is-active', { label: `Close ${settings.label}`, title: 'Close settings', pressed: true }, ...parts(icon('settings')))
      : commandButton(commands.get('amberx.settings.open'), { app: w.app }, 'fx-iconbtn', { address: address('settings'), label: `Open ${settings.label}`, title: 'Settings', pressed: false }, ...parts(icon('settings')))]
    // a plugin of an app in a window of its own (its desktop icon): its settings page shows in its app's window
    : onDesktop.apps.get(w.app)?.kind === 'plugin'
      ? [actionButton({ command: 'amberx.settings.show', args: { owner: w.app }, address: address('settings'), label: `Open ${w.label} settings` }, commands, 'fx-iconbtn', { label: `Open ${w.label} settings`, title: 'Settings', pressed: false }, ...parts(icon('settings')))]
      : [];
  // the title bar (desktop-look@1): Close in the corner, then Minimize, then Maximize, nothing outside them; on the left
  // (as it starts) or the right. The app's tile and name between, and Settings and Pin at the other end
  const looks = view.deskLook?.prefs ?? null;
  const rightSide = looks?.buttons === 'right';
  // the way back to the desktop is the dock's: a window's bar has it only while the dock cannot be seen (it hides by
  // itself, or its Desktop button is off) and the window covers the desktop. It sits with Settings and Pin, never in the corner
  const home = commands.get('amberx.desktop');
  const dockPrefs = view.dock?.prefs ?? null;
  const dockHidden = dockPrefs?.show === 'auto' || (dockPrefs?.buttons ?? DOCK_START).find((b) => b.id === 'desktop')?.on === false;
  const back = (w.maximized || placement === 'tab') && dockHidden && home
    ? [commandButton(home, {}, 'fx-iconbtn', { address: address('desktop'), label: 'Back to the desktop', title: 'Desktop' }, ...parts(icon('home')))]
    : [];
  const lightList = [
    rowButton(commands.get('amberx.window.close'), self, 'amberx-light amberx-light--close', { address: address('close'), label: `Close ${w.label}`, title: 'Close' }, ...parts(icon('x'))),
    // a dialog is closed, never minimized or made bigger; a tab already fills the desktop
    ...(placement === 'dialog' ? [] : [rowButton(commands.get('amberx.window.minimize'), self, 'amberx-light amberx-light--min', { address: address('minimize'), label: `Minimize ${w.label}`, title: 'Minimize' })]),
    ...(placement !== 'window' ? [] : [rowButton(commands.get('amberx.window.maximize'), self, 'amberx-light amberx-light--max', { address: address('maximize'), label: w.maximized ? `Restore ${w.label}` : `Maximize ${w.label}`, title: w.maximized ? 'Restore' : 'Maximize', pressed: w.maximized })]),
  ];
  // on the right they come the other way round, so Close is the last one, in the corner (and the keyboard goes left to right)
  const lights = el('div', 'amberx-lights', { role: 'group', 'aria-label': 'Window' }, ...(rightSide ? lightList.reverse() : lightList));
  // an app with no icon on the desktop (its plugins each have their own) has no pin in the dock either: no Pin button
  const pinButton = onDesktop.apps.get(w.app)?.desktop === false ? []
    : [commandButton(pin, { app: w.app }, `fx-iconbtn${w.pinned ? ' is-active' : ''}`, { address: address('pin'), label: w.pinned ? `Unpin ${w.label} from the dock` : `Pin ${w.label} to the dock`, title: w.pinned ? 'Unpin from the dock' : 'Pin to the dock', pressed: w.pinned }, ...parts(icon('star')))];
  const controls = el('div', 'amberx-winbtns', {}, ...back, ...settingsButton, ...pinButton);
  const tileOf = view.desktop.tiles.find((t) => t.id === w.app);
  // an app installed from a manifest has its own app menu and nav (amberx-app@1); the shell made them, the page draws them
  const own = view.appViews?.[key] ?? view.appViews?.[w.app];
  // the app's screen as it was edited (amberx-edit@1: asset changes saved on axHub), and, while edit mode is on, its pieces
  const edited = editedOf(view, w.app);
  const editing = editingOf(view, w.app);
  // the selection matrix (amberx-edit-landing@1): the Changes button of the edit bar and, while it shows, the list
  const landing = view.landing?.apps?.[w.app] ?? null;
  // the screen itself stands for the layout: a tap on it in edit mode picks where the nav sits and whether the menu bar shows
  // an app that answers `<app>.screen` draws its own screen; one whose screen failed says so in its window
  const own0 = view.appScreens?.[key];
  // a screen that failed says what happened and what to do next; what it said goes to the log on axHub, once
  const failedScreen = () => {
    const desk = commandButton(home, {}, 'fx-btn', { address: address('back-to-desktop'), title: 'Show the desktop' }, words('Back to the desktop'));
    // (a plugin's page that failed is called by the plugin's name, not its app's)
    const name = own0.label ?? w.label;
    if (own0.code === 'not_allowed' || own0.code === 'not_signed_in') return stateBlock('denied', `You may not see ${name}`, `${own0.message} Nothing is wrong with the app. Sign in on axHub as the person who may, then open it again.`, [desk], { address: address('not-allowed') });
    const said = `${w.app}: ${own0.message}`;
    if (!reportedScreens.has(said)) { reportedScreens.add(said); pageErrors.report('screen', said); }
    return stateBlock('error', `${name} could not be shown`, 'Something went wrong while this screen was put together. Nothing was changed, and what went wrong is logged on axHub. Try again; if it stays like this, it needs a fix.',
      [commandButton(open, { app: w.app }, 'fx-btn fx-btn--primary', { address: address('try-again'), title: `Ask for ${name} again` }, words('Try again')), desk], { detail: own0.message, address: address('error') });
  };
  // the page showing in the window is a plugin's own (page@1) where that plugin answers one; one that has none says so by its own name
  const shownPage = own?.page && !own.page.screen ? own.page : null;
  const screen = own0?.ok && own0.kind === 'panes' && own0.layout ? drawPanes(w, own0, commands) : own0?.ok && own0.kind === 'page' ? drawPage(w, own0, commands) : own0 && !own0.ok ? el('div', 'amberx-blank', {}, failedScreen()) : asPiece(el('div', 'amberx-blank', { 'data-axf-target': edited?.layout?.address },
    art(shownPage?.icon ?? tileOf?.icon ?? w.icon ?? DEFAULT_ICON, toneOf(shownPage?.plugin ?? w.app)),
    el('h2', 'fx-heading fx-heading--3', {}, shownPage?.label ?? w.label),
    // no dead end: the window says what is coming, and has the way back to the desktop right under it
    // an app with no icon on the desktop: its plugins each open in their own window, from its list here or their icon
    el('p', 'fx-text fx-muted', {}, shownPage ? `${shownPage.label} has no page of its own yet. What it does is in the ${w.label} menu above, and it answers by voice.`
      : onDesktop.apps.get(w.app)?.desktop === false ? `Each part of ${w.label} opens in its own window. Pick one from the list in this window, or use its icon on the desktop.`
        : `${w.label} is still being built. Its screen will open right here as soon as it is ready.`),
    commandButton(home, {}, 'fx-btn fx-btn--primary', { address: address('back-to-desktop'), title: 'Show the desktop', inert: Boolean(editing) }, ...parts(icon('home'), words('Back to the desktop')))), editing, edited?.layout?.piece, commands);
  // where the nav sits is the layout's to say; on a narrow screen the stylesheet lays a nav out as a strip, so it goes above the screen
  const side = root.hasAttribute('data-fx-narrow') ? 'top' : edited?.layout?.nav ?? 'left';
  const navCell = () => el('div', 'fx-split__cell', {}, drawAppNav(w, own.nav, commands, editing, side));
  const screenCell = () => el('div', 'fx-split__cell fx-grow', {}, screen);
  const name = el('span', 'amberx-titlebar', {}, art(tileOf?.icon ?? w.icon ?? DEFAULT_ICON, toneOf(w.app)), el('span', 'fx-window__name', {}, w.label));
  const titleBar = el('header', 'fx-window__title', { 'data-amberx-buttons': rightSide ? 'right' : 'left' }, ...(rightSide ? [controls, name, lights] : [lights, name, controls]));
  // right-click (or hold down) on the title bar: its settings page, its plugins' pages, every settings page
  // where the dock lets an app be open more than once: New window is one more item of its title bar's menu
  const another = view.dock?.prefs?.multi && !onDesktop.apps.get(w.app)?.single ? [{ separator: true }, { id: 'new-window', label: 'New window', hint: `Open another window of ${w.name ?? w.label}`, command: 'amberx.window.new', args: { app: w.app } }] : [];
  if (settings?.menu?.length) titleBar.addEventListener('contextmenu', (e) => openCtx(e, `${w.label}: settings`, w.address, [...settings.menu, ...another], commands));
  else if (onDesktop.apps.get(w.app)?.kind === 'plugin') titleBar.addEventListener('contextmenu', (e) => openCtx(e, w.label, w.address, [
    { id: 'settings', label: `${w.label} settings`, command: 'amberx.settings.show', args: { owner: w.app } },
    { id: 'all', label: 'All settings', command: 'amberx.settings.all', args: {} },
    ...desktopItem(w.app, w.label),
    ...another,
  ], commands));
  else if (another.length) titleBar.addEventListener('contextmenu', (e) => openCtx(e, w.label, w.address, another.slice(1), commands));
  // the screens opened as tabs: a tab each, the one on top marked; a press brings that one to the top
  const tabStrip = placement === 'tab'
    ? [el('div', 'fx-tabs', { role: 'tablist', 'aria-label': 'Screens opened as tabs', 'data-axf-tab-group': 'desktop-tabs', 'data-fx-ctx-target': 'tab-group' }, ...tabbed.map((t) => {
      const mineTab = (t.key ?? t.app) === key;
      const tab = el('button', `fx-tab${mineTab ? ' is-active' : ''}`, { type: 'button', role: 'tab', 'aria-selected': String(mineTab), 'data-axf-target': `${t.address}/tab:open`, 'data-axf-command': open?.id, title: t.app === w.app ? t.label : `Show ${t.label}` }, words(t.label));
      if (!mineTab) tab.addEventListener('click', (e) => { e.stopPropagation(); void run('amberx.window.show', { window: t.key ?? t.app }); });
      return tab;
    }))]
    : [];
  const node = el('section', `fx-window${w.focused ? ' is-focused' : ''}${w.maximized || placement === 'tab' ? ' is-maximized' : ''}`, { role: 'dialog', 'aria-modal': placement === 'dialog' ? 'true' : undefined, 'aria-label': w.label, 'data-axf-target': w.address, 'data-axf-window': w.app, 'data-axf-window-key': key, 'data-axf-nav-side': side, 'data-axf-opens-in': placement, 'data-amberx-bar': looks?.bar ?? 'medium' },
    ...tabStrip,
    titleBar,
    ...(editing?.bar ? [drawEditBar(w, editing, commands, landing?.toggle)] : []),
    ...(own?.menu?.menus?.length && edited?.layout?.showMenubar !== false ? drawAppMenu(w, own.menu, commands, editing, edited) : []),
    el('div', 'fx-window__body', {}, landing?.matrix ? drawMatrix(w, landing.matrix, commands) : own?.nav && !own.nav.empty
      ? el('div', `fx-split ${side === 'top' ? 'fx-split--v' : 'fx-split--h'}`, {}, ...(side === 'right' ? [screenCell(), navCell()] : [navCell(), screenCell()]))
      : screen));
  // its settings page (the app's or a plugin's) is a dialog over everything, never the window's own body
  if (settings?.open) pageOverlays.push(settingsDialog(settings, commands, drawSettings(w, settings, commands, edited, editing, { bare: true })));
  // a tap anywhere on a window behind brings it to the top: the same command its dock button runs
  if (!w.focused) node.addEventListener('click', () => { void run('amberx.window.show', self); });
  // an app that overrides axHub wears its own preset theme: the stylesheet scopes it to this window, and what the
  // look keys off the root (button fill, card variant) is stamped on the window instead
  const look = view.appLooks?.[w.app];
  if (look) {
    for (const [k, v] of Object.entries(look.attrs ?? {})) if (/^data-fx-[a-z-]+$/.test(k)) node.setAttribute(k, String(v));
    if (look.skin?.id) node.setAttribute('data-fx-skin', look.skin.id);
  }
  // the room above the dock: a tab fills it, a dialog sits in the middle of it
  const room = placement === 'window' ? null : $('amberx-main').getBoundingClientRect();
  if (placement === 'tab') {
    place(node, { x: room.left, y: room.top, width: room.width, height: room.height, z: w.z });
    return node;
  }
  if (placement === 'dialog') {
    // at its window's size, never bigger than the room; behind it a backdrop over whatever is open. A press beside
    // it, or Escape, closes it and gives that back
    const width = Math.min(Number(w.width) || 0, room.width);
    const height = Math.min(Number(w.height) || 0, room.height);
    place(node, { x: room.left + (room.width - width) / 2, y: room.top + (room.height - height) / 2, width, height, z: w.z });
    const close = commands.get('amberx.window.close');
    const back = el('div', 'fx-backdrop', { 'data-axf-dialog-of': w.app, 'aria-hidden': 'true' });
    place(back, { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight, z: w.z });
    if (close) {
      back.addEventListener('click', (e) => { e.stopPropagation(); void run(close.id, self); });
      node.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented && !ctxMenu && !rowMenu) { e.stopPropagation(); void run(close.id, self); } });
    }
    return [back, node];
  }
  place(node, w);
  return node;
}

/** The nav of the app in this window: its plugins' entries, a section per group. Every entry runs its command. */
function drawAppNav(w, nav, commands, editing, side) {
  const node = el('nav', 'fx-nav fx-nav--list', { 'aria-label': `${w.label} navigation`, 'data-axf-nav': nav.id, 'data-orient': side === 'top' ? 'horizontal' : undefined });
  for (const section of nav.sections) {
    const box = el('div', 'fx-nav__section', {});
    const key = `${w.app}/nav/${section.id}`;
    // a section made to collapse (an asset change) is folded: a press on its name opens it until the page is loaded again
    const folded = section.collapsed === true && (editing || !unfolded.has(key));
    if (editing) {
      // every section can be tapped by its name; one the app gave no name is called Main. A button, not the nav's own
      // label: the stylesheet hides those where the nav is a strip (a phone, the nav on top)
      box.append(asPiece(el('button', 'fx-btn fx-btn--quiet', { type: 'button', 'data-axf-target': editing.pieces.find((p) => p.id === section.piece)?.address },
        words(section.collapsed ? `${section.label ?? 'Main'} (collapsed)` : section.label ?? 'Main', 'fx-text fx-text--truncate')), editing, section.piece, commands));
    } else if (section.collapsed) {
      const fold = el('button', 'fx-btn fx-btn--quiet', { type: 'button', 'aria-expanded': String(!folded), 'data-axf-target': `${w.address}/button:nav-section-${section.id}`, title: folded ? 'Expand' : 'Collapse' }, words(section.label ?? 'Main', 'fx-text fx-text--truncate'));
      fold.addEventListener('click', (e) => { e.stopPropagation(); if (folded) unfolded.add(key); else unfolded.delete(key); paint(); });
      box.append(fold);
    } else if (section.label) box.append(el('div', 'fx-nav__label', { 'data-axf-target': `${w.address}/part:nav-section-${section.id}` }, section.label));
    // a hold or right-click on a section (its name, or an empty spot of it) offers Edit this
    if (!editing && section.piece) box.addEventListener('contextmenu', (e) => { if (!e.defaultPrevented) openCtx(e, `${section.label ?? 'Main'} section`, `${w.address}/part:nav-section-${section.id}`, editThis(w.app, section.piece, `the ${section.label ?? 'Main'} section`), commands); });
    // each entry is a button of the skin's own button style, like every other button of the page
    if (!folded) {
      for (const item of section.items) {
        const entry = commandButton(commands.get(item.command), {}, `fx-btn fx-btn--quiet${item.current ? ' is-active' : ''}`, { address: item.address, title: item.label, inert: Boolean(editing) }, ...parts(icon(item.icon), words(item.label, 'fx-text fx-text--truncate')));
        // the entry whose page is showing in the window says so (to the eye and to a screen reader)
        if (item.current) entry.setAttribute('aria-current', 'page');
        // right-click (or hold down) on an entry: open it, a plugin's settings page, then Edit this
        if (!editing && (item.plugin || item.piece)) entry.addEventListener('contextmenu', (e) => openCtx(e, item.label, item.address, [
          { id: 'open', label: `Open ${item.label}`, command: item.command, args: {} },
          ...(item.plugin ? [{ id: 'settings', label: `${item.label} settings`, command: 'amberx.settings.show', args: { owner: item.plugin } }, ...desktopItem(item.plugin, item.label)] : []),
          ...(item.piece ? [{ id: 'sep-edit', separator: true }, ...editThis(w.app, item.piece, `"${item.label}"`)] : []),
        ], commands));
        box.append(asPiece(entry, editing, item.piece, commands));
      }
    }
    node.append(box);
  }
  return node;
}

