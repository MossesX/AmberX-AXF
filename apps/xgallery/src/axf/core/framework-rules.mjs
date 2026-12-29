/**
 * framework-rules@1: the framework's own rules, one file (framework/schemas/framework-rules.json), read only through
 * this module. The CLI (framework/cli/framework-rules.mjs, `axf rules`), the CI check (framework/spec/check-framework-rules.mjs)
 * and the checks that take data from a rule (framework/spec/check-plugin-own-folder.mjs → `sharedFiles`) all read it here.
 *
 *   rule = { id, title, text, on, appliesTo: [scope…], checks: [ci-checks id…], why, early?: { <check id>: "<command>" },
 *            …extra data a check reads }
 *
 * Enforcing them (`axf rules check`, the PostToolUse hook in .claude/settings.json, CI's sweep): scopesFor(changed files)
 * → rulesFor → checksForFiles → run → failureMessage names the rule a failed check enforces.
 *
 * The rules store (rules-store@1, framework/core/rules-store.ts): every rule and every gate of every owner (framework,
 * splitter, pipeline, sandbox-gate, merge-gate, plugins/<id>) is one row of one table in axHub's Postgres, read through
 * one door (framework/core/rules-api.ts, served through axHub). The Node readers (CI, the pipeline, the gates,
 * deploy/claude-headless.sh) ask the door here: `rulesThroughDoor({ owner, appliesTo })` answers their slice with its
 * version, and `loadRulesLive()` the framework's own list as a framework-rules@1 document. Nothing here reads the table
 * or holds a database password. This file's `rules` and `store` are the shipped defaults (`storeDefaults`): when axHub
 * or the database cannot be reached they are in force, never no rules.
 *
 * Pure: no writes. `loadRules()` reads the file, `rulesThroughDoor()` asks the door; the other functions work on what
 * they are handed.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FORMAT = 'framework-rules@1';
export const RULES_FILE = join(dirname(fileURLToPath(import.meta.url)), '../schemas/framework-rules.json');
export const ALL = 'all';
const ID_RE = /^[a-z][a-z0-9-]{1,63}$/;
const SCOPE_RE = /^[a-z][a-z0-9-]{0,30}$/;
const FIELDS = ['id', 'title', 'text', 'on', 'appliesTo', 'checks', 'why'];

/** The rules document (throws when the file can't be read or isn't JSON). */
export function loadRules(file = RULES_FILE) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** Problems with a rules document, each one plain sentence; [] = valid. `knownChecks` (a Set of ci-checks ids) is optional. */
export function validateRules(doc, knownChecks = null) {
  const out = [];
  if (!doc || typeof doc !== 'object') return ['the rules file is not an object'];
  if (doc.$axf !== FORMAT) out.push(`$axf must be "${FORMAT}"`);
  if (!Array.isArray(doc.rules) || !doc.rules.length) return [...out, 'rules must be a non-empty list'];
  const seen = new Set();
  doc.rules.forEach((r, i) => {
    const at = `rule ${i + 1}${r && r.id ? ` (${r.id})` : ''}`;
    if (!r || typeof r !== 'object') { out.push(`${at} is not an object`); return; }
    for (const f of FIELDS) if (!(f in r)) out.push(`${at}: missing ${f}`);
    if (typeof r.id !== 'string' || !ID_RE.test(r.id)) out.push(`${at}: id must be a short lowercase slug`);
    else if (seen.has(r.id)) out.push(`${at}: id is used twice`);
    else seen.add(r.id);
    for (const f of ['title', 'text', 'why']) if (typeof r[f] !== 'string' || !r[f].trim()) out.push(`${at}: ${f} must be text`);
    if (typeof r.on !== 'boolean') out.push(`${at}: on must be true or false`);
    if (!Array.isArray(r.appliesTo) || !r.appliesTo.length || r.appliesTo.some((s) => typeof s !== 'string' || !SCOPE_RE.test(s)))
      out.push(`${at}: appliesTo must be a list of scope slugs`);
    if (!Array.isArray(r.checks) || r.checks.some((c) => typeof c !== 'string' || !c)) out.push(`${at}: checks must be a list of ci-checks ids`);
    else {
      if (r.on && !r.checks.length) out.push(`${at}: a rule that is on names at least one check`);
      if (knownChecks) for (const c of r.checks) if (!knownChecks.has(c)) out.push(`${at}: check "${c}" is not in framework/cli/ci-checks.mjs`);
    }
    if ('early' in r) {
      if (!r.early || typeof r.early !== 'object' || Array.isArray(r.early)) out.push(`${at}: early must be { <check id>: "<command>" }`);
      else for (const [c, run] of Object.entries(r.early)) {
        if (!Array.isArray(r.checks) || !r.checks.includes(c)) out.push(`${at}: early names "${c}", which is not one of its checks`);
        if (typeof run !== 'string' || !run.trim()) out.push(`${at}: early "${c}" must be a command`);
      }
    }
  });
  return out;
}

