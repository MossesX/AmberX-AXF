/**
 * desktop-dock@1 and dock-prefs@1: setting up the dock, and the same window more than once.
 *
 *   npx -y tsx framework/core/desktop-dock.test.ts
 *
 * Pure: what is kept and how it is read back (a way back always stays), the menus (only what works now), the Dock
 * section of Desktop settings, window keys and the dock grouping an app's windows under one icon. Live: every command
 * by its args and by voice, kept as one row on axHub (none at the defaults), Desktop and Settings never both gone,
 * Dock settings reachable with both buttons gone but one, New window only when allowed and never for an app that runs
 * in one window, each window its own page, and a second person's dock their own.
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import {
  DOCK_BUTTONS, DOCK_DEFAULTS, DOCK_PREFS_DOC, MAX_WINDOWS_PER_APP, dockButtonLocked, dockPrefsDiff, keyParts, moveDockButton, movePin, normalizeDockPrefs,
  windowAddress, windowKey, withDockButton, workspaceModel, type DockItem,
} from './amberx-desktop';
import { createAppRegistry, APP_FRAME, type AppManifest } from './amberx-apps';
import { createPluginLoader, PLUGIN_FRAME, type PluginFolder, type PluginManifest, type PluginModule, type PluginStore } from './amberx-plugin-loader';
import { createAppSettings } from './amberx-settings';
import { SHELL_STORE_OWNER, createAmberxShell, type ShellStore } from './amberx-shell';
import { DOCK_COMMANDS, DOCK_RESET_CONFIRM, dockItemMenu, dockMenu, type DockState } from './desktop-dock';
import { DESKTOP_SETTINGS_COMMANDS, desktopSettingsScreen, type DesktopMenuItem, type DesktopSettingsScreen } from './desktop-settings';
import { createSettingsPages, type SettingsOwner } from './settings-page';

async function main() {
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const ids = (items: DesktopMenuItem[]) => items.map((i) => i.id);
const flat = (items: DesktopMenuItem[]): DesktopMenuItem[] => items.flatMap((i) => [i, ...flat(i.items ?? [])]);

/* ------------------------------------------------------------------ pure: what is kept */

const d0 = normalizeDockPrefs(null);
check('nothing kept = the dock as it starts: medium, every button at the start, normal, always there, full, one window per app', same(d0, DOCK_DEFAULTS) && d0.size === 'medium' && d0.side === 'start' && d0.show === 'always' && d0.motion === 'full' && d0.multi === false && same(d0.buttons.map((b) => b.id), DOCK_BUTTONS.map((b) => b.id)) && d0.buttons.every((b) => b.on));
check('anything unknown is its default', same(normalizeDockPrefs({ size: 'huge', spacing: 3, show: 'never', motion: 'wild', side: 'top', multi: 'yes', buttons: 'all' }), DOCK_DEFAULTS));
const odd = normalizeDockPrefs({ buttons: [{ id: 'settings', on: true }, 'desktop', { id: 'nope' }, { id: 'settings', on: false }] });
check('buttons: each once, in the order kept, a missing one comes on at the end', same(odd.buttons, [{ id: 'settings', on: true }, { id: 'desktop', on: true }, { id: 'edit', on: true }, { id: 'skins', on: true }]), JSON.stringify(odd.buttons));
const gone = normalizeDockPrefs({ buttons: [{ id: 'desktop', on: false }, { id: 'settings', on: false }] });
check('a row with Desktop and Settings both off reads with Settings back on: the way back never goes', gone.buttons.find((b) => b.id === 'settings')!.on && !gone.buttons.find((b) => b.id === 'desktop')!.on);
check('the defaults keep no row; a change keeps only what differs', same(dockPrefsDiff(d0), {}) && same(dockPrefsDiff({ ...d0, size: 'large', multi: true }), { size: 'large', multi: true }));
check('Desktop can come off while Settings is there', !withDockButton(d0, 'desktop', false).refused && withDockButton(d0, 'desktop', false).prefs.buttons.find((b) => b.id === 'desktop')!.on === false);
const noDesk = withDockButton(d0, 'desktop', false).prefs;
check('then Settings cannot: it is the last way back, and it says why in plain words', /Keep Desktop or Settings/.test(withDockButton(noDesk, 'settings', false).refused ?? '') && dockButtonLocked(noDesk, 'settings') !== null && dockButtonLocked(noDesk, 'edit') === null);
check('Edit and Skins come off freely', !withDockButton(d0, 'edit', false).refused && !withDockButton(d0, 'skins', false).refused);
check('a button moves to the front, the end, one earlier, one later', same(moveDockButton(d0, 'settings', 'first').buttons.map((b) => b.id), ['settings', 'desktop', 'edit', 'skins']) && same(moveDockButton(d0, 'desktop', 'last').buttons.map((b) => b.id), ['edit', 'skins', 'settings', 'desktop']) && same(moveDockButton(d0, 'skins', 'earlier').buttons.map((b) => b.id), ['desktop', 'skins', 'edit', 'settings']) && same(moveDockButton(d0, 'edit', 'later').buttons.map((b) => b.id), ['desktop', 'skins', 'edit', 'settings']));
check('a pinned app moves the same four ways; an unpinned one changes nothing', same(movePin(['a', 'b', 'c'], 'c', 'first'), ['c', 'a', 'b']) && same(movePin(['a', 'b', 'c'], 'a', 'later'), ['b', 'a', 'c']) && same(movePin(['a', 'b'], 'z', 'first'), ['a', 'b']));

