// node --test deploy/lander/test/run.test.mjs — the lander end to end: real git (a bare origin), a fake GitHub, an
// in-memory builds store. No network, no model, no console.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { sh, repo, github, build, clock, onMain, statuses, base, one, byId, holds, pushMain } from './helpers.mjs';

const { tick, status } = await import('../run.mjs');
const { memoryStore } = await import('../store.mjs');
const L = await import('../lander-core.mjs');

test('every step lands in ONE PR: merging-pr → pr-pulling-main → running-ci → merging-main → landed', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' }, 'claude/b-s2': { 'b.txt': 'b\n' }, 'claude/b-s3': { 'c.txt': 'c\n' } });
  const gh = github(r); const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1'], ['s2', 'claude/b-s2'], ['s3', 'claude/b-s3']])], { now });
  const out = await tick(base(r, gh, store, now));
  assert.equal(out.error, '');
  const b = store.list[0];
  assert.equal(b.status, 'landed');
  assert.deepEqual(statuses(b), ['merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main', 'landed']);
  assert.equal(gh.prs.size, 1, 'one PR for the whole build');
  assert.deepEqual(b.steps.map((s) => [s.status, s.prNumber]), [['in-pr', 1], ['in-pr', 1], ['in-pr', 1]]);
  assert.ok(b.statusLog.every((x) => x.at && x.by === 'lander'), 'every change records at and by');
  for (const f of ['a.txt', 'b.txt', 'c.txt']) assert.ok(onMain(r, f), `${f} on main`);
  assert.equal(gh.calls.filter((c) => c.startsWith('PUT')).length, 1, 'one merge');
});

test('over the size cap: steps grouped in order into 2 PRs that land one at a time', async () => {
  const big = (n) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n') + '\n';
  const r = repo({ 'claude/b-s1': { 'a.txt': big(60) }, 'claude/b-s2': { 'b.txt': big(60) }, 'claude/b-s3': { 'c.txt': big(60) } });
  const gh = github(r); const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1'], ['s2', 'claude/b-s2'], ['s3', 'claude/b-s3']])], { now });
  await tick(base(r, gh, store, now, { cfg: L.normConfig({ sizeCapLines: 130 }) }));
  const b = store.list[0];
  assert.equal(b.status, 'landed');
  assert.equal(gh.prs.size, 2);
  assert.deepEqual(b.steps.map((s) => s.prNumber), [1, 1, 2]);
  assert.match(gh.prs.get(1).title, /part 1 of 2/);
  assert.deepEqual(b.landing.merged, [1, 2]);
  assert.deepEqual(statuses(b), ['merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main', 'merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main', 'landed']);
});

test('CI red: no re-run and nothing on the PR branch: the fix goes out as its own PR off main (the whole flow: fix-pr.test.mjs)', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' }, 'claude/b-s2': { 'b.txt': 'b\n' } });
  const gh = github(r, () => 'failure');
  gh.logs[7] = 'FAIL tests: expected 1, got 2';
  const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1'], ['s2', 'claude/b-s2']], { attempt: 7 })], { now });
  const onBranch = []; const opened = [];
  const opts = base(r, gh, store, now, { fixSession: (job) => { onBranch.push(job); return { exit: 0, session: 'fixer' }; }, fixPr: (job) => { opened.push(job); return { exit: 0, session: 'axf-fix-b-1--joey', model: 'fable' }; } });
  await tick(opts);
  const b = store.list.find((x) => x.id === 'b');
  assert.equal(b.status, 'failed'); assert.equal(b.landing.attempt, 1, 'the landing run counts from 1, whatever the dispatcher counted'); assert.equal(b.attempt, 1, 'and the build shows the landing run\'s count while it lands');
  assert.equal(b.failure.kind, 'ci-red'); assert.equal(b.failure.retry, 'fix-pr', 'a real red is never re-run'); assert.equal(b.failure.infra, false);
  assert.deepEqual(b.failure.runIds, [42]); assert.deepEqual(b.failure.jobIds, [7]); assert.equal(b.failure.log, 'FAIL tests: expected 1, got 2');
  // the fix went out in the same tick: its own build, its own branch off main, the failing log in its session's job
  assert.equal(opened.length, 1); assert.equal(opened[0].branch, 'fix/b-1'); assert.equal(opened[0].fix.id, 'fix-b-1'); assert.equal(opened[0].n, 1);
  assert.equal(opened[0].log, 'FAIL tests: expected 1, got 2', 'the failing job\'s log tail goes to the fix session');
  assert.deepEqual(b.fixPrs.map((l) => [l.build, l.branch, l.attempt, l.state]), [['fix-b-1', 'fix/b-1', 1, 'fix-pending']]);
  assert.equal(b.failure.fix.session, 'axf-fix-b-1--joey'); assert.equal(b.failure.fix.build, 'fix-b-1'); assert.equal(b.failure.fix.model, 'fable');
  assert.equal(sh(r.work, 'rev-parse', 'origin/fix/b-1'), sh(r.work, 'rev-parse', 'origin/main'), 'cut from main');
  const head = sh(r.work, 'rev-parse', 'origin/lander/b');
  for (let i = 0; i < 3; i++) { now.add(5); await tick(opts); }
  assert.equal(onBranch.length, 0, 'no fix session on the PR branch'); assert.equal(opened.length, 1, 'one fix attempt on its way: not opened twice');
  assert.equal(sh(r.work, 'rev-parse', 'origin/lander/b'), head, 'nothing was pushed onto the PR branch');
  assert.ok(!gh.calls.some((c) => /rerun-failed-jobs|dispatches/.test(c)), 'CI was not re-run on a real failure');
  assert.equal(gh.prs.size, 1, 'still one PR for the build');
});

