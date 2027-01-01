/**
 * amberx-app@1: app registration on the AmberX shell. An app is a manifest, and nothing else.
 *
 * The manifest (`app.manifest.json`) says three things: the app's name, its icon and the plugins it is made of.
 * It may also list the types of notifications the app has (notification-store@1) and its version and build number:
 * the app's settings screen is made from them (amberx-app-settings@1), never by the app.
 * Installing it gives the app, with nothing more written by anybody:
 *
 *   a desktop icon   the shell's tile for it (`amberx-desktop.ts`)
 *   its own window   the framework's windows engine opens it in one, as for every app
 *   its own nav      `default-<app>-nav`: the nav entries of its plugins, grouped into sections
 *   its own app menu `default-<app>-appmenu`: a submenu per group of its plugins' commands, one for its window and one
 *                    named after the app (its settings screen, where the shell has them, and Uninstall); it holds
 *                    only what this app has
 *   voice commands   "<name>", "open <name>", "close <name>", "<name> menu", "<name> navigation", "uninstall <name>",
 *                    next to everything its plugins answer to
 *
 * Uninstalling removes all of it: the icon, the window, the pin, the nav, the menu, every command, its plugins and
 * what they saved, and its line in the list of installed apps. `leftovers` says what of an app is still there; the
 * test of an uninstall is that it comes back clean.
 *
 * Which apps are installed is saved in the shell's part of the store on axHub (`apps.json`, a row in Postgres), and
 * nowhere else. A host hands in the manifests it ships (`catalog`): on a first start they are installed, afterwards
 * exactly what the saved list names, so an app that was uninstalled stays away until it is installed again.
 *
 * A plugin a manifest names that is not there is reported as `not_available` and the app installs without it.
 *
 * Pure: no DOM, no React, no file system. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import {
  SHELL_FRAME, SHELL_ID, SHELL_STORE_OWNER, ShellError, shellFailure,
  type AmberxShell, type ShellAppSpec, type ShellCommand, type ShellCommandSpec, type ShellResult, type ShellStore, type ShellStoreSource,
} from './amberx-shell';
import { DESKTOP_ADDRESS, findApp, keyParts, windowAddress } from './amberx-desktop';
import { DB_UNINSTALL_NOTE } from './amberx-db';
import type { PluginLoader, PluginNavEntry } from './amberx-plugin-loader';
import { notificationTypeProblems, notificationTypesOf, type NotificationTypeSpec } from './engines/notification-store.mjs';
import { settingsListOf, settingsListProblems, type ListedSetting } from './settings-list';
import { manifestTipProblems } from './tips-list';
import { manifestWidgetProblems } from './widgets-list';
import { manifestPolishProblems, type PolishTurn } from './engines/polish.mjs';
import { editFixedOf, editProblems, type EditManifest } from './amberx-plugin-contract';

export const APP_FRAME = 'amberx-app@1';
/** The file an app is: its manifest. */
export const APP_MANIFEST = 'app.manifest.json';
/** Where the shell keeps the list of installed apps, relative to its part of the store. */
export const APPS_DOC = 'apps.json';
/** Every key a manifest may hold. Anything else is refused. */
export const APP_MANIFEST_KEYS = Object.freeze(['$axf', 'id', 'name', 'icon', 'version', 'build', 'description', 'plugins', 'notifications', 'settings', 'noSettings', 'audience', 'desktop', 'single', 'tips', 'widgets', 'polish', 'edit'] as const);
/**
 * Who an app is for (amberx-users@1). `owner`, the default: Brett's own tools (the Dev Console and everything like it),
 * never offered to a user, and refused to one by command and by address. `everyone`: an app any signed-in account may
 * have on its own desktop.
 */
export const APP_AUDIENCES = Object.freeze(['owner', 'everyone'] as const);
export type AppAudience = (typeof APP_AUDIENCES)[number];
/** Whether a user may have this app: only one that says it is for everyone. */
export const openToUsers = (m: unknown): boolean => !!m && typeof m === 'object' && (m as { audience?: unknown }).audience === 'everyone';
/** The local ids of the commands every installed app gets (registered as `<app id>.<id>`). */
export const APP_COMMANDS = Object.freeze({ open: 'open', close: 'close', menu: 'menu', nav: 'nav', uninstall: 'uninstall' } as const);
/** The shell's own commands for apps (registered as `amberx.<id>`). */
export const REGISTRY_COMMANDS = Object.freeze({ install: 'app.install', available: 'app.available' } as const);
/** The shell's command that opens an app's settings screen (amberx-app-settings@1), where the host has them. */
export const SETTINGS_OPEN_COMMAND = 'amberx.settings.open';
/** The shell's command that closes it again (asking for a plugin's page closes the settings screen that covers it). */
export const SETTINGS_CLOSE_COMMAND = 'amberx.settings.close';
/** The shell's command that closes a plugin's settings page shown in its app's settings screen (settings-page@1), where the host has them. */
export const SETTINGS_HIDE_COMMAND = 'amberx.settings.hide';
/** An app's own part of Postgres on axHub: a schema of its own (its plugins have theirs under `plugins/<id>`). */
const appOwner = (id: string) => `apps/${id}`;
/** Words that confirm an uninstall when they are said in front of it ("confirm uninstall notes"). */
export const CONFIRM_WORDS = Object.freeze(['confirm', 'yes', 'really'] as const);

