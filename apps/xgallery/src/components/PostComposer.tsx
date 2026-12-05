/**
 * PostComposer: the owner writes a post. Text, photos and videos, or both: media is picked from the library or
 * uploaded on the spot (`POST /api/media`, one file per request, each with its own progress), then Post publishes it.
 * A visitor gets nothing here; the server refuses the write anyway.
 *
 *   <PostComposer onPosted={(post) => …} />
 *
 * Media from a private album cannot go on a post, so the library picker shows those locked. Layout only below: every
 * colour, size, gap and radius is a theme token; controls are the framework's.
 */
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Button, Container, Icon, IconButton, Meter, Note, TextField } from '../axf/react';
import { POST_MEDIA_MAX, POST_TEXT_MAX, createPost, feedErrorMessage, type Post } from '../api/feed';
import { formatDuration, isAbort, listMedia, mediaErrorMessage, uploadMedia, type Media } from '../api/media';
import { useOwnerState } from '../lib/session';

export interface PostComposerProps {
  /** Called with the new post once the server has it. */
  onPosted?: (post: Post) => void;
  className?: string;
}

interface Upload {
  key: string;
  name: string;
  /** 0–100 of the bytes sent */
  percent: number;
  error?: string;
}

/* ---------------- layout (tokens only) ---------------- */

const CSS = `
.xg-composer { display: flex; flex-direction: column; gap: var(--fx-dens-gap-xl); min-width: 0; }
.xg-composer__bar { display: flex; align-items: center; flex-wrap: wrap; gap: var(--fx-dens-gap-sm); }
.xg-composer__grow { flex: 1 1 auto; }
.xg-composer__count { font-size: var(--fx-type-scale-sm); color: var(--fx-muted); font-variant-numeric: tabular-nums; }
.xg-composer__file { display: none; }
.xg-composer__strip {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(calc(var(--fx-row-h) * 2.5), 1fr));
  gap: var(--fx-dens-gap-xs);
  margin: 0;
  padding: 0;
  list-style: none;
}
.xg-composer__thumb {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  aspect-ratio: 1;
  overflow: hidden;
  border-radius: var(--fx-radius-sm);
  background: var(--fx-surface2);
  color: var(--fx-muted);
}
.xg-composer__img { display: block; width: 100%; height: 100%; object-fit: cover; }
.xg-composer__remove { position: absolute; top: var(--fx-dens-gap-2xs); right: var(--fx-dens-gap-2xs); }
.xg-composer__badge {
  position: absolute;
  display: inline-flex;
  align-items: center;
  gap: var(--fx-dens-gap-2xs);
  left: var(--fx-dens-gap-2xs);
  bottom: var(--fx-dens-gap-2xs);
  padding: var(--fx-dens-gap-2xs) var(--fx-dens-gap-xs);
  border-radius: var(--fx-radius-sm);
  font-size: var(--fx-type-scale-xs);
  font-variant-numeric: tabular-nums;
  color: var(--fx-text);
  background: color-mix(in srgb, var(--fx-bg) calc(var(--fx-opacity-glass) * 100%), transparent);
  backdrop-filter: blur(var(--fx-blur));
  pointer-events: none;
}
.xg-composer__uploads { display: flex; flex-direction: column; gap: var(--fx-dens-gap-sm); margin: 0; padding: 0; list-style: none; }
.xg-composer__upload { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: var(--fx-dens-gap-xs) var(--fx-dens-gap-sm); font-size: var(--fx-type-scale-sm); }
.xg-composer__upload-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fx-text); }
.xg-composer__upload-state { grid-column: 1 / -1; color: var(--fx-muted); }
.xg-composer__upload-state[data-failed] { color: var(--fx-danger); }
.xg-composer__picker {
  display: flex;
  flex-direction: column;
  gap: var(--fx-dens-gap-sm);
  padding: var(--fx-dens-gap-md);
  border: var(--fx-border-w) solid var(--fx-border);
  border-radius: var(--fx-radius-md);
  background: var(--fx-surface2);
}
.xg-composer__picker-head { display: flex; align-items: center; flex-wrap: wrap; gap: var(--fx-dens-gap-sm); font-size: var(--fx-type-scale-sm); color: var(--fx-muted); }
.xg-composer__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(calc(var(--fx-row-h) * 2.5), 1fr));
  gap: var(--fx-dens-gap-xs);
  max-height: calc(var(--fx-row-h) * 9);
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;
}
.xg-composer__pick {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  aspect-ratio: 1;
  margin: 0;
  padding: 0;
  overflow: hidden;
  border: 0;
  border-radius: var(--fx-radius-sm);
  background: var(--fx-surface3);
  color: var(--fx-muted);
  cursor: pointer;
}
.xg-composer__pick:focus-visible { outline: calc(var(--fx-border-w) * 2) solid var(--fx-focus); outline-offset: calc(var(--fx-border-w) * -2); }
.xg-composer__pick[aria-pressed='true'] { outline: calc(var(--fx-border-w) * 3) solid var(--fx-accent); outline-offset: calc(var(--fx-border-w) * -3); }
.xg-composer__pick:disabled { cursor: not-allowed; opacity: var(--fx-opacity-disabled); }
.xg-composer__tick {
  position: absolute;
  top: var(--fx-dens-gap-2xs);
  right: var(--fx-dens-gap-2xs);
  display: inline-flex;
  padding: var(--fx-dens-gap-2xs);
  border-radius: var(--fx-radius-sm);
  color: var(--fx-accent-text);
  background: var(--fx-accent);
}
.xg-composer__more { display: flex; justify-content: center; }
`;

