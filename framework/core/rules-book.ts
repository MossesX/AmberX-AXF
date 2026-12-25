/**
 * rules-book@1: what is kept about the rules besides the rules themselves, and everything that can be done with one.
 *
 * The rules store (rules-store@1) holds the rows. The book stands on it and keeps, in the same place (amberx-db@1,
 * the framework as owner, `framework/rules`), what a screen of the rules needs and no row can say:
 *
 *   history    every change of every rule: who, when, how it was and how it is. From it: the versions of a rule,
 *              two of them side by side with the differences marked, going back to one, and undo of the last change
 *              (a removed rule comes back whole)
 *   results    which builds passed, broke or would have broken each rule (a rule on Watch stops nothing: its result
 *              is "would have broken"); told by whatever ran the check
 *   proposals  a build may propose a rule or a change to one; it waits for Brett's yes and changes nothing until then
 *   plans      the parked plans as they were last told, so a plan that goes against a rule can be named
 *
 * And, pure: finding and counting (search, filters, the counts each filter would leave, the one line that says how
 * things stand), warnings (two rules that say the same or the opposite, a parked plan that goes against a rule, what
 * switching a rule off stops protecting), and import / export with a look at what would change first.
 *
 * Every change goes through the store, so the store's own law holds here too: only Brett changes a row; an owner
 * only what he allowed. The book never opens a connection and holds no credential: the host hands in `db`.
 *
 * Pure: no DOM, no React, no Node. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import {
  RULES_OWNER, RULE_FIELDS, RULE_STATES, RulesError, isRuleOwner, scopesOf, sliceRules,
  type RuleField, type RuleInput, type RuleRow, type RuleState, type RulesBy, type RulesDb, type RulesStore,
} from './rules-store';

export const BOOK_FRAME = 'rules-book@1';
export const EXPORT_FRAME = 'rules-export@1';
export const BOOK_TABLES = Object.freeze({ history: 'history', results: 'results', proposals: 'proposals', plans: 'plans' } as const);
export const RULE_RESULTS = Object.freeze(['passed', 'broke', 'would-break'] as const);
export const PROPOSAL_KINDS = Object.freeze(['add', 'change', 'remove'] as const);
export const PROPOSAL_STATES = Object.freeze(['waiting', 'accepted', 'declined'] as const);
export const HISTORY_ACTIONS = Object.freeze(['added', 'changed', 'state', 'moved', 'removed', 'restored', 'reset', 'copied', 'reverted', 'imported', 'accepted', 'undone'] as const);
/** How many history entries and results are kept; the oldest go first. */
export const BOOK_KEEP = Object.freeze({ history: 5000, results: 5000 } as const);
/** What each state does, in the words every screen uses. */
export const STATE_WORDS: Readonly<Record<RuleState, { label: string; does: string }>> = Object.freeze({
  on: { label: 'On', does: 'stops a build that breaks it' },
  watch: { label: 'Watch', does: 'says what it would have stopped and stops nothing' },
  off: { label: 'Off', does: 'does nothing' },
});

export type RuleResult = (typeof RULE_RESULTS)[number];
export type HistoryAction = (typeof HISTORY_ACTIONS)[number];
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];
export type ProposalState = (typeof PROPOSAL_STATES)[number];

/** A rule as it was at one moment: what a version is made of. */
export interface RuleSnap { id: string; owner: string; kind: string; title: string; text: string; why: string; appliesTo: string[]; state: RuleState; order: number; checks: string[]; value: unknown; good: string; bad: string; fix: string }
export interface HistoryEntry { n: number; rule: string; title: string; action: HistoryAction; by: string; at: string; before: RuleSnap | null; after: RuleSnap | null; fields: string[]; undone?: boolean; note?: string }
export interface RuleVersion { v: number; at: string; by: string; action: HistoryAction | 'first'; snap: RuleSnap; current: boolean }
export interface DiffPart { t: 'same' | 'gone' | 'new'; text: string }
export interface FieldDiff { field: string; a: unknown; b: unknown; parts?: DiffPart[] }
export interface ResultEntry { n: number; rule: string; result: RuleResult; build: string; check: string; note: string; url: string; sha: string; by: string; at: string }
export interface RuleTally { passed: number; broke: number; wouldBreak: number; last: RuleResult | null; lastAt: string; lastBuild: string }
export interface Proposal { id: string; kind: ProposalKind; from: string; why: string; rule?: Partial<RuleInput>; target?: string; patch?: Record<string, unknown>; state: ProposalState; at: string; answeredAt?: string; answeredBy?: string; note?: string; made?: string }
/** `url`: where the plan can be opened (https only), when whoever tells the plans gave one. */
export interface ParkedPlan { id: string; title: string; text: string; state: string; toldAt: string; url?: string }
/** `url`: for a plan that goes against a rule, the link to that plan when it has one. */
export interface RuleWarning { kind: 'same' | 'opposite' | 'plan'; a: string; aTitle: string; b: string; bTitle: string; says: string; against: string; shared: string[]; url?: string }
export interface RulesFilter { search?: string; state?: string | string[]; appliesTo?: string | string[]; owner?: string | string[]; kind?: string | string[]; checked?: string; result?: string; by?: string }
/** `wordsOnly` counts rules, not gates: a gate is enforced by the code that reads it. */
export interface RulesSummary { total: number; on: number; watch: number; off: number; checked: number; wordsOnly: number; brokenNow: number; brokenWeek: number; line: string; broken: Array<{ id: string; title: string; build: string; at: string }> }
export interface RulesExport { $axf: typeof EXPORT_FRAME; exportedAt: string; rules: RuleSnap[] }
export interface ImportLook { add: RuleSnap[]; change: Array<{ id: string; title: string; fields: FieldDiff[] }>; same: string[]; problems: string[] }

