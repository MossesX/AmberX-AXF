/**
 * builds-store-core — the one builds store (builds@1), pure and IO-free. Brett, Oct 31 2026 (master cleanup): the
 * same builds lived in ~7 places (each profile's orchestrator.json, pending.json, build-queue.json, plan epics …) and
 * drifted; Refactor's queue was wiped on every console boot while Main survived. Now there is ONE store, owned by
 * the Build orchestrator, and every older list is a projection of it:
 *
 *   orchestrator@1  = projectOrchestrator(store, profile)   (the orchestrator's builds + steps, in order)
 *   pending@1       = projectPending(store, profile)        (Pending = a status of a build, not a copy)
 *   build-queue@1   = projectQueue(store, profile)          (the queue = the order field of plan-epic builds)
 *
 * and every writer applies its change to the projection, then absorbs it back (absorbOrchestrator / absorbPending /
 * absorbQueue), so the old tools, the console, the CLI and the MCP tools all keep working on one set of records.
 *
 * Store shape:
 *   { $axf: 'builds@1', rev, updatedAt, migratedAt, rules: { <profile>: orchestrator rules },
 *     meta: { queue: { <profile>: { dirty, updatedAt, history } }, pending: { <profile>: { artifact, updatedAt } } },
 *     drafts: { <profile>: { ops: [Op…], updatedAt, by } },
 *     builds: [BuildRecord…] }
 *
 *   BuildRecord = every orchestrator@1 build field (id, title, category, detail, status, hidden, source, pendingId,
 *     branch, pr, createdAt, updatedAt, builtAt, notes, approvals, steps) plus
 *     profiles: [profileId…]      the profiles it belongs to (a field, never a copy; one record shown in each)
 *     order: { <profile>: n }     its place in that profile's list (the build queue = this order for plan epics)
 *     kind                         'build' | 'epic' | 'fix' | 'emergency' | 'agent-job' (BUILD_KINDS). epic = a plan epic from
 *                                  the build queue; fix = a build that fixes another (it carries fixFor); emergency = sent
 *                                  to emergency by Brett; agent-job = a hired agent's job (it carries jobType). A record
 *                                  without a kind reads as fix / emergency when it carries that record, else as build.
 *     planRef                      build-id@1: a READ ALIAS on records made before Nov 30 2026 (the Plan Studio item or
 *                                  plan feature the build was sent from). A plan and its build share one id now, so
 *                                  no new record gets one and an existing one never changes (enforceBuildId);
 *                                  findBuild resolves it after the id and the alias.
 *     rejection                    build-rejection@1: why the intake gate refused it (status `rejected`)
 *     rev                          bumped on every change to the record (the journal keeps every revision)
 *     deleted, deletedAt           soft delete: nothing is ever dropped from the store
 *     pending                      what only the Pending list knew (model, its own status, estimate, source, planId,
 *                                  step dates, whether steps carry a [Model] prefix) or null
 *     queue                        the build-queue record of an epic (completedAt, deps, rework, estimate …) or null
 *     defaultSteps, defaultAt      the build's DEFAULT breakdown (Restore default); follows orchestrator edits until
 *                                  the Steps view rearranges the build (rearranged: true), then it stays put
 *     removedSteps                 steps taken out (removed, divided, harvested away), kept with why and when
 *     legacy                       where the record came from in the migration ({ file, profile, id })
 *     copies                       other copies of the same build found during the migration, kept verbatim
 *
 *     origin                       build-origin@1 (framework/core/build-origin.mjs): Brett's verbatim words that started it,
 *                                  when / where / who launched it, the brief, later addenda; merged, never overwritten
 *     fixFor                       fix-pr@1 (framework/core/fix-pr.mjs), on a fix build: { build, attempt, failedHead,
 *                                  failedChecks }: the build whose one CI run was red, and which attempt this fix is.
 *     fixOnBranch                  the lander: { at, reason, files, head } when a red CI named only files that exist on
 *                                  the build's branch and not on main, so the fix went on that branch (no fix PR)
 *     fixPrs                       fix-pr@1, on the original: [{ build, pr, branch, attempt, state, at }], oldest attempt
 *                                  first; state fix-pending | fix-open | ci-red | fix-landed. Both optional: absent on
 *                                  every build without a red CI run, so older records load unchanged (no migration).
 *     recoveries                   build-watchdog@1 (framework/core/build-watchdog.mjs): every time the watchdog found the
 *                                  build marked Building with no live session and fixed it ({ at, buildId, phase, step,
 *                                  cause, exit, action, attempt, account, notified, … }), oldest first, the newest 50 kept.
 *                                  Optional: absent until the first recovery, so older records load unchanged (no
 *                                  migration). Each such write is journalled with the action `watchdog-recover`.
 *
 *     Rule 25 fields (Dec 7 2026, Tighten Up Watchdog review; all optional and absent until written, so every older
 *     record loads unchanged; migrateBuildFields stamps meta.versions.buildFields and sets the kind of older fix and
 *     emergency builds):
 *     jobType                      the job type of an agent-job (job-type@1 id)
 *     queuedBy, queuedSaid,        who moved the build to the Queue, their verbatim words and when (nothing is queued
 *       queuedAt                   but by Brett)
 *     landed.installedAt,          beside the merge evidence: when the install check ran after the merge and whether what
 *       landed.installOk           the build needs is installed (a boolean; absent = not checked yet). Completely landed
 *                                  = mergedAt and installOk (isCompletelyLanded).
 *     rebuild                      { of, shots }: the build this one rebuilds and the before / after shots sent to UI Review
 *     startedAt, finishedAt        when work on the build started and ended, so the real time taken shows
 *     changedBy                    who made the last change (Brett, the lander, the watchdog, a session). Added and last
 *                                  changed are createdAt and updatedAt; fix of is fixFor; the PRs are pr and fixPrs.
 *     waitingOn                    what the build is waiting for (a question for Brett …)
 *     cost                         { predictedUsd, actualUsd }: the steps' predicted cost and the final cost (the steps'
 *                                  actual cost added up when the build lands: stepCostTotals)
 *
 *   StepRecord = orchestrator@1 step fields (id, text, model, why, phase, group, estimate, files, checks, session,
 *     agent, skip, done, doneAt, note) plus uid (never changes, also across a harvest), title (rename; shown instead
 *     of the text when set), rev, createdAt, updatedAt, origin ({ build, step } it was harvested or divided from).
 *
 *     Rule 25 fields on a step, all optional: startedAt, finishedAt, changedBy (as on the build), lastSeenAt (bumped
 *     every minute by the running session: the watchdog's liveness signal, since updatedAt sits still inside a step),
 *     tries (how many times it was launched), lastFailure (why the last try failed), cost { predictedUsd (the splitter),
 *     actualUsd (the launcher, when the session ends; retries add on) }. The account and the model that ran it are the
 *     pipeline-2@1 `account` and the step's `model`.
 *
 * Ids never change: renaming changes title only, so links, PRs and history keep pointing at the same record.
 */

import { normApproval, normRequest } from '../core/model-switch.mjs';
import { mergeOrigin, normOrigin } from '../core/build-origin.mjs';
import { effectivePriority, normPriority } from '../core/build-priority.mjs';
import { normRef as normShippedRef } from '../core/shipped-manifest.mjs';
import { PARALLEL_MODES, dependsOn, explicitAfter, normAfter, normClaim, normParallel } from '../core/build-pipeline.mjs';
import * as P2 from '../core/pipeline-status.mjs';
import { normDecision } from '../core/model-triage.mjs';
import { FIX_MERGE_FAILED, guardStatus, normAttempts, normEscalation, normFailure, normFixMergeFailure, normLanded, normPipeline } from '../core/build-pipeline.mjs';
import { normRecoveries, normRecovery } from '../core/build-watchdog.mjs';
import { FIX_LINK_STATES, normFixFor, normFixPr, normFixPrs } from '../core/fix-pr.mjs';
import { REJECTED_STATUS, isBuildId, namesOf, normRejection, resolveBuild } from '../core/build-id.mjs';
import { DEMO_PREFIX, demoTag, demoViolations, isDemo, isDemoId } from '../core/demo-build.mjs';

/*
 * demo-build@1 (framework/core/demo-build.mjs, Nov 17 2026, guided live demo): a throwaway build the live demo plays
 * with carries `demo: true` and an id starting with `demo-`. The tag is derived from the id on every read, so older
 * records need no migration; validateStore refuses a tag that disagrees with the id; the orchestrator and Pending
 * projections carry it read-only (an absorb never grants it); a demo write (withStore meta `demo: true`) that touches
 * a build without the tag is refused (demoViolations).
 */
export { DEMO_PREFIX, demoViolations, isDemo, isDemoId };

export const SCHEMA = 'builds@1';
export const MODELS = ['Fable', 'Opus'];
/**
 * `built` = every step done, its PR not merged yet (Nov 3 2026, orch-live-sync); `landed` once the PR merged.
 * `queued` (Nov 8 2026, pipeline rebuild) = Brett moved it from Pending to the Queue: the dispatcher starts it when a slot
 * is free; `running` is the pipeline's Building (framework/core/build-pipeline.mjs).
 */
/*
 * done-means-merged@1 (Nov 17 2026, framework/spec/DONE-MEANS-MERGED.md): `fixing` (a failure is being worked on),
 * `landing` (every step done, the auto-lander lands it: what `built` used to say), `landed` (merged to main, CI green on
 * the merge commit; a passed feature verify is landed.verifiedAt, rule 25 retired `complete`), `escalated` (the retry ladder ran out: banner +
 * push). `built` stays as a legacy word read as landed; the pipeline never writes it again.
 */
/*
 * build-id@1 (Nov 30 2026, framework/spec/BUILD-ID.md): `rejected` = the intake gate refused the build (no Plan Studio
 * record for its id, a bad id). It carries `rejection` ({ reason, detail, at, by, from }) and never runs again until a
 * person un-rejects it (enforceBuildId).
 */
/*
 * fix-merge-failed (Dec 2 2026, framework/core/build-pipeline.mjs): the lander merged the build right after its green
 * fix PR, the smoke test on main failed and the merge was reverted. It carries `fixMergeFailure` ({ at, mergeSha,
 * revertSha, failed, fixBuild }) and waits for its Fable fix build; never finished, never dispatched from the Queue.
 */
export const LEGACY_STATUSES = ['pending', 'queued', 'running', 'waiting', 'fixing', 'blocked', 'failed', 'built', 'landing', 'landed', 'escalated', FIX_MERGE_FAILED, 'archived', REJECTED_STATUS];
/** pipeline-2@1 (framework/spec/PIPELINE-2.md, Nov 19 2026): a `flow: 'pipeline-2'` build uses P2.BUILD_STATUSES, forward-only (enforceFlow). */
export const STATUSES = [...LEGACY_STATUSES, ...P2.P2_ONLY];
/** Statuses that count as finished work (progress, Pending list): every step done, whatever the PR is doing. */
export const FINISHED = ['built', 'landing', 'landed'];
/**
 * Rule 25 (Dec 7 2026): a finished build is `built` (every step done, not merged) or `landed` (merged). `complete` is
 * retired: a record that still says it (an older store, an old export, a session on older code) reads as `landed`, and
 * the verify that passed after landing is landed.verifiedAt, never a status of its own.
 */
export const RETIRED_STATUS = Object.freeze({ complete: 'landed' });
export const liveStatus = (st) => RETIRED_STATUS[st] ?? st;
/**
 * Rule 25 fields (Dec 7 2026, Tighten Up Watchdog review). The kinds of a build record: `epic` is a plan epic from the
 * build queue, `fix` fixes another build (fixFor), `emergency` was sent to emergency by Brett, `agent-job` is a hired
 * agent's job (jobType). Everything else is a `build`.
 */
export const BUILD_KINDS = Object.freeze(['build', 'epic', 'fix', 'emergency', 'agent-job']);
/** The kind a record without a (known) kind reads as: what it carries says it, else build. */
export const defaultKind = (o) => (normFixFor(o?.fixFor) ? 'fix' : P2.isP2(o) && P2.normEmergency(o?.emergency) ? 'emergency' : 'build');
const isoStr = (v) => (typeof v === 'string' && ISO.test(v.trim()) && Number.isFinite(Date.parse(v.trim())) ? v.trim() : ''); // a full ISO timestamp, else ''
const usd = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v * 1e6) / 1e6 : null);
/** { predictedUsd, actualUsd } with only the amounts that are set (a number ≥ 0), or null. */
export function normCost(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
  const out = {};
  for (const k of ['predictedUsd', 'actualUsd']) { const n = usd(c[k]); if (n !== null) out[k] = n; }
  return Object.keys(out).length ? out : null;
}
export const REBUILD_SHOTS_MAX = 200;
/** { of, shots }: the build this one rebuilds and its before / after shots (paths or UI Review ids), or null. */
export function normRebuild(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const of = str(r.of, 80).trim();
  const shots = [...new Set((Array.isArray(r.shots) ? r.shots : []).map((x) => (typeof x === 'string' ? x.slice(0, 300).trim() : '')).filter(Boolean))].slice(0, REBUILD_SHOTS_MAX);
  return of || shots.length ? { of, shots } : null;
}
const NO_MERGE = Object.freeze({ pr: 0, sha: '', mergedAt: '', ci: 'none', ciAt: '', ciRun: '', verifiedAt: '', verifyHow: '', verifyLog: '' });
/**
 * `landed`: the merge evidence (build-pipeline.mjs normLanded) plus the install check's result: installedAt (when the
 * check ran after the merge) and installOk (a boolean, absent until it ran). An install result recorded before the
 * merge evidence is kept on its own. null when the record says nothing.
 */
export function normLandedRecord(l) {
  const base = normLanded(l);
  const x = l && typeof l === 'object' && !Array.isArray(l) ? l : null;
  const installedAt = isoStr(x?.installedAt);
  const checked = typeof x?.installOk === 'boolean';
  if (!installedAt && !checked) return base;
  return { ...(base ?? NO_MERGE), ...(installedAt ? { installedAt } : {}), ...(checked ? { installOk: x.installOk } : {}) };
}
/** Completely landed (rules 25 and 70): merged, and the install check passed. Merged alone is landed, not done. */
export const isCompletelyLanded = (b) => { const l = normLandedRecord(b?.landed); return !!l && !!(l.mergedAt || str(b?.mergedAt)) && l.installOk === true; };
/** The rule 25 fields a build and a step share: only the ones that are set. */
function normTracking(o) {
  const cost = normCost(o.cost);
  return {
    ...(isoStr(o.startedAt) ? { startedAt: isoStr(o.startedAt) } : {}),
    ...(isoStr(o.finishedAt) ? { finishedAt: isoStr(o.finishedAt) } : {}),
    ...(str(o.changedBy).trim() ? { changedBy: str(o.changedBy, 80).trim() } : {}),
    ...(cost ? { cost } : {}),
  };
}
/** The steps' costs added up: { predictedUsd, actualUsd, steps, costed } (costed = steps with an actual cost). */
export function stepCostTotals(b) {
  const out = { predictedUsd: 0, actualUsd: 0, steps: 0, costed: 0 };
  for (const s of Array.isArray(b?.steps) ? b.steps : []) {
    const c = normCost(s?.cost); out.steps += 1; if (!c) continue;
    out.predictedUsd += c.predictedUsd ?? 0; if (c.actualUsd !== undefined) { out.actualUsd += c.actualUsd; out.costed += 1; }
  }
  out.predictedUsd = usd(out.predictedUsd); out.actualUsd = usd(out.actualUsd);
  return out;
}
export const DEFAULT_RULES = { sameSession: true, subAgents: false, approveModelSwitch: true, maxStepMinutes: P2.STEP_MAX_MINUTES }; // the one step cap (pipeline-2@1 STEP_MAX_MINUTES)
/**
 * One work profile (Brett, Nov 7 2026: merge every build profile into one). The profiles below were folded into
 * `all`; a record that still names one of them (an older checkout, a live merge from a session on older code, a hub
 * plan's build link, `AXF_BUILD_PROFILE=urgent` in an old brief) is read as `all`, its old profile kept in
 * `fromProfile`. Urgency is a per-build `priority`, never a profile: a build from `urgent` without one reads as P0.
 * The old base, `main-framework`, was folded in too (Brett, Nov 7 2026), so `all` is the base profile now: its files
 * are the original paths (`_claude/builds/orchestrator.json`, `framework/plan/pending.json`, …).
 */
export const MERGED_PROFILE = 'all';
export const BASE_PROFILE = MERGED_PROFILE;
export const RETIRED_PROFILES = ['current', 'urgent', 'angel', 'big-dog', 'breakroom', 'refactor', 'main-framework'];
/** A profile id after the merge: a retired id is `all`, anything else stays. */
export const resolveProfile = (id) => (RETIRED_PROFILES.includes(id) ? MERGED_PROFILE : id);

