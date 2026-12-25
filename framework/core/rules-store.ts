/**
 * rules-store@1: one store for every rule and every gate, in axHub's Postgres, owned by the framework.
 *
 * Brett, Dec 24 2026: "every rule and every gate lives in one store, and the store is part of the framework itself,
 * not a plugin." Framework rules, the splitter's rules, the pipeline's limits, the sandbox and merge gates, and any
 * rule or gate a plugin defines are rows of one table. The Rules screen is only a screen on top of it.
 *
 *   one row = id, owner (framework, splitter, pipeline, sandbox-gate, merge-gate, or a plugin: plugins/<id>),
 *             kind (rule | gate), title, text, why, good and bad (an example that keeps it and one that breaks
 *             it), fix (how to fix a build that broke it), appliesTo (all, ui = screens, app, plugin, server, data, or one
 *             named app), state (on | watch | off), order, checks, value (what a gate reads: numbers, lists),
 *             changedBy, changedAt
 *             and what keeps the defaults honest: source (default = the framework ships it, owner = its owner
 *             registered it, brett = he added it), edited (the fields he changed), shipped (the default as shipped,
 *             so the difference can be shown), ownerMay (the fields he lets the owner change)
 *
 * Where it lives: the database layer that is there today, amberx-db@1, with the framework as owner
 * (`framework/rules`, table `rules`: one row per rule in that owner's own schema). Nothing here opens a connection
 * or holds a credential; the host on axHub's side hands in `db`. Build 1's walled sections move these rows later
 * without a change here: only `RULES_OWNER` names where they are.
 *
 * Reading goes through one door (rules-api.ts): a reader asks for its slice by owner and by what it applies to, and
 * gets the list with its version. `slice()` never answers no rules: when the database cannot be reached, or nothing
 * was ever saved, the shipped defaults are in force (`source: 'defaults'`, with why).
 *
 * Changing: only Brett changes a row (`by.person`). An owner registers its own rows (`register`, through the plugin
 * contract) and changes one only in the fields Brett allowed (`allow`). A plugin that is uninstalled takes its rows
 * with it (`unregister`).
 *
 * Defaults: the framework ships its defaults (framework/schemas/framework-rules.json → `rulesDefaults`). `seed()`
 * brings in what is new and lets a row follow its default in every field Brett has not changed; a field he changed
 * keeps his value when the default changes, and `differences()` shows him the two side by side. A default he
 * removed stays removed until he restores it.
 *
 * Pure: no DOM, no React, no Node. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import type { DbSettings, DbTable } from './amberx-db';

export const RULES_FRAME = 'rules-store@1';
/** The amberx-db owner the rows live under: the framework itself. */
export const RULES_OWNER = 'framework/rules';
export const RULES_TABLE = 'rules';
export const RULE_KINDS = Object.freeze(['rule', 'gate'] as const);
export const RULE_STATES = Object.freeze(['on', 'watch', 'off'] as const);
export const RULE_SOURCES = Object.freeze(['default', 'owner', 'brett'] as const);
/** The owners that are not plugins; a plugin's owner is `plugins/<id>`. */
export const RULE_OWNERS = Object.freeze(['framework', 'splitter', 'pipeline', 'sandbox-gate', 'merge-gate'] as const);
/** What a row's default is made of, and what a change can touch. */
export const RULE_FIELDS = Object.freeze(['kind', 'title', 'text', 'why', 'appliesTo', 'state', 'checks', 'value', 'good', 'bad', 'fix'] as const);
export const RULES_SHIPPED_AT = '2026-12-17T00:00:00.000Z';
export const RULES_CODES = Object.freeze(['invalid', 'refused', 'not_found', 'not_available'] as const);
const ALL = 'all';

export type RuleKind = (typeof RULE_KINDS)[number];
export type RuleState = (typeof RULE_STATES)[number];
export type RuleSource = (typeof RULE_SOURCES)[number];
export type RuleField = (typeof RULE_FIELDS)[number];
export type RulesCode = (typeof RULES_CODES)[number];
type Json = unknown;

/** The default of a row as shipped (or as its owner registered it). */
export interface RuleShipped { kind: RuleKind; title: string; text: string; why: string; appliesTo: string[]; state: RuleState; checks: string[]; value: Json; good: string; bad: string; fix: string }