test('CI red on an infra error with no test output: re-dispatched once on the head; red again: its own fix PR', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  const gh = github(r, () => 'failure');
  gh.logs[7] = '##[error]The runner has received a shutdown signal.';
  const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1']])], { now });
  const fixes = [];
  const opts = base(r, gh, store, now, { fixPr: (job) => { fixes.push(job); return { exit: 0, session: 'axf-fix-b-1--joey' }; } });
  await tick(opts);
  let b = store.list[0];
  assert.equal(b.failure.kind, 'ci-red'); assert.equal(b.failure.infra, true); assert.equal(b.failure.retry, 'rerun');
  assert.equal(fixes.length, 0, 'an infra error is not a verdict: no fix PR for it');
  await tick(opts); // the re-dispatch goes at once
  assert.ok(gh.calls.includes('POST /actions/runs/42/rerun-failed-jobs'));
  b = store.list[0];
  assert.equal(b.status, 'running-ci'); assert.equal(b.landing.reruns.n, 1); assert.match(b.statusLog?.at(-1)?.why || b.note || '', /infra error|re-dispatch/);
  await tick(opts); // still red on the same head, still no test output: no second re-dispatch
  b = store.list[0];
  assert.equal(b.landing.attempt, 2); assert.equal(b.failure.retry, 'fix-pr', 'once per head');
  assert.equal(fixes.length, 1, 'red again on the same head: the fix goes out as its own PR'); assert.equal(fixes[0].branch, 'fix/b-1');
  now.add(L.backoffMinutes(2) + 1);
  await tick(opts);
  assert.equal(fixes.length, 1);
  assert.equal(gh.calls.filter((c) => /rerun-failed-jobs|dispatches/.test(c)).length, 1, 'one re-dispatch in all');
});

test('two steps clash in code: split; then main clashes with the second: a fix session, CI on its push, landed', async () => {
  const r = repo({ 'claude/b-s1': { 'shared.txt': 'one\nTWO by s1\nthree\n' }, 'claude/b-s2': { 'shared.txt': 'one\nTWO by s2\nthree\n' } });
  const gh = github(r); const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1'], ['s2', 'claude/b-s2']])], { now });
  let fixes = 0;
  const fixSession = (job) => {
    fixes++;
    assert.equal(job.f.kind, 'clash-main'); assert.equal(job.branch, 'lander/b-2'); assert.equal(job.pr, 2);
    // the fixer: merge main, take both lines, push
    sh(r.work, 'fetch', '-q', 'origin'); sh(r.work, 'checkout', '-q', '--detach', 'origin/lander/b-2');
    spawnSync('git', ['merge', 'origin/main'], { cwd: r.work });
    writeFileSync(join(r.work, 'shared.txt'), 'one\nTWO by s1\nTWO by s2\nthree\n');
    sh(r.work, 'add', '-A'); sh(r.work, 'commit', '-q', '--no-edit'); sh(r.work, 'push', '-q', 'origin', 'HEAD:lander/b-2');
    sh(r.work, 'checkout', '-q', '--detach', 'origin/main');
    return { exit: 0, session: 'fixer-1' };
  };
  const opts = base(r, gh, store, now, { fixSession });
  await tick(opts);
  let b = store.list[0];
  assert.equal(b.status, 'failed'); assert.equal(b.failure.kind, 'clash-steps'); assert.equal(b.failure.retry, 'split');
  now.add(L.backoffMinutes(1) + 1);
  await tick(opts); // split: s1 lands as its own PR, s2's PR clashes with the new main
  b = store.list[0];
  assert.ok(onMain(r, 'shared.txt'));
  assert.equal(b.failure.kind, 'clash-main'); assert.equal(b.failure.retry, 'fix'); assert.equal(b.landing.attempt, 2);
  now.add(L.backoffMinutes(2) + 1);
  await tick(opts); // the fix session starts (and pushes, in the fake)
  assert.equal(fixes, 1);
  b = store.list[0]; assert.equal(b.failure.fix.session, 'fixer-1');
  await tick(opts); // its push is a new head: CI, then merged
  b = store.list[0];
  assert.equal(b.status, 'landed');
  sh(r.work, 'fetch', '-q', 'origin');
  assert.equal(sh(r.work, 'show', 'origin/main:shared.txt'), 'one\nTWO by s1\nTWO by s2\nthree');
});

