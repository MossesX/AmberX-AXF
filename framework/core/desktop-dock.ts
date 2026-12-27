/**
 * desktop-dock@1: setting up the dock at the bottom of the desktop (Brett, Dec 26 2026, voice):
 *
 *   "I want to be able to hold down on the navigation menu at the bottom and configure that, like the icons, the
 *    behavior, animations. Like if you can have multiple the same window open … I want to be able to change the size
 *    of the icons in the nav menus."
 *
 *   the dock's menu    a hold or a right-click on the dock (not on an app's icon) opens `dockMenu()`: the quick ones
 *                      (icon size, hides by itself, animations, which of the desktop's buttons show, the same window
 *                      more than once) and Dock settings. Only what works now is in it.
 *   an icon's menu     a hold or a right-click on one app's icon opens `dockItemMenu()`: Open, its windows when it has
 *                      more than one, New window where it can, Pin or Unpin, Close (and Close every window).
 *   Dock settings      the Dock section of Desktop settings (`dockSettings()`): icon size, the desktop's buttons and
 *                      which end they sit at, the order of everything on the dock, spacing, always there or hides by
 *                      itself, animations, the same window more than once, what is pinned, and the dock back as it was.
 *
 * What is kept is dock-prefs@1 (`amberx-desktop.ts`): one row in the shell's own part of the store on axHub, which is
 * the signed-in person's own, so each user has their own dock. Every change is a command (`amberx.dock.*`), with
 * spoken phrases, so it works by a tap, by voice, REST and MCP. Desktop and Settings are never both taken off the
 * dock (`dockButtonLocked`); the settings stay reachable whatever is hidden, from the desktop's own menu (a hold on an
 * empty spot) and by voice ("dock settings").
 *
 * Pure parts first, then the running half. No DOM. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import {
  DESKTOP_ADDRESS, DOCK_ADDRESS, DOCK_BUTTONS, DOCK_DEFAULTS, DOCK_MOTIONS, DOCK_PREFS_DOC, DOCK_SHOWS, DOCK_SIDES, DOCK_SIZES, DOCK_SPACINGS, DOCK_WORDS,
  dockButtonLocked, dockPrefsDiff, findApp, moveDockButton, normalizeDockPrefs, withDockButton,
  type DockButton, type DockItem, type DockPrefs,
} from './amberx-desktop';
import type { SettingsAction, SettingsItem, SettingsOption } from './amberx-settings';
import type { SettingsLevel } from './engines/settingsui';
import { SHELL_STORE_OWNER, ShellError, type AmberxShell, type ShellCommandSpec, type ShellStore, type ShellStoreSource } from './amberx-shell';
import type { DesktopMenuItem } from './desktop-settings';

export const DOCK_FRAME = 'desktop-dock@1';
/** The shell's commands for the dock (registered as `amberx.<id>`). */
export const DOCK_COMMANDS = Object.freeze({
  settings: 'dock.settings', size: 'dock.size', spacing: 'dock.spacing', show: 'dock.show', hide: 'dock.hide', keep: 'dock.keep',
  motion: 'dock.motion', button: 'dock.button', buttonShow: 'dock.button.show', buttonHide: 'dock.button.hide',
  move: 'dock.move', first: 'dock.first', last: 'dock.last', side: 'dock.side', multi: 'dock.multi', reset: 'dock.reset',
} as const);
/** console-control@1 address of the dock's menu, an icon's menu and a function of the dock. */
export const DOCK_MENU_ADDRESS = `${DOCK_ADDRESS}/menu:dock`;
export const dockItemMenuAddress = (appId: string) => `${DOCK_ADDRESS}/button:${appId}/menu:dock-item`;
/** Desktop settings (its Dock section is Dock settings): the same address as `DESKTOP_SETTINGS_ADDRESS`. */
export const DOCK_SETTINGS_SECTION_ADDRESS = `${DESKTOP_ADDRESS}/dialog:desktop-settings`;
/** The confirm Put the dock back as it was asks. */
export const DOCK_RESET_CONFIRM = 'Put the dock back as it was? Medium icons, every button on at the start, normal spacing, always there, full animations, and one window per app. What is pinned stays.';

