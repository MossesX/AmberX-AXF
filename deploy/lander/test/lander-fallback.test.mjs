// Landing fallback, the orchestration: when it may start (each reason, never before N failed tries), and a run with every part stubbed (combine, conflict, PR, log, hold, mark landed).
import assert from 'node:assert/strict';
import { test, beforeEach } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryStore } from '../store.mjs';
import { LANDER_FALLBACK_AFTER, MAX_FALLBACK_ATTEMPTS, REASONS, fallbackAfter, isEmptyLanderPr, isFallbackRunning, isMainGateRefusal, markLandedInStore, resetFallbackState, runLanderFallback, shouldFallback, stepBranchesOf } from '../lander-fallback.mjs';

const NOW = '2026-11-29T10:00:00.000Z';
const ago = (min) => new Date(Date.parse(NOW) - min * 60000).toISOString();
const build = (more = {}) => ({
  id: 'b1', title: 'Build one', flow: 'pipeline-2', status: 'build-complete', statusAt: ago(5), landing: { attempt: 3 },
  steps: [{ id: 's1', status: 'completed', branch: 'claude/b1--s1' }, { id: 's2', status: 'completed', branch: 'claude/b1--s2' }],
  ...more,
});
const EMPTY_PR = { number: 950, changedFiles: 0, commits: [{ message: 'b1: started' }] };
const GATE = 'remote: error: GH006: Protected branch update failed for refs/heads/main';

/** Every part of a run, stubbed; `calls` is what was called, in order, `attempts` what was recorded. */
function stubs(over = {}) {
  const calls = []; const attempts = over.attempts ? [...over.attempts] : [];
  const worktree = mkdtempSync(join(tmpdir(), 'lander-fallback-test-'));
  const deps = {
    repoDir: '/repo', now: () => NOW,
    hold: { blocksLanding: async () => ({ held: false, why: '' }) },
    combineStepBranches: async (a) => { calls.push('combine'); deps.combineArgs = a; return { ok: true, branch: 'land/b1', worktree, merged: a.stepBranches, conflicts: [] }; },
    removeCombineWorktree: (a) => { calls.push('remove-worktree'); deps.removed = a; },
    resolveConflict: async (c) => { calls.push('resolve'); deps.conflictArgs = c; return { resolved: true, sessionId: 'fix-1' }; },
    landViaFreshPr: async (a) => { calls.push('pr'); deps.prArgs = a; return { ok: true, prNumber: 970, prUrl: 'https://example.test/pull/970', ci: 'passed', merged: true, head: 'a'.repeat(40), mergeSha: 'b'.repeat(40) }; },
    recordAttempt: async (id, a) => { const kept = { n: attempts.length + 1, ...a }; attempts.push(kept); return { ok: true, attempt: kept }; },
    listAttempts: async () => [...attempts],
    markLanded: async (a) => { calls.push('mark-landed'); deps.markArgs = a; return { ok: true }; },
    ...over.deps,
  };
  return { deps, calls, attempts, worktree, stages: () => attempts.map((a) => `${a.stage}:${a.ok ? 'ok' : 'failed'}`) };
}
beforeEach(() => resetFallbackState());

// ---- shouldFallback

test('empty-lander-pr: the lander PR holds only the empty started commit', () => {
  assert.deepEqual(shouldFallback({ build: build(), failedTries: 3, landerPr: EMPTY_PR, now: NOW }), { fallback: true, reason: 'empty-lander-pr' });
  assert.equal(isEmptyLanderPr({ commits: ['b1: started'] }), true);
  assert.equal(isEmptyLanderPr({ commits: ['b1: started', 'Merge claude/b1--s1'] }), false);
  assert.equal(isEmptyLanderPr({ changedFiles: 4, commits: [{ message: 'started' }] }), false);
  assert.equal(isEmptyLanderPr({ changed_files: 0, merged: true }), false);
  assert.equal(isEmptyLanderPr(null), false);
});

test('main-gate-refused: the main gate refused a direct push', () => {
  assert.deepEqual(shouldFallback({ build: build(), failedTries: 3, lastError: GATE, now: NOW }), { fallback: true, reason: 'main-gate-refused' });
  assert.equal(shouldFallback({ build: build(), failedTries: 4, lastError: new Error('the main gate refused the push'), now: NOW }).reason, 'main-gate-refused');
  // left out, the build's recorded failure is read
  assert.equal(shouldFallback({ build: build({ status: 'failed', failure: { status: 'merging-main', why: 'direct push to main was refused' } }), now: NOW }).reason, 'main-gate-refused');
  assert.equal(isMainGateRefusal('CI is red on PR #950'), false);
});

