// node --test deploy/lander/test/pr-1092.test.mjs — a mergeable, clean PR merges on the next pass (Dec 4 2026).
// PR 1092 (part 2 of 2 of x-gallery-mockup-at-demo-amberxai-com) sat open for about four hours, mergeable and clean.
// Part 1 (PR 1090) had gone red, fix PR 1091 landed, and PR 1090 merged on top of it. The fix link stayed `fix-landed`
// on the build while the on-fix record was cleared with that merge, so on every pass the lander answered "fix attempt 1
// is on main, and main is not merged into the build yet: CI runs on the merged head only" and never started PR 1092's
// one CI run. The wait had nothing left to wait for. A fix is used up by the merge of the PR it answered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sh, repo, github, check, build, clock, onMain, base, byId, fixSessionFake } from './helpers.mjs';

const { tick, status, fixUsed, notMergedOf } = await import('../run.mjs');
const { memoryStore } = await import('../store.mjs');
const L = await import('../lander-core.mjs');

const headOf = (r, br) => sh(r.work, 'rev-parse', `origin/${br}`);
const lines = (n, tag) => Array.from({ length: n }, (_, i) => `${tag} ${i}`).join('\n') + '\n';
const STUCK = /fix attempt 1 is on main, and main is not merged into the build yet/;

/**
 * GitHub as it was for PR 1092: a head has no check runs until a run is started on its branch (the workflow has no
 * pull_request trigger; only the lander's workflow_dispatch starts one). Once started: `tests` red on the heads
 * `isRed(head)` names, green on every other. → the fake, with `.started` (the heads a run was started on).
 */
const has = (r, head, f) => sh(r.work, 'ls-tree', '-r', '--name-only', head).split('\n').includes(f);
function githubNoCiUntilStarted(r, isRed = () => false) {
  const started = new Set();
  const inner = github(r, (head) => (started.has(head) ? [check('tests', isRed(head) ? 'failure' : 'success', { id: 7 })] : 'none'));
  const gh = Object.assign(async (method, path, body) => {
    if (method === 'POST' && /\/dispatches$/.test(path)) { sh(r.work, 'fetch', '-q', 'origin'); started.add(headOf(r, body.ref)); }
    return inner(method, path, body);
  }, inner);
  gh.started = started;
  return gh;
}

