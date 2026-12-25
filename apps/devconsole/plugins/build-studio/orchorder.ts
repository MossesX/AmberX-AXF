/**
 * The Orchestrator's default order and its date and time column (Brett, Dec 18 2026: "I want it to automatically put
 * building at top, testing underneath, then merging, and then queued and pending." … "You need a date and time column.").
 *
 * Brought over from the old console's Build Studio (`web/orchorder.ts`) as it was. Pure data only: no DOM, no I/O.
 */

/**
 * Status groups top to bottom: building (splitting just before it), testing (CI running, then fix-pr / fixing right
 * under it), merging (built, then landing), queued, pending. Anything else (stopping, failed, landed, recalled, a status
 * added later) goes after those, in this order and then by name.
 */
export const STATUS_ORDER: readonly string[] = [
  'splitting', 'building',
  'testing', 'fix-pr', 'fixing',
  'built', 'merging', 'landing',
  'queued',
  'pending',
  'stopping', 'failed', 'landed', 'recalled',
];
/** The groups the default order names, in plain words (help text, menus). */
export const ORDER_WORDS = 'building, testing, merging, queued, pending';

/** A status's place in the default order (unknown statuses after every known one). */
export const statusRank = (status: string): number => { const i = STATUS_ORDER.indexOf(status); return i >= 0 ? i : STATUS_ORDER.length; };

export interface OrderRow { id: string; status: string; queueRank?: number; statusAt?: string }

const t = (iso?: string | null) => { const n = iso ? Date.parse(iso) : NaN; return Number.isNaN(n) ? 0 : n; };

/**
 * The default order: by status group (STATUS_ORDER), and inside a group by queue order (the queue's own list first,
 * then each build's queue rank), then the longest in that status first. Never changes the array it gets.
 */
export function defaultOrder<R extends OrderRow>(rows: readonly R[], queue: readonly string[] = []): R[] {
  const qi = (r: R) => { const i = queue.indexOf(r.id); return i >= 0 ? i : Number.MAX_SAFE_INTEGER; };
  const rank = (r: R) => (Number.isFinite(r.queueRank) ? (r.queueRank as number) : Number.MAX_SAFE_INTEGER);
  return [...rows].sort((a, b) => statusRank(a.status) - statusRank(b.status) || (a.status < b.status ? -1 : a.status > b.status ? 1 : 0)
    || qi(a) - qi(b) || rank(a) - rank(b) || t(a.statusAt) - t(b.statusAt));
}

/* ---------------------------------------------------------------- the date and time column, Eastern */

const TZ = 'America/New_York';
const shortFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
/** Short and readable, Eastern: "Dec 18, 4:17 PM"; "—" when there is no time. */
export const shortStamp = (iso?: string | null): string => (t(iso) ? shortFmt.format(new Date(iso!)) : '—');

export interface TimesRow { statusAt?: string; sentAt?: string; startedAt?: string; finishedAt?: string; history?: { to: string; at: string }[] }

/** When the build was queued: its last move to queued, else when it was sent. */
export function queuedAt(r: TimesRow): string {
  const h = [...(r.history ?? [])].reverse().find((x) => x.to === 'queued');
  return h?.at || r.sentAt || '';
}

/** The expanded row's times: queued, started, finished (each "—" when it hasn't happened). */
export function timesLine(r: TimesRow): { id: string; label: string; text: string }[] {
  return [
    { id: 'queued', label: 'Queued', text: shortStamp(queuedAt(r)) },
    { id: 'started', label: 'Started', text: shortStamp(r.startedAt) },
    { id: 'finished', label: 'Finished', text: shortStamp(r.finishedAt) },
  ];
}

/* ---------------------------------------------------------------- show and hide columns (every grid) */

/** A grid's hidden columns after a column action: hide, show, toggle one, `all` (show every column). `reset` clears the
 *  setting instead (back to the grid's defaults), so it never reaches here. */
export function nextHidden(hidden: readonly string[], col: string, how: string): string[] {
  if (how === 'all') return [];
  return how === 'hide' || (how === 'toggle' && !hidden.includes(col)) ? [...new Set([...hidden, col])] : hidden.filter((x) => x !== col);
}

/** True when the hidden columns differ from the defaults (so "Reset columns" would change something). */
export const hiddenDiffers = (defaults: readonly string[], hidden: readonly string[]) => defaults.length !== hidden.length || defaults.some((x) => !hidden.includes(x));

/* ---------------------------------------------------------------- queue order (drag, Queue order submenu, front / back) */

export interface QueueRow { id: string; emergency?: boolean }
/** Where a queued build sits in its queue and the places it may take (1-based): emergency sends stay ahead of the rest,
 *  so a build moves only inside its own group (the server's model.queue_places). null = not in this queue. */
export interface QueuePlaces { place: number; size: number; first: number; last: number }
export function queuePlaces(queue: readonly string[], rows: readonly QueueRow[], id: string): QueuePlaces | null {
  const i = queue.indexOf(id);
  if (i < 0) return null;
  const em = new Set(rows.filter((r) => r.emergency).map((r) => r.id));
  const ems = queue.filter((x) => em.has(x)).length;
  const mine = em.has(id);
  return { place: i + 1, size: queue.length, first: mine ? 1 : ems + 1, last: mine ? ems : queue.length };
}

/** The place a build dragged onto another queued build lands on (1-based), or null when the drop isn't a queue move
 *  (either one isn't in the queue, or it lands outside the places it may take). */
export function dropPlace(queue: readonly string[], rows: readonly QueueRow[], from: string, onto: string, pos: 'before' | 'after' | 'inside'): number | null {
  const pl = queuePlaces(queue, rows, from);
  if (!pl || from === onto || !queue.includes(onto)) return null;
  const rest = queue.filter((x) => x !== from);
  const at = rest.indexOf(onto) + (pos === 'after' ? 1 : 0) + 1;
  return at >= pl.first && at <= pl.last && at !== pl.place ? at : null;
}

/** The Queue full pop-up's starting value: one past what is queued now (never under the limit + 1), in range. */
export const raisedLimit = (q: { limit: number; count: number; max: number }) => Math.min(q.max, Math.max(q.limit, q.count) + 1);
