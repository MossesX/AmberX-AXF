/**
 * PostCard: one post in the feed. Its date, its text, a mosaic of its photos and videos (each tile opens `/m/<id>`),
 * and its like and comment counts. The owner also gets Edit and Delete, and a mark on a post the public feed leaves
 * out because its media turned private.
 *
 *   <PostCard post={post} />
 *   <PostCard post={post} owner onChanged={(p) => …} onDeleted={(id) => …} />
 *
 * Likes and comments are the Social step's (`./Social`, export `PostSocial`). That file is looked up by pattern and
 * loaded on demand, never imported by name: without it the card still renders, with the counts and no way to add to
 * them. Layout only below: every colour, size, gap and radius is a theme token; controls are the framework's.
 */
import { Suspense, lazy, useEffect, useState, type ComponentType, type MouseEvent } from 'react';
import { Button, Chip, Container, Icon, Note, TextField } from '../axf/react';
import { POST_TEXT_MAX, countLabel, deletePost, feedErrorMessage, fullTime, getPost, timeAgo, updatePost, type Post } from '../api/feed';
import { formatDuration, type Media } from '../api/media';
import { CTX } from '../gallery/live';

export interface PostCardProps {
  post: Post;
  /** The owner is looking: show Edit, Delete and the hidden mark. The server decides every write anyway. */
  owner?: boolean;
  /** The post changed (edited, or its counts were read again). */
  onChanged?: (post: Post) => void;
  /** The post was deleted. */
  onDeleted?: (id: string) => void;
  /**
   * A tile was clicked: open the full-screen viewer over the post's photos and videos at `index` (call
   * `e.preventDefault()` to stay on the feed). Without it a tile goes to `/m/<id>`.
   */
  onOpenMedia?: (media: Media[], index: number, e: MouseEvent) => void;
}

/* ---------------- likes and comments slot ---------------- */

type SocialComponent = ComponentType<{ id: string }>;
interface SocialModule { PostSocial?: SocialComponent; default?: SocialComponent }

const socialModules = import.meta.glob<SocialModule>('./Social.tsx');
const loadSocial = socialModules['./Social.tsx'];
const Nothing: SocialComponent = () => null;
const LazySocial = loadSocial
  ? lazy(async () => {
      try {
        const mod = await loadSocial();
        return { default: mod.PostSocial ?? mod.default ?? Nothing };
      } catch {
        return { default: Nothing };
      }
    })
  : null;

/* ---------------- layout (tokens only) ---------------- */

const STYLE_ID = 'xg-post-css';
const CSS = `
.xg-post { display: flex; flex-direction: column; gap: var(--fx-dens-gap-xl); min-width: 0; }
.xg-post__head { display: flex; align-items: center; flex-wrap: wrap; gap: var(--fx-dens-gap-xs) var(--fx-dens-gap-sm); min-height: var(--fx-row-h); }
.xg-post__when { display: inline-flex; align-items: center; gap: var(--fx-dens-gap-xs); font-size: var(--fx-type-scale-sm); color: var(--fx-muted); font-variant-numeric: tabular-nums; }
.xg-post__grow { flex: 1 1 auto; }
.xg-post__tools { display: flex; align-items: center; gap: var(--fx-dens-gap-xs); }
.xg-post__text { margin: 0; font-size: var(--fx-type-scale-md); line-height: var(--fx-type-line-normal); color: var(--fx-text); white-space: pre-wrap; overflow-wrap: anywhere; }
.xg-post__edit { display: flex; flex-direction: column; gap: var(--fx-dens-gap-sm); }
.xg-post__edit-bar { display: flex; align-items: center; flex-wrap: wrap; gap: var(--fx-dens-gap-sm); }

/* Mosaic: 1 = one wide tile, 2 = side by side, 3 = one tall and two, 4 = two by two. */
.xg-post__media {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--fx-dens-gap-2xs);
  overflow: hidden;
  border-radius: var(--fx-radius-md);
}
.xg-post__media[data-count='1'] { grid-template-columns: 1fr; }
.xg-post__media[data-count='3'],
.xg-post__media[data-count='4'] { grid-template-rows: 1fr 1fr; aspect-ratio: 4 / 3; }
.xg-post__media[data-count='3'] > :first-child { grid-row: span 2; }
.xg-post__tile {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  aspect-ratio: 1;
  min-height: 0;
  overflow: hidden;
  background: var(--fx-surface2);
  color: var(--fx-muted);
}
.xg-post__media[data-count='1'] .xg-post__tile { aspect-ratio: 4 / 3; }
.xg-post__media[data-count='3'] .xg-post__tile,
.xg-post__media[data-count='4'] .xg-post__tile { aspect-ratio: auto; }
.xg-post__img { display: block; width: 100%; height: 100%; object-fit: cover; transition: transform var(--fx-motion) var(--fx-ease); }
.xg-post__tile:hover .xg-post__img { transform: scale(1.03); }
.xg-post__tile:focus-visible { outline: calc(var(--fx-border-w) * 2) solid var(--fx-focus); outline-offset: calc(var(--fx-border-w) * -2); }
.xg-post__badge {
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
.xg-post__badge--video { right: var(--fx-dens-gap-sm); bottom: var(--fx-dens-gap-sm); }
.xg-post__badge--lock { left: var(--fx-dens-gap-sm); top: var(--fx-dens-gap-sm); }
.xg-post__more {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-size: var(--fx-type-scale-2xl);
  font-weight: var(--fx-type-weights-strong);
  color: var(--fx-text);
  background: color-mix(in srgb, var(--fx-bg) calc(var(--fx-opacity-scrim) * 100%), transparent);
  pointer-events: none;
}

.xg-post__foot { display: flex; align-items: center; flex-wrap: wrap; gap: var(--fx-dens-gap-xs) var(--fx-dens-gap-lg); min-height: var(--fx-row-h); }
.xg-post__count { display: inline-flex; align-items: center; gap: var(--fx-dens-gap-xs); font-size: var(--fx-type-scale-sm); color: var(--fx-muted); font-variant-numeric: tabular-nums; }
.xg-post__count[data-mine] { color: var(--fx-accent); }
.xg-post__social { display: flex; flex-direction: column; gap: var(--fx-dens-gap-md); padding-top: var(--fx-dens-gap-md); border-top: var(--fx-border-w) solid var(--fx-border); }
@media (prefers-reduced-motion: reduce) {
  .xg-post__img { transition: none; }
  .xg-post__tile:hover .xg-post__img { transform: none; }
}
`;

