// node --test deploy/lander/stall-check.test.mjs — the lander stall check: pure decisions over plain build records and
// PR states, and the GitHub reader against a fake client. No network, no store, nothing written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_THRESHOLD_MIN, SCHEMA, branchPart, findStalls, partsOf, prsToCheck, readPrStates, reasonOf, run, text, thresholdOf } from './stall-check.mjs';

const NOW = '2026-12-04T10:00:00.000Z';
const ago = (min) => new Date(Date.parse(NOW) - min * 60e3).toISOString();
const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const OTHER = 'ffffffffe5f60718293a4b5c6d7e8f9012345678';

const build = (o = {}) => ({ id: 'one', title: 'One build', flow: 'pipeline-2', status: 'running-ci', statusAt: ago(60), steps: [{ id: 's1', status: 'in-pr', prNumber: 500 }], ...o });
const clean = (pr, min, o = {}) => ({ pr, state: 'open', mergeable: true, mergeableState: 'clean', headSha: HEAD, ci: 'success', ciHead: HEAD, cleanSince: ago(min), ...o });
/** B-3517 on Dec 4: part 1 (PR 1090) merged, part 2 (PR 1092) open, green and clean. */
const split = (o = {}) => build({ id: 'x-gallery-mockup', title: 'X Gallery mockup', status: 'merging-pr', statusAt: ago(238),
  steps: [{ id: 's1', status: 'in-pr', prNumber: 1090 }, { id: 's2', status: 'in-pr', prNumber: 1090 }, { id: 's3', status: 'in-pr', prNumber: 1092 }],
  landing: { merged: [1090], lastMerge: { pr: 1090, sha: 'abc1234', at: ago(238) } }, ...o });

test('a clean PR under the threshold is not a stall', () => {
  const r = findStalls({ builds: [build()], prs: [clean(500, 10)], now: NOW });
  assert.equal(r.ok, true); assert.equal(r.$axf, SCHEMA); assert.equal(r.thresholdMin, 15);
  assert.deepEqual(r.stalls, []); assert.deepEqual(r.unknown, []);
  assert.deepEqual(r.checked, [{ build: 'one', pr: 500, part: 1, parts: 1, verdict: 'clean', minutes: 10 }]);
});

test('exactly at the threshold is not a stall yet; a moment past it is', () => {
  assert.equal(findStalls({ builds: [build()], prs: [clean(500, 15)], now: NOW }).stalls.length, 0);
  assert.equal(findStalls({ builds: [build()], prs: [clean(500, 15.1)], now: NOW }).stalls.length, 1);
});

test('a clean PR over the threshold is a stall: build, PR, minutes, since, reason', () => {
  const r = findStalls({ builds: [build()], prs: [clean(500, 42)], now: NOW });
  assert.equal(r.stalls.length, 1);
  const s = r.stalls[0];
  assert.equal(s.build, 'one'); assert.equal(s.pr, 500); assert.equal(s.minutes, 42);
  assert.equal(s.since, ago(42)); assert.equal(s.head, HEAD); assert.equal(s.status, 'running-ci'); assert.equal(s.title, 'One build');
  assert.match(s.reason, /the build is in running-ci since .*, not merging-main/);
  assert.equal(r.checked[0].verdict, 'stall');
});

test('the threshold is an option, default 15', () => {
  assert.equal(DEFAULT_THRESHOLD_MIN, 15);
  assert.equal(findStalls({ builds: [build()], prs: [clean(500, 42)], now: NOW, thresholdMin: 60 }).stalls.length, 0);
  assert.equal(findStalls({ builds: [build()], prs: [clean(500, 6)], now: NOW, thresholdMin: 5 }).stalls.length, 1);
  for (const bad of [0, -3, 'x', null, undefined, '', NaN]) assert.equal(thresholdOf(bad), 15);
  assert.equal(thresholdOf('30'), 30);
});

