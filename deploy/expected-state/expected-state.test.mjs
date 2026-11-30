/**
 * expected-state@1: the contract (expected-state-core.mjs) and the command (expected-state.mjs) on a scratch folder.
 *
 *   node --test deploy/expected-state/expected-state.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as C from './expected-state-core.mjs';
import * as S from './expected-state.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'expected-state.mjs');
const AT = '2026-11-30T12:00:00.000Z';
const seed = () => S.seedDoc();
const seeded = () => C.apply({}, { op: 'seed', seed: seed(), why: 'first document', by: 'seed', source: 'seed' }, { at: AT }).state;
const refused = (fn, code) => assert.throws(fn, (e) => e instanceof C.ExpectedStateError && e.code === code);

test('the seed is today\'s state: only the Pipeline Autofixer runs, and it is protected', () => {
  const s = seed();
  assert.deepEqual(C.stateErrors(s), []);
  assert.deepEqual(s.sessions.map((e) => e.match), ['axf-pipeline-autofixer-*', 'axf-autofix-*']);
  assert.deepEqual(s.builds.map((e) => e.match), ['autofix-*']);
  assert.ok([...s.sessions, ...s.builds].every((e) => e.protected && e.why && e.by === 'seed'));
  assert.equal(s.store.key, 'builds/store.json'); assert.equal(s.store.where, 'axf-data'); assert.ok(s.store.expectedBuilds > 0);
  assert.equal(C.allowed(s, 'session', 'axf-pipeline-autofixer-run--rhonda', AT).allowed, true);
  assert.equal(C.allowed(s, 'session', 'axf-autofix-canary-20261130-005503--earl', AT).allowed, true);
  assert.equal(C.allowed(s, 'build', 'autofix-canary-20261130-005503', AT).allowed, true);
  assert.equal(C.isProtected(s, 'build', 'autofix-anything', AT), true);
  for (const name of ['axf-lander-fix-host--x', 'axf-some-old-build--amy', 'pipeline-autofixer', 'xaxf-pipeline-autofixer-1']) assert.equal(C.allowed(s, 'session', name, AT).allowed, false, name);
  assert.equal(C.allowed(s, 'build', 'some-old-landing-build', AT).allowed, false);
});

test('matching: exact names and * globs, nothing else is a pattern', () => {
  assert.ok(C.matches('a-b', 'a-b')); assert.ok(!C.matches('a-b', 'a-bc'));
  assert.ok(C.matches('axf-x--*', 'axf-x--gina')); assert.ok(!C.matches('axf-x--*', 'axf-xy--gina'));
  assert.ok(C.matches('*-canary-*', 'autofix-canary-1')); assert.ok(!C.matches('a.c', 'abc'));
  assert.ok(!C.matches('', 'x')); assert.ok(!C.matches('x', ''));
});

test('allow and disallow: who, when and why on the entry and on the history line, word for word', () => {
  const { state, entry } = C.apply(seeded(), { op: 'allow', items: [{ kind: 'build', match: 'my-build' }, { kind: 'session', match: 'axf-my-build--*' }], why: 'Brett queued my-build from the console', by: 'dispatcher', source: 'dispatcher', session: 'axf-x', build: 'my-build', said: 'expected-state launch my-build --why "Brett queued my-build from the console"' }, { at: AT });
  assert.equal(state.rev, 2); assert.equal(state.updatedBy, 'dispatcher');
  const b = state.builds.find((e) => e.match === 'my-build');
  assert.deepEqual({ why: b.why, by: b.by, at: b.at, protected: b.protected }, { why: 'Brett queued my-build from the console', by: 'dispatcher', at: AT, protected: false });
  assert.equal(entry.$axf, C.CHANGE_FRAME); assert.equal(entry.rev, 2); assert.equal(entry.source, 'dispatcher');
  assert.equal(entry.said, 'expected-state launch my-build --why "Brett queued my-build from the console"');
  assert.deepEqual(entry.added, [{ kind: 'build', match: 'my-build' }, { kind: 'session', match: 'axf-my-build--*' }]);
  assert.equal(C.allowed(state, 'session', 'axf-my-build--gina', AT).allowed, true);
  assert.match(C.describe(entry), /rev 2 .* dispatcher · allow: allowed build my-build, session axf-my-build--\* · why: Brett queued/);

  const off = C.apply(state, { op: 'disallow', kind: 'build', match: 'my-build', why: 'landed', by: 'lander' }, { at: AT });
  assert.deepEqual(off.entry.removed, [{ kind: 'build', match: 'my-build' }]);
  assert.equal(C.allowed(off.state, 'build', 'my-build', AT).allowed, false);
  refused(() => C.apply(off.state, { op: 'disallow', kind: 'build', match: 'my-build', why: 'again', by: 'x' }, { at: AT }), 'not_found');
});

test('a change without who or why, a bad name and a bare * are refused', () => {
  const s = seeded();
  refused(() => C.apply(s, { op: 'allow', kind: 'build', match: 'x', by: 'me' }, { at: AT }), 'invalid');
  refused(() => C.apply(s, { op: 'allow', kind: 'build', match: 'x', why: 'because' }, { at: AT }), 'invalid');
  refused(() => C.apply(s, { op: 'allow', kind: 'build', match: '*', why: 'everything', by: 'me' }, { at: AT }), 'invalid');
  refused(() => C.apply(s, { op: 'allow', kind: 'build', match: 'a b; rm', why: 'because', by: 'me' }, { at: AT }), 'invalid');
  refused(() => C.apply(s, { op: 'allow', kind: 'cron', match: 'x', why: 'because', by: 'me' }, { at: AT }), 'invalid');
  refused(() => C.apply(s, { op: 'nope', why: 'because', by: 'me' }, { at: AT }), 'invalid');
  refused(() => C.apply(s, { op: 'allow', kind: 'build', match: 'x', until: 'tomorrowish', why: 'because', by: 'me' }, { at: AT }), 'invalid');
});

test('the Pipeline Autofixer is never taken off: disallow, allow-over and replace all leave it', () => {
  const s = seeded();
  refused(() => C.apply(s, { op: 'disallow', kind: 'session', match: 'axf-pipeline-autofixer-*', why: 'stop it', by: 'x' }, { at: AT }), 'protected');
  refused(() => C.apply(s, { op: 'allow', kind: 'build', match: 'autofix-*', until: '1m', why: 'shorten it', by: 'x' }, { at: AT }), 'protected');
  const r = C.apply(s, { op: 'replace', sessions: [{ match: 'axf-other--*' }], builds: [], why: 'new list', by: 'x' }, { at: AT });
  assert.deepEqual(r.state.sessions.map((e) => e.match), ['axf-pipeline-autofixer-*', 'axf-autofix-*', 'axf-other--*']);
  assert.deepEqual(r.state.builds.map((e) => e.match), ['autofix-*']);
  assert.equal(r.state.sessions[2].protected, false);
  const fake = C.apply(s, { op: 'replace', builds: [{ match: 'mine', protected: true }], why: 'sneak a protected one in', by: 'x' }, { at: AT });
  assert.equal(fake.state.builds.find((e) => e.match === 'mine').protected, false);
});

test('until: an entry allows nothing once it ran out and leaves with the next change', () => {
  const s = C.apply(seeded(), { op: 'allow', kind: 'build', match: 'short', until: '30m', why: 'a quick one', by: 'x' }, { at: AT }).state;
  assert.equal(s.builds.at(-1).until, '2026-11-30T12:30:00.000Z');
  assert.equal(C.allowed(s, 'build', 'short', '2026-11-30T12:29:00.000Z').allowed, true);
  const late = C.allowed(s, 'build', 'short', '2026-11-30T12:31:00.000Z');
  assert.equal(late.allowed, false); assert.match(late.reason, /ran out/);
  assert.deepEqual(C.summary(s, '2026-11-30T13:00:00.000Z').builds, ['autofix-*']);
  const next = C.apply(s, { op: 'allow', kind: 'build', match: 'other', why: 'next', by: 'x' }, { at: '2026-11-30T13:00:00.000Z' });
  assert.deepEqual(next.entry.expired, [{ kind: 'build', match: 'short', until: '2026-11-30T12:30:00.000Z' }]);
  assert.deepEqual(next.state.builds.map((e) => e.match), ['autofix-*', 'other']);
  assert.equal(C.untilOf('2d', AT), '2026-12-02T12:00:00.000Z'); assert.equal(C.untilOf('', AT), '');
});

test('the store: expected count, tolerance and the jump check', () => {
  const s = C.apply(seeded(), { op: 'store', expectedBuilds: 100, tolerance: 10, why: 'counted', by: 'x' }, { at: AT });
  assert.deepEqual(s.entry.store.after, { key: 'builds/store.json', where: 'axf-data', mode: 'cutover', expectedBuilds: 100, tolerance: 10 });
  assert.equal(C.storeCheck(s.state, 108).ok, true);
  const jump = C.storeCheck(s.state, 1100);
  assert.deepEqual({ ok: jump.ok, delta: jump.delta, expected: jump.expected }, { ok: false, delta: 1000, expected: 100 });
  assert.equal(C.storeCheck(s.state, 80).ok, false);
  refused(() => C.apply(s.state, { op: 'store', expectedBuilds: 100, why: 'same', by: 'x' }, { at: AT }), 'unchanged');
  refused(() => C.apply(s.state, { op: 'store', expectedBuilds: -4, why: 'bad', by: 'x' }, { at: AT }), 'invalid');
});

test('reset puts the seed back; unknown fields of a newer writer survive', () => {
  const s = C.apply({ ...seeded(), units: [{ match: 'axf-watchdog.timer' }] }, { op: 'allow', kind: 'build', match: 'x', why: 'because', by: 'me' }, { at: AT }).state;
  assert.deepEqual(s.units, [{ match: 'axf-watchdog.timer' }]);
  const r = C.apply(s, { op: 'reset', seed: seed(), why: 'only the autofixer again', by: 'me' }, { at: AT });
  assert.deepEqual(r.entry.removed, [{ kind: 'build', match: 'x' }]);
  assert.deepEqual(r.state.builds.map((e) => e.match), ['autofix-*']);
  refused(() => C.apply(s, { op: 'seed', seed: seed(), why: 'seed twice', by: 'me' }, { at: AT }), 'unchanged');
});

const scratch = () => mkdtempSync(join(tmpdir(), 'axf-expected-state-'));
const cli = (dir, args, env = {}) => spawnSync('node', [CLI, ...args], { encoding: 'utf8', env: { ...process.env, AXF_EXPECTED_STATE_DIR: dir, AXF_EXPECTED_STATE_COUNT: '1200', AXF_SESSION: 'axf-test--amy', AXF_BUILD_ID: 'test-build', TMUX: '', ...env } });

test('the command: reads answer with the seed before a file exists, the first change seeds it', () => {
  const dir = scratch();
  const get = JSON.parse(cli(dir, ['get', '--json']).stdout);
  assert.equal(get.seeded, false); assert.deepEqual(get.summary.builds, ['autofix-*']); assert.ok(!existsSync(join(dir, 'state.json')));
  assert.equal(cli(dir, ['check', 'build', 'old-landing-build']).status, 3);
  assert.equal(cli(dir, ['check', 'session', 'axf-pipeline-autofixer-run--rhonda']).status, 0);

  const launch = cli(dir, ['launch', 'my-build', '--why', 'Brett queued it', '--json']);
  assert.equal(launch.status, 0, launch.stderr);
  const out = JSON.parse(launch.stdout);
  assert.equal(out.state.rev, 2); assert.equal(out.entry.by, 'axf-test--amy'); assert.equal(out.entry.build, 'test-build');
  assert.equal(out.entry.said, 'expected-state launch my-build --why "Brett queued it"');
  assert.equal(cli(dir, ['check', 'session', 'axf-my-build--gina']).status, 0);
  assert.equal(statSync(join(dir, 'state.json')).mode & 0o777, 0o664);

  const hist = JSON.parse(cli(dir, ['history', '--json']).stdout).history;
  assert.deepEqual(hist.map((e) => [e.rev, e.op, e.by]), [[2, 'allow', 'axf-test--amy'], [1, 'seed', 'seed']]);
  assert.equal(readFileSync(join(dir, 'history.jsonl'), 'utf8').trim().split('\n').length, 2);
});

test('the command: refusals keep the file as it was and say why', () => {
  const dir = scratch();
  assert.equal(cli(dir, ['seed', '--why', 'first']).status, 0);
  const before = readFileSync(join(dir, 'state.json'), 'utf8');
  const noWhy = cli(dir, ['allow', 'build', 'x']);
  assert.equal(noWhy.status, 2); assert.match(noWhy.stderr, /say why/);
  const prot = cli(dir, ['disallow', 'session', 'axf-pipeline-autofixer-*', '--why', 'stop the autofixer', '--json']);
  assert.equal(prot.status, 3); assert.equal(JSON.parse(prot.stdout).code, 'protected');
  assert.equal(cli(dir, ['reset', '--why', 'back']).status, 3);
  assert.equal(cli(dir, ['nonsense']).status, 2);
  assert.equal(readFileSync(join(dir, 'state.json'), 'utf8'), before);
  assert.equal(JSON.parse(cli(dir, ['seed', '--why', 'again', '--json']).stdout).unchanged, true);
});

test('the command: store --sync counts the live store; finish and reset; --by and --source are kept', () => {
  const dir = scratch();
  const sync = JSON.parse(cli(dir, ['store', '--sync', '--tolerance', '40', '--why', 'counted the live store', '--by', 'dispatcher', '--source', 'dispatcher', '--json']).stdout);
  assert.deepEqual([sync.state.store.expectedBuilds, sync.state.store.tolerance, sync.entry.by, sync.entry.source], [1200, 40, 'dispatcher', 'dispatcher']);
  assert.equal(cli(dir, ['launch', 'b1', '--why', 'queued by Brett', '--until', '2h']).status, 0);
  assert.equal(cli(dir, ['finish', 'b1', '--why', 'landed']).status, 0);
  assert.equal(cli(dir, ['check', 'build', 'b1']).status, 3);
  cli(dir, ['allow', 'session', 'axf-manual', 'build', 'b2', '--why', 'two at once']);
  const reset = JSON.parse(cli(dir, ['reset', '--why', 'only the autofixer', '--confirm', '--json']).stdout);
  assert.deepEqual(reset.summary.sessions, ['axf-pipeline-autofixer-*', 'axf-autofix-*']);
  assert.deepEqual(reset.entry.removed, [{ kind: 'session', match: 'axf-manual' }, { kind: 'build', match: 'b2' }]);
});

test('the command: writers at the same time each get their own revision, none is lost', async () => {
  const dir = scratch();
  cli(dir, ['seed', '--why', 'first']);
  const { spawn } = await import('node:child_process');
  const env = { ...process.env, AXF_EXPECTED_STATE_DIR: dir, AXF_SESSION: 'axf-test--amy', TMUX: '' };
  const writer = (i) => new Promise((done, fail) => {
    spawn('node', [CLI, 'allow', 'build', `b${i}`, '--why', `writer ${i}`], { env, stdio: 'ignore' }).on('exit', (c) => (c === 0 ? done() : fail(new Error(`writer ${i} exit ${c}`))));
  });
  await Promise.all(Array.from({ length: 8 }, (_, i) => writer(i)));
  const s = S.load({ dir }).state;
  assert.equal(s.rev, 9); assert.equal(s.builds.length, 9);
  assert.deepEqual(S.history({ dir }).map((e) => e.rev), [9, 8, 7, 6, 5, 4, 3, 2, 1]);
});

test('the console path: `api <op>` takes the request on stdin and always answers in JSON', () => {
  const dir = scratch();
  const api = (op, body) => JSON.parse(execFileSync('node', [CLI, 'api', op], { input: JSON.stringify(body), encoding: 'utf8', env: { ...process.env, AXF_EXPECTED_STATE_DIR: dir, TMUX: '' }, stdio: ['pipe', 'pipe', 'ignore'] }));
  const r = api('launch', { build: 'b9', why: 'from the console', by: 'console:brett', said: 'POST /expected-state/launch {"build":"b9"}' });
  assert.deepEqual([r.ok, r.entry.by, r.entry.source, r.entry.said], [true, 'console:brett', 'api', 'POST /expected-state/launch {"build":"b9"}']);
  assert.equal(api('check', { kind: 'build', name: 'b9' }).allowed, true);
  const bad = spawnSync('node', [CLI, 'api', 'allow'], { input: '{"kind":"build","match":"x"}', encoding: 'utf8', env: { ...process.env, AXF_EXPECTED_STATE_DIR: dir, TMUX: '' } });
  assert.deepEqual([bad.status, JSON.parse(bad.stdout).code], [2, 'invalid']);
});
