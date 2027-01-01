/* ------------------------------------------------------------------ windows: every one is the window library's
 *
 * Every app and every plugin opened on the desktop is one floating window of the framework's window and dialog
 * library (framework/libs/windows, window-frame@1; the host serves it whole as /windows.mjs, main.mjs imports it). The
 * library draws the frame: the banner title bar with the window's own buttons, drag by the bar, resize from every
 * edge and corner, full screen and back, with mouse, touch and pen. Nothing here draws a frame, and there is one way
 * a window opens: floating, on the desktop (Brett, Dec 31 2026: "I want them to be resizable and floating", "just go
 * full screen with a window"). A choice of Where it opens saved before is read by nobody.
 *
 * Who says what:
 *   the shell     which windows are open, which are put away, which is on top, what is pinned (and it is told of every
 *                 close, minimize and bring to the top made here, by its own commands)
 *   the library   where a window is on this screen, how big, whether it fills the screen
 *   axHub         where each window was left, per person and per screen size: the shell keeps what the library hands
 *                 over (`amberx.window.place`) and hands it back with the workspace (`workspace.places`)
 *
 * What is inside a window is drawn again with every answer of the shell, as before; its frame is made once and then
 * only brought up to date, so a drag, a resize or a menu of the bar outlives a draw.
 *
 * Where the pieces inside a window go (its toolbar, navigation, inspector, status bar, menu bar and how wide its
 * content may get) is the one layout engine's to say (desktop-layout@1, `decideLayout` from the window library), by
 * the width of that window: what the person changed in edit mode wins, then what the app's manifest keeps where it
 * is (with its reason), then the layout rules, then the desktop's layout setting. The skin is never asked, so a skin
 * switch moves nothing. The title bar is the person's own too: their edits of each app's bar (desktop-titlebar-edits@1,
 * kept on axHub, in the view as `titleBarEdits`) are merged over the app's own by the library, in place.
 */

/**
 * The library's layer, one for the page: every window and every dialog (desk/page.mjs draws its dialogs in the same
 * one). Made when the first window or dialog is drawn. `winLayer` is the element it draws in.
 */
let deskWindows = null;
let winLayer = null;
/** Each window as it was last drawn: what the shell said of it and what its bar's menu offers. By window key. */
const winShown = new Map();
/** The shell's commands as of the last draw (a menu of a bar offers only what the shell can do). */
let winCommands = new Map();
/** The shell's word is being applied to the library right now: nothing of it is said back to the shell. */
let winSync = false;
/** Windows closed or put away here that the shell is being told of: until it answers they are not drawn again. */
const winLeaving = new Set();
/** The window brought to the top here, until the shell says the same (or a moment passed). */
let winFront = null;
const WIN_FRONT_MS = 4000;
/** Where each window was left (window-float@1 places, by the engine's key), and the ones not on axHub yet. */
let winPlaces = {};
const winUnsent = new Map();
let winSending = false;
let winSendTimer = 0;
const WIN_PLACE_COMMAND = 'amberx.window.place';
/** Places are kept per person: the store they are in is the signed-in person's own, so one name does for the key. */
const WIN_PERSON = 'me';
/** The last move asked for somewhere else (voice, REST, MCP) that was done here; null until the shell's first answer. */
let winAskSeen = null;
/** The menu of a title bar that is open (its More menu, a menu piece), and what to call when it closes. */
let winBarMenu = null;
/** Whether the page's history has a step for a window that fills the screen (Back takes it out of full screen). */
let winStep = false;

/** The room windows float in: everything above the dock. Full screen covers the whole screen, the dock included. */
const winRoom = () => { const b = $('amberx-main').getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: b.height }; };
/** What the skin in force says of the title bar and the window buttons: the look stamps it on the page, part by part. */
function winSkin() {
  const part = (id, keys) => Object.fromEntries(keys.map((k) => [k, root.getAttribute(`data-fx-desk-${id}-${k}`)]).filter(([, v]) => v));
  return { data: { desktop: { titlebar: part('titlebar', ['height', 'fill', 'name', 'weight', 'divider', 'inactive', 'font', 'case']), buttons: part('buttons', ['shape', 'hover']) } } };
}

