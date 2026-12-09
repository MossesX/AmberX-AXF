// node --test deploy/lander/test/fix-pr.test.mjs — fix-pr@1: red CI is fixed by its own PR off main (Brett, Nov 30 2026).
// Real git (a bare origin), a fake GitHub, an in-memory builds store, a faked fix session. No network, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sh, repo, github, check, build, clock, onMain, base, one, byId, fixSessionFake } from './helpers.mjs';

const { tick, status, FIX_STOPPED } = await import('../run.mjs');
const { memoryStore } = await import('../store.mjs');
const L = await import('../lander-core.mjs');
const FP = await import('../fix-pr.mjs');
const FS = await import('../fix-session.mjs');
const C = await import('../ci-skip.mjs');
const F = await import('../../../framework/core/fix-pr.mjs');
const { makeGit } = await import('../git.mjs');
const { makeBuildId } = await import('../../../framework/core/build-id.mjs');

const headOf = (r, br) => sh(r.work, 'rev-parse', `origin/${br}`);
/** CI by head: every head in `red` fails `tests` (job 7); `lint` (job 8) always passes. */
const ciBy = (red, more = () => []) => (head) => [check('tests', red.has(head) ? 'failure' : 'success', { id: 7 }), check('lint', 'success', { id: 8 }), ...more(head)];
const kicks = (gh) => gh.calls.filter((c) => /rerun-failed-jobs|dispatches/.test(c));
/** Tick until `done()` or `max` ticks, `step` minutes apart. → every tick's answer. */
async function run(opts, now, done, { max = 12, step = 2 } = {}) {
  const outs = [];
  for (let i = 0; i < max && !done(); i++) { outs.push(await tick(opts)); now.add(step); }
  return outs;
}
/** What a head holds of a file ('' when it has none). */
const show = (r, head, f) => { try { return sh(r.work, 'show', `${head}:${f}`); } catch { return ''; } };
/**
 * One build `b` whose CI is red on its head, and a second build `c` behind it. The fix session writes `fix.txt` with its
 * attempt number; `fixRed(n)` says whether a head that carries attempt n's fix is red (the fix PR's own run).
 */
function scene({ files = (job) => ({ 'fix.txt': `attempt ${job.n}\n` }), finish = true, fixRed = () => false } = {}) {
  const r = repo({ 'claude/b': { 'b.txt': 'b\n' }, 'claude/c': { 'c.txt': 'c\n' } });
  const red = new Set([headOf(r, 'claude/b')]);
  const ci = (head) => { const n = Number(/attempt (\d+)/.exec(show(r, head, 'fix.txt'))?.[1]) || 0; return n && fixRed(n) ? [check('tests', 'failure', { id: 7 }), check('lint', 'success', { id: 8 })] : ciBy(red)(head); };
  const gh = github(r, ci); gh.logs[7] = 'FAIL tests: expected 1, got 2';
  const now = clock();
  const store = memoryStore([one('b', 'claude/b', { completedAt: '2026-11-19T11:00:00.000Z' }), one('c', 'claude/c', { completedAt: '2026-11-19T11:30:00.000Z' })], { now });
  const fixPr = fixSessionFake(r, store, { files, finish });
  const onBranch = [];
  const opts = base(r, gh, store, now, { fixPr, fixSession: (job) => { onBranch.push(job); return { exit: 0, session: 'on-branch' }; } });
  return { r, red, gh, now, store, fixPr, onBranch, opts };
}

// ------------------------------------------------------------------ red CI → a fix PR, never a re-run on the build branch

test('red CI opens a fix build on its own branch off main, linked on the original; nothing is pushed onto the build branch and CI is never re-run on it', async () => {
  const x = scene({ finish: false });
  const main = headOf(x.r, 'main');
  const out = await tick(x.opts);
  const b = byId(x.store, 'b'); const fix = byId(x.store, 'fix-b-1');
  assert.equal(b.status, 'failed'); assert.equal(b.failure.kind, 'ci-red'); assert.equal(b.failure.retry, 'fix-pr');
  assert.deepEqual(b.fixPrs.map((l) => ({ build: l.build, pr: l.pr, branch: l.branch, attempt: l.attempt, state: l.state })), [{ build: 'fix-b-1', pr: 0, branch: 'fix/b-1', attempt: 1, state: 'fix-pending' }]);
  // the fix build: its own record, Urgent, Brett's rule as its origin, a hand build (only the lander lands it)
  assert.ok(fix, 'the fix build is in the builds store');
  assert.deepEqual(fix.fixFor, { build: 'b', attempt: 1, failedHead: b.failure.head, failedChecks: ['tests'] });
  assert.equal(fix.priority, 'P0'); assert.equal(fix.origin.said, F.FIX_RULE_SAID); assert.ok(fix.hand?.at); assert.equal(fix.hand.by, 'lander');
  assert.equal(fix.status, 'building'); assert.equal(fix.branch, 'fix/b-1'); assert.equal(fix.steps[0].branch, 'fix/b-1'); assert.equal(fix.steps[0].status, 'building');
  assert.match(fix.title, /^Fix CI: Build b \(attempt 1\)$/);
  assert.equal(sh(x.r.work, 'rev-parse', 'origin/fix/b-1~1'), main, 'fix/b-1 is cut from origin/main (the session\'s one commit sits on it)');
  // its session: the fix build's id, the fix branch, the failed head, the red checks and their log
  assert.equal(x.fixPr.jobs.length, 1);
  const job = x.fixPr.jobs[0];
  assert.equal(job.fix.id, 'fix-b-1'); assert.equal(job.branch, 'fix/b-1'); assert.equal(job.orig.id, 'b'); assert.equal(job.head, b.failure.head); assert.deepEqual(job.failing, ['tests']); assert.equal(job.log, 'FAIL tests: expected 1, got 2');
  assert.equal(b.failure.fix.build, 'fix-b-1'); assert.equal(b.failure.fix.session, 'axf-fix-b-1--joey'); assert.equal(b.failure.fix.launches, 1);
  assert.ok(out.actions.some((a) => /fix attempt 1 goes out as its own PR \(fix-b-1, fix\/b-1 off main\)/.test(a)), out.actions.join(' | '));
  // tick after tick while the fix is being built: nothing on the build's branch, no CI run, no fix session on it, no second fix
  const prHead = headOf(x.r, 'lander/b');
  for (let i = 0; i < 6; i++) { x.now.add(10); await tick(x.opts); }
  assert.equal(headOf(x.r, 'lander/b'), prHead, 'nothing was pushed onto the PR branch'); assert.equal(headOf(x.r, 'claude/b'), b.failure.head, 'nor onto the build\'s own branch');
  assert.deepEqual(kicks(x.gh), [], 'CI was never started again on the red build');
  assert.equal(x.onBranch.length, 0, 'no fix session on the build\'s branch'); assert.equal(x.fixPr.jobs.length, 1, 'one fix attempt, opened once');
  assert.equal(byId(x.store, 'b').fixPrs.length, 1);
});

