/**
 * Gate rules (gate-rules@1). Build gate-rules-plugin-in-the-console, Brett Nov 15 2026: "Where is the gate and rules
 * plugin, open it on my screen." The gate a PR must pass before it lands was spread over the push banner's lander
 * settings (autoLand, landWaitUi, mergeQueue, queueMode, …), the merge queue's control document and the UI Review hold
 * route. This is the one schema for it, the one reference engine, and the record the console's gate plugin, the CLI, MCP,
 * voice and (later) the axf-molly container read and write. Pure: no IO, no git, no model.
 *
 * Records:
 *   gate-rule@1      one rule: id, kind (ci | tests | theme | controls | ui-review | clash | custom), enabled, settings,
 *                    severity (block | warn | info), owner (console now, axf-molly once the container owns the gate)
 *                    The `auto-lander` rule (kind custom, severity info) is the server's policy for what happens when a PR
 *                    cannot land: its settings are auto-lander-policy@1 (framework/core/auto-lander.mjs, AUTO-LANDER.md).
 *   gate-rule-set@1  the rule set document: rev, at, rules (unique ids), where it was migrated from, and `ciSkip`: when
 *                    a build may land without CI and what holds main afterwards (build ci-skip-gate, Nov 28 2026)
 *   lander-state@1   what the Auto-lander tab, `lander.status` and voice read: status, paused, mode, the PR landing now,
 *                    the last runs, and every waiting PR with the rule that holds it and the reason in plain words
 *
 * Merge right after the fix (Brett, Dec 2 2026: "when a build's CI fix PR merges green, merge the original PR right
 * away. No second CI run on it."): `fixed-by-pr` is the verdict of that merge, the `post-merge-smoke` rule is the smoke
 * test on main that follows it, and `fix-merge-failed` is the outcome when that test fails and the merge is reverted.
 *
 * The push banner's lander (land-core.blockReason, merge-queue-core.notReady) keeps its own words until the gate plugin's
 * store adapter becomes the one writer; `migrate` maps today's config.json keys onto this rule set so nothing is lost.
 */

export const SCHEMA = 'gate-rules@1';
export const RULE_FRAME = 'gate-rule@1';
export const SET_FRAME = 'gate-rule-set@1';
export const STATE_FRAME = 'lander-state@1';
export const RUN_FRAME = 'auto-lander-run@1';
export const VERSION = 1;

/** What a rule checks. `custom` carries its own check in settings (a script, a command, or a policy the gate enforces). */
export const KINDS = Object.freeze(['ci', 'tests', 'theme', 'controls', 'ui-review', 'clash', 'custom']);
/** block = the PR waits; warn = it lands and History says so; info = recorded only. */
export const SEVERITIES = Object.freeze(['block', 'warn', 'info']);
/** Who evaluates the rule. A rule is never run by both sides; the console hands rules to axf-molly one at a time. */
export const OWNERS = Object.freeze(['console', 'axf-molly']);
/** The lander as a whole. */
export const LANDER_STATUSES = Object.freeze(['running', 'paused', 'idle', 'off', 'error']);
/** How PRs are landed: serial = one at a time on the main it will sit on; batch / stack = the merge queue's two shapes. */
export const LANDER_MODES = Object.freeze(['serial', 'batch', 'stack']);
/** A waiting PR's place in the lander (merge-queue@1 states plus the hand states). */
export const WAITING_STATES = Object.freeze(['waiting', 'testing', 'passed', 'merging', 'held', 'kicked', 'skipped', 'paused', 'fix-pending', 'fix-open', 'fix-landed', 'landing-on-fix', 'merged-after-fix', 'smoke-running', 'fix-merge-failed']);
/**
 * pass = fine; fail = needs a fix (code, review changes); hold = waits for something that resolves by itself; skip = off
 * or another side runs it; fixed-by-pr = its one CI run was red, the fix landed green as its own PR off main, and the
 * original merges right after it as it stands, with no CI run on it (Dec 2 2026; counts as a pass; never given without
 * a merged fix). Only when a clash made the lander merge main into the original are the checks that were red read
 * again, on that merged head.
 */
export const VERDICTS = Object.freeze(['pass', 'fail', 'hold', 'skip', 'fixed-by-pr']);
export const FIXED_BY_PR = 'fixed-by-pr';
/** The verdicts that let a PR through. */
export const PASSING = Object.freeze(['pass', 'fixed-by-pr']);
/** The states one fix PR link passes through (fix-pr@1, framework/core/fix-pr.mjs). */
export const FIX_LINK_STATES = Object.freeze(['fix-pending', 'fix-open', 'ci-red', 'fix-landed']);
/** How one lander run ended (auto-lander-run@1). */
export const RUN_RESULTS = Object.freeze(['landed', 'landing', 'idle', 'skipped', 'error', 'reverted']);
/** Why a run landed nothing: one fixed list so the console, CLI and voice say it the same way. */
export const RUN_REASONS = Object.freeze(['switched-off', 'paused', 'queue-empty', 'ci-waiting', 'conflict', 'ui-review', 'token-missing', 'locked', 'error', 'smoke-running', 'fix-merge-failed']);
/** What a lander-state@1 record was built from. */
export const STATE_SOURCES = Object.freeze(['merge-queue@1', 'landing-line@1', 'axf-molly']);

/** The gate step that runs after a merge instead of before it: the smoke test on main right after a `fixed-by-pr` merge. */
export const POST_MERGE_SMOKE = 'post-merge-smoke';
/** What the smoke test checks, by name (deploy/lander/post-merge-smoke.mjs runs them in this order). */
export const SMOKE_CHECKS = Object.freeze(['lander', 'pipeline', 'account-switch', 'console-health']);
/** Where the smoke test of one merge stands. */
export const SMOKE_STATES = Object.freeze(['running', 'passed', 'failed']);
/** The smoke test's timeout in minutes: the whole run, every check included. */
export const SMOKE_TIMEOUT_MIN = Object.freeze({ min: 1, max: 30, default: 15 });
/**
 * What a gate verdict may end in beyond pass / held / blocked. fix-merge-failed = the original merged right after its
 * green fix PR, the smoke test on main failed and the merge was reverted; the build carries this status (builds@1) and
 * a Fable fix build has it.
 */
export const FIX_MERGE_FAILED = 'fix-merge-failed';
export const OUTCOMES = Object.freeze([FIX_MERGE_FAILED]);

/** How a CI skip is decided: ask = case by case, Brett answers; auto = the gate decides by itself when the rule matches. */
export const CI_SKIP_DECIDE = Object.freeze(['ask', 'auto']);
/** The models a fix-forward session may run on after a skip turned main red. */
export const CI_SKIP_MODELS = Object.freeze(['Fable', 'Opus']);
/** The ci-skip rules the default set carries; more may be added under `ciSkip.rules` with the same shape. */
export const CI_SKIP_RULE_IDS = Object.freeze(['docs-only', 'last-step-only-failure']);

export const ID_PATTERN = '^[a-z0-9][a-z0-9-]{0,40}$';
export const RULES_MAX = 60;
export const RUNS_MAX = 200;
export const WAITING_MAX = 200;
export const TEXT_MAX = 600;

const ID_RE = new RegExp(ID_PATTERN);
const str = (v, n = 300) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const bool = (v, d = false) => (typeof v === 'boolean' ? v : d);
const int = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
const pr = (v) => (Number.isInteger(v) && v > 0 ? v : 0);
const iso = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : '');
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const oneOf = (list, v, d) => (list.includes(v) ? v : d);

// ------------------------------------------------------------------ records

/**
 * The size cap: lines one PR may carry before a build's steps are split into 2, 3 or more PRs. 0 = no cap, the whole
 * build lands as one PR (Brett, Dec 5 2026 8:50 PM ET: "The whole shit's supposed to merge as one"). The setting stays
 * (the auto-lander rule's `sizeCapLines`) so a cap can be turned back on. `oldDefaults` are the values the cap held as a
 * default before that decision: a saved set still holding one, with no `sizeCapSetBy`, moves to 0 (joinDefaults).
 */
export const SIZE_CAP = Object.freeze({ default: 0, min: 0, max: 10_000_000, oldDefaults: Object.freeze([20000]) });
const validSizeCap = (v) => Number.isInteger(v) && v >= SIZE_CAP.min && v <= SIZE_CAP.max;

/** One rule, normalised: bad enums fall back to the safe side (block, console), settings stay as given. */
export function normRule(r) {
  const x = obj(r);
  return {
    $axf: RULE_FRAME, id: str(x.id, 41), kind: oneOf(KINDS, x.kind, 'custom'), enabled: bool(x.enabled, true),
    severity: oneOf(SEVERITIES, x.severity, 'block'), owner: oneOf(OWNERS, x.owner, 'console'),
    title: str(x.title, 120), description: str(x.description, TEXT_MAX), settings: obj(x.settings),
    ...(x.source ? { source: str(x.source, 200) } : {}), ...(iso(x.updatedAt) ? { updatedAt: iso(x.updatedAt) } : {}), ...(x.updatedBy ? { updatedBy: str(x.updatedBy, 80) } : {}),
  };
}

