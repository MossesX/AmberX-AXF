/**
 * The Rules plugin (amberx-plugin@1): the screen on top of the framework's rules store. It stands on its own (no
 * app), so it has its own icon on the desktop and its own window.
 *
 * Every rule and every gate lives in one store that is part of the framework (rules-store@1), with what is kept about
 * them (rules-book@1: history, results, proposals, parked plans). This plugin holds none of that. It reaches the store
 * the only way a plugin reaches anything, through the shell's registered commands (`amberx.rules.*`), and adds what a
 * person needs on top: the list as it is shown, numbers that can be said ("watch rule 13"), plain answers that can be
 * read out, a question before a rule that protects something is switched off or deleted, and saved views.
 *
 *   see        open (the list, the one line that says how things stand, the counts each filter would leave),
 *              summary, find, show (one rule with its versions, results and warnings), unchecked, broken
 *   change     add (a spoken rule is read back, then `save` or `discard`), change, copy, move, on / watch / off,
 *              remove, undo (a deleted rule comes back whole), reset (back on the shipped default)
 *   history    history, compare (two versions side by side), revert (go back to one), results (which builds passed,
 *              broke or would have broken it)
 *   warnings   rules that say the same or the opposite, and parked plans that go against a rule
 *   proposals  propose (anyone, a build too: it waits), proposals, accept / decline (his answer)
 *   file       export, import (a look at what would change first; `apply` brings it in)
 *   views      views, view.save, view.delete (its own table on axHub)
 *   filters    search as it is typed, the filters with what each would leave, a chip per filter in use (all on `open`);
 *              by voice: filter.by, filter.off (one off), filter.clear (all off)
 *
 * Only Brett changes a rule: the store refuses anybody else, whatever command is used. On a host without the rules
 * store every command answers that it is not available, and nothing breaks.
 *
 * It stores nothing by itself (its saved views and settings are on axHub) and imports nothing: the contract's types only.
 */
import type { PluginContext, PluginModule, PluginRun } from '../../../../framework/core/amberx-plugin-contract';

type Json = Record<string, unknown>;
interface Tally { passed: number; broke: number; wouldBreak: number; last: string | null; lastAt: string; lastBuild: string }
interface Rule {
  id: string; owner: string; kind: string; title: string; text: string; why: string; appliesTo: string[]; state: 'on' | 'watch' | 'off'; order: number;
  checks: string[]; source: string; edited: string[]; changedBy: string; changedAt: string; stateLabel: string; checked: boolean; protects: string; tally: Tally | null;
}
interface Listing { source: string; version: string; reason?: string; total: number; rules: Rule[]; counts: Record<string, Record<string, number>>; leaves?: Record<string, Record<string, number>>; also?: number[]; summary: Json & { line: string }; states: Record<string, { label: string; does: string }> }
interface Filter { search?: string; state?: string; appliesTo?: string; owner?: string; kind?: string; checked?: string; result?: string; by?: string }
interface View { id: string; name: string; filter: Filter; builtIn?: boolean }

const DOOR = 'amberx.rules';
const VIEWS = 'views';
const FILTER_KEYS = ['search', 'state', 'appliesTo', 'owner', 'kind', 'checked', 'result', 'by'] as const;
const STATES = ['on', 'watch', 'off'] as const;
const SCOPES: Readonly<Record<string, string>> = Object.freeze({ all: 'everything', ui: 'screens', app: 'apps', plugin: 'plugins', server: 'servers', data: 'data' });
const BUILT_IN: readonly View[] = Object.freeze([
  { id: 'broken', name: 'Broken', filter: { state: 'on', result: 'broke' }, builtIn: true },
  { id: 'words-only', name: 'Words only', filter: { checked: 'words', kind: 'rule' }, builtIn: true },
  { id: 'watching', name: 'On watch', filter: { state: 'watch' }, builtIn: true },
  { id: 'off', name: 'Off', filter: { state: 'off' }, builtIn: true },
]);
const WAIT_MS = 120_000;

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const clean = (s: string): string => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const cap = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const names = (rows: readonly Rule[], max = 5): string => rows.slice(0, max).map((r) => `${r.order}, ${r.title}`).join('; ') + (rows.length > max ? `; and ${rows.length - max} more` : '');
const appliesWords = (r: Pick<Rule, 'appliesTo'>): string => r.appliesTo.map((s) => SCOPES[s] ?? s).join(', ');

/* What the running plugin remembers between two presses; none of it is data: a rule read back and not saved yet, a
   change waiting for "yes", and the filter last shown (so "save this view" knows which). Gone on a restart. */
let draft: { rule: Json; at: number } | null = null;
let pending: { command: 'off' | 'remove'; id: string; at: number } | null = null;
let lastFilter: Filter = {};
let warned: { version: string; list: Json[] } | null = null;

/** Ask the rules store, through the shell. A host without it answers that the rules are not available here. */
async function door<T = Json>(ctx: PluginContext, command: string, args: Json = {}): Promise<T> {
  const r = await ctx.run(`${DOOR}.${command}`, args);
  if (r.ok) return r as unknown as T;
  if (r.code === 'not_available' && /amberx\.rules/.test(r.message)) throw fail('not_available', 'The rules store is not available on this host.');
  throw fail(r.code, cap(r.message));
}

const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
/** A number as it is typed or said ("13", "thirteen", "twenty one"); null when it is not one. */
function numberOf(words: string): number | null {
  const w = clean(words).replace(/^(?:rule |number |no )+/, '');
  if (/^\d{1,4}$/.test(w)) return Number(w);
  const [a = '', b = '', c] = w.split(' ');
  if (c !== undefined) return null;
  const u = UNITS.indexOf(a); const t = TENS.indexOf(a);
  if (u >= 0 && !b) return u;
  if (t >= 2 && !b) return t * 10;
  const ub = UNITS.indexOf(b);
  return t >= 2 && ub >= 1 && ub <= 9 ? t * 10 + ub : null;
}

/** One of its settings; what the manifest ships when the store on axHub does not answer. */
const SHIPPED: Readonly<Record<string, boolean | string>> = Object.freeze({ newState: 'watch', rowHeight: 'compact', askBeforeUnprotecting: true, readBack: true, owner: 'framework' });
async function setting(ctx: PluginContext, key: string): Promise<boolean | number | string> {
  try { return await ctx.settings.get(key); } catch { return SHIPPED[key] ?? ''; }
}

/** The rule that is meant: its id, its number in the list, or its name (or enough of it to be the only one). */
async function ruleOf(ctx: PluginContext, args: Json, wordsOverride?: string): Promise<{ rule: Rule; all: Listing }> {
  const ref = wordsOverride ?? str(args.id ?? args.rule ?? args.number ?? args.words);
  if (!ref) throw fail('invalid', 'Say which rule: its number or its name.');
  const all = await door<Listing>(ctx, 'list');
  const byId = all.rules.find((r) => r.id === ref);
  if (byId) return { rule: byId, all };
  const owner = str(args.owner) || String(await setting(ctx, 'owner'));
  const n = numberOf(ref);
  if (n !== null) {
    const hit = all.rules.find((r) => r.owner === owner && r.order === n);
    if (!hit) throw fail('not_available', `There is no rule ${n}. The list has ${all.rules.filter((r) => r.owner === owner).length}.`);
    return { rule: hit, all };
  }
  const want = clean(ref).replace(/^(?:the )?rule (?:called |named )?/, '');
  const exact = all.rules.filter((r) => clean(r.title) === want);
  const some = exact.length ? exact : all.rules.filter((r) => clean(r.title).includes(want));
  if (some.length === 1) return { rule: some[0]!, all };
  if (!some.length) throw fail('not_available', `No rule is called "${ref}".`);
  throw fail('invalid', `${some.length} rules match "${ref}": ${names(some)}. Say its number.`);
}

