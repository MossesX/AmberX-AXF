// node --test deploy/watchdog/watchdog.test.mjs — layer 3, the schedules and the layer-2 pass on a plain JSON store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import * as cron from './cron.mjs';
import * as L2 from './layer2.mjs';
import * as L3 from './layer3.mjs';

const HERE = new URL('.', import.meta.url).pathname;
const tmp = () => mkdtempSync(join(tmpdir(), 'axf-wd2-'));

test('install writes the 2.0 schedules, removes the retired ones, and is idempotent', () => {
  const d = tmp(); const env = { AXF_WATCHDOG2_CRON_DIR: d, AXF_WATCHDOG2_NO_SYSTEMCTL: '1' };
  for (const r of cron.RETIRED) writeFileSync(join(d, r), '* * * * * root true\n');
  const r = cron.install({ dir: '/opt/axf', env });
  assert.deepEqual(r.removed.sort(), [...cron.RETIRED].sort());
  for (const n of ['axf-orchestrator-tick', 'axf-watchdog-l2', 'axf-watchdog-audits', 'axf-watchdog-l3']) assert.ok(existsSync(join(d, n)), n);
  assert.match(readFileSync(join(d, 'axf-watchdog-audits'), 'utf8'), /^17,47 \* \* \* \* root .*nice -n 19 node \$S run/m);
  assert.match(readFileSync(join(d, 'axf-watchdog-l2'), 'utf8'), /flock -n \/run\/axf-watchdog-l2\.lock timeout 300/);
  assert.equal(cron.install({ dir: '/opt/axf', env }).written.length, 0);
  assert.equal(cron.status({ dir: '/opt/axf', env }).ok, true);
  writeFileSync(join(d, 'axf-pipeline'), 'x');
  assert.equal(cron.status({ dir: '/opt/axf', env }).ok, false);
});

test('layer 3: all alive is quiet; a stale layer 2 is healed; alert only after it failed 3 runs in a row', () => {
  const d = tmp();
  const alive = { cronUp: true, schedules: { ok: true }, layer2AgeMin: 1, tickAgeMin: 1, tickScript: true, layer2Procs: [], tickProcs: [] };
  const base = { AXF_WATCHDOG2_DIR: d, AXF_WATCHDOG2_DRY_EXEC: '1', AXF_WATCHDOG_NOTIFY_LOG: join(d, 'alerts.jsonl') };
  assert.equal(L3.run({ env: { ...base, AXF_WATCHDOG2_L3_FACTS: JSON.stringify(alive) } }).found.length, 0);
  const stale = { ...alive, layer2AgeMin: 20, layer2Procs: [{ pid: 999999, ageMin: 30 }] };
  const env = { ...base, AXF_WATCHDOG2_L3_FACTS: JSON.stringify(stale) };
  for (let i = 1; i <= 3; i += 1) {
    const r = L3.run({ env });
    assert.equal(r.healed[0].id, 'layer2'); assert.match(r.healed[0].did, /killed hung layer 2/);
    assert.equal(r.alerts.length, i === 3 ? 1 : 0, `run ${i}`);
  }
  assert.equal(L3.run({ env }).alerts.length, 0, 'not re-sent within 6 hours');
  assert.equal(readFileSync(join(d, 'alerts.jsonl'), 'utf8').trim().split('\n').length, 1);
  assert.match(readFileSync(join(d, 'actions.jsonl'), 'utf8'), /"by":"watchdog"/);
  // healed: the count and the alert stamp clear
  L3.run({ env: { ...base, AXF_WATCHDOG2_L3_FACTS: JSON.stringify(alive) } });
  assert.deepEqual(L3.l3Heartbeat(base).fails, {});
});

test('layer 3 problems: cron down, schedules off, tick stale', () => {
  const ids = L3.problems({ cronUp: false, schedules: { ok: false, files: {} }, layer2AgeMin: 1, tickAgeMin: 9, tickScript: true }).map((p) => p.id);
  assert.deepEqual(ids, ['cron', 'schedules', 'tick']);
});