test('data files never need a person: THREADS.md lines from two steps are unioned', async () => {
  const r = repo({ 'claude/b-s1': { '_claude/THREADS.md': 'row s1\n' }, 'claude/b-s2': { '_claude/THREADS.md': 'row s2\n' } });
  const gh = github(r); const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1'], ['s2', 'claude/b-s2']])], { now });
  await tick(base(r, gh, store, now));
  assert.equal(store.list[0].status, 'landed');
  const t = sh(r.work, 'show', 'origin/main:_claude/THREADS.md');
  assert.match(t, /row s1/); assert.match(t, /row s2/);
});

test('CI running or not started: the build waits in running-ci, CI is started once per head', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  let state = 'none'; const gh = github(r, () => state);
  const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1']])], { now });
  const opts = base(r, gh, store, now);
  let out = await tick(opts);
  assert.equal(store.list[0].status, 'running-ci'); assert.match(out.waiting, /not started/);
  assert.equal(gh.calls.filter((c) => c.includes('/dispatches')).length, 1, 'started in the same pass: nothing else starts CI on a build branch');
  now.add(11); await tick(opts); now.add(1); await tick(opts);
  assert.equal(gh.calls.filter((c) => c.includes('/dispatches')).length, 1, 'dispatched once per head');
  state = 'running'; out = await tick(opts); assert.equal(out.waiting, 'CI is running');
  state = 'success'; await tick(opts);
  assert.equal(store.list[0].status, 'landed');
});

test('light PR checks only: the lander starts the full CI run once and lands only on it', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  let state = 'light'; const gh = github(r, () => state);
  const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1']])], { now });
  const opts = base(r, gh, store, now);
  let out = await tick(opts);
  assert.equal(store.list[0].status, 'running-ci'); assert.equal(out.waiting, 'waiting for the full CI run');
  await tick(opts);
  assert.equal(gh.calls.filter((c) => c.includes('/dispatches')).length, 1, 'one full run per head');
  state = 'success'; await tick(opts);
  assert.equal(store.list[0].status, 'landed');
});

test('gate build rules run in running-ci on the green head; a failing rule is a failure with a fix session', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  const gh = github(r); const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1']])], { now });
  let ruleRuns = 0; let jobs = 0;
  const opts = base(r, gh, store, now, { buildRules: ({ root }) => { ruleRuns++; assert.ok(existsSync(join(root, 'a.txt')), 'rules run in a worktree of the PR branch'); return { ok: false, failing: ['home-card'], fixed: [], detail: 'home-card: no card for the build' }; }, fixSession: (job) => { jobs++; assert.equal(job.log, 'home-card: no card for the build', 'the failing rule\'s own words go to the fix session'); return { exit: 0, session: 'f' }; } });
  await tick(opts);
  const b = store.list[0];
  assert.equal(b.status, 'failed'); assert.equal(b.failure.kind, 'rules'); assert.deepEqual(b.failure.failing, ['home-card']);
  await tick(opts);
  assert.equal(ruleRuns, 1, 'once per head, never per tick');
  now.add(3); await tick(opts);
  assert.equal(jobs, 1);
});

test('one build at a time; a store that drops the write is reported, never silent', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  const gh = github(r); const now = clock();
  const refusing = { read: () => [build([['s1', 'claude/b-s1']]), { ...build([['s1', 'claude/b-s1']]), id: 'b2' }], write: () => ({ ok: false, why: 'the builds store did not keep: status merging-pr' }) };
  const out = await tick(base(r, gh, refusing, now));
  assert.deepEqual(out.others, ['b2']);
  assert.match(out.error, /did not keep/);
  assert.equal(gh.prs.size, 0, 'nothing happens past a refused write');
});

test('status: the merge queue rows are the store rows (read-only)', async () => {
  const r = repo({});
  const store = memoryStore([build([['s1', 'x']], { status: 'running-ci' }), { id: 'q', status: 'building', steps: [] }]);
  const st = await status(r.s, { store });
  assert.deepEqual(st.queue, ['b', 'q']); assert.equal(st.current, 'b'); assert.deepEqual(st.escalations, []);
  assert.ok(!readFileSync(new URL('../run.mjs', import.meta.url), 'utf8').match(/anthropic|openai|claude-agent-sdk/i), 'no model client in the lander');
});

// ------------------------------------------------------------------ the merge line: emergency builds first; a green PR merges as it is

