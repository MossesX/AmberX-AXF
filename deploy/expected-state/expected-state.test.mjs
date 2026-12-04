/**
 * expected-state@1: the contract (expected-state-core.mjs) and the command (expected-state.mjs) on a scratch folder.
 *
 *   node --test deploy/expected-state/expected-state.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as C from './expected-state-core.mjs';
import * as S from './expected-state.mjs';
import * as SW from './store-watch-core.mjs';
import * as SWIO from './store-watch.mjs';
import * as W from './watchdog-core.mjs';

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

// ---------------------------------------------------------------- the store watch (expected-state-store-watch@1)
// Every minute: a build row nobody asked for is quarantined, the writer that added it is named from the journal and
// stopped, Brett is told once, and the event is a row on the data store. An unreadable store stops nothing.

const idRecord = (id, origin = 'plan-studio') => ({ $axf: 'build-id-record@1', id, title: id, origin, via: origin === 'legacy' ? 'migration' : 'console', by: 'brett', at: AT, host: '', plan: id });
const row = (id, more = {}) => ({ id, title: id, status: 'pending', createdAt: AT, ...more });

test('store watch decisions: the first pass is a baseline; after it a row without a Plan Studio build ID is rogue', () => {
  const state = { store: { expectedBuilds: 0 } };
  const first = SW.decide({ state, rows: [row('old-one'), row('no-record-but-old')], known: null });
  assert.equal(first.baseline, true); assert.deepEqual(first.rogue, []); assert.deepEqual(first.known, ['old-one', 'no-record-but-old']);
  const d = SW.decide({ state, known: first.known, records: { 'asked-for': idRecord('asked-for'), 'let-through': idRecord('let-through', 'approved') },
    rows: [row('old-one'), row('no-record-but-old'), row('asked-for'), row('let-through'), row('nobody-asked'), row('Bad_ID'), row('autofix-canary-3'), row('fix-it', { title: 'Pipeline-Autofixer run' }), row('demo-walkthrough'), row('gone', { deleted: true }), row('parked', { status: 'rejected' })] });
  assert.deepEqual(d.rogue.map((r) => [r.row.id, r.reason]), [['nobody-asked', 'not-from-plan-studio'], ['Bad_ID', 'bad-format']]);
  assert.deepEqual(d.fresh.map((r) => r.id), ['asked-for', 'let-through', 'nobody-asked', 'Bad_ID']); // the autofixer's, the demo's, deleted and rejected rows are never judged
  // before the one-build-ID stamp no ID is judged (as the intake gate)
  assert.deepEqual(SW.decide({ state, known: [], rows: [row('nobody-asked')], migrated: false }).rogue, []);
});

test('store watch decisions: not in the expected state = past the count the document allows, newest first; a row a person asked for never is', () => {
  const state = { store: { expectedBuilds: 2, tolerance: 1 } };
  const records = Object.fromEntries(['a', 'b', 'c', 'old-1', 'old-2'].map((id) => [id, idRecord(id, id.startsWith('old') ? 'legacy' : 'plan-studio')]));
  const rows = [row('a'), row('b'), row('c', { createdAt: '2026-12-01T00:00:00.000Z' }), row('old-1', { createdAt: '2026-12-02T00:00:00.000Z' }), row('old-2', { createdAt: '2026-12-03T00:00:00.000Z' })];
  const d = SW.decide({ state, rows, known: ['a', 'b'], records });
  assert.equal(d.store.ok, false); assert.equal(d.store.actual, 5);
  assert.deepEqual(d.rogue.map((r) => [r.row.id, r.reason]), [['old-2', 'not-in-expected-state'], ['old-1', 'not-in-expected-state']]); // 5 where 3 are allowed: the two newest that nobody asked for
  assert.match(d.rogue[0].detail, /holds 5 builds; the expected state allows 2 \(±1\)/);
  assert.deepEqual(SW.decide({ state: { store: { expectedBuilds: 9 } }, rows, known: ['a', 'b'], records }).rogue, []);
});

test('store watch: the writer comes from the journal entry; the Pipeline Autofixer is never a stop target, nor are the expected-state units', () => {
  const w = SW.writerOf({ rev: 12, at: AT, by: 'rogue-writer', action: 'orchestrator:add' });
  assert.equal(w.found, true); assert.equal(w.launcher.key, 'unknown:rogue-writer'); assert.equal(SW.writerLine(w), 'rogue-writer (orchestrator:add, journal rev 12)');
  assert.deepEqual(SW.stopTargets(w, { sessions: ['axf-rogue-writer--gina', 'axf-rogue-writer', 'axf-other--gina', 'rogue-writer', 'axf-rogue-writer--me'], units: ['axf-rogue-writer.timer', 'axf-rogue-writer.service', 'axf-lander.timer'], self: 'axf-rogue-writer--me' }),
    { sessions: ['axf-rogue-writer--gina', 'axf-rogue-writer'], units: ['axf-rogue-writer.timer', 'axf-rogue-writer.service'] });
  assert.deepEqual(SW.stopTargets(SW.writerOf({ by: 'lander', action: 'lander' }), { units: ['axf-lander.timer', 'axf-lander.service', 'axf-expected-state-guard.timer'] }).units, ['axf-lander.timer', 'axf-lander.service']);
  for (const by of ['pipeline-autofixer', 'axf-autofix-canary-1--gina', 'autofix-canary-1']) {
    const p = SW.writerOf({ by, action: 'orchestrator:add' });
    assert.equal(p.protected, true, by);
    assert.deepEqual(SW.stopTargets(p, { sessions: [by, `axf-${by}--gina`], units: ['axf-pipeline-autofixer.service', 'axf-pipeline-autofixer.timer'] }), { sessions: [], units: [] });
  }
  assert.equal(SW.writerOf(null).found, false); assert.match(SW.writerLine(SW.writerOf(null)), /unknown writer/);
  assert.equal(SW.activeCheck({ mode: 'cutover' }, { key: 'builds/store.json', mode: 'local' }).ok, false);
  assert.equal(SW.activeCheck({ mode: 'cutover' }, { key: 'builds/store.json', mode: 'cutover' }).ok, true);
});

/** An in-memory data store (get / put / list) and a pass's outside calls, all recorded. */
function fakeIo(over = {}) {
  const db = new Map(); const did = { quarantined: [], killed: [], stopped: [], blocked: [], sent: [] };
  const fail = (code) => { throw Object.assign(new Error(code), { code }); };
  const io = {
    db, did, down: false,
    call(req) {
      if (io.down) fail('unavailable');
      if (req.op === 'get') return db.has(req.key) ? structuredClone(db.get(req.key)) : null;
      if (req.op === 'put') { const cur = db.get(req.key); if (cur && req.ifMatch !== cur.etag) fail(req.ifMatch ? 'conflict' : 'exists'); db.set(req.key, { data: structuredClone(req.data), etag: `${(cur?.n ?? 0) + 1}-x`, n: (cur?.n ?? 0) + 1, at: req.data.at }); return {}; }
      if (req.op === 'list') return { items: [...db].filter(([k]) => k.startsWith(`${req.ns}/${req.prefix}`)).map(([k, v]) => ({ path: k.slice(req.ns.length + 1), at: v.at, deleted: false })), next: '' };
      return fail('invalid_body');
    },
    rows: () => ({ rows: io.builds, migrated: true, key: 'builds/store.json', mode: 'cutover', scratch: false }),
    builds: [], recs: {},
    records: (ids) => new Map(ids.map((id) => [id, io.recs[id] ?? null])),
    addEntry: (id) => io.journal[id] ?? null, journal: {},
    quarantine(r, v) { did.quarantined.push([r.id, v.reason]); const b = io.builds.find((x) => x.id === r.id); const from = b.status; b.status = 'rejected'; return { ok: true, from }; },
    sessions: () => ['axf-rogue-writer--gina', 'axf-keeps-running--gina'], units: () => ['axf-rogue-writer.timer'],
    killSession(n) { did.killed.push(n); return { ok: true }; }, stopUnit(u) { did.stopped.push(u); return { ok: true }; },
    block(c) { did.blocked.push(`${c.launcher.key}|${c.thing}`); return 'block-1'; },
    send(a) { did.sent.push(a); return { sent: true, key: a.key }; }, self: () => '',
    ...over,
  };
  return io;
}
const watchDir = (dryRun = false) => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-sw-'));
  S.commit({ op: 'seed', why: 'first document', by: 'seed', source: 'seed' }, { dir, at: AT });
  writeFileSync(join(dir, 'watchdog-settings.json'), JSON.stringify({ dryRun }));
  return dir;
};

