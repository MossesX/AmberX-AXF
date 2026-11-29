// Landing fallback, end to end (lander@1). Brett, Nov 28 2026: "make the landing fallback a permanent part of the
// pipeline's lander, not just the autofixer."
//
// Drives the whole fallback through the injected deps contract of lander-fallback: shouldFallback, then
// runLanderFallback({ build, reason, deps }) with deps combineStepBranches, resolveConflict, landViaFreshPr,
// recordAttempt, listAttempts and markLanded. Everything below the contract is real where it can be:
//   git        throwaway repos: a bare `origin` whose main refuses a direct push (a pre-receive hook, as the main gate
//              does), a working clone, two or three claude/<build>--sN step branches
//   modules    the real combine, fresh-PR and attempt-log modules are what the deps hand in
//   stubbed    GitHub and CI (the lander tests' fake GitHub, plus the two Actions routes the fallback uses), the CI
//              skip gate, the main hold, the fix session that resolves a conflict, the builds store (in memory)
//
// The sibling modules land in the same PR as this file, so they are looked up when the file runs: beside this file
// first, then in deploy/lander. A module that is not in the worktree skips the suite with a message that names it.
//
//   node --test apps/console-web/server/builds/lander-fallback.e2e.test.js
import assert from 'node:assert/strict';
import { test, beforeEach } from 'node:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../../..');
const LANDER = join(ROOT, 'deploy', 'lander');

const missing = [];
/** A module by the first place it is found in, or null (and its name on the missing list when it is needed). */
async function load(label, files, { optional = false } = {}) {
  for (const f of files) if (existsSync(f)) return import(pathToFileURL(f).href);
  if (!optional) missing.push(label);
  return null;
}
const sibling = (name) => [join(HERE, `${name}.mjs`), join(HERE, `${name}.js`), join(LANDER, `${name}.mjs`)];

const F = await load('lander-fallback', sibling('lander-fallback'));
const C = await load('lander-fallback-combine', sibling('lander-fallback-combine'));
const P = await load('lander-fallback-pr', sibling('lander-fallback-pr'));
const G = await load('lander-fallback-log', sibling('lander-fallback-log'));
const H = await load('deploy/lander/test/helpers.mjs', [join(LANDER, 'test', 'helpers.mjs')]);
const S = await load('deploy/lander/store.mjs', [join(LANDER, 'store.mjs')]);
const L = await load('deploy/lander/lander-core.mjs', [join(LANDER, 'lander-core.mjs')]);
const P2 = await load('framework/core/pipeline-status.mjs', [join(ROOT, 'framework', 'core', 'pipeline-status.mjs')]);
// the Builds page's reading of the record (the "shown on the build" half): checked when it is there
// The path is the Builds page plugin's: uninstall strips the marker line (lifecycle.mentions), the path stays empty and
// the "shown on the build" test skips instead of failing to load.
let U_REL = '';
U_REL = 'apps/console-web/plugins/builds-page/web/fallback-core.mjs'; // axf-plugin:builds-page
const U = U_REL ? await load('Builds page fallback-core', [join(ROOT, U_REL)], { optional: true }) : null;

const SKIP = missing.length ? `lander fallback e2e skipped: ${missing.join(', ')} not in this worktree (the sibling steps of the lander-fallback build land in the same PR)` : false;
if (SKIP) console.log(`# ${SKIP}`);
const e2e = (name, fn) => test(name, { skip: SKIP }, fn);

const CFG = { requiredChecks: [], workflow: 'android.yml', mergeMethod: 'merge', ciTimeoutMin: 5 };
const GITHUB_MERGE = 'AXF_E2E_GITHUB_MERGE';
const START = Date.parse('2026-11-29T10:00:00Z');
const clone = (v) => JSON.parse(JSON.stringify(v));
const NO = { verdict: 'no', rule: '', reasons: [], decision: '', by: '', go: false, record: '' };

