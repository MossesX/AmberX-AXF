// node --test deploy/lander/test/lander-core.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../lander-core.mjs';

const at = '2026-11-19T12:00:00.000Z';
const step = (id, extra = {}) => ({ id, status: 'completed', branch: `claude/b-${id}`, ...extra });

test('statuses only move forward; failed retries forward into a landing phase', () => {
  assert.ok(L.canMove('build-complete', 'merging-pr'));
  assert.ok(L.canMove('running-ci', 'running-ci'));
  assert.ok(!L.canMove('running-ci', 'pr-pulling-main'));
  assert.ok(!L.canMove('landed', 'failed'));
  assert.ok(L.canMove('running-ci', 'failed'));
  assert.ok(L.canMove('failed', 'running-ci'));
  assert.ok(!L.canMove('failed', 'building'));
  assert.ok(L.canMove('merging-main', 'merging-pr', { group: true }), 'the next group starts its own run');
  assert.ok(!L.canMove('merging-main', 'merging-pr'));
  assert.ok(L.canMoveStep('completed', 'in-pr'));
  assert.ok(L.canMoveStep('in-pr', 'in-pr'));
  assert.ok(!L.canMoveStep('in-pr', 'completed'));
});

test('build-id@1: a build with no id or a rejected build is never in the merge line', () => {
  const ok = { id: 'ok', status: 'build-complete', completedAt: at };
  const line = L.lineOf([{ status: 'build-complete', completedAt: at }, { id: '', status: 'build-complete' }, { id: 'rej', status: 'rejected', rejection: { reason: 'not-from-plan-studio' }, archivedFrom: 'build-complete' },
    { id: 'still', status: 'build-complete', rejection: { reason: 'repeat' } }, ok]);
  assert.deepEqual(line.map((b) => b.id), ['ok']);
  assert.equal(L.pickBuild([{ id: 'rej', status: 'rejected', rejection: { reason: 'bad-format' } }]).build, null);
});

test('one build at a time: the one in flight first, else the oldest build-complete', () => {
  const builds = [
    { id: 'a', status: 'build-complete', completedAt: '2026-11-19T10:00:00Z' },
    { id: 'b', status: 'failed', failure: { status: 'running-ci' }, completedAt: '2026-11-19T11:00:00Z' },
    { id: 'c', status: 'building' },
    { id: 'd', status: 'landed' },
  ];
  const p = L.pickBuild(builds);
  assert.equal(p.build.id, 'b');
  assert.deepEqual(p.others, ['a']);
  assert.equal(L.pickBuild([builds[0], builds[2]]).build.id, 'a');
  assert.equal(L.pickBuild([builds[2], builds[3]]).build, null);
});

test('a failed build that stepped aside never goes ahead of the build that holds the active place', () => {
  // Dec 6 2026: B-0012 (failed in running-ci, stepped aside, its fix landed) was picked first on every tick, the store
  // refused its move into the place another build held, and that build (green CI, PR open) was never merged
  const aside = (id, at) => ({ id, status: 'failed', statusAt: at, failure: { status: 'running-ci' }, aside: { at, by: 'watchdog', why: 'failed while active' }, completedAt: at });
  const builds = [
    aside('old-aside', '2026-12-06T05:58:00Z'),
    aside('older-aside', '2026-12-06T04:00:00Z'),
    { id: 'holder', status: 'running-ci', statusAt: '2026-12-06T23:15:00Z', completedAt: '2026-12-06T23:00:00Z' },
    { id: 'failed-in-place', status: 'failed', statusAt: '2026-12-06T22:00:00Z', failure: { status: 'running-ci' }, completedAt: '2026-12-06T21:00:00Z' },
    { id: 'ready', status: 'build-complete', completedAt: '2026-12-06T03:00:00Z' },
  ];
  assert.deepEqual(L.lineOf(builds).map((b) => b.id), ['failed-in-place', 'holder', 'older-aside', 'old-aside', 'ready']);
  assert.equal(L.pickBuild([builds[0], builds[2]]).build.id, 'holder', 'the build in the place is worked on first');
  assert.equal(L.pickBuild([builds[0], builds[1]]).build.id, 'older-aside', 'with the place free, the oldest stepped-aside build retries first');
  assert.equal(L.pickBuild([builds[0], builds[4]]).build.id, 'old-aside', 'and still ahead of a build that has not started landing');
  const stale = { ...aside('failed-again', '2026-12-06T05:00:00Z'), statusAt: '2026-12-06T09:00:00Z' };
  assert.equal(L.pickBuild([stale, builds[2]]).build.id, 'failed-again', 'an aside mark older than the failure does not count: that build holds the place');
});

