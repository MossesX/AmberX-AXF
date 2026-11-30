/**
 * expected-state-watchdog@1: the decisions (watchdog-core.mjs) and one real pass of the runner (watchdog.mjs) on a
 * scratch folder, with what is seen, the kills, the store and the FYI swapped for files.
 *
 *   node --test deploy/expected-state/watchdog.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as C from './expected-state-core.mjs';
import * as W from './watchdog-core.mjs';
import * as S from './expected-state.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'watchdog.mjs');
const AT = '2026-11-30T12:00:00.000Z';
const OLD = '2026-11-30T11:00:00.000Z';
const seeded = () => C.apply({}, { op: 'seed', seed: S.seedDoc(), why: 'first document', by: 'seed', source: 'seed' }, { at: OLD }).state;
const withBuild = (id) => C.apply(seeded(), { op: 'allow', items: [{ kind: 'build', match: id }, { kind: 'session', match: `axf-${id}--*` }], why: 'Brett queued it', by: 'test' }, { at: OLD }).state;
const kinds = (r) => r.actions.map((a) => `${a.kind} ${a.target}`);

test('only what the file allows survives: sessions killed, active builds parked, idle ones left alone', () => {
  const state = withBuild('mine');
  const r = W.decide(state, {
    at: AT,
    sessions: [{ name: 'axf-mine--gina', createdAt: OLD }, { name: 'axf-old-build--amy', createdAt: OLD }, { name: 'main', createdAt: OLD }],
    processes: [],
    builds: [{ id: 'mine', status: 'running' }, { id: 'old-build', status: 'landing' }, { id: 'done-one', status: 'landed' }, { id: 'p2', status: 'merging-pr', flow: 'pipeline-2' }],
    storeCount: 1086,
  });
  assert.deepEqual(kinds(r), ['park-build build old-build', 'park-build build p2', 'kill-session session axf-old-build--amy']);
  assert.equal(r.actions[0].from, 'landing');
  assert.equal(r.counts.active, 3);
  assert.equal(r.store.ok, true);
});

test('what a pass saw running, each with its verdict (the console page reads it from the last pass)', () => {
  const state = withBuild('mine');
  const observed = {
    at: AT,
    sessions: [{ name: 'axf-mine--gina', createdAt: OLD }, { name: 'axf-old-build--amy', createdAt: OLD, launcher: 'lander' }, { name: 'axf-new--x', createdAt: AT }, { name: 'axf-pipeline-autofixer-1', createdAt: OLD }, { name: 'main', createdAt: OLD }],
    processes: [{ pid: 42, session: 'axf-mine--gina' }, { pid: 43, session: '', container: true }],
    builds: [{ id: 'mine', status: 'running' }, { id: 'old-build', status: 'landing' }, { id: 'done-one', status: 'landed' }],
    storeCount: 1086,
  };
  const d = W.decide(state, observed);
  const seen = W.seenOf(state, observed, d.actions);
  assert.deepEqual(seen.sessions.map((x) => `${x.name} ${x.verdict}`), ['axf-mine--gina allowed', 'axf-old-build--amy kill-session', 'axf-new--x grace', 'axf-pipeline-autofixer-1 protected']);
  assert.equal(seen.sessions[1].launcher, 'lander');
  assert.deepEqual(seen.builds.map((b) => `${b.id} ${b.verdict}`), ['mine allowed', 'old-build park-build']);
  assert.deepEqual(seen.processes.map((p) => `${p.pid} ${p.verdict}`), ['42 allowed', '43 skip']);
});

test('the Pipeline Autofixer is never touched, even when the file has lost its entries', () => {
  const bare = C.normState({ $axf: C.SCHEMA, sessions: [], builds: [] });
  const r = W.decide(bare, {
    at: AT,
    sessions: [{ name: 'axf-pipeline-autofixer-run--rhonda', createdAt: OLD }],
    processes: [{ pid: 11, args: 'claude -p --model opus pipeline-autofixer brief', session: '', startedAt: OLD }, { pid: 12, args: 'claude -p x', session: 'axf-pipeline-autofixer-run--rhonda', startedAt: OLD }],
    builds: [{ id: 'pipeline-autofixer', status: 'running' }],
    storeCount: 5,
  });
  assert.deepEqual(W.acting(r.actions), []);
  // with the seed: its canary builds and their sessions are protected too
  const r2 = W.decide(seeded(), { at: AT, sessions: [{ name: 'axf-autofix-canary-1--earl', createdAt: OLD }], builds: [{ id: 'autofix-canary-1', status: 'building', flow: 'pipeline-2' }], processes: [], storeCount: 1086 });
  assert.deepEqual(W.acting(r2.actions), []);
  assert.ok(r2.actions.some((a) => a.kind === 'skip' && a.protected));
});

test('grace for a session that just started; a session of a parked build goes with it', () => {
  const state = withBuild('mine');
  const r = W.decide(state, { at: AT, sessions: [{ name: 'axf-new--x', createdAt: '2026-11-30T11:59:30.000Z' }], processes: [], builds: [], storeCount: 1086 });
  assert.deepEqual(kinds(r), ['grace session axf-new--x']);
  // allowed session, build no longer allowed: build parked, its session stopped with it (no grace)
  const r2 = W.decide(seeded(), { at: AT, sessions: [{ name: 'axf-gone--x', createdAt: '2026-11-30T11:59:50.000Z' }], processes: [], builds: [{ id: 'gone', status: 'running' }], storeCount: 1086 });
  assert.deepEqual(kinds(r2), ['park-build build gone', 'kill-session session axf-gone--x']);
});

test('claude -p processes: judged by their session; strays killed after grace; container runs only reported', () => {
  const state = withBuild('mine');
  const r = W.decide(state, {
    at: AT, sessions: [{ name: 'axf-mine--gina', createdAt: OLD }], builds: [], storeCount: 1086,
    processes: [
      { pid: 1, args: 'claude -p a', session: 'axf-mine--gina', startedAt: OLD },
      { pid: 2, args: 'claude -p b', session: 'axf-vanished--z', startedAt: OLD },
      { pid: 3, args: 'claude -p c', session: '', startedAt: OLD },
      { pid: 4, args: 'claude -p d', session: '', container: true, startedAt: OLD },
      { pid: 5, args: 'claude -p e', session: '', startedAt: '2026-11-30T11:59:59.000Z' },
      { pid: 6, args: 'claude -p f', session: 'brett-shell', startedAt: OLD },
    ],
  });
  assert.deepEqual(kinds(r), ['kill-process claude -p 2', 'kill-process claude -p 3', 'skip claude -p 4', 'grace claude -p 5']);
});

test('a store jump is flagged against the file and against the last pass, never acted on', () => {
  const state = seeded();
  const base = { at: AT, sessions: [], processes: [], builds: [] };
  assert.equal(W.decide(state, { ...base, storeCount: 1090 }, { last: { storeCount: 1086 } }).actions.length, 0);
  const far = W.decide(state, { ...base, storeCount: 2100 }, { last: { storeCount: 1086 } });
  assert.equal(far.actions[0].kind, 'store-jump');
  assert.match(far.actions[0].why, /2100 builds where the file expects 1086/);
  assert.match(far.actions[0].why, /\+1014 since the last pass/);
  const unread = W.decide(state, { ...base, storeCount: null, storeError: 'down' });
  assert.equal(unread.store.ok, null); assert.equal(unread.actions.length, 0);
});

test('settings: interval 5-20 refused outside, on/off and dry-run, unknown keys refused', () => {
  const d = W.normSettings({});
  assert.equal(d.enabled, true); assert.equal(d.dryRun, true); assert.equal(d.intervalMin, 5);
  assert.equal(W.changeSettings(d, { intervalMin: 20 }).intervalMin, 20);
  for (const bad of [4, 21, 7.5, 'x']) assert.throws(() => W.changeSettings(d, { intervalMin: bad }), C.ExpectedStateError);
  assert.equal(W.changeSettings(d, { dryRun: 'off', enabled: 'off' }).dryRun, false);
  assert.throws(() => W.changeSettings(d, { kill: true }), C.ExpectedStateError);
  assert.equal(W.buildOfSession('axf-my-build--gina'), 'my-build');
  assert.equal(W.buildOfSession('axf-loose'), '');
});

test('the FYI: one alert per pass, its words, dry run said so', () => {
  const run = { at: AT, trigger: 'timer', dryRun: true, actions: [{ kind: 'park-build', target: 'build x', from: 'landing', why: 'not on the list' }, { kind: 'grace', target: 'session y', why: 'new' }] };
  const a = W.alertOf(run);
  assert.equal(a.source, 'pipeline'); assert.ok(a.key.startsWith('expected-state:watchdog:'));
  assert.match(a.title, /would stop 1 thing .*\(dry run\)/);
  assert.match(a.body, /would have parked \(archived\) build x \(was landing\)/);
  assert.equal(W.alertOf({ at: AT, actions: [{ kind: 'grace', target: 's', why: 'w' }] }), null);
  const notify = JSON.parse(readFileSync(join(HERE, '../../apps/console-web/plugins/build-orchestrator/notify.json'), 'utf8')); // axf-plugin:build-orchestrator
  assert.ok(notify.types.some((t) => t.id === 'expected-state.watchdog' && t.match.keyPrefix === 'expected-state:watchdog:'));
});

function scratch({ dryRun }) {
  const dir = mkdtempSync(join(tmpdir(), 'axf-es-wd-'));
  const env = { ...process.env, AXF_EXPECTED_STATE_DIR: dir, AXF_EXPECTED_STATE_NOW: AT, AXF_EXPECTED_STATE_OBSERVED: join(dir, 'observed.json'), AXF_EXPECTED_STATE_ACT_LOG: join(dir, 'acts.jsonl'), AXF_EXPECTED_STATE_BUILDS: join(dir, 'store.json'), AXF_WATCHDOG_NOTIFY_LOG: join(dir, 'fyi.jsonl'), AXF_WATCHDOG_HANDOFF_LOG: join(dir, 'handoff.jsonl'), AXF_SESSION: 'test' };
  writeFileSync(join(dir, 'state.json'), JSON.stringify(withBuild('mine')));
  writeFileSync(join(dir, 'watchdog-settings.json'), JSON.stringify({ dryRun }));
  const builds = [{ id: 'mine', status: 'running' }, { id: 'stale', status: 'landing', notes: [] }, { id: 'p2', status: 'running-ci', flow: 'pipeline-2', attempt: 1, statusLog: [] }];
  writeFileSync(env.AXF_EXPECTED_STATE_BUILDS, JSON.stringify({ builds }));
  writeFileSync(env.AXF_EXPECTED_STATE_OBSERVED, JSON.stringify({ sessions: [{ name: 'axf-mine--a', createdAt: OLD }, { name: 'axf-stale--b', createdAt: OLD }, { name: 'axf-pipeline-autofixer-run--c', createdAt: OLD }], processes: [{ pid: 999999, args: 'claude -p z', session: '', startedAt: OLD }], builds, storeCount: 1086 }));
  const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { env, encoding: 'utf8' });
  const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { dir, env, run, lines };
}

test('every alert the watchdog sends has flat meta (the console refuses anything else with 422)', async () => {
  const RC = await import('./cause-core.mjs');
  const run = { at: AT, trigger: 'timer', dryRun: true, actions: [{ kind: 'park-build', target: 'build x', build: 'x', from: 'landing', why: 'w', cause: { key: 'lander', kind: 'lander' }, block: 'b1', handoff: 'blocked (b1), handed to Fable fix build watchdog-fix-1' }, { kind: 'store-jump', target: 'store s', why: '+150' }] };
  const block = { id: 'lander-1', launcher: { key: 'lander', kind: 'lander' }, thing: 'build:x', count: 2, fix: { build: 'watchdog-fix-1', at: AT }, firstAt: AT, lastAt: AT };
  for (const a of [W.alertOf(run), RC.escalationOf(block, { at: AT })]) {
    for (const [k, v] of Object.entries(a.meta)) assert.ok(['string', 'number', 'boolean'].includes(typeof v), `${a.key} meta.${k} is flat`);
    assert.match(a.link, /^(view:|settings:|https?:\/\/)/, 'the console takes view:, settings: or http(s) links only');
  }
  assert.match(W.alertOf(run).title, /blocked 1 launcher, opened 1 fix session/);
});

test('a real pass in dry run: decides, logs, sends the FYI, stops and parks nothing', () => {
  const t = scratch({ dryRun: true });
  const r = t.run('run', '--trigger', 'timer', '--json');
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.dryRun, true);
  assert.deepEqual(W.acting(out.actions).map((a) => a.target), ['build stale', 'build p2', 'session axf-stale--b', 'claude -p 999999']);
  assert.deepEqual(t.lines(join(t.dir, 'acts.jsonl')), []);
  assert.equal(JSON.parse(readFileSync(t.env.AXF_EXPECTED_STATE_BUILDS, 'utf8')).builds[1].status, 'landing');
  assert.equal(t.lines(join(t.dir, 'fyi.jsonl')).length, 1);
  assert.equal(t.lines(join(t.dir, 'watchdog.jsonl')).length, 1);
  const last = JSON.parse(readFileSync(join(t.dir, 'watchdog-last.json'), 'utf8'));
  assert.ok(last.seen.sessions.some((x) => x.name === 'axf-stale--b' && x.verdict === 'kill-session'), 'the last pass keeps what it saw');
  // the interval: a second timer pass right away is skipped
  assert.match(t.run('run', '--trigger', 'timer').stdout, /skipped: last timer pass/);
  // the same things still running on the next pass: logged, not told again
  assert.equal(t.run('run', '--trigger', 'manual').status, 0);
  assert.equal(t.lines(join(t.dir, 'fyi.jsonl')).length, 1, 'one FYI per thing, not one per pass');
  assert.equal(t.lines(join(t.dir, 'watchdog.jsonl')).length, 2);
});

test('a real pass enforcing: kills, parks with archivedFrom, restore puts it back and on the list; off = no pass', () => {
  const t = scratch({ dryRun: false });
  const r = t.run('run', '--json');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(t.lines(join(t.dir, 'acts.jsonl')), [{ kill: 'session', name: 'axf-stale--b' }, { kill: 'process', pid: 999999 }]);
  const store = JSON.parse(readFileSync(t.env.AXF_EXPECTED_STATE_BUILDS, 'utf8')).builds;
  assert.equal(store.find((b) => b.id === 'mine').status, 'running');
  const stale = store.find((b) => b.id === 'stale'); assert.equal(stale.status, 'archived'); assert.equal(stale.archivedFrom, 'landing');
  const p2 = store.find((b) => b.id === 'p2'); assert.equal(p2.status, 'archived'); assert.equal(p2.archivedFrom, 'running-ci');
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(t.dir, 'watchdog-parked.json'), 'utf8'))), ['stale', 'p2']);

  assert.equal(t.run('restore', 'stale').status, 2); // no why
  const back = t.run('restore', 'stale', '--why', 'Brett wants it landed');
  assert.equal(back.status, 0, back.stderr);
  assert.equal(JSON.parse(readFileSync(t.env.AXF_EXPECTED_STATE_BUILDS, 'utf8')).builds.find((b) => b.id === 'stale').status, 'landing');
  assert.equal(C.allowed(S.load({ dir: t.dir }).state, 'build', 'stale', AT).allowed, true);

  assert.equal(t.run('settings', '--interval', '25', '--why', 'too far').status, 2);
  assert.equal(t.run('settings', '--enabled', 'off', '--why', 'testing off').status, 0);
  assert.match(t.run('run').stdout, /skipped: the watchdog is off/);
  assert.match(t.run('status').stdout, /^watchdog off/);
});

test('the units: a template pass, a 5-minute timer and a path unit on the checkout\'s refs', () => {
  const svc = readFileSync(join(HERE, 'systemd/axf-expected-state-watchdog@.service'), 'utf8');
  assert.match(svc, /run --trigger %i/); assert.match(svc, /\$\$f/);
  const timer = readFileSync(join(HERE, 'systemd/axf-expected-state-watchdog.timer'), 'utf8');
  assert.match(timer, /OnUnitActiveSec=5min/); assert.match(timer, /Unit=axf-expected-state-watchdog@timer.service/);
  const path = readFileSync(join(HERE, 'systemd/axf-expected-state-watchdog.path'), 'utf8');
  assert.match(path, /PathChanged=@DIR@\/.git\/refs\/heads\/main/); assert.match(path, /Unit=axf-expected-state-watchdog@path.service/);
  assert.match(readFileSync(join(HERE, '../claude-headless.sh'), 'utf8'), /axf-expected-state-watchdog@launch.service/);
  const dir = mkdtempSync(join(tmpdir(), 'axf-es-units-'));
  const r = spawnSync('bash', [join(HERE, 'install.sh'), '--dry-run', '--dir', '/opt/axf'], { env: { ...process.env, AXF_SYSTEMD_DIR: dir }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /systemctl enable --now axf-expected-state-watchdog.timer axf-expected-state-watchdog.path/);
  assert.match(readFileSync(join(dir, 'axf-expected-state-watchdog.path'), 'utf8'), /PathChanged=\/opt\/axf\/.git\/HEAD/);
});
