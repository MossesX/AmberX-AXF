/**
 * One photo or video, large (/m/:id). A photo is shown whole; a video plays in the browser's own player (the file
 * route answers range requests, so it seeks). Under it: the caption, when it was posted, and the likes and comments
 * slot. The owner can edit the caption and delete the item, and mark it as a favorite. Full screen (or a tap on the
 * photo) opens it in the full-screen viewer, as large as the screen allows both ways up.
 *
 * A private item the visitor may not see answers 404, so it reads the same as one that does not exist.
 */
import { Suspense, lazy, useEffect, useState, type CSSProperties, type ComponentType, type FormEvent } from 'react';
import { Button, Chip, Icon, Note, TextField, askYesNo } from '../axf/react';
import { CAPTION_MAX, deleteMedia, formatBytes, formatDuration, getMedia, isAbort, mediaErrorMessage, patchCaption, type Media } from '../api/media';
import { favoriteErrorMessage, setFavorite } from '../api/favorites';
import { currentShare } from '../api/social';
import { useGalleryViewer } from '../components/GalleryViewer';
import { isHttpError } from '../lib/http';
import { navigate } from '../lib/router';
import { useOwnerState } from '../lib/session';
import { CTX, rememberMedia, useGalleryChanged, useScreen } from '../gallery/live';
import type { ViewProps } from '../lib/views';

export const path = '/m/:id';
export const title = 'Photo or video';
export const icon = 'file';

/* ---------------- likes and comments slot ---------------- */

type SocialComponent = ComponentType<{ id: string }>;
interface SocialModule { MediaSocial?: SocialComponent; default?: SocialComponent }

/**
 * `../components/Social` belongs to the likes and comments step. It is looked up by pattern, never imported by
 * name, so this screen builds and runs with or without that file: absent, the slot renders nothing.
 */
const socialModules = import.meta.glob<SocialModule>('../components/Social.tsx');
const loadSocial = socialModules['../components/Social.tsx'];
const Nothing: SocialComponent = () => null;
const LazySocial = loadSocial
  ? lazy(async () => {
      try {
        const mod = await loadSocial();
        return { default: mod.MediaSocial ?? mod.default ?? Nothing };
      } catch {
        return { default: Nothing };
      }
    })
  : null;

function MediaSocial({ id }: { id: string }) {
  if (!LazySocial) return null;
  return <Suspense fallback={null}><LazySocial id={id} /></Suspense>;
}

/* ---------------- layout (tokens only) ---------------- */

const page: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--fx-dens-gap-md)', minInlineSize: 0 };
const bar: CSSProperties = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--fx-dens-gap-sm)' };
const grow: CSSProperties = { flex: '1 1 auto' };
const stage: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  minInlineSize: 0,
  overflow: 'hidden',
  borderRadius: 'var(--fx-radius-lg)',
  background: 'var(--fx-surface3)',
};
/** The media never grows past the window: the bar above and the caption below stay in reach. */
const media: CSSProperties = {
  display: 'block',
  maxInlineSize: '100%',
  maxBlockSize: 'calc(100dvh - var(--fx-row-h) * 12)',
  inlineSize: 'auto',
  blockSize: 'auto',
  objectFit: 'contain',
};
const video: CSSProperties = { ...media, inlineSize: '100%', background: 'var(--fx-surface3)' };
const info: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--fx-dens-gap-xs)', minInlineSize: 0 };
const captionText: CSSProperties = {
  margin: 0,
  fontSize: 'var(--fx-type-scale-lg)',
  fontWeight: 'var(--fx-type-weights-strong)',
  lineHeight: 'var(--fx-type-line-tight)',
  color: 'var(--fx-text)',
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
};
const meta: CSSProperties = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--fx-dens-gap-sm)', fontSize: 'var(--fx-type-scale-sm)' };
const missing: CSSProperties = { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--fx-dens-gap-md)', padding: 'var(--fx-dens-gap-4xl) var(--fx-dens-gap-lg)' };

/* ---------------- helpers ---------------- */

function back(): void {
  if (window.history.length > 1) window.history.back();
  else navigate('/');
}