/* ------------------------------------------------------------------ pure: windows */

check('window keys: the first is the app\'s id, the n-th is <app>--<n>, and back', windowKey('notes') === 'notes' && windowKey('notes', 2) === 'notes--2' && same(keyParts('notes--3'), { app: 'notes', n: 3 }) && same(keyParts('notes'), { app: 'notes', n: 1 }) && same(keyParts('my-notes'), { app: 'my-notes', n: 1 }));
check('a key is never another app\'s id (an id never holds two dashes in a row) and is a valid address', !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(windowKey('a-b', 2)) && windowAddress('a-b--2') === 'view:amberx-desktop/panel:a-b--2');
const apps2 = [{ id: 'notes', label: 'Notes', icon: 'layers' }, { id: 'mail', label: 'Mail', single: true }];
const win = (app: string, n: number, z: number, o: Partial<{ minimized: boolean }> = {}) => ({ app, key: windowKey(app, n), n, window: `w-${app}-${n}`, x: 0, y: 0, width: 10, height: 10, z, minimized: o.minimized ?? false, maximized: false });
const ws = workspaceModel(apps2, ['mail'], [win('notes', 1, 1), win('notes', 2, 3), win('mail', 1, 2)], 'w-notes-2');
const notesItem = ws.dock.find((d) => d.id === 'notes')!;
check('two windows of one app: one dock item with both, the second called "Notes 2", in the order opened', ws.dock.length === 2 && notesItem.windows.length === 2 && same(notesItem.windows.map((w) => [w.key, w.label]), [['notes', 'Notes'], ['notes--2', 'Notes 2']]));
check('the one on top is marked in the item, the window and the workspace', notesItem.focused && notesItem.windows[1]!.focused && !notesItem.windows[0]!.focused && ws.focused === 'notes' && ws.focusedWindow === 'notes--2');
check('each window has its own address, its name and how many of its app are open', same(ws.windows.map((w) => [w.address, w.name, w.of]), [['view:amberx-desktop/panel:notes', 'Notes', 2], ['view:amberx-desktop/panel:mail', 'Mail', 1], ['view:amberx-desktop/panel:notes--2', 'Notes', 2]]));
check('an app that runs in one window says so on its dock item', ws.dock.find((d) => d.id === 'mail')!.single && !notesItem.single);
check('an item is minimized only when every window of it is put away', !workspaceModel(apps2, [], [win('notes', 1, 1, { minimized: true }), win('notes', 2, 2)]).dock[0]!.minimized && workspaceModel(apps2, [], [win('notes', 1, 1, { minimized: true }), win('notes', 2, 2, { minimized: true })]).dock[0]!.minimized);

/* ------------------------------------------------------------------ pure: the menus */