test('store watch pass: a seeded rogue row is quarantined, its writer stopped, Brett told once, the event a data-store row', async () => {
  const dir = watchDir(); const io = fakeIo(); const env = { AXF_EXPECTED_STATE_NOW: '2026-12-04T10:00:00.000Z' };
  io.builds = [row('asked-for')]; io.recs = { 'asked-for': idRecord('asked-for') };
  const base = await SWIO.pass({ env, dir, io });
  assert.equal(base.baseline, true); assert.deepEqual(base.events, []); assert.deepEqual(io.did.sent, []);
  // the rogue row, an autofixer row and a row a person asked for land in the same minute
  io.builds.push(row('nobody-asked'), row('autofix-canary-9'), row('second-asked')); io.recs['second-asked'] = idRecord('second-asked');
  io.journal['nobody-asked'] = { rev: 41, at: AT, by: 'rogue-writer', action: 'orchestrator:add' };
  const r = await SWIO.pass({ env: { AXF_EXPECTED_STATE_NOW: '2026-12-04T10:01:00.000Z' }, dir, io });
  assert.deepEqual(r.counts, { rows: 4, fresh: 2, rogue: 1 });
  const [e] = r.events;
  assert.equal(e.$axf, 'expected-state-store-event@1'); assert.equal(e.kind, 'rogue-row'); assert.equal(e.row.id, 'nobody-asked'); assert.equal(e.reason, 'not-from-plan-studio');
  assert.equal(e.writer.by, 'rogue-writer'); assert.equal(e.writer.rev, 41);
  assert.deepEqual(e.quarantine, { ok: true, from: 'pending' });
  assert.deepEqual(io.did.quarantined, [['nobody-asked', 'not-from-plan-studio']]);
  assert.deepEqual(io.did.killed, ['axf-rogue-writer--gina']); assert.deepEqual(io.did.stopped, ['axf-rogue-writer.timer']); assert.deepEqual(io.did.blocked, ['unknown:rogue-writer|build:nobody-asked']);
  assert.deepEqual(e.stop.targets, ['session axf-rogue-writer--gina', 'unit axf-rogue-writer.timer']);
  assert.deepEqual(io.builds.map((b) => b.status), ['pending', 'rejected', 'pending', 'pending']); // the autofixer's row and the asked-for rows are untouched
  // one alert, through the alert hub, under the watchdog's pushed type, naming the writer and the row
  assert.equal(io.did.sent.length, 1);
  const [a] = io.did.sent;
  assert.match(a.key, /^expected-state:watchdog:store-watch:row-nobody-asked-/); assert.equal(a.source, 'pipeline');
  assert.match(a.title, /row "nobody-asked" nobody asked for, added by rogue-writer/); assert.match(a.body, /Added by rogue-writer \(orchestrator:add, journal rev 41\)\. quarantined \(Rejected, was pending\); stopped session axf-rogue-writer--gina, unit axf-rogue-writer\.timer/);
  assert.equal(a.meta.row, 'nobody-asked'); assert.equal(a.meta.writer, 'rogue-writer'); assert.ok(Object.values(a.meta).every((v) => typeof v !== 'object'));
  // the event is a row on the data store, and nothing was written beside the expected-state file for it
  assert.deepEqual([...io.db.keys()].sort(), [`builds/store-watch/events/${e.id}.json`, 'builds/store-watch/state.json']);
  assert.equal(io.db.get(`builds/store-watch/events/${e.id}.json`).data.alert.sent, true);
  assert.ok(!existsSync(join(dir, 'store-watch-away.json')));
  // the next passes say nothing more
  const again = await SWIO.pass({ env: { AXF_EXPECTED_STATE_NOW: '2026-12-04T10:02:00.000Z' }, dir, io });
  assert.deepEqual(again.counts, { rows: 4, fresh: 0, rogue: 0 }); assert.equal(io.did.sent.length, 1); assert.equal(io.did.killed.length, 1);
  const list = await SWIO.events({ io });
  assert.deepEqual(list.events.map((x) => x.id), [e.id]); assert.equal(list.state.passes, 3); assert.equal(list.state.rows, 4);
});

