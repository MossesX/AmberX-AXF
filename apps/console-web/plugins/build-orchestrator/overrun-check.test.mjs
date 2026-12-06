import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candidates, flaggedSteps, hostProbe, selectDead, selectOverruns, startedAtOf } from './overrun-check.mjs';

const NOW = Date.parse('2026-11-28T18:00:00Z');
const ago = (min) => new Date(NOW - min * 60e3).toISOString();
const step = (o = {}) => ({ build: 'b1', step: 's1', status: 'building', estimate: '30 min', startedAt: ago(46), logMtime: ago(1), flagged: false, ...o });

test('sized 30, running 46, active log: flagged', () => {
  assert.deepEqual(selectOverruns([step()], NOW), [{ build: 'b1', step: 's1', sizedMinutes: 30, runningMinutes: 46 }]);
});

test('sized 31: not flagged', () => {
  assert.deepEqual(selectOverruns([step({ estimate: '31 min' })], NOW), []);
});

test('stale log: not flagged', () => {
  assert.deepEqual(selectOverruns([step({ logMtime: ago(6) })], NOW), []);
});

test('already flagged: not flagged again', () => {
  assert.deepEqual(selectOverruns([step({ flagged: true })], NOW), []);
});

test('running 45 or less, not building, or no estimate: not flagged', () => {
  assert.deepEqual(selectOverruns([step({ startedAt: ago(45) }), step({ status: 'completed' }), step({ estimate: '' })], NOW), []);
});

test('a build note or overrun field marks the step flagged; the run starts at its last building line', () => {
  const b = {
    id: 'b1',
    notes: [{ text: 'overrun s1: sized 30 min, running 46 min', by: 'overrun-check', at: ago(1) }],
    overrun: { step: 's2', sizedMinutes: 20, runningMinutes: 50, flaggedAt: ago(1) },
    steps: [
      { id: 's1', status: 'building', estimate: '30 min', worktree: '/w', statusLog: [{ status: 'building', at: ago(90) }] },
      { id: 's2', status: 'building', estimate: '20 min', worktree: '/w', statusLog: [{ status: 'building', at: ago(90) }] },
      { id: 's3', status: 'building', estimate: '20 min', worktree: '/w', statusLog: [{ status: 'building', at: ago(90) }, { status: 'failed', at: ago(80) }, { status: 'building', at: ago(50) }] },
    ],
  };
  assert.deepEqual([...flaggedSteps(b)].sort(), ['s1', 's2']);
  assert.equal(startedAtOf(b.steps[2]), ago(50));
  const c = candidates([b], { mtime: () => NOW - 60e3 });
  assert.deepEqual(selectOverruns(c, NOW).map((h) => h.step), ['s3']);
});

test('dead step inside its estimate: no session past the grace is dead, and is no overrun', () => {
  // sized 30, building 10 min, log quiet for 8: the overrun rule has nothing to say, the liveness rule does
  const s = step({ startedAt: ago(10), logMtime: ago(8), live: false, session: 'axf-b1--s1' });
  assert.deepEqual(selectOverruns([s], NOW), []);
  assert.deepEqual(selectDead([s], NOW), [{ build: 'b1', step: 's1', sizedMinutes: 30, runningMinutes: 10, deadMinutes: 8, session: 'axf-b1--s1' }]);
});

test('dead whatever the estimate: unsized, sized over 30, already flagged', () => {
  const rows = [step({ step: 'a', estimate: '', live: false }), step({ step: 'b', estimate: '4 h', live: false }), step({ step: 'c', flagged: true, live: false })].map((s) => ({ ...s, logMtime: ago(20) }));
  assert.deepEqual(selectDead(rows, NOW).map((d) => [d.step, d.sizedMinutes, d.deadMinutes]), [['a', null, 20], ['b', 240, 20], ['c', 30, 20]]);
});

test('not dead: alive, not judged, inside the grace, or not building', () => {
  const quiet = { logMtime: ago(20) };
  assert.deepEqual(selectDead([
    step({ ...quiet, live: true }), step({ ...quiet, live: null }), step(quiet),
    step({ startedAt: ago(2), logMtime: NaN, live: false }), step({ logMtime: ago(3), live: false }),
    step({ ...quiet, status: 'failed', live: false }),
  ], NOW), []);
  assert.equal(selectDead([step({ logMtime: ago(3), live: false })], NOW, { grace: 2 }).length, 1);
  // the grace runs from the last sign of life: a step that never wrote a log is dead from its start
  assert.deepEqual(selectDead([step({ startedAt: ago(9), logMtime: NaN, live: false })], NOW).map((d) => d.deadMinutes), [9]);
});

test('the probe: a session, a claude process or a queued launch is life; none is dead; no tmux to ask is unknown', async () => {
  const b = { id: 'b-0003', steps: [
    { id: 's8', status: 'building', estimate: '2 h', worktree: '/w', tmux: 'axf-b-0003--s8-162000', statusLog: [{ status: 'building', at: ago(60) }] },
    { id: 's9', status: 'building', estimate: '30 min', worktree: '/w', tmux: 'hl-abc', slot: 'hl-abc', statusLog: [{ status: 'building', at: ago(60) }] },
  ] };
  const rows = async (facts) => candidates([b], { mtime: () => NOW - 30 * 60e3, probe: await hostProbe({ env: {}, facts: { sessions: new Set(), pids: () => [], slots: { queue: [] }, ...facts } }) });
  const dead = async (facts) => selectDead(await rows(facts), NOW).map((d) => d.step);
  // B-0003 s8 as it stood on Dec 4: session gone, 60 min into a 2 h estimate
  assert.deepEqual(await dead({}), ['s8', 's9']);
  assert.deepEqual(selectOverruns(await rows({}), NOW), []);
  assert.deepEqual(await dead({ sessions: new Set(['axf-b-0003--s8-162000']) }), ['s9']);
  assert.deepEqual(await dead({ sessions: new Set(['axf-b-0003--s9']) }), ['s8']);
  assert.deepEqual(await dead({ sessions: new Set(['axf-b-0003--s80', 'axf-other--s8']) }), ['s8', 's9']);
  assert.deepEqual(await dead({ pids: (_b, s) => (s.id === 's8' ? [4242] : []) }), ['s9']);
  assert.deepEqual(await dead({ slots: { queue: [{ id: 'hl-abc', state: 'waiting' }] } }), ['s8']);
  assert.deepEqual(await dead({ slots: { queue: [{ id: 'hl-x', state: 'waiting', build: 'b-0003', step: 's8' }] } }), ['s9']);
  assert.deepEqual(await dead({ sessions: null }), []);
  assert.deepEqual(await dead({ pids: () => null }), []);
  assert.deepEqual(await dead({ slots: null }), []);
});
