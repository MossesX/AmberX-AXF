/**
 * Full-screen viewer for an album's photos and videos. A component on its own: it takes everything through props and
 * fetches nothing (the page that opens it hands over the album's items and gets the presses back).
 *
 *   <Viewer items={album} index={3} onClose={close} actions={[{ id: 'share', label: 'Share', icon: 'external' }]}
 *           onAction={(id, item) => …} onIndexChange={(i, item) => …} />
 *
 * What it guarantees, both ways up (Brett, Dec 29 2026):
 *   - the photo or video is always centred and as large as the screen allows: it fills the stage and is fitted with
 *     `object-fit: contain`, so a tall photo touches top and bottom, a wide one left and right, nothing is cropped
 *   - nothing ever overflows sideways: the title cuts off with an ellipsis, the buttons keep a fixed place at the end
 *     of the bar (and scroll inside their own group if a page hands over more than fit), the thumbnail row scrolls
 *     inside itself
 *   - upright, the bar sits above the photo and the thumbnails below it; sideways, both lie over the photo and hide
 *     by themselves after a few seconds; a tap on the photo brings them back (and a second tap hides them again)
 *   - turning the phone refits at once: the fit is pure CSS on the stage and the upright / sideways switch is read
 *     synchronously from the orientation media query
 *   - it covers the screen wherever a page puts it: it is drawn through a portal, outside the page's content box. In
 *     the real app shell the content box (`.fx-main__inner`) keeps the transform of its entry animation, which turns
 *     `position: fixed` into "fill the content box" (sideways it came out 1806 px tall and shifted up). The portal goes
 *     to the framework's portal root unless that root sits inside such a box, then to the document body.
 *
 * Next and previous: swipe on a phone, the arrow keys on a computer (Home / End for the first and last), the two
 * buttons in the bar, or a thumbnail. Escape closes. Videos play in the browser's own player inside the stage.
 *
 * Every state is drawn: loading (the thumbnail stands in, with the word Loading), the item could not be loaded (what
 * happened and Try again; offline says so and retries by itself when the connection is back), an empty album.
 *
 * Layout only: every colour, space, size and duration is a framework token; the controls are the framework's
 * (IconButton, fx-btn); the thumbnails are tap cards (`data-fx-row`). The bar buttons register their console-control
 * targets through IconButton, so Next, Previous, Close and every action can be pressed by voice too.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Icon, IconButton, Note, usePortalRoot } from '../axf/react';

export type ViewerKind = 'photo' | 'video';

/** One photo or video of the album, as the page hands it over. */
export interface ViewerItem {
  id: string;
  kind: ViewerKind;
  /** the full-size file */
  url: string;
  /** a small picture of it, shown in the thumbnail row and while the full-size file loads */
  thumbUrl?: string | null;
  /** its title or caption; may be long, it is cut with an ellipsis */
  title?: string;
}

/** A button the page adds to the bar (favourite, share, download, delete…). */
export interface ViewerAction {
  id: string;
  label: string;
  icon: string;
  /** a toggle that is on now (a favourite) */
  on?: boolean;
  disabled?: boolean;
}

export interface ViewerProps {
  items: readonly ViewerItem[];
  /** the item to open */
  index: number;
  onClose: () => void;
  /** the item on screen changed (swipe, keys, buttons, a thumbnail) */
  onIndexChange?: (index: number, item: ViewerItem) => void;
  actions?: readonly ViewerAction[];
  onAction?: (id: string, item: ViewerItem, index: number) => void;
  /** the album's name, for screen readers */
  label?: string;
  /** after the last item comes the first again (default on) */
  wrap?: boolean;
  /** sideways, the bar and thumbnails hide after this long (milliseconds; default 3000) */
  hideAfterMs?: number;
  /** auto: overlay sideways, stacked upright (default); always / never force one */
  overlay?: 'auto' | 'always' | 'never';
}

/* ---------------- layout (tokens only) ---------------- */

