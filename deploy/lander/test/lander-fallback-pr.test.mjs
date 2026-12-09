// Landing fallback, the fresh PR: push land/<build>, one PR, the CI skip gate, CI once, the merge (real git, a fake GitHub, stubbed gate and hold).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { github, repo, sh } from './helpers.mjs';
import { makeCiSkip } from '../ci-skip.mjs';
import { landBranch, landViaFreshPr } from '../lander-fallback-pr.mjs';

const CFG = { requiredChecks: [], workflow: 'android.yml', mergeMethod: 'merge', ciTimeoutMin: 5 };
const STEPS = { 'claude/b1--s1': { 'a.txt': 'a\n' }, 'claude/b1--s2': { 'docs/b.md': 'b\n' } };

/**
 * The combined branch as lander-fallback-combine.mjs leaves it: land/<build> in a worktree of its own, cut from
 * origin/main. A second cut replaces the first (new merge commits on the same code, as a new attempt makes them).
 */
let cuts = 0; const last = new Map();
function combined(r, buildId = 'b1', branches = Object.keys(STEPS)) {
  const wt = join(mkdtempSync(join(tmpdir(), 'lander-fallback-pr-')), 'wt');
  if (last.has(r.work)) sh(r.work, 'worktree', 'remove', '--force', last.get(r.work));
  last.set(r.work, wt);
  sh(r.work, 'worktree', 'add', '-q', '-B', landBranch(buildId), wt, 'origin/main');
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t']]) sh(wt, 'config', k, v);
  cuts++;
  for (const br of branches) sh(wt, 'merge', '-q', '--no-ff', '-m', `Merge ${br} (cut ${cuts})`, `origin/${br}`);
  return wt;
}

/**
 * The fake GitHub of the lander's tests, with the two Actions routes the fallback uses on top: the workflow's runs on
 * a head, and the dispatch. `ci` is CI on the head now; a dispatch turns it into `afterDispatch`, a few reads later.
 */
function fakeHub(r, { ci = 'none', afterDispatch = 'success', runsThere = 0 } = {}) {
  const st = { ci, dispatches: 0, reads: 0, runsAsked: 0 };
  const base = github(r, () => (st.pendingReads > 0 ? (st.pendingReads--, 'running') : st.ci));
  const gh = async (method, path, body) => {
    if (method === 'GET' && /\/actions\/workflows\/android\.yml\/runs\?head_sha=[0-9a-f]+/.test(path)) { st.runsAsked++; return { total_count: runsThere + st.dispatches, workflow_runs: [] }; }
    if (method === 'POST' && path.endsWith('/actions/workflows/android.yml/dispatches')) { st.dispatches++; st.pendingReads = 2; st.ci = afterDispatch; assert.equal(body.ref, 'land/b1'); return null; }
    if (method === 'POST' && /rerun/.test(path)) throw new Error('the fallback never re-runs CI');
    return base(method, path, body);
  };
  gh.text = base.text; gh.logs = base.logs; gh.prs = base.prs; gh.calls = base.calls; gh.st = st;
  return gh;
}

/** A gate that answers `answer(ci)` and remembers what it was asked. */
function gate(answer = () => ({ verdict: 'no', rule: '', reasons: [], decision: '', by: '', go: false, record: '' })) {
  const g = { asked: [], landedWith: [] };
  g.decide = async (q) => { g.asked.push({ ci: q.ci, head: q.head, pr: q.pr, branch: q.branch, build: q.b.id }); return answer(q.ci, q); };
  g.landed = (x) => { g.landedWith.push(x); return ''; };
  return g;
}
function holdOf({ held = false, skipOk = true } = {}) {
  const h = { skips: [], asked: 0, held };
  h.blocksLanding = async () => { h.asked++; return { held: h.held, why: h.held ? 'main is red after a CI skip' : '' }; };
  h.skip = async (build, x) => { h.skips.push({ build, ...x }); return { ok: skipOk, why: skipOk ? '' : 'driver down' }; };
  return h;
}
const run = (r, wt, more = {}) => landViaFreshPr({ buildId: 'b1', branch: 'land/b1', worktree: wt, title: 'Land b1', s: r.s, cfg: CFG, sleep: async () => {}, pollMs: 1, ...more });
const onMain = (r, f) => { sh(r.work, 'fetch', '-q', 'origin'); return sh(r.work, 'ls-tree', '-r', '--name-only', 'origin/main').split('\n').includes(f); };
const remoteHead = (r, br) => sh(r.work, 'ls-remote', 'origin', `refs/heads/${br}`).split(/\s+/)[0] || '';

