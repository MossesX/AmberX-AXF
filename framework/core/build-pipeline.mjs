/**
 * build-pipeline@1 — the pipeline record on a builds@1 build and the three table states (pure, IO-free).
 *
 * Brett, Nov 8 2026 ("You need to start the pipeline over from scratch"): everything he asks for becomes a build in the
 * orchestrator, which assigns the id, splits it into steps (≤ 10 min, checkpoints inside one session; Fable only where needed) and puts it in
 * **Pending**. He moves builds from Pending to the **Queue**. A dispatcher on the VPS watches the connected Claude
 * accounts (which have Fable, how many may run in parallel) and the agent slots; when a slot is free it takes the next
 * Queue build and starts a headless session on an account that can run the next phase's model (**Building**).
 *
 *   status flow:  pending → queued → running (Building) ⇄ fixing → landing → landed  (done-means-merged@1, below; rule 25 retired complete)
 *                 a session that ends with steps left: nextStatusOnExit(). Its phase done (any model, Fable → Opus or
 *                 Opus → Fable with the upgrade policy satisfied) = back to queued, same queue position, the next phase
 *                 starts by itself ('phase-done'). A crash = queued again ('crash') until maxRuns crashes, then pending
 *                 ('crash-limit'). Pending only for a real stop: the crash limit, the next phase is an upgrade Brett has
 *                 not approved while "Fable upgrades need my approval" is on ('upgrade-blocked'), the session needs
 *                 Brett ('needs-brett'), or it stopped mid-phase on purpose: a question, UI Review ('stopped').
 *
 * `pipeline` on a build (kept across orchestrator, Pending and queue writes; only the dispatcher and the queue
 * actions change it):
 *   queuedAt   ISO: when it entered the Queue ('' in Pending)        queuedBy  who asked for it (brett | auto | console | …)
 *   queuedSaid Brett's verbatim words that queued it (queue-ask@1, below; optional: only while queued, absent on
 *              records queued before the rule)
 *   account    the Claude account the current / last run is on       session   its tmux session (axf-<id>--<agent>)
 *   slot       the agent-slots entry id of the current run           model     the model that run started on
 *   phase      the phase name that run was launched for ('' before the dispatcher recorded phases)
 *   launchedAt ISO of the current / last launch                      runs      how many sessions have run it
 *   crashes    sessions that ended with a failed exit (the crash limit counts these, never a clean phase end)
 *   lastRun    { at, exit, outcome, reason, stepsLeft, account, session, phase }
 *              outcome = finished | requeued | returned | failed; reason = one of EXIT_REASONS
 *   split      { at, by, provider, steps, note }                     how its steps were made (claude | rules | hand)
 *   splitRequested  ISO: the console asked for a (re)split; the next tick does it
 *   note       one plain line the Pipeline view shows (why it waits, what happened last)
 *   route      '' (auto: subscriptions, then API only when the overflow rule is on) | 'api' (run on an API-key account,
 *              billed per token, under its caps) | 'subscription' (never an API account). Brett's per-build override.
 *   dispatchedAt  ISO of the orchestrator dispatch that started the current run (its token is in the dispatcher's files)
 *   planned    { model, account, kind, at, why }  the orchestrator's plan, made as soon as the build is split (Brett,
 *              Nov 10 2026: "He'll plan what model, what account"); refreshed while it waits
 *   tried      accounts the final pick tried and that refused this run (launch failed), in order; '' list on a clean pick
 *   pickedAt   ISO of the final account decision (the moment the build's turn came in the Queue)
 *   runEnd     { at, exit, signal, kind, limit, account, session, phase }  how the newest session really ended, written by
 *              deploy/claude-headless.sh (builds-live.mjs run-end) the moment claude exits, before anything else runs:
 *              exit 143 / signal TERM = killed, 1 = failed; kind = phase-done | crash | stopped; limit = usage | auth when
 *              the account stopped it. Evidence for the watchdog (build-watchdog@1); absent until a run ends.
 *   heldAt, heldBy, heldWhy  On hold (Brett, Nov 10 2026: "Make a hold status … leave in queue on hold"): the build stays
 *              in the Queue, keeps its place, and the dispatcher skips it until it is released. '' = not held.
 *   maxParallel  parallel step sessions this build may have at once beyond its own (0 = the planner's default, 3)
 *   budgetUsd, spentUsd  this build's API spend cap and what its API runs have cost so far (0 = no cap / nothing spent);
 *              an API launch that would pass the cap waits, subscriptions are never counted
 *
 * The orchestrator's tabs (Brett, Nov 10 2026: "Tabs: pending, active, incomplete, complete, errors, queue"): tabOf().
 *
 * Step dependencies and claims (Nov 13 2026, build always-fill-every-slot: "when slots are free, run independent steps
 * of running builds in parallel across them"). Two optional fields on a builds@1 step (spec/BUILD-PARALLEL.md):
 *   after   [stepId]  the steps of the same build that must be done (or skipped) before this one may start.
 *                     NO `after` field = implicitly sequential: the step waits for the step before it in the list, so
 *                     every build from before this contract runs exactly as it did. `after: []` = independent: it may
 *                     start as soon as the build runs. Ids name steps of the same build; a step never names itself;
 *                     cycles and unknown ids are refused by the store check (builds-store.mjs).
 *   claim   { runId, slot, account, branch, at, model, expiresAt } | null  the session working the step right now.
 *                     Model-aware: `model` is the step's pinned model the session was launched on (never higher).
 *                     A claim lives CLAIM_TTL_MS from `at` (expiresAt); past it the step is ready again (a session that
 *                     died without releasing). Ticking a step done releases its claim. `branch` is the parallel step's
 *                     worktree branch (<build-branch>--s<n>) or the build branch for a sequential step.
 *   dependsOn [stepId]  the same list under the splitter's and the API's name: accepted on input and stored as `after`
 *                     (normStep folds it; `after` wins when both are present). One field on disk, two spellings in.
 *   parallel  'auto' | 'never'  may the planner run this step in a parallel session? absent = auto: yes, when it has an
 *                     explicit list and no file clash. 'never' = only the build's own session runs it (a step that
 *                     rebases, merges, releases or touches shared state) even when its dependencies are done.
 *   files     [path]  (an existing step field) what the step touches. Two steps that share a file never run at once:
 *                     a step whose files overlap a step with a live claim is held back (fileClashes).
 * Helpers: normAfter / normClaim / normParallel (shape), dependsOn(build, step) (the resolved list, implicit sequential
 * included), claimLive(claim, now), stepBranch(build, step), fileClashes(build, step, { now, against }).
 * Engine (pure, every call returns a new record): readySteps(build, { now, model }) = open steps whose dependencies are
 * settled, that carry no live claim and that touch no file a live-claimed step touches; claimStep(build, stepId, { runId,
 * slot, account, branch, model, now, ttlMs }) takes one (refused: not ready, a file clash, another run's live claim, a
 * model above the pin); releaseStep(build, stepId, { runId, note }) gives it back; expiredClaims(build, now) lists the
 * dead ones.
 * Planner: planFill({ slots, accounts, running, queue, pending, settings }) fills every free slot: parallel-ready steps of
 * running builds, then Queue builds by priority, then Pending builds when auto-queue is on; agent cap, VPS hard limit,
 * memory floor, per-account model limits, the API budget cap and each build's own caps (pipeline.maxParallel,
 * pipeline.budgetUsd / spentUsd) respected; every launch and every wait says why.
 *
 * done-means-merged@1 (Nov 17 2026, spec/DONE-MEANS-MERGED.md; Brett: "We asked you to build it. You should do whatever
 * you have to do to build it, period."): a build is `landed` only once its PR merged to main with CI green on the merge
 * commit; its feature verify passing on top is landed.verifiedAt (rule 25, Dec 7 2026: the finished states are built and
 * landed, `complete` is retired and read as landed). Every step done = `landing` (the auto-lander's), never
 * `built` (legacy: read as landed). A failure (FAILURE_KINDS) puts it in `fixing` with an attempt@1 on `attempts[]`;
 * the ladder (retry-ladder.mjs) decides the next try; `escalated` only when the ladder ran out. Records on builds@1:
 *   attempts[]  attempt@1: n, kind, strategy, fixStrategy, model, account, session, step, head, pr, startedAt, endedAt,
 *               result, log (link), note, source                                   (normAttempt / normAttempts)
 *   failure     the open failure the ladder works on: { kind, at, why, head, step, exit } | null   (normFailure)
 *   landed      the evidence: { pr, sha, mergedAt, ci, ciAt, ciRun, verifiedAt, verifyHow, verifyLog } | null (normLanded)
 *   escalation  { at, kind, attempts, why, head, tried[], bannerId, pushedAt } | null              (normEscalation)
 * guardStatus() says whether a status change is allowed; migrateDone() moves old built / complete records that cannot
 * prove a merge back to landing / fixing.
 *
 * fix-merge-failed (Dec 2 2026, Brett: merge the original right after its fix lands, smoke test, revert on break): the
 * lander merged the build's PR right after its green fix PR, the smoke test on main failed and the merge was reverted.
 * The build then sits in `fix-merge-failed` with `fixMergeFailure` ({ at, mergeSha, revertSha, failed[], fixBuild }) until
 * its Fable fix build lands:
 *   landing (or a Pipeline 2.0 landing status, or landed) → fix-merge-failed → queued (Pipeline 2.0: build-complete)
 * It is not built, landed or complete, sits in no Pending / Queue / Building table (the Errors tab, row status failed)
 * and the dispatcher never takes it as a Queue build. fixMergeMove() is the rule, enforceFixMerge() the store guard.
 */

export const SCHEMA = 'build-pipeline@1';
export const DONE_SCHEMA = 'done-means-merged@1';
/** The pipeline table: what each builds@1 status shows as (fixing is a kind of building: a session may be on it). */
export const TABLE = Object.freeze({ pending: 'pending', queued: 'queued', running: 'building', waiting: 'building', fixing: 'building' });
export const TABLE_STATES = ['pending', 'queued', 'building'];
export const TABLE_LABEL = Object.freeze({ pending: 'Pending', queued: 'Queue', building: 'Building' });
export const OUTCOMES = ['finished', 'requeued', 'returned', 'failed'];
/** Why a run ended the way it did (lastRun.reason): the exit transition's reason code. */
export const EXIT_REASONS = ['all-done', 'phase-done', 'crash', 'crash-limit', 'upgrade-blocked', 'needs-brett', 'stopped'];
/** Where a build may run: auto, only API-key accounts, only subscriptions. */
export const ROUTES = ['', 'api', 'subscription'];
export const SPLIT_PROVIDERS = ['claude', 'rules', 'hand'];
export const DEFAULT_MAX_RUNS = 3;
/** runEnd.kind / runEnd.limit values (the headless wrapper's exit kind; the account stop it detected). */
export const RUN_END_KINDS = ['', 'phase-done', 'crash', 'stopped'];
export const RUN_END_LIMITS = ['', 'usage', 'auth'];
/** The signal an exit code stands for (128 + n), '' for none. */
export function signalOf(exit) { return ({ 129: 'HUP', 130: 'INT', 131: 'QUIT', 134: 'ABRT', 137: 'KILL', 139: 'SEGV', 143: 'TERM' })[exit] ?? ''; }
/** A runEnd record in shape, or null. */
export function normRunEnd(r) {
  if (!r || typeof r !== 'object' || !iso(r.at)) return null;
  const exit = Number.isInteger(r.exit) ? r.exit : (typeof r.exit === 'string' && /^\d{1,3}$/.test(r.exit) ? Number(r.exit) : null);
  return { at: iso(r.at), exit, signal: /^[A-Z]{2,6}$/.test(str(r.signal, 8)) ? str(r.signal, 8) : signalOf(exit), kind: RUN_END_KINDS.includes(r.kind) ? r.kind : '', limit: RUN_END_LIMITS.includes(r.limit) ? r.limit : '', account: accountName(r.account), session: str(r.session, 120), phase: str(r.phase, 80) };
}