export interface RuleRow extends RuleShipped {
  id: string;
  owner: string;
  /** 1 = first in its owner's list */
  order: number;
  /** data a check reads that is not a setting (a framework rule's `early`, `sharedFiles`); never edited here */
  extra: Json;
  source: RuleSource;
  edited: RuleField[];
  shipped: RuleShipped | null;
  ownerMay: RuleField[];
  changedBy: string;
  changedAt: string;
  /** where the row was held before the store */
  from: string;
}

export interface RulesQuery { owner?: string | string[]; kind?: string | string[]; appliesTo?: string | string[]; state?: string | string[] }
export interface RulesSlice { frame: typeof RULES_FRAME; source: 'store' | 'defaults'; version: string; rules: RuleRow[]; reason?: string }
/** Who asks: Brett himself (`person`), or an owner's own code (`owner`). `name` is what is written as changedBy. */
export interface RulesBy { name: string; person?: boolean; owner?: string }
export interface RuleDifference { id: string; owner: string; title: string; field: RuleField; yours: Json; shipped: Json }
export interface RuleInput { id: string; owner?: string; kind?: string; title: string; text: string; why?: string; appliesTo?: string[] | string; state?: string; checks?: string[]; value?: Json; good?: string; bad?: string; fix?: string; order?: number; from?: string }
/** A row of the old console's table build_studio_rules. */
export interface OldRule { id: string; title: string; text: string; why?: string; appliesTo?: string[]; on?: boolean; checks?: string[]; source?: string; updatedBy?: string; updatedAt?: string }
export interface BroughtOver { added: string[]; same: string[]; different: Array<{ id: string; field: string; old: Json; store: Json }>; missing: string[] }

/** The part of amberx-db@1 the store needs. */
export interface RulesDb { table(owner: string, table: string): DbTable; settings(owner: string): DbSettings }

export class RulesError extends Error {
  code: RulesCode;
  constructor(code: RulesCode, message: string) { super(message); this.name = 'RulesError'; this.code = code; }
}

/* ================================================================== pure: rows, defaults, slices, versions */

const ID_RE = /^[a-z][a-z0-9-]{1,63}$/;
const SCOPE_RE = /^[a-z][a-z0-9-]{0,30}$/;
const PLUGIN_OWNER_RE = /^plugins\/[a-z0-9][a-z0-9-]{0,62}$/;
const RULE_KEYS = new Set(['id', 'title', 'text', 'on', 'appliesTo', 'checks', 'why', 'good', 'bad', 'fix']);
const TITLE_MAX = 200;
const TEXT_MAX = 20000;

const bad = (message: string): never => { throw new RulesError('invalid', message); };
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const listOf = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === 'string' && v ? v.split(',') : []).map((x) => String(x).trim()).filter(Boolean);
/** A default as it is kept. A row saved before a rule had its examples and its fix reads as one with none. */
const snapOf = (r: RuleShipped): RuleShipped => canon({ kind: r.kind, title: r.title, text: r.text, why: r.why, appliesTo: r.appliesTo, state: r.state, checks: r.checks, value: r.value ?? null, good: r.good ?? '', bad: r.bad ?? '', fix: r.fix ?? '' }) as RuleShipped;

/** Is this an owner a row may have: one of the framework's own, or a plugin (`plugins/<id>`). */
export const isRuleOwner = (owner: unknown): owner is string => typeof owner === 'string' && ((RULE_OWNERS as readonly string[]).includes(owner) || PLUGIN_OWNER_RE.test(owner));

/** A clean scope list: well-formed slugs, no repeats; `all` alone when it is named or nothing is. */
export function scopesOf(v: unknown): string[] {
  const out: string[] = [];
  for (const s of listOf(v).map((x) => x.toLowerCase())) if (SCOPE_RE.test(s) && !out.includes(s)) out.push(s);
  return out.includes(ALL) || !out.length ? [ALL] : out;
}