const scopeList = (s) => (Array.isArray(s) ? s : typeof s === 'string' && s ? s.split(',') : []).map((x) => String(x).trim().toLowerCase()).filter(Boolean);

/** The rules a build reads: only rules that are on, in order, for `all` or one of the build's scopes (none named = every rule that is on). */
export function rulesFor(doc, scopes = null) {
  const want = scopeList(scopes).filter((s) => s !== ALL);
  // numbered as every brief numbers them: the place in the store's order (store.order), else the place in this list
  const order = Array.isArray(doc.store?.order) ? doc.store.order : [];
  return doc.rules
    .map((r, i) => ({ ...r, n: order.includes(r.id) ? order.indexOf(r.id) + 1 : i + 1 }))
    .filter((r) => r.on && (!want.length || r.appliesTo.includes(ALL) || r.appliesTo.some((s) => want.includes(s))));
}

/** A rule by id, its number (1 = first) or the words of its title. */
export function findRule(doc, ref) {
  const r = String(ref ?? '').trim();
  if (!r) return null;
  const byId = doc.rules.find((x) => x.id === r);
  if (byId) return byId;
  if (/^\d+$/.test(r)) return doc.rules[Number(r) - 1] || null;
  const words = r.toLowerCase().split(/\s+/);
  const hits = doc.rules.filter((x) => words.every((w) => x.title.toLowerCase().includes(w)));
  return hits.sort((a, b) => a.title.length - b.title.length)[0] || null;
}

// ------------------------------------------------------------------ which rules a change can break

const PLUGIN_RE = /^apps\/console-web\/plugins\/([^/_.][^/]*)\//;
const UI_EXT = /\.(tsx|jsx|css|scss|html|kt)$/;
/** Files that define the rules or how they are checked: a change to them can break any rule. */
const RULE_SOURCES = ['framework/schemas/framework-rules.json', 'framework/core/framework-rules.mjs', 'framework/cli/framework-rules.mjs', 'framework/cli/ci-checks.mjs'];

/**
 * The scopes a changed path belongs to ([] = no rule can be broken by it: docs, Claude files, notes). `sharedFiles` (the
 * plugin-folder rule's list) count as plugin: a plugin must never edit them by hand.
 */
