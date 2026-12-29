/**
 * Favorites (/favorites, the owner only). The photos and videos the owner marked, newest mark first, and the albums
 * marked as a whole. A tap on a photo or video opens the full-screen viewer over the favorites; its star unmarks one
 * (it leaves the list when the viewer closes, so the viewer never jumps). Each album has Remove from favorites.
 *
 * Reached from the nav (Favorites, the step that asked for the gallery's places), the Albums screen and by address.
 * Layout only below: every colour, size, gap and radius is a theme token; controls are the framework's.
 */
import { useCallback, useEffect, useState, type MouseEvent } from 'react';
import { Button, Icon, Note } from '../axf/react';
import { favoriteErrorMessage, listFavorites, setFavorite, type Favorite } from '../api/favorites';
import { formatDuration, type Media } from '../api/media';
import type { Album } from '../api/albums';
import { AlbumCard, ALBUM_CARD_CSS } from '../components/AlbumCard';
import { useGalleryViewer } from '../components/GalleryViewer';
import { navigate } from '../lib/router';
import { CTX, rememberMedia, useGalleryChanged, useScreen } from '../gallery/live';

export const path = '/favorites';
export const title = 'Favorites';
export const icon = 'star';
export const ownerOnly = true;
export const nav = { label: 'Favorites', icon: 'star', order: 35 };

const CSS = `
.xg-favs { display: flex; flex-direction: column; gap: var(--fx-dens-gap-xl); padding: var(--fx-dens-gap-lg); min-width: 0; }
.xg-favs__head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--fx-dens-gap-sm) var(--fx-dens-gap-md); }
.xg-favs__titles { display: flex; align-items: baseline; flex-wrap: wrap; gap: var(--fx-dens-gap-xs) var(--fx-dens-gap-md); min-width: 0; }
.xg-favs__title { margin: 0; font-family: var(--fx-font-display); font-size: var(--fx-type-scale-2xl); color: var(--fx-text); }
.xg-favs__sub { margin: 0; font-size: var(--fx-type-scale-sm); color: var(--fx-muted); }
.xg-favs__bar { display: flex; align-items: center; flex-wrap: wrap; gap: var(--fx-dens-gap-sm); }
.xg-favs__section { display: flex; flex-direction: column; gap: var(--fx-dens-gap-md); min-width: 0; }
.xg-favs__h2 { display: flex; align-items: center; gap: var(--fx-dens-gap-xs); margin: 0; font-size: var(--fx-type-scale-lg); color: var(--fx-text); }
.xg-favs__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(calc(var(--fx-row-h) * 5), 1fr));
  gap: var(--fx-dens-gap-sm);
  margin: 0;
  padding: 0;
  list-style: none;
}
.xg-favs__albums { display: grid; grid-template-columns: repeat(auto-fill, minmax(calc(var(--fx-row-h) * 6), 1fr)); gap: var(--fx-dens-gap-lg) var(--fx-dens-gap-md); margin: 0; padding: 0; list-style: none; }
.xg-favs__album { display: flex; flex-direction: column; gap: var(--fx-dens-gap-xs); min-width: 0; }
.xg-favs__tile {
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
.xg-favs__tile:focus-visible { outline: calc(var(--fx-border-w) * 2) solid var(--fx-focus); outline-offset: var(--fx-border-w); }
.xg-favs__img { display: block; width: 100%; height: 100%; object-fit: cover; }
.xg-favs__chip {
  position: absolute;
  display: inline-flex;
  align-items: center;
  gap: var(--fx-dens-gap-2xs);
  padding: var(--fx-dens-gap-2xs) var(--fx-dens-gap-xs);
  border-radius: var(--fx-radius-sm);
  font-size: var(--fx-type-scale-xs);
  font-variant-numeric: tabular-nums;
  color: var(--fx-text);
  background: color-mix(in srgb, var(--fx-bg) calc(var(--fx-opacity-glass) * 100%), transparent);
  backdrop-filter: blur(var(--fx-blur));
  pointer-events: none;
}
.xg-favs__chip--dur { right: var(--fx-dens-gap-xs); bottom: var(--fx-dens-gap-xs); }
.xg-favs__chip--lock { left: var(--fx-dens-gap-xs); top: var(--fx-dens-gap-xs); }
.xg-favs__empty { margin: 0; padding: var(--fx-dens-gap-xl); text-align: center; color: var(--fx-muted); }
:where([data-fx-narrow]) .xg-favs { padding: var(--fx-dens-gap-sm); gap: var(--fx-dens-gap-lg); }
:where([data-fx-narrow]) .xg-favs__title { font-size: var(--fx-type-scale-lg); }
:where([data-fx-narrow]) .xg-favs__grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--fx-dens-gap-2xs); }
:where([data-fx-narrow]) .xg-favs__albums { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--fx-dens-gap-md) var(--fx-dens-gap-sm); }
`;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function MediaTile({ m, onOpen }: { m: Media; onOpen: (e: MouseEvent) => void }) {
  const video = m.kind === 'video';
  const src = m.thumbUrl ?? (video ? null : m.url);
  const what = video ? 'Video' : 'Photo';
  return (
    <li>
      <a className="xg-favs__tile" href={`/m/${encodeURIComponent(m.id)}`} data-kind={m.kind} data-fx-ctx-target={CTX.media} data-fx-ctx-payload={m.id} title={m.caption || undefined}
        aria-label={`${what}${m.private ? ', private' : ''}${m.caption ? `: ${m.caption}` : ''}`} onClick={onOpen}>
        {src ? <img className="xg-favs__img" src={src} alt="" loading="lazy" draggable={false} /> : <Icon name={video ? 'play' : 'file'} size={24} />}
        {m.private && <span className="xg-favs__chip xg-favs__chip--lock"><Icon name="lock" size={10} />Private</span>}
        {video && <span className="xg-favs__chip xg-favs__chip--dur"><Icon name="play" size={10} />{m.duration ? formatDuration(m.duration) : 'Video'}</span>}
      </a>
    </li>
  );
}

