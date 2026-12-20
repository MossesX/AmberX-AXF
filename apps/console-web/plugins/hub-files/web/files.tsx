/**
 * File storage for James's hub (`view:mcp-files`): upload files of any size from the phone or the browser in resumable
 * pieces, then see, rename, sort, search, download and delete them, with the storage line (used of the quota) and a
 * warning before it is full. Server: server/files.py (/api/plugins/hub-files/files/…).
 *
 *   uploads   one queue for the whole console (uploads carry on while another screen shows); a dropped connection is
 *             retried by itself and goes on from the byte the server has; picking the same file again after a reload
 *             or a closed tab carries on where it stopped
 *   files     the list, searched by name and sorted (newest, oldest, name, largest, smallest)
 *   storage   used of the quota, a warning from the warning point, uploads refused once it would be full
 *   settings  the quota and the warning point (Settings → Plugins → MCP servers → File storage), kept on the server
 *
 * Framework controls and engine classes only (Button, TextField, SelectField, Container, Meter, Note; fx-row,
 * fx-stack), token-driven, phone first. Every button is a console-control@1 target by itself, every field one this page
 * registers (`setting:mcpfiles.<id>`), and every action is a command by name (`function:mcpfiles.<x>`, registerFilesActions).
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type DragEvent } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { Button, Container, Meter, Note, SelectField, TextField, useControlTargets, useRuntime, type ControlTargetDef } from '@console/axf/react';
import { EmptyState, LoadingSkeleton } from '@console/emptyState';
import { getToken } from '@console/api';
import { pluginApi } from '@console/plugins';

export const FILES_VIEW = 'mcp-files';
export const FILES_TITLE = 'Files';
const FOLDER = 'hub-files';
const api = pluginApi(FOLDER, 'File storage', { tokenHome: 'Home → Console token' });
const q = (params: Record<string, string | number | boolean>): string => new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
const say = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

/* ---------- the server ---------- */

export const SORTS = ['newest', 'oldest', 'name', 'largest', 'smallest'] as const;
export type Sort = (typeof SORTS)[number];
const SORT_LABELS: Record<Sort, string> = { newest: 'Newest first', oldest: 'Oldest first', name: 'Name A to Z', largest: 'Largest first', smallest: 'Smallest first' };

export interface FileRow { name: string; size: number; modified: string; type: string }
export interface Storage { files: number; stored: number; pending: number; used: number; quota: number; warnPercent: number; left: number | null; level: 'ok' | 'warn' | 'full'; free: number }
export interface FilesSettings { quotaBytes: number; warnPercent: number }
interface ServerUpload { id: string; name: string; size: number; offset: number; done: boolean; chunkSize?: number; maxChunk?: number; resumed?: boolean; file?: FileRow }

export const filesApi = {
  list: (query: string, sort: Sort) => api.call<{ files: FileRow[]; storage: Storage }>(`files?${q({ q: query, sort })}`),
  storage: () => api.call<Storage>('files/storage'),
  rename: (name: string, to: string) => api.post<{ file: FileRow }>('files/rename', { name, to }),
  remove: (name: string) => api.del<{ deleted: boolean }>(`files/one?${q({ name })}`),
  download: (name: string) => api.download(`files/download?${q({ name })}`, name),
  uploads: async () => (await api.call<{ uploads: ServerUpload[] }>('files/uploads')).uploads ?? [],
  start: (name: string, size: number) => api.post<ServerUpload>('files/uploads', { name, size }),
  cancel: (uid: string) => api.del<{ cancelled: boolean }>(`files/uploads/${uid}`),
  settings: () => api.call<FilesSettings>('files/settings'),
  saveSettings: (s: Partial<FilesSettings>) => api.put<FilesSettings>('files/settings', s),
};

class PieceError extends Error {
  constructor(message: string, readonly status: number, readonly offset?: number) { super(message); this.name = 'PieceError'; }
}

