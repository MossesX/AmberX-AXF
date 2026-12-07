/**
 * Chunked, resumable upload of one backup file.
 *
 *   POST /api/uploads                  {filename, size, fingerprint} -> {id, chunkBytes, received}
 *   PUT  /api/uploads/{id}/chunks/{n}  one file.slice() as the body
 *   GET  /api/uploads/{id}             -> {id, chunkBytes, received}
 *   POST /api/uploads/{id}/complete    -> {importId}
 *
 * The file is never read whole: each chunk is a `file.slice(start, end)` handed straight to the browser, which
 * streams it from disk. Backups run from 400 MB to 2 GB and are sent from a phone.
 *
 * A network error or a busy server is retried with a growing wait. Before each retry the server is asked which
 * chunks it holds, so a chunk that arrived just before the connection dropped is not sent twice. The id of an
 * unfinished upload is remembered in localStorage: after a page reload, picking the same file continues it.
 *
 * The planner (`chunkCount`, `chunkRange`, `missingChunks`, `receivedBytes`) is pure. `ChunkUpload` drives a
 * `Transport`, so tests run it against a fake server.
 */
import { reportRefused } from '../shared/session';

/* ---------------- planner ---------------- */

export interface UploadStatus {
  id: string;
  chunkBytes: number;
  /** Numbers of the chunks the server holds. */
  received: number[];
}

/** What identifies a file across page loads: the same file gets the same upload on the server. */
export function fingerprintOf(file: { name: string; size: number; lastModified: number }): string {
  return `${file.name}:${file.size}:${file.lastModified}`;
}

/** How many chunks a file of `size` bytes is cut into. */
export function chunkCount(size: number, chunkBytes: number): number {
  if (!Number.isFinite(size) || size <= 0) return 0;
  if (!Number.isFinite(chunkBytes) || chunkBytes <= 0) throw new RangeError('chunkBytes must be a positive number');
  return Math.ceil(size / chunkBytes);
}

/** Byte range of chunk `n`: `file.slice(start, end)`. The last chunk is whatever is left. */
export function chunkRange(n: number, size: number, chunkBytes: number): { start: number; end: number } {
  const total = chunkCount(size, chunkBytes);
  if (!Number.isInteger(n) || n < 0 || n >= total) throw new RangeError(`chunk ${n} is out of range (0..${total - 1})`);
  const start = n * chunkBytes;
  return { start, end: Math.min(size, start + chunkBytes) };
}

/** The server's list reduced to valid chunk numbers, each once. */
function receivedSet(total: number, received: readonly number[]): Set<number> {
  const have = new Set<number>();
  for (const n of received) if (Number.isInteger(n) && n >= 0 && n < total) have.add(n);
  return have;
}

/** Chunks still to send, lowest first. */
export function missingChunks(total: number, received: readonly number[]): number[] {
  const have = receivedSet(total, received);
  const out: number[] = [];
  for (let n = 0; n < total; n += 1) if (!have.has(n)) out.push(n);
  return out;
}

/** Bytes the server holds, given the chunks it received. */
export function receivedBytes(size: number, chunkBytes: number, received: readonly number[]): number {
  const total = chunkCount(size, chunkBytes);
  let bytes = 0;
  for (const n of receivedSet(total, received)) {
    const { start, end } = chunkRange(n, size, chunkBytes);
    bytes += end - start;
  }
  return bytes;
}

/** Wait before retry number `attempt` (1 is the first retry): doubles from `baseMs` up to `maxMs`. */
export function backoffMs(attempt: number, baseMs = 1000, maxMs = 30_000): number {
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
}

/* ---------------- errors ---------------- */

/** A request that did not succeed. `status` 0 means the server was never reached. */
export class UploadHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'UploadHttpError';
    this.status = status;
  }
}

/** Worth sending again: no connection, a timeout, a busy or restarting server. */
export function isRetryable(err: unknown): boolean {
  if (err instanceof UploadHttpError) return err.status === 0 || err.status === 408 || err.status === 425 || err.status === 429 || err.status >= 500;
  return !isAbort(err);
}

