#!/usr/bin/env node
// A Queue build with every step done goes to the lander, not back to the Queue (Nov 30 2026: B-3438 sat in the Queue with
// PR 1035 open while the dispatcher said "every step is done: nothing to run", after a hand retry every few minutes).
//   node apps/console-web/plugins/build-orchestrator/test/queued-finished.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let n = 0; const t = async (name, fn) => { try { await fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };
const tmp = mkdtempSync(join(tmpdir(), 'axf-queued-finished-'));
Object.assign(process.env, { AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILD_HOOKS: 'off', AXF_BUILDS_LIVE: '0', AXF_SHIPPED: 'off', AXF_DATA_DIR: 'off', AXF_BUILD_PROFILE: 'all',
  AXF_PIPELINE_DIR: join(tmp, 'pipeline'), AXF_PIPELINE_CONSOLE: 'off', AXF_CREW_SAY: 'off' });
const store = await import('../../../../../framework/cli/builds-store.mjs');
const core = await import('../../../../../framework/plan/builds-store-core.mjs');
const pipe = await import('../pipeline.mjs');

const step = (id, done) => ({ id, text: `step ${id}`, model: 'Opus', estimate: '5 min', ...(done ? { done: true, doneAt: '2026-11-30T05:00:00.000Z' } : {}) });
const build = (id, extra) => core.normBuild({ id, title: id, profiles: ['all'], status: 'queued', steps: [step('s1', true), step('s2', true)], ...extra });
store.withStore((s) => {
  s.builds.push(
    build('finished', { branch: 'claude/finished', pr: '1035' }),
    build('open-step', { branch: 'claude/open-step', steps: [step('s1', true), step('s2', false)] }),
    build('no-work', {}),
    build('held', { branch: 'claude/held', pipeline: { heldAt: '2026-11-30T05:00:00.000Z', heldBy: 'console', heldWhy: 'test' } }),
    build('retried', { status: 'pending', branch: 'claude/retried', pr: '2000' }),
    build('retried-open', { status: 'pending', branch: 'claude/retried-open', steps: [step('s1', true), step('s2', false)] }),
    build('gone', { status: 'landing', branch: 'claude/gone', pr: '3000', deleted: true, deletedAt: '2026-11-30T05:00:00.000Z' }),
  );
  return s;
}, { by: 'test', action: 'seed' });
const status = (id) => store.loadStore().builds.find((b) => b.id === id).status;

await t('landFinishedQueued: a Queue build with every step done and a branch / PR goes to landing; the rest stay queued', () => {
  const moved = pipe.landFinishedQueued();
  assert.deepEqual(moved.map((x) => x.id), ['finished']);
  assert.equal(status('finished'), 'landing');
  for (const id of ['open-step', 'no-work', 'held']) assert.equal(status(id), 'queued', id);
  assert.deepEqual(pipe.landFinishedQueued(), [], 'a second pass moves nothing');
});
await t('retryBuild: a hand retry of a finished build hands it to the lander; one with steps left is queued', () => {
  assert.equal(pipe.retryBuild('retried', { by: 'test' }).status, 'landing');
  assert.equal(status('retried'), 'landing');
  assert.equal(pipe.retryBuild('retried-open', { by: 'test' }).status, 'queued');
});
await t('handLandingToLander: a builds@1 build at landing becomes the lander\'s (Pipeline 2.0, build-complete, steps completed)', async () => {
  const L = await import('../../../../../deploy/lander/lander-core.mjs');
  const moved = pipe.handLandingToLander().map((x) => x.id).sort();
  assert.deepEqual(moved, ['finished', 'retried']);
  const b = store.loadStore().builds.find((x) => x.id === 'finished');
  assert.equal(b.flow, 'pipeline-2'); assert.equal(b.status, 'build-complete');
  assert.deepEqual(b.steps.map((s) => s.status), ['completed', 'completed']);
  assert.equal(L.isLanding(b), true, 'the lander picks it up');
  const P2 = await import('../../../../../framework/core/pipeline-status.mjs');
  assert.equal(P2.isHand(b), true, 'a hand build'); assert.equal(P2.activeBuild([b]).active, null, 'it never takes the one active place');
  assert.equal(L.ownBranch(b), 'claude/finished', 'on its own branch');
  assert.deepEqual(pipe.handLandingToLander(), [], 'a second pass moves nothing');
});

console.log(`queued-finished: ${n} tests passed`);
