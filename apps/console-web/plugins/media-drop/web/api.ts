/**
 * Media Drop: the client of this plugin's server routes (/api/plugins/media-drop/) and the page's shared state.
 *
 *   server   folders, files, uploads still arriving, totals; rename, delete, new folder
 *   pieces   one piece of a file sent with its progress reported as it goes (sendPiece)
 *   media    where a thumbnail or a player reads a file from (mediaSource)
 *   voiceCut the Voice Cut routes: what it needs, listen (scan), the plan, cut and join, a job, stop
 *   voiceClean  Voice Clean's presets (voiceclean.ts createVoiceClean on the voiceclean/presets routes): it follows the
 *            tools store, so picking a preset fills the tool's settings and a run can keep them under a name; and the
 *            routes behind the Configure voice cut dialog's waveform (the clip's loudness, the parts a run keeps,
 *            30 seconds of the result)
 *   captions Captions' presets (the same store, on the captions/presets routes) and the picture of the Configure
 *            captions dialog: a frame of the video with a caption drawn on it by the server
 *   tools    the tools routes (the list, run, a job, stop) and the one tools store behind the Tools tab and the Run tool
 *            menu (tools.ts createTools); it lives outside the page, so a run carries on while another screen shows
 *   page     the small store behind the page: which folder shows, what is previewed, when to read again, and the
 *            requests actions send it (open a picker), so a button, a menu item and a remote command do the same thing
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useRuntime } from '@console/axf/react';
import { embedUrlFull } from '@console/axf/core/engines/embed';
import { getToken } from '@console/api';
import { pluginApi } from '@console/plugins';
import {
  FOLDER, KEYS, TITLE, VIEW_ID, filePath, readRefusal, readSettings, readVoiceCutDefaults,
  type FileRow, type FolderRow, type Kind, type MediaDropSettings, type VoiceCutChoices, type VoiceCutJob, type VoiceCutOptions, type VoiceCutPlan, type VoiceCutStatus,
} from './core';
import { createTools, type MediaTool, type ToolJob, type ToolValue, type ToolsState } from './tools';
import { TOOL_ID as CAPTIONS_ID } from './captions';
import { createVoiceClean, type Preset, type PresetSettings, type SetupJob, type SetupPlan, type VoiceCutSetupServer } from './voiceclean';

const api = pluginApi(FOLDER, TITLE);
const url = (path: string): string => `/api/plugins/${FOLDER}/${path.replace(/^\/+/, '')}`;
const q = (params: Record<string, string | number | boolean>): string => new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();

export interface Storage { folders: number; files: number; bytes: number; uploads: number; free: number; path: string }
export interface Status { ok: boolean; name: string; version: string; parts: Record<string, boolean>; storage: Storage }
export interface ServerUpload { id: string; folder: string; name: string; size: number; offset: number; done: boolean; chunkSize?: number; maxChunk?: number; touched?: string; resumed?: boolean; file?: FileRow }

export const getStatus = (): Promise<Status> => api.call<Status>('status');
export const listFolders = async (): Promise<FolderRow[]> => (await api.call<{ folders: FolderRow[] }>('folders')).folders ?? [];
/** The files of one folder, or of every folder when none is named. */
export const listFiles = async (folder: string): Promise<FileRow[]> => (await api.call<{ files: FileRow[] }>(`files?${q({ folder, deep: !folder })}`)).files ?? [];
export const listUploads = async (): Promise<ServerUpload[]> => (await api.call<{ uploads: ServerUpload[] }>('uploads')).uploads ?? [];
export const createFolder = (folder: string) => api.post<{ folder: string; created: boolean }>('folders', { folder });
export const deleteFolder = (folder: string, recursive: boolean) => api.del<{ deleted: boolean; files: number }>(`folders?${q({ folder, recursive })}`);
export const renameFile = (folder: string, name: string, to: string) => api.post<{ file: FileRow }>('files/rename', { folder, name, to });
export const deleteFile = (folder: string, name: string) => api.del<{ deleted: boolean }>(`files?${q({ folder, name })}`);
export const downloadFile = (f: Pick<FileRow, 'folder' | 'name'>) => api.download(`files/download?${q({ folder: f.folder, name: f.name })}`, f.name);
export const startUpload = (folder: string, name: string, size: number, onExists: string) => api.post<ServerUpload>('uploads', { folder, name, size, onExists });
export const uploadStatus = (uid: string) => api.call<ServerUpload>(`uploads/${uid}`);
export const cancelUpload = (uid: string) => api.del<{ cancelled: boolean }>(`uploads/${uid}`);

