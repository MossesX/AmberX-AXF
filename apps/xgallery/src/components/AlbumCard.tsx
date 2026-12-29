/**
 * One album as a card: its cover, title and what it holds, with a lock mark on a private one (and a key when it has a
 * password). Used by the Albums and Favorites screens. Include ALBUM_CARD_CSS once on the screen.
 *
 * Layout only: every colour, size, gap and radius is a theme token.
 */
import { Icon } from '../axf/react';
import { countLine, stillOf, type Album } from '../api/albums';
import { CTX, rememberAlbums } from '../gallery/live';

export const ALBUM_CARD_CSS = `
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
`;

export function AlbumCard({ album, favorite }: { album: Album; favorite?: boolean }) {
  rememberAlbums([{ id: album.id, title: album.title, private: album.private, link: (album as Album & { link?: string }).link, cover: album.cover ? { id: album.cover.id } : null }]);
  const still = stillOf(album.cover);
  const items = album.photoCount + album.videoCount;
  return (
    <a className="xg-albums__card" href={`/albums/${encodeURIComponent(album.id)}`} data-fx-ctx-target={CTX.album} data-fx-ctx-payload={album.id} aria-label={`${album.title}${album.private ? ', private' : ''}${favorite ? ', favorite' : ''}: ${countLine(album.photoCount, album.videoCount)}`}>
      <span className="xg-albums__cover">
        {still ? <img className="xg-albums__img" src={still} alt="" loading="lazy" /> : <Icon name="folder" size={32} />}
        {album.private && (
          <span className="xg-albums__lock" title={album.hasPassword ? 'Private, password set' : 'Private'}>
            <Icon name="lock" size={12} />
            Private
            {album.hasPassword ? <Icon name="key" size={12} /> : null}
          </span>
        )}
      </span>
      <span className="xg-albums__name" title={album.title}>
        {favorite && <><Icon name="star" size={12} />{' '}</>}{album.title}
      </span>
      <span className="xg-albums__meta">{items ? countLine(album.photoCount, album.videoCount) : 'Empty'}</span>
    </a>
  );
}
