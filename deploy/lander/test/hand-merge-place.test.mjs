// node --test deploy/lander/test/hand-merge-place.test.mjs — a PR merged by hand is recorded, and its build landed,
// while another build holds the one active place. Real git (a bare origin), a fake GitHub, an in-memory builds store
// that refuses a move into the active place the way the real store does. No network, no model, no console.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repo, github, clock, onMain, base, one, byId } from './helpers.mjs';

const { tick } = await import('../run.mjs');
const { memoryStore } = await import('../store.mjs');
const P = await import('../../../framework/core/pipeline-status.mjs');

const FLOW = 'pipeline-2';
const clone = (x) => JSON.parse(JSON.stringify(x));

/**
 * The in-memory store with the real store's one-active-build rule on top (pipeline-status.mjs): a build that does not
 * hold the active place is refused a move into an active status while another build holds it. `refused` lists them.
 */
function oneActiveStore(builds, opts) {
  const inner = memoryStore(builds, opts);
  const refused = [];
  const holds = (b) => P.holdsPlace(b) && !P.besideLine(b);
  return {
    get list() { return inner.list; },
    refused,
    read: () => inner.read(),
    close: (...a) => inner.close(...a),
    write(id, ch) {
      const cur = inner.list.find((b) => b.id === id);
      const holder = cur && inner.list.find((x) => x.id !== id && !x.deleted && holds(x));
      if (cur && ch.status && P.ACTIVE.includes(ch.status) && !holds(cur) && !P.besideLine(cur) && holder) {
        const why = `${holder.id} holds the active place: one active build at a time, so this one stays where it is`;
        refused.push({ id, to: ch.status, why });
        return { ok: false, why, build: clone(cur), refused: [why] };
      }
      return inner.write(id, ch);
    },
  };
}

test('a PR merged by hand is recorded and its build landed while another build holds the active place', async () => {
  // Dec 8 2026: B-0046 and B-0047 failed in CI, stepped aside and were merged by hand. B-0095 took the place. On every
  // tick the lander asked the store to move them to merging-pr, the store refused (B-0095 held the place), and both
  // read failed for hours while their code was on main.
  const r = repo({ 'claude/a-s1': { 'src/a.mjs': 'a\n' }, 'claude/h-s1': { 'src/h.mjs': 'h\n' } });
  let ci = 'running';
  const gh = github(r, () => ci);
  const now = clock();
  const store = oneActiveStore([one('a', 'claude/a-s1', { flow: FLOW })], { now });
  await tick(base(r, gh, store, now)); // PR 1 is open for build a, CI runs
  const a0 = byId(store, 'a');
  assert.equal(a0.status, 'running-ci', 'build a waits for CI on its PR');
  // build a fails in CI and steps aside; build h takes the active place and finishes building
  now.add(5);
  const at = now();
  Object.assign(a0, { status: 'failed', failedFrom: 'running-ci', statusAt: at, failure: { status: 'running-ci', kind: 'ci', why: 'CI is red', at }, aside: { at, by: 'watchdog', why: 'failed while active' } });
  store.list.push(one('h', 'claude/h-s1', { flow: FLOW, completedAt: at }));
  assert.ok(!P.holdsPlace(byId(store, 'a')) && P.holdsPlace(byId(store, 'h')), 'h holds the place, a does not');
  // a person fixes build a's PR and merges it by hand; CI is green on the merge
  gh.mergeByHand(1); ci = 'success';
  now.add(5);
  const out = await tick(base(r, gh, store, now));
  assert.equal(out.error ?? '', '', 'the tick ends without a store error');
  assert.deepEqual(store.refused, [], 'the lander never asked for the place another build holds');
  const a = byId(store, 'a');
  assert.deepEqual(a.landing.merged, [1], 'the hand merge is on the record');
  assert.equal(a.landing.lastMerge.byHand, true);
  assert.equal(a.status, 'landed', 'and build a is landed, not left at failed');
  assert.ok(onMain(r, 'src/a.mjs'));
  assert.notEqual(byId(store, 'h').status, 'failed', 'the build that holds the place is not disturbed');
});

test('with the place free, a PR merged by hand still takes the usual road (merging-pr, then landed)', async () => {
  const r = repo({ 'claude/a-s1': { 'src/a.mjs': 'a\n' } });
  let ci = 'running';
  const gh = github(r, () => ci);
  const now = clock();
  const store = oneActiveStore([one('a', 'claude/a-s1', { flow: FLOW })], { now });
  await tick(base(r, gh, store, now));
  gh.mergeByHand(1); ci = 'success';
  now.add(5);
  await tick(base(r, gh, store, now));
  const a = byId(store, 'a');
  assert.equal(a.status, 'landed');
  assert.ok((a.statusLog || []).some((x) => x.status === 'merging-pr'), 'it went through merging-pr as before');
  assert.deepEqual(store.refused, []);
});
