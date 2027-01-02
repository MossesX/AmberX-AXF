/**
 * The Users page, as a page@1 document (the framework's page engine, taken from the shell: `ctx.engines`).
 *
 * One page, top to bottom in the order that matters:
 *
 *   head      how many people, whether AmberX is open to them, and Add a person
 *   note      a person who is ready to add (one tap), when there is one
 *   note      what stands in the way, when something does: axHub's own list could not be read; AmberX is closed
 *   toolbar   search, and a filter by status
 *   section   everybody, in a card of its own with how many: who, their status as a word, when they were last
 *             seen, their apps, the room their files take. A row opens in place with the facts and every press that
 *             works on that person; its menu holds the same presses in submenus
 *   section   what a new account starts with: the starter apps and the room for files
 *   section   what was done to accounts, newest first
 *
 * and one dialog at a time: the form to add a person, the temporary password (shown once), or the question before a
 * person is removed (with the copy of their data). Every press is one of the shell's registered commands. A narrow
 * window (a phone) gets the same page with two columns.
 *
 * The shared pieces it wears (the polish library through the desktop's page drawing, framework/libs/polish), and no
 * bare part of its own: the page head as its header; every grid in a section card; every grid with an empty state of
 * its own (never a blank grid); the error state with Try again when the accounts cannot be read.
 */
import type { PluginContext } from '../../../../framework/core/amberx-plugin-contract';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Rec = Record<string, any>;
export const PLUGIN = 'users';
export const PAGE_ADDRESS = `view:amberx-desktop/panel:${PLUGIN}`;
export const PAGE_ASSET = 'page:users.screen';
const SHELL_USERS = 'amberx.users';

/** A person as the accounts answer them (amberx-people@1 `PersonView`). */
export interface Person {
  account: string; username: string; name: string; role: 'owner' | 'user'; status: string; statusWord: string; about: string;
  pausedHere: boolean; hubDisabled?: boolean; hubId?: string; you: boolean; since: string; seen: string;
  apps: Array<{ id: string; name: string }>; bytes: number; limit: number;
}
export interface Listing {
  people: Person[];
  hub: { reached: boolean; has: boolean; page: string; why: string; readOnly?: string };
  offered: Array<{ id: string; name: string }>;
  open: boolean; starter: string[]; defaultRoom: number; log: Rec[];
}
export type Dialog = { kind: 'add' } | { kind: 'secret' } | { kind: 'remove'; username: string };
export interface Ui { open: string; search: string; filter: string; dialog: Dialog | null }

export const FILTERS = Object.freeze([
  { id: 'all', label: 'Everybody' }, { id: 'active', label: 'Active' }, { id: 'paused', label: 'Paused' }, { id: 'invited', label: 'Invited' },
] as const);

export const HELP = Object.freeze([
  'Users lists everybody who has an account. The accounts themselves are on axHub; this screen works on them with your own axHub sign-in.',
  'Add a person makes their account with a temporary password, shown once. They pick their own the first time they sign in.',
  'Pause stops a person from signing in and keeps everything they have. Let back in undoes it.',
  'Remove asks first and offers a copy of their data. Then the account is deleted on axHub and what they saved here goes.',
  'View as opens their desktop the way they see it. Nothing can be changed from there, and it is written down that you looked.',
  'Everything here can be said: "add the user james", "pause the user james", "limit the user james to 2 gb", "view as the user james".',
]);

const TONES: Record<string, string> = { owner: 'accent', active: 'success', invited: 'accent', expired: 'warning', paused: 'warning', new: 'muted' };
const ROOMS = Object.freeze(['500 MB', '1 GB', '2 GB', '5 GB', '10 GB']);
const SHOWN = 100;
const LOG_SHOWN = 8;

