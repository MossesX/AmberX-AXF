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
const kinds = (r) => r.actions.map((a) => `${a.kind} ${a.target}`);

// One build ID (Brett, Nov 30 2026; framework/spec/BUILD-ID.md): no hand-kept allowed list. A session may run when it
// belongs to a build that has an id and is not complete; everything else that is axf-* or `claude -p` is stopped.
test('only what belongs to an open build survives: sessions of finished, parked or unknown builds are stopped; no build is parked', () => {
  const r = W.decide(seeded(), {
    at: AT,
    sessions: [{ name: 'axf-mine--gina', createdAt: OLD }, { name: 'axf-mine-s3--amy', createdAt: OLD }, { name: 'axf-waiting--amy', createdAt: OLD }, { name: 'axf-done-one--amy', createdAt: OLD }, { name: 'axf-refused--x', createdAt: OLD },
      { name: 'axf-shelved--x', createdAt: OLD }, { name: 'axf-never-a-build--z', createdAt: OLD }, { name: 'axf-lander-fix-pr912-2--lenny', createdAt: OLD }, { name: 'axf-lander-fix-pr5-1--lenny', createdAt: OLD },
      { name: 'axf-recorded--q', createdAt: OLD }, { name: 'axf-short--b', createdAt: OLD }, { name: 'main', createdAt: OLD }],
    processes: [],
    builds: [{ id: 'mine', status: 'running' }, { id: 'waiting', status: 'pending' }, { id: 'done-one', status: 'landed' }, { id: 'refused', status: 'rejected' }, { id: 'shelved', status: 'archived' },
      { id: 'p2', status: 'running-ci', flow: 'pipeline-2', pr: '#912' }, { id: 'old-landed', status: 'complete', pr: '5' }, { id: 'other', status: 'building', sessions: ['axf-recorded--q'] },
      { id: 'a-very-long-old-identifier-made-before-the-forty-character-rule', alias: 'short', status: 'running' }, { id: 'gone', status: 'running', deleted: true }],
    storeCount: 1086,
  });
  assert.deepEqual(kinds(r), ['kill-session session axf-done-one--amy', 'kill-session session axf-refused--x', 'kill-session session axf-shelved--x', 'kill-session session axf-never-a-build--z', 'kill-session session axf-lander-fix-pr5-1--lenny']);
  assert.match(r.actions[0].why, /its build done-one is landed/); assert.match(r.actions[1].why, /its build refused is rejected/);
  assert.match(r.actions[3].why, /no build has the ID "never-a-build": it belongs to no open build/); assert.match(r.actions[4].why, /its build old-landed is complete/);
  assert.ok(!r.actions.some((a) => a.kind === 'park-build'), 'the watchdog parks no build: the intake gate rejects what should not run');
  assert.equal(r.counts.open, 5); assert.equal(r.store.ok, true);
});

test('ownerOf: the id, the alias, a step session, a session the record names, the lander\'s fix session by PR; an exact name beats a prefix', () => {
  const builds = [{ id: 'foo', status: 'building' }, { id: 'foo-bar', status: 'landed' }, { id: 'landing', status: 'merging-pr', pr: 'https://github.com/x/y/pull/1045' }, { id: 'named', status: 'building', sessions: ['axf-odd-name'] }];
  const own = (n) => { const o = W.ownerOf(n, builds); return [o.build, o.open]; };
  assert.deepEqual(own('axf-foo--a'), ['foo', true]); assert.deepEqual(own('axf-foo-s2--a'), ['foo', true]);
  assert.deepEqual(own('axf-foo-bar--a'), ['foo-bar', false], 'the finished build with that exact id, never a step of the open "foo"');
  assert.deepEqual(own('axf-lander-fix-pr1045-2--lenny'), ['landing', true]); assert.deepEqual(own('axf-lander-fix-pr7--lenny'), ['', false]);
  assert.deepEqual(own('axf-odd-name'), ['named', true]); assert.deepEqual(own('axf-nope--z'), ['', false]); assert.deepEqual(own('main'), ['', false]);
  assert.ok(W.isOpen({ id: 'x', status: 'pending' })); for (const st of W.CLOSED) assert.ok(!W.isOpen({ id: 'x', status: st }), st);
  assert.ok(!W.isOpen({ id: '', status: 'running' }), 'no id, no build'); assert.ok(!W.isOpen({ id: 'x', status: 'running', deleted: true }));
});