test('stuck-finished: finished and not moved to landing for over 15 minutes', () => {
  assert.deepEqual(shouldFallback({ build: build({ statusAt: ago(16) }), failedTries: 3, now: NOW }), { fallback: true, reason: 'stuck-finished' });
  assert.deepEqual(shouldFallback({ build: build({ statusAt: ago(15) }), failedTries: 3, now: NOW }), { fallback: false, reason: 'no-fallback-reason' });
  // a build that did move to landing is not stuck, however long ago
  assert.equal(shouldFallback({ build: build({ status: 'running-ci', statusAt: ago(90) }), failedTries: 3, now: NOW }).fallback, false);
});

test('never before the regular path has failed N tries', () => {
  assert.equal(LANDER_FALLBACK_AFTER, 3);
  const all = { build: build({ statusAt: ago(60) }), landerPr: EMPTY_PR, lastError: GATE, now: NOW };
  for (const failedTries of [0, 1, 2]) assert.deepEqual(shouldFallback({ ...all, failedTries }), { fallback: false, reason: 'regular-path-still-trying' });
  assert.equal(shouldFallback({ ...all, failedTries: 3 }).fallback, true);
  // left out, the landing run's own count is read
  assert.equal(shouldFallback({ ...all, build: build({ landing: { attempt: 2 } }) }).fallback, false);
  assert.equal(shouldFallback({ ...all, build: build({ landing: { attempt: 3 } }) }).fallback, true);
  // the env override
  assert.equal(fallbackAfter({ LANDER_FALLBACK_AFTER: '5' }), 5);
  assert.equal(fallbackAfter({ LANDER_FALLBACK_AFTER: 'soon' }), 3);
  assert.equal(shouldFallback({ ...all, failedTries: 4, env: { LANDER_FALLBACK_AFTER: '5' } }).fallback, false);
  assert.equal(shouldFallback({ ...all, failedTries: 1, env: { LANDER_FALLBACK_AFTER: '1' } }).fallback, true);
});

test('only when every step is done, and never for a landed build', () => {
  const all = { failedTries: 9, landerPr: EMPTY_PR, lastError: GATE, now: NOW };
  const half = build({ status: 'building', steps: [{ id: 's1', status: 'completed' }, { id: 's2', status: 'building' }] });
  assert.deepEqual(shouldFallback({ ...all, build: half }), { fallback: false, reason: 'steps-not-done' });
  assert.equal(shouldFallback({ ...all, build: build({ steps: [] }) }).reason, 'steps-not-done');
  // a skipped step does not count
  assert.equal(shouldFallback({ ...all, build: build({ steps: [{ id: 's1', status: 'in-pr' }, { id: 's2', status: 'pending', skip: true }] }) }).fallback, true);
  assert.equal(shouldFallback({ ...all, build: build({ status: 'landed' }) }).reason, 'already-landed');
  assert.equal(shouldFallback({ ...all }).reason, 'not-a-build');
});

// ---- runLanderFallback

test('success: combine, fresh PR, then the build is marked landed', async () => {
  const x = stubs();
  const r = await runLanderFallback({ build: build(), reason: 'empty-lander-pr', deps: x.deps });
  assert.equal(r.ok, true); assert.equal(r.landed, true); assert.equal(r.prNumber, 970);
  assert.deepEqual(x.calls, ['combine', 'pr', 'mark-landed', 'remove-worktree']);
  assert.deepEqual(x.deps.combineArgs.stepBranches, ['claude/b1--s1', 'claude/b1--s2']);
  assert.equal(x.deps.combineArgs.buildId, 'b1'); assert.equal(x.deps.combineArgs.repoDir, '/repo');
  assert.equal(typeof x.deps.combineArgs.onConflict, 'function');
  assert.equal(x.deps.prArgs.branch, 'land/b1'); assert.equal(x.deps.prArgs.worktree, x.worktree); assert.match(x.deps.prArgs.title, /Build one/);
  assert.deepEqual(x.deps.markArgs.pr, { prNumber: 970, prUrl: 'https://example.test/pull/970', ci: 'passed', mergeSha: 'b'.repeat(40), head: 'a'.repeat(40) });
  assert.deepEqual(x.stages(), ['combine:ok', 'push:ok', 'pr:ok', 'ci:ok', 'merge:ok', 'landed:ok']);
  assert.ok(x.attempts.every((a) => a.reason === 'empty-lander-pr' && a.branch === 'land/b1'));
  assert.equal(r.attempt.stage, 'landed'); assert.equal(r.attempt.ok, true); assert.equal(r.attempt.prNumber, 970);
  assert.equal(isFallbackRunning('b1'), false);
});

