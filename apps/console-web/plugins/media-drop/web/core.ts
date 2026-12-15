/**
 * Media Drop: ids, setting keys and the pure parts of the page (no React, CSS or browser imports, so test.mts runs
 * them under Node): what kind of file something is, how sizes and times read, where an upload stands, when a failed
 * piece is tried again, and how the file list is filtered and sorted.
 */
export const FOLDER = 'media-drop';
export const ID = 'ai.amberx.axf.console.media-drop';
export const VIEW_ID = 'media-drop';
export const TITLE = 'Media Drop';

/** Voice Cut defaults and the upload choices (Settings → Plugins → Media Drop). */
export const KEYS = {
  buffer: 'media-drop.voicecut.buffer',
  mergeGap: 'media-drop.voicecut.gap',
  sensitivity: 'media-drop.voicecut.sensitivity',
  folder: 'media-drop.uploads.folder',
  onExists: 'media-drop.uploads.onExists',
  parallel: 'media-drop.uploads.parallel',
  thumbnails: 'media-drop.files.thumbnails',
  sort: 'media-drop.files.sort',
} as const;

export const DEFAULTS = { buffer: 10, mergeGap: 10, sensitivity: 50, folder: 'inbox', onExists: 'rename', parallel: 2, thumbnails: true, sort: 'newest' } as const;

export const ON_EXISTS = ['rename', 'replace', 'error'] as const;
export type OnExists = (typeof ON_EXISTS)[number];
export const ON_EXISTS_LABELS: Record<OnExists, string> = { rename: 'Keep both (the new one gets a number)', replace: 'Replace the old one', error: 'Skip the new one' };

export const SORTS = ['newest', 'oldest', 'name', 'largest'] as const;
export type Sort = (typeof SORTS)[number];
export const SORT_LABELS: Record<Sort, string> = { newest: 'Newest first', oldest: 'Oldest first', name: 'Name', largest: 'Largest first' };

export const PARALLEL_MIN = 1;
export const PARALLEL_MAX = 4;

export interface MediaDropSettings { folder: string; onExists: OnExists; parallel: number; thumbnails: boolean; sort: Sort }

/** The upload and list choices from saved settings; anything missing or out of range is its default. */
export function readSettings(get: (key: string) => unknown): MediaDropSettings {
  const folder = cleanFolder(String(get(KEYS.folder) ?? '')) || DEFAULTS.folder;
  const onExists = get(KEYS.onExists);
  const parallel = Number(get(KEYS.parallel));
  const sort = get(KEYS.sort);
  const thumbs = get(KEYS.thumbnails);
  return {
    folder,
    onExists: (ON_EXISTS as readonly unknown[]).includes(onExists) ? (onExists as OnExists) : DEFAULTS.onExists,
    parallel: Number.isFinite(parallel) && parallel >= PARALLEL_MIN ? Math.min(PARALLEL_MAX, Math.round(parallel)) : DEFAULTS.parallel,
    thumbnails: typeof thumbs === 'boolean' ? thumbs : DEFAULTS.thumbnails,
    sort: (SORTS as readonly unknown[]).includes(sort) ? (sort as Sort) : DEFAULTS.sort,
  };
}

/* ---------- names ---------- */

/** A folder as the server keeps it ("a/b/c"), or '' when what was typed can't be one. */
export function cleanFolder(raw: string): string {
  const parts = String(raw ?? '').replace(/\\/g, '/').split('/').map((p) => p.trim()).filter(Boolean);
  if (!parts.length || parts.length > 8) return '';
  // eslint-disable-next-line no-control-regex
  if (parts.some((p) => p.startsWith('.') || /[\u0000-\u001f\u007f]/.test(p) || new TextEncoder().encode(p).length > 200)) return '';
  return parts.join('/');
}

/** A file name the server takes: no slashes or control characters, never starting with a dot. */
export function cleanName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const s = String(raw ?? '').replace(/[\\/]/g, '-').replace(/[\u0000-\u001f\u007f]/g, '').trim().replace(/^\.+/, '');
  return s || 'file';
}

/** "folder/name" ↔ its two halves (the address of a file in actions and commands). */
export const filePath = (folder: string, name: string): string => `${folder}/${name}`;
export function splitPath(path: string): { folder: string; name: string } | null {
  const p = String(path ?? '').replace(/^\/+/, '');
  const i = p.lastIndexOf('/');
  return i > 0 && i < p.length - 1 ? { folder: p.slice(0, i), name: p.slice(i + 1) } : null;
}

/* ---------- kinds ---------- */

export type Kind = 'video' | 'audio' | 'image' | 'other';
export const KINDS: Kind[] = ['video', 'audio', 'image', 'other'];
export const KIND_LABELS: Record<Kind, string> = { video: 'Videos', audio: 'Audio', image: 'Pictures', other: 'Other files' };
export const KIND_ICONS: Record<Kind, string> = { video: 'play', audio: 'mic', image: 'eye', other: 'file' };

