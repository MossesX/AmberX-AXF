/**
 * The browser service's walls: the site list, no internal addresses (direct, by redirect, by a name that points
 * inside, and a name that changes after the check), owner only (every route and the live picture), the encrypted
 * profile (unreadable without the key, one person's only, Sign out and forget leaves nothing), and a made-up human
 * check page that hands the window to Brett and stops everything else.
 *
 *   npx -y tsx services/runpod-browser/src/walls.test.ts
 *
 * Chromium is stood in by test/fake-chromium.mjs; names are looked up by a made-up resolver, so nothing leaves the
 * machine. Processes of the stand-in are counted before and after, so nothing is left behind.
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { MAX_PASS_MS, ownerOnly, signPass, type Pass } from './auth';
import { chromiumArgs } from './browser';
import { CHECK_PROVIDERS, createPolicy, humanCheckOf, isInternalAddress, isInternalName, proxyArgs, startWallProxy } from './policy';
import { createProfiles, hostVault, keyFromHost, keyFromValue, packDir, unpackTo, unseal, vaultId, type Vault } from './profile';
import { createBrowserService, httpHandler } from './server';
import { CdpPipe, PageStream } from './stream';

const here = dirname(fileURLToPath(import.meta.url));
const FAKE = join(here, '..', 'test', 'fake-chromium.mjs');
chmodSync(FAKE, 0o755);

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail !== '' ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A stand-in for axHub's vault in the test only: one file per id in a scratch folder, so the test can look at what is kept. */
function folderVault(dir: string): Vault {
  const file = (id: string) => join(dir, `${id}.profile`);
  return {
    async read(id) { try { return readFileSync(file(id)); } catch { return null; } },
    async write(id, blob) { mkdirSync(dir, { recursive: true, mode: 0o700 }); writeFileSync(file(id), blob, { mode: 0o600 }); },
    async remove(id) { rmSync(file(id), { force: true }); },
    async has(id) { return existsSync(file(id)); },
  };
}
const codeOf = async (fn: () => unknown): Promise<string> => { try { await fn(); return 'ok'; } catch (e) { return String((e as { code?: string })?.code ?? 'threw'); } };

function running(): number[] {
  const out: number[] = [];
  for (const n of readdirSync('/proc')) {
    if (!/^\d+$/.test(n)) continue;
    try {
      const stat = readFileSync(`/proc/${n}/stat`, 'utf8');
      if (stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) === 'Z') continue;
      if (readFileSync(`/proc/${n}/cmdline`, 'utf8').split('\0').includes(FAKE)) out.push(Number(n));
    } catch { /* gone */ }
  }
  return out;
}
async function settle(want: number, ms = 6000): Promise<number> {
  const until = Date.now() + ms;
  let n = running().length;
  while (n !== want && Date.now() < until) { await sleep(50); n = running().length; }
  return n;
}
async function until(fn: () => boolean, ms = 3000) { const t = Date.now() + ms; while (!fn() && Date.now() < t) await sleep(25); return fn(); }

const PUBLIC = '104.18.0.1';
/** The made-up resolver: runpod.io's names look up outside, the traps inside. */
let flips = 0;
const NAMES: Record<string, () => string[]> = {
  'runpod.io': () => [PUBLIC], 'www.runpod.io': () => [PUBLIC], 'console.runpod.io': () => [PUBLIC], 'docs.runpod.io': () => [PUBLIC],
  'inside.runpod.io': () => ['10.0.0.7'],
  'mixed.runpod.io': () => [PUBLIC, '127.0.0.1'],
  'meta.runpod.io': () => ['169.254.169.254'],
  'v6in.runpod.io': () => ['fd00:ec2::254'],
  'mapped.runpod.io': () => ['::ffff:192.168.1.1'],
  'flip.runpod.io': () => (flips++ === 0 ? [PUBLIC] : ['127.0.0.1']),
  'challenges.cloudflare.com': () => ['104.16.0.9'],
  'example.com': () => ['93.184.216.34'],
};
const resolve = async (h: string) => { const f = NAMES[h]; if (!f) throw new Error('ENOTFOUND'); return f(); };
const policy = createPolicy({ resolve, cacheMs: 0 });

const tmp = mkdtempSync(join(tmpdir(), 'axf-walls-'));

