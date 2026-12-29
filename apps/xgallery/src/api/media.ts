/**
 * Media client (xgallery@1, server/routes/media.py).
 *
 *   GET    /api/media?kind=&cursor=&limit=   → { items: Media[], next }     newest first; `next` is '' on the last page
 *   GET    /api/media/{id}                   → Media
 *   POST   /api/media                        → { items: Media[] }           owner; multipart `file` + optional `caption`
 *   PATCH  /api/media/{id}                   → Media                        owner; { caption }
 *   DELETE /api/media/{id}                   → 204                          owner
 *
 * Reads and JSON writes go through the app's HTTP client. Upload uses XMLHttpRequest, the one browser API that
 * reports how much of a request body has been sent, and sends one file per request so every file has its own
 * progress, its own error and its own cancel.
 */
import { HttpError, api, apiUrl } from '../lib/http';

export type MediaKind = 'photo' | 'video';
export type MediaFilter = MediaKind | 'all';

export interface Media {
  id: string;
  kind: MediaKind;
  contentType: string;
  /** bytes of the original */
  size: number;
  /** pixels; null when the server could not read them */
  width: number | null;
  height: number | null;
  /** seconds, video only */
  duration: number | null;
  caption: string;
  createdAt: string;
  /** the original file (range requests supported, so a video seeks) */
  url: string;
  /** JPEG thumbnail or video poster; null when the server could not make one */
  thumbUrl: string | null;
  /** Owner only: true when the item sits only in private albums. */
  private?: boolean;
  /** Owner only: the uploaded file name. */
  filename?: string;
  /** Owner only: one of the owner's favorites (api/favorites.ts). */
  favorite?: boolean;
}

export interface MediaPage {
  items: Media[];
  /** cursor for the next page, '' at the end */
  next: string;
}

export interface ListMediaOptions {
  kind?: MediaFilter;
  cursor?: string;
  /** page size, 1–100 (the server's default is 40) */
  limit?: number;
  signal?: AbortSignal;
}

export const CAPTION_MAX = 2000;

const itemPath = (id: string) => `/media/${encodeURIComponent(id)}`;

/** One page of the library. Visitors get public media only; the owner gets everything, flagged `private`. */
export async function listMedia({ kind = 'all', cursor, limit, signal }: ListMediaOptions = {}): Promise<MediaPage> {
  const page = await api.get<Partial<MediaPage>>('/media', { query: { kind, cursor: cursor || undefined, limit }, signal });
  return { items: Array.isArray(page?.items) ? page.items : [], next: typeof page?.next === 'string' ? page.next : '' };
}

/** One item. A private item the caller may not see answers 404, the same as one that does not exist. */
export function getMedia(id: string, signal?: AbortSignal): Promise<Media> {
  return api.get<Media>(itemPath(id), { signal });
}

/** Owner: set the caption ('' clears it). */
export function patchCaption(id: string, caption: string): Promise<Media> {
  return api.patch<Media>(itemPath(id), { caption: caption.slice(0, CAPTION_MAX) });
}

/** Owner: delete the item, its file and its album memberships. */
export async function deleteMedia(id: string): Promise<void> {
  await api.delete(itemPath(id));
}

export interface UploadProgress {
  /** bytes of the request body sent so far */
  loaded: number;
  total: number;
  /** 0–100 */
  percent: number;
}

export interface UploadOptions {
  caption?: string;
  onProgress?: (p: UploadProgress) => void;
  /** Aborting cancels the upload; the promise rejects with an `AbortError`. */
  signal?: AbortSignal;
}

function parseJson(text: string): unknown {
  if (!text) return undefined;
  try { return JSON.parse(text); } catch { return text; }
}