function fieldOf(f: RuleField, v: unknown): unknown {
  switch (f) {
    case 'kind': return (RULE_KINDS as readonly unknown[]).includes(v) ? v : bad(`kind is one of: ${RULE_KINDS.join(', ')}`);
    case 'state': return (RULE_STATES as readonly unknown[]).includes(v) ? v : bad(`state is one of: ${RULE_STATES.join(', ')}`);
    case 'title': return typeof v === 'string' && v.trim() && v.length <= TITLE_MAX ? v.trim() : bad(`a rule has a title (at most ${TITLE_MAX} characters)`);
    case 'text': return typeof v === 'string' && v.trim() && v.length <= TEXT_MAX ? v : bad('a rule has a text: what a build must do');
    case 'why': return typeof v === 'string' && v.length <= TEXT_MAX ? v : bad('why is text');
    case 'good': case 'bad': case 'fix': return typeof v === 'string' && v.length <= TEXT_MAX ? v : bad(f === 'fix' ? 'how to fix it is text' : `a ${f} example is text`);
    case 'appliesTo': {
      const raw = listOf(v).map((x) => x.toLowerCase());
      if (raw.some((s) => !SCOPE_RE.test(s))) bad('applies to is a list of short lower case names (all, ui, app, plugin, server, data, or one named app)');
      return scopesOf(raw);
    }
    case 'checks': return Array.isArray(v) && v.every((c) => typeof c === 'string' && c) ? [...new Set(v as string[])] : bad('checks is a list of check ids');
    default: {
      if (v === undefined || v === null) return null;
      let text: string | undefined;
      try { text = JSON.stringify(v); } catch { text = undefined; }
      return text === undefined ? bad('value is not data that can be saved') : canon(JSON.parse(text));
    }
  }
}

/**
 * The shipped defaults as store rows, in order: the framework's own list first (`store.order`), then every other
 * owner's rows as the file lists them. `store.edits` (fields of a shipped rule Brett had changed when the old table
 * was brought over) are applied: his value, `edited`, and the default kept in `shipped`. The same rows as
 * framework-rules.mjs `storeDefaults` (rules-store.test.ts holds the two together).
 */
export function rulesDefaults(doc: unknown): RuleRow[] {
  const d = isObj(doc) ? doc : {};
  const st = isObj(d.store) ? d.store : {};
  const rows: RuleRow[] = [];
  const base = { value: null, extra: null, source: 'default' as const, edited: [], shipped: null, ownerMay: [], order: 0 };
  for (const r of (Array.isArray(d.rules) ? d.rules : []) as Array<Record<string, unknown>>) {
    const extra = Object.fromEntries(Object.entries(r).filter(([k]) => !RULE_KEYS.has(k)));
    rows.push({ ...base, id: String(r.id), owner: 'framework', kind: 'rule', title: String(r.title), text: String(r.text), why: String(r.why ?? ''), good: String(r.good ?? ''), bad: String(r.bad ?? ''), fix: String(r.fix ?? ''), appliesTo: [...(r.appliesTo as string[])],
      state: r.on === false ? 'off' : 'on', checks: [...((r.checks as string[]) ?? [])], extra: Object.keys(extra).length ? canon(extra) : null, changedBy: 'framework', changedAt: RULES_SHIPPED_AT,
      from: 'framework/schemas/framework-rules.json' });
  }
  for (const r of (Array.isArray(st.rows) ? st.rows : []) as Array<Record<string, unknown>>)
    rows.push({ ...base, id: String(r.id), owner: String(r.owner), kind: r.kind as RuleKind, title: String(r.title), text: String(r.text), why: String(r.why ?? ''), good: String(r.good ?? ''), bad: String(r.bad ?? ''), fix: String(r.fix ?? ''), appliesTo: [...(r.appliesTo as string[])],
      state: r.state as RuleState, checks: [...((r.checks as string[]) ?? [])], value: r.value === undefined ? null : canon(r.value), changedBy: String(r.by || 'framework'),
      changedAt: String(r.at || RULES_SHIPPED_AT), from: String(r.from ?? '') });
  const edits = isObj(st.edits) ? st.edits : {};
  for (const r of rows) {
    r.shipped = snapOf(r);
    const e = edits[r.id];
    if (!isObj(e)) continue;
    r.edited = RULE_FIELDS.filter((f) => f in e);
    for (const f of r.edited) (r as unknown as Record<string, unknown>)[f] = canon(e[f]);
    r.changedBy = String(e.by || r.changedBy); r.changedAt = String(e.at || r.changedAt);
  }
  const owners: string[] = [];
  for (const r of rows) if (!owners.includes(r.owner)) owners.push(r.owner);
  const at = new Map((Array.isArray(st.order) ? st.order : []).map((id, i) => [String(id), i]));
  const out: RuleRow[] = [];
  for (const o of owners) {
    const mine = rows.filter((r) => r.owner === o);
    if (o === 'framework') mine.sort((a, b) => (at.get(a.id) ?? 1e9) - (at.get(b.id) ?? 1e9));
    mine.forEach((r, i) => out.push(rowOf({ ...r, order: i + 1 })));
  }
  return out;
}