/**
 * launch-retry (Nov 17 2026): a run that died at launch (before its first output, E2BIG, a launcher error) is requeued
 * with a backoff by itself, outside the maxRuns cap. { count, lastError, at, retryAt, gaveUp } or null.
 */
export const LAUNCH_RETRY_MAX = 3;
export function normLaunchRetry(r) {
  if (!r || typeof r !== 'object' || !iso(r.at)) return null;
  return { count: Number.isInteger(r.count) && r.count > 0 ? Math.min(r.count, 99) : 0, lastError: str(r.lastError, 300), at: iso(r.at), retryAt: iso(r.retryAt), gaveUp: r.gaveUp === true };
}

/** land-clash bounce: the last time a clash with main sent the build back to the Queue with a merge-main step. */
export function normBounce(r) {
  if (!r || typeof r !== 'object' || !iso(r.at)) return null;
  return { at: iso(r.at), why: str(r.why, 300), head: str(r.head, 64), files: (Array.isArray(r.files) ? r.files : []).map((f) => str(f, 200)).filter(Boolean).slice(0, 20), step: str(r.step, 40), count: Number.isInteger(r.count) && r.count > 0 ? Math.min(r.count, 999) : 1 };
}

// ------------------------------------------------------------------ done-means-merged@1: statuses, kinds, records

/** The statuses this contract adds to builds@1 (builds-store-core STATUSES carries the full list). */
export const DONE_STATUSES = Object.freeze(['fixing', 'landing', 'landed', 'escalated']);
/** Statuses a build may only enter with proof (guardStatus): merged + CI green (landed, built). */
export const PROVEN_STATUSES = Object.freeze(['landed', 'built']);
/** Rule 25 (Dec 7 2026): `complete` is no status any more; a record or a caller that still says it means landed. */
export const RETIRED_COMPLETE = 'complete';
/** What can go wrong on the way to merged and working (spec/DONE-MEANS-MERGED.md → Failure kinds). */
export const FAILURE_KINDS = Object.freeze(['crash', 'ci-red', 'clash', 'push-fail', 'stalled', 'fell-to-pending']);
/** An attempt's kind: a failure kind, or `land` for the auto-lander's merge tries kept in the same log. */
export const ATTEMPT_KINDS = Object.freeze([...FAILURE_KINDS, 'land']);
/** The ladder rungs (retry-ladder.mjs). */
export const STRATEGIES = Object.freeze(['retry', 'merge-main', 'fix', 'fresh-session', 'switch-model', 'switch-account', 'escalate']);
/** How a fix session goes at red CI: the failing checks, regenerate generated files, or redo the step from its text. */
export const FIX_STRATEGIES = Object.freeze(['targeted', 'regenerate', 'redo-step']);
/** auto-lander-attempt@1's results, same meanings (timeout = started past the policy's timeout; skipped never counts). */
export const ATTEMPT_RESULTS = Object.freeze(['started', 'ok', 'failed', 'timeout', 'skipped']);
export const ATTEMPT_FAILURES = Object.freeze(['failed', 'timeout']);
export const ATTEMPT_SOURCES = Object.freeze(['pipeline', 'auto-lander', 'hand']);
/** CI on the merge commit (landed.ci): unknown = a legacy record migrated with mergedAt and no run recorded. */
export const LANDED_CI = Object.freeze(['success', 'failure', 'running', 'none', 'unknown']);
export const VERIFY_HOWS = Object.freeze(['', 'check', 'playwright', 'deploy', 'hand']);
export const ATTEMPTS_MAX = 60;
/** auto-lander-attempt@1 kind → attempt@1 kind. */
export const AUTO_LANDER_KIND = Object.freeze({ clash: 'clash', 'red-ci': 'ci-red', land: 'land' });
export const MODELS = Object.freeze(['Fable', 'Opus']);

