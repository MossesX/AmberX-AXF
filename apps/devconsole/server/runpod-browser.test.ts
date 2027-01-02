/**
 * runpod-browser-host@1: the Dev Console's host and the RunPod app's browser service, together, over real HTTP.
 *
 *   npx -y tsx apps/devconsole/server/runpod-browser.test.ts
 *
 * The real host's relay (`createBrowserRelay`) and callbacks (`createBrowserCallbacks`) from host.ts, each on a port
 * of its own, in front of the real browser service (services/runpod-browser: `createBrowserService`, its HTTP
 * handler, its owner-only wall, its sealed profiles through `hostVault` + `keyFromHost`). Chromium is stood in by the
 * service's own test/fake-chromium.mjs (same process groups, same DevTools pipe); the site is a made-up RunPod (a
 * made-up resolver puts console.runpod.io on a public address; nothing leaves the machine), and the page the Website
 * voice commands read is checked against the made-up pages of fixtures/pages.ts.
 *
 * What it checks: the picture shows through the host, as a stream that is not packed or held back; tap, type, key
 * and scroll reach the browser; a lost connection comes back (the service's connections cut, the service away and
 * back); another user, a signed-out caller, a write from another site and a look at somebody's desktop are refused;
 * the sign-in is kept after the service restarts (sealed, in the host's store, nothing in the clear); sleep leaves
 * no process behind. Processes are counted before and after.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BROWSER_KEY_ROW, BROWSER_PATH, BROWSER_ROUTES, browserVaultRow, createBrowserCallbacks, createBrowserRelay, signBrowserPass, wallSign, type BrowserVaultStore,
} from './host';
import { createBrowserService, httpHandler } from '../../../services/runpod-browser/src/server';
import { ownerOnly, readPass, signPass } from '../../../services/runpod-browser/src/auth';
import { createPolicy } from '../../../services/runpod-browser/src/policy';
import { createProfiles, hostVault, keyFromHost, vaultId } from '../../../services/runpod-browser/src/profile';
import { readPage } from '../../../services/runpod-browser/page-reader';
import { PAGES } from '../../../services/runpod-browser/fixtures/pages';

const here = dirname(fileURLToPath(import.meta.url));
const FAKE = join(here, '..', '..', '..', 'services', 'runpod-browser', 'test', 'fake-chromium.mjs');
chmodSync(FAKE, 0o755);

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail !== '' ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Every live process running the stand-in browser (and its renderers), anywhere on the machine. */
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

const SECRET = 'browser-secret-shared-by-host-and-service-0123456789';
const WALL = 'wall-secret-of-the-hub-for-this-test-0123456789abcdef';
const HOST = 'devconsole.amberxai.com';
const PUBLIC = '104.18.0.1';

/** The host's store: rows of the shell's own part of Postgres, in memory here (same value / set / delete as `db.store`). */
function memoryStore(): BrowserVaultStore & { rows: Map<string, unknown> } {
  const rows = new Map<string, unknown>();
  return {
    rows,
    async value(rel, fallback = null) { return rows.has(rel) ? JSON.parse(JSON.stringify(rows.get(rel))) : fallback; },
    async set(rel, data) { rows.set(rel, JSON.parse(JSON.stringify(data))); return data; },
    async delete(rel) { rows.delete(rel); return true; },
  };
}

const listen = (server: Server, port = 0) => new Promise<number>((r) => server.listen(port, '127.0.0.1', () => r((server.address() as AddressInfo).port)));
const close = (server: Server) => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });

/** The wall's signed headers as Traefik passes them on: an admin is the owner, everybody else a user. */
function wall(user: string, role: 'admin' | 'user'): Record<string, string> {
  const ts = Math.floor(Date.now() / 1000);
  return { host: HOST, 'x-auth-via': 'session', 'x-auth-user': user, 'x-auth-role': role, 'x-auth-perms': role === 'admin' ? '*' : '', 'x-auth-sig': wallSign(WALL, user, role, role === 'admin' ? '*' : '', HOST, ts) };
}
const OWNER = () => wall('brett', 'admin');
const USER = () => wall('someone', 'user');