const state = (p = d0, o: Partial<DockState> = {}): DockState => ({ prefs: p, pins: [{ id: 'notes', label: 'Notes' }], single: [{ id: 'mail', label: 'Mail' }], has: { desktop: true, edit: true, skins: true, settings: true }, ...o });
let dm = dockMenu(state());
check('the dock\'s menu: icon size, hides by itself, animations, desktop buttons, the same window more than once, then Dock settings', same(ids(dm.items), ['size', 'hides', 'motion', 'buttons', 'multi', 'sep-settings', 'dock-settings']), JSON.stringify(ids(dm.items)));
check('icon size picks one of three, the one in force ticked', same(dm.items[0]!.items!.map((i) => [i.id, i.on, i.command, i.args]), [['size-small', false, 'amberx.dock.size', { size: 'small' }], ['size-medium', true, 'amberx.dock.size', { size: 'medium' }], ['size-large', false, 'amberx.dock.size', { size: 'large' }]]));
check('the switches say whether they are on, as switches (never a colour alone)', dm.items.filter((i) => i.toggle).map((i) => i.id).join() === 'hides,multi' && dm.items.find((i) => i.id === 'hides')!.on === false && same(dm.items.find((i) => i.id === 'multi')!.args, { on: true }));
check('every item is a command of the dock, and ids are unique', flat(dm.items).every((i) => i.separator || i.items || (i.command ?? '').startsWith('amberx.')) && new Set(flat(dm.items).map((i) => i.id)).size === flat(dm.items).length);
check('as the dock starts there is nothing to put back', !ids(dm.items).includes('reset'));
dm = dockMenu(state({ ...noDesk, size: 'large' }));
check('changed: Put the dock back is offered, and asks first', dm.items.at(-1)!.id === 'reset' && dm.items.at(-1)!.confirm === DOCK_RESET_CONFIRM);
check('with Desktop off, Settings is not offered for taking off (it would do nothing)', same(dm.items.find((i) => i.id === 'buttons')!.items!.map((i) => i.id), ['button-desktop', 'button-edit', 'button-skins']));
check('a host with no edit mode and no skins offers only its own buttons', same(dockMenu(state(d0, { has: { desktop: true, settings: true, edit: false, skins: false } })).items.find((i) => i.id === 'buttons')!.items!.map((i) => i.id), ['button-desktop', 'button-settings']));

const item = (o: Partial<DockItem>): DockItem => ({ id: 'notes', label: 'Notes', icon: 'layers', pinned: false, open: false, focused: false, minimized: false, command: 'amberx.open', address: 'x', windows: [], single: false, iconless: false, ...o });
const one = [{ key: 'notes', n: 1, label: 'Notes', focused: true, minimized: false, address: 'a' }];
const two = [...one, { key: 'notes--2', n: 2, label: 'Notes 2', focused: false, minimized: true, address: 'b' }];
check('a closed app: Open and Pin', same(ids(dockItemMenu(item({}), d0)), ['open', 'pin']));
check('open in one window, more than once off: Show, Unpin, Close (no New window)', same(ids(dockItemMenu(item({ open: true, pinned: true, windows: one }), d0)), ['open', 'unpin', 'sep-close', 'close']));
const multi = { ...d0, multi: true };
check('more than once on: New window is there', same(ids(dockItemMenu(item({ open: true, windows: one }), multi)), ['open', 'new', 'pin', 'sep-close', 'close']));
check('never for an app that runs in one window only', !ids(dockItemMenu(item({ open: true, windows: one, single: true }), multi)).includes('new'));
check('an app with no icon has no Pin', !ids(dockItemMenu(item({ open: true, windows: one, iconless: true }), d0)).some((i) => i === 'pin' || i === 'unpin'));
const many = dockItemMenu(item({ open: true, windows: two }), multi);
check('two windows: their list, New window, Close this one, Close all 2 (asked first)', same(ids(many), ['open', 'windows', 'new', 'pin', 'sep-close', 'close', 'close-all']) && same(many[1]!.items!.map((i) => [i.label, i.args, i.on]), [['Notes', { window: 'notes' }, true], ['Notes 2', { window: 'notes--2' }, false]]) && /Close all 2 windows/.test(many.at(-1)!.confirm ?? '') && same(many.at(-1)!.args, { app: 'notes', all: true }));

/* ------------------------------------------------------------------ pure: the Dock section */

