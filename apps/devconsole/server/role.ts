/**
 * Which parts of the console's server this process starts (server-role@1).
 *
 * The same server code runs in two containers from one image, told apart by one environment variable:
 *
 *   AXF_ROLE unset or "all"   exactly what runs today: the page and the back end together (container devconsole)
 *   AXF_ROLE=backend          the back end only (container axf-backend, network axf-data): every store and its routes
 *                             (file store, accounts, rules, app registry, settings, skins, screen edits and landing,
 *                             the page error log), axHub's way in at /mcp, GET /framework/rules (rules-api@1) and a
 *                             plain health address at /healthz; no page is served (`/` answers the shell as data, as a
 *                             host given no page always has)
 *   AXF_ROLE=console          the page only (container devconsole once it is switched): it serves the page itself and
 *                             passes every other call, unchanged, to the back end at AXF_BACKEND_URL (backend-proxy.ts).
 *                             It opens no store and needs no database address. It requires AXF_BACKEND_URL.
 *
 * AXF_BACKEND_URL set with AXF_ROLE unset is the console role too, so the switch is one line and its undo is unsetting
 * that line (the role goes back to "all"). With AXF_ROLE=all or backend the address is not used (a back end never
 * passes its calls on to itself).
 *
 * Any other value stops the process at start: a typo must never quietly run the wrong half.
 * Nothing here reads a file, the database or the network; it only says what to start.
 */

export const ROLE_ENV = 'AXF_ROLE';
export const SERVER_ROLES = ['all', 'backend', 'console'] as const;
/** Where the console role passes its calls: the back end's address on the internal network, e.g. http://axf-backend:7310 */
export const BACKEND_URL_ENV = 'AXF_BACKEND_URL';
export type ServerRole = (typeof SERVER_ROLES)[number];
/** The back end's health address: open (no session, no token), says only that it is up and which role it runs. */
export const HEALTHZ_PATH = '/healthz';
export const ROLE_FRAME = 'server-role@1';

/** What a role starts. */
export interface ServerParts {
  role: ServerRole;
  /** the page, its script, stylesheets and fonts */
  page: boolean;
  /** every store and its routes (file store, accounts, rules, apps, settings, skins, edits, landing, page errors) */
  stores: boolean;
  /** axHub's way in, POST /mcp (amberx-mcp@1) */
  mcp: boolean;
  /** the plain health address GET /healthz */
  healthz: boolean;
  /** the back end every call but the page is passed to (the console role only); '' = none */
  backend: string;
}

/**
 * The back end's address from AXF_BACKEND_URL: '' when unset or blank. Only http(s), a host and an optional port (no
 * path, query or user part: the calls keep their own path, and no password is ever in it); anything else throws.
 */
export function backendUrl(env: (name: string) => string | undefined): string {
  const raw = (env(BACKEND_URL_ENV) ?? '').trim();
  if (!raw) return '';
  if (!/^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?\/?$/i.test(raw)) throw new Error(`${BACKEND_URL_ENV} must be the back end's address alone, like http://axf-backend:7310 (no path, no user or password)`);
  return raw.replace(/\/+$/, '');
}

/** The role the environment asks for. Unset or blank = "all" (or "console" with AXF_BACKEND_URL set); an unknown value throws, naming the values it takes. */
export function serverRole(env: (name: string) => string | undefined): ServerRole {
  const raw = (env(ROLE_ENV) ?? '').trim().toLowerCase();
  if (!raw) return backendUrl(env) ? 'console' : 'all';
  if ((SERVER_ROLES as readonly string[]).includes(raw)) return raw as ServerRole;
  throw new Error(`${ROLE_ENV}="${raw}" is not a role this server knows (it takes ${SERVER_ROLES.join(' or ')}, or unset for all)`);
}

/** The parts a role starts. The console role needs the back end's address; without one it throws. */
export function partsOf(role: ServerRole, backend = ''): ServerParts {
  if (role === 'backend') return { role, page: false, stores: true, mcp: true, healthz: true, backend: '' };
  if (role === 'console') {
    if (!backend) throw new Error(`${ROLE_ENV}=console serves only the page and passes every other call to the back end: set ${BACKEND_URL_ENV} (e.g. http://axf-backend:7310)`);
    return { role, page: true, stores: false, mcp: false, healthz: true, backend };
  }
  // "all" is today's server, unchanged: no extra address is added to it
  return { role, page: true, stores: true, mcp: true, healthz: false, backend: '' };
}

/** The one question the server asks at start: which parts to start, from the environment. */
export function serverParts(env: (name: string) => string | undefined): ServerParts {
  const role = serverRole(env);
  return partsOf(role, role === 'console' ? backendUrl(env) : '');
}

/** The path of a request URL, without its query. */
export function pathOfUrl(url: string | undefined): string {
  return String(url ?? '/').split('?')[0] || '/';
}

/** The answer GET /healthz gives: 200 and the role (HEAD the same without a body; any other method 405). */
export function healthzAnswer(role: ServerRole, method: string, sha = ''): { status: number; headers: Record<string, string>; body: string } {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  if (method !== 'GET' && method !== 'HEAD') return { status: 405, headers: { ...headers, allow: 'GET, HEAD' }, body: `${JSON.stringify({ $axf: ROLE_FRAME, ok: false, code: 'invalid', message: 'health is read with GET' })}\n` };
  return { status: 200, headers, body: `${JSON.stringify({ $axf: ROLE_FRAME, ok: true, role, ...(sha ? { sha } : {}) })}\n` };
}