/** One piece, with progress as it goes (a piece is megabytes: the bar must move inside it on a slow phone link). */
function sendPiece(uid: string, offset: number, piece: Blob, onProgress: (sent: number) => void, signal: AbortSignal): Promise<ServerUpload | null> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `/api/plugins/${FOLDER}/files/uploads/${uid}?${q({ offset })}`);
    const token = getToken();
    if (token) xhr.setRequestHeader('authorization', `Bearer ${token}`);
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    const stop = () => xhr.abort();
    signal.addEventListener('abort', stop, { once: true });
    const settle = (fn: () => void) => { signal.removeEventListener('abort', stop); fn(); };
    xhr.onabort = () => settle(() => reject(new DOMException('Stopped.', 'AbortError')));
    xhr.onerror = () => settle(() => reject(new PieceError('The connection dropped.', 0)));
    xhr.ontimeout = () => settle(() => reject(new PieceError('The connection timed out.', 0)));
    xhr.onload = () => settle(() => {
      let body: unknown = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* a proxy's error page */ }
      if (xhr.status >= 200 && xhr.status < 300) { resolve(body as ServerUpload | null); return; }
      const d = (body as { detail?: unknown } | null)?.detail;
      const msg = typeof d === 'string' ? d : typeof (d as { message?: unknown })?.message === 'string' ? (d as { message: string }).message : `The server answered ${xhr.status}.`;
      const off = typeof (d as { offset?: unknown })?.offset === 'number' ? (d as { offset: number }).offset : undefined;
      reject(new PieceError(msg, xhr.status, off));
    });
    if (signal.aborted) { stop(); return; }
    xhr.send(piece);
  });
}

/* ---------- the page's store: what shows, and when to read again ---------- */

interface PageState { query: string; sort: Sort; tick: number; pickN: number; renaming: string }
let pageState: PageState = { query: '', sort: 'newest', tick: 0, pickN: 0, renaming: '' };
const pageListeners = new Set<() => void>();
const setPage = (patch: Partial<PageState>) => { pageState = { ...pageState, ...patch }; for (const l of pageListeners) l(); };
export const filesPage = {
  get: (): PageState => pageState,
  subscribe: (l: () => void) => { pageListeners.add(l); return () => { pageListeners.delete(l); }; },
  setQuery: (query: string) => setPage({ query }),
  setSort: (sort: Sort) => setPage({ sort }),
  refresh: () => setPage({ tick: pageState.tick + 1 }),
  pick: () => setPage({ pickN: pageState.pickN + 1 }),
  setRenaming: (renaming: string) => setPage({ renaming }),
};
const usePage = (): PageState => useSyncExternalStore(filesPage.subscribe, filesPage.get);

/* ---------- the upload queue (one for the console, outside the page) ---------- */

type UpState = 'waiting' | 'sending' | 'retrying' | 'paused' | 'failed' | 'done' | 'cancelled';
export interface UploadView { key: string; name: string; size: number; sent: number; state: UpState; error: string }
interface UpItem extends UploadView { file: File; uid: string; ctl: AbortController | null; tries: number }

const RETRY_MAX_MS = 30_000;
let items: UpItem[] = [];
let snapshot: UploadView[] = [];
const upListeners = new Set<() => void>();
const publish = () => { snapshot = items.map(({ key, name, size, sent, state, error }) => ({ key, name, size, sent, state, error })); for (const l of upListeners) l(); };
let running = false;
let onRefused: (message: string) => void = () => {};

async function sendOne(it: UpItem): Promise<void> {
  it.state = 'sending'; it.error = ''; publish();
  const ctl = new AbortController();
  it.ctl = ctl;
  try {
    let up = await filesApi.start(it.name, it.size);
    it.uid = up.id;
    let offset = up.offset;
    const chunk = Math.max(1, Math.min(up.chunkSize ?? 8 * 1024 * 1024, up.maxChunk ?? Infinity));
    while (!up.done && offset < it.size) {
      it.sent = offset; publish();
      try {
        const got = await sendPiece(it.uid, offset, it.file.slice(offset, Math.min(it.size, offset + chunk)), (n) => { it.sent = offset + n; publish(); }, ctl.signal);
        if (!got) { offset = (await filesApi.start(it.name, it.size)).offset; continue; }
        up = got; offset = got.offset; it.tries = 0;
        if (it.state === 'retrying') { it.state = 'sending'; publish(); }
      } catch (e) {
        if (e instanceof PieceError && e.status === 409 && e.offset !== undefined) { offset = e.offset; continue; }
        if (e instanceof PieceError && e.status === 0) {
          // the connection dropped: wait, ask the server where it stands, go on from there
          it.state = 'retrying'; it.tries += 1; it.error = e.message; publish();
          await new Promise((r) => setTimeout(r, Math.min(RETRY_MAX_MS, 1000 * 2 ** Math.min(it.tries, 5))));
          if (ctl.signal.aborted) throw new DOMException('Stopped.', 'AbortError');
          try { offset = (await filesApi.start(it.name, it.size)).offset; } catch { /* still down: the next piece tries again */ }
          continue;
        }
        throw e;
      }
    }
    it.sent = it.size; it.state = 'done'; publish();
    filesPage.refresh();
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') { if ((it.state as UpState) !== 'cancelled') it.state = 'paused'; publish(); return; }
    it.state = 'failed'; it.error = say(e, 'The upload failed.'); publish();
    if ((e as { status?: number })?.status === 507) onRefused(it.error);
  } finally { it.ctl = null; }
}

