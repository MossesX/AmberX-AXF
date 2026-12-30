/**
 * Album link names in the browser: a public album opens at `xgallery.amberxai.com/<link name>`.
 *
 * The server is the judge (server/linknames.py: `link_name`, `RESERVED`, `refusal`); this file mirrors it so that
 *   - main.tsx can tell, before anything else loads, whether an address is an album link (the visitor page) or one of
 *     the app's own screens (the gallery), and
 *   - the link editor can show what a typed name turns into while it is being typed.
 * Keep the two in step: tests/public-page.test.mjs fails when they disagree, and when a screen in src/views has a
 * first path word that is not in RESERVED.
 */

export const LINK_MAX = 64;

/** Every first path word the app uses itself; never an album link (same list as server/linknames.py). */
export const RESERVED: ReadonlySet<string> = new Set([
  'albums', 'album', 'login', 'logout', 'upload', 'uploads', 'm', 'media', 's', 'shared', 'share', 'feed', 'posts', 'post',
  'api', 'assets', 'static', 'health', 'index', 'dist', 'favicon', 'robots', 'sitemap', 'manifest', 'sw',
  'service-worker', '.well-known', 'well-known',
  'admin', 'owner', 'me', 'settings', 'account', 'auth', 'signin', 'sign-in', 'signout', 'sign-out', 'register',
  'signup', 'sign-up', 'password', 'favorites', 'library', 'search', 'new', 'edit', 'delete', 'help', 'about',
  'privacy', 'terms', 'public', 'private', 'g', 'galleries', 'gallery', 'links', 'link', 'l', 'www', 'xgallery',
]);

/**
 * The link name for an album name or for whatever someone typed: accents folded, lower case, spaces and underscores
 * to dashes, anything else taken out, single dashes, none at either end, at most LINK_MAX characters. May be ''.
 */
export function linkName(text: string | null | undefined): string {
  if (typeof text !== 'string') return '';
  const folded = text.normalize('NFKD').replace(/[^\x00-\x7f]/g, '').toLowerCase();
  const out = folded.trim().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]+/g, '').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
  return out.slice(0, LINK_MAX).replace(/-+$/, '');
}

/** Why a link name cannot be given out (before the server checks it against the other albums), or null. */
export function localRefusal(name: string): 'empty' | 'reserved' | null {
  if (!name) return 'empty';
  return RESERVED.has(name) ? 'reserved' : null;
}

/**
 * The link name an address asks for, or null when the address is one of the app's own (the root, any screen, a file,
 * a path of more than one part). Only a single path part that is not a reserved word can be an album link; what it
 * turns into is left to the server, so `/AmberX` and `/amberx` ask for the same album.
 */
export function linkFromPath(pathname: string): string | null {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length !== 1) return null;
  let raw = parts[0]!;
  try { raw = decodeURIComponent(raw); } catch { /* keep it as typed */ }
  const first = raw.trim().toLowerCase();
  if (!first || RESERVED.has(first) || RESERVED.has(linkName(first))) return null;
  return raw;
}
