/**
 * The AmberX desktop in a browser (devconsole.amberxai.com): draws what the shell says and runs its commands.
 *
 * Everything shown comes from `GET /api/shell` (amberx-host@1): the desktop's tiles, the app that is open and the look
 * in force. Everything pressed is one of the shell's registered commands, sent to `POST /api/shell/run`, the same
 * command voice, REST and MCP run. This file adds no action of its own.
 *
 * It draws with the framework's stylesheet classes only (`fx-*` from `/axf.css`) and the look's variables
 * (`/look.css`); it sets no colour, size or font, and no inline style. It keeps nothing: no browser storage, no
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
  stamp();
}
dark.addEventListener('change', stamp);
window.addEventListener('resize', stamp);

/* ------------------------------------------------------------------ what is said back */

function toast(message, tone = 'danger') {
  const note = el('div', `fx-toast fx-toast--${tone}`, { role: tone === 'danger' ? 'alert' : 'status' }, el('div', 'fx-toast__text', {}, el('span', 'fx-text', {}, message)));
  $('amberx-toasts').append(note);
  setTimeout(() => note.remove(), 6000);
}

/* ------------------------------------------------------------------ commands */

let busy = false;

/** Run one of the shell's commands, then draw what the shell says now. */
async function run(command, args = {}) {
  if (busy) return;
  busy = true;
  $('amberx-view').setAttribute('aria-busy', 'true');
  try {
    const r = await ask('/api/shell/run', { command, args });
    if (!r.ok) toast(r.message || 'That did not work.');
    await draw();
  } finally {
    busy = false;
    $('amberx-view').removeAttribute('aria-busy');
  }
}

/** A button that runs a registered command. Its address is the command's, so console-control@1 reaches the same thing. */
function commandButton(command, label, args, className = 'fx-btn fx-btn--ghost') {
  const b = el('button', className, { type: 'button', 'data-axf-target': command.address, 'data-axf-command': command.id, title: command.label }, label);
  b.addEventListener('click', () => { void run(command.id, args); });
  return b;
}

/* ------------------------------------------------------------------ the desktop */

function drawDesktop(view, commands) {
  const open = commands.get('amberx.open');
  const { tiles, hidden } = view.desktop;
  $('amberx-title').textContent = 'AmberX';
  $('amberx-sub').textContent = tiles.length === 1 ? '1 app on the desktop' : `${tiles.length} apps on the desktop`;
  $('amberx-actions').replaceChildren();

  if (!tiles.length) {
    const words = hidden.length ? 'Every app is hidden from the desktop.' : 'No apps are installed yet. Apps and plugins show up here when they plug into the shell.';
    return [el('div', 'fx-card', {}, el('div', 'fx-card__body', {}, el('p', 'fx-empty', {}, words)))];
  }
  const grid = el('div', 'fx-slot__grid', { role: 'list', 'aria-label': 'Apps' });
  for (const t of tiles) {
    const tile = el('button', 'fx-assetcard', { type: 'button', role: 'listitem', 'data-axf-target': t.address, 'data-axf-command': t.command, title: `Open ${t.label}` },
      el('span', 'fx-assetcard__meta', {},
        el('span', 'fx-assetcard__title', {}, el('span', 'fx-text fx-text--strong fx-text--truncate', {}, t.label)),
        el('span', 'fx-text fx-text--sm fx-muted', {}, 'Open')));
    if (open) tile.addEventListener('click', () => { void run(open.id, { app: t.id }); });
    else tile.disabled = true;
    grid.append(tile);
  }
  return [grid];
}

/** An app is open: it draws its own screens. Until it has a page here, the shell says which one and how to get back. */
function drawApp(view, commands) {
  const app = view.apps.find((a) => a.id === view.state.app);
  const back = commands.get('amberx.desktop');
  $('amberx-title').textContent = app?.label ?? view.state.app;
  $('amberx-sub').textContent = 'Open on AmberX';
  $('amberx-actions').replaceChildren(...(back ? [commandButton(back, 'Desktop')] : []));
  const mine = view.commands.filter((c) => c.owner === view.state.app).map((c) => c.label);
  return [el('div', 'fx-card', {}, el('div', 'fx-card__body fx-stack fx-stack--sm', {},
    el('p', 'fx-text', {}, 'This app has no screen here yet.'),
    ...(mine.length ? [el('p', 'fx-text fx-text--sm fx-muted', {}, `It answers to: ${mine.join(', ')}.`)] : [])))];
}

async function draw() {
  const view = await ask('/api/shell');
  const area = $('amberx-view');
  if (!view.ok || !view.desktop) {
    $('amberx-sub').textContent = '';
    area.replaceChildren(el('div', 'fx-card', {}, el('div', 'fx-card__body', {}, el('p', 'fx-empty', {}, view.message || 'The shell did not answer.'))));
    return;
  }
  applyLook(view.look);
  const commands = new Map(view.commands.map((c) => [c.id, c]));
  area.replaceChildren(...(view.state.screen === 'app' && view.state.app ? drawApp(view, commands) : drawDesktop(view, commands)));
}

stamp();
void draw();
