/**
 * The Rules plugin's own door to the rules store (rules-store@1), through the shell's commands only.
 *
 * Brett, Dec 31 2026: "I want the framework rules to be in a tab, and my rules in a tab." Every rule has an origin
 * (mine, framework, gate) that is set when it is made and never changes, except when he moves it. All three stay one
 * store; a tab is only a way to look. This file is what the screen and its dialog ask:
 *
 *   rulesByOrigin      every rule with its origin, how it is caught and what differs from its default; counts per origin
 *   moveRule           the one move: a rule to My rules or to Framework rules (only Brett; the store refuses the rest)
 *   defaultOf          a framework rule he changed: "Changed by you", his words beside the default's
 *   putBack            put it back on the default (all of it, or the fields named)
 *   started, keepStarted, dropStarted   a rule started in the New rule box and not saved: kept on axHub, in the
 *                      plugin's own `drafts` table, so it is still there after a restart or on another device
 *   caughtOf           Checked by code, or Read by the build, and what that means for the rule
 *   keepCheck          keep the check made for a rule with it (data of a kind the framework's runner knows), or say
 *                      which check it waits for
 *   originsList        why each rule that was there before origins got the one it has, and his moves since
 *
 * Nothing is kept here and nothing but the plugin contract is imported: the rules are asked from the shell
 * (`amberx.rules.*`); a host without the store answers "not available" and nothing breaks.
 */
import type { PluginContext } from '../../../../framework/core/amberx-plugin-contract';

type Json = Record<string, unknown>;
export const ORIGINS = Object.freeze(['mine', 'framework', 'gate'] as const);
export type Origin = (typeof ORIGINS)[number];
/** The tabs, in the order they are shown, in the store's own words. */
export const ORIGIN_LABEL: Readonly<Record<Origin, string>> = Object.freeze({ mine: 'My rules', framework: 'Framework rules', gate: 'Gates' });
export const CAUGHT_LABEL = Object.freeze({ code: 'Checked by code', read: 'Read by the build' } as const);
export type Caught = keyof typeof CAUGHT_LABEL;

/** A check kept with a rule as data: its kind (files, each, count, exists) and what that kind needs. */
export interface RuleCheck { kind: string; [key: string]: unknown }
export interface StoreRule {
  id: string; owner: string; kind: string; title: string; text: string; why: string; good: string; bad: string; fix: string;
  appliesTo: string[]; state: 'on' | 'watch' | 'off'; order: number; checks: string[]; source: string; edited: string[];
  shipped: Json | null; changedBy: string; changedAt: string;
  origin: Origin; check: RuleCheck | null; waits: string;
}
export interface RuleDefault { changed: boolean; label: string; fields: Array<{ field: string; yours: unknown; shipped: unknown }>; shipped: Json | null }
export interface OriginCounts { mine: number; framework: number; gate: number; all: number }
export interface Started { text: string; at: string }

const DOOR = 'amberx.rules';
const DRAFTS = 'drafts';
/** The row of the New rule box among the drafts: never a rule's id (those start with a letter). */
const STARTED = '0said';
const STARTED_MAX = 20000;

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const cap = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

/** Ask the rules store, through the shell. A host without it (or without this command) says so in plain words. */
async function door<T = Json>(ctx: PluginContext, command: string, args: Json = {}): Promise<T> {
  const r = await ctx.run(`${DOOR}.${command}`, args);
  if (r.ok) return r as unknown as T;
  if (r.code === 'not_available' && /amberx\.rules/.test(r.message)) throw fail('not_available', command === 'origin' || command === 'check' || command === 'origins'
    ? 'This host cannot do that with the rules yet.' : 'The rules store is not available on this host.');
  throw fail(r.code, cap(r.message));
}

/** A row as the store answered it, read carefully: one from a store that has no origins yet reads as the store would give it. */
function ruleOf(v: unknown): StoreRule {
  const r = isObj(v) ? v : {};
  const owner = String(r.owner ?? 'framework');
  const origin: Origin = (ORIGINS as readonly unknown[]).includes(r.origin) ? (r.origin as Origin) : owner !== 'framework' && !owner.startsWith('plugins/') ? 'gate' : r.source === 'brett' ? 'mine' : 'framework';
  return {
    id: String(r.id ?? ''), owner, kind: String(r.kind ?? 'rule'), title: String(r.title ?? ''), text: String(r.text ?? ''), why: String(r.why ?? ''), good: String(r.good ?? ''), bad: String(r.bad ?? ''), fix: String(r.fix ?? ''),
    appliesTo: Array.isArray(r.appliesTo) ? r.appliesTo.map(String) : ['all'], state: r.state === 'watch' || r.state === 'off' ? r.state : 'on', order: Number(r.order) || 0,
    checks: Array.isArray(r.checks) ? r.checks.map(String) : [], source: String(r.source ?? ''), edited: Array.isArray(r.edited) ? r.edited.map(String) : [], shipped: isObj(r.shipped) ? r.shipped : null,
    changedBy: String(r.changedBy ?? ''), changedAt: String(r.changedAt ?? ''), origin, check: isObj(r.check) && typeof r.check.kind === 'string' ? (r.check as RuleCheck) : null, waits: typeof r.waits === 'string' ? r.waits : '',
  };
}

/** How many rules each origin has. */
export function countsOf(rules: readonly Pick<StoreRule, 'origin'>[]): OriginCounts {
  const out: OriginCounts = { mine: 0, framework: 0, gate: 0, all: rules.length };
  for (const r of rules) out[r.origin] += 1;
  return out;
}

