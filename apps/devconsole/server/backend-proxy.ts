/**
 * backend-proxy@1: the console role (server-role@1, AXF_ROLE=console or AXF_BACKEND_URL set) is only the screen.
 *
 * It serves the page itself (the page, its script and what it imports, the framework's stylesheet, the desktop's
 * layout and the fonts: `PAGE_FILES` and `pageFile` in host.ts, the same bytes the host serves) and passes every
 * other call on to the back end at AXF_BACKEND_URL unchanged: the same method, path and query, headers (the Host the
 * hub signed and the hub's signed headers included, so the back end checks the wall exactly as it does today), body,
 * status, answer headers and answer, streamed both ways as it comes (an event stream keeps flowing; nothing is
 * buffered). That covers every store and its routes (/api/shell, /api/shell/run, /api/shell/voice, /api/files/…,
 * /look.css, /skins.css), axHub's way in at /mcp and GET /framework/rules. This process opens no store and holds no
 * database address.
 *
 * Who gets the page: the owner (the wall's signed headers, checked here with the wall's own secret) gets it from here
 * at once, with or without the back end. Anybody else is the back end's to decide (a user while AmberX is closed to
 * users, or a paused one, gets only the plain page): `/` is asked of the back end and the page is served only when
 * it lets them in; for the page's other files the back end is asked whether their desktop is open
 * (GET /api/shell/leave, the lightest call a desktop has). The framework's stylesheet and the fonts go to anybody
 * signed in, as the host does for the plain pages.
 *
 * The back end away: the page still opens for the owner, and every call answers 503 with a plain line (code
 * `not_available`), never a crash or a hang (a connection that is not made in 5 s counts as away). /api/health
 * answers 200 from here with `backend: "not_reachable"`, so the container stays healthy and keeps the page up.
 */
import { request as httpRequest, Agent as HttpAgent, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest, Agent as HttpsAgent } from 'node:https';
import { HOST_FRAME, PAGE_FILES, callerOf, isOwner, pageFile, type HostPage, type HostRequest, type HostResponse } from './host';

export const PROXY_FRAME = 'backend-proxy@1';
/** A back end that has not taken the connection in this long is away. */
export const PROXY_CONNECT_MS = 5_000;
/** What a person's desktop is asked to learn whether it is open to them (cheap, read only, every desktop has it). */
export const PROXY_PROBE_PATH = '/api/shell/leave';
/** Page files anybody signed in gets (the plain pages are drawn with them too). */
const OPEN_FILES: readonly string[] = ['/axf.css'];
/** Headers about one hop only: never passed on (RFC 9110 §7.6.1). */
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

export interface BackendProxyOptions {
  /** the back end's address, as role.ts `backendUrl` gives it (http(s), host and port, no path) */
  backend: string;
  /** the page this process serves itself (files.ts), or none: then every path is passed on */
  page?: HostPage;
  env: (name: string) => string | undefined;
  /** how a page file goes out (main.ts packs long ones) */
  send(req: IncomingMessage, res: ServerResponse, r: HostResponse): void;
  log?: (line: string) => void;
  now?: () => number;
}

const cleanPath = (url: string | undefined): string => (String(url ?? '/').split('?')[0] ?? '').replace(/\/+$/, '') || '/';
const headersOf = (req: IncomingMessage): Record<string, string | undefined> => {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(req.headers)) out[k.toLowerCase()] = Array.isArray(v) ? v.join(',') : v;
  return out;
};
const onward = (h: IncomingHttpHeaders): Record<string, string | string[]> => {
  const out: Record<string, string | string[]> = {};
  // a header the connection names as its own is one hop's too
  const named = new Set(String(h.connection ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean));
  for (const [k, v] of Object.entries(h)) if (v !== undefined && !HOP.has(k) && !named.has(k)) out[k] = v;
  return out;
};

/** Is this path one of the page's own files (served here)? */
export function isPagePath(path: string): boolean {
  return (PAGE_FILES as readonly string[]).includes(path) || path.startsWith('/fonts/');
}

