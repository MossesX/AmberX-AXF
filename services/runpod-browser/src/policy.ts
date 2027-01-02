/**
 * The walls of the browser service (RunPod app): which addresses the browser may open, and when a site asks for a
 * person.
 *
 *   site list         only the sites on the list open: runpod.io and everything under it (its console, docs and
 *                     sign-in pages) by default, more through `AXF_BROWSER_SITES`. https only, port 443 only, no
 *                     user or password in the address.
 *   internal          never the server's own internal addresses: private, loopback, link-local, carrier-grade NAT,
 *                     multicast, reserved and cloud metadata addresses (IPv4 and IPv6, IPv4 inside IPv6 too) and the
 *                     internal network's names (one-label names like container names, .internal, .local, .localhost…).
 *                     A name is looked up and every address it gives must be outside; an IP written in the address
 *                     is refused outright (no site on the list is reached that way).
 *   two walls         `allowed(address)` runs before every navigation and every request the page makes (stream.ts,
 *                     Fetch.requestPaused: a redirect is a new request and is checked again). Under it, every
 *                     connection the browser makes goes through `startWallProxy`: a CONNECT proxy on loopback that
 *                     looks the name up itself, checks every address and connects to the address it checked (so a
 *                     name that changes between the check and the connection, DNS rebinding, still cannot reach
 *                     inside). Chromium is started with every connection through it, loopback included.
 *   needs Brett       `humanCheckOf(page)` reads a page's title and words and says when the site asks for a human
 *                     check or refuses this kind of browser. The service then hands the window to Brett and stops
 *                     acting. Nothing here hides the browser, changes how it presents itself or solves a check.
 */
import { lookup } from 'node:dns/promises';
import { connect as netConnect, createServer, isIP, type Server, type Socket } from 'node:net';

/** runpod.io and everything under it: www, console, docs, the sign-in pages, its API. */
export const DEFAULT_SITES = ['runpod.io', '*.runpod.io'];

/**
 * Human-check providers a listed site may load a check from. They are opened (the check must load for Brett to
 * answer it) and their request is what tells the service to hand the window over. They pass the internal wall
 * like every other address. An entry with a path covers only that path.
 */
export const CHECK_PROVIDERS = [
  'challenges.cloudflare.com',
  'hcaptcha.com', '*.hcaptcha.com',
  'www.google.com/recaptcha/', 'www.gstatic.com/recaptcha/', 'www.recaptcha.net/recaptcha/',
  '*.arkoselabs.com', '*.funcaptcha.com',
];

/** Name endings that are the internal network's, never a public site. */
const INTERNAL_SUFFIXES = ['localhost', 'local', 'internal', 'intranet', 'lan', 'home', 'corp', 'localdomain', 'home.arpa', 'in-addr.arpa', 'ip6.arpa', 'svc', 'cluster.local'];

export type Verdict =
  | { ok: true; host: string; port: number; addresses: string[]; checkProvider: boolean }
  | { ok: false; why: 'bad_address' | 'not_https' | 'has_credentials' | 'bad_port' | 'ip_literal' | 'internal_name' | 'not_listed' | 'no_such_name' | 'internal_address' };

export type Resolve = (host: string) => Promise<string[]>;

export interface PolicyOptions {
  /** The site list (DEFAULT_SITES). `name` matches that name only, `*.name` every name under it. */
  sites?: string[];
  /** Check providers opened for a human check (CHECK_PROVIDERS). */
  checkProviders?: string[];
  /** More internal names (the internal network's container names), refused even if they had a dot. */
  internalNames?: string[];
  /** Looks a name up (the system resolver, every address). The test gives made-up answers. */
  resolve?: Resolve;
  /** How long one look-up answer is kept for `allowed()` (the proxy always looks up afresh). 30 s. */
  cacheMs?: number;
}

// ---- addresses ------------------------------------------------------------------------------------------------------

function v4Int(ip: string): number | null {
  const p = ip.split('.');
  if (p.length !== 4) return null;
  let n = 0;
  for (const s of p) { if (!/^\d{1,3}$/.test(s) || Number(s) > 255) return null; n = n * 256 + Number(s); }
  return n >>> 0;
}

const V4_INTERNAL: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];