/** Errors in one rule (empty = valid). */
export function ruleErrors(r, path = 'rule') {
  const out = [];
  const x = obj(r);
  if (!ID_RE.test(String(x.id || ''))) out.push(`${path}.id must match ${ID_PATTERN}`);
  if (!KINDS.includes(x.kind)) out.push(`${path}.kind is one of ${KINDS.join(', ')}`);
  if (typeof x.enabled !== 'boolean') out.push(`${path}.enabled is true or false`);
  if (!SEVERITIES.includes(x.severity)) out.push(`${path}.severity is one of ${SEVERITIES.join(', ')}`);
  if (!OWNERS.includes(x.owner)) out.push(`${path}.owner is one of ${OWNERS.join(', ')}`);
  if (x.settings !== undefined && (x.settings === null || typeof x.settings !== 'object' || Array.isArray(x.settings))) out.push(`${path}.settings is an object`);
  if (x.$axf !== undefined && x.$axf !== RULE_FRAME) out.push(`${path}.$axf is ${RULE_FRAME}`);
  const cap = obj(x.settings).sizeCapLines;
  if (cap !== undefined && !validSizeCap(cap)) out.push(`${path}.settings.sizeCapLines is a whole number from ${SIZE_CAP.min} (no cap) to ${SIZE_CAP.max}`);
  return out;
}

/**
 * The `ciSkip` section of a rule set (build ci-skip-gate, Brett Nov 28 2026: "a gate/rule that decides when a build may
 * merge without CI"). Starting rules: `docs-only` (the change touches documents only) and `last-step-only-failure` (the
 * build's only CI failure is on its last step). Each is decided case by case for now (`decide: 'ask'`).
 *   holdMainUntilGreen  after a skip nothing new builds or lands until main passes CI again
 *   fixForwardModel     main red after a skip is fixed forward by a session on this model
 *   repullAfterPatch    once main is patched every open build and branch merges main before it continues or lands
 */
export const CI_SKIP_DEFAULTS = Object.freeze({
  enabled: true,
  rules: Object.freeze({ 'docs-only': Object.freeze({ decide: 'ask' }), 'last-step-only-failure': Object.freeze({ decide: 'ask' }) }),
  holdMainUntilGreen: true, fixForwardModel: 'Fable', repullAfterPatch: true,
});

/**
 * A `ciSkip` section, normalised: every default it lacks is filled in, a bad value falls back to the safe side (ask,
 * hold main, Fable, re-pull), and nothing it already carries is lost: a valid stored value stays, and so do rule entries
 * and keys this engine does not know yet.
 */
export function normCiSkip(v) {
  const x = obj(v); const given = obj(x.rules); const rules = {};
  for (const id of [...CI_SKIP_RULE_IDS, ...Object.keys(given).filter((k) => !CI_SKIP_RULE_IDS.includes(k) && ID_RE.test(k))]) {
    const e = obj(given[id]);
    rules[id] = { ...e, decide: oneOf(CI_SKIP_DECIDE, e.decide, 'ask') };
  }
  return {
    ...x, enabled: bool(x.enabled, CI_SKIP_DEFAULTS.enabled), rules, holdMainUntilGreen: bool(x.holdMainUntilGreen, CI_SKIP_DEFAULTS.holdMainUntilGreen),
    fixForwardModel: oneOf(CI_SKIP_MODELS, x.fixForwardModel, CI_SKIP_DEFAULTS.fixForwardModel), repullAfterPatch: bool(x.repullAfterPatch, CI_SKIP_DEFAULTS.repullAfterPatch),
  };
}

/** Errors in a `ciSkip` section (empty = valid). */
export function ciSkipErrors(v, path = 'ciSkip') {
  const out = [];
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return [`${path} is an object`];
  for (const k of ['enabled', 'holdMainUntilGreen', 'repullAfterPatch']) if (typeof v[k] !== 'boolean') out.push(`${path}.${k} is true or false`);
  if (!CI_SKIP_MODELS.includes(v.fixForwardModel)) out.push(`${path}.fixForwardModel is one of ${CI_SKIP_MODELS.join(', ')}`);
  if (v.rules === null || typeof v.rules !== 'object' || Array.isArray(v.rules)) { out.push(`${path}.rules is an object`); return out; }
  for (const id of CI_SKIP_RULE_IDS) if (!(id in v.rules)) out.push(`${path}.rules.${id} is missing`);
  for (const [id, e] of Object.entries(v.rules)) {
    if (!ID_RE.test(id)) out.push(`${path}.rules.${id}: the id must match ${ID_PATTERN}`);
    if (!CI_SKIP_DECIDE.includes(obj(e).decide)) out.push(`${path}.rules.${id}.decide is one of ${CI_SKIP_DECIDE.join(', ')}`);
  }
  return out;
}

/** An empty rule set. */
export function emptyRuleSet(at = new Date().toISOString()) {
  return { $axf: SET_FRAME, rev: 0, at, rules: [] };
}

/** A rule set, normalised (rules in order, duplicates by id dropped, keeping the first; a `ciSkip` section it carries stays, with its defaults filled in). */
export function normRuleSet(doc, at = new Date().toISOString()) {
  const d = obj(doc);
  const seen = new Set(); const rules = [];
  for (const r of Array.isArray(d.rules) ? d.rules : []) { const n = normRule(r); if (!n.id || seen.has(n.id)) continue; seen.add(n.id); rules.push(n); }
  return {
    $axf: SET_FRAME, rev: int(d.rev), at: iso(d.at) || at, rules: rules.slice(0, RULES_MAX),
    ...(d.ciSkip !== undefined ? { ciSkip: normCiSkip(d.ciSkip) } : {}),
    ...(d.updatedBy ? { updatedBy: str(d.updatedBy, 80) } : {}),
    ...(d.migratedFrom ? { migratedFrom: { frame: str(d.migratedFrom.frame, 60), at: iso(d.migratedFrom.at) || at, keys: Array.isArray(d.migratedFrom.keys) ? d.migratedFrom.keys.map((k) => str(k, 60)).filter(Boolean) : [] } } : {}),
  };
}

/** Errors in a rule set document (empty = valid). */
export function ruleSetErrors(doc) {
  const out = [];
  const d = obj(doc);
  if (d.$axf !== SET_FRAME) out.push(`$axf is ${SET_FRAME}`);
  if (!Number.isInteger(d.rev) || d.rev < 0) out.push('rev is a whole number');
  if (!iso(d.at)) out.push('at is an ISO date-time');
  if (d.ciSkip !== undefined) out.push(...ciSkipErrors(d.ciSkip));
  if (!Array.isArray(d.rules)) { out.push('rules is a list'); return out; }
  if (d.rules.length > RULES_MAX) out.push(`rules holds at most ${RULES_MAX}`);
  const ids = new Set();
  d.rules.forEach((r, i) => { out.push(...ruleErrors(r, `rules[${i}]`)); const id = obj(r).id; if (ids.has(id)) out.push(`rules[${i}].id ${id} appears twice`); ids.add(id); });
  return out;
}

/** One lander run (auto-lander-run@1), normalised. */
export function normRun(r) {
  const x = obj(r);
  const landing = x.landing && typeof x.landing === 'object' ? normLanding(x.landing) : null;
  return {
    $axf: RUN_FRAME, startedAt: iso(x.startedAt), finishedAt: iso(x.finishedAt), result: oneOf(RUN_RESULTS, x.result, 'idle'),
    mode: oneOf(LANDER_MODES, x.mode === 'merge-queue' ? 'batch' : x.mode, 'serial'), reason: oneOf(RUN_REASONS, x.reason, ''), reasonText: str(x.reasonText, TEXT_MAX),
    landing, merged: (Array.isArray(x.merged) ? x.merged : []).map(pr).filter(Boolean), waiting: int(x.waiting), ...(x.error ? { error: str(x.error, 400) } : {}),
  };
}

/** The PR in flight. */
export function normLanding(l) {
  const x = obj(l);
  return { pr: pr(x.pr), title: str(x.title, 200), build: str(x.build, 120), branch: str(x.branch, 200), ci: str(x.ci, 20), since: iso(x.since), runUrl: str(x.runUrl, 300) };
}

/** A fix chain as lander-state@1 carries it: [{ build, pr, branch, attempt, state, at }], oldest attempt first. */
export function normFixLinks(v) {
  return (Array.isArray(v) ? v : []).map((l) => obj(l)).filter((l) => str(l.build, 80) && int(l.attempt) > 0)
    .map((l) => ({ build: str(l.build, 80), pr: int(l.pr) > 0 ? int(l.pr) : 0, branch: str(l.branch, 200), attempt: int(l.attempt), state: oneOf(FIX_LINK_STATES, l.state, 'fix-pending'), at: str(l.at, 40) }))
    .sort((a, b) => a.attempt - b.attempt).slice(-50);
}

/**
 * The record of a failed fix merge as lander-state@1 and gate-verdict@1 carry it (the build's own `fixMergeFailure`,
 * builds@1): { at, mergeSha (the reverted merge), revertSha (its revert on main), failed [smoke check names],
 * fixBuild (the Fable fix build, '' until it is filed) }, or null when nothing names a merge.
 */
export function normFixMergeFailure(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const mergeSha = str(v.mergeSha, 64); if (!mergeSha) return null;
  return { at: str(v.at, 40), mergeSha, revertSha: str(v.revertSha, 64), failed: [...new Set((Array.isArray(v.failed) ? v.failed : []).map((c) => str(c, 80)).filter(Boolean))].slice(0, 20), fixBuild: str(v.fixBuild, 120) };
}

/** One waiting PR with the rule that holds it. */
export function normWaiting(w, i = 0) {
  const x = obj(w);
  return {
    position: int(x.position) || i + 1, pr: pr(x.pr), title: str(x.title, 200), build: str(x.build, 120), branch: str(x.branch, 200), head: str(x.head, 64),
    state: oneOf(WAITING_STATES, x.state, 'waiting'), rule: ID_RE.test(String(x.rule || '')) ? x.rule : '', reason: str(x.reason, TEXT_MAX), since: iso(x.since), ...(x.url ? { url: str(x.url, 300) } : {}),
    ...(normFixLinks(x.fixPrs).length ? { fixPrs: normFixLinks(x.fixPrs) } : {}), // red CI is fixed by its own PR off main: the chain, oldest attempt first
    ...(normFixMergeFailure(x.fixMergeFailure) ? { fixMergeFailure: normFixMergeFailure(x.fixMergeFailure) } : {}), // fix-merge-failed: the reverted merge, the failed smoke checks, the fix build
  };
}