const low = (s: string): string => s.toLowerCase();
const listOf = (v: string | undefined): string[] => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : []);
/** A filter as it is kept: only the keys that are set; every value but the search and a name in lower case, "words-only" as "words". */
const filterOf = (args: Json): Filter => {
  const f: Filter = {};
  for (const k of FILTER_KEYS) {
    let v = Array.isArray(args[k]) ? (args[k] as unknown[]).map(str).filter(Boolean).join(',') : str(args[k]);
    if (k !== 'search' && k !== 'by' && k !== 'owner') v = low(v);
    if (k === 'checked' && v === 'words-only') v = 'words';
    if (v) f[k] = v;
  }
  return f;
};
/** Two filters that leave the same list. */
const sameFilter = (a: Filter, b: Filter): boolean => {
  const flat = (f: Filter) => JSON.stringify(FILTER_KEYS.filter((k) => f[k]).map((k) => [k, k === 'search' ? clean(f[k]!) : listOf(low(f[k]!)).sort().join(',')]));
  return flat(a) === flat(b);
};
/** A filter with one of its parts taken off: the whole key, or one value of it. */
function without(f: Filter, key: FilterKey, value?: string): Filter {
  const next: Filter = { ...f };
  const rest = value === undefined ? [] : listOf(f[key]).filter((v) => low(v) !== low(value));
  if (rest.length) next[key] = rest.join(','); else delete next[key];
  return next;
}

/*
 * The filters on the left. Each is a group of values; beside each value, how many rules a press on it would leave
 * (counted by the store with the search and the other filters still on). A press on a value that is on takes it off.
 */
type FilterKey = typeof FILTER_KEYS[number];
const FACETS: ReadonlyArray<{ key: FilterKey; label: string; order: readonly string[] }> = Object.freeze([
  { key: 'appliesTo', label: 'Applies to', order: ['all', 'ui', 'app', 'plugin', 'server', 'data'] },
  { key: 'state', label: 'State', order: ['on', 'watch', 'off'] },
  { key: 'checked', label: 'Checked', order: ['checked', 'words'] },
  { key: 'result', label: 'Last result', order: ['broke', 'would-break', 'passed', 'none'] },
  { key: 'by', label: 'Changed by', order: [] },
]);
const KEY_LABEL: Readonly<Record<FilterKey, string>> = Object.freeze({ search: 'Search', appliesTo: 'Applies to', state: 'State', checked: 'Checked', result: 'Last result', by: 'Changed by', owner: 'Owner', kind: 'Kind' });
const VALUE_WORDS: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  checked: { checked: 'Checked', words: 'Words only' },
  result: { broke: 'Broke it', 'would-break': 'Would have broken it', passed: 'Passed', none: 'No result yet' },
  kind: { rule: 'Rules', gate: 'Gates' },
});
const valueLabel = (key: FilterKey, v: string, states?: Listing['states']): string => (key === 'state' ? states?.[v]?.label ?? cap(v) : key === 'appliesTo' ? cap(SCOPES[v] ?? v) : VALUE_WORDS[key]?.[v] ?? v);

function facetsOf(all: Listing, filter: Filter) {
  const leaves = all.leaves ?? all.counts;
  return FACETS.map((f) => {
    const have = Object.keys(all.counts[f.key] ?? {});
    const on = listOf(filter[f.key]).map(low);
    // a value the filter names that no rule has is still listed, so it can be taken off
    const values = [...new Set([...have, ...listOf(filter[f.key]).filter((v) => !have.some((h) => low(h) === low(v)))])];
    const place = (v: string) => { const i = f.order.indexOf(v); return i < 0 ? f.order.length : i; };
    values.sort((a, b) => place(a) - place(b) || (all.counts[f.key]?.[b] ?? 0) - (all.counts[f.key]?.[a] ?? 0) || a.localeCompare(b));
    return {
      id: f.key, label: f.label,
      options: values.map((v) => {
        const isOn = on.includes(low(v));
        const count = leaves[f.key]?.[v] ?? 0;
        return { id: v, label: valueLabel(f.key, v, all.states), count, on: isOn, args: isOn ? without(filter, f.key, v) : { ...filter, [f.key]: v }, ...(count === 0 && !isOn ? { none: true } : {}) };
      }),
    };
  });
}

/** The filters in use, one chip each, with the filter a press on it leaves (that one taken off). */
function chipsOf(filter: Filter, states?: Listing['states']) {
  const chips: Array<{ id: string; key: FilterKey; value: string; label: string; args: Filter }> = [];
  for (const key of FILTER_KEYS) {
    if (!filter[key]) continue;
    if (key === 'search') { chips.push({ id: 'search', key, value: filter.search!, label: `Search: ${filter.search}`, args: without(filter, key) }); continue; }
    for (const v of listOf(filter[key])) chips.push({ id: `${key}-${clean(v).replace(/ /g, '-')}`, key, value: v, label: key === 'checked' ? valueLabel(key, v) : `${KEY_LABEL[key]}: ${valueLabel(key, v, states)}`, args: without(filter, key, v) });
  }
  return chips;
}

/** The words of a search, as the store reads them. */
const marksOf = (search: string | undefined): string[] => [...new Set(low(search ?? '').split(/\s+/).filter(Boolean))];
/** Where a search hit a rule outside its name: the words around the first hit in what it says, or in why. */
function matchOf(r: Rule, marks: readonly string[]): { where: string; snippet: string } | null {
  // the part that holds the most of the words (what it says before why), cut around the longest word found there
  const fields = ([['Says', r.text ?? ''], ['Why', r.why ?? '']] as const).map(([where, body]) => ({ where, body, found: marks.filter((w) => low(body).includes(w)) }));
  const best = fields.sort((a, b) => b.found.length - a.found.length)[0]!;
  if (!best.found.length) return null;
  const { where, body } = best;
  const at = low(body).indexOf([...best.found].sort((a, b) => b.length - a.length)[0]!);
  const from = Math.max(0, body.lastIndexOf(' ', Math.max(0, at - 40)) + 1); const to = Math.min(body.length, at + 80);
  return { where, snippet: `${from > 0 ? '… ' : ''}${body.slice(from, to).trim()}${to < body.length ? ' …' : ''}` };
}

/** A row as the list shows it. */
const rowOf = (r: Rule) => ({
  id: r.id, number: r.order, title: r.title, owner: r.owner, kind: r.kind, appliesTo: r.appliesTo, applies: appliesWords(r), state: r.state, stateLabel: r.stateLabel,
  checked: r.checked, checkedLabel: r.checked ? 'Checked' : 'Words only', last: r.tally?.last ?? null, lastAt: r.tally?.lastAt ?? '', lastBuild: r.tally?.lastBuild ?? '',
  changedBy: r.changedBy, changedAt: r.changedAt, protects: r.protects, differs: r.edited.length > 0,
});

async function viewsOf(ctx: PluginContext): Promise<View[]> {
  const t = ctx.table(VIEWS);
  const out: View[] = [...BUILT_IN];
  // with the store on axHub away, the views that are always there still are
  try {
    for (const id of [...(await t.rows())].sort()) {
      const v = await t.get(id);
      if (isObj(v) && typeof v.name === 'string' && isObj(v.filter)) out.push({ id, name: v.name, filter: filterOf(v.filter) });
    }
  } catch { return [...BUILT_IN]; }
  return out;
}
const viewNamed = (views: readonly View[], name: string): View | undefined => views.find((v) => v.id === name || clean(v.name) === clean(name));

