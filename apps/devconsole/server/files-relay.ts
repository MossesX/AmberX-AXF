/**
 * The host's side of amberx-files@1: the way to the file service, and the one path a page sends and fetches bytes on.
 *
 *   httpTransport(url)        how the store asks the service: HTTP on the internal network (`AMBERX_FILES_URL`)
 *   PUT /api/files/<access>?offset=N   one piece of an upload (the access came from `amberx.files.upload.begin`)
 *   GET /api/files/<access>[?v=small|large]   a file, or a part of it (`Range`): a link that runs out
 *
 * The host keeps nothing: a piece goes straight through to the service and a file straight back, as streams. It lets
 * in somebody signed in on axHub (the wall, like every other path): the owner, and a user once Brett has AmberX open
 * to users (until then a user gets `not_ready`; a paused account gets nothing). It takes a piece only from this site itself. The
 * access is checked here to refuse early and again by the service, which is the one that holds the wall: the place
 * of the bytes comes from the access, never from this path.
 *
 * A link is for the user it was made for and nobody else: the access names that user (signed), and it is handed
 * on only when the person signed in is that user. Somebody else's link, a guessed one and one that ran out all get
 * the same answer, which says nothing about whether such a file is there.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { FILES_CHUNK_BYTES, FILES_LINK_BASE, servicePath, type AmberxFiles, type FilesServiceResponse, type FilesTransport } from '../../../framework/core/amberx-files';
import { routeOf, routeTakes } from '../../../framework/core/amberx-access';
import { NOT_READY_CODE } from '../../../framework/core/amberx-accounts';
import { DB_CONSOLE_USER } from '../../../framework/core/amberx-db';
import { callerOf, isOwner, sameOrigin, type HostCaller, type HostRequest } from './host';

/** The store's way to the service over HTTP. `base` is the service's address on the internal network. */
export function httpTransport(base: string, timeoutMs = 30_000): FilesTransport {
  const root = base.replace(/\/+$/, '');
  return async (req) => {
    const query = req.query && Object.keys(req.query).length ? `?${new URLSearchParams(req.query).toString()}` : '';
    const headers: Record<string, string> = {};
    if (req.token) headers.authorization = `Bearer ${req.token}`;
    if (req.range) headers.range = req.range;
    let body: unknown;
    if (req.json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(req.json); }
    else if (req.body instanceof Uint8Array) body = req.body;
    else if (req.body) body = Readable.toWeb(Readable.from(req.body));
    // a piece or a file may take as long as it takes; only getting an answer started is timed
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetch(`${root}${req.path}${query}`, { method: req.method, headers, body: body as BodyInit | undefined, signal: req.body && !(req.body instanceof Uint8Array) ? undefined : stop.signal, ...(body && typeof body === 'object' && !(body instanceof Uint8Array) ? { duplex: 'half' } : {}) } as RequestInit);
    } finally { clearTimeout(timer); }
    const out: FilesServiceResponse = { status: res.status, headers: Object.fromEntries(res.headers.entries()) };
    if ((res.headers.get('content-type') ?? '').startsWith('application/json')) { try { out.json = await res.json(); } catch { out.json = undefined; } }
    else if (res.body) out.body = res.body as unknown as AsyncIterable<Uint8Array>;
    return out;
  };
}

const PASS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'content-disposition', 'x-content-type-options', 'content-security-policy', 'cross-origin-resource-policy', 'cache-control'];
const say = (res: ServerResponse, status: number, code: string, message: string, more: Record<string, unknown> = {}) => {
  const text = `${JSON.stringify({ $axf: 'amberx-files@1', ok: false, code, message, ...more })}\n`;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-length': String(Buffer.byteLength(text)) });
  res.end(text);
};

export interface FilesRelay { /** true when the request was a file's and was answered here */ handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> }

export interface FilesRelayOptions {
  files: AmberxFiles;
  service: FilesTransport;
  env: (name: string) => string | undefined;
  now?: () => number;
  /**
   * The user id of the person signed in, as their rows and files carry it (amberx-db@1), or null when they have
   * none. Not given: the owner is the console, and anybody else has no id, so no link is theirs.
   */
  who?: (caller: HostCaller) => Promise<string | null> | string | null;
  /** whether Brett has AmberX open to users (amberx-users@1), asked for every request of a user; not given = closed */
  open?: () => Promise<boolean> | boolean;
}

