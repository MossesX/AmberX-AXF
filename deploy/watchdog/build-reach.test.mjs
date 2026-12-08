// node --test deploy/watchdog/build-reach.test.mjs — the build reach watch (build-reach@1, watches/build-reach.mjs):
// a row the summary shows that pipeline_build can't open or archive can't find is a finding, so is an activeCount that
// differs from the Active tab; one phone alert per finding, kept in the store, re-armed when it clears.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDataStore, memoryBackend } from '../../framework/core/data-store.mjs';
import * as BR from './watches/build-reach.mjs';

const GHOST = { id: 'fix-forward-4ed51f192-1', title: 'Fix forward: main is red', status: 'building' };
const OK = { id: 'good-build', title: 'A build', status: 'split' };

/**
 * A fake console + CLI: `rows` the summary shows, `missing` the ids pipeline_build and archive can't find,
 * `tab` the Active tab's total (default: the summary's activeCount), `down` = the console does not answer.
 */
function fakeIo(state) {
  const calls = [];
  const gets = (paths) => paths.map((p) => {
    calls.push(p);
    if (state.down) return { path: p, code: 0, body: null };
    const u = new URL(`http://x${p}`);
    if (u.pathname === BR.SUMMARY_PATH) {
      const counts = {}; for (const r of state.rows) counts[r.status] = (counts[r.status] || 0) + 1;
      counts.landed = 4;
      const active = state.rows.filter((r) => r.status === 'building').length;
      const want = (u.searchParams.get('status') || '').split(',').filter(Boolean);
      const body = { $axf: 'pipeline-status-summary@1', ok: true, counts, activeCount: state.activeCount ?? active };
      if (want.length) {
        const all = state.rows.filter((r) => want.includes(r.status));
        const off = Number(u.searchParams.get('offset') || 0); const lim = Number(u.searchParams.get('limit') || 20);
        const rows = all.slice(off, off + lim);
        Object.assign(body, { rows, matched: all.length, next: off + rows.length < all.length ? off + rows.length : null });
      }
      return { path: p, code: 200, body };
    }
    if (u.pathname.startsWith(BR.DETAIL_PATH)) {
      const id = decodeURIComponent(u.pathname.slice(BR.DETAIL_PATH.length));
      if (state.detailBusy) return { path: p, code: 503, body: null };
      return (state.missing || []).includes(id) ? { path: p, code: 404, body: { detail: 'not found' } } : { path: p, code: 200, body: { ok: true } };
    }
    if (u.pathname === BR.ACTIVE_TAB_PATH) {
      const tab = Array.isArray(state.tabs) ? state.tabs.shift() : state.tab;
      return { path: p, code: 200, body: { ok: true, tab: 'active', total: tab ?? state.rows.filter((r) => r.status === 'building').length } };
    }
    return { path: p, code: 404, body: null };
  });
  const archiveDry = (id) => (state.archiveUnknown ? null : !(state.missing || []).includes(id));
  return { io: { gets, archiveDry }, calls };
}

const memStore = () => createDataStore({ backend: memoryBackend() });
const brokenStore = () => ({ list: async () => { throw new Error('axf-data unavailable'); }, get: async () => { throw new Error('axf-data unavailable'); }, update: async () => { throw new Error('axf-data unavailable'); } });

