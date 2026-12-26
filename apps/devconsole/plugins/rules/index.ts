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
 *   change     change, copy, move, on / watch / off, remove, undo (a deleted rule comes back whole), reset (back on the
 *              shipped default)
 *   adding     new (one short form where an opened rule would be: name, what it says, why, what it applies to, the
 *              state it starts in), new.type (what is typed; what a build will read and the warnings follow it: a rule
 *              that says the same or the opposite, a parked plan that goes against it, each with its link), add (a
 *              spoken rule fills the same form in and is read back), then `save` or `discard`
 *   history    history, compare (two versions side by side), revert (go back to one), results (which builds passed,
 *              broke or would have broken it)
 *   warnings   rules that say the same or the opposite, and parked plans that go against a rule
 *   proposals  propose (anyone, a build too: it waits), proposals, accept / decline (his answer)
 *   file       export, import (a look at what it would add and change first, on the screen with the form; then
 *              import.apply or import.cancel)
 *   views      views, view.save, view.delete (its own table on axHub)
 *   filters    search as it is typed, the filters with what each would leave, a chip per filter in use (all on `open`);
 *              by voice: filter.by, filter.off (one off), filter.clear (all off)
 *   the opened rule   show (in this order: its name, state and switch; what it says; why; a good and a bad example;
 *              how to fix it; its checks and how each did last; the builds that passed or broke it, each with its
 *              link; who changed what and when), next / previous (through the list as it is shown), compare (two
 *              versions side by side, the differences marked) and revert from there, edit in place (edit, edit.type,
 *              edit.save, edit.cancel, edit.stay): what a build will read follows as it is typed, and leaving with
 *              changes that are not saved is asked first
 *   rows       on each row its switch and its menu (also on right-click and hold-down); tick rows (select, unselect,
 *              select.all, select.none) and On / Watch / Off them together (selected.on, .watch, .off); drag to
 *              reorder is `move`; two row heights (rows.height)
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
  id: string; owner: string; kind: string; title: string; text: string; why: string; good?: string; bad?: string; fix?: string; appliesTo: string[]; state: 'on' | 'watch' | 'off'; order: number;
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

/* What the running plugin remembers between two presses; none of it is data: a change waiting for "yes", and the
   filter last shown (so "save this view" knows which). Gone on a restart. */
let pending: { command: 'off' | 'remove' | 'on' | 'selected.off' | 'selected.on' | 'edit.cancel'; id: string; at: number } | null = null;
/* The rules the last press changed together (the ticked ones): one undo takes them all back. */
let lastBulk: { ids: string[]; state: string; action: 'state' | 'imported' } | null = null;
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

/** The last result of a rule in words; a rule with no check has none to wait for. */
const RESULT_WORDS: Readonly<Record<string, string>> = Object.freeze({ passed: 'Passed', broke: 'Broke it', 'would-break': 'Would have broken it' });
const lastWords = (r: Rule): string => (r.tally?.last ? RESULT_WORDS[r.tally.last] ?? r.tally.last : r.checked ? 'No result yet' : 'No check');

/** A row as the list shows it. */
const rowOf = (r: Rule) => ({
  id: r.id, number: r.order, title: r.title, owner: r.owner, kind: r.kind, appliesTo: r.appliesTo, applies: appliesWords(r), state: r.state, stateLabel: r.stateLabel,
  checked: r.checked, checkedLabel: r.checked ? 'Checked' : 'Words only', last: r.tally?.last ?? null, lastLabel: lastWords(r), lastAt: r.tally?.lastAt ?? '', lastBuild: r.tally?.lastBuild ?? '',
  changedBy: r.changedBy, changedAt: r.changedAt, protects: r.protects, differs: r.edited.length > 0,
});

/*
 * The list and its rows. On each row: the tick, the number, the name, what it applies to, its state as a word, Checked
 * or Words only, the last result with its time, and the switch (On, or not On); its menu holds the rest. Ticked rows
 * get a bar of what can be done with them together, each with how many rules it would really change. Every press is
 * one of the commands below; which rows are ticked is remembered while the plugin runs (not data: a restart unticks).
 */
let ticked = new Set<string>();
const HEIGHTS: ReadonlyArray<{ id: string; label: string }> = Object.freeze([{ id: 'compact', label: 'Compact' }, { id: 'comfortable', label: 'Comfortable' }]);
/** How much of a row fits the list's width (the panes engine's width less the filters and the opened rule), in its pixels. */
const ROW_FIT: ReadonlyArray<{ fit: 'wide' | 'mid' | 'narrow'; from: number }> = Object.freeze([{ fit: 'wide', from: 860 }, { fit: 'mid', from: 560 }, { fit: 'narrow', from: 0 }]);
/* A window too short for the top line and a list under it (a phone held sideways, a small window): the screen says so
   (`room`), and the top line then scrolls away with the rows instead of taking the list's room. */
const SHORT_BELOW = 560;
const roomOf = (height: number): 'short' | 'tall' => (height > 0 && height < SHORT_BELOW ? 'short' : 'tall');
const fitOf = (width: number): 'wide' | 'mid' | 'narrow' => ROW_FIT.find((f) => width >= f.from)!.fit;

interface MenuItem { id: string; label: string; command?: string; args?: Json; confirm?: string; say?: boolean; checked?: boolean; disabled?: boolean; items?: MenuItem[] }

/** Whether a press that turns rules off (or deletes them) asks first: the rules that protect something, in words. */
async function asksAbout(ctx: PluginContext, rows: readonly Rule[]): Promise<Rule[]> {
  if ((await setting(ctx, 'askBeforeUnprotecting')) === false) return [];
  return rows.filter((r) => r.protects && r.state !== 'off');
}

/** The usual press on a row: its switch. On turns it off (asking first when it protects something); anything else turns it on. */
function switchOf(r: Rule, ask: boolean) {
  const isOn = r.state === 'on';
  return { on: isOn, command: isOn ? 'off' : 'on', args: { id: r.id }, label: isOn ? `Turn rule ${r.order} off` : `Turn rule ${r.order} on`,
    // a press that is asked about first (the question comes up on the screen; nothing changes until it is answered)
    ...(isOn && ask ? { asks: `It protects ${r.protects}: you are asked first.` } : !isOn && r.state === 'watch' && (r.tally?.wouldBreak ?? 0) > 0 ? { asks: 'On Watch it would have stopped builds: you are shown which first.' } : {}) };
}

/** The rare presses of a row, in its menu (the same menu on right-click and hold-down): grouped into submenus. */
function menuOf(r: Rule, mine: number, ask: boolean): MenuItem[] {
  const id = { id: r.id };
  void ask;
  const state = (s: 'on' | 'watch' | 'off', label: string): MenuItem => ({ id: `state-${s}`, label, command: s, args: id, checked: r.state === s, disabled: r.state === s });
  const move = (key: string, label: string, to: number): MenuItem => ({ id: `move-${key}`, label, command: 'move', args: { id: r.id, to }, say: true, disabled: to === r.order || to < 1 || to > mine });
  return [
    { id: 'open', label: 'Open', command: 'show', args: id },
    { id: 'state', label: 'State', items: [state('on', 'On: stops a build that breaks it'), state('watch', 'Watch: says what it would stop'), state('off', 'Off: does nothing')] },
    { id: 'move', label: 'Move', items: [move('up', 'Up one', r.order - 1), move('down', 'Down one', r.order + 1), move('first', 'To the top', 1), move('last', 'To the bottom', mine)] },
    { id: 'about', label: 'Its record', items: [{ id: 'history', label: 'Who changed it', command: 'history', args: id, say: true }, { id: 'results', label: 'Which builds passed or broke it', command: 'results', args: id, say: true }] },
    { id: 'copy', label: 'Copy', command: 'copy', args: id, say: true },
    ...(r.edited.length ? [{ id: 'reset', label: 'Put back on its default', command: 'reset', args: id, say: true }] : []),
    { id: 'remove', label: 'Delete', command: 'remove', args: id, say: true, confirm: r.protects ? `Delete rule ${r.order}? It protects ${r.protects}; undo brings it back.` : `Delete rule ${r.order}? Undo brings it back.` },
  ];
}

/** What the bar over ticked rows offers, each with how many of them it would really change. */
async function selectionOf(ctx: PluginContext, rows: readonly Rule[], readOnly: boolean) {
  const picked = rows.filter((r) => ticked.has(r.id));
  if (!picked.length) return null;
  const guarded = await asksAbout(ctx, picked);
  const act = (s: 'on' | 'watch' | 'off', verb: string) => {
    const touches = picked.filter((r) => r.state !== s).length;
    return { id: s, label: verb, touches, command: `selected.${s}`, args: {}, disabled: readOnly || touches === 0,
      ...(s === 'off' && guarded.some((r) => r.state !== 'off') ? { asks: `${count(guarded.length, 'of them protects', 'of them protect')} something: you are asked first.` } : {}) };
  };
  return {
    count: picked.length, ids: picked.map((r) => r.id), all: picked.length === rows.length,
    words: `${count(picked.length, 'rule')} ticked`,
    actions: [act('on', 'Turn on'), act('watch', 'Put on Watch'), act('off', 'Turn off')],
    none: { command: 'select.none', args: {}, label: 'Untick all' },
  };
}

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
  // (with no rule at all the word already says so: the sentence says what that means)
  const line = status === 'unknown' ? s.line.replace(/,[^,]*\.$/, '. What is broken is not known until the rules store is back.') : status === 'none' && known ? 'No build is held to anything until there is a rule.' : s.line;
  const numbers = [
    { id: 'on', label: 'On', count: s.on, filter: { state: 'on' } }, { id: 'watch', label: 'Watching', count: s.watch, filter: { state: 'watch' } }, { id: 'off', label: 'Off', count: s.off, filter: { state: 'off' } },
    { id: 'broken', label: 'Broken now', count: known ? s.brokenNow : null, filter: { state: 'on', result: 'broke' }, ...(broken.length ? { alert: true } : {}) },
    { id: 'words', label: 'Words only', count: s.wordsOnly, filter: { checked: 'words', kind: 'rule' } },
  ];
  // one broken rule opens beside the list; several are listed
  const action = broken.length === 1 ? { command: 'show', args: { id: broken[0]!.id }, label: 'Open the broken rule' }
    : broken.length ? { command: 'open', args: { state: 'on', result: 'broke' }, label: `Show the ${broken.length} broken rules` } : null;
  // read out, the word is not there to say it: the sentence of the store first
  return { status, word: STATUS_WORD[status]!, line, spoken: line === s.line ? line : `${s.line} ${line}`, numbers, broken, action };
}

const status0 = (top: { status: string; line: string; spoken: string }): string => (top.status === 'none' ? top.spoken : top.line);

/** What Undo would take back, in words: a state change says where the rule goes back to. */
function undoLabel(e: Json): string {
  const was = isObj(e.before) ? str(e.before.state) : '';
  if (lastBulk && e.action === lastBulk.action && lastBulk.ids.includes(String(e.rule))) return e.action === 'imported' ? `Undo: the import of ${count(lastBulk.ids.length, 'rule')}` : `Undo: ${count(lastBulk.ids.length, 'rule')} turned ${stateWord(lastBulk.state)}`;
  if (e.action === 'state' && was) return `Undo: put "${String(e.title)}" back ${stateWord(was)}`;
  return `Undo: ${String(e.action)} "${String(e.title)}"`;
}

const short = (t: string, max = 40): string => (t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t);
/**
 * A list with nothing in it, designed: what happened (a title), what it means, and the presses that are the way on.
 * No rules at all: write the first one. Nothing found: every rule again, or the same search without the filters.
 * The store away and nothing shipped: ask again.
 */
