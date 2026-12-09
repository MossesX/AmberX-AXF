#!/usr/bin/env node
/**
 * The land gate in the dispatcher: a queued build starts only when the previous build has completely landed
 * (`landed.mergedAt` and `landed.installOk` on its store record). Fix builds and emergency builds pass. Beside it: the
 * slot view is agent-slots' live count when the hard limit is known, and the retry count is `pipeline.retries`
 * (default 3).
 *
 *   node apps/console-web/plugins/build-orchestrator/test/land-gate.test.mjs
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'axf-land-gate-'));
const wt = join(tmp, 'wt');
const launcher = join(tmp, 'launcher.sh');
writeFileSync(launcher, `#!/bin/sh
name=""
while [ $# -gt 0 ]; do case "$1" in --name) name="$2"; shift 2;; --) break;; *) shift;; esac; done
echo "started axf-$name in $PWD"
`);
chmodSync(launcher, 0o755);
const claudeSettings = join(tmp, 'claude-settings.json');
for (const k of ['AXF_DISPATCH_TOKEN', 'AXF_BUILD_ID', 'AXF_BUILD_STEP', 'AXF_SESSION', 'AXF_PIPELINE_LOCKED', 'AXF_PIPELINE_LAND_GATE', 'AXF_PIPELINE_SETTINGS']) delete process.env[k]; // a build session's own marks stay out
Object.assign(process.env, {
  AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off',
  AXF_PIPELINE_DIR: join(tmp, 'pipe'), AXF_DISPATCH_DIR: join(tmp, 'pipe'), AXF_SLOTS_DIR: join(tmp, 'slots'), AXF_SLOTS_TMUX: 'off', AXF_BUILD_LOCK_TMUX: 'off',
  AXF_PIPELINE_LAUNCHER: launcher, AXF_PIPELINE_WORKTREES: wt, AXF_PIPELINE_WORKTREE_MODE: 'mkdir', AXF_PIPELINE_CONSOLE: 'off', AXF_CREW_SAY: 'off', AXF_BUILD_LIMIT: 'off',
  AXF_P2_SLOTS: '2', AXF_P2_ALIVE: '', AXF_P2_ACCOUNTS: JSON.stringify([{ name: 'a', usable: true, free: 3, running: 0, usageLeft: 0.9 }]),
  AXF_PIPELINE_MAIN_HOLD: 'off', AXF_CLAUDE_SETTINGS_FILE: claudeSettings,
});
const BS = await import('../../../../../framework/cli/builds-store.mjs');
const core = await import('../../../../../framework/plan/builds-store-core.mjs');
const P2 = await import('../../../../../framework/core/pipeline-status.mjs');
const PL = await import('../pipeline.mjs'); // binds pipeline2.mjs
const F = await import('../pipeline2.mjs');

let n = 0; let failed = 0;
const ok = (c, what) => { n++; if (!c) { failed++; console.error(`✗ ${what}`); } else console.log(`  ✓ ${what}`); };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}${JSON.stringify(a) === JSON.stringify(b) ? '' : `: ${JSON.stringify(a)} != ${JSON.stringify(b)}`}`);

const T0 = '2026-12-08T10:00:00.000Z'; const T1 = '2026-12-08T11:00:00.000Z'; const T2 = '2026-12-08T12:00:00.000Z';
const landed = (id, mergedAt, installOk, more = {}) => ({ id, flow: P2.FLOW, status: 'landed', statusAt: mergedAt, landed: { pr: 1, mergedAt, ...(installOk === undefined ? {} : { installOk }) }, ...more });
const queued = (id, more = {}) => ({ id, flow: P2.FLOW, status: 'split', ...more });

console.log('a build has completely landed when it is merged and installed');
eq([PL.completelyLanded(landed('a', T1, true)), PL.completelyLanded(landed('a', T1, false)), PL.completelyLanded(landed('a', T1)), PL.completelyLanded({ landed: { installOk: true } }), PL.completelyLanded(null)], [true, false, false, false, false], 'mergedAt and installOk true, nothing less');

console.log('the previous build: the one merged last, never one beside the line');
{
  const rows = [landed('old', T0, true), landed('new', T1, false), landed('rush', T2, false, { emergency: { at: T2, by: 'brett' } }), landed('hand', T2, false, { hand: { at: T2, by: 'brett' } }), landed('gone', T2, false, { deleted: true }), { id: 'legacy', status: 'landed', landed: { mergedAt: T2 } }, queued('next')];
  eq(PL.previousBuild(rows, 'next')?.id, 'new', 'the newest merge of the line; emergency, hand, deleted and builds@1 records are not it');
  eq(PL.previousBuild(rows, 'new')?.id, 'old', 'a build is never its own previous build');
  eq(PL.previousBuild([queued('next')], 'next'), null, 'nothing landed yet: no previous build');
}

console.log('the gate');
{
  const next = queued('next');
  eq(PL.landGate(next, [next]), { held: false, reason: '', previous: '' }, 'no previous build: it starts');
  eq(PL.landGate(next, [landed('prev', T1, true), next]), { held: false, reason: '', previous: 'prev' }, 'previous build merged and installed: it starts');
  let g = PL.landGate(next, [landed('prev', T1), next]);
  eq([g.held, g.previous], [true, 'prev'], 'merged, install not confirmed: it waits');
  ok(g.reason.startsWith(PL.LAND_GATE_LINE) && /prev \(its install is not confirmed yet\)/.test(g.reason), `the wait names the build and why (${g.reason})`);
  g = PL.landGate(next, [landed('prev', T1, false), next]);
  ok(g.held && /prev \(its install failed\)/.test(g.reason), 'install failed: it waits and says so');
  g = PL.landGate(next, [{ id: 'prev', flow: P2.FLOW, status: 'landed', statusAt: T1, landed: { installOk: true } }, next]);
  ok(g.held && /its merge is not on record/.test(g.reason), 'installOk without mergedAt is not landed');
  eq(PL.landGate(next, [landed('older', T0, false), landed('prev', T1, true), next]).held, false, 'only the previous build counts, not one before it');
  eq(PL.landGate(queued('fix-prev-1', { fixFor: { build: 'prev', kind: 'merge-failed' } }), [landed('prev', T1, false)]).held, !F.isFixBuild({ fixFor: { build: 'prev', kind: 'merge-failed' } }), 'a fix build passes');
  eq(PL.landGate(queued('rush', { emergency: { at: T2, by: 'brett' } }), [landed('prev', T1, false)]).held, false, 'an emergency build passes');
  eq(PL.landGate(next, [landed('prev', T1), next], { since: T2 }).held, false, 'a build merged before the gate existed, with no installOk on record, does not stop the line');
  eq(PL.landGate(next, [landed('prev', T1, false), next], { since: T2 }).held, true, 'a recorded failed install still does');
  eq(PL.landGate(next, [landed('prev', T2), next], { since: T1 }).held, true, 'a build merged after the gate came waits for its install');
}

console.log('the check the Pipeline 2.0 pass asks');
{
  const rows = [landed('prev', T2), queued('next')];
  eq(PL.landGateFor('next', { builds: rows, since: T0 }).held, true, 'held from the records');
  eq(PL.landGateFor('next', { builds: rows, since: T0, env: { AXF_PIPELINE_LAND_GATE: 'off' } }).held, false, 'AXF_PIPELINE_LAND_GATE=off: not held');
  const line = `${PL.LAND_GATE_LINE}: prev (its install is not confirmed yet)`;
  eq(PL.startHoldWhy(line), line, 'its wait is its own line');
  eq(PL.startHoldWhy('main is red at abc123'), PL.mainHoldWhy('main is red at abc123'), 'a hold on main keeps the hold line');
  eq(PL.startHold('next', { what: 'pulling' }), { held: false, reason: '' }, 'pulling main for a started build asks the hold on main only');
}

console.log('end to end: the next in line waits for the install of the build before it');
{
  const step = (id) => P2.transition({ id: 's1', model: 'Opus', estimate: '5 min', text: `${id} work`, files: [id] }, 'pending', { kind: 'step', by: 'test' }).rec;
  const send = (id) => BS.withStore((s) => { s.builds.push(core.normBuild(P2.transition({ id, title: id, flow: P2.FLOW, steps: [step(id)] }, 'pending', { by: 'test' }).rec)); return s; }, { by: 'test', action: 'test:add', note: id });
  const get = (id) => BS.loadStore().builds.find((b) => b.id === id);
  const mergedAt = new Date(Date.now() + 60e3).toISOString(); // after the gate's stamp on this scratch host
  PL.landGateSince();
  BS.withStore((s) => { s.builds.push(core.normBuild({ id: 'prev', title: 'prev', flow: P2.FLOW, status: 'landed', statusAt: mergedAt, pr: 7, landed: { pr: 7, sha: 'abc1234def', mergedAt, ci: 'success' }, steps: [{ ...step('prev'), status: 'landed', done: true }] })); return s; }, { by: 'test', action: 'test:add', note: 'prev' });
  eq(get('prev')?.status, 'landed', 'prev is on record as landed, merged, install not confirmed');
  send('next');
  if (!PL.storeRecordsInstall()) {
    const r = F.advance();
    eq([r.held.length, r.active], [0, 'next'], 'this store does not keep landed.installOk: the gate has nothing to read and lets the build start');
  } else {
    let r = F.advance();
    eq([get('next').status, r.active], ['split', ''], 'next is split and stays there');
    eq(r.held.map((h) => h.id), ['next'], 'the pass names it');
    ok(r.waits.some((w) => w.id === 'next' && w.why.startsWith(PL.LAND_GATE_LINE) && /prev/.test(w.why)), 'next says it waits for prev to land completely');
    const t = PL.tick();
    ok(t.plan.waits.some((w) => w.id === 'next' && w.landGate), 'the tick lists the wait');
    eq(t.mainHold, null, 'and it is not a hold on main');
    ok(!get('next').notes.some((x) => /main is red/.test(x.text)), 'no hold-on-main note on the build'); // theme-ok (the CI state, not a colour)
    BS.withStore((s) => { const b = s.builds.find((x) => x.id === 'prev'); b.landed = { ...b.landed, installOk: true }; return s; }, { by: 'test', action: 'test:install', note: 'prev' });
    r = F.advance();
    eq([r.held.length, r.active], [0, 'next'], 'prev is installed: next takes the active place');
  }
}

console.log('slots: the live count is the hard limit');
{
  const sum = { used: 1, cap: 6, free: 5, running: [], hard: { max: 4, live: 3, free: 1 } };
  const v = PL.hardSlots(sum);
  eq([v.used, v.cap, v.free, v.soft], [3, 4, 1, { used: 1, cap: 6, free: 5 }], 'used / cap / free are the live count; the slot store\'s own numbers are kept as soft');
  eq(PL.hardSlots({ used: 0, cap: 6, free: 6, hard: { max: 4, live: 6 } }).free, 0, 'over the limit: nothing is free');
  eq(PL.hardSlots({ used: 0, cap: 2, free: 2, hard: { max: 8, live: 5 } }).free, 3, 'free comes from the live count, not from the slot store');
  eq(PL.hardSlots({ used: 1, cap: 6, free: 5 }), { used: 1, cap: 6, free: 5 }, 'no hard limit known: the slot store\'s numbers stand');
  eq(PL.hardSlots({ used: 1, cap: 6, free: 5, hard: { error: 'no count' } }).free, 5, 'a failed count is not a limit');
  const now = PL.slotsNow();
  ok(Number.isFinite(now.free) && Number.isFinite(now.cap), 'slotsNow answers from agent-slots status');
}

console.log('retries come from pipeline.retries');
{
  eq([PL.RETRIES_DEFAULT, PL.retriesMax()], [3, 3], 'default 3');
  writeFileSync(claudeSettings, JSON.stringify({ values: { 'pipeline.retries': 5 } }));
  eq(PL.retriesMax(), 5, 'the Claude setting pipeline.retries');
  writeFileSync(claudeSettings, JSON.stringify({ values: { 'pipeline.retries': 0 } }));
  eq(PL.retriesMax(), 0, '0 = no retry');
  writeFileSync(claudeSettings, JSON.stringify({ values: { 'pipeline.retries': 'many' } }));
  eq(PL.retriesMax(), 3, 'a value that is not a whole number falls back to the default');
  mkdirSync(join(tmp, 'pipe'), { recursive: true }); writeFileSync(join(tmp, 'pipe', 'settings.json'), JSON.stringify({ retries: 2 }));
  eq(PL.retriesMax(), 2, 'else the pipeline settings key retries');
  eq(PL.retriesMax({ ...process.env, AXF_PIPELINE_SETTINGS: JSON.stringify({ retries: 4 }) }), 4, 'AXF_PIPELINE_SETTINGS overrides the file');
  writeFileSync(claudeSettings, JSON.stringify({ values: { 'pipeline.retries': 99 } }));
  eq(PL.retriesMax(), 20, 'capped at 20');
}

console.log('fillSlots is gone');
{
  writeFileSync(claudeSettings, JSON.stringify({ values: { 'builds.fillSlots': false } }));
  eq(Object.keys(PL.fillSettings()).sort(), ['autoQueuePending', 'maxParallelPerBuild'], 'the fill settings carry no fillSlots');
  ok(!/fillSlots/.test(readFileSync(new URL('../pipeline.mjs', import.meta.url), 'utf8')), 'pipeline.mjs no longer reads it');
}

console.log(`${failed ? 'FAIL' : 'ok'} land-gate: ${n - failed}/${n}`);
process.exit(failed ? 1 : 0);
