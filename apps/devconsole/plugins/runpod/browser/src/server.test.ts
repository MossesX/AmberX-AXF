/**
 * The browser service core: start, stop, sleep, wake, the live picture, input, and that no process is ever left
 * behind (processes are counted before and after every case, and the service is killed hard in the crash case).
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/browser/src/server.test.ts
 *
 * Chromium is stood in by test/fake-chromium.mjs (same process groups, same DevTools pipe, same shutdown on a closed
 * pipe). Set AXF_BROWSER_REAL_CHROMIUM=<binary> to also run one real Chromium through start, a frame and stop.
 */
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromiumArgs, launch } from './browser';
import { signPass } from './auth';
import { IDLE_MS, createBrowserService, defaultAllowed, httpHandler, secretOwner, type Clock } from './server';
import { CdpPipe } from './stream';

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
const codeOf = async (fn: () => unknown): Promise<string> => { try { await fn(); return 'ok'; } catch (e) { return String((e as { code?: string })?.code ?? 'threw'); } };

/** Every live process running the given file (the stand-in browser and its renderers), anywhere on the machine. */
function running(file = FAKE): number[] {
  const out: number[] = [];
  for (const n of readdirSync('/proc')) {
    if (!/^\d+$/.test(n)) continue;
    try {
      const stat = readFileSync(`/proc/${n}/stat`, 'utf8');
      if (stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) === 'Z') continue;
      if (readFileSync(`/proc/${n}/cmdline`, 'utf8').split('\0').includes(file)) out.push(Number(n));
    } catch { /* gone */ }
  }
  return out;
}
async function settle(want: number, file = FAKE, ms = 6000): Promise<number> {
  const until = Date.now() + ms;
  let n = running(file).length;
  while (n !== want && Date.now() < until) { await sleep(50); n = running(file).length; }
  return n;
}

class FakeClock implements Clock { t = 1_000_000; now() { return this.t; } advance(ms: number) { this.t += ms; } }

const tmp = mkdtempSync(join(tmpdir(), 'axf-browser-'));
const profiles = join(tmp, 'profiles');

function service(extra: Partial<Parameters<typeof createBrowserService>[0]> = {}) {
  // the core's cases run on its open wall (http, https); the walls have their own test (walls.test.ts)
  return createBrowserService({ binary: FAKE, profileRoot: profiles, allowed: defaultAllowed, ...extra });
}

/** What reached the stand-in browser of a session, over the session's own pipe (it records every call). */
async function callsOf(svc: ReturnType<typeof service>, person: string): Promise<{ method: string; params: any }[]> {
  const page = svc.pageOf(person);
  if (!page) return [];
  return (await page.cdp.send<{ calls: { method: string; params: any }[] }>('Test.calls')).calls;
}

