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
 *   AXF_BROWSER_SITES       more sites on the list, besides runpod.io and everything under it (policy.ts)
 *   AXF_BROWSER_INTERNAL_NAMES  more names of the internal network to refuse (one-label names always are)
 *   AXF_BROWSER_OWNER       the owner's person id; empty = any pass with the owner role (auth.ts)
 *   AXF_BROWSER_KEY_URL     where the host hands over the profile key from axHub's secret store (profile.ts)
 *   AXF_BROWSER_VAULT_URL   where the host keeps the sealed profiles on axHub (profile.ts `hostVault`); none = not kept
 *
 * Routes (every one passes `owner(request)` first, auth.ts: the host's secret and a live pass of the console's owner;
 * the person it names is the only one the route acts for):
 *   GET  /health                 ok, and how many sessions run
 *   GET  /session                this person's session: state, address, watching, why it sleeps
 *   POST /session/start          starts the browser (one session at a time per person: a second start gives the same)
 *   POST /session/stop           ends it, and the browser with it (the sign-in stays sealed)
 *   POST /session/forget         Sign out and forget: ends it and wipes the profile, sealed copy and all
 *   POST /session/handback       Brett hands the window back after a human check (state needs_brett → running)
 *   POST /session/sleep          ends the browser, keeps where it was
 *   POST /session/wake           starts it again where it was
 *   GET  /session/stream         the live picture (multipart/x-mixed-replace JPEG, shows in an <img>)
 *   POST /session/input          { kind: tap | type | key | scroll | back | reload | goto, … } (stream.ts `Input`)
 *   GET  /page/read              the page as words and what can be pressed, through the page reader (actions.ts)
 *   GET  /page/where             the page's address and title (through the reader)
 *   POST /page/locate            { name }: where a named thing is (for the highlight before a press)
 *   POST /page/press             { name, yes? }: presses it; a Brett-only field never, a thing that needs a yes only with yes
 *   POST /page/type              { name, text }: types into a named field; a Brett-only field is refused
 *   POST /page/scroll            { dy }
 *   POST /page/back
 *
 * The walls (this service's defaults; each can be given in `ServiceOptions`):
 *   policy / allowed   the site list and the internal addresses, before every navigation and every request the page
 *                      makes, and the wall proxy every connection of the browser goes through (policy.ts)
 *   owner(request)     on every route and the live picture: the console's signed-in owner only (auth.ts)
 *   profiles           the person's sign-in, sealed (encrypted) when the browser ends, with Sign out and forget
 *   needs Brett        a human check or a site refusing this browser hands the window to Brett: state needs_brett,
 *                      Claude's input refused, nothing got around (policy.ts `humanCheckOf`)
 *
 * No process is ever left behind: see browser.ts (process groups, the pipe, the start sweep) and `installExitGuards`.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { AuthError, ownerOnly, type Actor, type Who } from './auth';
import { endAllNow, launch, sweep, usage, type Browser } from './browser';
import { createPolicy, humanCheckOf, proxyArgs, sitesFromEnv, startWallProxy, type HandOver, type Policy, type WallProxy } from './policy';
import { ActionError, cdpAccess, createActions, type Blocked, type PageAccess } from './actions';
import { createProfiles, hostVault, keyFromHost, type ProfileState, type Profiles } from './profile';
import { CdpPipe, InputError, PageStream, STREAM_BOUNDARY, framePart, type Allowed, type Input } from './stream';

export const BROWSER_SERVICE_PORT = 7320;
export const IDLE_MS = 10 * 60 * 1000;
export const CPU_STRIKES = 3;

/** `needs_brett`: the site asks for a human check or refuses this browser; the window is Brett's until he hands it back. */
export type SessionState = 'starting' | 'running' | 'needs_brett' | 'asleep';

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
  /** The walls on addresses: the site list and the internal addresses (policy.ts; `createPolicy()` when not given). */
  policy?: Policy;
  /** The check before every navigation and request (the policy's `allowed` when not given). */
  allowed?: Allowed;
  /** Every connection of the browser through the policy's wall proxy (on). */
  wallProxy?: boolean;
  /** The people's profiles (profile.ts; plain folders under `profileRoot`, nothing kept, when not given). */
  profiles?: Profiles;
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
  /** Set while the window is Brett's: what the site asks and what it means. */
  needsBrett: (HandOver & { since: number }) | null;
  /** Whether the sign-in is kept sealed, and why not. */
  profile: ProfileState;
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
  proxy: WallProxy | null;
  needsBrett: (HandOver & { since: number }) | null;
  inspecting: Promise<void>;
}

