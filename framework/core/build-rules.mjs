/**
 * Build rules (build-rules@1). Build build-rules-tab-gate-rules-vps-owns, Brett Nov 15 2026: "Can we put these in a build
 * rules tab on the VPS in that rules plugin? Will it enforce it? Will the VPS make sure it builds the home card instead of
 * Claude? Remove it from Claude so it doesn't build it twice. Remove everything for all the builders from Claude so it don't
 * happen twice and put them all in that plugin."
 *
 * Every rule a build has to follow is one record in one store the VPS owns. Each rule says who does it (doer: vps |
 * session), whether a machine can do or verify it (kind), when the VPS acts (phase), how it is checked and fixed, and
 * which brief block carries it when the session is the doer. `briefBlocks` renders the session's share for dispatch; a
 * vps rule never reaches a brief, so nothing is done twice. Contract: framework/spec/BUILD-RULES.md.
 *
 * Rules first (build rules-first-every-build-step-knows-runs, Brett Dec 5 2026: "It should go without saying that you want
 * to know the rules before you do the build."): the same store carries two things that are never written to store.json.
 * The read-only group `ci-conventions` is made at read time from the axf-check@1 headers of the checks CI runs
 * (framework/core/check-rules.mjs collect()), one row per check, so it cannot drift from them. The built-in session rule
 * `preflight` tells every step to read the rules list first and to run the pre-flight before it finishes. `load()` hands
 * both out beside the stored rules, and `briefBlocks` starts the session's brief with the rules list for the step's
 * declared files and ends it with the pre-flight line.
 *
 * Records: build-rule@1, build-rules-store@1, build-rule-history@1 (append-only JSONL), brief-blocks@1.
 * Pure parts take their clock as an argument; the store functions (storeDir, load, save, commit) and ciConventions()
 * (which only reads the check scripts) are the only IO.
 */
import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// check-rules@1: the one source of the conventions CI enforces. A checkout that does not carry it yet still loads the
// store; the ci-conventions group then says why it is empty.
let CR = null; let CR_ERROR = '';
try { CR = await import('./check-rules.mjs'); } catch (e) { CR_ERROR = e?.code === 'ERR_MODULE_NOT_FOUND' ? 'framework/core/check-rules.mjs is not in this checkout' : `framework/core/check-rules.mjs did not load: ${String(e?.message ?? e).slice(0, 200)}`; }

export const SCHEMA = 'build-rules@1';
export const RULE_FRAME = 'build-rule@1';
export const STORE_FRAME = 'build-rules-store@1';
export const HISTORY_FRAME = 'build-rule-history@1';
export const BLOCKS_FRAME = 'brief-blocks@1';
export const VERSION = 1;

/** Who does the rule: the VPS by itself (dispatcher, launcher, hooks, gate, CI, a fixer) or the Claude session. */
export const DOERS = Object.freeze(['vps', 'session']);
/** mechanical = a checker, hook or fixer can do or verify it; judgement = it needs reasoning. */
export const KINDS = Object.freeze(['mechanical', 'judgement']);
/** When the VPS acts: before dispatch, at dispatch (brief + launch context), after the session / PR, or at the gate. */
export const PHASES = Object.freeze(['before', 'dispatch', 'after', 'gate']);
/** The brief blocks a session rule can ride in (the orchestrator's Look / API / Checkpoints lines, the Rules bullets). */
export const BRIEF_BLOCKS = Object.freeze(['look', 'api', 'checkpoints', 'rules']);
/** builds = a build session or the pipeline; interactive = a session with Brett present (never in a headless brief); all = both. */
export const APPLIES = Object.freeze(['builds', 'interactive', 'all']);
/** What `check` holds: nothing, a command line, or a checker id (`gate:ui-review`, `store:home-card`, `fixer:<fixer id>`). */
export const CHECK_KINDS = Object.freeze(['none', 'command', 'checker']);
/** Fixer ids a vps rule may name in `autofix`. An open list: a new fixer is a line here and a runner in the dispatcher. */
export const FIXERS = Object.freeze(['home-card', 'scale-adopt', 'ui-review-submit', 'glossary-catalog', 'tracker', 'chrome-settings-backfill', 'shared-assets-bake', 'builds-live-link',
  'help-stub', 'shipped-features', 'api-parity', 'tracker-threads', 'run-ci-checks', 'pr-open-link']);
/** What a history line records. */
export const HISTORY_ACTIONS = Object.freeze(['seed', 'migrate', 'add', 'edit', 'toggle', 'remove', 'restore']);

/** Rule groups: `store` = the rows of store.json (editable); `ci-conventions` = made at read time from the checks, read-only. */
export const STORE_GROUP = 'store';
export const CI_GROUP = 'ci-conventions';
export const GROUPS = Object.freeze([STORE_GROUP, CI_GROUP]);
/** Every ci-conventions row id starts with this, so a generated row is told from a stored one by its id alone. */
export const CI_ID_PREFIX = 'ci-conv-';
export const CI_SOURCE = 'framework/core/check-rules.mjs';
/** The generated rules list every build reads first (written by `node framework/cli/check-rules.mjs render`). */
export const RULES_LIST_FILE = '_claude/rules/CHECK-RULES.md';
/** The brief's rules list is the full text for the step's files up to this many characters, then the short form. */
export const RULES_LIST_MAX = 8000;
/** The pre-flight a step runs before it may finish; `<id>` and `<sN>` become the build and the step in a brief. */
export const PREFLIGHT_ID = 'preflight';
export const PREFLIGHT_COMMAND = 'node framework/cli/preflight.mjs run --build <id> --step <sN>';
/**
 * Rules that are part of every store without being written to it: a stored row with the same id wins (an edit or a
 * switch-off writes it), and a built-in rule cannot be removed, only switched off.
 */
export const NATIVE_RULES = Object.freeze([Object.freeze({
  id: PREFLIGHT_ID, title: 'Rules first, and a green pre-flight before the step finishes',
  text: `Read the rules list first, before any code is written. Before you finish, run \`${PREFLIGHT_COMMAND}\`: it runs the checks CI runs for the files you touched and the generators whose output you must commit. A red pre-flight is fixed in this same session; never finish red.`,
  doer: 'session', kind: 'mechanical', phase: 'after', enabled: true, check: 'dispatcher:preflight', autofix: '', briefBlock: 'rules', applies: 'builds', when: Object.freeze({}),
  note: 'Built in (Brett, Dec 5 2026: "that\'s gotta go first"). The dispatcher refuses to mark a step done without a recorded green pre-flight.',
})]);

