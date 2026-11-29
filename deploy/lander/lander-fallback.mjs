/**
 * Landing fallback, the orchestration (lander@1). Brett, Nov 28 2026: "make the landing fallback a permanent part of
 * the pipeline's lander, not just the autofixer."
 *
 * When every step of a build is done and the regular path (run.mjs) still has not landed it after a few tries, the
 * lander lands it another way:
 *   1. combine   land/<build> is cut from the current origin/main and every step branch is merged into it
 *                (lander-fallback-combine.mjs); a merge that stops on conflicts gets a fix session
 *                (lander-fallback-conflict.mjs)
 *   2. fresh PR  the branch is pushed, a PR opened, CI run once or skipped when the CI skip gate lets the head through,
 *                and the PR merged (lander-fallback-pr.mjs)
 *   3. landed    the build is marked landed through the lander's own seam to the builds store (store.mjs), with the
 *                same merge evidence the regular path writes, so it frees the active place
 * Every stage outcome is recorded on the build and in the pipeline log (lander-fallback-log.mjs).
 *
 * Only after the regular path has failed (`shouldFallback`), one run at a time per build, and at most
 * MAX_FALLBACK_ATTEMPTS failed runs per build. Waiting is not failing: a held main (main-hold@1) and a CI skip that a
 * person has not answered yet (ci-skip@1) stop the run without a failed attempt, and the next call picks it up again.
 * Nothing here decides a CI skip, starts CI a second time or works around a hold: those live in the PR module.
 *
 * The sibling modules are imported when first needed, and every one of them can be handed in (`deps`) instead.
 */
import { existsSync } from 'node:fs';
import * as L from './lander-core.mjs';

/** Tries of the regular path that must have failed before the fallback may start (env: LANDER_FALLBACK_AFTER). */
export const LANDER_FALLBACK_AFTER = 3;
/** Failed fallback runs a build gets; after that it stops and needs a hand. */
export const MAX_FALLBACK_ATTEMPTS = 3;
/** A finished build that has not moved to landing for this long is stuck. */
export const STUCK_FINISHED_MIN = 15;
export const REASONS = Object.freeze(['empty-lander-pr', 'main-gate-refused', 'stuck-finished']);
/** Step statuses that mean the step's work is done (lander@1 STEP_FLOW from `completed` on, and the store's own names). */
export const STEP_DONE = Object.freeze(['completed', 'in-pr', 'done', 'landed', 'merged']);

const str = (v, n = 300) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const nowIso = () => new Date().toISOString();

/** The configured number of failed tries before the fallback (a whole number from 1; anything else is the default). */
export function fallbackAfter(env = process.env) {
  const n = Number(env?.LANDER_FALLBACK_AFTER ?? env?.AXF_LANDER_FALLBACK_AFTER);
  return Number.isInteger(n) && n >= 1 ? n : LANDER_FALLBACK_AFTER;
}

/** Is every step of the build done? A build with no steps to land has nothing to fall back with. */
export function allStepsDone(build) {
  const steps = L.landSteps(build);
  return steps.length > 0 && steps.every((s) => STEP_DONE.includes(str(s.status, 40)));
}

/** The step branches of a build, in step order ([] when the record names none: the combine then lists them from origin). */
export function stepBranchesOf(build) {
  const own = str(build?.branch, 200);
  return [...new Set(L.landSteps(build).map((s) => str(s?.branch, 200)).filter((b) => b && b !== own))];
}

/**
 * Does the lander PR hold only the empty "started" commit (nothing of the steps ever reached it)?
 * `landerPr` is what the caller read of the PR: { empty } says it outright; else { changedFiles } (or `changed_files`,
 * as GitHub names it) of 0, or { files: [] }; else { commits: [{ message }] | [message] } that are all "started" commits.
 */
export function isEmptyLanderPr(landerPr) {
  const p = obj(landerPr);
  if (!Object.keys(p).length || p.merged === true) return false;
  if (typeof p.empty === 'boolean') return p.empty;
  const changed = p.changedFiles ?? p.changed_files;
  if (changed !== undefined && changed !== null) return num(changed) === 0;
  if (Array.isArray(p.files)) return p.files.length === 0;
  if (Array.isArray(p.commits) && p.commits.length) {
    return p.commits.every((c) => /\bstarted\b/i.test(str(typeof c === 'string' ? c : c?.message ?? c?.commit?.message, 500).split('\n')[0]));
  }
  return false;
}