function longDate(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/* ---------------- caption editor (owner) ---------------- */

function CaptionEditor({ item, onSaved, onCancel }: { item: Media; onSaved: (m: Media) => void; onCancel: () => void }) {
  const [text, setText] = useState(item.caption);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const over = text.length > CAPTION_MAX;

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy || over) return;
    setBusy(true);
    setError('');
    try {
      onSaved(await patchCaption(item.id, text.trim()));
    } catch (err) {
      setError(mediaErrorMessage(err));
      setBusy(false);
    }
  };

  return (
    <form className="fx-form" onSubmit={(e) => void save(e)} noValidate>
      <div className="fx-stack fx-stack--sm">
        <TextField
          label="Caption"
          value={text}
          onChange={setText}
          rows={3}
          autoFocus
          disabled={busy}
          placeholder="Say something about it"
          hint={`${text.length} of ${CAPTION_MAX}`}
          error={over ? `Keep it to ${CAPTION_MAX} characters.` : error || undefined}
        />
        <div className="fx-row" role="toolbar" aria-label="Caption">
          <Button tone="primary" icon="check" busy={busy} disabled={over} onClick={() => void save()}>Save</Button>
          <Button tone="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
        </div>
      </div>
    </form>
  );
}

/* ---------------- screen ---------------- */

type Load = { state: 'loading' } | { state: 'ready'; item: Media } | { state: 'missing' } | { state: 'error'; message: string };

