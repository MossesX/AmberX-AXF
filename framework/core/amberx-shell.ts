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
 *   desktop   its only screen of its own is the AmberX desktop (`amberx-desktop.ts`): a tile per installed app.
 *             Every other screen belongs to an app.
 *   skin      one look for the shell and every app on it (`amberx-skin.ts`): the default skin and its light / dark
 *             mode are set on axHub and read from there (`shell.skin()`, `ctx.skin()`); until axHub names another,
 *             it is the starter skin the shell ships.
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
  DESKTOP_ADDRESS, DESKTOP_COMMANDS, DESKTOP_DOC, DESKTOP_SCREEN, desktopModel, emptyArrangement, findApp, forgetApp, hideTile, moveTile,
  normalizeArrangement, showTile, type DesktopArrangement, type DesktopModel,
} from './amberx-desktop';
import { ENGINE_HOST, type EngineHost } from './amberx-engines';
import type { AmberxDb } from './amberx-db';
import {
  SKIN_COMMANDS, SKIN_DOC, STARTER_SKIN_ID, findSkin, normalizeSkinDefault, skinList, skinState,
  type SkinAsset, type SkinDefault, type SkinMode, type SkinState,
} from './amberx-skin';
import { AUTH_COMMANDS, AUTH_WHERE, type AmberxAuth, type AuthPerson, type AuthState } from './amberx-auth';

// The database is its own file; the shell hands its types on, so the plugin loader reaches it through the shell.
export type { AmberxDb, AmberxSql, DbStore } from './amberx-db';

export const SHELL_FRAME = 'amberx-shell@1';
/** The shell's own id: the owner of the desktop and its commands. No app or plugin may take it. */
export const SHELL_ID = 'amberx';
/** The shell's part of the store on axHub. An app or plugin gets `plugins/<its id>`. */
export const SHELL_STORE_OWNER = 'plugins/amberx-shell';
export const SHELL_CODES = Object.freeze(['not_available', 'invalid', 'failed', 'not_signed_in'] as const);
export type ShellCode = (typeof SHELL_CODES)[number];
/** What the shell tells everyone about (`shell.on`). Apps and plugins may emit their own, named `<their id>.<event>`. */
export const SHELL_EVENTS = Object.freeze(['app.installed', 'app.uninstalled', 'app.opened', 'desktop.shown', 'desktop.changed', 'signed.in', 'signed.out', 'skin.changed'] as const);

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
  run(args: Record<string, unknown>, ctx: ShellContext): unknown | Promise<unknown>;
}

export interface ShellCommand {
  id: string;
  owner: string;
  label: string;
  address: string;
  phrases: string[];
  group?: string;
}

export interface ShellAppSpec {
  id: string;
  label: string;
  icon?: string;
  /** `app` gets a desktop tile; `plugin` belongs to an app (`app`) and leaves with it */
  kind?: 'app' | 'plugin';
  /** a plugin's app */
  app?: string;
  commands?: ShellCommandSpec[];
  /** called once the app is installed, with everything it may use */
  start?(ctx: ShellContext): void;
  /** called when it is uninstalled, before the shell removes what it added */
  stop?(): void;
}

export interface ShellApp { id: string; label: string; icon?: string; kind: 'app' | 'plugin'; app?: string }