test('a finished build that holds the active place lands before the builds that stepped aside', () => {
  // Dec 8 2026: B-0046 and B-0047 failed, stepped aside and were merged by hand. B-0095 took the place, finished
  // building and waited at build-complete. The lander picked the stepped-aside B-0047 first on every tick, the store
  // refused its move into the place B-0095 held, and B-0095 was never landed: nothing moved for over an hour.
  const P2 = 'pipeline-2';
  const aside = (id, at) => ({ id, flow: P2, status: 'failed', failedFrom: 'running-ci', statusAt: at, failure: { status: 'running-ci' }, aside: { at, by: 'watchdog', why: 'failed while active' }, completedAt: at });
  const holder = { id: 'holder', flow: P2, status: 'build-complete', statusAt: '2026-12-08T16:41:00Z', completedAt: '2026-12-08T16:41:00Z' };
  const builds = [aside('merged-by-hand', '2026-12-08T15:10:00Z'), aside('older-aside', '2026-12-08T14:00:00Z'), holder];
  assert.deepEqual(L.lineOf(builds).map((b) => b.id), ['holder', 'older-aside', 'merged-by-hand']);
  assert.equal(L.pickBuild(builds).build.id, 'holder', 'the build that holds the place is the one worked on');
  // a hand build runs beside the line and never holds the place: it does not jump ahead
  const hand = { ...holder, id: 'by-hand', hand: { at: '2026-12-08T16:00:00Z', by: 'brett' } };
  assert.equal(L.pickBuild([builds[0], hand]).build.id, 'merged-by-hand', 'a hand build at build-complete is not a holder');
  // a build on hold gave the place up: it is not a holder either
  const held = { ...holder, id: 'on-hold', pipeline: { heldAt: '2026-12-08T16:50:00Z', heldBy: 'brett', heldWhy: 'stop' } };
  assert.notEqual(L.pickBuild([builds[0], held]).build?.id, 'on-hold', 'a held build never goes first');
});

test('the merge line: emergency builds first (oldest tag first), ahead of a build already landing', () => {
  const tag = (at) => ({ at, by: 'Brett' });
  const builds = [
    { id: 'landing', status: 'running-ci', completedAt: '2026-11-20T09:00:00Z' },
    { id: 'ready', status: 'build-complete', completedAt: '2026-11-20T09:30:00Z' },
    { id: 'e2', status: 'build-complete', completedAt: '2026-11-20T10:00:00Z', emergency: tag('2026-11-20T09:50:00Z') },
    { id: 'e1', status: 'failed', failure: { status: 'running-ci' }, completedAt: '2026-11-20T10:05:00Z', emergency: tag('2026-11-20T09:40:00Z') },
    { id: 'e-building', status: 'building', emergency: tag('2026-11-20T09:00:00Z') },
    { id: 'untagged', status: 'build-complete', completedAt: '2026-11-20T08:00:00Z', emergency: { by: 'someone' } },
  ];
  const p = L.pickBuild(builds);
  assert.equal(p.build.id, 'e1', 'the oldest emergency tag goes first');
  assert.deepEqual(p.others, ['e2', 'landing', 'untagged', 'ready'], 'then the other emergency build, then the ordinary line as before');
  assert.equal(L.pickBuild(builds.filter((b) => !L.isEmergency(b))).build.id, 'landing', 'without emergency builds: the one in flight, as before');
  assert.deepEqual(L.queueRows(builds).map((r) => r.build).slice(0, 3), ['e1', 'e2', 'e-building'], 'the merge queue view lists emergency builds on top');
  assert.equal(L.queueRows(builds).find((r) => r.build === 'e1').emergency, true);
});