export const ID_PATTERN = '^[a-z0-9][a-z0-9-]{0,47}$';
export const RULES_MAX = 400;
export const TITLE_MAX = 160;
export const TEXT_MAX = 4000;
export const SOURCES_MAX = 40;
export const KEYWORDS_MAX = 20;
export const REASON_MAX = 600;
/** The store folder rule: the env override, the hub mount now, axf-data later, a home folder where neither exists. */
export const STORE_DIR = Object.freeze({ env: 'AXF_BUILD_RULES_DIR', now: '/projects/amberx-axf/_data/build-rules', later: 'axf-data', fallback: '~/.axf/build-rules' });
export const FILES = Object.freeze({ store: 'store.json', history: 'history.jsonl', lock: 'store.lock' });
export const SEED_REL = '_claude/builds/build-rules/seed.json';

const ID_RE = new RegExp(ID_PATTERN);
const str = (v, n = 300) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const bool = (v, d = false) => (typeof v === 'boolean' ? v : d);
const int = (v, d = 0) => (Number.isInteger(v) && v >= 0 ? v : d);
const iso = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : '');
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const oneOf = (list, v, d) => (list.includes(v) ? v : d);
const strs = (v, n) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map((s) => str(s, 60)).filter(Boolean).slice(0, n);
const clone = (v) => JSON.parse(JSON.stringify(v));

// ------------------------------------------------------------------ records

/** What `check` holds. */
export function checkKind(rule) {
  const c = str(obj(rule).check, REASON_MAX);
  if (!c) return 'none';
  return /^(node|npx|python3?|bash|sh|pnpm|npm)\s/.test(c) ? 'command' : 'checker';
}

/** The brief conditions, cleaned: only the keys that are set. */
export function normWhen(w) {
  const x = obj(w); const out = {};
  if (typeof x.ui === 'boolean') out.ui = x.ui;
  const k = strs(x.keywords, KEYWORDS_MAX); if (k.length) out.keywords = k;
  return out;
}

/** One source line a rule was written at before the store: verbatim, with where. */
export function normSource(s) {
  const x = obj(s);
  const line = int(x.line);
  return {
    source: str(x.source, 200) || (x.file ? `${str(x.file, 200)}:${line}` : ''), file: str(x.file, 200), line,
    ...(int(x.to) ? { to: int(x.to) } : {}), ...(Number.isInteger(x.part) && x.part >= 0 ? { part: x.part } : {}),
    text: str(x.text, TEXT_MAX), ...(int(x.pass) ? { pass: int(x.pass) } : {}),
  };
}

/** One rule, normalised: bad enums fall back to the safe side (session, judgement, rules block, enabled). */
export function normRule(r, at = new Date().toISOString()) {
  const x = obj(r);
  const doer = oneOf(DOERS, x.doer, 'session');
  const createdAt = iso(x.createdAt) || at;
  return {
    $axf: RULE_FRAME, id: str(x.id, 48), title: str(x.title, TITLE_MAX), text: str(x.text, TEXT_MAX),
    doer, kind: oneOf(KINDS, x.kind, 'judgement'), phase: oneOf(PHASES, x.phase, doer === 'vps' ? 'after' : 'dispatch'), enabled: bool(x.enabled, true),
    check: str(x.check, REASON_MAX), autofix: str(x.autofix, 60), briefBlock: oneOf(BRIEF_BLOCKS, x.briefBlock, 'rules'), applies: oneOf(APPLIES, x.applies, 'builds'),
    when: normWhen(x.when), sources: (Array.isArray(x.sources) ? x.sources : []).slice(0, SOURCES_MAX).map(normSource).filter((s) => s.source && s.text),
    rev: Math.max(1, int(x.rev, 1)), createdAt, updatedAt: iso(x.updatedAt) || createdAt, updatedBy: str(x.updatedBy, 80),
    ...(x.note ? { note: str(x.note, REASON_MAX) } : {}),
  };
}

/** Errors in one rule (empty = valid). */
export function ruleErrors(r, path = 'rule') {
  const out = [];
  const x = obj(r);
  if (!ID_RE.test(String(x.id || ''))) out.push(`${path}.id must match ${ID_PATTERN}`);
  if (!str(x.title, TITLE_MAX)) out.push(`${path}.title is one line`);
  if (!str(x.text, TEXT_MAX)) out.push(`${path}.text says the rule`);
  if (!DOERS.includes(x.doer)) out.push(`${path}.doer is one of ${DOERS.join(', ')}`);
  if (!KINDS.includes(x.kind)) out.push(`${path}.kind is one of ${KINDS.join(', ')}`);
  if (!PHASES.includes(x.phase)) out.push(`${path}.phase is one of ${PHASES.join(', ')}`);
  if (typeof x.enabled !== 'boolean') out.push(`${path}.enabled is true or false`);
  if (x.check !== undefined && typeof x.check !== 'string') out.push(`${path}.check is a command or a checker id`);
  if (x.autofix !== undefined && typeof x.autofix !== 'string') out.push(`${path}.autofix is a fixer id`);
  if (x.autofix && x.doer !== 'vps') out.push(`${path}.autofix needs doer vps`);
  if (x.briefBlock !== undefined && !BRIEF_BLOCKS.includes(x.briefBlock)) out.push(`${path}.briefBlock is one of ${BRIEF_BLOCKS.join(', ')}`);
  if (x.applies !== undefined && !APPLIES.includes(x.applies)) out.push(`${path}.applies is one of ${APPLIES.join(', ')}`);
  if (x.when !== undefined && (x.when === null || typeof x.when !== 'object' || Array.isArray(x.when))) out.push(`${path}.when is an object`);
  if (x.sources !== undefined) {
    if (!Array.isArray(x.sources)) out.push(`${path}.sources is a list`);
    else { if (x.sources.length > SOURCES_MAX) out.push(`${path}.sources holds at most ${SOURCES_MAX}`); x.sources.forEach((s, i) => { const y = obj(s); if (!str(y.source, 200) && !str(y.file, 200)) out.push(`${path}.sources[${i}] names where (source or file)`); if (!str(y.text, TEXT_MAX)) out.push(`${path}.sources[${i}].text is the verbatim line`); }); }
  }
  if (x.rev !== undefined && !(Number.isInteger(x.rev) && x.rev >= 1)) out.push(`${path}.rev is a whole number from 1`);
  if (x.$axf !== undefined && x.$axf !== RULE_FRAME) out.push(`${path}.$axf is ${RULE_FRAME}`);
  return out;
}

/** An empty store. */
export function emptyStore(at = new Date().toISOString()) {
  return { $axf: STORE_FRAME, rev: 0, at, updatedBy: '', rules: [] };
}

