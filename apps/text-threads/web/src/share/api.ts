/**
 * Share-link API: create and revoke the public link to one thread.
 *
 *   POST   /api/threads/{id}/shares  {expiresAt?, passcode?}  -> CreatedShare (the token and url are shown once)
 *   GET    /api/shares                                        -> ShareRecord[]
 *   DELETE /api/shares/{id}                                   -> {ok, id}
 *
 * The request builders are pure (no fetch) so they can be tested without a server. Expiry dates picked in the
 * form are calendar days in Eastern time; a link given a day stays good until the end of that day there.
 */

export const SHARE_TIME_ZONE = 'America/New_York';

/** The share state the threads list hands to the dialog. */
export interface ShareState {
  id: number | string;
  expiresAt: string | null;
  hasPasscode: boolean;
}

/** What POST returns: the token and url exist only in this response. */
export interface CreatedShare {
  id: number;
  threadId?: number;
  token: string;
  url: string;
  expiresAt: string | null;
  hasPasscode: boolean;
}

export interface ShareRecord {
  id: number;
  threadId: number;
  threadName: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string | null;
  hasPasscode: boolean;
  state: 'live' | 'expired' | 'revoked';
}

export interface ShareForm {
  /** YYYY-MM-DD from the date control, or empty for no expiry. */
  expiryDate?: string;
  /** Empty for no passcode. */
  passcode?: string;
}

export interface ApiRequest {
  method: 'GET' | 'POST' | 'DELETE';
  url: string;
  headers: Record<string, string>;
  body?: string;
}

/** Wall-clock parts of `at` in a time zone. */
function zoneParts(at: Date, timeZone: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  const f = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' });
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(at)) if (part.type !== 'literal') p[part.type] = Number(part.value);
  return { y: p.year ?? 0, mo: p.month ?? 0, d: p.day ?? 0, h: p.hour ?? 0, mi: p.minute ?? 0, s: p.second ?? 0 };
}

/**
 * The last second of a calendar day (YYYY-MM-DD) in `timeZone`, as an ISO-8601 UTC string. Null for anything that
 * is not a real date.
 */
export function endOfDayIso(date: string, timeZone: string = SHARE_TIME_ZONE): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const wall = Date.UTC(y, mo - 1, d, 23, 59, 59);
  const check = new Date(wall);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  // Guess the instant as if the zone were UTC, then shift by the zone's offset at that instant (twice, for DST edges).
  let at = wall;
  for (let i = 0; i < 2; i++) {
    const p = zoneParts(new Date(at), timeZone);
    const seen = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
    at += wall - seen;
  }
  return new Date(at).toISOString();
}

/** Today's date (YYYY-MM-DD) in `timeZone`: the earliest expiry the form accepts. */
export function todayIn(timeZone: string = SHARE_TIME_ZONE, now: Date = new Date()): string {
  const p = zoneParts(now, timeZone);
  return `${String(p.y).padStart(4, '0')}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/** The JSON body for a new link: keys are left out when the field is empty. Throws on a bad date. */
export function createShareBody(form: ShareForm, timeZone: string = SHARE_TIME_ZONE): { expiresAt?: string; passcode?: string } {
  const body: { expiresAt?: string; passcode?: string } = {};
  const date = (form.expiryDate ?? '').trim();
  if (date) {
    const iso = endOfDayIso(date, timeZone);
    if (!iso) throw new Error('The expiry date is not a valid date.');
    body.expiresAt = iso;
  }
  const passcode = form.passcode ?? '';
  if (passcode.trim()) body.passcode = passcode;
  return body;
}

export function createShareRequest(threadId: number | string, form: ShareForm, timeZone: string = SHARE_TIME_ZONE): ApiRequest {
  return {
    method: 'POST',
    url: `/api/threads/${encodeURIComponent(String(threadId))}/shares`,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(createShareBody(form, timeZone)),
  };
}

export function listSharesRequest(): ApiRequest {
  return { method: 'GET', url: '/api/shares', headers: { Accept: 'application/json' } };
}

export function revokeShareRequest(shareId: number | string): ApiRequest {
  return { method: 'DELETE', url: `/api/shares/${encodeURIComponent(String(shareId))}`, headers: { Accept: 'application/json' } };
}

/** The server's `detail` text when there is one, else the HTTP status. */
async function failure(res: Response): Promise<Error> {
  let detail = '';
  try {
    const data = (await res.json()) as { detail?: unknown };
    if (typeof data?.detail === 'string') detail = data.detail;
  } catch {
    /* not JSON */
  }
  return new Error(detail || `The server answered ${res.status}${res.statusText ? ` ${res.statusText}` : ''}.`);
}

async function send<T>(req: ApiRequest): Promise<T> {
  const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, credentials: 'same-origin' });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as T;
}

export function createShare(threadId: number | string, form: ShareForm): Promise<CreatedShare> {
  return send<CreatedShare>(createShareRequest(threadId, form));
}

export function listShares(): Promise<ShareRecord[]> {
  return send<ShareRecord[]>(listSharesRequest());
}

export function revokeShare(shareId: number | string): Promise<{ ok: boolean; id: number }> {
  return send<{ ok: boolean; id: number }>(revokeShareRequest(shareId));
}

/** "Dec 31, 2026, 11:59 PM EST" style text for an ISO instant, in Eastern time. */
export function formatExpiry(iso: string, timeZone: string = SHARE_TIME_ZONE): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return new Intl.DateTimeFormat('en-US', { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(at) + ' ET';
}
