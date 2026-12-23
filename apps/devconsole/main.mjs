/**
 * The AmberX desktop in a browser (devconsole.amberxai.com): draws what the shell says and runs its commands.
 *
 * Everything shown comes from `GET /api/shell` (amberx-host@1): an icon per installed app, the windows apps are open
 * in, each open app's own app menu and nav (amberx-app@1: they come with its manifest), the apps that can be installed,
 * each app's settings screen (amberx-app-settings@1: Appearance with the preset themes and Override axHub),
 * the dock (pinned and open apps), the look in force and edit mode (amberx-edit@1: each open app's menus, nav and
 * layout as they were edited and, while it is on, the pieces that can be tapped and the bar of changes; the
 * selection matrix, amberx-edit-landing@1: every logged tweak with a checkbox, to land just the checked ones). Which windows are open, where they are, which is on top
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
  // `o.inert`: drawn as it is, but a press is not its own (edit mode: a tap on it picks it as a piece instead)
  if (o.inert) return b;
  if (command) b.addEventListener('click', (e) => { e.stopPropagation(); void run(command.id, args); });
  else b.disabled = true;
  return b;
}
const words = (text, className = 'fx-text') => el('span', className, {}, text);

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
    group('Land', ...(bar.land ? [button(bar.land, 'fx-btn fx-btn--primary')] : []), ...(bar.cancel ? [button(bar.cancel)] : []), button(bar.close)));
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
function drawAppMenu(w, menu, commands, editing) {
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
    else b.addEventListener('click', (e) => { e.stopPropagation(); openMenu = isOpen ? '' : key; paint(); });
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
      else b.addEventListener('click', (e) => { e.stopPropagation(); pressItem(item); });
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
    } else if (section.label) box.append(el('div', 'fx-nav__label', {}, section.label));
    // each entry is a button of the skin's own button style, like every other button of the page
    if (!folded) {
      for (const item of section.items) {
        box.append(asPiece(commandButton(commands.get(item.command), {}, 'fx-btn fx-btn--quiet', { address: item.address, title: item.label, inert: Boolean(editing) }, ...parts(icon(item.icon), words(item.label, 'fx-text fx-text--truncate'))), editing, item.piece, commands));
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
function drawSettings(w, screen, commands, edited, editing) {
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
    // a section made to collapse (an asset change) is folded under its heading; Show opens it until the page is loaded again
    const made = edited?.sections?.[section.id];
    const key = `${screen.app}/section/${section.id}`;
    const folded = made?.collapsed === true && (editing || !unfolded.has(key));
    const head = [el('h3', 'fx-heading', {}, section.label)];
    if (made?.collapsed && !editing) {
      const fold = el('button', 'fx-btn fx-btn--ghost', { type: 'button', 'aria-expanded': String(!folded), 'data-axf-target': made.address }, words(folded ? 'Show' : 'Hide'));
      fold.addEventListener('click', (e) => { e.stopPropagation(); if (folded) unfolded.add(key); else unfolded.delete(key); paint(); });
      head.push(fold);
    } else if (section.reset && !folded) head.push(actionButton(section.reset, commands, 'fx-btn fx-btn--ghost', {}, words(section.reset.label)));
    nodes.push(asPiece(el('section', 'fx-card', { 'aria-label': section.label, 'data-axf-settings-section': section.id, 'data-fx-collapsible': made?.collapsed ? (folded ? 'closed' : 'open') : undefined },
      el('div', 'fx-card__head', {}, ...head),
      ...(folded ? [] : [el('div', 'fx-card__body fx-stack', {}, ...here.map((s) => drawSetting(s, commands)))])), editing, made?.piece, commands));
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
  // the app's screen as it was edited (amberx-edit@1: asset changes saved on axHub), and, while edit mode is on, its pieces
  const edited = editedOf(view, w.app);
  const editing = editingOf(view, w.app);
  // the selection matrix (amberx-edit-landing@1): the Changes button of the edit bar and, while it shows, the list
  const landing = view.landing?.apps?.[w.app] ?? null;
  // the screen itself stands for the layout: a tap on it in edit mode picks where the nav sits and whether the menu bar shows
  const screen = asPiece(el('div', 'fx-stack fx-stack--sm', { 'data-axf-target': edited?.layout?.address },
    el('p', 'fx-text', {}, 'This app has no screen here yet.'),
    ...(mine.length ? [el('p', 'fx-text fx-text--sm fx-muted', {}, `It answers to: ${mine.join(', ')}.`)] : [])), editing, edited?.layout?.piece, commands);
  // where the nav sits is the layout's to say; on a narrow screen the stylesheet lays a nav out as a strip, so it goes above the screen
  const side = root.hasAttribute('data-fx-narrow') ? 'top' : edited?.layout?.nav ?? 'left';
  const navCell = () => el('div', 'fx-split__cell', {}, drawAppNav(w, own.nav, commands, editing, side));
  const screenCell = () => el('div', 'fx-split__cell fx-grow', {}, screen);
  const node = el('section', `fx-window${w.focused ? ' is-focused' : ''}${w.maximized ? ' is-maximized' : ''}`, { role: 'dialog', 'aria-label': w.label, 'data-axf-target': w.address, 'data-axf-window': w.app, 'data-axf-nav-side': side },
    el('header', 'fx-window__title', {}, el('span', 'fx-window__name', {}, w.label), controls),
    ...(editing?.bar ? [drawEditBar(w, editing, commands, landing?.toggle)] : []),
    ...(own?.menu?.menus?.length && edited?.layout?.showMenubar !== false ? drawAppMenu(w, own.menu, commands, editing) : []),
    el('div', 'fx-window__body', {}, landing?.matrix ? drawMatrix(w, landing.matrix, commands) : settings?.open ? drawSettings(w, settings, commands, edited, editing) : own?.nav && !own.nav.empty
      ? el('div', `fx-split ${side === 'top' ? 'fx-split--v' : 'fx-split--h'}`, {}, ...(side === 'right' ? [screenCell(), navCell()] : [navCell(), screenCell()]))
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
  // edit mode (amberx-edit@1): one press flips it; on, every piece of an open app's screen can be tapped and changed
  const toggle = view.edit?.toggle;
  if (toggle) group.append(commandButton(commands.get(toggle.command), toggle.args, toggle.on ? 'fx-btn fx-btn--primary' : 'fx-btn fx-btn--quiet', { address: toggle.address, title: toggle.hint, label: toggle.on ? 'Edit mode is on: leave it' : 'Edit mode', pressed: toggle.on }, ...parts(icon('layers'), words(toggle.label))));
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