test('layer 2 run on a plain JSON store: limit → failed, then retried on another account', () => {
  const d = tmp(); const store = join(d, 'store.json');
  const old = new Date(Date.now() - 10 * 60_000).toISOString();
  writeFileSync(store, JSON.stringify({ builds: [{ id: 'b', status: 'building', statusAt: old, notes: [], steps: [{ id: 's', status: 'building', statusAt: old, account: 'a1' }] }] }));
  const env = { ...process.env, AXF_WATCHDOG2_STORE: store, AXF_WATCHDOG2_DIR: join(d, 'wd'), AXF_WATCHDOG2_DRY_EXEC: '1', AXF_WATCHDOG_NOTIFY_LOG: join(d, 'al'),
    AXF_WATCHDOG2_PROBES: JSON.stringify({ 'b/s': { tmux: true, logTail: "You've hit your weekly limit" } }), AXF_WATCHDOG2_ACCOUNTS: JSON.stringify([{ name: 'a1', usable: false }, { name: 'a2', left: 0.4 }]) };
  const run = () => spawnSync('node', [join(HERE, 'layer2.mjs'), 'run'], { env, encoding: 'utf8' });
  assert.equal(run().status, 0);
  let s = JSON.parse(readFileSync(store, 'utf8')).builds[0].steps[0];
  assert.deepEqual([s.status, s.failedFrom], ['failed', 'building']);
  // make the failure old enough to retry
  const j = JSON.parse(readFileSync(store, 'utf8')); j.builds[0].steps[0].statusAt = old; writeFileSync(store, JSON.stringify(j));
  assert.equal(run().status, 0);
  const b = JSON.parse(readFileSync(store, 'utf8')).builds[0]; s = b.steps[0];
  assert.deepEqual([s.status, s.attempt, s.account], ['ready', 2, 'a2']);
  assert.ok(b.notes.every((n) => n.by === 'watchdog'));
  assert.ok(existsSync(join(d, 'wd', 'heartbeat.json')));
});

test('layer 2 probe names: a step without a recorded tmux is looked up as axf-<build>--<step>, never a guessed single-dash name', async () => {
  const L = await import('./layer2.mjs');
  const p = L.placeOf({ id: 'b' }, { id: 's6' }, { AXF_PIPELINE_WORKTREES: '/w' });
  assert.deepEqual([p.session, p.prefix, p.worktree], ['', 'axf-b--s6', '/w/b--s6']);
  assert.equal(L.placeOf({ id: 'b' }, { id: 's6', tmux: 'axf-b--s6--earl' }).session, 'axf-b--s6--earl');
});