/** origin's main takes a push only from the fake GitHub's merge: a direct push is refused the way the main gate refuses it. */
function protectMain(r) {
  const hook = join(r.origin, 'hooks', 'pre-receive');
  writeFileSync(hook, `#!/bin/sh\nwhile read old new ref; do\n  if [ "$ref" = "refs/heads/main" ] && [ -z "$${GITHUB_MERGE}" ]; then\n    echo "GH006: Protected branch update failed for refs/heads/main. Changes must be made through a pull request." >&2\n    exit 1\n  fi\ndone\n`);
  chmodSync(hook, 0o755);
}

/** One try of the regular path's last move: the step work pushed straight to main. → the error it ends in ('' = it went through). */
function directPushToMain(r, branch) {
  const p = spawnSync('git', ['push', 'origin', `origin/${branch}:refs/heads/main`], { cwd: r.work, encoding: 'utf8' });
  return p.status ? p.stderr.trim() : '';
}

/**
 * The fake GitHub of the lander's tests with the two Actions routes the fallback uses on top: the workflow's runs on a
 * head, and the dispatch. `ci` is CI on the head now; a dispatch turns it into `afterDispatch` two reads later. A PR
 * merge is the one push origin's main lets in.
 */
function fakeHub(r, { ci = 'none', afterDispatch = 'success' } = {}) {
  const st = { ci, dispatches: 0, pendingReads: 0 };
  const base = H.github(r, () => (st.pendingReads > 0 ? (st.pendingReads--, 'running') : st.ci));
  const gh = async (method, path, body) => {
    if (method === 'GET' && /\/actions\/workflows\/android\.yml\/runs\?head_sha=[0-9a-f]+/.test(path)) return { total_count: st.dispatches, workflow_runs: [] };
    if (method === 'POST' && path.endsWith('/actions/workflows/android.yml/dispatches')) { st.dispatches++; st.pendingReads = 2; st.ci = afterDispatch; return null; }
    if (method === 'POST' && /rerun/.test(path)) throw new Error('the fallback never re-runs CI');
    if (method === 'PUT' && /\/merge$/.test(path)) { process.env[GITHUB_MERGE] = '1'; try { return await base(method, path, body); } finally { delete process.env[GITHUB_MERGE]; } }
    return base(method, path, body);
  };
  gh.text = base.text; gh.logs = base.logs; gh.prs = base.prs; gh.calls = base.calls; gh.st = st;
  return gh;
}

/**
 * A build `b1` whose steps are all done and that the regular path has not landed, with everything a fallback run needs:
 * the repo, the builds store (b1 holds the active place, b2 waits behind it), the fakes, and the deps of the contract.
 *   steps   { branch: { file: text } }
 *   ci, afterDispatch   the fake CI
 *   gate    (ci) → the CI skip gate's answer (default: no rule matches, CI decides)
 *   fix     the stubbed fix session: async (conflict) → { resolved, sessionId }
 */
