/** The admin thread API the list uses. Same origin; the sign-in wall's cookie rides along. */
import type { Thread } from './model';

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error('The server could not be reached. Check the connection and try again.');
  }
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON: an error page or the sign-in wall */ }
  if (!res.ok) {
    const detail = (data as { detail?: unknown } | null)?.detail;
    if (res.status === 401) throw new Error('You are signed out. Sign in again.');
    if (res.status === 403) throw new Error('Only an admin can do this.');
    throw new Error(typeof detail === 'string' && detail ? detail : `The server answered ${res.status}.`);
  }
  return data as T;
}

export async function listThreads(): Promise<Thread[]> {
  const data = await call<unknown>('GET', '/api/threads');
  if (!Array.isArray(data)) throw new Error('The server sent no thread list. You may be signed out: reload the page.');
  return data as Thread[];
}

/** An empty name clears the custom name (the thread goes back to its contact names or numbers). */
export const renameThread = (id: string | number, name: string): Promise<Thread> =>
  call<Thread>('PATCH', `/api/threads/${encodeURIComponent(String(id))}`, { name });

export const deleteThread = (id: string | number): Promise<{ ok: boolean }> =>
  call<{ ok: boolean }>('DELETE', `/api/threads/${encodeURIComponent(String(id))}`);