const EXT: Record<string, Kind> = {
  mp4: 'video', m4v: 'video', mov: 'video', webm: 'video', mkv: 'video', avi: 'video', '3gp': 'video', mts: 'video',
  mp3: 'audio', m4a: 'audio', wav: 'audio', ogg: 'audio', opus: 'audio', flac: 'audio', aac: 'audio', amr: 'audio',
  jpg: 'image', jpeg: 'image', png: 'image', gif: 'image', webp: 'image', avif: 'image', heic: 'image', heif: 'image', bmp: 'image', svg: 'image',
};

/** What a file is, from its type and, when the type says nothing, its ending. */
export function kindOf(type: string, name = ''): Kind {
  const t = String(type ?? '').toLowerCase();
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('audio/')) return 'audio';
  if (t.startsWith('image/')) return 'image';
  return EXT[name.toLowerCase().split('.').pop() ?? ''] ?? 'other';
}

/** Kinds a browser can show in the page (the rest are downloaded). HEIC and friends are pictures no browser draws. */
export function canPreview(type: string, name = ''): boolean {
  const k = kindOf(type, name);
  if (k === 'other') return false;
  return !/\.(heic|heif|mkv|avi|mts|amr|3gp)$/i.test(name);
}

/* ---------- how things read ---------- */

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
export function formatBytes(n: number): string {
  let v = Math.max(0, Number(n) || 0);
  let u = 0;
  while (v >= 1024 && u < UNITS.length - 1) { v /= 1024; u++; }
  return `${u === 0 || v >= 100 ? Math.round(v) : v.toFixed(1)} ${UNITS[u]}`;
}

/** Seconds as 0:07, 3:25 or 1:02:03. */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** "just now", "5 min ago", "3 h ago", else the date. */
export function formatWhen(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const mins = Math.floor((now - t) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 24) return `${Math.floor(mins / 60)} h ago`;
  return new Date(t).toISOString().slice(0, 10);
}

/* ---------- uploads ---------- */

/** waiting: in line · sending · paused: by the person · retrying: a piece failed, trying again by itself ·
 *  failed: gave up, Retry carries on · done · cancelled · orphan: unfinished on the server, its file must be picked again */
export type UploadState = 'waiting' | 'sending' | 'paused' | 'retrying' | 'failed' | 'done' | 'cancelled' | 'orphan';

export interface UploadView {
  key: string;
  folder: string;
  name: string;
  size: number;
  /** bytes the server has, plus what the piece on its way has sent */
  sent: number;
  state: UploadState;
  /** bytes per second, smoothed; 0 while unknown */
  speed: number;
  error?: string;
  /** the name it was saved under (the server may add a number) */
  savedAs?: string;
  /** true when it went on from bytes sent earlier */
  resumed?: boolean;
  attempt: number;
}

export const uploadKey = (folder: string, name: string, size: number): string => `${folder}/${name}:${size}`;

/** The byte range of the next piece: from the offset, one piece long, never past the end. */
export function nextRange(offset: number, size: number, chunk: number): { start: number; end: number } | null {
  if (!(chunk > 0) || offset >= size) return null;
  return { start: offset, end: Math.min(size, offset + chunk) };
}

export const MAX_ATTEMPTS = 8;
/** How long to wait before try n (1-based) of a failed piece: 1 s, 2 s, 4 s … at most 30 s. */
export function retryDelayMs(attempt: number): number {
  return Math.min(30_000, 1000 * 2 ** Math.max(0, attempt - 1));
}

/** Statuses worth another try by themselves: the connection (0), a timeout, a busy or restarting server. */
export function isRetryable(status: number): boolean {
  return status === 0 || status === 408 || status === 425 || status === 429 || (status >= 500 && status !== 507);
}

/** What a refusal says: the server's sentence and, for a piece at the wrong place, the offset it wants. */
export function readRefusal(status: number, body: unknown): { message: string; offset?: number } {
  const detail = (body as { detail?: unknown } | null)?.detail;
  const d = detail && typeof detail === 'object' ? (detail as { message?: unknown; offset?: unknown }) : null;
  const message = typeof detail === 'string' ? detail : typeof d?.message === 'string' ? d.message
    : status === 0 ? 'The connection dropped.' : status === 401 ? 'The console login ran out: sign in again.' : `The server answered ${status}.`;
  return typeof d?.offset === 'number' ? { message, offset: d.offset } : { message };
}

/** Smoothed speed: most of the old value, a little of the new sample (bytes over milliseconds). */
export function smoothSpeed(prev: number, bytes: number, ms: number): number {
  if (!(ms > 0) || bytes < 0) return prev;
  const now = (bytes / ms) * 1000;
  return prev > 0 ? prev * 0.7 + now * 0.3 : now;
}