const PREFIX = /^\[(Fable|Opus|Sonnet)\]\s*/;
const str = (v, max = 8000) => (typeof v === 'string' ? v.slice(0, max) : v == null ? '' : String(v).slice(0, max));
const plain = (t) => str(t).replace(PREFIX, '').trim();
const stepModel = (m) => (m === 'Fable' ? 'Fable' : 'Opus');
const clone = (o) => JSON.parse(JSON.stringify(o));
const nowIso = () => new Date().toISOString();
export const slug = (t) => str(t, 80).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'build';
/**
 * build-id@1 (Nov 30 2026): the store never makes a build ID. A record comes with the id the one maker gave its plan
 * (framework/cli/build-id.mjs createBuildId, on the VPS); a record without one is refused here, not named from its
 * title. `slug` stays for profile names and old lookups, never for a build id.
 */
export class NoBuildId extends Error { constructor(what = 'a build') { super(`${what} has no build ID: the builds store never makes one (build-id@1: ids are made on the VPS when the plan is created in Plan Studio)`); this.code = 'no_build_id'; } }
// flow: read-only in the projection (pipeline-2@1 builds keep their own statuses; orchestrator-core derivedStatus reads it)
const ORCH_BUILD_KEYS = ['id', 'title', 'category', 'detail', 'status', 'hidden', 'demo', 'flow', 'source', 'pendingId', 'branch', 'pr', 'mergedAt', 'priority', 'createdAt', 'updatedAt', 'builtAt', 'notes', 'approvals', 'upgradeRequests', 'origin', 'steps'];
const ORCH_STEP_KEYS = ['id', 'text', 'model', 'why', 'phase', 'group', 'estimate', 'files', 'checks', 'session', 'agent', 'skip', 'done', 'doneAt', 'note'];
/** Optional step fields (Nov 13 2026, step dependencies): carried only when set, so an old step never gains them. */
const ORCH_STEP_OPTIONAL = ['after', 'parallel', 'claim'];

// ------------------------------------------------------------------ records

let uidSeq = 0;
/** A step uid: unique, stable, short. Deterministic when `seed` is given (migration), so a re-run gives the same ids. */
export function newUid(seed) {
  if (seed) return `st-${hash(seed)}`;
  uidSeq += 1;
  return `st-${Date.now().toString(36)}${(uidSeq % 1296).toString(36).padStart(2, '0')}${Math.random().toString(36).slice(2, 6)}`;
}
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }

export function normStep(s, i = 0, ctx = {}) {
  const o = s && typeof s === 'object' ? s : {};
  const at = ctx.now || nowIso();
  const id = str(o.id, 40) || `s${i + 1}`;
  const model = MODELS.includes(o.model) ? o.model : 'Opus';
  // step dependencies (build-pipeline@1, Nov 13 2026): `after` only when the step carries a list (absent = sequential,
  // the migration for every older step); `dependsOn` is the same list under its input name and is stored as `after`;
  // `parallel` only when it says 'never'; a claim never outlives a done or skipped step
  const after = normAfter(explicitAfter(o), { self: id });
  const parallel = normParallel(o.parallel);
  const claim = o.done === true || o.skip === true ? null : normClaim(o.claim, { model });
  return {
    id,
    uid: str(o.uid, 60) || newUid(ctx.seed ? `${ctx.seed}/${str(o.id, 40) || i}/${i}` : ''),
    title: str(o.title, 200),
    text: str(o.text, 2000),
    model,
    why: str(o.why, 300),
    phase: str(o.phase, 80),
    group: str(o.group, 80),
    estimate: str(o.estimate, 20),
    files: Array.isArray(o.files) ? o.files.map((f) => str(f, 300)).filter(Boolean).slice(0, 30) : [],
    checks: Array.isArray(o.checks) ? o.checks.map((f) => str(f, 300)).filter(Boolean).slice(0, 20) : [],
    session: o.session === 'new' ? 'new' : 'same',
    agent: o.agent === true,
    skip: o.skip === true,
    done: o.done === true,
    doneAt: o.done === true ? str(o.doneAt, 40) : '',
    note: str(o.note, 1000),
    ...(str(o.fm).trim() ? { fm: str(o.fm, 80).trim() } : {}),
    ...(after ? { after } : {}),
    ...(parallel ? { parallel } : {}),
    ...(claim ? { claim } : {}),
    // model-triage@1: an explicit model override on the step, and the gate's last decision for it (model, rule, why)
    ...(MODELS.includes(o.pin) ? { pin: o.pin, ...(str(o.pinBy).trim() ? { pinBy: str(o.pinBy, 80).trim() } : {}) } : {}),
    ...(normDecision(o.triage) ? { triage: normDecision(o.triage) } : {}),
    rev: Number.isInteger(o.rev) && o.rev > 0 ? o.rev : 1,
    createdAt: str(o.createdAt, 40) || at,
    updatedAt: str(o.updatedAt, 40) || at,
    ...(o.origin && typeof o.origin === 'object' ? { origin: { build: str(o.origin.build, 80), step: str(o.origin.step, 60), how: str(o.origin.how, 20) } } : {}),
    // rule 25 fields: started / finished, who changed it last, cost, the session's heartbeat, the tries and the last failure
    ...normTracking(o),
    ...(isoStr(o.lastSeenAt) ? { lastSeenAt: isoStr(o.lastSeenAt) } : {}),
    ...(Number.isInteger(o.tries) && o.tries > 0 ? { tries: o.tries } : {}),
    ...(str(o.lastFailure).trim() ? { lastFailure: str(o.lastFailure, 600).trim() } : {}),
    ...P2.normFields(o, 'step'), // pipeline-2@1: status, statusAt, statusBy, attempt, account, slot, prNumber, worktree… (only when set)
  };
}

/**
 * The key two steps are compared by (step-dedupe): the model prefix dropped, case and whitespace folded. Steps with the
 * same key in one build are the same step.
 */
export const stepKey = (t) => plain(t).toLowerCase().replace(/\s+/g, ' ');

/**
 * Steps with repeats collapsed (step-dedupe). Two copies of one store that gave the same step different uids used to
 * merge into both copies, doubling the list on every publish / pull / absorb (Nov 17 2026: 16 steps grew to 2,682). A
 * step keeps its place of first appearance; a done copy wins over a pending one (its id, uid and doneAt come along);
 * a step with no text is never collapsed. Pure: returns { steps, dropped }.
 */
export function dedupeSteps(steps) {
  const out = []; const at = new Map(); let dropped = 0;
  for (const s of Array.isArray(steps) ? steps : []) {
    const k = stepKey(s?.text);
    if (!k) { out.push(s); continue; }
    const i = at.get(k);
    if (i === undefined) { at.set(k, out.length); out.push(s); continue; }
    dropped += 1;
    if (s?.done && !out[i]?.done) out[i] = s;
  }
  return { steps: out, dropped };
}

/**
 * The store with repeated steps collapsed (step-dedupe). `ids` limits it to those builds (the save guard passes the
 * builds a write changed); undefined = every build (the one-shot cleanup). Mutates and returns
 * { store, report: [{ id, before, after }] } for the builds that had repeats.
 */
export function dedupeStoreSteps(store, { ids } = {}) {
  const want = ids ? new Set(ids) : null; const report = [];
  for (const b of store?.builds ?? []) {
    if (want && !want.has(b.id)) continue;
    const d = dedupeSteps(b.steps);
    const dd = dedupeSteps(b.defaultSteps);
    if (!d.dropped && !dd.dropped) continue;
    report.push({ id: b.id, before: (b.steps ?? []).length, after: d.steps.length });
    b.steps = d.steps; if (Array.isArray(b.defaultSteps)) b.defaultSteps = dd.steps;
  }
  return { store, report };
}

/**
 * Step ids left by the old collision fix-up (`s65-64`) put back to plain `s<n>` where that id is free in the build, so
 * nothing a session or a link holds by id breaks (ids in use are never moved). Mutates; returns how many it renamed.
 */
export function tidyStepIds(b) {
  const taken = new Set((b.steps ?? []).map((s) => s.id)); let n = 0;
  (b.steps ?? []).forEach((s, i) => {
    if (!/^s\d+-\d+$/.test(s.id)) return;
    const want = `s${i + 1}`; if (taken.has(want)) return;
    taken.delete(s.id); s.id = want; taken.add(want); n += 1;
  });
  return n;
}

export function normBuild(b, ctx = {}) {
  const o = b && typeof b === 'object' ? b : {};
  const at = ctx.now || nowIso();
  const id = str(o.id, 80);
  if (!id) throw new NoBuildId(str(o.title, 80).trim() ? `"${str(o.title, 80).trim()}"` : 'a build');
  // every write and every merge goes through here, so no writer can store a step twice (step-dedupe)
  const steps = dedupeSteps(Array.isArray(o.steps) ? o.steps : []).steps.map((s, i) => normStep(s, i, { ...ctx, seed: ctx.seed ? `${ctx.seed}/${id}` : '' }));
  const seen = new Set();
  steps.forEach((s, i) => { if (seen.has(s.id)) s.id = `s${i + 1}-${i}`; seen.add(s.id); });
  const named = [...new Set((Array.isArray(o.profiles) ? o.profiles : [o.profile || ctx.profile || BASE_PROFILE]).map((p) => str(p, 40)).filter(Boolean))];
  const retired = named.filter((p) => RETIRED_PROFILES.includes(p));
  const profiles = [...new Set(named.map(resolveProfile))];
  const order = {};
  for (const p of profiles) {
    const was = p === MERGED_PROFILE ? [p, ...retired].find((x) => Number.isFinite(o.order?.[x])) : p;
    order[p] = Number.isFinite(o.order?.[was]) ? o.order[was] : (Number.isFinite(ctx.order) ? ctx.order : 0);
  }
  const fromProfile = str(o.fromProfile, 40) || retired[0] || '';
  const priority = normPriority(o.priority) || (retired.includes('urgent') ? 'P0' : '');
  const origin = normOrigin(o.origin); // build-origin@1: what Brett said that started it (framework/core/build-origin.mjs)
  const recoveries = normRecoveries(o.recoveries); // build-watchdog@1: the watchdog's fixes (framework/core/build-watchdog.mjs)
  const fixOnBranch = P2.normFixOnBranch(o.fixOnBranch); // the lander: a red CI on branch-only files is fixed on the build's own branch
  const fixFor = normFixFor(o.fixFor); const fixPrs = normFixPrs(o.fixPrs); // fix-pr@1: red CI is fixed by its own PR off main (framework/core/fix-pr.mjs)
  return {
    id,
    title: str(o.title, 300) || 'Untitled build',
    category: str(o.category, 60),
    detail: str(o.detail, 8000),
    status: STATUSES.includes(liveStatus(o.status)) ? liveStatus(o.status) : 'pending',
    hidden: o.hidden === true,
    ...(demoTag(id) ? { demo: true } : {}), // demo-build@1: the sandbox tag, derived from the id (never from the record)
    source: str(o.source, 40) || 'console',
    pendingId: str(o.pendingId, 80),
    ...(isBuildId(o.alias) && o.alias !== id ? { alias: o.alias } : {}), // build-id@1: the short name of a build whose id is longer than 40 characters
    branch: str(o.branch, 200),
    pr: str(o.pr, 200),
    ...(str(o.mergedAt) ? { mergedAt: str(o.mergedAt, 40) } : {}), // when its PR merged (built → complete)
    ...(priority ? { priority } : {}), // optional: unset = worked out on read (core/build-priority.mjs)
    createdAt: str(o.createdAt, 40) || at,
    updatedAt: str(o.updatedAt, 40) || at,
    builtAt: FINISHED.includes(o.status) ? str(o.builtAt, 40) : '',
    notes: (Array.isArray(o.notes) ? o.notes : []).map((n) => ({ text: str(n?.text, 2000), at: str(n?.at, 40), ...(str(n?.by) ? { by: str(n.by, 80) } : {}) })).filter((n) => n.text), // by: who wrote it (watchdog, lander…), when set
    approvals: (Array.isArray(o.approvals) ? o.approvals : []).map(normApproval), // model-switch.mjs: who approved, how
    upgradeRequests: (Array.isArray(o.upgradeRequests) ? o.upgradeRequests : []).map(normRequest).filter((r) => r.id),
    ...(origin ? { origin } : {}),
    ...(normPipeline(o.pipeline) ? { pipeline: normPipeline(o.pipeline) } : {}), // build-pipeline@1: queue / run record (framework/core/build-pipeline.mjs)
    // done-means-merged@1 (framework/core/build-pipeline.mjs): every try at a failure, the open failure, the merge + verify evidence, why it stopped
    ...(Array.isArray(o.attempts) && o.attempts.length ? { attempts: normAttempts(o.attempts) } : {}),
    // the failure record: a Pipeline 2.0 build carries the lander's (lander@1), any other build done-means-merged's
    ...(P2.isP2(o) ? (P2.normLandFailure(o.failure) ? { failure: P2.normLandFailure(o.failure) } : {}) : (normFailure(o.failure) ? { failure: normFailure(o.failure) } : {})),
    ...(P2.isP2(o) && P2.normLanding(o.landing) ? { landing: P2.normLanding(o.landing) } : {}), // lander@1: the PR groups, merged / closed PRs, CI re-runs, rules per head
    ...(P2.isP2(o) && str(o.landedAt) ? { landedAt: str(o.landedAt, 40) } : {}),
    ...(P2.isP2(o) && P2.normEmergency(o.emergency) ? { emergency: P2.normEmergency(o.emergency) } : {}), // pipeline-2@1: sent to emergency by Brett (skips the line, emergency slot pool, front of the merge line)
    ...(P2.isP2(o) && P2.normHand(o.hand) ? { hand: P2.normHand(o.hand) } : {}), // pipeline-2@1: started by hand (beside the line, landed by the lander)
    ...(P2.isP2(o) && P2.normAside(o.aside) ? { aside: P2.normAside(o.aside) } : {}), // pipeline-2@1: failed while active and stepped aside (keeps failed, gives the active place up)
    ...(P2.normBudgetStop(o.budgetStop) ? { budgetStop: P2.normBudgetStop(o.budgetStop) } : {}), // build-budget@1: stopped at its cap, or at the day's
    ...(P2.isP2(o) && P2.normPlanning(o.planning).length ? { planning: P2.normPlanning(o.planning) } : {}), // pipeline-2@1: Plan Studio's steps, planning context for the split (never build steps)
    ...(normLandedRecord(o.landed) ? { landed: normLandedRecord(o.landed) } : {}), // the merge evidence plus the install check (installedAt, installOk)
    ...(normEscalation(o.escalation) ? { escalation: normEscalation(o.escalation) } : {}),
    ...(normFixMergeFailure(o.fixMergeFailure) ? { fixMergeFailure: normFixMergeFailure(o.fixMergeFailure) } : {}), // fix-merge-failed: the reverted merge, the failed smoke checks, the fix build
    ...(normShippedRef(o.shipped) ? { shipped: normShippedRef(o.shipped) } : {}), // shipped-manifest@1 ref: the manifest the orchestrator sent when it landed (sidecar _claude/builds/shipped/<id>.json)
    ...(recoveries.length ? { recoveries } : {}), // build-watchdog@1: optional, only once the watchdog has fixed the build
    ...(fixFor ? { fixFor } : {}), // fix-pr@1: on a fix build, the build whose red CI it fixes
    ...(fixPrs.length ? { fixPrs } : {}), // fix-pr@1: on the original, its fix PRs, oldest attempt first
    ...(fixOnBranch ? { fixOnBranch } : {}), // why a red run got its fix on the build's own branch (no fix PR)
    steps,
    profiles,
    order,
    ...(fromProfile ? { fromProfile } : {}), // the profile it lived in before the Nov 7 2026 merge into `all`
    kind: BUILD_KINDS.includes(o.kind) ? o.kind : defaultKind(o),
    // rule 25 fields (all optional): the agent job's type, who queued it with which words, what it rebuilds, the times, the last writer, what it waits on, the cost
    ...(str(o.jobType).trim() ? { jobType: str(o.jobType, 60).trim() } : {}),
    ...(str(o.queuedBy).trim() ? { queuedBy: str(o.queuedBy, 80).trim() } : {}),
    ...(str(o.queuedSaid).trim() ? { queuedSaid: str(o.queuedSaid, 4000) } : {}),
    ...(isoStr(o.queuedAt) ? { queuedAt: isoStr(o.queuedAt) } : {}),
    ...(normRebuild(o.rebuild) ? { rebuild: normRebuild(o.rebuild) } : {}),
    ...normTracking(o),
    ...(str(o.waitingOn).trim() ? { waitingOn: str(o.waitingOn, 600).trim() } : {}),
    planRef: str(o.planRef, 80), // build-id@1: read alias of records made before the rule; never written again
    ...(normRejection(o.rejection) ? { rejection: normRejection(o.rejection) } : {}), // build-id@1: why the intake gate refused it
    rev: Number.isInteger(o.rev) && o.rev > 0 ? o.rev : 1,
    deleted: o.deleted === true,
    deletedAt: o.deleted === true ? str(o.deletedAt, 40) : '',
    pending: o.pending && typeof o.pending === 'object' ? clone(o.pending) : null,
    queue: o.queue && typeof o.queue === 'object' ? clone(o.queue) : null,
    defaultSteps: Array.isArray(o.defaultSteps) ? dedupeSteps(o.defaultSteps).steps.map((s, i) => normStep(s, i, ctx)) : steps.map((s) => ({ ...s })),
    defaultAt: str(o.defaultAt, 40) || (steps.length ? at : ''),
    rearranged: o.rearranged === true,
    removedSteps: Array.isArray(o.removedSteps) ? o.removedSteps.map((r) => ({ step: normStep(r?.step, 0, ctx), at: str(r?.at, 40), why: str(r?.why, 300), by: str(r?.by, 80) })) : [],
    legacy: Array.isArray(o.legacy) ? o.legacy.map((l) => ({ file: str(l?.file, 300), profile: str(l?.profile, 40), id: str(l?.id, 80) })) : [],
    copies: Array.isArray(o.copies) ? clone(o.copies) : [],
    ...P2.normFields(o, 'build'), // pipeline-2@1: flow, statusAt, statusBy, attempt, failedFrom, statusLog (only when set)
  };
}

