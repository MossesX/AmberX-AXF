/**
 * Mock owner sign-in. The mockup has no accounts and no server: "signed in as the owner" is one localStorage flag
 * (`xg.owner`), and nothing is checked. Screens read it through `useOwner()` to show the owner-only parts (posting,
 * scheduling a show, sending invites). Viewers never sign in.
 *
 * Every change fires `xg:owner` on the window, and the browser's `storage` event carries a change made in another tab,
 * so every screen follows the flag live.
 */
import { useSyncExternalStore } from 'react';

export const OWNER_KEY = 'xg.owner';
export const OWNER_EVENT = 'xg:owner';

/** Fallback when storage is blocked (private mode, a sandboxed frame): the flag lives for the page only. */
let memory = false;

function read(): boolean {
  try {
    return window.localStorage.getItem(OWNER_KEY) === '1';
  } catch {
    return memory;
  }
}

function write(on: boolean): void {
  memory = on;
  try {
    if (on) window.localStorage.setItem(OWNER_KEY, '1');
    else window.localStorage.removeItem(OWNER_KEY);
  } catch {
    /* storage blocked: the in-memory flag carries it */
  }
  window.dispatchEvent(new Event(OWNER_EVENT));
}

function subscribe(cb: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === OWNER_KEY) cb();
  };
  window.addEventListener(OWNER_EVENT, cb);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(OWNER_EVENT, cb);
    window.removeEventListener('storage', onStorage);
  };
}

/** True while the owner flag is set, outside React. */
export const isOwner = (): boolean => (typeof window === 'undefined' ? false : read());

/** True while the mock owner is signed in; re-renders when that changes. */
export function useOwner(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}

/** Sign in as the owner. Nothing is checked. */
export function signInOwner(): void {
  write(true);
}

export function signOutOwner(): void {
  write(false);
}