/** A refused or failed piece: the status (0 = the connection), the server's sentence and the offset it wants, if it said. */
export class PieceError extends Error {
  constructor(message: string, readonly status: number, readonly offset?: number) { super(message); this.name = 'PieceError'; }
}

/**
 * Send one piece. `onProgress` gets the bytes of this piece sent so far, so the bar moves inside a piece too (a piece is
 * several megabytes: a phone on a slow connection would otherwise sit still for a minute). Aborting the signal stops it.
 */
export function sendPiece(uid: string, offset: number, piece: Blob, onProgress: (sent: number) => void, signal: AbortSignal): Promise<ServerUpload> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url(`uploads/${uid}?${q({ offset })}`));
    const token = getToken();
    if (token) xhr.setRequestHeader('authorization', `Bearer ${token}`);
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    xhr.responseType = 'text';
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    const stop = () => xhr.abort();
    signal.addEventListener('abort', stop, { once: true });
    const settle = (fn: () => void) => { signal.removeEventListener('abort', stop); fn(); };
    xhr.onabort = () => settle(() => reject(new DOMException('The upload was stopped.', 'AbortError')));
    xhr.onerror = () => settle(() => reject(new PieceError('The connection dropped.', 0)));
    xhr.ontimeout = () => settle(() => reject(new PieceError('The connection timed out.', 0)));
    xhr.onload = () => settle(() => {
      let body: unknown = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* not JSON: a proxy's error page */ }
      if (xhr.status >= 200 && xhr.status < 300 && body) { resolve(body as ServerUpload); return; }
      const r = readRefusal(xhr.status, body);
      reject(new PieceError(r.message, xhr.status, r.offset));
    });
    if (signal.aborted) { stop(); return; }
    xhr.send(piece);
  });
}

/* ---------- media: where a thumbnail or a player reads a file from ---------- */

/** The file's own address: playable and seekable (Range requests), for a browser the console knows by its session. */
export const inlineUrl = (f: Pick<FileRow, 'folder' | 'name'>): string => url(`files/download?${q({ folder: f.folder, name: f.name, inline: true })}`);

let session: Promise<boolean> | null = null;
/**
 * True when the console knows this browser without the token (a signed-in session): an <img> or <video> can then read
 * the file's address directly, which is what makes thumbnails cheap and long videos seekable. Asked once.
 */
export function hasSession(): Promise<boolean> {
  return (session ??= fetch(url('status'), { credentials: 'same-origin', cache: 'no-store' }).then((r) => r.ok && !r.redirected, () => false));
}

/** Largest file fetched whole for a thumbnail, and for a player, when only the token gets the file. */
export const BLOB_THUMB_MAX = 24 * 1024 * 1024;
export const BLOB_PLAY_MAX = 512 * 1024 * 1024;

/**
 * A source for a media element: the file's address with a session, else the file fetched with the token and handed
 * over as an object URL (up to `max` bytes; `null` = too big for that, download it instead). `release` frees it.
 */
export async function mediaSource(f: FileRow, max: number): Promise<{ src: string; release: () => void } | null> {
  if (await hasSession()) return { src: inlineUrl(f), release: () => {} };
  if (f.size > max) return null;
  const blob = await api.blob(`files/download?${q({ folder: f.folder, name: f.name, inline: true })}`);
  const src = URL.createObjectURL(blob);
  return { src, release: () => URL.revokeObjectURL(src) };
}

export type Source = { src: string; state: 'loading' | 'ready' | 'too-big' | 'failed' | 'off' };

/** A media element's source for a file, read while `on` and let go of afterwards. */
export function useSource(file: FileRow | null, max: number, on: boolean): Source {
  const [got, setGot] = useState<Source>({ src: '', state: 'off' });
  const key = file ? `${filePath(file.folder, file.name)}:${file.size}:${file.modified}` : '';
  useEffect(() => {
    if (!file || !on) { setGot({ src: '', state: 'off' }); return; }
    let gone = false;
    let release = () => {};
    setGot({ src: '', state: 'loading' });
    mediaSource(file, max).then((m) => {
      if (gone) { m?.release(); return; }
      if (!m) { setGot({ src: '', state: 'too-big' }); return; }
      release = m.release;
      setGot({ src: m.src, state: 'ready' });
    }, () => { if (!gone) setGot({ src: '', state: 'failed' }); });
    return () => { gone = true; release(); };
  }, [key, max, on]); // eslint-disable-line react-hooks/exhaustive-deps
  return got;
}

/* ---------- Voice Cut ---------- */