test('size cap: steps grouped in order into as few PRs as fit; a big step alone; split = one each', () => {
  const steps = ['s1', 's2', 's3', 's4'].map((id) => step(id));
  const sizes = { s1: 100, s2: 200, s3: 900, s4: 50 };
  assert.deepEqual(L.groupSteps(steps, sizes, 5000).map((g) => g.map((s) => s.id)), [['s1', 's2', 's3', 's4']]);
  assert.deepEqual(L.groupSteps(steps, sizes, 1000).map((g) => g.map((s) => s.id)), [['s1', 's2'], ['s3', 's4']]);
  assert.deepEqual(L.groupSteps(steps, sizes, 250).map((g) => g.map((s) => s.id)), [['s1'], ['s2'], ['s3'], ['s4']]);
  assert.deepEqual(L.groupSteps(steps, sizes, 5000, { split: true }).length, 4);
});

test('steps on one branch stay in one group and count once', () => {
  const steps = [step('s1', { branch: 'claude/b' }), step('s2', { branch: 'claude/b' }), step('s3')];
  const g = L.groupSteps(steps, { s1: 600, s2: 600, s3: 500 }, 1000, { branchOf: (s) => s.branch });
  assert.deepEqual(g.map((x) => x.map((s) => s.id)), [['s1', 's2'], ['s3']]);
});

test('numstat lines skip tracking files and binaries', () => {
  const text = '10\t2\tsrc/a.js\n-\t-\timg.png\n500\t0\t_claude/builds/store.json\n3\t3\tb.md';
  assert.equal(L.numstatLines(text, (p) => p.startsWith('_claude/builds/')), 18);
});

test('group state comes from the steps: merged, in flight, waiting', () => {
  const b = { id: 'b', landing: { merged: [10], closed: [11] }, steps: [
    step('s1', { status: 'in-pr', prNumber: 10 }), step('s2', { status: 'in-pr', prNumber: 12 }), step('s3', { status: 'in-pr', prNumber: 11 }), step('s4'),
  ] };
  const g = L.groupState(b);
  assert.deepEqual(g.merged.map((s) => s.id), ['s1']);
  assert.deepEqual(g.inFlight, { pr: 12, steps: [b.steps[1]] });
  assert.deepEqual(g.waiting.map((s) => s.id), ['s3', 's4']);
});

test('CI from check runs: github actions only; only success is green; run and job ids of the red ones', () => {
  assert.equal(L.ciOf([]).ci, 'none');
  assert.equal(L.ciOf([{ status: 'in_progress' }]).ci, 'running');
  const red = L.ciOf([{ status: 'completed', conclusion: 'success', name: 'a' }, { id: 9, status: 'completed', conclusion: 'failure', name: 'tests', details_url: 'https://github.com/o/r/actions/runs/77/job/9' }, { app: { slug: 'coderabbit' }, status: 'completed', conclusion: 'failure' }]);
  assert.deepEqual(red, { ci: 'failure', failing: ['tests'], conclusions: ['failure'], runIds: [77], jobIds: [9], missing: [] });
  // L2-06: neutral, an unknown conclusion and a check that completed with none are not green
  for (const conclusion of ['neutral', 'cancelled', 'timed_out', 'stale', 'action_required', 'something-new', null]) {
    const c = L.ciOf([{ status: 'completed', conclusion: 'success', name: 'a' }, { status: 'completed', conclusion, name: 'odd' }]);
    assert.equal(c.ci, 'failure', `${conclusion} is not green`);
  }
  assert.deepEqual(L.ciOf([{ status: 'completed', conclusion: 'neutral', name: 'odd' }]).failing, ['odd (neutral)']);
  assert.equal(L.ciOf([{ status: 'completed', conclusion: 'skipped', name: 'a' }]).ci, 'none', 'a skipped check is not CI');
});

