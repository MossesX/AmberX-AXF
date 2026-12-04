/**
 * Feed: Brett's posts, newest first, with the live bar on top and upcoming shows as cards between posts.
 * Everything here is sample content held in local state: likes, comments and new posts vanish on reload.
 */
import { useMemo, useState, type FormEvent } from 'react';
import { Button, Chip, Container, Icon, TextField } from '../../axf/react';
import { Avatar } from '../../look/Avatar';
import { useOwner } from '../../owner';
import { items, live, me, posts, shows } from '../../sample';
import './feed.css';

export const meta = { id: 'feed', title: 'Feed', icon: 'home', nav: true, order: 1 };

type SampleItem = (typeof items)[number];
type SamplePost = (typeof posts)[number];
type SampleShow = (typeof shows)[number];
type SampleComment = { name: string; text: string; at: string | number | Date };

/** A post as the feed holds it: the sample post plus the local like state and comment list. */
interface FeedPost {
  id: string;
  text: string;
  itemIds: string[];
  at: string | number | Date;
  likes: number;
  liked: boolean;
  comments: SampleComment[];
}

const itemById = new Map<string, SampleItem>(items.map((i) => [String(i.id), i]));

/** How many media tiles a post shows before the last one turns into "+N". */
const MEDIA_SHOWN = 4;
/** How many comments a post shows before "View all". */
const COMMENTS_SHOWN = 2;
/** A show card follows every this-many posts. */
const SHOW_EVERY = 2;

