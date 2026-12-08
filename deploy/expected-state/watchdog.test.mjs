/**
 * expected-state-watchdog@1: the decisions (watchdog-core.mjs) and one real pass of the runner (watchdog.mjs) on a
 * scratch folder, with what is seen, the kills, the store and the FYI swapped for files.
 *
 *   node --test deploy/expected-state/watchdog.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as C from './expected-state-core.mjs';
import * as W from './watchdog-core.mjs';
import * as S from './expected-state.mjs';
import * as WD from './watchdog.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'watchdog.mjs');
const AT = '2026-11-30T12:00:00.000Z';
const OLD = '2026-11-30T11:00:00.000Z';
const seeded = () => C.apply({}, { op: 'seed', seed: S.seedDoc(), why: 'first document', by: 'seed', source: 'seed' }, { at: OLD }).state;
const kinds = (r) => r.actions.map((a) => `${a.kind} ${a.target}`);
// Reality, not labels: a session is stopped only after its agent slot and its log were read. DEAD = read, and no life.
const DEAD = { checked: true, slot: null, claude: false, lastSeenAt: '' };
const dead = (sessions) => sessions.map((x) => ({ life: DEAD, ...x }));
// pipeline.alerts 0 = every FYI at once (the batch has its own test)
const claudeSettings = (dir, values = { 'pipeline.alerts': 0 }) => { const f = join(dir, 'claude-settings.json'); writeFileSync(f, JSON.stringify({ values })); return f; };

// One build ID (Brett, Nov 30 2026; framework/spec/BUILD-ID.md): no hand-kept allowed list. A session may run when it
// belongs to a build that has an id and is not complete; everything else that is axf-* or `claude -p` is stopped.
test('only what belongs to an open build survives: sessions of finished, parked or unknown builds are stopped; no build is parked', () => {
  const r = W.decide(seeded(), {
    at: AT,
    sessions: dead([{ name: 'axf-mine--gina', createdAt: OLD }, { name: 'axf-mine-s3--amy', createdAt: OLD }, { name: 'axf-waiting--amy', createdAt: OLD }, { name: 'axf-done-one--amy', createdAt: OLD }, { name: 'axf-refused--x', createdAt: OLD },
      { name: 'axf-shelved--x', createdAt: OLD }, { name: 'axf-never-a-build--z', createdAt: OLD }, { name: 'axf-lander-fix-pr912-2--lenny', createdAt: OLD }, { name: 'axf-lander-fix-pr5-1--lenny', createdAt: OLD },
      { name: 'axf-recorded--q', createdAt: OLD }, { name: 'axf-short--b', createdAt: OLD }, { name: 'main', createdAt: OLD }]),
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
    sessions: dead([{ name: 'axf-mine--gina', createdAt: OLD }, { name: 'axf-old-build--amy', createdAt: OLD, launcher: 'lander' }, { name: 'axf-new--x', createdAt: AT }, { name: 'axf-pipeline-autofixer-1', createdAt: OLD }, { name: 'main', createdAt: OLD }]),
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
  const later = W.decide(seeded(), { at: '2026-11-30T12:05:00.000Z', sessions: dead([{ name: 'axf-new--x', createdAt: '2026-11-30T11:59:30.000Z' }]), processes: [], builds: [], storeCount: 1086 });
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

test('the expected count follows the active build store: a switch is followed, not flagged as a jump', () => {
  const state = seeded();
  const base = { at: AT, sessions: [], processes: [], builds: [] };
  // live Dec 7 2026: the file expects 1086 (taken before build stores had names), the active store Fresh Dec 4 holds 39
  const sw = W.decide(state, { ...base, storeCount: 39, storeProfile: 'fresh-dec-4' }, { last: { storeCount: 1086 } });
  assert.deepEqual(kinds(sw), ['store-follow build store fresh-dec-4']);
  assert.match(sw.actions[0].why, /the active build store is fresh-dec-4 \(39 builds\).*follows it to 39/);
  assert.equal(sw.store.ok, true); assert.equal(sw.store.jump, false); assert.equal(sw.store.expected, 39);
  assert.deepEqual(sw.store.follow, { from: '', to: 'fresh-dec-4', fromBuilds: 1086, builds: 39 });
  // once the file names the active store, the usual check runs against it
  const followed = C.apply(state, { op: 'store', profile: 'fresh-dec-4', expectedBuilds: 39, why: 'follow', by: 'expected-state-watchdog', source: 'watchdog' }, { at: AT }).state;
  assert.equal(followed.store.profile, 'fresh-dec-4');
  assert.deepEqual(W.decide(followed, { ...base, storeCount: 41, storeProfile: 'fresh-dec-4' }, { last: { storeCount: 39, storeProfile: 'fresh-dec-4' } }).actions, []);
  const far = W.decide(followed, { ...base, storeCount: 200, storeProfile: 'fresh-dec-4' }, { last: { storeCount: 39, storeProfile: 'fresh-dec-4' } });
  assert.deepEqual(kinds(far), ['store-jump store axf-data:builds/store.json']);
  // switching back follows again; the last pass's count, from the other store, is not compared
  const back = W.decide(followed, { ...base, storeCount: 1117, storeProfile: 'default' }, { last: { storeCount: 41, storeProfile: 'fresh-dec-4' } });
  assert.deepEqual(kinds(back), ['store-follow build store default']);
  assert.equal(back.store.previous, null);
  // the active store not known: the file's count stands as before
  assert.equal(W.decide(followed, { ...base, storeCount: 200 }, {}).actions[0].kind, 'store-jump');
});

test('a real pass writes the followed count into the file, with a history line by the watchdog', () => {
  const t = scratch({ dryRun: true });
  const seen = JSON.parse(readFileSync(t.env.AXF_EXPECTED_STATE_OBSERVED, 'utf8'));
  writeFileSync(t.env.AXF_EXPECTED_STATE_OBSERVED, JSON.stringify({ ...seen, storeCount: 39, storeProfile: 'fresh-dec-4' }));
  const r = t.run('run', '--trigger', 'timer', '--json');
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  const follow = out.actions.find((a) => a.kind === 'store-follow');
  assert.equal(follow.ok, true);
  assert.ok(!out.actions.some((a) => a.kind === 'store-jump'));
  const doc = JSON.parse(readFileSync(join(t.dir, 'state.json'), 'utf8'));
  assert.equal(doc.store.profile, 'fresh-dec-4'); assert.equal(doc.store.expectedBuilds, 39); assert.equal(doc.store.by, 'expected-state-watchdog');
  const hist = t.lines(join(t.dir, 'history.jsonl')).at(-1);
  assert.equal(hist.source, 'watchdog'); assert.deepEqual([hist.store.before.expectedBuilds, hist.store.after.expectedBuilds, hist.store.after.profile], [1086, 39, 'fresh-dec-4']);
  assert.match(C.describe(hist), /build store fresh-dec-4\) expects 39 builds/);
  const last = JSON.parse(readFileSync(join(t.dir, 'watchdog-last.json'), 'utf8'));
  assert.equal(last.storeProfile, 'fresh-dec-4'); assert.equal(last.storeCount, 39);
  // the next pass on the same store: nothing to follow, nothing to flag
  const again = JSON.parse(t.run('run', '--json').stdout);
  assert.ok(!again.actions.some((a) => a.kind === 'store-follow' || a.kind === 'store-jump'));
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
  const env = { ...process.env, AXF_EXPECTED_STATE_DIR: dir, AXF_EXPECTED_STATE_NOW: AT, AXF_EXPECTED_STATE_OBSERVED: join(dir, 'observed.json'), AXF_EXPECTED_STATE_ACT_LOG: join(dir, 'acts.jsonl'), AXF_EXPECTED_STATE_BUILDS: join(dir, 'store.json'), AXF_WATCHDOG_NOTIFY_LOG: join(dir, 'fyi.jsonl'), AXF_WATCHDOG_HANDOFF_LOG: join(dir, 'handoff.jsonl'), AXF_WATCHDOG_SLOTS_LOG: join(dir, 'slots.jsonl'), AXF_CLAUDE_SETTINGS_FILE: claudeSettings(dir), AXF_SESSION: 'test' };
  writeFileSync(join(dir, 'state.json'), JSON.stringify(seeded()));
  writeFileSync(join(dir, 'watchdog-settings.json'), JSON.stringify({ dryRun }));
  const builds = [{ id: 'mine', status: 'running' }, { id: 'stale', status: 'landed', notes: [] }, { id: 'p2', status: 'running-ci', flow: 'pipeline-2', attempt: 1, statusLog: [] }, { id: 'parked-before', status: 'archived', archivedFrom: 'landing', notes: [] }];
  writeFileSync(env.AXF_EXPECTED_STATE_BUILDS, JSON.stringify({ builds }));
  writeFileSync(env.AXF_EXPECTED_STATE_OBSERVED, JSON.stringify({ sessions: dead([{ name: 'axf-mine--a', createdAt: OLD }, { name: 'axf-stale--b', createdAt: OLD }, { name: 'axf-pipeline-autofixer-run--c', createdAt: OLD }]), processes: [{ pid: 999999, args: 'claude -p z', session: '', startedAt: OLD }], builds, storeCount: 1086 }));
  const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { env, encoding: 'utf8' });
  const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { dir, env, run, lines };
}

test('every alert the watchdog sends has flat meta (the console refuses anything else with 422)', async () => {
  const RC = await import('./cause-core.mjs');
  const run = { at: AT, trigger: 'timer', dryRun: true, actions: [{ kind: 'park-build', target: 'build x', build: 'x', from: 'landing', why: 'w', cause: { key: 'lander', kind: 'lander' }, block: 'b1', handoff: 'blocked launcher started it again (2×); repeat offender: filed fix build watchdog-fix-1 in Pending' }, { kind: 'store-jump', target: 'store s', why: '+150' }] };
  const block = { id: 'lander-1', launcher: { key: 'lander', kind: 'lander' }, thing: 'build:x', count: 2, fix: { build: 'watchdog-fix-1', at: AT }, firstAt: AT, lastAt: AT };
  for (const a of [W.alertOf(run), RC.escalationOf(block, { at: AT })]) {
    for (const [k, v] of Object.entries(a.meta)) assert.ok(['string', 'number', 'boolean'].includes(typeof v), `${a.key} meta.${k} is flat`);
    assert.match(a.link, /^(view:|settings:|https?:\/\/)/, 'the console takes view:, settings: or http(s) links only');
  }
  assert.match(W.alertOf(run).title, /blocked 1 launcher, filed 1 fix build in Pending/);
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

// ------------------------------------------------------------------ expected infrastructure (Dec 1 2026)

test('expected infrastructure: the lander drop-in and the always-on tmux keepalive are listed as expected', () => {
  const ids = W.EXPECTED_INFRA.map((e) => e.id);
  assert.ok(ids.includes('lander-keep-tmux') && ids.includes('tmux-keepalive') && ids.includes('tmux-keepalive-timer'));
  const drop = W.EXPECTED_INFRA.find((e) => e.id === 'lander-keep-tmux');
  assert.deepEqual([drop.kind, drop.unit, drop.file, drop.contains], ['dropin', 'axf-lander.service', 'keep-tmux.conf', 'KillMode=process']);
  assert.equal(W.EXPECTED_INFRA.find((e) => e.id === 'tmux-keepalive').unit, 'tmux-keepalive.scope');
  assert.ok(W.isExpectedSession('keepalive')); assert.ok(!W.isExpectedSession('axf-x--joey'));
  for (const e of W.EXPECTED_INFRA) assert.ok(e.label && e.why && e.fix, `${e.id} says what it is, why and how to put it back`);
});

test('expected infrastructure: present or unchecked is quiet; missing is flagged with the fix, never stopped', () => {
  const base = { at: AT, sessions: [{ name: 'keepalive', createdAt: '2026-11-01T00:00:00.000Z' }], processes: [{ pid: 9, args: 'sleep infinity', session: 'keepalive', startedAt: '2026-11-01T00:00:00.000Z' }], builds: [], storeCount: 1086 };
  const all = (present) => W.EXPECTED_INFRA.map((e) => ({ id: e.id, present, detail: present === false ? 'gone' : '' }));
  assert.deepEqual(W.decide(seeded(), { ...base, infra: all(true) }).actions, [], 'everything there: nothing to say, and the keepalive session is not judged');
  assert.deepEqual(W.decide(seeded(), { ...base, infra: all(null) }).actions, [], 'a host that cannot be checked concludes nothing');
  assert.deepEqual(W.decide(seeded(), base).actions, [], 'no observation at all concludes nothing');
  const r = W.decide(seeded(), { ...base, infra: all(false) });
  assert.deepEqual(r.actions.map((a) => [a.kind, a.infra]), [['infra-missing', 'lander-keep-tmux'], ['infra-missing', 'tmux-keepalive'], ['infra-missing', 'tmux-keepalive-timer'], ['infra-missing', 'claude-loop'], ['infra-missing', 'gate-drill'], ['infra-missing', 'pipeline-status']]);
  assert.match(r.actions[0].why, /keep-tmux\.conf \(KillMode=process\) is expected and is not there \(gone\).*Put it back: bash deploy\/install-console\.sh/);
  assert.deepEqual(W.acting(r.actions), [], 'flagged only: the watchdog stops nothing for it');
  assert.match(W.line(r.actions[1]), /^found missing infra tmux-keepalive: /);
  const alert = W.alertOf({ at: AT, trigger: 'timer', dryRun: false, actions: r.actions });
  assert.equal(alert.severity, 'warning'); assert.match(alert.title, /6 expected things are missing on the host \(lander-keep-tmux, tmux-keepalive, tmux-keepalive-timer, claude-loop, gate-drill, pipeline-status\)/);
  const seen = W.seenOf(seeded(), { ...base, infra: [{ id: 'tmux-keepalive', present: false, detail: 'tmux-keepalive.scope is inactive' }] }, r.actions);
  assert.deepEqual(seen.infra.map((x) => [x.id, x.present, x.verdict]), [['lander-keep-tmux', null, 'expected'], ['tmux-keepalive', false, 'missing'], ['tmux-keepalive-timer', null, 'expected'], ['claude-loop', null, 'expected'], ['gate-drill', null, 'expected'], ['pipeline-status', null, 'expected']]);
});

test('expected infrastructure: a session named like the keepalive is never killed, even inside the judged prefix list', () => {
  const r = W.decide(seeded(), { at: AT, sessions: dead([{ name: 'keepalive', createdAt: '2026-11-01T00:00:00.000Z' }, { name: 'axf-ghost--x', createdAt: '2026-11-01T00:00:00.000Z' }]), processes: [{ pid: 5, args: 'claude -p x', session: 'keepalive', startedAt: '2026-11-01T00:00:00.000Z' }], builds: [], storeCount: 1086 });
  assert.deepEqual(r.actions.map((a) => [a.kind, a.target]), [['kill-session', 'session axf-ghost--x']]);
});

test('expected infrastructure: observeInfra reads the drop-in from the systemd folder and asks systemctl for the units', async () => {
  const { observeInfra } = await import('./watchdog.mjs');
  const { mkdirSync, chmodSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'axf-infra-'));
  const sd = join(dir, 'systemd'); const state = join(dir, 'units');
  mkdirSync(sd, { recursive: true }); writeFileSync(state, '');
  const sc = join(dir, 'systemctl');
  writeFileSync(sc, `#!/bin/sh\nif grep -q "^$1 $2$" ${state}; then echo "$( [ "$1" = is-enabled ] && echo enabled || echo active )"; exit 0; fi\necho "$( [ "$1" = is-enabled ] && echo disabled || echo inactive )"; exit 3\n`);
  chmodSync(sc, 0o755);
  const env = { ...process.env, AXF_SYSTEMD_DIR: sd, AXF_SYSTEMCTL: sc };
  const by = (list) => Object.fromEntries(list.map((x) => [x.id, x.present]));
  assert.deepEqual(by(observeInfra(env)), { 'lander-keep-tmux': false, 'tmux-keepalive': false, 'tmux-keepalive-timer': false, 'claude-loop': false, 'gate-drill': false, 'pipeline-status': false });
  // the drop-in there but without KillMode=process is still missing
  mkdirSync(join(sd, 'axf-lander.service.d'), { recursive: true }); writeFileSync(join(sd, 'axf-lander.service.d', 'keep-tmux.conf'), '[Service]\n');
  assert.equal(by(observeInfra(env))['lander-keep-tmux'], false);
  writeFileSync(join(sd, 'axf-lander.service.d', 'keep-tmux.conf'), readFileSync(new URL('../systemd/axf-lander.service.d/keep-tmux.conf', import.meta.url), 'utf8'));
  writeFileSync(state, 'is-active tmux-keepalive.scope\nis-enabled tmux-keepalive.timer\nis-enabled claude-loop.timer\nis-enabled axf-gate-drill.timer\nis-enabled axf-pipeline-status.timer\n');
  const all = observeInfra(env);
  assert.deepEqual(by(all), { 'lander-keep-tmux': true, 'tmux-keepalive': true, 'tmux-keepalive-timer': true, 'claude-loop': true, 'gate-drill': true, 'pipeline-status': true });
  assert.match(all.find((x) => x.id === 'tmux-keepalive').detail, /tmux-keepalive\.scope is active/);
  assert.deepEqual(W.decideInfra(all), []);
  // a timer turned off on the Pipeline screen's Services view is still flagged, and the flag says who did it
  const st = join(dir, 'status'); mkdirSync(st, { recursive: true });
  writeFileSync(join(st, 'service-actions.jsonl'), `${JSON.stringify({ at: '2026-12-01T22:10:00.000Z', id: 'gate-drill', action: 'on', by: 'cli' })}\n${JSON.stringify({ at: '2026-12-01T23:05:00.000Z', id: 'gate-drill', action: 'off', by: 'console:brett' })}\n${JSON.stringify({ at: '2026-12-01T23:06:00.000Z', id: 'gate-drill', action: 'run', by: 'cli' })}\n`);
  writeFileSync(state, 'is-active tmux-keepalive.scope\nis-enabled tmux-keepalive.timer\nis-enabled claude-loop.timer\nis-enabled axf-pipeline-status.timer\n');
  const offNow = observeInfra({ ...env, AXF_PIPELINE_STATUS_DIR: st });
  assert.equal(by(offNow)['gate-drill'], false);
  assert.match(offNow.find((x) => x.id === 'gate-drill').detail, /axf-gate-drill\.timer is disabled: turned off by console:brett at 2026-12-01 23:05 UTC on Pipeline > Services \(Turn on puts it back\)/);
  assert.match(W.decideInfra(offNow)[0].why, /turned off by console:brett/);
  assert.doesNotMatch(observeInfra({ ...env, AXF_PIPELINE_STATUS_DIR: join(dir, 'none') }).find((x) => x.id === 'gate-drill').detail, /turned off/);
  // no systemctl on this host: the units cannot be checked, and nothing is concluded
  assert.equal(by(observeInfra({ ...env, AXF_SYSTEMCTL: join(dir, 'no-such-binary') }))['tmux-keepalive'], null);
});

test('the overnight check-in is expected: its session belongs to no build and is never stopped, and its timer is listed', () => {
  assert.ok(W.EXPECTED_INFRA.some((e) => e.id === 'claude-loop' && e.unit === 'claude-loop.timer' && e.sessionPrefix === 'axf-claude-loop'));
  for (const n of ['axf-claude-loop', 'axf-claude-loop--joey', 'axf-claude-loop--joey-031500', 'axf-claude-loop-031500']) assert.ok(W.isExpectedSession(n), n);
  for (const n of ['axf-claude-loop-fix--joey', 'axf-claude-loopx--joey', 'axf-claude--joey', 'claude-loop']) assert.ok(!W.isExpectedSession(n), n);
  const old = '2026-11-30T09:00:00.000Z';
  const r = W.decide(seeded(), { at: AT, storeCount: 1086, builds: [],
    sessions: dead([{ name: 'axf-claude-loop--joey', createdAt: old }, { name: 'axf-claude-loop-fix--joey', createdAt: old }]),
    processes: [{ pid: 11, args: 'claude -p --model claude-opus-5-5', session: 'axf-claude-loop--joey', startedAt: old }, { pid: 12, args: 'claude -p x', session: 'axf-claude-loop-fix--joey', startedAt: old }] });
  assert.deepEqual(r.actions.map((a) => [a.kind, a.target]), [['kill-session', 'session axf-claude-loop-fix--joey']], 'only the look-alike is judged; the check-in and its claude process are left alone');
});

// ---------------------------------------------------------------- the Tighten Up Watchdog review (Brett, Dec 7 2026)

test('reality, not labels: a session of no open build is stopped only when its slot and its log show no life', () => {
  const fresh = '2026-11-30T11:58:00.000Z'; // 2 minutes before AT
  const stale = '2026-11-30T11:00:00.000Z';
  const s = (name, life) => ({ name, createdAt: OLD, ...(life ? { life } : {}) });
  const r = W.decide(seeded(), { at: AT, storeCount: 1086, builds: [{ id: 'done-one', status: 'landed' }],
    sessions: [
      s('axf-working--a', { checked: true, slot: { id: 'hl-1', state: 'running' }, claude: true, lastSeenAt: stale }),   // holds a slot, claude in it
      s('axf-writing--b', { checked: true, slot: null, claude: false, lastSeenAt: fresh }),                             // no slot, but its log moves
      s('axf-done-one--c', { checked: true, slot: { id: 'hl-2', state: 'running' }, claude: false, lastSeenAt: stale }), // books a slot, nothing in it, quiet
      s('axf-finished--d', { checked: true, slot: { id: 'hl-3', state: 'finished' }, claude: true, lastSeenAt: stale }), // only waits to close
      s('axf-nolog--e', DEAD),
      s('axf-away--f', { checked: false, error: 'the slots store is rolling back' }),                                   // evidence could not be read
      s('axf-unread--g'),                                                                                               // never read at all
    ],
    processes: [{ pid: 7, args: 'claude -p x', session: 'axf-working--a', startedAt: OLD }, { pid: 8, args: 'claude -p y', session: 'axf-away--f', startedAt: OLD }] });
  assert.deepEqual(kinds(r), ['alive session axf-working--a', 'alive session axf-writing--b', 'kill-session session axf-done-one--c', 'kill-session session axf-finished--d', 'kill-session session axf-nolog--e', 'unchecked session axf-away--f', 'unchecked session axf-unread--g'],
    'alive and unchecked sessions are left running, and so is the claude process inside them');
  assert.match(r.actions[0].why, /no build has the ID "working".*but it is alive \(slot hl-1 is running, its log was last written 3600 s ago\): not stopped/);
  assert.match(r.actions[1].why, /it holds no agent slot, its log was last written 120 s ago/);
  assert.match(r.actions[2].why, /its build done-one is landed; no life \(slot hl-2 is running with no claude left in it/);
  assert.match(r.actions[4].why, /no life \(it holds no agent slot, it has no log\)/);
  assert.match(r.actions[5].why, /could not be read \(the slots store is rolling back\): not stopped/);
  assert.equal(r.actions[0].unknown, true); assert.equal(r.actions[2].unknown, false);
  assert.deepEqual(W.acting(r.actions).map((a) => a.session), ['axf-done-one--c', 'axf-finished--d', 'axf-nolog--e']);
  // how long a quiet log still counts is the quietSec setting
  const patient = W.decide(seeded(), { at: AT, storeCount: 1086, builds: [], sessions: [s('axf-slow--h', { checked: true, slot: null, claude: null, lastSeenAt: stale })], processes: [] }, { settings: { quietSec: 7200 } });
  assert.deepEqual(kinds(patient), ['alive session axf-slow--h']);
  // a live session nobody knows needs Brett: the alert is a warning (it goes at once), and it is not counted as a stop
  const alert = W.alertOf({ at: AT, trigger: 'timer', dryRun: false, actions: r.actions });
  assert.equal(alert.severity, 'warning'); assert.ok(W.needsBrett(alert));
  assert.match(alert.title, /stopped 3 things.*2 sessions of no open build are alive and were not stopped \(axf-working--a, axf-writing--b\).*could not check 2 sessions for life/);
  assert.equal(W.needsBrett(W.alertOf({ at: AT, dryRun: false, actions: [r.actions[4]] })), false, 'a dead session stopped is an FYI');
  const seen = W.seenOf(seeded(), { sessions: [s('axf-working--a')], builds: [] }, r.actions);
  assert.equal(seen.sessions[0].verdict, 'alive');
});

test('life is read from the agent slots and the session\'s own log, and nothing is concluded when the slots are away', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-es-life-'));
  const wt = join(dir, 'worktree'); const hdir = join(dir, 'headless');
  for (const d of [wt, hdir]) mkdirSync(d);
  writeFileSync(join(wt, 'build.log'), 'x'); writeFileSync(join(hdir, 'axf-b--x.meter.json'), '{}');
  const env = { AXF_HEADLESS_DIR: hdir };
  const sessions = () => [{ name: 'axf-a--x', path: '' }, { name: 'axf-b--x', path: '' }, { name: 'axf-c--x', path: wt }, { name: 'main' }];
  const got = WD.withLife(sessions(), [{ pid: 5, session: 'axf-a--x' }], [{ id: 'hl-1', state: 'running', session: 'axf-a--x', cwd: wt }], { env });
  assert.deepEqual(got[0].life.slot, { id: 'hl-1', state: 'running', exit: null }); assert.equal(got[0].life.claude, true);
  assert.ok(Date.parse(got[0].life.lastSeenAt) > 0, 'the log in its slot\'s folder');
  assert.equal(got[1].life.slot, null); assert.equal(got[1].life.claude, false); assert.ok(Date.parse(got[1].life.lastSeenAt) > 0, 'its meter');
  assert.ok(Date.parse(got[2].life.lastSeenAt) > 0, 'the log in the folder its tmux session started in');
  assert.equal(got[3].life, undefined, 'only axf-* sessions are judged');
  assert.equal(WD.withLife(sessions(), [], [], { env })[0].life.claude, null, 'no claude -p seen anywhere: the process list says nothing');
  const away = WD.withLife(sessions(), [], null, { env, error: 'store away' });
  assert.deepEqual(away[0].life, { checked: false, error: 'store away' });
  assert.equal(W.lifeOf(away[0].life, AT).checked, false);
});

test('what the watchdog follows: switch account from accounts.mode, retries from pipeline.retries, alerts from pipeline.alerts', () => {
  assert.deepEqual(W.policyOf({}), { accountsMode: 'multi', switchAccount: true, retries: 3, alerts: { fyi: 'batched', batchMin: 30 } });
  assert.deepEqual(W.policyOf({ 'accounts.mode': 'one', 'pipeline.retries': 5, 'pipeline.alerts': 10 }), { accountsMode: 'one', switchAccount: false, retries: 5, alerts: { fyi: 'batched', batchMin: 10 } });
  assert.equal(W.policyOf({ 'accounts.mode': 'Multi' }).switchAccount, true);
  assert.equal(W.policyOf({ 'accounts.mode': 'three' }).accountsMode, 'multi', 'anything else is the default');
  for (const bad of [-1, 2.5, 'many', true, '', null]) assert.equal(W.policyOf({ 'pipeline.retries': bad }).retries, 3);
  assert.equal(W.policyOf({ 'pipeline.retries': 0 }).retries, 0); assert.equal(W.policyOf({ 'pipeline.retries': 99 }).retries, 20);
  assert.deepEqual(W.normAlerts('each'), { fyi: 'each', batchMin: 0 }); assert.deepEqual(W.normAlerts(0), { fyi: 'each', batchMin: 0 });
  assert.deepEqual(W.normAlerts({ fyi: 'batched', batchMin: 5 }), { fyi: 'batched', batchMin: 5 });
  for (const off of ['off', false, null, undefined]) assert.deepEqual(W.normAlerts(off), { fyi: 'batched', batchMin: 30 }, 'there is no off');
  // none of them is set on the watchdog: each is refused with where it lives; alerts cannot be switched off
  const d = W.normSettings({ switchAccount: true, notify: false });
  assert.equal(d.switchAccount, undefined); assert.equal(d.notify, true);
  assert.throws(() => W.changeSettings(d, { switchAccount: false }), /follows accounts\.mode/);
  assert.throws(() => W.changeSettings(d, { retries: 9 }), /follows pipeline\.retries/);
  assert.throws(() => W.changeSettings(d, { alerts: 'off' }), /follows pipeline\.alerts/);
  assert.throws(() => W.changeSettings(d, { notify: 'off' }), /alerts have no off/);
  assert.equal(W.changeSettings(d, { quietSec: 900 }).quietSec, 900);

  const t = scratch({ dryRun: true });
  const multi = JSON.parse(t.run('status', '--json').stdout);
  assert.equal(multi.settings.switchAccount, true); assert.equal(multi.policy.accountsMode, 'multi'); assert.equal(multi.policy.retries, 3);
  claudeSettings(t.dir, { 'accounts.mode': 'one', 'pipeline.retries': 1 });
  const one = JSON.parse(t.run('status', '--json').stdout);
  assert.equal(one.settings.switchAccount, false, 'one-account mode: nothing switches accounts');
  assert.deepEqual(JSON.parse(t.run('policy', '--json').stdout).policy, { accountsMode: 'one', switchAccount: false, retries: 1, alerts: { fyi: 'batched', batchMin: 30 } });
  assert.match(t.run('policy').stdout, /accounts: one account · switch account off · retries 1 · FYIs batched every 30 min/);
  const refused = t.run('settings', '--switch-account', 'on', '--why', 'try to set it here');
  assert.equal(refused.status, 2); assert.match(refused.stderr, /follows accounts\.mode/);
  assert.equal(t.run('settings', '--notify', 'off', '--why', 'quiet please').status, 2);
  assert.equal(JSON.parse(readFileSync(join(t.dir, 'watchdog-settings.json'), 'utf8')).switchAccount, undefined, 'never stored');
});

test('a real pass leaves a live unknown session running and tells Brett at once; the stale slots are cleared by the watchdog', () => {
  const t = scratch({ dryRun: false });
  claudeSettings(t.dir, {}); // the default: FYIs batched
  const seen = JSON.parse(readFileSync(t.env.AXF_EXPECTED_STATE_OBSERVED, 'utf8'));
  writeFileSync(t.env.AXF_EXPECTED_STATE_OBSERVED, JSON.stringify({ ...seen, processes: [], sessions: [...seen.sessions, { name: 'axf-who-knows--z', createdAt: OLD, life: { checked: true, slot: { id: 'hl-9', state: 'running' }, claude: true, lastSeenAt: AT } }] }));
  const out = JSON.parse(t.run('run', '--json').stdout);
  assert.deepEqual(t.lines(join(t.dir, 'acts.jsonl')), [{ kill: 'session', name: 'axf-stale--b' }], 'the live one is not stopped');
  assert.ok(out.actions.some((a) => a.kind === 'alive' && a.session === 'axf-who-knows--z'));
  const fyi = t.lines(join(t.dir, 'fyi.jsonl'));
  assert.equal(fyi.length, 1, 'it needs Brett: sent at once, batch or no batch'); assert.equal(fyi[0].severity, 'warning');
  assert.match(fyi[0].title, /1 session of no open build is alive and was not stopped \(axf-who-knows--z\)/);
  assert.deepEqual(t.lines(join(t.dir, 'slots.jsonl')), [{ clear: 'stale-slots', by: 'watchdog', dry: false }], 'every pass ends by clearing stale slot holders, as the watchdog');
  assert.deepEqual(t.lines(join(t.dir, 'handoff.jsonl')), [], 'no fix build for a first stop');
  assert.deepEqual(out.policy, { accountsMode: 'multi', switchAccount: true, retries: 3, alerts: { fyi: 'batched', batchMin: 30 } });
});

test('FYIs are batched: held until the window has passed, then sent as one; what needs Brett takes them along', () => {
  const t = scratch({ dryRun: false });
  claudeSettings(t.dir, { 'pipeline.alerts': 30 });
  const seen = JSON.parse(readFileSync(t.env.AXF_EXPECTED_STATE_OBSERVED, 'utf8'));
  const see = (sessions) => writeFileSync(t.env.AXF_EXPECTED_STATE_OBSERVED, JSON.stringify({ ...seen, processes: [], sessions: dead(sessions) }));
  const at = (iso) => ({ env: { ...t.env, AXF_EXPECTED_STATE_NOW: iso }, encoding: 'utf8' });
  const run = (iso) => JSON.parse(spawnSync(process.execPath, [CLI, 'run', '--json'], at(iso)).stdout);
  see([{ name: 'axf-stale--b', createdAt: OLD, launcher: 'cron:one' }]); // three launchers, three things: no repeat offender in this test
  const first = run(AT);
  assert.equal(first.fyi.sent, false); assert.equal(first.fyi.held, 1);
  assert.deepEqual(t.lines(join(t.dir, 'fyi.jsonl')), [], 'a dead session stopped is an FYI: held');
  see([{ name: 'axf-parked-before--c', createdAt: OLD, launcher: 'cron:two' }]);
  assert.equal(run('2026-11-30T12:10:00.000Z').fyi.held, 2);
  see([]);
  const due = run('2026-11-30T12:31:00.000Z'); // nothing found on this pass: the batch still goes out when it is due
  assert.equal(due.fyi.sent, true); assert.equal(due.fyi.batched, 2);
  const sent = t.lines(join(t.dir, 'fyi.jsonl'));
  assert.equal(sent.length, 1); assert.match(sent[0].title, /Watchdog: 2 FYIs since 2026-11-30 12:00 UTC/); assert.equal(sent[0].severity, 'info');
  assert.match(sent[0].body, /axf-stale--b[\s\S]*axf-parked-before--c/);
  for (const v of Object.values(sent[0].meta)) assert.ok(['string', 'number', 'boolean'].includes(typeof v), 'flat meta');
  assert.equal(readFileSync(join(t.dir, 'watchdog-batch.jsonl'), 'utf8'), '');
  // an FYI is held again, then something that needs Brett happens: both go, at once
  see([{ name: 'axf-nobody--d', createdAt: OLD, launcher: 'cron:three' }]);
  assert.equal(run('2026-11-30T12:40:00.000Z').fyi.held, 1);
  writeFileSync(t.env.AXF_EXPECTED_STATE_OBSERVED, JSON.stringify({ ...seen, processes: [], sessions: [{ name: 'axf-alive--e', createdAt: OLD, life: { checked: true, slot: null, claude: null, lastSeenAt: '2026-11-30T12:40:30.000Z' } }] }));
  const urgent = run('2026-11-30T12:41:00.000Z');
  assert.equal(urgent.fyi.sent, true); assert.equal(urgent.fyi.batched, 1);
  assert.deepEqual(t.lines(join(t.dir, 'fyi.jsonl')).map((a) => a.severity), ['info', 'warning', 'info']);
  // pure: one FYI rides alone, not due before its window
  assert.deepEqual(W.batchOf([{ at: AT, alert: { title: 'x' } }], '2026-11-30T12:29:00.000Z', { batchMin: 30 }), { due: false, alert: null });
  assert.equal(W.batchOf([{ at: AT, alert: { title: 'x' } }], '2026-11-30T12:30:00.000Z', { batchMin: 30 }).alert.title, 'x');
});

test('a stop that fails is tried again pipeline.retries times, then the watchdog gives up and tells Brett once', () => {
  const t = scratch({ dryRun: false });
  claudeSettings(t.dir, { 'pipeline.retries': 1, 'pipeline.alerts': 30 });
  const seen = JSON.parse(readFileSync(t.env.AXF_EXPECTED_STATE_OBSERVED, 'utf8'));
  writeFileSync(t.env.AXF_EXPECTED_STATE_OBSERVED, JSON.stringify({ ...seen, processes: [], sessions: dead([{ name: 'axf-stale--b', createdAt: OLD }]) }));
  const run = () => JSON.parse(spawnSync(process.execPath, [CLI, 'run', '--json'], { env: { ...t.env, AXF_EXPECTED_STATE_ACT_FAIL: '1' }, encoding: 'utf8' }).stdout);
  const kills = () => t.lines(join(t.dir, 'acts.jsonl')).length;
  const a1 = W.acting(run().actions)[0];
  assert.equal(a1.ok, false); assert.equal(a1.tries, 1); assert.equal(a1.gaveUp, undefined); assert.equal(kills(), 1);
  assert.equal(t.lines(join(t.dir, 'fyi.jsonl')).length, 1, 'a failed stop needs Brett: told at once');
  const a2 = W.acting(run().actions)[0];
  assert.equal(a2.tries, 2); assert.equal(a2.gaveUp, true); assert.equal(kills(), 2, 'the one retry');
  const told = t.lines(join(t.dir, 'fyi.jsonl'));
  assert.equal(told.length, 2); assert.match(told[1].title, /gave up stopping 1 thing/); assert.match(told[1].body, /GAVE UP after 2 tries/);
  const a3 = W.acting(run().actions)[0];
  assert.equal(a3.gaveUp, true); assert.match(a3.error, /not tried again: it failed 2 times \(pipeline\.retries 1\)/);
  assert.equal(kills(), 2, 'not tried a third time'); assert.equal(t.lines(join(t.dir, 'fyi.jsonl')).length, 2, 'and not told again');
  assert.deepEqual(JSON.parse(readFileSync(join(t.dir, 'watchdog-last.json'), 'utf8')).failures, { 'session axf-stale--b': 2 });
  // it works again: the count is forgotten
  assert.equal(W.acting(JSON.parse(t.run('run', '--json').stdout).actions)[0].gaveUp, true, 'still given up while nothing changed');
  writeFileSync(join(t.dir, 'watchdog-last.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(t.dir, 'watchdog-last.json'), 'utf8')), failures: { 'session axf-stale--b': 1 } }));
  assert.equal(W.acting(JSON.parse(t.run('run', '--json').stdout).actions)[0].ok, true);
  assert.deepEqual(JSON.parse(readFileSync(join(t.dir, 'watchdog-last.json'), 'utf8')).failures, {});
  assert.deepEqual(W.tryOf({ x: 3 }, 'x', 3), { had: 3, may: true }); assert.equal(W.tryOf({ x: 4 }, 'x', 3).may, false);
});

test('stale slot holders: agent-slots clear-stale is the watchdog\'s alone, and live prints what really runs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-es-slots-'));
  const SLOTS = join(HERE, '../../framework/cli/agent-slots.mjs');
  const env = { ...process.env, AXF_SLOTS_DIR: dir, AXF_SLOTS_TMUX: 'off', AXF_SLOTS_HOST: 'test-host', AXF_BUILD_LIMIT: 'off', AXF_SLOTS_BUILD_CHECK: 'off' };
  const slots = (...a) => spawnSync(process.execPath, [SLOTS, ...a], { env, encoding: 'utf8' });
  const long = new Date(Date.now() - 3600e3).toISOString();
  const entry = (id, o) => ({ id, name: id, kind: 'headless', priority: 'normal', host: 'test-host', session: '', cwd: '', enqueuedAt: long, startedAt: long, ...o });
  const state = () => ({ $axf: 'agent-slots@1', seq: 9,
    running: [entry('hl-live', { state: 'running', pid: process.pid, build: 'mine' }), entry('hl-ghost', { state: 'running', pid: 999999, build: 'gone-build', session: 'axf-gone-build--a' }),
      entry('hl-done', { state: 'finished', pid: 999998, finishedAt: long }), entry('hl-elsewhere', { state: 'running', pid: 999997, host: 'another-host' }),
      entry('hl-young', { state: 'starting', pid: 999996, startedAt: new Date().toISOString() })],
    queue: [entry('hl-waiter', { state: 'waiting', pid: 999995, seq: 1 })],
    heavy: [{ id: 'hv-dead', label: 'vite build', pid: 999994, host: 'test-host', startedAt: long }, { id: 'hv-live', label: 'tests', pid: process.pid, host: 'test-host', startedAt: long }],
    done: [], guard: { trips: [] }, swap: { since: null, mb: 0 }, updatedAt: '' });
  const write = () => writeFileSync(join(dir, 'state.json'), JSON.stringify(state()));
  const read = () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  write();
  // one doer: nobody but the watchdog
  for (const who of [[], ['--by', 'dispatcher'], ['--by', 'lander'], ['--by']]) {
    const r = slots('clear-stale', ...who, '--json');
    assert.equal(r.status, 3, `refused for ${who.join(' ') || 'nobody'}`); assert.match(r.stderr, /one doer clears stale slot holders, the watchdog/);
  }
  assert.equal(read().running.length, 5, 'a refused caller changed nothing');
  // the live running count: three hold a slot here
  assert.equal(slots('live').stdout.trim(), '4');
  // a dry run lists, changes nothing
  const dry = JSON.parse(slots('clear-stale', '--by', 'watchdog', '--dry-run', '--json').stdout);
  assert.deepEqual(dry.cleared.map((c) => c.id), ['hl-ghost', 'hl-done', 'hl-waiter', 'hv-dead']); assert.equal(dry.dryRun, true);
  assert.equal(read().running.length, 5);
  const r = slots('clear-stale', '--by', 'watchdog', '--json');
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.cleared.map((c) => [c.id, c.kind, c.why]), [['hl-ghost', 'slot', 'process gone'], ['hl-done', 'slot', 'finished and its session is closed'], ['hl-waiter', 'queue', 'its waiter is gone'], ['hv-dead', 'heavy', 'its process is gone (vite build)']]);
  assert.equal(out.by, 'watchdog'); assert.equal(out.live, 3);
  const after = read();
  assert.deepEqual(after.running.map((x) => x.id), ['hl-live', 'hl-elsewhere', 'hl-young'], 'live, another host\'s and just-started entries stay');
  assert.deepEqual(after.heavy.map((x) => x.id), ['hv-live']); assert.deepEqual(after.queue, []);
  assert.deepEqual(after.done.map((x) => [x.id, x.state, x.clearedBy]), [['hl-ghost', 'cleared', 'watchdog'], ['hl-done', 'closed', 'watchdog']]);
  const live = JSON.parse(slots('live', '--json').stdout);
  assert.equal(live.live, 3); assert.equal(live.source, 'slots'); assert.equal(live.booked, 3);
  assert.equal(W.SLOTS_BY, 'watchdog');
});
