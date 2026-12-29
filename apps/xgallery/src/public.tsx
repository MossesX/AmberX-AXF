/**
 * The page a visitor gets at `xgallery.amberxai.com/<link name>`: one public album and nothing else.
 *
 * main.tsx renders this instead of the gallery (App.tsx) whenever the address is a single path part that is not one of
 * the app's own words (lib/linkname.ts `linkFromPath`). This module and what it imports know nothing of the gallery:
 * no app shell, no nav, no app menu, no other albums, no feed, no sign-in state, no owner screen or button, and no
 * code path that loads them. It reads only the visitor routes `GET /api/link/<name>` and `/items`
 * (server/routes/links.py), which answer that one album.
 *
 * What it shows: the album's name, its description and counts, its photos and videos in album order, and the
 * full-screen viewer (components/Viewer: centred, as large as the screen allows both ways up, no sideways overflow).
 * `?item=<id>` in the address opens the viewer at that item, so a visitor can hand on one photo.
 *
 * A private album and a name nobody has get the server's one and only not-found answer, and this page draws one and
 * the same Not found screen for both: same words, same title, nothing that tells them apart. Capitals do not matter
 * (the server folds them); once the album has loaded the address bar shows its link as it is spelled.
 *
 * Going private stops the link at once: every file is fetched through the link, so the server refuses the files at
 * once too; the page also asks again when it comes back into view and every 30 seconds, and then shows Not found.
 *
 * Every state is drawn: loading, not found, could not load (offline says so and tries again when the connection is
 * back), an empty album, one item, many (More loads the next page, by itself near the end), long names.
 * Layout only: every colour, space, size and font is a framework token; buttons are the framework's.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Button, ControlScope, Icon, Note } from './axf/react';
import { getPublicAlbum, isNotFound, listPublicItems, type PublicAlbum, type PublicMedia } from './api/links';
import { linkFromPath } from './lib/linkname';
import { Viewer, type ViewerItem } from './components/Viewer';

const RECHECK_MS = 30_000;
const VIEWER_KEY = 'xgPublicViewer';
const APP_NAME = 'X Gallery';

const CSS = `
.xg-pub { box-sizing: border-box; min-block-size: 100dvh; background: var(--fx-bg); color: var(--fx-text); font-family: var(--fx-font); }
.xg-pub__inner { box-sizing: border-box; display: flex; flex-direction: column; gap: var(--fx-dens-gap-lg); inline-size: 100%; max-inline-size: calc(var(--fx-row-h) * 40); margin-inline: auto; padding: var(--fx-dens-gap-lg); container-type: inline-size; min-inline-size: 0; }
.xg-pub__head { display: flex; flex-direction: column; gap: var(--fx-dens-gap-xs); min-inline-size: 0; }
.xg-pub__title { margin: 0; font-family: var(--fx-font-display); font-size: var(--fx-type-scale-2xl); color: var(--fx-text); overflow-wrap: anywhere; }
.xg-pub__sub { display: inline-flex; align-items: center; gap: var(--fx-dens-gap-xs); margin: 0; font-size: var(--fx-type-scale-sm); color: var(--fx-muted); }
.xg-pub__desc { margin: 0; max-inline-size: 70ch; font-size: var(--fx-type-scale-sm); color: var(--fx-text); white-space: pre-wrap; overflow-wrap: anywhere; }
.xg-pub__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(clamp(calc(var(--fx-row-h) * 3), 22cqi, calc(var(--fx-row-h) * 7)), 1fr));
  gap: var(--fx-dens-gap-xs);
  margin: 0;
  padding: 0;
  list-style: none;
}
.xg-pub__cell { min-inline-size: 0; }
.xg-pub__tile { position: relative; display: block; inline-size: 100%; aspect-ratio: 1; overflow: hidden; border-radius: var(--fx-radius-sm); background: var(--fx-surface2); color: var(--fx-muted); }
.xg-pub__tile:focus-visible { outline: calc(var(--fx-border-w) * 2) solid var(--fx-focus); outline-offset: var(--fx-border-w); }
.xg-pub__img { display: block; inline-size: 100%; block-size: 100%; object-fit: cover; transition: transform var(--fx-motion) var(--fx-ease); }
.xg-pub__tile:hover .xg-pub__img { transform: scale(1.04); }
.xg-pub__blank { display: flex; align-items: center; justify-content: center; inline-size: 100%; block-size: 100%; }
.xg-pub__chip {
  position: absolute;
  right: var(--fx-dens-gap-xs);
  bottom: var(--fx-dens-gap-xs);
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
.xg-pub__state { display: flex; flex-direction: column; align-items: center; gap: var(--fx-dens-gap-md); margin: 0; padding: var(--fx-dens-gap-xl) var(--fx-dens-gap-md); text-align: center; color: var(--fx-muted); }
.xg-pub__state-title { margin: 0; font-family: var(--fx-font-display); font-size: var(--fx-type-scale-xl); color: var(--fx-text); }
.xg-pub__more { display: flex; justify-content: center; }
/* a finger needs 44 px whatever the skin's scale */
@media (pointer: coarse) { .xg-pub .fx-btn { min-height: max(var(--fx-row-h), calc(var(--fx-font-size) * 3.2)); } }
@media (prefers-reduced-motion: reduce) { .xg-pub__img { transition: none; } .xg-pub__tile:hover .xg-pub__img { transform: none; } }
`;

type Status = 'loading' | 'ready' | 'missing' | 'error';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
function countLine(a: PublicAlbum): string {
  return [a.photoCount ? plural(a.photoCount, 'photo') : '', a.videoCount ? plural(a.videoCount, 'video') : ''].filter(Boolean).join(' · ') || 'No photos or videos yet';
}
function duration(seconds: number | null | undefined): string {
  const s = Math.max(0, Math.round(seconds ?? 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
const describe = (m: PublicMedia, i: number) => `${m.kind === 'video' ? 'Video' : 'Photo'} ${i + 1}${m.caption ? `: ${m.caption}` : ''}`;
const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

function itemFromAddress(): string {
  try { return new URLSearchParams(window.location.search).get('item') ?? ''; } catch { return ''; }
}

/** The address of the page, with or without `?item=`. */
function addressFor(link: string, itemId?: string): string {
  return `/${encodeURIComponent(link)}${itemId ? `?item=${encodeURIComponent(itemId)}` : ''}`;
}

function Tile({ m, i, link, onOpen }: { m: PublicMedia; i: number; link: string; onOpen: (e: MouseEvent) => void }) {
  const [broken, setBroken] = useState(false);
  const still = m.thumbUrl || (m.kind === 'photo' ? m.url : '');
  return (
    <li className="xg-pub__cell">
      <a className="xg-pub__tile" href={addressFor(link, m.id)} aria-label={describe(m, i)} title={m.caption || undefined}
        data-kind={m.kind} data-axf-target={`button:open-item-${i + 1}`} onClick={onOpen}>
        {still && !broken
          ? <img className="xg-pub__img" src={still} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} />
          : <span className="xg-pub__blank"><Icon name={m.kind === 'video' ? 'play' : 'file'} /></span>}
        {m.kind === 'video' && <span className="xg-pub__chip"><Icon name="play" size={10} />{m.duration ? duration(m.duration) : 'Video'}</span>}
      </a>
    </li>
  );
}

function StateBox({ title, children, icon }: { title: string; icon: string; children?: ReactNode }) {
  return (
    <div className="xg-pub__state" role="status" aria-live="polite">
      <Icon name={icon} />
      <h1 className="xg-pub__state-title">{title}</h1>
      {children}
    </div>
  );
}

export function PublicAlbumPage({ link: asked }: { link: string }) {
  const [link, setLink] = useState(asked);
  const [status, setStatus] = useState<Status>('loading');
  const [album, setAlbum] = useState<PublicAlbum | null>(null);
  const [items, setItems] = useState<PublicMedia[]>([]);
  const [next, setNext] = useState('');
  const [more, setMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [open, setOpen] = useState(-1);
  const [wantItem, setWantItem] = useState(itemFromAddress);
  const pushed = useRef(false);
  const sentinel = useRef<HTMLDivElement | null>(null);

  const gone = useCallback(() => {
    // the one Not found screen: drop everything the page held, the viewer included
    setAlbum(null); setItems([]); setNext(''); setOpen(-1); setStatus('missing');
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    setStatus((s) => (s === 'ready' ? s : 'loading'));
    try {
      const [a, page] = await Promise.all([getPublicAlbum(link, { signal }), listPublicItems(link, { signal })]);
      if (signal?.aborted) return;
      setAlbum(a); setItems(page.items); setNext(page.next); setMoreError(false); setStatus('ready');
      if (a.link && a.link !== link) setLink(a.link);
    } catch (e) {
      if (signal?.aborted) return;
      if (isNotFound(e)) gone();
      else setStatus((s) => (s === 'ready' ? s : 'error'));
    }
  }, [link, gone]);

  useEffect(() => {
    const ctl = new AbortController();
    void load(ctl.signal);
    return () => ctl.abort();
    // `link` changing to its own spelling must not load twice
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);

  // the address bar shows the link as it is spelled (capitals and spaces folded by the server)
  useEffect(() => {
    if (status !== 'ready' || !album) return;
    const want = addressFor(album.link, open >= 0 ? items[open]?.id : undefined);
    if (`${window.location.pathname}${window.location.search}` !== want && !pushed.current) window.history.replaceState(window.history.state, '', want);
  }, [status, album, open, items]);

  // still public? Asked again when the page comes back into view, when the connection is back, and now and then
  useEffect(() => {
    if (status !== 'ready' && status !== 'error') return;
    const again = async () => {
      try {
        const a = await getPublicAlbum(link);
        setAlbum(a);
        if (status === 'error') void load();
      } catch (e) { if (isNotFound(e)) gone(); }
    };
    const onVisible = () => { if (document.visibilityState === 'visible') void again(); };
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void again(); }, RECHECK_MS);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', again);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('online', again); };
  }, [status, link, load, gone]);

  const loadMore = useCallback(async () => {
    if (!next || more) return;
    setMore(true); setMoreError(false);
    try {
      const page = await listPublicItems(link, { after: next });
      setItems((list) => [...list, ...page.items.filter((m) => !list.some((x) => x.id === m.id))]);
      setNext(page.next);
    } catch (e) {
      if (isNotFound(e)) gone(); else setMoreError(true);
    } finally {
      setMore(false);
    }
  }, [link, next, more, gone]);

  // the next page loads by itself as the end of the grid comes near
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !next || moreError || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) void loadMore(); }, { rootMargin: '50% 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [next, moreError, loadMore]);

  // ?item=<id>: open the viewer at that item once it is loaded (or say nothing and show the album when it is not there)
  useEffect(() => {
    if (!wantItem || status !== 'ready') return;
    const i = items.findIndex((m) => m.id === wantItem);
    if (i >= 0) { setOpen(i); setWantItem(''); }
    else if (!next) setWantItem('');
    else void loadMore();
  }, [wantItem, status, items, next, loadMore]);

  // the phone's Back closes the viewer and stays on the album; any other address change is a page of its own
  useEffect(() => {
    const onPop = () => {
      if (linkFromPath(window.location.pathname) === null || linkFromPath(window.location.pathname)!.toLowerCase() !== link.toLowerCase()) {
        window.location.reload();
        return;
      }
      pushed.current = false;
      const id = itemFromAddress();
      setOpen(id ? items.findIndex((m) => m.id === id) : -1);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [items, link]);

  const openAt = useCallback((i: number) => (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const m = items[i];
    if (!m) return;
    window.history.pushState({ ...(window.history.state ?? {}), [VIEWER_KEY]: true }, '', addressFor(link, m.id));
    pushed.current = true;
    setOpen(i);
  }, [items, link]);

  const close = useCallback(() => {
    if ((window.history.state as Record<string, unknown> | null)?.[VIEWER_KEY]) { window.history.back(); return; }
    setOpen(-1);
    window.history.replaceState(window.history.state, '', addressFor(link));
  }, [link]);

  const onIndex = useCallback((i: number, it: ViewerItem) => {
    window.history.replaceState(window.history.state, '', addressFor(link, it.id));
    setOpen(i);
  }, [link]);

  const viewerItems = useMemo<ViewerItem[]>(() => items.map((m) => ({ id: m.id, kind: m.kind, url: m.url, thumbUrl: m.thumbUrl, title: m.caption || undefined })), [items]);

  useEffect(() => {
    document.title = status === 'ready' && album ? `${album.title || 'Album'} · ${APP_NAME}` : status === 'missing' ? `Not found · ${APP_NAME}` : APP_NAME;
  }, [status, album]);

  let body: ReactNode;
  if (status === 'loading') {
    body = <StateBox icon="grid" title="Opening the album…" />;
  } else if (status === 'missing') {
    body = (
      <StateBox icon="search" title="Not found">
        <p style={{ margin: 0 }}>There is nothing at this link. Check the spelling, or ask the person who sent it for a new one.</p>
      </StateBox>
    );
  } else if (status === 'error' || !album) {
    body = (
      <StateBox icon="alert" title="Could not open the album">
        <p style={{ margin: 0 }}>{offline() ? 'You are offline. The album opens by itself when the connection is back.' : 'Something went wrong on the way. Try again in a moment.'}</p>
        <Button tone="primary" icon="refresh" onClick={() => void load()}>Try again</Button>
      </StateBox>
    );
  } else {
    body = (
      <>
        <header className="xg-pub__head">
          <h1 className="xg-pub__title">{album.title || 'Album'}</h1>
          <p className="xg-pub__sub">{countLine(album)}</p>
          {album.description && <p className="xg-pub__desc">{album.description}</p>}
        </header>
        {items.length === 0 ? (
          <p className="xg-pub__state">Nothing in this album yet.</p>
        ) : (
          <ul className="xg-pub__grid" aria-label={`${album.title || 'Album'}: photos and videos`}>
            {items.map((m, i) => <Tile key={m.id} m={m} i={i} link={link} onOpen={openAt(i)} />)}
          </ul>
        )}
        {next && <div ref={sentinel} aria-hidden="true" />}
        {next && (
          <div className="xg-pub__more">
            {moreError && <Note tone="warning">Could not load more.</Note>}
            <Button tone="ghost" icon={moreError ? 'refresh' : 'chevron-down'} busy={more} onClick={() => void loadMore()}>{moreError ? 'Try again' : 'More'}</Button>
          </div>
        )}
        {open >= 0 && viewerItems[open] && (
          <Viewer items={viewerItems} index={open} onClose={close} onIndexChange={onIndex} label={album.title || 'Album'} />
        )}
      </>
    );
  }

  return (
    <ControlScope address="view:public-album">
      <style>{CSS}</style>
      <main className="xg-pub" data-xg-public data-xg-status={status}>
        <div className="xg-pub__inner">{body}</div>
      </main>
    </ControlScope>
  );
}