/* ================================================================== pure: snapshots and differences */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const listOf = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === 'string' && v ? v.split(',') : []).map((x) => String(x).trim()).filter(Boolean);
const text = (v: unknown, max = 400): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v)).trim().slice(0, max);
const bad = (message: string): never => { throw new RulesError('invalid', message); };
const refuse = (message: string): never => { throw new RulesError('refused', message); };

/** A rule as a version keeps it. A version kept before a rule had its examples and its fix reads as one with none. */
export function snapOf(r: RuleRow | RuleSnap): RuleSnap {
  return { id: r.id, owner: r.owner, kind: r.kind, title: r.title, text: r.text, why: r.why, appliesTo: [...r.appliesTo], state: r.state, order: r.order, checks: [...r.checks], value: r.value ?? null,
    good: r.good ?? '', bad: r.bad ?? '', fix: r.fix ?? '' };
}

const WORD_FIELDS = new Set(['title', 'text', 'why', 'good', 'bad', 'fix']);

/** Two texts word by word: what stayed, what went, what is new. */
export function diffWords(a: string, b: string): DiffPart[] {
  const x = a.split(/(\s+)/).filter((s) => s !== ''); const y = b.split(/(\s+)/).filter((s) => s !== '');
  // very long texts are compared whole: a table of that size is not worth what it shows
  if (x.length * y.length > 4_000_000) return a === b ? [{ t: 'same', text: a }] : [{ t: 'gone', text: a }, { t: 'new', text: b }];
  const w = y.length + 1;
  const lcs = new Uint32Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) lcs[i * w + j] = x[i] === y[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
  const out: DiffPart[] = [];
  const push = (t: DiffPart['t'], s: string) => { const last = out[out.length - 1]; if (last && last.t === t) last.text += s; else out.push({ t, text: s }); };
  let i = 0; let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { push('same', x[i]!); i++; j++; } else if (lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!) push('gone', x[i++]!); else push('new', y[j++]!);
  }
  while (i < x.length) push('gone', x[i++]!);
  while (j < y.length) push('new', y[j++]!);
  return out;
}

/** The fields in which two versions differ; texts carry their differences word by word. */
export function diffSnaps(a0: RuleSnap | null, b0: RuleSnap | null): FieldDiff[] {
  const a = a0 ? snapOf(a0) : null; const b = b0 ? snapOf(b0) : null;
  const out: FieldDiff[] = [];
  for (const f of [...RULE_FIELDS, 'order'] as const) {
    const va = a ? a[f] : null; const vb = b ? b[f] : null;
    if (same(va, vb)) continue;
    out.push({ field: f, a: va, b: vb, ...(WORD_FIELDS.has(f) ? { parts: diffWords(String(va ?? ''), String(vb ?? '')) } : {}) });
  }
  return out;
}

/* ================================================================== pure: finding, counting, the one line */

const low = (s: string) => s.toLowerCase();
/** The words of a search, lower case. */
export const searchWords = (q: unknown): string[] => low(text(q, 200)).split(/\s+/).filter(Boolean);

/** The rows a filter leaves: every word of the search in the name, the text or the why; every filter that is set. */
export function findRules(rows: readonly RuleRow[], f: RulesFilter = {}, tallies: ReadonlyMap<string, RuleTally> = new Map()): RuleRow[] {
  const words = searchWords(f.search);
  const states = listOf(f.state).map(low); const scopes = listOf(f.appliesTo).map(low); const owners = listOf(f.owner); const kinds = listOf(f.kind).map(low);
  const checked = low(text(f.checked)); const result = low(text(f.result)); const by = low(text(f.by));
  return rows.filter((r) => {
    if (words.length) { const hay = low(`${r.title}\n${r.text}\n${r.why}\n${r.id}`); if (!words.every((w) => hay.includes(w))) return false; }
    if (states.length && !states.includes(r.state)) return false;
    if (scopes.length && !r.appliesTo.some((s) => scopes.includes(s))) return false;
    if (owners.length && !owners.includes(r.owner)) return false;
    if (kinds.length && !kinds.includes(r.kind)) return false;
    if (checked === 'checked' && !r.checks.length) return false;
    if ((checked === 'words' || checked === 'words-only') && r.checks.length) return false;
    if (result) { const last = tallies.get(r.id)?.last ?? 'none'; if (last !== result) return false; }
    if (by && low(r.changedBy) !== by) return false;
    return true;
  });
}

/** For each filter, how many rows each of its values would leave (of the rows given). */
export function countRules(rows: readonly RuleRow[], tallies: ReadonlyMap<string, RuleTally> = new Map()): Record<'state' | 'appliesTo' | 'owner' | 'kind' | 'checked' | 'result' | 'by', Record<string, number>> {
  const out = { state: {}, appliesTo: {}, owner: {}, kind: {}, checked: { checked: 0, words: 0 }, result: {}, by: {} } as Record<string, Record<string, number>>;
  const add = (k: string, v: string) => { out[k]![v] = (out[k]![v] ?? 0) + 1; };
  for (const s of RULE_STATES) out.state![s] = 0;
  for (const r of rows) {
    add('state', r.state); add('owner', r.owner); add('kind', r.kind); add('checked', r.checks.length ? 'checked' : 'words');
    for (const s of r.appliesTo) add('appliesTo', s);
    add('result', tallies.get(r.id)?.last ?? 'none'); add('by', r.changedBy || 'unknown');
  }
  return out as ReturnType<typeof countRules>;
}