test('an emergency build cuts to the front of the merge line; the build already landing then merges its green PR as it is', async () => {
  const r = repo({ 'claude/n-s1': { 'n.txt': 'n\n' }, 'claude/e-s1': { 'e.txt': 'e\n' } });
  let hold = true; const asked = [];
  const gh = github(r, (head) => { asked.push(head); return hold ? 'running' : 'success'; });
  const now = clock();
  const store = memoryStore([one('n', 'claude/n-s1'), one('e', 'claude/e-s1', { status: 'building', steps: [{ id: 's1', status: 'building', branch: 'claude/e-s1', title: 's1' }], emergency: { at: '2026-11-20T10:00:00.000Z', by: 'Brett' } })], { now });
  const opts = base(r, gh, store, now);
  // the ordinary build is first and alone in the line: it gets as far as waiting for CI
  let out = await tick(opts);
  assert.equal(out.build, 'n'); assert.equal(byId(store, 'n').status, 'running-ci'); assert.match(out.waiting, /CI is running/);
  const firstHead = sh(r.work, 'rev-parse', 'origin/lander/n');
  // the emergency build finishes: it is picked ahead of the build that is already landing
  Object.assign(byId(store, 'e'), { status: 'build-complete', steps: [{ id: 's1', status: 'completed', branch: 'claude/e-s1', title: 's1' }] });
  hold = false; now.add(1);
  out = await tick(opts);
  assert.equal(out.build, 'e', 'the emergency build goes first'); assert.deepEqual(out.others, ['n'], 'the ordinary build waits where it is');
  assert.equal(byId(store, 'e').status, 'landed'); assert.ok(onMain(r, 'e.txt'), 'the emergency work is on main');
  assert.equal(byId(store, 'n').status, 'running-ci', 'the ordinary build was not touched meanwhile');
  assert.ok(!onMain(r, 'n.txt'));
  const merges = () => gh.calls.filter((c) => c.startsWith('PUT')).length;
  assert.equal(merges(), 1);
  // the ordinary build's CI is green on a head from before the emergency landing: it merges as it is (Nov 24 2026)
  now.add(1); asked.length = 0;
  out = await tick(opts);
  const n = byId(store, 'n');
  assert.equal(out.build, 'n'); assert.equal(n.status, 'landed'); assert.equal(merges(), 2);
  assert.equal(sh(r.work, 'rev-parse', 'origin/main^2'), firstHead, 'the head that merged is the head CI ran on: main was not pulled in');
  assert.deepEqual(asked, [firstHead], 'CI was read once, on that head; nothing ran again');
  assert.equal(n.landing.lastMerge.head, firstHead, 'the merge is pinned to that head');
  assert.ok(!statuses(n).includes('failed'));
  assert.ok(onMain(r, 'n.txt') && onMain(r, 'e.txt'));
});

test('main moved while CI ran: the green PR is merged as it is, main is not pulled in and CI does not run again', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  let hold = true; const asked = []; const gh = github(r, (h) => { asked.push(h); return hold ? 'running' : 'success'; });
  const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1']])], { now });
  const opts = base(r, gh, store, now);
  await tick(opts);
  assert.equal(store.list[0].status, 'running-ci');
  const head = sh(r.work, 'rev-parse', 'origin/lander/b');
  const moved = pushMain(r, { 'other.txt': 'other\n' });
  hold = false; now.add(1); asked.length = 0;
  const out = await tick(opts);
  const b = store.list[0];
  assert.equal(b.status, 'landed'); assert.equal(out.error, '');
  assert.equal(gh.calls.filter((c) => c.startsWith('PUT')).length, 1, 'one merge, first try');
  assert.equal(b.landing.lastMerge.head, head, 'merged on the head CI went green on');
  assert.ok(!holds(r, head, moved), 'main was never pulled into the PR');
  assert.deepEqual(asked, [head], 'no second CI run');
  assert.ok(!gh.calls.some((c) => /dispatches|rerun/.test(c)), 'nothing was started again');
  assert.equal(gh.prs.size, 1, 'no second PR');
  assert.ok(onMain(r, 'a.txt') && onMain(r, 'other.txt'));
});

