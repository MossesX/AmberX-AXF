/**
 * desktop-settings@1: the desktop's own settings page, and the top of the Settings place (Brett, Dec 26 2026).
 *
 * Brett (voice): "I like when I open the settings on the desktop, I like how it lists all the apps. … I just want to
 * put another one at the top that says desktop settings." Then: "put appearance up at the top with its own divider.
 * … It's just appearance by itself. So appearance isn't showing any of the apps or plugins things."
 *
 *   the place's top     the Settings place (settings-page@1 `place()`) starts with two things, whatever the order of
 *                       the rest: Appearance in a box of its own (`appearance()`: the skin, and light, dark or follow
 *                       the device, for the whole desktop; nothing of any app or plugin, and the only place the look
 *                       is set: no app's or plugin's page on the desktop has an Appearance section), then a Desktop settings row
 *                       like the others (`row()`). A search of the place hides them like any row (`matches`).
 *   the page            the desktop has a settings page like every app, made from a settings list
 *                       (`DESKTOP_SETTINGS_LIST`) and drawn by the framework's settings page: the level toolbar,
 *                       sections, search, what differs from its default, reset of one or all. It only holds what the
 *                       desktop can really do, through the desktop's own commands (amberx-desktop@1):
 *                         Desktop   which icons show (`amberx.tile.show` / `hide`), their order (`tile.first` /
 *                                   `tile.last`), the whole desktop back as it was (`tiles.reset`)
 *                         Dock      Dock settings (desktop-dock@1, `desktop-dock.ts`): icon size, the desktop's
 *                                   buttons and their end, the order of everything on it, spacing, always there or
 *                                   hides by itself, animations, the same window more than once; what is pinned
 *                                   (`amberx.pin` / `unpin`); the dock back as it was
 *                         Windows   how a window opens, where the desktop has a choice: a plugin on its own opens
 *                                   in its own window, a tab or a dialog (`amberx.settings.opens`)
 *                       Appearance is not repeated there: it is at the top of the place.
 *   a dialog            the page shows in a dialog over whatever is open, never in a window of its own; a port fills
 *                       the screen with it on a phone. Which page is open and what is typed in its search is the
 *                       running shell's (`open`, `find`).
 *
 * Everything is a command of the shell (`amberx.desktop.settings*`, `amberx.appearance*`), so it works by a tap, by
 * voice ("desktop settings", "appearance"), REST and MCP. What is saved is saved on axHub only, in the shell's own
 * part of the store, which is the signed-in person's own: the arrangement, the pins and the skin are already there,
 * and the level the page is at is one more row (`DESKTOP_SETTINGS_DOC`). A user sees and changes their own desktop.
 *
 * The desktop's menu (Brett, Dec 26 2026: "There's no context menu on the desktop."): a right-click, a hold, the menu
 * key on an empty spot of the desktop opens `desktopMenu()`: Appearance (the skin, and light, dark or follow the
 * device, picked in its submenu), Desktop settings, All settings, Show a hidden icon (only when one is hidden), Put the
 * desktop back as it was (only when it differs, asked first), Fit the windows to the screen (only while a window is
 * on screen), Tips (desktop-tips@1). Each item is a command the desktop already has, so by voice it is that command's own phrase.
 *
 * The page is the mapped asset of the default settings interface (`settings-page:amberx.app-settings`); its sections
 * are parts of it. Pure: no DOM, no React, no file system. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { DESKTOP_ADDRESS, DESKTOP_SCREEN } from './amberx-desktop';
import { APP_SETTINGS_ASSET, APP_SETTINGS_FRAME, settingsPart, type SettingsAction, type SettingsItem, type SettingsOption, type SettingsSection } from './amberx-settings';
import { SHELL_STORE_OWNER, ShellError, type AmberxShell, type ShellCommandSpec, type ShellStore, type ShellStoreSource } from './amberx-shell';
import type { SettingsLevel } from './engines/settingsui';
import { OPENS_IN, type OpensIn } from './settings-list';
import { createDockPrefs, dockResetItem, dockSettings, type DockState, type DockView } from './desktop-dock';
import { createDeskLeave, leaveMenuItem, leaveSettings, type DeskLeavePrefs, type DeskLeaveView } from './desktop-leave';
import { createDeskWidgets, widgetsMenuItem, widgetsSettings, type DeskWidgetListed, type DeskWidgetsView, type DesktopWidget } from './desktop-widgets';
import { createDeskTips, tipsMenuItem, tipsSettings, type DeskTip, type DeskTipsView, type TipPerson, type TipsPolicy, type TipsSettingsState } from './desktop-tips';
import { DESK_ICON_SIZES, DESK_LOOK_COMMANDS, DESK_LOOK_WORDS, createDeskLook, iconLookSettings, type DeskLook, wallpaperSettings, windowLookSettings, type DeskLookAt, type DeskLookState, type DeskLookView } from './desktop-look';

export const DESKTOP_SETTINGS_FRAME = 'desktop-settings@1';
/** The desktop's id where a settings page is named by its owner (the shell's own screen). */
export const DESKTOP_SETTINGS_OWNER = DESKTOP_SCREEN;
/** console-control@1 addresses: the page (a dialog on the desktop), a setting on it, a button of it. */
export const DESKTOP_SETTINGS_ADDRESS = `${DESKTOP_ADDRESS}/dialog:desktop-settings`;
export const desktopSettingAddress = (key: string) => `${DESKTOP_SETTINGS_ADDRESS}/setting:${key}`;
export const desktopSettingsButton = (button: string) => `${DESKTOP_SETTINGS_ADDRESS}/button:${button}`;
/** The Appearance box at the top of the Settings place, and its two settings. */
export const APPEARANCE_ADDRESS = `${DESKTOP_ADDRESS}/tab:screen=settings/part:appearance`;
/** Where the level the page is at is kept, relative to the shell's own part of the store (one row on axHub). */
export const DESKTOP_SETTINGS_DOC = 'desktop-settings.json';
/** The shell's commands for the desktop's settings (registered as `amberx.<id>`). */
export const DESKTOP_SETTINGS_COMMANDS = Object.freeze({
  open: 'desktop.settings', close: 'desktop.settings.close', find: 'desktop.settings.find', changed: 'desktop.settings.changed',
  level: 'desktop.settings.level', levelBar: 'desktop.settings.levelbar',
  appearance: 'appearance', skin: 'appearance.skin', side: 'appearance.side',
} as const);
/** The skin command the Appearance box runs (amberx-skin-preview@1), and the sides it offers, in its order. */
const SKIN_RUNS = Object.freeze({ use: 'amberx.skins.use', reset: 'amberx.skins.reset', side: 'amberx.skins.side' });
export const APPEARANCE_SIDES: ReadonlyArray<{ id: 'light' | 'dark' | 'system'; label: string; hint: string }> = Object.freeze([
  { id: 'light', label: 'Light', hint: 'The light side of the skin, whatever the device is in' },
  { id: 'dark', label: 'Dark', hint: 'The dark side of the skin, whatever the device is in' },
  { id: 'system', label: 'Follow the device', hint: 'Light or dark, whichever the device is in' },
]);
/** The skin option that means "no pick": the skin axHub names. */
export const APPEARANCE_DEFAULT = 'default';

