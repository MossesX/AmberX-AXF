/**
 * Item: one photo or video, large. A video is a mock player (poster, play button, a scrub bar that runs on a timer);
 * nothing streams. Likes and comments are local state for this session only: they survive prev / next and back, and
 * vanish on reload.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { Button, IconButton, TextField } from '../../axf/react';
import { Avatar } from '../../look/Avatar';
import { items, me, type Comment, type Item } from '../../sample';
import './item.css';

export const meta = { id: 'item', title: 'Item', icon: 'file', nav: false, order: 60 };

/* ---------------- local state (module-level so it outlives one visit) ---------------- */

interface Social {
  liked: boolean;
  likes: number;
  comments: Comment[];
}

const social = new Map<string, Social>();
const listeners = new Set<() => void>();
let version = 0;

function socialOf(it: Item): Social {
  let s = social.get(it.id);
  if (!s) {
    s = { liked: false, likes: it.likes, comments: it.comments };
    social.set(it.id, s);
  }
  return s;
}

function update(id: string, fn: (s: Social) => Social): void {
  const cur = social.get(id);
  if (!cur) return;
  social.set(id, fn(cur));
  version += 1;
  for (const l of listeners) l();
}

function useSocial(it: Item | undefined): Social | undefined {
  useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => version,
    () => version,
  );
  return it ? socialOf(it) : undefined;
}

/* ---------------- formatting ---------------- */

const count = (n: number) => (n >= 10_000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : n.toLocaleString());

function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

function longDate(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at;
  return d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function ago(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at;
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/* ---------------- navigation ---------------- */

const open = (id: string) => { window.location.hash = `#/item/${encodeURIComponent(id)}`; };

function back(): void {
  if (window.history.length > 1) window.history.back();
  else window.location.hash = '#/library';
}

/* ---------------- screen ---------------- */

export default function ItemScreen({ param }: { param?: string }) {
  const index = useMemo(() => items.findIndex((i) => i.id === param), [param]);
  const item = index >= 0 ? items[index] : undefined;
  const prev = index > 0 ? items[index - 1] : undefined;
  const next = index >= 0 && index < items.length - 1 ? items[index + 1] : undefined;
  const s = useSocial(item);

  // Arrow keys step through items unless the user is typing or on the scrub bar.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"], [role="slider"]'))) return;
      if (e.key === 'ArrowLeft' && prev) open(prev.id);
      else if (e.key === 'ArrowRight' && next) open(next.id);
      else if (e.key === 'Escape') back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prev, next]);

  if (!item || !s) {
    return (
      <div className="xg-item xg-item--missing">
        <p className="fx-muted">That photo or video isn’t in the gallery.</p>
        <Button tone="primary" icon="grid" onClick={() => { window.location.hash = '#/library'; }}>Go to the library</Button>
      </div>
    );
  }

  const like = () => update(item.id, (c) => ({ ...c, liked: !c.liked, likes: c.likes + (c.liked ? -1 : 1) }));
  const comment = (text: string) =>
    update(item.id, (c) => ({ ...c, comments: [...c.comments, { name: me.name, text, at: new Date().toISOString() }] }));

  return (
    <div className="xg-item" data-kind={item.kind}>
      <div className="xg-item__bar" role="toolbar" aria-label="Item navigation">
        <Button tone="ghost" size="sm" icon="arrow-left" onClick={back}>Back</Button>
        <span className="xg-item__pos fx-muted">{index + 1} of {items.length}</span>
        <span className="xg-item__step">
          <IconButton icon="chevron-left" label="Previous" size={18} disabled={!prev} onClick={() => prev && open(prev.id)} />
          <IconButton icon="chevron-right" label="Next" size={18} disabled={!next} onClick={() => next && open(next.id)} />
        </span>
      </div>

      <div className="xg-item__stage">
        {item.kind === 'video' ? <MockPlayer key={item.id} item={item} /> : (
          <figure className="xg-item__media xg-item__media--photo">
            <img src={item.src} alt={item.caption} decoding="async" draggable={false} />
          </figure>
        )}
        {prev && (
          <span className="xg-item__edge xg-item__edge--prev">
            <IconButton icon="chevron-left" label={`Previous: ${prev.caption}`} size={22} onClick={() => open(prev.id)} />
          </span>
        )}
        {next && (
          <span className="xg-item__edge xg-item__edge--next">
            <IconButton icon="chevron-right" label={`Next: ${next.caption}`} size={22} onClick={() => open(next.id)} />
          </span>
        )}
      </div>

      <aside className="xg-item__side" aria-label="About this item">
        <header className="xg-item__author">
          <Avatar who="brett" size="md" />
          <span className="xg-item__author-text">
            <strong>{me.name}</strong>
            <span className="fx-muted">@{me.handle.replace(/^@/, '')}</span>
          </span>
        </header>

        <h1 className="xg-item__caption">{item.caption}</h1>
        <time className="xg-item__date fx-muted" dateTime={item.at}>
          {longDate(item.at)}
          {item.kind === 'video' && item.duration ? ` · ${clock(item.duration)}` : ''}
        </time>

        <div className="xg-item__actions" role="toolbar" aria-label="Item actions">
          <Button tone={s.liked ? 'primary' : 'ghost'} size="sm" icon="star" aria-pressed={s.liked} onClick={like} aria-label={`${s.liked ? 'Unlike' : 'Like'}, ${s.likes} likes`}>
            {count(s.likes)}
          </Button>
          <span className="fx-muted xg-item__count">
            {s.comments.length} {s.comments.length === 1 ? 'comment' : 'comments'}
          </span>
        </div>

        <Comments list={s.comments} />
        <CommentBox key={item.id} onSend={comment} />
      </aside>
    </div>
  );
}

