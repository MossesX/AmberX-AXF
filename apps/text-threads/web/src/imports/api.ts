/** The imports API (admin only): what each uploaded backup brought in. */
import type { ImportStatus } from './format';

/** One row of GET /api/imports. Counts are null until the importer has written them. */
export interface ImportRow {
  id: number;
  filename: string;
  sizeBytes: number | null;
  status: ImportStatus;
  /** The count the backup file states about itself (its `count` attribute); null when it has none. */
  claimedCount: number | null;
  smsCount: number | null;
  mmsCount: number | null;
  attachmentCount: number | null;
  newMessages: number | null;
  error: string | null;
  createdAt: string | null;
  finishedAt: string | null;
}

/** What one import brought into one thread. */
export interface ImportThreadRow {
  threadId: number;
  name: string;
  numbers: string[];
  isGroup: boolean;
  sms: number;
  mms: number;
  attachments: number;
  newMessages: number;
}

export interface ImportTotals {
  threads: number;
  sms: number;
  mms: number;
  messages: number;
  attachments: number;
  newMessages: number;
  claimed: number | null;
  missing: number | null;
}

/** GET /api/imports/{id}: the import row plus its report. */
export interface ImportReportData extends ImportRow {
  threads: ImportThreadRow[];
  totals: ImportTotals;
  missing: number | null;
}

/** A failed API call; `status` is the HTTP status, 0 when the server could not be reached. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'same-origin', headers: { Accept: 'application/json' }, signal });
  } catch (err) {
    if ((err as { name?: string } | null)?.name === 'AbortError') throw err;
    throw new ApiError('The server could not be reached.', 0);
  }
  if (!res.ok) {
    let detail = '';
    try {
      const body: unknown = await res.json();
      const d = (body as { detail?: unknown } | null)?.detail;
      if (typeof d === 'string') detail = d;
    } catch { /* not JSON: the status line is the message */ }
    throw new ApiError(detail || `The server answered ${res.status}.`, res.status);
  }
  return res.json() as Promise<T>;
}

export function listImports(signal?: AbortSignal): Promise<ImportRow[]> {
  return getJson<ImportRow[]>('/api/imports', signal);
}

export function getImport(id: string | number, signal?: AbortSignal): Promise<ImportReportData> {
  return getJson<ImportReportData>(`/api/imports/${encodeURIComponent(String(id))}`, signal);
}