/**
 * The desktop's settings list (settings-list@1 entries): what the page holds. An entry `each` is one setting per
 * icon the desktop has (`tile`), per open-able plugin on its own (`standalone`), or a single one (none).
 */
export interface DesktopListed { key: string; label: string; hint: string; level: SettingsLevel; section: 'desktop' | 'dock' | 'windows'; each?: 'tile' | 'standalone' }
export const DESKTOP_SETTINGS_SECTIONS = Object.freeze({
  desktop: { id: 'desktop', label: 'Desktop' },
  dock: { id: 'dock', label: 'Dock' },
  windows: { id: 'windows', label: 'Windows' },
  wallpaper: { id: 'wallpaper', label: 'Wallpaper' },
  widgets: { id: 'widgets', label: 'Widgets' },
} as const);
export const DESKTOP_SETTINGS_LIST: readonly DesktopListed[] = Object.freeze([
  { key: 'icon', label: 'Show on the desktop', hint: 'Its icon is on the desktop.', level: 'simple', section: 'desktop', each: 'tile' },
  { key: 'order', label: 'Order of the icons', hint: 'Move an icon to the front or to the end.', level: 'basic', section: 'desktop' },
  { key: 'reset', label: 'Put the desktop back as it was', hint: 'Every icon shows again, in A to Z order.', level: 'simple', section: 'desktop' },
  { key: 'levelBar', label: 'Level toolbar', hint: 'Simple, Basic, Developer and Administrator at the top of this page.', level: 'developer', section: 'desktop' },
  { key: 'pin', label: 'Pinned in the dock', hint: 'It stays in the dock when it is closed.', level: 'simple', section: 'dock', each: 'tile' },
  { key: 'opens', label: 'Where it opens', hint: 'Its own window, a tab, or a dialog.', level: 'basic', section: 'windows', each: 'standalone' },
] as const);

/* ================================================================== what the page and the box are made from */

/** An icon the desktop can have (shown or hidden), as the desktop model has it, in its order. */
export interface DeskTile { id: string; label: string; shown: boolean; /** on by itself (an app's; a plugin's whose manifest says so) */ byDefault: boolean; pinned: boolean }
/** A plugin on its own that may pick how its window opens. */
export interface DeskOpens { id: string; label: string; now: OpensIn; choices: OpensIn[]; byDefault: OpensIn }
export interface DeskState {
  tiles: DeskTile[]; opens: DeskOpens[]; level: SettingsLevel; levelBar: boolean;
  /** the dock's settings (none = the section holds only the pins, as before) */
  dock?: DockState;
  /** how the windows, icons and wallpaper look (desktop-look@1; none = no Wallpaper section and no window or icon sizes) */
  look?: DeskLookState;
  /** whether a triple tap leaves the desktop (desktop-leave@1; none = no such setting) */
  leave?: DeskLeavePrefs;
  /** tips when the desktop opens (desktop-tips@1; none = no such setting): the person's switch, and for the owner Tips for users */
  tips?: TipsSettingsState;
  /** the widgets there are for this desktop (desktop-widgets@1; none or empty = no Widgets section) */
  widgets?: DeskWidgetListed[];
}

/** The skins the box offers and the one in force (amberx-skin-preview@1's `skins()` and `view().inForce`). */
export interface DeskSkins {
  skins(): Array<{ id: string; name: string; caption: string }>;
  view(): Promise<{ inForce: { id: string; name: string; picked: boolean; mode: 'light' | 'dark' | 'system' } }>;
}

export interface PlaceAppearance {
  id: 'appearance';
  label: string;
  hint: string;
  address: string;
  /** the skin (one compact dropdown, Default first) and the side: light, dark or follow the device */
  skin: SettingsItem;
  side: SettingsItem;
  /** set when no look can be picked here, with why */
  locked?: string;
  /** More skins: opens the Skin Manager (amberx-skin-library@1) where every skin is seen, tried on and copied; none = it is not on this desktop */
  more?: SettingsAction;
}

export interface DesktopSettingsScreen {
  $axf: typeof APP_SETTINGS_FRAME;
  frame: typeof DESKTOP_SETTINGS_FRAME;
  app: typeof DESKTOP_SETTINGS_OWNER;
  label: string; address: string; asset: string; open: true;
  level: SettingsLevel; levelBar: boolean; levels: SettingsOption[];
  sections: SettingsSection[];
  close: SettingsAction;
  skin: null; mode: null;
  owner: { id: string; label: string; kind: 'app' };
  placement: 'window';
  menu: [];
}

const command = (id: string) => `amberx.${id}`;
const dashed = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '-');
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const spec = (key: string) => DESKTOP_SETTINGS_LIST.find((x) => x.key === key)!;
const C = DESKTOP_SETTINGS_COMMANDS;