/** The library's layer, made once: the one place a window or its frame comes from. */
function windowsLayer() {
  if (deskWindows) { if (winLayer.parentElement !== $('amberx-windows')) $('amberx-windows').prepend(winLayer); return deskWindows; }
  winLayer = el('div', 'amberx-winlayer', { id: 'amberx-winlayer' });
  $('amberx-windows').prepend(winLayer);
  deskWindows = createWindows({
    doc: document, view: window, host: winLayer,
    area: winRoom,
    person: WIN_PERSON,
    places: { get: (key) => winPlaces[key], set: winKeep },
    skin: winSkin,
    buttons: () => (shown?.deskLook?.prefs?.buttons === 'right' ? 'right' : 'left'),
    phone: () => root.hasAttribute('data-fx-narrow'),
    now: () => titleBarClockParts(new Date()),
    // where a window goes when it is put away, and comes back from: its app's icon in the dock (the dock itself when it has none)
    dock: (key, app) => [...$('amberx-dock').querySelectorAll('[data-amberx-dock-app]')].find((n) => n.getAttribute('data-amberx-dock-app') === app) ?? $('amberx-dock'),
    // the person's own edits of each app's bar (Settings → the app → Title bar): merged over the app's own, in place
    edits: (app) => shown?.titleBarEdits?.[app] ?? null,
    // everything pressed on a bar that is not the window's own (the gear, Pin, Desktop, an app's own button): the
    // shell's command; a press of a dialog's buttons row is the page's own press (desk/page.mjs)
    run: (command, args, from) => { if (from?.dialog) pageDialogPress(from); else void run(command, args ?? {}); },
    handlers: {
      icon: (name) => icon(name),
      logo: (app, logo) => art(logo?.icon ?? DEFAULT_ICON, toneOf(app)),
      // a menu of the bar (More, an app's own menu piece): the desktop's one menu, hung under its button
      menu: (m) => {
        const r = m.anchor.getBoundingClientRect();
        const base = m.anchor.getAttribute('data-axf-target') ?? `view:amberx-desktop/menu:${m.id}`;
        const items = m.items().map((it) => (it.separator ? { id: it.id, separator: true } : { id: it.id, label: it.label, command: it.command, args: it.args ?? {}, hint: it.hint }));
        winBarMenu = null;
        openCtx({ preventDefault() {}, stopPropagation() {}, clientX: r.left, clientY: r.bottom }, m.label, base, items, winCommands, { x: r.left, y: r.bottom, back: base });
        if (ctxMenu?.base === base) winBarMenu = { base, closed: m.closed }; else m.closed();
      },
    },
    onChange: winHeard,
  });
  // the clock of a title bar: brought up to the minute, in place
  setInterval(() => { for (const s of deskWindows.list()) if (!s.minimized) deskWindows.get(s.id)?.values({}); }, 20000);
  return deskWindows;
}

/* ---- where a window was left: handed to the shell, which keeps it on axHub ---- */

function winKeep(key, place) {
  winPlaces = { ...winPlaces, [key]: place };
  // (looking at somebody's desktop changes nothing of it)
  if (VIEW_PASS) return;
  winUnsent.set(key, place);
  clearTimeout(winSendTimer);
  winSendTimer = setTimeout(() => { void winSend(); }, 300);
}
/** Send what is not on axHub yet, one place at a time; what the shell did not get is sent again later. */
async function winSend(leaving = false) {
  if (winSending && !leaving) return;
  winSending = true;
  try {
    for (const [key, place] of [...winUnsent]) {
      let ok = false;
      try {
        // not through `run`: keeping a place draws nothing and never waits behind a command (`keepalive`: it still goes when the page is left)
        const res = await fetch(viaPass('api/shell/run'), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ command: WIN_PLACE_COMMAND, args: { key, place } }), credentials: 'same-origin', cache: 'no-store', keepalive: true });
        const data = await res.json().catch(() => null);
        // (a place the shell refuses is not sent again: it would be refused again)
        ok = res.ok || (data && data.ok === false && !data.away);
      } catch { ok = false; }
      if (!ok) break;
      if (winUnsent.get(key) === place) winUnsent.delete(key);
    }
  } finally { winSending = false; }
  if (winUnsent.size && !leaving) { clearTimeout(winSendTimer); winSendTimer = setTimeout(() => { void winSend(); }, 5000); }
}
// the page is put away or left: what is not kept yet goes now
window.addEventListener('pagehide', () => { if (winUnsent.size) void winSend(true); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && winUnsent.size) void winSend(true); });

