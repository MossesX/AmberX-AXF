/**
 * HTTP client for the app's own API. Same origin only (`/api/...`), cookies always sent: the owner session and the
 * anonymous visitor id are HttpOnly cookies the server sets, so no token is ever held in script.
 *
 *   const albums = await api.get<Album[]>('/albums');            // → GET /api/albums
 *   await api.post('/auth/login', { password });                 // JSON body
 *   await api.post('/media', formData);                          // FormData / Blob bodies are sent as they are
 *   await api.get('/media', { query: { kind: 'photo', cursor } });
 *
 * A non-2xx answer throws `HttpError` (status, the server's error code and message, the parsed body).
 */

export const API_BASE = '/api';

export type QueryValue = string | number | boolean | null | undefined;

export interface HttpOptions extends Omit<RequestInit, 'body' | 'credentials'> {
  /** Plain values become JSON; FormData, Blob, URLSearchParams, ArrayBuffer and strings are sent unchanged. */
  body?: unknown;
  /** Query string values; null and undefined are left out. */
  query?: Record<string, QueryValue>;
}

export class HttpError extends Error {
  readonly status: number;
  /** The server's error code when it sent one (`{ error: { code } }` or `{ code }`), else `http_<status>`. */
  readonly code: string;
  readonly body: unknown;

  constructor(status: number, code: string, message: string, body: unknown) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

/** True for an `HttpError`, optionally with one of the given statuses: `isHttpError(e, 401, 403)`. */
export function isHttpError(e: unknown, ...statuses: number[]): e is HttpError {
  return e instanceof HttpError && (!statuses.length || statuses.includes(e.status));
}

/** `/albums` → `/api/albums`; a path already under `/api` is kept. Absolute URLs are refused: this client is same-origin. */
export function apiUrl(path: string, query?: Record<string, QueryValue>): string {
  if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(path)) throw new Error(`http: same-origin paths only, got ${path}`);
  const clean = path.startsWith('/') ? path : `/${path}`;
  const url = clean === API_BASE || clean.startsWith(`${API_BASE}/`) ? clean : `${API_BASE}${clean}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== null && v !== undefined) params.set(k, String(v));
  const qs = params.toString();
  return qs ? `${url}${url.includes('?') ? '&' : '?'}${qs}` : url;
}

const isRawBody = (b: unknown): b is BodyInit =>
  typeof b === 'string' || b instanceof FormData || b instanceof Blob || b instanceof URLSearchParams || b instanceof ArrayBuffer || ArrayBuffer.isView(b);

async function parseBody(res: Response): Promise<unknown> {
  if (res.status === 204 || res.status === 205) return undefined;
  const text = await res.text();
  if (!text) return undefined;
  if ((res.headers.get('content-type') ?? '').includes('json')) {
    try { return JSON.parse(text); } catch { return text; }
  }
  return text;
}

/** Code and message out of the error shapes the server answers with (`{ error: { code, message } }`, FastAPI's `{ detail }`). */
function errorOf(status: number, statusText: string, body: unknown): { code: string; message: string } {
  const fallback = { code: `http_${status}`, message: statusText || `Request failed (${status})` };
  if (typeof body === 'string') return { ...fallback, message: body.trim().slice(0, 300) || fallback.message };
  if (!body || typeof body !== 'object') return fallback;
  const b = body as Record<string, unknown>;
  const src = [b.error, b.detail, b].find((v) => v && typeof v === 'object' && !Array.isArray(v)) as Record<string, unknown> | undefined;
  const text = [b.error, b.detail, b.message].find((v) => typeof v === 'string') as string | undefined;
  return {
    code: typeof src?.code === 'string' ? src.code : fallback.code,
    message: typeof src?.message === 'string' ? src.message : text ?? fallback.message,
  };
}

/** One request to the app's API. Resolves with the parsed body (JSON when the server says so, else text; nothing for 204). */
export async function http<T = unknown>(path: string, options: HttpOptions = {}): Promise<T> {
  const { body, query, headers, ...init } = options;
  const h = new Headers(headers);
  if (!h.has('accept')) h.set('accept', 'application/json');
  let payload: BodyInit | undefined;
  if (body !== undefined && body !== null) {
    if (isRawBody(body)) payload = body;
    else {
      payload = JSON.stringify(body);
      if (!h.has('content-type')) h.set('content-type', 'application/json');
    }
  }
  const res = await fetch(apiUrl(path, query), { ...init, headers: h, body: payload, credentials: 'include' });
  const parsed = await parseBody(res);
  if (!res.ok) {
    const { code, message } = errorOf(res.status, res.statusText, parsed);
    throw new HttpError(res.status, code, message, parsed);
  }
  return parsed as T;
}

type NoBody = Omit<HttpOptions, 'body' | 'method'>;

export const api = {
  get: <T = unknown>(path: string, options?: NoBody) => http<T>(path, { ...options, method: 'GET' }),
  post: <T = unknown>(path: string, body?: unknown, options?: NoBody) => http<T>(path, { ...options, method: 'POST', body }),
  put: <T = unknown>(path: string, body?: unknown, options?: NoBody) => http<T>(path, { ...options, method: 'PUT', body }),
  patch: <T = unknown>(path: string, body?: unknown, options?: NoBody) => http<T>(path, { ...options, method: 'PATCH', body }),
  delete: <T = unknown>(path: string, options?: NoBody) => http<T>(path, { ...options, method: 'DELETE' }),
};
