/**
 * amberx-shell@1: the AmberX shell (build "AmberX shell", Dec 2026).
 *
 * The shell is the app every other app and plugin runs on. It does three things and nothing else:
 *
 *   engines   it runs every engine of the framework (`amberx-engines.ts`: all of `framework/core/engines`) and hands
 *             them out. An app or plugin takes the engines from the shell (`ctx.engines`) and never carries a copy.
 *   commands  every action is a command with an id, a console-control@1 address and spoken phrases, run the same way
 *             by a tap, by voice (`shell.voice`), REST and MCP. A command that is not there answers `not_available`
 *             and breaks nothing.
 *   desktop   its only screen of its own is the AmberX desktop (`amberx-desktop.ts`): an icon per installed app, the
 *             windows apps open in (the framework's windows engine) and a dock of pinned and open apps (pins kept as
 *             a dock@1 snapshot, the dock engine's). Every other screen belongs to an app.
 *
 * Apps and plugins plug in with `install` and leave with `uninstall`, which removes everything they added (commands,
 * event listeners, their desktop tile), so nothing of them is left behind. They reach each other only through
 * commands and events, never through each other's code.
 *
 * The shell stores nothing itself: no file, no browser storage. Everything it saves (the desktop arrangement) and every
 * app's and plugin's data and settings go to Postgres on axHub: the host gives the shell its database (`db`,
 * `amberx-db.ts`: the tables of `amberx-db-schema.sql`), or its own view of axHub's Postgres (`store`: data-store@1
 * `ownerStore`). With neither the shell still runs; anything that would save answers `not_available`.
 *
 * Nobody signs into the shell: you sign into axHub (`auth`, `amberx-auth.ts`). The shell has no sign-in screen and
 * takes no password; it asks axHub who is signed in, and that one answer signs the person into the shell and every
 * app on it (`ctx.user()`), so no app asks again. Signed out of axHub is signed out of all of them: every command but
 * the sign-in ones answers `not_signed_in`, the open app is closed and the desktop shows no tile. A host that already
 * lets only a signed-in hub session through (the wall) may give no `auth`; then the shell asks nobody.
 *
 * Pure: no DOM, no React. A port draws the desktop from `shell.desktop()` with the framework's controls and the skin.
 * The old console does not use this file. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import {
  APP_TAB_KIND, movePin, DESKTOP_ADDRESS, DESKTOP_COMMANDS, DESKTOP_DOC, DESKTOP_SCREEN, DOCK_DOC, DOCK_GROUP, DOCK_PREFS_DOC, MAX_WINDOWS_PER_APP, WINDOW_MOVES, WINDOW_PLACES_DOC, WINDOW_SIZE, desktopModel, emptyArrangement, findApp, keyParts, normalizeDockPrefs, windowKey,
  forgetApp, hideTile, iconless, moveTile, normalizeArrangement, pinApp, pinnedIds, screenSize, showTile, unpinApp, workspaceModel,
  type DesktopArrangement, type DesktopModel, type OpenWindow, type WorkspaceModel,
} from './amberx-desktop';
import { ENGINE_HOST, type EngineHost } from './amberx-engines';
import type { AmberxDb } from './amberx-db';
import type { AmberxFiles, OwnerFiles } from './amberx-files';
import { AUTH_COMMANDS, AUTH_WHERE, type AmberxAuth, type AuthPerson, type AuthState } from './amberx-auth';

// The database is its own file; the shell hands its types on, so the plugin loader reaches it through the shell.
export type { AmberxDb, AmberxSql, DbStore } from './amberx-db';
// The same for the file store: a plugin's contract names its files through the shell.
export type { OwnerFiles } from './amberx-files';

export const SHELL_FRAME = 'amberx-shell@1';
/** The shell's own id: the owner of the desktop and its commands. No app or plugin may take it. */
export const SHELL_ID = 'amberx';
/** The command a page runs to say where a window was left (window-float@1): `{ key, place }`, kept on axHub. */
export const WINDOW_PLACE_COMMAND = 'amberx.window.place';
/**
 * The workspace as the shell says it: the windows and the dock, and for the page that draws the windows (the window
 * library) where each was left (`places`, by the windows engine's key: person, window, screen size) and the move
 * that was last asked for somewhere else (`asked`: done once by the page; `n` only ever grows).
 */
/** A window's place as the windows engine saves it (`savePlace` / `readPlace` of window-float@1). */
export interface WindowPlace { $axf: string; x: number; y: number; width: number; height: number; fullScreen: boolean; screen: { width: number; height: number } }
export type ShellWorkspace = WorkspaceModel & { places?: Record<string, WindowPlace>; asked?: { n: number; command: string; window: string } };
/** The shell's part of the store on axHub. An app or plugin gets `plugins/<its id>`. */
export const SHELL_STORE_OWNER = 'plugins/amberx-shell';
export const SHELL_CODES = Object.freeze(['not_available', 'invalid', 'failed', 'not_signed_in'] as const);
export type ShellCode = (typeof SHELL_CODES)[number];
/** What the shell tells everyone about (`shell.on`). Apps and plugins may emit their own, named `<their id>.<event>`. */
export const SHELL_EVENTS = Object.freeze(['app.installed', 'app.uninstalled', 'app.opened', 'desktop.shown', 'desktop.changed', 'signed.in', 'signed.out'] as const);

const ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const COMMAND_RE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

/* ================================================================== types */

export interface ShellFailure { $axf: typeof SHELL_FRAME; ok: false; code: ShellCode; message: string; command?: string }
export interface ShellSuccess { $axf: typeof SHELL_FRAME; ok: true; command?: string; [k: string]: unknown }
export type ShellResult = ShellSuccess | ShellFailure;

/** One owner's view of the store on axHub (what data-store@1 `ownerStore` answers; only what the shell uses). */
export interface ShellStore {
  value(rel: string, fallback?: unknown): Promise<unknown>;
  set(rel: string, data: unknown): Promise<unknown>;
  delete(rel: string): Promise<unknown>;
}
/** The host's store: asked for one owner's view (`plugins/<id>`); null when there is no store here. */
export type ShellStoreSource = (owner: string) => ShellStore | null | undefined;

export interface ShellCommandSpec {
  /** local id; the shell registers it as `<owner>.<id>` */
  id: string;
  label: string;
  /** spoken phrases; a phrase holding ` * ` or ending in ` *` takes those words as `args.words`. None given = the label. */
  phrases?: string[];
  /** console-control@1 address; none given = `function:<owner>.<id>` */
  address?: string;
  /** the submenu it sits in, where a menu lists it */
  group?: string;
  /** what running it does: `read`, `change` (when not said), `remove` or `host` (amberx-plugin@1, COMMAND_EFFECTS) */
  effect?: string;
  /** what it takes, in one line */
  takes?: string;
  run(args: Record<string, unknown>, ctx: ShellContext): unknown | Promise<unknown>;
}