export const appMenuId = (appId: string) => `default-${appId}-appmenu`;
export const appNavId = (appId: string) => `default-${appId}-nav`;
/** console-control@1 address of the button on the desktop that installs an app the host ships. */
export const installAddress = (appId: string) => `${DESKTOP_ADDRESS}/button:install-${appId}`;

const ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const BUILD_RE = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,39}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
const ok = (data: Record<string, unknown>): ShellResult => ({ ...data, $axf: SHELL_FRAME, ok: true });

/* ================================================================== the manifest */

export interface AppManifest {
  $axf: typeof APP_FRAME;
  /** lower case letters, digits and dashes; the owner of its commands and its address on the desktop */
  id: string;
  /** what the desktop, the window and the menus call it, and what it is called by voice */
  name: string;
  /** an icon name of the skin's icon pack; none = the desktop's default */
  icon?: string;
  version?: string;
  /** its build number, where the app has one of its own; none = the build of the host it runs in (About, in its settings) */
  build?: string;
  description?: string;
  /** the plugin folders it is made of; each plugin's own manifest names this app */
  plugins: string[];
  /** the types of notifications it has (notification-store@1): its settings screen lists each with on or off */
  notifications?: NotificationTypeSpec[];
  /** the settings it lists (settings-list@1): the framework makes their sections of its settings page */
  settings?: ListedSetting[];
  /** one plain sentence saying why it lists no settings of its own (it has `settings` or this) */
  noSettings?: string;
  /** who it is for (APP_AUDIENCES); none = the owner's */
  audience?: AppAudience;
  /**
   * `false` = it has no icon on the desktop and no pin in the dock: each of its plugins that has a page has its own
   * icon and window instead, one added later too (Brett, Dec 26 2026: the Dev Console). The app stays installed and
   * still opens by its name ("open <name>") and by command. Left out = it has its icon, as every app does.
   */
  desktop?: boolean;
  /**
   * `true` = it runs in one window only: the dock never offers it New window, even with "Same window more than once"
   * on (Brett, Dec 26 2026). Left out = it may be open in more than one window, each with its own place in it.
   */
  single?: boolean;
  /** the tips it ships for when the desktop opens (desktop-tips@1): each one plain line, an icon, and for Show me a command of one of its plugins */
  tips?: unknown[];
  /** the desktop widgets it ships (desktop-widget@1): each data only, running only commands of its own plugins */
  widgets?: unknown[];
  /**
   * the pieces of the polish library it turns up or down (polish@1): `{ "motion": "down", "glow.new": "off" }`, a
   * group or the name of a piece, each off, down, normal or up. An app never writes a piece of its own.
   */
  polish?: Record<string, PolishTurn>;
  /** edit mode: the pieces of its screens that may not be moved, each with the reason (read as a plugin's is: `editProblems`, `editFixedOf`) */
  edit?: EditManifest;
}

/** What is wrong with an app manifest (empty = it may be installed). Pure. */
export function appManifestProblems(raw: unknown): string[] {
  if (!isObj(raw)) return ['an app manifest is an object with a name, an icon and its plugins'];
  const out: string[] = [];
  if (raw.$axf !== APP_FRAME) out.push(`$axf must be "${APP_FRAME}"`);
  for (const k of Object.keys(raw)) if (!(APP_MANIFEST_KEYS as readonly string[]).includes(k)) out.push(`"${k}" is not something an app manifest holds`);
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) out.push('id must be lower case letters, digits and dashes');
  else if (raw.id === SHELL_ID) out.push(`"${SHELL_ID}" is the shell's own id`);
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 64) out.push('name is required (64 characters at most)');
  if (raw.icon !== undefined && (typeof raw.icon !== 'string' || !ID_RE.test(raw.icon))) out.push('icon is the name of an icon of the icon pack');
  if (raw.version !== undefined && (typeof raw.version !== 'string' || !VERSION_RE.test(raw.version))) out.push('version looks like 1.0.0');
  if (raw.build !== undefined && (typeof raw.build !== 'string' || !BUILD_RE.test(raw.build))) out.push('build is a build number or a commit (letters, digits, dots and dashes, 40 at most)');
  if (raw.description !== undefined && (typeof raw.description !== 'string' || raw.description.length > 400)) out.push('description is text (400 characters at most)');
  if (!Array.isArray(raw.plugins)) out.push('plugins is the list of its plugin folders (an empty list when it has none)');
  else {
    if (raw.plugins.some((p) => typeof p !== 'string' || !ID_RE.test(p) || p === SHELL_ID)) out.push('plugins holds something that is not a plugin folder name');
    if (new Set(raw.plugins).size !== raw.plugins.length) out.push('plugins names a plugin twice');
    if (typeof raw.id === 'string' && raw.plugins.includes(raw.id)) out.push('an app is not its own plugin');
  }
  if (raw.desktop !== undefined && raw.desktop !== false) out.push('desktop is only ever false (the app has no icon: its plugins each have their own); an app has its icon when it is left out');
  if (raw.single !== undefined && raw.single !== true) out.push('single is only ever true (it runs in one window only); an app may be open more than once when it is left out');
  if (raw.audience !== undefined && !(APP_AUDIENCES as readonly unknown[]).includes(raw.audience)) out.push(`audience is ${APP_AUDIENCES.map((a) => `"${a}"`).join(' or ')}`);
  out.push(...notificationTypeProblems(raw.notifications));
  // its settings list (settings-list@1); that it has one, or says why not, is CI's to hold it to (settings-check@1)
  if (raw.settings !== undefined || raw.noSettings !== undefined) out.push(...settingsListProblems(raw, { strict: false }));
  // the tips it ships (desktop-tips@1); that a command a tip names exists is checked where its plugins are known
  if (typeof raw.id === 'string') out.push(...manifestTipProblems(raw.id, raw));
  // the desktop widgets it ships (desktop-widget@1); that a command one names exists is checked where its plugins are known
  if (typeof raw.id === 'string') out.push(...manifestWidgetProblems(raw.id, raw));
  // the polish library's pieces it turns up or down (polish@1); never a piece of its own
  out.push(...manifestPolishProblems(raw.polish));
  // what edit mode may not move: the plugin contract's own reading of it, so an app and a plugin say it the same way
  if (raw.edit !== undefined) out.push(...editProblems(raw.edit));
  return out;
}