async function run(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (let it = items.find((x) => x.state === 'waiting'); it; it = items.find((x) => x.state === 'waiting')) await sendOne(it);
  } finally { running = false; }
}

export const uploader = {
  subscribe: (l: () => void) => { upListeners.add(l); return () => { upListeners.delete(l); }; },
  list: (): UploadView[] => snapshot,
  setOnRefused: (fn: (message: string) => void) => { onRefused = fn; },
  add(files: Iterable<File>): number {
    let n = 0;
    for (const file of files) {
      const key = `${file.name}:${file.size}:${file.lastModified}`;
      const had = items.find((x) => x.key === key);
      if (had && had.state !== 'done' && had.state !== 'cancelled') { if (had.state !== 'sending') had.state = 'waiting'; continue; }
      items = [...items.filter((x) => x.key !== key), { key, name: file.name, size: file.size, sent: 0, state: 'waiting', error: '', file, uid: '', ctl: null, tries: 0 }];
      n += 1;
    }
    publish(); void run();
    return n;
  },
  pause(key: string) { const it = items.find((x) => x.key === key); if (!it) return; if (it.state === 'waiting') { it.state = 'paused'; publish(); } it.ctl?.abort(); },
  resume(key: string) { const it = items.find((x) => x.key === key); if (it && (it.state === 'paused' || it.state === 'failed')) { it.state = 'waiting'; publish(); void run(); } },
  async cancel(key: string) {
    const it = items.find((x) => x.key === key);
    if (!it) return;
    it.state = 'cancelled'; it.ctl?.abort(); publish();
    if (it.uid) await filesApi.cancel(it.uid).catch(() => undefined);
    filesPage.refresh();
  },
  pauseAll() { for (const it of items) if (it.state === 'waiting' || it.state === 'sending' || it.state === 'retrying') uploader.pause(it.key); },
  resumeAll() { for (const it of items) if (it.state === 'paused' || it.state === 'failed') it.state = 'waiting'; publish(); void run(); },
  clearFinished() { items = items.filter((x) => x.state !== 'done' && x.state !== 'cancelled'); publish(); },
  wake() { for (const it of items) if (it.state === 'retrying') it.ctl?.abort(); uploader.resumeAll(); },
};
if (typeof window !== 'undefined') window.addEventListener('online', () => uploader.resumeAll());
const useUploads = (): UploadView[] => useSyncExternalStore(uploader.subscribe, uploader.list);

