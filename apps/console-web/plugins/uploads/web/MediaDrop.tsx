/**
 * Media Drop: send files of any size from the phone or the desktop to the VPS (uploads server part), watch them go up,
 * and see what's there. Drag and drop anywhere on the page, the file picker, the camera and the camera roll; live
 * progress per file with pause / resume (a reload or another device picks up where the server stopped); folders; a file
 * list with thumbnails and an image / video / audio preview; Tools → Voice Cut (VoiceCut.tsx) keeps only the parts of a
 * clip where someone speaks. Framework controls and --fx tokens only.
 *
 * The same component is the console's Media Drop page and the standalone page (media-drop.page.html). Menu and voice
 * commands reach it through `media-drop.*` actions (actions.ts), which arrive here as MEDIA_DROP_EVENT.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Button, Icon, Note, PageToolbar, SelectField, TextField, usePublishPageState, useRuntime, useToolbarHandlers } from '@console/axf/react';
import { api, fileUrl, sendFile, type FileEntry, type FolderEntry, type Status, type Unfinished } from './api';
import { KIND_ICON, RESUMABLE, cameraName, crumbs, formatBytes, formatEta, mediaKind, newItem, percent, queueTotals, voiceCuttable, type UploadItem } from './core';
import { VoiceCut } from './VoiceCut';
import { MEDIA_DROP_EVENT, MEDIA_DROP_VIEW, commandOf, splitArgs, type MediaDropEvent } from './actions';
import './media-drop.css';

const FOLDER_KEY = 'axp-uploads:folder';
const CONCURRENT = 2;

function remembered(): string {
  try { return localStorage.getItem(FOLDER_KEY) ?? ''; } catch { return ''; }
}

export function MediaDrop({ standalone = false }: { standalone?: boolean }) {
  const rt = useRuntime();
  const [folder, setFolderState] = useState(remembered);
  const [folders, setFolders] = useState<FolderEntry[]>([]);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [status, setStatus] = useState<Status | null>(null);
  const [unfinished, setUnfinished] = useState<Unfinished[]>([]);
  const [error, setError] = useState('');
  const [items, setItems] = useState<UploadItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<FileEntry | null>(null);
  const [renaming, setRenaming] = useState<{ file: FileEntry; to: string } | null>(null);
  const [newFolder, setNewFolder] = useState<string | null>(null);
  /** Voice Cut open (the clip it starts on, '' = the first clip in the folder), or null */
  const [voiceCutOn, setVoiceCutOn] = useState<string | null>(null);
  const blobs = useRef(new Map<string, File>());
  const ctl = useRef(new Map<string, AbortController>());
  const pickRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const rollRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  const setFolder = (f: string) => {
    setFolderState(f);
    setPreview(null);
    try { localStorage.setItem(FOLDER_KEY, f); } catch { /* storage off */ }
  };

  const refresh = useCallback(async () => {
    try {
      const [st, fs, un] = await Promise.all([api.status(), api.folders(), api.unfinished()]);
      setStatus(st); setFolders(fs); setUnfinished(un);
      const here = fs.some((f) => f.name === folder) ? folder : '';
      if (here !== folder) setFolder(here);
      setFiles(await api.files(here));
      setError('');
    } catch (e) { setError((e as Error).message); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folder]);

  useEffect(() => { void refresh(); }, [refresh]);

  const patch = (key: string, p: Partial<UploadItem>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...p } : i)));

  // ── the queue: up to CONCURRENT files go at once; the rest wait their turn ─────────────────────────────────────────
  const run = useCallback(async (item: UploadItem, overwrite = false) => {
    const file = blobs.current.get(item.key);
    if (!file) { patch(item.key, { phase: 'error', error: 'pick the file again to resume it' }); return; }
    const c = new AbortController();
    ctl.current.set(item.key, c);
    patch(item.key, { phase: 'sending', error: undefined });
    try {
      await sendFile(file, { folder: item.folder, name: item.name, overwrite }, {
        signal: c.signal,
        chunkMax: status?.chunkMax,
        onStart: (id, offset) => patch(item.key, { id, sent: offset }),
        onProgress: (sent, speed) => patch(item.key, { sent, speed }),
      });
      patch(item.key, { phase: 'done', sent: item.size, speed: 0 });
      blobs.current.delete(item.key);
      rt.feedback('success');
      void refresh();
    } catch (e) {
      const err = e as Error & { status?: number };
      if (err.name === 'AbortError') patch(item.key, { phase: 'paused', speed: 0 });
      else if (err.status === 409) patch(item.key, { phase: 'clash', error: `${item.name} is already in ${item.folder || 'the top folder'}: keep both, or replace it.`, speed: 0 });
      else patch(item.key, { phase: 'error', error: err.message, speed: 0 });
    } finally {
      ctl.current.delete(item.key);
    }
  }, [refresh, rt, status?.chunkMax]);

  useEffect(() => {
    const sending = items.filter((i) => i.phase === 'sending').length;
    const waiting = items.filter((i) => i.phase === 'queued');
    for (const i of waiting.slice(0, Math.max(0, CONCURRENT - sending))) void run(i);
  }, [items, run]);

  // a page with files still going asks before closing (the server keeps what arrived either way)
  useEffect(() => {
    if (!items.some((i) => i.phase === 'sending' || i.phase === 'queued')) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [items]);

  const add = useCallback((list: FileList | File[] | null, fromCamera = false) => {
    if (!list?.length) return;
    const at = new Date();
    const next: UploadItem[] = [];
    for (const f of Array.from(list)) {
      const key = `u${++seq.current}`;
      blobs.current.set(key, f);
      const item = newItem(key, { name: fromCamera ? cameraName(f.name, at) : f.name, size: f.size, type: f.type }, folder);
      next.push(item);
    }
    setItems((cur) => [...cur, ...next]);
  }, [folder]);

  const pause = (key: string) => ctl.current.get(key)?.abort();
  const resume = (key: string) => patch(key, { phase: 'queued', error: undefined });
  const overwrite = (item: UploadItem) => void run(item, true);
  const keepBoth = (item: UploadItem) => {
    const dot = item.name.lastIndexOf('.');
    const stem = dot > 0 ? item.name.slice(0, dot) : item.name;
    const ext = dot > 0 ? item.name.slice(dot) : '';
    patch(item.key, { name: `${stem} (${new Date().toISOString().slice(11, 19).replace(/:/g, '-')})${ext}`, phase: 'queued', error: undefined });
  };
  const drop = async (item: UploadItem) => {
    pause(item.key);
    if (item.id && item.phase !== 'done') { try { await api.cancel(item.id); } catch { /* nothing on the server yet */ } }
    blobs.current.delete(item.key);
    setItems((l) => l.filter((i) => i.key !== item.key));
    void refresh();
  };
  const clearDone = () => setItems((l) => l.filter((i) => i.phase !== 'done'));

  // ── drag and drop anywhere on the page ─────────────────────────────────────────────────────────────────────────────
  const depth = useRef(0);
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  const onDragEnter = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); depth.current++; setDragging(true); };
  const onDragLeave = (e: DragEvent) => { if (!hasFiles(e)) return; depth.current = Math.max(0, depth.current - 1); if (!depth.current) setDragging(false); };
  const onDragOver = (e: DragEvent) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } };
  const onDrop = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); depth.current = 0; setDragging(false); add(e.dataTransfer.files); };

  const picked = (fromCamera: boolean) => (e: ChangeEvent<HTMLInputElement>) => { add(e.target.files, fromCamera); e.target.value = ''; };

  const makeFolder = async () => {
    const name = (newFolder ?? '').trim();
    if (!name) return;
    const full = folder ? `${folder}/${name}` : name;
    try { await api.makeFolder(full); setNewFolder(null); setFolder(full); } catch (e) { rt.toast((e as Error).message, 'warning', 'New folder'); }
  };
  const removeFolder = async () => {
    try { await api.removeFolder(folder); const up = folder.split('/').slice(0, -1).join('/'); setFolder(up); } catch (e) { rt.toast((e as Error).message, 'warning', 'Remove folder'); }
  };
  const rename = async () => {
    if (!renaming) return;
    try { await api.rename(renaming.file.folder, renaming.file.name, renaming.to.trim()); setRenaming(null); void refresh(); } catch (e) { rt.toast((e as Error).message, 'warning', 'Rename'); }
  };
  const remove = async (f: FileEntry) => {
    try { await api.remove(f.folder, f.name); if (preview?.name === f.name) setPreview(null); void refresh(); } catch (e) { rt.toast((e as Error).message, 'warning', 'Delete'); }
  };
  const copyPath = (f: FileEntry) => navigator.clipboard?.writeText(f.path).then(() => rt.toast(`${f.path}`, 'success', 'Path on the VPS copied'), () => rt.toast('Clipboard not available.', 'warning'));
  const discard = async (u: Unfinished) => { try { await api.cancel(u.id); void refresh(); } catch (e) { rt.toast((e as Error).message, 'warning', 'Discard'); } };
  const download = (f: FileEntry) => {
    const a = document.createElement('a');
    a.href = fileUrl(f.folder, f.name); a.download = f.name; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
  };

  // ── commands from the menus, voice, REST and MCP (actions.ts): one for every button and field on the page ─────────
  const command = useRef<(e: MediaDropEvent) => void>(() => {});
  command.current = ({ cmd, args }) => {
    const [first, rest] = splitArgs(args);
    const file = () => files.find((f) => f.name === first) ?? (rt.toast(`No ${first || 'file name given'} in ${folder || 'the top folder'}.`, 'warning', 'Media Drop'), null);
    const upload = () => items.find((i) => i.name === first || i.key === first) ?? (rt.toast(`No upload named ${first || '(none given)'}.`, 'warning', 'Media Drop'), null);
    switch (cmd) {
      case 'pick': pickRef.current?.click(); break;
      case 'camera': cameraRef.current?.click(); break;
      case 'roll': rollRef.current?.click(); break;
      case 'new-folder': setNewFolder(''); break;
      case 'refresh': void refresh(); break;
      case 'pause-all': for (const c of ctl.current.values()) c.abort(); break;
      case 'resume-all': setItems((l) => l.map((i) => (RESUMABLE.includes(i.phase) ? { ...i, phase: 'queued', error: undefined } : i))); break;
      case 'clear-done': clearDone(); break;
      case 'folder': setFolder(args.join(':')); break;
      case 'make-folder': {
        const name = (args.join(':') || newFolder || '').trim();
        if (!name) { setNewFolder(''); break; }
        const full = folder ? `${folder}/${name}` : name;
        api.makeFolder(full).then(() => { setNewFolder(null); setFolder(full); }, (e) => rt.toast((e as Error).message, 'warning', 'New folder'));
        break;
      }
      case 'new-folder-cancel': setNewFolder(null); break;
      case 'remove-folder': void removeFolder(); break;
      case 'preview': { const f = file(); if (f) setPreview(f); break; }
      case 'preview-close': setPreview(null); break;
      case 'download': { const f = file(); if (f) download(f); break; }
      case 'copy-path': { const f = file(); if (f) void copyPath(f); break; }
      case 'rename': {
        const f = file();
        if (!f) break;
        if (rest.trim()) api.rename(f.folder, f.name, rest.trim()).then(() => { setRenaming(null); void refresh(); }, (e) => rt.toast((e as Error).message, 'warning', 'Rename'));
        else setRenaming({ file: f, to: f.name });
        break;
      }
      case 'rename-save': void rename(); break;
      case 'rename-cancel': setRenaming(null); break;
      case 'delete': { const f = file(); if (f) void remove(f); break; }
      case 'upload-pause': { const i = upload(); if (i) pause(i.key); break; }
      case 'upload-resume': { const i = upload(); if (i && RESUMABLE.includes(i.phase)) resume(i.key); break; }
      case 'upload-keep-both': { const i = upload(); if (i?.phase === 'clash') keepBoth(i); break; }
      case 'upload-replace': { const i = upload(); if (i?.phase === 'clash') overwrite(i); break; }
      case 'upload-cancel': { const i = upload(); if (i && i.phase !== 'done') void drop(i); break; }
      case 'discard': {
        const u = unfinished.find((x) => x.name === first || x.id === first || `${x.folder}/${x.name}` === args.join(':'));
        if (u) void discard(u); else rt.toast(`No stopped upload named ${first || '(none given)'}.`, 'warning', 'Media Drop');
        break;
      }
      case 'voice-cut': setVoiceCutOn((v) => v ?? ''); break;
      // a clip named before Voice Cut is open opens it on that clip; once open, VoiceCut.tsx takes the rest
      case 'voice-cut-clip': if (voiceCutOn === null) setVoiceCutOn(args.join(':')); break;
      default: break;
    }
  };
  useEffect(() => {
    const on = (e: Event) => command.current(commandOf(e));
    window.addEventListener(MEDIA_DROP_EVENT, on);
    return () => window.removeEventListener(MEDIA_DROP_EVENT, on);
  }, []);

  const totals = useMemo(() => queueTotals(items), [items]);
  usePublishPageState(MEDIA_DROP_VIEW, { folder, files: files.length, sending: totals.active });
  useToolbarHandlers(MEDIA_DROP_VIEW, {
    'media-drop.pick': () => { pickRef.current?.click(); return { picker: 'files' }; },
    'media-drop.camera': () => { cameraRef.current?.click(); return { picker: 'camera' }; },
    'media-drop.roll': () => { rollRef.current?.click(); return { picker: 'camera roll' }; },
    'media-drop.new-folder': () => { setNewFolder(''); return { in: folder }; },
    'media-drop.refresh': async () => { await refresh(); return { folder }; },
    'media-drop.voice-cut': () => { setVoiceCutOn((v) => v ?? ''); return { folder }; },
  });
  const folderOptions = useMemo(() => folders.map((f) => ({ value: f.name, label: `${f.name || 'Top folder'} (${f.files})` })), [folders]);
  const here = folders.find((f) => f.name === folder);
  const mine = unfinished.filter((u) => !items.some((i) => i.id === u.id && i.phase !== 'error'));

  return (
    <div className={`axp-uploads${standalone ? ' axp-uploads--standalone' : ''}${dragging ? ' is-dragging' : ''}`} onDragEnter={onDragEnter} onDragLeave={onDragLeave} onDragOver={onDragOver} onDrop={onDrop}>
      {!standalone && (
        <header className="fx-pagehead"><div><p className="fx-eyebrow">Docs & media</p><h1>Media Drop</h1><p className="fx-muted">Drop files, photos or videos here to upload them to a folder on the VPS.</p></div></header>
      )}

      <PageToolbar view="media-drop" label="Media Drop" />
      <input ref={pickRef} className="axp-uploads__input" type="file" multiple onChange={picked(false)} aria-hidden="true" tabIndex={-1} />
      <input ref={cameraRef} className="axp-uploads__input" type="file" accept="image/*,video/*" capture="environment" onChange={picked(true)} aria-hidden="true" tabIndex={-1} />
      <input ref={rollRef} className="axp-uploads__input" type="file" accept="image/*,video/*,audio/*" multiple onChange={picked(false)} aria-hidden="true" tabIndex={-1} />

      {error && <Note tone="danger">{error}</Note>}

      <section className="axp-uploads__where">
        <SelectField label="Folder" value={folder} options={folderOptions.length ? folderOptions : [{ value: '', label: 'Top folder' }]} onChange={setFolder} className="axp-uploads__folder" />
        <nav className="axp-uploads__crumbs" aria-label="Folder path" data-axf-not-nav="breadcrumb">
          <Button size="sm" tone="quiet" icon="home" onClick={() => setFolder('')}>Top</Button>
          {crumbs(folder).map((c) => (
            <span key={c.path} className="axp-uploads__crumb"><Icon name="chevron-right" size={12} /><Button size="sm" tone="quiet" onClick={() => setFolder(c.path)}>{c.name}</Button></span>
          ))}
        </nav>
        {status && <p className="fx-muted axp-uploads__meta">{status.files} files · {formatBytes(status.bytes)} · {formatBytes(status.free)} free on the VPS</p>}
      </section>

      {newFolder !== null && (
        <div className="axp-uploads__inline">
          <TextField label={`New folder in ${folder || 'the top folder'}`} value={newFolder} onChange={setNewFolder} placeholder="e.g. trip-videos" />
          <Button tone="primary" icon="check" onClick={() => void makeFolder()} disabled={!newFolder.trim()}>Make folder</Button>
          <Button tone="ghost" icon="x" onClick={() => setNewFolder(null)}>Cancel</Button>
        </div>
      )}

      <div className="axp-uploads__zone" aria-live="polite">
        <Icon name="upload" size={28} />
        <p className="axp-uploads__zone-title">{dragging ? `Drop to send to ${folder || 'the top folder'}` : 'Drop files here'}</p>
        <p className="fx-muted">Any type, any size. Big videos go up in chunks and pick up where they stopped.</p>
      </div>

      {items.length > 0 && (
        <section className="axp-uploads__queue" aria-label="Uploads">
          <div className="axp-uploads__queue-head">
            <strong>{totals.active ? `Sending ${totals.active}` : 'Uploads'}</strong>
            {totals.size > 0 && <span className="fx-muted">{formatBytes(totals.sent)} of {formatBytes(totals.size)}{totals.speed > 0 ? ` · ${formatBytes(totals.speed)}/s · ${formatEta(totals.eta)} left` : ''}</span>}
            <span className="axp-uploads__grow" />
            {totals.done > 0 && <Button size="sm" tone="ghost" icon="check" onClick={clearDone}>Clear finished</Button>}
          </div>
          <ul className="axp-uploads__items">
            {items.map((i) => (
              <li key={i.key} className={`axp-uploads__item is-${i.phase}`}>
                <Icon name={i.phase === 'done' ? 'check-circle' : i.phase === 'error' || i.phase === 'clash' ? 'alert' : KIND_ICON[mediaKind(i.type, i.name)]} size={16} />
                <div className="axp-uploads__item-body">
                  <div className="axp-uploads__item-line"><span className="axp-uploads__cut">{i.name}</span><span className="fx-muted">{percent(i)}%</span></div>
                  <div className="axp-uploads__track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent(i)} aria-label={`${i.name} progress`}>
                    <span className="axp-uploads__fill" style={{ width: `${percent(i)}%` }} />
                  </div>
                  <div className="fx-muted axp-uploads__item-sub">
                    {formatBytes(i.sent)} of {formatBytes(i.size)}
                    {i.phase === 'sending' && i.speed > 0 && ` · ${formatBytes(i.speed)}/s · ${formatEta((i.size - i.sent) / i.speed)} left`}
                    {i.phase === 'queued' && ' · waiting'}
                    {i.phase === 'paused' && ' · paused'}
                    {i.folder && ` · in ${i.folder}`}
                  </div>
                  {i.error && <div className="axp-uploads__err">{i.error}</div>}
                </div>
                <div className="axp-uploads__actions">
                  {i.phase === 'sending' && <Button size="sm" icon="pause" onClick={() => pause(i.key)}>Pause</Button>}
                  {RESUMABLE.includes(i.phase) && <Button size="sm" icon="play" onClick={() => resume(i.key)}>{i.phase === 'error' ? 'Retry' : 'Resume'}</Button>}
                  {i.phase === 'clash' && <Button size="sm" icon="copy" onClick={() => keepBoth(i)}>Keep both</Button>}
                  {i.phase === 'clash' && <Button size="sm" tone="danger" icon="upload" confirm={`Replace ${i.name} on the VPS?`} onClick={() => overwrite(i)}>Replace</Button>}
                  {i.phase !== 'done' && <Button size="sm" tone="ghost" icon="x" onClick={() => void drop(i)}>Cancel</Button>}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {mine.length > 0 && (
        <Note tone="warning" icon="clock">
          <div className="axp-uploads__unfinished">
            <span>{mine.length === 1 ? 'One upload stopped part way.' : `${mine.length} uploads stopped part way.`} Pick the same file again (same folder) and it carries on from where it stopped.</span>
            <ul>
              {mine.map((u) => (
                <li key={u.id} className="axp-uploads__item-line">
                  <span className="axp-uploads__cut">{u.folder ? `${u.folder}/` : ''}{u.name}</span>
                  <span className="fx-muted">{formatBytes(u.offset)} of {formatBytes(u.size)}</span>
                  <Button size="sm" tone="ghost" icon="trash" confirm={`Throw away the ${formatBytes(u.offset)} already sent of ${u.name}?`} onClick={() => void discard(u)}>Discard</Button>
                </li>
              ))}
            </ul>
          </div>
        </Note>
      )}

      {voiceCutOn !== null && (
        <VoiceCut folder={folder} files={files} initial={voiceCutOn || undefined} onSaved={() => void refresh()} onClose={() => setVoiceCutOn(null)} />
      )}

      {preview && (
        <section className="axp-uploads__preview" aria-label={`Preview of ${preview.name}`}>
          <div className="axp-uploads__queue-head">
            <strong className="axp-uploads__cut">{preview.name}</strong>
            <span className="axp-uploads__grow" />
            <Button size="sm" tone="ghost" icon="x" onClick={() => setPreview(null)}>Close preview</Button>
          </div>
          <Player file={preview} />
        </section>
      )}

      <section className="axp-uploads__files" aria-label={`Files in ${folder || 'the top folder'}`}>
        <div className="axp-uploads__queue-head">
          <strong>{folder || 'Top folder'}</strong>
          {here && <span className="fx-muted">{here.files} files · {formatBytes(here.bytes)}</span>}
          <span className="axp-uploads__grow" />
          {folder && here?.files === 0 && <Button size="sm" tone="ghost" icon="trash" confirm={`Remove the empty folder ${folder}?`} onClick={() => void removeFolder()}>Remove folder</Button>}
        </div>
        {files.length === 0 ? (
          <p className="fx-muted">Nothing here yet. Drop files or use Upload files.</p>
        ) : (
          <ul className="axp-uploads__grid">
            {files.map((f) => (
              <li key={f.name} className={`axp-uploads__card${preview?.name === f.name ? ' is-on' : ''}`}>
                <Thumb file={f} onOpen={() => setPreview(f)} />
                {renaming?.file.name === f.name ? (
                  <div className="axp-uploads__rename">
                    <TextField label="New name" value={renaming.to} onChange={(to) => setRenaming({ file: f, to })} />
                    <div className="axp-uploads__actions">
                      <Button size="sm" tone="primary" icon="check" onClick={() => void rename()} disabled={!renaming.to.trim()}>Save name</Button>
                      <Button size="sm" tone="ghost" icon="x" onClick={() => setRenaming(null)}>Cancel</Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="axp-uploads__card-name axp-uploads__cut" title={f.name}>{f.name}</div>
                    <div className="fx-muted axp-uploads__card-sub">{formatBytes(f.size)} · {new Date(f.modified * 1000).toLocaleString()}</div>
                    <div className="axp-uploads__actions axp-uploads__card-actions">
                      <Button size="sm" icon="eye" onClick={() => setPreview(f)}>Preview</Button>
                      <a className="fx-btn fx-btn--neutral fx-btn--sm" data-axf-target={`link:download.${f.name}`} href={fileUrl(f.folder, f.name)} download={f.name}><Icon name="download" size={11} /><span>Download</span></a>
                      {voiceCuttable(f.type, f.name) && <Button size="sm" tone="ghost" icon="cut" onClick={() => setVoiceCutOn(f.name)}>Voice Cut</Button>}
                      <Button size="sm" tone="ghost" icon="copy" onClick={() => copyPath(f)}>Copy path</Button>
                      <Button size="sm" tone="ghost" icon="edit" onClick={() => setRenaming({ file: f, to: f.name })}>Rename</Button>
                      <Button size="sm" tone="danger" icon="trash" confirm={`Delete ${f.name} from the VPS?`} onClick={() => void remove(f)}>Delete</Button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** The thumbnail: the image itself, a video's first frame, or the kind's icon. */
function Thumb({ file, onOpen }: { file: FileEntry; onOpen: () => void }) {
  const kind = mediaKind(file.type, file.name);
  const [broken, setBroken] = useState(false);
  const url = fileUrl(file.folder, file.name);
  return (
    <div className="axp-uploads__thumb" onClick={onOpen} aria-hidden="true">
      {kind === 'image' && !broken && <img src={url} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} />}
      {kind === 'video' && !broken && <video src={`${url}#t=0.5`} preload="metadata" muted playsInline onError={() => setBroken(true)} />}
      {(kind === 'audio' || kind === 'other' || broken) && <Icon name={KIND_ICON[kind]} size={28} />}
      {kind === 'video' && <span className="axp-uploads__badge"><Icon name="play" size={12} /></span>}
    </div>
  );
}

/** The preview: an image, a video or audio player (seekable: the server answers Range requests), or a download. */
function Player({ file }: { file: FileEntry }) {
  const url = fileUrl(file.folder, file.name);
  const kind = mediaKind(file.type, file.name);
  if (kind === 'image') return <img className="axp-uploads__media" src={url} alt={file.name} />;
  if (kind === 'video') return <video className="axp-uploads__media" src={url} controls playsInline preload="metadata" />;
  if (kind === 'audio') return <audio className="axp-uploads__audio" src={url} controls preload="metadata" />;
  return <p className="fx-muted">No preview for this kind of file. Download it, or hand Claude its path: <code>{file.path}</code></p>;
}
