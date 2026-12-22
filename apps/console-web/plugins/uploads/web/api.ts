/**
 * Media Drop client for the uploads server part (/api/plugins/uploads/). Only `@console/api` (the console token), so the
 * standalone page doesn't pull in the console's plugin loader. Behind axHub's wall the signed-in browser's session is
 * the login; the token, when this browser has one, goes along too.
 */
import { getToken } from '@console/api';
import { chunkSize, nextChunk, smoothSpeed } from './core';

export const FOLDER = 'uploads';
const BASE = `/api/plugins/${FOLDER}`;

export interface FileEntry { folder: string; name: string; size: number; modified: number; type: string; path: string }
export interface FolderEntry { name: string; files: number; bytes: number; path: string }
export interface Status { root: string; files: number; bytes: number; free: number; chunkMax: number; unfinished: number }
export interface Unfinished { id: string; folder: string; name: string; size: number; offset: number; updated: number }

function headers(extra: Record<string, string> = {}): Record<string, string> {
  const t = getToken();
  return t ? { ...extra, authorization: `Bearer ${t}` } : extra;
}

async function detail(r: Response): Promise<string> {
  try {
    const j = (await r.json()) as { detail?: unknown };
    const d = j.detail;
    if (typeof d === 'string') return d;
    if (d && typeof d === 'object' && 'message' in d) return String((d as { message: unknown }).message);
  } catch { /* not JSON */ }
  return r.status === 401 ? 'Sign in to the console first (or set the console token in Settings → Account & security).' : `HTTP ${r.status}`;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${BASE}/${path}`, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: headers(body === undefined ? {} : { 'content-type': 'application/json' }),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!r.ok) throw Object.assign(new Error(await detail(r)), { status: r.status });
  return (await r.json()) as T;
}

const q = (o: Record<string, string>) => new URLSearchParams(o).toString();

export const api = {
  status: () => call<Status>('GET', 'status'),
  folders: () => call<{ folders: FolderEntry[] }>('GET', 'folders').then((j) => j.folders),
  files: (folder: string) => call<{ files: FileEntry[] }>('GET', `files?${q({ folder })}`).then((j) => j.files),
  unfinished: () => call<{ uploads: Unfinished[] }>('GET', 'uploads').then((j) => j.uploads),
  makeFolder: (name: string) => call<{ ok: boolean; name: string }>('POST', 'folders', { name }),
  removeFolder: (name: string) => call<{ ok: boolean }>('DELETE', `folders?${q({ name })}`),
  rename: (folder: string, name: string, to: string, toFolder?: string) => call<{ ok: boolean; file: FileEntry }>('POST', 'rename', { folder, name, to, ...(toFolder === undefined ? {} : { toFolder }) }),
  remove: (folder: string, name: string) => call<{ ok: boolean }>('DELETE', `files?${q({ folder, name })}`),
  cancel: (id: string) => call<{ ok: boolean }>('DELETE', `uploads/${encodeURIComponent(id)}`),
  start: (folder: string, name: string, size: number, overwrite = false) => call<{ id: string; offset: number; size: number; done: boolean; file?: FileEntry }>('POST', 'uploads', { folder, name, size, ...(overwrite ? { overwrite: true } : {}) }),
};

/**
 * The file's URL for thumbnails, players and downloads. Same origin, so the wall's session cookie goes with it (an
 * <img> or <video> can't send the token header); `download` asks the browser to save it.
 */
export function fileUrl(folder: string, name: string): string {
  return `${BASE}/download?${q({ folder, name })}`;
}

/** Progress callback: bytes on the server so far and the smoothed speed. */
export type Progress = (sent: number, speed: number) => void;

/** One chunk with byte-level progress (fetch can't report upload progress, XHR can). */
function putChunk(id: string, offset: number, blob: Blob, onBytes: (n: number) => void, signal: AbortSignal): Promise<{ offset: number; done: boolean; file?: FileEntry }> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', `${BASE}/uploads/${encodeURIComponent(id)}?offset=${offset}`);
    for (const [k, v] of Object.entries(headers({ 'content-type': 'application/octet-stream' }))) x.setRequestHeader(k, v);
    x.withCredentials = true;
    x.upload.onprogress = (e) => onBytes(e.loaded);
    x.onload = () => {
      let j: { offset?: number; done?: boolean; file?: FileEntry; detail?: unknown } = {};
      try { j = JSON.parse(x.responseText) as typeof j; } catch { /* not JSON */ }
      if (x.status >= 200 && x.status < 300) { resolve({ offset: j.offset ?? offset + blob.size, done: !!j.done, ...(j.file ? { file: j.file } : {}) }); return; }
      // 409 = the server has a different offset (another tab, a lost reply): carry on from the real one
      const d = j.detail as { offset?: number; message?: string } | string | undefined;
      if (x.status === 409 && d && typeof d === 'object' && typeof d.offset === 'number') { resolve({ offset: d.offset, done: false }); return; }
      reject(Object.assign(new Error(typeof d === 'string' ? d : d?.message ?? `HTTP ${x.status}`), { status: x.status }));
    };
    x.onerror = () => reject(Object.assign(new Error('network error: the upload pauses and resumes from where it stopped'), { status: 0 }));
    x.onabort = () => reject(Object.assign(new Error('paused'), { name: 'AbortError' }));
    signal.addEventListener('abort', () => x.abort(), { once: true });
    x.send(blob);
  });
}

/**
 * Sends one file, resuming where the server stopped (the upload id is folder + name + size, so the same file picked
 * again on any device picks up). Network errors retry a few times with backoff before giving up.
 */
export async function sendFile(
  file: Blob,
  target: { folder: string; name: string; overwrite?: boolean },
  opts: { signal: AbortSignal; chunkMax?: number; onStart?: (id: string, offset: number) => void; onProgress?: Progress },
): Promise<FileEntry | undefined> {
  const s = await api.start(target.folder, target.name, file.size, target.overwrite);
  opts.onStart?.(s.id, s.offset);
  if (s.done) return s.file;
  const size = file.size;
  const chunk = chunkSize(size, opts.chunkMax);
  let offset = s.offset;
  let speed = 0;
  let tries = 0;
  for (let next = nextChunk(offset, size, chunk); next; next = nextChunk(offset, size, chunk)) {
    if (opts.signal.aborted) throw Object.assign(new Error('paused'), { name: 'AbortError' });
    const [a, b] = next;
    const t0 = performance.now();
    let last = 0;
    let lastT = t0;
    try {
      const r = await putChunk(s.id, a, file.slice(a, b), (n) => {
        const now = performance.now();
        if (now - lastT >= 200) { speed = smoothSpeed(speed, n - last, now - lastT); last = n; lastT = now; }
        opts.onProgress?.(a + n, speed);
      }, opts.signal);
      offset = r.offset;
      tries = 0;
      opts.onProgress?.(offset, speed);
      if (r.done) return r.file;
    } catch (e) {
      const err = e as Error & { status?: number };
      if (err.name === 'AbortError' || (err.status && err.status !== 0 && err.status < 500)) throw err;
      if (++tries > 4) throw err;
      await new Promise((ok) => setTimeout(ok, 1000 * 2 ** tries));
      // ask where the server stands before sending again
      offset = (await call<{ offset: number }>('GET', `uploads/${encodeURIComponent(s.id)}`)).offset;
    }
  }
  return undefined;
}

// ── Voice Cut (server/voicecut.py) ──────────────────────────────────────────────────────────────────────────────────

export interface VoiceCutOptions { buffer: number; mergeGap: number; threshold: number; minHit: number }
export interface VoiceCutStatus {
  ready: boolean; need: string[]; ffmpeg: string | null; model: string | null; modelSource: string | null;
  defaults: VoiceCutOptions; limits: Record<keyof VoiceCutOptions, [number, number]>;
}
export interface VoiceCutPlan { duration: number; hits: [number, number][]; segments: [number, number][]; kept: number; cut: number; options: VoiceCutOptions; video?: boolean }
export type VoiceCutPhase = 'queued' | 'scanning' | 'cutting' | 'done' | 'error' | 'cancelled';
export interface VoiceCutJob {
  id: string; kind: 'scan' | 'cut'; folder: string; name: string; phase: VoiceCutPhase; progress: number; message: string;
  duration?: number; video?: boolean; plan?: VoiceCutPlan; file?: FileEntry; error?: string;
}

export const voiceCut = {
  status: () => call<VoiceCutStatus>('GET', 'voicecut/status'),
  getModel: () => call<VoiceCutStatus & { model: string }>('POST', 'voicecut/model'),
  scan: (folder: string, name: string, o?: VoiceCutOptions) => call<VoiceCutJob>('POST', 'voicecut/scan', { folder, name, ...o }),
  plan: (folder: string, name: string, o: VoiceCutOptions) => call<VoiceCutPlan>('POST', 'voicecut/plan', { folder, name, ...o }),
  cut: (folder: string, name: string, o: VoiceCutOptions) => call<VoiceCutJob>('POST', 'voicecut/cut', { folder, name, ...o }),
  job: (id: string) => call<VoiceCutJob>('GET', `voicecut/jobs/${encodeURIComponent(id)}`),
  stop: (id: string) => call<{ ok: boolean }>('DELETE', `voicecut/jobs/${encodeURIComponent(id)}`),
};
