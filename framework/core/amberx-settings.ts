/**
 * amberx-app-settings@1: every app on the AmberX shell has a settings screen, and no app builds it.
 *
 * It is the default settings interface (default-settings@1, `engines/default-settings.mjs`): an asset every app gets.
 * An app is installed and its settings screen is there, opened from its window, its app menu or by saying
 * "<app> settings". The app only lists what it has (its notification types, in its manifest); the framework makes
 * the page. The screen is data (`AppSettingsScreen`) a port draws with the framework's controls, kept lean:
 *
 *   no levels       every setting always shows (Brett, Dec 31 2026: "every settings interface has the simple basic
 *                   developer and administrator. I don't want that anymore. I just want everything."). There is no
 *                   level toolbar, no level command and no saved level; a level or a hidden toolbar saved before is
 *                   never read, and its row goes the next time the app's settings are saved. What only the owner
 *                   may see or change is decided by the person's rights, never by a level.
 *   Appearance      exactly two things:
 *                     Skin            one compact dropdown listing every skin the host ships (`PRESET_SKINS`), with
 *                                     Default first: the skin axHub names. A pick applies at once.
 *                     Light or dark   which side of the skin the app wears. Until one is picked it follows the device.
 *   Notifications   the app's own notification store (notification-store@1): one switch per type its manifest lists.
 *                   A type the app adds later is here by itself; an app with none says so.
 *   About           the app's name, version and build number.
 *   Reset           every setting of the app back to its default, after a question.
 *
 * Which interface draws the screen is the app's to name (Brett, Dec 31 2026): its manifest's `settingsInterface` is
 * the id of one the settings library offers (`SETTINGS_INTERFACES`: framework/libs/settings/library.json, each a
 * settings asset in framework/assets/settings). The screen then says so (`interface`), and a port draws the same
 * sections and settings with it: the long page (settings-long-page@1) is one long page with a search bar, every
 * section a collapsible container whose title opens it as a tab of the same settings window. `longPageSections` hands
 * the screen's sections to that behaviour. An app that names none, or one nobody offers, keeps the default page. The
 * app only supplies its sections and settings.
 *
 * On the desktop no app has Appearance (Brett, Dec 26 2026: "when I'm using the desktop, I don't need the appearance
 * sections in every settings interface"). A host that is the desktop makes these settings with `desktop: true`:
 *
 *   the page        the same screen without the Appearance section (`desktopSettingsLayoutOf`), for every app, every
 *                   plugin and every app added later. The look is set once, in the Appearance box at the top of the
 *                   desktop's Settings (desktop-settings@1), and everything on the desktop wears it.
 *   by voice        "dark mode" and "use the harbor skin" mean the whole desktop: the two commands hand over to the
 *                   desktop's own (`amberx.appearance.side`, `amberx.appearance.skin`).
 *   what was picked a skin or a side an app was given before is not deleted and not worn on the desktop (`looks()`
 *                   names no app there). It is still in `ownLooks()`, and it is what the app wears when it is opened
 *                   on its own, outside the desktop, where its settings keep their Appearance. A reset on the desktop
 *                   leaves it as it is.
 *
 * What the screen holds, in what order and with what words, is its mapped asset (console-assets@1, the settings-page
 * map's `amberx.app-settings`, whose layout is the default settings interface's): this file builds the data from that
 * entry and draws nothing of its own.
 *
 * Everything on the screen is a command of the shell (`amberx.settings.*`) with an address and spoken phrases, so it
 * works by voice, REST and MCP the same way it works by a tap. A command that names no app means the app on top.
 *
 * What is picked is saved on axHub and nowhere else, under the app's own owner `apps/<app id>`: one row per setting
 * in Postgres (`amberx_settings`), and the notification switches as the app's notification store
 * (`NOTIFICATIONS_DOC`); only what differs from a default is kept. Uninstalling the app removes both (`leftovers`
 * says what is still there). Which settings screen is open is the running shell's, like its windows.
 *
 * Pure: no DOM, no React, no file system. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { DESKTOP_ADDRESS, findApp, windowAddress } from './amberx-desktop';
import { skinShips, type LookAssets } from './amberx-look';
import { ShellError, type AmberxShell, type ShellApp, type ShellCommandSpec, type ShellContext, type ShellStore, type ShellStoreSource } from './amberx-shell';
import { assetRef } from './engines/asset-map.mjs';
import { APP_SETTINGS_LAYOUT, CONSOLE_ASSET_REFS, consoleAsset, type SettingsLayout } from './engines/console-assets.mjs';
import {
  DEFAULT_SETTINGS_MODES, DEFAULT_SETTING_KEYS, DEFAULT_SKIN_OPTION, NOTIFICATION_SETTINGS, aboutOf, defaultSettingsLayoutOf, defaultSettingsPartId,
  desktopSettingsLayoutOf, fillSettingsText, notificationSettingKey,
} from './engines/default-settings.mjs';
import skinsLibrary from '../libs/skins/library.json';
import { SETTINGS_INTERFACES, settingsInterface, type LongPageSectionIn, type SettingsInterface } from './engines/settings-iface-rules.mjs';
import { NOTIFICATIONS_DOC, notificationRows, notificationTypesOf, notificationValues, type NotificationType } from './engines/notification-store.mjs';

export const APP_SETTINGS_FRAME = 'amberx-app-settings@1';
/** An app's settings are rows under its own owner in the store on axHub (its plugins keep theirs under `plugins/<id>`). */
export const appSettingsOwner = (appId: string) => `apps/${appId}`;
/** The path that means "this owner's settings" (amberx-db@1: one row per key in `amberx_settings`). */
export const APP_SETTINGS_DOC = 'settings.json';
/** Where an app's notification switches are kept: its own notification store, under the same owner. */
export const APP_NOTIFICATIONS_DOC = NOTIFICATIONS_DOC;
/**
 * The skins an app may pick, in the order the dropdown lists them: the presets of the skins library
 * (`framework/libs/skins/library.json`, the files in `framework/assets/skin/`), each with a light and a dark side. The
 * skin preview (amberx-skin-preview@1) tries the same ones on. A skin is added in the library and nowhere else. The
 * starter is not one of them: it is what the shell wears until axHub names a skin, and what an app wears while it has
 * no pick and none is named. A skin Brett turned down in UI Review is in the library's `declined` list and is offered
 * nowhere (its file may stay, for the record).
 */
