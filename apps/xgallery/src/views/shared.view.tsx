/**
 * Shared album (/s/:token): what a private link opens. Never in the nav, never linked from another screen; the page
 * carries `noindex` and sends no referrer, so the address does not leak to search engines or to other sites.
 *
 * - The link is checked first. Unknown or revoked: one plain message, nothing about the album.
 * - An album with a password shows its title and one password field, nothing else, until the password is given.
 * - Open: the album's photos and videos with the same All / Photos / Videos row as an album (framework TabGroup,
 *   settings id `xgallery.shared.kind`). A tile opens the item on this same address (`?item=<id>`), so the token
 *   never travels to another screen and Back returns to the grid.
 *
 * Layout only below: every value is a theme token and every control is the framework's.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { Button, Icon, Note, TabGroup, TextField, type TabDef } from '../axf/react';
import {
  PASSWORD_MAX, getSharedAlbum, isGone, isLocked, listSharedItems, shareErrorMessage, sharePath, unlockSharedAlbum,
  type SharedAlbum, type SharedKind, type SharedMedia,
} from '../api/share';
import { MediaGrid } from '../components/MediaGrid';
import { navigate, useLocation } from '../lib/router';
import type { ViewProps } from '../lib/views';

export const path = '/s/:token';
export const title = 'Shared album';
export const icon = 'lock';
export const nav = false;

const page: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 'var(--fx-dens-gap-2xl)',
  padding: 'var(--fx-dens-gap-3xl)',
  minInlineSize: 0,
};
const centred: CSSProperties = { display: 'flex', justifyContent: 'center', padding: 'var(--fx-dens-gap-4xl) var(--fx-dens-gap-3xl)' };
const card: CSSProperties = { inlineSize: '100%', maxInlineSize: 'calc(var(--fx-row-h) * 18)' };
const cardBody: CSSProperties = { padding: 'calc(var(--fx-space) * 4)' };
const plain: CSSProperties = { margin: 0 };
const titleRow: CSSProperties = { display: 'flex', alignItems: 'center', gap: 'var(--fx-dens-gap-md)', margin: 0, minInlineSize: 0 };
const titleText: CSSProperties = { minInlineSize: 0, overflowWrap: 'anywhere' };
const description: CSSProperties = { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };
const viewer: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--fx-dens-gap-lg)', minInlineSize: 0 };
const viewerBar: CSSProperties = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--fx-dens-gap-md)' };
const spacer: CSSProperties = { flex: 1 };
const stage: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  minBlockSize: 'calc(var(--fx-row-h) * 6)',
  borderRadius: 'var(--fx-radius-md)',
  background: 'var(--fx-surface2)',
  overflow: 'hidden',
};
const media: CSSProperties = { display: 'block', maxInlineSize: '100%', maxBlockSize: '78dvh', objectFit: 'contain' };

/** Out of the layout, still mounted. */
const gone: CSSProperties = { display: 'none' };

const HEAD_MARK = 'data-xg-shared';

/** `noindex` and `no-referrer` for as long as the screen is up: the address is a key, not a page to find or pass on. */
function usePrivatePage(): void {
  useEffect(() => {
    const add = (name: string, content: string) => {
      const el = document.createElement('meta');
      el.name = name;
      el.content = content;
      el.setAttribute(HEAD_MARK, '');
      document.head.appendChild(el);
      return el;
    };
    const tags = [add('robots', 'noindex, nofollow, noarchive'), add('referrer', 'no-referrer')];
    return () => { tags.forEach((t) => t.remove()); };
  }, []);
}

function useDocumentTitle(text: string): void {
  useEffect(() => {
    if (!text) return;
    const before = document.title;
    document.title = before.includes(' · ') ? `${text} · ${before.split(' · ').pop()}` : text;
    return () => { document.title = before; };
  }, [text]);
}

const countLine = (photos: number, videos: number): string => {
  const part = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  return [photos ? part(photos, 'photo') : '', videos ? part(videos, 'video') : ''].filter(Boolean).join(' · ') || 'Empty';
};

function Centred({ label, busy, children }: { label: string; busy?: boolean; children: ReactNode }) {
  return (
    <div style={centred}>
      <section className="fx-card" style={card} aria-label={label} aria-busy={busy || undefined}>
        <div style={cardBody}>{children}</div>
      </section>
    </div>
  );
}

/* ---------------- locked: the password prompt ---------------- */