test('success writes landed to the builds store with the merge evidence (the lander\'s own seam)', async () => {
  const store = memoryStore([build({ status: 'failed', failedFrom: 'merging-pr', failure: { status: 'merging-pr', why: GATE }, mergeLine: { position: 1, waitingFor: null } })]);
  const x = stubs({ deps: { markLanded: undefined, store } });
  const r = await runLanderFallback({ build: store.read()[0], reason: 'main-gate-refused', deps: x.deps });
  assert.equal(r.landed, true, r.error);
  const b = store.read()[0];
  assert.equal(b.status, 'landed'); assert.equal(b.landing.state, 'landed');
  assert.equal(b.failure, undefined); assert.equal(b.mergeLine, undefined);
  assert.deepEqual(b.landed, { pr: 970, sha: 'b'.repeat(40), mergedAt: NOW, ci: 'success', ciAt: NOW });
  assert.deepEqual(b.landing.merged, [970]); assert.equal(b.landing.lastMerge.viaFallback, true);
  assert.ok(b.steps.every((s) => s.status === 'in-pr' && s.prNumber === 970));
  // a merge the store has no record of is never called landed
  const none = await markLandedInStore({ store: memoryStore([build()]), buildId: 'b1', pr: { prNumber: 970 } });
  assert.equal(none.ok, false); assert.match(none.error, /no merge is recorded/);
});

test('a conflict goes to the fix session; resolved, the run lands', async () => {
  const x = stubs();
  x.deps.combineStepBranches = async (a) => {
    x.calls.push('combine');
    const c = { buildId: 'b1', worktree: x.worktree, branch: 'land/b1', stepBranch: 'claude/b1--s2', files: ['a.txt'] };
    const answer = await a.onConflict(c);
    return { ok: true, branch: 'land/b1', worktree: x.worktree, merged: a.stepBranches, conflicts: [{ stepBranch: c.stepBranch, files: c.files, resolved: answer.resolved, sessionId: answer.sessionId }] };
  };
  const r = await runLanderFallback({ build: build(), reason: 'stuck-finished', deps: x.deps });
  assert.equal(r.landed, true);
  assert.equal(x.deps.conflictArgs.stepBranch, 'claude/b1--s2');
  assert.deepEqual(x.stages().slice(0, 2), ['conflict:ok', 'combine:ok']);
  assert.deepEqual(x.attempts[0].conflicts, ['a.txt']);
});

test('combine failure: recorded, nothing pushed, not landed', async () => {
  const x = stubs({ deps: { combineStepBranches: async () => ({ ok: false, branch: 'land/b1', worktree: '', merged: [], conflicts: [], error: 'fetch: could not read from remote' }) } });
  const r = await runLanderFallback({ build: build(), reason: 'empty-lander-pr', deps: x.deps });
  assert.equal(r.ok, false); assert.equal(r.landed, false); assert.match(r.error, /fetch/);
  assert.deepEqual(x.calls, []);
  assert.deepEqual(x.stages(), ['combine:failed']);
  assert.equal(r.attempt.stage, 'combine'); assert.equal(r.attempt.ok, false); assert.match(r.attempt.error, /fetch/);

  // a conflict nobody resolved is the conflict stage's failure, with its files
  const y = stubs({ deps: { combineStepBranches: async () => ({ ok: false, branch: 'land/b1', worktree: '/tmp/gone', merged: ['claude/b1--s1'], conflicts: [{ stepBranch: 'claude/b1--s2', files: ['a.txt', 'b.txt'], resolved: false, sessionId: 'fix-1' }], error: 'conflict merging claude/b1--s2 (a.txt, b.txt): not resolved' }) } });
  const r2 = await runLanderFallback({ build: build(), reason: 'empty-lander-pr', deps: y.deps });
  assert.equal(r2.landed, false);
  assert.deepEqual(y.stages(), ['conflict:failed']);
  assert.deepEqual(y.attempts[0].conflicts, ['a.txt', 'b.txt']);
  assert.deepEqual(y.calls, ['remove-worktree']);

  // a combine that throws is a failed combine, not a crash
  const z = stubs({ deps: { combineStepBranches: async () => { throw new Error('git is gone'); } } });
  const r3 = await runLanderFallback({ build: build(), reason: 'empty-lander-pr', deps: z.deps });
  assert.equal(r3.ok, false); assert.match(r3.error, /git is gone/); assert.deepEqual(z.stages(), ['combine:failed']);
});