const levels = [{ id: 'simple', label: 'Simple', hint: '' }, { id: 'basic', label: 'Basic', hint: '' }, { id: 'developer', label: 'Developer', hint: '' }, { id: 'administrator', label: 'Administrator', hint: '' }] as const;
const tiles = [{ id: 'notes', label: 'Notes', shown: true, byDefault: true, pinned: true }];
const sec = (p = d0) => desktopSettingsScreen({ tiles, opens: [], level: 'administrator', levelBar: true, dock: state(p) }, levels as never).sections.find((s) => s.label === 'Dock')!;
const keys = sec().settings.map((s) => s.key);
check('the Dock section: icon size, the four buttons, where they sit, the order, spacing, hides, animations, more than once, what is pinned, back as it was', same(keys, ['desktop.dock.size', 'desktop.dock.button.desktop', 'desktop.dock.button.edit', 'desktop.dock.button.skins', 'desktop.dock.button.settings', 'desktop.dock.side', 'desktop.dock.order', 'desktop.dock.spacing', 'desktop.dock.show', 'desktop.dock.motion', 'desktop.dock.multi', 'desktop.pin.notes', 'desktop.dock.reset']), JSON.stringify(keys));
check('every one has a plain name, a level, an address and a part of the page', sec().settings.every((s) => /^[A-Z]/.test(s.label) && s.level && s.address.startsWith('view:amberx-desktop/dialog:desktop-settings/setting:') && s.part.includes('desktop-dock')));
check('icon size is Simple, the rest of the look Basic', sec().settings.find((s) => s.key === 'desktop.dock.size')!.level === 'simple' && sec().settings.find((s) => s.key === 'desktop.dock.motion')!.level === 'basic');
check('with Desktop off, the Settings switch is locked and says why', /Keep Desktop or Settings/.test(sec(noDesk).settings.find((s) => s.key === 'desktop.dock.button.settings')!.locked ?? '') && !sec(noDesk).settings.find((s) => s.key === 'desktop.dock.button.edit')!.locked);
check('more than once names the apps it is never offered for', /Not offered for Mail: it runs in one window only/.test(sec().settings.find((s) => s.key === 'desktop.dock.multi')!.hint));
check('a changed choice says what it was and has its Reset', (() => { const s = sec({ ...d0, size: 'large' }).settings.find((x) => x.key === 'desktop.dock.size') as unknown as { changed: boolean; default: string; reset?: { args: unknown } }; return s.changed && s.default === 'Medium' && same(s.reset?.args, { size: 'medium' }); })());
check('the order lists the buttons that show, then what is pinned, each with its moves', same((sec().settings.find((s) => s.key === 'desktop.dock.order')!.rows ?? []).map((r) => [r.id, r.actions.map((a) => a.id)]), [['button-desktop', ['dock-last-button-desktop']], ['button-edit', ['dock-first-button-edit', 'dock-last-button-edit']], ['button-skins', ['dock-first-button-skins', 'dock-last-button-skins']], ['button-settings', ['dock-first-button-settings']], ['app-notes', []]]));

/* ------------------------------------------------------------------ live: one person's desktop */