test('only a merge that is refused makes the lander pull main and run CI again, by itself: then it merges', async () => {
  // both sides add lines to the same log: GitHub refuses the merge, the land rules union the file, CI runs on the new head
  const r = repo({ 'claude/b-s1': { 'ops.log': 'from the build\n', 'a.txt': 'a\n' } });
  let hold = true; const asked = []; const gh = github(r, (h) => { asked.push(h); return hold ? 'running' : 'success'; });
  const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1']])], { now });
  const opts = base(r, gh, store, now);
  await tick(opts);
  const first = sh(r.work, 'rev-parse', 'origin/lander/b');
  const moved = pushMain(r, { 'ops.log': 'from main\n' });
  hold = false; now.add(1);
  let out = await tick(opts);
  let b = store.list[0];
  assert.equal(b.status, 'failed'); assert.equal(b.failure.kind, 'merge'); assert.equal(b.failure.retry, 'pull-main'); assert.equal(b.landing.attempt, 1);
  assert.match(b.failure.why, /as it is was refused/);
  assert.equal(b.failure.notBefore, b.failure.at, 'the main pull is due at once');
  assert.equal(sh(r.work, 'rev-parse', 'origin/lander/b'), first, 'the PR was tried as it was');
  // the retry, with nobody asking: main into the PR, CI on the new head, merged
  asked.length = 0;
  out = await tick(opts);
  b = store.list[0];
  assert.equal(out.error, ''); assert.equal(b.status, 'landed');
  const second = b.landing.lastMerge.head;
  assert.notEqual(second, first); assert.ok(holds(r, second, moved), 'the head that merged holds main');
  assert.deepEqual(asked, [second], 'CI was read on the new head');
  assert.deepEqual(statuses(b).slice(-5), ['failed', 'pr-pulling-main', 'running-ci', 'merging-main', 'landed']);
  sh(r.work, 'fetch', '-q', 'origin');
  assert.deepEqual(sh(r.work, 'show', 'origin/main:ops.log').split('\n').sort(), ['from main', 'from the build'], 'both sides\' lines are kept');
});

test('a refused merge whose main pull conflicts in code: a Fable fix session resolves it, CI runs on its push, then it merges', async () => {
  const r = repo({ 'claude/b-s1': { 'shared.txt': 'one\nTWO from the build\nthree\n' } });
  let hold = true; const gh = github(r, () => (hold ? 'running' : 'success'));
  const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1']])], { now });
  const jobs = [];
  const opts = base(r, gh, store, now, { fixSession: (job) => { jobs.push(job); return { exit: 0, session: 'fixer' }; } });
  await tick(opts);
  pushMain(r, { 'shared.txt': 'one\nTWO from main\nthree\n' }, 'main changes the same line');
  hold = false; now.add(1);
  await tick(opts); // green: the merge is tried as it is, and refused
  let b = store.list[0];
  assert.equal(b.status, 'failed'); assert.equal(b.failure.kind, 'merge');
  await tick(opts); // main is pulled: a code conflict
  b = store.list[0];
  assert.equal(b.status, 'failed'); assert.equal(b.failure.kind, 'clash-main'); assert.equal(b.failure.retry, 'fix');
  assert.match(b.failure.why, /merging main into lander\/b conflicts in code/);
  assert.equal(gh.calls.filter((c) => c.startsWith('PUT')).length, 1, 'one merge try, refused; never merged with the conflict open');
  now.add(L.backoffMinutes(2) + 1);
  await tick(opts);
  assert.equal(jobs.length, 1); assert.equal(jobs[0].f.kind, 'clash-main'); assert.equal(jobs[0].branch, 'lander/b');
  assert.equal(store.list[0].failure.fix.model, 'fable', 'the conflict goes to Fable');
  // the fix session resolves the conflict on the PR branch and pushes
  sh(r.work, 'fetch', '-q', 'origin'); sh(r.work, 'checkout', '-q', '--detach', 'origin/lander/b');
  spawnSync('git', ['merge', '-q', 'origin/main'], { cwd: r.work });
  writeFileSync(join(r.work, 'shared.txt'), 'one\nTWO from both\nthree\n');
  sh(r.work, 'add', '-A'); sh(r.work, 'commit', '-q', '-m', 'resolve'); sh(r.work, 'push', '-q', 'origin', 'HEAD:lander/b'); sh(r.work, 'fetch', '-q', 'origin');
  now.add(1);
  await tick(opts);
  b = store.list[0];
  assert.equal(b.status, 'landed');
  sh(r.work, 'fetch', '-q', 'origin');
  assert.equal(sh(r.work, 'show', 'origin/main:shared.txt'), 'one\nTWO from both\nthree');
});

// ---------------------------------------------------------------- the landing fallback (lander-fallback.mjs, stubbed)

/**
 * A stand-in for ./lander-fallback.mjs with its contract: shouldFallback({ build, failedTries, landerPr, lastError,
 * now }) → { fallback, reason } (yes once `after` tries failed), async runLanderFallback({ build, reason }) →
 * { ok, landed, attempt }. `run` is what a run does (default: the build is marked landed in the store).
 */
const fallbackStub = (store, { after = 3, reason = 'stuck-finished', run } = {}) => {
  const f = {
    asked: [], runs: [],
    shouldFallback(q) { f.asked.push(q); return q.failedTries >= after ? { fallback: true, reason } : { fallback: false, reason: 'regular-path-still-trying' }; },
    async runLanderFallback(q) {
      f.runs.push(q);
      if (run) return run(q, f.runs.length);
      store.write(q.build.id, { status: 'landed', failure: null });
      return { ok: true, landed: true, attempt: { n: 1, stage: 'landed', ok: true }, prNumber: 77 };
    },
  };
  return f;
};

