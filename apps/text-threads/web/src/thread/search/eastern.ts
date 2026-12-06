/**
 * Eastern-time helpers for thread search: the day a message falls on, the UTC instant an Eastern day starts, and the
 * pieces of a message body to highlight. Pure functions (no React, no DOM) so node:test runs them directly.
 *
 * Every date the thread page shows is America/New_York. A picked day means "from midnight that day in New York", which
 * is 05:00 UTC in winter (EST, UTC-5) and 04:00 UTC in summer (EDT, UTC-4). Midnight always exists in New York (the
 * clocks change at 02:00), so the start of a day is never ambiguous.
 */

export const EASTERN = 'America/New_York';

const partsFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: EASTERN, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

const dateFormat = new Intl.DateTimeFormat('en-US', { timeZone: EASTERN, month: 'short', day: 'numeric', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('en-US', { timeZone: EASTERN, hour: 'numeric', minute: '2-digit' });

interface WallClock { year: number; month: number; day: number; hour: number; minute: number; second: number }

function wallClock(ms: number): WallClock {
  const out: Record<string, number> = {};
  for (const p of partsFormat.formatToParts(new Date(ms))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  const n = (k: string) => out[k] ?? 0;
  // Some engines print midnight as 24 even with h23; it is the same instant as 00.
  return { year: n('year'), month: n('month'), day: n('day'), hour: n('hour') === 24 ? 0 : n('hour'), minute: n('minute'), second: n('second') };
}

/** Eastern offset from UTC at `ms`, in ms: -5 h (EST) or -4 h (EDT). */
export function easternOffset(ms: number): number {
  const w = wallClock(ms);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Parses `YYYY-MM-DD` (what a date input gives). Null for anything else, including impossible days. */
export function parseDay(value: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return { year, month, day };
}

/** UTC ms of 00:00 America/New_York on the day `YYYY-MM-DD`; null when the value is not a real day. */
export function easternDayStart(value: string): number | null {
  const d = parseDay(value);
  if (!d) return null;
  const wall = Date.UTC(d.year, d.month - 1, d.day);
  // First guess with the offset at UTC midnight, then once more with the offset at the guessed instant: on the two
  // change days the offset at UTC midnight (evening before in New York) can differ from the one at New York midnight.
  let t = wall - easternOffset(wall);
  const off = easternOffset(t);
  t = wall - off;
  return t;
}

/** The Eastern calendar day `ms` falls on, as `YYYY-MM-DD` (the date input's value format). */
export function easternDay(ms: number): string {
  const w = wallClock(ms);
  return `${String(w.year).padStart(4, '0')}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')}`;
}

/** "Mar 8, 2026" in Eastern time. */
export function formatEasternDate(ms: number): string {
  return dateFormat.format(new Date(ms));
}

/** "3:07 PM" in Eastern time. */
export function formatEasternTime(ms: number): string {
  return timeFormat.format(new Date(ms));
}

export interface Piece { text: string; hit: boolean }

/** Splits `text` into plain and matching pieces for every case-insensitive occurrence of `query`. */
export function highlight(text: string, query: string): Piece[] {
  const q = query.trim();
  if (!q || !text) return text ? [{ text, hit: false }] : [];
  const hay = text.toLowerCase();
  const needle = q.toLowerCase();
  const out: Piece[] = [];
  let from = 0;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) {
    if (i > from) out.push({ text: text.slice(from, i), hit: false });
    out.push({ text: text.slice(i, i + needle.length), hit: true });
    from = i + needle.length;
  }
  if (from < text.length) out.push({ text: text.slice(from), hit: false });
  return out;
}

/**
 * A short window of `text` around the first match, so a long message still shows its hit in a one- or two-line row.
 * Cuts on word boundaries where it can and marks cut ends with an ellipsis.
 */
export function snippet(text: string, query: string, context = 60): string {
  const body = (text || '').replace(/\s+/g, ' ').trim();
  const q = query.trim().toLowerCase();
  const i = q ? body.toLowerCase().indexOf(q) : -1;
  if (body.length <= context * 2 + q.length) return body;
  if (i === -1) return body.slice(0, context * 2).trimEnd() + '…';
  let start = Math.max(0, i - context);
  let end = Math.min(body.length, i + q.length + context);
  if (start > 0) {
    const space = body.indexOf(' ', start);
    if (space !== -1 && space < i) start = space + 1;
  }
  if (end < body.length) {
    const space = body.lastIndexOf(' ', end);
    if (space > i + q.length) end = space;
  }
  return (start > 0 ? '…' : '') + body.slice(start, end) + (end < body.length ? '…' : '');
}
