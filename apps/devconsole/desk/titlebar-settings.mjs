/* ------------------------------------------------------------------ an app's Title bar section (desktop-titlebar-edits@1) */

/**
 * The Title bar section at the end of every app's and every plugin's settings page: what is in the bar's slots (left,
 * middle, right), in order, and what can be added (its logo and name, a title that changes with what is open, a
 * status badge, a count, progress, a clock, the account, the settings gear, a search box, a button or a menu of the
 * app's own commands; the Add list is the framework's drop-down). Each piece can be moved up or down (left or right
 * in the bar), into another slot, hidden, shown again or taken off; one
 * button puts the app's own bar back. Each app's bar is its own, kept on axHub for the signed-in person.
 *
 * Every press is one of the shell's commands (`amberx.titlebar.*`), the same one voice, REST and MCP run; the answer
 * draws the page again and the window's bar follows at once, in place (the window library merges the edits: an open
 * menu of the bar stays open, the cursor stays in its search box). The window's own buttons (Close, Minimize,
 * Maximize) are not pieces: nothing here can take them off, move them or cover them.
 *
 * What is listed is what the window draws: `titleBarOwnLayout` (the app's manifest, or the framework's default bar)
 * with `mergeTitleBarEdits` over it, both the framework's (core/desktop-titlebar.ts, from the window library).
 */

/** What each kind of piece is called here, in the words the shell's commands use (desktop-titlebar-edits@1). */
const TITLE_BAR_KIND_NAMES = {
  'logo-name': 'Logo and name', title: 'Title', badge: 'Status badge', count: 'Count', progress: 'Progress', clock: 'Clock',
  search: 'Search box', button: 'Button', menu: 'Menu', widget: 'Banner widget', account: 'Account', gear: 'Settings gear',
};
const TITLE_BAR_SLOT_NAMES = { left: 'Left', middle: 'Middle', right: 'Right' };
/** What a kind of piece shows, said where it can be added. */
const TITLE_BAR_KIND_HINTS = {
  'logo-name': 'The app\'s logo and its name', title: 'What is open: the photo, plan or file', badge: 'A word that says how things stand',
  count: 'A number the app keeps up to date', progress: 'How far something has got', clock: 'The time', account: 'Who is signed in', gear: 'Opens these settings',
};
/** The pieces that need nothing more than their kind. */
const TITLE_BAR_PLAIN_KINDS = ['logo-name', 'title', 'badge', 'count', 'progress', 'clock', 'account', 'gear'];
/** So many of an app's own commands are offered as a button, and held by a menu, at most. */
const TITLE_BAR_OFFER_MAX = 12;

const titlePieceName = (p) => p.label ?? TITLE_BAR_KIND_NAMES[p.kind] ?? p.id;
const titleSlug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'x';

/** The app's or plugin's bar as the window draws it: its own, with the person's edits over it. */
function titleBarNow(view, app) {
  const info = onDesktop.apps.get(app);
  const own = titleBarOwnLayout(info?.titleBar ?? null, null);
  const edits = view.titleBarEdits?.[app] ?? [];
  return { own, now: mergeTitleBarEdits(own, edits, null), edited: edits.length > 0 };
}

/** What can be added to this app's bar: every plain kind, a button or a menu of its own commands, its search. */
function titleBarOffers(app, label, now, commands) {
  const have = new Set(TITLE_BAR_SLOTS.flatMap((s) => now[s].map((p) => p.id)));
  const offers = TITLE_BAR_PLAIN_KINDS.map((k) => ({ id: `kind:${k}`, label: TITLE_BAR_KIND_NAMES[k], hint: have.has(k) ? 'Already in the bar' : TITLE_BAR_KIND_HINTS[k], group: 'Pieces', disabled: have.has(k), piece: k }));
  // the app's own commands (never the shell's own, never another app's): each can be a button, and all of them a menu
  const own = [...commands.values()].filter((c) => c.owner === app && !/\.(?:screen|settings\.[a-z.-]+)$/.test(c.id)).slice(0, TITLE_BAR_OFFER_MAX);
  const search = own.find((c) => /\.(?:search|find)$/.test(c.id));
  if (search) offers.push({ id: 'kind:search', label: TITLE_BAR_KIND_NAMES.search, hint: have.has('search') ? 'Already in the bar' : `Sends what is typed to "${search.label}"`, group: 'Pieces', disabled: have.has('search'), piece: { kind: 'search', label: 'Search', command: search.id } });
  for (const c of own) {
    const id = `btn-${titleSlug(c.id.slice(app.length + 1))}`;
    offers.push({ id: `button:${c.id}`, label: c.label, hint: have.has(id) ? 'Already in the bar' : 'A button that runs it', group: 'Buttons', disabled: have.has(id), piece: { kind: 'button', id, label: c.label, command: c.id } });
  }
  if (own.length) offers.push({ id: 'menu', label: `${label} menu`, hint: have.has('menu') ? 'Already in the bar' : `A menu of ${label}'s commands`, group: 'Menus', disabled: have.has('menu'), piece: { kind: 'menu', label, items: own.map((c) => ({ id: titleSlug(c.id.slice(app.length + 1)), label: c.label, command: c.id })) } });
  return offers;
}

