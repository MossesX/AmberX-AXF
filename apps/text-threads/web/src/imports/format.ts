/**
 * Formatters shared by the imports list and the import report. Pure functions: no React, no DOM.
 * Times are shown in Eastern time, as everywhere else in Text Threads.
 */

export type ImportStatus = 'uploaded' | 'importing' | 'done' | 'failed';
export type Tone = 'accent' | 'success' | 'warning' | 'danger';

export const EASTERN = 'America/New_York';

const countFormat = new Intl.NumberFormat('en-US');
const dateTimeFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: EASTERN, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
});

/** A whole number with thousands separators; a dash when the value is unknown. */
export function formatCount(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? countFormat.format(value) : '–';
}

const SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** A file size in the largest unit that keeps it at 1 or more: `412.6 MB`, `1.94 GB`. */
export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '–';
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) { value /= 1024; unit += 1; }
  const digits = unit === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${SIZE_UNITS[unit]}`;
}

/** Milliseconds since the epoch for an API timestamp (ISO text); NaN when it is missing or unreadable. */
export function timeOf(iso: string | null | undefined): number {
  return iso ? Date.parse(iso) : Number.NaN;
}

/** `Dec 6, 2026, 3:41 PM` in Eastern time; a dash when there is no time. */
export function formatEastern(iso: string | null | undefined): string {
  const t = timeOf(iso);
  return Number.isNaN(t) ? '–' : dateTimeFormat.format(t);
}

/** How long an import took: `42s`, `3m 05s`, `1h 12m`. Empty when either end is missing. */
export function formatDuration(startIso: string | null | undefined, endIso: string | null | undefined): string {
  const ms = timeOf(endIso) - timeOf(startIso);
  if (Number.isNaN(ms) || ms < 0) return '';
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m ${String(total % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

const STATUS_LABELS: Record<ImportStatus, string> = {
  uploaded: 'Waiting',
  importing: 'Importing',
  done: 'Done',
  failed: 'Failed',
};

export function statusLabel(status: string): string {
  return STATUS_LABELS[status as ImportStatus] ?? status;
}

/** Chip tone for a status; undefined is the neutral chip. */
export function statusTone(status: string): Tone | undefined {
  if (status === 'done') return 'success';
  if (status === 'failed') return 'danger';
  if (status === 'importing') return 'accent';
  return undefined;
}

/** True while the server may still change the import, so the page keeps asking. */
export function isRunning(status: string): boolean {
  return status === 'importing' || status === 'uploaded';
}

/**
 * Messages the backup file claims but the import did not read: claimed minus (SMS + MMS/RCS).
 * Null when the file carried no count, so there is nothing to compare against.
 */
export function missingOf(claimed: number | null | undefined, sms: number | null | undefined, mms: number | null | undefined): number | null {
  if (typeof claimed !== 'number') return null;
  return claimed - ((sms ?? 0) + (mms ?? 0));
}

/** `1 message` / `2 messages`. */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${formatCount(count)} ${count === 1 ? one : many}`;
}

/** Sort state of a grid: click a column for ascending, again for descending, a third time for the original order. */
export type SortState = { col: string; dir: 1 | -1 } | null;

export function nextSort(current: SortState, col: string | null): SortState {
  if (!col) return null;
  if (current?.col !== col) return { col, dir: 1 };
  return current.dir === 1 ? { col, dir: -1 } : null;
}
