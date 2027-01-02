/**
 * The browser service (RunPod app, browser service core): one real Chromium per person, in a container of its own
 * on the internal network only, its picture sent live to the desktop and taps, typing and scrolling taken back.
 *
 *   PORT                    7320 (internal network only: the container publishes no port)
 *   AXF_CHROMIUM            the browser binary (/usr/bin/chromium)
 *   AXF_BROWSER_SECRET      shared with the Dev Console's host; without it no route answers (503)
 *   AXF_BROWSER_PROFILES    the profile root, one folder per person (/tmp/profiles, a tmpfs in the container)
 *   AXF_BROWSER_IDLE_MIN    minutes with nobody watching before a session sleeps (10)
 *   AXF_BROWSER_MAX         most sessions at once, over all people (2)
 *   AXF_BROWSER_MEM_MB      most memory of one browser's whole process group (1536)
 *   AXF_BROWSER_CPUS        most CPU of one browser's whole process group, in cores, over a minute (1.5)
 *
 * Routes (every one passes `owner(request)` first; the person it names is the only one the route acts for):
 *   GET  /health                 ok, and how many sessions run
 *   GET  /session                this person's session: state, address, watching, why it sleeps
 *   POST /session/start          starts the browser (one session at a time per person: a second start gives the same)
 *   POST /session/stop           ends it, and the browser with it
 *   POST /session/sleep          ends the browser, keeps where it was
 *   POST /session/wake           starts it again where it was
 *   GET  /session/stream         the live picture (multipart/x-mixed-replace JPEG, shows in an <img>)
 *   POST /session/input          { kind: tap | type | key | scroll | back | reload | goto, … } (stream.ts `Input`)
 *
 * Hooks for the next step (the walls), each one function in `ServiceOptions`:
 *   allowed(address)   before every navigation and every request the page makes (here: http, https, about:blank)
 *   owner(request)     on every route: who is asking, or null (here: the shared secret and the x-axf-person header)
 *   profileFor(person) the person's own profile folder (here: a plain folder removed on stop; next: encrypted)
 *
 * No process is ever left behind: see browser.ts (process groups, the pipe, the start sweep) and `installExitGuards`.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { endAllNow, launch, profileDirOf, removeProfile, sweep, usage, type Browser } from './browser';
import { CdpPipe, InputError, PageStream, STREAM_BOUNDARY, framePart, type Allowed, type Input } from './stream';

export const BROWSER_SERVICE_PORT = 7320;
export const IDLE_MS = 10 * 60 * 1000;
export const CPU_STRIKES = 3;

export type SessionState = 'starting' | 'running' | 'asleep';

export interface Clock { now(): number }

export interface ServiceOptions {
  binary: string;
  preArgs?: string[];
  profileRoot: string;
  clock?: Clock;
  idleMs?: number;
  maxSessions?: number;
  memBytes?: number;
  cpus?: number;
  /** The wall on addresses (next step: the site list and the internal addresses). */
  allowed?: Allowed;
  /** The person's profile folder (next step: an encrypted profile for that person only). */
  profileFor?: (person: string) => string;
  /** One line to the service's log: never a page's address or anything the person typed. */
  log?: (line: string) => void;
}

export interface SessionView {
  person: string;
  state: SessionState;
  address: string;
  watching: number;
  pid: number | null;
  since: number;
  sleptBecause: string | null;
}

interface Session {
  person: string;
  state: SessionState;
  browser: Browser | null;
  page: PageStream | null;
  address: string;
  since: number;
  lastWatched: number;
  sleptBecause: string | null;
  starting: Promise<Session> | null;
  cpu: { at: number; seconds: number; strikes: number } | null;
  ending: boolean;
}

export class ServiceError extends Error { constructor(public code: string, public status: number, message: string) { super(message); } }

/** http, https and about:blank only: the next step replaces this with the site list and the internal addresses. */
export const defaultAllowed: Allowed = (address) => {
  if (address === 'about:blank') return true;
  try { const u = new URL(address); return u.protocol === 'https:' || u.protocol === 'http:'; } catch { return false; }
};