/** The store, normalised: rules in order, duplicate ids dropped (first wins), at most RULES_MAX. */
export function normStore(doc, at = new Date().toISOString()) {
  const d = obj(doc);
  const seen = new Set(); const rules = [];
  for (const r of Array.isArray(d.rules) ? d.rules : []) { const n = normRule(r, iso(d.at) || at); if (!n.id || seen.has(n.id)) continue; seen.add(n.id); rules.push(n); }
  const sf = obj(d.seededFrom);
  return {
    $axf: STORE_FRAME, rev: int(d.rev), at: iso(d.at) || at, updatedBy: str(d.updatedBy, 80), rules: rules.slice(0, RULES_MAX),
    ...(d.seededFrom ? { seededFrom: { file: str(sf.file, 200), at: iso(sf.at) || at, pass: int(sf.pass), count: int(sf.count) } } : {}),
  };
}

/** Errors in a store document (empty = valid). */
export function storeErrors(doc) {
  const out = [];
  const d = obj(doc);
  if (d.$axf !== STORE_FRAME) out.push(`$axf is ${STORE_FRAME}`);
  if (!Number.isInteger(d.rev) || d.rev < 0) out.push('rev is a whole number');
  if (!iso(d.at)) out.push('at is an ISO date-time');
  if (!Array.isArray(d.rules)) { out.push('rules is a list'); return out; }
  if (d.rules.length > RULES_MAX) out.push(`rules holds at most ${RULES_MAX}`);
  const ids = new Set();
  d.rules.forEach((r, i) => { out.push(...ruleErrors(r, `rules[${i}]`)); const id = obj(r).id; if (ids.has(id)) out.push(`rules[${i}].id ${id} appears twice`); ids.add(id); });
  return out;
}

/** A reason for a write: { title, description }. A plain string is the title. */
export function normReason(r) {
  if (typeof r === 'string') return { title: str(r, 200), description: '' };
  const x = obj(r);
  return { title: str(x.title, 200), description: str(x.description, REASON_MAX) };
}

/** One history line, normalised. */
export function normHistory(h) {
  const x = obj(h);
  return {
    $axf: HISTORY_FRAME, at: iso(x.at), by: str(x.by, 80), action: oneOf(HISTORY_ACTIONS, x.action, 'edit'), ...(x.id ? { id: str(x.id, 48) } : {}), rev: int(x.rev),
    ...(int(x.ruleRev) ? { ruleRev: int(x.ruleRev) } : {}), ...(Number.isInteger(x.count) ? { count: int(x.count) } : {}),
    ...(x.before ? { before: normRule(x.before, iso(x.at) || undefined) } : {}), ...(x.after ? { after: normRule(x.after, iso(x.at) || undefined) } : {}),
    reason: normReason(x.reason),
  };
}

/** Errors in a history line (empty = valid). */
export function historyErrors(h, path = 'history') {
  const out = [];
  const x = obj(h);
  if (x.$axf !== HISTORY_FRAME) out.push(`${path}.$axf is ${HISTORY_FRAME}`);
  if (!iso(x.at)) out.push(`${path}.at is an ISO date-time`);
  if (!str(x.by, 80)) out.push(`${path}.by names who`);
  if (!HISTORY_ACTIONS.includes(x.action)) out.push(`${path}.action is one of ${HISTORY_ACTIONS.join(', ')}`);
  if (!Number.isInteger(x.rev) || x.rev < 0) out.push(`${path}.rev is the store revision`);
  if (['add', 'edit', 'toggle', 'remove', 'restore'].includes(x.action) && !ID_RE.test(String(x.id || ''))) out.push(`${path}.id names the rule`);
  if (['seed', 'migrate'].includes(x.action) && !Number.isInteger(x.count)) out.push(`${path}.count says how many rules`);
  if (!str(obj(x.reason).title || x.reason, 200)) out.push(`${path}.reason.title says what happened`);
  return out;
}

// ------------------------------------------------------------------ changes (pure)

/**
 * One change applied to a store → { store, entry, errors }. Pure: `at` and `by` come in. Change shapes:
 *   { action: 'add', rule, reason }                    a new rule (id unique)
 *   { action: 'edit', id, patch, reason }              fields of one rule; id, rev, createdAt and sources never change by patch
 *   { action: 'toggle', id, enabled, reason }          on / off
 *   { action: 'remove', id, reason }                   taken out (History keeps it)
 *   { action: 'restore', id, to: build-rule@1, reason } put back as an earlier `after` (or a removed rule)
 * The store's rev and at move, the rule's rev moves on edit / toggle / restore, and the entry is the history line.
 */
export function apply(store, change, { at = new Date().toISOString(), by = 'session' } = {}) {
  const s = normStore(store, at);
  const c = obj(change);
  const action = oneOf(HISTORY_ACTIONS, c.action, '');
  const reason = normReason(c.reason);
  const fail = (...errors) => ({ store: s, entry: null, errors });
  if (!action || action === 'seed' || action === 'migrate') return fail(`action is one of add, edit, toggle, remove, restore`);
  if (!reason.title) return fail('reason.title says what is about to happen');
  const target = action === 'add' ? str(obj(c.rule).id, 48) : str(c.id, 48);
  if (isGeneratedId(target)) return fail(`rules.${target} is in the read-only group ${CI_GROUP}: it is made from the axf-check@1 header of its check, change the header`);
  if (action === 'remove' && isNativeId(target)) return fail(`rules.${target} is built in: switch it off instead`);
  const rev = s.rev + 1;
  const base = { $axf: HISTORY_FRAME, at, by, action, rev, reason };
  const idx = s.rules.findIndex((r) => r.id === str(c.id, 48));
  const cur = idx >= 0 ? s.rules[idx] : null;
  let after = null; let before = cur;
  if (action === 'add') {
    const n = normRule({ ...obj(c.rule), rev: 1, createdAt: at, updatedAt: at, updatedBy: by }, at);
    const errs = ruleErrors(n);
    if (errs.length) return fail(...errs);
    if (s.rules.some((r) => r.id === n.id)) return fail(`rules.${n.id} already exists`);
    if (s.rules.length >= RULES_MAX) return fail(`rules holds at most ${RULES_MAX}`);
    after = n; before = null;
    s.rules.push(after);
  } else {
    if (!cur && action !== 'restore') return fail(`rules.${str(c.id, 48) || '?'} does not exist`);
    if (action === 'remove') { s.rules.splice(idx, 1); }
    else if (action === 'toggle') {
      if (typeof c.enabled !== 'boolean') return fail('enabled is true or false');
      if (cur.enabled === c.enabled) return fail(`rules.${cur.id} is already ${c.enabled ? 'on' : 'off'}`);
      after = { ...cur, enabled: c.enabled, rev: cur.rev + 1, updatedAt: at, updatedBy: by };
    } else if (action === 'edit') {
      const p = obj(c.patch);
      const locked = ['id', 'rev', 'createdAt', 'sources', '$axf'].filter((k) => p[k] !== undefined);
      if (locked.length) return fail(`patch cannot change ${locked.join(', ')}`);
      const n = normRule({ ...cur, ...p, when: p.when !== undefined ? p.when : cur.when, id: cur.id, rev: cur.rev + 1, createdAt: cur.createdAt, sources: cur.sources, updatedAt: at, updatedBy: by }, at);
      const errs = ruleErrors(n);
      if (errs.length) return fail(...errs);
      const same = (k) => JSON.stringify(n[k]) === JSON.stringify(cur[k]);
      if (Object.keys(n).every((k) => ['rev', 'updatedAt', 'updatedBy'].includes(k) || same(k))) return fail(`rules.${cur.id}: nothing changed`);
      after = n;
    } else if (action === 'restore') {
      const to = normRule({ ...obj(c.to), id: str(c.id, 48) || obj(c.to).id }, at);
      const errs = ruleErrors(to);
      if (errs.length) return fail(...errs);
      after = { ...to, rev: (cur ? cur.rev : to.rev) + 1, updatedAt: at, updatedBy: by };
      if (!cur) s.rules.push(after);
    }
    if (after && cur) s.rules[idx] = after;
  }
  const entry = normHistory({ ...base, id: (after || before).id, ...(after ? { ruleRev: after.rev } : {}), ...(before ? { before: { ...before, sources: [] } } : {}), ...(after ? { after } : {}) });
  return { store: { ...s, rev, at, updatedBy: by }, entry, errors: [] };
}