export function scopesOf(path, doc = null) {
  const p = String(path || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || /^(_claude|changes|sessions|logs|docs)\//.test(p) || /\.(md|txt)$/.test(p)) return [];
  if (RULE_SOURCES.includes(p)) return [ALL];
  const out = new Set();
  const shared = doc ? doc.rules.flatMap((r) => (Array.isArray(r.sharedFiles) ? r.sharedFiles : [])) : [];
  if (PLUGIN_RE.test(p) || shared.includes(p)) out.add('plugin');
  if (UI_EXT.test(p) || /\/assets(-overrides)?\//.test(p) || /^framework\/(react|ui|assets|libs)\//.test(p)) out.add('ui');
  if (/^apps\/[^/]+\//.test(p) || /^framework\/(templates|boilerplates)\//.test(p) || p === 'framework/cli/build-engine.mjs') out.add('app');
  if (/\.py$/.test(p) || /(^|\/)server\//.test(p) || /^services\//.test(p)) out.add('server');
  if (/^services\/axf-data\//.test(p) || /^framework\/core\/data-/.test(p)) out.add('data');
  if (!out.size && /^(framework|apps|services|deploy)\//.test(p)) out.add(ALL);
  return [...out];
}

/** Every scope a list of changed paths touches (`all` = every rule that is on). */
export function scopesFor(files, doc = null) {
  const s = new Set();
  for (const f of files || []) for (const x of scopesOf(f, doc)) s.add(x);
  return s.has(ALL) ? [ALL] : [...s];
}

/** The console plugin folders a list of paths touches. */
export const pluginsOf = (files) => [...new Set((files || []).map((f) => String(f).match(PLUGIN_RE)?.[1]).filter(Boolean))].sort();

/**
 * What to run for a change: [{ rule, n, check, run }] — every check of every rule that is on and covers one of the
 * change's scopes, in rule order, each check once (with the first rule that names it).
 *   checks   the ci-checks registry ([{ id, run, always }]); a check it does not hold is listed with run: null.
 *   early    only what is cheap enough to run right after a file is written: the registry's `always` scanners, plus a
 *            rule's `early` command for a check (`{plugin}` = once per touched plugin folder; skipped when none).
 *   only     optional Set of check ids to keep (CI's pick for the same change), so a build runs what CI runs.
 */
export function checksForFiles(doc, files, { checks = [], early = false, only = null } = {}) {
  const scopes = scopesFor(files, doc);
  if (!scopes.length) return [];
  const by = new Map(checks.map((c) => [c.id, c]));
  const plugins = pluginsOf(files);
  const out = []; const seen = new Set();
  for (const r of rulesFor(doc, scopes[0] === ALL ? null : scopes)) {
    for (const id of r.checks) {
      if (seen.has(id) || (only && !only.has(id))) continue;
      const c = by.get(id);
      const narrow = early && r.early && r.early[id];
      if (narrow) {
        const runs = narrow.includes('{plugin}') ? plugins.map((p) => narrow.replaceAll('{plugin}', p)) : [narrow];
        runs.forEach((run, i) => out.push({ rule: r.id, n: r.n, title: r.title, text: r.text, check: runs.length > 1 ? `${id}:${plugins[i]}` : id, what: c?.what || '', run }));
        seen.add(id);
        continue;
      }
      if (early && !(c && c.always)) continue;
      seen.add(id);
      out.push({ rule: r.id, n: r.n, title: r.title, text: r.text, check: id, what: c?.what || '', run: c ? c.run : null });
    }
  }
  return out;
}

/** The rules that are on and name a check (CI says which rule a failed check enforces). */
export function rulesOfCheck(doc, checkId) {
  const id = String(checkId).split(':')[0];
  return rulesFor(doc).filter((r) => r.checks.includes(id));
}

/** One failed check, in plain words: which rule it breaks, what the rule asks, how to run it again. */
export function failureMessage(item, detail = '') {
  const lines = [`✗ Breaks rule ${item.n}, "${item.title}" (${item.rule}): the check ${item.check} failed${item.what ? ` (${item.what})` : ''}.`,
    `  The rule: ${item.text}`];
  if (detail) lines.push(`  What it found: ${detail}`);
  lines.push(`  Run it again: ${item.run ? String(item.run).split('\n')[0] + (String(item.run).includes('\n') ? ' …' : '') : `node framework/cli/framework-rules.mjs run ${item.rule}`}`);
  return lines.join('\n');
}

/** The rules as numbered text, as a build's brief carries them. */
export function brief(rules) {
  if (!rules.length) return '';
  return ['Framework rules (framework/schemas/framework-rules.json; only rules that are on):',
    ...rules.map((r, i) => `${i + 1}. ${r.title}: ${r.text}`)].join('\n');
}

// ------------------------------------------------------------------ the rules store: shipped defaults, slices, the door

export const STORE_FRAME = 'rules-store@1';
export const STORE_KINDS = ['rule', 'gate'];
export const STORE_STATES = ['on', 'watch', 'off'];
/** What a row's default is made of (and what a change can touch). */
export const STORE_FIELDS = ['kind', 'title', 'text', 'why', 'appliesTo', 'state', 'checks', 'value', 'good', 'bad', 'fix'];
/** A shipped rule's dates until someone changes it (the day the framework's rules became one list). */
export const STORE_SHIPPED_AT = '2026-12-17T00:00:00.000Z';
/** The door when nothing names another (AXF_RULES_URL; `off` = the shipped defaults, no request). */
export const STORE_DOOR_PATH = '/framework/rules';
const RULE_KEYS = new Set(['id', 'title', 'text', 'on', 'appliesTo', 'checks', 'why', 'good', 'bad', 'fix']);

const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const snapOf = (r) => canon({ kind: r.kind, title: r.title, text: r.text, why: r.why, appliesTo: r.appliesTo, state: r.state, checks: r.checks, value: r.value ?? null, good: r.good ?? '', bad: r.bad ?? '', fix: r.fix ?? '' });

/**
 * The shipped defaults as store rows, in order: the framework's own list first (`store.order`), then every other
 * owner's rows as the file lists them. A row: { id, owner, kind, title, text, why, appliesTo, state, order, checks,
 * value, good, bad, fix, extra, source: 'default', edited, shipped, ownerMay, changedBy, changedAt, from }. `store.edits` (fields of a
 * shipped rule Brett had changed when the old table was brought over) are applied: his value, `edited`, and the
 * default kept in `shipped` so the difference can be shown. The same rows as rules-store.ts `rulesDefaults`.
 */
export function storeDefaults(doc = loadRules()) {
  const st = doc.store || {};
  const base = (r) => ({ value: null, extra: null, source: 'default', edited: [], ownerMay: [], from: '', ...r });
  const rows = [];
  for (const r of doc.rules || []) {
    const extra = Object.fromEntries(Object.entries(r).filter(([k]) => !RULE_KEYS.has(k)));
    rows.push(base({ id: r.id, owner: 'framework', kind: 'rule', title: r.title, text: r.text, why: r.why || '', good: r.good || '', bad: r.bad || '', fix: r.fix || '', appliesTo: [...r.appliesTo], state: r.on === false ? 'off' : 'on',
      checks: [...(r.checks || [])], extra: Object.keys(extra).length ? canon(extra) : null, changedBy: 'framework', changedAt: STORE_SHIPPED_AT, from: 'framework/schemas/framework-rules.json' }));
  }
  for (const r of st.rows || [])
    rows.push(base({ id: r.id, owner: r.owner, kind: r.kind, title: r.title, text: r.text, why: r.why || '', good: r.good || '', bad: r.bad || '', fix: r.fix || '', appliesTo: [...r.appliesTo], state: r.state, checks: [...(r.checks || [])],
      value: r.value === undefined ? null : canon(r.value), changedBy: r.by || 'framework', changedAt: r.at || STORE_SHIPPED_AT, from: r.from || '' }));
  for (const r of rows) {
    r.shipped = snapOf(r);
    const e = (st.edits || {})[r.id];
    if (!e) continue;
    r.edited = STORE_FIELDS.filter((f) => f in e);
    for (const f of r.edited) r[f] = canon(e[f]);
    r.changedBy = e.by || r.changedBy; r.changedAt = e.at || r.changedAt;
  }
  const owners = [];
  for (const r of rows) if (!owners.includes(r.owner)) owners.push(r.owner);
  const at = new Map((st.order || []).map((id, i) => [id, i]));
  const out = [];
  for (const o of owners) {
    const mine = rows.filter((r) => r.owner === o);
    if (o === 'framework') mine.sort((a, b) => (at.has(a.id) ? at.get(a.id) : 1e9) - (at.has(b.id) ? at.get(b.id) : 1e9));
    mine.forEach((r, i) => out.push({ id: r.id, owner: r.owner, kind: r.kind, title: r.title, text: r.text, why: r.why, appliesTo: r.appliesTo, state: r.state, order: i + 1, checks: r.checks,
      value: r.value, good: r.good, bad: r.bad, fix: r.fix, extra: r.extra, source: r.source, edited: r.edited, shipped: r.shipped, ownerMay: r.ownerMay, changedBy: r.changedBy, changedAt: r.changedAt, from: r.from }));
  }
  return out;
}

const listOf = (v) => (Array.isArray(v) ? v : typeof v === 'string' && v ? v.split(',') : []).map((x) => String(x).trim()).filter(Boolean);
const ownerRank = (o) => { const i = ['framework', 'splitter', 'pipeline', 'sandbox-gate', 'merge-gate'].indexOf(o); return i < 0 ? 99 : i; };

/**
 * One reader's slice: the rows of its owner(s) and kind(s) that apply to what it builds (`all` rows always do), in
 * order. `state` defaults to what is in force or watched (on, watch); `any` = every row, off ones too.
 */
export function sliceRules(rows, q = {}) {
  const owners = listOf(q.owner); const kinds = listOf(q.kind);
  const want = listOf(q.appliesTo).map((s) => s.toLowerCase()).filter((s) => s !== ALL);
  const st = listOf(q.state); const states = !st.length ? ['on', 'watch'] : st.includes('any') ? STORE_STATES : st;
  return rows
    .filter((r) => (!owners.length || owners.includes(r.owner)) && (!kinds.length || kinds.includes(r.kind)) && states.includes(r.state)
      && (!want.length || r.appliesTo.includes(ALL) || r.appliesTo.some((s) => want.includes(s))))
    .sort((a, b) => ownerRank(a.owner) - ownerRank(b.owner) || (a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : 0) || a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The version of a list of rows: changes when any row a reader acts on changes (the same hash as rules-store.ts). */
export function rulesVersion(rows) {
  const text = JSON.stringify(rows.map((r) => canon([r.id, r.owner, r.kind, r.title, r.text, r.why, r.appliesTo, r.state, r.order, r.checks, r.value ?? null, r.extra ?? null, r.good ?? '', r.bad ?? '', r.fix ?? ''])));
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${rows.length}-${(h >>> 0).toString(16).padStart(8, '0')}`;
}

/** The slice the shipped defaults answer (what is in force when the door cannot be reached). */
export function defaultSlice(q = {}, doc = loadRules(), reason = '') {
  const rules = sliceRules(storeDefaults(doc), q);
  return { frame: STORE_FRAME, source: 'defaults', version: `d${rulesVersion(rules)}`, rules, ...(reason ? { reason } : {}) };
}

/** Where the door is: AXF_RULES_URL, else axHub (AXHUB_URL) + /framework/rules; '' when it is switched off. */
export function doorUrl(env = process.env) {
  const u = String(env.AXF_RULES_URL || '').trim();
  if (u.toLowerCase() === 'off') return '';
  if (u) return u.replace(/\/+$/, '');
  return `${String(env.AXHUB_URL || 'https://axhub.amberxai.com').replace(/\/+$/, '').replace(/\/mcp$/, '')}${STORE_DOOR_PATH}`;
}

/**
 * A reader's slice through the door: { frame, source: 'store' | 'defaults', version, rules, reason? }. Asks
 * `GET <door>?owner=&kind=&appliesTo=&state=` (the hub's own token when the environment has one; never a database
 * password). Any failure (no network, a refusal, an answer that is not a slice) answers the shipped
 * defaults with why in `reason`: a reader always has rules. Never throws.
 *   opts: { url, fetch, token, timeoutMs (4000), doc (the defaults document), env }
 */
export async function rulesThroughDoor(q = {}, opts = {}) {
  const env = opts.env || process.env;
  let doc;
  const defaults = (why) => defaultSlice(q, doc ??= opts.doc || loadRules(), why);
  const url = opts.url === undefined ? doorUrl(env) : String(opts.url || '').replace(/\/+$/, '');
  const ask = opts.fetch || globalThis.fetch;
  if (!url) return defaults('the door is switched off (AXF_RULES_URL=off)');
  if (typeof ask !== 'function') return defaults('this Node has no fetch');
  const qs = new URLSearchParams();
  for (const k of ['owner', 'kind', 'appliesTo', 'state']) { const v = listOf(q[k]).join(','); if (v) qs.set(k, v); }
  const token = opts.token ?? env.AXHUB_TOKEN ?? '';
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs || 4000);
  try {
    const res = await ask(`${url}${qs.size ? `?${qs}` : ''}`, { headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, signal: ctl.signal });
    if (!res.ok) return defaults(`the door answered ${res.status}`);
    const body = await res.json();
    if (!body || body.frame !== STORE_FRAME || !Array.isArray(body.rules) || typeof body.version !== 'string') return defaults('the door answered something that is not a slice');
    if (body.source !== 'store') return { ...defaults(body.reason || 'the store could not be reached'), via: 'door' };
    return { frame: STORE_FRAME, source: 'store', version: body.version, rules: body.rules };
  } catch (e) {
    return defaults(`the door could not be reached (${e && e.name === 'AbortError' ? 'timed out' : (e && e.message) || e})`);
  } finally { clearTimeout(timer); }
}

/**
 * A framework-rules@1 document made of store rows (the framework's rules of a slice), so rulesFor, checksForFiles,
 * findRule and brief work on what the store holds: on = state on; a watched rule keeps `state: 'watch'` and is not on.
 */
export function rulesDocOf(slice, doc = loadRules()) {
  const rules = slice.rules.filter((r) => r.owner === 'framework' && r.kind === 'rule')
    .map((r) => ({ id: r.id, title: r.title, text: r.text, on: r.state === 'on', state: r.state, appliesTo: r.appliesTo, checks: r.checks, why: r.why, ...(r.extra || {}) }));
  return { $axf: FORMAT, scopes: doc.scopes, rules, source: slice.source, version: slice.version };
}

/** The framework's own list as the store holds it now (the shipped defaults when the door cannot be reached). */
export async function loadRulesLive(opts = {}) {
  const doc = opts.doc || loadRules();
  return rulesDocOf(await rulesThroughDoor({ owner: 'framework', kind: 'rule', state: 'any' }, { ...opts, doc }), doc);
}