function scene(steps, { ci, afterDispatch, gate = () => NO, fix } = {}) {
  const r = H.repo(steps);
  protectMain(r);
  const now = H.clock(START);
  const b1 = {
    id: 'b1', title: 'Build one', flow: 'pipeline-2', status: 'build-complete', statusAt: now(), completedAt: now(), landing: { attempt: 0 },
    steps: Object.keys(steps).map((branch, i) => ({ id: `s${i + 1}`, status: 'completed', branch, title: `step ${i + 1}` })),
  };
  const b2 = { id: 'b2', title: 'Build two', flow: 'pipeline-2', status: 'pending', createdAt: now(), steps: [{ id: 's1', status: 'pending', title: 'step 1' }] };
  const store = S.memoryStore([b1, b2], { now });
  const find = (id) => store.list.find((b) => b.id === id) || null;
  // the attempt log's seam to the same store: read(id) → build, update(id, fn) → the build after the write
  const logStore = { read: (id) => (find(id) ? clone(find(id)) : null), update: (id, fn) => { const b = find(id); if (!b) return null; fn(b); return clone(b); } };
  const logFile = join(mkdtempSync(join(tmpdir(), 'lander-fallback-e2e-')), 'log.jsonl');
  const gh = fakeHub(r, { ci, afterDispatch });
  const asked = [];
  const ciSkip = { landedWith: [], decide: async (q) => { asked.push(q.ci); return gate(q.ci, q); }, landed(x) { this.landedWith.push(x); return ''; } };
  const hold = { held: false, skips: [], blocksLanding: async () => ({ held: hold.held, why: hold.held ? 'main is red' : '' }), skip: async (build, x) => { hold.skips.push({ build, ...x }); return { ok: true, why: '' }; } };
  const calls = []; const sessions = []; const worktrees = [];
  const deps = {
    repoDir: r.work, now, hold,
    combineStepBranches: async (a) => { calls.push('combine'); const c = await C.combineStepBranches(a); if (c.worktree) worktrees.push(c.worktree); return c; },
    removeCombineWorktree: (a) => C.removeCombineWorktree(a),
    resolveConflict: async (c) => { calls.push('fix-session'); sessions.push({ stepBranch: c.stepBranch, files: [...c.files], worktree: c.worktree }); return fix ? fix(c) : { resolved: false, sessionId: '' }; },
    landViaFreshPr: (a) => { calls.push('fresh-pr'); return P.landViaFreshPr(a); },
    pr: { s: r.s, cfg: CFG, gh, ciSkip, hold, sleep: async () => {}, pollMs: 1, now },
    recordAttempt: (id, a, o) => G.recordAttempt(id, a, o),
    listAttempts: (id, o) => G.listAttempts(id, o),
    logOptions: { store: logStore, logFile, now },
    markLanded: ({ buildId, pr, at }) => { calls.push('mark-landed'); return F.markLandedInStore({ store, buildId, pr, at }); },
  };
  const attempts = () => G.listAttempts('b1', deps.logOptions);
  return {
    r, now, store, gh, ciSkip, asked, hold, calls, sessions, worktrees, deps, logFile, attempts,
    b: (id = 'b1') => clone(find(id)),
    stages: async () => (await attempts()).map((a) => `${a.stage}:${a.ok ? 'ok' : 'failed'}`),
    logLines: () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []),
    holder: () => P2.activeBuild(store.read()).active?.id || '',
    remoteHead: (branch) => H.sh(r.work, 'ls-remote', 'origin', `refs/heads/${branch}`).split(/\s+/)[0] || '',
    mainFile: (f) => { H.sh(r.work, 'fetch', '-q', 'origin'); return H.sh(r.work, 'show', `origin/main:${f}`); },
    run: (reason) => F.runLanderFallback({ build: clone(find('b1')), reason, deps }),
  };
}

/** The regular path fails `times` times on the main gate (each a real refused push), counted in the landing run's own count. → the last error */
function regularPathFails(x, times, { from = 0, branch = 'claude/b1--s1' } = {}) {
  let lastError = '';
  for (let i = from + 1; i <= from + times; i++) {
    lastError = directPushToMain(x.r, branch);
    assert.match(lastError, /GH006/, 'the main gate refuses a direct push');
    assert.equal(x.store.write('b1', { landing: { attempt: i } }).build.landing.attempt, i);
  }
  return lastError;
}

beforeEach(() => { if (!SKIP) F.resetFallbackState(); });