export function emptyStore(now = nowIso()) {
  return { $axf: SCHEMA, rev: 0, updatedAt: now, migratedAt: '', rules: {}, meta: { queue: {}, pending: {} }, drafts: {}, builds: [] };
}
export function normalizeStore(s) {
  const o = s && typeof s === 'object' ? s : {};
  const e = emptyStore(str(o.updatedAt, 40) || nowIso());
  return {
    ...e,
    rev: Number.isInteger(o.rev) ? o.rev : 0,
    migratedAt: str(o.migratedAt, 40),
    rules: foldRetired(o.rules && typeof o.rules === 'object' ? clone(o.rules) : {}),
    meta: { queue: foldRetired(clone(o.meta?.queue ?? {}), mergeQueueMeta), pending: foldRetired(clone(o.meta?.pending ?? {})), ...normVersions(o.meta?.versions), ...(o.meta?.doneMeansMerged && typeof o.meta.doneMeansMerged === 'object' ? { doneMeansMerged: clone(o.meta.doneMeansMerged) } : {}), ...(normRejected(o.meta?.rejected).length ? { rejected: normRejected(o.meta.rejected) } : {}) }, // doneMeansMerged: the one-off migration's record (build-pipeline.mjs migrateDoneStore)
    drafts: foldRetired(o.drafts && typeof o.drafts === 'object' ? clone(o.drafts) : {}, (a, b) => ({ ...a, ops: [...(a.ops ?? []), ...(b.ops ?? [])] })),
    builds: (Array.isArray(o.builds) ? o.builds : []).map((b) => normBuild(b)),
  };
}

/** build-id@1: `meta.rejected`, the requests the gate refused that cannot be a row (no usable id, or a repeat of a landed build). Newest 200. */
export const REJECTED_MAX = 200;
export function normRejected(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).map(normRejection).filter((r) => r && r.ref && !seen.has(r.ref) && seen.add(r.ref)).slice(-REJECTED_MAX);
}

/**
 * Per-profile maps (rules, queue / pending meta, drafts) keyed by a retired profile fold into `all`: what `all` already
 * holds wins, else the first retired profile's (RETIRED_PROFILES order); `join(a, b)` merges two entries instead.
 */
function foldRetired(map, join = null) {
  const keys = RETIRED_PROFILES.filter((p) => map[p] !== undefined);
  if (!keys.length) return map;
  let acc = map[MERGED_PROFILE];
  for (const k of keys) { acc = acc === undefined ? map[k] : join ? join(acc, map[k]) : acc; delete map[k]; }
  map[MERGED_PROFILE] = acc;
  return map;
}
const mergeQueueMeta = (a, b) => ({
  ...a,
  dirty: a.dirty === true || b.dirty === true,
  updatedAt: [str(a.updatedAt, 40), str(b.updatedAt, 40)].sort().pop(),
  history: [...(a.history ?? []), ...(b.history ?? [])].sort((x, y) => (str(x?.at) < str(y?.at) ? -1 : 1)),
});

/**
 * Fold profiles `from` into `into` (Brett, Nov 7 2026: one profile for everything). Every build of `from` keeps its id,
 * status, steps and step states; it leaves `from` for `into`, gains `fromProfile` (its old profile) and, when it came
 * from `urgent` without a stored priority, `priority: 'P0'` so urgency stays a per-build field. Order: `from` in the
 * given order, each profile's own order kept. A build id seen twice (never in one store, since ids are unique, but
 * possible when merging exports) keeps both: the later one gets `-<oldprofile>`. Returns { store, report }.
 * `note(from, into)` words the note each moved build gets (the manager's merge of two profiles).
 */
export function mergeProfiles(store, from, into, { now = nowIso(), note = null } = {}) {
  const s = clone(store);
  const report = { into, from: [], moved: 0, renamed: [], shared: [] };
  let next = nextOrder(s, into);
  const ids = new Set(s.builds.map((b) => b.id));
  for (const p of from) {
    const mine = buildsOf(s, p, { withDeleted: true });
    report.from.push({ id: p, builds: mine.filter((b) => !b.deleted).length, deleted: mine.filter((b) => b.deleted).length });
    for (const b of mine) {
      if (b.profiles.includes(into)) { // already in `into` through another merged profile: one record, nothing renamed
        b.profiles = b.profiles.filter((x) => x !== p); delete b.order[p];
        report.shared.push(b.id); continue;
      }
      b.profiles = b.profiles.map((x) => (x === p ? into : x));
      delete b.order[p];
      b.order[into] = next++;
      if (!b.fromProfile) b.fromProfile = p;
      if (p === 'urgent' && !normPriority(b.priority)) b.priority = 'P0';
      b.notes = [...(b.notes ?? []), { text: note ? note(p, into) : `Merged from build profile "${p}" into "${into}" (one profile for everything).`, at: now }];
      report.moved++;
    }
  }
  // clashes only arise between exports; the store has one record per id, so this is a guard, not a path
  const seen = new Set();
  for (const b of s.builds) {
    if (seen.has(b.id) && b.fromProfile) { let id = `${b.id}-${b.fromProfile}`; while (ids.has(id)) id = `${id}-2`; report.renamed.push({ from: b.id, to: id }); ids.add(id); b.id = id; }
    seen.add(b.id);
  }
  renumber(s, into);
  for (const k of ['rules', 'drafts']) s[k] = foldInto(s[k], from, into);
  s.meta = { queue: foldInto(s.meta.queue, from, into, mergeQueueMeta), pending: foldInto(s.meta.pending, from, into) };
  return { store: s, report };
}
function foldInto(map, from, into, join = null) {
  const m = { ...(map ?? {}) };
  let acc = m[into];
  for (const k of from) if (m[k] !== undefined) { acc = acc === undefined ? m[k] : join ? join(acc, m[k]) : acc; delete m[k]; }
  if (acc !== undefined) m[into] = acc;
  return m;
}

// ------------------------------------------------------------------ profile manager (build-profiles@1)
/*
 * What the Build profiles manager does to the store, pure (framework/cli/profiles.mjs does the registry, the files and
 * the write): numbers per profile, builds moved or shared between profiles, a profile's data removed for good, and the
 * cleanup scan. A build belongs to profiles through its `profiles` field, so none of these copies a record.
 */
const usd2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const latest = (...xs) => xs.map((x) => str(x, 40)).filter(Boolean).sort().pop() ?? '';
/** Statuses with nothing left to do, for the manager's counts (FINISHED + archived). */
const AT_REST = [...FINISHED, 'archived'];
/** The last time anything happened to a build: its own stamps, its steps', its notes'. */
export function buildActivity(b) {
  return latest(b?.updatedAt, b?.statusAt, b?.builtAt, b?.mergedAt, b?.createdAt, ...(b?.steps ?? []).flatMap((s) => [s?.doneAt, s?.updatedAt, s?.statusAt]), ...(b?.notes ?? []).map((n) => n?.at));
}

/**
 * One profile's numbers for the manager grid. `spend` = { byBuild: { id: usd } } (session meters and shipped manifests,
 * gathered by the caller); `perBuildUsd` = the per-build cap in force (0 = none).
 *   builds / byStatus      builds on record (not deleted), by status
 *   running, pending, complete, archived, attention   the grid's four counts + builds that need someone
 *   pendingItems, queueSteps   what the Pending list and the build queue show for the profile
 *   steps { total, done, left }   over builds not archived
 *   cost { spentUsd, leftUsd, basis, budgetLeftUsd }   leftUsd is an estimate: open steps × the average spend per done
 *       step (this profile's when it has both, else `rate` = the caller's store-wide average); null when there is no basis
 *   lastActivity, firstCreated
 */
export function profileStats(store, profile, { spend = {}, perBuildUsd = 0, rate = null } = {}) {
  const all = buildsOf(store, profile, { withDeleted: true });
  const list = all.filter((b) => !b.deleted);
  const byStatus = {}; for (const b of list) byStatus[b.status] = (byStatus[b.status] ?? 0) + 1;
  const count = (...ss) => ss.reduce((n, s) => n + (byStatus[s] ?? 0), 0);
  const open = list.filter((b) => !AT_REST.includes(b.status));
  let total = 0; let done = 0; let spent = 0; let spentOnDone = 0; let doneWithSpend = 0; let budgetLeft = 0;
  for (const b of list) {
    const cost = Math.max(0, Number(spend.byBuild?.[b.id]) || 0);
    spent += cost;
    if (b.status === 'archived') continue;
    const p = buildProgress(b); total += p.total; done += p.done;
    if (cost && p.done) { spentOnDone += cost; doneWithSpend += p.done; }
    if (perBuildUsd > 0 && !AT_REST.includes(b.status)) budgetLeft += Math.max(0, perBuildUsd - cost);
  }
  const left = open.reduce((n, b) => { const p = buildProgress(b); return n + (p.total - p.done); }, 0);
  const own = doneWithSpend ? spentOnDone / doneWithSpend : null;
  const per = own ?? (Number.isFinite(rate) && rate > 0 ? rate : null);
  const queue = projectQueue(store, profile);
  return {
    builds: list.length, deleted: all.length - list.length, byStatus,
    running: list.filter((b) => b.status === 'running' || (!AT_REST.includes(b.status) && !['pending', 'queued', 'waiting', 'blocked', 'failed', 'escalated', FIX_MERGE_FAILED].includes(b.status))).length,
    pending: count('pending', 'queued', 'waiting'),
    complete: count(...FINISHED),
    archived: count('archived'),
    attention: count('blocked', 'failed', 'escalated', 'fixing', FIX_MERGE_FAILED),
    pendingItems: list.filter(onPendingList).filter((b) => !AT_REST.includes(b.status)).length,
    queueSteps: (queue?.order ?? []).length, // null = the profile never had a build queue
    steps: { total, done, left },
    cost: {
      spentUsd: usd2(spent),
      leftUsd: left === 0 ? 0 : per === null ? null : usd2(left * per),
      basis: left === 0 ? 'nothing-left' : own !== null ? 'profile-average' : per !== null ? 'store-average' : 'none',
      perStepUsd: per === null ? null : usd2(per),
      budgetLeftUsd: perBuildUsd > 0 ? usd2(budgetLeft) : null,
    },
    lastActivity: latest(...list.map(buildActivity)),
    firstCreated: list.map((b) => str(b.createdAt, 40)).filter(Boolean).sort()[0] ?? '',
  };
}
/** The store-wide average spend per done step (the fallback rate of profileStats), or null. */
export function spendRate(store, spend = {}) {
  let cost = 0; let steps = 0;
  for (const b of store?.builds ?? []) {
    if (b.deleted) continue;
    const c = Math.max(0, Number(spend.byBuild?.[b.id]) || 0); const d = buildProgress(b).done;
    if (c && d) { cost += c; steps += d; }
  }
  return steps ? cost / steps : null;
}

/**
 * Move builds `ids` to profile `to`. `from` set = they leave that profile only (a build shared with a third profile
 * stays there too); `from` empty = they leave every profile they were in. Each keeps its id, status and steps, goes to
 * the end of `to` and gets a note. → { store, report: { to, from, moved: [id], skipped: [{ id, why }] } }
 */
export function moveBuilds(store, ids, { from = '', to, now = nowIso(), by = '' } = {}) {
  const s = clone(store);
  const report = { to, from, moved: [], skipped: [] };
  let next = nextOrder(s, to);
  const left = new Set();
  for (const id of [...new Set(ids ?? [])]) {
    const b = findBuild(s, id);
    if (!b || b.deleted) { report.skipped.push({ id, why: b ? 'deleted' : 'no such build' }); continue; }
    if (from && !b.profiles.includes(from)) { report.skipped.push({ id: b.id, why: `not in ${from}` }); continue; }
    const leaving = (from ? [from] : b.profiles).filter((p) => p !== to);
    if (!leaving.length) { report.skipped.push({ id: b.id, why: `already in ${to}` }); continue; }
    for (const p of leaving) { delete b.order[p]; left.add(p); }
    b.profiles = [...new Set([...b.profiles.filter((p) => !leaving.includes(p)), to])];
    if (!Number.isFinite(b.order[to])) b.order[to] = next++;
    b.notes = [...(b.notes ?? []), { text: `Moved from build profile "${leaving.join('", "')}" to "${to}".`, at: now, ...(by ? { by } : {}) }];
    b.updatedAt = now;
    report.moved.push(b.id);
  }
  for (const p of [...left, to]) renumber(s, p);
  return { store: s, report };
}

/**
 * Show every build of `from` in `to` as well (Duplicate a profile): the same records, tagged with both, in the same
 * order; rules and list meta copied when `to` has none. Nothing is copied, so a step ticked in one shows in the other.
 * → { store, report: { from, to, shared } }
 */
export function shareBuilds(store, from, to) {
  const s = clone(store);
  let next = nextOrder(s, to); let shared = 0;
  for (const b of buildsOf(s, from)) {
    if (b.profiles.includes(to)) continue;
    b.profiles.push(to); b.order[to] = next++; shared += 1;
  }
  if (s.rules[from] && !s.rules[to]) s.rules[to] = clone(s.rules[from]);
  for (const k of ['queue', 'pending']) if (s.meta[k]?.[from] && !s.meta[k][to]) s.meta[k][to] = clone(s.meta[k][from]);
  return { store: s, report: { from, to, shared } };
}

/**
 * Take a profile's builds out of the store for good (owner-only "Delete data too"). A build that is also in another
 * profile only leaves this one; a build that lived here alone is marked deleted (the journal keeps its history). The
 * profile's rules, list meta and draft go. → { store, report: { profile, deleted: [id], untagged: [id] } }
 */
export function purgeProfile(store, profile, { now = nowIso(), by = '' } = {}) {
  const s = clone(store);
  const report = { profile, deleted: [], untagged: [] };
  for (const b of buildsOf(s, profile, { withDeleted: true })) {
    if (b.profiles.length > 1) { b.profiles = b.profiles.filter((p) => p !== profile); delete b.order[profile]; b.updatedAt = now; report.untagged.push(b.id); continue; }
    if (b.deleted) continue;
    b.deleted = true; b.deletedAt = now; b.updatedAt = now;
    b.notes = [...(b.notes ?? []), { text: `Deleted with build profile "${profile}" (its data was deleted for good).`, at: now, ...(by ? { by } : {}) }];
    report.deleted.push(b.id);
  }
  delete s.rules[profile]; delete s.drafts[profile];
  for (const k of ['queue', 'pending']) if (s.meta[k]) delete s.meta[k][profile];
  return { store: s, report };
}

/** Where a cleanup fix can take an archived build that is really finished, with the proof it has ('' = nowhere). */
function finishedTarget(b) {
  if (P2.isP2(b)) return P2.archivedFromOf(b) === 'landed' ? 'landed' : '';
  for (const to of ['landed']) if (guardStatus({ ...b, status: 'landing' }, to).ok) return to;
  return '';
}
/**
 * Cleanup scan (Brett, Nov 3 2026: "flag archived builds that are actually complete"). Reads only. Findings:
 *   archived-complete   an archived build that finished: its PR merged, or every step done. `to` = the status the fix
 *                       gives it (complete / landed, by the proof on record); `fixable: false` + `why` when
 *                       done-means-merged@1 has no proof to accept (every step done but no merged PR on record)
 *   orphan-profile      a build tagged with a profile that is neither on the list nor restorable; the fix moves it to
 *                       the base profile
 * `known` = every profile id on the list or restorable (omit to skip the orphan check); `profile` limits the scan.
 * → { findings: [{ kind, id, title, profiles, status, fixable, to, why, evidence }], counts }
 */