const command = (id: string) => `amberx.${id}`;
const C = DOCK_COMMANDS;
const dashed = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '-');
const words = <K extends keyof typeof DOCK_WORDS>(k: K, v: string) => (DOCK_WORDS[k] as Record<string, readonly [string, string]>)[v]!;
const buttonOf = (id: DockButton) => DOCK_BUTTONS.find((b) => b.id === id)!;

/** What the menus and the Dock section are made from, besides the preferences. */
export interface DockState {
  prefs: DockPrefs;
  /** what is pinned, in pin order (label and whether it has an icon: one with none is not pinned) */
  pins: Array<{ id: string; label: string }>;
  /** the apps that run in one window only (their manifest says so) */
  single: Array<{ id: string; label: string }>;
  /** which of the desktop's buttons this host has (edit mode and the skin preview are a host's to have) */
  has: Record<DockButton, boolean>;
}

/* ================================================================== the menus (desktop-menu@1 items) */

/** The dock's own menu: the quick ones and Dock settings. Pure: the same state gives the same menu. */
export function dockMenu(s: DockState): { $axf: 'desktop-menu@1'; label: string; address: string; items: DesktopMenuItem[] } {
  const p = s.prefs;
  const radio = (k: 'size' | 'motion' | 'spacing', cmd: string, list: readonly string[]): DesktopMenuItem[] => list.map((v) => ({
    id: `${k}-${v}`, label: words(k, v)[0], hint: words(k, v)[1], command: command(cmd), args: { [k]: v }, on: p[k] === v,
  }));
  const buttons: DesktopMenuItem[] = p.buttons.filter((b) => s.has[b.id]).flatMap((b) => {
    // the last way back is not offered for taking off: it would do nothing
    if (b.on && dockButtonLocked(p, b.id)) return [];
    return [{ id: `button-${b.id}`, label: buttonOf(b.id).label, hint: b.on ? `Take ${buttonOf(b.id).label} off the dock` : `Put ${buttonOf(b.id).label} on the dock`, command: command(C.button), args: { button: b.id, on: !b.on }, on: b.on, toggle: true }];
  });
  const items: DesktopMenuItem[] = [
    { id: 'size', label: 'Icon size', hint: 'How big the icons on the dock are', items: radio('size', C.size, DOCK_SIZES) },
    { id: 'hides', label: 'Hides by itself', hint: p.show === 'auto' ? 'On: the dock comes back at the bottom edge. Press to keep it there' : 'Off: the dock is always there. Press to let it hide', command: command(C.show), args: { show: p.show === 'auto' ? 'always' : 'auto' }, on: p.show === 'auto', toggle: true },
    { id: 'motion', label: 'Animations', hint: 'How much the dock moves (none when the device asks for less motion)', items: radio('motion', C.motion, DOCK_MOTIONS) },
    ...(buttons.length ? [{ id: 'buttons', label: 'Desktop buttons', hint: 'Which of the desktop\'s own buttons show on the dock', items: buttons }] : []),
    { id: 'multi', label: 'Same window more than once', hint: p.multi ? 'On: an app can be open in more than one window. Press to turn it off' : 'Off: one window per app. Press to allow more', command: command(C.multi), args: { on: !p.multi }, on: p.multi, toggle: true },
    { id: 'sep-settings', label: '', separator: true },
    { id: 'dock-settings', label: 'Dock settings', hint: 'Everything about the dock: size, buttons, order, spacing, hiding, animations', command: command(C.settings), args: {} },
  ];
  if (Object.keys(dockPrefsDiff(p)).length) items.push({ id: 'reset', label: 'Put the dock back as it was', hint: 'Every dock setting back to how it started; what is pinned stays', command: command(C.reset), args: {}, confirm: DOCK_RESET_CONFIRM });
  return { $axf: 'desktop-menu@1', label: 'Dock', address: DOCK_MENU_ADDRESS, items };
}