test('what a pass saw running, each with its verdict (the console page reads it from the last pass)', () => {
  const observed = {
    at: AT,
    sessions: [{ name: 'axf-mine--gina', createdAt: OLD }, { name: 'axf-old-build--amy', createdAt: OLD, launcher: 'lander' }, { name: 'axf-new--x', createdAt: AT }, { name: 'axf-pipeline-autofixer-1', createdAt: OLD }, { name: 'main', createdAt: OLD }],
    processes: [{ pid: 42, session: 'axf-mine--gina' }, { pid: 43, session: '', container: true }],
    builds: [{ id: 'mine', status: 'running' }, { id: 'old-build', status: 'landed' }, { id: 'done-one', status: 'landed' }],
    storeCount: 1086,
  };
  const d = W.decide(seeded(), observed);
  const seen = W.seenOf(seeded(), observed, d.actions);
  assert.deepEqual(seen.sessions.map((x) => `${x.name} ${x.verdict}`), ['axf-mine--gina allowed', 'axf-old-build--amy kill-session', 'axf-new--x grace', 'axf-pipeline-autofixer-1 protected']);
  assert.equal(seen.sessions[1].launcher, 'lander'); assert.equal(seen.sessions[0].build, 'mine');
  assert.deepEqual(seen.builds.map((b) => `${b.id} ${b.verdict}`), ['mine allowed']);
  assert.deepEqual(seen.processes.map((p) => `${p.pid} ${p.verdict}`), ['42 allowed', '43 skip']);
});

test('the Pipeline Autofixer is never touched: a hard guard in the code, with no list and no build behind it', () => {
  const r = W.decide(C.normState({}), {
    at: AT,
    sessions: [{ name: 'axf-pipeline-autofixer-run--rhonda', createdAt: OLD }, { name: 'axf-autofix-canary-1--earl', createdAt: OLD }, { name: 'axf-autofix-something--x', createdAt: OLD }],
    processes: [{ pid: 11, args: 'claude -p --model opus pipeline-autofixer brief', session: '', startedAt: OLD }, { pid: 12, args: 'claude -p x', session: 'axf-pipeline-autofixer-run--rhonda', startedAt: OLD }, { pid: 13, args: 'claude -p y', session: 'axf-autofix-canary-1--earl', startedAt: OLD }],
    builds: [{ id: 'autofix-canary-1', status: 'landed' }],
    storeCount: 5,
  });
  assert.deepEqual(W.acting(r.actions), []);
  assert.ok(W.isAutofixer('session', 'axf-autofix-canary-20261130-005503--earl') && W.isAutofixer('build', 'autofix-canary-1') && W.isAutofixer('session', 'axf-pipeline-autofixer-run--r'));
  assert.ok(!W.isAutofixer('session', 'axf-my-autofix--x') && !W.isAutofixer('build', 'my-autofix'));
});

test('grace for a session that just started (the launcher is a moment ahead of the record); stopped on the next pass if still no open build owns it', () => {
  const r = W.decide(seeded(), { at: AT, sessions: [{ name: 'axf-new--x', createdAt: '2026-11-30T11:59:30.000Z' }], processes: [], builds: [], storeCount: 1086 });
  assert.deepEqual(kinds(r), ['grace session axf-new--x']);
  const later = W.decide(seeded(), { at: '2026-11-30T12:05:00.000Z', sessions: [{ name: 'axf-new--x', createdAt: '2026-11-30T11:59:30.000Z' }], processes: [], builds: [], storeCount: 1086 });
  assert.deepEqual(kinds(later), ['kill-session session axf-new--x']);
  const owned = W.decide(seeded(), { at: AT, sessions: [{ name: 'axf-new--x', createdAt: '2026-11-30T11:59:30.000Z' }], processes: [], builds: [{ id: 'new', status: 'pending' }], storeCount: 1086 });
  assert.deepEqual(kinds(owned), []);
});

