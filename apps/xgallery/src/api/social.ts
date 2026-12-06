/**
 * Likes and comments client (xgallery@1 "Likes and comments", server/routes/social.py).
 *
 * `{t}` is `media` or `posts`; the same routes serve both.
 *
 *   GET    /api/{t}/{id}/likes                    → { count, mine }
 *   PUT    /api/{t}/{id}/likes                    → { count, mine }       like; idempotent
 *   DELETE /api/{t}/{id}/likes                    → { count, mine }       unlike; idempotent
 *   GET    /api/{t}/{id}/comments?cursor=&limit=  → { items, next }       oldest first; `next` is '' on the last page
 *   POST   /api/{t}/{id}/comments                 → Comment               { body, name? }
 *   DELETE /api/{t}/{id}/comments/{commentId}     → 204                   the owner, or the visitor who wrote it
 *   PATCH  /api/{t}/{id}/comments/{commentId}     → Comment               owner; { hidden }
 *
 * Who is liking or commenting is an HttpOnly cookie the server sets (`xg_visitor`, or the owner session): nothing
 * about the visitor is held in script except the display name they last typed, which stays in this browser.
 *
 * A private album opened through its link carries the share token on every call (`share=<token>`): pass it, or let
 * `currentShare()` read it from the address bar.
 */
import { api, isHttpError } from '../lib/http';

export type SocialTarget = 'media' | 'post';

export interface Likes {
  count: number;
  /** this browser's visitor (or the owner) has liked it */
  mine: boolean;
}

export interface Comment {
  id: string;
  author: 'owner' | 'visitor';
  name: string;
  /** Plain text exactly as typed. Render it as text, never as HTML. */
  body: string;
  createdAt: string;
  /** written by this browser's visitor (or the owner, when signed in) */
  mine: boolean;
  /** Owner only: hidden from visitors. */
  hidden?: boolean;
}

export interface CommentPage {
  items: Comment[];
  /** cursor for the next page, '' at the end */
  next: string;
}

export interface SocialOptions {
  /** share token of the private album this target is being read through */
  share?: string;
  signal?: AbortSignal;
}

export interface ListCommentsOptions extends SocialOptions {
  cursor?: string;
  /** page size, 1–100 */
  limit?: number;
}

export const COMMENT_MAX = 2000;
export const NAME_MAX = 40;
export const DEFAULT_NAME = 'Guest';
export const COMMENTS_PAGE = 20;

const base = (target: SocialTarget, id: string) => `/${target === 'post' ? 'posts' : 'media'}/${encodeURIComponent(id)}`;
const query = (share?: string) => ({ share: share || undefined });

/**
 * The share token this page is being read under: `?share=<token>` on any screen, or the token of a `/s/<token>`
 * address. '' on the public site.
 */
export function currentShare(): string {
  if (typeof window === 'undefined') return '';
  const fromQuery = new URLSearchParams(window.location.search).get('share');
  if (fromQuery) return fromQuery;
  const m = /^\/s\/([^/]+)/.exec(window.location.pathname);
  const token = m?.[1] ?? '';
  try { return decodeURIComponent(token); } catch { return token; }
}

/* ---------------- frames ---------------- */

function asLikes(raw: unknown): Likes {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { count?: unknown; mine?: unknown; liked?: unknown };
  const count = Number(r.count);
  return { count: Number.isFinite(count) && count > 0 ? Math.floor(count) : 0, mine: r.mine === true || r.liked === true };
}

function asComment(raw: unknown): Comment | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  const body = typeof r.body === 'string' ? r.body : typeof r.text === 'string' ? r.text : '';
  const comment: Comment = {
    id: r.id,
    author: r.author === 'owner' ? 'owner' : 'visitor',
    name: typeof r.name === 'string' && r.name.trim() ? r.name : DEFAULT_NAME,
    body,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : '',
    mine: r.mine === true,
  };
  if (typeof r.hidden === 'boolean') comment.hidden = r.hidden;
  return comment;
}

/* ---------------- likes ---------------- */

export async function getLikes(target: SocialTarget, id: string, { share, signal }: SocialOptions = {}): Promise<Likes> {
  return asLikes(await api.get(`${base(target, id)}/likes`, { query: query(share), signal }));
}

/** Like (`true`) or unlike (`false`). Both are idempotent; the answer is the count after the change. */
export async function setLike(target: SocialTarget, id: string, liked: boolean, { share, signal }: SocialOptions = {}): Promise<Likes> {
  const path = `${base(target, id)}/likes`;
  const options = { query: query(share), signal };
  return asLikes(liked ? await api.put(path, undefined, options) : await api.delete(path, options));
}