/** The rules of one tab, in the order the store gave them. */
export const ofOrigin = <T extends Pick<StoreRule, 'origin'>>(rules: readonly T[], origin: Origin): T[] => rules.filter((r) => r.origin === origin);

/** A framework rule he changed stays a framework rule, marked Changed by you: the fields that differ, his words beside the default's. */
export function defaultOf(r: Pick<StoreRule, 'edited' | 'shipped'> & Json): RuleDefault {
  const shipped = r.shipped;
  const fields = shipped ? r.edited.filter((f) => !same(r[f], shipped[f])).map((f) => ({ field: f, yours: r[f], shipped: shipped[f] })) : [];
  return { changed: fields.length > 0, label: fields.length ? 'Changed by you' : '', fields, shipped };
}

/** Which it is, Checked by code or Read by the build, and one line on what that means for this rule. */
export function caughtOf(r: Pick<StoreRule, 'checks' | 'check' | 'waits' | 'state'>): { by: Caught; label: string; says: string } {
  const by: Caught = r.checks.length > 0 || r.check ? 'code' : 'read';
  const does = r.state === 'on' ? 'On: a build that breaks it is stopped and told which rule, where and how to fix it.' : r.state === 'watch' ? 'Watch: a build that breaks it is only told so.' : 'Off: it is not checked.';
  if (by === 'code') return { by, label: CAUGHT_LABEL.code, says: `A check with no AI looks at every build. ${does}` };
  return { by, label: CAUGHT_LABEL.read, says: r.waits ? `It needs a check the framework has no kind for yet (${r.waits}). Until then the splitter and every step it applies to read it before the work starts.`
    : 'It is a judgment call: the splitter and every step it applies to read it before the work starts.' };
}

/**
 * Every rule (off ones too) with its origin, and how many each origin has. `filter` is the list command's own
 * (search, state, appliesTo, owner, kind, checked, result, by); the counts are over every rule, whatever the filter.
 */
export async function rulesByOrigin(ctx: PluginContext, filter: Json = {}): Promise<{ source: string; version: string; rules: StoreRule[]; counts: OriginCounts; shown: OriginCounts }> {
  const filtered = Object.keys(filter).length > 0;
  const got = await door<{ source: string; version: string; rules: unknown[] }>(ctx, 'list', filter);
  const rules = got.rules.map(ruleOf);
  const all = filtered ? (await door<{ rules: unknown[] }>(ctx, 'list')).rules.map(ruleOf) : rules;
  return { source: String(got.source ?? ''), version: String(got.version ?? ''), rules, counts: countsOf(all), shown: countsOf(rules) };
}

/** One rule, as the store holds it now. */
export async function ruleById(ctx: PluginContext, id: string): Promise<StoreRule> {
  return ruleOf((await door<{ rule: unknown }>(ctx, 'get', { id })).rule);
}

/** The one move: a rule to My rules (`mine`) or to Framework rules (`framework`). Only Brett; a gate stays a gate. */
export async function moveRule(ctx: PluginContext, id: string, to: Origin): Promise<StoreRule> {
  if (to !== 'mine' && to !== 'framework') throw fail('invalid', 'A rule moves to My rules or to Framework rules.');
  return ruleOf((await door<{ rule: unknown }>(ctx, 'origin', { id, to })).rule);
}

/** Put a rule back on its default: every field, or only the ones named. */
export async function putBack(ctx: PluginContext, id: string, fields?: readonly string[]): Promise<StoreRule> {
  return ruleOf((await door<{ rule: unknown }>(ctx, 'reset', { id, ...(fields && fields.length ? { fields: [...fields] } : {}) })).rule);
}

/** Keep the check made for a rule with it (null = none), or say in plain words which check it waits for. */
export async function keepCheck(ctx: PluginContext, id: string, check: RuleCheck | null, waits = ''): Promise<StoreRule> {
  return ruleOf((await door<{ rule: unknown }>(ctx, 'check', { id, check, waits })).rule);
}

/** Why each rule got its origin when origins were written down, and his moves since. */
export async function originsList(ctx: PluginContext): Promise<{ counts: OriginCounts; record: { at: string; rows: Array<{ id: string; owner: string; title: string; origin: Origin; reason: string }>; moves: Array<{ id: string; from: Origin; to: Origin; by: string; at: string }> } | null }> {
  const got = await door<{ counts: OriginCounts; record: Json | null }>(ctx, 'origins');
  return { counts: got.counts, record: isObj(got.record) ? (got.record as never) : null };
}

/* ------------------------------------------------------------------ a rule started and not saved */

/** What was typed or said in the New rule box and not saved yet (null = nothing). Kept on axHub, so it is there after a restart. */
export async function started(ctx: PluginContext): Promise<Started | null> {
  let v: unknown;
  try { v = await ctx.table(DRAFTS).get(STARTED); } catch { return null; }
  return isObj(v) && typeof v.text === 'string' && v.text.trim() ? { text: v.text, at: String(v.at ?? '') } : null;
}

/** Keep what is in the box while it is being written; an empty box keeps nothing. Answers whether axHub took it. */
export async function keepStarted(ctx: PluginContext, text: string, at: string = new Date().toISOString()): Promise<boolean> {
  const t = String(text ?? '').slice(0, STARTED_MAX);
  try {
    if (t.trim()) await ctx.table(DRAFTS).put(STARTED, { text: t, at });
    else await ctx.table(DRAFTS).delete(STARTED);
    return true;
  } catch { return false; /* axHub is away: the box still holds it while the plugin runs */ }
}

/** The rule was saved or discarded: nothing is left of it. */
export async function dropStarted(ctx: PluginContext): Promise<boolean> {
  try { await ctx.table(DRAFTS).delete(STARTED); return true; } catch { return false; }
}