test('while a build waits for its fix PR the line moves on: the next build lands, and the waiting one says what it waits for', async () => {
  const x = scene({ finish: false });
  await tick(x.opts); x.now.add(2);
  const out = await tick(x.opts);
  assert.equal(out.build, 'c', 'the build behind it is picked'); assert.equal(byId(x.store, 'c').status, 'landed');
  x.now.add(2);
  const idle = await tick(x.opts);
  assert.equal(idle.build, 'b'); assert.match(idle.waiting, /fix attempt 1 \(fix-b-1, axf-fix-b-1--joey\) works on fix\/b-1/);
  assert.ok(L.waitsOnFix(byId(x.store, 'b')));
  const st = await status(x.r.s, { store: x.store });
  const row = st.builds.find((q) => q.build === 'b');
  assert.equal(row.fixState, 'fix-pending'); assert.equal(row.fixPrs[0].build, 'fix-b-1');
});

// ------------------------------------------------------------------ a green fix lands the original on top

test('a green fix lands by itself, ahead of the builds that have not started; then the original lands on top once CI is green on the build merged with its fix (fixed-by-pr)', async () => {
  const x = scene();
  // the head main (with the fix) is merged into holds both the build's file and the fix's: CI runs on it, and every
  // check is read there before anything merges
  const has = (head, f) => sh(x.r.work, 'ls-tree', '-r', '--name-only', head).split('\n').includes(f);
  const onTop = (head) => has(head, 'b.txt') && has(head, 'fix.txt') && !has(head, 'c.txt');
  const gh = github(x.r, (head) => (onTop(head) ? [check('tests', 'success', { id: 7 }), check('lint', 'success', { id: 8 }), check('slow', 'success', { id: 9 })] : ciBy(x.red)(head)));
  gh.logs[7] = 'FAIL tests: expected 1, got 2';
  const opts = { ...x.opts, gh };
  const order = [];
  for (let i = 0; i < 12 && !x.store.list.every((b) => b.status === 'landed'); i++) {
    await tick(opts); x.now.add(2);
    for (const b of x.store.list) if (b.status === 'landed' && !order.includes(b.id)) order.push(b.id);
  }
  assert.deepEqual(order, ['fix-b-1', 'b', 'c'], 'the fix first, the original on top of it, then the build that had not started');
  const b = byId(x.store, 'b'); const fix = byId(x.store, 'fix-b-1');
  assert.equal(b.status, 'landed'); assert.equal(fix.status, 'landed');
  assert.deepEqual(b.fixPrs.map((l) => [l.attempt, l.pr, l.state]), [[1, 2, 'fix-landed']]);
  assert.equal(b.landing.lastMerge.verdict, 'fixed-by-pr'); assert.equal(b.landing.lastMerge.fixPr, 2); assert.deepEqual(b.landing.lastMerge.checks, [], 'no check is singled out: all of them were read');
  assert.equal(b.landing.onFix ?? null, null, 'the on-fix record is cleared with the merge');
  assert.ok(onTop(b.landing.lastMerge.head), 'merged at the head main was merged into');
  assert.ok(onMain(x.r, 'b.txt') && onMain(x.r, 'fix.txt') && onMain(x.r, 'c.txt'));
  assert.equal(gh.prs.size, 3, 'one PR for the build, one for the fix, one for the build behind');
  assert.equal(gh.prs.get(1).head.ref, 'lander/b'); assert.equal(gh.prs.get(2).head.ref, FP.fixBranchName('b', 1), 'the fix PR is on the branch its session pushes to, not a lander copy');
  assert.ok(b.notes.some((n) => /merged on top of fix PR #2 \(fixed-by-pr: CI green on [0-9a-f]{9}, the build merged with its fix\)/.test(n.text)), 'the merge note says how it landed');
  assert.ok(b.notes.some((n) => /CI runs on the merged head before it lands \(red before: tests\)\. Every required check is read; nothing merges first\./.test(n.text)));
  assert.ok(!gh.calls.some((c) => /rerun-failed-jobs/.test(c)), 'no failed job was ever re-run');
  assert.ok(!gh.calls.some((c) => /\/cancel$/.test(c)), 'no part of the run is cancelled: all of it was waited for');
});

test('landing on top: main with the fix is merged into the build, the one CI run starts on the merged head, and the gate waits for every required check', async () => {
  const r = repo({ 'claude/b': { 'b.txt': 'b\n' } });
  const red = new Set([headOf(r, 'claude/b')]);
  const seen = new Map(); // head → what CI says there
  const gh = github(r, (head) => seen.get(head) || [check('tests', red.has(head) ? 'failure' : 'success', { id: 7 }), check('lint', 'success', { id: 8 })]);
  gh.logs[7] = 'FAIL tests';
  const now = clock(); const store = memoryStore([one('b', 'claude/b')], { now });
  const opts = base(r, gh, store, now, { fixPr: fixSessionFake(r, store), cfg: L.normConfig({ requiredChecks: ['tests', 'lint'] }) });
  await run(opts, now, () => byId(store, 'fix-b-1')?.status === 'landed');
  assert.equal(byId(store, 'fix-b-1').status, 'landed');
  // the next tick merges main into lander/b: a head CI has never seen
  const failed = byId(store, 'b').failure.head;
  const realCi = gh;
  let merged = '';
  const ghNone = Object.assign(async (m, p, body) => {
    const hit = m === 'GET' && p.match(/\/commits\/([0-9a-f]+)\/check-runs/);
    if (hit && hit[1] !== failed && !seen.has(hit[1]) && hit[1] === (merged ||= headOf(r, 'lander/b'))) return { check_runs: [] };
    return realCi(m, p, body);
  }, realCi);
  let out = await tick({ ...opts, gh: ghNone }); now.add(1);
  let b = byId(store, 'b');
  assert.equal(b.status, 'running-ci'); assert.equal(b.landing.onFix.attempt, 1); assert.equal(b.landing.onFix.pr, 2); assert.deepEqual(b.landing.onFix.checks, [], 'no check is named: every one is read on the merged head');
  merged = headOf(r, 'lander/b');
  assert.equal(b.landing.onFix.head, merged); assert.notEqual(merged, failed, 'a new head: main with the fix merged in');
  assert.equal(b.landing.onFix.failedHead, failed);
  assert.ok(sh(r.work, 'ls-tree', '-r', '--name-only', merged).split('\n').includes('fix.txt'), 'the fix is in the merged head');
  assert.deepEqual(gh.calls.filter((c) => /dispatches/.test(c)).length, 1, 'the one CI run is started on the merged head');
  assert.equal(b.landing.ciKick.head, merged);
  assert.equal(L.mayRunCi(b, merged).ok, true); assert.equal(L.mayRunCi(b, failed).ok, false);
  // the red check still runs: it waits, however green everything else is
  seen.set(merged, [check('tests', null, { id: 7 }), check('lint', 'success', { id: 8 })]);
  out = await tick(opts); now.add(1);
  assert.equal(byId(store, 'b').status, 'running-ci'); assert.equal(out.waiting, 'CI is running');
  // other checks reported, the red one has not: still not green
  seen.set(merged, [check('lint', 'success', { id: 8 })]);
  out = await tick(opts); now.add(1);
  assert.equal(byId(store, 'b').status, 'running-ci'); assert.match(out.waiting, /waiting for required checks: tests/);
  // the check that was red is green, another still runs: nothing merges before all of CI is green
  seen.set(merged, [check('tests', 'success', { id: 7 }), check('lint', null, { id: 8 })]);
  out = await tick(opts); now.add(1);
  assert.equal(byId(store, 'b').status, 'running-ci', 'not merged on the red check alone'); assert.equal(out.waiting, 'CI is running');
  seen.set(merged, [check('tests', 'success', { id: 7 }), check('lint', 'success', { id: 8 })]);
  out = await tick(opts);
  b = byId(store, 'b');
  assert.equal(b.status, 'landed', 'CI is green on the build merged with its fix: merged');
  assert.equal(b.landing.lastMerge.head, merged); assert.equal(b.landing.lastMerge.verdict, 'fixed-by-pr');
  assert.equal(gh.calls.filter((c) => /dispatches/.test(c)).length, 2, 'the run on the merged head, and the one kick every head gets when a required check has not reported');
  assert.ok(!gh.calls.some((c) => /rerun-failed-jobs/.test(c)), 'nothing was re-run on the red head');
});

test('landing on top: a file both the fix PR and the build changed takes the fix\'s version; any other conflict is a conflict fix on the branch', async () => {
  // the build adds calc.mjs with a bug; the fix PR carries the corrected file whole (taken from the failed head, fixed)
  const r = repo({ 'claude/b': { 'calc.mjs': 'export const add = (a, b) => a - b;\n', 'b.txt': 'b\n' } });
  const red = new Set([headOf(r, 'claude/b')]);
  const gh = github(r, ciBy(red)); gh.logs[7] = 'FAIL calc: add(1, 2) is -1';
  const now = clock(); const store = memoryStore([one('b', 'claude/b')], { now });
  const fixPr = fixSessionFake(r, store, { files: { 'calc.mjs': 'export const add = (a, b) => a + b;\n' } });
  const opts = base(r, gh, store, now, { fixPr });
  const outs = await run(opts, now, () => byId(store, 'b').status === 'landed');
  const b = byId(store, 'b');
  assert.equal(b.status, 'landed', outs.map((o) => o.error || o.waiting).join(' | '));
  assert.equal(sh(r.work, 'show', 'origin/main:calc.mjs'), 'export const add = (a, b) => a + b;', 'the fix\'s version is on main');
  assert.ok(onMain(r, 'b.txt'), 'and the rest of the build with it');
  assert.ok(outs.some((o) => o.actions.some((a) => /the fix's version wins in calc\.mjs/.test(a))));
  assert.equal(b.landing.lastMerge.verdict, 'fixed-by-pr');
});

// ------------------------------------------------------------------ a red fix chains the next attempt

test('a red fix PR is closed and the original stops: no attempt 2, the line is held, the phone is told once; re-sent, the new run gets its own one try', async () => {
  // fix attempt 1 is red on its own run; attempt 2 (only after Brett re-sends the build) is green
  const x = scene({ fixRed: (n) => n < 2 });
  const said = []; const pings = [];
  const opts = { ...x.opts, say: (ev, text) => said.push([ev, text]), ping: async (a) => { pings.push(a); return { sent: true }; } };
  const outs = await run(opts, x.now, () => L.isHeld(byId(x.store, 'b')), { step: 3 });
  let b = byId(x.store, 'b'); const f1 = byId(x.store, 'fix-b-1');
  assert.ok(L.isHeld(b), outs.map((o) => o.waiting).join(' | '));
  assert.deepEqual(b.fixPrs.map((l) => [l.attempt, l.build, l.state]), [[1, 'fix-b-1', 'ci-red']]);
  assert.equal(b.fixPrs[0].pr, 2, 'the red fix PR is on the link');
  assert.equal(x.gh.prs.get(2).state, 'closed', 'the red fix PR is closed'); assert.ok(!x.gh.prs.get(2).merged);
  assert.equal(f1.status, 'archived', 'the red fix build leaves the board'); assert.equal(f1.failure.retry, 'closed'); assert.equal(f1.failure.kind, 'ci-red');
  assert.ok(!L.isLanding(f1), 'and the line');
  assert.equal(b.failure.needsBrett, true); assert.equal(b.failure.resume, 'fix-pr'); assert.equal(b.failure.fix, undefined);
  assert.equal(b.failure.stopped, `${FIX_STOPPED}: fix attempt 1 (fix-b-1, PR #2) did not land`);
  assert.ok(b.notes.some((n) => /A fix gets one try: no second fix goes out\. Stopped: needs Brett, and the line is held until then\. Start it again: node deploy\/lander\/run\.mjs retry b/.test(n.text)));
  assert.equal(outs.at(-1).fixStop.build, 'b'); assert.equal(outs.at(-1).fixStop.attempt, 1);
  assert.equal(pings.length, 1, 'one phone alert'); assert.match(pings[0].title, /^Fix failed, the line is held: Build b$/); assert.match(pings[0].body, /fix attempt 1 \(fix-b-1, PR #2\) did not get it through/);
  assert.equal(said.filter(([ev, t]) => ev === 'failed' && /^b: stopped, the fix failed \(one try\)\..*The line is held/.test(t)).length, 1, 'said once in the crew chat');
  // tick after tick: no second fix, the build behind it does not land, nothing is said or sent again
  for (let i = 0; i < 5; i++) {
    x.now.add(10); const out = await tick(opts);
    assert.equal(out.lineHeld.build, 'b'); assert.match(out.waiting, /^the line is held: b stopped, needs Brett \(the fix failed \(one try\)/); assert.match(out.held, /the line is held/);
  }
  assert.equal(byId(x.store, 'c').status, 'build-complete', 'the line is held: the build behind it waits');
  assert.equal(x.fixPr.jobs.length, 1, 'no second fix went out'); assert.equal(byId(x.store, 'b').fixPrs.length, 1);
  assert.equal(pings.length, 1); assert.equal(said.filter(([ev]) => ev === 'failed').length, 1);
  assert.equal(x.onBranch.length, 0, 'no fix session on any branch: not the build\'s, not a fix\'s');
  assert.ok(sh(x.r.work, 'ls-remote', '--heads', 'origin', 'fix/b-1') === '', 'fix/b-1 is gone');
  assert.deepEqual(kicks(x.gh), [], 'no CI run was ever started again on a red head');
  // Brett re-sends it (`lander retry b`): a new landing run, with its own one try
  x.store.write('b', L.releaseHold(byId(x.store, 'b'), { at: x.now(), by: 'brett' }));
  const more = await run(opts, x.now, () => x.store.list.filter((q) => ['b', 'c'].includes(q.id)).every((q) => q.status === 'landed'), { max: 20, step: 3 });
  b = byId(x.store, 'b');
  assert.equal(b.status, 'landed', more.map((o) => o.error || o.waiting).join(' | '));
  assert.deepEqual(b.fixPrs.map((l) => [l.attempt, l.state]), [[1, 'ci-red'], [2, 'fix-landed']]);
  assert.deepEqual(x.fixPr.jobs.map((j) => j.branch), ['fix/b-1', 'fix/b-2']);
  assert.equal(x.fixPr.jobs[1].orig.fixPrs.filter((l) => l.state === 'ci-red').length, 1, 'the new session is told about the attempt before it');
  assert.equal(b.landing.lastMerge.verdict, 'fixed-by-pr'); assert.equal(b.landing.lastMerge.fixPr, b.fixPrs[1].pr);
  assert.equal(byId(x.store, 'c').status, 'landed', 'the line moves again');
  assert.equal(pings.length, 1, 'no alert for a build that went through');
});

test('a build that stopped on its failed fix shows on the lander status as stopped for Brett (the systems check reads it), not as a chain that goes on', async () => {
  const x = scene({ fixRed: () => true });
  const opts = x.opts;
  await tick(opts); x.now.add(1);
  await tick(opts); // the fix build is picked: its PR, its one CI run, red: closed, and the original stops
  const b = byId(x.store, 'b');
  assert.equal(b.fixPrs[0].state, 'ci-red'); assert.ok(L.isHeld(b));
  // no backoff runs towards a second attempt, however long it waits
  x.now.add(L.fixBackoffMinutes(2) + L.backoffMinutes(5) + 1); await tick(opts);
  assert.equal(byId(x.store, 'b').fixPrs.length, 1); assert.equal(x.fixPr.jobs.length, 1);
  const st = await status(x.r.s, { store: x.store });
  assert.deepEqual(st.escalations.map((e) => e.build), ['b'], 'it is a build that stopped for Brett');
  assert.match(st.escalations[0].why, /Stopped: the fix failed \(one try\): fix attempt 1 \(fix-b-1, PR #2\) did not land/);
});

test('a fix session that does not start is started again for the same attempt after the backoff: never a new attempt, never a stop', async () => {
  const r = repo({ 'claude/b': { 'b.txt': 'b\n' } });
  const gh = github(r, ciBy(new Set([headOf(r, 'claude/b')]))); gh.logs[7] = 'FAIL tests';
  const now = clock(); const store = memoryStore([one('b', 'claude/b')], { now });
  let mode = 'no-start'; const jobs = [];
  const fake = fixSessionFake(r, store);
  const fixPr = (job) => {
    jobs.push(job.n);
    if (mode === 'no-start') return { exit: 3, why: 'no account can take it' };
    store.list.find((q) => q.id === job.fix.id).status = 'building'; // started under the same name: the hand-build hook carries the record on
    return fake(job);
  };
  const opts = base(r, gh, store, now, { fixPr });
  let out = await tick(opts);
  let b = byId(store, 'b');
  assert.equal(jobs.length, 1); assert.equal(b.failure.fix.session, ''); assert.equal(b.failure.fix.why, 'no account can take it');
  assert.match(out.waiting, /the session of fix attempt 1 did not start: no account can take it/);
  now.add(1); out = await tick(opts);
  assert.equal(jobs.length, 1, 'not hammered every tick'); assert.match(out.waiting, /fix attempt 1 is started again at .* \(backoff\)/);
  now.add(L.backoffMinutes(1) + 1);
  await tick(opts);
  assert.equal(jobs.length, 2, 'started again, still not starting'); assert.equal(byId(store, 'b').failure.fix.launches, 2);
  now.add(L.backoffMinutes(2) + 1); mode = 'ok';
  const outs = await run(opts, now, () => byId(store, 'b').status === 'landed');
  b = byId(store, 'b');
  assert.equal(b.status, 'landed', outs.map((o) => o.waiting).join(' | '));
  assert.deepEqual(jobs, [1, 1, 1], 'the same attempt, three starts');
  assert.deepEqual(b.fixPrs.map((l) => [l.attempt, l.state]), [[1, 'fix-landed']]);
});

test('an archived fix build is never started again: its attempt closes and the build stops, no second fix goes out', async () => {
  const r = repo({ 'claude/b': { 'b.txt': 'b\n' } });
  const gh = github(r, ciBy(new Set([headOf(r, 'claude/b')]))); gh.logs[7] = 'FAIL tests';
  const now = clock(); const store = memoryStore([one('b', 'claude/b')], { now });
  const jobs = []; const ended = []; const pings = [];
  const fixPr = (job) => {
    jobs.push(job.fix.id);
    // the session ends with nothing to land (or Brett cancels it): the fix build is archived
    const f = store.list.find((q) => q.id === job.fix.id); f.status = 'archived'; f.archivedFrom = 'building';
    return { exit: 0, session: `axf-${job.fix.id}--joey` };
  };
  const opts = base(r, gh, store, now, { fixPr, fixEnd: ({ id }) => { ended.push(id); return { ok: true }; }, ping: async (a) => { pings.push(a); return { sent: true }; } });
  await tick(opts);
  assert.deepEqual(jobs, ['fix-b-1']); assert.equal(byId(store, 'fix-b-1').status, 'archived');
  now.add(L.backoffMinutes(1) + 1);
  let out = await tick(opts);
  const b = byId(store, 'b');
  assert.deepEqual(jobs, ['fix-b-1'], 'no second session under the archived build\'s name');
  assert.deepEqual(b.fixPrs.map((l) => [l.build, l.attempt, l.state]), [['fix-b-1', 1, 'ci-red']], 'its attempt is closed on the link');
  assert.equal(b.failure.fix, undefined); assert.equal(b.failure.retry, 'hold', 'the fix had its one try: the build stops');
  assert.equal(b.failure.stopped, `${FIX_STOPPED}: fix attempt 1 (fix-b-1) did not land`);
  assert.match(out.waiting, /stopped, needs Brett \(the fix failed \(one try\): fix attempt 1 \(fix-b-1\) did not land\)/);
  assert.ok(out.actions.some((a) => /was archived: it is not started again, and no second fix goes out/.test(a))); assert.deepEqual(ended, ['fix-b-1'], 'its worktree goes');
  assert.equal(pings.length, 1, 'the phone is told');
  // pass after pass, backoff or not: nothing more goes out
  for (let i = 0; i < 4; i++) { now.add(L.fixBackoffMinutes(2) + 1); out = await tick(opts); }
  assert.deepEqual(jobs, ['fix-b-1']); assert.equal(byId(store, 'b').fixPrs.length, 1); assert.equal(out.lineHeld.build, 'b'); assert.equal(pings.length, 1);
});

test('fix-pr.mjs open refuses an archived fix build: nothing is cut, created or linked for it', () => {
  const r = repo({ 'claude/b': { 'b.txt': 'b\n' } });
  const now = clock(); const store = memoryStore([one('b', 'claude/b', { status: 'failed', failure: { kind: 'ci-red', retry: 'fix-pr', status: 'running-ci' }, fixPrs: [{ build: 'fix-b-1', pr: 0, branch: 'fix/b-1', attempt: 1, state: 'fix-pending', at: '2026-11-19T12:00:00.000Z' }] }), { id: 'fix-b-1', title: 'Fix b 1', status: 'archived', archivedFrom: 'building', fixFor: { build: 'b', attempt: 1 }, steps: [] }], { now });
  const o = FP.open({ store, git: makeGit(r.work), s: r.s, build: 'b' });
  assert.equal(o.ok, false); assert.equal(o.archived, true); assert.match(o.why, /fix-b-1 is archived: it is not started again/);
  assert.equal(sh(r.work, 'ls-remote', 'origin', 'refs/heads/fix/b-1'), '', 'no branch was cut');
});

// ------------------------------------------------------------------ no skip path, no hand fix

test('no skip: the CI skip gate is never asked for a fix build or for a build with a fix PR, and it answers no for both', async () => {
  // the fix PRs' own runs are red as well: a skip rule that says yes to everything would land them, were it asked
  const r2 = scene({ fixRed: () => true });
  const asked2 = [];
  const gate2 = { decide: async (q) => { asked2.push(q.b.id); return { verdict: 'no', rule: '', reasons: [], go: false, record: '' }; }, landed: () => '' };
  const o2 = { ...r2.opts, ciSkip: gate2 };
  await tick(o2); r2.now.add(2);
  assert.deepEqual(asked2, ['b'], 'the first red: the gate is asked, and says no');
  gate2.decide = async (q) => { asked2.push(q.b.id); return { verdict: 'skip', rule: 'docs-only', reasons: ['docs'], go: true, record: 'r' }; };
  for (let i = 0; i < 6; i++) { await tick(o2); r2.now.add(4); }
  assert.ok(!asked2.some((id) => /^fix-/.test(id)), 'a fix build is never put to the CI skip gate');
  assert.equal(byId(r2.store, 'b').fixPrs.length, 1); assert.ok(L.isHeld(byId(r2.store, 'b')), 'the red fix stopped the build: no skip, and no second fix');
  assert.equal(asked2.filter((id) => id === 'b').length, 1, 'nor is its original again');
  assert.equal(byId(r2.store, 'fix-b-1').status, 'archived', 'the red fix was closed, not skipped through');
  assert.ok(!onMain(r2.r, 'fix.txt') && !onMain(r2.r, 'b.txt'), 'nothing red reached main');
  // the gate itself refuses both, whatever its rules say
  const gate = C.makeCiSkip({ s: r2.r.s, evaluate: () => ({ verdict: 'skip', rule: 'docs-only', reasons: ['docs'] }), settings: { enabled: true, rules: {} }, dir: join(r2.r.dir, 'skips') });
  const git = makeGit(r2.r.work);
  const d1 = await gate.decide({ git, b: byId(r2.store, 'fix-b-1'), pr: 2, branch: FP.fixBranchName('b', 1), head: 'a'.repeat(40), ci: 'failure', at: r2.now() });
  const d2 = await gate.decide({ git, b: byId(r2.store, 'b'), pr: 1, branch: 'lander/b', head: 'b'.repeat(40), ci: 'failure', at: r2.now() });
  assert.equal(d1.verdict, 'no'); assert.equal(d1.go, false); assert.match(d1.reasons[0], /A fix build never skips CI/);
  assert.equal(d2.verdict, 'no'); assert.equal(d2.go, false); assert.match(d2.reasons[0], /no CI skip for a build with a fix PR/);
});

test('no hand fix: a commit pushed onto the red build\'s branch starts no CI and lands nothing; only a landed fix moves it on', async () => {
  const x = scene({ finish: false });
  await tick(x.opts); x.now.add(1);
  // someone "fixes" the PR branch by hand: a new head with no CI on it
  sh(x.r.work, 'checkout', '-q', '--detach', 'origin/lander/b'); writeFileSync(join(x.r.work, 'hand.txt'), 'hand fix\n'); sh(x.r.work, 'add', '-A'); sh(x.r.work, 'commit', '-q', '-m', 'hand fix'); sh(x.r.work, 'push', '-q', 'origin', 'HEAD:lander/b'); sh(x.r.work, 'checkout', '-q', '--detach', 'origin/main');
  for (let i = 0; i < 5; i++) { await tick(x.opts); x.now.add(5); }
  const b = byId(x.store, 'b');
  assert.equal(b.status, 'failed'); assert.equal(b.failure.retry, 'fix-pr'); assert.ok(L.waitsOnFix(b));
  assert.deepEqual(kicks(x.gh), [], 'no CI run on the hand-pushed head'); assert.ok(!onMain(x.r, 'hand.txt') && !onMain(x.r, 'b.txt'));
  assert.equal(L.mayRunCi(b, headOf(x.r, 'lander/b')).ok, false);
  assert.match(L.mayRunCi(b, headOf(x.r, 'lander/b')).why, /no re-run without a landed fix \(fix attempt 1 is fix-pending\)/);
});

// ------------------------------------------------------------------ the PR 1042 guard, and the infra re-dispatch

test('the PR 1042 guard holds: mayRunCi refuses every head of a red build until its fix is on main, then allows the merged head only', () => {
  const at = '2026-11-30T12:00:00.000Z'; const H = 'a'.repeat(40); const M = 'b'.repeat(40);
  const red = { id: 'b', status: 'failed', failure: { kind: 'ci-red', retry: 'fix-pr', head: H, infra: false } };
  assert.deepEqual(L.mayRunCi({ id: 'b', status: 'running-ci' }, H), { ok: true, why: '' }, 'a build with no red verdict runs CI once');
  assert.equal(L.mayRunCi(red, H).ok, false); assert.match(L.mayRunCi(red, H).why, /no re-run without a landed fix/);
  const link = (state) => [{ build: 'fix-b-1', pr: 2, branch: 'fix/b-1', attempt: 1, state, at }];
  for (const state of ['fix-pending', 'fix-open', 'ci-red']) assert.equal(L.mayRunCi({ ...red, fixPrs: link(state) }, H).ok, false, state);
  const landedFix = { ...red, fixPrs: link('fix-landed') };
  assert.equal(L.mayRunCi(landedFix, H).ok, false, 'the fix is on main, main is not merged in: still no run');
  assert.match(L.mayRunCi(landedFix, H).why, /main is not merged into the build yet/);
  const onTop = { id: 'b', status: 'running-ci', fixPrs: link('fix-landed'), landing: { onFix: { attempt: 1, pr: 2, head: M, failedHead: H } } };
  assert.equal(L.mayRunCi(onTop, M).ok, true, 'the merged head, once');
  assert.equal(L.mayRunCi(onTop, H).ok, false, 'never the head that was red'); assert.equal(L.mayRunCi(onTop, 'c'.repeat(40)).ok, false, 'nor any other head');
  // an infra error is not a verdict: its record does not close the guard (its one re-dispatch is failure()'s `rerun`)
  assert.equal(L.mayRunCi({ id: 'b', status: 'failed', failure: { kind: 'ci-red', retry: 'rerun', head: H, infra: true } }, H).ok, true);
  assert.equal(L.failure({ id: 'b', status: 'running-ci' }, 'ci-red', { infra: true, reruns: 0, at }).failure.retry, 'rerun');
  assert.equal(L.failure({ id: 'b', status: 'running-ci' }, 'ci-red', { infra: false, reruns: 0, at }).failure.retry, 'fix-pr', 'a real failure is never re-run');
});

test('an infra error with no test output is still re-dispatched once per head, on a build and on a fix build alike; no fix PR is opened for it', async () => {
  const r = repo({ 'claude/b': { 'b.txt': 'b\n' } });
  let infra = true;
  const gh = github(r, () => (infra ? [check('tests', 'cancelled', { id: 7 })] : [check('tests', 'success', { id: 7 })]));
  const now = clock(); const store = memoryStore([one('b', 'claude/b')], { now });
  const fixPr = fixSessionFake(r, store);
  const opts = base(r, gh, store, now, { fixPr });
  await tick(opts);
  let b = byId(store, 'b');
  assert.equal(b.failure.kind, 'ci-red'); assert.equal(b.failure.infra, true); assert.equal(b.failure.retry, 'rerun');
  assert.equal(fixPr.jobs.length, 0); assert.equal(b.fixPrs, undefined, 'no fix PR for a runner that never got to the tests');
  await tick(opts);
  assert.ok(gh.calls.includes('POST /actions/runs/42/rerun-failed-jobs'), 're-dispatched once');
  infra = false; now.add(1);
  await tick(opts);
  assert.equal(byId(store, 'b').status, 'landed'); assert.equal(kicks(gh).length, 1);
});

// ------------------------------------------------------------------ the pieces

test('fix-pr.mjs: open is once per attempt, refuses a fix build, and status / list answer the same record for both ends', () => {
  const r = repo({ 'claude/b': { 'b.txt': 'b\n' } });
  const now = clock(); const store = memoryStore([one('b', 'claude/b', { status: 'failed' })], { now });
  const git = makeGit(r.work); const H = headOf(r, 'claude/b');
  // build-id@1: open never makes an id. Without one it says which words to ask the maker with; with one it files the build
  const need = FP.open({ store, git, s: r.s, build: 'b', head: H, failing: ['tests'], at: now() });
  assert.equal(need.ok, false); assert.equal(need.needsId, true); assert.equal(need.title, 'Fix b 1'); assert.equal(store.list.length, 1, 'nothing was filed');
  const id = makeBuildId({ title: need.title, taken: new Set(store.list.map((x) => x.id)), via: 'cli', by: 'lander' }).id;
  assert.equal(id, 'fix-b-1');
  const o = FP.open({ store, git, s: r.s, build: 'b', id, head: H, failing: ['tests', 'tests', 'lint (timed_out)'], why: 'CI is red', pr: 7, at: now() });
  assert.equal(o.ok, true); assert.equal(o.created, true); assert.equal(o.build, 'fix-b-1'); assert.equal(o.branch, 'fix/b-1'); assert.equal(o.attempt, 1); assert.equal(o.needsLook, false);
  const again = FP.open({ store, git, s: r.s, build: 'b', head: H, failing: ['tests'], at: now() });
  assert.equal(again.ok, true); assert.equal(again.created, false); assert.equal(again.attempt, 1); assert.equal(store.list.length, 2, 'one fix build per attempt');
  assert.equal(FP.open({ store, git, s: r.s, build: 'fix-b-1', head: H }).ok, false, 'a fix build gets no fix of its own');
  assert.equal(FP.open({ store, git, s: r.s, build: 'nope' }).ok, false);
  const dry = FP.open({ store, git, s: r.s, build: 'b', head: H, dry: true });
  assert.equal(dry.dry, true); assert.equal(dry.build, 'fix-b-1'); assert.equal(store.list.length, 2);
  // a fix build that stands for the attempt although its link was never written (a tick died in between) is taken: no second id
  const lost = memoryStore([one('z', 'claude/b', { status: 'failed' }), FP.fixBuildRecord({ id: 'z', title: 'Z' }, { id: 'fix-z-1', n: 1, head: H, failing: ['tests'], at: now() })], { now });
  const taken = FP.open({ store: lost, git, s: r.s, build: 'z', head: H, failing: ['tests'], at: now() });
  assert.equal(taken.ok, true); assert.equal(taken.build, 'fix-z-1'); assert.equal(taken.created, false); assert.equal(lost.list.length, 2); assert.equal(byId(lost, 'z').fixPrs[0].build, 'fix-z-1');
  assert.deepEqual(byId(store, 'fix-b-1').fixFor.failedChecks, ['tests', 'lint (timed_out)']);
  const st = FP.status({ store, build: 'b', slug: 'o/r' });
  assert.equal(st.$axf, 'fix-prs@1'); assert.equal(st.state, 'fix-pending'); assert.equal(st.count, 1); assert.equal(st.fixPrs[0].target, 'row:b/fix-pr:1'); assert.equal(st.label, 'Fix PR · attempt 1 · Fix pending');
  const back = FP.status({ store, build: 'fix-b-1', slug: 'o/r' });
  assert.deepEqual(back.fixFor, { build: 'b', attempt: 1, failedHead: H, failedChecks: ['tests', 'lint (timed_out)'], title: 'Build b', target: 'row:b' });
  assert.deepEqual(back.chain, st.chain, 'the fix build answers with the chain it is part of'); assert.equal(back.original, 'b');
  assert.equal(FP.status({ store, build: 'nope' }), null);
  // the links follow their fix builds
  byId(store, 'fix-b-1').status = 'build-complete';
  let m = FP.sync(store.read(), { at: now() });
  assert.deepEqual(m.map((q) => [q.id, q.changed[0].from, q.changed[0].to]), [['b', 'fix-pending', 'fix-open']]);
  store.write('b', { fixPrs: m[0].fixPrs });
  Object.assign(byId(store, 'fix-b-1'), { status: 'landed', pr: '9', landing: { merged: [9] } });
  m = FP.sync(store.read(), { at: now() });
  assert.deepEqual([m[0].changed[0].to, m[0].changed[0].pr], ['fix-landed', 9]);
  store.write('b', { fixPrs: m[0].fixPrs });
  assert.deepEqual(FP.sync(store.read()), [], 'a landed link never moves again');
  assert.equal(FP.status({ store, build: 'b', slug: 'o/r' }).fixPrs[0].url, 'https://github.com/o/r/pull/9');
  const rows = FP.list({ store });
  assert.deepEqual(rows.map((q) => [q.build, q.state, q.attempts]), [['b', 'fix-landed', 1]]);
  assert.deepEqual(FP.list({ store: memoryStore([one('z', 'claude/z')]) }), []);
});

test('the merge line: a fix build goes ahead of every build that has not started landing, never ahead of the one in flight; a build waiting for its fix goes behind', () => {
  const at = (h) => `2026-11-30T${h}:00:00.000Z`;
  const link = (state) => [{ build: 'fix-b-1', pr: 0, branch: 'fix/b-1', attempt: 1, state, at: at('10') }];
  const b = { id: 'b', status: 'failed', completedAt: at('01'), failure: { kind: 'ci-red', status: 'running-ci', retry: 'fix-pr', head: 'a'.repeat(40) }, fixPrs: link('fix-open'), steps: [] };
  const flying = { id: 'fly', status: 'running-ci', completedAt: at('02'), steps: [] };
  const c = { id: 'c', status: 'build-complete', completedAt: at('03'), steps: [] };
  const fix = { id: 'fix-b-1', status: 'build-complete', completedAt: at('09'), fixFor: { build: 'b', attempt: 1 }, steps: [] };
  assert.deepEqual(L.lineOf([b, c, fix, flying]).map((q) => q.id), ['fly', 'fix-b-1', 'c', 'b']);
  assert.equal(L.pickBuild([b, c, fix]).build.id, 'fix-b-1');
  // its fix on main: the original is next (it had started landing), ahead of the ones that have not
  const ready = { ...b, fixPrs: link('fix-landed') };
  assert.ok(L.fixReady(ready) && !L.waitsOnFix(ready));
  assert.deepEqual(L.lineOf([ready, c]).map((q) => q.id), ['b', 'c']);
  // red again on top of that fix: it has used it up and waits for the next one
  const again = { ...ready, landing: { onFix: { attempt: 1 } } };
  assert.ok(!L.fixReady(again) && L.waitsOnFix(again));
  assert.deepEqual(L.mergeLine([b, c, fix]).get('b').position, 3);
  // a closed fix build is out of the line
  assert.ok(!L.isLanding({ id: 'fix-b-1', status: 'failed', failure: { kind: 'ci-red', status: 'running-ci', retry: 'closed' }, fixFor: { build: 'b', attempt: 1 } }));
  assert.ok(L.endsFixBuild(fix, { retry: 'fix' }) && L.endsFixBuild(fix, { retry: 'hold', kind: 'rules' }) && !L.endsFixBuild(fix, { retry: 'rerun' }) && !L.endsFixBuild(fix, { retry: 'hold', kind: 'hand-merge' }) && !L.endsFixBuild(c, { retry: 'fix' }));
});

test('the fix brief: only the failing checks, on the fix branch off main, no feature work; it carries the original build id, the failed head and the red check output', () => {
  const H = 'abc1234abc1234abc1234abc1234abc1234abc12';
  const t = FS.fixPrBrief({ orig: { id: 'help-coverage', title: 'Help: coverage gate', branch: 'claude/help-coverage' }, fixId: 'fix-help-coverage-2', branch: 'fix/help-coverage-2', n: 2, head: H, failing: ['Framework checks', 'Console tests (timed_out)'], why: 'CI is red on abc1234ab (Framework checks)', log: 'not ok 12 - store keeps the write\n  expected: 2 {{title}}', pr: 1050, worktree: '/root/axf-builds/fix-help-coverage-2',
    links: [{ build: 'fix-help-coverage-1', pr: 1051, branch: 'fix/help-coverage-1', attempt: 1, state: 'ci-red' }] });
  assert.match(t, /^# Fix CI: Help: coverage gate \(fix attempt 2\)/);
  assert.match(t, /Fix build `fix-help-coverage-2` for build `help-coverage` \(PR #1050\)/);
  assert.ok(t.includes(F.FIX_RULE_SAID), 'Brett\'s rule, verbatim');
  assert.match(t, new RegExp(`it was red on \`${H}\``)); assert.match(t, /- Framework checks\n- Console tests \(timed_out\)/);
  assert.match(t, /not ok 12 - store keeps the write/); assert.ok(t.includes('expected: 2 {{title}}'), 'a log line is never filled in as a placeholder');
  assert.match(t, /Branch: `fix\/help-coverage-2`, cut from `main`/); assert.match(t, /Never commit to, push to or check out `claude\/help-coverage`/);
  assert.match(t, /Only the fix\. No feature work, no refactors/); assert.match(t, /Only the failing checks above/);
  assert.match(t, /git push origin HEAD:fix\/help-coverage-2/); assert.match(t, /Never open, merge or close a PR\. Never push to `main`/);
  assert.match(t, /There is no fix by hand and no skip/); assert.match(t, /Never skip, disable, loosen or delete a failing check/);
  assert.match(t, /Attempt 1: `fix-help-coverage-1` \(PR #1051\) on `fix\/help-coverage-1`: its CI run was red; the PR was closed/);
  assert.ok(!/\{\{(?!title\}\})[a-zA-Z]+\}\}/.test(t), 'every placeholder of the template is filled');
  assert.ok(!/HEAD:main/.test(t), 'nothing in the brief sends anything to main');
  // the names: the session is the fix build's id (tmux axf-fix-…), in its own worktree
  // the names: the lander asks the one maker for the id with these words; the branch is named after the id it got
  assert.equal(F.fixBuildTitle('help-coverage', 2), 'Fix help-coverage 2');
  assert.equal(makeBuildId({ title: F.fixBuildTitle('help-coverage', 2), taken: new Set(), via: 'cli', by: 'lander' }).id, 'fix-help-coverage-2', 'the maker turns the words into fix-<build>-<n>');
  assert.ok(makeBuildId({ title: F.fixBuildTitle('x'.repeat(40), 12), taken: new Set(), via: 'cli', by: 'lander' }).id.length <= 40, 'whatever the build, the id fits build-id@1');
  assert.equal(F.fixBranchName('fix-help-coverage-2'), 'fix/help-coverage-2'); assert.equal(F.fixBranchName('some-other-id'), 'fix/some-other-id'); assert.equal(F.fixBranchName(''), '');
  assert.equal(F.fixBranchName('help-coverage', 2), 'fix/help-coverage-2', 'the original and the attempt give the same branch'); assert.equal(FP.fixBranchName, F.fixBranchName, 'the lander exports the one maker');
  assert.match(FS.fixPrWorktree('fix-help-coverage-2', { AXF_PIPELINE_WORKTREES: '/w' }), /^\/w\/fix-help-coverage-2$/);
});

test('the verdict hook: fixed-by-pr only with the fix merged, on the merged head, with every red check green there', () => {
  const H = 'a'.repeat(40); const M = 'b'.repeat(40);
  const b = { id: 'b', steps: [{ id: 's1', status: 'in-pr', prNumber: 1 }] };
  const onFix = { attempt: 1, pr: 2, sha: 'f'.repeat(40), checks: ['tests', 'lint (timed_out)'], head: M, failedHead: H };
  const runs = (t, l) => [check('tests', t, { id: 7 }), check('lint', l, { id: 8 }), check('other', 'failure', { id: 9 })];
  const ok = C.fixedByVerdict({ b, head: M, runs: runs('success', 'success'), onFix });
  assert.equal(ok.ok, true); assert.equal(ok.verdict, 'fixed-by-pr'); assert.match(ok.reason, /fix PR #2 is on main and the checks that were red are green on top of it/);
  assert.equal(C.fixedByVerdict({ b, head: M, runs: runs('success', null), onFix }).verdict, 'hold');
  const red = C.fixedByVerdict({ b, head: M, runs: runs('failure', 'success'), onFix });
  assert.equal(red.ok, false); assert.equal(red.verdict, 'fail'); assert.deepEqual(red.red, ['tests']);
  assert.equal(C.fixedByVerdict({ b, head: H, runs: runs('success', 'success'), onFix }).ok, false, 'never on the head that was red');
  assert.equal(C.fixedByVerdict({ b, head: M, runs: runs('success', 'success'), onFix: { ...onFix, sha: '' } }).ok, false, 'never without a merged fix');
  assert.equal(C.fixedByVerdict({ b, head: 'c'.repeat(40), runs: runs('success', 'success'), onFix }).ok, false, 'only on the head main was merged into');
  assert.equal(C.fixedByVerdict({ b, head: M, runs: [], onFix: undefined }).ok, false);
});

test('a multi-step build (one PR for all its steps) with red CI: one fix PR for the PR, and the whole PR lands on top', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' }, 'claude/b-s2': { 'b.txt': 'b\n' } });
  const gh = github(r, (head) => [check('tests', red.has(head) ? 'failure' : 'success', { id: 7 })]); gh.logs[7] = 'FAIL tests';
  const red = new Set();
  const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1'], ['s2', 'claude/b-s2']])], { now });
  const fixPr = fixSessionFake(r, store);
  const opts = base(r, gh, store, now, { fixPr });
  // the combined head is what CI runs on: red there
  const real = gh; let marked = false;
  const first = Object.assign(async (m, p, body) => { if (!marked && m === 'GET' && /check-runs/.test(p)) { red.add(p.match(/commits\/([0-9a-f]+)/)[1]); marked = true; } return real(m, p, body); }, real);
  await tick({ ...opts, gh: first }); now.add(2);
  const outs = await run(opts, now, () => byId(store, 'b').status === 'landed');
  const b = byId(store, 'b');
  assert.equal(b.status, 'landed', outs.map((o) => o.error || o.waiting).join(' | '));
  assert.equal(fixPr.jobs.length, 1); assert.deepEqual(b.landing.merged, [1]); assert.ok(!b.landing.split, 'the PR stayed whole');
  assert.ok(onMain(r, 'a.txt') && onMain(r, 'b.txt') && onMain(r, 'fix.txt'));
  assert.equal(b.landing.lastMerge.verdict, 'fixed-by-pr');
});

test('the fix chain shows under its original: the lander line, the merge queue rows and the landing-line status CLI', async () => {
  const { lineRows, lineText } = await import('../run.mjs');
  const LL = await import('../../../framework/cli/landing-line.mjs');
  const { readQueue } = await import('../../../apps/console-web/plugins/merge-queue-view/queue.mjs'); // axf-plugin:merge-queue-view
  const at = (h) => `2026-11-30T${h}:00:00.000Z`;
  const builds = [
    { id: 'skins', title: 'Skins', status: 'failed', failedFrom: 'running-ci', completedAt: at('10'), failure: { kind: 'ci-red', status: 'running-ci', retry: 'fix-pr', head: 'a'.repeat(40), pr: 1050 }, steps: [{ id: 's1', status: 'in-pr', prNumber: 1050 }],
      fixPrs: [{ build: 'fix-skins-1', pr: 1051, branch: 'fix/skins-1', attempt: 1, state: 'ci-red', at: at('17') }, { build: 'fix-skins-2', pr: 0, branch: 'fix/skins-2', attempt: 2, state: 'fix-open', at: at('18') }] },
    { id: 'fix-skins-2', title: 'Fix CI: Skins (attempt 2)', status: 'build-complete', completedAt: at('18'), fixFor: { build: 'skins', attempt: 2, failedHead: 'a'.repeat(40), failedChecks: ['tests'] }, steps: [{ id: 's1', status: 'completed', branch: 'fix/skins-2' }] },
    { id: 'other', title: 'Other', status: 'build-complete', completedAt: at('12'), steps: [{ id: 's1', status: 'completed', branch: 'claude/other' }] },
  ];
  const rows = lineRows(builds);
  assert.deepEqual(rows.map((r) => [r.build, r.position, r.fixState || '', r.fixFor?.build || '']), [['fix-skins-2', 1, '', 'skins'], ['other', 2, '', ''], ['skins', 3, 'fix-open', '']]);
  assert.equal(rows[2].waitingFor.buildId, 'fix-skins-2', 'the original waits for its fix PR, not for the build that happens to stand ahead');
  assert.deepEqual(rows[2].fixPrs.map((l) => [l.attempt, l.state]), [[1, 'ci-red'], [2, 'fix-open']]);
  const text = lineText(rows);
  assert.match(text, / 3\. skins · fix-open · waiting for fix-skins-2\n {6}└ fix 1: fix-skins-1 #1051 · fix\/skins-1 · CI red\n {6}└ fix 2: fix-skins-2 · fix\/skins-2 · Fix PR open/);
  assert.match(text, / 1\. fix-skins-2 · waiting-to-merge · fixes skins \(attempt 2\)/);
  const st = LL.lineStatus(builds, at('19'));
  assert.equal(st.$axf, 'landing-line-status@1'); assert.deepEqual(st.line.map((r) => r.build), ['fix-skins-2', 'other', 'skins']);
  assert.equal(st.line[2].fixState, 'fix-open'); assert.equal(st.line[2].fixPrs.length, 2); assert.deepEqual(st.line[0].fixFor, { build: 'skins', attempt: 2 });
  assert.match(LL.statusText(st), / 3\. skins · Fix PR open · 3rd to merge, waiting for fix-skins-2\n {6}└ fix 1: fix-skins-1 #1051 · fix\/skins-1 · CI red/);
  const q = readQueue(builds, at('19'));
  const row = q.rows.find((r) => r.build === 'skins');
  assert.equal(row.fixState, 'fix-open'); assert.deepEqual(row.fixPrs.map((l) => l.build), ['fix-skins-1', 'fix-skins-2']);
  assert.deepEqual(q.rows.find((r) => r.build === 'fix-skins-2').fixFor, { build: 'skins', attempt: 2, failedHead: 'a'.repeat(40), failedChecks: ['tests'] });
  assert.ok(!('fixPrs' in q.rows.find((r) => r.build === 'other')), 'absent on every other build');
});

test('install on landing: the lander\'s installer needs the fix-PR parts in the checkout and reloads its unit; a fix session belongs to its fix build (no allowed list)', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, mkdirSync, readFileSync, cpSync, rmSync, existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { fileURLToPath } = await import('node:url');
  const W = await import('../../expected-state/watchdog-core.mjs');
  const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'lander-install-'));
  mkdirSync(join(dir, 'systemd')); writeFileSync(join(dir, 'store.json'), '{"$axf":"builds@1","rev":1,"builds":[]}');
  const env = { ...process.env, AXF_SYSTEMD_DIR: join(dir, 'systemd'), AXF_LANDER_DIR: join(dir, 'lander'), AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_CREW_SAY: 'off', AXF_LANDER_MAIN_HOLD: 'off', AXF_LANDER_CI_SKIP: 'off', AXF_LANDER_FALLBACK: 'off' };
  const sh1 = (script) => spawnSync('bash', ['-c', `source "${ROOT}framework/deploy/axf-deploy.sh"; ${script}`], { cwd: ROOT, env, encoding: 'utf8' });
  // the dry run: the unit files are written, the calls are printed, nothing on the host changes
  const dry = sh1(`axf_lander_install "${ROOT}" --dry-run`);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /systemctl daemon-reload\nsystemctl enable --now axf-lander\.timer/);
  assert.match(readFileSync(join(dir, 'systemd', 'axf-lander.service'), 'utf8'), /deploy\/lander\/run\.mjs tick/);
  // a checkout without the fix brief is refused: the lander could not start a fix build
  const bare = join(dir, 'bare'); mkdirSync(join(bare, 'deploy', 'lander'), { recursive: true }); mkdirSync(join(bare, 'framework', 'core'), { recursive: true });
  for (const f of ['deploy/lander/run.mjs', 'deploy/lander/fix-pr.mjs', 'deploy/lander/fix-session.mjs', 'framework/core/fix-pr.mjs']) cpSync(join(ROOT, f), join(bare, f));
  const no = sh1(`axf_lander_install "${bare}" --dry-run`);
  assert.equal(no.status, 1); assert.match(no.stderr, /has no deploy\/lander\/fix-brief\.md \(fix-pr@1/);
  assert.ok(existsSync(join(ROOT, 'deploy/lander/fix-brief.md')));
  rmSync(dir, { recursive: true, force: true });
  // expected-state@1 since build-id@1: what may run is read from the builds store. A fix session is named after its fix
  // build, so it belongs to that build's open record; once the fix build landed or was closed it belongs to nothing open
  const fix = FP.fixBuildRecord({ id: 'skins', title: 'Skins' }, { id: 'fix-skins-2', n: 2, head: 'a'.repeat(40), failing: ['tests'] });
  assert.deepEqual(W.ownerOf('axf-fix-skins-2--joey', [fix]), { build: 'fix-skins-2', open: true, why: 'belongs to fix-skins-2 (building)' });
  assert.equal(W.ownerOf('axf-fix-skins-2--joey', [{ ...fix, status: 'landed' }]).open, false);
  assert.equal(W.ownerOf('axf-fix-skins-2--joey', [{ ...fix, status: 'archived' }]).open, false);
  assert.equal(W.ownerOf('axf-fix-skins-3--joey', [fix]).build, '', 'a session no fix build stands for belongs to nobody');
});