/** A store seeded from a list of rules (the migration's output) and its one history line. */
export function seedStore(rules, { at = new Date().toISOString(), by = 'migration', from = SEED_REL, pass = 0, action = 'seed' } = {}) {
  const store = normStore({ $axf: STORE_FRAME, rev: 1, at, updatedBy: by, rules: (Array.isArray(rules) ? rules : []).map((r) => ({ ...r, rev: 1, createdAt: at, updatedAt: at, updatedBy: by })), seededFrom: { file: from, at, pass, count: 0 } }, at);
  store.seededFrom.count = store.rules.length;
  const entry = normHistory({ at, by, action: oneOf(['seed', 'migrate'], action, 'seed'), rev: 1, count: store.rules.length, reason: { title: `${action === 'migrate' ? 'Migrated' : 'Seeded'} ${store.rules.length} build rules`, description: `from ${from}` } });
  return { store, entry };
}

// ------------------------------------------------------------------ brief blocks (pure)

const UI_WORDS = /\b(ui|gui|screen|screens|dialog|popup|pop-up|banner|toolbar|menu|tab|tabs|page|widget|button|card|settings tab|settings panel|\.tsx|\.css|viewer|editor|panel)\b/i;
/** Does this build change UI? The flag when the build says so, else a word test that errs towards yes. */
export const touchesUi = (build) => { const b = obj(build); return typeof b.ui === 'boolean' ? b.ui : UI_WORDS.test([b.title, b.text, b.words].filter(Boolean).join(' ')); };

/** Why a rule stays out of this build's brief, or '' when it goes in. */
export function whyNot(rule, build) {
  const r = normRule(rule);
  if (!r.enabled) return 'switched off';
  if (r.doer !== 'session') return 'the VPS does it';
  if (r.applies === 'interactive') return 'interactive only';
  const b = obj(build);
  if (r.when.ui === true && !touchesUi(b)) return 'UI only';
  if (r.when.ui === false && touchesUi(b)) return 'no UI';
  if (r.when.keywords) { const hay = [b.id, b.title, b.text, b.words].filter(Boolean).join(' ').toLowerCase(); if (!r.when.keywords.some((k) => hay.includes(k.toLowerCase()))) return `keywords: none of ${r.when.keywords.join(', ')}`; }
  return '';
}

const LABELS = Object.freeze({ look: 'Look', api: 'API', checkpoints: 'Checkpoints' });
export const RULES_HEADING = '## Rules for this job';
export const tokensOf = (text) => Math.ceil(String(text ?? '').length / 4);
const tick = (v) => `\`${String(v).replace(/`/g, "'")}\``;

/**
 * The files a step declared: `build.files` (a list or a comma list), else the brief's own "Files: a, b, c." line.
 * Globs and folders stay as written; a folder (`dir/`, `dir/**`) also stands in as one file inside it, so the checks
 * that apply to anything under it are picked.
 */