test('split build: part 2 of 2 sits clean after part 1 merged (PR 1092)', () => {
  const r = findStalls({ builds: [split()], prs: [clean(1092, 238)], now: NOW });
  assert.equal(r.stalls.length, 1);
  const s = r.stalls[0];
  assert.equal(s.build, 'x-gallery-mockup'); assert.equal(s.pr, 1092); assert.equal(s.part, 2); assert.equal(s.parts, 2); assert.equal(s.minutes, 238);
  assert.match(s.reason, /the build is in merging-pr/);
  assert.match(s.reason, /earlier part merged \(PR #1090\)/);
  // the merged part is never read or reported
  assert.deepEqual(r.checked.map((c) => c.pr), [1092]);
  assert.match(text(r), /STALL {2}x-gallery-mockup {2}PR #1092, part 2 of 2: mergeable and clean for 238 min/);
});

test('split build: part 2 found by its lander branch when the store does not link it', () => {
  const b = split({ steps: [{ id: 's1', status: 'in-pr', prNumber: 1090 }, { id: 's2', status: 'completed' }] });
  const r = findStalls({ builds: [b], prs: [clean(1092, 200, { branch: 'lander/x-gallery-mockup-2' })], now: NOW });
  assert.equal(r.stalls.length, 1);
  assert.equal(r.stalls[0].part, 2); assert.equal(r.stalls[0].parts, 2);
  assert.match(r.stalls[0].reason, /the builds store does not link PR #1092 to a step of the build/);
});

test('split build: part 2 still a stall when the build is already marked landed', () => {
  const r = findStalls({ builds: [split({ status: 'landed' })], prs: [clean(1092, 30)], now: NOW });
  assert.equal(r.stalls.length, 1);
  assert.match(r.stalls[0].reason, /marked landed, so the lander no longer looks at it/);
});

test('a red, running, missing or no-CI PR is not a stall', () => {
  for (const ci of ['failure', 'running', 'missing', 'none']) {
    const r = findStalls({ builds: [build()], prs: [clean(500, 90, { ci, failing: ['Build engine sweep (Node)'] })], now: NOW });
    assert.deepEqual(r.stalls, [], ci); assert.deepEqual(r.unknown, [], ci);
    assert.equal(r.checked[0].verdict, 'not-clean', ci);
    assert.match(r.checked[0].why, new RegExp(`^CI ${ci}`));
  }
});

test('a conflicting, blocked or draft PR is not a stall', () => {
  for (const o of [{ mergeable: false, mergeableState: 'dirty' }, { mergeable: false }, { mergeableState: 'dirty' }, { mergeableState: 'blocked' }, { draft: true }]) {
    const r = findStalls({ builds: [build()], prs: [clean(500, 90, o)], now: NOW });
    assert.deepEqual(r.stalls, [], JSON.stringify(o)); assert.deepEqual(r.unknown, []);
    assert.equal(r.checked[0].verdict, 'not-clean');
  }
});

test('head not pinned: CI green on another head is not clean', () => {
  const r = findStalls({ builds: [build()], prs: [clean(500, 90, { ciHead: OTHER })], now: NOW });
  assert.deepEqual(r.stalls, []);
  assert.equal(r.checked[0].verdict, 'not-clean');
  assert.match(r.checked[0].why, /CI was read on ffffffffe, the head is a1b2c3d4e/);
});

test('unreadable state is reported unknown, never as a stall', () => {
  const cases = [
    [undefined, /no PR state was read/],
    [{ pr: 500, error: 'GitHub 502: bad gateway' }, /could not be read: GitHub 502/],
    [clean(500, 90, { state: '' }), /PR state is missing/],
    [clean(500, 90, { state: 'weird' }), /not one this check knows/],
    [clean(500, 90, { mergeable: null }), /has not said whether the PR is mergeable/],
    [clean(500, 90, { mergeableState: 'unknown' }), /has not said whether the PR is mergeable/],
    [clean(500, 90, { ci: '' }), /CI on the head could not be read/],
    [clean(500, 90, { ci: 'purple' }), /CI state "purple"/],
    [clean(500, 90, { headSha: '' }), /head is missing/],
    [clean(500, 90, { cleanSince: '' }), /no time is on record/],
    [clean(500, 90, { cleanSince: 'not a date' }), /no time is on record/],
    [clean(500, -5), /after `now`/],
  ];
  for (const [state, why] of cases) {
    const r = findStalls({ builds: [build()], prs: state ? [state] : [], now: NOW });
    assert.deepEqual(r.stalls, [], String(why));
    assert.equal(r.unknown.length, 1, String(why));
    assert.equal(r.unknown[0].build, 'one'); assert.equal(r.unknown[0].pr, 500);
    assert.match(r.unknown[0].why, why);
    assert.equal(r.checked[0].verdict, 'unknown');
  }
  const noClock = findStalls({ builds: [build()], prs: [clean(500, 90)], now: 'never' });
  assert.deepEqual(noClock.stalls, []); assert.match(noClock.unknown[0].why, /no valid `now`/);
  assert.match(text(findStalls({ builds: [build()], prs: [], now: NOW })), /UNKNOWN {2}one {2}PR #500: no PR state was read\nno stalled lander PR \(1 PR checked, threshold 15 min, 1 unknown\)/);
});

test('a red PR whose mergeable flag is unread is not-clean, not unknown', () => {
  const r = findStalls({ builds: [build()], prs: [clean(500, 90, { ci: 'failure', mergeable: null })], now: NOW });
  assert.deepEqual(r.stalls, []); assert.deepEqual(r.unknown, []);
});

test('no time from the reader: the lander\'s own green record for the same head is used, another head is not', () => {
  const same = findStalls({ builds: [build({ landing: { green: { head: HEAD, at: ago(50) } } })], prs: [clean(500, 0, { cleanSince: '' })], now: NOW });
  assert.equal(same.stalls.length, 1); assert.equal(same.stalls[0].minutes, 50);
  const other = findStalls({ builds: [build({ landing: { green: { head: OTHER, at: ago(50) } } })], prs: [clean(500, 0, { cleanSince: '' })], now: NOW });
  assert.deepEqual(other.stalls, []); assert.equal(other.unknown.length, 1);
});

test('merged and closed PRs, and PRs the store records as merged or closed, are not stalls', () => {
  const r = findStalls({ builds: [build()], prs: [clean(500, 90, { state: 'closed', merged: true })], now: NOW });
  assert.deepEqual(r.stalls, []); assert.equal(r.checked[0].verdict, 'merged');
  assert.equal(findStalls({ builds: [build()], prs: [clean(500, 90, { state: 'closed' })], now: NOW }).checked[0].verdict, 'closed');
  const recorded = findStalls({ builds: [build({ landing: { merged: [500] } })], prs: [clean(500, 90)], now: NOW });
  assert.deepEqual(recorded.checked, []); assert.deepEqual(recorded.stalls, []);
  assert.deepEqual(findStalls({ builds: [build({ deleted: true })], prs: [clean(500, 90)], now: NOW }).checked, []);
});

test('GitHub-shaped PR states and every container shape read the same', () => {
  const ghShape = { number: 500, state: 'open', mergeable: true, mergeable_state: 'clean', head: { sha: HEAD, ref: 'lander/one' }, ci: 'success', cleanSince: ago(20) };
  for (const prs of [[ghShape], { 500: ghShape }, new Map([[500, ghShape]])]) {
    const r = findStalls({ builds: [build()], prs, now: new Date(NOW) });
    assert.equal(r.stalls.length, 1); assert.equal(r.stalls[0].minutes, 20);
  }
});

test('the reason the lander gives: paused, a stale or failed tick, a failed build, the merge line, another PR in flight', () => {
  const b = build({ status: 'failed', failure: { status: 'merging-main', kind: 'merge', why: 'GitHub refused the merge', retry: 'hold' }, mergeLine: { position: 2, waitingFor: { buildId: 'other', number: 41 } }, landing: { green: { head: OTHER, at: ago(50) } }, notes: [{ text: 'someone else', by: 'brett' }, { text: 'Lander: waiting for CI', by: 'lander' }] });
  const r = findStalls({ builds: [b], prs: [clean(500, 30)], now: NOW, lander: { paused: true, pausedAt: ago(100), pausedBy: 'brett', lastTick: ago(99), error: 'no GitHub token' } });
  const why = r.stalls[0].reason;
  assert.match(why, /the lander is paused since .* by brett/);
  assert.match(why, /the lander last ticked 99 minutes ago/);
  assert.match(why, /last tick failed: no GitHub token/);
  assert.match(why, /failed in merging-main \(merge\): GitHub refused the merge; it is stopped until someone starts it again/);
  assert.match(why, /2nd to merge, waiting for build 41/);
  assert.match(why, /recorded green on head ffffffffe, the PR is on a1b2c3d4e/);
  assert.match(why, /last lander note: Lander: waiting for CI/);
  const two = build({ steps: [{ id: 's1', status: 'in-pr', prNumber: 500 }, { id: 's2', status: 'in-pr', prNumber: 501 }] });
  assert.match(findStalls({ builds: [two], prs: [clean(500, 5), clean(501, 30)], now: NOW }).stalls[0].reason, /working on PR #500 of this build, not this one/);
  assert.equal(reasonOf({}, { pr: 1, part: 1, linked: true }), '', 'nothing on record: an empty reason, said as such');
  assert.match(text({ thresholdMin: 15, stalls: [{ build: 'b', pr: 1, part: 1, parts: 1, minutes: 20, since: ago(20), reason: '' }] }), /No reason on record\./);
});

test('stalls come oldest first', () => {
  const r = findStalls({ builds: [build(), build({ id: 'two', steps: [{ id: 's1', status: 'in-pr', prNumber: 600 }] })], prs: [clean(500, 20), clean(600, 200)], now: NOW });
  assert.deepEqual(r.stalls.map((s) => s.pr), [600, 500]);
});

test('parts and branches: a build id that ends in a number is not another build\'s part 2', () => {
  assert.deepEqual(partsOf(split()), [1090, 1092]);
  assert.deepEqual(partsOf(build({ steps: [], pr: '#77' })), [77]);
  assert.equal(branchPart({ id: 'foo' }, 'lander/foo'), 1);
  assert.equal(branchPart({ id: 'foo' }, 'lander/foo-3'), 3);
  assert.equal(branchPart({ id: 'foo' }, 'lander/foo-bar'), 0);
  assert.equal(branchPart({ id: 'foo' }, 'claude/foo'), 0);
  const rows = prsToCheck([build({ id: 'foo', steps: [] }), build({ id: 'foo-2', steps: [] })], [{ number: 9, head: { ref: 'lander/foo-2' } }, { number: 10, head: { ref: 'feature/x' } }]);
  assert.deepEqual(rows, [{ build: 'foo-2', pr: 9, part: 1, parts: 1, linked: false }]);
});

// ---------------------------------------------------------------- the GitHub reader, against a fake client

const run1 = (name, conclusion, completed_at) => ({ id: 1, name, status: conclusion ? 'completed' : 'in_progress', conclusion, completed_at, app: { slug: 'github-actions' } });
function fakeGh(routes) {
  const calls = [];
  const gh = async (method, path) => {
    calls.push(`${method} ${path}`);
    const hit = Object.entries(routes).find(([k]) => path.startsWith(k));
    if (!hit) { const e = new Error(`GitHub 404: ${path}`); e.status = 404; throw e; }
    if (hit[1] instanceof Error) throw hit[1];
    return hit[1];
  };
  gh.calls = calls;
  return gh;
}

test('readPrStates: open candidates are read (mergeable, CI on the head, clean since the last check); only GETs', async () => {
  const gh = fakeGh({
    '/repos/o/r/pulls?state=open': [{ number: 1092, head: { ref: 'lander/x-gallery-mockup-2' } }, { number: 7, head: { ref: 'feature/unrelated' } }],
    '/repos/o/r/pulls/1092': { number: 1092, state: 'open', merged: false, draft: false, mergeable: true, mergeable_state: 'clean', created_at: ago(300), head: { sha: HEAD, ref: 'lander/x-gallery-mockup-2' } },
    [`/repos/o/r/commits/${HEAD}/check-runs`]: { check_runs: [run1('A', 'success', ago(240)), run1('B', 'success', ago(238))] },
  });
  const { prs, error } = await readPrStates({ gh, slug: 'o/r', builds: [split()], required: ['A', 'B'] });
  assert.equal(error, '');
  assert.deepEqual(prs, [{ pr: 1092, state: 'open', merged: false, draft: false, mergeable: true, mergeableState: 'clean', headSha: HEAD, branch: 'lander/x-gallery-mockup-2', ci: 'success', ciHead: HEAD, failing: [], cleanSince: ago(238) }]);
  assert.ok(gh.calls.every((c) => c.startsWith('GET ')));
  assert.ok(!gh.calls.some((c) => c.includes('/pulls/1090') || c.includes('/pulls/7')), 'merged and unrelated PRs are not read');
  const r = findStalls({ builds: [split()], prs, now: NOW });
  assert.equal(r.stalls.length, 1); assert.equal(r.stalls[0].minutes, 238);
});

test('readPrStates: a required check that has not reported is not green; a linked PR that is no longer open is closed', async () => {
  const gh = fakeGh({
    '/repos/o/r/pulls?state=open': [{ number: 500, head: { ref: 'lander/one' } }],
    '/repos/o/r/pulls/500': { number: 500, state: 'open', mergeable: true, mergeable_state: 'clean', created_at: ago(300), head: { sha: HEAD, ref: 'lander/one' } },
    [`/repos/o/r/commits/${HEAD}/check-runs`]: { check_runs: [run1('A', 'success', ago(240))] },
  });
  const builds = [build(), build({ id: 'gone', steps: [{ id: 's1', status: 'in-pr', prNumber: 600 }] })];
  const { prs } = await readPrStates({ gh, slug: 'o/r', builds, required: ['A', 'B'] });
  assert.equal(prs.find((p) => p.pr === 500).ci, 'missing');
  assert.equal(prs.find((p) => p.pr === 500).cleanSince, undefined);
  assert.deepEqual(prs.find((p) => p.pr === 600), { pr: 600, state: 'closed' });
  const r = findStalls({ builds, prs, now: NOW });
  assert.deepEqual(r.stalls, []); assert.deepEqual(r.unknown, []);
});

test('readPrStates: GitHub failing makes every PR unknown, never a stall', async () => {
  const down = await readPrStates({ gh: fakeGh({ '/repos/o/r/pulls?state=open': new Error('GitHub 502: bad gateway') }), slug: 'o/r', builds: [split()] });
  assert.match(down.error, /open PRs: GitHub 502/);
  const r = findStalls({ builds: [split()], prs: down.prs, now: NOW });
  assert.deepEqual(r.stalls, []); assert.equal(r.unknown.length, 1); assert.equal(r.unknown[0].pr, 1092);
  const half = await readPrStates({ gh: fakeGh({ '/repos/o/r/pulls?state=open': [{ number: 1092, head: { ref: 'lander/x' } }], '/repos/o/r/pulls/1092': new Error('GitHub 500: boom') }), slug: 'o/r', builds: [split()] });
  assert.deepEqual(half.prs, [{ pr: 1092, error: 'GitHub 500: boom' }]);
  assert.equal(findStalls({ builds: [split()], prs: half.prs, now: NOW }).unknown.length, 1);
});

test('run: store + GitHub in, the report out; the store is only read', async () => {
  const gh = fakeGh({
    '/repos/o/r/pulls?state=open': [{ number: 1092, head: { ref: 'lander/x-gallery-mockup-2' } }],
    '/repos/o/r/pulls/1092': { number: 1092, state: 'open', mergeable: true, mergeable_state: 'clean', created_at: ago(300), head: { sha: HEAD, ref: 'lander/x-gallery-mockup-2' } },
    [`/repos/o/r/commits/${HEAD}/check-runs`]: { check_runs: [run1('A', 'success', ago(238))] },
  });
  const store = { read: () => [split()], write() { throw new Error('the stall check must not write'); }, create() { throw new Error('the stall check must not write'); }, close() { throw new Error('the stall check must not write'); } };
  const r = await run({ s: { slug: 'o/r' }, store, gh, cfg: { requiredChecks: ['A'] }, lander: { paused: true }, now: NOW });
  assert.equal(r.stalls.length, 1); assert.equal(r.stalls[0].pr, 1092);
  assert.match(r.stalls[0].reason, /the lander is paused/);
  assert.equal(r.error, undefined);
  assert.doesNotThrow(() => JSON.stringify(r));
});
