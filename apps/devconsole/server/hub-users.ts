/**
 * The hub's users API for the owner's own request (amberx-people@1 `HubDoor`).
 *
 * axHub makes, pauses and deletes accounts (`/auth/api/users`, admins only). It takes a call only from a signed-in
 * browser session: the session cookie, the session's own CSRF value in `X-AxHub-CSRF`, a JSON body and the hub's own
 * Origin. A page on this console's address cannot send that, so the owner's press comes here and this file calls the
 * hub for that one request, the way the old console's relay does:
 *
 *   whose session   the hub session cookie the owner's own browser sent with the very request being served. It is
 *                   read from that request, used for it and dropped with it: never kept, never logged, never sent
 *                   anywhere but the hub's own https address. There is no stored sign-in, password or token to fall
 *                   back on: a request without the cookie (axHub's MCP door, a carrier, a browser whose cookie does
 *                   not reach this address) answers `needs_hub`, and the action is done on the hub's own users page.
 *   the hub's checks   every one still decides: the hub checks the session, that it is an admin's, that the password
 *                   was picked, the CSRF value (read from `/auth/api/session` with the same cookie) and the Origin.
 *                   The call names the hub's own Origin because the press was checked here first, by the host: only
 *                   the owner (the hub's signed headers), only from this console's own pages (`sameOrigin`), only
 *                   as JSON. A user never reaches this: the commands that use it are in no user's shell.
 *   what goes out   only `auth/api/session` and `auth/api/users[/<id>]`, redirects refused, answers capped.
 *   the sandbox     reads the hub's list and changes nothing on it (`readOnly`): it is a test copy of the console, and
 *                   the accounts on axHub are the live ones.
 *
 * `cookie` is asked per call and answers the cookie of the request in flight (main.ts carries it per request).
 */
import { HubDoorError, type HubDoor, type HubUser } from '../../../framework/core/amberx-people';

export const HUB_DEFAULT = 'https://axhub.amberxai.com';
export const HUB_COOKIE = 'axhub_session';
export const HUB_USERS_PAGE = '/auth/admin/users';
const REPLY_MAX = 1_000_000;
const TIMEOUT_MS = 15_000;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const COOKIE_VALUE_RE = /^[A-Za-z0-9._~%+/=-]{8,512}$/;

/** The hub's address from the environment, https only and nothing but an origin; anything else = the default. */
export function hubBase(raw: string | undefined): string {
  const v = (raw ?? '').trim().replace(/\/+$/, '');
  try { const u = new URL(v); if (u.protocol === 'https:' && u.hostname && u.pathname === '/' && !u.search && !u.username) return u.origin; } catch { /* not an address */ }
  return HUB_DEFAULT;
}

/** The hub session cookie's value out of a request's Cookie header, or '' (nothing else of the header is read). */
export function hubCookieOf(header: string | undefined): string {
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === HUB_COOKIE) { const v = part.slice(i + 1).trim(); return COOKIE_VALUE_RE.test(v) ? v : ''; }
  }
  return '';
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; redirect: 'manual'; signal?: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