/** The card's layout rules, added to the page once however many cards are on it. */
function useCardStyles(): void {
  useEffect(() => {
    if (document.getElementById(STYLE_ID)) return;
    const el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = CSS;
    document.head.appendChild(el);
  }, []);
}

/** How many tiles a post shows before the last one turns into "+N". */
const MEDIA_SHOWN = 4;

function Tile({ item, extra, onOpen }: { item: Media; extra: number; onOpen?: (e: MouseEvent) => void }) {
  const [broken, setBroken] = useState(false);
  const video = item.kind === 'video';
  // A photo without a thumbnail shows the photo itself; a video without a poster shows a play mark.
  const src = item.thumbUrl ?? (video ? null : item.url);
  const what = video ? 'video' : 'photo';
  const label = `Open ${what}${item.caption ? `: ${item.caption}` : ''}${extra > 0 ? `, and ${extra} more` : ''}`;
  return (
    <a className="xg-post__tile" href={`/m/${encodeURIComponent(item.id)}`} data-kind={item.kind} data-fx-ctx-target={CTX.media} data-fx-ctx-payload={item.id} aria-label={label} title={item.caption || undefined} onClick={onOpen}>
      {src && !broken
        ? <img className="xg-post__img" src={src} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} />
        : <Icon name={video ? 'play' : 'file'} size={24} />}
      {item.private && (
        <span className="xg-post__badge xg-post__badge--lock" title="Private: visitors do not see this one"><Icon name="lock" size={10} /></span>
      )}
      {video && extra <= 0 && (
        <span className="xg-post__badge xg-post__badge--video">
          <Icon name="play" size={10} />
          {item.duration ? formatDuration(item.duration) : 'Video'}
        </span>
      )}
      {extra > 0 && <span className="xg-post__more" aria-hidden="true">+{extra}</span>}
    </a>
  );
}

const HIDDEN_WHY: Record<string, string> = {
  private_media: 'Visitors do not see this post: its photos and videos are in a private album.',
  no_media: 'Visitors do not see this post: its photos and videos are gone or not ready.',
};