export interface ShellCommand {
  id: string;
  owner: string;
  label: string;
  address: string;
  phrases: string[];
  group?: string;
  /** what running it does, where its owner said so */
  effect?: string;
  /** what it takes, in one line, where its owner said so */
  takes?: string;
}

export interface ShellAppSpec {
  id: string;
  label: string;
  icon?: string;
  /** `app` gets a desktop tile; `plugin` belongs to an app (`app`) and leaves with it */
  kind?: 'app' | 'plugin';
  /** a plugin's app */
  app?: string;
  /**
   * a plugin of an app with a screen of its own (it answers `<id>.screen`): its tile shows on the desktop until it is
   * taken off. Without it such a plugin's tile shows once it is put on (Show on desktop), unless its app has no icon:
   * then it is on by itself. On an app only `false` is said: it has no tile and no pin, and each of its plugins with
   * a screen has its own (it still opens in its window by name and by command).
   */
  desktop?: boolean;
  /** it runs in one window only: New window is never offered for it, whatever the dock says */
  single?: boolean;
  /** its manifest's `titleBar` (desktop-titlebar@1): what its window's title bar holds; handed to the page as it is */
  titleBar?: Record<string, unknown>;
  /** its manifest's `layout` (desktop-layout@1): the pieces it keeps where they are (`keep: [{ piece, reason }]`); handed to the page as it is */
  layout?: Record<string, unknown>;
  commands?: ShellCommandSpec[];
  /** called once the app is installed, with everything it may use */
  start?(ctx: ShellContext): void;
  /** called when it is uninstalled, before the shell removes what it added */
  stop?(): void;
}

export interface ShellApp {
  id: string; label: string; icon?: string; kind: 'app' | 'plugin'; app?: string;
  /** a plugin of an app that answers `<id>.screen`: it may have a desktop tile and opens in a window of its own */
  screen?: boolean;
  /** such a plugin's tile is on unless it was taken off; on an app, `false` = it has no tile and no pin */
  desktop?: boolean;
  /** it runs in one window only (its manifest says so): never opened twice */
  single?: boolean;
  /** its manifest's `titleBar` and `layout`, where it has them (the page's window and layout engine read them) */
  titleBar?: Record<string, unknown>;
  layout?: Record<string, unknown>;
}
/** The command a plugin of an app answers with its own screen; one that has it may be on the desktop (`<id>.screen`). */
export const OWN_SCREEN_COMMAND = 'screen';

/** Everything an app or plugin gets from the shell. It has no other way in. */
export interface ShellContext {
  /** its own id */
  readonly id: string;
  /** the shell's engines: the framework's, never a copy */
  readonly engines: EngineHost;
  /** its own part of the store on axHub; every call answers `not_available` when there is no store */
  readonly store: ShellStore;
  /**
   * its own photos, videos and files (amberx-files@1): walled off like its store, the bytes on axHub's file service.
   * Every call answers `not_available` when the host has no file store.
   */
  readonly files: OwnerFiles;
  /** who is signed in, as axHub says: the shell's sign-in is every app's, so an app never asks for one of its own */
  user(): AuthPerson | null;
  /** run any registered command (its own or another's) */
  run(command: string, args?: Record<string, unknown>): Promise<ShellResult>;
  /** listen to an event; the listener is removed when this app is uninstalled */
  on(event: string, fn: (data: unknown) => void): () => void;
  /** tell everyone; the event is named `<its id>.<event>` */
  emit(event: string, data?: unknown): void;
}

export interface ShellVoiceMatch { command: string; args: Record<string, unknown> }

export interface AmberxShell {
  readonly frame: typeof SHELL_FRAME;
  readonly engines: EngineHost;
  /** the shell's database (Postgres on axHub), or null when the host gave none */
  readonly db: AmberxDb | null;
  /** the sign-in through axHub, or null when the host gave none (it lets only a signed-in hub session through itself) */
  readonly auth: AmberxAuth | null;
  /** who is signed in, asked of axHub; with no `auth` the shell asks nobody and answers null */
  session(): Promise<AuthState | null>;
  /** the screens the shell owns: the desktop, and only the desktop */
  screens(): string[];
  /** what is on screen: the desktop (`app: null`) or the app whose window is on top, which draws its own screens */
  state(): { screen: typeof DESKTOP_SCREEN | 'app'; app: string | null; /** the key of the window on top (`windowKey`) */ window: string | null };
  install(app: ShellAppSpec): ShellResult;
  uninstall(id: string): Promise<ShellResult>;
  /**
   * Commands of the shell itself that live in a file of their own (the app registry, `amberx-apps.ts`): registered as
   * `amberx.<id>`, all or none. Only the host holds the shell, so no app or plugin can reach this.
   */
  extend(commands: ShellCommandSpec[]): ShellResult;
  apps(): ShellApp[];
  commands(owner?: string): ShellCommand[];
  run(command: string, args?: Record<string, unknown>): Promise<ShellResult>;
  /** the command a spoken phrase means, or null */
  match(text: unknown): ShellVoiceMatch | null;
  /** run what was said */
  voice(text: unknown): Promise<ShellResult>;
  on(event: string, fn: (data: unknown) => void): () => void;
  /**
   * Hear every command that ran and answered ok, whoever ran it (a tap, voice, REST, MCP, another plugin), before its
   * answer goes out: the host's own parts follow what happened (the app registry shows the page of the plugin that
   * was opened). It is waited for, so what it does is done when the answer is read; what it throws is its own
   * trouble. Only the host holds the shell, so no app or plugin can reach this. Returns the way to stop hearing.
   */
  ran(fn: (command: string, args: Record<string, unknown>, result: ShellSuccess) => void | Promise<void>): () => void;
  desktop(): Promise<DesktopModel>;
  /** the open windows and the dock (pinned and open apps), as a port draws them */
  workspace(): Promise<ShellWorkspace>;
  /**
   * Let go of this shell: every app and plugin is stopped and every listener dropped, and nothing saved is touched (not
   * an uninstall). A host that keeps one shell per signed-in account (amberx-users@1) lets go of an idle one this way;
   * the next request makes it again from what is saved. Only the host holds the shell.
   */
  dispose(): void;
}

/* ================================================================== helpers */

export class ShellError extends Error {
  code: ShellCode;
  constructor(code: ShellCode, message: string) { super(message); this.name = 'ShellError'; this.code = code; }
}

export const shellFailure = (code: ShellCode, message: string, command?: string): ShellFailure =>
  ({ $axf: SHELL_FRAME, ok: false, code, message, ...(command ? { command } : {}) });