function deskOf() {
  const data = new Map<string, unknown>();
  const store = (owner: string): ShellStore & { list(o?: { prefix?: string }): Promise<{ items: Array<{ path: string }>; next: string }> } => ({
    value: async (rel, fallback = null) => (data.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${owner}|${rel}`))) : fallback),
    set: async (rel, v) => { data.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
    delete: async (rel) => { data.delete(`${owner}|${rel}`); },
    list: async (o = {}) => ({ items: [...data.keys()].filter((k) => k.startsWith(`${owner}|${o.prefix ?? ''}`)).map((k) => ({ path: k.slice(owner.length + 1) })), next: '' }),
  });
  const shell = createAmberxShell({ store });
  const appSettings = createAppSettings({ shell, store });
  const owners: SettingsOwner[] = [];
  const pages = createSettingsPages({ shell, settings: appSettings, owners: () => owners, store });
  const add = (id: string, label: string, o: { single?: boolean } = {}) => { shell.install({ id, label, kind: 'app', ...(o.single ? { single: true } : {}) }); owners.push({ id, label, kind: 'app', manifest: { noSettings: `${label} has nothing to choose.` } }); };
  const row = () => data.get(`${SHELL_STORE_OWNER}|${DOCK_PREFS_DOC}`) as Record<string, unknown> | undefined;
  return { shell, pages, add, row, data };
}

const A = deskOf();
A.add('notes', 'Notes');
A.add('mail', 'Mail', { single: true });
A.add('books', 'Books');
const run = (id: string, args: Record<string, unknown> = {}) => A.shell.run(id, args);
const prefs = async () => (await A.pages.dock()).prefs;

let r = await run('amberx.dock.size', { size: 'large' });
check('a size is picked and kept as one row on axHub, at once', r.ok && (await prefs()).size === 'large' && same(A.row(), { $axf: 'dock-prefs@1', size: 'large' }) && (r as unknown as { dock: { prefs: { size: string } } }).dock.prefs.size === 'large');
r = await A.shell.voice('make the dock icons small');
check('by voice: "make the dock icons small"', r.ok && r.command === 'amberx.dock.size' && (await prefs()).size === 'small');
r = await A.shell.voice('dock icons big');
check('by voice in other words: "dock icons big" is large', r.ok && (await prefs()).size === 'large');
r = await A.shell.voice('dock icons enormous please');
check('a size it does not know says the three it has', !r.ok && r.code === 'invalid' && /Small, Medium, Large/.test(r.message));
r = await A.shell.voice('hide the dock');
check('"hide the dock": it hides by itself, and says how to bring it back', r.ok && (await prefs()).show === 'auto' && /bottom edge/.test(String((r as { message?: string }).message)));
r = await A.shell.voice('always show the dock');
check('"always show the dock"', r.ok && (await prefs()).show === 'always');
r = await A.shell.voice('dock animations off');
check('"dock animations off"', r.ok && (await prefs()).motion === 'off');
r = await A.shell.voice('dock spacing roomy');
check('"dock spacing roomy"', r.ok && (await prefs()).spacing === 'roomy');
r = await A.shell.voice('put the dock buttons at the end');
check('"put the dock buttons at the end"', r.ok && (await prefs()).side === 'end');
r = await A.shell.voice('move settings to the front of the dock');
check('"move settings to the front of the dock": the Settings button goes first', r.ok && (await prefs()).buttons[0]!.id === 'settings');

// the way back
r = await A.shell.voice('hide the desktop button');
check('"hide the desktop button": Desktop comes off', r.ok && (await prefs()).buttons.find((b) => b.id === 'desktop')!.on === false);
r = await run('amberx.dock.button', { button: 'settings', on: false });
check('Settings cannot come off too: refused in plain words, nothing changed', !r.ok && /Keep Desktop or Settings/.test(r.message) && (await prefs()).buttons.find((b) => b.id === 'settings')!.on);
check('the desktop\'s own menu still has Desktop settings, whatever the dock shows', (await A.pages.desktopMenu()).items.some((i) => i.id === 'desktop-settings'));
r = await A.shell.voice('dock settings');
const page = (await A.pages.desktop()) as DesktopSettingsScreen | null;
check('"dock settings" opens Desktop settings at its Dock section', r.ok && r.command === `amberx.${DOCK_COMMANDS.settings}` && !!page && page.sections.some((s) => s.label === 'Dock' && s.settings.some((x) => x.key === 'desktop.dock.size')) && /button:dock-size-large$/.test(String((r as { focus?: string }).focus)));
const lockedNow = page!.sections.find((s) => s.label === 'Dock')!.settings.find((s) => s.key === 'desktop.dock.button.settings')!;
check('there, the Settings switch is locked while Desktop is off', !!lockedNow.locked);
await run(`amberx.${DESKTOP_SETTINGS_COMMANDS.close}`);
r = await A.shell.voice('show the desktop button on the dock');
check('"show the desktop button on the dock"', r.ok && (await prefs()).buttons.find((b) => b.id === 'desktop')!.on);

// pins through the dock's words
await run('amberx.pin', { app: 'notes' });
await run('amberx.pin', { app: 'books' });
r = await A.shell.voice('move books to the front of the dock');
check('"move books to the front of the dock": a pinned app moves among the apps', r.ok && same((await A.shell.workspace()).dock.map((d) => d.id), ['books', 'notes']));
r = await A.shell.voice('move mail to the front of the dock');
check('an app that is not pinned says so', !r.ok && /not pinned/.test(r.message));
r = await A.shell.voice('take books off the dock');
check('"take books off the dock" unpins it', r.ok && same((await A.shell.workspace()).dock.map((d) => d.id), ['notes']));
r = await A.shell.voice('put books on the dock');
check('"put books on the dock" pins it', r.ok && (await A.shell.workspace()).dock.some((d) => d.id === 'books' && d.pinned));

// the same window more than once
await run('amberx.open', { app: 'notes' });
r = await run('amberx.window.new', { app: 'notes' });
check('more than once off: New window says where to turn it on', !r.ok && /Same window more than once/.test(r.message) && /Dock settings/.test(r.message) && (await A.shell.workspace()).windows.length === 1);
r = await A.shell.voice('allow more than one window');
check('"allow more than one window" turns it on', r.ok && (await prefs()).multi === true);
r = await run('amberx.window.new', { app: 'notes' });
let w = await A.shell.workspace();
check('New window: a second window of Notes, on top, called Notes 2', r.ok && same(w.windows.map((x) => x.key), ['notes', 'notes--2']) && w.focusedWindow === 'notes--2' && w.windows[1]!.label === 'Notes 2' && same(A.shell.state(), { screen: 'app', app: 'notes', window: 'notes--2' }));
check('the dock has one Notes with both windows', w.dock.filter((d) => d.id === 'notes').length === 1 && w.dock.find((d) => d.id === 'notes')!.windows.length === 2);
r = await A.shell.voice('new notes window');
w = await A.shell.workspace();
check('by voice: "new notes window" makes a third', r.ok && w.windows.length === 3 && w.focusedWindow === 'notes--3');
r = await run('amberx.window.show', { window: 'notes' });
check('a pick from the list brings that very window to the top', r.ok && (await A.shell.workspace()).focusedWindow === 'notes');
r = await A.shell.voice('next notes window');
check('"next notes window" goes to the next one', r.ok && (await A.shell.workspace()).focusedWindow === 'notes--2');
r = await run('amberx.window.close', { window: 'notes--2' });
w = await A.shell.workspace();
check('closing one closes only that one; the rest keep their numbers', r.ok && same(w.windows.map((x) => x.key).sort(), ['notes', 'notes--3']));
r = await run('amberx.window.new', { app: 'notes' });
check('a new one takes the first free number', r.ok && (await A.shell.workspace()).windows.some((x) => x.key === 'notes--2'));
r = await run('amberx.window.minimize', { window: 'notes--3' });
check('a window is put away by its key', r.ok && (await A.shell.workspace()).windows.find((x) => x.key === 'notes--3')!.minimized);
r = await run('amberx.open', { app: 'notes' });
check('opening the app again brings back the one on top last, never a new one', r.ok && (await A.shell.workspace()).windows.length === 3);
await run('amberx.open', { app: 'mail' });
r = await run('amberx.window.new', { app: 'mail' });
check('an app that runs in one window only is never opened twice, and says so', !r.ok && /runs in one window only/.test(r.message) && (await A.shell.workspace()).windows.filter((x) => x.app === 'mail').length === 1);
const menus = (await A.pages.dock()).items;
check('the dock\'s menus agree: New window for Notes, not for Mail', ids(menus.notes!.items).includes('new') && !ids(menus.mail!.items).includes('new'));
r = await run('amberx.window.close', { app: 'notes', all: true });
w = await A.shell.workspace();
check('Close all closes every window of Notes and nothing else', r.ok && w.windows.every((x) => x.app !== 'notes') && w.windows.some((x) => x.app === 'mail'));
for (let i = 0; i < MAX_WINDOWS_PER_APP; i++) await run('amberx.window.new', { app: 'books' });
r = await run('amberx.window.new', { app: 'books' });
check(`at most ${MAX_WINDOWS_PER_APP} windows of one app, and it says so`, !r.ok && /the most it can have/.test(r.message) && (await A.shell.workspace()).windows.filter((x) => x.app === 'books').length === MAX_WINDOWS_PER_APP);
r = await A.shell.voice('turn off more than one window');
check('"turn off more than one window": windows already open stay open', r.ok && (await prefs()).multi === false && (await A.shell.workspace()).windows.filter((x) => x.app === 'books').length === MAX_WINDOWS_PER_APP);

r = await A.shell.voice('put the dock back');
check('"put the dock back": the defaults, no row left, what is pinned stays', r.ok && same(await prefs(), DOCK_DEFAULTS) && A.row() === undefined && (await A.shell.workspace()).dock.filter((d) => d.pinned).length === 2);

// another person: their own dock
const B = deskOf();
B.add('notes', 'Notes');
await B.shell.run('amberx.dock.size', { size: 'small' });
await A.shell.run('amberx.dock.size', { size: 'large' });
check('each person has their own dock', (await B.pages.dock()).prefs.size === 'small' && (await prefs()).size === 'large');

// every command of the dock has words to say and an address
const cmds = A.shell.commands().filter((c) => c.id.startsWith('amberx.dock.') || ['amberx.window.new', 'amberx.window.show', 'amberx.pin.move'].includes(c.id));
check('every dock command has an address and spoken phrases', cmds.length >= Object.keys(DOCK_COMMANDS).length + 3 && cmds.every((c) => c.address.startsWith('view:amberx-desktop') && c.phrases.length > 0));

/* ------------------------------------------------------------------ live: each window its own page */

{
  const mem = new Map<string, unknown>();
  const store = (owner: string): PluginStore => ({
    value: async (rel: string, fb: unknown = null) => (mem.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(mem.get(`${owner}|${rel}`))) : fb),
    set: async (rel: string, v: unknown) => { mem.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
    delete: async (rel: string) => { mem.delete(`${owner}|${rel}`); },
    list: async () => ({ items: [], next: '' }),
  } as unknown as PluginStore);
  const manifest = (m: Partial<PluginManifest> & { id: string }): PluginManifest => ({ $axf: PLUGIN_FRAME, label: m.id, version: '1.0.0', ...m });
  const pageOf = (id: string) => ({ kind: 'page', screen: id, title: id, address: `view:amberx-desktop/panel:${id}`, blocks: [] });
  const folders: PluginFolder[] = ['board', 'log'].map((p) => ({
    folder: `kit-${p}`, files: { 'index.ts': '' },
    manifest: manifest({ id: `kit-${p}`, label: p, app: 'kit', nav: { label: p, command: 'open' }, commands: [{ id: 'open', label: `Open the ${p}`, phrases: [`kit ${p}`] }, { id: 'screen', label: `The ${p} page`, phrases: [`kit ${p} page`] }] }),
    load: (): PluginModule => ({ commands: { open: () => ({}), screen: () => pageOf(`kit-${p}`) } }),
  }));
  const KIT: AppManifest = { $axf: APP_FRAME, id: 'kit', name: 'Kit', icon: 'layers', plugins: ['kit-board', 'kit-log'] };
  const sh = createAmberxShell({ store: store as never });
  const loader = createPluginLoader({ shell: sh, source: () => folders, store });
  const reg = createAppRegistry({ shell: sh, catalog: [KIT], loader, store });
  const inst = await reg.install(KIT);
  check('the app made of two plugins with pages is installed', inst.ok, inst.ok ? '' : inst.message);
  // (this shell has no settings pages: the switch is the row itself)
  await (store(SHELL_STORE_OWNER) as unknown as ShellStore).set(DOCK_PREFS_DOC, { $axf: 'dock-prefs@1', multi: true });
  await sh.run('kit-log.open');
  check('one window: the page asked for shows in it', reg.page('kit')?.plugin === 'kit-log');
  const r2 = await sh.run('amberx.window.new', { app: 'kit' });
  check('a new window starts on the page of the window it came from', r2.ok && reg.page('kit--2')?.plugin === 'kit-log');
  await sh.run('kit-board.open');
  check('a page asked for in the second window shows there only: each window keeps its own page', reg.page('kit--2')?.plugin === 'kit-board' && reg.page('kit')?.plugin === 'kit-log');
  const views = reg.views((await sh.workspace()).windows);
  check('the nav of each window marks its own page', same(Object.keys(views).sort(), ['kit', 'kit--2']) && views['kit--2']!.page?.plugin === 'kit-board' && views.kit!.page?.plugin === 'kit-log');
  await sh.run('amberx.window.show', { window: 'kit' });
  await sh.run('kit-board.open');
  check('back in the first, a page asked for shows in the first', reg.page('kit')?.plugin === 'kit-board');
  await sh.run('amberx.window.close', { window: 'kit--2' });
  const r3 = await sh.run('amberx.window.new', { app: 'kit' });
  check('a closed window forgets its page; the next one starts where the one it came from is', r3.ok && reg.page('kit--2')?.plugin === 'kit-board');
}

console.log(`desktop-dock: ${passed} passed, ${failed} failed`);
if (failed) (globalThis as any).process.exit(1);
}
main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
