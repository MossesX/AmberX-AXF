/**
 * desktop-dock@1, dock-prefs@1 and dock-prefs@2: setting up the dock, and the same window more than once.
 *
 *   npx -y tsx framework/core/desktop-dock.test.ts
 *
 * Pure: what is kept and how it is read back (a way back always stays), the menus (only what works now), the Dock
 * section of Desktop settings, window keys and the dock grouping an app's windows under one icon. Live: every command
 * by its args and by voice, kept as one row on axHub (none at the defaults), Desktop and Settings never both gone,
 * Dock settings reachable with both buttons gone but one, New window only when allowed and never for an app that runs
 * in one window, each window its own page, and a second person's dock their own.
 * dock-prefs@2 (more options for the dock): old saved settings still read (a dock-prefs@1 row gives the same dock as
 * before), each option round-trips, one of Desktop and Settings always stays, the model a page draws from with 3 and
 * with 30 apps, a named dock saved, switched and the one button back, every option a command (by its args and by
 * voice), the skin's defaults, and the parts any bar can use (size, text, collapse, badge, highlight).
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
import {
  BAR_QUICK_SCALE, DOCK_BUTTON_ICONS, DOCK_COMMANDS, DOCK_GESTURES, DOCK_OPTIONS, DOCK_OPTIONS_FRAME, DOCK_OPTION_COMMANDS, DOCK_OPTION_DEFAULTS, DOCK_OPTION_GROUPS, DOCK_RECENT_DOC, DOCK_RESET_CONFIRM,
  DOCK_SAVED_DOC, MAX_SAVED_DOCKS, barBadge, barCollapse, barHighlight, barSize, barText, createDockPrefs, currentSavedDock, dockItemMenu, dockMenu, dockModel, dockOptionBase, dockOptionGroups,
  dockOptionsDiff, dockOptionsRow, dockPrefsOf, dockQuickOptions, findSavedDock, normalizeDockOptions, normalizeSavedDocks, saveDockAs, withDockOption, withDockOptionButton,
  type DockAppEntry, type DockOptions, type DockState,
} from './desktop-dock';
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

/* ================================================================== dock-prefs@2: more options for the dock */

/* ------------------------------------------------------------------ pure: the parts any bar can use */

check('bar size: the three quick sizes are the ones the dock had; a slider wins over them; text and height have their own', same(barSize({ quick: 'small' }), { icon: BAR_QUICK_SCALE.small, text: 100, height: 100, quick: 'small' }) && same(barSize({ quick: 'large', icon: 150, text: 120, height: 80 }), { icon: 150, text: 120, height: 80, quick: null }) && barSize({ icon: 100 }).quick === 'medium');
check('bar size: a slider is held to its range and steps; nonsense is 100', barSize({ icon: 9999 }).icon === 200 && barSize({ icon: 3 }).icon === 50 && barSize({ text: 113 }).text === 115 && barSize({ text: 'big', height: NaN }).text === 100 && barSize({ height: NaN }).height === 100);
check('bar text: none, under, beside', same(barText('none', 'short', { label: 'Notes' }), { text: '', where: null, when: 'never', shown: false, scrolls: false }) && barText('under', 'short', { label: 'Notes' }).where === 'under' && barText('beside', 'short', { label: 'Notes' }).shown);
check('bar text: only on the one in front; only while pointed at', barText('front', 'short', { label: 'Notes', front: true }).shown && !barText('front', 'short', { label: 'Notes' }).shown && !barText('hover', 'short', { label: 'Notes' }).shown && barText('hover', 'short', { label: 'Notes', hover: true }).shown);
const long = 'Quarterly expense reports';
check('bar text: a long name is cut to a short one, or its own short name, or scrolls whole', barText('under', 'short', { label: long }).text === 'Quarterly' && barText('under', 'short', { label: long, short: 'Expenses' }).text === 'Expenses' && same([barText('under', 'scroll', { label: long }).text, barText('under', 'scroll', { label: long }).scrolls], [long, true]) && !barText('under', 'scroll', { label: 'Notes' }).scrolls && barText('under', 'short', { label: 'Supercalifragilistic' }).text.length <= 12);
check('bar collapse: always there; hides by itself; hides only while a window is full screen; a tab', barCollapse({ show: 'always' }).state === 'shown' && same([barCollapse({ show: 'auto' }).state, barCollapse({ show: 'auto' }).edge], ['hidden', true]) && barCollapse({ show: 'full-screen' }).state === 'shown' && barCollapse({ show: 'full-screen', fullScreen: true }).state === 'hidden' && barCollapse({ show: 'collapsed' }).state === 'tab');
check('bar collapse: brought back for now it is shown, and each state says what to do', barCollapse({ show: 'collapsed', opened: true }).state === 'shown' && barCollapse({ show: 'auto', opened: true }).state === 'shown' && barCollapse({ show: 'full-screen', fullScreen: true, opened: true }).state === 'shown' && /swipe up/.test(barCollapse({ show: 'collapsed' }).said) && /edge/.test(barCollapse({ show: 'auto' }).said));
check('bar badge: none at zero, the count, 99+ past the most, and words with it', barBadge(0) === null && barBadge(-2) === null && barBadge('3') === null && same(barBadge(3), { count: 3, text: '3', said: '3 new' }) && barBadge(250)!.text === '99+' && barBadge(250)!.said === '250 new');
check('bar highlight: only the one in front, with the word; the skin draws its own', same(barHighlight('line', { front: true }), { mark: 'line', said: 'in front' }) && barHighlight('line', {}).mark === 'none' && barHighlight('skin', { front: true }).mark === 'skin' && barHighlight('sparkle', { front: true }).mark === 'none');

/* ------------------------------------------------------------------ pure: old saved settings still read */

