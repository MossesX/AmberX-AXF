/**
 * The AmberX desktop in a browser (devconsole.amberxai.com): draws what the shell says and runs its commands.
 *
 * Everything shown comes from `GET /api/shell` (amberx-host@1): an icon per installed app, the windows apps are open
 * in, each open app's own app menu and nav (amberx-app@1: they come with its manifest), the apps that can be installed,
 * each app's settings screen (amberx-app-settings@1: Appearance with the preset themes and Override axHub),
 * the dock (pinned and open apps) and the look in force. Which windows are open, where they are, which is on top
 * and what is pinned is the shell's to say (the framework's windows and dock engines run there); this page only draws
 * it. Everything pressed is one of the shell's registered commands, sent to `POST /api/shell/run`, the same command
 * voice, REST and MCP run. This file adds no action of its own.
 *
 * It draws with the framework's stylesheet classes only (`fx-*` from `/axf.css`) and the look's variables
 * (`/look.css`); it sets no colour, size or font. The one thing it writes on an element is where a window is
 * (`place`: the rectangle and stacking order the windows engine gave it). It keeps nothing: no browser storage, no
 * cookie. What it shows is read again from the shell after every command. Which menu is open, and which press is
 * waiting to be confirmed, last only until the next command. An app's settings are the shell's: saved on axHub by its
 * commands, never here.
 */
const $ = (id) => document.getElementById(id);
const root = document.documentElement;

/** A framework-classed element: `el('button', 'fx-btn', { type: 'button' }, 'Open')`. */
function el(tag, className, attrs = {}, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  for (const c of children) node.append(c);
  return node;
}

async function ask(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json', accept: 'application/json' } : { accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
    cache: 'no-store',
  });
  let data = null;
  try { data = await res.json(); } catch { /* not JSON: the sign-in wall's own page, or the host is away */ }
  if (data && typeof data === 'object') return data;
  return { ok: false, code: res.status === 401 || res.status === 403 ? 'not_signed_in' : 'failed', message: res.status === 401 || res.status === 403 ? 'Sign in on axHub, then load this page again.' : 'The shell did not answer.' };
}

/* ------------------------------------------------------------------ the look */

let viewports = [];
let mode = 'system';
/** The glyphs of the skin's icon pack, as the look hands them over. */
let icons = null;
const dark = window.matchMedia('(prefers-color-scheme: dark)');

/** The scheme and viewport attributes the stylesheet keys off, the way the framework's runtime stamps them. */
function stamp() {
  root.setAttribute('data-fx-scheme', mode === 'system' ? (dark.matches ? 'dark' : 'light') : mode);
  for (const v of viewports) {
    if (window.innerWidth <= v.maxWidth) root.setAttribute(v.attr, '1'); else root.removeAttribute(v.attr);
  }
}

function applyLook(look) {
  if (!look || typeof look !== 'object') return;
  mode = look.mode === 'light' || look.mode === 'dark' ? look.mode : 'system';
  viewports = Array.isArray(look.viewports) ? look.viewports.filter((v) => v && /^data-fx-[a-z]+$/.test(v.attr) && Number.isFinite(v.maxWidth)) : [];
  for (const [k, v] of Object.entries(look.attrs ?? {})) if (/^data-fx-[a-z-]+$/.test(k)) root.setAttribute(k, String(v));
  if (look.skin?.id) root.setAttribute('data-fx-skin', look.skin.id);
  icons = look.icons && typeof look.icons === 'object' ? look.icons : null;
  stamp();
}

/** The stylesheet of the look is read again when the look changed: another skin on axHub, or an app's own pick. */
let lookKey = null;
let lookTurn = 0;
function refreshLook(key) {
  if (typeof key !== 'string') return;
  if (lookKey !== null && key !== lookKey) $('amberx-look').setAttribute('href', `look.css?turn=${++lookTurn}`);
  lookKey = key;
}
dark.addEventListener('change', stamp);
window.addEventListener('resize', stamp);

const SVG = 'http://www.w3.org/2000/svg';
const DEFAULT_ICON = 'grid';

