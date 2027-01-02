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
// the framework's drop-down (dropdown@1), its file as it is: every drop-down on the desktop (desk/pick.mjs)
import { closeOpenDropdown, createDropdown, setDropdownDress } from './dropdown.mjs';
// the framework's window and dialog library (window-frame@1, framework/libs/windows), bundled whole: every window on
// the desktop (desk/windows.mjs) and every dialog (desk/page.mjs), in one layer
// the same bundle carries the one layout engine (desktop-layout@1: where a window's pieces go) and the title bar's
// own merge of the person's edits (desk/windows.mjs, desk/titlebar-settings.mjs)
// the framework's polish library (polish@1, framework/libs/polish), bundled whole (one copy of it on the page): every
// control's press, lift and glow, page slides, collapsible sections, badges, done / failed / waiting, the page shimmer
// and the little sounds; and what lists, grids, cards, tiles and pictures wear and how their rows move
// (desk/polish-lists.mjs)
import {
  pageLoaded, pageLoading, polishClass, setPolish, sweepControls, wearPolish,
  polishDelay, polishLineBone, polishListEmpty, polishLists, polishLoadingGroup, polishLoadingIn, polishMarkList, polishMarkRow,
  polishSayIn, polishStartLists, polishWear,
} from './polish.mjs';
// and the polish library's part for windows, menus and drop-downs (lib-polish): how they move and sit in depth
// (desk/menus.mjs: `deskPolish`; the drop-down is handed its dress below)
import { TITLE_BAR_SLOTS, createRedrawn, createWindows, decideLayout, dropdownDress, mergeTitleBarEdits, titleBarClockParts, titleBarOwnLayout } from './windows.mjs';

const $ = (id) => document.getElementById(id);
const root = document.documentElement;

//@ This file is the start of the page's script. Each `//@part` line below is one part of it, a file of its own in
//@ desk/: the host puts that file where its line is and serves the whole as /main.mjs (page-parts.mjs, amberx-page-parts@1),
//@ so the parts share this one module, in this order. A line that starts with `//@` is never served. What each part
//@ holds: desk/README.md. Two pieces are still here: the skin preview's screen and an app's menu bar (see the README).
//@part desk/shell.mjs
//@part desk/look.mjs
//@part desk/commands.mjs
//@part desk/polish.mjs
//@part desk/pick.mjs
//@part desk/toolbar.mjs
//@part desk/text-field.mjs
//@part desk/states.mjs
//@part desk/polish-lists.mjs
//@part desk/edit.mjs
//@part desk/skins.mjs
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
    bar, cards, sampleDesktop(screen), text, buttons, fields, tables, rows, menus, tabs, dialogs, toolbars, cardsOf,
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

//@part desk/settings.mjs
//@part desk/menus.mjs
//@part desk/icons.mjs
//@part desk/wallpaper.mjs
//@part desk/app-menus.mjs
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
    const drop = el('div', 'fx-popover fx-dropdown', {}, list);
    // it unfolds from the bar's button, once (a draw makes it again; it does not come in again)
    deskPolish.menu(drop, bar.querySelector('.fx-menubar__btn.is-open'), `menubar:${w.key ?? w.app}:${open.id}`);
    nodes.push(el('div', 'fx-menubar__item', {}, drop));
  }
  return nodes;
}

//@part desk/app-settings.mjs
//@part desk/titlebar-settings.mjs
//@part desk/files.mjs
//@part desk/settings-list.mjs
//@part desk/panes.mjs
//@part desk/answer.mjs
//@part desk/page.mjs
//@part desk/skin-cards.mjs
//@part desk/windows.mjs
//@part desk/dock.mjs
//@part desk/draw.mjs
//@part desk/desk-menu.mjs
//@part desk/dock-menu.mjs
//@part desk/hold.mjs
//@part desk/dock-hide.mjs
//@part desk/menu-button.mjs
//@part desk/leave.mjs
//@part desk/tips.mjs
//@part desk/widgets.mjs
//@part desk/tab-name.mjs
//@part desk/view.mjs
stamp();
paintLoading();
void draw();