export function createBrowserService(o: ServiceOptions) {
  const clock = o.clock ?? { now: () => Date.now() };
  const idleMs = o.idleMs ?? IDLE_MS;
  const maxSessions = o.maxSessions ?? 2;
  const memBytes = o.memBytes ?? 1536 * 1024 * 1024;
  const cpus = o.cpus ?? 1.5;
  const allowed = o.allowed ?? defaultAllowed;
  const profileFor = o.profileFor ?? ((p: string) => profileDirOf(o.profileRoot, p));
  const log = o.log ?? (() => {});
  const marker = randomBytes(6).toString('hex');
  const sessions = new Map<string, Session>();

  const view = (s: Session): SessionView => ({
    person: s.person, state: s.state, address: s.page?.address ?? s.address, watching: s.page?.watching ?? 0,
    pid: s.browser?.pid ?? null, since: s.since, sleptBecause: s.sleptBecause,
  });

  const running = () => [...sessions.values()].filter((s) => s.state !== 'asleep').length;

  async function bringUp(s: Session, address: string): Promise<Session> {
    const browser = launch({ binary: o.binary, preArgs: o.preArgs, profileDir: profileFor(s.person), marker });
    s.browser = browser;
    try {
      const cdp = new CdpPipe(browser.input, browser.output);
      s.page = await PageStream.open(cdp, { allowed });
      if (address && address !== 'about:blank') await s.page.goto(address).catch(() => {});
      s.state = 'running';
      s.since = clock.now();
      s.lastWatched = clock.now();
      s.sleptBecause = null;
      s.cpu = null;
      void browser.exited.then(() => { if (s.browser === browser && !s.ending) void putToSleep(s, 'browser_crashed'); });
      log(`session up (pid ${browser.pid})`);
      return s;
    } catch (e) {
      s.browser = null; s.page = null;
      await browser.end(500);
      throw new ServiceError('launch_failed', 502, `the browser did not start: ${(e as Error).message}`);
    }
  }

  async function endBrowser(s: Session) {
    const b = s.browser;
    s.ending = true;
    s.browser = null;
    s.page = null;
    if (b) await b.end();
    s.ending = false;
  }

  async function putToSleep(s: Session, why: string) {
    if (s.state === 'asleep') return;
    s.address = s.page?.address ?? s.address;
    s.state = 'asleep';
    s.sleptBecause = why;
    s.since = clock.now();
    await endBrowser(s);
    log(`session asleep (${why})`);
  }

  const api = {
    marker,

    /** Starts this person's session; a second start while one runs gives the same session, never a second browser. */
    async start(person: string): Promise<SessionView> {
      const had = sessions.get(person);
      if (had?.starting) return view(await had.starting);
      if (had && had.state === 'running') { had.lastWatched = clock.now(); return view(had); }
      if (had && had.state === 'asleep') return api.wake(person);
      if (running() >= maxSessions) throw new ServiceError('busy', 429, 'the most browsers at once are already open; try again when one is closed');
      const s: Session = { person, state: 'starting', browser: null, page: null, address: 'about:blank', since: clock.now(), lastWatched: clock.now(), sleptBecause: null, starting: null, cpu: null, ending: false };
      sessions.set(person, s);
      s.starting = bringUp(s, 'about:blank').finally(() => { s.starting = null; });
      try { return view(await s.starting); } catch (e) { sessions.delete(person); throw e; }
    },

    /** Ends this person's session and its browser; the profile folder goes with it (next step: kept encrypted). */
    async stop(person: string): Promise<{ stopped: boolean }> {
      const s = sessions.get(person);
      if (!s) return { stopped: false };
      if (s.starting) await s.starting.catch(() => {});
      sessions.delete(person);
      await endBrowser(s);
      removeProfile(profileFor(person));
      log('session stopped');
      return { stopped: true };
    },

    async sleep(person: string, why = 'asked'): Promise<SessionView> {
      const s = sessions.get(person);
      if (!s) throw new ServiceError('no_session', 404, 'there is no browser session; start one first');
      if (s.starting) await s.starting.catch(() => {});
      await putToSleep(s, why);
      return view(s);
    },

    async wake(person: string): Promise<SessionView> {
      const s = sessions.get(person);
      if (!s) return api.start(person);
      if (s.starting) return view(await s.starting);
      if (s.state === 'running') return view(s);
      if (running() >= maxSessions) throw new ServiceError('busy', 429, 'the most browsers at once are already open; try again when one is closed');
      s.state = 'starting';
      s.starting = bringUp(s, s.address).finally(() => { s.starting = null; });
      try { return view(await s.starting); } catch (e) { s.state = 'asleep'; s.sleptBecause = 'launch_failed'; throw e; }
    },

    state(person: string): SessionView | null {
      const s = sessions.get(person);
      return s ? view(s) : null;
    },

    /** Watches the live picture; a session asleep is woken first. Returns the remover. */
    async watch(person: string, onFrame: Parameters<PageStream['watch']>[0]): Promise<() => void> {
      let s = sessions.get(person);
      if (!s || s.state !== 'running') { await (s ? api.wake(person) : api.start(person)); s = sessions.get(person)!; }
      const page = s.page!;
      s.lastWatched = clock.now();
      const remove = page.watch(onFrame);
      return () => { remove(); s!.lastWatched = clock.now(); };
    },

    async input(person: string, i: Input): Promise<SessionView> {
      const s = sessions.get(person);
      if (!s || s.state !== 'running' || !s.page) throw new ServiceError('not_running', 409, 'the browser is not running; start or wake it first');
      s.lastWatched = clock.now();
      try { await s.page.input(i); } catch (e) {
        if (e instanceof InputError) throw new ServiceError(e.code, e.code === 'not_allowed' ? 403 : 400, e.message);
        throw new ServiceError('input_failed', 502, (e as Error).message);
      }
      return view(s);
    },

    /**
     * The sweep over sessions: a session nobody has watched for the idle time sleeps, and a browser over its memory
     * or CPU budget is ended (it sleeps, saying why). Runs every 30 s in the service; the test calls it with a
     * made-up clock.
     */
    async tick(): Promise<void> {
      const now = clock.now();
      for (const s of [...sessions.values()]) {
        if (s.state !== 'running' || !s.browser) continue;
        if ((s.page?.watching ?? 0) === 0 && now - s.lastWatched >= idleMs) { await putToSleep(s, 'nobody_watching'); continue; }
        const u = usage(s.browser.pgid);
        if (u.rssBytes > memBytes) { await putToSleep(s, 'over_memory'); continue; }
        const wall = Date.now() / 1000;
        if (s.cpu) {
          const used = (u.cpuSeconds - s.cpu.seconds) / Math.max(0.001, wall - s.cpu.at);
          s.cpu.strikes = used > cpus ? s.cpu.strikes + 1 : 0;
          if (s.cpu.strikes >= CPU_STRIKES) { await putToSleep(s, 'over_cpu'); continue; }
          s.cpu.at = wall; s.cpu.seconds = u.cpuSeconds;
        } else s.cpu = { at: wall, seconds: u.cpuSeconds, strikes: 0 };
      }
    },

    /** Ends every session and every browser (the service's own stop). */
    async shutdown(): Promise<void> {
      await Promise.all([...sessions.keys()].map((p) => api.stop(p)));
    },

    /** Ends every leftover browser from an earlier run (at start). */
    async sweepLeftovers(): Promise<number[]> {
      return sweep(o.binary);
    },

    count(): number { return sessions.size; },

    /** The running page of a person's session, or null: for the next steps' commands (read the page) and the test. */
    pageOf(person: string): PageStream | null {
      const s = sessions.get(person);
      return s?.state === 'running' ? s.page : null;
    },
  };
  return api;
}

