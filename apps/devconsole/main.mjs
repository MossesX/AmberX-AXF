/**
 * The AmberX desktop in a browser (devconsole.amberxai.com): draws what the shell says and runs its commands.
 *
 * Everything shown comes from `GET /api/shell` (amberx-host@1): an icon per installed app, the windows apps are open
 * in, the dock (pinned and open apps) and the look in force. Which windows are open, where they are, which is on top
 * and what is pinned is the shell's to say (the framework's windows and dock engines run there); this page only draws
 * it. Everything pressed is one of the shell's registered commands, sent to `POST /api/shell/run`, the same command
 * voice, REST and MCP run. This file adds no action of its own.
 *
 * It draws with the framework's stylesheet classes only (`fx-*` from `/axf.css`) and the look's variables
 * (`/look.css`); it sets no colour, size or font. The one thing it writes on an element is where a window is
 * (`place`: the rectangle and stacking order the windows engine gave it). It keeps nothing: no browser storage, no
 * cookie. What it shows is read again from the shell after every command.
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

/** One open app in its window. The app draws its own screens; until it has a page here, the window says what it answers to. */
function drawWindow(view, commands, w) {
  const open = commands.get('amberx.open');
  const address = (button) => `${w.address}/button:${button}`;
  const pin = w.pinned ? commands.get('amberx.unpin') : commands.get('amberx.pin');
  const controls = el('div', 'fx-row fx-row--tight', {},
    commandButton(pin, { app: w.app }, 'fx-btn fx-btn--ghost', { address: address('pin'), label: w.pinned ? `Unpin ${w.label} from the dock` : `Pin ${w.label} to the dock`, title: w.pinned ? 'Unpin from the dock' : 'Pin to the dock', pressed: w.pinned }, ...parts(icon('star'), words(w.pinned ? 'Pinned' : 'Pin'))),
    commandButton(commands.get('amberx.window.minimize'), { app: w.app }, 'fx-btn fx-btn--ghost', { address: address('minimize'), label: `Minimize ${w.label}`, title: 'Minimize' }, words('Minimize')),
    commandButton(commands.get('amberx.window.maximize'), { app: w.app }, 'fx-btn fx-btn--ghost', { address: address('maximize'), label: w.maximized ? `Restore ${w.label}` : `Maximize ${w.label}`, title: w.maximized ? 'Restore' : 'Maximize', pressed: w.maximized }, words(w.maximized ? 'Restore' : 'Maximize')),
    commandButton(commands.get('amberx.window.close'), { app: w.app }, 'fx-btn fx-btn--ghost', { address: address('close'), label: `Close ${w.label}`, title: 'Close' }, ...parts(icon('x'), words('Close'))));
  const mine = view.commands.filter((c) => c.owner === w.app).map((c) => c.label);
  const node = el('section', `fx-window${w.focused ? ' is-focused' : ''}${w.maximized ? ' is-maximized' : ''}`, { role: 'dialog', 'aria-label': w.label, 'data-axf-target': w.address, 'data-axf-window': w.app },
    el('header', 'fx-window__title', {}, el('span', 'fx-window__name', {}, w.label), controls),
    el('div', 'fx-window__body', {}, el('div', 'fx-stack fx-stack--sm', {},
      el('p', 'fx-text', {}, 'This app has no screen here yet.'),
      ...(mine.length ? [el('p', 'fx-text fx-text--sm fx-muted', {}, `It answers to: ${mine.join(', ')}.`)] : []))));
  // a tap anywhere on a window behind brings it to the top: the same command its dock button runs
  if (open && !w.focused) node.addEventListener('click', () => { void run(open.id, { app: w.app }); });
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

async function draw() {
  const view = await ask('api/shell');
  const area = $('amberx-view');
  if (!view.ok || !view.desktop || !view.workspace) {
    $('amberx-sub').textContent = '';
    area.replaceChildren(el('div', 'fx-card', {}, el('div', 'fx-card__body', {}, el('p', 'fx-empty', {}, view.message || 'The shell did not answer.'))));
    $('amberx-windows').replaceChildren();
    $('amberx-dock').replaceChildren();
    return;
  }
  applyLook(view.look);
  const commands = new Map(view.commands.map((c) => [c.id, c]));
  area.replaceChildren(...drawIcons(view, commands));
  $('amberx-dock').replaceChildren(...drawDock(view, commands));
  $('amberx-windows').replaceChildren(...view.workspace.windows.filter((w) => !w.minimized).map((w) => drawWindow(view, commands, w)));
  fit(view, commands);
}

stamp();
void draw();