function emptyOf(filter: Filter, chips: number, readOnly: boolean): Json {
  const filtered = Object.keys(filter).length > 0;
  if (filtered) {
    const others = chips - (filter.search ? 1 : 0);
    return {
      kind: 'nothing-found', title: 'Nothing found',
      text: `No rule matches${filter.search ? ` "${short(filter.search, 80)}"` : ''}${others > 0 ? (filter.search ? ' with these filters' : ' these filters') : ''}. Take a filter off, or search for something else.`,
      actions: [
        { id: 'clear', command: 'open', args: {}, label: 'Show every rule', title: 'Take the search and every filter off', primary: true },
        ...(filter.search && others > 0 ? [{ id: 'search-all', command: 'open', args: { search: filter.search }, label: `Search every rule for "${short(filter.search)}"`, title: 'Keep the search, take the filters off' }] : []),
      ],
    };
  }
  if (readOnly) {
    return { kind: 'not-available', title: 'The rules cannot be read', text: 'The rules store cannot be reached and no rule ships with the framework here, so there is nothing to show. Nothing is lost: the rules are on axHub. Try again in a moment.',
      actions: [{ id: 'again', command: 'open', args: {}, label: 'Try again', title: 'Ask the rules store again', primary: true }] };
  }
  return { kind: 'none', title: 'No rules yet', text: 'A rule says, in plain words, what every build must do. Write the first one, or bring rules in from a file (Import, in the new rule\'s tools). You can also say "new rule", then what it says.',
    actions: [{ id: 'new', command: 'new', args: {}, label: 'New rule', title: 'Write the first rule', primary: true, focus: 'new-title' }] };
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
  const readOnly = all.source !== 'store';
  // a tick lasts while its rule is in the list: a filter that hides it unticks it, so the bar never acts on rows out of sight
  ticked = new Set(all.rules.filter((r) => ticked.has(r.id)).map((r) => r.id));
  const guarded = new Set((await asksAbout(ctx, all.rules)).map((r) => r.id));
  const height = String(await setting(ctx, 'rowHeight'));
  return {
    screen: 'rules', title: 'Rules', source: all.source, version: all.version,
    // the shipped defaults are in force while the store cannot be reached: the list can be read and nothing can be changed
    // (what to do next is with it: ask again; the list as it is filtered stays)
    ...(readOnly ? { readOnly: true, notice: `The rules store cannot be reached, so the rules the framework ships are in force and shown here. Nothing can be changed until it is back. (${all.reason ?? 'no answer'})`, retry: { command: 'open', args: filter, label: 'Try again', title: 'Ask the rules store again' } } : {}),
    summary: s, top, numbers: top.numbers,
    filter, view: shownView?.id ?? null, counts: all.counts, states: all.states, total: all.total, shown: all.rules.length,
    // each row with its usual press (the switch), its menu, and whether it is ticked; read only, the switch and the
    // changes in the menu are not there (opening it is)
    rows: all.rules.map((r) => ({
      ...rowOf(r), ...(marks.length ? { match: matchOf(r, marks) } : {}), says: r.text, ticked: ticked.has(r.id),
      toggle: readOnly ? null : switchOf(r, guarded.has(r.id)),
      menu: readOnly ? [{ id: 'open', label: 'Open', command: 'show', args: { id: r.id } }] : menuOf(r, all.counts.owner?.[r.owner] ?? all.rules.length, guarded.has(r.id)),
      // drag to reorder: within its owner's list only (the numbers count per owner)
      ...(readOnly ? {} : { drag: { group: r.owner, place: r.order } }),
    })),
    selection: await selectionOf(ctx, all.rules, readOnly),
    tickAll: all.rules.length ? (all.rules.every((r) => ticked.has(r.id)) ? { command: 'select.none', label: 'Untick all', on: true } : { command: 'select.all', label: `Tick all ${all.rules.length}`, on: false, some: ticked.size > 0 }) : null,
    heights: { value: height, options: HEIGHTS.map((h) => ({ ...h, on: h.id === height, command: 'rows.height', args: { height: h.id } })) },
    // the left side: search as it is typed (over names, text and why; `marks` are the words to mark), the filters with
    // what each would leave, and the saved views; above the list, a chip per filter in use
    search: { value: filter.search ?? '', args: without(filter, 'search'), marks, label: 'Search the rules', placeholder: 'Search names, text and why' },
    facets: facetsOf(all, filter), chips, clear: chips.length ? { args: {}, label: 'Clear all' } : null,
    views: views.map((v, i) => ({ ...v, count: all.also?.[i] ?? null, on: shownView?.id === v.id })),
    canSave: filtered && !shownView,
    // the press that starts a new rule (or brings back the one started and not saved)
    add: readOnly ? null : await (async () => { const waiting = await newWaiting(ctx); return { command: 'new', args: {}, label: waiting ? 'New rule (not saved)' : 'New rule', waiting, title: waiting ? 'Carry on with the new rule you started' : 'Write a new rule, or bring rules in from a file' }; })(),
    rowHeight: height,
    warnings: warnings.map((w) => ({ ...w, words: warningWords(w) })), proposalsWaiting: waiting,
    undo: undo ? { rule: undo.rule, title: undo.title, action: undo.action, at: undo.at, command: 'undo', args: {}, label: undoLabel(undo) } : null,
    emptyState: all.rules.length ? null : emptyOf(filter, chips.length, readOnly),
    empty: all.rules.length ? null : filtered ? `No rule matches${filter.search ? ` "${filter.search}"` : ''}${chips.length > (filter.search ? 1 : 0) ? ' with these filters' : ''}. Take a filter off, or search for something else.` : 'There are no rules yet. Press New rule, or say "new rule", then what it says.',
    said: filtered ? (all.rules.length ? `${count(all.rules.length, 'rule')} of ${all.total}: ${names(all.rules)}.` : 'No rule matches.') : `${status0(top)}${waiting ? ` ${count(waiting, 'proposed rule waits', 'proposed rules wait')} for your answer.` : ''}${warnings.length ? ` ${count(warnings.length, 'warning')}: say "which rules disagree".` : ''}`,
  };
};

const summary: PluginRun = async (_args, ctx) => {
  const all = await door<Listing>(ctx, 'list');
  const top = topOf(all);
  return { summary: all.summary, top, source: all.source, said: status0(top) };
};

const find: PluginRun = async (args, ctx) => {
  const search = str(args.search ?? args.words);
  if (!search) throw fail('invalid', 'Say what to look for: "find rules about credentials".');
  return open({ ...args, words: undefined, search }, ctx);
};

/* ------------------------------------------------------------------ the opened rule */

/*
 * The opened rule, top to bottom: its name, state and switch; what it says; why; a good and a bad example; how to fix
 * it; its checks and how each did last; the builds that passed or broke it; who changed what and when. Two versions
 * can be put side by side, and an older one restored. It is edited in place: the changes are kept here while they are
 * typed (and on axHub, so a restart or a lost connection loses nothing), what a build will read follows them, and
 * going anywhere else with changes that are not saved is asked first.
 */
interface Fields { title: string; text: string; why: string; good: string; bad: string; fix: string; appliesTo: string[] }
type TextField = 'title' | 'text' | 'why' | 'good' | 'bad' | 'fix';
interface Version { v: number; at: string; by: string; action: string; snap: Json; current: boolean }
interface Result { n: number; result: string; build: string; check: string; note: string; url: string; at: string }
const TEXT_FIELDS: readonly TextField[] = Object.freeze(['title', 'text', 'why', 'good', 'bad', 'fix']);
const TITLE_MAX = 200;
const TEXT_MAX = 20000;
const PARTS: ReadonlyArray<{ id: TextField; label: string; hint: string; empty: string; lines: number }> = Object.freeze([
  { id: 'text', label: 'What it says', hint: 'In plain words: what a build must do.', empty: '', lines: 5 },
  { id: 'why', label: 'Why', hint: 'What goes wrong without it.', empty: 'No reason is written down yet.', lines: 3 },
  { id: 'good', label: 'Good example', hint: 'Something that keeps the rule.', empty: 'No good example yet.', lines: 3 },
  { id: 'bad', label: 'Bad example', hint: 'Something that breaks it.', empty: 'No bad example yet.', lines: 3 },
  { id: 'fix', label: 'How to fix it', hint: 'What to do when a build breaks it.', empty: 'No fix is written down yet.', lines: 3 },
]);
const FIELD_LABEL: Readonly<Record<string, string>> = Object.freeze({ title: 'Name', text: 'What it says', why: 'Why', good: 'Good example', bad: 'Bad example', fix: 'How to fix it', appliesTo: 'Applies to', state: 'State', checks: 'Checks', kind: 'Kind', value: 'Value', order: 'Place in the list' });
const DIFF_FIELDS = Object.freeze(['title', 'text', 'why', 'good', 'bad', 'fix', 'appliesTo', 'state', 'checks', 'kind', 'value', 'order']);
const DRAFTS = 'drafts';

/** The rule being edited: what it was when editing began, and what is typed now. Kept on axHub too while it differs. */
let editing: { id: string; number: number; base: Fields; fields: Fields; leaving: { command: string; args: Json } | null } | null = null;
/** The two versions side by side in the opened rule (not data: gone on a restart). */
let comparing: { id: string; a: number; b: number } | null = null;
/** The rules with changes kept on axHub that were never saved; read once. */
let draftIds: Set<string> | null = null;

const fieldsOf = (r: Rule): Fields => ({ title: r.title, text: r.text, why: r.why ?? '', good: r.good ?? '', bad: r.bad ?? '', fix: r.fix ?? '', appliesTo: [...r.appliesTo] });
const sameList = (a: readonly string[], b: readonly string[]): boolean => [...a].sort().join(',') === [...b].sort().join(',');
/** The fields in which what is typed differs from a rule (a name is kept without the spaces around it). */
const changedOf = (f: Fields, from: Fields): string[] => [...TEXT_FIELDS.filter((k) => (k === 'title' ? f.title.trim() : f[k]) !== from[k]), ...(sameList(f.appliesTo, from.appliesTo) ? [] : ['appliesTo'])];
const labelsOf = (fields: readonly string[]): string => fields.map((f) => (FIELD_LABEL[f] ?? f).toLowerCase()).join(', ').replace(/, ([^,]*)$/, ' and $1');
function problemsOf(f: Fields): string[] {
  const out: string[] = [];
  if (!f.title.trim()) out.push('A rule needs a name.');
  if (f.title.trim().length > TITLE_MAX) out.push(`The name is at most ${TITLE_MAX} characters.`);
  if (!f.text.trim()) out.push('A rule needs what it says.');
  for (const p of PARTS) if (f[p.id].length > TEXT_MAX) out.push(`${p.label} is too long (at most ${TEXT_MAX} characters).`);
  return out;
}

async function draftsOf(ctx: PluginContext): Promise<Set<string>> {
  if (!draftIds) { try { draftIds = new Set(await ctx.table(DRAFTS).rows()); } catch { return new Set(); } }
  return draftIds;
}
/** Keep what is typed on axHub while it differs from the rule; with nothing changed there is nothing to keep. */
async function keepDraft(ctx: PluginContext): Promise<void> {
  const e = editing;
  if (!e) return;
  const ids = await draftsOf(ctx);
  try {
    if (changedOf(e.fields, e.base).length) { await ctx.table(DRAFTS).put(e.id, { fields: e.fields, at: new Date().toISOString() }); ids.add(e.id); }
    else if (ids.has(e.id)) { await ctx.table(DRAFTS).delete(e.id); ids.delete(e.id); }
  } catch { /* axHub is away: what is typed is still kept here while the plugin runs */ }
}
async function dropDraft(ctx: PluginContext, id: string): Promise<void> {
  const ids = await draftsOf(ctx);
  if (!ids.has(id)) return;
  try { await ctx.table(DRAFTS).delete(id); ids.delete(id); } catch { /* it is offered again the next time the rule is edited */ }
}
async function draftOn(ctx: PluginContext, id: string): Promise<Fields | null> {
  if (!(await draftsOf(ctx)).has(id)) return null;
  try {
    const v = await ctx.table(DRAFTS).get(id);
    const f = isObj(v) && isObj(v.fields) ? v.fields : null;
    if (!f) return null;
    return { title: str(f.title), text: String(f.text ?? ''), why: String(f.why ?? ''), good: String(f.good ?? ''), bad: String(f.bad ?? ''), fix: String(f.fix ?? ''), appliesTo: Array.isArray(f.appliesTo) && f.appliesTo.length ? f.appliesTo.map(String) : ['all'] };
  } catch { return null; }
}

/**
 * Going somewhere else while a rule has changes that are not saved: nothing moves, and the question is put in the
 * opened rule (save and go on, discard and go on, keep editing). Editing with nothing changed just ends.
 */
function holds(command: string, args: Json, to?: string): Json | null {
  const e = editing;
  if (!e || (to !== undefined && to === e.id)) return null;
  const changed = changedOf(e.fields, e.base);
  if (!changed.length) { editing = null; return null; }
  e.leaving = { command, args };
  return { needsConfirm: true, unsaved: e.id, changed, said: `Rule ${e.number} has changes that are not saved (${labelsOf(changed)}). Say "save the changes" or "discard the changes" first.` };
}