test('claude -p processes: judged by their session; strays killed after grace; container runs only reported', () => {
  const r = W.decide(seeded(), {
    at: AT, sessions: [{ name: 'axf-mine--gina', createdAt: OLD }], builds: [{ id: 'mine', status: 'building' }], storeCount: 1086,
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
  assert.match(r.actions[1].why, /belongs to no build/);
});

test('a store jump is flagged against the file and against the last pass, never acted on', () => {
  const state = seeded();
  const base = { at: AT, sessions: [], processes: [], builds: [] };
  assert.equal(W.decide(state, { ...base, storeCount: 1090 }, { last: { storeCount: 1086 } }).actions.length, 0);
  const far = W.decide(state, { ...base, storeCount: 2100 }, { last: { storeCount: 1086 } });
  assert.equal(far.actions[0].kind, 'store-jump');
  assert.match(far.actions[0].why, /2100 builds where the file expects 1086/);
  assert.match(far.actions[0].why, /\+1014 since the last pass/);
});

test('an unreadable builds store is never silent and never a reason to stop anything: nothing is judged, the pass says so, the FYI is an error', () => {
  const unread = W.decide(seeded(), { at: AT, sessions: [{ name: 'axf-mine--gina', createdAt: OLD }, { name: 'axf-anything--x', createdAt: OLD }], processes: [{ pid: 3, args: 'claude -p c', session: '', startedAt: OLD }], builds: [], storeCount: null, storeError: 'connect ECONNREFUSED axf-data' });
  assert.equal(unread.store.ok, null);
  assert.deepEqual(kinds(unread), ['store-unreadable the builds store']);
  assert.match(unread.actions[0].why, /ECONNREFUSED axf-data: nothing was judged this pass \(2 axf sessions left as they are\)/);
  assert.deepEqual(W.acting(unread.actions), [], 'with no builds every session would look orphaned: none is stopped');
  const a = W.alertOf({ at: AT, trigger: 'timer', dryRun: true, actions: unread.actions });
  assert.equal(a.severity, 'error'); assert.match(a.title, /could not read the builds store: nothing was judged/); assert.match(a.body, /could not read the builds store: connect ECONNREFUSED/);
});

test('settings: every 20 minutes by default, 5-20 refused outside, on/off and dry-run, unknown keys refused', () => {
  const d = W.normSettings({});
  assert.equal(d.enabled, true); assert.equal(d.dryRun, true); assert.equal(d.intervalMin, 20); assert.equal(W.INTERVAL.default, 20);
  assert.equal(W.changeSettings(d, { intervalMin: 5 }).intervalMin, 5);
  for (const bad of [4, 21, 7.5, 'x']) assert.throws(() => W.changeSettings(d, { intervalMin: bad }), C.ExpectedStateError);
  assert.equal(W.changeSettings(d, { dryRun: 'off', enabled: 'off' }).dryRun, false);
  assert.throws(() => W.changeSettings(d, { kill: true }), C.ExpectedStateError);
  assert.equal(W.buildOfSession('axf-my-build--gina'), 'my-build');
  assert.equal(W.buildOfSession('axf-loose'), '');
});

test('the FYI: one alert per pass, its words, dry run said so', () => {
  const run = { at: AT, trigger: 'timer', dryRun: true, actions: [{ kind: 'kill-session', target: 'session axf-x--a', session: 'axf-x--a', why: 'its build x is landed' }, { kind: 'grace', target: 'session y', why: 'new' }] };
  const a = W.alertOf(run);
  assert.equal(a.source, 'pipeline'); assert.ok(a.key.startsWith('expected-state:watchdog:'));
  assert.match(a.title, /would stop 1 thing that belongs to no open build \(dry run\)/);
  assert.match(a.body, /would have stopped session axf-x--a: its build x is landed/);
  assert.equal(W.alertOf({ at: AT, actions: [{ kind: 'grace', target: 's', why: 'w' }] }), null);
  const notify = JSON.parse(readFileSync(join(HERE, '../../apps/console-web/plugins/build-orchestrator/notify.json'), 'utf8')); // axf-plugin:build-orchestrator
  assert.ok(notify.types.some((t) => t.id === 'expected-state.watchdog' && t.match.keyPrefix === 'expected-state:watchdog:'));
});

function scratch({ dryRun }) {
  const dir = mkdtempSync(join(tmpdir(), 'axf-es-wd-'));
  const env = { ...process.env, AXF_EXPECTED_STATE_DIR: dir, AXF_EXPECTED_STATE_NOW: AT, AXF_EXPECTED_STATE_OBSERVED: join(dir, 'observed.json'), AXF_EXPECTED_STATE_ACT_LOG: join(dir, 'acts.jsonl'), AXF_EXPECTED_STATE_BUILDS: join(dir, 'store.json'), AXF_WATCHDOG_NOTIFY_LOG: join(dir, 'fyi.jsonl'), AXF_WATCHDOG_HANDOFF_LOG: join(dir, 'handoff.jsonl'), AXF_SESSION: 'test' };
  writeFileSync(join(dir, 'state.json'), JSON.stringify(seeded()));
  writeFileSync(join(dir, 'watchdog-settings.json'), JSON.stringify({ dryRun }));
  const builds = [{ id: 'mine', status: 'running' }, { id: 'stale', status: 'landed', notes: [] }, { id: 'p2', status: 'running-ci', flow: 'pipeline-2', attempt: 1, statusLog: [] }, { id: 'parked-before', status: 'archived', archivedFrom: 'landing', notes: [] }];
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

test('a real pass in dry run: decides, logs, sends the FYI, stops nothing', () => {
  const t = scratch({ dryRun: true });
  const r = t.run('run', '--trigger', 'timer', '--json');
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.dryRun, true);
  assert.deepEqual(W.acting(out.actions).map((a) => a.target), ['session axf-stale--b', 'claude -p 999999']);
  assert.deepEqual(t.lines(join(t.dir, 'acts.jsonl')), []);
  assert.equal(JSON.parse(readFileSync(t.env.AXF_EXPECTED_STATE_BUILDS, 'utf8')).builds[1].status, 'landed');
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

test('a real pass enforcing: stops what belongs to no open build, parks no build; restore still undoes an earlier park; off = no pass', () => {
  const t = scratch({ dryRun: false });
  const r = t.run('run', '--json');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(t.lines(join(t.dir, 'acts.jsonl')), [{ kill: 'session', name: 'axf-stale--b' }, { kill: 'process', pid: 999999 }]);
  const store = JSON.parse(readFileSync(t.env.AXF_EXPECTED_STATE_BUILDS, 'utf8')).builds;
  assert.deepEqual(store.map((b) => b.status), ['running', 'landed', 'running-ci', 'archived'], 'no build was touched');
  const last = JSON.parse(readFileSync(join(t.dir, 'watchdog-last.json'), 'utf8'));
  assert.equal(last.storeUnreadableSince, ''); assert.equal(last.counts.open, 2);

  assert.equal(t.run('restore', 'parked-before').status, 2); // no why
  const back = t.run('restore', 'parked-before', '--why', 'Brett wants it landed');
  assert.equal(back.status, 0, back.stderr);
  assert.equal(JSON.parse(readFileSync(t.env.AXF_EXPECTED_STATE_BUILDS, 'utf8')).builds.find((b) => b.id === 'parked-before').status, 'landing');
  const doc = S.load({ dir: t.dir }).state; assert.deepEqual([doc.sessions, doc.builds], [[], []], 'nothing is put on a list');

  assert.equal(t.run('settings', '--interval', '25', '--why', 'too far').status, 2);
  assert.equal(t.run('settings', '--enabled', 'off', '--why', 'testing off').status, 0);
  assert.match(t.run('run').stdout, /skipped: the watchdog is off/);
  assert.match(t.run('status').stdout, /^watchdog off/);
});

test('a real pass with the builds store away: nothing is stopped, the pass is logged and told, and the last pass says since when', () => {
  const t = scratch({ dryRun: false });
  writeFileSync(t.env.AXF_EXPECTED_STATE_OBSERVED, JSON.stringify({ sessions: [{ name: 'axf-mine--a', createdAt: OLD }, { name: 'axf-stale--b', createdAt: OLD }], processes: [{ pid: 999999, args: 'claude -p z', session: '', startedAt: OLD }], builds: [], storeCount: null, storeError: 'the store did not answer' }));
  const out = JSON.parse(t.run('run', '--json').stdout);
  assert.deepEqual(out.actions.map((a) => a.kind), ['store-unreadable']);
  assert.deepEqual(t.lines(join(t.dir, 'acts.jsonl')), [], 'nothing was killed');
  const fyi = t.lines(join(t.dir, 'fyi.jsonl')); assert.equal(fyi.length, 1); assert.equal(fyi[0].severity ?? fyi[0].alert?.severity, 'error');
  const last = JSON.parse(readFileSync(join(t.dir, 'watchdog-last.json'), 'utf8'));
  assert.equal(last.storeUnreadableSince, AT); assert.equal(last.storeError, 'the store did not answer');
  assert.equal(t.lines(join(t.dir, 'watchdog.jsonl')).length, 1);
});

test('the units: a template pass, a 20-minute timer and a path unit on the checkout\'s refs', () => {
  const svc = readFileSync(join(HERE, 'systemd/axf-expected-state-watchdog@.service'), 'utf8');
  assert.match(svc, /run --trigger %i/); assert.match(svc, /\$\$f/);
  const timer = readFileSync(join(HERE, 'systemd/axf-expected-state-watchdog.timer'), 'utf8');
  assert.match(timer, /OnUnitActiveSec=20min/); assert.match(timer, /every 20 minutes/); assert.match(timer, /Unit=axf-expected-state-watchdog@timer.service/);
  const path = readFileSync(join(HERE, 'systemd/axf-expected-state-watchdog.path'), 'utf8');
  assert.match(path, /PathChanged=@DIR@\/.git\/refs\/heads\/main/); assert.match(path, /Unit=axf-expected-state-watchdog@path.service/);
  assert.match(readFileSync(join(HERE, '../claude-headless.sh'), 'utf8'), /axf-expected-state-watchdog@launch.service/);
  const dir = mkdtempSync(join(tmpdir(), 'axf-es-units-'));
  const r = spawnSync('bash', [join(HERE, 'install.sh'), '--dry-run', '--dir', '/opt/axf'], { env: { ...process.env, AXF_SYSTEMD_DIR: dir }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /systemctl enable --now axf-expected-state-watchdog.timer axf-expected-state-watchdog.path/);
  assert.match(r.stdout, /systemctl restart axf-expected-state-watchdog.timer/, 'a running timer takes the new period');
  assert.match(readFileSync(join(dir, 'axf-expected-state-watchdog.path'), 'utf8'), /PathChanged=\/opt\/axf\/.git\/HEAD/);
});
