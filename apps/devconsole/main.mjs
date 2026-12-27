/**
 * The AmberX desktop in a browser (devconsole.amberxai.com): draws what the shell says and runs its commands.
 *
 * Everything shown comes from `GET /api/shell` (amberx-host@1): an icon per installed app, the windows apps are open
 * in, each open app's own app menu and nav (amberx-app@1: they come with its manifest), the apps that can be installed,
 * each app's settings screen (amberx-app-settings@1: the default settings interface: a skin dropdown and light or dark, the app's notifications, About and Reset),
 * the dock (pinned and open apps), the look in force and edit mode (amberx-edit@1: each open app's menus, nav and
 * layout as they were edited and, while it is on, the pieces that can be tapped and the bar of changes; the
 * selection matrix, amberx-edit-landing@1: every logged tweak with a checkbox, to land just the checked ones) and the
 * skin preview (amberx-skin-preview@1: a preset skin tried on, with every element on one screen). Which windows are open, where they are, which is on top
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
 *
 * When something goes wrong it is said and logged, never a blank page: a shell that does not answer (the network of a
 * phone coming back, the container being deployed) is asked again by itself and what is on screen stays; an error of
 * the page itself goes to axHub (amberx-page-errors@1, `page-errors.mjs`: the command `amberx.page.error`).
 */
import { PAGE_ERROR_COMMAND, createPageErrorLog, retryDelay } from './page-errors.mjs';
// the desktop widgets' own rules (desktop-widget@1), the framework's file as it is: where each widget sits on this screen
import { dropCell, layoutWidgets, widgetForm } from './desktop-widget-rules.mjs';

const $ = (id) => document.getElementById(id);
const root = document.documentElement;

/* ------------------------------------------------------------------ what goes wrong is logged on axHub */

/** Every error of this page: sent to the shell as a command, straight away or once the shell answers again. */
const pageErrors = createPageErrorLog({
  where: () => ({ page: `${location.pathname}${location.search}`, agent: navigator.userAgent, shell: root.getAttribute('data-axf-shell') ?? '', width: window.innerWidth, height: window.innerHeight }),
  // not through `run`: logging draws nothing and never waits behind a command
  send: async (error) => {
    const res = await fetch('api/shell/run', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ command: PAGE_ERROR_COMMAND, args: error }), credentials: 'same-origin', cache: 'no-store', keepalive: true });
    return res.ok;
  },
});
pageErrors.watch(window);

/** A framework-classed element: `el('button', 'fx-btn', { type: 'button' }, 'Open')`. */
function el(tag, className, attrs = {}, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  for (const c of children) node.append(c);
  return node;
}

/** What `ask` answers when the shell could not be reached at all (`away`: the page asks again by itself). */
const AWAY = Object.freeze({ ok: false, code: 'failed', away: true, message: 'The shell did not answer. Trying again.' });

/**
 * Ask the shell. Always answers, never throws: with no network, a request cut off or the host away (a deploy), the
 * answer is `AWAY`. A phone does all three, and a tab of the Android console app has no reload button to get out of
 * a page that stopped there.
 */
/**
 * The owner looking at somebody's desktop as they see it (amberx-people@1): the page was opened with a pass
 * (`/?as=<pass>`), and everything it asks the host carries it. The host answers from that person's desktop, read only.
 */
const VIEW_PASS = (() => { try { const pass = new URLSearchParams(window.location?.search ?? '').get('as') ?? ''; return /^[A-Za-z0-9_-]{24,96}$/.test(pass) ? pass : ''; } catch { return ''; } })();
const viaPass = (path) => (VIEW_PASS ? `${path}${path.includes('?') ? '&' : '?'}as=${VIEW_PASS}` : path);

async function ask(path, body) {
  let res;
  try {
    res = await fetch(viaPass(path), {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'content-type': 'application/json', accept: 'application/json' } : { accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch { return AWAY; }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON: the sign-in wall's own page, or the host is away */ }
  if (data && typeof data === 'object') return data;
  return res.status === 401 || res.status === 403 ? { ok: false, code: 'not_signed_in', message: 'Sign in on axHub, then load this page again.' } : AWAY;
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

/** The attributes the look in force stamped on the root; another look takes away the ones it does not set. */
let stamped = [];

function applyLook(look) {
  if (!look || typeof look !== 'object') return;
  mode = look.mode === 'light' || look.mode === 'dark' ? look.mode : 'system';
  viewports = Array.isArray(look.viewports) ? look.viewports.filter((v) => v && /^data-fx-[a-z]+$/.test(v.attr) && Number.isFinite(v.maxWidth)) : [];
  const attrs = Object.entries(look.attrs ?? {}).filter(([k]) => /^data-fx-[a-z-]+$/.test(k));
  for (const k of stamped) if (!attrs.some(([name]) => name === k)) root.removeAttribute(k);
  for (const [k, v] of attrs) root.setAttribute(k, String(v));
  stamped = attrs.map(([k]) => k);
  if (look.skin?.id) root.setAttribute('data-fx-skin', look.skin.id);
  icons = look.icons && typeof look.icons === 'object' ? look.icons : null;
  stamp();
}

/** The stylesheet of the look is read again when the look changed: another skin on axHub, or an app's own pick. */
let lookKey = null;
let lookTurn = 0;
function refreshLook(key) {
  if (typeof key !== 'string') return;
  if (lookKey !== null && key !== lookKey) $('amberx-look').setAttribute('href', viaPass(`look.css?turn=${++lookTurn}`));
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

/**
 * The tone of an app's tile: one of the look's colours (`desktop.css` maps each name to its tokens), picked from the
 * app's id so an app keeps its colour everywhere it is drawn (desktop, dock, window).
 */
const TONES = ['accent', 'info', 'success', 'warning', 'danger', 'sea', 'ember', 'plum'];
function toneOf(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return TONES[h % TONES.length];
}
/** An app's coloured tile with its glyph; `tone` = a tone name, or `system` / `offer` for the glass tile. */
const art = (glyph, tone) => el('span', 'amberx-art', { 'data-tone': tone, 'aria-hidden': 'true' }, ...parts(icon(glyph)));
/** A button that runs a command, drawn as the framework's bare tappable row (no control chrome) and laid out by `desktop.css`. */
function rowButton(command, args, className, o, ...children) {
  const b = commandButton(command, args, className, o, ...children);
  b.setAttribute('data-fx-row', '');
  return b;
}

/* ------------------------------------------------------------------ what is said back */

function toast(message, tone = 'danger', action = null) {
  const note = el('div', `fx-toast fx-toast--${tone}`, { role: tone === 'danger' ? 'alert' : 'status' }, el('div', 'fx-toast__text', {}, el('span', 'fx-text', {}, message)));
  // one press beside what was said (Undo): it runs once and the note goes; a note with a press stays a little longer
  if (action) {
    const b = el('button', 'fx-btn fx-toast__act', { type: 'button', 'data-axf-target': action.address, 'data-axf-command': action.command, title: action.title ?? action.label }, words(action.label));
    b.addEventListener('click', (e) => { e.stopPropagation(); note.remove(); action.press(); });
    note.append(b);
  }
  $('amberx-toasts').append(note);
  setTimeout(() => note.remove(), action ? 10000 : 6000);
}

/* ------------------------------------------------------------------ commands */

let busy = false;
/**
 * Whether the command on its way is the page's own housekeeping (fitting the windows, the list of a link, a search
 * being typed), and the press made meanwhile. A press never loses to housekeeping: it runs right after it. A press
 * made while another press is on its way is still dropped, so a double tap never does a thing twice.
 */
let busyQuiet = false;
let pressNext = null;

/**
 * Run one of the shell's commands, then draw what the shell says now. `quiet` = the page's own housekeeping: no toast.
 * `say` = what the shell said back is shown too (a specimen of the skin preview: its press is only seen and heard).
 */
async function run(command, args = {}, quiet = false, say = false, after = null) {
  if (busy) { if (busyQuiet && !quiet) pressNext = [command, args, say, after]; return; }
  busy = true;
  busyQuiet = quiet;
  if (!quiet) { openMenu = ''; armed = ''; rowMenu = null; ctxMenu = null; }
  $('amberx-view').setAttribute('aria-busy', 'true');
  const fill = quiet ? null : fills(command, args);
  clearTimeout(loadTimer);
  if (fill) loadTimer = setTimeout(() => { focusAfterLoad = document.activeElement?.getAttribute?.('data-axf-target') ?? ''; loading = fill; paint(); }, LOAD_AFTER_MS);
  try {
    // what was typed into a rule and not sent yet goes first: no press ever leaves typed words behind
    const typed = await flushEdit();
    const r = command === EDIT_FLUSH || (typed.away && !typed.ok) ? typed : await ask('api/shell/run', { command, args });
    // a command the shell never got is not sent again by itself: it is said, and the press is the person's to repeat
    if (!r.ok && !quiet) toast(r.away ? 'The shell did not answer, so that was not done. Try it again in a moment.' : r.message || 'That did not work.');
    // a change that can be taken back says so with its Undo (`r.undo`, a command of the same app), whoever pressed;
    // one that is asked about first (`r.asked`) says nothing here: the question is on the screen
    // (a list that was only asked for carries the Undo of its tools: that is no change, and says nothing here)
    else if (r.ok && typeof r.said === 'string' && !r.asked && (say || (r.undo && !fill))) {
      const undo = r.undo && typeof r.undo.command === 'string' ? `${command.split('.')[0]}.${r.undo.command}` : '';
      toast(r.undo ? r.said.replace(/ Say "undo[^"]*" to [a-z ]+\.$/, '') : r.said, 'success', undo ? { label: r.undo.label ?? 'Undo', title: 'Take this change back', command: undo, address: `view:${command.split('.')[0]}/button:toast-undo`, press: () => { void run(undo, r.undo.args ?? {}, false, true); } } : null);
    }
    // an answer that hands over words to copy (`copy`) puts them on the clipboard: the press was the person's own
    // an answer that hands over a file (`file`, `name`) is saved by the browser; one that names a page (`openUrl`) opens it
    if (r.ok && r.file && typeof r.file === 'object' && typeof r.name === 'string' && !quiet) downloadFile(r);
    if (r.ok && typeof r.openUrl === 'string' && r.openUrl && !quiet) openAnswered(r.openUrl);
    // a leave of the desktop (desktop-leave@1): the AXF Console app puts it away; a plain browser has nothing to leave to
    if (r.ok && r.leave && typeof r.leave === 'object' && !quiet) { leaveSeen = Math.max(leaveSeen, Number(r.leave.n) || 0); leaveDesktop(); }
    if (r.ok && typeof r.copy === 'string' && r.copy) { try { await navigator.clipboard.writeText(r.copy); } catch { toast('This browser did not let the page copy that. The words are in the answer.', 'warning'); } }
    // what the press itself wants done once the shell took it (the words typed into a form are let go)
    if (r.ok && after) { try { after(r); } catch { /* the press's own trouble */ } }
    // an answer that says where to look next (`focus`: "appearance" opens Settings at its Appearance) takes the keyboard there
    if (r.ok && typeof r.focus === 'string' && r.focus && !quiet) focusNext = r.focus;
    await draw();
    // a tip's Show me that is about one of the desktop's menus (desktop-tips@1): the menu opens, the card stays where it is
    if (r.ok && typeof r.tipsMenu === 'string' && !quiet) openTipMenu(r.tipsMenu);
    return r;
  } finally {
    busy = false;
    $('amberx-view').removeAttribute('aria-busy');
    if (endLoading()) paint();
    if (pressNext) { const [c, a, s, f] = pressNext; pressNext = null; void run(c, a, false, s, f); }
  }
}

/**
 * A button that runs a registered command. `o.address` is where console-control@1 reaches this very button (else the
 * command's own address); a command the shell does not have leaves the button there but disabled.
 */
function commandButton(command, args, className, o, ...children) {
  const b = el('button', className, { type: 'button', 'data-axf-target': o.address ?? command?.address, 'data-axf-command': command?.id, title: o.title ?? command?.label, 'aria-label': o.label, 'aria-pressed': o.pressed === undefined ? undefined : String(o.pressed) }, ...children);
  // `o.inert`: drawn as it is, but a press is not its own (edit mode: a tap on it picks it as a piece instead)
  if (o.inert) return b;
  // a press shows at once where it was made (the answer draws everything again, so the mark goes by itself)
  if (command) b.addEventListener('click', (e) => { e.stopPropagation(); if (!busy || busyQuiet) { b.setAttribute('data-axf-waiting', ''); b.closest?.('[data-axf-row]')?.setAttribute('data-axf-waiting', ''); } void run(command.id, args); });
  else b.disabled = true;
  return b;
}
const words = (text, className = 'fx-text') => el('span', className, {}, text);

/* ------------------------------------------------------------------ states that are not the usual content */

/**
 * Nothing here, nothing found, an error, away, not allowed: what happened as a word (with its dot, never the dot
 * alone), what it means in a sentence, then what to do next (`acts`: buttons or links, already made). An error can
 * carry what the screen said, word for word, under the sentence.
 */
function stateBlock(kind, title, text, acts = [], o = {}) {
  const presses = acts.filter(Boolean);
  return el('div', 'fx-state', { role: kind === 'error' || kind === 'denied' ? 'alert' : 'status', 'data-state': kind, 'data-axf-target': o.address },
    el('p', 'fx-state__title', {}, title), el('p', 'fx-state__text', {}, text),
    ...(o.detail ? [el('pre', 'fx-state__detail', { 'aria-label': 'What it said' }, o.detail)] : []),
    ...(presses.length ? [el('div', 'fx-state__acts', {}, ...presses)] : []));
}
/** A grey shape where something will be (`w`: 1 to 6, how much of its place it fills; `kind`: title, block, dot, pill). */
const skel = (w, kind = '') => el('span', `fx-skel${kind ? ` fx-skel--${kind}` : ''}`, { 'data-w': w ? String(w) : undefined, 'aria-hidden': 'true' });

/**
 * A press that is waiting for its answer, and the part of a screen it will fill: after a moment that part shows grey
 * shapes where the real things will be (a quick answer never flashes them). Gone with the answer.
 */
let loading = null;
let loadTimer = 0;
let focusAfterLoad = '';
const LOAD_AFTER_MS = 150;
/** What a command of a panes screen fills: the opened item (`show`, `next`, `previous`) or the list (`open`). */
function fills(command, args) {
  const dot = command.indexOf('.');
  const app = command.slice(0, dot); const id = command.slice(dot + 1);
  const screen = shown?.ok ? shown.appScreens?.[app] : null;
  if (!screen?.ok || screen.kind !== 'panes') return null;
  if (id === 'show' || id === 'next' || id === 'previous') return screen.layoutOpen ? { app, part: 'detail', id: typeof args?.id === 'string' ? args.id : '' } : null;
  return id === 'open' || id === 'filter.clear' ? { app, part: 'list' } : null;
}
/**
 * A long list is drawn a stretch at a time: the first rows at once, the next stretch when the end of what is drawn
 * comes near (or its "Show more" is pressed), added under the rows that are there without drawing anything again. So a
 * list of 500 opens, and answers a press, as fast as a list of 50. Per app: the list it is about (its filters) and
 * how many rows are drawn; another list starts at the first stretch again.
 */
const ROWS_AT_ONCE = 60;
const rowsDrawn = new Map();
let rowsWatch = null;

/** The answer is here (or the shell is away): the grey shapes go. True when they were on screen. */
function endLoading() {
  clearTimeout(loadTimer);
  const was = Boolean(loading);
  if (was && focusAfterLoad) focusNext = focusNext || focusAfterLoad;
  loading = null; focusAfterLoad = '';
  return was;
}

/* ------------------------------------------------------------------ edit mode: tap a piece, change it there */

/** What the shell says of an app's screen as edited (amberx-edit@1): its layout, and which sections collapse. */
const editedOf = (view, app) => view.edit?.apps?.[app] ?? null;
/** The same, only while edit mode is on: then its pieces can be tapped. */
const editingOf = (view, app) => (view.edit?.on ? editedOf(view, app) : null);

/**
 * Make an element a piece that can be tapped in edit mode: a tap picks it (the shell's `amberx.edit.pick`), and the
 * edit bar then shows the changes that work on it. The framework's arrange outline marks what can be tapped and its
 * focus tint the piece picked; what is inside a piece is not pressed while editing.
 */
function asPiece(node, editing, pieceId, commands) {
  const pick = commands.get('amberx.edit.pick');
  if (!editing || !pieceId || !pick || !editing.pieces.some((p) => p.id === pieceId)) return node;
  node.classList.add('fx-arrange__item');
  node.setAttribute('data-axf-piece', pieceId);
  node.setAttribute('data-axf-command', pick.id);
  if (!['BUTTON', 'INPUT'].includes(node.tagName)) { node.setAttribute('role', 'button'); node.setAttribute('tabindex', '0'); }
  if (editing.picked === pieceId) { node.classList.add('fx-control-focus'); node.setAttribute('aria-current', 'true'); }
  const go = (e) => { e.preventDefault(); e.stopPropagation(); void run(pick.id, { app: editing.app, piece: pieceId }); };
  node.addEventListener('click', go);
  node.addEventListener('keydown', (e) => { if (e.target === node && (e.key === 'Enter' || e.key === ' ')) go(e); });
  return node;
}

/**
 * The edit bar of the app in this window: what is picked, a button per change that works on it, a Show for every
 * hidden piece, Reset every edit and Done. Every button is one of the shell's commands.
 */
function drawEditBar(w, editing, commands, changes) {
  const bar = editing.bar;
  const group = (label, ...nodes) => el('div', 'fx-toolbar__group', { role: 'group', 'aria-label': label }, ...nodes);
  const button = (a, className = 'fx-btn fx-btn--quiet') => {
    if (a.confirm) {
      const waiting = armed === a.address;
      const b = el('button', className, { type: 'button', 'data-axf-target': a.address, 'data-axf-command': a.command, title: a.hint ?? a.label, 'aria-pressed': String(waiting) }, words(waiting ? `${a.label}: press again` : a.label));
      b.addEventListener('click', (e) => { e.stopPropagation(); pressItem(a); });
      return b;
    }
    return commandButton(commands.get(a.command), a.args, className, { address: a.address, title: a.hint ?? a.label, pressed: a.on }, words(a.label));
  };
  const nodes = [group('Edit mode', el('span', 'fx-text fx-text--truncate', { title: bar.hint }, bar.title))];
  // choices of one thing (where the navigation sits) are one segmented control; the rest are buttons
  const choices = bar.actions.filter((a) => a.on !== undefined);
  const presses = bar.actions.filter((a) => a.on === undefined && !a.input);
  if (choices.length) {
    const seg = el('div', 'fx-seg', { role: 'group', 'aria-label': 'Navigation' });
    for (const a of choices) seg.append(commandButton(commands.get(a.command), a.args, `fx-seg__opt${a.on ? ' is-on' : ''}`, { address: a.address, title: a.hint ?? a.label, pressed: a.on }, a.label));
    nodes.push(group('Layout', seg));
  }
  if (presses.length) nodes.push(group('Changes', ...presses.map((a) => button(a))));
  for (const a of bar.actions.filter((x) => x.input)) {
    // typed words (a new name): sent with the command when the button, or Enter, is pressed
    const command = commands.get(a.command);
    const input = el('input', 'fx-input fx-input--sm', { type: 'text', value: a.input.value, maxlength: '64', 'aria-label': a.input.label, 'data-axf-target': `${a.address}-text` });
    const send = () => { if (command && input.value.trim()) void run(command.id, { ...a.args, [a.input.arg]: input.value }); };
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') send(); });
    const b = el('button', 'fx-btn fx-btn--quiet', { type: 'button', 'data-axf-target': a.address, 'data-axf-command': a.command, title: a.hint ?? a.label }, words(a.label));
    b.addEventListener('click', (e) => { e.stopPropagation(); send(); });
    if (!command) b.disabled = true;
    nodes.push(group(a.label, input, b));
  }
  if (bar.hidden.length) nodes.push(group('Hidden', ...bar.hidden.map((a) => button(a))));
  // Changes opens the selection matrix: every logged tweak with a checkbox, to land just the checked ones
  nodes.push(group('Edit mode', ...(changes ? [button(changes)] : []), ...(bar.resetAll ? [button(bar.resetAll)] : []), button(bar.done, 'fx-btn fx-btn--primary')));
  return el('div', 'fx-toolbar', { role: 'toolbar', 'aria-label': `${w.label}: edit`, 'data-axf-toolbar': `${w.app}-edit`, 'data-axf-target': bar.address, 'data-axf-edit-bar': w.app }, ...nodes);
}

/* ------------------------------------------------------------------ the selection matrix: check the tweaks to land */

/** What a logged tweak's chip says of where it stands (amberx-edit-landing@1). */
const MATRIX_CHIPS = { logged: ['Logged', 'fx-chip'], asked: ['Asked to land', 'fx-chip fx-chip--warning'], running: ['On a branch', 'fx-chip fx-chip--warning'], ci: ['In CI', 'fx-chip fx-chip--warning'], merged: ['Landed', 'fx-chip fx-chip--success'] };

/**
 * The selection matrix of the app in this window: every logged tweak with a checkbox, and a toolbar that checks them
 * all, unchecks them and lands just the checked ones. Every box and button is one of the shell's commands.
 */
function drawMatrix(w, matrix, commands) {
  const group = (label, ...nodes) => el('div', 'fx-toolbar__group', { role: 'group', 'aria-label': label }, ...nodes);
  const button = (a, className = 'fx-btn fx-btn--quiet') => actionButton(a, commands, className, {}, words(a.label));
  const { bar } = matrix;
  const toolbar = el('div', 'fx-toolbar', { role: 'toolbar', 'aria-label': `${w.label}: changes`, 'data-axf-toolbar': `${w.app}-changes`, 'data-axf-target': bar.address },
    group('Checked', el('span', 'fx-text', {}, matrix.checked === 1 ? '1 checked' : `${matrix.checked} checked`), ...[bar.checkAll, bar.uncheckAll].filter(Boolean).map((a) => button(a))),
    // Send it live is the one switch (the checked tweaks, or all of them when none is checked); Take it back undoes the last send
    group('Send', ...(bar.send ? [button(bar.send, 'fx-btn fx-btn--primary')] : []), ...(bar.back ? [button(bar.back)] : [])),
    group('Land', ...(bar.land ? [button(bar.land, bar.send ? 'fx-btn' : 'fx-btn fx-btn--primary')] : []), ...(bar.cancel ? [button(bar.cancel)] : []), button(bar.close)));
  const list = el('div', 'fx-stack fx-stack--sm', { role: 'list', 'aria-label': matrix.title });
  for (const r of matrix.rows) {
    const command = r.toggle ? commands.get(r.toggle.command) : null;
    const box = el('input', 'fx-check', { type: 'checkbox', 'aria-label': r.summary, 'data-axf-target': r.address, 'data-axf-command': command?.id });
    box.checked = r.checked;
    box.disabled = !command;
    box.addEventListener('click', (e) => e.stopPropagation());
    if (command) box.addEventListener('change', () => { void run(command.id, r.toggle.args); });
    const [said, chip] = MATRIX_CHIPS[r.state] ?? MATRIX_CHIPS.logged;
    list.append(el('div', 'fx-row fx-row--between fx-row--wrap', { role: 'listitem', 'data-axf-change': r.id },
      el('label', `fx-checkrow${box.disabled ? ' is-disabled' : ''}`, { title: r.why }, box, words(`${r.n}. ${r.summary}`)),
      el('span', 'fx-row fx-row--tight', {},
        words(`${r.screen} · ${new Date(r.at).toLocaleString()}`, 'fx-text fx-text--sm fx-muted'),
        el('span', chip, {}, r.landing?.pr ? `${said} #${r.landing.pr}` : said))));
  }
  return el('div', 'fx-tabgroup__body', { 'data-axf-target': matrix.address, 'data-axf-matrix': w.app },
    el('div', 'fx-stack', {},
      el('h2', 'fx-heading fx-heading--3', {}, matrix.title),
      el('p', 'fx-text fx-text--sm fx-muted', { role: 'status' }, matrix.hint),
      toolbar,
      ...(matrix.rows.length ? [list] : [])));
}

/* ------------------------------------------------------------------ the skin preview: every element on one screen */

/** The preview's sample dialog while it is open over the page, as the last draw made it; null otherwise. */
let skinOverlay = null;
/** Back to desktop, drawn over the page (beside the windows) while the skin preview is open. */
let skinBack = null;

/** A card of the preview: a heading and what it holds. */
const sampleCard = (kind, label, ...body) => el('section', 'fx-card', { 'aria-label': label, 'data-axf-sample': kind },
  el('div', 'fx-card__head', {}, el('h3', 'fx-heading', {}, label)),
  el('div', 'fx-card__body fx-stack', {}, ...body));

/** A field of the preview, in the framework's field: its label, the control, then its hint or error. */
function sampleField(f) {
  const id = `amberx-sample-${f.id}`;
  const common = { id, 'data-axf-target': `${shown.skins.screen.address}/setting:sample-${f.id}`, 'aria-label': f.label };
  if (f.kind === 'check') {
    const box = el('input', 'fx-check', { ...common, type: 'checkbox' });
    box.checked = f.value === true;
    return el('label', 'fx-checkrow', {}, box, words(f.label));
  }
  if (f.kind === 'switch') {
    const input = el('input', 'fx-switch__input', { ...common, type: 'checkbox', role: 'switch' });
    input.checked = f.value === true;
    return el('label', 'fx-switchrow', {},
      el('span', 'fx-switchrow__text', {}, el('span', 'fx-switchrow__label', {}, f.label), el('span', 'fx-switchrow__hint', {}, f.hint)),
      el('span', 'fx-switch', {}, input, el('span', 'fx-switch__track', { 'aria-hidden': 'true' }, el('span', 'fx-switch__thumb', {}))));
  }
  if (f.kind === 'choice') {
    const seg = el('div', 'fx-seg', { role: 'radiogroup', 'aria-label': f.label, 'data-axf-target': common['data-axf-target'] });
    const opts = f.options.map((o) => el('button', `fx-seg__opt${o === f.value ? ' is-on' : ''}`, { type: 'button', role: 'radio', 'aria-checked': String(o === f.value) }, o));
    // a choice of one: the press moves the pick, here on the page only (a specimen keeps nothing)
    for (const b of opts) b.addEventListener('click', () => { for (const x of opts) { x.classList.toggle('is-on', x === b); x.setAttribute('aria-checked', String(x === b)); } });
    seg.append(...opts);
    return el('div', 'fx-field', {}, el('span', 'fx-field__label', {}, f.label), seg);
  }
  let control;
  if (f.kind === 'select') {
    control = el('select', 'fx-input fx-field__input', common, ...f.options.map((o) => { const opt = el('option', '', { value: o }, o); opt.selected = o === f.value; return opt; }));
  } else if (f.kind === 'area') {
    control = el('textarea', 'fx-input fx-field__input', { ...common, rows: '2' });
    control.value = f.value;
  } else {
    control = el('input', 'fx-input fx-field__input', { ...common, type: 'text', value: f.value, placeholder: f.placeholder });
    control.disabled = f.disabled === true;
  }
  return el('div', `fx-field${f.error ? ' is-error' : ''}`, {},
    el('label', 'fx-field__label', { for: id }, f.label), control,
    ...(f.error ? [el('p', 'fx-field__error', { role: 'alert' }, f.error)] : f.hint ? [el('p', 'fx-field__hint', {}, f.hint)] : []));
}

/**
 * The skin preview (amberx-skin-preview@1): the preset skins, the one tried on (the whole page wears it), its light
 * and dark side, and one specimen of every kind of element. Every press is one of the shell's commands; a specimen's
 * press says what was pressed and changes nothing.
 */
function drawSkins(screen, commands) {
  const s = screen.samples;
  const group = (label, ...nodes) => el('div', 'fx-toolbar__group', { role: 'group', 'aria-label': label }, ...nodes);
  const button = (a, className = 'fx-btn fx-btn--quiet', ...children) => actionButton(a, commands, className, {}, ...(children.length ? children : [words(a.label)]));
  /** A specimen that is pressed: it runs the preview's press command and shows what the shell said back. */
  const press = commands.get(screen.press.command);
  const specimen = (kind, id, what, className, attrs, ...children) => {
    const b = el('button', className, { type: 'button', 'data-axf-target': `${screen.address}/button:sample-${kind}-${id}`, 'data-axf-command': press?.id, ...attrs }, ...children);
    if (press) b.addEventListener('click', (e) => { e.stopPropagation(); void run(press.id, { what }, false, true); });
    return b;
  };

  // a link is an anchor: its press is the specimen's, and it goes nowhere
  const sampleLink = el('a', 'fx-link', { href: '#', role: 'button', 'data-axf-target': `${screen.address}/button:sample-text-link`, 'data-axf-command': press?.id }, s.text.link);
  sampleLink.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); if (press) void run(press.id, { what: 'the link' }, false, true); });

  // the bar: step through the skins, the side shown, pick the one tried on, leave
  const sides = el('div', 'fx-seg', { role: 'group', 'aria-label': 'Light or dark' });
  for (const m of screen.schemes) sides.append(actionButton(m, commands, `fx-seg__opt${m.on ? ' is-on' : ''}`, { pressed: m.on }, m.label));
  const bar = el('div', 'fx-toolbar', { role: 'toolbar', 'aria-label': 'Skin preview', 'data-axf-toolbar': 'skin-preview', 'data-axf-target': screen.bar.address },
    group('Skins', button(screen.bar.previous), el('span', 'fx-text fx-text--strong', {}, `${screen.skin.name} · ${screen.skin.n} of ${screen.skin.of}`), button(screen.bar.next)),
    group('Side', sides),
    group('Pick', ...(screen.bar.use ? [button(screen.bar.use, 'fx-btn fx-btn--primary')] : [el('span', 'fx-chip fx-chip--success', {}, 'In force')]), ...(screen.bar.reset ? [button(screen.bar.reset)] : []), button(screen.bar.close, 'fx-btn')));

  // every preset skin: a choice card each, the one tried on marked
  const cards = el('div', 'fx-choices', { role: 'radiogroup', 'aria-label': 'Preset skins' });
  for (const k of screen.skins) {
    const b = actionButton(k, commands, `fx-choice${k.on ? ' is-active' : ''}`, {},
      el('span', 'fx-choice__top', {}, el('span', 'fx-choice__title', {}, k.label), ...(k.on ? [el('span', 'fx-choice__tag', {}, 'Trying on')] : k.inForce ? [el('span', 'fx-choice__tag', {}, 'In force')] : [])),
      el('span', 'fx-choice__text', {}, k.caption));
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(k.on));
    cards.append(b);
  }

  const text = sampleCard('text', s.text.label,
    el('h2', 'fx-heading fx-heading--2', {}, s.text.heading),
    el('p', 'fx-text', {}, `${s.text.body} `, sampleLink, ' ', el('kbd', 'fx-kbd', {}, s.text.key)),
    el('p', 'fx-text fx-text--sm fx-muted', {}, s.text.muted),
    el('p', 'fx-text fx-text--mono', {}, s.text.mono),
    el('div', 'fx-row fx-row--wrap', {}, ...s.text.chips.map((c) => el('span', `fx-chip${c.tone ? ` fx-chip--${c.tone}` : ''}`, {}, c.label)), el('span', 'fx-badge', {}, '12')));

  const buttons = sampleCard('buttons', s.buttons.label, el('div', 'fx-row fx-row--wrap', {}, ...s.buttons.items.map((b) => {
    const node = specimen('button', b.id, b.label, `fx-btn fx-btn--${b.tone}${b.small ? ' fx-btn--sm' : ''}`, {}, ...parts(b.icon ? icon(b.icon) : null, words(b.label)));
    node.disabled = b.disabled === true;
    return node;
  })));

  const fields = sampleCard('fields', s.fields.label, el('div', 'fx-grid', {}, ...s.fields.items.map((f) => sampleField(f))));

  const table = el('table', 'fx-table', {}, el('thead', '', {}, el('tr', '', {}, ...s.tables.columns.map((c) => el('th', '', { scope: 'col' }, c)))));
  const body = el('tbody', '', {});
  for (const r of s.tables.rows) {
    body.append(el('tr', r.selected ? 'is-selected' : '', { 'data-axf-row': r.id, 'aria-selected': r.selected ? 'true' : undefined },
      ...r.cells.map((c, i) => el('td', '', {}, i === 2 ? el('span', `fx-chip${r.tone ? ` fx-chip--${r.tone}` : ''}`, {}, c) : c))));
  }
  table.append(body);
  const tables = sampleCard('tables', s.tables.label, el('div', 'fx-tablewrap', {}, table));

  // collapsible rows: the framework's collapsible card, folded and opened by the shell's command
  const rows = sampleCard('rows', s.rows.label, ...screen.rows.map((r) => {
    const item = s.rows.items.find((x) => x.id === r.id);
    return el('section', 'fx-card', { 'aria-label': r.label, 'data-fx-collapsible': r.on ? 'open' : 'closed', 'data-axf-sample-row': r.id },
      el('div', 'fx-card__head', {}, el('h3', 'fx-heading', {}, r.label),
        actionButton(r, commands, 'fx-btn fx-btn--ghost fx-card__toggle', {}, words(r.on ? 'Collapse' : 'Expand'))),
      ...(r.on ? [el('div', 'fx-card__body', {}, el('p', 'fx-text', {}, item.detail))] : []));
  }));
  for (const b of rows.querySelectorAll('.fx-card__toggle')) b.setAttribute('aria-expanded', String(b.closest('[data-fx-collapsible]').getAttribute('data-fx-collapsible') === 'open'));

  // menus: a menu bar, and the open menu's items under it
  const menubar = el('div', 'fx-menubar__menus', { role: 'menubar', 'aria-label': 'Sample menu' });
  for (const m of screen.menus) {
    const b = actionButton(m, commands, `fx-menubar__btn${m.on ? ' is-open' : ''}`, {}, m.label);
    b.setAttribute('role', 'menuitem');
    b.setAttribute('aria-haspopup', 'menu');
    b.setAttribute('aria-expanded', String(m.on));
    menubar.append(el('div', 'fx-menubar__item', {}, b));
  }
  const openMenuOf = s.menus.items.find((m) => screen.menus.some((x) => x.on && x.id === m.id));
  const menuNodes = [el('div', 'fx-menubar', {}, menubar)];
  if (openMenuOf) {
    const list = el('ul', 'fx-menu', { role: 'menu', 'aria-label': openMenuOf.label });
    for (const item of openMenuOf.items) {
      if (item.separator) { list.append(el('li', 'fx-menu__sep', { role: 'separator' })); continue; }
      const b = specimen('menu', `${openMenuOf.id}-${item.id}`, `${openMenuOf.label}, ${item.label}`, `fx-menu__item${item.checked ? ' is-checked' : ''}`, { role: item.checked === undefined ? 'menuitem' : 'menuitemcheckbox', 'aria-checked': item.checked === undefined ? undefined : String(item.checked) },
        ...parts(item.checked === undefined ? null : el('span', 'fx-menu__check', { 'aria-hidden': 'true' }, ...parts(item.checked ? icon('check') : null)),
          el('span', 'fx-menu__label', {}, item.label),
          item.key ? el('kbd', 'fx-kbd', {}, item.key) : null,
          item.submenu ? el('span', 'fx-menu__chevron', { 'aria-hidden': 'true' }, '›') : null));
      b.disabled = item.disabled === true;
      list.append(el('li', 'fx-menu__li', { role: 'none' }, b));
    }
    menuNodes.push(el('div', 'fx-popover', {}, list));
  }
  const menus = sampleCard('menus', s.menus.label, ...menuNodes);

  // tabs: a row of tabs and the body of the one picked
  const tabRow = el('div', 'fx-tabs', { role: 'tablist', 'aria-label': 'Sample tabs', 'data-axf-tab-group': 'skin-preview-sample', 'data-fx-ctx-target': 'tab-group' });
  for (const t of screen.tabs) {
    const item = s.tabs.items.find((x) => x.id === t.id);
    const b = actionButton(t, commands, `fx-tab${t.on ? ' is-active' : ''}`, {}, ...parts(el('span', 'fx-tab__text', {}, t.label), item.badge ? el('span', 'fx-tab__badge', {}, String(item.badge)) : null));
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(t.on));
    if (item.disabled) b.disabled = true;
    tabRow.append(b);
  }
  const tabs = sampleCard('tabs', s.tabs.label, tabRow, el('p', 'fx-text', { role: 'tabpanel' }, s.tabs.items.find((x) => x.id === screen.tab)?.body ?? ''));

  // a dialog, as it looks; the button opens it over the screen the way a real one does
  const dialogBox = (address) => el('div', 'fx-dialog', { role: 'dialog', 'aria-label': s.dialogs.title, 'data-axf-target': address },
    el('div', 'fx-dialog__head', {}, el('h2', 'fx-heading', {}, s.dialogs.title)),
    el('div', 'fx-dialog__body fx-stack', {}, el('p', 'fx-text', {}, s.dialogs.body),
      el('div', 'fx-row fx-row--end', {},
        specimen('dialog', 'cancel', s.dialogs.cancel, 'fx-btn fx-btn--neutral', {}, words(s.dialogs.cancel)),
        specimen('dialog', 'confirm', s.dialogs.confirm, 'fx-btn fx-btn--danger', {}, words(s.dialogs.confirm)))));
  const dialogs = sampleCard('dialogs', s.dialogs.label, dialogBox(`${screen.address}/dialog:sample`), el('div', 'fx-row', {}, button(screen.dialog, 'fx-btn')));

  // a toolbar: a group of buttons and a choice of one
  const toolbar = el('div', 'fx-toolbar', { role: 'toolbar', 'aria-label': 'Sample toolbar', 'data-axf-toolbar': 'skin-preview-sample', 'data-axf-target': `${screen.address}/toolbar:sample` });
  for (const g of s.toolbars.groups) {
    if (g.items) toolbar.append(group(g.label, ...g.items.map((i) => specimen('toolbar', i.id, i.label, 'fx-btn fx-btn--quiet', { title: i.label }, ...parts(icon(i.icon), words(i.label))))));
    if (g.choices) {
      const seg = el('div', 'fx-seg', { role: 'group', 'aria-label': g.label });
      seg.append(...g.choices.map((c) => specimen('toolbar', c.id, c.label, `fx-seg__opt${c.on ? ' is-on' : ''}`, { 'aria-pressed': String(c.on) }, c.label)));
      toolbar.append(group(g.label, seg));
    }
  }
  const toolbars = sampleCard('toolbars', s.toolbars.label, toolbar);

  const cardsOf = sampleCard('cards', s.cards.label, el('div', 'fx-grid', {}, ...s.cards.items.map((c) => {
    if (c.kind === 'note') return el('div', `fx-note${c.tone ? ` is-${c.tone}` : ''}`, { role: 'note' }, el('div', 'fx-note__body', {}, el('p', 'fx-text fx-text--strong', {}, c.title), el('p', 'fx-text', {}, c.body)));
    if (c.kind === 'empty') return el('div', 'fx-card', {}, el('div', 'fx-card__body', {}, el('p', 'fx-empty', {}, c.body)));
    if (c.kind === 'toast') return el('div', 'fx-toast fx-toast--success', { role: 'status' }, el('div', 'fx-toast__text', {}, el('span', 'fx-text fx-text--strong', {}, c.title), el('span', 'fx-text', {}, c.body)));
    return el('section', 'fx-card', { 'aria-label': c.title },
      el('div', 'fx-card__head', {}, el('h3', 'fx-heading', {}, c.title), el('div', 'fx-card__actions', {}, specimen('card', c.id, c.action, 'fx-btn fx-btn--sm fx-btn--neutral', {}, words(c.action)))),
      el('div', 'fx-card__body', {}, el('p', 'fx-text', {}, c.body)));
  })));

  const nodes = [
    el('div', 'fx-stack fx-stack--sm', {},
      el('h2', 'fx-heading fx-heading--3', {}, `${screen.title}: ${screen.skin.name}`),
      el('p', 'fx-text', {}, screen.skin.description),
      el('p', 'fx-text fx-text--sm fx-muted', { role: 'status' }, `${screen.hint} Light: ${screen.skin.themes.light}. Dark: ${screen.skin.themes.dark}. Style: ${screen.skin.styleTheme}.`)),
    bar, cards, text, buttons, fields, tables, rows, menus, tabs, dialogs, toolbars, cardsOf,
  ];
  // the sample dialog over the screen: the framework's backdrop and dialog, closed by its own button
  // (drawn over the whole page, beside the windows, so nothing the preview sits in can clip or misplace it)
  // Back to desktop: over the page in a corner, so it stays on screen however far the preview is scrolled. Use sits
  // beside it while the skin shown is not the one in force: on a phone the bar above is wider than the screen, and
  // a skin left without Use is not kept
  skinBack = screen.back
    ? el('div', 'fx-corner fx-corner--top-right', { role: 'toolbar', 'aria-label': 'Keep or leave the skin preview', 'data-axf-toolbar': 'skin-preview-back' },
      ...(screen.pick ? [button(screen.pick, 'fx-btn fx-btn--primary', ...parts(icon('check'), words(screen.pick.label)))] : []),
      button(screen.back, screen.pick ? 'fx-btn' : 'fx-btn fx-btn--primary', ...parts(icon('home'), words(screen.back.label))))
    : null;
  skinOverlay = null;
  if (screen.dialog.on) {
    const box = dialogBox(`${screen.address}/dialog:sample-open`);
    box.querySelector('.fx-dialog__head').append(button(screen.dialog, 'fx-btn fx-btn--ghost', ...parts(icon('x'), words('Close'))));
    skinOverlay = el('div', 'fx-backdrop', { 'data-axf-sample-dialog': 'open' }, box);
  }
  return [el('div', 'fx-stack fx-stack--lg', { 'data-axf-target': screen.address, 'data-axf-skin-preview': screen.skin.id }, ...nodes)];
}

/* ------------------------------------------------------------------ the Settings place: every app and plugin, with the way to its page */

function drawPlace(screen, commands) {
  const rows = screen.rows.map((r) => el('div', 'fx-row fx-row--between', { role: 'listitem', 'data-axf-row': r.id },
    el('span', 'fx-row', {}, art(r.icon ?? DEFAULT_ICON, r.kind === 'Desktop' ? 'system' : toneOf(r.id)),
      el('span', 'fx-switchrow__text', {}, el('span', 'fx-switchrow__label', {}, r.label), el('span', 'fx-switchrow__hint', {}, `${r.where}. ${r.words}${/[.!?]$/.test(r.words) ? '' : '.'}`))),
    settingsAction(r.open, commands, 'fx-btn')));
  // Appearance first, by itself in a box with a divider under it: the desktop's skin and side, nothing of any app
  const look = screen.appearance;
  // axf-asset: settings-page:amberx.app-settings
  const appearance = look ? [el('section', 'fx-card', { 'aria-label': look.label, 'data-axf-target': look.address, 'data-axf-settings-section': 'appearance', 'data-axf-place-appearance': '' },
    el('div', 'fx-card__head', {}, el('h3', 'fx-heading', {}, look.label)),
    el('div', 'fx-card__body fx-stack', {},
      el('p', 'fx-text fx-text--sm fx-muted', {}, look.locked ?? look.hint),
      drawSelect(look.skin, commands),
      drawSegmented(look.side, commands))),
  el('hr', 'fx-divider', { 'aria-hidden': 'true' })] : [];
  return [el('div', 'fx-stack fx-stack--lg', { 'data-axf-target': screen.address, 'data-axf-settings-place': '' },
    el('div', 'fx-row fx-row--between', {},
      el('h2', 'fx-heading fx-heading--3', {}, screen.label),
      actionButton(screen.close, commands, 'fx-btn fx-btn--primary', {}, ...parts(icon('home'), words(screen.close.label)))),
    el('p', 'fx-text fx-muted', {}, screen.hint),
    ...(screen.search ? [drawPlaceSearch(screen, commands)] : []),
    ...appearance,
    ...(screen.search?.none ? [stateBlock('empty', 'Nothing found', screen.search.none, [settingsAction(screen.search.clear, commands, 'fx-btn fx-btn--primary')], { address: `${screen.address}/part:nothing-found` })] : []),
    ...(rows.length || screen.empty ? [el('section', 'fx-card', { 'aria-label': 'Every settings page' },
      el('div', 'fx-card__body fx-stack', { role: 'list', 'aria-label': 'Desktop, apps and plugins' }, ...rows, ...(screen.empty ? [el('p', 'fx-empty', {}, screen.empty)] : [])))] : []))];
}

/** The search of the Settings place: what is typed hides every row, and Appearance, that does not have it, a moment after the last key. */
let placeSearchTimer = 0;
function drawPlaceSearch(screen, commands) {
  const s = screen.search;
  const command = commands.get(s.find.command);
  const input = el('input', 'fx-input', { type: 'search', placeholder: s.placeholder, 'aria-label': `${s.placeholder}: every settings page`, 'data-axf-target': s.address, 'data-axf-command': command?.id, autocomplete: 'off', enterkeyhint: 'search' });
  input.value = typedSettings.get(s.address) ?? s.text;
  input.disabled = !command;
  const send = () => {
    clearTimeout(placeSearchTimer);
    const text = input.value;
    whenFree(() => { void run(s.find.command, { ...s.find.args, text }, true).finally(() => { if (typedSettings.get(s.address) === text) typedSettings.delete(s.address); }); });
  };
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('input', (e) => { e.stopPropagation(); typedSettings.set(s.address, input.value); clearTimeout(placeSearchTimer); placeSearchTimer = setTimeout(send, 200); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
  return el('div', 'fx-toolbar', { role: 'toolbar', 'aria-label': 'Search every settings page', 'data-axf-toolbar': 'settings-place-search', 'data-axf-target': `${screen.address}/toolbar:search` }, el('div', 'fx-grow', {}, input));
}

/* ------------------------------------------------------------------ a settings page in a dialog over what is open */

/**
 * Every settings page on the desktop (an app's, a plugin's, the desktop's own) opens in a dialog over whatever is
 * open, never in the main area of a window; on a phone it fills the screen. Closing it with something typed and not
 * saved asks first: the first press says so and arms, the second drops it and closes.
 */
let settingsDialogShown = '';
function settingsDialog(screen, commands, body) {
  const close = screen.close;
  const closeAt = close.address;
  const pending = () => [...typedSettings.keys()].filter((k) => k.startsWith(`${screen.address}/`) && !k.endsWith('/setting:search'));
  const shut = () => {
    const left = pending();
    if (left.length && armed !== closeAt) {
      armed = closeAt;
      clearTimeout(disarm);
      disarm = setTimeout(() => { if (armed === closeAt) { armed = ''; paint(); } }, 4000);
      paint();
      return;
    }
    for (const k of left) typedSettings.delete(k);
    armed = '';
    if (commands.get(close.command)) void run(close.command, close.args ?? {});
  };
  const waiting = armed === closeAt;
  const x = el('button', `fx-btn fx-btn--ghost${waiting ? ' is-active' : ''}`, { type: 'button', 'data-axf-target': closeAt, 'data-axf-command': close.command, 'aria-pressed': String(waiting), title: waiting ? 'Close again to drop what is not saved' : close.hint ?? close.label }, words(waiting ? 'Close anyway?' : close.label));
  // a press on Back (or beside the dialog) does not take the keyboard from a field with something typed in it: leaving
  // the field would save it, and closing is what is asked about first
  const keepTyping = (e) => { if (pending().length) e.preventDefault(); };
  x.addEventListener('pointerdown', keepTyping);
  x.addEventListener('mousedown', keepTyping);
  x.addEventListener('click', (e) => { e.stopPropagation(); shut(); });
  // axf-asset: dialog:amberx.settings-dialog
  const box = el('div', 'fx-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': screen.label, 'data-axf-settings-dialog': screen.app, 'data-fx-dialog-size': 'wide', 'data-axf-asset': 'dialog:amberx.settings-dialog' },
    el('div', 'fx-dialog__head', {}, el('h2', 'fx-heading', {}, screen.label), x),
    // asked in the dialog itself, under its head, where nothing covers the Back it is about
    ...(waiting ? [el('div', 'fx-note is-warning', { role: 'alert', 'data-axf-target': `${screen.address}/part:unsaved` }, el('div', 'fx-note__body', {}, el('p', 'fx-text', {}, 'A change is typed and not saved yet. Press Enter in its field to save it, or press Close anyway to drop it.')))] : []),
    el('div', 'fx-dialog__body', {}, body));
  const back = el('div', 'fx-backdrop', { 'data-axf-settings-dialog-of': screen.app });
  back.append(box);
  back.addEventListener('pointerdown', (e) => { if (e.target === back) keepTyping(e); });
  back.addEventListener('mousedown', (e) => { if (e.target === back) keepTyping(e); });
  back.addEventListener('click', (e) => { if (e.target === back) { e.stopPropagation(); shut(); } });
  box.addEventListener('click', (e) => e.stopPropagation());
  box.addEventListener('contextmenu', (e) => e.stopPropagation());
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !ctxMenu && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); shut(); return; }
    if (e.key !== 'Tab') return;
    // the keyboard stays inside the dialog while it is open
    const all = [...box.querySelectorAll('button, input, select, textarea, a[href]')].filter((n) => !n.disabled && !n.hidden);
    if (!all.length) return;
    const first = all[0]; const last = all[all.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  // a dialog that just opened takes the keyboard, once: its search, else its close
  if (settingsDialogShown !== screen.address) {
    settingsDialogShown = screen.address;
    if (!focusNext) focusNext = screen.search?.address ?? closeAt;
  }
  return back;
}

/* ------------------------------------------------------------------ a right-click menu: only what works on what was clicked */

/** A right-click menu opens where the press was: the one place the page sets besides a window's and a pane's. */
function placeMenu(node, x, y) {
  for (const [side, value] of [['left', x], ['top', y]]) node.style.setProperty(side, `${Math.max(0, Math.round(Number(value) || 0))}px`);
}

/**
 * What the desktop says of each installed app and plugin, as of the last draw: whether it is a plugin with a screen of
 * its own (it may have an icon) and whether its icon is on. The right-click menus of a nav entry and of an icon read it.
 */
let onDesktop = { apps: new Map(), tiles: new Set() };
/** Show on desktop for a plugin of an app that has a screen of its own: the item a right-click menu offers (none for one with no screen). */
function desktopItem(plugin, label) {
  const a = onDesktop.apps.get(plugin);
  if (!a || a.kind !== 'plugin' || !a.screen) return [];
  const on = onDesktop.tiles.has(plugin);
  return [{ id: 'desktop', label: on ? `Take ${label} off the desktop` : `Show ${label} on the desktop`, command: 'amberx.settings.icon', args: { owner: plugin, on: !on } }];
}

/** The menu that is open: where, what it is about, and its items (`{ id, label, command, args }`, or `{ id, label, items }` for a submenu). Gone at the next command. */
let ctxMenu = null;
function openCtx(e, label, base, items, commands, at = null) {
  // only what the shell can do here is offered; a submenu with nothing left is left out, and so is a line with nothing on one side of it
  const able = (list) => list.map((it) => (it.items ? { ...it, items: able(it.items) } : it)).filter((it) => (it.separator ? true : it.items ? it.items.length : commands.get(it.command)))
    .filter((it, i, all) => !it.separator || (i > 0 && i < all.length - 1 && !all[i - 1].separator));
  const offered = able(items);
  if (!offered.some((it) => !it.separator)) return;
  e.preventDefault();
  e.stopPropagation();
  // `at`: it hangs from a button (a drop-down of a page's navigation, a row's More) instead of where the press was;
  // `back` is where the keyboard goes when it closes
  // `above`: it opens upward from where it was asked (the dock, at the bottom of the screen)
  ctxMenu = { x: at ? at.x : e.clientX, y: at ? at.y : e.clientY, label, base, items: offered, sub: '', back: at?.back ?? base, owner: at?.owner ?? '', above: Boolean(at?.above) };
  focusNext = `${base}/menu:${offered.find((it) => !it.separator && !it.disabled)?.id ?? offered[0].id}`;
  paint();
}
function drawCtx() {
  const m = ctxMenu;
  const ticks = m.items.some((it) => it.on !== undefined);
  const item = (it, inSub) => {
    if (it.separator) return el('li', 'fx-menu__sep', { role: 'separator' });
    const address = `${m.base}/menu:${it.id}`;
    const li = el('li', 'fx-menu__li', { role: 'none' });
    if (it.items) {
      const isOpen = m.sub === it.id;
      const b = el('button', `fx-menu__item${isOpen ? ' is-active' : ''}`, { type: 'button', role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': String(isOpen), 'data-axf-target': address },
        // (in a menu where anything can be ticked, a submenu keeps the tick's column too, so the names line up)
        ...(ticks ? [el('span', 'fx-menu__check', { 'aria-hidden': 'true' }, '')] : []),
        el('span', 'fx-menu__label', {}, it.label), el('span', 'fx-menu__chevron', { 'aria-hidden': 'true' }, '›'));
      const toggle = () => { ctxMenu = { ...m, sub: isOpen ? '' : it.id }; focusNext = isOpen ? address : `${m.base}/menu:${it.items.find((x) => !x.separator)?.id}`; paint(); };
      b.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
      b.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight' && !isOpen) { e.preventDefault(); e.stopPropagation(); toggle(); } });
      li.append(b);
      // axf-asset: popup:amberx.context-menu
      if (isOpen) li.append(el('div', 'fx-popover fx-menu__sub', {}, el('ul', 'fx-menu', { role: 'menu', 'aria-label': it.label }, ...it.items.map((x) => item(x, it.id)))));
      return li;
    }
    // one that is on (where the person is, a filter in force) is marked with a tick, never a colour alone; one that
    // destroys asks first: the first press says what it does and arms it, the second sends it
    const waiting = Boolean(it.confirm) && armed === address;
    const b = el('button', `fx-menu__item${it.on ? ' is-checked' : ''}`, { type: 'button', role: it.on === undefined ? 'menuitem' : it.toggle ? 'menuitemcheckbox' : 'menuitemradio', 'aria-checked': it.on === undefined ? undefined : String(Boolean(it.on)), 'data-axf-target': address, 'data-axf-command': it.command, title: it.disabled || it.hint || undefined, 'aria-pressed': it.confirm ? String(waiting) : undefined },
      // (a menu where anything can be ticked keeps the tick's column on every item, so the names line up)
      ...(it.on === undefined && !ticks ? [] : [el('span', 'fx-menu__check', { 'aria-hidden': 'true' }, it.on ? '✓' : '')]),
      el('span', 'fx-menu__label', {}, waiting ? `${it.label}: press again` : it.label),
      // axf-asset: badge:amberx.page-count
      ...(it.badge ? [el('span', 'fx-badge', { 'data-axf-count': '' }, String(it.badge))] : []));
    b.disabled = Boolean(it.disabled);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (it.confirm) { const keep = ctxMenu; pressItem({ ...it, address, args: it.args ?? {} }); if (armed === address) { ctxMenu = keep; paint(); } else ctxMenu = null; return; }
      ctxMenu = null; void run(it.command, it.args ?? {}, false, Boolean(it.say));
    });
    if (inSub) b.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); ctxMenu = { ...m, sub: '' }; focusNext = `${m.base}/menu:${inSub}`; paint(); } });
    li.append(b);
    return li;
  };
  // axf-asset: popup:amberx.context-menu
  const menu = el('div', 'fx-popover fx-ctx', { 'data-axf-ctxmenu': '', 'data-axf-target': `${m.base}/menu`, ...(m.flip ? { 'data-amberx-flip': '' } : {}) }, el('ul', 'fx-menu', { role: 'menu', 'aria-label': m.label }, ...m.items.map((it) => item(it, ''))));
  // where the press was, pulled back inside the screen once its size is known
  placeMenu(menu, m.x, m.y);
  // (one that opens upward is not shown where the press was first: it would jump once it knows its height)
  if (m.above && !m.placed) menu.setAttribute('data-amberx-placing', '');
  // (the place it was pulled back to is kept, so a submenu opening draws it again there, not where the press was)
  requestAnimationFrame(() => {
    // (sizes as laid out: the menu pops in with a short scale, and a scaled size would leave it a little outside)
    const W = document.documentElement.clientWidth || window.innerWidth;
    const H = document.documentElement.clientHeight || window.innerHeight;
    const x = Math.max(0, Math.min(m.x, W - menu.offsetWidth));
    // (one that opens upward does so once: where it was pulled to is kept, so a submenu opening does not lift it again)
    let y = Math.max(0, Math.min(m.above && !m.placed ? m.y - menu.offsetHeight : m.y, H - menu.offsetHeight));
    // an open submenu stays inside the screen too: it opens on the left when the right has no room, and lifts the menu
    const sub = menu.querySelector('.fx-menu__sub');
    if (sub && getComputedStyle(sub).position === 'absolute') {
      const r = menu.getBoundingClientRect();
      const s = sub.getBoundingClientRect();
      const scale = r.width && menu.offsetWidth ? r.width / menu.offsetWidth : 1;
      const right = x + (s.right - r.left) / scale;
      const bottom = y + (s.bottom - r.top) / scale;
      if (right > W && x - sub.offsetWidth >= 0) { menu.setAttribute('data-amberx-flip', ''); if (ctxMenu === m) m.flip = true; }
      if (bottom > H) y = Math.max(0, y - (bottom - H));
    }
    placeMenu(menu, x, y);
    menu.removeAttribute('data-amberx-placing');
    if (ctxMenu === m) { m.x = x; m.y = y; m.placed = true; }
  });
  menu.addEventListener('click', (e) => e.stopPropagation());
  menu.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });
  menu.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault(); e.stopPropagation();
    // (every item that can be pressed: a plain one, and one that is ticked or not)
    const all = [...menu.querySelectorAll('[role^="menuitem"]:not(:disabled)')];
    const at = all.indexOf(document.activeElement);
    all[(at + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
  });
  return menu;
}