/** Whether something of the place matches what was typed in its search (its name and hint). Pure. */
export function matches(thing: { label: string; hint?: string; words?: string }, text: string): boolean {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [thing.label, thing.hint ?? '', thing.words ?? ''].join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** The Appearance box as a port draws it. Pure. `skins` null = this host has no skins to pick from. */
/** The Skin Manager's More skins press (the plugin `skins` on the desktop). */
export const MORE_SKINS: SettingsAction = Object.freeze({
  id: 'more-skins', label: 'More skins…', hint: 'Every skin as a picture: try one on, keep it, make a copy and change it', command: 'amberx.open', args: Object.freeze({ app: 'skins' }) as Record<string, unknown>,
  address: `${APPEARANCE_ADDRESS}/button:more-skins`,
});

export function appearanceBox(skins: { list: Array<{ id: string; name: string; caption: string; group?: string }>; inForce: { id: string; name: string; picked: boolean; mode: 'light' | 'dark' | 'system' } } | null, o: { more?: boolean } = {}): PlaceAppearance {
  const address = APPEARANCE_ADDRESS;
  const list = skins?.list ?? [];
  const force = skins?.inForce ?? { id: '', name: '', picked: false, mode: 'system' as const };
  // a pick of a skin that is not one of the presets is the default skin pinned to a side: Default is what is picked
  const picked = force.picked && list.some((s) => s.id === force.id) ? force.id : APPEARANCE_DEFAULT;
  const part = (k: string) => settingsPart('appearance', k);
  const skin: SettingsItem = {
    key: 'desktop.skin', label: 'Skin', hint: picked === APPEARANCE_DEFAULT ? `Default: ${force.name || 'the skin axHub names'}. The desktop and everything on it wear it.` : 'The desktop and everything on it wear it.',
    kind: 'select', level: 'simple', shown: true, value: picked, address: `${address}/setting:skin`, part: part('skin'),
    options: [
      { id: APPEARANCE_DEFAULT, label: force.name && picked === APPEARANCE_DEFAULT ? `Default (${force.name})` : 'Default', hint: 'The skin axHub names', on: picked === APPEARANCE_DEFAULT, command: command(C.skin), args: { skin: APPEARANCE_DEFAULT }, address: `${address}/button:skin-${APPEARANCE_DEFAULT}` },
      ...list.map((s) => ({ id: s.id, label: s.name, ...(s.caption ? { hint: s.caption } : {}), ...(s.group ? { group: s.group } : {}), on: s.id === picked, command: command(C.skin), args: { skin: s.id }, address: `${address}/button:skin-${dashed(s.id)}` })),
    ],
  };
  const side: SettingsItem = {
    key: 'desktop.side', label: 'Light or dark', hint: APPEARANCE_SIDES.find((m) => m.id === force.mode)?.hint ?? '',
    kind: 'segmented', level: 'simple', shown: true, value: force.mode, address: `${address}/setting:side`, part: part('mode'),
    options: APPEARANCE_SIDES.map((m) => ({ id: m.id, label: m.label, hint: m.hint, on: m.id === force.mode, command: command(C.side), args: { side: m.id }, address: `${address}/button:side-${m.id}` })),
  };
  const locked = !skins || !list.length ? 'This desktop has no skins to pick from: it wears the look axHub names.' : undefined;
  return {
    id: 'appearance', label: 'Appearance', address,
    hint: 'The skin, and light, dark or follow the device, for the whole desktop: every app and plugin on it wears it. A pick shows at once and is kept on axHub.',
    skin: locked ? { ...skin, locked } : skin, side: locked ? { ...side, locked } : side, ...(locked ? { locked } : {}),
    ...(o.more && !locked ? { more: { ...MORE_SKINS, args: { ...MORE_SKINS.args } } } : {}),
  };
}

/* ================================================================== the desktop's menu (desktop-menu@1) */

export const DESKTOP_MENU_FRAME = 'desktop-menu@1';
/** An item of the desktop's menu: a command with its args, a radio (`on`), one that asks first (`confirm`), a submenu, or a line. */
export interface DesktopMenuItem {
  id: string; label: string; hint?: string;
  command?: string; args?: Record<string, unknown>;
  /** set on a choice: whether it is the one in force (a tick, never a colour alone) */
  on?: boolean;
  /** with `on`: it is a switch of its own (on or off), not one of a set of choices */
  toggle?: true;
  /** what the first press says before a second one sends it */
  confirm?: string;
  items?: DesktopMenuItem[];
  separator?: true;
  /** offered only inside the AXF Console app: a port drops it in a plain browser (desktop-leave@1) */
  onlyIn?: 'app';
}
export interface DesktopMenu { $axf: typeof DESKTOP_MENU_FRAME; label: string; address: string; items: DesktopMenuItem[] }
/** What the menu is made from: the Appearance box, the icons (shown or hidden) and how many windows are on screen. */
export interface DesktopMenuState {
  appearance: PlaceAppearance; tiles: ReadonlyArray<Pick<DeskTile, 'id' | 'label' | 'shown' | 'byDefault'>>; windows: number;
  /** how the icons look now (desktop-look@1): with it the menu has Icon size, Names under the icons and Wallpaper */
  look?: Pick<DeskLook, 'icons' | 'names'>;
  /** the desktop can be left (desktop-leave@1): the menu ends with Leave the desktop, offered only inside the app */
  leave?: boolean;
  /** the desktop has tips (desktop-tips@1): the menu has Tips, after the settings */
  tips?: boolean;
  /** the widgets there are (desktop-widgets@1): the menu has Widgets, a switch for each, while there is one */
  widgets?: { list: DeskWidgetListed[]; changed: boolean };
}

/** Whether the desktop differs from as it was: an icon hidden or shown against its default, or the icons out of A to Z order. Pure. */
export function desktopChanged(tiles: ReadonlyArray<Pick<DeskTile, 'id' | 'label' | 'shown' | 'byDefault'>>): boolean {
  const visible = tiles.filter((t) => t.shown);
  const az = [...visible].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  return tiles.some((t) => t.shown !== t.byDefault) || visible.some((t, i) => t.id !== az[i]!.id);
}

/** The confirm Put the desktop back as it was asks, on the page and in the menu alike. */
export const DESKTOP_RESET_CONFIRM = 'Put the desktop back as it was? Every hidden icon shows again and the icons go back to A to Z order.';

/**
 * The desktop's menu: only what works now, each item a command the desktop has. Pure: the same state gives the same
 * menu. Ids are unique across the submenus (an item's address is `<desktop>/menu:<id>`).
 */
export function desktopMenu(s: DesktopMenuState): DesktopMenu {
  const items: DesktopMenuItem[] = [];
  const look = s.appearance;
  if (!look.locked) {
    const choice = (o: SettingsOption, prefix: string): DesktopMenuItem => ({ id: `${prefix}-${dashed(o.id)}`, label: o.label, ...(o.hint ? { hint: o.hint } : {}), command: o.command!, args: { ...(o.args ?? {}) }, on: Boolean(o.on) });
    items.push({
      id: 'appearance', label: 'Appearance', hint: look.hint,
      items: [
        ...(look.skin.options ?? []).map((o) => choice(o, 'skin')), { id: 'appearance-sep', label: '', separator: true }, ...(look.side.options ?? []).map((o) => choice(o, 'side')),
        ...(look.more ? [{ id: 'appearance-sep-more', label: '', separator: true as const }, { id: look.more.id, label: look.more.label, ...(look.more.hint ? { hint: look.more.hint } : {}), command: look.more.command, args: { ...look.more.args } }] : []),
      ],
    });
  }
  if (s.look) {
    const L = s.look;
    items.push(
      { id: 'icon-size', label: 'Icon size', hint: 'How big the icons on the desktop are', items: DESK_ICON_SIZES.map((v) => ({ id: `icons-${v}`, label: DESK_LOOK_WORDS.icons[v][0], hint: DESK_LOOK_WORDS.icons[v][1], command: command(DESK_LOOK_COMMANDS.icons), args: { size: v }, on: L.icons === v })) },
      { id: 'icon-names', label: 'Names under the icons', hint: L.names ? 'On: each icon has its name under it. Press to show icons only' : 'Off: icons only. Press to show their names', command: command(DESK_LOOK_COMMANDS.names), args: { on: !L.names }, on: L.names, toggle: true },
      { id: 'wallpaper', label: 'Wallpaper…', hint: 'The look\'s own, a colour, a gradient or one of your pictures', command: command(DESK_LOOK_COMMANDS.settings), args: {} },
    );
  }
  items.push(
    { id: 'desktop-settings', label: 'Desktop settings', hint: 'Which icons show, their order, the dock and how windows open', command: command(C.open), args: {} },
    { id: 'all-settings', label: 'All settings', hint: 'Every settings page: the desktop, every app and plugin', command: 'amberx.settings.all', args: {} },
  );
  const widgets = s.widgets ? widgetsMenuItem(s.widgets) : null;
  if (widgets) items.push(widgets as DesktopMenuItem);
  if (s.tips) items.push(tipsMenuItem());
  const more: DesktopMenuItem[] = [];
  const hidden = s.tiles.filter((t) => !t.shown);
  if (hidden.length) {
    more.push({ id: 'show-hidden', label: 'Show a hidden icon', hint: 'Put an icon back on the desktop', items: hidden.map((t) => ({ id: `show-${dashed(t.id)}`, label: t.label, hint: `Show ${t.label} on the desktop`, command: 'amberx.tile.show', args: { app: t.id } })) });
  }
  if (s.tiles.length && desktopChanged(s.tiles)) {
    more.push({ id: 'reset', label: spec('reset').label, hint: spec('reset').hint, command: 'amberx.tiles.reset', args: {}, confirm: DESKTOP_RESET_CONFIRM });
  }
  if (s.windows > 0) more.push({ id: 'fit', label: 'Fit the windows to the screen', hint: 'Every open window is moved and sized to fit on this screen', command: 'amberx.windows.fit', args: {} });
  if (more.length) items.push({ id: 'sep-more', label: '', separator: true }, ...more);
  // last, after a line of its own: the way out of the desktop (in the AXF Console app only; a port drops both outside it)
  if (s.leave) items.push({ id: 'sep-leave', label: '', separator: true, onlyIn: 'app' }, leaveMenuItem());
  return { $axf: DESKTOP_MENU_FRAME, label: 'Desktop', address: DESKTOP_ADDRESS, items };
}

/** The desktop's settings page from what the desktop has now. Pure: the same state always gives the same page. */
export function desktopSettingsScreen(state: DeskState, levels: ReadonlyArray<{ id: SettingsLevel; label: string; hint: string }>): DesktopSettingsScreen {
  const rank = (l: SettingsLevel) => levels.findIndex((x) => x.id === l);
  const shown = (l: SettingsLevel) => rank(state.level) >= levels.length - 1 || rank(l) <= rank(state.level);
  const base = (key: string, s: DesktopListed, section: string) => ({ key: `desktop.${key}`, level: s.level, shown: shown(s.level), address: desktopSettingAddress(key), part: settingsPart(`desktop-${section}`, key), owner: DESKTOP_SETTINGS_OWNER, setting: key });
  const sections: SettingsSection[] = [];

  /* Desktop: the icons' size and names, which icons show, their order, all of it back */
  const icon = spec('icon');
  const lookAt: DeskLookAt = { setting: desktopSettingAddress, button: desktopSettingsButton, base: (key, level, section) => ({ key: `desktop.${key}`, level, shown: shown(level), address: desktopSettingAddress(key), part: settingsPart(`desktop-${section}`, key), owner: DESKTOP_SETTINGS_OWNER, setting: key }) };
  const desk: SettingsItem[] = state.look ? iconLookSettings(state.look.prefs, lookAt) : [];
  desk.push(...state.tiles.map((t) => {
    const changed = t.shown !== t.byDefault;
    const flipTo = (on: boolean) => ({ id: `icon-${dashed(t.id)}`, label: on ? `Show ${t.label} on the desktop` : `Hide ${t.label} from the desktop`, command: on ? 'amberx.tile.show' : 'amberx.tile.hide', args: { app: t.id, on }, address: desktopSettingAddress(`icon.${t.id}`) });
    return {
      ...base(`icon.${t.id}`, icon, 'desktop'), kind: 'switch', label: t.label, value: t.shown,
      hint: t.shown ? `${icon.hint}` : 'Hidden from the desktop. It still opens by voice, and from the dock when it is pinned.',
      changed, default: t.byDefault ? 'Shown' : 'Hidden', flip: flipTo(!t.shown),
      ...(changed ? { reset: { ...flipTo(t.byDefault), id: `reset-icon-${dashed(t.id)}`, label: 'Reset', hint: t.byDefault ? `Show ${t.label} again` : `Hide ${t.label} again`, address: desktopSettingsButton(`reset-icon-${dashed(t.id)}`) } } : {}),
    } as unknown as SettingsItem;
  }));
  if (!state.tiles.length) desk.push({ ...base('icons', icon, 'desktop'), kind: 'info', label: 'Icons', value: 'None yet', hint: 'No app is installed yet, so the desktop has no icon to show or hide.', changed: false, default: '' } as unknown as SettingsItem);
  const visible = state.tiles.filter((t) => t.shown);
  if (visible.length > 1) {
    const order = spec('order');
    const az = [...visible].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id)).map((t) => t.id);
    const changed = visible.some((t, i) => t.id !== az[i]);
    desk.push({
      ...base('order', order, 'desktop'), kind: 'list', label: order.label, value: '', changed, default: 'A to Z',
      hint: changed ? `${order.hint} Put the desktop back as it was to sort them A to Z again.` : `${order.hint} They are in A to Z order.`,
      rows: visible.map((t, i) => ({
        id: t.id, label: `${i + 1}. ${t.label}`, text: i === 0 ? 'First' : i === visible.length - 1 ? 'Last' : '',
        actions: [
          ...(i > 0 ? [{ id: `first-${dashed(t.id)}`, label: 'To the front', hint: `Move ${t.label} to the front`, command: 'amberx.tile.first', args: { app: t.id }, address: desktopSettingsButton(`first-${dashed(t.id)}`) }] : []),
          ...(i < visible.length - 1 ? [{ id: `last-${dashed(t.id)}`, label: 'To the end', hint: `Move ${t.label} to the end`, command: 'amberx.tile.last', args: { app: t.id }, address: desktopSettingsButton(`last-${dashed(t.id)}`) }] : []),
        ],
      })),
    } as unknown as SettingsItem);
  }
  const reset = spec('reset');
  const anyChanged = desktopChanged(state.tiles);
  if (state.tiles.length) {
    desk.push({
      ...base('reset', reset, 'desktop'), kind: 'action', label: reset.label, value: '', changed: false, default: '',
      hint: anyChanged ? reset.hint : 'The desktop is as it was: every icon shows, in A to Z order.',
      action: { id: 'reset', label: reset.label, hint: reset.hint, command: 'amberx.tiles.reset', args: {}, address: desktopSettingsButton('reset'), confirm: DESKTOP_RESET_CONFIRM },
    } as unknown as SettingsItem);
  }
  // the triple tap that leaves the desktop (inside the app only)
  if (state.leave) desk.push(...leaveSettings(state.leave, lookAt));
  // tips when the desktop opens: everybody's own switch, and the owner's say for everybody else (Administrator level)
  if (state.tips) desk.push(...tipsSettings(state.tips, lookAt));
  const bar = spec('levelBar');
  desk.push({
    ...base('levelBar', bar, 'desktop'), kind: 'switch', label: bar.label, hint: bar.hint, value: state.levelBar, changed: !state.levelBar, default: 'On',
    flip: { id: 'level-bar', label: state.levelBar ? 'Hide the level toolbar' : 'Show the level toolbar', command: command(C.levelBar), args: { on: !state.levelBar }, address: desktopSettingAddress('levelBar') },
    ...(!state.levelBar ? { reset: { id: 'reset-level-bar', label: 'Reset', hint: 'Show the level toolbar again', command: command(C.levelBar), args: { on: true }, address: desktopSettingsButton('reset-level-bar') } } : {}),
  } as unknown as SettingsItem);
  sections.push({ id: `desktop-${DESKTOP_SETTINGS_SECTIONS.desktop.id}`, label: DESKTOP_SETTINGS_SECTIONS.desktop.label, part: settingsPart('desktop-desktop'), settings: desk });

  /* Widgets: a switch for each widget there is (the same as the desktop menu's Widgets); only while there is one */
  if (state.widgets?.length) {
    const widgetsAt = { setting: desktopSettingAddress, button: desktopSettingsButton, base: (key: string, level: SettingsLevel, section: 'widgets') => ({ key: `desktop.${key}`, level, shown: shown(level), address: desktopSettingAddress(key), part: settingsPart(`desktop-${section}`, key), owner: DESKTOP_SETTINGS_OWNER, setting: key }) };
    sections.push({ id: `desktop-${DESKTOP_SETTINGS_SECTIONS.widgets.id}`, label: DESKTOP_SETTINGS_SECTIONS.widgets.label, part: settingsPart('desktop-widgets'), settings: widgetsSettings(state.widgets, widgetsAt) });
  }

  /* Wallpaper: the look's own, a colour, a gradient or a picture of the person's own; one for dark if wanted */
  if (state.look) sections.push({ id: `desktop-${DESKTOP_SETTINGS_SECTIONS.wallpaper.id}`, label: DESKTOP_SETTINGS_SECTIONS.wallpaper.label, part: settingsPart('desktop-wallpaper'), settings: wallpaperSettings(state.look, lookAt) });

  /* Dock: what is pinned */
  const pin = spec('pin');
  const dock: SettingsItem[] = state.tiles.map((t) => {
    const flipTo = (on: boolean) => ({ id: `pin-${dashed(t.id)}`, label: on ? `Pin ${t.label} to the dock` : `Unpin ${t.label} from the dock`, command: on ? 'amberx.pin' : 'amberx.unpin', args: { app: t.id, on }, address: desktopSettingAddress(`pin.${t.id}`) });
    return {
      ...base(`pin.${t.id}`, pin, 'dock'), kind: 'switch', label: t.label, value: t.pinned,
      hint: t.pinned ? pin.hint : 'In the dock only while it is open.', changed: t.pinned, default: 'Not pinned', flip: flipTo(!t.pinned),
      ...(t.pinned ? { reset: { ...flipTo(false), id: `reset-pin-${dashed(t.id)}`, label: 'Reset', hint: `Unpin ${t.label}`, address: desktopSettingsButton(`reset-pin-${dashed(t.id)}`) } } : {}),
    } as unknown as SettingsItem;
  });
  // Dock settings first (how it looks and behaves), then what is pinned, then all of it back as it was
  const dockAt = { setting: desktopSettingAddress, button: desktopSettingsButton, base: (key: string, level: SettingsLevel) => ({ key: `desktop.${key}`, level, shown: shown(level), address: desktopSettingAddress(key), part: settingsPart('desktop-dock', key), owner: DESKTOP_SETTINGS_OWNER, setting: key }) };
  const dockAll = state.dock ? [...dockSettings(state.dock, dockAt), ...dock, dockResetItem(state.dock.prefs, dockAt)] : dock;
  sections.push({
    id: `desktop-${DESKTOP_SETTINGS_SECTIONS.dock.id}`, label: DESKTOP_SETTINGS_SECTIONS.dock.label, part: settingsPart('desktop-dock'), settings: dockAll,
    ...(dockAll.length ? {} : { note: 'No app is installed yet, so there is nothing to pin.' }),
  });

  /* Windows: how a window opens, where the desktop has a choice */
  const opens = spec('opens');
  const words = (c: OpensIn) => OPENS_IN.find((x) => x.id === c)!;
  const wins: SettingsItem[] = state.opens.map((p) => {
    const changed = p.now !== p.byDefault;
    return {
      ...base(`opens.${p.id}`, opens, 'windows'), kind: 'segmented', label: p.label, hint: words(p.now).hint, value: p.now, changed, default: words(p.byDefault).label,
      options: p.choices.map((c) => ({ id: c, label: words(c).label, hint: words(c).hint, on: c === p.now, command: 'amberx.settings.opens', args: { owner: p.id, in: c }, address: desktopSettingsButton(`opens-${dashed(p.id)}-${c}`) })),
      ...(changed ? { reset: { id: `reset-opens-${dashed(p.id)}`, label: 'Reset', hint: `Open ${p.label} in ${words(p.byDefault).label.toLowerCase()} again`, command: 'amberx.settings.opens', args: { owner: p.id, in: p.byDefault }, address: desktopSettingsButton(`reset-opens-${dashed(p.id)}`) } } : {}),
    } as unknown as SettingsItem;
  });
  // where a window's Close, Minimize and Maximize sit and how tall its bar is come first, then where each one opens
  sections.push({
    id: `desktop-${DESKTOP_SETTINGS_SECTIONS.windows.id}`, label: DESKTOP_SETTINGS_SECTIONS.windows.label, part: settingsPart('desktop-windows'),
    settings: [...(state.look ? windowLookSettings(state.look.prefs, lookAt) : []), ...wins],
    ...(wins.length ? {} : { note: 'Every app opens in a window of its own: nothing installed here has another choice.' }),
  });

  return {
    $axf: APP_SETTINGS_FRAME, frame: DESKTOP_SETTINGS_FRAME, app: DESKTOP_SETTINGS_OWNER,
    label: 'Desktop settings', address: DESKTOP_SETTINGS_ADDRESS, asset: APP_SETTINGS_ASSET, open: true,
    level: state.level, levelBar: state.levelBar,
    levels: levels.map((l) => ({ id: l.id, label: l.label, hint: l.hint, on: l.id === state.level, command: command(C.level), args: { level: l.id }, address: desktopSettingsButton(`level-${l.id}`) })),
    sections,
    close: { id: 'close', label: 'Back', hint: 'Close the desktop settings', command: command(C.close), args: {}, address: desktopSettingsButton('close') },
    skin: null, mode: null, owner: { id: DESKTOP_SETTINGS_OWNER, label: 'Desktop', kind: 'app' }, placement: 'window', menu: [],
  };
}