/* ---- what the library says happened: the shell is told, the tab is named, the page's history follows ---- */

/** Tell the shell of something done to a window here, by its own command, once it is free to hear it. */
async function winTell(command, key, leaving) {
  if (leaving) winLeaving.add(key);
  try {
    while (busy) await new Promise((done) => { setTimeout(done, 40); });
    await run(command, { window: key }, !leaving);
  } finally {
    if (leaving) {
      winLeaving.delete(key);
      // the shell did not take it (it is away, or this desktop is only looked at): the window is drawn again
      if (shown?.workspace?.windows?.some((w) => (w.key ?? w.app) === key && !w.minimized)) winPaintSoon();
    }
  }
}
function winHeard(e) {
  if (e.kind === 'dialog-opened' || e.kind === 'dialog-closed') return;
  if (!winSync) {
    if (e.kind === 'closed') void winTell('amberx.window.close', e.window, true);
    else if (e.kind === 'minimized') void winTell('amberx.window.minimize', e.window, true);
    else if (e.kind === 'focused' || e.kind === 'restored') {
      winFront = { key: e.window, at: Date.now() };
      if (shown?.workspace?.focusedWindow !== e.window) void winTell('amberx.window.show', e.window, false);
    }
    // what is in a window follows its width, and the desktop knows a window fills the screen: drawn again (after a drag, not during)
    else if (e.kind === 'resized' || e.kind === 'full-screen' || e.kind === 'put-back') winPaintSoon();
  }
  if (e.kind === 'closed') winShown.delete(e.window);
  winHistory();
  winSayFront();
}

/** Draw again in a moment, once (never from inside a draw: the library may say a thing while the windows are being drawn). */
let winPaintTimer = 0;
function winPaintSoon() {
  if (winPaintTimer) return;
  winPaintTimer = setTimeout(() => { winPaintTimer = 0; paint(); }, 0);
}

/** The tab's name and picture follow the window in front (desktop-tabname@1): its app or plugin, what is open in it, its icon; Desktop when none is. */
function winSayFront() {
  const top = deskWindows?.list().filter((s) => s.focused && !s.minimized).pop() ?? null;
  const rec = top ? winShown.get(top.id) : null;
  if (!top || !rec) { setFront(null); return; }
  const name = rec.w.label;
  // what is open in it: the changing title of its bar (a title piece the app fills), else what its screen marks as open
  const open = top.title.startsWith(`${name}: `) ? top.title.slice(name.length + 2) : '';
  setFront({ app: top.app, name, open, icon: rec.icon });
}