/** The plain answer when the back end is away: what happened and what to do. */
export function awayAnswer(why: string): HostResponse {
  return { status: 503, headers: { ...JSON_HEADERS }, body: `${JSON.stringify({ $axf: HOST_FRAME, ok: false, code: 'not_available', via: PROXY_FRAME, message: `The console's back end did not answer (${why}). Nothing was lost: everything is kept on axHub. Try again in a moment.` })}\n` };
}

export function createBackendProxy(o: BackendProxyOptions): { handle(req: IncomingMessage, res: ServerResponse): void; readonly backend: string } {
  const base = new URL(o.backend);
  const secure = base.protocol === 'https:';
  const agent = secure ? new HttpsAgent({ keepAlive: true }) : new HttpAgent({ keepAlive: true });
  const now = o.now ?? (() => Math.floor(Date.now() / 1000));
  const log = o.log ?? (() => undefined);
  let wasAway = false;
  const away = (e: Error) => { if (!wasAway) log(`the back end at ${base.host} did not answer: ${e.message}`); wasAway = true; };
  const back = () => { if (wasAway) log(`the back end at ${base.host} answers again`); wasAway = false; };

  /** One request to the back end: the same method, path, headers (one hop's aside); the body is handed in or piped. */
  function open(req: IncomingMessage, method: string, path: string, onAnswer: (up: IncomingMessage) => void, onError: (e: Error) => void): import('node:http').ClientRequest {
    const headers = onward(req.headers);
    if (method !== req.method) { delete headers['content-length']; delete headers['content-type']; }
    const up = (secure ? httpsRequest : httpRequest)({ protocol: base.protocol, hostname: base.hostname, port: base.port || (secure ? 443 : 80), method, path, headers, agent }, (answer) => { back(); onAnswer(answer); });
    let done = false;
    const fail = (e: Error) => { if (done) return; done = true; away(e); onError(e); };
    up.on('error', fail);
    // a back end that does not take the connection is away; once it has, an answer may take as long as it takes
    const timer = setTimeout(() => { up.destroy(new Error(`no connection in ${PROXY_CONNECT_MS / 1000} s`)); }, PROXY_CONNECT_MS);
    up.on('socket', (s) => { if (!s.connecting) clearTimeout(timer); else s.once('connect', () => clearTimeout(timer)); });
    up.on('close', () => clearTimeout(timer));
    up.on('response', () => { done = true; clearTimeout(timer); });
    return up;
  }

  /** Pass the request on, streamed both ways. */
  function pass(req: IncomingMessage, res: ServerResponse, fallback?: () => HostResponse): void {
    const up = open(req, req.method ?? 'GET', req.url ?? '/', (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.statusMessage, onward(answer.headers));
      // an event stream goes out line by line as it comes
      res.flushHeaders();
      res.socket?.setNoDelay(true);
      answer.pipe(res);
      answer.on('error', () => res.destroy());
    }, (e) => {
      if (res.headersSent) { res.destroy(); return; }
      o.send(req, res, fallback ? fallback() : awayAnswer(e.message));
    });
    // the browser went away: so does the call to the back end
    res.on('close', () => { if (!res.writableFinished) up.destroy(); });
    req.pipe(up);
  }

  /** Ask the back end and keep its whole answer (it decides whether the page is shown). */
  function ask(req: IncomingMessage, method: string, path: string): Promise<{ status: number; headers: Record<string, string | string[]>; body: Buffer } | Error> {
    return new Promise((done) => {
      const up = open(req, method, path, (answer) => {
        const chunks: Buffer[] = [];
        answer.on('data', (c: Buffer) => chunks.push(c));
        answer.on('end', () => done({ status: answer.statusCode ?? 502, headers: onward(answer.headers), body: Buffer.concat(chunks) }));
        answer.on('error', (e) => done(e));
      }, (e) => done(e));
      up.end();
    });
  }

  /** One of the page's own files, asked with GET or HEAD. */
  async function servePage(req: IncomingMessage, res: ServerResponse, path: string, page: HostPage): Promise<void> {
    req.resume();
    const local = pageFile(page, path);
    const hostReq: HostRequest = { method: req.method ?? 'GET', url: req.url ?? '/', headers: headersOf(req) };
    const caller = callerOf(hostReq, o.env, now());
    // nobody signed in, or a name not shipped: the back end says no the way it always does
    if (!caller || !local) { const r = await ask(req, req.method ?? 'GET', req.url ?? '/'); sendAsked(req, res, r); return; }
    if (isOwner(caller) || OPEN_FILES.includes(path) || path.startsWith('/fonts/')) { o.send(req, res, local); return; }
    // somebody else: the back end decides whether their desktop is open to them
    const r = await ask(req, 'GET', path === '/' ? (req.url ?? '/') : PROXY_PROBE_PATH);
    if (!(r instanceof Error) && r.status === 200) { o.send(req, res, local); return; }
    sendAsked(req, res, r);
  }

  function sendAsked(req: IncomingMessage, res: ServerResponse, r: Awaited<ReturnType<typeof ask>>): void {
    if (r instanceof Error) { o.send(req, res, awayAnswer(r.message)); return; }
    res.writeHead(r.status, r.headers);
    res.end(req.method === 'HEAD' ? undefined : r.body);
  }

  function handle(req: IncomingMessage, res: ServerResponse): void {
    const method = (req.method ?? 'GET').toUpperCase();
    const path = cleanPath(req.url);
    if (o.page && (method === 'GET' || method === 'HEAD') && isPagePath(path)) {
      void servePage(req, res, path, o.page).catch((e: Error) => { if (!res.headersSent) o.send(req, res, awayAnswer(e.message)); else res.destroy(); });
      return;
    }
    // the container's health check: this process is up even while the back end is away
    if (path === '/api/health') {
      pass(req, res, () => ({ status: 200, headers: { ...JSON_HEADERS }, body: `${JSON.stringify({ $axf: HOST_FRAME, ok: true, via: PROXY_FRAME, role: 'console', backend: 'not_reachable', database: 'not_available' })}\n` }));
      return;
    }
    pass(req, res);
  }

  return { handle, backend: base.origin };
}
