import { useSyncExternalStore } from 'react';
import { api } from './http';

/**
 * Who is looking: the owner (signed in) or a visitor. Read from `GET /api/auth/me` → `{ owner: boolean }`; the session
 * itself is an HttpOnly cookie. The shell asks again after every screen change and whenever `xgallery:session` is
 * dispatched on `window` (sign-in and sign-out do that), so owner-only screens and nav entries follow at once.
 */
export type OwnerState = 'checking' | 'owner' | 'visitor';

export const SESSION_EVENT = 'xgallery:session';

let state: OwnerState = 'checking';
let inFlight: Promise<OwnerState> | null = null;
const listeners = new Set<() => void>();

function set(next: OwnerState): void {
  if (next === state) return;
  state = next;
  for (const l of [...listeners]) l();
}

/** Ask the server again. Any failure (signed out, server away) counts as a visitor: the server decides every request anyway. */
export function refreshOwner(): Promise<OwnerState> {
  inFlight ??= api
    .get<{ owner?: boolean }>('/auth/me')
    .then((me): OwnerState => (me?.owner === true ? 'owner' : 'visitor'), (): OwnerState => 'visitor')
    .then((next) => { inFlight = null; set(next); return next; });
  return inFlight;
}

if (typeof window !== 'undefined') window.addEventListener(SESSION_EVENT, () => { void refreshOwner(); });

const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
};
const snapshot = (): OwnerState => state;

export function useOwnerState(): OwnerState {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Who is looking right now, outside React (the commands ask before an owner-only action). */
export const ownerNow = (): OwnerState => state;
