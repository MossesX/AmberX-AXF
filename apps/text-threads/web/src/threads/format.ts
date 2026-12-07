/** Formatters of the threads list: Eastern dates, sizes, counts, phone numbers. Pure, no React. */

export const EASTERN = 'America/New_York';
export const NONE = '—';

const dateFmt = new Intl.DateTimeFormat('en-US', { timeZone: EASTERN, month: 'short', day: 'numeric', year: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat('en-US', { timeZone: EASTERN, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const countFmt = new Intl.NumberFormat('en-US');

const valid = (ms: number | null | undefined): ms is number => typeof ms === 'number' && Number.isFinite(ms) && ms > 0;

/** A UTC ms timestamp as an Eastern date: "Mar 4, 2024". */
export function easternDate(ms: number | null | undefined): string {
  return valid(ms) ? dateFmt.format(ms) : NONE;
}

/** A UTC ms timestamp as an Eastern date and time: "Mar 4, 2024, 9:05 PM EST". */
export function easternDateTime(ms: number | null | undefined): string {
  return valid(ms) ? dateTimeFmt.format(ms) : NONE;
}

/** A share's expiry (an ISO string or UTC ms) as UTC ms; null when it has none or cannot be read. */
export function expiryMs(v: string | number | null | undefined): number | null {
  if (v == null || v === '') return null;
  const ms = typeof v === 'number' ? v : /^\d+$/.test(v) ? Number(v) : Date.parse(v);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** Bytes in the largest unit that keeps the number under 1024: "0 B", "812 KB", "4.2 MB", "1.31 GB". */
export function bytes(n: number | null | undefined): string {
  let v = typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
  let u = 0;
  while (v >= 1024 && u < UNITS.length - 1) { v /= 1024; u += 1; }
  const digits = u === 0 || v >= 100 ? 0 : v >= 10 ? 1 : 2;
  return `${v.toFixed(digits)} ${UNITS[u]}`;
}

export function count(n: number | null | undefined): string {
  return countFmt.format(typeof n === 'number' && Number.isFinite(n) ? n : 0);
}

/** A North American number reads "(555) 123-4567"; anything else (short codes, other countries, email) stays as sent. */
export function phone(raw: string): string {
  const s = (raw ?? '').trim();
  if (!/^\+?[\d\s().-]+$/.test(s)) return s;
  const d = s.replace(/\D/g, '');
  const ten = d.length === 11 && d.startsWith('1') ? d.slice(1) : d.length === 10 && !s.startsWith('+') ? d : '';
  return ten.length === 10 ? `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}` : s;
}

export function phones(numbers: readonly string[]): string {
  return numbers.map(phone).join(', ');
}
