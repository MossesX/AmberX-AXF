/**
 * rules-owners@1: a tab per owner in the Rules plugin, each tab that owner's slice of the one rules store.
 *
 * Brett, Dec 24 2026 (voice): "the Rules plugin is the screen for every rule and gate in the framework's one store.
 * It has a tab for each owner that has rules or gates (framework, splitter, pipeline, gates, each plugin). A tab is
 * just that owner's slice of the one store: not a link out to somewhere else, and not a copy."
 *
 *   tabs       worked out from the rows the store holds, never from a list kept somewhere: an owner that registers
 *              rules (a plugin installed later) has its tab at once; an owner with no rows has none. In order:
 *              Framework, Splitter, Pipeline, Gates (the sandbox gate and the merge gate, one section each), then each
 *              plugin by its name. A plugin's tab whose plugin is not installed any more says so (`installed: false`).
 *   a tab      the store's own slice for that tab's owners (`tabQuery` → rules-store@1 `slice`), with its version.
 *              Asked again with the version it holds, it answers `same: true` when nothing changed, so the Rules
 *              plugin and an owner's own screen (the splitter's) read the same rows and each sees the other's change
 *              on its next read: there is one copy, the store's.
 *   settings   what a gate or a rule reads (`value`: the splitter's model and its time limits, the pipeline's numbers)
 *              as plain fields that can be shown and changed one at a time (`valueFields`, `valuePatch`). A change is
 *              an ordinary change of the row (Brett only, or its owner where he allowed it), through the book when the
 *              host has one, so it is in the history and can be undone.
 *   uninstall  a plugin that is uninstalled takes its tab away: `retire` copies its rows, his changes included, to a
 *              backup table and only then takes them out of the store, so they are no longer in force. `restore`
 *              (Brett, with the plugin installed again) puts them back as they were: its own rows, his changes on top,
 *              the rules he added for it, what he let it change, and their order. `backups` lists what can be restored.
 *
 * Where the backup lives: the store's own owner on amberx-db@1 (`framework/rules`, table `rules_backup`), one row per
 * retired owner, on axHub like everything else. Nothing here opens a connection or keeps anything by itself.
 *
 * Pure: no DOM, no React, no Node. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { ShellError, type ShellCommandSpec } from './amberx-shell';
import {
  RULES_OWNER, RulesError, isRuleOwner, sliceRules,
  type RuleField, type RuleInput, type RuleRow, type RulesBy, type RulesDb, type RulesQuery, type RulesStore,
} from './rules-store';

export const RULES_OWNERS_FRAME = 'rules-owners@1';
export const RULES_BACKUP_TABLE = 'rules_backup';
/** The tabs that are not one plugin's: the framework's own owners, the two gates on one tab. */
export const OWNER_TABS: ReadonlyArray<{ id: string; label: string; owners: readonly string[] }> = Object.freeze([
  { id: 'framework', label: 'Framework', owners: ['framework'] },
  { id: 'splitter', label: 'Splitter', owners: ['splitter'] },
  { id: 'pipeline', label: 'Pipeline', owners: ['pipeline'] },
  { id: 'gates', label: 'Gates', owners: ['sandbox-gate', 'merge-gate'] },
]);
/** The commands of the tabs that change or decide something: Brett's own session only, never run for him. */
export const RULES_OWNERS_PERSON_ONLY = Object.freeze(['owner.set', 'owner.retire', 'owner.restore'].map((c) => `amberx.rules.${c}`));

const PLUGIN_PREFIX = 'plugins/';
const LABELS: Readonly<Record<string, string>> = Object.freeze({ framework: 'Framework', splitter: 'Splitter', pipeline: 'Pipeline', 'sandbox-gate': 'Sandbox gate', 'merge-gate': 'Merge gate' });

