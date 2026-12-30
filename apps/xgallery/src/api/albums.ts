/**
 * Albums client (xgallery@1, apps/xgallery/spec/XGALLERY.md → REST surface → Albums).
 *
 *   listAlbums({ visibility, sort })        GET    /api/albums               sort=manual: the owner's order
 *   listEveryAlbum()                        GET    /api/albums, every page   (album pickers, reordering)
 *   reorderAlbums(albumIds)                 PUT    /api/albums/order         owner, every album once, in the new order
 *   getAlbum(id)                            GET    /api/albums/{id}
 *   createAlbum({ title, description })     POST   /api/albums                      owner
 *   patchAlbum(id, { title, coverMediaId }) PATCH  /api/albums/{id}                 owner
 *   deleteAlbum(id)                         DELETE /api/albums/{id}                 owner (the media stays)
 *   listAlbumItems(id, { kind, after })     GET    /api/albums/{id}/items?kind=photo|video|all
 *   addAlbumItems(id, mediaIds)             POST   /api/albums/{id}/items           owner
 *   removeAlbumItem(id, mediaId)            DELETE /api/albums/{id}/items/{mediaId} owner
 *   reorderAlbumItems(id, mediaIds)         PUT    /api/albums/{id}/items/order     owner, the full order
 *
 * Every call goes through `api` (same origin, cookies sent), so a non-2xx answer throws `HttpError` with the server's
 * `code` (`not_found`, `conflict`, `invalid`…). A `share` token, when given, rides along as `?share=` so a private
 * album opened from its link reads through the same calls.
 */
import { api, type QueryValue } from '../lib/http';
import { useOwner } from './auth';

export type MediaKind = 'photo' | 'video';
/** The album view filter: `?kind=` on the items route. */
export type AlbumKind = MediaKind | 'all';
export const ALBUM_KINDS: readonly AlbumKind[] = ['all', 'photo', 'video'];

/** xg-media@1, the fields the album screens use. Owner-only fields are optional. */
export interface AlbumMedia {
  id: string;
  kind: MediaKind;
  status?: 'processing' | 'ready' | 'failed';
  caption: string;
  contentType?: string;
  width?: number | null;
  height?: number | null;
  /** seconds, video only */
  duration?: number | null;
  createdAt?: string;
  /** the original file */
  url: string;
  /** JPEG thumbnail or video poster; null when the server could not make one */
  thumbUrl: string | null;
  likes?: { count: number; mine: boolean };
  commentCount?: number;
  public?: boolean;
  /** owner only: the albums this item is in */
  albumIds?: string[];
  /** owner only: one of the owner's favorites (api/favorites.ts) */
  favorite?: boolean;
}

/** xg-album@1. `private`, `hasPassword` and `shareCount` come to the owner only. */
export interface Album {
  id: string;
  title: string;
  description: string;
  cover: AlbumMedia | null;
  photoCount: number;
  videoCount: number;
  createdAt: string;
  updatedAt: string;
  private?: boolean;
  hasPassword?: boolean;
  shareCount?: number;
  /** owner only: the public link name (xgallery.amberxai.com/<link>), live while the album is public (api/links.ts) */
  link?: string | null;
  /** owner only: one of the owner's favorites (api/favorites.ts) */
  favorite?: boolean;
}

/** xg-list@1. `next` is the cursor for the following page, empty at the end. */
export interface Page<T> {
  items: T[];
  next: string;
  total?: number;
}

export interface NewAlbum {
  title: string;
  description?: string;
  private?: boolean;
}

/** Privacy is not changed here: it has its own routes (api/share.ts). */
export interface AlbumPatch {
  title?: string;
  description?: string;
  /** must be an item of the album; null = the first item */
  coverMediaId?: string | null;
}

/** The answer to adding items. `hiddenPosts`: posts that left the feed because the album is private. */
export interface AddItemsResult {
  added: number;
  already: number;
  hiddenPosts: number;
}

export interface PageQuery {
  /** the cursor from the previous page's `next` */
  after?: string;
  /** default 30, max 100 */
  limit?: number;
  /** a share token, for a private album opened from its link */
  share?: string;
}

const LIMIT_MAX = 100;
/** Ids per add request (contract limit). */
export const ADD_BATCH_MAX = 200;

const enc = encodeURIComponent;
const albumPath = (id: string) => `/albums/${enc(id)}`;

/**
 * xg-list@1 → Page. A bare array (a server that does not page yet) is one last page.
 * The cursor is sent as both `after` (the contract) and `cursor`, so either spelling on the server reads it.
 */
function toPage<T>(body: unknown): Page<T> {
  if (Array.isArray(body)) return { items: body as T[], next: '' };
  const b = (body && typeof body === 'object' ? body : {}) as { items?: unknown; next?: unknown; total?: unknown };
  return {
    items: Array.isArray(b.items) ? (b.items as T[]) : [],
    next: typeof b.next === 'string' ? b.next : '',
    total: typeof b.total === 'number' ? b.total : undefined,
  };
}

function pageQuery(q: PageQuery = {}): Record<string, QueryValue> {
  const limit = q.limit === undefined ? undefined : Math.max(1, Math.min(LIMIT_MAX, Math.floor(q.limit)));
  return { limit, after: q.after || undefined, cursor: q.after || undefined, share: q.share || undefined };
}

