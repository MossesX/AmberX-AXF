/**
 * settings-page@1: every app and every plugin has a full settings page, and nobody builds one.
 *
 * Brett, Dec 24 2026: "every app and every plugin has a full settings page. Nobody builds one by hand: each lists
 * its settings in its manifest, and the framework makes the page." The list is settings-list@1 (`settings-list.ts`);
 * this file makes the page from it, on top of the default settings interface every app already has
 * (amberx-app-settings@1, `amberx-settings.ts`: the level toolbar, Appearance, Notifications, About, Reset).
 *
 *   whose page     an app's and a plugin's that stands on its own: the settings screen of its own window, with the
 *                  settings it lists as further sections. A plugin of an app: a page of its own, shown in its app's
 *                  window (it has no window), with the app's level toolbar.
 *   sections       the list's own (`section` on a setting; General when it names none), and for a plugin with a
 *                  screen Opens in: its own window, a tab, a dialog or inside an
 *                  app (what the plugin can do), and Show on desktop: its icon on the desktop, on or off (a plugin of an
 *                  app has it when it has a screen of its own; the icon opens it in its own window). An app's page also lists its
 *                  plugins, each with the way to its page.
 *   controls       by kind: switch, choice, number, text, color, time, list, file, key kept on axHub. A key is never
 *                  sent to a screen: the page says Set or Not set.
 *   search         what is typed filters every section of the page, through every level
 *   differs        each setting says whether it differs from its default and has its own Reset; the page counts
 *                  them and can show only those. Reset settings (the app's) puts all of them back, after a question.
 *   no Appearance  on the desktop no page has it: not an app's, not a plugin's on its own, not a plugin's of an app
 *                  (Brett, Dec 26 2026). The look is set once, in the box at the top of the place, and everything
 *                  on the desktop wears it. The pages are the desktop's, so they are made on app settings that
 *                  are the desktop's (`desktop: true`, `amberx-settings.ts`). On ones that are not (an app opened
 *                  on its own, outside the desktop) a page keeps its Appearance. A setting an owner lists that only happens to be about looks (a row height, a
 *                  chart's colours) is its own and stays on its page.
 *   the place      one Settings place lists every app and plugin with the way to its page (`place()`). At its top,
 *                  whatever the order of the rest: Appearance in a box of its own, then the desktop's own settings
 *                  page (desktop-settings@1, `desktop-settings.ts`); a search of the place filters all of it
 *
 * Everything is a command of the shell (`amberx.settings.*`), so it works by a tap, by voice, REST and MCP.
 *
 * Saved on axHub only. A plugin's values are its own settings (`plugins/<id>`, through the loader's commands, so the
 * plugin hears every change); an app's are a document under its own owner (`apps/<id>`, `LISTED_DOC`); where a
 * plugin opens is a document of the plugin's (`PAGE_DOC`). Only what differs from a default is kept. Uninstalling
 * removes them with their owner. Which page shows, and what is typed in its search, is the running shell's.
 *
 * The page is the mapped asset of the default settings interface (`settings-page:amberx.app-settings`); the sections
 * added here are parts of it. Pure: no DOM, no React, no file system. Kotlin twin deferred (Android on hold).
 */
import { DESKTOP_ADDRESS } from './amberx-desktop';
import {
  APP_SETTINGS_CLOSED, APP_SETTINGS_OPENED, appSettingsOwner, settingAddress, settingsButtonAddress, settingsPart,
  type AppSettings, type AppSettingsScreen, type SettingsAction, type SettingsItem, type SettingsOption, type SettingsSection,
} from './amberx-settings';
import type { DockView } from './desktop-dock';
import type { DeskLookView } from './desktop-look';
import type { DeskLeaveView } from './desktop-leave';
import { shippedTips, type DeskTipsView, type TipPerson, type TipsPolicy } from './desktop-tips';
import { shippedWidgets, type DeskWidgetsView, type DesktopWidget } from './desktop-widgets';
import { DESKTOP_SETTINGS_COMMANDS, DESKTOP_SETTINGS_OWNER, createDesktopSettings, matches, type DeskSkins, type DesktopMenu, type DesktopSettingsScreen, type PlaceAppearance } from './desktop-settings';
import { ShellError, type AmberxShell, type ShellApp, type ShellCommandSpec, type ShellStore, type ShellStoreSource } from './amberx-shell';
import type { SettingsLevel } from './engines/settingsui';
import {
  OPENS_IN, OPENS_IN_KEYS, SETTINGS_SECTIONS, SETTING_CONTROLS, coerceListedValue, listedValueProblem, sameSettingValue, settingSections,
  settingValueWords, settingsListOf, type ListedSetting, type OpensIn, type SettingValue,
} from './settings-list';

export const SETTINGS_PAGE_FRAME = 'settings-page@1';
/** Where an app keeps the values of the settings it lists: a document under its own owner on axHub. */
export const LISTED_DOC = 'listed-settings.json';
/** Where a plugin with a screen keeps where it opens: a document under its own owner on axHub. */
export const PAGE_DOC = 'settings-page.json';
/** The shell's commands for settings pages (registered as `amberx.<id>`). */
export const PAGE_COMMANDS = Object.freeze({
  show: 'settings.show', hide: 'settings.hide', set: 'settings.set', restore: 'settings.restore', find: 'settings.find', changed: 'settings.changed',
  opens: 'settings.opens', icon: 'settings.icon', file: 'settings.file', all: 'settings.all', allClose: 'settings.all.close', allFind: 'settings.all.find',
} as const);
/** The event told when a listed setting of an app changes (`amberx.settings.listed.changed`: `{ owner, key }`). */
export const LISTED_EVENT = 'settings.listed.changed';
export const PLACE_ADDRESS = `${DESKTOP_ADDRESS}/tab:screen=settings`;
const CONFIRM_WORDS = ['confirm', 'yes', 'really'];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const command = (id: string) => `amberx.${id}`;
const dashed = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '-');
const capital = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/* ================================================================== types */

/** Something that has a settings page: an app, or a plugin (of an app, or standing on its own). */
export interface SettingsOwner {
  id: string;
  label: string;
  icon?: string;
  kind: 'app' | 'plugin';
  /** a plugin's app; none = the plugin stands on its own, with its own icon and window */
  app?: string;
  /** its manifest: where its settings list is (settings-list@1) */
  manifest: unknown;
}

/** A listed setting as a port draws it: a settings item with its control, whether it differs, and its own Reset. */
export interface ListedItem extends Omit<SettingsItem, 'kind' | 'value'> {
  kind: 'switch' | 'select' | 'segmented' | 'number' | 'text' | 'color' | 'time' | 'words' | 'file' | 'secret' | 'info' | 'action';
  value: boolean | number | string;
  /** the owner and the key of the list it is (the item's own key is `<owner>.<key>`) */
  owner: string;
  setting: string;
  /** whether it differs from its default, and what the default is in words */
  changed: boolean;
  default: string;
  /** shown beside one that differs: back to its default */
  reset?: SettingsAction;
  /** number, text, color, time, words, secret: the command a change runs; the port adds `value` */
  change?: SettingsAction;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  /** words: what it holds */
  words?: string[];
  /** file: what may be picked */
  accept?: string;
  /** words under it as it is changed (`{value}` filled with what is picked) and the pattern itself, for a port that previews while typing */
  preview?: string;
  previewOf?: string;
}

export interface PageSearch {
  text: string;
  changedOnly: boolean;
  placeholder: string;
  address: string;
  /** the command typing runs; the port adds `text` */
  find: SettingsAction;
  /** how many settings are on the page now */
  found: number;
  /** said when nothing is: what was looked for, and what to do next */
  none?: string;
  clear: SettingsAction;
  /** the switch between every setting and only the ones that differ */
  only: SettingsOption;
}

/** A settings page: the default settings interface's screen, with what this file adds. */
export interface SettingsPageScreen extends AppSettingsScreen {
  /** whose page it is */
  owner: { id: string; label: string; kind: 'app' | 'plugin'; app?: string };
  search?: PageSearch;
  /** how many settings differ from their defaults, in words */
  differs?: { count: number; words: string };
  /** where the owner's window opens (a plugin with a window of its own may pick) */
  placement: OpensIn;
  /** why it lists no settings of its own, when it says so */
  none?: string;
  /** what a right-click on the window offers about settings: its own page, its plugins' pages in a submenu, the Settings place */
  menu: SettingsMenuItem[];
  /**
   * The page came up by itself (from the Settings place, an icon's menu, by voice) while its window was not in sight:
   * only the dialog is drawn, over what was there, and closing it leaves everything as it was. `made`: the window
   * exists only to carry the page (it is not drawn in the dock either, and is closed with the page).
   */
  alone?: { made: boolean };
}
export interface SettingsMenuItem { id: string; label: string; command?: string; args?: Record<string, unknown>; address?: string; items?: SettingsMenuItem[] }