test('PR 1092 replayed: part 2 of a build whose part 1 merged on top of its fix PR gets its CI run on the next pass and merges', async () => {
  // the state the lander was in at 06:14 on Dec 4: PR 1090 (s1) merged on top of fix PR 1091, PR 1092 (s2) open on
  // lander/xg-2 with main's code in it, mergeable and clean, no CI run on its head, the fix link still `fix-landed`
  const r = repo({ 'claude/xg-s1': { 's1.txt': 's1\n' }, 'claude/xg-s2': { 's2.txt': 's2\n' }, 'lander/xg-2': { 's2.txt': 's2\n' } });
  const gh = githubNoCiUntilStarted(r);
  gh.prs.set(1092, { number: 1092, state: 'open', head: { ref: 'lander/xg-2' }, title: 'X Gallery mockup (part 2 of 2)', mergeable: true, mergeable_state: 'clean' });
  const now = clock(Date.parse('2026-12-04T06:14:25Z'));
  const stuck = build([['s1', 'claude/xg-s1'], ['s2', 'claude/xg-s2']], {
    id: 'xg', title: 'X Gallery mockup', status: 'running-ci', statusAt: '2026-12-04T06:14:25.000Z', pr: '1092',
    fixPrs: [{ build: 'fix-xg-1', pr: 1091, branch: 'fix/xg-1', attempt: 1, state: 'fix-landed', at: '2026-12-04T05:40:00.000Z' }],
    // as the merge of PR 1090 left it: the on-fix record cleared, nothing saying the fix was used
    landing: { attempt: 0, merged: [1090], closed: [], onFix: null, lastMerge: { pr: 1090, sha: 'a'.repeat(40), head: 'b'.repeat(40), at: '2026-12-04T06:13:00.000Z', verdict: 'fixed-by-pr', fixPr: 1091, checks: ['tests'] } },
  });
  stuck.steps[0] = { ...stuck.steps[0], status: 'in-pr', prNumber: 1090 };
  stuck.steps[1] = { ...stuck.steps[1], status: 'in-pr', prNumber: 1092 };
  const store = memoryStore([stuck, { id: 'fix-xg-1', title: 'Fix CI: X Gallery mockup (attempt 1)', status: 'landed', fixFor: { build: 'xg', attempt: 1, failedHead: 'c'.repeat(40), failedChecks: ['tests'] }, steps: [{ id: 's1', status: 'in-pr', branch: 'fix/xg-1', prNumber: 1091 }], landing: { merged: [1091], closed: [] } }], { now });
  const opts = base(r, gh, store, now);
  const head = headOf(r, 'lander/xg-2');

  // the rule that held it: with no on-fix record the core answers "not merged into the build yet", for ever
  assert.match(L.mayRunCi(byId(store, 'xg'), head).why, STUCK, 'the record is the one that sat for four hours');
  assert.equal(fixUsed(byId(store, 'xg')), true, 'the merge of PR 1090 names fix PR 1091: that fix is used up');

  // the next pass: the one CI run of PR 1092 is started, and the record says why the PR is still open
  const first = await tick(opts);
  assert.doesNotMatch(first.waiting, STUCK, first.waiting);
  assert.ok(gh.started.has(head), 'CI was started on the head of PR 1092');
  assert.ok(first.actions.some((a) => a === `no CI on ${head.slice(0, 9)}: started it`), first.actions.join(' | '));
  assert.deepEqual(notMergedOf(byId(store, 'xg')), { pr: 1092, why: 'CI has not started on the head', status: 'running-ci', since: first.at });
  assert.equal(gh.prs.get(1092).state, 'open');

  // CI is green on it: merged on the pass that sees it, pinned to that head, and the build is landed
  now.add(1);
  const second = await tick(opts);
  const b = byId(store, 'xg');
  assert.ok(second.actions.includes('PR #1092 merged into main'), second.actions.join(' | '));
  assert.equal(gh.prs.get(1092).merged, true); assert.ok(onMain(r, 's2.txt'));
  assert.equal(b.status, 'landed'); assert.deepEqual(b.landing.merged, [1090, 1092]);
  assert.equal(b.landing.lastMerge.pr, 1092); assert.equal(b.landing.lastMerge.head, head); assert.equal(b.landing.lastMerge.verdict, undefined, 'part 2 landed on its own full run, not on the fix');
  assert.equal(notMergedOf(b), null, 'the reason is cleared with the merge');
  assert.equal(gh.calls.filter((c) => /dispatches$/.test(c)).length, 1, 'one CI run, started once');
});

test('the whole run: part 1 red, its fix lands, part 1 merges on top; part 2 then runs CI once and merges, with no pass spent waiting on the used fix', async () => {
  const r = repo({ 'claude/b-s1': { 's1.txt': lines(40, 's1') }, 'claude/b-s2': { 's2.txt': lines(40, 's2') } });
  // part 1 is red until the fix is under it; every other head is green once its run is started
  const gh = githubNoCiUntilStarted(r, (head) => has(r, head, 's1.txt') && !has(r, head, 'fix.txt')); gh.logs[7] = 'FAIL tests: expected 1, got 2';
  const now = clock();
  const store = memoryStore([build([['s1', 'claude/b-s1'], ['s2', 'claude/b-s2']])], { now });
  const fixPr = fixSessionFake(r, store);
  const opts = { ...base(r, gh, store, now, { fixPr }), cfg: L.normConfig({ sizeCapLines: 50 }) };

  // part 1 is opened (two PRs under the cap); the run that starts on its head is red
  await tick(opts); now.add(2);
  assert.equal(gh.prs.get(1).head.ref, 'lander/b');
  const waits = [];
  for (let i = 0; i < 20 && byId(store, 'b').status !== 'landed'; i++) { const o = await tick(opts); waits.push(`${o.build}: ${o.waiting}`); now.add(2); }
  const b = byId(store, 'b');
  assert.equal(b.status, 'landed', waits.join(' | '));
  assert.ok(!waits.some((w) => STUCK.test(w)), waits.join(' | '));
  assert.deepEqual(b.fixPrs.map((l) => [l.attempt, l.state]), [[1, 'fix-landed']], 'one fix attempt: part 2 never asked for another');
  assert.equal(b.landing.merged.length, 2, 'both parts merged');
  const [p1, p2] = b.landing.merged;
  assert.deepEqual(b.landing.fixUsed, { attempt: 1, pr: b.fixPrs[0].pr, by: p1, at: b.landing.fixUsed.at }, 'the merge of part 1 used the fix up');
  assert.equal(gh.prs.get(p2).head.ref, 'lander/b-2'); assert.equal(b.landing.lastMerge.pr, p2); assert.equal(b.landing.lastMerge.verdict, undefined);
  assert.ok(gh.started.has(b.landing.lastMerge.head), 'part 2 merged at a head its own CI run was on');
  assert.ok(onMain(r, 's1.txt') && onMain(r, 's2.txt') && onMain(r, 'fix.txt'));
  assert.equal(byId(store, 'b').landing.notMerged ?? null, null);
});