/** Rules that disagree and plans that go against one; worked out once per version of the list. */
async function warningsOf(ctx: PluginContext, version: string): Promise<Json[]> {
  if (warned && warned.version === version) return warned.list;
  const list = (await door<{ warnings: Json[] }>(ctx, 'warnings')).warnings;
  warned = { version, list };
  return list;
}
const warningWords = (w: Json): string => (w.kind === 'same' ? `"${String(w.aTitle)}" and "${String(w.bTitle)}" say the same thing`
  : w.kind === 'plan' ? `the parked plan "${String(w.bTitle)}" goes against "${String(w.aTitle)}"` : `"${String(w.aTitle)}" and "${String(w.bTitle)}" say opposite things`);

/* ------------------------------------------------------------------ see */

type Summary = Listing['summary'] & { on: number; watch: number; off: number; brokenNow: number; wordsOnly: number; broken?: Array<{ id: string; title: string; build: string; at: string }> };
const STATUS_WORD: Readonly<Record<string, string>> = Object.freeze({ good: 'All good', broken: 'Broken', unknown: 'Not known', none: 'No rules yet' });

/**
 * The top of the screen: one sentence that answers "are we good?", a word for it (never a colour alone), the numbers
 * under it and, when a rule is broken, the press that goes to it. Counted over every rule, whatever the list is
 * filtered to. Each number carries the filter that lists exactly the rows it counts. With the store away the counts of
 * the shipped rules are still real, but no build's result is known: the line says so and "Broken now" shows no number.
 */
function topOf(all: Listing) {
  const s = all.summary as Summary;
  const known = all.source === 'store';
  const broken = known ? (s.broken ?? []) : [];
  const status = !all.total ? 'none' : !known ? 'unknown' : broken.length ? 'broken' : 'good';
  // the sentence ends with what is broken; with no results to read, that part is not known
  const line = status === 'unknown' ? s.line.replace(/,[^,]*\.$/, '. What is broken is not known until the rules store is back.') : s.line;
  const numbers = [
    { id: 'on', label: 'On', count: s.on, filter: { state: 'on' } }, { id: 'watch', label: 'Watching', count: s.watch, filter: { state: 'watch' } }, { id: 'off', label: 'Off', count: s.off, filter: { state: 'off' } },
    { id: 'broken', label: 'Broken now', count: known ? s.brokenNow : null, filter: { state: 'on', result: 'broke' }, ...(broken.length ? { alert: true } : {}) },
    { id: 'words', label: 'Words only', count: s.wordsOnly, filter: { checked: 'words', kind: 'rule' } },
  ];
  // one broken rule opens beside the list; several are listed
  const action = broken.length === 1 ? { command: 'show', args: { id: broken[0]!.id }, label: 'Open the broken rule' }
    : broken.length ? { command: 'open', args: { state: 'on', result: 'broke' }, label: `Show the ${broken.length} broken rules` } : null;
  return { status, word: STATUS_WORD[status]!, line, numbers, broken, action };
}

const open: PluginRun = async (args, ctx) => {
  const views = await viewsOf(ctx);
  // "show the broken rules": the words name a view or a state
  const said = clean(str(args.words));
  const view = str(args.view) ? viewNamed(views, str(args.view)) : said ? viewNamed(views, said) : undefined;
  if (str(args.view) && !view) throw fail('not_available', `No saved view is called "${str(args.view)}".`);
  const filter: Filter = { ...(view?.filter ?? {}), ...((STATES as readonly string[]).includes(said) ? { state: said } : {}), ...(said && !view && !(STATES as readonly string[]).includes(said) ? { search: said } : {}), ...filterOf(args) };
  const all = await door<Listing>(ctx, 'list', { ...filter, also: views.map((v) => v.filter) });
  lastFilter = filter;
  // a filter that is one of the views, however it was put together, is that view
  const shownView = view ?? views.find((v) => sameFilter(v.filter, filter));
  const marks = marksOf(filter.search);
  const chips = chipsOf(filter, all.states);
  let warnings: Json[] = []; let undo: Json | null = null; let waiting = 0;
  if (all.source === 'store') {
    warnings = await warningsOf(ctx, all.version);
    undo = (await door<{ entry: Json | null }>(ctx, 'undoable')).entry;
    waiting = (await door<{ proposals: Json[] }>(ctx, 'proposals', { state: 'waiting' })).proposals.length;
  }
  const top = topOf(all);
  const s = all.summary;
  const filtered = Object.keys(filter).length > 0;
  return {
    screen: 'rules', title: 'Rules', source: all.source, version: all.version,
    // the shipped defaults are in force while the store cannot be reached: the list can be read and nothing can be changed
    ...(all.source !== 'store' ? { readOnly: true, notice: `The rules store cannot be reached, so the rules the framework ships are in force and shown here. Nothing can be changed until it is back. (${all.reason ?? 'no answer'})` } : {}),
    summary: s, top, numbers: top.numbers,
    filter, view: shownView?.id ?? null, counts: all.counts, states: all.states, total: all.total, shown: all.rules.length,
    rows: all.rules.map((r) => ({ ...rowOf(r), ...(marks.length ? { match: matchOf(r, marks) } : {}) })),
    // the left side: search as it is typed (over names, text and why; `marks` are the words to mark), the filters with
    // what each would leave, and the saved views; above the list, a chip per filter in use
    search: { value: filter.search ?? '', args: without(filter, 'search'), marks, label: 'Search the rules', placeholder: 'Search names, text and why' },
    facets: facetsOf(all, filter), chips, clear: chips.length ? { args: {}, label: 'Clear all' } : null,
    views: views.map((v, i) => ({ ...v, count: all.also?.[i] ?? null, on: shownView?.id === v.id })),
    canSave: filtered && !shownView,
    rowHeight: String(await setting(ctx, 'rowHeight')),
    warnings: warnings.map((w) => ({ ...w, words: warningWords(w) })), proposalsWaiting: waiting,
    undo: undo ? { rule: undo.rule, title: undo.title, action: undo.action, at: undo.at, label: `Undo: ${String(undo.action)} "${String(undo.title)}"` } : null,
    empty: all.rules.length ? null : filtered ? `No rule matches${filter.search ? ` "${filter.search}"` : ''}${chips.length > (filter.search ? 1 : 0) ? ' with these filters' : ''}. Take a filter off, or search for something else.` : 'There are no rules yet. Say "new rule", then what it says.',
    said: filtered ? (all.rules.length ? `${count(all.rules.length, 'rule')} of ${all.total}: ${names(all.rules)}.` : 'No rule matches.') : `${top.line}${waiting ? ` ${count(waiting, 'proposed rule waits', 'proposed rules wait')} for your answer.` : ''}${warnings.length ? ` ${count(warnings.length, 'warning')}: say "which rules disagree".` : ''}`,
  };
};

const summary: PluginRun = async (_args, ctx) => {
  const all = await door<Listing>(ctx, 'list');
  const top = topOf(all);
  return { summary: all.summary, top, source: all.source, said: top.line };
};

const find: PluginRun = async (args, ctx) => {
  const search = str(args.search ?? args.words);
  if (!search) throw fail('invalid', 'Say what to look for: "find rules about credentials".');
  return open({ ...args, words: undefined, search }, ctx);
};