export function PostCard({ post, owner = false, onChanged, onDeleted, onOpenMedia }: PostCardProps) {
  useCardStyles();
  const [social, setSocial] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(post.text);
  const [busy, setBusy] = useState<'' | 'save' | 'delete'>('');
  const [error, setError] = useState('');

  const shown = post.media.slice(0, MEDIA_SHOWN);
  const extra = post.media.length - shown.length;
  const when = timeAgo(post.publishedAt);
  const draftOver = draft.length > POST_TEXT_MAX;
  // A post needs text or media: the text can be emptied only while media stays on it.
  const canSave = !draftOver && (draft.trim().length > 0 || post.media.length > 0) && draft.trim() !== post.text;

  const startEdit = () => { setDraft(post.text); setError(''); setEditing(true); };

  const save = async () => {
    setBusy('save');
    setError('');
    try {
      onChanged?.(await updatePost(post.id, { text: draft }));
      setEditing(false);
    } catch (e) {
      setError(feedErrorMessage(e));
    } finally {
      setBusy('');
    }
  };

  const remove = async () => {
    setBusy('delete');
    setError('');
    try {
      await deletePost(post.id);
      onDeleted?.(post.id);
    } catch (e) {
      setError(feedErrorMessage(e));
      setBusy('');
    }
  };

  // Closing the likes and comments panel reads the post again, so the counts on the card match what was done in it.
  const toggleSocial = () => {
    const open = !social;
    setSocial(open);
    if (!open && onChanged) void getPost(post.id).then(onChanged, () => undefined);
  };

  return (
    <Container className="xg-post-card">
      <article className="xg-post" data-post={post.id} data-hidden={post.hidden || undefined} aria-label={when ? `Post, ${fullTime(post.publishedAt)}` : 'Post'}>
        <header className="xg-post__head">
          <time className="xg-post__when" dateTime={post.publishedAt} title={fullTime(post.publishedAt)}>
            <Icon name="clock" size={12} />
            {when}
          </time>
          {owner && post.hidden && <Chip tone="warning">Hidden from visitors</Chip>}
          <span className="xg-post__grow" />
          {owner && !editing && (
            <div className="xg-post__tools" role="toolbar" aria-label="Post tools">
              <Button size="sm" tone="ghost" icon="edit" disabled={!!busy} onClick={startEdit}>Edit</Button>
              <Button size="sm" tone="ghost" icon="trash" busy={busy === 'delete'} disabled={!!busy} confirm="Delete this post? Its likes and comments go with it. The photos and videos stay in the library." onClick={() => void remove()}>Delete</Button>
            </div>
          )}
        </header>

        {owner && post.hidden && <Note tone="warning" icon="lock">{HIDDEN_WHY[post.hidden] ?? 'Visitors do not see this post.'}</Note>}

        {editing ? (
          <div className="xg-post__edit">
            <TextField
              label="Post text"
              value={draft}
              onChange={setDraft}
              rows={4}
              autoFocus
              disabled={busy === 'save'}
              error={draftOver ? `Keep it to ${POST_TEXT_MAX.toLocaleString()} characters.` : undefined}
            />
            <div className="xg-post__edit-bar" role="toolbar" aria-label="Edit post">
              <Button tone="primary" icon="check" busy={busy === 'save'} disabled={!canSave} onClick={() => void save()}>Save</Button>
              <Button tone="ghost" disabled={busy === 'save'} onClick={() => setEditing(false)}>Cancel</Button>
            </div>
          </div>
        ) : (
          post.text && <p className="xg-post__text">{post.text}</p>
        )}

        {shown.length > 0 && (
          <div className="xg-post__media" data-count={shown.length}>
            {shown.map((item, i) => (
              <Tile key={item.id} item={item} extra={i === shown.length - 1 ? extra : 0} onOpen={onOpenMedia ? (e) => onOpenMedia(post.media, i, e) : undefined} />
            ))}
          </div>
        )}

        {error && <Note tone="danger">{error}</Note>}

        <footer className="xg-post__foot" role="toolbar" aria-label="Likes and comments">
          {!social && (
            <>
              <span className="xg-post__count" data-mine={post.likes.mine || undefined} title={post.likes.mine ? 'You liked this' : undefined}>
                <Icon name="star" size={14} />
                {countLabel(post.likes.count, 'like')}
              </span>
              <span className="xg-post__count">{countLabel(post.commentCount, 'comment')}</span>
            </>
          )}
          <span className="xg-post__grow" />
          {LazySocial && (
            <Button size="sm" tone="ghost" icon={social ? 'chevron-up' : 'chevron-down'} aria-expanded={social} onClick={toggleSocial}>
              {social ? 'Close' : post.commentCount > 0 ? 'Like or read comments' : 'Like or comment'}
            </Button>
          )}
        </footer>

        {LazySocial && social && (
          <div className="xg-post__social">
            <Suspense fallback={<span className="fx-muted" role="status" aria-live="polite">Loading…</span>}>
              <LazySocial id={post.id} />
            </Suspense>
          </div>
        )}
      </article>
    </Container>
  );
}

export default PostCard;
