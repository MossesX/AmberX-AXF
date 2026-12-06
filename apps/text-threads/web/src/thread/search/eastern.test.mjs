// Eastern day-start maths and highlight helpers for thread search. Node 22+:
//   node --experimental-strip-types --test apps/text-threads/web/src/thread/search/eastern.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { easternDay, easternDayStart, easternOffset, formatEasternDate, highlight, parseDay, snippet } from './eastern.ts';
import { searchUrl } from './api.ts';

const HOUR = 3600_000;

test('winter day starts at 05:00 UTC (EST)', () => {
  assert.equal(easternDayStart('2026-01-15'), Date.UTC(2026, 0, 15, 5));
});

test('summer day starts at 04:00 UTC (EDT)', () => {
  assert.equal(easternDayStart('2026-07-04'), Date.UTC(2026, 6, 4, 4));
});

test('spring forward: Mar 8 2026 starts in EST and is 23 hours long', () => {
  const start = easternDayStart('2026-03-08');
  const next = easternDayStart('2026-03-09');
  assert.equal(start, Date.UTC(2026, 2, 8, 5));
  assert.equal(next, Date.UTC(2026, 2, 9, 4));
  assert.equal(next - start, 23 * HOUR);
});

test('fall back: Nov 1 2026 starts in EDT and is 25 hours long', () => {
  const start = easternDayStart('2026-11-01');
  const next = easternDayStart('2026-11-02');
  assert.equal(start, Date.UTC(2026, 10, 1, 4));
  assert.equal(next, Date.UTC(2026, 10, 2, 5));
  assert.equal(next - start, 25 * HOUR);
});

test('the day before each change keeps its own offset', () => {
  assert.equal(easternDayStart('2026-03-07'), Date.UTC(2026, 2, 7, 5));
  assert.equal(easternDayStart('2026-10-31'), Date.UTC(2026, 9, 31, 4));
});

test('a day start is midnight on that day in New York, and a millisecond earlier is the day before', () => {
  for (const day of ['2025-03-09', '2025-11-02', '2026-03-08', '2026-11-01', '2024-02-29', '2026-12-31']) {
    const start = easternDayStart(day);
    assert.equal(easternDay(start), day, day);
    assert.notEqual(easternDay(start - 1), day, day);
  }
});

test('offset is -5 h in winter and -4 h in summer, switching at 02:00 local', () => {
  assert.equal(easternOffset(Date.UTC(2026, 0, 1, 12)), -5 * HOUR);
  assert.equal(easternOffset(Date.UTC(2026, 6, 1, 12)), -4 * HOUR);
  // Mar 8 2026: 01:59:59 EST is 06:59:59Z; 07:00Z is 03:00 EDT.
  assert.equal(easternOffset(Date.UTC(2026, 2, 8, 6, 59, 59)), -5 * HOUR);
  assert.equal(easternOffset(Date.UTC(2026, 2, 8, 7)), -4 * HOUR);
});

test('impossible or malformed days are rejected', () => {
  assert.equal(parseDay('2026-02-30'), null);
  assert.equal(parseDay('2026-13-01'), null);
  assert.equal(parseDay('3/8/2026'), null);
  assert.equal(easternDayStart(''), null);
  assert.deepEqual(parseDay(' 2024-02-29 '), { year: 2024, month: 2, day: 29 });
});

test('a late-evening UTC message shows its Eastern date', () => {
  // 03:30Z on Jan 2 is 22:30 EST on Jan 1.
  assert.equal(formatEasternDate(Date.UTC(2026, 0, 2, 3, 30)), 'Jan 1, 2026');
});

test('highlight marks every case-insensitive match', () => {
  assert.deepEqual(highlight('Pizza at pizza place', 'PIZZA'), [
    { text: 'Pizza', hit: true },
    { text: ' at ', hit: false },
    { text: 'pizza', hit: true },
    { text: ' place', hit: false },
  ]);
  assert.deepEqual(highlight('no match here', 'zzz'), [{ text: 'no match here', hit: false }]);
  assert.deepEqual(highlight('', 'a'), []);
});

test('snippet keeps the match in view of a long message', () => {
  const long = `${'word '.repeat(40)}the needle sits here ${'tail '.repeat(40)}`;
  const s = snippet(long, 'needle', 20);
  assert.ok(s.includes('needle'));
  assert.ok(s.startsWith('…') && s.endsWith('…'));
  assert.equal(snippet('short text', 'text'), 'short text');
});

test('search url encodes the query and trims slashes', () => {
  assert.equal(searchUrl('/api/threads/7/', ' fish & chips '), '/api/threads/7/search?q=fish%20%26%20chips');
  assert.equal(searchUrl('/api/share/abc', 'hi'), '/api/share/abc/search?q=hi');
});