export interface OwnerSection { owner: string; label: string; rules: number; gates: number; on: number; watch: number; off: number }
export interface OwnerTab {
  /** `framework`, `splitter`, `pipeline`, `gates`, or a plugin's owner `plugins/<id>` */
  id: string;
  label: string;
  /** the store owners this tab is the slice of */
  owners: string[];
  sections: OwnerSection[];
  total: number;
  /** a plugin's tab: is the plugin installed (unknown = not told); the framework's own are always */
  installed: boolean | null;
}
/** An installed plugin as the host knows it: `id` is the folder id, `name` what it is called on screen. */
export interface OwnerPlugin { id: string; name?: string }
export interface OwnerTabSlice { frame: typeof RULES_OWNERS_FRAME; tab: OwnerTab; source: 'store' | 'defaults'; version: string; rules: RuleRow[]; same?: boolean; reason?: string }
export interface ValueField { key: string; label: string; type: 'number' | 'text' | 'switch' | 'list' | 'data'; value: unknown; choices?: string[] }
export interface OwnerBackup { id: string; owner: string; label: string; at: string; by: string; rows: RuleRow[] }
/** What changes a row: the book (history and undo) when the host has one, else the store. */
export interface RulesChanger { change(by: RulesBy, id: string, patch: Partial<Record<RuleField, unknown>>): Promise<RuleRow> }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const bad = (message: string): never => { throw new RulesError('invalid', message); };
const UNITS: ReadonlyArray<[RegExp, string]> = [[/([a-z0-9])Ms$/, '$1 (milliseconds)'], [/([a-z0-9])S$/, '$1 (seconds)']];
const words = (id: string): string => { const w = UNITS.reduce((x, [re, to]) => x.replace(re, to), id).replace(/[-_]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().trim(); return w ? w[0]!.toUpperCase() + w.slice(1) : id; };
const isPlugin = (owner: string): boolean => owner.startsWith(PLUGIN_PREFIX);

/* ================================================================== pure: tabs, slices, fields */

/** The tab an owner is on: one of the framework's (the two gates share `gates`), else the owner itself (a plugin). */
export function tabOf(owner: string): string {
  return OWNER_TABS.find((t) => t.owners.includes(owner))?.id ?? owner;
}

/** What an owner is called: the framework's own by their label, a plugin by its name when the host told it, else its id in words. */
export function ownerLabel(owner: string, plugins: readonly OwnerPlugin[] = []): string {
  if (LABELS[owner]) return LABELS[owner]!;
  const id = isPlugin(owner) ? owner.slice(PLUGIN_PREFIX.length) : owner;
  const p = plugins.find((x) => x.id === id);
  return str(p?.name) || words(id);
}

/**
 * The tabs the rows make: one for each owner that has rules or gates, in the one order (the framework's own first,
 * then the plugins by name). `plugins` = the installed ones, when the host knows them (else `installed` is null).
 */
export function ownerTabs(rows: readonly RuleRow[], plugins?: readonly OwnerPlugin[]): OwnerTab[] {
  const owners = [...new Set(rows.map((r) => r.owner))];
  const section = (owner: string): OwnerSection => {
    const mine = rows.filter((r) => r.owner === owner);
    return { owner, label: ownerLabel(owner, plugins), rules: mine.filter((r) => r.kind === 'rule').length, gates: mine.filter((r) => r.kind === 'gate').length,
      on: mine.filter((r) => r.state === 'on').length, watch: mine.filter((r) => r.state === 'watch').length, off: mine.filter((r) => r.state === 'off').length };
  };
  const out: OwnerTab[] = [];
  for (const t of OWNER_TABS) {
    const have = t.owners.filter((o) => owners.includes(o));
    if (!have.length) continue;
    const sections = have.map(section);
    out.push({ id: t.id, label: t.label, owners: have, sections, total: sections.reduce((n, s) => n + s.rules + s.gates, 0), installed: true });
  }
  const known = new Set(OWNER_TABS.flatMap((t) => t.owners));
  const rest = owners.filter((o) => !known.has(o)).map((o) => ({ o, label: ownerLabel(o, plugins) })).sort((a, b) => a.label.localeCompare(b.label) || (a.o < b.o ? -1 : 1));
  for (const { o, label } of rest) {
    const s = section(o);
    const installed = !isPlugin(o) ? true : plugins ? plugins.some((p) => p.id === o.slice(PLUGIN_PREFIX.length)) : null;
    out.push({ id: o, label, owners: [o], sections: [s], total: s.rules + s.gates, installed });
  }
  return out;
}

/** The store query a tab is: its owners, every state (an off rule is still on its owner's tab). */
export function tabQuery(tab: string | OwnerTab): RulesQuery {
  const t = typeof tab === 'string' ? OWNER_TABS.find((x) => x.id === tab) : tab;
  const owners = t ? [...t.owners] : typeof tab === 'string' && isRuleOwner(tab) ? [tab] : bad(`"${String(tab)}" is not a tab: ${OWNER_TABS.map((x) => x.id).join(', ')}, or plugins/<id>`);
  return { owner: owners, state: 'any' };
}

/** A tab's rows out of the rows the store holds: the same rows, in the store's order, nothing copied or changed. */
export function tabRows(rows: readonly RuleRow[], tab: string | OwnerTab): RuleRow[] {
  return sliceRules(rows, tabQuery(tab));
}

const typeOf = (v: unknown): ValueField['type'] => (typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'switch' : typeof v === 'string' ? 'text'
  : Array.isArray(v) && v.every((x) => typeof x === 'string' || typeof x === 'number') ? 'list' : 'data');

/**
 * What a row reads, as fields to show and change one at a time: a value that is an object gives one field per key, a
 * single value gives one field `value`. `choices` (from the host: the models the model policy allows, say) are
 * offered where a key has them.
 */
export function valueFields(row: Pick<RuleRow, 'value'>, choices: Readonly<Record<string, readonly string[]>> = {}): ValueField[] {
  const v = row.value;
  if (v === null || v === undefined) return [];
  const entries: Array<[string, unknown]> = isObj(v) ? Object.entries(v) : [['value', v]];
  return entries.map(([key, value]) => ({ key, label: words(key), type: typeOf(value), value, ...(choices[key]?.length ? { choices: [...choices[key]!] } : {}) }));
}

/** The change one field makes: the row's whole `value` with that key set, typed as the field is (a number stays a number). */
export function valuePatch(row: Pick<RuleRow, 'value' | 'title'>, key: string, input: unknown, choices: Readonly<Record<string, readonly string[]>> = {}): { value: unknown } {
  const field = valueFields(row, choices).find((f) => f.key === key) ?? bad(`"${row.title}" has no setting "${key}"${valueFields(row).length ? ` (it has ${valueFields(row).map((f) => f.key).join(', ')})` : ''}`);
  let next: unknown;
  switch (field.type) {
    case 'number': { const n = typeof input === 'number' ? input : Number(str(input)); next = Number.isFinite(n) && str(input) !== '' ? n : bad(`${field.label} is a number`); break; }
    case 'switch': next = typeof input === 'boolean' ? input : /^(on|yes|true|1)$/i.test(str(input)) ? true : /^(off|no|false|0)$/i.test(str(input)) ? false : bad(`${field.label} is on or off`); break;
    case 'list': next = (Array.isArray(input) ? input : str(input).split(',')).map((x) => (typeof x === 'number' ? x : str(x))).filter((x) => x !== ''); break;
    case 'text': next = str(input) || bad(`${field.label} needs a value`); break;
    default: next = input;
  }
  if (field.choices && !field.choices.includes(String(next))) bad(`${field.label} is one of: ${field.choices.join(', ')}`);
  return { value: isObj(row.value) ? { ...row.value, [key]: next } : next };
}

/* ================================================================== the tabs on the store */

export interface OwnerTabs {
  readonly frame: typeof RULES_OWNERS_FRAME;
  tabs(): Promise<{ source: 'store' | 'defaults'; version: string; tabs: OwnerTab[]; reason?: string }>;
  /** one tab's slice; `same: true` (no rows) when the version handed in is still the one in force */
  tab(id: string, version?: string): Promise<OwnerTabSlice>;
  /** change one setting of a row (what a gate or a rule reads) */
  set(by: RulesBy, id: string, key: string, value: unknown): Promise<RuleRow>;
  /** an uninstalled plugin's rows go to the backup, then out of the store */
  retire(by: RulesBy, owner: string): Promise<{ owner: string; backup: string; rows: string[] }>;
  /** a backup back in the store as it was (Brett, with the plugin installed again) */
  restore(by: RulesBy, ownerOrBackup: string): Promise<{ owner: string; rows: string[] }>;
  backups(): Promise<Array<Omit<OwnerBackup, 'rows'> & { count: number }>>;
}

export function createOwnerTabs(o: {
  store: RulesStore; db: RulesDb; changer?: RulesChanger;
  /** the installed plugins, as the host knows them now */
  plugins?: () => readonly OwnerPlugin[] | Promise<readonly OwnerPlugin[]>;
  choices?: Readonly<Record<string, readonly string[]>>;
  now?: () => Date;
}): OwnerTabs {
  const { store, db } = o;
  const changer = o.changer ?? store;
  const choices = o.choices ?? {};
  const now = () => (o.now ? o.now() : new Date()).toISOString();
  const backupTable = () => db.table(RULES_OWNER, RULES_BACKUP_TABLE);
  const installed = async (): Promise<readonly OwnerPlugin[] | undefined> => (o.plugins ? await o.plugins() : undefined);
  const down = (e: unknown): RulesError => (e instanceof RulesError ? e : new RulesError('not_available', `the rules backup cannot be reached: ${e instanceof Error ? e.message : String(e)}`));
  const nameOf = (by: RulesBy): string => (str(by?.name) || (by?.person ? 'Brett' : str(by?.owner))).slice(0, 120);
  const backupId = (owner: string): string => owner.replace(/\//g, '--');

  async function readBackups(): Promise<OwnerBackup[]> {
    try {
      const t = backupTable();
      const got = await Promise.all((await t.ids()).map((id) => t.get(id)));
      return got.filter((b): b is OwnerBackup => isObj(b) && typeof b.owner === 'string' && Array.isArray(b.rows));
    } catch (e) { throw down(e); }
  }

  const api: OwnerTabs = {
    frame: RULES_OWNERS_FRAME,

    async tabs() {
      const s = await store.slice({ state: 'any' });
      return { source: s.source, version: s.version, tabs: ownerTabs(s.rules, await installed()), ...(s.reason ? { reason: s.reason } : {}) };
    },

    async tab(id, version) {
      const want = str(id) || bad('name the tab: framework, splitter, pipeline, gates, or plugins/<id>');
      const s = await store.slice(tabQuery(want));
      const plugins = await installed();
      if (!s.rules.length && isPlugin(want)) throw new RulesError('not_found', `${ownerLabel(want, plugins)} has no rules or gates, so it has no tab`);
      const tab = ownerTabs(s.rules, plugins)[0] ?? { id: tabOf(want), label: OWNER_TABS.find((t) => t.id === want)?.label ?? ownerLabel(want, plugins), owners: [...(tabQuery(want).owner as string[])], sections: [], total: 0, installed: isPlugin(want) ? (plugins ? plugins.some((p) => `${PLUGIN_PREFIX}${p.id}` === want) : null) : true };
      const base = { frame: RULES_OWNERS_FRAME, tab, source: s.source, version: s.version, ...(s.reason ? { reason: s.reason } : {}) } as const;
      return version && version === s.version ? { ...base, rules: [], same: true } : { ...base, rules: s.rules };
    },

    async set(by, id, key, value) {
      const row = await store.get(str(id)) ?? (() => { throw new RulesError('not_found', `there is no rule "${String(id)}"`); })();
      return changer.change(by, row.id, valuePatch(row, str(key), value, choices));
    },

    async retire(by, owner) {
      if (!isRuleOwner(owner) || !isPlugin(owner)) bad(`"${String(owner)}" is not a plugin: only a plugin is uninstalled (the framework, the splitter, the pipeline and the gates are part of the framework)`);
      if (by?.person !== true && by?.owner !== owner) throw new RulesError('refused', `only Brett or ${owner} itself takes the rules of ${owner} out`);
      const rows = (await store.slice({ owner, state: 'any' })).rules;
      if (!rows.length) return { owner, backup: '', rows: [] };
      const backup: OwnerBackup = { id: backupId(owner), owner, label: ownerLabel(owner, await installed()), at: now(), by: nameOf(by) || owner, rows };
      // the backup first: the rows leave the store only once they are safe
      try { await backupTable().put(backup.id, backup); } catch (e) { throw down(e); }
      const gone = await store.unregister(by, owner);
      return { owner, backup: backup.id, rows: gone };
    },

    async restore(by, ownerOrBackup) {
      if (by?.person !== true) throw new RulesError('refused', 'only Brett puts a plugin\'s rules back');
      const want = str(ownerOrBackup);
      const backup = (await readBackups()).find((b) => b.id === want || b.owner === want) ?? (() => { throw new RulesError('not_found', `there is no backup of "${want}"`); })();
      const plugins = await installed();
      if (plugins && !plugins.some((p) => `${PLUGIN_PREFIX}${p.id}` === backup.owner)) bad(`${backup.label} is not installed: install it again first, then bring its rules back`);
      const rows = [...backup.rows].sort((a, b) => a.order - b.order);
      const present = (await store.slice({ owner: backup.owner, state: 'any' })).rules;
      const have = new Set(present.map((r) => r.id));
      const input = (r: RuleRow, f: RuleRow | RuleRow['shipped']): RuleInput => ({ id: r.id, kind: f!.kind, title: f!.title, text: f!.text, why: f!.why, appliesTo: f!.appliesTo, state: f!.state, checks: f!.checks, value: f!.value, good: f!.good, bad: f!.bad, fix: f!.fix, from: r.from });
      // its own rows as it registered them (what it registers again now is kept), then his changes on top
      const own = rows.filter((r) => r.source !== 'brett');
      if (own.length) await store.register(by, backup.owner, [...present.filter((r) => r.source === 'owner').map((r) => input(r, r.shipped ?? r)), ...own.filter((r) => !have.has(r.id)).map((r) => input(r, r.shipped ?? r))]);
      for (const r of own) {
        if (have.has(r.id)) continue;
        const patch = Object.fromEntries(r.edited.map((f) => [f, r[f]]));
        if (Object.keys(patch).length) await store.change(by, r.id, patch);
        if (r.ownerMay.length) await store.allow(by, r.id, r.ownerMay);
      }
      for (const r of rows.filter((x) => x.source === 'brett' && !have.has(x.id))) {
        await store.add(by, { ...input(r, r), owner: backup.owner });
        if (r.ownerMay.length) await store.allow(by, r.id, r.ownerMay);
      }
      for (const r of rows) if (!have.has(r.id)) await store.move(by, r.id, r.order);
      try { await backupTable().delete(backup.id); } catch (e) { throw down(e); }
      return { owner: backup.owner, rows: rows.filter((r) => !have.has(r.id)).map((r) => r.id) };
    },

    async backups() {
      return (await readBackups()).map(({ rows, ...b }) => ({ ...b, count: rows.length })).sort((a, b) => (a.at < b.at ? 1 : -1));
    },
  };
  return Object.freeze(api);
}

/* ================================================================== the tabs as commands of the shell */

/**
 * The tabs as `amberx.rules.owner*` commands next to rules-commands@1, so a tab, its settings and a restore are
 * reachable by a tap, voice, REST and MCP. The host adds them with `shell.extend(ownerTabCommands(...))`; a host
 * without them answers `not_available` and nothing breaks.
 */
export function ownerTabCommands(o: { tabs: OwnerTabs; by: () => RulesBy }): ShellCommandSpec[] {
  const guard = (fn: (a: Record<string, unknown>) => unknown | Promise<unknown>) => async (a: Record<string, unknown>) => {
    try { return await fn(a ?? {}); } catch (e) {
      if (e instanceof RulesError) throw new ShellError(e.code === 'not_found' || e.code === 'not_available' ? 'not_available' : 'invalid', e.message);
      throw e;
    }
  };
  const cmd = (id: string, label: string, phrases: string[], fn: (a: Record<string, unknown>) => unknown | Promise<unknown>): ShellCommandSpec =>
    ({ id: `rules.${id}`, label: `Rules store: ${label}`, phrases, group: 'Rules store', run: guard(fn) });
  /** a tab as it is said: "splitter", "gates", "the notes plugin" */
  const tabArg = (a: Record<string, unknown>): string => {
    const said = (str(a.tab) || str(a.owner) || str(a.words)).toLowerCase().replace(/^the\s+/, '').replace(/\s+(tab|plugin)$/, '').trim();
    if (!said) bad('name the tab: framework, splitter, pipeline, gates, or a plugin');
    const fixed = OWNER_TABS.find((t) => t.id === said || t.label.toLowerCase() === said || t.owners.includes(said));
    return fixed ? fixed.id : said.startsWith(PLUGIN_PREFIX) ? said : `${PLUGIN_PREFIX}${said.replace(/\s+/g, '-')}`;
  };
  return [
    cmd('owners', 'the tabs, one per owner', ['rules tabs', 'rule owners'], async () => o.tabs.tabs()),
    cmd('owner', 'one owner\'s tab', ['rules tab *', 'show the * rules'], async (a) => o.tabs.tab(tabArg(a), str(a.version) || undefined)),
    cmd('owner.set', 'change one setting of a rule or gate', ['set rule setting *'], async (a) => ({ rule: await o.tabs.set(o.by(), str(a.id), str(a.key), a.value) })),
    cmd('owner.retire', 'take an uninstalled plugin\'s rules out, to a backup', ['retire the * rules'], async (a) => o.tabs.retire(o.by(), tabArg(a))),
    cmd('owner.restore', 'bring a plugin\'s rules back from its backup', ['restore the * rules'], async (a) => o.tabs.restore(o.by(), str(a.backup) || tabArg(a))),
    cmd('owner.backups', 'the rules that can be brought back', ['rules backups'], async () => ({ backups: await o.tabs.backups() })),
  ];
}
