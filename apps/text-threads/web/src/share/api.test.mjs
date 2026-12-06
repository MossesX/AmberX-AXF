// Request builder tests for the share-link API. Node 22+:
//   node --experimental-strip-types --test apps/text-threads/web/src/share/api.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createShareBody, createShareRequest, endOfDayIso, revokeShareRequest, listSharesRequest, todayIn } from './api.ts';

test('create with no options posts an empty body', () => {
  const req = createShareRequest(42, {});
  assert.equal(req.method, 'POST');
  assert.equal(req.url, '/api/threads/42/shares');
  assert.equal(req.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(req.body), {});
});

test('empty and blank fields are left out', () => {
  assert.deepEqual(createShareBody({ expiryDate: '', passcode: '   ' }), {});
});

test('expiry date becomes the end of that day in Eastern time', () => {
  // EST (UTC-5) in winter
  assert.equal(endOfDayIso('2026-12-31'), '2027-01-01T04:59:59.000Z');
  // EDT (UTC-4) in summer
  assert.equal(endOfDayIso('2027-07-04'), '2027-07-05T03:59:59.000Z');
  // DST start day (Mar 14 2027): the day ends on EDT
  assert.equal(endOfDayIso('2027-03-14'), '2027-03-15T03:59:59.000Z');
});

test('passcode is sent as typed, expiry as ISO', () => {
  const body = JSON.parse(createShareRequest('7', { expiryDate: '2027-01-15', passcode: ' open sesame ' }).body);
  assert.deepEqual(body, { expiresAt: '2027-01-16T04:59:59.000Z', passcode: ' open sesame ' });
});

test('bad dates are refused', () => {
  assert.equal(endOfDayIso('2027-02-30'), null);
  assert.equal(endOfDayIso('tomorrow'), null);
  assert.throws(() => createShareBody({ expiryDate: '2027-13-01' }), /not a valid date/);
});

test('ids are escaped into the path', () => {
  assert.equal(createShareRequest('a/b', {}).url, '/api/threads/a%2Fb/shares');
  const del = revokeShareRequest(9);
  assert.equal(del.method, 'DELETE');
  assert.equal(del.url, '/api/shares/9');
  assert.equal(del.body, undefined);
  assert.deepEqual(listSharesRequest(), { method: 'GET', url: '/api/shares', headers: { Accept: 'application/json' } });
});

test('today is the Eastern calendar day', () => {
  // 02:00 UTC on Jan 1 is still Dec 31 in New York
  assert.equal(todayIn('America/New_York', new Date('2027-01-01T02:00:00Z')), '2026-12-31');
});
