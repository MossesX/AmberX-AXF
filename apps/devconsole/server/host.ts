/**
 * amberx-host@1: the AmberX shell behind HTTP, the way its own container at devconsole.amberxai.com serves it.
 *
 * The shell (`framework/core/amberx-shell.ts`) is pure. This file is the thin part between it and the web: it reads who
 * is calling from axHub's sign-in wall, then hands the request to the shell. It draws nothing (no page is built until
 * its mockup is approved in UI Review); every answer is JSON.
 *
 *   GET  /api/health        open: is the host up, and does it have its database
 *   GET  /  ·  /api/shell   the shell as data: the desktop, the skin, the installed apps, every command, the engine ids
 *   POST /api/shell/run     { command, args? }  run a registered command (console-control@1: the same one a tap runs)
 *   POST /api/shell/voice   { text }            run what was said
 *
 * Who may call: only a hub admin signed in on axHub. Traefik asks the hub before every request and passes its answer
 * on as X-Auth-* headers; they count only with the hub's signature (the scheme of `framework/python/axf_server/wall.py`,
 * pinned by `framework/spec/fixtures/wall-signature.json`). No password, token or session is kept here: every sign-in
 * is the hub's. Writes are taken only from this site's own Origin.
 *
 * Nothing here opens a file or keeps anything between requests: what the shell saves goes to Postgres through the
 * database the caller hands in. `handle` is a plain function, so the test runs it without a socket.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AmberxShell, ShellResult } from '../../../framework/core/amberx-shell';

export const HOST_FRAME = 'amberx-host@1';
export const HOST_DOMAIN = 'devconsole.amberxai.com';
export const HOST_PORT = 7310;
/** The env names this host reads (values come from the installer's root-only env file, never from the image). */
export const HOST_ENV = Object.freeze({ secret: 'AMBERX_WALL_SECRET', trust: 'AMBERX_TRUST_WALL', database: 'AMBERX_DATABASE_URL', sha: 'AMBERX_SHA', port: 'PORT' } as const);
export const WALL_SIG_VERSION = 'v1';
export const WALL_MAX_AGE_S = 120;
export const WALL_MIN_SECRET = 32;
export const MAX_BODY_BYTES = 64 * 1024;

const NAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;

/* ================================================================== the wall's signature */

export const wallMessage = (ts: number, user: string, role: string, perms: string, host: string): string =>
  `${WALL_SIG_VERSION}|${ts}|${user}|${role}|${perms}|${host.toLowerCase()}`;

/** What axHub sends (for the test and the installer's check). */
export function wallSign(secret: string, user: string, role: string, perms: string, host: string, ts: number): string {
  return `${WALL_SIG_VERSION}.${ts}.${createHmac('sha256', secret).update(wallMessage(ts, user, role, perms, host)).digest('hex')}`;
}

/** `v1.<ts>.<64 hex>`: recent, for this host, user / role / perms untouched. A short secret verifies nothing. */
export function wallVerify(secret: string, sig: string, user: string, role: string, perms: string, host: string, now: number, maxAge = WALL_MAX_AGE_S): boolean {
  if (typeof secret !== 'string' || secret.length < WALL_MIN_SECRET || typeof sig !== 'string') return false;
  const parts = sig.split('.');
  if (parts.length !== 3 || parts[0] !== WALL_SIG_VERSION || !/^[0-9]{1,12}$/.test(parts[1]) || !/^[0-9a-f]{64}$/.test(parts[2])) return false;
  const ts = Number(parts[1]);
  if (Math.abs(now - ts) > maxAge) return false;
  const want = createHmac('sha256', secret).update(wallMessage(ts, user, role, perms, host)).digest();
  return timingSafeEqual(want, Buffer.from(parts[2], 'hex'));
}

/* ================================================================== requests */

export interface HostRequest {
  method: string;
  /** path with or without a query */
  url: string;
  /** header names in lower case */
  headers: Record<string, string | undefined>;
  /** the body as text ('' when none) */
  body?: string;
}
export interface HostResponse { status: number; headers: Record<string, string>; body: string }
export interface HostCaller { name: string; role: 'admin' | 'user' }

export interface HostOptions {
  shell: AmberxShell;
  /** the environment (the installer's env file); read on every request, never cached */
  env: (name: string) => string | undefined;
  /** seconds since 1970 */
  now?: () => number;
  /** 'ready' | 'not_available' | 'starting': whether the shell has its database */
  database?: () => string;
}

const JSON_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
});

const answer = (status: number, data: unknown): HostResponse => ({ status, headers: { ...JSON_HEADERS }, body: `${JSON.stringify(data)}\n` });
const refuse = (status: number, code: string, message: string): HostResponse => answer(status, { $axf: HOST_FRAME, ok: false, code, message });
const statusOf = (r: ShellResult): number => (r.ok ? 200 : r.code === 'not_available' ? 404 : r.code === 'invalid' ? 400 : 500);
const hdr = (req: HostRequest, name: string): string => String(req.headers[name] ?? '');

