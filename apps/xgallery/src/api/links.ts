/**
 * Public album links client (server/routes/links.py).
 *
 * Visitor calls (no sign-in; each answers one public album only):
 *   getPublicAlbum(name)                 GET  /api/link/{name}           xg-public-album@1
 *   listPublicItems(name, { after })     GET  /api/link/{name}/items     xg-list@1, album order
 *   A private album and a name nobody has both answer 404 `not_found`, the very same answer: `isNotFound(e)`.
 *
 * Owner calls:
 *   getAlbumLink(albumId)                GET    /api/albums/{id}/link    xg-album-link@1
 *   setAlbumLink(albumId, link)          PUT    /api/albums/{id}/link    409 link_taken / link_reserved, 400 link_empty
 *   checkAlbumLink(albumId, name)        GET    /api/links/check         { link, ok, reason, message } before saving
 */
import { api, isHttpError } from '../lib/http';

const enc = encodeURIComponent;

/** One photo or video of a public album, as a visitor gets it: every URL stays under the album's link. */
export interface PublicMedia {
  id: string;
  kind: 'photo' | 'video';
  contentType?: string | null;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
  caption: string;
  createdAt?: string | null;
  url: string;
  thumbUrl: string | null;
}

/** xg-public-album@1. */
export interface PublicAlbum {
  link: string;
  url: string;
  title: string;
  description: string;
  cover: PublicMedia | null;
  photoCount: number;
  videoCount: number;
}

export interface PublicPage {
  items: PublicMedia[];
  next: string;
}

/** xg-album-link@1. `live`: the link opens the album now (it has one and the album is public). */
export interface AlbumLink {
  albumId: string;
  link: string | null;
  url: string | null;
  public: boolean;
  live: boolean;
}

export interface LinkCheck {
  link: string;
  url: string | null;
  ok: boolean;
  reason: 'link_empty' | 'link_reserved' | 'link_taken' | null;
  message: string;
}

/** The answer for a private album and for a name nobody has (they are one and the same answer). */
export const isNotFound = (e: unknown): boolean => isHttpError(e, 404);

export function getPublicAlbum(name: string, init: { signal?: AbortSignal } = {}): Promise<PublicAlbum> {
  return api.get<PublicAlbum>(`/link/${enc(name)}`, { signal: init.signal, cache: 'no-store' });
}

export async function listPublicItems(name: string, q: { after?: string; limit?: number; signal?: AbortSignal } = {}): Promise<PublicPage> {
  const body = await api.get<Partial<PublicPage>>(`/link/${enc(name)}/items`, {
    signal: q.signal,
    cache: 'no-store',
    query: { limit: q.limit ?? 60, cursor: q.after || undefined },
  });
  return { items: Array.isArray(body?.items) ? body.items : [], next: typeof body?.next === 'string' ? body.next : '' };
}

export function getAlbumLink(albumId: string): Promise<AlbumLink> {
  return api.get<AlbumLink>(`/albums/${enc(albumId)}/link`, { cache: 'no-store' });
}

export function setAlbumLink(albumId: string, link: string): Promise<AlbumLink> {
  return api.put<AlbumLink>(`/albums/${enc(albumId)}/link`, { link });
}

export function checkAlbumLink(albumId: string, name: string, init: { signal?: AbortSignal } = {}): Promise<LinkCheck> {
  return api.get<LinkCheck>(`/links/check`, { signal: init.signal, cache: 'no-store', query: { name, albumId } });
}

/** What to tell the owner when a link name is refused, in plain words. */
export function linkErrorMessage(e: unknown): string {
  if (isHttpError(e)) {
    if (e.code === 'link_taken') return 'Another album already has this link. Pick a different one.';
    if (e.code === 'link_reserved') return 'The app itself uses this word (like login, upload, albums or api). Pick a different one.';
    if (e.code === 'link_empty') return 'Use at least one letter or number.';
    if (e.status === 401 || e.status === 403) return 'Sign in again to change the link.';
    if (e.status === 404) return 'This album is not here any more.';
    return e.message || 'Could not save the link.';
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'You are offline. The link was not saved; try again when you are back online.';
  return 'Could not save the link. Try again.';
}
