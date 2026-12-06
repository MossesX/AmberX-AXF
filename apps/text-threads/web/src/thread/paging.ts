/**
 * The thread page's data side: the message API, the window of pages kept in the DOM, and the rows drawn from it.
 * Pure, no React. `base` is `/api/threads/<id>` for the admin and `/api/share/<token>` for a shared link; both
 * answer the same shapes.
 *
 *   GET <base>/messages?before=&after=&around=&limit=  ->  {messages, hasMoreBefore, hasMoreAfter}
 *
 * `before` / `after` are message ids, `around` is a UTC ms timestamp; none of them gives the newest page.
 * Messages always arrive oldest first.
 */

export type MessageId = number | string;

export interface Attachment {
  id: MessageId;
  contentType: string | null;
  filename: string | null;
  size: number;
}

export interface Message {
  id: MessageId;
  kind: string;
  direction: 'in' | 'out';
  senderNumber: string | null;
  senderName: string | null;
  body: string | null;
  /** UTC ms. */
  sentAt: number;
  attachments: Attachment[];
}

export interface MessagePage {
  messages: Message[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}

/** Where a jump lands: a moment (jump to a date) or one message (a search hit; `around` is its sentAt when known). */
export type JumpTarget = { around: number } | { messageId: MessageId; around?: number };

/** Messages asked for per request. */
export const PAGE_SIZE = 100;
/** Messages kept in the DOM; whole pages beyond this are dropped from the far end. */
export const MAX_MESSAGES = 500;

export const EASTERN = 'America/New_York';

export class ThreadApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ThreadApiError';
  }
}

export interface PageQuery {
  before?: MessageId;
  after?: MessageId;
  around?: number;
  limit?: number;
}

export function messagesUrl(base: string, query: PageQuery = {}): string {
  const q = new URLSearchParams();
  if (query.before !== undefined) q.set('before', String(query.before));
  else if (query.after !== undefined) q.set('after', String(query.after));
  else if (query.around !== undefined) q.set('around', String(Math.trunc(query.around)));
  q.set('limit', String(query.limit ?? PAGE_SIZE));
  return `${base.replace(/\/+$/, '')}/messages?${q.toString()}`;
}

/** The download address of one attachment. */
export function mediaUrl(base: string, attachmentId: MessageId): string {
  return `${base.replace(/\/+$/, '')}/media/${encodeURIComponent(String(attachmentId))}`;
}

function cleanMessage(raw: unknown): Message | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (typeof m.id !== 'number' && typeof m.id !== 'string') return null;
  const attachments = Array.isArray(m.attachments) ? m.attachments : [];
  return {
    id: m.id,
    kind: typeof m.kind === 'string' ? m.kind : 'sms',
    direction: m.direction === 'out' ? 'out' : 'in',
    senderNumber: typeof m.senderNumber === 'string' && m.senderNumber ? m.senderNumber : null,
    senderName: typeof m.senderName === 'string' && m.senderName ? m.senderName : null,
    body: typeof m.body === 'string' && m.body ? m.body : null,
    sentAt: typeof m.sentAt === 'number' && Number.isFinite(m.sentAt) ? m.sentAt : 0,
    attachments: attachments
      .filter((a): a is Record<string, unknown> => !!a && typeof a === 'object' && (typeof (a as { id?: unknown }).id === 'number' || typeof (a as { id?: unknown }).id === 'string'))
      .map((a) => ({
        id: a.id as MessageId,
        contentType: typeof a.contentType === 'string' ? a.contentType : null,
        filename: typeof a.filename === 'string' && a.filename ? a.filename : null,
        size: typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : 0,
      })),
  };
}