test('store watch pass: a writer that is the Pipeline Autofixer is never stopped; a row with no journal entry is quarantined and says so', async () => {
  const dir = watchDir(); const io = fakeIo({ sessions: () => ['axf-pipeline-autofixer--gina', 'axf-autofix-canary-1--gina'], units: () => ['axf-pipeline-autofixer.service', 'axf-pipeline-autofixer.timer'] });
  await SWIO.pass({ env: {}, dir, io });
  io.builds.push(row('by-the-fixer'), row('from-nowhere')); io.journal['by-the-fixer'] = { rev: 7, at: AT, by: 'pipeline-autofixer', action: 'orchestrator:add' };
  const r = await SWIO.pass({ env: {}, dir, io });
  assert.deepEqual(io.did.quarantined.map((q) => q[0]), ['by-the-fixer', 'from-nowhere']);
  assert.deepEqual(io.did.killed, []); assert.deepEqual(io.did.stopped, []); assert.deepEqual(io.did.blocked, []);
  assert.equal(r.events[0].stop.protected, true); assert.match(SW.line(r.events[0]), /writer is the Pipeline Autofixer: never stopped/);
  assert.equal(r.events[1].writer.found, false); assert.match(io.did.sent[1].title, /added by an unknown writer/);
});

test('store watch pass: dry run decides, records and tells, and changes nothing', async () => {
  const dir = watchDir(true); const io = fakeIo();
  await SWIO.pass({ env: {}, dir, io });
  io.builds.push(row('nobody-asked')); io.journal['nobody-asked'] = { rev: 2, at: AT, by: 'rogue-writer', action: 'orchestrator:add' };
  const r = await SWIO.pass({ env: {}, dir, io });
  assert.equal(r.dryRun, true); assert.equal(r.events[0].dryRun, true); assert.equal(r.events[0].quarantine, null);
  assert.deepEqual([io.did.quarantined, io.did.killed, io.did.stopped, io.did.blocked], [[], [], [], []]);
  assert.equal(io.did.sent.length, 1); assert.match(io.did.sent[0].title, /\(dry run\)$/); assert.match(io.did.sent[0].body, /would be quarantined \(dry run\)/);
});

