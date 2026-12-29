#!/usr/bin/env node
/**
 * status-table@1 (Pipeline 2.0): the one status-driven builds table's rules (web/status-table-core.mjs).
 *   node apps/console-web/plugins/build-orchestrator/status-table.test.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from './web/status-table-core.mjs';
import * as P2 from '../../../../framework/core/pipeline-status.mjs';

const NOW = Date.parse('2026-11-19T12:00:00Z');
const at = (min) => new Date(NOW - min * 60_000).toISOString();

test('the contract: 15 build statuses, 8 step statuses, merge queue merging-pr through merging-main', () => {
  assert.deepEqual(T.BUILD_STATUSES, ['pending', 'splitting', 'split', 'pulling-main', 'assigning-models', 'ready', 'sending', 'building', 'build-complete', 'merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main', 'landed', 'failed']);
  assert.deepEqual(T.STEP_STATUSES, ['pending', 'pulling-main', 'ready', 'sending', 'building', 'completed', 'in-pr', 'failed']);
  assert.deepEqual(T.MERGE_QUEUE, ['merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main']);
});

test('the UI copy of the contract equals the reference engine (framework/core/pipeline-status.mjs)', () => {
  assert.deepEqual(T.BUILD_STATUSES, [...P2.BUILD_STATUSES]);
  assert.deepEqual(T.STEP_STATUSES, [...P2.STEP_STATUSES]);
  assert.deepEqual(T.MERGE_QUEUE, [...P2.LANDING_GROUP]);
});

test('labels: split shows Pending, failed shows its attempt', () => {
  assert.equal(T.statusLabel('split'), 'Pending');
  assert.equal(T.statusLabel('failed', 3), 'failed, attempt 3');
  assert.equal(T.statusLabel('failed'), 'failed');
  assert.equal(T.buildRow({ id: 'x', status: 'failed', attempt: 2 }).attempt, 2);
  assert.equal(T.buildRow({ id: 'x', status: 'failed', attempts: [{}, {}, {}] }).attempt, 3);
  assert.equal(T.buildRow({ id: 'x', status: 'failed' }).attempt, 1);
});

test('older records read as the contract status they stand for; archived and deleted are off the table', () => {
  assert.equal(T.buildStatus({ status: 'running' }), 'building');
  assert.equal(T.buildStatus({ status: 'built' }), 'build-complete');
  assert.equal(T.buildStatus({ status: 'landing' }), 'merging-pr');
  assert.equal(T.buildStatus({ status: 'fixing' }), 'failed');
  assert.equal(T.buildStatus({ status: 'complete' }), 'landed');
  assert.equal(T.buildStatus({ status: 'archived' }), null);
  assert.equal(T.buildStatus({ status: 'building', deleted: true }), null);
  assert.equal(T.buildStatus({ status: 'running-ci' }), 'running-ci');
});

test('a row: steps done/total, one model/account/slot or mixed, PR number', () => {
  const r = T.buildRow({ id: 'b', title: 'B', status: 'building', pr: 'https://github.com/o/r/pull/412', createdAt: at(90), statusAt: at(5), statusBy: 'pipeline',
    steps: [
      { id: 's1', status: 'completed', model: 'Opus', account: 'a1', slot: '1', at: at(10), by: 'session' },
      { id: 's2', status: 'building', model: 'Fable', account: 'a1', slot: '2' },
      { id: 's3', status: 'ready', model: 'Opus', account: 'a1', slot: '3', skip: false },
      { id: 's4', skip: true },
    ] });
  assert.equal(r.total, 3); assert.equal(r.done, 1);
  assert.equal(r.model, 'mixed'); assert.equal(r.account, 'a1'); assert.equal(r.slot, 'mixed');
  assert.equal(r.prNumber, 412); assert.equal(r.at, at(5)); assert.equal(r.by, 'pipeline');
  assert.equal(r.steps[0].at, at(10)); assert.equal(r.steps[0].by, 'session');
});

test('older steps: done → completed (in-pr once merging), the first open step of a building build is building', () => {
  const r = T.buildRow({ id: 'b', status: 'running', steps: [{ id: 's1', done: true }, { id: 's2' }, { id: 's3' }] });
  assert.deepEqual(r.steps.map((s) => s.status), ['completed', 'building', 'pending']);
  const q = T.buildRow({ id: 'b', status: 'landing', pr: '#9', steps: [{ id: 's1', done: true }] });
  assert.equal(q.steps[0].status, 'in-pr'); assert.equal(q.steps[0].prNumber, 9);
});

test('statusSince: statusAt, else the history entry for the current status, else updatedAt', () => {
  assert.equal(T.statusSince({ status: 'ready', statusAt: at(3) }), at(3));
  assert.equal(T.statusSince({ status: 'ready', statusLog: [{ status: 'pending', at: at(9) }, { status: 'ready', at: at(4), by: 'tick' }], updatedAt: at(1) }), at(4));
  assert.equal(T.statusBy({ status: 'ready', statusLog: [{ status: 'ready', at: at(4), by: 'tick' }] }), 'tick');
  assert.equal(T.statusSince({ status: 'ready', updatedAt: at(1) }), at(1));
});

test('filters: status, merge queue, landed hidden by default, account and model on any step, date, text', () => {
  const rows = T.tableRows({ builds: [
    { id: 'a', status: 'building', updatedAt: at(1), steps: [{ id: 's1', account: 'acc1', model: 'Fable' }] },
    { id: 'b', status: 'running-ci', updatedAt: at(60 * 30), pipeline: { account: 'acc2', model: 'Opus' } },
    { id: 'c', status: 'landed', updatedAt: at(2) },
    { id: 'd', status: 'merging-pr', updatedAt: at(3), title: 'Payments' },
    { id: 'e', status: 'archived', updatedAt: at(1) },
  ] });
  assert.deepEqual(rows.map((r) => r.id), ['a', 'c', 'd', 'b']);
  assert.deepEqual(T.filterRows(rows, {}, NOW).map((r) => r.id), ['a', 'd', 'b']);
  assert.deepEqual(T.filterRows(rows, { landed: true }, NOW).map((r) => r.id), ['a', 'c', 'd', 'b']);
  assert.deepEqual(T.filterRows(rows, { status: 'landed' }, NOW).map((r) => r.id), ['c']);
  assert.deepEqual(T.filterRows(rows, { queue: true }, NOW).map((r) => r.id), ['d', 'b']);
  assert.deepEqual(T.filterRows(rows, { account: 'acc1' }, NOW).map((r) => r.id), ['a']);
  assert.deepEqual(T.filterRows(rows, { model: 'Opus' }, NOW).map((r) => r.id), ['b']);
  assert.deepEqual(T.filterRows(rows, { date: '24h' }, NOW).map((r) => r.id), ['a', 'd']);
  assert.deepEqual(T.filterRows(rows, { text: 'pay' }, NOW).map((r) => r.id), ['d']);
  const o = T.filterOptions(rows);
  assert.deepEqual(o.accounts, ['acc1', 'acc2']); assert.deepEqual(o.models, ['Fable', 'Opus']); assert.equal(o.counts.landed, 1);
});

test('timers: time in status and total, frozen once landed', () => {
  assert.deepEqual(T.timers({ status: 'building', at: at(5), createdAt: at(65) }, NOW), { inStatus: 5 * 60_000, total: 65 * 60_000 });
  assert.deepEqual(T.timers({ status: 'landed', at: at(5), createdAt: at(65) }, NOW), { inStatus: null, total: 60 * 60_000 });
  assert.equal(T.formatElapsed(45_000), '45s');
  assert.equal(T.formatElapsed(12 * 60_000 + 5_000), '12m 05s');
  assert.equal(T.formatElapsed(3 * 3_600_000 + 7 * 60_000), '3h 07m');
  assert.equal(T.formatElapsed(2 * 86_400_000 + 4 * 3_600_000), '2d 4h');
  assert.equal(T.formatElapsed(null), '—');
});

test('fix-pr@1: a row carries its fix PRs (the chain, the newest state, the deep link), a fix build the build it fixes', () => {
  const link = (attempt, state, pr = 0) => ({ build: `fix-skins-${attempt}`, pr, branch: `fix/skins-${attempt}`, attempt, state, at: at(10 - attempt) });
  const orig = { id: 'skins', title: 'Skins', flow: 'pipeline-2', status: 'failed', failedFrom: 'running-ci', pr: 'https://github.com/MossesX/AmberX-AXF/pull/1050', steps: [], fixPrs: [link(1, 'ci-red', 1051), link(2, 'fix-open', 1052)] };
  const fixB = { id: 'fix-skins-2', title: 'Fix CI: Skins (attempt 2)', flow: 'pipeline-2', status: 'running-ci', steps: [], fixFor: { build: 'skins', attempt: 2, failedHead: 'a'.repeat(40), failedChecks: ['tests'] } };
  const plain = { id: 'other', title: 'Other', flow: 'pipeline-2', status: 'building', steps: [] };
  const rows = T.tableRows({ builds: [orig, fixB, plain] });
  const by = (id) => rows.find((r) => r.id === id);
  assert.equal(by('other').fix, null, 'absent on a build without a red CI run');
  const f = by('skins').fix;
  assert.deepEqual(f.chain.map((l) => [l.attempt, l.build, l.pr, l.state, l.label, l.target, l.address]), [
    [1, 'fix-skins-1', 1051, 'ci-red', 'CI red', 'row:skins/fix-pr:1', 'row:skins/step:fix-pr-1'],
    [2, 'fix-skins-2', 1052, 'fix-open', 'Fix PR open', 'row:skins/fix-pr:2', 'row:skins/step:fix-pr-2']]);
  assert.equal(f.chain[1].url, 'https://github.com/MossesX/AmberX-AXF/pull/1052', 'the PR link comes from the repo of any PR among the builds');
  assert.equal(f.chain[1].title, 'Fix CI: Skins (attempt 2)');
  assert.deepEqual([f.state, f.label, f.tone, f.needsLook, f.fixFor], ['fix-open', 'Fix PR open', 'info', false, null]);
  const back = by('fix-skins-2').fix;
  assert.deepEqual(back.fixFor, { build: 'skins', attempt: 2, title: 'Skins', target: 'row:skins', failedChecks: ['tests'] });
  assert.deepEqual(back.chain, []);
  // on top of its landed fix; and the third attempt is said out loud
  const onTop = T.buildRow({ ...orig, status: 'running-ci', fixPrs: [link(1, 'fix-landed', 1051)], landing: { onFix: { attempt: 1, pr: 1051 } } }, []);
  assert.deepEqual([onTop.fix.state, onTop.fix.label], ['landing-on-fix', 'Landing on the fix']);
  assert.equal(T.buildRow({ ...orig, fixPrs: [link(1, 'ci-red'), link(2, 'ci-red'), link(3, 'fix-pending')] }, []).fix.needsLook, true);
  assert.equal(T.ensureViews(rows).find((r) => r.id === 'skins').fix.chain.length, 2, 'rows pass through the screen untouched');
});

