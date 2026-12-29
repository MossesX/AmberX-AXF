import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candidates, flaggedSteps, selectOverruns, startedAtOf } from './overrun-check.mjs';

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
