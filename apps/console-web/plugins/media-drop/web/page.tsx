/**
 * The Media Drop page (`view:media-drop`): get files to Claude from the phone or the computer.
 *
 *   drop zone   drag files or whole folders in, or pick them: any file, the phone's photos and videos, or the camera
 *   uploads     every file with its bar, speed and time left; pause, carry on, try again, cancel. A dropped connection
 *               is picked up by itself; an upload left unfinished (a closed tab) carries on when its file is picked again
 *   files       the folder's files as cards with thumbnails; play a video or a recording, look at a picture, download,
 *               copy the path Claude reads it at, rename, delete
 *   Voice Cut   the tool that cuts a clip down to its voice parts (voicecutPanel.tsx), opened from the toolbar or a clip
 *   tabs        Files (the drop zone and the files) and Tools (toolsPanel.tsx: every tool that works on a file, Media
 *               Drop's own and the ones other plugins added). A right-click or a long-press on a file opens its own
 *               menu (menu.ts fileMenu) with Run tool: the tools that take that file; the Tools button on a card opens it too
 *
 * The landing screen is what shows while the page loads and before anything was uploaded. The page also runs by itself
 * in its own browser tab (the console's page mode: only this page, no console around it; api.ts standaloneUrl), where the
 * settings gear opens the same settings interface as in the console. Framework controls and tokens only. Everything here
 * is a console-control@1 command: every button is a target by itself (`button:mediadrop-…`), every select, field and
 * slider is one the page registers (`setting:mediadrop.…`, commands.ts fieldTarget), the lists are grids with a row per
 * upload and per file, and the same things run as actions by name (index.tsx) for menus, voice and remote callers.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type ReactNode } from 'react';
import { Button, Chip, Container, Icon, Meter, Note, PageToolbar, SelectField, SkinScope, TabGroup, TextField, useControlTargets, usePublishPageState, useRuntime, useToolbarHandlers } from '@console/axf/react';
import { EmptyState, LoadingSkeleton } from '@console/emptyState';
import {
  BLOB_PLAY_MAX, BLOB_THUMB_MAX, isStandalone, openStandalone, getStatus, hasSession, listFiles, listFolders, listUploads, page, setListedFiles, tools,
  useMediaDropSettings, usePage, useSource, useTools, type Status,
} from './api';
import {
  ID, KEYS, KINDS, KIND_ICONS, KIND_LABELS, SORTS, SORT_LABELS, STATE_LABELS, TITLE, VIEW_ID, canPreview, cleanFolder, cleanName, filePath, filterFiles, folderChoices,
  formatBytes, formatWhen, kindCounts, kindNamed, kindOf, percent, progressLine, slug, sortFiles, sortNamed, totals, voiceCuttable, type FileRow, type FolderRow, type Kind, type Sort, type UploadView,
} from './core';
import { copyPath, download, field, fieldTarget, makeFolder, remove, removeFolder, rename, type FieldSpec } from './commands';
import { uploadConfig, uploader } from './uploader';
import { useVoiceCut, voiceCut } from './voicecut';
import { VoiceCutPanel } from './voicecutPanel';
import { FILE_CTX } from './menu';
import { toolsFor, type Tab } from './tools';
import { ToolsPanel } from './toolsPanel';
import './media-drop.css';

const useUploads = (): UploadView[] => useSyncExternalStore(uploader.subscribe, uploader.list);
const say = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

/* ---------- what was dropped: files, and folders with everything in them ---------- */

interface Dropped { file: File; sub: string }
interface Entry { isFile: boolean; isDirectory: boolean; name: string; file?: (ok: (f: File) => void, no: (e: unknown) => void) => void; createReader?: () => { readEntries: (ok: (list: Entry[]) => void, no: (e: unknown) => void) => void } }

async function walkEntry(entry: Entry, sub: string, out: Dropped[]): Promise<void> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File | null>((res) => entry.file!(res, () => res(null)));
    if (file) out.push({ file, sub });
    return;
  }
  if (!entry.isDirectory || !entry.createReader) return;
  const reader = entry.createReader();
  const inside = sub ? `${sub}/${entry.name}` : entry.name;
  for (;;) { // a reader hands a folder over in batches; an empty batch ends it
    const batch = await new Promise<Entry[]>((res) => reader.readEntries(res, () => res([])));
    if (!batch.length) break;
    for (const e of batch) await walkEntry(e, inside, out);
  }
}