/** A checked manifest with nothing on it the contract does not name. */
const clean = (m: AppManifest): AppManifest => ({
  $axf: APP_FRAME, id: m.id, name: m.name.trim(), ...(m.icon ? { icon: m.icon } : {}), ...(m.version ? { version: m.version } : {}),
  ...(m.build ? { build: m.build } : {}), ...(m.description ? { description: m.description } : {}), plugins: [...m.plugins],
  ...(m.notifications?.length ? { notifications: notificationTypesOf(m.notifications).map((t) => ({ id: t.id, label: t.label, ...(t.hint ? { hint: t.hint } : {}), ...(t.default ? {} : { default: false }) })) } : {}),
  ...(m.settings?.length ? { settings: settingsListOf(m).settings } : {}), ...(m.noSettings ? { noSettings: m.noSettings.trim() } : {}),
  ...(m.audience === 'everyone' ? { audience: 'everyone' as const } : m.audience === 'owner' ? { audience: 'owner' as const } : {}),
  ...(m.desktop === false ? { desktop: false as const } : {}),
  ...(m.single === true ? { single: true as const } : {}),
  ...(Array.isArray(m.tips) && m.tips.length ? { tips: JSON.parse(JSON.stringify(m.tips)) as unknown[] } : {}),
  ...(Array.isArray(m.widgets) && m.widgets.length ? { widgets: JSON.parse(JSON.stringify(m.widgets)) as unknown[] } : {}),
  ...(editFixedOf(m).length ? { edit: { fixed: editFixedOf(m) } } : {}),
});

/* ================================================================== nav and app menu */

export interface AppNavItem {
  id: string; label: string; icon?: string; command: string; address: string; plugin: string;
  /** its page is the one showing in the app's window */
  current?: boolean;
}
/** A section of the nav: the entries that share a group. The first, unnamed section holds the ungrouped ones. */
export interface AppNavSection { id: string; label?: string; items: AppNavItem[] }
export interface AppNav { $axf: typeof APP_FRAME; id: string; app: string; sections: AppNavSection[]; empty: boolean }

export interface AppMenuItem {
  id: string;
  label: string;
  /** the registered command a press runs, with these arguments */
  command: string;
  args: Record<string, unknown>;
  /** console-control@1 address of this very item */
  address: string;
  /** set on a press that removes something: what to ask first; the press is sent again with `confirm: true` */
  confirm?: string;
}
export interface AppSubmenu { id: string; label: string; items: AppMenuItem[] }
export interface AppMenu { $axf: typeof APP_FRAME; id: string; app: string; label: string; menus: AppSubmenu[] }

/** What the menu needs to know of the app's window, where it has one. */
export interface AppWindowState { pinned?: boolean; maximized?: boolean }

/** The nav of an app: its plugins' nav entries, the ungrouped first, then a section per group. Pure. */
export function appNav(appId: string, entries: readonly PluginNavEntry[]): AppNav {
  const sections: AppNavSection[] = [];
  for (const e of entries) {
    const label = e.group?.trim() || undefined;
    const id = label ? slug(label) : 'main';
    let s = sections.find((x) => x.id === id);
    if (!s) sections.push((s = { id, ...(label ? { label } : {}), items: [] }));
    s.items.push({ id: slug(e.command), label: e.label, ...(e.icon ? { icon: e.icon } : {}), command: e.command, address: e.address, plugin: e.plugin });
  }
  sections.sort((a, b) => Number(!!a.label) - Number(!!b.label) || (a.label ?? '').localeCompare(b.label ?? ''));
  return { $axf: APP_FRAME, id: appNavId(appId), app: appId, sections, empty: sections.length === 0 };
}