async function main() {
  const baseline = running().length;
  check('nothing runs before the tests', baseline === 0, { baseline });

  // ---- browser.ts: one process group, ended whole ----------------------------------------------------------------
  {
    const args = chromiumArgs({ binary: FAKE, profileDir: '/p', marker: 'm' });
    check('the browser talks over a pipe, not a port', args.includes('--remote-debugging-pipe') && !args.some((a) => a.startsWith('--remote-debugging-port')));
    check('the browser carries the marker and limits', args.includes('--axf-browser-service=m') && args.some((a) => a.startsWith('--renderer-process-limit=')) && args.some((a) => a.includes('max-old-space-size')));
    const b = launch({ binary: FAKE, profileDir: join(profiles, 'raw'), marker: 'raw' });
    check('launch: the browser and its 2 renderers run', (await settle(3)) === 3, running());
    const pipe = new CdpPipe(b.input, b.output);
    const { calls } = await pipe.send<{ calls: unknown[] }>('Test.calls');
    check('launch: the pipe answers', Array.isArray(calls));
    await b.end();
    check('end: the whole process group is gone', (await settle(0)) === 0, running());
  }

  // ---- start, stop, one session per person --------------------------------------------------------------------------
  {
    const svc = service({ maxSessions: 2 });
    const before = running().length;
    const [a1, a2] = await Promise.all([svc.start('brett'), svc.start('brett')]);
    check('two starts at once for one person give one session', a1.pid === a2.pid && a1.pid !== null, { a1, a2 });
    const a3 = await svc.start('brett');
    check('a third start gives the same session', a3.pid === a1.pid);
    check('start: one browser (3 processes) for that person', (await settle(before + 3)) === before + 3, running());
    const b = await svc.start('other');
    check('another person gets a session of their own', b.pid !== a1.pid && b.person === 'other');
    check('another person does not see the first one\'s session', svc.state('other')?.pid === b.pid && svc.state('nobody') === null);
    check('the most sessions at once holds', (await codeOf(() => svc.start('third'))) === 'busy');
    check('a refused start leaves no browser', (await settle(before + 6)) === before + 6, running());
    const profile = join(profiles, 'brett');
    check('the person has a profile folder of their own', existsSync(profile));
    check('stop: answers stopped', (await svc.stop('brett')).stopped === true);
    check('stop: that person\'s browser is gone', (await settle(before + 3)) === before + 3, running());
    check('stop: the plain profile folder goes with it', !existsSync(profile));
    check('stop: a second stop is a no-op', (await svc.stop('brett')).stopped === false);
    await svc.shutdown();
    check('shutdown: nothing left behind', (await settle(before)) === before, running());
  }

  // ---- sleep and wake -------------------------------------------------------------------------------------------------
  {
    const svc = service();
    const before = running().length;
    const s = await svc.start('brett');
    await svc.input('brett', { kind: 'goto', address: 'https://example.com/page' });
    const asleep = await svc.sleep('brett');
    check('sleep: state asleep, and why', asleep.state === 'asleep' && asleep.sleptBecause === 'asked' && asleep.pid === null);
    check('sleep: the address is kept', asleep.address === 'https://example.com/page', asleep);
    check('sleep: no process left behind', (await settle(before)) === before, running());
    check('input while asleep is refused', (await codeOf(() => svc.input('brett', { kind: 'reload' }))) === 'not_running');
    const woke = await svc.wake('brett');
    check('wake: a new browser', woke.state === 'running' && woke.pid !== null && woke.pid !== s.pid);
    check('wake: back where it was', woke.address === 'https://example.com/page', woke);
    check('wake: one browser again', (await settle(before + 3)) === before + 3, running());
    await svc.stop('brett');
    check('wake then stop: no process left behind', (await settle(before)) === before, running());
  }

  // ---- it sleeps after 10 minutes with nobody watching (made-up clock) --------------------------------------------------
  {
    const clock = new FakeClock();
    const svc = service({ clock });
    const before = running().length;
    await svc.start('brett');
    clock.advance(IDLE_MS - 1000); await svc.tick();
    check('idle: still running just under 10 minutes', svc.state('brett')?.state === 'running');
    const frames: number[] = [];
    const stop = await svc.watch('brett', (f) => frames.push(f.jpeg.length));
    clock.advance(IDLE_MS * 3); await svc.tick();
    check('idle: someone watching keeps it awake however long', svc.state('brett')?.state === 'running' && svc.state('brett')?.watching === 1);
    await sleep(200);
    check('watch: frames of the live picture arrive', frames.length > 0, frames.length);
    stop();
    check('watch: the viewer is gone', svc.state('brett')?.watching === 0);
    clock.advance(IDLE_MS - 1); await svc.tick();
    check('idle: 10 minutes after the last viewer left, minus a moment, still running', svc.state('brett')?.state === 'running');
    clock.advance(1); await svc.tick();
    const st = svc.state('brett');
    check('idle: at 10 minutes with nobody watching it sleeps', st?.state === 'asleep' && st.sleptBecause === 'nobody_watching', st);
    check('idle sleep: no process left behind', (await settle(before)) === before, running());
    const frames2: number[] = [];
    const stop2 = await svc.watch('brett', (f) => frames2.push(f.jpeg.length));
    check('watching a sleeping session wakes it', svc.state('brett')?.state === 'running');
    stop2();
    await svc.shutdown();
    check('idle case: nothing left behind', (await settle(before)) === before, running());
  }

  // ---- input and the allowed() hook --------------------------------------------------------------------------------
  {
    const seen: string[] = [];
    const svc = service({ allowed: (a) => { seen.push(a); return !a.includes('blocked.example') && !a.startsWith('http://10.'); } });
    const before = running().length;
    await svc.start('brett');
    check('goto: an allowed address goes', (await codeOf(() => svc.input('brett', { kind: 'goto', address: 'https://ok.example/' }))) === 'ok');
    check('goto: a refused address is refused', (await codeOf(() => svc.input('brett', { kind: 'goto', address: 'https://blocked.example/' }))) === 'not_allowed');
    check('goto: not a web address', (await codeOf(() => svc.input('brett', { kind: 'goto', address: 'nope' }))) === 'bad_address');
    await svc.input('brett', { kind: 'tap', x: 10, y: 20 });
    await svc.input('brett', { kind: 'type', text: 'hello' });
    await svc.input('brett', { kind: 'key', key: 'Enter' });
    await svc.input('brett', { kind: 'scroll', x: 5, y: 5, dy: 300 });
    await svc.input('brett', { kind: 'goto', address: 'https://ok.example/two' });
    await svc.input('brett', { kind: 'back' });
    await svc.input('brett', { kind: 'reload' });
    check('input: an unknown kind is refused', (await codeOf(() => svc.input('brett', { kind: 'nope' } as any))) === 'bad_input');
    check('input: a position that is not a number is refused', (await codeOf(() => svc.input('brett', { kind: 'tap', x: NaN, y: 1 }))) === 'bad_input');
    check('input: an unknown key is refused', (await codeOf(() => svc.input('brett', { kind: 'key', key: 'F13' as any }))) === 'bad_key');
    await sleep(100);
    check('allowed() runs before every request the page makes', seen.includes('https://ok.example/app.js') && seen.includes('http://10.0.0.1/internal'), seen);
    const calls = await callsOf(svc, 'brett');
    const methods = calls.map((c) => c.method);
    const navs = calls.filter((c) => c.method === 'Page.navigate').map((c) => c.params.url);
    check('goto: a refused address never reaches the browser', !navs.includes('https://blocked.example/') && navs.includes('https://ok.example/'), navs);
    check('tap: move, press and release at the spot', calls.filter((c) => c.method === 'Input.dispatchMouseEvent' && c.params.x === 10 && c.params.y === 20).map((c) => c.params.type).join() === 'mouseMoved,mousePressed,mouseReleased');
    check('typing: inserted as text', calls.some((c) => c.method === 'Input.insertText' && c.params.text === 'hello'));
    check('key: down and up', calls.filter((c) => c.method === 'Input.dispatchKeyEvent' && c.params.key === 'Enter').length === 2);
    check('scroll: a wheel event', calls.some((c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === 'mouseWheel' && c.params.deltaY === 300));
    check('back and reload reach the browser', methods.includes('Page.navigateToHistoryEntry') && methods.includes('Page.reload'));
    check('requests refused by allowed() are failed in the browser', calls.some((c) => c.method === 'Fetch.failRequest') && calls.some((c) => c.method === 'Fetch.continueRequest'));
    const st = svc.state('brett');
    check('back: the address is the one before', st?.address === 'https://ok.example/', st);
    await svc.shutdown();
    check('input case: nothing left behind', (await settle(before)) === before, running());
  }

  // ---- the browser crashes: its leftovers are ended, the session sleeps and wakes -----------------------------------------
  {
    const svc = service();
    const before = running().length;
    await svc.start('brett');
    check('crash: one browser runs', (await settle(before + 3)) === before + 3);
    // the browser process dies the hard way and leaves its renderers running
    const s = svc.state('brett')!;
    process.kill(s.pid!, 'SIGKILL');
    let st = svc.state('brett');
    for (let i = 0; i < 100 && st?.state !== 'asleep'; i++) { await sleep(50); st = svc.state('brett'); }
    check('crash: the session says the browser crashed', st?.state === 'asleep' && st.sleptBecause === 'browser_crashed', st);
    check('crash: the renderers it left are ended too', (await settle(before)) === before, running());
    const woke = await svc.wake('brett');
    check('crash: wake starts a new browser', woke.state === 'running' && woke.pid !== s.pid);
    await svc.shutdown();
    check('crash case: nothing left behind', (await settle(before)) === before, running());
  }

  // ---- memory budget of the whole group ------------------------------------------------------------------------------
  {
    const svc = service({ memBytes: 1 });
    const before = running().length;
    await svc.start('brett');
    await svc.tick();
    const st = svc.state('brett');
    check('over memory: the browser is ended and the session says why', st?.state === 'asleep' && st.sleptBecause === 'over_memory', st);
    check('over memory: no process left behind', (await settle(before)) === before, running());
    await svc.shutdown();
  }

  // ---- HTTP: owner() on every route, the picture as a stream ---------------------------------------------------------------
  {
    const SECRET = 'a-secret-shared-by-the-host-and-the-browser-0123456789';
    const svc = service();
    const before = running().length;
    const server = createServer(httpHandler(svc, secretOwner(SECRET)));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const call = (method: string, path: string, person?: string, body?: unknown, secret = SECRET) => new Promise<{ status: number; json: any }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, method, path, headers: { authorization: `Bearer ${secret}`, ...(person ? { 'x-axf-person': person } : {}), 'content-type': 'application/json' } }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (c) => parts.push(c));
        res.on('end', () => { const t = Buffer.concat(parts).toString('utf8'); resolve({ status: res.statusCode ?? 0, json: t ? JSON.parse(t) : null }); });
      });
      req.on('error', reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
    check('http: a wrong secret is refused', (await call('GET', '/health', 'brett', undefined, 'x'.repeat(54))).status === 401);
    check('http: no person is refused', (await call('GET', '/health')).status === 401);
    const started = await call('POST', '/session/start', 'brett');
    check('http: start', started.status === 200 && started.json.session.state === 'running', started);
    check('http: another person sees no session', (await call('GET', '/session', 'other')).json.session === null);
    check('http: another person cannot drive it', (await call('POST', '/session/input', 'other', { kind: 'reload' })).status === 409);
    check('http: input', (await call('POST', '/session/input', 'brett', { kind: 'tap', x: 1, y: 2 })).status === 200);
    check('http: a refused address is 403', (await call('POST', '/session/input', 'brett', { kind: 'goto', address: 'file:///etc/passwd' })).status === 403);
    const got = await new Promise<{ type: string; bytes: Buffer }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/session/stream', headers: { authorization: `Bearer ${SECRET}`, 'x-axf-person': 'brett' } }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (c) => { parts.push(c); if (Buffer.concat(parts).includes(Buffer.from([0xff, 0xd9]))) { req.destroy(); resolve({ type: String(res.headers['content-type']), bytes: Buffer.concat(parts) }); } });
      });
      req.on('error', (e) => { if ((e as any).code !== 'ECONNRESET') reject(e); });
      req.end();
    });
    check('http: the stream is multipart JPEG', got.type.startsWith('multipart/x-mixed-replace') && got.bytes.includes(Buffer.from('Content-Type: image/jpeg')), got.type);
    await sleep(100);
    check('http: a closed stream stops watching', svc.state('brett')?.watching === 0);
    check('http: sleep', (await call('POST', '/session/sleep', 'brett')).json.session.state === 'asleep');
    check('http: wake', (await call('POST', '/session/wake', 'brett')).json.session.state === 'running');
    check('http: stop', (await call('POST', '/session/stop', 'brett')).json.stopped === true);
    check('http: unknown route', (await call('GET', '/nope', 'brett')).status === 404);
    await new Promise((r) => server.close(r));
    await svc.shutdown();
    check('http case: nothing left behind', (await settle(before)) === before, running());
  }

  // ---- the service is killed hard: its browsers go with it -------------------------------------------------------------
  {
    const before = running().length;
    const SECRET = 'a-secret-shared-by-the-host-and-the-browser-0123456789';
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
    const port = (probe.address() as AddressInfo).port;
    await new Promise((r) => probe.close(r));
    const child = spawn(process.execPath, [...process.execArgv, join(here, 'server.ts')], {
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', AXF_BROWSER_SECRET: SECRET, AXF_CHROMIUM: FAKE, AXF_BROWSER_PROFILES: join(tmp, 'crash-profiles'), AXF_BROWSER_VAULT: 'off' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout!.on('data', (c) => { out += c; });
    child.stderr!.on('data', (c) => { out += c; });
    for (let i = 0; i < 200 && !out.includes('listening'); i++) await sleep(50);
    check('crash test: the service runs as its own process', out.includes('listening'), out);
    const started = await new Promise<number>((resolve) => {
      const req = request({ host: '127.0.0.1', port, method: 'POST', path: '/session/start', headers: { authorization: `Bearer ${SECRET}`, 'x-axf-pass': signPass(SECRET, { person: 'brett', role: 'owner', actor: 'owner', iat: Date.now(), exp: Date.now() + 60_000 }) } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); });
      req.on('error', () => resolve(0));
      req.end();
    });
    check('crash test: a session started in it', started === 200);
    check('crash test: its browser runs', (await settle(before + 3)) === before + 3, running());
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));
    check('crash test: killed hard, the service leaves no process behind', (await settle(before)) === before, running());
  }

  // ---- a hung browser left from an earlier run is ended at start -------------------------------------------------------
  {
    const before = running().length;
    const hung = spawn(FAKE, ['--axf-fake-hang', '--axf-browser-service=old'], { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    check('sweep: a hung leftover runs', (await settle(before + 3)) === before + 3, running());
    (hung.stdio[3] as any).destroy(); (hung.stdio[4] as any).destroy(); hung.unref();
    await sleep(200);
    check('sweep: the leftover ignores its closed pipe (hung)', running().length === before + 3);
    const svc = service();
    const ended = await svc.sweepLeftovers();
    check('sweep: it names the group it ended', ended.length === 1 && ended[0] === hung.pid, ended);
    check('sweep: no leftover is left', (await settle(before)) === before, running());
  }

  // ---- optional: one real Chromium ------------------------------------------------------------------------------------
  const real = process.env.AXF_BROWSER_REAL_CHROMIUM;
  if (real) {
    const svc = createBrowserService({ binary: real, profileRoot: join(tmp, 'real') });
    const before = running(real).length;
    const s = await svc.start('brett');
    check('real: Chromium starts', s.state === 'running' && s.pid !== null, s);
    check('real: it runs as a group of processes', running(real).length > before, running(real));
    const frames: Buffer[] = [];
    const stop = await svc.watch('brett', (f) => frames.push(f.jpeg));
    await svc.input('brett', { kind: 'type', text: 'x' });
    for (let i = 0; i < 100 && !frames.length; i++) await sleep(50);
    stop();
    check('real: a JPEG frame of the live picture arrives', frames.length > 0 && frames[0][0] === 0xff && frames[0][1] === 0xd8, frames.length);
    await svc.sleep('brett');
    check('real: sleep leaves no Chromium process', (await settle(before, real, 10000)) === before, running(real));
    await svc.wake('brett');
    await svc.stop('brett');
    check('real: stop leaves no Chromium process', (await settle(before, real, 10000)) === before, running(real));
  }

  check('nothing runs after the tests', (await settle(baseline)) === baseline, running());
  rmSync(tmp, { recursive: true, force: true });
  console.log(`browser service: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

const limit = setTimeout(() => { console.error('FAIL the test took more than 120 s'); process.exit(1); }, 120_000);
limit.unref();
main().catch((e) => { console.error(e); process.exit(1); });