/** A row with its fields in the one order every reader sees. */
function rowOf(r: RuleRow): RuleRow {
  return { id: r.id, owner: r.owner, kind: r.kind, title: r.title, text: r.text, why: r.why, appliesTo: r.appliesTo, state: r.state, order: r.order, checks: r.checks, value: r.value ?? null,
    good: r.good ?? '', bad: r.bad ?? '', fix: r.fix ?? '',
    extra: r.extra ?? null, source: r.source, edited: r.edited, shipped: r.shipped ? snapOf(r.shipped) : null, ownerMay: r.ownerMay, changedBy: r.changedBy, changedAt: r.changedAt, from: r.from };
}

const ownerRank = (o: string): number => { const i = (RULE_OWNERS as readonly string[]).indexOf(o); return i < 0 ? 99 : i; };
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * One reader's slice: the rows of its owner(s) and kind(s) that apply to what it builds (`all` rows always do), in
 * order. `state` defaults to what is in force or watched (on, watch); `any` = every row, off ones too.
 */
export function sliceRules(rows: readonly RuleRow[], q: RulesQuery = {}): RuleRow[] {
  const owners = listOf(q.owner); const kinds = listOf(q.kind);
  const want = listOf(q.appliesTo).map((s) => s.toLowerCase()).filter((s) => s !== ALL);
  const st = listOf(q.state); const states: readonly string[] = !st.length ? ['on', 'watch'] : st.includes('any') ? RULE_STATES : st;
  return rows
    .filter((r) => (!owners.length || owners.includes(r.owner)) && (!kinds.length || kinds.includes(r.kind)) && states.includes(r.state)
      && (!want.length || r.appliesTo.includes(ALL) || r.appliesTo.some((s) => want.includes(s))))
    .sort((a, b) => ownerRank(a.owner) - ownerRank(b.owner) || cmp(a.owner, b.owner) || a.order - b.order || cmp(a.id, b.id));
}

