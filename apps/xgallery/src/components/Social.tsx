/**
 * Likes and comments on one photo, video or post.
 *
 *   <MediaSocial id={media.id} />
 *   <PostSocial id={post.id} />
 *   <MediaSocial id={media.id} share={token} />     // inside a private album opened through its link
 *
 * `views/media.view.tsx` and `components/PostCard.tsx` look this file up by pattern and load it on demand, by these
 * export names.
 *
 * - Like: one button with the count. The press shows at once and the server's answer settles it; a failed call puts
 *   the old state back and says why.
 * - Comments: oldest first, a page at a time. Anyone can write one; a visitor's name is remembered in this browser.
 *   The owner sees Hide / Show and Delete on every comment, a visitor sees Delete on their own.
 * - Names and comment bodies are plain text from strangers. They are only ever rendered as React text nodes, which
 *   escape them; nothing here builds HTML from them.
 *
 * Layout only below: every colour, size, gap and radius is a theme token; controls are the framework's.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Chip, Icon, Note, TextField } from '../axf/react';
import {
  COMMENT_MAX, DEFAULT_NAME, NAME_MAX,
  addComment, commentFullTime, commentTime, currentShare, deleteComment, getLikes, isAbort, listComments,
  rememberName, rememberedName, setCommentHidden, setLike, socialErrorMessage,
  type Comment, type Likes, type SocialTarget,
} from '../api/social';
import { useOwnerState } from '../lib/session';

export interface SocialProps {
  id: string;
  /** Share token of the private album this is shown in. Default: read from the address bar. */
  share?: string;
}

/* ---------------- layout (tokens only) ---------------- */

const STYLE_ID = 'xg-social-css';
const CSS = `
.xg-social { display: flex; flex-direction: column; gap: var(--fx-dens-gap-md); min-width: 0; }
.xg-social__bar { display: flex; align-items: center; flex-wrap: wrap; gap: var(--fx-dens-gap-xs) var(--fx-dens-gap-md); min-height: var(--fx-row-h); }
.xg-social__count { font-size: var(--fx-type-scale-sm); color: var(--fx-muted); font-variant-numeric: tabular-nums; }
.xg-social__title { margin: 0; font-size: var(--fx-type-scale-md); font-weight: var(--fx-type-weights-strong); color: var(--fx-text); }
.xg-social__list { display: flex; flex-direction: column; gap: var(--fx-dens-gap-md); margin: 0; padding: 0; list-style: none; }
.xg-social__item { display: flex; flex-direction: column; gap: var(--fx-dens-gap-2xs); min-width: 0; padding-top: var(--fx-dens-gap-md); border-top: var(--fx-border-w) solid var(--fx-border); }
.xg-social__item:first-child { padding-top: 0; border-top: 0; }
.xg-social__meta { display: flex; align-items: center; flex-wrap: wrap; gap: var(--fx-dens-gap-2xs) var(--fx-dens-gap-sm); min-height: var(--fx-row-h); }
.xg-social__name { display: inline-flex; align-items: center; gap: var(--fx-dens-gap-xs); min-width: 0; font-size: var(--fx-type-scale-sm); font-weight: var(--fx-type-weights-strong); color: var(--fx-text); overflow-wrap: anywhere; }
.xg-social__when { font-size: var(--fx-type-scale-xs); color: var(--fx-muted); font-variant-numeric: tabular-nums; }
.xg-social__grow { flex: 1 1 auto; }
.xg-social__tools { display: flex; align-items: center; gap: var(--fx-dens-gap-xs); }
.xg-social__body { margin: 0; font-size: var(--fx-type-scale-md); line-height: var(--fx-type-line-normal); color: var(--fx-text); white-space: pre-wrap; overflow-wrap: anywhere; }
.xg-social__item[data-hidden] .xg-social__body { color: var(--fx-muted); }
.xg-social__empty { margin: 0; font-size: var(--fx-type-scale-sm); color: var(--fx-muted); }
.xg-social__form { display: flex; flex-direction: column; gap: var(--fx-dens-gap-sm); margin: 0; }
.xg-social__send { display: flex; align-items: center; flex-wrap: wrap; gap: var(--fx-dens-gap-sm); }
`;

/** The panel's layout rules, added to the page once however many panels are on it. */
function useSocialStyles(): void {
  useEffect(() => {
    if (document.getElementById(STYLE_ID)) return;
    const el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = CSS;
    document.head.appendChild(el);
  }, []);
}

const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;

/* ---------------- like ---------------- */