/** Back takes a window out of full screen: while one fills the screen the page has one more step in its history. */
function winHistory() {
  const full = Boolean(deskWindows?.list().some((s) => s.fullScreen && !s.minimized));
  if (full && !winStep) { history.pushState({ ...(history.state ?? {}), axfWinFull: true }, '', location.href); winStep = true; }
  else if (!full && winStep) { winStep = false; if (history.state?.axfWinFull) history.back(); }
}
window.addEventListener('popstate', () => {
  if (!winStep || history.state?.axfWinFull) return;
  winStep = false;
  // the window on top leaves full screen (a dialog of the library on top of it closes first); one still full keeps its step
  const top = deskWindows?.list().filter((s) => s.fullScreen && !s.minimized).pop();
  if (top && !deskWindows.back()) deskWindows.get(top.id)?.putBack();
  winHistory();
});
// Escape closes what is open first: with a row's menu open it is that menu's, not the full-screen window's under it
// (the library takes a window out of full screen on an Escape nobody took)
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && rowMenu) e.preventDefault(); }, true);
// while a window is dragged or resized nothing is drawn again under the finger; what was asked meanwhile is drawn after
new MutationObserver(() => {
  const moving = root.hasAttribute('data-axf-windows-moving');
  if (moving === dragging) return;
  dragging = moving;
  if (!moving && paintLater) { paintLater = false; paint(); }
}).observe(root, { attributes: true, attributeFilter: ['data-axf-windows-moving'] });

/** Whether a window fills the screen on top of everything (the desktop's own corner buttons stay out of its way). */
const winCovers = () => Boolean(deskWindows?.list().some((s) => s.focused && s.fullScreen && !s.minimized));

/** No desktop to draw (signed out, the shell away before its first answer): no window either. */
function closeDeskWindows() {
  if (!deskWindows) return;
  winSync = true;
  try { for (const s of deskWindows.list()) deskWindows.get(s.id)?.close(); } finally { winSync = false; }
  winShown.clear();
  winHistory();
  winSayFront();
}

/**
 * What is over the windows (the skin preview's corner, a dialog, a settings page, the open menu), drawn again with
 * every answer: everything in the windows' place that is not the library's layer is replaced.
 */
function putOverlays(nodes) {
  const place = $('amberx-windows');
  for (const n of [...place.children]) if (n !== winLayer) n.remove();
  place.append(...nodes);
}

/**
 * The open windows, as the shell says them: each is the library's window, opened once and brought up to date from
 * then on; one the shell no longer has is closed, one it put away is put away, the one it has on top is on top.
 */
function drawWindows(view, commands, open) {
  // (the layer is made with the first window: a desktop with none open has nothing of the library on it)
  if (!deskWindows && !open.length) { if (winAskSeen === null) winAskSeen = view.workspace.asked?.n ?? 0; setFront(null); return; }
  const layer = windowsLayer();
  winCommands = commands;
  winPlaces = { ...(view.workspace.places ?? {}), ...Object.fromEntries(winUnsent) };
  if (winBarMenu && ctxMenu?.base !== winBarMenu.base) { const closed = winBarMenu.closed; winBarMenu = null; try { closed(); } catch { /* the bar's own trouble */ } }
  const all = new Map(view.workspace.windows.map((w) => [w.key ?? w.app, w]));
  const keys = new Set(open.map((w) => w.key ?? w.app));
  winSync = true;
  try {
    for (const s of layer.list()) {
      if (keys.has(s.id)) continue;
      // put away by the shell (its dock button, Show the desktop, by voice): it stays open, out of sight; gone: closed
      if (all.has(s.id) && all.get(s.id).minimized) { if (!s.minimized) layer.get(s.id).minimize(); } else { layer.get(s.id).close(); winShown.delete(s.id); }
    }
    // bottom first, so windows opened together (a page loaded again) stack and step aside as they did
    for (const w of [...open].sort((a, b) => a.z - b.z)) {
      const key = w.key ?? w.app;
      if (winLeaving.has(key)) continue;
      drawWindow(view, commands, w);
    }
    // the shell's word on which is on top stands, unless one was just brought up here and the shell is being told
    const top = open.find((w) => w.focused);
    const topKey = top ? top.key ?? top.app : null;
    if (winFront && (winFront.key === topKey || Date.now() - winFront.at > WIN_FRONT_MS || !keys.has(winFront.key))) winFront = null;
    if (topKey && !winFront && !winLeaving.has(topKey)) { const s = layer.get(topKey)?.state(); if (s && (!s.focused || s.minimized)) layer.get(topKey).focus(); }
  } finally { winSync = false; }
  // a move asked for somewhere else (by voice from the phone, REST, MCP): done here once, on the window it names
  const asked = view.workspace.asked ?? null;
  if (winAskSeen === null) winAskSeen = asked?.n ?? 0;
  else if (asked && asked.n > winAskSeen) { winAskSeen = asked.n; layer.run(asked.command, { window: asked.window }); }
  winHistory();
  winSayFront();
}

