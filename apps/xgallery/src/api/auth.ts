/**
 * Owner session client (xgallery@1: /api/auth/login | logout | me).
 *
 * One owner state for the whole app: every `useOwner()` reads the same store, so a login or logout anywhere updates
 * every screen at once. The session itself is an HttpOnly cookie the server sets; nothing is kept in the browser here.
 */
import { useSyncExternalStore } from 'react';

export interface OwnerState {
  /** true when this browser holds the owner session */
  owner: boolean;
  /** true until the first answer from /api/auth/me */
  loading: boolean;
}

export interface AuthResult {
  ok: boolean;
  status: number;
  /** server error code: bad_password | rate_limited | owner_not_configured | network */
  code?: string;
  message?: string;
  /** seconds to wait, on rate_limited */
  retryAfter?: number;
}

let state: OwnerState = { owner: false, loading: true };
let started = false;
const listeners = new Set<() => void>();

/** Dispatched on `window` when the session changes, so the shell asks the server again (owner-only screens, nav). */
const SESSION_EVENT = 'xgallery:session';

function set(next: OwnerState): void {
  if (next.owner === state.owner && next.loading === state.loading) return;
  const changed = next.owner !== state.owner;
  state = next;
  listeners.forEach((fn) => fn());
  if (changed && typeof window !== 'undefined') window.dispatchEvent(new Event(SESSION_EVENT));
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  if (!started) { started = true; void refreshOwner(); }
  return () => { listeners.delete(fn); };
}

async function call(path: string, init: RequestInit = {}): Promise<{ result: AuthResult; owner?: boolean }> {
  try {
    const r = await fetch(`/api/auth${path}`, { ...init, credentials: 'same-origin', cache: 'no-store' });
    const json = (r.headers.get('content-type') ?? '').includes('json') ? ((await r.json()) as unknown) : null;
    const body = (json && typeof json === 'object' ? json : {}) as { owner?: unknown; detail?: unknown };
    if (r.ok) return { result: { ok: true, status: r.status }, owner: body.owner === true };
    const detail = body.detail;
    const coded = (detail && typeof detail === 'object' ? detail : {}) as { code?: unknown; message?: unknown };
    const retry = Number(r.headers.get('retry-after'));
    return {
      result: {
        ok: false,
        status: r.status,
        code: typeof coded.code === 'string' ? coded.code : undefined,
        message: typeof coded.message === 'string' ? coded.message : typeof detail === 'string' ? detail : r.statusText,
        retryAfter: Number.isFinite(retry) && retry > 0 ? retry : undefined,
      },
    };
  } catch (e) {
    return { result: { ok: false, status: 0, code: 'network', message: e instanceof Error ? e.message : String(e) } };
  }
}

/** Ask the server who this browser is. A failed call leaves the last known answer in place. */
export async function refreshOwner(): Promise<boolean> {
  started = true;
  const { result, owner } = await call('/me');
  set({ owner: result.ok ? owner === true : state.owner, loading: false });
  return state.owner;
}

/** Sign in as the owner. */
export async function login(password: string): Promise<AuthResult> {
  started = true;
  const { result, owner } = await call('/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  if (result.ok) set({ owner: owner === true, loading: false });
  return result;
}

/** End the owner session. */
export async function logout(): Promise<AuthResult> {
  started = true;
  const { result } = await call('/logout', { method: 'POST' });
  if (result.ok) set({ owner: false, loading: false });
  return result;
}

const snapshot = (): OwnerState => state;

/** The owner session, live: `{ owner, loading }`. The first use asks the server once; later uses share the answer. */
export function useOwner(): OwnerState {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