function LikeButton({ target, id, share }: { target: SocialTarget; id: string; share: string }) {
  const [likes, setLikes] = useState<Likes | null>(null);
  const [error, setError] = useState('');
  // What the server last said, what the visitor last asked for, and whether a call is in flight: quick presses
  // collapse into the last one instead of racing each other.
  const settled = useRef<Likes>({ count: 0, mine: false });
  const wanted = useRef(false);
  const sending = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    const ctl = new AbortController();
    setLikes(null);
    setError('');
    getLikes(target, id, { share, signal: ctl.signal }).then(
      (l) => {
        if (sending.current) return; // a press is already on its way; its answer is newer
        settled.current = l;
        wanted.current = l.mine;
        setLikes(l);
      },
      (e) => { if (!isAbort(e)) setError(socialErrorMessage(e, 'load the likes')); },
    );
    return () => { alive.current = false; ctl.abort(); };
  }, [target, id, share]);

  const flush = async () => {
    if (sending.current) return;
    sending.current = true;
    try {
      while (wanted.current !== settled.current.mine) {
        settled.current = await setLike(target, id, wanted.current, { share });
      }
      if (alive.current) setLikes(settled.current);
    } catch (e) {
      // put back what the server last confirmed
      wanted.current = settled.current.mine;
      if (alive.current) {
        setLikes(settled.current);
        setError(socialErrorMessage(e, 'save your like'));
      }
    } finally {
      sending.current = false;
    }
  };

  const toggle = () => {
    const next = !wanted.current;
    wanted.current = next;
    setError('');
    const from = settled.current;
    setLikes({ mine: next, count: Math.max(0, from.count + (next === from.mine ? 0 : next ? 1 : -1)) });
    void flush();
  };

  const mine = likes?.mine ?? false;
  return (
    <>
      <Button
        tone={mine ? 'primary' : 'neutral'}
        icon="star"
        aria-pressed={mine}
        title={mine ? 'You like this. Press to take it back.' : 'Like this'}
        disabled={!likes && !error}
        onClick={toggle}
      >
        {mine ? 'Liked' : 'Like'}
      </Button>
      <span className="xg-social__count" role="status" aria-live="polite">{likes ? plural(likes.count, 'like') : ''}</span>
      {error && <Note tone="danger">{error}</Note>}
    </>
  );
}

/* ---------------- one comment ---------------- */

interface CommentRowProps {
  comment: Comment;
  owner: boolean;
  busy: boolean;
  onHide: (c: Comment, hidden: boolean) => void;
  onDelete: (c: Comment) => void;
}

function CommentRow({ comment, owner, busy, onHide, onDelete }: CommentRowProps) {
  const hidden = comment.hidden === true;
  const canDelete = owner || comment.mine;
  return (
    <li className="xg-social__item" data-comment={comment.id} data-hidden={hidden || undefined}>
      <div className="xg-social__meta">
        <span className="xg-social__name">
          <Icon name="user" size={14} />
          {comment.name}
        </span>
        {comment.author === 'owner' && <Chip tone="accent">Owner</Chip>}
        {comment.mine && comment.author !== 'owner' && <Chip>You</Chip>}
        {hidden && <Chip tone="warning">Hidden from visitors</Chip>}
        <time className="xg-social__when" dateTime={comment.createdAt} title={commentFullTime(comment.createdAt)}>{commentTime(comment.createdAt)}</time>
        <span className="xg-social__grow" />
        {canDelete && (
          <div className="xg-social__tools" role="toolbar" aria-label={`Comment by ${comment.name}`}>
            {owner && (
              <Button size="sm" tone="ghost" icon="eye" disabled={busy} onClick={() => onHide(comment, !hidden)}>
                {hidden ? 'Show' : 'Hide'}
              </Button>
            )}
            <Button size="sm" tone="ghost" icon="trash" disabled={busy} confirm="Delete this comment? It cannot be brought back." onClick={() => onDelete(comment)}>
              Delete
            </Button>
          </div>
        )}
      </div>
      <p className="xg-social__body">{comment.body}</p>
    </li>
  );
}

/* ---------------- comments ---------------- */

