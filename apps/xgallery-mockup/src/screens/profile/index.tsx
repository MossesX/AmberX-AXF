/**
 * Profile: Brett's own page, in the old AmberX demo's profile look.
 *
 *   cover band (accent gradient + fine diagonal stripes), the big avatar overlapping its lower edge,
 *   name, handle, bio, actions, a stats row, then Posts / Media / Shows tabs.
 *
 * Posts and Media tiles open #/item/<id>; shows open #/shows/<id>. When the sample `live.on` is set the avatar wears the
 * live ring, the cover carries a LIVE pill and the actions lead with "Watch live" (#/live).
 * The tab row is the framework TabGroup (settings id `xgallery.profile.tabs`). Sample data only: no server.
 */
import { useState } from 'react';
import { Button, Chip, Icon, TabGroup, type TabDef } from '../../axf/react';
import { Avatar } from '../../look/Avatar';
import { items, live, me, posts, shows, type Item, type Post, type Show } from '../../sample';
import './profile.css';

export const meta = { id: 'profile', title: 'Profile', icon: 'user', nav: true, order: 5 };

type Tab = 'posts' | 'media' | 'shows';

const byId: Record<string, Item> = Object.fromEntries(items.map((it) => [it.id, it]));

const thumb = (it: Item) => (it.kind === 'video' ? it.poster ?? it.src : it.src);

/** 10482 → "10.5K"; small numbers stay as they are. */
function short(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K`;
  return n.toLocaleString();
}

/** 734 → "12:14". */
function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

const showDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const showTime = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });

function Stats() {
  const stats: Array<[string, number]> = [
    ['Photos', me.stats.photos],
    ['Videos', me.stats.videos],
    ['Albums', me.stats.albums],
    ['Followers', me.stats.followers],
    ['Following', me.stats.following],
  ];
  return (
    <dl className="xg-prof__stats" aria-label="Stats">
      {stats.map(([label, n]) => (
        <div key={label} className="xg-prof__stat">
          <dt className="xg-prof__statlabel">{label}</dt>
          <dd className="xg-prof__statnum" title={n.toLocaleString()}>{short(n)}</dd>
        </div>
      ))}
    </dl>
  );
}

function MediaTile({ item }: { item: Item }) {
  return (
    <a className="xg-prof__tile" href={`#/item/${item.id}`} title={item.caption} aria-label={`${item.kind === 'video' ? 'Video' : 'Photo'}: ${item.caption}`}>
      <img className="xg-prof__img" src={thumb(item)} alt="" loading="lazy" />
      {item.kind === 'video' && (
        <span className="xg-prof__badge">
          <Icon name="play" size={10} />
          {formatDuration(item.duration ?? 0)}
        </span>
      )}
    </a>
  );
}

function PostTile({ post }: { post: Post }) {
  const media = post.itemIds.map((id) => byId[id]).filter((it): it is Item => !!it);
  const first = media[0];
  const target = first ? `#/item/${first.id}` : '#/feed';
  return (
    <a className="xg-prof__tile xg-prof__tile--post" href={target} aria-label={`Post: ${post.text}`}>
      {first && <img className="xg-prof__img" src={thumb(first)} alt="" loading="lazy" />}
      {media.length > 1 && (
        <span className="xg-prof__badge xg-prof__badge--top">
          <Icon name="layers" size={10} />
          {media.length}
        </span>
      )}
      <span className="xg-prof__caption">
        <span className="xg-prof__captiontext">{post.text}</span>
        <span className="xg-prof__captionmeta">
          <Icon name="star" size={10} /> {short(post.likes)}
        </span>
      </span>
    </a>
  );
}

function ShowRow({ show }: { show: Show }) {
  return (
    <a className="xg-prof__show" href={`#/shows/${show.id}`}>
      <span className="xg-prof__showdate" aria-hidden="true">{showDay(show.at)}</span>
      <span className="xg-prof__showtext">
        <span className="xg-prof__showtitle">{show.title}</span>
        <span className="xg-prof__showblurb">{show.blurb}</span>
        <span className="xg-prof__showmeta">
          <Icon name="clock" size={12} /> {showTime(show.at)} · {show.invited.toLocaleString()} invited
        </span>
      </span>
      <Icon name="chevron-right" size={16} className="xg-prof__showgo" />
    </a>
  );
}

export default function Profile(_props: { param?: string }) {
  const [tab, setTab] = useState<Tab>('posts');
  const isLive = !!live.on;

  const tabs: TabDef<Tab>[] = [
    { value: 'posts', label: 'Posts', badge: posts.length },
    { value: 'media', label: 'Media', badge: items.length },
    { value: 'shows', label: 'Shows', badge: shows.length },
  ];

  return (
    <div className="xg-prof" data-live={isLive ? 'on' : undefined}>
      <section className="xg-prof__card" aria-label={`${me.name} profile`}>
        <div className="xg-prof__cover">
          {isLive && (
            <a className="xg-prof__livepill" href="#/live" aria-label={`Live now: ${live.title}`}>
              <Chip tone="danger">
                <span className="xg-prof__dot" aria-hidden="true" /> LIVE · {short(live.viewers)} watching
              </Chip>
            </a>
          )}
          <span className="xg-prof__avatar">
            <Avatar who="brett" size="lg" live={isLive} label={me.name} />
          </span>
        </div>

        <div className="xg-prof__body">
          <div className="xg-prof__ident">
            <h1 className="xg-prof__name">{me.name}</h1>
            <span className="xg-prof__handle">{me.handle}</span>
          </div>
          <p className="xg-prof__bio">{me.bio}</p>
          {isLive && <p className="xg-prof__livetitle"><Icon name="mic" size={12} /> {live.title}</p>}

          <div className="xg-prof__actions" role="toolbar" aria-label="Profile actions">
            {isLive && (
              <Button tone="danger" icon="play" onClick={() => { window.location.hash = '#/live'; }}>Watch live</Button>
            )}
            <Button tone={isLive ? 'neutral' : 'primary'} icon="grid" onClick={() => { window.location.hash = '#/library'; }}>Library</Button>
            <Button tone="neutral" icon="layers" onClick={() => { window.location.hash = '#/shows'; }}>Shows</Button>
          </div>

          <Stats />
        </div>
      </section>

      <TabGroup id="xgallery.profile.tabs" label="Profile sections" value={tab} onChange={setTab} tabs={tabs} asset="xg-segmented" className="xg-prof__tabs">
        <div className="xg-prof__panel">
          {tab === 'posts' && (
            <div className="xg-prof__grid xg-prof__grid--posts">
              {posts.map((p) => <PostTile key={p.id} post={p} />)}
            </div>
          )}
          {tab === 'media' && (
            <div className="xg-prof__grid">
              {items.map((it) => <MediaTile key={it.id} item={it} />)}
            </div>
          )}
          {tab === 'shows' && (
            <div className="xg-prof__shows">
              {shows.length ? shows.map((s) => <ShowRow key={s.id} show={s} />) : <p className="xg-prof__empty">No shows scheduled.</p>}
            </div>
          )}
        </div>
      </TabGroup>
    </div>
  );
}