test('store watch pass: an unreadable store stops nothing and raises one alert, again only after it was readable in between', async () => {
  const dir = watchDir(); const io = fakeIo(); let broken = false;
  const rows = io.rows; io.rows = () => { if (broken) throw new Error('connect ECONNREFUSED 127.0.0.1:7460'); return rows(); };
  io.builds = [row('asked-for')];
  await SWIO.pass({ env: {}, dir, io });
  broken = true; io.builds.push(row('nobody-asked'));
  const r = await SWIO.pass({ env: { AXF_EXPECTED_STATE_NOW: '2026-12-04T10:01:00.000Z' }, dir, io });
  assert.equal(r.unreadable, true); assert.equal(r.events[0].kind, 'store-unreadable'); assert.match(r.lines[0], /could not read the builds store: connect ECONNREFUSED.*Nothing was quarantined or stopped/);
  assert.deepEqual([io.did.quarantined, io.did.killed, io.did.stopped, io.did.blocked], [[], [], [], []]);
  assert.equal(io.did.sent.length, 1); assert.equal(io.did.sent[0].severity, 'error'); assert.match(io.did.sent[0].title, /could not read the builds store: nothing was stopped/);
  await SWIO.pass({ env: { AXF_EXPECTED_STATE_NOW: '2026-12-04T10:02:00.000Z' }, dir, io });
  assert.equal(io.did.sent.length, 1); // still unreadable: not told again
  assert.equal((await SWIO.events({ io })).state.unreadable.since, '2026-12-04T10:01:00.000Z');
  broken = false; // readable again: the row that arrived meanwhile is judged now
  const back = await SWIO.pass({ env: { AXF_EXPECTED_STATE_NOW: '2026-12-04T10:03:00.000Z' }, dir, io });
  assert.deepEqual(io.did.quarantined, [['nobody-asked', 'not-from-plan-studio']]); assert.equal(back.unreadable, undefined); assert.equal(io.did.sent.length, 2);
  assert.equal((await SWIO.events({ io })).state.unreadable, null);
  broken = true;
  await SWIO.pass({ env: { AXF_EXPECTED_STATE_NOW: '2026-12-04T10:04:00.000Z' }, dir, io });
  assert.equal(io.did.sent.length, 3);
  // the data store itself away: the watch's own row cannot be read. Nothing is stopped, one alert, remembered beside the file
  broken = false; io.down = true; io.builds.push(row('another-rogue'));
  const away = await SWIO.pass({ env: {}, dir, io, });
  assert.equal(away.unreadable, true); assert.equal(away.recorded, false); assert.equal(io.did.quarantined.length, 1);
  await assert.rejects(() => SWIO.events({ io }), (e) => e instanceof C.ExpectedStateError && e.code === 'unavailable');
});

