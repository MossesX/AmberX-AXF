/**
 * Favorites client (xgallery@1, server/routes/library.py → favorites). One owner, so a favorite is a flag on the
 * photo, video or album itself; visitors have no favorites (every route answers them 401).
 *
 *   listFavorites(kind)          GET    /api/favorites?kind=media|album|all   newest first
 *   setFavorite(kind, id, on)    PUT    /api/favorites/{kind}/{id}            mark
 *                                DELETE /api/favorites/{kind}/{id}            unmark
 *
 * Owner views of media and albums also carry `favorite: boolean`, so a screen that already has the item knows.
 * Nothing is kept in the browser: the flag lives on the server's row.
 */
import { HttpError, api } from '../lib/http';
import type { Album } from './albums';
import type { Media } from './media';

export type FavoriteKind = 'media' | 'album';

export type Favorite =
  | { kind: 'media'; id: string; favoritedAt: string; media: Media }
  | { kind: 'album'; id: string; favoritedAt: string; album: Album };

export interface FavoriteState {
  kind: FavoriteKind;
  id: string;
  favorite: boolean;
  favoritedAt: string | null;
}

const enc = encodeURIComponent;

/** The owner's favorites, newest first. Rows whose item came back incomplete are left out. */
export async function listFavorites(kind: FavoriteKind | 'all' = 'all', signal?: AbortSignal): Promise<Favorite[]> {
  const body = await api.get<{ items?: unknown }>('/favorites', { query: { kind }, signal });
  const rows = Array.isArray(body?.items) ? (body.items as Record<string, unknown>[]) : [];
  const out: Favorite[] = [];
  for (const r of rows) {
    if (!r || typeof r.id !== 'string') continue;
    const at = typeof r.favoritedAt === 'string' ? r.favoritedAt : '';
    if (r.kind === 'media' && r.media && typeof r.media === 'object') out.push({ kind: 'media', id: r.id, favoritedAt: at, media: r.media as Media });
    else if (r.kind === 'album' && r.album && typeof r.album === 'object') out.push({ kind: 'album', id: r.id, favoritedAt: at, album: r.album as Album });
  }
  return out;
}

/** Mark (`on`) or unmark a photo, video or album. Marking twice or unmarking twice is harmless. */
export async function setFavorite(kind: FavoriteKind, id: string, on: boolean): Promise<FavoriteState> {
  const path = `/favorites/${kind}/${enc(id)}`;
  const r = await (on ? api.put<Partial<FavoriteState>>(path, {}) : api.delete<Partial<FavoriteState>>(path));
  return {
    kind,
    id,
    favorite: typeof r?.favorite === 'boolean' ? r.favorite : on,
    favoritedAt: typeof r?.favoritedAt === 'string' ? r.favoritedAt : null,
  };
}

/** A sentence for a person, from a failed favorite call. */
export function favoriteErrorMessage(e: unknown): string {
  if (e instanceof HttpError) {
    if (e.status === 401 || e.status === 403) return 'Sign in as the owner to keep favorites.';
    if (e.status === 404) return 'That is not in the gallery any more.';
    if (e.status === 0) return 'Could not reach the server. Check the connection and try again.';
    if (e.status >= 500) return 'The server could not save that just now. Try again.';
    return e.message || 'Could not change the favorite.';
  }
  return 'Could not change the favorite.';
}