const cut = (v: unknown, n: number): string => { const t = String(v ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const act = (id: string, label: string, command: string, args: Rec = {}, more: Rec = {}): Rec => ({ id, label, command: command.includes('.') && command.startsWith('amberx.') ? command : `${PLUGIN}.${command}`, ...(Object.keys(args).length ? { args } : {}), ...more });

export function room(bytes: number): string {
  const b = Math.max(0, Number(bytes) || 0);
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(b >= 10 * 1024 ** 3 ? 0 : 1).replace(/\.0$/, '')} GB`;
  if (b >= 1024 ** 2) return `${Math.round(b / 1024 ** 2)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return b ? `${b} bytes` : 'Nothing';
}

/** When something happened, in plain words. */
export function ago(iso: string, at: number): string {
  const t = Date.parse(iso);
  if (!iso || !Number.isFinite(t)) return 'Never';
  const s = Math.max(0, Math.round((at - t) / 1000));
  if (s < 600) return 'Just now';
  if (s < 3600) return `${Math.round(s / 60)} minutes ago`;
  if (s < 86400) { const h = Math.round(s / 3600); return `${h} hour${h === 1 ? '' : 's'} ago`; }
  if (s < 86400 * 30) { const d = Math.round(s / 86400); return d === 1 ? 'Yesterday' : `${d} days ago`; }
  return `On ${iso.slice(0, 10)}`;
}

const called = (p: Person) => cut(p.name || p.username, 60);
const matches = (p: Person, ui: Ui): boolean => {
  if (ui.filter === 'active' && p.status !== 'active' && p.status !== 'owner') return false;
  if (ui.filter === 'paused' && p.status !== 'paused') return false;
  if (ui.filter === 'invited' && !['invited', 'expired', 'new'].includes(p.status)) return false;
  const q = ui.search.toLowerCase();
  return !q || p.username.includes(q) || p.name.toLowerCase().includes(q) || p.statusWord.toLowerCase().includes(q);
};

/** Every press that works on one person, grouped as its menu shows them. `scope` keeps ids apart where both are drawn. */
function pressesOf(p: Person, l: Listing, scope: string): { main: Rec[]; menu: Rec[] } {
  const who = { user: p.username };
  const n = called(p);
  const id = (x: string) => `${scope}-${x}-${p.username}`;
  if (p.role === 'owner') {
    const out = p.you ? [act(id('signout'), 'Sign out my other browsers', 'signout', who, { say: true, confirm: 'Sign out every other browser of yours? This one stays signed in. Press again to do it.' })] : [];
    return { main: out, menu: out };
  }
  const here = Boolean(p.account);
  const view = here ? [act(id('view'), `View as ${n}`, 'viewas', who, { say: true, hint: 'Opens their desktop the way they see it, in a new tab. Nothing can be changed there, and it is written down.' })] : [];
  const signin = [
    act(id('password'), 'Reset password', 'password.reset', who, { confirm: `Give ${n} a new temporary password? The one they have stops working. Press again to do it.`, hint: 'A new temporary password, shown once' }),
    act(id('signout'), 'Sign out everywhere', 'signout', who, { say: true, confirm: `Sign ${n} out of every browser and device? Press again to do it.` }),
  ];
  const has = new Set(p.apps.map((a) => a.id));
  const apps = here ? l.offered.map((a) => (has.has(a.id)
    ? act(id(`take-${a.id}`), `Take off ${a.name}`, 'uninstall', { ...who, app: a.id }, { say: true, confirm: `Take ${a.name} off the desktop of ${n}? What they saved in it goes with it. Press again to do it.` })
    : act(id(`give-${a.id}`), `Install ${a.name}`, 'install', { ...who, app: a.id }, { say: true }))) : [];
  const rooms = here ? [
    ...ROOMS.map((r) => act(id(`room-${r.replace(/\s+/g, '').toLowerCase()}`), r, 'limit', { ...who, room: r.toLowerCase() }, { say: true, on: room(p.limit) === r })),
    act(id('room-default'), `The usual (${room(l.defaultRoom)})`, 'limit', { ...who, room: 'default' }, { say: true }),
  ] : [];
  const pause = p.status === 'paused'
    ? act(id('resume'), 'Let back in', 'resume', who, { say: true, hint: 'They can sign in again, with everything as they left it' })
    : act(id('pause'), 'Pause', 'pause', who, { say: true, confirm: `Pause ${n}? They cannot sign in until you let them back in. Everything they have is kept. Press again to pause.`, hint: 'Stops sign-in and keeps everything they have' });
  const remove = act(id('remove'), 'Remove…', 'remove.ask', who, { tone: 'danger', hint: 'Asks first, and offers a copy of their data' });
  return {
    main: [...view, pause, ...signin, remove],
    menu: [
      ...view,
      { id: id('m-signin'), label: 'Sign-in', items: signin },
      ...(apps.length ? [{ id: id('m-apps'), label: 'Apps', items: apps }] : []),
      ...(rooms.length ? [{ id: id('m-room'), label: 'Room for files', items: rooms }] : []),
      { separator: true }, pause, remove,
    ],
  };
}

function detailOf(p: Person, l: Listing, at: number): Rec[] {
  const here = Boolean(p.account);
  const facts: Rec[] = [
    { label: 'Status', value: p.about, chip: { label: p.statusWord, tone: TONES[p.status] ?? '' } },
    { label: 'Username on axHub', value: p.username },
    { label: 'Account since', value: p.since ? p.since.slice(0, 10) : 'Not known' },
    ...(p.role === 'owner' ? [] : [{ label: 'Last seen here', value: here ? ago(p.seen, at) : 'Has not opened AmberX yet' }]),
    ...(p.role === 'user' ? [
      { label: 'Apps on their desktop', value: p.apps.length ? cut(p.apps.map((a) => a.name).join(', '), 300) : here ? 'None' : 'Starts with the starter set' },
      { label: 'Room their files take', value: here ? `${room(p.bytes)} of ${room(p.limit)}` : `Nothing yet (${room(l.defaultRoom)} to start with)` },
    ] : []),
  ];
  const { main } = pressesOf(p, l, 'd');
  return [
    { kind: 'facts', id: `facts-${p.username}`, items: facts },
    ...(here && p.role === 'user' ? [{
      kind: 'form', id: `room-${p.username}`, label: `Room for the files of ${called(p)}`, inline: true,
      fields: [{ id: 'room', kind: 'text', label: 'Room for files', value: room(p.limit), max: 20, hint: 'For example 500 MB or 2 GB. Saved when you leave the field.', save: act(`save-room-${p.username}`, 'Save', 'limit', { user: p.username }, { say: true }) }],
    }] : []),
    ...(main.length ? [{ kind: 'actions', id: `acts-${p.username}`, items: main }] : []),
  ];
}

function dialogOf(ui: Ui, l: Listing | null, secret: Rec | null): Rec | null {
  const close = act('close', 'Close', 'dialog.close');
  if (secret) {
    const n = secret.name || secret.username;
    return {
      id: 'secret', title: `Temporary password for ${n}`, size: 'small', asset: 'dialog:users.temporary-password',
      text: `Give this to ${n}. It works for ${secret.days} days, and they have to pick a password of their own the first time they sign in. It is shown this once and kept nowhere here: if it gets lost, reset the password.`,
      blocks: [
        { kind: 'facts', id: 'secret-facts', items: [{ label: 'Sign-in name', value: secret.username }, { label: 'Signs in at', value: 'axhub.amberxai.com' }] },
        { kind: 'text', id: 'secret-password', text: secret.password, mono: true },
      ],
      actions: [act('copy', 'Copy', 'password.copy', {}, { say: true, hint: 'Puts the temporary password on the clipboard' }), act('done', 'Done', 'password.done', {}, { tone: 'primary' })],
      close: act('close', 'Done', 'password.done'),
    };
  }
  if (ui.dialog?.kind === 'add') {
    return {
      id: 'add', title: 'Add a person', size: 'small', asset: 'dialog:users.add',
      text: 'Their account is made on axHub with a temporary password, which you see once. They pick their own the first time they sign in.',
      blocks: [{
        kind: 'form', id: 'add', label: 'Add a person',
        fields: [
          { id: 'username', kind: 'text', label: 'Username', required: true, max: 32, placeholder: 'james', hint: 'What they sign in with: lower-case letters, digits, dots or dashes.', wide: true },
          { id: 'name', kind: 'text', label: 'Name', max: 80, placeholder: 'James', wide: true },
          { id: 'email', kind: 'text', label: 'Email (optional)', max: 200, wide: true },
        ],
        actions: [act('add', 'Add', 'add', {}, { tone: 'primary', fields: ['username', 'name', 'email'] }), act('cancel', 'Cancel', 'dialog.close')],
      }],
      close,
    };
  }
  if (ui.dialog?.kind === 'remove') {
    const p = l?.people.find((x) => x.username === (ui.dialog as { username: string }).username);
    if (!p) return null;
    const n = called(p);
    const who = { user: p.username };
    const onHub = Boolean(l?.hub.reached && p.hubId);
    const things = [p.apps.length ? `${p.apps.length} app${p.apps.length === 1 ? '' : 's'} on their desktop` : '', p.bytes ? `${room(p.bytes)} of files` : '', 'their settings and their look'].filter(Boolean).join(', ');
    return {
      id: 'remove', title: `Remove ${n}?`, size: 'small', asset: 'dialog:users.remove',
      text: `This deletes the account of ${n}${onHub ? ' on axHub' : ''} and everything they saved here: ${things}. It cannot be taken back from this screen. To only stop them for now, pause them instead.`,
      blocks: [
        ...(p.account ? [{ kind: 'note', id: 'copy', title: 'Keep a copy first?', text: `A copy is one file with everything ${n} saved here and a list of their files. It is saved to this device.`, actions: [act('export', 'Save a copy of their data', 'export', who, { say: true })] }] : []),
        ...(onHub ? [] : [{ kind: 'note', id: 'hub', tone: 'warning', title: 'The account on axHub is not deleted from here', text: `${cut(l?.hub.why || 'axHub\'s own list could not be read.', 300)} Delete the account on axHub's own users page; "Remove what is here" then removes what they saved on AmberX.`, actions: [act('hub', 'Open axHub\'s users page', 'hub', {}, { say: true })] }]),
      ],
      actions: [
        act('cancel', 'Keep them', 'dialog.close'),
        ...(p.status !== 'paused' ? [act('pause', 'Pause instead', 'pause', who, { say: true })] : []),
        onHub
          ? act('remove', `Remove ${n}`, 'remove', who, { tone: 'danger', say: true, confirm: `Last check: remove ${n} and everything they saved, for good? Press again to remove.` })
          : act('remove-here', 'Remove what is here', 'remove', { ...who, hereOnly: true }, { tone: 'danger', say: true, confirm: `Last check: remove everything ${n} saved here, for good? Press again to remove.`, ...(p.account ? {} : { disabled: `${n} has nothing here yet.` }) }),
      ],
      close,
    };
  }
  return null;
}

export function screenOf(args: Record<string, unknown>, ctx: PluginContext, o: { ui: Ui; listing: Listing | null; error: string; settings: Rec; secret: Rec | null }): Rec {
  const engine = ctx.engines.get('page');
  const narrow = engine.pageNarrow(Number(args.width));
  const at = Date.now();
  const base = { $axf: engine.PAGE_CONTRACT, kind: engine.PAGE_KIND, screen: PLUGIN, title: 'Users', address: PAGE_ADDRESS, asset: PAGE_ASSET, narrow };
  const settings = { id: 'settings', label: 'Settings', command: `${PLUGIN}.settings`, icon: 'settings', hint: 'Who is offered to add, and what the list shows' };
  const help = act('help', 'Help', 'help', {}, { say: true, tone: 'quiet', hint: 'What this screen does' });
  const l = o.listing;
  if (!l) {
    // the accounts could not be read at all: what happened, and the way on
    return { ...base, blocks: [
      { kind: 'head', id: 'head', title: 'Users', text: 'Everybody who has an account.', actions: [settings, help] },
      { kind: 'state', id: 'error', state: 'error', title: 'The accounts could not be read', text: 'Nothing was changed. This is usually the database being away for a moment: try again, and if it stays like this it needs a fix.', detail: cut(o.error, 400), actions: [act('again', 'Try again', 'open', {}, { tone: 'primary' })] },
    ], dialog: null, said: 'The accounts could not be read.' };
  }
  const s = o.settings;
  const everybody = s.showOwners === false ? l.people.filter((p) => p.role === 'user') : l.people;
  const users = l.people.filter((p) => p.role === 'user');
  const found = everybody.filter((p) => matches(p, o.ui));
  const shown = found.slice(0, SHOWN);
  const paused = users.filter((p) => p.status === 'paused').length;
  const waiting = users.filter((p) => ['invited', 'expired', 'new'].includes(p.status)).length;

  // a person ready to add: offered until they have an account (or until it is switched off)
  const first = String(s.firstUser ?? '').trim().toLowerCase();
  const firstName = String(s.firstUserName ?? '').trim() || first;
  const suggest = first && (l.hub.reached || !l.hub.has) && !l.people.some((p) => p.username === first);

  const notes: Rec[] = [];
  if (suggest) {
    notes.push({ kind: 'note', id: 'suggest', tone: 'accent', title: `${firstName} is ready to add`,
      text: `One tap makes the account "${first}" on axHub with a temporary password, which you see once and give to ${firstName}. ${firstName} picks their own password the first time they sign in. Nothing else of theirs is touched.`,
      actions: [act('add-first', `Add ${firstName}`, 'add', { username: first, name: firstName }, { tone: 'primary', hint: `Makes the account of ${firstName} and shows the temporary password once` }), act('not-now', 'Do not offer this', 'suggest.dismiss', {}, { say: true })] });
  }
  if (l.hub.readOnly) notes.push({ kind: 'note', id: 'sandbox', tone: 'muted', title: 'The sandbox changes no account on axHub', text: `${cut(l.hub.readOnly, 300)} Pausing here, room, apps and View as work on the sandbox's own test copy.` });
  if (!l.hub.reached) {
    notes.push({ kind: 'note', id: 'hub', tone: 'warning', title: l.hub.has ? 'axHub\'s own list could not be read' : 'Your axHub sign-in did not come with this page',
      text: `${cut(l.hub.why, 300)} People who opened AmberX are still listed, and pausing here, room, apps and View as still work. Adding, a new password, signing out and deleting the account can be done on axHub's own users page.`,
      actions: [act('hub', 'Open axHub\'s users page', 'hub', {}, { say: true, tone: 'primary' }), act('again', 'Try again', 'open')] });
  }
  if (!l.open && users.length) {
    notes.push({ kind: 'note', id: 'closed', tone: 'muted', title: 'AmberX is closed to users',
      text: 'People with an account can sign in on axHub, and here they see a page that says AmberX is not ready for them yet. Open it and each gets a desktop of their own, with none of your tools on it.',
      actions: [act('open-users', 'Open AmberX to users', `${SHELL_USERS}.open`, {}, { say: true, confirm: 'Open AmberX to every user? Each gets a desktop of their own. Press again to open.' })] });
  }

  const cols = narrow
    ? [{ id: 'who', label: 'Person', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }]
    : [{ id: 'who', label: 'Person', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }, { id: 'seen', label: 'Last seen', size: 'narrow' }, { id: 'apps', label: 'Apps', size: 'narrow' }, { id: 'room', label: 'Files', size: 'wide' }];
  const grid: Rec = {
    kind: 'grid', id: 'people', label: 'People', columns: cols,
    ...(found.length > shown.length ? { count: `The first ${shown.length} of ${found.length}. Search to narrow it down.` } : {}),
    rows: shown.map((p) => {
      const here = Boolean(p.account);
      const seen = p.role === 'owner' ? (p.you ? 'Here now' : '') : here ? ago(p.seen, at) : 'Not yet';
      const files = p.role === 'owner' ? { text: '' } : here ? { text: `${room(p.bytes)} of ${room(p.limit)}`, ...(p.limit > 0 ? { meter: { value: Math.min(p.bytes, p.limit), max: p.limit } } : {}) } : { text: 'Nothing yet' };
      const who = { text: cut(`${called(p)}${p.you ? ' (you)' : ''}`, 80), sub: cut(narrow ? `${p.username} · ${p.role === 'owner' ? 'Owner' : `${seen === 'Not yet' ? 'not here yet' : `seen ${seen.toLowerCase()}`} · ${p.apps.length} app${p.apps.length === 1 ? '' : 's'} · ${room(p.bytes)}`}` : p.username, 160) };
      const status = { chip: { label: p.statusWord, tone: TONES[p.status] ?? '' } };
      const { menu } = pressesOf(p, l, 'm');
      const isOpen = o.ui.open === p.username;
      return {
        id: `person-${p.username}`,
        cells: narrow ? [who, status] : [who, status, { text: seen }, { text: p.role === 'owner' ? 'Everything' : p.apps.length ? cut(p.apps.map((a) => a.name).join(', '), 60) : 'None' }, files],
        action: act(`show-${p.username}`, isOpen ? `Close ${called(p)}` : `Open ${called(p)}`, 'show', { user: p.username, toggle: true }),
        ...(menu.length ? { menu } : {}),
        ...(isOpen ? { open: true, detail: detailOf(p, l, at) } : {}),
      };
    }),
    empty: o.ui.search || o.ui.filter !== 'all'
      ? { kind: 'state', state: 'empty', title: 'Nobody matches', text: 'No person matches the search and the filter. Clear them to see everybody.', actions: [act('clear', 'Show everybody', 'filter', { by: 'all' }), ...(o.ui.search ? [act('clear-search', 'Clear the search', 'search', { text: '' })] : [])] }
      : { kind: 'state', state: 'empty', title: 'Nobody else has an account yet', text: 'Add a person and they get an account on axHub with a temporary password. They pick their own the first time they sign in.', actions: [act('add-empty', 'Add a person', 'add.open', {}, { tone: 'primary' })] },
  };

  const starter = new Set(l.starter);
  const starterGrid: Rec = {
    kind: 'grid', id: 'starter', label: 'Starter apps',
    columns: [{ id: 'app', label: 'App', size: 'main' }, { id: 'in', label: 'Starter set', size: 'narrow' }],
    rows: l.offered.map((a) => ({
      id: `starter-${a.id}`, cells: [{ text: a.name }, { chip: { label: starter.has(a.id) ? 'Starts with it' : 'Not in it', tone: starter.has(a.id) ? 'success' : 'muted' } }],
      menu: [starter.has(a.id) ? act(`starter-out-${a.id}`, `Take ${a.name} out of the starter set`, `${SHELL_USERS}.starter.remove`, { app: a.id }, { say: true }) : act(`starter-in-${a.id}`, `Start new accounts with ${a.name}`, `${SHELL_USERS}.starter.add`, { app: a.id }, { say: true })],
    })),
    empty: { kind: 'state', state: 'empty', title: 'No app is for users yet', text: 'An app can be given to users when its manifest says it is for everyone, or when you share an app a user built. Until then a new account starts with an empty desktop.' },
  };

  const logRows = (Array.isArray(l.log) ? l.log : []).slice(0, LOG_SHOWN);
  const blocks: Rec[] = [
    { kind: 'head', id: 'head', title: 'Users',
      eyebrow: `${users.length} user${users.length === 1 ? '' : 's'}${paused ? ` · ${paused} paused` : ''}${waiting ? ` · ${waiting} not signed in yet` : ''}`,
      text: `Everybody who has an account. The accounts are on axHub; AmberX is ${l.open ? 'open' : 'closed'} to users.`,
      actions: [act('add', 'Add a person', 'add.open', {}, { ...(suggest ? {} : { tone: 'primary' }), icon: 'plus', hint: 'Makes an account on axHub with a temporary password' }), settings, help] },
    ...notes,
    { kind: 'toolbar', id: 'find', label: 'Find a person', groups: [{ label: 'Find', items: [
      { kind: 'search', id: 'search', label: 'Search people', placeholder: 'Search by name', value: o.ui.search, arg: 'text', action: act('search', 'Search', 'search') },
      { kind: 'select', id: 'filter', label: 'Show', value: o.ui.filter, arg: 'by', options: FILTERS.map((f) => ({ id: f.id, label: f.label })), action: act('filter', 'Filter', 'filter') },
    ] }] },
    // everybody sits in a card of its own, like the two below it, never bare on the page
    { kind: 'section', id: 'everybody', title: o.ui.search || o.ui.filter !== 'all' ? 'People found' : 'People', ...(found.length ? { badge: found.length } : {}), blocks: [grid] },
    { kind: 'section', id: 'new', title: 'A new account starts with', text: 'What a person finds the first time they open AmberX. Changing this does not change anybody who already has a desktop.',
      blocks: [
        starterGrid,
        ...(l.defaultRoom > 0 ? [{ kind: 'form', id: 'room', label: 'Room for files', inline: true, fields: [{ id: 'room', kind: 'text', label: 'Room for files', value: room(l.defaultRoom), max: 20, hint: 'What an account without a limit of its own may keep. For example 500 MB or 2 GB. Saved when you leave the field.', save: act('save-room', 'Save', 'limit.default', {}, { say: true }) }] }] : []),
      ] },
    ...(s.showHistory === false ? [] : [{ kind: 'section', id: 'log', title: 'What was done to accounts',
      blocks: [{
        kind: 'grid', id: 'log', label: 'What was done to accounts',
        columns: narrow ? [{ id: 'what', label: 'What', size: 'main' }] : [{ id: 'what', label: 'What', size: 'main' }, { id: 'when', label: 'When', size: 'narrow' }],
        rows: logRows.map((e, i) => {
          const what = { text: cut(`${e.by} ${e.what} ${e.user}`, 200), ...(narrow ? { sub: ago(String(e.at ?? ''), at) } : {}) };
          return { id: `log-${i}`, cells: narrow ? [what] : [what, { text: ago(String(e.at ?? ''), at) }] };
        }),
        ...(l.log.length > logRows.length ? { count: `The newest ${logRows.length} of ${l.log.length}` } : {}),
        empty: { kind: 'state', state: 'empty', title: 'Nothing yet', text: 'When somebody is added, paused, looked at or removed, it is written down here with who did it.' },
      }] }]),
  ];

  const total = users.length;
  const dialog = dialogOf(o.ui, l, o.secret);
  return {
    ...base, blocks,
    // a page with a question on it is not read again by itself: the question stays still until it is answered
    ...(dialog ? {} : { refresh: Math.min(300, Math.max(10, Number(s.refresh) || 60)) }),
    dialog,
    said: total ? `${total} user${total === 1 ? '' : 's'}${paused ? `, ${paused} paused` : ''}. AmberX is ${l.open ? 'open' : 'closed'} to users.` : 'Nobody but you has an account yet.',
  };
}