e2e('the regular path fails 3 times, then the fallback lands the build, marks it landed and frees the active place', async () => {
  const x = scene({ 'claude/b1--s1': { 'a.txt': 'a\n' }, 'claude/b1--s2': { 'b.txt': 'b\n' }, 'claude/b1--s3': { 'docs/c.md': 'c\n' } });
  assert.equal(F.LANDER_FALLBACK_AFTER, 3);
  assert.equal(x.holder(), 'b1', 'the finished build holds the active place');

  // only after the regular path has failed: every try before the third leaves the fallback off
  let lastError = '';
  for (let i = 1; i <= 3; i++) {
    assert.deepEqual(F.shouldFallback({ build: x.b(), lastError: lastError || 'GH006', now: x.now(), env: {} }), { fallback: false, reason: 'regular-path-still-trying' }, `${i - 1} failed tries: the regular path is still trying`);
    lastError = regularPathFails(x, 1, { from: i - 1 });
  }
  assert.equal(x.b().landing.attempt, 3);
  assert.equal(H.onMain(x.r, 'a.txt'), false, 'nothing of the build is on main');

  // after three: each of the three reasons starts it, and the count is a setting
  const EMPTY_PR = { number: 950, changedFiles: 0, commits: [{ message: 'Build b1: started' }] };
  assert.deepEqual(F.shouldFallback({ build: x.b(), landerPr: EMPTY_PR, now: x.now(), env: {} }), { fallback: true, reason: 'empty-lander-pr' });
  assert.deepEqual(F.shouldFallback({ build: x.b(), lastError: '', now: new Date(START + 16 * 60000).toISOString(), env: {} }), { fallback: true, reason: 'stuck-finished' });
  assert.deepEqual(F.shouldFallback({ build: x.b(), lastError: '', now: x.now(), env: {} }), { fallback: false, reason: 'no-fallback-reason' }, 'three failed tries with none of the three reasons: no fallback');
  assert.deepEqual(F.shouldFallback({ build: x.b(), lastError, now: x.now(), env: { LANDER_FALLBACK_AFTER: '5' } }), { fallback: false, reason: 'regular-path-still-trying' }, 'LANDER_FALLBACK_AFTER raises the count');
  const d = F.shouldFallback({ build: x.b(), lastError, now: x.now(), env: {} });
  assert.deepEqual(d, { fallback: true, reason: 'main-gate-refused' });

  const out = await x.run(d.reason);
  assert.equal(out.error, undefined);
  assert.deepEqual({ ok: out.ok, landed: out.landed, prNumber: out.prNumber, branch: out.branch }, { ok: true, landed: true, prNumber: 1, branch: 'land/b1' });
  assert.deepEqual(x.calls, ['combine', 'fresh-pr', 'mark-landed'], 'no conflict: no fix session');

  // on main, through a PR of its own, CI run once
  for (const f of ['a.txt', 'b.txt', 'docs/c.md']) assert.ok(H.onMain(x.r, f), `${f} is on main`);
  assert.equal(x.gh.prs.size, 1);
  assert.equal(x.gh.prs.get(1).head.ref, 'land/b1');
  assert.equal(x.gh.prs.get(1).merged, true);
  assert.equal(x.gh.st.dispatches, 1, 'CI is started exactly once');
  assert.deepEqual(x.hold.skips, [], 'CI passed: no main hold');
  assert.equal(x.remoteHead('land/b1'), '', 'the landed branch is gone from origin');
  assert.equal(existsSync(x.worktrees[0]), false, 'the combine worktree is taken away');

  // marked landed with the merge evidence, every step in the PR
  const b = x.b();
  assert.equal(b.status, 'landed');
  assert.deepEqual({ pr: b.landed.pr, sha: b.landed.sha }, { pr: 1, sha: H.sh(x.r.work, 'rev-parse', 'origin/main') });
  assert.equal(b.landing.lastMerge.viaFallback, true);
  assert.deepEqual(b.steps.map((s) => [s.status, s.prNumber]), [['in-pr', 1], ['in-pr', 1], ['in-pr', 1]]);

  // the active place is free: nothing holds it, the lander has no build left in its line
  assert.equal(P2.holdsActive(b), false);
  assert.equal(x.holder(), '', 'no build holds the active place');
  assert.equal(L.isLanding(b), false);
  assert.equal(L.pickBuild(x.store.read()).build, null);
  assert.deepEqual(F.shouldFallback({ build: b, lastError, now: x.now(), env: {} }), { fallback: false, reason: 'already-landed' });

  // every stage is on the build and in the pipeline log
  const attempts = await x.attempts();
  assert.deepEqual(attempts.map((a) => `${a.n} ${a.stage}:${a.ok ? 'ok' : 'failed'}`), ['1 combine:ok', '2 push:ok', '3 pr:ok', '4 ci:ok', '5 merge:ok', '6 landed:ok']);
  assert.ok(attempts.every((a) => a.reason === 'main-gate-refused' && a.branch === 'land/b1'));
  assert.deepEqual({ prNumber: attempts[5].prNumber, ci: attempts[5].ci }, { prNumber: 1, ci: 'passed' });
  assert.equal(b.landerFallback.landed, true);
  assert.deepEqual(b.landerFallback.attempts, attempts, 'the record survives the landed write');
  const lines = x.logLines();
  assert.equal(lines.length, 6);
  assert.ok(lines.every((l) => l.event === 'lander-fallback' && l.build === 'b1'));
  assert.deepEqual(lines.map((l) => l.stage), ['combine', 'push', 'pr', 'ci', 'merge', 'landed']);
});