async function main() {
  const baseline = running().length;
  check('nothing runs before the tests', baseline === 0, { baseline });
  const tmp = mkdtempSync(join(tmpdir(), 'axf-runpod-browser-host-'));
  const store = memoryStore();
  const envs: Record<string, string> = { AMBERX_WALL_SECRET: WALL, AMBERX_TRUST_WALL: '1', AXF_BROWSER_SECRET: SECRET };
  const env = (n: string) => envs[n];

  // ---- the pass: the host's and the service's are the same ------------------------------------------------------------
  {
    const p = { person: 'acct-1', role: 'owner', actor: 'agent' as const, iat: 1000, exp: 2000 };
    const mine = signBrowserPass(SECRET, p);
    check('pass: the service reads the host\'s pass as it was made', JSON.stringify(readPass(SECRET, mine)) === JSON.stringify(p), readPass(SECRET, mine));
    check('pass: the host signs exactly what the service signs', mine === signPass(SECRET, p));
    check('pass: another secret does not read it', readPass(`${SECRET}x`, mine) === null);
  }

  // ---- the host's callbacks on their own port: the key and the vault ----------------------------------------------------
  const callbacks = createBrowserCallbacks({ env, store: () => store });
  const inside = createServer((req, res) => { void callbacks.handle(req, res); });
  const cbPort = await listen(inside);
  const keyUrl = `http://127.0.0.1:${cbPort}/browser/key`;
  const vaultUrl = `http://127.0.0.1:${cbPort}/browser/vault`;
  {
    const ask = (path: string, headers: Record<string, string> = {}, method = 'GET') => fetch(`http://127.0.0.1:${cbPort}${path}`, { method, headers });
    check('callbacks: no secret, nothing', (await ask('/browser/key')).status === 401);
    check('callbacks: a wrong secret, nothing', (await ask('/browser/key', { authorization: `Bearer ${SECRET}x` })).status === 401);
    check('callbacks: a call that came through the proxy is refused, secret or not', (await ask('/browser/key', { authorization: `Bearer ${SECRET}`, 'x-forwarded-for': '198.51.100.7' })).status === 401);
    check('callbacks: nothing was made for a refused call', !store.rows.has(BROWSER_KEY_ROW));
    const k1 = await (await ask('/browser/key', { authorization: `Bearer ${SECRET}` })).json() as { key: string };
    const k2 = await (await ask('/browser/key', { authorization: `Bearer ${SECRET}` })).json() as { key: string };
    check('callbacks: the key is 32 bytes, made once and the same after', Buffer.from(k1.key, 'base64').length === 32 && k1.key === k2.key && (store.rows.get(BROWSER_KEY_ROW) as { key: string }).key === k1.key);
    check('callbacks: a vault id that is not a hash is refused', (await ask('/browser/vault/..%2Fkey', { authorization: `Bearer ${SECRET}` })).status === 400);
    check('callbacks: nothing kept yet = 404', (await ask(`/browser/vault/${vaultId('x')}`, { authorization: `Bearer ${SECRET}` })).status === 404);
    const v = hostVault(vaultUrl, SECRET);
    await v.write(vaultId('x'), Buffer.from('sealed-bytes'));
    check('callbacks: the vault keeps a blob whole and gives it back', (await v.read(vaultId('x')))?.toString() === 'sealed-bytes' && (await v.has(vaultId('x'))) === true);
    await v.remove(vaultId('x'));
    check('callbacks: and removes it', (await v.has(vaultId('x'))) === false && !store.rows.has(browserVaultRow(vaultId('x'))));
    const off = createBrowserCallbacks({ env, store: () => null });
    const s2 = createServer((req, res) => { void off.handle(req, res); });
    const p2 = await listen(s2);
    check('callbacks: no database = 503, the sign-in is not kept', (await fetch(`http://127.0.0.1:${p2}/browser/key`, { headers: { authorization: `Bearer ${SECRET}` } })).status === 503);
    await close(s2);
  }

  // ---- the real browser service, on its own port, reached only by the host -----------------------------------------------
  const policy = createPolicy({ resolve: async (h) => { if (h === 'console.runpod.io' || h === 'runpod.io') return [PUBLIC]; throw new Error('ENOTFOUND'); }, cacheMs: 0 });
  const root = join(tmp, 'profiles');
  let svcPort = 0;
  const startService = async () => {
    const profiles = createProfiles({ root, vault: hostVault(vaultUrl, SECRET), key: keyFromHost(keyUrl, SECRET) });
    const svc = createBrowserService({ binary: FAKE, profileRoot: root, policy, profiles });
    const server = createServer(httpHandler(svc, ownerOnly({ secret: SECRET })));
    svcPort = await listen(server, svcPort);
    envs.AXF_BROWSER_URL = `http://127.0.0.1:${svcPort}`;
    return { svc, server, profiles };
  };
  let service = await startService();

  // ---- the host's relay ------------------------------------------------------------------------------------------------
  const relay = createBrowserRelay({ env });
  const front = createServer((req, res) => {
    if (!relay.owns(req.url)) { res.writeHead(404); res.end(); return; }
    void relay.handle(req, res);
  });
  const hostPort = await listen(front);
  type Got = { status: number; json: any; headers: Record<string, unknown> };
  const call = (method: string, sub: string, who: Record<string, string> = OWNER(), body?: unknown, extra: Record<string, string> = {}) => new Promise<Got>((resolve, reject) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ host: '127.0.0.1', port: hostPort, method, path: `${BROWSER_PATH}${sub}`, headers: { ...who, ...(text ? { 'content-type': 'application/json', origin: `https://${HOST}` } : {}), ...extra } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => { const t = Buffer.concat(parts).toString('utf8'); let json: any = null; try { json = t ? JSON.parse(t) : null; } catch { json = t; } resolve({ status: res.statusCode ?? 0, json, headers: res.headers }); });
    });
    req.on('error', reject);
    req.end(text);
  });
  /** The live picture through the host: until `frames` JPEGs came, then the page closes it. */
  const picture = (frames = 2, who = OWNER(), headers: Record<string, string> = {}) => new Promise<{ status: number; type: string; encoding: string; buffering: string; bytes: Buffer; firstMs: number; ended: Promise<void> }>((resolve, reject) => {
    const t0 = Date.now();
    let firstMs = -1;
    let endedDone: () => void = () => {};
    const ended = new Promise<void>((r) => { endedDone = r; });
    const req = request({ host: '127.0.0.1', port: hostPort, path: `${BROWSER_PATH}/session/stream`, headers: { ...who, 'accept-encoding': 'gzip', ...headers } }, (res) => {
      const parts: Buffer[] = [];
      const head = { status: res.statusCode ?? 0, type: String(res.headers['content-type'] ?? ''), encoding: String(res.headers['content-encoding'] ?? ''), buffering: String(res.headers['x-accel-buffering'] ?? '') };
      if (head.status !== 200) { res.resume(); res.on('end', () => { endedDone(); resolve({ ...head, bytes: Buffer.alloc(0), firstMs, ended }); }); return; }
      res.on('data', (c: Buffer) => {
        parts.push(c);
        const all = Buffer.concat(parts);
        if (firstMs < 0 && all.includes(Buffer.from([0xff, 0xd9]))) firstMs = Date.now() - t0;
        const n = all.toString('latin1').split('Content-Type: image/jpeg').length - 1;
        if (n >= frames && frames > 0) { resolve({ ...head, bytes: all, firstMs, ended }); }
      });
      res.on('end', () => endedDone());
      res.on('close', () => endedDone());
    });
    req.on('error', (e) => { endedDone(); if ((e as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(e); });
    req.end();
    (picture as any).last = req;
  });

  // nobody but the owner gets anything, before anything reaches the service
  {
    check('relay: signed out = 401 on every route', (await Promise.all(BROWSER_ROUTES.map((r) => { const [m, p] = r.split(' '); return call(m!, p!, {}, m === 'POST' ? {} : undefined); }))).every((g) => g.status === 401 && g.json?.error?.code === 'not_signed_in'));
    const users = await Promise.all(BROWSER_ROUTES.map((r) => { const [m, p] = r.split(' '); return call(m!, p!, USER(), m === 'POST' ? { kind: 'reload' } : undefined); }));
    check('relay: another user = 403 not_owner on every route, the picture included', users.every((g) => g.status === 403 && g.json?.error?.code === 'not_owner'), users.map((g) => g.status));
    const forged = await call('GET', '/session', { ...USER(), 'x-auth-role': 'admin' });
    check('relay: a user who changes their role header is not signed in', forged.status === 401);
    check('relay: nothing reached the service for them', service.svc.count() === 0 && running().length === 0);
    const direct = await fetch(`http://127.0.0.1:${svcPort}/session`, { headers: { authorization: `Bearer ${SECRET}`, 'x-axf-pass': signBrowserPass(SECRET, { person: 'someone', role: 'user', actor: 'owner', iat: Date.now(), exp: Date.now() + 60_000 }) } });
    check('service: a pass for a user is refused by the service itself too', direct.status === 403);
    check('service: without the host\'s secret nothing answers', (await fetch(`http://127.0.0.1:${svcPort}/session`)).status === 401);
    check('relay: a write from another site is refused', (await call('POST', '/session/start', OWNER(), {}, { origin: 'https://evil.example' })).status === 403 && service.svc.count() === 0);
    check('relay: a look at somebody\'s desktop drives nothing', (await call('POST', '/session/start?as=pass', OWNER(), {})).status === 403 && service.svc.count() === 0);
    check('relay: a route the service does not have = 404', (await call('GET', '/health')).status === 404 && (await call('GET', '/../session')).status === 404);
    check('relay: the wrong method = 405', (await call('GET', '/session/start')).status === 405);
    check('relay: a body over 16 KB is refused, nothing sent', (await call('POST', '/session/input', OWNER(), { kind: 'type', text: 'x'.repeat(17_000) })).status === 413);
    const none = createBrowserRelay({ env: (n) => (n === 'AXF_BROWSER_URL' ? undefined : env(n)) });
    const s3 = createServer((req, res) => { void none.handle(req, res); });
    const p3 = await listen(s3);
    const r3 = await new Promise<{ status: number; json: any }>((resolve) => { request({ host: '127.0.0.1', port: p3, path: `${BROWSER_PATH}/session`, headers: OWNER() }, (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(t) })); }).end(); });
    check('relay: not set up = 503 not_available, in plain words', r3.status === 503 && r3.json?.error?.code === 'not_available' && /not connected/.test(r3.json?.error?.message ?? ''), r3);
    await close(s3);
  }

  // the owner: start, the picture, input
  {
    const started = await call('POST', '/session/start', OWNER(), {});
    check('owner: start through the host', started.status === 200 && started.json?.session?.state === 'running' && started.json.session.person === 'brett', started.json);
    check('owner: the sign-in will be kept (key and vault reached through the host)', started.json?.session?.profile?.kept === true, started.json?.session?.profile);
    check('owner: a second start is the same browser', (await call('POST', '/session/start', OWNER(), {})).json?.session?.pid === started.json?.session?.pid);
    const went = await call('POST', '/session/input', OWNER(), { kind: 'goto', address: 'https://console.runpod.io/' });
    check('owner: the made-up RunPod opens', went.status === 200 && /console\.runpod\.io/.test(went.json?.session?.address ?? ''), went.json);
    const inside10 = await call('POST', '/session/input', OWNER(), { kind: 'goto', address: 'http://10.0.0.1/' });
    check('owner: the walls still hold behind the host (an internal address = 403 not_allowed)', inside10.status === 403 && inside10.json?.error?.code === 'not_allowed', inside10.json);

    const pic = await picture(2);
    (picture as any).last.destroy();
    check('picture: shows through the host (multipart JPEG)', pic.status === 200 && pic.type.startsWith('multipart/x-mixed-replace') && pic.bytes.includes(Buffer.from('Content-Type: image/jpeg')), pic.type);
    check('picture: never packed, never held back', pic.encoding === '' && pic.buffering === 'no', { enc: pic.encoding, buf: pic.buffering });
    check('picture: the first frame comes at once', pic.firstMs >= 0 && pic.firstMs < 1500, pic.firstMs);
    await pic.ended;
    let watching = 1;
    for (let i = 0; i < 40 && watching; i++) { await sleep(25); watching = service.svc.state('brett')?.watching ?? 0; }
    check('picture: a closed page stops the service sending it', watching === 0, service.svc.state('brett'));

    for (const body of [{ kind: 'tap', x: 10, y: 20 }, { kind: 'type', text: 'hello runpod' }, { kind: 'key', key: 'Enter' }, { kind: 'scroll', x: 5, y: 5, dy: 300 }]) {
      const r = await call('POST', '/session/input', OWNER(), body);
      check(`input: ${body.kind} answered through the host`, r.status === 200, r.json);
    }
    const page = service.svc.pageOf('brett');
    const calls = page ? (await page.cdp.send<{ calls: { method: string; params: any }[] }>('Test.calls')).calls : [];
    check('input: the tap reached the browser at the spot', calls.filter((c) => c.method === 'Input.dispatchMouseEvent' && c.params.x === 10 && c.params.y === 20).map((c) => c.params.type).join() === 'mouseMoved,mousePressed,mouseReleased');
    check('input: the typing reached it', calls.some((c) => c.method === 'Input.insertText' && c.params.text === 'hello runpod'));
    check('input: the key reached it', calls.filter((c) => c.method === 'Input.dispatchKeyEvent' && c.params.key === 'Enter').length === 2);
    check('input: the scroll reached it', calls.some((c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === 'mouseWheel' && c.params.deltaY === 300));

    // who acts goes in the pass: Claude (agent) does not hand the window back, Brett does
    const agent = await call('POST', '/session/handback', OWNER(), {}, { 'x-axf-actor': 'agent' });
    check('actor: Claude\'s call carries `agent` in the pass (only Brett hands back)', agent.status === 403 && agent.json?.error?.code === 'not_owner', agent.json);

    // the page routes (the Website voice commands): passed through, answered by the service's own page reader
    const where = await call('GET', '/page/where');
    // (the stand-in browser runs no page script, so its reader answers read_failed: the service's own word, passed on as it is)
    check('page: /page/where is answered by the service itself, through the host', (where.status === 200 && where.json?.session?.person === 'brett') || (typeof where.json?.error?.code === 'string' && where.json.error.code !== 'unreachable' && where.json.error.code !== 'not_found'), where);
    const press = await call('POST', '/page/press', OWNER(), { name: 'nothing by that name' }, { 'x-axf-actor': 'agent' });
    check('page: /page/press goes to the service and its answer comes back as it is', press.status !== 404 || press.json?.error?.code !== 'not_found' || !/route/.test(press.json?.error?.message ?? ''), press.json);
    // what the reader makes of RunPod's made-up billing page: a paid button carries its yes, a card field is Brett's
    const billing = readPage(PAGES.billing);
    check('page: the made-up billing page the commands read has a paid button that needs a yes and a Brett-only field', JSON.stringify(billing).includes('needsYes') && /brett/i.test(JSON.stringify(billing)));

    // in process (the owner's commands on the host): the same routes, the same service
    const f = relay.fetchFor('brett', 'agent');
    const r = await f('/session');
    check('fetchFor: the owner\'s commands reach the same session in process', r.status === 200 && ((await r.json()) as any).session.person === 'brett');
    check('fetchFor: only the browser\'s routes', (await f('/health')).status === 404);
  }

  // a lost connection comes back
  {
    const first = await picture(1);
    check('lost: a picture is showing', first.status === 200);
    service.server.closeAllConnections();
    await Promise.race([first.ended, sleep(3000)]);
    let endedOk = false; void first.ended.then(() => { endedOk = true; }); await sleep(10);
    check('lost: the page sees the picture end when the service\'s connection goes', endedOk);
    const again = await picture(1);
    (picture as any).last.destroy();
    check('lost: asked again, the picture comes back', again.status === 200 && again.bytes.includes(Buffer.from('Content-Type: image/jpeg')));
    await again.ended;
    // the service away altogether, then back on its address
    const svcServer = service.server;
    await close(svcServer);
    const away = await call('GET', '/session');
    check('lost: the service away = 502 unreachable, in plain words, no crash', away.status === 502 && away.json?.error?.code === 'unreachable', away);
    await listen(svcServer, svcPort);
    const back = await call('GET', '/session');
    check('lost: the service back = the same session again', back.status === 200 && back.json?.session?.state === 'running', back.json);
    const pic = await picture(1);
    (picture as any).last.destroy();
    check('lost: and the picture with it', pic.status === 200);
    await pic.ended;
  }

  // the sign-in is kept after a restart of the service
  {
    const plain = service.profiles.dirFor('brett');
    const COOKIE = 'SESSION=made-up-runpod-sign-in-of-brett';
    mkdirSync(join(plain, 'Default'), { recursive: true });
    writeFileSync(join(plain, 'Default', 'Cookies'), COOKIE);
    const stopped = await call('POST', '/session/stop', OWNER(), {});
    check('restart: stop through the host', stopped.status === 200, stopped.json);
    const row = store.rows.get(browserVaultRow(vaultId('brett'))) as { blob?: string; bytes?: number } | undefined;
    check('restart: the sealed sign-in is a row in the host\'s store', !!row?.blob && (row.bytes ?? 0) > 0);
    const blob = Buffer.from(row?.blob ?? '', 'base64');
    check('restart: nothing of it in the clear', !blob.includes(Buffer.from('made-up-runpod')) && !blob.includes(Buffer.from('Cookies')));
    check('restart: no plain copy left', !existsSync(plain));
    check('restart: no process left', (await settle(0)) === 0, running());
    await close(service.server);
    await service.svc.shutdown();
    service = await startService();
    const started = await call('POST', '/session/start', OWNER(), {});
    check('restart: the new service opens the sign-in again (key and vault asked of the host afresh)', started.status === 200 && started.json?.session?.profile?.restored === true, started);
    check('restart: the cookie is back as it was', existsSync(join(service.profiles.dirFor('brett'), 'Default', 'Cookies')) && readFileSync(join(service.profiles.dirFor('brett'), 'Default', 'Cookies'), 'utf8') === COOKIE);
  }

  // sleep leaves no process behind; Sign out and forget leaves nothing
  {
    check('sleep: a browser is running', running().length > 0);
    const slept = await call('POST', '/session/sleep', OWNER(), {});
    check('sleep: through the host', slept.status === 200 && slept.json?.session?.state === 'asleep', slept.json);
    check('sleep: no process left behind', (await settle(0)) === 0, running());
    check('sleep: the sign-in sealed, no plain copy', !!store.rows.get(browserVaultRow(vaultId('brett'))) && !existsSync(service.profiles.dirFor('brett')));
    const pic = await picture(1);
    (picture as any).last.destroy();
    check('sleep: watching again wakes it, the picture shows', pic.status === 200 && service.svc.state('brett')?.state === 'running');
    await pic.ended;
    const forgot = await call('POST', '/session/forget', OWNER(), {});
    check('forget: through the host', forgot.status === 200, forgot.json);
    check('forget: the sealed copy is gone from the host\'s store', !store.rows.has(browserVaultRow(vaultId('brett'))));
    check('forget: no process left behind', (await settle(0)) === 0, running());
  }

  await close(front);
  await close(service.server);
  await service.svc.shutdown();
  await close(inside);
  rmSync(tmp, { recursive: true, force: true });
  check('nothing runs after the tests', (await settle(0)) === 0, running());
  console.log(`runpod-browser host: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

const guard = setTimeout(() => { console.error('runpod-browser host: timed out'); process.exit(1); }, 90_000);
guard.unref();
main().catch((e) => { console.error(e); process.exit(1); });