test('CI passed: pushed, one PR, CI started once and waited for, merged pinned to the head', async () => {
  const r = repo(STEPS); const wt = combined(r); const gh = fakeHub(r); const g = gate(); const hold = holdOf();
  const head = sh(wt, 'rev-parse', 'HEAD');
  const out = await run(r, wt, { gh, ciSkip: g, hold });
  assert.equal(out.error, undefined);
  assert.deepEqual({ ok: out.ok, prNumber: out.prNumber, ci: out.ci, merged: out.merged, pushed: out.pushed, reused: out.reused }, { ok: true, prNumber: 1, ci: 'passed', merged: true, pushed: true, reused: false });
  assert.equal(out.prUrl, 'https://github.com/o/r/pull/1');
  assert.equal(out.head, head);
  assert.equal(gh.st.dispatches, 1, 'CI is started exactly once');
  assert.equal(gh.prs.get(1).title, 'Land b1');
  assert.ok(onMain(r, 'a.txt') && onMain(r, 'docs/b.md'), 'both steps are on main');
  assert.equal(out.mergeSha, sh(r.work, 'rev-parse', 'origin/main'));
  assert.deepEqual(g.asked.map((a) => a.ci), ['none'], 'the gate is asked before CI runs, on the PR and head being landed');
  assert.deepEqual({ head: g.asked[0].head, pr: g.asked[0].pr, branch: g.asked[0].branch, build: g.asked[0].build }, { head, pr: 1, branch: 'land/b1', build: 'b1' });
  assert.deepEqual(hold.skips, [], 'no hold after a merge CI passed');
  assert.equal(out.holdStarted, null);
  assert.equal(remoteHead(r, 'land/b1'), '', 'the landed branch is removed from origin');
  assert.ok(!gh.calls.some((c) => /rerun/.test(c)));
});

test('CI skipped: the gate lets the head through, nothing runs, merged, the hold starts and the record is closed', async () => {
  const r = repo(STEPS); const wt = combined(r); const gh = fakeHub(r); const hold = holdOf();
  const g = gate(() => ({ verdict: 'ask', rule: 'docs-only', reasons: ['Every changed file is docs.'], decision: 'approved', by: 'brett', go: true, record: 'ci-skip-b1-abc' }));
  const out = await run(r, wt, { gh, ciSkip: g, hold });
  assert.deepEqual({ ok: out.ok, ci: out.ci, merged: out.merged, ciSkip: out.ciSkip, skipRecord: out.skipRecord, holdStarted: out.holdStarted }, { ok: true, ci: 'skipped', merged: true, ciSkip: 'ci-skip', skipRecord: 'ci-skip-b1-abc', holdStarted: true });
  assert.equal(gh.st.dispatches, 0, 'no CI run when the gate allows the skip');
  assert.ok(onMain(r, 'a.txt'));
  assert.deepEqual(hold.skips, [{ build: 'b1', pr: 1, sha: out.mergeSha, head: out.head }]);
  assert.equal(g.landedWith.length, 1);
  assert.equal(g.landedWith[0].mergeSha, out.mergeSha);
  assert.ok(out.actions.some((a) => /approved by brett/.test(a)));
});

test('CI skipped: a hold that does not start is tried twice and said in the result', async () => {
  const r = repo(STEPS); const wt = combined(r); const gh = fakeHub(r); const hold = holdOf({ skipOk: false });
  const g = gate(() => ({ verdict: 'skip', rule: 'docs-only', reasons: [], decision: '', by: 'rule', go: true, record: 'x' }));
  const out = await run(r, wt, { gh, ciSkip: g, hold });
  assert.equal(out.merged, true); assert.equal(out.ok, true);
  assert.equal(out.holdStarted, false);
  assert.equal(hold.skips.length, 2);
  assert.ok(out.actions.some((a) => /main-hold\.mjs skip b1 --pr 1 --sha /.test(a)));
});

