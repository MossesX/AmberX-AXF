/**
 * Albums (/albums). Every album as a card: its cover, title and what it holds; a lock mark on a private one (the owner
 * alone ever sees those), in the owner's order. The owner also gets New album, which creates the album and opens it,
 * Favorites, Library (every photo and video, to select several) and Arrange (components/AlbumManager: reorder by drag
 * or by arrows, rename, pick a cover, switch between public and private).
 *
 * Layout only below: every colour, size, gap and radius is a theme token; controls are the framework's.
 */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button, Container, Note, TextField } from '../axf/react';
import { createAlbum, listAlbums, useIsOwner, type Album } from '../api/albums';
import { AlbumCard, ALBUM_CARD_CSS } from '../components/AlbumCard';
import { AlbumManager } from '../components/AlbumManager';
import { isHttpError } from '../lib/http';
import { navigate, useLocation } from '../lib/router';
import { useGalleryChanged, useScreen } from '../gallery/live';

export const path = '/albums';
export const title = 'Albums';
export const icon = 'folder';
export const nav = { label: 'Albums', icon: 'folder', order: 30 };

const CSS = `
.xg-albums { display: flex; flex-direction: column; gap: var(--fx-dens-gap-lg); padding: var(--fx-dens-gap-lg); min-width: 0; }
.xg-albums__head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--fx-dens-gap-sm) var(--fx-dens-gap-md); }
.xg-albums__titles { display: flex; align-items: baseline; flex-wrap: wrap; gap: var(--fx-dens-gap-xs) var(--fx-dens-gap-md); min-width: 0; }
.xg-albums__title { margin: 0; font-family: var(--fx-font-display); font-size: var(--fx-type-scale-2xl); color: var(--fx-text); }
.xg-albums__sub { margin: 0; font-size: var(--fx-type-scale-sm); color: var(--fx-muted); }
.xg-albums__bar { display: flex; align-items: center; gap: var(--fx-dens-gap-sm); }
.xg-albums__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(calc(var(--fx-row-h) * 6), 1fr));
  gap: var(--fx-dens-gap-lg) var(--fx-dens-gap-md);
}
.xg-albums__form { display: flex; flex-direction: column; gap: var(--fx-dens-gap-md); }
.xg-albums__empty { margin: 0; padding: var(--fx-dens-gap-xl); text-align: center; color: var(--fx-muted); }
.xg-albums__more { display: flex; justify-content: center; }
:where([data-fx-narrow]) .xg-albums { padding: var(--fx-dens-gap-sm); gap: var(--fx-dens-gap-md); }
:where([data-fx-narrow]) .xg-albums__title { font-size: var(--fx-type-scale-lg); }
:where([data-fx-narrow]) .xg-albums__grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--fx-dens-gap-md) var(--fx-dens-gap-sm); }
`;

function NewAlbumForm({ onCancel, initialName = '' }: { onCancel: () => void; initialName?: string }) {
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const t = name.trim();
    if (!t) { setError('Give the album a name.'); return; }
    if (t.length > 120) { setError('Keep the name to 120 characters.'); return; }
    setBusy(true);
    setError('');
    try {
      const album = await createAlbum({ title: t, description: description.trim() || undefined });
      navigate(`/albums/${encodeURIComponent(album.id)}`);
    } catch (err) {
      setBusy(false);
      setError(isHttpError(err) ? err.message : 'Could not create the album. Try again.');
    }
  };

  return (
    <Container title="New album" icon="plus">
      <form className="xg-albums__form" onSubmit={(e) => void submit(e)} noValidate>
        <TextField label="Name" value={name} onChange={setName} required autoFocus error={error || undefined} />
        <TextField label="Description" value={description} onChange={setDescription} rows={3} hint="Optional. Shown at the top of the album." />
        <div className="xg-albums__bar" role="toolbar" aria-label="New album">
          <Button tone="primary" icon="check" type="submit" busy={busy}>Create album</Button>
          <Button tone="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>
        </div>
      </form>
    </Container>
  );
}