test('CI failure: recorded with the PR, never merged or marked landed', async () => {
  const x = stubs({ deps: { landViaFreshPr: async () => ({ ok: false, prNumber: 970, prUrl: 'https://example.test/pull/970', ci: 'failed', merged: false, head: 'a'.repeat(40), error: 'CI is red on PR #970' }) } });
  const r = await runLanderFallback({ build: build(), reason: 'empty-lander-pr', deps: x.deps });
  assert.equal(r.ok, false); assert.equal(r.landed, false); assert.equal(r.prNumber, 970);
  assert.deepEqual(x.calls, ['combine']);
  assert.deepEqual(x.stages(), ['combine:ok', 'push:ok', 'pr:ok', 'ci:failed']);
  assert.deepEqual({ ci: r.attempt.ci, prNumber: r.attempt.prNumber, error: r.attempt.error }, { ci: 'failed', prNumber: 970, error: 'CI is red on PR #970' });
});

test('each later stage that stops is the one recorded as failed', async () => {
  const run = async (answer) => { const x = stubs({ deps: { landViaFreshPr: async () => answer } }); const r = await runLanderFallback({ build: build(), reason: 'empty-lander-pr', deps: x.deps }); return { r, x }; };
  const push = await run({ ok: false, prNumber: 0, ci: '', merged: false, head: '', error: 'push of land/b1 was rejected' });
  assert.deepEqual(push.x.stages(), ['combine:ok', 'push:failed']);
  const pr = await run({ ok: false, prNumber: 0, ci: '', merged: false, head: 'a'.repeat(40), error: 'the PR could not be opened' });
  assert.deepEqual(pr.x.stages(), ['combine:ok', 'push:ok', 'pr:failed']);
  const merge = await run({ ok: false, prNumber: 970, ci: 'passed', merged: false, head: 'a'.repeat(40), error: 'merge refused (405)' });
  assert.deepEqual(merge.x.stages(), ['combine:ok', 'push:ok', 'pr:ok', 'ci:ok', 'merge:failed']);
  assert.equal(merge.r.landed, false);
  const marked = stubs({ deps: { markLanded: async () => ({ ok: false, error: 'landed needs the merge commit' }) } });
  const r = await runLanderFallback({ build: build(), reason: 'empty-lander-pr', deps: marked.deps });
  assert.equal(r.ok, false); assert.equal(r.landed, false); assert.equal(r.merged, true);
  assert.deepEqual(marked.stages().slice(-2), ['merge:ok', 'landed:failed']);
});

test('a merged PR whose build was not marked landed: the next run only marks it', async () => {
  const x = stubs({ attempts: [{ n: 1, reason: 'empty-lander-pr', stage: 'merge', ok: true, branch: 'land/b1', prNumber: 970, ci: 'passed' }, { n: 2, reason: 'empty-lander-pr', stage: 'landed', ok: false, branch: 'land/b1', prNumber: 970, error: 'store down' }] });
  const b = build({ landing: { attempt: 3, lastMerge: { pr: 970, sha: 'b'.repeat(40), head: 'a'.repeat(40) } } });
  const r = await runLanderFallback({ build: b, reason: 'empty-lander-pr', deps: x.deps });
  assert.equal(r.landed, true);
  assert.deepEqual(x.calls, ['mark-landed']);
  assert.equal(x.deps.markArgs.pr.mergeSha, 'b'.repeat(40));
  assert.deepEqual(x.stages().slice(-1), ['landed:ok']);
});