test('CI: every required check must have reported on the head before it is green (L2-06)', () => {
  const ok = (name, more = {}) => ({ status: 'completed', conclusion: 'success', name, ...more });
  const required = ['engine', 'console', 'gradle'];
  const early = L.ciOf([ok('engine')], { required });
  assert.equal(early.ci, 'missing', 'every check present is done, but a second workflow has not posted yet');
  assert.deepEqual(early.missing, ['console', 'gradle']);
  assert.equal(L.ciOf([ok('engine'), ok('console'), ok('gradle')], { required }).ci, 'success');
  assert.equal(L.ciOf([ok('engine'), ok('console'), { status: 'completed', conclusion: 'skipped', name: 'gradle' }], { required }).ci, 'success', 'a required check the CI scope skipped has reported');
  assert.equal(L.ciOf([ok('engine'), ok('console'), { status: 'queued', conclusion: null, name: 'gradle' }], { required }).ci, 'running');
  assert.equal(L.ciOf([ok('engine'), ok('console'), { status: 'completed', conclusion: 'failure', name: 'gradle' }], { required }).ci, 'failure');
  // a re-run replaces the older run of the same name
  const rerun = [{ id: 1, status: 'completed', conclusion: 'failure', name: 'engine', started_at: '2026-11-21T10:00:00Z' }, { id: 2, status: 'completed', conclusion: 'success', name: 'engine', started_at: '2026-11-21T10:30:00Z' }];
  assert.equal(L.ciOf(rerun).ci, 'success');
  assert.equal(L.ciOf([...rerun].reverse()).ci, 'success', 'whatever order GitHub lists them in');
});

test('failure ladder: red CI goes out as its own fix PR off main (no re-run, no fix on the branch, no split, no stop)', () => {
  const b = { id: 'b', status: 'running-ci' };
  const f1 = L.failure(b, 'ci-red', { status: 'running-ci', groupSize: 3, reruns: 0, at });
  assert.equal(f1.attempt, 1); assert.equal(f1.failure.retry, 'fix-pr', 'a real red is never re-run and never fixed on the branch'); assert.equal(f1.failure.notBefore, at, 'the fix goes out at once: no backoff');
  assert.equal(f1.failure.infra, false);
  // red again on top of a landed fix: the next fix PR, at once, whatever the count; the chain never stops
  for (const n of [1, 4, 9]) {
    const f = L.failure({ ...b, landing: { attempt: n } }, 'ci-red', { status: 'running-ci', groupSize: 3, reruns: 1, fixes: 5, tiedStep: 's2', at }).failure;
    assert.equal(f.retry, 'fix-pr', `attempt ${n + 1}`); assert.equal(f.notBefore, at); assert.ok(!f.needsBrett, 'a red CI never stops for Brett: no hand fix');
  }
  // only an infra error with no test output is re-dispatched, once per head
  const inf = L.failure(b, 'ci-red', { groupSize: 1, reruns: 0, infra: true, at }).failure;
  assert.equal(inf.retry, 'rerun'); assert.equal(inf.notBefore, at); assert.equal(inf.infra, true);
  assert.equal(L.failure(b, 'ci-red', { groupSize: 1, reruns: 1, infra: true, at }).failure.retry, 'fix-pr', 'the infra re-dispatch is once per head');
  assert.equal(L.failure(b, 'ci-red', { groupSize: 1, reruns: 0, infra: true, at }, L.normConfig({ flakyReruns: 0 })).failure.retry, 'fix-pr', 'off: no re-dispatch at all');
  assert.equal(L.retryStatus({ retry: 'fix-pr', status: 'running-ci' }), 'pr-pulling-main', 'once the fix is on main, main goes into the build first');
  // the rules gate keeps its fix session on the branch, and its top
  const stop = L.failure(b, 'rules', { groupSize: 3, fixes: 2, at }).failure;
  assert.equal(stop.retry, 'hold', 'fixes used up: stop, the PR stays whole'); assert.equal(stop.needsBrett, true); assert.equal(stop.resume, 'fix');
  assert.equal(L.failure(b, 'clash-steps', { at }).failure.retry, 'split');
  assert.equal(L.failure(b, 'clash-main', { at }).failure.retry, 'fix');
  assert.equal(L.failure(b, 'merge', { at }).failure.retry, 'pull-main');
  assert.equal(L.failure(b, 'nonsense', { status: 'merging-pr', at }).failure.kind, 'infra');
  assert.equal(L.retryStatus({ retry: 'fix', status: 'running-ci' }), 'running-ci');
  assert.equal(L.retryStatus({ retry: 'split' }), 'merging-pr');
  assert.equal(L.retryStatus({ retry: 'pull-main' }), 'pr-pulling-main');
  assert.equal(L.retryStatus({ retry: 'same', status: 'merging-main' }), 'merging-main');
});

