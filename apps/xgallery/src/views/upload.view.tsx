/**
 * Upload (/upload, owner only). Pick photos and videos (many at once, from the phone's gallery too), or drop them on
 * the drop area, choose the album they go into (the framework's drop-down; `/upload?album=<id>`, as an album's Upload
 * button opens it, starts with that album chosen), add one caption for the batch, and send. Files go up one at a time, each with its own progress bar, error and cancel; a failed file
 * can be retried without sending the others again. The server decides what a file is from its bytes, so nothing is
 * refused here by name or extension.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ChangeEvent, type DragEvent } from 'react';
import { Button, Container, Dropdown, Icon, IconButton, Meter, Note, TextField } from '../axf/react';
import { listEveryAlbum, type Album } from '../api/albums';
import { CAPTION_MAX, formatBytes, isAbort, mediaErrorMessage, uploadFile, type Media } from '../api/media';
import { navigate, useLocation } from '../lib/router';
import { useScreen } from '../gallery/live';
import { findByName, foldName } from '../gallery/words';

export const path = '/upload';
export const title = 'Upload';
export const icon = 'upload';
export const ownerOnly = true;
export const nav = { label: 'Upload', icon: 'upload', order: 80 };

type Status = 'queued' | 'uploading' | 'processing' | 'done' | 'failed' | 'cancelled';

interface Entry {
  key: string;
  file: File;
  status: Status;
  /** 0–100 of the bytes sent */
  percent: number;
  error?: string;
  media?: Media;
  /** the album it was sent into ('' = the library only), fixed when it starts so a retry goes to the same place */
  albumId?: string;
  /** the same bytes were already in the gallery */
  duplicate?: boolean;
}

/* ---------------- layout (tokens only) ---------------- */

const page: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--fx-dens-gap-lg)', minInlineSize: 0 };
const drop: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 'var(--fx-dens-gap-sm)',
  padding: 'var(--fx-dens-gap-4xl) var(--fx-dens-gap-lg)',
  border: 'var(--fx-border-w) dashed var(--fx-border)',
  borderRadius: 'var(--fx-radius-lg)',
  background: 'var(--fx-surface2)',
  color: 'var(--fx-muted)',
  textAlign: 'center',
};
const dropOver: CSSProperties = { ...drop, borderColor: 'var(--fx-accent)', background: 'var(--fx-accent-soft)', color: 'var(--fx-text)' };
const dropTitle: CSSProperties = { margin: 0, fontSize: 'var(--fx-type-scale-lg)', fontWeight: 'var(--fx-type-weights-strong)', color: 'var(--fx-text)' };
const dropHint: CSSProperties = { margin: 0, fontSize: 'var(--fx-type-scale-sm)' };
const list: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--fx-dens-gap-sm)', margin: 0, padding: 0, listStyle: 'none' };
const row: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'auto minmax(0, 1fr) auto',
  alignItems: 'center',
  gap: 'var(--fx-dens-gap-xs) var(--fx-dens-gap-md)',
  padding: 'var(--fx-dens-gap-sm) var(--fx-dens-gap-md)',
  border: 'var(--fx-border-w) solid var(--fx-border)',
  borderRadius: 'var(--fx-radius-md)',
  background: 'var(--fx-surface)',
};
const thumb: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  inlineSize: 'calc(var(--fx-row-h) * 1.5)',
  blockSize: 'calc(var(--fx-row-h) * 1.5)',
  overflow: 'hidden',
  borderRadius: 'var(--fx-radius-sm)',
  background: 'var(--fx-surface2)',
  color: 'var(--fx-muted)',
};
const thumbImg: CSSProperties = { display: 'block', inlineSize: '100%', blockSize: '100%', objectFit: 'cover' };
const body: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--fx-dens-gap-xs)', minInlineSize: 0 };
const nameLine: CSSProperties = { display: 'flex', alignItems: 'baseline', gap: 'var(--fx-dens-gap-sm)', minInlineSize: 0 };
const fileName: CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--fx-text)' };
const small: CSSProperties = { flex: '0 0 auto', fontSize: 'var(--fx-type-scale-sm)', fontVariantNumeric: 'tabular-nums' };
const statusLine: CSSProperties = { fontSize: 'var(--fx-type-scale-sm)' };
const failedLine: CSSProperties = { ...statusLine, color: 'var(--fx-danger)' };
const actions: CSSProperties = { display: 'flex', alignItems: 'center', gap: 'var(--fx-dens-gap-xs)' };
const bar: CSSProperties = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--fx-dens-gap-sm)' };
const grow: CSSProperties = { flex: '1 1 auto' };
const hidden: CSSProperties = { display: 'none' };

