/**
 * amberx-plugin@1: the AmberX plugin contract. The only way a plugin plugs into the shell.
 *
 * The rules are written out in `AMBERX-PLUGIN-CONTRACT.md` (next to this file); `CONTRACT_RULES` below is the same
 * list, and every finding of a check names the rule it breaks. In short:
 *
 *   folder     a plugin is one folder; the folder's name is the plugin's id; every file it needs is in it
 *   manifest   `plugin.json` says everything it adds, and holds nothing the contract does not name
 *   nav        one navigation entry at most: a label and the command of its own that opens it
 *   desktop    a plugin of an app with a screen of its own (`screen`) may say its icon is on the desktop by default
 *   commands   every action is a command of the manifest; the code only supplies what each one runs
 *   settings   every setting is in the manifest; the shell stores them and makes their commands
 *   tables     every data table is in the manifest; it can reach no other
 *   events     the events it tells others about are in the manifest
 *   code       it imports nothing from outside its folder: no other plugin's code, none of the shell's own files
 *   storage    it stores nothing by itself: its data is its settings and its tables, on axHub
 *   alone      it names no other plugin as something it needs
 *   talk       it talks to the rest only through the shell: registered commands and events, data only
 *              (`amberx-plugin-bus.ts`); a plugin that is not there answers `not_available` and breaks nothing
 *   gone       turned off or uninstalled, nothing of it is left (`amberx-plugin-loader.ts`)
 *
 * This file is the contract itself: the manifest's shape, what a plugin gets (`PluginContext`), what its code
 * exports (`PluginModule`), and the checks. `checkPlugins` is the check a build runs over every plugin folder; one
 * finding fails it. A plugin may import this file for its types only.
 *
 * Pure: no DOM, no React, no file system. It reads text and objects and runs nothing.
 * Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { SHELL_ID, type OwnerFiles, type ShellResult } from './amberx-shell';
import type { EngineHost } from './amberx-engines';
import { manifestTipProblems } from './tips-list';
import { manifestWidgetProblems } from './widgets-list';
import {
  SETTING_KINDS, SETTING_LEVELS as LIST_LEVELS, coerceListedValue, listedValueProblem, settingEntryProblems,
  type ListedSetting, type SettingKind, type SettingLevel, type SettingValue,
} from './settings-list';

export const PLUGIN_FRAME = 'amberx-plugin@1';
/** The file the rules are written in, next to this one. */
export const CONTRACT_DOC = 'AMBERX-PLUGIN-CONTRACT.md';
/** The manifest every plugin folder holds. */
export const PLUGIN_MANIFEST = 'plugin.json';
/** Where a plugin's code starts, unless its manifest names another file of its folder. */
export const PLUGIN_ENTRY = 'index.ts';
/** A plugin's saved settings, in its own part of the store on axHub. Only what differs from the defaults is kept. */
export const PLUGIN_SETTINGS_DOC = 'settings.json';
/** A plugin's table rows are `tables/<table>/<row>.json` in its own part of the store on axHub. */
export const PLUGIN_TABLES_DIR = 'tables';
/** The kinds of setting a plugin may list (settings-list@1, `settings-list.ts`: the same list an app uses). */
export const SETTING_TYPES = SETTING_KINDS;
export type PluginSettingType = SettingKind;
/** The level toolbar every settings interface has; a setting shows from its level up. */
export const SETTING_LEVELS = LIST_LEVELS;
export type PluginSettingLevel = SettingLevel;
/** Manifest keys that would make a plugin need another one. None is allowed. */
export const DEPENDENCY_KEYS = Object.freeze(['dependsOn', 'depends', 'dependencies', 'requires', 'needs', 'plugins', 'peers'] as const);
/** Local command ids the loader makes for a plugin's settings. A plugin's own commands may not use them. */
export const SETTINGS_COMMANDS = Object.freeze({ show: 'settings', set: 'settings.set', reset: 'settings.reset' } as const);
/** The event the shell emits for a plugin when one of its settings changes (`<plugin id>.settings.changed`). */
export const SETTINGS_EVENT = 'settings.changed';
/** Every key a manifest may hold. Anything else is refused: what a plugin adds is what the contract names. */
export const MANIFEST_KEYS = Object.freeze(['$axf', 'id', 'label', 'version', 'description', 'icon', 'app', 'audience', 'entry', 'nav', 'desktop', 'single', 'commands', 'settings', 'noSettings', 'tables', 'events', 'tips', 'widgets', 'builtWith'] as const);