/** The signed-in person the wall's headers name, or null (wall not trusted, not a session, bad signature, bad name). */
export function callerOf(req: HostRequest, env: HostOptions['env'], now: number): HostCaller | null {
  const secret = (env(HOST_ENV.secret) ?? '').trim();
  if ((env(HOST_ENV.trust) ?? '').trim() !== '1' || secret.length < WALL_MIN_SECRET) return null;
  if (hdr(req, 'x-auth-via') !== 'session') return null;
  const user = hdr(req, 'x-auth-user'); const role = hdr(req, 'x-auth-role'); const perms = hdr(req, 'x-auth-perms');
  if (!wallVerify(secret, hdr(req, 'x-auth-sig'), user, role, perms, hdr(req, 'host'), now)) return null;
  const name = user.trim().toLowerCase(); const r = role.trim().toLowerCase();
  if (!NAME_RE.test(name) || (r !== 'admin' && r !== 'user')) return null;
  return { name, role: r };
}

/** A write comes from this site itself: no Origin (not a browser), or this host's own https origin. */
export function sameOrigin(req: HostRequest): boolean {
  const origin = hdr(req, 'origin');
  if (!origin) return true;
  return origin.toLowerCase() === `https://${hdr(req, 'host').toLowerCase()}`;
}

function bodyOf(req: HostRequest): Record<string, unknown> | null {
  const text = req.body ?? '';
  if (!text.trim()) return {};
  if (text.length > MAX_BODY_BYTES) return null;
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch { return null; }
}

/** The shell as data: what a port draws the desktop from, and everything that can be run. */
export async function shellView(shell: AmberxShell): Promise<Record<string, unknown>> {
  return {
    $axf: HOST_FRAME,
    ok: true,
    shell: shell.frame,
    state: shell.state(),
    screens: shell.screens(),
    desktop: await shell.desktop(),
    skin: await shell.skin(),
    apps: shell.apps(),
    commands: shell.commands(),
    engines: [...shell.engines.ids],
  };
}

export function createHost(o: HostOptions): { handle(req: HostRequest): Promise<HostResponse> } {
  const now = o.now ?? (() => Math.floor(Date.now() / 1000));
  const database = o.database ?? (() => (o.shell.db ? 'ready' : 'not_available'));

  async function handle(req: HostRequest): Promise<HostResponse> {
    const method = String(req.method || 'GET').toUpperCase();
    const path = String(req.url || '/').split('?')[0].replace(/\/+$/, '') || '/';

    // open: says nothing but "up", so the container's health check and the installer need no session
    if (path === '/api/health') {
      if (method !== 'GET' && method !== 'HEAD') return refuse(405, 'invalid', 'health is read with GET');
      return answer(200, { $axf: HOST_FRAME, ok: true, shell: o.shell.frame, database: database(), sha: (o.env(HOST_ENV.sha) ?? '').slice(0, 40) });
    }

    const caller = callerOf(req, o.env, now());
    if (!caller) return refuse(401, 'not_signed_in', 'Sign in on axHub: this host answers only a signed-in hub admin.');
    if (caller.role !== 'admin') return refuse(403, 'not_allowed', 'Only a hub admin may use the AmberX shell here.');

    if (path === '/' || path === '/api/shell') {
      if (method !== 'GET' && method !== 'HEAD') return refuse(405, 'invalid', 'the shell is read with GET');
      return answer(200, await shellView(o.shell));
    }

    if (path === '/api/shell/run' || path === '/api/shell/voice') {
      if (method !== 'POST') return refuse(405, 'invalid', 'commands are run with POST');
      if (!sameOrigin(req)) return refuse(403, 'not_allowed', 'A command is taken only from this site itself.');
      const body = bodyOf(req);
      if (!body) return refuse(400, 'invalid', 'The body must be a JSON object (64 KB at most).');
      if (path === '/api/shell/voice') {
        if (typeof body.text !== 'string' || !body.text.trim()) return refuse(400, 'invalid', 'Say something: { "text": "…" }.');
        const r = await o.shell.voice(body.text);
        return answer(statusOf(r), r);
      }
      if (typeof body.command !== 'string' || !body.command) return refuse(400, 'invalid', 'Name the command: { "command": "…", "args": {…} }.');
      const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? (body.args as Record<string, unknown>) : {};
      const r = await o.shell.run(body.command, args);
      return answer(statusOf(r), r);
    }

    return refuse(404, 'not_available', 'Nothing here.');
  }

  return {
    async handle(req) {
      try { return await handle(req); } catch { return refuse(500, 'failed', 'The host could not answer.'); }
    },
  };
}