test('the one-step rule: a red log is tied to a step only by files no other step changed (L2-08)', () => {
  const files = { s1: ['src/a.mjs', 'shared/x.mjs'], s2: ['src/b.mjs', 'shared/x.mjs'], s3: ['docs/c.md'] };
  assert.equal(L.tiedStep('FAIL src/b.mjs:12 expected 1', files), 's2');
  assert.equal(L.tiedStep('FAIL shared/x.mjs:3', files), '', 'a file two steps changed names neither');
  assert.equal(L.tiedStep('FAIL src/a.mjs and src/b.mjs', files), '', 'two steps named: the PR stays whole');
  assert.equal(L.tiedStep('exit 1', files), ''); assert.equal(L.tiedStep('', files), '');
});

test('the ladder has a top: the lander counts its own attempts and stops at maxAttempts (L2-02, L2-07)', () => {
  assert.equal(L.backoffMinutes(1), 2); assert.equal(L.backoffMinutes(3), 8); assert.equal(L.backoffMinutes(50), 30);
  // L2-07: six failed main pulls by the dispatcher are not the lander's: its first failure is attempt 1
  const first = L.failure({ id: 'b', status: 'running-ci', attempt: 7 }, 'ci-timeout', { at });
  assert.equal(first.attempt, 1); assert.equal(first.failure.retry, 'rerun'); assert.ok(!L.shouldNotify(first.attempt));
  assert.equal(first.failure.notBefore, at, 'no 30-minute backoff on the first landing failure');
  // L2-02: the same failure does not repeat for ever
  const cfg = { maxAttempts: 4 };
  const third = L.failure({ landing: { attempt: 2 } }, 'infra', { status: 'merging-pr', at }, cfg);
  assert.equal(third.attempt, 3); assert.equal(third.failure.retry, 'same');
  assert.ok(L.retryDue({ status: 'failed', failure: third.failure }, '2026-11-19T12:31:00.000Z'));
  assert.ok(!L.retryDue({ status: 'failed', failure: third.failure }, '2026-11-19T12:01:00.000Z'));
  const top = L.failure({ landing: { attempt: 3 } }, 'infra', { status: 'merging-pr', why: 'push refused', at }, cfg);
  assert.equal(top.attempt, 4); assert.equal(top.failure.retry, 'hold'); assert.equal(top.failure.needsBrett, true);
  assert.equal(top.failure.stopped, 'attempt 4 of 4'); assert.equal(top.failure.resume, 'same'); assert.equal(top.failure.notBefore, '');
  const held = { id: 'b', status: 'failed', failure: top.failure, landing: { attempt: 4 } };
  assert.ok(L.isHeld(held)); assert.ok(!L.retryDue(held, '2027-01-01T00:00:00.000Z'), 'a stopped build is never due');
  // fix sessions: maxFixes per PR, then it stops with the failing check
  assert.equal(L.failure({}, 'rules', { fixes: 1, at }).failure.retry, 'fix');
  const noFix = L.failure({}, 'fix-timeout', { fixes: 2, at, of: { kind: 'rules', why: 'home-card fails', failing: ['home-card'] } }).failure;
  assert.equal(noFix.retry, 'hold'); assert.match(noFix.stopped, /2 fix sessions/); assert.deepEqual(noFix.of.failing, ['home-card']);
  assert.ok(L.shouldNotify(3)); assert.ok(!L.shouldNotify(2));
});