export const PRESET_SKINS: readonly string[] = Object.freeze([...skinsLibrary.skins.presets].filter((id) => !(skinsLibrary.skins.declined as string[]).includes(id)));
export const APP_SETTING_KEYS = Object.freeze({ skin: DEFAULT_SETTING_KEYS.skin, mode: DEFAULT_SETTING_KEYS.mode } as const);
/**
 * The rows the level toolbar saved before Dec 31 2026 (the level picked, the toolbar hidden). Never read: every
 * setting always shows. Never written: a save keeps only the settings there are now, so an old row goes with it.
 */
export const RETIRED_APP_SETTING_KEYS = Object.freeze(['level', 'levelBar'] as const);
/** What the Override axHub switch and its theme grid saved before the dropdown (read once, never written again). */
const LEGACY_KEYS = Object.freeze({ override: 'appearance.override', theme: 'appearance.theme' } as const);
/** The shell's commands for settings (registered as `amberx.<id>`). */
export const SETTINGS_COMMANDS = Object.freeze({
  open: 'settings.open', close: 'settings.close', skin: 'settings.skin', mode: 'settings.mode', notify: 'settings.notify',
  reset: 'settings.reset',
} as const);
/** Words that confirm a reset when they are said in front of it ("confirm reset settings"). */
export const SETTINGS_CONFIRM_WORDS = Object.freeze(['confirm', 'yes', 'really'] as const);
/** The event told when a setting of an app changes (`amberx.app.settings.changed`: `{ app, values }`). */
export const APP_SETTINGS_EVENT = 'app.settings.changed';
/** The event told when an app's own settings screen is opened (`amberx.app.settings.opened`: `{ app }`). */
export const APP_SETTINGS_OPENED = 'app.settings.opened';
/** Said when an app's settings screen is closed (its Back, a command, by voice): `{ app }`. */
export const APP_SETTINGS_CLOSED = 'app.settings.closed';
/** The command that opens the settings page of anything that is not an app (settings-page@1), where the host has it. */
export const SETTINGS_PAGE_SHOW = 'amberx.settings.show';
/** The desktop's own look commands (desktop-settings@1): what "use the * skin" and "* mode" hand over to on the desktop. */
export const DESKTOP_LOOK_COMMANDS = Object.freeze({ skin: 'amberx.appearance.skin', side: 'amberx.appearance.side' } as const);

/**
 * The settings interfaces an app may name (the settings library's: framework/libs/settings/library.json), registered
 * here for every app on the shell. A new interface is one more entry in the library and its asset; nothing here changes.
 */
export { SETTINGS_INTERFACES, settingsInterface, type SettingsInterface };
/** The key of an app's manifest that names the interface its settings are drawn with. */
export const SETTINGS_INTERFACE_KEY = 'settingsInterface';
/** The interface an app's manifest names, or null: none named, or one the library does not offer (the default page). */
export function settingsInterfaceOf(info: unknown): SettingsInterface | null {
  return isObj(info) ? settingsInterface(info[SETTINGS_INTERFACE_KEY]) : null;
}

/** console-control@1 addresses: the settings screen inside an app's window, a setting on it, a button of it. */
export const settingsAddress = (appId: string) => `${windowAddress(appId)}/tab:screen=settings`;
export const settingAddress = (appId: string, key: string) => `${settingsAddress(appId)}/setting:${key}`;
export const settingsButtonAddress = (appId: string, button: string) => `${settingsAddress(appId)}/button:${button}`;
/**
 * The settings screen is a mapped asset (console-assets@1: map `settings-page`, id `amberx.app-settings`): its
 * sections, their order, their labels and the words on each setting are that entry's, never this file's. Each
 * section and setting names its part of it (`settings-page:amberx.app-settings#appearance.skin`), so a skin can
 * restyle and rearrange it with no code edits.
 */
export const APP_SETTINGS_ASSET = CONSOLE_ASSET_REFS.settings;
const SETTINGS_ASSET_ID = APP_SETTINGS_ASSET.slice(APP_SETTINGS_ASSET.indexOf(':') + 1);
/** A section's (or a setting's) part of the settings-page asset, for sections other parts of the framework add. */
export const settingsPart = (section: string, key = '') => assetRef('settings-page', SETTINGS_ASSET_ID, defaultSettingsPartId(section, key));

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/* ================================================================== types */

/** The side of its skin an app wears: light, dark, or '' = not picked (it follows the device). */
export type AppSettingsMode = 'light' | 'dark' | '';

export interface AppSettingsValues {
  /** the skin the app picked for itself; '' = none: it wears the skin axHub names */
  skin: string;
  mode: AppSettingsMode;
  /** on or off for every notification type the app lists (its notification store) */
  notifications: Record<string, boolean>;
}

/** A skin as the dropdown offers it. */
export interface PresetTheme { id: string; name: string; caption: string }