const success = (command: string | undefined, data: unknown): ShellSuccess => ({
  ...(data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : data === undefined ? {} : { value: data }),
  $axf: SHELL_FRAME, ok: true, ...(command ? { command } : {}),
});

/** What is wrong with an app or plugin asking to be installed (empty = it may be). Pure. */
export function appSpecProblems(spec: unknown): string[] {
  const out: string[] = [];
  if (!spec || typeof spec !== 'object') return ['an app is an object with an id and a label'];
  const s = spec as Partial<ShellAppSpec>;
  if (typeof s.id !== 'string' || !ID_RE.test(s.id)) out.push('id must be lower case letters, digits and dashes');
  else if (s.id === SHELL_ID) out.push(`"${SHELL_ID}" is the shell's own id`);
  if (typeof s.label !== 'string' || !s.label.trim()) out.push('label is required');
  const kind = s.kind ?? 'app';
  if (kind !== 'app' && kind !== 'plugin') out.push('kind is "app" or "plugin"');
  if (kind === 'plugin' && (typeof s.app !== 'string' || !s.app)) out.push('a plugin names the app it belongs to');
  if (kind === 'app' && s.app !== undefined) out.push('only a plugin names an app');
  if (s.desktop !== undefined && typeof s.desktop !== 'boolean') out.push('desktop is true or false');
  if (s.single !== undefined && typeof s.single !== 'boolean') out.push('single is true or false');
  if (s.desktop === true && kind !== 'plugin') out.push('only a plugin of an app says it is on the desktop: an app has its tile unless it says desktop is false');
  const seen = new Set<string>();
  for (const c of Array.isArray(s.commands) ? s.commands : []) {
    const cid = typeof c?.id === 'string' ? c.id : '';
    if (!COMMAND_RE.test(cid)) { out.push(`command id "${cid}" must be lower case letters, digits, dots and dashes`); continue; }
    if (seen.has(cid)) out.push(`command "${cid}" is there twice`);
    seen.add(cid);
    if (typeof c.label !== 'string' || !c.label.trim()) out.push(`command "${cid}" needs a label`);
    if (typeof c.run !== 'function') out.push(`command "${cid}" needs a run function`);
    if (c.phrases !== undefined && (!Array.isArray(c.phrases) || c.phrases.some((p) => typeof p !== 'string' || !p.trim()))) out.push(`command "${cid}" has a phrase that is not words`);
  }
  return out;
}

interface Pattern { command: string; exact: boolean; weight: number; re: RegExp }

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* ================================================================== the shell */

const OWNER_FILES_CALLS: readonly string[] = Object.freeze(['begin', 'resume', 'send', 'finish', 'put', 'get', 'list', 'update', 'bytes', 'link', 'preview', 'delete', 'restore', 'purge', 'emptyTrash', 'grant', 'revoke', 'grants', 'shared', 'usage']);