/** A glyph of the skin's icon pack, drawn in the text colour; a name the pack lacks gets the default one, or nothing. */
function icon(name) {
  const glyph = icons?.glyphs?.[name] ?? icons?.glyphs?.[DEFAULT_ICON];
  if (!glyph || typeof glyph.d !== 'string') return null;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'fx-icon');
  svg.setAttribute('viewBox', `0 0 ${Number(icons.grid) || 24} ${Number(icons.grid) || 24}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', glyph.d);
  if (glyph.fill) path.setAttribute('fill', 'currentColor');
  else {
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', String(Number(icons.stroke) || 2));
    path.setAttribute('stroke-linecap', ['round', 'square', 'butt'].includes(icons.linecap) ? icons.linecap : 'round');
    path.setAttribute('stroke-linejoin', 'round');
  }
  svg.append(path);
  return svg;
}
const parts = (...nodes) => nodes.filter(Boolean);

/* ------------------------------------------------------------------ what is said back */

function toast(message, tone = 'danger') {
  const note = el('div', `fx-toast fx-toast--${tone}`, { role: tone === 'danger' ? 'alert' : 'status' }, el('div', 'fx-toast__text', {}, el('span', 'fx-text', {}, message)));
  $('amberx-toasts').append(note);
  setTimeout(() => note.remove(), 6000);
}

/* ------------------------------------------------------------------ commands */

let busy = false;

/** Run one of the shell's commands, then draw what the shell says now. `quiet` = the page's own housekeeping: no toast. */
async function run(command, args = {}, quiet = false) {
  if (busy) return;
  busy = true;
  if (!quiet) { openMenu = ''; armed = ''; }
  $('amberx-view').setAttribute('aria-busy', 'true');
  try {
    const r = await ask('api/shell/run', { command, args });
    if (!r.ok && !quiet) toast(r.message || 'That did not work.');
    await draw();
  } finally {
    busy = false;
    $('amberx-view').removeAttribute('aria-busy');
  }
}

/**
 * A button that runs a registered command. `o.address` is where console-control@1 reaches this very button (else the
 * command's own address); a command the shell does not have leaves the button there but disabled.
 */
function commandButton(command, args, className, o, ...children) {
  const b = el('button', className, { type: 'button', 'data-axf-target': o.address ?? command?.address, 'data-axf-command': command?.id, title: o.title ?? command?.label, 'aria-label': o.label, 'aria-pressed': o.pressed === undefined ? undefined : String(o.pressed) }, ...children);
  if (command) b.addEventListener('click', (e) => { e.stopPropagation(); void run(command.id, args); });
  else b.disabled = true;
  return b;
}
const words = (text, className = 'fx-text') => el('span', className, {}, text);

/* ------------------------------------------------------------------ the desktop: an icon per app */

function drawIcons(view, commands) {
  const open = commands.get('amberx.open');
  const { tiles, hidden } = view.desktop;
  // an app the host ships that is not installed: one press (or "install <name>") puts it on the desktop
  const install = commands.get('amberx.app.install');
  $('amberx-actions').replaceChildren(...(view.available ?? []).map((a) =>
    commandButton(install, { app: a.id }, 'fx-btn', { address: a.address, title: a.description ?? `Install ${a.name}` }, ...parts(icon('plus'), words(`Install ${a.name}`)))));
  $('amberx-sub').textContent = tiles.length === 1 ? '1 app on the desktop' : `${tiles.length} apps on the desktop`;
  if (!tiles.length) {
    const said = hidden.length ? 'Every app is hidden from the desktop.' : 'No apps are installed yet. Apps and plugins show up here when they plug into the shell.';
    return [el('div', 'fx-card', {}, el('div', 'fx-card__body', {}, el('p', 'fx-empty', {}, said)))];
  }
  const grid = el('div', 'fx-row fx-row--wrap', { role: 'list', 'aria-label': 'Apps' });
  for (const t of tiles) {
    grid.append(el('div', '', { role: 'listitem' },
      commandButton(open, { app: t.id }, 'fx-btn fx-btn--ghost', { address: t.address, title: `Open ${t.label}` }, ...parts(icon(t.icon), words(t.label, 'fx-text fx-text--truncate')))));
  }
  return [grid];
}

/* ------------------------------------------------------------------ windows */

/** Where a window is: the rectangle and the stacking order the windows engine gave it, and nothing else. */
function place(node, w) {
  for (const [side, value] of [['left', w.x], ['top', w.y], ['width', w.width], ['height', w.height]]) node.style.setProperty(side, `${Math.round(Number(value) || 0)}px`);
  node.style.setProperty('z-index', String(Math.round(Number(w.z) || 0)));
}

/* ------------------------------------------------------------------ an app's own menu and nav */

/** The submenu that is open (`<app>/<submenu>`), and the press that waits for its second tap. Gone at the next command. */
let openMenu = '';
let armed = '';
let disarm = 0;

/**
 * A press on a menu item. One that removes something (`item.confirm`) asks first: the first press says what it does
 * and arms it, a second press on it sends the command with `confirm`.
 */
function pressItem(item) {
  if (item.confirm && armed !== item.address) {
    armed = item.address;
    clearTimeout(disarm);
    disarm = setTimeout(() => { armed = ''; paint(); }, 6000);
    toast(`${item.confirm} Press it again to go ahead.`, 'warning');
    paint();
    return;
  }
  clearTimeout(disarm);
  armed = '';
  openMenu = '';
  void run(item.command, item.confirm ? { ...item.args, confirm: true } : item.args);
}

/** The app menu of the app in this window: a button per submenu, and the open submenu's items under the bar. */
function drawAppMenu(w, menu) {
  const bar = el('div', 'fx-menubar__menus', { role: 'menubar', 'aria-label': `${w.label} menu`, 'data-axf-app-menu': menu.id });
  let open = null;
  for (const sub of menu.menus) {
    const key = `${w.app}/${sub.id}`;
    const isOpen = openMenu === key;
    const b = el('button', `fx-menubar__btn${isOpen ? ' is-open' : ''}`, { type: 'button', role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': String(isOpen), 'data-axf-target': `${w.address}/button:menu-${sub.id}` }, sub.label);
    b.addEventListener('click', (e) => { e.stopPropagation(); openMenu = isOpen ? '' : key; paint(); });
    bar.append(el('div', 'fx-menubar__item', {}, b));
    if (isOpen) open = sub;
  }
  const nodes = [el('div', 'fx-menubar', {}, bar)];
  if (open) {
    const list = el('ul', 'fx-menu', { role: 'menu', 'aria-label': open.label });
    for (const item of open.items) {
      const waiting = armed === item.address;
      const b = el('button', 'fx-menu__item', { type: 'button', role: 'menuitem', 'data-axf-target': item.address, 'data-axf-command': item.command, 'aria-pressed': item.confirm ? String(waiting) : undefined },
        el('span', 'fx-menu__label', {}, waiting ? `${item.label}: press again` : item.label));
      b.addEventListener('click', (e) => { e.stopPropagation(); pressItem(item); });
      list.append(el('li', 'fx-menu__li', { role: 'none' }, b));
    }
    // anchored right under the bar, outside its scrolling row, so the row never clips it
    nodes.push(el('div', 'fx-menubar__item', {}, el('div', 'fx-popover fx-dropdown', {}, list)));
  }
  return nodes;
}

/** The nav of the app in this window: its plugins' entries, a section per group. Every entry runs its command. */
function drawAppNav(w, nav, commands) {
  const node = el('nav', 'fx-nav fx-nav--list', { 'aria-label': `${w.label} navigation`, 'data-axf-nav': nav.id });
  for (const section of nav.sections) {
    const box = el('div', 'fx-nav__section', {});
    if (section.label) box.append(el('div', 'fx-nav__label', {}, section.label));
    // each entry is a button of the skin's own button style, like every other button of the page
    for (const item of section.items) box.append(commandButton(commands.get(item.command), {}, 'fx-btn fx-btn--quiet', { address: item.address, title: item.label }, ...parts(icon(item.icon), words(item.label, 'fx-text fx-text--truncate'))));
    node.append(box);
  }
  return node;
}

/* ------------------------------------------------------------------ an app's settings screen */

/** The apps whose "More settings" container is unfolded. Gone when the page is loaded again. */
const unfolded = new Set();

/** A button for something the settings screen says can be pressed: the shell's command, with the screen's own address. */
const actionButton = (a, commands, className, o, ...children) =>
  commandButton(commands.get(a.command), a.args, className, { address: a.address, title: a.hint ?? a.label, ...o }, ...children);

/** A switch: the framework's switch row. A flip runs the setting's command with the value it flips to. */
function drawSwitch(item, commands) {
  const command = commands.get(item.flip?.command);
  const input = el('input', 'fx-switch__input', { type: 'checkbox', role: 'switch', 'aria-label': item.label, 'data-axf-target': item.address, 'data-axf-command': command?.id });
  input.checked = item.value === true;
  input.disabled = !command || Boolean(item.locked);
  if (command) input.addEventListener('change', (e) => { e.stopPropagation(); void run(command.id, item.flip.args); });
  input.addEventListener('click', (e) => e.stopPropagation());
  return el('label', `fx-switchrow${input.disabled ? ' is-disabled' : ''}`, { title: item.flip?.label },
    el('span', 'fx-switchrow__text', {}, el('span', 'fx-switchrow__label', {}, item.label), el('span', 'fx-switchrow__hint', {}, item.hint)),
    el('span', 'fx-switch', {}, input, el('span', 'fx-switch__track', { 'aria-hidden': 'true' }, el('span', 'fx-switch__thumb', {}))));
}

/** A choice: the framework's choice cards, one per value. One that is locked is greyed out under a note saying why. */
function drawChoice(item, commands) {
  const cards = el('div', 'fx-choices', { role: 'radiogroup', 'aria-label': item.label, 'data-axf-target': item.address });
  for (const opt of item.options ?? []) {
    const b = actionButton(opt, commands, `fx-choice${opt.on ? ' is-active' : ''}`, {},
      el('span', 'fx-choice__top', {}, el('span', 'fx-choice__title', {}, opt.label), ...(opt.on ? [el('span', 'fx-choice__tag', {}, 'Picked')] : [])),
      ...(opt.hint ? [el('span', 'fx-choice__text', {}, opt.hint)] : []));
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(opt.on));
    if (item.locked) b.disabled = true;
    cards.append(b);
  }
  return el('div', 'fx-field', {},
    el('span', 'fx-label', {}, item.label),
    el('span', 'fx-switchrow__hint', {}, item.hint),
    ...(item.locked ? [el('div', 'fx-note', { role: 'note' }, el('p', 'fx-text', {}, item.locked))] : []),
    cards);
}

const drawSetting = (item, commands) => (item.kind === 'switch' ? drawSwitch(item, commands) : drawChoice(item, commands));

/**
 * The settings screen of the app in this window: the level toolbar, then a container per section (Appearance first)
 * with the settings of the level picked, then the rest in a container of their own, folded until it is asked for.
 */
function drawSettings(w, screen, commands) {
  const nodes = [el('div', 'fx-row fx-row--between', {},
    el('h2', 'fx-heading fx-heading--3', {}, screen.label),
    actionButton(screen.close, commands, 'fx-btn fx-btn--ghost', { label: screen.close.hint }, words(screen.close.label)))];

  if (screen.levelBar) {
    const seg = el('div', 'fx-seg', { role: 'group', 'aria-label': 'Settings level' });
    for (const level of screen.levels) {
      const b = actionButton(level, commands, `fx-seg__opt${level.on ? ' is-on' : ''}`, { pressed: level.on }, level.label);
      seg.append(b);
    }
    nodes.push(el('div', 'fx-toolbar', { role: 'toolbar', 'aria-label': `${screen.label}: level`, 'data-axf-toolbar': `${screen.app}-settings-level`, 'data-axf-target': `${screen.address}/toolbar:level` }, seg));
  }

  const more = [];
  for (const section of screen.sections) {
    const here = section.settings.filter((s) => s.shown);
    more.push(...section.settings.filter((s) => !s.shown));
    if (!here.length) continue;
    nodes.push(el('section', 'fx-card', { 'aria-label': section.label, 'data-axf-settings-section': section.id },
      el('div', 'fx-card__head', {}, el('h3', 'fx-heading', {}, section.label),
        ...(section.reset ? [actionButton(section.reset, commands, 'fx-btn fx-btn--ghost', {}, words(section.reset.label))] : [])),
      el('div', 'fx-card__body fx-stack', {}, ...here.map((s) => drawSetting(s, commands)))));
  }
  if (more.length) {
    const isOpen = unfolded.has(screen.app);
    const fold = el('button', 'fx-btn fx-btn--ghost', { type: 'button', 'aria-expanded': String(isOpen), 'data-axf-target': `${screen.address}/button:more` }, words(isOpen ? 'Hide' : `Show ${more.length}`));
    fold.addEventListener('click', (e) => { e.stopPropagation(); if (isOpen) unfolded.delete(screen.app); else unfolded.add(screen.app); paint(); });
    nodes.push(el('section', 'fx-card', { 'aria-label': 'More settings', 'data-fx-collapsible': isOpen ? 'open' : 'closed', 'data-axf-settings-section': 'more' },
      el('div', 'fx-card__head', {}, el('h3', 'fx-heading', {}, 'More settings'), fold),
      ...(isOpen ? [el('div', 'fx-card__body fx-stack', {}, ...more.map((s) => drawSetting(s, commands)))] : [])));
  }
  return el('div', 'fx-tabgroup__body', { 'data-axf-target': screen.address, 'data-axf-settings': screen.app }, el('div', 'fx-stack', {}, ...nodes));
}

/** One open app in its window. The app draws its own screens; until it has a page here, the window says what it answers to. */
function drawWindow(view, commands, w) {
  const open = commands.get('amberx.open');
  const address = (button) => `${w.address}/button:${button}`;
  const pin = w.pinned ? commands.get('amberx.unpin') : commands.get('amberx.pin');
  // every app has a settings screen of its own (amberx-app-settings@1); it shows inside the app's window
  const settings = view.appSettings?.[w.app];
  const settingsButton = settings
    ? [settings.open
      ? actionButton(settings.close, commands, 'fx-btn fx-btn--ghost', { label: `Close ${settings.label}`, title: 'Close settings', pressed: true }, ...parts(icon('settings'), words('Settings')))
      : commandButton(commands.get('amberx.settings.open'), { app: w.app }, 'fx-btn fx-btn--ghost', { address: address('settings'), label: `Open ${settings.label}`, title: 'Settings', pressed: false }, ...parts(icon('settings'), words('Settings')))]
    : [];
  const controls = el('div', 'fx-row fx-row--tight', {},
    ...settingsButton,
    commandButton(pin, { app: w.app }, 'fx-btn fx-btn--ghost', { address: address('pin'), label: w.pinned ? `Unpin ${w.label} from the dock` : `Pin ${w.label} to the dock`, title: w.pinned ? 'Unpin from the dock' : 'Pin to the dock', pressed: w.pinned }, ...parts(icon('star'), words(w.pinned ? 'Pinned' : 'Pin'))),
    commandButton(commands.get('amberx.window.minimize'), { app: w.app }, 'fx-btn fx-btn--ghost', { address: address('minimize'), label: `Minimize ${w.label}`, title: 'Minimize' }, words('Minimize')),
    commandButton(commands.get('amberx.window.maximize'), { app: w.app }, 'fx-btn fx-btn--ghost', { address: address('maximize'), label: w.maximized ? `Restore ${w.label}` : `Maximize ${w.label}`, title: w.maximized ? 'Restore' : 'Maximize', pressed: w.maximized }, words(w.maximized ? 'Restore' : 'Maximize')),
    commandButton(commands.get('amberx.window.close'), { app: w.app }, 'fx-btn fx-btn--ghost', { address: address('close'), label: `Close ${w.label}`, title: 'Close' }, ...parts(icon('x'), words('Close'))));
  const mine = view.commands.filter((c) => c.owner === w.app).map((c) => c.label);
  // an app installed from a manifest has its own app menu and nav (amberx-app@1); the shell made them, the page draws them
  const own = view.appViews?.[w.app];
  const screen = el('div', 'fx-stack fx-stack--sm', {},
    el('p', 'fx-text', {}, 'This app has no screen here yet.'),
    ...(mine.length ? [el('p', 'fx-text fx-text--sm fx-muted', {}, `It answers to: ${mine.join(', ')}.`)] : []));
  const node = el('section', `fx-window${w.focused ? ' is-focused' : ''}${w.maximized ? ' is-maximized' : ''}`, { role: 'dialog', 'aria-label': w.label, 'data-axf-target': w.address, 'data-axf-window': w.app },
    el('header', 'fx-window__title', {}, el('span', 'fx-window__name', {}, w.label), controls),
    ...(own?.menu?.menus?.length ? drawAppMenu(w, own.menu) : []),
    el('div', 'fx-window__body', {}, settings?.open ? drawSettings(w, settings, commands) : own?.nav && !own.nav.empty
      // beside the screen; on a narrow screen the stylesheet lays a nav out as a strip, so it goes above the screen
      ? el('div', `fx-split ${root.hasAttribute('data-fx-narrow') ? 'fx-split--v' : 'fx-split--h'}`, {}, el('div', 'fx-split__cell', {}, drawAppNav(w, own.nav, commands)), el('div', 'fx-split__cell fx-grow', {}, screen))
      : screen));
  // a tap anywhere on a window behind brings it to the top: the same command its dock button runs
  if (open && !w.focused) node.addEventListener('click', () => { void run(open.id, { app: w.app }); });
  // an app that overrides axHub wears its own preset theme: the stylesheet scopes it to this window, and what the
  // look keys off the root (button fill, card variant) is stamped on the window instead
  const look = view.appLooks?.[w.app];
  if (look) {
    for (const [k, v] of Object.entries(look.attrs ?? {})) if (/^data-fx-[a-z-]+$/.test(k)) node.setAttribute(k, String(v));
    if (look.skin?.id) node.setAttribute('data-fx-skin', look.skin.id);
  }
  place(node, w);
  return node;
}

/* ------------------------------------------------------------------ the dock: pinned and open apps */

function drawDock(view, commands) {
  const open = commands.get('amberx.open');
  const minimize = commands.get('amberx.window.minimize');
  const home = commands.get('amberx.desktop');
  const group = el('div', 'fx-toolbar__group', { role: 'group', 'aria-label': 'Desktop' },
    commandButton(home, {}, 'fx-btn fx-btn--quiet', { title: 'Show the desktop', pressed: !view.workspace.focused }, ...parts(icon('home'), words('Desktop'))));
  const apps = el('div', 'fx-toolbar__group', { role: 'group', 'aria-label': 'Pinned and open apps' });
  for (const item of view.workspace.dock) {
    // the app on top goes away on a second press, like any dock; every other press opens it or brings it back
    const command = item.focused ? minimize : open;
    const state = item.focused ? 'on top' : item.minimized ? 'minimized' : item.open ? 'open' : 'pinned';
    apps.append(commandButton(command, { app: item.id }, item.focused ? 'fx-btn fx-btn--primary' : item.open ? 'fx-btn' : 'fx-btn fx-btn--quiet',
      { address: item.address, label: `${item.label} (${state})`, title: item.focused ? `Minimize ${item.label}` : `Open ${item.label}`, pressed: item.focused }, ...parts(icon(item.icon), words(item.label, 'fx-text fx-text--truncate'))));
  }
  return view.workspace.dock.length ? [group, apps] : [group];
}

/* ------------------------------------------------------------------ the screen the windows fit on */

let fitted = '';

/** Tell the shell how big the screen is and which part of it windows may use (everything above the dock). */
function fit(view, commands) {
  const command = commands.get('amberx.windows.fit');
  if (!command) return;
  const box = $('amberx-main').getBoundingClientRect();
  const size = { width: Math.round(window.innerWidth), height: Math.round(window.innerHeight), work: { x: Math.round(box.left), y: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) } };
  const now = JSON.stringify(size);
  // while another command is on its way this one would be dropped: the next draw asks again
  if (busy || now === fitted || !size.work.width || !size.work.height) return;
  fitted = now;
  void run(command.id, size, true);
}
let settle = 0;
window.addEventListener('resize', () => { clearTimeout(settle); settle = setTimeout(() => { void draw(); }, 200); });

/** What the shell last said; `paint` draws it again without asking (a menu opening, a press being armed). */
let shown = null;

async function draw() {
  shown = await ask('api/shell');
  paint();
}

function paint() {
  const view = shown;
  if (!view) return;
  const area = $('amberx-view');
  if (!view.ok || !view.desktop || !view.workspace) {
    $('amberx-sub').textContent = '';
    $('amberx-actions').replaceChildren();
    area.replaceChildren(el('div', 'fx-card', {}, el('div', 'fx-card__body', {}, el('p', 'fx-empty', {}, view.message || 'The shell did not answer.'))));
    $('amberx-windows').replaceChildren();
    $('amberx-dock').replaceChildren();
    return;
  }
  applyLook(view.look);
  refreshLook(view.lookKey);
  const commands = new Map(view.commands.map((c) => [c.id, c]));
  area.replaceChildren(...drawIcons(view, commands));
  $('amberx-dock').replaceChildren(...drawDock(view, commands));
  $('amberx-windows').replaceChildren(...view.workspace.windows.filter((w) => !w.minimized).map((w) => drawWindow(view, commands, w)));
  fit(view, commands);
}

stamp();
void draw();
