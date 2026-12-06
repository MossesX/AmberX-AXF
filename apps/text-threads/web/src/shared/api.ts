/**
 * The public share API as the shared page uses it: one conversation, read-only, no sign-in.
 *
 *   GET  /api/share/{token}                      {needsPasscode, thread | null}   404 when the link is gone
 *   POST /api/share/{token}/unlock  {passcode}   {ok, thread} + the unlock cookie; 403 wrong, 429 too many tries
 *
 * Everything the chat page loads afterwards (messages, search, media) hangs off `shareBase(token)`, so nothing
 * outside the one conversation is ever asked for.
 */

/** The conversation as a visitor sees it: a name and counts, never an id or the numbers. */
export interface SharedThread {
  name: string;
  isGroup: boolean;
  messageCount: number;
  /** Epoch milliseconds of the first and last message; null for an empty conversation. */
  firstAt: number | null;
  lastAt: number | null;
}

/** What GET /api/share/{token} says about a link. */
export type ShareLookup =
  | { kind: 'open'; thread: SharedThread }
  | { kind: 'locked' }
  | { kind: 'gone' }
  | { kind: 'error'; message: string };

/** What a passcode attempt came to. */
export type UnlockResult =
  | { kind: 'open'; thread: SharedThread }
  | { kind: 'wrong' }
  | { kind: 'limited'; retryAfterSeconds: number }
  | { kind: 'gone' }
  | { kind: 'error'; message: string };

export const UNREACHABLE = 'The server could not be reached. Check your connection and try again.';
export const UNEXPECTED = 'Something went wrong on the server. Try again in a moment.';

type Fetch = typeof fetch;

/** Root of everything one share link serves: `/api/share/<token>`. */
export function shareBase(token: string): string {
  return `/api/share/${encodeURIComponent(token)}`;
}

function isAbort(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === 'AbortError';
}

function toNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** The thread of an answer, or null when the answer carries none. */
export function parseThread(raw: unknown): SharedThread | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Record<string, unknown>;
  return {
    name: typeof t.name === 'string' ? t.name : '',
    isGroup: t.isGroup === true,
    messageCount: toNumber(t.messageCount) ?? 0,
    firstAt: toNumber(t.firstAt),
    lastAt: toNumber(t.lastAt),
  };
}

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await res.json();
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Looks a share link up. Aborting rejects with the AbortError; every other outcome is a `ShareLookup`. */
export async function fetchShare(token: string, signal?: AbortSignal, fetcher: Fetch = fetch): Promise<ShareLookup> {
  let res: Response;
  try {
    res = await fetcher(shareBase(token), { credentials: 'same-origin', headers: { Accept: 'application/json' }, signal });
  } catch (err) {
    if (isAbort(err)) throw err;
    return { kind: 'error', message: UNREACHABLE };
  }
  if (res.status === 404) return { kind: 'gone' };
  if (!res.ok) return { kind: 'error', message: UNEXPECTED };
  const body = await readJson(res);
  if (!body) return { kind: 'error', message: UNEXPECTED };
  if (body.needsPasscode === true) return { kind: 'locked' };
  const thread = parseThread(body.thread);
  return thread ? { kind: 'open', thread } : { kind: 'error', message: UNEXPECTED };
}

/** Seconds a 429 asks the visitor to wait (its Retry-After header); 0 when it does not say. */
export function retryAfterSeconds(res: Pick<Response, 'headers'>): number {
  const n = Number(res.headers.get('Retry-After'));
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : 0;
}

/** Tries a passcode. On success the server has set the unlock cookie, scoped to this link. */
export async function unlockShare(token: string, passcode: string, fetcher: Fetch = fetch): Promise<UnlockResult> {
  let res: Response;
  try {
    res = await fetcher(`${shareBase(token)}/unlock`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode }),
    });
  } catch {
    return { kind: 'error', message: UNREACHABLE };
  }
  if (res.status === 404) return { kind: 'gone' };
  if (res.status === 403) return { kind: 'wrong' };
  if (res.status === 429) return { kind: 'limited', retryAfterSeconds: retryAfterSeconds(res) };
  if (!res.ok) return { kind: 'error', message: UNEXPECTED };
  const thread = parseThread((await readJson(res))?.thread);
  return thread ? { kind: 'open', thread } : { kind: 'error', message: UNEXPECTED };
}

/** "Too many tries" in plain words, with the wait when the server gave one. */
export function limitedMessage(seconds: number): string {
  if (seconds <= 0) return 'Too many tries. Wait a while, then try again.';
  if (seconds < 90) return 'Too many tries. Wait a minute, then try again.';
  return `Too many tries. Try again in ${Math.ceil(seconds / 60)} minutes.`;
}