/* ------------------------------------------------------------------ the desktop: an icon per app */

function drawIcons(view, commands) {
  const open = commands.get('amberx.open');
  const { tiles, hidden } = view.desktop;
  // an app the host ships that is not installed: one press (or "install <name>") puts it on the desktop
  const install = commands.get('amberx.app.install');
  const offers = view.available ?? [];
  if (!tiles.length && !offers.length) {
    // a user's own desktop (amberx-users@1) says what is theirs and where apps come from, in the host's words
    const said = hidden.length ? 'Every app is hidden from the desktop.' : view.desk?.empty || 'No apps are installed yet. Apps and plugins show up here when they plug into the shell.';
    return [el('div', 'amberx-empty', {}, el('div', 'fx-card', {}, el('div', 'fx-card__body', {}, el('p', 'fx-empty', { role: 'status', 'data-axf-target': 'view:amberx-desktop/part:empty' }, said))))];
  }
  // one even grid: the installed apps, then the ones on offer (each list lays its tiles straight into the grid)
  const apps = el('div', 'amberx-icons__list', { role: 'list', 'aria-label': 'Apps' });
  for (const t of tiles) {
    const tile = rowButton(open, { app: t.id }, 'amberx-tile', { address: t.address, title: `Open ${t.label}`, label: t.label }, art(t.icon, toneOf(t.id)), words(t.label, 'amberx-tile__label'));
    // right-click (or hold down): open it, its settings page, every settings page; a plugin's icon can come off
    const plugin = onDesktop.apps.get(t.id)?.kind === 'plugin';
    tile.addEventListener('contextmenu', (e) => openCtx(e, t.label, t.address, [
      { id: 'open', label: `Open ${t.label}`, command: 'amberx.open', args: { app: t.id } },
      plugin
        ? { id: 'settings', label: `${t.label} settings`, command: 'amberx.settings.show', args: { owner: t.id } }
        : { id: 'settings', label: `${t.label} settings`, command: 'amberx.settings.open', args: { app: t.id } },
      { id: 'all-settings', label: 'All settings', command: 'amberx.settings.all', args: {} },
      ...(plugin ? [{ separator: true }, ...desktopItem(t.id, t.label)] : []),
    ], commands));
    apps.append(el('div', 'amberx-icons__cell', { role: 'listitem' }, tile));
  }
  const offered = el('div', 'amberx-icons__list', { role: 'list', 'aria-label': 'Apps to install' });
  for (const a of offers) {
    offered.append(el('div', 'amberx-icons__cell', { role: 'listitem' },
      rowButton(install, { app: a.id }, 'amberx-tile is-offer', { address: a.address, title: a.description ?? `Install ${a.name}`, label: `Install ${a.name}` }, art('plus', 'offer'), words(a.name, 'amberx-tile__label'))));
  }
  // how big the icons are and whether their names show (desktop-look@1): desktop.css sizes the grid from these
  const looks = view.deskLook?.prefs;
  return [el('div', 'amberx-icons', { 'data-amberx-icons': looks?.icons ?? 'medium', 'data-amberx-names': looks?.names === false ? 'off' : 'on' }, ...(tiles.length ? [apps] : []), ...(offers.length ? [offered] : []))];
}

/* ------------------------------------------------------------------ the wallpaper (desktop-look@1) */

/** The wallpapers as the shell last said them, so a switch of the device to dark shows the dark one with no new draw. */
let walls = null;
/**
 * Stamp one wallpaper on an element: what kind it is and which of the look's colours, as data attributes desktop.css
 * paints from the look's tokens; a picture is an image behind the rest, from its link on axHub.
 */
function stampWall(node, wall) {
  const w = wall ?? { kind: 'look' };
  node.setAttribute('data-amberx-wall', w.kind === 'picture' && !w.url ? 'look' : w.kind);
  for (const k of ['color', 'gradient', 'fit', 'dim']) {
    if (w[k] && w.kind !== 'look') node.setAttribute(`data-amberx-wall-${k}`, String(w[k])); else node.removeAttribute(`data-amberx-wall-${k}`);
  }
  // a picture is an image of its own behind everything (the stylesheet fits it); its link changes only when it runs out
  let pic = [...node.children].find((c) => c.classList.contains('amberx-wallpic')) ?? null;
  if (w.kind === 'picture' && w.url) {
    if (!pic) { pic = el('img', 'amberx-wallpic', { alt: '', 'aria-hidden': 'true', decoding: 'async', draggable: 'false' }); node.prepend(pic); }
    if (pic.getAttribute('src') !== w.url) pic.setAttribute('src', w.url);
  } else pic?.remove();
}
/** The side the desktop wears now: light or dark (the look's pick, else the device). */
const sideNow = () => (root.getAttribute('data-fx-scheme') === 'dark' ? 'dark' : 'light');
function applyWall() {
  const desk = $('root');
  if (desk) stampWall(desk, walls?.[sideNow()] ?? null);
}
dark.addEventListener('change', applyWall);

/** The wallpaper's preview in Desktop settings: the side worn now, with a sample icon on it, as the desktop will show it. */
function drawWallPreview(item) {
  const side = sideNow();
  const box = el('div', 'amberx-wallpreview', { role: 'img', 'aria-label': `The wallpaper for ${side}, with an icon on it`, 'data-axf-target': item.address },
    el('span', 'amberx-tile', { 'data-fx-row': '', 'aria-hidden': 'true' }, art('grid', 'info'), words('An app', 'amberx-tile__label')));
  stampWall(box, walls?.[side] ?? null);
  return el('div', 'fx-field', {},
    el('span', 'fx-field__label', {}, `${item.label}: ${side === 'dark' ? 'dark' : 'light'}, as it shows now`),
    box,
    el('p', 'fx-field__hint', {}, item.hint));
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
/** The list row whose menu is open (its ⋯ button, a right-click or a hold-down): `{ app, id, up, sub }` (`up`: no room for it below its row, so it opens upward). Gone at the next command. */
let rowMenu = null;
/** A row under the finger: the page is not drawn again until it is let go (a draw would pull the row away mid-drag). */
let dragging = false;
let paintLater = false;
/** The control that gets the keyboard after the next draw (a menu just opened, or closed back onto its button). */
let focusNext = '';
let focusWant = '';
let focusSince = 0;
const FOCUS_KEEP_MS = 1500;
/** The question last put on a screen (`<app>/<kind>/<ids>`): a new one takes the keyboard once, not on every draw. */
let askedFor = '';
/** A hold-down just opened a row menu: the tap the finger lifts into is not a press. */
let swallowUntil = 0;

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
  rowMenu = null;
  // `item.say`: what the shell said back is shown too (a move, a copy: the list alone does not say it)
  void run(item.command, item.confirm ? { ...item.args, confirm: true } : item.args, false, Boolean(item.say), item.after ?? null);
}

/**
 * Edit this (amberx-edit@1): the item a hold or a right-click on a piece of an app's screen offers, when that piece can
 * be edited. One press turns edit mode on with the piece picked, so the edit bar shows what can be changed on it.
 */
function editThis(app, piece, what) {
  if (!piece) return [];
  return [{ id: 'edit-this', label: 'Edit this', hint: `Edit mode, with ${what} picked: move it, rename it, hide it`, command: 'amberx.edit.this', args: { app, piece } }];
}