test('landing fallback: never asked to run while the regular path succeeds', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' }, 'claude/b-s2': { 'b.txt': 'b\n' } });
  const gh = github(r); const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1'], ['s2', 'claude/b-s2']])], { now });
  const fallback = fallbackStub(store);
  const out = await tick(base(r, gh, store, now, { fallback }));
  assert.equal(out.error, ''); assert.equal(out.fallback, null);
  const b = store.list[0];
  assert.equal(b.status, 'landed');
  assert.deepEqual(statuses(b), ['merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main', 'landed'], 'the regular path, as it always was');
  assert.equal(fallback.runs.length, 0, 'no fallback run');
  assert.ok(fallback.asked.length >= 1 && fallback.asked.every((q) => q.failedTries === 0), 'asked, with no failed try to show');
  assert.equal(gh.prs.size, 1); assert.ok(onMain(r, 'a.txt') && onMain(r, 'b.txt'));
});

test('landing fallback: fires right after the Nth failed try of the regular path, and the regular path then leaves the build alone', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  // a regular path that fails try after try: the build rules cannot run at the gate (red CI is not a failed try that
  // climbs: it goes out as a fix PR and the build waits)
  const gh = github(r); const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1']])], { now });
  let callsAtRun = -1;
  const fallback = fallbackStub(store, {
    reason: 'empty-lander-pr',
    run: (q, k) => {
      if (k === 1) { callsAtRun = gh.calls.length; return { ok: false, landed: false, attempt: null, waiting: 'main-held', error: 'main is held' }; }
      store.write(q.build.id, { status: 'landed', failure: null });
      return { ok: true, landed: true, attempt: { n: 4, stage: 'landed', ok: true }, prNumber: 77 };
    },
  });
  const opts = base(r, gh, store, now, { fallback, buildRules: () => ({ error: 'the rules runner crashed', tail: 'boom' }) });
  let out;
  for (let i = 0; i < 30 && !fallback.runs.length; i++) { out = await tick(opts); if (!fallback.runs.length) now.add(120); }
  assert.equal(fallback.runs.length, 1, 'the fallback ran');
  let b = store.list[0];
  assert.equal(b.landing.attempt, 3, 'after the third failed try, not before');
  assert.equal(fallback.runs[0].build.id, 'b'); assert.equal(fallback.runs[0].reason, 'empty-lander-pr');
  assert.ok(fallback.asked.filter((q) => q.failedTries < 3).length >= 3, 'asked along the way, and told no');
  const yes = fallback.asked.find((q) => q.failedTries >= 3);
  assert.equal(yes.failedTries, 3); assert.equal(yes.build.id, 'b'); assert.equal(yes.now, out.at); assert.match(yes.lastError, /\S/, 'the regular path\'s last error goes along');
  assert.equal(gh.calls.length, callsAtRun, 'nothing of the regular path after the fallback started');
  assert.deepEqual(out.fallback, { build: 'b', reason: 'empty-lander-pr', ok: false, landed: false, waiting: 'main-held', capped: false, busy: false, prNumber: 0, error: 'main is held' });
  assert.equal(b.status, 'failed', 'a fallback that waits leaves the build as it is');
  // the next tick, its retry long due: the fallback again, first; the regular path does not retry beside it
  now.add(24 * 60);
  const before = gh.calls.length;
  out = await tick(opts);
  assert.equal(fallback.runs.length, 2);
  assert.equal(gh.calls.length, before, 'no regular retry in the tick the fallback took');
  b = store.list[0];
  assert.equal(b.status, 'landed'); assert.equal(out.status, 'landed'); assert.equal(out.error, '');
  assert.equal(out.fallback.landed, true); assert.equal(out.fallback.prNumber, 77);
  assert.ok(out.actions.some((a) => /the fallback landed \(#77\)/.test(a)));
  assert.equal((await tick(opts)).waiting, 'nothing to land');
});

test('landing fallback: the lander PR is read once the tries are used up, and an empty one is the reason', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  const gh = github(r); const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1']])], { now });
  const asked = []; const runs = [];
  const fallback = {
    shouldFallback(q) { asked.push(q); if (q.failedTries < 2) return { fallback: false, reason: 'regular-path-still-trying' }; return q.landerPr?.changedFiles === 0 ? { fallback: true, reason: 'empty-lander-pr' } : { fallback: false, reason: 'no-fallback-reason' }; },
    async runLanderFallback(q) { runs.push(q); store.write(q.build.id, { status: 'landed', failure: null }); return { ok: true, landed: true, attempt: null }; },
  };
  const opts = base(r, gh, store, now, { fallback, buildRules: () => ({ error: 'the rules runner crashed', tail: 'boom' }) });
  for (let i = 0; i < 30 && store.list[0].landing?.attempt !== 2; i++) { await tick(opts); now.add(120); }
  assert.equal(runs.length, 0, 'a PR with the steps in it is no reason');
  assert.ok(asked.every((q) => q.failedTries >= 2 || q.landerPr === undefined), 'the PR is not read while the regular path still tries');
  gh.prs.get(1).changed_files = 0; // only the empty "started" commit
  await tick(opts);
  assert.equal(runs.length, 1); assert.equal(runs[0].reason, 'empty-lander-pr');
  assert.deepEqual(asked.at(-1).landerPr, { number: 1, changedFiles: 0, merged: false, state: 'open' });
  assert.equal(store.list[0].status, 'landed');
});

test('landing fallback: a finished build that never moves to landing is counted tick by tick and picked up', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  const gh = github(r); const now = clock();
  const mem = memoryStore([build([['s1', 'claude/b-s1']])], { now });
  // a store that never lets the build into landing (the move to merging-pr does not stick); everything else is kept
  const store = { list: mem.list, read: () => mem.read(), write: (id, ch) => (ch.status === 'merging-pr' ? { ok: false, why: 'the builds store did not keep: status merging-pr' } : mem.write(id, ch)) };
  const fallback = fallbackStub(store, { reason: 'stuck-finished' });
  const opts = base(r, gh, store, now, { fallback });
  for (const n of [1, 2]) {
    const out = await tick(opts); now.add(1);
    assert.match(out.error, /did not keep/); assert.equal(out.fallback, null);
    assert.equal(store.list[0].status, 'build-complete'); assert.equal(store.list[0].landing.attempt, n, `stuck tick ${n} is a failed try`);
  }
  assert.equal(fallback.runs.length, 0);
  const out = await tick(opts);
  assert.equal(fallback.runs.length, 1, 'the third stuck tick hands it to the fallback');
  assert.equal(fallback.runs[0].reason, 'stuck-finished'); assert.equal(fallback.runs[0].build.status, 'build-complete');
  const yes = fallback.asked.at(-1);
  assert.equal(yes.failedTries, 3); assert.match(yes.lastError, /did not keep/);
  assert.equal(store.list[0].status, 'landed'); assert.equal(out.status, 'landed'); assert.equal(out.fallback.landed, true);
  assert.equal(gh.prs.size, 0, 'the regular path never opened a PR');
});

