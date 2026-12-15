/**
 * Media Drop, pure part (no React, no fetch): what kind of preview a file gets, how sizes and speeds read, how a file
 * is cut into chunks, and how one upload moves through its states. The view (MediaDrop.tsx) and the uploader (api.ts)
 * use it; test.mts checks it.
 */

/** What a file shows as in the list: a thumbnail, a player, or an icon. */
export type MediaKind = 'image' | 'video' | 'audio' | 'other';

const EXT_KIND: Record<string, MediaKind> = {
  jpg: 'image', jpeg: 'image', png: 'image', gif: 'image', webp: 'image', avif: 'image', heic: 'image', heif: 'image', bmp: 'image', svg: 'image',
  mp4: 'video', m4v: 'video', mov: 'video', webm: 'video', mkv: 'video', avi: 'video', '3gp': 'video',
  mp3: 'audio', m4a: 'audio', aac: 'audio', wav: 'audio', ogg: 'audio', oga: 'audio', opus: 'audio', flac: 'audio', amr: 'audio',
};

export function mediaKind(type: string | undefined, name = ''): MediaKind {
  const t = (type ?? '').toLowerCase();
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('audio/')) return 'audio';
  const ext = name.toLowerCase().split('.').pop() ?? '';
  return name.includes('.') ? (EXT_KIND[ext] ?? 'other') : 'other';
}

/** The icon a kind shows when it has no thumbnail (framework icon names). */
export const KIND_ICON: Record<MediaKind, string> = { image: 'eye', video: 'play', audio: 'mic', other: 'file' };

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** 1536 → "1.5 KB"; whole bytes, one decimal above that, none from 100 up. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '—';
  let i = 0;
  let v = n;
  while (v >= 1024 && i < UNITS.length - 1) { v /= 1024; i++; }
  if (i === 0) return `${Math.round(v)} B`;
  return `${v >= 100 ? Math.round(v) : Math.round(v * 10) / 10} ${UNITS[i]}`;
}

/** Seconds left → "45 s", "3 min", "1 h 5 min". */
export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** Chunk size: 8 MB for small files, growing to 32 MB so a multi-GB video isn't thousands of requests. */
export const CHUNK_MIN = 8 * 1024 * 1024;
export const CHUNK_MAX = 32 * 1024 * 1024;

export function chunkSize(fileSize: number, serverMax = Infinity): number {
  const want = fileSize > 4 * 1024 * 1024 * 1024 ? CHUNK_MAX : fileSize > 512 * 1024 * 1024 ? 16 * 1024 * 1024 : CHUNK_MIN;
  return Math.max(1, Math.min(want, serverMax));
}

/** The next [start, end) to send from `offset`, or null when the file is all there. */
export function nextChunk(offset: number, size: number, chunk: number): [number, number] | null {
  if (offset >= size) return null;
  return [offset, Math.min(size, offset + chunk)];
}

/** A file name the server accepts: no slashes or control characters, no leading dot, at most 255 bytes. */
export function safeName(name: string): string {
  // eslint-disable-next-line no-control-regex
  let n = name.replace(/[\x00-\x1f\x7f/\\]/g, '_').trim().replace(/^\.+/, '');
  if (!n) n = 'file';
  while (new TextEncoder().encode(n).length > 255) n = n.slice(0, -1);
  return n;
}

/** A phone camera names every shot image.jpg: stamp it so two shots don't clash. */
export function cameraName(name: string, at: Date): string {
  if (!/^(image|video|capture)\.[a-z0-9]+$/i.test(name)) return name;
  const pad = (v: number) => String(v).padStart(2, '0');
  const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}-${pad(at.getMinutes())}-${pad(at.getSeconds())}`;
  const ext = name.split('.').pop();
  return `${name.split('.')[0]} ${stamp}.${ext}`;
}

/** One upload in the queue. */
export type UploadPhase = 'queued' | 'sending' | 'paused' | 'done' | 'error' | 'clash';

export interface UploadItem {
  key: string;
  name: string;
  folder: string;
  size: number;
  type: string;
  sent: number;
  phase: UploadPhase;
  error?: string;
  /** bytes per second, smoothed */
  speed: number;
  /** the server's upload id once started */
  id?: string;
}

export function newItem(key: string, file: { name: string; size: number; type: string }, folder: string): UploadItem {
  return { key, name: safeName(file.name), folder, size: file.size, type: file.type, sent: 0, phase: 'queued', speed: 0 };
}

/** Smoothed speed: new sample weighted 0.3 so the ETA doesn't jump around. */
export function smoothSpeed(prev: number, bytes: number, ms: number): number {
  if (ms <= 0) return prev;
  const now = (bytes * 1000) / ms;
  return prev > 0 ? prev * 0.7 + now * 0.3 : now;
}

/** 0..100 for the progress bar. */
export function percent(item: Pick<UploadItem, 'sent' | 'size'>): number {
  if (item.size <= 0) return 100;
  return Math.min(100, Math.floor((item.sent / item.size) * 100));
}

/** Totals for the queue header: bytes sent / to send, how many are still active, done, failed. */
export function queueTotals(items: readonly UploadItem[]) {
  let sent = 0, size = 0, active = 0, done = 0, failed = 0, speed = 0;
  for (const i of items) {
    if (i.phase === 'done') { done++; continue; }
    sent += i.sent; size += i.size;
    if (i.phase === 'error' || i.phase === 'clash') failed++;
    else active++;
    if (i.phase === 'sending') speed += i.speed;
  }
  return { sent, size, active, done, failed, speed, eta: speed > 0 ? (size - sent) / speed : NaN };
}

/** The phases a user can resume from (Resume / Retry). */
export const RESUMABLE: readonly UploadPhase[] = ['paused', 'error'];

/** "a/b" → [{name:'a', path:'a'}, {name:'b', path:'a/b'}] for the folder breadcrumb. */
export function crumbs(folder: string): { name: string; path: string }[] {
  const parts = folder.split('/').filter(Boolean);
  return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }));
}

// ── Voice Cut (pure helpers for the panel) ────────────────────────────────────────────────────────────────────────

/** Seconds → "0:07", "12:05", "1:02:05" for section times. */
export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (v: number) => String(v).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** Sensitivity (percent, higher = catches quieter voice) ↔ the VAD threshold (lower = catches quieter). */
export function thresholdFromSensitivity(pct: number): number {
  return Math.round(Math.min(0.95, Math.max(0.05, 1 - pct / 100)) * 100) / 100;
}
export function sensitivityFromThreshold(t: number): number {
  return Math.round((1 - t) * 100);
}

/** Only clips with sound can be voice-cut. */
export function voiceCuttable(type: string | undefined, name: string): boolean {
  const k = mediaKind(type, name);
  return k === 'video' || k === 'audio';
}
