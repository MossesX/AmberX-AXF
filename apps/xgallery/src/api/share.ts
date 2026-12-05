/**
 * Private albums and share links client (xgallery@1, server/routes/share.py).
 *
 * Owner
 *   getAlbumPrivacy(id)              GET    /api/albums/{id}/privacy      private, has-password, the current link
 *   setAlbumPrivate(id, on)          PUT    /api/albums/{id}/privacy      { private }; turning private makes a link
 *   setAlbumPassword(id, password)   PUT    /api/albums/{id}/privacy      { password }, 4 to 128 characters
 *   clearAlbumPassword(id)           PUT    /api/albums/{id}/privacy      { password: null }
 *   makeShareLink(id)                POST   /api/albums/{id}/share        the current link, made when there is none
 *   revokeShareLink(id)              DELETE /api/albums/{id}/share        every live link dies, a new one takes over
 *
 * Visitor, from a private link (`/s/<token>`)
 *   getSharedAlbum(token)            GET    /api/shared/{token}           open, or locked (title only) behind a password
 *   unlockSharedAlbum(token, pw)     POST   /api/shared/{token}/unlock    sets the HttpOnly unlock cookie (24 hours)
 *   listSharedItems(token, id, …)    GET    /api/albums/{id}/items?kind=&share=<token>
 *
 * Every call goes through `api` (same origin, cookies sent); a non-2xx answer throws `HttpError` with the server's
 * code. Nothing is kept in the browser: the token lives in the address, the unlock in a cookie script cannot read.
 * Media URLs in answers read under a link already carry `?share=<token>`, so a screen never builds them.
 */
import { HttpError, api } from '../lib/http';

export type SharedKind = 'all' | 'photo' | 'video';
export const SHARED_KINDS: readonly SharedKind[] = ['all', 'photo', 'video'];

/** Album password length (contract limit). */
export const PASSWORD_MIN = 4;
export const PASSWORD_MAX = 128;

/** A working private link to one album. */
export interface ShareLink {
  /** share id (`s_…`) */
  id: string;
  token: string;
  /** the full address to give out: `https://…/s/<token>` */
  url: string;
  createdAt: string | null;
  lastUsedAt: string | null;
}

/** The owner's view of one album's privacy. */
export interface AlbumPrivacy {
  albumId: string;
  private: boolean;
  hasPassword: boolean;
  passwordSetAt: string | null;
  /** The link to give out: the newest live one. Null on a public album that never had one, or after a revoke-only. */
  link: ShareLink | null;
  /** Links that still work (more than one only when extra links were made through the API). */
  liveLinks: number;
  /** After turning private: posts that left the feed because they use this album's media. */
  hiddenPosts: number;
}

/** One photo or video of a shared album: the shape the media grid draws. */
export interface SharedMedia {
  id: string;
  kind: 'photo' | 'video';
  contentType: string;
  size: number;
  width: number | null;
  height: number | null;
  /** seconds, video only */
  duration: number | null;
  caption: string;
  createdAt: string;
  /** the file, with the share token on it */
  url: string;
  thumbUrl: string | null;
}

export interface SharedMediaPage {
  items: SharedMedia[];
  /** cursor for the next page, '' at the end */
  next: string;
}

/** What a private link shows. Locked: the title only, until the password is given. */
export interface SharedAlbum {
  state: 'open' | 'locked';
  album: {
    /** '' while locked */
    id: string;
    title: string;
    description: string;
    photoCount: number;
    videoCount: number;
  };
}

type Json = Record<string, unknown>;

const enc = encodeURIComponent;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The address of a private link on this site. The server's own `url` wins when it sent one. */
export function sharePath(token: string): string {
  return `/s/${enc(token)}`;
}

function toLink(raw: unknown): ShareLink | null {
  const s = obj(raw);
  const token = str(s.token);
  if (!token || s.revoked === true || s.revokedAt) return null;
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  return {
    id: str(s.id),
    token,
    url: str(s.url) || `${origin}${sharePath(token)}`,
    createdAt: strOrNull(s.createdAt),
    lastUsedAt: strOrNull(s.lastUsedAt),
  };
}

function toPrivacy(raw: unknown, albumId: string): AlbumPrivacy {
  const p = obj(raw);
  // newest first from the server; the first live one is the link to give out
  const links = (Array.isArray(p.shares) ? p.shares : []).map(toLink).filter((l): l is ShareLink => l !== null);
  return {
    albumId: str(p.albumId) || albumId,
    private: p.private === true,
    hasPassword: p.hasPassword === true,
    passwordSetAt: strOrNull(p.passwordSetAt),
    link: links[0] ?? null,
    liveLinks: links.length,
    hiddenPosts: num(p.hiddenPosts),
  };
}

function toShared(raw: unknown): SharedAlbum {
  const s = obj(raw);
  const a = obj(s.album);
  return {
    state: s.state === 'open' ? 'open' : 'locked',
    album: {
      id: str(a.id),
      title: str(a.title),
      description: str(a.description),
      photoCount: num(a.photoCount),
      videoCount: num(a.videoCount),
    },
  };
}

function toMedia(raw: unknown): SharedMedia | null {
  const m = obj(raw);
  const id = str(m.id);
  const url = str(m.url);
  if (!id || !url) return null;
  return {
    id,
    kind: m.kind === 'video' ? 'video' : 'photo',
    contentType: str(m.contentType),
    size: num(m.size),
    width: numOrNull(m.width),
    height: numOrNull(m.height),
    duration: numOrNull(m.duration),
    caption: str(m.caption),
    createdAt: str(m.createdAt),
    url,
    thumbUrl: strOrNull(m.thumbUrl),
  };
}