test('queue rows show the right counter: the landing run\'s own, the dispatcher\'s while building, an old record\'s as it was (L2-07)', () => {
  const row = (b) => L.queueRows([{ id: 'b', steps: [], ...b }])[0].attempt;
  assert.equal(row({ status: 'failed', attempt: 7, failure: { kind: 'ci-red', status: 'running-ci', attempt: 1 }, landing: { attempt: 1 } }), 1, 'a landing failure never shows the dispatcher\'s 7');
  assert.equal(row({ status: 'running-ci', attempt: 7 }), 0, 'landing, nothing failed yet');
  assert.equal(row({ status: 'failed', attempt: 3, failedFrom: 'building', failure: { kind: 'launch', status: 'building' } }), 3, 'failed while building: the dispatcher\'s count');
  assert.equal(row({ status: 'building', attempt: 2 }), 2);
  assert.equal(row({ status: 'failed', attempt: 2, failure: { kind: 'ci-red', status: 'running-ci', retry: 'split' } }), 2, 'a record from before the lander had its own count');
});

test('a stopped build goes to the back of the line, shows on the systems check, and is released by a re-send', () => {
  const stopped = { id: 'old', status: 'failed', statusAt: '2026-11-21T02:00:00Z', completedAt: '2026-11-20T01:00:00Z', landing: { attempt: 6 }, failure: L.failure({ landing: { attempt: 5 } }, 'rules', { status: 'running-ci', fixes: 2, pr: 867, why: 'build rules fail at the gate (tests)', failing: ['tests'], at }).failure };
  const waiting = { id: 'next', status: 'build-complete', completedAt: '2026-11-21T03:00:00Z' };
  const p = L.pickBuild([stopped, waiting]);
  assert.equal(p.build.id, 'next', 'a build that needs Brett never holds the merge line'); assert.deepEqual(p.others, ['old']);
  assert.equal(L.pickBuild([stopped]).build.id, 'old', 'alone, it is still the one looked at (its PR is read every tick)');
  const [e] = L.escalations([stopped, waiting]);
  assert.equal(e.build, 'old'); assert.equal(e.pr, 867); assert.equal(e.kind, 'red-ci'); assert.equal(e.attempts, 6);
  assert.match(e.why, /^Stopped: /); assert.match(e.log, /Failing: tests/); assert.match(e.log, /run\.mjs retry old/);
  assert.equal(L.queueRows([stopped])[0].needsBrett, true); assert.equal(L.queueRows([stopped])[0].attempt, 6);
  const ch = L.releaseHold(stopped, { at, by: 'Brett' });
  assert.equal(ch.status, 'running-ci', 'a new landing run on the same PR, at the phase the stopped rung belongs to'); assert.equal(ch.failure, null);
  assert.equal(ch.reset, true, 'a reset in the status contract\'s words'); assert.equal(ch.attempt, 1); assert.match(ch.note, /re-sent by Brett after it stopped/);
  assert.equal(ch.landing.attempt, 0); assert.equal(ch.landing.fixes, null);
  assert.ok(L.DEFAULTS.maxAttempts <= 5 && L.normConfig({ maxAttempts: 40 }).maxAttempts === 5, 'never above the status contract\'s attempt ceiling');
  assert.equal(L.releaseHold(waiting), null);
  // a closed PR is given up on a re-send: its steps go into a new PR
  const closed = { id: 'c', status: 'failed', landing: { closed: [3] }, failure: L.failure({}, 'pr-closed', { status: 'running-ci', pr: 9, at }).failure };
  assert.equal(closed.failure.retry, 'hold');
  const re = L.releaseHold(closed, { at });
  assert.equal(re.status, 'merging-pr'); assert.equal(re.failure, null); assert.deepEqual(re.landing.closed, [3, 9]); assert.equal(re.reset, true);
});