/**
 * The section itself, for the app or plugin `app` called `label`. `base` is its settings page's address: every button
 * is `<base>/button:titlebar-…`, so it is reached by voice, REST and MCP by the same address.
 */
function drawTitleBarSection(view, app, label, commands, base) {
  const { now, edited } = titleBarNow(view, app);
  const C = (id) => commands.get(`amberx.titlebar.${id}`);
  if (!C('add')) return null;
  const at = (what) => `${base}/button:titlebar-${what}`;
  // (a button's words stay on one line: a narrow row wraps whole buttons, never the letters of one)
  const press = (id, args, what, title, text, className = 'fx-btn fx-btn--quiet fx-btn--sm') => commandButton(C(id), { app, ...args }, className, { address: at(what), title }, words(text, 'fx-text fx-text--truncate'));

  const slots = TITLE_BAR_SLOTS.map((slot) => {
    const list = now[slot];
    const rows = list.map((p, i) => {
      const name = titlePieceName(p);
      // up: before the one above it; down: before the one after the next (at the end when there is none)
      const up = i > 0 ? press('move', { id: p.id, slot, before: list[i - 1].id }, `${p.id}-up`, `Move ${name} left`, 'Up') : null;
      const down = i < list.length - 1 ? press('move', { id: p.id, slot, ...(list[i + 2] ? { before: list[i + 2].id } : {}) }, `${p.id}-down`, `Move ${name} right`, 'Down') : null;
      // into another part of the bar: a button for each of the other two, at its end
      const moveTo = TITLE_BAR_SLOTS.filter((x) => x !== slot).map((x) => press('move', { id: p.id, slot: x }, `${p.id}-to-${x}`, `Move ${name} to the ${TITLE_BAR_SLOT_NAMES[x].toLowerCase()} of the bar`, `To ${TITLE_BAR_SLOT_NAMES[x].toLowerCase()}`));
      // one row per piece: its name (and whether it is hidden or his), then its changes on one line; on a phone the
      // changes go under the name
      return el('div', 'fx-row fx-row--between fx-row--wrap', { role: 'listitem', 'data-axf-titlebar-row': p.id, 'data-axf-titlebar-slot': slot, 'data-axf-hidden': p.hidden ? 'true' : undefined },
        el('span', 'fx-row fx-row--tight', {}, words(name, p.hidden ? 'fx-text fx-muted' : 'fx-text fx-text--strong'), ...(p.hidden ? [el('span', 'fx-chip', {}, 'Hidden')] : []), ...(p.from === 'person' ? [el('span', 'fx-chip', {}, 'Added by you')] : [])),
        el('span', 'fx-row fx-row--tight fx-row--wrap', { role: 'group', 'aria-label': `${name}: change it` },
          ...parts(up, down), ...moveTo,
          p.hidden ? press('show', { id: p.id }, `${p.id}-show`, `Show ${name} again`, 'Show') : press('hide', { id: p.id }, `${p.id}-hide`, `Hide ${name}`, 'Hide'),
          press('remove', { id: p.id }, `${p.id}-remove`, `Take ${name} off the bar`, 'Take off')));
    });
    return el('div', 'fx-stack fx-stack--xs', { 'data-axf-titlebar-slot-list': slot },
      el('h4', 'fx-text fx-text--sm fx-muted', {}, TITLE_BAR_SLOT_NAMES[slot]),
      rows.length ? el('div', 'fx-stack fx-stack--xs', { role: 'list', 'aria-label': `${TITLE_BAR_SLOT_NAMES[slot]} of the bar` }, ...rows) : el('p', 'fx-text fx-text--sm fx-muted', {}, 'Nothing here.'));
  });

  const offers = titleBarOffers(app, label, now, commands);
  const add = deskPick({
    options: [{ id: '', label: 'Add to the title bar…', disabled: true }, ...offers],
    value: '', label: `Add a piece to ${label}'s title bar`, size: 'sm', address: at('add'), command: C('add')?.id,
    onPick: (id) => { const o = offers.find((x) => x.id === id); if (o && !o.disabled) void run(C('add').id, { app, piece: o.piece, slot: 'right' }); },
  });
  const reset = edited && C('reset')
    ? press('reset', {}, 'reset', `Put ${label}'s own title bar back: everything you changed in it goes`, 'Back to the app\'s own', 'fx-btn')
    : el('p', 'fx-text fx-muted', { 'data-axf-titlebar-own': app }, `This is ${label}'s own title bar.`);

  // axf-asset: page:amberx.settings#titlebar
  return el('section', 'fx-card', { 'aria-label': 'Title bar', 'data-axf-settings-section': 'titlebar', 'data-axf-titlebar-settings': app, 'data-axf-target': `${base}/part:titlebar` },
    el('div', 'fx-card__head', {}, el('h3', 'fx-heading', {}, 'Title bar')),
    el('div', 'fx-card__body fx-stack', {},
      el('p', 'fx-text fx-muted', {}, `What ${label}'s title bar holds, left to right. Close, Minimize and Maximize always stay, whatever is added. This bar is yours: other apps keep their own.`),
      ...slots,
      el('div', 'fx-row fx-row--between fx-row--wrap', { role: 'group', 'aria-label': 'Add or go back' }, add, reset)));
}