function isAbort(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

function abortError(): Error {
  const e = new Error('aborted');
  e.name = 'AbortError';
  return e;
}

/* ---------------- transport ---------------- */

export interface PutOptions {
  signal?: AbortSignal;
  /** Bytes of this chunk that have left the browser so far. */
  onProgress?: (sentBytes: number) => void;
}

/** The four calls an upload makes. The default talks to the API; tests pass a fake. */
export interface Transport {
  create(file: { filename: string; size: number; fingerprint: string }, signal?: AbortSignal): Promise<UploadStatus>;
  status(id: string, signal?: AbortSignal): Promise<UploadStatus>;
  putChunk(id: string, n: number, body: Blob, options?: PutOptions): Promise<void>;
  complete(id: string, signal?: AbortSignal): Promise<{ importId: string | number }>;
}

/** Shown when the sign-in ended mid-upload (the splash with Sign in then takes the page over). */
export const SIGNED_OUT = 'You are signed out. Sign in again and choose the same file; the upload continues where it stopped.';

async function readJson<T>(res: Response): Promise<T> {
  const type = res.headers.get('content-type') ?? '';
  if (!res.ok) {
    let detail = '';
    if (type.includes('json')) {
      const body = (await res.json().catch(() => null)) as { detail?: unknown } | null;
      if (body && typeof body.detail === 'string') detail = body.detail;
    }
    throw new UploadHttpError(res.status, detail || `The server answered ${res.status}`);
  }
  // the sign-in wall answers an expired session with its own page, not with JSON
  if (!type.includes('json')) { reportRefused(); throw new UploadHttpError(401, SIGNED_OUT); }
  return (await res.json()) as T;
}

async function request<T>(url: string, init: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'same-origin', ...init });
  } catch (err) {
    if (isAbort(err)) throw err;
    throw new UploadHttpError(0, 'No connection to the server');
  }
  return readJson<T>(res);
}

function normalizeStatus(raw: UploadStatus): UploadStatus {
  if (!raw || typeof raw.id !== 'string' || !(raw.chunkBytes > 0)) throw new UploadHttpError(502, 'The server sent an upload it could not describe');
  return { id: raw.id, chunkBytes: raw.chunkBytes, received: Array.isArray(raw.received) ? raw.received : [] };
}

/** The API under `base` (same origin by default). Chunks go by XMLHttpRequest, the only way to see bytes leave. */
export function httpTransport(base = '/api/uploads'): Transport {
  const at = (id: string) => `${base}/${encodeURIComponent(id)}`;
  return {
    async create(file, signal) {
      return normalizeStatus(await request<UploadStatus>(base, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(file), signal,
      }));
    },
    async status(id, signal) {
      return normalizeStatus(await request<UploadStatus>(at(id), { signal }));
    },
    putChunk(id, n, body, options = {}) {
      return new Promise<void>((resolve, reject) => {
        const { signal, onProgress } = options;
        if (signal?.aborted) { reject(abortError()); return; }
        const xhr = new XMLHttpRequest();
        const onAbort = () => xhr.abort();
        const done = (fn: () => void) => { signal?.removeEventListener('abort', onAbort); fn(); };
        xhr.open('PUT', `${at(id)}/chunks/${n}`);
        xhr.setRequestHeader('content-type', 'application/octet-stream');
        xhr.upload.onprogress = (e) => onProgress?.(e.loaded);
        xhr.onload = () => done(() => {
          const type = xhr.getResponseHeader('content-type') ?? '';
          if (xhr.status >= 200 && xhr.status < 300 && type.includes('json')) { resolve(); return; }
          // an XHR is not seen by the fetch watch, so a refused chunk is reported here
          if ((xhr.status >= 200 && xhr.status < 300) || xhr.status === 401 || xhr.status === 403) reportRefused();
          if ((xhr.status >= 200 && xhr.status < 300) || xhr.status === 401) { reject(new UploadHttpError(401, SIGNED_OUT)); return; }
          let detail = '';
          try { const parsed = JSON.parse(xhr.responseText) as { detail?: unknown }; if (typeof parsed.detail === 'string') detail = parsed.detail; } catch { /* not JSON */ }
          reject(new UploadHttpError(xhr.status, detail || `The server answered ${xhr.status}`));
        });
        xhr.onerror = () => done(() => reject(new UploadHttpError(0, 'No connection to the server')));
        xhr.ontimeout = () => done(() => reject(new UploadHttpError(0, 'The server took too long to answer')));
        xhr.onabort = () => done(() => reject(abortError()));
        signal?.addEventListener('abort', onAbort);
        xhr.send(body);
      });
    },
    complete(id, signal) {
      return request<{ importId: string | number }>(`${at(id)}/complete`, { method: 'POST', signal });
    },
  };
}

/* ---------------- memory across page loads ---------------- */

