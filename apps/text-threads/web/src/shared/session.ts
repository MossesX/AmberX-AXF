/**
 * The admin's sign-in, as the web app sees it.
 *
 * The page shell is public (it is only the built app: no data), and every admin API route sits behind axHub's
 * sign-in wall. So the app asks the server who is signed in before it draws anything of the admin area:
 *
 *   GET /api/session   200 {state: 'admin' | 'not-admin' | 'unverified' | 'signed-out', name, hubLogin}
 *                      401 from the wall when nobody is signed in
 *
 * Anyone but an admin gets the splash (shared/Splash.tsx): the name, that it is private, and Sign in. Sign in is a
 * *navigation* to `/api/session/signin?next=<this page>`: the wall sends a signed-out browser to the hub's sign-in
 * and back, and the server then passes it on to the page it asked for.
 *
 * The public share page (`/s/<token>`, `/api/share/…`) never asks who is signed in.
 */

export type SessionState = 'admin' | 'signed-out' | 'not-admin' | 'unverified' | 'unknown';

export interface Session {
  state: SessionState;
  /** The hub user name, when the server could tell. */
  name: string;
  /** The hub's sign-in page, or '' when the server does not know it. */
  hubLogin: string;
}

export const SESSION_PATH = '/api/session';
export const SIGNIN_PATH = '/api/session/signin';
/** Fired on `window` when an admin API call was refused for lack of a sign-in (401) or of the admin role (403). */
export const REFUSED_EVENT = 'text-threads:session-refused';
const UNKNOWN: Session = { state: 'unknown', name: '', hubLogin: '' };
const STATES: readonly SessionState[] = ['admin', 'signed-out', 'not-admin', 'unverified'];

type Fetch = typeof fetch;
type Place = Pick<Location, 'origin' | 'pathname' | 'search' | 'hash'>;

/** What the server said about the session; anything unreadable is `unknown` (never "signed out" by guesswork). */
export function parseSession(raw: unknown): Session {
  if (!raw || typeof raw !== 'object') return UNKNOWN;
  const s = raw as Record<string, unknown>;
  const state = STATES.find((x) => x === s.state);
  if (!state) return UNKNOWN;
  const hubLogin = typeof s.hubLogin === 'string' && /^https?:\/\//i.test(s.hubLogin) ? s.hubLogin : '';
  return { state, name: typeof s.name === 'string' ? s.name : '', hubLogin };
}

/** Asks the server who is signed in. The wall's 401 means nobody; no answer or a strange one means `unknown`. */
export async function readSession(fetcher: Fetch = fetch): Promise<Session> {
  let res: Response;
  try {
    res = await fetcher(SESSION_PATH, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
  } catch {
    return UNKNOWN;
  }
  if (res.status === 401) return { state: 'signed-out', name: '', hubLogin: '' };
  if (!res.ok) return UNKNOWN;
  try { return parseSession(await res.json()); } catch { return UNKNOWN; }
}

/** The page the browser is on, as the `next` the sign-in comes back to. */
export function currentPage(place: Place): string {
  return `${place.pathname}${place.search}${place.hash}`;
}

/** The address on this site that signs in (through the wall) and then opens `next`. */
export function signInPath(next: string): string {
  return `${SIGNIN_PATH}?next=${encodeURIComponent(next.startsWith('/') && !next.startsWith('//') ? next : '/')}`;
}

/**
 * Where the Sign in button goes. Signed out: this site's sign-in address, which the wall turns into the hub's
 * sign-in. Already signed in at the hub but not accepted here (`not-admin`, `unverified`): the wall would let the
 * browser straight through, so the button opens the hub's own sign-in page, set to come back the same way.
 */
export function signInUrl(session: Pick<Session, 'state' | 'hubLogin'>, place: Place): string {
  const local = signInPath(currentPage(place));
  if ((session.state === 'not-admin' || session.state === 'unverified') && session.hubLogin) {
    return `${session.hubLogin}?rd=${encodeURIComponent(`${place.origin}${local}`)}`;
  }
  return local;
}

/** Shown to everyone the admin area is closed to. */
export const PRIVATE_LINE = 'This is a private viewer. Sign in to open it.';

/**
 * What the splash adds for a session that is not simply signed out: why signing in did not open the viewer. ''
 * when there is nothing to add (signed out, or an admin).
 */
export function sessionProblem(session: Pick<Session, 'state' | 'name'>): string {
  switch (session.state) {
    case 'not-admin': return `You are signed in${session.name ? ` as ${session.name}` : ''}, but only an admin can open the threads. Sign in with an admin account.`;
    case 'unverified': return 'The hub says you are signed in, but this site could not confirm it, so signing in again will not help. The site was set up with a different wall secret than the hub: run deploy/install-text-threads.sh on the server, then try again.';
    case 'unknown': return 'The server could not be reached. Check the connection and try again.';
    default: return '';
  }
}

/** True for the admin API of this site: `/api/…` but not the public share API and not the session probe itself. */
export function isAdminApi(url: string, origin: string): boolean {
  let u: URL;
  try { u = new URL(url, origin); } catch { return false; }
  if (u.origin !== origin) return false;
  const p = u.pathname;
  return p.startsWith('/api/') && !p.startsWith('/api/share/') && p !== SESSION_PATH && !p.startsWith(`${SESSION_PATH}/`);
}

/** Tells the admin shell that an admin API call was refused (the uploader's XHR calls this itself). */
export function reportRefused(target: Pick<Window, 'dispatchEvent'> | undefined = typeof window === 'undefined' ? undefined : window): void {
  target?.dispatchEvent(new Event(REFUSED_EVENT));
}

/**
 * Watches every `fetch` of the admin API for a 401 or 403 and reports it, so no screen has to remember to. The
 * answer is handed on untouched. Returns the function that removes the watch.
 */
export function watchAdminApi(win: Pick<Window, 'fetch' | 'dispatchEvent'> & { location: Pick<Location, 'origin'> } = window): () => void {
  const original = win.fetch;
  const watched: Fetch = async (input, init) => {
    const res = await original.call(win, input, init);
    if (res.status === 401 || res.status === 403) {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (isAdminApi(url, win.location.origin)) reportRefused(win);
    }
    return res;
  };
  win.fetch = watched;
  return () => { if (win.fetch === watched) win.fetch = original; };
}
