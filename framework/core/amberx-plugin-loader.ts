/**
 * amberx-plugin-loader@1: the AmberX shell's plugin loader, and the written plugin contract (amberx-plugin@1).
 *
 * A plugin is one folder. Everything it needs is in that folder, and what it adds to the shell is written down in the
 * folder's manifest (`plugin.json`, amberx-plugin@1):
 *
 *   id, label     the folder's name is the plugin's id
 *   app           the app it belongs to, when it belongs to one; with none it stands as its own app on the desktop
 *   nav           its one navigation entry: a label and the command of its own that opens it
 *   commands      every action it has: id, label, spoken phrases. The code only supplies what each one runs
 *   settings      every setting it has: key, label, type, default, level. The loader stores them and makes the
 *                 commands that show, change and reset them, so every setting works by voice too
 *   tables        every data table it keeps. It can reach no other
 *
 * A plugin runs on its own. It may not name another plugin as something it needs, may not import code from outside
 * its folder (another plugin's, or the shell's own files) and gets no way to store anything except its settings and
 * its tables, which live in its own part of the store on axHub (`plugins/<id>`). It talks to the rest only through
 * the shell's commands and events (`ctx.run`, `ctx.on`, `ctx.emit`); a command of a plugin that is not there answers
 * `not_available` and breaks nothing. One plugin failing to load never stops the others.
 *
 * Leaving nothing behind:
 *   load       checks the contract first; a refused or failed load adds nothing
 *   unload     turns it off: its commands, listeners, nav entry and tile go, its data stays for when it comes back
 *   uninstall  removes it: all of the above, and every setting and table row it ever saved
 *   leftovers  says what of a plugin is still there (the test of an uninstall is that this comes back empty)
 *
 * Pure: no DOM, no React, no file system. The host hands the loader the folders it found (`PluginSource`): each
 * folder's parsed manifest, the text of its files (so the contract can be checked) and a way to load its code.
 * Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import {
  SHELL_FRAME, SHELL_ID, ShellError, shellFailure,
  type AmberxShell, type ShellAppSpec, type ShellCommandSpec, type ShellContext, type ShellResult, type ShellStore,
} from './amberx-shell';
import type { EngineHost } from './amberx-engines';

export const PLUGIN_FRAME = 'amberx-plugin@1';
export const LOADER_FRAME = 'amberx-plugin-loader@1';
/** The manifest every plugin folder holds. */
export const PLUGIN_MANIFEST = 'plugin.json';
/** Where a plugin's code starts, unless its manifest names another file of its folder. */
export const PLUGIN_ENTRY = 'index.ts';
/** A plugin's saved settings, in its own part of the store on axHub. Only what differs from the defaults is kept. */
export const PLUGIN_SETTINGS_DOC = 'settings.json';
/** A plugin's table rows are `tables/<table>/<row>.json` in its own part of the store on axHub. */
export const PLUGIN_TABLES_DIR = 'tables';
export const SETTING_TYPES = Object.freeze(['boolean', 'number', 'text', 'choice'] as const);
export type PluginSettingType = (typeof SETTING_TYPES)[number];
/** The level toolbar every settings interface has; a setting shows from its level up. */
export const SETTING_LEVELS = Object.freeze(['simple', 'basic', 'developer', 'administrator'] as const);
export type PluginSettingLevel = (typeof SETTING_LEVELS)[number];
/** Manifest keys that would make a plugin need another one. None is allowed. */
export const DEPENDENCY_KEYS = Object.freeze(['dependsOn', 'depends', 'dependencies', 'requires', 'needs', 'plugins', 'peers'] as const);
/** Local command ids the loader makes for a plugin's settings. A plugin's own commands may not use them. */
export const SETTINGS_COMMANDS = Object.freeze({ show: 'settings', set: 'settings.set', reset: 'settings.reset' } as const);

const ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const COMMAND_RE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const SETTING_RE = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)*$/;
const ROW_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const CODE_RE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
/** The shell's own files: a plugin takes what they offer from its context, never by importing them. */
const INTERNALS_RE = /(?:^|\/)(?:amberx-(?:shell|engines|desktop|plugin-loader)(?:\.[a-z]+)?$|engines\/)/;
const CONTRACT_RE = /(?:^|\/)amberx-plugin-loader(?:\.[a-z]+)?$/;
/** Ways of storing by itself, spelled in parts so this file never holds the words it forbids. */
const STORAGE_WORDS = [...['local', 'session'].map((w) => `${w}Storage`), `indexed${'DB'}`, ...['write', 'append'].flatMap((w) => [`${w}FileSync`, `${w}File`]), `create${'WriteStream'}`];
const STORAGE_RE = new RegExp(`\\b(${STORAGE_WORDS.join('|')})\\b|document\\s*\\.\\s*cookie`);

/* ================================================================== the contract (amberx-plugin@1) */