function harness() {
  const dir = mkdtempSync(join(tmpdir(), 'build-reach-'));
  const sent = [];
  const sendAlert = (a) => { sent.push(a); return true; };
  const env = { AXF_PIPELINE_CONSOLE: 'off' };
  let t = Date.parse('2026-12-08T12:00:00Z');
  const run = (state, store, extra = {}) => { t += 11 * 60000; return BR.pass({ env, now: t, dir, sendAlert, io: fakeIo(state).io, store, ...extra }); };
  return { dir, sent, run, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('judge: a row the summary shows that pipeline_build and archive cannot find is two findings', () => {
  const { findings, judged } = BR.judge({ rows: [GHOST, OK], detail: { [GHOST.id]: false, [OK.id]: true }, archive: { [GHOST.id]: false, [OK.id]: true }, active: { summary: 1, tab: 1 } });
  assert.deepEqual(findings.map((f) => f.id).sort(), [`archive--${GHOST.id}`, `detail--${GHOST.id}`]);
  assert.ok(findings.every((f) => f.build === GHOST.id && f.status === 'building'));
  assert.ok(judged.has('active-count') && judged.has(`present:${OK.id}`) && judged.has(`detail--${OK.id}`));
});

test('judge: an unknown answer is no finding and is not judged', () => {
  const { findings, judged } = BR.judge({ rows: [GHOST], detail: { [GHOST.id]: null }, archive: { [GHOST.id]: null }, active: { summary: 1, tab: null } });
  assert.equal(findings.length, 0);
  assert.ok(!judged.has(`detail--${GHOST.id}`) && !judged.has('active-count'));
});

test('judge: activeCount against the Active tab, read twice', () => {
  assert.equal(BR.judge({ active: { summary: 1, tab: 0, again: { summary: 1, tab: 0 } } }).findings[0].id, 'active-count');
  assert.equal(BR.judge({ active: { summary: 1, tab: 0, again: { summary: 0, tab: 0 } } }).findings.length, 0, 'a build that moved between the reads');
  assert.equal(BR.judge({ active: { summary: 2, tab: 2 } }).findings.length, 0);
});

test('findingId: a path segment, a long build id keeps a hash', () => {
  assert.equal(BR.findingId('detail', 'abc'), 'detail--abc');
  const long = BR.findingId('archive', 'x'.repeat(110));
  assert.ok(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/.test(long) && long !== BR.findingId('archive', `${'x'.repeat(109)}y`));
});

test('decide: open once, follow, clear when judged, clear when the build left the summary, open again when it returns', () => {
  const f = BR.judge({ rows: [GHOST], detail: { [GHOST.id]: false }, archive: { [GHOST.id]: true } });
  const p1 = BR.decide({}, f.findings, f.judged, { now: 'T1' });
  assert.deepEqual(p1.map((d) => [d.op, d.alert]), [['open', true]]);
  const row = { ...p1[0].row, alertedAt: 'T1' };
  const p2 = BR.decide({ [row.id]: row }, f.findings, f.judged, { now: 'T2' });
  assert.deepEqual(p2.map((d) => [d.op, d.alert, d.row.passes]), [['follow', false, 2]]);
  const p2b = BR.decide({ [row.id]: { ...row, alertedAt: null } }, f.findings, f.judged, { now: 'T2' });
  assert.deepEqual(p2b.map((d) => d.op), ['resend'], 'an alert that was never sent is sent on the next pass');
  const fixed = BR.judge({ rows: [GHOST], detail: { [GHOST.id]: true }, archive: { [GHOST.id]: true } });
  const p3 = BR.decide({ [row.id]: row }, fixed.findings, fixed.judged, { now: 'T3' });
  assert.deepEqual(p3.map((d) => [d.op, d.row.state, d.row.clearedBy]), [['clear', 'cleared', 'watchdog']]);
  const gone = BR.judge({ rows: [OK], detail: { [OK.id]: true }, archive: { [OK.id]: true } });
  assert.deepEqual(BR.decide({ [row.id]: row }, gone.findings, gone.judged, { now: 'T3' }).map((d) => d.op), ['clear'], 'archived: it left the summary');
  const unknown = BR.judge({ rows: [GHOST], detail: { [GHOST.id]: null }, archive: { [GHOST.id]: true } });
  assert.deepEqual(BR.decide({ [row.id]: row }, unknown.findings, unknown.judged, { now: 'T3' }), [], 'an unknown answer leaves an open finding open');
  const back = BR.decide({ [row.id]: p3[0].row }, f.findings, f.judged, { now: 'T4' });
  assert.deepEqual(back.map((d) => [d.op, d.alert, d.row.firstSeenAt]), [['open', true, 'T4']]);
});

test('pass: one alert per finding across passes, kept in the store; cleared and back alerts again', async () => {
  const h = harness();
  try {
    const store = memStore();
    const state = { rows: [GHOST, OK], missing: [GHOST.id], tab: 0 };
    const a1 = await h.run(state, store);
    assert.equal(h.sent.length, 3, 'detail, archive and the activeCount mismatch: one alert each');
    assert.ok(h.sent.every((a) => a.source === 'watchdog' && a.key.startsWith('watchdog:build-reach:')));
    assert.ok(a1.filter((a) => a.action === 'build-reach').length === 3);
    const rows = await BR.readRows(store);
    assert.deepEqual(Object.keys(rows).sort(), ['active-count', `archive--${GHOST.id}`, `detail--${GHOST.id}`]);
    assert.ok(Object.values(rows).every((r) => r.state === 'open' && r.alertedAt));
    await h.run(state, store);
    await h.run(state, store);
    assert.equal(h.sent.length, 3, 'a repeat pass does not alert again');
    assert.equal((await BR.readRows(store))[`detail--${GHOST.id}`].passes, 3);
    // the ghost is archived: it leaves the summary, the Active tab agrees again
    const a4 = await h.run({ rows: [OK], tab: undefined }, store);
    assert.equal(a4.filter((a) => a.action === 'build-reach-cleared').length, 3);
    assert.ok(Object.values(await BR.readRows(store)).every((r) => r.state === 'cleared' && r.clearedBy === 'watchdog'));
    // it comes back: alerted again, once
    await h.run(state, store); await h.run(state, store);
    assert.equal(h.sent.length, 6);
  } finally { h.done(); }
});

test('pass: runs every buildReachEveryMin minutes; off is off', async () => {
  const h = harness();
  try {
    const store = memStore(); const state = { rows: [GHOST], missing: [GHOST.id] };
    const now = Date.parse('2026-12-08T12:00:00Z');
    const { io } = fakeIo(state);
    await BR.pass({ env: {}, now, dir: h.dir, io, store, sendAlert: (a) => h.sent.push(a) });
    await BR.pass({ env: {}, now: now + 5 * 60000, dir: h.dir, io, store, sendAlert: (a) => h.sent.push(a) });
    assert.equal(h.sent.length, 2, 'the second call inside 10 minutes did not run');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(h.dir, 'settings.json'), JSON.stringify({ buildReach: false }));
    assert.deepEqual(await BR.pass({ env: {}, now: now + 60 * 60000, dir: h.dir, io, store, sendAlert: () => true }), []);
  } finally { h.done(); }
});

test('pass: an unreadable store stops nothing and raises one alert per outage', async () => {
  const h = harness();
  try {
    const state = { rows: [GHOST], missing: [GHOST.id] };
    const a1 = await h.run(state, brokenStore());
    assert.equal(h.sent.length, 1);
    assert.match(h.sent[0].title, /findings store cannot be read/);
    assert.ok(a1.some((a) => a.action === 'build-reach-finding' && a.build === GHOST.id), 'the checks still ran and are in the action log');
    const a2 = await h.run(state, brokenStore());
    assert.equal(h.sent.length, 1, 'still down: no second alert');
    assert.ok(a2.some((a) => a.action === 'build-reach-finding'));
    const store = memStore();
    const a3 = await h.run(state, store);
    assert.ok(a3.some((a) => a.action === 'build-reach-store-back'));
    assert.equal(h.sent.length, 3, 'back: the findings are alerted on their own');
    await h.run(state, brokenStore());
    assert.equal(h.sent.length, 4, 'a new outage alerts once again');
  } finally { h.done(); }
});

test('pass: the console not answering is no finding and nothing clears', async () => {
  const h = harness();
  try {
    const store = memStore();
    await h.run({ rows: [GHOST], missing: [GHOST.id] }, store);
    const a = await h.run({ rows: [], down: true }, store);
    assert.deepEqual(a.map((x) => x.action), ['build-reach-skipped']);
    assert.ok(Object.values(await BR.readRows(store)).every((r) => r.state === 'open'));
    await h.run({ rows: [GHOST], missing: [GHOST.id], detailBusy: true, archiveUnknown: true }, store);
    assert.ok(Object.values(await BR.readRows(store)).every((r) => r.state === 'open'), 'unknown answers leave findings open');
  } finally { h.done(); }
});

test('readLive: pages the summary over every open status, never the closed ones', () => {
  const rows = Array.from({ length: 120 }, (_, i) => ({ id: `b-${i}`, title: '', status: i % 2 ? 'split' : 'building' }));
  const { io, calls } = fakeIo({ rows });
  const live = BR.readLive(io);
  assert.equal(live.rows.length, 120);
  assert.ok(calls.some((p) => /offset=50/.test(p)) && calls.some((p) => /offset=100/.test(p)), 'paged');
  assert.ok(!calls.some((p) => /status=[^&]*landed/.test(p)), 'landed is not asked for');
  assert.deepEqual(live.active, { summary: 60, tab: 60 });
});

test('alertFor: says which build and what failed, keyed per finding', () => {
  const row = BR.normRow({ id: `detail--${GHOST.id}`, kind: 'detail', build: GHOST.id, why: 'x', state: 'open', firstSeenAt: '2026-12-08T12:00:00Z' });
  const a = BR.alertFor(row);
  assert.equal(a.key, `watchdog:build-reach:detail--${GHOST.id}:2026-12-08T12:00:00Z`);
  assert.match(a.title, /fix-forward-4ed51f192-1 can't be opened/);
  assert.equal(a.link, `row:${GHOST.id}`);
});

test('pickRows: every active or queued row, and the waiting ones in batches round the list', () => {
  const rows = [{ id: 'act', status: 'building' }, { id: 'q', status: 'split' }, ...['p1', 'p2', 'p3', 'p4', 'p5'].map((id) => ({ id, status: 'pending' }))];
  const a = BR.pickRows(rows, { batch: 2 });
  assert.deepEqual(a.check.map((r) => r.id), ['act', 'q', 'p1', 'p2']);
  const b = BR.pickRows(rows, { batch: 2, cursor: a.cursor });
  assert.deepEqual(b.check.map((r) => r.id), ['act', 'q', 'p3', 'p4']);
  const c = BR.pickRows(rows, { batch: 2, cursor: b.cursor });
  assert.deepEqual(c.check.map((r) => r.id), ['act', 'q', 'p5', 'p1'], 'wraps round');
  assert.equal(BR.pickRows(rows, { batch: 10 }).check.length, 7);
});

test('pass: a row left out of this batch keeps its open finding', async () => {
  const h = harness();
  try {
    const store = memStore();
    const rows = ['p1', 'p2', 'p3'].map((id) => ({ id, title: '', status: 'pending' }));
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(h.dir, 'settings.json'), JSON.stringify({ buildReachBatch: 1 }));
    await h.run({ rows, missing: ['p1'] }, store);   // checks p1: open
    assert.equal(h.sent.length, 2);
    await h.run({ rows, missing: [] }, store);       // checks p2: p1 not judged, stays open
    assert.equal((await BR.readRows(store))['detail--p1'].state, 'open');
    await h.run({ rows, missing: [] }, store);       // p3
    await h.run({ rows, missing: [] }, store);       // p1 again: reachable now, cleared
    assert.equal((await BR.readRows(store))['detail--p1'].state, 'cleared');
  } finally { h.done(); }
});

test('pass: on the host the run starts in the background, once at a time', async () => {
  const h = harness();
  try {
    const started = [];
    const now = Date.parse('2026-12-08T12:00:00Z');
    assert.deepEqual(await BR.pass({ env: {}, now, dir: h.dir, spawn: (args) => started.push(args) }), []);
    assert.deepEqual(started, [['run', '--dir', h.dir]]);
    await BR.pass({ env: {}, now: now + 11 * 60000, dir: h.dir, spawn: (args) => started.push(args) });
    assert.equal(started.length, 1, 'the first run has not finished: no second one');
    await BR.pass({ env: {}, now: now + 31 * 60000, dir: h.dir, spawn: (args) => started.push(args) });
    assert.equal(started.length, 2, 'a run older than 30 min is taken as dead');
    assert.deepEqual(await BR.pass({ env: { AXF_WATCHDOG2_STORE: '/tmp/x.json' }, now: now + 90 * 60000, dir: h.dir, spawn: (args) => started.push(args) }), []);
    assert.equal(started.length, 2, 'a test store never reaches the live console');
  } finally { h.done(); }
});