/* ---------- words ---------- */

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 1024) return `${Math.max(0, Math.round(n || 0))} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024; let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
const formatWhen = (iso: string): string => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(); };
export const sortNamed = (word: string): Sort | null => {
  const w = word.trim().toLowerCase();
  return (SORTS as readonly string[]).includes(w) ? (w as Sort) : w === 'biggest' ? 'largest' : w === 'a-z' || w === 'az' ? 'name' : null;
};
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'file';
const STATE_LABELS: Record<UpState, string> = { waiting: 'Waiting', sending: 'Sending', retrying: 'Connection dropped, trying again', paused: 'Paused', failed: 'Failed', done: 'Uploaded', cancelled: 'Cancelled' };

/* ---------- commands: what buttons, menus, voice and remote callers run ---------- */

export async function renameFile(rt: AxfRuntime, name: string, to: string): Promise<boolean> {
  const n = to.trim();
  if (!n || n === name) return false;
  try { await filesApi.rename(name, n); rt.toast(`${name} is now ${n}.`, 'success', FILES_TITLE); filesPage.setRenaming(''); filesPage.refresh(); return true; } catch (e) { rt.toast(say(e, 'The rename failed.'), 'danger', FILES_TITLE); return false; }
}
export async function deleteFile(rt: AxfRuntime, name: string): Promise<boolean> {
  try { await filesApi.remove(name); rt.toast(`${name} is deleted.`, 'success', FILES_TITLE); filesPage.refresh(); return true; } catch (e) { rt.toast(say(e, 'The delete failed.'), 'danger', FILES_TITLE); return false; }
}
export function downloadFile(rt: AxfRuntime, name: string): Promise<void> {
  return filesApi.download(name).then(() => undefined, (e: unknown) => rt.toast(say(e, 'The download failed.'), 'danger', FILES_TITLE));
}

/** Every action of the page by name (`function:mcpfiles.<x>`); a file name may hold a colon, so the parts are joined. */
export function registerFilesActions(rt: AxfRuntime): void {
  const open = () => rt.navigate(FILES_VIEW);
  uploader.setOnRefused((m) => rt.toast(m, 'warning', FILES_TITLE));
  rt.actions.register('mcpfiles.open', open, { label: 'Open Files', effect: 'navigate' });
  rt.actions.register('mcpfiles.upload', () => { open(); filesPage.pick(); }, { label: 'Files: choose files to upload', effect: 'navigate' });
  rt.actions.register('mcpfiles.refresh', () => filesPage.refresh(), { label: 'Files: read the list again', effect: 'read' });
  rt.actions.register('mcpfiles.find', ([...parts]) => { filesPage.setQuery(parts.join(':')); open(); }, { label: 'Files: find files by name (the words; none clears it)', params: true, effect: 'navigate' });
  rt.actions.register('mcpfiles.order', ([word = '']) => {
    const s = sortNamed(word);
    if (!s) { rt.toast(`Order takes ${SORTS.join(', ')}, not "${word}".`, 'warning', FILES_TITLE); return; }
    filesPage.setSort(s); open();
  }, { label: 'Files: order the list (newest, oldest, name, largest or smallest)', params: true, effect: 'navigate' });
  rt.actions.register('mcpfiles.file-download', ([...parts]) => void downloadFile(rt, parts.join(':')), { label: 'Files: download a file (its name)', params: true, effect: 'read' });
  rt.actions.register('mcpfiles.file-rename', ([name = '', ...to]) => {
    if (!to.join(':').trim()) { rt.toast('Give the file\'s name, then its new name.', 'warning', FILES_TITLE); return; }
    void renameFile(rt, name, to.join(':'));
  }, { label: 'Files: rename a file (its name, then the new name)', params: true, effect: 'write' });
  rt.actions.register('mcpfiles.file-delete', ([...parts]) => void deleteFile(rt, parts.join(':')), { label: 'Files: delete a file (its name)', params: true, effect: 'destructive' });
  rt.actions.register('mcpfiles.pause-all', () => uploader.pauseAll(), { label: 'Files: pause every upload', effect: 'write' });
  rt.actions.register('mcpfiles.resume-all', () => uploader.resumeAll(), { label: 'Files: carry on with every paused or failed upload', effect: 'write' });
  rt.actions.register('mcpfiles.tidy-finished', () => uploader.clearFinished(), { label: 'Files: clear finished uploads from the list', effect: 'write' });
  rt.actions.register('mcpfiles.upload-cancel', ([...parts]) => {
    const name = parts.join(':');
    const u = uploader.list().find((x) => x.name === name && x.state !== 'done' && x.state !== 'cancelled');
    if (!u) { rt.toast(`No upload of ${name || '(none given)'} is under way.`, 'warning', FILES_TITLE); return; }
    void uploader.cancel(u.key);
  }, { label: 'Files: cancel one upload (its file name)', params: true, effect: 'destructive' });
  rt.actions.register('mcpfiles.settings', () => rt.dispatch('settings.open:hub-files'), { label: 'Open File storage settings', effect: 'navigate' });
}

/* ---------- fields as console-control targets ---------- */

function fieldTarget(id: string, label: string, get: () => unknown, set: (v: string) => string | void, options?: () => string[]): ControlTargetDef {
  return {
    address: `setting:mcpfiles.${id}`, kind: 'setting', label, detail: `${FILES_TITLE} · ${options ? 'Choice' : 'Field'}`, icon: options ? 'list' : 'edit',
    keywords: ['files', 'file storage', id], can: ['state', 'set', 'focus'],
    get, set: (v) => set(String(v ?? '').trim()) || undefined,
    state: () => ({ type: options ? 'choice' : 'text', ...(options ? { options: options() } : {}) }),
  };
}

/* ---------- the storage line ---------- */

function StorageLine({ s }: { s: Storage }) {
  const pct = s.quota ? Math.min(100, (s.used / s.quota) * 100) : 0;
  return (
    <div className="fx-stack fx-stack--xs" data-axf-target="panel:mcpfiles.storage">
      <div className="fx-row fx-row--between fx-row--wrap">
        <span className="fx-small">{s.files} file{s.files === 1 ? '' : 's'} · {formatBytes(s.used)}{s.quota ? ` of ${formatBytes(s.quota)}` : ' (no quota)'}</span>
        {s.quota > 0 && <span className="fx-small fx-muted">{formatBytes(s.left ?? 0)} left</span>}
      </div>
      {s.quota > 0 && <Meter value={pct} done={false} label={`Storage used: ${Math.round(pct)}%`} />}
      {s.level === 'warn' && <Note tone="warning">Storage is {Math.round(pct)}% full. Delete files you no longer need, or raise the quota in settings, before uploads stop.</Note>}
      {s.level === 'full' && <Note tone="danger">Storage is full: new uploads are refused until files are deleted or the quota is raised.</Note>}
    </div>
  );
}

/* ---------- one upload, one file ---------- */

function UploadRow({ u }: { u: UploadView }) {
  const id = slug(u.key);
  const live = u.state === 'waiting' || u.state === 'sending' || u.state === 'retrying';
  const pct = u.size ? (u.sent / u.size) * 100 : 100;
  return (
    <li className="fx-stack fx-stack--xs">
      <div className="fx-row fx-row--between fx-row--wrap">
        <strong className="fx-small">{u.name}</strong>
        <span className="fx-small fx-muted">{STATE_LABELS[u.state]} · {formatBytes(u.sent)} of {formatBytes(u.size)}</span>
      </div>
      <Meter value={pct} active={u.state === 'sending'} done={u.state === 'done'} small label={`${u.name}: ${Math.round(pct)}%`} />
      {u.error && u.state !== 'done' && <span className="fx-small fx-muted">{u.error}</span>}
      {u.state !== 'done' && u.state !== 'cancelled' && (
        <div className="fx-row fx-row--tight fx-row--wrap">
          {live && <Button size="sm" icon="pause" id={`mcpfiles-pause-${id}`} aria-label={`Pause ${u.name}`} onClick={() => uploader.pause(u.key)}>Pause</Button>}
          {!live && <Button size="sm" icon="play" id={`mcpfiles-resume-${id}`} aria-label={`Carry on with ${u.name}`} onClick={() => uploader.resume(u.key)}>{u.state === 'failed' ? 'Try again' : 'Carry on'}</Button>}
          <Button size="sm" tone="quiet" icon="x" id={`mcpfiles-cancel-${id}`} aria-label={`Cancel ${u.name}`} confirm={u.sent > 0 ? `Cancel ${u.name}? What arrived so far is dropped.` : undefined} onClick={() => void uploader.cancel(u.key)}>Cancel</Button>
        </div>
      )}
    </li>
  );
}

function FileItem({ f }: { f: FileRow }) {
  const rt = useRuntime();
  const p = usePage();
  const id = slug(f.name);
  const renaming = p.renaming === f.name;
  const [to, setTo] = useState(f.name);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (renaming) setTo(f.name); }, [renaming, f.name]);
  useControlTargets(renaming ? [fieldTarget(`rename-${id}`, `New name for ${f.name}`, () => to, (v) => setTo(v))] : [], `${id}:${renaming}`);
  const save = async () => { setBusy(true); await renameFile(rt, f.name, to); setBusy(false); };
  return (
    <li className="fx-stack fx-stack--xs" data-axf-target={`row:mcpfiles/${id}`}>
      <div className="fx-row fx-row--between fx-row--wrap">
        <strong>{f.name}</strong>
        <span className="fx-small fx-muted">{formatBytes(f.size)} · {formatWhen(f.modified)}</span>
      </div>
      {renaming ? (
        <div className="fx-stack fx-stack--xs">
          <TextField label={`New name for ${f.name}`} value={to} onChange={setTo} autoFocus disabled={busy} />
          <div className="fx-row fx-row--tight fx-row--wrap">
            <Button size="sm" tone="primary" icon="check" id={`mcpfiles-rename-save-${id}`} busy={busy} disabled={!to.trim() || to.trim() === f.name} onClick={() => void save()}>Save name</Button>
            <Button size="sm" icon="x" id={`mcpfiles-rename-cancel-${id}`} onClick={() => filesPage.setRenaming('')}>Keep the old name</Button>
          </div>
        </div>
      ) : (
        <div className="fx-row fx-row--tight fx-row--wrap">
          <Button size="sm" icon="download" id={`mcpfiles-download-${id}`} aria-label={`Download ${f.name}`} onClick={() => void downloadFile(rt, f.name)}>Download</Button>
          <Button size="sm" icon="edit" id={`mcpfiles-rename-${id}`} aria-label={`Rename ${f.name}`} onClick={() => filesPage.setRenaming(f.name)}>Rename</Button>
          <Button size="sm" tone="danger" icon="trash" id={`mcpfiles-delete-${id}`} aria-label={`Delete ${f.name}`} confirm={`Delete ${f.name}? It can't be brought back.`} onClick={() => void deleteFile(rt, f.name)}>Delete</Button>
        </div>
      )}
    </li>
  );
}