/** The rules before and after one, through the list as it is shown (its search and filters); else through its owner's list. */
function neighboursOf(id: string, shownRows: ReadonlyArray<{ id: string; order?: number; number?: number; title: string }> | null, all: Listing) {
  const rule = all.rules.find((r) => r.id === id);
  const inShown = shownRows?.some((r) => r.id === id) ?? false;
  type Near = { id: string; order?: number; number?: number; title: string };
  const list: readonly Near[] = inShown ? shownRows! : all.rules.filter((r) => r.owner === rule?.owner);
  const at = list.findIndex((r) => r.id === id);
  const go = (r: Near | undefined, word: string) => (r ? { id: r.id, number: r.order ?? r.number, title: r.title, command: 'show', args: { id: r.id }, label: `${word} rule: ${r.order ?? r.number}, ${r.title}` } : null);
  return { previous: go(list[at - 1], 'Previous'), next: go(list[at + 1], 'Next'), at: at + 1, of: list.length, words: `${at + 1} of ${list.length}${inShown && shownRows!.length !== all.total ? ' in this list' : ''}` };
}

const flat = (v: unknown): string => JSON.stringify(v ?? '');
const diffOf = (a: Json, b: Json): string[] => DIFF_FIELDS.filter((f) => flat(a[f]) !== flat(b[f]));
/** A value of a rule in words, for a comparison. */
function valueWords(field: string, v: unknown, states?: Listing['states']): string {
  if (field === 'appliesTo') return Array.isArray(v) ? cap(v.map((x) => SCOPES[String(x)] ?? String(x)).join(', ')) : '';
  if (field === 'state') return states?.[String(v)]?.label ?? cap(String(v ?? ''));
  if (field === 'checks') return Array.isArray(v) && v.length ? v.join(', ') : 'No check';
  if (field === 'kind') return cap(String(v ?? ''));
  if (field === 'value') return v === null || v === undefined ? '' : JSON.stringify(v);
  return v === null || v === undefined ? '' : String(v);
}
/** One version in words: who did what. */
function versionWords(v: Version, fields: readonly string[], states?: Listing['states']): string {
  if (v.action === 'first') return v.by === 'framework' ? 'Shipped with the framework' : v.by ? `${v.by} wrote it` : 'As it was first written';
  const who = v.by || 'Someone';
  const what = fields.length ? labelsOf(fields) : '';
  switch (v.action) {
    case 'added': return `${who} wrote it`;
    case 'copied': return `${who} made it as a copy`;
    case 'state': return `${who} set it to ${valueWords('state', v.snap.state, states)}`;
    case 'moved': return `${who} moved it to place ${String(v.snap.order)}`;
    case 'removed': return `${who} deleted it`;
    case 'restored': return `${who} brought it back`;
    case 'reset': return `${who} put it back on its default${what ? ` (${what})` : ''}`;
    case 'reverted': return `${who} went back to an older version${what ? ` (${what})` : ''}`;
    case 'imported': return `${who} brought it in from a file${what ? ` (${what})` : ''}`;
    case 'accepted': return `${who} accepted a proposal${what ? ` (${what})` : ''}`;
    case 'undone': return `${who} took a change back${what ? ` (${what})` : ''}`;
    default: return `${who} changed ${what || 'it'}`;
  }
}
const versionLabel = (v: Version): string => `Version ${v.v}${v.current ? ' (now)' : ''}`;

/** The opened rule as the screen draws it and as it is read out. */
async function detailOf(ctx: PluginContext, d: { source: string; rule: Rule; versions: Json[]; results: Json[]; warnings: Json[] }, history: Json[], all: Listing, shownRows: ReadonlyArray<{ id: string; number?: number; order?: number; title: string }> | null) {
  const r = d.rule;
  const readOnly = d.source !== 'store';
  const t = r.tally;
  const states = all.states;
  const id = { id: r.id };
  const ask = !readOnly && (await asksAbout(ctx, [r])).length > 0;
  // since when it is in this state, and who put it there: the last version in which the state changed
  let since: { at: string; by: string } | null = null;
  {
    const vs = d.versions as unknown as Version[];
    for (let i = vs.length - 1; i >= 0; i--) {
      if (i === 0 || vs[i - 1]!.snap.state !== vs[i]!.snap.state) { if (vs[i]!.snap.state === r.state && vs[i]!.at) since = { at: vs[i]!.at, by: vs[i]!.by }; break; }
    }
  }
  const w = watchedOf(d.results);
  // the last change, when it was this rule's state: Undo sits right beside the state
  const last = readOnly ? null : (await door<{ entry: Json | null }>(ctx, 'undoable')).entry;
  const undoState = last && last.action === 'state' && last.rule === r.id && !(lastBulk && lastBulk.ids.length > 1) ? { ...UNDO, label: undoLabel(last), was: isObj(last.before) ? str(last.before.state) : '' } : null;
  const now = fieldsOf(r);
  const versions = d.versions as unknown as Version[];
  const results = d.results as unknown as Result[];
  const cur = versions.find((v) => v.current) ?? versions[versions.length - 1];
  const e = editing && editing.id === r.id ? editing : null;
  const dirty = e ? changedOf(e.fields, now) : [];
  const busy = dirty.length > 0;

  // two versions side by side; one that is gone (the rule was deleted and written again) closes the comparison
  let compare: Json | null = null;
  if (comparing && comparing.id === r.id) {
    try {
      const c = await door<{ a: Version; b: Version; fields: Array<{ field: string; a: unknown; b: unknown; parts?: Json[] }> }>(ctx, 'compare', { id: r.id, a: comparing.a, b: comparing.b });
      const side = (v: Version) => ({ v: v.v, label: versionLabel(v), at: v.at, by: v.by, current: v.current });
      compare = {
        a: side(c.a), b: side(c.b),
        versions: versions.map((v) => ({ v: v.v, label: `${versionLabel(v)}${v.at ? `, ${when(v.at)}` : ''}` })),
        fields: c.fields.map((f) => ({ field: f.field, label: FIELD_LABEL[f.field] ?? f.field, a: valueWords(f.field, f.a, states), b: valueWords(f.field, f.b, states), parts: f.parts ?? null })),
        same: DIFF_FIELDS.length - c.fields.length,
        words: c.fields.length ? `${count(c.fields.length, 'difference')} between version ${c.a.v} and version ${c.b.v}: ${labelsOf(c.fields.map((f) => f.field))}.` : `Version ${c.a.v} and version ${c.b.v} are the same.`,
        pick: { command: 'compare', args: id },
        close: { command: 'compare.close', args: {}, label: 'Close the comparison' },
        restore: readOnly || busy ? [] : [c.a, c.b].filter((v) => !v.current).map((v) => ({ v: v.v, command: 'revert', args: { id: r.id, v: v.v }, label: `Restore version ${v.v}`, confirm: `Put rule ${r.order} back as it was in version ${v.v}? Undo takes it back.` })),
      };
    } catch { comparing = null; }
  }

  return {
    rule: { ...rowOf(r), text: r.text, why: r.why, good: now.good, bad: now.bad, fix: now.fix, checks: r.checks, source: r.source, edited: r.edited, tally: t },
    // 1. its name, state and switch
    state: {
      value: r.state, label: r.stateLabel, does: states[r.state]?.does ?? '',
      // each state: its word, what it does in a short line, and the press that puts the rule there (one tap; a press
      // that is asked about first says so)
      options: STATES.map((s) => ({ id: s, label: states[s]?.label ?? cap(s), does: states[s]?.does ?? '', on: r.state === s, command: s, args: id, disabled: readOnly || r.state === s,
        ...(s === 'off' && ask && r.state !== 'off' ? { asks: `It protects ${r.protects}: you are asked first.` } : s === 'on' && r.state === 'watch' && w.caught.length ? { asks: 'You are shown what it would have stopped first.' } : {}) })),
      since, undo: undoState,
      // on Watch: what it would have stopped in the last builds that reported on it, each with its link
      watching: r.state === 'watch' ? { builds: w.builds, caught: w.caught, words: readOnly ? 'What it would have stopped cannot be read until the rules store is back.' : watchedWords(w, r.checked) } : null,
    },
    toggle: readOnly ? null : switchOf(r, ask),
    // 2 to 5. what it says, why, a good and a bad example, how to fix it
    sections: PARTS.map((p) => ({ id: p.id, label: p.label, text: now[p.id], empty: p.empty, hint: p.hint, lines: p.lines })),
    // exactly what a build is given
    reads: `${r.title}: ${r.text}`,
    readsNote: r.state === 'on' ? 'A build is given the name and what it says. Why, the examples and the fix are for people.' : `It is ${r.state === 'watch' ? 'on Watch' : 'off'}, so a build is not given it until it is on.`,
    // 6. its checks and how each did last
    checks: r.checks.map((c) => {
      const last = results.find((x) => x.check === c);
      return { id: c, last: last?.result ?? null, lastLabel: last ? RESULT_WORDS[last.result] ?? last.result : readOnly ? 'Not known' : 'No result yet', at: last?.at ?? '', build: last?.build ?? '', url: last?.url ?? '' };
    }),
    checksNote: r.checks.length ? '' : r.kind === 'gate' ? 'A gate is enforced by the code that reads it: no separate check reports on it.' : 'Words only: nothing checks this rule, so a build can break it and nobody is told.',
    // 7. the builds that passed it, broke it or would have, newest first, each with its link when it gave one
    timeline: {
      items: results.map((x) => ({ n: x.n, result: x.result, label: RESULT_WORDS[x.result] ?? x.result, build: x.build, check: x.check, note: x.note, url: x.url, at: x.at })),
      passed: t?.passed ?? 0, broke: t?.broke ?? 0, wouldBreak: t?.wouldBreak ?? 0,
      total: (t?.passed ?? 0) + (t?.broke ?? 0) + (t?.wouldBreak ?? 0),
      words: t && t.last ? `${t.passed} passed, ${t.broke} broke it, ${t.wouldBreak} would have broken it.` : '',
      empty: readOnly ? 'Its results cannot be read until the rules store is back.' : r.checked ? 'No build has reported on this rule yet.' : 'No check reports on this rule, so there are no results.',
    },
    // 8. who changed what and when, newest first; any two can be put side by side, and an older one restored
    changes: [...versions].reverse().map((v) => {
      const before = versions[versions.indexOf(v) - 1];
      const fields = before ? diffOf(before.snap, v.snap) : [];
      return {
        v: v.v, label: versionLabel(v), by: v.by, at: v.at, action: v.action, fields, current: v.current, words: versionWords(v, fields, states),
        compare: before ? { command: 'compare', args: { id: r.id, a: before.v, b: v.v }, label: `Compare version ${v.v} with the one before` } : null,
        // (the version just before now has that comparison already: it is what changed in the one now)
        compareNow: cur && !v.current && cur.v !== v.v && cur.v !== v.v + 1 ? { command: 'compare', args: { id: r.id, a: v.v, b: cur.v }, label: `Compare version ${v.v} with now` } : null,
        restore: readOnly || busy || v.current ? null : { command: 'revert', args: { id: r.id, v: v.v }, label: `Restore version ${v.v}`, confirm: `Put rule ${r.order} back as it was in version ${v.v}? Undo takes it back.` },
      };
    }),
    changesEmpty: readOnly ? 'Its history cannot be read until the rules store is back.' : 'Nothing has been written down about its changes yet.',
    compare,
    // editing in place: what is typed, what differs, what a build will read, Save and Cancel
    canEdit: !readOnly,
    draftWaiting: !e && !readOnly && (await draftsOf(ctx)).has(r.id),
    edit: e ? {
      fields: e.fields, changed: dirty, dirty: busy, problems: problemsOf(e.fields),
      reads: `${e.fields.title.trim()}: ${e.fields.text}`, readsChanged: `${e.fields.title.trim()}: ${e.fields.text}` !== `${r.title}: ${r.text}`,
      scopes: Object.keys(SCOPES).map((sc) => ({ id: sc, label: cap(SCOPES[sc]!), on: e.fields.appliesTo.includes(sc), command: 'edit.type', args: { scope: sc } })),
      // somebody changed the rule while it was being edited
      stale: changedOf(now, e.base).length ? `While you were editing, ${r.changedBy || 'someone'} changed ${labelsOf(changedOf(now, e.base))}. Saving puts your words over that.` : '',
      words: busy ? `Not saved: ${labelsOf(dirty)}.` : 'Nothing changed yet.',
      limits: { title: TITLE_MAX, text: TEXT_MAX },
      type: { command: 'edit.type', args: {} },
      save: { command: 'edit.save', args: {}, label: 'Save', disabled: !busy || problemsOf(e.fields).length > 0 },
      cancel: { command: 'edit.cancel', args: {}, label: 'Cancel', ...(busy ? { confirm: `Discard the changes to rule ${r.order} (${labelsOf(dirty)})?` } : {}) },
      // asked to go somewhere else with changes that are not saved
      leaving: e.leaving && busy ? {
        words: `Rule ${r.order} has changes that are not saved (${labelsOf(dirty)}).`,
        save: { command: 'edit.save', args: {}, label: 'Save and go on', disabled: problemsOf(e.fields).length > 0 },
        discard: { command: 'edit.cancel', args: { confirm: true }, label: 'Discard and go on' },
        stay: { command: 'edit.stay', args: {}, label: 'Keep editing' },
      } : null,
    } : null,
    versions: d.versions, results: d.results, history, warnings: d.warnings.map((w) => ({ ...w, words: warningWords(w) })),
    step: neighboursOf(r.id, shownRows, all),
    readOnly,
    ...(readOnly ? { notice: 'The rules store cannot be reached: this is the rule as the framework ships it. Nothing can be changed, and its results and history cannot be read, until it is back.' } : {}),
  };
}