const live = (s: Session) => s.state === 'running' || s.state === 'needs_brett';

/** What the page says, read for the human check: its address, title and the start of its words. */
const WORDS = `JSON.stringify({ url: location.href, title: document.title, text: ((document.body && document.body.innerText) || '').slice(0, 4000) })`;

export class ServiceError extends Error { constructor(public code: string, public status: number, message: string) { super(message); } }

/** http, https and about:blank, nothing else: the core's open wall, for the core's tests only (the service uses the policy). */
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
  const policy = o.policy ?? createPolicy();
  const allowed = o.allowed ?? policy.allowed;
  const wallProxy = o.wallProxy ?? true;
  const profiles = o.profiles ?? createProfiles({ root: o.profileRoot });
  const log = o.log ?? (() => {});
  const marker = randomBytes(6).toString('hex');
  const sessions = new Map<string, Session>();

  const view = (s: Session): SessionView => ({
    person: s.person, state: s.state, address: s.page?.address ?? s.address, watching: s.page?.watching ?? 0,
    pid: s.browser?.pid ?? null, since: s.since, sleptBecause: s.sleptBecause,
    needsBrett: s.needsBrett, profile: profiles.state(s.person),
  });

  const running = () => [...sessions.values()].filter((s) => s.state !== 'asleep').length;

  /** The window goes to Brett: nothing more is done on the page for him until he hands it back. */
  function handOver(s: Session, h: HandOver) {
    if (s.state === 'asleep' || s.needsBrett) return;
    s.needsBrett = { ...h, since: clock.now() };
    if (s.state === 'running') s.state = 'needs_brett';
    log(`session needs Brett (${h.kind})`);
  }

  function handBack(s: Session) {
    if (!s.needsBrett) return;
    s.needsBrett = null;
    if (s.state === 'needs_brett') s.state = 'running';
    log('session handed back');
  }

  /** Reads the page's words and hands the window to Brett when it is a human check or a refusal; never acts on it. */
  function inspect(s: Session, page: PageStream, sid: string | undefined) {
    s.inspecting = s.inspecting.then(async () => {
      if (s.page !== page || !sid) return;
      let words: unknown = null;
      try {
        const r = await page.cdp.send<{ result?: { value?: string } }>('Runtime.evaluate', { expression: WORDS, returnByValue: true }, sid, 5000);
        words = r?.result?.value ? JSON.parse(String(r.result.value)) : null;
      } catch { return; }
      if (s.page !== page) return;
      const h = humanCheckOf(words as any);
      if (h) handOver(s, h);
      else if (s.needsBrett && words) handBack(s);
    });
  }

  async function bringUp(s: Session, address: string): Promise<Session> {
    const opened = await profiles.open(s.person);
    const proxy = wallProxy ? await startWallProxy(policy, { onRefused: (why) => log(`connection refused (${why})`) }) : null;
    let browser: Browser;
    try {
      browser = launch({ binary: o.binary, preArgs: o.preArgs, profileDir: opened.dir, marker, extraArgs: proxy ? proxyArgs(proxy.port) : [] });
    } catch (e) { await proxy?.close(); throw e; }
    s.browser = browser;
    s.proxy = proxy;
    s.needsBrett = null;
    // every request's check is this session's: a request to a human-check provider hands the window to Brett
    const sessionAllowed: Allowed = async (a) => {
      const ok = await allowed(a);
      if (policy.isCheckProvider(a)) handOver(s, { kind: 'human_check', says: 'The site asks for a human check. Brett has the window; nothing is done on the page until he has answered it himself.' });
      return ok;
    };
    try {
      const cdp = new CdpPipe(browser.input, browser.output);
      const page = await PageStream.open(cdp, { allowed: sessionAllowed });
      s.page = page;
      cdp.on('Page.frameNavigated', (p, sid) => { if (!p.frame?.parentId) inspect(s, page, sid); });
      cdp.on('Page.loadEventFired', (_p, sid) => inspect(s, page, sid));
      if (address && address !== 'about:blank') await s.page.goto(address).catch(() => {});
      s.state = s.needsBrett ? 'needs_brett' : 'running';
      s.since = clock.now();
      s.lastWatched = clock.now();
      s.sleptBecause = null;
      s.cpu = null;
      void browser.exited.then(() => { if (s.browser === browser && !s.ending) void putToSleep(s, 'browser_crashed'); });
      log(`session up (pid ${browser.pid})`);
      return s;
    } catch (e) {
      s.browser = null; s.page = null; s.proxy = null;
      await browser.end(500);
      await proxy?.close();
      throw new ServiceError('launch_failed', 502, `the browser did not start: ${(e as Error).message}`);
    }
  }

  async function endBrowser(s: Session) {
    const b = s.browser;
    const proxy = s.proxy;
    s.ending = true;
    s.browser = null;
    s.page = null;
    s.proxy = null;
    if (b) await b.end();
    await proxy?.close();
    s.ending = false;
  }

  async function putToSleep(s: Session, why: string) {
    if (s.state === 'asleep') return;
    s.address = s.page?.address ?? s.address;
    s.state = 'asleep';
    s.sleptBecause = why;
    s.since = clock.now();
    s.needsBrett = null;
    await endBrowser(s);
    await profiles.seal(s.person).catch(() => profiles.wipe(s.person));
    log(`session asleep (${why})`);
  }

  /** The page actions (read, press, type …): only on a running page, never while the window is Brett's. */
  const actions = createActions({
    log,
    accessOf(person): PageAccess | Blocked {
      const s = sessions.get(person);
      if (!s || !live(s) || !s.page) return 'not_running';
      if (s.state === 'needs_brett') return 'needs_brett';
      s.lastWatched = clock.now();
      return cdpAccess(s.page);
    },
  });

  const api = {
    marker,

    /** What Claude can do on the page, by name, through the page reader (actions.ts). */
    actions,

    /** Starts this person's session; a second start while one runs gives the same session, never a second browser. */
    async start(person: string): Promise<SessionView> {
      const had = sessions.get(person);
      if (had?.starting) return view(await had.starting);
      if (had && live(had)) { had.lastWatched = clock.now(); return view(had); }
      if (had && had.state === 'asleep') return api.wake(person);
      if (running() >= maxSessions) throw new ServiceError('busy', 429, 'the most browsers at once are already open; try again when one is closed');
      const s: Session = { person, state: 'starting', browser: null, page: null, address: 'about:blank', since: clock.now(), lastWatched: clock.now(), sleptBecause: null, starting: null, cpu: null, ending: false, proxy: null, needsBrett: null, inspecting: Promise.resolve() };
      sessions.set(person, s);
      s.starting = bringUp(s, 'about:blank').finally(() => { s.starting = null; });
      try { return view(await s.starting); } catch (e) { sessions.delete(person); throw e; }
    },

    /** Ends this person's session and its browser; the sign-in is sealed (when it can be kept), the plain folder goes. */
    async stop(person: string): Promise<{ stopped: boolean }> {
      const s = sessions.get(person);
      if (!s) return { stopped: false };
      if (s.starting) await s.starting.catch(() => {});
      sessions.delete(person);
      const wasUp = !!s.browser;
      await endBrowser(s);
      if (wasUp) await profiles.seal(person).catch(() => {});
      profiles.wipe(person);
      log('session stopped');
      return { stopped: true };
    },

    /** Sign out and forget: ends the session and wipes the profile, the sealed sign-in included. Nothing is left. */
    async forget(person: string): Promise<{ forgotten: true }> {
      const s = sessions.get(person);
      if (s) {
        if (s.starting) await s.starting.catch(() => {});
        sessions.delete(person);
        await endBrowser(s);
      }
      await profiles.forget(person);
      log('signed out and forgotten');
      return { forgotten: true };
    },

    /** Brett hands the window back after answering a human check himself. */
    handBack(person: string): SessionView {
      const s = sessions.get(person);
      if (!s) throw new ServiceError('no_session', 404, 'there is no browser session; start one first');
      handBack(s);
      return view(s);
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
      if (live(s)) return view(s);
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
      if (!s || !live(s)) { await (s ? api.wake(person) : api.start(person)); s = sessions.get(person)!; }
      const page = s.page!;
      s.lastWatched = clock.now();
      const remove = page.watch(onFrame);
      return () => { remove(); s!.lastWatched = clock.now(); };
    },

    /** One piece of input. While the window is Brett's (needs_brett), only his own input goes through, never Claude's. */
    async input(person: string, i: Input, actor: Actor = 'owner'): Promise<SessionView> {
      const s = sessions.get(person);
      if (!s || !live(s) || !s.page) throw new ServiceError('not_running', 409, 'the browser is not running; start or wake it first');
      if (s.state === 'needs_brett' && actor !== 'owner') throw new ServiceError('needs_brett', 409, 'the site asks for a person: Brett has the window until he hands it back');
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
        if (!live(s) || !s.browser) continue;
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

    /** Wipes plain profile folders a killed service left (at start; the sealed sign-ins are what is kept). */
    sweepProfiles(): number { return profiles.sweepPlain(); },

    /** The policy the service runs with (the site list; for the host's settings and the test). */
    policy,

    count(): number { return sessions.size; },

    /**
     * The running page of a person's session, or null: for the next steps' commands (read the page) and the test.
     * Null while the window is Brett's (needs_brett): Claude's commands do nothing on a human check.
     */
    pageOf(person: string): PageStream | null {
      const s = sessions.get(person);
      return s?.state === 'running' ? s.page : null;
    },
  };
  return api;
}