export interface SettingsPlaceRow {
  id: string; label: string; icon?: string;
  /** App, or Plugin */
  kind: string;
  /** where it is: on its own, or the app it is part of */
  where: string;
  /** how many settings it lists, and how many differ; or why it has none */
  words: string;
  changed: number;
  open: SettingsAction;
}
export interface SettingsPlace {
  toggle: SettingsOption;
  screen?: {
    label: string; address: string; hint: string; rows: SettingsPlaceRow[]; close: SettingsAction; empty?: string;
    /** first, in a box of its own: the desktop's skin and side (none while a search hides it) */
    appearance?: PlaceAppearance;
    /** the search of the place: what is typed hides every row (Appearance and Desktop settings too) that does not have it */
    search: { text: string; placeholder: string; address: string; find: SettingsAction; clear: SettingsAction; found: number; none?: string };
  };
}

export interface SettingsPages extends AppSettings {
  readonly pageFrame: typeof SETTINGS_PAGE_FRAME;
  /** everything that has a settings page */
  owners(): SettingsOwner[];
  /** the sections this file adds to an app's (or a standalone plugin's) own settings screen */
  sections(app: ShellApp, shown: (level: SettingsLevel) => boolean): Promise<SettingsSection[]>;
  /** what Reset settings asks: whether a listed setting differs, and all of them back */
  readonly listed: { changed(appId: string): Promise<boolean>; reset(appId: string): Promise<void> };
  /** the Settings place: its button and, while it shows, every app and plugin with the way to its page (`covered`: something else took the desktop, so it closes) */
  place(at?: { covered?: boolean }): Promise<SettingsPlace>;
  /** the desktop's own settings page while it is open (desktop-settings@1, drawn in a dialog), else null */
  desktop(): Promise<DesktopSettingsScreen | null>;
  /** the desktop's right-click menu as it is now (desktop-menu@1): only what works on an empty spot of the desktop */
  desktopMenu(): Promise<DesktopMenu>;
  /** the dock's settings, its own menu and each app's menu on it (desktop-dock@1) */
  dock(): Promise<DockView>;
  /** how the windows, icons and wallpaper look (desktop-look@1); `noPictures` while somebody else only looks */
  deskLook(o?: { noPictures?: boolean }): Promise<DeskLookView>;
  /** leaving the desktop in the app (desktop-leave@1): whether a triple tap does, and the last leave a command asked */
  deskLeave(): Promise<DeskLeaveView>;
  /** tips when the desktop opens (desktop-tips@1): the card while it is on the desktop, and whether they come up by themselves */
  deskTips(): Promise<DeskTipsView>;
  /** whether the tips dialog is open (nothing is read for it) */
  deskTipsOpen(): boolean;
  /** the tip the card is on ('' = away) */
  deskTipsShowing(): string;
  /** the widgets on the desktop (desktop-widgets@1): each with what it shows now, its places and its menu */
  deskWidgets(): Promise<DeskWidgetsView>;
  /** a listed setting's value, for the host's own code (an app's key comes back as it is: never hand it to a screen; a plugin reads its own key through `ctx.settings`) */
  value(ownerId: string, key: string): Promise<SettingValue>;
  /** where an owner's window opens */
  placement(ownerId: string): Promise<OpensIn>;
  /** what an app that left still has saved here (null = no store here to hold any) */
  listedLeft(appId: string): Promise<boolean | null>;
}

/* ================================================================== pure: an owner, its items */

export const isStandalone = (o: SettingsOwner) => o.kind === 'plugin' && !o.app;
/** The window an owner's page shows in: its own, or (a plugin of an app) its app's. */
export const pageWindow = (o: SettingsOwner) => (o.kind === 'plugin' && o.app ? o.app : o.id);
/** An owner's part of the store on axHub. */
export const pageStoreOwner = (o: SettingsOwner) => (o.kind === 'app' ? appSettingsOwner(o.id) : `plugins/${o.id}`);
/** A plugin has a screen when it has a window of its own or a place in its app's nav. */
export const hasScreen = (o: SettingsOwner) => o.kind === 'plugin' && (!o.app || (isObj(o.manifest) && isObj(o.manifest.nav)));
/** Where a plugin can open: one on its own in a window, a tab or a dialog; one of an app inside that app. */
export const opensChoices = (o: SettingsOwner): OpensIn[] => (o.kind !== 'plugin' ? ['window'] : o.app ? ['app'] : ['window', 'tab', 'dialog']);
export const opensDefault = (o: SettingsOwner): OpensIn => opensChoices(o)[0]!;

/** What is saved of one listed setting: its value (a key: never the key, only whether one is set). */
export interface HeldValue { value: SettingValue; set?: boolean }

/**
 * One listed setting as its page draws it. Pure.
 * `can` says which of the shell's commands are there (a file needs the file store).
 */
export function listedItem(
  o: SettingsOwner, spec: ListedSetting, held: HeldValue, shown: boolean, sectionId: string,
  more: { fileName?: string; canFile?: boolean } = {},
): ListedItem {
  const win = pageWindow(o);
  const id = `${o.id}.${spec.key}`;
  const address = settingAddress(win, id);
  const button = (b: string) => settingsButtonAddress(win, `${b}-${dashed(id)}`);
  const args = { owner: o.id, key: spec.key };
  const secret = spec.type === 'secret';
  const value = held.value;
  const changed = secret ? held.set === true : !sameSettingValue(value, spec.default);
  const def = settingValueWords(spec, spec.default);
  const set = (label: string, v?: SettingValue): SettingsAction => ({ id: `set-${dashed(id)}`, label, command: command(PAGE_COMMANDS.set), args: v === undefined ? args : { ...args, value: v }, address });
  const base = {
    key: id, label: spec.label, hint: spec.hint ?? '', level: spec.level as SettingsLevel, shown, address, part: settingsPart(sectionId, spec.key),
    owner: o.id, setting: spec.key, changed, default: def,
    ...(spec.preview ? { preview: spec.preview.replace(/\{value\}/g, settingValueWords(spec, value)), previewOf: spec.preview } : {}),
    ...(changed ? {
      reset: {
        id: `reset-${dashed(id)}`, label: 'Reset', hint: secret ? `Remove the key of ${spec.label}` : `Put ${spec.label} back to ${def}`, command: command(PAGE_COMMANDS.restore), args, address: button('reset'),
        // a key and a file cannot be brought back by Undo: they are asked for first
        ...(secret ? { confirm: `Remove the key of ${spec.label}? It cannot be brought back.` } : spec.type === 'file' ? { confirm: `Take the file off ${spec.label}? The file itself stays in the files.` } : {}),
      },
    } : {}),
  };
  switch (spec.type) {
    case 'boolean':
      return { ...base, kind: 'switch', value: value === true, flip: { ...set(`Turn ${spec.label} ${value === true ? 'off' : 'on'}`, !(value === true)) } };
    case 'choice': {
      const options: SettingsOption[] = (spec.options ?? []).map((opt) => ({
        id: opt, label: capital(opt), on: opt === value, command: command(PAGE_COMMANDS.set), args: { ...args, value: opt }, address: button(`pick-${dashed(opt)}`),
      }));
      return { ...base, kind: options.length <= 3 ? 'segmented' : 'select', value: String(value), options };
    }
    case 'number':
      return { ...base, kind: 'number', value: value as number, change: set(`Change ${spec.label}`), ...(spec.min !== undefined ? { min: spec.min } : {}), ...(spec.max !== undefined ? { max: spec.max } : {}), ...(spec.step !== undefined ? { step: spec.step } : {}), ...(spec.unit ? { unit: spec.unit } : {}) };
    case 'list':
      return { ...base, kind: 'words', value: (value as string[]).join(', '), words: [...(value as string[])], change: set(`Change ${spec.label}`), ...(spec.max !== undefined ? { max: spec.max } : {}) };
    case 'file': {
      const picked = typeof value === 'string' && value !== '';
      const choose: SettingsAction = { id: `file-${dashed(id)}`, label: picked ? 'Choose another' : 'Choose a file', hint: `Pick the file for ${spec.label}`, command: command(PAGE_COMMANDS.file), args, address: button('file'), file: true };
      return {
        ...base, kind: 'file', value: picked ? more.fileName || 'A file is picked' : '', actions: [choose], ...(spec.accept ? { accept: spec.accept } : {}),
        ...(more.canFile ? {} : { locked: 'The file store is not here, so a file cannot be picked.' }),
      };
    }
    case 'secret':
      // the key itself is never on a screen: the page says whether one is set, and takes a new one
      return { ...base, kind: 'secret', value: held.set ? 'Set' : 'Not set', change: set(held.set ? `Replace the key of ${spec.label}` : `Set the key of ${spec.label}`) };
    default:
      return { ...base, kind: SETTING_CONTROLS[spec.type] as 'text' | 'color' | 'time', value: String(value), change: set(`Change ${spec.label}`) };
  }
}

