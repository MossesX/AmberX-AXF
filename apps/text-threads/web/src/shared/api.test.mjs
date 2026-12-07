// Tests for the shared page's API helpers. Node 22+:
//   node --experimental-strip-types --test apps/text-threads/web/src/shared/api.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UNEXPECTED, UNREACHABLE, fetchShare, limitedMessage, parseThread, shareBase, unlockShare } from './api.ts';

const THREAD = { name: 'Mom', isGroup: false, messageCount: 12, firstAt: 1000, lastAt: 2000 };

/** A fetch stand-in that records its calls and answers with `status` and a JSON `body`. */
function answering(status, body, headers = {}) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    return new Response(body === undefined ? 'not json' : JSON.stringify(body), { status, headers });
  };
  return { calls, fetcher };
}

test('the base is the token-scoped API root, with the token escaped', () => {
  assert.equal(shareBase('abc-DEF_123'), '/api/share/abc-DEF_123');
  assert.equal(shareBase('a/b?c'), '/api/share/a%2Fb%3Fc');
});

test('an open link gives its thread', async () => {
  const { calls, fetcher } = answering(200, { needsPasscode: false, thread: THREAD });
  assert.deepEqual(await fetchShare('tok', undefined, fetcher), { kind: 'open', thread: THREAD });
  assert.equal(calls[0].url, '/api/share/tok');
  assert.equal(calls[0].init.credentials, 'same-origin');
});

test('a protected link is locked and carries no thread', async () => {
  const { fetcher } = answering(200, { needsPasscode: true, thread: null });
  assert.deepEqual(await fetchShare('tok', undefined, fetcher), { kind: 'locked' });
});

test('a 404 is a link that is gone', async () => {
  const { fetcher } = answering(404, { detail: 'share link not found' });
  assert.deepEqual(await fetchShare('tok', undefined, fetcher), { kind: 'gone' });
});

test('server trouble and a dead connection are errors, not "gone"', async () => {
  assert.deepEqual(await fetchShare('tok', undefined, answering(500, {}).fetcher), { kind: 'error', message: UNEXPECTED });
  assert.deepEqual(await fetchShare('tok', undefined, answering(200, undefined).fetcher), { kind: 'error', message: UNEXPECTED });
  assert.deepEqual(await fetchShare('tok', undefined, answering(200, { needsPasscode: false, thread: null }).fetcher),
    { kind: 'error', message: UNEXPECTED });
  const down = async () => { throw new TypeError('fetch failed'); };
  assert.deepEqual(await fetchShare('tok', undefined, down), { kind: 'error', message: UNREACHABLE });
});

test('an aborted lookup rejects so a stale answer is never shown', async () => {
  const aborted = async () => { throw new DOMException('aborted', 'AbortError'); };
  await assert.rejects(fetchShare('tok', undefined, aborted), { name: 'AbortError' });
});

test('unlock posts the passcode as typed and opens the thread', async () => {
  const { calls, fetcher } = answering(200, { ok: true, thread: THREAD });
  assert.deepEqual(await unlockShare('tok', ' open sesame ', fetcher), { kind: 'open', thread: THREAD });
  assert.equal(calls[0].url, '/api/share/tok/unlock');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.deepEqual(JSON.parse(calls[0].init.body), { passcode: ' open sesame ' });
});

test('unlock tells wrong, limited and gone apart', async () => {
  assert.deepEqual(await unlockShare('tok', 'x', answering(403, { detail: 'wrong passcode' }).fetcher), { kind: 'wrong' });
  assert.deepEqual(await unlockShare('tok', 'x', answering(429, {}, { 'Retry-After': '840' }).fetcher),
    { kind: 'limited', retryAfterSeconds: 840 });
  assert.deepEqual(await unlockShare('tok', 'x', answering(429, {}).fetcher), { kind: 'limited', retryAfterSeconds: 0 });
  assert.deepEqual(await unlockShare('tok', 'x', answering(404, {}).fetcher), { kind: 'gone' });
  assert.deepEqual(await unlockShare('tok', 'x', answering(503, {}).fetcher), { kind: 'error', message: UNEXPECTED });
});

test('a thread with missing fields is filled with safe values', () => {
  assert.deepEqual(parseThread({ name: 'Group' }), { name: 'Group', isGroup: false, messageCount: 0, firstAt: null, lastAt: null });
  assert.equal(parseThread(null), null);
  assert.equal(parseThread('x'), null);
});

test('the wait is said in minutes', () => {
  assert.match(limitedMessage(0), /Wait a while/);
  assert.match(limitedMessage(45), /a minute/);
  assert.match(limitedMessage(840), /14 minutes/);
});