/** The server's error answer (`{ detail: { code, message? } }`) as the same `HttpError` the HTTP client throws. */
function uploadError(status: number, statusText: string, body: unknown): HttpError {
  const detail = body && typeof body === 'object' ? (body as { detail?: unknown }).detail : undefined;
  const coded = (detail && typeof detail === 'object' ? detail : {}) as { code?: unknown; message?: unknown };
  const code = typeof coded.code === 'string' ? coded.code : `http_${status}`;
  const message = typeof coded.message === 'string' ? coded.message : typeof detail === 'string' ? detail : statusText || `Upload failed (${status})`;
  return new HttpError(status, code, message, body);
}

const aborted = () => new DOMException('Upload cancelled', 'AbortError');

/** True for the rejection of a cancelled request. */
export const isAbort = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError';

/**
 * Owner: upload one photo or video. The server sniffs the type from the bytes, makes the thumbnail or poster and
 * answers with the stored item. `onProgress` follows the bytes sent; the server still has work to do at 100%.
 */
export function uploadMedia(file: File, { caption, onProgress, signal }: UploadOptions = {}): Promise<Media> {
  return new Promise<Media>((resolve, reject) => {
    if (signal?.aborted) { reject(aborted()); return; }
    const form = new FormData();
    form.append('file', file, file.name);
    const text = caption?.trim().slice(0, CAPTION_MAX);
    if (text) form.append('caption', text);

    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    const done = () => signal?.removeEventListener('abort', onAbort);
    xhr.open('POST', apiUrl('/media'));
    xhr.withCredentials = true;
    xhr.setRequestHeader('accept', 'application/json');
    xhr.upload.onprogress = (e) => {
      const total = e.lengthComputable && e.total > 0 ? e.total : file.size;
      onProgress?.({ loaded: e.loaded, total, percent: total > 0 ? Math.min(100, (e.loaded / total) * 100) : 0 });
    };
    xhr.onload = () => {
      done();
      const body = parseJson(xhr.responseText);
      if (xhr.status < 200 || xhr.status >= 300) { reject(uploadError(xhr.status, xhr.statusText, body)); return; }
      const items = body && typeof body === 'object' ? (body as { items?: unknown }).items : undefined;
      const item = Array.isArray(items) ? (items[0] as Media | undefined) : undefined;
      if (!item?.id) { reject(new HttpError(xhr.status, 'bad_answer', 'The server did not answer with the uploaded item.', body)); return; }
      resolve(item);
    };
    xhr.onerror = () => { done(); reject(new HttpError(0, 'network', 'Could not reach the server.', undefined)); };
    xhr.onabort = () => { done(); reject(aborted()); };
    signal?.addEventListener('abort', onAbort, { once: true });
    xhr.send(form);
  });
}

/** A sentence for a person, from any failure of this client. */
export function mediaErrorMessage(e: unknown): string {
  if (isAbort(e)) return 'Cancelled.';
  if (e instanceof HttpError) {
    switch (e.code) {
      case 'too_large': {
        const max = (e.body as { detail?: { maxBytes?: unknown } } | undefined)?.detail?.maxBytes;
        return typeof max === 'number' && max > 0 ? `Too large. The limit is ${formatBytes(max)} a file.` : 'Too large for the gallery.';
      }
      case 'unsupported_type': return 'Not a photo or video the gallery accepts.';
      case 'empty_file': return 'The file is empty.';
      case 'not_found': return 'That photo or video is not in the gallery.';
      case 'network': return 'Could not reach the server. Check the connection and try again.';
      default:
        if (e.status === 401 || e.status === 403) return 'Sign in as the owner to do this.';
        if (e.status === 413) return 'Too large for the gallery.';
        if (e.status >= 500) return 'The server could not do that just now. Try again.';
        return e.message || 'That did not work.';
    }
  }
  return e instanceof Error && e.message ? e.message : 'That did not work.';
}

/** 1536 → "1.5 KB". */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let n = Math.max(0, bytes);
  let u = 0;
  while (n >= 1024 && u < units.length - 1) { n /= 1024; u += 1; }
  return `${u === 0 || n >= 100 ? Math.round(n) : n.toFixed(1).replace(/\.0$/, '')} ${units[u]}`;
}

/** 734 seconds → "12:14". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
