#!/usr/bin/env node
/** Dead-holder rule: a failed or empty build cannot hold the active place past the limit. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkDeadHolder, DEFAULT_DEAD_HOLDER_MINUTES } from './dead-holder.mjs';

const since = '2026-12-04T21:00:00Z';
const after = (min) => new Date(Date.parse(since) + min * 60000).toISOString();

test('B-0007: failed at Running CI with an empty diff (PR 1099 already landed) is closed as landed', () => {
  const build = { id: 'watchdog-fix-unknown-started-axf-13', status: 'failed', failedAt: 'Running CI', landedIn: 1099 };
  const r = checkDeadHolder({ build, activeSince: since, diffFilesAgainstMain: 0, now: after(24 * 60), settings: {} });
  assert.equal(r.action, 'close-landed');
  assert.equal(r.afterMinutes, DEFAULT_DEAD_HOLDER_MINUTES);
  assert.match(r.reason, /already landed/);
  // Inside the window it still waits.
  const early = checkDeadHolder({ build, activeSince: since, diffFilesAgainstMain: 0, now: after(2), settings: {} });
  assert.equal(early.action, 'none');
});

test('plain failed build with a real diff steps aside after the limit', () => {
  const build = { id: 'b-failed', status: 'failed' };
  assert.equal(checkDeadHolder({ build, activeSince: since, diffFilesAgainstMain: 7, now: after(4), settings: {} }).action, 'none');
  const r = checkDeadHolder({ build, activeSince: since, diffFilesAgainstMain: 7, now: after(5), settings: {} });
  assert.equal(r.action, 'step-aside');
  // Custom limit is honoured.
  const custom = checkDeadHolder({ build, activeSince: since, diffFilesAgainstMain: 7, now: after(6), settings: { deadHolderMinutes: 10 } });
  assert.equal(custom.action, 'none');
  assert.equal(custom.afterMinutes, 10);
});

test('healthy active build keeps the place however long it runs', () => {
  const build = { id: 'b-ok', status: 'running' };
  const r = checkDeadHolder({ build, activeSince: since, diffFilesAgainstMain: 12, now: after(600), settings: { deadHolderMinutes: 5 } });
  assert.equal(r.action, 'none');
  assert.match(r.reason, /healthy/);
});

test('unreadable input answers none with a reason', () => {
  const cases = [
    {},
    { build: null, activeSince: since, diffFilesAgainstMain: 0, now: after(60) },
    { build: { status: 'failed' }, activeSince: since, diffFilesAgainstMain: 0, now: after(60) },
    { build: { id: 'x', status: 'failed' }, activeSince: 'not a date', diffFilesAgainstMain: 0, now: after(60) },
    { build: { id: 'x', status: 'failed' }, activeSince: since, diffFilesAgainstMain: 0, now: undefined },
    { build: { id: 'x', status: 'failed' }, activeSince: after(60), diffFilesAgainstMain: 0, now: since },
    { build: { id: 'x', status: 'running' }, activeSince: since, diffFilesAgainstMain: null, now: after(60) },
    { build: { id: 'x' }, activeSince: since, diffFilesAgainstMain: 3, now: after(60) },
  ];
  for (const input of cases) {
    const r = checkDeadHolder(input);
    assert.equal(r.action, 'none', JSON.stringify(input));
    assert.ok(typeof r.reason === 'string' && r.reason.length > 0);
  }
  // Bad setting falls back to the default.
  assert.equal(checkDeadHolder({ settings: { deadHolderMinutes: 'abc' } }).afterMinutes, DEFAULT_DEAD_HOLDER_MINUTES);
});
