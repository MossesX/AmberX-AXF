/**
 * Arrange albums (the Albums screen's Arrange mode, owner only): every album in the owner's order, one row each, with
 *
 *   order     drag the grip (mouse, or a finger on the grip; framework lib-dnd), or Move up / Move down (phone friendly);
 *             saved at once (PUT /api/albums/order), put back as it was when the server says no
 *   name      Rename: the name in place, Save or Cancel (Enter / Esc)
 *   cover     Cover: the album's photos and videos as a strip; a tap makes one the cover
 *   privacy   a Private switch: private albums are seen by the owner and by their private link only
 *
 * Layout only: every colour, size, gap and radius is a theme token; controls are the framework's.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Icon, IconButton, Note, Switch, TextField } from '../axf/react';
import { DragLayer, registerZone, startDrag } from '../axf/libs/dnd';
import { countLine, listAlbumItems, listEveryAlbum, patchAlbum, reorderAlbums, stillOf, type Album, type AlbumMedia } from '../api/albums';
import { setAlbumPrivate } from '../api/share';
import { isHttpError } from '../lib/http';

export const ALBUM_MANAGER_CSS = `
.xg-arrange { display: flex; flex-direction: column; gap: var(--fx-dens-gap-sm); margin: 0; padding: 0; list-style: none; }
.xg-arrange__row {
  display: flex;
  flex-direction: column;
  gap: var(--fx-dens-gap-sm);
  padding: var(--fx-dens-gap-sm) var(--fx-dens-gap-md);
  border: var(--fx-border-w) solid var(--fx-border);
  border-radius: var(--fx-radius-md);
  background: var(--fx-surface);
}
.xg-arrange__main { display: grid; grid-template-columns: auto auto minmax(0, 1fr) auto; align-items: center; gap: var(--fx-dens-gap-sm) var(--fx-dens-gap-md); }
.xg-arrange__grip { min-width: var(--fx-row-h); min-height: var(--fx-row-h); justify-content: center; border-radius: var(--fx-radius-sm); }
.xg-arrange__grip:focus-visible { outline: calc(var(--fx-border-w) * 2) solid var(--fx-focus); }
.xg-arrange__thumb {
  display: flex;
  align-items: center;
  justify-content: center;
  width: calc(var(--fx-row-h) * 1.5);
  height: calc(var(--fx-row-h) * 1.5);
  overflow: hidden;
  border-radius: var(--fx-radius-sm);
  background: var(--fx-surface2);
  color: var(--fx-muted);
}
.xg-arrange__img { display: block; width: 100%; height: 100%; object-fit: cover; }
.xg-arrange__text { display: flex; flex-direction: column; gap: var(--fx-dens-gap-2xs); min-width: 0; }
.xg-arrange__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--fx-type-weights-strong); color: var(--fx-text); }
.xg-arrange__meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fx-type-scale-xs); color: var(--fx-muted); }
.xg-arrange__move { display: flex; align-items: center; gap: var(--fx-dens-gap-2xs); }
.xg-arrange__tools { display: flex; align-items: center; flex-wrap: wrap; gap: var(--fx-dens-gap-sm) var(--fx-dens-gap-md); }
.xg-arrange__grow { flex: 1 1 auto; }
.xg-arrange__form { display: flex; align-items: flex-end; flex-wrap: wrap; gap: var(--fx-dens-gap-sm); }
.xg-arrange__form > :first-child { flex: 1 1 calc(var(--fx-row-h) * 6); min-width: 0; }
.xg-arrange__covers { display: grid; grid-template-columns: repeat(auto-fill, minmax(calc(var(--fx-row-h) * 2), 1fr)); gap: var(--fx-dens-gap-xs); margin: 0; padding: 0; list-style: none; }
.xg-arrange__cover {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 1;
  padding: 0;
  overflow: hidden;
  border: 0;
  border-radius: var(--fx-radius-sm);
  background: var(--fx-surface2);
  color: var(--fx-muted);
  cursor: pointer;
}
.xg-arrange__cover:focus-visible { outline: calc(var(--fx-border-w) * 2) solid var(--fx-focus); outline-offset: var(--fx-border-w); }
.xg-arrange__cover[aria-pressed='true'] { outline: calc(var(--fx-border-w) * 3) solid var(--fx-accent); outline-offset: calc(var(--fx-border-w) * -3); }
.xg-arrange__empty { margin: 0; font-size: var(--fx-type-scale-sm); color: var(--fx-muted); }
:where([data-fx-narrow]) .xg-arrange__row { padding: var(--fx-dens-gap-sm); }
:where([data-fx-narrow]) .xg-arrange__main { gap: var(--fx-dens-gap-xs) var(--fx-dens-gap-sm); }
/* a finger needs 44 px whatever the skin's scale: buttons get the framework's floor from .fx-page; the grip and the
   switch row get the same floor, three and a bit lines of text */