test('a used fix is not landed on twice: part 2 going red opens fix attempt 2', async () => {
  const r = repo({ 'claude/b-s1': { 's1.txt': lines(40, 's1') }, 'claude/b-s2': { 's2.txt': lines(40, 's2') } });
  // each part is red until its own fix is under it
  const gh = githubNoCiUntilStarted(r, (head) => (has(r, head, 's2.txt') ? !has(r, head, 'fix-2.txt') : has(r, head, 's1.txt') && !has(r, head, 'fix-1.txt'))); gh.logs[7] = 'FAIL tests: expected 1, got 2';
  const now = clock();
  const store = memoryStore([build([['s1', 'claude/b-s1'], ['s2', 'claude/b-s2']])], { now });
  const fixPr = fixSessionFake(r, store, { files: (job) => ({ [`fix-${job.n}.txt`]: `attempt ${job.n}\n` }) });
  const opts = { ...base(r, gh, store, now, { fixPr }), cfg: L.normConfig({ sizeCapLines: 50 }) };
  // until part 1 is merged on top of fix 1 and part 2's own run has come back red
  for (let i = 0; i < 24 && !(byId(store, 'b').landing?.merged?.length === 1 && byId(store, 'b').status === 'failed'); i++) { await tick(opts); now.add(2); }
  let b = byId(store, 'b');
  assert.equal(b.failure?.kind, 'ci-red'); assert.equal(b.failure.retry, 'fix-pr');
  assert.deepEqual(b.fixPrs.map((l) => l.attempt), [1, 2], 'the next attempt goes out; the landed one is not used again');
  assert.equal(b.landing.onFix ?? null, null, 'nothing is landed on top of the used fix');
  assert.match(notMergedOf(b).why, /fix attempt 2/, 'the record says what the open PR waits for');
  for (let i = 0; i < 20 && byId(store, 'b').status !== 'landed'; i++) { await tick(opts); now.add(2); }
  b = byId(store, 'b');
  assert.equal(b.status, 'landed'); assert.equal(b.landing.lastMerge.verdict, 'fixed-by-pr'); assert.equal(b.landing.lastMerge.fixPr, b.fixPrs[1].pr);
  assert.ok(onMain(r, 'fix-1.txt') && onMain(r, 'fix-2.txt') && onMain(r, 's2.txt'));
});

test('why a PR is not merged is on the record every pass, changes with the reason, and every reader gets it', async () => {
  const r = repo({ 'claude/b': { 'b.txt': 'b\n' }, 'claude/c': { 'c.txt': 'c\n' } });
  let ci = 'running';
  const gh = github(r, () => ci);
  const now = clock();
  const store = memoryStore([build([['s1', 'claude/b']], { completedAt: '2026-11-19T11:00:00.000Z' }), build([['s1', 'claude/c']], { id: 'c', title: 'Build C', completedAt: '2026-11-19T11:30:00.000Z' })], { now });
  const opts = base(r, gh, store, now);
  const first = await tick(opts);
  assert.deepEqual(notMergedOf(byId(store, 'b')), { pr: 1, why: 'CI is running', status: 'running-ci', since: first.at });
  const rev = byId(store, 'b').rev; const at = byId(store, 'b').updatedAt;
  now.add(1); await tick(opts);
  // the same reason on the next pass: decided again, nothing rewritten, `since` stays the first pass
  assert.equal(notMergedOf(byId(store, 'b')).since, first.at); assert.equal(byId(store, 'b').rev, rev); assert.equal(byId(store, 'b').updatedAt, at);
  const st = await status(r.s, { store });
  assert.deepEqual(st.builds.find((q) => q.build === 'b').notMerged, notMergedOf(byId(store, 'b')));
  assert.deepEqual(st.line.find((q) => q.build === 'b').notMerged, notMergedOf(byId(store, 'b')));
  assert.equal(st.builds.find((q) => q.build === 'c').notMerged, undefined, 'a build with no PR yet has no such reason');
  // the reason changes: red
  ci = 'failure'; now.add(1);
  const third = await tick(opts);
  const n = notMergedOf(byId(store, 'b'));
  assert.equal(n.pr, 1); assert.equal(n.since, third.at); assert.notEqual(n.why, 'CI is running'); assert.ok(n.why.length > 0);
});
