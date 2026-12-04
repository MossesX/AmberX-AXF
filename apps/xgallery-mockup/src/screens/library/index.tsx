/**
 * Library: every photo and video, Google Photos style.
 *
 *   #/library            all items, date-grouped grid, Albums section (rail on desktop, scroller on phone)
 *   #/library/<albumId>  one album, same grid and filter
 *
 * All / Photos / Videos is the framework TabGroup (settings id `xgallery.library.filter`). Tiles open #/item/<id>.
 * Sample data only: nothing here talks to a server.
 */
import { useMemo, useState } from 'react';
import { Button, Icon, TabGroup, type TabDef } from '../../axf/react';
import { albums, items, type Album, type Item } from '../../sample';
import './library.css';

export const meta = { id: 'library', title: 'Library', icon: 'grid', nav: true, order: 2 };

type Filter = 'all' | 'photo' | 'video';

const byId: Record<string, Item> = Object.fromEntries(items.map((it) => [it.id, it]));

/** 734 → "12:14". */
function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

const dayKey = (iso: string) => iso.slice(0, 10);
/** "Thu, Dec 3"; the year only when it isn't the newest item's year. */
const newestYear = items.reduce((y, it) => (it.at.slice(0, 4) > y ? it.at.slice(0, 4) : y), '');
const dayLabel = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: iso.slice(0, 4) === newestYear ? undefined : 'numeric', timeZone: 'UTC' });

interface DayGroup { key: string; label: string; items: Item[] }

/** Newest day first; items inside a day newest first. */
function groupByDay(list: Item[]): DayGroup[] {
  const sorted = [...list].sort((a, b) => b.at.localeCompare(a.at));
  const groups: DayGroup[] = [];
  for (const it of sorted) {
    const key = dayKey(it.at);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(it);
    else groups.push({ key, label: dayLabel(it.at), items: [it] });
  }
  return groups;
}

function countLine(list: Item[]): string {
  const photos = list.filter((i) => i.kind === 'photo').length;
  const videos = list.length - photos;
  const part = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  return [photos && part(photos, 'photo'), videos && part(videos, 'video')].filter(Boolean).join(' · ') || 'Empty';
}

function albumItems(album: Album): Item[] {
  return album.itemIds.map((id) => byId[id]).filter((it): it is Item => !!it);
}

function Tile({ item }: { item: Item }) {
  const src = item.kind === 'video' ? item.poster ?? item.src : item.src;
  return (
    <a className="xg-lib__tile" href={`#/item/${item.id}`} data-kind={item.kind} title={item.caption} aria-label={`${item.kind === 'video' ? 'Video' : 'Photo'}: ${item.caption}`}>
      <img className="xg-lib__img" src={src} alt="" loading="lazy" />
      {item.kind === 'video' && (
        <span className="xg-lib__dur">
          <Icon name="play" size={10} />
          {formatDuration(item.duration ?? 0)}
        </span>
      )}
    </a>
  );
}

function Grid({ list }: { list: Item[] }) {
  const groups = useMemo(() => groupByDay(list), [list]);
  if (!groups.length) return <p className="xg-lib__empty">Nothing here yet.</p>;
  return (
    <div className="xg-lib__days">
      {groups.map((g) => (
        <section key={g.key} className="xg-lib__day" aria-label={g.label}>
          <h3 className="xg-lib__daylabel" title={g.label}>{g.label}</h3>
          <div className="xg-lib__grid">
            {g.items.map((it) => <Tile key={it.id} item={it} />)}
          </div>
        </section>
      ))}
    </div>
  );
}

function AlbumCard({ album, active }: { album: Album; active?: boolean }) {
  const list = albumItems(album);
  const cover = byId[album.coverId] ?? list[0];
  const coverSrc = cover ? (cover.kind === 'video' ? cover.poster ?? cover.src : cover.src) : '';
  return (
    <a className="xg-lib__album" href={`#/library/${album.id}`} aria-current={active ? 'page' : undefined}>
      <span className="xg-lib__cover">
        {coverSrc && <img className="xg-lib__img" src={coverSrc} alt="" loading="lazy" />}
      </span>
      <span className="xg-lib__albumtext">
        <span className="xg-lib__albumtitle">{album.title}</span>
        <span className="xg-lib__albummeta xg-lib__albummeta--long">{countLine(list)}</span>
        <span className="xg-lib__albummeta xg-lib__albummeta--short">{list.length} items</span>
      </span>
    </a>
  );
}

function Albums({ current }: { current?: string }) {
  return (
    <aside className="xg-lib__albums" aria-label="Albums">
      <h2 className="xg-lib__sectiontitle"><Icon name="folder" size={14} /> Albums</h2>
      <div className="xg-lib__albumlist">
        {albums.map((a) => <AlbumCard key={a.id} album={a} active={a.id === current} />)}
      </div>
    </aside>
  );
}

export default function Library({ param }: { param?: string }) {
  const album = param ? albums.find((a) => a.id === param) : undefined;
  const [filter, setFilter] = useState<Filter>('all');

  const source = useMemo(() => (album ? albumItems(album) : items), [album]);
  const shown = useMemo(() => (filter === 'all' ? source : source.filter((i) => i.kind === filter)), [source, filter]);

  const photos = source.filter((i) => i.kind === 'photo').length;
  const tabs: TabDef<Filter>[] = [
    { value: 'all', label: 'All', badge: source.length },
    { value: 'photo', label: 'Photos', badge: photos },
    { value: 'video', label: 'Videos', icon: 'play', badge: source.length - photos },
  ];

  const missing = !!param && !album;

  return (
    <div className="xg-lib" data-view={album ? 'album' : 'library'}>
      <div className="xg-lib__main">
        <header className="xg-lib__head">
          {album && (
            <div className="xg-lib__bar" role="toolbar" aria-label="Album">
              <Button tone="ghost" size="sm" icon="arrow-left" onClick={() => { window.location.hash = '#/library'; }}>Library</Button>
            </div>
          )}
          <div className="xg-lib__titles">
            <h1 className="xg-lib__title">{album ? album.title : missing ? 'Album not found' : 'Library'}</h1>
            <p className="xg-lib__sub">{missing ? 'That album is not in this mockup.' : countLine(source)}</p>
          </div>
        </header>

        {!album && <div className="xg-lib__albums-phone"><Albums /></div>}

        {!missing && (
          <TabGroup id="xgallery.library.filter" label="Show" value={filter} onChange={setFilter} tabs={tabs} className="xg-lib__tabs" />
        )}

        {missing
          ? <Button tone="primary" icon="arrow-left" onClick={() => { window.location.hash = '#/library'; }}>Back to Library</Button>
          : <Grid list={shown} />}
      </div>

      <div className="xg-lib__rail"><Albums current={album?.id} /></div>
    </div>
  );
}