/** What the framework knows about an app besides its id and label: what its manifest says. */
export interface AppSettingsInfo {
  name?: string; version?: string; build?: string; notifications?: unknown;
  /** the id of the settings interface the app's settings are drawn with (`SETTINGS_INTERFACES`); absent = the default page */
  settingsInterface?: string;
}

/** Something on the screen that is pressed: the registered command it runs, and where it is addressed. */
export interface SettingsAction {
  id: string; label: string; hint?: string; command: string; args: Record<string, unknown>; address: string;
  /** set on a press that removes something: what to ask first; the press is sent again with `confirm: true` */
  confirm?: string;
  /** a press picks a file first; the command starts its upload (amberx-files@1) and a port sends the pieces */
  file?: true;
}
/** One choice of a setting; `group` puts it under a heading in a drop-down (the Skin list: Professional, Fun, the copies). */
export interface SettingsOption extends SettingsAction { on: boolean; group?: string }

export interface SettingsItem {
  key: string;
  label: string;
  hint: string;
  /**
   * how a port draws it: `select` one compact dropdown of its options, `segmented` its options side by side,
   * `switch` on or off, `info` a label and its value (read only, with buttons beside it when it has `actions`),
   * `action` one button, `list` rows of words, each with its buttons
   */
  kind: 'select' | 'segmented' | 'switch' | 'info' | 'action' | 'list';
  /** a switch: on or off. A select or segmented: the id of the option picked ('' = none picked). Info: what it says. */
  value: boolean | string;
  address: string;
  /**
   * Retired Dec 31 2026 (settings levels). No settings screen sets or reads either: every setting always shows. The
   * keys stay in the type only because the dock's own rows (desktop-dock@1) are still typed with them.
   */
  level?: 'simple' | 'basic' | 'developer' | 'administrator';
  shown?: boolean;
  /** a switch: the command a flip runs (its `args.on` is the value it flips to) */
  flip?: SettingsAction;
  /** a select or segmented: one option per value */
  options?: SettingsOption[];
  /** an action: the button */
  action?: SettingsAction;
  /** set while it cannot be changed, with the reason; a port greys it out and shows the note */
  locked?: string;
  /** info and list: what can be pressed beside it */
  actions?: SettingsAction[];
  /** list: its rows */
  rows?: Array<{ id: string; label: string; text: string; actions: SettingsAction[] }>;
  /** its part of the settings-page asset (`settings-page:amberx.app-settings#<section>.<setting>`) */
  part: string;
}

export interface SettingsSection {
  id: string; label: string; settings: SettingsItem[];
  /** what the section says when it holds nothing (an app with no notification types) */
  note?: string;
  /** its part of the settings-page asset */
  part: string;
}

export interface AppSettingsScreen {
  $axf: typeof APP_SETTINGS_FRAME;
  app: string;
  /** "<app name> settings" */
  label: string;
  address: string;
  /** the mapped asset it is drawn from (APP_SETTINGS_ASSET) */
  asset: string;
  /** whether the screen is showing in the app's window */
  open: boolean;
  /** Appearance, Notifications, About, Reset (the asset's order); on the desktop there is no Appearance */
  sections: SettingsSection[];
  close: SettingsAction;
  /** the skin the app wears by its own pick, or null: the skin axHub names (on the desktop always null: it wears the desktop's) */
  skin: string | null;
  /** the side it wears by its own pick, or null: it follows the device (on the desktop always null) */
  mode: 'light' | 'dark' | null;
  /** the settings interface the app named (its id, asset, layout and look); absent = the default page */
  interface?: { id: string; asset: string; layout: string; style: string };
}

export interface AppSettingsLeftovers { id: string; clean: boolean; open: boolean; /** rows still saved (null = no store here to hold any) */ saved: boolean | null }

export interface AppSettings {
  readonly frame: typeof APP_SETTINGS_FRAME;
  /** whether these are the settings of apps on the desktop: no page has Appearance, and no app wears a look of its own */
  readonly onDesktop: boolean;
  /** the skins this host ships, in the order the dropdown lists them */
  presets(): PresetTheme[];
  /** an app's settings as saved on axHub; what was never picked is its default */
  values(appId: string): Promise<AppSettingsValues>;
  /** an app's settings screen, or null for something that is not an installed app */
  screen(appId: string): Promise<AppSettingsScreen | null>;
  /** the settings screen of every app that has a window, as a port draws it inside that window */
  views(windows: ReadonlyArray<{ app: string }>): Promise<Record<string, AppSettingsScreen>>;
  /** the skin each installed app wears by its own pick; an app with no pick is not named (on the desktop: none) */
  skins(): Promise<Record<string, string>>;
  /** the look each installed app wears by its own pick: its skin, its side, or both; an app with neither is not named (on the desktop: none) */
  looks(): Promise<Record<string, { skin: string | null; mode: 'light' | 'dark' | null }>>;
  /**
   * the look each installed app was given for itself, as saved on axHub, worn or not: on the desktop it is kept and
   * not worn; opened on its own the app wears it
   */
  ownLooks(): Promise<Record<string, { skin: string | null; mode: 'light' | 'dark' | null }>>;
  /** the notification types an app lists, as its manifest says now */
  notificationTypes(appId: string): NotificationType[];
  /** may this app send a notification of this type? (off, or a type it does not list = no) */
  notificationAllowed(appId: string, typeId: string): Promise<boolean>;
  leftovers(appId: string): Promise<AppSettingsLeftovers>;
  /** resolves once nothing is being removed in the background */
  idle(): Promise<void>;
  /** stop listening to the shell */
  dispose(): void;
}

/* ================================================================== the screen (pure) */

const command = (id: string) => `amberx.${id}`;

