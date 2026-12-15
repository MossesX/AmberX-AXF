/**
 * The Media Drop page (`view:media-drop`): get files to Claude from the phone or the computer.
 *
 *   drop zone   drag files or whole folders in, or pick them: any file, the phone's photos and videos, or the camera
 *   uploads     every file with its bar, speed and time left; pause, carry on, try again, cancel. A dropped connection
 *               is picked up by itself; an upload left unfinished (a closed tab) carries on when its file is picked again
 *   files       the folder's files as cards with thumbnails; play a video or a recording, look at a picture, download,
 *               copy the path Claude reads it at, rename, delete
 *
 * The landing screen is what shows while the page loads and before anything was uploaded. The page also runs by itself
 * in its own browser tab (the console's page mode: only this page, no console around it; api.ts standaloneUrl), where the
 * settings gear opens the same settings interface as in the console. Framework controls and tokens only: every button is
 * a console-control target by itself, and the same things run as actions (index.tsx) for menus, voice and remote callers.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type ReactNode } from 'react';
import { Button, Chip, Container, Icon, Meter, Note, PageToolbar, SelectField, SkinScope, TextField, usePublishPageState, useRuntime, useToolbarHandlers } from '@console/axf/react';
import { EmptyState, LoadingSkeleton } from '@console/emptyState';
import {
  BLOB_PLAY_MAX, BLOB_THUMB_MAX, isStandalone, openStandalone, createFolder, deleteFile, deleteFolder, downloadFile, getStatus, hasSession, listFiles, listFolders, listUploads, mediaSource, page,
  renameFile, useMediaDropSettings, usePage, type Status,
} from './api';
import {
  ID, KEYS, KINDS, KIND_ICONS, KIND_LABELS, SORTS, SORT_LABELS, STATE_LABELS, TITLE, VIEW_ID, canPreview, cleanFolder, cleanName, filePath, filterFiles, folderChoices,
  formatBytes, formatWhen, kindCounts, kindOf, percent, progressLine, slug, sortFiles, totals, type FileRow, type FolderRow, type Kind, type Sort, type UploadView,
} from './core';
import { uploadConfig, uploader } from './uploader';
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

function useSource(file: FileRow | null, max: number, on: boolean): { src: string; state: 'loading' | 'ready' | 'too-big' | 'failed' | 'off' } {
  const [got, setGot] = useState<{ src: string; state: 'loading' | 'ready' | 'too-big' | 'failed' | 'off' }>({ src: '', state: 'off' });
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
  const copy = () => { void navigator.clipboard?.writeText(file.path).then(() => rt.toast('The path Claude reads it at is copied.', 'success', TITLE), () => rt.toast(file.path, 'info', 'Path')); };
  return (
    <div ref={box} data-axf-target="panel:media-drop.preview">
      <Container title={file.name} icon={KIND_ICONS[kind]} className="axp-media-drop__preview" actions={(
        <div className="fx-row fx-row--tight fx-row--wrap">
          <Button size="sm" icon="download" id="media-drop-preview-download" onClick={() => void downloadFile(file)}>Download</Button>
          <Button size="sm" icon="copy" id="media-drop-preview-copy-path" onClick={copy}>Copy path</Button>
          <Button size="sm" icon="x" id="media-drop-preview-close" onClick={onClose}>Close preview</Button>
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
    <li className={`axp-media-drop__upload is-${u.state}`} data-axf-target={`row:media-drop-upload-${id}`}>
      <div className="axp-media-drop__upload-head">
        <span className="axp-media-drop__name" title={`${u.folder}/${u.name}`}>{u.name}</span>
        <Chip tone={STATE_TONES[u.state]}>{STATE_LABELS[u.state]}</Chip>
      </div>
      <Meter value={percent(u)} active={u.state === 'sending'} done={u.state === 'done'} label={`${u.name}: ${Math.round(percent(u))}%`} small />
      <div className="axp-media-drop__upload-foot">
        <span className="fx-small fx-muted" aria-live="off">{u.folder} · {progressLine(u)}</span>
        <span className="fx-row fx-row--tight">
          {live && <Button size="sm" icon="pause" id={`media-drop-pause-${id}`} aria-label={`Pause ${u.name}`} onClick={() => uploader.pause(u.key)}>Pause</Button>}
          {u.state === 'paused' && <Button size="sm" icon="play" id={`media-drop-resume-${id}`} aria-label={`Resume ${u.name}`} onClick={() => uploader.resume(u.key)}>Resume</Button>}
          {u.state === 'failed' && <Button size="sm" icon="refresh" tone="primary" id={`media-drop-retry-${id}`} aria-label={`Try ${u.name} again`} onClick={() => uploader.resume(u.key)}>Try again</Button>}
          {u.state === 'orphan' && <Button size="sm" icon="upload" id={`media-drop-pick-${id}`} aria-label={`Choose ${u.name} again to carry on`} onClick={() => { page.setFolder(u.folder); page.pick('files'); }}>Choose it again</Button>}
          {u.state !== 'done' && u.state !== 'cancelled' && (
            <Button size="sm" icon="x" tone="quiet" id={`media-drop-cancel-${id}`} aria-label={`Cancel ${u.name}`} confirm={u.sent > 0 ? `Cancel ${u.name}? What arrived so far is dropped.` : undefined} onClick={() => uploader.cancel(u.key)}>Cancel</Button>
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
        <ul className="axp-media-drop__uploads" aria-label="Uploads">{uploads.map((u) => <UploadRow key={u.key} u={u} />)}</ul>
      </Container>
    </div>
  );
}

/* ---------- files ---------- */