test('the gate itself (ci-skip.mjs) is what is asked: only a person\'s request for the head skips CI, its record is kept and closed', async () => {
  const r = repo(STEPS); const wt = combined(r); const gh = fakeHub(r); const hold = holdOf();
  const dir = mkdtempSync(join(tmpdir(), 'lander-fallback-skips-'));
  let seen = null;
  const ciSkip = makeCiSkip({ s: r.s, env: {}, dir, settings: { enabled: true, rules: {} }, evaluate: (input) => { seen = input; return { verdict: 'ask', rule: 'docs-only', reasons: ['all docs'] }; } });
  // Brett's Skip CI for the head the fallback brings (the record the console's person-only route writes)
  const decide = ciSkip.decide;
  ciSkip.decide = (a) => { writeFileSync(join(dir, `ci-skip-${a.b.id}-${a.head.slice(0, 12)}.json`), JSON.stringify({ $axf: 'ci-skip-record@1', build: a.b.id, rule: 'by-request', verdict: 'skip', decidedBy: 'Brett', at: '2026-12-08T10:00:00.000Z', headSha: a.head, state: 'ci-skip-requested' })); return decide(a); };
  const out = await run(r, wt, { gh, ciSkip, hold, build: { id: 'b1', steps: [{ id: 's1', branch: 'claude/b1--s1' }, { id: 's2', branch: 'claude/b1--s2' }] } });
  assert.deepEqual({ ok: out.ok, ci: out.ci, merged: out.merged }, { ok: true, ci: 'skipped', merged: true });
  assert.deepEqual([...seen.changedFiles].sort(), ['a.txt', 'docs/b.md'], 'the gate reads what the land branch changes against main');
  assert.deepEqual(seen.stepFiles, { s1: ['a.txt'], s2: ['docs/b.md'] });
  assert.equal(seen.build.pr, 1); assert.equal(seen.build.headSha, out.head);
  const rec = JSON.parse(readFileSync(join(dir, `${out.skipRecord}.json`), 'utf8'));
  assert.deepEqual({ state: rec.state, mergeSha: rec.mergeSha, headSha: rec.headSha, decidedBy: rec.decidedBy, rule: rec.rule }, { state: 'landed', mergeSha: out.mergeSha, headSha: out.head, decidedBy: 'Brett', rule: 'docs-only' });
});

test('CI failed: no merge, no re-run, the PR stays open', async () => {
  const r = repo(STEPS); const wt = combined(r); const gh = fakeHub(r, { afterDispatch: 'failure' }); const g = gate(); const hold = holdOf();
  const out = await run(r, wt, { gh, ciSkip: g, hold });
  assert.deepEqual({ ok: out.ok, prNumber: out.prNumber, ci: out.ci, merged: out.merged }, { ok: false, prNumber: 1, ci: 'failed', merged: false });
  assert.match(out.error, /CI is red on [0-9a-f]{9} \(tests\): not merged/);
  assert.equal(gh.st.dispatches, 1);
  assert.ok(!gh.calls.some((c) => /^PUT /.test(c)), 'nothing is merged');
  assert.ok(!onMain(r, 'a.txt'));
  assert.equal(gh.prs.get(1).state, 'open');
  assert.deepEqual(g.asked.map((a) => a.ci), ['none', 'failure'], 'the gate reads the finished red run once');
  assert.equal(remoteHead(r, 'land/b1'), out.head, 'the branch stays for the next attempt');

  // the next attempt on the same code: the same head, the same PR, and the red run is not started again
  const recut = combined(r);
  assert.notEqual(sh(recut, 'rev-parse', 'HEAD'), out.head, 'the new attempt made new merge commits');
  const again = await run(r, recut, { gh, ciSkip: g, hold });
  assert.deepEqual({ ok: again.ok, prNumber: again.prNumber, ci: again.ci, merged: again.merged, reused: again.reused, pushed: again.pushed }, { ok: false, prNumber: 1, ci: 'failed', merged: false, reused: true, pushed: false });
  assert.equal(again.head, out.head, 'a branch on origin with the same code keeps its head');
  assert.equal(gh.st.dispatches, 1, 'no second run');
});