/** The files of a drop; a dropped folder gives its files with the folders they sit in. Entries must be read at once. */
function readDrop(dt: DataTransfer): Promise<Dropped[]> {
  const entries = [...dt.items].filter((i) => i.kind === 'file').map((i) => (i as unknown as { webkitGetAsEntry?: () => Entry | null }).webkitGetAsEntry?.() ?? null);
  const plain = [...dt.files];
  if (!entries.length || entries.some((e) => !e)) return Promise.resolve(plain.map((file) => ({ file, sub: '' })));
  const out: Dropped[] = [];
  return Promise.all(entries.map((e) => walkEntry(e as Entry, '', out))).then(() => out);
}

/* ---------- media ---------- */

/** True once the element has come near the screen (thumbnails are only read then). */
function useSeen<T extends Element>(): [(el: T | null) => void, boolean] {
  const [seen, setSeen] = useState(false);
  const obs = useRef<IntersectionObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    obs.current?.disconnect();
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') { setSeen(true); return; }
    obs.current = new IntersectionObserver((rows) => { if (rows.some((r) => r.isIntersecting)) { setSeen(true); obs.current?.disconnect(); } }, { rootMargin: '200px' });
    obs.current.observe(el);
  }, []);
  return [ref, seen];
}

function Thumb({ file, thumbnails, session }: { file: FileRow; thumbnails: boolean; session: boolean }) {
  const kind = kindOf(file.type, file.name);
  const [ref, seen] = useSeen<HTMLDivElement>();
  // a picture is read as it is; a video's first frame only when the browser can read part of the file (a session)
  const wanted = thumbnails && seen && canPreview(file.type, file.name) && (kind === 'image' || (kind === 'video' && session));
  const s = useSource(file, BLOB_THUMB_MAX, wanted);
  // a file the browser can't draw after all (a format it doesn't know, a broken file) falls back to its icon
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [s.src]);
  const drawn = s.state === 'ready' && !broken;
  return (
    <div ref={ref} className={`axp-media-drop__thumb is-${kind}`} aria-hidden="true">
      {drawn && kind === 'image' && <img src={s.src} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} />}
      {drawn && kind === 'video' && <video src={`${s.src}#t=0.5`} preload="metadata" muted playsInline tabIndex={-1} onError={() => setBroken(true)} />}
      {!drawn && <Icon name={KIND_ICONS[kind]} size={28} />}
      {kind === 'video' && drawn && <span className="axp-media-drop__badge"><Icon name="play" size={14} /></span>}
    </div>
  );
}

function Preview({ file, onClose }: { file: FileRow; onClose: () => void }) {
  const rt = useRuntime();
  const kind = kindOf(file.type, file.name);
  const s = useSource(file, BLOB_PLAY_MAX, true);
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [file.folder, file.name]);
  return (
    <div ref={box} data-axf-target="panel:media-drop.preview">
      <Container title={file.name} icon={KIND_ICONS[kind]} className="axp-media-drop__preview" actions={(
        <div className="fx-row fx-row--tight fx-row--wrap">
          <Button size="sm" icon="download" id="mediadrop-preview-download" onClick={() => void download(rt, file)}>Download</Button>
          <Button size="sm" icon="copy" id="mediadrop-preview-copy-path" onClick={() => copyPath(rt, file)}>Copy path</Button>
          <Button size="sm" icon="x" id="mediadrop-preview-close" onClick={onClose}>Close preview</Button>
        </div>
      )}>
        <div className="axp-media-drop__stage">
          {s.state === 'loading' && <LoadingSkeleton rows={4} label={`Loading ${file.name}`} />}
          {s.state === 'ready' && kind === 'video' && <video key={s.src} src={s.src} controls autoPlay playsInline preload="metadata" aria-label={file.name} />}
          {s.state === 'ready' && kind === 'audio' && <audio key={s.src} src={s.src} controls autoPlay preload="metadata" aria-label={file.name} />}
          {s.state === 'ready' && kind === 'image' && <img src={s.src} alt={file.name} />}
          {s.state === 'too-big' && <Note tone="info">This file is {formatBytes(file.size)}: too big to play here with only the console token. Download it, or open the console signed in.</Note>}
          {s.state === 'failed' && <Note tone="danger">The file couldn't be read. It may have been moved or deleted: read the list again.</Note>}
        </div>
        <p className="fx-small fx-muted axp-media-drop__path">{file.folder} · {formatBytes(file.size)} · {formatWhen(file.modified)} · <code>{file.path}</code></p>
      </Container>
    </div>
  );
}