const root: CSSProperties = {
  // one under the menus (.fx-ctx, 80), so its right-click / More menu draws over it
  position: 'fixed', inset: 0, zIndex: 79, display: 'grid', overflow: 'hidden',
  background: 'var(--fx-bg)', color: 'var(--fx-text)', outline: 'none',
  overscrollBehavior: 'contain', userSelect: 'none', WebkitUserSelect: 'none',
};
const stacked: CSSProperties = { gridTemplateRows: 'auto minmax(0, 1fr) auto auto', gridTemplateColumns: 'minmax(0, 1fr)' };
const layered: CSSProperties = { gridTemplateRows: 'minmax(0, 1fr)', gridTemplateColumns: 'minmax(0, 1fr)' };
const inOne: CSSProperties = { gridRow: '1', gridColumn: '1' };

const glass = 'color-mix(in srgb, var(--fx-bg) calc(var(--fx-opacity-glass) * 100%), transparent)';
const edgeInline = (side: 'left' | 'right') => `max(var(--fx-dens-gap-lg), env(safe-area-inset-${side}))`;

const bar: CSSProperties = {
  display: 'grid', gridTemplateColumns: 'auto minmax(calc(var(--fx-row-h) * 2), 1fr) minmax(0, max-content)',
  alignItems: 'center', gap: 'var(--fx-dens-gap-md)', minInlineSize: 0, boxSizing: 'border-box', inlineSize: '100%',
  paddingBlock: 'var(--fx-dens-gap-md)', paddingLeft: edgeInline('left'), paddingRight: edgeInline('right'),
  background: 'var(--fx-bg)', zIndex: 2,
};
const titleBox: CSSProperties = { display: 'flex', alignItems: 'baseline', gap: 'var(--fx-dens-gap-md)', minInlineSize: 0, overflow: 'hidden' };
const titleText: CSSProperties = { flex: '0 1 auto', minInlineSize: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', margin: 0, fontSize: 'var(--fx-font-size)' };
const counter: CSSProperties = { flex: 'none', whiteSpace: 'nowrap' };
const buttons: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 'var(--fx-dens-gap-xs)', minInlineSize: 0,
  flexWrap: 'wrap', justifyContent: 'flex-end',
};
const actionsRow: CSSProperties = {
  gridRow: '3', display: 'flex', justifyContent: 'center', minInlineSize: 0, boxSizing: 'border-box', inlineSize: '100%',
  paddingTop: 'var(--fx-dens-gap-md)', paddingLeft: edgeInline('left'), paddingRight: edgeInline('right'), background: 'var(--fx-bg)', zIndex: 2,
};
const onMark: CSSProperties = { color: 'var(--fx-accent)' };
/** On a touch screen every bar button is at least a finger wide (44 px at the default 8 px space), like the framework's dialog heads. */
const TAP = 'max(var(--fx-size-icon-button-size), calc(var(--fx-space) * 5.5))';
const tapSize: CSSProperties = { minInlineSize: TAP, minBlockSize: TAP, flex: 'none' };

const stage: CSSProperties = { position: 'relative', minInlineSize: 0, minBlockSize: 0, overflow: 'hidden', touchAction: 'pinch-zoom', zIndex: 1 };
const media: CSSProperties = {
  position: 'absolute', inset: 0, display: 'block', inlineSize: '100%', blockSize: '100%', boxSizing: 'border-box',
  objectFit: 'contain', objectPosition: 'center', backgroundPosition: 'center', backgroundSize: 'contain', backgroundRepeat: 'no-repeat',
};
const centre: CSSProperties = {
  position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
  gap: 'var(--fx-dens-gap-lg)', padding: 'var(--fx-dens-gap-3xl)', textAlign: 'center', pointerEvents: 'none',
};
const centreBox: CSSProperties = { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--fx-dens-gap-lg)', maxInlineSize: '100%', pointerEvents: 'auto' };