const privacyPath = (albumId: string) => `/albums/${enc(albumId)}/privacy`;
const linkPath = (albumId: string) => `/albums/${enc(albumId)}/share`;
const sharedPath = (token: string) => `/shared/${enc(token)}`;

/* ---------------- owner ---------------- */

/** Owner: the album's privacy, password state and current link. */
export async function getAlbumPrivacy(albumId: string, signal?: AbortSignal): Promise<AlbumPrivacy> {
  return toPrivacy(await api.get(privacyPath(albumId), { signal, cache: 'no-store' }), albumId);
}

/**
 * Owner: make the album private or public. Turning private makes a link when there is none, and the answer's
 * `hiddenPosts` counts the posts that left the feed. Turning public keeps the link and password for next time.
 */
export async function setAlbumPrivate(albumId: string, isPrivate: boolean): Promise<AlbumPrivacy> {
  return toPrivacy(await api.put(privacyPath(albumId), { private: isPrivate }), albumId);
}

/** Owner: set or change the password of a private album. Every earlier unlock stops working. */
export async function setAlbumPassword(albumId: string, password: string): Promise<AlbumPrivacy> {
  return toPrivacy(await api.put(privacyPath(albumId), { password }), albumId);
}

/** Owner: remove the password. The link alone opens the album again. */
export async function clearAlbumPassword(albumId: string): Promise<AlbumPrivacy> {
  return toPrivacy(await api.put(privacyPath(albumId), { password: null }), albumId);
}

/** Owner: the album's link, made when it has none (the album must be private, else `409 not_private`). */
export async function makeShareLink(albumId: string): Promise<AlbumPrivacy> {
  await api.post(linkPath(albumId), {});
  return getAlbumPrivacy(albumId);
}

/** Owner: revoke the link. It never works again for anyone; a private album gets a new link in its place. */
export async function revokeShareLink(albumId: string): Promise<AlbumPrivacy> {
  await api.delete(linkPath(albumId));
  return getAlbumPrivacy(albumId);
}

/* ---------------- visitor: the private link ---------------- */

/** What the link opens. An unknown, malformed or revoked token answers `404 not_found`. */
export async function getSharedAlbum(token: string, signal?: AbortSignal): Promise<SharedAlbum> {
  return toShared(await api.get(sharedPath(token), { signal, cache: 'no-store' }));
}

/** Give the album's password. Wrong: `401 bad_password`. Too many tries: `429 rate_limited`. */
export async function unlockSharedAlbum(token: string, password: string): Promise<SharedAlbum> {
  return toShared(await api.post(`${sharedPath(token)}/unlock`, { password }, { cache: 'no-store' }));
}

export interface SharedItemsQuery {
  kind?: SharedKind;
  /** the previous page's `next` */
  cursor?: string;
  limit?: number;
  signal?: AbortSignal;
}

/** One page of a shared album's items, in album order. A link whose unlock ran out answers `401 locked`. */
export async function listSharedItems(token: string, albumId: string, q: SharedItemsQuery = {}): Promise<SharedMediaPage> {
  const body = obj(await api.get(`/albums/${enc(albumId)}/items`, {
    query: { kind: q.kind ?? 'all', cursor: q.cursor || undefined, limit: q.limit, share: token },
    signal: q.signal,
    cache: 'no-store',
  }));
  const items = (Array.isArray(body.items) ? body.items : []).map(toMedia).filter((m): m is SharedMedia => m !== null);
  return { items, next: str(body.next) };
}

/* ---------------- errors ---------------- */

/** True when the answer says the album is behind its password again (the unlock ran out, or the password changed). */
export function isLocked(e: unknown): boolean {
  return e instanceof HttpError && e.status === 401 && e.code === 'locked';
}

/** True for a link that does not exist, was revoked, or whose album is gone. */
export function isGone(e: unknown): boolean {
  return e instanceof HttpError && e.status === 404;
}

/** Milliseconds to wait, from a `429 rate_limited` answer; 0 when it did not say. */
export function retryAfterMs(e: unknown): number {
  if (!(e instanceof HttpError)) return 0;
  const b = obj(e.body);
  const src = [b.detail, b.error, b].map(obj).find((v) => typeof v.retryAfterMs === 'number');
  return src ? Math.max(0, num(src.retryAfterMs)) : 0;
}

/** A sentence for a person, from any failure of this client. */
export function shareErrorMessage(e: unknown): string {
  if (e instanceof DOMException && e.name === 'AbortError') return 'Cancelled.';
  if (e instanceof HttpError) {
    switch (e.code) {
      case 'bad_password': return 'Wrong password.';
      case 'locked': return 'This album needs its password.';
      case 'rate_limited': {
        const minutes = Math.ceil(retryAfterMs(e) / 60000);
        return minutes ? `Too many tries. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.` : 'Too many tries. Wait and try again.';
      }
      case 'not_private': return 'Make the album private first.';
      case 'limit_reached': return 'This album has too many links. Revoke one first.';
      case 'not_configured': return 'Private links are not set up on this server.';
      case 'not_found': return 'That album or link does not exist.';
      case 'invalid': return e.message || 'That value is not accepted.';
      default:
        if (e.status === 401 || e.status === 403) return 'Sign in as the owner to do this.';
        if (e.status >= 500) return 'The server could not do that just now. Try again.';
        return e.message || 'That did not work.';
    }
  }
  if (e instanceof TypeError) return 'Could not reach the server. Check the connection and try again.';
  return e instanceof Error && e.message ? e.message : 'That did not work.';
}
