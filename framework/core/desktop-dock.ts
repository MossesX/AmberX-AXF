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
 * More options for the dock (Brett, Dec 31 2026): dock-prefs@2 is the same row grown (`DockOptions`): sizes by
 * slider, names, hide and collapse, the side of the screen and the width, what is in it (parts, folders, widgets),
 * what an icon shows, his own look, what each gesture does, and docks saved by name. A dock-prefs@1 row reads as it
 * always did; what he has not picked comes from the skin. `DOCK_OPTIONS` is the one list of them, grouped, for the
 * dock's own menu (`dockQuickOptions`) and the Dock section (`dockOptionGroups`); each has its command and words to
 * say. `dockModel` is what a page draws the dock from. Size, text, collapse, badge and highlight are functions that
 * do not know the dock (`barSize`, `barText`, `barCollapse`, `barBadge`, `barHighlight`): the other bars use them too.
 *
 * Pure parts first, then the running half. No DOM. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import {
  DESKTOP_ADDRESS, DOCK_ADDRESS, DOCK_BUTTONS, DOCK_DEFAULTS, DOCK_MOTIONS, DOCK_PREFS_DOC, DOCK_SHOWS, DOCK_SIDES, DOCK_SIZES, DOCK_SPACINGS, DOCK_WORDS,
  dockButtonLocked, dockPrefsDiff, findApp, moveDockButton, movePin, normalizeDockPrefs, withDockButton,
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

/* ================================================================== parts any bar can use (they do not know the dock) */

/**
 * Size, text, collapse, badge and highlight: the same five things the dock, the tab bar and the desktop's other bars
 * are set up with. Pure, and nothing in them names the dock. Sizes are percents of what the skin gives (100 = the
 * skin's own size), so a bar is still sized from the look's tokens.
 */
export const BAR_QUICK_SCALE = Object.freeze({ small: 82, medium: 100, large: 125 } as const);
export const BAR_SCALE = Object.freeze({ min: 50, max: 200, step: 5 } as const);
/** A name longer than this is a long one: it is cut short, or scrolls. */
export const BAR_TEXT_MAX = 12;
export const BAR_TEXTS = Object.freeze(['none', 'under', 'beside', 'front', 'hover'] as const);
export const BAR_TEXT_LONGS = Object.freeze(['short', 'scroll'] as const);
export const BAR_SHOWS = Object.freeze(['always', 'auto', 'full-screen', 'collapsed'] as const);
export const BAR_HIGHLIGHTS = Object.freeze(['none', 'dot', 'line', 'fill', 'glow'] as const);
export type BarQuick = keyof typeof BAR_QUICK_SCALE;
export type BarTextMode = (typeof BAR_TEXTS)[number];
export type BarTextLong = (typeof BAR_TEXT_LONGS)[number];
export type BarShow = (typeof BAR_SHOWS)[number];
export type BarHighlightKind = (typeof BAR_HIGHLIGHTS)[number];
export interface BarRange { min: number; max: number; step: number }

/** A number held to a range and its steps; anything that is not a number is the fallback. */
export function barNumber(v: unknown, r: BarRange, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.min(r.max, Math.max(r.min, Math.round(v / r.step) * r.step));
}

export interface BarSize { /** percents of the skin's size */ icon: number; text: number; height: number; /** the quick size the icons are at, or null when the slider is between them */ quick: BarQuick | null }
/** The sizes of a bar: the quick size unless the icon slider was moved; text and height each their own slider. */
export function barSize(o: { quick?: unknown; icon?: unknown; text?: unknown; height?: unknown } = {}): BarSize {
  const quick = (typeof o.quick === 'string' && o.quick in BAR_QUICK_SCALE ? o.quick : 'medium') as BarQuick;
  const icon = o.icon == null ? BAR_QUICK_SCALE[quick] : barNumber(o.icon, BAR_SCALE, BAR_QUICK_SCALE[quick]);
  const at = (Object.keys(BAR_QUICK_SCALE) as BarQuick[]).find((q) => BAR_QUICK_SCALE[q] === icon) ?? null;
  return { icon, text: barNumber(o.text, BAR_SCALE, 100), height: barNumber(o.height, BAR_SCALE, 100), quick: o.icon == null ? quick : at };
}

export interface BarText {
  /** what is written (the short name, or the whole one when it scrolls); '' when names are off */
  text: string;
  where: 'under' | 'beside' | null;
  /** when it is on screen: always, only on the one in front, only under a finger or the pointer, or never */
  when: 'always' | 'front' | 'hover' | 'never';
  /** whether it is on screen now */
  shown: boolean;
  /** a long name that moves sideways instead of being cut */
  scrolls: boolean;
}
const shortName = (label: string): string => {
  if (label.length <= BAR_TEXT_MAX) return label;
  const first = label.split(/\s+/)[0] ?? label;
  return first.length >= 3 && first.length <= BAR_TEXT_MAX ? first : `${label.slice(0, BAR_TEXT_MAX - 1).trimEnd()}…`;
};
/** The name on one thing of a bar. `short` is its own short name, when it has one. */
export function barText(mode: unknown, long: unknown, item: { label: string; short?: string; front?: boolean; hover?: boolean }): BarText {
  const m = (BAR_TEXTS as readonly unknown[]).includes(mode) ? (mode as BarTextMode) : 'none';
  if (m === 'none') return { text: '', where: null, when: 'never', shown: false, scrolls: false };
  const isLong = item.label.length > BAR_TEXT_MAX;
  const scrolls = long === 'scroll' && isLong;
  const text = scrolls ? item.label : item.short && item.short.length <= BAR_TEXT_MAX ? item.short : shortName(item.label);
  const when = m === 'front' ? 'front' : m === 'hover' ? 'hover' : 'always';
  return { text, where: m === 'under' || m === 'hover' ? 'under' : 'beside', when, shown: when === 'always' || (when === 'front' ? item.front === true : item.hover === true), scrolls };
}

export interface BarCollapse {
  /** all of it on screen, out of sight, or a small tab */
  state: 'shown' | 'hidden' | 'tab';
  /** out of sight: it comes back when the pointer or a finger comes to its edge */
  edge: boolean;
  /** what a screen reader and a tooltip say */
  said: string;
}
/** Whether a bar is on screen: always there, hides by itself, hides while a window is full screen, or a small tab. `opened` = it was brought back for now. */
export function barCollapse(o: { show?: unknown; fullScreen?: boolean; opened?: boolean }): BarCollapse {
  const show = (BAR_SHOWS as readonly unknown[]).includes(o.show) ? (o.show as BarShow) : 'always';
  const shown: BarCollapse = { state: 'shown', edge: false, said: 'On screen' };
  if (show === 'always' || o.opened) return show === 'collapsed' ? { ...shown, said: 'Open: swipe down or press its tab to collapse it' } : shown;
  if (show === 'collapsed') return { state: 'tab', edge: false, said: 'Collapsed: press the tab or swipe up to open it' };
  if (show === 'full-screen' && !o.fullScreen) return shown;
  return { state: 'hidden', edge: true, said: show === 'auto' ? 'Hidden: come to its edge to bring it back' : 'Hidden while a window is full screen: come to its edge to bring it back' };
}

export interface BarBadge { count: number; /** what is drawn: the count, or "99+" */ text: string; /** what is said: never a colour or a number alone */ said: string }
/** A badge with a count; none when there is nothing to count. */
export function barBadge(count: unknown, what = 'new', max = 99): BarBadge | null {
  const n = typeof count === 'number' && Number.isFinite(count) ? Math.floor(count) : 0;
  if (n <= 0) return null;
  return { count: n, text: n > max ? `${max}+` : String(n), said: `${n} ${what}` };
}

export interface BarHighlight { /** the mark on the one in front: `skin` = the skin draws its own */ mark: BarHighlightKind | 'skin'; said: string }
/** How the one in front is marked. The word goes with it: a mark is never the only sign. */
export function barHighlight(kind: unknown, s: { front?: boolean }): BarHighlight {
  if (!s.front) return { mark: 'none', said: '' };
  const mark = kind === 'skin' ? 'skin' : (BAR_HIGHLIGHTS as readonly unknown[]).includes(kind) ? (kind as BarHighlightKind) : 'none';
  return { mark, said: 'in front' };
}

/* ================================================================== dock-prefs@2: everything the dock can be told */

/**
 * Brett, Dec 31 2026 (voice): "And I want more options for the dock." dock-prefs@2 is dock-prefs@1 grown: the same
 * row, the same names for what was there, and the new ones beside them. A dock-prefs@1 row reads as it always did
 * (every new option at how the dock is today), and a row that holds only the old names is still written as
 * dock-prefs@1, so what he has set stays as it is and older readers (`normalizeDockPrefs`) keep reading it.
 *
 * What is kept is only what he picked. What he has not picked comes from the skin (`skin`: the skin's own dock
 * options, any of the ones marked `skin` below), and what the skin does not say is `DOCK_OPTION_DEFAULTS`.
 */
export const DOCK_OPTIONS_FRAME = 'dock-prefs@2';
export const DOCK_MODEL_FRAME = 'dock-model@1';
export const DOCK_SAVED_FRAME = 'dock-saved@1';
/** The docks saved by name: one row beside the dock's own, in the shell's part of the store on axHub. */
export const DOCK_SAVED_DOC = 'dock-saved.json';
/** The apps used lately, newest first: kept only while the Lately used part is on. */
export const DOCK_RECENT_FRAME = 'dock-recent@1';
export const DOCK_RECENT_DOC = 'dock-recent.json';
export const MAX_SAVED_DOCKS = 12;
export const MAX_DOCK_FOLDERS = 12;
export const MAX_DOCK_RECENT = 10;

export const DOCK_HIDES = BAR_SHOWS;
export const DOCK_PLACES = Object.freeze(['bottom', 'top', 'left', 'right'] as const);
export const DOCK_WIDTHS = Object.freeze(['full', 'fit', 'set'] as const);
export const DOCK_ALIGNS = Object.freeze(['start', 'middle', 'end'] as const);
export const DOCK_PARTS = Object.freeze(['pinned', 'folders', 'open', 'recent'] as const);
export const DOCK_WIDGETS = Object.freeze(['clock', 'builds', 'approvals', 'load'] as const);
export const DOCK_ATTENTIONS = Object.freeze(['off', 'dot', 'bounce'] as const);
export const DOCK_LOOKS = Object.freeze(['skin', 'own'] as const);
/** The look's own tones (tokens, never a colour written out): an app's colour on the dock is one of them. */
export const DOCK_TONES = Object.freeze(['accent', 'info', 'success', 'warning', 'danger', 'sea', 'ember', 'plum'] as const);
export const DOCK_BACKGROUNDS = Object.freeze(['surface', 'bg', ...DOCK_TONES] as const);
export const DOCK_EDGES = Object.freeze(['none', 'thin', 'thick'] as const);
export const DOCK_CORNERS = Object.freeze(['square', 'round', 'pill'] as const);
export const DOCK_SHADOWS = Object.freeze(['none', 'soft', 'deep'] as const);
export const DOCK_GESTURES = Object.freeze(['tap', 'doubleTap', 'hold', 'rightClick', 'middleClick'] as const);
export const DOCK_ACTIONS = Object.freeze(['toggle', 'open', 'minimize', 'new', 'windows', 'menu', 'none'] as const);
export const DOCK_PREVIEWS = Object.freeze(['off', 'hover', 'hold'] as const);
export type DockHide = BarShow;
export type DockPlace = (typeof DOCK_PLACES)[number];
export type DockPart = (typeof DOCK_PARTS)[number];
export type DockWidget = (typeof DOCK_WIDGETS)[number];
export type DockTone = (typeof DOCK_TONES)[number];
export type DockGesture = (typeof DOCK_GESTURES)[number];
export type DockAction = (typeof DOCK_ACTIONS)[number];
export interface DockFolder { id: string; label: string; apps: string[] }

/** The icon of each of the dock's own buttons: a name of its own in the framework's icon names (`icon-names.ts`). */
export const DOCK_BUTTON_ICONS: Readonly<Record<DockButton, string>> = Object.freeze({ desktop: 'dock-desktop', edit: 'dock-edit', skins: 'dock-skins', settings: 'dock-settings' });
/** The icons of the dock's other things, from the same list. */
export const DOCK_ICONS = Object.freeze({ folder: 'folder', tab: 'dock', clock: 'clock', builds: 'build-studio', approvals: 'approvals', load: 'server' } as const);
export const DOCK_PART_WORDS: Readonly<Record<DockPart, readonly [string, string]>> = Object.freeze({
  pinned: ['Pinned', 'The apps pinned to the dock, in their order'], folders: ['Folders', 'The folders of apps made on the dock'],
  open: ['Open', 'Apps that are open and not pinned'], recent: ['Lately used', 'Apps used lately that are neither pinned nor open'],
});
export const DOCK_WIDGET_WORDS: Readonly<Record<DockWidget, readonly [string, string]>> = Object.freeze({
  clock: ['Clock', 'The time'], builds: ['Builds running', 'How many builds are running'],
  approvals: ['Approvals waiting', 'How many approvals wait for an answer'], load: ['Server load', 'How busy the server is'],
});

export interface DockOptions extends Omit<DockPrefs, '$axf' | 'show'> {
  $axf: typeof DOCK_OPTIONS_FRAME;
  /* size (with `size`, the three quick sizes, and `spacing`) */
  /** the icons, as a percent of the skin's size; null = the quick size */
  iconSize: number | null;
  textSize: number;
  height: number;
  /* text */
  text: BarTextMode;
  textLong: BarTextLong;
  /* hide and collapse */
  show: DockHide;
  /** what Open the dock goes back to from collapsed */
  showWas: Exclude<DockHide, 'collapsed'>;
  /** a swipe down on it collapses it, a swipe up on its tab opens it */
  swipe: boolean;
  /* place */
  place: DockPlace;
  width: (typeof DOCK_WIDTHS)[number];
  /** percent of the screen's side, used when `width` is `set` */
  widthSet: number;
  align: (typeof DOCK_ALIGNS)[number];
  /* what is in it (with `buttons` and `side`) */
  parts: Array<{ id: DockPart; on: boolean }>;
  recent: number;
  separators: boolean;
  folders: DockFolder[];
  widgets: Array<{ id: DockWidget; on: boolean }>;
  /* what an icon shows */
  markOpen: boolean;
  markFront: boolean;
  markCount: boolean;
  markBadge: boolean;
  markProgress: boolean;
  attention: (typeof DOCK_ATTENTIONS)[number];
  /* look */
  look: (typeof DOCK_LOOKS)[number];
  background: (typeof DOCK_BACKGROUNDS)[number];
  seeThrough: number;
  blur: number;
  edge: (typeof DOCK_EDGES)[number];
  corners: (typeof DOCK_CORNERS)[number];
  shadow: (typeof DOCK_SHADOWS)[number];
  highlight: BarHighlightKind;
  /** an app's colour on the dock, by app id: one of the look's tones */
  colors: Record<string, DockTone>;
  /* behavior (with `motion` and `multi`) */
  tap: DockAction;
  doubleTap: DockAction;
  hold: DockAction;
  rightClick: DockAction;
  middleClick: DockAction;
  preview: (typeof DOCK_PREVIEWS)[number];
  magnify: boolean;
  dragOrder: boolean;
  dragUnpin: boolean;
  dragPin: boolean;
}

/** How the dock is before anyone or any skin says otherwise: the dock as it was on dock-prefs@1. */
export const DOCK_OPTION_DEFAULTS: Readonly<DockOptions> = Object.freeze({
  $axf: DOCK_OPTIONS_FRAME,
  size: DOCK_DEFAULTS.size, buttons: DOCK_DEFAULTS.buttons.map((b) => ({ ...b })), side: DOCK_DEFAULTS.side, spacing: DOCK_DEFAULTS.spacing,
  show: DOCK_DEFAULTS.show, motion: DOCK_DEFAULTS.motion, multi: DOCK_DEFAULTS.multi,
  iconSize: null, textSize: 100, height: 100, text: 'none', textLong: 'short', showWas: 'always', swipe: true,
  place: 'bottom', width: 'fit', widthSet: 60, align: 'middle',
  parts: [{ id: 'pinned', on: true }, { id: 'folders', on: true }, { id: 'open', on: true }, { id: 'recent', on: false }],
  recent: 3, separators: true, folders: [], widgets: DOCK_WIDGETS.map((id) => ({ id, on: false })),
  markOpen: true, markFront: true, markCount: true, markBadge: true, markProgress: true, attention: 'dot',
  look: 'skin', background: 'surface', seeThrough: 20, blur: 40, edge: 'thin', corners: 'round', shadow: 'soft', highlight: 'dot', colors: {},
  tap: 'toggle', doubleTap: 'none', hold: 'menu', rightClick: 'menu', middleClick: 'new', preview: 'off', magnify: false,
  dragOrder: true, dragUnpin: true, dragPin: true,
}) as Readonly<DockOptions>;

/* ------------------------------------------------------------------ the one list of the options */

export const DOCK_OPTION_GROUPS = Object.freeze([
  { id: 'size', label: 'Size', hint: 'How big the icons, the names and the dock itself are' },
  { id: 'text', label: 'Text', hint: 'The names of the apps on the dock' },
  { id: 'hide', label: 'Hide and collapse', hint: 'When the dock is on screen' },
  { id: 'place', label: 'Place', hint: 'Which side of the screen it is on, and how wide' },
  { id: 'contents', label: 'What is in it', hint: 'The desktop\'s buttons, the apps, folders and widgets' },
  { id: 'marks', label: 'What an icon shows', hint: 'Open, in front, how many windows, counts, progress and when something wants you' },
  { id: 'look', label: 'Look', hint: 'The skin\'s, or your own' },
  { id: 'behavior', label: 'Behavior', hint: 'What a tap, a hold and a click do, previews, growing icons and dragging' },
  { id: 'docks', label: 'Docks', hint: 'Docks saved by name, and the dock back as it started' },
] as const);
export type DockOptionGroupId = (typeof DOCK_OPTION_GROUPS)[number]['id'];
type Words = Readonly<Record<string, readonly [string, string]>>;

export interface DockOptionDef {
  /** the name it is kept under in dock-prefs@2 (a list: what the list is of) */
  key: string;
  group: DockOptionGroupId;
  label: string;
  hint: string;
  /** `choice` one of a few, `switch` on or off, `range` a slider, `list` rows with their own buttons, `action` one button */
  kind: 'choice' | 'switch' | 'range' | 'list' | 'action';
  /** a choice: each value with the words a person sees for it and what it does */
  words?: Words;
  /** a range: its ends and steps, and what the number is */
  range?: BarRange & { unit: string };
  level: SettingsLevel;
  /** in the dock's own menu (a hold or a right-click on it), not only in Dock settings */
  quick: boolean;
  /** the skin may say it when he has not picked */
  skin: boolean;
  /** the commands that change it (local ids, registered as `amberx.<id>`); the first is the one a pick runs */
  commands: readonly string[];
  /** what the first command does, as its label */
  does: string;
  phrases: readonly string[];
  /** other words that mean a value ("big" = large) */
  aliases?: Readonly<Record<string, string>>;
  /** one of the parts the desktop's other bars use too */
  shared?: 'size' | 'text' | 'collapse' | 'badge' | 'highlight';
  /** used only while another option has one of these values; else it says why not */
  when?: { key: keyof DockOptions; is: readonly string[]; why: string };
}

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const PERCENT = { ...BAR_SCALE, unit: '%' };
const ACTION_WORDS: Words = {
  toggle: ['Open, or put away', 'Opens it; the one in front is put away; more than one window lists them'], open: ['Open', 'Opens it or brings it to the front'],
  minimize: ['Minimize', 'Puts its window away'], new: ['New window', 'Opens another window of it, where it can have one'],
  windows: ['List its windows', 'Lists its open windows to pick one'], menu: ['Its menu', 'Opens its menu: pin, close and the rest'], none: ['Nothing', 'Does nothing'],
};
const ACTION_ALIASES = { nothing: 'none', off: 'none', list: 'windows', another: 'new', away: 'minimize', hide: 'minimize', options: 'menu', normal: 'toggle', default: 'toggle' };
const GESTURE_WORDS: Readonly<Record<DockGesture, readonly [string, string]>> = { tap: ['Tap', 'tap'], doubleTap: ['Double tap', 'double tap'], hold: ['Hold', 'hold'], rightClick: ['Right-click', 'right click'], middleClick: ['Middle click', 'middle click'] };
const def = (key: string, group: DockOptionGroupId, kind: DockOptionDef['kind'], label: string, hint: string, does: string, phrases: string[], o: Partial<DockOptionDef> = {}): DockOptionDef =>
  Object.freeze({ key, group, kind, label, hint, does, phrases, level: 'basic' as SettingsLevel, quick: false, skin: true, commands: [`dock.${kebab(key)}`], ...o });
const ownLook = { when: { key: 'look' as const, is: ['own'], why: 'Used when Look is My own.' }, level: 'developer' as SettingsLevel };

/**
 * Every option of the dock, grouped: the dock's own menu takes the quick ones, the Dock section of Desktop settings
 * takes them all, and every one has its command (and words to say).
 */
export const DOCK_OPTIONS: readonly DockOptionDef[] = Object.freeze([
  /* size */
  def('size', 'size', 'choice', 'Icon size', 'Three quick sizes', 'Pick the size of the dock\'s icons', [], { words: DOCK_WORDS.size, level: 'simple', quick: true, shared: 'size', commands: [C.size] }),
  def('iconSize', 'size', 'range', 'Icons', 'The icons, as a percent of the skin\'s size', 'Set the size of the dock\'s icons with a number', ['dock icon slider *', 'set the dock icons to *', 'dock icons * percent'], { range: PERCENT, shared: 'size' }),
  def('textSize', 'size', 'range', 'Text', 'The names, as a percent of the skin\'s size', 'Set the size of the names on the dock', ['dock text size *', 'dock name size *', 'make the dock text *', 'make the dock names *'], { range: PERCENT, shared: 'size' }),
  def('height', 'size', 'range', 'Height', 'How tall the dock is (how wide, on a side), as a percent of the skin\'s', 'Set the height of the dock', ['dock height *', 'make the dock height *', 'dock thickness *'], { range: PERCENT, shared: 'size' }),
  def('spacing', 'size', 'choice', 'Spacing', 'The room between icons', 'Pick the room between the dock\'s icons', [], { words: DOCK_WORDS.spacing, commands: [C.spacing] }),
  /* text */
  def('text', 'text', 'choice', 'Names', 'Where the names of the apps show', 'Pick where the names show on the dock', ['dock names *', 'dock text *', 'show dock names *', 'put the dock names *'], {
    words: { none: ['None', 'Icons only'], under: ['Under the icons', 'Each name under its icon'], beside: ['Beside the icons', 'Each name next to its icon'], front: ['Only the one in front', 'A name on the app in front only'], hover: ['While pointed at', 'A name only while a finger or the pointer is on the icon'] },
    aliases: { off: 'none', no: 'none', hide: 'none', below: 'under', underneath: 'under', next: 'beside', side: 'beside', active: 'front', top: 'front', pointed: 'hover', touch: 'hover', finger: 'hover', mouse: 'hover' }, level: 'simple', quick: true, shared: 'text',
  }),
  def('textLong', 'text', 'choice', 'Long names', 'What a name too long for its place does', 'Pick what long names do on the dock', ['dock long names *', 'long dock names *'], {
    words: { short: ['Short names', 'A long name is cut to a short one'], scroll: ['Scroll', 'A long name moves sideways so all of it can be read'] }, aliases: { cut: 'short', shorten: 'short', scrolling: 'scroll', move: 'scroll', full: 'scroll' }, shared: 'text',
    when: { key: 'text', is: ['under', 'beside', 'front', 'hover'], why: 'Used when Names is on.' },
  }),
  /* hide and collapse */
  def('show', 'hide', 'choice', 'When it shows', 'Always there, hides by itself, hides for a full screen window, or a small tab', 'Keep the dock there, let it hide, or collapse it', [], {
    words: { ...DOCK_WORDS.show, 'full-screen': ['Hides for full screen', 'Out of the way while a window is full screen'], collapsed: ['Collapsed', 'A small tab: a tap or a swipe up opens it'] },
    level: 'simple', quick: true, shared: 'collapse', commands: [C.show, C.hide, C.keep, 'dock.collapse', 'dock.expand'],
  }),
  def('swipe', 'hide', 'switch', 'Swipe to collapse', 'A swipe down on the dock collapses it, a swipe up on its tab opens it', 'Turn swiping the dock away on or off', ['dock swipe *', 'turn * dock swipe', 'swipe the dock *'], { shared: 'collapse' }),
  /* place */
  def('place', 'place', 'choice', 'Side of the screen', 'Which edge of the screen the dock is on', 'Put the dock on a side of the screen', ['dock on the *', 'put the dock on the *', 'move the dock to the *', 'dock at the *', 'put the dock at the *'], {
    words: { bottom: ['Bottom', 'Along the bottom edge'], top: ['Top', 'Along the top edge'], left: ['Left', 'Down the left edge'], right: ['Right', 'Down the right edge'] }, aliases: { down: 'bottom', below: 'bottom', up: 'top', above: 'top' }, level: 'simple', quick: true,
  }),
  def('width', 'place', 'choice', 'Width', 'From edge to edge, as wide as what is in it, or a width you set', 'Pick how wide the dock is', ['dock width *', 'make the dock width *'], {
    words: { full: ['Full width', 'From one edge of the screen to the other'], fit: ['As wide as its icons', 'Only as wide as what is in it'], set: ['A set width', 'The width picked below'] }, aliases: { whole: 'full', edge: 'full', content: 'fit', icons: 'fit', narrow: 'fit', fixed: 'set', custom: 'set' },
  }),
  def('widthSet', 'place', 'range', 'Set width', 'How much of the screen\'s edge the dock takes', 'Set the dock\'s width with a number', ['dock set width *', 'set the dock width to *'], { range: { min: 20, max: 100, step: 5, unit: '%' }, when: { key: 'width', is: ['set'], why: 'Used when Width is A set width.' } }),
  def('align', 'place', 'choice', 'Start, middle or end', 'Where a dock that is not full width sits along its edge', 'Put the dock at the start, the middle or the end of its edge', ['dock align *', 'align the dock *', 'line the dock up at the *'], {
    words: { start: ['Start', 'At the start of the edge'], middle: ['Middle', 'In the middle of the edge'], end: ['End', 'At the end of the edge'] }, aliases: { center: 'middle', centre: 'middle', centered: 'middle', beginning: 'start', first: 'start', last: 'end' },
    when: { key: 'width', is: ['fit', 'set'], why: 'A full width dock fills its edge.' },
  }),
  /* what is in it */
  def('buttons', 'contents', 'list', 'Desktop buttons', 'Desktop, Edit, Skins and Settings: on or off, and their order. Desktop or Settings always stays', 'Show or take off one of the desktop\'s buttons on the dock', [], { level: 'simple', quick: true, skin: false, commands: [C.button, C.buttonShow, C.buttonHide, C.move, C.first, C.last] }),
  def('side', 'contents', 'choice', 'Where the buttons sit', 'Which end of the dock the desktop\'s buttons are at', 'Pick which end of the dock the desktop\'s buttons sit at', [], { words: DOCK_WORDS.side, commands: [C.side] }),
  def('parts', 'contents', 'list', 'Apps on the dock', 'Pinned, folders, open and lately used apps: each its own part, on or off, in your order', 'Show or take off a part of the dock', ['dock part *', 'dock apps *'], { quick: true, commands: ['dock.part', 'dock.part.move'] }),
  def('recent', 'contents', 'range', 'How many lately used', 'How many lately used apps the dock keeps', 'Set how many lately used apps the dock shows', ['dock lately used *', 'dock recent apps *', 'show * recent apps on the dock'], { range: { min: 1, max: MAX_DOCK_RECENT, step: 1, unit: 'apps' }, skin: false }),
  def('separators', 'contents', 'switch', 'Separators', 'A line between the parts of the dock', 'Turn the lines between the dock\'s parts on or off', ['dock separators *', 'turn * dock separators', 'dock lines *']),
  def('folders', 'contents', 'list', 'Folders', 'Folders of apps on the dock: a press opens the folder', 'Make a folder on the dock', ['make a dock folder *', 'new dock folder *', 'add a dock folder *'], { skin: false, commands: ['dock.folder', 'dock.folder.remove', 'dock.folder.put', 'dock.folder.take'] }),
  def('widgets', 'contents', 'list', 'Widgets', 'Small things that fit on the dock: the clock, builds running, approvals waiting, server load', 'Show or take off a widget on the dock', ['dock widget *', 'dock * widget'], { commands: ['dock.widget'] }),
  /* what an icon shows */
  def('markOpen', 'marks', 'switch', 'Open', 'A mark under an app that is open', 'Turn the mark of an open app on or off', ['dock open mark *', 'turn * the dock open mark', 'dock open dots *']),
  def('markFront', 'marks', 'switch', 'In front', 'A mark on the app in front', 'Turn the mark of the app in front on or off', ['dock front mark *', 'turn * the dock front mark'], { shared: 'highlight' }),
  def('markCount', 'marks', 'switch', 'How many windows', 'The number of its windows, when an app has more than one', 'Turn the count of an app\'s windows on or off', ['dock window count *', 'turn * the dock window count']),
  def('markBadge', 'marks', 'switch', 'Badge', 'A badge with a count, when an app has something new', 'Turn the badges on the dock on or off', ['dock badges *', 'turn * dock badges', 'turn * the dock badges'], { shared: 'badge' }),
  def('markProgress', 'marks', 'switch', 'Progress ring', 'A ring around the icon while a build or a download runs', 'Turn the progress rings on the dock on or off', ['dock progress *', 'dock progress rings *', 'turn * dock progress']),
  def('attention', 'marks', 'choice', 'When something wants you', 'How an app says it needs you', 'Pick how an app on the dock asks for attention', ['dock attention *', 'dock alerts *'], {
    words: { off: ['Nothing', 'No sign on the dock'], dot: ['A dot', 'A dot on its icon'], bounce: ['A short bounce', 'Its icon bounces once, then keeps a dot (a dot only, when the device asks for less motion)'] }, aliases: { none: 'off', no: 'off', jump: 'bounce', bouncing: 'bounce' },
  }),
  /* look */
  def('look', 'look', 'choice', 'Look', 'The skin draws the dock, or you do', 'Pick whether the dock wears the skin or your own look', ['dock look *', 'make the dock look *'], {
    words: { skin: ['The skin\'s', 'The dock looks the way the skin draws it'], own: ['My own', 'Your own background, edge, corners and shadow'] }, aliases: { mine: 'own', custom: 'own', default: 'skin', theme: 'skin' }, quick: true, skin: false,
  }),
  def('background', 'look', 'choice', 'Background', 'What the dock is filled with: one of the look\'s own colors', 'Pick the dock\'s background', ['dock background *', 'make the dock background *'], { words: Object.fromEntries(DOCK_BACKGROUNDS.map((t) => [t, [t === 'bg' ? 'Page' : `${t[0]!.toUpperCase()}${t.slice(1)}`, t === 'surface' ? 'The look\'s surface' : t === 'bg' ? 'The look\'s page color' : `The look\'s ${t} color`]])), aliases: { page: 'bg', plain: 'surface' }, ...ownLook }),
  def('seeThrough', 'look', 'range', 'See-through', 'How much of what is behind the dock shows through it', 'Set how see-through the dock is', ['dock see through *', 'dock transparency *', 'make the dock see through *'], { range: { min: 0, max: 100, step: 5, unit: '%' }, ...ownLook }),
  def('blur', 'look', 'range', 'Blur', 'How much what is behind the dock is blurred', 'Set how much the dock blurs what is behind it', ['dock blur *', 'make the dock blur *'], { range: { min: 0, max: 100, step: 5, unit: '%' }, ...ownLook }),
  def('edge', 'look', 'choice', 'Edge', 'The line around the dock', 'Pick the dock\'s edge', ['dock edge *', 'dock border *'], { words: { none: ['None', 'No line'], thin: ['Thin', 'A thin line'], thick: ['Thick', 'A thick line'] }, aliases: { off: 'none', no: 'none' }, ...ownLook }),
  def('corners', 'look', 'choice', 'Corners', 'The shape of the dock\'s corners', 'Pick the dock\'s corners', ['dock corners *', 'make the dock corners *'], { words: { square: ['Square', 'Sharp corners'], round: ['Round', 'Rounded corners'], pill: ['Pill', 'Fully round ends'] }, aliases: { sharp: 'square', rounded: 'round' }, ...ownLook }),
  def('shadow', 'look', 'choice', 'Shadow', 'The shadow under the dock', 'Pick the dock\'s shadow', ['dock shadow *'], { words: { none: ['None', 'No shadow'], soft: ['Soft', 'A light shadow'], deep: ['Deep', 'A strong shadow'] }, aliases: { off: 'none', no: 'none', light: 'soft', strong: 'deep', heavy: 'deep' }, ...ownLook }),
  def('highlight', 'look', 'choice', 'Highlight of the one in front', 'How the app in front stands out', 'Pick how the app in front stands out on the dock', ['dock highlight *', 'highlight the front app with *'], {
    words: { none: ['None', 'The word only, for a screen reader'], dot: ['A dot', 'A dot under it'], line: ['A line', 'A line under it'], fill: ['Filled', 'Its place is filled in'], glow: ['A glow', 'A glow around it'] }, aliases: { off: 'none', no: 'none', underline: 'line', filled: 'fill', glowing: 'glow' }, shared: 'highlight', ...ownLook,
  }),
  def('colors', 'look', 'list', 'Color per app', 'An app\'s own color on the dock: one of the look\'s tones', 'Give an app its own color on the dock', ['dock color *', 'color * on the dock'], { skin: false, commands: ['dock.color'], ...ownLook }),
  /* behavior */
  ...DOCK_GESTURES.map((g) => def(g, 'behavior', 'choice', GESTURE_WORDS[g][0], `What a ${GESTURE_WORDS[g][1]} on an app's icon does`, `Pick what a ${GESTURE_WORDS[g][1]} on a dock icon does`, [`dock ${GESTURE_WORDS[g][1]} *`, `a ${GESTURE_WORDS[g][1]} on the dock *`], { words: ACTION_WORDS, aliases: ACTION_ALIASES, level: 'developer' as SettingsLevel })),
  def('preview', 'behavior', 'choice', 'Window preview', 'A small live picture of an app\'s window over its icon', 'Pick when the dock shows a preview of a window', ['dock preview *', 'dock previews *', 'dock window preview *'], {
    words: { off: ['Off', 'No preview'], hover: ['While pointed at', 'While the pointer is on the icon'], hold: ['On a hold', 'While a finger holds the icon'] }, aliases: { none: 'off', no: 'off', pointer: 'hover', mouse: 'hover', finger: 'hold', press: 'hold' },
  }),
  def('magnify', 'behavior', 'switch', 'Icons grow under the finger', 'Icons near the finger or the pointer grow (not when the device asks for less motion)', 'Turn growing icons on the dock on or off', ['dock magnify *', 'turn * dock magnify', 'dock growing icons *', 'turn * growing dock icons'], { quick: true }),
  def('dragOrder', 'behavior', 'switch', 'Drag to order', 'Drag an icon along the dock to move it', 'Turn dragging to order the dock on or off', ['dock drag to order *', 'turn * dock drag to order'], { skin: false }),
  def('dragUnpin', 'behavior', 'switch', 'Drag out to unpin', 'Drag a pinned app off the dock to unpin it', 'Turn dragging an app off the dock on or off', ['dock drag to unpin *', 'turn * dock drag to unpin'], { skin: false }),
  def('dragPin', 'behavior', 'switch', 'Drag in to pin', 'Drag an app onto the dock to pin it', 'Turn dragging an app onto the dock on or off', ['dock drag to pin *', 'turn * dock drag to pin'], { skin: false }),
  def('motion', 'behavior', 'choice', 'Animations', 'How much the dock moves (none when the device asks for less motion)', 'Pick how much the dock moves', [], { words: DOCK_WORDS.motion, quick: true, commands: [C.motion] }),
  def('multi', 'behavior', 'switch', 'Same window more than once', 'An app can be open in more than one window', 'Allow an app to be open in more than one window, or not', [], { quick: true, skin: false, commands: [C.multi] }),
  /* docks */
  def('saved', 'docks', 'list', 'Saved docks', 'Docks saved by name: one press switches to one', 'Save the dock as it is now, by name', ['save the dock as *', 'save this dock as *', 'name this dock *'], { level: 'simple', quick: true, skin: false, commands: ['dock.save', 'dock.use', 'dock.forget'] }),
  def('reset', 'docks', 'action', 'Put the dock back as it was', 'Every dock setting back to how it started; what is pinned and the saved docks stay', 'Put the dock back as it was', [], { level: 'simple', quick: true, skin: false, commands: [C.reset] }),
]);
const optionDef = (key: string) => DOCK_OPTIONS.find((d) => d.key === key)!;
/** Every command of the dock's options, as registered (`amberx.dock.…`), with Dock settings itself. */
export const DOCK_OPTION_COMMANDS: readonly string[] = Object.freeze([...new Set([C.settings, ...DOCK_OPTIONS.flatMap((d) => d.commands)])].map(command));
/** The options kept as one plain value each (the lists and the buttons have their own shape). */
const SCALARS = DOCK_OPTIONS.filter((d) => d.kind === 'choice' || d.kind === 'switch' || d.kind === 'range');
const V1_KEYS: readonly string[] = ['size', 'side', 'spacing', 'show', 'motion', 'multi', 'buttons'];
const MENU_LOCK = 'Keep an app\'s menu on a tap, a hold or a click: it is where Pin, New window and Close are. Set another one to Its menu first.';

/* ------------------------------------------------------------------ what is kept, and how it is read back */

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const cleanName = (v: unknown, max = 30) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** A list of things that are each on or off, in an order: each once, in the order kept, a missing one at the end as it starts. */
function onOffList<T extends string>(raw: unknown, base: ReadonlyArray<{ id: T; on: boolean }>): Array<{ id: T; on: boolean }> {
  const out: Array<{ id: T; on: boolean }> = [];
  for (const x of Array.isArray(raw) ? raw : []) {
    const id = x && typeof x === 'object' ? (x as { id?: unknown }).id : x;
    const b = base.find((y) => y.id === id);
    if (!b || out.some((y) => y.id === id)) continue;
    out.push({ id: b.id, on: x && typeof x === 'object' && typeof (x as { on?: unknown }).on === 'boolean' ? (x as { on: boolean }).on : true });
  }
  for (const b of base) if (!out.some((y) => y.id === b.id)) out.push({ ...b });
  return out;
}
/** Folders as kept: each with a name, an id of its own, and its apps once (an app is in one folder only). */
function folderList(raw: unknown): DockFolder[] {
  const out: DockFolder[] = [];
  const taken = new Set<string>();
  for (const x of Array.isArray(raw) ? raw : []) {
    const label = cleanName(obj(x).label);
    const id = slug(typeof obj(x).id === 'string' ? (obj(x).id as string) : label);
    if (!label || !id || out.some((f) => f.id === id) || out.length >= MAX_DOCK_FOLDERS) continue;
    const apps: string[] = [];
    for (const a of Array.isArray(obj(x).apps) ? (obj(x).apps as unknown[]) : []) if (typeof a === 'string' && a && !taken.has(a)) { taken.add(a); apps.push(a); }
    out.push({ id, label, apps });
  }
  return out;
}
function readOne(raw: unknown, base: Readonly<DockOptions>, only?: (d: DockOptionDef) => boolean): DockOptions {
  const r = obj(raw);
  const out = JSON.parse(JSON.stringify(base)) as DockOptions & Record<string, unknown>;
  for (const d of SCALARS) {
    if (only && !only(d)) continue;
    const v = r[d.key];
    if (d.kind === 'choice') { if (typeof v === 'string' && v in d.words!) out[d.key] = v; }
    else if (d.kind === 'switch') { if (typeof v === 'boolean') out[d.key] = v; }
    else if (d.key === 'iconSize' && v === null) out.iconSize = null;
    else out[d.key] = barNumber(v, d.range!, out[d.key] as number);
  }
  if (!only || only(optionDef('parts'))) out.parts = onOffList(r.parts, base.parts);
  if (!only || only(optionDef('widgets'))) out.widgets = onOffList(r.widgets, base.widgets);
  if (!only) {
    // the desktop's own buttons and the way back are dock-prefs@1's own rule, unchanged
    if ('buttons' in r) out.buttons = normalizeDockPrefs({ buttons: r.buttons }).buttons;
    if ('folders' in r) out.folders = folderList(r.folders);
    if ('colors' in r) out.colors = Object.fromEntries(Object.entries(obj(r.colors)).filter(([, t]) => (DOCK_TONES as readonly unknown[]).includes(t))) as Record<string, DockTone>;
    if (typeof r.showWas === 'string' && r.showWas !== 'collapsed' && (DOCK_HIDES as readonly string[]).includes(r.showWas)) out.showWas = r.showWas as DockOptions['showWas'];
  }
  // an app's menu stays on one of them, whatever was saved: the hold gets it back
  if (!DOCK_GESTURES.some((g) => out[g] === 'menu')) out.hold = 'menu';
  out.$axf = DOCK_OPTIONS_FRAME;
  return out;
}

/** How the dock is before he picks: the defaults, with what the skin says for the options a skin may say. Pure. */
export function dockOptionBase(skin?: unknown): DockOptions {
  return skin == null ? readOne(null, DOCK_OPTION_DEFAULTS) : readOne(skin, DOCK_OPTION_DEFAULTS, (d) => d.skin);
}
/**
 * Any saved row (dock-prefs@1 or dock-prefs@2) as the dock's options: what he picked, then what the skin says, then
 * the defaults. What is unknown is passed over, every button is there once, and a way back stays. Pure.
 */
export function normalizeDockOptions(raw: unknown, skin?: unknown): DockOptions {
  return readOne(raw, dockOptionBase(skin));
}
/** What he picked: what differs from how the dock would be without him. The row that is saved (nothing = no row). Pure. */
export function dockOptionsDiff(o: DockOptions, skin?: unknown): Record<string, unknown> {
  const base = dockOptionBase(skin) as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (k !== '$axf' && JSON.stringify(v) !== JSON.stringify(base[k])) out[k] = JSON.parse(JSON.stringify(v));
  // where Open the dock goes back to matters only while it is collapsed
  if (o.show !== 'collapsed') delete out.showWas;
  return out;
}
/** The row as it is written: still dock-prefs@1 while it holds only what dock-prefs@1 knows. Pure. */
export function dockOptionsRow(o: DockOptions, skin?: unknown): Record<string, unknown> | null {
  const rows = dockOptionsDiff(o, skin);
  const keys = Object.keys(rows);
  if (!keys.length) return null;
  const old = keys.every((k) => V1_KEYS.includes(k)) && (rows.show === undefined || (DOCK_SHOWS as readonly unknown[]).includes(rows.show));
  return { $axf: old ? DOCK_DEFAULTS.$axf : DOCK_OPTIONS_FRAME, ...rows };
}
/** The options as dock-prefs@1 has them: what a page that draws the dock from dock-prefs@1 reads. Pure. */
export function dockPrefsOf(o: DockOptions): DockPrefs {
  return normalizeDockPrefs({ size: o.size, buttons: o.buttons, side: o.side, spacing: o.spacing, show: o.show, motion: o.motion, multi: o.multi });
}
/** One of the desktop's buttons on or off; the last way back answers why not (`refused`). Pure. */
export function withDockOptionButton(o: DockOptions, id: DockButton, on: boolean): { options: DockOptions; refused?: string } {
  const r = withDockButton(dockPrefsOf(o), id, on);
  return r.refused ? { options: o, refused: r.refused } : { options: { ...o, buttons: r.prefs.buttons } };
}
/** One option set to a value, read back the way a saved row is. A gesture that would leave an app's menu on none of them answers why not. Pure. */
export function withDockOption(o: DockOptions, key: string, value: unknown): { options: DockOptions; refused?: string } {
  const next = { ...o, [key]: value } as DockOptions;
  if ((DOCK_GESTURES as readonly string[]).includes(key) && !DOCK_GESTURES.some((g) => next[g] === 'menu')) return { options: o, refused: MENU_LOCK };
  if (key === 'buttons') return { options: { ...o, buttons: normalizeDockPrefs({ buttons: value }).buttons } };
  return { options: readOne(next, o) };
}
/** Move a thing in an on-or-off list: to the front, to the end, one earlier or one later. Pure. */
export function moveInList<T extends { id: string }>(list: readonly T[], id: string, to: 'first' | 'last' | 'earlier' | 'later'): T[] {
  return movePin(list.map((x) => x.id), id, to).map((x) => ({ ...list.find((y) => y.id === x)! }));
}

/* ------------------------------------------------------------------ docks saved by name */

export interface SavedDock { name: string; /** the row he had: what he picked, nothing else */ row: Record<string, unknown> }
export interface SavedDocks { $axf: typeof DOCK_SAVED_FRAME; docks: SavedDock[] }
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** The saved docks as kept: each name once, each row a plain row. Pure. */
export function normalizeSavedDocks(raw: unknown): SavedDocks {
  const docks: SavedDock[] = [];
  for (const x of Array.isArray(obj(raw).docks) ? (obj(raw).docks as unknown[]) : []) {
    const name = cleanName(obj(x).name);
    if (!name || docks.some((d) => sameName(d.name, name)) || docks.length >= MAX_SAVED_DOCKS) continue;
    const { $axf: _frame, ...row } = obj(obj(x).row);
    docks.push({ name, row: JSON.parse(JSON.stringify(row)) });
  }
  return { $axf: DOCK_SAVED_FRAME, docks };
}
/** The dock as it is now saved under a name: a name already there is saved again, in its place. Pure. */
export function saveDockAs(saved: SavedDocks, name: unknown, o: DockOptions, skin?: unknown): { saved: SavedDocks; name: string; again: boolean; refused?: string } {
  const n = cleanName(name);
  if (!n) return { saved, name: '', again: false, refused: 'Give the dock a name to save it under.' };
  const i = saved.docks.findIndex((d) => sameName(d.name, n));
  if (i < 0 && saved.docks.length >= MAX_SAVED_DOCKS) return { saved, name: n, again: false, refused: `${MAX_SAVED_DOCKS} docks are saved, the most there can be. Forget one first.` };
  const dock: SavedDock = { name: i < 0 ? n : saved.docks[i]!.name, row: dockOptionsDiff(o, skin) };
  const docks = i < 0 ? [...saved.docks, dock] : saved.docks.map((d, j) => (j === i ? dock : d));
  return { saved: { $axf: DOCK_SAVED_FRAME, docks }, name: dock.name, again: i >= 0 };
}
/** The saved dock a name means (as written, or said), or null. Pure. */
export function findSavedDock(saved: SavedDocks, name: unknown): SavedDock | null {
  const n = cleanName(name).toLowerCase().replace(/^the\s+/, '').replace(/\s+dock$/, '');
  return saved.docks.find((d) => d.name.toLowerCase() === n || slug(d.name) === slug(n)) ?? null;
}
/** The saved dock the dock is at now (it holds exactly what that one holds), or null. Pure. */
export function currentSavedDock(saved: SavedDocks, o: DockOptions, skin?: unknown): string | null {
  const now = JSON.stringify(dockOptionsDiff(o, skin));
  return saved.docks.find((d) => JSON.stringify(dockOptionsDiff(normalizeDockOptions(d.row, skin), skin)) === now)?.name ?? null;
}

/* ------------------------------------------------------------------ the model a page draws the dock from */

/** What is going on right now, from the host: counts, progress, who wants him, and what the widgets say. */
export interface DockLive {
  /** how many new things an app has, by app id */
  badges?: Readonly<Record<string, number>>;
  /** how far a build or a download of an app is, 0 to 1, by app id */
  progress?: Readonly<Record<string, number>>;
  /** the apps that want him */
  attention?: readonly string[];
  widgets?: Partial<Record<DockWidget, { text: string; count?: number }>>;
}
export interface DockModelInput {
  options: DockOptions;
  /** which of the desktop's buttons this host has, and which are pressed now */
  has?: Partial<Record<DockButton, boolean>>;
  pressed?: Partial<Record<DockButton, boolean>>;
  /** the shell's dock: pinned apps in pin order, then the open ones (`WorkspaceModel.dock`) */
  dock: readonly DockItem[];
  /** every app there is, for the folders and the lately used ones (`short` = its own short name) */
  apps?: ReadonlyArray<{ id: string; label: string; icon?: string; short?: string; single?: boolean }>;
  /** the apps used lately, newest first */
  recent?: readonly string[];
  live?: DockLive;
  /** a window is full screen now */
  fullScreen?: boolean;
  /** it was brought back for now (from hidden, or from its tab) */
  opened?: boolean;
  /** the device asks for less motion */
  lessMotion?: boolean;
}
/** What a gesture on an icon does: runs a command, lists its windows, or opens its menu. */
export type DockDo = { do: 'run'; command: string; args: Record<string, unknown> } | { do: 'windows' } | { do: 'menu' };
export interface DockAppEntry {
  kind: 'app'; id: string; label: string; icon: string; address: string;
  part: DockPart;
  /** its state as a word (never a mark alone), and all of it as one sentence for a screen reader */
  state: 'in front' | 'minimized' | 'open' | 'pinned' | 'lately used' | 'closed';
  said: string;
  pinned: boolean; open: boolean; front: boolean; minimized: boolean; windows: number;
  text: BarText;
  marks: { open: boolean; front: BarHighlight['mark']; count: number | null };
  badge: BarBadge | null;
  /** a ring around it while something of it runs */
  ring: { value: number; said: string } | null;
  attention: 'dot' | 'bounce' | null;
  color: DockTone | null;
  actions: Record<DockGesture, DockDo | null>;
  /** a hold or a right-click can pin it (it has an icon of its own) */
  canPin: boolean;
}
export interface DockButtonEntry { kind: 'button'; id: DockButton; label: string; hint: string; icon: string; address: string; pressed: boolean; text: BarText }
export interface DockFolderEntry { kind: 'folder'; id: string; label: string; icon: string; address: string; apps: DockAppEntry[]; open: boolean; front: boolean; said: string; text: BarText; badge: BarBadge | null }
export interface DockWidgetEntry { kind: 'widget'; id: DockWidget; label: string; icon: string; address: string; /** false = the host has nothing for it yet */ known: boolean; text: string; said: string; badge: BarBadge | null }
export interface DockSeparatorEntry { kind: 'separator'; id: string }
export type DockEntry = DockAppEntry | DockButtonEntry | DockFolderEntry | DockWidgetEntry | DockSeparatorEntry;
export interface DockModel {
  $axf: typeof DOCK_MODEL_FRAME;
  place: DockPlace;
  /** it runs along the top or the bottom (else down a side) */
  across: boolean;
  width: { mode: DockOptions['width']; /** percent of the edge, when the width is set */ set: number | null };
  align: DockOptions['align'];
  bar: BarCollapse;
  /** what its tab shows while it is collapsed */
  tab: { icon: string; label: string; command: string };
  size: BarSize;
  spacing: DockOptions['spacing'];
  /** how much it moves now: off when the device asks for less motion */
  motion: DockOptions['motion'];
  /** the skin draws it, or his own look */
  look: { from: 'skin' } | { from: 'own'; background: DockOptions['background']; seeThrough: number; blur: number; edge: DockOptions['edge']; corners: DockOptions['corners']; shadow: DockOptions['shadow']; highlight: BarHighlightKind };
  text: BarTextMode;
  magnify: boolean;
  preview: DockOptions['preview'];
  swipe: boolean;
  drag: { order: boolean; unpin: boolean; pin: boolean };
  /** each part that has something in it, in the order it is drawn */
  parts: Array<{ id: 'buttons' | DockPart | 'widgets'; label: string; entries: DockEntry[] }>;
  /** everything on it in the order it is drawn, the separators among them */
  entries: DockEntry[];
  count: { apps: number; open: number; entries: number };
}

const dockButtonAddress = (id: string) => `${DOCK_ADDRESS}/button:dock-${id}`;
const stateWords = { 'in front': 'in front', minimized: 'minimized', open: 'open', pinned: 'pinned', 'lately used': 'lately used', closed: 'closed' } as const;

/**
 * The dock as a page draws it: what is in it, in what order, with what name, badge, ring and state. Pure: the same
 * input gives the same model, for 3 apps or for 30.
 */
export function dockModel(i: DockModelInput): DockModel {
  const o = i.options;
  const live = i.live ?? {};
  const motion = i.lessMotion ? 'off' : o.motion;
  const has = { desktop: true, edit: true, skins: true, settings: true, ...(i.has ?? {}) };
  const appOf = (id: string) => i.apps?.find((a) => a.id === id);
  const highlight = o.look === 'own' ? o.highlight : 'skin';

  const app = (item: DockItem, part: DockPart): DockAppEntry => {
    const n = item.windows.length || (item.open ? 1 : 0);
    const state: DockAppEntry['state'] = item.focused ? 'in front' : item.minimized ? 'minimized' : item.open ? 'open' : part === 'recent' ? 'lately used' : item.pinned ? 'pinned' : 'closed';
    const badge = o.markBadge ? barBadge(live.badges?.[item.id]) : null;
    const p = live.progress?.[item.id];
    const ring = o.markProgress && typeof p === 'number' && Number.isFinite(p) && p >= 0 && p < 1 ? { value: p, said: `${Math.round(p * 100)}% done` } : null;
    const wants = o.attention !== 'off' && (live.attention ?? []).includes(item.id);
    const open: DockDo = { do: 'run', command: 'amberx.open', args: { app: item.id } };
    const act = (a: DockAction): DockDo | null => {
      if (a === 'none') return null;
      if (a === 'menu') return { do: 'menu' };
      if (a === 'minimize') return item.open && !item.minimized ? { do: 'run', command: 'amberx.window.minimize', args: { app: item.id } } : open;
      if (a === 'new') return item.open && o.multi && !item.single ? { do: 'run', command: 'amberx.window.new', args: { app: item.id } } : open;
      if (a === 'windows') return n > 0 ? { do: 'windows' } : open;
      if (a === 'toggle') return n > 1 ? { do: 'windows' } : item.focused ? { do: 'run', command: 'amberx.window.minimize', args: { app: item.id } } : open;
      return open;
    };
    const said = [n > 1 ? `${n} windows` : '', stateWords[state], badge?.said ?? '', ring?.said ?? '', wants ? 'wants you' : ''].filter(Boolean).join(', ');
    return {
      kind: 'app', id: item.id, label: item.label, icon: item.icon, address: item.address, part, state, said: `${item.label} (${said})`,
      pinned: item.pinned, open: item.open, front: item.focused, minimized: item.minimized, windows: n,
      text: barText(o.text, o.textLong, { label: item.label, ...(appOf(item.id)?.short ? { short: appOf(item.id)!.short! } : {}), front: item.focused }),
      marks: { open: o.markOpen && item.open, front: o.markFront ? barHighlight(highlight, { front: item.focused }).mark : 'none', count: o.markCount && n > 1 ? n : null },
      badge, ring, attention: wants ? (o.attention === 'bounce' && motion !== 'off' ? 'bounce' : 'dot') : null,
      color: o.look === 'own' ? o.colors[item.id] ?? null : null,
      actions: Object.fromEntries(DOCK_GESTURES.map((g) => [g, act(o[g])])) as Record<DockGesture, DockDo | null>,
      canPin: !item.iconless,
    };
  };
  /** an app that is not on the shell's dock (in a folder, or lately used): closed, with what the app list says of it */
  const closed = (id: string): DockItem | null => {
    const a = appOf(id);
    return a ? { id: a.id, label: a.label, icon: a.icon ?? '', pinned: false, open: false, focused: false, minimized: false, command: 'amberx.open', address: `${DOCK_ADDRESS}/button:${a.id}`, windows: [], single: a.single === true, iconless: !a.icon } : null;
  };

  const inFolder = new Set(o.folders.flatMap((f) => f.apps));
  const onDock = new Map(i.dock.map((d) => [d.id, d] as const));
  const partOn = (id: DockPart) => o.parts.find((p) => p.id === id)?.on === true;
  const shownIds = new Set<string>();
  const take = (items: DockItem[], part: DockPart) => items.filter((d) => !shownIds.has(d.id)).map((d) => { shownIds.add(d.id); return app(d, part); });
  const entriesOf: Record<DockPart, () => DockEntry[]> = {
    pinned: () => take(i.dock.filter((d) => d.pinned && !inFolder.has(d.id)), 'pinned'),
    folders: () => o.folders.map((f): DockFolderEntry => {
      const apps = take(f.apps.map((id) => onDock.get(id) ?? closed(id)).filter((d): d is DockItem => d !== null), 'folders');
      const openN = apps.filter((a) => a.open).length;
      const total = apps.reduce((sum, a) => sum + (a.badge?.count ?? 0), 0);
      return {
        kind: 'folder', id: f.id, label: f.label, icon: DOCK_ICONS.folder, address: `${DOCK_ADDRESS}/button:folder-${f.id}`, apps, open: openN > 0, front: apps.some((a) => a.front),
        said: `${f.label} (folder, ${apps.length === 0 ? 'empty' : `${apps.length} ${apps.length === 1 ? 'app' : 'apps'}${openN ? `, ${openN} open` : ''}`})`,
        text: barText(o.text, o.textLong, { label: f.label, front: apps.some((a) => a.front) }), badge: o.markBadge ? barBadge(total) : null,
      };
    }),
    // a pinned app stays with the pinned ones wherever Open comes in his order; with Pinned off, one that is open is here
    open: () => take(i.dock.filter((d) => d.open && !inFolder.has(d.id) && (!d.pinned || !partOn('pinned'))), 'open'),
    recent: () => take((i.recent ?? []).filter((id) => !inFolder.has(id) && !onDock.has(id)).map(closed).filter((d): d is DockItem => d !== null).slice(0, o.recent), 'recent'),
  };
  // the folders take their apps first, whatever the order of the parts, so an app is on the dock once
  const folderEntries = partOn('folders') ? entriesOf.folders() : [];
  if (!partOn('folders')) inFolder.clear();
  const parts: DockModel['parts'] = [];
  for (const p of o.parts) {
    const entries = p.id === 'folders' ? folderEntries : p.on ? entriesOf[p.id]() : [];
    if (entries.length) parts.push({ id: p.id, label: DOCK_PART_WORDS[p.id][0], entries });
  }
  const buttons: DockEntry[] = o.buttons.filter((b) => b.on && has[b.id]).map((b): DockButtonEntry => {
    const pressed = i.pressed?.[b.id] === true;
    return { kind: 'button', id: b.id, label: buttonOf(b.id).label, hint: buttonOf(b.id).hint, icon: DOCK_BUTTON_ICONS[b.id], address: dockButtonAddress(b.id), pressed, text: barText(o.text, o.textLong, { label: buttonOf(b.id).label, front: pressed }) };
  });
  const widgets: DockEntry[] = o.widgets.filter((w) => w.on).map((w): DockWidgetEntry => {
    const v = live.widgets?.[w.id];
    const label = DOCK_WIDGET_WORDS[w.id][0];
    return { kind: 'widget', id: w.id, label, icon: DOCK_ICONS[w.id], address: `${DOCK_ADDRESS}/button:widget-${w.id}`, known: !!v, text: v?.text ?? '', said: v ? `${label}: ${v.text}` : `${label}: not known yet`, badge: v && w.id !== 'clock' ? barBadge(v.count, 'waiting') : null };
  });
  if (buttons.length) parts[o.side === 'start' ? 'unshift' : 'push']({ id: 'buttons', label: 'Desktop', entries: buttons });
  if (widgets.length) { const at = o.side === 'start' ? parts.length : Math.max(0, parts.length - (buttons.length ? 1 : 0)); parts.splice(at, 0, { id: 'widgets', label: 'Widgets', entries: widgets }); }
  const entries: DockEntry[] = parts.flatMap((p, n) => [...(n > 0 && o.separators ? [{ kind: 'separator' as const, id: `sep-${p.id}` }] : []), ...p.entries]);
  const apps = parts.flatMap((p) => p.entries).flatMap((e) => (e.kind === 'app' ? [e] : e.kind === 'folder' ? e.apps : []));
  return {
    $axf: DOCK_MODEL_FRAME, place: o.place, across: o.place === 'bottom' || o.place === 'top',
    width: { mode: o.width, set: o.width === 'set' ? o.widthSet : null }, align: o.align,
    bar: barCollapse({ show: o.show, ...(i.fullScreen ? { fullScreen: true } : {}), ...(i.opened ? { opened: true } : {}) }),
    tab: { icon: DOCK_ICONS.tab, label: 'Open the dock', command: command('dock.expand') },
    size: barSize({ quick: o.size, icon: o.iconSize, text: o.textSize, height: o.height }), spacing: o.spacing, motion,
    look: o.look === 'own' ? { from: 'own', background: o.background, seeThrough: o.seeThrough, blur: o.blur, edge: o.edge, corners: o.corners, shadow: o.shadow, highlight: o.highlight } : { from: 'skin' },
    text: o.text, magnify: o.magnify && motion !== 'off', preview: o.preview, swipe: o.swipe, drag: { order: o.dragOrder, unpin: o.dragUnpin, pin: o.dragPin },
    parts, entries, count: { apps: apps.length, open: apps.filter((a) => a.open).length, entries: entries.length },
  };
}

/* ------------------------------------------------------------------ the options as a menu and a settings section draw them */

export interface DockOptionAction { id: string; label: string; hint?: string; command: string; args: Record<string, unknown>; on?: boolean; confirm?: string; locked?: string }
export interface DockOptionRow {
  key: string; label: string; hint: string; kind: DockOptionDef['kind']; level: SettingsLevel; quick: boolean;
  shared?: DockOptionDef['shared'];
  /** the value now (a list: how many are on) and the words for it */
  value: unknown; valueLabel: string;
  /** he picked it: it differs from what the skin and the defaults give */
  changed: boolean;
  /** not picked, and the skin says it (not the framework's default) */
  fromSkin: boolean;
  /** what it is when he has not picked, in words */
  default: string;
  /** the command a pick runs: `args` holds its key with the value picked */
  command: string;
  /** a choice: one per value, the one in force `on` */
  choices?: DockOptionAction[];
  /** a switch: the flip */
  flip?: DockOptionAction;
  range?: BarRange & { unit: string };
  /** a list: its rows, each with what can be pressed on it; and what can be pressed for the whole list */
  rows?: Array<{ id: string; label: string; text: string; on?: boolean; actions: DockOptionAction[] }>;
  actions?: DockOptionAction[];
  /** back to what it is when not picked, when it differs */
  reset?: DockOptionAction;
  /** set while it has no effect, with why in plain words */
  idle?: string;
}
export interface DockOptionGroup { id: DockOptionGroupId; label: string; hint: string; options: DockOptionRow[] }
/** What the grouped options are made from. */
export interface DockOptionsState {
  options: DockOptions;
  /** the skin's dock options, when the skin says any */
  skin?: unknown;
  has?: Partial<Record<DockButton, boolean>>;
  pins?: ReadonlyArray<{ id: string; label: string }>;
  saved?: SavedDocks;
}

const say = (d: DockOptionDef, v: unknown): string => {
  if (d.kind === 'choice') return d.words![String(v)]?.[0] ?? String(v);
  if (d.kind === 'switch') return v ? 'On' : 'Off';
  if (d.kind === 'range') return v === null ? 'The quick size' : `${String(v)}${d.range!.unit === '%' ? '%' : ` ${d.range!.unit}`}`;
  return '';
};

/**
 * Every option of the dock with its value now, grouped as the Dock section of Desktop settings shows them; each one
 * carries the command a pick runs. Pure.
 */
export function dockOptionGroups(s: DockOptionsState): DockOptionGroup[] {
  const o = s.options as DockOptions & Record<string, unknown>;
  const base = dockOptionBase(s.skin) as DockOptions & Record<string, unknown>;
  const plain = DOCK_OPTION_DEFAULTS as DockOptions & Record<string, unknown>;
  const has = { desktop: true, edit: true, skins: true, settings: true, ...(s.has ?? {}) };
  const saved = s.saved ?? normalizeSavedDocks(null);
  const differs = (k: string) => JSON.stringify(o[k]) !== JSON.stringify(base[k]);
  const row = (d: DockOptionDef): DockOptionRow => {
    const cmd = command(d.commands[0]!);
    const changed = d.kind === 'action' || d.key === 'saved' ? false : differs(d.key);
    const idle = d.when && !d.when.is.includes(String(o[d.when.key])) ? d.when.why : undefined;
    const out: DockOptionRow = {
      key: d.key, label: d.label, hint: d.hint, kind: d.kind, level: d.level, quick: d.quick, ...(d.shared ? { shared: d.shared } : {}),
      value: o[d.key] ?? null, valueLabel: say(d, o[d.key]), changed, fromSkin: !changed && d.skin && JSON.stringify(base[d.key]) !== JSON.stringify(plain[d.key]),
      default: say(d, base[d.key]), command: cmd, ...(idle ? { idle } : {}),
    };
    if (d.kind === 'choice') {
      out.choices = Object.entries(d.words!).map(([v, w]) => ({ id: `${kebab(d.key)}-${v}`, label: w[0], hint: w[1], command: cmd, args: { [d.key]: v }, on: o[d.key] === v }));
      // an app's menu stays on one gesture: the last one that has it cannot be set to anything else
      if ((DOCK_GESTURES as readonly string[]).includes(d.key) && o[d.key] === 'menu' && DOCK_GESTURES.filter((g) => o[g] === 'menu').length === 1) out.choices = out.choices.map((c) => (c.on ? c : { ...c, locked: MENU_LOCK }));
    } else if (d.kind === 'switch') out.flip = { id: kebab(d.key), label: o[d.key] ? `Turn ${d.label} off` : `Turn ${d.label} on`, command: cmd, args: { on: !o[d.key] }, on: o[d.key] === true };
    else if (d.kind === 'range') out.range = d.range!;
    if (changed && (d.kind === 'choice' || d.kind === 'switch' || d.kind === 'range')) out.reset = { id: `reset-${kebab(d.key)}`, label: 'Reset', hint: `Back to ${say(d, base[d.key]).toLowerCase()}`, command: cmd, args: d.kind === 'switch' ? { on: base[d.key] } : { [d.key]: base[d.key] } };
    if (d.key === 'buttons') {
      out.rows = o.buttons.filter((b) => has[b.id]).map((b) => {
        const locked = b.on ? dockButtonLocked(dockPrefsOf(o), b.id) : null;
        return { id: b.id, label: buttonOf(b.id).label, text: b.on ? 'On the dock' : 'Off the dock', on: b.on, actions: [{ id: `button-${b.id}`, label: b.on ? `Take ${buttonOf(b.id).label} off the dock` : `Put ${buttonOf(b.id).label} on the dock`, command: cmd, args: { button: b.id, on: !b.on }, on: b.on, ...(locked ? { locked } : {}) }] };
      });
      out.value = out.rows.filter((r) => r.on).length; out.valueLabel = `${String(out.value)} of ${out.rows.length} on`;
    } else if (d.key === 'parts' || d.key === 'widgets') {
      const list = o[d.key] as Array<{ id: string; on: boolean }>;
      const w = (d.key === 'parts' ? DOCK_PART_WORDS : DOCK_WIDGET_WORDS) as Record<string, readonly [string, string]>;
      const arg = d.key === 'parts' ? 'part' : 'widget';
      out.rows = list.map((x, n) => ({
        id: x.id, label: w[x.id]![0], text: x.on ? 'On the dock' : 'Off the dock', on: x.on,
        actions: [
          { id: `${arg}-${x.id}`, label: x.on ? `Take ${w[x.id]![0]} off the dock` : `Put ${w[x.id]![0]} on the dock`, hint: w[x.id]![1], command: cmd, args: { [arg]: x.id, on: !x.on }, on: x.on },
          ...(d.key === 'parts' && n > 0 ? [{ id: `part-earlier-${x.id}`, label: 'Earlier', hint: `Move ${w[x.id]![0]} one earlier`, command: command('dock.part.move'), args: { part: x.id, to: 'earlier' } }] : []),
          ...(d.key === 'parts' && n < list.length - 1 ? [{ id: `part-later-${x.id}`, label: 'Later', hint: `Move ${w[x.id]![0]} one later`, command: command('dock.part.move'), args: { part: x.id, to: 'later' } }] : []),
        ],
      }));
      out.value = list.filter((x) => x.on).length; out.valueLabel = list.filter((x) => x.on).map((x) => w[x.id]![0]).join(', ') || 'None';
    } else if (d.key === 'folders') {
      const label = (id: string) => s.pins?.find((p) => p.id === id)?.label ?? id;
      out.rows = o.folders.map((f) => ({
        id: f.id, label: f.label, text: f.apps.length ? f.apps.map(label).join(', ') : 'Empty: put an app in it from the app\'s menu on the dock',
        actions: [{ id: `folder-remove-${f.id}`, label: 'Remove', hint: `Remove the folder ${f.label}; its apps stay pinned`, command: command('dock.folder.remove'), args: { folder: f.id }, confirm: `Remove the folder ${f.label}? Its apps go back on the dock.` }],
      }));
      out.actions = o.folders.length < MAX_DOCK_FOLDERS ? [{ id: 'folder-add', label: 'New folder', hint: 'Make a folder on the dock: it asks for its name', command: cmd, args: {} }] : [];
      out.value = o.folders.length; out.valueLabel = o.folders.length ? o.folders.map((f) => f.label).join(', ') : 'No folders';
    } else if (d.key === 'colors') {
      out.rows = (s.pins ?? []).map((p) => ({
        id: p.id, label: p.label, text: o.colors[p.id] ? `${o.colors[p.id]![0]!.toUpperCase()}${o.colors[p.id]!.slice(1)}` : 'The skin\'s',
        actions: [
          ...DOCK_TONES.map((t) => ({ id: `color-${p.id}-${t}`, label: `${t[0]!.toUpperCase()}${t.slice(1)}`, command: cmd, args: { app: p.id, color: t }, on: o.colors[p.id] === t })),
          ...(o.colors[p.id] ? [{ id: `color-${p.id}-skin`, label: 'The skin\'s', hint: `${p.label} back to the skin's color`, command: cmd, args: { app: p.id, color: 'skin' } }] : []),
        ],
      }));
      out.value = Object.keys(o.colors).length; out.valueLabel = Object.keys(o.colors).length ? `${Object.keys(o.colors).length} picked` : 'The skin\'s';
    } else if (d.key === 'saved') {
      const now = currentSavedDock(saved, o, s.skin);
      out.rows = saved.docks.map((x) => ({
        id: slug(x.name), label: x.name, text: x.name === now ? 'The dock now' : '', on: x.name === now,
        actions: [
          { id: `use-${slug(x.name)}`, label: 'Switch to it', hint: `Make the dock ${x.name}`, command: command('dock.use'), args: { name: x.name }, on: x.name === now },
          { id: `forget-${slug(x.name)}`, label: 'Forget', hint: `Forget the saved dock ${x.name}; the dock itself stays as it is`, command: command('dock.forget'), args: { name: x.name }, confirm: `Forget the saved dock ${x.name}? The dock itself stays as it is.` },
        ],
      }));
      out.actions = saved.docks.length < MAX_SAVED_DOCKS ? [{ id: 'save', label: 'Save this dock', hint: 'Save the dock as it is now: it asks for a name', command: cmd, args: {} }] : [];
      out.value = now; out.valueLabel = now ?? (saved.docks.length ? `${saved.docks.length} saved` : 'None saved');
    } else if (d.key === 'reset') {
      const any = Object.keys(dockOptionsDiff(o, s.skin)).length > 0;
      out.actions = [{ id: 'reset', label: d.label, hint: any ? d.hint : 'The dock is as it started.', command: cmd, args: {}, confirm: DOCK_RESET_CONFIRM, ...(any ? {} : { locked: 'The dock is as it started.' }) }];
      out.valueLabel = any ? 'Changed' : 'As it started';
    }
    return out;
  };
  return DOCK_OPTION_GROUPS.map((g) => ({ id: g.id, label: g.label, hint: g.hint, options: DOCK_OPTIONS.filter((d) => d.group === g.id).map(row) }));
}

/** The quick ones, as the dock's own menu takes them: the same groups, only the options marked quick. Pure. */
export function dockQuickOptions(s: DockOptionsState): DockOptionGroup[] {
  return dockOptionGroups(s).map((g) => ({ ...g, options: g.options.filter((x) => x.quick) })).filter((g) => g.options.length);
}

/* ================================================================== the running half */

export interface DockView {
  $axf: typeof DOCK_FRAME;
  /** the dock as dock-prefs@1 has it: what a page that draws from dock-prefs@1 reads */
  prefs: DockPrefs;
  /** everything the dock is told (dock-prefs@2): what he picked, else the skin's, else the defaults */
  options: DockOptions;
  /** the docks saved by name, and the one the dock is at now */
  saved: { names: string[]; current: string | null };
  /** the dock's own menu (a hold or right-click on it) */
  menu: ReturnType<typeof dockMenu>;
  /** each app's menu on the dock, by app id */
  items: Record<string, { label: string; address: string; items: DesktopMenuItem[] }>;
}

export interface DockPrefsRunning {
  readonly frame: typeof DOCK_FRAME;
  prefs(): Promise<DockPrefs>;
  options(): Promise<DockOptions>;
  state(): Promise<DockState>;
  view(): Promise<DockView>;
  /** every option with its value now, grouped (the Dock section); `dockQuickOptions` of the same state is the menu's */
  groups(): Promise<DockOptionGroup[]>;
  /** the dock as a page draws it now; `more` adds what only the page knows (it was brought back, less motion) */
  model(more?: Pick<DockModelInput, 'opened' | 'lessMotion' | 'pressed'>): Promise<DockModel>;
  dispose(): void;
}

/**
 * The dock's commands, kept in the shell's part of the store. `openSettings` opens Desktop settings (its Dock section
 * is where Dock settings are); `has` says which of the desktop's buttons this host draws; `skin` gives the skin's own
 * dock options (what the dock is when he has not picked); `live` gives the counts, progress and widgets of right now.
 */
export function createDockPrefs(o: {
  shell: AmberxShell;
  store?: ShellStoreSource;
  openSettings: () => Promise<unknown>;
  has?: () => Partial<Record<DockButton, boolean>>;
  skin?: () => unknown | Promise<unknown>;
  live?: () => DockLive | Promise<DockLive>;
}): DockPrefsRunning {
  const { shell } = o;
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  const store = (): ShellStore | null => (o.store ? o.store(SHELL_STORE_OWNER) ?? null : shell.db ? shell.db.store(SHELL_STORE_OWNER) : null);
  const unavailable = (e: unknown) => (e instanceof ShellError && e.code === 'not_available') || (e as { code?: unknown } | null)?.code === 'unavailable';
  const invalid = (message: string) => new ShellError('invalid', message);

  const read = async (doc: string): Promise<unknown> => {
    try { return (await store()?.value(doc, null)) ?? null; } catch (e) { if (!unavailable(e)) throw e; return null; }
  };
  const write = async (doc: string, row: unknown | null, what: string) => {
    const s = store();
    if (!s) throw new ShellError('not_available', `the store on axHub is not available here: ${what} cannot be saved`);
    if (row !== null) await s.set(doc, row);
    else if ((await s.value(doc, null)) !== null) await s.delete(doc);
  };
  const skin = async (): Promise<unknown> => { try { return (await o.skin?.()) ?? undefined; } catch { return undefined; } };
  const options = async (): Promise<DockOptions> => normalizeDockOptions(await read(DOCK_PREFS_DOC), await skin());
  const prefs = async (): Promise<DockPrefs> => dockPrefsOf(await options());
  const save = async (next: DockOptions) => write(DOCK_PREFS_DOC, dockOptionsRow(next, await skin()), 'the dock settings');
  const savedDocks = async () => normalizeSavedDocks(await read(DOCK_SAVED_DOC));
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
    const opts = await options();
    const saved = await savedDocks();
    return {
      $axf: DOCK_FRAME, prefs: st.prefs, options: opts, saved: { names: saved.docks.map((d) => d.name), current: currentSavedDock(saved, opts, await skin()) }, menu: dockMenu(st),
      items: Object.fromEntries(ws.dock.map((d) => [d.id, { label: d.label, address: dockItemMenuAddress(d.id), items: dockItemMenu(d, st.prefs) }])),
    };
  };
  const groups = async () => { const st = await state(); return dockOptionGroups({ options: await options(), skin: await skin(), has: st.has, pins: st.pins, saved: await savedDocks() }); };
  const model: DockPrefsRunning['model'] = async (more = {}) => {
    const ws = await shell.workspace();
    const opts = await options();
    const recent = opts.parts.find((p) => p.id === 'recent')?.on ? obj(await read(DOCK_RECENT_DOC)).apps : [];
    let live: DockLive = {};
    try { live = (await o.live?.()) ?? {}; } catch { /* nothing known right now: the dock still draws */ }
    return dockModel({
      options: opts, has: has(), pressed: { desktop: !ws.focused, ...(more.pressed ?? {}) }, dock: ws.dock,
      apps: shell.apps().map((a) => ({ id: a.id, label: a.label, ...(a.icon ? { icon: a.icon } : {}), ...(a.single ? { single: true } : {}) })),
      recent: Array.isArray(recent) ? recent.filter((x): x is string => typeof x === 'string') : [], live,
      fullScreen: ws.windows.some((w) => (w as { fullScreen?: boolean }).fullScreen === true && !w.minimized),
      ...(more.opened ? { opened: true } : {}), ...(more.lessMotion ? { lessMotion: true } : {}),
    });
  };
  const answer = async (message: string, more: Record<string, unknown> = {}) => ({ ...more, dock: await view(), message });
  /** Some options set at once, read back the way a saved row is, kept, and answered. */
  const put = async (patch: Partial<DockOptions>, message: string, more: Record<string, unknown> = {}) => {
    const was = await options();
    await save(normalizeDockOptions({ ...was, ...patch }, await skin()));
    return answer(message, more);
  };

  /** One of the choices from what was picked or said ("large", "make the dock icons big"). */
  const chosen = <T extends string>(key: keyof typeof DOCK_WORDS, list: readonly T[], args: Record<string, unknown>, aliases: Record<string, T> = {}): T => {
    const raw = args[key];
    if (typeof raw === 'string' && (list as readonly string[]).includes(raw)) return raw as T;
    const said = cleanPhrase(raw ?? args.words);
    const hit = list.find((v) => said === v || said.split(' ').includes(v) || cleanPhrase(words(key, v)[0]) === said)
      ?? Object.entries(aliases).find(([w]) => said.split(' ').includes(w) || said === w)?.[1];
    if (!hit) throw invalid(`It is one of: ${list.map((v) => words(key, v)[0]).join(', ')}.`);
    return hit;
  };
  /** The value of a choice from what was picked or said, by its id, its words or another word for it. */
  const pickOf = (d: DockOptionDef, args: Record<string, unknown>): string => {
    const raw = args[d.key] ?? args.value;
    const ids = Object.keys(d.words!);
    if (typeof raw === 'string' && ids.includes(raw)) return raw;
    const said = cleanPhrase(raw ?? args.words);
    const ws = said.split(' ');
    const plain = (v: string) => v.replace(/-/g, ' ');
    const hit = !said ? undefined : ids.find((v) => said === plain(v) || cleanPhrase(d.words![v]![0]) === said)
      ?? ids.find((v) => plain(v).split(' ').every((w) => ws.includes(w)))
      ?? Object.entries(d.aliases ?? {}).find(([w]) => ws.includes(w))?.[1]
      ?? ids.find((v) => cleanPhrase(d.words![v]![0]).includes(said));
    if (!hit) throw invalid(`${d.label} is one of: ${ids.map((v) => d.words![v]![0]).join(', ')}.`);
    return hit;
  };
  /** The number of a slider from what was set or said ("120", "bigger", "normal"). */
  const numberOf = (d: DockOptionDef, args: Record<string, unknown>, was: number, base: number | null): number | null => {
    const r = d.range!;
    const raw = args[d.key] ?? args.value;
    if (raw === null && d.key === 'iconSize') return null;
    const jump = Math.max(r.step, Math.round((r.max - r.min) / 10 / r.step) * r.step);
    let n: number;
    if (typeof raw === 'number') n = raw;
    else {
      const said = cleanPhrase(raw ?? args.words);
      const m = /\d+(?:\.\d+)?/.exec(said);
      if (m) n = Number(m[0]);
      else if (/\b(?:bigger|larger|more|taller|wider|higher|thicker|up)\b/.test(said)) n = was + jump;
      else if (/\b(?:smaller|less|fewer|shorter|narrower|lower|thinner|down)\b/.test(said)) n = was - jump;
      else if (/\b(?:normal|default|reset|skin|usual)\b/.test(said)) return base;
      else throw invalid(`${d.label} is a number from ${r.min} to ${r.max}${r.unit === '%' ? ' percent' : ''}, or say bigger, smaller or normal.`);
    }
    return barNumber(n, r, was);
  };
  const buttonArg = (args: Record<string, unknown>): DockButton | null => {
    const raw = typeof args.button === 'string' ? args.button : cleanPhrase(args.words ?? '').replace(/^the\s+/, '').replace(/\s+button$/, '');
    return (DOCK_BUTTONS.find((b) => b.id === raw || cleanPhrase(b.label) === raw)?.id) ?? null;
  };
  const setButton = async (id: DockButton, on: boolean) => {
    const next = withDockOptionButton(await options(), id, on);
    if (next.refused) throw invalid(next.refused);
    await save(next.options);
    return answer(on ? `${buttonOf(id).label} is on the dock.` : `${buttonOf(id).label} is off the dock.${id === 'settings' ? ' Settings still opens from a hold on the desktop, and by voice.' : ''}`, { button: id, on });
  };
  const move = async (args: Record<string, unknown>, to: 'first' | 'last' | 'earlier' | 'later') => {
    const b = buttonArg(args);
    if (b) return put({ buttons: moveDockButton(await prefs(), b, to).buttons }, `${buttonOf(b).label} moved ${to === 'first' ? 'to the front' : to === 'last' ? 'to the end' : to}.`, { button: b, to });
    const app = findApp(shell.apps(), args.app ?? args.words);
    if (!app) throw new ShellError('not_available', `Nothing on the dock is called "${String(args.app ?? args.button ?? args.words ?? '')}". It is one of the buttons (${DOCK_BUTTONS.map((x) => x.label).join(', ')}) or a pinned app.`);
    const ws = await shell.workspace();
    if (!ws.dock.some((d) => d.id === app.id && d.pinned)) throw invalid(`${app.label} is not pinned: only a pinned app has its own place on the dock. Pin it first.`);
    const r = await shell.run('amberx.pin.move', { app: app.id, to });
    if (!r.ok) throw new ShellError(r.code, r.message);
    return answer(`${app.label} moved ${to === 'first' ? 'to the front' : to === 'last' ? 'to the end' : to} of the apps.`, { app: app.id, to });
  };
  const OFF = /\b(?:turn off|switch off|off|stop|no|dont|do not|disallow|disable|never|hide|remove)\b/;
  const onOff = (args: Record<string, unknown>, was: boolean) => {
    if (typeof args.on === 'boolean') return args.on;
    const w = cleanPhrase(args.on ?? args.words);
    if (!w) return !was;
    return !/^(?:turn off|switch off|off|stop|no|dont|do not|disallow|disable|never)\b/.test(w);
  };
  /** One of an on-or-off list from its id or its words, and whether it goes on ("lately used on", "clock off"; no word = the other way). */
  const listed = <T extends string>(arg: string, list: ReadonlyArray<{ id: T; on: boolean }>, w: Readonly<Record<T, readonly [string, string]>>, args: Record<string, unknown>): { id: T; on: boolean } => {
    const said = cleanPhrase(args[arg] ?? args.words);
    const hit = list.find((x) => x.id === args[arg]) ?? list.find((x) => said.includes(cleanPhrase(w[x.id][0])) || said.split(' ').includes(x.id));
    if (!hit) throw invalid(`It is one of: ${list.map((x) => w[x.id][0]).join(', ')}.`);
    const rest = said.replace(cleanPhrase(w[hit.id][0]), ' ');
    return { id: hit.id, on: typeof args.on === 'boolean' ? args.on : OFF.test(rest) ? false : /\b(?:on|show|add)\b/.test(rest) ? true : !hit.on };
  };
  const showSaid = (show: DockHide, place: DockPlace): string => (show === 'auto' ? `The dock hides by itself. Move the pointer or a finger to the ${place} edge to bring it back.` : show === 'always' ? 'The dock is always there.'
    : show === 'full-screen' ? `The dock hides while a window is full screen. Move the pointer or a finger to the ${place} edge to bring it back.` : 'The dock is collapsed to a small tab. Press the tab, swipe up, or say "open the dock".');
  const setShow = async (show: DockHide) => {
    const was = await options();
    return put({ show, ...(show === 'collapsed' && was.show !== 'collapsed' ? { showWas: was.show } : {}) }, showSaid(show, was.place), { show });
  };
  /** A name as it was typed, or as it was said (what is said comes in small letters: it gets its capital back). */
  const nameOf = (args: Record<string, unknown>): string => {
    if (typeof args.name === 'string') return cleanName(args.name);
    const said = cleanName(args.words).replace(/^(?:called|named)\s+/i, '');
    return said ? `${said[0]!.toUpperCase()}${said.slice(1)}` : '';
  };
  const folderOf = (opts: DockOptions, v: unknown): DockFolder | null => {
    const said = cleanPhrase(v).replace(/^the\s+/, '').replace(/\s+folder$/, '');
    return opts.folders.find((f) => f.id === v || f.id === slug(said) || f.label.toLowerCase() === said) ?? null;
  };
  const noFolder = (opts: DockOptions, v: unknown) => invalid(opts.folders.length ? `No folder on the dock is called "${String(v ?? '')}". The folders are ${opts.folders.map((f) => f.label).join(', ')}.` : 'There is no folder on the dock yet. Say "make a dock folder" and its name.');

  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:${fn}`;
  const optionSpec = (d: DockOptionDef): ShellCommandSpec => ({
    id: d.commands[0]!, label: d.does, group: 'Dock', address: at(dashed(d.commands[0]!)), phrases: [...d.phrases],
    takes: d.kind === 'choice' ? `${d.key}: ${Object.keys(d.words!).join(' | ')}` : d.kind === 'switch' ? 'on: true | false' : `${d.key}: ${d.range!.min} to ${d.range!.max}`,
    run: async (args) => {
      const was = await options();
      const base = dockOptionBase(await skin()) as unknown as Record<string, unknown>;
      const now = (was as unknown as Record<string, unknown>)[d.key];
      const value = d.kind === 'choice' ? pickOf(d, args) : d.kind === 'switch' ? onOff(args, now === true)
        : numberOf(d, args, d.key === 'iconSize' ? barSize({ quick: was.size, icon: was.iconSize }).icon : (now as number), base[d.key] as number | null);
      const next = withDockOption(was, d.key, value);
      if (next.refused) throw invalid(next.refused);
      await save(next.options);
      const idle = d.when && !d.when.is.includes(String(next.options[d.when.key])) ? ` ${d.when.why}` : '';
      return answer(`${d.label}: ${say(d, value).toLowerCase()}.${idle}`, { [d.key]: value });
    },
  });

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
        // a number is the slider's: "dock icons 120"
        if (typeof args.size !== 'string' && /\d/.test(cleanPhrase(args.words))) return optionSpec(optionDef('iconSize')).run(args, undefined as never);
        const size = chosen('size', DOCK_SIZES, args, { big: 'large', bigger: 'large', huge: 'large', little: 'small', smaller: 'small', tiny: 'small', normal: 'medium', regular: 'medium', middle: 'medium' });
        // a quick size is the size: the slider lets go
        return put({ size, iconSize: null }, `The dock's icons are ${words('size', size)[0].toLowerCase()}.`, { size });
      },
    },
    {
      id: C.spacing, label: 'Pick the room between the dock\'s icons', group: 'Dock', address: at('dock-spacing'),
      phrases: ['dock spacing *', 'make the dock spacing *', 'space the dock icons *'],
      run: async (args) => {
        const spacing = chosen('spacing', DOCK_SPACINGS, args, { close: 'tight', closer: 'tight', small: 'tight', wide: 'roomy', wider: 'roomy', more: 'roomy', loose: 'roomy', medium: 'normal', regular: 'normal' });
        return put({ spacing }, `The dock's spacing is ${words('spacing', spacing)[0].toLowerCase()}.`, { spacing });
      },
    },
    {
      id: C.show, label: 'Keep the dock there, let it hide, or collapse it', group: 'Dock', address: at('dock-show'),
      phrases: ['set the dock to *', 'dock shows *'],
      run: async (args) => {
        const said = cleanPhrase(args.show ?? args.words);
        if (args.show === 'full-screen' || /full ?screen/.test(said)) return setShow('full-screen');
        if (args.show === 'collapsed' || /\b(?:collapsed?|tab)\b/.test(said)) return setShow('collapsed');
        return setShow(chosen('show', DOCK_SHOWS, args, { hide: 'auto', hides: 'auto', hiding: 'auto', itself: 'auto', automatically: 'auto', always: 'always', keep: 'always', stay: 'always', there: 'always' }));
      },
    },
    {
      id: C.hide, label: 'Let the dock hide by itself', group: 'Dock', address: at('dock-hide'),
      phrases: ['hide the dock', 'hide the dock by itself', 'auto hide the dock', 'let the dock hide', 'make the dock hide by itself'],
      run: async () => setShow('auto'),
    },
    {
      id: C.keep, label: 'Keep the dock there all the time', group: 'Dock', address: at('dock-keep'),
      phrases: ['always show the dock', 'keep the dock', 'keep the dock there', 'keep the dock on screen', 'stop hiding the dock'],
      run: async () => setShow('always'),
    },
    {
      id: 'dock.collapse', label: 'Collapse the dock to a small tab', group: 'Dock', address: at('dock-collapse'),
      phrases: ['collapse the dock', 'put the dock away', 'tuck the dock away', 'minimize the dock'],
      run: async () => setShow('collapsed'),
    },
    {
      id: 'dock.expand', label: 'Open the dock from its tab', group: 'Dock', address: at('dock-expand'),
      phrases: ['open the dock', 'expand the dock', 'bring the dock back', 'show the dock', 'uncollapse the dock'],
      run: async () => {
        const was = await options();
        if (was.show !== 'collapsed') return answer(was.show === 'always' ? 'The dock is open: it is always there.' : `The dock is not collapsed. ${showSaid(was.show, was.place)}`, { show: was.show });
        return setShow(was.showWas);
      },
    },
    {
      id: C.motion, label: 'Pick how much the dock moves', group: 'Dock', address: at('dock-motion'),
      phrases: ['dock animations *', 'turn dock animations *', 'set dock animations to *', 'dock motion *'],
      run: async (args) => {
        const motion = chosen('motion', DOCK_MOTIONS, args, { none: 'off', no: 'off', less: 'light', some: 'light', little: 'light', on: 'full', all: 'full', more: 'full' });
        return put({ motion }, motion === 'off' ? 'The dock does not move.' : `The dock's animations are ${motion}.`, { motion });
      },
    },
    {
      id: C.button, label: 'Show or take off one of the desktop\'s buttons on the dock', group: 'Dock', address: at('dock-button'),
      phrases: ['dock button *'],
      run: async (args) => {
        const b = buttonArg(args);
        if (!b) throw invalid(`The dock's buttons are ${DOCK_BUTTONS.map((x) => x.label).join(', ')}.`);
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
        throw invalid(`The dock's buttons are ${DOCK_BUTTONS.map((x) => x.label).join(', ')}.`);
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
        throw invalid(`The dock's buttons are ${DOCK_BUTTONS.map((x) => x.label).join(', ')}.`);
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
        return put({ side }, side === 'start' ? 'The desktop\'s buttons come first on the dock.' : 'The desktop\'s buttons come last on the dock.', { side });
      },
    },
    {
      id: C.multi, label: 'Allow an app to be open in more than one window, or not', group: 'Dock', address: at('dock-multi'),
      phrases: ['* more than one window', '* same window more than once', '* the same window more than once', '* windows more than once'],
      run: async (args) => {
        const on = onOff(args, (await options()).multi);
        return put({ multi: on }, on ? 'An app can be open in more than one window now: hold its icon on the dock and pick New window, or say "new <app> window".' : 'One window per app. Windows already open stay open until they are closed.', { multi: on });
      },
    },
    /* every plain option that came with dock-prefs@2: one command each, from the one list */
    ...SCALARS.filter((d) => !(Object.values(C) as string[]).includes(d.commands[0]!)).map(optionSpec),
    /* what is in it: the parts, the widgets, the folders */
    {
      id: 'dock.part', label: optionDef('parts').does, group: 'Dock', address: at('dock-part'), phrases: [...optionDef('parts').phrases], takes: `part: ${DOCK_PARTS.join(' | ')}; on: true | false`,
      run: async (args) => {
        const was = await options();
        const hit = listed('part', was.parts, DOCK_PART_WORDS, args);
        const label = DOCK_PART_WORDS[hit.id][0];
        return put({ parts: was.parts.map((p) => (p.id === hit.id ? hit : p)) }, hit.on ? `${label} apps are on the dock.` : `${label} apps are off the dock.${hit.id === 'pinned' && was.parts.find((p) => p.id === 'open')?.on ? ' A pinned app that is open still shows, with the open ones.' : ''}`, { part: hit.id, on: hit.on });
      },
    },
    {
      id: 'dock.part.move', label: 'Move a part of the dock earlier or later', group: 'Dock', address: at('dock-part-move'), phrases: ['move the dock part *', 'move dock part *'], takes: `part: ${DOCK_PARTS.join(' | ')}; to: first | last | earlier | later`,
      run: async (args) => {
        const was = await options();
        const said = cleanPhrase(args.words);
        const hit = listed('part', was.parts, DOCK_PART_WORDS, { ...args, on: true });
        const to = (['first', 'last', 'earlier', 'later'] as const).find((t) => args.to === t || said.split(' ').includes(t)) ?? (/\b(?:front|start)\b/.test(said) ? 'first' : /\bend\b/.test(said) ? 'last' : null);
        if (!to) throw invalid('Say where: first, last, earlier or later.');
        return put({ parts: moveInList(was.parts, hit.id, to) }, `${DOCK_PART_WORDS[hit.id][0]} moved ${to === 'first' ? 'to the front' : to === 'last' ? 'to the end' : to} among the dock's parts.`, { part: hit.id, to });
      },
    },
    {
      id: 'dock.widget', label: optionDef('widgets').does, group: 'Dock', address: at('dock-widget'), phrases: [...optionDef('widgets').phrases], takes: `widget: ${DOCK_WIDGETS.join(' | ')}; on: true | false`,
      run: async (args) => {
        const was = await options();
        const hit = listed('widget', was.widgets, DOCK_WIDGET_WORDS, args);
        return put({ widgets: was.widgets.map((w) => (w.id === hit.id ? hit : w)) }, `${DOCK_WIDGET_WORDS[hit.id][0]} is ${hit.on ? 'on' : 'off'} the dock.`, { widget: hit.id, on: hit.on });
      },
    },
    {
      id: 'dock.folder', label: optionDef('folders').does, group: 'Dock', address: at('dock-folder'), phrases: [...optionDef('folders').phrases], takes: 'name: what the folder is called',
      run: async (args) => {
        const was = await options();
        const name = nameOf(args);
        if (!name || !slug(name)) throw invalid('Give the folder a name: "make a dock folder Work".');
        if (was.folders.some((f) => f.id === slug(name))) throw invalid(`There is a folder called ${name} on the dock already.`);
        if (was.folders.length >= MAX_DOCK_FOLDERS) throw invalid(`The dock has ${MAX_DOCK_FOLDERS} folders, the most it can have. Remove one first.`);
        const folders = [...was.folders, { id: slug(name), label: name, apps: [] }];
        return put({ folders, parts: was.parts.map((p) => (p.id === 'folders' ? { ...p, on: true } : p)) }, `The folder ${name} is on the dock. Say "put <app> in the dock folder ${name}" or pick it from an app's menu.`, { folder: slug(name) });
      },
    },
    {
      id: 'dock.folder.remove', label: 'Remove a folder from the dock', group: 'Dock', effect: 'remove', address: at('dock-folder-remove'), phrases: ['remove the dock folder *', 'delete the dock folder *'], takes: 'folder: its name',
      run: async (args) => {
        const was = await options();
        const f = folderOf(was, args.folder ?? args.words);
        if (!f) throw noFolder(was, args.folder ?? args.words);
        return put({ folders: was.folders.filter((x) => x.id !== f.id) }, `The folder ${f.label} is gone. ${f.apps.length ? 'Its apps are back on the dock.' : 'It was empty.'}`, { folder: f.id });
      },
    },
    {
      id: 'dock.folder.put', label: 'Put an app in a folder on the dock', group: 'Dock', address: at('dock-folder-put'), phrases: ['put * in the dock folder', 'dock folder put *', 'add * to the dock folder'], takes: 'app; folder: its name (not needed when there is one folder)',
      run: async (args) => {
        const was = await options();
        const said = /^(.+?) (?:in|into|to) (.+)$/.exec(cleanPhrase(args.words));
        const app = findApp(shell.apps(), args.app ?? said?.[1] ?? args.words);
        if (!app) throw new ShellError('not_available', `No app is called "${String(args.app ?? said?.[1] ?? args.words ?? '')}".`);
        const named = args.folder ?? said?.[2];
        const f = named !== undefined ? folderOf(was, named) : was.folders.length === 1 ? was.folders[0]! : null;
        if (!f) throw named !== undefined || !was.folders.length ? noFolder(was, named) : invalid(`Which folder? Say "dock folder put ${app.label} in" and one of: ${was.folders.map((x) => x.label).join(', ')}.`);
        const folders = was.folders.map((x) => ({ ...x, apps: x.id === f.id ? [...x.apps.filter((a) => a !== app.id), app.id] : x.apps.filter((a) => a !== app.id) }));
        return put({ folders }, `${app.label} is in the folder ${f.label}.`, { app: app.id, folder: f.id });
      },
    },
    {
      id: 'dock.folder.take', label: 'Take an app out of its folder on the dock', group: 'Dock', address: at('dock-folder-take'), phrases: ['take * out of the dock folder', 'take * out of its dock folder'], takes: 'app',
      run: async (args) => {
        const was = await options();
        const app = findApp(shell.apps(), args.app ?? args.words);
        const f = app ? was.folders.find((x) => x.apps.includes(app.id)) : null;
        if (!app || !f) throw invalid(app ? `${app.label} is not in a folder on the dock.` : `No app is called "${String(args.app ?? args.words ?? '')}".`);
        return put({ folders: was.folders.map((x) => ({ ...x, apps: x.apps.filter((a) => a !== app.id) })) }, `${app.label} is out of the folder ${f.label}.`, { app: app.id, folder: f.id });
      },
    },
    {
      id: 'dock.color', label: optionDef('colors').does, group: 'Dock', address: at('dock-color'), phrases: [...optionDef('colors').phrases], takes: `app; color: ${DOCK_TONES.join(' | ')} | skin`,
      run: async (args) => {
        const was = await options();
        const said = cleanPhrase(args.words).split(' ');
        const color = typeof args.color === 'string' ? args.color : said.at(-1) ?? '';
        const app = findApp(shell.apps(), args.app ?? said.slice(0, -1).join(' '));
        if (!app) throw new ShellError('not_available', `No app is called "${String(args.app ?? said.slice(0, -1).join(' '))}". Say the app, then the color.`);
        const colors = { ...was.colors };
        if (['skin', 'none', 'off', 'default'].includes(color)) delete colors[app.id];
        else if ((DOCK_TONES as readonly string[]).includes(color)) colors[app.id] = color as DockTone;
        else throw invalid(`The colors are the look's own: ${DOCK_TONES.join(', ')}, or skin for the skin's.`);
        const mine = was.look === 'own' ? '' : ' It shows when Look is My own.';
        return put({ colors }, colors[app.id] ? `${app.label} is ${color} on the dock.${mine}` : `${app.label} has the skin's color on the dock.`, { app: app.id, color: colors[app.id] ?? null });
      },
    },
    /* docks saved by name, and the one button back */
    {
      id: 'dock.save', label: optionDef('saved').does, group: 'Dock', address: at('dock-save'), phrases: [...optionDef('saved').phrases], takes: 'name',
      run: async (args) => {
        const r = saveDockAs(await savedDocks(), nameOf(args), await options(), await skin());
        if (r.refused) throw invalid(r.refused);
        await write(DOCK_SAVED_DOC, r.saved, 'the saved docks');
        return answer(r.again ? `The dock ${r.name} is saved again, as the dock is now.` : `The dock is saved as ${r.name}. Say "use the ${r.name} dock" to switch to it.`, { name: r.name });
      },
    },
    {
      id: 'dock.use', label: 'Switch to a dock saved by name', group: 'Dock', address: at('dock-use'), phrases: ['use the * dock', 'switch to the * dock', 'switch the dock to *', 'use dock *'], takes: 'name',
      run: async (args) => {
        const saved = await savedDocks();
        const d = findSavedDock(saved, args.name ?? args.words);
        if (!d) throw invalid(saved.docks.length ? `No saved dock is called "${String(args.name ?? args.words ?? '')}". The saved docks are ${saved.docks.map((x) => x.name).join(', ')}.` : 'No dock is saved yet. Say "save the dock as" and a name.');
        await save(normalizeDockOptions(d.row, await skin()));
        return answer(`The dock is ${d.name}. What is pinned stays.`, { name: d.name });
      },
    },
    {
      id: 'dock.forget', label: 'Forget a dock saved by name', group: 'Dock', effect: 'remove', address: at('dock-forget'), phrases: ['forget the * dock', 'forget dock *', 'delete the saved dock *'], takes: 'name',
      run: async (args) => {
        const saved = await savedDocks();
        const d = findSavedDock(saved, args.name ?? args.words);
        if (!d) throw invalid(saved.docks.length ? `No saved dock is called "${String(args.name ?? args.words ?? '')}". The saved docks are ${saved.docks.map((x) => x.name).join(', ')}.` : 'No dock is saved.');
        const docks = saved.docks.filter((x) => x !== d);
        await write(DOCK_SAVED_DOC, docks.length ? { $axf: DOCK_SAVED_FRAME, docks } : null, 'the saved docks');
        return answer(`The saved dock ${d.name} is forgotten. The dock itself stays as it is.`, { name: d.name });
      },
    },
    {
      id: C.reset, label: 'Put the dock back as it was', group: 'Dock', address: at('dock-reset'),
      phrases: ['put the dock back', 'reset the dock', 'put the dock back as it was', 'reset the dock settings', 'dock back to how it started'],
      run: async () => { await write(DOCK_PREFS_DOC, null, 'the dock settings'); return answer('The dock is back as it started. What is pinned stays.'); },
    },
  ];
  const extended = shell.extend(specs);
  if (!extended.ok) throw new ShellError(extended.code, `the dock could not add its commands: ${extended.message}`);

  /* the apps used lately: kept only while the Lately used part is on, newest first */
  const KEPT_RECENT = MAX_DOCK_RECENT * 2;
  const stop = shell.ran(async (ran) => {
    if (ran !== 'amberx.open' && ran !== 'amberx.window.new') return;
    const app = shell.state().app;
    if (!app || !(await options()).parts.find((p) => p.id === 'recent')?.on) return;
    const was = obj(await read(DOCK_RECENT_DOC)).apps;
    const list = Array.isArray(was) ? was.filter((x): x is string => typeof x === 'string') : [];
    if (list[0] === app) return;
    await write(DOCK_RECENT_DOC, { $axf: DOCK_RECENT_FRAME, apps: [app, ...list.filter((x) => x !== app)].slice(0, KEPT_RECENT) }, 'the apps used lately');
  });

  return Object.freeze({ frame: DOCK_FRAME, prefs, options, state, view, groups, model, dispose: () => { stop(); } });
}