function toDate(at: string | number | Date): Date | null {
  const d = at instanceof Date ? at : new Date(at);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "now", "5m", "3h", "2d", or a short date once it is older than a week. */
function ago(at: string | number | Date): string {
  const d = toDate(at);
  if (!d) return String(at);
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 0) return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function when(at: string | number | Date): string {
  const d = toDate(at);
  if (!d) return String(at);
  return d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function duration(v: unknown): string | null {
  if (v == null || v === '') return null;
  if (typeof v === 'string') return v;
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const m = Math.floor(v / 60);
  const s = Math.floor(v % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

const count = (n: number) => n.toLocaleString();

function fromSample(p: SamplePost): FeedPost {
  return {
    id: String(p.id),
    text: p.text,
    itemIds: (p.itemIds ?? []).map(String),
    at: p.at,
    likes: p.likes ?? 0,
    liked: false,
    comments: [...((p.comments ?? []) as SampleComment[])],
  };
}

/** Upcoming shows first (soonest on top); if every sample show is in the past, all of them in date order. */
function upcomingShows(): SampleShow[] {
  const dated = [...shows].sort((a, b) => (toDate(a.at)?.getTime() ?? 0) - (toDate(b.at)?.getTime() ?? 0));
  const ahead = dated.filter((s) => (toDate(s.at)?.getTime() ?? 0) >= Date.now());
  return ahead.length ? ahead : dated;
}

export default function FeedScreen(_props: { param?: string }) {
  const owner = useOwner();
  const [feed, setFeed] = useState<FeedPost[]>(() =>
    [...posts].map(fromSample).sort((a, b) => (toDate(b.at)?.getTime() ?? 0) - (toDate(a.at)?.getTime() ?? 0)),
  );
  const upcoming = useMemo(upcomingShows, []);

  const update = (id: string, fn: (p: FeedPost) => FeedPost) => setFeed((all) => all.map((p) => (p.id === id ? fn(p) : p)));
  const toggleLike = (id: string) => update(id, (p) => ({ ...p, liked: !p.liked, likes: p.likes + (p.liked ? -1 : 1) }));
  const addComment = (id: string, text: string) =>
    update(id, (p) => ({ ...p, comments: [...p.comments, { name: owner ? me.name : 'You', text, at: new Date().toISOString() }] }));
  const addPost = (text: string) =>
    setFeed((all) => [{ id: `local-${Date.now()}`, text, itemIds: [], at: new Date().toISOString(), likes: 0, liked: false, comments: [] }, ...all]);

  const rows: JSX.Element[] = [];
  feed.forEach((p, i) => {
    rows.push(<PostCard key={p.id} post={p} onLike={() => toggleLike(p.id)} onComment={(t) => addComment(p.id, t)} />);
    const show = upcoming[Math.floor(i / SHOW_EVERY)];
    if ((i + 1) % SHOW_EVERY === 0 && show) rows.push(<ShowCard key={`show-${show.id}`} show={show} />);
  });
  // Shows left over after the last post still appear at the end.
  upcoming.slice(Math.floor(feed.length / SHOW_EVERY)).forEach((show) => rows.push(<ShowCard key={`show-${show.id}`} show={show} />));

  return (
    <div className="xg-feed">
      {live.on && <LiveBar />}
      {owner && <Composer onPost={addPost} />}
      {rows}
      {feed.length === 0 && <p className="fx-muted xg-feed__empty">No posts yet.</p>}
    </div>
  );
}

function LiveBar() {
  return (
    <a className="xg-feed__live" href="#/live" aria-label={`${me.name} is live: ${live.title}. Watch now`}>
      <Avatar who="brett" size="md" live />
      <span className="xg-feed__live-text">
        <span className="xg-feed__live-tag">
          <span className="xg-feed__live-dot" aria-hidden="true" /> Live now
        </span>
        <strong className="xg-feed__live-title">{live.title}</strong>
      </span>
      <span className="xg-feed__live-viewers">
        <Icon name="eye" size={14} /> {count(live.viewers)}
      </span>
      <Icon name="chevron-right" size={18} />
    </a>
  );
}

function Composer({ onPost }: { onPost: (text: string) => void }) {
  const [text, setText] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    onPost(t);
    setText('');
  };
  return (
    <Container className="xg-feed__composer">
      <form className="xg-feed__composer-row" onSubmit={submit} aria-label="New post">
        <Avatar who="brett" size="md" />
        <TextField className="xg-feed__composer-field" label="New post" value={text} onChange={setText} placeholder="Share something with your fans…" rows={2} />
        <Button type="submit" tone="primary" icon="upload" disabled={!text.trim()}>
          Post
        </Button>
      </form>
    </Container>
  );
}

function PostCard({ post, onLike, onComment }: { post: FeedPost; onLike: () => void; onComment: (text: string) => void }) {
  const [all, setAll] = useState(false);
  const [draft, setDraft] = useState('');
  const media = post.itemIds.map((id) => itemById.get(id)).filter((i): i is SampleItem => !!i);
  const shownMedia = media.slice(0, MEDIA_SHOWN);
  const more = media.length - shownMedia.length;
  const comments = all ? post.comments : post.comments.slice(-COMMENTS_SHOWN);

  const send = (e: FormEvent) => {
    e.preventDefault();
    const t = draft.trim();
    if (!t) return;
    onComment(t);
    setDraft('');
  };

  return (
    <Container className="xg-feed__post">
      <article className="xg-feed__post-body" aria-label={`Post by ${me.name}`}>
        <header className="xg-feed__author">
          <Avatar who="brett" size="md" />
          <span className="xg-feed__author-text">
            <strong>{me.name}</strong>
            <span className="fx-muted">
              @{me.handle.replace(/^@/, '')} · {ago(post.at)}
            </span>
          </span>
        </header>

        {post.text && <p className="xg-feed__text">{post.text}</p>}

        {shownMedia.length > 0 && (
          <div className="xg-feed__media" data-count={Math.min(shownMedia.length, MEDIA_SHOWN)}>
            {shownMedia.map((it, i) => {
              const last = i === shownMedia.length - 1 && more > 0;
              const dur = it.kind === 'video' ? duration((it as { duration?: unknown }).duration) : null;
              return (
                <a key={it.id} className="xg-feed__tile" href={`#/item/${it.id}`} aria-label={`Open ${it.kind}: ${it.caption}`}>
                  <img src={it.kind === 'video' ? (it.poster ?? it.src) : it.src} alt="" loading="lazy" />
                  {it.kind === 'video' && (
                    <span className="xg-feed__dur">
                      <Icon name="play" size={12} />
                      {dur}
                    </span>
                  )}
                  {last && <span className="xg-feed__more">+{more}</span>}
                </a>
              );
            })}
          </div>
        )}

        <div className="xg-feed__actions" role="toolbar" aria-label="Post actions">
          <Button tone={post.liked ? 'primary' : 'ghost'} size="sm" icon="star" aria-pressed={post.liked} onClick={onLike} aria-label={post.liked ? 'Unlike' : 'Like'}>
            {count(post.likes)}
          </Button>
          <span className="fx-muted xg-feed__count">
            {post.comments.length} {post.comments.length === 1 ? 'comment' : 'comments'}
          </span>
        </div>

        {post.comments.length > 0 && (
          <ul className="xg-feed__comments">
            {comments.map((c, i) => (
              <li key={`${c.name}-${i}`} className="xg-feed__comment">
                <Avatar who={c.name === me.name ? 'brett' : c.name} size="sm" />
                <span className="xg-feed__comment-text">
                  <strong>{c.name}</strong> {c.text}
                  <span className="fx-muted xg-feed__comment-at"> · {ago(c.at)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        {post.comments.length > COMMENTS_SHOWN && (
          <Button tone="quiet" size="sm" className="xg-feed__all" onClick={() => setAll((v) => !v)}>
            {all ? 'Show fewer comments' : `View all ${post.comments.length} comments`}
          </Button>
        )}

        <form className="xg-feed__reply" onSubmit={send} aria-label="Add a comment">
          <TextField className="xg-feed__reply-field" label="Add a comment" value={draft} onChange={setDraft} placeholder="Say something nice…" />
          <Button type="submit" size="sm" icon="arrow-right" disabled={!draft.trim()}>
            Send
          </Button>
        </form>
      </article>
    </Container>
  );
}

function ShowCard({ show }: { show: SampleShow }) {
  return (
    <Container className="xg-feed__show" title="Upcoming show" icon="clock" actions={<Chip tone="accent">{count(show.invited)} invited</Chip>}>
      <a className="xg-feed__show-body" href="#/shows" aria-label={`Upcoming show: ${show.title}, ${when(show.at)}. See shows`}>
        <Avatar who="brett" size="lg" />
        <span className="xg-feed__show-text">
          <strong className="xg-feed__show-title">{show.title}</strong>
          <span className="xg-feed__show-when">{when(show.at)}</span>
          {show.blurb && <span className="fx-muted">{show.blurb}</span>}
        </span>
        <Icon name="chevron-right" size={18} />
      </a>
    </Container>
  );
}