/* ---------- uploads ---------- */

const STATE_TONES: Partial<Record<UploadView['state'], 'accent' | 'success' | 'warning' | 'danger'>> = { sending: 'accent', done: 'success', retrying: 'warning', failed: 'danger', orphan: 'warning' };

function UploadRow({ u }: { u: UploadView }) {
  const id = slug(u.key);
  const live = u.state === 'waiting' || u.state === 'sending' || u.state === 'retrying';
  return (
    <li className={`axp-media-drop__upload is-${u.state}`} data-axf-target={`grid:mediadrop-uploads/row:${id}`}>
      <div className="axp-media-drop__upload-head">
        <span className="axp-media-drop__name" title={`${u.folder}/${u.name}`}>{u.name}</span>
        <Chip tone={STATE_TONES[u.state]}>{STATE_LABELS[u.state]}</Chip>
      </div>
      <Meter value={percent(u)} active={u.state === 'sending'} done={u.state === 'done'} label={`${u.name}: ${Math.round(percent(u))}%`} small />
      <div className="axp-media-drop__upload-foot">
        <span className="fx-small fx-muted" aria-live="off">{u.folder} · {progressLine(u)}</span>
        <span className="fx-row fx-row--tight">
          {live && <Button size="sm" icon="pause" id={`mediadrop-pause-${id}`} aria-label={`Pause ${u.name}`} onClick={() => uploader.pause(u.key)}>Pause</Button>}
          {u.state === 'paused' && <Button size="sm" icon="play" id={`mediadrop-resume-${id}`} aria-label={`Resume ${u.name}`} onClick={() => uploader.resume(u.key)}>Resume</Button>}
          {u.state === 'failed' && <Button size="sm" icon="refresh" tone="primary" id={`mediadrop-retry-${id}`} aria-label={`Try ${u.name} again`} onClick={() => uploader.resume(u.key)}>Try again</Button>}
          {u.state === 'orphan' && <Button size="sm" icon="upload" id={`mediadrop-pick-${id}`} aria-label={`Choose ${u.name} again to carry on`} onClick={() => { page.setFolder(u.folder); page.pick('files'); }}>Choose it again</Button>}
          {u.state !== 'done' && u.state !== 'cancelled' && (
            <Button size="sm" icon="x" tone="quiet" id={`mediadrop-cancel-${id}`} aria-label={`Cancel ${u.name}`} confirm={u.sent > 0 ? `Cancel ${u.name}? What arrived so far is dropped.` : undefined} onClick={() => uploader.cancel(u.key)}>Cancel</Button>
          )}
        </span>
      </div>
    </li>
  );
}

function Uploads({ uploads }: { uploads: UploadView[] }) {
  const t = totals(uploads);
  if (!uploads.length) return null;
  const running = t.active + t.waiting;
  const title = running ? `Uploading ${running} file${running === 1 ? '' : 's'} · ${Math.round(t.percent)}%` : t.failed || t.paused || t.unfinished ? 'Uploads waiting for you' : 'Uploads finished';
  return (
    <div data-axf-target="panel:media-drop.uploads">
      <Container title={title} icon="upload">
        {running > 0 && <Meter value={t.percent} active label={`All uploads: ${formatBytes(t.sent)} of ${formatBytes(t.size)}`} />}
        <ul className="axp-media-drop__uploads" aria-label="Uploads" data-axf-target="grid:mediadrop-uploads">{uploads.map((u) => <UploadRow key={u.key} u={u} />)}</ul>
      </Container>
    </div>
  );
}

/* ---------- files ---------- */