export function percent(u: Pick<UploadView, 'sent' | 'size' | 'state'>): number {
  if (u.state === 'done') return 100;
  return u.size > 0 ? Math.max(0, Math.min(100, (u.sent / u.size) * 100)) : 0;
}

export const STATE_LABELS: Record<UploadState, string> = {
  waiting: 'Waiting', sending: 'Uploading', paused: 'Paused', retrying: 'Trying again', failed: 'Stopped', done: 'Done', cancelled: 'Cancelled', orphan: 'Unfinished',
};

/** The line under an upload's bar: how far, how fast, how long. */
export function progressLine(u: UploadView): string {
  const of = `${formatBytes(u.sent)} of ${formatBytes(u.size)}`;
  if (u.state === 'done') return `${formatBytes(u.size)}${u.savedAs && u.savedAs !== u.name ? ` · saved as ${u.savedAs}` : ''}`;
  if (u.state === 'orphan') return `${of} arrived · choose the same file again to carry on`;
  if (u.state === 'failed') return `${of} · ${u.error ?? 'It stopped.'}`;
  if (u.state === 'retrying') return `${of} · ${u.error ?? 'The connection dropped.'} Trying again (${u.attempt} of ${MAX_ATTEMPTS})`;
  if (u.state === 'paused') return `${of} · paused`;
  if (u.state === 'cancelled') return 'Cancelled';
  if (u.state === 'waiting') return u.sent > 0 ? `${of} · waiting its turn` : `${formatBytes(u.size)} · waiting its turn`;
  const left = u.speed > 0 ? ` · ${formatBytes(u.speed)}/s · ${formatDuration((u.size - u.sent) / u.speed)} left` : '';
  return `${of}${left}${u.resumed ? ' · picked up where it stopped' : ''}`;
}

export interface UploadTotals { active: number; waiting: number; paused: number; failed: number; done: number; unfinished: number; sent: number; size: number; percent: number }

/** The whole queue in numbers (cancelled and finished ones don't count toward the bar). */
export function totals(items: UploadView[]): UploadTotals {
  const t: UploadTotals = { active: 0, waiting: 0, paused: 0, failed: 0, done: 0, unfinished: 0, sent: 0, size: 0, percent: 0 };
  for (const u of items) {
    if (u.state === 'sending' || u.state === 'retrying') t.active++;
    else if (u.state === 'waiting') t.waiting++;
    else if (u.state === 'paused') t.paused++;
    else if (u.state === 'failed') t.failed++;
    else if (u.state === 'done') t.done++;
    else if (u.state === 'orphan') t.unfinished++;
    if (u.state !== 'cancelled' && u.state !== 'orphan') { t.sent += u.state === 'done' ? u.size : u.sent; t.size += u.size; }
  }
  t.percent = t.size > 0 ? Math.min(100, (t.sent / t.size) * 100) : 0;
  return t;
}

/** Which waiting uploads may start now, oldest first, given how many run at a time. */
export function startable(items: UploadView[], parallel: number): string[] {
  const running = items.filter((u) => u.state === 'sending' || u.state === 'retrying').length;
  return items.filter((u) => u.state === 'waiting').slice(0, Math.max(0, parallel - running)).map((u) => u.key);
}

/* ---------- the file list ---------- */

export interface FileRow { folder: string; name: string; size: number; modified: string; type: string; path: string }
export interface FolderRow { folder: string; files: number; bytes: number; modified: string; path: string }

export function filterFiles(files: FileRow[], query: string, kind: Kind | ''): FileRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return files.filter((f) => (!kind || kindOf(f.type, f.name) === kind) && words.every((w) => `${f.folder}/${f.name}`.toLowerCase().includes(w)));
}

export function sortFiles(files: FileRow[], sort: Sort): FileRow[] {
  const by: Record<Sort, (a: FileRow, b: FileRow) => number> = {
    newest: (a, b) => b.modified.localeCompare(a.modified) || a.name.localeCompare(b.name),
    oldest: (a, b) => a.modified.localeCompare(b.modified) || a.name.localeCompare(b.name),
    name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }),
    largest: (a, b) => b.size - a.size || a.name.localeCompare(b.name),
  };
  return [...files].sort(by[sort]);
}

/** How many of each kind (the filter's counts). */
export function kindCounts(files: FileRow[]): Record<Kind, number> {
  const c: Record<Kind, number> = { video: 0, audio: 0, image: 0, other: 0 };
  for (const f of files) c[kindOf(f.type, f.name)]++;
  return c;
}

