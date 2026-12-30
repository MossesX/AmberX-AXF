/**
 * MediaGrid: the photo and video grid, newest first, loading the next page as the end scrolls into view.
 *
 *   <MediaGrid />                         the whole library
 *   <MediaGrid kind="video" />            videos only (All / Photos / Videos sits in the screen that owns the tabs)
 *   <MediaGrid load={(cursor) => …} />    another source with the same page shape (an album, a shared album)
 *   <MediaGrid reloadKey={n} />           start over when `n` changes (after an upload or a delete)
 *   <MediaGrid selection={sel} />         select several (components/Selection: long press, tick box, Shift + click)
 *
 * Tiles are links to `/m/<id>`. A video carries a play badge with its length; the owner also sees a lock on items
 * that sit only in private albums. Layout only, every value a theme token: the tile size follows the grid's own
 * width (three across on a phone, wider tiles on a desktop) without a breakpoint.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Button, Icon, Note } from '../axf/react';
import { formatDuration, isAbort, listMedia, mediaErrorMessage, type Media, type MediaFilter, type MediaPage } from '../api/media';
import { SELECTION_CSS, SelectTick, type Selection } from './Selection';
import { CTX, rememberMedia, useGalleryChanged } from '../gallery/live';

export interface MediaGridProps {
  /** Which kind to list from the library (ignored when `load` is given). Default `all`. */
  kind?: MediaFilter;
  /** Page loader for another source: called with '' for the first page, then with each page's `next`. */
  load?: (cursor: string, signal: AbortSignal) => Promise<MediaPage>;
  /** Where a tile goes. Default `/m/<id>`. */
  hrefFor?: (item: Media) => string;
  /** Shown when the source has nothing. */
  emptyLabel?: string;
  /** Change it to drop what is loaded and start from the first page. */
  reloadKey?: unknown;
  /** Called after every page with everything loaded so far. */
  onItems?: (items: Media[]) => void;
  /** Select several: the screen owns the selection (useSelection over the ids `onItems` hands it). */
  selection?: Selection;
  className?: string;
}

const wrap: CSSProperties = { containerType: 'inline-size', display: 'flex', flexDirection: 'column', gap: 'var(--fx-dens-gap-md)', minInlineSize: 0 };
const grid: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(clamp(calc(var(--fx-row-h) * 3), 22cqi, calc(var(--fx-row-h) * 7)), 1fr))',
  gap: 'var(--fx-dens-gap-xs)',
  margin: 0,
  padding: 0,
  listStyle: 'none',
};
const tile: CSSProperties = {
  position: 'relative',
  display: 'block',
  aspectRatio: '1',
  overflow: 'hidden',
  borderRadius: 'var(--fx-radius-sm)',
  background: 'var(--fx-surface2)',
  color: 'var(--fx-muted)',
};
const image: CSSProperties = { display: 'block', inlineSize: '100%', blockSize: '100%', objectFit: 'cover' };
const placeholder: CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'center', inlineSize: '100%', blockSize: '100%' };
const badge: CSSProperties = {
  position: 'absolute',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 'var(--fx-dens-gap-2xs)',
  padding: 'var(--fx-dens-gap-2xs) var(--fx-dens-gap-xs)',
  borderRadius: 'var(--fx-radius-sm)',
  fontSize: 'var(--fx-type-scale-xs)',
  fontVariantNumeric: 'tabular-nums',
  color: 'var(--fx-text)',
  background: 'color-mix(in srgb, var(--fx-bg) calc(var(--fx-opacity-glass) * 100%), transparent)',
  backdropFilter: 'blur(var(--fx-blur))',
  pointerEvents: 'none',
};
const videoBadge: CSSProperties = { ...badge, insetInlineEnd: 'var(--fx-dens-gap-xs)', insetBlockEnd: 'var(--fx-dens-gap-xs)' };
const lockBadge: CSSProperties = { ...badge, insetInlineStart: 'var(--fx-dens-gap-xs)', insetBlockStart: 'var(--fx-dens-gap-xs)' };
const foot: CSSProperties = { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--fx-dens-gap-sm)' };
/** The end-of-list marker the observer watches; it only needs to exist in the layout. */
const sentinel: CSSProperties = { blockSize: 'var(--fx-border-w)', inlineSize: '100%' };

const defaultHref = (item: Media) => `/m/${encodeURIComponent(item.id)}`;