/** One app's menu on the dock: Open, its windows, New window where it can, Pin or Unpin, Close. Pure. */
export function dockItemMenu(item: DockItem, prefs: DockPrefs): DesktopMenuItem[] {
  const out: DesktopMenuItem[] = [];
  const many = item.windows.length > 1;
  out.push({ id: 'open', label: item.open ? (many ? 'Show the last one' : 'Show') : 'Open', hint: item.open ? `Bring ${item.label} to the top` : `Open ${item.label}`, command: 'amberx.open', args: { app: item.id } });
  if (many) {
    out.push({ id: 'windows', label: `Windows (${item.windows.length})`, hint: `Each open window of ${item.label}`, items: item.windows.map((w) => ({ id: `window-${dashed(w.key)}`, label: w.label, hint: w.minimized ? 'Put away: bring it back' : w.focused ? 'On top now' : 'Bring it to the top', command: 'amberx.window.show', args: { window: w.key }, on: w.focused })) });
  }
  // a second window only where it can be: the dock allows it, the app does not run in one window only, it is open
  if (item.open && prefs.multi && !item.single) out.push({ id: 'new', label: 'New window', hint: `Open another window of ${item.label}: same data and settings, its own place`, command: 'amberx.window.new', args: { app: item.id } });
  if (!item.iconless) out.push(item.pinned
    ? { id: 'unpin', label: 'Unpin', hint: `Take ${item.label} out of the dock when it is closed`, command: 'amberx.unpin', args: { app: item.id } }
    : { id: 'pin', label: 'Pin', hint: `Keep ${item.label} in the dock when it is closed`, command: 'amberx.pin', args: { app: item.id } });
  if (item.open) {
    out.push({ id: 'sep-close', label: '', separator: true });
    out.push({ id: 'close', label: many ? 'Close this one' : 'Close', hint: many ? `Close the ${item.label} window on top` : `Close ${item.label}`, command: 'amberx.window.close', args: { app: item.id } });
    if (many) out.push({ id: 'close-all', label: `Close all ${item.windows.length}`, hint: `Close every window of ${item.label}`, command: 'amberx.window.close', args: { app: item.id, all: true }, confirm: `Close all ${item.windows.length} windows of ${item.label}? What is saved stays saved.` });
  }
  return out;
}

/* ================================================================== the Dock section of Desktop settings */

/** Where a setting and a button of the section are addressed, and the fields every setting shares (from Desktop settings). */
export interface DockSectionAt {
  setting(key: string): string;
  button(id: string): string;
  base(key: string, level: SettingsLevel): Pick<SettingsItem, 'key' | 'level' | 'shown' | 'address' | 'part'> & Record<string, unknown>;
}