/** An unfinished upload, as remembered between page loads. */
export interface SavedUpload {
  id: string;
  fingerprint: string;
  filename: string;
  size: number;
}

/** Just enough of `localStorage`. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const SAVED_UPLOAD_KEY = 'text-threads.upload';

function defaultStore(): KeyValueStore | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

/** The upload that was running when the page last closed, if any. */
export function loadSavedUpload(store: KeyValueStore | null = defaultStore()): SavedUpload | null {
  try {
    const raw = store?.getItem(SAVED_UPLOAD_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<SavedUpload>;
    if (typeof v.id !== 'string' || typeof v.fingerprint !== 'string' || typeof v.filename !== 'string' || typeof v.size !== 'number') return null;
    return { id: v.id, fingerprint: v.fingerprint, filename: v.filename, size: v.size };
  } catch {
    return null;
  }
}

export function saveUpload(saved: SavedUpload, store: KeyValueStore | null = defaultStore()): void {
  try { store?.setItem(SAVED_UPLOAD_KEY, JSON.stringify(saved)); } catch { /* private mode: resume still works through the fingerprint */ }
}

export function clearSavedUpload(store: KeyValueStore | null = defaultStore()): void {
  try { store?.removeItem(SAVED_UPLOAD_KEY); } catch { /* nothing to clear */ }
}

/* ---------------- the upload ---------------- */

export type UploadState =
  /** made, not started */
  | 'idle'
  /** asking the server what it holds */
  | 'preparing'
  | 'uploading'
  /** a request failed; waiting before the next try */
  | 'retrying'
  | 'paused'
  /** every chunk is in; the server is joining them */
  | 'completing'
  | 'done'
  /** stopped on an error; `resume()` tries again */
  | 'error';

export interface UploadProgress {
  state: UploadState;
  filename: string;
  /** Bytes the server holds plus what has left the browser of the chunks in flight. */
  sentBytes: number;
  totalBytes: number;
  /** Recent speed, 0 while nothing is moving. */
  bytesPerSecond: number;
  chunksDone: number;
  chunksTotal: number;
  /** Which retry is being waited for (0 when none). */
  attempt: number;
  /** Set when done. Null if the upload finished but its import could not be identified. */
  importId: string | null;
  error: string | null;
}

/** The file to send: a `File`, or anything that slices like one. */
export interface UploadSource {
  name: string;
  size: number;
  lastModified: number;
  slice(start: number, end: number): Blob;
}

export interface ChunkUploadOptions {
  transport?: Transport;
  /** Called on every change, throttled only by the browser's own progress events. */
  onProgress?: (progress: UploadProgress) => void;
  /** Chunks sent at once. */
  concurrency?: number;
  /** Tries in a row with no chunk getting through before the upload stops on an error. */
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** `localStorage` by default; null to remember nothing. */
  store?: KeyValueStore | null;
  /** Injected in tests. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}

const SPEED_WINDOW_MS = 8000;

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(abortError()); return; }
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(abortError()); };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * One file going up. `start()` runs until the upload is done, paused or stopped on an error; `pause()` stops it at
 * once and `resume()` picks up from what the server holds.
 */
export class ChunkUpload {
  readonly fingerprint: string;
  private readonly file: UploadSource;
  private readonly transport: Transport;
  private readonly onProgress?: (progress: UploadProgress) => void;
  private readonly concurrency: number;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly store: KeyValueStore | null;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly now: () => number;

  private state: UploadState = 'idle';
  private id: string | null = null;
  private chunkBytes = 0;
  private received = new Set<number>();
  /** bytes sent so far of each chunk in flight */
  private inFlight = new Map<number, number>();
  private attempt = 0;
  private importId: string | null = null;
  private error: string | null = null;
  private abort: AbortController | null = null;
  private running: Promise<UploadProgress> | null = null;
  /** `complete` was sent at least once, so the server may have finished without the answer arriving */
  private completeSent = false;
  private samples: { at: number; bytes: number }[] = [];

  constructor(file: UploadSource, options: ChunkUploadOptions = {}) {
    this.file = file;
    this.fingerprint = fingerprintOf(file);
    this.transport = options.transport ?? httpTransport();
    this.onProgress = options.onProgress;
    this.concurrency = Math.max(1, Math.floor(options.concurrency ?? 2));
    this.maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? 8));
    this.baseDelayMs = options.baseDelayMs ?? 1000;
    this.maxDelayMs = options.maxDelayMs ?? 30_000;
    this.store = options.store === undefined ? defaultStore() : options.store;
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? (() => Date.now());
  }

  /** Where the upload stands right now. */
  progress(): UploadProgress {
    const total = this.chunkBytes > 0 ? chunkCount(this.file.size, this.chunkBytes) : 0;
    let sent = this.chunkBytes > 0 ? receivedBytes(this.file.size, this.chunkBytes, [...this.received]) : 0;
    for (const bytes of this.inFlight.values()) sent += bytes;
    if (this.state === 'done') sent = this.file.size;
    return {
      state: this.state,
      filename: this.file.name,
      sentBytes: Math.min(this.file.size, sent),
      totalBytes: this.file.size,
      bytesPerSecond: this.speed(),
      chunksDone: this.state === 'done' ? total : this.received.size,
      chunksTotal: total,
      attempt: this.attempt,
      importId: this.importId,
      error: this.error,
    };
  }

  /** Begin, or continue after a pause or an error. Resolves when the upload is done, paused or stopped. */
  start(): Promise<UploadProgress> {
    if (this.running) return this.running;
    if (this.state === 'done') return Promise.resolve(this.progress());
    this.abort = new AbortController();
    this.error = null;
    this.attempt = 0;
    const run = this.run(this.abort.signal).finally(() => { this.running = null; });
    this.running = run;
    return run;
  }

  /** Same as `start()`: continue from the chunks the server holds. */
  resume(): Promise<UploadProgress> {
    return this.start();
  }

  /** Stop sending now. Chunks the server already holds stay there; the one in flight is sent again on resume. */
  pause(): void {
    if (this.state === 'done' || this.state === 'error' || this.state === 'idle' || this.state === 'paused') return;
    this.abort?.abort();
    this.inFlight.clear();
    this.samples = [];
    this.set('paused');
  }

  /* ---- internals ---- */

  private set(state: UploadState): void {
    this.state = state;
    this.emit();
  }

  private emit(): void {
    this.onProgress?.(this.progress());
  }

  private speed(): number {
    if (this.state !== 'uploading' || this.samples.length < 2) return 0;
    const first = this.samples[0]!;
    const last = this.samples[this.samples.length - 1]!;
    const ms = last.at - first.at;
    return ms > 0 ? Math.max(0, ((last.bytes - first.bytes) * 1000) / ms) : 0;
  }

  private sample(): void {
    let bytes = this.chunkBytes > 0 ? receivedBytes(this.file.size, this.chunkBytes, [...this.received]) : 0;
    for (const b of this.inFlight.values()) bytes += b;
    const at = this.now();
    this.samples.push({ at, bytes });
    while (this.samples.length > 2 && at - this.samples[0]!.at > SPEED_WINDOW_MS) this.samples.shift();
  }

  private adopt(status: UploadStatus): void {
    this.id = status.id;
    this.chunkBytes = status.chunkBytes;
    this.received = receivedSet(chunkCount(this.file.size, status.chunkBytes), status.received);
    this.store && saveUpload({ id: status.id, fingerprint: this.fingerprint, filename: this.file.name, size: this.file.size }, this.store);
  }

  /**
   * Ask the server what it holds. An upload this object already knows, or one remembered from before a page reload
   * for this same file, is looked up by id; anything else (or an id the server no longer has) is opened by
   * fingerprint, which gives the same upload back when one is under way.
   */
  private async sync(signal: AbortSignal): Promise<void> {
    let id = this.id;
    if (!id) {
      const saved = loadSavedUpload(this.store);
      if (saved && saved.fingerprint === this.fingerprint && saved.size === this.file.size) id = saved.id;
    }
    if (id) {
      try {
        this.adopt(await this.transport.status(id, signal));
        return;
      } catch (err) {
        if (!(err instanceof UploadHttpError) || err.status !== 404) throw err;
        if (this.completeSent) throw err; // gone because it was completed: the caller sorts that out
        this.id = null;
      }
    }
    this.adopt(await this.transport.create({ filename: this.file.name, size: this.file.size, fingerprint: this.fingerprint }, signal));
  }

  private async sendChunk(n: number, signal: AbortSignal): Promise<void> {
    const { start, end } = chunkRange(n, this.file.size, this.chunkBytes);
    this.inFlight.set(n, 0);
    try {
      await this.transport.putChunk(this.id!, n, this.file.slice(start, end), {
        signal,
        onProgress: (sent) => {
          if (signal.aborted || !this.inFlight.has(n)) return;
          this.inFlight.set(n, Math.max(0, Math.min(end - start, sent)));
          this.sample();
          this.emit();
        },
      });
      this.inFlight.delete(n);
      this.received.add(n);
      this.attempt = 0; // a chunk got through: the connection works again
      this.sample();
      if (!signal.aborted) this.emit();
    } finally {
      this.inFlight.delete(n);
    }
  }

  /** Send every missing chunk, a few at a time. The first failure stops the rest and is thrown. */
  private async sendMissing(signal: AbortSignal): Promise<void> {
    const queue = missingChunks(chunkCount(this.file.size, this.chunkBytes), [...this.received]);
    const round = new AbortController();
    const stop = () => round.abort();
    signal.addEventListener('abort', stop, { once: true });
    let failure: unknown = null;
    const worker = async () => {
      while (!round.signal.aborted) {
        const n = queue.shift();
        if (n === undefined) return;
        try {
          await this.sendChunk(n, round.signal);
        } catch (err) {
          if (failure === null && !(isAbort(err) && round.signal.aborted && !signal.aborted)) failure = err;
          round.abort();
          return;
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(this.concurrency, queue.length) }, worker));
    } finally {
      signal.removeEventListener('abort', stop);
    }
    if (signal.aborted) throw abortError();
    if (failure !== null) throw failure;
  }

  private async finish(signal: AbortSignal): Promise<void> {
    this.set('completing');
    this.completeSent = true;
    try {
      const { importId } = await this.transport.complete(this.id!, signal);
      this.importId = importId === null || importId === undefined ? null : String(importId);
    } catch (err) {
      // 404 after `complete` was sent: the earlier call went through and only its answer was lost
      if (!(err instanceof UploadHttpError && err.status === 404)) throw err;
      this.importId = null;
    }
    this.store && clearSavedUpload(this.store);
    this.set('done');
  }

  private async run(signal: AbortSignal): Promise<UploadProgress> {
    for (;;) {
      try {
        this.set(this.attempt > 0 ? 'retrying' : 'preparing');
        if (this.completeSent) {
          // the join may be running or done; asking for the chunks again would only confuse the picture
          await this.finish(signal);
          return this.progress();
        }
        await this.sync(signal);
        this.samples = [];
        this.sample();
        this.set('uploading');
        await this.sendMissing(signal);
        await this.finish(signal);
        return this.progress();
      } catch (err) {
        this.inFlight.clear();
        if (signal.aborted || isAbort(err)) {
          if (this.state !== 'paused') this.set('paused');
          return this.progress();
        }
        const conflict = this.completeSent && err instanceof UploadHttpError && err.status === 409;
        // 409 naming missing chunks: the server lost some, so go back to sending; any other 409 is the join still running
        if (conflict && /missing/i.test(err.message)) this.completeSent = false;
        const retryable = isRetryable(err) || conflict;
        this.attempt += 1;
        if (!retryable || this.attempt >= this.maxAttempts) {
          this.error = err instanceof Error ? err.message : String(err);
          this.set('error');
          return this.progress();
        }
        this.error = err instanceof Error ? err.message : String(err);
        this.set('retrying');
        try {
          await this.sleep(backoffMs(this.attempt, this.baseDelayMs, this.maxDelayMs), signal);
        } catch {
          if (this.state !== 'paused') this.set('paused');
          return this.progress();
        }
        this.error = null;
      }
    }
  }
}

/**
 * The newest import on the server: where to send someone whose upload finished while the answer naming its import
 * was lost. Null when it cannot be told.
 */
export async function newestImportId(base = '/api/imports'): Promise<string | null> {
  try {
    const rows = await request<unknown>(base, {});
    const list = Array.isArray(rows) ? rows : (rows as { imports?: unknown } | null)?.imports;
    const first = Array.isArray(list) ? (list[0] as { id?: unknown } | undefined) : undefined;
    return first && (typeof first.id === 'string' || typeof first.id === 'number') ? String(first.id) : null;
  } catch {
    return null;
  }
}

/* ---------------- formatting ---------------- */

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** `1536` -> `1.5 KB`. Binary steps, the way a phone's file manager counts. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) { value /= 1024; unit += 1; }
  const digits = unit === 0 || value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${UNITS[unit]}`;
}

/** `90` -> `1 min 30 s`; empty when unknown. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const s = Math.ceil(seconds);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
