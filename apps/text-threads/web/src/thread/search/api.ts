/**
 * Thread search request. `base` is the thread's API root: /api/threads/<id> for the admin page, /api/share/<token> for
 * a share link (the passcode cookie, when there is one, rides along with same-origin credentials).
 *
 *   GET <base>/search?q=   {messages: [{id, body, sentAt (ms UTC), senderName, direction, ...}]}
 */

export interface SearchHit {
  id: number;
  body: string | null;
  sentAt: number;
  senderName: string | null;
  direction: string;
}

/** Shortest query sent to the server; one letter matches nearly every message of a long thread. */
export const MIN_QUERY = 2;

export function searchUrl(base: string, q: string): string {
  return `${base.replace(/\/+$/, '')}/search?q=${encodeURIComponent(q.trim())}`;
}

export async function searchMessages(base: string, q: string, signal?: AbortSignal): Promise<SearchHit[]> {
  const res = await fetch(searchUrl(base, q), { credentials: 'same-origin', headers: { Accept: 'application/json' }, signal });
  if (res.status === 401) throw new Error('This conversation is locked. Enter the passcode first.');
  if (!res.ok) throw new Error(`Search failed (${res.status}).`);
  const data = (await res.json()) as { messages?: SearchHit[] };
  return Array.isArray(data.messages) ? data.messages : [];
}