test('ciInfra: an infra error with no test output is the only red the lander may re-dispatch', () => {
  const red = (conclusion) => ({ ci: 'failure', conclusions: [conclusion] });
  assert.equal(L.ciInfra(red('failure'), 'FAIL tests: expected 1, got 2'), false, 'test output: real');
  assert.equal(L.ciInfra(red('failure'), ''), false, 'a plain failure with no log is real: a fix session reads it');
  assert.equal(L.ciInfra(red('failure'), 'npm run lint\nexit code 1'), false, 'a red step with no runner error is real');
  assert.equal(L.ciInfra(red('failure'), '##[error]The runner has received a shutdown signal.'), true);
  assert.equal(L.ciInfra(red('failure'), 'fatal: unable to access: Could not resolve host: github.com'), true);
  assert.equal(L.ciInfra(red('failure'), 'not ok 3 - ladder\nECONNRESET'), false, 'a failing test beside a network error: real');
  for (const c of ['cancelled', 'timed_out', 'startup_failure', 'stale']) assert.equal(L.ciInfra(red(c), ''), true, c);
  assert.equal(L.ciInfra({ conclusions: ['cancelled', 'failure'] }, ''), false, 'one real failure among them: real');
  assert.equal(L.ciInfra(red('timed_out'), '✖ 2 tests failed'), false, 'timed out after tests failed: real');
});

test('config: unknown keys dropped, numbers clamped, the cap is a setting', () => {
  const c = L.normConfig({ sizeCapLines: '1200', flakyReruns: 99, bogus: 1, enabled: 'off' });
  assert.equal(c.sizeCapLines, 1200); assert.equal(c.flakyReruns, 1, 'one infra re-dispatch at most'); assert.equal(c.enabled, false); assert.ok(!('bogus' in c));
});

test('merge queue rows: read-only projection of the same builds, live status', () => {
  const rows = L.queueRows([
    { id: 'x', status: 'running-ci', steps: [step('s1', { status: 'in-pr', prNumber: 5 }), step('s2', { status: 'in-pr', prNumber: 5 })] },
    { id: 'y', status: 'building', steps: [step('s1', { status: 'building' })] },
    { id: 'z', status: 'landed', steps: [] },
    { id: 'w', status: 'pending', steps: [] },
  ]);
  assert.deepEqual(rows.map((r) => r.build), ['x', 'y']);
  assert.deepEqual(rows[0].prs, [{ pr: 5, steps: ['s1', 's2'], state: 'open' }]);
});

test('the retired status file is removed by a merge, never taken from main, and never counts as work', async () => {
  const R = await import('../land-rules.mjs');
  const plan = R.planConflicts(['_claude/builds/orchestrator.json', '_claude/builds/profiles/x/orchestrator.json', '_claude/builds/store.json', 'src/app.mjs']);
  assert.deepEqual(plan.retired, ['_claude/builds/orchestrator.json', '_claude/builds/profiles/x/orchestrator.json']);
  assert.deepEqual(plan.tracking, ['_claude/builds/store.json']);
  assert.deepEqual(plan.code, ['src/app.mjs']);
  assert.ok(R.retiredPath('_claude/builds/orchestrator.json') && !R.retiredPath('_claude/builds/store.json'));
  // deleting its 400 000 lines is not a big diff
  assert.equal(L.numstatLines('0\t400000\t_claude/builds/orchestrator.json\n3\t1\tsrc/app.mjs', R.trackingPath), 4);
});

test('an empty merge line picks nothing', () => {
  assert.deepEqual(L.pickBuild([]), { build: null, others: [] });
  assert.deepEqual(L.lineOf([]), []);
});