/** A lander-state@1 record, normalised. */
export function normLanderState(s, at = new Date().toISOString()) {
  const x = obj(s);
  const pause = x.pause && typeof x.pause === 'object' ? { why: str(x.pause.why, 200), by: str(x.pause.by, 80), at: iso(x.pause.at) } : null;
  const paused = bool(x.paused, !!pause);
  return {
    $axf: STATE_FRAME, at: iso(x.at) || at, status: oneOf(LANDER_STATUSES, x.status, paused ? 'paused' : 'idle'), enabled: bool(x.enabled, true), paused, pause: paused ? pause || { why: '', by: '', at: '' } : null,
    mode: oneOf(LANDER_MODES, x.mode === 'merge-queue' ? 'batch' : x.mode, 'serial'), source: oneOf(STATE_SOURCES, x.source, 'merge-queue@1'),
    landing: x.landing && typeof x.landing === 'object' ? normLanding(x.landing) : null,
    lastRuns: (Array.isArray(x.lastRuns) ? x.lastRuns : []).slice(-RUNS_MAX).map(normRun),
    waiting: (Array.isArray(x.waiting) ? x.waiting : []).slice(0, WAITING_MAX).map(normWaiting),
    landedRecently: (Array.isArray(x.landedRecently) ? x.landedRecently : []).map(pr).filter(Boolean).slice(-20),
    ...(x.error ? { error: str(x.error, 400) } : {}),
  };
}

/** Errors in a lander-state@1 record (empty = valid). */
export function landerStateErrors(s) {
  const out = [];
  const x = obj(s);
  if (x.$axf !== STATE_FRAME) out.push(`$axf is ${STATE_FRAME}`);
  if (!iso(x.at)) out.push('at is an ISO date-time');
  if (!LANDER_STATUSES.includes(x.status)) out.push(`status is one of ${LANDER_STATUSES.join(', ')}`);
  if (typeof x.paused !== 'boolean') out.push('paused is true or false');
  if (x.paused && (!x.pause || typeof x.pause !== 'object')) out.push('pause names why, by and at while paused');
  if (x.status === 'paused' && !x.paused) out.push('status paused needs paused true');
  if (!LANDER_MODES.includes(x.mode)) out.push(`mode is one of ${LANDER_MODES.join(', ')}`);
  if (!Array.isArray(x.lastRuns)) out.push('lastRuns is a list');
  else x.lastRuns.forEach((r, i) => { if (!RUN_RESULTS.includes(obj(r).result)) out.push(`lastRuns[${i}].result is one of ${RUN_RESULTS.join(', ')}`); if (obj(r).reason && !RUN_REASONS.includes(obj(r).reason)) out.push(`lastRuns[${i}].reason is one of ${RUN_REASONS.join(', ')}`); });
  if (!Array.isArray(x.waiting)) out.push('waiting is a list');
  else x.waiting.forEach((w, i) => { const y = obj(w); if (!pr(y.pr)) out.push(`waiting[${i}].pr is a PR number`); if (!WAITING_STATES.includes(y.state)) out.push(`waiting[${i}].state is one of ${WAITING_STATES.join(', ')}`); if (!str(y.reason)) out.push(`waiting[${i}].reason says in plain words why it waits`); if (y.rule && !ID_RE.test(String(y.rule))) out.push(`waiting[${i}].rule is a rule id`); });
  if (x.landing !== null && x.landing !== undefined && !pr(obj(x.landing).pr)) out.push('landing is null or names a PR');
  return out;
}

// ------------------------------------------------------------------ registry + JSON Schemas

/** The snapshot framework/schemas/gate-rules.json carries, for Python readers and ports. */
export const REGISTRY = Object.freeze({
  schema: SCHEMA, version: VERSION, rule: RULE_FRAME, set: SET_FRAME, state: STATE_FRAME, run: RUN_FRAME,
  kinds: KINDS, severities: SEVERITIES, owners: OWNERS, landerStatuses: LANDER_STATUSES, landerModes: LANDER_MODES,
  waitingStates: WAITING_STATES, fixLinkStates: FIX_LINK_STATES, verdicts: VERDICTS, runResults: RUN_RESULTS, runReasons: RUN_REASONS, stateSources: STATE_SOURCES,
  ciSkipDecide: CI_SKIP_DECIDE, ciSkipModels: CI_SKIP_MODELS, ciSkipRules: CI_SKIP_RULE_IDS,
  postMergeSmoke: POST_MERGE_SMOKE, smokeChecks: SMOKE_CHECKS, smokeStates: SMOKE_STATES, smokeTimeoutMin: SMOKE_TIMEOUT_MIN, outcomes: OUTCOMES,
  sizeCap: SIZE_CAP,
  idPattern: ID_PATTERN, rulesMax: RULES_MAX, runsMax: RUNS_MAX, waitingMax: WAITING_MAX, textMax: TEXT_MAX,
});

const $schema = 'https://json-schema.org/draft/2020-12/schema';
const $id = (n) => `https://amberx.ai/axf/schemas/${n}`;
const dateTime = { type: 'string', format: 'date-time' };
const prNumber = { type: 'integer', minimum: 1 };

/** Per-kind settings, typed where today's lander has a key for them; every kind may carry more. */
function settingsSchema() {
  return {
    type: 'object',
    properties: {
      on: { enum: ['head', 'queue-commit'], description: 'ci: which commit the checks must be green on' },
      redJoins: { type: 'boolean', description: 'ci: a red PR still joins a batch (the batch run is the gate)' },
      noRunMin: { type: 'integer', minimum: 1, maximum: 120, description: 'ci: minutes with no run before the lander starts one' },
      commands: { type: 'array', items: { type: 'array', items: { type: 'string' } }, description: 'tests: the commands run after generated files were resolved' },
      check: { type: 'string', description: 'theme / controls / custom: the repo-relative check script' },
      holdOn: { type: 'array', items: { enum: ['waiting', 'changes', 'rejected', 'unknown'] }, description: 'ui-review: the UI Review states that hold a PR' },
      autoResolve: { type: 'array', items: { enum: ['builds', 'union', 'union-json', 'generated'] }, description: 'clash: conflict kinds the lander resolves itself' },
      fileFix: { type: 'boolean', description: 'clash: a code conflict files a fix (agent job) instead of waiting' },
      mode: { enum: LANDER_MODES, description: 'merge-queue-only: how PRs land' },
      autoLand: { type: 'boolean', description: 'merge-queue-only: the builds round (clean, merge main, push, open the PR) runs' },
      directMerge: { type: 'boolean', description: 'merge-queue-only: false = nothing but the lander merges' },
      maxAttempts: { type: 'integer', minimum: 1, maximum: 10, description: 'auto-lander: failures of one kind (clash, red-ci, land) on one build before it escalates' },
      backoff: { type: 'object', properties: { baseMin: { type: 'number', exclusiveMinimum: 0 }, factor: { type: 'number', exclusiveMinimum: 0 }, maxMin: { type: 'number', exclusiveMinimum: 0 } }, description: 'auto-lander: minutes before the next try after the n-th failure, min(maxMin, baseMin × factor^(n−1))' },
      attemptTimeoutMin: { type: 'number', exclusiveMinimum: 0, description: 'auto-lander: a started attempt older than this counts as a timeout' },
      mergeMain: { type: 'boolean', description: 'auto-lander: a clash merges main into the branch by itself' },
      fixSessions: { type: 'boolean', description: 'auto-lander: red CI starts a fix session by itself' },
      land: { type: 'boolean', description: 'auto-lander: green lands by itself' },
      escalateTo: { enum: ['banner', 'note', 'none'], description: 'auto-lander: where maxAttempts reached is reported' },
      sizeCapLines: { type: 'integer', minimum: SIZE_CAP.min, maximum: SIZE_CAP.max, default: SIZE_CAP.default, description: 'auto-lander: lines one PR may carry before a build is split into 2, 3 or more PRs; 0 = no cap, one PR per build' },
      sizeCapSetBy: { type: 'string', maxLength: 80, description: 'auto-lander: who set sizeCapLines by hand; absent = it is a default' },
      timeoutMin: { type: 'integer', minimum: SMOKE_TIMEOUT_MIN.min, maximum: SMOKE_TIMEOUT_MIN.max, description: 'post-merge-smoke: minutes the whole smoke test on main may take before it counts as failed' },
      checks: { type: 'array', items: { enum: SMOKE_CHECKS }, description: 'post-merge-smoke: the checks the smoke test runs, by name' },
    },
    additionalProperties: true,
  };
}

