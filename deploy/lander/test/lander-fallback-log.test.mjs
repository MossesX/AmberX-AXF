// Landing fallback, the attempt log: attempts on the build's record (a stubbed store, and the real builds store on a temp file), one pipeline log line each.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIELD, LOG_EVENT, MAX_ATTEMPTS, REASONS, STAGES, appendAttempt, attemptProblems, listAttempts, makeStore, readFallback, recordAttempt } from '../lander-fallback-log.mjs';

const clone = (v) => JSON.parse(JSON.stringify(v));
const tmp = () => mkdtempSync(join(tmpdir(), 'lander-fallback-log-'));
const linesOf = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

/** A store over a list in memory, with the seam's two calls. */
function stubStore(builds = [{ id: 'b1', title: 'Build one', status: 'build-complete', steps: [] }]) {
  const list = clone(builds); const writes = [];
  return {
    list, writes,
    read: (id) => clone(list.find((b) => b.id === id) ?? null),
    update(id, fn, note) { const b = list.find((x) => x.id === id); if (!b) return null; fn(b); writes.push({ id, note }); return clone(b); },
  };
}
/** A clock that moves one second a call. */
function clock(start = '2026-11-29T10:00:00.000Z') { let t = Date.parse(start) - 1000; return () => new Date((t += 1000)).toISOString(); }
const attempt = (more = {}) => ({ reason: 'empty-lander-pr', stage: 'combine', ok: true, branch: 'land/b1', ...more });
const setup = (builds) => { const store = stubStore(builds); const logFile = join(tmp(), 'pipeline', 'log.jsonl'); return { store, logFile, opts: { store, logFile, now: clock() } }; };

test('an attempt is appended to the build under landerFallback', async () => {
  const { store, opts } = setup();
  const r = await recordAttempt('b1', attempt({ stage: 'pr', ok: false, prNumber: 961, prUrl: 'https://example.test/pull/961', ci: 'failed', error: 'CI is red' }), opts);
  assert.equal(r.ok, true, r.why);
  assert.deepEqual(r.attempt, { n: 1, at: '2026-11-29T10:00:00.000Z', reason: 'empty-lander-pr', stage: 'pr', ok: false, branch: 'land/b1', prNumber: 961, prUrl: 'https://example.test/pull/961', ci: 'failed', error: 'CI is red' });
  assert.deepEqual(store.list[0][FIELD], { attempts: [r.attempt], lastAt: '2026-11-29T10:00:00.000Z', landed: false });
  assert.deepEqual(r.landerFallback, store.list[0][FIELD]);
  assert.equal(store.list[0].status, 'build-complete', 'nothing else on the build is touched');
  assert.deepEqual(await listAttempts('b1', { store }), [r.attempt]);
});

test('optional fields are left out when they hold nothing; conflicts are kept as a list', async () => {
  const { opts } = setup();
  const plain = await recordAttempt('b1', attempt({ prNumber: 0, prUrl: '', ci: '', conflicts: [], error: '' }), opts);
  assert.deepEqual(Object.keys(plain.attempt), ['n', 'at', 'reason', 'stage', 'ok', 'branch']);
  const clash = await recordAttempt('b1', attempt({ stage: 'conflict', ok: false, conflicts: ['a.txt', '', 'docs/b.md'], junk: 'not kept' }), opts);
  assert.deepEqual(clash.attempt.conflicts, ['a.txt', 'docs/b.md']);
  assert.equal('junk' in clash.attempt, false);
});

test('attempts are numbered from 1 in order; the number given by the caller is not read', async () => {
  const { store, opts } = setup();
  for (const stage of ['combine', 'push', 'pr']) await recordAttempt('b1', attempt({ stage, n: 40 }), opts);
  const list = await listAttempts('b1', { store });
  assert.deepEqual(list.map((a) => a.n), [1, 2, 3]);
  assert.deepEqual(list.map((a) => a.stage), ['combine', 'push', 'pr']);
  assert.deepEqual(list.map((a) => a.at), ['2026-11-29T10:00:00.000Z', '2026-11-29T10:00:01.000Z', '2026-11-29T10:00:02.000Z']);
  assert.equal(store.list[0][FIELD].lastAt, '2026-11-29T10:00:02.000Z');
});

test('the time of the caller is kept when it is an ISO time', async () => {
  const { opts } = setup();
  assert.equal((await recordAttempt('b1', attempt({ at: '2026-11-28T08:00:00.000Z' }), opts)).attempt.at, '2026-11-28T08:00:00.000Z');
  assert.equal((await recordAttempt('b1', attempt({ at: 'yesterday' }), opts)).attempt.at, '2026-11-29T10:00:01.000Z');
});