const show: PluginRun = async (args, ctx) => {
  const { rule } = await ruleOf(ctx, args);
  const d = await door<{ source: string; rule: Rule; versions: Json[]; results: Json[]; warnings: Json[]; previous: string | null; next: string | null }>(ctx, 'get', { id: rule.id });
  const history = d.source === 'store' ? (await door<{ history: Json[] }>(ctx, 'history', { id: rule.id, limit: 50 })).history : [];
  const t = d.rule.tally;
  // a rule shown is the rule open on the screen too (beside the list, or its own page on a phone); the screen itself
  // reads it with `keep: false`
  if (args.keep !== false) await openOnScreen(ctx, d.rule.id);
  const did = t?.last ? ` Last build ${t.lastBuild}: ${t.last === 'passed' ? 'passed' : t.last === 'broke' ? 'broke it' : 'would have broken it'}.` : '';
  return {
    screen: 'rule', rule: { ...rowOf(d.rule), text: d.rule.text, why: d.rule.why, checks: d.rule.checks, source: d.rule.source, edited: d.rule.edited, tally: t },
    // exactly what a build is given
    reads: `${d.rule.title}: ${d.rule.text}`,
    versions: d.versions, results: d.results, history, warnings: d.warnings.map((w) => ({ ...w, words: warningWords(w) })), previous: d.previous, next: d.next, readOnly: d.source !== 'store',
    said: `Rule ${d.rule.order}, ${d.rule.title}. ${d.rule.stateLabel}, ${d.rule.checked ? 'checked by CI' : 'words only'}, applies to ${appliesWords(d.rule)}. It says: ${d.rule.text}${d.rule.why ? ` Why: ${d.rule.why}` : ''}${did}`,
  };
};

const unchecked: PluginRun = async (_args, ctx) => {
  // rules, not gates: a gate is enforced by the code that reads it
  const all = await door<Listing>(ctx, 'list', { checked: 'words', kind: 'rule' });
  lastFilter = { checked: 'words', kind: 'rule' };
  return { rows: all.rules.map(rowOf), total: all.total, said: all.rules.length ? `${count(all.rules.length, 'rule has', 'rules have')} no check, so a build can miss ${all.rules.length === 1 ? 'it' : 'them'}: ${names(all.rules, 30)}.` : 'Every rule has a check.' };
};

const broken: PluginRun = async (_args, ctx) => {
  const all = await door<Listing>(ctx, 'list', { state: 'on', result: 'broke' });
  lastFilter = { state: 'on', result: 'broke' };
  return { rows: all.rules.map(rowOf), said: all.rules.length ? `${count(all.rules.length, 'rule is', 'rules are')} broken now: ${all.rules.map((r) => `${r.order}, ${r.title} (build ${r.tally?.lastBuild ?? 'unknown'})`).join('; ')}.` : 'No rule is broken.' };
};

/* ------------------------------------------------------------------ change */

/** What a new rule is made of, from a form (title, text, …) or from what was said (the first sentence is its name). */
async function draftOf(ctx: PluginContext, args: Json): Promise<Json> {
  const words = str(args.words);
  let title = str(args.title); let text = str(args.text);
  if (!title && !text && words) {
    const cut = words.search(/[.:]\s|\s(?:it says|which says|that says|saying)\s/);
    title = cap((cut > 0 ? words.slice(0, cut) : words.split(' ').slice(0, 8).join(' ')).trim());
    text = cap((cut > 0 ? words.slice(cut).replace(/^[.:]\s|^\s(?:it says|which says|that says|saying)\s/, '') : words).trim());
    // what was said comes without its full stop
    if (text && !/[.!?]$/.test(text)) text += '.';
  }
  if (!title || !text) throw fail('invalid', 'A rule has a name and what it says. Say "new rule", then the rule.');
  const state = str(args.state) || String(await setting(ctx, 'newState'));
  return { title, text, why: str(args.why), appliesTo: Array.isArray(args.appliesTo) ? args.appliesTo : str(args.appliesTo) || 'all', state, ...(str(args.owner) ? { owner: str(args.owner) } : {}), ...(str(args.kind) ? { kind: str(args.kind) } : {}) };
}

async function saveRule(ctx: PluginContext, rule: Json) {
  const made = (await door<{ rule: Rule }>(ctx, 'add', { rule })).rule;
  draft = null; warned = null;
  ctx.emit('rule.added', { id: made.id, title: made.title, state: made.state });
  return { rule: rowOf(made), added: made.id, said: `Saved as rule ${made.order}, ${made.title}. It is ${made.stateLabel === 'Watch' ? 'on Watch: it says what it would stop and stops nothing yet' : made.stateLabel.toLowerCase()}. Say "undo the rule change" to take it back.` };
}

const add: PluginRun = async (args, ctx) => {
  const rule = await draftOf(ctx, args);
  const warnings = (await door<{ warnings: Json[] }>(ctx, 'warnings', { draft: { title: rule.title, text: rule.text } })).warnings.map((w) => ({ ...w, words: warningWords({ ...w, aTitle: w.a === '(draft)' ? rule.title : w.aTitle, bTitle: w.b === '(draft)' ? rule.title : w.bTitle }) }));
  // a form sends its fields and is saved; a spoken rule is read back first, with what it would clash with
  const spoken = !str(args.title) && !!str(args.words);
  if (args.confirm === true || (!spoken && args.preview !== true) || (spoken && (await setting(ctx, 'readBack')) === false)) return { ...(await saveRule(ctx, rule)), warnings };
  draft = { rule, at: Date.now() };
  const warn = warnings.length ? ` Careful: ${warnings.map((w) => w.words).join('; ')}.` : '';
  return { draft: rule, reads: `${String(rule.title)}: ${String(rule.text)}`, warnings, needsConfirm: true, said: `New rule: ${String(rule.title)}. It says: ${String(rule.text)} It applies to ${appliesWords({ appliesTo: [String(rule.appliesTo)] })} and starts ${rule.state === 'watch' ? 'on Watch' : String(rule.state)}.${warn} Say "save the rule" to keep it, or "discard the rule".` };
};

const save: PluginRun = async (_args, ctx) => {
  if (!draft || Date.now() - draft.at > 10 * WAIT_MS) { draft = null; throw fail('not_available', 'No new rule is waiting to be saved. Say "new rule", then the rule.'); }
  return saveRule(ctx, draft.rule);
};

const discard: PluginRun = async () => {
  if (!draft) throw fail('not_available', 'No new rule is waiting.');
  const title = String(draft.rule.title);
  draft = null;
  return { discarded: title, said: `Discarded "${title}". Nothing was saved.` };
};

const change: PluginRun = async (args, ctx) => {
  // by voice: "change rule 13 to say <text>", "rename rule 13 to <name>"
  let ref: string | undefined; const patch: Json = {};
  for (const k of ['title', 'text', 'why', 'appliesTo', 'state', 'kind', 'checks', 'value']) if (args[k] !== undefined) patch[k] = args[k];
  if (isObj(args.patch)) Object.assign(patch, args.patch);
  const words = str(args.words);
  if (!Object.keys(patch).length && words) {
    const says = words.match(/^(.+?) to say (.+)$/); const named = words.match(/^(.+?) to (.+)$/);
    if (says) { ref = says[1]; patch.text = cap(says[2]!); } else if (named) { ref = named[1]; patch.title = cap(named[2]!); }
  }
  if (!Object.keys(patch).length) throw fail('invalid', 'Say what to change: "change rule 13 to say …", or "rename rule 13 to …".');
  const { rule } = await ruleOf(ctx, args, ref);
  const next = (await door<{ rule: Rule }>(ctx, 'change', { id: rule.id, patch })).rule;
  warned = null;
  ctx.emit('rule.changed', { id: next.id, fields: Object.keys(patch) });
  return { rule: rowOf(next), changed: Object.keys(patch), said: `Changed ${Object.keys(patch).join(' and ')} of rule ${next.order}, ${next.title}. Say "undo the rule change" to take it back.` };
};