test('lock: one run per build at a time', async () => {
  let release; const gate = new Promise((res) => { release = res; });
  const x = stubs();
  const combine = x.deps.combineStepBranches;
  x.deps.combineStepBranches = async (a) => { await gate; return combine(a); };
  const first = runLanderFallback({ build: build(), reason: 'empty-lander-pr', deps: x.deps });
  await new Promise((res) => setImmediate(res));
  assert.equal(isFallbackRunning('b1'), true);
  const second = await runLanderFallback({ build: build(), reason: 'empty-lander-pr', deps: x.deps });
  assert.deepEqual({ ok: second.ok, landed: second.landed, attempt: second.attempt, busy: second.busy }, { ok: false, landed: false, attempt: null, busy: true });
  // another build is not locked out
  const other = stubs();
  assert.equal((await runLanderFallback({ build: build({ id: 'b2' }), reason: 'empty-lander-pr', deps: other.deps })).landed, true);
  release();
  assert.equal((await first).landed, true);
  assert.deepEqual(x.calls.filter((c) => c === 'combine'), ['combine']);
  // the lock is given back, also by a run that throws
  assert.equal(isFallbackRunning('b1'), false);
  const bad = stubs({ deps: { listAttempts: async () => [], recordAttempt: async () => { throw new Error('log down'); }, combineStepBranches: async () => ({ ok: false, error: 'no' }) } });
  assert.equal((await runLanderFallback({ build: build(), reason: 'empty-lander-pr', deps: bad.deps })).ok, false);
  assert.equal(isFallbackRunning('b1'), false);
});

test('cap: three failed runs per build, then nothing more is tried', async () => {
  assert.equal(MAX_FALLBACK_ATTEMPTS, 3);
  const x = stubs({ deps: { landViaFreshPr: async () => ({ ok: false, prNumber: 970, ci: 'failed', merged: false, head: 'a'.repeat(40), error: 'CI is red' }) } });
  for (let i = 1; i <= 3; i++) {
    const r = await runLanderFallback({ build: build(), reason: 'empty-lander-pr', deps: x.deps });
    assert.equal(r.capped, undefined, `run ${i} still runs`); assert.equal(r.attempt.stage, 'ci');
  }
  const before = x.attempts.length;
  const r = await runLanderFallback({ build: build(), reason: 'empty-lander-pr', deps: x.deps });
  assert.deepEqual({ ok: r.ok, landed: r.landed, attempt: r.attempt, capped: r.capped }, { ok: false, landed: false, attempt: null, capped: true });
  assert.match(r.error, /needs a hand/);
  assert.equal(x.calls.filter((c) => c === 'combine').length, 3);
  assert.equal(x.attempts.length, before);
});

test('waiting is not failing: a held main and an unanswered CI skip use no attempt', async () => {
  const held = stubs({ deps: { hold: { blocksLanding: async () => ({ held: true, why: 'main is red' }) } } });
  const r = await runLanderFallback({ build: build(), reason: 'empty-lander-pr', deps: held.deps });
  assert.deepEqual({ ok: r.ok, landed: r.landed, waiting: r.waiting }, { ok: false, landed: false, waiting: 'main-held' });
  assert.deepEqual(held.calls, []); assert.deepEqual(held.attempts, []);

  // the gate asks a person: the run stops, and goes on with the same combined branch once it is called again
  let answered = false;
  const x = stubs();
  const merged = x.deps.landViaFreshPr;
  x.deps.landViaFreshPr = async (a) => (answered ? merged(a) : (x.calls.push('pr'), { ok: false, prNumber: 970, prUrl: 'https://example.test/pull/970', ci: '', ciSkip: 'ci-skip-ask', merged: false, head: 'a'.repeat(40), error: 'a CI skip waits for an answer' }));
  for (let i = 0; i < 5; i++) {
    const w = await runLanderFallback({ build: build(), reason: 'empty-lander-pr', deps: x.deps });
    assert.equal(w.waiting, 'ci-skip-ask'); assert.equal(w.landed, false);
  }
  assert.deepEqual(x.stages(), ['combine:ok', 'push:ok', 'pr:ok']);
  assert.equal(x.calls.filter((c) => c === 'combine').length, 1);
  answered = true;
  const done = await runLanderFallback({ build: build(), reason: 'empty-lander-pr', deps: x.deps });
  assert.equal(done.landed, true);
  assert.deepEqual(x.stages(), ['combine:ok', 'push:ok', 'pr:ok', 'ci:ok', 'merge:ok', 'landed:ok']);
});

test('bad calls are refused without running anything', async () => {
  const x = stubs();
  assert.match((await runLanderFallback({ reason: 'empty-lander-pr', deps: x.deps })).error, /no build/);
  assert.match((await runLanderFallback({ build: build(), reason: 'because', deps: x.deps })).error, /reason/);
  assert.deepEqual(x.calls, []);
  assert.deepEqual(REASONS, ['empty-lander-pr', 'main-gate-refused', 'stuck-finished']);
  assert.deepEqual(stepBranchesOf(build({ steps: [{ id: 's1', status: 'completed' }] })), []);
});