export type BrowserService = ReturnType<typeof createBrowserService>;

// ---- HTTP ---------------------------------------------------------------------------------------------------------

/** Who is asking, or null. The next step replaces it (owner only). */
export type Owner = (req: IncomingMessage) => string | null | Promise<string | null>;

/** The shared secret (Bearer) and the person named in `x-axf-person`. */
export function secretOwner(secret: string): Owner {
  const want = Buffer.from(`Bearer ${secret}`);
  return (req) => {
    const got = Buffer.from(String(req.headers.authorization ?? ''));
    if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
    const person = String(req.headers['x-axf-person'] ?? '').trim();
    return /^[A-Za-z0-9_.@-]{1,80}$/.test(person) ? person : null;
  };
}

const MAX_JSON = 16 * 1024;

async function jsonOf(req: IncomingMessage): Promise<any> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const c of req) { n += (c as Buffer).length; if (n > MAX_JSON) throw new ServiceError('too_big', 413, 'that request is too big'); parts.push(c as Buffer); }
  const text = Buffer.concat(parts).toString('utf8').trim();
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw new ServiceError('bad_json', 400, 'that request is not JSON'); }
}

function send(res: ServerResponse, status: number, body: unknown) {
  if (res.headersSent) { res.end(); return; }
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** One HTTP request through the service. Exported so the test serves the same thing on a port of its own. */
export function httpHandler(service: BrowserService, owner: Owner) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://browser');
    const method = String(req.method ?? 'GET').toUpperCase();
    try {
      const person = await owner(req);
      if (!person) throw new ServiceError('not_owner', 401, 'who is asking is not known here');
      const route = `${method} ${url.pathname}`;
      switch (route) {
        case 'GET /health': return send(res, 200, { ok: true, sessions: service.count() });
        case 'GET /session': return send(res, 200, { session: service.state(person) });
        case 'POST /session/start': return send(res, 200, { session: await service.start(person) });
        case 'POST /session/stop': return send(res, 200, await service.stop(person));
        case 'POST /session/sleep': return send(res, 200, { session: await service.sleep(person) });
        case 'POST /session/wake': return send(res, 200, { session: await service.wake(person) });
        case 'POST /session/input': return send(res, 200, { session: await service.input(person, await jsonOf(req)) });
        case 'GET /session/stream': {
          let blocked = false;
          const stop = await service.watch(person, (f) => {
            if (blocked) return; // the desktop has not taken the last frame: skip this one (backpressure)
            if (!res.write(framePart(f))) { blocked = true; res.once('drain', () => { blocked = false; }); }
          });
          res.writeHead(200, { 'content-type': `multipart/x-mixed-replace; boundary=${STREAM_BOUNDARY}`, 'cache-control': 'no-store', connection: 'close' });
          req.on('close', stop);
          res.on('close', stop);
          return;
        }
        default: throw new ServiceError('not_found', 404, 'there is no such route');
      }
    } catch (e) {
      if (e instanceof ServiceError) return send(res, e.status, { error: { code: e.code, message: e.message } });
      return send(res, 500, { error: { code: 'failed', message: 'the browser service failed; try again' } });
    }
  };
}