e2e('a conflict between two steps is resolved by the fix session and the build lands', async () => {
  const fix = async (c) => {
    // the stubbed fix session: resolves the file in the worktree the merge stopped in, and stages it
    writeFileSync(join(c.worktree, 'shared.txt'), 'one\ntwo from s1 and s2\nthree\n');
    H.sh(c.worktree, 'add', 'shared.txt');
    return { resolved: true, sessionId: 'fix-session-1' };
  };
  const x = scene({
    'claude/b1--s1': { 'shared.txt': 'one\ntwo from s1\nthree\n' },
    'claude/b1--s2': { 'shared.txt': 'one\ntwo from s2\nthree\n' },
    'claude/b1--s3': { 'c.txt': 'c\n' },
  }, { fix });
  const lastError = regularPathFails(x, 3);
  const d = F.shouldFallback({ build: x.b(), lastError, now: x.now(), env: {} });
  assert.equal(d.fallback, true);

  const out = await x.run(d.reason);
  assert.equal(out.error, undefined);
  assert.deepEqual({ ok: out.ok, landed: out.landed }, { ok: true, landed: true });
  assert.deepEqual(x.calls, ['combine', 'fix-session', 'fresh-pr', 'mark-landed']);
  assert.equal(x.sessions.length, 1, 'one conflict, one fix session');
  assert.deepEqual({ stepBranch: x.sessions[0].stepBranch, files: x.sessions[0].files }, { stepBranch: 'claude/b1--s2', files: ['shared.txt'] });
  assert.equal(x.sessions[0].worktree, x.worktrees[0], 'the session works in the combine worktree');

  assert.equal(x.mainFile('shared.txt'), 'one\ntwo from s1 and s2\nthree', 'main holds the resolved file');
  assert.ok(H.onMain(x.r, 'c.txt'), 'the step after the conflict is merged too');
  assert.equal(x.b().status, 'landed');
  assert.equal(x.holder(), '');

  const attempts = await x.attempts();
  assert.deepEqual(attempts.map((a) => `${a.stage}:${a.ok ? 'ok' : 'failed'}`), ['conflict:ok', 'combine:ok', 'push:ok', 'pr:ok', 'ci:ok', 'merge:ok', 'landed:ok']);
  assert.deepEqual(attempts[0].conflicts, ['shared.txt'], 'the conflicting files are on the attempt');
});