const str = (v, max = 400) => (typeof v === 'string' ? v.slice(0, max) : v == null ? '' : String(v).slice(0, max));
const iso = (v) => { const s = str(v, 40).trim(); return s && Number.isFinite(Date.parse(s)) ? s : ''; };
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const oneOf = (list, v, d) => (list.includes(v) ? v : d);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const int = (v, d = 0) => (Number.isInteger(v) && v >= 0 ? v : d);
const prNum = (v) => { const n = Number(String(v ?? '').replace(/^#/, '').replace(/^.*\/pull\//, '')); return Number.isInteger(n) && n > 0 ? n : 0; };
/** A saved Claude account name (deploy/claude-login.mjs), or ''. */
export const accountName = (v) => (NAME_RE.test(str(v, 40)) ? str(v, 40) : '');

/** One attempt@1, every field in shape; bad enums fall to the safe side (a failure counts, a kind is a failure). */
export function normAttempt(a, i = 0) {
  const x = obj(a) ?? {};
  const strategy = oneOf(STRATEGIES, x.strategy, 'retry');
  return {
    n: int(x.n) || i + 1, kind: oneOf(ATTEMPT_KINDS, x.kind, 'crash'), strategy, fixStrategy: strategy === 'fix' ? oneOf(FIX_STRATEGIES, x.fixStrategy, 'targeted') : '',
    model: oneOf(MODELS, x.model, ''), account: str(x.account, 80), session: str(x.session, 120), step: str(x.step, 40), head: str(x.head, 64), pr: prNum(x.pr),
    startedAt: iso(x.startedAt) || iso(x.at), endedAt: iso(x.endedAt), result: oneOf(ATTEMPT_RESULTS, x.result, 'failed'),
    log: str(x.log, 300), note: str(x.note, 600), source: oneOf(ATTEMPT_SOURCES, x.source, 'pipeline'),
  };
}
/** The list: oldest first, n dense across the build, at most ATTEMPTS_MAX kept (the journal keeps every revision). */
export function normAttempts(list) {
  const arr = (Array.isArray(list) ? list : []).filter((a) => obj(a)).slice(-ATTEMPTS_MAX);
  return arr.map((a, i) => ({ ...normAttempt(a, i), n: i + 1 }));
}
/** An auto-lander-attempt@1 folded into the build's log (its per-PR n is replaced on the build by normAttempts). */
export function fromAutoLanderAttempt(a) {
  const x = obj(a) ?? {};
  const kind = AUTO_LANDER_KIND[x.kind] ?? 'land';
  const strategy = kind === 'clash' ? 'merge-main' : kind === 'ci-red' ? 'fix' : 'retry';
  return normAttempt({ n: x.n, kind, strategy, fixStrategy: 'targeted', account: x.account, session: x.session, head: x.head, pr: x.pr, startedAt: x.at, endedAt: x.endedAt, result: x.result, log: '', note: str(x.log, 600), source: 'auto-lander' });
}
/** The open failure, or null. */
export function normFailure(f) {
  const x = obj(f); if (!x || !FAILURE_KINDS.includes(x.kind)) return null;
  return { kind: x.kind, at: iso(x.at), why: str(x.why, 600), head: str(x.head, 64), step: str(x.step, 40), exit: Number.isInteger(x.exit) ? x.exit : null };
}
/** The evidence a build is merged and working, or null when nothing is recorded. */
export function normLanded(l) {
  const x = obj(l); if (!x) return null;
  const out = { pr: prNum(x.pr), sha: str(x.sha, 64), mergedAt: iso(x.mergedAt), ci: oneOf(LANDED_CI, x.ci, 'none'), ciAt: iso(x.ciAt), ciRun: str(x.ciRun, 300), verifiedAt: iso(x.verifiedAt), verifyHow: oneOf(VERIFY_HOWS, x.verifyHow, ''), verifyLog: str(x.verifyLog, 300) };
  return out.pr || out.sha || out.mergedAt || out.ci !== 'none' || out.verifiedAt ? out : null;
}
/** Why a build stopped (auto-lander's escalation record plus the rungs tried), or null. */
export function normEscalation(e) {
  const x = obj(e); if (!x) return null;
  return { at: iso(x.at), kind: oneOf(ATTEMPT_KINDS, x.kind, 'crash'), attempts: int(x.attempts), why: str(x.why, 600), head: str(x.head, 64), tried: (Array.isArray(x.tried) ? x.tried : []).map((t) => str(t, 40)).filter(Boolean).slice(0, 20), bannerId: str(x.bannerId, 120), pushedAt: iso(x.pushedAt) };
}
/** The attempts of one kind that count as failures (failed, timeout). */
// (fix-merge-failed: the status, its record and its moves are below guardStatus)
export const failedAttempts = (attempts, kind = '') => normAttempts(attempts).filter((a) => ATTEMPT_FAILURES.includes(a.result) && (!kind || a.kind === kind));

/**
 * May this build move to `to`? Pure: { ok, why }. Only the proven statuses need proof; a record already at rest in a
 * status is never judged (grandfathered: the store runs this on a change of status only).
 *   landing          every step done or skipped, a branch, and a PR (no PR = a push-fail failure, status fixing)
 *   landed, built    a PR, mergedAt (or landed.mergedAt), landed.sha and landed.ci = success
 *   complete         refused: retired by rule 25 (a finished build is built or landed)
 */
export function guardStatus(b, to) {
  const x = obj(b) ?? {};
  if (x.status === to) return { ok: true, why: '' };
  const L = normLanded(x.landed) ?? {};
  const pr = prNum(x.pr) || L.pr;
  const mergedAt = iso(x.mergedAt) || L.mergedAt;
  if (to === FIX_MERGE_FAILED) { const m = fixMergeMove(x, { ...x, status: to }); return { ok: m.ok, why: m.why }; }
  if (to === 'landing') {
    const left = (Array.isArray(x.steps) ? x.steps : []).filter((s) => !s?.done && !s?.skip).length;
    if (left) return { ok: false, why: `${left} step${left === 1 ? '' : 's'} still open: a build lands when every step is done` };
    if (!str(x.branch) || x.branch === 'main') return { ok: false, why: 'no branch: nothing to land' };
    if (!pr) return { ok: false, why: 'no PR yet: that is a push-fail failure (fixing), not landing' };
    return { ok: true, why: '' };
  }
  if (to === RETIRED_COMPLETE) return { ok: false, why: 'complete is retired (rule 25): a finished build is built or landed; a passed verify is landed.verifiedAt' };
  if (to === 'landed' || to === 'built') {
    if (!pr) return { ok: false, why: `${to} needs a merged PR: there is no PR` };
    if (!mergedAt) return { ok: false, why: `${to} needs the PR merged to main: mergedAt is empty` };
    if (!L.sha) return { ok: false, why: `${to} needs the merge commit (landed.sha)` };
    if (L.ci !== 'success') return { ok: false, why: `${to} needs CI green on the merge commit: landed.ci is ${L.ci || 'none'}` };
    return { ok: true, why: '' };
  }
  return { ok: true, why: '' };
}

// ------------------------------------------------------------------ fix-merge-failed

/** The status of a build whose merge right after its fix PR broke the smoke test on main and was reverted. */
export const FIX_MERGE_FAILED = 'fix-merge-failed';
/** Where a build may enter it from: landing, a Pipeline 2.0 landing status, or landed (the revert took it off main). */
export const FIX_MERGE_FROM = Object.freeze(['landing', 'merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main', 'landed']);
/** Where it goes once its fix build landed: the Queue, or for a Pipeline 2.0 build the status the lander takes builds from. */
export const FIX_MERGE_RETURN = Object.freeze({ legacy: 'queued', 'pipeline-2': 'build-complete' });
/** Statuses of a fix build that count as landed for the way back. */
export const FIX_BUILD_LANDED = Object.freeze(['landed', 'complete', 'built']);
const isFlow2 = (b) => !!b && b.flow === 'pipeline-2';
export const isFixMergeFailed = (b) => !!b && b.status === FIX_MERGE_FAILED;
/** The status this build returns to out of fix-merge-failed. */
export const fixMergeReturn = (b) => (isFlow2(b) ? FIX_MERGE_RETURN['pipeline-2'] : FIX_MERGE_RETURN.legacy);
/**
 * `fixMergeFailure` on a build, in shape, or null: { at, mergeSha (the merge commit that broke main), revertSha (the
 * revert on main), failed [smoke check names], fixBuild (the Fable fix build's id, '' until it is filed) }.
 * Kept on the record after the build moved on: it says why the build landed twice.
 */
export function normFixMergeFailure(f) {
  const x = obj(f); if (!x || !iso(x.at)) return null;
  const failed = [...new Set((Array.isArray(x.failed) ? x.failed : []).map((n) => str(n, 120).trim()).filter(Boolean))].slice(0, 20);
  return { at: iso(x.at), mergeSha: str(x.mergeSha, 64), revertSha: str(x.revertSha, 64), failed, fixBuild: str(x.fixBuild, 80) };
}
/** Has the fix build of this failure landed? `builds` is the store's list (the fix build is looked up by id). */
export function fixBuildLanded(b, builds = []) {
  const id = normFixMergeFailure(b?.fixMergeFailure)?.fixBuild;
  const fix = id ? (Array.isArray(builds) ? builds : []).find((x) => x?.id === id && !x.deleted) : null;
  return !!fix && (FIX_BUILD_LANDED.includes(fix.status) || (fix.status === 'archived' && !!(iso(fix.mergedAt) || normLanded(fix.landed)?.mergedAt)));
}
/**
 * May the build make this move into, inside or out of fix-merge-failed? Pure. → { ok, why, kind, to? }
 *   kind  'none' (the move does not touch the status) · 'enter' · 'stay' · 'return' · 'park' (archived) · 'restore' · 'refused'
 *   in    from FIX_MERGE_FROM only, with a record that names the merge commit and the revert (a record with no
 *         previous copy, e.g. one arriving from another checkout, is taken as it is)
 *   out   to fixMergeReturn(b) once the fix build named in the record landed (`builds`); `queued` asked of a Pipeline
 *         2.0 build means the same and comes back as `to: 'build-complete'`; archived always; anything else needs an
 *         explicit restore
 */
export function fixMergeMove(prev, next, { builds = [], restore = false } = {}) {
  const from = str(prev?.status, 40); const to = str(next?.status, 40);
  if (to === FIX_MERGE_FAILED && from !== FIX_MERGE_FAILED) {
    const rec = normFixMergeFailure(next?.fixMergeFailure);
    if (!rec) return { ok: false, kind: 'refused', why: `${FIX_MERGE_FAILED} needs fixMergeFailure ({ at, mergeSha, revertSha, failed, fixBuild })` };
    if (!prev) return { ok: true, why: '', kind: 'enter' };
    if (!rec.mergeSha || !rec.revertSha) return { ok: false, kind: 'refused', why: `${FIX_MERGE_FAILED} needs the merge commit and its revert on main (fixMergeFailure.mergeSha, fixMergeFailure.revertSha)` };
    if (!FIX_MERGE_FROM.includes(from) && !restore) return { ok: false, kind: 'refused', why: `${FIX_MERGE_FAILED} is entered from landing only (${FIX_MERGE_FROM.join(', ')}): not from ${from || '(none)'}` };
    return { ok: true, why: '', kind: 'enter' };
  }
  if (from !== FIX_MERGE_FAILED) return { ok: true, why: '', kind: 'none' };
  if (to === FIX_MERGE_FAILED) return { ok: true, why: '', kind: 'stay' };
  if (to === 'archived' || next?.deleted === true) return { ok: true, why: '', kind: 'park' };
  if (restore) return { ok: true, why: '', kind: 'restore' };
  const back = fixMergeReturn(prev);
  if (to !== back && !(to === FIX_MERGE_RETURN.legacy && isFlow2(prev))) return { ok: false, kind: 'refused', why: `a ${FIX_MERGE_FAILED} build returns to ${back} once its fix build landed (or is archived): not to ${to || '(none)'}` };
  const fix = normFixMergeFailure(prev?.fixMergeFailure)?.fixBuild || normFixMergeFailure(next?.fixMergeFailure)?.fixBuild || '';
  if (!fix) return { ok: false, kind: 'refused', why: `a ${FIX_MERGE_FAILED} build waits for its fix build: none is recorded yet (fixMergeFailure.fixBuild)` };
  if (!fixBuildLanded({ fixMergeFailure: { ...(normFixMergeFailure(prev?.fixMergeFailure) ?? normFixMergeFailure(next?.fixMergeFailure)), fixBuild: fix } }, builds)) return { ok: false, kind: 'refused', why: `a ${FIX_MERGE_FAILED} build waits for its fix build: ${fix} has not landed` };
  return { ok: true, why: '', kind: 'return', to: back };
}
/**
 * The store guard over one write, pure (builds-store.mjs runs it on every write and on every adopted copy).
 * → { store, refused: [{ id, from, to, why, by }], moved: [{ id, from, to, kind }] }
 * A refused move throws away the whole write for that build (the record stays as it was, plus one note naming the
 * writer). On the way in the merge evidence is dropped (mergedAt, landed, builtAt: the merge is off main again; the
 * record keeps its commit) and the open failure with it. On the way back a Pipeline 2.0 build asked to go to `queued`
 * gets `build-complete`; the record stays as history.
 */
export function enforceFixMerge(before, after, { at = new Date().toISOString(), by = 'store', action = '', restore = false } = {}) {
  const old = new Map((Array.isArray(before?.builds) ? before.builds : []).map((b) => [b?.id, b]));
  const list = Array.isArray(after?.builds) ? after.builds : [];
  const who = `${str(by, 80) || 'store'}${action ? ` (${str(action, 60)})` : ''}`;
  const refused = []; const moved = [];
  const builds = list.map((b) => {
    const prev = old.get(b?.id);
    if (!isFixMergeFailed(b) && !isFixMergeFailed(prev)) return b;
    const m = fixMergeMove(prev, b, { builds: list, restore: restore === true || (Array.isArray(restore) && restore.includes(b.id)) });
    if (!m.ok) {
      refused.push({ id: b.id, from: str(prev?.status, 40), to: str(b.status, 40), why: m.why, by: str(by, 80) || 'store' });
      if (!prev) return { ...b, status: 'pending' }; // a new record never starts here without its record
      const text = `Store: refused ${prev.status} → ${str(b.status, 40) || '(none)'} by ${who}, nothing of the write was kept: ${m.why}.`;
      const notes = Array.isArray(prev.notes) ? prev.notes : [];
      return notes.some((n) => n?.text === text) ? prev : { ...prev, notes: [...notes, { text, at, by: 'store' }] };
    }
    if (m.kind === 'enter' && prev) {
      moved.push({ id: b.id, from: prev.status, to: FIX_MERGE_FAILED, kind: 'enter' });
      const out = { ...b, builtAt: '' };
      for (const k of ['mergedAt', 'landed', 'landedAt', 'failure']) delete out[k];
      return out;
    }
    if (m.kind === 'return') { moved.push({ id: b.id, from: FIX_MERGE_FAILED, to: m.to, kind: 'return' }); return b.status === m.to ? b : { ...b, status: m.to }; }
    return b;
  });
  return { store: refused.length || moved.length ? { ...after, builds } : after, refused, moved };
}

/**
 * done-means-merged@1 migration of one record, pure: { build, change } where change = { from, to, why } or null.
 *   built, no mergedAt, a PR or a branch      → landing
 *   built, no mergedAt, neither               → fixing + failure push-fail
 *   built, mergedAt                           → landed (landed.ci unknown: legacy)
 *   complete, no mergedAt, a PR or a branch   → landing
 *   complete, no mergedAt, neither            → untouched, reported as unprovable
 * Everything else (complete with mergedAt, deleted, archived, open builds) is untouched.
 */
export function migrateDone(b, { at = new Date().toISOString() } = {}) {
  const x = obj(b);
  if (!x || x.deleted || !['built', 'complete'].includes(x.status)) return { build: b, change: null };
  const merged = iso(x.mergedAt) || normLanded(x.landed)?.mergedAt || '';
  const landable = !!(prNum(x.pr) || (str(x.branch) && x.branch !== 'main'));
  const note = (text) => [...(Array.isArray(x.notes) ? x.notes : []), { text, at }];
  if (x.status === 'built' && merged) {
    const landed = { ...(normLanded(x.landed) ?? {}), pr: prNum(x.pr) || normLanded(x.landed)?.pr || 0, mergedAt: merged, ci: normLanded(x.landed)?.ci === 'success' ? 'success' : 'unknown' };
    return { build: { ...x, status: 'landed', mergedAt: merged, landed: normLanded(landed), updatedAt: at, notes: note('done-means-merged@1: was built with a merged PR; now landed (CI on the merge commit not recorded: legacy).') }, change: { from: 'built', to: 'landed', why: 'merged, CI unknown' } };
  }
  if (!merged && landable) {
    const why = x.status === 'built' ? 'every step done, PR not merged: the auto-lander lands it' : 'complete was never proven (no merge recorded): the lander checks and lands it';
    return { build: { ...x, status: 'landing', builtAt: str(x.builtAt), updatedAt: at, notes: note(`done-means-merged@1: was ${x.status} without a merged PR; now landing (${why}).`) }, change: { from: x.status, to: 'landing', why } };
  }
  if (!merged && x.status === 'built') {
    const failure = { kind: 'push-fail', at, why: 'built with no branch and no PR: nothing ever reached GitHub', head: '', step: '', exit: null };
    return { build: { ...x, status: 'fixing', failure, updatedAt: at, notes: note('done-means-merged@1: was built with no branch and no PR; now fixing (push-fail): a session must push and open the PR.') }, change: { from: 'built', to: 'fixing', why: failure.why } };
  }
  if (!merged) return { build: b, change: { from: 'complete', to: 'complete', why: 'unprovable: no PR, no branch, no merge recorded (pre-pipeline record)' } };
  return { build: b, change: null };
}

/** The migration over a whole builds@1 store (pure): { store, report: { at, moved: [{ id, from, to, why }], unprovable: [ids] } }. */
export function migrateDoneStore(store, { at = new Date().toISOString() } = {}) {
  const s = obj(store) ?? { builds: [] };
  const report = { $axf: DONE_SCHEMA, at, moved: [], unprovable: [] };
  const builds = (Array.isArray(s.builds) ? s.builds : []).map((b) => {
    const r = migrateDone(b, { at });
    if (r.change && r.change.from !== r.change.to) report.moved.push({ id: b.id, ...r.change });
    else if (r.change) report.unprovable.push(b.id);
    return r.build;
  });
  return { store: { ...s, builds, meta: { ...(obj(s.meta) ?? {}), doneMeansMerged: { at, moved: report.moved.length, unprovable: report.unprovable.length } } }, report };
}

// ------------------------------------------------------------------ landed-no-downgrade@1
/*
 * A build whose work is on main stays landed (Brett, Nov 28 2026: "landed builds keep flipping back to building"). Once
 * a record is at rest in `landed` or `complete` (LANDED_REST), no write takes it back to an open status: not a stale
 * step-exit record, not a Builds live sync with another copy, not the reconciler. Pure rules; the builds store runs
 * them on every write (builds-store.mjs withStore / adoptStore) and builds-live.mjs on every merge with main.
 *
 *   landedMove(prev, next, { restore })   may the build leave its landed status in this write? Staying in LANDED_REST or
 *                                         being archived is always fine. Two ways back to an open status:
 *                                           restore   an explicit restore (builds-store.mjs restore <id> <rev>)
 *                                           addendum  a new addendum (build-origin@1 `origin.addenda`, said after the
 *                                                     landing or added by this write) that adds at least one open step
 *   enforceLanded(before, after, opts)    the store guard: a refused move throws away the whole write for that build
 *                                         (the record stays as it was, plus one note naming the writer); on a build that
 *                                         stays landed, a step status that moved or a tick that was taken back is a
 *                                         stale step-exit record and is dropped (that step stays as it was, one note).
 *   landedWins(base, other, merged)       the merge rule: when one copy of a build is landed and the merged record is
 *                                         not, the landed copy wins whatever the timestamps say, unless the open copy
 *                                         was reopened on purpose after that landing (restore note, addendum + steps).
 */
export const LANDED_SCHEMA = 'landed-no-downgrade@1';
/** Statuses of a build at rest on main. */
export const LANDED_REST = Object.freeze(['landed', 'complete']);
/** Where a landed build may go without being reopened. */
export const LANDED_KEEPS = Object.freeze([...LANDED_REST, 'archived']);
/** How the note of an explicit restore starts (builds-store.mjs restoreBuild): the marker a merge reads. */
export const RESTORE_NOTE = 'Restored to journal revision';
export const isLanded = (b) => !!b && LANDED_REST.includes(b.status);
const ms = (v) => { const t = Date.parse(str(v, 40)); return Number.isFinite(t) ? t : 0; };
/** When the build landed, as far as the record says (the latest of its status stamp, merge and built times), in ms; 0 = unknown. */
export function landedAtOf(b) {
  const L = obj(b?.landed) ?? {};
  return Math.max(ms(b?.statusAt), ms(b?.landedAt), ms(L.mergedAt), ms(b?.mergedAt), ms(b?.builtAt));
}
const addendaOf = (b) => (Array.isArray(b?.origin?.addenda) ? b.origin.addenda.filter((a) => a && typeof a === 'object') : []);
/** The steps of `next` that `prev` does not have (by uid, else by id) and that are still open. */
export function addedOpenSteps(prev, next) {
  const had = Array.isArray(prev?.steps) ? prev.steps : [];
  const uids = new Set(had.map((s) => s?.uid).filter(Boolean)); const ids = new Set(had.map((s) => s?.id).filter(Boolean));
  return (Array.isArray(next?.steps) ? next.steps : []).filter((s) => s && !s.done && !s.skip && !(s.uid ? uids.has(s.uid) : ids.has(s.id)));
}
/** Does `next` reopen the landed `prev` through a new addendum that adds steps? */
export function addendumReopens(prev, next) {
  if (!addedOpenSteps(prev, next).length) return false;
  const was = addendaOf(prev); const now = addendaOf(next);
  const since = landedAtOf(prev);
  return now.length > was.length || now.some((a) => ms(a.at) > since);
}
/** Was `open` (a copy that is not landed) restored on purpose after `landed` (the other copy) landed? */
export function restoredAfter(open, landed) {
  const since = landedAtOf(landed);
  return (Array.isArray(open?.notes) ? open.notes : []).some((n) => str(n?.text, 80).startsWith(RESTORE_NOTE) && ms(n.at) > since);
}
/** Is `open` in fix-merge-failed with a recorded revert made after `landed` landed? Its work is off main again, so it is no downgrade. */
export function revertedOffMain(open, landed) {
  if (!isFixMergeFailed(open)) return false;
  const rec = normFixMergeFailure(open.fixMergeFailure);
  return !!rec && !!rec.mergeSha && !!rec.revertSha && ms(rec.at) >= ms(obj(landed?.landed)?.mergedAt || landed?.mergedAt);
}
/** May the build leave its landed status in this write? → { ok, why, kind: 'open' | 'rest' | 'restore' | 'addendum' | 'refused' } */
export function landedMove(prev, next, { restore = false } = {}) {
  if (!isLanded(prev)) return { ok: true, why: '', kind: 'open' };
  const to = str(next?.status, 40);
  if (LANDED_KEEPS.includes(to)) return { ok: true, why: '', kind: 'rest' };
  if (restore) return { ok: true, why: '', kind: 'restore' };
  if (addendumReopens(prev, next)) return { ok: true, why: '', kind: 'addendum' };
  if (revertedOffMain(next, prev)) return { ok: true, why: '', kind: 'reverted' }; // fix-merge-failed: its merge was reverted on main
  return { ok: false, kind: 'refused', why: `a ${prev.status} build is never downgraded: ${prev.status} → ${to || '(none)'} takes an explicit restore (builds-store.mjs restore) or a new addendum that adds steps` };
}
/** Step changes a stale step-exit record makes on a landed build: [{ step, from, to }] (a status that moved, a tick taken back). */
export function staleStepChanges(prev, next) {
  const had = Array.isArray(prev?.steps) ? prev.steps : [];
  const byUid = new Map(had.filter((s) => s?.uid).map((s) => [s.uid, s])); const byId = new Map(had.filter((s) => s?.id).map((s) => [s.id, s]));
  const out = [];
  for (const s of Array.isArray(next?.steps) ? next.steps : []) {
    const ps = (s?.uid && byUid.get(s.uid)) || byId.get(s?.id);
    if (!ps) continue;
    const from = str(ps.status, 40); const to = str(s.status, 40);
    if (from && to !== from) out.push({ step: str(s.id, 40), from, to, was: ps });
    else if (ps.done === true && s.done !== true) out.push({ step: str(s.id, 40), from: from || 'done', to: to || 'open', was: ps });
  }
  return out;
}
/**
 * The store guard over one write, pure. → { store, refused: [{ id, from, to, why, by }], dropped: [{ id, step, from, to, by }] }
 *   by, action   the writer (the journal line and the note name it)
 *   restore      true (every build of this write) or [ids]: the explicit restore
 */
export function enforceLanded(before, after, { at = new Date().toISOString(), by = 'store', action = '', restore = false } = {}) {
  const old = new Map((Array.isArray(before?.builds) ? before.builds : []).map((b) => [b?.id, b]));
  const who = `${str(by, 80) || 'store'}${action ? ` (${str(action, 60)})` : ''}`;
  const refused = []; const dropped = [];
  const builds = (Array.isArray(after?.builds) ? after.builds : []).map((b) => {
    const prev = old.get(b?.id);
    if (!isLanded(prev)) return b;
    const m = landedMove(prev, b, { restore: restore === true || (Array.isArray(restore) && restore.includes(b.id)) });
    if (!m.ok) {
      refused.push({ id: b.id, from: prev.status, to: str(b.status, 40), why: m.why, by: str(by, 80) || 'store' });
      // nothing of a stale writer's copy is kept; one note per writer and move says so (never the same note twice)
      const text = `Store: refused ${prev.status} → ${str(b.status, 40) || '(none)'} by ${who}, nothing of the write was kept: a landed build is never downgraded (${LANDED_SCHEMA}).`;
      const notes = Array.isArray(prev.notes) ? prev.notes : [];
      return notes.some((n) => n?.text === text) ? prev : { ...prev, notes: [...notes, { text, at, by: 'store' }] };
    }
    if (m.kind !== 'rest') return b;
    const stale = staleStepChanges(prev, b);
    if (!stale.length) return b;
    const back = new Map(stale.map((x) => [x.step, x.was]));
    for (const x of stale) dropped.push({ id: b.id, step: x.step, from: x.from, to: x.to, by: str(by, 80) || 'store' });
    // one note per writer and step move (the content change that makes the drop a journalled write), never twice
    const have = new Set((Array.isArray(b.notes) ? b.notes : []).map((n) => n?.text));
    const notes = stale.map((x) => `Store: dropped a stale step-exit by ${who} (${x.step} ${x.from} → ${x.to || '(none)'}): the build is ${b.status} (${LANDED_SCHEMA}).`).filter((t, i, l) => !have.has(t) && l.indexOf(t) === i);
    return { ...b, notes: [...(Array.isArray(b.notes) ? b.notes : []), ...notes.map((text) => ({ text, at, by: 'store' }))], steps: b.steps.map((s) => (back.has(s?.id) ? JSON.parse(JSON.stringify(back.get(s.id))) : s)) };
  });
  return { store: refused.length || dropped.length ? { ...after, builds } : after, refused, dropped };
}
const landingOf = (b) => JSON.stringify([str(b?.status, 40), prNum(b?.pr), str(b?.mergedAt, 40), normLanded(b?.landed)]);
const sameLanding = (p, q) => landingOf(p) === landingOf(q);
/**
 * The merge rule, pure: `merged` is what a newer-wins merge of the copies `base` and `other` gave for each build. Where
 * one copy is landed and the merged record is an open status again, or is landed without the evidence it landed with
 * (the PR, the merge time, the merge commit: a newer open copy carries none), the landed copy wins regardless of
 * timestamps (its updatedAt and rev are raised to the newest of the two, so every later newer-wins merge agrees; the
 * other copy's notes are kept). An archived or deleted result, an explicit restore and an addendum that added steps are left as merged.
 * → { store, kept: [ids put back to their landed copy] }
 */
export function landedWins(base, other, merged) {
  const a = new Map((Array.isArray(base?.builds) ? base.builds : []).map((b) => [b?.id, b]));
  const o = new Map((Array.isArray(other?.builds) ? other.builds : []).map((b) => [b?.id, b]));
  const kept = [];
  const builds = (Array.isArray(merged?.builds) ? merged.builds : []).map((m) => {
    if (!m || m.status === 'archived' || m.deleted) return m;
    const x = a.get(m.id); const y = o.get(m.id);
    if (!x || !y || isLanded(x) === isLanded(y)) return m;   // one copy only, both landed or both open: newer wins as it did
    const [won, open] = isLanded(x) ? [x, y] : [y, x];
    // still landed, with the evidence it landed with (the PR, the merge time, the merge commit): nothing to put back
    if (isLanded(m) && sameLanding(m, won)) return m;
    if (!isLanded(m) && (restoredAfter(open, won) || addendumReopens(won, open) || revertedOffMain(open, won))) return m;
    const out = JSON.parse(JSON.stringify(won));
    if (open) {
      if (str(open.updatedAt, 40) > str(out.updatedAt, 40)) { out.updatedAt = open.updatedAt; out.rev = Math.max(int(out.rev), int(open.rev)) + 1; }
      else out.rev = Math.max(int(out.rev), int(open.rev));
      const seen = new Set((Array.isArray(out.notes) ? out.notes : []).map((n) => `${n?.at}|${n?.text}`));
      for (const n of Array.isArray(open.notes) ? open.notes : []) if (n && !seen.has(`${n.at}|${n.text}`)) { (out.notes ??= []).push(JSON.parse(JSON.stringify(n))); seen.add(`${n.at}|${n.text}`); }
      for (const k of ['pipelineView']) delete out[k];
    }
    kept.push(m.id);
    return out;
  });
  return { store: kept.length ? { ...merged, builds } : merged, kept };
}

export function emptyPipeline() {
  return { queuedAt: '', queuedBy: '', account: '', session: '', slot: '', model: '', phase: '', launchedAt: '', runs: 0, crashes: 0, lastRun: null, split: null, splitRequested: '', note: '', route: '', dispatchedAt: '', planned: null, tried: [], pickedAt: '', heldAt: '', heldBy: '', heldWhy: '', maxParallel: 0, budgetUsd: 0, spentUsd: 0 };
}
const usd = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0; };

/** The record, every field in shape; null for nothing (a build the pipeline never touched carries none). */
export function normPipeline(p) {
  if (!p || typeof p !== 'object') return null;
  const lr = p.lastRun && typeof p.lastRun === 'object' ? p.lastRun : null;
  const sp = p.split && typeof p.split === 'object' ? p.split : null;
  const pl = p.planned && typeof p.planned === 'object' ? p.planned : null;
  const out = {
    queuedAt: iso(p.queuedAt), queuedBy: str(p.queuedBy, 80),
    ...(iso(p.queuedAt) && str(p.queuedSaid, MAX_QUEUED_SAID).trim() ? { queuedSaid: str(p.queuedSaid, MAX_QUEUED_SAID).trim() } : {}), // optional: Brett's words that queued it; gone with queuedAt
    account: accountName(p.account), session: str(p.session, 120), slot: str(p.slot, 60), model: str(p.model, 20), phase: str(p.phase, 80),
    launchedAt: iso(p.launchedAt), runs: Number.isInteger(p.runs) && p.runs > 0 ? p.runs : 0, crashes: Number.isInteger(p.crashes) && p.crashes > 0 ? p.crashes : 0,
    lastRun: lr ? { at: iso(lr.at), exit: Number.isInteger(lr.exit) ? lr.exit : null, outcome: OUTCOMES.includes(lr.outcome) ? lr.outcome : 'finished', reason: EXIT_REASONS.includes(lr.reason) ? lr.reason : '', stepsLeft: Number.isInteger(lr.stepsLeft) ? lr.stepsLeft : 0, account: accountName(lr.account), session: str(lr.session, 120), phase: str(lr.phase, 80) } : null,
    split: sp ? { at: iso(sp.at), by: str(sp.by, 80), provider: SPLIT_PROVIDERS.includes(sp.provider) ? sp.provider : 'hand', steps: Number.isInteger(sp.steps) ? sp.steps : 0, note: str(sp.note, 400) } : null,
    splitRequested: iso(p.splitRequested), note: str(p.note, 400),
    route: ROUTES.includes(p.route) ? p.route : '', dispatchedAt: iso(p.dispatchedAt),
    planned: pl ? { model: str(pl.model, 20), account: accountName(pl.account), kind: pl.kind === 'api' ? 'api' : pl.kind === 'subscription' ? 'subscription' : '', at: iso(pl.at), why: str(pl.why, 300) } : null,
    tried: (Array.isArray(p.tried) ? p.tried : []).map(accountName).filter(Boolean).slice(0, 12), pickedAt: iso(p.pickedAt),
    heldAt: iso(p.heldAt), heldBy: iso(p.heldAt) ? str(p.heldBy, 80) : '', heldWhy: iso(p.heldAt) ? str(p.heldWhy, 300) : '',
    maxParallel: Number.isInteger(p.maxParallel) && p.maxParallel > 0 ? Math.min(p.maxParallel, 12) : 0, budgetUsd: usd(p.budgetUsd), spentUsd: usd(p.spentUsd),
    ...(normRunEnd(p.runEnd) ? { runEnd: normRunEnd(p.runEnd) } : {}), // optional: absent until a run ends (old records unchanged)
    ...(normLaunchRetry(p.launchRetry) ? { launchRetry: normLaunchRetry(p.launchRetry) } : {}), // optional: only after a launch crash
    ...(normBounce(p.bounce) ? { bounce: normBounce(p.bounce) } : {}), // optional: only after a land-clash bounce
  };
  const empty = emptyPipeline();
  return JSON.stringify(out) === JSON.stringify(empty) ? null : out;
}

/*
 * queue-ask@1: the queue action records who asked (rules 60 and 73; Brett, Dec 7 2026, the Tighten Up Watchdog review:
 * nothing is a build in the Queue until he says so). Moving a build from Pending to the Queue takes an ask
 *
 *   { by, said, at }    by = who asked, said = Brett's verbatim words, at = when he said it (ISO; default now)
 *
 * and stores it on the pipeline record as queuedBy, queuedSaid and queuedAt. queueAsk() is the one rule; the callers
 * (the orchestrator's queue action, the dispatcher's auto-queue) write its patch or surface its reason. Machine
 * requeues of a build already past the Queue (phase-done, crash, parallel steps finished) are not a queue action:
 * they keep the ask the build was queued with.
 *
 *   who asks (actorKind of `by`)        what it takes
 *   brett | console                     Brett's words (`said`)
 *   auto                                the Launch builds without asking switch: only a build Brett ordered
 *                                       (brettOrdered: origin.said present, verbatim, not filed by the watchdog or the
 *                                       lander); his order is the words stored
 *   watchdog | lander | session         Brett's words, and never on a build they filed themselves: a build filed by
 *                                       the watchdog, the lander or a session with no order from Brett never queues
 *                                       itself. Brett queues it (by = brett, or the console).
 *
 * Refusals carry a code (QUEUE_REFUSALS) and a reason in plain words. Records queued before the rule carry no
 * queuedSaid and are left as they are.
 */
export const QUEUE_ASK = 'queue-ask@1';
export const MAX_QUEUED_SAID = 8000;
export const ACTOR_KINDS = ['brett', 'console', 'auto', 'watchdog', 'lander', 'session'];
/** The actors that never queue a build they filed themselves. */
export const NEVER_SELF_QUEUE = Object.freeze(['watchdog', 'lander', 'session']);
/** The name the Launch builds without asking switch queues under. */
export const AUTO_QUEUE_BY = 'auto (Launch builds without asking)';
export const QUEUE_REFUSALS = ['not-pending', 'no-asker', 'no-words', 'self-queue', 'not-ordered'];
const ACTOR_LABEL = Object.freeze({ brett: 'Brett', console: 'the console', auto: 'the Launch builds without asking switch', watchdog: 'the watchdog', lander: 'the lander', session: 'a session' });

/**
 * What kind of actor a name is: '' for no name; brett; the watchdog and the lander by name (auto-lander is the
 * lander); auto for the switch; console for the console's own button; every other name (a session id, an agent, the
 * dispatcher, cli, headless) is a session.
 */
export function actorKind(who) {
  const s = str(who, 200).trim().toLowerCase();
  if (!s) return '';
  if (/^brett\b/.test(s)) return 'brett';
  if (s.includes('watchdog')) return 'watchdog';
  if (s.includes('lander')) return 'lander';
  if (/^auto\b/.test(s)) return 'auto';
  if (/^console\b/.test(s)) return 'console';
  return 'session';
}
/** Who filed a build: `filedBy` when the record carries it, else build-origin@1 `origin.by`. → { who, kind } ('' = unknown). */
export function filedBy(b) {
  const who = str(b?.filedBy, 120).trim() || str(b?.origin?.by, 120).trim();
  return { who, kind: actorKind(who) };
}
/**
 * Brett ordered this build: its origin carries his words, verbatim (not backfilled from older text), and it was not
 * filed by the watchdog or the lander (their builds quote a standing rule, not an order for this build).
 */
export function brettOrdered(b) {
  const o = b?.origin;
  if (!o || typeof o !== 'object' || !str(o.said).trim() || o.verbatim === false) return false;
  const k = filedBy(b).kind;
  return k !== 'watchdog' && k !== 'lander';
}
/** May the Launch builds without asking switch queue this build? → { ok, why }. */
export function autoQueueable(b) {
  const r = queueAsk(b, { by: AUTO_QUEUE_BY });
  return { ok: r.ok, why: r.why };
}
/**
 * The queue action's rule. → { ok, code, why, kind, patch, note }:
 *   ok     the build may enter the Queue; `patch` = { queuedAt, queuedBy, queuedSaid } for its pipeline record and
 *          `note` the line for its history
 *   !ok    `code` (one of QUEUE_REFUSALS) and `why` in plain words; no patch
 */
export function queueAsk(b, ask = {}, { now = Date.now() } = {}) {
  const id = str(b?.id, 200) || 'the build';
  const by = str(ask?.by, 80).trim();
  const kind = actorKind(by);
  const no = (code, why) => ({ ok: false, code, why, kind, patch: null, note: '' });
  if (!canQueue(b)) return no('not-pending', `${id} is ${b ? `${b.deleted ? 'deleted' : str(b.status) || 'without a status'}${b.hidden ? ' (hidden)' : ''}` : 'not a build'}: only a Pending build can be queued`);
  if (!by) return no('no-asker', `${id} is not queued: the queue action records who asked (queuedBy)`);
  const filer = filedBy(b);
  const ordered = brettOrdered(b);
  let said = str(ask?.said, MAX_QUEUED_SAID).trim();
  if (kind === 'auto') {
    if (!ordered) return no('not-ordered', `${id} is not queued by itself: Launch builds without asking only queues builds Brett ordered, and this one ${NEVER_SELF_QUEUE.includes(filer.kind) && str(b?.origin?.said).trim() && b.origin.verbatim !== false ? `was filed by ${ACTOR_LABEL[filer.kind]}` : 'carries no verbatim words from him'}`);
    said = str(b.origin.said, MAX_QUEUED_SAID).trim();
  } else {
    if (NEVER_SELF_QUEUE.includes(kind) && NEVER_SELF_QUEUE.includes(filer.kind) && !ordered) return no('self-queue', `${id} was filed by ${ACTOR_LABEL[filer.kind]} (${filer.who}) with no order from Brett: a build filed by the watchdog, the lander or a session never queues itself. Brett queues it.`);
    if (!said) return no('no-words', `${id} is not queued: the queue action records Brett's verbatim words (queuedSaid)`);
  }
  const queuedAt = iso(ask?.at) || nowIso(now);
  return { ok: true, code: '', why: '', kind, patch: { queuedAt, queuedBy: by, queuedSaid: said }, note: `Queued by ${by}: "${said.length > 200 ? `${said.slice(0, 199)}…` : said}"` };
}

/** Which table a build sits in ('' for builds the table does not show: built, complete, failed, blocked, archived). */
export const tableOf = (b) => TABLE[b?.status] ?? '';

/*
 * build-item@1: the one table (framework/cli/build-items.mjs, Postgres table `build_items`). A plan and a build are the
 * same row, moved along by its status. The row status is worked out from the record on every write (never set by hand),
 * so it cannot drift from the build it summarises:
 *
 *   plan → pending → queued → building → built → landed        (STORE_FLOW)        failed · archived   (STORE_SIDE)
 *
 *   plan      a row with no build yet (a Plan Studio plan)       pending   filed, split or waiting to be queued
 *   queued    in the Queue                                       building  a session, the lander or CI is on it
 *   built     every step done, not merged                        landed    merged (`landed`, or `complete` after it)
 *   failed    failed, escalated or fix-merge-failed                archived  retired
 */
export const STORE_FLOW = Object.freeze(['plan', 'pending', 'queued', 'building', 'built', 'landed']);
export const STORE_SIDE = Object.freeze(['failed', 'archived']);
export const STORE_STATUSES = Object.freeze([...STORE_FLOW, ...STORE_SIDE]);
const STORE_OF = Object.freeze({
  pending: 'pending', split: 'pending', blocked: 'pending', queued: 'queued',
  running: 'building', waiting: 'building', fixing: 'building', landing: 'building', splitting: 'building', 'pulling-main': 'building',
  'assigning-models': 'building', ready: 'building', sending: 'building', building: 'building', 'build-complete': 'building',
  'merging-pr': 'building', 'pr-pulling-main': 'building', 'running-ci': 'building', 'merging-main': 'building',
  built: 'built', landed: 'landed', complete: 'landed', failed: 'failed', escalated: 'failed', archived: 'archived',
  'fix-merge-failed': 'failed', // its merge was reverted on main: never built or landed, never a Pending / Queue / Building row
});
/** The row status of a builds@1 record (null / no record = a plan). A status this table does not know reads `pending`. */
export const storeStatusOf = (b) => (b && typeof b === 'object' ? STORE_OF[b.status] ?? 'pending' : 'plan');
/** May a row move from one row status to another? Forward along STORE_FLOW, or to / from a side status. */
export function storeMoveOk(from, to) {
  if (!STORE_STATUSES.includes(from) || !STORE_STATUSES.includes(to)) return false;
  if (STORE_SIDE.includes(from) || STORE_SIDE.includes(to)) return true;
  return STORE_FLOW.indexOf(to) >= STORE_FLOW.indexOf(from);
}
/** Status-driven projections of the one table: the rows (or builds) the Pending, Queue and Building lists show. */
export const STORE_PROJECTIONS = Object.freeze({ pending: 'pending', queue: 'queued', building: 'building' });
export function storeProjection(items, name) {
  const want = STORE_PROJECTIONS[name] ?? name;
  return (items ?? []).filter((x) => x && x.deleted !== true && (x.$axf === 'build-item@1' ? x.status : storeStatusOf(x)) === want);
}

/** The orchestrator's tabs, in screen order. */
export const TABS = ['pending', 'queue', 'active', 'incomplete', 'complete', 'errors', 'archive', 'deleted'];
export const TAB_LABEL = Object.freeze({ pending: 'Pending', queue: 'Queue', active: 'Active', incomplete: 'Incomplete', complete: 'Built', errors: 'Errors', archive: 'Archive', deleted: 'Deleted' });

/**
 * Which tab a build shows in ('' = none: archived, deleted or hidden).
 *   pending     filed, not started yet (no step done, never run)       queue       queued, waiting for its turn
 *   active      running or waiting on an approval                       incomplete  started, then stopped with steps left (back in Pending), or blocked
 *   complete    built, its PR not merged yet                          errors      failed, its last launch failed, back in
 *                                                                                 Pending on the crash limit, or
 *                                                                                 fix-merge-failed (merge reverted)
 *   archive     complete (merged) or archived: every finished and retired build (Brett, Nov 10 2026: "All completed
 *               builds go to the archive")
 *   deleted     soft-deleted: kept in the store forever, restorable ("A deleted tab where all deleted builds stay saved forever")
 * A queued build On hold stays in the Queue tab (isHeld()).
 */
export function tabOf(b) {
  if (!b) return '';
  if (b.deleted) return 'deleted';
  if (b.hidden) return '';
  if (b.status === 'archived' || b.status === 'complete' || b.status === 'landed') return 'archive';
  if (b.status === 'rejected') return 'errors'; // build-id@1: refused at intake, parked with its reason; never Pending again without a person
  const p = b.pipeline ?? {};
  if (b.status === 'failed' || b.status === 'escalated' || b.status === FIX_MERGE_FAILED || /^launch failed/.test(str(p.note, 40))) return 'errors';
  if (b.status === 'pending' && p.lastRun?.outcome === 'failed') return 'errors'; // the crash limit sent it back to Pending
  if (b.status === 'running' || b.status === 'waiting' || b.status === 'fixing') return 'active';
  if (b.status === 'queued') return 'queue';
  if (b.status === 'built' || b.status === 'landing') return 'complete'; // every step done, not merged yet: the lander's (done-means-merged@1)
  if (b.status === 'blocked') return 'incomplete';
  const started = (b.steps ?? []).some((s) => s.done) || (Number(p.runs) || 0) > 0 || !!p.lastRun;
  return started ? 'incomplete' : 'pending';
}

/** A build may be queued: it is in Pending and not finished. */
export const canQueue = (b) => !!b && b.status === 'pending' && !b.deleted && !b.hidden;
/** A build may leave the Queue for Pending: queued and not launched yet. */
export const canUnqueue = (b) => !!b && b.status === 'queued' && !b.deleted;
/** On hold: queued, kept in the Queue, skipped by the dispatcher until released. */
export const isHeld = (b) => !!b && b.status === 'queued' && !!b.pipeline?.heldAt;
/** A build may be put on hold: queued (not launched) and not held already. */
export const canHold = (b) => !!b && b.status === 'queued' && !b.deleted && !isHeld(b);
/** A build with a live session (running, waiting on an approval, or a fix attempt on it) is never archived or deleted underneath it. */
export const isLive = (b) => !!b && (b.status === 'running' || b.status === 'waiting' || b.status === 'fixing');
/** A build may move to the Archive: not live, not deleted, not archived already. */
export const canArchive = (b) => !!b && !b.deleted && !isLive(b) && b.status !== 'archived';
/** A build may be (soft-)deleted: not live, not deleted already. Deleting never drops the record. */
export const canDelete = (b) => !!b && !b.deleted && !isLive(b);
/** The status an archived build comes back with: landed / landing when every step is done (done-means-merged@1), else pending. */
export function unarchivedStatus(b) {
  const left = openSteps(b).length;
  if (!left && (b?.steps ?? []).length) return str(b?.mergedAt) ? 'landed' : 'landing';
  return 'pending';
}
/** The actions the Build orchestrator offers on a build (Queue: back to Pending, hold / release, archive, delete). */
export const BUILD_ACTIONS = ['unqueue', 'hold', 'release', 'archive', 'unarchive', 'delete', 'restore'];
export function actionsFor(b) {
  if (!b) return [];
  if (b.deleted) return ['restore'];
  const out = [];
  if (canUnqueue(b)) out.push('unqueue');
  if (canHold(b)) out.push('hold');
  if (isHeld(b)) out.push('release');
  if (canArchive(b)) out.push('archive');
  if (b.status === 'archived') out.push('unarchive');
  if (canDelete(b)) out.push('delete');
  return out;
}

/** Builds of the Queue in start order: priority first (P0 before P3), then the moment they were queued. */
export function queueOrder(builds, priorityOf = () => 'P2') {
  const rank = (p) => { const n = parseInt(String(p).replace(/^P/, ''), 10); return Number.isInteger(n) ? n : 2; };
  return [...builds].filter((b) => b.status === 'queued').sort((a, b) => rank(priorityOf(a)) - rank(priorityOf(b)) || str(a.pipeline?.queuedAt).localeCompare(str(b.pipeline?.queuedAt)) || str(a.createdAt).localeCompare(str(b.createdAt)));
}

// ------------------------------------------------------------------ step dependencies and claims (Nov 13 2026)

/** A claim lives this long unless released (steps are ≤ 10 min; the rest is the merge back and session start-up). */
export const CLAIM_TTL_MS = 45 * 60e3;
export const CLAIM_MODELS = ['Fable', 'Opus'];
const AFTER_MAX = 20;

/**
 * The `after` list in shape, or undefined when the step carries none. Absent and empty differ on purpose: absent =
 * implicitly sequential (old builds), [] = independent. `self` is never kept; with `ids` (the build's step ids) unknown
 * ids are dropped (the store check names them first).
 */
export function normAfter(v, { self = '', ids = null } = {}) {
  if (!Array.isArray(v)) return undefined;
  const seen = new Set();
  return v.map((x) => str(x, 40).trim()).filter((id) => id && id !== self && !seen.has(id) && (seen.add(id), true) && (!ids || ids.includes(id))).slice(0, AFTER_MAX);
}

/** The claim record in shape, or null for nothing (a claim without runId is none). `model` defaults to the step's. */
export function normClaim(c, { model = '' } = {}) {
  if (!c || typeof c !== 'object' || !str(c.runId, 80).trim()) return null;
  const at = iso(c.at);
  return {
    runId: str(c.runId, 80).trim(), slot: str(c.slot, 60), account: accountName(c.account), branch: str(c.branch, 200), at,
    model: CLAIM_MODELS.includes(c.model) ? c.model : CLAIM_MODELS.includes(model) ? model : '',
    expiresAt: iso(c.expiresAt) || (at ? new Date(Date.parse(at) + CLAIM_TTL_MS).toISOString() : ''),
  };
}

/** Is this claim alive at `now`? A claim without a time is dead; one past expiresAt is dead. */
export function claimLive(c, now = Date.now()) {
  if (!c?.runId) return false;
  const t = Date.parse(c.expiresAt || '');
  return Number.isFinite(t) && t > (typeof now === 'number' ? now : Date.parse(now));
}

/** The explicit dependency list a step carries (`after`, or its input alias `dependsOn`), or undefined for none. */
export const explicitAfter = (step) => (Array.isArray(step?.after) ? step.after : Array.isArray(step?.dependsOn) ? step.dependsOn : undefined);
/** A step with an explicit list is a parallel candidate; one without is sequential (the build's own session). */
export const isParallelStep = (step) => explicitAfter(step) !== undefined && normParallel(step?.parallel) !== 'never';

export const PARALLEL_MODES = ['auto', 'never'];
/** `parallel` in shape: 'never' when set so, else undefined (absent = auto; the field is stored only when it says something). */
export const normParallel = (v) => (v === 'never' ? 'never' : undefined);

/** The step ids `step` really waits on: its explicit list, or the previous step in the build when it has none. */
export function dependsOn(b, step) {
  const steps = b?.steps ?? [];
  const ex = explicitAfter(step);
  if (ex) return ex.filter((id) => id !== step.id && steps.some((s) => s.id === id));
  const i = steps.findIndex((s) => s === step || (step?.uid && s.uid === step.uid) || s.id === step?.id);
  return i > 0 ? [steps[i - 1].id] : [];
}

/** The files a step touches, in shape (its `files` list; '' entries dropped). */
export const stepFiles = (step) => (Array.isArray(step?.files) ? step.files.map((f) => str(f, 300).trim()).filter(Boolean) : []);

/**
 * Steps `step` may not run beside: open steps of the same build that touch one of its files and are running now
 * (a live claim at `now`), or any step in `against` (the planner passes the step the build's own session is on, and
 * steps of other builds). [{ step: id, files: [shared…] }]; [] = no clash. A step with no files never clashes.
 */
export function fileClashes(b, step, { now = Date.now(), against = null } = {}) {
  const mine = new Set(stepFiles(step));
  if (!mine.size) return [];
  const others = against ? list(against) : (b?.steps ?? []).filter((s) => s !== step && s.id !== step?.id && !settled(s) && claimLive(s.claim, now));
  return others.map((s) => ({ step: s.id, files: stepFiles(s).filter((f) => mine.has(f)) })).filter((c) => c.files.length);
}
const clashLine = (c) => `files clash with ${c.map((x) => `${x.step} (${x.files.join(', ')})`).join('; ')}`;

/** The branch a step is worked on: the build branch for a sequential step, `<build-branch>--<stepId>` for a parallel one. */
export function stepBranch(b, step, { parallel = false } = {}) {
  const base = str(b?.branch, 200) || `claude/${str(b?.id, 80)}`;
  return parallel ? `${base}--${str(step?.id, 40)}` : base;
}

/** Model rank for the "never higher than pinned" rule: Fable above Opus. */
const MODEL_RANK = Object.freeze({ Opus: 1, Fable: 2 });
const settled = (s) => !!s && (s.done === true || s.skip === true);
const stepOf = (b, stepId) => (b?.steps ?? []).find((s) => s.id === stepId || (stepId && s.uid === stepId)) ?? null;
const nowIso = (now) => (typeof now === 'number' ? new Date(now) : now ? new Date(now) : new Date()).toISOString();
const nowMs = (now) => (typeof now === 'number' ? now : now ? Date.parse(now) : Date.now());

/**
 * The steps a session may start now: open (not done, not skipped), every step they depend on settled (done or skipped;
 * dependsOn() resolves the implicit "previous step" of steps without `after`), no live claim at `now`, and no file in
 * common with a step that is running (live claim) right now (`files: false` skips that rule). `model` narrows to steps
 * pinned to that model. In list order, so the first ready step is the one the sequential rule picks.
 */
export function readySteps(b, { now = Date.now(), model = '', files = true } = {}) {
  const steps = b?.steps ?? [];
  return steps.filter((s) => !settled(s) && (!model || s.model === model) && !claimLive(s.claim, now)
    && dependsOn(b, s).every((id) => settled(steps.find((x) => x.id === id)))
    && (!files || !fileClashes(b, s, { now }).length));
}

/** Steps whose claim has run out at `now` (a session that died without releasing): [{ step, claim }]. */
export const expiredClaims = (b, now = Date.now()) => (b?.steps ?? []).filter((s) => s.claim?.runId && !settled(s) && !claimLive(s.claim, now)).map((s) => ({ step: s, claim: s.claim }));

/**
 * Take a step for a session. Pure: returns { ok, build, claim, step } with a new build record, or { ok: false, why }.
 * Refused when the step is missing, settled, not ready (a dependency open), held by another live claim (the same
 * runId renews its own), or when `model` ranks above the step's pinned model (never launch a step higher than it is
 * pinned: raise the step first). A lower model is a downgrade and allowed; the claim records the model it runs on.
 */
export function claimStep(b, stepId, { runId, slot = '', account = '', branch = '', model = '', now = Date.now(), ttlMs = CLAIM_TTL_MS } = {}) {
  const s = stepOf(b, stepId);
  if (!s) return { ok: false, why: `no step ${stepId}` };
  if (!str(runId, 80).trim()) return { ok: false, why: 'a claim needs a runId' };
  if (settled(s)) return { ok: false, why: `${s.id} is ${s.done ? 'done' : 'skipped'}` };
  const open = dependsOn(b, s).filter((id) => !settled((b.steps ?? []).find((x) => x.id === id)));
  if (open.length) return { ok: false, why: `${s.id} waits on ${open.join(', ')}` };
  if (claimLive(s.claim, now) && s.claim.runId !== str(runId, 80).trim()) return { ok: false, why: `${s.id} is claimed by run ${s.claim.runId}${s.claim.account ? ` on ${s.claim.account}` : ''} until ${s.claim.expiresAt}` };
  const clash = fileClashes(b, s, { now }).filter((c) => stepOf(b, c.step)?.claim?.runId !== str(runId, 80).trim());
  if (clash.length) return { ok: false, why: `${s.id} ${clashLine(clash)}` };
  const m = CLAIM_MODELS.includes(model) ? model : s.model;
  if ((MODEL_RANK[m] ?? 0) > (MODEL_RANK[s.model] ?? 0)) return { ok: false, why: `${s.id} is pinned to ${s.model}: never launched on ${m} (raise the step first)` };
  const at = nowIso(now);
  const claim = normClaim({ runId, slot, account, branch: branch || stepBranch(b, s, { parallel: isParallelStep(s) }), at, model: m, expiresAt: new Date(nowMs(now) + Math.max(60e3, Number(ttlMs) || CLAIM_TTL_MS)).toISOString() }, { model: s.model });
  const build = { ...b, steps: b.steps.map((x) => (x === s ? { ...x, claim, updatedAt: at } : x)), updatedAt: at };
  return { ok: true, build, claim, step: build.steps.find((x) => x.id === s.id) };
}

/**
 * Give a step back (a session ended, a merge conflict, a crash). Pure: { ok, build, released } or { ok: false, why }.
 * With `runId`, only that run's claim is released (another session's claim is left alone); without it, any claim.
 * `note` is appended to the step's note (e.g. "merge conflict: sequential retry").
 */
export function releaseStep(b, stepId, { runId = '', now = Date.now(), note = '' } = {}) {
  const s = stepOf(b, stepId);
  if (!s) return { ok: false, why: `no step ${stepId}` };
  if (!s.claim?.runId) return { ok: true, build: b, released: null };
  if (runId && s.claim.runId !== str(runId, 80).trim()) return { ok: false, why: `${s.id} is claimed by run ${s.claim.runId}, not ${runId}` };
  const at = nowIso(now);
  const next = { ...s, updatedAt: at, ...(note ? { note: `${s.note ? `${s.note}\n` : ''}${str(note, 400)}`.slice(0, 1000) } : {}) };
  delete next.claim;
  return { ok: true, build: { ...b, steps: b.steps.map((x) => (x === s ? next : x)), updatedAt: at }, released: s.claim };
}

// ------------------------------------------------------------------ fill every slot (Nov 13 2026)

export const FILL_DEFAULTS = Object.freeze({
  /** Parallel step sessions one running build may have at once (its main session not counted). */
  maxParallelPerBuild: 3,
  /** Launches one planning round may make, whatever the slots say (a runaway guard). */
  maxLaunchesPerRound: 12,
  /** Split Pending builds that clash with nothing running are queued and launched by the planner (the Claude setting builds.autoQueuePending). */
  autoQueuePending: false,
  /** Optional budget for API launches this round: { capUsd, spentUsd, perLaunchUsd }; null = no cap here (the account's own caps still hold). */
  budget: null,
});
export const FILL_KINDS = ['step', 'build', 'pending'];
// API overflow (subscriptions first, then API accounts when every subscription account is full or out) is the
// pipeline's setting, not the planner's: its one default lives with its owner (the orchestrator's pipeline settings) and
// the caller passes it in. A caller that passes none gets it on, as the owner ships it.
const normFill = (s) => ({ ...FILL_DEFAULTS, ...(s && typeof s === 'object' ? s : {}), apiOverflow: s?.apiOverflow !== false, budget: s?.budget && typeof s.budget === 'object' ? s.budget : null });
const list = (v) => (Array.isArray(v) ? v : []);
const prioRank = (p) => { const n = parseInt(String(p ?? '').replace(/^P/, ''), 10); return Number.isInteger(n) ? n : 2; };

/**
 * The account that takes one launch on `model`, or null. Accounts are the pipeline's views ({ name, kind, usable, free,
 * running, fable, order, api: { usable } }): subscriptions first (Brett's order, then fewest running, Opus kept off
 * Fable accounts), then API accounts when `route` allows (override 'api', or overflow on). Fable only where fable is true.
 */
export function pickAccount(accounts, model, { route = '', settings = {} } = {}) {
  const needFable = model === 'Fable';
  const byOrder = (a, b) => (a.order == null ? 1 : 0) - (b.order == null ? 1 : 0) || ((a.order ?? 0) - (b.order ?? 0)) || (a.running ?? 0) - (b.running ?? 0);
  const fits = (a) => a && a.free > 0 && (!needFable || a.fable);
  const subs = route === 'api' ? [] : list(accounts).filter((a) => a.kind !== 'api' && a.usable && fits(a)).sort((a, b) => byOrder(a, b) || (needFable ? 0 : (a.fable ? 1 : 0) - (b.fable ? 1 : 0)));
  if (subs[0]) return { account: subs[0], kind: 'subscription', rule: '' };
  const apiOk = route === 'api' || (route !== 'subscription' && normFill(settings).apiOverflow);
  const apis = apiOk ? list(accounts).filter((a) => a.kind === 'api' && (a.api?.usable ?? a.usable) && fits(a)).sort(byOrder) : [];
  return apis[0] ? { account: apis[0], kind: 'api', rule: route === 'api' ? 'override' : 'overflow' } : null;
}

/** Why no account takes `model` now, in one line. */
function noAccountLine(accounts, model) {
  const acc = list(accounts);
  if (!acc.length) return 'no Claude account';
  const able = acc.filter((a) => (a.kind === 'api' ? (a.api?.usable ?? a.usable) : a.usable) && (model !== 'Fable' || a.fable));
  if (!able.length) return model === 'Fable' ? 'no account with Fable' : 'no usable account';
  return `every ${model === 'Fable' ? 'Fable ' : ''}account is full (${able.map((a) => `${a.name} ${a.running ?? 0}/${a.parallel ?? '?'}`).join(', ')})`;
}

/**
 * Fill every free slot (Brett, Nov 13 2026: "Always fill every slot"). Pure. Inputs:
 *   slots     agent-slots status: { free, used, cap, hard: { max, live, free }, memory: { availGb, floorGb } }
 *   accounts  the pipeline's account views (pickAccount)                 settings  FILL_DEFAULTS overrides
 *   running   builds@1 records in Building (running / waiting)          queue     queued builds (any order)
 *   pending   pending builds (used only when settings.autoQueuePending)
 * Order: 1. ready steps of running builds that carry an explicit `after` list and are not `parallel: never` (a step
 * without a list is sequential and belongs to the build's own session, as does the first ready step when no step is
 * claimed yet); a step that shares a file with the session's step or with one launched this round is held back, and a
 * build never has more than its cap (pipeline.maxParallel, else maxParallelPerBuild) of parallel sessions;
 * 2. Queue builds by priority, then queue time; 3. Pending builds when auto-queue is on: split (steps present), by
 * priority then creation time, skipped while a running build is on one of their files. Every launch takes one agent
 * slot and one account slot on the step's / phase's pinned model (Fable only to accounts with Fable). Nothing is launched
 * under the memory floor, over the agent cap or the VPS hard limit, past the API budget cap or past a build's own
 * budget (pipeline.budgetUsd).
 * Returns { launches: [{ kind, id, step, model, account, accountKind, rule, branch, why }], waits: [{ id, step?, why }],
 *           free, blocked } where `blocked` is the one reason nothing more fits ('' when slots simply ran out).
 */
export function planFill({ slots = {}, accounts = [], running = [], queue = [], pending = [], settings = {}, now = Date.now(), priorityOf = (b) => b?.priority || 'P2' } = {}) {
  const st = normFill(settings);
  const acc = list(accounts).map((a) => ({ ...a, free: Math.max(0, Number(a.free) || 0), running: Number(a.running) || 0 }));
  const launches = []; const waits = [];
  let free = Math.max(0, Number(slots?.free) || 0);
  if (slots?.hard?.max) free = Math.min(free, Math.max(0, Number(slots.hard.free) || 0));
  const mem = slots?.memory;
  let blocked = '';
  if (mem && mem.availGb != null && Number(mem.floorGb) > 0 && Number(mem.availGb) < Number(mem.floorGb)) blocked = `memory under the floor (${mem.availGb} GB free, floor ${mem.floorGb} GB)`;
  else if (free <= 0) blocked = slots?.hard?.max && Number(slots.hard.free) <= 0 ? `VPS hard build limit reached (${slots.hard.live ?? '?'}/${slots.hard.max} running)` : `no free agent slot (${slots?.used ?? '?'}/${slots?.cap ?? '?'} in use)`;
  let apiSpent = Number(st.budget?.spentUsd) || 0;
  const perLaunch = Number(st.budget?.perLaunchUsd) || 0;
  const buildSpent = new Map(); // build id → API spend counted this round on top of pipeline.spentUsd
  const take = (model, b, item) => {
    const route = b?.pipeline?.route || '';
    if (blocked) { waits.push({ ...item, why: blocked }); return false; }
    if (launches.length >= st.maxLaunchesPerRound) { waits.push({ ...item, why: `round limit of ${st.maxLaunchesPerRound} launches reached` }); return false; }
    const pick = pickAccount(acc, model, { route, settings: st });
    if (!pick) { waits.push({ ...item, why: noAccountLine(acc, model) }); return false; }
    if (pick.kind === 'api' && st.budget && Number(st.budget.capUsd) > 0 && apiSpent + perLaunch > Number(st.budget.capUsd)) { waits.push({ ...item, why: `API budget cap reached ($${apiSpent.toFixed(2)} of $${Number(st.budget.capUsd).toFixed(2)})` }); return false; }
    const cap = usd(b?.pipeline?.budgetUsd); const spent = usd(b?.pipeline?.spentUsd) + (buildSpent.get(b?.id) ?? 0);
    if (pick.kind === 'api' && cap > 0 && spent + perLaunch > cap) { waits.push({ ...item, why: `build budget cap reached ($${spent.toFixed(2)} of $${cap.toFixed(2)})` }); return false; }
    if (pick.kind === 'api') { apiSpent += perLaunch; buildSpent.set(b?.id, (buildSpent.get(b?.id) ?? 0) + perLaunch); }
    pick.account.free -= 1; pick.account.running += 1; free -= 1;
    if (free <= 0) blocked = 'every agent slot is filled';
    launches.push({ ...item, model, account: pick.account.name, accountKind: pick.kind, rule: pick.rule });
    return true;
  };
  // files other builds are on right now: every open step of a running build (and of each build launched this round)
  const busy = new Map(); // file → build id
  const occupy = (b) => { for (const s of openSteps(b)) for (const f of stepFiles(s)) if (!busy.has(f)) busy.set(f, b.id); };
  const live = list(running).filter((b) => b && !b.deleted && (b.status === 'running' || b.status === 'waiting'));
  for (const b of live) occupy(b);
  // 1. parallel-ready steps of running builds
  for (const b of live) {
    const ready = readySteps(b, { now });
    const claimed = (b.steps ?? []).filter((s) => claimLive(s.claim, now)).length;
    const mainTaken = claimed > 0 ? 0 : 1; // no claim anywhere: the build's own session is on the first ready step
    const parallel = ready.filter((s, i) => isParallelStep(s) && !(mainTaken && i === 0));
    const beside = mainTaken && ready[0] ? [ready[0]] : []; // steps started this round: no file of theirs may be touched twice
    const liveParallel = Math.max(0, claimed - 1); // one live claim is the build's own session
    const cap = b.pipeline?.maxParallel > 0 ? b.pipeline.maxParallel : st.maxParallelPerBuild;
    let room = Math.max(0, cap - liveParallel);
    for (const s of parallel) {
      const clash = fileClashes(b, s, { now, against: beside });
      if (clash.length) { waits.push({ id: b.id, step: s.id, why: clashLine(clash) }); continue; }
      if (room <= 0) { waits.push({ id: b.id, step: s.id, why: `build at its parallel cap (${cap})` }); continue; }
      if (take(s.model, b, { kind: 'step', id: b.id, step: s.id, branch: stepBranch(b, s, { parallel: true }), why: `ready step of a running build: ${dependsOn(b, s).length ? `after ${dependsOn(b, s).join(', ')}` : 'independent'}` })) { room -= 1; beside.push(s); }
    }
  }
  // 2. the Queue, by priority then queue time
  const q = queueOrder(list(queue).filter((b) => b && !b.deleted), priorityOf);
  for (const b of q) {
    if (isHeld(b)) { waits.push({ id: b.id, why: `on hold${b.pipeline?.heldBy ? ` (${b.pipeline.heldBy})` : ''}` }); continue; }
    if (!openSteps(b).length) { waits.push({ id: b.id, why: b.steps?.length ? 'every step is done' : 'no steps yet: waiting for the split' }); continue; }
    if (take(nextModel(b), b, { kind: 'build', id: b.id, step: readySteps(b, { now })[0]?.id ?? openSteps(b)[0].id, branch: stepBranch(b, null), why: `next in the Queue (${priorityOf(b)})` })) occupy(b);
  }
  // 3. Pending, only when auto-queue is on: split builds whose files no running build is on
  if (st.autoQueuePending) {
    const p = list(pending).filter((b) => b && !b.deleted && !b.hidden && b.status === 'pending')
      .sort((a, b) => prioRank(priorityOf(a)) - prioRank(priorityOf(b)) || str(a.createdAt).localeCompare(str(b.createdAt)));
    for (const b of p) {
      if (!openSteps(b).length) { waits.push({ id: b.id, why: b.steps?.length ? 'every step is done' : 'no steps yet: waiting for the split' }); continue; }
      const shared = [...new Set(openSteps(b).flatMap(stepFiles))].filter((f) => busy.has(f));
      if (shared.length) { waits.push({ id: b.id, why: `files clash with running build ${busy.get(shared[0])} (${shared.join(', ')})` }); continue; }
      if (take(nextModel(b), b, { kind: 'pending', id: b.id, step: readySteps(b, { now })[0]?.id ?? openSteps(b)[0].id, branch: stepBranch(b, null), why: `auto-queue: Pending build taken (${priorityOf(b)})` })) occupy(b);
    }
  } else if (list(pending).length && !blocked && free > 0) blocked = `${list(pending).length} Pending build${list(pending).length === 1 ? '' : 's'} wait for Brett (auto-queue is off)`;
  return { launches, waits, free, blocked, at: nowIso(now) };
}

/** The steps still to do (not done, not skipped). */
export const openSteps = (b) => (b?.steps ?? []).filter((s) => !s.done && !s.skip);
/** The model the next open step runs on ('' when nothing is left). */
export const nextModel = (b) => openSteps(b)[0]?.model ?? '';

/**
 * The exit transition: what a run's end means for the build, pure. In:
 *   exit            the session's exit code (0 = clean; anything else or null = crash, usage limit, killed)
 *   stepsLeft       open steps after the run
 *   crashes         failed exits before this one (pipeline.crashes); when absent, runs - 1 stands in for it
 *   runs            how many sessions have run the build, this one included
 *   phaseDone       the phase the run was launched for is done (its steps ticked), whatever the models involved
 *   upgradeBlocked  the next phase is an upgrade Brett has not approved while "Fable upgrades need my approval" is on
 *   needsBrett      the session said it needs Brett (a question, UI Review wait, a build left waiting)
 * Out: { status, outcome, reason, crashes, keepQueue }. `keepQueue` = the build stays in the Queue at its position.
 *   all-done         nothing left                         → landing  (done-means-merged@1: the auto-lander lands it; landed
 *                                                                     once merged with CI green, complete once verified)
 *   crash            a failed exit, crashes under maxRuns → queued   the Queue takes it again
 *   crash-limit      a failed exit, crashes at maxRuns    → pending  Brett decides (Errors tab)
 *   upgrade-blocked  clean exit, next phase needs Brett   → pending
 *   needs-brett      clean exit, the session asked        → pending
 *   phase-done       clean exit, its phase done           → queued   the next phase launches by itself; not a crash
 *   stopped          clean exit mid-phase                 → pending  a question, UI Review, a step marked for a new session
 */
export function nextStatusOnExit(run, maxRuns = DEFAULT_MAX_RUNS) {
  const r = run && typeof run === 'object' ? run : {};
  const exit = Number.isInteger(r.exit) ? r.exit : null;
  const stepsLeft = Math.max(0, Number(r.stepsLeft) || 0);
  const runs = Math.max(1, Number(r.runs) || 1);
  const before = Number.isInteger(r.crashes) && r.crashes >= 0 ? r.crashes : runs - 1;
  const clean = exit === 0;
  const crashes = clean ? before : before + 1;
  const max = Number.isInteger(maxRuns) && maxRuns > 0 ? maxRuns : DEFAULT_MAX_RUNS;
  const out = (status, outcome, reason) => ({ status, outcome, reason, crashes, keepQueue: status === 'queued' });
  if (!stepsLeft) return out('landing', 'finished', 'all-done');
  if (!clean) return crashes >= max ? out('pending', 'failed', 'crash-limit') : out('queued', 'requeued', 'crash');
  if (r.upgradeBlocked) return out('pending', 'returned', 'upgrade-blocked');
  if (r.needsBrett) return out('pending', 'returned', 'needs-brett');
  if (r.phaseDone) return out('queued', 'requeued', 'phase-done');
  return out('pending', 'returned', 'stopped');
}

/** The outcome alone (older callers). `phaseSwitch` is the phase-done signal. */
export function outcomeOf({ exit, stepsLeft, runs, crashes, phaseSwitch = false }, maxRuns = DEFAULT_MAX_RUNS) {
  return nextStatusOnExit({ exit, stepsLeft, runs, crashes, phaseDone: phaseSwitch }, maxRuns).outcome;
}
/** Status per outcome when no reason is at hand: the crash limit sends a build back to Pending, never off the table. */
export const STATUS_AFTER = Object.freeze({ finished: 'landing', requeued: 'queued', returned: 'pending', failed: 'pending' });

/** One plain line about a run's end, for the build's notes and the phone. */
export function outcomeLine(b, run) {
  const left = run.stepsLeft ? `${run.stepsLeft} step${run.stepsLeft === 1 ? '' : 's'} left` : 'every step done';
  const where = run.account ? ` on ${run.account}` : '';
  const runs = b.pipeline?.runs ?? 1;
  const phase = run.phase ? `phase ${run.phase}` : 'its phase';
  const next = nextModel(b);
  switch (run.outcome) {
    case 'finished': return `Session ${run.session || ''}${where} finished: ${left}.`.replace('  ', ' ');
    case 'requeued':
      if (run.reason === 'phase-done') return `Session${where} finished ${phase} with ${left}: back in the Queue at its place, the next phase${next ? ` (${next})` : ''} starts by itself.`;
      return `Session${where} ended (exit ${run.exit}) with ${left}: back in the Queue (run ${runs}).`;
    case 'returned':
      if (run.reason === 'upgrade-blocked') return `Session${where} finished ${phase} with ${left}: the next phase upgrades to ${next || 'a higher model'} and needs Brett's approval (Fable upgrades need my approval is on): back in Pending.`;
      if (run.reason === 'needs-brett') return `Session${where} stopped with ${left} and needs Brett: back in Pending.`;
      return `Session${where} stopped on its own with ${left}: back in Pending for Brett.`;
    default: return `Session${where} ended (exit ${run.exit}) with ${left} after ${b.pipeline?.runs ?? 0} runs: crash limit reached, failed: back in Pending for Brett.`;
  }
}