/** Albums, newest first. A visitor gets public albums only; the owner every album, or one visibility. */
export async function listAlbums(q: PageQuery & { visibility?: 'public' | 'private' | 'all'; sort?: 'manual' | 'newest' } = {}): Promise<Page<Album>> {
  return toPage<Album>(await api.get(`/albums`, { query: { ...pageQuery(q), visibility: q.visibility, sort: q.sort } }));
}

/** Every album, page after page, in the owner's order (album pickers and reordering need them all). Stops at `max`. */
export async function listEveryAlbum(q: { max?: number } = {}): Promise<Album[]> {
  const max = q.max ?? 2000;
  const out: Album[] = [];
  let after = '';
  do {
    const page = await listAlbums({ sort: 'manual', limit: LIMIT_MAX, after });
    out.push(...page.items.filter((a) => !out.some((b) => b.id === a.id)));
    after = page.next;
  } while (after && out.length < max);
  return out;
}

/** The owner's album order. It must name every album once, else the server answers `409 conflict`. */
export async function reorderAlbums(albumIds: string[]): Promise<void> {
  await api.put(`/albums/order`, { albumIds });
}

export function getAlbum(id: string, q: { share?: string } = {}): Promise<Album> {
  return api.get<Album>(albumPath(id), { query: { share: q.share || undefined } });
}

export function createAlbum(body: NewAlbum): Promise<Album> {
  return api.post<Album>(`/albums`, body);
}

export function patchAlbum(id: string, patch: AlbumPatch): Promise<Album> {
  return api.patch<Album>(albumPath(id), patch);
}

export async function deleteAlbum(id: string): Promise<void> {
  await api.delete(albumPath(id));
}

/** One page of an album's items in album order, filtered by kind. */
export async function listAlbumItems(id: string, q: PageQuery & { kind?: AlbumKind } = {}): Promise<Page<AlbumMedia>> {
  return toPage<AlbumMedia>(await api.get(`${albumPath(id)}/items`, { query: { ...pageQuery(q), kind: q.kind ?? 'all' } }));
}

/** Every item of an album, page after page (reorder needs the full list). Stops at `max`. */
export async function listAllAlbumItems(id: string, q: { kind?: AlbumKind; share?: string; max?: number } = {}): Promise<AlbumMedia[]> {
  const max = q.max ?? 2000;
  const out: AlbumMedia[] = [];
  let after = '';
  do {
    const page = await listAlbumItems(id, { kind: q.kind, share: q.share, after, limit: LIMIT_MAX });
    out.push(...page.items);
    after = page.next;
  } while (after && out.length < max);
  return out;
}

/** xg-album-items@1 answers with the media ids added and already there; a plain number counts as itself. */
const count = (v: unknown): number => (Array.isArray(v) ? v.length : typeof v === 'number' ? v : 0);

/** Add media to an album, in batches of the contract's limit. Adding what is already there is not an error. */
export async function addAlbumItems(id: string, mediaIds: string[]): Promise<AddItemsResult> {
  const total: AddItemsResult = { added: 0, already: 0, hiddenPosts: 0 };
  for (let i = 0; i < mediaIds.length; i += ADD_BATCH_MAX) {
    const r = await api.post<Record<string, unknown> | undefined>(`${albumPath(id)}/items`, { mediaIds: mediaIds.slice(i, i + ADD_BATCH_MAX) });
    total.added += count(r?.added);
    total.already += count(r?.already);
    total.hiddenPosts += count(r?.hiddenPosts);
  }
  return total;
}

/** Take one item out of the album. The media stays in the library. */
export async function removeAlbumItem(id: string, mediaId: string): Promise<void> {
  await api.delete(`${albumPath(id)}/items/${enc(mediaId)}`);
}

/** The full new order. It must name exactly the album's items, else the server answers `409 conflict`. */
export async function reorderAlbumItems(id: string, mediaIds: string[]): Promise<void> {
  await api.put(`${albumPath(id)}/items/order`, { mediaIds });
}

/**
 * The owner's library, for "Add from library": GET /api/media, newest first. `unfiled` = media in no album and no post.
 * Kept here so the album screens do not depend on the media client's shape.
 */
export async function listLibraryMedia(q: PageQuery & { kind?: AlbumKind; filter?: 'unfiled' } = {}): Promise<Page<AlbumMedia>> {
  return toPage<AlbumMedia>(await api.get(`/media`, { query: { ...pageQuery(q), kind: q.kind ?? 'all', filter: q.filter } }));
}

/* ---------------- who is looking ---------------- */

/**
 * True when the owner is signed in. Reads the shared owner store (api/auth.ts `useOwner()`); a visitor, and the moment
 * before the first answer, read false. The server decides every write anyway: this only shows or hides owner tools.
 */
export function useIsOwner(): boolean {
  const o: unknown = useOwner();
  if (typeof o === 'boolean') return o;
  return !!o && typeof o === 'object' && (o as { owner?: unknown }).owner === true;
}

/* ---------------- display helpers shared by the album screens ---------------- */

/** "3 photos · 1 video", or "Empty". */
export function countLine(photos: number, videos: number): string {
  const part = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  return [photos ? part(photos, 'photo') : '', videos ? part(videos, 'video') : ''].filter(Boolean).join(' · ') || 'Empty';
}

/** The still to show for an item: its thumbnail (a video's poster); a photo without one shows the original. */
export function stillOf(m: AlbumMedia | null | undefined): string {
  if (!m) return '';
  return m.thumbUrl || (m.kind === 'video' ? '' : m.url) || '';
}

/** Seconds: 734 → "12:14". */
export function formatDuration(seconds: number | null | undefined): string {
  const s = Math.max(0, Math.round(seconds ?? 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