/** The version of a list of rows: changes when any row a reader acts on changes. */
export function rulesVersion(rows: readonly RuleRow[]): string {
  const text = JSON.stringify(rows.map((r) => canon([r.id, r.owner, r.kind, r.title, r.text, r.why, r.appliesTo, r.state, r.order, r.checks, r.value ?? null, r.extra ?? null, r.good ?? '', r.bad ?? '', r.fix ?? ''])));
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${rows.length}-${(h >>> 0).toString(16).padStart(8, '0')}`;
}

/** The slice the shipped defaults answer: what is in force when the store cannot be reached. */
export function defaultSlice(defaults: readonly RuleRow[], q: RulesQuery = {}, reason = ''): RulesSlice {
  const rules = sliceRules(defaults, q);
  return { frame: RULES_FRAME, source: 'defaults', version: `d${rulesVersion(rules)}`, rules, ...(reason ? { reason } : {}) };
}

/** The rules as numbered text, as a build's brief carries them (only what the slice holds, in its order). */
export function rulesBrief(rules: readonly RuleRow[], head = 'Rules every build follows (the framework\'s rules store; only rules that are on):'): string {
  const on = rules.filter((r) => r.state === 'on');
  return on.length ? [head, ...on.map((r, i) => `${i + 1}. ${r.title}: ${r.text}`)].join('\n') : '';
}

/** The old table's rows against the store's: same ids, order, text and on / off. Pure. */
export function compareOldRules(old: readonly OldRule[], rows: readonly RuleRow[]): BroughtOver {
  const mine = sliceRules(rows, { owner: 'framework', kind: 'rule', state: 'any' });
  const by = new Map(mine.map((r, i) => [r.id, { r, n: i + 1 }]));
  const out: BroughtOver = { added: [], same: [], different: [], missing: [] };
  old.forEach((o, i) => {
    const hit = by.get(o.id);
    if (!hit) { out.missing.push(o.id); return; }
    const pairs: Array<[string, unknown, unknown]> = [['order', i + 1, hit.n], ['title', o.title, hit.r.title], ['text', o.text, hit.r.text], ['why', o.why ?? '', hit.r.why],
      ['state', o.on === false ? 'off' : 'on', hit.r.state], ['appliesTo', scopesOf(o.appliesTo), hit.r.appliesTo], ['checks', o.checks ?? [], hit.r.checks]];
    const diff = pairs.filter(([, a, b]) => !same(a, b));
    if (!diff.length) out.same.push(o.id);
    for (const [field, a, b] of diff) out.different.push({ id: o.id, field, old: a, store: b });
  });
  return out;
}

/* ================================================================== the store */

export interface RulesStore {
  readonly frame: typeof RULES_FRAME;
  /** a reader's slice with its version; the shipped defaults when the database cannot be reached or holds nothing */
  slice(q?: RulesQuery): Promise<RulesSlice>;
  get(id: string): Promise<RuleRow | null>;
  /** bring the shipped defaults in: new ones added, unchanged fields follow, his changes kept (safe to run again) */
  seed(): Promise<{ added: string[]; updated: string[]; kept: RuleDifference[] }>;
  /** every field Brett changed on a row that has a default, with the default next to it */
  differences(): Promise<RuleDifference[]>;
  add(by: RulesBy, rule: RuleInput): Promise<RuleRow>;
  change(by: RulesBy, id: string, patch: Partial<Record<RuleField, unknown>>): Promise<RuleRow>;
  /** put fields (all of them when none is named) back on the default */
  reset(by: RulesBy, id: string, fields?: readonly string[]): Promise<RuleRow>;
  remove(by: RulesBy, id: string): Promise<void>;
  /** bring a removed default back */
  restore(by: RulesBy, id: string): Promise<RuleRow>;
  /** move a row to a place in its owner's list (1 = first) */
  move(by: RulesBy, id: string, to: number): Promise<RuleRow[]>;
  /** Brett says which fields of a row its owner may change by itself (none = only him) */
  allow(by: RulesBy, id: string, fields: readonly string[]): Promise<RuleRow>;
  /** an owner's own rules and gates, through the plugin contract: these are its defaults from now on */
  register(by: RulesBy, owner: string, rules: readonly RuleInput[]): Promise<{ added: string[]; updated: string[]; removed: string[] }>;
  /** everything an owner registered goes (a plugin that is uninstalled leaves nothing behind) */
  unregister(by: RulesBy, owner: string): Promise<string[]>;
  /** the old console's table, read once: rows the store lacks are added as his own, the rest are compared */
  bringOver(by: RulesBy, old: readonly OldRule[], from: string): Promise<BroughtOver>;
}

interface Loaded { rows: Map<string, RuleRow>; rev: number; removed: string[]; at: number }

export function createRulesStore(o: { db: RulesDb; defaults: readonly RuleRow[]; now?: () => Date; cacheMs?: number }): RulesStore {
  const { db } = o;
  const defaults = o.defaults.map(rowOf);
  const defaultOf = new Map(defaults.map((r) => [r.id, r]));
  const now = () => (o.now ? o.now() : new Date()).toISOString();
  const cacheMs = o.cacheMs ?? 2000;
  const table = () => db.table(RULES_OWNER, RULES_TABLE);
  const meta = () => db.settings(RULES_OWNER);
  let cache: Loaded | null = null;

  const down = (e: unknown): RulesError => (e instanceof RulesError ? e : new RulesError('not_available', `the rules store cannot be reached: ${e instanceof Error ? e.message : String(e)}`));
  const refuse = (message: string): never => { throw new RulesError('refused', message); };
  const brett = (by: RulesBy, what: string): void => { if (!by || by.person !== true) refuse(`only Brett ${what}`); };
  const nameOf = (by: RulesBy): string => (typeof by?.name === 'string' && by.name.trim() ? by.name.trim().slice(0, 120) : by?.person ? 'Brett' : String(by?.owner ?? ''));

  /** what the table holds now (asked again when another process changed it) */
  async function load(fresh = false): Promise<Loaded> {
    try {
      const t = Date.now();
      if (cache && !fresh && t - cache.at < cacheMs) return cache;
      const rev = Number(await meta().get('rev', 0)) || 0;
      if (cache && cache.rev === rev) { cache.at = t; return cache; }
      const removed = listOf(await meta().get('removed', []));
      const ids = await table().ids();
      const got = await Promise.all(ids.map((id) => table().get(id)));
      const rows = new Map<string, RuleRow>();
      for (const r of got) if (isObj(r) && typeof r.id === 'string') rows.set(r.id, rowOf(r as unknown as RuleRow));
      cache = { rows, rev, removed, at: t };
      return cache;
    } catch (e) { throw down(e); }
  }
  /** save rows (null = delete), then say the store changed */
  async function save(l: Loaded, changes: Array<[string, RuleRow | null]>, removed?: string[]): Promise<void> {
    if (!changes.length && !removed) return;
    try {
      for (const [id, r] of changes) {
        if (r) { await table().put(id, rowOf(r)); l.rows.set(id, rowOf(r)); } else { await table().delete(id); l.rows.delete(id); }
      }
      if (removed) { await meta().set('removed', removed); l.removed = removed; }
      l.rev += 1;
      await meta().set('rev', l.rev);
      l.at = Date.now();
    } catch (e) { cache = null; throw down(e); }
  }
  const need = (l: Loaded, id: string): RuleRow => l.rows.get(String(id)) ?? (() => { throw new RulesError('not_found', `there is no rule "${String(id)}"`); })();
  const ofOwner = (l: Loaded, owner: string): RuleRow[] => [...l.rows.values()].filter((r) => r.owner === owner).sort((a, b) => a.order - b.order || cmp(a.id, b.id));
  const fieldsOf = (fields: readonly string[] | undefined): RuleField[] => {
    const f = listOf(fields ?? []);
    const unknown = f.filter((x) => !(RULE_FIELDS as readonly string[]).includes(x));
    if (unknown.length) bad(`"${unknown[0]}" is not a field of a rule (${RULE_FIELDS.join(', ')})`);
    return RULE_FIELDS.filter((x) => f.includes(x));
  };
  const set = (r: RuleRow, f: RuleField, v: unknown): void => { (r as unknown as Record<string, unknown>)[f] = v; };

  /** a new row from what was handed in, every field checked */
  function made(input: RuleInput, owner: string, source: RuleSource, by: string, order: number): RuleRow {
    if (!isObj(input)) bad('a rule is an object');
    if (typeof input.id !== 'string' || !ID_RE.test(input.id)) bad(`"${String(input.id)}" is not a rule id (a short lower case name with dashes)`);
    const r = { id: input.id, owner, order, extra: null, source, edited: [], shipped: null, ownerMay: [], changedBy: by, changedAt: now(), from: typeof input.from === 'string' ? input.from.slice(0, 400) : '' } as unknown as RuleRow;
    const src: Record<RuleField, unknown> = { kind: input.kind ?? 'rule', title: input.title, text: input.text, why: input.why ?? '', appliesTo: input.appliesTo ?? [ALL], state: input.state ?? 'on', checks: input.checks ?? [], value: input.value, good: input.good ?? '', bad: input.bad ?? '', fix: input.fix ?? '' };
    for (const f of RULE_FIELDS) set(r, f, fieldOf(f, src[f]));
    if (source !== 'brett') r.shipped = snapOf(r);
    return rowOf(r);
  }

  /** a row follows its default in every field nobody changed; a changed field whose default moved is reported */
  function follow(cur: RuleRow, d: RuleShipped, extra: unknown, kept: RuleDifference[]): RuleRow | null {
    const next = { ...cur, edited: [...cur.edited] };
    const shipped = snapOf(d);
    for (const f of RULE_FIELDS) {
      if (!next.edited.includes(f)) set(next, f, shipped[f]);
      else if (same(next[f], shipped[f])) next.edited = next.edited.filter((x) => x !== f);
      else if (!cur.shipped || !same(cur.shipped[f], shipped[f])) kept.push({ id: cur.id, owner: cur.owner, title: next.title, field: f, yours: next[f], shipped: shipped[f] });
    }
    next.shipped = shipped;
    next.extra = extra ?? null;
    return same(rowOf(next), rowOf(cur)) ? null : rowOf(next);
  }

  const store: RulesStore = {
    frame: RULES_FRAME,

    async slice(q = {}) {
      let l: Loaded;
      try { l = await load(); } catch (e) { return defaultSlice(defaults, q, (e as Error).message); }
      if (!l.rows.size && !l.rev) return defaultSlice(defaults, q, 'the rules store holds nothing yet');
      const rules = sliceRules([...l.rows.values()], q);
      return { frame: RULES_FRAME, source: 'store', version: `v${l.rev}.${rulesVersion(rules)}`, rules };
    },

    async get(id) { return (await load()).rows.get(String(id)) ?? null; },

    async seed() {
      const l = await load(true);
      const out = { added: [] as string[], updated: [] as string[], kept: [] as RuleDifference[] };
      const changes: Array<[string, RuleRow | null]> = [];
      for (const d of defaults) {
        const cur = l.rows.get(d.id);
        if (!cur) {
          if (l.removed.includes(d.id)) continue;
          changes.push([d.id, d]); out.added.push(d.id);
        } else if (cur.source === 'default' || (cur.source === 'brett' && cur.owner === d.owner)) {
          // a row he had made himself that the framework now ships: his text stays, as changes to the default
          const base = cur.source === 'default' ? cur : { ...cur, source: 'default' as const, edited: RULE_FIELDS.filter((f) => !same(cur[f], (d.shipped ?? d)[f])) };
          const next = follow(base, d.shipped ?? d, d.extra, out.kept) ?? (base === cur ? null : rowOf(base));
          if (next) { changes.push([d.id, next]); out.updated.push(d.id); }
        }
      }
      await save(l, changes);
      return out;
    },

    async differences() {
      const l = await load();
      const out: RuleDifference[] = [];
      for (const r of sliceRules([...l.rows.values()], { state: 'any' })) {
        if (!r.shipped) continue;
        for (const f of r.edited) if (!same(r[f], r.shipped[f])) out.push({ id: r.id, owner: r.owner, title: r.title, field: f, yours: r[f], shipped: r.shipped[f] });
      }
      return out;
    },

    async add(by, rule) {
      brett(by, 'adds a rule; an owner registers its own');
      const owner = rule?.owner ?? 'framework';
      if (!isRuleOwner(owner)) bad(`"${String(owner)}" is not an owner (${RULE_OWNERS.join(', ')}, or plugins/<id>)`);
      const l = await load(true);
      if (l.rows.has(rule?.id)) bad(`there is already a rule "${rule.id}"`);
      const mine = ofOwner(l, owner);
      const r = made(rule, owner, 'brett', nameOf(by), mine.length + 1);
      await save(l, [[r.id, r]], l.removed.includes(r.id) ? l.removed.filter((x) => x !== r.id) : undefined);
      return Number.isInteger(rule.order) ? (await store.move(by, r.id, rule.order as number)).find((x) => x.id === r.id)! : r;
    },

    async change(by, id, patch) {
      if (!isObj(patch)) bad('a change names the fields and their new values');
      const fields = fieldsOf(Object.keys(patch));
      if (!fields.length) bad('a change names at least one field');
      const l = await load(true);
      const cur = need(l, id);
      if (by?.person !== true) {
        if (!by?.owner || by.owner !== cur.owner) refuse('only Brett changes a rule');
        const not = fields.filter((f) => !cur.ownerMay.includes(f));
        if (not.length) refuse(`only Brett changes ${not.join(', ')} of "${cur.title}"; its owner may change ${cur.ownerMay.length ? cur.ownerMay.join(', ') : 'nothing'}`);
      }
      const next = { ...cur, edited: [...cur.edited], changedBy: nameOf(by), changedAt: now() };
      for (const f of fields) {
        set(next, f, fieldOf(f, patch[f]));
        if (next.shipped) next.edited = same(next[f], next.shipped[f]) ? next.edited.filter((x) => x !== f) : [...new Set([...next.edited, f])];
      }
      next.edited = RULE_FIELDS.filter((f) => next.edited.includes(f));
      if (same(rowOf({ ...next, changedBy: cur.changedBy, changedAt: cur.changedAt }), cur)) return cur;
      await save(l, [[cur.id, rowOf(next)]]);
      return rowOf(next);
    },

    async reset(by, id, fields) {
      brett(by, 'puts a rule back on its default');
      const l = await load(true);
      const cur = need(l, id);
      if (!cur.shipped) bad(`"${cur.title}" has no default: Brett made it`);
      const which = fields && fields.length ? fieldsOf(fields) : [...RULE_FIELDS];
      const next = { ...cur, edited: cur.edited.filter((f) => !which.includes(f)), changedBy: nameOf(by), changedAt: now() };
      for (const f of which) set(next, f, cur.shipped![f]);
      await save(l, [[cur.id, rowOf(next)]]);
      return rowOf(next);
    },

    async remove(by, id) {
      brett(by, 'removes a rule');
      const l = await load(true);
      const cur = need(l, id);
      await save(l, [[cur.id, null]], defaultOf.has(cur.id) && !l.removed.includes(cur.id) ? [...l.removed, cur.id] : undefined);
    },

    async restore(by, id) {
      brett(by, 'brings a rule back');
      const d = defaultOf.get(String(id)) ?? (() => { throw new RulesError('not_found', `no default is called "${String(id)}"`); })();
      const l = await load(true);
      const cur = l.rows.get(d.id);
      if (cur) return cur;
      await save(l, [[d.id, d]], l.removed.filter((x) => x !== d.id));
      return d;
    },

    async move(by, id, to) {
      brett(by, 'changes the order');
      if (!Number.isInteger(to) || to < 1) bad('a place in the list is 1, 2, 3…');
      const l = await load(true);
      const cur = need(l, id);
      const list = ofOwner(l, cur.owner).filter((r) => r.id !== cur.id);
      list.splice(Math.min(to, list.length + 1) - 1, 0, cur);
      const changes: Array<[string, RuleRow | null]> = [];
      list.forEach((r, i) => { if (r.order !== i + 1) changes.push([r.id, { ...r, order: i + 1 }]); });
      await save(l, changes);
      return ofOwner(l, cur.owner);
    },

    async allow(by, id, fields) {
      brett(by, 'says what an owner may change');
      const l = await load(true);
      const cur = need(l, id);
      const next = { ...cur, ownerMay: fieldsOf(fields) };
      if (!same(next.ownerMay, cur.ownerMay)) await save(l, [[cur.id, next]]);
      return next;
    },

    async register(by, owner, rules) {
      if (!isRuleOwner(owner) || owner === 'framework') bad(`"${String(owner)}" cannot register rules: an owner is ${RULE_OWNERS.slice(1).join(', ')} or plugins/<id>`);
      if (by?.person !== true && by?.owner !== owner) refuse(`only ${owner} registers the rules of ${owner}`);
      if (!Array.isArray(rules)) bad('rules is a list');
      const l = await load(true);
      const out = { added: [] as string[], updated: [] as string[], removed: [] as string[] };
      const changes: Array<[string, RuleRow | null]> = [];
      const seen = new Set<string>();
      rules.forEach((input, i) => {
        const d = made({ ...input, owner }, owner, 'owner', nameOf(by) || owner, i + 1);
        if (seen.has(d.id)) bad(`"${d.id}" is named twice`);
        seen.add(d.id);
        const cur = l.rows.get(d.id);
        if (cur && cur.owner !== owner) refuse(`"${d.id}" is a rule of ${cur.owner}`);
        if (!cur) { changes.push([d.id, d]); out.added.push(d.id); return; }
        const next = follow(cur, d, null, []);
        if (next) { changes.push([d.id, next]); out.updated.push(d.id); }
      });
      // what the owner no longer registers goes, unless Brett made it
      for (const r of ofOwner(l, owner)) if (r.source === 'owner' && !seen.has(r.id)) { changes.push([r.id, null]); out.removed.push(r.id); }
      await save(l, changes);
      return out;
    },

    async unregister(by, owner) {
      if (!isRuleOwner(owner) || owner === 'framework') bad(`"${String(owner)}" has nothing registered to remove`);
      if (by?.person !== true && by?.owner !== owner) refuse(`only ${owner} removes the rules of ${owner}`);
      const l = await load(true);
      const gone = ofOwner(l, owner).map((r) => r.id);
      await save(l, gone.map((id) => [id, null]));
      return gone;
    },

    async bringOver(by, old, from) {
      brett(by, 'brings the old rules over');
      if (!Array.isArray(old)) bad('the old rules are a list');
      const l = await load(true);
      const added: string[] = [];
      const changes: Array<[string, RuleRow | null]> = [];
      let n = ofOwner(l, 'framework').length;
      for (const o of old) {
        if (!isObj(o) || l.rows.has(String(o.id))) continue;
        const r = made({ id: o.id, title: o.title, text: o.text, why: o.why ?? '', appliesTo: scopesOf(o.appliesTo), state: o.on === false ? 'off' : 'on', checks: o.checks ?? [], from }, 'framework', 'brett', o.updatedBy || nameOf(by), ++n);
        changes.push([r.id, o.updatedAt ? { ...r, changedAt: o.updatedAt } : r]);
        added.push(r.id);
      }
      await save(l, changes);
      // the old order is the order: rows it does not know stay after
      if (added.length) {
        const at = new Map(old.map((x, i) => [x.id, i]));
        const list = ofOwner(l, 'framework').sort((a, b) => (at.get(a.id) ?? 1e9) - (at.get(b.id) ?? 1e9) || a.order - b.order);
        const moved: Array<[string, RuleRow | null]> = [];
        list.forEach((r, i) => { if (r.order !== i + 1) moved.push([r.id, { ...r, order: i + 1 }]); });
        await save(l, moved);
      }
      return { ...compareOldRules(old, [...l.rows.values()]), added };
    },
  };
  return Object.freeze(store);
}