export function createFilesRelay(o: FilesRelayOptions): FilesRelay {
  const now = o.now ?? (() => Math.floor(Date.now() / 1000));
  const who = o.who ?? ((caller: HostCaller) => (isOwner(caller) ? DB_CONSOLE_USER : null));
  return {
    async handle(req, res) {
      const url = new URL(req.url ?? '/', 'http://host');
      if (!url.pathname.startsWith(`${FILES_LINK_BASE}/`)) return false;
      // the path says who may use it (amberx-access@1): everyone signed in, each for the links of their own
      const route = routeOf(url.pathname, 'relay');
      const method = String(req.method ?? 'GET').toUpperCase();
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(',') : v;
      const asHost: HostRequest = { method, url: req.url ?? '/', headers };
      const done = (status: number, code: string, message: string, more?: Record<string, unknown>) => { req.resume(); say(res, status, code, message, more); return true; };
      const caller = callerOf(asHost, o.env, now());
      if (!caller) return done(401, 'not_signed_in', 'Sign in on axHub: files are given only to somebody signed in there.');
      if (!route || route.who !== 'everyone') return done(404, 'not_available', 'Nothing here.');
      // a user gets no file at all while AmberX is closed to users (amberx-accounts@1); once it is open, only a link
      // made for that very user opens (below)
      let usersIn = false;
      if (!isOwner(caller)) { try { usersIn = !!o.open && (await o.open()) === true; } catch { usersIn = false; } }
      if (!isOwner(caller) && !usersIn) return done(403, NOT_READY_CODE, 'AmberX is not ready for your account yet. No file here is open to you.');
      if (!routeTakes(route, method)) return done(405, 'invalid', 'A file is read with GET; a piece is sent with PUT.');
      const token = url.pathname.slice(FILES_LINK_BASE.length + 1);
      const access = token.includes('/') ? null : await o.files.access(token);
      const gone = () => done(403, 'refused', 'This link has run out, or is not a link to a file.');
      if (!access || access.a === 'adm' || access.a === 'del') return gone();
      // a link opens only for the user it was made for; anybody else is told what a link that ran out is told
      let asker: string | null = null;
      try { asker = await who(caller); } catch { asker = null; }
      if (!asker || access.u !== asker) return gone();
      const path = servicePath('files', access.o, access.f);
      try {
        if (method === 'PUT') {
          if (access.a !== 'put') return done(403, 'refused', 'This link cannot upload.');
          if (!sameOrigin(asHost)) return done(403, 'not_allowed', 'A piece of a file is taken only from this site itself.');
          if (Number(headers['content-length'] ?? 0) > 2 * FILES_CHUNK_BYTES) return done(413, 'invalid', `A piece is ${FILES_CHUNK_BYTES} bytes at most.`);
          const r = await o.service({ method: 'PUT', path, query: { offset: url.searchParams.get('offset') ?? '' }, token, body: req as AsyncIterable<Uint8Array> });
          req.resume();
          const text = `${JSON.stringify(r.json ?? { ok: false, code: 'failed', message: 'The file service did not answer.' })}\n`;
          res.writeHead(r.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-length': String(Buffer.byteLength(text)) });
          res.end(text);
          return true;
        }
        if (method !== 'GET' && method !== 'HEAD') return done(405, 'invalid', 'A file is read with GET; a piece is sent with PUT.');
        if (access.a !== 'get') return done(403, 'refused', 'This link cannot read.');
        const v = url.searchParams.get('v');
        const r = await o.service({ method: 'GET', path, token, ...(v ? { query: { v } } : {}), ...(headers.range ? { range: headers.range } : {}) });
        if (r.json !== undefined && !r.body) return done(r.status, String(r.json?.code ?? 'failed'), String(r.json?.message ?? 'The file could not be read.'));
        const out: Record<string, string> = {};
        for (const h of PASS) if (r.headers[h] !== undefined) out[h] = r.headers[h]!;
        res.writeHead(r.status, out);
        if (method === 'HEAD' || !r.body) { res.end(); return true; }
        const stream = Readable.from(r.body);
        stream.on('error', () => res.destroy());
        res.on('close', () => stream.destroy());
        stream.pipe(res);
        return true;
      } catch {
        if (res.headersSent) { res.destroy(); return true; }
        return done(502, 'not_available', 'The file service did not answer. Try again in a moment.');
      }
    },
  };
}