function FileCard({ file, thumbnails, session, previewing, renaming, hasTools }: { file: FileRow; thumbnails: boolean; session: boolean; previewing: boolean; renaming: boolean; hasTools: boolean }) {
  const rt = useRuntime();
  const path = filePath(file.folder, file.name);
  const id = slug(path);
  // which card shows its New name field is the page's (so the file's menu and a command open it too)
  const setRenaming = (on: boolean) => page.setRenaming(on ? path : '');
  const [name, setName] = useState(file.name);
  useEffect(() => { if (renaming) setName(file.name); }, [renaming, file.name]);
  const [busy, setBusy] = useState(false);
  const playable = canPreview(file.type, file.name);
  const kind = kindOf(file.type, file.name);
  const save = () => {
    if (cleanName(name) === file.name) { setRenaming(false); return; }
    setBusy(true);
    void rename(rt, file, name).then((now) => { if (now) setRenaming(false); }).finally(() => setBusy(false));
  };
  const del = () => { setBusy(true); void remove(rt, file).finally(() => setBusy(false)); };
  // the new-name field while it shows: `setting:mediadrop.rename-<file>` (the whole rename by name is mediadrop.file-rename)
  const label = `New name for ${file.name}`;
  useControlTargets(renaming ? [fieldTarget(field(`rename-${id}`, label, 'text', { get: () => name, set: (v) => setName(v), disabled: () => busy, keywords: ['rename', file.name] }))] : [], `${id}:${renaming}`);
  return (
    <li className={`axp-media-drop__file${previewing ? ' is-previewing' : ''}`} data-axf-target={`grid:mediadrop-files/row:${id}`} data-fx-ctx-target={FILE_CTX} data-fx-ctx-payload={path}>
      <Thumb file={file} thumbnails={thumbnails} session={session} />
      <div className="axp-media-drop__file-body">
        {renaming ? (
          <div className="fx-stack">
            <TextField label={label} value={name} onChange={setName} disabled={busy} />
            <div className="fx-row fx-row--tight">
              <Button size="sm" tone="primary" icon="check" id={`mediadrop-rename-save-${id}`} aria-label={`Save the new name of ${file.name}`} busy={busy} disabled={!name.trim()} onClick={save}>Save</Button>
              <Button size="sm" id={`mediadrop-rename-cancel-${id}`} aria-label={`Keep the name ${file.name}`} disabled={busy} onClick={() => { setRenaming(false); setName(file.name); }}>Cancel</Button>
            </div>
          </div>
        ) : (
          <>
            <span className="axp-media-drop__name" title={path}>{file.name}</span>
            <span className="fx-small fx-muted">{formatBytes(file.size)} · {formatWhen(file.modified)}</span>
            <span className="fx-small fx-muted axp-media-drop__where">{file.folder}</span>
            <div className="fx-row fx-row--tight fx-row--wrap axp-media-drop__actions">
              {playable && <Button size="sm" tone={previewing ? 'primary' : 'neutral'} icon={KIND_ICONS[kind]} id={`mediadrop-preview-${id}`} aria-label={`${kind === 'image' ? 'Look at' : 'Play'} ${file.name}`} aria-pressed={previewing} onClick={() => page.setPreview(previewing ? '' : path)}>{kind === 'image' ? 'View' : 'Play'}</Button>}
              <Button size="sm" icon="download" id={`mediadrop-download-${id}`} aria-label={`Download ${file.name}`} onClick={() => void download(rt, file)}>Get</Button>
              {voiceCuttable(file.type, file.name) && <Button size="sm" icon="cut" id={`mediadrop-voice-cut-${id}`} aria-label={`Voice Cut ${file.name}`} onClick={() => voiceCut.show(path)}>Voice Cut</Button>}
              {hasTools && <Button size="sm" icon="sliders" id={`mediadrop-tools-${id}`} aria-label={`Run a tool on ${file.name}`} aria-haspopup="menu" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); rt.openContext(r.left, r.bottom, FILE_CTX, path); }}>Tools</Button>}
              <Button size="sm" icon="copy" id={`mediadrop-copy-path-${id}`} aria-label={`Copy the path of ${file.name}`} onClick={() => copyPath(rt, file)}>Path</Button>
              <Button size="sm" icon="edit" id={`mediadrop-rename-${id}`} aria-label={`Rename ${file.name}`} onClick={() => { setName(file.name); setRenaming(true); }}>Rename</Button>
              <Button size="sm" tone="danger" icon="trash" id={`mediadrop-delete-${id}`} aria-label={`Delete ${file.name}`} busy={busy} confirm={`Delete ${file.name}? It can't be brought back.`} onClick={del}>Delete</Button>
            </div>
          </>
        )}
      </div>
    </li>
  );
}

