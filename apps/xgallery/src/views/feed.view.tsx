/**
 * Feed (/): the home screen. The owner's posts, newest first, each a card with its text, its photos and videos, its
 * date and its like and comment counts; the next page loads as the end scrolls into view. The owner gets the composer
 * on top and sees every post, the ones visitors do not see marked as such. A tap on a photo or video opens the
 * full-screen viewer over that post's photos and videos (../components/GalleryViewer).
 *
 * Layout only below: every colour, size, gap and radius is a theme token; controls are the framework's.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Icon, Note } from '../axf/react';
import { feedErrorMessage, listFeed, listPosts, type Post } from '../api/feed';
import { PostCard } from '../components/PostCard';
import { PostComposer } from '../components/PostComposer';
import { useGalleryViewer } from '../components/GalleryViewer';
import { useOwnerState } from '../lib/session';
import { useScreen } from '../gallery/live';

export const path = '/';
export const title = 'Feed';
export const icon = 'home';
export const nav = { label: 'Feed', icon: 'home', order: 0 };

const CSS = `
.xg-feed {
  display: flex;
  flex-direction: column;
  gap: var(--fx-dens-gap-3xl);
  width: 100%;
  max-width: calc(var(--fx-dialog-w) * 1.25);
  min-width: 0;
  margin-inline: auto;
  padding: var(--fx-dens-gap-lg);
  box-sizing: border-box;
}
.xg-feed__list { display: flex; flex-direction: column; gap: var(--fx-dens-gap-3xl); margin: 0; padding: 0; list-style: none; }
.xg-feed__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--fx-dens-gap-sm);
  padding: var(--fx-dens-gap-4xl) var(--fx-dens-gap-lg);
  border: var(--fx-border-w) dashed var(--fx-border);
  border-radius: var(--fx-radius-lg);
  color: var(--fx-muted);
  text-align: center;
}
.xg-feed__empty-title { margin: 0; font-family: var(--fx-font-display); font-size: var(--fx-type-scale-lg); color: var(--fx-text); }
.xg-feed__empty-hint { margin: 0; font-size: var(--fx-type-scale-sm); }
.xg-feed__status { padding: var(--fx-dens-gap-xl); text-align: center; color: var(--fx-muted); }
.xg-feed__foot { display: flex; flex-direction: column; align-items: center; gap: var(--fx-dens-gap-sm); }
.xg-feed__end { font-size: var(--fx-type-scale-sm); color: var(--fx-muted); text-align: center; }
/* The end-of-list marker the observer watches; it only needs to exist in the layout. */
.xg-feed__sentinel { width: 100%; height: var(--fx-border-w); }
:where([data-fx-narrow]) .xg-feed { padding: var(--fx-dens-gap-sm); gap: var(--fx-dens-gap-xl); }
:where([data-fx-narrow]) .xg-feed__list { gap: var(--fx-dens-gap-xl); }
`;

const PAGE = 10;

type Phase = 'first' | 'idle' | 'more' | 'done';

export function Component() {
  const who = useOwnerState();
  const owner = who === 'owner';
  const viewer = useGalleryViewer({ label: 'Feed' });
  useScreen({ screen: 'feed' });
  const [posts, setPosts] = useState<Post[]>([]);
  const [next, setNext] = useState('');
  const [phase, setPhase] = useState<Phase>('first');
  const [error, setError] = useState('');
  const end = useRef<HTMLDivElement | null>(null);
  const abort = useRef<AbortController | null>(null);

  const fetchPage = useCallback(async (cursor: string, have: Post[]) => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setPhase(cursor ? 'more' : 'first');
    setError('');
    try {
      // The owner reads /api/posts: every post, with the ones the public feed leaves out flagged.
      const page = await (owner ? listPosts : listFeed)({ cursor, limit: PAGE, signal: ctl.signal });
      if (ctl.signal.aborted) return;
      // a page boundary can repeat a post when one was published between two requests
      const seen = new Set(have.map((p) => p.id));
      setPosts([...have, ...page.items.filter((p) => !seen.has(p.id))]);
      setNext(page.next);
      setPhase(page.next ? 'idle' : 'done');
    } catch (e) {
      if (ctl.signal.aborted) return;
      setError(feedErrorMessage(e));
      setPhase('idle');
    }
  }, [owner]);

  // First page once it is known who is looking, and again when that changes (sign-in, sign-out).
  useEffect(() => {
    if (who === 'checking') return;
    setPosts([]);
    setNext('');
    void fetchPage('', []);
    return () => abort.current?.abort();
  }, [who, fetchPage]);

  // Next page when the end of the list comes near the viewport; an error stops it until the person retries.
  useEffect(() => {
    const el = end.current;
    if (!el || phase !== 'idle' || !next || error || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((en) => en.isIntersecting)) void fetchPage(next, posts);
    }, { rootMargin: '100% 0%' });
    io.observe(el);
    return () => io.disconnect();
  }, [phase, next, error, posts, fetchPage]);

  const onPosted = (post: Post) => setPosts((have) => [post, ...have.filter((p) => p.id !== post.id)]);
  const onChanged = (post: Post) => setPosts((have) => have.map((p) => (p.id === post.id ? post : p)));
  const onDeleted = (id: string) => setPosts((have) => have.filter((p) => p.id !== id));

  const loadingFirst = who === 'checking' || (phase === 'first' && !error);
  const empty = phase === 'done' && !posts.length && !error;
  const retry = () => void fetchPage(posts.length ? next : '', posts);

  return (
    <div className="xg-feed" aria-busy={loadingFirst || phase === 'more'}>
      <style>{CSS}</style>

      {owner && <PostComposer onPosted={onPosted} />}

      {posts.length > 0 && (
        <ul className="xg-feed__list" aria-label="Posts">
          {posts.map((p) => (
            <li key={p.id}>
              <PostCard post={p} owner={owner} onChanged={onChanged} onDeleted={onDeleted} onOpenMedia={(media, i, e) => viewer.click(media, i)(e)} />
            </li>
          ))}
        </ul>
      )}

      {empty && (
        <div className="xg-feed__empty">
          <Icon name="sparkles" size={28} />
          <p className="xg-feed__empty-title">No posts yet</p>
          <p className="xg-feed__empty-hint">
            {owner ? 'Write the first one above: a few words, a photo, a video, or all three.' : 'New photos and videos will show up here. Check back soon.'}
          </p>
        </div>
      )}

      {loadingFirst && <div className="xg-feed__status" role="status" aria-live="polite">Loading…</div>}

      <div ref={end} className="xg-feed__sentinel" aria-hidden="true" />

      {(error || phase === 'more' || (phase === 'idle' && !!next)) && (
        <div className="xg-feed__foot">
          {error && <Note tone="danger">{error}</Note>}
          {error
            ? <Button icon="refresh" onClick={retry}>Try again</Button>
            : <Button tone="ghost" busy={phase === 'more'} onClick={() => void fetchPage(next, posts)}>{phase === 'more' ? 'Loading…' : 'Show more'}</Button>}
        </div>
      )}

      {phase === 'done' && posts.length > PAGE && <div className="xg-feed__end">That is everything.</div>}
      {viewer.element}
    </div>
  );
}