e2e('a conflict the fix session cannot resolve stops the run: nothing is pushed, the build is not landed', async () => {
  const x = scene({
    'claude/b1--s1': { 'shared.txt': 'one\ntwo from s1\nthree\n' },
    'claude/b1--s2': { 'shared.txt': 'one\ntwo from s2\nthree\n' },
  }, { fix: async () => ({ resolved: false, sessionId: 'fix-session-2' }) });
  const lastError = regularPathFails(x, 3);

  const out = await x.run(F.shouldFallback({ build: x.b(), lastError, now: x.now(), env: {} }).reason);
  assert.deepEqual({ ok: out.ok, landed: out.landed }, { ok: false, landed: false });
  assert.match(out.error, /conflict merging claude\/b1--s2 \(shared\.txt\)/);
  assert.deepEqual(x.calls, ['combine', 'fix-session'], 'no PR stage after an open conflict');
  assert.equal(x.gh.prs.size, 0);
  assert.equal(x.remoteHead('land/b1'), '', 'nothing was pushed');
  assert.equal(x.mainFile('shared.txt'), 'one\ntwo\nthree', 'main is untouched');
  assert.equal(x.b().status, 'build-complete');
  assert.equal(x.holder(), 'b1', 'an unlanded build keeps the active place');
  const attempts = await x.attempts();
  assert.deepEqual(attempts.map((a) => `${a.stage}:${a.ok ? 'ok' : 'failed'}`), ['conflict:failed']);
  assert.deepEqual(attempts[0].conflicts, ['shared.txt']);
});

e2e('CI fails: the build stays unlanded with a logged attempt, CI is never run twice, and the attempts are capped', async () => {
  const x = scene({ 'claude/b1--s1': { 'a.txt': 'a\n' }, 'claude/b1--s2': { 'b.txt': 'b\n' } }, { afterDispatch: 'failure' });
  const lastError = regularPathFails(x, 3);
  const reason = F.shouldFallback({ build: x.b(), lastError, now: x.now(), env: {} }).reason;

  const out = await x.run(reason);
  assert.deepEqual({ ok: out.ok, landed: out.landed, prNumber: out.prNumber }, { ok: false, landed: false, prNumber: 1 });
  assert.match(out.error, /CI is red/);
  assert.deepEqual(x.calls, ['combine', 'fresh-pr'], 'the build is not marked landed');

  // unlanded: nothing on main, the PR open, the build where it was, the active place still taken
  assert.equal(H.onMain(x.r, 'a.txt'), false);
  assert.equal(x.gh.prs.get(1).state, 'open');
  assert.ok(!x.gh.calls.some((c) => /\/merge$/.test(c)), 'a red PR is never merged');
  const b = x.b();
  assert.equal(b.status, 'build-complete');
  assert.equal(b.landed, undefined);
  assert.equal(x.holder(), 'b1');

  // the attempt is logged: on the build and in the pipeline log
  const attempts = await x.attempts();
  assert.deepEqual(attempts.map((a) => `${a.stage}:${a.ok ? 'ok' : 'failed'}`), ['combine:ok', 'push:ok', 'pr:ok', 'ci:failed']);
  const red = attempts[3];
  assert.deepEqual({ n: red.n, reason: red.reason, branch: red.branch, prNumber: red.prNumber, ci: red.ci }, { n: 4, reason: 'main-gate-refused', branch: 'land/b1', prNumber: 1, ci: 'failed' });
  assert.match(red.error, /CI is red/);
  assert.equal(out.attempt.n, 4, 'the run hands back the attempt it stopped on');
  assert.deepEqual({ landed: b.landerFallback.landed, lastAt: b.landerFallback.lastAt }, { landed: false, lastAt: red.at });
  const line = x.logLines().pop();
  assert.deepEqual({ event: line.event, build: line.build, attempt: line.attempt, stage: line.stage, ok: line.ok, ci: line.ci }, { event: 'lander-fallback', build: 'b1', attempt: 4, stage: 'ci', ok: false, ci: 'failed' });

  // the failed runs are capped; CI is started once in all of them and never re-run
  for (let i = 2; i <= F.MAX_FALLBACK_ATTEMPTS; i++) {
    const again = await x.run(reason);
    assert.equal(again.ok, false);
    assert.equal(again.capped, undefined, `failed run ${i} is inside the cap`);
  }
  const before = x.calls.length;
  const capped = await x.run(reason);
  assert.deepEqual({ ok: capped.ok, landed: capped.landed, capped: capped.capped }, { ok: false, landed: false, capped: true });
  assert.match(capped.error, /needs a hand/);
  assert.equal(x.calls.length, before, 'a capped run does nothing');
  assert.equal((await x.attempts()).filter((a) => !a.ok).length, F.MAX_FALLBACK_ATTEMPTS);
  assert.equal(x.gh.st.dispatches, 1, 'CI ran once');
  assert.ok(!x.gh.calls.some((c) => /rerun/.test(c)));
  assert.equal(x.gh.prs.size, 1, 'the open PR is reused, not opened again');
  assert.equal(x.b().status, 'build-complete');
});