// ---- the process ----------------------------------------------------------------------------------------------------

/** Ends every browser when this process ends, however it ends (short of SIGKILL: then the pipe does it). */
export function installExitGuards(service: BrowserService, log: (l: string) => void) {
  let down = false;
  const quit = (why: string, code: number) => {
    if (down) return; down = true;
    log(`stopping (${why})`);
    void service.shutdown().finally(() => { endAllNow(); process.exit(code); });
    setTimeout(() => { endAllNow(); process.exit(code); }, 8000).unref();
  };
  process.on('SIGTERM', () => quit('SIGTERM', 0));
  process.on('SIGINT', () => quit('SIGINT', 0));
  process.on('SIGHUP', () => quit('SIGHUP', 0));
  process.on('uncaughtException', (e) => { log(`crashed: ${e?.message}`); quit('crash', 1); });
  process.on('unhandledRejection', (e) => { log(`crashed: ${(e as Error)?.message}`); quit('crash', 1); });
  process.on('exit', () => endAllNow());
}

export async function main(env = process.env) {
  const log = (line: string) => console.log(`[axf-browser] ${new Date().toISOString()} ${line}`);
  const secret = String(env.AXF_BROWSER_SECRET ?? '');
  const binary = String(env.AXF_CHROMIUM ?? '/usr/bin/chromium');
  const service = createBrowserService({
    binary,
    profileRoot: String(env.AXF_BROWSER_PROFILES ?? '/tmp/profiles'),
    idleMs: Number(env.AXF_BROWSER_IDLE_MIN ?? 10) * 60 * 1000,
    maxSessions: Number(env.AXF_BROWSER_MAX ?? 2),
    memBytes: Number(env.AXF_BROWSER_MEM_MB ?? 1536) * 1024 * 1024,
    cpus: Number(env.AXF_BROWSER_CPUS ?? 1.5),
    log,
  });
  installExitGuards(service, log);
  const swept = await service.sweepLeftovers();
  if (swept.length) log(`ended ${swept.length} leftover browser group(s) from an earlier run`);
  const owner: Owner = secret.length >= 32 ? secretOwner(secret) : () => null;
  if (secret.length < 32) log('AXF_BROWSER_SECRET is missing or shorter than 32 characters: no route will answer');
  const handler = httpHandler(service, owner);
  const server = createServer((req, res) => {
    if (secret.length < 32) return send(res, 503, { error: { code: 'not_set_up', message: 'the browser service has no secret set' } });
    void handler(req, res);
  });
  const timer = setInterval(() => { void service.tick().catch((e) => log(`tick failed: ${e.message}`)); }, 30_000);
  timer.unref();
  const port = Number(env.PORT ?? BROWSER_SERVICE_PORT);
  server.listen(port, String(env.HOST ?? '0.0.0.0'), () => log(`listening on ${port} (internal network only)`));
  return { server, service };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) void main();