/* ================================================================== the running half: state, commands */

export interface DesktopSettings {
  readonly frame: typeof DESKTOP_SETTINGS_FRAME;
  /** whether the page is open */
  isOpen(): boolean;
  /** the page as it shows (with its search applied by `view`), or null while it is closed */
  screen(): Promise<DesktopSettingsScreen | null>;
  /** what is typed in its search and whether only what differs shows */
  find(): { text: string; changedOnly: boolean };
  /** the Appearance box at the top of the place */
  appearance(): Promise<PlaceAppearance>;
  /** the desktop's right-click menu as it is now (desktop-menu@1) */
  menu(): Promise<DesktopMenu>;
  /** the dock: its settings as kept, its own menu and each app's menu on it (desktop-dock@1) */
  dock(): Promise<DockView>;
  /** how the windows, icons and wallpaper look (desktop-look@1), each side's wallpaper ready to show */
  look(o?: { noPictures?: boolean }): Promise<DeskLookView>;
  /** leaving the desktop (desktop-leave@1): whether a triple tap does, and the last leave asked by a command */
  leave(): Promise<DeskLeaveView>;
  /** tips when the desktop opens (desktop-tips@1): the card while it is on the desktop, and whether they come up by themselves */
  tips(): Promise<DeskTipsView>;
  /** whether the tips card is on the desktop (nothing is read for it) */
  tipsOpen(): boolean;
  /** the tip the card is on ('' = away): a page knows by it that the card changed somewhere else */
  tipsShowing(): string;
  /** the widgets on the desktop (desktop-widgets@1): each with what it shows now, its places and its menu */
  widgets(): Promise<DeskWidgetsView>;
  /** close it (the person signed out, or the desktop went away) */
  reset(): void;
  dispose(): void;
}

