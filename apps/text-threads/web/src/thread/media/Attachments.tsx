/**
 * Inline media of one message: photos, videos, audio and download chips.
 *
 * The chat page loads this file by glob and renders it under a bubble with the message's attachments. Every file is
 * fetched from `<base>/media/<id>` (see format.ts), so the shared page reaches media only through its share token.
 *
 * - Photos load lazily inside a reserved box (fixed aspect ratio), so the thread does not jump as they arrive while
 *   scrolling; several photos form a grid. Tapping one opens the lightbox on that message's photos.
 * - Videos and audio use the browser's own player with preload="none": nothing is downloaded until play.
 * - Anything else (vCard, PDF, a photo the browser cannot show such as HEIC) is a download chip with its name and size.
 */
import { lazy, Suspense, useCallback, useRef, useState } from 'react';
import { Icon } from '../../axf/react';
import { displayName, formatSize, gridColumns, mediaKind, mediaUrl, type Attachment } from './format';
import './media.css';

// The lightbox is only needed after a tap: keep it out of the thread page's first load.
const Lightbox = lazy(() => import('./Lightbox'));

export type { Attachment } from './format';

export interface AttachmentsProps {
  /** API base of the page: /api/threads/<id> (admin) or /api/share/<token> (shared page). */
  base: string;
  attachments: Attachment[];
}

export default function Attachments({ base, attachments }: AttachmentsProps) {
  // Photos the browser failed to decode are shown as download chips instead.
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  const [open, setOpen] = useState<number | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  const markBroken = useCallback((id: string) => {
    setBroken((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
  }, []);

  const list = Array.isArray(attachments) ? attachments : [];
  if (!list.length) return null;

  const images: Attachment[] = [];
  const videos: Attachment[] = [];
  const audios: Attachment[] = [];
  const files: Attachment[] = [];
  for (const a of list) {
    const kind = mediaKind(a.contentType);
    if (kind === 'image' && !broken.has(String(a.id))) images.push(a);
    else if (kind === 'video') videos.push(a);
    else if (kind === 'audio') audios.push(a);
    else files.push(a);
  }

  const photos = images.map((a) => ({ id: String(a.id), src: mediaUrl(base, a.id), name: displayName(a) }));
  const cols = gridColumns(images.length);

  const close = () => {
    setOpen(null);
    // Give focus back to the photo that opened the lightbox, so keyboard users keep their place in the thread.
    opener.current?.focus();
  };

  return (
    <div className="tt-media">
      {images.length > 0 && (
        <div className={`tt-media__photos tt-media__photos--c${cols}`} role="list" aria-label={images.length > 1 ? `${images.length} photos` : 'Photo'}>
          {photos.map((p, i) => (
            <button
              key={p.id}
              type="button"
              className="tt-media__photo"
              data-fx-row
              role="listitem"
              aria-label={`Open ${p.name} full size`}
              onClick={(e) => {
                opener.current = e.currentTarget;
                setOpen(i);
              }}
            >
              <img src={p.src} alt={p.name} loading="lazy" decoding="async" draggable={false} onError={() => markBroken(p.id)} />
            </button>
          ))}
        </div>
      )}

      {videos.map((a) => (
        <div key={String(a.id)} className="tt-media__video">
          <video controls preload="none" playsInline src={mediaUrl(base, a.id)} aria-label={displayName(a)}>
            <a href={mediaUrl(base, a.id)} download={displayName(a)}>{displayName(a)}</a>
          </video>
        </div>
      ))}

      {audios.map((a) => (
        <audio key={String(a.id)} className="tt-media__audio" controls preload="none" src={mediaUrl(base, a.id)} aria-label={displayName(a)}>
          <a href={mediaUrl(base, a.id)} download={displayName(a)}>{displayName(a)}</a>
        </audio>
      ))}

      {files.map((a) => {
        const size = formatSize(a.size);
        return (
          <a
            key={String(a.id)}
            className="fx-btn tt-media__file"
            href={mediaUrl(base, a.id)}
            download={displayName(a)}
            aria-label={`Download ${displayName(a)}${size ? `, ${size}` : ''}`}
          >
            <Icon name="file" size={16} />
            <span className="tt-media__file-name">{displayName(a)}</span>
            {size && <span className="tt-media__file-size">{size}</span>}
            <Icon name="download" size={14} />
          </a>
        );
      })}

      {open !== null && photos.length > 0 && (
        <Suspense fallback={null}>
          <Lightbox photos={photos} start={Math.min(open, photos.length - 1)} onClose={close} />
        </Suspense>
      )}
    </div>
  );
}