/** The folders to offer: every one the server has, plus the default one (made on the first upload). */
export function folderChoices(folders: FolderRow[], defaultFolder: string): string[] {
  return [...new Set([defaultFolder, ...folders.map((f) => f.folder)].filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

/** A slug for an id or an address part: lower case letters, digits and dashes. */
export function slug(s: string): string {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
}

/* ---------- what a command names (index.tsx: the page's controls by name, for voice, REST and MCP) ---------- */

/** The Show filter as a command names it: videos, audio (or recordings), pictures (or photos), other; everything (or all) = '' . */
export function kindNamed(word: string): Kind | '' | null {
  const w = String(word ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (!w || w === 'everything' || w === 'all' || w === 'any') return '';
  if (w === 'video' || w === 'videos' || w === 'clips') return 'video';
  if (w === 'audio' || w === 'recordings' || w === 'sound') return 'audio';
  if (w === 'image' || w === 'images' || w === 'pictures' || w === 'picture' || w === 'photos') return 'image';
  if (w === 'other' || w === 'otherfiles' || w === 'others') return 'other';
  return null;
}

/** The file order as a command names it: newest, oldest, name, largest (or their labels: "newest first"). */
export function sortNamed(word: string): Sort | null {
  const w = String(word ?? '').toLowerCase().replace(/[^a-z]/g, '').replace(/first$/, '');
  return (SORTS as readonly string[]).includes(w) ? (w as Sort) : w === 'biggest' || w === 'size' ? 'largest' : w === 'latest' ? 'newest' : null;
}

/** The uploads a command means: by key, by folder/name, by name alone (every folder), or by the slug in its buttons' ids. */
export function uploadsNamed(items: UploadView[], word: string): UploadView[] {
  const w = String(word ?? '').trim().toLowerCase();
  if (!w) return [];
  return items.filter((u) => u.key.toLowerCase() === w || `${u.folder}/${u.name}`.toLowerCase() === w || u.name.toLowerCase() === w || slug(u.key) === w);
}

/** What a command may do to an upload in each state (the same buttons the upload's row shows). */
export const UPLOAD_VERBS = ['pause', 'resume', 'cancel'] as const;
export type UploadVerb = (typeof UPLOAD_VERBS)[number];
export function uploadCan(u: Pick<UploadView, 'state'>, verb: UploadVerb): boolean {
  if (verb === 'pause') return u.state === 'waiting' || u.state === 'sending' || u.state === 'retrying';
  if (verb === 'resume') return u.state === 'paused' || u.state === 'failed';
  return u.state !== 'done' && u.state !== 'cancelled';
}

/* ---------- Voice Cut ---------- */

/** What a run is set to on the page: seconds, seconds, and sensitivity in percent (higher finds quieter voices). */
export interface VoiceCutChoices { buffer: number; mergeGap: number; sensitivity: number }
/** What the server takes: threshold is the voice model's own number (lower finds quieter voices). */
export interface VoiceCutOptions { buffer: number; mergeGap: number; threshold: number }
export interface VoiceCutPlan { duration: number; hits: [number, number][]; segments: [number, number][]; kept: number; cut: number; video?: boolean }
export type VoiceCutPhase = 'queued' | 'scanning' | 'cutting' | 'done' | 'error' | 'cancelled';
export interface VoiceCutJob {
  id: string; kind: 'scan' | 'cut'; folder: string; name: string; phase: VoiceCutPhase; progress: number; message: string;
  duration?: number; video?: boolean; plan?: VoiceCutPlan; file?: FileRow; error?: string;
}
export interface VoiceCutStatus { ready: boolean; need: string[]; canGet: boolean }

export const VOICE_CUT_LIMITS = { buffer: { min: 0, max: 60, step: 1 }, mergeGap: { min: 0, max: 120, step: 1 }, sensitivity: { min: 5, max: 95, step: 5 } } as const;
export type VoiceCutChoice = keyof VoiceCutChoices;
export const VOICE_CUT_LABELS: Record<VoiceCutChoice, string> = { buffer: 'Buffer before and after', mergeGap: 'Merge gap', sensitivity: 'Sensitivity' };

/** One choice held to its range and step; anything that is not a number is the fallback. */
export function clampChoice(key: VoiceCutChoice, value: unknown, fallback: number): number {
  const { min, max, step } = VOICE_CUT_LIMITS[key];
  const v = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.round(v / step) * step));
}

/** The numbers a run starts from (Settings → Plugins → Media Drop → Voice Cut defaults). */
export function readVoiceCutDefaults(get: (key: string) => unknown): VoiceCutChoices {
  return {
    buffer: clampChoice('buffer', get(KEYS.buffer), DEFAULTS.buffer),
    mergeGap: clampChoice('mergeGap', get(KEYS.mergeGap), DEFAULTS.mergeGap),
    sensitivity: clampChoice('sensitivity', get(KEYS.sensitivity), DEFAULTS.sensitivity),
  };
}

/** Sensitivity (percent, higher catches quieter voices) to the model's threshold (lower catches quieter), 0.05 to 0.95. */
export function thresholdFromSensitivity(pct: number): number {
  return Math.round(Math.min(0.95, Math.max(0.05, 1 - pct / 100)) * 100) / 100;
}

export const toOptions = (c: VoiceCutChoices): VoiceCutOptions => ({ buffer: c.buffer, mergeGap: c.mergeGap, threshold: thresholdFromSensitivity(c.sensitivity) });

/** A choice as a command names it: buffer, merge-gap (or gap), sensitivity. */
export function choiceNamed(word: string): VoiceCutChoice | null {
  const w = String(word ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return w === 'buffer' ? 'buffer' : w === 'mergegap' || w === 'gap' || w === 'merge' ? 'mergeGap' : w === 'sensitivity' ? 'sensitivity' : null;
}

/** Only clips with sound can be voice-cut. */
export function voiceCuttable(type: string, name = ''): boolean {
  const k = kindOf(type, name);
  return k === 'video' || k === 'audio';
}

export const voiceCutBusy = (job: Pick<VoiceCutJob, 'phase'> | null | undefined): boolean => !!job && (job.phase === 'queued' || job.phase === 'scanning' || job.phase === 'cutting');

/** "1. 0:03 – 0:09" */
export const sectionLabel = (i: number, seg: [number, number]): string => `${i + 1}. ${formatDuration(seg[0])} – ${formatDuration(seg[1])}`;

/** The two lines over the list of sections: how many were found, and what is kept and cut. */
export function planSummary(plan: VoiceCutPlan): { title: string; detail: string } {
  const n = plan.segments.length;
  if (!n) return { title: 'No voice found', detail: 'Try a higher sensitivity.' };
  return { title: `${n} section${n === 1 ? '' : 's'} found`, detail: `Keeps ${formatDuration(plan.kept)} of ${formatDuration(plan.duration)}, cuts ${formatDuration(plan.cut)}.` };
}

/** Where a section sits on the bar of the whole clip, in percent. */
export function sectionSpan(seg: [number, number], duration: number): { left: number; width: number } {
  if (!(duration > 0)) return { left: 0, width: 0 };
  const left = Math.min(100, Math.max(0, (seg[0] / duration) * 100));
  return { left, width: Math.min(100 - left, Math.max(0, ((seg[1] - seg[0]) / duration) * 100)) };
}

/** The server, as the Voice Cut tool sees it. A failure is thrown with a plain message. */
export interface VoiceCutServer {
  status(): Promise<VoiceCutStatus>;
  setup(): Promise<VoiceCutStatus>;
  scan(folder: string, name: string, o: VoiceCutOptions): Promise<VoiceCutJob>;
  plan(folder: string, name: string, o: VoiceCutOptions): Promise<VoiceCutPlan>;
  cut(folder: string, name: string, o: VoiceCutOptions): Promise<VoiceCutJob>;
  job(id: string): Promise<VoiceCutJob>;
  stop(id: string): Promise<unknown>;
}

export interface VoiceCutState {
  /** the tool shows on the page */
  open: boolean;
  /** "folder/name" of the clip picked, or '' */
  clip: string;
  /** what this run is set to: the defaults with what was moved on top */
  choices: VoiceCutChoices;
  /** true once a choice was moved away from the defaults */
  moved: boolean;
  /** what the server says it has and needs; null until asked */
  status: VoiceCutStatus | null;
  /** the sections found for `clip` with `choices`; null until it was listened to */
  plan: VoiceCutPlan | null;
  job: VoiceCutJob | null;
  error: string;
  /** true while the model or ffmpeg is being fetched */
  getting: boolean;
  /** the joined file of the last run for this clip */
  saved: FileRow | null;
  /** a section to play (1-based), with a count so the same one can be asked for twice */
  play: { section: number; n: number } | null;
}

export interface VoiceCutTool {
  get(): VoiceCutState;
  subscribe(l: () => void): () => void;
  /** Show the tool, with a clip when one is named. */
  show(clip?: string): void;
  close(): void;
  setClip(clip: string): void;
  /** The numbers from Settings; choices not moved for this run follow them. */
  setDefaults(c: VoiceCutChoices): void;
  set(key: VoiceCutChoice, value: unknown): void;
  reset(): void;
  /** Ask the server what Voice Cut has and needs. */
  check(): Promise<void>;
  /** Get the voice model and ffmpeg when they are missing. */
  setup(): Promise<void>;
  /** Listen to the clip and list the sections it would keep. */
  preview(): Promise<void>;
  /** Cut the clip down to its sections and join them into one new file. */
  run(): Promise<void>;
  stop(): Promise<void>;
  playSection(section: number): boolean;
  busy(): boolean;
}

export interface VoiceCutToolOptions {
  server: VoiceCutServer;
  /** the joined file landed (the page reads its lists again) */
  onSaved?: (file: FileRow) => void;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  replanMs?: number;
}

/**
 * The Voice Cut tool behind the page: which clip, the three choices, what was found and the job that is running. It
 * lives outside the page (like the upload queue), so a long cut carries on while another screen shows, and a button,
 * a menu item and a remote command all do the same thing through it. Listening is done once per clip on the server:
 * moving a choice afterwards only asks for the plan again.
 */
export function createVoiceCut(opts: VoiceCutToolOptions): VoiceCutTool {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = opts.pollMs ?? 700;
  const replanMs = opts.replanMs ?? 250;
  let defaults: VoiceCutChoices = { buffer: DEFAULTS.buffer, mergeGap: DEFAULTS.mergeGap, sensitivity: DEFAULTS.sensitivity };
  let moved: Partial<VoiceCutChoices> = {};
  let state: VoiceCutState = { open: false, clip: '', choices: defaults, moved: false, status: null, plan: null, job: null, error: '', getting: false, saved: null, play: null };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<VoiceCutState>) => { state = { ...state, ...patch }; for (const l of listeners) l(); };
  const say = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'Voice Cut\'s server can\'t be reached.');
  const busy = () => voiceCutBusy(state.job);
  let watching = 0; // the job being followed; a newer one takes over
  let planning = 0; // the newest plan asked for wins

  const choices = () => set({ choices: { ...defaults, ...moved }, moved: Object.keys(moved).length > 0 });

  async function replan(): Promise<void> {
    const at = splitPath(state.clip);
    if (!at || !state.plan || busy()) return;
    const mine = ++planning;
    await sleep(replanMs);
    if (mine !== planning || busy()) return;
    const clip = state.clip;
    try {
      const plan = await opts.server.plan(at.folder, at.name, toOptions(state.choices));
      if (mine === planning && clip === state.clip) set({ plan });
    } catch {
      // the server no longer has what it heard (a restart, a changed file): Find voice listens again
      if (mine === planning && clip === state.clip) set({ plan: null });
    }
  }

  async function follow(job: VoiceCutJob, clip: string): Promise<void> {
    const mine = ++watching;
    let j = job;
    for (;;) {
      if (mine !== watching) return;
      const here = clip === state.clip;
      set({ job: j, ...(here && j.plan ? { plan: j.plan } : {}) });
      if (j.phase === 'error') set({ error: j.error ?? j.message });
      if (j.phase === 'done' && j.kind === 'cut' && j.file) { if (here) set({ saved: j.file }); opts.onSaved?.(j.file); }
      if (!voiceCutBusy(j)) return;
      await sleep(pollMs);
      if (mine !== watching) return;
      try { j = await opts.server.job(j.id); } catch (e) { set({ job: null, error: say(e) }); return; }
    }
  }

  async function start(kind: 'scan' | 'cut'): Promise<void> {
    const at = splitPath(state.clip);
    if (!at) { set({ error: 'Pick a clip first.' }); return; }
    if (busy()) return;
    planning++;
    set({ error: '', saved: null });
    const clip = state.clip;
    try {
      await follow(await opts.server[kind](at.folder, at.name, toOptions(state.choices)), clip);
    } catch (e) { set({ error: say(e) }); }
  }

  const setClip = (clip: string) => {
    if (clip === state.clip) return;
    planning++;
    set({ clip, plan: null, error: '', saved: null, play: null });
  };

  return {
    get: () => state,
    subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    show(clip) {
      set({ open: true });
      if (clip !== undefined) setClip(clip);
    },
    close() { set({ open: false, play: null }); },
    setClip,
    setDefaults(c) {
      if (c.buffer === defaults.buffer && c.mergeGap === defaults.mergeGap && c.sensitivity === defaults.sensitivity) return;
      defaults = c;
      choices();
      void replan();
    },
    set(key, value) {
      const v = clampChoice(key, value, state.choices[key]);
      if (v === state.choices[key]) return;
      moved = { ...moved, [key]: v };
      choices();
      void replan();
    },
    reset() {
      if (!Object.keys(moved).length) return;
      moved = {};
      choices();
      void replan();
    },
    async check() {
      try { set({ status: await opts.server.status() }); } catch (e) { set({ error: say(e) }); }
    },
    async setup() {
      if (state.getting) return;
      set({ getting: true, error: '' });
      try { set({ status: await opts.server.setup(), getting: false }); } catch (e) { set({ getting: false, error: say(e) }); }
    },
    preview: () => start('scan'),
    run: () => start('cut'),
    async stop() {
      const j = state.job;
      if (!j || !busy()) return;
      try { await opts.server.stop(j.id); } catch (e) { set({ error: say(e) }); }
    },
    playSection(section) {
      if (!state.plan?.segments[section - 1]) return false;
      set({ open: true, play: { section, n: (state.play?.n ?? 0) + 1 } });
      return true;
    },
    busy,
  };
}

/* ---------- the upload queue ---------- */

/** What the queue needs from a picked file (a browser File is one). */
export interface UploadSource { size: number; slice(start: number, end: number): unknown }

export interface UploadAnswer { id: string; offset: number; done?: boolean; chunkSize?: number; resumed?: boolean; file?: FileRow }

/** The server, as the queue sees it. A failure is thrown with `status` (0 = the connection) and, when known, `offset`. */
export interface Transport {
  start(folder: string, name: string, size: number, onExists: string): Promise<UploadAnswer>;
  status(uid: string): Promise<UploadAnswer>;
  send(uid: string, offset: number, piece: unknown, onProgress: (sent: number) => void, signal: AbortSignal): Promise<UploadAnswer>;
  cancel(uid: string): Promise<unknown>;
}

export interface UploaderOptions {
  transport: Transport;
  /** how many uploads run at a time, read whenever one could start */
  parallel: () => number;
  /** what happens to a name that is taken, read when an upload starts */
  onExists: () => string;
  /** a finished file (the page reads its lists again) */
  onDone?: (file: FileRow | undefined, view: UploadView) => void;
  now?: () => number;
  /** waits before another try; tests pass one that doesn't */
  sleep?: (ms: number) => Promise<void>;
}

export interface Uploader {
  list(): UploadView[];
  subscribe(l: () => void): () => void;
  /** Queue files. One already in the queue and not finished is left alone; an unfinished one from before carries on. */
  add(files: { file: UploadSource; folder: string; name: string }[]): number;
  /** Uploads the server still holds from before (a closed tab, a reload): shown until their file is picked again. */
  setUnfinished(rows: { id: string; folder: string; name: string; size: number; offset: number }[]): void;
  pause(key: string): void;
  resume(key: string): void;
  cancel(key: string): void;
  pauseAll(): void;
  resumeAll(): void;
  clearFinished(): void;
  /** The connection is back: tries waiting on a timer go now. */
  wake(): void;
  busy(): boolean;
}

interface Item { view: UploadView; file: UploadSource | null; uid: string; ctrl: AbortController | null; poke: (() => void) | null }

const DEFAULT_CHUNK = 8 * 1024 * 1024;
const statusOf = (e: unknown): number => (typeof (e as { status?: unknown })?.status === 'number' ? (e as { status: number }).status : 0);
const isAbort = (e: unknown): boolean => (e as { name?: string })?.name === 'AbortError';

/**
 * The upload queue. Each file is started (or picked up) on the server and sent piece by piece from the offset the
 * server names. A piece that fails for the connection's sake is tried again by itself, later each time, after asking
 * the server where the upload stands, so nothing is sent twice and nothing is lost; after MAX_ATTEMPTS tries in a row
 * it stops and waits for Retry. Pause keeps what arrived; Cancel drops it on the server too.
 */
export function createUploader(opts: UploaderOptions): Uploader {
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const items = new Map<string, Item>();
  const listeners = new Set<() => void>();
  let snapshot: UploadView[] = [];
  const emit = () => { snapshot = [...items.values()].map((i) => i.view); for (const l of listeners) l(); };
  const patch = (it: Item, p: Partial<UploadView>) => { it.view = { ...it.view, ...p }; emit(); };

  const pump = () => {
    for (const key of startable([...items.values()].map((i) => i.view), opts.parallel())) { const it = items.get(key); if (it) void run(it); }
  };

  async function run(it: Item): Promise<void> {
    const file = it.file;
    if (!file) return;
    const ctrl = new AbortController();
    it.ctrl = ctrl;
    it.uid = ''; // always ask the server first: it answers where this upload stands and the piece size
    const { folder, name, size } = it.view;
    patch(it, { state: 'sending', error: undefined, attempt: 0 });
    let offset = 0;
    let chunk = DEFAULT_CHUNK;
    let attempt = 0;
    const finish = (a: UploadAnswer) => {
      patch(it, { state: 'done', sent: size, speed: 0, savedAs: a.file?.name ?? name, error: undefined });
      opts.onDone?.(a.file, it.view);
    };
    try {
      for (;;) {
        if (ctrl.signal.aborted) return;
        try {
          if (!it.uid) {
            const a = await opts.transport.start(folder, name, size, opts.onExists());
            if (ctrl.signal.aborted) return;
            if (a.done) { finish(a); return; }
            it.uid = a.id;
            offset = a.offset;
            chunk = a.chunkSize && a.chunkSize > 0 ? a.chunkSize : DEFAULT_CHUNK;
            patch(it, { sent: offset, resumed: offset > 0 || it.view.resumed });
          }
          const from = offset;
          const end = Math.min(size, from + chunk);
          const t0 = now();
          const a = await opts.transport.send(it.uid, from, file.slice(from, end), (sent) => {
            if (!ctrl.signal.aborted) patch(it, { sent: Math.min(size, from + sent), state: 'sending' });
          }, ctrl.signal);
          if (ctrl.signal.aborted) return;
          attempt = 0;
          offset = a.offset;
          patch(it, { sent: offset, speed: smoothSpeed(it.view.speed, end - from, now() - t0), state: 'sending', error: undefined, attempt: 0 });
          if (a.done) { finish(a); return; }
          if (end === from) { patch(it, { state: 'failed', error: 'Every byte arrived but the server did not finish the file. Try it again.', speed: 0 }); return; }
        } catch (e) {
          if (isAbort(e) || ctrl.signal.aborted) return;
          const status = statusOf(e);
          const message = (e as Error)?.message || 'It stopped.';
          const wants = (e as { offset?: unknown })?.offset;
          // the server names the byte it wants: go on from there, nothing is sent twice
          if (status === 409 && typeof wants === 'number' && it.uid) { offset = wants; patch(it, { sent: offset }); continue; }
          // the upload is no longer there (cleared after days, or the console lost it): start it again
          if (status === 404 && it.uid) { it.uid = ''; if (++attempt <= MAX_ATTEMPTS) continue; }
          if (!isRetryable(status) || ++attempt > MAX_ATTEMPTS) { patch(it, { state: 'failed', error: message, speed: 0, attempt }); return; }
          patch(it, { state: 'retrying', error: message, speed: 0, attempt });
          await Promise.race([sleep(retryDelayMs(attempt)), new Promise<void>((r) => { it.poke = r; })]);
          it.poke = null;
          if (ctrl.signal.aborted) return;
          if (it.uid) {
            try { offset = (await opts.transport.status(it.uid)).offset; patch(it, { sent: offset }); } catch (e2) { if (statusOf(e2) === 404) it.uid = ''; }
          }
        }
      }
    } finally {
      if (it.ctrl === ctrl) it.ctrl = null;
      pump();
    }
  }

  const stop = (it: Item, state: UploadState) => {
    const ctrl = it.ctrl;
    it.ctrl = null;
    patch(it, { state, speed: 0 });
    ctrl?.abort();
    it.poke?.();
  };
  const live = (s: UploadState) => s === 'waiting' || s === 'sending' || s === 'retrying';

  return {
    list: () => snapshot,
    subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    add(files) {
      let n = 0;
      for (const f of files) {
        const key = uploadKey(f.folder, f.name, f.file.size);
        const old = items.get(key);
        if (old && (live(old.view.state) || old.view.state === 'paused')) continue;
        items.delete(key);
        items.set(key, {
          file: f.file, uid: '', ctrl: null, poke: null,
          view: { key, folder: f.folder, name: f.name, size: f.file.size, sent: old?.view.state === 'orphan' ? old.view.sent : 0, state: 'waiting', speed: 0, attempt: 0, resumed: old?.view.state === 'orphan' },
        });
        n++;
      }
      if (n) { emit(); pump(); }
      return n;
    },
    setUnfinished(rows) {
      const seen = new Set<string>();
      for (const r of rows) {
        const key = uploadKey(r.folder, r.name, r.size);
        seen.add(key);
        const old = items.get(key);
        if (old && old.view.state !== 'orphan') continue;
        items.set(key, { file: null, uid: r.id, ctrl: null, poke: null, view: { key, folder: r.folder, name: r.name, size: r.size, sent: r.offset, state: 'orphan', speed: 0, attempt: 0 } });
      }
      for (const [key, it] of items) if (it.view.state === 'orphan' && !seen.has(key)) items.delete(key);
      emit();
    },
    pause(key) { const it = items.get(key); if (it && live(it.view.state)) stop(it, 'paused'); pump(); },
    resume(key) {
      const it = items.get(key);
      if (it && it.file && (it.view.state === 'paused' || it.view.state === 'failed')) { patch(it, { state: 'waiting', error: undefined, attempt: 0 }); pump(); }
    },
    cancel(key) {
      const it = items.get(key);
      if (!it || it.view.state === 'done' || it.view.state === 'cancelled') return;
      const uid = it.uid;
      const orphan = it.view.state === 'orphan';
      stop(it, 'cancelled');
      if (orphan) { items.delete(key); emit(); }
      if (uid) void opts.transport.cancel(uid).catch(() => undefined);
      pump();
    },
    pauseAll() { for (const it of items.values()) if (live(it.view.state)) stop(it, 'paused'); },
    resumeAll() {
      for (const it of items.values()) if (it.file && (it.view.state === 'paused' || it.view.state === 'failed')) it.view = { ...it.view, state: 'waiting', error: undefined, attempt: 0 };
      emit(); pump();
    },
    clearFinished() { for (const [key, it] of items) if (it.view.state === 'done' || it.view.state === 'cancelled') items.delete(key); emit(); },
    wake() { for (const it of items.values()) it.poke?.(); },
    busy: () => [...items.values()].some((i) => live(i.view.state)),
  };
}