/** The written rules, in the order of the document. Every finding names one. */
export const CONTRACT_RULES = Object.freeze([
  { id: 'folder', title: 'One folder', rule: 'A plugin is one folder. The folder\'s name is the plugin\'s id, and every file the plugin needs is inside it.' },
  { id: 'manifest', title: 'The manifest', rule: `The folder holds ${PLUGIN_MANIFEST} (${PLUGIN_FRAME}). It says everything the plugin adds, and holds nothing the contract does not name.` },
  { id: 'nav', title: 'Nav entry', rule: 'A plugin has one navigation entry at most: a label and the command of its own that opens it.' },
  { id: 'commands', title: 'Commands', rule: 'Every action of a plugin is a command in its manifest, with a label and spoken phrases. Its code supplies what each one runs and nothing the manifest does not name.' },
  { id: 'settings', title: 'Settings', rule: 'Every setting of a plugin is in its manifest. The shell stores them on axHub and makes the commands that show, change and reset them.' },
  { id: 'tables', title: 'Data tables', rule: 'Every data table of a plugin is in its manifest. It reaches its own tables and no other.' },
  { id: 'events', title: 'Events', rule: 'The events a plugin tells others about are in its manifest. The shell names them after the plugin.' },
  { id: 'code', title: 'Its own code only', rule: 'A plugin imports nothing from outside its folder: no other plugin\'s code and none of the shell\'s own files.' },
  { id: 'storage', title: 'Nothing stored by itself', rule: 'A plugin stores nothing by itself: no file, no browser storage. Its data is its settings and its tables, on axHub.' },
  { id: 'alone', title: 'On its own', rule: 'A plugin names no other plugin as something it needs. Any plugin can be missing.' },
  { id: 'talk', title: 'Through the shell only', rule: 'Plugins talk only through the shell: registered commands and events, carrying data and nothing else. A command of a plugin that is not there answers not_available and breaks nothing.' },
  { id: 'gone', title: 'Nothing left behind', rule: 'Turning a plugin off removes everything it added. Uninstalling it also removes everything it saved.' },
] as const);
export type ContractRuleId = (typeof CONTRACT_RULES)[number]['id'];

const ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const COMMAND_RE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const CODE_RE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
/** The shell's own files: a plugin takes what they offer from its context, never by importing them. */
const INTERNALS_RE = /(?:^|\/)(?:amberx-(?:shell|engines|desktop|apps|plugin-loader|plugin-contract|plugin-bus)(?:\.[a-z]+)?$|engines\/)/;
/** The contract (this file; the loader hands the same types on). A plugin may import it for its types only. */
const CONTRACT_RE = /(?:^|\/)amberx-plugin-(?:contract|loader)(?:\.[a-z]+)?$/;
/** Ways of storing by itself, spelled in parts so this file never holds the words it forbids. */
const STORAGE_WORDS = [...['local', 'session'].map((w) => `${w}Storage`), `indexed${'DB'}`, ...['write', 'append'].flatMap((w) => [`${w}FileSync`, `${w}File`]), `create${'WriteStream'}`];
const STORAGE_RE = new RegExp(`\\b(${STORAGE_WORDS.join('|')})\\b|document\\s*\\.\\s*cookie`);

/** A plugin id: lower case letters, digits and dashes. */
export const isPluginId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v) && v !== SHELL_ID;
/**
 * What running a command does. Whoever offers the commands outside the console (the MCP door axHub reaches) reads it:
 *
 *   read     changes nothing: it may be run freely
 *   change   changes something that can be changed back (the default when a command says nothing)
 *   remove   destroys something or hands something over: asked first, every time
 *   host     run only by the console's own host parts (a pipeline's report, the carrier of a phone's link): never
 *            offered outside
 */