e2e('CI is skipped when the CI skip gate allows it: no run, merged, the main hold starts', async () => {
  const approved = { verdict: 'ask', rule: 'docs-only', reasons: ['Every changed file is docs.'], decision: 'approved', by: 'brett', go: true, record: 'ci-skip-b1-1' };
  const x = scene({ 'claude/b1--s1': { 'docs/a.md': 'a\n' }, 'claude/b1--s2': { 'docs/b.md': 'b\n' } }, { gate: () => approved });
  const lastError = regularPathFails(x, 3);

  const out = await x.run(F.shouldFallback({ build: x.b(), lastError, now: x.now(), env: {} }).reason);
  assert.equal(out.error, undefined);
  assert.deepEqual({ ok: out.ok, landed: out.landed, prNumber: out.prNumber }, { ok: true, landed: true, prNumber: 1 });
  assert.equal(x.gh.st.dispatches, 0, 'no CI run when the gate lets the head through');
  assert.deepEqual(x.asked, ['none'], 'the gate is asked before CI would start');
  assert.ok(H.onMain(x.r, 'docs/a.md') && H.onMain(x.r, 'docs/b.md'));

  // a merge without CI starts the main hold and closes the skip record
  assert.equal(x.hold.skips.length, 1);
  assert.deepEqual({ build: x.hold.skips[0].build, pr: x.hold.skips[0].pr }, { build: 'b1', pr: 1 });
  assert.equal(x.ciSkip.landedWith.length, 1);

  const b = x.b();
  assert.equal(b.status, 'landed');
  assert.equal(b.landing.lastMerge.ciSkipped, true, 'the merge is marked as one without CI');
  assert.equal(x.holder(), '');
  const attempts = await x.attempts();
  assert.deepEqual(attempts.map((a) => `${a.stage}:${a.ok ? 'ok' : 'failed'}`), ['combine:ok', 'push:ok', 'pr:ok', 'ci:ok', 'merge:ok', 'landed:ok']);
  assert.deepEqual(attempts.slice(3).map((a) => a.ci), ['skipped', 'skipped', 'skipped']);
});

