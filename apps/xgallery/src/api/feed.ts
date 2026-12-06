/**
 * Feed and posts client (xgallery@1, server/routes/feed.py).
 *
 *   GET    /api/feed?cursor=&limit=    → { items: Post[], next }   the public feed, newest first; '' ends it
 *   GET    /api/posts?cursor=&limit=   → { items: Post[], next }   visitor: as the feed. Owner: every post, hidden ones flagged
 *   POST   /api/posts                  → Post                      owner; { text?, mediaIds? }: text, media or both
 *   GET    /api/posts/{id}             → Post                      a hidden post is 404 for a visitor
 *   PATCH  /api/posts/{id}             → Post                      owner; { text?, mediaIds? } (mediaIds replaces the list)
 *   DELETE /api/posts/{id}             → 204                       owner; the media stays
 *
 * A post's media is the same shape the media client reads (`Media`), so a tile, a thumbnail and the `/m/<id>` link
 * work the same way here as in the library.
 */
import { api, isHttpError } from '../lib/http';
import type { Media } from './media';

/** Why the public feed does not list a post (owner only): its media turned private, or it was deleted. '' = listed. */
export type PostHidden = '' | 'private_media' | 'no_media';

export interface PostLikes {
  count: number;
  /** true when this browser (the owner, or this visitor) liked it */
  mine: boolean;
}

export interface Post {
  id: string;
  kind: string;
  /** plain text, may be '' */
  text: string;
  /** In post order. A visitor gets public media only; the owner gets all of it, private items flagged. */
  media: Media[];
  /** ISO time; the feed's order */
  publishedAt: string;
  createdAt: string;
  updatedAt: string;
  likes: PostLikes;
  commentCount: number;
  /** Owner only. */
  hidden?: PostHidden;
}

export interface PostPage {
  items: Post[];
  /** cursor for the next page, '' at the end */
  next: string;
}

export interface ListPostsOptions {
  cursor?: string;
  /** page size, 1–100 (the server's default is 30) */
  limit?: number;
  signal?: AbortSignal;
}

export interface PostInput {
  text?: string;
  /** media ids, in the order the post shows them */
  mediaIds?: string[];
}

export const POST_TEXT_MAX = 5000;
export const POST_MEDIA_MAX = 20;

const postPath = (id: string) => `/posts/${encodeURIComponent(id)}`;

/** A post as the screens read it: every field present whatever the server left out. */
function toPost(raw: unknown): Post {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Partial<Post>;
  const likes = (p.likes && typeof p.likes === 'object' ? p.likes : {}) as Partial<PostLikes>;
  const publishedAt = String(p.publishedAt || p.createdAt || '');
  return {
    id: String(p.id ?? ''),
    kind: typeof p.kind === 'string' && p.kind ? p.kind : 'post',
    text: typeof p.text === 'string' ? p.text : '',
    media: Array.isArray(p.media) ? p.media.filter((m): m is Media => !!m && typeof m === 'object' && typeof m.id === 'string') : [],
    publishedAt,
    createdAt: String(p.createdAt || publishedAt),
    updatedAt: String(p.updatedAt || p.createdAt || publishedAt),
    likes: { count: Number.isFinite(likes.count) ? Math.max(0, Number(likes.count)) : 0, mine: likes.mine === true },
    commentCount: Number.isFinite(p.commentCount) ? Math.max(0, Number(p.commentCount)) : 0,
    ...(typeof p.hidden === 'string' ? { hidden: p.hidden } : {}),
  };
}

function toPage(raw: unknown): PostPage {
  const page = (raw && typeof raw === 'object' ? raw : {}) as { items?: unknown; next?: unknown };
  const items = Array.isArray(page.items) ? page.items.map(toPost).filter((p) => p.id) : [];
  return { items, next: typeof page.next === 'string' ? page.next : '' };
}

const pageQuery = ({ cursor, limit }: ListPostsOptions) => ({ cursor: cursor || undefined, limit });

/** One page of the public feed. The same answer for everyone: it is what visitors see. */
export async function listFeed(options: ListPostsOptions = {}): Promise<PostPage> {
  return toPage(await api.get('/feed', { query: pageQuery(options), signal: options.signal }));
}

/** One page of posts. A visitor gets the feed; the owner gets every post, the ones the feed leaves out flagged `hidden`. */
export async function listPosts(options: ListPostsOptions = {}): Promise<PostPage> {
  return toPage(await api.get('/posts', { query: pageQuery(options), signal: options.signal }));
}

/** One post. A post the caller may not see answers 404, the same as one that does not exist. */
export async function getPost(id: string, signal?: AbortSignal): Promise<Post> {
  return toPost(await api.get(postPath(id), { signal }));
}

/** Owner: publish a post. It needs text, media or both; the media must be ready and not private. */
export async function createPost(input: PostInput): Promise<Post> {
  return toPost(await api.post('/posts', { text: input.text?.trim() ?? '', mediaIds: input.mediaIds ?? [] }));
}

/** Owner: change a post's text, its media (the list replaces what was there, in that order), or both. */
export async function updatePost(id: string, change: PostInput): Promise<Post> {
  const body: PostInput = {};
  if (change.text !== undefined) body.text = change.text.trim();
  if (change.mediaIds !== undefined) body.mediaIds = change.mediaIds;
  return toPost(await api.patch(postPath(id), body));
}

/** Owner: delete a post with its likes and comments. Its photos and videos stay in the library. */
export async function deletePost(id: string): Promise<void> {
  await api.delete(postPath(id));
}

/** A sentence for a person, from any failure of this client. */
export function feedErrorMessage(e: unknown): string {
  if (e instanceof DOMException && e.name === 'AbortError') return 'Cancelled.';
  if (isHttpError(e)) {
    switch (e.code) {
      case 'private_media': return 'A post cannot show a photo or video from a private album. Take it off the post, or make the album public.';
      case 'not_ready': return 'One of those is still being processed. Give it a moment and post again.';
      case 'limit_reached': return `A post holds at most ${POST_MEDIA_MAX} photos and videos.`;
      case 'not_found': return 'That post is not in the feed any more.';
      case 'bad_cursor': return 'The feed changed while you were reading. Reload to start from the top.';
      default:
        if (e.status === 401 || e.status === 403) return 'Sign in as the owner to do this.';
        if (e.status === 0 || e.code === 'network') return 'Could not reach the server. Check the connection and try again.';
        if (e.status >= 500) return 'The server could not do that just now. Try again.';
        return e.message || 'That did not work.';
    }
  }
  if (e instanceof TypeError) return 'Could not reach the server. Check the connection and try again.';
  return e instanceof Error && e.message ? e.message : 'That did not work.';
}

/* ---------------- display helpers shared by the feed screens ---------------- */

function toDate(at: string): Date | null {
  const d = new Date(at);
  return at && !Number.isNaN(d.getTime()) ? d : null;
}

/** "now", "5m", "3h", "2d", then a short date once it is older than a week (with the year when it is not this one). */
export function timeAgo(at: string, now: number = Date.now()): string {
  const d = toDate(at);
  if (!d) return '';
  const s = Math.round((now - d.getTime()) / 1000);
  if (s >= 0 && s < 60) return 'now';
  if (s >= 0 && s < 3600) return `${Math.floor(s / 60)}m`;
  if (s >= 0 && s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s >= 0 && s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}

/** The full date and time, for a tooltip. */
export function fullTime(at: string): string {
  const d = toDate(at);
  return d ? d.toLocaleString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
}

/** 1 → "1 like", 2400 → "2,400 likes". */
export function countLabel(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}