const copy: PluginRun = async (args, ctx) => {
  const { rule } = await ruleOf(ctx, args);
  const made = (await door<{ rule: Rule }>(ctx, 'copy', { id: rule.id })).rule;
  warned = null;
  ctx.emit('rule.added', { id: made.id, title: made.title, state: made.state });
  return { rule: rowOf(made), added: made.id, said: `Copied to rule ${made.order}, ${made.title}. The copy is off until you change it and turn it on.` };
};

const move: PluginRun = async (args, ctx) => {
  // "move rule 13 to 2", "move rule 13 up", "… down", "… first", "… last"
  const words = str(args.words);
  const m = words.match(/^(.+?) (?:to (?:place |number |position )?(.+)|(up|down|first|last|to the top|to the bottom))$/);
  const { rule, all } = await ruleOf(ctx, args, m ? m[1] : undefined);
  const mine = all.rules.filter((r) => r.owner === rule.owner).length;
  const where = m?.[3] ?? '';
  const to = args.to !== undefined ? Number(args.to) : where === 'up' ? rule.order - 1 : where === 'down' ? rule.order + 1 : where === 'first' || where === 'to the top' ? 1 : where === 'last' || where === 'to the bottom' ? mine : m?.[2] ? numberOf(m[2]) : null;
  if (to === null || !Number.isInteger(to)) throw fail('invalid', 'Say where to: "move rule 13 to 2", or up, down, first or last.');
  const place = Math.max(1, Math.min(mine, to));
  if (place === rule.order) return { rule: rowOf(rule), moved: false, said: `${rule.title} is already ${place === 1 ? 'first' : place === mine ? 'last' : `at ${place}`}.` };
  const next = (await door<{ rule: Rule }>(ctx, 'move', { id: rule.id, to: place })).rule;
  ctx.emit('rule.changed', { id: next.id, fields: ['order'] });
  return { rule: rowOf(next), moved: true, from: rule.order, to: next.order, said: `Moved ${next.title} from ${rule.order} to ${next.order}.` };
};

/** Switching off or deleting a rule that protects something is asked first, and says what is no longer protected. */
async function asksFirst(ctx: PluginContext, args: Json, command: 'off' | 'remove', rule: Rule): Promise<Json | null> {
  if (args.confirm === true || !rule.protects || rule.state === 'off' || (await setting(ctx, 'askBeforeUnprotecting')) === false) return null;
  pending = { command, id: rule.id, at: Date.now() };
  const what = command === 'off' ? 'Turning it off' : 'Deleting it';
  return { rule: rowOf(rule), needsConfirm: true, protects: rule.protects, said: `Rule ${rule.order}, ${rule.title}, protects ${rule.protects}. ${what} means nothing protects that any more. Say "confirm the rule change" to go ahead.` };
}

async function setState(ctx: PluginContext, args: Json, state: 'on' | 'watch' | 'off') {
  const words = str(args.words).replace(/ on watch$/, '');
  const { rule } = await ruleOf(ctx, args, words || undefined);
  if (rule.state === state) return { rule: rowOf(rule), changed: false, said: `Rule ${rule.order}, ${rule.title}, is already ${state === 'watch' ? 'on Watch' : state}.` };
  if (state === 'off') { const ask = await asksFirst(ctx, args, 'off', rule); if (ask) return ask; }
  // before a rule goes from Watch to On: what it would have caught in the last builds
  const caught = state === 'on' && rule.state === 'watch' ? (await door<{ results: Json[] }>(ctx, 'results', { id: rule.id, limit: 50 })).results.filter((r) => r.result === 'would-break') : [];
  const next = (await door<{ rule: Rule }>(ctx, 'change', { id: rule.id, patch: { state } })).rule;
  pending = null; warned = null;
  ctx.emit('rule.changed', { id: next.id, fields: ['state'], state });
  const does = state === 'on' ? 'it stops a build that breaks it' : state === 'watch' ? 'it says what it would have stopped and stops nothing' : 'it does nothing';
  const would = caught.length ? ` On Watch it would have stopped ${count(caught.length, 'build')}: ${caught.slice(0, 5).map((r) => String(r.build)).join(', ')}.` : '';
  return { rule: rowOf(next), changed: true, from: rule.state, state, caught, said: `Rule ${next.order}, ${next.title}, is now ${state === 'watch' ? 'on Watch' : state}: ${does}.${would} Say "undo the rule change" to take it back.` };
}
const on: PluginRun = (args, ctx) => setState(ctx, args, 'on');
const watch: PluginRun = (args, ctx) => setState(ctx, args, 'watch');
const off: PluginRun = (args, ctx) => setState(ctx, args, 'off');

const remove: PluginRun = async (args, ctx) => {
  const { rule } = await ruleOf(ctx, args);
  const ask = await asksFirst(ctx, args, 'remove', rule);
  if (ask) return ask;
  await door(ctx, 'remove', { id: rule.id });
  pending = null; warned = null;
  ctx.emit('rule.removed', { id: rule.id, title: rule.title });
  return { removed: rule.id, title: rule.title, said: `Deleted rule ${rule.order}, ${rule.title}. Say "undo the rule change" to bring it back.` };
};

const confirm: PluginRun = async (_args, ctx) => {
  const p = pending;
  if (!p || Date.now() - p.at > WAIT_MS) { pending = null; throw fail('not_available', 'Nothing is waiting for a yes.'); }
  pending = null;
  return p.command === 'off' ? setState(ctx, { id: p.id, confirm: true }, 'off') : remove({ id: p.id, confirm: true }, ctx);
};

const undo: PluginRun = async (_args, ctx) => {
  const r = await door<{ undone: Json | null; rule: Rule | null }>(ctx, 'undo');
  if (!r.undone) return { undone: null, said: 'There is no change to take back.' };
  warned = null;
  ctx.emit('rule.undone', { id: r.undone.rule, action: r.undone.action });
  const what: Record<string, string> = { added: 'It is gone again', copied: 'The copy is gone', accepted: 'It is as it was before the proposal', imported: 'It is as it was before the import', removed: 'It is back', state: `It is ${r.rule ? (r.rule.state === 'watch' ? 'on Watch' : r.rule.state) : 'back'} again`, moved: `It is back at ${r.rule?.order ?? 'its place'}` };
  return { undone: r.undone, rule: r.rule, said: `Took back: ${String(r.undone.action)} "${String(r.undone.title)}". ${what[String(r.undone.action)] ?? 'It is as it was'}.` };
};

const reset: PluginRun = async (args, ctx) => {
  const { rule } = await ruleOf(ctx, args, str(args.words).replace(/ back on its default$/, '') || undefined);
  if (!rule.edited.length) return { rule: rowOf(rule), changed: false, said: rule.source === 'brett' ? `${rule.title} is your own rule: it has no default to go back to.` : `${rule.title} is already as the framework ships it.` };
  const next = (await door<{ rule: Rule }>(ctx, 'reset', { id: rule.id, ...(Array.isArray(args.fields) ? { fields: args.fields } : {}) })).rule;
  warned = null;
  ctx.emit('rule.changed', { id: next.id, fields: rule.edited });
  return { rule: rowOf(next), changed: true, said: `Rule ${next.order}, ${next.title}, is back as the framework ships it (${rule.edited.join(', ')}). Say "undo the rule change" to take it back.` };
};

/* ------------------------------------------------------------------ history */

const when = (at: unknown): string => { const d = new Date(String(at)); return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 16).replace('T', ' '); };