export function Component() {
  const owner = useIsOwner();
  const [albums, setAlbums] = useState<Album[]>([]);
  const [next, setNext] = useState('');
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [more, setMore] = useState(false);
  const [creating, setCreating] = useState(false);
  const [arranging, setArranging] = useState(false);
  const [stale, setStale] = useState(false);
  const [newName, setNewName] = useState('');
  const location = useLocation();

  const load = useCallback(async () => {
    setState('loading');
    try {
      const page = await listAlbums({ limit: 60, sort: 'manual' });
      setAlbums(page.items);
      setNext(page.next);
      setState('ready');
    } catch {
      setState('error');
    }
  }, []);

  // the owner sees private albums too: ask again when the session changes
  useEffect(() => { void load(); }, [load, owner]);

  // a menu or voice changed an album: read them again
  useGalleryChanged((what) => { if (what === 'albums' && !arranging) void load(); });

  const startNew = (name: string) => { setArranging(false); setNewName(name); setCreating(true); };
  // ?new=<name> (New album from another screen's menu or by voice): open the form, then drop it from the address
  useEffect(() => {
    const want = new URLSearchParams(location.search).get('new');
    if (want === null || !owner) return;
    startNew(want === '1' ? '' : want);
    navigate('/albums', { replace: true });
  }, [location.search, owner]);

  useScreen({ screen: 'albums', reload: () => void load(), ...(owner ? { newAlbum: startNew } : {}) });

  const loadMore = async () => {
    if (!next || more) return;
    setMore(true);
    try {
      const page = await listAlbums({ limit: 60, sort: 'manual', after: next });
      setAlbums((list) => [...list, ...page.items.filter((a) => !list.some((b) => b.id === a.id))]);
      setNext(page.next);
    } catch {
      setState('error');
    } finally {
      setMore(false);
    }
  };

  const privateCount = albums.filter((a) => a.private).length;
  const sub = state !== 'ready' ? '' : albums.length
    ? `${albums.length} album${albums.length === 1 ? '' : 's'}${owner && privateCount ? ` · ${privateCount} private` : ''}`
    : '';

  return (
    <div className="xg-albums">
      <style>{CSS}</style>
      <style>{ALBUM_CARD_CSS}</style>
      <header className="xg-albums__head">
        <div className="xg-albums__titles">
          <h1 className="xg-albums__title">Albums</h1>
          {sub && <p className="xg-albums__sub">{sub}</p>}
        </div>
        {owner && (
          <div className="xg-albums__bar" role="toolbar" aria-label="Albums">
            <Button icon="grid" onClick={() => navigate('/library')}>Library</Button>
            <Button icon="star" onClick={() => navigate('/favorites')}>Favorites</Button>
            <Button icon="list" aria-pressed={arranging} onClick={() => {
              if (arranging && stale) { setStale(false); void load(); }
              setArranging(!arranging);
            }}>{arranging ? 'Done arranging' : 'Arrange'}</Button>
            {!creating && <Button tone="primary" icon="plus" onClick={() => startNew('')}>New album</Button>}
          </div>
        )}
      </header>

      {owner && creating && <NewAlbumForm key={newName} initialName={newName} onCancel={() => setCreating(false)} />}

      {owner && arranging && <AlbumManager onChanged={() => setStale(true)} />}

      {!arranging && state === 'loading' && <p className="xg-albums__empty" role="status" aria-live="polite">Loading albums…</p>}
      {!arranging && state === 'error' && (
        <Note tone="warning">
          Could not load the albums. <Button size="sm" tone="ghost" icon="refresh" onClick={() => void load()}>Try again</Button>
        </Note>
      )}
      {!arranging && state === 'ready' && !albums.length && (
        <p className="xg-albums__empty">{owner ? 'No albums yet. New album starts one.' : 'No albums yet.'}</p>
      )}
      {!arranging && albums.length > 0 && (
        <div className="xg-albums__grid">
          {albums.map((a) => <AlbumCard key={a.id} album={a} favorite={owner && !!a.favorite} />)}
        </div>
      )}
      {!arranging && next && state === 'ready' && (
        <div className="xg-albums__more">
          <Button tone="ghost" icon="chevron-down" busy={more} onClick={() => void loadMore()}>More albums</Button>
        </div>
      )}
    </div>
  );
}
