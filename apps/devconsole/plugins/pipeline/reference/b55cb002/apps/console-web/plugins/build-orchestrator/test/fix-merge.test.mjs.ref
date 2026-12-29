#!/usr/bin/env node
// fix-merge-failed over the CLI and in the dispatcher (Brett, Dec 2 2026: merge the original right after its fix lands,
// smoke test, revert on break): every list and get says the status with `fixMergeFailure`, `orchestrator.mjs fix-merge
// <id>` reads the record with its fix build, the list takes --status, and the dispatcher skips such a build until its
// fix build is complete, then puts it back in the Queue.
//   node apps/console-web/plugins/build-orchestrator/test/fix-merge.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

let n = 0; const t = async (name, fn) => { try { await fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };
const HERE = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'axf-fix-merge-'));
Object.assign(process.env, { AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILD_HOOKS: 'off', AXF_BUILDS_LIVE: '0', AXF_SHIPPED: 'off', AXF_DATA_DIR: 'off', AXF_BUILD_PROFILE: 'all',
  AXF_PIPELINE_DIR: join(tmp, 'pipeline'), AXF_PIPELINE_CONSOLE: 'off', AXF_CREW_SAY: 'off' });
const store = await import('../../../../../framework/cli/builds-store.mjs');
const core = await import('../../../../../framework/plan/builds-store-core.mjs');
const orch = await import('../orchestrator.mjs');
const pipe = await import('../pipeline.mjs');
const { table } = await import('../status-table.mjs');

const MERGE = 'a'.repeat(40); const REVERT = 'b'.repeat(40); const AT = '2026-12-02T05:10:00.000Z';
const done = (id) => ({ id, text: `step ${id}`, model: 'Opus', estimate: '5 min', done: true, doneAt: '2026-12-02T04:00:00.000Z' });
const open = (id) => ({ id, text: `step ${id}`, model: 'Fable', estimate: '5 min' });
const rec = (fixBuild, failed = ['lander tests', 'console health']) => ({ at: AT, mergeSha: MERGE, revertSha: REVERT, failed, fixBuild });
const build = (id, extra) => core.normBuild({ id, title: id.toUpperCase(), profiles: ['all'], status: 'pending', steps: [done('s1')], ...extra });
const seeded = store.withStore((s) => {
  s.builds.push(
    build('orig', { status: 'fix-merge-failed', branch: 'claude/orig', pr: '1064', fixMergeFailure: rec('fix-orig') }),
    build('fix-orig', { status: 'running', steps: [open('s1')] }),
    build('orig-p2', { status: 'fix-merge-failed', flow: 'pipeline-2', branch: 'claude/orig-p2', fixMergeFailure: rec('fix-orig-p2', ['pipeline tests']) }),
    build('fix-orig-p2', { status: 'running', steps: [open('s1')] }),
    build('no-fix-yet', { status: 'fix-merge-failed', fixMergeFailure: rec('') }),
    build('other', { steps: [open('s1')] }),
  );
  return s;
}, { by: 'test', action: 'seed' });
assert.deepEqual(seeded.refused, [], 'the seed is taken as it is');
const get = (id) => store.loadStore().builds.find((b) => b.id === id);
const land = (id) => store.withStore((s) => { const b = s.builds.find((x) => x.id === id); b.status = 'landed'; b.mergedAt = '2026-12-02T06:00:00.000Z'; b.pr = b.pr || '1070'; b.landed = { pr: 1070, mergedAt: b.mergedAt, sha: 'c'.repeat(40), ci: 'success', ciAt: b.mergedAt }; for (const st of b.steps) { st.done = true; st.doneAt = b.mergedAt; } return s; }, { by: 'test', action: 'land-fix' });
const cli = (file, ...args) => { const r = spawnSync(process.execPath, [join(HERE, '..', file), ...args], { encoding: 'utf8', env: process.env }); const line = r.stdout.trim().split('\n').at(-1) || ''; return { code: r.status, out: r.stdout, err: r.stderr, json: args.includes('--json') && line.startsWith('{') ? JSON.parse(line) : null }; };