/**
 * The app menu of an app: only what this app has. A submenu named after the app (its plugins' ungrouped commands and
 * Uninstall), a submenu per group of its plugins' commands, and Window. A command that only works with words said
 * after it (every phrase takes an argument) is left to voice: a menu press could not give it any. Pure.
 */
export function appMenu(app: { id: string; name: string; desktop?: boolean }, pluginCommands: readonly ShellCommand[], shellCommands: readonly ShellCommand[], win: AppWindowState = {}): AppMenu {
  const at = (menu: string, item: string) => `${windowAddress(app.id)}/button:menu-${menu}-${item}`;
  const has = (id: string) => shellCommands.some((c) => c.id === id);
  // (a plugin's page command, `<plugin>.screen`, is the shell's to run when it draws the window: never a menu item)
  const pressable = pluginCommands.filter((c) => c.phrases.some((p) => !p.includes('*')) && c.id !== `${c.owner}.${PLUGIN_SCREEN_COMMAND}`);
  const item = (menu: string, c: ShellCommand): AppMenuItem => ({ id: slug(c.id), label: c.label, command: c.id, args: {}, address: at(menu, slug(c.id)) });

  const own: AppSubmenu = { id: 'app', label: app.name, items: pressable.filter((c) => !c.group).map((c) => item('app', c)) };
  // its settings screen (amberx-app-settings@1), on a shell that has them
  if (has(SETTINGS_OPEN_COMMAND)) own.items.push({ id: 'settings', label: 'Settings', command: SETTINGS_OPEN_COMMAND, args: { app: app.id }, address: at('app', 'settings') });
  const uninstall = `${app.id}.${APP_COMMANDS.uninstall}`;
  if (has(uninstall)) {
    own.items.push({
      id: 'uninstall', label: `Uninstall ${app.name}`, command: uninstall, args: {}, address: at('app', 'uninstall'),
      confirm: `Uninstall ${app.name}? Its icon, window, menus, commands and everything its plugins saved are removed.`,
    });
  }

  const groups: AppSubmenu[] = [];
  for (const c of pressable.filter((x) => x.group)) {
    const id = slug(c.group!);
    let g = groups.find((x) => x.id === id);
    if (!g) groups.push((g = { id, label: c.group!, items: [] }));
    g.items.push(item(id, c));
  }
  groups.sort((a, b) => a.label.localeCompare(b.label));

  const windowItems: Array<[string, string, string]> = [
    ['minimize', 'Minimize', 'amberx.window.minimize'],
    ['maximize', win.maximized ? 'Restore' : 'Maximize', 'amberx.window.maximize'],
    // (an app with no icon on the desktop has no pin in the dock either)
    ...(app.desktop === false ? [] : [win.pinned ? ['unpin', 'Unpin from the dock', 'amberx.unpin'] : ['pin', 'Pin to the dock', 'amberx.pin']] as Array<[string, string, string]>),
    ['close', 'Close', 'amberx.window.close'],
  ];
  const windowMenu: AppSubmenu = {
    id: 'window', label: 'Window',
    items: windowItems.filter(([, , command]) => has(command)).map(([id, label, command]) => ({ id, label, command, args: { app: app.id }, address: at('window', id) })),
  };

  // a submenu with nothing in it is not drawn, and two that would share an id are one
  const menus: AppSubmenu[] = [];
  for (const m of [own, ...groups, windowMenu]) {
    if (!m.items.length) continue;
    const have = menus.find((x) => x.id === m.id);
    if (have) have.items.push(...m.items); else menus.push(m);
  }
  return { $axf: APP_FRAME, id: appMenuId(app.id), app: app.id, label: app.name, menus };
}

/* ================================================================== the registry */

export interface RegisteredApp extends AppManifest {
  /** its plugins that are loaded */
  loaded: string[];
  /** the plugins its manifest names that are not there, and why */
  missing: Array<{ plugin: string; code: string; message: string }>;
}

/** The page showing in an app's window: the plugin it belongs to, and whether that plugin answers a page (`<plugin>.screen`). */
export interface AppPage { plugin: string; label: string; icon?: string; screen: boolean }
export interface AppView { nav: AppNav; menu: AppMenu; page?: AppPage }
/** The command a plugin answers its page with (page@1, `engines/page.ts`), registered as `<plugin id>.screen`. */
export const PLUGIN_SCREEN_COMMAND = 'screen';

export interface AppLeftovers {
  id: string;
  clean: boolean;
  /** still an app of the shell */
  installed: boolean;
  commands: string[];
  /** still a tile on the desktop, a window, or a button in the dock */
  tile: boolean; window: boolean; dock: boolean;
  /** still in the saved list of installed apps (null = no store here to hold one) */
  saved: boolean | null;
  /** plugins of it that are still loaded */
  plugins: string[];
}