/** The rule a press or a phrase is about: the one named, else the one that is open. */
const refOf = (args: Json, words?: string): Json => (str(args.id ?? args.rule ?? args.number) || str(words ?? args.words) || !opened || opened === NEW ? args : { ...args, id: opened });

const show: PluginRun = async (args, ctx) => {
  const { rule, all } = await ruleOf(ctx, args);
  // going to another rule with changes that are not saved is asked first (the screen's own read never is)
  if (args.keep !== false) { const held = holds('show', { id: rule.id }, rule.id); if (held) return held; }
  const d = await door<{ source: string; rule: Rule; versions: Json[]; results: Json[]; warnings: Json[]; previous: string | null; next: string | null }>(ctx, 'get', { id: rule.id });
  const history = d.source === 'store' ? (await door<{ history: Json[] }>(ctx, 'history', { id: rule.id, limit: 50 })).history : [];
  const t = d.rule.tally;
  // a rule shown is the rule open on the screen too (beside the list, or its own page on a phone); the screen itself
  // reads it with `keep: false`
  if (args.keep !== false) await openOnScreen(ctx, d.rule.id);
  if (comparing && comparing.id !== d.rule.id) comparing = null;
  // next and previous go through the list as it is shown: the screen hands its rows in, a press asks for them
  const shownRows = Array.isArray(args.within) ? (args.within as Array<{ id: string; number: number; title: string }>) : Object.keys(lastFilter).length ? (await door<Listing>(ctx, 'list', { ...lastFilter })).rules : null;
  const detail = await detailOf(ctx, d, history, all, shownRows);
  const did = t?.last ? ` Last build ${t.lastBuild}: ${t.last === 'passed' ? 'passed' : t.last === 'broke' ? 'broke it' : 'would have broken it'}.` : '';
  return {
    screen: 'rule', ...detail, previous: d.previous, next: d.next,
    said: `Rule ${d.rule.order}, ${d.rule.title}. ${d.rule.stateLabel}, ${d.rule.checked ? 'checked by CI' : 'words only'}, applies to ${appliesWords(d.rule)}. It says: ${d.rule.text}${d.rule.why ? ` Why: ${d.rule.why}` : ''}${detail.rule.fix ? ` To fix it: ${detail.rule.fix}` : ''}${did}`,
  };
};

/** The rule after (or before) the open one, without going back to the list. */
const step = (dir: 1 | -1): PluginRun => async (_args, ctx) => {
  if (!opened || opened === NEW) throw fail('invalid', 'No rule is open. Say "show rule" and its number.');
  const all = await door<Listing>(ctx, 'list');
  const shownRows = Object.keys(lastFilter).length ? (await door<Listing>(ctx, 'list', { ...lastFilter })).rules : null;
  const n = neighboursOf(opened, shownRows, all);
  const to = dir > 0 ? n.next : n.previous;
  if (!to) return { moved: false, said: dir > 0 ? 'This is the last rule in the list.' : 'This is the first rule in the list.' };
  return show({ id: to.id }, ctx);
};

/* ---- editing in place ---- */

/** Where a press that was held back for changes not saved goes once they are saved or discarded. */
const LEAVE: Readonly<Record<string, () => PluginRun>> = Object.freeze({ show: () => show, edit: () => edit, compare: () => compare, back: () => close, new: () => newRule, add: () => add, import: () => importRules });

const FIELD_WORDS: Readonly<Record<string, TextField>> = Object.freeze({ name: 'title', title: 'title', text: 'text', 'what it says': 'text', says: 'text', why: 'why', reason: 'why', 'good example': 'good', good: 'good', 'bad example': 'bad', bad: 'bad', fix: 'fix', 'how to fix it': 'fix' });

/** Start editing a rule where it is shown (the one named, else the open one). Changes kept from before come back. */
const edit: PluginRun = async (args, ctx) => {
  const { rule, all } = await ruleOf(ctx, refOf(args));
  if (all.source !== 'store') throw fail('not_available', 'The rules store cannot be reached, so nothing can be changed until it is back.');
  const held = holds('edit', { id: rule.id }, rule.id);
  if (held) return held;
  await openOnScreen(ctx, rule.id);
  comparing = null;
  if (editing?.id === rule.id) return { editing: rule.id, said: `Rule ${rule.order} is already being edited. Say "save the changes" or "discard the changes".` };
  const kept = await draftOn(ctx, rule.id);
  const base = fieldsOf(rule);
  editing = { id: rule.id, number: rule.order, base, fields: kept ?? { ...base, appliesTo: [...base.appliesTo] }, leaving: null };
  const back = kept && changedOf(kept, base).length > 0;
  return { editing: rule.id, resumed: Boolean(back), said: `Editing rule ${rule.order}, ${rule.title}.${back ? ' The changes you had not saved are back.' : ''} Say "save the changes" to keep what you change, or "discard the changes".` };
};

/** What is typed into the rule being edited (one field or several), or one of what it applies to flipped. */
const editType: PluginRun = async (args, ctx) => {
  const e = editing;
  if (!e) throw fail('not_available', 'No rule is being edited. Say "edit rule" and its number.');
  const next: Fields = { ...e.fields, appliesTo: [...e.fields.appliesTo] };
  let spoken = '';
  // by voice: "set the open rule's why to …"
  const said = str(args.words).match(/^(.+?) (?:to|is|says) (.+)$/);
  if (str(args.words)) {
    const field = said ? FIELD_WORDS[clean(said[1]!)] : undefined;
    if (!field) throw fail('invalid', 'Say which part and what it is: "set the open rule\'s why to …" (name, what it says, why, good example, bad example, how to fix it).');
    next[field] = cap(said![2]!); spoken = field;
  }
  for (const k of TEXT_FIELDS) if (typeof args[k] === 'string') next[k] = k === 'title' ? (args[k] as string).replace(/[\r\n]+/g, ' ') : (args[k] as string);
  if (Array.isArray(args.appliesTo)) next.appliesTo = args.appliesTo.map((x) => low(str(x))).filter(Boolean);
  // "everything" stands alone; taking the last one off leaves everything
  const scope = low(str(args.scope));
  if (scope) next.appliesTo = scope === 'all' ? ['all'] : next.appliesTo.includes(scope) ? next.appliesTo.filter((x) => x !== scope) : [...next.appliesTo.filter((x) => x !== 'all'), scope];
  if (!next.appliesTo.length) next.appliesTo = ['all'];
  e.fields = next; e.leaving = null;
  await keepDraft(ctx);
  const changed = changedOf(next, e.base);
  return { editing: e.id, changed, dirty: changed.length > 0, problems: problemsOf(next), reads: `${next.title.trim()}: ${next.text}`, said: spoken ? `${FIELD_LABEL[spoken]} set. Say "save the changes" to keep it.` : changed.length ? `Not saved: ${labelsOf(changed)}.` : 'Nothing changed yet.' };
};

/** Save what was changed, as one change (one undo). Asked to go somewhere else before, that is done now. */
const editSave: PluginRun = async (_args, ctx) => {
  const e = editing;
  if (!e) throw fail('not_available', 'No rule is being edited.');
  const problems = problemsOf(e.fields);
  if (problems.length) throw fail('invalid', problems.join(' '));
  const cur = (await door<{ rule: Rule }>(ctx, 'get', { id: e.id })).rule;
  const now = fieldsOf(cur);
  const fields = changedOf(e.fields, now);
  const patch: Json = Object.fromEntries(fields.map((f) => [f, f === 'title' ? e.fields.title.trim() : e.fields[f as keyof Fields]]));
  let next = cur;
  if (fields.length) {
    next = (await door<{ rule: Rule }>(ctx, 'change', { id: e.id, patch })).rule;
    warned = null;
    ctx.emit('rule.changed', { id: next.id, fields });
  }
  const go = e.leaving;
  editing = null;
  await dropDraft(ctx, e.id);
  const said = fields.length ? `Saved rule ${next.order}: ${labelsOf(fields)} changed. Say "undo the rule change" to take it back.` : `Nothing was changed in rule ${next.order}.`;
  if (go && LEAVE[go.command]) { const r = await LEAVE[go.command]!()(go.args, ctx) as Json; return { ...r, saved: fields.length > 0, changed: fields, said: `${said} ${String(r.said ?? '')}`.trim() }; }
  return { rule: rowOf(next), saved: fields.length > 0, changed: fields, said };
};

/** Stop editing. Changes that are not saved are asked about first; discarded, they are gone from axHub too. */
const editCancel: PluginRun = async (args, ctx) => {
  const e = editing;
  if (!e) return { changed: false, said: 'No rule is being edited.' };
  const changed = changedOf(e.fields, e.base);
  if (changed.length && args.confirm !== true) {
    pending = { command: 'edit.cancel', id: e.id, at: Date.now() };
    return { needsConfirm: true, changed, said: `Rule ${e.number} has changes that are not saved (${labelsOf(changed)}). Say "yes discard the changes" to lose them, or "save the changes".` };
  }
  const go = e.leaving;
  editing = null; pending = null;
  await dropDraft(ctx, e.id);
  const said = changed.length ? `Discarded the changes to rule ${e.number}. Nothing was saved.` : `Stopped editing rule ${e.number}. Nothing was changed.`;
  if (go && LEAVE[go.command]) { const r = await LEAVE[go.command]!()(go.args, ctx) as Json; return { ...r, discarded: changed, said: `${said} ${String(r.said ?? '')}`.trim() }; }
  return { discarded: changed, said };
};