/** The Dock section's settings, in order, from what the dock is now. Pure. */
export function dockSettings(s: DockState, at: DockSectionAt): SettingsItem[] {
  const p = s.prefs;
  const out: SettingsItem[] = [];
  const choice = (key: 'size' | 'spacing' | 'show' | 'motion' | 'side', cmd: string, list: readonly string[], label: string, hint: (v: string) => string, level: SettingsLevel) => {
    const now = p[key] as string;
    const changed = now !== DOCK_DEFAULTS[key];
    out.push({
      ...at.base(`dock.${key}`, level), kind: 'segmented', label, hint: hint(now), value: now, changed, default: words(key, DOCK_DEFAULTS[key] as string)[0],
      options: list.map((v): SettingsOption => ({ id: v, label: words(key, v)[0], hint: words(key, v)[1], on: v === now, command: command(cmd), args: { [key]: v }, address: at.button(`dock-${key}-${v}`) })),
      ...(changed ? { reset: { id: `reset-dock-${key}`, label: 'Reset', hint: `Back to ${words(key, DOCK_DEFAULTS[key] as string)[0].toLowerCase()}`, command: command(cmd), args: { [key]: DOCK_DEFAULTS[key] }, address: at.button(`reset-dock-${key}`) } } : {}),
    } as unknown as SettingsItem);
  };
  choice('size', C.size, DOCK_SIZES, 'Icon size', (v) => `${words('size', v)[1]}. A pick shows on the dock at once.`, 'simple');

  /* the desktop's own buttons: on or off (never both ways back), then which end they sit at */
  for (const b of p.buttons) {
    if (!s.has[b.id]) continue;
    const locked = b.on ? dockButtonLocked(p, b.id) : null;
    const flipTo = (on: boolean): SettingsAction => ({ id: `dock-button-${b.id}`, label: on ? `Show ${buttonOf(b.id).label} on the dock` : `Take ${buttonOf(b.id).label} off the dock`, command: command(C.button), args: { button: b.id, on }, address: at.setting(`dock.button.${b.id}`) });
    out.push({
      ...at.base(`dock.button.${b.id}`, 'simple'), kind: 'switch', label: `${buttonOf(b.id).label} button`, value: b.on,
      hint: b.on ? `${buttonOf(b.id).hint}.` : `Off the dock. ${b.id === 'settings' ? 'Settings still opens from a hold on the desktop, and by voice.' : b.id === 'desktop' ? 'A window that fills the screen still has its own way back to the desktop.' : 'It still works by voice.'}`,
      changed: !b.on, default: 'On', flip: flipTo(!b.on), ...(locked ? { locked } : {}),
      ...(!b.on ? { reset: { ...flipTo(true), id: `reset-dock-button-${b.id}`, label: 'Reset', hint: `Put ${buttonOf(b.id).label} back on the dock`, address: at.button(`reset-dock-button-${b.id}`) } } : {}),
    } as unknown as SettingsItem);
  }
  choice('side', C.side, DOCK_SIDES, 'Where the buttons sit', (v) => words('side', v)[1], 'basic');

  /* the order of everything on it: the buttons that show, then what is pinned */
  const rows: Array<{ id: string; item: string; label: string; kind: 'button' | 'app' }> = [
    ...p.buttons.filter((b) => b.on && s.has[b.id]).map((b) => ({ id: `button-${b.id}`, item: b.id, label: `${buttonOf(b.id).label} (button)`, kind: 'button' as const })),
    ...s.pins.map((a) => ({ id: `app-${a.id}`, item: a.id, label: a.label, kind: 'app' as const })),
  ];
  const ordered = JSON.stringify(p.buttons.map((b) => b.id)) !== JSON.stringify(DOCK_DEFAULTS.buttons.map((b) => b.id));
  out.push({
    ...at.base('dock.order', 'basic'), kind: 'list', label: 'Order on the dock', value: '', changed: ordered, default: 'Desktop, Edit, Skins, Settings',
    hint: 'Move a button among the buttons, or a pinned app among the apps. Apps that are open and not pinned come after the pinned ones.',
    rows: ['button', 'app'].flatMap((kind) => {
      const mine = rows.filter((r) => r.kind === kind);
      return mine.map((r, i) => ({
        id: r.id, label: r.label, text: mine.length < 2 ? '' : i === 0 ? 'First' : i === mine.length - 1 ? 'Last' : '',
        actions: [
          ...(i > 0 ? [{ id: `dock-first-${dashed(r.id)}`, label: 'To the front', hint: `Move ${r.label} to the front`, command: command(C.move), args: { [kind === 'button' ? 'button' : 'app']: r.item, to: 'first' }, address: at.button(`dock-first-${dashed(r.id)}`) }] : []),
          ...(i < mine.length - 1 ? [{ id: `dock-last-${dashed(r.id)}`, label: 'To the end', hint: `Move ${r.label} to the end`, command: command(C.move), args: { [kind === 'button' ? 'button' : 'app']: r.item, to: 'last' }, address: at.button(`dock-last-${dashed(r.id)}`) }] : []),
        ],
      }));
    }),
  } as unknown as SettingsItem);

  choice('spacing', C.spacing, DOCK_SPACINGS, 'Spacing', (v) => words('spacing', v)[1], 'basic');
  choice('show', C.show, DOCK_SHOWS, 'Always there or hides', (v) => words('show', v)[1], 'basic');
  choice('motion', C.motion, DOCK_MOTIONS, 'Animations', (v) => `${words('motion', v)[1]}. A device that asks for less motion gets none.`, 'basic');

  /* the same window more than once */
  const none = s.single.map((a) => a.label).sort();
  const multiFlip = (on: boolean): SettingsAction => ({ id: 'dock-multi', label: on ? 'Allow the same window more than once' : 'One window per app', command: command(C.multi), args: { on }, address: at.setting('dock.multi') });
  out.push({
    ...at.base('dock.multi', 'basic'), kind: 'switch', label: 'Same window more than once', value: p.multi, changed: p.multi, default: 'Off',
    hint: `${p.multi ? 'On: hold an app\'s icon and pick New window. Its windows share its data and settings; each keeps its own page, scroll and what is typed. The dock shows how many are open.' : 'Off: one window per app; opening it again brings that window back.'}${none.length ? ` Not offered for ${none.join(', ')}: ${none.length === 1 ? 'it runs' : 'they run'} in one window only.` : ''}`,
    flip: multiFlip(!p.multi), ...(p.multi ? { reset: { ...multiFlip(false), id: 'reset-dock-multi', label: 'Reset', hint: 'Back to one window per app', address: at.button('reset-dock-multi') } } : {}),
  } as unknown as SettingsItem);
  return out;
}

