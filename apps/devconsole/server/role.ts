/**
 * Which parts of the console's server this process starts (server-role@1).
 *
 * The same server code runs in two containers from one image, told apart by one environment variable:
 *
 *   AXF_ROLE unset or "all"   exactly what runs today: the page and the back end together (container devconsole)
 *   AXF_ROLE=backend          the back end only (container axf-backend, network axf-data): every store and its routes
 *                             (file store, accounts, rules, app registry, settings, skins, screen edits and landing,
 *                             the page error log), axHub's way in at /mcp, and a plain health address at /healthz;
 *                             no page is served (`/` answers the shell as data, as a host given no page always has)
 *
 * Any other value stops the process at start: a typo must never quietly run the wrong half.
 * Nothing here reads a file, the database or the network; it only says what to start.
 */

export const ROLE_ENV = 'AXF_ROLE';
export const SERVER_ROLES = ['all', 'backend'] as const;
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
}

/** The role the environment asks for. Unset or blank = "all"; an unknown value throws, naming the values it takes. */
export function serverRole(env: (name: string) => string | undefined): ServerRole {
  const raw = (env(ROLE_ENV) ?? '').trim().toLowerCase();
  if (!raw) return 'all';
  if ((SERVER_ROLES as readonly string[]).includes(raw)) return raw as ServerRole;
  throw new Error(`${ROLE_ENV}="${raw}" is not a role this server knows (it takes ${SERVER_ROLES.join(' or ')}, or unset for all)`);
}

/** The parts a role starts. */
export function partsOf(role: ServerRole): ServerParts {
  if (role === 'backend') return { role, page: false, stores: true, mcp: true, healthz: true };
  // "all" is today's server, unchanged: no extra address is added to it
  return { role, page: true, stores: true, mcp: true, healthz: false };
}

/** The one question the server asks at start: which parts to start, from the environment. */
export function serverParts(env: (name: string) => string | undefined): ServerParts {
  return partsOf(serverRole(env));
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
