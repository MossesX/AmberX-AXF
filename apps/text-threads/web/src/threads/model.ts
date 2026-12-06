/** Row model of the threads list: the API's thread, the row the grid draws, its share state, filter and sort. Pure. */
import { bytes, count, easternDate, easternDateTime, expiryMs, phones } from './format';

export interface ThreadShare { id: string | number; expiresAt: string | number | null; hasPasscode: boolean }
/** One thread as GET /api/threads sends it (dates are UTC ms). */
export interface Thread {
  id: string | number;
  name: string;
  numbers: string[];
  isGroup: boolean;
  messageCount: number;
  firstAt: number | null;
  lastAt: number | null;
  mediaBytes: number;
  share: ThreadShare | null;
}

export type ShareState = 'none' | 'active' | 'expired';
export type ShareTone = 'success' | 'warning' | undefined;

export interface ThreadRow {
  id: string;
  /** What the list calls the thread: its name, else its numbers, else its id. */
  title: string;
  thread: Thread;
  numbers: string;
  messages: string;
  first: string;
  last: string;
  firstFull: string;
  lastFull: string;
  size: string;
  shareState: ShareState;
  shareLabel: string;
  shareDetail: string;
  shareTone: ShareTone;
  /** lower-case text the filter box searches */
  haystack: string;
}

export function shareState(share: ThreadShare | null, now: number): ShareState {
  if (!share) return 'none';
  const until = expiryMs(share.expiresAt);
  return until !== null && until <= now ? 'expired' : 'active';
}

const SHARE_LABEL: Record<ShareState, string> = { none: 'Not shared', active: 'Shared', expired: 'Expired' };
const SHARE_TONE: Record<ShareState, ShareTone> = { none: undefined, active: 'success', expired: 'warning' };
const SHARE_ORDER: Record<ShareState, number> = { active: 0, expired: 1, none: 2 };

function shareDetail(share: ThreadShare | null, state: ShareState): string {
  if (!share) return 'No share link.';
  const until = expiryMs(share.expiresAt);
  const when = until === null ? 'No expiry' : `${state === 'expired' ? 'Expired' : 'Expires'} ${easternDateTime(until)}`;
  return `${when} · ${share.hasPasscode ? 'Passcode' : 'No passcode'}`;
}

export function toRow(t: Thread, now: number): ThreadRow {
  const id = String(t.id);
  const numbers = phones(t.numbers ?? []);
  const title = (t.name ?? '').trim() || numbers || `Thread ${id}`;
  const state = shareState(t.share, now);
  return {
    id, title, thread: t, numbers,
    messages: count(t.messageCount),
    first: easternDate(t.firstAt), last: easternDate(t.lastAt),
    firstFull: easternDateTime(t.firstAt), lastFull: easternDateTime(t.lastAt),
    size: bytes(t.mediaBytes),
    shareState: state, shareLabel: SHARE_LABEL[state], shareDetail: shareDetail(t.share, state), shareTone: SHARE_TONE[state],
    haystack: [title, numbers, (t.numbers ?? []).join(' '), (t.numbers ?? []).map((n) => n.replace(/\D/g, '')).join(' '), t.isGroup ? 'group' : '', SHARE_LABEL[state]].join(' ').toLowerCase(),
  };
}

export const toRows = (threads: readonly Thread[], now: number): ThreadRow[] => threads.map((t) => toRow(t, now));

export type ShowFilter = 'all' | 'shared' | 'unshared' | 'groups';
export const SHOW_FILTERS: { id: ShowFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'shared', label: 'Shared' },
  { id: 'unshared', label: 'Not shared' },
  { id: 'groups', label: 'Groups' },
];

const shows = (r: ThreadRow, show: ShowFilter): boolean =>
  show === 'all' || (show === 'shared' ? r.shareState !== 'none' : show === 'unshared' ? r.shareState === 'none' : r.thread.isGroup);

/** Rows that match the chip and every word typed in the filter box (name, numbers with or without punctuation, share state). */
export function filterRows(rows: readonly ThreadRow[], text: string, show: ShowFilter): ThreadRow[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) => shows(r, show) && words.every((w) => r.haystack.includes(w)));
}

export const showCount = (rows: readonly ThreadRow[], show: ShowFilter): number => rows.filter((r) => shows(r, show)).length;

/** Sort keys of the grid's columns. */
export const sortKeys = {
  name: (r: ThreadRow) => r.title.toLowerCase(),
  numbers: (r: ThreadRow) => r.numbers,
  messages: (r: ThreadRow) => r.thread.messageCount ?? 0,
  first: (r: ThreadRow) => r.thread.firstAt ?? 0,
  last: (r: ThreadRow) => r.thread.lastAt ?? 0,
  size: (r: ThreadRow) => r.thread.mediaBytes ?? 0,
  share: (r: ThreadRow) => SHARE_ORDER[r.shareState],
} satisfies Record<string, (r: ThreadRow) => string | number>;

export type GridSort = { col: string; dir: 1 | -1 } | null;
/** Columns that read best largest or newest first start descending. */
const DESC_FIRST = new Set(['messages', 'first', 'last', 'size']);
/** A header click: first click sorts, the second flips it, the third goes back to the list's own order (newest first). */
export function nextSort(cur: GridSort, col: string | null): GridSort {
  if (col === null) return null;
  const start: 1 | -1 = DESC_FIRST.has(col) ? -1 : 1;
  if (!cur || cur.col !== col) return { col, dir: start };
  return cur.dir === start ? { col, dir: start === 1 ? -1 : 1 } : null;
}

/** The list's own order: the thread with the newest message first. */
export const newestFirst = (rows: readonly ThreadRow[]): ThreadRow[] =>
  [...rows].sort((a, b) => (b.thread.lastAt ?? 0) - (a.thread.lastAt ?? 0) || a.title.localeCompare(b.title));

export const threadPath = (id: string | number): string => `/threads/${encodeURIComponent(String(id))}`;

/** Goes to the thread's page. A plain address change, so it works whatever the shell's router is. */
export function openThread(id: string | number): void {
  window.location.assign(threadPath(id));
}