e2e('a CI skip nobody has answered yet waits without a failed attempt, and lands once it is approved', async () => {
  const ask = { verdict: 'ask', rule: 'last-step-only-failure', reasons: ['Only the last step fails.'], decision: '', by: '', go: false, record: 'ci-skip-b1-2' };
  let answer = ask;
  const x = scene({ 'claude/b1--s1': { 'a.txt': 'a\n' }, 'claude/b1--s2': { 'b.txt': 'b\n' } }, { afterDispatch: 'failure', gate: () => answer });
  const lastError = regularPathFails(x, 3);
  const reason = F.shouldFallback({ build: x.b(), lastError, now: x.now(), env: {} }).reason;

  const first = await x.run(reason);
  assert.deepEqual({ ok: first.ok, landed: first.landed, waiting: first.waiting, prNumber: first.prNumber }, { ok: false, landed: false, waiting: 'ci-skip-ask', prNumber: 1 });
  assert.deepEqual(await x.stages(), ['combine:ok', 'push:ok', 'pr:ok'], 'waiting is not failing: no failed attempt');
  assert.equal(H.onMain(x.r, 'a.txt'), false, 'nothing merges before a person answers');
  assert.equal(x.b().status, 'build-complete');

  // Brett approves the skip for this head: the next call goes on with the same branch and PR
  answer = { ...ask, decision: 'approved', by: 'brett', go: true };
  const second = await x.run(reason);
  assert.equal(second.error, undefined);
  assert.deepEqual({ ok: second.ok, landed: second.landed, prNumber: second.prNumber }, { ok: true, landed: true, prNumber: 1 });
  assert.deepEqual(x.calls, ['combine', 'fresh-pr', 'fresh-pr', 'mark-landed'], 'the branch is not combined a second time');
  assert.equal(x.gh.st.dispatches, 1, 'the red run is not repeated');
  assert.equal(x.gh.prs.size, 1);
  assert.deepEqual(await x.stages(), ['combine:ok', 'push:ok', 'pr:ok', 'ci:ok', 'merge:ok', 'landed:ok']);
  assert.equal(x.hold.skips.length, 1);
  assert.equal(x.b().status, 'landed');
  assert.equal(x.holder(), '');
});

e2e('a held main stops the run before anything is combined, without a failed attempt', async () => {
  const x = scene({ 'claude/b1--s1': { 'a.txt': 'a\n' }, 'claude/b1--s2': { 'b.txt': 'b\n' } });
  const lastError = regularPathFails(x, 3);
  x.hold.held = true;
  const out = await x.run(F.shouldFallback({ build: x.b(), lastError, now: x.now(), env: {} }).reason);
  assert.deepEqual({ ok: out.ok, landed: out.landed, waiting: out.waiting }, { ok: false, landed: false, waiting: 'main-held' });
  assert.deepEqual(x.calls, []);
  assert.deepEqual(await x.attempts(), []);
  assert.equal(x.gh.prs.size, 0);
});

test('the attempts are shown on the build: the Builds page reads the record the fallback wrote', { skip: SKIP || (U ? false : 'lander fallback e2e: the Builds page fallback-core is not in this worktree (it lands in the same PR, and leaves with the plugin)') }, async () => {
  // a failed run first, then CI turns green and the next run lands
  const x = scene({ 'claude/b1--s1': { 'a.txt': 'a\n' }, 'claude/b1--s2': { 'b.txt': 'b\n' } }, { afterDispatch: 'failure' });
  assert.equal(U.fallbackSection(x.b().landerFallback), null, 'a build that never fell back shows no section');
  const lastError = regularPathFails(x, 3);
  const reason = F.shouldFallback({ build: x.b(), lastError, now: x.now(), env: {} }).reason;

  await x.run(reason);
  let section = U.fallbackSection(x.b().landerFallback);
  assert.equal(section.landed, false);
  assert.equal(section.badge.label, 'fallback failed');
  assert.equal(section.rows.length, 4);
  assert.deepEqual({ n: section.rows[0].n, stage: section.rows[0].stage, result: section.rows[0].result, ci: section.rows[0].ci, pr: section.rows[0].pr }, { n: 4, stage: 'running CI', result: 'failed', ci: 'CI failed', pr: 'PR #1' }, 'newest first');
  assert.equal(section.rows[0].reason, 'main gate refused the push');
  assert.match(section.rows[0].error, /CI is red/);

  x.gh.st.ci = 'success';
  const out = await x.run(reason);
  assert.equal(out.landed, true);
  section = U.fallbackSection(x.b().landerFallback);
  assert.equal(section.landed, true);
  assert.equal(section.badge.label, 'landed by fallback');
  assert.equal(section.rows[0].stage, 'landed');
  assert.equal(section.rows.length, 10);
});