export const COMMAND_EFFECTS = Object.freeze(['read', 'change', 'remove', 'host'] as const);
export type CommandEffect = (typeof COMMAND_EFFECTS)[number];
export const DEFAULT_EFFECT: CommandEffect = 'change';
export const TAKES_MAX = 400;

/** A local command or event id: lower case letters, digits, dots and dashes. */
export const isLocalId = (v: unknown): v is string => typeof v === 'string' && COMMAND_RE.test(v);

/* ================================================================== the manifest */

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
  /** what running it does (COMMAND_EFFECTS); none given = `change` */
  effect?: CommandEffect;
  /** what it takes, in one line (`{ title, notes?, steps? }`): shown to whoever runs it by REST or MCP */
  takes?: string;
}

export interface PluginNavManifest {
  label: string;
  /** the plugin's own command (local id) that opens it */
  command: string;
  icon?: string;
  /** the submenu it sits in */
  group?: string;
}

/** One entry of a plugin's settings list (settings-list@1); a loader takes one without a level as basic. */
export type PluginSettingManifest = Omit<ListedSetting, 'level'> & { level?: PluginSettingLevel };

export interface PluginTableManifest { id: string; label: string }

/** An event the plugin tells others about; others hear it as `<plugin id>.<id>`. */
export interface PluginEventManifest { id: string; label: string }

export interface PluginManifest {
  $axf: typeof PLUGIN_FRAME;
  id: string;
  label: string;
  version: string;
  description?: string;
  icon?: string;
  /** the app it belongs to; none = it stands as its own app */
  app?: string;
  /**
   * who a plugin that stands on its own is for (amberx-access@1): `owner` or `everyone`. A plugin of an app is for
   * whoever its app is for and does not say it. None said on a plugin on its own = the owner's, and the access check
   * asks for it to be said.
   */
  audience?: 'owner' | 'everyone';
  /** the file of its folder its code starts in; none = index.ts */
  entry?: string;
  nav?: PluginNavManifest;
  /**
   * a plugin of an app with a screen of its own (a `screen` command): true = its icon is on the desktop until it is
   * taken off (Show on desktop), and opens it in a window of its own. None = off until it is put on.
   */
  desktop?: boolean;
  /**
   * true = it runs in one window only: the dock never offers it New window, even with "Same window more than once"
   * on. None = it may be open in more than one window, each keeping its own place.
   */
  single?: boolean;
  commands?: PluginCommandManifest[];
  settings?: PluginSettingManifest[];
  /** one plain sentence saying why it has no settings of its own (settings-list@1) */
  noSettings?: string;
  tables?: PluginTableManifest[];
  /** the events it emits; once a manifest names any, the plugin may emit only those */
  events?: PluginEventManifest[];
  /** the tips it ships for when the desktop opens (desktop-tips@1): each one plain line, an icon, and a command of its own for Show me */
  tips?: unknown[];
  /** the desktop widgets it ships (desktop-widget@1): each data only (what it shows, or a command of its own that answers it), never code */
  widgets?: unknown[];
  /** the model that built it and when (build-defaults@1) */
  builtWith?: Record<string, unknown>;
}

/* ================================================================== what a plugin gets, and what it gives */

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
  all(): Promise<Record<string, SettingValue>>;
  get(key: string): Promise<SettingValue>;
  set(key: string, value: unknown): Promise<SettingValue>;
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
  /** its own photos, videos and files (amberx-files@1): walled off like its tables, the bytes on axHub's file service */
  readonly files: OwnerFiles;
  /** run any registered command (its own or another's); one that is not there answers `not_available` */
  run(command: string, args?: Record<string, unknown>): Promise<ShellResult>;
  /** listen to an event; the listener is removed when the plugin is unloaded */
  on(event: string, fn: (data: unknown) => void): () => void;
  /** tell everyone; the event is named `<its id>.<event>` */
  emit(event: string, data?: unknown): void;
}
/** The keys of a plugin's context. It gets these and nothing more. */
export const CONTEXT_KEYS = Object.freeze(['emit', 'engines', 'files', 'id', 'on', 'run', 'settings', 'table'] as const);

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