function inV4(n: number, base: string, bits: number): boolean {
  const b = v4Int(base)!;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return ((n & mask) >>> 0) === ((b & mask) >>> 0);
}

/** The 8 groups of an IPv6 address (IPv4 tail folded in), or null. */
function v6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  const lastColon = s.lastIndexOf(':');
  if (s.slice(lastColon + 1).includes('.')) {
    // an IPv4 tail (::ffff:10.0.0.1): written as its two groups
    const n = v4Int(s.slice(lastColon + 1));
    if (n === null) return null;
    s = `${s.slice(0, lastColon + 1)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const part = (h: string) => (h ? h.split(':') : []);
  const head = part(halves[0]);
  const rest = halves.length === 2 ? part(halves[1]) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array(fill).fill('0'), ...rest].map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  if (groups.length !== 8 || groups.some((g) => Number.isNaN(g))) return null;
  return groups;
}

/** True for any address that is not a public one: everything the server's own network could answer on. */
export function isInternalAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) {
    const n = v4Int(ip)!;
    return V4_INTERNAL.some(([b, bits]) => inV4(n, b, bits));
  }
  if (kind !== 6) return true; // not an address at all: never trusted
  const g = v6Groups(ip);
  if (!g) return true;
  const v4of = (hi: number, lo: number) => `${hi >>> 8}.${hi & 0xff}.${lo >>> 8}.${lo & 0xff}`;
  // ::, ::1, IPv4-compatible (::a.b.c.d) and IPv4-mapped (::ffff:a.b.c.d): the IPv4 inside decides (0/8 covers ::, ::1)
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0 || g[5] === 0xffff)) return isInternalAddress(v4of(g[6], g[7]));
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isInternalAddress(v4of(g[6], g[7])); // NAT64
  if (g[0] === 0x2002) return isInternalAddress(v4of(g[1], g[2])); // 6to4
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo: reaches whatever it wraps
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true; // documentation
  if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // discard
  if ((g[0] & 0xfe00) === 0xfc00) return true; // unique local fc00::/7 (AWS metadata fd00:ec2::254 is in it)
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true; // link-local, site-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  return false;
}

function normHost(host: string): string {
  let h = host.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  while (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

/** True for a name of the internal network: one label (container names), or an internal ending, or one given. */
export function isInternalName(host: string, extra: string[] = []): boolean {
  const h = normHost(host);
  if (!h || !h.includes('.')) return true;
  if (extra.some((n) => normHost(n) === h)) return true;
  return INTERNAL_SUFFIXES.some((s) => h === s || h.endsWith(`.${s}`));
}

interface Entry { host: string; any: boolean; path: string }

function entriesOf(list: string[]): Entry[] {
  return list.map((raw) => {
    const s = raw.trim().toLowerCase();
    const slash = s.indexOf('/');
    const hostPart = slash >= 0 ? s.slice(0, slash) : s;
    const path = slash >= 0 ? s.slice(slash) : '';
    const any = hostPart.startsWith('*.');
    return { host: normHost(any ? hostPart.slice(2) : hostPart), any, path };
  }).filter((e) => e.host.includes('.'));
}

function hostMatches(e: Entry, host: string): boolean {
  return e.any ? host.endsWith(`.${e.host}`) : host === e.host;
}

function listed(entries: Entry[], host: string, path: string | null): boolean {
  // path null: a connection (the proxy sees only the host), so a path-scoped entry covers its host
  return entries.some((e) => hostMatches(e, host) && (path === null || !e.path || path.startsWith(e.path)));
}

/** The site list from the environment: DEFAULT_SITES plus `AXF_BROWSER_SITES` (names, commas or spaces between). */
export function sitesFromEnv(env = process.env): string[] {
  const more = String(env.AXF_BROWSER_SITES ?? '').split(/[\s,]+/).filter(Boolean);
  return [...DEFAULT_SITES, ...more];
}

const systemResolve: Resolve = async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

// ---- the policy ---------------------------------------------------------------------------------------------------

export function createPolicy(o: PolicyOptions = {}) {
  const sites = entriesOf(o.sites ?? DEFAULT_SITES);
  const providers = entriesOf(o.checkProviders ?? CHECK_PROVIDERS);
  const internalNames = o.internalNames ?? [];
  const resolve = o.resolve ?? systemResolve;
  const cacheMs = o.cacheMs ?? 30_000;
  const cache = new Map<string, { at: number; addresses: string[] }>();

  async function addressesOf(host: string, fresh: boolean): Promise<string[]> {
    const hit = cache.get(host);
    if (!fresh && hit && Date.now() - hit.at < cacheMs) return hit.addresses;
    let addresses: string[] = [];
    try {
      addresses = await Promise.race([
        resolve(host),
        new Promise<string[]>((_, no) => { const t = setTimeout(() => no(new Error('look-up took too long')), 5000); t.unref?.(); }),
      ]);
    } catch { addresses = []; }
    cache.set(host, { at: Date.now(), addresses });
    if (cache.size > 500) cache.delete(cache.keys().next().value as string);
    return addresses;
  }

  /** The host and port part: the name on the list, not internal, and every address it looks up to outside. */
  async function checkHost(rawHost: string, port: number, path: string | null, fresh: boolean): Promise<Verdict> {
    const host = normHost(rawHost);
    if (port !== 443) return { ok: false, why: 'bad_port' };
    if (isIP(host)) return { ok: false, why: 'ip_literal' };
    if (isInternalName(host, internalNames)) return { ok: false, why: 'internal_name' };
    const onList = listed(sites, host, path);
    const provider = !onList && listed(providers, host, path);
    if (!onList && !provider) return { ok: false, why: 'not_listed' };
    const addresses = await addressesOf(host, fresh);
    if (!addresses.length) return { ok: false, why: 'no_such_name' };
    if (addresses.some(isInternalAddress)) return { ok: false, why: 'internal_address' };
    return { ok: true, host, port, addresses, checkProvider: provider };
  }

  const policy = {
    sites: (o.sites ?? DEFAULT_SITES).slice(),

    /** The whole answer for one address: why it is refused, or the addresses it may be reached on. */
    async check(address: string): Promise<Verdict> {
      let u: URL;
      try { u = new URL(address); } catch { return { ok: false, why: 'bad_address' }; }
      if (u.protocol !== 'https:' && u.protocol !== 'wss:') return { ok: false, why: 'not_https' };
      if (u.username || u.password) return { ok: false, why: 'has_credentials' };
      const port = u.port ? Number(u.port) : 443;
      return checkHost(u.hostname, port, u.pathname, false);
    },

    /** The `allowed(address)` hook: about:blank, or an address that passes `check`. */
    async allowed(address: string): Promise<boolean> {
      if (address === 'about:blank') return true;
      return (await policy.check(address)).ok;
    },

    /** One connection the browser asks the proxy for: looked up afresh, the addresses it may connect to. */
    connectTo(host: string, port: number): Promise<Verdict> { return checkHost(host, port, null, true); },

    /** True when an address is a human-check provider's (and not on the site list itself). */
    isCheckProvider(address: string): boolean {
      try { const u = new URL(address); const h = normHost(u.hostname); return !listed(sites, h, u.pathname) && listed(providers, h, u.pathname); } catch { return false; }
    },
  };
  return policy;
}

export type Policy = ReturnType<typeof createPolicy>;

// ---- the connection wall: a CONNECT proxy that connects only to addresses it checked ---------------------------------

export type Dial = (address: string, port: number) => Socket;

export interface WallProxy {
  port: number;
  /** Connections refused so far (for the log and the test): the reason only, never the address. */
  refused: string[];
  close(): Promise<void>;
}

const MAX_HEAD = 8 * 1024;

/**
 * Starts the wall proxy on loopback. Every connection the browser makes comes here (`proxyArgs`): `CONNECT host:443`
 * is looked up, checked and joined to the checked address; anything else (plain http, a bad request) is refused.
 */
export function startWallProxy(policy: Policy, o: { dial?: Dial; onRefused?: (why: string, host: string) => void } = {}): Promise<WallProxy> {
  const dial: Dial = o.dial ?? ((address, port) => netConnect({ host: address, port }));
  const sockets = new Set<Socket>();
  const refused: string[] = [];
  const refuse = (sock: Socket, why: string, host = '') => {
    refused.push(why);
    try { o.onRefused?.(why, host); } catch { /* a listener's fault never opens the wall */ }
    sock.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
  };
  const server: Server = createServer((sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => sock.destroy());
    sock.setTimeout(30_000, () => sock.destroy());
    let head = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) { if (head.length > MAX_HEAD) { sock.off('data', onData); refuse(sock, 'bad_request'); } return; }
      sock.off('data', onData);
      sock.pause();
      const line = head.subarray(0, head.indexOf('\r\n')).toString('latin1');
      const early = head.subarray(end + 4);
      const m = /^CONNECT (\[[0-9a-fA-F:.%]+\]|[^\s:]+):(\d{1,5}) HTTP\/1\.[01]$/.exec(line);
      if (!m) return refuse(sock, /^[A-Z]+ http:/.test(line) ? 'not_https' : 'bad_request');
      const host = m[1]; const port = Number(m[2]);
      void policy.connectTo(host, port).then((v) => {
        if (!v.ok) return refuse(sock, v.why, host);
        const up = dial(v.addresses[0], v.port);
        sockets.add(up);
        up.on('close', () => { sockets.delete(up); sock.destroy(); });
        up.on('error', () => { up.destroy(); if (!sock.destroyed) sock.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); });
        up.once('connect', () => {
          sock.setTimeout(0);
          sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (early.length) up.write(early);
          sock.pipe(up); up.pipe(sock);
          sock.resume();
          sock.on('close', () => up.destroy());
        });
      }, () => refuse(sock, 'failed', host));
    };
    sock.on('data', onData);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port;
      resolve({
        port,
        refused,
        close: () => new Promise<void>((r) => { for (const s of sockets) s.destroy(); sockets.clear(); server.close(() => r()); }),
      });
    });
  });
}

/**
 * Chromium's switches for the walls: every connection through the wall proxy, loopback included (Chromium skips the
 * proxy for loopback unless told `<-loopback>`), no QUIC (it would not go through the proxy), WebRTC only through it.
 */
export function proxyArgs(port: number): string[] {
  return [
    `--proxy-server=http://127.0.0.1:${port}`,
    '--proxy-bypass-list=<-loopback>',
    '--disable-quic',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  ];
}