/* ---- where the pieces of a window go: the one layout engine (desktop-layout@1) ---- */

/** The layout asset the desktop's layout setting names, as the shell hands it over (none: the default layout's own values). */
function winLayoutAssets(view) {
  const l = view.layout;
  return l && typeof l.id === 'string' && l.data && typeof l.data === 'object' ? (type, id) => (type === 'layout' && id === l.id ? { type, id, data: l.data } : null) : null;
}
/**
 * Where every piece of this window goes, by its width: edit mode's choice first, then what the app keeps (its
 * manifest's `layout.keep`), then the layout rules, then the layout setting. A phone's screen is narrow whatever the
 * window says. Never the skin: switching skins moves nothing.
 */
function winLayoutOf(view, w, win, edited) {
  // (its laid-out width: a window that is still growing in is drawn smaller than it is)
  const measured = Math.round(win.body.clientWidth ?? 0);
  return decideLayout({
    setting: view.layout?.id ?? view.look?.layout,
    assets: winLayoutAssets(view),
    // (a phone's screen: every window on it is laid out as a phone's)
    width: root.hasAttribute('data-fx-narrow') ? 1 : measured > 0 ? measured : null,
    app: { id: w.app, keep: onDesktop.apps.get(w.app)?.layout ?? null },
    edit: winEditChoice(edited),
    rules: Array.isArray(view.layoutRules) ? view.layoutRules : [],
  });
}
/**
 * What the person changed in edit mode, as a choice of the layout engine: the edited layout says where the nav sits
 * and whether the menu bar shows even where nothing was changed (it says the app's own then), so only what differs
 * from the shipped layout counts as his (a piece he never touched stays the layout's and the rules').
 */
const WIN_EDIT_SHIPPED = { nav: 'left', showMenubar: true };
function winEditChoice(edited) {
  const l = edited?.changed ? edited.layout : null;
  if (!l) return null;
  return Object.fromEntries(Object.entries(WIN_EDIT_SHIPPED).filter(([k, v]) => l[k] !== undefined && l[k] !== v).map(([k]) => [k, l[k]]));
}

/** What the engine decided, on the window, so its stylesheet, a test and a skin read it (and who decided each piece). */
function winStampLayout(node, d) {
  const stamp = {
    'data-axf-layout': d.layout, 'data-axf-layout-size': d.size, 'data-axf-nav-side': d.nav.side,
    'data-axf-toolbar-place': d.toolbar.shown ? d.toolbar.place : 'none', 'data-axf-inspector-side': d.inspector.side,
    'data-axf-status': d.status.shown ? 'shown' : 'none', 'data-axf-menubar': d.menubar.shown ? 'shown' : 'none',
    'data-axf-content-max': String(d.content.maxWidth),
    'data-axf-layout-from': ['nav', 'toolbarPosition', 'showToolbar', 'showMenubar'].map((f) => `${f}:${d.why[f].from}${d.why[f].fitted ? '+fit' : ''}`).join(' '),
  };
  for (const [k, v] of Object.entries(stamp)) if (node.getAttribute(k) !== v) node.setAttribute(k, v);
}

/** The settings page of the app or plugin in a window: a dialog over everything, never the window's own body. */
function drawWindowSettings(view, commands, w) {
  const settings = view.appSettings?.[w.app];
  // every app's and plugin's page ends with its Title bar section (desk/app-settings.mjs adds it, once, for all of them)
  if (settings?.open) pageOverlays.push(settingsDialog(settings, commands, withTitleBarSection(view, w, commands, drawSettings(w, settings, commands, editedOf(view, w.app), editingOf(view, w.app), { bare: true }))));
}