/** The last setting of the section: the whole dock back as it was (what is pinned stays). Pure. */
export function dockResetItem(p: DockPrefs, at: DockSectionAt): SettingsItem {
  const any = Object.keys(dockPrefsDiff(p)).length > 0;
  return {
    ...at.base('dock.reset', 'simple'), kind: 'action', label: 'Put the dock back as it was', value: '', changed: false, default: '',
    hint: any ? 'Every dock setting back to how it started. What is pinned stays.' : 'The dock is as it started.',
    action: { id: 'dock-reset', label: 'Put the dock back as it was', hint: 'Every dock setting back to how it started', command: command(C.reset), args: {}, address: at.button('dock-reset'), confirm: DOCK_RESET_CONFIRM },
  } as unknown as SettingsItem;
}

/* ================================================================== the running half */

export interface DockView {
  $axf: typeof DOCK_FRAME;
  prefs: DockPrefs;
  /** the dock's own menu (a hold or right-click on it) */
  menu: ReturnType<typeof dockMenu>;
  /** each app's menu on the dock, by app id */
  items: Record<string, { label: string; address: string; items: DesktopMenuItem[] }>;
}

export interface DockPrefsRunning {
  readonly frame: typeof DOCK_FRAME;
  prefs(): Promise<DockPrefs>;
  state(): Promise<DockState>;
  view(): Promise<DockView>;
  dispose(): void;
}

/**
 * The dock's commands, kept in the shell's part of the store. `openSettings` opens Desktop settings (its Dock section
 * is where Dock settings are); `has` says which of the desktop's buttons this host draws.
 */