export interface PluginCommandManifest {
  /** local id; registered as `<plugin id>.<id>` */
  id: string;
  label: string;
  /** spoken phrases; none given = the label */
  phrases?: string[];
  /** console-control@1 address; none given = `function:<plugin id>.<id>` */
  address?: string;
  /** the submenu it sits in */
  group?: string;
}

export interface PluginNavManifest {
  label: string;
  /** the plugin's own command (local id) that opens it */
  command: string;
  icon?: string;
  /** the submenu it sits in */
  group?: string;
}

export interface PluginSettingManifest {
  key: string;
  label: string;
  type: PluginSettingType;
  default: boolean | number | string;
  /** a choice's values */
  options?: string[];
  /** the level it shows from; none given = basic */
  level?: PluginSettingLevel;
}

export interface PluginTableManifest { id: string; label: string }

export interface PluginManifest {
  $axf: typeof PLUGIN_FRAME;
  id: string;
  label: string;
  version: string;
  icon?: string;
  /** the app it belongs to; none = it stands as its own app */
  app?: string;
  /** the file of its folder its code starts in; none = index.ts */
  entry?: string;
  nav?: PluginNavManifest;
  commands?: PluginCommandManifest[];
  settings?: PluginSettingManifest[];
  tables?: PluginTableManifest[];
}

/** One of a plugin's tables: rows in its own part of the store on axHub. */
export interface PluginTable {
  get(row: string): Promise<unknown>;
  put(row: string, data: unknown): Promise<void>;
  delete(row: string): Promise<void>;
  /** the ids of its rows */
  rows(): Promise<string[]>;
}

export interface PluginSettings {
  /** every setting with its value now (the default when nothing was saved) */
  all(): Promise<Record<string, boolean | number | string>>;
  get(key: string): Promise<boolean | number | string>;
  set(key: string, value: unknown): Promise<boolean | number | string>;
  /** one setting back to its default, or all of them */
  reset(key?: string): Promise<void>;
}

/** Everything a plugin gets. It has no other way in, and no way to anything that is not its own. */
export interface PluginContext {
  readonly id: string;
  /** the shell's engines: the framework's, never a copy */
  readonly engines: EngineHost;
  readonly settings: PluginSettings;
  /** one of the tables its manifest names; any other is refused */
  table(id: string): PluginTable;
  /** run any registered command (its own or another's); one that is not there answers `not_available` */
  run(command: string, args?: Record<string, unknown>): Promise<ShellResult>;
  /** listen to an event; the listener is removed when the plugin is unloaded */
  on(event: string, fn: (data: unknown) => void): () => void;
  /** tell everyone; the event is named `<its id>.<event>` */
  emit(event: string, data?: unknown): void;
}

export type PluginRun = (args: Record<string, unknown>, ctx: PluginContext) => unknown | Promise<unknown>;

/** What a plugin's code exports: what each command of its manifest runs, and nothing the manifest does not name. */
export interface PluginModule {
  commands?: Record<string, PluginRun>;
  start?(ctx: PluginContext): void;
  stop?(): void;
}

/** One plugin folder as the host found it. */
export interface PluginFolder {
  /** the folder's name */
  folder: string;
  /** its parsed `plugin.json` */
  manifest: unknown;
  /** the text of its code files by path inside the folder, so the contract can be checked before anything runs */
  files?: Record<string, string>;
  /** load its code */
  load(): PluginModule | Promise<PluginModule>;
}
export type PluginSource = () => PluginFolder[] | Promise<PluginFolder[]>;

/** One owner's view of the store on axHub, with the listing an uninstall needs (data-store@1 `ownerStore`). */
export interface PluginStore extends ShellStore {
  list(opts?: { prefix?: string; after?: string }): Promise<{ items: Array<{ path: string }>; next?: string }>;
}
export type PluginStoreSource = (owner: string) => PluginStore | null | undefined;

export interface PluginNavEntry { plugin: string; app?: string; label: string; icon?: string; group?: string; command: string; address: string }
export interface LoadedPlugin { id: string; folder: string; label: string; version: string; app?: string }
export interface PluginReport { folder: string; id: string | null; ok: boolean; loaded: boolean; problems: string[] }
export interface PluginLeftovers { id: string; clean: boolean; loaded: boolean; installed: boolean; commands: string[]; nav: boolean; data: string[] | null }

