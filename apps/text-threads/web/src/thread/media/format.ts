/**
 * Pure helpers for the inline media of a message: how an attachment is shown and where its file is fetched from.
 *
 * Every file URL is `<base>/media/<id>`. The chat page passes base = /api/threads/<id> for the admin view and
 * /api/share/<token> for a shared page, so a shared page only ever reaches media through its share token.
 */

export interface Attachment {
  id: string | number;
  contentType: string;
  filename: string;
  size: number;
}

export type MediaKind = 'image' | 'video' | 'audio' | 'file';

/** How an attachment is shown, from its content type ("image/jpeg; name=x" and upper case are fine). */
export function mediaKind(contentType: string | null | undefined): MediaKind {
  const type = (contentType ?? '').split(';')[0]!.trim().toLowerCase();
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  return 'file';
}

/** The URL of one attachment's file under the page's API base (a trailing slash on the base is dropped). */
export function mediaUrl(base: string, id: string | number): string {
  return `${base.replace(/\/+$/, '')}/media/${encodeURIComponent(String(id))}`;
}

/** A readable file size: 512 B, 14 KB, 3.4 MB, 1.2 GB. Unknown or negative sizes give an empty string. */
export function formatSize(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const shown = value < 10 ? value.toFixed(1).replace(/\.0$/, '') : String(Math.round(value));
  return `${shown} ${units[unit]}`;
}

/** The name shown for an attachment: its filename, or a plain fallback from its kind when the backup had none. */
export function displayName(a: Pick<Attachment, 'filename' | 'contentType'>): string {
  const name = (a.filename ?? '').trim();
  if (name) return name;
  const kind = mediaKind(a.contentType);
  return kind === 'image' ? 'Photo' : kind === 'video' ? 'Video' : kind === 'audio' ? 'Audio' : 'Attachment';
}

/** Grid columns for a message's photos: one photo full width, two or four as a 2×n grid, otherwise three across. */
export function gridColumns(count: number): number {
  if (count <= 1) return 1;
  if (count === 2 || count === 4) return 2;
  return 3;
}

/** The index after a step of `delta` through `count` photos, wrapping at both ends. */
export function stepIndex(index: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  return (((index + delta) % count) + count) % count;
}