/**
 * The settings screen of one app, from its saved values. Pure: the same values always give the same screen.
 * `about` is what About shows (`aboutOf`); `types` are the app's notification types.
 */
export function appSettingsScreen(
  app: { id: string; label: string }, values: AppSettingsValues, presets: readonly PresetTheme[], open: boolean,
  /** the settings-page asset's layout and words (default-settings@1); absent = the mapped default */
  layout: SettingsLayout = APP_SETTINGS_LAYOUT,
  types: readonly NotificationType[] = [],
  about: { name: string; version: string; build: string } = { name: app.label, version: '', build: '' },
  /** the settings interface the app named (`settingsInterfaceOf`); null = the default page */
  iface: SettingsInterface | null = null,
): AppSettingsScreen {
  const button = (id: string) => settingsButtonAddress(app.id, id);
  const say = (t: string | undefined, more: Record<string, unknown> = {}) => fillSettingsText(t ?? '', { app: app.label, ...more });
  const words = (key: string): Readonly<Record<string, string>> => layout.text[key] ?? APP_SETTINGS_LAYOUT.text[key] ?? {};
  const item = (key: string, label: string, hint: string, kind: SettingsItem['kind'], value: boolean | string, part: string): SettingsItem =>
    ({ key, label, hint, kind, value, address: settingAddress(app.id, key), part: assetRef('settings-page', SETTINGS_ASSET_ID, part) });
  const info = (key: string, value: string, part: string): SettingsItem =>
    item(key, say(words(key).label) || key, value ? '' : say(words(key).none), 'info', value, part);

  // every fixed setting this screen can draw, by key; where each goes and what it says is the asset's
  const build: Record<string, (part: string) => SettingsItem> = {
    [APP_SETTING_KEYS.skin]: (part) => {
      const w = words(APP_SETTING_KEYS.skin);
      const pick = (id: string, label: string, hint: string, on: boolean): SettingsOption => ({
        id, label, ...(hint ? { hint } : {}), on, command: command(SETTINGS_COMMANDS.skin), args: { app: app.id, skin: id }, address: button(`skin-${id}`),
      });
      return {
        ...item(APP_SETTING_KEYS.skin, say(w.label), say(w.hint), 'select', values.skin || DEFAULT_SKIN_OPTION, part),
        options: [pick(DEFAULT_SKIN_OPTION, say(w.default), say(w.defaultHint), !values.skin), ...presets.map((p) => pick(p.id, p.name, p.caption, p.id === values.skin))],
        ...(presets.length ? {} : { locked: say(w.none) }),
      };
    },
    [APP_SETTING_KEYS.mode]: (part) => {
      const w = words(APP_SETTING_KEYS.mode);
      return {
        ...item(APP_SETTING_KEYS.mode, say(w.label), say(w.hint), 'segmented', values.mode, part),
        options: DEFAULT_SETTINGS_MODES.map((m) => ({
          id: m, label: say(w[m]), hint: say(w[`${m}Hint`]), on: values.mode === m,
          command: command(SETTINGS_COMMANDS.mode), args: { app: app.id, mode: m }, address: button(`mode-${m}`),
        })),
      };
    },
    [DEFAULT_SETTING_KEYS.aboutName]: (part) => info(DEFAULT_SETTING_KEYS.aboutName, about.name || app.label, part),
    [DEFAULT_SETTING_KEYS.aboutVersion]: (part) => info(DEFAULT_SETTING_KEYS.aboutVersion, about.version, part),
    [DEFAULT_SETTING_KEYS.aboutBuild]: (part) => info(DEFAULT_SETTING_KEYS.aboutBuild, about.build, part),
    [DEFAULT_SETTING_KEYS.reset]: (part) => {
      const w = words(DEFAULT_SETTING_KEYS.reset);
      return {
        ...item(DEFAULT_SETTING_KEYS.reset, say(w.label), say(w.hint), 'action', '', part),
        action: { id: 'reset', label: say(w.label), hint: say(w.hint), command: command(SETTINGS_COMMANDS.reset), args: { app: app.id }, address: button('reset'), confirm: say(w.confirm) },
      };
    },
  };
  /** one switch per notification type the app lists */
  const notify = (part: string): SettingsItem[] => {
    const w = words('notifications');
    return types.map((t) => {
      const key = notificationSettingKey(t.id);
      const on = values.notifications[t.id] ?? t.default;
      return {
        ...item(key, t.label, t.hint || say(on ? w.on : w.off), 'switch', on, part),
        flip: { id: `notify-${t.id}`, label: say(on ? w.flipOff : w.flipOn, { type: t.label }), command: command(SETTINGS_COMMANDS.notify), args: { app: app.id, type: t.id, on: !on }, address: settingAddress(app.id, key) },
      };
    });
  };
  const closeWords = words('close');
  const sections: SettingsSection[] = layout.sections.map((s) => {
    const settings = s.settings.flatMap((key) => (key === NOTIFICATION_SETTINGS ? notify(defaultSettingsPartId(s.id, key)) : build[key] ? [build[key]!(defaultSettingsPartId(s.id, key))] : []));
    return {
      id: s.id, label: s.label, part: assetRef('settings-page', SETTINGS_ASSET_ID, s.id), settings,
      ...(!settings.length && s.settings.includes(NOTIFICATION_SETTINGS) ? { note: say(words('notifications').empty) } : {}),
    };
  });

  return {
    $axf: APP_SETTINGS_FRAME,
    app: app.id,
    label: say(layout.title),
    address: settingsAddress(app.id),
    asset: APP_SETTINGS_ASSET,
    open,
    sections,
    close: { id: 'close', label: say(closeWords.label), hint: say(closeWords.hint), command: command(SETTINGS_COMMANDS.close), args: { app: app.id }, address: button('close') },
    skin: values.skin || null,
    mode: values.mode || null,
    ...(iface ? { interface: { id: iface.id, asset: iface.asset, layout: iface.layout, style: iface.style } } : {}),
  };
}