export function cleanupScan(store, { profile = '', known = null } = {}) {
  const findings = [];
  const ok = known ? new Set(known) : null;
  for (const b of store?.builds ?? []) {
    if (b.deleted || (profile && !b.profiles.includes(profile))) continue;
    const base = { id: b.id, title: b.title, profiles: [...b.profiles], status: b.status };
    if (b.status === 'archived') {
      const steps = b.steps.filter((x) => !x.skip);
      const allDone = steps.length > 0 && steps.every((x) => x.done);
      const merged = !!(str(b.mergedAt) || normLanded(b.landed)?.mergedAt || P2.archivedFromOf(b) === 'landed');
      if (merged || allDone) {
        const to = finishedTarget(b);
        const g = to ? null : guardStatus({ ...b, status: 'landing' }, 'landed');
        findings.push({ kind: 'archived-complete', ...base, evidence: merged ? 'merged' : 'steps-done', fixable: !!to, to, why: to ? '' : P2.isP2(b) ? 'archived before it landed: it returns only to the status it was archived from' : g.why });
      }
    }
    if (ok) {
      const lost = b.profiles.filter((p) => !ok.has(p));
      if (lost.length) findings.push({ kind: 'orphan-profile', ...base, evidence: lost.join(', '), fixable: true, to: BASE_PROFILE, why: '' });
    }
  }
  const counts = {}; for (const f of findings) counts[f.kind] = (counts[f.kind] ?? 0) + 1;
  return { findings, counts, fixable: findings.filter((f) => f.fixable).length };
}
/**
 * Apply the cleanup scan's fixes (`ids` limits them; `kinds` too). An archived build goes to the status its proof
 * allows; an orphan's unknown profiles are replaced by the base profile. → { store, report: { fixed: [{ kind, id, to }], left } }
 */
export function cleanupFix(store, { ids = null, kinds = null, profile = '', known = null, now = nowIso(), by = 'cleanup' } = {}) {
  const s = clone(store);
  const want = ids ? new Set(ids) : null;
  const scan = cleanupScan(s, { profile, known });
  const fixed = []; const touched = new Set();
  for (const f of scan.findings) {
    if (!f.fixable || (want && !want.has(f.id)) || (kinds && !kinds.includes(f.kind))) continue;
    const b = s.builds.find((x) => x.id === f.id);
    if (f.kind === 'archived-complete') {
      b.status = f.to; b.builtAt = b.builtAt || str(b.mergedAt, 40) || now;
      b.notes = [...(b.notes ?? []), { text: `Cleanup: it was archived but it is finished (${f.evidence === 'merged' ? 'its PR merged' : 'every step done'}): archived → ${f.to}.`, at: now, by }];
    } else if (f.kind === 'orphan-profile') {
      const ok = new Set(known);
      const lost = b.profiles.filter((p) => !ok.has(p));
      for (const p of lost) delete b.order[p];
      b.profiles = [...new Set([...b.profiles.filter((p) => ok.has(p)), BASE_PROFILE])];
      if (!Number.isFinite(b.order[BASE_PROFILE])) { b.order[BASE_PROFILE] = nextOrder(s, BASE_PROFILE); touched.add(BASE_PROFILE); }
      if (!b.fromProfile) b.fromProfile = lost[0];
      b.notes = [...(b.notes ?? []), { text: `Cleanup: build profile "${lost.join('", "')}" no longer exists: moved to "${BASE_PROFILE}".`, at: now, by }];
    }
    b.updatedAt = now;
    fixed.push({ kind: f.kind, id: f.id, to: f.to });
  }
  for (const p of touched) renumber(s, p);
  return { store: s, report: { fixed, left: scan.findings.length - fixed.length } };
}

// ------------------------------------------------------------------ store self-check (builds@1)

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;
const BUILD_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/**
 * Is this a builds@1 store? `normalizeStore` coerces anything into shape and never says what was wrong; this names it,
 * so a corrupt or hand-edited store is caught (builds-store.mjs verify, check-builds-store, CI) instead of silently
 * "repaired". Checks what the normalizer promises plus the invariants: unique build ids, unique live step uids across the
 * store (a harvested step keeps its uid and leaves its source), an order in every profile a build belongs to, and only
 * Fable / Opus steps (model policy). Returns { ok, errors: [{ path, message }] }.
 */
export function validateStore(store) {
  const errors = []; const err = (path, message) => { errors.push({ path, message }); };
  if (!store || typeof store !== 'object' || Array.isArray(store)) return { ok: false, errors: [{ path: 'store', message: 'the store must be a JSON object' }] };
  if (store.$axf !== SCHEMA) err('$axf', `must be "${SCHEMA}"`);
  if (!Number.isInteger(store.rev) || store.rev < 0) err('rev', 'must be a whole number');
  if (store.updatedAt && !ISO.test(store.updatedAt)) err('updatedAt', 'is not an ISO timestamp');
  for (const k of ['rules', 'meta', 'drafts']) if (store[k] !== undefined && (typeof store[k] !== 'object' || store[k] === null || Array.isArray(store[k]))) err(k, 'must be an object');
  if (!Array.isArray(store.builds)) { err('builds', 'must be a list'); return { ok: false, errors }; }
  const ids = new Set(); const uids = new Map();
  store.builds.forEach((b, i) => {
    const at = `builds[${i}]${typeof b?.id === 'string' ? `(${b.id})` : ''}`;
    if (!b || typeof b !== 'object') return err(at, 'must be an object');
    if (typeof b.id !== 'string' || !BUILD_ID.test(b.id)) err(`${at}.id`, 'is missing or not an id');
    else if (ids.has(b.id)) err(`${at}.id`, `"${b.id}" appears twice (one record per build)`); else ids.add(b.id);
    if (typeof b.title !== 'string' || !b.title.trim()) err(`${at}.title`, 'is missing');
    if (!STATUSES.includes(b.status)) err(`${at}.status`, `"${b.status}" is not one of ${STATUSES.join(', ')}`);
    if (!Array.isArray(b.profiles) || !b.profiles.length || b.profiles.some((p) => typeof p !== 'string' || !p)) err(`${at}.profiles`, 'needs at least one profile id');
    else for (const p of b.profiles) if (!Number.isFinite(b.order?.[p])) err(`${at}.order.${p}`, 'is missing: a build has an order in every profile it belongs to');
    if (!BUILD_KINDS.includes(b.kind)) err(`${at}.kind`, `must be one of ${BUILD_KINDS.join(', ')}`);
    // rule 25 fields: all optional; when present they are what the normaliser writes
    if (b.kind === 'agent-job' && (typeof b.jobType !== 'string' || !b.jobType.trim())) err(`${at}.jobType`, 'an agent-job names its job type');
    for (const k of ['jobType', 'queuedBy', 'queuedSaid', 'changedBy', 'waitingOn']) if (b[k] !== undefined && (typeof b[k] !== 'string' || !b[k].trim())) err(`${at}.${k}`, 'is a non-empty string or absent');
    for (const k of ['queuedAt', 'startedAt', 'finishedAt']) if (b[k] !== undefined && !isoStr(b[k])) err(`${at}.${k}`, 'is a timestamp or absent');
    if (b.cost !== undefined && !sameJson(normCost(b.cost), b.cost)) err(`${at}.cost`, 'is { predictedUsd, actualUsd } (amounts from 0) or absent');
    if (b.rebuild !== undefined) {
      if (!sameJson(normRebuild(b.rebuild), b.rebuild)) err(`${at}.rebuild`, 'is { of, shots } (a build id, a list of shots) or absent');
      else if (b.rebuild.of === b.id) err(`${at}.rebuild.of`, 'a build never rebuilds itself');
    }
    if (b.landed !== undefined && b.landed !== null && typeof b.landed === 'object') {
      if (b.landed.installOk !== undefined && typeof b.landed.installOk !== 'boolean') err(`${at}.landed.installOk`, 'is true or false once the install check ran, and absent before');
      if (b.landed.installedAt !== undefined && !isoStr(b.landed.installedAt)) err(`${at}.landed.installedAt`, 'is a timestamp or absent');
    }
    if (!Number.isInteger(b.rev) || b.rev < 1) err(`${at}.rev`, 'must be a whole number from 1');
    for (const k of ['createdAt', 'updatedAt']) if (typeof b[k] !== 'string' || !ISO.test(b[k])) err(`${at}.${k}`, 'is not an ISO timestamp');
    if (b.deleted === true && !ISO.test(b.deletedAt ?? '')) err(`${at}.deletedAt`, 'a deleted build says when');
    if (b.status === REJECTED_STATUS && !normRejection(b.rejection)) err(`${at}.rejection`, 'a rejected build says why (build-id@1)');
    // demo-build@1: the tag and the id prefix always agree (absent on every other build)
    if (b.demo !== undefined && b.demo !== true) err(`${at}.demo`, 'is true on a demo build and absent otherwise');
    if (b.demo === true && !isDemoId(b.id)) err(`${at}.demo`, `a demo build's id starts with ${DEMO_PREFIX}`);
    if (b.demo !== true && isDemoId(b.id)) err(`${at}.demo`, `a ${DEMO_PREFIX} build carries demo: true`);
    if (!Array.isArray(b.notes) || b.notes.some((n) => !n || typeof n.text !== 'string')) err(`${at}.notes`, 'must be a list of { text, at }');
    // build-watchdog@1: optional; when present, every record is a watchdog-recovery@1 (an action, a time, a known cause)
    if (b.recoveries !== undefined) {
      if (!Array.isArray(b.recoveries) || !b.recoveries.length) err(`${at}.recoveries`, 'is absent until the watchdog fixed the build, then a non-empty list');
      else b.recoveries.forEach((r, j) => { const x = normRecovery(r); if (!x) err(`${at}.recoveries[${j}]`, 'is not a watchdog-recovery@1 (needs at, a known action, a cause)'); else if (x.cause === 'unknown' && r.cause !== 'unknown') err(`${at}.recoveries[${j}].cause`, `"${r.cause}" is not a watchdog cause`); });
    }
    // fix-pr@1: both optional; a fix build names its original and the attempt, a link names its fix build, attempt and a known state
    if (b.fixMergeFailure !== undefined && !normFixMergeFailure(b.fixMergeFailure)) err(`${at}.fixMergeFailure`, 'is { at, mergeSha, revertSha, failed, fixBuild } once a merge right after a fix was reverted, and absent otherwise');
    if (b.status === FIX_MERGE_FAILED && !normFixMergeFailure(b.fixMergeFailure)) err(`${at}.fixMergeFailure`, `a ${FIX_MERGE_FAILED} build carries its record`);
    if (b.fixMergeFailure !== undefined && normFixMergeFailure(b.fixMergeFailure)?.fixBuild === b.id) err(`${at}.fixMergeFailure.fixBuild`, 'a build is never its own fix build');
    if (b.fixFor !== undefined && !normFixFor(b.fixFor)) err(`${at}.fixFor`, 'is { build, attempt, failedHead, failedChecks } on a fix build and absent otherwise');
    if (b.fixFor !== undefined && normFixFor(b.fixFor)?.build === b.id) err(`${at}.fixFor.build`, 'a fix build never fixes itself');
    if (b.fixPrs !== undefined) {
      if (!Array.isArray(b.fixPrs) || !b.fixPrs.length) err(`${at}.fixPrs`, 'is absent until a fix PR is opened, then a non-empty list');
      else b.fixPrs.forEach((l, j) => { if (!normFixPr(l)) err(`${at}.fixPrs[${j}]`, 'is not a fix link (needs build and attempt)'); else if (!FIX_LINK_STATES.includes(l.state)) err(`${at}.fixPrs[${j}].state`, `"${l.state}" is not one of ${FIX_LINK_STATES.join(', ')}`); });
    }
    if (!Array.isArray(b.steps)) return err(`${at}.steps`, 'must be a list');
    const sids = new Set();
    b.steps.forEach((s, j) => {
      const sa = `${at}.steps[${j}]`;
      if (!s || typeof s !== 'object') return err(sa, 'must be an object');
      if (typeof s.id !== 'string' || !s.id) err(`${sa}.id`, 'is missing'); else if (sids.has(s.id)) err(`${sa}.id`, `"${s.id}" appears twice in the build`); else sids.add(s.id);
      if (typeof s.uid !== 'string' || !s.uid) err(`${sa}.uid`, 'is missing'); else if (uids.has(s.uid)) err(`${sa}.uid`, `"${s.uid}" is also a live step of ${uids.get(s.uid)}`); else uids.set(s.uid, at);
      if (!MODELS.includes(s.model)) err(`${sa}.model`, `"${s.model}" is not one of ${MODELS.join(', ')} (model policy: Opus or Fable, never Sonnet)`);
      if (typeof s.text !== 'string' || !s.text.trim()) err(`${sa}.text`, 'is missing');
      if (!Number.isInteger(s.rev) || s.rev < 1) err(`${sa}.rev`, 'must be a whole number from 1');
      for (const k of ['startedAt', 'finishedAt', 'lastSeenAt']) if (s[k] !== undefined && !isoStr(s[k])) err(`${sa}.${k}`, 'is a timestamp or absent');
      for (const k of ['changedBy', 'lastFailure']) if (s[k] !== undefined && (typeof s[k] !== 'string' || !s[k].trim())) err(`${sa}.${k}`, 'is a non-empty string or absent');
      if (s.tries !== undefined && (!Number.isInteger(s.tries) || s.tries < 1)) err(`${sa}.tries`, 'is a whole number from 1 or absent');
      if (s.cost !== undefined && !sameJson(normCost(s.cost), s.cost)) err(`${sa}.cost`, 'is { predictedUsd, actualUsd } (amounts from 0) or absent');
      if (s.after !== undefined) {
        if (!Array.isArray(s.after) || s.after.some((x) => typeof x !== 'string' || !x)) err(`${sa}.after`, 'must be a list of step ids');
        else for (const x of s.after) { if (x === s.id) err(`${sa}.after`, 'a step never waits on itself'); else if (!b.steps.some((o) => o?.id === x)) err(`${sa}.after`, `"${x}" is not a step of this build`); }
      }
      if (s.dependsOn !== undefined) err(`${sa}.dependsOn`, 'is an input alias: the store keeps the list as `after`');
      if (s.parallel !== undefined && !PARALLEL_MODES.includes(s.parallel)) err(`${sa}.parallel`, `"${s.parallel}" is not one of ${PARALLEL_MODES.join(', ')}`);
      if (s.claim !== undefined && s.claim !== null) {
        if (typeof s.claim !== 'object' || typeof s.claim.runId !== 'string' || !s.claim.runId) err(`${sa}.claim`, 'must be { runId, slot, account, branch, at, model, expiresAt } or absent');
        else if (s.done === true || s.skip === true) err(`${sa}.claim`, 'a done or skipped step carries no claim');
        else if (s.claim.model && s.claim.model !== s.model) err(`${sa}.claim.model`, `"${s.claim.model}" is not the step's pinned model ${s.model}`);
      }
    });
    for (const cyc of dependencyCycles(b)) err(`${at}.steps`, `dependency cycle: ${cyc.join(' → ')}`);
  });
  return { ok: !errors.length, errors };
}

/**
 * Cycles in a build's step dependencies (the resolved graph: `after` lists plus the implicit "previous step" of steps
 * without one, so `s2.after = [s3]` with a plain `s3` is a cycle). [] = none. Each cycle once, as the ids on it.
 */
export function dependencyCycles(b) {
  const steps = Array.isArray(b?.steps) ? b.steps.filter((s) => s && typeof s === 'object') : [];
  const deps = new Map(steps.map((s) => [s.id, dependsOn({ steps }, s)]));
  const state = new Map(); const out = []; const seen = new Set();
  const walk = (id, path) => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'open') { const cyc = [...path.slice(path.indexOf(id)), id]; const key = [...cyc].sort().join(','); if (!seen.has(key)) { seen.add(key); out.push(cyc); } return; }
    state.set(id, 'open');
    for (const d of deps.get(id) ?? []) walk(d, [...path, id]);
    state.set(id, 'done');
  };
  for (const s of steps) walk(s.id, []);
  return out;
}

/**
 * Store-level data versions (`meta.versions`): { <change>: { version, at, by } }, written once by the migration that
 * introduces the change, so the journal line of that write records it. Absent = no versioned change applied yet.
 */
function normVersions(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out = {};
  for (const [k, x] of Object.entries(v)) if (/^[a-zA-Z][\w-]{0,40}$/.test(k) && Number.isInteger(x?.version) && x.version > 0) out[k] = { version: x.version, at: str(x.at, 40), by: str(x.by, 60) };
  return Object.keys(out).length ? { versions: out } : {};
}