/* ---------------- helpers ---------------- */

const ACCEPT = 'image/*,video/*,.heic,.heif,.avif';

let serial = 0;
const entryOf = (file: File): Entry => ({ key: `u${++serial}`, file, status: 'queued', percent: 0 });

/** The same file picked twice is one upload. */
const sameFile = (a: File, b: File) => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

const fieldWrap: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--fx-dens-gap-xs)', minInlineSize: 0 };
const fieldLabel: CSSProperties = { fontSize: 'var(--fx-type-scale-sm)', fontWeight: 'var(--fx-type-weights-strong)', color: 'var(--fx-text)' };
const fieldHint: CSSProperties = { fontSize: 'var(--fx-type-scale-xs)', color: 'var(--fx-muted)' };

const isVideoFile = (f: File) => f.type.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(f.name);

function statusText(e: Entry): string {
  switch (e.status) {
    case 'queued': return 'Waiting';
    case 'uploading': return `Uploading ${Math.round(e.percent)}%`;
    case 'processing': return 'Finishing…';
    case 'done': return e.duplicate ? 'Already in the gallery' : 'Uploaded';
    case 'cancelled': return 'Cancelled';
    case 'failed': return e.error ?? 'Failed';
  }
}

/* ---------------- one file ---------------- */

function FileRow({ entry, albumName, onRemove, onCancel, onRetry }: { entry: Entry; albumName: string; onRemove: () => void; onCancel: () => void; onRetry: () => void }) {
  const { file, status, media } = entry;
  const active = status === 'uploading' || status === 'processing';
  const stopped = status === 'failed' || status === 'cancelled';
  const preview = media?.thumbUrl ?? (media && media.kind === 'photo' ? media.url : null);
  return (
    <li style={row} data-status={status}>
      <span style={thumb} aria-hidden="true">
        {preview ? <img src={preview} alt="" style={thumbImg} /> : <Icon name={isVideoFile(file) ? 'play' : 'file'} size={18} />}
      </span>
      <div style={body}>
        <div style={nameLine}>
          <span style={fileName} title={file.name}>{file.name}</span>
          <span style={small} className="fx-muted">{formatBytes(file.size)}</span>
        </div>
        {(active || status === 'done') && (
          <Meter small value={status === 'uploading' ? entry.percent : 100} active={active} done={status === 'done'} label={`${file.name}: ${statusText(entry)}`} />
        )}
        <span style={status === 'failed' ? failedLine : statusLine} className={status === 'failed' ? undefined : 'fx-muted'} role={status === 'failed' ? 'alert' : undefined}>
          {statusText(entry)}{status === 'done' && albumName ? ` · in “${albumName}”` : ''}
        </span>
      </div>
      <div style={actions}>
        {status === 'done' && media && <Button size="sm" tone="ghost" icon="eye" onClick={() => navigate(`/m/${encodeURIComponent(media.id)}`)}>View</Button>}
        {stopped && <IconButton icon="refresh" label={`Try ${file.name} again`} onClick={onRetry} />}
        {active && <IconButton icon="x" label={`Cancel ${file.name}`} onClick={onCancel} />}
        {!active && status !== 'done' && <IconButton icon="trash" label={`Remove ${file.name}`} onClick={onRemove} />}
      </div>
    </li>
  );
}

/* ---------------- screen ---------------- */