test('CI failed and a skip rule matches: waits for a person (ci-skip-ask), then lands on the approval without a new run', async () => {
  const r = repo(STEPS); const wt = combined(r); const gh = fakeHub(r, { afterDispatch: 'failure' }); const hold = holdOf();
  let approved = false;
  const g = gate((ci) => (ci === 'failure'
    ? { verdict: 'ask', rule: 'last-step-only-failure', reasons: ['only s2 is red'], decision: approved ? 'approved' : '', by: approved ? 'brett' : '', go: approved, record: 'ci-skip-b1-r' }
    : { verdict: 'no', rule: '', reasons: [], decision: '', by: '', go: false, record: '' }));
  const out = await run(r, wt, { gh, ciSkip: g, hold });
  assert.deepEqual({ ok: out.ok, ci: out.ci, merged: out.merged, ciSkip: out.ciSkip, skipRecord: out.skipRecord }, { ok: false, ci: 'failed', merged: false, ciSkip: 'ci-skip-ask', skipRecord: 'ci-skip-b1-r' });
  assert.match(out.error, /last-step-only-failure matches and a person has not answered yet \(skip record ci-skip-b1-r\)/);
  approved = true;
  const again = await run(r, wt, { gh, ciSkip: g, hold });
  assert.deepEqual({ ok: again.ok, ci: again.ci, merged: again.merged, prNumber: again.prNumber }, { ok: true, ci: 'skipped', merged: true, prNumber: 1 });
  assert.equal(gh.st.dispatches, 1);
  assert.equal(hold.skips.length, 1);
});

test('push rejected: no PR, no CI, the error says why', async () => {
  const r = repo(STEPS); const wt = combined(r); const gh = fakeHub(r); const g = gate();
  writeFileSync(join(r.origin, 'hooks', 'pre-receive'), '#!/bin/sh\necho "land branches are locked" >&2\nexit 1\n', { mode: 0o755 });
  const out = await run(r, wt, { gh, ciSkip: g, hold: holdOf() });
  assert.deepEqual({ ok: out.ok, prNumber: out.prNumber, prUrl: out.prUrl, ci: out.ci, merged: out.merged, pushed: out.pushed }, { ok: false, prNumber: 0, prUrl: '', ci: '', merged: false, pushed: false });
  assert.match(out.error, /push of land\/b1 was rejected/);
  assert.deepEqual(gh.calls, [], 'GitHub is not touched');
  assert.deepEqual(g.asked, []);
});

test('push: a stale land branch on origin is replaced (force-with-lease on what origin holds)', async () => {
  const r = repo(STEPS);
  sh(r.work, 'push', '-q', 'origin', 'origin/claude/b1--s1:refs/heads/land/b1'); // an older attempt: s1 only
  const stale = remoteHead(r, 'land/b1');
  const wt = combined(r); const gh = fakeHub(r);
  const out = await run(r, wt, { gh, ciSkip: gate(), hold: holdOf() });
  assert.equal(out.ok, true); assert.equal(out.pushed, true);
  assert.notEqual(out.head, stale);
  assert.ok(onMain(r, 'docs/b.md'));
});