/* ---------- the page ---------- */

export function FilesPage() {
  const rt = useRuntime();
  const p = usePage();
  const uploads = useUploads();
  const [data, setData] = useState<{ files: FileRow[]; storage: Storage } | null>(null);
  const [error, setError] = useState('');
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement | null>(null);
  const seenPick = useRef(p.pickN);

  const load = useCallback(() => {
    filesApi.list(p.query, p.sort).then((d) => { setData(d); setError(''); }, (e: unknown) => setError(say(e, 'The file list couldn\'t be read.')));
  }, [p.query, p.sort]);
  useEffect(() => { load(); }, [load, p.tick]);
  useEffect(() => { if (p.pickN !== seenPick.current) { seenPick.current = p.pickN; input.current?.click(); } }, [p.pickN]);

  useControlTargets([
    fieldTarget('find', 'Find', () => p.query, (v) => filesPage.setQuery(v)),
    fieldTarget('order', 'Order', () => p.sort, (v) => { const s = sortNamed(v); if (!s) return `Order takes ${SORTS.join(', ')}`; filesPage.setSort(s); }, () => [...SORTS]),
  ], 'find|order');

  const add = (list: FileList | File[] | null) => {
    const files = [...(list ?? [])];
    if (!files.length) return;
    const st = data?.storage;
    const need = files.reduce((n, f) => n + f.size, 0);
    if (st?.quota && st.left !== null && need > st.left) rt.toast(`These files need ${formatBytes(need)} and ${formatBytes(st.left)} is left: some may be refused.`, 'warning', FILES_TITLE);
    uploader.add(files);
  };
  const drop = {
    onDragOver: (e: DragEvent) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } },
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); setOver(false); add(e.dataTransfer.files); },
  };

  const active = uploads.some((u) => u.state === 'waiting' || u.state === 'sending' || u.state === 'retrying');
  const stopped = uploads.some((u) => u.state === 'paused' || u.state === 'failed');
  const finished = uploads.some((u) => u.state === 'done' || u.state === 'cancelled');
  const full = data?.storage.level === 'full';

  return (
    <div className="fx-stack fx-stack--lg" {...drop} data-axf-target="panel:mcpfiles.page">
      <input ref={input} type="file" multiple hidden aria-label="Choose files to upload" onChange={(e) => { add(e.target.files); e.target.value = ''; }} />

      <Container title="Upload" icon="upload" actions={(
        <div className="fx-row fx-row--tight fx-row--wrap">
          {active && <Button size="sm" icon="pause" id="mcpfiles-pause-all" onClick={() => uploader.pauseAll()}>Pause all</Button>}
          {stopped && <Button size="sm" icon="play" id="mcpfiles-resume-all" onClick={() => uploader.resumeAll()}>Carry on with all</Button>}
          {finished && <Button size="sm" tone="quiet" icon="check" id="mcpfiles-tidy" onClick={() => uploader.clearFinished()}>Clear finished</Button>}
        </div>
      )}>
        <div className="fx-stack">
          <p className="fx-small fx-muted">{over ? 'Let go to upload these files.' : 'Any file, any size. Big files go up in pieces: if the connection drops it carries on by itself, and after a reload pick the same file again to go on where it stopped.'}</p>
          <div className="fx-row fx-row--wrap">
            <Button tone="primary" icon="upload" id="mcpfiles-choose" disabled={full} onClick={() => input.current?.click()}>Choose files</Button>
          </div>
          {uploads.length > 0 && <ul className="fx-stack">{uploads.map((u) => <UploadRow key={u.key} u={u} />)}</ul>}
        </div>
      </Container>

      <Container title={FILES_TITLE} icon="folder" actions={(
        <div className="fx-row fx-row--tight fx-row--wrap">
          <Button size="sm" icon="refresh" id="mcpfiles-refresh" onClick={() => filesPage.refresh()}>Refresh</Button>
        </div>
      )}>
        <div className="fx-stack">
          {error && <Note tone="danger">{error}</Note>}
          {data && <StorageLine s={data.storage} />}
          <div className="fx-row fx-row--wrap">
            <TextField label="Find" type="search" value={p.query} onChange={(v) => filesPage.setQuery(v)} placeholder="Words in the name" />
            <SelectField label="Order" value={p.sort} options={SORTS.map((s) => ({ value: s, label: SORT_LABELS[s] }))} onChange={(v) => filesPage.setSort(sortNamed(v) ?? 'newest')} />
          </div>
          {!data && !error && <LoadingSkeleton rows={3} label="Loading the files" />}
          {data && data.files.length === 0 && (
            <EmptyState icon="folder">{p.query ? `No file name holds "${p.query}".` : 'No files yet. Choose files above, or drop them on this page.'}</EmptyState>
          )}
          {data && data.files.length > 0 && <ul className="fx-stack">{data.files.map((f) => <FileItem key={f.name} f={f} />)}</ul>}
        </div>
      </Container>
    </div>
  );
}

