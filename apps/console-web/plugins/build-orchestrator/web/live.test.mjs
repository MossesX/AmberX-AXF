// The builds live channel's client (live-core.mjs): node apps/console-web/plugins/build-orchestrator/web/live.test.mjs
//
// 1. Delete then event: a screen that re-reads on `builds.updated` drops a deleted build at once.
// 2. Reconnect-refetch: a console restart closes the stream (502 → CLOSED); the client opens it again and every
//    screen re-reads, so changes made while it was down show without a manual refresh. The browser's own reconnect
//    (CONNECTING) re-reads too.
// 3. It never gives up while anyone listens (backoff capped), and the last unsubscribe closes the stream and the timer.
import assert from 'node:assert/strict';
import { createLive, BUILDS_UPDATED, BUILDS_EVENTS_URL } from './live-core.mjs';

class FakeES {
  static all = [];
  constructor(url) { this.url = url; this.readyState = 0; this.closed = false; this.listeners = {}; this.onopen = null; this.onerror = null; FakeES.all.push(this); }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  close() { this.closed = true; this.readyState = 2; }
  // server side
  accept() { this.readyState = 1; this.onopen?.(); }
  send(data) { for (const f of this.listeners[BUILDS_UPDATED] ?? []) f({ data: JSON.stringify(data) }); }
  drop(closed) { this.readyState = closed ? 2 : 0; this.onerror?.(); }
}
const last = () => FakeES.all[FakeES.all.length - 1];

function clock() {
  const timers = new Map(); let n = 0;
  return {
    setTimeout: (fn, ms) => { n += 1; timers.set(n, { fn, ms }); return n; },
    clearTimeout: (t) => { timers.delete(t); },
    pending: () => [...timers.values()],
    fire() { const [[id, t]] = [...timers.entries()]; timers.delete(id); t.fn(); return t.ms; },
  };
}

let passed = 0;
const test = (name, fn) => { FakeES.all = []; fn(); passed += 1; console.log(`ok - ${name}`); };

// a fake builds store and the orchestrator view's re-read (the table's load on every event)
function screen(live, store) {
  const view = { rows: [], reads: 0 };
  const read = () => { view.reads += 1; view.rows = store.builds.filter((b) => !b.deleted).map((b) => b.id); };
  read();
  const off = live.onBuildsUpdated(read);
  return { view, off };
}

test('delete then event: the deleted build leaves the screen without a refresh', () => {
  const c = clock();
  const live = createLive({ EventSource: FakeES, ...c });
  const store = { rev: 5, builds: [{ id: 'keep' }, { id: 'gone' }] };
  const { view, off } = screen(live, store);
  assert.equal(last().url, BUILDS_EVENTS_URL);
  last().accept();
  assert.deepEqual(view.rows, ['keep', 'gone']);
  store.builds[1].deleted = true; store.rev = 6;
  last().send({ build: 'gone', state: 'deleted', rev: 6, at: '2026-12-04T00:00:00.000Z' });
  assert.deepEqual(view.rows, ['keep'], 'the event re-read the store and the deleted build is gone');
  // add, status and step changes go the same way
  store.builds.push({ id: 'new' }); store.rev = 7;
  last().send({ build: 'new', state: 'pending', rev: 7 });
  assert.deepEqual(view.rows, ['keep', 'new']);
  off();
  assert.equal(last().closed, true, 'the last screen closes the stream');
});

test('reconnect-refetch: a console restart closes the stream; it comes back and every screen re-reads', () => {
  const c = clock();
  const live = createLive({ EventSource: FakeES, ...c });
  const store = { rev: 1, builds: [{ id: 'a' }, { id: 'b' }] };
  const one = screen(live, store); const two = screen(live, store);
  assert.equal(FakeES.all.length, 1, 'one stream for the page');
  last().accept();
  assert.equal(live.liveOpen(), true);
  // the console restarts: the proxy answers 502, the browser closes the EventSource for good
  last().drop(true);
  assert.equal(live.liveOpen(), false, 'down: the table polls fast meanwhile');
  // changes land while nobody is connected; their events are lost
  store.builds = [{ id: 'a' }, { id: 'c' }]; store.rev = 2;
  assert.deepEqual(one.view.rows, ['a', 'b']);
  // the backoff timer opens a new stream; the restarted server accepts it
  assert.equal(c.pending().length, 1);
  assert.equal(c.fire(), 3000);
  assert.equal(FakeES.all.length, 2, 'a new stream after the old one closed');
  last().accept();
  assert.equal(live.liveOpen(), true);
  assert.deepEqual(one.view.rows, ['a', 'c'], 'the first screen re-read on reconnect');
  assert.deepEqual(two.view.rows, ['a', 'c'], 'the second screen too');
  // events flow on the new stream; the old one is ignored even if it fires
  store.builds.push({ id: 'd' });
  FakeES.all[0].send({ build: 'd' });
  assert.deepEqual(one.view.rows, ['a', 'c']);
  last().send({ build: 'd' });
  assert.deepEqual(one.view.rows, ['a', 'c', 'd']);
  // the browser's own reconnect (CONNECTING, then open) re-reads as well, without a new stream
  const reads = one.view.reads;
  last().drop(false);
  assert.equal(c.pending().length, 0, 'CONNECTING: the browser retries by itself');
  store.builds = [{ id: 'a' }]; last().accept();
  assert.equal(one.view.reads, reads + 1);
  assert.deepEqual(one.view.rows, ['a']);
  // an open that follows no drop does not re-read
  last().accept();
  assert.equal(one.view.reads, reads + 1);
  one.off(); two.off();
});

test('never gives up while anyone listens; the backoff is capped; unsubscribe stops it', () => {
  const c = clock();
  const live = createLive({ EventSource: FakeES, ...c });
  const got = [];
  const off = live.onBuildsUpdated((e) => got.push(e));
  const waits = [];
  for (let i = 0; i < 12; i += 1) { last().drop(true); waits.push(c.fire()); }
  assert.deepEqual(waits.slice(0, 5), [3000, 6000, 12000, 24000, 30000]);
  assert.ok(waits.every((w) => w <= 30000), 'capped at 30 s');
  assert.equal(FakeES.all.length, 13, 'still trying after 12 failures');
  last().accept();
  assert.deepEqual(got, [{ reconnected: true }]);
  last().drop(true);
  assert.equal(c.fire(), 3000, 'an open resets the backoff');
  last().drop(true);
  off();
  assert.equal(c.pending().length, 0, 'the last unsubscribe cancels the retry');
  assert.equal(FakeES.all.length, 14, "no stream opened after the unsubscribe");
});

test('a screen error never stops the others; no EventSource is a no-op', () => {
  const c = clock();
  const live = createLive({ EventSource: FakeES, ...c });
  const got = [];
  const a = live.onBuildsUpdated(() => { throw new Error('boom'); });
  const b = live.onBuildsUpdated((e) => got.push(e.rev));
  last().accept(); last().send({ rev: 3 });
  assert.deepEqual(got, [3]);
  a(); b();
  const none = createLive({ EventSource: undefined, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout });
  const saved = globalThis.EventSource; delete globalThis.EventSource;
  try { const off = none.onBuildsUpdated(() => {}); assert.equal(none.liveOpen(), false); off(); } finally { if (saved) globalThis.EventSource = saved; }
});

console.log(`live-core: ${passed} passed`);