/* ---------------- mock video player ---------------- */

const TICK_MS = 250;

function MockPlayer({ item }: { item: Item }) {
  const duration = Math.max(1, item.duration ?? 60);
  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [t, setT] = useState(0);
  const track = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setT((cur) => {
        const nxt = cur + TICK_MS / 1000;
        if (nxt >= duration) { setPlaying(false); return duration; }
        return nxt;
      });
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [playing, duration]);

  const toggle = () => {
    setStarted(true);
    if (!playing && t >= duration) setT(0);
    setPlaying((p) => !p);
  };

  const seekTo = useCallback((clientX: number) => {
    const el = track.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    setStarted(true);
    setT(f * duration);
  }, [duration]);

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    seekTo(e.clientX);
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) seekTo(e.clientX);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 10 : 5;
    if (e.key === 'ArrowLeft') setT((c) => Math.max(0, c - step));
    else if (e.key === 'ArrowRight') setT((c) => Math.min(duration, c + step));
    else if (e.key === 'Home') setT(0);
    else if (e.key === 'End') setT(duration);
    else if (e.key === ' ' || e.key === 'Enter') toggle();
    else return;
    e.preventDefault();
    setStarted(true);
  };

  const pct = (t / duration) * 100;

  return (
    <figure className="xg-item__media xg-item__media--video" data-playing={playing || undefined}>
      <img src={started ? item.src : (item.poster ?? item.src)} alt={item.caption} decoding="async" draggable={false} onClick={toggle} />
      {/* The poster carries its own play mark; the overlay button shows once playback has started and is paused. */}
      {started && !playing && (
        <span className="xg-item__bigplay">
          <span className="xg-item__bigplay-disc">
            <IconButton icon="play" label={t >= duration ? 'Play again' : 'Resume'} size={36} onClick={toggle} />
          </span>
        </span>
      )}
      <div className="xg-item__controls" role="toolbar" aria-label="Player">
        <IconButton icon={playing ? 'pause' : 'play'} label={playing ? 'Pause' : 'Play'} size={18} onClick={toggle} />
        <span className="xg-item__time">{clock(t)}</span>
        <div
          ref={track}
          className="xg-item__track"
          role="slider"
          tabIndex={0}
          aria-label="Seek"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(t)}
          aria-valuetext={`${clock(t)} of ${clock(duration)}`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onKeyDown={onKey}
          style={{ ['--xg-item-pct' as string]: `${pct}%` }}
        >
          <span className="xg-item__fill" />
          <span className="xg-item__knob" />
        </div>
        <span className="xg-item__time fx-muted">{clock(duration)}</span>
      </div>
      <figcaption className="xg-item__note">Sample video · nothing streams</figcaption>
    </figure>
  );
}

/* ---------------- comments ---------------- */

function Comments({ list }: { list: Comment[] }) {
  const end = useRef<HTMLLIElement | null>(null);
  const prevLen = useRef(list.length);
  useEffect(() => {
    if (list.length > prevLen.current) end.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    prevLen.current = list.length;
  }, [list.length]);

  if (!list.length) return <p className="xg-item__none fx-muted">No comments yet. Be the first.</p>;
  return (
    <ul className="xg-item__comments" aria-label="Comments">
      {list.map((c, i) => (
        <li key={`${c.name}-${c.at}-${i}`} className="xg-item__comment" ref={i === list.length - 1 ? end : undefined}>
          <Avatar who={c.name === me.name ? 'brett' : c.name} size="sm" label="" />
          <span className="xg-item__comment-text">
            <strong>{c.name}</strong> {c.text}
            <span className="fx-muted xg-item__comment-at"> · {ago(c.at)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function CommentBox({ onSend }: { onSend: (text: string) => void }) {
  const [draft, setDraft] = useState('');
  const send = (e: FormEvent) => {
    e.preventDefault();
    const t = draft.trim();
    if (!t) return;
    onSend(t);
    setDraft('');
  };
  return (
    <form className="xg-item__reply" onSubmit={send} aria-label="Add a comment">
      <TextField className="xg-item__reply-field" label="Add a comment" value={draft} onChange={setDraft} placeholder="Say something nice…" />
      <Button type="submit" size="sm" tone="primary" icon="arrow-right" disabled={!draft.trim()}>Send</Button>
    </form>
  );
}