export interface PluginLoader {
  readonly frame: typeof LOADER_FRAME;
  /** every folder the host has, with what is wrong with it (nothing is loaded) */
  scan(): Promise<PluginReport[]>;
  load(folder: string): Promise<ShellResult>;
  /** load every folder; one that is refused or fails is reported and the others still load */
  loadAll(): Promise<ShellResult>;
  /** turn a plugin off: everything it added goes, its saved data stays */
  unload(id: string): Promise<ShellResult>;
  /** remove a plugin: everything it added and everything it saved */
  uninstall(id: string): Promise<ShellResult>;
  plugins(): LoadedPlugin[];
  /** the navigation entries of the loaded plugins, optionally one app's */
  nav(app?: string): PluginNavEntry[];
  leftovers(id: string): Promise<PluginLeftovers>;
  /** resolves once nothing is being cleaned up (a plugin that left with its app has its data removed in the background) */
  idle(): Promise<void>;
  /** stop listening to the shell */
  dispose(): void;
}

/* ================================================================== pure checks */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isWords = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** What is wrong with a value for a setting ('' = nothing). Pure. */
export function settingValueProblem(spec: PluginSettingManifest, value: unknown): string {
  if (spec.type === 'boolean') return typeof value === 'boolean' ? '' : `"${spec.key}" is on or off`;
  if (spec.type === 'number') return typeof value === 'number' && Number.isFinite(value) ? '' : `"${spec.key}" is a number`;
  if (spec.type === 'text') return typeof value === 'string' ? '' : `"${spec.key}" is text`;
  return typeof value === 'string' && (spec.options ?? []).includes(value) ? '' : `"${spec.key}" is one of: ${(spec.options ?? []).join(', ')}`;
}

/** A spoken or typed value as the setting's own type; what it cannot read comes back unchanged and fails the check. Pure. */
export function coerceSettingValue(spec: PluginSettingManifest, raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const s = raw.trim();
  const low = s.toLowerCase();
  if (spec.type === 'boolean') return ['on', 'true', 'yes', 'enabled'].includes(low) ? true : ['off', 'false', 'no', 'disabled'].includes(low) ? false : raw;
  if (spec.type === 'number') return s !== '' && Number.isFinite(Number(s)) ? Number(s) : raw;
  if (spec.type === 'choice') return (spec.options ?? []).find((o) => o.toLowerCase() === low) ?? raw;
  return raw;
}

/** What is wrong with a plugin's manifest (empty = it keeps the contract). Pure. */
export function pluginManifestProblems(manifest: unknown, folder?: string): string[] {
  if (!isObj(manifest)) return [`${PLUGIN_MANIFEST} is an object`];
  const out: string[] = [];
  const m = manifest;
  if (m.$axf !== PLUGIN_FRAME) out.push(`$axf must be "${PLUGIN_FRAME}"`);
  if (typeof m.id !== 'string' || !ID_RE.test(m.id)) out.push('id must be lower case letters, digits and dashes');
  else {
    if (m.id === SHELL_ID) out.push(`"${SHELL_ID}" is the shell's own id`);
    if (folder !== undefined && m.id !== folder) out.push(`id "${m.id}" must be the name of its folder ("${folder}")`);
  }
  if (!isWords(m.label)) out.push('label is required');
  if (!isWords(m.version)) out.push('version is required');
  if (m.icon !== undefined && !isWords(m.icon)) out.push('icon is a name');
  if (m.app !== undefined && (typeof m.app !== 'string' || !ID_RE.test(m.app))) out.push('app is the id of the app it belongs to');
  else if (m.app !== undefined && m.app === m.id) out.push('a plugin cannot belong to itself');
  if (m.entry !== undefined && (!isWords(m.entry) || insideFolder('', m.entry) === null || !CODE_RE.test(m.entry))) out.push('entry is a code file inside the plugin\'s folder');
  for (const k of DEPENDENCY_KEYS) if (m[k] !== undefined) out.push(`"${k}": a plugin runs on its own and may not need another plugin`);

  const commands = new Set<string>();
  if (m.commands !== undefined && !Array.isArray(m.commands)) out.push('commands is a list');
  for (const c of list(m.commands)) {
    const cid = isObj(c) && typeof c.id === 'string' ? c.id : '';
    if (!isObj(c) || !COMMAND_RE.test(cid)) { out.push(`command id "${cid}" must be lower case letters, digits, dots and dashes`); continue; }
    if (cid === SETTINGS_COMMANDS.show || cid.startsWith(`${SETTINGS_COMMANDS.show}.`)) out.push(`command "${cid}": "${SETTINGS_COMMANDS.show}" commands are made by the loader`);
    if (commands.has(cid)) out.push(`command "${cid}" is there twice`);
    commands.add(cid);
    if (!isWords(c.label)) out.push(`command "${cid}" needs a label`);
    if (c.phrases !== undefined && (!Array.isArray(c.phrases) || c.phrases.some((p) => !isWords(p)))) out.push(`command "${cid}" has a phrase that is not words`);
    if (c.address !== undefined && !isWords(c.address)) out.push(`command "${cid}" has an address that is not one`);
    if (c.group !== undefined && !isWords(c.group)) out.push(`command "${cid}" has a group that is not a name`);
  }

  if (m.nav !== undefined) {
    if (!isObj(m.nav)) out.push('nav is one entry: a label and a command');
    else {
      if (!isWords(m.nav.label)) out.push('nav needs a label');
      if (typeof m.nav.command !== 'string' || !commands.has(m.nav.command)) out.push(`nav opens one of the plugin's own commands ("${String(m.nav.command ?? '')}" is not one)`);
      if (m.nav.icon !== undefined && !isWords(m.nav.icon)) out.push('nav icon is a name');
      if (m.nav.group !== undefined && !isWords(m.nav.group)) out.push('nav group is a name');
    }
  }

  const keys = new Set<string>();
  if (m.settings !== undefined && !Array.isArray(m.settings)) out.push('settings is a list');
  for (const s of list(m.settings)) {
    const key = isObj(s) && typeof s.key === 'string' ? s.key : '';
    if (!isObj(s) || !SETTING_RE.test(key)) { out.push(`setting key "${key}" must be letters and digits, dots between parts`); continue; }
    if (keys.has(key)) out.push(`setting "${key}" is there twice`);
    keys.add(key);
    if (!isWords(s.label)) out.push(`setting "${key}" needs a label`);
    if (!(SETTING_TYPES as readonly unknown[]).includes(s.type)) { out.push(`setting "${key}" is one of: ${SETTING_TYPES.join(', ')}`); continue; }
    if (s.type === 'choice' && (!Array.isArray(s.options) || !s.options.length || s.options.some((o) => !isWords(o)))) { out.push(`setting "${key}" needs its options`); continue; }
    if (s.level !== undefined && !(SETTING_LEVELS as readonly unknown[]).includes(s.level)) out.push(`setting "${key}" has a level that is not one of: ${SETTING_LEVELS.join(', ')}`);
    if (settingValueProblem(s as unknown as PluginSettingManifest, s.default)) out.push(`setting "${key}" needs a default of its own type`);
  }

  const tables = new Set<string>();
  if (m.tables !== undefined && !Array.isArray(m.tables)) out.push('tables is a list');
  for (const t of list(m.tables)) {
    const tid = isObj(t) && typeof t.id === 'string' ? t.id : '';
    if (!isObj(t) || !ID_RE.test(tid)) { out.push(`table id "${tid}" must be lower case letters, digits and dashes`); continue; }
    if (tables.has(tid)) out.push(`table "${tid}" is there twice`);
    tables.add(tid);
    if (!isWords(t.label)) out.push(`table "${tid}" needs a label`);
  }
  return out;
}