/** The `ciSkip` section of a rule set: when a build may land without CI, and what holds main afterwards. */
function ciSkipSchema() {
  const entry = { type: 'object', required: ['decide'], properties: { decide: { enum: CI_SKIP_DECIDE, description: 'ask = decided case by case; auto = the gate decides by itself when the rule matches' } }, additionalProperties: true };
  return {
    type: 'object', required: ['enabled', 'rules', 'holdMainUntilGreen', 'fixForwardModel', 'repullAfterPatch'], additionalProperties: true,
    description: 'when a build may land without CI (build ci-skip-gate, Nov 28 2026); a set saved before it existed gains the defaults on read',
    properties: {
      enabled: { type: 'boolean', description: 'false = no build ever lands without CI' },
      rules: { type: 'object', required: [...CI_SKIP_RULE_IDS], properties: Object.fromEntries(CI_SKIP_RULE_IDS.map((id) => [id, entry])), additionalProperties: entry, description: 'docs-only: the change touches documents only; last-step-only-failure: the only CI failure is on the last step of the build' },
      holdMainUntilGreen: { type: 'boolean', description: 'after a skip nothing new builds or lands until main passes CI again' },
      fixForwardModel: { enum: CI_SKIP_MODELS, description: 'main red after a skip is fixed forward by a session on this model' },
      repullAfterPatch: { type: 'boolean', description: 'once main is patched every open build and branch merges main before it continues or lands' },
    },
  };
}

function ruleProps() {
  return {
    $axf: { const: RULE_FRAME }, id: { type: 'string', pattern: ID_PATTERN }, kind: { enum: KINDS }, enabled: { type: 'boolean' },
    severity: { enum: SEVERITIES, description: 'block = the PR waits; warn = it lands and History says so; info = recorded only' },
    owner: { enum: OWNERS, description: 'who evaluates it: the console now, axf-molly once the container owns the gate' },
    title: { type: 'string', maxLength: 120 }, description: { type: 'string', maxLength: TEXT_MAX }, settings: settingsSchema(),
    source: { type: 'string', maxLength: 200, description: "today's setting or check this rule replaced (push banner config.json key, CI job)" },
    updatedAt: dateTime, updatedBy: { type: 'string', maxLength: 80 },
  };
}

/** The JSON Schemas written to framework/schemas/json by `axf schemas`. */
export function jsonSchemas() {
  const rule = { $schema, $id: $id('gate-rule.schema.json'), title: `${RULE_FRAME} (${SCHEMA})`, type: 'object', additionalProperties: false, required: ['id', 'kind', 'enabled', 'severity', 'owner'], properties: ruleProps() };
  const landing = { type: ['object', 'null'], required: ['pr'], properties: { pr: prNumber, title: { type: 'string' }, build: { type: 'string' }, branch: { type: 'string' }, ci: { type: 'string' }, since: { type: 'string' }, runUrl: { type: 'string' } } };
  const run = {
    type: 'object', required: ['startedAt', 'result'], properties: {
      $axf: { const: RUN_FRAME }, startedAt: dateTime, finishedAt: { type: 'string' }, result: { enum: RUN_RESULTS }, mode: { enum: LANDER_MODES },
      reason: { enum: [...RUN_REASONS, ''] }, reasonText: { type: 'string', maxLength: TEXT_MAX }, landing, merged: { type: 'array', items: prNumber }, waiting: { type: 'integer', minimum: 0 }, error: { type: 'string' },
    },
  };
  const waiting = {
    type: 'object', required: ['pr', 'state', 'reason'], properties: {
      position: { type: 'integer', minimum: 0 }, pr: prNumber, title: { type: 'string' }, build: { type: 'string' }, branch: { type: 'string' }, head: { type: 'string' }, url: { type: 'string' },
      state: { enum: WAITING_STATES }, rule: { type: 'string', pattern: `(${ID_PATTERN})|^$`, description: 'the gate rule that holds it, or empty for a hold by hand / a queue state' },
      reason: { type: 'string', minLength: 1, maxLength: TEXT_MAX, description: 'why it waits, in plain words' }, since: { type: 'string' },
      fixPrs: { type: 'array', maxItems: 50, description: 'red CI is fixed by its own PR off main: the fix chain, oldest attempt first', items: { type: 'object', required: ['build', 'attempt', 'state'], properties: { build: { type: 'string' }, pr: { type: 'integer', minimum: 0 }, branch: { type: 'string' }, attempt: { type: 'integer', minimum: 1 }, state: { enum: FIX_LINK_STATES }, at: { type: 'string' } } } },
      fixMergeFailure: { type: 'object', required: ['mergeSha'], description: 'fix-merge-failed: it merged right after its green fix PR, the smoke test on main failed and the merge was reverted', properties: { at: { type: 'string' }, mergeSha: { type: 'string' }, revertSha: { type: 'string' }, failed: { type: 'array', items: { type: 'string' }, description: 'the smoke checks that failed, by name' }, fixBuild: { type: 'string', description: 'the Fable fix build that has it' } } },
    },
  };
  return {
    'gate-rule.schema.json': rule,
    'gate-rule-set.schema.json': {
      $schema, $id: $id('gate-rule-set.schema.json'), title: `${SET_FRAME} (${SCHEMA})`, type: 'object', required: ['$axf', 'rev', 'at', 'rules'], additionalProperties: true,
      properties: {
        $axf: { const: SET_FRAME }, rev: { type: 'integer', minimum: 0 }, at: dateTime, updatedBy: { type: 'string', maxLength: 80 },
        rules: { type: 'array', maxItems: RULES_MAX, items: { ...rule, $schema: undefined, $id: undefined }, description: 'in the order the gate reads them; ids unique' },
        ciSkip: ciSkipSchema(),
        migratedFrom: { type: 'object', properties: { frame: { type: 'string' }, at: dateTime, keys: { type: 'array', items: { type: 'string' } } }, description: "set once by the migration from the push banner's config.json keys" },
      },
    },
    'lander-state.schema.json': {
      $schema, $id: $id('lander-state.schema.json'), title: `${STATE_FRAME} (${SCHEMA})`, type: 'object', required: ['$axf', 'at', 'status', 'paused', 'mode', 'lastRuns', 'waiting'], additionalProperties: true,
      properties: {
        $axf: { const: STATE_FRAME }, at: dateTime, status: { enum: LANDER_STATUSES }, enabled: { type: 'boolean', description: 'the one On/Off the cron reads first' },
        paused: { type: 'boolean' }, pause: { type: ['object', 'null'], properties: { why: { type: 'string' }, by: { type: 'string' }, at: { type: 'string' } } },
        mode: { enum: LANDER_MODES }, source: { enum: STATE_SOURCES }, landing, lastRuns: { type: 'array', maxItems: RUNS_MAX, items: run },
        waiting: { type: 'array', maxItems: WAITING_MAX, items: waiting }, landedRecently: { type: 'array', items: prNumber }, error: { type: 'string' },
      },
    },
  };
}

// ------------------------------------------------------------------ the default rule set

/** The auto-lander rule's settings (auto-lander-policy@1); kept in step with auto-lander.mjs POLICY_DEFAULTS by check-auto-lander. */
export const AUTO_LANDER_SETTINGS = Object.freeze({ maxAttempts: 3, backoff: Object.freeze({ baseMin: 5, factor: 3, maxMin: 60 }), attemptTimeoutMin: 45, mergeMain: true, fixSessions: true, land: true, escalateTo: 'banner' });

/** The auto-lander rule's settings as the default set carries them: the policy plus the size cap. */
export const AUTO_LANDER_RULE_SETTINGS = Object.freeze({ ...AUTO_LANDER_SETTINGS, sizeCapLines: SIZE_CAP.default });

/** The post-merge-smoke rule's settings: the whole run's timeout in minutes and the checks it runs. On/off is the rule's own `enabled`. */
export const POST_MERGE_SMOKE_SETTINGS = Object.freeze({ timeoutMin: SMOKE_TIMEOUT_MIN.default, checks: SMOKE_CHECKS });

/** The tests the lander runs after generated files were resolved (framework/spec/generated-files.json → tests). */
export const DEFAULT_TESTS = Object.freeze([['node', 'apps/console-web/scripts/control-inventory.mjs', '--check'], ['node', 'framework/spec/check-project-fixtures.mjs']]);

/**
 * The default rules, in the order the gate reads them. `source` names what each one replaced: a push banner config.json
 * key, a CI job, or the shared rule "Only the merge queue merges" (Nov 4 2026).
 */