const history: PluginRun = async (args, ctx) => {
  const one = str(args.id ?? args.rule ?? args.words) ? (await ruleOf(ctx, args)).rule : null;
  const list = (await door<{ history: Json[] }>(ctx, 'history', { ...(one ? { id: one.id } : {}), limit: Number(args.limit) || 50 })).history;
  const lines = list.slice(0, 5).map((h) => `${String(h.by)} ${String(h.action)} "${String(h.title)}" (${when(h.at)})`);
  return { rule: one ? rowOf(one) : null, history: list, said: list.length ? `${count(list.length, 'change')}${one ? ` to ${one.title}` : ''}. Latest first: ${lines.join('; ')}.` : one ? `${one.title} has not been changed since it was written down.` : 'No rule has been changed yet.' };
};

const compare: PluginRun = async (args, ctx) => {
  const { rule } = await ruleOf(ctx, args);
  const versions = (await door<{ versions: Array<{ v: number }> }>(ctx, 'versions', { id: rule.id })).versions;
  if (versions.length < 2) return { rule: rowOf(rule), versions, fields: [], said: `${rule.title} has one version: it has not been changed.` };
  // none named = the last change: the version before against the one now
  const b = Number(args.b) || versions[versions.length - 1]!.v; const a = Number(args.a) || b - 1;
  const d = await door<{ a: Json; b: Json; fields: Array<{ field: string }> }>(ctx, 'compare', { id: rule.id, a, b });
  return { rule: rowOf(rule), versions, a: d.a, b: d.b, fields: d.fields, said: d.fields.length ? `Between version ${a} and ${b} of ${rule.title}, ${d.fields.map((f) => f.field).join(' and ')} changed.` : `Versions ${a} and ${b} of ${rule.title} are the same.` };
};

const revert: PluginRun = async (args, ctx) => {
  // "restore rule 13 to version 2", "put rule 13 back to version 2"
  const m = str(args.words).match(/^(.+?) (?:back )?to version (.+)$/);
  const { rule } = await ruleOf(ctx, args, m ? m[1] : undefined);
  const v = Number(args.v ?? args.version) || (m ? numberOf(m[2]!) : null);
  if (!v) throw fail('invalid', 'Say which version: "restore rule 13 to version 2".');
  const next = (await door<{ rule: Rule }>(ctx, 'revert', { id: rule.id, v })).rule;
  warned = null;
  ctx.emit('rule.changed', { id: next.id, fields: ['version'] });
  return { rule: rowOf(next), version: v, said: `Rule ${next.order}, ${next.title}, is back as it was in version ${v}. Say "undo the rule change" to take it back.` };
};

const results: PluginRun = async (args, ctx) => {
  const one = str(args.id ?? args.rule ?? args.words) ? (await ruleOf(ctx, args)).rule : null;
  const list = (await door<{ results: Json[] }>(ctx, 'results', { ...(one ? { id: one.id } : {}), limit: Number(args.limit) || 50 })).results;
  const n = (k: string) => list.filter((r) => r.result === k).length;
  const brokeBy = list.filter((r) => r.result === 'broke').slice(0, 5).map((r) => String(r.build));
  return { rule: one ? rowOf(one) : null, results: list, passed: n('passed'), broke: n('broke'), wouldBreak: n('would-break'),
    said: list.length ? `Of the last ${count(list.length, 'result')}${one ? ` for ${one.title}` : ''}: ${n('passed')} passed, ${n('broke')} broke it, ${n('would-break')} would have broken it.${brokeBy.length ? ` Broke it: ${brokeBy.join(', ')}.` : ''}` : one ? (one.checked ? `No build has reported on ${one.title} yet.` : `${one.title} is words only: no check reports on it.`) : 'No build has reported a result yet.' };
};

const warnings: PluginRun = async (_args, ctx) => {
  warned = null;
  const all = await door<Listing>(ctx, 'list');
  const list = (await warningsOf(ctx, all.version)).map((w) => ({ ...w, words: warningWords(w) }));
  const plans = (await door<{ plans: Json[] }>(ctx, 'plans')).plans.length;
  return { warnings: list, plans, said: list.length ? `${count(list.length, 'warning')}: ${list.slice(0, 5).map((w) => w.words).join('; ')}.` : `No two rules say the same or the opposite${plans ? `, and none of the ${count(plans, 'parked plan')} goes against a rule` : '. No parked plans have been told to the rules yet, so none was checked'}.` };
};

/* ------------------------------------------------------------------ proposals */

const propose: PluginRun = async (args, ctx) => {
  const from = str(args.from) || 'someone at the console';
  const target = str(args.target);
  const body: Json = target ? { from, kind: str(args.kind) || 'change', target, patch: isObj(args.patch) ? args.patch : {}, why: str(args.why) } : { from, kind: 'add', rule: isObj(args.rule) ? args.rule : await draftOf(ctx, args), why: str(args.why) };
  const p = (await door<{ proposal: Json }>(ctx, 'propose', body)).proposal;
  ctx.emit('proposal.waiting', { id: p.id, from });
  return { proposal: p, said: `Proposed by ${from}. It changes nothing until Brett says yes: say "proposed rules" to hear it.` };
};

const proposalWords = (p: Json): string => (p.kind === 'add' ? `a new rule from ${String(p.from)}: ${String((p.rule as Json | undefined)?.title ?? '')}. It says: ${String((p.rule as Json | undefined)?.text ?? '')}`
  : p.kind === 'remove' ? `${String(p.from)} wants "${String(p.target)}" deleted` : `${String(p.from)} wants to change ${Object.keys((p.patch as Json | undefined) ?? {}).join(' and ')} of "${String(p.target)}"`) + (p.why ? ` Why: ${String(p.why)}` : '');

const proposals: PluginRun = async (args, ctx) => {
  const list = (await door<{ proposals: Json[] }>(ctx, 'proposals', str(args.state) ? { state: str(args.state) } : {})).proposals;
  const waiting = list.filter((p) => p.state === 'waiting');
  return { proposals: list, waiting: waiting.length, said: waiting.length ? `${count(waiting.length, 'proposal waits', 'proposals wait')} for your answer. The oldest is ${proposalWords(waiting[waiting.length - 1]!)} Say "accept the proposal" or "decline the proposal".` : 'No proposed rule is waiting.' };
};

/** The proposal an answer is for: the one named, else the oldest that waits. */
async function proposalOf(ctx: PluginContext, args: Json): Promise<Json> {
  const waiting = (await door<{ proposals: Json[] }>(ctx, 'proposals', { state: 'waiting' })).proposals;
  const ref = str(args.id ?? args.words);
  const n = ref ? numberOf(ref) : null;
  const hit = ref ? waiting.find((p) => p.id === ref || (n !== null && Number(String(p.id).slice(1)) === n)) : waiting[waiting.length - 1];
  if (!hit) throw fail('not_available', ref ? `No waiting proposal is called "${ref}".` : 'No proposed rule is waiting.');
  return hit;
}

const accept: PluginRun = async (args, ctx) => {
  const p = await proposalOf(ctx, args);
  const r = await door<{ proposal: Json; rule: Rule | null }>(ctx, 'accept', { id: p.id });
  warned = null;
  ctx.emit('proposal.answered', { id: p.id, answer: 'accepted' });
  return { proposal: r.proposal, rule: r.rule ? rowOf(r.rule) : null, said: r.rule && p.kind === 'add' ? `Accepted. It is rule ${r.rule.order}, ${r.rule.title}, on Watch: it says what it would stop and stops nothing until you turn it on.` : 'Accepted. The change is made. Say "undo the rule change" to take it back.' };
};