await t('fixMergeOf: the record, the fix build and where the build goes next', () => {
  const r = orch.fixMergeOf('orig');
  assert.equal(r.ok, true); assert.equal(r.status, 'fix-merge-failed'); assert.equal(r.failed, true); assert.equal(r.label, 'Fix merge failed');
  assert.deepEqual(r.fixMergeFailure, rec('fix-orig')); assert.deepEqual(r.failedChecks, ['lander tests', 'console health']);
  assert.equal(r.mergeSha, MERGE); assert.equal(r.revertSha, REVERT); assert.equal(r.at, AT);
  assert.deepEqual(r.fixBuild, { id: 'fix-orig', title: 'FIX-ORIG', status: 'running', pr: '', branch: '', landed: false });
  assert.equal(r.waitsFor, 'fix-build'); assert.equal(r.returnsTo, 'queued'); assert.equal(r.target, 'row:orig');
  assert.match(r.line, /lander tests, console health/); assert.match(r.line, /reverted by bbbbbbbbb/); assert.match(r.line, /fix-orig is running/);
  assert.equal(orch.fixMergeOf('orig-p2').returnsTo, 'build-complete', 'a Pipeline 2.0 build goes back to build-complete');
  assert.equal(orch.fixMergeOf('no-fix-yet').fixBuild, null); assert.match(orch.fixMergeOf('no-fix-yet').line, /No fix build is filed yet/);
});
await t('fixMergeOf: the fix build answers with the build it fixes; a build with no record says so; an unknown one is null', () => {
  const r = orch.fixMergeOf('fix-orig');
  assert.equal(r.build, 'orig'); assert.equal(r.asked, 'fix-orig'); assert.equal(r.fixes, 'orig');
  const none = orch.fixMergeOf('other');
  assert.equal(none.failed, false); assert.equal(none.fixMergeFailure, null); assert.equal(none.waitsFor, ''); assert.match(none.line, /no failed fix merge/);
  assert.equal(orch.fixMergeOf('no-such-build'), null);
});
await t('CLI: fix-merge <id>, fix-merge (all), an unknown build', () => {
  const one = cli('orchestrator.mjs', 'fix-merge', 'orig', '--json');
  assert.equal(one.code, 0); assert.deepEqual(one.json, JSON.parse(JSON.stringify(orch.fixMergeOf('orig'))), 'the CLI prints the same record');
  assert.match(cli('orchestrator.mjs', 'fix-merge', 'orig').out, /^orig: the smoke test on main failed right after its merge \(lander tests, console health\)/);
  const all = cli('orchestrator.mjs', 'fix-merge', '--json').json;
  assert.equal(all.status, 'fix-merge-failed'); assert.equal(all.count, 3); assert.deepEqual(all.builds.map((x) => x.build).sort(), ['no-fix-yet', 'orig', 'orig-p2']);
  const bad = cli('orchestrator.mjs', 'fix-merge', 'no-such-build', '--json');
  assert.equal(bad.code, 1); assert.equal(bad.json.ok, false); assert.match(bad.json.error, /no build "no-such-build"/);
});
await t('every list and get: the status is fix-merge-failed and the row carries fixMergeFailure', () => {
  const state = cli('orchestrator.mjs', 'state', '--json').json.state;
  const o = state.builds.find((b) => b.id === 'orig');
  assert.equal(o.status, 'fix-merge-failed', 'orchestrator state: never read as Pending'); assert.deepEqual(o.fixMergeFailure, rec('fix-orig'));
  assert.equal(state.builds.find((b) => b.id === 'other').fixMergeFailure, undefined);
  assert.match(cli('orchestrator.mjs').out, /orig +\S+ +Fix merge failed .*reverted bbbbbbbbb · failed: lander tests, console health · fix build fix-orig/);
  const rows = table({}).rows; const row = rows.find((r) => r.id === 'orig');
  assert.equal(row.status, 'fix-merge-failed', 'status table'); assert.deepEqual(row.fixMergeFailure, rec('fix-orig'));
  assert.equal(rows.find((r) => r.id === 'orig-p2').status, 'fix-merge-failed');
  assert.equal(table({ queue: true }).rows.some((r) => r.status === 'fix-merge-failed'), false, 'never a merge-queue row');
  const st = pipe.status();
  const err = st.tabs.errors.find((r) => r.id === 'orig');
  assert.equal(err.status, 'fix-merge-failed', 'pipeline status: the Errors tab'); assert.deepEqual(err.fixMergeFailure, rec('fix-orig'));
  for (const list of Object.values(st.table)) assert.equal(list.some((r) => r.status === 'fix-merge-failed'), false, 'in no Pending / Queue / Building table');
  assert.equal(st.tabs.pending.find((r) => r.id === 'other').fixMergeFailure, null);
  const show = cli('pipeline.mjs', 'show', 'orig', '--json').json.build;
  assert.equal(show.status, 'fix-merge-failed'); assert.deepEqual(show.fixMergeFailure, rec('fix-orig'));
});
await t('the status filter: list --status fix-merge-failed', () => {
  const r = cli('orchestrator.mjs', 'list', '--status', 'fix-merge-failed', '--json').json;
  assert.deepEqual(r.state.builds.map((b) => b.id).sort(), ['no-fix-yet', 'orig', 'orig-p2']);
  assert.deepEqual(cli('orchestrator.mjs', 'list', '--status', 'pending,fix-merge-failed', '--json').json.state.builds.map((b) => b.id).sort(), ['no-fix-yet', 'orig', 'orig-p2', 'other']);
  assert.equal(cli('orchestrator.mjs', 'list', '--status').code, 1, '--status needs a value');
});
await t('next: a fix-merge-failed build is never what to do next', () => {
  assert.notEqual(cli('orchestrator.mjs', 'next', '--json').json.id, 'orig');
});
await t('act: a note keeps the status; a move the store refuses is an error, nothing is changed', () => {
  orch.act({ action: 'note', id: 'orig', text: 'looked at it' }, 'test');
  assert.equal(get('orig').status, 'fix-merge-failed'); assert.equal(get('orig').notes.at(-1).text, 'looked at it');
  assert.throws(() => orch.act({ action: 'status', id: 'orig', status: 'queued' }, 'test'), /refused, nothing was changed: .*fix-orig has not landed/);
  assert.equal(get('orig').status, 'fix-merge-failed');
});
await t('dispatcher: skipped while the fix build is not complete', () => {
  const r = pipe.fixMergeRound();
  assert.deepEqual(r.returned, []);
  assert.deepEqual(r.waits.map((w) => w.id).sort(), ['no-fix-yet', 'orig', 'orig-p2']);
  assert.match(r.waits.find((w) => w.id === 'orig').why, /fix-merge-failed: waits for fix build fix-orig \(running\)/);
  assert.match(r.waits.find((w) => w.id === 'no-fix-yet').why, /no fix build is filed yet/);
  assert.equal(pipe.runnable(store.loadStore()).some((b) => b.status === 'fix-merge-failed'), false, 'never a build the dispatcher may run');
  for (const id of ['orig', 'orig-p2', 'no-fix-yet']) assert.equal(get(id).status, 'fix-merge-failed', id);
});
await t('dispatcher: the fix build landed, the tick puts the build back in the Queue; the record stays', () => {
  land('fix-orig'); land('fix-orig-p2');
  assert.equal(orch.fixMergeOf('orig').fixBuild.landed, true); assert.equal(orch.fixMergeOf('orig').waitsFor, '');
  const tick = pipe.tick(); const r = tick.fixMerge;
  assert.deepEqual(r.returned, [{ id: 'orig', status: 'queued', fixBuild: 'fix-orig' }]);
  const b = get('orig');
  assert.ok(b.notes.some((x) => /Fix build fix-orig landed: back in the Queue after its merge was reverted on main \(bbbbbbbbb\)/.test(x.text)));
  // every step of it is done, so the same tick takes it on from the Queue to the lander (landFinishedQueued, handLandingToLander)
  assert.equal(b.status, 'build-complete'); assert.equal(b.flow, 'pipeline-2');
  assert.deepEqual(b.fixMergeFailure, rec('fix-orig'), 'the record stays as history');
  const after = orch.fixMergeOf('orig');
  assert.equal(after.failed, false); assert.equal(after.label, ''); assert.match(after.line, /The build has moved on \(build-complete\)/);
  assert.deepEqual(cli('orchestrator.mjs', 'state', '--json').json.state.builds.find((x) => x.id === 'orig').fixMergeFailure, rec('fix-orig'), 'still on the list row');
  // a Pipeline 2.0 build is the lander's to put back (it starts the new landing run in the same write)
  assert.equal(get('orig-p2').status, 'fix-merge-failed');
  assert.match(r.waits.find((w) => w.id === 'orig-p2').why, /fix build fix-orig-p2 landed; the lander puts it back at build-complete/);
  for (const id of ['no-fix-yet', 'orig-p2']) assert.ok(tick.plan.waits.some((w) => w.id === id), `${id} is a wait of the plan`);
  assert.equal(tick.launched.length, 0);
});
await t('dispatcher: a second pass moves nothing', () => {
  const r = pipe.fixMergeRound();
  assert.deepEqual(r.returned, []);
  assert.deepEqual(r.waits.map((w) => w.id).sort(), ['no-fix-yet', 'orig-p2']);
  for (const id of ['no-fix-yet', 'orig-p2']) assert.equal(get(id).status, 'fix-merge-failed', id);
});

console.log(`fix-merge: ${n} tests passed`);