const o0 = normalizeDockOptions(null);
check('nothing kept = the defaults, and they are the dock as it was on dock-prefs@1', same(o0, DOCK_OPTION_DEFAULTS) && same(dockPrefsOf(o0), DOCK_DEFAULTS) && o0.text === 'none' && o0.place === 'bottom' && o0.width === 'fit' && o0.align === 'middle' && o0.look === 'skin' && o0.tap === 'toggle' && o0.hold === 'menu');
const oldRows: Array<Record<string, unknown>> = [
  { $axf: 'dock-prefs@1', size: 'large' },
  { $axf: 'dock-prefs@1', size: 'small', spacing: 'roomy', show: 'auto', motion: 'light', side: 'end', multi: true },
  { $axf: 'dock-prefs@1', buttons: [{ id: 'settings', on: true }, { id: 'desktop', on: false }, { id: 'skins', on: false }, { id: 'edit', on: true }] },
  { $axf: 'dock-prefs@1', buttons: [{ id: 'desktop', on: false }, { id: 'settings', on: false }], motion: 'off' },
  { size: 'huge', spacing: 3, show: 'never', buttons: 'all' },
];
const newKeys = Object.keys(DOCK_OPTION_DEFAULTS).filter((k) => !(k in DOCK_DEFAULTS));
check('every dock-prefs@1 row reads to the same dock as before, and every new option is as the dock is today', oldRows.every((row) => { const o = normalizeDockOptions(row) as unknown as Record<string, unknown>; return same(dockPrefsOf(o as unknown as DockOptions), normalizeDockPrefs(row)) && newKeys.every((k) => same(o[k], (DOCK_OPTION_DEFAULTS as unknown as Record<string, unknown>)[k])); }));
check('a row that holds only what dock-prefs@1 knows is still written as dock-prefs@1, word for word', oldRows.slice(0, 3).every((row) => { const kept = dockOptionsRow(normalizeDockOptions(row))!; return same(Object.keys(kept).sort(), Object.keys(row).sort()) && Object.keys(row).every((k) => same(kept[k], row[k])); }));
check('a new option makes it a dock-prefs@2 row, which dock-prefs@1 readers still read for what they know', (() => { const row = dockOptionsRow({ ...normalizeDockOptions(oldRows[1]), text: 'under', show: 'collapsed' })!; return row.$axf === DOCK_OPTIONS_FRAME && row.text === 'under' && same(normalizeDockPrefs(row), { ...normalizeDockPrefs(oldRows[1]), show: 'always' }); })());
check('the defaults keep no row', dockOptionsRow(o0) === null && same(dockOptionsDiff(o0), {}));
const dock3: DockItem[] = [
  { id: 'notes', label: 'Notes', icon: 'layers', pinned: true, open: true, focused: true, minimized: false, command: 'amberx.open', address: 'view:amberx-desktop/dock:main/button:notes', windows: [{ key: 'notes', n: 1, label: 'Notes', focused: true, minimized: false, address: 'a' }], single: false, iconless: false },
  { id: 'mail', label: 'Mail', icon: 'mail', pinned: true, open: false, focused: false, minimized: false, command: 'amberx.open', address: 'view:amberx-desktop/dock:main/button:mail', windows: [], single: true, iconless: false },
  { id: 'books', label: 'Books', icon: 'book', pinned: false, open: true, focused: false, minimized: true, command: 'amberx.open', address: 'view:amberx-desktop/dock:main/button:books', windows: [{ key: 'books', n: 1, label: 'Books', focused: false, minimized: true, address: 'b' }, { key: 'books--2', n: 2, label: 'Books 2', focused: false, minimized: true, address: 'c' }], single: false, iconless: false },
];
const m1 = dockModel({ options: normalizeDockOptions(oldRows[0]), dock: dock3 });
const appsOf = (m: ReturnType<typeof dockModel>) => m.entries.filter((e): e is DockAppEntry => e.kind === 'app');
check('a dock-prefs@1 row draws the dock of today: the four buttons, the pinned apps, then the open ones, at the bottom, as wide as its icons, in the middle, always there, the skin\'s look', same(m1.entries.map((e) => `${e.kind}:${e.id}`), ['button:desktop', 'button:edit', 'button:skins', 'button:settings', 'separator:sep-pinned', 'app:notes', 'app:mail', 'separator:sep-open', 'app:books']) && m1.place === 'bottom' && m1.across && same(m1.width, { mode: 'fit', set: null }) && m1.align === 'middle' && m1.bar.state === 'shown' && same(m1.look, { from: 'skin' }) && m1.size.icon === BAR_QUICK_SCALE.large && m1.text === 'none');
check('and each icon does what it did: a tap opens it, puts away the one in front, lists the windows of one with more; a hold and a right-click open its menu', same(appsOf(m1).map((a) => a.actions.tap), [{ do: 'run', command: 'amberx.window.minimize', args: { app: 'notes' } }, { do: 'run', command: 'amberx.open', args: { app: 'mail' } }, { do: 'windows' }]) && appsOf(m1).every((a) => same(a.actions.hold, { do: 'menu' }) && same(a.actions.rightClick, { do: 'menu' }) && a.actions.doubleTap === null));
check('its marks are today\'s: open, in front, and how many windows; a state is always a word too', same(appsOf(m1).map((a) => [a.state, a.marks.open, a.marks.front, a.marks.count]), [['in front', true, 'skin', null], ['pinned', false, 'none', null], ['minimized', true, 'none', 2]]) && appsOf(m1)[2]!.said === 'Books (2 windows, minimized)' && appsOf(m1)[0]!.said === 'Notes (in front)');

/* ------------------------------------------------------------------ pure: each option round-trips */

const scalars = DOCK_OPTIONS.filter((d) => d.kind === 'choice' || d.kind === 'switch' || d.kind === 'range');
const valuesOf = (d: (typeof DOCK_OPTIONS)[number]): unknown[] => (d.kind === 'choice' ? Object.keys(d.words!) : d.kind === 'switch' ? [true, false] : [d.range!.min, d.range!.max, d.range!.min + d.range!.step]);
const bad: string[] = [];
for (const d of scalars) for (const v of valuesOf(d)) {
  // a gesture is tried with the menu kept on another one (the rule below)
  const from = (DOCK_GESTURES as readonly string[]).includes(d.key) ? { ...o0, [d.key === 'hold' ? 'rightClick' : 'hold']: 'menu' as const, ...(d.key === 'hold' ? { tap: 'menu' as const } : {}) } : o0;
  const set = withDockOption(from, d.key, v);
  const back = normalizeDockOptions(JSON.parse(JSON.stringify(dockOptionsRow(set.options) ?? {})));
  if (set.refused || (set.options as unknown as Record<string, unknown>)[d.key] !== v || !same(back, set.options)) bad.push(`${d.key}=${String(v)}`);
}
check(`every plain option (${scalars.length}) takes each of its values, is kept, and reads back the same`, scalars.length >= 35 && bad.length === 0, bad.join(' '));
const lists: DockOptions = { ...o0, show: 'collapsed', showWas: 'auto', iconSize: null, parts: [{ id: 'recent', on: true }, { id: 'open', on: true }, { id: 'pinned', on: false }, { id: 'folders', on: true }], widgets: [{ id: 'load', on: true }, { id: 'clock', on: true }, { id: 'builds', on: false }, { id: 'approvals', on: false }], folders: [{ id: 'work', label: 'Work', apps: ['notes', 'mail'] }, { id: 'play', label: 'Play', apps: [] }], colors: { notes: 'plum', mail: 'sea' }, buttons: [{ id: 'settings', on: true }, { id: 'skins', on: false }, { id: 'desktop', on: true }, { id: 'edit', on: true }] };
check('the lists round-trip too: buttons, parts, widgets, folders, colors, and where Open the dock goes back to', same(normalizeDockOptions(JSON.parse(JSON.stringify(dockOptionsRow(lists)))), lists));
check('anything unknown is passed over: a wrong value, a folder with no name, an app in two folders, a color that is not a tone', (() => { const o = normalizeDockOptions({ text: 'sideways', iconSize: 'big', textSize: 9000, place: 7, parts: [{ id: 'recent', on: true }, 'nope', { id: 'recent', on: false }], folders: [{ label: '' }, { label: 'Work', apps: ['notes', 'notes', 3] }, { label: 'work' }, { label: 'Play', apps: ['notes', 'mail'] }], colors: { notes: '#ff0000', mail: 'ember' } }); return o.text === 'none' && o.iconSize === null && o.textSize === 200 && o.place === 'bottom' && same(o.parts.map((p) => [p.id, p.on]), [['recent', true], ['pinned', true], ['folders', true], ['open', true]]) && same(o.folders, [{ id: 'work', label: 'Work', apps: ['notes'] }, { id: 'play', label: 'Play', apps: ['mail'] }]) && same(o.colors, { mail: 'ember' }); })());
check('the slider lets go with null (back to the quick size), and that is kept when the skin says a size', normalizeDockOptions({ iconSize: null }, { iconSize: 150 }).iconSize === null && normalizeDockOptions({}, { iconSize: 150 }).iconSize === 150 && same(dockOptionsDiff(normalizeDockOptions({ iconSize: null }, { iconSize: 150 }), { iconSize: 150 }), { iconSize: null }));