/** How things stand, in one sentence and a few numbers. Every number is a count of rows that can be listed. */
export function summarize(rows: readonly RuleRow[], tallies: ReadonlyMap<string, RuleTally> = new Map(), results: readonly ResultEntry[] = [], now: Date = new Date()): RulesSummary {
  const n = (s: RuleState) => rows.filter((r) => r.state === s).length;
  const ids = new Set(rows.map((r) => r.id));
  const checked = rows.filter((r) => r.checks.length).length;
  const brokenRows = rows.filter((r) => r.state === 'on' && tallies.get(r.id)?.last === 'broke');
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const week = new Set(results.filter((x) => x.result === 'broke' && x.at >= weekAgo && ids.has(x.rule)).map((x) => x.rule));
  const count = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const broken = brokenRows.map((r) => ({ id: r.id, title: r.title, build: tallies.get(r.id)?.lastBuild ?? '', at: tallies.get(r.id)?.lastAt ?? '' }));
  const tail = broken.length
    ? `${count(broken.length, 'is', 'are')} broken now: ${broken.slice(0, 3).map((b) => b.title).join('; ')}${broken.length > 3 ? '; and more' : ''}`
    : `${week.size ? count(week.size, 'was', 'were') : 'none'} broken this week`;
  const gates = rows.filter((r) => r.kind === 'gate').length;
  const line = rows.length ? `${count(rows.length - gates, 'rule')}${gates ? ` and ${count(gates, 'gate')}` : ''}, ${n('on')} on${n('watch') ? `, ${n('watch')} on watch` : ''}, ${checked} checked by CI, ${tail}.` : 'There are no rules yet.';
  return { total: rows.length, on: n('on'), watch: n('watch'), off: n('off'), checked, wordsOnly: rows.filter((r) => r.kind === 'rule' && !r.checks.length).length, brokenNow: broken.length, brokenWeek: week.size, line, broken };
}

/** What each rule's results come to. */
export function tallyResults(results: readonly ResultEntry[]): Map<string, RuleTally> {
  const out = new Map<string, RuleTally>();
  for (const x of [...results].sort((a, b) => a.n - b.n)) {
    const t = out.get(x.rule) ?? { passed: 0, broke: 0, wouldBreak: 0, last: null, lastAt: '', lastBuild: '' };
    if (x.result === 'passed') t.passed++; else if (x.result === 'broke') t.broke++; else t.wouldBreak++;
    t.last = x.result; t.lastAt = x.at; t.lastBuild = x.build;
    out.set(x.rule, t);
  }
  return out;
}

/* ================================================================== pure: warnings */

const STOP = new Set(('a an and are as at be been but by can do does for from had has have if in into is it its may more most of on one or other than that the their then there these they this to was when where which while who will with would also any each own only all every must always never no not nothing none nobody without cannot new get gets got ' +
  'unless until about same such just so says say said plainly asks ask one two first').split(' '));