const GATE_REFUSED = /main[- ]gate|GH006|protected branch|branch protection|pre-receive hook declined|direct push(es)? to (the )?main|push(ing)? to (origin\/)?main (was |is )?(refused|rejected|declined|denied|not allowed)|refus\w* (a |the )?(direct )?push/i;
/** Did the main gate refuse a direct push? `lastError` is the regular path's last error (text, an Error or { why }). */
export function isMainGateRefusal(lastError) {
  const text = typeof lastError === 'string' ? lastError : str(lastError?.message ?? lastError?.why ?? lastError?.error ?? '', 4000);
  return GATE_REFUSED.test(str(text, 4000));
}

/** Has the build sat at build-complete (finished, never moved to landing) for over STUCK_FINISHED_MIN minutes? */
export function isStuckFinished(build, now = nowIso()) {
  if (L.failedIn(build) !== 'build-complete') return false;
  const since = Date.parse(str(build.statusAt || build.updatedAt, 40));
  const at = Date.parse(now instanceof Date ? now.toISOString() : typeof now === 'number' ? new Date(now).toISOString() : str(now, 40));
  return Number.isFinite(since) && Number.isFinite(at) && at - since > STUCK_FINISHED_MIN * 60000;
}

/**
 * Should the lander fall back for this build?
 *
 *   build        the build record
 *   failedTries  how often the regular path has failed on it (left out: the landing run's own count, landing.attempt)
 *   landerPr     what was read of the lander PR (see isEmptyLanderPr), when there is one
 *   lastError    the regular path's last error (left out: the build's recorded failure)
 *   now          ISO time (default: now)
 *
 * → { fallback, reason }. True only when every step is done and the regular path failed at least `fallbackAfter()`
 * times, with the reason it gave up: empty-lander-pr | main-gate-refused | stuck-finished. When false, `reason` says
 * why not: not-a-build | already-landed | steps-not-done | regular-path-still-trying | no-fallback-reason.
 */
export function shouldFallback({ build, failedTries, landerPr, lastError, now = nowIso(), env = process.env } = {}) {
  const no = (reason) => ({ fallback: false, reason });
  if (!build || typeof build !== 'object' || !str(build.id)) return no('not-a-build');
  if (build.status === 'landed' || build.deleted || build.archived) return no('already-landed');
  if (!allStepsDone(build)) return no('steps-not-done');
  const tries = failedTries === undefined || failedTries === null ? L.landingAttempt(build) : Math.max(0, Math.floor(num(failedTries)));
  if (tries < fallbackAfter(env)) return no('regular-path-still-trying');
  if (isEmptyLanderPr(landerPr)) return { fallback: true, reason: 'empty-lander-pr' };
  if (isMainGateRefusal(lastError ?? build.failure?.why ?? '')) return { fallback: true, reason: 'main-gate-refused' };
  if (isStuckFinished(build, now)) return { fallback: true, reason: 'stuck-finished' };
  return no('no-fallback-reason');
}

/**
 * Mark a build landed after the fallback's PR merged, through the lander's seam to the builds store (store.mjs
 * `write`): first the merge itself (landing.merged, landing.lastMerge, every step in the PR), then `landed` with the
 * evidence done-means-merged@1 asks for (lander-core.mjs landedEvidence), exactly as the regular path writes it. The
 * merge is written on its own first, so a `landed` the store refuses can be tried again without merging anything twice.
 *
 *   store   { read() → [build], write(id, change) → { ok, build, why } } (store.mjs makeStore / memoryStore)
 *   pr      { prNumber, mergeSha, head, ci: 'passed' | 'skipped' } (what landViaFreshPr gave back)
 * → { ok, build?, error? }
 */
export async function markLandedInStore({ store, buildId, pr = {}, at = nowIso() } = {}) {
  const find = async () => (await store.read()).find((b) => b.id === buildId) || null;
  let b = await find();
  if (!b) return { ok: false, error: `no build ${buildId}` };
  if (b.status === 'landed') return { ok: true, build: b };
  const prNumber = num(pr.prNumber);
  const sha = str(pr.mergeSha || pr.head, 64);
  if (prNumber && sha && !(num(b.landing?.lastMerge?.pr) === prNumber && str(b.landing?.lastMerge?.sha))) {
    const lastMerge = { pr: prNumber, sha, head: str(pr.head, 64), at, viaFallback: true, ...(pr.ci === 'skipped' ? { ciSkipped: true } : {}) };
    const steps = L.landSteps(b).filter((s) => L.canMoveStep(s.status || 'pending', 'in-pr')).map((s) => ({ id: s.id, status: 'in-pr', prNumber }));
    const w = await store.write(buildId, { landing: { merged: [...new Set([...L.landingOf(b).merged, prNumber])], lastMerge }, pr: String(prNumber), steps });
    b = w?.build || (await find()) || b;
    if (!b.landing?.lastMerge?.sha) return { ok: false, error: `the builds store did not keep the merge of PR #${prNumber}: ${str(w?.why, 300) || 'no reason given'}` };
  }
  const evidence = L.landedEvidence(b, at);
  if (!evidence.landed) return { ok: false, error: 'no merge is recorded on the build: landed needs the PR and its merge commit' };
  const w = await store.write(buildId, { status: 'landed', failure: null, mergeLine: null, ...evidence, note: `Lander: landed through the landing fallback (#${evidence.landed.pr}, land/${buildId}).` });
  if (!w?.ok || w.build?.status !== 'landed') return { ok: false, error: `the builds store did not take landed: ${str(w?.why, 300) || 'no reason given'}` };
  return { ok: true, build: w.build };
}