// ---- needs Brett ------------------------------------------------------------------------------------------------------

export interface PageWords { url?: string; title?: string; text?: string }
export interface HandOver { kind: 'human_check' | 'browser_refused'; says: string }

const HUMAN_CHECK: RegExp[] = [
  /^just a moment/i, /attention required/i, /verify (that )?you are (a )?human/i, /are you (a )?(human|robot)/i,
  /i'?m not a robot/i, /checking (if the site connection is secure|your browser)/i, /press (and|&) hold/i,
  /unusual traffic/i, /complete the (security )?check/i, /security check/i, /captcha/i, /human verification/i,
  /enable javascript and cookies to continue/i,
];
const BROWSER_REFUSED: RegExp[] = [
  /(your )?browser (is )?(not|no longer) supported/i, /unsupported browser/i, /automated (browser|software|access|traffic)/i,
  /you have been blocked/i, /access (to this page )?(has been )?denied/i, /request (was )?blocked/i, /bot (detected|traffic)/i,
];

/**
 * Whether a page asks for a person: a human check, or the site refusing this kind of browser. Reads only the page's
 * title and the start of its words; null when neither.
 */
export function humanCheckOf(page: PageWords | null | undefined): HandOver | null {
  if (!page) return null;
  const title = String(page.title ?? '').slice(0, 300);
  // A check or refusal page is short; the words of a long page (docs that mention a captcha) are not read for it.
  const raw = String(page.text ?? '');
  const text = raw.length <= 2000 ? raw : '';
  const seen = (r: RegExp) => r.test(title) || r.test(text);
  if (BROWSER_REFUSED.some(seen)) return { kind: 'browser_refused', says: 'The site refuses this kind of browser. Brett has the window; nothing is done on the page until he hands it back.' };
  if (HUMAN_CHECK.some(seen)) return { kind: 'human_check', says: 'The site asks for a human check. Brett has the window; nothing is done on the page until he has answered it himself.' };
  return null;
}