export function createHubUsers(o: {
  /** the hub's address (`hubBase`) */
  hub: () => string;
  /** the hub session cookie of the request being served, '' when it brought none */
  cookie: () => string;
  /** why this host never changes an account on the hub ('' = it may): the sandbox is a test copy, and nothing done in it touches anything live */
  readOnly?: () => string;
  fetch?: Fetch;
}): HubDoor {
  const fetcher: Fetch = o.fetch ?? ((url, init) => fetch(url, init));

  async function call(method: 'GET' | 'POST', path: string, cookie: string, more: { csrf?: string; body?: unknown } = {}): Promise<{ status: number; json: Record<string, unknown> | null }> {
    const hub = o.hub();
    const headers: Record<string, string> = { accept: 'application/json', cookie: `${HUB_COOKIE}=${cookie}` };
    if (method === 'POST') Object.assign(headers, { 'content-type': 'application/json', origin: hub, 'x-axhub-csrf': more.csrf ?? '' });
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await fetcher(`${hub}/${path}`, { method, headers, ...(method === 'POST' ? { body: JSON.stringify(more.body ?? {}) } : {}), redirect: 'manual', signal: ctl.signal });
      const text = await res.text();
      let json: Record<string, unknown> | null = null;
      if (text.length <= REPLY_MAX) { try { const v: unknown = JSON.parse(text); if (v && typeof v === 'object' && !Array.isArray(v)) json = v as Record<string, unknown>; } catch { json = null; } }
      return { status: res.status, json };
    } catch {
      throw new HubDoorError('away', 'axHub did not answer. Try again in a moment.');
    } finally { clearTimeout(timer); }
  }
  const said = (json: Record<string, unknown> | null, fallback: string): string => {
    const e = json?.error as { message?: unknown } | undefined;
    return typeof e?.message === 'string' && e.message ? e.message.slice(0, 300) : fallback;
  };
  /** What a refusal of the hub's means here. A session the hub does not take, or one that is not an admin's, cannot be helped from this address. */
  const refuse = (status: number, json: Record<string, unknown> | null): never => {
    if (status === 401) throw new HubDoorError('needs_hub', 'axHub did not take your sign-in from here (it may have ended).');
    if (status >= 300 && status < 400) throw new HubDoorError('needs_hub', 'axHub asked for a sign-in.');
    throw new HubDoorError('refused', said(json, `axHub answered ${status}.`));
  };
  const cookieNow = (): string => { const c = o.cookie(); if (!c) throw new HubDoorError('needs_hub', 'Your own axHub sign-in did not come with this request.'); return c; };

  async function write(path: string, body: unknown): Promise<void> {
    const closed = o.readOnly?.() ?? '';
    if (closed) throw new HubDoorError('refused', closed);
    const cookie = cookieNow();
    // the session's own CSRF value, read with the same session; it is used for this one call and dropped
    const s = await call('GET', 'auth/api/session', cookie);
    if (s.status !== 200 || s.json?.signedIn !== true) refuse(s.status === 200 ? 401 : s.status, s.json);
    if (s.json!.admin !== true) throw new HubDoorError('refused', 'Your axHub account is not an admin, so it cannot change accounts.');
    const csrf = typeof s.json!.csrf === 'string' ? s.json!.csrf : '';
    if (!csrf) throw new HubDoorError('refused', 'axHub did not hand out what a change needs (it may be an older hub). Do this on axHub\'s own users page.');
    const r = await call('POST', path, cookie, { csrf, body });
    if (r.status !== 200 || r.json?.ok !== true) refuse(r.status, r.json);
  }

  return {
    has: () => Boolean(o.cookie()),
    readOnly: () => o.readOnly?.() ?? '',
    page: () => `${o.hub()}${HUB_USERS_PAGE}`,
    async list() {
      const r = await call('GET', 'auth/api/users', cookieNow());
      if (r.status !== 200 || !Array.isArray(r.json?.users)) refuse(r.status === 200 ? 502 : r.status, r.json);
      const out: HubUser[] = [];
      for (const u of r.json!.users as unknown[]) {
        if (!u || typeof u !== 'object') continue;
        const x = u as Record<string, unknown>;
        if (typeof x.id !== 'string' || !ID_RE.test(x.id) || typeof x.username !== 'string') continue;
        out.push({
          id: x.id, username: x.username.toLowerCase(), role: x.role === 'admin' ? 'admin' : 'user', disabled: x.disabled === true,
          name: typeof x.name === 'string' ? x.name.slice(0, 120) : '', email: typeof x.email === 'string' ? x.email.slice(0, 200) : '',
          mustChangePassword: x.mustChangePassword === true, tempExpired: x.tempExpired === true, createdAt: typeof x.createdAt === 'string' ? x.createdAt : '',
        });
      }
      return out;
    },
    create: (user) => write('auth/api/users', { username: user.username, password: user.password, role: 'user', name: user.name ?? '', email: user.email ?? '' }),
    async act(id, body) {
      if (!ID_RE.test(id)) throw new HubDoorError('refused', 'That is not an axHub user id.');
      await write(`auth/api/users/${id}`, body);
    },
  };
}

/** A temporary password: 16 letters and digits that are not mistaken for each other, in four groups. */
export function tempPassword(random: (n: number) => Uint8Array): string {
  const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
  const out: string[] = [];
  while (out.length < 16) {
    // bytes past the last whole multiple of the alphabet are thrown away, so every character is as likely as another
    for (const b of random(32)) if (b < 256 - (256 % ALPHABET.length) && out.length < 16) out.push(ALPHABET[b % ALPHABET.length]!);
  }
  return [0, 4, 8, 12].map((i) => out.slice(i, i + 4).join('')).join('-');
}
