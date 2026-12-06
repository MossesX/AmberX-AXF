import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Container, Icon, Meter, Note } from '../axf/react';
import {
  ChunkUpload, clearSavedUpload, fingerprintOf, formatBytes, formatDuration, loadSavedUpload, newestImportId,
  type SavedUpload, type UploadProgress,
} from '../upload/chunkUploader';
import '../upload/upload.css';

export const route = { path: '/upload', title: 'Upload', nav: true, icon: 'upload', order: 20 };

const ACCEPT = '.xml,text/xml,application/xml';

function isXml(file: File): boolean {
  return /\.xml$/i.test(file.name) || /[/+]xml$/i.test(file.type);
}

/** What is happening, in one line. */
function statusLine(p: UploadProgress): string {
  switch (p.state) {
    case 'idle':
    case 'preparing': return 'Checking what the server already has…';
    case 'uploading': return 'Uploading';
    case 'retrying': return `Connection lost. Trying again${p.attempt > 1 ? ` (try ${p.attempt})` : ''}…`;
    case 'paused': return 'Paused';
    case 'completing': return 'Putting the file together on the server…';
    case 'done': return 'Uploaded';
    case 'error': return 'Stopped';
  }
}

/**
 * Upload a backup: pick or drop the SMS Backup & Restore XML and it goes up in pieces, so a dropped connection or a
 * reload costs one piece, not the whole file. When it is done the import report is one tap away.
 */