/** Whether a settings item matches what was typed (its name, its hint, its section and what it is on). Pure. */
export function itemMatches(item: { label: string; hint?: string; value?: unknown; kind?: string }, section: string, text: string): boolean {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [item.label, item.hint ?? '', section, item.kind === 'secret' || typeof item.value === 'boolean' ? '' : String(item.value ?? '')].join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}

/**
 * A page as it shows with a search or with only what differs: sections that hold nothing are left out, a setting
 * found shows whatever its level, and the page says how many differ. Pure.
 */
export function pageView(
  screen: SettingsPageScreen, find: { text: string; changedOnly: boolean }, win: string,
  /** the commands its search runs (the desktop's page has its own) */
  cmds: { find: string; changed: string } = { find: PAGE_COMMANDS.find, changed: PAGE_COMMANDS.changed },
): SettingsPageScreen {
  const text = find.text.trim();
  const filtering = !!text || find.changedOnly;
  let count = 0;
  let found = 0;
  const sections: SettingsSection[] = [];
  for (const s of screen.sections) {
    const all = s.settings as unknown as ListedItem[];
    count += all.filter((i) => i.changed === true).length;
    const hits = !filtering ? all : all.filter((i) => (!find.changedOnly || i.changed === true) && itemMatches(i, s.label, text)).map((i) => ({ ...i, shown: true }));
    found += hits.length;
    if (filtering && !hits.length) continue;
    sections.push({ ...s, settings: hits as unknown as SettingsItem[] });
  }
  const args = { app: win };
  const none = !filtering || found ? undefined
    : text && find.changedOnly ? `No setting that differs from its default matches "${text}". Clear the search to see every setting.`
      : text ? `No setting matches "${text}". Try another word, or clear the search.`
        : 'Every setting is on its default. Show every setting to change one.';
  return {
    ...screen, sections,
    differs: { count, words: count ? `${plural(count, 'setting')} ${count === 1 ? 'differs' : 'differ'} from ${count === 1 ? 'its default' : 'their defaults'}` : 'Every setting is on its default' },
    search: {
      text, changedOnly: find.changedOnly, placeholder: 'Search settings', address: `${screen.address}/setting:search`, found,
      find: { id: 'find', label: 'Search settings', command: command(cmds.find), args, address: `${screen.address}/setting:search` },
      ...(none ? { none } : {}),
      clear: { id: 'find-clear', label: find.changedOnly && !text ? 'Show every setting' : 'Clear the search', command: command(find.changedOnly && !text ? cmds.changed : cmds.find), args: find.changedOnly && !text ? { ...args, on: false } : { ...args, text: '' }, address: `${screen.address}/button:find-clear` },
      only: { id: 'only-changed', label: 'Changed only', hint: find.changedOnly ? 'Show every setting again' : 'Show only the settings that differ from their defaults', on: find.changedOnly, command: command(cmds.changed), args: { ...args, on: !find.changedOnly }, address: `${screen.address}/button:only-changed` },
    },
  };
}

/* ================================================================== the settings pages of every owner */