export async function fetchPage(base: string, query: PageQuery = {}, signal?: AbortSignal): Promise<MessagePage> {
  let res: Response;
  try {
    res = await fetch(messagesUrl(base, query), { credentials: 'same-origin', headers: { Accept: 'application/json' }, signal });
  } catch (e) {
    if ((e as { name?: string } | null)?.name === 'AbortError') throw e;
    throw new ThreadApiError('The server could not be reached. Check the connection and try again.', 0);
  }
  let data: unknown = null;
  try { data = await res.json(); } catch { /* not JSON: an error page or the sign-in wall */ }
  if (!res.ok) {
    const detail = (data as { detail?: unknown } | null)?.detail;
    if (res.status === 404) throw new ThreadApiError('This conversation is not available. It may have been deleted, or the link has ended.', 404);
    if (res.status === 401 || res.status === 403) throw new ThreadApiError('This conversation is locked. Sign in or unlock it, then reload.', res.status);
    throw new ThreadApiError(typeof detail === 'string' && detail ? detail : `The server answered ${res.status}.`, res.status);
  }
  const page = data as Partial<MessagePage> | null;
  if (!page || !Array.isArray(page.messages)) throw new ThreadApiError('The server sent no messages. You may be signed out: reload the page.', res.status);
  return {
    messages: page.messages.map(cleanMessage).filter((m): m is Message => m !== null),
    hasMoreBefore: !!page.hasMoreBefore,
    hasMoreAfter: !!page.hasMoreAfter,
  };
}

/**
 * The page that holds one message. With the message's time (`around`) that is one request; without it, or when many
 * messages share that millisecond, the page is put together from the messages just older and the ones from it on.
 */
export async function fetchPageWith(base: string, messageId: MessageId, around?: number, signal?: AbortSignal): Promise<MessagePage> {
  const has = (page: MessagePage) => page.messages.some((m) => sameId(m.id, messageId));
  if (around !== undefined && Number.isFinite(around)) {
    const page = await fetchPage(base, { around }, signal);
    if (has(page)) return page;
  }
  const half = Math.floor(PAGE_SIZE / 2);
  const older = await fetchPage(base, { before: messageId, limit: half }, signal);
  const pivot = older.messages[older.messages.length - 1];
  if (!pivot) {
    // nothing older: the message opens the thread (or does not exist, and the thread's first page is the best answer)
    return fetchPage(base, { around: 0 }, signal);
  }
  const newer = await fetchPage(base, { after: pivot.id, limit: PAGE_SIZE - half }, signal);
  return { messages: [...older.messages, ...newer.messages], hasMoreBefore: older.hasMoreBefore, hasMoreAfter: newer.hasMoreAfter };
}

export const sameId = (a: MessageId, b: MessageId): boolean => String(a) === String(b);

/* ---- the window of pages kept in the DOM ------------------------------------------------------------------ */

export interface WindowPage {
  /** Stable React key. */
  key: number;
  messages: Message[];
}