function PasswordPrompt({ token, albumTitle, onOpen, onGone }: { token: string; albumTitle: string; onOpen: (a: SharedAlbum) => void; onGone: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!password) { setError('Enter the password.'); return; }
    setBusy(true);
    setError('');
    try {
      const shared = await unlockSharedAlbum(token, password.slice(0, PASSWORD_MAX));
      if (shared.state === 'open') { onOpen(shared); return; }
      setError('Wrong password.');
    } catch (err) {
      if (isGone(err)) { onGone(); return; }
      setError(shareErrorMessage(err));
    } finally {
      setBusy(false);
    }
    setPassword('');
  };

  return (
    <Centred label="Album password">
      <form className="fx-form" onSubmit={(e) => void submit(e)} noValidate>
        <div className="fx-stack fx-stack--sm">
          <h1 style={titleRow}><Icon name="lock" size={18} /><span style={titleText}>{albumTitle || 'Private album'}</span></h1>
          <p className="fx-muted" style={plain}>This album is private. Enter the password you were given to see it.</p>
        </div>
        <TextField
          label="Password" name="album-password" type="password" autoComplete="off"
          value={password} onChange={(v) => { setPassword(v); if (error) setError(''); }}
          error={error || undefined} disabled={busy} autoFocus
        />
        <div className="fx-form__actions" role="toolbar" aria-label="Album password">
          <Button type="submit" tone="primary" icon="key" busy={busy}>Open album</Button>
        </div>
      </form>
    </Centred>
  );
}

/* ---------------- open: one item ---------------- */

function ItemViewer({ item, index, count, onBack, onStep }: { item: SharedMedia; index: number; count: number; onBack: () => void; onStep: (by: number) => void }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => { setBroken(false); }, [item.id]);

  // arrow keys step through the album; Escape goes back to the grid
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || (t && /^(INPUT|TEXTAREA|SELECT|VIDEO)$/.test(t.tagName))) return;
      if (e.key === 'ArrowLeft') onStep(-1);
      else if (e.key === 'ArrowRight') onStep(1);
      else if (e.key === 'Escape') onBack();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onBack, onStep]);

  const what = item.kind === 'video' ? 'Video' : 'Photo';
  return (
    <section style={viewer} aria-label={item.caption ? `${what}: ${item.caption}` : what}>
      <div style={viewerBar} role="toolbar" aria-label="Item">
        <Button icon="grid" onClick={onBack}>Back to the album</Button>
        <span style={spacer} />
        <span className="fx-muted" aria-live="polite">{index + 1} of {count}</span>
        <Button tone="ghost" disabled={index <= 0} onClick={() => onStep(-1)}>Previous</Button>
        <Button tone="ghost" disabled={index >= count - 1} onClick={() => onStep(1)}>Next</Button>
      </div>
      <div style={stage}>
        {broken
          ? <Note tone="warning">This {what.toLowerCase()} could not be loaded.</Note>
          : item.kind === 'video'
            ? <video key={item.id} src={item.url} poster={item.thumbUrl ?? undefined} controls playsInline preload="metadata" style={media} onError={() => setBroken(true)} />
            : <img key={item.id} src={item.url} alt={item.caption || 'Photo'} style={media} onError={() => setBroken(true)} />}
      </div>
      {item.caption && <p style={description}>{item.caption}</p>}
    </section>
  );
}

/* ---------------- open: the album ---------------- */