const decline: PluginRun = async (args, ctx) => {
  const p = await proposalOf(ctx, { ...args, words: str(args.words).replace(/ because .*$/, '') });
  const note = str(args.note) || (str(args.words).match(/ because (.+)$/)?.[1] ?? '');
  const r = await door<{ proposal: Json }>(ctx, 'decline', { id: p.id, note });
  ctx.emit('proposal.answered', { id: p.id, answer: 'declined' });
  return { proposal: r.proposal, said: `Declined${note ? `: ${note}` : ''}. Nothing was changed.` };
};

/* ------------------------------------------------------------------ file */

const exportRules: PluginRun = async (_args, ctx) => {
  const file = (await door<{ file: Json & { rules: unknown[] } }>(ctx, 'export')).file;
  return { file, name: `rules-${String(file.exportedAt).slice(0, 10)}.json`, said: `${count(file.rules.length, 'rule')} exported.` };
};

const importRules: PluginRun = async (args, ctx) => {
  if (!isObj(args.file)) throw fail('invalid', 'Pick the rules file to bring in (one that Export made).');
  const r = await door<{ add: Json[]; change: Json[]; same: string[]; problems: string[]; applied: boolean }>(ctx, 'import', { file: args.file, apply: args.apply === true });
  if (r.applied) { warned = null; ctx.emit('rule.changed', { imported: true, added: r.add.length, changed: r.change.length }); }
  const what = `${count(r.add.length, 'new rule')}, ${count(r.change.length, 'rule')} changed, ${r.same.length} the same`;
  return { ...r, said: r.problems.length ? `That file cannot be brought in: ${r.problems.slice(0, 3).join('; ')}.` : r.applied ? `Imported: ${what}. Nothing was deleted.` : `This file would bring in ${what}; nothing is deleted. Nothing has changed yet: import it with apply to go ahead.` };
};

/* ------------------------------------------------------------------ saved views */

const views: PluginRun = async (_args, ctx) => {
  const list = await viewsOf(ctx);
  return { views: list, said: `Views: ${list.map((v) => v.name).join(', ')}.` };
};

const viewSave: PluginRun = async (args, ctx) => {
  const name = str(args.name ?? args.words).slice(0, 60);
  const id = clean(name).replace(/ /g, '-').slice(0, 40);
  if (!id || !/^[a-z0-9]/.test(id)) throw fail('invalid', 'Give the view a name: "save this view as credentials".');
  if (BUILT_IN.some((v) => v.id === id)) throw fail('invalid', `"${name}" is one of the views that are always there. Pick another name.`);
  const filter = isObj(args.filter) ? filterOf(args.filter) : lastFilter;
  if (!Object.keys(filter).length) throw fail('invalid', 'There is no search or filter to save. Search or filter the rules first.');
  await ctx.table(VIEWS).put(id, { name: cap(name), filter, savedAt: new Date().toISOString() });
  return { view: { id, name: cap(name), filter }, said: `Saved the view "${cap(name)}". Say "show the ${name} rules" to open it.` };
};

const viewDelete: PluginRun = async (args, ctx) => {
  const name = str(args.id ?? args.name ?? args.words);
  const v = viewNamed(await viewsOf(ctx), name);
  if (!v) throw fail('not_available', `No saved view is called "${name}".`);
  if (v.builtIn) throw fail('invalid', `"${v.name}" is always there and cannot be deleted.`);
  await ctx.table(VIEWS).delete(v.id);
  return { deleted: v.id, said: `Deleted the view "${v.name}".` };
};

/* ------------------------------------------------------------------ filters by voice */

const KEY_WORDS: Readonly<Record<string, FilterKey>> = Object.freeze({
  search: 'search', state: 'state', 'applies to': 'appliesTo', applies: 'appliesTo', appliesto: 'appliesTo', checked: 'checked', 'words only': 'checked',
  'last result': 'result', result: 'result', 'changed by': 'by', by: 'by', who: 'by', 'who changed it': 'by', owner: 'owner', kind: 'kind',
});

/** "filter the rules by words only": the value named goes on (or, already on, comes off), on top of what is in use. */
const filterBy: PluginRun = async (args, ctx) => {
  const key = str(args.key) ? KEY_WORDS[clean(str(args.key))] : undefined;
  const said = clean(str(args.value ?? args.words)).replace(/^(?:the )?rules? (?:that are |that were |for |with )?/, '');
  if (!said) throw fail('invalid', 'Say what to filter by: "filter the rules by words only", "by screens", "by broke it".');
  const now = await open({ ...lastFilter }, ctx) as Json & { facets: ReturnType<typeof facetsOf> };
  const hits = now.facets.filter((f) => !key || f.id === key).flatMap((f) => f.options.filter((o) => clean(o.label) === said || clean(o.id) === said).map((o) => ({ f, o })));
  if (!hits.length) throw fail('not_available', `No filter is called "${str(args.value ?? args.words)}". The filters are: ${now.facets.map((f) => `${f.label} (${f.options.map((o) => o.label).join(', ')})`).join('; ')}.`);
  const { f, o } = hits[0]!;
  const r = await open({ ...o.args }, ctx) as Json;
  return { ...r, said: `${f.label}: ${o.label} is ${o.on ? 'off' : 'on'}. ${String(r.said)}` };
};

/** "take off the state filter", "clear the rule search": one filter in use comes off; the rest stay. */
const filterOff: PluginRun = async (args, ctx) => {
  // "clear the rule search" names nothing: it is the search
  const said = clean(str(args.key ?? args.words)).replace(/^the /, '').replace(/ filter$/, '') || 'search';
  const key = KEY_WORDS[said];
  if (!key) throw fail('invalid', 'Say which filter to take off: the search, state, applies to, checked, last result or changed by.');
  if (!lastFilter[key]) return { changed: false, said: key === 'search' ? 'There is no search to clear.' : `No ${KEY_LABEL[key].toLowerCase()} filter is on.` };
  const r = await open({ ...without(lastFilter, key, str(args.value) || undefined) }, ctx) as Json;
  return { ...r, changed: true, said: `${key === 'search' ? 'Cleared the search' : `Took the ${KEY_LABEL[key].toLowerCase()} filter off`}. ${String(r.said)}` };
};

/** Every filter and the search off: every rule again. */
const filterClear: PluginRun = async (_args, ctx) => {
  const had = Object.keys(lastFilter).length;
  const r = await open({}, ctx) as Json;
  return { ...r, changed: had > 0, said: `${had ? 'Every filter is off.' : 'No filter was on.'} ${String(r.said)}` };
};

/* ------------------------------------------------------------------ the screen (panes@1) */

/*
 * The Rules screen is the framework's panes@1 shape: the filters on the left, the list in the middle, the opened rule
 * on the right; on a phone, pages (the list, a rule as its own page with a way back, the filters in a sheet). The
 * engine works the shape out; this plugin keeps what Brett set (each part's width, which are folded) as one row of its
 * own table on axHub, and remembers while it runs which rule is open and whether the sheet is up (not data: a restart
 * opens on the list). What goes inside each part is drawn from the same answers the commands above give.
 */
const LAYOUT = 'layout';
const LAYOUT_ROW = 'panes';
const PART_WORDS: Readonly<Record<string, 'side' | 'list' | 'detail'>> = Object.freeze({
  side: 'side', filters: 'side', filter: 'side', 'the filters': 'side',
  list: 'list', 'the list': 'list', rules: 'list', 'the rules': 'list', 'rules list': 'list', 'the rules list': 'list',
  detail: 'detail', rule: 'detail', 'the rule': 'detail', 'opened rule': 'detail', 'the opened rule': 'detail', 'open rule': 'detail',
});
const PART_LABEL: Readonly<Record<string, string>> = Object.freeze({ side: 'the filters', list: 'the list', detail: 'the opened rule' });
let opened: string | null = null;
let sheet = false;