// ------------------------------------------------------------------ build-id@1: one id for the plan and its build

/** One build ID (build-id@1): the data version the migration stamps. */
export const BUILD_ID_VERSION = 1;
/** When the one-id rule started on this store ('' = not yet): builds created before it are legacy. */
export const buildIdSince = (store) => str(store?.meta?.versions?.buildId?.at, 40);

/**
 * The one-id migration (Nov 30 2026). No record is rewritten and no id changes: a build sent from Plan Studio already
 * carries the id its plan was given, so plan and build share it; what was a second id (`planRef`: the plan tree item or
 * plan feature) stays on the records that have one as a read-only alias, resolved on read (findBuild). The migration
 * stamps meta.versions.buildId once, which makes the write a journalled change and marks the moment the rule starts:
 * every build that exists then gets a `legacy` provenance record (framework/cli/build-id.mjs migrateLegacy), every
 * build after it needs an id from the maker. → { store, report }
 */
export function migrateBuildId(store, { now = nowIso(), by = 'migration' } = {}) {
  const s = normalizeStore(store);
  const prev = s.meta.versions?.buildId?.version ?? 0;
  const stamped = prev < BUILD_ID_VERSION;
  if (stamped) s.meta.versions = { ...(s.meta.versions ?? {}), buildId: { version: BUILD_ID_VERSION, at: now, by: str(by, 60) } };
  const withRef = s.builds.filter((b) => b.planRef);
  return { store: s, report: { builds: s.builds.length, sharedId: s.builds.length - withRef.filter((b) => b.planRef !== b.id).length, aliasKept: withRef.filter((b) => b.planRef !== b.id).length, badIds: s.builds.filter((b) => !isBuildId(b.id) && !isBuildId(b.alias ?? '')).map((b) => b.id), stamped, since: buildIdSince(s), version: BUILD_ID_VERSION } };
}

/**
 * The store's part of build-id@1 on every write (withStore), pure. → { store, refused: [{ id, from, to, why }] }
 *  - `planRef` is read-only: a record keeps the one it had; a record that did not exist before may only name its own id
 *    (a plan epic) and anything else is dropped: a build has one id.
 *  - `rejected` is sticky: a rejected build leaves that status only when a person un-rejects it (`unreject: true`, set by
 *    the personOnly action), and it keeps its `rejection` until then. A soft delete is still allowed.
 *  - a build that becomes `rejected` carries a `rejection`; without one the move is refused.
 */
export function enforceBuildId(before, after, { unreject = false } = {}) {
  const old = new Map((before?.builds ?? []).map((b) => [b.id, b]));
  const refused = [];
  const builds = (after?.builds ?? []).map((b) => {
    const prev = old.get(b.id);
    let next = b;
    if (prev ? str(b.planRef) !== str(prev.planRef) : (str(b.planRef) && b.planRef !== b.id)) {
      refused.push({ id: b.id, from: str(prev?.planRef), to: str(b.planRef), field: 'planRef', why: prev ? 'planRef is a read-only alias: it never changes' : 'a build has one id: no planRef on a new record' });
      next = { ...next, planRef: str(prev?.planRef) };
    }
    if (prev?.status === REJECTED_STATUS && next.status !== REJECTED_STATUS && !unreject) {
      refused.push({ id: b.id, from: REJECTED_STATUS, to: str(next.status), field: 'status', why: 'a rejected build runs again only when a person un-rejects it' });
      next = { ...next, status: REJECTED_STATUS, rejection: prev.rejection };
      for (const k of ['statusAt', 'statusBy', 'archivedFrom', 'failedFrom', 'statusLog', 'attempt']) { if (k in prev) next[k] = prev[k]; else delete next[k]; }
    } else if (prev?.status === REJECTED_STATUS && next.status === REJECTED_STATUS && !normRejection(next.rejection)) next = { ...next, rejection: prev.rejection };
    else if (next.status === REJECTED_STATUS && !normRejection(next.rejection)) {
      refused.push({ id: b.id, from: str(prev?.status), to: REJECTED_STATUS, field: 'status', why: 'a rejected build says why (rejection)' });
      next = prev ? { ...next, status: prev.status } : { ...next, status: 'pending' };
    } else if (next.status !== REJECTED_STATUS && next.rejection) { next = { ...next }; delete next.rejection; }
    return next;
  });
  return { store: refused.length || builds.some((b, i) => b !== after.builds[i]) ? { ...after, builds } : after, refused };
}

/** Step dependencies (build-pipeline@1): the data version the step-deps migration stamps. */
export const STEP_DEPS_VERSION = 1;

/**
 * The step-dependency migration (Nov 13 2026). Existing builds get NO dependency list: a step without `after` stays
 * implicitly sequential, so every older build keeps running one step at a time. The only rewrite is a stray stored
 * `dependsOn` (an input alias) moved to `after` by normBuild. Stamps meta.versions.stepDeps once, which makes the write
 * a journalled change. Returns { store, report: { builds, steps, withDeps, aliasMoved, stamped, version } }.
 */
export function migrateStepDeps(store, { now = nowIso(), by = 'migration' } = {}) {
  const raw = store && typeof store === 'object' ? store : {};
  let aliasMoved = 0;
  for (const b of Array.isArray(raw.builds) ? raw.builds : []) for (const st of Array.isArray(b?.steps) ? b.steps : []) if (st && st.dependsOn !== undefined) aliasMoved++;
  const s = normalizeStore(raw);
  const prev = s.meta.versions?.stepDeps?.version ?? 0;
  const stamped = prev < STEP_DEPS_VERSION;
  if (stamped) s.meta.versions = { ...(s.meta.versions ?? {}), stepDeps: { version: STEP_DEPS_VERSION, at: now, by: str(by, 60) } };
  const r = stepDepsReport(s);
  return { store: s, report: { builds: s.builds.length, steps: r.steps, withDeps: r.withDeps, aliasMoved, stamped, version: STEP_DEPS_VERSION } };
}

/**
 * What `verify` says about step dependencies: how many builds / steps carry a list, every `after` id that names no step
 * of its build ({ build, step, missing }) and every dependency cycle ({ build, cycle }).
 */
export function stepDepsReport(store) {
  const out = { steps: 0, withDeps: 0, missing: [], cycles: [] };
  for (const b of Array.isArray(store?.builds) ? store.builds : []) {
    const steps = Array.isArray(b?.steps) ? b.steps.filter((x) => x && typeof x === 'object') : [];
    out.steps += steps.length;
    const ids = new Set(steps.map((x) => x.id));
    if (steps.some((x) => explicitAfter(x) !== undefined)) out.withDeps++;
    for (const st of steps) for (const d of explicitAfter(st) ?? []) if (!ids.has(d)) out.missing.push({ build: b.id, step: st.id, missing: d });
    for (const cycle of dependencyCycles(b)) out.cycles.push({ build: b.id, cycle });
  }
  return out;
}

/** Rule 25 fields: the data version the build-fields migration stamps. */
export const BUILD_FIELDS_VERSION = 1;

/**
 * The rule 25 fields migration (Dec 7 2026). Every new field is optional, so an older record reads with its defaults
 * and nothing is filled in that nobody recorded: no install result is made up for a build that landed before the
 * install check existed (`landedUnchecked` counts them). The one rewrite is the kind: an older record says `build`
 * whatever it was, so a build that carries fixFor becomes `fix` and one sent to emergency becomes `emergency`. Stamps
 * meta.versions.buildFields once, which makes the write a journalled change. Idempotent.
 * → { store, report: { builds, kinds, rekinded: [{ id, from, to }], landedUnchecked, stamped, version } }
 */
export function migrateBuildFields(store, { now = nowIso(), by = 'migration' } = {}) {
  const s = normalizeStore(store);
  const rekinded = [];
  for (const b of s.builds) {
    if (b.kind !== 'build') continue;
    const to = defaultKind(b);
    if (to !== 'build') { rekinded.push({ id: b.id, from: b.kind, to }); b.kind = to; }
  }
  const prev = s.meta.versions?.buildFields?.version ?? 0;
  const stamped = prev < BUILD_FIELDS_VERSION;
  if (stamped) s.meta.versions = { ...(s.meta.versions ?? {}), buildFields: { version: BUILD_FIELDS_VERSION, at: now, by: str(by, 60) } };
  const kinds = {}; for (const b of s.builds) kinds[b.kind] = (kinds[b.kind] ?? 0) + 1;
  const landedUnchecked = s.builds.filter((b) => !b.deleted && b.status === 'landed' && typeof b.landed?.installOk !== 'boolean').length;
  return { store: s, report: { builds: s.builds.length, kinds, rekinded, landedUnchecked, stamped, version: BUILD_FIELDS_VERSION } };
}

/** The form written to disk: the default breakdown is left out while it equals the steps (not rearranged). */
export function compactStore(store) {
  return { ...store, builds: store.builds.map(compactBuild) };
}
export function compactBuild(b) {
  if (!b || b.rearranged) return b;
  const { defaultSteps, ...rest } = b;
  return rest;
}

/** Builds of one profile (not deleted), in that profile's order. */
export function buildsOf(store, profile, { withDeleted = false } = {}) {
  return store.builds.filter((b) => b.profiles.includes(profile) && (withDeleted || !b.deleted))
    .sort((a, b) => (a.order[profile] ?? 0) - (b.order[profile] ?? 0) || (a.createdAt < b.createdAt ? -1 : 1));
}
const nextOrder = (store, profile) => buildsOf(store, profile, { withDeleted: true }).reduce((m, b) => Math.max(m, b.order[profile] ?? 0), -1) + 1;
// build-id@1: last of all, a stored planRef (records made before one id; a read alias only)
export const findBuild = (store, id) => store.builds.find((b) => b.id === id) ?? store.builds.find((b) => b.alias && b.alias === id) ?? store.builds.find((b) => b.pendingId && b.pendingId === id) ?? (id ? store.builds.find((b) => b.planRef && b.planRef === id && !b.deleted) ?? store.builds.find((b) => b.planRef && b.planRef === id) : null) ?? null;
export { resolveBuild };
/**
 * build-id@1: the ONE record a status belongs to. The build with this id (or, for a build made before the 40-character
 * rule, this alias: the same build under its short name), never a build that merely mentions the name as the pending
 * item it came from or the plan it was sent from. Every status writer (withBuild, setFlowStatus, the lander's link,
 * run-end, shipped) looks its build up with this; findBuild stays for reading a name a person typed.
 */
export const buildById = (store, id) => (typeof id === 'string' && id ? store.builds.find((b) => b.id === id) ?? store.builds.find((b) => b.alias && b.alias === id) ?? null : null);

/** A record's content without bookkeeping, to tell whether a write really changed it. */
const content = (b) => JSON.stringify({ ...b, rev: 0, updatedAt: '', steps: b.steps.map((s) => ({ ...s, rev: 0, updatedAt: '' })), defaultSteps: b.defaultSteps.map((s) => ({ ...s, rev: 0, updatedAt: '' })) });
const stepContent = (s) => JSON.stringify({ ...s, rev: 0, updatedAt: '' });

/**
 * Compare two stores: which builds were added, changed or deleted. Bumps rev on changed builds and steps in `after`
 * (in place) and returns the journal changes [{ id, op, before, after }]. The IO layer appends them to the journal.
 */
export function diffStores(before, after, now = nowIso()) {
  const old = new Map(before.builds.map((b) => [b.id, b]));
  const changes = [];
  for (const b of after.builds) {
    const o = old.get(b.id);
    if (!o) { changes.push({ id: b.id, op: 'add', before: null, after: b }); continue; }
    if (content(o) === content(b)) continue;
    const os = new Map(o.steps.map((s) => [s.uid, s]));
    for (const s of b.steps) { const x = os.get(s.uid); if (x && stepContent(x) !== stepContent(s)) { s.rev = x.rev + 1; s.updatedAt = now; } }
    b.rev = o.rev + 1;
    changes.push({ id: b.id, op: b.deleted && !o.deleted ? 'delete' : !b.deleted && o.deleted ? 'restore' : 'change', before: o, after: b });
  }
  for (const o of before.builds) if (!after.builds.some((b) => b.id === o.id)) {
    // never drop a record: put it back, soft-deleted
    const keep = { ...clone(o), deleted: true, deletedAt: now, rev: o.rev + 1 };
    after.builds.push(keep);
    changes.push({ id: o.id, op: 'delete', before: o, after: keep });
  }
  return changes;
}

// ------------------------------------------------------------------ status helpers

/**
 * Does the builds@1 store derive this build's status (from its steps, the Pending list, the plan)? Never for a
 * Pipeline 2.0 build: its flow owns the status (pipeline-2@1), and a derived `running` / `landing` / `landed` there was
 * only ever refused by the guard. Every derivation site in this file asks here first.
 */
export const ownsStatus = (b) => !!b && !P2.isP2(b);
/** Refuse a step edit (divide, harvest, restore default) on a Pipeline 2.0 build whose steps are fixed, with the reason. */
function stepsEditable(b) { const why = P2.stepsEditRefusal(b); if (why) throw Object.assign(new Error(why), { code: 'steps-locked' }); }

/** Pending status for a build. */
export function pendingStatusOf(b) {
  const own = b.pending?.status;
  if (b.status === 'archived') return own || 'complete';
  if (FINISHED.includes(b.status)) return 'complete';
  if (b.status === 'failed') return 'failed';
  if (b.status === 'blocked' && (own === 'unsafe' || own === 'broken')) return own;
  return 'pending';
}
export function orchStatusOfPending(st) {
  return { complete: 'landed', failed: 'failed', broken: 'blocked', unsafe: 'blocked' }[st] ?? null;
}
const PLAN_TO_STATUS = { built: 'landed', 'in-progress': 'running', partial: 'running', planned: 'pending', placeholder: 'pending', blocked: 'blocked', dropped: 'archived' };
export const statusOfPlan = (s) => PLAN_TO_STATUS[s] ?? 'pending';

// ------------------------------------------------------------------ progress (live progress bars)

export function buildProgress(b) {
  const steps = b.steps.filter((s) => !s.skip);
  const total = steps.length;
  const done = steps.filter((s) => s.done).length;
  const finished = [...FINISHED, 'archived'].includes(b.status);
  const pct = total ? Math.round((done / total) * 100) : finished ? 100 : 0;
  const active = b.status === 'running' || (done > 0 && done < total && !finished);
  return { total, done, pct, active, status: b.status };
}
/** One profile's progress: steps done over all steps of builds still on the list (archived builds left out). */
export function profileProgress(store, profile) {
  const list = buildsOf(store, profile).filter((b) => b.status !== 'archived');
  let total = 0; let done = 0; let active = false; let complete = 0;
  for (const b of list) {
    const p = buildProgress(b);
    if (p.total) { total += p.total; done += p.done; } else { total += 1; done += FINISHED.includes(b.status) ? 1 : 0; }
    if (p.active) active = true;
    if (FINISHED.includes(b.status)) complete += 1;
  }
  return { builds: list.length, complete, total, done, pct: total ? Math.round((done / total) * 100) : 0, active };
}

/**
 * What the console's overview, build queue and plan reads show next to the plan (auto-land s5, Nov 3 2026: the console
 * said 0 while builds ran, because it counted only plan features and plan-epic queue steps, and the Angel / Urgent
 * profiles have orchestrator builds but no plan epics). Every profile's builds from the one store, the active
 * profile's builds with work left, and every running build.
 */
export function storeSummary(store, profile) {
  const live = (store?.builds ?? []).filter((b) => !b.deleted);
  const byStatus = {}; for (const b of live) byStatus[b.status] = (byStatus[b.status] ?? 0) + 1;
  const profiles = [...new Set(live.flatMap((b) => b.profiles ?? []))].sort();
  const row = (b) => { const p = buildProgress(b); return { id: b.id, title: b.title, status: b.status, profiles: b.profiles ?? [], stepsDone: p.done, steps: p.total, branch: b.branch || '', pr: b.pr || '' }; };
  const left = buildsOf({ builds: live }, profile).filter((b) => !['landed', 'archived'].includes(b.status));
  return {
    profile, total: live.length, byStatus,
    byProfile: Object.fromEntries(profiles.map((id) => [id, profileProgress({ builds: live }, id)])),
    running: live.filter((b) => b.status === 'running').map(row).slice(0, 60),
    active: left.map(row).slice(0, 100), activeCount: left.length,
  };
}

// ------------------------------------------------------------------ orchestrator@1 projection