export function createSettingsPages(o: {
  shell: AmberxShell;
  /** every app's own settings screen (amberx-app-settings@1): the pages are made on top of it */
  settings: AppSettings;
  /** everything that has a page, asked every time: an app or plugin installed later has its page at once */
  owners: () => SettingsOwner[];
  store?: ShellStoreSource;
  /** the shell's skin preview (amberx-skin-preview@1), asked when it is used: what the Appearance box picks from */
  skins?: () => DeskSkins | null | undefined;
  /** the desktop's tips (desktop-tips@1): whose desktop this is (none = the owner's), the owner's say for everybody else, axHub's address */
  tips?: { who?: TipPerson; policy?: Pick<TipsPolicy, 'get'> & Partial<Pick<TipsPolicy, 'set'>>; hub?: () => string };
  /** the desktop's own widgets (desktop-widgets@1: assets of the type `desktop-widget`, as the host read them); the ones apps and plugins ship come from their manifests */
  widgets?: { own?: () => DesktopWidget[] };
}): SettingsPages {
  const { shell, settings } = o;
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  const has = (id: string) => shell.commands().some((c) => c.id === id);

  /** the plugin whose page shows in an app's window (a plugin of an app has no window of its own) */
  const showing = new Map<string, string>();
  /** what is typed in a window's settings search, and whether only what differs shows */
  const finds = new Map<string, { text: string; changedOnly: boolean }>();
  /** where each plugin opens, as last read from axHub */
  const opens = new Map<string, OpensIn>();
  let placeOpen = false;
  /**
   * The pages that came up by themselves, by window: whether the window was made for the page (else it was put away
   * before), and whether the Settings place was open under it. When the page closes the window is closed again (or
   * put away again), so no window anybody did not ask for is left behind.
   */
  const alone = new Map<string, { made: boolean; place: boolean }>();
  /** putting things back after such a page closed: every look waits for it */
  let settling: Promise<void> = Promise.resolve();
  const windowsOf = async (win: string) => (await shell.workspace()).windows.filter((w) => w.app === win);
  const putBack = async (win: string, was: { made: boolean }) => {
    for (const w of await windowsOf(win)) {
      if (was.made) await shell.run('amberx.window.close', { window: w.key ?? w.app });
      else if (!w.minimized) await shell.run('amberx.window.minimize', { window: w.key ?? w.app });
    }
  };
  const closedAlone = (win: string) => {
    const was = alone.get(win);
    if (!was) return;
    alone.delete(win);
    settling = settling.then(() => putBack(win, was)).catch(() => undefined);
  };
  /** what is typed in the search of the Settings place */
  let placeFind = '';

  const owners = (): SettingsOwner[] => {
    let list: SettingsOwner[] = [];
    try { list = o.owners(); } catch { list = []; }
    const installed = new Map(shell.apps().map((a) => [a.id, a]));
    // only what is installed in the shell has a page; a plugin of an app that is gone is gone with it
    return list.filter((x) => installed.has(x.id) && (x.kind === 'app' || !x.app || installed.has(x.app)));
  };
  const ownerOf = (id: string) => owners().find((x) => x.id === id);
  const listOf = (ow: SettingsOwner) => settingsListOf(ow.manifest);

  const store = (ow: SettingsOwner): ShellStore => {
    const owner = pageStoreOwner(ow);
    const s = o.store ? o.store(owner) : shell.db ? shell.db.store(owner) : null;
    if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: settings cannot be saved');
    return s;
  };
  const unavailable = (e: unknown) => (e instanceof ShellError && e.code === 'not_available') || (e as { code?: unknown } | null)?.code === 'unavailable';
  const doc = async (ow: SettingsOwner, path: string): Promise<Record<string, unknown>> => {
    try { const d = await store(ow).value(path, null); return isObj(d) ? d : {}; } catch (e) { if (unavailable(e)) return {}; throw e; }
  };
  const save = async (ow: SettingsOwner, path: string, rows: Record<string, unknown>) => {
    const s = store(ow);
    if (Object.keys(rows).length) await s.set(path, rows);
    else if ((await s.value(path, null)) !== null) await s.delete(path);
  };

  /* ---------------- the values ---------------- */

  /** An app's listed values as saved: only what its list names, of the right kind, and different from the default. */
  const appRows = async (ow: SettingsOwner): Promise<Record<string, SettingValue>> => {
    const d = await doc(ow, LISTED_DOC);
    return Object.fromEntries(listOf(ow).settings.filter((s) => s.key in d && !listedValueProblem(s, d[s.key]) && !sameSettingValue(d[s.key], s.default)).map((s) => [s.key, d[s.key] as SettingValue]));
  };
  /** Every listed setting of an owner with what it is on now; a key only as set or not. */
  const held = async (ow: SettingsOwner): Promise<Record<string, HeldValue>> => {
    const specs = listOf(ow).settings;
    if (!specs.length) return {};
    if (ow.kind === 'plugin') {
      // a plugin's settings are its own: asked of the loader's command, which never sends a key
      const r = await shell.run(`${ow.id}.settings`, { quiet: true });
      const rows = r.ok && Array.isArray(r.settings) ? (r.settings as Array<{ key: string; value: SettingValue; set?: boolean }>) : [];
      return Object.fromEntries(specs.map((s) => { const row = rows.find((x) => x.key === s.key); return [s.key, row ? { value: row.value, ...(s.type === 'secret' ? { set: row.set === true } : {}) } : { value: s.default }]; }));
    }
    const rows = await appRows(ow);
    return Object.fromEntries(specs.map((s) => [s.key, s.type === 'secret' ? { value: '', set: s.key in rows } : { value: s.key in rows ? rows[s.key]! : s.default }]));
  };
  const differs = (ow: SettingsOwner, h: Record<string, HeldValue>) => listOf(ow).settings.filter((s) => (s.type === 'secret' ? h[s.key]?.set === true : !sameSettingValue(h[s.key]?.value, s.default)));

  const specOf = (ow: SettingsOwner, named: unknown): ListedSetting => {
    const specs = listOf(ow).settings;
    const w = cleanPhrase(named);
    const hit = specs.find((s) => s.key === named) ?? specs.find((s) => cleanPhrase(s.label) === w || cleanPhrase(s.key) === w) ?? (w ? specs.filter((s) => cleanPhrase(s.label).includes(w)) : []).find((_s, _i, all) => all.length === 1);
    if (!hit) throw new ShellError('not_available', `${ow.label} has no setting "${String(named ?? '')}"${specs.length ? `. It has: ${specs.map((s) => s.label).join(', ')}.` : '.'}`);
    return hit;
  };
  /** Change one listed setting; answers what it is on now (a key: only that one is set). */
  const setValue = async (ow: SettingsOwner, spec: ListedSetting, raw: unknown): Promise<SettingValue> => {
    if (ow.kind === 'plugin') {
      const r = await shell.run(`${ow.id}.settings.set`, { key: spec.key, value: raw });
      if (!r.ok) throw new ShellError(r.code, r.message);
      return r.value as SettingValue;
    }
    const v = coerceListedValue(spec, raw);
    const problem = listedValueProblem(spec, v);
    if (problem) throw new ShellError('invalid', problem);
    const rows = await appRows(ow);
    if (sameSettingValue(v, spec.default)) delete rows[spec.key]; else rows[spec.key] = v as SettingValue;
    await save(ow, LISTED_DOC, rows);
    return spec.type === 'secret' ? '' : (v as SettingValue);
  };
  const resetValues = async (ow: SettingsOwner, spec?: ListedSetting): Promise<void> => {
    if (ow.kind === 'plugin') {
      if (!listOf(ow).settings.length) return;
      const r = await shell.run(`${ow.id}.settings.reset`, spec ? { key: spec.key } : {});
      if (!r.ok) throw new ShellError(r.code, r.message);
      return;
    }
    const rows = spec ? await appRows(ow) : {};
    if (spec) delete rows[spec.key];
    await save(ow, LISTED_DOC, rows);
  };

  /* ---------------- where a plugin opens ---------------- */

  const placement = async (ow: SettingsOwner): Promise<OpensIn> => {
    const choices = opensChoices(ow);
    if (choices.length === 1) return choices[0]!;
    const known = opens.get(ow.id);
    if (known) return known;
    const saved = (await doc(ow, PAGE_DOC))[OPENS_IN_KEYS.placement];
    const pick = choices.includes(saved as OpensIn) ? (saved as OpensIn) : opensDefault(ow);
    opens.set(ow.id, pick);
    return pick;
  };
  const iconShown = async (ow: SettingsOwner): Promise<boolean> => {
    const desk = await shell.desktop();
    return desk.tiles.some((t) => t.id === ow.id);
  };
  /** A plugin of an app with a screen of its own (it answers `<id>.screen`): it may have an icon on the desktop. */
  const ownWindow = (ow: SettingsOwner) => ow.kind === 'plugin' && !!ow.app && shell.apps().some((a) => a.id === ow.id && a.screen === true);
  /** Whether an owner is offered Show on desktop: a plugin on its own, or a plugin of an app with a screen of its own. */
  const iconOffered = (ow: SettingsOwner) => hasScreen(ow) && (!ow.app || ownWindow(ow));
  /** Its icon is on unless it was taken off: a plugin on its own, or one whose manifest says `desktop`. */
  const iconDefault = (ow: SettingsOwner) => !ow.app || shell.apps().some((a) => a.id === ow.id && a.desktop === true);
  /** The Show on desktop switch of an owner. */
  const iconItem = async (ow: SettingsOwner, base: { level: SettingsLevel; shown: boolean; owner: string }, id: string): Promise<ListedItem> => {
    const win = pageWindow(ow);
    const on = await iconShown(ow);
    const def = iconDefault(ow);
    const iconKey = `${ow.id}.${OPENS_IN_KEYS.icon}`;
    const host = ow.app ? ownerOf(ow.app)?.label ?? ow.app : '';
    return {
      ...base, key: iconKey, setting: OPENS_IN_KEYS.icon, kind: 'switch', label: 'Show on desktop', value: on, changed: on !== def, default: def ? 'On' : 'Off',
      hint: on
        ? `${ow.label} has its icon on the desktop${host ? `: it opens in its own window, and stays in the nav of ${host}` : ''}.`
        : host
          ? `${ow.label} has no icon on the desktop. It still opens from the nav of ${host} and by voice.`
          : `${ow.label} has no icon on the desktop. It still opens by voice, from the dock when it is pinned, and from Settings.`,
      address: settingAddress(win, iconKey), part: settingsPart(id, OPENS_IN_KEYS.icon),
      flip: { id: `icon-${ow.id}`, label: on ? `Take ${ow.label} off the desktop` : `Put ${ow.label} on the desktop`, command: command(PAGE_COMMANDS.icon), args: { owner: ow.id, on: !on }, address: settingAddress(win, iconKey) },
      ...(on !== def ? { reset: { id: `reset-${dashed(iconKey)}`, label: 'Reset', hint: def ? `Put ${ow.label} back on the desktop` : `Take ${ow.label} off the desktop again`, command: command(PAGE_COMMANDS.icon), args: { owner: ow.id, on: def }, address: settingsButtonAddress(win, 'reset-icon') } } : {}),
    };
  };

  /* ---------------- sections ---------------- */

  const fileName = async (ow: SettingsOwner, id: unknown): Promise<string> => {
    if (typeof id !== 'string' || !id || !has('amberx.files.get')) return '';
    const r = await shell.run('amberx.files.get', { owner: pageStoreOwner(ow), id });
    return r.ok && isObj(r.file) && typeof r.file.name === 'string' ? r.file.name : '';
  };
  /** The sections of the settings an owner lists itself. */
  const listedSections = async (ow: SettingsOwner, shown: (l: SettingsLevel) => boolean): Promise<SettingsSection[]> => {
    const specs = listOf(ow).settings;
    if (!specs.length) return [];
    const h = await held(ow);
    const canFile = has('amberx.files.upload.begin');
    const out: SettingsSection[] = [];
    for (const sec of settingSections(specs)) {
      const id = `${ow.id}-${sec.id}`;
      const items: ListedItem[] = [];
      for (const spec of sec.settings) {
        const v = h[spec.key] ?? { value: spec.default };
        items.push(listedItem(ow, spec, v, shown(spec.level as SettingsLevel), id, { canFile, ...(spec.type === 'file' ? { fileName: await fileName(ow, v.value) } : {}) }));
      }
      out.push({ id, label: sec.label, part: settingsPart(id), settings: items as unknown as SettingsItem[] });
    }
    return out;
  };
  /** Opens in: where a plugin with a screen opens, and its icon on the desktop. */
  const opensSection = async (ow: SettingsOwner, shown: (l: SettingsLevel) => boolean): Promise<SettingsSection[]> => {
    if (!hasScreen(ow)) return [];
    const win = pageWindow(ow);
    const sec = SETTINGS_SECTIONS.opens;
    const id = `${ow.id}-${sec.id}`;
    const key = `${ow.id}.${OPENS_IN_KEYS.placement}`;
    const choices = opensChoices(ow);
    const now = await placement(ow);
    const words = (c: OpensIn) => OPENS_IN.find((x) => x.id === c)!;
    const base = { level: 'simple' as SettingsLevel, shown: shown('simple'), owner: ow.id };
    if (choices.length === 1) {
      const host = ownerOf(ow.app ?? '')?.label ?? ow.app ?? '';
      const own = iconOffered(ow);
      const item: ListedItem = {
        ...base, key, setting: OPENS_IN_KEYS.placement, kind: 'info', label: 'Where it opens', value: `Inside ${host}`, changed: false, default: `Inside ${host}`,
        hint: own
          ? `${ow.label} is a screen of ${host}, reached from its nav. With Show on desktop on, its icon opens it in a window of its own too.`
          : `${ow.label} is a screen of ${host}, reached from its menu. It has no window or desktop icon of its own.`,
        address: settingAddress(win, key), part: settingsPart(id, OPENS_IN_KEYS.placement),
      };
      const list: ListedItem[] = own ? [item, await iconItem(ow, base, id)] : [item];
      return [{ id, label: sec.label, part: settingsPart(id), settings: list as unknown as SettingsItem[] }];
    }
    const changed = now !== opensDefault(ow);
    const pick: ListedItem = {
      ...base, key, setting: OPENS_IN_KEYS.placement, kind: 'segmented', label: 'Where it opens', hint: words(now).hint, value: now, changed, default: words(opensDefault(ow)).label,
      address: settingAddress(win, key), part: settingsPart(id, OPENS_IN_KEYS.placement),
      options: choices.map((c) => ({ id: c, label: words(c).label, hint: words(c).hint, on: c === now, command: command(PAGE_COMMANDS.opens), args: { owner: ow.id, in: c }, address: settingsButtonAddress(win, `opens-${c}`) })),
      ...(changed ? { reset: { id: `reset-${dashed(key)}`, label: 'Reset', hint: `Open ${ow.label} in ${words(opensDefault(ow)).label.toLowerCase()} again`, command: command(PAGE_COMMANDS.opens), args: { owner: ow.id, in: opensDefault(ow) }, address: settingsButtonAddress(win, 'reset-opens') } } : {}),
    };
    const icon = await iconItem(ow, base, id);
    return [{ id, label: sec.label, part: settingsPart(id), settings: [pick, icon] as unknown as SettingsItem[] }];
  };
  /** An app's page lists its plugins, each with the way to its own page. */
  const pluginsSection = (ow: SettingsOwner, shown: (l: SettingsLevel) => boolean): SettingsSection[] => {
    if (ow.kind !== 'app') return [];
    const mine = owners().filter((p) => p.kind === 'plugin' && p.app === ow.id);
    if (!mine.length) return [];
    const sec = SETTINGS_SECTIONS.plugins;
    const id = `${ow.id}-${sec.id}`;
    const items = mine.map((p): ListedItem => {
      const list = listOf(p);
      const key = `${p.id}.page`;
      return {
        key, owner: p.id, setting: 'page', kind: 'action', label: `${p.label} settings`, value: '', changed: false, default: '', level: 'simple', shown: shown('simple'),
        hint: list.settings.length ? `${p.label}: ${plural(list.settings.length, 'setting')} of its own.` : `${p.label}: ${list.none || 'no settings of its own.'}`,
        address: settingAddress(pageWindow(ow), key), part: settingsPart(id, p.id),
        action: { id: `page-${p.id}`, label: `${p.label} settings`, hint: `Open the settings of ${p.label}`, command: command(PAGE_COMMANDS.show), args: { owner: p.id }, address: settingsButtonAddress(pageWindow(ow), `page-${p.id}`) },
      };
    });
    return [{ id, label: sec.label, part: settingsPart(id), settings: items as unknown as SettingsItem[] }];
  };

  const sections = async (app: ShellApp, shown: (l: SettingsLevel) => boolean): Promise<SettingsSection[]> => {
    const ow = ownerOf(app.id);
    if (!ow) return [];
    return [...await listedSections(ow, shown), ...pluginsSection(ow, shown), ...await opensSection(ow, shown)];
  };

  /* ---------------- pages ---------------- */

  const levelShown = (screen: AppSettingsScreen) => {
    const rank = (l: string) => screen.levels.findIndex((x) => x.id === l);
    return (l: SettingsLevel) => rank(screen.level) >= screen.levels.length - 1 || rank(l) <= rank(screen.level);
  };
  /** The page of a plugin of an app: its own sections, in its app's window, with the app's level toolbar. */
  const pluginPage = async (ow: SettingsOwner, host: AppSettingsScreen): Promise<SettingsPageScreen> => {
    const win = pageWindow(ow);
    const hostLabel = ownerOf(win)?.label ?? win;
    const shown = levelShown(host);
    const list = listOf(ow);
    const listed = await listedSections(ow, shown);
    // on the desktop it has no Appearance: its app has none there. Where its app is opened on its own it wears its
    // app's look: the app's two Appearance settings are here, and a change changes the app
    const look = host.sections.find((s) => s.id === SETTINGS_SECTIONS.appearance.id);
    const appearance: SettingsSection[] = look ? [{
      ...look,
      settings: look.settings.map((i) => ({ ...i, hint: `${ow.label} is shown inside ${hostLabel} and wears its look: a change here changes ${hostLabel}.` })),
    }] : [];
    const reset: SettingsSection[] = list.settings.length ? [{
      id: `${ow.id}-reset`, label: 'Reset', part: settingsPart(`${ow.id}-reset`),
      settings: [{
        key: `${ow.id}.reset`, owner: ow.id, setting: 'reset', kind: 'action', label: `Reset ${ow.label} settings`, value: '', changed: false, default: '', level: 'simple', shown: shown('simple'),
        hint: `Every setting of ${ow.label} back to its default.`, address: settingAddress(win, `${ow.id}.reset`), part: settingsPart(`${ow.id}-reset`, 'reset'),
        action: { id: `reset-${ow.id}`, label: `Reset ${ow.label} settings`, hint: `Every setting of ${ow.label} back to its default`, command: command(PAGE_COMMANDS.restore), args: { owner: ow.id }, address: settingsButtonAddress(win, `reset-${ow.id}`), confirm: `Put every setting of ${ow.label} back to its default?` },
      } as ListedItem as unknown as SettingsItem],
    }] : [];
    return {
      ...host, open: true, label: `${ow.label} settings`,
      sections: [...listed, ...appearance, ...await opensSection(ow, shown), ...reset],
      close: { id: 'close', label: 'Back', hint: `Back to ${hostLabel}`, command: command(PAGE_COMMANDS.hide), args: { app: win }, address: settingsButtonAddress(win, 'close') },
      owner: { id: ow.id, label: ow.label, kind: ow.kind, app: win }, placement: await placement(ow), menu: [],
      ...(list.settings.length ? {} : { none: list.none || `${ow.label} has no settings of its own.` }),
    };
  };
  const pageOf = async (win: string, base: AppSettingsScreen): Promise<SettingsPageScreen> => {
    const plugin = showing.get(win);
    const shownPlugin = plugin ? ownerOf(plugin) : undefined;
    if (plugin && !shownPlugin) showing.delete(win);
    const ow = ownerOf(win);
    const mine = owners().filter((x) => x.kind === 'plugin' && x.app === win);
    const menu: SettingsMenuItem[] = [
      { id: 'settings', label: `${ow?.label ?? win} settings`, command: 'amberx.settings.open', args: { app: win }, address: settingsButtonAddress(win, 'menu-settings') },
      ...(mine.length ? [{ id: 'plugins', label: 'Plugin settings', items: mine.map((x) => ({ id: x.id, label: `${x.label} settings`, command: command(PAGE_COMMANDS.show), args: { owner: x.id }, address: settingsButtonAddress(win, `menu-page-${x.id}`) })) }] : []),
      { id: 'all', label: 'All settings', command: command(PAGE_COMMANDS.all), args: {}, address: settingsButtonAddress(win, 'menu-all') },
    ];
    const page: SettingsPageScreen = shownPlugin ? { ...await pluginPage(shownPlugin, base), menu } : {
      ...base, menu, owner: { id: win, label: ow?.label ?? win, kind: ow?.kind ?? 'app' }, placement: ow ? await placement(ow) : 'window',
      ...(ow && !listOf(ow).settings.length && listOf(ow).none ? { none: listOf(ow).none } : {}),
    };
    if (!page.open) return page;
    const by = alone.get(win);
    const seen = by ? { ...page, alone: { made: by.made }, close: { ...page.close, hint: by.place ? 'Back to Settings' : 'Back to the desktop' } } : page;
    return pageView(seen, finds.get(win) ?? { text: '', changedOnly: false }, win);
  };

  const views = async (windows: ReadonlyArray<{ app: string }>): Promise<Record<string, AppSettingsScreen>> => {
    await settling;
    // a window that was closed takes the page that showed in it, and its search, with it (asked about every window
    // there is: a look at one window says nothing about the others)
    const have = new Set((await shell.workspace()).windows.map((w) => w.app));
    for (const w of windows) have.add(w.app);
    for (const id of [...showing.keys()]) if (!have.has(id)) showing.delete(id);
    for (const id of [...alone.keys()]) if (!have.has(id)) alone.delete(id);
    for (const id of [...finds.keys()]) if (!have.has(id)) finds.delete(id);
    const base = await settings.views(windows);
    const out: Record<string, AppSettingsScreen> = {};
    for (const [app, screen] of Object.entries(base)) {
      out[app] = await pageOf(app, screen);
      if (!out[app]!.open) finds.delete(app);
    }
    return out;
  };

  /* ---------------- commands ---------------- */

  /** The owner a command is about: the one named, else the one whose page shows on top, else the app on top. */
  const target = (named: unknown): SettingsOwner => {
    const all = owners();
    if (named !== undefined && named !== null && String(named).trim()) {
      const w = cleanPhrase(named).replace(/^the\s+/, '').replace(/\s+(?:plugin|app)$/, '');
      const hit = all.find((x) => x.id === named) ?? all.find((x) => cleanPhrase(x.label) === w || cleanPhrase(x.id) === w);
      if (!hit) throw new ShellError('not_available', `Nothing called "${String(named)}" is installed. Say "all settings" to see what has a settings page.`);
      return hit;
    }
    const top = shell.state().app;
    const hit = top ? ownerOf(showing.get(top) ?? top) : undefined;
    if (!hit) throw new ShellError('invalid', 'Say whose settings: nothing is open on top.');
    return hit;
  };
  const windowArg = (args: Record<string, unknown>): string => (typeof args.app === 'string' && args.app ? args.app : pageWindow(target(args.owner)));
  const pageNow = async (win: string): Promise<SettingsPageScreen | null> => {
    const v = await views([{ app: win }]);
    return (v[win] as SettingsPageScreen | undefined) ?? null;
  };
  /** Open an owner's page: its window comes to the top with the page in it. */
  const show = async (ow: SettingsOwner) => {
    const win = pageWindow(ow);
    await settling;
    // a window that is not in sight (not open, or put away) does not come up for its page: the page shows by itself,
    // over the Settings place when it was asked for there, and goes without leaving a window behind
    const before = await windowsOf(win);
    const byItself = alone.has(win) || !before.some((w) => !w.minimized);
    const fresh = byItself && !alone.has(win);
    if (fresh) alone.set(win, { made: before.length === 0, place: placeOpen });
    if (!byItself) placeOpen = false;
    try { return await openPage(ow, win); } catch (e) { if (fresh) closedAlone(win); throw e; }
  };
  const openPage = async (ow: SettingsOwner, win: string) => {
    if (ow.kind === 'plugin' && ow.app) {
      // the app's own settings screen is what the page is drawn in: it opens, then shows the plugin's page
      const r = await shell.run('amberx.settings.open', { app: win });
      if (!r.ok) throw new ShellError(r.code, r.message);
      showing.set(win, ow.id);
    } else {
      showing.delete(win);
      const r = await shell.run('amberx.settings.open', { app: win });
      if (!r.ok) throw new ShellError(r.code, r.message);
    }
    finds.delete(win);
    const now = await pageNow(win);
    // one settings dialog at a time: a page that came up by itself and was replaced by this one is put back too
    for (const id of [...alone.keys()]) if (id !== win && !(await settings.screen(id))?.open) closedAlone(id);
    await settling;
    return { app: win, owner: ow.id, settings: now };
  };
  const yes = (v: unknown, fallback: boolean): boolean => {
    if (typeof v === 'boolean') return v;
    const w = cleanPhrase(v).split(' ')[0] ?? '';
    return ['on', 'true', 'yes', 'show', 'shown', 'put', 'only'].includes(w) ? true : ['off', 'false', 'no', 'hide', 'hidden', 'take', 'remove', 'every', 'all'].includes(w) ? false : fallback;
  };

  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:settings-page-${fn}`;
  const specs: ShellCommandSpec[] = [
    {
      id: PAGE_COMMANDS.show, label: 'Open the settings page of an app or a plugin', group: 'Settings', address: at('show'),
      phrases: ['show the settings of *', 'settings page of *', '* settings page', 'open the settings page of *'],
      run: async (args) => show(target(args.owner ?? args.words)),
    },
    {
      id: PAGE_COMMANDS.hide, label: 'Close a plugin\'s settings page', group: 'Settings', address: at('hide'),
      phrases: ['close the plugin settings', 'back to the app', 'close the settings page'],
      run: async (args) => {
        const win = typeof args.app === 'string' && args.app ? args.app : shell.state().app ?? '';
        if (!win) throw new ShellError('invalid', 'No settings page is open on top.');
        showing.delete(win);
        finds.delete(win);
        const r = await shell.run('amberx.settings.close', { app: win });
        if (!r.ok) throw new ShellError(r.code, r.message);
        await settling;
        return { app: win, settings: await pageNow(win) };
      },
    },
    {
      // "change the setting row height to comfortable": the setting of what is on top, or `owner`
      id: PAGE_COMMANDS.set, label: 'Change a setting', group: 'Settings', address: at('set'),
      phrases: ['change the setting *', 'set the setting *'],
      run: async (args, ctx) => {
        let key = args.key, value = args.value;
        if (key === undefined && typeof args.words === 'string') {
          const cut = args.words.lastIndexOf(' to ');
          if (cut > 0) { key = args.words.slice(0, cut); value = args.words.slice(cut + 4); }
        }
        const ow = target(args.owner);
        const spec = specOf(ow, key);
        if (value === undefined) throw new ShellError('invalid', `Say what ${spec.label} becomes: "change the setting ${spec.label.toLowerCase()} to …".`);
        const now = await setValue(ow, spec, value);
        if (ow.kind === 'app') ctx.emit(LISTED_EVENT, { owner: ow.id, key: spec.key });
        const secret = spec.type === 'secret';
        return { owner: ow.id, key: spec.key, value: secret ? '' : now, ...(secret ? { set: value !== '' } : {}), message: secret ? `The key of ${spec.label} is kept on axHub.` : `${spec.label}: ${settingValueWords(spec, now)}.`, settings: await pageNow(pageWindow(ow)) };
      },
    },
    {
      // one setting back to its default (Undo brings it back), or with no key all of them, after a question
      id: PAGE_COMMANDS.restore, label: 'Put a setting back to its default', group: 'Settings', address: at('restore'),
      phrases: ['reset the setting *', 'put the setting * back', 'default for the setting *'],
      run: async (args, ctx) => {
        const said = cleanPhrase(args.words).split(' ').filter(Boolean);
        const confirmed = args.confirm === true || CONFIRM_WORDS.includes(said[0] ?? '');
        const ow = target(args.owner);
        const win = pageWindow(ow);
        const named = args.key ?? (typeof args.words === 'string' ? (CONFIRM_WORDS.includes(said[0] ?? '') ? said.slice(1).join(' ') : args.words) : undefined);
        const h = await held(ow);
        if (named === undefined || named === '') {
          const n = differs(ow, h).length;
          if (!n) return { owner: ow.id, reset: false, message: `Every setting of ${ow.label} is on its default already.`, settings: await pageNow(win) };
          if (!confirmed) return { owner: ow.id, needsConfirm: true, message: `Put ${plural(n, 'setting')} of ${ow.label} back to ${n === 1 ? 'its default' : 'their defaults'}? Press it again to do it.`, settings: await pageNow(win) };
          await resetValues(ow);
          if (ow.kind === 'app') ctx.emit(LISTED_EVENT, { owner: ow.id });
          return { owner: ow.id, reset: true, message: `The settings of ${ow.label} are back on their defaults.`, settings: await pageNow(win) };
        }
        const spec = specOf(ow, named);
        const was = h[spec.key];
        const changed = spec.type === 'secret' ? was?.set === true : !sameSettingValue(was?.value, spec.default);
        if (!changed) return { owner: ow.id, key: spec.key, reset: false, message: `${spec.label} is on its default already.`, settings: await pageNow(win) };
        // a key and a file cannot be brought back by Undo, so they are asked for first
        const asks = spec.type === 'secret' || spec.type === 'file';
        if (asks && !confirmed) return { owner: ow.id, key: spec.key, needsConfirm: true, message: spec.type === 'secret' ? `Remove the key of ${spec.label}? It cannot be brought back. Press it again to do it.` : `Take the file off ${spec.label}? Press it again to do it.`, settings: await pageNow(win) };
        await resetValues(ow, spec);
        if (ow.kind === 'app') ctx.emit(LISTED_EVENT, { owner: ow.id, key: spec.key });
        const message = `${spec.label} is back on its default (${settingValueWords(spec, spec.default)}).`;
        return {
          owner: ow.id, key: spec.key, reset: true, message,
          // what a port says with its Undo: the shell's own command that puts the value back (`amberx.<undo.command>`)
          ...(asks ? {} : { said: message, undo: { label: 'Undo', command: PAGE_COMMANDS.set, args: { owner: ow.id, key: spec.key, value: was!.value } } }),
          settings: await pageNow(win),
        };
      },
    },
    {
      id: PAGE_COMMANDS.find, label: 'Search the settings', group: 'Settings', address: at('find'),
      phrases: ['search the settings for *', 'find the setting *', 'search settings for *', 'clear the settings search'],
      run: async (args) => {
        const win = windowArg(args);
        const text = String(args.text ?? args.words ?? '').slice(0, 80);
        const was = finds.get(win) ?? { text: '', changedOnly: false };
        finds.set(win, { ...was, text });
        const page = await pageNow(win);
        return { app: win, text, found: page?.search?.found ?? 0, settings: page };
      },
    },
    {
      id: PAGE_COMMANDS.changed, label: 'Show only the settings that differ from their defaults', group: 'Settings', address: at('changed'),
      phrases: ['show only changed settings', 'show the changed settings', 'which settings are changed', 'show every setting', 'show all the settings'],
      run: async (args) => {
        const win = windowArg(args);
        const was = finds.get(win) ?? { text: '', changedOnly: false };
        // by voice the words say which: "show only changed settings" or "show every setting"
        const said = cleanPhrase(args.words ?? '');
        const on = typeof args.on === 'boolean' ? args.on : said ? !/\b(every|all)\b/.test(said) : !was.changedOnly;
        finds.set(win, { ...was, changedOnly: on });
        const page = await pageNow(win);
        return { app: win, changedOnly: on, message: page?.differs?.words ?? '', settings: page };
      },
    },
    {
      id: PAGE_COMMANDS.opens, label: 'Pick where a plugin opens', group: 'Settings', address: at('opens'),
      phrases: ['opens in *', 'open it in *', 'open this in *'],
      run: async (args) => {
        const ow = target(args.owner);
        const choices = opensChoices(ow);
        const w = cleanPhrase(args.in ?? args.words).replace(/^(?:a|an|its|the)\s+/, '').replace(/^own\s+/, '');
        const pick = OPENS_IN.find((c) => c.id === args.in) ?? OPENS_IN.find((c) => c.id === w || cleanPhrase(c.label).replace(/^(?:a|an|its own|inside an)\s+/, '') === w || (w && cleanPhrase(c.label).includes(w)));
        if (!pick) throw new ShellError('invalid', `It opens in one of: ${choices.map((c) => OPENS_IN.find((x) => x.id === c)!.label.toLowerCase()).join(', ')}.`);
        if (!hasScreen(ow)) throw new ShellError('not_available', `${ow.label} has no screen of its own to place.`);
        if (!choices.includes(pick.id)) {
          throw new ShellError('not_available', ow.app
            ? `${ow.label} is a screen of ${ownerOf(ow.app)?.label ?? ow.app}: it opens inside it and nowhere else.`
            : `${ow.label} stands on its own, so there is no app to open it inside. It opens in: ${choices.map((c) => OPENS_IN.find((x) => x.id === c)!.label.toLowerCase()).join(', ')}.`);
        }
        const rows = await doc(ow, PAGE_DOC);
        if (pick.id === opensDefault(ow)) delete rows[OPENS_IN_KEYS.placement]; else rows[OPENS_IN_KEYS.placement] = pick.id;
        await save(ow, PAGE_DOC, rows);
        opens.set(ow.id, pick.id);
        return { owner: ow.id, placement: pick.id, message: `${ow.label} opens in ${pick.label.toLowerCase()}.`, settings: await pageNow(pageWindow(ow)) };
      },
    },
    {
      id: PAGE_COMMANDS.icon, label: 'Show or hide a plugin\'s icon on the desktop', group: 'Settings', address: at('icon'),
      phrases: ['* the desktop icon', 'desktop icon *'],
      run: async (args) => {
        const ow = target(args.owner);
        if (!iconOffered(ow)) {
          throw new ShellError('not_available', ow.app
            ? `${ow.label} is a screen of ${ownerOf(ow.app)?.label ?? ow.app} with no screen of its own: it has no icon of its own on the desktop.`
            : `${ow.label} has no screen: it has no icon on the desktop.`);
        }
        const on = yes(args.on ?? args.words, !(await iconShown(ow)));
        const r = await shell.run(on ? 'amberx.tile.show' : 'amberx.tile.hide', { app: ow.id });
        if (!r.ok) throw new ShellError(r.code, r.message);
        const host = ow.app ? ownerOf(ow.app)?.label ?? ow.app : '';
        return {
          owner: ow.id, icon: on,
          message: on ? `${ow.label} is on the desktop.` : host ? `${ow.label} is off the desktop. It is still in the nav of ${host}.` : `${ow.label} is off the desktop. Say "open ${ow.label.toLowerCase()}" or use Settings to reach it.`,
          settings: await pageNow(pageWindow(ow)),
        };
      },
    },
    {
      // a file for a file setting: the upload starts in the owner's own files (amberx-files@1) and the setting holds its id
      id: PAGE_COMMANDS.file, label: 'Pick the file of a setting', group: 'Settings', address: at('file'),
      phrases: ['pick the file of the setting *'],
      run: async (args, ctx) => {
        const ow = target(args.owner);
        const spec = specOf(ow, args.key ?? args.words);
        if (spec.type !== 'file') throw new ShellError('invalid', `${spec.label} is not a file.`);
        if (typeof args.name !== 'string' || !args.name) throw new ShellError('invalid', `Pick the file on the settings page of ${ow.label}: a file cannot be said.`);
        const r = await shell.run('amberx.files.upload.begin', { owner: pageStoreOwner(ow), name: args.name, size: args.size, ...(typeof args.type === 'string' ? { type: args.type } : {}) });
        if (!r.ok) throw new ShellError(r.code, r.message);
        const upload = r.upload as { id: string };
        await setValue(ow, spec, upload.id);
        if (ow.kind === 'app') ctx.emit(LISTED_EVENT, { owner: ow.id, key: spec.key });
        return { owner: ow.id, key: spec.key, upload: r.upload };
      },
    },
    {
      id: PAGE_COMMANDS.all, label: 'Show every settings page there is', group: 'Settings', address: at('all'),
      phrases: ['all settings', 'all the settings', 'every settings page', 'list the settings pages', 'settings of everything'],
      run: async () => {
        // the place is on the desktop: the desktop shows (whatever else was drawn on it closes), then the place opens
        const r = await shell.run('amberx.desktop', {});
        if (!r.ok) throw new ShellError(r.code, r.message);
        if (!placeOpen) placeFind = '';
        placeOpen = true;
        return { place: await place() };
      },
    },
    {
      id: PAGE_COMMANDS.allFind, label: 'Search the list of settings pages', group: 'Settings', address: at('all-find'),
      phrases: ['search all settings for *', 'find the settings of *', 'clear the search of all settings'],
      run: async (args) => {
        if (!placeOpen) {
          const r = await shell.run('amberx.desktop', {});
          if (!r.ok) throw new ShellError(r.code, r.message);
          placeOpen = true;
        }
        placeFind = String(args.text ?? args.words ?? '').slice(0, 80);
        const now = await place();
        return { text: placeFind, found: now.screen?.search.found ?? 0, place: now };
      },
    },
    {
      id: PAGE_COMMANDS.allClose, label: 'Close the list of settings pages', group: 'Settings', address: at('all-close'),
      phrases: ['close all settings', 'close the settings list', 'close the list of settings'],
      run: async () => { placeOpen = false; placeFind = ''; return { place: await place() }; },
    },
  ];
  const extended = shell.extend(specs);
  if (!extended.ok) throw new ShellError(extended.code, `the settings pages could not add their commands: ${extended.message}`);

  /* ---------------- the desktop's own page (desktop-settings@1) ---------------- */

  const desk = createDesktopSettings({
    shell, store: o.store, ...(o.skins ? { skins: o.skins } : {}),
    // how a window opens, where the desktop has a choice: a plugin on its own with a screen picks its own window, a tab or a dialog
    opens: async () => {
      const out = [];
      for (const ow of owners().filter((x) => isStandalone(x) && hasScreen(x) && opensChoices(x).length > 1)) {
        out.push({ id: ow.id, label: ow.label, now: await placement(ow), choices: opensChoices(ow), byDefault: opensDefault(ow) });
      }
      return out;
    },
    openPlace: async () => { const r = await shell.run(command(PAGE_COMMANDS.all), {}); if (!r.ok) throw new ShellError(r.code, r.message); return r; },
    // the tips an app or plugin on this desktop lists in its manifest come after the desktop's own; none over the Settings place
    tips: { ...(o.tips ?? {}), shipped: () => owners().flatMap((ow) => shippedTips(ow.id, ow.manifest)), covered: () => placeOpen },
    // the widgets an app or plugin on this desktop lists in its manifest, after the desktop's own: gone with their owner
    widgets: { ...(o.widgets?.own ? { own: o.widgets.own } : {}), shipped: () => owners().flatMap((ow) => shippedWidgets(ow.id, ow.manifest)) },
  });
  const desktopRow = (): SettingsPlaceRow => ({
    id: DESKTOP_SETTINGS_OWNER, label: 'Desktop settings', icon: 'home', kind: 'Desktop', where: 'This desktop',
    words: 'The icons (their size, names, which show and their order), the wallpaper, the dock, and how windows look and open',
    changed: 0,
    open: { id: `open-${DESKTOP_SETTINGS_OWNER}`, label: 'Open settings', hint: 'Open the desktop settings', command: command(DESKTOP_SETTINGS_COMMANDS.open), args: {}, address: `${PLACE_ADDRESS}/button:open-${DESKTOP_SETTINGS_OWNER}` },
  });

  /* ---------------- the Settings place ---------------- */

  async function place(at: { covered?: boolean } = {}): Promise<SettingsPlace> {
    await settling;
    // something else took the desktop since (the skin preview): the place is closed, not left open under it
    if (at.covered) placeOpen = false;
    const toggle: SettingsOption = {
      id: 'settings-place', label: 'Settings', hint: placeOpen ? 'Close the list of settings pages' : 'Every app and plugin, with the way to its settings', on: placeOpen,
      command: command(placeOpen ? PAGE_COMMANDS.allClose : PAGE_COMMANDS.all), args: {}, address: `${DESKTOP_ADDRESS}/button:settings-place`,
    };
    if (!placeOpen) return { toggle };
    const all = owners();
    // Desktop settings is always the first row, whatever the order of the rest
    const rows: SettingsPlaceRow[] = [desktopRow()];
    // apps first, each followed by its plugins; then the plugins that stand on their own
    // (an app with no icon on the desktop has no row here either: its plugins' rows stay, each with its own page)
    const noIcon = new Set(shell.apps().filter((a) => a.kind === 'app' && a.desktop === false).map((a) => a.id));
    const ordered = [...all.filter((x) => x.kind === 'app').flatMap((a) => [...(noIcon.has(a.id) ? [] : [a]), ...all.filter((p) => p.kind === 'plugin' && p.app === a.id)]), ...all.filter(isStandalone)];
    for (const ow of ordered) {
      const list = listOf(ow);
      let changed = 0;
      try { changed = differs(ow, await held(ow)).length; } catch { changed = 0; }
      rows.push({
        id: ow.id, label: ow.label, ...(ow.icon ? { icon: ow.icon } : {}), kind: ow.kind === 'app' ? 'App' : 'Plugin',
        where: ow.kind === 'app' ? 'An app' : ow.app ? `Part of ${ownerOf(ow.app)?.label ?? ow.app}` : 'A plugin on its own',
        words: list.settings.length ? `${plural(list.settings.length, 'setting')}, ${changed ? `${changed} changed` : 'all on their defaults'}` : list.none || 'No settings of its own',
        changed,
        open: { id: `open-${ow.id}`, label: 'Open settings', hint: `Open the settings of ${ow.label}`, command: command(PAGE_COMMANDS.show), args: { owner: ow.id }, address: `${PLACE_ADDRESS}/button:open-${ow.id}` },
      });
    }
    // Appearance comes first of all, in a box of its own; a search hides it, and every row, that does not have what is typed
    const look = await desk.appearance();
    const text = placeFind.trim();
    const lookShown = matches({ label: look.label, hint: look.hint, words: 'skin theme light dark device colour color mode look' }, text);
    const found = rows.filter((r) => matches({ label: r.label, hint: `${r.kind} ${r.where} ${r.words}` }, text));
    const nothing = text && !found.length && !lookShown;
    return {
      toggle,
      screen: {
        label: 'Settings', address: PLACE_ADDRESS, hint: 'Appearance for the whole desktop, the desktop\'s own settings, then every app and plugin with its settings page. Open one here, from the gear in its window, or say "<name> settings".', rows: found,
        ...(lookShown ? { appearance: look } : {}),
        // the way back is the desktop's own command: showing the desktop closes the place (the dock's Desktop does the same)
        close: { id: 'close', label: 'Back to desktop', hint: 'Close the list of settings pages: the desktop and its icons come back.', command: 'amberx.desktop', args: {}, address: `${PLACE_ADDRESS}/button:desktop` },
        ...(rows.length > 1 || text ? {} : { empty: 'No app or plugin is installed yet, so the desktop is the only thing with settings. Install an app from the desktop and it is listed here.' }),
        search: {
          text, placeholder: 'Search settings', address: `${PLACE_ADDRESS}/setting:search`, found: found.length + (lookShown ? 1 : 0),
          find: { id: 'find', label: 'Search settings', command: command(PAGE_COMMANDS.allFind), args: {}, address: `${PLACE_ADDRESS}/setting:search` },
          clear: { id: 'find-clear', label: 'Clear the search', command: command(PAGE_COMMANDS.allFind), args: { text: '' }, address: `${PLACE_ADDRESS}/button:find-clear` },
          ...(nothing ? { none: `Nothing has "${text}" in its name. Try another word, or clear the search.` } : {}),
        },
      },
    };
  }

  /* ---------------- what leaves, leaves whole ---------------- */

  const known = new Map(owners().filter((x) => x.kind === 'app').map((x) => [x.id, x]));
  let clearing: Promise<void> = Promise.resolve();
  const idOf = (d: unknown) => (isObj(d) && typeof d.id === 'string' ? d.id : '');
  const offs = [
    shell.on('app.installed', () => { for (const x of owners()) if (x.kind === 'app') known.set(x.id, x); }),
    shell.on('app.uninstalled', (d) => {
      const id = idOf(d);
      opens.delete(id);
      for (const [win, plugin] of [...showing]) if (win === id || plugin === id) showing.delete(win);
      finds.delete(id);
      const app = known.get(id);
      if (!app) return;
      known.delete(id);
      // an app's listed values go with it (a plugin's are removed by the loader, with everything it saved)
      clearing = clearing.then(async () => { try { const s = store(app); if ((await s.value(LISTED_DOC, null)) !== null) await s.delete(LISTED_DOC); } catch { /* no store, or it is away */ } });
    }),
    // the app's own settings screen was asked for: it shows, not a plugin's page that was in its window
    shell.on(`amberx.${APP_SETTINGS_OPENED}`, (d) => { const app = isObj(d) && typeof d.app === 'string' ? d.app : ''; if (app) showing.delete(app); }),
    // a page that came up by itself was closed (its Back, a command, by voice): its window goes back to where it was
    shell.on(`amberx.${APP_SETTINGS_CLOSED}`, (d) => { const app = isObj(d) && typeof d.app === 'string' ? d.app : ''; if (app) closedAlone(app); }),
    shell.on('signed.out', () => { showing.clear(); alone.clear(); finds.clear(); placeOpen = false; placeFind = ''; desk.reset(); }),
    // the desktop was asked for (the dock's Desktop, "show the desktop", the place's own Back): the place closes
    shell.on('desktop.shown', (d) => { if ((d as { by?: unknown } | null)?.by === 'amberx.desktop') { placeOpen = false; placeFind = ''; } }),
  ];

  return Object.freeze({
    ...settings,
    pageFrame: SETTINGS_PAGE_FRAME,
    owners,
    sections,
    listed: Object.freeze({
      changed: async (appId: string) => { const ow = ownerOf(appId); return ow ? differs(ow, await held(ow)).length > 0 || (await placement(ow)) !== opensDefault(ow) : false; },
      reset: async (appId: string) => {
        const ow = ownerOf(appId);
        if (!ow) return;
        await resetValues(ow);
        if (opensChoices(ow).length > 1) { const rows = await doc(ow, PAGE_DOC); delete rows[OPENS_IN_KEYS.placement]; await save(ow, PAGE_DOC, rows); opens.delete(ow.id); }
      },
    }),
    views,
    screen: async (appId: string) => { const s = await settings.screen(appId); return s ? pageOf(appId, s) : null; },
    place,
    desktop: async () => {
      const page = await desk.screen();
      if (!page) return null;
      const f = desk.find();
      return pageView(page as unknown as SettingsPageScreen, f, DESKTOP_SETTINGS_OWNER, { find: DESKTOP_SETTINGS_COMMANDS.find, changed: DESKTOP_SETTINGS_COMMANDS.changed }) as unknown as DesktopSettingsScreen;
    },
    desktopMenu: () => desk.menu(),
    dock: () => desk.dock(),
    deskLook: (v?: { noPictures?: boolean }) => desk.look(v),
    deskLeave: () => desk.leave(),
    deskTips: () => desk.tips(),
    deskTipsOpen: () => desk.tipsOpen(),
    deskTipsShowing: () => desk.tipsShowing(),
    deskWidgets: () => desk.widgets(),
    value: async (ownerId: string, key: string) => {
      const ow = ownerOf(ownerId);
      if (!ow) throw new ShellError('not_available', `nothing called "${ownerId}" is installed`);
      const spec = specOf(ow, key);
      if (ow.kind === 'plugin') { const h = await held(ow); return h[spec.key]?.value ?? spec.default; }
      const rows = await appRows(ow);
      return spec.key in rows ? rows[spec.key]! : spec.default;
    },
    placement: async (ownerId: string) => { const ow = ownerOf(ownerId); return ow ? placement(ow) : 'window'; },
    listedLeft: async (appId: string) => {
      await clearing;
      try {
        const s = o.store ? o.store(appSettingsOwner(appId)) : shell.db ? shell.db.store(appSettingsOwner(appId)) : null;
        return s ? (await s.value(LISTED_DOC, null)) !== null : null;
      } catch (e) { if (unavailable(e)) return null; throw e; }
    },
    idle: async () => { await settings.idle(); await clearing; },
    dispose: () => { for (const off of offs) off(); desk.dispose(); settings.dispose(); },
  });
}