export function filesOf(build) {
  const b = obj(build);
  let raw = Array.isArray(b.files) ? b.files : typeof b.files === 'string' ? b.files.split(',') : null;
  if (!raw) {
    raw = [];
    const m = /^[ \t>*-]*Files:[ \t]*(.+)$/m.exec([b.text, b.words].filter((v) => typeof v === 'string').join('\n'));
    for (const part of m ? m[1].split(',') : []) {
      const words = part.trim().split(/\s+/);
      const w = (words[0] || '').replace(/^`|`$/g, '').replace(/[.;:]+$/, '');
      if (!/[/.*]/.test(w)) break;
      raw.push(w);
      if (words.length > 1) break; // the sentence went on: the list ended here
    }
  }
  const out = [];
  for (const f of raw) {
    const p = String(f ?? '').trim().replace(/^`|`$/g, '').replace(/\\/g, '/').replace(/^\.\//, '').slice(0, 300);
    if (!p) continue;
    out.push(p);
    const dir = /^(.*?)\/(?:\*\*?)?$/.exec(p);
    if (dir && dir[1] && !/[*?{]/.test(dir[1])) out.push(`${dir[1]}/_`);
  }
  return [...new Set(out)].slice(0, 200);
}

/** The step a brief is for (`s10`): `build.step`, else the first "step sN" in the brief's words. '' when it does not say. */
export function stepOf(build) {
  const b = obj(build);
  const own = str(typeof b.step === 'object' ? obj(b.step).id : b.step, 60);
  if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(own)) return own;
  const m = /\bstep (s\d{1,4})\b/i.exec([b.title, b.text].filter((v) => typeof v === 'string').join('\n'));
  return m ? m[1].toLowerCase() : '';
}

/** The pre-flight line of one brief: the rule's text with the build and the step filled in. */
export function preflightLine(text, build) {
  const b = obj(build);
  return String(text ?? '').replaceAll('<id>', str(b.id, 120) || '<id>').replaceAll('<sN>', stepOf(b) || '<sN>');
}

const POINTER = `Read ${tick(RULES_LIST_FILE)} first: every rule CI checks, with the paths it applies to. \`node framework/cli/check-rules.mjs for <path>…\` prints the ones for the files you will touch.`;

/**
 * The rules list of one brief (the block the brief starts with) → { text, mode, files, checks: [check id], chars }.
 *   full     renderRules(list, { paths: files }): every rule of every check that applies to the declared files
 *   short    the same checks when the full text is over `max`: the checks that are about the declared paths in
 *            particular first and with every rule, the repo-wide ones by name once the room is used, then the
 *            generators whose output must be committed
 *   pointer  no declared files, or the checks cannot be read here: one line that names the list and how to print it
 *   none     no ci-conventions group was handed in ('' text)
 * Headings are one level down so the list sits inside the brief's rules block.
 */
export function rulesListFor(generated, files = [], { max = RULES_LIST_MAX } = {}) {
  const paths = Array.isArray(files) ? files : [];
  const none = { text: '', mode: 'none', files: paths, checks: [], chars: 0 };
  if (!generated || typeof generated !== 'object') return none;
  const done = (text, mode, checks = []) => ({ text, mode, files: paths, checks, chars: text.length });
  const pointer = () => done(`### Rules list\n\n${POINTER}`, 'pointer');
  const list = generated.list;
  if (!CR || !generated.available || !list || !paths.length) return pointer();
  let sel; let full;
  try { sel = CR.selectFor(paths, list); full = CR.renderRules(list, { paths }); } catch { return pointer(); }
  const ids = sel.checks.map((c) => c.id);
  const demoted = full.replace(/^(#{2,5}) /gm, '#$1 ').replace(/\n+$/, '');
  if (demoted.length <= max) return done(demoted, 'full', ids);
  const L = ['### Rules for the files this step touches', '',
    `From ${tick(RULES_LIST_FILE)}, picked by path; the short form, the full text is \`node framework/cli/check-rules.mjs for <path>…\`. Each is checked by the pre-flight before the step may finish.`, ''];
  // the checks that are about these paths in particular go first and in full; the repo-wide ones are named when room runs out
  const narrow = (c) => Math.max(0, ...c.applies.filter((g) => !g.startsWith('!') && c.paths.some((p) => CR.matches(g, p))).map((g) => g.split(/[*?{]/)[0].length));
  const order = sel.checks.map((c, n) => ({ c, n, w: narrow(c) })).sort((x, y) => y.w - x.w || x.n - y.n).map((x) => x.c);
  const gens = sel.generators.length ? ['', 'Generated files (run the generator, commit what it writes):', ...sel.generators.map((g) => `- ${tick(g.command)} → ${g.outputs.map(tick).join(', ')}`)] : [];
  const named = (list) => (list.length ? ['', `Also checked for these paths: ${list.map((c) => tick(c.id)).join(', ')}.`] : []);
  const size = (lines) => lines.join('\n').length;
  let cut = order.length;
  const body = [];
  for (const [n, c] of order.entries()) {
    const part = [`- ${tick(c.id)} (${tick(c.command)}): ${(c.rules ?? []).map((r) => `${r.text}${r.pattern ? ` (${tick(r.pattern)})` : ''}`).join(' ')}`];
    if (size([...L, ...body, ...part, ...named(order.slice(n + 1)), ...gens]) > max) { cut = n; break; }
    body.push(...part);
  }
  let out = [...L, ...body, ...named(order.slice(cut)), ...gens];
  if (size(out) > max) out = [...L, ...body, ...named(order.slice(cut))]; // the generators are in the full text
  return done(out.join('\n').slice(0, Math.max(max, 400)), 'short', ids);
}

/**
 * The session's share of the rules, rendered for one build's brief (brief-blocks@1). `rules` is a store or a list.
 * look / api / checkpoints are one line each behind their label (as the orchestrator brief has them today); rules is the
 * "## Rules for this job" block, one bullet per rule. A vps rule is never in it: that is the "not twice" guarantee.
 *
 * Rules first: with the read-time parts of a loaded store (`load().store` carries them; `native` and `generated` hand
 * them in by name) the rules block starts with the rules list for the step's declared files (`build.files`, or the
 * brief's "Files:" line; `rulesListFor`) and ends with the pre-flight line (rule `preflight`, with `build.id` and
 * `build.step` filled in). `first` and `last` are those two parts on their own, and `text` (the whole of what the store
 * sends) starts with one and ends with the other. Pure for a plain list or store: nothing is read then.
 */
export function briefBlocks(rules, build = {}, { at = new Date().toISOString(), native, generated, max = RULES_LIST_MAX } = {}) {
  const stored = Array.isArray(rules) ? rules : Array.isArray(rules?.rules) ? rules.rules : [];
  const extra = native !== undefined ? native : !Array.isArray(rules) && Array.isArray(rules?.native) ? rules.native : [];
  const gen = generated !== undefined ? generated : !Array.isArray(rules) && rules ? rules.generated : null;
  const have = new Set(stored.map((r) => obj(r).id));
  const list = [...stored, ...(Array.isArray(extra) ? extra : []).filter((r) => !have.has(obj(r).id))];
  const b = obj(build);
  const lines = { look: [], api: [], checkpoints: [], rules: [] }; const texts = { look: [], api: [], checkpoints: [], rules: [] };
  const picked = []; const skipped = [];
  let last = '';
  for (const raw of list) {
    const r = normRule(raw, at);
    if (!r.id) continue;
    const why = whyNot(r, b);
    if (why) { skipped.push({ id: r.id, why }); continue; }
    picked.push(r.id); lines[r.briefBlock].push(r.id);
    if (r.id === PREFLIGHT_ID) last = `- ${preflightLine(r.text, b)}`; // the brief ends with it, wherever the row sits
    else texts[r.briefBlock].push(r.text);
  }
  const rl = rulesListFor(gen, filesOf(b), { max });
  const first = rl.text ? `Rules first: read the rules list below before any code is written.\n\n${rl.text}` : '';
  const blocks = {};
  for (const k of ['look', 'api', 'checkpoints']) blocks[k] = texts[k].length ? `${LABELS[k]}: ${texts[k].join(' ')}` : '';
  const bullets = texts.rules.map((t) => `- ${t}`);
  const standing = bullets.length || last ? [...(first ? ['', '### Standing rules', ''] : []), ...bullets, ...(last ? [last] : [])] : [];
  blocks.rules = first || standing.length ? [RULES_HEADING, ...(first ? [first] : []), ...standing].join('\n') : '';
  const body = bullets.length ? [RULES_HEADING, ...bullets].join('\n') : '';
  const text = [first, blocks.look, blocks.api, blocks.checkpoints, body, last && !body ? `${RULES_HEADING}\n${last}` : last].filter(Boolean).join('\n');
  return {
    $axf: BLOCKS_FRAME, at, build: str(b.id, 120), step: stepOf(b), ui: touchesUi(b), blocks, lines, first, last, text, chars: text.length, tokens: tokensOf(text), picked, skipped,
    rulesList: { mode: rl.mode, files: rl.files, checks: rl.checks, chars: rl.chars },
  };
}

// ------------------------------------------------------------------ read-time rules: built in + ci-conventions

export const isGeneratedId = (id) => typeof id === 'string' && id.startsWith(CI_ID_PREFIX);
export const isNativeId = (id) => NATIVE_RULES.some((r) => r.id === id);
/** The group a row is in. */
export const groupOf = (rule) => (obj(rule).group === CI_GROUP || isGeneratedId(obj(rule).id) ? CI_GROUP : STORE_GROUP);

/** The built-in rules a store does not hold yet, as build-rule@1 rows (`native: true`). */
export function nativeMissing(store, at = new Date().toISOString()) {
  const list = Array.isArray(store) ? store : Array.isArray(store?.rules) ? store.rules : [];
  const have = new Set(list.map((r) => obj(r).id));
  return NATIVE_RULES.filter((r) => !have.has(r.id)).map((r) => ({ ...normRule({ ...r, when: {}, updatedBy: 'built-in' }, iso(obj(store).at) || at), native: true }));
}

/** A store with its missing built-in rules written in (at the end): what a write starts from, so an edit or a switch-off of one is kept. */
export function withNative(store, at = new Date().toISOString()) {
  const s = normStore(store, at);
  return { ...s, rules: [...s.rules, ...nativeMissing(s, at).map(({ native: _n, ...r }) => r)] };
}

/**
 * The ci-conventions rows of a check-rules@1 list (collect()'s answer): one build-rule@1 row per check, read-only. Pure.
 * The row's text is the check's rules in plain words, each with the path or pattern it is about; `check` is the exact
 * command CI runs; `generated` keeps where it came from (the script and line of the header, the paths the check applies
 * to, the rules one by one, the generators whose output must be committed).
 */
export function ciConventionRules(list, at = new Date().toISOString()) {
  const checks = Array.isArray(list) ? list : Array.isArray(list?.checks) ? list.checks : [];
  const seen = new Set(); const out = [];
  for (const c of checks) {
    const x = obj(c);
    const cid = str(x.id, 80);
    if (!cid || !str(x.command, REASON_MAX)) continue;
    const base = `${CI_ID_PREFIX}${cid.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`.slice(0, 48).replace(/-+$/, '');
    let id = base; let n = 2;
    while (seen.has(id)) { const tail = `-${n++}`; id = `${base.slice(0, 48 - tail.length)}${tail}`; }
    seen.add(id);
    const rules = (Array.isArray(x.rules) ? x.rules : []).map((r) => ({ text: str(obj(r).text, TEXT_MAX), pattern: str(obj(r).pattern, 300) })).filter((r) => r.text);
    const applies = strs(x.applies, 200).length ? (Array.isArray(x.applies) ? x.applies : [x.applies]).map((g) => str(g, 300)).filter(Boolean) : [];
    const generates = (Array.isArray(x.generates) ? x.generates : []).map((g) => ({ command: str(obj(g).command, REASON_MAX), outputs: (Array.isArray(obj(g).outputs) ? obj(g).outputs : []).map((o) => str(o, 300)).filter(Boolean) })).filter((g) => g.command);
    const file = str(x.file, 200); const line = int(x.line);
    const text = [...rules.map((r) => `${r.text}${r.pattern ? ` (${tick(r.pattern)})` : ''}`), ...generates.map((g) => `Generated, commit the output: ${tick(g.command)} → ${g.outputs.map(tick).join(', ')}`)].join('\n') || `Passes ${tick(str(x.command, REASON_MAX))}.`;
    const row = normRule({
      id, title: `${cid}: ${rules[0]?.text || str(x.command, REASON_MAX)}`.slice(0, TITLE_MAX), text,
      doer: 'session', kind: 'mechanical', phase: 'gate', enabled: true, check: str(x.command, REASON_MAX), autofix: '', briefBlock: 'rules', applies: 'builds', when: {},
      sources: file ? [{ source: `${file}:${line || 1}`, file, line: line || 1, text: `axf-check@1 ${cid}` }] : [], rev: 1, createdAt: at, updatedAt: at, updatedBy: 'check-rules',
    }, at);
    out.push({ ...row, group: CI_GROUP, readOnly: true, generated: { from: CI_SOURCE, check: cid, file, line, applies, rules, generates, heavy: x.heavy === true, inCi: x.inCi !== false } });
  }
  return out;
}

/**
 * The ci-conventions group of a checkout, made now from the checks themselves (collect() reads every axf-check@1 header;
 * nothing is written or run) → { group, readOnly, source, available, rules, list, problems }. `problems` says what
 * could not be read: a header that breaks the contract, a CI check with no header yet, or no check-rules engine here.
 * `list` is the check-rules@1 list itself, for selectFor / renderRules.
 */
export function ciConventions({ root = REPO_ROOT, at = new Date().toISOString(), list = null } = {}) {
  const out = { group: CI_GROUP, readOnly: true, source: CI_SOURCE, available: false, rules: [], list: null, problems: [] };
  if (!CR && !list) { out.problems.push(CR_ERROR || `${CI_SOURCE} is not available`); return out; }
  let l = list;
  if (!l) { try { l = CR.collect(root); } catch (e) { out.problems.push(`the checks could not be read: ${String(e?.message ?? e).slice(0, 300)}`); return out; } }
  out.list = l; out.available = true; out.rules = ciConventionRules(l, at);
  for (const p of Array.isArray(l.problems) ? l.problems : []) out.problems.push(`${p.file}:${p.line}: ${p.error}`);
  for (const f of Array.isArray(l.missing) ? l.missing : []) out.problems.push(`${f}: CI runs it and it has no axf-check@1 header yet`);
  for (const n of Array.isArray(l.notes) ? l.notes : []) out.problems.push(String(n));
  return out;
}

/**
 * Hang the read-time parts on a store without making them part of what is saved: `store.native` (the built-in rules it
 * does not hold) and `store.generated` (the ci-conventions group, read on first use). Neither is enumerable, so
 * JSON.stringify, a spread and normStore all leave them out, and store.rules stays exactly what store.json holds.
 */
export function attachReadTime(store, { root = REPO_ROOT, at = new Date().toISOString() } = {}) {
  let gen;
  Object.defineProperty(store, 'native', { value: nativeMissing(store, at), enumerable: false, configurable: true });
  Object.defineProperty(store, 'generated', { get() { if (gen === undefined) gen = ciConventions({ root, at }); return gen; }, enumerable: false, configurable: true });
  return store;
}

/** Every row a reader sees, in tab order: the stored rules, the built-in ones not stored yet, then (unless `generated: false`) the ci-conventions group. */
export function rows(store, { generated = true } = {}) {
  const s = obj(store);
  const own = (Array.isArray(s.rules) ? s.rules : []).map((r) => ({ ...r, group: STORE_GROUP, ...(isNativeId(r.id) ? { native: true } : {}) }));
  const nat = (Array.isArray(s.native) ? s.native : nativeMissing(s)).map((r) => ({ ...r, group: STORE_GROUP }));
  const have = new Set([...own, ...nat].map((r) => r.id));
  const gen = generated ? (obj(s.generated).rules ?? []).filter((r) => !have.has(r.id)) : [];
  return [...own, ...nat, ...gen];
}

// ------------------------------------------------------------------ registry + JSON Schemas

/** The snapshot framework/schemas/build-rules.json carries, for Python readers and ports. */
export const REGISTRY = Object.freeze({
  schema: SCHEMA, version: VERSION, rule: RULE_FRAME, store: STORE_FRAME, history: HISTORY_FRAME, briefBlocks: BLOCKS_FRAME,
  doers: DOERS, kinds: KINDS, phases: PHASES, briefBlockNames: BRIEF_BLOCKS, applies: APPLIES, checkKinds: CHECK_KINDS, fixers: FIXERS, historyActions: HISTORY_ACTIONS,
  idPattern: ID_PATTERN, rulesMax: RULES_MAX, titleMax: TITLE_MAX, textMax: TEXT_MAX, sourcesMax: SOURCES_MAX, keywordsMax: KEYWORDS_MAX, reasonMax: REASON_MAX,
  storeDir: STORE_DIR, files: FILES, seed: SEED_REL,
  groups: GROUPS, generated: { group: CI_GROUP, idPrefix: CI_ID_PREFIX, source: CI_SOURCE, rulesList: RULES_LIST_FILE, rulesListMax: RULES_LIST_MAX },
  preflight: { rule: PREFLIGHT_ID, command: PREFLIGHT_COMMAND }, nativeRules: NATIVE_RULES.map((r) => r.id),
});

const $schema = 'https://json-schema.org/draft/2020-12/schema';
const $id = (n) => `https://amberx.ai/axf/schemas/${n}`;
const dateTime = { type: 'string', format: 'date-time' };

function ruleSchema(withMeta = true) {
  return {
    ...(withMeta ? { $schema, $id: $id('build-rule.schema.json'), title: `${RULE_FRAME} (${SCHEMA})` } : {}),
    type: 'object', additionalProperties: false, required: ['id', 'title', 'text', 'doer', 'kind', 'phase', 'enabled'],
    properties: {
      $axf: { const: RULE_FRAME }, id: { type: 'string', pattern: ID_PATTERN }, title: { type: 'string', minLength: 1, maxLength: TITLE_MAX }, text: { type: 'string', minLength: 1, maxLength: TEXT_MAX, description: 'the rule as the builder reads it: the brief sends this line when the session is the doer' },
      doer: { enum: DOERS, description: 'vps = the VPS does or enforces it by itself; session = the Claude session has to' }, kind: { enum: KINDS, description: 'mechanical = a checker, hook or fixer can do or verify it; judgement = it needs reasoning' },
      phase: { enum: PHASES, description: 'when the VPS acts: before dispatch, at dispatch, after the session / PR, or at the gate' }, enabled: { type: 'boolean' },
      check: { type: 'string', maxLength: REASON_MAX, description: "'' = none; a command (node …) or a checker id (gate:ui-review, ci:check-theme, store:home-card)" }, autofix: { type: 'string', maxLength: 60, description: "'' = none; a fixer id (open list in the registry), vps rules only" },
      briefBlock: { enum: BRIEF_BLOCKS, description: 'the brief block that carries the text when the session is the doer' }, applies: { enum: APPLIES },
      when: { type: 'object', additionalProperties: false, properties: { ui: { type: 'boolean' }, keywords: { type: 'array', maxItems: KEYWORDS_MAX, items: { type: 'string' } } } },
      sources: { type: 'array', maxItems: SOURCES_MAX, items: { type: 'object', required: ['source', 'text'], properties: { source: { type: 'string' }, file: { type: 'string' }, line: { type: 'integer', minimum: 0 }, to: { type: 'integer', minimum: 1 }, part: { type: 'integer', minimum: 0 }, text: { type: 'string', maxLength: TEXT_MAX }, pass: { type: 'integer', minimum: 1 } } }, description: 'every place the rule was written before this store, verbatim' },
      rev: { type: 'integer', minimum: 1 }, createdAt: dateTime, updatedAt: dateTime, updatedBy: { type: 'string', maxLength: 80 }, note: { type: 'string', maxLength: REASON_MAX },
      group: { enum: GROUPS, description: 'read-time only, never stored: store = a row of store.json; ci-conventions = made from the checks CI runs' },
      readOnly: { type: 'boolean', description: 'read-time only: true on every ci-conventions row' }, native: { type: 'boolean', description: 'read-time only: a built-in rule (preflight)' },
      generated: { type: 'object', description: 'read-time only, ci-conventions rows: where the row came from', properties: { from: { type: 'string' }, check: { type: 'string' }, file: { type: 'string' }, line: { type: 'integer', minimum: 0 }, applies: { type: 'array', items: { type: 'string' } }, rules: { type: 'array', items: { type: 'object', required: ['text'], properties: { text: { type: 'string' }, pattern: { type: 'string' } } } }, generates: { type: 'array', items: { type: 'object', required: ['command'], properties: { command: { type: 'string' }, outputs: { type: 'array', items: { type: 'string' } } } } }, heavy: { type: 'boolean' }, inCi: { type: 'boolean' } } },
    },
  };
}

/** The JSON Schemas written to framework/schemas/json by `axf schemas`. */
export function jsonSchemas() {
  const rule = ruleSchema(true);
  const inner = ruleSchema(false);
  return {
    'build-rule.schema.json': rule,
    'build-rules-store.schema.json': {
      $schema, $id: $id('build-rules-store.schema.json'), title: `${STORE_FRAME} (${SCHEMA})`, type: 'object', required: ['$axf', 'rev', 'at', 'rules'], additionalProperties: true,
      properties: {
        $axf: { const: STORE_FRAME }, rev: { type: 'integer', minimum: 0, description: 'the store revision: +1 on every write' }, at: dateTime, updatedBy: { type: 'string', maxLength: 80 },
        rules: { type: 'array', maxItems: RULES_MAX, items: inner, description: 'in tab order; ids unique' },
        seededFrom: { type: 'object', properties: { file: { type: 'string' }, at: dateTime, pass: { type: 'integer' }, count: { type: 'integer' } }, description: 'set once by the migration from the inventory' },
      },
    },
    'build-rule-history.schema.json': {
      $schema, $id: $id('build-rule-history.schema.json'), title: `${HISTORY_FRAME} (${SCHEMA})`, type: 'object', required: ['$axf', 'at', 'by', 'action', 'rev', 'reason'], additionalProperties: false,
      properties: {
        $axf: { const: HISTORY_FRAME }, at: dateTime, by: { type: 'string', maxLength: 80 }, action: { enum: HISTORY_ACTIONS }, id: { type: 'string', pattern: ID_PATTERN },
        rev: { type: 'integer', minimum: 0, description: 'the store revision after this write' }, ruleRev: { type: 'integer', minimum: 1 }, count: { type: 'integer', minimum: 0, description: 'seed / migrate: how many rules' },
        before: inner, after: inner, reason: { type: 'object', required: ['title'], properties: { title: { type: 'string', maxLength: 200 }, description: { type: 'string', maxLength: REASON_MAX } } },
      },
    },
  };
}

// ------------------------------------------------------------------ the store (IO)

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** The one place the store folder is decided: the env override, the hub mount now (axf-data later), else a home folder. */
export function storeDir(env = process.env, { exists = existsSync, home = homedir } = {}) {
  if (env[STORE_DIR.env]) return env[STORE_DIR.env];
  if (exists(dirname(STORE_DIR.now))) return STORE_DIR.now;
  return join(home(), '.axf', 'build-rules');
}
/** The store's files in a folder. */
export const storeFiles = (dir = storeDir()) => ({ dir, store: join(dir, FILES.store), history: join(dir, FILES.history), lock: join(dir, FILES.lock) });
/** The seed in a checkout. */
export const seedPath = (root = REPO_ROOT) => join(root, SEED_REL);

export class StoreLocked extends Error {}
function lock(f, waitMs = 20000) {
  const t0 = Date.now();
  for (;;) {
    try { mkdirSync(dirname(f), { recursive: true }); closeSync(openSync(f, 'wx')); return () => rmSync(f, { force: true }); }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - statSync(f).mtimeMs > 30000) rmSync(f, { force: true }); } catch { /* gone */ }
      if (Date.now() - t0 > waitMs) throw new StoreLocked(`build rules store is locked (${f})`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
/** Write through a temp file; a rewrite keeps the file's mode (the shared store folder is group-written). */
function writeJson(f, v) {
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(v, null, 2)}\n`);
  try { chmodSync(tmp, statSync(f).mode & 0o777); } catch { /* a new file: the umask decides */ }
  renameSync(tmp, f);
}

/**
 * The store: store.json when it exists, else the seed (`seeded: true`), else empty (`empty: true`).
 * → { store, path, seeded, empty }. `store.rules` is what is stored and nothing else; the read-time parts ride on the
 * store without being part of it (attachReadTime): `store.native` and `store.generated` (the ci-conventions group of
 * the checkout at `root`, read from the checks on first use). `rows(store)` is the one list of all of them.
 */
export function load({ dir = storeDir(), seed = seedPath(), at = new Date().toISOString(), root = REPO_ROOT } = {}) {
  const f = storeFiles(dir);
  const live = readJson(f.store);
  if (live) return { store: attachReadTime(normStore(live, at), { root, at }), path: f.store, seeded: false, empty: false };
  const s = readJson(seed);
  if (s) return { store: attachReadTime(normStore(s, at), { root, at }), path: f.store, seeded: true, empty: false, seed };
  return { store: attachReadTime(emptyStore(at), { root, at }), path: f.store, seeded: false, empty: true };
}

/** Write a store and its history lines under the lock. Refuses an invalid store with every error named. */
export function save(store, entries = [], { dir = storeDir() } = {}) {
  const s = normStore(store);
  const errs = storeErrors(s);
  if (errs.length) throw new Error(`build rules store is invalid: ${errs.join('; ')}`);
  const f = storeFiles(dir);
  const unlock = lock(f.lock);
  try {
    writeJson(f.store, s);
    const lines = (Array.isArray(entries) ? entries : [entries]).filter(Boolean).map(normHistory);
    for (const e of lines) { const he = historyErrors(e); if (he.length) throw new Error(`history line is invalid: ${he.join('; ')}`); }
    if (lines.length) appendFileSync(f.history, lines.map((e) => `${JSON.stringify(e)}\n`).join(''));
  } finally { unlock(); }
  return { store: s, path: f.store };
}

/** Load, apply one change, save: the one write path the CLI, REST and MCP share. Throws on a refused change. */
export function commit(change, { dir = storeDir(), seed = seedPath(), at = new Date().toISOString(), by = 'session' } = {}) {
  const f = storeFiles(dir);
  const unlock = lock(f.lock);
  try {
    const cur = load({ dir, seed, at });
    // a change to a built-in rule the store does not hold yet writes that rule in first, so the edit or switch-off is kept
    const target = str(obj(change).id, 48);
    const base = isNativeId(target) && !cur.store.rules.some((x) => x.id === target) ? withNative(cur.store, at) : cur.store;
    const r = apply(base, change, { at, by });
    if (r.errors.length) throw new Error(r.errors.join('; '));
    const errs = storeErrors(r.store);
    if (errs.length) throw new Error(`build rules store is invalid: ${errs.join('; ')}`);
    writeJson(f.store, r.store);
    // a first write on top of the seed records the seed line too, so History starts at the beginning
    const lines = [...(cur.seeded && !existsSync(f.history) ? [seedStore(cur.store.rules, { at: cur.store.at, by: cur.store.updatedBy || 'migration', from: SEED_REL, pass: cur.store.seededFrom?.pass || 0 }).entry] : []), r.entry];
    appendFileSync(f.history, lines.map((e) => `${JSON.stringify(e)}\n`).join(''));
    return { store: r.store, entry: r.entry, path: f.store };
  } finally { unlock(); }
}

/** The history, newest first. Filters: id, action, since (ISO), limit. */
export function history({ dir = storeDir(), id = '', action = '', since = '', limit = 200 } = {}) {
  const f = storeFiles(dir);
  let lines = [];
  try { lines = readFileSync(f.history, 'utf8').split('\n').filter(Boolean).map((l) => { try { return normHistory(JSON.parse(l)); } catch { return null; } }).filter(Boolean); } catch { /* none yet */ }
  return lines.filter((e) => (!id || e.id === id) && (!action || e.action === action) && (!since || e.at >= since)).reverse().slice(0, Math.max(1, int(limit, 200)));
}