const orchStep = (s) => { const o = {}; for (const k of ORCH_STEP_KEYS) o[k] = s[k]; o.uid = s.uid; if (s.title) o.title = s.title; if (s.createdAt) o.createdAt = s.createdAt; for (const k of ORCH_STEP_OPTIONAL) if (s[k] !== undefined && s[k] !== null) o[k] = clone(s[k]); return o; };
const orchBuild = (b) => { const o = {}; for (const k of ORCH_BUILD_KEYS) if (b[k] !== undefined) o[k] = k === 'steps' ? b.steps.map(orchStep) : clone(b[k]); return o; };

export function projectOrchestrator(store, profile) {
  return { $axf: 'orchestrator@1', updatedAt: store.updatedAt, rules: { ...DEFAULT_RULES, ...(store.rules[profile] ?? {}) }, builds: buildsOf(store, profile).map(orchBuild) };
}

/** Steps of an updated build: matched to the old records by uid, else id, else text; unmatched old ones are kept as removed. */
function mergeSteps(rec, incoming, now, by, why) {
  const byUid = new Map(rec.steps.map((s) => [s.uid, s]));
  const byId = new Map(rec.steps.map((s) => [s.id, s]));
  const used = new Set();
  const out = incoming.map((x, i) => {
    const old = (x.uid && byUid.get(x.uid)) || (!used.has(byId.get(x.id)?.uid) && byId.get(x.id)) || rec.steps.find((s) => !used.has(s.uid) && plain(s.text) === plain(x.text)) || null;
    if (old) used.add(old.uid);
    const base = old ?? { uid: newUid(), createdAt: now };
    return normStep({ ...base, ...x, uid: base.uid, title: x.title ?? base.title, origin: base.origin, rev: base.rev, createdAt: base.createdAt, updatedAt: base.updatedAt, fm: x.fm ?? base.fm }, i);
  });
  for (const s of rec.steps) if (!used.has(s.uid)) rec.removedSteps.push({ step: s, at: now, why, by });
  rec.steps = out;
}

/** Follow orchestrator edits in the default snapshot until the Steps view has rearranged the build. */
function followDefault(rec, now) { if (!rec.rearranged) { rec.defaultSteps = rec.steps.map((s) => ({ ...s })); rec.defaultAt = rec.steps.length ? (rec.defaultAt || now) : ''; } }

/** Take an orchestrator@1 state (after a change) back into the store for one profile. */
export function absorbOrchestrator(store, profile, orch, { now = nowIso(), by = 'orchestrator', newerOnly = false } = {}) {
  const s = clone(store);
  if (orch.rules && !newerOnly) s.rules[profile] = { ...DEFAULT_RULES, ...orch.rules };
  const ids = new Set();
  (orch.builds ?? []).forEach((ob, i) => {
    ids.add(ob.id);
    let rec = s.builds.find((b) => b.id === ob.id);
    // a file written outside the store (an old checkout, a merge): only builds it has NEWER than the store come in
    if (newerOnly && rec && !(str(ob.updatedAt) > str(rec.updatedAt))) return;
    if (!rec) {
      rec = normBuild({ ...ob, profiles: [profile], order: { [profile]: nextOrder(s, profile) } }, { now });
      rec.steps = ob.steps.map((x, k) => normStep({ ...x, uid: x.uid || newUid() }, k, { now }));
      rec.defaultSteps = rec.steps.map((x) => ({ ...x })); rec.defaultAt = rec.steps.length ? now : '';
      s.builds.push(rec);
      return;
    }
    if (rec.deleted) { rec.deleted = false; rec.deletedAt = ''; }
    if (!rec.profiles.includes(profile)) { rec.profiles.push(profile); rec.order[profile] = nextOrder(s, profile); }
    for (const k of ORCH_BUILD_KEYS) if (k !== 'steps' && k !== 'id' && k !== 'origin' && k !== 'demo' && k !== 'flow' && ob[k] !== undefined) rec[k] = clone(ob[k]); // demo, flow: read-only
    { const og = mergeOrigin(ob.origin, rec.origin); if (og) rec.origin = og; } // his words are never lost on a write
    mergeSteps(rec, ob.steps ?? [], now, by, 'removed in the orchestrator');
    followDefault(rec, now);
    if (!newerOnly) rec.order[profile] = i;
  });
  // the projection's order is the profile's new order; builds not in the projection were removed there
  // (never for a foreign file: it may simply be older than the store)
  if (!newerOnly) for (const b of buildsOf(s, profile)) if (!ids.has(b.id)) {
    if (b.profiles.length > 1) { b.profiles = b.profiles.filter((p) => p !== profile); delete b.order[profile]; }
    else { b.deleted = true; b.deletedAt = now; }
  }
  renumber(s, profile);
  s.updatedAt = now;
  return s;
}

function renumber(s, profile) { buildsOf(s, profile).forEach((b, i) => { b.order[profile] = i; }); }

// ------------------------------------------------------------------ pending@1 projection

/** The pending item that shows build `b` (pending = a status of the build). */
export function itemOfBuild(b, now = nowIso()) {
  const p = b.pending ?? {};
  const prefix = p.prefixSteps !== false;
  const status = pendingStatusOf(b);
  const next = b.steps.find((s) => !s.done && !s.skip) ?? b.steps[b.steps.length - 1];
  const at = p.stepAt ?? {};
  const item = {
    priority: effectivePriority(b),
    id: b.pendingId || b.id, title: b.title, detail: b.detail,
    model: p.model === 'Sonnet' && !b.steps.length ? 'Sonnet' : next ? stepModel(next.model) : (p.model || 'Opus'),
    status,
    notes: b.notes.map((n) => ({ text: n.text, at: n.at })), // a note without a date keeps none (exports stay byte-stable)
    subPrompts: b.steps.map((s) => ({
      text: prefix ? `[${stepModel(s.model)}] ${plain(s.text)}` : s.text,
      at: at[s.uid] ?? (s.createdAt || b.createdAt || now),
      ...(s.estimate ? { estimate: s.estimate } : {}),
      ...(s.done ? { done: true, doneAt: s.doneAt || b.updatedAt || now } : {}),
      ...(s.skip ? { skip: true } : {}),
      ...(s.fm ? { fm: s.fm } : {}),
    })),
    createdAt: p.createdAt || b.createdAt || now,
    builtAt: status === 'complete' ? (b.builtAt || p.builtAt || b.updatedAt || now) : '',
    updatedAt: b.updatedAt || now,
    source: p.source || b.source || 'console',
  };
  if (p.planId || b.planRef) item.planId = p.planId || b.planRef;
  if (p.estimate) item.estimate = p.estimate;
  if (b.origin) item.origin = clone(b.origin);
  if (b.demo === true) item.demo = true; // demo-build@1: the Pending list marks it demo-only
  return item;
}

/** JSON with sorted keys: two items are the same whatever order their fields were written in. */
function canon(v) { return JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x)); }

/** Which builds the Pending list shows: every build of the profile except plan epics with no pending record and recovered ones. */
const onPendingList = (b) => (b.kind !== 'epic' || !!b.pending) && !b.pending?.recovered; // recovered-from-history builds stay archived, off the list

export function projectPending(store, profile) {
  const m = store.meta.pending?.[profile] ?? {};
  return { $axf: 'pending@1', updatedAt: m.updatedAt || store.updatedAt, artifact: m.artifact || '', items: buildsOf(store, profile).filter(onPendingList).map((b) => itemOfBuild(b)) };
}

/** A build made from a pending item (migration and new items added on the Pending side). */
export function buildFromItem(it, profile, { now = nowIso(), seed = '', order = 0, file = '' } = {}) {
  const done = it.status === 'complete';
  const subs = Array.isArray(it.subPrompts) ? it.subPrompts : [];
  const prefixSteps = subs.some((p) => PREFIX.test(str(p.text)));
  const b = normBuild({
    id: it.id, title: it.title, detail: it.detail, status: orchStatusOfPending(it.status) ?? 'pending', source: it.source || 'pending', pendingId: it.id, origin: it.origin,
    createdAt: it.createdAt || now, updatedAt: it.updatedAt || now, builtAt: done ? it.builtAt || now : '', notes: it.notes ?? [],
    profiles: [profile], order: { [profile]: order },
    steps: subs.map((p, k) => ({
      id: `s${k + 1}`, text: prefixSteps ? plain(p.text) : str(p.text), model: stepModel(PREFIX.exec(str(p.text))?.[1] ?? it.model), estimate: str(p.estimate),
      done: p.done === true, doneAt: p.done === true ? p.doneAt || it.builtAt || now : '', skip: p.skip === true, fm: p.fm,
      createdAt: p.at || it.createdAt || now,
    })),
  }, { now, seed: seed ? `${seed}/pending` : '' });
  b.pending = pendingMeta(it, b, prefixSteps);
  if (file) b.legacy.push({ file, profile, id: it.id });
  return b;
}
function pendingMeta(it, b, prefixSteps) {
  const stepAt = {};
  (it.subPrompts ?? []).forEach((p, k) => { if (b.steps[k]) stepAt[b.steps[k].uid] = str(p.at); }); // '' kept: the item had no date
  return {
    model: MODELS.includes(it.model) || it.model === 'Sonnet' ? it.model : 'Opus', status: str(it.status) || 'pending', estimate: str(it.estimate),
    source: str(it.source), planId: str(it.planId), createdAt: str(it.createdAt), builtAt: str(it.builtAt), prefixSteps, stepAt,
  };
}

/**
 * Take a pending@1 state (after a change) back into the store. `change` = the pending action applied (a removal
 * deletes the build softly). Items that equal their build's projection are left alone.
 */
export function absorbPending(store, profile, pending, change = null, { now = nowIso(), newerOnly = false } = {}) {
  const s = clone(store);
  const shown = new Map(buildsOf(s, profile).filter(onPendingList).map((b) => [b.pendingId || b.id, b]));
  if (pending.artifact !== undefined || pending.updatedAt) s.meta.pending[profile] = { artifact: str(pending.artifact), updatedAt: str(pending.updatedAt) };
  const seen = new Set();
  for (const it of pending.items ?? []) {
    seen.add(it.id);
    let b = shown.get(it.id) ?? s.builds.find((x) => x.id === it.id || x.pendingId === it.id);
    if (!b) { s.builds.push(buildFromItem(it, profile, { now, order: nextOrder(s, profile) })); continue; }
    if (newerOnly && !(str(it.updatedAt) > str(b.updatedAt))) continue;
    if (b.deleted) { b.deleted = false; b.deletedAt = ''; }
    if (!b.profiles.includes(profile)) { b.profiles.push(profile); b.order[profile] = nextOrder(s, profile); }
    const shownItem = itemOfBuild(b, now);
    if (canon({ ...shownItem, demo: undefined }) === canon({ ...it, demo: undefined })) continue; // demo: a read-only mark, never a change
    const prefix = b.pending?.prefixSteps ?? (it.subPrompts ?? []).some((p) => PREFIX.test(str(p.text)));
    b.title = str(it.title, 300) || b.title;
    b.detail = str(it.detail, 8000);
    { const og = mergeOrigin(it.origin, b.origin); if (og) b.origin = og; }
    if (it.status !== shownItem.status && ownsStatus(b)) { // only a real status change on the Pending side moves the build
      const st = orchStatusOfPending(it.status);
      if (st) { if (st !== b.status) { b.status = st; b.builtAt = st === 'landed' ? it.builtAt || now : ''; } }
      else if (['built', 'landing', 'landed', 'failed', 'escalated', 'blocked', 'archived'].includes(b.status) && it.status === 'pending') { b.status = b.steps.some((x) => x.done) ? 'running' : 'pending'; b.builtAt = ''; }
    }
    const incoming = (it.subPrompts ?? []).map((p, k) => {
      const t = prefix ? plain(p.text) : str(p.text);
      const old = b.steps.find((x) => (prefix ? plain(x.text) : x.text) === t) ?? ((it.subPrompts.length === b.steps.length) ? b.steps[k] : null);
      return { ...(old ?? {}), id: old?.id ?? `s${b.steps.length + k + 1}`, text: t, model: stepModel(PREFIX.exec(str(p.text))?.[1] ?? old?.model ?? it.model), estimate: str(p.estimate) || old?.estimate || '', done: p.done === true, doneAt: p.done === true ? p.doneAt || old?.doneAt || now : '', skip: p.skip === true, fm: p.fm };
    });
    mergeSteps(b, incoming, now, 'pending', 'removed on the Pending list');
    followDefault(b, now);
    const notes = [...b.notes];
    for (const n of it.notes ?? []) if (n?.text && !notes.some((m) => m.text === n.text)) notes.push({ text: str(n.text, 2000), at: n.at || now });
    b.notes = (it.notes ?? []).length < notes.length && change?.action === 'remove-note' ? (it.notes ?? []).map((n) => ({ text: n.text, at: n.at })) : notes;
    const meta = pendingMeta(it, b, prefix);
    if (it.model === shownItem.model && b.pending?.model) meta.model = b.pending.model; // the shown model is derived from the next step
    if (it.status === shownItem.status && b.pending?.status) meta.status = b.pending.status;
    b.pending = { ...(b.pending ?? {}), ...meta };
    b.updatedAt = it.updatedAt || now;
    if (ownsStatus(b) && ['pending', 'queued', 'running', 'waiting'].includes(b.status) && b.steps.length && b.steps.every((x) => x.done || x.skip) && b.steps.some((x) => x.done)) { b.status = str(b.mergedAt) ? 'landed' : 'landing'; b.builtAt = b.builtAt || now; } // done-means-merged@1
  }
  if (!newerOnly) for (const [id, b] of shown) if (!seen.has(id)) {
    if (b.profiles.length > 1) { b.profiles = b.profiles.filter((p) => p !== profile); delete b.order[profile]; }
    else { b.deleted = true; b.deletedAt = now; b.notes.push({ text: 'Removed from Pending builds (kept in the builds store, soft-deleted).', at: now }); }
  }
  s.updatedAt = now;
  return s;
}

// ------------------------------------------------------------------ build-queue@1 projection (plan epics)

export function projectQueue(store, profile) {
  const m = store.meta.queue?.[profile];
  if (!m) return null; // no queue yet: the queue core creates one (only when missing)
  const epics = buildsOf(store, profile).filter((b) => b.kind === 'epic' || b.queue);
  const steps = {};
  for (const b of epics) {
    const rec = { ...(b.queue ?? {}) };
    delete rec.steps;
    if (b.steps.length) rec.steps = b.steps.map((x) => ({ text: x.text, ...(x.estimate ? { estimate: x.estimate } : {}), ...(x.done ? { done: true, doneAt: x.doneAt } : {}), ...(x.skip ? { skip: true } : {}), ...(x.fm ? { fm: x.fm } : {}) }));
    if (b.demo === true) rec.demo = true; // demo-build@1: the queue marks it demo-only
    if (Object.keys(rec).length) steps[b.planRef || b.id] = rec;
  }
  return { $axf: 'build-queue@1', order: epics.map((b) => b.planRef || b.id), steps, dirty: m.dirty === true, updatedAt: m.updatedAt || store.updatedAt, history: clone(m.history ?? []) };
}

/** A build for a plan epic (the queue's unit). */
export function buildFromEpic(f, profile, { now = nowIso(), order = 0, rec = null, seed = '', file = '' } = {}) {
  const b = normBuild({
    id: f.id, title: f.title || f.id, detail: f.summary || '', category: str(f.area, 60), status: statusOfPlan(f.status), source: 'plan', kind: 'epic', planRef: f.id,
    profiles: [profile], order: { [profile]: order }, createdAt: now, updatedAt: now,
    steps: (rec?.steps ?? []).map((x, k) => ({ id: `s${k + 1}`, text: x.text, estimate: x.estimate, done: x.done, doneAt: x.doneAt, skip: x.skip, fm: x.fm, model: f.model === 'fable' || f.model === 'Fable' ? 'Fable' : 'Opus' })),
  }, { now, seed: seed ? `${seed}/queue` : '' });
  if (b.status === 'landed') b.builtAt = rec?.completedAt && !rec.completedAt.startsWith('1970') ? rec.completedAt : '';
  b.queue = rec ? (({ steps, ...r }) => r)(rec) : {};
  if (file) b.legacy.push({ file, profile, id: f.id });
  return b;
}

