import { useSyncExternalStore } from 'react';
import { DEFAULT_ROUTE, screenOf } from './screens';

/** A parsed hash route: `#/item/abc` → `{ id: 'item', param: 'abc' }`. */
export interface Route {
  id: string;
  param?: string;
}

/** Hash → route. An empty or unknown hash is the default screen. */
export function parseHash(hash: string): Route {
  const [id = '', ...rest] = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (!id || !screenOf(id)) return { id: DEFAULT_ROUTE };
  const param = rest.length ? safeDecode(rest.join('/')) : undefined;
  return param ? { id, param } : { id };
}

export function formatHash(route: Route): string {
  return route.param ? `#/${route.id}/${encodeURIComponent(route.param)}` : `#/${route.id}`;
}

function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

let current: Route = typeof window === 'undefined' ? { id: DEFAULT_ROUTE } : parseHash(window.location.hash);
const listeners = new Set<() => void>();

function read(): void {
  const next = parseHash(window.location.hash);
  if (next.id === current.id && next.param === current.param) return;
  current = next;
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  if (!listeners.size) window.addEventListener('hashchange', read);
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
    if (!listeners.size) window.removeEventListener('hashchange', read);
  };
}

export const currentRoute = (): Route => current;

/** The route in the address bar, live. */
export function useRoute(): Route {
  return useSyncExternalStore(subscribe, currentRoute, currentRoute);
}

/** Go to a screen: `go('item', 'abc')` → `#/item/abc`. `replace` swaps the history entry instead of adding one. */
export function go(id: string, param?: string, opts: { replace?: boolean } = {}): void {
  const hash = formatHash(param ? { id, param } : { id });
  if (window.location.hash === hash) return;
  if (opts.replace) window.history.replaceState(null, '', hash);
  else window.location.hash = hash;
  read();
}

/** Link target for a screen, for plain anchors: `<a href={href('item', id)}>`. */
export const href = (id: string, param?: string): string => formatHash(param ? { id, param } : { id });