/** Everything an app or plugin gets from the shell. It has no other way in. */
export interface ShellContext {
  /** its own id */
  readonly id: string;
  /** the shell's engines: the framework's, never a copy */
  readonly engines: EngineHost;
  /** its own part of the store on axHub; every call answers `not_available` when there is no store */
  readonly store: ShellStore;
  /** who is signed in, as axHub says: the shell's sign-in is every app's, so an app never asks for one of its own */
  user(): AuthPerson | null;
  /** the look in force, as axHub has it: an app wears the shell's skin and keeps none of its own */
  skin(prefersDark?: boolean): Promise<SkinState>;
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
  /** what is on screen: the desktop (`app: null`) or an app, which draws its own screens */
  state(): { screen: typeof DESKTOP_SCREEN | 'app'; app: string | null };
  install(app: ShellAppSpec): ShellResult;
  uninstall(id: string): Promise<ShellResult>;
  apps(): ShellApp[];
  commands(owner?: string): ShellCommand[];
  run(command: string, args?: Record<string, unknown>): Promise<ShellResult>;
  /** the command a spoken phrase means, or null */
  match(text: unknown): ShellVoiceMatch | null;
  /** run what was said */
  voice(text: unknown): Promise<ShellResult>;
  on(event: string, fn: (data: unknown) => void): () => void;
  desktop(): Promise<DesktopModel>;
  /** the skins the shell has: the starter skin and the ones its host handed in */
  skins(): SkinAsset[];
  /** the look in force: the default skin and mode set on axHub, the starter skin until it names another */
  skin(prefersDark?: boolean): Promise<SkinState>;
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

export function createAmberxShell(o: { db?: AmberxDb | null; store?: ShellStoreSource; engines?: EngineHost; auth?: AmberxAuth | null; skins?: readonly SkinAsset[] } = {}): AmberxShell {
  const engines = o.engines ?? ENGINE_HOST;
  const db = o.db ?? null;
  const auth = o.auth ?? null;
  // one way to save: the database's tables, or the view of axHub's Postgres the host gave instead
  const source: ShellStoreSource | null = db ? (owner) => db.store(owner) : o.store ?? null;
  // the shell uses its own engines like everyone else: phrases are cleaned and addresses checked by the framework's
  const { cleanPhrase } = engines.get('console-control-voice');
  const { parseAddress } = engines.get('console-control');

  const apps = new Map<string, ShellAppSpec>();
  const commands = new Map<string, ShellCommand & { run: ShellCommandSpec['run'] }>();
  const listeners = new Map<string, Set<{ owner: string; fn: (data: unknown) => void }>>();
  let active: string | null = null;
  // the starter skin, then the host's; one that breaks the framework's skin rules stops the shell here, not on screen
  const skins = skinList(engines, o.skins ?? []);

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

  const contextOf = (id: string): ShellContext => Object.freeze({
    id, engines, store: storeOf(id === SHELL_ID ? SHELL_STORE_OWNER : `plugins/${id}`),
    user: () => auth?.person() ?? null,
    skin: (prefersDark?: boolean) => skin(prefersDark),
    run: (command: string, args?: Record<string, unknown>) => run(command, args),
    on: (event: string, fn: (data: unknown) => void) => on(id, event, fn),
    emit: (event: string, data?: unknown) => emit(`${id}.${event}`, data),
  });

  const register = (owner: string, spec: ShellCommandSpec, fullId = `${owner}.${spec.id}`) => {
    const address = spec.address ?? `function:${fullId}`;
    parseAddress(address); // throws on an address console-control@1 would refuse
    const phrases = [...new Set((spec.phrases?.length ? spec.phrases : [spec.label]).map((p) => cleanPhrase(p)).filter(Boolean))];
    if (!phrases.length) throw new ShellError('invalid', `command "${fullId}" has no words to say`);
    commands.set(fullId, { id: fullId, owner, label: spec.label.trim(), address, phrases, ...(spec.group ? { group: spec.group } : {}), run: spec.run });
  };

  const installed = (): ShellApp[] => [...apps.values()].map((a) => ({
    id: a.id, label: a.label, ...(a.icon ? { icon: a.icon } : {}), kind: a.kind ?? 'app', ...(a.app ? { app: a.app } : {}),
  }));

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

  /** What each desktop command does. Every id in DESKTOP_COMMANDS has one (checked at start). */
  const desktopRuns: Record<string, ShellCommandSpec['run']> = {
    'amberx.desktop': () => { active = null; emit('desktop.shown'); return { screen: DESKTOP_SCREEN, address: DESKTOP_ADDRESS }; },
    'amberx.open': (args) => { const app = appArg(args); active = app.id; emit('app.opened', { id: app.id }); return { app: app.id, label: app.label }; },
    'amberx.apps': () => ({ apps: installed().filter((a) => a.kind === 'app') }),
    'amberx.tile.hide': async (args) => rearrange(hideTile(await arrangement(), appArg(args).id)),
    'amberx.tile.show': async (args) => rearrange(showTile(await arrangement(), appArg(args).id)),
    'amberx.tile.first': async (args) => rearrange(moveTile(installed(), await arrangement(), appArg(args).id, 0)),
    'amberx.tile.last': async (args) => rearrange(moveTile(installed(), await arrangement(), appArg(args).id, Number.MAX_SAFE_INTEGER)),
    'amberx.tiles.reset': () => rearrange(emptyArrangement()),
  };
  for (const c of DESKTOP_COMMANDS) {
    const runIt = desktopRuns[c.id];
    if (!runIt) throw new ShellError('invalid', `desktop command "${c.id}" has nothing to run`);
    register(SHELL_ID, { id: c.id, label: c.label, phrases: c.phrases, address: c.address, group: c.group, run: runIt }, c.id);
  }

  /* The look: the default skin and mode are a saved thing on axHub; with none saved, or no store, the starter skin. */
  const skinDefault = async (): Promise<SkinDefault> => {
    try { return normalizeSkinDefault(engines, await mine.value(SKIN_DOC, null)); } catch (e) {
      if (e instanceof ShellError && e.code === 'not_available') return normalizeSkinDefault(engines, null);
      throw e;
    }
  };
  const skin = async (prefersDark?: unknown): Promise<SkinState> => skinState(engines, await skinDefault(), skins, prefersDark);
  const reskin = async (next: SkinDefault | null, prefersDark: unknown) => {
    if (next) await mine.set(SKIN_DOC, next); else await mine.delete(SKIN_DOC);
    const state = skinState(engines, next, skins, prefersDark);
    emit('skin.changed', state);
    return { look: state };
  };
  const setMode = (mode: SkinMode): ShellCommandSpec['run'] => async (args) => reskin({ ...(await skinDefault()), mode }, args.prefersDark);
  const skinRuns: Record<string, ShellCommandSpec['run']> = {
    'amberx.skin': async (args) => ({ look: await skin(args.prefersDark) }),
    'amberx.skins': async () => {
      const on = (await skin()).skin;
      return { skins: skins.map((s) => ({ id: s.id, name: s.name, description: s.description ?? '', starter: s.id === STARTER_SKIN_ID, on: s.id === on })) };
    },
    'amberx.skin.use': async (args) => {
      const found = findSkin(skins, args.skin ?? args.words);
      if (!found) throw new ShellError('not_available', `no skin called "${String(args.skin ?? args.words ?? '')}" is here`);
      return reskin({ ...(await skinDefault()), skin: found.id }, args.prefersDark);
    },
    'amberx.skin.reset': (args) => reskin(null, args.prefersDark),
  };
  for (const c of SKIN_COMMANDS) {
    const runIt = c.mode ? setMode(c.mode) : skinRuns[c.id];
    if (!runIt) throw new ShellError('invalid', `skin command "${c.id}" has nothing to run`);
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
      active = null;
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

  async function uninstall(id: string): Promise<ShellResult> {
    const spec = apps.get(id);
    if (!spec) return shellFailure('not_available', `"${id}" is not installed`);
    // an app's plugins leave with it
    const removed = [...[...apps.values()].filter((a) => a.kind === 'plugin' && a.app === id).map((a) => a.id), id];
    for (const rid of removed) {
      try { apps.get(rid)?.stop?.(); } catch { /* its own trouble; it is leaving anyway */ }
      removeOwner(rid);
      apps.delete(rid);
      if (active === rid) { active = null; emit('desktop.shown'); }
    }
    // its tile leaves the saved arrangement too; with no store there is nothing saved to clean
    try {
      const saved = await arrangement();
      const next = removed.reduce((a, rid) => forgetApp(a, rid), saved);
      if (next.order.length !== saved.order.length || next.hidden.length !== saved.hidden.length) await mine.set(DESKTOP_DOC, next);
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
      return success(command, await c.run(args ?? {}, contextOf(c.owner)));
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
      if (p.command.startsWith(`${SHELL_ID}.`) && !findApp(installed(), words)) { fallback ??= hit; continue; }
      return hit;
    }
    return fallback;
  }

  async function voice(text: unknown): Promise<ShellResult> {
    const m = match(text);
    if (!m) return shellFailure('not_available', `nothing here answers to "${String(text ?? '').trim()}"`);
    return run(m.command, m.args);
  }

  return Object.freeze({
    frame: SHELL_FRAME, engines, db, auth,
    session: async () => (auth ? auth.check() : null),
    screens: () => [DESKTOP_SCREEN],
    state: (): ReturnType<AmberxShell['state']> => ({ screen: active ? 'app' : DESKTOP_SCREEN, app: active }),
    install, uninstall,
    apps: installed,
    commands: (owner?: string) => [...commands.values()].filter((c) => !owner || c.owner === owner).map(({ run: _run, ...c }) => c).sort((a, b) => a.id.localeCompare(b.id)),
    run, match, voice,
    on: (event: string, fn: (data: unknown) => void) => on('', event, fn),
    // signed out, the desktop has nothing on it: no app is shown to somebody axHub does not know
    desktop: async () => (auth && !(await auth.check()).signedIn ? desktopModel([], emptyArrangement()) : desktopModel(installed(), await arrangement())),
    skins: () => [...skins],
    skin: (prefersDark?: boolean) => skin(prefersDark),
  });
}