/** A package or path the host lets every plugin import (the framework's controls, for one). */
export type AllowImport = string | RegExp;

/* ================================================================== the checks */

export interface ContractFinding { rule: ContractRuleId; message: string }
export interface PluginCheck { folder: string; id: string | null; ok: boolean; findings: ContractFinding[] }
export interface ContractCheck { $axf: typeof PLUGIN_FRAME; ok: boolean; plugins: PluginCheck[]; problems: string[] }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isWords = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const messages = (f: ContractFinding[]) => f.map((x) => x.message);

/** What is wrong with a value for a setting ('' = nothing). Pure. */
export const settingValueProblem = (spec: PluginSettingManifest, value: unknown): string => listedValueProblem(spec, value);

/** A spoken or typed value as the setting's own type; what it cannot read comes back unchanged and fails the check. Pure. */
export const coerceSettingValue = (spec: PluginSettingManifest, raw: unknown): unknown => coerceListedValue(spec, raw);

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

/** What in a plugin's manifest breaks the contract, each with its rule (empty = it keeps the contract). Pure. */
export function pluginManifestFindings(manifest: unknown, folder?: string): ContractFinding[] {
  if (!isObj(manifest)) return [{ rule: 'manifest', message: `${PLUGIN_MANIFEST} is an object` }];
  const out: ContractFinding[] = [];
  const add = (rule: ContractRuleId, message: string) => { out.push({ rule, message }); };
  const m = manifest;
  if (m.$axf !== PLUGIN_FRAME) add('manifest', `$axf must be "${PLUGIN_FRAME}"`);
  if (typeof m.id !== 'string' || !ID_RE.test(m.id)) add('folder', 'id must be lower case letters, digits and dashes');
  else {
    if (m.id === SHELL_ID) add('folder', `"${SHELL_ID}" is the shell's own id`);
    if (folder !== undefined && m.id !== folder) add('folder', `id "${m.id}" must be the name of its folder ("${folder}")`);
  }
  if (!isWords(m.label)) add('manifest', 'label is required');
  if (!isWords(m.version)) add('manifest', 'version is required');
  if (m.description !== undefined && typeof m.description !== 'string') add('manifest', 'description is text');
  if (m.icon !== undefined && !isWords(m.icon)) add('manifest', 'icon is a name');
  if (m.app !== undefined && (typeof m.app !== 'string' || !ID_RE.test(m.app))) add('manifest', 'app is the id of the app it belongs to');
  else if (m.app !== undefined && m.app === m.id) add('manifest', 'a plugin cannot belong to itself');
  if (m.audience !== undefined && m.audience !== 'owner' && m.audience !== 'everyone') add('manifest', 'audience is "owner" or "everyone"');
  else if (m.audience !== undefined && m.app !== undefined) add('manifest', 'a plugin of an app is for whoever its app is for: audience is said by a plugin that stands on its own');
  if (m.entry !== undefined && (!isWords(m.entry) || insideFolder('', m.entry) === null || !CODE_RE.test(m.entry))) add('folder', 'entry is a code file inside the plugin\'s folder');
  if (m.builtWith !== undefined && !isObj(m.builtWith)) add('manifest', 'builtWith says which model built it and when');
  for (const k of DEPENDENCY_KEYS) if (m[k] !== undefined) add('alone', `"${k}": a plugin runs on its own and may not need another plugin`);
  for (const k of Object.keys(m)) {
    if ((MANIFEST_KEYS as readonly string[]).includes(k) || (DEPENDENCY_KEYS as readonly string[]).includes(k)) continue;
    add('manifest', `"${k}" is not part of the contract; a manifest holds only: ${MANIFEST_KEYS.join(', ')}`);
  }

  const commands = new Set<string>();
  if (m.commands !== undefined && !Array.isArray(m.commands)) add('commands', 'commands is a list');
  for (const c of list(m.commands)) {
    const cid = isObj(c) && typeof c.id === 'string' ? c.id : '';
    if (!isObj(c) || !COMMAND_RE.test(cid)) { add('commands', `command id "${cid}" must be lower case letters, digits, dots and dashes`); continue; }
    if (cid === SETTINGS_COMMANDS.show || cid.startsWith(`${SETTINGS_COMMANDS.show}.`)) add('commands', `command "${cid}": "${SETTINGS_COMMANDS.show}" commands are made by the loader`);
    if (commands.has(cid)) add('commands', `command "${cid}" is there twice`);
    commands.add(cid);
    if (!isWords(c.label)) add('commands', `command "${cid}" needs a label`);
    if (c.phrases !== undefined && (!Array.isArray(c.phrases) || c.phrases.some((p) => !isWords(p)))) add('commands', `command "${cid}" has a phrase that is not words`);
    if (c.address !== undefined && !isWords(c.address)) add('commands', `command "${cid}" has an address that is not one`);
    if (c.group !== undefined && !isWords(c.group)) add('commands', `command "${cid}" has a group that is not a name`);
    if (c.effect !== undefined && !(COMMAND_EFFECTS as readonly unknown[]).includes(c.effect)) add('commands', `command "${cid}": effect is one of ${COMMAND_EFFECTS.join(', ')}`);
    if (c.takes !== undefined && (!isWords(c.takes) || (c.takes as string).length > TAKES_MAX)) add('commands', `command "${cid}": takes is one line saying what it is given (${TAKES_MAX} characters at most)`);
  }

  if (m.single !== undefined && m.single !== true) add('manifest', 'single is only ever true (it runs in one window only)');
  if (m.desktop !== undefined) {
    if (typeof m.desktop !== 'boolean') add('manifest', 'desktop is true or false');
    else if (m.app === undefined) add('manifest', 'desktop is for a plugin of an app: a plugin on its own always has its icon');
    else if (m.desktop && !commands.has('screen')) add('manifest', 'desktop: only a plugin with a screen of its own (a "screen" command) can have an icon on the desktop');
  }

  if (m.nav !== undefined) {
    if (!isObj(m.nav)) add('nav', 'nav is one entry: a label and a command');
    else {
      if (!isWords(m.nav.label)) add('nav', 'nav needs a label');
      if (typeof m.nav.command !== 'string' || !commands.has(m.nav.command)) add('nav', `nav opens one of the plugin's own commands ("${String(m.nav.command ?? '')}" is not one)`);
      if (m.nav.icon !== undefined && !isWords(m.nav.icon)) add('nav', 'nav icon is a name');
      if (m.nav.group !== undefined && !isWords(m.nav.group)) add('nav', 'nav group is a name');
    }
  }

  const keys = new Set<string>();
  if (m.settings !== undefined && !Array.isArray(m.settings)) add('settings', 'settings is a list');
  for (const s of list(m.settings)) {
    const key = isObj(s) && typeof s.key === 'string' ? s.key : '';
    for (const p of settingEntryProblems(s)) add('settings', p);
    if (key && keys.has(key)) add('settings', `setting "${key}" is there twice`);
    keys.add(key);
  }
  if (m.noSettings !== undefined && (!isWords(m.noSettings) || list(m.settings).length)) add('settings', 'noSettings is one sentence saying why the plugin has no settings, on a plugin that lists none');

  const tables = new Set<string>();
  if (m.tables !== undefined && !Array.isArray(m.tables)) add('tables', 'tables is a list');
  for (const t of list(m.tables)) {
    const tid = isObj(t) && typeof t.id === 'string' ? t.id : '';
    if (!isObj(t) || !ID_RE.test(tid)) { add('tables', `table id "${tid}" must be lower case letters, digits and dashes`); continue; }
    if (tables.has(tid)) add('tables', `table "${tid}" is there twice`);
    tables.add(tid);
    if (!isWords(t.label)) add('tables', `table "${tid}" needs a label`);
  }

  // the tips it ships (desktop-tips@1): plain lines, and a command a tip names is one of its own that exists
  if (typeof m.id === 'string') for (const p of manifestTipProblems(m.id, m, [...commands].map((c) => `${m.id as string}.${c}`))) add('manifest', p);
  // the desktop widgets it ships (desktop-widget@1): data only, and a command one names is one of its own that exists
  if (typeof m.id === 'string') for (const p of manifestWidgetProblems(m.id, m, [...commands].map((c) => `${m.id as string}.${c}`))) add('manifest', p);

  const events = new Set<string>();
  if (m.events !== undefined && !Array.isArray(m.events)) add('events', 'events is a list');
  for (const e of list(m.events)) {
    const eid = isObj(e) && typeof e.id === 'string' ? e.id : '';
    if (!isObj(e) || !COMMAND_RE.test(eid)) { add('events', `event id "${eid}" must be lower case letters, digits, dots and dashes`); continue; }
    if (eid === SETTINGS_COMMANDS.show || eid.startsWith(`${SETTINGS_COMMANDS.show}.`)) add('events', `event "${eid}": "${SETTINGS_COMMANDS.show}" events are the shell's to send`);
    if (events.has(eid)) add('events', `event "${eid}" is there twice`);
    events.add(eid);
    if (!isWords(e.label)) add('events', `event "${eid}" needs a label`);
  }
  return out;
}