const ACCEPT = 'image/*,video/*,.heic,.heif,.avif';
const PICKER_PAGE = 60;

let serial = 0;

const stillOf = (m: Media): string | null => m.thumbUrl ?? (m.kind === 'photo' ? m.url : null);
const describe = (m: Media): string => `${m.kind === 'video' ? 'Video' : 'Photo'}${m.caption ? `: ${m.caption}` : ''}`;

/* ---------------- library picker ---------------- */

function LibraryPicker({ picked, full, onToggle, onClose }: { picked: Set<string>; full: boolean; onToggle: (m: Media) => void; onClose: () => void }) {
  const [items, setItems] = useState<Media[]>([]);
  const [next, setNext] = useState('');
  const [phase, setPhase] = useState<'loading' | 'idle'>('loading');
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);

  const load = useCallback(async (cursor: string) => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setPhase('loading');
    setError('');
    try {
      const page = await listMedia({ cursor, limit: PICKER_PAGE, signal: ctl.signal });
      if (ctl.signal.aborted) return;
      setItems((have) => {
        const seen = new Set(have.map((m) => m.id));
        return [...have, ...page.items.filter((m) => !seen.has(m.id))];
      });
      setNext(page.next);
      setPhase('idle');
    } catch (e) {
      if (ctl.signal.aborted || isAbort(e)) return;
      setError(mediaErrorMessage(e));
      setPhase('idle');
    }
  }, []);

  useEffect(() => {
    void load('');
    return () => abort.current?.abort();
  }, [load]);

  return (
    <section className="xg-composer__picker" aria-label="Pick from the library">
      <div className="xg-composer__picker-head" role="toolbar" aria-label="Library picker">
        <span>Tap to add or take off. {full ? `A post holds ${POST_MEDIA_MAX} at most.` : 'Locked ones are in a private album.'}</span>
        <span className="xg-composer__grow" />
        <Button size="sm" tone="ghost" icon="check" onClick={onClose}>Done</Button>
      </div>
      {items.length > 0 && (
        <ul className="xg-composer__grid">
          {items.map((m) => {
            const on = picked.has(m.id);
            const still = stillOf(m);
            const locked = m.private === true;
            return (
              <li key={m.id}>
                <button
                  type="button"
                  data-fx-row
                  className="xg-composer__pick"
                  aria-pressed={on}
                  aria-label={`${describe(m)}${locked ? ' (private, cannot be posted)' : ''}`}
                  title={locked ? 'In a private album: it cannot go on a post' : m.caption || undefined}
                  disabled={locked || (full && !on)}
                  onClick={() => onToggle(m)}
                >
                  {still ? <img className="xg-composer__img" src={still} alt="" loading="lazy" decoding="async" draggable={false} /> : <Icon name={m.kind === 'video' ? 'play' : 'file'} size={18} />}
                  {m.kind === 'video' && <span className="xg-composer__badge"><Icon name="play" size={10} />{m.duration ? formatDuration(m.duration) : 'Video'}</span>}
                  {locked && <span className="xg-composer__badge"><Icon name="lock" size={10} /></span>}
                  {on && <span className="xg-composer__tick" aria-hidden="true"><Icon name="check" size={12} /></span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {phase === 'idle' && !items.length && !error && <span className="fx-muted">The library is empty. Upload a photo or video to post it.</span>}
      {phase === 'loading' && !items.length && <span className="fx-muted" role="status" aria-live="polite">Loading…</span>}
      {error && <Note tone="danger">{error}</Note>}
      {(error || (!!next && items.length > 0)) && (
        <div className="xg-composer__more">
          <Button size="sm" tone="ghost" icon={error ? 'refresh' : undefined} busy={phase === 'loading'} onClick={() => void load(items.length ? next : '')}>
            {error ? 'Try again' : phase === 'loading' ? 'Loading…' : 'Show more'}
          </Button>
        </div>
      )}
    </section>
  );
}

/* ---------------- composer ---------------- */

export function PostComposer({ onPosted, className }: PostComposerProps) {
  const owner = useOwnerState() === 'owner';
  const [text, setText] = useState('');
  const [media, setMedia] = useState<Media[]>([]);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [picking, setPicking] = useState(false);
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement | null>(null);
  const controllers = useRef(new Map<string, AbortController>());
  const alive = useRef(true);
  // The upload loop reads how many are attached now, not when it started.
  const mediaRef = useRef(media);
  mediaRef.current = media;

  useEffect(() => {
    alive.current = true;
    const running = controllers.current;
    return () => { alive.current = false; running.forEach((c) => c.abort()); running.clear(); };
  }, []);

  const attach = useCallback((m: Media) => {
    setMedia((have) => (have.some((x) => x.id === m.id) || have.length >= POST_MEDIA_MAX ? have : [...have, m]));
  }, []);
  const detach = (id: string) => setMedia((have) => have.filter((m) => m.id !== id));
  const toggle = (m: Media) => { if (media.some((x) => x.id === m.id)) detach(m.id); else attach(m); };
  const patchUpload = (key: string, change: Partial<Upload>) => {
    if (alive.current) setUploads((all) => all.map((u) => (u.key === key ? { ...u, ...change } : u)));
  };
  const dropUpload = (key: string) => { if (alive.current) setUploads((all) => all.filter((u) => u.key !== key)); };

  /** One file after another: each has its own progress bar, error and cancel; what uploads is attached to the post. */
  const uploadFiles = async (files: File[]) => {
    const room = POST_MEDIA_MAX - mediaRef.current.length - controllers.current.size;
    const batch = files.slice(0, Math.max(0, room)).map((file) => ({ file, key: `c${++serial}`, ctl: new AbortController() }));
    if (batch.length < files.length) setError(`A post holds at most ${POST_MEDIA_MAX} photos and videos. ${files.length - batch.length} left out.`);
    else setError('');
    if (!batch.length) return;
    for (const b of batch) controllers.current.set(b.key, b.ctl);
    setUploads((all) => [...all, ...batch.map((b) => ({ key: b.key, name: b.file.name, percent: 0 }))]);
    for (const { file, key, ctl } of batch) {
      try {
        const item = await uploadMedia(file, { signal: ctl.signal, onProgress: (p) => patchUpload(key, { percent: p.percent }) });
        if (alive.current) attach(item);
        dropUpload(key);
      } catch (e) {
        if (isAbort(e)) dropUpload(key);
        else patchUpload(key, { percent: 0, error: mediaErrorMessage(e) });
      } finally {
        controllers.current.delete(key);
      }
    }
  };

  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = ''; // the same file can be picked again
    if (files.length) void uploadFiles(files);
  };

  const cancelUpload = (key: string) => {
    const ctl = controllers.current.get(key);
    if (ctl) ctl.abort(); else dropUpload(key);
  };

  const uploading = uploads.some((u) => !u.error);
  const textOver = text.length > POST_TEXT_MAX;
  const full = media.length >= POST_MEDIA_MAX;
  const canPost = !posting && !uploading && !textOver && (text.trim().length > 0 || media.length > 0);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!canPost) return;
    setPosting(true);
    setError('');
    try {
      const post = await createPost({ text, mediaIds: media.map((m) => m.id) });
      setText('');
      setMedia([]);
      setUploads([]);
      setPicking(false);
      onPosted?.(post);
    } catch (err) {
      setError(feedErrorMessage(err));
    } finally {
      setPosting(false);
    }
  };

  if (!owner) return null;

  return (
    <Container className={className} title="New post" icon="edit">
      <style>{CSS}</style>
      <form className="xg-composer" onSubmit={(e) => void submit(e)} aria-label="New post">
        <TextField
          label="What is new?"
          value={text}
          onChange={setText}
          rows={3}
          disabled={posting}
          placeholder="Say something, add photos or videos, or both."
          error={textOver ? `Keep it to ${POST_TEXT_MAX.toLocaleString()} characters.` : undefined}
        />

        {media.length > 0 && (
          <ul className="xg-composer__strip" aria-label="On this post">
            {media.map((m) => {
              const still = stillOf(m);
              return (
                <li key={m.id} className="xg-composer__thumb">
                  {still ? <img className="xg-composer__img" src={still} alt={describe(m)} loading="lazy" decoding="async" draggable={false} /> : <Icon name={m.kind === 'video' ? 'play' : 'file'} size={18} />}
                  {m.kind === 'video' && <span className="xg-composer__badge"><Icon name="play" size={10} />{m.duration ? formatDuration(m.duration) : 'Video'}</span>}
                  <IconButton className="xg-composer__remove" icon="x" label={`Take ${describe(m)} off the post`} disabled={posting} onClick={() => detach(m.id)} />
                </li>
              );
            })}
          </ul>
        )}

        {uploads.length > 0 && (
          <ul className="xg-composer__uploads" aria-label="Uploads">
            {uploads.map((u) => (
              <li key={u.key} className="xg-composer__upload">
                <span className="xg-composer__upload-name" title={u.name}>{u.name}</span>
                <IconButton icon="x" label={u.error ? `Dismiss ${u.name}` : `Cancel ${u.name}`} onClick={() => cancelUpload(u.key)} />
                {u.error
                  ? <span className="xg-composer__upload-state" data-failed role="alert">{u.error}</span>
                  : (
                    <span className="xg-composer__upload-state">
                      <Meter small value={u.percent} active label={`${u.name}: ${u.percent >= 100 ? 'finishing' : `uploading ${Math.round(u.percent)}%`}`} />
                    </span>
                  )}
              </li>
            ))}
          </ul>
        )}

        {picking && <LibraryPicker picked={new Set(media.map((m) => m.id))} full={full} onToggle={toggle} onClose={() => setPicking(false)} />}

        {error && <Note tone="danger">{error}</Note>}

        <div className="xg-composer__bar" role="toolbar" aria-label="New post">
          <Button icon="grid" aria-expanded={picking} disabled={posting} onClick={() => setPicking((v) => !v)}>From library</Button>
          <Button icon="upload" disabled={posting || full} onClick={() => input.current?.click()}>Upload</Button>
          <input ref={input} className="xg-composer__file" type="file" multiple accept={ACCEPT} tabIndex={-1} aria-hidden="true" onChange={onPick} />
          {media.length > 0 && <span className="xg-composer__count">{media.length} of {POST_MEDIA_MAX}</span>}
          <span className="xg-composer__grow" />
          <Button type="submit" tone="primary" icon="arrow-right" busy={posting} disabled={!canPost}>
            {posting ? 'Posting…' : uploading ? 'Uploading…' : 'Post'}
          </Button>
        </div>
      </form>
    </Container>
  );
}

export default PostComposer;