const strip: CSSProperties = {
  position: 'relative', display: 'flex', gap: 'var(--fx-dens-gap-sm)', minInlineSize: 0, inlineSize: '100%', boxSizing: 'border-box',
  overflowX: 'auto', overflowY: 'hidden', overscrollBehaviorX: 'contain', scrollbarWidth: 'thin', alignSelf: 'end',
  paddingBlock: 'var(--fx-dens-gap-md)', paddingLeft: edgeInline('left'), paddingRight: edgeInline('right'),
  background: 'var(--fx-bg)', zIndex: 2,
};
const THUMB = 'calc(var(--fx-row-h) * 1.6)';
const thumb: CSSProperties = {
  position: 'relative', flex: '0 0 auto', inlineSize: THUMB, blockSize: THUMB, padding: 0, margin: 0, borderWidth: 0,
  borderRadius: 'var(--fx-radius-sm)', overflow: 'hidden', background: 'var(--fx-surface2)', color: 'var(--fx-text)', cursor: 'pointer',
  outlineOffset: 'calc(var(--fx-border-w) * -2)',
};
const thumbOn: CSSProperties = { outline: 'calc(var(--fx-border-w) * 2) solid var(--fx-accent)' };
const thumbImg: CSSProperties = { display: 'block', inlineSize: '100%', blockSize: '100%', objectFit: 'cover' };
const thumbWord: CSSProperties = { position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', padding: 'var(--fx-dens-gap-xs)', textOverflow: 'ellipsis' };
const thumbBadge: CSSProperties = {
  position: 'absolute', insetInlineEnd: 'var(--fx-dens-gap-xs)', insetBlockEnd: 'var(--fx-dens-gap-xs)', display: 'flex',
  padding: 'var(--fx-dens-gap-xs)', borderRadius: 'var(--fx-radius-sm)', background: glass, color: 'var(--fx-text)',
};
const srOnly: CSSProperties = { position: 'absolute', inlineSize: 1, blockSize: 1, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' };

/* ---------------- what the screen is doing ---------------- */

const LANDSCAPE = '(orientation: landscape)';
const REDUCE = '(prefers-reduced-motion: reduce)';
const COARSE = '(pointer: coarse)';

/** A media query read synchronously on every render and on every change (rotation is a change). */
function useMedia(query: string): boolean {
  const subscribe = useCallback((on: () => void) => {
    const mq = globalThis.matchMedia?.(query);
    mq?.addEventListener('change', on);
    globalThis.addEventListener?.('resize', on);
    globalThis.addEventListener?.('orientationchange', on);
    return () => {
      mq?.removeEventListener('change', on);
      globalThis.removeEventListener?.('resize', on);
      globalThis.removeEventListener?.('orientationchange', on);
    };
  }, [query]);
  return useSyncExternalStore(subscribe, () => !!globalThis.matchMedia?.(query).matches, () => false);
}

function useOnline(): boolean {
  const subscribe = useCallback((on: () => void) => {
    globalThis.addEventListener?.('online', on);
    globalThis.addEventListener?.('offline', on);
    return () => { globalThis.removeEventListener?.('online', on); globalThis.removeEventListener?.('offline', on); };
  }, []);
  return useSyncExternalStore(subscribe, () => globalThis.navigator?.onLine !== false, () => true);
}

/**
 * The viewer's bars answer one tap on a phone: Next, Previous and Close are how a person moves through an album, and
 * nothing in them destroys anything (a page's own destructive action confirms by itself).
 */
const ONE_TAP = 'viewer navigation must answer a single tap; nothing in the viewer bar destroys anything';
const FOCUSABLE = 'button:not([disabled]), [href], video[controls], [tabindex]:not([tabindex="-1"])';
const wordOf = (k: ViewerKind) => (k === 'video' ? 'Video' : 'Photo');
const clamp = (i: number, n: number) => (n <= 0 ? 0 : Math.min(n - 1, Math.max(0, Math.trunc(Number(i) || 0))));

/* ---------------- the viewer ---------------- */

/** The element to draw the viewer in: the portal root, unless an ancestor of it turns `position: fixed` local. */
function fullScreenHost(root: HTMLElement | null): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  for (let el = root; el && el !== document.body; el = el.parentElement) {
    const c = getComputedStyle(el);
    if (c.transform !== 'none' || c.filter !== 'none' || c.perspective !== 'none' || /paint|layout|strict|content/.test(c.contain) || c.containerType !== 'normal') return document.body;
  }
  return root ?? document.body;
}

export function Viewer({ items, index, onClose, onIndexChange, actions = [], onAction, label, wrap = true, hideAfterMs = 3000, overlay = 'auto' }: ViewerProps) {
  const portalRoot = usePortalRoot();
  const host = useMemo(() => fullScreenHost(portalRoot), [portalRoot]);
  const count = items.length;
  const [at, setAt] = useState(() => clamp(index, count));
  useEffect(() => { setAt(clamp(index, count)); }, [index, count]);
  const current = count ? items[clamp(at, count)] ?? null : null;

  const landscape = useMedia(LANDSCAPE);
  const reduce = useMedia(REDUCE);
  const coarse = useMedia(COARSE);
  const tap = coarse ? tapSize : undefined;
  const online = useOnline();
  const over = overlay === 'always' || (overlay === 'auto' && landscape);

  /* ---- moving through the album ---- */
  const go = useCallback((to: number) => {
    if (!count) return;
    const next = wrap ? ((to % count) + count) % count : clamp(to, count);
    if (next === at) return;
    setAt(next);
    const it = items[next];
    if (it) onIndexChange?.(next, it);
  }, [count, wrap, at, items, onIndexChange]);
  const step = useCallback((by: number) => go(at + by), [go, at]);
  const canPrev = count > 1 && (wrap || at > 0);
  const canNext = count > 1 && (wrap || at < count - 1);

  /* ---- loading and errors, per item ---- */
  const [loaded, setLoaded] = useState('');
  const [broken, setBroken] = useState('');
  const [attempt, setAttempt] = useState(0);
  const key = current ? `${current.id}#${attempt}` : '';
  const retry = useCallback(() => { setBroken(''); setLoaded(''); setAttempt((n) => n + 1); }, []);
  useEffect(() => { if (online && broken && broken === key) retry(); }, [online]); // eslint-disable-line react-hooks/exhaustive-deps

  // the neighbours' photos load in the background, so a swipe shows the next one at once
  useEffect(() => {
    if (count < 2) return;
    for (const by of [1, -1]) {
      const n = items[((at + by) % count + count) % count];
      if (n && n.kind === 'photo' && typeof Image !== 'undefined') { const img = new Image(); img.src = n.url; }
    }
  }, [at, count, items]);

  /* ---- the bar and thumbnails: sideways they lie over the photo and hide by themselves ---- */
  const [chrome, setChrome] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const holding = () => {
    const a = globalThis.document?.activeElement;
    return !!a && (!!barRef.current?.contains(a) || !!stripRef.current?.contains(a)) && a.matches?.(':focus-visible');
  };
  const arm = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!over) return;
    timer.current = setTimeout(() => { if (!holding()) setChrome(false); else arm(); }, Math.max(500, hideAfterMs));
  }, [over, hideAfterMs]);
  const reveal = useCallback(() => { setChrome(true); arm(); }, [arm]);
  // upright the bar and thumbnails always show; turning sideways shows them once, then they hide by themselves
  useEffect(() => { setChrome(true); arm(); return () => { if (timer.current) clearTimeout(timer.current); }; }, [over, arm]);
  const shown = !over || chrome;

  /* ---- focus: into the viewer on open, back where it was on close; Tab stays inside ---- */
  useEffect(() => {
    const before = globalThis.document?.activeElement as HTMLElement | null;
    const html = globalThis.document?.documentElement;
    const was = html?.style.overflow ?? '';
    if (html) html.style.overflow = 'hidden';
    rootRef.current?.focus({ preventScroll: true });
    return () => { if (html) html.style.overflow = was; before?.focus?.({ preventScroll: true }); };
  }, []);

  /* ---- keys ---- */
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement;
    const inVideo = t.tagName === 'VIDEO';
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
    if (e.key === 'Tab') {
      reveal();
      const list = Array.from(rootRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter((el) => el.offsetParent !== null || el.tagName === 'VIDEO');
      const first = list[0];
      const last = list[list.length - 1];
      if (first && last) {
        if (e.shiftKey && (t === first || t === rootRef.current)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && t === last) { e.preventDefault(); first.focus(); }
      }
      return;
    }
    if (inVideo) return; // the player's own keys: seek, volume, play
    if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
    else if (e.key === 'Home') { e.preventDefault(); go(0); }
    else if (e.key === 'End') { e.preventDefault(); go(count - 1); }
  };

  /* ---- swipe and tap on the stage ---- */
  const drag = useRef<{ id: number; x: number; y: number; w: number; many: boolean } | null>(null);
  const mediaRef = useRef<HTMLElement | null>(null);
  const follow = (dx: number) => { const m = mediaRef.current; if (m) m.style.transform = dx ? `translateX(${dx}px)` : ''; };
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current) { drag.current.many = true; follow(0); return; } // a second finger: a pinch, never a swipe
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, w: e.currentTarget.clientWidth || 1, many: false };
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && !drag.current && over) { if (!chrome) reveal(); else arm(); return; }
    const d = drag.current;
    if (!d || d.id !== e.pointerId || d.many || e.pointerType === 'mouse' || reduce) return;
    const dx = e.clientX - d.x;
    if (Math.abs(dx) > Math.abs(e.clientY - d.y)) follow(dx);
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    follow(0);
    if (d.many) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (Math.abs(dx) > d.w * 0.12 && Math.abs(dx) > Math.abs(dy) * 1.5) { step(dx < 0 ? 1 : -1); return; }
    const still = Math.max(Math.abs(dx), Math.abs(dy)) < d.w * 0.03;
    if (still && over && !(e.target as HTMLElement).closest?.('button')) { if (chrome) { setChrome(false); } else reveal(); }
  };
  const cancel = () => { drag.current = null; follow(0); };

  /* ---- the current thumbnail stays in view, inside the row (the page never scrolls) ---- */
  useLayoutEffect(() => {
    const row = stripRef.current;
    const t = row?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!row || !t) return;
    const left = t.offsetLeft - (row.clientWidth - t.offsetWidth) / 2;
    row.scrollTo({ left: Math.max(0, left), behavior: reduce ? 'auto' : 'smooth' });
  }, [at, over, shown, reduce]);

  const fade = useMemo<CSSProperties>(() => {
    if (!over) return {};
    const t = reduce ? 'none' : shown ? 'opacity var(--fx-motion) ease, visibility 0s' : 'opacity var(--fx-motion) ease, visibility 0s linear var(--fx-motion)';
    return { ...inOne, background: glass, transition: t, opacity: shown ? 1 : 0, visibility: shown ? 'visible' : 'hidden' };
  }, [over, shown, reduce]);

  const what = current ? wordOf(current.kind) : '';
  // an item with no caption is named by its album (the counter already says which one it is), else by its kind
  const title = current?.title?.trim() || label || what || 'Album';
  const isBroken = !!current && broken === key;
  const isLoading = !!current && !isBroken && loaded !== key;
  const mediaStyle: CSSProperties = { ...media, ...(current?.thumbUrl && isLoading ? { backgroundImage: `url("${encodeURI(current.thumbUrl)}")` } : {}), transition: reduce ? 'none' : 'transform var(--fx-motion) ease' };

  // the buttons: sideways at the end of the top bar; upright a row of their own under the photo, where they wrap
  // onto a second line rather than ever leave the screen
  const buttonRow = (
    <div style={buttons} data-xg-part="buttons">
      <IconButton icon="chevron-left" label="Previous" size={18} style={tap} disabled={!canPrev} onClick={() => step(-1)} />
      <IconButton icon="chevron-right" label="Next" size={18} style={tap} disabled={!canNext} onClick={() => step(1)} />
      {current && actions.map((a) => (
        <IconButton key={a.id} icon={a.icon} label={a.label} size={18} disabled={a.disabled} aria-pressed={a.on === undefined ? undefined : a.on}
          style={{ ...tap, ...(a.on ? onMark : {}) }} onClick={() => onAction?.(a.id, current, at)} />
      ))}
    </div>
  );

  const view = (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={label && label !== title ? `${label}: ${title}` : title}
      tabIndex={-1}
      style={{ ...root, ...(over ? layered : stacked) }}
      onKeyDown={onKey}
      data-xg-viewer=""
      data-xg-layout={over ? 'overlay' : 'stacked'}
      data-xg-chrome={shown ? 'shown' : 'hidden'}
    >
      <div ref={barRef} role="toolbar" aria-label="Viewer" data-axf-toolbar="xgallery.viewer" data-axf-tap-confirm="off" data-axf-tap-confirm-reason={ONE_TAP} data-xg-part="bar" style={{ ...bar, ...(over ? { alignSelf: 'start' } : { gridRow: '1', gridTemplateColumns: 'auto minmax(0, 1fr)' }), ...fade }} onPointerDown={arm} onFocus={reveal}>
        <IconButton icon="x" label="Close" size={18} style={tap} onClick={onClose} />
        <div style={titleBox}>
          <h2 style={titleText} title={title} data-xg-part="title">{title}</h2>
          {count > 0 && <span className="fx-muted" style={counter} aria-live="polite" data-xg-part="counter">{at + 1} of {count}</span>}
        </div>
        {over && buttonRow}
      </div>

      <div
        style={{ ...stage, ...(over ? inOne : { gridRow: '2' }) }}
        data-xg-part="stage"
        aria-busy={isLoading}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={cancel}
      >
        {!current && (
          <div style={centre}>
            <div style={centreBox}>
              <Icon name="grid" size={32} />
              <p style={{ margin: 0 }}>There is nothing to show in this album yet.</p>
              <button type="button" className="fx-btn fx-btn--primary" onClick={onClose}>Back to the album</button>
            </div>
          </div>
        )}
        {current && !isBroken && (current.kind === 'video'
          ? <video
              key={key}
              ref={(v) => { mediaRef.current = v; }}
              src={current.url}
              poster={current.thumbUrl ?? undefined}
              controls
              playsInline
              preload="metadata"
              aria-label={title}
              style={mediaStyle}
              data-xg-part="media"
              data-kind="video"
              onLoadedMetadata={() => setLoaded(key)}
              onPlay={() => { if (over) setChrome(false); }}
              onError={() => setBroken(key)}
            />
          : <img
              key={key}
              ref={(i) => { mediaRef.current = i; }}
              src={current.url}
              alt={title}
              draggable={false}
              style={mediaStyle}
              data-xg-part="media"
              data-kind="photo"
              onLoad={() => setLoaded(key)}
              onError={() => setBroken(key)}
            />)}
        {isLoading && (
          <div style={centre}>
            <span className="fx-chip" role="status">Loading {what.toLowerCase()}…</span>
          </div>
        )}
        {isBroken && (
          <div style={centre}>
            <div style={centreBox}>
              <Note tone="warning">
                {online
                  ? `This ${what.toLowerCase()} could not be loaded. Nothing was changed. Try again, or swipe to the next one.`
                  : `You are offline, so this ${what.toLowerCase()} could not be loaded. It loads by itself when the connection is back.`}
              </Note>
              <button type="button" className="fx-btn fx-btn--neutral" onClick={retry}>Try again</button>
            </div>
          </div>
        )}
      </div>

      {!over && (
        <div role="toolbar" aria-label="Viewer actions" data-axf-toolbar="xgallery.viewer.actions" data-axf-tap-confirm="off" data-axf-tap-confirm-reason={ONE_TAP} data-xg-part="actions" style={actionsRow}>
          {buttonRow}
        </div>
      )}

      {count > 1 && (
        <div ref={stripRef} role="toolbar" aria-label="Thumbnails" data-axf-toolbar="xgallery.viewer.thumbnails" data-axf-tap-confirm="off" data-axf-tap-confirm-reason="a thumbnail only opens that item; nothing to confirm"
          data-xg-part="strip" style={{ ...strip, ...(over ? {} : { gridRow: '4' }), ...fade }} onPointerDown={arm} onScroll={arm} onFocus={reveal}>
          {items.map((it, i) => (
            <button
              key={it.id}
              type="button"
              data-fx-row=""
              style={{ ...thumb, ...(i === at ? thumbOn : {}) }}
              aria-current={i === at ? 'true' : undefined}
              aria-label={`${wordOf(it.kind)} ${i + 1} of ${count}${it.title ? `: ${it.title}` : ''}`}
              title={it.title || undefined}
              onClick={() => go(i)}
            >
              {it.thumbUrl
                ? <img src={it.thumbUrl} alt="" loading="lazy" draggable={false} style={thumbImg} />
                : <span className="fx-muted" style={thumbWord}>{wordOf(it.kind)}</span>}
              {it.kind === 'video' && <span style={thumbBadge} aria-hidden="true"><Icon name="play" size={12} /></span>}
            </button>
          ))}
        </div>
      )}
      <span style={srOnly} aria-live="polite">{over && !shown ? 'Tap the photo to show the controls.' : ''}</span>
    </div>
  );
  return host ? createPortal(view, host) : view;
}

export default Viewer;