export const DEFAULT_RULES = Object.freeze([
  // Brett (Nov 15 2026, 06:59): one switch "Merge queue on/off", off by default = the auto-lander lands one at a time. The
  // id stays (GATE.md fixes it); the default no longer forces the merge queue, only that nothing but the lander merges.
  { id: 'merge-queue-only', kind: 'custom', enabled: true, severity: 'block', owner: 'console', title: 'Only the lander merges', description: 'A PR lands only through the lander: one at a time by default, or through the merge queue while its switch is on. No direct merge and no merge outside the lander, except one PR at one head that Brett orders himself (POST direct-merge, his own signed-in console); drafts and forks never land. Off = the rule is switched off until it is switched back on.', settings: { mode: 'serial', autoLand: false, directMerge: false, depth: 3, batchSize: 8 }, source: 'shared rule Nov 4 2026 (Merge queue switch Nov 15 2026); config.json autoLand, mergeQueue, queueMode, queueDepth, batchSize' },
  { id: 'ci-green', kind: 'ci', enabled: true, severity: 'block', owner: 'console', title: 'CI green', description: 'Every check is green on the commit that lands (the PR head, or the queue commit built on main). Red = needs a code fix; running or not started = waits.', settings: { on: 'head', redJoins: false, noRunMin: 10 }, source: 'land-core.blockReason ci; merge-queue-core.notReady' },
  { id: 'tests', kind: 'tests', enabled: true, severity: 'block', owner: 'console', title: 'Tests after regeneration', description: 'The quick tests the generated-files manifest asks for pass after the lander resolved generated and additive files.', settings: { commands: DEFAULT_TESTS.map((t) => [...t]) }, source: 'land-core.landTests (framework/spec/generated-files.json)' },
  { id: 'theme', kind: 'theme', enabled: true, severity: 'block', owner: 'console', title: 'Theme tokens', description: 'Every colour, size, spacing, font, radius and border comes from asset tokens (check-theme).', settings: { check: 'framework/cli/check-theme.mjs' }, source: 'CI job check-theme' },
  { id: 'controls', kind: 'controls', enabled: true, severity: 'block', owner: 'console', title: 'Framework controls', description: 'UI uses framework controls, never raw ones (check-controls).', settings: { check: 'framework/cli/check-controls.mjs' }, source: 'CI job check-controls' },
  { id: 'toolbars', kind: 'controls', enabled: true, severity: 'block', owner: 'console', title: 'Toolbars', description: 'Every toolbar has role="toolbar" and an aria-label; tab rows are the framework TabGroup (check-toolbars).', settings: { check: 'framework/cli/check-toolbars.mjs' }, source: 'CI job check-toolbars' },
  { id: 'ui-review', kind: 'ui-review', enabled: true, severity: 'block', owner: 'console', title: 'UI Review', description: "A PR whose UI Review is waiting, has changes asked or is rejected does not land; one UI Review couldn't read waits.", settings: { holdOn: ['waiting', 'changes', 'rejected', 'unknown'] }, source: 'config.json landWaitUi; push-banner ui-hold (ui-review@1)' },
  { id: 'clash', kind: 'clash', enabled: true, severity: 'block', owner: 'console', title: 'No code clash with main', description: 'Builds, union and generated files are resolved by the lander; a code conflict files a fix and the PR waits for it.', settings: { autoResolve: ['builds', 'union', 'union-json', 'generated'], fileFix: true }, source: 'land-core.planConflicts / classifyPath' },
  // Brett (Nov 16 2026): "We need the auto lander to bang shit out on its own. It needs to automatically fix it. We need a server
  // rule to do that. Make the server do it automatically without the console." The policy the VPS runner obeys with or
  // without the console; its settings are auto-lander-policy@1 (the same defaults as auto-lander.mjs POLICY_DEFAULTS).
  { id: 'auto-lander', kind: 'custom', enabled: true, severity: 'info', owner: 'console', title: 'Auto-lander fixes and lands', description: 'The server fixes and lands every PR on its own: a clash merges main in, red CI starts a fix session, green lands. After maxAttempts failures of one kind the build escalates to a systems check banner item. Enforced server-side; the console only shows it.', settings: { ...AUTO_LANDER_RULE_SETTINGS }, source: 'config.json autoLander.enabled, autoLander.maxAttempts, autoLander.backoffMin, autoLander.fix (new keys); autoLand / autoMerge stay the merge queue mode flags' },
  // Brett (Dec 2 2026): "Right after that merge, run a quick smoke test on main on the VPS. If it fails: revert the merge on
  // main, give the build a new status 'fix-merge-failed', hand it to a Fable fix, and push a phone alert." The one gate step
  // that runs after a merge: it never holds a PR before it lands, it takes a merge back.
  { id: POST_MERGE_SMOKE, kind: 'custom', enabled: true, severity: 'block', owner: 'console', title: 'Smoke test after a fix merge', description: 'Right after a build merges on top of its green fix PR (no CI run on it), a quick smoke test runs on main on the VPS: the lander, pipeline and account-switch tests and the console health. A fail reverts the merge on main, sets the build to fix-merge-failed, hands it to a Fable fix build and alerts the phone. Off = that merge is trusted as it is.', settings: { timeoutMin: POST_MERGE_SMOKE_SETTINGS.timeoutMin, checks: [...SMOKE_CHECKS] }, source: 'deploy/lander/post-merge-smoke.mjs (AXF_LANDER_POST_MERGE_SMOKE)' },
]);

/**
 * The smoke test's settings as the lander reads them from a rule set (or a rule list): → { enabled, timeoutMin,
 * timeoutMs, checks }. A set with no `post-merge-smoke` rule answers the defaults (on); a timeout that is not a whole
 * number of minutes inside SMOKE_TIMEOUT_MIN falls back to the default, and an unknown check name is dropped (none left
 * = all of them), so a bad setting never switches the smoke test off: only the rule's own switch does.
 */
export function postMergeSmokeFrom(rules) {
  const list = Array.isArray(rules) ? rules : Array.isArray(rules?.rules) ? rules.rules : [];
  const r = list.map((x) => obj(x)).find((x) => x.id === POST_MERGE_SMOKE) || null;
  const st = obj(r?.settings);
  const timeoutMin = Number.isInteger(st.timeoutMin) && st.timeoutMin >= SMOKE_TIMEOUT_MIN.min && st.timeoutMin <= SMOKE_TIMEOUT_MIN.max ? st.timeoutMin : SMOKE_TIMEOUT_MIN.default;
  const given = Array.isArray(st.checks) ? SMOKE_CHECKS.filter((c) => st.checks.includes(c)) : [];
  return { enabled: r ? bool(r.enabled, true) : true, timeoutMin, timeoutMs: timeoutMin * 60_000, checks: given.length ? given : [...SMOKE_CHECKS] };
}

/** The default rule set document. */
export function defaultRuleSet({ at = new Date().toISOString(), owner = 'console' } = {}) {
  return normRuleSet({ $axf: SET_FRAME, rev: 1, at, rules: DEFAULT_RULES.map((r) => ({ ...r, owner, settings: JSON.parse(JSON.stringify(r.settings)) })), ciSkip: JSON.parse(JSON.stringify(CI_SKIP_DEFAULTS)) }, at);
}

/**
 * The size cap a rule set carries: `{ lines, capped, setBy }`, read from the auto-lander rule's `sizeCapLines`. 0 = no
 * cap (one PR per build); a value that is missing or cannot be read is the default. `setBy` names who set it by hand.
 */
export function sizeCapFrom(set) {
  const st = obj(obj((Array.isArray(obj(set).rules) ? set.rules : []).find((r) => obj(r).id === 'auto-lander')).settings);
  const lines = validSizeCap(st.sizeCapLines) ? st.sizeCapLines : SIZE_CAP.default;
  return { lines, capped: lines > 0, setBy: str(st.sizeCapSetBy, 80) };
}

/**
 * Set the size cap by hand: the auto-lander rule's `sizeCapLines` with `sizeCapSetBy`, so the value stays through every
 * later migration (even one that equals an old default). Returns the set unchanged when the value is not a whole number
 * in range or the set has no auto-lander rule.
 */
export function setSizeCap(set, lines, { at = new Date().toISOString(), by = 'console' } = {}) {
  const s = normRuleSet(set, at);
  if (!validSizeCap(lines) || !s.rules.some((r) => r.id === 'auto-lander')) return s;
  const who = str(by, 80) || 'console';
  return { ...s, rules: s.rules.map((r) => (r.id === 'auto-lander' ? { ...r, settings: { ...r.settings, sizeCapLines: lines, sizeCapSetBy: who }, updatedAt: at, updatedBy: who } : r)) };
}

/**
 * The size cap migration for one saved auto-lander rule (Dec 5 2026: the default is no cap). A rule saved before the
 * setting existed gains the default; one still holding an old default (20,000) with no `sizeCapSetBy` moves to 0; a
 * value set by hand (any other number, or any number with `sizeCapSetBy`) stays. Answers `{ rule, from }`: `from` is the
 * old default that was replaced, else undefined.
 */
function migrateSizeCap(rule, at) {
  const st = rule.settings; const cap = st.sizeCapLines;
  if (cap === undefined) return { rule: { ...rule, settings: { ...st, sizeCapLines: SIZE_CAP.default } } };
  if (st.sizeCapSetBy || !SIZE_CAP.oldDefaults.includes(cap)) return { rule };
  return { rule: { ...rule, settings: { ...st, sizeCapLines: SIZE_CAP.default }, updatedAt: at, updatedBy: 'defaults' }, from: cap };
}

/**
 * The migration for a saved rule set: every default rule it lacks is appended (by id), so a rule added later (auto-lander,
 * Nov 16 2026) joins a store written before it existed, and a set saved before the `ciSkip` section existed (Nov 28 2026)
 * gains it with its defaults; a section saved with only some of its keys gains the rest. The size cap follows its new
 * default (Dec 5 2026: 0 = no cap, one PR per build): a saved auto-lander rule without `sizeCapLines` gains it, and one
 * still holding the old 20,000 default moves to 0 (`sizeCapMigrated: { from, to }`); a cap set by hand stays. Nothing
 * else in the saved set changes: its rules, their settings and every ciSkip value it already carries stay.
 * `joinedDefaults` names the rule ids that were appended, `joinedSections` the sections that were added; neither is
 * present when nothing was missing.
 */
export function joinDefaults(set, { at = new Date().toISOString() } = {}) {
  const hadCiSkip = obj(set).ciSkip !== undefined;
  const s = normRuleSet(set, at);
  let capFrom;
  s.rules = s.rules.map((r) => { if (r.id !== 'auto-lander') return r; const m = migrateSizeCap(r, at); capFrom = m.from; return m.rule; });
  const cap = capFrom === undefined ? {} : { sizeCapMigrated: { from: capFrom, to: SIZE_CAP.default } };
  const have = new Set(s.rules.map((r) => r.id));
  const missing = defaultRuleSet({ at }).rules.filter((r) => !have.has(r.id)).map((r) => ({ ...r, updatedAt: at, updatedBy: 'defaults' }));
  const { updatedBy, migratedFrom, ...head } = s;
  // the section sits right after the rules, where normRuleSet puts it, so a joined set and a saved one read the same
  const out = hadCiSkip ? s : { ...head, ciSkip: normCiSkip(undefined), ...(updatedBy ? { updatedBy } : {}), ...(migratedFrom ? { migratedFrom } : {}) };
  if (!missing.length) return { ...out, ...(hadCiSkip ? {} : { joinedSections: ['ciSkip'] }), ...cap };
  return { ...out, rules: [...s.rules, ...missing].slice(0, RULES_MAX), joinedDefaults: missing.map((r) => r.id), ...(hadCiSkip ? {} : { joinedSections: ['ciSkip'] }), ...cap };
}