export default function Upload() {
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const upload = useRef<ChunkUpload | null>(null);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [saved, setSaved] = useState<SavedUpload | null>(() => loadSavedUpload());
  const [over, setOver] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  /** the import to open when the upload finished without naming it */
  const [fallbackImport, setFallbackImport] = useState<string | null>(null);

  const state = progress?.state ?? null;
  const active = state !== null && state !== 'done';
  const moving = state === 'preparing' || state === 'uploading' || state === 'retrying' || state === 'completing';

  const begin = useCallback((file: File | undefined | null) => {
    if (!file) return;
    if (!isXml(file)) { setRefused(`“${file.name}” is not an XML file. Pick the .xml file SMS Backup & Restore wrote.`); return; }
    if (file.size <= 0) { setRefused(`“${file.name}” is empty.`); return; }
    setRefused(null);
    setFallbackImport(null);
    upload.current?.pause();
    // a different file replaces the remembered upload; the same file continues it
    const remembered = loadSavedUpload();
    if (remembered && remembered.fingerprint !== fingerprintOf(file)) clearSavedUpload();
    setSaved(null);
    const next = new ChunkUpload(file, { onProgress: (p) => { if (upload.current === next) setProgress(p); } });
    upload.current = next;
    setProgress(next.progress());
    void next.start();
  }, []);

  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    begin(e.target.files?.[0]);
    e.target.value = ''; // picking the same file again must fire
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setOver(false);
    if (!moving) begin(e.dataTransfer.files?.[0]);
  };

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!moving) setOver(true);
  };

  const reset = () => {
    upload.current?.pause();
    upload.current = null;
    setProgress(null);
    setRefused(null);
    setFallbackImport(null);
    setSaved(loadSavedUpload());
  };

  const forget = () => {
    clearSavedUpload();
    setSaved(null);
  };

  // leaving the page stops the upload (it can be continued later, but say so first)
  useEffect(() => {
    if (!moving) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [moving]);

  // the connection is back: carry on without being asked
  useEffect(() => {
    if (state !== 'error') return;
    const again = () => { void upload.current?.resume(); };
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, [state]);

  // nothing keeps sending once the screen is gone
  useEffect(() => () => { upload.current?.pause(); }, []);

  // finished, but the answer naming the import was lost: the newest import is this one
  const lostImport = state === 'done' && !progress?.importId;
  useEffect(() => {
    if (!lostImport) return;
    let live = true;
    void newestImportId().then((id) => { if (live) setFallbackImport(id); });
    return () => { live = false; };
  }, [lostImport]);

  const picker = (
    <input ref={input} className="tt-upload__input" type="file" accept={ACCEPT} onChange={onPick} aria-label="Backup file (XML)" tabIndex={-1} />
  );

  if (progress && state === 'done') {
    const importId = progress.importId ?? fallbackImport;
    return (
      <div className="fx-stack tt-upload">
        <Container title="Upload finished" icon="check-circle">
          <div className="fx-stack">
            <Note tone="success">
              <strong>{progress.filename}</strong> is on the server ({formatBytes(progress.totalBytes)}). The import is running now:
              the report shows every message it counts.
            </Note>
            <Meter value={100} done label="Upload progress" />
            <div className="fx-row fx-row--wrap tt-upload__actions">
              {importId
                ? <Button tone="primary" icon="list" onClick={() => navigate(`/imports/${encodeURIComponent(importId)}`)}>Open the import report</Button>
                : <Button tone="primary" icon="list" onClick={() => navigate('/')}>Open the threads</Button>}
              <Button icon="upload" onClick={reset}>Upload another backup</Button>
            </div>
          </div>
        </Container>
      </div>
    );
  }

  if (progress && active) {
    const pct = progress.totalBytes > 0 ? (progress.sentBytes / progress.totalBytes) * 100 : 0;
    const left = progress.bytesPerSecond > 0 ? formatDuration((progress.totalBytes - progress.sentBytes) / progress.bytesPerSecond) : '';
    return (
      <div className="fx-stack tt-upload">
        {picker}
        <Container title="Uploading backup" icon="upload">
          <div className="fx-stack">
            <div className="tt-upload__file">
              <span className="tt-upload__name">{progress.filename}</span>
              <span className="fx-muted fx-small" role="status" aria-live="polite">{statusLine(progress)}</span>
            </div>
            <Meter value={pct} active={moving} label="Upload progress" />
            <div className="tt-upload__figures fx-small">
              <p><strong>{formatBytes(progress.sentBytes)}</strong> of {formatBytes(progress.totalBytes)} sent ({Math.floor(pct)}%)</p>
              <p className="fx-muted">
                {state === 'uploading' && progress.bytesPerSecond > 0
                  ? `${formatBytes(progress.bytesPerSecond)}/s${left ? ` · about ${left} left` : ''}`
                  : state === 'uploading' ? 'Measuring speed…' : ' '}
              </p>
            </div>
            {state === 'retrying' && (
              <Note tone="warning">The connection dropped. Nothing is lost: the upload continues by itself when the connection is back.</Note>
            )}
            {state === 'error' && (
              <Note tone="danger">{progress.error ?? 'The upload stopped.'} What was sent is kept: press Resume to continue.</Note>
            )}
            {state === 'paused' && <Note>Paused. What was sent is kept on the server.</Note>}
            <div className="fx-row fx-row--wrap tt-upload__actions">
              {state === 'paused' || state === 'error'
                ? <Button tone="primary" icon="play" onClick={() => { void upload.current?.resume(); }}>Resume</Button>
                : <Button tone="primary" icon="pause" disabled={state === 'completing'} onClick={() => upload.current?.pause()}>Pause</Button>}
              {(state === 'paused' || state === 'error') && <Button icon="x" onClick={reset}>Choose another file</Button>}
            </div>
            <p className="fx-muted fx-small">Keep this page open while it uploads. If it closes, open it again and pick the same file: it continues where it stopped.</p>
          </div>
        </Container>
      </div>
    );
  }

  return (
    <div className="fx-stack tt-upload">
      {saved && (
        <Note tone="warning">
          The upload of <strong>{saved.filename}</strong> ({formatBytes(saved.size)}) did not finish. Pick the same file again and it
          continues where it stopped.
          <div className="fx-row fx-row--wrap tt-upload__actions">
            <Button size="sm" tone="quiet" icon="trash" onClick={forget}>Forget it</Button>
          </div>
        </Note>
      )}
      <Container title="Upload a backup" icon="upload">
        <div className="fx-stack">
          <div
            className={`tt-upload__drop${over ? ' is-over' : ''}`}
            onDragOver={onDragOver}
            onDragEnter={onDragOver}
            onDragLeave={() => setOver(false)}
            onDrop={onDrop}
          >
            <Icon name="upload" size={28} className="tt-upload__icon" />
            <p><strong>Choose the backup file</strong>, or drop it here</p>
            <p className="fx-muted fx-small">The .xml file from SMS Backup &amp; Restore. Large files are fine: 2 GB and more.</p>
            {picker}
            <Button tone="primary" icon="folder" onClick={() => input.current?.click()}>{saved ? 'Choose the file to continue' : 'Choose file'}</Button>
          </div>
          {refused && <Note tone="danger">{refused}</Note>}
          <p className="fx-muted fx-small">
            The file goes up in small pieces, so a dropped connection never starts it over. It is stored privately on the server and
            imported as soon as it arrives.
          </p>
        </div>
      </Container>
    </div>
  );
}