/** The app menu of the app in this window: a button per submenu, and the open submenu's items under the bar. A hold or right-click on either offers Edit this. */
function drawAppMenu(w, menu, commands, editing, edited = null) {
  const bar = el('div', 'fx-menubar__menus', { role: 'menubar', 'aria-label': `${w.label} menu`, 'data-axf-app-menu': menu.id });
  let open = null;
  // editing: the menu that is picked, or holds the item picked, is the one open, so its items can be tapped
  const pickedMenu = editing?.picked?.match(/^menu(?:-item)?:([^/]+)/)?.[1];
  for (const sub of menu.menus) {
    const key = `${w.app}/${sub.id}`;
    const isOpen = editing ? pickedMenu === sub.id : openMenu === key;
    const address = `${w.address}/button:menu-${sub.id}`;
    const b = el('button', `fx-menubar__btn${isOpen ? ' is-open' : ''}`, { type: 'button', role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': String(isOpen), 'data-axf-target': address }, sub.label);
    if (editing) asPiece(b, editing, editing.menuPieces[address], commands);
    else {
      b.addEventListener('click', (e) => { e.stopPropagation(); openMenu = isOpen ? '' : key; paint(); });
      const piece = edited?.menuPieces?.[address];
      if (piece) b.addEventListener('contextmenu', (e) => openCtx(e, `${sub.label} menu`, address, editThis(w.app, piece, `the ${sub.label} menu`), commands));
    }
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
      if (editing) asPiece(b, editing, editing.menuPieces[item.address], commands);
      else {
        b.addEventListener('click', (e) => { e.stopPropagation(); pressItem(item); });
        // a hold or right-click: the item itself (one that asks first is pressed from the menu as usual), then Edit this
        const piece = edited?.menuPieces?.[item.address];
        if (piece) b.addEventListener('contextmenu', (e) => openCtx(e, item.label, item.address, [
          ...(item.confirm ? [] : [{ id: 'run', label: item.label, command: item.command, args: item.args ?? {} }, { id: 'sep-edit', separator: true }]),
          ...editThis(w.app, piece, `"${item.label}"`),
        ], commands));
      }
      list.append(el('li', 'fx-menu__li', { role: 'none' }, b));
    }
    // anchored right under the bar, outside its scrolling row, so the row never clips it
    nodes.push(el('div', 'fx-menubar__item', {}, el('div', 'fx-popover fx-dropdown', {}, list)));
  }
  return nodes;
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

/* ------------------------------------------------------------------ an app's settings screen */

/** What is unfolded: an app's "More settings" container, a section made to collapse. Gone when the page is loaded again. */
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

let fieldIds = 0;

/* ---- files (amberx-files@1): an upload goes up in pieces and carries on after a lost connection ---- */

/** The upload going on: its name and how far it is, shown where the button is. One at a time. */
let uploading = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Send a picked file: the shell's command starts it (the record, the room check, an access for the pieces), the
 * pieces go to the host's `/api/files/<access>`, and the shell's command finishes it. A piece that does not arrive
 * is not sent blind again: the shell is asked how much it has, and the upload carries on from there.
 */
async function uploadFile(action, file) {
  if (uploading) { toast('One upload at a time: wait for the one going on.', 'warning'); return; }
  const begun = await ask('api/shell/run', { command: action.command, args: { ...action.args, name: file.name, size: file.size, type: file.type || undefined } });
  if (!begun.ok) { toast(begun.away ? 'The shell did not answer, so nothing was uploaded. Try it again in a moment.' : begun.message || 'That file was not taken.'); return; }
  let up = begun.upload;
  uploading = { name: file.name, sent: up.received, size: file.size };
  paint();
  let misses = 0;
  try {
    while (up.received < file.size) {
      let got = null;
      try {
        const res = await fetch(`${up.url.replace(/^\//, '')}?offset=${up.received}`, { method: 'PUT', body: file.slice(up.received, up.received + up.chunk), credentials: 'same-origin', cache: 'no-store' });
        got = await res.json();
      } catch { got = null; }
      if (got && got.ok) { up = { ...up, received: got.received }; misses = 0; }
      else {
        // refused for a reason that waiting does not change (no room, not this file's access)
        if (got && got.code && got.code !== 'failed' && got.code !== 'invalid' && got.code !== 'refused') throw new Error(got.message);
        if (++misses > 8) throw new Error(got?.message || 'The connection keeps dropping. What arrived is kept for a day: pick the file again to carry on later.');
        uploading.waiting = true; paint();
        await sleep(Math.min(30000, 1000 * 2 ** misses));
        const again = await ask('api/shell/run', { command: 'amberx.files.upload.resume', args: { owner: up.owner, id: up.id } });
        if (again.ok) up = again.upload;
        uploading.waiting = false;
      }
      uploading.sent = up.received; paint();
    }
    const done = await ask('api/shell/run', { command: 'amberx.files.upload.finish', args: { owner: up.owner, id: up.id } });
    if (!done.ok) throw new Error(done.message || 'The upload could not be finished.');
    toast(done.said || `"${file.name}" is uploaded.`, 'success');
  } catch (e) { toast(e.message || 'The upload did not work.'); } finally { uploading = null; await draw(); }
}

/** A button of a settings row. One that removes something is pressed twice; one that takes a file opens the picker first. */
function settingsAction(a, commands, className = 'fx-btn fx-btn--ghost') {
  const command = commands.get(a.command);
  const waiting = Boolean(a.confirm) && armed === a.address;
  const b = el('button', `${className}${waiting ? ' is-active' : ''}`, { type: 'button', 'data-axf-target': a.address, 'data-axf-command': command?.id, title: a.hint ?? a.label, 'aria-pressed': a.confirm ? String(waiting) : undefined }, words(waiting ? `${a.label}?` : a.label));
  if (!command) { b.disabled = true; return b; }
  if (a.file) {
    const input = el('input', '', { type: 'file', 'aria-label': a.label, tabindex: '-1', hidden: '' });
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('change', (e) => { e.stopPropagation(); const f = input.files?.[0]; input.value = ''; if (f) void uploadFile(a, f); });
    b.addEventListener('click', (e) => { e.stopPropagation(); input.click(); });
    b.disabled = Boolean(uploading);
    return el('span', 'fx-row', {}, b, input);
  }
  b.addEventListener('click', (e) => { e.stopPropagation(); pressItem(a); });
  return b;
}

/** Rows of words, each with its buttons (the biggest files, the trash). */
function drawList(item, commands) {
  return el('div', 'fx-field', { 'data-axf-target': item.address },
    el('div', 'fx-row fx-row--between', {},
      el('span', 'fx-switchrow__text', {}, el('span', 'fx-label', {}, item.label), el('span', 'fx-switchrow__hint', {}, item.hint)),
      el('span', 'fx-row', {}, ...(item.actions ?? []).map((a) => settingsAction(a, commands)))),
    ...(item.rows ?? []).map((r) => el('div', 'fx-row fx-row--between', { 'data-axf-row': r.id },
      el('span', 'fx-switchrow__text', {}, el('span', 'fx-text fx-text--truncate', {}, r.label), el('span', 'fx-switchrow__hint', {}, r.text)),
      el('span', 'fx-row', {}, ...r.actions.map((a) => settingsAction(a, commands))))));
}


/**
 * A select: the framework's select field, one compact dropdown of the setting's options. Picking one runs that
 * option's command at once. One that is locked is greyed out under a note saying why.
 */
function drawSelect(item, commands) {
  const id = `axf-setting-${++fieldIds}`;
  const picked = (item.options ?? []).find((o) => o.on);
  const select = el('select', 'fx-input fx-field__input', { id, 'data-axf-target': item.address, 'data-axf-command': picked?.command, 'aria-describedby': `${id}-hint` });
  for (const opt of item.options ?? []) {
    const node = el('option', '', { value: opt.id, 'data-axf-target': opt.address, title: opt.hint }, opt.label);
    node.selected = opt.on;
    select.append(node);
  }
  select.disabled = Boolean(item.locked) || !(item.options ?? []).some((o) => commands.get(o.command));
  select.addEventListener('click', (e) => e.stopPropagation());
  select.addEventListener('change', (e) => {
    e.stopPropagation();
    const opt = (item.options ?? []).find((o) => o.id === select.value);
    if (opt && commands.get(opt.command)) void run(opt.command, opt.args);
  });
  return el('div', 'fx-field', {},
    el('label', 'fx-field__label', { for: id }, item.label),
    select,
    el('p', 'fx-field__hint', { id: `${id}-hint` }, item.locked ?? item.hint));
}

/**
 * Two or three options side by side: the framework's segmented choice. With none picked (light or dark before a
 * pick) the one the device is on is marked, so the control always says what is on screen.
 */
function drawSegmented(item, commands) {
  const seg = el('div', 'fx-seg', { role: 'radiogroup', 'aria-label': item.label, 'data-axf-target': item.address });
  const none = !(item.options ?? []).some((o) => o.on);
  for (const opt of item.options ?? []) {
    const on = opt.on || (none && opt.id === (dark.matches ? 'dark' : 'light'));
    const b = actionButton(opt, commands, `fx-seg__opt${on ? ' is-on' : ''}`, {}, opt.label);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(on));
    if (item.locked) b.disabled = true;
    seg.append(b);
  }
  return el('div', 'fx-field', {},
    el('span', 'fx-field__label', {}, item.label),
    // in a row of its own, so it is as wide as its options and no wider
    el('div', 'fx-row', {}, seg),
    el('p', 'fx-field__hint', {}, item.locked ?? item.hint));
}

/**
 * Something that is only read (About: the name, the version, the build): its label and what it says. One with
 * buttons beside it (the room an app's files take) says its hint under it, and an upload's progress while one is going.
 */
function drawInfo(item, commands) {
  if (item.preview) return drawWallPreview(item);
  if (!item.actions?.length) {
    return el('div', 'fx-row fx-row--between', { 'data-axf-target': item.address },
      el('span', 'fx-label', {}, item.label),
      el('span', item.value ? 'fx-text' : 'fx-text fx-muted', {}, item.value || item.hint));
  }
  const going = uploading && item.actions.some((a) => a.file);
  return el('div', 'fx-field', { 'data-axf-target': item.address },
    el('div', 'fx-row fx-row--between', {},
      el('span', 'fx-switchrow__text', {}, el('span', 'fx-switchrow__label', {}, `${item.label}: ${item.value}`), el('span', 'fx-switchrow__hint', {}, item.hint)),
      el('span', 'fx-row', {}, ...item.actions.map((a) => settingsAction(a, commands)))),
    ...(going ? [el('div', 'fx-note', { role: 'status' }, el('p', 'fx-text', {}, `${uploading.waiting ? 'Waiting for the connection' : 'Uploading'} "${uploading.name}": ${Math.floor((uploading.sent / Math.max(1, uploading.size)) * 100)} %`))] : []));
}

/**
 * One button (Reset). One that removes something (`confirm`) asks first: the first press says what it does and arms
 * it, a second press on it sends the command with `confirm`.
 */
function drawAction(item, commands) {
  const a = item.action;
  const command = a ? commands.get(a.command) : null;
  const waiting = Boolean(a?.confirm) && armed === a.address;
  const b = el('button', a?.confirm ? 'fx-btn fx-btn--danger' : 'fx-btn', { type: 'button', 'data-axf-target': a?.address ?? item.address, 'data-axf-command': command?.id, title: a?.hint ?? item.label, 'aria-pressed': a?.confirm ? String(waiting) : undefined },
    words(waiting ? `${item.label}: press again` : item.label));
  if (command) b.addEventListener('click', (e) => { e.stopPropagation(); pressItem(a); });
  else b.disabled = true;
  return el('div', 'fx-row fx-row--between', {}, el('span', 'fx-field__hint', {}, item.hint), b);
}

/* ---- listed settings (settings-list@1): a control per kind, what differs from its default, its own Reset ---- */

/** What is typed into a settings field and not sent yet, by the field's address: a draw meanwhile does not wipe it. Gone with the page. */
const typedSettings = new Map();
let settingsSearchTimer = 0;

/** Send a changed value: the setting's own command with the value. One that did not change sends nothing. */
function commitSetting(item, value) {
  typedSettings.delete(item.address);
  const c = item.change;
  if (!c || value === item.value) return;
  void run(c.command, { ...c.args, value });
}

/** A number, text, a color or a time: the framework's field of that type. It is saved when it is left or Enter is pressed. */
function drawTyped(item, commands) {
  const id = `axf-setting-${++fieldIds}`;
  const input = el('input', 'fx-input fx-field__input', {
    id, type: item.kind, 'data-axf-target': item.address, 'data-axf-command': item.change?.command, 'aria-describedby': `${id}-hint`,
    min: item.min, max: item.max, step: item.step, inputmode: item.kind === 'number' ? 'decimal' : undefined, autocomplete: 'off',
  });
  input.value = typedSettings.get(item.address) ?? String(item.value);
  input.disabled = Boolean(item.locked) || !commands.get(item.change?.command);
  // shown live, before it is saved: what the value would do (its preview), and a color as it is picked
  const preview = item.previewOf ? el('p', 'fx-field__hint', { role: 'status' }, item.preview) : null;
  const picked = item.kind === 'color' ? el('span', 'fx-text fx-text--sm', {}, input.value) : null;
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('input', (e) => {
    e.stopPropagation();
    typedSettings.set(item.address, input.value);
    if (preview) preview.textContent = item.previewOf.replace(/\{value\}/g, `${input.value}${item.unit ? ` ${item.unit}` : ''}`);
    if (picked) picked.textContent = input.value;
  });
  input.addEventListener('change', (e) => { e.stopPropagation(); commitSetting(item, item.kind === 'number' && input.value.trim() !== '' && Number.isFinite(Number(input.value)) ? Number(input.value) : input.value); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
  return el('div', 'fx-field', {},
    el('label', 'fx-field__label', { for: id }, item.unit ? `${item.label} (${item.unit})` : item.label),
    picked ? el('div', 'fx-row', {}, input, picked) : input,
    el('p', 'fx-field__hint', { id: `${id}-hint` }, item.locked ?? item.hint),
    ...(preview ? [preview] : []));
}

/** A list of words: each one a chip with its Remove, and a field that adds (several at once with commas). */
function drawWords(item, commands) {
  const id = `axf-setting-${++fieldIds}`;
  const list = item.words ?? [];
  const can = Boolean(commands.get(item.change?.command)) && !item.locked;
  const send = (next) => { typedSettings.delete(item.address); void run(item.change.command, { ...item.change.args, value: next }); };
  const chips = list.map((w) => {
    const x = el('button', 'fx-iconbtn', { type: 'button', 'data-axf-target': `${item.address}/button:remove-${w.replace(/[^A-Za-z0-9]+/g, '-')}`, 'data-axf-command': item.change?.command, 'aria-label': `Remove ${w} from ${item.label}`, title: `Remove ${w}` }, ...parts(icon('x')));
    x.disabled = !can;
    x.addEventListener('click', (e) => { e.stopPropagation(); send(list.filter((v) => v !== w)); });
    return el('span', 'fx-chip', {}, words(w), x);
  });
  const full = item.max !== undefined && list.length >= item.max;
  const input = el('input', 'fx-input fx-field__input', { id, type: 'text', 'data-axf-target': item.address, 'data-axf-command': item.change?.command, 'aria-describedby': `${id}-hint`, placeholder: full ? `${item.max} at most` : 'Add one', autocomplete: 'off', enterkeyhint: 'done' });
  input.value = typedSettings.get(item.address) ?? '';
  input.disabled = !can || full;
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('input', (e) => { e.stopPropagation(); typedSettings.set(item.address, input.value); });
  input.addEventListener('change', (e) => {
    e.stopPropagation();
    const more = input.value.split(',').map((w) => w.trim()).filter((w) => w && !list.includes(w));
    typedSettings.delete(item.address);
    if (more.length) send([...list, ...new Set(more)]);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
  return el('div', 'fx-field', {},
    el('label', 'fx-field__label', { for: id }, item.label),
    ...(chips.length ? [el('div', 'fx-row fx-row--wrap', { role: 'list', 'aria-label': item.label }, ...chips)] : [el('p', 'fx-text fx-muted', {}, 'Nothing yet.')]),
    input,
    el('p', 'fx-field__hint', { id: `${id}-hint` }, item.locked ?? item.hint));
}

/** A key kept on axHub: the page only ever knows whether one is set. A new one is typed, sent once and gone from the page. */
function drawSecret(item, commands) {
  const id = `axf-setting-${++fieldIds}`;
  const isSet = item.value === 'Set';
  const input = el('input', 'fx-input fx-field__input', { id, type: 'password', 'data-axf-target': item.address, 'data-axf-command': item.change?.command, 'aria-describedby': `${id}-hint`, placeholder: isSet ? 'Type a new key to replace it' : 'Type the key', autocomplete: 'new-password', enterkeyhint: 'done' });
  input.value = typedSettings.get(item.address) ?? '';
  input.disabled = Boolean(item.locked) || !commands.get(item.change?.command);
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('input', (e) => { e.stopPropagation(); typedSettings.set(item.address, input.value); });
  input.addEventListener('change', (e) => {
    e.stopPropagation();
    const key = input.value;
    typedSettings.delete(item.address);
    input.value = '';
    if (key) void run(item.change.command, { ...item.change.args, value: key });
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
  return el('div', 'fx-field', {},
    el('div', 'fx-row fx-row--between', {}, el('label', 'fx-field__label', { for: id }, item.label), el('span', 'fx-chip', { role: 'status' }, item.value)),
    input,
    el('p', 'fx-field__hint', { id: `${id}-hint` }, item.locked ?? (item.hint || 'Kept on axHub. It is never shown again once it is saved.')));
}

/** A file of the owner's on axHub: its name, and the button that picks one (the upload goes up in pieces). */
function drawFile(item, commands) {
  const node = drawInfo({ ...item, value: item.value || 'No file', hint: item.locked ?? item.hint }, commands);
  if (item.accept) node.querySelector('input[type="file"]')?.setAttribute('accept', item.accept);
  if (item.locked) for (const b of node.querySelectorAll('button')) b.disabled = true;
  return node;
}

const SETTING_DRAWS = {
  switch: drawSwitch, select: drawSelect, segmented: drawSegmented, info: drawInfo, action: drawAction, list: drawList,
  number: drawTyped, text: drawTyped, color: drawTyped, time: drawTyped, words: drawWords, secret: drawSecret, file: drawFile,
};
/**
 * A setting is drawn by its kind, with the framework's control for it; a kind this port does not know is not drawn.
 * One that differs from its default says so, with what the default is and its own Reset.
 */
function drawSetting(item, commands) {
  const node = SETTING_DRAWS[item.kind]?.(item, commands) ?? null;
  if (!node || !item.changed) return node;
  return el('div', 'fx-stack fx-stack--sm', { 'data-axf-changed': item.key }, node,
    el('div', 'fx-row fx-row--wrap', {}, el('span', 'fx-chip', {}, 'Changed'), el('span', 'fx-text fx-text--sm fx-muted', {}, `Default: ${item.default}`), ...(item.reset ? [settingsAction(item.reset, commands)] : [])));
}

/** The search of a settings page: what is typed filters every section a moment after the last key; beside it, only what differs. */
function drawSettingsSearch(screen, commands) {
  const s = screen.search;
  const command = commands.get(s.find.command);
  const input = el('input', 'fx-input', { type: 'search', placeholder: s.placeholder, 'aria-label': `${s.placeholder}: ${screen.label}`, 'data-axf-target': s.address, 'data-axf-command': command?.id, autocomplete: 'off', enterkeyhint: 'search' });
  input.value = typedSettings.get(s.address) ?? s.text;
  input.disabled = !command;
  const send = () => {
    clearTimeout(settingsSearchTimer);
    const text = input.value;
    whenFree(() => { void run(s.find.command, { ...s.find.args, text }, true).finally(() => { if (typedSettings.get(s.address) === text) typedSettings.delete(s.address); }); });
  };
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('input', (e) => { e.stopPropagation(); typedSettings.set(s.address, input.value); clearTimeout(settingsSearchTimer); settingsSearchTimer = setTimeout(send, 200); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
  return el('div', 'fx-stack fx-stack--sm', {},
    el('div', 'fx-toolbar', { role: 'toolbar', 'aria-label': `${screen.label}: search`, 'data-axf-toolbar': `${screen.app}-settings-search`, 'data-axf-target': `${screen.address}/toolbar:search` },
      el('div', 'fx-grow', {}, input),
      actionButton(s.only, commands, s.only.on ? 'fx-btn fx-btn--primary' : 'fx-btn', { pressed: s.only.on }, words(s.only.label))),
    el('p', 'fx-text fx-text--sm fx-muted', { role: 'status' }, screen.differs?.words ?? ''));
}

/**
 * The settings screen of the app in this window: the level toolbar, then a container per section (Appearance,
 * Notifications, About, Reset: the asset's order)
 * with the settings of the level picked, then the rest in a container of their own, folded until it is asked for.
 */
function drawSettings(w, screen, commands, edited, editing, o = {}) {
  // in a dialog the dialog's own head has the name and the way back
  const nodes = o.bare ? [] : [el('div', 'fx-row fx-row--between', {},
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

  // a page made from a settings list (settings-page@1): its search, and why it lists nothing of its own when it says so
  if (screen.search) nodes.push(drawSettingsSearch(screen, commands));
  if (screen.none && !screen.search?.text && !screen.search?.changedOnly) nodes.push(el('p', 'fx-text fx-muted', { 'data-axf-settings-none': screen.owner?.id }, `No settings of its own. ${screen.none}`));
  if (screen.search?.none) nodes.push(stateBlock('empty', 'Nothing to show', screen.search.none, [settingsAction(screen.search.clear, commands, 'fx-btn fx-btn--primary')], { address: `${screen.address}/part:nothing-found` }));

  const more = [];
  for (const section of screen.sections) {
    const here = section.settings.filter((s) => s.shown);
    more.push(...section.settings.filter((s) => !s.shown));
    // a section that holds nothing says so in its own words (an app with no notifications); else it is not drawn
    if (!here.length && !(section.note && !section.settings.length)) continue;
    // a section made to collapse (an asset change) is folded under its heading; Show opens it until the page is loaded again
    const made = edited?.sections?.[section.id];
    const key = `${screen.app}/section/${section.id}`;
    const folded = made?.collapsed === true && (editing || !unfolded.has(key));
    const head = [el('h3', 'fx-heading', {}, section.label)];
    if (made?.collapsed && !editing) {
      const fold = el('button', 'fx-btn fx-btn--ghost', { type: 'button', 'aria-expanded': String(!folded), 'data-axf-target': made.address }, words(folded ? 'Show' : 'Hide'));
      fold.addEventListener('click', (e) => { e.stopPropagation(); if (folded) unfolded.add(key); else unfolded.delete(key); paint(); });
      head.push(fold);
    }
    nodes.push(asPiece(el('section', 'fx-card', { 'aria-label': section.label, 'data-axf-settings-section': section.id, 'data-fx-collapsible': made?.collapsed ? (folded ? 'closed' : 'open') : undefined },
      el('div', 'fx-card__head', {}, ...head),
      ...(folded ? [] : [el('div', 'fx-card__body fx-stack', {}, ...(here.length ? here.map((s) => drawSetting(s, commands)).filter(Boolean) : [el('p', 'fx-text fx-muted', {}, section.note)]))])), editing, made?.piece, commands));
  }
  if (more.length) {
    const isOpen = unfolded.has(screen.app);
    const fold = el('button', 'fx-btn fx-btn--ghost', { type: 'button', 'aria-expanded': String(isOpen), 'data-axf-target': `${screen.address}/button:more` }, words(isOpen ? 'Hide' : `Show ${more.length}`));
    fold.addEventListener('click', (e) => { e.stopPropagation(); if (isOpen) unfolded.delete(screen.app); else unfolded.add(screen.app); paint(); });
    nodes.push(el('section', 'fx-card', { 'aria-label': 'More settings', 'data-fx-collapsible': isOpen ? 'open' : 'closed', 'data-axf-settings-section': 'more' },
      el('div', 'fx-card__head', {}, el('h3', 'fx-heading', {}, 'More settings'), fold),
      ...(isOpen ? [el('div', 'fx-card__body fx-stack', {}, ...more.map((s) => drawSetting(s, commands)).filter(Boolean))] : [])));
  }
  return el('div', 'fx-tabgroup__body', { 'data-axf-target': screen.address, 'data-axf-settings': screen.app }, el('div', 'fx-stack', {}, ...nodes));
}

/* ------------------------------------------------------------------ an app's own screen: panes@1 */

/** A part of a panes@1 screen gets the width the panes engine gave it (or the one under the finger while dragged): the only size the page sets besides a window's place. */
function placePane(node, width) {
  node.style.setProperty('width', `${Math.round(Number(width) || 0)}px`);
}

/* What is being typed into a screen's search, kept across draws: the field is drawn again with every answer, and what
   the person typed since the last one must not be lost. `sent` is what the shell was last asked for. */
let typing = null;
let typeTimer = 0;
/** The name being typed for a view that is about to be saved, per app (not data: gone with the page). */
const viewNames = new Map();

/* What is being typed into an item edited in place (a rule) or into a form (a new rule), kept across draws like the
   search: the fields are drawn again with every answer. It is sent a moment after the last key, and always before any
   other command (`run`), so the shell holds it (and keeps it on axHub) and nothing typed is lost to a press, a lost
   connection or a reload. `command` is the app's command that takes it (`edit.type`, `new.type`). */
let editTyping = null;
let editTimer = 0;
const EDIT_FLUSH = 'page:edit-flush';
function typeEdit(app, id, field, value, command = 'edit.type') {
  if (!editTyping || editTyping.app !== app || editTyping.id !== id) editTyping = { app, id, command, values: {}, sent: {}, waiting: false, flying: false };
  editTyping.values[field] = value;
  editTyping.waiting = true;
  clearTimeout(editTimer);
  editTimer = setTimeout(sendEdit, 250);
}
function sendEdit() {
  clearTimeout(editTimer);
  if (!editTyping?.waiting) return;
  whenFree(() => { if (editTyping?.waiting) void run(EDIT_FLUSH, {}, true); });
}
/** Send what was typed since the last time. A shell that is away is asked again; what is typed stays on screen. */
async function flushEdit() {
  const t = editTyping;
  if (!t?.waiting) return { ok: true };
  clearTimeout(editTimer);
  t.waiting = false; t.flying = true;
  const values = { ...t.values };
  const r = await ask('api/shell/run', { command: `${t.app}.${t.command}`, args: values });
  t.flying = false;
  if (r.ok) t.sent = values;
  else if (r.away) { t.waiting = true; clearTimeout(editTimer); editTimer = setTimeout(sendEdit, 2000); }
  else if (editTyping === t) editTyping = null;
  return r;
}
// the page going away (a reload, the tab closed): what was typed in the last moment is still sent
window.addEventListener('pagehide', () => {
  const t = editTyping;
  if (!t?.waiting) return;
  try { void fetch('api/shell/run', { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command: `${t.app}.${t.command}`, args: t.values }) }); } catch { /* the shell kept all but the last moment */ }
});
/* ---- a file in, a file out: a picked file is read here and handed to the app's command, which shows what it would
   change before anything is brought in; an export is the command's answer, saved by the browser as a download ---- */

const FILE_MAX = 2_000_000;
/** Open the file picker for a JSON file and run `action` with what it holds (`file`) and its name. */
function pickFile(action) {
  const input = el('input', '', { type: 'file', accept: '.json,application/json', 'aria-label': action.label, tabindex: '-1', hidden: '' });
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('change', async () => {
    const f = input.files?.[0];
    input.remove();
    if (!f) return;
    if (f.size > FILE_MAX) { toast(`"${f.name}" is too big to be a rules file (2 MB at most). Pick one that Export made.`); return; }
    let doc = null;
    try { doc = JSON.parse(await f.text()); } catch { toast(`"${f.name}" could not be read as a rules file. Pick one that Export made.`); return; }
    // what is not a document at all is still looked at by the app, which says what is wrong with it
    const file = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
    whenFree(() => { void run(action.command, { ...action.args, file, name: f.name }); });
  });
  document.body.append(input);
  input.click();
}
/** Run an export command and hand its file to the browser as a download. */
async function saveFile(action) {
  const r = await ask('api/shell/run', { command: action.command, args: action.args ?? {} });
  if (!r.ok || !r.file) { toast(r.away ? 'The shell did not answer, so nothing was exported. Try it again in a moment.' : r.message || 'That could not be exported.'); return; }
  toast(`${r.said ?? 'Exported.'} Saved as ${downloadFile(r)}.`, 'success');
}
/** Hand the file a command answered (`file`, `name`) to the browser as a download; answers the name it was saved under. */
function downloadFile(r) {
  const name = typeof r.name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._ -]{0,119}$/.test(r.name) ? r.name : 'export.json';
  const url = URL.createObjectURL(new Blob([`${JSON.stringify(r.file, null, 2)}\n`], { type: 'application/json' }));
  const a = el('a', '', { href: url, download: name, hidden: '' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return name;
}
/**
 * Open an address a command answered (`openUrl`) in a new tab: a path of this console (somebody's desktop as they see
 * it), or an https page of the same family of sites as this one (axHub's own users page). Anything else is not opened.
 */
function openAnswered(address) {
  let u = null;
  try { u = new URL(address, window.location.origin); } catch { return false; }
  const family = (h) => h.split('.').slice(-2).join('.');
  if (u.protocol !== 'https:' && u.origin !== window.location.origin) return false;
  if (u.origin !== window.location.origin && family(u.hostname) !== family(window.location.hostname)) return false;
  const w = window.open(u.href, '_blank', 'noopener');
  // a browser that holds a new tab back still gets there: the way is said, with a press of the person's own
  if (!w) toast('This browser held the new tab back.', 'warning', { label: 'Open it', title: u.href, command: '', address: 'view:amberx-desktop/link:open-answered', press: () => { window.open(u.href, '_blank', 'noopener'); } });
  return true;
}

/** Long lists of the opened item that were unfolded ("Show all"), until the page goes (not data). */
const unfoldedLists = new Set();

/** Run something as soon as no other command is on its way (a command sent meanwhile would be dropped). */
function whenFree(fn) {
  if (busy) { setTimeout(() => whenFree(fn), 50); return; }
  fn();
}

/** Search as it is typed: the list is asked for a moment after the last key, never once per key held down. */
function typeSearch(app, value, args) {
  typing = { app, value, args, sent: typing?.app === app ? typing.sent : undefined, waiting: true };
  clearTimeout(typeTimer);
  typeTimer = setTimeout(sendSearch, 160);
}
function sendSearch() {
  clearTimeout(typeTimer);
  const t = typing;
  if (!t?.waiting) return;
  whenFree(() => {
    if (typing !== t) return;
    t.waiting = false;
    t.sent = t.value;
    searched.add(t.app);
    t.flying = true;
    void run(`${t.app}.open`, { ...t.args, ...(t.value.trim() ? { search: t.value } : {}) }, true).finally(() => { t.flying = false; });
  });
}

/** Text with the words of a search marked in it (whatever the case); with no words, the text as it is. */
function marked(text, marks, className) {
  const node = el('span', className);
  const found = (marks ?? []).filter(Boolean).sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!found.length) { node.append(text); return node; }
  const re = new RegExp(`(${found.join('|')})`, 'ig');
  String(text).split(re).forEach((piece, i) => { if (piece) node.append(i % 2 ? el('mark', 'fx-mark', {}, piece) : piece); });
  return node;
}

/* ---- the address: the search and filters of a screen are in the page's address (`?rules.state=on&rules.search=…`),
   so a link opens the same list, and the back button brings the last one back */

/** What the address was last seen to say per app, the apps whose list is being set from the address, and the apps whose last change was typed. */
const addressed = new Map();
const landing = new Map();
const searched = new Set();
const addressKey = (filter) => JSON.stringify(Object.entries(filter ?? {}).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]).sort());
function readAddress(app) {
  const out = {};
  for (const [k, v] of new URLSearchParams(location.search)) if (k.startsWith(`${app}.`) && v) out[k.slice(app.length + 1)] = v;
  return out;
}
function writeAddress(app, filter, push) {
  const q = new URLSearchParams(location.search);
  for (const k of [...q.keys()]) if (k.startsWith(`${app}.`)) q.delete(k);
  for (const [k, v] of Object.entries(filter ?? {})) if (v !== '' && v != null) q.set(`${app}.${k}`, String(v));
  const query = q.toString();
  history[push ? 'pushState' : 'replaceState'](null, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash}`);
}
/** Set an app's list from the address (a link opened, or the back button). */
function openFromAddress(app) {
  const filter = readAddress(app);
  // until the list asked for is the one drawn, the address is left alone (a draw that was already on its way, the
  // window being fitted at load, still shows the old list)
  landing.set(app, 'waiting');
  addressed.set(app, addressKey(filter));
  whenFree(() => { void run(`${app}.open`, filter, true).finally(() => { landing.set(app, 'here'); if (shown?.ok) syncAddress(shown); }); });
}
/** After a draw: the address follows the list; the first time a screen is seen, a link's list wins. */
function syncAddress(view) {
  for (const [app, screen] of Object.entries(view.appScreens ?? {})) {
    if (!screen?.ok || !screen.address || typeof screen.address !== 'object') continue;
    const now = addressKey(screen.address);
    if (!addressed.has(app)) {
      const linked = addressKey(readAddress(app));
      if (linked !== now && linked !== '[]') { openFromAddress(app); continue; }
      writeAddress(app, screen.address, false);
      addressed.set(app, now);
      continue;
    }
    if (landing.get(app) === 'waiting') continue;
    const from = landing.delete(app);
    const byTyping = searched.delete(app);
    if (now === addressed.get(app)) { if (byTyping) typedLast.add(app); continue; }
    // a list set from the address, and every key after the first of a search, replace the entry: back never walks letters
    writeAddress(app, screen.address, !from && !(byTyping && typedLast.has(app)));
    if (byTyping) typedLast.add(app); else typedLast.delete(app);
    addressed.set(app, now);
  }
}
const typedLast = new Set();
window.addEventListener('popstate', () => {
  for (const app of addressed.keys()) if (addressKey(readAddress(app)) !== addressed.get(app)) { typing = typing?.app === app ? null : typing; openFromAddress(app); }
});

/* ---- a list's rows: drag to reorder, and a row's menu ---- */

/**
 * Drag a row by its grip: the row follows as a marked gap, the row under the finger shows where it would go (above or
 * below it), the list scrolls near its edges, and letting go sends the new place (`onDrop(to)`). Only rows of the same
 * group (`data-axf-drag`: the numbers count per group) take it. Nothing is drawn again until it is let go.
 */
function dragRow(e, grip, row, from, onDrop) {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const box = row.parentElement;
  const body = box?.closest('.fx-panes__body');
  if (!box || !body) return;
  grip.setPointerCapture(e.pointerId);
  dragging = true;
  const y0 = e.clientY;
  let target = null; let after = false; let moved = false;
  row.classList.add('is-dragging'); box.classList.add('is-dragging');
  const mark = () => {
    for (const n of box.querySelectorAll('.is-drop-before, .is-drop-after')) n.classList.remove('is-drop-before', 'is-drop-after');
    if (target) target.classList.add(after ? 'is-drop-after' : 'is-drop-before');
  };
  const move = (m) => {
    if (Math.abs(m.clientY - y0) > 4) moved = true;
    const hit = [...box.querySelectorAll('[data-axf-drag]')].find((n) => { const b = n.getBoundingClientRect(); return m.clientY >= b.top && m.clientY < b.bottom; });
    target = hit && hit !== row && hit.getAttribute('data-axf-drag') === row.getAttribute('data-axf-drag') ? hit : null;
    if (target) { const b = target.getBoundingClientRect(); after = m.clientY > b.top + b.height / 2; }
    mark();
    // near the top or bottom of the list it scrolls, a quarter of a row a move
    const edge = row.getBoundingClientRect().height; const b = body.getBoundingClientRect();
    if (m.clientY < b.top + edge) body.scrollTop -= edge / 4; else if (m.clientY > b.bottom - edge) body.scrollTop += edge / 4;
  };
  const up = (u) => {
    grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up);
    row.classList.remove('is-dragging'); box.classList.remove('is-dragging');
    const place = target && u.type === 'pointerup' ? Number(target.getAttribute('data-axf-place')) : NaN;
    target = null; mark();
    dragging = false;
    // dropped above or below a row: the place it takes, counted with this row already out of the list
    const to = Number.isFinite(place) ? (from < place ? (after ? place : place - 1) : (after ? place + 1 : place)) : from;
    if (moved && to !== from) { paintLater = false; void onDrop(to); return; }
    if (paintLater) { paintLater = false; paint(); }
  };
  grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
}

/**
 * The open row's menu: its items as the plugin gave them, a group as a submenu (beside it on a computer, folded in
 * under its name on a phone). A press that removes or unprotects something asks first (press again). It hangs from
 * its row's end, upward when there is no room for it below the row. Up and down move through it, right opens a
 * submenu, left and Escape close.
 */
function drawRowMenu(r, rowAddress, cmd, press) {
  const m = rowMenu;
  const item = (it, inSub) => {
    const address = `${rowAddress}/menu:${it.id}`;
    const li = el('li', 'fx-menu__li', { role: 'none' });
    if (it.items) {
      const isOpen = m.sub === it.id;
      const b = el('button', `fx-menu__item${isOpen ? ' is-active' : ''}`, { type: 'button', role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': String(isOpen), 'data-axf-target': address },
        el('span', 'fx-menu__label', {}, it.label), el('span', 'fx-menu__chevron', { 'aria-hidden': 'true' }, '›'));
      const toggle = () => { rowMenu = { ...m, sub: isOpen ? '' : it.id }; focusNext = isOpen ? address : `${rowAddress}/menu:${it.items.find((x) => !x.disabled)?.id ?? it.items[0]?.id}`; paint(); };
      b.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
      b.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight' && !isOpen) { e.preventDefault(); e.stopPropagation(); toggle(); } });
      li.append(b);
      // axf-asset: popup:rules.row-menu
      if (isOpen) li.append(el('div', 'fx-popover fx-menu__sub', {}, el('ul', 'fx-menu', { role: 'menu', 'aria-label': it.label }, ...it.items.map((x) => item(x, it.id)))));
      return li;
    }
    const command = it.command ? cmd(it.command) : null;
    const waiting = armed === address;
    const radio = it.checked !== undefined;
    const b = el('button', `fx-menu__item${it.checked ? ' is-checked' : ''}`, { type: 'button', role: radio ? 'menuitemradio' : 'menuitem', 'aria-checked': radio ? String(Boolean(it.checked)) : undefined, 'data-axf-target': address, 'data-axf-command': command?.id, 'aria-pressed': it.confirm ? String(waiting) : undefined },
      ...(radio ? [el('span', 'fx-menu__check', { 'aria-hidden': 'true' }, it.checked ? '✓' : '')] : []),
      el('span', 'fx-menu__label', {}, waiting ? `${it.label}: press again` : it.label));
    b.disabled = !command || Boolean(it.disabled);
    if (command) b.addEventListener('click', (e) => { e.stopPropagation(); pressItem(press(it, address)); });
    if (inSub) b.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); rowMenu = { ...m, sub: '' }; focusNext = `${rowAddress}/menu:${inSub}`; paint(); } });
    li.append(b);
    return li;
  };
  // axf-asset: popup:rules.row-menu
  const menu = el('div', 'fx-popover fx-ctx fx-panes__menu', { 'data-axf-rowmenu': r.id, 'data-axf-target': `${rowAddress}/menu`, 'data-up': m.up ? '' : undefined },
    el('ul', 'fx-menu', { role: 'menu', 'aria-label': `Rule ${r.number}, ${r.title}` }, ...(r.menu ?? []).map((it) => item(it, ''))));
  menu.addEventListener('click', (e) => e.stopPropagation());
  menu.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });
  menu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); rowMenu = null; focusNext = `${rowAddress}/button:menu`; paint(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault(); e.stopPropagation();
    const items = [...menu.querySelectorAll('.fx-menu__item:not(:disabled)')];
    const at = items.indexOf(document.activeElement);
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  });
  return menu;
}

/**
 * A screen the app answers with `<app>.screen` in the panes@1 shape: the filters, the list and the opened item side by
 * side, or one page at a time on a phone. The shell worked out which parts show and how wide; the page draws that,
 * and every press is one of the app's commands (`<app>.layout.*`, `<app>.back`, `<app>.filters`, `<app>.show`, …).
 * Dragging a splitter moves the edge under the finger and sends the width when it is let go; arrow keys move it a step.
 */
function drawPanes(w, screen, commands) {
  const app = w.app;
  // a rule being opened: the screen as it will be laid out with it (the shell said so beforehand), the rule as grey shapes
  const wait = loading?.app === app ? loading : null;
  const waitDetail = wait?.part === 'detail' && screen.layoutOpen;
  const waitList = wait?.part === 'list';
  const L = waitDetail ? screen.layoutOpen : screen.layout;
  const cmd = (id) => commands.get(`${app}.${id}`);
  // the rows that are pieces of the app's own screen (edit mode can pick them), by row id; none while edit mode is on
  const rowPieces = new Map(shown?.edit?.on ? [] : (editedOf(shown ?? {}, app)?.screen?.regions ?? []).flatMap((g) => g.parts ?? []).filter((p) => p.kind === 'row').map((p) => [p.id, p.piece]));
  const base = `view:${app}`;
  const at = (kind, id) => `${base}/${kind}:${id}`;
  // a tool is a glyph of the skin's pack where it has one that says it (close, filters), else a short word
  const tool = (id, args, glyph, label, o = {}) => (glyph
    ? commandButton(cmd(id), args, 'fx-iconbtn', { address: at('button', o.address ?? id.replace(/\./g, '-')), label, title: label }, ...parts(icon(glyph)))
    : commandButton(cmd(id), args, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', o.address ?? id.replace(/\./g, '-')), label, title: label }, words(o.text ?? label)));
  const tools = (name, ...nodes) => el('div', 'fx-panes__tools', { role: 'toolbar', 'aria-label': name, 'data-axf-toolbar': `${app}-${name.toLowerCase().replace(/[^a-z]+/g, '-')}` }, ...nodes.filter(Boolean));
  const head = (title, level, ...nodes) => el('header', 'fx-panes__head', {}, el(level, 'fx-panes__title fx-text fx-text--strong', {}, title), ...nodes);
  const part = (name, label, width, ...nodes) => {
    const node = el('section', `fx-panes__part fx-panes__part--${name}`, { 'aria-label': label, 'data-axf-target': at('part', name), 'data-axf-pane': name }, ...nodes);
    if (width) placePane(node, width);
    return node;
  };
  const list = screen.list ?? {};
  const rule = waitDetail ? null : screen.rule?.rule ?? null;

  // ---- the filters: the search, then each filter's values with what a press would leave, then the saved views; each
  // a press of `<app>.open` with the whole filter the press gives
  const filterRow = (label, count, args, on, address, o = {}) => {
    const b = commandButton(cmd('open'), args, `fx-panes__filter${on ? ' is-on' : ''}`, { address: at('button', address), label: `${o.say ?? label}${count === undefined || count === null ? '' : `, ${count}`}${on ? ', on' : ''}`, title: o.title, pressed: on },
      words(label, 'fx-text fx-text--sm'), ...(count === undefined || count === null ? [] : [words(String(count), 'fx-panes__count')]));
    b.setAttribute('data-fx-row', '');
    if (o.disabled) b.disabled = true;
    return b;
  };
  const filtered = Object.keys(list.filter ?? {}).length > 0;
  const same = (a, b) => JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b ?? {}).sort());
  const S = list.search;
  const marks = S?.marks ?? [];
  // the search: the list follows as it is typed; Enter asks at once, Escape clears it
  const searchBox = () => {
    // what is being typed wins over what the shell last heard, until the shell's answer is about something else
    const mine = typing?.app === app && (typing.waiting || typing.flying || typing.sent?.trim() === S.value);
    if (typing?.app === app && !mine) typing = null;
    // a filter pressed while a search waits to be sent stays on: the search goes out with the filters as they are now
    if (mine) typing.args = S.args;
    const input = el('input', '', { type: 'text', role: 'searchbox', value: mine ? typing.value : S.value, placeholder: S.placeholder, 'aria-label': S.label, 'data-axf-target': at('field', 'search'), 'data-axf-command': cmd('open')?.id, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search' });
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('input', () => typeSearch(app, input.value, S.args));
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); sendSearch(); }
      if (e.key === 'Escape' && input.value) { e.preventDefault(); input.value = ''; typeSearch(app, '', S.args); sendSearch(); }
    });
    if (!cmd('open')) input.disabled = true;
    const clear = input.value ? el('button', 'fx-search__clear', { type: 'button', 'aria-label': 'Clear the search', title: 'Clear the search', 'data-axf-target': at('button', 'search-clear'), 'data-axf-command': cmd('open')?.id }, ...parts(icon('x'))) : null;
    clear?.addEventListener('click', (e) => { e.stopPropagation(); typing = null; void run(`${app}.open`, S.args); });
    return el('div', 'fx-search fx-panes__search', { role: 'search', 'data-axf-target': at('part', 'search') }, ...parts(icon('search'), input, clear));
  };
  // a saved view of his own can be deleted: the first press asks, the second does it
  const viewRow = (v) => {
    const row = filterRow(v.name, v.count, v.on ? {} : { view: v.id }, Boolean(v.on), `view-${v.id}`, { title: v.on ? 'Show every rule' : `Show the view ${v.name}` });
    if (v.builtIn || !cmd('view.delete')) return row;
    const item = { address: at('button', `view-delete-${v.id}`), command: `${app}.view.delete`, args: { id: v.id }, confirm: `Delete the saved view "${v.name}"?` };
    const waiting = armed === item.address;
    const del = el('button', `fx-iconbtn${waiting ? ' is-active' : ''}`, { type: 'button', 'data-axf-target': item.address, 'data-axf-command': item.command, 'aria-label': waiting ? `Delete the view ${v.name}: press again` : `Delete the view ${v.name}`, title: waiting ? 'Press again to delete' : 'Delete this view', 'aria-pressed': String(waiting) }, ...parts(icon('x')));
    del.addEventListener('click', (e) => { e.stopPropagation(); pressItem(item); });
    return el('div', 'fx-panes__filterrow', {}, row, del);
  };
  // a list that is no saved view yet can be kept as one: a name, then Save (or Enter)
  const saveView = () => {
    const input = el('input', 'fx-input fx-input--sm', { type: 'text', value: viewNames.get(app) ?? '', maxlength: '60', placeholder: 'Name this view', 'aria-label': 'Name for this view', 'data-axf-target': at('field', 'view-name'), autocomplete: 'off' });
    const b = el('button', 'fx-btn fx-btn--sm', { type: 'button', 'data-axf-target': at('button', 'view-save'), 'data-axf-command': cmd('view.save')?.id, title: 'Save this search and these filters as a view' }, words('Save view'));
    const send = () => { const name = input.value.trim(); if (!name) return; viewNames.delete(app); void run(`${app}.view.save`, { name }, false, true); };
    b.disabled = !cmd('view.save') || !input.value.trim();
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('input', () => { viewNames.set(app, input.value); b.disabled = !cmd('view.save') || !input.value.trim(); });
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') send(); });
    b.addEventListener('click', (e) => { e.stopPropagation(); send(); });
    return el('div', 'fx-panes__save', {}, input, b);
  };
  const filterBody = (withSearch) => el('div', 'fx-panes__body', {},
    ...(withSearch && S ? [searchBox()] : []),
    el('div', 'fx-panes__group', { role: 'group', 'aria-label': 'All' }, filterRow('All rules', list.total, {}, !filtered, 'filter-all')),
    ...(list.facets ?? []).map((f) => el('div', 'fx-panes__group', { role: 'group', 'aria-label': f.label, 'data-axf-filter': f.id }, el('span', 'fx-panes__label', {}, f.label),
      ...f.options.map((o) => filterRow(o.label, o.count, o.args, o.on, `filter-${f.id}-${String(o.id).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        { say: `${f.label}: ${o.label}`, disabled: Boolean(o.none), title: o.on ? 'Take this filter off' : o.none ? 'No rule would be left' : `Would leave ${o.count}` })))),
    el('div', 'fx-panes__group', { role: 'group', 'aria-label': 'Saved views' }, el('span', 'fx-panes__label', {}, 'Saved views'),
      ...(list.views ?? []).map(viewRow), ...(list.canSave ? [saveView()] : [])));
  // the search sits with the filters while they are on the left; with them folded, or on a phone, it is above the list
  const searchOnSide = L.mode === 'columns' && L.side.shown;
  const filters = (inSheet) => part('side', 'Filters', inSheet ? 0 : L.side.width,
    head('Filters', 'h2', tools('Filters tools', inSheet ? tool('filters.close', {}, 'x', 'Put the filters away') : tool('layout.fold', { part: 'filters' }, null, 'Fold the filters away', { address: 'fold-filters', text: 'Fold' }))),
    filterBody(!inSheet && searchOnSide));

  // ---- the top line: one sentence that answers "are we good?", the word for it, then the numbers; each number is a
  // press of `<app>.open` with the filter that lists what it counts (a second press goes back to every rule), and a
  // broken rule has a button straight to it
  const T = list.top;
  const number = (n) => {
    const on = same(n.filter, list.filter);
    const known = n.count !== null && n.count !== undefined;
    const b = commandButton(cmd('open'), on ? {} : n.filter, `fx-panes__number${on ? ' is-on' : ''}`, { address: at('button', `number-${n.id}`), label: `${n.label}, ${known ? n.count : 'not known'}`, title: on ? 'Show every rule' : `Show these: ${n.label.toLowerCase()}`, pressed: on },
      words(known ? String(n.count) : '–', 'fx-panes__figure'), words(n.label, 'fx-panes__label'));
    b.setAttribute('data-fx-row', '');
    if (n.alert) b.setAttribute('data-alert', '');
    return b;
  };
  const topLine = () => el('section', 'fx-panes__top', { 'aria-label': 'Are we good?', 'data-axf-target': at('part', 'top'), 'data-status': T.status },
    el('p', 'fx-panes__line', {},
      el('span', 'fx-panes__status', { 'data-status': T.status }, T.word),
      words(T.line, 'fx-panes__say fx-text'),
      ...(T.action ? [commandButton(cmd(T.action.command), T.action.args, 'fx-btn fx-btn--primary', { address: at('button', 'top-broken'), label: T.action.label, title: T.action.label }, words(T.action.label))] : [])),
    el('div', 'fx-panes__numbers', { role: 'group', 'aria-label': 'The rules in numbers' }, ...(T.numbers ?? []).map(number)));
  // in a short window (a phone held sideways) the top line is the first thing in the list and scrolls away with the
  // rows, so the list keeps the room; the column names stay in sight
  const short = screen.room === 'short';
  const topIn = short && L.list.shown && T ? [topLine()] : [];
  const top = T && !topIn.length ? [topLine()] : [];
  const cols = (...nodes) => el('div', 'fx-panes__cols', {}, ...nodes);

  // ---- the list: one row per rule. Every cell sits in one column across the rows (one grid template, header
  // included), so everything lines up; how many columns fit is the screen's to say (`fit`). The number and the name
  // open the rule; the switch is the usual press; the rest is in the row's menu (its ⋯ button, right-click,
  // hold-down). The grip drags a row to a new place, or moves it with the arrow keys.
  const fit0 = waitDetail && screen.fitOpen ? screen.fitOpen : screen.fit;
  const fit = ['wide', 'mid', 'narrow'].includes(fit0) ? fit0 : 'wide';
  const showFilters = L.mode === 'pages' ? tool('filters', {}, 'menu', 'Show the filters') : (!L.side.shown ? tool('layout.unfold', { part: 'filters' }, 'menu', 'Show the filters', { address: 'unfold-filters' }) : null);
  const foldList = L.mode === 'columns' && L.detail.shown ? tool('layout.fold', { part: 'list' }, null, 'Fold the list away to read the rule wide', { address: 'fold-list', text: 'Fold' }) : null;
  const H = list.heights;
  const tall = H?.value === 'comfortable';
  const heightTool = H && cmd('rows.height')
    ? commandButton(cmd('rows.height'), { height: tall ? 'compact' : 'comfortable' }, `fx-btn fx-btn--ghost fx-btn--sm${tall ? ' is-active' : ''}`, { address: at('button', 'row-height'), label: tall ? 'Rows: comfortable. Press for compact rows' : 'Rows: compact. Press for comfortable rows', title: tall ? 'Compact rows: one line each' : 'Comfortable rows: what each rule says under its name', pressed: tall }, words(tall ? 'Compact rows' : 'Comfortable rows'))
    : null;
  const when = (at) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };
  const press = (it, address) => ({ address, command: `${app}.${it.command}`, args: it.args, confirm: it.confirm, say: it.say });
  const openMenuAt = (r, node) => {
    // it hangs below its row, or above it when the room below the row is too short for it and there is more above
    const body = node.closest('.fx-panes__body')?.getBoundingClientRect();
    const row = node.closest('.fx-panes__row')?.getBoundingClientRect();
    const needs = row ? (r.menu?.length ?? 1) * Math.min(row.height, node.closest('.fx-panes__rows')?.querySelector('.fx-panes__open')?.getBoundingClientRect().height ?? row.height) : 0;
    const below = body && row ? body.bottom - row.bottom : 0; const above = body && row ? row.top - body.top : 0;
    rowMenu = { app, id: r.id, up: Boolean(body && row && below < needs && above > below), sub: '' }; focusNext = `${at('row', r.id)}/menu:${r.menu?.[0]?.id ?? 'open'}`; paint(); };
  const ticks = list.selection;

  const rowTick = (r) => {
    const address = `${at('row', r.id)}/check:tick`;
    const command = cmd('select');
    const box = el('input', 'fx-check', { type: 'checkbox', 'aria-label': `Tick rule ${r.number}, ${r.title}`, 'data-axf-target': address, 'data-axf-command': command?.id });
    box.checked = Boolean(r.ticked);
    box.disabled = !command;
    box.addEventListener('click', (e) => e.stopPropagation());
    if (command) box.addEventListener('change', () => { void run(command.id, { id: r.id, on: box.checked }); });
    return el('label', 'fx-panes__tick', { title: r.ticked ? 'Untick' : 'Tick to change it with others' }, box);
  };
  const rowSwitch = (r, where) => {
    const t = r.toggle;
    const address = where ?? `${at('row', r.id)}/switch:on`;
    const command = t ? cmd(t.command) : null;
    const waiting = armed === address;
    const input = el('input', 'fx-switch__input', { type: 'checkbox', role: 'switch', 'aria-label': t ? (waiting ? `${t.label}: press again` : `${t.label}${t.asks ? `. ${t.asks}` : ''}`) : `Rule ${r.number} is ${r.stateLabel}`, 'data-axf-target': address, 'data-axf-command': command?.id });
    input.checked = r.state === 'on';
    input.disabled = !command;
    input.addEventListener('click', (e) => e.stopPropagation());
    // the switch shows the state the shell says until it answers: a press that asks first leaves it as it is
    if (command) input.addEventListener('change', () => { input.checked = r.state === 'on'; pressItem(press(t, address)); });
    return el('label', `fx-switch fx-panes__switch${waiting ? ' is-armed' : ''}`, { title: t ? (waiting ? 'Press again to turn it off' : `${t.label}${t.asks ? `. ${t.asks}` : ''}`) : 'Nothing can be changed until the rules store is back' },
      input, el('span', 'fx-switch__track', { 'aria-hidden': 'true' }, el('span', 'fx-switch__thumb', {})));
  };
  const rowGrip = (r, node) => {
    if (!r.drag || !cmd('move')) return el('span', 'fx-panes__grip', { 'aria-hidden': 'true' });
    const command = cmd('move');
    const g = el('button', 'fx-iconbtn fx-panes__grip', { type: 'button', 'data-axf-target': `${at('row', r.id)}/handle:move`, 'data-axf-command': command.id, 'aria-roledescription': 'drag handle', 'aria-label': `Move rule ${r.number}, ${r.title}: drag it, or use the up and down arrow keys`, title: 'Drag to move it; the arrow keys move it one place' }, ...parts(icon('menu')));
    g.addEventListener('click', (e) => e.stopPropagation());
    g.addEventListener('keydown', (e) => {
      const to = { ArrowUp: r.number - 1, ArrowDown: r.number + 1, Home: 1, End: Number.MAX_SAFE_INTEGER }[e.key];
      if (to === undefined) return;
      e.preventDefault(); e.stopPropagation();
      if (to >= 1) void run(command.id, { id: r.id, to }, false, true);
    });
    g.addEventListener('pointerdown', (e) => dragRow(e, g, node, r.number, (to) => run(command.id, { id: r.id, to }, false, true)));
    return g;
  };
  const rowMore = (r) => {
    const address = `${at('row', r.id)}/button:menu`;
    const isOpen = rowMenu?.app === app && rowMenu.id === r.id;
    const b = el('button', `fx-iconbtn fx-panes__more${isOpen ? ' is-active' : ''}`, { type: 'button', 'data-axf-target': address, 'data-axf-rowmenu-for': r.id, 'aria-haspopup': 'menu', 'aria-expanded': String(isOpen), 'aria-label': `More for rule ${r.number}, ${r.title}`, title: 'More: state, move, copy, delete' }, words('⋯', 'fx-panes__dots'));
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isOpen) { rowMenu = null; focusNext = address; paint(); return; }
      openMenuAt(r, b);
    });
    return b;
  };
  const rowNode = (r) => {
    const isOpen = waitDetail ? wait.id === r.id : rule && rule.id === r.id;
    const menuOpen = rowMenu?.app === app && rowMenu.id === r.id;
    const node = el('div', `fx-panes__row${isOpen ? ' is-open' : ''}${r.ticked ? ' is-ticked' : ''}${menuOpen ? ' is-menu' : ''}`, { role: 'listitem', 'data-axf-target': at('row', r.id), 'data-axf-row': r.id, 'aria-current': isOpen ? 'true' : undefined, ...(r.drag ? { 'data-axf-drag': r.drag.group, 'data-axf-place': String(r.drag.place) } : {}) });
    // the long name ends cleanly here; all of it shows on hover, and in full when it is opened
    const open = commandButton(cmd('show'), { id: r.id }, 'fx-panes__open', { address: `${at('row', r.id)}/button:open`, label: `Rule ${r.number}, ${r.title}, ${r.stateLabel}, ${r.checkedLabel}, last result: ${r.lastLabel}`, title: r.title, pressed: Boolean(isOpen) },
      words(String(r.number), 'fx-panes__num'),
      el('span', 'fx-panes__main', {}, marked(r.title, marks, 'fx-panes__name fx-text'),
        // what a column that does not fit would have said, under the name
        el('span', 'fx-panes__meta', {}, words(r.stateLabel, 'fx-panes__m fx-panes__m--state'), words(r.applies, 'fx-panes__m fx-panes__m--applies'), words(r.checkedLabel, 'fx-panes__m fx-panes__m--checked'), words(r.lastLabel, 'fx-panes__m fx-panes__m--last')),
        ...(tall && r.says ? [marked(r.says, marks, 'fx-panes__says')] : []),
        // found outside its name: the words around the hit, and where they are
        ...(r.match ? [el('span', 'fx-panes__hit', {}, `${r.match.where}: `, marked(r.match.snippet, marks, ''))] : [])));
    open.setAttribute('data-fx-row', '');
    node.append(rowTick(r), rowGrip(r, node), open,
      words(r.applies, 'fx-panes__cell fx-panes__cell--applies'),
      el('span', 'fx-panes__cell fx-panes__cell--state', {}, el('span', 'fx-panes__state', { 'data-state': r.state }, r.stateLabel)),
      el('span', 'fx-panes__cell fx-panes__cell--checked', { 'data-checked': r.checked ? 'yes' : 'no' }, r.checkedLabel),
      el('span', 'fx-panes__cell fx-panes__cell--last', { 'data-result': r.last ?? 'none', title: r.lastBuild ? `Build ${r.lastBuild}${r.lastAt ? `, ${new Date(r.lastAt).toLocaleString()}` : ''}` : undefined },
        words(r.lastLabel, 'fx-panes__result'), ...(r.lastAt ? [words(when(r.lastAt), 'fx-panes__when')] : [])),
      rowSwitch(r), rowMore(r));
    // right-click, the menu key, and a hold-down all open the same menu as the ⋯ button
    node.addEventListener('contextmenu', (e) => {
      e.preventDefault(); e.stopPropagation();
      openMenuAt(r, node);
    });
    let hold = 0; let x0 = 0; let y0 = 0;
    node.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch' || e.target.closest?.('input, .fx-panes__grip, [data-axf-rowmenu]')) return;
      x0 = e.clientX; y0 = e.clientY;
      clearTimeout(hold);
      hold = setTimeout(() => { swallowUntil = Date.now() + 800; openMenuAt(r, node); }, 500);
    });
    node.addEventListener('pointermove', (e) => { if (Math.hypot(e.clientX - x0, e.clientY - y0) > 10) clearTimeout(hold); });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) node.addEventListener(ev, () => clearTimeout(hold));
    if (menuOpen) {
      // a row that is a piece of the app's own screen (amberx-edit@1) keeps its menu, with Edit this at the end
      const piece = rowPieces.get(r.id);
      const more = piece ? editThis(app, piece, `this row`).map((x) => ({ ...x, shell: true })) : [];
      node.append(drawRowMenu({ ...r, menu: [...(r.menu ?? []), ...more] }, at('row', r.id), (id) => (id.startsWith('amberx.') ? commands.get(id) : cmd(id)), (it, address) => (it.shell ? { address, command: it.command, args: it.args } : press(it, address))));
    }
    return node;
  };
  // the header names the columns (each cell also says what it is to a screen reader); its tick ticks every row shown
  const head0 = () => {
    const T0 = list.tickAll;
    const command = T0 ? cmd(T0.command) : null;
    const box = el('input', 'fx-check', { type: 'checkbox', 'aria-label': T0?.label ?? 'Tick all', 'data-axf-target': at('check', 'tick-all'), 'data-axf-command': command?.id });
    box.checked = Boolean(T0?.on);
    box.indeterminate = Boolean(T0?.some);
    box.disabled = !command;
    box.addEventListener('click', (e) => e.stopPropagation());
    if (command) box.addEventListener('change', () => { void run(command.id, {}); });
    const label = (text, cls) => el('span', `fx-panes__cell ${cls}`, { 'aria-hidden': 'true' }, text);
    return el('div', 'fx-panes__row fx-panes__row--head', {},
      el('label', 'fx-panes__tick', { title: T0?.label }, box), el('span', 'fx-panes__grip', { 'aria-hidden': 'true' }),
      el('span', 'fx-panes__open', { 'aria-hidden': 'true' }, el('span', 'fx-panes__num', {}, 'No.'), el('span', 'fx-panes__main', {}, 'Name')),
      label('Applies to', 'fx-panes__cell--applies'), label('State', 'fx-panes__cell--state'), label('Checked', 'fx-panes__cell--checked'), label('Last result', 'fx-panes__cell--last'),
      label('On', 'fx-panes__cell--on'), el('span', 'fx-panes__more', { 'aria-hidden': 'true' }));
  };
  // ticked rows: what can be done with them together, each press with how many rules it would really change
  const bulk = () => {
    const button = (a) => {
      const address = at('button', `ticked-${a.id}`);
      const command = cmd(`selected.${a.id}`);
      const waiting = armed === address;
      const b = el('button', `fx-btn fx-btn--sm${waiting ? ' is-active' : ''}`, { type: 'button', 'data-axf-target': address, 'data-axf-command': command?.id, 'aria-pressed': a.confirm ? String(waiting) : undefined,
        'aria-label': waiting ? `${a.label}: press again` : `${a.label}: changes ${a.touches} of the ${ticks.count} ticked`, title: a.touches ? `Changes ${a.touches} of the ${ticks.count} ticked${a.asks ? `. ${a.asks}` : ''}` : 'All of them already are' },
        words(waiting ? `${a.label}: press again` : a.label), words(String(a.touches), 'fx-panes__count'));
      b.disabled = !command || Boolean(a.disabled);
      b.addEventListener('click', (e) => { e.stopPropagation(); pressItem({ address, command: command.id, args: a.args ?? {}, confirm: a.confirm, say: true }); });
      return b;
    };
    return el('div', 'fx-panes__bulk', { role: 'toolbar', 'aria-label': 'Ticked rules', 'data-axf-toolbar': `${app}-ticked-rules`, 'data-axf-target': at('part', 'ticked') },
      el('span', 'fx-panes__bulkcount fx-text', { role: 'status' }, ticks.words),
      el('span', 'fx-panes__bulkacts', {}, ...ticks.actions.map(button)),
      commandButton(cmd('select.none'), {}, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', 'untick-all'), title: 'Untick every rule' }, words(ticks.none?.label ?? 'Untick all')));
  };
  // the list being asked for again (a filter, a view, a number): its rows as grey shapes on the same grid, as many
  // as were there, so the header, the tools and everything around stay where they are
  const loadingRow = (_, i) => el('div', 'fx-panes__row is-loading', { 'aria-hidden': 'true' },
    el('span', 'fx-panes__tick', {}, skel(0, 'dot')), el('span', 'fx-panes__grip', {}),
    el('span', 'fx-panes__open', {}, skel(6), el('span', 'fx-panes__main', {}, skel(3 + (i % 3)), ...(fit === 'wide' && !tall ? [] : [skel(2)]))),
    el('span', 'fx-panes__cell fx-panes__cell--applies', {}, skel(4)), el('span', 'fx-panes__cell fx-panes__cell--state', {}, skel(4)),
    el('span', 'fx-panes__cell fx-panes__cell--checked', {}, skel(4)), el('span', 'fx-panes__cell fx-panes__cell--last', {}, skel(5)),
    el('span', 'fx-panes__switch', {}, skel(0, 'pill')), el('span', 'fx-panes__more', {}));
  const loadingRows = () => el('div', `fx-panes__rows${tall ? ' is-tall' : ''}`, { role: 'list', 'aria-label': 'Rules, loading', 'aria-busy': 'true', 'data-fit': fit, 'data-axf-target': at('part', 'loading') },
    head0(), ...Array.from({ length: Math.min(14, Math.max(3, list.rows?.length || 8)) }, loadingRow));
  // nothing to list: what happened, and the press that is the way on (a new rule, the filters off, asking again)
  const emptyBlock = () => {
    const E0 = list.emptyState;
    if (!E0) return el('p', 'fx-empty', { role: 'status' }, list.empty ?? 'Nothing to show.');
    return stateBlock('empty', E0.title, E0.text, (E0.actions ?? []).map((a) => {
      const b = commandButton(cmd(a.command), a.args ?? {}, `fx-btn${a.primary ? ' fx-btn--primary' : ''}`, { address: at('button', `empty-${a.id}`), label: a.label, title: a.title ?? a.label }, words(a.label));
      if (a.focus) b.addEventListener('click', () => { focusNext = at('field', a.focus); }, true);
      return b;
    }), { address: at('part', 'empty') });
  };
  // a long list: the first stretch of rows (and always as far as the opened rule), then the press that brings the next
  // stretch; it presses itself when it comes near the bottom of the list, and the new rows are added under the others
  const every = list.rows ?? [];
  const listKey = JSON.stringify(list.filter ?? {});
  const kept = rowsDrawn.get(app)?.key === listKey ? rowsDrawn.get(app).n : 0;
  const openAt = rule ? every.findIndex((r) => r.id === rule.id) : waitDetail && wait.id ? every.findIndex((r) => r.id === wait.id) : -1;
  let upto = Math.min(every.length, Math.max(ROWS_AT_ONCE, kept, openAt + 1));
  rowsDrawn.set(app, { key: listKey, n: upto });
  const moreRows = () => {
    const said = () => `Showing ${upto} of ${every.length}. Show more`;
    const b = el('button', 'fx-btn fx-btn--ghost fx-panes__morerows', { type: 'button', 'data-axf-target': at('button', 'more-rows'), title: 'Show the next rules of the list' }, words(said()));
    const grow = () => {
      const from = upto;
      upto = Math.min(every.length, from + ROWS_AT_ONCE);
      rowsDrawn.set(app, { key: listKey, n: upto });
      const next = every.slice(from, upto).map(rowNode);
      b.before(...next);
      if (upto >= every.length) { rowsWatch?.disconnect(); const had = document.activeElement === b; b.remove(); if (had) next[0]?.querySelector('.fx-panes__open')?.focus({ preventScroll: true }); return; }
      b.firstChild.textContent = said();
      // still near the bottom after the new rows (a fast scroll, a tall screen): looked at again, so the next stretch comes too
      if (rowsWatch && b.isConnected) { rowsWatch.unobserve(b); rowsWatch.observe(b); }
    };
    b.addEventListener('click', (e) => { e.stopPropagation(); grow(); });
    rowsWatch?.disconnect();
    rowsWatch = null;
    // watched against the list's own scrolling part, from one screenful before it comes into sight
    if (typeof IntersectionObserver === 'function') requestAnimationFrame(() => {
      const root = b.closest?.('.fx-panes__body');
      if (!root || !b.isConnected) return;
      rowsWatch?.disconnect();
      rowsWatch = new IntersectionObserver((seen) => { if (seen.some((x) => x.isIntersecting) && !dragging) grow(); }, { root, rootMargin: '100%' });
      rowsWatch.observe(b);
    });
    return b;
  };
  const rows = waitList ? loadingRows() : el('div', `fx-panes__rows${tall ? ' is-tall' : ''}`, { role: 'list', 'aria-label': upto < every.length ? `Rules, ${every.length}` : 'Rules', 'data-fit': fit }, head0(), ...every.slice(0, upto).map(rowNode), ...(upto < every.length ? [moreRows()] : []));
  const listPart = part('list', 'Rules', 0,
    head(`Rules${waitList ? ' · loading' : list.total === undefined ? '' : ` · ${list.shown ?? list.total} of ${list.total}`}`, 'h2', tools('List tools',
      // the last change can be taken back from here: it says what goes back
      list.undo && cmd(list.undo.command) ? (() => { const b = el('button', 'fx-btn fx-btn--ghost fx-btn--sm', { type: 'button', 'data-axf-target': at('button', 'undo'), 'data-axf-command': cmd(list.undo.command).id, title: list.undo.label, 'aria-label': list.undo.label }, words('Undo'));
        b.addEventListener('click', (e) => { e.stopPropagation(); void run(cmd(list.undo.command).id, list.undo.args ?? {}, false, true); }); return b; })() : null,
      // a new rule: the form opens where an opened rule would be (one started and not saved comes back)
      list.add && cmd(list.add.command) ? (() => {
        const b = commandButton(cmd(list.add.command), list.add.args ?? {}, `fx-btn fx-btn--sm${list.add.waiting ? '' : ' fx-btn--primary'}`, { address: at('button', 'new-rule'), label: list.add.label, title: list.add.title ?? list.add.label }, words(list.add.label));
        b.addEventListener('click', () => { focusNext = at('field', 'new-title'); }, true);
        return b;
      })() : null,
      heightTool, showFilters, foldList, L.mode === 'columns' && L.open && !L.detail.shown ? tool('layout.unfold', { part: 'rule' }, null, 'Show the opened rule', { address: 'unfold-rule', text: 'Show rule' }) : null)),
    ...(S && !searchOnSide ? [searchBox()] : []),
    // the filters in use stay in sight above the list: a chip each (a press takes that one off), and all off at once
    ...(list.chips?.length ? [el('div', 'fx-panes__chips', { role: 'group', 'aria-label': 'Filters in use', 'data-axf-target': at('part', 'chips') },
      ...list.chips.map((c) => commandButton(cmd('open'), c.args, 'fx-chip is-on', { address: at('chip', c.id), label: `${c.label}: take this filter off`, title: 'Take this filter off' }, words(c.label, 'fx-panes__chiptext'), ...parts(icon('x')))),
      ...(list.clear ? [commandButton(cmd('open'), list.clear.args, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', 'clear-filters'), label: 'Clear all filters', title: 'Take every filter off' }, words(list.clear.label))] : []))] : []),
    ...(list.notice ? [el('div', 'fx-panes__note', { role: 'status', 'data-axf-target': at('part', 'notice') }, words(list.notice, 'fx-panes__notesay fx-text fx-text--sm'),
      ...(list.retry && cmd(list.retry.command) ? [commandButton(cmd(list.retry.command), list.retry.args ?? {}, 'fx-btn fx-btn--sm', { address: at('button', 'store-retry'), label: list.retry.label, title: list.retry.title ?? list.retry.label }, words(list.retry.label))] : []))] : []),
    ...(ticks ? [bulk()] : []),
    el('div', 'fx-panes__body', {}, ...topIn, waitList || list.rows?.length ? rows : emptyBlock()));

  // ---- the opened rule, top to bottom: its name, state and switch; what it says; why; a good and a bad example; how
  // to fix it; what a build reads; its checks and how each did last; the builds that passed or broke it; who changed
  // what and when. Two versions side by side sit right under its name. Edited in place, the same parts are fields,
  // what a build will read follows the typing, and Save and Cancel stay under the part, always in sight.
  // axf-asset: page:rules.rule
  const D = waitDetail ? null : screen.rule ?? null;
  const E = D?.edit ?? null;
  // the new rule's form, where an opened rule would be (and, with it, a file being looked at before it is brought in)
  const A = waitDetail ? null : screen.adding ?? null;
  const NEW_FORM = 'new';
  if (editTyping?.app === app && !(E && editTyping.id === rule?.id) && !(A && editTyping.id === NEW_FORM)) editTyping = null;
  /** What a field shows: what is being typed wins over what the shell last heard, until the shell's answer is about something else. */
  const typedValue = (id, field, server) => {
    const t = editTyping?.app === app && editTyping.id === id ? editTyping : null;
    if (!t || !(field in t.values)) return server;
    if (t.waiting || t.flying || t.sent[field] === server || t.values[field] === server) return t.values[field];
    delete t.values[field];
    return server;
  };
  /** One side of a part that differs: the left side shows what went, the right side what is new; what stayed is plain on both. */
  const diffCell = (f, side) => {
    const node = el('div', 'fx-panes__cmpcell', { 'data-side': side });
    if (!f.parts) { node.append(f[side] ? el(side === 'a' ? 'del' : 'ins', `fx-diff fx-diff--${side === 'a' ? 'gone' : 'new'}`, {}, f[side]) : el('span', 'fx-panes__none', {}, 'Nothing')); return node; }
    const mine = f.parts.filter((x) => x.t === 'same' || x.t === (side === 'a' ? 'gone' : 'new'));
    if (!mine.some((x) => x.text.trim())) { node.append(el('span', 'fx-panes__none', {}, 'Nothing')); return node; }
    for (const x of mine) node.append(x.t === 'same' ? x.text : el(x.t === 'gone' ? 'del' : 'ins', `fx-diff fx-diff--${x.t}`, {}, x.text));
    return node;
  };
  const whenFull = (t) => { const d = new Date(t); return !t || Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };
  const time = (t) => (whenFull(t) ? el('time', 'fx-panes__when', { datetime: t }, whenFull(t)) : null);
  // a press that asks first (`confirm`): the first press says what it does and arms it, the second sends it
  const pressButton = (it, address, className, o = {}) => {
    const command = cmd(it.command);
    const waiting = armed === address;
    const text = o.text ?? it.label;
    const b = el('button', `${className}${waiting ? ' is-active' : ''}`, { type: 'button', 'data-axf-target': address, 'data-axf-command': command?.id, 'aria-pressed': it.confirm ? String(waiting) : undefined, 'aria-label': waiting ? `${it.label}: press again` : it.label, title: waiting ? 'Press again to go ahead' : o.title ?? it.label }, words(waiting ? `${text}: press again` : text));
    b.disabled = !command || Boolean(it.disabled);
    if (command) b.addEventListener('click', (e) => { e.stopPropagation(); if (o.focus) focusNext = o.focus; pressItem({ address, command: command.id, args: it.args ?? {}, confirm: it.confirm, say: o.say !== false }); });
    return b;
  };
  const sec = (id, label, ...nodes) => el('section', 'fx-panes__sec', { 'aria-label': label, 'data-axf-target': at('part', `rule-${id}`), 'data-part': id }, el('h4', 'fx-panes__sechead', {}, label), ...nodes.filter(Boolean));
  const prose = (text) => el('p', 'fx-panes__prose fx-text', {}, marked(text, marks, ''));
  const none = (text) => el('p', 'fx-panes__none', {}, text);
  const result = (key, label) => el('span', 'fx-panes__res', { 'data-result': key ?? 'none' }, label);
  const build = (x, address) => {
    if (!x.build) return null;
    if (!x.url) return words(`Build ${x.build}`, 'fx-panes__build');
    const a = el('a', 'fx-link fx-panes__build', { href: x.url, target: '_blank', rel: 'noopener noreferrer', 'data-axf-target': address, title: `Open build ${x.build}` }, `Build ${x.build}`);
    a.addEventListener('click', (e) => e.stopPropagation());
    return a;
  };
  // a long list shows its first few; "Show all" unfolds it (until the page goes)
  const folded = (key, items, draw, label) => {
    const max = 6;
    const open = unfoldedLists.has(`${app}/${key}`) || items.length <= max;
    const list = el('ol', 'fx-panes__events', { 'aria-label': label }, ...(open ? items : items.slice(0, max)).map(draw));
    if (items.length <= max) return [list];
    const b = el('button', 'fx-btn fx-btn--ghost fx-btn--sm', { type: 'button', 'data-axf-target': at('button', `rule-${key}-all`), 'aria-expanded': String(open) }, words(open ? 'Show fewer' : `Show all ${items.length}`));
    b.addEventListener('click', (e) => { e.stopPropagation(); if (open) unfoldedLists.delete(`${app}/${key}`); else unfoldedLists.add(`${app}/${key}`); paint(); });
    return [list, b];
  };

  // ---- a change that waits for his answer: what it is, what it would have stopped (each build with its link) or what
  // is no longer protected, then yes and no. Escape is no. Beside the rule it is about, else over the list.
  const Q = screen.question ?? null;
  // a build a rule on Watch would have stopped: the build (a link where it gave one) and when; under it the check and what it said
  const caughtRow = (x, address, named) => el('li', 'fx-panes__event', {},
    el('span', 'fx-panes__eventmain', {}, ...parts(named && x.number ? words(`Rule ${x.number}:`, 'fx-text') : null, build(x, address) ?? words('A build that gave no name', 'fx-panes__build'))),
    el('span', 'fx-panes__eventmeta', {}, ...parts(time(x.at))),
    ...(x.check || x.note ? [el('span', 'fx-panes__eventnote', {}, ...parts(x.check ? el('code', 'fx-panes__check', {}, x.check) : null, x.check && x.note ? ' ' : null, x.note || null))] : []));
  const askBlock = () => {
    const keep = pressButton(Q.keep, at('button', 'ask-keep'), 'fx-btn', { say: false, title: `${Q.keep.label} (Escape)` });
    const go = pressButton(Q.go, at('button', 'ask-go'), Q.tone === 'danger' ? 'fx-btn fx-btn--danger' : 'fx-btn fx-btn--primary');
    const several = (Q.ids?.length ?? 1) > 1;
    const node = el('section', 'fx-panes__ask', { role: 'group', 'aria-label': Q.title, 'data-tone': Q.tone, 'data-kind': Q.kind, 'data-axf-target': at('part', 'ask') },
      el('div', 'fx-panes__asksay', { role: 'alert' },
        el('strong', 'fx-panes__asktitle fx-text', {}, Q.title), ...(Q.id && Q.where !== 'rule' && Q.name ? [words(Q.name, 'fx-panes__askname fx-text')] : []),
        el('p', 'fx-panes__askwords fx-text', {}, Q.words)),
      ...(several && Q.protects?.length ? [el('ul', 'fx-panes__events', { 'aria-label': 'What is no longer protected' }, ...Q.protects.map((x) => el('li', 'fx-panes__event', {},
        el('span', 'fx-panes__eventmain', {}, words(`Rule ${x.number}, ${x.title}`, 'fx-text')), el('span', 'fx-panes__eventnote', {}, `Protects ${x.protects}.`))))] : []),
      ...(Q.caught?.length ? folded('ask-caught', Q.caught, (x) => caughtRow(x, at('link', `ask-build-${Q.caught.indexOf(x)}`), several), 'Builds it would have stopped, newest first') : []),
      el('div', 'fx-panes__askacts', {}, keep, go));
    node.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); keep.click(); } });
    // a question that just came up takes the keyboard, on its safe answer
    const key = `${app}/${Q.kind}/${Q.ids?.join(',')}`;
    if (askedFor !== key) { askedFor = key; focusNext = at('button', 'ask-keep'); }
    return node;
  };
  if (!Q && askedFor.startsWith(`${app}/`)) askedFor = '';
  if (Q && Q.where !== 'rule') listPart.querySelector(':scope > .fx-panes__body')?.before(askBlock());

  // ---- its name, state and switch: the state it is in as a word with its colour, since when and by whom, Undo right
  // after a change, the switch; then the three states, each with its word, its colour and a short line on what it
  // does (one tap puts the rule there); on Watch, what it would have stopped in the last builds, each with its link
  const stateLine = () => {
    const S0 = D.state;
    const upper = (t) => (t ? `${t[0].toUpperCase()}${t.slice(1)}` : '');
    const press = (id, args) => (e) => { e.stopPropagation(); void run(id, args, false, true); };
    const pick = el('div', 'fx-panes__states', { role: 'radiogroup', 'aria-label': 'State', 'data-axf-target': at('part', 'rule-state') },
      ...S0.options.map((o) => {
        const address = at('button', `rule-state-${o.id}`);
        const command = cmd(o.command);
        const b = el('button', `fx-panes__stateopt${o.on ? ' is-on' : ''}`, { type: 'button', role: 'radio', 'aria-checked': String(Boolean(o.on)), 'data-state': o.id, 'data-axf-target': address, 'data-axf-command': command?.id,
          'aria-label': `${o.label}: ${o.does}${o.on ? '. It is in this state now' : ''}${o.asks ? `. ${o.asks}` : ''}`, title: o.on ? `It is ${o.label} now` : o.asks ?? `${o.label}: ${o.does}` },
          el('span', 'fx-panes__state fx-panes__state--word', { 'data-state': o.id }, o.label), el('span', 'fx-panes__does', {}, `${upper(o.does)}.`));
        // the state it is in stays readable (not greyed): it is only not a press
        if (o.on) b.setAttribute('aria-disabled', 'true');
        else if (!command || o.disabled) b.disabled = true;
        else b.addEventListener('click', press(command.id, o.args));
        return b;
      }));
    const since = whenFull(S0.since?.at) ? el('span', 'fx-panes__since', {}, 'since ', time(S0.since.at), S0.since.by ? `, by ${S0.since.by}` : '') : null;
    const undo = S0.undo && cmd(S0.undo.command) ? (() => {
      const b = el('button', 'fx-btn fx-btn--sm', { type: 'button', 'data-axf-target': at('button', 'rule-state-undo'), 'data-axf-command': cmd(S0.undo.command).id, title: S0.undo.label, 'aria-label': S0.undo.label }, words('Undo'));
      b.addEventListener('click', press(cmd(S0.undo.command).id, S0.undo.args ?? {}));
      return b;
    })() : null;
    const W = S0.watching;
    return el('div', 'fx-panes__statepart', {},
      el('div', 'fx-panes__stateline', {},
        el('span', 'fx-panes__state fx-panes__state--word', { 'data-state': S0.value, role: 'status' }, S0.label), ...parts(since, undo),
        el('span', 'fx-panes__statepick', {}, rowSwitch({ ...rule, toggle: D.toggle }, at('switch', 'rule-on')))),
      pick,
      ...(Q && Q.where === 'rule' ? [askBlock()] : W ? [el('div', 'fx-panes__watching', { 'data-axf-target': at('part', 'rule-watching') },
        el('p', 'fx-panes__docmeta', { role: 'status' }, W.words),
        ...(W.caught.length ? folded('watch-caught', W.caught, (x) => caughtRow(x, at('link', `rule-watch-build-${W.caught.indexOf(x)}`), false), 'Builds it would have stopped, newest first') : []))] : []));
  };
  const docHead = () => el('header', 'fx-panes__dochead', {},
    el('div', 'fx-panes__docname', {},
      el('h3', 'fx-heading fx-heading--2', {}, marked(rule.title, marks, '')),
      ...(D.canEdit && cmd('edit') ? [(() => {
        const b = commandButton(cmd('edit'), { id: rule.id }, 'fx-btn fx-btn--sm', { address: at('button', 'rule-edit'), label: `Edit rule ${rule.number}`, title: 'Edit this rule here' }, words(D.draftWaiting ? 'Edit (changes not saved)' : 'Edit'));
        b.addEventListener('click', () => { focusNext = at('field', 'edit-text'); }, true);
        return b;
      })()] : [])),
    el('p', 'fx-panes__docmeta', {}, [`Applies to ${rule.applies}`, rule.checkedLabel, rule.kind === 'gate' ? 'Gate' : null, rule.owner === 'framework' ? null : `Owner: ${rule.owner}`, rule.differs ? 'Changed from its default' : null].filter(Boolean).join(' · ')),
    stateLine());

  // ---- two versions side by side, the differences marked; the older one can be restored from here
  const compareBlock = () => {
    const C = D.compare;
    const pick = (side, label) => {
      const select = el('select', 'fx-input fx-input--sm fx-field__input', { 'aria-label': label, 'data-axf-target': at('field', `compare-${side}`), 'data-axf-command': cmd('compare')?.id });
      for (const v of C.versions) { const o = el('option', '', { value: String(v.v) }, v.label); o.selected = v.v === C[side].v; select.append(o); }
      select.disabled = !cmd('compare');
      select.addEventListener('click', (e) => e.stopPropagation());
      select.addEventListener('change', (e) => { e.stopPropagation(); void run(cmd('compare').id, { ...C.pick.args, a: side === 'a' ? Number(select.value) : C.a.v, b: side === 'b' ? Number(select.value) : C.b.v }); });
      return select;
    };
    return el('section', 'fx-panes__cmp', { 'aria-label': 'Two versions side by side', 'data-axf-target': at('part', 'rule-compare') },
      el('div', 'fx-panes__cmphead', {}, el('h4', 'fx-panes__sechead', {}, 'Two versions side by side'),
        el('div', 'fx-panes__tools', { role: 'toolbar', 'aria-label': 'Comparison', 'data-axf-toolbar': `${app}-comparison` },
          ...C.restore.map((r0) => pressButton(r0, at('button', `compare-restore-${r0.v}`), 'fx-btn fx-btn--sm')),
          commandButton(cmd('compare.close'), {}, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', 'compare-close'), title: 'Close the comparison' }, words('Close')))),
      el('p', 'fx-panes__docmeta', { role: 'status' }, C.words),
      el('div', 'fx-panes__cmpgrid', {},
        el('div', 'fx-panes__cmpside', {}, words('Older', 'fx-panes__label'), pick('a', 'The older version')),
        el('div', 'fx-panes__cmpside', {}, words('Newer', 'fx-panes__label'), pick('b', 'The newer version')),
        ...C.fields.flatMap((f) => [el('h5', 'fx-panes__cmplabel', {}, f.label), diffCell(f, 'a'), diffCell(f, 'b')])),
      ...(C.fields.length && C.same > 0 ? [el('p', 'fx-panes__none', {}, 'Everything else is the same in both.')] : []));
  };

  // ---- reading it
  const reading = () => {
    const part = (id) => D.sections.find((x) => x.id === id);
    const text = (id) => { const p0 = part(id); return sec(id, p0.label, p0.text ? prose(p0.text) : none(p0.empty)); };
    const T1 = D.timeline;
    return [
      ...(D.warnings?.length ? [el('ul', 'fx-panes__warn', { 'aria-label': 'Warnings' }, ...D.warnings.map((w0) => el('li', 'fx-text fx-text--sm', {}, `Careful: ${w0.words}.`)))] : []),
      text('text'), text('why'),
      el('div', 'fx-panes__pair', {}, text('good'), text('bad')),
      text('fix'),
      sec('reads', 'What a build reads', el('p', 'fx-panes__reads', {}, D.reads), el('p', 'fx-panes__none', {}, D.readsNote)),
      sec('checks', 'Checks', D.checks.length
        ? el('ul', 'fx-panes__events', {}, ...D.checks.map((c, i) => el('li', 'fx-panes__event', {},
          el('span', 'fx-panes__eventmain', {}, el('code', 'fx-panes__check', {}, c.id), result(c.last, c.lastLabel)),
          el('span', 'fx-panes__eventmeta', {}, ...parts(build(c, at('link', `rule-check-${i}`)), time(c.at))))))
        : none(D.checksNote)),
      sec('builds', 'Builds', ...(T1.items.length ? [
        el('p', 'fx-panes__docmeta', {}, `${T1.words}${T1.total > T1.items.length ? ` The last ${T1.items.length} are listed.` : ''}`),
        ...folded('builds', T1.items, (x) => el('li', 'fx-panes__event', {},
          el('span', 'fx-panes__eventmain', {}, result(x.result, x.label), ...parts(build(x, at('link', `rule-build-${x.n}`)))),
          el('span', 'fx-panes__eventmeta', {}, ...parts(x.check ? el('code', 'fx-panes__check', {}, x.check) : null, time(x.at))),
          ...(x.note ? [el('span', 'fx-panes__eventnote', {}, x.note)] : [])), 'Builds, newest first'),
      ] : [none(T1.empty)])),
      sec('changes', 'Who changed what', ...(!D.changes.length ? [none(D.changesEmpty)] : folded('changes', D.changes, (v) => el('li', 'fx-panes__event', { 'aria-current': v.current ? 'true' : undefined },
        el('span', 'fx-panes__eventmain', {}, words(v.words, 'fx-text'), ...(v.current ? [words('Now', 'fx-panes__now')] : [])),
        el('span', 'fx-panes__eventmeta', {}, words(`Version ${v.v}`, 'fx-panes__when'), ...parts(time(v.at))),
        ...(v.compare || v.compareNow || v.restore ? [el('span', 'fx-panes__eventacts', {},
          ...(v.compare ? [commandButton(cmd(v.compare.command), v.compare.args, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', `version-${v.v}-compare`), label: v.compare.label, title: v.compare.label }, words('What changed'))] : []),
          ...(v.compareNow ? [commandButton(cmd(v.compareNow.command), v.compareNow.args, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', `version-${v.v}-compare-now`), label: v.compareNow.label, title: v.compareNow.label }, words('Compare with now'))] : []),
          ...(v.restore ? [pressButton(v.restore, at('button', `version-${v.v}-restore`), 'fx-btn fx-btn--ghost fx-btn--sm', { text: 'Restore' })] : []))] : [])), 'Versions, newest first'))),
    ];
  };

  // ---- editing it in place
  let saveButton = null;
  const editing = () => {
    const values = Object.fromEntries(['title', 'text', 'why', 'good', 'bad', 'fix'].map((k) => [k, typedValue(rule.id, k, E.fields[k] ?? '')]));
    // what a build will read follows the typing at once (the shell says the same a moment later)
    const readsOf = () => `${values.title.trim()}: ${values.text}`;
    const preview = el('p', 'fx-panes__reads', { 'aria-live': 'polite' }, readsOf());
    const field = (id, label, hint, o = {}) => {
      const fid = `axf-rule-${app}-${id}`;
      const common = { id: fid, 'data-axf-target': at('field', `edit-${id}`), 'data-axf-command': cmd('edit.type')?.id, 'aria-describedby': `${fid}-hint`, maxlength: String(o.max), autocomplete: 'off' };
      const input = o.single ? el('input', 'fx-input fx-field__input', { ...common, type: 'text', value: values[id] }) : el('textarea', 'fx-input fx-field__input fx-panes__area', { ...common, rows: String(o.lines ?? 3) });
      if (!o.single) input.value = values[id];
      input.disabled = !cmd('edit.type');
      input.addEventListener('click', (e) => e.stopPropagation());
      input.addEventListener('input', () => {
        values[id] = input.value;
        typeEdit(app, rule.id, id, input.value);
        if (id === 'title' || id === 'text') preview.textContent = readsOf();
        if (saveButton) saveButton.disabled = !cmd('edit.save') || !values.title.trim() || !values.text.trim();
      });
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveButton?.click(); }
        if (e.key === 'Escape') { e.preventDefault(); document.querySelector(`[data-axf-screen="${app}"] [data-axf-edit-cancel]`)?.click(); }
      });
      return el('div', 'fx-field', {}, el('label', 'fx-field__label', { for: fid }, label), input, el('p', 'fx-field__hint', { id: `${fid}-hint` }, hint));
    };
    const part = (id) => { const p0 = D.sections.find((x) => x.id === id); return field(id, p0.label, p0.hint, { lines: p0.lines, max: E.limits.text }); };
    return [
      ...(E.stale ? [el('p', 'fx-panes__warn fx-text fx-text--sm', { role: 'status' }, E.stale)] : []),
      el('div', 'fx-panes__editmain', {},
        el('div', 'fx-panes__editfields', {}, field('title', 'Name', 'Short, and said the same way everywhere.', { single: true, max: E.limits.title }), part('text')),
        el('aside', 'fx-panes__preview', { 'aria-label': 'What a build will read', 'data-axf-target': at('part', 'rule-preview') },
          el('h4', 'fx-panes__sechead', {}, 'What a build will read'), preview, el('p', 'fx-panes__none', {}, D.readsNote))),
      el('div', 'fx-field', { role: 'group', 'aria-label': 'Applies to' }, el('span', 'fx-field__label', {}, 'Applies to'),
        el('div', 'fx-panes__scopes', {}, ...E.scopes.map((sc) => commandButton(cmd(sc.command), sc.args, `fx-chip${sc.on ? ' is-on' : ''}`, { address: at('chip', `edit-scope-${sc.id}`), label: `${sc.label}${sc.on ? ', on' : ''}`, title: sc.on ? `Take ${sc.label.toLowerCase()} off` : `Add ${sc.label.toLowerCase()}`, pressed: Boolean(sc.on) }, words(sc.label, 'fx-panes__chiptext'))))),
      part('why'),
      el('div', 'fx-panes__pair', {}, part('good'), part('bad')),
      part('fix'),
    ];
  };
  // Save and Cancel, always in sight under the part; asked to go somewhere else with changes not saved, the question is here
  const editBar = () => {
    const Lv = E.leaving;
    const say = Lv ? Lv.words : E.problems[0] ?? E.words;
    const buttons = Lv
      ? [pressButton(Lv.stay, at('button', 'edit-stay'), 'fx-btn fx-btn--ghost', { say: false }), pressButton(Lv.discard, at('button', 'edit-discard'), 'fx-btn'), pressButton(Lv.save, at('button', 'edit-save'), 'fx-btn fx-btn--primary')]
      : [pressButton(E.cancel, at('button', 'edit-cancel'), 'fx-btn', { focus: at('button', 'rule-edit'), title: 'Stop editing (Escape)' }), pressButton(E.save, at('button', 'edit-save'), 'fx-btn fx-btn--primary', { focus: at('button', 'rule-edit'), title: 'Save the changes (Ctrl + Enter)' })];
    // Escape in a field is the first of them: Cancel, or Keep editing
    buttons[0].setAttribute('data-axf-edit-cancel', '');
    saveButton = buttons[buttons.length - 1];
    // a key typed since the shell last answered may already have made it worth saving
    if (!Lv && editTyping?.app === app && (editTyping.waiting || editTyping.flying)) saveButton.disabled = !cmd('edit.save');
    return el('div', 'fx-panes__editbar', { role: 'toolbar', 'aria-label': 'Save or cancel', 'data-axf-toolbar': `${app}-rule-edit`, 'data-axf-target': at('part', 'rule-edit-bar'), 'data-leaving': Lv ? '' : undefined },
      el('span', 'fx-panes__editsay fx-text fx-text--sm', { role: Lv ? 'alert' : 'status', 'data-problem': !Lv && E.problems.length ? '' : undefined }, say),
      el('span', 'fx-panes__editacts', {}, ...buttons));
  };

  // ---- adding a rule: one short form (its name, what it says, why, what it applies to, the state it starts in), what
  // a build will read beside it as it is typed, and under it what it runs into (a rule that says the same or the
  // opposite, a parked plan that goes against it), each with its link. Save and Discard stay under the part. Import
  // and Export are in its tools; a picked file is shown here first: what it would add and change, then yes or no.
  // axf-asset: page:rules.new
  const addForm = () => {
    const values = Object.fromEntries(A.parts.map((p0) => [p0.id, typedValue(NEW_FORM, p0.id, A.fields[p0.id] ?? '')]));
    const readsOf = () => `${values.title.trim()}: ${values.text}`;
    const preview = el('p', 'fx-panes__reads', { 'aria-live': 'polite' }, readsOf());
    const field = (p0) => {
      const fid = `axf-rule-${app}-new-${p0.id}`;
      const common = { id: fid, 'data-axf-target': at('field', `new-${p0.id}`), 'data-axf-command': cmd(A.type.command)?.id, 'aria-describedby': `${fid}-hint`, maxlength: String(p0.max), autocomplete: 'off' };
      const input = p0.lines === 1 ? el('input', 'fx-input fx-field__input', { ...common, type: 'text', value: values[p0.id] }) : el('textarea', 'fx-input fx-field__input fx-panes__area', { ...common, rows: String(p0.lines) });
      if (p0.lines !== 1) input.value = values[p0.id];
      input.disabled = !cmd(A.type.command);
      input.addEventListener('click', (e) => e.stopPropagation());
      input.addEventListener('input', () => {
        values[p0.id] = input.value;
        typeEdit(app, NEW_FORM, p0.id, input.value, A.type.command);
        if (p0.id === 'title' || p0.id === 'text') preview.textContent = readsOf();
        if (saveButton) saveButton.disabled = !cmd(A.save.command) || !values.title.trim() || !values.text.trim();
      });
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveButton?.click(); }
      });
      return el('div', 'fx-field', {}, el('label', 'fx-field__label', { for: fid }, p0.label), input, el('p', 'fx-field__hint', { id: `${fid}-hint` }, p0.hint));
    };
    const byId = (id) => A.parts.find((p0) => p0.id === id);
    const upper = (t) => (t ? `${t[0].toUpperCase()}${t.slice(1)}` : '');
    // the state it starts in: the three states as in an opened rule, each with its word, its colour and what it does
    const starts = el('div', 'fx-panes__states', { role: 'radiogroup', 'aria-label': 'It starts', 'data-axf-target': at('part', 'new-state') },
      ...A.states.map((o) => {
        const command = cmd(o.command);
        const b = el('button', `fx-panes__stateopt${o.on ? ' is-on' : ''}`, { type: 'button', role: 'radio', 'aria-checked': String(Boolean(o.on)), 'data-state': o.id, 'data-axf-target': at('button', `new-state-${o.id}`), 'data-axf-command': command?.id,
          'aria-label': `${o.label}: ${o.does}${o.on ? '. It starts in this state' : ''}`, title: o.on ? `It starts ${o.label}` : `Start it ${o.label}: ${o.does}` },
          el('span', 'fx-panes__state fx-panes__state--word', { 'data-state': o.id }, o.label), el('span', 'fx-panes__does', {}, `${upper(o.does)}.`));
        if (o.on) b.setAttribute('aria-disabled', 'true');
        else if (!command) b.disabled = true;
        else b.addEventListener('click', (e) => { e.stopPropagation(); focusNext = at('button', `new-state-${o.id}`); void run(command.id, o.args); });
        return b;
      }));
    // what it runs into, as it is typed: the words, what the other one says, and the press (or link) that opens it
    const warning = (w0) => el('li', 'fx-panes__event', { 'data-kind': w0.kind },
      el('span', 'fx-panes__eventmain', {}, words(w0.words, 'fx-text fx-text--strong')),
      ...(w0.detail ? [el('span', 'fx-panes__eventnote', {}, w0.detail)] : []),
      ...(w0.link ? [el('span', 'fx-panes__eventacts', {}, w0.link.url
        ? (() => { const a = el('a', 'fx-link fx-text fx-text--sm', { href: w0.link.url, target: '_blank', rel: 'noopener noreferrer', 'data-axf-target': at('link', `new-warning-${w0.id}`), title: w0.link.label }, 'Open the plan'); a.addEventListener('click', (e) => e.stopPropagation()); return a; })()
        : commandButton(cmd(w0.link.command), w0.link.args, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', `new-warning-${w0.id}`), label: w0.link.label, title: `${w0.link.label}. What you typed is kept` }, words(w0.link.label)))] : []));
    return [
      el('header', 'fx-panes__dochead', {}, el('p', 'fx-panes__docmeta', {}, A.spoken ? 'This is what was heard. Change anything, then save it. Nothing changes for a build until it is saved.' : 'Nothing changes for a build until it is saved.')),
      el('div', 'fx-panes__editmain', {},
        el('div', 'fx-panes__editfields', {}, field(byId('title')), field(byId('text'))),
        el('aside', 'fx-panes__preview', { 'aria-label': 'What a build will read', 'data-axf-target': at('part', 'new-preview') },
          el('h4', 'fx-panes__sechead', {}, 'What a build will read'), preview, el('p', 'fx-panes__none', {}, A.readsNote))),
      field(byId('why')),
      el('div', 'fx-field', { role: 'group', 'aria-label': 'Applies to' }, el('span', 'fx-field__label', {}, 'Applies to'),
        el('div', 'fx-panes__scopes', {}, ...A.scopes.map((sc) => {
          const b = commandButton(cmd(sc.command), sc.args, `fx-chip${sc.on ? ' is-on' : ''}`, { address: at('chip', `new-scope-${sc.id}`), label: `${sc.label}${sc.on ? ', on' : ''}`, title: sc.on ? `Take ${sc.label.toLowerCase()} off` : `Add ${sc.label.toLowerCase()}`, pressed: Boolean(sc.on) }, words(sc.label, 'fx-panes__chiptext'));
          b.addEventListener('click', () => { focusNext = at('chip', `new-scope-${sc.id}`); }, true);
          return b;
        }))),
      el('div', 'fx-field', {}, el('span', 'fx-field__label', {}, 'It starts'), starts),
      sec('new-warnings', 'Before you save', ...(A.warnings.length
        ? [el('ul', 'fx-panes__warn fx-panes__events', { 'aria-label': 'What it runs into', 'aria-live': 'polite' }, ...A.warnings.map(warning)), none(A.warningsNote)]
        : [el('p', 'fx-panes__none', { role: 'status' }, A.warningsNote)])),
      none(A.later),
    ];
  };
  const addBar = () => {
    const typedNow = editTyping?.app === app && editTyping.id === NEW_FORM && (editTyping.waiting || editTyping.flying);
    const cancel = pressButton(A.cancel, at('button', 'new-discard'), 'fx-btn', { say: Boolean(A.cancel.confirm), focus: at('button', 'new-rule') });
    saveButton = pressButton(A.save, at('button', 'new-save'), 'fx-btn fx-btn--primary', { title: 'Save the rule (Ctrl + Enter)' });
    // a key typed since the shell last answered may already have made it worth saving
    if (typedNow) saveButton.disabled = !cmd(A.save.command);
    return el('div', 'fx-panes__editbar', { role: 'toolbar', 'aria-label': 'Save or discard the new rule', 'data-axf-toolbar': `${app}-new-rule`, 'data-axf-target': at('part', 'new-bar') },
      el('span', 'fx-panes__editsay fx-text fx-text--sm', { role: 'status', 'data-problem': A.typed && A.problems.length ? '' : undefined }, A.words),
      el('span', 'fx-panes__editacts', {}, cancel, saveButton));
  };
  // a file being looked at: what is wrong with it, the rules it would add, the rules it would change (now beside what
  // the file says, the differences marked); nothing is brought in before the yes under it
  const importLook = (I) => [
    el('header', 'fx-panes__dochead', {}, el('h3', 'fx-heading fx-heading--2', {}, I.name), el('p', 'fx-panes__docmeta', { role: 'status' }, I.words)),
    ...(I.problems.length ? [sec('import-problems', 'What is wrong with it', el('ul', 'fx-panes__warn', { 'aria-label': 'What is wrong with this file' }, ...I.problems.slice(0, 20).map((x) => el('li', 'fx-text fx-text--sm', {}, x))),
      ...(I.problems.length > 20 ? [none(`And ${I.problems.length - 20} more.`)] : []), none('Pick a file that Export made, or put these right in the file and pick it again.'))] : []),
    ...(I.add.length ? [sec('import-add', `New: ${I.add.length}`, ...folded('import-add', I.add, (x) => el('li', 'fx-panes__event', {},
      el('span', 'fx-panes__eventmain', {}, words(x.title, 'fx-text fx-text--strong')),
      el('span', 'fx-panes__eventmeta', {}, words(`${x.stateLabel} · ${x.applies}`, 'fx-panes__when')),
      el('span', 'fx-panes__eventnote', {}, x.text)), 'Rules it would add'))] : []),
    ...(I.change.length ? [sec('import-change', `Changed: ${I.change.length}`, ...folded('import-change', I.change, (c) => el('li', 'fx-panes__event', {},
      el('span', 'fx-panes__eventmain', {}, words(c.number ? `Rule ${c.number}, ${c.title}` : c.title, 'fx-text fx-text--strong')),
      el('span', 'fx-panes__eventmeta', {}, words(c.what, 'fx-panes__when')),
      el('div', 'fx-panes__eventnote fx-panes__cmpgrid', {},
        el('div', 'fx-panes__cmpside', {}, words('Now', 'fx-panes__label')), el('div', 'fx-panes__cmpside', {}, words('In the file', 'fx-panes__label')),
        ...c.fields.flatMap((f) => [el('h5', 'fx-panes__cmplabel', {}, f.label), diffCell(f, 'a'), diffCell(f, 'b')])),
      ...(c.link ? [el('span', 'fx-panes__eventacts', {}, commandButton(cmd(c.link.command), c.link.args, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', `import-open-${c.id}`), label: c.link.label, title: `${c.link.label}. The file stays picked` }, words(c.link.label)))] : [])), 'Rules it would change'))] : []),
    ...(I.same && (I.add.length || I.change.length) ? [none(`${I.same} ${I.same === 1 ? 'rule is' : 'rules are'} the same in the file and here.`)] : []),
  ];
  const importBar = (I) => el('div', 'fx-panes__editbar', { role: 'toolbar', 'aria-label': 'Bring the file in, or not', 'data-axf-toolbar': `${app}-import`, 'data-axf-target': at('part', 'import-bar') },
    el('span', 'fx-panes__editsay fx-text fx-text--sm', { 'data-problem': I.problems.length ? '' : undefined }, I.problems.length ? 'This file cannot be brought in.' : I.apply.disabled ? 'Nothing would change.' : 'Nothing has changed yet.'),
    el('span', 'fx-panes__editacts', {},
      pressButton(I.cancel, at('button', 'import-cancel'), 'fx-btn', { say: false }),
      pressButton(I.apply, at('button', 'import-apply'), 'fx-btn fx-btn--primary')));
  const fileTool = (action, id, title, press) => {
    const command = cmd(action.command);
    const b = el('button', 'fx-btn fx-btn--ghost fx-btn--sm', { type: 'button', 'data-axf-target': at('button', id), 'data-axf-command': command?.id, title, 'aria-label': title }, words(action.label));
    b.disabled = !command;
    if (command) b.addEventListener('click', (e) => { e.stopPropagation(); press({ ...action, command: command.id }); });
    return b;
  };
  const addPart = () => {
    const I = A.importing;
    const title = I ? 'Import rules' : 'New rule';
    const node = part('detail', title, L.mode === 'columns' ? L.detail.width : 0,
      head(title, 'h2', tools('New rule tools',
        fileTool(A.file.import, 'import', 'Import rules from a file: you are shown what it would change first', pickFile),
        fileTool(A.file.export, 'export', 'Export every rule as a file', (a) => { void saveFile(a); }),
        L.mode === 'pages' ? null : (L.list.shown ? null : tool('layout.unfold', { part: 'list' }, null, 'Bring the list back', { address: 'unfold-list', text: 'Show list' })),
        L.mode === 'pages' ? null : tool('layout.fold', { part: 'rule' }, null, 'Fold the new rule away', { address: 'fold-rule', text: 'Fold' }),
        L.mode === 'pages' ? null : tool('back', {}, 'x', I ? 'Close' : 'Close the new rule: what is typed is kept'))),
      el('div', 'fx-panes__body', {}, el('article', 'fx-panes__doc is-editing', { 'data-axf-asset': 'page:rules.new', 'data-new': I ? 'import' : 'form' }, ...(I ? importLook(I) : addForm()))),
      I ? importBar(I) : addBar());
    node.setAttribute('data-axf-item', I ? 'import' : 'new');
    return node;
  };

  const stepButton = (st, id, text) => (cmd('show') ? (() => {
    const b = commandButton(st ? cmd('show') : null, st?.args ?? {}, 'fx-btn fx-btn--ghost fx-btn--sm', { address: at('button', `rule-${id}`), label: st?.label ?? `No ${id} rule in this list`, title: st?.label ?? `No ${id} rule in this list` }, words(text));
    return b;
  })() : null);
  // a rule on its way: its part where it will be and as wide as it will be, its name, states and parts as grey shapes
  const loadingDetail = () => {
    const node = part('detail', 'Rule, loading', L.mode === 'columns' ? L.detail.width : 0,
      head('Rule', 'h2', tools('Rule tools', L.mode === 'pages' ? null : tool('back', {}, 'x', 'Close the rule'))),
      el('div', 'fx-panes__body', { 'aria-busy': 'true' }, el('article', 'fx-panes__doc is-loading', { 'data-axf-asset': 'page:rules.rule', 'data-axf-target': at('part', 'rule-loading') },
        el('p', 'fx-panes__docmeta', { role: 'status' }, 'Opening the rule.'),
        el('header', 'fx-panes__dochead', {}, skel(5, 'title'), skel(3)),
        el('div', 'fx-panes__states', { 'aria-hidden': 'true' }, skel(6, 'block'), skel(6, 'block'), skel(6, 'block')),
        ...[[6, 6, 4], [6, 3], [5, 2], [6, 5, 3]].map((ws) => el('div', 'fx-panes__skelsec', { 'aria-hidden': 'true' }, skel(1), ...ws.map((n) => skel(n)))))));
    node.setAttribute('data-axf-item', 'loading');
    return node;
  };
  const detailPart = () => {
    if (waitDetail) return loadingDetail();
    if (A) return addPart();
    const node = part('detail', rule ? `Rule ${rule.number}` : 'Rule', L.mode === 'columns' ? L.detail.width : 0,
      head(rule ? `Rule ${rule.number}${D.step?.of > 1 ? ` · ${D.step.words}` : ''}` : 'Rule', 'h2', tools('Rule tools',
        rule ? stepButton(D.step?.previous, 'previous', 'Previous') : null,
        rule ? stepButton(D.step?.next, 'next', 'Next') : null,
        L.mode === 'pages' ? null : (L.list.shown ? null : tool('layout.unfold', { part: 'list' }, null, 'Bring the list back', { address: 'unfold-list', text: 'Show list' })),
        L.mode === 'pages' ? null : tool('layout.fold', { part: 'rule' }, null, 'Fold the opened rule away', { address: 'fold-rule', text: 'Fold' }),
        L.mode === 'pages' ? null : tool('back', {}, 'x', 'Close the rule'))),
      el('div', 'fx-panes__body', {}, rule ? el('article', `fx-panes__doc${E ? ' is-editing' : ''}`, { 'data-axf-asset': 'page:rules.rule' },
        ...(D.notice ? [el('p', 'fx-panes__note fx-text fx-text--sm fx-muted', { role: 'status' }, D.notice)] : []),
        ...(E ? [el('header', 'fx-panes__dochead', {}, el('p', 'fx-panes__docmeta', {}, `Editing rule ${rule.number}. Nothing changes for a build until it is saved.`), stateLine()), ...editing()]
          : [docHead(), ...(D.compare ? [compareBlock()] : []), ...reading()]))
        : el('p', 'fx-empty', {}, 'Pick a rule in the list to read it here.')),
      ...(E ? [editBar()] : []));
    if (rule) node.setAttribute('data-axf-item', `${rule.id}${E ? '/edit' : ''}`);
    return node;
  };

  // ---- a splitter: drag (the width under the finger, sent when let go) or arrow keys (a step)
  const splitter = (name, label) => {
    const p = name === 'side' ? 'filters' : 'rule';
    const info = L[name];
    const s = el('div', 'fx-splitter', { role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': label, 'aria-valuenow': String(info.width), 'aria-valuemin': String(info.min), 'aria-valuemax': String(info.max), 'data-axf-target': at('splitter', name) });
    // the filters grow to the right, the opened rule to the left
    const sign = name === 'side' ? 1 : -1;
    s.addEventListener('keydown', (e) => {
      const grow = e.key === 'ArrowRight' ? sign : e.key === 'ArrowLeft' ? -sign : 0;
      if (!grow) return;
      e.preventDefault();
      void run(`${app}.layout.${grow > 0 ? 'wider' : 'narrower'}`, { part: p });
    });
    s.addEventListener('pointerdown', (e) => {
      const target = s.parentElement?.querySelector(`[data-axf-pane="${name}"]`);
      if (!target) return;
      e.preventDefault();
      s.setPointerCapture(e.pointerId);
      const x0 = e.clientX; const w0 = target.getBoundingClientRect().width;
      let width = w0;
      s.classList.add('is-active'); s.parentElement.classList.add('is-dragging');
      const move = (m) => { width = Math.min(info.max, Math.max(info.min, w0 + sign * (m.clientX - x0))); placePane(target, width); };
      const up = () => {
        s.removeEventListener('pointermove', move); s.removeEventListener('pointerup', up); s.removeEventListener('pointercancel', up);
        s.classList.remove('is-active'); s.parentElement?.classList.remove('is-dragging');
        if (Math.round(width) !== Math.round(w0)) void run(`${app}.layout.resize`, { part: p, width: Math.round(width) });
      };
      s.addEventListener('pointermove', move); s.addEventListener('pointerup', up); s.addEventListener('pointercancel', up);
    });
    return s;
  };

  // the scrim is a bare press (no control chrome): a tap beside the sheet puts it away
  const scrim = (b) => { b.setAttribute('data-fx-row', ''); return b; };
  const attrs = { 'data-axf-target': base, 'data-axf-screen': app, 'data-mode': L.mode, 'data-density': list.rowHeight === 'comfortable' ? 'comfortable' : 'compact', 'data-room': short ? 'short' : 'tall' };
  // the shell is away: said at the top of the screen, with since when what is shown is from, and the way to ask now.
  // What is on screen stays and can be read; a press is not sent until it is back, and what was typed is kept
  const awayStrip = () => {
    if (!away) return [];
    const offline = navigator.onLine === false;
    const since = shownAt ? new Date(shownAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '';
    return [el('div', 'fx-panes__away', { role: 'status', 'data-axf-target': at('part', 'away'), 'data-away': offline ? 'offline' : 'no-answer' },
      el('span', 'fx-panes__status', {}, offline ? 'Offline' : 'No answer'),
      words(`${offline ? 'This device has no connection.' : 'The shell did not answer; it may be restarting.'}${since ? ` This is the screen as it was at ${since}.` : ''} Nothing is sent until it is back; what you typed is kept.`, 'fx-panes__awaysay fx-text fx-text--sm'),
      commandButton(cmd('open'), list.filter ?? {}, 'fx-btn fx-btn--sm', { address: at('button', 'try-now'), label: 'Try now', title: 'Ask the shell again now' }, words('Try now')))];
  };
  if (L.mode === 'pages') {
    if (L.page === 'detail') {
      const page = detailPart();
      page.querySelector('.fx-panes__head').prepend(commandButton(cmd('back'), {}, 'fx-btn fx-btn--ghost', { address: at('button', 'back'), label: 'Back to the rules', title: 'Back to the rules' }, words('Back to the rules')));
      return el('div', 'fx-panes', attrs, ...awayStrip(), cols(page));
    }
    return el('div', 'fx-panes', attrs, ...awayStrip(), ...top, cols(listPart), ...(L.sheet ? [
      scrim(commandButton(cmd('filters.close'), {}, 'fx-panes__scrim', { address: at('button', 'sheet-scrim'), label: 'Put the filters away', title: 'Put the filters away' })),
      el('div', 'fx-panes__sheet', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Filters', 'data-axf-target': at('sheet', 'filters') }, el('span', 'fx-panes__grabber', { 'aria-hidden': 'true' }), filters(true)),
    ] : []));
  }
  return el('div', 'fx-panes', attrs, ...awayStrip(), ...top, cols(
    ...(L.side.shown ? [filters(false), splitter('side', 'Resize the filters')] : []),
    ...(L.list.shown ? [listPart] : []),
    ...(L.detail.shown ? [splitter('detail', 'Resize the opened rule'), detailPart()] : [])));
}

/* ------------------------------------------------------------------ a plugin's or an app's own page: page@1 */

/** What is typed into a field of a page and not sent yet, by the field's address: a draw meanwhile does not wipe it. Gone with the page. */
const typedPage = new Map();
/**
 * The key what is typed is kept by: the field's address, and for a second window of an app (New window) its window
 * too, so two windows of one app each keep what is typed in them. The first window keeps the bare address.
 */
const typedKey = (P, address) => (P?.w?.key && P.w.key !== P.w.app ? `${P.w.key}|${address}` : address);
let pageSearchTimer = 0;
/** The dialogs the last draw put over the windows, the dialog that last took the keyboard, and the rows that already flashed. */
let pageOverlays = [];
let pageDialogShown = '';
const pageFlashed = new Set();
let pageRefreshTimer = 0;

/** A word in a pill: a status, a kind, a count. Its tone and what is going on are the stylesheet's to draw; the word always stays. */
function pageChip(c) {
  // axf-asset: badge:amberx.page-status
  return el('span', 'fx-chip', { 'data-tone': c.tone || undefined, 'data-fx-anim': c.anim || undefined }, c.label);
}

/** The items of a row's menu or a drop-down, as the context menu takes them: a press, a group of presses, a line. */
function pageMenuItems(items) {
  return (items ?? []).map((it) => (it.separator ? { separator: true }
    : it.items ? { id: it.id, label: it.label, items: pageMenuItems(it.items) }
      : { id: it.id, label: it.label, command: it.command, args: it.args ?? {}, on: it.on, hint: it.hint, confirm: it.confirm, say: it.say, disabled: it.disabled }));
}

/**
 * A press of a page: one of the shell's commands with its arguments. One that cannot be pressed now says why when it
 * is pressed (it is never just grey); one that destroys asks first; one of a form takes what is typed with it.
 */
function pageButton(a, P, className, o = {}) {
  const command = P.commands.get(a.command);
  const address = o.address ?? a.address ?? `${P.base}/button:${o.scope ? `${o.scope}-` : ''}${a.id}`;
  const waiting = Boolean(a.confirm) && armed === address;
  const kids = o.children ?? parts(a.icon ? icon(a.icon) : null, words(waiting ? `${a.label}: press again` : a.label));
  const b = el('button', `${className}${a.on || waiting ? ' is-active' : ''}`, {
    type: 'button', 'data-axf-target': address, 'data-axf-command': command?.id, title: a.disabled || a.hint || a.label, 'aria-label': o.label,
    'aria-pressed': a.on === undefined ? (a.confirm ? String(waiting) : undefined) : String(Boolean(a.on)), 'aria-disabled': a.disabled ? 'true' : undefined,
  }, ...kids);
  if (!command) { b.disabled = true; return b; }
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    if (a.disabled) { toast(a.disabled, 'warning'); return; }
    let args = a.args ?? {};
    let after = null;
    if (a.fields?.length && o.form) {
      const got = o.form.read(a.fields);
      if (got.missing) { toast(`${got.missing.label} is needed first.`, 'warning'); got.missing.node.focus(); return; }
      args = { ...args, ...got.args };
      after = got.clear;
    }
    if (a.confirm) { pressItem({ ...a, address, args, after }); return; }
    if (!busy || busyQuiet) b.setAttribute('data-axf-waiting', '');
    void run(a.command, args, false, Boolean(a.say), after);
  });
  return b;
}
const pageButtonClass = (a, base = 'fx-btn') => (a.tone === 'primary' ? `${base} fx-btn--primary` : a.tone === 'danger' ? `${base} fx-btn--danger` : a.tone === 'quiet' ? `${base} fx-btn--quiet` : base);

/** The page's own navigation: a bar of entries; one with more under it drops them down (never a row of tabs). */
function pageNav(b, P) {
  const bar = el('div', 'fx-pagenav__bar', { role: 'menubar', 'aria-label': b.label });
  const navAt = `${P.base}/toolbar:${b.id}`;
  for (const it of b.items) {
    const address = `${navAt}/button:${it.id}`;
    // axf-asset: badge:amberx.page-count
    const count = it.badge ? el('span', 'fx-badge', { 'data-axf-count': '', 'aria-label': `${it.badge}` }, String(it.badge)) : null;
    const kids = parts(it.icon ? icon(it.icon) : null, words(it.label), count, it.items ? el('span', 'fx-pagenav__chev', { 'aria-hidden': 'true' }, '▾') : null);
    const cls = `fx-btn fx-btn--quiet fx-pagenav__btn${it.on ? ' is-current' : ''}`;
    if (!it.items) {
      const node = pageButton(it.action, P, cls, { address, children: kids });
      node.setAttribute('role', 'menuitem');
      if (it.on) node.setAttribute('aria-current', 'page');
      bar.append(node);
      continue;
    }
    const isOpen = ctxMenu?.owner === address;
    const btn = el('button', `${cls}${isOpen ? ' is-open' : ''}`, { type: 'button', role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': String(isOpen), 'aria-current': it.on ? 'page' : undefined, 'data-axf-target': address, 'data-axf-menu-for': address, title: it.hint ?? it.label }, ...kids);
    const open = (e) => {
      if (ctxMenu?.owner === address) { ctxMenu = null; paint(); return; }
      const r = btn.getBoundingClientRect();
      const items = it.items.map((sub) => (sub.separator ? { separator: true } : { ...pageMenuItems([{ ...sub.action, id: sub.id, label: sub.label }])[0], on: sub.on, badge: sub.badge, hint: sub.hint ?? sub.action.hint }));
      openCtx(e, it.label, address, items, P.commands, { x: r.left, y: r.bottom, back: address, owner: address });
    };
    btn.addEventListener('click', (e) => { e.stopPropagation(); open(e); });
    btn.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' && ctxMenu?.owner !== address) { e.preventDefault(); open(e); } });
    bar.append(btn);
  }
  // left and right move along the bar, as in any menu bar
  bar.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const all = [...bar.querySelectorAll('.fx-pagenav__btn:not(:disabled)')];
    const at = all.indexOf(document.activeElement);
    if (at < 0) return;
    e.preventDefault();
    all[(at + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length].focus();
  });
  return el('nav', 'fx-pagenav', { 'aria-label': b.label, 'data-axf-nav': `${P.screen.screen}-${b.id}`, 'data-axf-target': navAt }, bar);
}

function pageToolbar(b, P) {
  const groups = [];
  for (const g of b.groups) {
    const nodes = [];
    for (const it of g.items) {
      if (it.kind === 'text') { nodes.push(el('span', 'fx-text fx-text--sm fx-muted', { role: 'status' }, it.text)); continue; }
      if (it.kind === 'search') {
        const address = `${P.base}/setting:${b.id}-${it.id}`;
        const tk = typedKey(P, address);
        const command = P.commands.get(it.action.command);
        const input = el('input', 'fx-input fx-input--sm', { type: 'search', placeholder: it.placeholder ?? it.label, 'aria-label': it.label, 'data-axf-target': address, 'data-axf-command': command?.id, autocomplete: 'off', enterkeyhint: 'search' });
        input.value = typedPage.get(tk) ?? it.value;
        input.disabled = !command;
        const send = () => {
          clearTimeout(pageSearchTimer);
          const text = input.value;
          whenFree(() => { void run(it.action.command, { ...(it.action.args ?? {}), [it.arg ?? 'q']: text }, true).finally(() => { if (typedPage.get(tk) === text) typedPage.delete(tk); }); });
        };
        input.addEventListener('click', (e) => e.stopPropagation());
        input.addEventListener('input', (e) => { e.stopPropagation(); typedPage.set(tk, input.value); clearTimeout(pageSearchTimer); pageSearchTimer = setTimeout(send, 220); });
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
        nodes.push(el('div', 'fx-grow fx-pagetool__search', {}, input));
        continue;
      }
      if (it.kind === 'select') {
        const address = `${P.base}/setting:${b.id}-${it.id}`;
        const command = P.commands.get(it.action.command);
        const select = el('select', 'fx-input fx-input--sm', { 'aria-label': it.label, title: it.label, 'data-axf-target': address, 'data-axf-command': command?.id });
        for (const o of it.options) { const node = el('option', '', { value: o.id }, o.label); node.selected = o.id === it.value; select.append(node); }
        select.disabled = !command;
        select.addEventListener('click', (e) => e.stopPropagation());
        select.addEventListener('change', (e) => { e.stopPropagation(); void run(it.action.command, { ...(it.action.args ?? {}), [it.arg ?? 'value']: select.value }); });
        nodes.push(select);
        continue;
      }
      nodes.push(pageButton(it, P, pageButtonClass(it.tone ? it : { tone: 'quiet' }), { scope: b.id }));
    }
    // a group can say what it is in a word in front of its presses (Status, Type, App)
    if (nodes.length) groups.push(el('div', 'fx-toolbar__group', { role: 'group', 'aria-label': g.label }, ...(g.caption ? [el('span', 'fx-pagetool__caption', { 'aria-hidden': 'true' }, g.caption)] : []), ...nodes));
  }
  return el('div', 'fx-toolbar', { role: 'toolbar', 'aria-label': `${P.screen.title}: ${b.label}`, 'data-axf-toolbar': `${P.screen.screen}-${b.id}`, 'data-axf-target': `${P.base}/toolbar:${b.id}` }, ...groups);
}

/** A row of badges: each says its name and what it is doing in words; a busy one scrolls the whole of it across. */
function pageBadges(b, P) {
  const at = `${P.base}/panel:${b.id}`;
  const row = el('div', 'fx-statusbadges', { role: 'group', 'aria-label': b.label, 'data-axf-target': at });
  for (const it of b.items) {
    const kids = [el('span', 'fx-statusbadge__name', {}, it.label),
      // a busy one runs its words twice in a row (the second only for the eye), so the badge never scrolls empty
      el('span', 'fx-statusbadge__text', {}, it.ticker
        ? el('span', 'fx-ticker', {}, el('span', 'fx-ticker__run', {}, it.ticker), el('span', 'fx-ticker__run', { 'aria-hidden': 'true' }, it.ticker))
        : el('span', 'fx-ticker is-still', {}, it.text))];
    const say = `${it.label}: ${it.ticker ?? it.text}`;
    // axf-asset: badge:amberx.page-badge
    const node = it.action
      ? pageButton(it.action, P, 'fx-statusbadge', { address: `${at}/button:${it.id}`, children: kids, label: `${say}. ${it.action.label}` })
      : el('span', 'fx-statusbadge', { role: 'status', 'aria-label': say }, ...kids);
    node.setAttribute('data-tone', it.tone ?? '');
    if (it.anim) node.setAttribute('data-fx-anim', it.anim);
    node.setAttribute('data-axf-badge', it.id);
    node.title = say;
    row.append(node);
  }
  return row;
}

function pageCell(c) {
  const nodes = [];
  if (c.text) nodes.push(el('span', `fx-pagegrid__text${c.mono ? ' fx-text--mono' : ''}`, {}, c.text));
  for (const chip of [c.chip, ...(c.chips ?? [])]) if (chip) nodes.push(pageChip(chip));
  if (c.meter && c.meter.max > 0) {
    // one cell per part (a step), lit when it is done: no size is set here
    const cells = Math.min(24, Math.round(c.meter.max));
    const lit = Math.round((Math.min(c.meter.value, c.meter.max) / c.meter.max) * cells);
    nodes.push(el('span', 'fx-meter fx-meter--segments fx-pagegrid__meter', { role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': String(c.meter.max), 'aria-valuenow': String(c.meter.value), 'aria-label': `${c.meter.value} of ${c.meter.max}` },
      ...Array.from({ length: cells }, (_, i) => el('span', `fx-meter__cell${i < lit ? ' is-lit' : ''}`, {}))));
  }
  if (c.sub) nodes.push(el('span', 'fx-pagegrid__sub', {}, c.sub));
  return nodes;
}

/**
 * Rows in columns. A row opens in place (its own blocks under it), and has a menu with only what works on that row:
 * on its More button, a right-click, the menu key and a hold-down. One that was just asked for flashes once.
 */
function pageGrid(b, P) {
  const gridAt = `${P.base}/grid:${b.id}`;
  if (!b.rows.length && b.empty) return pageState(b.empty, P, `${gridAt}/button:empty`);
  const hasMenu = b.rows.some((r) => r.menu?.length);
  const head = el('tr', '', {});
  for (const c of b.columns) {
    const th = el('th', '', { scope: 'col', 'data-size': c.size, 'data-align': c.align, 'aria-sort': c.sorted ? (c.sorted === 'asc' ? 'ascending' : 'descending') : c.sort ? 'none' : undefined });
    if (c.sort) {
      const btn = pageButton(c.sort, P, 'fx-pagegrid__sort', { address: `${P.base}/button:${b.id}-sort-${c.id}`, children: [words(c.label), el('span', 'fx-pagegrid__arrow', { 'aria-hidden': 'true' }, c.sorted === 'asc' ? '▲' : c.sorted === 'desc' ? '▼' : '')] });
      btn.setAttribute('data-fx-row', '');
      th.append(btn);
    } else th.append(c.label);
    head.append(th);
  }
  if (hasMenu) head.append(el('th', 'fx-pagegrid__more', { scope: 'col' }, el('span', 'fx-sr', {}, 'More')));
  const body = el('tbody', '', {});
  for (const r of b.rows) {
    const rowAt = `${gridAt}/row:${r.id}`;
    const title = r.cells[0]?.text ?? r.id;
    const menu = r.menu?.length ? pageMenuItems(r.menu) : null;
    const tr = el('tr', r.flash ? 'fx-flash' : '', { 'data-axf-row': r.id, 'data-press': r.action ? '' : undefined, 'data-axf-target': rowAt, 'aria-selected': r.selected || r.open ? 'true' : undefined, 'data-fx-anim': r.anim || undefined, 'data-open': r.open ? '' : undefined });
    r.cells.forEach((c, i) => {
      const col = b.columns[i] ?? {};
      const td = el('td', '', { 'data-size': col.size, 'data-align': col.align, 'data-label': col.label });
      if (i === 0 && r.action) {
        const open = pageButton(r.action, P, 'fx-pagegrid__open', { address: `${rowAt}/button:open`, children: pageCell(c), label: `${title}. ${r.action.label}` });
        open.setAttribute('data-fx-row', '');
        if (r.detail) open.setAttribute('aria-expanded', String(Boolean(r.open)));
        td.append(open);
      } else td.append(...pageCell(c));
      tr.append(td);
    });
    if (hasMenu) {
      const td = el('td', 'fx-pagegrid__more', {});
      if (menu) {
        const more = el('button', 'fx-iconbtn', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': String(ctxMenu?.owner === rowAt), 'aria-label': `More for ${title}`, title: 'More', 'data-axf-target': `${rowAt}/button:menu`, 'data-axf-menu-for': rowAt }, '⋯');
        more.addEventListener('click', (e) => {
          e.stopPropagation();
          if (ctxMenu?.owner === rowAt) { ctxMenu = null; paint(); return; }
          const box = more.getBoundingClientRect();
          openCtx(e, title, rowAt, menu, P.commands, { x: box.right, y: box.bottom, back: `${rowAt}/button:menu`, owner: rowAt });
        });
        td.append(more);
      }
      tr.append(td);
    }
    // a press anywhere on the row is the row's own press; what is inside it (a button, a field) keeps its own
    if (r.action && P.commands.get(r.action.command)) tr.addEventListener('click', (e) => { if (e.target.closest('button, a, input, select, textarea')) return; e.stopPropagation(); if (r.action.disabled) { toast(r.action.disabled, 'warning'); return; } void run(r.action.command, r.action.args ?? {}, false, Boolean(r.action.say)); });
    if (menu) tr.addEventListener('contextmenu', (e) => openCtx(e, title, rowAt, menu, P.commands, { x: e.clientX, y: e.clientY, back: r.action ? `${rowAt}/button:open` : `${rowAt}/button:menu`, owner: rowAt }));
    body.append(tr);
    if (r.flash) {
      // asked for just now: into view and under the keyboard, once (the flash itself is the stylesheet's)
      const key = `${rowAt}@${P.dialog ?? ''}`;
      if (!pageFlashed.has(key)) { pageFlashed.add(key); focusNext = `${rowAt}/button:${r.action ? 'open' : 'menu'}`; requestAnimationFrame(() => tr.scrollIntoView({ block: 'nearest' })); }
    } else pageFlashed.delete(`${rowAt}@${P.dialog ?? ''}`);
    if (r.open && r.detail?.length) body.append(el('tr', 'fx-pagegrid__detail', { 'data-axf-detail-of': r.id }, el('td', '', { colspan: String(b.columns.length + (hasMenu ? 1 : 0)) }, el('div', 'fx-stack', {}, ...pageBlocks(r.detail, P)))));
  }
  const table = el('table', 'fx-table fx-pagegrid', { 'aria-label': b.label, 'data-axf-target': gridAt, 'data-axf-grid': b.id }, el('thead', '', {}, head), body);
  const nodes = [el('div', 'fx-tablewrap', {}, table)];
  if (b.count || b.more) nodes.push(el('div', 'fx-row fx-row--between fx-row--wrap', {}, el('span', 'fx-text fx-text--sm fx-muted', { role: 'status' }, b.count ?? ''), ...(b.more ? [pageButton(b.more, P, 'fx-btn', { scope: b.id })] : [])));
  return nodes.length === 1 ? nodes[0] : el('div', 'fx-stack fx-stack--sm', {}, ...nodes);
}

function pageState(b, P, address) {
  return stateBlock(b.state === 'loading' ? 'empty' : b.state, b.title, b.text, (b.actions ?? []).map((a) => pageButton(a, P, pageButtonClass(a), { scope: 'state' })), { address: address ?? `${P.base}/button:state`, detail: b.detail });
}

/** Fields and the presses that send them. What is typed is kept across draws until the shell took it. */
function pageForm(b, P) {
  const made = new Map();
  const form = {
    read(ids) {
      const args = {};
      let missing = null;
      for (const id of ids) {
        const m = made.get(id);
        if (!m) continue;
        const v = m.value();
        if (m.field.required && (v === '' || v === null) && !missing) missing = { label: m.field.label, node: m.node };
        args[m.field.arg ?? m.field.id] = v;
      }
      return { args, missing, clear: () => { for (const id of ids) { const m = made.get(id); if (m) typedPage.delete(m.tk); } } };
    },
  };
  const nodes = [];
  const primary = (b.actions ?? []).find((a) => a.tone === 'primary') ?? (b.actions ?? [])[0];
  for (const f of b.fields) {
    const address = `${P.base}/setting:${b.id}-${f.id}`;
    const tk = typedKey(P, address);
    const id = `axf-page-${++fieldIds}`;
    const saveCommand = f.save ? P.commands.get(f.save.command) : null;
    const typed = typedPage.get(tk);
    const common = { id, 'data-axf-target': address, 'data-axf-command': saveCommand?.id, 'aria-describedby': f.hint || f.disabled ? `${id}-hint` : undefined, 'aria-required': f.required ? 'true' : undefined };
    let node;
    let value;
    if (f.kind === 'check') {
      node = el('input', 'fx-check', { ...common, type: 'checkbox' });
      node.checked = typed !== undefined ? typed === true : f.value === true;
      value = () => node.checked;
    } else if (f.kind === 'select') {
      node = el('select', 'fx-input fx-field__input', common);
      const now = String(typed ?? f.value ?? '');
      for (const o of f.options ?? []) { const opt = el('option', '', { value: o.id }, o.label); opt.selected = o.id === now; node.append(opt); }
      value = () => node.value;
    } else if (f.kind === 'area') {
      node = el('textarea', 'fx-input fx-field__input', { ...common, rows: String(f.rows ?? 4), placeholder: f.placeholder, maxlength: f.max ? String(f.max) : undefined });
      node.value = String(typed ?? f.value ?? '');
      value = () => node.value;
    } else {
      node = el('input', 'fx-input fx-field__input', { ...common, type: f.kind === 'number' ? 'number' : 'text', inputmode: f.kind === 'number' ? 'numeric' : undefined, placeholder: f.placeholder, maxlength: f.max && f.kind !== 'number' ? String(f.max) : undefined, autocomplete: 'off', enterkeyhint: f.save ? 'done' : primary ? 'send' : undefined });
      node.value = String(typed ?? f.value ?? '');
      value = () => (f.kind === 'number' ? (node.value.trim() !== '' && Number.isFinite(Number(node.value)) ? Number(node.value) : '') : node.value.trim());
    }
    node.disabled = Boolean(f.disabled) || (Boolean(f.save) && !saveCommand);
    made.set(f.id, { field: f, node, value, address, tk });
    node.addEventListener('click', (e) => e.stopPropagation());
    const keep = () => { const v = f.kind === 'check' ? node.checked : node.value; if (v === (f.kind === 'check' ? f.value === true : String(f.value ?? ''))) typedPage.delete(tk); else typedPage.set(tk, v); };
    node.addEventListener('input', (e) => { e.stopPropagation(); keep(); });
    node.addEventListener('change', (e) => {
      e.stopPropagation();
      keep();
      // a field that saves by itself: sent when it is left, and only when it changed
      if (!f.save || !saveCommand || !typedPage.has(tk)) return;
      const v = value();
      if (f.required && v === '') { toast(`${f.label} cannot be empty.`, 'warning'); typedPage.delete(tk); paint(); return; }
      whenFree(() => { void run(f.save.command, { ...(f.save.args ?? {}), [f.arg ?? f.id]: v }, false, Boolean(f.save.say), () => typedPage.delete(tk)); });
    });
    if (f.kind === 'text' || f.kind === 'number') node.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (f.save) { node.blur(); return; }
      // Enter sends the form: the same press as its main button
      [...(node.closest('[data-axf-form]')?.querySelectorAll('[data-axf-form-send]') ?? [])][0]?.click();
    });
    const hint = f.disabled || f.hint ? el('p', 'fx-field__hint', { id: `${id}-hint` }, f.disabled || f.hint) : null;
    if (f.kind === 'check') nodes.push(el('div', 'fx-field', {}, el('label', `fx-checkrow${node.disabled ? ' is-disabled' : ''}`, {}, node, words(f.label)), ...parts(hint)));
    else nodes.push(el('div', 'fx-field', { 'data-kind': f.kind, 'data-wide': f.wide ? '' : undefined }, el('label', 'fx-field__label', { for: id }, f.label, ...(f.required ? [el('span', 'fx-field__required', { 'aria-hidden': 'true' }, ' *')] : [])), node, ...parts(hint)));
  }
  const acts = (b.actions ?? []).map((a) => {
    const btn = pageButton(a, P, pageButtonClass(a), { scope: b.id, form });
    if (a === primary) btn.setAttribute('data-axf-form-send', '');
    return btn;
  });
  return el('div', 'fx-pageform', { role: 'form', 'aria-label': b.label, 'data-axf-form': b.id, 'data-inline': b.inline ? '' : undefined, 'data-axf-target': `${P.base}/panel:${b.id}` },
    el('div', 'fx-pageform__fields', {}, ...nodes), ...(acts.length ? [el('div', 'fx-row fx-row--wrap fx-pageform__acts', {}, ...acts)] : []));
}

/** The blocks of a page, a section, an opened row or a dialog, in order. A kind this port does not know is not drawn. */
function pageBlocks(blocks, P) {
  const out = [];
  const acts = (list, scope) => (list?.length ? [el('div', 'fx-row fx-row--wrap', {}, ...list.map((a) => pageButton(a, P, pageButtonClass(a), { scope })))] : []);
  for (const b of blocks ?? []) {
    if (b.kind === 'nav') out.push(pageNav(b, P));
    else if (b.kind === 'head') {
      out.push(el('header', 'fx-pagehead', { 'data-axf-part': 'head' },
        el('div', '', {}, ...(b.eyebrow ? [el('p', 'fx-eyebrow', {}, b.eyebrow)] : []), el('h2', 'fx-heading fx-heading--3', {}, b.title), ...(b.text ? [el('p', 'fx-text fx-muted', {}, b.text)] : [])),
        ...acts(b.actions, 'head')));
    } else if (b.kind === 'note') {
      out.push(el('div', `fx-note${b.tone && b.tone !== 'accent' && b.tone !== 'muted' ? ` is-${b.tone}` : ''}`, { role: b.tone === 'danger' ? 'alert' : 'status', 'data-axf-part': b.id ? `note-${b.id}` : 'note' },
        el('div', 'fx-note__body fx-stack fx-stack--sm', {}, ...(b.title ? [el('p', 'fx-text fx-text--strong', {}, b.title)] : []), el('p', 'fx-text', {}, b.text), ...acts(b.actions, b.id ?? 'note'))));
    } else if (b.kind === 'toolbar') out.push(pageToolbar(b, P));
    else if (b.kind === 'badges') out.push(pageBadges(b, P));
    else if (b.kind === 'grid') out.push(pageGrid(b, P));
    else if (b.kind === 'facts') {
      out.push(el('dl', 'fx-facts', {}, ...b.items.flatMap((f) => [el('dt', 'fx-facts__label', {}, f.label), el('dd', 'fx-facts__value', {}, ...parts(f.value ? words(f.value) : null, f.chip ? pageChip(f.chip) : null))])));
    } else if (b.kind === 'section') {
      const fold = b.fold ? pageButton({ ...b.fold, label: b.folded ? 'Show' : 'Hide' }, P, 'fx-btn fx-btn--ghost fx-card__toggle', { address: `${P.base}/button:${b.id}-fold` }) : null;
      if (fold) fold.setAttribute('aria-expanded', String(!b.folded));
      // axf-asset: badge:amberx.page-count
      const count = b.badge ? el('span', 'fx-badge', { 'data-axf-count': '' }, String(b.badge)) : null;
      out.push(el('section', 'fx-card', { 'aria-label': b.title, 'data-axf-section': b.id, 'data-fx-collapsible': b.fold ? (b.folded ? 'closed' : 'open') : undefined },
        el('div', 'fx-card__head', {}, el('h3', 'fx-heading', {}, b.title), ...parts(count), ...(b.actions?.length ? [el('div', 'fx-card__actions', {}, ...b.actions.map((a) => pageButton(a, P, pageButtonClass(a, 'fx-btn fx-btn--sm'), { scope: b.id })))] : []), ...parts(fold)),
        ...(b.folded ? [] : [el('div', 'fx-card__body fx-stack', {}, ...(b.text ? [el('p', 'fx-text fx-muted', {}, b.text)] : []), ...pageBlocks(b.blocks, P))])));
    } else if (b.kind === 'form') out.push(pageForm(b, P));
    else if (b.kind === 'state') out.push(pageState(b, P, b.id ? `${P.base}/button:state-${b.id}` : undefined));
    else if (b.kind === 'text') out.push(el('p', `fx-text${b.tone === 'muted' ? ' fx-muted' : b.tone ? ` is-${b.tone}` : ''}${b.mono ? ' fx-text--mono fx-pagetext--pre' : ''}`, {}, b.text));
    else if (b.kind === 'actions') out.push(el('div', `fx-row fx-row--wrap${b.align === 'end' ? ' fx-row--end' : ''}`, {}, ...b.items.map((a) => pageButton(a, P, pageButtonClass(a), { scope: b.id ?? 'actions' }))));
  }
  return out;
}

/** The dialog of a page, over the screen: its blocks, its presses, and the press that closes it (its ✕, Escape, a press beside it). */
function pageDialog(d, P0) {
  const base = `${P0.base}/panel:${d.id}`;
  const P = { ...P0, base, dialog: d.id };
  const closeAt = `${base}/button:close`;
  const close = pageButton(d.close, P, 'fx-iconbtn', { address: closeAt, label: d.close.label, children: parts(icon('x')) });
  // axf-asset: dialog:amberx.page-dialog
  const box = el('div', 'fx-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': d.title, 'data-axf-target': base, 'data-axf-page-dialog': d.id, 'data-fx-dialog-size': d.size === 'wide' ? 'wide' : undefined, 'data-size': d.size, 'data-axf-asset': d.asset },
    el('div', 'fx-dialog__head', {}, el('h2', 'fx-heading', {}, d.title), close),
    el('div', 'fx-dialog__body fx-stack', {}, ...(d.text ? [el('p', 'fx-text fx-muted', {}, d.text)] : []), ...pageBlocks(d.blocks, P),
      ...(d.actions?.length ? [el('div', 'fx-row fx-row--wrap fx-row--end', {}, ...d.actions.map((a) => pageButton(a, P, pageButtonClass(a), { scope: 'dialog' })))] : [])));
  const back = el('div', 'fx-backdrop', { 'data-axf-dialog-of': P.screen.screen });
  back.append(box);
  const shut = () => { if (P.commands.get(d.close.command)) void run(d.close.command, d.close.args ?? {}); };
  back.addEventListener('click', (e) => { if (e.target === back) { e.stopPropagation(); shut(); } });
  box.addEventListener('click', (e) => e.stopPropagation());
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !ctxMenu) { e.preventDefault(); e.stopPropagation(); shut(); return; }
    if (e.key !== 'Tab') return;
    // the keyboard stays inside the dialog while it is open
    const all = [...box.querySelectorAll('button, input, select, textarea, a[href]')].filter((n) => !n.disabled);
    if (!all.length) return;
    const first = all[0]; const last = all[all.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  // a dialog that just opened takes the keyboard, once: its first field, else its close (a flashing row asked for it itself)
  const key = `${P.screen.screen}/${d.id}`;
  if (pageDialogShown !== key) {
    pageDialogShown = key;
    if (!focusNext) focusNext = box.querySelector('.fx-dialog__body :is(input, select, textarea):not(:disabled)')?.getAttribute('data-axf-target') ?? closeAt;
  }
  return back;
}

/**
 * A page an app or a plugin answers with `<id>.screen` in the page@1 shape (`framework/core/engines/page.ts`): its
 * navigation on top, then its blocks, and its dialog over the screen. The plugin said what is there; this draws it
 * with the framework's controls, and every press is one of the shell's commands.
 */
function drawPage(w, screen, commands) {
  const P = { w, screen, commands, base: screen.address };
  const navs = screen.blocks.filter((b) => b.kind === 'nav');
  const rest = screen.blocks.filter((b) => b.kind !== 'nav');
  if (screen.dialog) pageOverlays.push(pageDialog(screen.dialog, P));
  else if (pageDialogShown.startsWith(`${screen.screen}/`)) pageDialogShown = '';
  // axf-asset: page:amberx.plugin-page
  return el('div', 'fx-page', { 'data-axf-page': screen.screen, 'data-axf-target': screen.address, 'data-axf-asset': screen.asset, 'data-narrow': screen.narrow ? '' : undefined },
    ...navs.map((b) => pageNav(b, P)),
    el('div', 'fx-page__body', {}, el('div', 'fx-stack fx-page__blocks', {}, ...pageBlocks(rest, P))));
}

/** A page that shows something moving asks to be read again by itself (`refresh`, in seconds), while it is in sight and nobody is typing. */
function schedulePageRefresh(view) {
  clearTimeout(pageRefreshTimer);
  const secs = Object.values(view?.appScreens ?? {}).map((x) => (x?.ok && x.kind === 'page' ? Number(x.refresh) : 0)).filter((n) => n >= 2);
  if (!secs.length) return;
  pageRefreshTimer = setTimeout(() => {
    const at = document.activeElement;
    const typingNow = at && ['INPUT', 'TEXTAREA', 'SELECT'].includes(at.tagName);
    if (busy || dragging || ctxMenu || rowMenu || typingNow || armed || document.visibilityState === 'hidden') { schedulePageRefresh(shown); return; }
    void draw(true);
  }, Math.min(...secs) * 1000);
}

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

/* ------------------------------------------------------------------ the dock: pinned and open apps */

/** The dock's buttons as they start, where the shell sends no dock settings. */
const DOCK_START = [{ id: 'desktop', on: true }, { id: 'edit', on: true }, { id: 'skins', on: true }, { id: 'settings', on: true }];

/**
 * The dock (desktop-dock@1): the desktop's own buttons that are on, in their order, at the end the person picked, and
 * the pinned and open apps. How big, how far apart, whether it hides and how much it moves is drawn from
 * `view.dock.prefs` (stamped on its row as data attributes; desktop.css sizes it from the look's tokens). An app open
 * in more than one window has one icon with the count; a press on it lists them. A hold or a right-click on the dock
 * opens its menu; on one app's icon, that app's menu.
 */
/** Whether an app's window is only carrying a settings page that came up by itself (settings-page@1 `alone`). */
const carriesPage = (view, app) => { const s = view.appSettings?.[app]; return Boolean(s?.open && s.alone); };
/** Such a window that was made for the page has no icon in the dock either: nobody opened that app. */
const madeForPage = (view, app) => carriesPage(view, app) && view.appSettings[app].alone.made === true;

function drawDock(view, commands) {
  const open = commands.get('amberx.open');
  const minimize = commands.get('amberx.window.minimize');
  const home = commands.get('amberx.desktop');
  const prefs = view.dock?.prefs ?? null;
  const dot = () => el('span', 'amberx-dock__dot', { 'aria-hidden': 'true' });
  const sys = {
    desktop: () => rowButton(home, {}, 'amberx-dock__item', { title: 'Show the desktop', label: 'Desktop', pressed: !view.workspace.focused }, art('home', 'system'), dot()),
    // edit mode (amberx-edit@1): one press flips it; on, every piece of an open app's screen can be tapped and changed
    edit: () => { const t = view.edit?.toggle; return t ? rowButton(commands.get(t.command), t.args, 'amberx-dock__item', { address: t.address, title: t.hint ?? t.label, label: t.on ? 'Edit mode is on: leave it' : 'Edit mode', pressed: t.on }, art('grid', 'system'), dot()) : null; },
    // the skin preview (amberx-skin-preview@1): one press opens it on the desktop, another closes it
    skins: () => { const t = view.skins?.toggle; return t ? rowButton(commands.get(t.command), t.args, 'amberx-dock__item', { address: t.address, title: t.hint ?? t.label, label: t.on ? 'The skin preview is open: close it' : 'Skins', pressed: t.on }, art('star', 'system'), dot()) : null; },
    // the Settings place (settings-page@1): one press lists every app and plugin with the way to its settings page
    settings: () => { const t = view.settingsPlace?.toggle; return t ? rowButton(commands.get(t.command), t.args, 'amberx-dock__item', { address: t.address, title: t.hint ?? t.label, label: t.on ? 'The list of settings pages is open: close it' : 'Settings', pressed: t.on }, art('settings', 'system'), dot()) : null; },
  };
  const group = el('div', 'amberx-dock__group', { role: 'group', 'aria-label': 'Desktop' });
  for (const b of prefs?.buttons ?? DOCK_START) {
    if (!b.on || !sys[b.id]) continue;
    const node = sys[b.id]();
    if (node) { node.setAttribute('data-amberx-dock-button', b.id); group.append(node); }
  }
  // the apps are the part of the dock that scrolls sideways when they do not all fit: the dock never wraps, and the
  // desktop's buttons stay where they are
  const apps = el('div', 'amberx-dock__group amberx-dock__apps', { role: 'group', 'aria-label': 'Pinned and open apps' });
  const dockApps = view.workspace.dock.filter((item) => !madeForPage(view, item.id));
  for (const item of dockApps) {
    const count = item.windows?.length ?? (item.open ? 1 : 0);
    const state = item.focused ? 'on top' : item.minimized ? 'minimized' : item.open ? 'open' : 'pinned';
    const marks = `${item.open ? ' is-open' : ''}${item.focused ? ' is-top' : ''}${item.minimized ? ' is-minimized' : ''}${count > 1 ? ' is-many' : ''}`;
    const said = count > 1 ? `${item.label} (${count} windows, ${state})` : `${item.label} (${state})`;
    // the count of its windows sits on its icon, as a badge of its own (never a colour alone: the label says it too)
    // axf-asset: badge:amberx.dock-count
    const badge = count > 1 ? [el('span', 'fx-badge amberx-dock__count', { 'aria-hidden': 'true', 'data-axf-asset': 'badge:amberx.dock-count' }, String(count))] : [];
    let node;
    if (count > 1) {
      // more than one window: a press lists them (and New window, where it can be); the one picked comes to the top
      node = el('button', `amberx-dock__item${marks}`, { type: 'button', 'data-fx-row': '', 'data-axf-target': item.address, 'aria-label': said, 'aria-haspopup': 'menu', 'aria-expanded': String(ctxMenu?.owner === `dock-list:${item.id}`), title: `${count} windows of ${item.label}: pick one` },
        el('span', 'amberx-dock__art', {}, art(item.icon, toneOf(item.id)), ...badge), dot());
      node.addEventListener('click', (e) => { e.stopPropagation(); openDockList(item, node, commands); });
    } else {
      // the app on top goes away on a second press, like any dock; every other press opens it or brings it back
      node = rowButton(item.focused ? minimize : open, { app: item.id }, `amberx-dock__item${marks}`,
        { address: item.address, label: said, title: item.focused ? `Minimize ${item.label}` : `Open ${item.label}`, pressed: item.focused }, el('span', 'amberx-dock__art', {}, art(item.icon, toneOf(item.id))), dot());
    }
    node.setAttribute('data-amberx-dock-app', item.id);
    apps.append(node);
  }
  const sep = el('span', 'amberx-dock__sep', { role: 'separator', 'aria-orientation': 'vertical' });
  const parts2 = [...(group.childElementCount ? [group] : []), ...(group.childElementCount && dockApps.length ? [sep] : []), ...(dockApps.length ? [apps] : [])];
  return prefs?.side === 'end' ? parts2.reverse() : parts2;
}

/** The list a press on an app with more than one window shows, hanging from its icon: each window, then New window. */
function openDockList(item, node, commands) {
  const owner = `dock-list:${item.id}`;
  if (ctxMenu?.owner === owner) { ctxMenu = null; paint(); return; }
  const r = node.getBoundingClientRect();
  const items = (item.windows ?? []).map((w) => ({ id: `window-${w.key.replace(/[^A-Za-z0-9]+/g, '-')}`, label: w.label, hint: w.minimized ? 'Put away: bring it back' : w.focused ? 'On top now' : 'Bring it to the top', command: 'amberx.window.show', args: { window: w.key }, on: w.focused }));
  const more = (shown?.dock?.items?.[item.id]?.items ?? []).filter((x) => x.id === 'new');
  openCtx({ preventDefault() {}, stopPropagation() {} }, `${item.label} windows`, `${item.address}/menu:windows`, [...items, ...(more.length ? [{ id: 'sep-new', separator: true }, ...more] : [])], commands, { x: r.left, y: r.top, back: item.address, owner, above: true });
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
const resettle = () => { clearTimeout(settle); settle = setTimeout(() => { stamp(); void draw(); }, 200); };
window.addEventListener('resize', resettle);
// the room above the dock can change with no resize of the page: a tab of the Android console app laid out before it
// is shown, the keyboard, the dock growing a row of dots. Watching the room itself catches them all.
if (typeof ResizeObserver === 'function') new ResizeObserver(resettle).observe($('amberx-main'));

/** What the shell last said, and when; `paint` draws it again without asking (a menu opening, a press being armed). */
let shown = null;
let shownAt = 0;
/** The screens whose failure was already logged (said once each, however often they are drawn). */
const reportedScreens = new Set();

/** How many times in a row the shell did not answer, and the timer of the next try. */
let away = 0;
let again = 0;

/** What the shell last said, as text: a page's own refresh that brought nothing new draws nothing (nothing jumps, nothing starts again). */
let shownKey = '';

async function draw(onlyIfChanged = false) {
  const view = await ask('api/shell');
  if (view.away) {
    // the shell is away: what is on screen stays (a desktop is never wiped for a blip), and it is asked again by itself
    away += 1;
    pageErrors.report('shell', 'The shell did not answer (GET api/shell).');
    // said once, and not on top of what a command that just failed already said
    // an open screen says it itself, at its top (and keeps saying it until the shell is back): painted once, when it starts
    endLoading();
    if (!shown?.ok) { shown = view; paint(); } else if (away === 1) { if (!busy && !Object.values(shown.appScreens ?? {}).some((x) => x?.ok)) toast(view.message, 'warning'); paint(); }
    clearTimeout(again);
    again = setTimeout(() => { void draw(); }, retryDelay(away));
    return;
  }
  const key = JSON.stringify(view);
  if (onlyIfChanged && !away && key === shownKey && !busy) { schedulePageRefresh(shown); return; }
  shownKey = key;
  away = 0;
  clearTimeout(again);
  endLoading();
  shown = view;
  shownAt = Date.now();
  if (view.deskLeave) heardLeave(view.deskLeave);
  paint();
  // the desktop opened on this page: the tips come up if it is time (once a load, never over something open)
  arriveSoon();
  // what could not be logged while the shell was away goes now
  void pageErrors.flush();
}
// the network came back, or the tab is in front again: ask now instead of waiting for the timer
const wake = () => { if (document.visibilityState === 'hidden') return; if (away) void draw(); else if (shown?.ok) schedulePageRefresh(shown); };
window.addEventListener('online', wake);
document.addEventListener('visibilitychange', wake);

/**
 * Everything is drawn again with every answer. What must outlive a draw is noted before it and put back after: the
 * control that had the keyboard keeps it (with its caret), and the filters stay scrolled where they were. Never the
 * reason a draw fails: whatever goes wrong here is skipped.
 */
function keepPlace() {
  try {
    const had = document.activeElement?.getAttribute?.('data-axf-target') ? document.activeElement : null;
    const key = had?.getAttribute('data-axf-target');
    const caret = had && typeof had.selectionStart === 'number' ? [had.selectionStart, had.selectionEnd] : null;
    const screen = had?.closest?.('[data-axf-screen]')?.getAttribute('data-axf-screen');
    const hadWin = had?.closest?.('[data-axf-window-key]')?.getAttribute('data-axf-window-key') ?? '';
    // (each by the window it is in: two windows of one app keep their own scroll)
    const winOf = (n) => n.closest?.('[data-axf-window-key]')?.getAttribute('data-axf-window-key') ?? '';
    const scrolled = [...document.querySelectorAll(':is([data-axf-pane="side"], [data-axf-pane="list"], [data-axf-pane="detail"]) > .fx-panes__body')].map((n) => [n.closest('[data-axf-screen]')?.getAttribute('data-axf-screen'), n.parentElement.getAttribute('data-axf-pane'), n.scrollTop, n.parentElement.getAttribute('data-axf-item') ?? '', winOf(n)]);
    // a page (page@1) and its dialog, and a settings page's dialog, stay scrolled where they were
    const pages = [...document.querySelectorAll('[data-axf-page] > .fx-page__body, [data-axf-page-dialog] > .fx-dialog__body, [data-axf-settings-dialog] > .fx-dialog__body, .fx-statusbadges, .fx-pagenav__bar')].map((n) => [n.parentElement.getAttribute('data-axf-page') ?? n.parentElement.getAttribute('data-axf-page-dialog') ?? n.parentElement.getAttribute('data-axf-settings-dialog') ?? n.getAttribute('data-axf-target') ?? n.parentElement.getAttribute('data-axf-target'), n.className, n.scrollTop, n.scrollLeft, winOf(n)]);
    return () => {
      try {
        for (const [id, cls, top, left, win] of pages) {
          if (!top && !left) continue;
          const n = [...document.querySelectorAll('[data-axf-page] > .fx-page__body, [data-axf-page-dialog] > .fx-dialog__body, [data-axf-settings-dialog] > .fx-dialog__body, .fx-statusbadges, .fx-pagenav__bar')].find((x) => x.className === cls && winOf(x) === win && (x.parentElement.getAttribute('data-axf-page') ?? x.parentElement.getAttribute('data-axf-page-dialog') ?? x.parentElement.getAttribute('data-axf-settings-dialog') ?? x.getAttribute('data-axf-target') ?? x.parentElement.getAttribute('data-axf-target')) === id);
          if (n) { n.scrollTop = top; n.scrollLeft = left; }
        }
        for (const [app, pane, top, item, win] of scrolled) { const n = top && [...document.querySelectorAll(`[data-axf-screen="${app}"] [data-axf-pane="${pane}"] > .fx-panes__body`)].find((x) => winOf(x) === win); if (n && (n.parentElement.getAttribute('data-axf-item') ?? '') === item) n.scrollTop = top; }
        if (!had || had.isConnected) return;
        // a control that is gone (a chip taken off, Clear all) hands the keyboard to the next chip, else the first row
        const same = [...document.querySelectorAll('[data-axf-target]')].filter((n) => n.getAttribute('data-axf-target') === key && !n.disabled);
        const next = (same.find((n) => winOf(n) === hadWin) ?? same[0])
          ?? (screen ? document.querySelector(`[data-axf-screen="${screen}"] .fx-panes__chips button`) ?? document.querySelector(`[data-axf-screen="${screen}"] .fx-panes__rows .fx-panes__open`) : null);
        if (!next) return;
        next.focus({ preventScroll: true });
        if (caret && typeof next.setSelectionRange === 'function') next.setSelectionRange(Math.min(caret[0], next.value.length), Math.min(caret[1], next.value.length));
      } catch { /* the draw stands as it is */ }
    };
  } catch { return () => {}; }
}

/**
 * How much of a row fits is the screen's to say (`fit`), counted for the default scale. A skin with a roomier scale
 * makes every column wider, and the name (the one column that gives way) could be left with no room at all. So after
 * a draw, before it is seen, the name's column is measured and columns are dropped, the same steps the screen uses
 * (wide, mid, narrow, and one more of the page's own, tiny, where the state goes under the name too: what a dropped
 * column said goes under the name), until the name has its room.
 */
const FIT_STEPS = ['wide', 'mid', 'narrow', 'tiny'];
const NAME_MIN_EM = 12;
function fitRows() {
  // (never the reason a draw fails: whatever goes wrong here is skipped, and the screen's own `fit` stands)
  try { fitRowsNow(); } catch { /* the draw stands as it is */ }
}
function fitRowsNow() {
  for (const rows of document.querySelectorAll('.fx-panes__rows[data-fit]')) {
    const name = rows.querySelector('.fx-panes__row--head .fx-panes__main');
    let at = FIT_STEPS.indexOf(rows.getAttribute('data-fit'));
    if (!name || at < 0) continue;
    const least = parseFloat(getComputedStyle(rows).fontSize) * NAME_MIN_EM;
    while (at < FIT_STEPS.length - 1 && name.getBoundingClientRect().width < least) rows.setAttribute('data-fit', FIT_STEPS[++at]);
  }
}

/**
 * Whether the window is too short for the top line and a list under it is the screen's to say too (`room`), counted
 * for the default scale. In a roomy skin, or with large text, the top line can still leave the list less than a few
 * rows. So after a draw the list's room is measured, and where it is under `ROWS_IN_SIGHT` rows the top line is put
 * at the start of the list (the same place a short window has it), where it scrolls away with the rows.
 */
const ROWS_IN_SIGHT = 5;
function fitRoom() {
  try { fitRoomNow(); } catch { /* the draw stands as it is */ }
}
function fitRoomNow() {
  for (const panes of document.querySelectorAll('.fx-panes[data-room="tall"]')) {
    const top = panes.querySelector(':scope > .fx-panes__top');
    const body = panes.querySelector('[data-axf-pane="list"] > .fx-panes__body');
    if (!top || !body) continue;
    const row = body.querySelector('.fx-panes__row:not(.fx-panes__row--head)')?.getBoundingClientRect().height || parseFloat(getComputedStyle(body).fontSize) * 3;
    if (body.clientHeight >= row * ROWS_IN_SIGHT) continue;
    body.prepend(top);
    panes.setAttribute('data-room', 'short');
  }
}

/**
 * Back closes an open right-click menu: while one is open the page has one more step in its history, which Back takes
 * (and a menu closed another way gives back). Nothing else of the history is touched.
 */
let menuStep = false;
function syncMenuHistory() {
  if (ctxMenu && !menuStep) { history.pushState({ ...(history.state ?? {}), axfMenu: true }, '', location.href); menuStep = true; }
  else if (!ctxMenu && menuStep) { menuStep = false; if (history.state?.axfMenu) history.back(); }
}
window.addEventListener('popstate', () => {
  if (!menuStep || history.state?.axfMenu) return;
  menuStep = false;
  if (ctxMenu) { focusNext = ctxMenu.back ?? ctxMenu.base; ctxMenu = null; paint(); }
});

/** Whether a draw ever went through: until one has, what is on the page is only the first load's grey shapes. */
let painted = false;

/** Draw what the shell last said. A draw that throws is logged and says so; it never leaves an empty page. */
function paint() {
  if (dragging) { paintLater = true; return; }
  const putBack = keepPlace();
  try { paintView(); painted = true; fitRoom(); fitRows(); } catch (e) {
    pageErrors.report('draw', e);
    // (the grey shapes of the first load are no page: they go too)
    if (!painted || !$('amberx-view').childElementCount) $('amberx-view').replaceChildren(el('div', 'amberx-empty', {}, el('div', 'fx-card', {}, el('div', 'fx-card__body', {}, el('p', 'fx-empty', {}, 'The desktop could not be drawn. What went wrong is logged on axHub.')))));
  }
  putBack();
  syncMenuHistory();
  if (focusNext) {
    // where the keyboard goes next is kept until that control is really there and has it: a draw that lands in
    // between (the window being fitted, the shell asked again) cannot lose it. Given up after a moment, so a control
    // that never comes does not take the keyboard later
    const want = focusNext;
    if (focusWant !== want) { focusWant = want; focusSince = Date.now(); }
    if (Date.now() - focusSince > FOCUS_KEEP_MS) { focusNext = ''; focusWant = ''; } else requestAnimationFrame(() => {
      const node = [...document.querySelectorAll('[data-axf-target]')].find((n) => n.getAttribute('data-axf-target') === want && !n.disabled);
      if (!node) return;
      node.focus({ preventScroll: true });
      // in a settings page (Dock settings opens Desktop settings at its Dock section) the setting comes into sight
      if (node.closest('[data-axf-settings-dialog-of]')) node.scrollIntoView({ block: 'center', inline: 'nearest' });
      if (focusNext === want) { focusNext = ''; focusWant = ''; }
    });
  }
}
// an open right-click menu closes on a press anywhere else, and on Escape
// (the button a menu hangs from closes it itself: drawn again under the finger, its own press would be lost)
document.addEventListener('pointerdown', (e) => { if (ctxMenu && !e.target.closest?.('[data-axf-ctxmenu], [data-axf-menu-for]')) { ctxMenu = null; paint(); } }, true);
document.addEventListener('keydown', (e) => { if (ctxMenu && e.key === 'Escape') { e.stopPropagation(); focusNext = ctxMenu.back ?? ctxMenu.base; ctxMenu = null; paint(); } }, true);
// an open row menu closes on a press anywhere else (its own ⋯ button toggles it), and on Escape
document.addEventListener('pointerdown', (e) => {
  if (!rowMenu || e.target.closest?.('[data-axf-rowmenu], [data-axf-rowmenu-for]')) return;
  rowMenu = null; paint();
}, true);
document.addEventListener('keydown', (e) => { if (rowMenu && e.key === 'Escape') { focusNext = `view:${rowMenu.app}/row:${rowMenu.id}/button:menu`; rowMenu = null; paint(); } });
/* ---- the desktop's own menu (desktop-menu@1): a right-click, a hold, the menu key on an empty spot of it ---- */

/** How long a finger is held still on the desktop before its menu opens, and how far it may wander meanwhile. */
const HOLD_MS = 500;
const HOLD_SLOP = 10;
const DESK_MENU_BUTTON = 'view:amberx-desktop/button:menu';
/** An empty spot of the desktop: not an icon, a control, the Settings place or the skin preview drawn on it. */
const emptySpot = (t) => Boolean(t?.closest?.('#amberx-main')) && !t.closest('.amberx-tile, .amberx-viewing, [data-axf-settings-place], [data-axf-skin-preview], button, input, select, textarea, a, label, [contenteditable]');
/**
 * Open the desktop's menu as the shell said it (only what works now: a hidden icon to show, windows to fit, the
 * desktop back as it was when it differs) where the press was; `back` is where the keyboard goes when it closes.
 */
function openDeskMenu(e, x, y, back) {
  const menu = shown?.ok ? shown.desktopMenu : null;
  if (!menu?.items?.length) return false;
  const commands = new Map((shown.commands ?? []).map((c) => [c.id, c]));
  openCtx(e ?? { preventDefault() {}, stopPropagation() {} }, menu.label, menu.address, menu.items.filter(forHere), commands, { x, y, back: back ?? menu.address, owner: menu.address });
  return ctxMenu?.base === menu.address;
}
/** A finger held on an empty spot: `{ x, y, id }` while it waits, and when a hold last opened the menu. */
let deskHold = null;
let deskHoldTimer = 0;
let deskHeldAt = 0;
const dropHold = () => { clearTimeout(deskHoldTimer); deskHold = null; };
const deskMain = $('amberx-main');
deskMain.addEventListener('pointerdown', (e) => {
  dropHold();
  // a mouse has its right button for this; a finger or a pen holds still instead
  if (e.pointerType === 'mouse' || !e.isPrimary || !emptySpot(e.target)) return;
  deskHold = { x: e.clientX, y: e.clientY, id: e.pointerId };
  deskHoldTimer = setTimeout(() => {
    const at = deskHold;
    deskHold = null;
    if (!at) return;
    // nothing the hold began is kept: no text picked, and the tap the finger lifts into is not a press
    window.getSelection?.()?.removeAllRanges();
    if (openDeskMenu(null, at.x, at.y)) { deskHeldAt = Date.now(); swallowUntil = Date.now() + 800; }
  }, HOLD_MS);
});
deskMain.addEventListener('pointermove', (e) => { if (deskHold && e.pointerId === deskHold.id && Math.hypot(e.clientX - deskHold.x, e.clientY - deskHold.y) > HOLD_SLOP) dropHold(); });
for (const ev of ['pointerup', 'pointercancel']) deskMain.addEventListener(ev, (e) => { if (deskHold && e.pointerId === deskHold.id) dropHold(); });
// a hold never starts a drag of what is under the finger
deskMain.addEventListener('dragstart', (e) => { if (deskHold || Date.now() - deskHeldAt < 1000) e.preventDefault(); });
// right-click on an empty spot (and the browser's own long-press menu, which is never shown over the desktop)
deskMain.addEventListener('contextmenu', (e) => {
  if (!emptySpot(e.target)) return;
  const touch = Boolean(deskHold) || e.pointerType === 'touch' || e.pointerType === 'pen';
  dropHold();
  // the hold already opened it: the browser's menu that comes after is only kept away
  if (Date.now() - deskHeldAt < 1000) { e.preventDefault(); e.stopPropagation(); return; }
  if (openDeskMenu(e, e.clientX, e.clientY) && touch) { deskHeldAt = Date.now(); swallowUntil = Date.now() + 800; }
});
// the menu key (or Shift+F10) with nothing in particular focused: the menu opens at the top of the desktop
const keyMenuAt = () => { const r = deskMain.getBoundingClientRect(); const gap = parseFloat(getComputedStyle(deskMain).fontSize) || 0; return { x: r.left + gap, y: r.top + gap }; };
document.addEventListener('contextmenu', (e) => {
  if (e.defaultPrevented || ctxMenu) return;
  const t = e.target;
  if (t !== document.body && t !== document.documentElement && t?.id !== 'root' && t !== deskMain) return;
  const at = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : keyMenuAt();
  openDeskMenu(e, at.x, at.y, DESK_MENU_BUTTON);
});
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

/* ---- a finger held on anything else that has a right-click menu: the same menu ---- */

/**
 * An icon on the desktop, a window's bar, a menu of a menu bar, a nav entry, a row of a page: what a right-click opens
 * with a mouse, a hold opens with a finger or a pen. The page does not wait for the browser to make a right-click of
 * a long press (not every one does, and the app's own view may not): after the hold it asks for the menu itself, where
 * the finger is. The empty desktop and the dock have their own hold above; a field keeps the device's own (select, paste).
 */
let anyHold = null;
let anyHoldTimer = 0;
let anyHeldAt = 0;
const dropAnyHold = () => { clearTimeout(anyHoldTimer); anyHold = null; };
document.addEventListener('pointerdown', (e) => {
  dropAnyHold();
  const t = e.target;
  if (e.pointerType === 'mouse' || !e.isPrimary || !t?.closest || emptySpot(t) || dockNode?.contains(t) || t.closest('input, textarea, select, [contenteditable], .fx-ctx')) return;
  anyHold = { x: e.clientX, y: e.clientY, id: e.pointerId, target: t };
  anyHoldTimer = setTimeout(() => {
    const at = anyHold;
    anyHold = null;
    if (!at || !at.target.isConnected) return;
    const before = ctxMenu;
    const beforeRow = rowMenu;
    at.target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, view: window }));
    // a menu opened: nothing the hold began is kept, and the tap the finger lifts into is not a press on what is under it
    if ((ctxMenu && ctxMenu !== before) || (rowMenu && rowMenu !== beforeRow)) { window.getSelection?.()?.removeAllRanges(); anyHeldAt = Date.now(); swallowUntil = Date.now() + 800; }
  }, HOLD_MS);
}, true);
document.addEventListener('pointermove', (e) => { if (anyHold && e.pointerId === anyHold.id && Math.hypot(e.clientX - anyHold.x, e.clientY - anyHold.y) > HOLD_SLOP) dropAnyHold(); }, true);
for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, (e) => { if (anyHold && e.pointerId === anyHold.id) dropAnyHold(); }, true);
// the browser's own long-press menu that comes after a hold which already opened ours is only kept away
document.addEventListener('contextmenu', (e) => { if (e.isTrusted && Date.now() - anyHeldAt < 1000) { e.preventDefault(); e.stopPropagation(); } }, true);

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

// a way in for the keyboard and screen readers: the first stop of the page, shown while it has the focus
const deskMenuButton = $('amberx-deskmenu');
deskMenuButton?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (ctxMenu?.owner === shown?.desktopMenu?.address) { ctxMenu = null; paint(); return; }
  const r = deskMenuButton.getBoundingClientRect();
  if (!openDeskMenu(e, r.left, r.bottom, DESK_MENU_BUTTON)) toast('The desktop menu is not ready yet. Try again in a moment.', 'warning');
});
// the tap a hold-down lifts into opened the menu; it is not also a press on what is under the finger
document.addEventListener('click', (e) => { if (Date.now() < swallowUntil) { swallowUntil = 0; e.preventDefault(); e.stopPropagation(); } }, true);

/* ---- leaving the desktop in the AXF Console app (desktop-leave@1): a triple tap, Back, the hold menu, voice ---- */

/**
 * The bridge the page and the app share (`window.axfNativeHost`). Only inside the app is there anything to leave to:
 * in a plain browser none of it is offered (the menu item and the setting say `onlyIn: 'app'` and are left out).
 */
const nativeHost = window.axfNativeHost ?? null;
const inApp = Boolean(nativeHost);
let nativeInfo;
function leaveSupport() {
  const words = shown?.deskLeave?.words;
  if (!nativeHost) return { can: false, why: words?.browser ?? '' };
  if (nativeInfo === undefined) { try { nativeInfo = JSON.parse(nativeHost.info?.() ?? 'null'); } catch { nativeInfo = null; } }
  const feature = shown?.deskLeave?.bridge?.feature ?? 'leave';
  const known = typeof nativeHost[shown?.deskLeave?.bridge?.method ?? 'leave'] === 'function' && Array.isArray(nativeInfo?.features) && nativeInfo.features.includes(feature);
  return known ? { can: true } : { can: false, why: words?.oldApp ?? '' };
}
/** What only works inside the app is left out of a plain browser's menus and settings. */
const forHere = (it) => inApp || it?.onlyIn !== 'app';
function settingsForHere(page) {
  if (inApp || !page?.sections) return page;
  return { ...page, sections: page.sections.map((sec) => ({ ...sec, settings: (sec.settings ?? []).filter(forHere) })) };
}
/** Put the desktop away: the floating full screen folds to its button, the app goes to what was behind it. An older app says why it cannot. */
function leaveDesktop() {
  if (!inApp) return false;
  const can = leaveSupport();
  if (!can.can) { toast(can.why || 'This AXF Console app cannot put the desktop away.', 'warning'); return false; }
  let raw = null;
  try { raw = nativeHost[shown?.deskLeave?.bridge?.method ?? 'leave'](); } catch { raw = null; }
  let r = null;
  try { r = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { r = null; }
  if (r?.ok === true) return true;
  toast(`${shown?.deskLeave?.words?.failed ?? 'The AXF Console app did not put the desktop away'}: ${r?.error || 'it gave no answer'}.`, 'warning');
  return false;
}

/** The leaves a command asked (voice, REST, MCP) this page has already acted on, or seen when it loaded. */
let leaveSeen = -1;
function heardLeave(dl) {
  const asked = dl?.asked;
  if (!asked) return;
  const n = Number(asked.n) || 0;
  // the first answer is where this page starts: what was asked before it loaded is not news; a host that started again counts from 0
  if (leaveSeen < 0 || n < leaveSeen) { leaveSeen = n; return; }
  if (n > leaveSeen && asked.agoMs >= 0 && asked.agoMs <= (dl.freshMs ?? 10000)) { leaveSeen = n; leaveDesktop(); } else if (n > leaveSeen) leaveSeen = n;
}
// in the app, a leave said anywhere is heard within a moment (one small read, only while the desktop is on screen)
const LEAVE_POLL_MS = 2000;
if (inApp) setInterval(async () => {
  if (document.visibilityState === 'hidden' || !shown?.ok || !shown.deskLeave) return;
  const r = await ask('api/shell/leave');
  if (r?.ok && r.deskLeave) heardLeave(r.deskLeave);
  // the tips asked for, paged or put away somewhere else ("show me the tips" said to the phone): the desktop is drawn again
  if (r?.ok && typeof r.tipsOpen === 'boolean' && (r.tipsOpen !== Boolean(shown.deskTips?.card) || (typeof r.tipsShowing === 'string' && r.tipsShowing !== (shown.deskTips?.card?.tip?.id ?? ''))) && !busy) void draw(true);
}, LEAVE_POLL_MS);

/** Whether something covers the desktop: a dialog, the Settings place, the skin preview, a menu. Taps there are not on empty desktop. */
const deskCovered = () => Boolean(ctxMenu || rowMenu || shown?.settingsPlace?.screen || shown?.skins?.screen || document.querySelector('#amberx-windows .fx-backdrop'));

/* the triple tap: three quick taps on an empty spot, close together; one or two do nothing, a slow or far one starts again */
let taps = [];
let tapDown = null;
deskMain.addEventListener('pointerdown', (e) => {
  tapDown = null;
  if (!inApp || !e.isPrimary || !shown?.deskLeave?.tripleTap || dragging || deskCovered() || !emptySpot(e.target)) { taps = []; return; }
  tapDown = { x: e.clientX, y: e.clientY, at: Date.now(), id: e.pointerId };
}, true);
deskMain.addEventListener('pointerup', (e) => {
  const d = tapDown;
  tapDown = null;
  const T = shown?.deskLeave?.tap ?? { taps: 3, gapMs: 450, slop: 48 };
  // a hold is not a tap (it opens the menu), nor a press that wandered (a drag), nor one under something else
  const held = !d || e.pointerId !== d.id || Date.now() - d.at >= HOLD_MS || Date.now() - deskHeldAt < 1000;
  if (held || Math.hypot(e.clientX - d.x, e.clientY - d.y) > HOLD_SLOP || dragging || !emptySpot(e.target)) { taps = []; return; }
  const last = taps[taps.length - 1];
  if (last && (d.at - last.at > T.gapMs || Math.hypot(d.x - taps[0].x, d.y - taps[0].y) > T.slop)) taps = [];
  taps.push(d);
  if (taps.length < T.taps) return;
  taps = [];
  leaveDesktop();
}, true);
deskMain.addEventListener('pointercancel', () => { tapDown = null; taps = []; }, true);

/**
 * The phone's Back, asked by the app before its own: the menu closes first, then a dialog, then the window on top is
 * put away; with nothing left the answer is `leave` and the app puts the desktop away. An older page that has no
 * answer leaves the app to do what it always did.
 */
window.axfDesktopBack = () => {
  try {
    if (ctxMenu || rowMenu) { focusNext = ctxMenu ? (ctxMenu.back ?? ctxMenu.base) : ''; ctxMenu = null; rowMenu = null; paint(); return 'menu'; }
    const backs = [...document.querySelectorAll('#amberx-windows .fx-backdrop')];
    const top = backs[backs.length - 1]?.querySelector('.fx-dialog');
    if (top) { top.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return 'dialog'; }
    const place = shown?.settingsPlace?.screen?.close ?? shown?.skins?.screen?.bar?.close;
    if (place?.command) { void run(place.command, place.args ?? {}); return 'dialog'; }
    const open = (shown?.workspace?.windows ?? []).filter((w) => !w.minimized);
    if (open.length) {
      const w = open.reduce((a, b) => (b.z > a.z ? b : a));
      void run('amberx.window.minimize', { window: w.key ?? w.app });
      return 'window';
    }
    return 'leave';
  } catch { return 'none'; }
};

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

/* ------------------------------------------------------------------ widgets on the desktop (desktop-widgets@1) */

/**
 * The widgets sit over the wallpaper, beside the icons and under every window, in a layer of their own that takes no
 * press itself (what is under it stays reachable) and ends where the dock begins. The shell says which are on, what
 * each shows and where the person put it; where each sits on this screen is the framework's layout
 * (`layoutWidgets`), asked again whenever the screen turns or changes size. Sizes and places are cells of a grid the
 * stylesheet makes from the look's tokens: nothing here is a length.
 */
const widgetProbe = el('span', 'amberx-widgets__probe', { 'aria-hidden': 'true' });
const widgetLayer = el('div', 'amberx-widgets', { id: 'amberx-widgets', role: 'region', 'aria-label': 'Widgets', 'data-axf-target': 'view:amberx-desktop/part:widgets', hidden: '' }, widgetProbe);
// what a card says is told to a screen reader quietly, when it comes up and when it is paged (never by taking the focus)
const widgetSay = el('p', 'amberx-widgets__say', { role: 'status', 'aria-live': 'polite', 'data-axf-target': 'view:amberx-desktop/part:widgets-said' });
$('amberx-main').parentElement.append(widgetLayer, widgetSay);
let widgetReadTimer = 0;
let widgetSaid = new Map();

/** The grid this screen has above the dock: how many cells across and down, and how big one is (the probe is one cell wide and one gap high). */
function widgetGrid() {
  const p = widgetProbe.getBoundingClientRect();
  const cell = p.width || 1;
  const gap = p.height || 0;
  const W = widgetLayer.clientWidth - gap * 2;
  const H = widgetLayer.clientHeight - gap * 2;
  const cols = Math.max(1, Math.floor((W + gap) / (cell + gap)));
  const rows = Math.max(1, Math.floor((H + gap) / (cell + gap)));
  return { cols, rows, pad: gap, stepX: (W + gap) / cols, stepY: (H + gap) / rows };
}
/** The cells the icons have, so a widget nobody placed keeps clear of them. */
function iconCells(g) {
  const L = widgetLayer.getBoundingClientRect();
  return [...document.querySelectorAll('#amberx-view .amberx-tile')].map((n) => {
    const r = n.getBoundingClientRect();
    const c0 = Math.max(0, Math.floor((r.left - L.left - g.pad) / g.stepX));
    const r0 = Math.max(0, Math.floor((r.top - L.top - g.pad) / g.stepY));
    return { col: c0, row: r0, w: Math.max(1, Math.ceil((r.right - L.left - g.pad) / g.stepX) - c0), h: Math.max(1, Math.ceil((r.bottom - L.top - g.pad) / g.stepY) - r0) };
  });
}
/**
 * The one place the widgets set anything on an element: counts of cells, as custom properties the stylesheet turns
 * into a place and a size from the look's tokens (a widget's column, row, width and height; the layer's columns and
 * rows). Never a length, a colour or a font.
 */
function placeCells(node, cells) {
  for (const [k, n] of Object.entries(cells)) node.style.setProperty(`--amberx-w${k}`, String(Math.round(Number(n) || 0)));
}
const placeWidget = (node, b) => placeCells(node, { col: b.col, row: b.row, w: b.w, h: b.h });

/** A widget's menu (its sizes, where to put it, its own settings, Remove): a right-click, a hold, the menu key, or its More button. */
function openWidgetMenu(e, w, commands, at = null) {
  if (!w.menu?.length) return;
  openCtx(e, `${w.name} widget`, w.address, w.menu, commands, at ? { ...at, back: `${w.address}/button:more`, owner: w.address } : { x: e.clientX, y: e.clientY, back: `${w.address}/button:more`, owner: w.address });
}

/**
 * Drag a widget by finger or mouse: it follows the pointer cell by cell, never leaves the screen, and where it is let
 * go is kept (the cell, and the grid of this screen). A press that did not move is not a drag; a press on one of its
 * buttons is that button's. A widget with pages is swiped: a finger or mouse that sets off sideways over what it
 * shows (not its top line) goes to the next (to the left) or the one before, and the widget stays where it is.
 */
function dragWidget(e, node, w, box, g, commands) {
  if (e.button !== 0 || !e.isPrimary || e.target.closest('button, a, input, select, textarea')) return;
  const x0 = e.clientX; const y0 = e.clientY;
  let moved = false;
  let cell = { col: box.col, row: box.row };
  const pages = w.content?.pages;
  const mayPage = Boolean(pages) && !e.target.closest('.amberx-widget__head');
  let paging = false;
  const move = (m) => {
    if (m.pointerId !== e.pointerId) return;
    if (!moved && !paging && Math.hypot(m.clientX - x0, m.clientY - y0) <= HOLD_SLOP) return;
    if (!moved && !paging && mayPage && Math.abs(m.clientX - x0) > Math.abs(m.clientY - y0) * 1.5) { paging = true; try { node.setPointerCapture(e.pointerId); } catch { /* the pointer is gone */ } }
    if (paging) { m.preventDefault(); return; }
    if (!moved) { moved = true; dragging = true; node.classList.add('is-dragging'); try { node.setPointerCapture(e.pointerId); } catch { /* the pointer is gone */ } }
    m.preventDefault();
    cell = dropCell(box.col + Math.round((m.clientX - x0) / g.stepX), box.row + Math.round((m.clientY - y0) / g.stepY), box.w, box.h, g);
    placeWidget(node, { ...box, ...cell });
  };
  const up = (u) => {
    if (u.pointerId !== e.pointerId) return;
    window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', up, true);
    if (paging) {
      swallowUntil = Date.now() + 400;
      const dx = u.clientX - x0;
      const to = u.type !== 'pointerup' || Math.abs(dx) < HOLD_SLOP * 3 ? null : dx < 0 ? pages.next : pages.previous;
      if (to && commands.get(to.command)) void run(to.command, to.args ?? {});
      return;
    }
    if (!moved) return;
    node.classList.remove('is-dragging');
    dragging = false;
    // the tap the finger lifts into is not a press on what is under it
    swallowUntil = Date.now() + 400;
    const dropped = u.type === 'pointerup' && (cell.col !== box.col || cell.row !== box.row);
    if (!dropped) { placeWidget(node, box); if (paintLater) { paintLater = false; paint(); } return; }
    paintLater = false;
    void run(shown?.deskWidgets?.move ?? 'amberx.widget.move', { widget: w.id, col: cell.col, row: cell.row, cols: g.cols, rows: g.rows });
  };
  // (heard on the window: a small widget is left by a quick hand before it has taken hold of the pointer)
  window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', up, true);
}

/** One widget, drawn from what it shows: its name, then a state, a number, words, rows and buttons, whichever it has. */
function drawWidget(w, box, g, dw, commands, viewing) {
  // axf-asset: desktop-widget:amberx.widget
  const part = (id) => ({ 'data-axf-part': id });
  const press = (x, className, address, label, partId) => {
    const b = commandButton(viewing ? null : commands.get(x.command), x.args ?? {}, className, { address, title: label }, words(label));
    b.setAttribute('data-axf-part', partId);
    return b;
  };
  const more = el('button', 'fx-iconbtn amberx-widget__more', { type: 'button', 'aria-haspopup': 'menu', 'aria-label': `${w.name} widget: size, place, settings, remove`, title: 'Size, place, settings, remove', 'data-axf-target': `${w.address}/button:more`, ...part('more') }, el('span', 'fx-text', { 'aria-hidden': 'true' }, '⋯'));
  more.addEventListener('click', (e) => { const r = more.getBoundingClientRect(); openWidgetMenu(e, w, commands, { x: r.left, y: r.bottom }); });
  const c = w.problem ? null : w.content;
  // a card (desktop-widget@1): which of its pages this is, in its top line, and an X in its corner that puts it away
  const count = c?.pages ? [el('span', 'fx-text fx-muted amberx-widget__count', part('count'), `${c.pages.at} of ${c.pages.of}`)] : [];
  const shut = c?.close && !viewing && commands.get(c.close.command) ? [commandButton(commands.get(c.close.command), c.close.args ?? {}, 'fx-iconbtn amberx-widget__close', { address: `${w.address}/button:close`, title: c.close.label, label: c.close.label }, ...parts(icon('x')))] : [];
  for (const b of shut) {
    b.setAttribute('data-axf-part', 'close');
    // closed by the keyboard, the keyboard is not left nowhere: it goes to the desktop's own menu button
    b.addEventListener('click', (e) => { if (e.detail === 0) focusNext = DESK_MENU_BUTTON; }, true);
  }
  const head = el('header', 'amberx-widget__head', part('head'),
    el('span', 'amberx-widget__icon', { 'aria-hidden': 'true', ...part('icon') }, ...parts(icon(c?.icon ?? w.icon))),
    el('h2', 'fx-heading amberx-widget__name', part('name'), w.name),
    ...count,
    ...(w.menu?.length && !viewing ? [more] : []), ...shut);
  const body = el('div', 'amberx-widget__body', {});
  if (w.problem) {
    // it could not be read: it says so on itself, with the way to ask again; the others are drawn as ever
    body.append(el('p', 'fx-text amberx-widget__problem', { role: 'status', ...part('problem') }, el('span', 'fx-chip', { 'data-tone': 'warning' }, 'Not read'), ' ', w.problem));
    if (w.again && !viewing) body.append(press(w.again, 'fx-btn', `${w.address}/button:again`, 'Try again', 'again'));
  } else if (!c || !(c.state || c.number || c.text || c.rows?.length || c.buttons?.length)) {
    body.append(el('p', 'fx-text fx-muted', { role: 'status', ...part('empty') }, dw.words?.empty ?? 'Nothing to show right now.'));
  } else {
    if (c.state) body.append(el('p', 'amberx-widget__state', part('state'), el('span', 'fx-chip', { 'data-tone': c.state.tone === 'neutral' ? 'muted' : c.state.tone }, c.state.label)));
    if (c.number) body.append(el('p', 'amberx-widget__number', {}, el('span', 'amberx-widget__value', part('number'), String(c.number.value)), ...(c.number.label ? [el('span', 'fx-text fx-muted', part('number-label'), c.number.label)] : [])));
    if (c.text) body.append(el('p', 'fx-text amberx-widget__text', part('text'), c.text));
    if (c.rows?.length) {
      // as many rows as its box has room for (`fitWidget` measures); the rest is a count, never a cut-off line
      const most = c.rows.length;
      const list = el('ul', 'amberx-widget__rows', { 'aria-label': `${w.name}: ${c.rows.length} ${c.rows.length === 1 ? 'row' : 'rows'}`, ...part('rows') });
      for (const r of c.rows.slice(0, most)) {
        const address = `${w.address}/row:${r.id}`;
        const label = el('span', 'fx-text amberx-widget__rowlabel', part('row-label'), r.label);
        const value = r.value ? [el('span', 'fx-text fx-muted amberx-widget__rowvalue', part('row-value'), r.value)] : [];
        const glyph = r.icon ? [el('span', 'amberx-widget__rowicon', { 'aria-hidden': 'true' }, ...parts(icon(r.icon)))] : [];
        // a row with a named press has it as a button at its end; one without a name is pressed itself
        const li = el('li', 'amberx-widget__row', { 'data-axf-target': address, ...part('row') });
        if (r.command && !r.press && !viewing && commands.get(r.command)) {
          const b = rowButton(commands.get(r.command), r.args ?? {}, 'amberx-widget__rowpress', { address: `${address}/button:open`, title: r.label }, ...glyph, label, ...value);
          b.setAttribute('data-axf-part', 'row-press');
          li.append(b);
        } else {
          li.append(...glyph, label, ...value);
          if (r.command && r.press) li.append(press(r, 'fx-btn fx-btn--ghost amberx-widget__rowbtn', `${address}/button:open`, r.press, 'row-press'));
        }
        list.append(li);
      }
      body.append(list);
      // (how many rows there are and how many are drawn: `fitWidget` drops the ones this box has no room for)
      list.setAttribute('data-amberx-rows', String(c.rows.length));
      if (c.rows.length > most) body.append(el('p', 'fx-text fx-muted amberx-widget__rest', part('rest'), `${c.rows.length - most} more`));
    }
  }
  // its buttons keep their own line at the bottom, whatever its words and rows need
  // its pages: the one before and the next, two presses at the start of its bottom line (and a swipe, `dragWidget`)
  const turn = (to, id, label, glyph) => {
    const b = commandButton(viewing || !to ? null : commands.get(to.command), to?.args ?? {}, 'fx-iconbtn amberx-widget__turn', { address: `${w.address}/button:${id}`, title: label, label }, el('span', 'fx-text', { 'aria-hidden': 'true' }, glyph));
    b.setAttribute('data-axf-part', id);
    return b;
  };
  const pager = c?.pages ? [turn(c.pages.previous, 'previous', 'The one before', '‹'), turn(c.pages.next, 'next', 'The next one', '›')] : [];
  const foot = pager.length || c?.buttons?.length ? [el('div', 'fx-row amberx-widget__buttons', part('buttons'), ...pager, ...(c.buttons ?? []).map((b) => press(b, 'fx-btn', `${w.address}/button:${b.id}`, b.label, 'button')))] : [];
  const node = el('section', 'amberx-widget', { 'data-axf-widget': w.id, 'data-axf-asset': dw.asset, 'data-axf-target': w.address, 'data-amberx-wsize': box.size, 'data-axf-part': 'frame', 'aria-label': `${w.name} widget${w.owner === 'desktop' ? '' : `, from ${w.ownerLabel}`}`, tabindex: '0', ...(w.problem ? { 'data-amberx-wstate': 'problem' } : {}), ...(c?.snug ? { 'data-amberx-wsnug': '' } : {}) }, head, body, ...foot);
  placeWidget(node, box);
  if (viewing) return node;
  node.addEventListener('pointerdown', (e) => dragWidget(e, node, w, box, g, commands));
  node.addEventListener('contextmenu', (e) => openWidgetMenu(e, w, commands));
  // the keyboard: the menu key (or Shift+F10) on the widget opens its menu under its name; on a card the arrows turn
  // its pages and Escape is its X
  node.addEventListener('keydown', (e) => {
    const key = e.key === 'ArrowRight' ? c?.pages?.next : e.key === 'ArrowLeft' ? c?.pages?.previous : e.key === 'Escape' && !ctxMenu ? c?.close : null;
    if (key && commands.get(key.command) && !e.defaultPrevented && !e.target.closest('input, select, textarea')) {
      e.preventDefault(); e.stopPropagation();
      focusNext = e.key === 'Escape' ? DESK_MENU_BUTTON : w.address;
      void run(key.command, key.args ?? {});
      return;
    }
    if (e.target !== node || !(e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey) || e.key === 'Enter')) return;
    const r = head.getBoundingClientRect();
    openWidgetMenu(e, w, commands, { x: r.left, y: r.bottom });
  });
  return node;
}

/**
 * What a widget's box has no room for is left out whole, never cut through: rows go from the end, and the count of
 * the ones not drawn says so; then its words are held to one line. Measured, so it holds in every skin and scale.
 */
function fitWidget(node) {
  const body = node.querySelector('.amberx-widget__body');
  const list = body?.querySelector('.amberx-widget__rows');
  const tight = () => body.scrollHeight > body.clientHeight + 1;
  if (!body || !tight()) return;
  if (list) {
    const all = Number(list.getAttribute('data-amberx-rows')) || list.children.length;
    let rest = body.querySelector('.amberx-widget__rest');
    while (tight() && list.children.length > 1) {
      list.lastElementChild.remove();
      if (!rest) { rest = el('p', 'fx-text fx-muted amberx-widget__rest', { 'data-axf-part': 'rest' }, ''); body.append(rest); }
      rest.textContent = `${all - list.children.length} more`;
    }
  }
  if (tight()) node.setAttribute('data-amberx-wtight', '');
}

/** Draw the widgets that are on, each where the layout puts it on this screen; none while a place of the desktop is drawn in the icons' stead. */
function paintWidgets(view, commands) {
  clearTimeout(widgetReadTimer);
  const dw = view?.ok ? view.deskWidgets : null;
  const off = !dw?.widgets?.length || Boolean(view.settingsPlace?.screen || view.skins?.screen);
  widgetLayer.hidden = off;
  // a card that came up or turned its page is said once, quietly; one that went is forgotten, so it is said when it comes back
  const cards = new Map((off ? [] : dw.widgets).filter((w) => w.content?.close && w.content.text && !w.problem).map((w) => [w.id, `${w.name}: ${w.content.text}`]));
  const news = [...cards].filter(([id, text]) => widgetSaid.get(id) !== text).map(([, text]) => text);
  widgetSaid = cards;
  if (news.length) widgetSay.textContent = news.join(' ');
  else if (!cards.size) widgetSay.textContent = '';
  if (off) { widgetLayer.replaceChildren(widgetProbe); return; }
  const g = widgetGrid();
  const form = widgetForm(g.cols);
  placeCells(widgetLayer, { cols: g.cols, rows: g.rows });
  const boxes = layoutWidgets(dw.widgets.map((w) => ({ id: w.id, sizes: w.sizes, size: w.size, place: w.places?.[form], rank: w.rank, snug: Boolean(w.content?.snug) })), g, iconCells(g));
  const viewing = view.desk?.for === 'viewing';
  widgetLayer.replaceChildren(widgetProbe, ...dw.widgets.map((w, i) => drawWidget(w, boxes[i], g, dw, commands, viewing)));
  for (const node of widgetLayer.querySelectorAll('[data-axf-widget]')) fitWidget(node);
  // one that is read by the clock is asked again when it is due (never while something is being pressed, dragged or typed)
  const due = dw.widgets.map((w) => w.dueMs).filter((n) => typeof n === 'number');
  if (!due.length) return;
  const again = () => {
    const at = document.activeElement;
    if (busy || dragging || ctxMenu || rowMenu || armed || (at && ['INPUT', 'TEXTAREA', 'SELECT'].includes(at.tagName)) || document.visibilityState === 'hidden') { widgetReadTimer = setTimeout(again, 5000); return; }
    void draw(true);
  };
  widgetReadTimer = setTimeout(again, Math.max(5000, Math.min(...due) + 250));
}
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
    paintWidgets(null, new Map());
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
  $('amberx-windows').replaceChildren(...windowNodes, ...(skinBack && !covered ? [skinBack] : []), ...(skinOverlay ? [skinOverlay] : []), ...pageOverlays, ...(ctxMenu ? [drawCtx()] : []));
  const deskMenu = $('amberx-deskmenu');
  if (deskMenu) { deskMenu.hidden = !view.desktopMenu?.items?.length; deskMenu.setAttribute('aria-expanded', String(Boolean(ctxMenu) && ctxMenu.owner === view.desktopMenu?.address)); }
  // the widgets, over the wallpaper and under the windows: laid out once the icons and the dock are in place
  paintWidgets(view, commands);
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

stamp();
paintLoading();
void draw();