export interface AppRegistry {
  readonly frame: typeof APP_FRAME;
  /** install an app from its manifest: its icon, window, nav, app menu and voice commands come with it */
  install(manifest: unknown): Promise<ShellResult>;
  /** remove an app and everything it added, its plugins and what they saved included */
  uninstall(id: string): Promise<ShellResult>;
  /** at start: install what the saved list names (the host's manifests on a first start) */
  restore(): Promise<ShellResult>;
  /** the apps installed from a manifest */
  apps(): RegisteredApp[];
  /** the host's manifests that are not installed */
  available(): AppManifest[];
  nav(id: string): AppNav | null;
  menu(id: string, win?: AppWindowState): AppMenu | null;
  /**
   * The page showing in an app's window: the plugin whose nav entry was run last (by a tap, by voice, by REST), else
   * the first of its plugins that answers a page. Null for an app with no plugin in its nav. Which page shows is the
   * running shell's, like its open windows: nothing of it is saved, and a restart starts on the first page. Null too
   * for an app with no icon on the desktop (`desktop: false`): its plugins' pages show in their own windows only.
   */
  page(key: string): AppPage | null;
  /** the nav and app menu of every app that has a window open, as a port draws them inside it, and the page showing */
  views(windows: ReadonlyArray<{ app: string; key?: string; pinned?: boolean; maximized?: boolean }>): Record<string, AppView>;
  leftovers(id: string): Promise<AppLeftovers>;
  /** resolves once nothing is being saved in the background */
  idle(): Promise<void>;
  /** stop listening to the shell */
  dispose(): void;
}

interface Registered { manifest: AppManifest; missing: RegisteredApp['missing'] }