export function createDesktopSettings(o: {
  shell: AmberxShell;
  /** the skin preview of this shell, asked when it is used (it may be made later) */
  skins?: () => DeskSkins | null | undefined;
  /** the plugins on their own that may pick where they open, as of now */
  opens: () => Promise<DeskOpens[]>;
  /** opens the Settings place (`amberx.settings.all`): where Appearance is */
  openPlace: () => Promise<unknown>;
  store?: ShellStoreSource;
  /**
   * the desktop's tips (desktop-tips@1): whose desktop this is (none = the owner's), the owner's say for everybody
   * else, the tips its apps and plugins ship, whether a place of the desktop is open over it, and axHub's address
   */
  tips?: { who?: TipPerson; policy?: Pick<TipsPolicy, 'get'> & Partial<Pick<TipsPolicy, 'set'>>; shipped?: () => DeskTip[]; covered?: () => boolean; hub?: () => string };
  /** the desktop's widgets (desktop-widgets@1): its own (assets of the type) and the ones its apps and plugins ship; whose desktop it is comes with `tips.who` */
  widgets?: { own?: () => DesktopWidget[]; shipped?: () => DesktopWidget[] };
}): DesktopSettings {
  // the dock's settings are the Dock section of this page: Dock settings opens it (commands `amberx.dock.*`)
  const dockPrefs = createDockPrefs({
    shell: o.shell, ...(o.store ? { store: o.store } : {}),
    openSettings: async () => { const r = await o.shell.run(command(DESKTOP_SETTINGS_COMMANDS.open), {}); if (!r.ok) throw new ShellError(r.code, r.message); return r; },
    // the desktop's buttons this host draws: Edit and Skins are there only where it has edit mode and skins
    has: () => { const ids = new Set(o.shell.commands().map((c) => c.id)); return { edit: ids.has('amberx.edit.on'), skins: Boolean(o.skins?.()?.skins().length) && ids.has(SKIN_RUNS.use) }; },
  });
  // the windows' buttons and bar, the icons' size and names and the wallpaper are parts of this page too (`amberx.window.*`, `amberx.desktop.icons|names`, `amberx.wallpaper*`)
  const deskLook = createDeskLook({
    shell: o.shell, ...(o.store ? { store: o.store } : {}),
    openSettings: async () => { const r = await o.shell.run(command(DESKTOP_SETTINGS_COMMANDS.open), {}); if (!r.ok) throw new ShellError(r.code, r.message); return r; },
  });
  // the way out of the desktop in the app: a triple tap, Back, the hold menu, voice (`amberx.desktop.leave|tripletap`)
  const deskLeave = createDeskLeave({ shell: o.shell, ...(o.store ? { store: o.store } : {}) });
  const { shell } = o;
  const { SETTINGS_LEVELS, SETTINGS_LEVEL_LABEL, SETTINGS_LEVEL_HINT, settingsLevelOf } = shell.engines.get('settingsui');
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  const levels = (SETTINGS_LEVELS as SettingsLevel[]).map((id) => ({ id, label: SETTINGS_LEVEL_LABEL[id] as string, hint: SETTINGS_LEVEL_HINT[id] as string }));
  let open = false;
  let finding = { text: '', changedOnly: false };
  // tips when the desktop opens, in the hold menu and by voice (`amberx.tips.*`); never over this page or the Settings place
  const deskTips = createDeskTips({
    shell, ...(o.store ? { store: o.store } : {}), ...(o.tips?.who ? { who: o.tips.who } : {}), ...(o.tips?.policy ? { policy: o.tips.policy } : {}),
    ...(o.tips?.shipped ? { shipped: o.tips.shipped } : {}), ...(o.tips?.hub ? { hub: o.tips.hub } : {}),
    tripleTap: async () => (await deskLeave.prefs()).tripleTap,
    covered: () => open || Boolean(o.tips?.covered?.()),
    // the card is a desktop widget: what it shows changed, so it is read again with the next draw
    changed: () => deskWidgets.stale(deskTips.widget.id),
  });

  // widgets over the wallpaper, beside the icons: which are on, where, how big, their own settings (`amberx.widget.*`, `amberx.widgets.*`)
  const deskWidgets = createDeskWidgets({ shell, ...(o.store ? { store: o.store } : {}), ...(o.tips?.who ? { who: o.tips.who } : {}), ...(o.widgets?.own ? { own: o.widgets.own } : {}), ...(o.widgets?.shipped ? { shipped: o.widgets.shipped } : {}), cards: () => [deskTips.widget] });

  const store = (): ShellStore | null => (o.store ? o.store(SHELL_STORE_OWNER) ?? null : shell.db ? shell.db.store(SHELL_STORE_OWNER) : null);
  const unavailable = (e: unknown) => (e instanceof ShellError && e.code === 'not_available') || (e as { code?: unknown } | null)?.code === 'unavailable';
  const saved = async (): Promise<{ level: SettingsLevel; levelBar: boolean }> => {
    let d: unknown = null;
    try { d = await store()?.value(DESKTOP_SETTINGS_DOC, null); } catch (e) { if (!unavailable(e)) throw e; }
    const r = isObj(d) ? d : {};
    const level = typeof r.level === 'string' ? settingsLevelOf(r.level) : null;
    return { level: (level ?? 'basic') as SettingsLevel, levelBar: r.levelBar !== false };
  };
  const save = async (next: { level: SettingsLevel; levelBar: boolean }) => {
    const s = store();
    if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: the desktop settings cannot be saved');
    const rows: Record<string, unknown> = {};
    if (next.level !== 'basic') rows.level = next.level;
    if (!next.levelBar) rows.levelBar = false;
    if (Object.keys(rows).length) await s.set(DESKTOP_SETTINGS_DOC, rows);
    else if ((await s.value(DESKTOP_SETTINGS_DOC, null)) !== null) await s.delete(DESKTOP_SETTINGS_DOC);
  };

  const state = async (): Promise<DeskState> => {
    const desk = await shell.desktop();
    const ws = await shell.workspace();
    const pinned = new Set(ws.dock.filter((d) => d.pinned).map((d) => d.id));
    const apps = new Map(shell.apps().map((a) => [a.id, a]));
    const byDefault = (id: string) => { const a = apps.get(id); return !a || a.kind !== 'plugin' || a.desktop === true; };
    const tiles: DeskTile[] = [
      ...desk.tiles.map((t) => ({ id: t.id, label: t.label, shown: true, byDefault: byDefault(t.id), pinned: pinned.has(t.id) })),
      ...desk.hidden.map((t) => ({ id: t.id, label: t.label, shown: false, byDefault: byDefault(t.id), pinned: pinned.has(t.id) })),
    ];
    // (the pictures in the person's files are listed only while the page is open)
    return { tiles, opens: await o.opens(), ...(await saved()), dock: await dockPrefs.state(), leave: await deskLeave.prefs(), tips: await deskTips.settings(), widgets: (await deskWidgets.list()).list, ...(open ? { look: await deskLook.state() } : {}) };
  };
  const screen = async () => (open ? desktopSettingsScreen(await state(), levels) : null);
  const answer = async (more: Record<string, unknown> = {}) => ({ ...more, open, desktopSettings: await screen() });

  const skinsHere = (): DeskSkins => {
    const s = o.skins?.();
    if (!s || !s.skins().length) throw new ShellError('not_available', 'This desktop has no skins to pick from.');
    return s;
  };
  const appearance = async (): Promise<PlaceAppearance> => {
    const s = o.skins?.();
    if (!s) return appearanceBox(null);
    // (More skins when the Skin Manager is on this desktop)
    const more = shell.commands().some((c) => c.id === 'skins.screen');
    try { const inForce = (await s.view()).inForce; return appearanceBox({ list: s.skins(), inForce }, { more }); } catch { return appearanceBox(null); }
  };
  const ran = async (id: string, args: Record<string, unknown>) => {
    const r = await shell.run(id, args);
    if (!r.ok) throw new ShellError(r.code, r.message);
    return r;
  };

  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:desktop-settings-${fn}`;
  const specs: ShellCommandSpec[] = [
    {
      id: C.open, label: 'Open the desktop settings', group: 'Settings', address: at('open'),
      phrases: ['desktop settings', 'open the desktop settings', 'open desktop settings', 'settings of the desktop', 'the desktop settings'],
      run: async () => { open = true; finding = { text: '', changedOnly: false }; return answer({ message: 'The desktop settings are open.' }); },
    },
    {
      id: C.close, label: 'Close the desktop settings', group: 'Settings', address: at('close'),
      phrases: ['close the desktop settings', 'close desktop settings'],
      run: async () => { open = false; finding = { text: '', changedOnly: false }; return answer(); },
    },
    {
      id: C.find, label: 'Search the desktop settings', group: 'Settings', address: at('find'),
      phrases: ['search the desktop settings for *', 'find the desktop setting *'],
      run: async (args) => {
        if (!open) throw new ShellError('invalid', 'The desktop settings are closed. Say "desktop settings" to open them.');
        finding = { ...finding, text: String(args.text ?? args.words ?? '').slice(0, 80) };
        return answer({ text: finding.text });
      },
    },
    {
      id: C.changed, label: 'Show only the desktop settings that differ from their defaults', group: 'Settings', address: at('changed'),
      phrases: ['show only the changed desktop settings', 'show every desktop setting'],
      run: async (args) => {
        if (!open) throw new ShellError('invalid', 'The desktop settings are closed. Say "desktop settings" to open them.');
        const said = cleanPhrase(args.words ?? '');
        finding = { ...finding, changedOnly: typeof args.on === 'boolean' ? args.on : said ? !/\b(every|all)\b/.test(said) : !finding.changedOnly };
        return answer({ changedOnly: finding.changedOnly });
      },
    },
    {
      id: C.level, label: 'Pick the level of the desktop settings', group: 'Settings', address: at('level'),
      phrases: ['desktop settings level *', 'desktop settings at * level'],
      run: async (args) => {
        const level = settingsLevelOf(cleanPhrase(args.level ?? args.words)) as SettingsLevel | null;
        if (!level) throw new ShellError('invalid', `The level is one of: ${levels.map((l) => l.label).join(', ')}.`);
        await save({ ...(await saved()), level });
        return answer({ level, message: `The desktop settings show the ${SETTINGS_LEVEL_LABEL[level]} level.` });
      },
    },
    {
      id: C.levelBar, label: 'Show or hide the level toolbar of the desktop settings', group: 'Settings', address: at('levelbar'),
      phrases: ['* the desktop settings level toolbar'],
      run: async (args) => {
        const was = await saved();
        const w = cleanPhrase(args.on ?? args.words);
        const on = typeof args.on === 'boolean' ? args.on : w ? !/^(?:hide|off|no)\b/.test(w) : !was.levelBar;
        await save({ ...was, levelBar: on });
        return answer({ levelBar: on });
      },
    },
    {
      // the Appearance box is at the top of the Settings place: "appearance" opens the place there
      id: C.appearance, label: 'Show the desktop\'s appearance', group: 'Settings', address: at('appearance'),
      phrases: ['appearance', 'show the appearance', 'open appearance', 'desktop appearance', 'the appearance'],
      run: async () => {
        await o.openPlace();
        open = false;
        return { appearance: await appearance(), focus: `${APPEARANCE_ADDRESS}/setting:skin`, message: 'Appearance is at the top of Settings.' };
      },
    },
    {
      id: C.skin, label: 'Pick the desktop\'s skin', group: 'Settings', address: at('skin'),
      phrases: ['desktop skin *', 'set the desktop skin to *', 'make the desktop skin *'],
      run: async (args) => {
        const s = skinsHere();
        const asked = args.skin ?? args.words;
        const w = cleanPhrase(asked).replace(/\s+skin$/, '');
        const was = (await s.view()).inForce;
        if (asked === APPEARANCE_DEFAULT || ['default', 'the default', 'axhub'].includes(w)) {
          // back to no pick, keeping the side that was worn
          if (was.picked) await ran(SKIN_RUNS.reset, {});
          if (was.mode !== 'system') await ran(SKIN_RUNS.side, { side: was.mode });
        } else {
          const hit = s.skins().find((x) => x.id === asked) ?? s.skins().find((x) => cleanPhrase(x.name) === w || x.id === w);
          if (!hit) throw new ShellError('not_available', `No skin called "${String(asked ?? '')}": Default, ${s.skins().map((x) => x.name).join(', ')}.`);
          await ran(SKIN_RUNS.use, { skin: hit.id, scheme: was.mode });
        }
        const box = await appearance();
        return { appearance: box, message: `The desktop wears ${box.skin.options!.find((x) => x.on)?.label ?? 'its skin'}.` };
      },
    },
    {
      id: C.side, label: 'Light, dark or follow the device, for the whole desktop', group: 'Settings', address: at('side'),
      phrases: ['make the desktop *', 'desktop side *', 'desktop * side'],
      run: async (args) => {
        skinsHere();
        const w = cleanPhrase(args.side ?? args.words).replace(/\s+(?:mode|side)$/, '');
        const side = APPEARANCE_SIDES.find((m) => m.id === args.side || m.id === w || cleanPhrase(m.label) === w || (w === 'device' && m.id === 'system'));
        if (!side) throw new ShellError('invalid', `It is one of: ${APPEARANCE_SIDES.map((m) => m.label).join(', ')}.`);
        await ran(SKIN_RUNS.side, { side: side.id });
        return { appearance: await appearance(), message: side.id === 'system' ? 'The desktop follows the device.' : `The desktop is ${side.id}.` };
      },
    },
  ];
  const extended = shell.extend(specs);
  if (!extended.ok) throw new ShellError(extended.code, `the desktop settings could not add their commands: ${extended.message}`);

  const offs = [
    shell.on('signed.out', () => { open = false; finding = { text: '', changedOnly: false }; }),
  ];

  return Object.freeze({
    frame: DESKTOP_SETTINGS_FRAME,
    isOpen: () => open,
    screen,
    find: () => ({ ...finding }),
    appearance,
    menu: async () => {
      const st = await state();
      const ws = await shell.workspace();
      return desktopMenu({ appearance: await appearance(), tiles: st.tiles, windows: ws.windows.filter((w) => !w.minimized).length, look: await deskLook.prefs(), leave: true, tips: true, widgets: await deskWidgets.list() });
    },
    dock: () => dockPrefs.view(),
    look: (v?: { noPictures?: boolean }) => deskLook.view(v),
    leave: () => deskLeave.view(),
    tips: () => deskTips.view(),
    tipsOpen: () => deskTips.isOpen(),
    tipsShowing: () => deskTips.showing(),
    widgets: () => deskWidgets.view(),
    reset: () => { open = false; finding = { text: '', changedOnly: false }; deskTips.reset(); },
    dispose: () => { for (const off of offs) off(); dockPrefs.dispose(); deskLook.dispose(); deskLeave.dispose(); deskTips.dispose(); deskWidgets.dispose(); },
  });
}