/** Take a build-queue@1 state back into the store (features = the plan's, for new epics and their status). */
export function absorbQueue(store, profile, q, features = [], { now = nowIso() } = {}) {
  const s = clone(store);
  s.meta.queue[profile] = { dirty: q.dirty === true, updatedAt: str(q.updatedAt), history: clone(q.history ?? []) };
  const fById = new Map(features.map((f) => [f.id, f]));
  const epicsBefore = buildsOf(s, profile).filter((b) => b.kind === 'epic' || b.queue);
  const slots = epicsBefore.map((b) => b.order[profile]).sort((a, b) => a - b);
  const ordered = [];
  for (const id of q.order ?? []) {
    let b = s.builds.find((x) => (x.planRef || x.id) === id && (x.kind === 'epic' || x.queue));
    if (!b) { const f = fById.get(id); if (!f) continue; b = buildFromEpic(f, profile, { now, order: nextOrder(s, profile) }); s.builds.push(b); }
    if (!b.profiles.includes(profile)) { b.profiles.push(profile); b.order[profile] = nextOrder(s, profile); }
    ordered.push(b);
  }
  for (const b of epicsBefore) if (!ordered.includes(b)) ordered.push(b); // the queue never drops an epic
  let extra = slots.length ? slots[slots.length - 1] + 1 : nextOrder(s, profile);
  ordered.forEach((b, i) => { b.order[profile] = i < slots.length ? slots[i] : extra++; });
  for (const b of ordered) {
    const key = b.planRef || b.id;
    const rec = q.steps?.[key];
    const { steps: small, ...r } = rec ?? {};
    b.queue = Object.keys(r).length || b.queue ? r : b.queue;
    const incoming = (small ?? []).map((x, k) => ({ ...(b.steps[k] ?? {}), id: b.steps[k]?.id ?? `s${k + 1}`, text: str(x.text), estimate: str(x.estimate), done: x.done === true, doneAt: x.done ? x.doneAt || now : '', skip: x.skip === true, fm: x.fm }));
    if (JSON.stringify(incoming.map((x) => [x.text, x.estimate, x.done, x.skip])) !== JSON.stringify(b.steps.map((x) => [x.text, x.estimate, x.done, x.skip]))) { mergeSteps(b, incoming, now, 'build-queue', 'removed in the build queue'); followDefault(b, now); }
    const f = fById.get(key);
    if (f && b.kind === 'epic' && b.status !== 'archived' && ownsStatus(b)) { const st = statusOfPlan(f.status); if (st !== b.status) { b.status = st; b.builtAt = st === 'landed' ? (r.completedAt && !r.completedAt.startsWith('1970') ? r.completedAt : now) : ''; } }
  }
  renumber(s, profile);
  s.updatedAt = now;
  return s;
}

// ------------------------------------------------------------------ migration (dry-run first)

/**
 * Build the store from every older data set. `sources` = { profiles: [{ id, orch, orchFile, pending: [{ file, state }],
 * queue, queueFile, features, history: [{ file, commit, items }] }] }. Nothing is lost:
 *   - every orchestrator build → a record (orchestrator wins for steps/status; it was the source of truth since Oct 27);
 *   - every pending item → merged into its build (same id or pendingId), else a record of its own; the Pending-only
 *     fields go to `pending`; a pending copy with more steps/notes is kept verbatim in `copies`;
 *   - repo and hub copies of the same pending list are unioned (the newer updatedAt wins on a clash, the other is kept);
 *   - the same build in several profiles → one record tagged with each profile (the newest copy wins, the rest in copies);
 *   - every build-queue epic → a record of kind epic with its queue record, or merged into the pending build that
 *     links it (planId);
 *   - items seen only in git history → records with status archived, tagged recovered (never active by surprise).
 * Returns { store, report } where report lists every merge, dedupe and conflict.
 */
export function migrate(sources, { now = nowIso() } = {}) {
  const store = emptyStore(now);
  store.migratedAt = now;
  const report = { at: now, profiles: [], merges: [], conflicts: [], recovered: [], counts: {} };
  const byId = new Map();
  const put = (b) => { store.builds.push(b); byId.set(b.id, b); };
  const tag = (b, profile) => { if (!b.profiles.includes(profile)) { b.profiles.push(profile); b.order[profile] = nextOrder(store, profile); } };
  const keepCopy = (b, from, data) => { b.copies.push({ from, data: clone(data) }); };

  for (const P of sources.profiles) {
    const pr = { id: P.id, orchestrator: 0, pendingItems: 0, pendingMerged: 0, pendingNew: 0, queueEpics: 0, queueMerged: 0, recovered: 0, files: [] };
    report.profiles.push(pr);
    if (P.orch?.rules) store.rules[P.id] = { ...DEFAULT_RULES, ...P.orch.rules };
    // 1. orchestrator builds
    for (const ob of P.orch?.builds ?? []) {
      pr.orchestrator += 1;
      const ex = byId.get(ob.id);
      if (ex) {
        tag(ex, P.id);
        const newer = str(ob.updatedAt) > str(ex.updatedAt);
        report.merges.push({ id: ob.id, what: `orchestrator build in ${P.id} and ${ex.legacy[0]?.profile}: one record in both profiles (${newer ? P.id : ex.legacy[0]?.profile} copy is newer and wins; the other is kept in copies)` });
        if (newer) {
          keepCopy(ex, ex.legacy[0]?.file, orchBuild(ex));
          const fresh = normBuild({ ...ob, profiles: ex.profiles, order: ex.order }, { now, seed: `${P.id}/orch` });
          Object.assign(ex, { ...fresh, copies: ex.copies, legacy: ex.legacy, profiles: ex.profiles, order: ex.order });
        } else keepCopy(ex, P.orchFile, ob);
        ex.legacy.push({ file: P.orchFile, profile: P.id, id: ob.id });
        continue;
      }
      const b = normBuild({ ...ob, profiles: [P.id], order: { [P.id]: nextOrder(store, P.id) } }, { now, seed: `${P.id}/orch` });
      if (ob.status && !STATUSES.includes(ob.status)) { b.notes.push({ text: `Status was "${ob.status}" in ${P.orchFile} (not an orchestrator@1 status; the orchestrator always read it as ${b.status}).`, at: now }); report.conflicts.push({ id: ob.id, profile: P.id, what: `status "${ob.status}" is not an orchestrator@1 status → ${b.status} (note added)` }); }
      b.legacy.push({ file: P.orchFile, profile: P.id, id: ob.id });
      put(b);
    }
    // 2. pending items: union of every copy (repo, hub), newer updatedAt first
    const items = new Map();
    for (const src of P.pending ?? []) {
      pr.files.push(`${src.file}: ${src.state?.items?.length ?? 0} item(s)`);
      if (src.state && !store.meta.pending[P.id]) store.meta.pending[P.id] = { artifact: str(src.state.artifact), updatedAt: str(src.state.updatedAt) };
      for (const it of src.state?.items ?? []) {
        const have = items.get(it.id);
        if (!have) { items.set(it.id, { it, file: src.file, others: [] }); continue; }
        if (JSON.stringify(have.it) === JSON.stringify(it)) continue;
        const newer = str(it.updatedAt) > str(have.it.updatedAt);
        report.conflicts.push({ id: it.id, profile: P.id, what: `pending item differs between ${have.file} and ${src.file}; ${newer ? src.file : have.file} is newer and wins, the other is kept in copies` });
        if (newer) items.set(it.id, { it, file: src.file, others: [...have.others, { file: have.file, it: have.it }] });
        else have.others.push({ file: src.file, it });
      }
    }
    for (const { it, file, others } of items.values()) {
      pr.pendingItems += 1;
      const b = byId.get(it.id) ?? store.builds.find((x) => x.pendingId === it.id);
      if (!b) {
        const nb = buildFromItem(it, P.id, { now, seed: P.id, order: nextOrder(store, P.id), file });
        for (const o of others) keepCopy(nb, o.file, o.it);
        put(nb); pr.pendingNew += 1; continue;
      }
      tag(b, P.id);
      pr.pendingMerged += 1;
      b.legacy.push({ file, profile: P.id, id: it.id });
      const meta = pendingMeta(it, b, (it.subPrompts ?? []).some((p) => PREFIX.test(str(p.text))));
      if (!b.pending) b.pending = meta; else b.pending = { ...meta, ...b.pending };
      // notes the orchestrator copy never had
      for (const n of it.notes ?? []) if (n?.text && !b.notes.some((m) => m.text === n.text)) b.notes.push({ text: str(n.text, 2000), at: str(n.at) || now });
      // steps: the orchestrator's win; a pending copy that differs is kept verbatim
      const subs = (it.subPrompts ?? []).map((p) => plain(p.text));
      const steps = b.steps.map((s) => plain(s.text));
      if (!b.steps.length && subs.length) {
        const nb = buildFromItem(it, P.id, { now, seed: P.id });
        b.steps = nb.steps; b.defaultSteps = nb.steps.map((s) => ({ ...s })); b.defaultAt = now; b.pending.stepAt = nb.pending.stepAt;
        report.merges.push({ id: b.id, what: `${P.id}: steps taken from the pending item (the orchestrator build had none)` });
      } else if (JSON.stringify(subs) !== JSON.stringify(steps)) {
        keepCopy(b, file, it);
        report.conflicts.push({ id: b.id, profile: P.id, what: `pending item's ${subs.length} step(s) differ from the orchestrator's ${steps.length}: orchestrator kept, pending copy saved in copies` });
      } else {
        // same steps: carry the pending side's ticks the orchestrator missed (never un-tick)
        (it.subPrompts ?? []).forEach((p, k) => { if (p.done && !b.steps[k].done) { b.steps[k].done = true; b.steps[k].doneAt = p.doneAt || now; report.merges.push({ id: b.id, what: `${P.id}: step ${k + 1} ticked on Pending only → ticked` }); } });
      }
      const pst = orchStatusOfPending(it.status);
      if (b.status !== 'archived' && pst && pst !== b.status && str(it.updatedAt) > str(b.updatedAt)) {
        report.conflicts.push({ id: b.id, profile: P.id, what: `status: orchestrator ${b.status}, pending ${it.status} (newer) → ${pst}` });
        b.status = pst; if (pst === 'landed') b.builtAt = it.builtAt || now;
      }
      for (const o of others) keepCopy(b, o.file, o.it);
    }
    // 3. build queue: plan epics in queue order
    const order = P.queue?.order ?? [];
    const fById = new Map((P.features ?? []).map((f) => [f.id, f]));
    if (P.queue) store.meta.queue[P.id] = { dirty: P.queue.dirty === true, updatedAt: str(P.queue.updatedAt), history: clone(P.queue.history ?? []) };
    const seenEpic = new Set();
    for (const id of [...order, ...Object.keys(P.queue?.steps ?? {})]) {
      if (seenEpic.has(id)) continue; seenEpic.add(id);
      pr.queueEpics += 1;
      const rec = P.queue?.steps?.[id] ?? null;
      const linked = store.builds.find((b) => b.profiles.includes(P.id) && (b.pending?.planId === id || b.planRef === id));
      if (linked) {
        linked.planRef = id; linked.queue = rec ? (({ steps, ...r }) => r)(rec) : {};
        if (rec?.steps?.length && !linked.steps.length) { const e = buildFromEpic(fById.get(id) ?? { id, title: id }, P.id, { now, rec, seed: P.id }); linked.steps = e.steps; linked.defaultSteps = e.steps.map((s) => ({ ...s })); }
        else if (rec?.steps?.length) keepCopy(linked, P.queueFile, { queueSteps: rec.steps });
        linked.legacy.push({ file: P.queueFile, profile: P.id, id });
        pr.queueMerged += 1;
        report.merges.push({ id: linked.id, what: `${P.id}: build-queue step ${id} is the same build (pending planId) → one record` });
        continue;
      }
      const f = fById.get(id) ?? { id, title: id, status: rec?.completedAt ? 'built' : 'planned' };
      if (!fById.get(id)) report.conflicts.push({ id, profile: P.id, what: 'queued step has no plan feature: kept with its id as the title' });
      const ex = byId.get(id);
      if (ex) { tag(ex, P.id); ex.queue = rec ? (({ steps, ...r }) => r)(rec) : {}; ex.planRef = id; ex.legacy.push({ file: P.queueFile, profile: P.id, id }); pr.queueMerged += 1; continue; }
      put(buildFromEpic(f, P.id, { now, order: nextOrder(store, P.id), rec, seed: P.id, file: P.queueFile }));
    }
  }
  // 4. git history (after every profile, so a build that lives elsewhere is never "recovered" twice)
  for (const P of sources.profiles) {
    const pr = report.profiles.find((x) => x.id === P.id);
    for (const h of P.history ?? []) for (const it of h.items ?? []) {
      if (byId.has(it.id) || store.builds.some((b) => b.pendingId === it.id)) continue;
      const b = buildFromItem(it, P.id, { now, seed: `${P.id}/history`, order: nextOrder(store, P.id), file: `${h.file}@${h.commit}` });
      b.notes.push({ text: `Recovered from git history (${h.file} at ${h.commit}); it was in no current list, so it is archived, not active. Reopen it if it is still wanted.`, at: now });
      b.pending.status = it.status; b.pending.recovered = true; b.status = 'archived';
      put(b); pr.recovered += 1; report.recovered.push({ id: it.id, profile: P.id, from: `${h.file}@${h.commit}`, title: it.title });
    }
  }
  for (const p of report.profiles) renumber(store, p.id);
  report.counts = { builds: store.builds.length, steps: store.builds.reduce((t, b) => t + b.steps.length, 0), byProfile: Object.fromEntries(report.profiles.map((p) => [p.id, buildsOf(store, p.id).length])) };
  return { store, report };
}

/**
 * Everything in the sources that must be in the store, as checkable facts: [{ what, ok }]. Used by the dry-run report,
 * the real migration and the tests (no data lost).
 */
export function verifyNothingLost(sources, store) {
  const out = [];
  const has = (id, profile) => store.builds.some((b) => (b.id === id || b.pendingId === id || b.planRef === id) && b.profiles.includes(profile));
  const recOf = (id) => store.builds.find((b) => b.id === id || b.pendingId === id) ?? store.builds.find((b) => b.planRef === id);
  const allText = (b) => [b, ...b.copies.map((c) => c.data)].map((x) => JSON.stringify(x)).join('\n');
  for (const P of sources.profiles) {
    for (const ob of P.orch?.builds ?? []) {
      const r = recOf(ob.id);
      out.push({ what: `${P.id} orchestrator ${ob.id}`, ok: !!r && has(ob.id, P.id) });
      if (r) for (const s of ob.steps ?? []) out.push({ what: `${P.id} orchestrator ${ob.id} step ${s.id}`, ok: allText(r).includes(JSON.stringify(plain(s.text)).slice(1, -1).slice(0, 120)) });
      if (r) for (const n of ob.notes ?? []) out.push({ what: `${P.id} orchestrator ${ob.id} note`, ok: allText(r).includes(JSON.stringify(n.text).slice(1, -1).slice(0, 120)) });
      if (r && ob.status !== r.status) out.push({ what: `${P.id} orchestrator ${ob.id} status ${ob.status} kept (now ${r.status})`, ok: r.copies.length > 0 || r.status === 'landed' || r.legacy.length > 1 || r.notes.some((n) => n.text.includes(`"${ob.status}"`)) });
    }
    for (const src of P.pending ?? []) for (const it of src.state?.items ?? []) {
      const r = recOf(it.id);
      out.push({ what: `${P.id} pending ${it.id} (${src.file})`, ok: !!r && has(it.id, P.id) });
      if (r) for (const p of it.subPrompts ?? []) out.push({ what: `${P.id} pending ${it.id} step`, ok: allText(r).includes(JSON.stringify(plain(p.text)).slice(1, -1).slice(0, 120)) });
      if (r) for (const n of it.notes ?? []) out.push({ what: `${P.id} pending ${it.id} note`, ok: allText(r).includes(JSON.stringify(n.text).slice(1, -1).slice(0, 120)) });
    }
    for (const id of P.queue?.order ?? []) out.push({ what: `${P.id} queue ${id}`, ok: has(id, P.id) });
  }
  return out;
}

// ------------------------------------------------------------------ Steps view: drafts, Apply, Discard

/**
 * Draft ops (nothing touches a build until Apply):
 *   { op: 'reorder-steps', build, uids: [uid…] }        new step order inside a build (warning: refactors the build)
 *   { op: 'reorder-builds', ids: [id…] }                new build order in the profile
 *   { op: 'rename-build', id, title }                   { op: 'rename-step', build, uid, title }
 *   { op: 'rename-profile', id, name }                  applied to the profile registry by the IO layer
 *   { op: 'divide-step', build, uid, parts: [{ text, estimate?, model? }…] }   one step → several
 *   { op: 'harvest', from: [{ build, uid }…], into: [{ title, id?, uids: [uid…] }…] }   selected steps → 1..N new builds
 *       (`id`: the build ID the maker gave it; filled in by the IO layer before Apply, a placeholder in the preview)
 *   { op: 'restore-default', id }                       the build back to its default breakdown
 * A rename with an empty title is refused. Ids never change.
 */
export const DRAFT_OPS = ['reorder-steps', 'reorder-builds', 'rename-build', 'rename-step', 'rename-profile', 'divide-step', 'harvest', 'restore-default'];
/** Ops applied at once only, never drafted: { op: 'step-done', build, uid, done } ticks a step (or takes the tick off). */
export const NOW_OPS = ['step-done'];