test('layer 2 run, the dead builds of Nov 21: waiting builds behind a failed active build are left alone; a given-up one is ONE alert with the retry command', () => {
  const d = tmp(); const store = join(d, 'store.json');
  const old = new Date(Date.now() - 180 * 60_000).toISOString();
  const waiting = ['w1', 'w2'].map((id) => ({ id, flow: 'pipeline-2', status: 'split', statusAt: old, attempt: 1, notes: [], steps: [{ id: 's1', status: 'pending', statusAt: old }] }));
  const builds = [
    { id: 'act', flow: 'pipeline-2', status: 'failed', failedFrom: 'running-ci', attempt: 3, statusAt: old, notes: [], steps: [] },
    ...waiting,
    { id: 'dead', flow: 'pipeline-2', status: 'failed', failedFrom: 'split', attempt: 5, statusAt: old, notes: [], steps: [{ id: 's1', status: 'pending', statusAt: old }] },
  ];
  writeFileSync(store, JSON.stringify({ builds }));
  const env = { ...process.env, AXF_WATCHDOG2_STORE: store, AXF_WATCHDOG2_DIR: join(d, 'wd'), AXF_WATCHDOG2_DRY_EXEC: '1', AXF_WATCHDOG_NOTIFY_LOG: join(d, 'al'), AXF_WATCHDOG2_PROBES: '{}', AXF_WATCHDOG2_ACCOUNTS: '[]' };
  for (let i = 0; i < 3; i += 1) assert.equal(spawnSync('node', [join(HERE, 'layer2.mjs'), 'run'], { env, encoding: 'utf8' }).status, 0);
  const after = JSON.parse(readFileSync(store, 'utf8')).builds;
  assert.deepEqual(after.filter((b) => b.id.startsWith('w')).map((b) => [b.status, b.attempt, b.notes.length]), [['split', 1, 0], ['split', 1, 0]], 'three hours at split behind a failed build: not failed, not nudged, not noted');
  assert.deepEqual([after[3].status, after[3].attempt], ['failed', 5], 'the given-up build is not retried past the ceiling');
  const alerts = readFileSync(join(d, 'al'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(alerts.length, 1, 'one alert, however many passes');
  assert.match(alerts[0].title, /could not heal dead/);
  assert.ok(alerts[0].body.includes(L2.retryCommand('dead')) && / retry dead$/.test(L2.retryCommand('dead')), 'the alert carries the exact retry command');
});

// ------------------------------------------------------------------ stop means stop (deploy/watchdog/stop.mjs)

const STOP = await import('./stop.mjs');
const JOB = '* * * * * root S=/opt/axf/x.mjs; [ -f $S ] && cd /opt/axf && node $S tick >> /var/log/x.log 2>&1';
/** A store with work layer 2 would act on: a step at its usage limit, and a failed build old enough to retry. */
function stuckStore(d) {
  const store = join(d, 'store.json');
  const old = new Date(Date.now() - 30 * 60_000).toISOString();
  writeFileSync(store, JSON.stringify({ builds: [
    { id: 'b', flow: 'pipeline-2', status: 'building', statusAt: old, attempt: 1, notes: [], steps: [{ id: 's', status: 'building', statusAt: old, account: 'a1' }] },
    { id: 'f', flow: 'pipeline-2', status: 'failed', failedFrom: 'split', statusAt: old, attempt: 1, notes: [], steps: [{ id: 's1', status: 'pending', statusAt: old }] },
  ] }));
  return store;
}
const l2Env = (d, store, more = {}) => ({ ...process.env, AXF_WATCHDOG2_STORE: store, AXF_WATCHDOG2_DIR: join(d, 'wd'), AXF_WATCHDOG2_DRY_EXEC: '1', AXF_WATCHDOG_NOTIFY_LOG: join(d, 'al'), AXF_CRON_DIR: '', AXF_PIPELINE_STATUS_DIR: '', AXF_LANDER_DIR: '',
  AXF_WATCHDOG2_PROBES: JSON.stringify({ 'b/s': { tmux: true, logTail: "You've hit your weekly limit" } }), AXF_WATCHDOG2_ACCOUNTS: JSON.stringify([{ name: 'a1', usable: false }, { name: 'a2', left: 0.4 }]), AXF_WATCHDOG2_CRON_DIR: join(d, 'cron.d'), ...more });
const actionsOf = (d) => { try { return readFileSync(join(d, 'wd', 'actions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };

test('the stop state is read from the switches: a cron job commented out, the switch journal; a live job line is on', () => {
  assert.deepEqual(STOP.cronJobs(`# head\nMAILTO=x\n${JOB}\n`), { live: 1, off: 0 });
  assert.equal(STOP.cronIsOff(`# head\n#off# ${JOB}\n`), true);
  assert.equal(STOP.cronIsOff(`# ${JOB}\n`), true, 'commented out by hand');
  assert.equal(STOP.cronIsOff('# head only\n'), false, 'a file with no job is not a switch');
  assert.equal(STOP.cronIsOff(`#off# ${JOB}\n${JOB}\n`), false, 'one live job: on');
  assert.equal(STOP.cronOffText(`# head\n${JOB}\n`), `# head\n#off# ${JOB}\n`);
  const d = tmp(); const cd = join(d, 'cron.d'); const sd = join(d, 'status');
  const env = { AXF_WATCHDOG2_STORE: 'x', AXF_WATCHDOG2_CRON_DIR: cd, AXF_PIPELINE_STATUS_DIR: sd };
  assert.equal(STOP.pipelineStop({ env }).stopped, false, 'nothing installed, nothing switched: on');
  mkdirSync(sd, { recursive: true }); mkdirSync(cd, { recursive: true });
  writeFileSync(join(sd, 'service-actions.jsonl'), `${JSON.stringify({ at: '2026-12-04T10:55:00.000Z', id: 'orchestrator-tick', action: 'off', by: 'brett' })}\n`);
  const s = STOP.pipelineStop({ env });
  assert.deepEqual([s.stopped, s.service, s.by, s.at], [true, 'orchestrator-tick', 'brett', '2026-12-04T10:55:00.000Z']);
  assert.match(STOP.stopLine('Watchdog', s), /^Watchdog: the pipeline is stopped: Orchestrator tick is off \(switched off by brett at 2026-12-04T10:55:00\.000Z\)\. Nothing was created or started\.$/);
  writeFileSync(join(cd, 'axf-orchestrator-tick'), `${JOB}\n`);
  assert.equal(STOP.pipelineStop({ env }).stopped, false, 'what the host runs wins over an old journal line');
  assert.equal(STOP.serviceOff('watchdog-l2', { env }).off, false);
  assert.equal(STOP.pipelineStop({ env: { AXF_WATCHDOG2_STORE: 'x' } }).stopped, false, 'a scratch run never reads the host');
});

test('stopped pipeline: the layer-2 pass logs one line and changes nothing; switched back on, it works again', () => {
  const d = tmp(); const store = stuckStore(d); const env = l2Env(d, store);
  mkdirSync(join(d, 'cron.d'), { recursive: true });
  writeFileSync(join(d, 'cron.d', 'axf-orchestrator-tick'), `# the tick\n#off# ${JOB}\n`);
  const before = readFileSync(store, 'utf8');
  const run = () => spawnSync('node', [join(HERE, 'layer2.mjs'), 'run'], { env, encoding: 'utf8' });
  for (let i = 0; i < 3; i += 1) {
    const r = run();
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), 'Watchdog: the pipeline is stopped: Orchestrator tick is off (its cron job is commented out). Nothing was created or started.', 'one line, nothing else');
  }
  assert.equal(readFileSync(store, 'utf8'), before, 'the store is untouched: nothing failed, retried, relaunched or noted');
  assert.deepEqual(actionsOf(d).map((a) => a.action), ['stopped'], 'the action log has the stop once, and no fix');
  assert.equal(existsSync(join(d, 'al')), false, 'no alert');
  const hb = JSON.parse(readFileSync(join(d, 'wd', 'heartbeat.json'), 'utf8'));
  assert.deepEqual([hb.ok, hb.stopped, hb.actions], [true, true, 0], 'the heartbeat still beats, so layer 3 sees a live watchdog');
  assert.equal(existsSync(join(d, 'wd', 'memory.json')), false, 'no nudge or retry is counted while stopped');
  // back on: the same pass heals
  writeFileSync(join(d, 'cron.d', 'axf-orchestrator-tick'), `# the tick\n${JOB}\n`);
  assert.equal(run().status, 0);
  const after = JSON.parse(readFileSync(store, 'utf8')).builds;
  assert.deepEqual([after[0].steps[0].status, after[0].steps[0].failedFrom], ['failed', 'building']);
  assert.ok(actionsOf(d).length > 1);
});

test('stopped pipeline: layer 3 runs no tick and no layer-2 pass, and does not call a switched-off watcher a problem', () => {
  const stale = { cronUp: true, schedules: { ok: true }, layer2AgeMin: 6505, tickAgeMin: 900, tickScript: true, layer2Procs: [], tickProcs: [] };
  assert.deepEqual(L3.problems(stale).map((p) => p.id), ['layer2', 'tick'], 'not stopped: both are healed');
  assert.deepEqual(L3.problems({ ...stale, off: { tick: 'Orchestrator tick is off' } }), [], 'the dispatcher is off: nothing is run');
  assert.deepEqual(L3.problems({ ...stale, off: { layer2: 'Pipeline watchdog is off' } }).map((p) => p.id), ['tick'], 'only layer 2 is off: the tick is still kept alive');
  const d = tmp();
  const base = { AXF_WATCHDOG2_DIR: d, AXF_WATCHDOG2_DRY_EXEC: '1', AXF_WATCHDOG_NOTIFY_LOG: join(d, 'alerts.jsonl') };
  const env = { ...base, AXF_WATCHDOG2_L3_FACTS: JSON.stringify({ ...stale, off: { tick: 'Orchestrator tick is off (switched off by brett)' } }) };
  for (let i = 0; i < 5; i += 1) { const r = L3.run({ env }); assert.deepEqual([r.found.length, r.healed.length, r.alerts.length], [0, 0, 0]); }
  const lines = readFileSync(join(d, 'actions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((a) => a.action), ['l3-stopped'], 'one line for the stop, however many runs');
  assert.match(lines[0].note, /left alone, nothing run or reinstalled: tick: Orchestrator tick is off/);
  assert.equal(existsSync(join(d, 'alerts.jsonl')), false);
  // the facts themselves: the switches are read from the cron folder
  const cd = join(d, 'cron.d'); mkdirSync(cd);
  writeFileSync(join(cd, 'axf-orchestrator-tick'), `#off# ${JOB}\n`); writeFileSync(join(cd, 'axf-watchdog-l2'), `${JOB}\n`);
  assert.deepEqual(Object.keys(L3.switchedOff({ AXF_WATCHDOG2_STORE: 'x', AXF_WATCHDOG2_CRON_DIR: cd })), ['tick']);
});

test('a switched-off schedule stays off: install keeps the job commented out and status calls it in order', () => {
  const d = tmp(); const env = { AXF_WATCHDOG2_STORE: 'x', AXF_WATCHDOG2_CRON_DIR: d, AXF_WATCHDOG2_NO_SYSTEMCTL: '1' };
  cron.install({ dir: '/opt/axf', env });
  const f = join(d, 'axf-orchestrator-tick');
  const on = readFileSync(f, 'utf8');
  writeFileSync(f, STOP.cronOffText(on)); // what `axf pipeline service orchestrator-tick off` writes
  const st = cron.status({ dir: '/opt/axf', env });
  assert.deepEqual([st.files['axf-orchestrator-tick'], st.files['axf-watchdog-l2'], st.ok], ['off', 'ok', true], 'layer 3 sees no schedule problem, so it reinstalls nothing');
  const again = cron.install({ dir: '/opt/axf', env });
  assert.deepEqual([again.written, again.off], [[], ['axf-orchestrator-tick']]);
  assert.equal(STOP.cronIsOff(readFileSync(f, 'utf8')), true, 'a deploy does not switch the dispatcher back on');
  // an old, switched-off file from another checkout: rewritten current, still off
  writeFileSync(f, `# old\n#off# * * * * * root S=/old/axf/tick.mjs; [ -f $S ] && node $S tick >> /var/log/old.log 2>&1\n`);
  assert.equal(cron.status({ dir: '/opt/axf', env }).files['axf-orchestrator-tick'], 'differs');
  assert.deepEqual(cron.install({ dir: '/opt/axf', env }).written, ['axf-orchestrator-tick']);
  assert.equal(readFileSync(f, 'utf8'), STOP.cronOffText(on));
  assert.equal(STOP.pipelineStop({ env }).stopped, true);
});

test('layer 2 never restarts a layer 3 that was switched off', () => {
  const d = tmp(); const store = join(d, 'store.json'); writeFileSync(store, JSON.stringify({ builds: [] }));
  const sd = join(d, 'status'); mkdirSync(sd); mkdirSync(join(d, 'wd'));
  writeFileSync(join(sd, 'service-actions.jsonl'), `${JSON.stringify({ at: '2026-12-03T17:00:00.000Z', id: 'watchdog-l3', action: 'off', by: 'brett' })}\n`);
  writeFileSync(join(d, 'wd', 'l3-heartbeat.json'), JSON.stringify({ at: new Date(Date.now() - 1074 * 60_000).toISOString() }));
  const env = l2Env(d, store, { AXF_PIPELINE_STATUS_DIR: sd, AXF_WATCHDOG2_PROBES: '{}' });
  assert.equal(spawnSync('node', [join(HERE, 'layer2.mjs'), 'run'], { env, encoding: 'utf8' }).status, 0);
  const acts = actionsOf(d);
  assert.deepEqual(acts.filter((a) => a.action.startsWith('l3-')).map((a) => a.action), ['l3-off'], 'left alone, not restarted');
  assert.match(acts.find((a) => a.action === 'l3-off').note, /layer 3 last ran 1074 min ago and was left alone: Pipeline watchdog \(layer 3\) is off \(switched off by brett/);
});

test('no invented ID: a watchdog pass works only on builds the store already has, and no watchdog file makes a name or starts a session', () => {
  const d = tmp(); const store = stuckStore(d); const env = l2Env(d, store);
  const ids = (s) => s.builds.map((b) => [b.id, b.steps.map((x) => x.id)]);
  const before = ids(JSON.parse(readFileSync(store, 'utf8')));
  for (let i = 0; i < 3; i += 1) {
    assert.equal(spawnSync('node', [join(HERE, 'layer2.mjs'), 'run'], { env, encoding: 'utf8' }).status, 0);
    const j = JSON.parse(readFileSync(store, 'utf8')); for (const b of j.builds) for (const s of [b, ...b.steps]) if (s.status === 'failed') s.statusAt = new Date(Date.now() - 30 * 60_000).toISOString();
    writeFileSync(store, JSON.stringify(j));
  }
  const acts = actionsOf(d);
  assert.ok(acts.some((a) => ['fail', 'fail-limit', 'retry'].includes(a.action)), 'the pass did act');
  assert.deepEqual(ids(JSON.parse(readFileSync(store, 'utf8'))), before, 'no build and no step was added');
  assert.ok(acts.filter((a) => a.build).every((a) => ['b', 'f'].includes(a.build)), 'every action names a build that was already there');
  // the source: the watchdog asks nobody for a build ID because it creates no build, and it has no launcher
  for (const f of readdirSync(HERE).filter((n) => n.endsWith('.mjs') && !n.endsWith('.test.mjs'))) {
    const src = readFileSync(join(HERE, f), 'utf8');
    assert.doesNotMatch(src, /makeBuildId|createBuildId|shortBuildId|claude-headless\.sh|tmux['"], \[['"]new-session/, `${f} makes no build ID and starts no session`);
  }
});