export const voiceCutApi = {
  status: () => api.call<VoiceCutStatus>('voicecut/status'),
  setup: () => api.post<VoiceCutStatus & { got: string[] }>('voicecut/setup', {}),
  scan: (folder: string, name: string, o: VoiceCutOptions) => api.post<VoiceCutJob>('voicecut/scan', { folder, name, ...o }),
  plan: (folder: string, name: string, o: VoiceCutOptions) => api.post<VoiceCutPlan>('voicecut/plan', { folder, name, ...o }),
  cut: (folder: string, name: string, o: VoiceCutOptions) => api.post<VoiceCutJob>('voicecut/cut', { folder, name, ...o }),
  job: (id: string) => api.call<VoiceCutJob>(`voicecut/jobs/${encodeURIComponent(id)}`),
  stop: (id: string) => api.del<{ stopping: boolean }>(`voicecut/jobs/${encodeURIComponent(id)}`),
};

/* ---------- tools ---------- */

export const toolsApi = {
  list: async (): Promise<MediaTool[]> => (await api.call<{ tools: MediaTool[] }>('tools')).tools ?? [],
  run: (tool: string, folder: string, name: string, settings: Record<string, ToolValue>) => api.post<ToolJob>('tools/run', { tool, folder, name, settings }),
  job: (id: string) => api.call<ToolJob>(`tools/jobs/${encodeURIComponent(id)}`),
  stop: (id: string) => api.del<{ stopping: boolean }>(`tools/jobs/${encodeURIComponent(id)}`),
};

/** Voice Clean's presets: its settings kept under a name (server/voiceclean.py). */
export const voiceCleanApi = {
  presets: async (): Promise<Preset[]> => (await api.call<{ presets: Preset[] }>('voiceclean/presets')).presets ?? [],
  save: (name: string, settings: PresetSettings) => api.post<{ preset: Preset; presets: Preset[] }>('voiceclean/presets', { name, settings }),
  remove: (name: string) => api.del<{ deleted: string; presets: Preset[] }>(`voiceclean/presets?${q({ name })}`),
  rename: (name: string, to: string) => api.post<{ preset: Preset; presets: Preset[] }>('voiceclean/presets/rename', { name, to }),
  setDefault: (name: string) => api.post<{ default: string; presets: Preset[] }>('voiceclean/presets/default', { name }),
};

/** What the Configure voice cut dialog's waveform asks the server (voiceclean.ts createVoiceCutSetup). */
export const voiceCutSetupApi: VoiceCutSetupServer = {
  wave: (folder, name) => api.post<{ peaks: number[]; duration: number }>('voiceclean/wave', { folder, name }),
  // the listen is Voice Cut's own (what it hears is kept on the server); the parts are planned afterwards, with every setting
  scan: (folder, name) => api.post<SetupJob>('voicecut/scan', { folder, name }),
  scanJob: (id) => api.call<SetupJob>(`voicecut/jobs/${encodeURIComponent(id)}`),
  plan: (folder, name, settings) => api.post<SetupPlan>('voiceclean/plan', { folder, name, settings }),
  preview: (folder, name, settings, start) => api.post<SetupJob>('voiceclean/preview', { folder, name, settings, start }),
  previewJob: (id) => api.call<SetupJob>(`voiceclean/preview/${encodeURIComponent(id)}`),
  stopPreview: (id) => api.del<{ stopping: boolean }>(`voiceclean/preview/${encodeURIComponent(id)}`),
  previewSound: async (id) => {
    const src = URL.createObjectURL(await api.blob(`voiceclean/preview/${encodeURIComponent(id)}/audio`));
    return { src, release: () => URL.revokeObjectURL(src) };
  },
};

/** Captions' presets, and the picture of its dialog (server/captions.py). */
export const captionsApi = {
  presets: async (): Promise<Preset[]> => (await api.call<{ presets: Preset[] }>('captions/presets')).presets ?? [],
  save: (name: string, settings: PresetSettings) => api.post<{ preset: Preset; presets: Preset[] }>('captions/presets', { name, settings }),
  remove: (name: string) => api.del<{ deleted: string; presets: Preset[] }>(`captions/presets?${q({ name })}`),
  rename: (name: string, to: string) => api.post<{ preset: Preset; presets: Preset[] }>('captions/presets/rename', { name, to }),
  setDefault: (name: string) => api.post<{ default: string; presets: Preset[] }>('captions/presets/default', { name }),
  /** A frame of the clip with a caption drawn on it the way a run with these settings would: a PNG. */
  preview: (folder: string, name: string, settings: PresetSettings, at: number | null, text: string) => api.blob('captions/preview', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ folder, name, settings, ...(at === null ? {} : { at }), ...(text ? { text } : {}) }),
  }),
};