export function validateOp(op, { now = false } = {}) {
  if (!op || !(DRAFT_OPS.includes(op.op) || (now && NOW_OPS.includes(op.op)))) throw new Error(`unknown ${now ? '' : 'draft '}op ${op?.op}`);
  if (op.op === 'step-done' && (!str(op.build) || !str(op.uid))) throw new Error('tick a step by its build and uid');
  if (op.op === 'rename-build' && !str(op.title).trim()) throw new Error('a build needs a name');
  if (op.op === 'rename-step' && !str(op.title).trim()) throw new Error('a step needs a name');
  if (op.op === 'rename-profile' && !str(op.name).trim()) throw new Error('a profile needs a name');
  if (op.op === 'divide-step' && (!Array.isArray(op.parts) || op.parts.length < 2 || op.parts.some((p) => !str(p?.text).trim()))) throw new Error('divide a step into 2 or more parts, each with text');
  if (op.op === 'harvest') {
    if (!Array.isArray(op.from) || !op.from.length) throw new Error('select the steps to harvest');
    if (!Array.isArray(op.into) || !op.into.length) throw new Error('harvest into one build or more');
    if (op.into.some((x) => !str(x?.title).trim())) throw new Error('every harvested build needs a name');
    const all = op.from.map((f) => f.uid); const used = op.into.flatMap((x) => x.uids ?? []);
    if (used.some((u) => !all.includes(u)) || all.some((u) => !used.includes(u))) throw new Error('every selected step goes to exactly one new build');
  }
  return op;
}

export function addDraftOp(store, profile, op, { now = nowIso(), by = 'console' } = {}) {
  validateOp(op);
  const s = clone(store);
  const d = s.drafts[profile] ?? { ops: [], updatedAt: now, by };
  // try it on a copy first: an op that can't apply is refused now, not at Apply time
  applyOps(clone(s), profile, [...d.ops, op], { now, by, dry: true });
  d.ops.push(op); d.updatedAt = now; d.by = by;
  s.drafts[profile] = d;
  return s;
}
export function discardDraft(store, profile) { const s = clone(store); delete s.drafts[profile]; return s; }
export function draftOf(store, profile) { return store.drafts[profile] ?? { ops: [], updatedAt: '', by: '' }; }

/** The profile as it would be after the draft (for the Steps view preview). */
export function previewDraft(store, profile) {
  const d = draftOf(store, profile);
  const r = applyOps(clone(store), profile, d.ops, { dry: true });
  return { store: r.store, log: r.log, profileName: r.profileName };
}

/** Apply ops at once (no draft): the Builds view's renames and reorders. Same rules as a draft. */
export function applyNow(store, profile, ops, { now = nowIso(), by = 'console' } = {}) {
  for (const op of ops) validateOp(op, { now: true });
  const r = applyOps(clone(store), profile, ops, { now, by, direct: true });
  r.store.updatedAt = now;
  return r;
}

/** Apply the draft: the orchestrator refactors the builds it touches. Returns { store, log, profileRename? }. */
export function applyDraft(store, profile, { now = nowIso(), by = 'console' } = {}) {
  const d = draftOf(store, profile);
  if (!d.ops.length) return { store, log: ['nothing to apply'] };
  const r = applyOps(clone(store), profile, d.ops, { now, by });
  delete r.store.drafts[profile];
  r.store.updatedAt = now;
  return r;
}

function stepIdIn(b, want) { const ids = new Set(b.steps.map((s) => s.id)); if (want && !ids.has(want)) return want; let n = b.steps.length + 1; while (ids.has(`s${n}`)) n += 1; return `s${n}`; }

function applyOps(s, profile, ops, { now = nowIso(), by = 'console', dry = false, direct = false } = {}) {
  const log = [];
  let profileName = null;
  const get = (id) => { const b = s.builds.find((x) => x.id === id && !x.deleted); if (!b) throw new Error(`no build "${id}"`); return b; };
  const touched = new Set();
  for (const op of ops) {
    validateOp(op, { now: direct });
    switch (op.op) {
      case 'step-done': {
        const b = get(op.build); const st = b.steps.find((x) => x.uid === op.uid); if (!st) throw new Error(`no step ${op.uid} in ${b.id}`);
        st.done = op.done !== false; st.doneAt = st.done ? now : ''; st.updatedAt = now; touched.add(b.id);
        if (ownsStatus(b) && b.status !== 'landed' && b.steps.every((x) => x.skip || x.done)) b.builtAt = now; // the status itself follows below, like every op
        log.push(`${b.id} ${st.id} ${st.done ? 'done' : 'not done'}`); break;
      }
      case 'reorder-steps': {
        const b = get(op.build);
        const by_ = new Map(b.steps.map((x) => [x.uid, x]));
        if (op.uids.length !== b.steps.length || op.uids.some((u) => !by_.has(u))) throw new Error(`reorder of ${b.id} must list each of its ${b.steps.length} steps once`);
        b.steps = op.uids.map((u) => by_.get(u)); b.rearranged = true; touched.add(b.id);
        log.push(`${b.id}: steps reordered`); break;
      }
      case 'reorder-builds': {
        const list = buildsOf(s, profile); const known = new Set(list.map((b) => b.id));
        const ids = op.ids.filter((id) => known.has(id));
        const rest = list.filter((b) => !ids.includes(b.id)).map((b) => b.id);
        [...ids, ...rest].forEach((id, i) => { get(id).order[profile] = i; });
        log.push(`${profile}: builds reordered`); break;
      }
      case 'rename-build': { const b = get(op.id); b.title = str(op.title, 300).trim(); touched.add(b.id); log.push(`${b.id}: renamed "${b.title}"`); break; }
      case 'rename-step': {
        const b = get(op.build); const st = b.steps.find((x) => x.uid === op.uid); if (!st) throw new Error(`no step ${op.uid} in ${b.id}`);
        st.title = str(op.title, 200).trim(); touched.add(b.id);
        const ds = b.defaultSteps.find((x) => x.uid === op.uid); if (ds) ds.title = st.title; // a rename isn't a rearrangement
        log.push(`${b.id} ${st.id}: renamed "${st.title}"`); break;
      }
      case 'rename-profile': profileName = { id: str(op.id, 40), name: str(op.name, 80).trim() }; log.push(`profile ${op.id}: renamed "${profileName.name}"`); break;
      case 'divide-step': {
        const b = get(op.build); const k = b.steps.findIndex((x) => x.uid === op.uid); if (k < 0) throw new Error(`no step ${op.uid} in ${b.id}`);
        stepsEditable(b);
        const st = b.steps[k];
        const parts = op.parts.map((p, i) => normStep({ id: i === 0 ? st.id : stepIdIn({ steps: [...b.steps, ...op.parts.slice(0, i).map((_, j) => ({ id: j === 0 ? st.id : `${st.id}.${j + 1}` }))] }, `${st.id}.${i + 1}`), text: str(p.text, 2000).trim(), estimate: str(p.estimate, 20), model: MODELS.includes(p.model) ? p.model : st.model, phase: st.phase, group: st.group, files: st.files, checks: st.checks, session: st.session, agent: st.agent, origin: { build: b.id, step: st.uid, how: 'divided' }, createdAt: now }, i, { now }));
        b.steps.splice(k, 1, ...parts);
        b.removedSteps.push({ step: st, at: now, why: `divided into ${parts.length}`, by });
        b.rearranged = true; touched.add(b.id);
        log.push(`${b.id} ${st.id}: divided into ${parts.length}`); break;
      }
      case 'harvest': {
        const picked = op.from.map((f) => { const b = get(f.build); const st = b.steps.find((x) => x.uid === f.uid); if (!st) throw new Error(`no step ${f.uid} in ${f.build}`); stepsEditable(b); return { b, st }; });
        const made = [];
        for (const t of op.into) {
          // build-id@1: the new build's id comes from the one maker (framework/cli/builds-store.mjs applyDraftNow asks
          // for it before the draft is applied); the store never names it. A preview shows a placeholder that is never saved
          const names = new Set(s.builds.flatMap(namesOf));
          if (!dry && !isBuildId(str(t.id))) throw new NoBuildId(`the harvested build "${str(t.title, 80).trim()}"`);
          if (!dry && names.has(t.id)) throw new Error(`"${t.id}" is already a build: a harvested build needs its own build ID`);
          let id = str(t.id, 80); for (let k = 1; !id || names.has(id); k++) id = `new-build-${k}`;
          const steps = t.uids.map((u) => picked.find((p) => p.st.uid === u)).map((p, i) => ({ ...p.st, id: `s${i + 1}`, origin: { build: p.b.id, step: p.st.uid, how: 'harvested' } }));
          const nb = normBuild({ id, title: str(t.title, 300).trim(), category: picked[0].b.category, status: 'pending', source: 'harvest', profiles: [profile], order: { [profile]: nextOrder(s, profile) }, steps, createdAt: now, updatedAt: now, notes: [{ text: `Harvested from ${[...new Set(picked.map((p) => p.b.id))].join(', ')} in the Steps view.`, at: now }] }, { now });
          nb.steps = steps.map((x, i) => normStep(x, i, { now }));
          nb.defaultSteps = nb.steps.map((x) => ({ ...x })); nb.defaultAt = now;
          if (nb.steps.some((x) => x.done)) nb.status = nb.steps.every((x) => x.done) ? 'landing' : 'running'; // done-means-merged@1: a harvest is never proven merged
          s.builds.push(nb); made.push(nb.id);
        }
        // the orchestrator refactors what is left in the source builds
        for (const src of new Set(picked.map((p) => p.b))) {
          const gone = picked.filter((p) => p.b === src).map((p) => p.st);
          src.steps = src.steps.filter((x) => !gone.includes(x));
          for (const g of gone) src.removedSteps.push({ step: g, at: now, why: `harvested into ${made.join(', ')}`, by });
          src.notes.push({ text: `${gone.length} step(s) harvested into ${made.join(', ')}.`, at: now });
          src.rearranged = true; touched.add(src.id);
        }
        log.push(`harvested ${picked.length} step(s) into ${made.join(', ')}`); break;
      }
      case 'restore-default': {
        const b = get(op.id);
        if (!b.defaultSteps.length) throw new Error(`${b.id} has no default breakdown`);
        stepsEditable(b);
        const live = new Map(); // where each default step is now
        for (const x of s.builds) for (const st of x.steps) live.set(st.uid, { b: x, st });
        const restored = b.defaultSteps.map((d) => {
          const now_ = live.get(d.uid);
          if (now_ && now_.b !== b) { now_.b.steps = now_.b.steps.filter((y) => y !== now_.st); now_.b.removedSteps.push({ step: now_.st, at: now, why: `given back to ${b.id} (Restore default)`, by }); touched.add(now_.b.id); }
          const kids = [...live.values()].filter((v) => v.st.origin?.step === d.uid && v.st.origin?.how === 'divided');
          const done = now_ ? now_.st.done : kids.length ? kids.every((k) => k.st.done) : d.done;
          return { ...(now_?.st ?? d), id: d.id, done, doneAt: done ? (now_?.st.doneAt || d.doneAt || now) : '' };
        });
        const keepUids = new Set(restored.map((x) => x.uid));
        for (const x of b.steps) if (!keepUids.has(x.uid)) b.removedSteps.push({ step: x, at: now, why: 'Restore default', by });
        b.steps = restored.map((x, i) => normStep(x, i, { now }));
        b.rearranged = false; touched.add(b.id);
        log.push(`${b.id}: restored to its default breakdown (${b.steps.length} steps)`); break;
      }
      default: throw new Error(`unknown op ${op.op}`);
    }
  }
  // done-means-merged@1: every step done = landing (landed when merged), never landed from the steps alone
  for (const id of touched) { const b = s.builds.find((x) => x.id === id); if (!b) continue; if (!dry) b.updatedAt = now; if (ownsStatus(b) && !['archived', 'blocked', 'failed', 'fixing', 'escalated', FIX_MERGE_FAILED].includes(b.status) && b.steps.length) { const d = b.steps.filter((x) => !x.skip); const allDone = d.length && d.every((x) => x.done); b.status = allDone ? (str(b.mergedAt) ? 'landed' : 'landing') : d.some((x) => x.done) ? 'running' : FINISHED.includes(b.status) ? 'running' : b.status; } }
  renumber(s, profile);
  return { store: s, log, profileName };
}

/** Claude-picked default name for a harvested build: the common words of its steps, else the first step's start. */
export function suggestName(steps) {
  const texts = steps.map((x) => (x.title || plain(x.text)).toLowerCase());
  if (!texts.length) return 'New build';
  const words = (t) => t.replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 3 && !STOP.has(w));
  const count = new Map();
  for (const t of texts) for (const w of new Set(words(t))) count.set(w, (count.get(w) ?? 0) + 1);
  const common = [...count.entries()].filter(([, n]) => n > 1 || texts.length === 1).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([w]) => w);
  const base = common.length ? common.join(' ') : words(texts[0]).slice(0, 4).join(' ');
  return (base.charAt(0).toUpperCase() + base.slice(1)) || 'New build';
}
const STOP = new Set(['with', 'from', 'into', 'that', 'this', 'every', 'each', 'when', 'then', 'their', 'there', 'them', 'also', 'only', 'what', 'have', 'make', 'sure', 'step', 'steps', 'build', 'builds']);

/** Split selected steps into N proposed builds (contiguous, balanced by estimate), each with a default name. */
export function proposeSplit(steps, n) {
  const k = Math.max(1, Math.min(Number(n) || 1, steps.length || 1));
  const est = (x) => { const m = /^\s*(\d+(?:\.\d+)?)\s*(h|m|min)?/i.exec(str(x.estimate)); return m ? Number(m[1]) * (/^h/i.test(m[2] || '') ? 60 : 1) : 15; };
  const total = steps.reduce((t, x) => t + est(x), 0);
  const out = []; let cur = []; let acc = 0;
  steps.forEach((x, i) => {
    cur.push(x); acc += est(x);
    const left = steps.length - i - 1; const need = k - out.length - 1;
    if (out.length < k - 1 && (acc >= (total / k) * (out.length + 1) || left === need) && left >= need) { out.push(cur); cur = []; }
  });
  if (cur.length) out.push(cur);
  return out.map((g) => ({ title: suggestName(g), uids: g.map((x) => x.uid), steps: g }));
}

// ------------------------------------------------------------------ done-means-merged@1 guard on every write

/** Statuses only proof may set (DONE-MEANS-MERGED.md → When landed, built and complete are allowed). */
export const GUARDED = Object.freeze(['landed', 'built']);

/**
 * Set one build's status through the guard, pure: { ok, why, build }. A refused landed / built / complete keeps the
 * status it had and records the refusal as a note (who asked, what was missing), so nobody reads a silent no.
 */
export function guardedStatus(b, want, { at = nowIso(), by = 'store', from } = {}) {
  const to = liveStatus(want); // rule 25: a caller still asking for complete gets landed, under the same proof
  const x = clone(b); const prev = liveStatus(from ?? x.status);
  const g = guardStatus({ ...x, status: prev }, to);
  if (g.ok || !GUARDED.includes(to)) { x.status = to; return { ok: true, why: '', build: x }; }
  x.status = prev;
  const text = `Refused ${prev} → ${to} (asked by ${by}): ${g.why}. Done means merged, CI green on main and verified (done-means-merged@1).`;
  const notes = Array.isArray(x.notes) ? x.notes : [];
  // the same refusal is noted once (a merge that keeps re-deriving the status must not grow the notes)
  x.notes = notes.some((n) => n?.text === text) ? notes : [...notes, { text, at }];
  return { ok: false, why: g.why, build: x };
}

/**
 * Every write of the store passes this (builds-store withStore): a build whose status CHANGED to landed / built /
 * complete without the evidence goes back to the status it had, with a note. A record already at rest in one of
 * them is never touched (old records are grandfathered; the migration moved the unprovable ones).
 * → { store, refused: [{ id, from, to, why }] }
 */
export function enforceDoneGuard(before, after, { at = nowIso(), by = 'store' } = {}) {
  const old = new Map((before?.builds ?? []).map((b) => [b.id, b]));
  const refused = [];
  const builds = (after?.builds ?? []).map((b) => {
    if (b.deleted || !GUARDED.includes(b.status)) return b;
    const prev = old.get(b.id)?.status ?? 'landing';
    if (prev === b.status || (GUARDED.includes(prev) && b.status === 'built')) return b;
    const r = guardedStatus(b, b.status, { at, by, from: prev });
    if (r.ok) return b;
    refused.push({ id: b.id, from: prev, to: b.status, why: r.why });
    return { ...r.build, builtAt: ['landing', 'landed', 'built'].includes(prev) ? r.build.builtAt : '' };
  });
  return { store: refused.length ? { ...after, builds } : after, refused };
}
