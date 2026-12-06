/**
 * Full-size photo viewer for one message's photos.
 *
 * Built on the framework dialog surface (fx-backdrop / fx-dialog, same as every dialog in the app), portalled to
 * <body> so a transformed or virtualised thread list cannot clip it; the theme tokens live on <html>, so it keeps the
 * app's look. Behaviour:
 *   - arrows (buttons and ←/→ keys) and a horizontal swipe step through the message's photos, wrapping at the ends;
 *   - pinch-zoom is the browser's own: no touch-action override, and a swipe is ignored while the page is zoomed or
 *     when more than one finger touched, so panning a zoomed photo never flips to the next one;
 *   - Escape, the close button, a tap outside the photo or the phone's back gesture closes it;
 *   - the page behind does not scroll while it is open, and the neighbouring photos are fetched ahead.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type TouchEvent } from 'react';
import { createPortal } from 'react-dom';
import { IconButton, Icon } from '../../axf/react';
import { stepIndex } from './format';

export interface LightboxPhoto {
  id: string;
  src: string;
  name: string;
}

export interface LightboxProps {
  photos: LightboxPhoto[];
  start: number;
  onClose: () => void;
}

/** A swipe is a mostly horizontal move of at least this many CSS pixels with one finger. */
const SWIPE_MIN = 48;

export default function Lightbox({ photos, start, onClose }: LightboxProps) {
  const count = photos.length;
  const [index, setIndex] = useState(() => stepIndex(start, 0, count));
  const panelRef = useRef<HTMLDivElement>(null);
  const touch = useRef<{ x: number; y: number; multi: boolean } | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const photo = photos[stepIndex(index, 0, count)];
  const go = useCallback((delta: number) => setIndex((i) => stepIndex(i, delta, count)), [count]);

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  // Keep the thread behind still while the viewer is open.
  useEffect(() => {
    const body = document.body;
    const before = body.style.overflow;
    body.style.overflow = 'hidden';
    return () => {
      body.style.overflow = before;
    };
  }, []);

  // The phone's back gesture closes the viewer instead of leaving the thread: one history entry while it is open.
  useEffect(() => {
    history.pushState({ ttLightbox: true }, '');
    let popped = false;
    const onPop = () => {
      popped = true;
      closeRef.current();
    };
    addEventListener('popstate', onPop);
    return () => {
      removeEventListener('popstate', onPop);
      if (!popped && (history.state as { ttLightbox?: boolean } | null)?.ttLightbox) history.back();
    };
  }, []);

  // Fetch the neighbours ahead so stepping through is instant.
  useEffect(() => {
    if (count < 2) return;
    for (const delta of [1, -1]) {
      const next = photos[stepIndex(index, delta, count)];
      if (next) new Image().src = next.src;
    }
  }, [index, count, photos]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
    } else if (e.key === 'ArrowRight' && count > 1) {
      e.preventDefault();
      go(1);
    } else if (e.key === 'ArrowLeft' && count > 1) {
      e.preventDefault();
      go(-1);
    } else if (e.key === 'Tab') {
      // Keep keyboard focus inside the viewer.
      const items = panelRef.current?.querySelectorAll<HTMLElement>('button, a[href]');
      if (!items || !items.length) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (e.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  const zoomed = () => (window.visualViewport?.scale ?? 1) > 1.01;

  const onTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    const t = e.touches[0];
    if (e.touches.length > 1) {
      if (touch.current) touch.current.multi = true;
      return;
    }
    touch.current = t ? { x: t.clientX, y: t.clientY, multi: false } : null;
  };

  const onTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    const from = touch.current;
    if (!from || e.touches.length > 0) return;
    touch.current = null;
    const t = e.changedTouches[0];
    if (!t || from.multi || count < 2 || zoomed()) return;
    const dx = t.clientX - from.x;
    const dy = t.clientY - from.y;
    if (Math.abs(dx) >= SWIPE_MIN && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
  };

  // A tap on the stage around the photo (not on the photo or a button) closes, like a tap on the backdrop.
  const onStageClick = (e: MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) onClose();
  };

  if (!photo) return null;
  const position = count > 1 ? `${stepIndex(index, 0, count) + 1} of ${count}` : '';

  return createPortal(
    <div className="fx-backdrop tt-lightbox-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="fx-dialog tt-lightbox"
        role="dialog"
        aria-modal="true"
        aria-label={count > 1 ? `Photo ${position}` : 'Photo'}
        tabIndex={-1}
        ref={panelRef}
        onKeyDown={onKeyDown}
      >
        <header className="fx-dialog__head">
          <Icon name="eye" size={18} />
          <h2 className="tt-lightbox__title">{photo.name}</h2>
          {position && <span className="tt-lightbox__count" aria-live="polite">{position}</span>}
          <a className="fx-iconbtn" href={photo.src} download={photo.name} aria-label={`Download ${photo.name}`} title="Download">
            <Icon name="download" size={16} />
          </a>
          <IconButton icon="x" label="Close photo" size={16} onClick={onClose} />
        </header>
        <div className="fx-dialog__body tt-lightbox__stage" onClick={onStageClick} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd} onTouchCancel={() => (touch.current = null)}>
          {count > 1 && <IconButton icon="chevron-left" label="Previous photo" size={20} className="tt-lightbox__prev" onClick={() => go(-1)} />}
          <img key={photo.id} className="tt-lightbox__img" src={photo.src} alt={photo.name} decoding="async" draggable={false} />
          {count > 1 && <IconButton icon="chevron-right" label="Next photo" size={20} className="tt-lightbox__next" onClick={() => go(1)} />}
        </div>
      </div>
    </div>,
    document.body,
  );
}