/** Builds with a fallback run in flight (one at a time per build, in this process: the lander is one process). */
const running = new Set();
/** A run that stopped to wait (held main, CI skip not answered): the combined branch it goes on with. */
const waiting = new Map();
export const isFallbackRunning = (buildId) => running.has(str(buildId, 200));

const tryImport = async (file) => { try { return await import(file); } catch (e) { if (e?.code === 'ERR_MODULE_NOT_FOUND') return null; throw e; } };

/** The parts a run works with: whatever `deps` hands in, the sibling modules for the rest (imported when first asked for). */
function parts(deps = {}) {
  const lazy = (name, file, missing) => {
    let mod;
    return async (...args) => {
      if (typeof deps[name] === 'function') return deps[name](...args);
      mod ??= (await tryImport(file)) || {};
      if (typeof mod[name] !== 'function') return missing(...args);
      return mod[name](...args);
    };
  };
  const gone = (what) => () => { throw new Error(`${what} is not installed`); };
  let settings;
  const s = async () => (settings ??= deps.s || (await import('./run.mjs')).settings());
  return {
    combineStepBranches: lazy('combineStepBranches', './lander-fallback-combine.mjs', gone('lander-fallback-combine.mjs')),
    removeCombineWorktree: lazy('removeCombineWorktree', './lander-fallback-combine.mjs', () => {}),
    resolveConflict: lazy('resolveConflict', './lander-fallback-conflict.mjs', () => ({ resolved: false, sessionId: '', error: 'lander-fallback-conflict.mjs is not installed: no fix session was started' })),
    landViaFreshPr: lazy('landViaFreshPr', './lander-fallback-pr.mjs', gone('lander-fallback-pr.mjs')),
    recordAttempt: lazy('recordAttempt', './lander-fallback-log.mjs', () => ({ ok: false, attempt: null, why: 'lander-fallback-log.mjs is not installed' })),
    listAttempts: lazy('listAttempts', './lander-fallback-log.mjs', () => []),
    repoDir: async () => str(deps.repoDir, 1000) || (await s()).repo,
    hold: async () => deps.hold || (await import('./ci-skip.mjs')).defaultHold(await s(), { log: deps.log || (() => {}) }),
    markLanded: async (args) => {
      if (typeof deps.markLanded === 'function') return deps.markLanded(args);
      const store = deps.store || (await (await import('./store.mjs')).makeStore({ by: 'lander', repo: (await s()).repo }));
      return markLandedInStore({ store, buildId: args.buildId, pr: args.pr, at: args.at });
    },
  };
}

const HELD = /^main is held\b/i;
const ASK = 'ci-skip-ask';

/**
 * Land a build through the fallback: combine, fresh PR, landed.
 *
 *   build    the build record (its id, title and steps)
 *   reason   why the regular path gave up (shouldFallback's reason)
 *   deps     optional stand-ins: combineStepBranches, removeCombineWorktree, resolveConflict, landViaFreshPr,
 *            recordAttempt, listAttempts (the sibling modules' exports), markLanded({ buildId, build, pr, at }) →
 *            { ok, error? }, store (store.mjs shape, for the default markLanded), hold ({ blocksLanding(buildId) }),
 *            s (the lander's settings), repoDir, now, log, pr (more arguments for landViaFreshPr), logOptions (the
 *            third argument of recordAttempt / second of listAttempts)
 *
 * → { ok, landed, attempt, … }: `attempt` is the last one recorded in this run (null when nothing ran). Besides:
 *   busy     another run of this build is in flight (nothing was done)
 *   capped   the build has had its MAX_FALLBACK_ATTEMPTS failed runs (nothing was done): it needs a hand
 *   waiting  'main-held' | 'ci-skip-ask': the run stopped without failing; call again later
 *   error, prNumber, prUrl, branch
 * It never throws.
 */