// ------------------------------------------------------------------ migration from today's lander settings

/** The lander settings today's push banner config.json carries, read the way land.mjs reads them. */
export function landerSettingsFrom(config = {}) {
  const c = obj(config); const a = obj(c.autoLander);
  const queueMode = ['batch', 'stack'].includes(c.queueMode) ? c.queueMode : 'batch';
  // the merge queue's shapes only while its switch is on (Nov 15 2026: off by default = one at a time)
  const mode = a.mode === 'serial' ? 'serial' : a.mode === 'merge-queue' || c.mergeQueue === true ? queueMode : 'serial';
  return {
    enabled: typeof a.enabled === 'boolean' ? a.enabled : c.mergeQueue !== false, mode, autoLand: c.autoLand === true, waitUi: c.landWaitUi !== false,
    depth: Number.isInteger(c.queueDepth) ? Math.min(6, Math.max(1, c.queueDepth)) : 3, batchSize: Number.isInteger(c.batchSize) ? Math.min(20, Math.max(1, c.batchSize)) : 8,
  };
}

/** The config.json keys the migration reads. */
export const MIGRATED_KEYS = Object.freeze(['autoLand', 'landWaitUi', 'mergeQueue', 'queueMode', 'queueDepth', 'batchSize', 'autoLander.enabled', 'autoLander.mode', 'autoLander.maxAttempts', 'autoLander.backoffMin', 'autoLander.fix']);

/**
 * Today's push banner config.json → a gate-rule-set@1: the default set with `enabled` and `settings` taken from the keys
 * the lander reads now. Nothing is dropped: the lander's On/Off and mode live on in lander-state@1 (landerSettingsFrom),
 * and the keys stay in config.json until the gate plugin's store is the one writer. config.json never carried a CI skip
 * setting, so the set's `ciSkip` section is the default one.
 */
export function migrate(config = {}, { at = new Date().toISOString(), by = 'migration' } = {}) {
  const c = obj(config); const a = obj(c.autoLander);
  const l = landerSettingsFrom(c);
  const present = MIGRATED_KEYS.filter((k) => (k.startsWith('autoLander.') ? a[k.slice(11)] !== undefined : c[k] !== undefined));
  const set = defaultRuleSet({ at });
  for (const r of set.rules) {
    if (r.id === 'merge-queue-only') r.settings = { ...r.settings, mode: l.mode, autoLand: l.autoLand, depth: l.depth, batchSize: l.batchSize };
    if (r.id === 'ci-green') r.settings = { ...r.settings, on: l.mode === 'serial' ? 'head' : 'queue-commit', redJoins: l.mode === 'batch' };
    if (r.id === 'ui-review') r.enabled = l.waitUi;
    if (r.id === 'auto-lander') {
      // the lander's own switch is the rule's switch; the old mode flags (autoLand, autoMerge) never turn fixing off
      if (a.enabled === false) r.enabled = false;
      const maxAttempts = Number.isInteger(a.maxAttempts) ? Math.min(10, Math.max(1, a.maxAttempts)) : r.settings.maxAttempts;
      const baseMin = typeof a.backoffMin === 'number' && a.backoffMin > 0 ? a.backoffMin : r.settings.backoff.baseMin;
      r.settings = { ...r.settings, maxAttempts, backoff: { ...r.settings.backoff, baseMin }, fixSessions: a.fix === false ? false : r.settings.fixSessions };
    }
    if (present.length) { r.updatedAt = at; r.updatedBy = by; }
  }
  return { ...set, updatedBy: by, migratedFrom: { frame: 'push-banner-config@1', at, keys: present } };
}

// ------------------------------------------------------------------ evaluate one PR

export const VERDICT_FRAME = 'gate-verdict@1';
export const CI_STATES = Object.freeze(['success', 'failure', 'running', 'none']);
export const UI_STATES = Object.freeze(['', 'waiting', 'changes', 'rejected', 'unknown']);
export const CHECK_RESULTS = Object.freeze(['pass', 'fail', 'none']);

/**
 * What the lander knows about one PR (pr-snapshot@1), normalised:
 *   { number, title, build, branch, head, draft, fork, ci, failing: [check names], checks: { theme, controls, toolbars,
 *     tests: pass|fail|none }, ui, conflicts: [code files], dataConflicts: [files resolved by itself], tests, landHeld,
 *     removed, kicked, mergeVia: queue|direct|'', override: null | gate-direct-merge@1 (Brett's one-merge order), fixedBy: null | { pr, sha, head, afterFix, checks: [names that were
 *     red], results: { name: pass|fail|none } }, smoke: null | { state: running|passed|failed, mergeSha, revertSha,
 *     failed: [check names], fixBuild } }
 * `fixedBy` is set by the lander for a build that lands on top of its fix PR: `sha` is the fix's merge commit ('' = not
 * merged). `afterFix: true` = the fix merged green and the original merges right after it as it stands: `head` is the
 * head it is pinned to and no check is read. `afterFix: false` = a clash made the lander merge main (with the fix) in:
 * `head` is that merged head and `results` what each red check says on it.
 * `smoke` is the smoke test on main of the merge right after the fix (the `post-merge-smoke` rule), once it started.
 */
export function normSnapshot(s) {
  const x = obj(s); const ch = obj(x.checks);
  const chk = (k) => oneOf(CHECK_RESULTS, ch[k], 'none');
  return {
    number: pr(x.number), title: str(x.title, 200), build: str(x.build, 120), branch: str(x.branch, 200), head: str(x.head, 64), draft: bool(x.draft), fork: bool(x.fork),
    ci: oneOf(CI_STATES, x.ci, 'none'), failing: (Array.isArray(x.failing) ? x.failing : []).map((f) => str(f, 120)).filter(Boolean).slice(0, 20),
    checks: { theme: chk('theme'), controls: chk('controls'), toolbars: chk('toolbars'), tests: chk('tests') },
    ui: oneOf(UI_STATES, x.ui, ''), conflicts: (Array.isArray(x.conflicts) ? x.conflicts : []).map((f) => str(f, 200)).filter(Boolean).slice(0, 40),
    dataConflicts: (Array.isArray(x.dataConflicts) ? x.dataConflicts : []).map((f) => str(f, 200)).filter(Boolean).slice(0, 40),
    landHeld: str(x.landHeld, 200), removed: str(x.removed, 200), kicked: str(x.kicked, TEXT_MAX), mergeVia: oneOf(['queue', 'direct', ''], x.mergeVia, ''),
    fixedBy: normFixedBy(x.fixedBy), smoke: normSmoke(x.smoke), override: normDirectMerge(x.override),
  };
}

// ------------------------------------------------------------------ Brett's one-merge override (gate-direct-merge@1)

/**
 * One merge outside the lander, on Brett's own order (Dec 7 2026, rule 7 of the watchdog rule support builds: "an
 * override for one merge through the API, only on Brett's own order; no session, agent or the VPS decides on its own
 * to merge outside the lander"). The console's `POST /api/plugins/gate/direct-merge` takes the order only from his own
 * signed-in browser and writes this record; the `merge-queue-only` rule then passes that one PR at that one head.
 *   { $axf, pr, head (the full sha it is pinned to), by (the signed-in person), why, at, state, mergeSha, error }
 * `state`: ordered (taken, not merged yet) | merged | failed. A record names one PR and one head: a new push needs a
 * new order.
 */
export const DIRECT_MERGE_FRAME = 'gate-direct-merge@1';
export const DIRECT_MERGE_STATES = Object.freeze(['ordered', 'merged', 'failed']);
export const DIRECT_MERGE_METHODS = Object.freeze(['merge', 'squash', 'rebase']);
const SHA = /^[0-9a-f]{40}$/;

/** A gate-direct-merge@1 record in shape, or null when it names no PR, no full head sha or nobody. */
export function normDirectMerge(v) {
  const x = obj(v); if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const head = str(x.head, 64).toLowerCase();
  const o = { $axf: DIRECT_MERGE_FRAME, pr: pr(x.pr), head, by: str(x.by, 80), why: str(x.why, TEXT_MAX), at: iso(x.at), state: oneOf(DIRECT_MERGE_STATES, x.state, 'ordered'), mergeSha: str(x.mergeSha, 64), error: str(x.error, TEXT_MAX) };
  return o.pr && SHA.test(head) && o.by ? o : null;
}