/** The files the page lists right now: what a right-click on a file card and a command naming a file are answered from. */
let listed: FileRow[] = [];
export const listedFiles = (): FileRow[] => listed;
export const setListedFiles = (files: FileRow[]): void => { listed = files; };

/* ---------- by itself, in its own browser tab ---------- */

/** The page mode marker's host name for a tab Brett opened himself (embed@1 page mode: one page, no console around it). */
export const STANDALONE_HOST = 'standalone';
const PAGE = `view:${VIEW_ID}`;

/** The address of Media Drop by itself: this console, showing only this page (bookmark it, or add it to the home screen). */
export const standaloneUrl = (): string => embedUrlFull(`${location.origin}${location.pathname}`, STANDALONE_HOST, { page: PAGE });
/** True when this page is showing by itself. */
export const isStandalone = (embedded: { page?: string | null } | null | undefined): boolean => embedded?.page === PAGE;
export const openStandalone = (): void => { window.open(standaloneUrl(), '_blank', 'noopener'); };

/* ---------- the page's store ---------- */

export type Picker = 'files' | 'photos' | 'camera';
export interface PageState {
  /** the folder shown and uploaded to; '' = every folder (uploads then go to the default one) */
  folder: string;
  /** "folder/name" of the file in the preview, or '' */
  preview: string;
  /** counts up whenever the lists should be read again */
  tick: number;
  /** a picker an action asked for; the page opens it and clears this */
  pick: { kind: Picker; n: number } | null;
  /** true while the new-folder field shows */
  naming: boolean;
  /** what the new-folder field holds */
  newFolder: string;
  /** the Find field: words a file's name or folder must hold */
  query: string;
  /** the Show filter: one kind of file, or '' for everything */
  kind: Kind | '';
  /** "folder/name" of the file whose new-name field shows, or '' */
  renaming: string;
}

let state: PageState = { folder: '', preview: '', tick: 0, pick: null, naming: false, newFolder: '', query: '', kind: '', renaming: '' };
const listeners = new Set<() => void>();
const set = (patch: Partial<PageState>) => { state = { ...state, ...patch }; for (const l of listeners) l(); };

export const page = {
  get: (): PageState => state,
  subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  setFolder: (folder: string) => set({ folder }),
  setPreview: (path: string) => set({ preview: path }),
  refresh: () => set({ tick: state.tick + 1 }),
  pick: (kind: Picker) => set({ pick: { kind, n: (state.pick?.n ?? 0) + 1 } }),
  clearPick: () => set({ pick: null }),
  setNaming: (naming: boolean) => set(naming ? { naming } : { naming, newFolder: '' }),
  setNewFolder: (newFolder: string) => set({ newFolder }),
  setQuery: (query: string) => set({ query }),
  setKind: (kind: Kind | '') => set({ kind }),
  showEverything: () => set({ query: '', kind: '' }),
  setRenaming: (path: string) => set({ renaming: path }),
};

export const usePage = (): PageState => useSyncExternalStore(page.subscribe, page.get);

/** The one tools store: the list from the server, the tab, the tool and the file picked, this run's settings, its job. */
export const tools = createTools({ server: toolsApi, onSaved: () => page.refresh() });
export const useTools = (): ToolsState => useSyncExternalStore(tools.subscribe, tools.get);

/** Voice Clean's presets on that store: picking one in the tool's Preset setting fills the others, and save / remove keep or delete one. */
export const voiceClean = createVoiceClean({ tools, server: voiceCleanApi });
/** Captions' presets on the same store, the same way. */
export const captionPresets = createVoiceClean({ tools, server: captionsApi, toolId: CAPTIONS_ID, toolName: 'Captions' });

/** The upload and list choices and the numbers Voice Cut starts from, live: a change in Settings shows on the page at once. */
export function useMediaDropSettings(): MediaDropSettings & { voiceCut: VoiceCutChoices } {
  const rt = useRuntime();
  const [, setTick] = useState(0);
  useEffect(() => {
    const offs = Object.values(KEYS).map((k) => rt.settings.onChange(k, () => setTick((t) => t + 1)));
    return () => offs.forEach((off) => off());
  }, [rt]);
  const get = (k: string): unknown => { try { return rt.settings.get(k); } catch { return undefined; } };
  return { ...readSettings(get), voiceCut: readVoiceCutDefaults(get) };
}