/** What is wrong with a plugin's manifest (empty = it keeps the contract). Pure. */
export function pluginManifestProblems(manifest: unknown, folder?: string): string[] {
  return messages(pluginManifestFindings(manifest, folder));
}

const allowed = (spec: string, allow: readonly AllowImport[]) => allow.some((a) => (typeof a === 'string' ? spec === a || spec.startsWith(`${a}/`) : a.test(spec)));

/**
 * What in a plugin's code breaks the contract, each with its rule (empty = nothing). Pure: it reads the text, it
 * runs nothing.
 *
 *   - an import that leaves the folder (another plugin's code, the console's, the framework's files)
 *   - an import of the shell's own files or of an engine (engines come from `ctx.engines`); the one exception is a
 *     types-only import of the contract
 *   - an import worked out at run time, which nobody can check
 *   - storing anything by itself (browser storage, cookies, files): a plugin's data is its settings and tables
 *
 * `allow` names the packages or paths the host lets every plugin import (the framework's controls, for one).
 */
export function pluginSourceFindings(files: Record<string, string> | undefined, o: { allow?: readonly AllowImport[] } = {}): ContractFinding[] {
  const out: ContractFinding[] = [];
  const allow = o.allow ?? [];
  for (const [file, text] of Object.entries(files ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    if (!CODE_RE.test(file) || typeof text !== 'string') continue;
    if (insideFolder('', file) === null) { out.push({ rule: 'folder', message: `${file}: a plugin's files are inside its folder` }); continue; }
    // comments say what they like
    const code = text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
    const stored = code.match(STORAGE_RE);
    if (stored) out.push({ rule: 'storage', message: `${file}: stores data by itself (${stored[0].replace(/\s+/g, '')}); a plugin's data is its settings and tables on axHub` });
    if (/\bimport\s*\(\s*(?!['"])/.test(code) || /\brequire\s*\(\s*(?!['"])/.test(code) || /\bimport\s*\(\s*`/.test(code)) out.push({ rule: 'code', message: `${file}: an import worked out at run time cannot be checked` });
    const found: Array<{ spec: string; typeOnly: boolean }> = [];
    for (const m of code.matchAll(/\b(import|export)\b([^'"`;()]*?)\bfrom\s*['"]([^'"]+)['"]/g)) found.push({ spec: m[3] ?? '', typeOnly: /^\s*type\b/.test(m[2] ?? '') });
    for (const m of code.matchAll(/\bimport\s*['"]([^'"]+)['"]/g)) found.push({ spec: m[1] ?? '', typeOnly: false });
    for (const m of code.matchAll(/\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]/g)) found.push({ spec: m[1] ?? '', typeOnly: false });
    for (const { spec, typeOnly } of found) {
      if (allowed(spec, allow)) continue;
      if (typeOnly && CONTRACT_RE.test(spec)) continue;
      if (INTERNALS_RE.test(spec)) { out.push({ rule: 'code', message: `${file}: imports "${spec}", the shell's own code; a plugin uses what its context gives it` }); continue; }
      const relative = spec.startsWith('.');
      if (relative && insideFolder(file, spec) === null) { out.push({ rule: 'code', message: `${file}: imports "${spec}", which is outside its folder` }); continue; }
      if (!relative && ((/^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/|\\)/.test(spec) && !spec.startsWith('node:')) || /(?:^|\/)plugins\//.test(spec))) out.push({ rule: 'code', message: `${file}: imports "${spec}", which is outside its folder` });
    }
  }
  return out;
}

/** What in a plugin's code breaks the contract (empty = nothing). Pure. */
export function pluginSourceProblems(files: Record<string, string> | undefined, o: { allow?: readonly AllowImport[] } = {}): string[] {
  return messages(pluginSourceFindings(files, o));
}

/** What is wrong with a plugin's loaded code against its manifest, each with its rule (empty = nothing). Pure. */
export function pluginModuleFindings(manifest: PluginManifest, mod: unknown): ContractFinding[] {
  if (!isObj(mod)) return [{ rule: 'commands', message: 'its code exports nothing' }];
  const out: ContractFinding[] = [];
  const runs = isObj(mod.commands) ? mod.commands : {};
  const declared = (manifest.commands ?? []).map((c) => c.id);
  for (const id of declared) if (typeof runs[id] !== 'function') out.push({ rule: 'commands', message: `command "${id}" has nothing to run` });
  for (const id of Object.keys(runs)) if (!declared.includes(id)) out.push({ rule: 'commands', message: `command "${id}" is not in its ${PLUGIN_MANIFEST}` });
  if (mod.start !== undefined && typeof mod.start !== 'function') out.push({ rule: 'commands', message: 'start is a function' });
  if (mod.stop !== undefined && typeof mod.stop !== 'function') out.push({ rule: 'commands', message: 'stop is a function' });
  return out;
}

/** What is wrong with a plugin's loaded code against its manifest (empty = nothing). Pure. */
export function pluginModuleProblems(manifest: PluginManifest, mod: unknown): string[] {
  return messages(pluginModuleFindings(manifest, mod));
}

/**
 * One plugin folder against the whole contract, before anything of it runs: its manifest and the text of its code.
 * `module` (its loaded code) is checked too when the caller has it. Pure.
 */
export function checkPlugin(f: Pick<PluginFolder, 'folder' | 'manifest' | 'files'>, o: { allow?: readonly AllowImport[]; module?: unknown } = {}): PluginCheck {
  const findings = [...pluginManifestFindings(f.manifest, f.folder), ...pluginSourceFindings(f.files, { allow: o.allow })];
  if (o.module !== undefined && !findings.length) findings.push(...pluginModuleFindings(f.manifest as PluginManifest, o.module));
  const id = isObj(f.manifest) && typeof f.manifest.id === 'string' ? f.manifest.id : null;
  return { folder: f.folder, id, ok: !findings.length, findings };
}

/**
 * Every plugin folder against the contract: the check a build runs. `ok` is false when any plugin has a finding, or
 * when two folders are the same plugin (one instance per plugin). `problems` is every finding as one line:
 * `<folder>: [<rule>] <message>`. Pure.
 */
export function checkPlugins(folders: ReadonlyArray<Pick<PluginFolder, 'folder' | 'manifest' | 'files'>>, o: { allow?: readonly AllowImport[] } = {}): ContractCheck {
  const sorted = [...folders].sort((a, b) => String(a.folder).localeCompare(String(b.folder)));
  const count = (key: (c: PluginCheck) => string | null, v: string | null) => (v === null ? 0 : plugins.filter((c) => key(c) === v).length);
  const plugins: PluginCheck[] = sorted.map((f) => checkPlugin(f, o));
  for (const c of plugins) {
    if (count((x) => x.folder, c.folder) > 1) c.findings.unshift({ rule: 'folder', message: `folder "${c.folder}" is there twice: one instance per plugin` });
    else if (count((x) => x.id, c.id) > 1) c.findings.unshift({ rule: 'folder', message: `id "${c.id}" is there twice: one instance per plugin` });
    c.ok = !c.findings.length;
  }
  const problems = plugins.flatMap((c) => c.findings.map((x) => `${c.folder}: [${x.rule}] ${x.message}`));
  return { $axf: PLUGIN_FRAME, ok: !problems.length, plugins, problems };
}