function Comments({ target, id, share, owner }: { target: SocialTarget; id: string; share: string; owner: boolean }) {
  const [items, setItems] = useState<Comment[]>([]);
  const [next, setNext] = useState('');
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [more, setMore] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  const [name, setName] = useState(rememberedName);
  const [body, setBody] = useState('');
  const [posting, setPosting] = useState(false);
  const [formError, setFormError] = useState('');

  // First page. Asked again when the owner signs in or out: the owner's list also carries hidden comments.
  useEffect(() => {
    const ctl = new AbortController();
    setState('loading');
    setError('');
    listComments(target, id, { share, signal: ctl.signal }).then(
      (page) => { setItems(page.items); setNext(page.next); setState('ready'); },
      (e) => { if (!isAbort(e)) { setError(socialErrorMessage(e, 'load the comments')); setState('failed'); } },
    );
    return () => ctl.abort();
  }, [target, id, share, owner, attempt]);

  const loadMore = async () => {
    if (!next || more) return;
    setMore(true);
    setError('');
    try {
      const page = await listComments(target, id, { share, cursor: next });
      // a comment posted from here may already be in the list: keep one of each
      setItems((have) => [...have, ...page.items.filter((c) => !have.some((h) => h.id === c.id))]);
      setNext(page.next);
    } catch (e) {
      setError(socialErrorMessage(e, 'load more comments'));
    } finally {
      setMore(false);
    }
  };

  const hide = useCallback(async (c: Comment, hidden: boolean) => {
    setBusyId(c.id);
    setError('');
    try {
      const changed = await setCommentHidden(target, id, c.id, hidden, { share });
      setItems((have) => have.map((h) => (h.id === c.id ? changed : h)));
    } catch (e) {
      setError(socialErrorMessage(e, hidden ? 'hide the comment' : 'show the comment'));
    } finally {
      setBusyId('');
    }
  }, [target, id, share]);

  const remove = useCallback(async (c: Comment) => {
    setBusyId(c.id);
    setError('');
    try {
      await deleteComment(target, id, c.id, { share });
      setItems((have) => have.filter((h) => h.id !== c.id));
    } catch (e) {
      setError(socialErrorMessage(e, 'delete the comment'));
    } finally {
      setBusyId('');
    }
  }, [target, id, share]);

  const text = body.trim();
  const bodyOver = body.length > COMMENT_MAX;
  const nameOver = name.trim().length > NAME_MAX;
  const canPost = text.length > 0 && !bodyOver && !nameOver && !posting;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canPost) return;
    setPosting(true);
    setFormError('');
    try {
      const made = await addComment(target, id, { body: text, name: owner ? undefined : name }, { share });
      if (!owner) rememberName(name);
      setItems((have) => (have.some((h) => h.id === made.id) ? have : [...have, made]));
      setBody('');
    } catch (err) {
      setFormError(socialErrorMessage(err, 'post your comment'));
    } finally {
      setPosting(false);
    }
  };

  const heading = state !== 'ready' ? 'Comments' : next ? `Comments (${items.length.toLocaleString()}+)` : items.length ? `Comments (${items.length.toLocaleString()})` : 'Comments';

  return (
    <>
      <h3 className="xg-social__title">{heading}</h3>

      {state === 'loading' && <p className="xg-social__empty" role="status" aria-live="polite">Loading comments…</p>}
      {state === 'failed' && (
        <Note tone="danger">
          {error}{' '}
          <Button size="sm" tone="ghost" icon="refresh" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
        </Note>
      )}
      {state === 'ready' && items.length === 0 && <p className="xg-social__empty">No comments yet. Be the first.</p>}

      {items.length > 0 && (
        <ul className="xg-social__list" aria-label="Comments">
          {items.map((c) => <CommentRow key={c.id} comment={c} owner={owner} busy={busyId === c.id} onHide={(x, h) => void hide(x, h)} onDelete={(x) => void remove(x)} />)}
        </ul>
      )}

      {state === 'ready' && next && (
        <div className="xg-social__send">
          <Button tone="ghost" icon="chevron-down" busy={more} onClick={() => void loadMore()}>Show more comments</Button>
        </div>
      )}
      {state === 'ready' && error && <Note tone="danger">{error}</Note>}

      {state !== 'failed' && (
        <form className="xg-social__form" aria-label="Write a comment" onSubmit={(e) => void submit(e)}>
          {!owner && (
            <TextField
              label="Your name"
              name="name"
              value={name}
              onChange={setName}
              placeholder={DEFAULT_NAME}
              autoComplete="nickname"
              disabled={posting}
              hint="Shown with your comment. Remembered on this device."
              error={nameOver ? `Keep it to ${NAME_MAX} characters.` : undefined}
            />
          )}
          <TextField
            label={owner ? 'Comment as the owner' : 'Comment'}
            name="comment"
            value={body}
            onChange={setBody}
            rows={3}
            placeholder="Say something nice"
            disabled={posting}
            error={bodyOver ? `Keep it to ${COMMENT_MAX.toLocaleString()} characters.` : undefined}
          />
          {formError && <Note tone="danger">{formError}</Note>}
          <div className="xg-social__send">
            <Button type="submit" tone="primary" icon="check" busy={posting} disabled={!canPost}>Post comment</Button>
            {body.length > COMMENT_MAX * 0.9 && <span className="xg-social__count">{body.length.toLocaleString()} / {COMMENT_MAX.toLocaleString()}</span>}
          </div>
        </form>
      )}
    </>
  );
}

/* ---------------- the panel ---------------- */

function Social({ target, id, share }: SocialProps & { target: SocialTarget }) {
  useSocialStyles();
  const owner = useOwnerState() === 'owner';
  const token = share ?? currentShare();
  return (
    <section className="xg-social" data-target={target} data-id={id} aria-label="Likes and comments">
      <div className="xg-social__bar" role="toolbar" aria-label="Likes">
        <LikeButton target={target} id={id} share={token} />
      </div>
      <Comments target={target} id={id} share={token} owner={owner} />
    </section>
  );
}

/** Likes and comments on one photo or video. */
export function MediaSocial({ id, share }: SocialProps) {
  return <Social key={id} target="media" id={id} share={share} />;
}

/** Likes and comments on one post. */
export function PostSocial({ id, share }: SocialProps) {
  return <Social key={id} target="post" id={id} share={share} />;
}