test('existing PR reused: no second PR is opened, CI green on the head already means nothing runs', async () => {
  const r = repo(STEPS); const wt = combined(r); const gh = fakeHub(r, { ci: 'success' }); const g = gate();
  sh(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/land/b1');
  const first = await gh('POST', '/repos/o/r/pulls', { title: 'an earlier attempt', head: 'land/b1', base: 'main', body: '' });
  gh.calls.length = 0;
  const out = await run(r, wt, { gh, ciSkip: g, hold: holdOf() });
  assert.deepEqual({ ok: out.ok, prNumber: out.prNumber, ci: out.ci, merged: out.merged, reused: out.reused, pushed: out.pushed }, { ok: true, prNumber: first.number, ci: 'passed', merged: true, reused: true, pushed: false });
  assert.equal(gh.prs.size, 1);
  assert.ok(!gh.calls.includes('POST /pulls'));
  assert.equal(gh.st.dispatches, 0);
  assert.deepEqual(g.asked, [], 'green CI needs no gate');
});

test('a CI run already on the head is waited for, never started a second time', async () => {
  const r = repo(STEPS); const wt = combined(r); const gh = fakeHub(r, { ci: 'none', runsThere: 1 });
  let polls = 0;
  const out = await run(r, wt, { gh, ciSkip: gate(), hold: holdOf(), sleep: async () => { if (++polls === 3) gh.st.ci = 'success'; } });
  assert.deepEqual({ ok: out.ok, ci: out.ci, merged: out.merged }, { ok: true, ci: 'passed', merged: true });
  assert.equal(gh.st.dispatches, 0);
  assert.equal(polls, 3);
});

test('CI that never finishes: failed after the timeout, no merge', async () => {
  const r = repo(STEPS); const wt = combined(r); const gh = fakeHub(r, { afterDispatch: 'running' });
  let t = Date.parse('2026-11-29T10:00:00Z');
  const out = await run(r, wt, { gh, ciSkip: gate(), hold: holdOf(), now: () => new Date(t).toISOString(), sleep: async () => { t += 60e3; } });
  assert.deepEqual({ ok: out.ok, ci: out.ci, merged: out.merged }, { ok: false, ci: 'failed', merged: false });
  assert.match(out.error, /CI did not finish on [0-9a-f]{9} in 5 min \(still running\)/);
  assert.equal(gh.st.dispatches, 1);
});

test('main held: nothing is pushed before the start, and a hold that begins during CI stops the merge', async () => {
  const r = repo(STEPS); const wt = combined(r); const gh = fakeHub(r);
  const before = await run(r, wt, { gh, ciSkip: gate(), hold: holdOf({ held: true }) });
  assert.deepEqual({ ok: before.ok, ci: before.ci, merged: before.merged, pushed: before.pushed }, { ok: false, ci: '', merged: false, pushed: false });
  assert.match(before.error, /main is held \(main is red after a CI skip\)/);
  assert.equal(remoteHead(r, 'land/b1'), '');

  const hold = holdOf();
  const during = await run(r, wt, { gh, ciSkip: gate(), hold, sleep: async () => { hold.held = true; } });
  assert.deepEqual({ ok: during.ok, ci: during.ci, merged: during.merged, prNumber: during.prNumber }, { ok: false, ci: 'passed', merged: false, prNumber: 1 });
  assert.match(during.error, /PR #1 is not merged until it is green again/);
  assert.ok(!onMain(r, 'a.txt'));
});

test('never throws: bad input, a GitHub that is down, a refused merge, a gate that crashes', async () => {
  assert.deepEqual(await landViaFreshPr(), { ok: false, prNumber: 0, prUrl: '', ci: '', merged: false, head: '', mergeSha: '', pushed: false, reused: false, ciSkip: '', skipRecord: '', holdStarted: null, actions: [], error: 'no valid build id' });
  assert.equal((await landViaFreshPr({ buildId: 'b1', worktree: '/nonexistent/wt' })).error, 'no worktree to push from');
  const r = repo(STEPS); const wt = combined(r);
  assert.match((await run(r, wt, { branch: 'main', gh: fakeHub(r), ciSkip: null, hold: holdOf() })).error, /never pushes it/);

  const down = await run(r, wt, { gh: async () => { throw new Error('GitHub 502: bad gateway'); }, ciSkip: gate(), hold: holdOf() });
  assert.deepEqual({ ok: down.ok, merged: down.merged, pushed: down.pushed }, { ok: false, merged: false, pushed: true });
  assert.match(down.error, /the PR of land\/b1 could not be opened: GitHub 502/);

  const thrown = await run(r, wt, { gh: fakeHub(r), ciSkip: gate(), hold: { blocksLanding: async () => { throw new Error('driver crashed'); } } });
  assert.deepEqual({ ok: thrown.ok, merged: thrown.merged, error: thrown.error }, { ok: false, merged: false, error: 'driver crashed' });

  // a gate that crashes: CI decides; a merge GitHub refuses (main moved under the PR and clashes): reported, not thrown
  const gh = fakeHub(r);
  const clash = join(r.dir, 'clash'); sh(r.dir, 'clone', '-q', r.origin, clash);
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t']]) sh(clash, 'config', k, v);
  writeFileSync(join(clash, 'a.txt'), 'main says otherwise\n'); sh(clash, 'add', '-A'); sh(clash, 'commit', '-q', '-m', 'main moved'); sh(clash, 'push', '-q', 'origin', 'HEAD:main');
  const refused = await run(r, wt, { gh, ciSkip: { decide: async () => { throw new Error('gate down'); }, landed() {} }, hold: holdOf() });
  assert.deepEqual({ ok: refused.ok, ci: refused.ci, merged: refused.merged, prNumber: refused.prNumber }, { ok: false, ci: 'passed', merged: false, prNumber: 1 });
  assert.match(refused.error, /merging PR #1 was refused: GitHub 405/);
  assert.ok(refused.actions.some((a) => /CI skip gate: gate down: CI decides/.test(a)));
});