export function createAmberxShell(o: { db?: AmberxDb | null; store?: ShellStoreSource; engines?: EngineHost; auth?: AmberxAuth | null; /** the file store, asked for when it is used (it is made after the shell) */ files?: () => AmberxFiles | null | undefined } = {}): AmberxShell {
  const engines = o.engines ?? ENGINE_HOST;
  const db = o.db ?? null;
  const auth = o.auth ?? null;
  // one way to save: the database's tables, or the view of axHub's Postgres the host gave instead
  const source: ShellStoreSource | null = db ? (owner) => db.store(owner) : o.store ?? null;
  // the shell uses its own engines like everyone else: phrases are cleaned and addresses checked by the framework's
  const { cleanPhrase } = engines.get('console-control-voice');
  const { parseAddress } = engines.get('console-control');
  // the desktop's windows are the framework's: one window manager, an app is the one tab of its floating window
  const { WindowManager, readPlace } = engines.get('windows');
  // the pins are a dock@1 snapshot (one group, a tab per pinned app), written and checked by the dock engine
  const { serializeDock, restoreDock } = engines.get('dock');

  const apps = new Map<string, ShellAppSpec>();
  const commands = new Map<string, ShellCommand & { run: ShellCommandSpec['run'] }>();
  const listeners = new Map<string, Set<{ owner: string; fn: (data: unknown) => void }>>();
  /** the host's parts that hear every command that ran (`shell.ran`) */
  const afterRun = new Set<(command: string, args: Record<string, unknown>, result: ShellSuccess) => void | Promise<void>>();
  const wm = new WindowManager(DESKTOP_SCREEN);
  wm.chromeTop = () => wm.workArea?.y ?? 0;
  /** window key (`windowKey`: the app's id for its first, `<app>--<n>` after) → the engine's id of it, in the order they were opened */
  const windowOf = new Map<string, string>();
  /** windows the shell maximized itself because the screen was too small for them; a bigger screen gives them back their size */
  const autoMaximized = new Set<string>();
  /** the screen a port last reported (`amberx.windows.fit`) */
  let screen: { width: number; height: number } | null = null;

  const storeOf = (owner: string): ShellStore => {
    const the = () => {
      const s = source ? source(owner) : null;
      if (!s) throw new ShellError('not_available', `${owner}: the store on axHub is not available here`);
      return s;
    };
    return {
      value: async (rel, fallback = null) => the().value(rel, fallback),
      set: async (rel, data) => the().set(rel, data),
      delete: async (rel) => the().delete(rel),
    };
  };
  const mine = storeOf(SHELL_STORE_OWNER);

  const on = (owner: string, event: string, fn: (data: unknown) => void) => {
    const entry = { owner, fn };
    let set = listeners.get(event);
    if (!set) listeners.set(event, (set = new Set()));
    set.add(entry);
    return () => { listeners.get(event)?.delete(entry); };
  };
  const emit = (event: string, data?: unknown) => {
    // one listener failing never stops the others or the shell
    for (const l of [...(listeners.get(event) ?? [])]) { try { l.fn(data); } catch { /* a listener's own trouble */ } }
  };

  /** One owner's files, looked up when they are used: the owner is fixed here, so an app or plugin cannot name another. */
  const filesOf = (owner: string): OwnerFiles => new Proxy({} as OwnerFiles, {
    get: (_t, key) => {
      if (key === 'owner') return owner;
      // what one owner's files can do, and nothing else of the store (not another owner's, not the store's own)
      if (typeof key !== 'string' || !OWNER_FILES_CALLS.includes(key)) return undefined;
      return (...args: unknown[]) => {
        const all = o.files?.();
        if (!all) return Promise.reject(new ShellError('not_available', `${owner}: the file store on axHub is not available here`));
        const mine = all.of(owner) as unknown as Record<string, (...a: unknown[]) => unknown>;
        if (typeof mine[key] !== 'function') throw new ShellError('invalid', `files.${key} is not something the file store does`);
        return mine[key]!(...args);
      };
    },
  });

  const contextOf = (id: string): ShellContext => Object.freeze({
    id, engines, store: storeOf(id === SHELL_ID ? SHELL_STORE_OWNER : `plugins/${id}`),
    files: filesOf(id === SHELL_ID ? SHELL_STORE_OWNER : `plugins/${id}`),
    user: () => auth?.person() ?? null,
    run: (command: string, args?: Record<string, unknown>) => run(command, args),
    on: (event: string, fn: (data: unknown) => void) => on(id, event, fn),
    emit: (event: string, data?: unknown) => emit(`${id}.${event}`, data),
  });

  const register = (owner: string, spec: ShellCommandSpec, fullId = `${owner}.${spec.id}`) => {
    const address = spec.address ?? `function:${fullId}`;
    parseAddress(address); // throws on an address console-control@1 would refuse
    const phrases = [...new Set((spec.phrases?.length ? spec.phrases : [spec.label]).map((p) => cleanPhrase(p)).filter(Boolean))];
    if (!phrases.length) throw new ShellError('invalid', `command "${fullId}" has no words to say`);
    commands.set(fullId, { id: fullId, owner, label: spec.label.trim(), address, phrases, ...(spec.group ? { group: spec.group } : {}), ...(spec.effect ? { effect: spec.effect } : {}), ...(spec.takes ? { takes: spec.takes } : {}), run: spec.run });
  };

  const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const installed = (): ShellApp[] => [...apps.values()].map((a) => {
    const screen = a.kind === 'plugin' && commands.has(`${a.id}.${OWN_SCREEN_COMMAND}`);
    // a plugin's icon is on when its manifest says so; one that says nothing has it when its app has no icon of its own
    const on = a.desktop ?? (a.kind === 'plugin' && apps.get(a.app ?? '')?.desktop === false);
    return {
      id: a.id, label: a.label, ...(a.icon ? { icon: a.icon } : {}), kind: a.kind ?? 'app', ...(a.app ? { app: a.app } : {}),
      ...(screen ? { screen: true, ...(on ? { desktop: true } : {}) } : {}),
      ...((a.kind ?? 'app') === 'app' && a.desktop === false ? { desktop: false } : {}),
      ...(a.single === true ? { single: true } : {}),
      ...(isPlain(a.titleBar) ? { titleBar: a.titleBar } : {}),
      ...(isPlain(a.layout) ? { layout: a.layout } : {}),
    };
  });

  const arrangement = async (): Promise<DesktopArrangement> => {
    try { return normalizeArrangement(await mine.value(DESKTOP_DOC, null)); } catch (e) {
      if (e instanceof ShellError && e.code === 'not_available') return emptyArrangement();
      throw e;
    }
  };
  const rearrange = async (next: DesktopArrangement) => {
    await mine.set(DESKTOP_DOC, next);
    emit('desktop.changed', next);
    return { desktop: desktopModel(installed(), next) };
  };
  const appArg = (args: Record<string, unknown>) => {
    const app = findApp(installed(), args.app ?? args.words);
    if (!app) throw new ShellError('not_available', `no app called "${String(args.app ?? args.words ?? '')}" is installed`);
    return app;
  };
  /** The app a tile or a pin is asked for: one with no icon has neither, and says where its screens are. */
  const iconArg = (args: Record<string, unknown>) => {
    const app = appArg(args);
    if (iconless(app)) {
      const own = installed().filter((p) => p.kind === 'plugin' && p.app === app.id && p.screen).map((p) => p.label).sort();
      throw new ShellError('not_available', `${app.label} has no icon on the desktop or in the dock${own.length ? `: ${own.join(' and ')} ${own.length === 1 ? 'has its' : 'each have their'} own` : ''}. Say "open ${app.label.toLowerCase()}" to open it.`);
    }
    return app;
  };


  /* ---------------- windows and the dock ---------------- */

  const specOf = (wid: string | undefined) => (wid ? wm.state.windows.find((w) => w.id === wid) ?? null : null);
  const openWindows = (): OpenWindow[] => [...windowOf].flatMap(([key, wid]) => {
    const w = specOf(wid);
    const { app, n } = keyParts(key);
    return w ? [{ app, key, n, window: wid, x: w.x, y: w.y, width: w.width, height: w.height, z: w.z, minimized: w.minimized !== null, maximized: w.maximized === true }] : [];
  });
  /** The window on top, or null: the bare desktop. */
  const focusedWin = (): OpenWindow | null => openWindows().find((w) => w.window === wm.state.focused && !w.minimized) ?? null;
  /** An app's open windows, in the order they were opened. */
  const windowsOf = (appId: string) => openWindows().filter((w) => w.app === appId);
  /** The room windows have: what the port reported, else nothing known (the engine's own default screen). */
  const area = () => wm.workArea ?? (wm.viewport ? { x: 0, y: 0, ...wm.viewport } : null);
  const fitsIn = (size: { width: number; height: number }) => { const a = area(); return !a || (size.width <= a.width && size.height <= a.height); };
  /** Hand the top to the highest window still showing, or to the desktop. */
  const focusNext = () => {
    const next = openWindows().filter((w) => !w.minimized).sort((a, b) => b.z - a.z)[0];
    wm.focus(next ? next.window : DESKTOP_SCREEN);
    if (!next) emit('desktop.shown');
  };
  /**
   * The window a command is about: the one named by its key (`window`), else the app's (`app`, or what was said) one on
   * top, else its highest one.
   */
  const windowArg = (args: Record<string, unknown>) => {
    if (typeof args.window === 'string' && args.window) {
      const key = args.window;
      const wid = windowOf.get(key);
      const app = findApp(installed(), keyParts(key).app);
      if (!app || !wid || !specOf(wid)) throw new ShellError('not_available', `${app ? `That window of ${app.label}` : 'That window'} is not open`);
      return { app, wid, key };
    }
    const app = appArg(args);
    const mine = windowsOf(app.id).sort((a, b) => Number(a.minimized) - Number(b.minimized) || b.z - a.z);
    if (!mine.length) throw new ShellError('not_available', `${app.label} is not open`);
    return { app, wid: mine[0]!.window, key: mine[0]!.key! };
  };
  const closeWindow = (key: string) => {
    const wid = windowOf.get(key);
    if (!wid) return;
    wm.close(wid); // the engine hands the top to its main window: the next one showing takes it back
    windowOf.delete(key);
    autoMaximized.delete(wid);
    emit('window.closed', { app: keyParts(key).app, window: key });
    focusNext();
  };
  /** Close every window of an app (it was uninstalled). */
  const closeApp = (appId: string) => { for (const key of [...windowOf.keys()]) if (keyParts(key).app === appId) closeWindow(key); };
  const closeEveryWindow = () => { for (const key of [...windowOf.keys()]) closeWindow(key); };
  /** Bring a window back to the top; one opened on a bigger screen that does not fit on this one fills it. */
  const bringUp = (wid: string) => {
    wm.restore(wid);
    wm.focus(wid);
    const spec = specOf(wid)!;
    if (!spec.maximized && !fitsIn(spec)) { wm.maximize(wid); autoMaximized.add(wid); }
  };
  const openNew = (app: ShellApp, key: string) => {
    const wid = wm.openFloating([{ id: key, title: app.label, kind: APP_TAB_KIND, ...(app.icon ? { icon: app.icon } : {}), closable: false }], app.label, 'floating', WINDOW_SIZE.width, WINDOW_SIZE.height);
    windowOf.set(key, wid);
    // a screen too small for the window (a phone) gets it filling the screen
    if (!fitsIn(WINDOW_SIZE)) { wm.maximize(wid); autoMaximized.add(wid); }
    return wid;
  };

  /**
   * Open an app in its window; one that is already open comes back to the top instead of opening twice (of several,
   * the one that was on top last).
   */
  const openWindow = (app: ShellApp) => {
    const have = windowsOf(app.id).sort((a, b) => b.z - a.z)[0];
    if (have) { bringUp(have.window); return have.key!; }
    openNew(app, windowKey(app.id));
    emit('window.opened', { app: app.id, window: windowKey(app.id) });
    return windowKey(app.id);
  };

  const dockPrefs = async () => {
    try { return normalizeDockPrefs(await mine.value(DOCK_PREFS_DOC, null)); } catch (e) {
      if (e instanceof ShellError && e.code === 'not_available') return normalizeDockPrefs(null);
      throw e;
    }
  };
  /**
   * Another window of an app (New window): only while the dock lets an app be open more than once, and never for one
   * that runs in one window only. It starts where the window it came from is (`from`: the app's on top), with the
   * app's data and settings shared; from then on each keeps its own place.
   */
  const newWindow = async (app: ShellApp) => {
    const mineNow = windowsOf(app.id);
    if (!mineNow.length) return { key: openWindow(app), n: 1, first: true };
    if (app.single) throw new ShellError('not_available', `${app.label} runs in one window only, so it cannot be opened twice.`);
    if (!(await dockPrefs()).multi) throw new ShellError('not_available', `${app.label} is open in one window. To open it more than once, turn on "Same window more than once" in Dock settings (hold down on the dock).`);
    if (mineNow.length >= MAX_WINDOWS_PER_APP) throw new ShellError('not_available', `${app.label} has ${MAX_WINDOWS_PER_APP} windows open, the most it can have. Close one first.`);
    const from = mineNow.filter((w) => !w.minimized).sort((a, b) => b.z - a.z)[0] ?? mineNow[mineNow.length - 1]!;
    let n = 2;
    while (windowOf.has(windowKey(app.id, n))) n += 1;
    const key = windowKey(app.id, n);
    openNew(app, key);
    emit('window.opened', { app: app.id, window: key, from: from.key });
    return { key, n, first: false };
  };

  /** A port says how big the screen is and which part of it windows may use; every window is put back inside it. */
  const fitWindows = (args: Record<string, unknown>) => {
    const size = screenSize(args);
    if (size) {
      const raw = (args.work && typeof args.work === 'object' ? args.work : {}) as Record<string, unknown>;
      const inner = screenSize(raw);
      const at = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
      const work = inner ? { x: at(raw.x), y: at(raw.y), width: inner.width, height: inner.height } : { x: 0, y: 0, ...size };
      screen = size;
      wm.workArea = work;
      wm.viewport = { width: work.x + work.width, height: work.y + work.height };
    }
    const a = area();
    const top = wm.state.focused;
    for (const w of openWindows().sort((x, y) => x.z - y.z)) {
      const spec = specOf(w.window)!;
      const own = spec.maximized ? spec.restore ?? WINDOW_SIZE : spec;
      if (!fitsIn(own)) {
        // too big for this screen: fill it (again, when the screen changed under a maximized window)
        if (spec.maximized) wm.unmaximize(w.window); else autoMaximized.add(w.window);
        wm.maximize(w.window);
      } else if (spec.maximized && autoMaximized.has(w.window)) {
        wm.unmaximize(w.window);
        autoMaximized.delete(w.window);
      } else if (spec.maximized) {
        wm.unmaximize(w.window);
        wm.maximize(w.window);
      }
      const now = specOf(w.window)!;
      if (a && !now.maximized) {
        const x = Math.max(a.x, Math.min(now.x, a.x + a.width - now.width));
        const y = Math.max(a.y, Math.min(now.y, a.y + a.height - now.height));
        if (x !== now.x || y !== now.y) wm.moveTo(w.window, x, y);
      }
      wm.focus(w.window); // maximizing brings a window up: going bottom to top keeps the order they had
    }
    wm.focus(top ?? DESKTOP_SCREEN);
  };

  const pins = async (): Promise<string[]> => {
    try {
      // an app whose icon went has no pin either: one saved before is left out, and gone at the next save
      const off = new Set(installed().filter(iconless).map((a) => a.id));
      return pinnedIds(restoreDock(await mine.value(DOCK_DOC, null), DESKTOP_SCREEN)?.groups[DOCK_GROUP]?.tabs).filter((id) => !off.has(id));
    } catch (e) {
      if (e instanceof ShellError && e.code === 'not_available') return [];
      throw e;
    }
  };
  const savePins = async (list: string[]) => {
    const by = new Map(installed().map((a) => [a.id, a]));
    const tabs = list.map((id) => ({ id, title: by.get(id)?.label ?? id, kind: APP_TAB_KIND, ...(by.get(id)?.icon ? { icon: by.get(id)!.icon } : {}), closable: false }));
    // no pin left = an empty dock: no group, no tree
    const group = { id: DOCK_GROUP, tabs, active: 0, windowId: DESKTOP_SCREEN };
    await mine.set(DOCK_DOC, serializeDock(tabs.length ? { tree: { kind: 'leaf', groupId: DOCK_GROUP }, groups: { [DOCK_GROUP]: group } } : { tree: null, groups: {} }));
  };
  /* ---- floating windows (window-float@1): where each was left, and a move that was asked for ----
   * A window is drawn, dragged and resized by the page (the window library, framework/libs/windows): how big the
   * screen is and where a window floats on it is the page's to know. The shell keeps what has to outlive the page:
   * each window's size, place and full screen, per screen size, in the signed-in person's rows on axHub; and it
   * passes on a move that was asked for somewhere else (by voice, REST or MCP) to the page that draws the window. */
  const windowMoveIds = new Set<string>(WINDOW_MOVES.map((m) => m.id));
  const PLACE_KEY = /^[a-z0-9._@-]{1,64}\/[a-z0-9._@-]{1,96}\/[a-z0-9._@-]{1,24}$/;
  const PLACES_KEPT = 400;
  let placesNow: Record<string, WindowPlace> | null = null;
  const windowPlaces = async (): Promise<Record<string, WindowPlace>> => {
    if (placesNow) return placesNow;
    let raw: unknown = null;
    try { raw = await mine.value(WINDOW_PLACES_DOC, null); } catch (e) {
      // no store to read (signed out, the store away): nothing kept is known, and nothing is remembered as read
      if (e instanceof ShellError && e.code === 'not_available') return {};
      throw e;
    }
    const out: Record<string, WindowPlace> = {};
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) for (const [k, v] of Object.entries(raw as Record<string, unknown>)) { const place = PLACE_KEY.test(k) ? readPlace(v) : null; if (place) out[k] = place; }
    placesNow = out;
    return out;
  };
  /** The move last asked for: the page that draws the window does it once (`n` only ever grows). */
  let asked: { n: number; command: string; window: string } | null = null;
  const ask = (command: string, key: string) => { asked = { n: Math.max(Date.now(), (asked?.n ?? 0) + 1), command, window: key }; return asked.n; };
  const workspace = async (): Promise<ShellWorkspace> => {
    const places = await windowPlaces();
    return { ...workspaceModel(installed(), await pins(), openWindows(), wm.state.focused, screen), ...(Object.keys(places).length ? { places } : {}), ...(asked ? { asked } : {}) };
  };
  const repin = async (list: string[]) => { await savePins(list); return { workspace: await workspace() }; };

  /** What each desktop command does. Every id in DESKTOP_COMMANDS has one (checked at start). */
  const desktopRuns: Record<string, ShellCommandSpec['run']> = {
    'amberx.desktop': () => {
      // show the desktop: every window is put away (it stays open, and in the dock)
      for (const w of openWindows()) if (!w.minimized) wm.minimize(w.window, 'corner-titlebar');
      wm.focus(DESKTOP_SCREEN);
      // `by` says it was asked for (the dock's Desktop, "show the desktop"): whatever is drawn on the desktop in
      // place of its icons (the skin preview) gives the icons back; the last window closing is not asked for
      emit('desktop.shown', { by: 'amberx.desktop' });
      return { screen: DESKTOP_SCREEN, address: DESKTOP_ADDRESS };
    },
    'amberx.open': (args) => { const app = appArg(args); const key = openWindow(app); emit('app.opened', { id: app.id }); return { app: app.id, label: app.label, window: key }; },
    'amberx.window.new': async (args) => {
      const app = appArg(args);
      const made = await newWindow(app);
      emit('app.opened', { id: app.id });
      return { app: app.id, label: app.label, window: made.key, n: made.n, message: made.first ? `${app.label} is open.` : `${app.label} ${made.n} is open: a second window of ${app.label}.` };
    },
    'amberx.window.show': (args) => {
      // by its key (a pick from the dock's list), or the app's next window after the one on top ("next mail window")
      if (typeof args.window === 'string' && args.window) { const { app, wid, key } = windowArg(args); bringUp(wid); return { app: app.id, window: key }; }
      const app = appArg(args);
      const mine = windowsOf(app.id);
      if (!mine.length) throw new ShellError('not_available', `${app.label} is not open`);
      const at = mine.findIndex((w) => w.window === wm.state.focused);
      const next = mine[(at + 1) % mine.length]!;
      bringUp(next.window);
      return { app: app.id, window: next.key, of: mine.length };
    },
    'amberx.window.close': (args) => {
      // `all`: every window of the app (the dock's Close all)
      if (args.all === true) { const app = appArg(args); const n = windowsOf(app.id).length; if (!n) throw new ShellError('not_available', `${app.label} is not open`); closeApp(app.id); return { closed: app.id, windows: n }; }
      const { app, key } = windowArg(args); closeWindow(key); return { closed: app.id, window: key };
    },
    'amberx.window.minimize': (args) => { const { app, wid, key } = windowArg(args); wm.minimize(wid, 'corner-titlebar'); focusNext(); return { minimized: app.id, window: key }; },
    'amberx.window.maximize': (args) => {
      const { app, wid, key } = windowArg(args);
      // full screen and back is the page's to draw (the window library): it is passed on to it
      ask('amberx.window.maximize', key);
      if (specOf(wid)?.minimized !== null) wm.restore(wid);
      // a screen too small for the window (a phone) keeps it full: it has no smaller size to go back to there
      const full = specOf(wid);
      if (full?.maximized && !fitsIn(full.restore ?? WINDOW_SIZE)) { wm.focus(wid); return { app: app.id, maximized: true, full: true }; }
      wm.toggleMaximize(wid);
      autoMaximized.delete(wid);
      wm.focus(wid);
      return { app: app.id, maximized: specOf(wid)?.maximized === true };
    },
    'amberx.windows.fit': (args) => { fitWindows(args); return { windows: openWindows().length, viewport: screen }; },
    'amberx.pin': async (args) => repin(pinApp(await pins(), iconArg(args).id)),
    'amberx.unpin': async (args) => repin(unpinApp(await pins(), appArg(args).id)),
    'amberx.pin.move': async (args) => {
      const app = iconArg(args);
      const now = await pins();
      if (!now.includes(app.id)) throw new ShellError('invalid', `${app.label} is not pinned: pin it first.`);
      const to = ['first', 'last', 'earlier', 'later'].includes(String(args.to)) ? (args.to as 'first' | 'last' | 'earlier' | 'later') : 'first';
      return repin(movePin(now, app.id, to));
    },
    'amberx.apps': () => ({ apps: installed().filter((a) => a.kind === 'app') }),
    'amberx.tile.hide': async (args) => rearrange(hideTile(await arrangement(), iconArg(args).id)),
    'amberx.tile.show': async (args) => { const app = iconArg(args); return rearrange(showTile(await arrangement(), app.id, app.kind === 'plugin' && !app.desktop)); },
    'amberx.tile.first': async (args) => rearrange(moveTile(installed(), await arrangement(), iconArg(args).id, 0)),
    'amberx.tile.last': async (args) => rearrange(moveTile(installed(), await arrangement(), iconArg(args).id, Number.MAX_SAFE_INTEGER)),
    'amberx.tiles.reset': () => rearrange(emptyArrangement()),
  };
  // the moves of a floating window (bigger, smaller, left, right, up, down, full screen, put it back): said anywhere,
  // done by the page that draws the window. The window comes to the top first, so what was asked is seen
  for (const c of WINDOW_MOVES) {
    register(SHELL_ID, { id: c.id, label: c.label, phrases: c.phrases, address: c.address, group: c.group, run: (args) => {
      const { app, wid, key } = windowArg(args);
      bringUp(wid);
      return { app: app.id, window: key, asked: ask(c.id, key) };
    } }, c.id);
  }
  // where a window was left (its size, place and full screen on a screen of this size): the page says it after a
  // drag, a resize or full screen, and it is kept in the signed-in person's rows on axHub
  register(SHELL_ID, { id: WINDOW_PLACE_COMMAND, label: 'Keep where a window was left', phrases: [], address: `${DESKTOP_ADDRESS}/function:window-place`, group: 'Windows', run: async (args) => {
    const key = typeof args.key === 'string' ? args.key : '';
    const place = readPlace(args.place);
    if (!PLACE_KEY.test(key) || !place) throw new ShellError('invalid', 'A window place is { key, place }: the key the windows engine gives (person, window, screen size) and the place it saves.');
    const now = { ...(await windowPlaces()) };
    delete now[key];
    now[key] = place;
    // the oldest go first when there are very many (a key per window and screen size)
    const keys = Object.keys(now);
    for (const k of keys.slice(0, Math.max(0, keys.length - PLACES_KEPT))) delete now[k];
    await mine.set(WINDOW_PLACES_DOC, now);
    placesNow = now;
    return { kept: key };
  } }, WINDOW_PLACE_COMMAND);
  for (const c of DESKTOP_COMMANDS) {
    const runIt = desktopRuns[c.id];
    if (!runIt) throw new ShellError('invalid', `desktop command "${c.id}" has nothing to run`);
    register(SHELL_ID, { id: c.id, label: c.label, phrases: c.phrases, address: c.address, group: c.group, run: runIt }, c.id);
  }

  /* Sign-in: axHub's, never the shell's own. Only a shell that was given the way to axHub has these commands. */
  const openCommands = new Set<string>();
  const signedOut = (command?: string) => {
    const url = auth?.signInUrl();
    return shellFailure('not_signed_in', `Sign in on axHub first${url ? `: ${url}` : '.'}`, command);
  };
  if (auth) {
    const told = (s: AuthState) => ({ signedIn: s.signedIn, where: AUTH_WHERE, ...(s.person ? { user: s.person.user, name: s.person.name, role: s.person.role } : {}) });
    const authRuns: Record<(typeof AUTH_COMMANDS)[number]['id'], ShellCommandSpec['run']> = {
      'sign-in': async (args) => {
        // the shell takes no user name or password: they are typed on axHub and nowhere else
        if (args.password !== undefined || args.user !== undefined) throw new ShellError('invalid', 'The shell takes no user name or password: sign in on axHub.');
        const s = await auth.check(true);
        const url = auth.signInUrl();
        return { ...told(s), ...(s.signedIn || !url ? {} : { url }) };
      },
      'sign-out': async () => {
        const r = await auth.signOut();
        if (!r.ok) throw new ShellError(r.code === 'not_available' ? 'not_available' : 'failed', r.message);
        return { signedIn: false, where: AUTH_WHERE, ...(r.url ? { url: r.url } : {}) };
      },
      who: async () => told(await auth.check()),
    };
    for (const c of AUTH_COMMANDS) {
      const id = `${SHELL_ID}.${c.id}`;
      register(SHELL_ID, { id, label: c.label, phrases: c.phrases, group: c.group, run: authRuns[c.id] }, id);
      if (c.open) openCommands.add(id);
    }
    auth.on((s) => {
      if (s.signedIn) { emit('signed.in', { user: s.person!.user, name: s.person!.name, role: s.person!.role }); return; }
      // signed out of axHub is signed out of the shell and of every app: whatever was open is closed
      closeEveryWindow();
      emit('signed.out', {});
    });
  }

  const removeOwner = (owner: string) => {
    for (const [id, c] of commands) if (c.owner === owner) commands.delete(id);
    for (const [event, set] of listeners) {
      for (const l of set) if (l.owner === owner) set.delete(l);
      if (!set.size) listeners.delete(event);
    }
  };

  function install(spec: ShellAppSpec): ShellResult {
    const problems = appSpecProblems(spec);
    if (problems.length) return shellFailure('invalid', problems.join('; '));
    if (apps.has(spec.id)) return shellFailure('invalid', `"${spec.id}" is already installed: one instance per app or plugin`);
    if (spec.kind === 'plugin' && (apps.get(spec.app!)?.kind ?? 'app') !== 'app') return shellFailure('invalid', `"${spec.app}" is a plugin: a plugin belongs to an app`);
    if (spec.kind === 'plugin' && !apps.has(spec.app!)) return shellFailure('not_available', `app "${spec.app}" is not installed`);
    try {
      for (const c of spec.commands ?? []) register(spec.id, c);
      apps.set(spec.id, spec);
      spec.start?.(contextOf(spec.id));
    } catch (e) {
      // all or nothing: a failed install leaves nothing behind
      removeOwner(spec.id);
      apps.delete(spec.id);
      return shellFailure(e instanceof ShellError ? e.code : 'invalid', e instanceof Error ? e.message : String(e));
    }
    emit('app.installed', { id: spec.id });
    return success(undefined, { app: spec.id, commands: [...commands.values()].filter((c) => c.owner === spec.id).map((c) => c.id) });
  }

  function extend(specs: ShellCommandSpec[]): ShellResult {
    const list = Array.isArray(specs) ? specs : [];
    // checked the way an app's commands are, as if the shell were the app
    const problems = appSpecProblems({ id: 'shell', label: SHELL_ID, commands: list });
    for (const c of list) if (typeof c?.id === 'string' && commands.has(`${SHELL_ID}.${c.id}`)) problems.push(`command "${SHELL_ID}.${c.id}" is already there`);
    if (problems.length) return shellFailure('invalid', problems.join('; '));
    const added: string[] = [];
    try {
      for (const c of list) { register(SHELL_ID, c, `${SHELL_ID}.${c.id}`); added.push(`${SHELL_ID}.${c.id}`); }
    } catch (e) {
      for (const id of added) commands.delete(id);
      return shellFailure(e instanceof ShellError ? e.code : 'invalid', e instanceof Error ? e.message : String(e));
    }
    return success(undefined, { commands: added });
  }

  async function uninstall(id: string): Promise<ShellResult> {
    const spec = apps.get(id);
    if (!spec) return shellFailure('not_available', `"${id}" is not installed`);
    // an app's plugins leave with it
    const removed = [...[...apps.values()].filter((a) => a.kind === 'plugin' && a.app === id).map((a) => a.id), id];
    for (const rid of removed) {
      try { apps.get(rid)?.stop?.(); } catch { /* its own trouble; it is leaving anyway */ }
      removeOwner(rid);
      apps.delete(rid);
      closeApp(rid);
    }
    // its tile leaves the saved arrangement and its pin leaves the dock too; with no store there is nothing saved to clean
    try {
      const saved = await arrangement();
      const next = removed.reduce((a, rid) => forgetApp(a, rid), saved);
      if (next.order.length !== saved.order.length || next.hidden.length !== saved.hidden.length) await mine.set(DESKTOP_DOC, next);
      const pinned = await pins();
      const kept = pinned.filter((p) => !removed.includes(p));
      if (kept.length !== pinned.length) await savePins(kept);
    } catch (e) {
      if (!(e instanceof ShellError && e.code === 'not_available')) return shellFailure('failed', `"${id}" was removed, but its desktop tile could not be cleared: ${e instanceof Error ? e.message : String(e)}`);
    }
    for (const rid of removed) emit('app.uninstalled', { id: rid });
    return success(undefined, { removed });
  }

  async function run(command: string, args: Record<string, unknown> = {}): Promise<ShellResult> {
    const c = commands.get(command);
    if (!c) return shellFailure('not_available', `command "${command}" is not available`, command);
    // axHub is asked before anything runs: signed out there is signed out here, for the shell and every app
    if (auth && !openCommands.has(command) && !(await auth.check()).signedIn) return signedOut(command);
    try {
      const result = success(command, await c.run(args ?? {}, contextOf(c.owner)));
      // the host's parts hear it before the answer goes out; one that fails changes nothing of the answer
      for (const fn of [...afterRun]) { try { await fn(command, args ?? {}, result); } catch { /* its own trouble */ } }
      return result;
    } catch (e) {
      // the database and the store say why themselves (`invalid`, `not_available` / `unavailable`)
      const said = (e as { code?: unknown } | null)?.code;
      const code: ShellCode = e instanceof ShellError ? e.code : said === 'unavailable' ? 'not_available' : (SHELL_CODES as readonly unknown[]).includes(said) ? (said as ShellCode) : 'failed';
      return shellFailure(code, e instanceof Error ? e.message : String(e), command);
    }
  }

  /** Every phrase as a pattern: exact phrases first, then the ones with the most fixed words. */
  const patterns = (): Pattern[] => {
    const out: Pattern[] = [];
    for (const c of commands.values()) {
      for (const p of c.phrases) {
        const parts = p.split('*');
        if (parts.length === 1) { out.push({ command: c.id, exact: true, weight: p.length, re: new RegExp(`^${escapeRe(p)}$`) }); continue; }
        if (parts.length !== 2) continue; // one argument a phrase
        const [pre = '', post = ''] = parts.map((s) => s.trim());
        out.push({ command: c.id, exact: false, weight: pre.length + post.length, re: new RegExp(`^${pre ? `${escapeRe(pre)} ` : ''}(.+?)${post ? ` ${escapeRe(post)}` : ''}$`) });
      }
    }
    return out.sort((a, b) => Number(b.exact) - Number(a.exact) || b.weight - a.weight || a.command.localeCompare(b.command));
  };

  function match(text: unknown): ShellVoiceMatch | null {
    const said = cleanPhrase(text);
    if (!said) return null;
    let fallback: ShellVoiceMatch | null = null;
    for (const p of patterns()) {
      const m = said.match(p.re);
      if (!m) continue;
      if (p.exact) return { command: p.command, args: {} };
      const words = (m[1] ?? '').trim();
      const hit = { command: p.command, args: { words } };
      // a phrase that names an app goes to the command that can find that app; else the first that fits
      // (a window move is only meant when its words name an app: "make it smaller" is somebody else's)
      if (windowMoveIds.has(p.command) && !findApp(installed(), words)) continue;
      if (p.command.startsWith(`${SHELL_ID}.`) && !findApp(installed(), words)) { fallback ??= hit; continue; }
      return hit;
    }
    return fallback;
  }

  /**
   * Run what was said. A phrase two commands both say word for word ("put it back": a skin tried on, a piece changed
   * in edit mode) goes to the one it fits now: the first in order runs, and if it answers `invalid` (what it acts on
   * is not there: no skin is being tried on, edit mode is off) the next one is asked, until one answers otherwise.
   * Every such answer changes nothing, so asking the next is safe; none fits = the first one's answer.
   */
  async function voice(text: unknown): Promise<ShellResult> {
    const m = match(text);
    if (!m) return shellFailure('not_available', `nothing here answers to "${String(text ?? '').trim()}"`);
    const first = await run(m.command, m.args);
    if (first.ok || first.code !== 'invalid' || Object.keys(m.args).length) return first;
    const said = cleanPhrase(text);
    const others = patterns().filter((p) => p.exact && p.command !== m.command && p.re.test(said)).map((p) => p.command);
    for (const command of [...new Set(others)]) {
      const r = await run(command, {});
      if (r.ok || r.code !== 'invalid') return r;
    }
    return first;
  }

  return Object.freeze({
    frame: SHELL_FRAME, engines, db, auth,
    session: async () => (auth ? auth.check() : null),
    screens: () => [DESKTOP_SCREEN],
    state: (): ReturnType<AmberxShell['state']> => { const w = focusedWin(); return { screen: w ? 'app' : DESKTOP_SCREEN, app: w?.app ?? null, window: w?.key ?? null }; },
    install, uninstall, extend,
    apps: installed,
    commands: (owner?: string) => [...commands.values()].filter((c) => !owner || c.owner === owner).map(({ run: _run, ...c }) => c).sort((a, b) => a.id.localeCompare(b.id)),
    run, match, voice,
    on: (event: string, fn: (data: unknown) => void) => on('', event, fn),
    ran: (fn: Parameters<AmberxShell['ran']>[0]) => { afterRun.add(fn); return () => { afterRun.delete(fn); }; },
    // signed out, the desktop has nothing on it: no app is shown to somebody axHub does not know
    desktop: async () => (auth && !(await auth.check()).signedIn ? desktopModel([], emptyArrangement()) : desktopModel(installed(), await arrangement())),
    // and no window or dock either
    workspace: async () => (auth && !(await auth.check()).signedIn ? workspaceModel([], [], []) : workspace()),
    dispose: () => {
      for (const a of [...apps.values()].reverse()) { try { a.stop?.(); } catch { /* its own trouble */ } }
      listeners.clear();
      afterRun.clear();
    },
  });
}