/* ---------- settings: the quota and the warning point (kept on the server) ---------- */

const GB = 1024 ** 3;

export function FilesSettingsPanel() {
  const rt = useRuntime();
  const [saved, setSaved] = useState<FilesSettings | null>(null);
  const [quota, setQuota] = useState('');
  const [warn, setWarn] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    filesApi.settings().then((s) => { setSaved(s); setQuota(String(Math.round((s.quotaBytes / GB) * 100) / 100)); setWarn(String(s.warnPercent)); }, (e: unknown) => setError(say(e, 'The storage settings couldn\'t be read.')));
  }, []);
  const q = Number(quota); const w = Number(warn);
  const valid = quota.trim() !== '' && Number.isFinite(q) && q >= 0 && Number.isInteger(w) && w >= 1 && w <= 100;
  const save = async () => {
    setBusy(true);
    try { const s = await filesApi.saveSettings({ quotaBytes: Math.round(q * GB), warnPercent: w }); setSaved(s); rt.toast('Storage settings saved.', 'success', 'File storage'); filesPage.refresh(); } catch (e) { rt.toast(say(e, 'The storage settings couldn\'t be saved.'), 'danger', 'File storage'); }
    setBusy(false);
  };
  useControlTargets([
    fieldTarget('quota', 'Storage quota (GB)', () => quota, (v) => { if (!Number.isFinite(Number(v)) || Number(v) < 0) return 'The quota is a number of GB (0 = none)'; setQuota(v); }),
    fieldTarget('warn', 'Warn when this full (%)', () => warn, (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 100) return 'The warning point is 1 to 100'; setWarn(v); }),
  ], 'quota|warn');
  if (error) return <Note tone="danger">{error}</Note>;
  if (!saved) return <LoadingSkeleton rows={2} label="Loading the storage settings" />;
  return (
    <div className="fx-stack">
      <TextField label="Storage quota (GB)" type="number" value={quota} onChange={setQuota} hint="The most the uploaded files may take. 0 = no quota (only the disk's free space)." />
      <TextField label="Warn when this full (%)" type="number" value={warn} onChange={setWarn} hint="The Files page warns from this point, before uploads are refused." />
      <div className="fx-row fx-row--wrap">
        <Button tone="primary" icon="check" id="mcpfiles-settings-save" busy={busy} disabled={!valid} onClick={() => void save()}>Save storage settings</Button>
      </div>
    </div>
  );
}