function FileCard({ file, thumbnails, session, previewing, onChanged }: { file: FileRow; thumbnails: boolean; session: boolean; previewing: boolean; onChanged: () => void }) {
  const rt = useRuntime();
  const path = filePath(file.folder, file.name);
  const id = slug(path);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(file.name);
  const [busy, setBusy] = useState(false);
  const playable = canPreview(file.type, file.name);
  const kind = kindOf(file.type, file.name);
  const rename = () => {
    const to = cleanName(name);
    if (to === file.name) { setRenaming(false); return; }
    setBusy(true);
    renameFile(file.folder, file.name, to).then(() => { setRenaming(false); if (previewing) page.setPreview(filePath(file.folder, to)); onChanged(); }, (e: unknown) => rt.toast(say(e, 'The rename failed.'), 'danger', TITLE)).finally(() => setBusy(false));
  };
  const remove = () => {
    setBusy(true);
    deleteFile(file.folder, file.name).then(() => { if (previewing) page.setPreview(''); rt.toast(`${file.name} is deleted.`, 'success', TITLE); onChanged(); }, (e: unknown) => rt.toast(say(e, 'The delete failed.'), 'danger', TITLE)).finally(() => setBusy(false));
  };
  const copy = () => { void navigator.clipboard?.writeText(file.path).then(() => rt.toast('The path Claude reads it at is copied.', 'success', TITLE), () => rt.toast(file.path, 'info', 'Path')); };
  return (
    <li className={`axp-media-drop__file${previewing ? ' is-previewing' : ''}`} data-axf-target={`row:media-drop-file-${id}`}>
      <Thumb file={file} thumbnails={thumbnails} session={session} />
      <div className="axp-media-drop__file-body">
        {renaming ? (
          <div className="fx-stack">
            <TextField label={`New name for ${file.name}`} value={name} onChange={setName} disabled={busy} />
            <div className="fx-row fx-row--tight">
              <Button size="sm" tone="primary" icon="check" id={`media-drop-rename-save-${id}`} aria-label={`Save the new name of ${file.name}`} busy={busy} disabled={!name.trim()} onClick={rename}>Save</Button>
              <Button size="sm" id={`media-drop-rename-cancel-${id}`} aria-label={`Keep the name ${file.name}`} disabled={busy} onClick={() => { setRenaming(false); setName(file.name); }}>Cancel</Button>
            </div>
          </div>
        ) : (
          <>
            <span className="axp-media-drop__name" title={path}>{file.name}</span>
            <span className="fx-small fx-muted">{formatBytes(file.size)} · {formatWhen(file.modified)}</span>
            <span className="fx-small fx-muted axp-media-drop__where">{file.folder}</span>
            <div className="fx-row fx-row--tight fx-row--wrap axp-media-drop__actions">
              {playable && <Button size="sm" tone={previewing ? 'primary' : 'neutral'} icon={KIND_ICONS[kind]} id={`media-drop-preview-${id}`} aria-label={`${kind === 'image' ? 'Look at' : 'Play'} ${file.name}`} aria-pressed={previewing} onClick={() => page.setPreview(previewing ? '' : path)}>{kind === 'image' ? 'View' : 'Play'}</Button>}
              <Button size="sm" icon="download" id={`media-drop-download-${id}`} aria-label={`Download ${file.name}`} onClick={() => void downloadFile(file).catch((e: unknown) => rt.toast(say(e, 'The download failed.'), 'danger', TITLE))}>Get</Button>
              <Button size="sm" icon="copy" id={`media-drop-copy-path-${id}`} aria-label={`Copy the path of ${file.name}`} onClick={copy}>Path</Button>
              <Button size="sm" icon="edit" id={`media-drop-rename-${id}`} aria-label={`Rename ${file.name}`} onClick={() => { setName(file.name); setRenaming(true); }}>Rename</Button>
              <Button size="sm" tone="danger" icon="trash" id={`media-drop-delete-${id}`} aria-label={`Delete ${file.name}`} busy={busy} confirm={`Delete ${file.name}? It can't be brought back.`} onClick={remove}>Delete</Button>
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
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [session, setSession] = useState(false);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<Kind | ''>('');
  const [newFolder, setNewFolder] = useState('');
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
      setError('');
      uploader.setUnfinished(unfinished);
    }, (e: unknown) => { if (!gone) setError(say(e, 'Media Drop\'s server can\'t be reached.')); });
    return () => { gone = true; };
  }, [p.folder, p.tick]);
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

  const makeFolder = () => {
    const folder = cleanFolder(newFolder);
    if (!folder) { rt.toast('That can\'t be a folder name: no leading dots, at most 8 folders deep.', 'warning', TITLE); return; }
    createFolder(folder).then(() => { setNewFolder(''); page.setNaming(false); page.setFolder(folder); page.refresh(); }, (e: unknown) => rt.toast(say(e, 'The folder couldn\'t be made.'), 'danger', TITLE));
  };
  const current = data?.folders.find((f) => f.folder === p.folder);
  const removeFolder = () => {
    deleteFolder(p.folder, true).then((r) => { rt.toast(`${p.folder} is deleted${r.files ? ` with ${r.files} file${r.files === 1 ? '' : 's'}` : ''}.`, 'success', TITLE); page.setFolder(''); page.setPreview(''); page.refresh(); },
      (e: unknown) => rt.toast(say(e, 'The folder couldn\'t be deleted.'), 'danger', TITLE));
  };

  const folders = useMemo(() => folderChoices(data?.folders ?? [], s.folder), [data, s.folder]);
  const counts = useMemo(() => kindCounts(data?.files ?? []), [data]);
  const shown = useMemo(() => sortFiles(filterFiles(data?.files ?? [], query, kind), s.sort), [data, query, kind, s.sort]);
  const previewed = p.preview ? data?.files.find((f) => filePath(f.folder, f.name) === p.preview) ?? null : null;
  const storage = data?.status.storage;
  const landing = !!data && !storage?.files && !uploads.length;

  // the page toolbar (assets/toolbar/media-drop.json) shows the upload buttons only while they have something to do
  const t = totals(uploads);
  const standalone = isStandalone(rt.embedded);
  usePublishPageState(VIEW_ID, { uploading: t.active + t.waiting, stopped: t.paused + t.failed, finished: t.done, folder: p.folder, standalone });
  useToolbarHandlers(VIEW_ID, {
    'media-drop.refresh': () => { page.refresh(); return { ok: true }; },
    'media-drop.new-folder': () => { page.setNaming(true); return { ok: true }; },
    'media-drop.open-tab': () => { openStandalone(); return { ok: true }; },
    'media-drop.pause-all': () => { uploader.pauseAll(); return { ok: true }; },
    'media-drop.resume-all': () => { uploader.resumeAll(); return { ok: true }; },
    'media-drop.clear-finished': () => { uploader.clearFinished(); return { ok: true }; },
  });

  const pickers: ReactNode = (
    <div className="fx-row fx-row--wrap axp-media-drop__pickers">
      <Button tone="primary" icon="upload" id="media-drop-choose-files" onClick={() => page.pick('files')}>Choose files</Button>
      <Button icon="smartphone" id="media-drop-photos-videos" onClick={() => page.pick('photos')}>Photos and videos</Button>
      <Button icon="eye" id="media-drop-camera" onClick={() => page.pick('camera')}>Camera</Button>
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
          {!standalone && <Button size="sm" icon="external" id="open-tab" onClick={openStandalone}>Pop out to a tab</Button>}
          {t.active + t.waiting > 0 && <Button size="sm" icon="pause" id="pause-all" onClick={() => uploader.pauseAll()}>Pause all</Button>}
          {t.paused + t.failed > 0 && <Button size="sm" icon="play" id="resume-all" onClick={() => uploader.resumeAll()}>Resume all</Button>}
          {t.done > 0 && <Button size="sm" icon="check" id="clear-finished" onClick={() => uploader.clearFinished()}>Clear finished</Button>}
        </div>
      )} />

      {error && <Note tone="danger">{error} <Button size="sm" icon="refresh" id="media-drop-read-again" onClick={() => page.refresh()}>Read again</Button></Note>}
      {!data && !error && (
        <section className="axp-media-drop__zone is-landing" aria-label="Loading Media Drop" aria-busy="true">
          <Icon name="upload" size={40} />
          <h2 className="axp-media-drop__zone-title">Getting your files</h2>
          <LoadingSkeleton rows={3} label="Loading Media Drop" />
        </section>
      )}

      {data && (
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

      {previewed && <Preview file={previewed} onClose={() => page.setPreview('')} />}

      {data && landing && p.naming && (
        <div className="fx-row fx-row--wrap axp-media-drop__newfolder">
          <TextField label="Folder name" value={newFolder} onChange={setNewFolder} placeholder="clips/december" hint="A slash makes a folder inside a folder." />
          <Button size="sm" tone="primary" icon="check" id="media-drop-new-folder-make" disabled={!newFolder.trim()} onClick={makeFolder}>Make folder</Button>
          <Button size="sm" id="media-drop-new-folder-cancel" onClick={() => { setNewFolder(''); page.setNaming(false); }}>Cancel</Button>
        </div>
      )}

      {data && !landing && (
        <div data-axf-target="panel:media-drop.files">
          <Container title={p.folder ? `Files in ${p.folder}` : 'Files'} icon="folder" actions={p.folder ? (
            <Button size="sm" tone="danger" icon="trash" id="media-drop-delete-folder" confirm={`Delete the folder ${p.folder}${current?.files ? ` and the ${current.files} file${current.files === 1 ? '' : 's'} in it` : ''}? It can't be brought back.`} onClick={removeFolder}>Delete folder</Button>
          ) : undefined}>
            {p.naming && (
              <div className="fx-row fx-row--wrap axp-media-drop__newfolder">
                <TextField label="Folder name" value={newFolder} onChange={setNewFolder} placeholder="clips/december" hint="A slash makes a folder inside a folder." />
                <Button size="sm" tone="primary" icon="check" id="media-drop-new-folder-make" disabled={!newFolder.trim()} onClick={makeFolder}>Make folder</Button>
                <Button size="sm" id="media-drop-new-folder-cancel" onClick={() => { setNewFolder(''); page.setNaming(false); }}>Cancel</Button>
              </div>
            )}
            <div className="axp-media-drop__filters">
              <SelectField label="Folder" value={p.folder} empty="Every folder" options={folders.map((f) => ({ value: f, label: f }))} onChange={(v) => { page.setFolder(v); page.setPreview(''); }} />
              <SelectField label="Show" value={kind} empty={`Everything (${data.files.length})`} options={KINDS.filter((k) => counts[k]).map((k) => ({ value: k, label: `${KIND_LABELS[k]} (${counts[k]})` }))} onChange={(v) => setKind(v as Kind | '')} />
              <SelectField label="Order" value={s.sort} options={SORTS.map((v) => ({ value: v, label: SORT_LABELS[v] }))} onChange={(v) => rt.settings.set(KEYS.sort, v as Sort)} />
              <TextField label="Find" value={query} onChange={setQuery} placeholder="Name or folder" />
            </div>
            {shown.length ? (
              <ul className="axp-media-drop__files" aria-label="Files">
                {shown.map((f) => <FileCard key={`${filePath(f.folder, f.name)}:${f.modified}`} file={f} thumbnails={s.thumbnails} session={session} previewing={p.preview === filePath(f.folder, f.name)} onChanged={() => page.refresh()} />)}
              </ul>
            ) : data.files.length ? (
              <EmptyState icon="search" compact action={{ label: 'Show everything', icon: 'x', onClick: () => { setQuery(''); setKind(''); } }}>Nothing here matches.</EmptyState>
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