export interface MessageWindow {
  pages: WindowPage[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  /** Next page key. */
  seq: number;
}

export const EMPTY_WINDOW: MessageWindow = { pages: [], hasMoreBefore: false, hasMoreAfter: false, seq: 0 };

export const windowCount = (w: MessageWindow): number => w.pages.reduce((n, p) => n + p.messages.length, 0);
export const firstMessage = (w: MessageWindow): Message | undefined => w.pages[0]?.messages[0];
export function lastMessage(w: MessageWindow): Message | undefined {
  const page = w.pages[w.pages.length - 1];
  return page?.messages[page.messages.length - 1];
}
export const hasMessage = (w: MessageWindow, id: MessageId): boolean => w.pages.some((p) => p.messages.some((m) => sameId(m.id, id)));

function fresh(w: MessageWindow, messages: Message[]): Message[] {
  const seen = new Set<string>();
  for (const p of w.pages) for (const m of p.messages) seen.add(String(m.id));
  return messages.filter((m) => {
    const id = String(m.id);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** A window holding exactly one page (the first load, or a jump elsewhere in the thread). */
export function resetWindow(page: MessagePage, seq = 0): MessageWindow {
  const messages = fresh(EMPTY_WINDOW, page.messages);
  return {
    pages: messages.length ? [{ key: seq, messages }] : [],
    hasMoreBefore: page.hasMoreBefore,
    hasMoreAfter: page.hasMoreAfter,
    seq: seq + 1,
  };
}

/** Adds an older page on top; pages far below are dropped once the window is over `max` messages. */
export function prependPage(w: MessageWindow, page: MessagePage, max = MAX_MESSAGES): MessageWindow {
  const messages = fresh(w, page.messages);
  const pages = messages.length ? [{ key: w.seq, messages }, ...w.pages] : [...w.pages];
  let hasMoreAfter = w.hasMoreAfter;
  let total = pages.reduce((n, p) => n + p.messages.length, 0);
  while (pages.length > 2 && total - pages[pages.length - 1]!.messages.length >= max) {
    total -= pages.pop()!.messages.length;
    hasMoreAfter = true;
  }
  return { pages, hasMoreBefore: page.hasMoreBefore, hasMoreAfter, seq: w.seq + 1 };
}

/** Adds a newer page at the bottom; pages far above are dropped once the window is over `max` messages. */
export function appendPage(w: MessageWindow, page: MessagePage, max = MAX_MESSAGES): MessageWindow {
  const messages = fresh(w, page.messages);
  const pages = messages.length ? [...w.pages, { key: w.seq, messages }] : [...w.pages];
  let hasMoreBefore = w.hasMoreBefore;
  let total = pages.reduce((n, p) => n + p.messages.length, 0);
  while (pages.length > 2 && total - pages[0]!.messages.length >= max) {
    total -= pages.shift()!.messages.length;
    hasMoreBefore = true;
  }
  return { pages, hasMoreBefore, hasMoreAfter: page.hasMoreAfter, seq: w.seq + 1 };
}

/* ---- rows ------------------------------------------------------------------------------------------------- */

const dayKeyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: EASTERN, year: 'numeric', month: '2-digit', day: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: EASTERN, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: EASTERN, hour: 'numeric', minute: '2-digit' });
const fullFmt = new Intl.DateTimeFormat('en-US', { timeZone: EASTERN, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' });

/** The Eastern calendar day of a UTC ms timestamp: "2024-03-04". */
export const easternDayKey = (ms: number): string => dayKeyFmt.format(ms);
/** "Monday, March 4, 2024" (Eastern). */
export const easternDay = (ms: number): string => dayFmt.format(ms);
/** "9:05 PM" (Eastern). */
export const easternTime = (ms: number): string => timeFmt.format(ms);
/** "Mon, Mar 4, 2024, 9:05:12 PM EST". */
export const easternFull = (ms: number): string => fullFmt.format(ms);
/** ISO form for <time dateTime>. */
export const isoTime = (ms: number): string => new Date(ms).toISOString();

/** Who sent a message, as shown on a group thread. */
export function senderLabel(m: Message): string {
  return m.senderName || m.senderNumber || 'Unknown';
}

const senderKey = (m: Message): string => (m.direction === 'out' ? 'out' : `in:${m.senderNumber ?? m.senderName ?? ''}`);

/** Messages from one sender this close together read as one run: the name shows once, the tail once. */
export const RUN_GAP_MS = 5 * 60 * 1000;

export type Row =
  | { type: 'day'; key: string; dayKey: string; at: number }
  | { type: 'message'; key: string; message: Message; firstOfRun: boolean; lastOfRun: boolean };

/**
 * The rows of one page. `prev` / `next` are the messages on either side of the page, so a day divider is drawn once
 * per day and runs join across page edges. A page's rows depend only on those three inputs, so a page that did not
 * change is not rendered again.
 */
export function pageRows(messages: readonly Message[], prev?: Message, next?: Message): Row[] {
  const rows: Row[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    const before = i > 0 ? messages[i - 1] : prev;
    const after = i < messages.length - 1 ? messages[i + 1] : next;
    const day = easternDayKey(m.sentAt);
    const newDay = !before || easternDayKey(before.sentAt) !== day;
    if (newDay) rows.push({ type: 'day', key: `d${day}:${m.id}`, dayKey: day, at: m.sentAt });
    const joins = (a: Message, b: Message) => senderKey(a) === senderKey(b) && Math.abs(b.sentAt - a.sentAt) <= RUN_GAP_MS && easternDayKey(a.sentAt) === easternDayKey(b.sentAt);
    rows.push({
      type: 'message',
      key: `m${m.id}`,
      message: m,
      firstOfRun: newDay || !before || !joins(before, m),
      lastOfRun: !after || !joins(m, after),
    });
  }
  return rows;
}

/** True once the loaded messages show more than one other person: the thread is a group. */
export function looksLikeGroup(w: MessageWindow): boolean {
  let first: string | null = null;
  for (const p of w.pages) {
    for (const m of p.messages) {
      if (m.direction !== 'in') continue;
      const who = m.senderNumber ?? m.senderName;
      if (!who) continue;
      if (first === null) first = who;
      else if (who !== first) return true;
    }
  }
  return false;
}

export function formatSize(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = Number.isFinite(n) && n > 0 ? n : 0;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u += 1; }
  return `${v.toFixed(u === 0 || v >= 100 ? 0 : 1)} ${units[u]}`;
}