test('landing fallback: a build stopped for Brett at the back of the line is picked up too; the build in front still lands the regular way', async () => {
  const r = repo({ 'claude/a-s1': { 'a.txt': 'a\n' }, 'claude/h-s1': { 'h.txt': 'h\n' } });
  const gh = github(r); const now = clock();
  const stopped = one('h', 'claude/h-s1', { status: 'failed', failure: { status: 'merging-pr', kind: 'infra', retry: 'hold', stopped: 'attempts', why: 'pushing to main was refused', at: now() }, landing: { attempt: 3 } });
  const store = memoryStore([one('a', 'claude/a-s1'), stopped], { now });
  const fallback = fallbackStub(store, { reason: 'main-gate-refused' });
  const out = await tick(base(r, gh, store, now, { fallback }));
  assert.equal(out.error, '');
  assert.deepEqual(fallback.runs.map((q) => [q.build.id, q.reason]), [['h', 'main-gate-refused']]);
  assert.equal(fallback.asked.find((q) => q.build.id === 'h').lastError, 'pushing to main was refused');
  assert.equal(byId(store, 'h').status, 'landed');
  assert.equal(byId(store, 'a').status, 'landed', 'the build in front landed through its own PR');
  assert.equal(gh.prs.size, 1); assert.ok(onMain(r, 'a.txt'));
});