test('store watch pass: a store that is not the one the expected state names is not judged', async () => {
  const dir = watchDir(); const io = fakeIo();
  await SWIO.pass({ env: {}, dir, io });
  io.builds.push(row('nobody-asked')); io.rows = () => ({ rows: io.builds, migrated: true, key: 'builds/store.json', mode: 'local', scratch: false });
  const r = await SWIO.pass({ env: {}, dir, io });
  assert.equal(r.mismatch, true); assert.deepEqual(io.did.quarantined, []); assert.equal(io.did.sent.length, 1);
  assert.match(r.lines[0], /in local mode; the expected state names axf-data:builds\/store\.json in cutover mode\. Nothing was judged/);
  await SWIO.pass({ env: {}, dir, io }); assert.equal(io.did.sent.length, 1);
});

test('store watch: the journal entry that added a row is found from the end of the journal on axf-data', () => {
  const entries = Array.from({ length: 250 }, (_, i) => ({ entry: { rev: i + 1, at: AT, by: 'pipeline', action: 'pipeline:plan', builds: [{ id: 'some-build', op: 'change' }] } }));
  entries[180] = { entry: { rev: 181, at: AT, by: 'rogue-writer', action: 'orchestrator:add', builds: [{ id: 'nobody-asked', op: 'add' }] } };
  entries[200] = { entry: { rev: 201, at: AT, by: 'orchestrator', action: 'orchestrator:note', builds: [{ id: 'nobody-asked', op: 'change' }] } };
  const calls = [];
  const call = (req) => { calls.push(req); if (req.op === 'list') return { items: req.prefix === 'journal/2026-12' ? [{ path: 'journal/2026-12', etag: '250-abc' }, { path: 'journal/2026-12-p2', etag: '9-abc' }] : [] }; return { entries: entries.slice(req.since, req.since + req.limit) }; };
  assert.deepEqual(SWIO.remoteAddEntry(call, 'nobody-asked', { at: '2026-12-04T10:00:00.000Z' }), { rev: 181, at: AT, by: 'rogue-writer', action: 'orchestrator:add' });
  assert.deepEqual(calls.filter((c) => c.op === 'read').map((c) => [c.key, c.since, c.limit]), [['builds/journal/2026-12', 150, 100]]);
  assert.equal(SWIO.remoteAddEntry(call, 'never-added', { at: '2026-12-04T10:00:00.000Z' }), null);
});