function OpenAlbum({ token, shared, onLocked, onGone }: { token: string; shared: SharedAlbum; onLocked: () => void; onGone: () => void }) {
  const { album } = shared;
  const { search } = useLocation();
  const itemId = useMemo(() => new URLSearchParams(search).get('item') ?? '', [search]);
  const [kind, setKind] = useState<SharedKind>('all');
  const [items, setItems] = useState<SharedMedia[]>([]);
  const [loaded, setLoaded] = useState(false);
  const base = sharePath(token);

  const tabs = useMemo<TabDef<SharedKind>[]>(() => [
    { value: 'all', label: 'All', icon: 'grid', badge: album.photoCount + album.videoCount },
    { value: 'photo', label: 'Photos', icon: 'file', badge: album.photoCount },
    { value: 'video', label: 'Videos', icon: 'play', badge: album.videoCount },
  ], [album.photoCount, album.videoCount]);

  const load = useCallback(async (cursor: string, signal: AbortSignal) => {
    try {
      return await listSharedItems(token, album.id, { kind, cursor, signal });
    } catch (e) {
      // the unlock ran out, the password changed, or the link was revoked while the page was open
      if (isLocked(e)) onLocked();
      else if (isGone(e)) onGone();
      throw e;
    }
  }, [token, album.id, kind, onLocked, onGone]);

  const onItems = useCallback((all: SharedMedia[]) => { setItems(all); setLoaded(true); }, []);
  const changeKind = useCallback((k: SharedKind) => { setLoaded(false); setItems([]); setKind(k); }, []);

  const index = itemId ? items.findIndex((i) => i.id === itemId) : -1;
  const current = index >= 0 ? items[index]! : null;

  const back = useCallback(() => navigate(base), [base]);
  const step = useCallback((by: number) => {
    const next = items[index + by];
    if (next) navigate(`${base}?item=${encodeURIComponent(next.id)}`, { replace: true });
  }, [items, index, base]);

  // an `?item=` that is not in what the grid has loaded (an old address, another tab's filter) falls back to the grid
  useEffect(() => {
    if (itemId && loaded && index < 0) navigate(base, { replace: true });
  }, [itemId, loaded, index, base]);

  return (
    <div style={page}>
      <header className="fx-stack fx-stack--xs">
        <h1 style={titleRow}><Icon name="lock" size={18} /><span style={titleText}>{album.title || 'Shared album'}</span></h1>
        <p className="fx-muted" style={plain}>Private album · {countLine(album.photoCount, album.videoCount)}</p>
        {album.description && <p style={description}>{album.description}</p>}
      </header>

      {current && <ItemViewer item={current} index={index} count={items.length} onBack={back} onStep={step} />}

      {/* the grid stays mounted behind an open item, so Back returns to the same place without loading again */}
      <div hidden={!!current} style={current ? gone : undefined}>
        <div className="fx-stack fx-stack--sm">
          <TabGroup id="xgallery.shared.kind" asset="xg-album-kind" label="Show" value={kind} onChange={changeKind} tabs={tabs} />
          <MediaGrid
            kind={kind}
            load={load}
            onItems={onItems}
            hrefFor={(m) => `${base}?item=${encodeURIComponent(m.id)}`}
            emptyLabel={kind === 'photo' ? 'No photos in this album.' : kind === 'video' ? 'No videos in this album.' : 'This album is empty.'}
          />
        </div>
      </div>
    </div>
  );
}

/* ---------------- the screen ---------------- */

type Phase = 'loading' | 'gone' | 'error' | 'ready';

export function Component({ params }: ViewProps) {
  const token = params.token ?? '';
  const [phase, setPhase] = useState<Phase>('loading');
  const [shared, setShared] = useState<SharedAlbum | null>(null);
  const [error, setError] = useState('');
  const seq = useRef(0);

  usePrivatePage();
  useDocumentTitle(shared?.album.title ?? '');

  const check = useCallback(async () => {
    const mine = ++seq.current;
    setPhase('loading');
    setError('');
    try {
      const answer = await getSharedAlbum(token);
      if (mine !== seq.current) return;
      setShared(answer);
      setPhase('ready');
    } catch (e) {
      if (mine !== seq.current) return;
      setShared(null);
      if (isGone(e)) setPhase('gone');
      else { setError(shareErrorMessage(e)); setPhase('error'); }
    }
  }, [token]);

  useEffect(() => {
    void check();
    return () => { seq.current += 1; };
  }, [check]);

  const gone = useCallback(() => { seq.current += 1; setShared(null); setPhase('gone'); }, []);
  const relock = useCallback(() => { void check(); }, [check]);

  if (phase === 'loading') {
    return <Centred label="Shared album" busy><p className="fx-muted" style={plain} role="status" aria-live="polite">Opening the album…</p></Centred>;
  }
  if (phase === 'gone') {
    return (
      <Centred label="Shared album">
        <div className="fx-stack fx-stack--sm">
          <h1 style={plain}>This link does not work</h1>
          <p className="fx-muted" style={plain}>It may have been turned off, or the address is not complete. Ask the person who sent it for a new link.</p>
        </div>
      </Centred>
    );
  }
  if (phase === 'error' || !shared) {
    return (
      <Centred label="Shared album">
        <div className="fx-form">
          <Note tone="danger">{error || 'The album could not be opened.'}</Note>
          <div className="fx-form__actions" role="toolbar" aria-label="Shared album">
            <Button tone="primary" icon="refresh" onClick={() => void check()}>Try again</Button>
          </div>
        </div>
      </Centred>
    );
  }
  if (shared.state === 'locked' || !shared.album.id) {
    return <PasswordPrompt token={token} albumTitle={shared.album.title} onOpen={setShared} onGone={gone} />;
  }
  return <OpenAlbum key={shared.album.id} token={token} shared={shared} onLocked={relock} onGone={gone} />;
}