export async function runLanderFallback({ build, reason, deps = {} } = {}) {
  const out = { ok: false, landed: false, attempt: null };
  const buildId = str(build?.id, 200);
  if (!buildId) return { ...out, error: 'no build' };
  if (!REASONS.includes(reason)) return { ...out, error: `reason is not one of ${REASONS.join(' | ')}` };
  if (running.has(buildId)) return { ...out, busy: true, error: `a fallback run of ${buildId} is already in flight` };
  running.add(buildId);
  try { return await run({ build, buildId, reason, deps, out }); }
  catch (e) { return { ...out, error: str(e?.message || e, 400) || 'failed' }; }
  finally { running.delete(buildId); }
}

async function run({ build, buildId, reason, deps, out }) {
  const p = parts(deps);
  const now = typeof deps.now === 'function' ? deps.now : nowIso;
  const log = typeof deps.log === 'function' ? deps.log : () => {};
  const branch = `land/${buildId}`;
  let last = null;
  /** One stage outcome on the record. A record that could not be written never stops the landing itself. */
  const record = async (stage, ok, more = {}) => {
    const a = { reason, stage, ok, branch, at: now(), ...more };
    let kept = null;
    try { const r = await p.recordAttempt(buildId, a, deps.logOptions); kept = r?.ok === false ? null : r?.attempt || null; if (r?.ok === false) log(`${buildId}: fallback attempt not recorded (${str(r.why, 200)})`); }
    catch (e) { log(`${buildId}: fallback attempt not recorded (${str(e?.message || e, 200)})`); }
    last = kept || a;
    return last;
  };
  const stop = (more = {}) => ({ ...out, ...more, attempt: last, branch });

  let attempts = [];
  try { const l = await p.listAttempts(buildId, deps.logOptions); attempts = Array.isArray(l) ? l : []; } catch { attempts = []; }

  /** landed: the store write, its record, the combine worktree taken away. */
  const finish = async (pr, worktree) => {
    let m;
    try { m = await p.markLanded({ buildId, build, pr, at: now() }); } catch (e) { m = { ok: false, error: str(e?.message || e, 300) }; }
    const ids = { prNumber: pr.prNumber, prUrl: pr.prUrl, ci: pr.ci };
    if (!m?.ok) {
      const error = `PR #${pr.prNumber} is merged, but the build could not be marked landed: ${str(m?.error || m?.why, 300) || 'no reason given'}`;
      await record('landed', false, { ...ids, error });
      return stop({ merged: true, prNumber: pr.prNumber, prUrl: pr.prUrl, error });
    }
    await record('landed', true, ids);
    waiting.delete(buildId);
    if (worktree) { try { await p.removeCombineWorktree({ repoDir: await p.repoDir(), worktree }); } catch (e) { log(`${buildId}: the combine worktree was left (${str(e?.message || e, 200)})`); } }
    return stop({ ok: true, landed: true, prNumber: pr.prNumber, prUrl: pr.prUrl });
  };

  // the cap: failed runs so far (a run stops at its first failed stage, so one failed record is one failed run)
  const failed = attempts.filter((a) => a?.ok === false).length;
  if (failed >= MAX_FALLBACK_ATTEMPTS) {
    return { ...out, capped: true, branch, error: `the landing fallback has failed ${failed} times on ${buildId} (the cap is ${MAX_FALLBACK_ATTEMPTS}): it needs a hand` };
  }

  // a PR this fallback already merged, with the build still not marked landed: only the mark is owed (nothing is
  // combined or merged a second time). Read from the record: the last merge that went through, with no landed after it.
  const lastOf = (stage) => attempts.map((a, i) => ({ a, i })).filter((x) => x.a?.stage === stage && x.a.ok === true).pop();
  const mergedBefore = lastOf('merge');
  if (mergedBefore && !(lastOf('landed')?.i > mergedBefore.i)) {
    const prNumber = num(mergedBefore.a.prNumber);
    const m0 = num(obj(build.landing?.lastMerge).pr) === prNumber ? obj(build.landing.lastMerge) : {};
    return finish({ prNumber, prUrl: str(mergedBefore.a.prUrl, 500), ci: str(mergedBefore.a.ci, 40) || 'passed', mergeSha: str(m0.sha, 64), head: str(m0.head, 64) }, '');
  }

  // the main hold: while main is not green nothing lands, by any path. Not a failed attempt: the run waits.
  try {
    const h = await (await p.hold()).blocksLanding(buildId);
    if (h?.held) return stop({ waiting: 'main-held', error: `main is held (${str(h.why, 300) || 'main is not green'}): nothing lands until it is green again` });
  } catch (e) { log(`${buildId}: main hold not read (${str(e?.message || e, 200)}): the PR stage checks it again`); }

  // ---- 1. combine (a run that stopped to wait goes on with the branch it already combined)
  let worktree = '';
  const w = waiting.get(buildId);
  if (w && w.worktree && existsSync(w.worktree)) worktree = w.worktree;
  else {
    waiting.delete(buildId);
    const sessions = [];
    const onConflict = async (c) => { const r = await p.resolveConflict(c); if (r?.sessionId) sessions.push(str(r.sessionId, 120)); return r; };
    let c;
    try { c = await p.combineStepBranches({ buildId, repoDir: await p.repoDir(), stepBranches: stepBranchesOf(build), onConflict }); }
    catch (e) { c = { ok: false, error: str(e?.message || e, 400) || 'combine failed' }; }
    const conflicts = Array.isArray(c?.conflicts) ? c.conflicts : [];
    const files = [...new Set(conflicts.flatMap((x) => (Array.isArray(x?.files) ? x.files : typeof x === 'string' ? [x] : [])))];
    const open = conflicts.filter((x) => x && typeof x === 'object' && x.resolved !== true);
    if (!c?.ok) {
      const error = str(c?.error, 1000) || 'the step branches could not be combined';
      // a conflict nobody resolved is the conflict stage's failure; anything else is the combine's own
      await record(open.length ? 'conflict' : 'combine', false, { error, ...(files.length ? { conflicts: files } : {}) });
      if (c?.worktree) { try { await p.removeCombineWorktree({ repoDir: await p.repoDir(), worktree: c.worktree }); } catch { /* left for the next run to replace */ } }
      return stop({ error });
    }
    if (conflicts.length) await record('conflict', true, { conflicts: files });
    await record('combine', true);
    worktree = str(c.worktree, 1000);
  }

  // ---- 2. the fresh PR
  let r;
  try { r = await p.landViaFreshPr({ buildId, branch, worktree, title: `Land ${str(build.title, 120) || buildId} (lander fallback)`, build, ...obj(deps.pr) }); }
  catch (e) { r = { ok: false, error: str(e?.message || e, 400) || 'the PR stage failed' }; }
  r = obj(r);
  const ids = { ...(num(r.prNumber) ? { prNumber: num(r.prNumber) } : {}), ...(str(r.prUrl) ? { prUrl: str(r.prUrl, 500) } : {}), ...(str(r.ci) ? { ci: str(r.ci, 40) } : {}) };
  const error = str(r.error, 1000);
  const resumed = !!w && worktree === w.worktree;
  const wait = (kind, stage) => { waiting.set(buildId, { worktree, kind, stage }); return stop({ waiting: kind, error, prNumber: ids.prNumber, prUrl: ids.prUrl }); };
  const gone = async (stage, why) => { waiting.delete(buildId); await record(stage, false, { ...ids, error: error || why }); return stop({ error: error || why, prNumber: ids.prNumber, prUrl: ids.prUrl }); };
  // stages a resumed run already recorded are not recorded again
  const done = resumed ? ['push', 'pr', 'ci', 'merge'].slice(0, ['push', 'pr', 'ci', 'merge'].indexOf(w.stage)) : [];
  const pass = async (stage) => { if (!done.includes(stage)) await record(stage, true, stage === 'push' ? {} : ids); };

  if (!r.merged && HELD.test(error) && !num(r.prNumber)) return wait('main-held', 'push');
  if (!str(r.head) && !num(r.prNumber) && !r.merged) return gone('push', 'the branch could not be pushed');
  await pass('push');
  if (!num(r.prNumber)) return gone('pr', 'no PR was opened');
  await pass('pr');
  if (!r.merged) {
    if (r.ciSkip === ASK) return wait(ASK, 'ci');
    if (HELD.test(error)) { const ran = r.ci === 'passed' || r.ci === 'skipped'; if (ran) await pass('ci'); return wait('main-held', ran ? 'merge' : 'ci'); }
    if (r.ci !== 'passed' && r.ci !== 'skipped') return gone('ci', r.ci === 'failed' ? 'CI is red' : 'CI did not finish');
    await pass('ci');
    return gone('merge', 'the PR was not merged');
  }
  await pass('ci');
  await pass('merge');

  // ---- 3. landed
  return finish({ prNumber: num(r.prNumber), prUrl: str(r.prUrl, 500), ci: str(r.ci, 40), mergeSha: str(r.mergeSha, 64), head: str(r.head, 64) }, worktree);
}

/** Tests only: forget the in-flight and waiting runs of this process. */
export function resetFallbackState() { running.clear(); waiting.clear(); }