test('each build numbers its own attempts', async () => {
  const { store, opts } = setup([{ id: 'b1', steps: [] }, { id: 'b2', steps: [] }]);
  await recordAttempt('b1', attempt(), opts); await recordAttempt('b1', attempt(), opts);
  const r = await recordAttempt('b2', attempt({ branch: 'land/b2' }), opts);
  assert.equal(r.attempt.n, 1);
  assert.equal((await listAttempts('b1', { store })).length, 2);
  assert.equal((await listAttempts('b2', { store })).length, 1);
});

test('the list is capped at the latest 50 and the numbering goes on', async () => {
  const { store, logFile, opts } = setup();
  for (let i = 0; i < MAX_ATTEMPTS + 7; i += 1) assert.equal((await recordAttempt('b1', attempt({ error: `try ${i + 1}`, ok: false }), opts)).ok, true);
  const list = await listAttempts('b1', { store });
  assert.equal(MAX_ATTEMPTS, 50);
  assert.equal(list.length, 50);
  assert.deepEqual([list[0].n, list.at(-1).n], [8, 57]);
  assert.equal(list[0].error, 'try 8');
  assert.equal((await recordAttempt('b1', attempt(), opts)).attempt.n, 58);
  assert.equal(linesOf(logFile).length, 58, 'the pipeline log keeps every line');
});

test('landed turns true with a landed attempt that went through, and stays', async () => {
  const { store, opts } = setup();
  await recordAttempt('b1', attempt({ stage: 'merge', ok: false, error: 'main is held' }), opts);
  assert.equal(store.list[0][FIELD].landed, false);
  await recordAttempt('b1', attempt({ stage: 'landed', ok: false, error: 'the store refused the status' }), opts);
  assert.equal(store.list[0][FIELD].landed, false, 'a landed stage that failed is not a landing');
  await recordAttempt('b1', attempt({ stage: 'landed', ok: true, prNumber: 970, ci: 'passed' }), opts);
  assert.equal(store.list[0][FIELD].landed, true);
  await recordAttempt('b1', attempt({ stage: 'combine', ok: false }), opts);
  assert.equal(store.list[0][FIELD].landed, true);
  assert.deepEqual(await readFallback('b1', { store }), store.list[0][FIELD]);
});

test('an unknown build: nothing is written, nothing is logged, nothing throws', async () => {
  const { store, logFile, opts } = setup();
  const r = await recordAttempt('nope', attempt(), opts);
  assert.deepEqual(r, { ok: false, attempt: null, landerFallback: null, logged: false, why: 'no build nope' });
  assert.equal(FIELD in store.list[0], false);
  assert.equal(store.writes.length, 0);
  assert.deepEqual(linesOf(logFile), []);
  assert.deepEqual(await listAttempts('nope', { store }), []);
  assert.equal(await readFallback('nope', { store }), null);
  assert.equal((await recordAttempt('', attempt(), opts)).why, 'no build id');
});

test('an attempt with an unknown reason or stage, or no ok, is refused', async () => {
  const { store, logFile, opts } = setup();
  for (const bad of [attempt({ reason: 'felt-like-it' }), attempt({ stage: 'deploy' }), attempt({ ok: 'yes' }), null, []]) {
    const r = await recordAttempt('b1', bad, opts);
    assert.equal(r.ok, false);
    assert.match(r.why, /^not an attempt: /);
  }
  assert.equal(store.writes.length, 0);
  assert.deepEqual(linesOf(logFile), []);
  for (const reason of REASONS) for (const stage of STAGES) assert.deepEqual(attemptProblems({ reason, stage, ok: true }), []);
});

test('one line per attempt goes to the pipeline log', async () => {
  const { logFile, opts } = setup();
  await recordAttempt('b1', attempt({ reason: 'main-gate-refused', stage: 'conflict', ok: false, conflicts: ['a.txt'] }), opts);
  await recordAttempt('b1', attempt({ reason: 'main-gate-refused', stage: 'landed', ok: true, prNumber: 970, prUrl: 'https://example.test/pull/970', ci: 'skipped', at: '2026-11-29T09:00:00.000Z' }), opts);
  assert.deepEqual(linesOf(logFile), [
    { at: '2026-11-29T10:00:00.000Z', flow: 'pipeline-2', event: LOG_EVENT, build: 'b1', attempt: 1, attemptAt: '2026-11-29T10:00:00.000Z', reason: 'main-gate-refused', stage: 'conflict', ok: false, branch: 'land/b1', conflicts: ['a.txt'] },
    { at: '2026-11-29T10:00:01.000Z', flow: 'pipeline-2', event: LOG_EVENT, build: 'b1', attempt: 2, attemptAt: '2026-11-29T09:00:00.000Z', reason: 'main-gate-refused', stage: 'landed', ok: true, branch: 'land/b1', prNumber: 970, prUrl: 'https://example.test/pull/970', ci: 'skipped' },
  ]);
});