export function createDockPrefs(o: {
  shell: AmberxShell;
  store?: ShellStoreSource;
  openSettings: () => Promise<unknown>;
  has?: () => Partial<Record<DockButton, boolean>>;
}): DockPrefsRunning {
  const { shell } = o;
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  const store = (): ShellStore | null => (o.store ? o.store(SHELL_STORE_OWNER) ?? null : shell.db ? shell.db.store(SHELL_STORE_OWNER) : null);
  const unavailable = (e: unknown) => (e instanceof ShellError && e.code === 'not_available') || (e as { code?: unknown } | null)?.code === 'unavailable';

  const prefs = async (): Promise<DockPrefs> => {
    let d: unknown = null;
    try { d = await store()?.value(DOCK_PREFS_DOC, null); } catch (e) { if (!unavailable(e)) throw e; }
    return normalizeDockPrefs(d);
  };
  const save = async (next: DockPrefs) => {
    const s = store();
    if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: the dock settings cannot be saved');
    const rows = dockPrefsDiff(next);
    if (Object.keys(rows).length) await s.set(DOCK_PREFS_DOC, { $axf: next.$axf, ...rows });
    else if ((await s.value(DOCK_PREFS_DOC, null)) !== null) await s.delete(DOCK_PREFS_DOC);
  };
  const has = (): Record<DockButton, boolean> => ({ desktop: true, settings: true, edit: true, skins: true, ...(o.has?.() ?? {}) });

  const state = async (): Promise<DockState> => {
    const ws = await shell.workspace();
    const apps = shell.apps();
    return {
      prefs: await prefs(),
      pins: ws.dock.filter((d) => d.pinned).map((d) => ({ id: d.id, label: d.label })),
      single: apps.filter((a) => a.single && (a.kind === 'app' ? a.desktop !== false : a.screen === true)).map((a) => ({ id: a.id, label: a.label })),
      has: has(),
    };
  };
  const view = async (): Promise<DockView> => {
    const st = await state();
    const ws = await shell.workspace();
    return {
      $axf: DOCK_FRAME, prefs: st.prefs, menu: dockMenu(st),
      items: Object.fromEntries(ws.dock.map((d) => [d.id, { label: d.label, address: dockItemMenuAddress(d.id), items: dockItemMenu(d, st.prefs) }])),
    };
  };
  const answer = async (message: string, more: Record<string, unknown> = {}) => ({ ...more, dock: await view(), message });

  /** One of the choices from what was picked or said ("large", "make the dock icons big"). */
  const chosen = <T extends string>(key: keyof typeof DOCK_WORDS, list: readonly T[], args: Record<string, unknown>, aliases: Record<string, T> = {}): T => {
    const raw = args[key];
    if (typeof raw === 'string' && (list as readonly string[]).includes(raw)) return raw as T;
    const said = cleanPhrase(raw ?? args.words);
    const hit = list.find((v) => said === v || said.split(' ').includes(v) || cleanPhrase(words(key, v)[0]) === said)
      ?? Object.entries(aliases).find(([w]) => said.split(' ').includes(w) || said === w)?.[1];
    if (!hit) throw new ShellError('invalid', `It is one of: ${list.map((v) => words(key, v)[0]).join(', ')}.`);
    return hit;
  };
  const buttonArg = (args: Record<string, unknown>): DockButton | null => {
    const raw = typeof args.button === 'string' ? args.button : cleanPhrase(args.words ?? '').replace(/^the\s+/, '').replace(/\s+button$/, '');
    return (DOCK_BUTTONS.find((b) => b.id === raw || cleanPhrase(b.label) === raw)?.id) ?? null;
  };
  const setButton = async (id: DockButton, on: boolean) => {
    const was = await prefs();
    const next = withDockButton(was, id, on);
    if (next.refused) throw new ShellError('invalid', next.refused);
    await save(next.prefs);
    return answer(on ? `${buttonOf(id).label} is on the dock.` : `${buttonOf(id).label} is off the dock.${id === 'settings' ? ' Settings still opens from a hold on the desktop, and by voice.' : ''}`, { button: id, on });
  };
  const move = async (args: Record<string, unknown>, to: 'first' | 'last' | 'earlier' | 'later') => {
    const b = buttonArg(args);
    if (b) { await save(moveDockButton(await prefs(), b, to)); return answer(`${buttonOf(b).label} moved ${to === 'first' ? 'to the front' : to === 'last' ? 'to the end' : to}.`, { button: b, to }); }
    const app = findApp(shell.apps(), args.app ?? args.words);
    if (!app) throw new ShellError('not_available', `Nothing on the dock is called "${String(args.app ?? args.button ?? args.words ?? '')}". It is one of the buttons (${DOCK_BUTTONS.map((x) => x.label).join(', ')}) or a pinned app.`);
    const ws = await shell.workspace();
    if (!ws.dock.some((d) => d.id === app.id && d.pinned)) throw new ShellError('invalid', `${app.label} is not pinned: only a pinned app has its own place on the dock. Pin it first.`);
    const r = await shell.run('amberx.pin.move', { app: app.id, to });
    if (!r.ok) throw new ShellError(r.code, r.message);
    return answer(`${app.label} moved ${to === 'first' ? 'to the front' : to === 'last' ? 'to the end' : to} of the apps.`, { app: app.id, to });
  };
  const onOff = (args: Record<string, unknown>, was: boolean) => {
    if (typeof args.on === 'boolean') return args.on;
    const w = cleanPhrase(args.on ?? args.words);
    if (!w) return !was;
    return !/^(?:turn off|switch off|off|stop|no|dont|do not|disallow|disable|never)\b/.test(w);
  };

  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:${fn}`;
  const specs: ShellCommandSpec[] = [
    {
      id: C.settings, label: 'Open the dock settings', group: 'Dock', address: at('dock-settings'),
      phrases: ['dock settings', 'open the dock settings', 'set up the dock', 'configure the dock', 'settings of the dock', 'customize the dock'],
      // the keyboard lands on the icon size in force: the Dock section's first setting
      run: async () => { await o.openSettings(); const v = await view(); return { focus: `${DOCK_SETTINGS_SECTION_ADDRESS}/button:dock-size-${v.prefs.size}`, dock: v, message: 'Dock settings are open.' }; },
    },
    {
      id: C.size, label: 'Pick the size of the dock\'s icons', group: 'Dock', address: at('dock-size'),
      phrases: ['dock icons *', 'make the dock icons *', 'dock icon size *', 'dock size *', 'make the dock *'],
      run: async (args) => {
        const size = chosen('size', DOCK_SIZES, args, { big: 'large', bigger: 'large', huge: 'large', little: 'small', smaller: 'small', tiny: 'small', normal: 'medium', regular: 'medium', middle: 'medium' });
        await save({ ...(await prefs()), size });
        return answer(`The dock's icons are ${words('size', size)[0].toLowerCase()}.`, { size });
      },
    },
    {
      id: C.spacing, label: 'Pick the room between the dock\'s icons', group: 'Dock', address: at('dock-spacing'),
      phrases: ['dock spacing *', 'make the dock spacing *', 'space the dock icons *'],
      run: async (args) => {
        const spacing = chosen('spacing', DOCK_SPACINGS, args, { close: 'tight', closer: 'tight', small: 'tight', wide: 'roomy', wider: 'roomy', more: 'roomy', loose: 'roomy', medium: 'normal', regular: 'normal' });
        await save({ ...(await prefs()), spacing });
        return answer(`The dock's spacing is ${words('spacing', spacing)[0].toLowerCase()}.`, { spacing });
      },
    },
    {
      id: C.show, label: 'Keep the dock there or let it hide by itself', group: 'Dock', address: at('dock-show'),
      phrases: ['set the dock to *', 'dock shows *'],
      run: async (args) => {
        const show = chosen('show', DOCK_SHOWS, args, { hide: 'auto', hides: 'auto', hiding: 'auto', itself: 'auto', automatically: 'auto', always: 'always', keep: 'always', stay: 'always', there: 'always' });
        await save({ ...(await prefs()), show });
        return answer(show === 'auto' ? 'The dock hides by itself. Move the pointer or a finger to the bottom edge to bring it back.' : 'The dock is always there.', { show });
      },
    },
    {
      id: C.hide, label: 'Let the dock hide by itself', group: 'Dock', address: at('dock-hide'),
      phrases: ['hide the dock', 'hide the dock by itself', 'auto hide the dock', 'let the dock hide', 'make the dock hide by itself'],
      run: async () => { await save({ ...(await prefs()), show: 'auto' }); return answer('The dock hides by itself. Move the pointer or a finger to the bottom edge to bring it back.', { show: 'auto' }); },
    },
    {
      id: C.keep, label: 'Keep the dock there all the time', group: 'Dock', address: at('dock-keep'),
      phrases: ['always show the dock', 'keep the dock', 'keep the dock there', 'keep the dock on screen', 'stop hiding the dock'],
      run: async () => { await save({ ...(await prefs()), show: 'always' }); return answer('The dock is always there.', { show: 'always' }); },
    },
    {
      id: C.motion, label: 'Pick how much the dock moves', group: 'Dock', address: at('dock-motion'),
      phrases: ['dock animations *', 'turn dock animations *', 'set dock animations to *', 'dock motion *'],
      run: async (args) => {
        const motion = chosen('motion', DOCK_MOTIONS, args, { none: 'off', no: 'off', less: 'light', some: 'light', little: 'light', on: 'full', all: 'full', more: 'full' });
        await save({ ...(await prefs()), motion });
        return answer(motion === 'off' ? 'The dock does not move.' : `The dock's animations are ${motion}.`, { motion });
      },
    },
    {
      id: C.button, label: 'Show or take off one of the desktop\'s buttons on the dock', group: 'Dock', address: at('dock-button'),
      phrases: ['dock button *'],
      run: async (args) => {
        const b = buttonArg(args);
        if (!b) throw new ShellError('invalid', `The dock's buttons are ${DOCK_BUTTONS.map((x) => x.label).join(', ')}.`);
        const was = (await prefs()).buttons.find((x) => x.id === b)!.on;
        return setButton(b, typeof args.on === 'boolean' ? args.on : !was);
      },
    },
    {
      id: C.buttonShow, label: 'Put one of the desktop\'s buttons on the dock', group: 'Dock', address: at('dock-button-show'),
      phrases: ['show the * button on the dock', 'put the * button on the dock', 'show * on the dock', 'put * on the dock', 'show the * button'],
      run: async (args) => {
        const b = buttonArg(args);
        if (b) return setButton(b, true);
        // "put mail on the dock": an app is pinned
        const app = findApp(shell.apps(), args.words);
        if (app) { const r = await shell.run('amberx.pin', { app: app.id }); if (!r.ok) throw new ShellError(r.code, r.message); return answer(`${app.label} is pinned to the dock.`, { app: app.id }); }
        throw new ShellError('invalid', `The dock's buttons are ${DOCK_BUTTONS.map((x) => x.label).join(', ')}.`);
      },
    },
    {
      id: C.buttonHide, label: 'Take one of the desktop\'s buttons off the dock', group: 'Dock', address: at('dock-button-hide'),
      phrases: ['hide the * button', 'take the * button off the dock', 'take * off the dock', 'hide * on the dock', 'remove the * button'],
      run: async (args) => {
        const b = buttonArg(args);
        if (b) return setButton(b, false);
        // "take mail off the dock": an app is unpinned
        const app = findApp(shell.apps(), args.words);
        if (app) { const r = await shell.run('amberx.unpin', { app: app.id }); if (!r.ok) throw new ShellError(r.code, r.message); return answer(`${app.label} is unpinned from the dock.`, { app: app.id }); }
        throw new ShellError('invalid', `The dock's buttons are ${DOCK_BUTTONS.map((x) => x.label).join(', ')}.`);
      },
    },
    {
      id: C.move, label: 'Move a button or a pinned app on the dock', group: 'Dock', address: at('dock-move'),
      phrases: ['move * on the dock'],
      run: async (args) => {
        const to = ['first', 'last', 'earlier', 'later'].includes(String(args.to)) ? (args.to as 'first' | 'last' | 'earlier' | 'later') : 'first';
        return move(args, to);
      },
    },
    {
      id: C.first, label: 'Move a button or a pinned app to the front of the dock', group: 'Dock', address: at('dock-first'),
      phrases: ['move * to the front of the dock', 'put * first on the dock', 'move * to the start of the dock'],
      run: async (args) => move(args, 'first'),
    },
    {
      id: C.last, label: 'Move a button or a pinned app to the end of the dock', group: 'Dock', address: at('dock-last'),
      phrases: ['move * to the end of the dock', 'put * last on the dock'],
      run: async (args) => move(args, 'last'),
    },
    {
      id: C.side, label: 'Pick which end of the dock the desktop\'s buttons sit at', group: 'Dock', address: at('dock-side'),
      phrases: ['put the dock buttons at the *', 'dock buttons at the *', 'move the dock buttons to the *'],
      run: async (args) => {
        const side = chosen('side', DOCK_SIDES, args, { front: 'start', left: 'start', beginning: 'start', first: 'start', back: 'end', right: 'end', last: 'end' });
        await save({ ...(await prefs()), side });
        return answer(side === 'start' ? 'The desktop\'s buttons come first on the dock.' : 'The desktop\'s buttons come last on the dock.', { side });
      },
    },
    {
      id: C.multi, label: 'Allow an app to be open in more than one window, or not', group: 'Dock', address: at('dock-multi'),
      phrases: ['* more than one window', '* same window more than once', '* the same window more than once', '* windows more than once'],
      run: async (args) => {
        const was = await prefs();
        const on = onOff(args, was.multi);
        await save({ ...was, multi: on });
        return answer(on ? 'An app can be open in more than one window now: hold its icon on the dock and pick New window, or say "new <app> window".' : 'One window per app. Windows already open stay open until they are closed.', { multi: on });
      },
    },
    {
      id: C.reset, label: 'Put the dock back as it was', group: 'Dock', address: at('dock-reset'),
      phrases: ['put the dock back', 'reset the dock', 'put the dock back as it was', 'reset the dock settings'],
      run: async () => { await save(normalizeDockPrefs(null)); return answer('The dock is back as it started. What is pinned stays.'); },
    },
  ];
  const extended = shell.extend(specs);
  if (!extended.ok) throw new ShellError(extended.code, `the dock could not add its commands: ${extended.message}`);

  return Object.freeze({ frame: DOCK_FRAME, prefs, state, view, dispose: () => {} });
}
