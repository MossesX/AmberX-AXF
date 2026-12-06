/**
 * expected-state@1: the contract (expected-state-core.mjs) and the command (expected-state.mjs) on a scratch folder.
 *
 *   node --test deploy/expected-state/expected-state.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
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

// One build ID (Brett, Nov 30 2026; framework/spec/BUILD-ID.md): the hand-kept allowed lists are gone. The document keeps
// only the store reference; what may run is read from the builds store (watchdog-core.mjs ownerOf / isOpen).
test('the seed keeps no list: only the store reference; the Pipeline Autofixer is guarded in code, not by an entry', () => {
  const s = seed();
  assert.deepEqual(C.stateErrors(s), []);
  assert.deepEqual(s.sessions, []); assert.deepEqual(s.builds, []);
  assert.equal(s.store.key, 'builds/store.json'); assert.equal(s.store.where, 'axf-data'); assert.ok(s.store.expectedBuilds > 0);
  assert.deepEqual(C.summary(s, AT).protected, []);
});

test('matching: exact names and * globs, nothing else is a pattern', () => {
  assert.ok(C.matches('a-b', 'a-b')); assert.ok(!C.matches('a-b', 'a-bc'));
  assert.ok(C.matches('axf-x--*', 'axf-x--gina')); assert.ok(!C.matches('axf-x--*', 'axf-xy--gina'));
  assert.ok(C.matches('*-canary-*', 'autofix-canary-1')); assert.ok(!C.matches('a.c', 'abc'));
  assert.ok(!C.matches('', 'x')); assert.ok(!C.matches('x', ''));
});

test('the list ops are retired: allow, disallow and replace are refused with the reason, and nothing changes', () => {
  const s = seeded();
  for (const change of [{ op: 'allow', kind: 'build', match: 'my-build' }, { op: 'allow', items: [{ kind: 'session', match: 'axf-my-build--*' }] }, { op: 'disallow', kind: 'build', match: 'my-build' },
    { op: 'replace', sessions: [{ match: 'axf-other--*' }], builds: [] }]) {
    assert.throws(() => C.apply(s, { ...change, why: 'put it on the list', by: 'dispatcher' }, { at: AT }), (e) => e instanceof C.ExpectedStateError && e.code === 'retired' && /judges by the builds store/.test(e.message), change.op);
  }
  assert.deepEqual(C.LIST_OPS, ['allow', 'disallow', 'replace']);
});

test('a change without who or why and an unknown op are refused', () => {
  const s = seeded();
  refused(() => C.apply(s, { op: 'store', expectedBuilds: 5, by: 'me' }, { at: AT }), 'invalid');
  refused(() => C.apply(s, { op: 'store', expectedBuilds: 5, why: 'because' }, { at: AT }), 'invalid');
  refused(() => C.apply(s, { op: 'nope', why: 'because', by: 'me' }, { at: AT }), 'invalid');
  assert.equal(C.untilOf('2d', AT), '2026-12-02T12:00:00.000Z'); assert.equal(C.untilOf('', AT), '');
});

test('an older document that still carries entries is read as it is; they allow nothing any more (the watchdog does not read them)', () => {
  const old = C.normState({ rev: 7, sessions: [{ match: 'axf-old--*', why: 'kept by hand', by: 'x', at: AT }], builds: [{ match: 'old-build', why: 'kept by hand', by: 'x', at: AT }] }, AT);
  assert.deepEqual(old.sessions.map((e) => e.match), ['axf-old--*']);
  const r = C.apply(old, { op: 'reset', seed: seed(), why: 'drop the hand-kept lists', by: 'me' }, { at: AT });
  assert.deepEqual(r.state.sessions, []); assert.deepEqual(r.state.builds, []);
  assert.deepEqual(r.entry.removed, [{ kind: 'session', match: 'axf-old--*' }, { kind: 'build', match: 'old-build' }]);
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
  const s = C.apply({ ...seeded(), units: [{ match: 'axf-watchdog.timer' }] }, { op: 'store', expectedBuilds: 9, why: 'because', by: 'me' }, { at: AT }).state;
  assert.deepEqual(s.units, [{ match: 'axf-watchdog.timer' }]);
  const r = C.apply(s, { op: 'reset', seed: seed(), why: 'the seed again', by: 'me' }, { at: AT });
  assert.equal(r.state.store.expectedBuilds, seed().store.expectedBuilds);
  refused(() => C.apply(s, { op: 'seed', seed: seed(), why: 'seed twice', by: 'me' }, { at: AT }), 'unchanged');
});

const scratch = () => mkdtempSync(join(tmpdir(), 'axf-expected-state-'));
const cli = (dir, args, env = {}) => spawnSync('node', [CLI, ...args], { encoding: 'utf8', env: { ...process.env, AXF_EXPECTED_STATE_DIR: dir, AXF_EXPECTED_STATE_COUNT: '1200', AXF_SESSION: 'axf-test--amy', AXF_BUILD_ID: 'test-build', TMUX: '', ...env } });

const OBSERVED = { sessions: [], processes: [], storeCount: 3, builds: [{ id: 'open-build', status: 'building', pr: '#77' }, { id: 'done-build', status: 'landed' }, { id: 'refused-build', status: 'rejected' }] };
const withBuilds = (dir) => { const f = join(dir, 'observed.json'); writeFileSync(f, JSON.stringify(OBSERVED)); return { AXF_EXPECTED_STATE_OBSERVED: f }; };

test('the command: check answers from the builds store (an open build and its sessions may run; nothing else; the Autofixer always)', () => {
  const dir = scratch(); const env = withBuilds(dir);
  const check = (kind, name) => cli(dir, ['check', kind, name, '--json'], env);
  const yes = (kind, name) => { const r = check(kind, name); assert.equal(r.status, 0, `${kind} ${name}: ${r.stdout}${r.stderr}`); return JSON.parse(r.stdout); };
  const no = (kind, name) => { const r = check(kind, name); assert.equal(r.status, 3, `${kind} ${name}: ${r.stdout}`); return JSON.parse(r.stdout); };
  assert.equal(yes('build', 'open-build').reason, 'an open build (building)');
  assert.equal(yes('session', 'axf-open-build--gina').build, 'open-build');
  assert.equal(yes('session', 'axf-open-build-s3--amy').build, 'open-build');
  assert.equal(yes('session', 'axf-lander-fix-pr77-1--lenny').build, 'open-build');
  assert.match(yes('session', 'axf-pipeline-autofixer-run--rhonda').reason, /never touched/);
  assert.match(yes('session', 'axf-autofix-canary-20261130-005503--earl').reason, /never touched/);
  // standing sessions (the one true list): the overnight check-in belongs to no build and may run (Dec 5 2026: it was
  // refused here on every run, "no build has the ID claude-loop"); a look-alike is still refused
  const loop = yes('session', 'axf-claude-loop--joey');
  assert.deepEqual([loop.standing, loop.build], ['claude-loop', '']); assert.match(loop.reason, /a standing session: claude-loop/);
  assert.equal(yes('session', 'axf-claude-loop--joey-031500').standing, 'claude-loop');
  assert.match(no('session', 'axf-claude-loop-fix--joey').reason, /no build has the ID "claude-loop-fix"/);
  assert.match(no('build', 'claude-loop').reason, /no build has this ID/);
  assert.match(no('build', 'done-build').reason, /landed/); assert.match(no('build', 'refused-build').reason, /rejected/); assert.match(no('build', 'never-heard-of').reason, /no build has this ID/);
  assert.match(no('session', 'axf-done-build--amy').reason, /its build done-build is landed/);
  assert.match(no('session', 'axf-some-old-thing--x').reason, /no build has the ID "some-old-thing"/);
  assert.ok(!existsSync(join(dir, 'state.json')), 'a read writes nothing');
});

test('the command: the list commands are refused with the reason and keep the file as it was', () => {
  const dir = scratch();
  assert.equal(cli(dir, ['seed', '--why', 'first']).status, 0);
  const before = readFileSync(join(dir, 'state.json'), 'utf8');
  assert.equal(statSync(join(dir, 'state.json')).mode & 0o777, 0o664);
  for (const args of [['allow', 'build', 'x', '--why', 'because'], ['disallow', 'session', 'axf-pipeline-autofixer-*', '--why', 'stop the autofixer'], ['launch', 'my-build', '--why', 'Brett queued it'], ['finish', 'my-build', '--why', 'landed']]) {
    const r = cli(dir, [...args, '--json']);
    assert.equal(r.status, 3, `${args[0]}: ${r.stdout}${r.stderr}`); assert.equal(JSON.parse(r.stdout).code, 'retired'); assert.match(r.stderr, /allowed lists were removed/);
  }
  assert.equal(cli(dir, ['reset', '--why', 'back']).status, 3);
  assert.equal(cli(dir, ['nonsense']).status, 2);
  assert.equal(readFileSync(join(dir, 'state.json'), 'utf8'), before);
  assert.equal(JSON.parse(cli(dir, ['seed', '--why', 'again', '--json']).stdout).unchanged, true);
  const get = JSON.parse(cli(dir, ['get', '--json']).stdout);
  assert.deepEqual([get.summary.sessions, get.summary.builds], [[], []]);
  assert.match(cli(dir, ['get']).stdout, /read from the builds store/);
});

test('the command: store --sync counts the live store; reset; --by and --source are kept; history says who and why', () => {
  const dir = scratch();
  const sync = JSON.parse(cli(dir, ['store', '--sync', '--tolerance', '40', '--why', 'counted the live store', '--by', 'dispatcher', '--source', 'dispatcher', '--json']).stdout);
  assert.deepEqual([sync.state.store.expectedBuilds, sync.state.store.tolerance, sync.entry.by, sync.entry.source], [1200, 40, 'dispatcher', 'dispatcher']);
  assert.equal(sync.entry.said, 'expected-state store --sync --tolerance 40 --why "counted the live store" --by dispatcher --source dispatcher');
  const reset = JSON.parse(cli(dir, ['reset', '--why', 'the seed again', '--confirm', '--json']).stdout);
  assert.deepEqual([reset.summary.sessions, reset.summary.builds], [[], []]);
  const hist = JSON.parse(cli(dir, ['history', '--json']).stdout).history;
  assert.deepEqual(hist.map((e) => [e.rev, e.op]), [[3, 'reset'], [2, 'store'], [1, 'seed']]);
  assert.equal(readFileSync(join(dir, 'history.jsonl'), 'utf8').trim().split('\n').length, 3);
});

test('the command: writers at the same time each get their own revision, none is lost', async () => {
  const dir = scratch();
  cli(dir, ['seed', '--why', 'first']);
  const { spawn } = await import('node:child_process');
  const env = { ...process.env, AXF_EXPECTED_STATE_DIR: dir, AXF_SESSION: 'axf-test--amy', TMUX: '' };
  const writer = (i) => new Promise((done, fail) => {
    spawn('node', [CLI, 'store', '--expected', String(100 + i), '--why', `writer ${i}`], { env, stdio: 'ignore' }).on('exit', (c) => (c === 0 ? done() : fail(new Error(`writer ${i} exit ${c}`))));
  });
  await Promise.all(Array.from({ length: 8 }, (_, i) => writer(i)));
  const s = S.load({ dir }).state;
  assert.equal(s.rev, 9);
  assert.deepEqual(S.history({ dir }).map((e) => e.rev), [9, 8, 7, 6, 5, 4, 3, 2, 1]);
});

test('the console path: `api <op>` takes the request on stdin and always answers in JSON', () => {
  const dir = scratch(); const extra = withBuilds(dir);
  const env = { ...process.env, AXF_EXPECTED_STATE_DIR: dir, TMUX: '', ...extra };
  const api = (op, body) => JSON.parse(execFileSync('node', [CLI, 'api', op], { input: JSON.stringify(body), encoding: 'utf8', env, stdio: ['pipe', 'pipe', 'ignore'] }));
  const r = api('store', { expectedBuilds: 42, why: 'from the console', by: 'console:brett', said: 'POST /expected-state/store {"expectedBuilds":42}' });
  assert.deepEqual([r.ok, r.entry.by, r.entry.source, r.entry.said], [true, 'console:brett', 'api', 'POST /expected-state/store {"expectedBuilds":42}']);
  assert.equal(api('check', { kind: 'build', name: 'open-build' }).allowed, true);
  assert.equal(api('check', { kind: 'session', name: 'axf-nobody--x' }).allowed, false);
  const retired = spawnSync('node', [CLI, 'api', 'launch'], { input: '{"build":"b9","why":"from the console","by":"console:brett"}', encoding: 'utf8', env });
  assert.deepEqual([retired.status, JSON.parse(retired.stdout).code], [3, 'retired']);
  const bad = spawnSync('node', [CLI, 'api', 'store'], { input: '{"expectedBuilds":5}', encoding: 'utf8', env });
  assert.deepEqual([bad.status, JSON.parse(bad.stdout).code], [2, 'invalid']);
});

test('the command: a standing session may run even when the builds store cannot be read', () => {
  const dir = scratch(); const f = join(dir, 'observed.json');
  writeFileSync(f, JSON.stringify({ sessions: [], processes: [], storeCount: null, storeError: 'the store is away', builds: [] }));
  const env = { AXF_EXPECTED_STATE_OBSERVED: f };
  const ok = cli(dir, ['check', 'session', 'axf-claude-loop--joey'], env);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr); assert.match(ok.stdout, /may run \(a standing session: claude-loop/);
  assert.equal(cli(dir, ['check', 'session', 'axf-some-build--joey'], env).status, 4, 'anything else waits for the store');
  assert.match(cli(dir, ['get'], env).stdout, /standing sessions .*axf-claude-loop--<agent>/);
});