export function Component() {
  const [list, setList] = useState<Favorite[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [unmarked, setUnmarked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  const load = useCallback(async () => {
    setState('loading');
    try {
      setList(await listFavorites('all'));
      setUnmarked(new Set());
      setState('ready');
    } catch (e) {
      setError(favoriteErrorMessage(e));
      setState('error');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // a menu or voice marked, unmarked, moved or deleted something
  useGalleryChanged(() => { if (!viewer.isOpen) void load(); });

  const viewer = useGalleryViewer({
    label: 'Favorites',
    onFavorite: (id, on) => setUnmarked((s) => { const n = new Set(s); if (on) n.delete(id); else n.add(id); return n; }),
  });

  // unmarked in the viewer: they leave the list once it closes
  const media = list.filter((f): f is Extract<Favorite, { kind: 'media' }> => f.kind === 'media')
    .filter((f) => viewer.isOpen || !unmarked.has(f.id)).map((f) => ({ ...f.media, favorite: !unmarked.has(f.id) }));
  useEffect(() => { rememberMedia(media); });
  useScreen({ screen: 'favorites', reload: () => void load(), ...(media.length ? { view: (mid?: string) => viewer.open(media, Math.max(0, media.findIndex((m) => m.id === mid))) } : {}) });
  const albums: Album[] = list.filter((f): f is Extract<Favorite, { kind: 'album' }> => f.kind === 'album').map((f) => f.album);

  const unmarkAlbum = async (a: Album) => {
    if (busy) return;
    setBusy(a.id);
    try {
      await setFavorite('album', a.id, false);
      setList((l) => l.filter((f) => !(f.kind === 'album' && f.id === a.id)));
      setMessage({ tone: 'success', text: `“${a.title}” removed from favorites.` });
    } catch (e) {
      setMessage({ tone: 'danger', text: favoriteErrorMessage(e) });
    } finally {
      setBusy('');
    }
  };

  const sub = state === 'ready' && (media.length || albums.length)
    ? [media.length ? `${media.length} ${media.length === 1 ? 'photo or video' : 'photos and videos'}` : '', albums.length ? plural(albums.length, 'album') : ''].filter(Boolean).join(' · ')
    : '';

  return (
    <div className="xg-favs">
      <style>{CSS}</style>
      <style>{ALBUM_CARD_CSS}</style>
      <header className="xg-favs__head">
        <div className="xg-favs__titles">
          <h1 className="xg-favs__title">Favorites</h1>
          {sub && <p className="xg-favs__sub">{sub}</p>}
        </div>
        <div className="xg-favs__bar" role="toolbar" aria-label="Favorites">
          <Button tone="ghost" icon="arrow-left" onClick={() => navigate('/albums')}>Albums</Button>
        </div>
      </header>

      {message && (
        <Note tone={message.tone}>
          {message.text} <Button size="sm" tone="ghost" icon="x" onClick={() => setMessage(null)}>Dismiss</Button>
        </Note>
      )}

      {state === 'loading' && <p className="xg-favs__empty" role="status" aria-live="polite">Loading favorites…</p>}
      {state === 'error' && (
        <Note tone="warning">
          {error || 'Could not load the favorites.'} <Button size="sm" tone="ghost" icon="refresh" onClick={() => void load()}>Try again</Button>
        </Note>
      )}
      {state === 'ready' && !media.length && !albums.length && (
        <p className="xg-favs__empty">
          No favorites yet. Open a photo or video and tap the star to keep it here, or use Add to favorites on an album.
        </p>
      )}

      {state === 'ready' && media.length > 0 && (
        <section className="xg-favs__section" aria-label="Favorite photos and videos">
          <h2 className="xg-favs__h2"><Icon name="star" size={14} />Photos and videos</h2>
          <ul className="xg-favs__grid">
            {media.map((m, i) => <MediaTile key={m.id} m={m} onOpen={viewer.click(media, i)} />)}
          </ul>
        </section>
      )}

      {state === 'ready' && albums.length > 0 && (
        <section className="xg-favs__section" aria-label="Favorite albums">
          <h2 className="xg-favs__h2"><Icon name="folder" size={14} />Albums</h2>
          <ul className="xg-favs__albums">
            {albums.map((a) => (
              <li key={a.id} className="xg-favs__album">
                <AlbumCard album={a} favorite />
                <Button size="sm" tone="ghost" icon="x" busy={busy === a.id} disabled={!!busy && busy !== a.id} onClick={() => void unmarkAlbum(a)}>
                  Remove from favorites
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {viewer.element}
    </div>
  );
}