/**
 * A settings screen's sections as the long page reads them (settings-long-page@1, `longPageIndex`): every section
 * with its settings, and the words its search finds a setting by (its label, its hint, what it is set to). A setting
 * two sections list is owned by the first and is a hook in the other, so it is edited in one place only.
 */
export function longPageSections(screen: Pick<AppSettingsScreen, 'sections'>): LongPageSectionIn[] {
  return screen.sections.map((s) => ({
    id: s.id,
    label: s.label,
    settings: s.settings.map((i) => ({
      key: i.key, label: i.label, description: i.hint,
      text: [typeof i.value === 'string' ? i.value : '', ...(i.options ?? []).map((o) => o.label), ...(i.rows ?? []).map((r) => `${r.label} ${r.text}`)].filter(Boolean).join(' '),
    })),
  }));
}

/* ================================================================== the settings of every app */

/** Sections other parts of the framework add to every app's settings screen (the file store's Files): after Appearance, or first where there is none. */
export type AppSettingsSections = (app: ShellApp) => Promise<SettingsSection[]>;


export function createAppSettings(o: {
  shell: AmberxShell; assets?: LookAssets; presets?: readonly string[]; store?: ShellStoreSource;
  /**
   * the host is the desktop: no app's page has Appearance, no app wears a look of its own, and the skin and the side
   * said by voice are the whole desktop's. Absent = an app opened on its own, which keeps its Appearance.
   */
  desktop?: boolean;
  /** sections other parts of the framework add (the file store's Files), drawn after Appearance (first on the desktop) */
  sections?: AppSettingsSections;
  /** the settings-page asset as its map holds it (an asset-map@1 entry, or its layout); absent = the console's mapped default */
  layout?: unknown;
  /** what an app's manifest says (its name, version, build and notification types), asked every time: a type added later is there at once */
  info?: (appId: string) => unknown;
  /** the build of the host the apps run in (the commit its image was made from): what About shows for an app with no build of its own */
  build?: string | (() => string);
  /**
   * the settings an app lists itself (settings-list@1, kept by `settings-page.ts`): whether any differs from its
   * default, and all of them back to it. Reset settings covers them too.
   */
  listed?: { changed(appId: string): Promise<boolean>; reset(appId: string): Promise<void> };
}): AppSettings {
  const { shell } = o;
  // the screen's layout and words come from its mapped asset; one that is not sound falls back to the default
  const onDesktop = o.desktop === true;
  const whole = defaultSettingsLayoutOf(o.layout ?? consoleAsset(APP_SETTINGS_ASSET)) as SettingsLayout;
  // on the desktop the look is the desktop's: the two look settings are on no app's page, wherever the asset put them
  const layout = (onDesktop ? desktopSettingsLayoutOf(whole) : whole) as SettingsLayout;
  // the shell's engines, never a copy: phrases are cleaned the way the shell cleans them
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  const say = (t: string | undefined, app: ShellApp) => fillSettingsText(t ?? '', { app: app.label });
  const resetWords = layout.text.reset ?? APP_SETTINGS_LAYOUT.text.reset;

  // the skins this host ships whole; one it lacks is never offered
  const presets: PresetTheme[] = [];
  for (const id of o.presets ?? PRESET_SKINS) {
    if (!o.assets || presets.some((p) => p.id === id) || !skinShips(o.assets, id)) continue;
    const skin = o.assets('skin', id)!;
    const preview = isObj(skin.data.preview) ? skin.data.preview : {};
    presets.push({ id, name: skin.name ?? id, caption: typeof preview.caption === 'string' ? preview.caption : '' });
  }

  /** apps whose settings screen is showing */
  const open = new Set<string>();
  /** every id this has seen installed as an app: what an uninstall has rows to clear for */
  const known = new Set<string>();
  let clearing: Promise<void> = Promise.resolve();

  const apps = (): ShellApp[] => shell.apps().filter((a) => a.kind === 'app');
  for (const a of apps()) known.add(a.id);

  /* ---------------- what the app's manifest says ---------------- */

  const infoOf = (appId: string): Record<string, unknown> => {
    let raw: unknown = null;
    try { raw = o.info ? o.info(appId) : null; } catch { raw = null; }
    return isObj(raw) ? raw : {};
  };
  const typesOf = (appId: string): NotificationType[] => notificationTypesOf(infoOf(appId));
  const aboutFor = (app: ShellApp) => {
    let host = '';
    try { host = typeof o.build === 'function' ? o.build() : o.build ?? ''; } catch { host = ''; }
    return aboutOf({ label: app.label, ...infoOf(app.id) }, host);
  };

  /* ---------------- the rows on axHub ---------------- */

  const store = (appId: string): ShellStore => {
    const owner = appSettingsOwner(appId);
    const s = o.store ? o.store(owner) : shell.db ? shell.db.store(owner) : null;
    if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: settings cannot be saved');
    return s;
  };
  const unavailable = (e: unknown) => (e instanceof ShellError && e.code === 'not_available') || (e as { code?: unknown } | null)?.code === 'unavailable';

  const defaults = (types: readonly NotificationType[]): AppSettingsValues => ({ skin: '', mode: '', notifications: notificationValues(types, null) });
  /** Any saved value as settings: a key that is missing or not of its type is its default. */
  const read = (doc: unknown, notes: unknown, types: readonly NotificationType[]): AppSettingsValues => {
    const d = defaults(types);
    const row = isObj(doc) ? doc : {};
    const shipped = (v: unknown): v is string => typeof v === 'string' && presets.some((p) => p.id === v);
    // what the Override axHub switch saved before the dropdown still reads: an app that overrode keeps its theme
    const skin = shipped(row[APP_SETTING_KEYS.skin]) ? row[APP_SETTING_KEYS.skin] as string
      : row[APP_SETTING_KEYS.skin] === undefined && row[LEGACY_KEYS.override] === true && shipped(row[LEGACY_KEYS.theme]) ? row[LEGACY_KEYS.theme] as string : d.skin;
    const mode = row[APP_SETTING_KEYS.mode];
    return {
      skin,
      mode: mode === 'light' || mode === 'dark' ? mode : d.mode,
      // (a level or a hidden level toolbar saved before Dec 31 2026 is not read: every setting always shows)
      notifications: notificationValues(types, notes),
    };
  };
  const values = async (appId: string): Promise<AppSettingsValues> => {
    await clearing;
    const types = typesOf(appId);
    try {
      const s = store(appId);
      // an app with no notification types has no notification store to read
      return read(await s.value(APP_SETTINGS_DOC, null), types.length ? await s.value(APP_NOTIFICATIONS_DOC, null) : null, types);
    } catch (e) {
      if (unavailable(e)) return defaults(types);
      throw e;
    }
  };
  /** Save an app's settings: only what differs from the default is a row; all defaults = no row at all. */
  const write = async (appId: string, next: AppSettingsValues, was: AppSettingsValues): Promise<void> => {
    await clearing;
    const types = typesOf(appId);
    const d = defaults(types);
    const rows: Record<string, unknown> = {};
    if (next.skin !== d.skin) rows[APP_SETTING_KEYS.skin] = next.skin;
    if (next.mode !== d.mode) rows[APP_SETTING_KEYS.mode] = next.mode;
    const s = store(appId);
    if (Object.keys(rows).length) await s.set(APP_SETTINGS_DOC, rows);
    else if ((await s.value(APP_SETTINGS_DOC, null)) !== null) await s.delete(APP_SETTINGS_DOC);
    // the notification store is touched only when a switch moved
    const notes = notificationRows(types, next.notifications);
    if (JSON.stringify(notes) === JSON.stringify(notificationRows(types, was.notifications))) return;
    if (Object.keys(notes).length) await s.set(APP_NOTIFICATIONS_DOC, notes);
    else if ((await s.value(APP_NOTIFICATIONS_DOC, null)) !== null) await s.delete(APP_NOTIFICATIONS_DOC);
  };

  // (on the desktop the screen says no look of the app's own: what was picked for it is kept on axHub, not worn here)
  const plain = (app: ShellApp, v: AppSettingsValues) => appSettingsScreen(app, onDesktop ? { ...v, skin: '', mode: '' } : v, presets, open.has(app.id), layout, typesOf(app.id), aboutFor(app), settingsInterfaceOf(infoOf(app.id)));
  /** The screen with the sections others add (only while it shows: they ask the store and its service). */
  const screenOf = async (app: ShellApp, v: AppSettingsValues): Promise<AppSettingsScreen> => {
    const screen = plain(app, v);
    if (!o.sections || !open.has(app.id)) return screen;
    let extra: SettingsSection[] = [];
    try { extra = await o.sections(app); } catch { extra = []; }
    // after Appearance; where the page has none (the desktop), first
    const after = screen.sections.findIndex((s) => s.settings.some((i) => i.key === APP_SETTING_KEYS.skin || i.key === APP_SETTING_KEYS.mode)) + 1;
    return { ...screen, sections: [...screen.sections.slice(0, after), ...extra, ...screen.sections.slice(after)] };
  };

  /* ---------------- commands ---------------- */

  /** The app a command is about: the one named, else the one on top. */
  const target = (named: unknown): ShellApp => {
    if (named !== undefined && named !== null && String(named).trim()) {
      const app = findApp(apps(), named);
      if (!app) throw new ShellError('not_available', `no app called "${String(named)}" is installed`);
      return app;
    }
    const top = shell.state().app;
    const app = top ? apps().find((a) => a.id === top) : undefined;
    if (!app) throw new ShellError('invalid', 'Say which app: no app is open on top.');
    return app;
  };
  /** Change an app's settings, save them, tell everyone, and answer the screen as it is now. */
  const change = async (app: ShellApp, ctx: ShellContext, patch: (v: AppSettingsValues) => AppSettingsValues, more: Record<string, unknown> = {}) => {
    const was = await values(app.id);
    const next = patch(was);
    await write(app.id, next, was);
    ctx.emit(APP_SETTINGS_EVENT, { app: app.id, values: next });
    return { app: app.id, ...more, settings: await screenOf(app, next) };
  };
  /** The skin asked for: '' for Default (the skin axHub names), else one the host ships. */
  const skinOf = (asked: unknown): string => {
    const w = cleanPhrase(asked).replace(/\s+(?:theme|skin)$/, '');
    if (asked === DEFAULT_SKIN_OPTION || asked === '' || ['default', 'axhub', 'the default', 'axhubs'].includes(w)) return '';
    const name = (p: PresetTheme) => cleanPhrase(p.name);
    const hit = presets.find((p) => p.id === asked) ?? presets.find((p) => name(p) === w || cleanPhrase(p.id) === w)
      ?? (w ? presets.find((p) => name(p).split(' ').includes(w) || name(p).startsWith(w)) : undefined);
    if (!hit) throw new ShellError('not_available', `no skin called "${String(asked ?? '')}" is here${presets.length ? `: Default, ${presets.map((p) => p.name).join(', ')}` : ''}`);
    return hit.id;
  };
  const modeOf = (asked: unknown): 'light' | 'dark' => {
    const w = cleanPhrase(asked).replace(/^(?:the|to)\s+/, '');
    if (['dark', 'night', 'dark side'].includes(w)) return 'dark';
    if (['light', 'day', 'light side'].includes(w)) return 'light';
    throw new ShellError('invalid', 'It is light or dark: say "light mode" or "dark mode".');
  };

  /**
   * On the desktop the skin and the side are the whole desktop's: the command hands over to the desktop's own
   * (desktop-settings@1), which saves the signed-in person's pick. Where the desktop has none, it says where the look is.
   */
  const handOver = async (id: string, args: Record<string, unknown>) => {
    if (!shell.commands().some((c) => c.id === id)) throw new ShellError('not_available', 'On the desktop the look is set for everything at once, in Appearance at the top of Settings, and this desktop has no look to pick there.');
    const r = await shell.run(id, args);
    if (!r.ok) throw new ShellError(r.code, r.message);
    const { $axf: _f, ok: _o, command: _c, ...rest } = r;
    return { ...rest, desktop: true };
  };

  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:app-settings-${fn}`;
  const specs: ShellCommandSpec[] = [
    {
      id: SETTINGS_COMMANDS.open, label: 'Open an app\'s settings', group: 'Settings', address: at('open'),
      phrases: ['settings', 'open settings', 'open the settings', '* settings', 'open * settings', 'settings for *', 'open the settings for *'],
      run: async (args, ctx) => {
        // "<plugin> settings": a plugin's page is the settings pages' to open (settings-page@1), where the host has them
        const named = args.app ?? args.words;
        if (named !== undefined && named !== null && String(named).trim() && !findApp(apps(), named) && shell.commands().some((c) => c.id === SETTINGS_PAGE_SHOW)) {
          const r = await shell.run(SETTINGS_PAGE_SHOW, { owner: named });
          if (!r.ok) throw new ShellError(r.code, r.message);
          const { $axf: _f, ok: _o, command: _c, ...rest } = r;
          return rest;
        }
        const app = target(named);
        // the screen shows inside the app's window: the window opens, or comes back to the top
        const r = await shell.run('amberx.open', { app: app.id });
        if (!r.ok) throw new ShellError(r.code, r.message);
        open.add(app.id);
        ctx.emit(APP_SETTINGS_OPENED, { app: app.id });
        return { app: app.id, settings: await screenOf(app, await values(app.id)) };
      },
    },
    {
      id: SETTINGS_COMMANDS.close, label: 'Close an app\'s settings', group: 'Settings', address: at('close'),
      phrases: ['close settings', 'close the settings', 'leave settings', 'close * settings', 'close the settings for *'],
      run: async (args, ctx) => {
        const app = target(args.app ?? args.words);
        open.delete(app.id);
        ctx.emit(APP_SETTINGS_CLOSED, { app: app.id });
        return { app: app.id, settings: await screenOf(app, await values(app.id)) };
      },
    },
    {
      // a pick applies at once: the app's window is drawn with it on the next look, in the side that is picked
      // (on the desktop it is the whole desktop's skin: no app has one of its own there)
      id: SETTINGS_COMMANDS.skin, label: onDesktop ? 'Pick the skin' : 'Pick an app\'s skin', group: 'Settings', address: at('skin'),
      phrases: ['use the * skin', 'switch to the * skin', 'pick the * skin', 'use the * theme', 'switch to the * theme'],
      run: async (args, ctx) => {
        if (onDesktop) {
          return handOver(DESKTOP_LOOK_COMMANDS.skin, { skin: skinOf(args.skin ?? args.theme ?? args.words) || DEFAULT_SKIN_OPTION });
        }
        const app = target(args.app);
        const skin = skinOf(args.skin ?? args.theme ?? args.words);
        return change(app, ctx, (v) => ({ ...v, skin }));
      },
    },
    {
      id: SETTINGS_COMMANDS.mode, label: 'Light or dark', group: 'Settings', address: at('mode'),
      phrases: ['* mode', 'switch to * mode', 'use * mode'],
      run: async (args, ctx) => {
        const mode = modeOf(args.mode ?? args.words);
        // (on the desktop it is the whole desktop's side)
        if (onDesktop) return handOver(DESKTOP_LOOK_COMMANDS.side, { side: mode });
        return change(target(args.app), ctx, (v) => ({ ...v, mode }));
      },
    },
    {
      // "turn off build notifications", "turn on all notifications": the first word is on or off, the rest names the type
      id: SETTINGS_COMMANDS.notify, label: 'Turn a notification on or off', group: 'Settings', address: at('notify'),
      phrases: ['turn * notifications', 'turn * notification', 'switch * notifications'],
      run: async (args, ctx) => {
        const app = target(args.app);
        const types = typesOf(app.id);
        if (!types.length) throw new ShellError('not_available', say((layout.text.notifications ?? APP_SETTINGS_LAYOUT.text.notifications)?.empty, app));
        const said = cleanPhrase(args.words).split(' ').filter(Boolean);
        const first = said[0] ?? '';
        const on = typeof args.on === 'boolean' ? args.on : first === 'on' ? true : first === 'off' ? false : null;
        if (on === null) throw new ShellError('invalid', 'Say on or off: "turn off <name> notifications".');
        const named = args.type !== undefined ? String(args.type) : said.slice(1).join(' ').replace(/^the\s+/, '');
        const label = (t: NotificationType) => cleanPhrase(t.label);
        const every = args.type === undefined && ['', 'all', 'every', 'all the'].includes(named);
        const hit = every ? types : types.filter((t) => t.id === named || label(t) === cleanPhrase(named));
        const some = hit.length ? hit : types.filter((t) => named && (label(t).startsWith(cleanPhrase(named)) || label(t).split(' ').includes(cleanPhrase(named))));
        if (some.length !== 1 && !every) throw new ShellError(some.length ? 'invalid' : 'not_available', `${some.length ? 'More than one notification matches' : 'No notification matches'} "${named}". ${app.label} has: ${types.map((t) => t.label).join(', ')}.`);
        return change(app, ctx, (v) => ({ ...v, notifications: { ...v.notifications, ...Object.fromEntries(some.map((t) => [t.id, on])) } }));
      },
    },
    {
      // it destroys picks, so it is asked twice: by a press with `confirm`, or by saying "confirm reset settings"
      id: SETTINGS_COMMANDS.reset, label: 'Reset an app\'s settings', group: 'Settings', address: at('reset'),
      phrases: ['reset settings', 'reset the settings', '* reset settings', '* reset the settings', 'reset the settings of *'],
      run: async (args, ctx) => {
        const said = cleanPhrase(args.words).split(' ').filter(Boolean);
        const confirmed = args.confirm === true || (SETTINGS_CONFIRM_WORDS as readonly string[]).includes(said[0] ?? '');
        const named = (SETTINGS_CONFIRM_WORDS as readonly string[]).includes(said[0] ?? '') ? said.slice(1).join(' ') : said.join(' ');
        const app = target(args.app ?? named);
        const was = await values(app.id);
        // on the desktop the look is not this page's: what the app was given for itself stays as it is
        const d = onDesktop ? { ...defaults(typesOf(app.id)), skin: was.skin, mode: was.mode } : defaults(typesOf(app.id));
        const listed = o.listed ? await o.listed.changed(app.id) : false;
        if (JSON.stringify(was) === JSON.stringify(d) && !listed) return { app: app.id, reset: false, message: say(resetWords.clean, app), settings: await screenOf(app, was) };
        if (!confirmed) return { app: app.id, needsConfirm: true, message: `${say(resetWords.confirm, app)} Say "confirm reset settings" to do it.`, settings: await screenOf(app, was) };
        if (listed) await o.listed!.reset(app.id);
        return change(app, ctx, () => d, { reset: true, message: say(resetWords.done, app) });
      },
    },
  ];
  const extended = shell.extend(specs);
  if (!extended.ok) throw new ShellError(extended.code, `the app settings could not add their commands: ${extended.message}`);

  /* ---------------- an app that leaves takes its settings with it ---------------- */

  const idOf = (d: unknown) => (isObj(d) && typeof d.id === 'string' ? d.id : '');
  const offs = [
    shell.on('app.installed', (d) => { const id = idOf(d); if (apps().some((a) => a.id === id)) known.add(id); }),
    shell.on('app.uninstalled', (d) => {
      const id = idOf(d);
      open.delete(id);
      if (!known.delete(id)) return;
      // its rows and its notification store go; with no store there was nothing saved to clear
      clearing = clearing.then(async () => {
        try { const s = store(id); await s.delete(APP_SETTINGS_DOC); await s.delete(APP_NOTIFICATIONS_DOC); } catch { /* no store, or it is away: leftovers says what stayed */ }
      });
    }),
    // signed out of axHub every window is closed: no settings screen stays open behind it
    shell.on('signed.out', () => open.clear()),
  ];

  async function leftovers(appId: string): Promise<AppSettingsLeftovers> {
    await clearing;
    let saved: boolean | null = null;
    try {
      const s = store(appId);
      saved = (await s.value(APP_SETTINGS_DOC, null)) !== null || (await s.value(APP_NOTIFICATIONS_DOC, null)) !== null;
    } catch (e) {
      if (!unavailable(e)) throw e;
    }
    return { id: appId, clean: !open.has(appId) && !saved, open: open.has(appId), saved };
  }

  /** what each app was given for itself, as saved on axHub */
  const ownLooks = async () => {
    const out: Record<string, { skin: string | null; mode: 'light' | 'dark' | null }> = {};
    for (const app of apps()) { const v = await values(app.id); if (v.skin || v.mode) out[app.id] = { skin: v.skin || null, mode: v.mode || null }; }
    return out;
  };
  /** what each app wears by its own pick: on the desktop none does, everything there wears the desktop's look */
  const looks = async (): Promise<Awaited<ReturnType<typeof ownLooks>>> => (onDesktop ? {} : ownLooks());

  return Object.freeze({
    frame: APP_SETTINGS_FRAME,
    onDesktop,
    presets: () => presets.map((p) => ({ ...p })),
    values,
    screen: async (appId: string) => { const app = apps().find((a) => a.id === appId); return app ? await screenOf(app, await values(appId)) : null; },
    views: async (windows: ReadonlyArray<{ app: string }>) => {
      // a window that was closed takes its settings screen with it: the app opens on its own screen next time
      const have = new Set(windows.map((w) => w.app));
      for (const id of [...open]) if (!have.has(id)) open.delete(id);
      const out: Record<string, AppSettingsScreen> = {};
      for (const app of apps()) if (have.has(app.id)) out[app.id] = await screenOf(app, await values(app.id));
      return out;
    },
    skins: async () => Object.fromEntries(Object.entries(await looks()).flatMap(([app, l]) => (l.skin ? [[app, l.skin]] : []))),
    looks,
    ownLooks,
    notificationTypes: typesOf,
    notificationAllowed: async (appId: string, typeId: string) => (await values(appId)).notifications[typeId] === true,
    leftovers,
    idle: async () => { await clearing; },
    dispose: () => { for (const off of offs) off(); },
  });
}