/**
 * One open app or plugin in its window. The frame is the library's; this says what its bar holds besides the app's
 * own pieces (the gear, Pin, Desktop while it fills the screen) and draws what is inside. Until an app has a page
 * here, its window says what is coming and has a button back to the desktop.
 */
function drawWindow(view, commands, w) {
  // which of its app's windows this is (New window): the app's id for its first, `<app>--<n>` for another one. Its
  // page, scroll and what is typed are its own; the app's data, settings and look are shared
  const key = w.key ?? w.app;
  const open = commands.get('amberx.open');
  const address = (button) => `${w.address}/button:${button}`;
  const info = onDesktop.apps.get(w.app);
  const home = commands.get('amberx.desktop');
  // every app has a settings screen of its own (amberx-app-settings@1); a plugin of an app in a window of its own
  // (its desktop icon) has its settings page: the gear of the bar opens it, and closes it while it is open
  const settings = view.appSettings?.[w.app];
  const gearOf = settings
    ? (settings.open ? { command: settings.close?.command, args: settings.close?.args ?? {}, label: `Close ${settings.label}`, pressed: true } : { command: 'amberx.settings.open', args: { app: w.app }, label: `Open ${settings.label}`, pressed: false })
    : info?.kind === 'plugin' ? { command: 'amberx.settings.show', args: { owner: w.app }, label: `Open ${w.label} settings`, pressed: false } : null;
  const gear = gearOf && commands.get(gearOf.command) ? gearOf : null;
  const shownIcon = view.desktop.tiles.find((t) => t.id === w.app)?.icon ?? w.icon ?? DEFAULT_ICON;
  const have = deskWindows.get(key);
  const full = have ? have.state().fullScreen : false;
  // the buttons a bar has besides the app's own: Pin (an app with no icon on the desktop has no pin in the dock
  // either), and the way back to the desktop while the window covers it, the dock included
  const pin = w.pinned ? commands.get('amberx.unpin') : commands.get('amberx.pin');
  const extras = [
    ...(full && home ? [{ kind: 'button', id: 'desktop', label: 'Desktop', icon: 'home', command: home.id, args: {}, priority: 6 }] : []),
    ...(info?.desktop === false || !pin ? [] : [{ kind: 'button', id: 'pin', label: w.pinned ? 'Unpin' : 'Pin', icon: 'star', command: pin.id, args: { app: w.app }, priority: 3 }]),
  ];
  const app = { id: w.app, name: w.label, icon: shownIcon, ...(info?.titleBar ? { titleBar: info.titleBar } : {}), ...(info?.window ? { window: info.window } : {}), ...(typeof info?.dialog === 'string' ? { dialog: info.dialog } : {}) };
  const host = { ...(gear ? { gear } : {}), extras };
  const values = { pin: { pressed: Boolean(w.pinned), label: w.pinned ? 'Unpin' : 'Pin' } };
  // (a window the shell already had when the page was loaded is only drawn again: it is just there, no move, no sound)
  const win = have ?? deskWindows.open({ id: key, app, address: w.address, host, values, still: winAskSeen === null });
  if (have) win.update({ app, host, values });
  else {
    // right-click (or hold down) on the title bar: its settings page, its plugins' pages, every settings page, New window
    win.bar.addEventListener('contextmenu', (e) => { const rec = winShown.get(key); if (rec?.menu.length) openCtx(e, rec.menuLabel, rec.w.address, rec.menu, winCommands); });
    // a window that opened as it was left, filling the screen, shows the way back to the desktop at once
    if (win.state().fullScreen && home) win.update({ host: { ...host, extras: [{ kind: 'button', id: 'desktop', label: 'Desktop', icon: 'home', command: home.id, args: {}, priority: 6 }, ...extras] } });
  }
  if (win.state().minimized) win.restore();
  // where the dock lets an app be open more than once: New window is one more item of its title bar's menu
  const another = view.dock?.prefs?.multi && !info?.single ? [{ separator: true }, { id: 'new-window', label: 'New window', hint: `Open another window of ${w.name ?? w.label}`, command: 'amberx.window.new', args: { app: w.app } }] : [];
  const menu = settings?.menu?.length ? [...settings.menu, ...another]
    : info?.kind === 'plugin' ? [{ id: 'settings', label: `${w.label} settings`, command: 'amberx.settings.show', args: { owner: w.app } }, { id: 'all', label: 'All settings', command: 'amberx.settings.all', args: {} }, ...desktopItem(w.app, w.label), ...another]
      : another.slice(1);
  winShown.set(key, { w, icon: shownIcon, menu, menuLabel: settings?.menu?.length ? `${w.label}: settings` : w.label, look: winShown.get(key)?.look ?? [] });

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
  // where every piece goes is the layout engine's to say, by the width of this window (a window as narrow as a phone,
  // whatever the screen, has its nav as a strip above its screen and a side toolbar on top); his own edit wins
  const layout = winLayoutOf(view, w, win, edited);
  const side = layout.nav.side;
  // the app's toolbar (desktop-toolbar@1, handed over with its screen): the engine says where it sits and whether it
  // shows, the skin how it looks; the bar is the same one wherever it goes, so what is typed in it stays
  const bar = own0?.ok && own0.toolbar && Array.isArray(own0.toolbar.groups) ? { ...own0.toolbar, place: layout.toolbar.shown ? layout.toolbar.place : 'none' } : null;
  const shownScreen = bar ? withDeskToolbar(bar, commands, screen, { window: key }) : screen;
  const navCell = () => el('div', 'fx-split__cell', {}, drawAppNav(w, own.nav, commands, editing, side));
  const screenCell = () => el('div', 'fx-split__cell fx-grow', {}, shownScreen);
  // what is inside the frame: the edit bar, the app's menu bar, then its screen (beside or under its nav)
  // axf-asset: page:amberx.window
  win.body.replaceChildren(el('div', 'amberx-winpage', {},
    ...(editing?.bar ? [drawEditBar(w, editing, commands, landing?.toggle)] : []),
    ...(own?.menu?.menus?.length && layout.menubar.shown ? drawAppMenu(w, own.menu, commands, editing, edited) : []),
    el('div', 'fx-window__body', {}, landing?.matrix ? drawMatrix(w, landing.matrix, commands) : own?.nav && !own.nav.empty
      ? el('div', `fx-split ${side === 'top' ? 'fx-split--v' : 'fx-split--h'}`, {}, ...(side === 'right' ? [screenCell(), navCell()] : [navCell(), screenCell()]))
      : shownScreen)));
  const node = win.node;
  winStampLayout(node, layout);
  // how tall its bar is: the skin's, until the person picks Small or Large for themselves (desktop-look@1)
  node.setAttribute('data-amberx-bar', view.deskLook?.prefs?.bar ?? 'medium');
  // its settings page (the app's or a plugin's) is a dialog over everything, never the window's own body
  drawWindowSettings(view, commands, w);
  // an app that overrides axHub wears its own preset theme: the stylesheet scopes it to this window, and what the
  // look keys off the root (button fill, card variant) is stamped on the window instead
  const look = view.appLooks?.[w.app];
  const wore = winShown.get(key).look ?? [];
  const wears = [];
  if (look) {
    for (const [k, v] of Object.entries(look.attrs ?? {})) if (/^data-fx-[a-z-]+$/.test(k)) { node.setAttribute(k, String(v)); wears.push(k); }
    if (look.skin?.id) { node.setAttribute('data-fx-skin', look.skin.id); wears.push('data-fx-skin'); }
  }
  for (const k of wore) if (!wears.includes(k)) node.removeAttribute(k);
  winShown.get(key).look = wears;
  return win;
}

/** The nav of the app in this window: its plugins' entries, a section per group. Every entry runs its command. */
function drawAppNav(w, nav, commands, editing, side) {
  // axf-asset: page:amberx.window#nav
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