export function Component({ params }: ViewProps) {
  const id = params.id ?? '';
  const isOwner = useOwnerState() === 'owner';
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState('');
  const [faving, setFaving] = useState(false);
  const viewer = useGalleryViewer({
    noDetails: true,
    linkFor: (m) => {
      const url = new URL(`/m/${encodeURIComponent(m.id)}`, window.location.href);
      const share = currentShare();
      if (share) url.searchParams.set('share', share);
      return { url: url.href };
    },
    onFavorite: (_id, on) => setLoad((l) => (l.state === 'ready' ? { state: 'ready', item: { ...l.item, favorite: on } } : l)),
  });

  useEffect(() => {
    const ctl = new AbortController();
    setLoad({ state: 'loading' });
    setEditing(false);
    setActionError('');
    getMedia(id, ctl.signal).then(
      (item) => { if (!ctl.signal.aborted) setLoad({ state: 'ready', item }); },
      (e: unknown) => {
        if (ctl.signal.aborted || isAbort(e)) return;
        setLoad(isHttpError(e, 400, 404) ? { state: 'missing' } : { state: 'error', message: mediaErrorMessage(e) });
      },
    );
    return () => ctl.abort();
    // the owner's answer carries more (private, file name): ask again when sign-in state settles
  }, [id, isOwner, attempt]);

  // Escape goes back, unless the person is typing or using the player
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== 'Escape' || e.defaultPrevented || t?.closest('input, textarea, select, video, [contenteditable="true"], [role="dialog"]')) return;
      back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const item = load.state === 'ready' ? load.item : undefined;

  // what the menus and voice act on: this photo or video ("favorite", "copy to Trip", "delete", "full screen")
  useEffect(() => { if (item) rememberMedia([{ id: item.id, kind: item.kind, caption: item.caption, favorite: item.favorite }]); }, [item]);
  useGalleryChanged((what) => { if (what === 'media') setAttempt((n) => n + 1); });
  useScreen({ screen: 'media', mediaId: id, ...(item ? { view: () => viewer.open([item], 0) } : {}) });

  // the tab title follows the caption
  useEffect(() => {
    if (!item?.caption) return;
    const before = document.title;
    const short = item.caption.length > 60 ? `${item.caption.slice(0, 60)}…` : item.caption;
    document.title = before.includes(' · ') ? `${short} · ${before.split(' · ').pop()}` : short;
    return () => { document.title = before; };
  }, [item?.id, item?.caption]);

  if (load.state === 'loading') return <div className="fx-empty" role="status" aria-live="polite">Loading…</div>;

  if (load.state === 'missing') {
    return (
      <div style={missing}>
        <p className="fx-muted">That photo or video isn’t in the gallery.</p>
        <Button tone="primary" icon="home" onClick={() => navigate('/')}>Back to the gallery</Button>
      </div>
    );
  }

  if (load.state === 'error' || !item) {
    return (
      <div style={missing}>
        <Note tone="danger">{load.state === 'error' ? load.message : 'That did not work.'}</Note>
        <Button icon="refresh" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
      </div>
    );
  }

  // asks in the framework's own question box (never the browser's confirm)
  const askRemove = async () => {
    const yes = await askYesNo({
      title: `Delete this ${item.kind === 'video' ? 'video' : 'photo'}?`,
      message: 'It is removed from every album and cannot be brought back.',
      yes: 'Delete',
      no: 'Keep',
      danger: true,
    });
    if (yes) void remove();
  };

  const remove = async () => {
    setDeleting(true);
    setActionError('');
    try {
      await deleteMedia(item.id);
      back();
    } catch (e) {
      setActionError(mediaErrorMessage(e));
      setDeleting(false);
    }
  };

  const toggleFavorite = async () => {
    if (faving) return;
    const on = !item.favorite;
    setFaving(true);
    setActionError('');
    setLoad({ state: 'ready', item: { ...item, favorite: on } });
    try {
      await setFavorite('media', item.id, on);
    } catch (e) {
      setLoad({ state: 'ready', item: { ...item, favorite: !on } });
      setActionError(favoriteErrorMessage(e));
    } finally {
      setFaving(false);
    }
  };

  const isVideo = item.kind === 'video';
  const when = longDate(item.createdAt);

  return (
    <article style={page} data-kind={item.kind} data-fx-ctx-target={CTX.media} data-fx-ctx-payload={item.id}>
      <div style={bar} role="toolbar" aria-label={isVideo ? 'Video' : 'Photo'}>
        <Button tone="ghost" size="sm" icon="arrow-left" onClick={back}>Back</Button>
        <span style={grow} />
        <Button size="sm" icon="maximize" onClick={() => viewer.open([item], 0)}>Full screen</Button>
        {isOwner && (
          <Button size="sm" icon="star" aria-pressed={!!item.favorite} busy={faving} onClick={() => void toggleFavorite()}>
            {item.favorite ? 'Favorite' : 'Add to favorites'}
          </Button>
        )}
        {isOwner && !editing && (
          <Button size="sm" icon="edit" disabled={deleting} onClick={() => setEditing(true)}>{item.caption ? 'Edit caption' : 'Add caption'}</Button>
        )}
        {isOwner && (
          <Button tone="danger" size="sm" icon="trash" busy={deleting} onClick={() => void askRemove()}>Delete</Button>
        )}
      </div>

      {actionError && <Note tone="danger">{actionError}</Note>}

      <figure style={{ ...stage, margin: 0 }}>
        {isVideo ? (
          <video
            key={item.id}
            style={video}
            src={item.url}
            poster={item.thumbUrl ?? undefined}
            controls
            playsInline
            preload="metadata"
            aria-label={item.caption || 'Video'}
          />
        ) : (
          <img style={{ ...media, cursor: 'zoom-in' }} onClick={() => viewer.open([item], 0)} src={item.url} alt={item.caption} decoding="async" draggable={false} width={item.width ?? undefined} height={item.height ?? undefined} />
        )}
      </figure>

      <div style={info}>
        {editing
          ? <CaptionEditor item={item} onCancel={() => setEditing(false)} onSaved={(m) => { setLoad({ state: 'ready', item: m }); setEditing(false); }} />
          : item.caption && <h1 style={captionText}>{item.caption}</h1>}
        <div style={meta} className="fx-muted">
          {when && <time dateTime={item.createdAt}>{when}</time>}
          {isVideo && !!item.duration && <span><Icon name="play" size={10} /> {formatDuration(item.duration)}</span>}
          {item.private && <Chip tone="warning">Private</Chip>}
          {isOwner && item.filename && <span>{item.filename} · {formatBytes(item.size)}</span>}
        </div>
      </div>

      <MediaSocial id={item.id} />
      {viewer.element}
    </article>
  );
}