export function createAppRegistry(o: {
  shell: AmberxShell;
  /** the manifests that may be installed; a function is asked every time (a user's list changes when Brett shares an app) */
  catalog?: readonly unknown[] | (() => readonly unknown[]);
  loader?: PluginLoader | null; store?: ShellStoreSource;
  /**
   * what a first start installs (nothing saved yet): the ids of manifests in the catalog, asked at that moment. None =
   * every manifest of the catalog, as the owner's desktop has always started. A user's desktop starts with the short
   * starter set Brett chose (amberx-users@1).
   */
  starter?: () => readonly string[];
}): AppRegistry {
  const { shell } = o;
  const loader = o.loader ?? null;
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  const registered = new Map<string, Registered>();
  /** ids the registry itself is taking out of the shell right now */
  const leaving = new Set<string>();
  let saving: Promise<void> = Promise.resolve();

  // the host's manifests, checked once per list: one that is wrong is never offered
  let seenList: readonly unknown[] | null = null;
  let checked = new Map<string, AppManifest>();
  const catalogNow = (): Map<string, AppManifest> => {
    let list: readonly unknown[] = [];
    try { list = typeof o.catalog === 'function' ? o.catalog() : o.catalog ?? []; } catch { list = []; }
    if (list === seenList) return checked;
    const next = new Map<string, AppManifest>();
    for (const raw of Array.isArray(list) ? list : []) if (!appManifestProblems(raw).length && !next.has((raw as AppManifest).id)) next.set((raw as AppManifest).id, clean(raw as AppManifest));
    seenList = list; checked = next;
    return next;
  };

  /* ---------------- the saved list: the shell's part of the store on axHub ---------------- */

  const store = (): ShellStore => {
    const s = o.store ? o.store(SHELL_STORE_OWNER) : shell.db ? shell.db.store(SHELL_STORE_OWNER) : null;
    if (!s) throw new ShellError('not_available', 'the store on axHub is not available here');
    return s;
  };
  const unavailable = (e: unknown) => (e instanceof ShellError && e.code === 'not_available') || (e as { code?: unknown } | null)?.code === 'unavailable';
  /** The manifests of the saved list, or null when nothing was ever saved (or there is no store). */
  const savedList = async (): Promise<AppManifest[] | null> => {
    let doc: unknown;
    try { doc = await store().value(APPS_DOC, null); } catch (e) {
      if (unavailable(e)) return null;
      throw e;
    }
    if (!isObj(doc) || !Array.isArray(doc.apps)) return null;
    return doc.apps.filter((m): m is AppManifest => !appManifestProblems(m).length).map(clean);
  };
  /** Write the list of installed apps; answers false where there is no store to hold it. */
  const save = async (): Promise<boolean> => {
    try { await store().set(APPS_DOC, { $axf: APP_FRAME, apps: [...registered.values()].map((r) => r.manifest) }); return true; } catch (e) {
      if (unavailable(e)) return false;
      throw e;
    }
  };

  /* ---------------- what an app has ---------------- */

  const pluginsOf = (id: string) => (loader ? loader.plugins().filter((p) => p.app === id) : []);
  /**
   * window key → the plugin whose page shows in that window (the running shell's; never saved). An app's first window
   * has the app's id as its key; each other window of it (New window) has its own, so two windows of one app each keep
   * their own page.
   */
  const pageOf = new Map<string, string>();
  const hasScreen = (plugin: string) => shell.commands(plugin).some((c) => c.id === `${plugin}.${PLUGIN_SCREEN_COMMAND}`);
  const page = (key: string): AppPage | null => {
    const id = keyParts(key).app;
    if (!registered.has(id) || !loader) return null;
    // an app with no icon of its own shows no plugin's page in its window: each page is in its plugin's own window,
    // so nothing is drawn (and addressed) twice. Its window keeps the nav and the menu: the ways to them.
    if (registered.get(id)!.manifest.desktop === false) return null;
    const entries = loader.nav(id);
    // the one asked for last, while its plugin is still there; else the first that has a page; else the first entry
    const e = entries.find((x) => x.plugin === pageOf.get(key)) ?? entries.find((x) => hasScreen(x.plugin)) ?? entries[0];
    if (!e) return null;
    return { plugin: e.plugin, label: e.label, ...(e.icon ? { icon: e.icon } : {}), screen: hasScreen(e.plugin) };
  };
  const navOf = (key: string): AppNav => {
    const id = keyParts(key).app;
    const nav = appNav(id, loader ? loader.nav(id) : []);
    const now = page(key)?.plugin;
    if (now) for (const s of nav.sections) for (const item of s.items) if (item.plugin === now) item.current = true;
    return nav;
  };
  const menuOf = (r: Registered, win: AppWindowState = {}): AppMenu => {
    const all = shell.commands();
    const mine = new Set(pluginsOf(r.manifest.id).map((p) => p.id));
    return appMenu(r.manifest, all.filter((c) => mine.has(c.owner)), all, win);
  };

  /** The commands every app gets: by its name, so each one works by voice the moment the app is installed. */
  const commandsOf = (m: AppManifest): ShellCommandSpec[] => {
    const name = m.name;
    const there = () => {
      const r = registered.get(m.id);
      if (!r) throw new ShellError('not_available', `${name} is not installed`);
      return r;
    };
    return [
      { id: APP_COMMANDS.open, label: `Open ${name}`, phrases: [name, `open ${name}`, `launch ${name}`, `start ${name}`], run: (_a, ctx) => ctx.run('amberx.open', { app: m.id }) },
      { id: APP_COMMANDS.close, label: `Close ${name}`, phrases: [`close ${name}`, `quit ${name}`], run: (_a, ctx) => ctx.run('amberx.window.close', { app: m.id }) },
      {
        id: APP_COMMANDS.menu, label: `${name} menu`, phrases: [`${name} menu`, `show the ${name} menu`, `what can ${name} do`],
        run: async () => {
          const w = (await shell.workspace()).windows.find((x) => x.app === m.id);
          return { menu: menuOf(there(), w ? { pinned: w.pinned, maximized: w.maximized } : {}) };
        },
      },
      { id: APP_COMMANDS.nav, label: `${name} navigation`, phrases: [`${name} navigation`, `show the ${name} navigation`, `where can i go in ${name}`], run: () => { there(); return { nav: navOf(m.id) }; } },
      {
        // removing an app is asked twice: by a press with `confirm`, or by saying "confirm uninstall <name>"
        id: APP_COMMANDS.uninstall, label: `Uninstall ${name}`, group: 'App', phrases: [`uninstall ${name}`, `remove ${name}`, `* uninstall ${name}`, `* remove ${name}`],
        run: async (args) => {
          there();
          const confirmed = args.confirm === true || (CONFIRM_WORDS as readonly string[]).includes(cleanPhrase(args.words));
          if (!confirmed) {
            return { app: m.id, removed: [], needsConfirm: true, message: `Uninstalling ${name} removes its icon, window, menus, commands and everything it and its plugins saved: ${DB_UNINSTALL_NOTE} Say "confirm uninstall ${name}" to do it.` };
          }
          const r = await uninstall(m.id);
          if (!r.ok) throw new ShellError(r.code, r.message);
          return r;
        },
      },
    ];
  };

  /* ---------------- install and uninstall ---------------- */

  /** Put an app into the shell with its plugins; nothing is saved here. */
  async function put(m: AppManifest): Promise<ShellResult> {
    if (registered.has(m.id)) return shellFailure('invalid', `"${m.id}" is already installed: one instance per app`);
    const spec: ShellAppSpec = { id: m.id, label: m.name, ...(m.icon ? { icon: m.icon } : {}), kind: 'app', ...(m.desktop === false ? { desktop: false } : {}), ...(m.single === true ? { single: true } : {}), commands: commandsOf(m) };
    const r = shell.install(spec);
    if (!r.ok) return r;
    const entry: Registered = { manifest: m, missing: [] };
    registered.set(m.id, entry);
    // its plugins: one that is not there, breaks the contract or belongs elsewhere is reported, and the app still installs
    for (const folder of m.plugins) {
      const miss = (code: string, message: string) => entry.missing.push({ plugin: folder, code, message });
      if (!loader) { miss('not_available', `plugin "${folder}" is not available here`); continue; }
      const before = loader.plugins().find((p) => p.folder === folder);
      if (before) {
        if (before.app !== m.id) miss('invalid', `plugin "${folder}" does not belong to ${m.name}`);
        continue;
      }
      let lr: ShellResult;
      try { lr = await loader.load(folder); } catch (e) { lr = shellFailure('failed', said(e)); }
      if (!lr.ok) { miss(lr.code, lr.message); continue; }
      const now = loader.plugins().find((p) => p.folder === folder);
      if (now && now.app !== m.id) {
        // it loaded as an app of its own, or as another app's: an app only gets the plugins that name it
        await loader.unload(now.id);
        miss('invalid', `plugin "${folder}" does not say it belongs to ${m.name}`);
      }
    }
    return ok({ app: m.id, commands: shell.commands(m.id).map((c) => c.id), plugins: pluginsOf(m.id).map((p) => p.id), missing: entry.missing });
  }

  /** Take an app out of the shell: its plugins and what they saved first, then the app itself. */
  async function take(id: string): Promise<{ r: ShellResult; removed: string[] }> {
    const removed: string[] = [];
    leaving.add(id);
    try {
      for (const p of pluginsOf(id)) {
        const pr = await loader!.uninstall(p.id);
        if (!pr.ok && pr.code !== 'not_available') return { r: pr, removed };
        removed.push(p.id);
      }
      // the app's own schema and role in Postgres go too, after a backup that can be restored (amberx-db@1); its
      // plugins' went with them above. Before the shell lets go of it, so the backup holds everything it had.
      if (!o.store && typeof shell.db?.uninstall === 'function') {
        try { await shell.db.uninstall(appOwner(id)); } catch (e) { return { r: shellFailure('failed', `what "${id}" saved could not be backed up and removed: ${said(e)}`), removed }; }
      }
      const r = await shell.uninstall(id);
      registered.delete(id);
      if (!r.ok && r.code !== 'not_available') return { r, removed };
      removed.push(id);
      return { r: ok({}), removed };
    } finally { leaving.delete(id); }
  }

  async function install(raw: unknown): Promise<ShellResult> {
    const problems = appManifestProblems(raw);
    if (problems.length) return shellFailure('invalid', `this is not an app manifest (${APP_FRAME}): ${problems.join('; ')}`);
    const m = clean(raw as AppManifest);
    await saving;
    const r = await put(m);
    if (!r.ok) return r;
    let saved: boolean;
    try { saved = await save(); } catch (e) {
      // all or nothing: an app that could not be written down is not installed
      await take(m.id);
      return shellFailure('failed', `${m.name} could not be installed: the list of installed apps was not saved (${said(e)})`);
    }
    return ok({ ...r, saved, nav: navOf(m.id), menu: menuOf(registered.get(m.id)!) });
  }

  async function uninstall(id: string): Promise<ShellResult> {
    if (!registered.has(id)) return shellFailure('not_available', `no app "${String(id)}" was installed from a manifest`);
    await saving;
    const { r, removed } = await take(id);
    if (!r.ok) return r;
    await loader?.idle();
    let saved: boolean;
    try { saved = await save(); } catch (e) {
      return shellFailure('failed', `"${id}" was removed, but the list of installed apps could not be saved: ${said(e)}`);
    }
    return ok({ removed, saved, leftovers: await leftovers(id) });
  }

  async function restore(): Promise<ShellResult> {
    await saving;
    let list: AppManifest[] | null;
    try { list = await savedList(); } catch (e) { return shellFailure('failed', `the list of installed apps could not be read: ${said(e)}`); }
    const first = list === null;
    const catalog = catalogNow();
    let starter: readonly string[] | null = null;
    if (first && o.starter) { try { starter = o.starter(); } catch { starter = []; } }
    const firstList = starter ? starter.flatMap((id) => (catalog.has(id) ? [catalog.get(id)!] : [])) : [...catalog.values()];
    // a manifest the host ships is newer than the copy that was saved with the app
    const wanted = (list ?? firstList).map((m) => catalog.get(m.id) ?? m);
    const done: string[] = [];
    const refused: Array<{ app: string; code: string; message: string }> = [];
    for (const m of wanted) {
      if (registered.has(m.id)) { done.push(m.id); continue; }
      const r = await put(m);
      if (r.ok) done.push(m.id); else refused.push({ app: m.id, code: r.code, message: r.message });
    }
    let saved = false;
    try { if (first && done.length) saved = await save(); } catch { saved = false; }
    return ok({ installed: done, refused, first, saved });
  }

  async function leftovers(id: string): Promise<AppLeftovers> {
    await saving;
    const commands = shell.commands(id).map((c) => c.id);
    const installed = shell.apps().some((a) => a.id === id);
    const desk = await shell.desktop();
    const work = await shell.workspace();
    const tile = desk.tiles.some((t) => t.id === id) || desk.hidden.some((t) => t.id === id);
    const window = work.windows.some((w) => w.app === id);
    const dock = work.dock.some((d) => d.id === id);
    const plugins = pluginsOf(id).map((p) => p.id);
    let saved: boolean | null = null;
    try { store(); saved = ((await savedList()) ?? []).some((m) => m.id === id); } catch { saved = null; }
    return { id, clean: !registered.has(id) && !installed && !commands.length && !tile && !window && !dock && !saved && !plugins.length, installed, commands, tile, window, dock, saved, plugins };
  }

  /* ---------------- the shell's own commands for apps ---------------- */

  const available = (): AppManifest[] => [...catalogNow().values()].filter((m) => !registered.has(m.id) && !shell.apps().some((a) => a.id === m.id)).sort((a, b) => a.name.localeCompare(b.name));
  const extended = shell.extend([
    {
      id: REGISTRY_COMMANDS.install, label: 'Install an app', group: 'Apps', address: `${DESKTOP_ADDRESS}/function:app-install`,
      phrases: ['install *', 'install the * app', 'add the * app'],
      run: async (args) => {
        // a manifest handed over, or the name of one the host ships
        const asked = args.manifest ?? findApp(available().map((m) => ({ id: m.id, label: m.name })), args.app ?? args.words)?.id;
        const manifest = typeof asked === 'string' ? catalogNow().get(asked) : asked;
        if (!manifest) throw new ShellError('not_available', `no app called "${String(args.app ?? args.words ?? '')}" can be installed here`);
        const r = await install(manifest);
        if (!r.ok) throw new ShellError(r.code, r.message);
        return r;
      },
    },
    {
      id: REGISTRY_COMMANDS.available, label: 'List the apps that can be installed', group: 'Apps', address: `${DESKTOP_ADDRESS}/function:app-available`,
      phrases: ['what apps can i install', 'list the apps i can install', 'what can i install'],
      run: () => ({ available: available().map((m) => ({ id: m.id, name: m.name, ...(m.icon ? { icon: m.icon } : {}), address: installAddress(m.id) })) }),
    },
  ]);
  if (!extended.ok) throw new ShellError(extended.code, `the app registry could not add its commands: ${extended.message}`);

  // A plugin's nav entry was run (a tap on it, "build studio" said, REST): its page is the one showing in its app's
  // window from now on, and the window comes up, so asking for a page shows it whoever asked.
  const offRan = shell.ran(async (command, args) => {
    if (!loader) return;
    // a command that names who asked (`by`: a pipeline, axHub, an agent over REST) never moves the screen
    if (typeof args?.by === 'string' && args.by.trim()) return;
    const e = loader.nav().find((x) => x.command === command && x.app && registered.has(x.app));
    if (!e?.app) return;
    // an app with no icon of its own: the plugin's page opens in the plugin's own window, as its icon opens it
    if (registered.get(e.app)?.manifest.desktop === false) { if (hasScreen(e.plugin)) await shell.run('amberx.open', { app: e.plugin }); return; }
    // the window it shows in: the app's one on top when that is where it was asked, else its first
    const top = shell.state();
    const key = top.app === e.app && top.window ? top.window : e.app;
    pageOf.set(key, e.plugin);
    if (!hasScreen(e.plugin)) return;
    if (key === e.app) await shell.run('amberx.open', { app: e.app });
    else await shell.run('amberx.window.show', { window: key });
    // the app's settings screen covers its page while it is open: a page that is asked for is shown, so it closes
    // (on a shell that has settings; one that has none answers not available, and nothing is in the way)
    // (a plugin's settings page shown there is closed by its own command, which closes the screen too)
    const hidden = await shell.run(SETTINGS_HIDE_COMMAND, { app: e.app });
    if (!hidden.ok) await shell.run(SETTINGS_CLOSE_COMMAND, { app: e.app });
  });

  // An app the shell removed without the registry asking is gone all the same: it leaves the saved list too. Its
  // plugins left with it (the shell's doing) and the loader clears what they saved.
  const off = shell.on('app.uninstalled', (d) => {
    const id = isObj(d) && typeof d.id === 'string' ? d.id : '';
    for (const k of [...pageOf.keys()]) if (keyParts(k).app === id) pageOf.delete(k);
    if (!registered.has(id) || leaving.has(id)) return;
    registered.delete(id);
    saving = saving.then(() => save()).then(() => undefined, () => undefined);
  });

  // a new window of an app starts on the page of the window it came from; a closed one forgets its page
  const offWin = [
    shell.on('window.opened', (d) => {
      const r = isObj(d) ? d : {};
      if (typeof r.window === 'string' && typeof r.from === 'string' && pageOf.has(r.from)) pageOf.set(r.window, pageOf.get(r.from)!);
    }),
    shell.on('window.closed', (d) => { const r = isObj(d) ? d : {}; if (typeof r.window === 'string' && r.window !== r.app) pageOf.delete(r.window); }),
  ];

  return Object.freeze({
    frame: APP_FRAME,
    install, uninstall, restore, leftovers,
    apps: (): RegisteredApp[] => [...registered.values()].map((r) => ({ ...r.manifest, plugins: [...r.manifest.plugins], loaded: pluginsOf(r.manifest.id).map((p) => p.id), missing: [...r.missing] })).sort((a, b) => a.id.localeCompare(b.id)),
    available,
    nav: (id: string) => (registered.has(id) ? navOf(id) : null),
    menu: (id: string, win?: AppWindowState) => { const r = registered.get(id); return r ? menuOf(r, win) : null; },
    page,
    views: (windows: ReadonlyArray<{ app: string; key?: string; pinned?: boolean; maximized?: boolean }>): Record<string, AppView> => Object.fromEntries(windows.filter((w) => registered.has(w.app)).map((w) => {
      const key = w.key ?? w.app;
      const now = page(key);
      return [key, { nav: navOf(key), menu: menuOf(registered.get(w.app)!, { pinned: w.pinned, maximized: w.maximized }), ...(now ? { page: now } : {}) }];
    })),
    idle: async () => { await saving; await loader?.idle(); },
    dispose: () => { off(); offRan(); for (const o2 of offWin) o2(); },
  });
}