test('store watch, end to end on a scratch builds store: `watch run` quarantines the seeded rogue row, `watch --json` lists the event', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-sw-e2e-'));
  const p = (...a) => join(dir, ...a);
  for (const d of ['ids', 'es', 'bin', 'systemd', 'console']) mkdirSync(p(d));
  // the data store's rows, kept by a stand-in for framework/cli/data-call.mjs
  writeFileSync(p('data-call.mjs'), `import { readFileSync, writeFileSync } from 'node:fs';
let input = ''; for await (const c of process.stdin) input += c;
const req = JSON.parse(input); const f = process.env.SW_ROWS;
let db = {}; try { db = JSON.parse(readFileSync(f, 'utf8')); } catch { /* empty */ }
const out = (v) => process.stdout.write(JSON.stringify(v) + '\\n');
if (process.env.SW_DOWN) out({ ok: false, code: 'unavailable', message: 'axf-data is away' });
else if (req.op === 'get') out({ ok: true, result: db[req.key] ? { data: db[req.key].data, etag: db[req.key].etag } : null });
else if (req.op === 'list') out({ ok: true, result: { items: Object.entries(db).filter(([k]) => k.startsWith(req.ns + '/' + req.prefix)).map(([k, v]) => ({ path: k.slice(req.ns.length + 1), at: v.at, etag: v.etag, deleted: false })), next: '' } });
else if (req.op === 'put') {
  const cur = db[req.key];
  if (cur && req.ifMatch !== cur.etag) out({ ok: false, code: req.ifMatch ? 'conflict' : 'exists', message: 'refused' });
  else { const n = (cur?.n ?? 0) + 1; db[req.key] = { data: req.data, etag: n + '-0000000000000000', n, at: new Date().toISOString() }; writeFileSync(f, JSON.stringify(db)); out({ ok: true, result: {} }); } // axf-data: not data (test sink)
} else out({ ok: false, code: 'invalid_body', message: req.op });
`);
  // builds are added the way every writer adds them: withStore, which journals who did it
  writeFileSync(p('add.mjs'), `const [root, by, ...ids] = process.argv.slice(2);
const BS = await import(root + '/framework/cli/builds-store.mjs');
BS.withStore((s) => { s.meta = { ...(s.meta ?? {}), versions: { ...(s.meta?.versions ?? {}), buildId: { at: '2026-11-30T00:00:00.000Z', version: 1 } } }; for (const id of ids) s.builds.push({ id, title: id, status: 'pending', steps: [], notes: [] }); return s; }, { by, action: 'orchestrator:add' });
`);
  writeFileSync(p('bin', 'tmux'), '#!/bin/sh\n[ "$1" = ls ] && printf \'axf-rogue-writer--gina\\t1764842400\\t\\naxf-pipeline-autofixer--gina\\t1764842400\\t\\n\'\nexit 0\n', { mode: 0o755 });
  writeFileSync(p('systemd', 'axf-rogue-writer.timer'), ''); writeFileSync(p('systemd', 'axf-pipeline-autofixer.timer'), '');
  writeFileSync(p('es', 'watchdog-settings.json'), JSON.stringify({ dryRun: false }));
  writeFileSync(p('ids', 'asked-for.json'), JSON.stringify(idRecord('asked-for')));
  const env = { ...process.env, PATH: `${p('bin')}:${process.env.PATH}`, AXF_BUILDS_STORE: p('store.json'), AXF_BUILD_IDS_DIR: p('ids'), AXF_EXPECTED_STATE_DIR: p('es'), AXF_STATE: p('console', 'state.json'), AXF_SYSTEMD_DIR: p('systemd'),
    AXF_DATA_CALL_SYNC: p('data-call.mjs'), SW_ROWS: p('rows.json'), AXF_EXPECTED_STATE_ACT_LOG: p('acts.jsonl'), AXF_WATCHDOG_NOTIFY_LOG: p('alerts.jsonl'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_SESSION: '', AXF_DATA_URL: 'off' };
  for (const k of ['AXF_ROOT', 'AXF_EXPECTED_STATE_NOW', 'AXF_EXPECTED_STATE_BUILDS', 'AXF_EXPECTED_STATE_OBSERVED', 'TMUX']) delete env[k];
  const root = join(HERE, '..', '..');
  const add = (by, ...ids) => execFileSync(process.execPath, [p('add.mjs'), root, by, ...ids], { env, encoding: 'utf8' });
  const watch = (...a) => { const r = spawnSync(process.execPath, [CLI, 'watch', ...a, '--json'], { env, encoding: 'utf8' }); assert.ok(r.stdout.trim(), r.stderr); return { ...JSON.parse(r.stdout.trim().split('\n').pop()), exit: r.status }; };
  const lines = (f) => (existsSync(p(f)) ? readFileSync(p(f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const statuses = () => Object.fromEntries(JSON.parse(execFileSync(process.execPath, [join(root, 'framework/cli/builds-store.mjs'), 'query', '--json'], { env, encoding: 'utf8' }).trim().split('\n').pop()).items.map((b) => [b.id, b.status]));

  add('claude', 'asked-for');
  const base = watch('run');
  assert.equal(base.baseline, true); assert.deepEqual(base.events, []);
  add('rogue-writer', 'nobody-asked', 'autofix-canary-9'); // the seeded rogue row, and a row of the Pipeline Autofixer's
  const r = watch('run');
  assert.equal(r.exit, 0); assert.deepEqual(r.counts, { rows: 3, fresh: 1, rogue: 1 });
  const [e] = r.events;
  assert.equal(e.row.id, 'nobody-asked'); assert.equal(e.reason, 'not-from-plan-studio'); assert.equal(e.writer.by, 'rogue-writer'); assert.equal(e.writer.action, 'orchestrator:add');
  assert.deepEqual(e.quarantine, { ok: true, from: 'pending' });
  assert.deepEqual(statuses(), { 'asked-for': 'pending', 'nobody-asked': 'rejected', 'autofix-canary-9': 'pending' });
  assert.deepEqual(lines('acts.jsonl'), [{ kill: 'session', name: 'axf-rogue-writer--gina' }, { stop: 'unit', unit: 'axf-rogue-writer.timer' }]);
  assert.deepEqual(Object.values(JSON.parse(readFileSync(p('es', 'watchdog-blocks.json'), 'utf8')).blocks).map((b) => [b.launcher.key, b.thing]), [['unknown:rogue-writer', 'build:nobody-asked']]);
  assert.equal(lines('alerts.jsonl').length, 1); assert.match(lines('alerts.jsonl')[0].title, /row "nobody-asked" nobody asked for, added by rogue-writer/);
  assert.equal(watch('run').counts.rogue, 0); assert.equal(lines('alerts.jsonl').length, 1); // told once
  const list = watch();
  assert.equal(list.ok, true); assert.deepEqual(list.events.map((x) => [x.kind, x.row.id, x.writer.by, x.alert.sent]), [['rogue-row', 'nobody-asked', 'rogue-writer', true]]); assert.equal(list.state.passes, 3);
  // every row the watch wrote is on the data store; beside the expected-state file there is no event file
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(p('rows.json'), 'utf8'))).sort(), [`builds/store-watch/events/${e.id}.json`, 'builds/store-watch/state.json']);
  assert.deepEqual(readdirSync(p('es')).sort(), ['state.json', 'history.jsonl', 'watchdog-blocks.json', 'watchdog-settings.json'].sort().filter((f) => existsSync(p('es', f))));
  // the data store away: nothing more is stopped, one alert, and the list says it cannot be read
  env.SW_DOWN = '1'; add('rogue-writer', 'another-rogue');
  const away = watch('run');
  assert.equal(away.exit, 0); assert.equal(away.unreadable, true); assert.equal(lines('acts.jsonl').length, 2); assert.equal(statuses()['another-rogue'], 'pending');
  assert.equal(lines('alerts.jsonl').length, 2); watch('run'); assert.equal(lines('alerts.jsonl').length, 2);
  const no = watch(); assert.deepEqual([no.ok, no.code, no.exit], [false, 'unavailable', 4]);
  delete env.SW_DOWN;
  assert.equal(watch('run').events[0].row.id, 'another-rogue'); assert.equal(statuses()['another-rogue'], 'rejected'); assert.ok(!existsSync(p('es', 'store-watch-away.json')));
});