test('the pipeline log is a courtesy: a line that cannot be written does not fail the record', async () => {
  const { store } = setup();
  const r = await recordAttempt('b1', attempt(), { store, logFile: join('/dev/null', 'no', 'log.jsonl'), now: clock() });
  assert.deepEqual([r.ok, r.logged], [true, false]);
  assert.equal(store.list[0][FIELD].attempts.length, 1);
  const off = await recordAttempt('b1', attempt(), { store, logFile: false, now: clock() });
  assert.deepEqual([off.ok, off.logged, off.attempt.n], [true, false, 2]);
});

test('with no log file given the line goes to the pipeline directory', async () => {
  const { store } = setup(); const dir = tmp();
  const r = await recordAttempt('b1', attempt(), { store, now: clock(), env: { AXF_PIPELINE_DIR: dir } });
  assert.equal(r.logged, true);
  assert.equal(linesOf(join(dir, 'log.jsonl'))[0].event, LOG_EVENT);
});

test('a store that drops the field or throws comes back as not ok', async () => {
  const { logFile } = setup();
  const dropping = { read: () => ({ id: 'b1' }), update: (id, fn) => { fn({ id }); return { id }; } };
  const d = await recordAttempt('b1', attempt(), { store: dropping, logFile, now: clock() });
  assert.deepEqual([d.ok, d.why], [false, `the builds store did not keep ${FIELD} on b1`]);
  const broken = { read: () => { throw new Error('down'); }, update: () => { throw new Error('the store is locked'); } };
  const b = await recordAttempt('b1', attempt(), { store: broken, logFile, now: clock() });
  assert.deepEqual([b.ok, b.why], [false, 'store write failed: the store is locked']);
  assert.deepEqual(await listAttempts('b1', { store: broken }), []);
  assert.deepEqual(linesOf(logFile), []);
});

test('a record that is missing or broken reads as empty and is repaired by the next attempt', () => {
  for (const broken of [undefined, null, 'x', { attempts: 'none' }, { attempts: [null, 'x', []] }]) {
    const { record, attempt: a } = appendAttempt(broken, attempt(), { at: '2026-11-29T10:00:00.000Z' });
    assert.equal(a.n, 1);
    assert.deepEqual(record, { attempts: [a], lastAt: a.at, landed: false });
  }
});

test('the real builds store keeps the record on the build (a temp store file, no schema change)', async () => {
  const dir = tmp(); const was = { ...process.env };
  Object.assign(process.env, { AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_PIPELINE_DIR: join(dir, 'pipeline'), AXF_CREW_SAY: 'off' });
  try {
    const S = await import('../../../framework/cli/builds-store.mjs');
    if (S.storeMode() !== 'local' || S.tableOn()) return; // a host wired to a remote store: this check is for the file store only
    S.withStore((s) => { s.builds.push({ id: 'b1', title: 'Build one', flow: 'pipeline-2', status: 'build-complete', steps: [] }); return s; }, { by: 'test' });
    const store = await makeStore({ by: 'test' });
    const one = await recordAttempt('b1', attempt({ stage: 'conflict', ok: false, conflicts: ['a.txt'] }), { store });
    assert.equal(one.ok, true, one.why);
    const two = await recordAttempt('b1', attempt({ stage: 'landed', ok: true, prNumber: 970, ci: 'passed' }));
    assert.equal(two.ok, true, two.why);
    assert.deepEqual([one.attempt.n, two.attempt.n, two.logged], [1, 2, true]);
    const kept = S.readBuild('b1');
    assert.equal(kept.status, 'build-complete');
    assert.deepEqual(kept[FIELD].attempts.map((a) => [a.n, a.stage, a.ok]), [[1, 'conflict', false], [2, 'landed', true]]);
    assert.equal(kept[FIELD].landed, true);
    assert.deepEqual(await listAttempts('b1'), kept[FIELD].attempts);
    assert.equal(linesOf(join(dir, 'pipeline', 'log.jsonl')).length, 2);
    // a later write by anyone else leaves the record where it is
    S.withBuild('b1', (b) => { b.title = 'Build one, renamed'; }, { by: 'test' });
    assert.equal(S.readBuild('b1')[FIELD].attempts.length, 2);
    assert.deepEqual(await recordAttempt('nope', attempt(), { store }), { ok: false, attempt: null, landerFallback: null, logged: false, why: 'no build nope' });
  } finally { for (const k of ['AXF_BUILDS_STORE', 'AXF_PIPELINE_DIR', 'AXF_CREW_SAY']) { if (k in was) process.env[k] = was[k]; else delete process.env[k]; } }
});