test('landing fallback: a fallback that throws never crashes the tick', async () => {
  const r = repo({ 'claude/a-s1': { 'a.txt': 'a\n' }, 'claude/h-s1': { 'h.txt': 'h\n' } });
  const gh = github(r); const now = clock();
  const stopped = one('h', 'claude/h-s1', { status: 'failed', failure: { status: 'merging-pr', kind: 'infra', retry: 'hold', stopped: 'attempts', why: 'pushing to main was refused', at: now() }, landing: { attempt: 3 } });
  const store = memoryStore([stopped], { now });
  const lines = [];
  const boom = { shouldFallback: () => ({ fallback: true, reason: 'main-gate-refused' }), runLanderFallback: async () => { throw new Error('the combine worktree is gone'); } };
  let out = await tick(base(r, gh, store, now, { fallback: boom, log: (t) => lines.push(t) }));
  assert.equal(out.error, '', 'swallowed: the tick ends as any other');
  assert.equal(out.build, 'h'); assert.equal(out.status, 'failed');
  assert.equal(out.fallback.ok, false); assert.match(out.fallback.error, /combine worktree is gone/);
  assert.ok(lines.some((t) => /landing fallback failed \(the combine worktree is gone\)/.test(t)), 'and logged');
  assert.equal(byId(store, 'h').status, 'failed', 'the build is as it was');
  // a decision that throws: the regular path goes on as if there were no fallback
  const store2 = memoryStore([one('a', 'claude/a-s1')], { now });
  const lines2 = [];
  out = await tick(base(r, gh, store2, now, { fallback: { shouldFallback: () => { throw new Error('no decision'); }, runLanderFallback: async () => assert.fail('never run') }, log: (t) => lines2.push(t) }));
  assert.equal(out.error, ''); assert.equal(out.fallback, null);
  assert.equal(byId(store2, 'a').status, 'landed');
  assert.ok(lines2.some((t) => /landing fallback failed \(no decision\)/.test(t)));
  // no module at all (fallback: null): the lander as it always was
  const store3 = memoryStore([one('a', 'claude/h-s1')], { now });
  out = await tick(base(r, gh, store3, now, { fallback: null }));
  assert.equal(out.fallback, null); assert.equal(byId(store3, 'a').status, 'landed');
});

test('fix sessions that got CI green do not use up the budget of a later clash with main: the clash gets its own fix session', async () => {
  // the planted-ci drill of Nov 30 2026: two fix sessions on the PR branch, the second got it green, the merge was
  // refused, main's pull conflicted, and the lander stopped with "2 fix sessions did not get it through". (Since
  // fix-pr@1 a red CI goes out as its own fix PR; the fix sessions on the PR branch are the rules gate's, as here.)
  const r = repo({ 'claude/b-s1': { 'shared.txt': 'one\nTWO from the build\nthree\n' } });
  const gh = github(r);
  const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1']])], { now });
  const jobs = []; let bad = 2;
  const opts = base(r, gh, store, now, { buildRules: () => (bad > 0 ? { ok: false, failing: ['theme'], fixed: [] } : { ok: true, failing: [], fixed: [] }), fixSession: (job) => { jobs.push(job); return { exit: 0, session: `fixer-${job.n}` }; } });
  const push = (file, text, msg) => {
    sh(r.work, 'fetch', '-q', 'origin'); sh(r.work, 'checkout', '-q', '--detach', 'origin/lander/b');
    writeFileSync(join(r.work, file), text); sh(r.work, 'add', '-A'); sh(r.work, 'commit', '-q', '-m', msg);
    sh(r.work, 'push', '-q', 'origin', 'HEAD:lander/b'); sh(r.work, 'fetch', '-q', 'origin');
    return sh(r.work, 'rev-parse', 'HEAD');
  };
  const until = async (ok, n = 12) => { for (let i = 0; i < n && !ok(); i++) { now.add(L.backoffMinutes(5) + 1); await tick(opts); } };
  // the build rules fail on the PR head; so they do on the first fix's head
  await tick(opts);
  await until(() => jobs.length === 1);
  assert.equal(jobs[0].f.kind, 'rules');
  push('fix1.txt', 'x\n', 'fix 1'); bad = 1;
  await until(() => jobs.length === 2);
  assert.equal(jobs[1].f.kind, 'rules'); assert.equal(jobs[1].n, 2);
  // main changes the same line before the second fix gets it green: the merge is refused and main's pull clashes
  pushMain(r, { 'shared.txt': 'one\nTWO from main\nthree\n' }, 'main changes the same line');
  push('fix2.txt', 'y\n', 'fix 2'); bad = 0;
  await until(() => jobs.length === 3 || L.isHeld(store.list[0]));
  let b = store.list[0];
  assert.ok(!L.isHeld(b), `not stopped: ${b.failure?.stopped || ''}`);
  assert.equal(jobs.length, 3); assert.equal(jobs[2].f.kind, 'clash-main'); assert.equal(jobs[2].n, 1, 'the clash starts its own fix count');
  // the clash fix resolves the conflict and the PR lands
  sh(r.work, 'fetch', '-q', 'origin'); sh(r.work, 'checkout', '-q', '--detach', 'origin/lander/b');
  spawnSync('git', ['merge', '-q', 'origin/main'], { cwd: r.work });
  writeFileSync(join(r.work, 'shared.txt'), 'one\nTWO from both\nthree\n');
  sh(r.work, 'add', '-A'); sh(r.work, 'commit', '-q', '-m', 'resolve'); sh(r.work, 'push', '-q', 'origin', 'HEAD:lander/b');
  await until(() => store.list[0].status === 'landed');
  b = store.list[0];
  assert.equal(b.status, 'landed');
  assert.ok(b.landing.attempt <= L.normConfig({}).maxAttempts, 'still inside the attempt ceiling');
});