/* ---------- the page ---------- */

interface Data { status: Status; folders: FolderRow[]; files: FileRow[] }

export function MediaDropPage() {
  const rt = useRuntime();
  const p = usePage();
  const s = useMediaDropSettings();
  const uploads = useUploads();
  const vc = useVoiceCut();
  const tl = useTools();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [session, setSession] = useState(false);
  const { query, kind, newFolder } = p;
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const inputs = { files: useRef<HTMLInputElement | null>(null), photos: useRef<HTMLInputElement | null>(null), camera: useRef<HTMLInputElement | null>(null) };

  // the queue reads the settings whenever an upload could start
  useEffect(() => { uploadConfig.parallel = s.parallel; uploadConfig.onExists = s.onExists; }, [s.parallel, s.onExists]);
  useEffect(() => { void hasSession().then(setSession); }, []);

  // read the lists: on open, after every finished upload or change, and when the console comes back into focus
  useEffect(() => {
    let gone = false;
    Promise.all([getStatus(), listFolders(), listFiles(p.folder), listUploads()]).then(([status, folders, files, unfinished]) => {
      if (gone) return;
      setData({ status, folders, files });
      setListedFiles(files);
      setError('');
      uploader.setUnfinished(unfinished);
    }, (e: unknown) => { if (!gone) setError(say(e, 'Media Drop\'s server can\'t be reached.')); });
    return () => { gone = true; };
  }, [p.folder, p.tick]);
  // the tools are read with the lists, so a tool whose plugin came or went shows (or is gone) on the next read
  useEffect(() => { void tools.load(); }, [p.tick]);
  useEffect(() => {
    const again = () => { if (document.visibilityState === 'visible') page.refresh(); };
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    return () => { window.removeEventListener('focus', again); document.removeEventListener('visibilitychange', again); };
  }, []);

  // closing the tab mid-upload asks first (what arrived is kept either way and carries on next time)
  const busy = uploads.some((u) => u.state === 'sending' || u.state === 'waiting' || u.state === 'retrying');
  useEffect(() => {
    if (!busy) return;
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [busy]);

  const target = p.folder || s.folder;
  const add = useCallback((dropped: Dropped[]) => {
    const list = dropped.filter((d) => d.file).map((d) => ({ file: d.file, folder: cleanFolder(d.sub ? `${target}/${d.sub}` : target) || target, name: cleanName(d.file.name) }));
    if (!list.length) return;
    const n = uploader.add(list);
    if (n) rt.toast(`${n} file${n === 1 ? '' : 's'} on ${n === 1 ? 'its' : 'their'} way to ${target}.`, 'info', TITLE);
    else rt.toast(list.length === 1 ? 'That file is already uploading.' : 'Those files are already uploading.', 'warning', TITLE);
  }, [rt, target]);

  // a picker asked for by a button, a menu item or a command
  useEffect(() => {
    if (!p.pick) return;
    inputs[p.pick.kind].current?.click();
    page.clearPick();
  }, [p.pick]); // eslint-disable-line react-hooks/exhaustive-deps
  const picked = (el: HTMLInputElement) => { if (el.files?.length) add([...el.files].map((file) => ({ file, sub: '' }))); el.value = ''; };

  const drag = {
    onDragEnter: (e: DragEvent) => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); depth.current++; setOver(true); },
    onDragOver: (e: DragEvent) => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; },
    onDragLeave: () => { depth.current = Math.max(0, depth.current - 1); if (!depth.current) setOver(false); },
    onDrop: (e: DragEvent) => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); depth.current = 0; setOver(false); void readDrop(e.dataTransfer).then(add); },
  };

  const current = data?.folders.find((f) => f.folder === p.folder);

  const folders = useMemo(() => folderChoices(data?.folders ?? [], s.folder), [data, s.folder]);
  const counts = useMemo(() => kindCounts(data?.files ?? []), [data]);
  const shown = useMemo(() => sortFiles(filterFiles(data?.files ?? [], query, kind), s.sort), [data, query, kind, s.sort]);
  const previewed = p.preview ? data?.files.find((f) => filePath(f.folder, f.name) === p.preview) ?? null : null;
  const storage = data?.status.storage;
  const landing = !!data && !storage?.files && !uploads.length;

  const tab: Tab = tl.tab;
  const onFiles = tab === 'files';
  // every select and field of the page by address (state reads it, set changes it): `setting:mediadrop.<id>`
  const listed = !!data && !landing && onFiles;
  const fields: FieldSpec[] = [
    ...(listed ? [
      field('folder', 'Folder', 'choice', { get: () => p.folder, options: () => ['', ...folders], keywords: ['show folder', 'every folder'],
        set: (v: string) => { const f = /^(every folder|everything|all)$/i.test(v) ? '' : cleanFolder(v); if (v && !/^(every folder|everything|all)$/i.test(v) && !folders.includes(f)) return `There is no folder ${v}`; page.setFolder(f); page.setPreview(''); } }),
      field('show', 'Show', 'choice', { get: () => kind, options: () => ['', ...KINDS], keywords: ['filter', 'kind', 'videos', 'audio', 'pictures'],
        set: (v: string) => { const k = kindNamed(v); if (k === null) return 'Show takes videos, audio, pictures, other or everything'; page.setKind(k); } }),
      field('order', 'Order', 'choice', { get: () => s.sort, options: () => [...SORTS], keywords: ['sort', 'newest', 'oldest', 'largest'],
        set: (v: string) => { const o = sortNamed(v); if (!o) return 'Order takes newest, oldest, name or largest'; rt.settings.set(KEYS.sort, o); } }),
      field('find', 'Find', 'text', { get: () => query, set: (v: string) => page.setQuery(v), keywords: ['search', 'filter', 'name'] }),
    ] : []),
    ...(data && p.naming && onFiles ? [field('folder-name', 'Folder name', 'text', { get: () => newFolder, set: (v: string) => page.setNewFolder(v), keywords: ['new folder'] })] : []),
  ];
  useControlTargets(fields.map(fieldTarget), fields.map((f) => f.id).join('|'));

  // the page toolbar (assets/toolbar/media-drop.json) shows the upload buttons only while they have something to do
  const t = totals(uploads);
  const standalone = isStandalone(rt.embedded);
  usePublishPageState(VIEW_ID, { uploading: t.active + t.waiting, stopped: t.paused + t.failed, finished: t.done, folder: p.folder, standalone });
  useToolbarHandlers(VIEW_ID, {
    'mediadrop.refresh': () => { page.refresh(); return { ok: true }; },
    'mediadrop.new-folder': () => { page.setNaming(true); return { ok: true }; },
    'mediadrop.voice-cut': () => { voiceCut.show(); return { ok: true }; },
    'mediadrop.open-tab': () => { openStandalone(); return { ok: true }; },
    'mediadrop.pause-all': () => { uploader.pauseAll(); return { ok: true }; },
    'mediadrop.resume-all': () => { uploader.resumeAll(); return { ok: true }; },
    'mediadrop.tidy-finished': () => { uploader.clearFinished(); return { ok: true }; },
  });

  const pickers: ReactNode = (
    <div className="fx-row fx-row--wrap axp-media-drop__pickers">
      <Button tone="primary" icon="upload" id="mediadrop-choose-files" onClick={() => page.pick('files')}>Choose files</Button>
      <Button icon="smartphone" id="mediadrop-photos-videos" onClick={() => page.pick('photos')}>Photos and videos</Button>
      <Button icon="eye" id="mediadrop-camera" onClick={() => page.pick('camera')}>Camera</Button>
    </div>
  );

  return (
    <SkinScope kind="plugin" id={ID} className="axp-media-drop" attrs={{ 'data-axf-target': `view:${VIEW_ID}` }}>
    <div className={`fx-stack fx-stack--lg axp-media-drop__page${over ? ' is-over' : ''}`} {...drag}>
      <header className="fx-pagehead">
        <div>
          <p className="fx-eyebrow">Media</p>
          <h1>{TITLE}</h1>
          <p className="fx-muted">Send clips and any other file from your phone or computer so Claude can use them.</p>
        </div>
        {storage && (
          <div className="fx-row fx-row--tight fx-row--wrap" data-axf-target="panel:media-drop.storage">
            <Chip>{storage.files} file{storage.files === 1 ? '' : 's'} · {formatBytes(storage.bytes)}</Chip>
            <Chip>{formatBytes(storage.free)} free</Chip>
          </div>
        )}
      </header>

      <input ref={inputs.files} type="file" multiple hidden aria-label="Choose files to upload" onChange={(e) => picked(e.target)} />
      <input ref={inputs.photos} type="file" multiple hidden accept="image/*,video/*" aria-label="Choose photos and videos to upload" onChange={(e) => picked(e.target)} />
      <input ref={inputs.camera} type="file" hidden accept="video/*,image/*" capture="environment" aria-label="Record with the camera and upload" onChange={(e) => picked(e.target)} />

      <PageToolbar view="media-drop" label={TITLE} fallback={(
        <div className="fx-row fx-row--tight fx-row--wrap" role="toolbar" aria-label={TITLE}>
          <Button size="sm" icon="refresh" id="refresh" onClick={() => page.refresh()}>Refresh</Button>
          <Button size="sm" icon="plus" id="new-folder" onClick={() => page.setNaming(true)}>New folder</Button>
          <Button size="sm" icon="cut" id="voice-cut" onClick={() => voiceCut.show()}>Voice Cut</Button>
          {!standalone && <Button size="sm" icon="external" id="open-tab" onClick={openStandalone}>Pop out to a tab</Button>}
          {t.active + t.waiting > 0 && <Button size="sm" icon="pause" id="pause-all" onClick={() => uploader.pauseAll()}>Pause all</Button>}
          {t.paused + t.failed > 0 && <Button size="sm" icon="play" id="resume-all" onClick={() => uploader.resumeAll()}>Resume all</Button>}
          {t.done > 0 && <Button size="sm" icon="check" id="tidy-finished" onClick={() => uploader.clearFinished()}>Clear finished</Button>}
        </div>
      )} />

      {error && <Note tone="danger">{error} <Button size="sm" icon="refresh" id="mediadrop-read-again" onClick={() => page.refresh()}>Read again</Button></Note>}
      {!data && !error && (
        <section className="axp-media-drop__zone is-landing" aria-label="Loading Media Drop" aria-busy="true">
          <Icon name="upload" size={40} />
          <h2 className="axp-media-drop__zone-title">Getting your files</h2>
          <LoadingSkeleton rows={3} label="Loading Media Drop" />
        </section>
      )}

      {data && (
        <TabGroup<Tab> id="media-drop.tabs" label="Media Drop sections" value={tab} onChange={(v) => tools.setTab(v)} tabs={[
          { value: 'files', label: 'Files', icon: 'folder', badge: storage?.files ?? 0 },
          { value: 'tools', label: 'Tools', icon: 'sliders', badge: tl.tools.length },
        ]} />
      )}

      {data && onFiles && (
        <section className={`axp-media-drop__zone${landing ? ' is-landing' : ''}`} aria-label="Upload" data-axf-target="panel:media-drop.drop-zone">
          <Icon name="upload" size={landing ? 40 : 24} />
          {landing ? (
            <>
              <h2 className="axp-media-drop__zone-title">Drop your first clip here</h2>
              <p className="fx-muted">Any file, any size. Big ones go up in pieces, so a dropped connection or a closed tab only pauses them: they carry on where they stopped. Claude reads what lands here straight from the server.</p>
            </>
          ) : (
            <p className="axp-media-drop__zone-title">{over ? `Let go to upload to ${target}` : 'Drop files or folders anywhere on this page'}</p>
          )}
          {pickers}
          <p className="fx-small fx-muted">Uploads go to <strong>{target}</strong>{p.folder ? '' : ' (the default folder)'}.</p>
        </section>
      )}

      <Uploads uploads={uploads} />

      {data && !onFiles && <ToolsPanel files={data.files} />}

      {data && vc.open && <VoiceCutPanel files={data.files} defaults={s.voiceCut} />}

      {previewed && <Preview file={previewed} onClose={() => page.setPreview('')} />}

      {data && landing && p.naming && onFiles && (
        <div className="fx-row fx-row--wrap axp-media-drop__newfolder">
          <TextField label="Folder name" value={newFolder} onChange={page.setNewFolder} placeholder="clips/december" hint="A slash makes a folder inside a folder." />
          <Button size="sm" tone="primary" icon="check" id="mediadrop-new-folder-make" disabled={!newFolder.trim()} onClick={() => void makeFolder(rt, newFolder)}>Make folder</Button>
          <Button size="sm" id="mediadrop-new-folder-cancel" onClick={() => page.setNaming(false)}>Cancel</Button>
        </div>
      )}

      {data && !landing && onFiles && (
        <div data-axf-target="panel:media-drop.files">
          <Container title={p.folder ? `Files in ${p.folder}` : 'Files'} icon="folder" actions={p.folder ? (
            <Button size="sm" tone="danger" icon="trash" id="mediadrop-delete-folder" confirm={`Delete the folder ${p.folder}${current?.files ? ` and the ${current.files} file${current.files === 1 ? '' : 's'} in it` : ''}? It can't be brought back.`} onClick={() => void removeFolder(rt, p.folder)}>Delete folder</Button>
          ) : undefined}>
            {p.naming && (
              <div className="fx-row fx-row--wrap axp-media-drop__newfolder">
                <TextField label="Folder name" value={newFolder} onChange={page.setNewFolder} placeholder="clips/december" hint="A slash makes a folder inside a folder." />
                <Button size="sm" tone="primary" icon="check" id="mediadrop-new-folder-make" disabled={!newFolder.trim()} onClick={() => void makeFolder(rt, newFolder)}>Make folder</Button>
                <Button size="sm" id="mediadrop-new-folder-cancel" onClick={() => page.setNaming(false)}>Cancel</Button>
              </div>
            )}
            <div className="axp-media-drop__filters">
              <SelectField label="Folder" value={p.folder} empty="Every folder" options={folders.map((f) => ({ value: f, label: f }))} onChange={(v) => { page.setFolder(v); page.setPreview(''); }} />
              <SelectField label="Show" value={kind} empty={`Everything (${data.files.length})`} options={KINDS.filter((k) => counts[k]).map((k) => ({ value: k, label: `${KIND_LABELS[k]} (${counts[k]})` }))} onChange={(v) => page.setKind(v as Kind | '')} />
              <SelectField label="Order" value={s.sort} options={SORTS.map((v) => ({ value: v, label: SORT_LABELS[v] }))} onChange={(v) => rt.settings.set(KEYS.sort, v as Sort)} />
              <TextField label="Find" value={query} onChange={page.setQuery} placeholder="Name or folder" />
            </div>
            {shown.length ? (
              <ul className="axp-media-drop__files" aria-label="Files" data-axf-target="grid:mediadrop-files">
                {shown.map((f) => <FileCard key={`${filePath(f.folder, f.name)}:${f.modified}`} file={f} thumbnails={s.thumbnails} session={session} previewing={p.preview === filePath(f.folder, f.name)} renaming={p.renaming === filePath(f.folder, f.name)} hasTools={toolsFor(tl.tools, f).length > 0} />)}
              </ul>
            ) : data.files.length ? (
              <EmptyState icon="search" compact action={{ label: 'Show everything', icon: 'x', onClick: () => page.showEverything() }}>Nothing here matches.</EmptyState>
            ) : (
              <EmptyState icon="folder" compact action={{ label: 'Choose files', icon: 'upload', onClick: () => page.pick('files') }}>{p.folder ? `${p.folder} is empty.` : 'No files yet.'}</EmptyState>
            )}
          </Container>
        </div>
      )}
    </div>
    </SkinScope>
  );
}