export function Component() {
  const { search } = useLocation();
  const wanted = useMemo(() => new URLSearchParams(search).get('album') ?? '', [search]);
  const [albums, setAlbums] = useState<Album[] | null>(null);
  const [albumsError, setAlbumsError] = useState(false);
  const [albumId, setAlbumId] = useState(wanted);
  const albumRef = useRef(albumId);
  albumRef.current = albumId;
  const [entries, setEntries] = useState<Entry[]>([]);
  const [caption, setCaption] = useState('');
  const [running, setRunning] = useState(false);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement | null>(null);
  const dragDepth = useRef(0);
  // The run loop reads the queue as it is now, not as it was when the loop started.
  const queue = useRef<Entry[]>([]);
  queue.current = entries;
  const captionRef = useRef(caption);
  captionRef.current = caption;
  const current = useRef<{ key: string; ctl: AbortController } | null>(null);
  const stopAll = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; stopAll.current = true; current.current?.ctl.abort(); };
  }, []);

  const loadAlbums = useCallback(async () => {
    setAlbumsError(false);
    try { setAlbums(await listEveryAlbum()); } catch { setAlbumsError(true); }
  }, []);
  useEffect(() => { void loadAlbums(); }, [loadAlbums]);
  // opened again from another album: that one is chosen
  useEffect(() => { setAlbumId(wanted); }, [wanted]);
  // an album that is not there (deleted, a bad link) is not kept as the choice
  useEffect(() => { if (albums && albumId && !albums.some((a) => a.id === albumId)) setAlbumId(''); }, [albums, albumId]);

  const albumName = (id?: string) => (id ? albums?.find((a) => a.id === id)?.title ?? '' : '');
  const albumChoices = useMemo(() => (albums ?? []).map((a) => ({ value: a.id, label: a.title, icon: a.private ? 'lock' : 'folder', hint: a.private ? 'Private' : 'Public' })), [albums]);

  const patch = useCallback((key: string, change: Partial<Entry>) => {
    if (!alive.current) return;
    queue.current = queue.current.map((e) => (e.key === key ? { ...e, ...change } : e));
    setEntries(queue.current);
  }, []);

  const add = useCallback((files: Iterable<File>) => {
    const have = queue.current;
    const fresh: Entry[] = [];
    for (const f of files) {
      if (have.some((e) => sameFile(e.file, f) && e.status !== 'done') || fresh.some((e) => sameFile(e.file, f))) continue;
      fresh.push(entryOf(f));
    }
    if (!fresh.length) return;
    queue.current = [...have, ...fresh];
    setEntries(queue.current);
  }, []);

  const run = useCallback(async () => {
    if (current.current) return;
    stopAll.current = false;
    setRunning(true);
    for (;;) {
      const next = queue.current.find((e) => e.status === 'queued');
      if (!next || stopAll.current || !alive.current) break;
      const ctl = new AbortController();
      current.current = { key: next.key, ctl };
      // a retry goes to the album the file was first sent to; a new file to the one chosen now
      const target = next.albumId ?? albumRef.current;
      patch(next.key, { status: 'uploading', percent: 0, error: undefined, albumId: target });
      try {
        const result = await uploadFile(next.file, {
          albumId: target || undefined,
          caption: captionRef.current,
          signal: ctl.signal,
          // every byte sent: the server is now storing the file and making its thumbnail
          onProgress: (p) => patch(next.key, p.percent >= 100 ? { status: 'processing', percent: 100 } : { status: 'uploading', percent: p.percent }),
        });
        patch(next.key, { status: 'done', percent: 100, media: result.item, duplicate: result.duplicate });
      } catch (e) {
        patch(next.key, isAbort(e) ? { status: 'cancelled', percent: 0 } : { status: 'failed', percent: 0, error: mediaErrorMessage(e) });
      }
      current.current = null;
    }
    current.current = null;
    if (alive.current) setRunning(false);
  }, [patch]);

  const cancel = (key: string) => { if (current.current?.key === key) current.current.ctl.abort(); };
  const cancelAll = () => { stopAll.current = true; current.current?.ctl.abort(); };
  const remove = (key: string) => { queue.current = queue.current.filter((e) => e.key !== key); setEntries(queue.current); };
  const retry = (key: string) => { patch(key, { status: 'queued', percent: 0, error: undefined }); if (running) return; void run(); };
  const clearDone = () => { queue.current = queue.current.filter((e) => e.status !== 'done'); setEntries(queue.current); };

  // every button here is also a command (src/gallery/words.ts): "choose files", "upload to Trip", "send", "try again"
  useScreen({
    screen: 'upload',
    upload: {
      choose: () => input.current?.click(),
      send: () => { if (!queue.current.some((e) => e.status === 'queued')) return false; void run(); return true; },
      stop: () => { if (!current.current) return false; cancelAll(); return true; },
      retry: () => {
        const failed = queue.current.filter((e) => e.status === 'failed' || e.status === 'cancelled');
        for (const e of failed) patch(e.key, { status: 'queued', percent: 0, error: undefined });
        if (failed.length && !current.current) void run();
        return failed.length;
      },
      clear: () => { const n = queue.current.filter((e) => e.status === 'done').length; clearDone(); return n; },
      album: (words) => {
        if (/^(no|no album|none|nothing|library|library only|no album library only)$/.test(foldName(words))) { setAlbumId(''); return ''; }
        const a = findByName(albums ?? [], words, (x) => x.title);
        if (!a) return null;
        setAlbumId(a.id);
        return a.title;
      },
    },
  });

  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) add(Array.from(e.target.files));
    e.target.value = ''; // the same file can be picked again after it was removed
  };

  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  const onDragEnter = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current += 1; setOver(true); };
  const onDragOver = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; };
  const onDragLeave = (e: DragEvent) => { if (!hasFiles(e)) return; dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setOver(false); };
  const onDrop = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth.current = 0;
    setOver(false);
    add(Array.from(e.dataTransfer.files));
  };

  const queued = entries.filter((e) => e.status === 'queued').length;
  const done = entries.filter((e) => e.status === 'done').length;
  const failed = entries.filter((e) => e.status === 'failed').length;
  const captionOver = caption.length > CAPTION_MAX;
  const allDone = entries.length > 0 && done === entries.length;

  return (
    <div style={page}>
      <Container title="Upload" icon="upload">
        <div className="fx-stack">
          <div style={over ? dropOver : drop} data-over={over || undefined} onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
            <Icon name="upload" size={28} />
            <p style={dropTitle}>{over ? 'Drop to add' : 'Drop photos and videos here'}</p>
            <p style={dropHint}>Several at once is fine. Nothing is sent until you press Upload.</p>
            <Button tone={entries.length ? 'neutral' : 'primary'} icon="plus" onClick={() => input.current?.click()}>Choose files</Button>
            <input ref={input} type="file" multiple accept={ACCEPT} style={hidden} tabIndex={-1} aria-hidden="true" onChange={onPick} />
          </div>

          <div style={fieldWrap}>
            <span style={fieldLabel} id="xg-upload-album-label">Album</span>
            <Dropdown
              label="Album"
              none="No album (library only)"
              value={albumId}
              options={albumChoices}
              loading={albums === null && !albumsError}
              disabled={running}
              empty="No albums yet. Make one on Albums."
              onChange={(v) => setAlbumId(String(v))}
              target="setting:xgallery.upload.album"
            />
            <span style={fieldHint}>
              {albumId ? `Everything in this upload goes into “${albumName(albumId)}”.` : 'They go into the library; add them to an album later.'}
            </span>
            {albumsError && (
              <Note tone="warning">Could not load the albums. <Button size="sm" tone="ghost" icon="refresh" onClick={() => void loadAlbums()}>Try again</Button></Note>
            )}
          </div>

          <TextField
            label="Caption"
            value={caption}
            onChange={setCaption}
            rows={2}
            disabled={running}
            placeholder="Optional. Goes on every file in this upload."
            hint={entries.length > 1 ? `One caption for all ${entries.length} files; each can be changed later.` : 'You can change it later.'}
            error={captionOver ? `Keep it to ${CAPTION_MAX} characters.` : undefined}
          />

          {entries.length > 0 && (
            <ul style={list} aria-label="Files">
              {entries.map((e) => (
                <FileRow key={e.key} entry={e} albumName={albumName(e.albumId)} onRemove={() => remove(e.key)} onCancel={() => cancel(e.key)} onRetry={() => retry(e.key)} />
              ))}
            </ul>
          )}

          {allDone && (
            <Note tone="success">
              {done === 1 ? 'Uploaded.' : `All ${done} uploaded.`}{' '}
              {albumName(entries[0]?.albumId) && entries.every((e) => e.albumId === entries[0]?.albumId)
                ? <Button size="sm" tone="ghost" icon="folder" onClick={() => navigate(`/albums/${encodeURIComponent(entries[0]!.albumId!)}`)}>Open “{albumName(entries[0]?.albumId)}”</Button>
                : <Button size="sm" tone="ghost" icon="grid" onClick={() => navigate('/library')}>Open the library</Button>}
            </Note>
          )}
          {!running && failed > 0 && <Note tone="warning">{failed === 1 ? 'One file did not upload.' : `${failed} files did not upload.`} Use the retry button on its row to send it again.</Note>}

          <div style={bar} role="toolbar" aria-label="Upload">
            <Button tone="primary" icon="upload" busy={running} disabled={!queued || captionOver} onClick={() => void run()}>
              {running ? 'Uploading…' : queued > 1 ? `Upload ${queued} files` : 'Upload'}
            </Button>
            {running && <Button icon="x" onClick={cancelAll}>Stop</Button>}
            <span style={grow} />
            {done > 0 && !running && <Button tone="ghost" onClick={clearDone}>Clear finished</Button>}
          </div>
        </div>
      </Container>
    </div>
  );
}