/* ---------------- comments ---------------- */

/** One page of comments, oldest first. The owner also gets hidden ones, flagged `hidden`. */
export async function listComments(target: SocialTarget, id: string, { cursor, limit = COMMENTS_PAGE, share, signal }: ListCommentsOptions = {}): Promise<CommentPage> {
  const page = await api.get<{ items?: unknown; next?: unknown }>(`${base(target, id)}/comments`, {
    query: { cursor: cursor || undefined, limit, ...query(share) },
    signal,
  });
  const items = Array.isArray(page?.items) ? page.items.map(asComment).filter((c): c is Comment => c !== null) : [];
  return { items, next: typeof page?.next === 'string' ? page.next : '' };
}

/** Post a comment. The owner's name is his profile name whatever is sent. */
export async function addComment(target: SocialTarget, id: string, input: { body: string; name?: string }, { share, signal }: SocialOptions = {}): Promise<Comment> {
  const name = (input.name ?? '').trim().slice(0, NAME_MAX);
  const made = asComment(await api.post(`${base(target, id)}/comments`, { body: input.body.trim(), ...(name ? { name } : {}) }, { query: query(share), signal }));
  if (!made) throw new Error('The server did not return the comment.');
  return made;
}

/** Delete a comment: the owner any, a visitor their own. */
export async function deleteComment(target: SocialTarget, id: string, commentId: string, { share, signal }: SocialOptions = {}): Promise<void> {
  await api.delete(`${base(target, id)}/comments/${encodeURIComponent(commentId)}`, { query: query(share), signal });
}

/** Owner: hide a comment from visitors, or show it again. */
export async function setCommentHidden(target: SocialTarget, id: string, commentId: string, hidden: boolean, { share, signal }: SocialOptions = {}): Promise<Comment> {
  const changed = asComment(await api.patch(`${base(target, id)}/comments/${encodeURIComponent(commentId)}`, { hidden }, { query: query(share), signal }));
  if (!changed) throw new Error('The server did not return the comment.');
  return changed;
}

/* ---------------- remembered name ---------------- */

const NAME_KEY = 'xgallery:comment-name';

/** The display name this browser last commented with, '' when there is none. */
export function rememberedName(): string {
  try { return (window.localStorage.getItem(NAME_KEY) ?? '').slice(0, NAME_MAX); } catch { return ''; }
}

export function rememberName(name: string): void {
  try {
    const clean = name.trim().slice(0, NAME_MAX);
    if (clean) window.localStorage.setItem(NAME_KEY, clean);
    else window.localStorage.removeItem(NAME_KEY);
  } catch { /* storage is off (private mode): the name lasts for this page only */ }
}

/* ---------------- words ---------------- */

export const isAbort = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError';

/** Milliseconds the server asked the caller to wait (429), 0 when it did not say. */
function retryAfterMs(body: unknown): number {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const src = [b.detail, b.error, b].find((v) => v && typeof v === 'object') as Record<string, unknown> | undefined;
  const ms = Number(src?.retryAfterMs);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/** A sentence for a person, from whatever a call threw. */
export function socialErrorMessage(e: unknown, doing = 'do that'): string {
  if (isHttpError(e)) {
    if (e.code === 'rate_limited') {
      const s = Math.ceil(retryAfterMs(e.body) / 1000);
      const wait = !s ? 'a moment' : s < 90 ? `${s} second${s === 1 ? '' : 's'}` : `${Math.ceil(s / 60)} minutes`;
      return `That was a lot at once. Wait ${wait} and try again.`;
    }
    if (e.code === 'locked') return 'This album needs its password first.';
    if (e.code === 'invalid' && e.message) return e.message;
    if (e.status === 404) return 'This is no longer here.';
    if (e.status === 403) return 'You can’t do that here.';
    if (e.status === 401) return 'Sign in again to do that.';
    if (e.status >= 500) return `The gallery could not ${doing} just now. Try again in a moment.`;
    return e.message || `Could not ${doing}.`;
  }
  return `Could not ${doing}. Check your connection and try again.`;
}

/** "just now", "5 min ago", "3 h ago", "2 d ago", then the date. */
export function commentTime(at: string, now: number = Date.now()): string {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function commentFullTime(at: string): string {
  const t = Date.parse(at);
  return Number.isFinite(t) ? new Date(t).toLocaleString() : '';
}