const NEG_RE = /\b(never|no|not|nothing|none|nobody|without|cannot|can't|isn't|aren't|doesn't|don't|forbidden)\b/i;
const POS_RE = /\b(always|every|everything|all|must|only|each|gets?|has|have|is|are)\b/i;

const stem = (w: string): string => (w.length > 3 ? w.replace(/ies$/, 'y').replace(/(?:ing|ed|es|s)$/, '').replace(/e$/, '') : w);
/** The words of a sentence that carry what it is about. */
export function keyTerms(sentence: string): string[] {
  const out: string[] = [];
  for (const w of low(sentence).replace(/[^a-z0-9' -]/g, ' ').split(/[\s-]+/)) {
    const t = stem(w.replace(/'s$|'/g, ''));
    if (t.length > 2 && !STOP.has(t) && !STOP.has(w) && !out.includes(t)) out.push(t);
  }
  return out;
}
const sentencesOf = (t: string): string[] => t.split(/(?<=[.;!?:])\s+|\n+/).map((s) => s.trim()).filter((s) => s.length > 8);
const said = (r: { title: string; text: string }): Array<{ s: string; terms: string[]; neg: boolean; pos: boolean }> =>
  sentencesOf(`${r.title}. ${r.text}`).map((s) => ({ s, terms: keyTerms(s), neg: NEG_RE.test(s), pos: POS_RE.test(s) })).filter((x) => x.terms.length >= 2);
const sharedOf = (a: string[], b: string[]): string[] => a.filter((t) => b.includes(t));
/** two sentences are about the same thing: most of the longer one's words are in the other */
const close = (a: string[], b: string[], shared: string[]): boolean => shared.length >= 3 && shared.length / Math.max(a.length, b.length) >= 0.6;
/** a plan's sentence is about what a rule's sentence forbids: half of the shorter one's words are in the other */
const touches = (a: string[], b: string[], shared: string[]): boolean => shared.length >= 3 && shared.length / Math.min(a.length, b.length) >= 0.5;

/** Two rules that say the same thing (nearly the same words), or the opposite (the same subject, one says yes and one says no). */
export function ruleWarnings(rows: readonly Pick<RuleRow, 'id' | 'title' | 'text' | 'state'>[], only?: string): RuleWarning[] {
  const live = rows.filter((r) => r.state !== 'off' || r.id === only);
  const parts = new Map(live.map((r) => [r.id, said(r)]));
  const whole = new Map(live.map((r) => [r.id, keyTerms(`${r.title} ${r.text}`)]));
  const out: RuleWarning[] = [];
  for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
    const a = live[i]!; const b = live[j]!;
    if (only && a.id !== only && b.id !== only) continue;
    const wa = whole.get(a.id)!; const wb = whole.get(b.id)!; const both = sharedOf(wa, wb);
    if (low(a.title.trim()) === low(b.title.trim()) || (both.length >= 4 && both.length / Math.max(wa.length, wb.length) >= 0.9)) {
      out.push({ kind: 'same', a: a.id, aTitle: a.title, b: b.id, bTitle: b.title, says: a.title, against: b.title, shared: both.slice(0, 8) });
      continue;
    }
    let hit: RuleWarning | null = null;
    for (const x of parts.get(a.id)!) { for (const y of parts.get(b.id)!) {
      if (x.neg === y.neg) continue;
      const shared = sharedOf(x.terms, y.terms);
      if (!close(x.terms, y.terms, shared)) continue;
      if (!hit || shared.length > hit.shared.length) hit = { kind: 'opposite', a: a.id, aTitle: a.title, b: b.id, bTitle: b.title, says: x.s, against: y.s, shared };
    } }
    if (hit) out.push(hit);
  }
  return out;
}

/** A parked plan that goes against a rule: it sets out to do what a rule that is in force says must not be done. */
export function planWarnings(rows: readonly Pick<RuleRow, 'id' | 'title' | 'text' | 'state'>[], plans: readonly Pick<ParkedPlan, 'id' | 'title' | 'text' | 'url'>[], only?: string): RuleWarning[] {
  const out: RuleWarning[] = [];
  for (const r of rows) {
    if ((r.state === 'off' && r.id !== only) || (only && r.id !== only)) continue;
    const no = said(r).filter((x) => x.neg);
    if (!no.length) continue;
    for (const p of plans) {
      let hit: RuleWarning | null = null;
      for (const y of said(p)) { if (y.neg) continue; for (const x of no) {
        const shared = sharedOf(x.terms, y.terms);
        if (!touches(x.terms, y.terms, shared)) continue;
        if (!hit || shared.length > hit.shared.length) hit = { kind: 'plan', a: r.id, aTitle: r.title, b: p.id, bTitle: p.title, says: x.s, against: y.s, shared, ...(p.url ? { url: p.url } : {}) };
      } }
      if (hit) out.push(hit);
    }
  }
  return out;
}

const PROTECTS: ReadonlyArray<[RegExp, string]> = Object.freeze([
  [/old console/i, 'the old console from being changed'],
  [/credential|password/i, 'where credentials are kept'],
  [/stored on axhub|browser storage|nothing kept locally|stores? data/i, 'where data and settings are stored'],
  [/approv|sandbox/i, 'his approval before anything merges'],
] as Array<[RegExp, string]>);
/** What a rule protects that he would want to be asked about before it is switched off ('' = nothing of that kind). */
export function ruleProtects(r: Pick<RuleRow, 'title' | 'text'>): string {
  const hit = PROTECTS.filter(([re]) => re.test(r.title)).map(([, what]) => what);
  return hit.length ? hit.join(' and ') : '';
}

/* ================================================================== pure: ids, export, import */

/** A rule id from its name: short, lower case, dashes; one that is taken gets a number. */
export function ruleIdFor(title: string, taken: ReadonlySet<string> | readonly string[]): string {
  const has = (id: string) => (Array.isArray(taken) ? taken.includes(id) : (taken as ReadonlySet<string>).has(id));
  let base = low(title).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
  if (!/^[a-z]/.test(base)) base = `rule-${base}`.replace(/-+$/, '');
  if (base.length < 2) base = 'rule';
  let id = base;
  for (let n = 2; has(id); n++) id = `${base}-${n}`;
  return id;
}

/** The rules as a file that can be kept, sent and brought back in. */
export function exportRules(rows: readonly RuleRow[], at: string): RulesExport {
  return { $axf: EXPORT_FRAME, exportedAt: at, rules: rows.map(snapOf) };
}

/** What bringing a file in would do, before anything is done: what is new, what changes and how, what is wrong with it. Nothing is ever removed by an import. */
export function importLook(doc: unknown, rows: readonly RuleRow[]): ImportLook {
  const out: ImportLook = { add: [], change: [], same: [], problems: [] };
  if (!isObj(doc) || doc.$axf !== EXPORT_FRAME || !Array.isArray(doc.rules)) { out.problems.push(`this is not a rules file (${EXPORT_FRAME}: { rules: [...] })`); return out; }
  const have = new Map(rows.map((r) => [r.id, r]));
  const seen = new Set<string>();
  doc.rules.forEach((raw, i) => {
    const where = `rule ${i + 1}`;
    if (!isObj(raw) || typeof raw.id !== 'string' || !/^[a-z][a-z0-9-]{1,63}$/.test(raw.id)) { out.problems.push(`${where}: it has no id (a short lower case name with dashes)`); return; }
    if (seen.has(raw.id)) { out.problems.push(`${where}: "${raw.id}" is in the file twice`); return; }
    seen.add(raw.id);
    if (typeof raw.title !== 'string' || !raw.title.trim() || typeof raw.text !== 'string' || !raw.text.trim()) { out.problems.push(`${where} (${raw.id}): a rule has a name and a text`); return; }
    const cur = have.get(raw.id);
    const owner = typeof raw.owner === 'string' ? raw.owner : cur?.owner ?? 'framework';
    if (!isRuleOwner(owner)) { out.problems.push(`${where} (${raw.id}): "${owner}" is not an owner`); return; }
    if (cur && cur.owner !== owner) { out.problems.push(`${where} (${raw.id}): it is a rule of ${cur.owner} here, not of ${owner}`); return; }
    const state = (RULE_STATES as readonly unknown[]).includes(raw.state) ? (raw.state as RuleState) : cur?.state ?? 'watch';
    const snap: RuleSnap = { id: raw.id, owner, kind: raw.kind === 'gate' ? 'gate' : cur?.kind ?? 'rule', title: raw.title.trim(), text: raw.text, why: typeof raw.why === 'string' ? raw.why : cur?.why ?? '',
      appliesTo: scopesOf(raw.appliesTo ?? cur?.appliesTo), state, order: Number.isInteger(raw.order) && (raw.order as number) > 0 ? (raw.order as number) : cur?.order ?? 0,
      checks: Array.isArray(raw.checks) ? raw.checks.filter((c): c is string => typeof c === 'string' && !!c) : cur?.checks ?? [], value: raw.value === undefined ? cur?.value ?? null : raw.value,
      good: typeof raw.good === 'string' ? raw.good : cur?.good ?? '', bad: typeof raw.bad === 'string' ? raw.bad : cur?.bad ?? '', fix: typeof raw.fix === 'string' ? raw.fix : cur?.fix ?? '' };
    if (!cur) { out.add.push(snap); return; }
    // a file moves no rule: where it stands in the list is his to say here
    const fields = diffSnaps(snapOf(cur), { ...snap, order: cur.order });
    if (fields.length) out.change.push({ id: cur.id, title: cur.title, fields }); else out.same.push(cur.id);
  });
  return out;
}

/* ================================================================== the book */

export interface RulesBook {
  readonly frame: typeof BOOK_FRAME;
  /** every row, off ones too, with what their results come to */
  all(): Promise<{ source: 'store' | 'defaults'; version: string; rules: RuleRow[]; tallies: Map<string, RuleTally>; results: ResultEntry[]; reason?: string }>;
  add(by: RulesBy, rule: Partial<RuleInput> & { title: string; text: string }): Promise<RuleRow>;
  change(by: RulesBy, id: string, patch: Partial<Record<RuleField, unknown>>): Promise<RuleRow>;
  copy(by: RulesBy, id: string): Promise<RuleRow>;
  move(by: RulesBy, id: string, to: number): Promise<RuleRow>;
  remove(by: RulesBy, id: string): Promise<RuleSnap>;
  /** a field (or all) back on the shipped default */
  reset(by: RulesBy, id: string, fields?: readonly string[]): Promise<RuleRow>;
  /** take the last change back (a removed rule comes back whole); null when there is nothing to take back */
  undo(by: RulesBy): Promise<{ entry: HistoryEntry; rule: RuleRow | null } | null>;
  /** what undo would take back */
  undoable(): Promise<HistoryEntry | null>;
  history(id?: string, limit?: number): Promise<HistoryEntry[]>;
  versions(id: string): Promise<RuleVersion[]>;
  compare(id: string, a: number, b: number): Promise<{ a: RuleVersion; b: RuleVersion; fields: FieldDiff[] }>;
  revert(by: RulesBy, id: string, v: number): Promise<RuleRow>;
  /** a check says how a build did against a rule */
  report(from: string, results: ReadonlyArray<Partial<ResultEntry> & { rule: string; result: string; build: string }>): Promise<ResultEntry[]>;
  results(id?: string, limit?: number): Promise<ResultEntry[]>;
  propose(from: string, p: { kind?: string; rule?: Partial<RuleInput>; target?: string; patch?: Record<string, unknown>; why?: string }): Promise<Proposal>;
  proposals(state?: string): Promise<Proposal[]>;
  accept(by: RulesBy, id: string): Promise<{ proposal: Proposal; rule: RuleRow | null }>;
  decline(by: RulesBy, id: string, note?: string): Promise<Proposal>;
  /** the parked plans, as whoever holds them tells them (the whole list each time) */
  tellPlans(from: string, plans: ReadonlyArray<Partial<ParkedPlan>>): Promise<ParkedPlan[]>;
  plans(): Promise<ParkedPlan[]>;
  /** rules that say the same or the opposite, and parked plans that go against one; `draft` = a rule being typed, `id` = only what touches that rule */
  warnings(o?: { id?: string; draft?: { title: string; text: string } }): Promise<RuleWarning[]>;
  export(): Promise<RulesExport>;
  import(by: RulesBy, doc: unknown, apply?: boolean): Promise<ImportLook & { applied: boolean }>;
}

export function createRulesBook(o: { db: RulesDb; store: RulesStore; now?: () => Date }): RulesBook {
  const { db, store } = o;
  const now = () => (o.now ? o.now() : new Date()).toISOString();
  const table = (t: keyof typeof BOOK_TABLES) => db.table(RULES_OWNER, BOOK_TABLES[t]);
  const meta = () => db.settings(RULES_OWNER);
  const down = (e: unknown): RulesError => (e instanceof RulesError ? e : new RulesError('not_available', `the rules store cannot be reached: ${e instanceof Error ? e.message : String(e)}`));
  const brett = (by: RulesBy, what: string): void => { if (!by || by.person !== true) refuse(`only Brett ${what}`); };
  const nameOf = (by: RulesBy): string => text(by?.name, 120) || (by?.person ? 'Brett' : text(by?.owner, 120));
  const rowId = (prefix: string, n: number) => `${prefix}${String(n).padStart(8, '0')}`;

  /** a table's rows in the order they were written; kept in memory until its counter moves */
  const kept = new Map<string, { seq: number; rows: unknown[] }>();
  async function rowsOf<T>(t: 'history' | 'results' | 'proposals'): Promise<T[]> {
    try {
      const seq = Number(await meta().get(`${t}Seq`, 0)) || 0;
      const have = kept.get(t);
      if (have && have.seq === seq) return have.rows as T[];
      const ids = (await table(t).ids()).sort();
      const rows = (await Promise.all(ids.map((id) => table(t).get(id)))).filter(isObj) as T[];
      kept.set(t, { seq, rows });
      return rows;
    } catch (e) { throw down(e); }
  }
  async function append<T extends { n: number }>(t: 'history' | 'results' | 'proposals', prefix: string, make: (n: number) => T, keep = 0): Promise<T> {
    try {
      const rows = await rowsOf<T>(t);
      const n = (Number(await meta().get(`${t}Seq`, 0)) || 0) + 1;
      const row = make(n);
      await table(t).put(rowId(prefix, n), row);
      await meta().set(`${t}Seq`, n);
      const next = [...rows, row];
      // the oldest go once there are more than are kept
      if (keep && next.length > keep) for (const old of next.splice(0, next.length - keep)) await table(t).delete(rowId(prefix, (old as { n: number }).n));
      kept.set(t, { seq: n, rows: next });
      return row;
    } catch (e) { kept.delete(t); throw down(e); }
  }
  async function rewrite<T extends { n: number }>(t: 'history' | 'results' | 'proposals', prefix: string, row: T): Promise<void> {
    try { await table(t).put(rowId(prefix, row.n), row); const have = kept.get(t); if (have) have.rows = have.rows.map((x) => ((x as { n: number }).n === row.n ? row : x)); } catch (e) { kept.delete(t); throw down(e); }
  }

  const everyRow = async (): Promise<RuleRow[]> => (await store.slice({ state: 'any' })).rules;
  const need = async (id: unknown): Promise<RuleRow> => (await store.get(String(id))) ?? (() => { throw new RulesError('not_found', `there is no rule "${String(id)}"`); })();
  const record = (by: RulesBy, action: HistoryAction, before: RuleSnap | null, after: RuleSnap | null, note = ''): Promise<HistoryEntry> =>
    append<HistoryEntry>('history', 'h', (n) => ({ n, rule: (after ?? before)!.id, title: (after ?? before)!.title, action, by: nameOf(by), at: now(), before, after, fields: diffSnaps(before, after).map((d) => d.field), ...(note ? { note } : {}) }), BOOK_KEEP.history);
  /** do something to one rule and write down how it was and how it is; nothing is written when nothing changed */
  async function recorded<T>(by: RulesBy, action: HistoryAction, id: string, op: () => Promise<T>, note = ''): Promise<T> {
    const was = await store.get(id);
    const before = was ? snapOf(was) : null;
    const out = await op();
    const is = await store.get(id);
    const after = is ? snapOf(is) : null;
    if (!same(before, after)) await record(by, action, before, after, note);
    return out;
  }

  /** take a rule out, and close the gap it leaves: a rule's place in its owner's list is its number */
  async function drop(by: RulesBy, id: string): Promise<void> {
    const was = await need(id);
    await store.remove(by, id);
    const rest = sliceRules(await everyRow(), { owner: was.owner, state: 'any' });
    if (rest.length && rest.some((r, i) => r.order !== i + 1)) await store.move(by, rest[0]!.id, 1);
  }

  /** make a rule be exactly a version (null = gone), through the store */
  async function putBack(by: RulesBy, id: string, target0: RuleSnap | null): Promise<void> {
    let cur = await store.get(id);
    const target = target0 ? snapOf(target0) : null;
    if (!target) { if (cur) await drop(by, id); return; }
    // a rule that comes back takes its place again, and the rest make room: the list was closed up when it went
    const back = !cur;
    if (!cur) {
      try { await store.restore(by, id); } catch (e) {
        if (!(e instanceof RulesError) || e.code !== 'not_found') throw e;
        await store.add(by, { id, owner: target.owner, kind: target.kind, title: target.title, text: target.text, why: target.why, appliesTo: target.appliesTo, state: target.state, checks: target.checks, value: target.value, good: target.good, bad: target.bad, fix: target.fix });
      }
      cur = await need(id);
    }
    const patch: Partial<Record<RuleField, unknown>> = {};
    for (const f of RULE_FIELDS) if (!same(cur[f], target[f])) patch[f] = target[f];
    if (Object.keys(patch).length) cur = await store.change(by, id, patch);
    if (target.order > 0 && (back || cur.order !== target.order)) await store.move(by, id, target.order);
  }

  const versionsOf = async (id: string): Promise<RuleVersion[]> => {
    const mine = (await rowsOf<HistoryEntry>('history')).filter((h) => h.rule === id);
    const out: RuleVersion[] = [];
    const first = mine[0];
    if (first?.before) out.push({ v: 1, at: '', by: '', action: 'first', snap: first.before, current: false });
    for (const h of mine) if (h.after) out.push({ v: out.length + 1, at: h.at, by: h.by, action: h.action, snap: h.after, current: false });
    const cur = await store.get(id);
    if (!out.length && cur) out.push({ v: 1, at: cur.changedAt, by: cur.changedBy, action: 'first', snap: snapOf(cur), current: true });
    if (cur && out.length) out[out.length - 1]!.current = same(out[out.length - 1]!.snap, snapOf(cur));
    return out;
  };
  const versionOf = async (id: string, v: number): Promise<RuleVersion> =>
    (await versionsOf(id)).find((x) => x.v === Number(v)) ?? (() => { throw new RulesError('not_found', `"${id}" has no version ${String(v)}`); })();

  const undoableOf = async (): Promise<HistoryEntry | null> => [...(await rowsOf<HistoryEntry>('history'))].reverse().find((h) => !h.undone && h.action !== 'undone') ?? null;

  const book: RulesBook = {
    frame: BOOK_FRAME,

    async all() {
      const s = await store.slice({ state: 'any' });
      let results: ResultEntry[] = [];
      try { results = await rowsOf<ResultEntry>('results'); } catch { results = []; }
      return { source: s.source, version: s.version, rules: s.rules, tallies: tallyResults(results), results, ...(s.reason ? { reason: s.reason } : {}) };
    },

    async add(by, rule) {
      if (!isObj(rule)) bad('a rule has a name and a text');
      const id = typeof rule.id === 'string' && rule.id ? rule.id : ruleIdFor(String(rule.title ?? ''), new Set((await everyRow()).map((r) => r.id)));
      return recorded(by, 'added', id, () => store.add(by, { ...rule, id } as RuleInput));
    },

    async change(by, id, patch) {
      const only = isObj(patch) ? Object.keys(patch) : [];
      return recorded(by, only.length === 1 && only[0] === 'state' ? 'state' : 'changed', String(id), () => store.change(by, String(id), patch));
    },

    async copy(by, id) {
      const src = await need(id);
      const rows = await everyRow();
      const title = `Copy of ${src.title}`.slice(0, 200);
      const nid = ruleIdFor(`${src.id}-copy`, new Set(rows.map((r) => r.id)));
      // a copy starts off: the same words twice in force would be two rules saying one thing
      const made = await recorded(by, 'copied', nid, () => store.add(by, { id: nid, owner: src.owner, kind: src.kind, title, text: src.text, why: src.why, appliesTo: src.appliesTo, state: 'off', checks: [], value: src.value, good: src.good, bad: src.bad, fix: src.fix }), `a copy of ${src.id}`);
      // right under the one it was copied from
      return (await store.move(by, made.id, src.order + 1)).find((r) => r.id === made.id) ?? made;
    },

    async move(by, id, to) {
      await recorded(by, 'moved', String(id), () => store.move(by, String(id), to));
      return need(id);
    },

    async remove(by, id) {
      const was = snapOf(await need(id));
      await recorded(by, 'removed', was.id, () => drop(by, was.id));
      return was;
    },

    async reset(by, id, fields) { return recorded(by, 'reset', String(id), () => store.reset(by, String(id), fields)); },

    undoable: undoableOf,

    async undo(by) {
      brett(by, 'takes a change back');
      const entry = await undoableOf();
      if (!entry) return null;
      const before = await store.get(entry.rule);
      await putBack(by, entry.rule, entry.before);
      const after = await store.get(entry.rule);
      await rewrite('history', 'h', { ...entry, undone: true });
      await record(by, 'undone', before ? snapOf(before) : null, after ? snapOf(after) : null, `took back: ${entry.action}`);
      return { entry, rule: after };
    },

    async history(id, limit = 200) {
      const all = await rowsOf<HistoryEntry>('history');
      return (id ? all.filter((h) => h.rule === id) : all).slice(-Math.max(1, Math.min(2000, Number(limit) || 200))).reverse();
    },

    versions: (id) => versionsOf(String(id)),

    async compare(id, a, b) {
      const [va, vb] = [await versionOf(String(id), a), await versionOf(String(id), b)];
      return { a: va, b: vb, fields: diffSnaps(va.snap, vb.snap) };
    },

    async revert(by, id, v) {
      brett(by, 'goes back to an older version');
      const target = await versionOf(String(id), v);
      await recorded(by, 'reverted', String(id), () => putBack(by, String(id), target.snap), `back to version ${target.v}`);
      return need(id);
    },

    async report(from, results) {
      const who = text(from, 120) || bad('a result says who reports it (the build or the check)');
      if (!Array.isArray(results) || !results.length) bad('results is a list: { rule, result, build }');
      const ids = new Set((await everyRow()).map((r) => r.id));
      const out: ResultEntry[] = [];
      for (const r of results) {
        if (!isObj(r) || !ids.has(String(r.rule))) throw new RulesError('not_found', `there is no rule "${String((r as { rule?: unknown })?.rule)}"`);
        if (!(RULE_RESULTS as readonly unknown[]).includes(r.result)) bad(`a result is one of: ${RULE_RESULTS.join(', ')}`);
        if (!text(r.build)) bad('a result names its build');
        out.push(await append<ResultEntry>('results', 'r', (n) => ({ n, rule: String(r.rule), result: r.result as RuleResult, build: text(r.build, 200), check: text(r.check, 200), note: text(r.note, 1000), url: /^https:\/\//.test(text(r.url, 500)) ? text(r.url, 500) : '', sha: text(r.sha, 64), by: who, at: text(r.at, 40) || now() }), BOOK_KEEP.results));
      }
      return out;
    },

    async results(id, limit = 100) {
      const all = await rowsOf<ResultEntry>('results');
      return (id ? all.filter((r) => r.rule === id) : all).slice(-Math.max(1, Math.min(2000, Number(limit) || 100))).reverse();
    },

    async propose(from, p) {
      const who = text(from, 120) || bad('a proposal says who makes it');
      const kind = (PROPOSAL_KINDS as readonly unknown[]).includes(p?.kind) ? (p.kind as ProposalKind) : p?.target ? 'change' : 'add';
      const base = { kind, from: who, why: text(p?.why, 2000), state: 'waiting' as const, at: now() };
      if (kind === 'add') {
        const r = isObj(p?.rule) ? p.rule : {};
        if (!text(r.title) || !text(r.text, 20000)) bad('a proposed rule has a name and a text');
        return append<Proposal & { n: number }>('proposals', 'p', (n) => ({ n, id: rowId('p', n), ...base, rule: { title: text(r.title, 200), text: text(r.text, 20000), why: text(r.why, 20000), appliesTo: scopesOf(r.appliesTo), kind: r.kind === 'gate' ? 'gate' : 'rule', ...(typeof r.owner === 'string' && isRuleOwner(r.owner) ? { owner: r.owner } : {}) } }));
      }
      const target = (await need(p?.target)).id;
      const patch = isObj(p?.patch) ? Object.fromEntries(Object.entries(p.patch).filter(([k]) => (RULE_FIELDS as readonly string[]).includes(k))) : {};
      if (kind === 'change' && !Object.keys(patch).length) bad(`a proposed change names the fields and their new values (${RULE_FIELDS.join(', ')})`);
      return append<Proposal & { n: number }>('proposals', 'p', (n) => ({ n, id: rowId('p', n), ...base, target, ...(kind === 'change' ? { patch } : {}) }));
    },

    async proposals(state) {
      const all = await rowsOf<Proposal>('proposals');
      return (state ? all.filter((p) => p.state === state) : all).slice().reverse();
    },

    async accept(by, id) {
      brett(by, 'says yes to a proposed rule');
      const p = (await rowsOf<Proposal & { n: number }>('proposals')).find((x) => x.id === id) ?? (() => { throw new RulesError('not_found', `there is no proposal "${String(id)}"`); })();
      if (p.state !== 'waiting') bad(`that proposal was already ${p.state}`);
      const note = `proposed by ${p.from}`;
      let rule: RuleRow | null = null;
      if (p.kind === 'add') {
        const nid = ruleIdFor(String(p.rule?.title ?? ''), new Set((await everyRow()).map((r) => r.id)));
        // a rule that comes from a proposal starts on Watch: it says what it would stop before it stops anything
        rule = await recorded(by, 'accepted', nid, () => store.add(by, { ...(p.rule as RuleInput), id: nid, state: 'watch', from: note }), note);
      } else if (p.kind === 'change') rule = await recorded(by, 'accepted', p.target!, () => store.change(by, p.target!, p.patch ?? {}), note);
      else await recorded(by, 'accepted', p.target!, () => drop(by, p.target!), note);
      const done = { ...p, state: 'accepted' as const, answeredAt: now(), answeredBy: nameOf(by), ...(rule ? { made: rule.id } : {}) };
      await rewrite('proposals', 'p', done);
      return { proposal: done, rule };
    },

    async decline(by, id, note) {
      brett(by, 'says no to a proposed rule');
      const p = (await rowsOf<Proposal & { n: number }>('proposals')).find((x) => x.id === id) ?? (() => { throw new RulesError('not_found', `there is no proposal "${String(id)}"`); })();
      if (p.state !== 'waiting') bad(`that proposal was already ${p.state}`);
      const done = { ...p, state: 'declined' as const, answeredAt: now(), answeredBy: nameOf(by), ...(text(note, 1000) ? { note: text(note, 1000) } : {}) };
      await rewrite('proposals', 'p', done);
      return done;
    },

    async tellPlans(from, plans) {
      if (!text(from)) bad('the plans say who tells them');
      if (!Array.isArray(plans)) bad('plans is a list: { id, title, text }');
      const at = now();
      const next: ParkedPlan[] = [];
      for (const p of plans) {
        const id = low(text(p?.id, 64)).replace(/[^a-z0-9-]/g, '-');
        if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || !text(p?.title)) bad('a plan has an id and a title');
        if (!next.some((x) => x.id === id)) next.push({ id, title: text(p.title, 300), text: text(p.text, 20000), state: text(p.state, 40) || 'parked', toldAt: at, ...(/^https:\/\//.test(text(p.url, 500)) ? { url: text(p.url, 500) } : {}) });
      }
      try {
        const t = table('plans');
        for (const id of await t.ids()) if (!next.some((p) => p.id === id)) await t.delete(id);
        for (const p of next) await t.put(p.id, p);
      } catch (e) { throw down(e); }
      return next;
    },

    async plans() {
      try { const t = table('plans'); return ((await Promise.all((await t.ids()).sort().map((id) => t.get(id)))).filter(isObj) as unknown) as ParkedPlan[]; } catch (e) { throw down(e); }
    },

    async warnings(w = {}) {
      const rows: Array<Pick<RuleRow, 'id' | 'title' | 'text' | 'state'>> = sliceRules(await everyRow(), { kind: 'rule', state: 'any' });
      const DRAFT = '(draft)';
      const only = w.draft ? DRAFT : w.id;
      if (w.draft) rows.push({ id: DRAFT, title: text(w.draft.title, 200), text: text(w.draft.text, 20000), state: 'on' });
      let plans: ParkedPlan[] = [];
      try { plans = await book.plans(); } catch { plans = []; }
      return [...ruleWarnings(rows, only), ...planWarnings(rows, plans, only)];
    },

    async export() { return exportRules(await everyRow(), now()); },

    async import(by, doc, apply = false) {
      const look = importLook(doc, await everyRow());
      if (!apply || look.problems.length) return { ...look, applied: false };
      brett(by, 'brings rules in');
      for (const s of look.add) {
        await recorded(by, 'imported', s.id, () => store.add(by, { id: s.id, owner: s.owner, kind: s.kind, title: s.title, text: s.text, why: s.why, appliesTo: s.appliesTo, state: s.state, checks: s.checks, value: s.value, good: s.good, bad: s.bad, fix: s.fix, from: 'an imported file' }));
      }
      for (const c of look.change) {
        const patch = Object.fromEntries(c.fields.filter((f) => f.field !== 'order').map((f) => [f.field, f.b]));
        await recorded(by, 'imported', c.id, () => store.change(by, c.id, patch));
      }
      return { ...look, applied: true };
    },
  };
  // One change at a time: two that arrive together would read the same counter and one would write over the other's
  // entry. Reads never wait.
  let line: Promise<unknown> = Promise.resolve();
  const inTurn = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => (...a: A): Promise<R> => {
    const mine = line.then(() => fn(...a), () => fn(...a));
    line = mine.catch(() => undefined);
    return mine;
  };
  return Object.freeze({
    ...book,
    add: inTurn(book.add), change: inTurn(book.change), copy: inTurn(book.copy), move: inTurn(book.move), remove: inTurn(book.remove), reset: inTurn(book.reset), undo: inTurn(book.undo),
    revert: inTurn(book.revert), report: inTurn(book.report), propose: inTurn(book.propose), accept: inTurn(book.accept), decline: inTurn(book.decline), tellPlans: inTurn(book.tellPlans), import: inTurn(book.import),
  });
}