test('store watch units: a pass every minute through expected-state.mjs watch run, installed with the watchdog', () => {
  const svc = readFileSync(join(HERE, 'systemd/axf-expected-state-store-watch.service'), 'utf8');
  assert.match(svc, /ExecStart=.*expected-state\.mjs watch run'/); assert.match(svc, /Type=oneshot/);
  const timer = readFileSync(join(HERE, 'systemd/axf-expected-state-store-watch.timer'), 'utf8');
  assert.match(timer, /OnUnitActiveSec=1min/); assert.match(timer, /Unit=axf-expected-state-store-watch\.service/);
  const sd = mkdtempSync(join(tmpdir(), 'axf-sw-units-'));
  const r = spawnSync('bash', [join(HERE, 'install.sh'), '--dry-run', '--dir', '/opt/axf'], { env: { ...process.env, AXF_SYSTEMD_DIR: sd }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /systemctl enable --now .*axf-expected-state-store-watch\.timer/);
  assert.match(readFileSync(join(sd, 'axf-expected-state-store-watch.service'), 'utf8'), /node \/opt\/axf\/deploy\/expected-state\/expected-state\.mjs watch run/);
  assert.ok(W.EXPECTED_INFRA.some((x) => x.unit === 'axf-expected-state-store-watch.timer' && /install\.sh/.test(x.fix)));
});