/** A path named from a file of the folder, as a path inside the folder; null when it leaves the folder. Pure. */
export function insideFolder(fromFile: string, spec: string): string | null {
  if (/^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/|\\)/.test(spec)) return null;
  const parts = fromFile.replace(/\\/g, '/').split('/').slice(0, -1);
  for (const seg of spec.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (!parts.length) return null; parts.pop(); continue; }
    parts.push(seg);
  }
  return parts.join('/');
}

type AllowImport = string | RegExp;
const allowed = (spec: string, allow: readonly AllowImport[]) => allow.some((a) => (typeof a === 'string' ? spec === a || spec.startsWith(`${a}/`) : a.test(spec)));

/**
 * What in a plugin's code breaks the contract (empty = nothing). Pure: it reads the text, it runs nothing.
 *
 *   - an import that leaves the folder (another plugin's code, the console's, the framework's files)
 *   - an import of the shell's own files or of an engine (engines come from `ctx.engines`); the one exception is a
 *     types-only import of this file, which is the contract
 *   - an import worked out at run time, which nobody can check
 *   - storing anything by itself (browser storage, cookies, files): a plugin's data is its settings and tables
 *
 * `allow` names the packages or paths the host lets every plugin import (the framework's controls, for one).
 */
export function pluginSourceProblems(files: Record<string, string> | undefined, o: { allow?: readonly AllowImport[] } = {}): string[] {
  const out: string[] = [];
  const allow = o.allow ?? [];
  for (const [file, text] of Object.entries(files ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    if (!CODE_RE.test(file) || typeof text !== 'string') continue;
    if (insideFolder('', file) === null) { out.push(`${file}: a plugin's files are inside its folder`); continue; }
    // comments say what they like
    const code = text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
    const stored = code.match(STORAGE_RE);
    if (stored) out.push(`${file}: stores data by itself (${stored[0].replace(/\s+/g, '')}); a plugin's data is its settings and tables on axHub`);
    if (/\bimport\s*\(\s*(?!['"])/.test(code) || /\brequire\s*\(\s*(?!['"])/.test(code) || /\bimport\s*\(\s*`/.test(code)) out.push(`${file}: an import worked out at run time cannot be checked`);
    const found: Array<{ spec: string; typeOnly: boolean }> = [];
    for (const m of code.matchAll(/\b(import|export)\b([^'"`;()]*?)\bfrom\s*['"]([^'"]+)['"]/g)) found.push({ spec: m[3] ?? '', typeOnly: /^\s*type\b/.test(m[2] ?? '') });
    for (const m of code.matchAll(/\bimport\s*['"]([^'"]+)['"]/g)) found.push({ spec: m[1] ?? '', typeOnly: false });
    for (const m of code.matchAll(/\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]/g)) found.push({ spec: m[1] ?? '', typeOnly: false });
    for (const { spec, typeOnly } of found) {
      if (allowed(spec, allow)) continue;
      if (typeOnly && CONTRACT_RE.test(spec)) continue;
      if (INTERNALS_RE.test(spec)) { out.push(`${file}: imports "${spec}", the shell's own code; a plugin uses what its context gives it`); continue; }
      const relative = spec.startsWith('.');
      if (relative && insideFolder(file, spec) === null) { out.push(`${file}: imports "${spec}", which is outside its folder`); continue; }
      if (!relative && ((/^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/|\\)/.test(spec) && !spec.startsWith('node:')) || /(?:^|\/)plugins\//.test(spec))) out.push(`${file}: imports "${spec}", which is outside its folder`);
    }
  }
  return out;
}

/** What is wrong with a plugin's loaded code against its manifest (empty = nothing). Pure. */
export function pluginModuleProblems(manifest: PluginManifest, mod: unknown): string[] {
  if (!isObj(mod)) return ['its code exports nothing'];
  const out: string[] = [];
  const runs = isObj(mod.commands) ? mod.commands : {};
  const declared = (manifest.commands ?? []).map((c) => c.id);
  for (const id of declared) if (typeof runs[id] !== 'function') out.push(`command "${id}" has nothing to run`);
  for (const id of Object.keys(runs)) if (!declared.includes(id)) out.push(`command "${id}" is not in its ${PLUGIN_MANIFEST}`);
  if (mod.start !== undefined && typeof mod.start !== 'function') out.push('start is a function');
  if (mod.stop !== undefined && typeof mod.stop !== 'function') out.push('stop is a function');
  return out;
}

/* ================================================================== the loader */

interface Loaded { manifest: PluginManifest; folder: string; module: PluginModule }

export function createPluginLoader(o: { shell: AmberxShell; source: PluginSource; store?: PluginStoreSource; allowImports?: readonly AllowImport[] }): PluginLoader {
  const { shell } = o;
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  const loaded = new Map<string, Loaded>();
  const contexts = new Map<string, PluginContext>();
  /** ids the loader itself is taking out of the shell right now */
  const leaving = new Set<string>();
  let cleaning: Promise<void> = Promise.resolve();

  const ok = (data: Record<string, unknown>): ShellResult => ({ ...data, $axf: SHELL_FRAME, ok: true });
  const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

  const storeOf = (id: string): PluginStore => {
    const s = o.store ? o.store(`plugins/${id}`) : null;
    if (!s) throw new ShellError('not_available', `plugins/${id}: the store on axHub is not available here`);
    return s;
  };

  /** Every key in a plugin's part of the store. */
  const keysOf = async (id: string, prefix = ''): Promise<string[]> => {
    const store = storeOf(id);
    const out: string[] = [];
    let after = '';
    for (;;) {
      const page = await store.list({ prefix, ...(after ? { after } : {}) });
      for (const i of page.items) out.push(i.path);
      if (!page.next || page.next === after) break;
      after = page.next;
    }
    return out;
  };
  /** Remove everything a plugin saved; answers how many keys went, or null where there is no store to hold any. */
  const purge = async (id: string): Promise<number | null> => {
    let keys: string[];
    try { keys = await keysOf(id); } catch (e) {
      if (e instanceof ShellError && e.code === 'not_available') return null;
      throw e;
    }
    const store = storeOf(id);
    for (const k of keys) await store.delete(k);
    return keys.length;
  };

  /* ---------------------------------------------------------------- what a plugin gets */

  const settingsOf = (m: PluginManifest, emit: (event: string, data?: unknown) => void): PluginSettings => {
    const specs = m.settings ?? [];
    const spec = (key: string) => {
      const s = specs.find((x) => x.key === key);
      if (!s) throw new ShellError('invalid', `"${m.id}" has no setting "${key}"`);
      return s;
    };
    const saved = async (): Promise<Record<string, unknown>> => {
      const doc = await storeOf(m.id).value(PLUGIN_SETTINGS_DOC, null);
      return isObj(doc) ? doc : {};
    };
    // only what the manifest names, of the right type, and different from the default is ever kept
    const kept = (doc: Record<string, unknown>) => Object.fromEntries(specs.filter((s) => s.key in doc && !settingValueProblem(s, doc[s.key]) && doc[s.key] !== s.default).map((s) => [s.key, doc[s.key]]));
    const write = async (doc: Record<string, unknown>) => {
      const next = kept(doc);
      if (Object.keys(next).length) await storeOf(m.id).set(PLUGIN_SETTINGS_DOC, next);
      else if ((await storeOf(m.id).value(PLUGIN_SETTINGS_DOC, null)) !== null) await storeOf(m.id).delete(PLUGIN_SETTINGS_DOC);
    };
    const all = async () => {
      const doc = kept(await saved());
      return Object.fromEntries(specs.map((s) => [s.key, (s.key in doc ? doc[s.key] : s.default) as boolean | number | string]));
    };
    return Object.freeze({
      all,
      get: async (key: string) => { spec(key); return (await all())[key] as boolean | number | string; },
      set: async (key: string, value: unknown) => {
        const s = spec(key);
        const v = coerceSettingValue(s, value);
        const problem = settingValueProblem(s, v);
        if (problem) throw new ShellError('invalid', problem);
        await write({ ...(await saved()), [key]: v });
        emit('settings.changed', { key, value: v });
        return v as boolean | number | string;
      },
      reset: async (key?: string) => {
        if (key !== undefined) spec(key);
        const doc = key === undefined ? {} : await saved();
        if (key !== undefined) delete doc[key];
        await write(doc);
        emit('settings.changed', key === undefined ? {} : { key, value: spec(key).default });
      },
    });
  };

  const tableOf = (m: PluginManifest, id: string): PluginTable => {
    if (!(m.tables ?? []).some((t) => t.id === id)) throw new ShellError('invalid', `"${m.id}" has no table "${id}" in its ${PLUGIN_MANIFEST}`);
    const dir = `${PLUGIN_TABLES_DIR}/${id}/`;
    const key = (row: string) => {
      if (typeof row !== 'string' || !ROW_RE.test(row)) throw new ShellError('invalid', `row id "${String(row)}" must be letters, digits, dashes and underscores`);
      return `${dir}${row}.json`;
    };
    return Object.freeze({
      get: async (row: string) => storeOf(m.id).value(key(row), null),
      put: async (row: string, data: unknown) => { await storeOf(m.id).set(key(row), data); },
      delete: async (row: string) => { const k = key(row); if ((await storeOf(m.id).value(k, null)) !== null) await storeOf(m.id).delete(k); },
      rows: async () => (await keysOf(m.id, dir)).map((p) => p.slice(dir.length).replace(/\.json$/, '')),
    });
  };

  const contextOf = (m: PluginManifest, sctx: ShellContext): PluginContext => {
    let ctx = contexts.get(m.id);
    if (ctx) return ctx;
    const tables = new Map<string, PluginTable>();
    ctx = Object.freeze({
      id: m.id,
      engines: sctx.engines,
      settings: settingsOf(m, sctx.emit),
      table: (id: string) => {
        let t = tables.get(id);
        if (!t) tables.set(id, (t = tableOf(m, id)));
        return t;
      },
      run: sctx.run, on: sctx.on, emit: sctx.emit,
    });
    contexts.set(m.id, ctx);
    return ctx;
  };

  /** The commands the loader makes for a plugin's settings: show, change (by key or by saying it), reset. */
  const settingsCommands = (m: PluginManifest, ctxOf: (sctx: ShellContext) => PluginContext): ShellCommandSpec[] => {
    const specs = m.settings ?? [];
    if (!specs.length) return [];
    const name = m.label.trim();
    const find = (words: unknown) => {
      const w = cleanPhrase(words);
      return specs.find((s) => s.key === words) ?? specs.find((s) => cleanPhrase(s.label) === w || cleanPhrase(s.key) === w);
    };
    return [
      {
        id: SETTINGS_COMMANDS.show, label: `${name} settings`, group: 'Settings', phrases: [`${name} settings`, `show ${name} settings`, `open ${name} settings`],
        run: async (_a, sctx) => {
          const values = await ctxOf(sctx).settings.all();
          return { plugin: m.id, levels: [...SETTING_LEVELS], settings: specs.map((s) => ({ ...s, level: s.level ?? 'basic', value: values[s.key] })) };
        },
      },
      {
        id: SETTINGS_COMMANDS.set, label: `Change a ${name} setting`, group: 'Settings', phrases: [`set ${name} *`, `change ${name} *`],
        run: async (args, sctx) => {
          let key = args.key, value = args.value;
          if (key === undefined && typeof args.words === 'string') {
            // "<the setting> to <the value>"
            const at = args.words.lastIndexOf(' to ');
            if (at > 0) { key = args.words.slice(0, at); value = args.words.slice(at + 4); }
          }
          const s = find(key);
          if (!s) throw new ShellError('not_available', `"${m.id}" has no setting "${String(key ?? args.words ?? '')}"`);
          return { plugin: m.id, key: s.key, value: await ctxOf(sctx).settings.set(s.key, value) };
        },
      },
      {
        id: SETTINGS_COMMANDS.reset, label: `Reset ${name} settings`, group: 'Settings', phrases: [`reset ${name} settings`],
        run: async (args, sctx) => {
          const s = args.key === undefined ? undefined : find(args.key);
          if (args.key !== undefined && !s) throw new ShellError('not_available', `"${m.id}" has no setting "${String(args.key)}"`);
          await ctxOf(sctx).settings.reset(s?.key);
          return { plugin: m.id, settings: await ctxOf(sctx).settings.all() };
        },
      },
    ];
  };

  /* ---------------------------------------------------------------- folders */

  const folders = async (): Promise<PluginFolder[]> => [...(await o.source())].sort((a, b) => String(a.folder).localeCompare(String(b.folder)));
  const problemsOf = (f: PluginFolder, all: PluginFolder[]): string[] => [
    ...(all.filter((x) => x.folder === f.folder).length > 1 ? [`folder "${f.folder}" is there twice: one instance per plugin`] : []),
    ...pluginManifestProblems(f.manifest, f.folder),
    ...pluginSourceProblems(f.files, { allow: o.allowImports }),
  ];

  async function scan(): Promise<PluginReport[]> {
    const all = await folders();
    return all.map((f) => {
      const problems = problemsOf(f, all);
      const id = isObj(f.manifest) && typeof f.manifest.id === 'string' ? f.manifest.id : null;
      return { folder: f.folder, id, ok: !problems.length, loaded: id !== null && loaded.get(id)?.folder === f.folder, problems };
    });
  }

  async function loadFolder(f: PluginFolder, all: PluginFolder[]): Promise<ShellResult> {
    const problems = problemsOf(f, all);
    if (problems.length) return shellFailure('invalid', `plugin "${f.folder}" breaks the plugin contract: ${problems.join('; ')}`);
    const m = f.manifest as PluginManifest;
    if (loaded.has(m.id)) return shellFailure('invalid', `"${m.id}" is already loaded: one instance per plugin`);
    let mod: PluginModule;
    try { mod = await f.load(); } catch (e) { return shellFailure('failed', `plugin "${m.id}" could not be loaded: ${said(e)}`); }
    const wrong = pluginModuleProblems(m, mod);
    if (wrong.length) return shellFailure('invalid', `plugin "${m.id}" breaks the plugin contract: ${wrong.join('; ')}`);
    if (loaded.has(m.id)) return shellFailure('invalid', `"${m.id}" is already loaded: one instance per plugin`);

    const ctxOf = (sctx: ShellContext) => contextOf(m, sctx);
    const spec: ShellAppSpec = {
      id: m.id, label: m.label, ...(m.icon ? { icon: m.icon } : {}),
      ...(m.app ? { kind: 'plugin' as const, app: m.app } : { kind: 'app' as const }),
      commands: [
        ...(m.commands ?? []).map((c): ShellCommandSpec => {
          const runIt = (mod.commands ?? {})[c.id] as PluginRun;
          return { id: c.id, label: c.label, ...(c.phrases ? { phrases: c.phrases } : {}), ...(c.address ? { address: c.address } : {}), ...(c.group ? { group: c.group } : {}), run: (args, sctx) => runIt(args, ctxOf(sctx)) };
        }),
        ...settingsCommands(m, ctxOf),
      ],
      start: (sctx) => { mod.start?.(ctxOf(sctx)); },
      stop: () => { mod.stop?.(); },
    };
    const r = shell.install(spec);
    if (!r.ok) { contexts.delete(m.id); return r; }
    loaded.set(m.id, { manifest: m, folder: f.folder, module: mod });
    return ok({ plugin: m.id, commands: r.commands, nav: nav().filter((n) => n.plugin === m.id) });
  }

  async function load(folder: string): Promise<ShellResult> {
    const all = await folders();
    const f = all.find((x) => x.folder === folder);
    if (!f) return shellFailure('not_available', `there is no plugin folder "${String(folder)}"`);
    return loadFolder(f, all);
  }

  async function loadAll(): Promise<ShellResult> {
    const all = await folders();
    // a plugin that belongs to an app waits for the apps; nothing else orders them, since none needs another
    const belongs = (f: PluginFolder) => Number(isObj(f.manifest) && f.manifest.app !== undefined);
    const done: string[] = [];
    const refused: Array<{ folder: string; code: string; message: string }> = [];
    for (const f of [...all].sort((a, b) => belongs(a) - belongs(b))) {
      if (isObj(f.manifest) && typeof f.manifest.id === 'string' && loaded.get(f.manifest.id)?.folder === f.folder) continue;
      let r: ShellResult;
      try { r = await loadFolder(f, all); } catch (e) { r = shellFailure('failed', said(e)); }
      if (r.ok) done.push(String(r.plugin)); else refused.push({ folder: f.folder, code: r.code, message: r.message });
    }
    return ok({ loaded: done, refused });
  }

  /** Take a plugin (and the plugins that leave with it) out of the shell; answers what the shell said and who left. */
  const takeOut = async (id: string): Promise<{ r: ShellResult; gone: string[] }> => {
    const gone = [...[...loaded.values()].filter((l) => l.manifest.app === id).map((l) => l.manifest.id), id];
    for (const g of gone) leaving.add(g);
    let r: ShellResult;
    try { r = await shell.uninstall(id); } finally { for (const g of gone) leaving.delete(g); }
    // gone from the shell, or never in it: either way the loader holds it no longer
    for (const g of gone) { loaded.delete(g); contexts.delete(g); }
    return { r, gone };
  };

  async function unload(id: string): Promise<ShellResult> {
    if (!loaded.has(id)) return shellFailure('not_available', `plugin "${String(id)}" is not loaded`);
    const { r, gone } = await takeOut(id);
    if (!r.ok && r.code !== 'not_available') return r;
    return ok({ unloaded: gone, data: 'kept' });
  }

  async function uninstall(id: string): Promise<ShellResult> {
    if (typeof id !== 'string' || !ID_RE.test(id) || id === SHELL_ID) return shellFailure('invalid', `"${String(id)}" is not a plugin id`);
    await cleaning;
    let removed: string[] = [];
    let trouble: ShellResult | null = null;
    if (loaded.has(id)) {
      const { r, gone } = await takeOut(id);
      removed = gone;
      if (!r.ok && r.code !== 'not_available') trouble = r;
    } else if (shell.apps().some((a) => a.id === id)) {
      return shellFailure('invalid', `"${id}" was not installed by the plugin loader`);
    }
    // what it saved goes too, also for a plugin that was only turned off
    let keys: number | null = 0;
    try {
      for (const x of new Set([id, ...removed])) { const n = await purge(x); keys = n === null || keys === null ? null : keys + n; }
    } catch (e) {
      return shellFailure('failed', `"${id}" was removed, but its saved data could not be cleared: ${said(e)}`);
    }
    if (trouble) return trouble;
    if (!removed.length && !keys) return shellFailure('not_available', `plugin "${id}" is not installed`);
    return ok({ removed: removed.length ? removed : [id], data: keys === null ? 'no store here' : 'removed', keys: keys ?? 0 });
  }

  function nav(app?: string): PluginNavEntry[] {
    const out: PluginNavEntry[] = [];
    for (const { manifest: m } of loaded.values()) {
      if (!m.nav || (app !== undefined && (m.app ?? m.id) !== app)) continue;
      const command = `${m.id}.${m.nav.command}`;
      const address = shell.commands(m.id).find((c) => c.id === command)?.address;
      if (!address) continue;
      out.push({ plugin: m.id, ...(m.app ? { app: m.app } : {}), label: m.nav.label, ...(m.nav.icon ? { icon: m.nav.icon } : {}), ...(m.nav.group ? { group: m.nav.group } : {}), command, address });
    }
    return out.sort((a, b) => a.label.localeCompare(b.label) || a.plugin.localeCompare(b.plugin));
  }

  async function leftovers(id: string): Promise<PluginLeftovers> {
    await cleaning;
    const commands = shell.commands(id).map((c) => c.id);
    const installed = shell.apps().some((a) => a.id === id);
    const hasNav = nav().some((n) => n.plugin === id);
    let data: string[] | null;
    try { data = await keysOf(id); } catch (e) {
      if (!(e instanceof ShellError && e.code === 'not_available')) throw e;
      data = null;
    }
    return { id, clean: !loaded.has(id) && !installed && !commands.length && !hasNav && !(data ?? []).length, loaded: loaded.has(id), installed, commands, nav: hasNav, data };
  }

  // A plugin the shell removed without the loader asking (its app was uninstalled, or the shell was told directly) is
  // gone for good: the loader forgets it and clears what it saved.
  const off = shell.on('app.uninstalled', (d) => {
    const id = isObj(d) && typeof d.id === 'string' ? d.id : '';
    if (!loaded.has(id)) return;
    if (leaving.has(id)) return; // the loader's own doing: whoever asked finishes it
    loaded.delete(id);
    contexts.delete(id);
    cleaning = cleaning.then(() => purge(id)).then(() => undefined, () => undefined);
  });

  return Object.freeze({
    frame: LOADER_FRAME,
    scan, load, loadAll, unload, uninstall,
    plugins: (): LoadedPlugin[] => [...loaded.values()].map(({ manifest: m, folder }) => ({ id: m.id, folder, label: m.label, version: m.version, ...(m.app ? { app: m.app } : {}) })).sort((a, b) => a.id.localeCompare(b.id)),
    nav, leftovers,
    idle: async () => { await cleaning; },
    dispose: () => off(),
  });
}
