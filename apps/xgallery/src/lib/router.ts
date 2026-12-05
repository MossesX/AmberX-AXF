import { useSyncExternalStore } from 'react';

/**
 * Address-bar routing for the app: real paths (`/albums/42`, `/s/<token>`), no hash. The server answers every
 * non-API path with index.html, so a typed or shared address opens on its screen.
 *
 *   navigate('/albums/42')            go to a screen (adds a history entry; `{ replace: true }` swaps it)
 *   const { pathname } = useLocation()
 *   matchPath('/albums/:id', pathname) → { id: '42' } | null
 *
 * Plain same-origin links (`<a href="/albums">`) are followed in place, without a page load. Anything that calls
 * `history.pushState` / `replaceState` itself is picked up too.
 */

export interface Location {
  pathname: string;
  search: string;
}

export type RouteParams = Record<string, string>;

const listeners = new Set<() => void>();
let current: Location = read();

function read(): Location {
  if (typeof window === 'undefined') return { pathname: '/', search: '' };
  return { pathname: normalize(window.location.pathname), search: window.location.search };
}

/** `/albums/` → `/albums`; the root stays `/`. */
export function normalize(pathname: string): string {
  const p = pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  return p.startsWith('/') ? p : `/${p}`;
}

function sync(): void {
  const next = read();
  if (next.pathname === current.pathname && next.search === current.search) return;
  current = next;
  for (const l of [...listeners]) l();
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', sync);
  // history.pushState / replaceState fire no event of their own: wrap them so every address change is seen.
  for (const method of ['pushState', 'replaceState'] as const) {
    const original = window.history[method].bind(window.history);
    window.history[method] = (...args: Parameters<History['pushState']>) => {
      original(...args);
      sync();
    };
  }
  // Same-origin links are followed in place. Left alone: modified clicks, new-tab and download links, the API and files.
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download') || a.dataset.reload !== undefined) return;
    const url = new URL(a.href, window.location.href);
    if (url.origin !== window.location.origin || url.pathname === '/api' || url.pathname.startsWith('/api/')) return;
    if (url.pathname === window.location.pathname && url.search === window.location.search && url.hash) return; // in-page anchor
    e.preventDefault();
    navigate(`${url.pathname}${url.search}${url.hash}`);
  });
}

export const currentLocation = (): Location => current;

const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
};

/** The address in the address bar, live. */
export function useLocation(): Location {
  return useSyncExternalStore(subscribe, currentLocation, currentLocation);
}

/** Go to a path of this app. `replace` swaps the history entry instead of adding one. */
export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  const url = new URL(to, window.location.href);
  if (url.origin !== window.location.origin) { window.location.assign(url.href); return; }
  const target = `${url.pathname}${url.search}${url.hash}`;
  if (target === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
  if (opts.replace) window.history.replaceState(null, '', target);
  else window.history.pushState(null, '', target);
}

/**
 * Match a route pattern against a path. `:name` takes one segment, a trailing `*` takes the rest (as `params['*']`).
 * Returns the decoded params, or null when the path isn't that route.
 */
export function matchPath(pattern: string, pathname: string): RouteParams | null {
  const want = normalize(pattern).split('/').filter(Boolean);
  const have = normalize(pathname).split('/').filter(Boolean);
  const params: RouteParams = {};
  for (let i = 0; i < want.length; i++) {
    const w = want[i]!;
    if (w === '*') { params['*'] = have.slice(i).map(decode).join('/'); return params; }
    const h = have[i];
    if (h === undefined) return null;
    if (w.startsWith(':')) params[w.slice(1)] = decode(h);
    else if (w !== h) return null;
  }
  return have.length === want.length ? params : null;
}

/** Fill a pattern: `buildPath('/albums/:id', { id: 42 })` → `/albums/42`. */
export function buildPath(pattern: string, params: Record<string, string | number> = {}): string {
  return normalize(pattern.replace(/:([A-Za-z0-9_]+)/g, (_m, name: string) => encodeURIComponent(String(params[name] ?? ''))));
}

/** Static segments count more than `:params`, which count more than `*`: `/albums/new` wins over `/albums/:id`. */
export function specificity(pattern: string): number {
  return normalize(pattern).split('/').filter(Boolean).reduce((n, s) => n + (s === '*' ? 0 : s.startsWith(':') ? 2 : 3), 0);
}

function decode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}