/** Asked to go somewhere else with changes that are not saved: stay, and keep editing. */
const editStay: PluginRun = async () => {
  if (!editing) return { said: 'No rule is being edited.' };
  editing.leaving = null;
  return { editing: editing.id, said: `Still editing rule ${editing.number}.` };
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

/* (adding a rule: further down, after On, Watch and Off, whose words it uses) */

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

/* ---- On, Watch and Off ---- */

const stateWord = (s: string): string => (s === 'watch' ? 'on Watch' : s);
const DOES: Readonly<Record<string, string>> = Object.freeze({ on: 'it stops a build that breaks it', watch: 'it says what it would have stopped and stops nothing', off: 'it does nothing' });
interface Caught { build: string; url: string; at: string; check: string; note: string }
interface Watched { builds: number; caught: Caught[] }

/** What a rule on Watch would have stopped: of the last builds that reported on it, the ones it would have broken, newest first. */
function watchedOf(results: ReadonlyArray<Json>): Watched {
  const builds = new Set<string>(); const caught: Caught[] = [];
  for (const x of results) {
    const build = str(x.build);
    if (x.result === 'would-break' && !caught.some((c) => c.build === build)) caught.push({ build, url: str(x.url), at: str(x.at), check: str(x.check), note: str(x.note) });
    builds.add(build);
  }
  return { builds: builds.size, caught };
}
const watched = async (ctx: PluginContext, id: string): Promise<Watched> => watchedOf((await door<{ results: Json[] }>(ctx, 'results', { id, limit: 50 })).results);
/** The same in a sentence, for a rule on Watch. */
function watchedWords(w: Watched, checked: boolean): string {
  if (w.builds === 1) return w.caught.length ? 'On Watch it would have stopped the one build that reported on it.' : 'One build reported on it while it was on Watch, and it would not have stopped it.';
  if (w.caught.length) return `On Watch it would have stopped ${w.caught.length} of the last ${w.builds} builds that reported on it.`;
  if (w.builds) return `On Watch it would have stopped none of the last ${w.builds} builds that reported on it.`;
  return checked ? 'No build has reported on it yet, so there is nothing to show what it would stop.' : 'Nothing checks this rule, so Watch has nothing to report: no build is told about it.';
}

/** The press that takes the last change back, as a result hands it to the screen. */
const UNDO = Object.freeze({ command: 'undo', args: {}, label: 'Undo' });

/**
 * A change that waits for his answer, as the screen asks it: turning a rule on Watch on (with the builds it would have
 * stopped, each with its link), and switching off or deleting a rule that protects something (with what is no longer
 * protected). Yes is `confirm`, no is `keep`; it is forgotten after two minutes.
 */
async function questionOf(ctx: PluginContext, rules: readonly Rule[]): Promise<Json | null> {
  const p = pending;
  if (!p || p.command === 'edit.cancel') return null;
  if (Date.now() - p.at > WAIT_MS) { pending = null; return null; }
  const yes = (label: string) => ({ command: 'confirm', args: {}, label });
  const no = (label: string) => ({ command: 'keep', args: {}, label });
  if (p.command === 'selected.off' || p.command === 'selected.on') {
    const to = p.command === 'selected.off' ? 'off' : 'on';
    const change = rules.filter((r) => ticked.has(r.id) && r.state !== to);
    if (!change.length) { pending = null; return null; }
    if (to === 'off') {
      const guarded = change.filter((r) => r.protects);
      return { kind: 'off', tone: 'danger', id: '', ids: change.map((r) => r.id), title: `Turn ${count(change.length, 'rule')} off?`,
        words: `${count(guarded.length, 'of them protects', 'of them protect')} something. Turned off, nothing protects that any more.`,
        protects: guarded.map((r) => ({ id: r.id, number: r.order, title: r.title, protects: r.protects })), caught: [], go: yes(change.length === 1 ? 'Turn it off' : 'Turn them off'), keep: no(change.length === 1 ? 'Leave it' : 'Leave them') };
    }
    const caught: Array<Caught & { number: number }> = [];
    for (const r of change.filter((x) => x.state === 'watch' && (x.tally?.wouldBreak ?? 0) > 0)) for (const c of (await watched(ctx, r.id)).caught) caught.push({ ...c, number: r.order });
    const from = new Set(caught.map((c) => c.number)).size;
    return { kind: 'on', tone: 'warning', id: '', ids: change.map((r) => r.id), title: `Turn ${count(change.length, 'rule')} on?`,
      words: `${count(from, 'of them is', 'of them are')} on Watch and would have stopped ${count(new Set(caught.map((c) => c.build)).size, 'build')}. Turned on, ${change.length === 1 ? 'it stops' : 'they stop'} a build like ${caught.length === 1 ? 'this one' : 'these'}.`,
      protects: [], caught, go: yes(change.length === 1 ? 'Turn it on' : 'Turn them on'), keep: no(change.length === 1 ? 'Leave it' : 'Leave them') };
  }
  const r = rules.find((x) => x.id === p.id);
  if (!r) { pending = null; return null; }
  const base = { id: r.id, ids: [r.id], number: r.order, name: r.title };
  if (p.command === 'on') {
    const w = await watched(ctx, r.id);
    return { ...base, kind: 'on', tone: 'warning', title: `Turn rule ${r.order} on?`, words: `${watchedWords(w, r.checked)} Turned on, it stops a build like ${w.caught.length === 1 ? 'this one' : 'these'}.`,
      protects: [], caught: w.caught, builds: w.builds, go: yes('Turn it on'), keep: no('Keep watching') };
  }
  const protects = [{ id: r.id, number: r.order, title: r.title, protects: r.protects }];
  if (p.command === 'remove') return { ...base, kind: 'remove', tone: 'danger', title: `Delete rule ${r.order}?`, words: `It protects ${r.protects}. Deleted, nothing protects that any more. Undo brings it back.`, protects, caught: [], go: yes('Delete it'), keep: no('Keep it') };
  return { ...base, kind: 'off', tone: 'danger', title: `Turn rule ${r.order} off?`, words: `It protects ${r.protects}. Turned off, nothing protects that any more.`, protects, caught: [], go: yes('Turn it off'), keep: no(r.state === 'watch' ? 'Keep watching' : 'Keep it on') };
}

/** Switching off or deleting a rule that protects something is asked first, and says what is no longer protected. */
async function asksFirst(ctx: PluginContext, args: Json, command: 'off' | 'remove', rule: Rule): Promise<Json | null> {
  if (args.confirm === true || !rule.protects || rule.state === 'off' || (await setting(ctx, 'askBeforeUnprotecting')) === false) return null;
  pending = { command, id: rule.id, at: Date.now() };
  const what = command === 'off' ? 'Turning it off' : 'Deleting it';
  return { rule: rowOf(rule), needsConfirm: true, asked: true, protects: rule.protects, said: `Rule ${rule.order}, ${rule.title}, protects ${rule.protects}. ${what} means nothing protects that any more. Say "confirm the rule change" to go ahead.` };
}

async function setState(ctx: PluginContext, args: Json, state: 'on' | 'watch' | 'off') {
  const words = str(args.words).replace(/ on watch$/, '');
  const { rule } = await ruleOf(ctx, args, words || undefined);
  if (rule.state === state) return { rule: rowOf(rule), changed: false, said: `Rule ${rule.order}, ${rule.title}, is already ${stateWord(state)}.` };
  if (state === 'off') { const ask = await asksFirst(ctx, args, 'off', rule); if (ask) return ask; }
  // before a rule goes from Watch to On: what it would have caught in the last builds. With something caught the
  // screen shows it first (each build with its link) and the press is asked again; with nothing caught it goes on at once
  const w = state === 'on' && rule.state === 'watch' ? await watched(ctx, rule.id) : null;
  if (w?.caught.length && args.confirm !== true) {
    pending = { command: 'on', id: rule.id, at: Date.now() };
    return { rule: rowOf(rule), needsConfirm: true, asked: true, review: true, caught: w.caught, builds: w.builds,
      said: `Rule ${rule.order}, ${rule.title}, is on Watch. ${watchedWords(w, rule.checked)} They are: ${w.caught.slice(0, 5).map((c) => c.build).join(', ')}${w.caught.length > 5 ? `, and ${w.caught.length - 5} more` : ''}. Say "confirm the rule change" to turn it on, or "leave the rule as it is".` };
  }
  const next = (await door<{ rule: Rule }>(ctx, 'change', { id: rule.id, patch: { state } })).rule;
  pending = null; warned = null; lastBulk = null;
  ctx.emit('rule.changed', { id: next.id, fields: ['state'], state });
  const would = w ? ` ${watchedWords(w, rule.checked)}` : '';
  return { rule: rowOf(next), changed: true, from: rule.state, state, caught: w?.caught ?? [], undo: UNDO,
    said: `Rule ${next.order}, ${next.title}, is now ${stateWord(state)}: ${DOES[state]}.${would} Say "undo the rule change" to take it back.` };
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
  if (p.command === 'selected.off') return setTicked(ctx, { confirm: true }, 'off');
  if (p.command === 'selected.on') return setTicked(ctx, { confirm: true }, 'on');
  if (p.command === 'on') return setState(ctx, { id: p.id, confirm: true }, 'on');
  if (p.command === 'edit.cancel') return editCancel({ confirm: true }, ctx);
  return p.command === 'off' ? setState(ctx, { id: p.id, confirm: true }, 'off') : remove({ id: p.id, confirm: true }, ctx);
};

/** No to a change that was asked about first: the rule stays as it is. */
const keep: PluginRun = async () => {
  const p = pending;
  if (!p || p.command === 'edit.cancel' || Date.now() - p.at > WAIT_MS) return { kept: false, said: 'Nothing was waiting for an answer.' };
  pending = null;
  return { kept: true, was: p.command, said: p.command === 'selected.off' || p.command === 'selected.on' ? 'Left as they are: nothing was changed.' : 'Left as it is: nothing was changed.' };
};

/* ------------------------------------------------------------------ adding a rule */

/*
 * One short form: its name, what it says, why, what it applies to and the state it starts in. The rest (examples, how
 * to fix it, its checks) is added after, in the opened rule. What a build will read follows what is typed, and so do
 * the warnings: a rule that says the same, one that says the opposite, a parked plan that goes against it, each with
 * its link. By voice the same form is filled in from what is said and read back; nothing is saved before "save the
 * rule". What is typed is kept on axHub (its `drafts` table) until it is saved or discarded, so a restart or a lost
 * connection loses nothing. Import and export sit with it: a file is looked at first (what it would add and change),
 * and nothing is brought in before `import.apply`.
 */
/** Where the form sits on the screen (in place of an opened rule) and its row among the drafts: never a rule's id, those start with a letter. */
const NEW = '0new';
type RuleState = typeof STATES[number];
interface NewFields { title: string; text: string; why: string; appliesTo: string[]; state: RuleState }
interface ImportLook { add: Json[]; change: Array<{ id: string; title: string; fields: Array<{ field: string; a: unknown; b: unknown; parts?: Json[] }> }>; same: string[]; problems: string[]; applied: boolean }
const NEW_PARTS: ReadonlyArray<{ id: 'title' | 'text' | 'why'; label: string; hint: string; lines: number; max: number }> = Object.freeze([
  { id: 'title', label: 'Name', hint: 'Short, and said the same way everywhere.', lines: 1, max: TITLE_MAX },
  { id: 'text', label: 'What it says', hint: 'In plain words: what a build must do.', lines: 5, max: TEXT_MAX },
  { id: 'why', label: 'Why', hint: 'What goes wrong without it. It can be left for later.', lines: 3, max: TEXT_MAX },
]);
/** The rule being written (not data: what is typed is on axHub too), whether it was spoken, and the file being looked at. */
let adding: { fields: NewFields; spoken: boolean } | null = null;
let importing: { name: string; file: Json; look: ImportLook; version: string } | null = null;
let newWarned: { key: string; at: number; list: Json[] } | null = null;

const stateOf = (v: unknown, or: RuleState = 'watch'): RuleState => ((STATES as readonly string[]).includes(low(str(v))) ? low(str(v)) as RuleState : or);
/** Scopes as they are typed or said ("screens and plugins", "ui"): the ones that are known; "everything" stands alone. */
function scopesOf(v: unknown): string[] {
  const said = (Array.isArray(v) ? v.map(str) : str(v).split(/,| and /)).map((x) => clean(x)).filter(Boolean);
  const ids = said.map((w) => Object.keys(SCOPES).find((id) => id === w || SCOPES[id] === w || SCOPES[id] === `${w}s`) ?? '').filter(Boolean);
  const out = [...new Set(ids)];
  return !out.length || out.includes('all') ? ['all'] : out;
}
const readsOf = (f: Pick<NewFields, 'title' | 'text'>): string => `${f.title.trim()}: ${f.text}`;
/** Something is typed that would be lost. */
const typedNew = (f: NewFields): boolean => Boolean(f.title.trim() || f.text.trim() || f.why.trim());
function newProblems(f: NewFields): string[] {
  const out: string[] = [];
  if (!f.title.trim()) out.push('A rule needs a name.');
  if (f.title.trim().length > TITLE_MAX) out.push(`The name is at most ${TITLE_MAX} characters.`);
  if (!f.text.trim()) out.push('A rule needs what it says.');
  if (f.text.length > TEXT_MAX) out.push(`What it says is too long (at most ${TEXT_MAX} characters).`);
  if (f.why.length > TEXT_MAX) out.push(`Why is too long (at most ${TEXT_MAX} characters).`);
  return out;
}

/** The form: the one being written, else what was kept on axHub from before, else an empty one that starts as its setting says. */
async function formOf(ctx: PluginContext): Promise<NonNullable<typeof adding>> {
  if (adding) return adding;
  const fields: NewFields = { title: '', text: '', why: '', appliesTo: ['all'], state: stateOf(await setting(ctx, 'newState')) };
  if ((await draftsOf(ctx)).has(NEW)) {
    try {
      const v = await ctx.table(DRAFTS).get(NEW);
      const f = isObj(v) && isObj(v.fields) ? v.fields : null;
      if (f) Object.assign(fields, { title: str(f.title), text: String(f.text ?? ''), why: String(f.why ?? ''), appliesTo: scopesOf(f.appliesTo), state: stateOf(f.state, fields.state) });
    } catch { /* axHub is away: an empty form */ }
  }
  adding = { fields, spoken: false };
  return adding;
}
/** Keep what is typed on axHub; a form with nothing typed keeps nothing. */
async function keepNew(ctx: PluginContext): Promise<void> {
  const a = adding;
  if (!a) return;
  const ids = await draftsOf(ctx);
  try {
    if (typedNew(a.fields)) { await ctx.table(DRAFTS).put(NEW, { fields: a.fields, at: new Date().toISOString() }); ids.add(NEW); }
    else if (ids.has(NEW)) { await ctx.table(DRAFTS).delete(NEW); ids.delete(NEW); }
  } catch { /* axHub is away: what is typed is still kept here while the plugin runs */ }
}
/** A new rule is being written, here or kept on axHub from before. */
async function newWaiting(ctx: PluginContext): Promise<boolean> {
  return adding ? typedNew(adding.fields) : (await draftsOf(ctx)).has(NEW);
}

/**
 * What the rule being typed runs into: a rule that says the same, one that says the opposite, a parked plan that goes
 * against it. Each in words, with what the other one says and the press (or the link) that opens it.
 */
async function newWarnings(ctx: PluginContext, f: NewFields, all: Listing): Promise<Json[]> {
  if (!f.title.trim() && !f.text.trim()) return [];
  const key = JSON.stringify([all.version, f.title, f.text]);
  if (newWarned && newWarned.key === key && Date.now() - newWarned.at < 30_000) return newWarned.list;
  const D = '(draft)';
  const raw = (await door<{ warnings: Json[] }>(ctx, 'warnings', { draft: { title: f.title, text: f.text } })).warnings;
  const list = raw.map((w, i) => {
    if (w.kind === 'plan') {
      const url = /^https:\/\//.test(str(w.url)) ? str(w.url) : '';
      return { id: `plan-${i}`, kind: 'plan', title: String(w.bTitle), plan: String(w.b), words: `The parked plan "${String(w.bTitle)}" goes against it.`, detail: `The plan says: ${String(w.against)}`,
        link: url ? { url, label: `Open the plan ${String(w.bTitle)}` } : null, raw: w };
    }
    const mine = w.a === D;
    const id = String(mine ? w.b : w.a); const title = String(mine ? w.bTitle : w.aTitle);
    const rule = all.rules.find((r) => r.id === id);
    const name = rule ? `rule ${rule.order}, ${title}` : `"${title}"`;
    return { id: `${String(w.kind)}-${id}`, kind: w.kind, rule: id, title, words: w.kind === 'same' ? `It says the same as ${name}.` : `It says the opposite of ${name}.`,
      detail: w.kind === 'same' ? (rule ? `That rule says: ${rule.text}` : '') : `That rule says: ${String(mine ? w.against : w.says)}`,
      link: { command: 'show', args: { id }, label: rule ? `Open rule ${rule.order}` : 'Open that rule' }, raw: w };
  });
  newWarned = { key, at: Date.now(), list };
  return list;
}

/** The form read out, as it would be saved. */
const readBack = (f: NewFields, warn: string): string => `New rule: ${f.title.trim()}. It says: ${f.text}${f.why.trim() ? ` Why: ${f.why.trim()}` : ''} It applies to ${appliesWords(f)} and starts ${stateWord(f.state)}.${warn} Say "save the rule" to keep it, or "discard the rule".`;
const START_NOTE: Readonly<Record<RuleState, string>> = Object.freeze({
  on: 'It starts On: a build is given the name and what it says as soon as it is saved.',
  watch: 'It starts on Watch: a build is not given it yet. Watch says what it would have stopped; turn it on when that looks right.',
  off: 'It starts Off: a build is not given it until it is turned on.',
});

/** What a file would change, as the screen shows it before anything is brought in. Looked at again when the rules changed since. */
async function importOf(ctx: PluginContext, all: Listing): Promise<Json | null> {
  const im = importing;
  if (!im) return null;
  if (im.version !== all.version) {
    try { im.look = await door<ImportLook>(ctx, 'import', { file: im.file, apply: false }); im.version = all.version; } catch { importing = null; return null; }
  }
  const look = im.look;
  const n = look.add.length + look.change.length;
  const bad = look.problems.length > 0;
  return {
    name: im.name, problems: look.problems.map(cap),
    add: look.add.map((s) => ({ id: String(s.id), title: String(s.title), text: String(s.text ?? ''), stateLabel: valueWords('state', s.state, all.states), applies: valueWords('appliesTo', s.appliesTo) })),
    change: look.change.map((c) => {
      const rule = all.rules.find((r) => r.id === c.id);
      return { id: c.id, title: c.title, number: rule?.order ?? null, link: rule ? { command: 'show', args: { id: c.id }, label: `Open rule ${rule.order}` } : null, what: labelsOf(c.fields.map((x) => x.field)),
        fields: c.fields.map((x) => ({ field: x.field, label: FIELD_LABEL[x.field] ?? x.field, a: valueWords(x.field, x.a, all.states), b: valueWords(x.field, x.b, all.states), parts: x.parts ?? null })) };
    }),
    same: look.same.length,
    words: bad ? `This file cannot be brought in. Nothing has changed.` : !n ? `Everything in this file is already here (${count(look.same.length, 'rule')}): nothing would change.`
      : `This file would add ${count(look.add.length, 'new rule')} and change ${count(look.change.length, 'rule')}; ${look.same.length} ${look.same.length === 1 ? 'is' : 'are'} the same. Nothing is deleted, and nothing has changed yet.`,
    apply: { command: 'import.apply', args: {}, label: `Bring in ${count(n, 'rule')}`, disabled: bad || !n },
    cancel: { command: 'import.cancel', args: {}, label: bad || !n ? 'Close' : 'Cancel' },
  };
}

/** The form as the screen draws it. */
async function newOf(ctx: PluginContext, all: Listing) {
  const a = await formOf(ctx);
  const f = a.fields;
  const problems = newProblems(f);
  const typed = typedNew(f);
  const warnings = await newWarnings(ctx, f, all);
  return {
    fields: f, typed, spoken: a.spoken,
    parts: NEW_PARTS,
    scopes: Object.keys(SCOPES).map((sc) => ({ id: sc, label: cap(SCOPES[sc]!), on: f.appliesTo.includes(sc), command: 'new.type', args: { scope: sc } })),
    states: STATES.map((s) => ({ id: s, label: all.states[s]?.label ?? cap(s), does: all.states[s]?.does ?? DOES[s] ?? '', on: f.state === s, command: 'new.type', args: { state: s } })),
    // exactly what a build will be given, as it is typed
    reads: readsOf(f), readsNote: START_NOTE[f.state],
    warnings: warnings.map(({ raw: _raw, ...w }) => w),
    warningsNote: !f.title.trim() && !f.text.trim() ? 'A rule that says the same, one that says the opposite, and parked plans that go against it show here as you type.'
      : warnings.length ? `${count(warnings.length, 'thing')} to look at first. It can still be saved.` : 'No rule says the same or the opposite, and no parked plan goes against it.',
    problems, words: !typed ? 'Nothing typed yet.' : problems[0] ?? (warnings.length ? `${count(warnings.length, 'warning')}. It can still be saved.` : 'Ready to save.'),
    later: 'Examples, how to fix it and its checks can be added after it is saved: open the rule and press Edit.',
    type: { command: 'new.type', args: {} },
    save: { command: 'save', args: {}, label: 'Save rule', disabled: problems.length > 0 },
    cancel: typed ? { command: 'discard', args: {}, label: 'Discard', confirm: 'Discard the new rule? What you typed is lost.' } : { command: 'discard', args: {}, label: 'Close' },
    // a rules file: picked on the page, looked at here first; the rules as a file
    importing: await importOf(ctx, all),
    file: { import: { command: 'import', args: { show: true }, label: 'Import' }, export: { command: 'export', args: {}, label: 'Export' } },
  };
}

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

/** Save a rule. One saved from the form ends the form (nothing of it is left on axHub) and, the form being on screen, opens the rule in its place. */
async function saveRule(ctx: PluginContext, rule: Json, fromForm: boolean) {
  const made = (await door<{ rule: Rule }>(ctx, 'add', { rule })).rule;
  warned = null; newWarned = null;
  if (fromForm) {
    adding = null;
    const ids = await draftsOf(ctx);
    if (ids.has(NEW)) { try { await ctx.table(DRAFTS).delete(NEW); ids.delete(NEW); } catch { /* it is offered again by New rule, and can be discarded there */ } }
    if (opened === NEW) await openOnScreen(ctx, made.id);
  }
  ctx.emit('rule.added', { id: made.id, title: made.title, state: made.state });
  return { rule: rowOf(made), added: made.id, undo: UNDO, said: `Saved as rule ${made.order}, ${made.title}. It is ${made.stateLabel === 'Watch' ? 'on Watch: it says what it would stop and stops nothing yet' : made.stateLabel.toLowerCase()}. Say "undo the rule change" to take it back.` };
}

/** The form on the screen, where an opened rule would be. A rule started before and not saved comes back. */
const newRule: PluginRun = async (_args, ctx) => {
  const all = await door<Listing>(ctx, 'list');
  if (all.source !== 'store') throw fail('not_available', 'The rules store cannot be reached, so no rule can be added until it is back.');
  const held = holds('new', {});
  if (held) return held;
  const a = await formOf(ctx);
  // asked for the form: a file that was being looked at is put away (nothing of it was brought in)
  comparing = null; importing = null;
  await openOnScreen(ctx, NEW);
  const back = typedNew(a.fields);
  return { adding: true, resumed: back, fields: a.fields,
    said: back ? `The new rule you had started is back${a.fields.title.trim() ? `: ${a.fields.title.trim()}` : ''}. Say "save the rule" to keep it, or "discard the rule".` : `New rule. Type its name and what it says, or say "new rule", then the rule. It starts ${stateWord(a.fields.state)}.` };
};

const NEW_WORDS: Readonly<Record<string, 'title' | 'text' | 'why' | 'appliesTo' | 'state'>> = Object.freeze({
  name: 'title', title: 'title', text: 'text', 'what it says': 'text', says: 'text', why: 'why', reason: 'why',
  applies: 'appliesTo', 'applies to': 'appliesTo', 'what it applies to': 'appliesTo', scope: 'appliesTo', state: 'state', starts: 'state', 'it starts': 'state',
});

/** What is typed into the form (one field or several), one of what it applies to flipped, the state it starts in; by voice, one part at a time. */
const newType: PluginRun = async (args, ctx) => {
  const a = await formOf(ctx);
  const next: NewFields = { ...a.fields, appliesTo: [...a.fields.appliesTo] };
  // by voice: "set the new rule's why to …", "… applies to plugins", "… starts on"
  const words = str(args.words);
  if (words) {
    const starts = clean(words).match(/^(?:it )?(?:starts?|state) (?:to |is |as )?(on watch|watch|on|off)$/);
    const m = words.match(/^(.+?) (?:to|is|says) (.+)$/);
    const field = starts ? 'state' : m ? NEW_WORDS[clean(m[1]!)] : undefined;
    if (!field) throw fail('invalid', 'Say which part and what it is: "set the new rule\'s why to …" (name, what it says, why, applies to, state).');
    const value = starts ? starts[1]! : m![2]!;
    if (field === 'state') { const s = /watch/.test(clean(value)) ? 'watch' : clean(value); if (!(STATES as readonly string[]).includes(s)) throw fail('invalid', 'A rule starts on, on Watch or off.'); next.state = s as RuleState; }
    else if (field === 'appliesTo') next.appliesTo = scopesOf(value);
    else next[field] = field === 'title' ? cap(value) : /[.!?]$/.test(value) ? cap(value) : `${cap(value)}.`;
    a.spoken = true;
  }
  for (const k of ['title', 'text', 'why'] as const) if (typeof args[k] === 'string') next[k] = k === 'title' ? (args[k] as string).replace(/[\r\n]+/g, ' ') : (args[k] as string);
  if (Array.isArray(args.appliesTo)) next.appliesTo = scopesOf(args.appliesTo);
  // "everything" stands alone; taking the last one off leaves everything
  const scope = low(str(args.scope));
  if (scope && SCOPES[scope]) next.appliesTo = scope === 'all' ? ['all'] : next.appliesTo.includes(scope) ? next.appliesTo.filter((x) => x !== scope) : [...next.appliesTo.filter((x) => x !== 'all'), scope];
  if (!next.appliesTo.length) next.appliesTo = ['all'];
  if (str(args.state)) next.state = stateOf(args.state, next.state);
  a.fields = next;
  await keepNew(ctx);
  const problems = newProblems(next);
  let warnings: Json[] = [];
  try { warnings = (await newWarnings(ctx, next, await door<Listing>(ctx, 'list'))).map(({ raw: _raw, ...w }) => w); } catch { /* the store is away: what is typed is still kept */ }
  const warn = warnings.length ? ` Careful: ${warnings.map((w) => String(w.words)).join(' ')}` : '';
  return { adding: true, fields: next, problems, reads: readsOf(next), warnings,
    said: words ? (problems.length ? `Set. ${problems.join(' ')}` : readBack(next, warn)) : problems[0] ?? (warnings.length ? `${count(warnings.length, 'warning')}. It can still be saved.` : 'Ready to save.') };
};

const add: PluginRun = async (args, ctx) => {
  // nothing named: the form
  if (!str(args.title) && !str(args.text) && !str(args.words)) return newRule(args, ctx);
  const rule = await draftOf(ctx, args);
  const warnings = (await door<{ warnings: Json[] }>(ctx, 'warnings', { draft: { title: rule.title, text: rule.text } })).warnings.map((w) => ({ ...w, words: warningWords({ ...w, aTitle: w.a === '(draft)' ? rule.title : w.aTitle, bTitle: w.b === '(draft)' ? rule.title : w.bTitle }) }));
  // a form sends its fields and is saved; a spoken rule fills the form in and is read back first, with what it would clash with
  const spoken = !str(args.title) && !!str(args.words);
  if (args.confirm === true || (!spoken && args.preview !== true) || (spoken && (await setting(ctx, 'readBack')) === false)) return { ...(await saveRule(ctx, rule, false)), warnings };
  const fields: NewFields = { title: String(rule.title), text: String(rule.text), why: String(rule.why ?? ''), appliesTo: scopesOf(rule.appliesTo), state: stateOf(rule.state) };
  // a rule already being written is not written over
  const had = await newWaiting(ctx) ? (await formOf(ctx)).fields : null;
  if (had && typedNew(had) && (had.title.trim() !== fields.title || had.text !== fields.text)) throw fail('invalid', `A new rule is already being written${had.title.trim() ? ` ("${had.title.trim()}")` : ''}. Say "save the rule" or "discard the rule" first.`);
  const held = holds('add', args);
  if (held) return held;
  adding = { fields, spoken: true };
  await keepNew(ctx);
  comparing = null; importing = null;
  await openOnScreen(ctx, NEW).catch(() => undefined);
  const warn = warnings.length ? ` Careful: ${warnings.map((w) => w.words).join('; ')}.` : '';
  return { draft: rule, reads: readsOf(fields), warnings, needsConfirm: true, said: readBack(fields, warn) };
};

/** Save the rule in the form (typed, or spoken and read back). */
const save: PluginRun = async (_args, ctx) => {
  if (!(await newWaiting(ctx)) && !adding) throw fail('not_available', 'No new rule is waiting to be saved. Say "new rule", then the rule.');
  const f = (await formOf(ctx)).fields;
  const problems = newProblems(f);
  if (problems.length) throw fail('invalid', problems.join(' '));
  return saveRule(ctx, { title: f.title.trim(), text: f.text, why: f.why, appliesTo: f.appliesTo, state: f.state }, true);
};

/** Drop the rule in the form: nothing saved, nothing of it left on axHub; the form goes from the screen. */
const discard: PluginRun = async (_args, ctx) => {
  if (!adding && !(await newWaiting(ctx)) && opened !== NEW) throw fail('not_available', 'No new rule is waiting.');
  const f = (await formOf(ctx)).fields;
  const had = typedNew(f);
  const title = f.title.trim();
  adding = null; newWarned = null;
  const ids = await draftsOf(ctx);
  if (ids.has(NEW)) { try { await ctx.table(DRAFTS).delete(NEW); ids.delete(NEW); } catch { throw fail('not_available', 'axHub did not answer, so the new rule could not be discarded. Try again in a moment.'); } }
  if (opened === NEW && !importing) { const P = panesOf(ctx); const s = await panesState(ctx); const next = P.openPaneItem(s, null); opened = next.open; sheet = next.sheet; }
  return { discarded: title, changed: had, said: had ? `Discarded ${title ? `"${title}"` : 'the new rule'}. Nothing was saved.` : 'Closed the new rule. Nothing was typed.' };
};

/* ------------------------------------------------------------------ ticked rows */

/** The rules a tick is about: one named (id, number or name), several ids, or what was said. */
async function tickedOf(ctx: PluginContext, args: Json): Promise<Rule[]> {
  if (Array.isArray(args.ids)) {
    const all = await door<Listing>(ctx, 'list');
    const ids = new Set(args.ids.map(str));
    const hit = all.rules.filter((r) => ids.has(r.id));
    if (!hit.length) throw fail('not_available', 'None of those rules is in the list.');
    return hit;
  }
  return [(await ruleOf(ctx, args)).rule];
}

/** Tick a rule (or untick it: `on: false`; a press with neither flips it). */
const tick = (want?: boolean): PluginRun => async (args, ctx) => {
  const rows = await tickedOf(ctx, args);
  const to = want ?? (typeof args.on === 'boolean' ? args.on : !rows.every((r) => ticked.has(r.id)));
  for (const r of rows) { if (to) ticked.add(r.id); else ticked.delete(r.id); }
  const one = rows.length === 1 ? `rule ${rows[0]!.order}, ${rows[0]!.title}` : count(rows.length, 'rule');
  return { ticked: [...ticked], count: ticked.size, said: `${to ? 'Ticked' : 'Unticked'} ${one}. ${ticked.size ? `${count(ticked.size, 'rule is', 'rules are')} ticked.` : 'Nothing is ticked.'}` };
};

/** Tick every rule in the list as it is shown now (with its search and filters). */
const tickAll: PluginRun = async (_args, ctx) => {
  const all = await door<Listing>(ctx, 'list', { ...lastFilter });
  for (const r of all.rules) ticked.add(r.id);
  return { ticked: [...ticked], count: ticked.size, said: `Ticked all ${count(all.rules.length, 'rule')} in the list.` };
};

const tickNone: PluginRun = async () => {
  const had = ticked.size;
  ticked = new Set();
  return { ticked: [], count: 0, changed: had > 0, said: had ? `Unticked ${count(had, 'rule')}.` : 'Nothing was ticked.' };
};

/** On, Watch or Off for every ticked rule at once; only the rules not in that state yet are changed, and said. */
async function setTicked(ctx: PluginContext, args: Json, state: 'on' | 'watch' | 'off') {
  const all = await door<Listing>(ctx, 'list', { ...lastFilter });
  const picked = all.rules.filter((r) => ticked.has(r.id));
  if (!picked.length) throw fail('invalid', 'No rule is ticked. Tick the rules first: "tick rule 3".');
  const change = picked.filter((r) => r.state !== state);
  const word = stateWord(state);
  if (!change.length) return { changed: 0, said: `The ${count(picked.length, 'ticked rule is', 'ticked rules are')} already ${word}.` };
  // rules on Watch that would have stopped builds are shown first, like one rule turned on
  if (state === 'on' && args.confirm !== true) {
    const caught = change.filter((r) => r.state === 'watch' && (r.tally?.wouldBreak ?? 0) > 0);
    if (caught.length) {
      pending = { command: 'selected.on', id: '', at: Date.now() };
      return { needsConfirm: true, asked: true, review: true, rules: caught.map(rowOf), said: `${count(caught.length, 'of them is', 'of them are')} on Watch and would have stopped builds: ${caught.map((r) => `rule ${r.order} (${count(r.tally!.wouldBreak, 'time')})`).join(', ')}. Say "confirm the rule change" to turn ${change.length === 1 ? 'it' : 'them'} on, or "leave the rule as it is".` };
    }
  }
  if (state === 'off' && args.confirm !== true) {
    const guarded = await asksAbout(ctx, change);
    if (guarded.length) {
      pending = { command: 'selected.off', id: '', at: Date.now() };
      return { needsConfirm: true, asked: true, protects: guarded.map((r) => r.protects), said: `${count(guarded.length, 'of them protects', 'of them protect')} something: ${guarded.map((r) => `rule ${r.order} protects ${r.protects}`).join('; ')}. Turning ${change.length === 1 ? 'it' : 'them'} off means nothing protects that any more. Say "confirm the rule change" to go ahead.` };
    }
  }
  const done: Rule[] = []; let failed = '';
  for (const r of change) {
    try { done.push((await door<{ rule: Rule }>(ctx, 'change', { id: r.id, patch: { state } })).rule); } catch (e) { failed = (e as Error).message; break; }
  }
  pending = null; warned = null;
  lastBulk = done.length > 1 ? { ids: done.map((r) => r.id), state, action: 'state' } : null;
  if (done.length) ctx.emit('rule.changed', { ids: done.map((r) => r.id), fields: ['state'], state });
  const left = change.length - done.length;
  const same = picked.length - change.length;
  return { changed: done.length, rules: done.map(rowOf), ...(done.length ? { undo: UNDO } : {}),
    said: `${count(done.length, 'rule is', 'rules are')} ${word} now${same ? ` (${same} already ${same === 1 ? 'was' : 'were'})` : ''}.${left ? ` ${count(left, 'rule was', 'rules were')} not changed: ${failed}` : ''}${done.length ? ` Say "undo the rule change" to take ${done.length === 1 ? 'it' : 'them'} back.` : ''}` };
}

/** One of the two row heights. */
const rowsHeight: PluginRun = async (args, ctx) => {
  const said = clean(str(args.height ?? args.words));
  const now = String(await setting(ctx, 'rowHeight'));
  const want = /comfort|tall|big|roomy|more/.test(said) ? 'comfortable' : /compact|short|small|dense|less/.test(said) ? 'compact' : said ? '' : now === 'compact' ? 'comfortable' : 'compact';
  if (!want) throw fail('invalid', 'Say which row height: compact or comfortable.');
  if (want !== now) {
    try { await ctx.settings.set('rowHeight', want); } catch { throw fail('not_available', 'axHub did not answer, so the row height could not be kept. Try again in a moment.'); }
  }
  return { rowHeight: want, changed: want !== now, said: want === now ? `The rows are already ${want}.` : want === 'compact' ? 'The rows are compact now: one line each.' : 'The rows are comfortable now: what each rule says shows under its name.' };
};

const undo: PluginRun = async (_args, ctx) => {
  // rules that were changed together (the ticked ones) go back together, as long as nothing else was changed since
  const bulk = lastBulk; lastBulk = null;
  if (bulk) {
    const back: Rule[] = []; const done: string[] = [];
    for (let i = 0; i < bulk.ids.length; i++) {
      const e = (await door<{ entry: Json | null }>(ctx, 'undoable')).entry;
      if (!e || e.action !== bulk.action || !bulk.ids.includes(String(e.rule)) || done.includes(String(e.rule))) break;
      const r = await door<{ undone: Json | null; rule: Rule | null }>(ctx, 'undo');
      if (!r.undone) break;
      // (a rule the import added is gone again: there is no rule to hand back)
      done.push(String(e.rule));
      if (r.rule) back.push(r.rule);
    }
    if (done.length) {
      warned = null; newWarned = null;
      ctx.emit('rule.undone', { ids: done, action: bulk.action });
      return { undone: { action: bulk.action, rules: done }, rules: back.map(rowOf),
        said: bulk.action === 'imported' ? `Took back the import: ${count(done.length, 'rule is', 'rules are')} as before it.` : `Took back: ${count(done.length, 'rule')} turned ${stateWord(bulk.state)}. ${done.length === 1 ? 'It is' : 'They are'} as ${done.length === 1 ? 'it was' : 'they were'}.` };
    }
  }
  const r = await door<{ undone: Json | null; rule: Rule | null }>(ctx, 'undo');
  if (!r.undone) return { undone: null, said: 'There is no change to take back.' };
  warned = null; newWarned = null; pending = null;
  ctx.emit('rule.undone', { id: r.undone.rule, action: r.undone.action });
  const what: Record<string, string> = { added: 'It is gone again', copied: 'The copy is gone', accepted: 'It is as it was before the proposal', imported: 'It is as it was before the import', removed: 'It is back', state: `It is ${r.rule ? stateWord(r.rule.state) : 'back'} again`, moved: `It is back at ${r.rule?.order ?? 'its place'}` };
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
  const { rule } = await ruleOf(ctx, refOf(args));
  const versions = (await door<{ versions: Array<{ v: number }> }>(ctx, 'versions', { id: rule.id })).versions;
  if (versions.length < 2) { if (comparing?.id === rule.id) comparing = null; return { rule: rowOf(rule), versions, fields: [], said: `${rule.title} has one version: it has not been changed.` }; }
  // none named = the last change: the version before against the one now; the older one is always on the left
  const last = versions[versions.length - 1]!.v;
  const one = Number(args.b) || last; const other = Number(args.a) || (one > 1 ? one - 1 : one + 1);
  const a = Math.min(one, other); const b = Math.max(one, other);
  if (a === b) throw fail('invalid', 'Pick two different versions to compare.');
  const d = await door<{ a: Json; b: Json; fields: Array<{ field: string }> }>(ctx, 'compare', { id: rule.id, a, b });
  // the two are put side by side in the opened rule too (not over changes that are not saved in another rule)
  if (args.keep !== false && !holds('compare', { id: rule.id, a, b }, rule.id)) { await openOnScreen(ctx, rule.id); comparing = { id: rule.id, a, b }; }
  return { rule: rowOf(rule), versions, a: d.a, b: d.b, fields: d.fields, said: d.fields.length ? `Between version ${a} and ${b} of ${rule.title}, ${d.fields.map((f) => f.field).join(' and ')} changed.` : `Versions ${a} and ${b} of ${rule.title} are the same.` };
};

const compareClose: PluginRun = async () => {
  const had = comparing !== null;
  comparing = null;
  return { changed: had, said: had ? 'Closed the comparison.' : 'No two versions are side by side.' };
};

const revert: PluginRun = async (args, ctx) => {
  // "restore rule 13 to version 2", "put rule 13 back to version 2"
  const m = str(args.words).match(/^(.+?) (?:back )?to version (.+)$/);
  const { rule } = await ruleOf(ctx, args, m ? m[1] : undefined);
  const v = Number(args.v ?? args.version) || (m ? numberOf(m[2]!) : null);
  if (!v) throw fail('invalid', 'Say which version: "restore rule 13 to version 2".');
  if (editing?.id === rule.id && changedOf(editing.fields, editing.base).length) throw fail('invalid', `Rule ${rule.order} has changes that are not saved. Save or discard them first.`);
  const next = (await door<{ rule: Rule }>(ctx, 'revert', { id: rule.id, v })).rule;
  warned = null;
  if (comparing?.id === rule.id) comparing = null;
  if (editing?.id === rule.id) editing = null;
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
  return { file, name: `rules-${String(file.exportedAt).slice(0, 10)}.json`, count: file.rules.length, said: `${count(file.rules.length, 'rule')} exported.` };
};

const importWords = (r: ImportLook): string => `${count(r.add.length, 'new rule')}, ${count(r.change.length, 'rule')} changed, ${r.same.length} the same`;
/** After an import: the rules it brought in go back together with one Undo. */
function imported(ctx: PluginContext, r: ImportLook): string[] {
  const ids = [...r.add.map((x) => String(x.id)), ...r.change.map((c) => c.id)];
  warned = null; newWarned = null; importing = null;
  lastBulk = ids.length > 1 ? { ids, state: '', action: 'imported' } : null;
  ctx.emit('rule.changed', { imported: true, added: r.add.length, changed: r.change.length });
  return ids;
}

/**
 * A rules file (one that Export made). It is looked at first: what it would add and change, and what is wrong with
 * it; nothing changes. `show` puts that look on the screen, beside the list, where `import.apply` brings it in and
 * `import.cancel` drops it. With no file (by voice) the place to pick one is put on the screen.
 */
const importRules: PluginRun = async (args, ctx) => {
  if (!isObj(args.file)) {
    const all = await door<Listing>(ctx, 'list');
    if (all.source !== 'store') throw fail('not_available', 'The rules store cannot be reached, so nothing can be brought in until it is back.');
    const held = holds('import', {});
    if (held) return held;
    await formOf(ctx);
    comparing = null;
    await openOnScreen(ctx, NEW);
    return { pick: true, said: 'Pick the rules file with Import on the Rules screen (one that Export made). You are shown what it would change before anything is brought in.' };
  }
  const r = await door<ImportLook>(ctx, 'import', { file: args.file, apply: args.apply === true });
  if (r.applied) imported(ctx, r);
  else if (args.show === true && !holds('import', {})) {
    const all = await door<Listing>(ctx, 'list');
    importing = { name: str(args.name).slice(0, 120) || 'The file', file: args.file, look: r, version: all.version };
    comparing = null;
    await openOnScreen(ctx, NEW);
  }
  const what = importWords(r);
  return { ...r, ...(r.applied && r.add.length + r.change.length ? { undo: UNDO } : {}), said: r.problems.length ? `That file cannot be brought in: ${r.problems.slice(0, 3).join('; ')}.` : r.applied ? `Imported: ${what}. Nothing was deleted.` : `This file would bring in ${what}; nothing is deleted. Nothing has changed yet: ${args.show === true ? 'say "bring the rules in" to go ahead, or "cancel the import"' : 'import it with apply to go ahead'}.` };
};

/** Yes to the file that was looked at: its rules are brought in. One Undo takes them all back. */
const importApply: PluginRun = async (_args, ctx) => {
  const im = importing;
  if (!im) throw fail('not_available', 'No rules file is waiting. Pick one with Import first.');
  const r = await door<ImportLook>(ctx, 'import', { file: im.file, apply: true });
  if (!r.applied) { im.look = r; throw fail('invalid', `That file cannot be brought in: ${r.problems.slice(0, 3).join('; ')}.`); }
  const ids = imported(ctx, r);
  return { ...r, ...(ids.length ? { undo: UNDO } : {}), said: ids.length ? `Imported: ${importWords(r)}. Nothing was deleted. Say "undo the rule change" to take it back.` : 'Nothing was brought in: everything in the file was already here.' };
};

/** No to the file that was looked at: nothing is brought in. */
const importCancel: PluginRun = async () => {
  const had = importing !== null;
  importing = null;
  return { changed: had, said: had ? 'The file was not brought in. Nothing changed.' : 'No rules file was waiting.' };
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
  // the new rule's form sits where an opened rule would; with the store away nothing can be added, so it goes
  const everyRule = listing.readOnly ? null : await door<Listing>(ctx, 'list');
  let form: Json | null = null;
  if (state.open === NEW) {
    if (everyRule) form = await newOf(ctx, everyRule); else { state = P.openPaneItem(state, null); opened = null; }
  } else if (state.open) {
    try { rule = await show({ id: state.open, keep: false, within: listing.rows.map((r) => ({ id: r.id, number: r.number, title: r.title })) }, ctx) as Json; } catch {
      // what was typed stays on axHub and comes back when the rule is edited again
      if (editing?.id === state.open) editing = null;
      if (comparing?.id === state.open) comparing = null;
      state = P.openPaneItem(state, null); opened = null;
    }
  }
  const layout = P.panesLayout(state, Number.isFinite(width) ? width : 0);
  const rules = P.DEFAULT_PANES_RULES;
  // how much of a row fits: the list gets what the filters and the opened rule leave
  const listWidth = layout.mode === 'pages' ? layout.width : layout.list.shown ? layout.width - (layout.side.width ?? 0) - (layout.detail.width ?? 0) : 0;
  return {
    $axf: P.PANES_CONTRACT, kind: 'panes', screen: 'rules', title: 'Rules', layout, fit: fitOf(listWidth), room: roomOf(Number(args.height)),
    limits: { side: rules.side, detail: rules.detail, listMin: rules.listMin, step: rules.step },
    parts: { side: { label: 'Filters' }, list: { label: 'Rules' }, detail: { label: form ? (form.importing ? 'Import rules' : 'New rule') : rule ? String((rule.rule as Json).title) : 'Rule' } },
    list: listing, rule, adding: form,
    // the screen as it will be laid out once a rule is opened from here: while a rule is on its way the page draws its
    // part there, as wide as it will be, so nothing moves when it comes
    ...(() => {
      const then = P.panesLayout(P.openPaneItem(state, state.open ?? NEW), Number.isFinite(width) ? width : 0);
      return { layoutOpen: then, fitOpen: fitOf(then.mode === 'pages' ? then.width : then.list.shown ? then.width - (then.side.width ?? 0) - (then.detail.width ?? 0) : 0) };
    })(),
    // a change that waits for his answer: beside the rule it is about when that rule is on screen, else over the list
    question: await (async () => {
      if (!everyRule) return null;
      const q = await questionOf(ctx, everyRule.rules);
      if (!q) return null;
      const ruleShown = Boolean(rule) && (layout.mode === 'pages' ? layout.page === 'detail' : layout.detail.shown);
      const listShown = layout.mode === 'pages' ? layout.page !== 'detail' : layout.list.shown;
      return { ...q, where: ruleShown && (q.id === state.open || !listShown) ? 'rule' : 'list' };
    })(),
    // the search and the filters in use, as the page keeps them in its address: a link, or the back button, opens
    // this very list again
    address: listing.filter,
    said: layout.mode === 'pages'
      ? (layout.page === 'detail' ? (form ? `The new rule is open. Say "back to the rules" for the list.` : `Rule ${String((rule?.rule as Json | undefined)?.number ?? '')} is open. Say "back to the rules" for the list.`) : `${String(listing.said)}${layout.sheet ? ' The filters are up.' : ''}`)
      : `${String(listing.said)}${form ? ' The new rule is open beside the list.' : rule ? ` Rule ${String((rule.rule as Json).number)} is open beside the list.` : ''}`,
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
  const held = holds('back', {});
  if (held) return held;
  comparing = null;
  const P = panesOf(ctx);
  const s = await panesState(ctx);
  await keepPanes(ctx, P.openPaneItem(s, null));
  // what was typed into a new rule is kept: New rule brings it back
  const kept = s.open === NEW && adding !== null && typedNew(adding.fields);
  return { said: s.open ? `Back to the rules.${kept ? ' The new rule is kept: press New rule to carry on.' : ''}` : 'No rule was open.' };
};
export const commands: PluginModule['commands'] = {
  open, summary, find, show, next: step(1), previous: step(-1), unchecked, broken, add, new: newRule, 'new.type': newType, save, discard, change, copy, move, on, watch, off, remove, confirm, keep, undo, reset,
  edit, 'edit.type': editType, 'edit.save': editSave, 'edit.cancel': editCancel, 'edit.stay': editStay,
  history, compare, 'compare.close': compareClose, revert, results, warnings, propose, proposals, accept, decline, export: exportRules, import: importRules, 'import.apply': importApply, 'import.cancel': importCancel,
  views, 'view.save': viewSave, 'view.delete': viewDelete,
  'filter.by': filterBy, 'filter.off': filterOff, 'filter.clear': filterClear,
  select: tick(), unselect: tick(false), 'select.all': tickAll, 'select.none': tickNone,
  'selected.on': (args, ctx) => setTicked(ctx, args, 'on'), 'selected.watch': (args, ctx) => setTicked(ctx, args, 'watch'), 'selected.off': (args, ctx) => setTicked(ctx, args, 'off'),
  'rows.height': rowsHeight,
  screen, back: close, filters, 'filters.close': filtersClose,
  'layout.wider': sizeBy(1), 'layout.narrower': sizeBy(-1), 'layout.resize': resize, 'layout.fold': fold(true), 'layout.unfold': fold(false), 'layout.reset': layoutReset,
};

/** Nothing of a change waiting for a yes, or of a file being looked at, outlives the plugin. Changes typed into a rule, and
   a new rule being written, are on axHub (its `drafts` table) and come back when that rule is edited, or New rule is pressed, again. */
export function stop(): void { adding = null; importing = null; newWarned = null; pending = null; lastBulk = null; lastFilter = {}; warned = null; opened = null; sheet = false; ticked = new Set(); editing = null; comparing = null; draftIds = null; }