/** Errors in a direct merge order { pr, head, by, why } (empty = it can be carried out). */
export function directMergeOrderErrors(order) {
  const x = obj(order); const out = [];
  if (!pr(typeof x.pr === 'string' ? Number(x.pr.replace(/^#/, '')) : x.pr)) out.push('pr is the PR number');
  if (!SHA.test(str(x.head, 64).toLowerCase())) out.push('head is the full 40-character sha the merge is pinned to');
  if (!str(x.by, 80)) out.push('by is the signed-in person who ordered it');
  if (!str(x.why, TEXT_MAX)) out.push('why says why this PR goes around the lander');
  return out;
}

/**
 * Can this PR merge outside the lander on this order? PR state as GitHub gives it: { number, state, draft, merged,
 * head: { sha, repo }, base: { ref, repo } }. → { ok, reasons }. A draft, a fork, a closed or merged PR, another base
 * than main and a head that moved since the order are refused; nothing else is (the order is Brett's own decision).
 */
export function directMergeCheck(order, ghPr, { base = 'main' } = {}) {
  const o = obj(order); const p = obj(ghPr); const reasons = [...directMergeOrderErrors(o)];
  const head = obj(p.head); const b = obj(p.base);
  if (!pr(p.number)) reasons.push('GitHub has no such PR');
  else {
    if (p.merged === true) reasons.push(`#${p.number} is already merged`);
    else if (p.state !== 'open') reasons.push(`#${p.number} is closed`);
    if (p.draft === true) reasons.push(`#${p.number} is a draft`);
    if (str(b.ref, 200) !== base) reasons.push(`#${p.number} goes into ${str(b.ref, 200) || 'nothing'}, not ${base}`);
    const fork = obj(head.repo).full_name && obj(b.repo).full_name && obj(head.repo).full_name !== obj(b.repo).full_name;
    if (fork) reasons.push(`#${p.number} comes from a fork`);
    if (str(head.sha, 64).toLowerCase() !== str(o.head, 64).toLowerCase()) reasons.push(`#${p.number}'s head is ${str(head.sha, 12) || 'unknown'} now, not ${str(o.head, 12)}: order it again for the new head`);
  }
  return { ok: !reasons.length, reasons };
}

/** Does this override cover this snapshot (same PR, same head)? */
export function overrideCovers(override, snapshot) {
  const o = normDirectMerge(override); const s = obj(snapshot);
  const head = str(s.head, 64).toLowerCase();
  return !!(o && o.state !== 'failed' && o.pr === pr(s.number) && head && o.head === head);
}

/** `smoke` of a snapshot in shape, or null (no smoke test on record, or a state nobody knows). */
export function normSmoke(v) {
  const x = obj(v); if (!v || typeof v !== 'object' || Array.isArray(v) || !SMOKE_STATES.includes(x.state)) return null;
  return { state: x.state, mergeSha: str(x.mergeSha, 64), revertSha: str(x.revertSha, 64), failed: [...new Set((Array.isArray(x.failed) ? x.failed : []).map((c) => str(c, 80)).filter(Boolean))].slice(0, 20), fixBuild: str(x.fixBuild, 120) };
}

/** `fixedBy` of a snapshot in shape, or null. */
export function normFixedBy(v) {
  const x = obj(v); if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const checks = [...new Set((Array.isArray(x.checks) ? x.checks : []).map((c) => str(c, 160)).filter(Boolean))].slice(0, 20);
  const res = obj(x.results);
  return { pr: pr(x.pr), sha: str(x.sha, 64), head: str(x.head, 64), afterFix: x.afterFix === true, checks, results: Object.fromEntries(checks.map((c) => [c, oneOf(CHECK_RESULTS, res[c], 'none')])) };
}

/**
 * Does the snapshot land on top of its fix PR? → null (no fix on the record), or { ok, verdict, reason, afterFix }:
 *   ok          right after the fix (`fixedBy.afterFix`): the fix is merged and the snapshot's head is the head the
 *               merge is pinned to. No CI run and no check is read on it: the fix PR's own green run is the evidence,
 *               and the smoke test on main (the `post-merge-smoke` rule) follows the merge.
 *               after a clash (`afterFix` false): the fix is merged, the snapshot's head is the head main was merged
 *               into, and every check that was red is green on it. Checks outside that list are not read.
 *   fail        after a clash only: one of those checks is red again on the merged head (the next fix PR is opened)
 *   hold        the fix is not merged yet, the head is not the one on record, or (after a clash) one of those checks
 *               has not reported
 * Never ok without a merged fix: this is not a skip.
 */
export function fixedByPr(snapshot) {
  const s = normSnapshot(snapshot);
  const f = s.fixedBy; if (!f) return null;
  const who = f.pr ? `fix PR #${f.pr}` : 'its fix PR';
  if (!f.sha) return { ok: false, verdict: 'hold', reason: `${who} is not on main yet.` };
  if (f.afterFix) {
    if (!f.head || f.head !== s.head) return { ok: false, verdict: 'hold', afterFix: true, reason: `its head moved since ${who} merged green: it is not the head the merge is pinned to.` };
    return { ok: true, verdict: FIXED_BY_PR, afterFix: true, reason: `${who} merged green: it merges right after it as it stands, with no CI run on it. The smoke test on main follows.` };
  }
  if (!f.checks.length) return { ok: false, verdict: 'hold', reason: `${who} names no check it was for: nothing says what must be green.` };
  if (!f.head || f.head !== s.head) return { ok: false, verdict: 'hold', reason: `main (with ${who}) is not merged into its head yet.` };
  const red = f.checks.filter((c) => f.results[c] === 'fail'); const none = f.checks.filter((c) => f.results[c] === 'none');
  if (red.length) return { ok: false, verdict: 'fail', reason: `still red on top of ${who}${names(red)}. The next fix PR is opened.` };
  if (none.length) return { ok: false, verdict: 'hold', reason: `waiting for the checks ${who} was for${names(none)}.` };
  return { ok: true, verdict: FIXED_BY_PR, reason: `${who} is on main and the checks that were red are green on top of it${names(f.checks)}.` };
}

const names = (list) => (list.length ? ` (${list.slice(0, 3).join(', ')}${list.length > 3 ? ', …' : ''})` : '');
/** A named CI check's result: the snapshot's own answer, else the failing list, else what the whole run says. */
function namedCheck(s, key, re) {
  if (s.checks[key] !== 'none') return s.checks[key];
  if (s.failing.some((f) => re.test(f))) return 'fail';
  if (s.ci === 'success') return 'pass';
  if (s.ci === 'failure') return 'none'; // red for another reason: this check has no verdict of its own
  return 'none';
}
const V = (verdict, reason, extra = {}) => ({ verdict, reason, ...extra });
/** A named check that has no result of its own on a head that lands on top of its fix: it is not run again. */
const notReadAgain = (s, t, name) => {
  const fx = fixedByPr(s);
  // right after the fix nothing is read at all, whatever the red run said: the fix PR's green run stands for it
  if (fx?.ok && fx.afterFix) return V(FIXED_BY_PR, `${name} is not run again: it merges right after its green fix PR.`, { fixedBy: s.fixedBy.pr });
  return t === 'none' && fx?.ok ? V(FIXED_BY_PR, `${name} is not run again: only the checks its fix PR was for are read on the merged head.`, { fixedBy: s.fixedBy.pr }) : null;
};

/** One rule against one snapshot: { verdict, reason, agent? }. */
export function evaluateRule(rule, snapshot) {
  const r = normRule(rule); const s = normSnapshot(snapshot); const st = r.settings;
  switch (r.kind) {
    case 'ci': {
      // its one CI run was red and the fix went out as its own PR. Right after the green fix the original merges as it
      // stands and nothing is read; after a clash only the checks that were red are read, on the merged head
      const fx = fixedByPr(s);
      if (s.ci === 'success' && !(fx?.ok && fx.afterFix)) return V('pass', 'CI is green on its head.');
      if (fx) return V(fx.verdict, fx.reason, { ...(fx.verdict === 'fail' ? { agent: true } : {}), ...(fx.ok ? { fixedBy: s.fixedBy.pr } : {}) });
      if (s.ci === 'failure') return st.redJoins === true ? V('hold', `its PR checks are red${names(s.failing)}; it joins behind the green ones and the queue run decides.`) : V('fail', `CI is red${names(s.failing)}. Needs a code fix.`, { agent: true });
      if (s.ci === 'running') return V('hold', 'CI is running on its head.');
      return V('hold', 'CI has not run on its head yet.');
    }
    case 'tests': {
      const t = namedCheck(s, 'tests', /test|fixture|conformance/i);
      const nr = notReadAgain(s, t, 'The test run'); if (nr) return nr;
      return t === 'pass' ? V('pass', 'The tests pass.') : t === 'fail' ? V('fail', 'The tests fail after regeneration. Needs a code fix.', { agent: true }) : V('hold', 'The tests have not run on its head yet.');
    }
    case 'theme': {
      const t = namedCheck(s, 'theme', /theme/i);
      const nr = notReadAgain(s, t, 'check-theme'); if (nr) return nr;
      return t === 'pass' ? V('pass', 'check-theme passes.') : t === 'fail' ? V('fail', 'check-theme fails: a colour, size, spacing, font, radius or border is a literal, not a token.', { agent: true }) : V('hold', 'check-theme has not run on its head yet.');
    }
    case 'controls': {
      const toolbars = /toolbars/.test(str(st.check, 200));
      const t = namedCheck(s, toolbars ? 'toolbars' : 'controls', toolbars ? /toolbar/i : /control/i);
      const name = toolbars ? 'check-toolbars' : 'check-controls';
      const nr = notReadAgain(s, t, name); if (nr) return nr;
      return t === 'pass' ? V('pass', `${name} passes.`) : t === 'fail' ? V('fail', toolbars ? 'check-toolbars fails: a toolbar lacks role="toolbar" or an aria-label, or a tab row is not the TabGroup.' : 'check-controls fails: a raw control is used where a framework control exists.', { agent: true }) : V('hold', `${name} has not run on its head yet.`);
    }
    case 'ui-review': {
      const holdOn = Array.isArray(st.holdOn) ? st.holdOn : ['waiting', 'changes', 'rejected', 'unknown'];
      if (!s.ui || !holdOn.includes(s.ui)) return V('pass', 'UI Review does not hold it.');
      if (s.ui === 'waiting') return V('hold', 'its screenshots are waiting in UI Review. Approve them and it lands by itself.');
      if (s.ui === 'unknown') return V('hold', "UI Review couldn't be read, so it waits.");
      return V('fail', s.ui === 'changes' ? 'UI Review asked for changes.' : 'UI Review rejected it.');
    }
    case 'clash': {
      if (s.conflicts.length) return V('fail', `it conflicts with main in code${names(s.conflicts)}. Needs a code fix${st.fileFix === false ? '' : '; a fix is filed'}.`, { agent: st.fileFix !== false, files: s.conflicts.slice(0, 20) });
      if (s.dataConflicts.length) return V('pass', `its data conflicts resolve by themselves${names(s.dataConflicts)}.`);
      return V('pass', 'It merges cleanly with main.');
    }
    default: {
      if (r.id === POST_MERGE_SMOKE) {
        // the one step that runs after the merge: before it there is nothing to hold, after it a fail takes the merge back
        const k = s.smoke;
        if (!k) return V('pass', fixedByPr(s)?.afterFix ? 'The smoke test runs on main right after the merge.' : 'The smoke test runs only after a merge right after a fix PR.');
        if (k.state === 'running') return V('hold', 'the smoke test is running on main right after its merge.');
        if (k.state === 'passed') return V('pass', 'The smoke test on main passed after its merge.');
        return V('fail', `the smoke test on main failed right after its merge${names(k.failed)}. ${k.revertSha ? `The merge is reverted on main (${k.revertSha.slice(0, 9)})` : 'The merge is being reverted on main'}${k.fixBuild ? ` and Fable fix build ${k.fixBuild} has it` : ' and it goes to a Fable fix build'}.`, { agent: true, outcome: FIX_MERGE_FAILED, failed: [...k.failed] });
      }
      if (r.id === 'auto-lander') return V('pass', 'The server fixes and lands it on its own (auto-lander@1).');
      if (r.id === 'merge-queue-only' || st.directMerge === false) {
        if (s.draft) return V('fail', 'it is a draft.');
        if (s.fork) return V('fail', 'it comes from a fork.');
        if (s.mergeVia === 'direct') {
          if (overrideCovers(s.override, s)) return V('pass', `Brett's one-merge override: ${s.override.by} ordered this merge outside the lander${s.override.at ? ` (${s.override.at.slice(0, 16).replace('T', ' ')})` : ''}.`);
          return V('fail', 'only the lander merges: a direct merge is refused.');
        }
        return V('pass', 'It lands through the lander.');
      }
      return V('pass', `${r.title || r.id}: nothing to check here.`);
    }
  }
}

/**
 * Every rule against one PR snapshot → gate-verdict@1:
 *   { pr, head, pass, held, blockedBy, agent, holds: [by hand], results: [{ id, kind, severity, enabled, verdict, reason }], reasons,
 *     fixedBy?, outcome?, fixMergeFailure? }
 * `outcome: 'fix-merge-failed'` (with `fixMergeFailure: { mergeSha, revertSha, failed, fixBuild }`) = the enabled
 * `post-merge-smoke` rule failed: the merge right after the fix broke main and was taken back. Absent otherwise.
 * `pass` = every enabled block rule passes and nothing holds it by hand; `held` = a block rule says hold (not fail);
 * `blockedBy` = the first block rule that is not pass; `agent` = a code fix is wanted (red CI, failing check, code clash).
 * `owner` limits the run to one side's rules: the other side's come back as skip.
 */
export function evaluate(rules, snapshot, { owner = null, at = new Date().toISOString() } = {}) {
  const list = Array.isArray(rules) ? rules : Array.isArray(rules?.rules) ? rules.rules : [];
  const s = normSnapshot(snapshot);
  const results = list.map((raw) => {
    const r = normRule(raw);
    const base = { id: r.id, kind: r.kind, severity: r.severity, owner: r.owner, enabled: r.enabled };
    if (!r.enabled) return { ...base, verdict: 'skip', reason: 'switched off.' };
    if (owner && r.owner !== owner) return { ...base, verdict: 'skip', reason: `evaluated by ${r.owner}.` };
    return { ...base, ...evaluateRule(r, s) };
  });
  const holds = [];
  if (s.landHeld) holds.push({ kind: 'held', reason: `held by hand (${s.landHeld}). Release it to land it.` });
  if (s.removed) holds.push({ kind: 'removed', reason: `taken out of the queue by hand (${s.removed}).` });
  if (s.kicked) holds.push({ kind: 'kicked', reason: `kicked out: ${s.kicked} Push a fix and it rejoins by itself.` });
  const blocking = results.filter((x) => x.severity === 'block' && !PASSING.includes(x.verdict) && x.verdict !== 'skip');
  // the headline: a rule that needs a fix comes before one that only waits (a conflicting PR gets no CI run, so the clash is the reason, not the missing run)
  const first = blocking.find((x) => x.verdict === 'fail') || blocking[0] || null;
  const pass = !first && !holds.length;
  return {
    $axf: VERDICT_FRAME, at, pr: s.number, head: s.head, pass, held: !pass && (!first || first.verdict === 'hold') && !blocking.some((x) => x.verdict === 'fail'),
    blockedBy: first ? first.id : holds.length ? `hand:${holds[0].kind}` : '', agent: results.some((x) => x.agent === true && x.severity === 'block'),
    holds, results, reasons: [...holds.map((h) => h.reason), ...results.filter((x) => x.verdict === 'fail' || x.verdict === 'hold').map((x) => `${x.id}: ${x.reason}`)],
    warnings: results.filter((x) => x.severity === 'warn' && x.verdict === 'fail').map((x) => `${x.id}: ${x.reason}`),
    // landed on top of its fix PR: which one, and the checks that were read (absent on every other verdict)
    // (`afterFix: true` = merged right after the green fix, no CI run and no check read on it)
    ...(results.some((x) => x.verdict === FIXED_BY_PR) ? { fixedBy: { pr: s.fixedBy.pr, sha: s.fixedBy.sha, checks: [...s.fixedBy.checks], ...(s.fixedBy.afterFix ? { afterFix: true } : {}) } } : {}),
    ...(results.some((x) => x.outcome === FIX_MERGE_FAILED) ? { outcome: FIX_MERGE_FAILED, fixMergeFailure: { mergeSha: s.smoke.mergeSha, revertSha: s.smoke.revertSha, failed: [...s.smoke.failed], fixBuild: s.smoke.fixBuild } } : {}),
  };
}

// ------------------------------------------------------------------ lander-state@1 from today's lander files

/** The rule id a merge queue `why` line maps onto ('' = a hold by hand or a queue state). */
export function ruleForWhy(why) {
  const w = str(why, TEXT_MAX);
  if (!w) return '';
  if (/ui review/i.test(w)) return 'ui-review';
  if (/conflicts? (with|in) (main|code)/i.test(w)) return 'clash';
  if (/checks? (are|is) red|CI is red|broke CI|its batch went red/i.test(w)) return 'ci-green';
  if (/checks? (have not run|are still running|has not run)|CI is running/i.test(w)) return 'ci-green';
  if (/draft|fork/i.test(w)) return 'merge-queue-only';
  if (/couldn't build its queue commit/i.test(w)) return 'clash';
  if (/smoke test/i.test(w)) return POST_MERGE_SMOKE;
  return '';
}

/**
 * lander-state@1 from what the lander writes today: the push banner config.json, merge-queue@1 (`queue`), its control
 * document, the run records (auto-lander-run@1, oldest first) and an optional pause { why, by, at }.
 */
export function landerStateFrom({ config = {}, queue = {}, control = {}, runs = [], pause = null, at = new Date().toISOString() } = {}) {
  const l = landerSettingsFrom(config);
  const q = obj(queue); const items = Array.isArray(q.items) ? q.items : []; const held = Array.isArray(q.waiting) ? q.waiting : [];
  const removed = obj(obj(control).removed);
  const live = items.find((x) => ['testing', 'passed', 'merging'].includes(x.state)) || null;
  const last = runs.length ? normRun(runs[runs.length - 1]) : null;
  const paused = !!(pause && typeof pause === 'object');
  const status = !l.enabled ? 'off' : paused ? 'paused' : last?.result === 'error' ? 'error' : live ? 'running' : 'idle';
  const waiting = [
    ...items.filter((x) => pr(x.pr) && x !== live).map((x) => ({ pr: x.pr, title: x.title, build: x.build, branch: x.branch, head: x.head, url: x.url, state: removed[x.pr] ? 'skipped' : 'waiting', rule: ruleForWhy(x.why), reason: str(x.why, TEXT_MAX) || 'waits its turn in the line.', since: x.since })),
    ...held.filter((x) => pr(x.pr)).map((x) => ({ pr: x.pr, title: x.title, build: x.build, branch: x.branch, head: x.head, url: x.url, state: x.state === 'kicked' ? 'kicked' : 'held', rule: ruleForWhy(x.why), reason: str(x.why, TEXT_MAX) || 'held.', since: x.since })),
  ].map((w, i) => normWaiting({ ...w, position: i + 1 }, i));
  return normLanderState({
    at, status, enabled: l.enabled, paused, pause: paused ? pause : null, mode: l.mode, source: 'merge-queue@1',
    landing: live ? { pr: live.pr, title: live.title, build: live.build, branch: live.branch, ci: live.ci, since: live.startedAt || q.at, runUrl: live.runUrl } : null,
    lastRuns: runs, waiting, landedRecently: (Array.isArray(q.merged) ? q.merged : []).map((m) => m?.pr).filter(pr).slice(-20), ...(last?.error ? { error: last.error } : {}),
  }, at);
}