@media (pointer: coarse) {
  .xg-arrange__grip, .xg-arrange__row .fx-switchrow {
    min-width: max(var(--fx-row-h), calc(var(--fx-font-size) * 3.2));
    min-height: max(var(--fx-row-h), calc(var(--fx-font-size) * 3.2));
  }
}
`;

const ZONE = 'xgallery.albums';

/* ---------------- one album ---------------- */

interface RowProps {
  album: Album;
  index: number;
  count: number;
  busy: boolean;
  onMove: (from: number, to: number) => void;
  onChanged: (a: Album) => void;
  onMessage: (tone: 'success' | 'warning' | 'danger', text: string) => void;
}

function Rename({ album, onSaved, onCancel }: { album: Album; onSaved: (a: Album) => void; onCancel: () => void }) {
  const [name, setName] = useState(album.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const t = name.trim();
    if (!t) { setError('Give the album a name.'); return; }
    if (t.length > 120) { setError('Keep the name to 120 characters.'); return; }
    if (t === album.title) { onCancel(); return; }
    setBusy(true);
    setError('');
    try {
      onSaved(await patchAlbum(album.id, { title: t }));
    } catch (err) {
      setBusy(false);
      setError(isHttpError(err) ? err.message : 'Could not rename it. Try again.');
    }
  };
  return (
    <form className="xg-arrange__form" onSubmit={(e) => void submit(e)} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } }} noValidate>
      <TextField label={`New name for “${album.title}”`} value={name} onChange={setName} required autoFocus error={error || undefined} />
      <div className="xg-arrange__tools" role="toolbar" aria-label="Rename" data-axf-toolbar="xgallery.albums.rename">
        <Button size="sm" tone="primary" icon="check" type="submit" busy={busy}>Save name</Button>
        <Button size="sm" tone="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function CoverPicker({ album, onSaved, onClose }: { album: Album; onSaved: (a: Album) => void; onClose: () => void }) {
  const [items, setItems] = useState<AlbumMedia[] | null>(null);
  const [next, setNext] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async (after = '') => {
    setError('');
    try {
      const page = await listAlbumItems(album.id, { limit: 60, after });
      setItems((list) => (after && list ? [...list, ...page.items.filter((m) => !list.some((x) => x.id === m.id))] : page.items));
      setNext(page.next);
    } catch {
      setError('Could not load the album’s photos and videos.');
    }
  }, [album.id]);
  useEffect(() => { void load(); }, [load]);

  const pick = async (m: AlbumMedia) => {
    if (busy) return;
    setBusy(m.id);
    try {
      onSaved(await patchAlbum(album.id, { coverMediaId: m.id }));
    } catch (err) {
      setError(isHttpError(err) ? err.message : 'Could not set the cover. Try again.');
    } finally {
      setBusy('');
    }
  };

  const current = album.cover?.id ?? '';
  return (
    <div className="xg-arrange__text">
      {items === null && !error && <p className="xg-arrange__empty" role="status" aria-live="polite">Loading…</p>}
      {items && !items.length && <p className="xg-arrange__empty">This album is empty. Add photos or videos to it first.</p>}
      {items && items.length > 0 && (
        <>
          <p className="xg-arrange__empty">Tap the photo or video to use as the cover.</p>
          <ul className="xg-arrange__covers" aria-label={`Cover for ${album.title}`}>
            {items.map((m) => {
              const src = stillOf(m);
              const on = m.id === current;
              return (
                <li key={m.id}>
                  <button type="button" className="xg-arrange__cover" data-fx-row aria-pressed={on} disabled={!!busy} aria-label={`${m.kind === 'video' ? 'Video' : 'Photo'}${m.caption ? `: ${m.caption}` : ''}${on ? ', the cover now' : ''}`} onClick={() => void pick(m)}>
                    {src ? <img className="xg-arrange__img" src={src} alt="" loading="lazy" /> : <Icon name={m.kind === 'video' ? 'play' : 'file'} size={16} />}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {error && <Note tone="danger">{error}</Note>}
      <div className="xg-arrange__tools" role="toolbar" aria-label="Cover" data-axf-toolbar="xgallery.albums.cover">
        {next && <Button size="sm" tone="ghost" icon="chevron-down" onClick={() => void load(next)}>More</Button>}
        <Button size="sm" tone="ghost" onClick={onClose}>Close</Button>
      </div>
    </div>
  );
}

function AlbumRow({ album, index, count, busy, onMove, onChanged, onMessage }: RowProps) {
  const [panel, setPanel] = useState<'' | 'rename' | 'cover'>('');
  const [privacyBusy, setPrivacyBusy] = useState(false);
  const still = stillOf(album.cover);

  const setPrivate = async (on: boolean) => {
    if (privacyBusy) return;
    setPrivacyBusy(true);
    onChanged({ ...album, private: on });
    try {
      const p = await setAlbumPrivate(album.id, on);
      onChanged({ ...album, private: p.private, hasPassword: p.hasPassword });
      const posts = p.hiddenPosts ? ` ${p.hiddenPosts} post${p.hiddenPosts === 1 ? '' : 's'} left the public feed.` : '';
      onMessage(p.hiddenPosts ? 'warning' : 'success', on
        ? `“${album.title}” is private: only you and its private link see it.${posts}`
        : `“${album.title}” is public: everyone can see it.`);
    } catch (err) {
      onChanged({ ...album, private: !on });
      onMessage('danger', isHttpError(err) ? `Could not change “${album.title}”: ${err.message}` : `Could not change “${album.title}”. Try again.`);
    } finally {
      setPrivacyBusy(false);
    }
  };

  return (
    <li className="xg-arrange__row" data-axf-drop={ZONE} data-axf-drop-id={album.id}>
      <div className="xg-arrange__main">
        <span
          className="axf-dnd-grip xg-arrange__grip"
          title="Drag to change the order"
          aria-hidden="true"
          onPointerDown={(e) => startDrag(e, { kind: 'album', id: album.id, label: album.title, icon: 'folder' })}
        >
          <Icon name="grip" size={16} />
        </span>
        <span className="xg-arrange__thumb" aria-hidden="true">
          {still ? <img className="xg-arrange__img" src={still} alt="" loading="lazy" /> : <Icon name="folder" size={18} />}
        </span>
        <span className="xg-arrange__text">
          <span className="xg-arrange__name" title={album.title}>{album.title}</span>
          <span className="xg-arrange__meta">{album.private ? 'Private' : 'Public'} · {countLine(album.photoCount, album.videoCount)}</span>
        </span>
        <span className="xg-arrange__move" role="toolbar" aria-label={`Order of ${album.title}`} data-axf-toolbar="xgallery.albums.order">
          <IconButton icon="chevron-up" label={`Move ${album.title} up`} disabled={busy || index === 0} onClick={() => onMove(index, index - 1)} />
          <IconButton icon="chevron-down" label={`Move ${album.title} down`} disabled={busy || index === count - 1} onClick={() => onMove(index, index + 1)} />
        </span>
      </div>
      <div className="xg-arrange__tools" role="toolbar" aria-label={`${album.title} tools`} data-axf-toolbar="xgallery.albums.row">
        <Button size="sm" icon="edit" aria-expanded={panel === 'rename'} onClick={() => setPanel(panel === 'rename' ? '' : 'rename')}>Rename</Button>
        <Button size="sm" icon="star" aria-expanded={panel === 'cover'} onClick={() => setPanel(panel === 'cover' ? '' : 'cover')}>Cover</Button>
        <span className="xg-arrange__grow" />
        <Switch label="Private" checked={!!album.private} disabled={privacyBusy} onChange={(v) => void setPrivate(v)} title={`${album.title}: private or public`} />
      </div>
      {panel === 'rename' && (
        <Rename album={album} onCancel={() => setPanel('')} onSaved={(a) => { onChanged(a); setPanel(''); onMessage('success', `Renamed to “${a.title}”.`); }} />
      )}
      {panel === 'cover' && (
        <CoverPicker album={album} onClose={() => setPanel('')} onSaved={(a) => { onChanged(a); onMessage('success', `New cover for “${a.title}”.`); }} />
      )}
    </li>
  );
}

/* ---------------- the list ---------------- */

export function AlbumManager({ onChanged }: { onChanged: () => void }) {
  const [albums, setAlbums] = useState<Album[] | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'warning' | 'danger'; text: string } | null>(null);
  const listRef = useRef<Album[] | null>(null);
  listRef.current = albums;

  const load = useCallback(async () => {
    setError(false);
    try { setAlbums(await listEveryAlbum()); } catch { setError(true); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = useCallback(async (next: Album[], before: Album[], moved: Album, to: number) => {
    setAlbums(next);
    setBusy(true);
    try {
      await reorderAlbums(next.map((a) => a.id));
      setMessage({ tone: 'success', text: `“${moved.title}” is number ${to + 1} of ${next.length} now.` });
      onChanged();
    } catch (err) {
      setAlbums(before);
      if (isHttpError(err, 409)) { setMessage({ tone: 'warning', text: 'The albums changed in the meantime. They have been read again.' }); void load(); }
      else setMessage({ tone: 'danger', text: isHttpError(err) ? `Could not save the order: ${err.message}` : 'Could not save the order. Try again.' });
    } finally {
      setBusy(false);
    }
  }, [load, onChanged]);

  const move = useCallback((from: number, to: number) => {
    const list = listRef.current;
    if (!list || busy || from === to || to < 0 || to >= list.length) return;
    const next = [...list];
    const [a] = next.splice(from, 1);
    next.splice(to, 0, a!);
    void save(next, list, a!, to);
  }, [busy, save]);

  // drag and drop: a row dropped before or after another row
  useEffect(() => registerZone(ZONE, {
    accepts: (p, id) => p.kind === 'album' && p.id !== id,
    positions: () => ['before', 'after'],
    drop: (p, id, pos) => {
      const list = listRef.current ?? [];
      const from = list.findIndex((a) => a.id === p.id);
      let to = list.findIndex((a) => a.id === id);
      if (from < 0 || to < 0) return;
      if (pos === 'after') to += 1;
      if (from < to) to -= 1;
      move(from, to);
    },
  }), [move]);

  const changed = (a: Album) => {
    setAlbums((list) => (list ? list.map((x) => (x.id === a.id ? { ...x, ...a } : x)) : list));
    onChanged();
  };

  if (error) {
    return <Note tone="warning">Could not load the albums. <Button size="sm" tone="ghost" icon="refresh" onClick={() => void load()}>Try again</Button></Note>;
  }
  if (!albums) return <p className="xg-arrange__empty" role="status" aria-live="polite">Loading albums…</p>;
  if (!albums.length) return <p className="xg-arrange__empty">No albums yet. New album starts one.</p>;

  return (
    <div className="fx-page">
      <style>{ALBUM_MANAGER_CSS}</style>
      <p className="xg-arrange__empty">Drag an album by its grip, or use the arrows, to change the order everyone sees.</p>
      {message && (
        <Note tone={message.tone}>
          {message.text} <Button size="sm" tone="ghost" icon="x" onClick={() => setMessage(null)}>Dismiss</Button>
        </Note>
      )}
      <ol className="xg-arrange" aria-label="Albums in order" aria-busy={busy || undefined}>
        {albums.map((a, i) => (
          <AlbumRow
            key={a.id}
            album={a}
            index={i}
            count={albums.length}
            busy={busy}
            onMove={move}
            onChanged={changed}
            onMessage={(tone, text) => setMessage({ tone, text })}
          />
        ))}
      </ol>
      <DragLayer />
    </div>
  );
}
