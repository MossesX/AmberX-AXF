/**
 * Text Threads console API: the plugin's server routes under /api/plugins/text-threads/ (threads, shares, imports).
 * Pure data and fetch helpers, no React, so the formatting is testable on its own.
 */
import { pluginFetch } from '@console/plugins';

/** Folder name under plugins/: the server routes live at /api/plugins/<FOLDER>/. */
export const FOLDER = 'text-threads';
/** The public site; a thread opens at <SITE>/threads/<id>. */
export const SITE = 'https://johnny.amberxai.com';

export interface ThreadShare { id: string | number; expiresAt: string | number | null; hasPasscode: boolean }
export interface Thread {
  id: string | number;
  name: string;
  numbers: string[];
  isGroup: boolean;
  messageCount: number;
  firstAt: number | string | null;
  lastAt: number | string | null;
  mediaBytes: number;
  share: ThreadShare | null;
}
export type ShareState = 'live' | 'expired' | 'revoked';
export interface Share {
  id: string | number;
  threadId: string | number;
  threadName: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string | null;
  hasPasscode: boolean;
  state: ShareState;
}
export interface CreatedShare { id: string | number; threadId: string | number; token: string; url: string; expiresAt: string | null; hasPasscode: boolean }
export interface ImportRow {
  id: string | number;
  filename: string;
  sizeBytes: number | null;
  status: string;
  claimedCount: number | null;
  smsCount: number | null;
  mmsCount: number | null;
  attachmentCount: number | null;
  newMessages: number | null;
  error: string | null;
  createdAt: string | null;
  finishedAt: string | null;
}

/** Settings → Plugins → Text Threads: where the service is and which environment variable holds its token (never the token). */
export interface Settings { serviceUrl: string; tokenEnv: string; tokenSet: boolean; defaults?: { serviceUrl: string; tokenEnv: string } }

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await pluginFetch(FOLDER, path, {
      ...init,
      headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers as Record<string, string> | undefined) },
    });
  } catch {
    throw new Error('The Text Threads server could not be reached.');
  }
  if (!res.ok) {
    let detail = '';
    try { const b = (await res.json()) as { detail?: unknown; error?: unknown }; detail = typeof b.detail === 'string' ? b.detail : typeof b.error === 'string' ? b.error : ''; } catch { /* not JSON */ }
    throw new Error(detail || `The server answered ${res.status}.`);
  }
  return (res.status === 204 ? null : res.json()) as Promise<T>;
}

const list = <T,>(v: unknown, key: string): T[] => (Array.isArray(v) ? v : Array.isArray((v as Record<string, unknown> | null)?.[key]) ? (v as Record<string, T[]>)[key]! : []) as T[];

export const api = {
  threads: async () => list<Thread>(await call<unknown>('threads'), 'threads'),
  shares: async () => list<Share>(await call<unknown>('shares'), 'shares'),
  imports: async () => list<ImportRow>(await call<unknown>('imports'), 'imports'),
  rename: (id: Thread['id'], name: string) => call<Thread>(`threads/${encodeURIComponent(String(id))}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  /** The server refuses a delete without confirm=true: the button's confirm question is that confirmation. */
  remove: (id: Thread['id']) => call<unknown>(`threads/${encodeURIComponent(String(id))}?confirm=true`, { method: 'DELETE' }),
  share: (id: Thread['id'], body: { expiresAt?: string; passcode?: string }) => call<CreatedShare>(`threads/${encodeURIComponent(String(id))}/shares`, { method: 'POST', body: JSON.stringify(body) }),
  settings: () => call<Settings>('settings'),
  saveSettings: (body: { serviceUrl: string; tokenEnv: string }) => call<Settings>('settings', { method: 'PUT', body: JSON.stringify(body) }),
  revoke: (shareId: Share['id']) => call<unknown>(`shares/${encodeURIComponent(String(shareId))}`, { method: 'DELETE' }),
};

/* ---------------- formatting (Eastern time, like the thread pages) ---------------- */

const toMs = (v: number | string | null | undefined): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : /^\d+$/.test(v) ? Number(v) : Date.parse(v);
  return Number.isFinite(n) ? n : null;
};
const ET = 'America/New_York';
export function day(v: number | string | null | undefined): string {
  const ms = toMs(v);
  return ms === null ? '—' : new Date(ms).toLocaleDateString('en-US', { timeZone: ET, year: 'numeric', month: 'short', day: 'numeric' });
}
export function dayTime(v: number | string | null | undefined): string {
  const ms = toMs(v);
  return ms === null ? '' : new Date(ms).toLocaleString('en-US', { timeZone: ET, year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
export const sortTime = (v: number | string | null | undefined): number => toMs(v) ?? 0;
export function bytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${i === 0 ? v : v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}
export const count = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : n.toLocaleString('en-US'));

export const threadTitle = (t: Thread): string => t.name || t.numbers.join(', ') || `Thread ${t.id}`;
export const threadUrl = (id: Thread['id'], site: string = SITE): string => `${(site || SITE).replace(/\/+$/, '')}/threads/${encodeURIComponent(String(id))}`;

/** A thread's share state as the grid shows it (the threads list carries only the live share, if any). */
export function threadShareState(t: Thread, now = Date.now()): 'none' | ShareState {
  if (!t.share) return 'none';
  const until = toMs(t.share.expiresAt);
  return until !== null && until <= now ? 'expired' : 'live';
}

/** An import's counted total (SMS + MMS/RCS) next to what the backup file claims; `missing` > 0 means messages were lost. */
export function importTotals(r: ImportRow): { counted: number | null; claimed: number | null; missing: number | null } {
  const counted = r.smsCount === null && r.mmsCount === null ? null : (r.smsCount ?? 0) + (r.mmsCount ?? 0);
  const claimed = r.claimedCount;
  return { counted, claimed, missing: counted !== null && claimed !== null ? claimed - counted : null };
}

/** `yyyy-mm-dd` from a date field → the end of that day in Eastern, as ISO (the API takes ISO-8601). */
export function expiryIso(dateField: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateField)) return undefined;
  // 23:59:59 Eastern: try the EST and EDT offsets and keep the one that is that wall-clock time in New York.
  for (const off of ['-05:00', '-04:00']) {
    const d = new Date(`${dateField}T23:59:59${off}`);
    const wall = d.toLocaleString('en-CA', { timeZone: ET, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    if (wall.startsWith(dateField) && /23:59/.test(wall)) return d.toISOString();
  }
  return new Date(`${dateField}T23:59:59-05:00`).toISOString();
}