function Tile({ item, href, selection, index }: { item: Media; href: string; selection?: Selection; index: number }) {
  const [broken, setBroken] = useState(false);
  const video = item.kind === 'video';
  // A photo without a thumbnail shows the photo itself; a video without a poster shows a play mark.
  const src = item.thumbUrl ?? (video ? null : item.url);
  const what = video ? 'Video' : 'Photo';
  const label = item.caption ? `${what}: ${item.caption}` : what;
  return (
    <li {...(selection ? selection.pressProps(index) : {})}>
      {selection && <SelectTick sel={selection} index={index} id={item.id} label={label} />}
      <a href={href} style={tile} data-kind={item.kind} data-fx-ctx-target={CTX.media} data-fx-ctx-payload={item.id} title={item.caption || undefined} aria-label={label}>
        {src && !broken
          ? <img src={src} alt="" loading="lazy" decoding="async" draggable={false} style={image} onError={() => setBroken(true)} />
          : <span style={placeholder} aria-hidden="true"><Icon name={video ? 'play' : 'file'} size={24} /></span>}
        {item.private && (
          <span style={lockBadge} title="Private: only in private albums"><Icon name="lock" size={10} /></span>
        )}
        {video && (
          <span style={videoBadge}>
            <Icon name="play" size={10} />
            {item.duration ? formatDuration(item.duration) : 'Video'}
          </span>
        )}
      </a>
    </li>
  );
}

export function MediaGrid({ kind = 'all', load, hrefFor = defaultHref, emptyLabel = 'Nothing here yet.', reloadKey, onItems, selection, className }: MediaGridProps) {
  const [items, setItems] = useState<Media[]>([]);
  const [next, setNext] = useState('');
  const [phase, setPhase] = useState<'first' | 'idle' | 'more' | 'done'>('first');
  const [error, setError] = useState('');
  const end = useRef<HTMLDivElement | null>(null);
  const abort = useRef<AbortController | null>(null);
  // The newest callbacks without restarting the list when a parent re-renders with new function identities.
  const loadRef = useRef(load);
  loadRef.current = load;
  const onItemsRef = useRef(onItems);
  onItemsRef.current = onItems;

  const fetchPage = useCallback(async (cursor: string, have: Media[]) => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setPhase(cursor ? 'more' : 'first');
    setError('');
    try {
      const page = await (loadRef.current ? loadRef.current(cursor, ctl.signal) : listMedia({ kind, cursor, signal: ctl.signal }));
      if (ctl.signal.aborted) return;
      // a page boundary can repeat an item when the library changed between two requests
      const seen = new Set(have.map((i) => i.id));
      const all = [...have, ...page.items.filter((i) => !seen.has(i.id))];
      setItems(all);
      rememberMedia(all);
      setNext(page.next);
      setPhase(page.next ? 'idle' : 'done');
      onItemsRef.current?.(all);
    } catch (e) {
      if (ctl.signal.aborted || isAbort(e)) return;
      setError(mediaErrorMessage(e));
      setPhase('idle');
    }
  }, [kind]);

  // first page, and again whenever the source changes
  useEffect(() => {
    setItems([]);
    setNext('');
    void fetchPage('', []);
    return () => abort.current?.abort();
  }, [fetchPage, reloadKey]);

  // next page when the end of the list comes near the viewport; an error stops it until the person retries
  useEffect(() => {
    const el = end.current;
    if (!el || phase !== 'idle' || !next || error || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((en) => en.isIntersecting)) void fetchPage(next, items);
    }, { rootMargin: '100% 0%' });
    io.observe(el);
    return () => io.disconnect();
  }, [phase, next, error, items, fetchPage]);

  // a menu or voice changed something (moved, deleted, favorited): read the list again from the start
  useGalleryChanged((what) => { if (what === 'media') void fetchPage('', []); });

  const empty = phase === 'done' && !items.length && !error;
  const retry = () => void fetchPage(items.length ? next : '', items);

  return (
    <div className={className} style={wrap} data-kind={kind} aria-busy={phase === 'first' || phase === 'more'}>
      {selection && <style>{SELECTION_CSS}</style>}
      {items.length > 0 && (
        <ul style={grid} aria-multiselectable={selection?.active || undefined}>
          {items.map((it, i) => <Tile key={it.id} item={it} href={hrefFor(it)} selection={selection} index={i} />)}
        </ul>
      )}
      {empty && <div className="fx-empty">{emptyLabel}</div>}
      {phase === 'first' && !error && <div className="fx-empty" role="status" aria-live="polite">Loading…</div>}
      <div ref={end} style={sentinel} aria-hidden="true" />
      {(error || phase === 'more' || (phase === 'idle' && !!next)) && (
        <div style={foot}>
          {error && <Note tone="danger">{error}</Note>}
          {error
            ? <Button icon="refresh" onClick={retry}>Try again</Button>
            : <Button tone="ghost" busy={phase === 'more'} onClick={() => void fetchPage(next, items)}>{phase === 'more' ? 'Loading…' : 'Show more'}</Button>}
        </div>
      )}
    </div>
  );
}

export default MediaGrid;