/* ------------------------------------------------------------------ pure: what always stays */

check('one of Desktop and Settings always stays, in a dock-prefs@2 row too: both off reads with Settings back on', (() => { const o = normalizeDockOptions({ $axf: DOCK_OPTIONS_FRAME, text: 'under', buttons: [{ id: 'desktop', on: false }, { id: 'settings', on: false }, { id: 'edit', on: false }, { id: 'skins', on: false }] }); return o.buttons.find((b) => b.id === 'settings')!.on && !o.buttons.find((b) => b.id === 'desktop')!.on && o.text === 'under'; })());
const offDesk = withDockOptionButton(o0, 'desktop', false);
check('Desktop comes off; then Settings cannot, and it says why; Desktop back on frees it', !offDesk.refused && /Keep Desktop or Settings/.test(withDockOptionButton(offDesk.options, 'settings', false).refused ?? '') && !withDockOptionButton(withDockOptionButton(offDesk.options, 'desktop', true).options, 'settings', false).refused);
check('set as a whole list it holds too', withDockOption(o0, 'buttons', [{ id: 'desktop', on: false }, { id: 'settings', on: false }]).options.buttons.find((b) => b.id === 'settings')!.on);
check('whatever is hidden, collapsed or moved, the model of a dock with both buttons asked off still has Settings', dockModel({ options: normalizeDockOptions({ show: 'collapsed', place: 'left', buttons: [{ id: 'desktop', on: false }, { id: 'settings', on: false }] }), dock: [] }).entries.some((e) => e.kind === 'button' && e.id === 'settings'));
check('an app\'s menu stays on one gesture: the last one cannot be set to something else, and a row without it gets the hold back', /Keep an app's menu/.test(withDockOption({ ...o0, rightClick: 'open' }, 'hold', 'new').refused ?? '') && !withDockOption(o0, 'hold', 'new').refused && normalizeDockOptions({ hold: 'open', rightClick: 'open' }).hold === 'menu' && normalizeDockOptions({ hold: 'open' }).hold === 'open');

/* ------------------------------------------------------------------ pure: the skin says how it is when he has not picked */

const skinSays = { size: 'large', text: 'under', place: 'left', highlight: 'glow', markOpen: false, multi: true, buttons: [{ id: 'desktop', on: false }], look: 'own', folders: [{ label: 'Skin' }], dragPin: false };
const sk = normalizeDockOptions(null, skinSays);
check('not picked: the skin\'s size, names, side and marks', sk.size === 'large' && sk.text === 'under' && sk.place === 'left' && sk.highlight === 'glow' && sk.markOpen === false);
check('a skin never says what is his alone: the buttons, more than one window, folders, his own look, dragging', sk.multi === false && sk.buttons.every((b) => b.on) && sk.look === 'skin' && sk.folders.length === 0 && sk.dragPin === true && same(dockOptionBase(skinSays), sk));
check('what he picked wins over the skin, and only what he picked is kept', normalizeDockOptions({ size: 'small' }, skinSays).size === 'small' && normalizeDockOptions({ size: 'small' }, skinSays).text === 'under' && same(dockOptionsDiff(normalizeDockOptions({ size: 'small' }, skinSays), skinSays), { size: 'small' }) && same(dockOptionsDiff(sk, skinSays), {}));
check('a pick that is the framework\'s default is still his pick under a skin that says otherwise', same(dockOptionsDiff(withDockOption(sk, 'place', 'bottom').options, skinSays), { place: 'bottom' }) && normalizeDockOptions({ place: 'bottom' }, skinSays).place === 'bottom');
check('another skin: what he did not pick follows it, what he picked stays', normalizeDockOptions({ size: 'small' }, { size: 'medium', text: 'beside' }).text === 'beside' && normalizeDockOptions({ size: 'small' }, { text: 'beside' }).size === 'small');

/* ------------------------------------------------------------------ pure: the model, with 3 and with 30 apps */

const live = { badges: { notes: 4, mail: 120, books: 0 }, progress: { mail: 0.4, books: 1 }, attention: ['books'] };
const m3 = dockModel({ options: normalizeDockOptions({ text: 'under', attention: 'bounce', look: 'own', highlight: 'line', colors: { mail: 'sea' }, middleClick: 'new', multi: true }), dock: dock3, live, apps: [{ id: 'mail', label: 'Mail', short: 'Post' }] });
const [n3, mail3, books3] = appsOf(m3) as [DockAppEntry, DockAppEntry, DockAppEntry];
check('3 apps: each with its name, badge, ring and state', same([n3.text.text, n3.badge?.text, n3.ring, n3.marks.front], ['Notes', '4', null, 'line']) && same([mail3.text.text, mail3.badge?.text, mail3.ring, mail3.color], ['Post', '99+', { value: 0.4, said: '40% done' }, 'sea']) && same([books3.badge, books3.ring, books3.attention, books3.marks.count], [null, null, 'bounce', 2]));
check('and all of it in words: counts, progress and wanting him are never a mark alone', mail3.said === 'Mail (pinned, 120 new, 40% done)' && books3.said === 'Books (2 windows, minimized, wants you)');
check('a middle click opens another window only where it can: the app is open, more than one is allowed, it does not run in one window', same(n3.actions.middleClick, { do: 'run', command: 'amberx.window.new', args: { app: 'notes' } }) && same(mail3.actions.middleClick, { do: 'run', command: 'amberx.open', args: { app: 'mail' } }));
check('less motion: nothing bounces or grows, whatever is picked', (() => { const m = dockModel({ options: normalizeDockOptions({ attention: 'bounce', magnify: true }), dock: dock3, live, lessMotion: true }); return m.motion === 'off' && !m.magnify && appsOf(m)[2]!.attention === 'dot'; })());
check('marks off: no badge, ring, count or dot, and the words still say the state', (() => { const m = dockModel({ options: normalizeDockOptions({ markOpen: false, markFront: false, markCount: false, markBadge: false, markProgress: false, attention: 'off' }), dock: dock3, live }); return appsOf(m).every((a) => !a.marks.open && a.marks.front === 'none' && a.marks.count === null && !a.badge && !a.ring && !a.attention) && appsOf(m)[2]!.said === 'Books (2 windows, minimized)'; })());

const names30 = Array.from({ length: 30 }, (_, n) => `app${n + 1}`);
const dock30: DockItem[] = names30.map((id, n) => ({ id, label: `App number ${n + 1}`, icon: 'layers', pinned: n < 12, open: n >= 10, focused: n === 29, minimized: false, command: 'amberx.open', address: `view:amberx-desktop/dock:main/button:${id}`, windows: n >= 10 ? [{ key: id, n: 1, label: id, focused: n === 29, minimized: false, address: id }] : [], single: false, iconless: false }));
const m30 = dockModel({ options: o0, dock: dock30 });
check('30 apps: every one is on the dock once, pinned in pin order then the open ones, with its own address', m30.count.apps === 30 && same(appsOf(m30).map((a) => a.id), names30) && new Set(m30.entries.map((e) => `${e.kind}:${e.id}`)).size === m30.entries.length && new Set(appsOf(m30).map((a) => a.address)).size === 30 && m30.count.open === 20 && same(m30.parts.map((p) => [p.id, p.entries.length]), [['buttons', 4], ['pinned', 12], ['open', 18]]));
check('30 apps with names: the long ones are cut short, the one in front is marked once', (() => { const m = dockModel({ options: normalizeDockOptions({ text: 'beside' }), dock: dock30 }); return appsOf(m).every((a) => a.text.shown && a.text.text.length <= 12 && a.text.where === 'beside') && appsOf(m).filter((a) => a.front).length === 1; })());
const apps30 = names30.map((id, n) => ({ id, label: `App number ${n + 1}`, icon: 'layers' }));
const busy = normalizeDockOptions({ parts: [{ id: 'recent', on: true }, { id: 'folders', on: true }, { id: 'pinned', on: true }, { id: 'open', on: false }], recent: 4, side: 'end', widgets: [{ id: 'clock', on: true }, { id: 'approvals', on: true }], folders: [{ label: 'Work', apps: ['app1', 'app11', 'app30', 'gone'] }, { label: 'Empty' }], separators: false });
const mb = dockModel({ options: busy, dock: dock30, apps: [...apps30, { id: 'old1', label: 'Old one', icon: 'file' }, { id: 'old2', label: 'Old two', icon: 'file' }], recent: ['app5', 'old1', 'app30', 'old2', 'nobody'], live: { widgets: { clock: { text: '10:42' } }, badges: { app1: 2, app30: 3 } } });
check('his order of the parts: lately used, folders, pinned; the buttons at the end with the widgets before them; no separators', same(mb.parts.map((p) => p.id), ['recent', 'folders', 'pinned', 'widgets', 'buttons']) && !mb.entries.some((e) => e.kind === 'separator'));
check('lately used: only apps that are neither pinned nor open, newest first, as many as he set, never one that is not installed', same(mb.parts[0]!.entries.map((e) => e.id), ['old1', 'old2']) && (mb.parts[0]!.entries[0] as DockAppEntry).state === 'lately used');
const folder = mb.parts[1]!.entries[0] as Extract<(typeof mb.entries)[number], { kind: 'folder' }>;
check('a folder holds its apps (open or not) and they are not on the dock a second time; it says how many are open and adds up their counts', folder.kind === 'folder' && same(folder.apps.map((a) => a.id), ['app1', 'app11', 'app30']) && folder.open && folder.front && folder.said === 'Work (folder, 3 apps, 2 open)' && folder.badge?.count === 5 && !mb.parts[2]!.entries.some((e) => ['app1', 'app11'].includes(e.id)) && (mb.parts[1]!.entries[1] as typeof folder).said === 'Empty (folder, empty)');
check('with the Open part off, apps that are open and not pinned are off the dock; the pinned ones stay', mb.parts[2]!.entries.length === 10 && mb.count.apps === 15);
check('with the Pinned part off, a pinned app that is open is still on the dock', (() => { const m = dockModel({ options: normalizeDockOptions({ parts: [{ id: 'pinned', on: false }] }), dock: dock3 }); return same(appsOf(m).map((a) => [a.id, a.part]), [['notes', 'open'], ['books', 'open']]); })());
check('widgets: one the host knows says its value, one it does not says so; each has an icon and an address', same(mb.parts[3]!.entries.map((e) => (e.kind === 'widget' ? [e.id, e.known, e.said, e.icon] : [])), [['clock', true, 'Clock: 10:42', 'clock'], ['approvals', false, 'Approvals waiting: not known yet', 'approvals']]));
check('each of the dock\'s own buttons has an icon of its own', same(m30.parts[0]!.entries.map((e) => (e.kind === 'button' ? e.icon : '')), ['dock-desktop', 'dock-edit', 'dock-skins', 'dock-settings']) && new Set(Object.values(DOCK_BUTTON_ICONS)).size === 4 && Object.values(DOCK_BUTTON_ICONS).every((n) => /^dock-[a-z]+$/.test(n)));
check('place and width: each side, a set width, where it sits; a side dock does not run across', (['bottom', 'top', 'left', 'right'] as const).every((place) => { const m = dockModel({ options: normalizeDockOptions({ place, width: 'set', widthSet: 40, align: 'end' }), dock: dock30 }); return m.place === place && m.across === (place === 'bottom' || place === 'top') && same(m.width, { mode: 'set', set: 40 }) && m.align === 'end' && m.count.apps === 30; }));
check('collapsed it is a tab that opens it; hidden for a full screen window and back when the window leaves full screen', (() => { const c = dockModel({ options: normalizeDockOptions({ show: 'collapsed' }), dock: dock3 }); const f = normalizeDockOptions({ show: 'full-screen' }); return c.bar.state === 'tab' && c.tab.command === 'amberx.dock.expand' && c.tab.icon === 'dock' && dockModel({ options: f, dock: dock3, fullScreen: true }).bar.state === 'hidden' && dockModel({ options: f, dock: dock3 }).bar.state === 'shown' && dockModel({ options: normalizeDockOptions({ show: 'collapsed' }), dock: dock3, opened: true }).bar.state === 'shown'; })());
check('the same input gives the same model', same(dockModel({ options: busy, dock: dock30, apps: apps30 }), dockModel({ options: busy, dock: dock30, apps: apps30 })));

/* ------------------------------------------------------------------ pure: docks saved by name */

const work = normalizeDockOptions({ size: 'large', text: 'under', place: 'left' });
let sv = saveDockAs(normalizeSavedDocks(null), '  Work  ', work);
check('a dock is saved under a name with only what he picked', !sv.refused && sv.name === 'Work' && !sv.again && same(sv.saved.docks, [{ name: 'Work', row: { size: 'large', text: 'under', place: 'left' } }]));
check('no name is refused in plain words', /Give the dock a name/.test(saveDockAs(sv.saved, '   ', work).refused ?? ''));
const sv2 = saveDockAs(sv.saved, 'work', o0);
check('the same name saves it again in its place', sv2.again && sv2.saved.docks.length === 1 && sv2.name === 'Work' && same(sv2.saved.docks[0]!.row, {}));
check('it is found as written or as said, and the dock says which saved one it is at', findSavedDock(sv.saved, 'the work dock')?.name === 'Work' && findSavedDock(sv.saved, 'WORK')?.name === 'Work' && findSavedDock(sv.saved, 'play') === null && currentSavedDock(sv.saved, work) === 'Work' && currentSavedDock(sv.saved, o0) === null);
let full = normalizeSavedDocks(null);
for (let n = 0; n < MAX_SAVED_DOCKS; n++) full = saveDockAs(full, `Dock ${n + 1}`, work).saved;
check(`at most ${MAX_SAVED_DOCKS} saved docks, and it says so; saving one again still works`, /the most there can be/.test(saveDockAs(full, 'One more', work).refused ?? '') && !saveDockAs(full, 'Dock 3', o0).refused);
check('a saved dock with Desktop and Settings both off still reads with a way back', normalizeDockOptions(normalizeSavedDocks({ docks: [{ name: 'Bare', row: { buttons: [{ id: 'desktop', on: false }, { id: 'settings', on: false }] } }] }).docks[0]!.row).buttons.some((b) => b.id === 'settings' && b.on));

/* ------------------------------------------------------------------ pure: the one list of the options */

const groupIds = ['size', 'text', 'hide', 'place', 'contents', 'marks', 'look', 'behavior', 'docks'];
const gs = dockOptionGroups({ options: o0, pins: [{ id: 'notes', label: 'Notes' }] });
const rowsOf = (list: typeof gs) => list.flatMap((g) => g.options);
check('the options are one list in nine groups: size, text, hide and collapse, place, what is in it, what an icon shows, look, behavior, docks', same(DOCK_OPTION_GROUPS.map((g) => g.id), groupIds) && same(gs.map((g) => g.id), groupIds) && gs.every((g) => g.options.length > 0) && rowsOf(gs).length === DOCK_OPTIONS.length && new Set(DOCK_OPTIONS.map((d) => d.key)).size === DOCK_OPTIONS.length);
check('every option of dock-prefs@2 is in the list, and nothing in the list is not an option', same(Object.keys(DOCK_OPTION_DEFAULTS).filter((k) => k !== '$axf' && k !== 'showWas').sort(), DOCK_OPTIONS.filter((d) => d.key !== 'saved' && d.key !== 'reset').map((d) => d.key).sort()));
check('every one has a plain name, a hint, a level, a value in words and the command a pick runs', rowsOf(gs).every((r) => /^[A-Z]/.test(r.label) && r.hint.length > 0 && ['simple', 'basic', 'developer', 'administrator'].includes(r.level) && r.valueLabel.length > 0 && DOCK_OPTION_COMMANDS.includes(r.command)));
check('a choice lists its values with the one in force ticked; a switch has its flip; a slider its range', (() => { const r = rowsOf(gs); const text = r.find((x) => x.key === 'text')!; const mag = r.find((x) => x.key === 'magnify')!; const h = r.find((x) => x.key === 'height')!; return same(text.choices!.map((c) => [c.id, c.on, c.command, c.args]), [['text-none', true, 'amberx.dock.text', { text: 'none' }], ['text-under', false, 'amberx.dock.text', { text: 'under' }], ['text-beside', false, 'amberx.dock.text', { text: 'beside' }], ['text-front', false, 'amberx.dock.text', { text: 'front' }], ['text-hover', false, 'amberx.dock.text', { text: 'hover' }]]) && same([mag.flip!.command, mag.flip!.args, mag.flip!.on], ['amberx.dock.magnify', { on: true }, false]) && same(h.range, { min: 50, max: 200, step: 5, unit: '%' }) && h.valueLabel === '100%'; })());
check('the quick ones are the dock\'s own menu: the three sizes, names, when it shows, the side, buttons, apps, look, growing icons, animations, more than once, saved docks, back as it was', same(rowsOf(dockQuickOptions({ options: o0 })).map((r) => r.key), ['size', 'text', 'show', 'place', 'buttons', 'parts', 'look', 'magnify', 'motion', 'multi', 'saved', 'reset']));
check('the parts that fit other bars too are marked: size, text, collapse, badge, highlight', same([...new Set(DOCK_OPTIONS.map((d) => d.shared).filter(Boolean))].sort(), ['badge', 'collapse', 'highlight', 'size', 'text']));
check('an option with no effect now says why in plain words, and stops when it has one', (() => { const idle = (o: DockOptions, k: string) => rowsOf(dockOptionGroups({ options: o })).find((r) => r.key === k)!.idle; return /Look is My own/.test(idle(o0, 'corners') ?? '') && idle(normalizeDockOptions({ look: 'own' }), 'corners') === undefined && /A set width/.test(idle(o0, 'widthSet') ?? '') && /Names is on/.test(idle(o0, 'textLong') ?? '') && /fills its edge/.test(idle(normalizeDockOptions({ width: 'full' }), 'align') ?? ''); })());
check('a changed option says what it is when not picked and has its Reset; one the skin says is marked so', (() => { const r = rowsOf(dockOptionGroups({ options: normalizeDockOptions({ place: 'top' }, skinSays), skin: skinSays })); const place = r.find((x) => x.key === 'place')!; const text = r.find((x) => x.key === 'text')!; return place.changed && place.default === 'Left' && same(place.reset?.args, { place: 'left' }) && !text.changed && text.fromSkin && !r.find((x) => x.key === 'width')!.fromSkin; })());
check('the buttons list locks the last way back; the last gesture with the menu is locked the same way', (() => { const r = rowsOf(dockOptionGroups({ options: { ...offDesk.options, rightClick: 'open' } })); const b = r.find((x) => x.key === 'buttons')!; const hold = r.find((x) => x.key === 'hold')!; return /Keep Desktop or Settings/.test(b.rows!.find((x) => x.id === 'settings')!.actions[0]!.locked ?? '') && !b.rows!.find((x) => x.id === 'edit')!.actions[0]!.locked && hold.choices!.filter((c) => c.locked).length === hold.choices!.length - 1 && !hold.choices!.find((c) => c.on)!.locked; })());
check('saved docks list each one with Switch to it and Forget (asked first), and mark the one the dock is at', (() => { const r = rowsOf(dockOptionGroups({ options: work, saved: sv.saved })).find((x) => x.key === 'saved')!; return same(r.rows!.map((x) => [x.label, x.on, x.actions.map((a) => a.command)]), [['Work', true, ['amberx.dock.use', 'amberx.dock.forget']]]) && /Forget the saved dock Work/.test(r.rows![0]!.actions[1]!.confirm ?? '') && r.valueLabel === 'Work'; })());
check('back as it started is one button, asked first, and says when there is nothing to put back', (() => { const at = (o: DockOptions) => rowsOf(dockOptionGroups({ options: o })).find((x) => x.key === 'reset')!; return at(work).actions![0]!.confirm === DOCK_RESET_CONFIRM && !at(work).actions![0]!.locked && /as it started/.test(at(o0).actions![0]!.locked ?? ''); })());

/* ------------------------------------------------------------------ live: every option is a command, by a tap and by voice */

{
  const C = deskOf();
  for (const [id, label] of [['notes', 'Notes'], ['mail', 'Mail'], ['books', 'Books']] as const) C.add(id, label, id === 'mail' ? { single: true } : {});
  const go = (id: string, args: Record<string, unknown> = {}) => C.shell.run(id, args);
  const opts = async () => (await C.pages.dock()).options;
  const registered = new Map(C.shell.commands().map((c) => [c.id, c] as const));
  check(`every option has a command: all ${DOCK_OPTION_COMMANDS.length} are registered, each with an address of its own and words to say`, DOCK_OPTION_COMMANDS.length >= 55 && DOCK_OPTION_COMMANDS.every((id) => { const c = registered.get(id); return !!c && c.address.startsWith('view:amberx-desktop/function:dock-') && c.phrases.length > 0; }) && new Set(DOCK_OPTION_COMMANDS.map((id) => registered.get(id)?.address)).size === DOCK_OPTION_COMMANDS.length, DOCK_OPTION_COMMANDS.filter((id) => !registered.get(id)?.phrases.length).join(' '));
  check('every option names commands that are there', DOCK_OPTIONS.every((d) => d.commands.length > 0 && d.commands.every((c) => registered.has(`amberx.${c}`))));
  const spoken = C.shell.commands().filter((c) => c.id.startsWith('amberx.dock.')).flatMap((c) => c.phrases.filter((p) => !p.includes('*')));
  check('no two dock commands answer to the same words', new Set(spoken).size === spoken.length, spoken.filter((p, n) => spoken.indexOf(p) !== n).join(' | '));

  // each plain option, each value, by its command: kept on axHub and read back
  const failed: string[] = [];
  for (const d of scalars) for (const v of valuesOf(d)) {
    if ((DOCK_GESTURES as readonly string[]).includes(d.key)) await go(`amberx.dock.${d.key === 'hold' ? 'right-click' : 'hold'}`, { [d.key === 'hold' ? 'rightClick' : 'hold']: 'menu' });
    const res = await go(`amberx.${d.commands[0]}`, d.kind === 'switch' ? { on: v } : { [d.key]: v });
    const now = (await opts()) as unknown as Record<string, unknown>;
    if (!res.ok || now[d.key] !== v || !same(normalizeDockOptions(C.row()), now)) failed.push(`${d.key}=${String(v)}${res.ok ? '' : `: ${res.message}`}`);
  }
  check('each option takes each of its values through its command, and what is kept reads back the same', failed.length === 0, failed.join(' | '));
  let q = await go('amberx.dock.reset');
  check('the one button back: every option as it started, and no row left', q.ok && same(await opts(), DOCK_OPTION_DEFAULTS) && C.row() === undefined);

  // by voice, one of every kind and every group
  const said: Array<[string, string, (o: DockOptions) => boolean]> = [
    ['dock icons 150 percent', 'amberx.dock.icon-size', (o) => o.iconSize === 150],
    ['dock icons 120', 'amberx.dock.size', (o) => o.iconSize === 120],
    ['dock icons small', 'amberx.dock.size', (o) => o.size === 'small' && o.iconSize === null],
    ['make the dock text bigger', 'amberx.dock.text-size', (o) => o.textSize === 115],
    ['dock height 80', 'amberx.dock.height', (o) => o.height === 80],
    ['dock names under the icons', 'amberx.dock.text', (o) => o.text === 'under'],
    ['dock names only the one in front', 'amberx.dock.text', (o) => o.text === 'front'],
    ['dock long names scroll', 'amberx.dock.text-long', (o) => o.textLong === 'scroll'],
    ['set the dock to hide for full screen', 'amberx.dock.show', (o) => o.show === 'full-screen'],
    ['dock swipe off', 'amberx.dock.swipe', (o) => o.swipe === false],
    ['put the dock on the left', 'amberx.dock.place', (o) => o.place === 'left'],
    ['dock on the top', 'amberx.dock.place', (o) => o.place === 'top'],
    ['dock width full', 'amberx.dock.width', (o) => o.width === 'full'],
    ['set the dock width to 45', 'amberx.dock.width-set', (o) => o.widthSet === 45],
    ['align the dock end', 'amberx.dock.align', (o) => o.align === 'end'],
    ['dock part lately used on', 'amberx.dock.part', (o) => o.parts.find((p) => p.id === 'recent')!.on],
    ['move the dock part lately used first', 'amberx.dock.part.move', (o) => o.parts[0]!.id === 'recent'],
    ['dock lately used 5', 'amberx.dock.recent', (o) => o.recent === 5],
    ['dock separators off', 'amberx.dock.separators', (o) => o.separators === false],
    ['dock widget clock on', 'amberx.dock.widget', (o) => o.widgets.find((w) => w.id === 'clock')!.on],
    ['dock widget builds running', 'amberx.dock.widget', (o) => o.widgets.find((w) => w.id === 'builds')!.on],
    ['dock widget clock off', 'amberx.dock.widget', (o) => !o.widgets.find((w) => w.id === 'clock')!.on],
    ['turn off dock badges', 'amberx.dock.mark-badge', (o) => o.markBadge === false],
    ['dock progress rings off', 'amberx.dock.mark-progress', (o) => o.markProgress === false],
    ['dock open mark off', 'amberx.dock.mark-open', (o) => o.markOpen === false],
    ['dock attention bounce', 'amberx.dock.attention', (o) => o.attention === 'bounce'],
    ['dock look my own', 'amberx.dock.look', (o) => o.look === 'own'],
    ['dock background plum', 'amberx.dock.background', (o) => o.background === 'plum'],
    ['dock see through 60', 'amberx.dock.see-through', (o) => o.seeThrough === 60],
    ['dock blur less', 'amberx.dock.blur', (o) => o.blur === 30],
    ['dock corners pill', 'amberx.dock.corners', (o) => o.corners === 'pill'],
    ['dock shadow none', 'amberx.dock.shadow', (o) => o.shadow === 'none'],
    ['dock edge thick', 'amberx.dock.edge', (o) => o.edge === 'thick'],
    ['dock highlight glow', 'amberx.dock.highlight', (o) => o.highlight === 'glow'],
    ['color notes plum on the dock', 'amberx.dock.color', (o) => o.colors.notes === 'plum'],
    ['dock double tap new window', 'amberx.dock.double-tap', (o) => o.doubleTap === 'new'],
    ['dock middle click minimize', 'amberx.dock.middle-click', (o) => o.middleClick === 'minimize'],
    ['dock tap open', 'amberx.dock.tap', (o) => o.tap === 'open'],
    ['dock right click list its windows', 'amberx.dock.right-click', (o) => o.rightClick === 'windows'],
    ['dock preview hover', 'amberx.dock.preview', (o) => o.preview === 'hover'],
    ['turn on dock magnify', 'amberx.dock.magnify', (o) => o.magnify === true],
    ['dock drag to unpin off', 'amberx.dock.drag-unpin', (o) => o.dragUnpin === false],
    ['dock drag to order off', 'amberx.dock.drag-order', (o) => o.dragOrder === false],
    ['dock drag to pin off', 'amberx.dock.drag-pin', (o) => o.dragPin === false],
  ];
  const unheard: string[] = [];
  for (const [text, id, ok] of said) { const res = await C.shell.voice(text); if (!res.ok || res.command !== id || !ok(await opts())) unheard.push(`"${text}" -> ${res.ok ? res.command : res.message}`); }
  check(`by voice: ${said.length} things said, each heard by its own command and done`, unheard.length === 0, unheard.join(' | '));
  check('the row is dock-prefs@2 now, and the shell still reads what it knows from it', (C.row() as { $axf: string }).$axf === DOCK_OPTIONS_FRAME && same(normalizeDockPrefs(C.row()), (await C.pages.dock()).prefs));
  check('what was said that the dock\'s old commands answer to still goes to them', (await C.shell.voice('make the dock icons big')).command === 'amberx.dock.size' && (await opts()).size === 'large' && (await C.shell.voice('dock spacing tight')).command === 'amberx.dock.spacing' && (await C.shell.voice('hide the dock')).command === 'amberx.dock.hide');

  // what a command will not do, in plain words
  q = await C.shell.voice('dock names sideways');
  check('a value it does not have says the ones it has', !q.ok && q.code === 'invalid' && /Names is one of: None, Under the icons, Beside the icons/.test(q.message));
  q = await C.shell.voice('dock height enormous');
  check('a slider told something that is not a number says what it takes', !q.ok && q.code === 'invalid' && /a number from 50 to 200 percent, or say bigger, smaller or normal/.test(q.message));
  q = await go('amberx.dock.height', { height: 5000 });
  check('a number past the end is held to the end', q.ok && (await opts()).height === 200);
  await go('amberx.dock.right-click', { rightClick: 'open' });
  q = await C.shell.voice('dock hold nothing');
  check('the last gesture with an app\'s menu cannot be given away: refused, nothing changed', !q.ok && /Keep an app's menu/.test(q.message) && (await opts()).hold === 'menu');
  q = await go('amberx.dock.corners', { corners: 'round' });
  check('an option that shows only with his own look says so when the look is the skin\'s', (await go('amberx.dock.look', { look: 'skin' })).ok && /Used when Look is My own/.test(String((await go('amberx.dock.corners', { corners: 'square' })).message)) && q.ok);

  // collapse and back
  await go('amberx.dock.reset');
  await C.shell.voice('hide the dock');
  q = await C.shell.voice('collapse the dock');
  check('"collapse the dock": a small tab, and it says how to open it', q.ok && q.command === 'amberx.dock.collapse' && (await opts()).show === 'collapsed' && /open the dock/.test(String(q.message)));
  q = await C.shell.voice('open the dock');
  check('"open the dock": back to what it was before (hides by itself), never an app called "the dock"', q.ok && q.command === 'amberx.dock.expand' && (await opts()).show === 'auto');
  q = await C.shell.voice('open the dock');
  check('opening a dock that is not collapsed changes nothing and says what it is', q.ok && (await opts()).show === 'auto' && /not collapsed/.test(String(q.message)));
  q = await go('amberx.dock.show', { show: 'collapsed' });
  check('picked from the list it is the same collapse', q.ok && (await opts()).show === 'collapsed' && (await opts()).showWas === 'auto' && (await C.pages.dock()).prefs.show === 'always');

  // the way back, through the new row
  await go('amberx.dock.reset');
  await go('amberx.dock.text', { text: 'under' });
  await go('amberx.dock.button', { button: 'desktop', on: false });
  q = await go('amberx.dock.button', { button: 'settings', on: false });
  check('one of Desktop and Settings always stays, with new options in the row too', !q.ok && /Keep Desktop or Settings/.test(q.message) && (await opts()).buttons.find((b) => b.id === 'settings')!.on && (await opts()).text === 'under');
  await go('amberx.dock.button', { button: 'desktop', on: true });

  // folders
  await go('amberx.pin', { app: 'notes' });
  await go('amberx.pin', { app: 'mail' });
  q = await C.shell.voice('make a dock folder Work');
  check('"make a dock folder Work"', q.ok && q.command === 'amberx.dock.folder' && same((await opts()).folders, [{ id: 'work', label: 'Work', apps: [] }]));
  q = await C.shell.voice('make a dock folder work');
  check('the same name twice is refused', !q.ok && /already/.test(q.message));
  q = await C.shell.voice('put notes in the dock folder');
  check('"put notes in the dock folder": with one folder it goes there', q.ok && q.command === 'amberx.dock.folder.put' && same((await opts()).folders[0]!.apps, ['notes']));
  await C.shell.voice('new dock folder Play');
  q = await C.shell.voice('put mail in the dock folder');
  check('with two folders it asks which, naming them', !q.ok && /Which folder/.test(q.message) && /Work, Play/.test(q.message));
  q = await C.shell.voice('dock folder put notes in play');
  check('"dock folder put notes in play": an app is in one folder only', q.ok && same((await opts()).folders.map((f) => f.apps), [[], ['notes']]));
  q = await C.shell.voice('take notes out of the dock folder');
  check('"take notes out of the dock folder"', q.ok && (await opts()).folders.every((f) => f.apps.length === 0));
  q = await C.shell.voice('take notes out of the dock folder');
  check('an app that is in no folder says so', !q.ok && /not in a folder/.test(q.message));
  q = await C.shell.voice('remove the dock folder play');
  check('"remove the dock folder play"', q.ok && same((await opts()).folders.map((f) => f.id), ['work']));
  q = await C.shell.voice('remove the dock folder nowhere');
  check('a folder that is not there names the ones that are', !q.ok && /The folders are Work/.test(q.message));

  // docks saved by name
  await go('amberx.dock.reset');
  await go('amberx.dock.place', { place: 'left' });
  await go('amberx.dock.text', { text: 'beside' });
  q = await C.shell.voice('save the dock as Work');
  check('"save the dock as Work": kept in its own row on axHub', q.ok && q.command === 'amberx.dock.save' && same(C.data.get(`${SHELL_STORE_OWNER}|${DOCK_SAVED_DOC}`), { $axf: 'dock-saved@1', docks: [{ name: 'Work', row: { text: 'beside', place: 'left' } }] }) && same((await C.pages.dock()).saved, { names: ['Work'], current: 'Work' }));
  await go('amberx.dock.reset');
  await go('amberx.dock.size', { size: 'small' });
  await C.shell.voice('save this dock as Small');
  check('a second one; after a reset the dock is at none of them', same((await C.pages.dock()).saved.names, ['Work', 'Small']) && (await C.pages.dock()).saved.current === 'Small');
  q = await C.shell.voice('use the work dock');
  check('"use the work dock": one step and the dock is that one, all of it', q.ok && q.command === 'amberx.dock.use' && (await opts()).place === 'left' && (await opts()).text === 'beside' && (await opts()).size === 'medium' && (await C.pages.dock()).saved.current === 'Work' && (await C.shell.workspace()).dock.filter((d) => d.pinned).length === 2);
  q = await C.shell.voice('switch to the small dock');
  check('"switch to the small dock"', q.ok && (await opts()).size === 'small' && (await opts()).place === 'bottom');
  q = await C.shell.voice('use the play dock');
  check('a name that is not saved says the ones that are', !q.ok && /The saved docks are Work, Small/.test(q.message));
  q = await C.shell.voice('put the dock back');
  check('the one button back to how it started: the dock is as new, the saved docks and the pins stay', q.ok && same(await opts(), DOCK_OPTION_DEFAULTS) && C.row() === undefined && same((await C.pages.dock()).saved, { names: ['Work', 'Small'], current: null }) && (await C.shell.workspace()).dock.filter((d) => d.pinned).length === 2);
  q = await C.shell.voice('forget the small dock');
  check('"forget the small dock": only the saved one goes', q.ok && q.command === 'amberx.dock.forget' && same((await C.pages.dock()).saved.names, ['Work']));
  await go('amberx.dock.forget', { name: 'Work' });
  check('the last one forgotten leaves no row', !C.data.has(`${SHELL_STORE_OWNER}|${DOCK_SAVED_DOC}`));

  // what a dock-prefs@1 row on axHub does today, it does now
  C.data.set(`${SHELL_STORE_OWNER}|${DOCK_PREFS_DOC}`, { $axf: 'dock-prefs@1', size: 'large', show: 'auto', multi: true, buttons: [{ id: 'settings', on: true }, { id: 'desktop', on: true }, { id: 'edit', on: false }, { id: 'skins', on: true }] });
  const kept = await C.pages.dock();
  check('a dock-prefs@1 row already on axHub: the same dock as before, and the row is not touched by reading it', same(kept.prefs, normalizeDockPrefs(C.row())) && kept.options.size === 'large' && kept.options.show === 'auto' && kept.options.multi && (C.row() as { $axf: string }).$axf === 'dock-prefs@1');
  await go('amberx.dock.spacing', { spacing: 'tight' });
  check('changed with an old option it is still a dock-prefs@1 row, with everything he had', same(Object.keys(C.row()!).sort(), ['$axf', 'buttons', 'multi', 'show', 'size', 'spacing']) && (C.row() as { $axf: string }).$axf === 'dock-prefs@1' && same(normalizeDockPrefs(C.row()), { ...kept.prefs, spacing: 'tight' }));
  await go('amberx.dock.text', { text: 'hover' });
  check('changed with a new one, everything he had is still there', (C.row() as { $axf: string }).$axf === DOCK_OPTIONS_FRAME && (await opts()).size === 'large' && (await opts()).show === 'auto' && (await opts()).multi && !(await opts()).buttons.find((b) => b.id === 'edit')!.on && (await opts()).text === 'hover');
}

/* ------------------------------------------------------------------ live: the model of a running desktop, the skin's defaults, lately used */

{
  const data = new Map<string, unknown>();
  const store = (owner: string): ShellStore => ({
    value: async (rel, fallback = null) => (data.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${owner}|${rel}`))) : fallback),
    set: async (rel, v) => { data.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
    delete: async (rel) => { data.delete(`${owner}|${rel}`); },
  } as ShellStore);
  const sh = createAmberxShell({ store });
  let skinNow: unknown = { text: 'under', highlight: 'glow', multi: true };
  let liveNow: () => unknown = () => ({ badges: { a1: 7 }, widgets: { clock: { text: '9:05' } } });
  const dock = createDockPrefs({ shell: sh, store, openSettings: async () => ({}), skin: () => skinNow, live: () => liveNow() as never });
  for (let n = 1; n <= 30; n++) sh.install({ id: `a${n}`, label: `App ${n}`, icon: 'layers', kind: 'app' });
  check('not picked: the running dock is the skin\'s, and nothing is kept for it', (await dock.options()).text === 'under' && (await dock.options()).highlight === 'glow' && (await dock.options()).multi === false && !data.has(`${SHELL_STORE_OWNER}|${DOCK_PREFS_DOC}`));
  await sh.run('amberx.dock.text', { text: 'none' });
  check('a pick against the skin is kept even when it is the framework\'s default', same(data.get(`${SHELL_STORE_OWNER}|${DOCK_PREFS_DOC}`), { $axf: DOCK_OPTIONS_FRAME, text: 'none' }) && (await dock.options()).text === 'none');
  await sh.run('amberx.dock.text', { text: 'under' });
  check('picking what the skin says keeps nothing: he follows the skin again', !data.has(`${SHELL_STORE_OWNER}|${DOCK_PREFS_DOC}`));
  skinNow = { text: 'beside' };
  check('another skin: the dock follows it', (await dock.options()).text === 'beside' && (await dock.options()).highlight === 'dot');
  skinNow = undefined;
  check('no skin says anything: the defaults', same(await dock.options(), DOCK_OPTION_DEFAULTS));

  for (const id of ['a1', 'a2', 'a3']) await sh.run('amberx.pin', { app: id });
  await sh.run('amberx.open', { app: 'a2' });
  let m = await dock.model();
  check('3 apps on a running desktop: the buttons, the three pinned, the open one in front, the count on its app', same(m.entries.map((e) => e.id), ['desktop', 'edit', 'skins', 'settings', 'sep-pinned', 'a1', 'a2', 'a3']) && (m.entries[6] as DockAppEntry).front && (m.entries[5] as DockAppEntry).badge?.text === '7' && m.count.open === 1 && (m.entries[0] as { pressed: boolean }).pressed === false);
  check('the lately used ones are not kept while their part is off', !data.has(`${SHELL_STORE_OWNER}|${DOCK_RECENT_DOC}`));
  await sh.run('amberx.dock.part', { part: 'recent', on: true });
  for (let n = 4; n <= 30; n++) await sh.run('amberx.open', { app: `a${n}` });
  m = await dock.model();
  check('30 apps on a running desktop: every one on the dock once, the last opened in front', m.count.apps === 30 && m.count.open === 28 && new Set(m.entries.map((e) => `${e.kind}:${e.id}`)).size === m.entries.length && m.entries.filter((e) => e.kind === 'app' && e.front).map((e) => e.id).join() === 'a30');
  for (let n = 4; n <= 30; n++) await sh.run('amberx.window.close', { app: `a${n}` });
  m = await dock.model();
  check('closed again, the dock keeps the three it was told to, newest first, kept on axHub', same(m.parts.find((p) => p.id === 'recent')?.entries.map((e) => e.id), ['a30', 'a29', 'a28']) && (data.get(`${SHELL_STORE_OWNER}|${DOCK_RECENT_DOC}`) as { $axf: string; apps: string[] }).$axf === 'dock-recent@1' && (data.get(`${SHELL_STORE_OWNER}|${DOCK_RECENT_DOC}`) as { apps: string[] }).apps.length === 20);
  await sh.run('amberx.dock.widget', { widget: 'clock', on: true });
  liveNow = () => { throw new Error('the host is busy'); };
  m = await dock.model({ lessMotion: true, opened: true });
  check('a host that cannot say what is going on right now still gets its dock drawn', m.count.apps === 6 && m.entries.some((e) => e.kind === 'widget' && e.id === 'clock' && !e.known) && m.motion === 'off');
  const g = await dock.groups();
  check('the running list of options: nine groups, the pinned apps offered a color, each command there', g.length === 9 && same(g.flatMap((x) => x.options).find((r) => r.key === 'colors')!.rows!.map((r) => r.id), ['a1', 'a2', 'a3']) && g.flatMap((x) => x.options).every((r) => sh.commands().some((c) => c.id === r.command)));
  dock.dispose();
  await sh.run('amberx.open', { app: 'a9' });
  check('let go of, it stops keeping the lately used ones', (data.get(`${SHELL_STORE_OWNER}|${DOCK_RECENT_DOC}`) as { apps: string[] }).apps[0] === 'a30');
}

console.log(`desktop-dock: ${passed} passed, ${failed} failed`);
if (failed) (globalThis as any).process.exit(1);
}
main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