export type BrowserService = ReturnType<typeof createBrowserService>;

// ---- HTTP ---------------------------------------------------------------------------------------------------------

/** Who is asking: a person (acting as themselves), a Who, or null; it may throw AuthError (auth.ts `ownerOnly`). */
export type Owner = (req: IncomingMessage) => string | Who | null | Promise<string | Who | null>;

/** The shared secret (Bearer) and the person named in `x-axf-person`: the core's, for its tests (the service uses `ownerOnly`). */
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
      const got = await owner(req);
      if (!got) throw new ServiceError('not_owner', 401, 'who is asking is not known here');
      const who: Who = typeof got === 'string' ? { person: got, actor: 'owner', until: Infinity } : got;
      const person = who.person;
      const route = `${method} ${url.pathname}`;
      switch (route) {
        case 'GET /health': return send(res, 200, { ok: true, sessions: service.count() });
        case 'GET /session': return send(res, 200, { session: service.state(person) });
        case 'POST /session/start': return send(res, 200, { session: await service.start(person) });
        case 'POST /session/stop': return send(res, 200, await service.stop(person));
        case 'POST /session/forget': return send(res, 200, await service.forget(person));
        case 'POST /session/handback': {
          if (who.actor !== 'owner') throw new ServiceError('not_owner', 403, 'only Brett hands the window back');
          return send(res, 200, { session: service.handBack(person) });
        }
        case 'POST /session/sleep': return send(res, 200, { session: await service.sleep(person) });
        case 'POST /session/wake': return send(res, 200, { session: await service.wake(person) });
        case 'POST /session/input': return send(res, 200, { session: await service.input(person, await jsonOf(req), who.actor) });
        case 'GET /page/read': { const r = await service.actions.read(person); return send(res, 200, { ...r, session: service.state(person) }); }
        case 'GET /page/where': return send(res, 200, { ...(await service.actions.where(person)), session: service.state(person) });
        case 'POST /page/locate': { const b = await jsonOf(req); return send(res, 200, { found: await service.actions.locate(person, String(b?.name ?? '')), session: service.state(person) }); }
        case 'POST /page/press': { const b = await jsonOf(req); return send(res, 200, { ...(await service.actions.press(person, String(b?.name ?? ''), { yes: b?.yes === true })), session: service.state(person) }); }
        case 'POST /page/type': { const b = await jsonOf(req); return send(res, 200, { ...(await service.actions.type(person, String(b?.name ?? ''), String(b?.text ?? ''))), session: service.state(person) }); }
        case 'POST /page/scroll': { const b = await jsonOf(req); return send(res, 200, { ...(await service.actions.scroll(person, Number(b?.dy))), session: service.state(person) }); }
        case 'POST /page/back': return send(res, 200, { ...(await service.actions.back(person)), session: service.state(person) });
        case 'GET /session/stream': {
          let blocked = false;
          let headed = false;
          const head = () => { if (!headed) { headed = true; res.writeHead(200, { 'content-type': `multipart/x-mixed-replace; boundary=${STREAM_BOUNDARY}`, 'cache-control': 'no-store', connection: 'close' }); } };
          // the head goes before any frame: watching hands over the last frame at once (a second look, a reconnect)
          const stop = await service.watch(person, (f) => {
            if (blocked) return; // the desktop has not taken the last frame: skip this one (backpressure)
            head();
            if (!res.write(framePart(f))) { blocked = true; res.once('drain', () => { blocked = false; }); }
          });
          head();
          // the picture ends when its pass runs out: the desktop asks again with a fresh one
          const left = who.until - Date.now();
          const out = Number.isFinite(left) ? setTimeout(() => res.end(), Math.max(0, left)) : null;
          const done = () => { if (out) clearTimeout(out); stop(); };
          req.on('close', done);
          res.on('close', done);
          return;
        }
        default: throw new ServiceError('not_found', 404, 'there is no such route');
      }
    } catch (e) {
      if (e instanceof AuthError) return send(res, e.status, { error: { code: e.code, message: e.message } });
      if (e instanceof ServiceError) return send(res, e.status, { error: { code: e.code, message: e.message } });
      if (e instanceof ActionError) return send(res, e.status, { error: { code: e.code, message: e.message, ...e.more } });
      if (e instanceof InputError) return send(res, e.code === 'not_allowed' ? 403 : 400, { error: { code: e.code, message: e.message } });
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
  const profileRoot = String(env.AXF_BROWSER_PROFILES ?? '/tmp/profiles');
  const policy = createPolicy({ sites: sitesFromEnv(env), internalNames: String(env.AXF_BROWSER_INTERNAL_NAMES ?? '').split(/[\s,]+/).filter(Boolean) });
  const vaultUrl = String(env.AXF_BROWSER_VAULT_URL ?? '');
  const keyUrl = String(env.AXF_BROWSER_KEY_URL ?? '');
  const profiles = createProfiles({ root: profileRoot, vault: vaultUrl && secret ? hostVault(vaultUrl, secret) : null, key: keyFromHost(keyUrl, secret), log });
  if (!keyUrl) log('AXF_BROWSER_KEY_URL is not set: no profile key from axHub, so sign-ins are not kept');
  if (!vaultUrl) log('AXF_BROWSER_VAULT_URL is not set: no vault on axHub, so sign-ins are not kept');
  const service = createBrowserService({
    binary,
    profileRoot,
    policy,
    profiles,
    idleMs: Number(env.AXF_BROWSER_IDLE_MIN ?? 10) * 60 * 1000,
    maxSessions: Number(env.AXF_BROWSER_MAX ?? 2),
    memBytes: Number(env.AXF_BROWSER_MEM_MB ?? 1536) * 1024 * 1024,
    cpus: Number(env.AXF_BROWSER_CPUS ?? 1.5),
    log,
  });
  installExitGuards(service, log);
  const swept = await service.sweepLeftovers();
  if (swept.length) log(`ended ${swept.length} leftover browser group(s) from an earlier run`);
  const wiped = service.sweepProfiles();
  if (wiped) log(`wiped ${wiped} plain profile folder(s) left from an earlier run`);
  const owner: Owner = secret.length >= 32 ? ownerOnly({ secret, owner: String(env.AXF_BROWSER_OWNER ?? '') }) : () => null;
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
