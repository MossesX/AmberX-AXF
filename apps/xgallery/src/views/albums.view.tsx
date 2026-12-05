/**
 * Albums (/albums). Every album as a card: its cover, title and what it holds; a lock mark on a private one (the owner
 * alone ever sees those). The owner also gets New album, which creates the album and opens it.
 *
 * Layout only below: every colour, size, gap and radius is a theme token; controls are the framework's.
 */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button, Container, Icon, Note, TextField } from '../axf/react';
import { countLine, createAlbum, listAlbums, stillOf, useIsOwner, type Album } from '../api/albums';
import { isHttpError } from '../lib/http';
import { navigate } from '../lib/router';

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
.xg-albums__card {
  display: flex;
  flex-direction: column;
  gap: var(--fx-dens-gap-xs);
  min-width: 0;
  color: var(--fx-text);
  text-decoration: none;
  border-radius: var(--fx-radius-md);
}
.xg-albums__card:focus-visible { outline: calc(var(--fx-border-w) * 2) solid var(--fx-focus); outline-offset: var(--fx-border-w); }
.xg-albums__cover {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  aspect-ratio: 1;
  overflow: hidden;
  border-radius: var(--fx-radius-md);
  background: var(--fx-surface2);
  color: var(--fx-muted);
}
.xg-albums__img { display: block; width: 100%; height: 100%; object-fit: cover; transition: transform var(--fx-motion) var(--fx-ease); }
.xg-albums__card:hover .xg-albums__img { transform: scale(1.04); }
.xg-albums__lock {
  position: absolute;
  top: var(--fx-dens-gap-sm);
  right: var(--fx-dens-gap-sm);
  display: inline-flex;
  align-items: center;
  gap: var(--fx-dens-gap-2xs);
  padding: var(--fx-dens-gap-2xs) var(--fx-dens-gap-xs);
  border-radius: var(--fx-radius-sm);
  font-size: var(--fx-type-scale-xs);
  color: var(--fx-text);
  background: color-mix(in srgb, var(--fx-bg) calc(var(--fx-opacity-glass) * 100%), transparent);
  backdrop-filter: blur(var(--fx-blur));
}
.xg-albums__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fx-type-scale-sm); font-weight: 600; }
.xg-albums__meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fx-type-scale-xs); color: var(--fx-muted); }
.xg-albums__form { display: flex; flex-direction: column; gap: var(--fx-dens-gap-md); }
.xg-albums__empty { margin: 0; padding: var(--fx-dens-gap-xl); text-align: center; color: var(--fx-muted); }
.xg-albums__more { display: flex; justify-content: center; }
:where([data-fx-narrow]) .xg-albums { padding: var(--fx-dens-gap-sm); gap: var(--fx-dens-gap-md); }
:where([data-fx-narrow]) .xg-albums__title { font-size: var(--fx-type-scale-lg); }
:where([data-fx-narrow]) .xg-albums__grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--fx-dens-gap-md) var(--fx-dens-gap-sm); }
`;

function AlbumCard({ album }: { album: Album }) {
  const still = stillOf(album.cover);
  const items = album.photoCount + album.videoCount;
  return (
    <a className="xg-albums__card" href={`/albums/${encodeURIComponent(album.id)}`} aria-label={`${album.title}${album.private ? ', private' : ''}: ${countLine(album.photoCount, album.videoCount)}`}>
      <span className="xg-albums__cover">
        {still ? <img className="xg-albums__img" src={still} alt="" loading="lazy" /> : <Icon name="folder" size={32} />}
        {album.private && (
          <span className="xg-albums__lock" title={album.hasPassword ? 'Private, password set' : 'Private'}>
            <Icon name="lock" size={12} />
            {album.hasPassword ? <Icon name="key" size={12} /> : null}
          </span>
        )}
      </span>
      <span className="xg-albums__name" title={album.title}>{album.title}</span>
      <span className="xg-albums__meta">{items ? countLine(album.photoCount, album.videoCount) : 'Empty'}</span>
    </a>
  );
}

function NewAlbumForm({ onCancel }: { onCancel: () => void }) {
  const [name, setName] = useState('');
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

  const load = useCallback(async () => {
    setState('loading');
    try {
      const page = await listAlbums({ limit: 60 });
      setAlbums(page.items);
      setNext(page.next);
      setState('ready');
    } catch {
      setState('error');
    }
  }, []);

  // the owner sees private albums too: ask again when the session changes
  useEffect(() => { void load(); }, [load, owner]);

  const loadMore = async () => {
    if (!next || more) return;
    setMore(true);
    try {
      const page = await listAlbums({ limit: 60, after: next });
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
      <header className="xg-albums__head">
        <div className="xg-albums__titles">
          <h1 className="xg-albums__title">Albums</h1>
          {sub && <p className="xg-albums__sub">{sub}</p>}
        </div>
        {owner && !creating && (
          <div className="xg-albums__bar" role="toolbar" aria-label="Albums">
            <Button tone="primary" icon="plus" onClick={() => setCreating(true)}>New album</Button>
          </div>
        )}
      </header>

      {owner && creating && <NewAlbumForm onCancel={() => setCreating(false)} />}

      {state === 'loading' && <p className="xg-albums__empty" role="status" aria-live="polite">Loading albums…</p>}
      {state === 'error' && (
        <Note tone="warning">
          Could not load the albums. <Button size="sm" tone="ghost" icon="refresh" onClick={() => void load()}>Try again</Button>
        </Note>
      )}
      {state === 'ready' && !albums.length && (
        <p className="xg-albums__empty">{owner ? 'No albums yet. New album starts one.' : 'No albums yet.'}</p>
      )}
      {albums.length > 0 && (
        <div className="xg-albums__grid">
          {albums.map((a) => <AlbumCard key={a.id} album={a} />)}
        </div>
      )}
      {next && state === 'ready' && (
        <div className="xg-albums__more">
          <Button tone="ghost" icon="chevron-down" busy={more} onClick={() => void loadMore()}>More albums</Button>
        </div>
      )}
    </div>
  );
}
