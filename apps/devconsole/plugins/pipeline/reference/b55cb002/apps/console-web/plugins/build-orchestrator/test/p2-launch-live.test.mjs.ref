#!/usr/bin/env node
/**
 * Pipeline 2.0: a launch the step's own lock refuses (build-lock code 'live': its tmux session, claude pid or fresh lock
 * is up) means the step's session is already running. The step is building, never a failed launch: no attempt is
 * spent and no give-up follows while that session works (B-3425, Nov 29 2026). Any other launch error still fails it.
 *   node apps/console-web/plugins/build-orchestrator/test/p2-launch-live.test.mjs
 */
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'axf-p2live-'));
const wt = join(tmp, 'wt'); mkdirSync(wt);
Object.assign(process.env, {
  AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off',
  AXF_PIPELINE_DIR: join(tmp, 'pipe'), AXF_DISPATCH_DIR: join(tmp, 'pipe'), AXF_SLOTS_DIR: join(tmp, 'slots'), AXF_SLOTS_TMUX: 'off', AXF_BUILD_LOCK_TMUX: 'off', AXF_BUILD_LOCK_PIDS: 'off',
  AXF_PIPELINE_WORKTREES: wt, AXF_PIPELINE_WORKTREE_MODE: 'mkdir', AXF_PIPELINE_CONSOLE: 'off', AXF_CREW_SAY: 'off', AXF_BUILD_LIMIT: 'off',
  AXF_WATCHDOG2_DIR: join(tmp, 'wd2'), AXF_P2_SLOTS: '8', AXF_P2_ALIVE: 'axf-live--s1,axf-live--s2',
  AXF_P2_ACCOUNTS: JSON.stringify([{ name: 'a', usable: true, free: 8, running: 0, usageLeft: 1 }, { name: 'b', usable: true, free: 8, running: 0, usageLeft: 0.8 }]),
});
const BS = await import('../../../../../framework/cli/builds-store.mjs');
const core = await import('../../../../../framework/plan/builds-store-core.mjs');
const P2 = await import('../../../../../framework/core/pipeline-status.mjs');
await import('../pipeline.mjs'); // binds pipeline2.mjs
const F = await import('../pipeline2.mjs');

let n = 0; let failed = 0;
const ok = (c, what) => { n++; if (!c) { failed++; console.error(`✗ ${what}`); } else console.log(`  ✓ ${what}`); };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}${JSON.stringify(a) === JSON.stringify(b) ? '' : `: ${JSON.stringify(a)} != ${JSON.stringify(b)}`}`);
const get = (id) => BS.loadStore().builds.find((b) => b.id === id);
const send = (id) => BS.withStore((s) => { s.builds.push(core.normBuild(P2.transition({ id, title: id, flow: P2.FLOW, steps: ['s1', 's2'].map((sid, i) => P2.transition({ id: sid, text: `Part ${i + 1}`, model: 'Opus', estimate: '5 min', files: [`apps/p${i + 1}`] }, 'pending', { kind: 'step', by: 'test' }).rec) }, 'pending', { by: 'test' }).rec)); return s; }, { by: 'test' });

console.log("s1's own session is live: building, no attempt spent; s2's launcher crashes: a failed launch");
send('live');
let calls = 0;
const launch = (b, st) => {
  calls++;
  if (st.id === 's1') throw Object.assign(new Error('refused: live--s1 already has a live session: tmux axf-live--s1--x'), { code: 'live' });
  throw new Error('launcher exit 1: boom');
};
for (let i = 0; i < 6; i++) F.advance({ build: 'live', launch });
const [s1, s2] = get('live').steps;
ok(calls >= 2, 'the dispatcher tried to send both');
eq([s1.status, s1.attempt ?? 1], ['building', 1], 'six passes leave s1 building at attempt 1');
ok(!(s1.statusLog ?? []).some((l) => l.status === P2.FAILED), 's1 has no failed status in its log');
eq(get('live').status, 'building', 'the build is building');
ok((s2.statusLog ?? []).some((l) => l.status === P2.FAILED && /launch on [ab]: launcher exit 1/.test(l.why || '')), 's2: a launcher crash is still a failed launch');

console.log(`${failed ? 'FAIL' : 'ok'} p2-launch-live: ${n - failed}/${n}`);
process.exit(failed ? 1 : 0);