async function main() {
  const baseline = running().length;
  check('nothing runs before the tests', baseline === 0, { baseline });

  // ---- the site list ------------------------------------------------------------------------------------------------
  {
    for (const a of ['https://runpod.io/', 'https://www.runpod.io/pricing', 'https://console.runpod.io/pods', 'https://docs.runpod.io/overview', 'https://runpod.io/console/login'])
      check(`listed: ${a} opens`, await policy.allowed(a), await policy.check(a));
    const refused: [string, string][] = [
      ['https://example.com/', 'not_listed'], ['https://runpod.io.example.com/', 'not_listed'], ['https://evilrunpod.io/', 'not_listed'],
      ['http://runpod.io/', 'not_https'], ['file:///etc/passwd', 'not_https'], ['javascript:alert(1)', 'not_https'], ['data:text/html,hi', 'not_https'],
      ['https://console.runpod.io:8443/', 'bad_port'], ['https://me:pw@console.runpod.io/', 'has_credentials'], ['nope', 'bad_address'],
      ['https://nothere.runpod.io/', 'no_such_name'],
    ];
    for (const [a, why] of refused) { const v = await policy.check(a); check(`not on the list: ${a} is refused (${why})`, !v.ok && v.why === why, v); }
    check('about:blank opens (the empty page)', await policy.allowed('about:blank'));
    check('the default list is runpod.io and everything under it', policy.sites.join(',') === 'runpod.io,*.runpod.io', policy.sites);
    const more = createPolicy({ resolve, sites: ['runpod.io', 'example.com'] });
    check('the list takes more sites when given', await more.allowed('https://example.com/'));
  }

  // ---- internal addresses -----------------------------------------------------------------------------------------------
  {
    const inside = ['127.0.0.1', '127.9.9.9', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
      '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00:ec2::254', 'fc00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2002:a00:1::1', 'ff02::1', 'nonsense'];
    for (const ip of inside) check(`internal address: ${ip}`, isInternalAddress(ip));
    for (const ip of ['8.8.8.8', PUBLIC, '172.32.0.1', '2606:4700::6810:1', '::ffff:8.8.8.8']) check(`public address: ${ip}`, !isInternalAddress(ip));
    for (const n of ['localhost', 'a.localhost', 'axf-data', 'devconsole', 'metadata.google.internal', 'printer.local', 'x.svc.cluster.local', 'router.lan'])
      check(`internal name: ${n}`, isInternalName(n));
    check('a public name is not internal', !isInternalName('console.runpod.io'));

    const direct = ['https://127.0.0.1/', 'https://[::1]/', 'https://169.254.169.254/latest/meta-data/', 'https://10.0.0.1/', 'https://0x7f000001/', 'https://2130706433/',
      'https://[::ffff:10.0.0.1]/', 'https://localhost/', 'https://axf-data/', 'https://devconsole-browser/', 'https://metadata.google.internal/'];
    for (const a of direct) { const v = await policy.check(a); check(`internal, direct: ${a} is refused`, !v.ok && (v.why === 'ip_literal' || v.why === 'internal_name'), v); }
    for (const h of ['inside', 'mixed', 'meta', 'v6in', 'mapped']) {
      const v = await policy.check(`https://${h}.runpod.io/`);
      check(`internal, by a name that points inside: ${h}.runpod.io is refused`, !v.ok && v.why === 'internal_address', v);
    }
  }

  // ---- internal by redirect: every hop is a request of its own, checked again ----------------------------------------------
  {
    // A hand-driven DevTools peer: the page asks for a listed address, the site answers with a redirect inside.
    const toBrowser = new PassThrough(); const fromBrowser = new PassThrough();
    const sent: any[] = [];
    let buf = '';
    toBrowser.setEncoding('utf8');
    toBrowser.on('data', (c: string) => {
      buf += c; let at: number;
      while ((at = buf.indexOf('\0')) >= 0) {
        const m = JSON.parse(buf.slice(0, at)); buf = buf.slice(at + 1); sent.push(m);
        const result = m.method === 'Target.getTargets' ? { targetInfos: [{ targetId: 'T', type: 'page', url: 'about:blank' }] } : m.method === 'Target.attachToTarget' ? { sessionId: 'S' } : {};
        fromBrowser.write(JSON.stringify({ id: m.id, result }) + '\0');
      }
    });
    const page = await PageStream.open(new CdpPipe(toBrowser, fromBrowser), { allowed: policy.allowed });
    const paused = (requestId: string, url: string, extra = {}) => fromBrowser.write(JSON.stringify({ method: 'Fetch.requestPaused', sessionId: 'S', params: { requestId, request: { url }, ...extra } }) + '\0');
    paused('r1', 'https://console.runpod.io/go');
    paused('r2', 'https://127.0.0.1/admin', { redirectedRequestId: 'r1' });
    paused('r3', 'https://inside.runpod.io/', { redirectedRequestId: 'r1' });
    paused('r4', 'https://169.254.169.254/latest/meta-data/', { redirectedRequestId: 'r1' });
    await until(() => sent.filter((m) => m.method?.startsWith('Fetch.') && m.method !== 'Fetch.enable').length >= 4);
    const verdict = (id: string) => sent.find((m) => m.params?.requestId === id)?.method;
    check('redirect: the listed first hop goes on', verdict('r1') === 'Fetch.continueRequest', sent.map((m) => m.method));
    check('redirect: a hop to a loopback address is failed in the browser', verdict('r2') === 'Fetch.failRequest');
    check('redirect: a hop to a name that points inside is failed', verdict('r3') === 'Fetch.failRequest');
    check('redirect: a hop to the metadata address is failed', verdict('r4') === 'Fetch.failRequest');
    void page;
  }

  // ---- the wall proxy: every connection, looked up afresh, joined to the checked address ---------------------------------------
  {
    const echo = createTcpServer((s) => s.pipe(s));
    await new Promise<void>((r) => echo.listen(0, '127.0.0.1', r));
    const echoPort = (echo.address() as AddressInfo).port;
    const dialed: string[] = [];
    const proxy = await startWallProxy(policy, { dial: (address, port) => { dialed.push(`${address}:${port}`); return connect({ host: '127.0.0.1', port: echoPort }); } });
    const ask = (line: string, then?: string) => new Promise<string>((res) => {
      const s: Socket = connect({ host: '127.0.0.1', port: proxy.port });
      let got = '';
      s.on('data', (c) => { got += c.toString('latin1'); if (got.includes('\r\n\r\n')) { if (then && got.startsWith('HTTP/1.1 200')) { if (!got.includes(then)) s.write(then); if (got.includes(then)) { s.destroy(); res(got); } } else { s.destroy(); res(got); } } });
      s.on('error', () => res(got)); s.on('close', () => res(got));
      s.write(`${line}\r\nHost: x\r\n\r\n`);
    });
    const ok = await ask('CONNECT console.runpod.io:443 HTTP/1.1', 'hello-through');
    check('proxy: a listed site is joined', ok.startsWith('HTTP/1.1 200') && ok.includes('hello-through'), ok);
    check('proxy: it connects to the address it checked', dialed[0] === `${PUBLIC}:443`, dialed);
    const refusedLines = ['CONNECT inside.runpod.io:443 HTTP/1.1', 'CONNECT mixed.runpod.io:443 HTTP/1.1', 'CONNECT 127.0.0.1:443 HTTP/1.1', 'CONNECT [::1]:443 HTTP/1.1',
      'CONNECT localhost:443 HTTP/1.1', 'CONNECT axf-data:443 HTTP/1.1', 'CONNECT 169.254.169.254:443 HTTP/1.1', 'CONNECT example.com:443 HTTP/1.1', 'CONNECT console.runpod.io:22 HTTP/1.1',
      'GET http://runpod.io/ HTTP/1.1', 'GET http://127.0.0.1:7320/health HTTP/1.1', 'nonsense'];
    for (const l of refusedLines) check(`proxy: refused: ${l}`, (await ask(l)).startsWith('HTTP/1.1 403'));
    check('proxy: a refused connection never dials anything', dialed.length === 1, dialed);
    flips = 0;
    check('rebinding: the first look-up of flip.runpod.io is outside', await policy.allowed('https://flip.runpod.io/'));
    check('rebinding: the proxy looks it up again, finds it inside and refuses', (await ask('CONNECT flip.runpod.io:443 HTTP/1.1')).startsWith('HTTP/1.1 403') && dialed.length === 1);
    check('proxy: refusals are kept by reason only', proxy.refused.includes('internal_address') && proxy.refused.includes('not_listed') && !proxy.refused.some((r) => r.includes('.')), proxy.refused);
    await proxy.close();
    await new Promise((r) => echo.close(r));

    const args = chromiumArgs({ binary: FAKE, profileDir: '/p', marker: 'm', extraArgs: proxyArgs(4242) });
    check('chromium: every connection goes through the wall proxy, loopback too', args.includes('--proxy-server=http://127.0.0.1:4242') && args.includes('--proxy-bypass-list=<-loopback>') && args.includes('--disable-quic'));
    check('chromium: the first page comes last, after the walls', args[args.length - 1] === 'about:blank');
    check('chromium: no stealth switches (it says what it is)', !args.some((a) => /AutomationControlled|user-agent|stealth/i.test(a)), args);
  }

  // ---- the whole service: the walls on the page and its requests ------------------------------------------------------------
  {
    const before = running().length;
    const svc = createBrowserService({ binary: FAKE, profileRoot: join(tmp, 'p1'), policy });
    const s = await svc.start('brett');
    const argv = readFileSync(`/proc/${s.pid}/cmdline`, 'utf8').split('\0');
    check('service: its browser runs behind the wall proxy', argv.some((a) => /^--proxy-server=http:\/\/127\.0\.0\.1:\d+$/.test(a)), argv);
    check('service: a listed site opens', (await codeOf(() => svc.input('brett', { kind: 'goto', address: 'https://console.runpod.io/' }))) === 'ok');
    check('service: a site not on the list is refused', (await codeOf(() => svc.input('brett', { kind: 'goto', address: 'https://example.com/' }))) === 'not_allowed');
    check('service: an internal address is refused', (await codeOf(() => svc.input('brett', { kind: 'goto', address: 'https://169.254.169.254/' }))) === 'not_allowed');
    check('service: a name that points inside is refused', (await codeOf(() => svc.input('brett', { kind: 'goto', address: 'https://inside.runpod.io/' }))) === 'not_allowed');
    await sleep(150);
    const calls = (await svc.pageOf('brett')!.cdp.send<{ calls: { method: string; params: any }[] }>('Test.calls')).calls;
    const navs = calls.filter((c) => c.method === 'Page.navigate').map((c) => c.params.url);
    check('service: refused addresses never reach the browser', navs.length === 1 && navs[0] === 'https://console.runpod.io/', navs);
    check('service: the page\'s request for an internal address is failed', calls.some((c) => c.method === 'Fetch.failRequest'), calls.map((c) => c.method));
    check('service: the page\'s request on the list goes on', calls.some((c) => c.method === 'Fetch.continueRequest'));
    await svc.shutdown();
    check('service: nothing left behind', (await settle(before)) === before, running());
  }

  // ---- owner only: every route and the live picture ----------------------------------------------------------------------
  {
    const SECRET = 'a-secret-shared-by-the-host-and-the-browser-0123456789';
    const before = running().length;
    const svc = createBrowserService({ binary: FAKE, profileRoot: join(tmp, 'p2'), policy });
    const server = createServer(httpHandler(svc, ownerOnly({ secret: SECRET, owner: 'brett' })));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const pass = (p: Partial<Pass> = {}, secret = SECRET) => signPass(secret, { person: 'brett', role: 'owner', actor: 'owner', iat: Date.now(), exp: Date.now() + 60_000, ...p });
    const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) => new Promise<{ status: number; json: any; headers: IncomingHttpHeaders }>((res, rej) => {
      const req = request({ host: '127.0.0.1', port, method, path, headers: { 'content-type': 'application/json', ...headers } }, (r) => {
        const parts: Buffer[] = [];
        r.on('data', (c) => { parts.push(c); if (String(r.headers['content-type']).startsWith('multipart')) { req.destroy(); res({ status: r.statusCode ?? 0, json: null, headers: r.headers }); } });
        r.on('end', () => { const t = Buffer.concat(parts).toString('utf8'); res({ status: r.statusCode ?? 0, json: t ? JSON.parse(t) : null, headers: r.headers }); });
      });
      req.on('error', (e) => { if ((e as any).code !== 'ECONNRESET') rej(e); });
      req.end(body ? JSON.stringify(body) : undefined);
    });
    const as = (p?: Partial<Pass>, secret = SECRET) => ({ authorization: `Bearer ${SECRET}`, 'x-axf-pass': pass(p, secret) });
    const brett = () => as();
    check('owner: Brett starts his session', (await call('POST', '/session/start', brett())).status === 200);
    check('owner: Brett sees it', (await call('GET', '/session', brett())).json?.session?.state === 'running');
    const routes: [string, string][] = [['GET', '/health'], ['GET', '/session'], ['POST', '/session/start'], ['POST', '/session/stop'], ['POST', '/session/sleep'],
      ['POST', '/session/wake'], ['POST', '/session/input'], ['POST', '/session/forget'], ['POST', '/session/handback'], ['GET', '/session/stream']];
    const user = as({ person: 'someone', role: 'user' });
    for (const [m, p] of routes) {
      const r = await call(m, p, user, m === 'POST' && p.endsWith('input') ? { kind: 'reload' } : undefined);
      check(`another user: ${m} ${p} is refused (403)`, r.status === 403 && r.json?.error?.code === 'not_owner' && !JSON.stringify(r.json).includes('running'), r);
    }
    const otherOwner = as({ person: 'mallory', role: 'owner' });
    check('another person with an owner pass is not the console\'s owner: refused', (await call('GET', '/session/stream', otherOwner)).status === 403);
    check('no pass: refused (401)', (await call('GET', '/session', { authorization: `Bearer ${SECRET}` })).status === 401);
    check('no host secret: refused (401)', (await call('GET', '/session', { 'x-axf-pass': pass() })).status === 401);
    check('a pass signed with another secret: refused', (await call('GET', '/session', as({}, 'another-secret-0123456789-0123456789-0123'))).status === 401);
    check('a pass that ran out: refused', (await call('GET', '/session', as({ iat: Date.now() - 120_000, exp: Date.now() - 1000 }))).status === 401);
    check('a pass that lives too long: refused', (await call('GET', '/session', as({ exp: Date.now() + MAX_PASS_MS + 60_000 }))).status === 401);
    const tampered = pass().replace(/^v1\.[^.]+/, `v1.${Buffer.from(JSON.stringify({ p: 'brett', r: 'owner', a: 'owner', i: Date.now(), e: Date.now() + 60_000 })).toString('base64url')}x`);
    check('a changed pass: refused', (await call('GET', '/session', { authorization: `Bearer ${SECRET}`, 'x-axf-pass': tampered })).status === 401);
    check('after all that, Brett\'s session is untouched', (await call('GET', '/session', brett())).json?.session?.state === 'running');
    const stream = await call('GET', '/session/stream', brett());
    check('owner: the live picture is his', stream.status === 200 && String(stream.headers['content-type']).startsWith('multipart/x-mixed-replace'));
    // a short pass: the picture ends by itself when it runs out
    const ended = await new Promise<boolean>((res) => {
      const req = request({ host: '127.0.0.1', port, path: '/session/stream', headers: as({ exp: Date.now() + 600 }) }, (r) => { r.resume(); r.on('end', () => res(true)); });
      req.on('error', () => res(false)); req.end();
      setTimeout(() => res(false), 4000).unref();
    });
    check('the live picture ends when its pass runs out', ended);
    check('owner: stop', (await call('POST', '/session/stop', brett())).json?.stopped === true);
    await new Promise((r) => server.close(r));
    await svc.shutdown();
    check('owner case: nothing left behind', (await settle(before)) === before, running());
  }

  // ---- the encrypted profile ------------------------------------------------------------------------------------------------
  {
    const before = running().length;
    const key = randomBytes(32);
    const vaultDir = join(tmp, 'vault');
    const root = join(tmp, 'p3');
    const profiles = createProfiles({ root, vault: folderVault(vaultDir), key: keyFromValue(key) });
    const svc = createBrowserService({ binary: FAKE, profileRoot: root, policy, profiles });
    const s = await svc.start('brett');
    check('profile: kept, with a key from the secret store', s.profile.kept === true && s.profile.why === null, s.profile);
    const plain = profiles.dirFor('brett');
    const COOKIE = 'SESSION=topsecret-cookie-of-brett';
    mkdirSync(join(plain, 'Default', 'Cache'), { recursive: true });
    writeFileSync(join(plain, 'Default', 'Cookies'), COOKIE);
    writeFileSync(join(plain, 'Default', 'Cache', 'big'), 'cached page');
    await svc.stop('brett');
    const file = join(vaultDir, `${vaultId('brett')}.profile`);
    check('profile: stop seals it into the vault', existsSync(file));
    check('profile: and wipes the plain folder', !existsSync(plain));
    const blob = readFileSync(file);
    check('profile: the file on disk does not hold the sign-in in the clear', !blob.includes(Buffer.from('topsecret')) && !blob.includes(Buffer.from('Cookies')));
    check('profile: the file name does not name the person', !readdirSync(vaultDir).some((n) => n.includes('brett')), readdirSync(vaultDir));
    check('profile: without the key it cannot be read', unseal(randomBytes(32), 'brett', blob) === null);
    check('profile: with the key, as another person, it cannot be read', unseal(key, 'someone', blob) === null);
    const flipped = Buffer.from(blob); flipped[flipped.length - 3] ^= 1;
    check('profile: a changed file is not opened', unseal(key, 'brett', flipped) === null);
    const opened = unseal(key, 'brett', blob);
    const peek = join(tmp, 'peek');
    check('profile: with the key, for that person, it opens', !!opened && unpackTo(opened, peek) && readFileSync(join(peek, 'Default', 'Cookies'), 'utf8') === COOKIE);
    check('profile: caches are not kept', !existsSync(join(peek, 'Default', 'Cache')));
    check('profile: nothing is kept for another person', !existsSync(join(vaultDir, `${vaultId('someone')}.profile`)));
    const again = await svc.start('brett');
    check('profile: the next start opens the sign-in again', again.profile.restored === true && readFileSync(join(plain, 'Default', 'Cookies'), 'utf8') === COOKIE, again.profile);
    const slept = await svc.sleep('brett');
    check('profile: asleep, the sign-in is sealed and no plain copy is left', !existsSync(plain) && existsSync(file) && slept.profile.kept);
    const woke = await svc.wake('brett');
    check('profile: wake opens it again', woke.profile.restored && existsSync(join(plain, 'Default', 'Cookies')));
    await svc.stop('brett');
    writeFileSync(file, flipped);
    const changed = await svc.start('brett');
    check('profile: a changed sealed copy starts signed out, and says so', changed.profile.restored === false && changed.profile.why === 'unreadable' && !existsSync(join(plain, 'Default', 'Cookies')), changed.profile);

    // Sign out and forget, over HTTP
    const SECRET = 'a-secret-shared-by-the-host-and-the-browser-0123456789';
    const server = createServer(httpHandler(svc, ownerOnly({ secret: SECRET })));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    mkdirSync(join(plain, 'Default'), { recursive: true });
    writeFileSync(join(plain, 'Default', 'Cookies'), COOKIE);
    const forgot = await new Promise<{ status: number; body: string }>((res) => {
      const req = request({ host: '127.0.0.1', port, method: 'POST', path: '/session/forget', headers: { authorization: `Bearer ${SECRET}`, 'x-axf-pass': signPass(SECRET, { person: 'brett', role: 'owner', actor: 'owner', iat: Date.now(), exp: Date.now() + 60_000 }) } }, (r) => {
        let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => res({ status: r.statusCode ?? 0, body: b }));
      });
      req.end();
    });
    check('forget: Sign out and forget answers', forgot.status === 200 && JSON.parse(forgot.body).forgotten === true, forgot);
    check('forget: the session is gone', svc.state('brett') === null);
    check('forget: the browser is gone', (await settle(before)) === before, running());
    check('forget: the plain folder is gone', !existsSync(plain));
    check('forget: the sealed copy is gone, nothing of it in the vault', !existsSync(file) && readdirSync(vaultDir).length === 0, readdirSync(vaultDir));
    check('forget: nothing of the person left under the profile root', !existsSync(root) || readdirSync(root).length === 0, existsSync(root) ? readdirSync(root) : []);
    const fresh = await svc.start('brett');
    check('forget: the next start is signed out', fresh.profile.restored === false && !existsSync(join(plain, 'Default', 'Cookies')));
    await new Promise((r) => server.close(r));
    await svc.forget('brett');

    // no key: the session runs, nothing is kept
    const noKey = createProfiles({ root: join(tmp, 'p4'), vault: folderVault(join(tmp, 'vault2')), key: keyFromValue(null) });
    const svc2 = createBrowserService({ binary: FAKE, profileRoot: join(tmp, 'p4'), policy, profiles: noKey });
    const nk = await svc2.start('brett');
    check('no key: it runs, and says the sign-in is not kept', nk.state === 'running' && nk.profile.kept === false && nk.profile.why === 'no_key', nk.profile);
    await svc2.stop('brett');
    check('no key: nothing is written to the vault', !existsSync(join(tmp, 'vault2')) || readdirSync(join(tmp, 'vault2')).length === 0);
    await svc2.shutdown();

    // the key comes from the host (axHub's secret store), asked once, held in memory
    let asked = 0;
    const k = keyFromHost('http://host/key', SECRET, (async (_u: unknown, init: any) => { asked++; return new Response(JSON.stringify({ key: init.headers.authorization === `Bearer ${SECRET}` ? key.toString('base64') : '' }), { status: 200 }); }) as typeof fetch);
    const k1 = await k(); const k2 = await k();
    check('key: from the host, with the shared secret, asked once', !!k1 && k1.equals(key) && k2 === k1 && asked === 1, { asked });
    const bad = keyFromHost('http://host/key', SECRET, (async () => new Response('{"key":"c2hvcnQ="}')) as typeof fetch);
    check('key: a short key is not taken', (await bad()) === null);
    check('key: no address, no key', (await keyFromHost('', SECRET)()) === null);

    // the vault is on axHub through the host: every call carries the shared secret, the blob goes whole, nothing is written here
    const held = new Map<string, Buffer>();
    const seen: string[] = [];
    const hubFetch = (async (u: unknown, init: any = {}) => {
      const url = String(u); const method = String(init.method ?? 'GET');
      seen.push(`${method} ${url}`);
      if (init.headers?.authorization !== `Bearer ${SECRET}`) return new Response('', { status: 401 });
      const id = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1));
      if (method === 'PUT') { held.set(id, Buffer.from(init.body)); return new Response(null, { status: 204 }); }
      if (method === 'DELETE') { const had = held.delete(id); return new Response(null, { status: had ? 204 : 404 }); }
      const b = held.get(id);
      if (!b) return new Response('', { status: 404 });
      return new Response(method === 'HEAD' ? null : new Uint8Array(b), { status: 200 });
    }) as typeof fetch;
    const hub = hostVault('http://host/vault/', SECRET, hubFetch);
    const vid = vaultId('brett');
    check('vault: nothing kept yet reads as none', (await hub.read(vid)) === null && (await hub.has(vid)) === false);
    await hub.write(vid, blob);
    check('vault: a sealed copy is kept on axHub, whole', held.get(vid)?.equals(blob) === true && (await hub.has(vid)) === true);
    check('vault: it reads back the same bytes', (await hub.read(vid))?.equals(blob) === true);
    check('vault: the address names the hash, never the person', seen.every((l) => l.includes(`http://host/vault/${vid}`) && !l.includes('brett')), seen);
    await hub.remove(vid);
    check('vault: forget removes it from axHub', !held.has(vid) && (await hub.read(vid)) === null);
    const wrong = hostVault('http://host/vault', 'not-the-secret', hubFetch);
    check('vault: without the shared secret it is refused, never taken as empty', (await codeOf(() => wrong.read(vid))) === 'threw' && (await codeOf(() => wrong.write(vid, blob))) === 'threw');
    const hubProfiles = createProfiles({ root: join(tmp, 'p5'), vault: hub, key: keyFromValue(key) });
    await hubProfiles.open('brett');
    mkdirSync(join(hubProfiles.dirFor('brett'), 'Default'), { recursive: true });
    writeFileSync(join(hubProfiles.dirFor('brett'), 'Default', 'Cookies'), COOKIE);
    const hs = await hubProfiles.seal('brett');
    check('vault: a profile sealed on axHub is kept and no plain copy is left', hs.kept && held.has(vid) && !existsSync(hubProfiles.dirFor('brett')) && !held.get(vid)!.includes(Buffer.from('topsecret')), hs);
    const ho = await hubProfiles.open('brett');
    check('vault: the next start opens it from axHub', ho.restored && readFileSync(join(hubProfiles.dirFor('brett'), 'Default', 'Cookies'), 'utf8') === COOKIE, ho);
    check('vault: hasKept asks axHub', (await hubProfiles.hasKept('brett')) === true);
    await hubProfiles.forget('brett');
    check('vault: forget leaves nothing on axHub and nothing here', !held.has(vid) && !existsSync(hubProfiles.dirFor('brett')) && (await hubProfiles.hasKept('brett')) === false);
    const downProfiles = createProfiles({ root: join(tmp, 'p6'), vault: hostVault('http://host/vault', SECRET, (async () => new Response('', { status: 503 })) as typeof fetch), key: keyFromValue(key) });
    const down = await downProfiles.open('brett');
    check('vault: axHub not answering starts signed out, the session still runs', down.restored === false && existsSync(downProfiles.dirFor('brett')), down);
    downProfiles.wipe('brett');

    // packing: nothing lands outside the folder
    const evil = Buffer.concat([Buffer.from('AXFPK1\n'), (() => { const h = Buffer.alloc(10); h.writeUInt16BE(8, 0); h.writeUInt32BE(0, 2); h.writeUInt32BE(1, 6); return h; })(), Buffer.from('../evil1'), Buffer.from('x')]);
    check('unpack: a name outside the folder is refused', unpackTo(gzipSync(evil), join(tmp, 'slip')) === false && !existsSync(join(tmp, 'evil1')));
    check('pack: a profile over the size cap is not kept', packDir(peek, 4) === null);
    check('profile case: nothing left behind', (await settle(before)) === before, running());
  }

  // ---- needs Brett: a made-up human check page ------------------------------------------------------------------------------
  {
    check('check: an ordinary page is not a check', humanCheckOf({ title: 'Pods | RunPod', text: 'Your pods' }) === null);
    check('check: "Just a moment..." is a human check', humanCheckOf({ title: 'Just a moment...', text: '' })?.kind === 'human_check');
    check('check: "Verify you are human" is a human check', humanCheckOf({ title: 'RunPod', text: 'Please verify you are human to continue.' })?.kind === 'human_check');
    check('check: "browser not supported" is a refusal', humanCheckOf({ title: 'Oops', text: 'Your browser is not supported.' })?.kind === 'browser_refused');
    check('check: a long docs page that mentions a captcha is not a check', humanCheckOf({ title: 'Docs', text: `${'Words. '.repeat(400)} captcha` }) === null);
    check('check: a check provider\'s request is seen', policy.isCheckProvider('https://challenges.cloudflare.com/turnstile/v0/api.js') && !policy.isCheckProvider('https://console.runpod.io/'));
    check('check: google is a provider only under /recaptcha/', policy.isCheckProvider('https://www.google.com/recaptcha/api.js') && !(await policy.allowed('https://www.google.com/search?q=x')));
    check('check providers are listed plainly', CHECK_PROVIDERS.includes('challenges.cloudflare.com'));

    const before = running().length;
    const svc = createBrowserService({ binary: FAKE, profileRoot: join(tmp, 'p5'), policy });
    await svc.start('brett');
    await svc.input('brett', { kind: 'goto', address: 'https://console.runpod.io/human-check' });
    check('needs Brett: a human check page hands the window to Brett', await until(() => svc.state('brett')?.state === 'needs_brett'), svc.state('brett'));
    const st = svc.state('brett')!;
    check('needs Brett: it says so plainly', st.needsBrett?.kind === 'human_check' && /human check/.test(st.needsBrett.says) && /Brett has the window/.test(st.needsBrett.says), st.needsBrett);
    const SECRET = 'a-secret-shared-by-the-host-and-the-browser-0123456789';
    const server = createServer(httpHandler(svc, ownerOnly({ secret: SECRET })));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const post = (path: string, actor: 'owner' | 'agent', body?: unknown) => new Promise<{ status: number; json: any }>((res) => {
      const req = request({ host: '127.0.0.1', port, method: 'POST', path, headers: { 'content-type': 'application/json', authorization: `Bearer ${SECRET}`, 'x-axf-pass': signPass(SECRET, { person: 'brett', role: 'owner', actor, iat: Date.now(), exp: Date.now() + 60_000 }) } }, (r) => {
        let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => res({ status: r.statusCode ?? 0, json: b ? JSON.parse(b) : null }));
      });
      req.end(body ? JSON.stringify(body) : undefined);
    });
    check('needs Brett: Claude\'s commands get no page', svc.pageOf('brett') === null);
    const tries: unknown[] = [{ kind: 'tap', x: 10, y: 10 }, { kind: 'type', text: 'x' }, { kind: 'key', key: 'Enter' }, { kind: 'goto', address: 'https://console.runpod.io/' }, { kind: 'reload' }];
    const agentAnswers = [];
    for (const t of tries) agentAnswers.push(await post('/session/input', 'agent', t));
    check('needs Brett: every input from Claude is refused, saying why', agentAnswers.every((a) => a.status === 409 && a.json?.error?.code === 'needs_brett'), agentAnswers);
    check('needs Brett: Claude cannot hand the window back', (await post('/session/handback', 'agent')).status === 403);
    check('needs Brett: still Brett\'s', svc.state('brett')?.state === 'needs_brett');
    check('needs Brett: Brett\'s own input goes through', (await post('/session/input', 'owner', { kind: 'tap', x: 5, y: 5 })).status === 200);
    const back = await post('/session/handback', 'owner');
    check('needs Brett: Brett hands it back', back.status === 200 && back.json?.session?.state === 'running' && back.json.session.needsBrett === null, back);
    const calls = (await svc.pageOf('brett')!.cdp.send<{ calls: { method: string; params: any }[] }>('Test.calls')).calls;
    const acts = calls.filter((c) => /^Input\.|^Page\.(navigate|reload)/.test(c.method));
    check('needs Brett: nothing Claude sent reached the page (only Brett\'s tap)', acts.filter((c) => c.method === 'Page.navigate').length === 1 && !acts.some((c) => c.method === 'Input.insertText' || c.method === 'Input.dispatchKeyEvent' || c.method === 'Page.reload') && acts.filter((c) => c.method === 'Input.dispatchMouseEvent').length === 3, acts.map((c) => c.method));
    check('needs Brett: no check was answered or got around (no script run but reading the words)', calls.filter((c) => c.method === 'Runtime.evaluate').every((c) => /^JSON\.stringify\(\{ url: location\.href, title: document\.title, text:/.test(c.params.expression)), calls.filter((c) => c.method === 'Runtime.evaluate').map((c) => c.params.expression));
    await svc.input('brett', { kind: 'goto', address: 'https://console.runpod.io/human-check' });
    check('needs Brett: a second check hands it over again', await until(() => svc.state('brett')?.state === 'needs_brett'));
    await svc.input('brett', { kind: 'goto', address: 'https://console.runpod.io/pods' });
    check('needs Brett: once the page is not a check any more, it is handed back by itself', await until(() => svc.state('brett')?.state === 'running'), svc.state('brett'));
    await new Promise((r) => server.close(r));
    await svc.shutdown();
    check('needs Brett case: nothing left behind', (await settle(before)) === before, running());
  }

  check('nothing runs after the tests', (await settle(baseline)) === baseline, running());
  rmSync(tmp, { recursive: true, force: true });
  console.log(`browser walls: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

const limit = setTimeout(() => { console.error('FAIL the test took more than 120 s'); process.exit(1); }, 120_000);
limit.unref();
main().catch((e) => { console.error(e); process.exit(1); });