const panesOf = (ctx: PluginContext) => ctx.engines.get('panes');
type PanesState = ReturnType<ReturnType<typeof panesOf>['normalizePanes']>;

/** What Brett set, read from axHub; the shipped shape when the store does not answer. */
async function panesState(ctx: PluginContext): Promise<PanesState> {
  const P = panesOf(ctx);
  let saved: unknown = null;
  try { saved = await ctx.table(LAYOUT).get(LAYOUT_ROW); } catch { saved = null; }
  return { ...P.normalizePanes(saved), open: opened, sheet };
}
/** Keep the new shape: the widths and folds on axHub, what is open here. */
async function keepPanes(ctx: PluginContext, s: PanesState): Promise<void> {
  opened = s.open; sheet = s.sheet;
  try { await ctx.table(LAYOUT).put(LAYOUT_ROW, panesOf(ctx).savedPanes(s)); } catch {
    throw fail('not_available', 'axHub did not answer, so the new layout could not be kept. Try again in a moment.');
  }
}
function partOf(args: Json, sized = false): 'side' | 'list' | 'detail' {
  const said = clean(str(args.part ?? args.words)).replace(/ (?:pane|part|panel|column)$/, '');
  const part = PART_WORDS[said];
  if (!part) throw fail('invalid', 'Say which part: the filters, the list or the opened rule.');
  if (sized && part === 'list') throw fail('invalid', 'The list takes the room the other two leave: make the filters or the opened rule wider or narrower instead.');
  return part;
}

/** The rule open on the screen now. Only a folded opened part, unfolded by it, is written to axHub. */
async function openOnScreen(ctx: PluginContext, id: string): Promise<void> {
  const P = panesOf(ctx);
  const s = await panesState(ctx);
  const next = P.openPaneItem(s, id);
  opened = next.open; sheet = next.sheet;
  if (JSON.stringify(P.savedPanes(s)) !== JSON.stringify(P.savedPanes(next))) await keepPanes(ctx, next).catch(() => undefined);
}

const screen: PluginRun = async (args, ctx) => {
  const P = panesOf(ctx);
  const width = Number(args.width);
  let state = await panesState(ctx);
  const listing = await open({ ...lastFilter }, ctx) as Json & { rows: Array<Json & { id: string }> };
  // the opened rule went away (deleted, or filtered out of a list it is no longer in): the list is drawn without it
  let rule: Json | null = null;
  if (state.open) {
    try { rule = await show({ id: state.open, keep: false }, ctx) as Json; } catch { state = P.openPaneItem(state, null); opened = null; }
  }
  const layout = P.panesLayout(state, Number.isFinite(width) ? width : 0);
  const rules = P.DEFAULT_PANES_RULES;
  return {
    $axf: P.PANES_CONTRACT, kind: 'panes', screen: 'rules', title: 'Rules', layout,
    limits: { side: rules.side, detail: rules.detail, listMin: rules.listMin, step: rules.step },
    parts: { side: { label: 'Filters' }, list: { label: 'Rules' }, detail: { label: rule ? String((rule.rule as Json).title) : 'Rule' } },
    list: listing, rule,
    // the search and the filters in use, as the page keeps them in its address: a link, or the back button, opens
    // this very list again
    address: listing.filter,
    said: layout.mode === 'pages'
      ? (layout.page === 'detail' ? `Rule ${String((rule?.rule as Json | undefined)?.number ?? '')} is open. Say "back to the rules" for the list.` : `${String(listing.said)}${layout.sheet ? ' The filters are up.' : ''}`)
      : `${String(listing.said)}${rule ? ` Rule ${String((rule.rule as Json).number)} is open beside the list.` : ''}`,
  };
};

/** Show a part by voice or a press: wider / narrower by a step, or to a width (a drag let go). */
const sizeBy = (sign: 1 | -1): PluginRun => async (args, ctx) => {
  const P = panesOf(ctx);
  const part = partOf(args, true) as 'side' | 'detail';
  const s = await panesState(ctx);
  const next = P.nudgePane(s, part, sign * P.DEFAULT_PANES_RULES.step);
  await keepPanes(ctx, next);
  const at = next[part].width === s[part].width && !s[part].folded ? (sign > 0 ? ' It is as wide as it goes.' : ' It is as narrow as it goes.') : '';
  return { part, width: next[part].width, said: `Made ${PART_LABEL[part]} ${sign > 0 ? 'wider' : 'narrower'}.${at}` };
};
const resize: PluginRun = async (args, ctx) => {
  const P = panesOf(ctx);
  const part = partOf(args, true) as 'side' | 'detail';
  const width = Number(args.width);
  if (!Number.isFinite(width)) throw fail('invalid', 'Give the width in pixels.');
  const next = P.resizePane(await panesState(ctx), part, width);
  await keepPanes(ctx, next);
  return { part, width: next[part].width, said: `${cap(PART_LABEL[part]!)} is ${next[part].width} pixels wide now.` };
};
const fold = (folded: boolean): PluginRun => async (args, ctx) => {
  const P = panesOf(ctx);
  const part = partOf(args);
  const s = await panesState(ctx);
  if (part === 'list' && folded && !s.open) throw fail('invalid', 'The list stays while no rule is open. Open a rule first, then fold the list to read it wide.');
  if (part === 'detail' && !folded && !s.open) throw fail('invalid', 'No rule is open. Say "show rule" and its number.');
  await keepPanes(ctx, P.foldPane(s, part, folded));
  return { part, folded, said: folded ? `Folded ${PART_LABEL[part]} away. Say "unfold ${PART_LABEL[part]}" to bring it back.` : `${cap(PART_LABEL[part]!)} is back.` };
};
const layoutReset: PluginRun = async (_args, ctx) => {
  const P = panesOf(ctx);
  await keepPanes(ctx, P.resetPanes(await panesState(ctx)));
  return { said: 'The rules screen is back on its first layout: every part shown, at its first width.' };
};
const filters: PluginRun = async (_args, ctx) => {
  const P = panesOf(ctx);
  const s = await panesState(ctx);
  // on a phone the filters come up in a sheet; side by side they come back if they were folded
  await keepPanes(ctx, P.paneSheet(P.foldPane(P.openPaneItem(s, s.open), 'side', false), true));
  return { said: 'The filters are up.' };
};
const filtersClose: PluginRun = async (_args, ctx) => {
  const P = panesOf(ctx);
  await keepPanes(ctx, P.paneSheet(await panesState(ctx), false));
  return { said: 'The filters are put away.' };
};
const close: PluginRun = async (_args, ctx) => {
  const P = panesOf(ctx);
  const s = await panesState(ctx);
  await keepPanes(ctx, P.openPaneItem(s, null));
  return { said: s.open ? 'Back to the rules.' : 'No rule was open.' };
};
export const commands: PluginModule['commands'] = {
  open, summary, find, show, unchecked, broken, add, save, discard, change, copy, move, on, watch, off, remove, confirm, undo, reset,
  history, compare, revert, results, warnings, propose, proposals, accept, decline, export: exportRules, import: importRules,
  views, 'view.save': viewSave, 'view.delete': viewDelete,
  'filter.by': filterBy, 'filter.off': filterOff, 'filter.clear': filterClear,
  screen, back: close, filters, 'filters.close': filtersClose,
  'layout.wider': sizeBy(1), 'layout.narrower': sizeBy(-1), 'layout.resize': resize, 'layout.fold': fold(true), 'layout.unfold': fold(false), 'layout.reset': layoutReset,
};

/** Nothing of a rule read back, or of a change waiting for a yes, outlives the plugin. */
export function stop(): void { draft = null; pending = null; lastFilter = {}; warned = null; opened = null; sheet = false; }
