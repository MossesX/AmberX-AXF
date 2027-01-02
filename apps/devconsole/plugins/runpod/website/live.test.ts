/**
 * The Website tab for real: the RunPod plugin loaded through the real shell and the host's plugin source, the host's
 * real relay, callbacks and `amberx.browser` command (apps/devconsole/server/host.ts), the real browser service
 * (services/runpod-browser) with its stand-in Chromium, a made-up RunPod site (a made-up resolver puts runpod.io on a
 * public address; nothing leaves the machine), and the real page (desk/page.mjs, served whole by the real host) in a
 * real browser on a phone and on a wide screen.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/website/live.test.ts            (the page part needs AXF_PLAYWRIGHT)
 *
 * Fails when:
 *   - with no RunPod key the tab does not keep its empty state (saying RunPod is not connected and what the tab shows
 *     once it is), or a browser is started
 *   - the picture does not show through the host; a tap, typing, a key or a scroll does not reach the browser
 *   - a lost connection (the service away and back) does not come back, in the tab and in the picture
 *   - another user (through the relay or the command) reaches the browser
 *   - the sign-in is not kept after the service restarts; sleep leaves a process behind
 *   - Take over and Give back do not change who holds the site, or the website-lock table does not say so
 *   - the ring does not show where Claude is about to press
 *   - a site that refuses this browser does not make the tab say so and open it in the phone's own browser
 *   - on a phone or wide: the live picture does not draw, a tap / typing / the wheel on it does not reach the
 *     browser, the panel does not show beside another tab, or the tab does not work after a reload
 * Processes are counted before and after.
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http, { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAmberxShell } from '../../../../../framework/core/amberx-shell';
import { createPluginLoader } from '../../../../../framework/core/amberx-plugin-loader';
import { pageProblems } from '../../../../../framework/core/engines/page';
import { readPluginFolders, loadHostFiles } from '../../../server/files';
import { pluginSource } from '../../../server/plugins';
import { HOST_DOMAIN, HOST_ENV, browserCommand, createBrowserCallbacks, createBrowserRelay, createHost, wallSign, BROWSER_PATH } from '../../../server/host';
import { createBrowserService, httpHandler } from '../../../../../services/runpod-browser/src/server';
import { ownerOnly } from '../../../../../services/runpod-browser/src/auth';
import { createPolicy } from '../../../../../services/runpod-browser/src/policy';
import { createProfiles, hostVault, keyFromHost } from '../../../../../services/runpod-browser/src/profile';
import { currentWebsite } from './viewer';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../../../../..');
const FAKE = join(ROOT, 'services', 'runpod-browser', 'test', 'fake-chromium.mjs');
chmodSync(FAKE, 0o755);

let failed = 0; let passed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail !== '' ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)?.slice(0, 900)}` : ''}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => unknown, ms = 6000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return true; await sleep(50); } return !!(await f()); };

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
const settle = async (want: number, ms = 6000) => { const end = Date.now() + ms; let n = running().length; while (n !== want && Date.now() < end) { await sleep(50); n = running().length; } return n; };

const SECRET = 'browser-secret-shared-by-host-and-service-0123456789';
const WALL = 'wall-secret-of-the-hub-for-this-test-0123456789abcdef';
const PUBLIC = '104.18.0.1';
const listen = (server: Server, port = 0) => new Promise<number>((r) => server.listen(port, '127.0.0.1', () => r((server.address() as AddressInfo).port)));
const close = (server: Server) => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
const wall = (user: string, role: 'admin' | 'user') => {
  const ts = Math.floor(Date.now() / 1000);
  const perms = role === 'admin' ? '*' : '';
  return { host: HOST_DOMAIN, 'x-auth-via': 'session', 'x-auth-user': user, 'x-auth-role': role, 'x-auth-perms': perms, 'x-auth-sig': wallSign(WALL, user, role, perms, HOST_DOMAIN, ts) };
};

/* ---------------------------------------------------------------- a made-up RunPod API (the key is taken) */
const answer = (status: number, body: unknown) => ({ status, ok: status < 400, text: async () => JSON.stringify(body), json: async () => body, body: null });
const realFetch = globalThis.fetch;
globalThis.fetch = (async (u: any, init: any = {}) => {
  const at = new URL(String(u));
  if (at.hostname !== 'rest.runpod.io' && at.hostname !== 'api.runpod.io') return realFetch(u, init);
  const route = at.pathname;
  if (route.endsWith('/pods')) return answer(200, []);
  if (/balance/.test(route) || /user/.test(route)) return answer(200, { balanceAmount: 25, clientBalance: 25, billingMode: 'PREPAID' });
  if (/limits/.test(route)) return answer(200, { spendRate: { limit: null, current: 0 } });
  if (/gpus|cpus|templates|volumes|datacenters|registries/.test(route)) return answer(200, []);
  return answer(200, {});
}) as typeof fetch;

async function main() {
  check('nothing runs before the tests', running().length === 0, running());
  const tmp = mkdtempSync(join(tmpdir(), 'axf-runpod-website-live-'));

  /* ------------------------------------------------ the shell, the store on axHub (in memory), the plugin */
  const { createDataStore, memoryBackend, ownerStore } = await import(`../../../../../framework/core/data-store.${'mjs'}`);
  const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const owners = new Set<string>();
  const storeOf = (o: string) => { owners.add(o); return ownerStore(data, o); };
  const pluginOwner = () => [...owners].find((o) => /runpod/.test(o)) ?? 'plugins/runpod';
  const shell = createAmberxShell({ store: storeOf });
  shell.install({ id: 'phone-connect', label: 'Phone Connect (made up)', commands: [{ id: 'tell', label: 'Tell my phone', run: () => ({ queued: true }) }] } as any);
  const folders = readPluginFolders(resolve(here, '../..')).filter((f: any) => f.folder === 'runpod');
  const loader = createPluginLoader({ shell, source: pluginSource(folders, { claude: (async (a: any) => ({ purpose: a.purpose, text: 'Made-up Claude.' })) as any, log: () => {} }), store: storeOf });
  const loaded = await loader.load('runpod');
  check('the plugin loads through the host\'s plugin source', loaded.ok, loaded);
  const run = (c: string, a: Record<string, unknown> = {}) => shell.run(c, a) as Promise<any>;
  const manifest = folders[0]!.manifest as any;
  const registered = new Set(shell.commands('runpod').map((c) => c.id));
  const websiteIds = manifest.commands.map((c: any) => c.id).filter((id: string) => id.startsWith('website.'));
  check(`every Website command is registered through the shell (${websiteIds.length})`, websiteIds.length >= 23 && websiteIds.every((id: string) => registered.has(`runpod.${id}`)), websiteIds.filter((id: string) => !registered.has(`runpod.${id}`)));
  check('the website-lock table is the plugin\'s own', manifest.tables.some((t: any) => t.id === 'website-lock'));

  /* ------------------------------------------------ the host's callbacks, the real service, the relay, amberx.browser */
  const hostStore = new Map<string, unknown>();
  const vaultStore = { value: async (rel: string, fb: unknown = null) => (hostStore.has(rel) ? JSON.parse(JSON.stringify(hostStore.get(rel))) : fb), set: async (rel: string, v: unknown) => { hostStore.set(rel, JSON.parse(JSON.stringify(v))); return v; }, delete: async (rel: string) => { hostStore.delete(rel); return true; } };
  const envs: Record<string, string> = { [HOST_ENV.secret]: WALL, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'website-live', AXF_BROWSER_SECRET: SECRET };
  const env = (n: string) => envs[n];
  const callbacks = createBrowserCallbacks({ env, store: () => vaultStore });
  const inside = createServer((req, res) => { void callbacks.handle(req, res); });
  const cbPort = await listen(inside);
  const policy = createPolicy({ resolve: async (h) => { if (h === 'console.runpod.io' || h === 'runpod.io') return [PUBLIC]; throw new Error('ENOTFOUND'); }, cacheMs: 0 });
  const root = join(tmp, 'profiles');
  let svcPort = 0;
  const startService = async () => {
    const profiles = createProfiles({ root, vault: hostVault(`http://127.0.0.1:${cbPort}/browser/vault`, SECRET), key: keyFromHost(`http://127.0.0.1:${cbPort}/browser/key`, SECRET) });
    const svc = createBrowserService({ binary: FAKE, profileRoot: root, policy, profiles });
    const server = createServer(httpHandler(svc, ownerOnly({ secret: SECRET })));
    svcPort = await listen(server, svcPort);
    envs.AXF_BROWSER_URL = `http://127.0.0.1:${svcPort}`;
    return { svc, server, profiles };
  };
  let service = await startService();
  const relay = createBrowserRelay({ env });
  let who: { role: string; id: string } | null = { role: 'owner', id: 'brett' };
  const added = shell.extend([browserCommand({ relay, who: () => who })]);
  check('the host\'s amberx.browser command is added to the shell', added.ok, added);
  const calls = async () => { const page = service.svc.pageOf('brett'); return page ? (await page.cdp.send('Test.calls')).calls as { method: string; params: any }[] : []; };
  const lockRow = async () => (await storeOf(pluginOwner()).value('tables/website-lock/lock-owner.json', null)) as any;

  const walk = (bs: any[]): any[] => { const out: any[] = []; for (const b of bs ?? []) { out.push(b); if (Array.isArray(b.blocks)) out.push(...walk(b.blocks)); } return out; };
  const screenOf = async (width: number) => { const d = await run('runpod.screen', { width }); return { d, all: walk(d.blocks ?? []) }; };

  /* ------------------------------------------------ no key: the empty state, nothing started */
  await run('runpod.tab.show', { tab: 'website' });
  {
    const { d, all } = await screenOf(1200);
    check('no key: the page is a valid page@1 document', d.ok && !pageProblems(d).length, pageProblems(d));
    const empty = all.find((b) => b.kind === 'state' && b.state === 'empty');
    check('no key: the Website tab keeps its empty state, saying RunPod is not connected and what the tab shows once it is', !!empty && /not connected/i.test(`${empty.title} ${all.find((b) => b.id === 'not-connected')?.title ?? ''}`) && /RunPod's own site shows here, live/.test(empty.text) && (empty.actions ?? []).some((a: any) => a.command === 'runpod.connect.show'), all.filter((b) => b.kind === 'state' || b.kind === 'note'));
    check('no key: no live picture, no browser started', !all.some((b) => b.live) && service.svc.count() === 0 && running().length === 0);
    const tap = await run('runpod.website.reload');
    check('no key: a press of the website says RunPod is not connected, and starts nothing', tap.ok === false && /not connected/i.test(tap.message ?? '') && service.svc.count() === 0, tap);
    const out = await run('runpod.website.outside');
    check('no key: the phone\'s own browser still opens RunPod', out.ok && /^https:\/\/console\.runpod\.io/.test(out.openUrl ?? ''), out);
  }
  const key = await run('runpod.connect.save', { key: 'rpa_MADEUPKEY0123456789ABCDEF' });
  check('a RunPod key is kept (made-up RunPod takes it)', key.ok && key.done !== false, key);

  /* ------------------------------------------------ with a key: the tab opens the site through the host */
  let live: any = null;
  {
    const { d, all } = await screenOf(1200);
    check('the Website tab draws a valid page', d.ok && !pageProblems(d).length, pageProblems(d));
    check('the browser started through amberx.browser and opened RunPod', service.svc.count() === 1 && /console\.runpod\.io/.test(service.svc.state('brett')?.address ?? ''), service.svc.state('brett'));
    const first = await screenOf(1200);
    live = first.all.find((b) => b.live)?.live;
    check('the live section says where the picture is, its commands and what the page asks', live?.stream === `${BROWSER_PATH}/session/stream` && live.input?.tap === 'runpod.website.tap' && live.input.scroll === 'runpod.website.scroll' && live.input.type === 'runpod.website.type' && live.input.key === 'runpod.website.key' && live.watch === 'runpod.website.now' && live.site?.width === 1280, live);
    void all;
  }
  const front = createServer((req, res) => { void relay.handle(req, res); });
  const frontPort = await listen(front);
  const picture = (who: Record<string, string>) => new Promise<{ status: number; frames: number }>((resolveP) => {
    const req = request({ host: '127.0.0.1', port: frontPort, path: `${BROWSER_PATH}/session/stream`, headers: who }, (res) => {
      if (res.statusCode !== 200) { res.resume(); resolveP({ status: res.statusCode ?? 0, frames: 0 }); return; }
      let n = 0; let text = '';
      res.on('data', (c: Buffer) => { text += c.toString('latin1'); n = text.split('Content-Type: image/jpeg').length - 1; if (n >= 2) { req.destroy(); resolveP({ status: 200, frames: n }); } });
      res.on('close', () => resolveP({ status: res.statusCode ?? 0, frames: n }));
    });
    req.on('error', () => resolveP({ status: 0, frames: 0 }));
    req.end();
  });
  {
    const pic = await picture(wall('brett', 'admin'));
    check('the picture shows: the page\'s stream address answers JPEG frames for the owner', pic.status === 200 && pic.frames >= 2, pic);
    for (const [c, a] of [['runpod.website.tap', { x: 30, y: 40 }], ['runpod.website.type', { text: 'hello runpod' }], ['runpod.website.key', { key: 'Enter' }], ['runpod.website.scroll', { x: 5, y: 5, dy: 300 }]] as const) {
      const r = await run(c, a);
      check(`${c} is answered`, r.ok, r);
    }
    const cs = await calls();
    check('tap: reaches the browser at the spot', cs.filter((x) => x.method === 'Input.dispatchMouseEvent' && x.params.x === 30 && x.params.y === 40).length >= 2);
    check('type: reaches the browser', cs.some((x) => x.method === 'Input.insertText' && x.params.text === 'hello runpod'));
    check('key: reaches the browser', cs.some((x) => x.method === 'Input.dispatchKeyEvent' && x.params.key === 'Enter'));
    check('scroll: reaches the browser', cs.some((x) => x.method === 'Input.dispatchMouseEvent' && x.params.type === 'mouseWheel' && x.params.deltaY === 300));
  }

  /* ------------------------------------------------ another user is refused */
  {
    const before = (await calls()).length;
    const pic = await picture(wall('someone', 'user'));
    check('another user: the picture is refused by the host (403)', pic.status === 403, pic);
    who = { role: 'user', id: 'someone' };
    const r = await run('runpod.website.tap', { x: 1, y: 1 });
    const now = await run('runpod.website.reload');
    who = { role: 'owner', id: 'brett' };
    check('another user: amberx.browser refuses them, nothing reaches the browser', r.ok === false && now.ok === false && (await calls()).length === before && service.svc.count() === 1, [r, now]);
    const direct = await run('amberx.browser', { method: 'GET', route: '/session/stream' });
    check('amberx.browser never carries the picture (the page reads it from the relay)', direct.ok === false, direct);
    const listed = shell.commands().find((c) => c.id === 'amberx.browser');
    check('amberx.browser is a host command (never offered outside the console)', listed?.effect === 'host', listed);
  }

  /* ------------------------------------------------ Take over, Give back, the lock table, the ring */
  {
    const t = await run('runpod.website.takeover');
    await until(async () => (await lockRow())?.holder === 'brett');
    const row = await lockRow();
    const now = await run('runpod.website.now');
    check('Take over: the window is Brett\'s and the website-lock table says so', t.ok && row?.holder === 'brett' && row.why === 'took_over' && now.holder === 'brett', [t, row, now]);
    const web = currentWebsite()!;
    const refused = await web.claude({ kind: 'tap', x: 100, y: 100 });
    check('Take over: Claude\'s press is refused while Brett has the window', refused.ok === false && refused.code === 'taken_over', refused);
    const g = await run('runpod.website.claude');
    await until(async () => (await lockRow())?.holder === 'claude');
    const row2 = await lockRow();
    const now2 = await run('runpod.website.now');
    check('Give back: Claude may drive again and the website-lock table says so', g.ok && row2?.holder === 'claude' && now2.holder === 'claude', [g, row2, now2]);
    const pressing = web.claude({ kind: 'tap', x: 222, y: 111 }, { says: 'Deploy' });
    await sleep(150);
    const during = await run('runpod.website.now');
    check('the highlight: the ring is where Claude is about to press, before the press', during.ring?.x === 222 && during.ring?.y === 111 && during.ring.phase === 'before' && during.ring.says === 'Deploy', during);
    const done = await pressing;
    check('the highlight: the press goes through after it', done.ok && (await calls()).some((x) => x.method === 'Input.dispatchMouseEvent' && x.params.x === 222 && x.params.y === 111), done);
  }

  /* ------------------------------------------------ a site that refuses this browser */
  {
    const o = await run('runpod.website.open', { address: 'https://console.runpod.io/browser-refused' });
    await until(() => service.svc.state('brett')?.state === 'needs_brett');
    await sleep(2100);
    const now = await run('runpod.website.now');
    check('refused: the page is told to open it in the phone\'s own browser, once', o.ok && now.state === 'needs_brett' && /browser-refused/.test(now.openUrl ?? '') && !(await run('runpod.website.now')).openUrl, [o, now]);
    const { all } = await screenOf(390);
    const note = all.find((b) => b.id === 'website-needs-brett');
    check('refused: the tab says so, with the phone\'s own browser', note && /refuses this browser/.test(note.title) && note.actions.some((a: any) => a.command === 'runpod.website.outside'), note);
    const back = await run('runpod.website.home');
    await until(() => service.svc.state('brett')?.state === 'running');
    check('refused: Home goes back to RunPod\'s own console', back.ok || service.svc.state('brett')?.state === 'running', back);
    await run('runpod.website.handback').catch(() => undefined);
  }

  /* ------------------------------------------------ the real page in a real browser: phone and wide */
  const require = createRequire(import.meta.url);
  let pw: any = null;
  for (const name of [process.env.AXF_PLAYWRIGHT, 'playwright-core', 'playwright'].filter(Boolean)) { try { const m = require(name as string); if (m?.chromium) { pw = m; break; } } catch { /* the next one */ } }
  const files = loadHostFiles();
  const host = createHost({ shell, env, page: files.page, assets: files.assets });
  const site = http.createServer(async (req, res) => {
    const headers = { ...Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v])), ...(req.headers.origin ? { origin: `https://${HOST_DOMAIN}` } : {}), ...wall('brett', 'admin') } as Record<string, string>;
    if (relay.owns(req.url)) { Object.assign(req.headers, headers); void relay.handle(req, res); return; }
    let body = '';
    for await (const chunk of req) body += chunk;
    const r = await host.handle({ method: req.method ?? 'GET', url: req.url || '/', headers, body });
    res.writeHead(r.status, r.headers).end(r.body);
  });
  const sitePort = await listen(site);
  if (!pw) console.log('(the page part is SKIPPED: no Playwright on this machine; set AXF_PLAYWRIGHT to a playwright-core folder)');
  else {
    const browser = await pw.chromium.launch();
    for (const [label, viewport, touch] of [['phone', { width: 390, height: 844 }, true], ['wide', { width: 1600, height: 1000 }, false]] as const) {
      const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch });
      await ctx.addInitScript('globalThis.__name = (f) => f; window.__opened = []; window.open = (u) => { window.__opened.push(String(u)); return {}; };');
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      await run('runpod.website.astab');
      await run('amberx.open', { app: 'runpod' });
      await run('runpod.tab.show', { tab: 'website' });
      await page.goto(`http://127.0.0.1:${sitePort}/`);
      const drew = await page.waitForSelector('[data-axf-live] svg image[href^="data:image/jpeg"]', { timeout: 15000 }).then(() => true, () => false);
      check(`[${label}] the live picture draws on the Website tab`, drew, errors);
      const frames = await page.evaluate(() => Number(document.querySelector('[data-axf-live]')?.getAttribute('data-axf-frames') ?? 0));
      await sleep(400);
      const frames2 = await page.evaluate(() => Number(document.querySelector('[data-axf-live]')?.getAttribute('data-axf-frames') ?? 0));
      check(`[${label}] the picture is live (frames keep coming)`, frames2 > frames, [frames, frames2]);
      const wide = await page.evaluate(() => { const n = document.querySelector('[data-axf-live]')!; const r = n.getBoundingClientRect(); const body = n.closest('.fx-page__body')!; return { w: r.width, h: r.height, fits: r.width <= body.clientWidth + 1, sideways: body.scrollWidth > body.clientWidth + 1 }; });
      check(`[${label}] the picture fits its place (no sideways scroll)`, wide.w > 100 && wide.h > 50 && wide.fits && !wide.sideways, wide);

      // a tap on the picture, typing on the keyboard, the wheel
      const before = (await calls()).length;
      await page.locator('[data-axf-live]').first().scrollIntoViewIfNeeded();
      await sleep(200);
      const box = await page.evaluate(() => { const r = document.querySelector('[data-axf-live] svg')!.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
      if (touch) await page.touchscreen.tap(box.x + box.w / 2, box.y + box.h / 4); else await page.mouse.click(box.x + box.w / 2, box.y + box.h / 4);
      const wantX = 640; const wantY = 200;
      const tapped = await until(async () => (await calls()).slice(before).some((x) => x.method === 'Input.dispatchMouseEvent' && x.params.type === 'mousePressed' && Math.abs(x.params.x - wantX) <= 4 && Math.abs(x.params.y - wantY) <= 4), 5000);
      check(`[${label}] a tap on the picture reaches the site at the same spot`, tapped, (await calls()).slice(before).filter((x) => x.method === 'Input.dispatchMouseEvent').map((x) => [x.params.type, x.params.x, x.params.y]));
      await page.keyboard.type('abc');
      await page.keyboard.press('Enter');
      const typed = await until(async () => { const cs = (await calls()).slice(before); return cs.some((x) => x.method === 'Input.insertText' && /a/.test(x.params.text)) && cs.some((x) => x.method === 'Input.dispatchKeyEvent' && x.params.key === 'Enter'); }, 5000);
      check(`[${label}] typing after the tap goes to the site (text and Enter)`, typed, (await calls()).slice(before).filter((x) => x.method === 'Input.insertText' || x.method === 'Input.dispatchKeyEvent').map((x) => x.params.text ?? x.params.key));
      if (!touch) {
        await page.mouse.move(box.x + box.w / 2, box.y + box.h / 2);
        await page.mouse.wheel(0, 240);
      } else {
        // a drag of one finger scrolls the site
        const cdp = await ctx.newCDPSession(page);
        const x = box.x + box.w / 2; const y0 = box.y + box.h * 0.7;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
        for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 - i * 12 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      }
      const scrolled = await until(async () => (await calls()).slice(before).some((x) => x.method === 'Input.dispatchMouseEvent' && x.params.type === 'mouseWheel' && x.params.deltaY > 0), 5000);
      check(`[${label}] ${touch ? 'a drag' : 'the wheel'} on the picture scrolls the site`, scrolled);

      // Take over from the page: the lock table says so; Give back the same
      const press = async (words: string) => { const b = page.locator('[data-axf-toolbar] button', { hasText: words }).first(); if (await b.count()) { await b.click(); return true; } return false; };
      const took = await press('Take over');
      await until(async () => (await lockRow())?.holder === 'brett');
      check(`[${label}] Take over on the page: the website-lock table says Brett holds the site`, took && (await lockRow())?.holder === 'brett', await lockRow());
      const shown = await page.waitForSelector('[data-axf-toolbar] button:has-text("Give back")', { timeout: 5000 }).then(() => true, () => false);
      const gave = shown && await press('Give back');
      await until(async () => (await lockRow())?.holder === 'claude');
      check(`[${label}] Give back on the page: the table says Claude may drive again`, gave && (await lockRow())?.holder === 'claude', await lockRow());

      // the ring where Claude is about to press
      const pressing = currentWebsite()!.claude({ kind: 'tap', x: 900, y: 500 }, { says: 'Deploy' });
      const ring = await page.waitForSelector('[data-axf-live][data-axf-ring-at="900,500"]', { timeout: 3000 }).then(() => true, () => false);
      const says = await page.evaluate(() => document.querySelector('[data-axf-ring-says]')?.textContent ?? '');
      check(`[${label}] the highlight shows on the picture where Claude is about to press, read out`, ring && /Deploy/.test(says), says);
      await pressing;

      // the panel beside another tab: side wide, drawer on a phone, the picture in it
      await page.evaluate(() => fetch('api/shell/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command: 'runpod.website.beside', args: { tab: 'pods' } }) }));
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
      const beside = await page.waitForSelector(`[data-axf-beside="${touch ? 'drawer' : 'side'}"] [data-axf-live] svg image[href^="data:image/jpeg"]`, { timeout: 10000 }).then(() => true, () => false);
      const podsToo = await page.evaluate(() => !!document.querySelector('[data-axf-page="runpod"]') && /Pods/.test(document.querySelector('.fx-pagenav .is-current')?.textContent ?? ''));
      const place = await page.evaluate(() => { const a = document.querySelector('[data-axf-beside]'); const r = a?.getBoundingClientRect(); const p = a?.closest('[data-axf-page]')?.getBoundingClientRect(); return r && p ? { w: r.width, pw: p.width, bottom: Math.round(p.bottom - r.bottom) } : null; });
      check(`[${label}] the side panel shows the website beside the Pods tab (${touch ? 'a drawer from the bottom' : 'a column at the side'})`, beside && podsToo && !!place && (touch ? place.bottom <= 2 && place.w >= place.pw * 0.9 : place.w < place.pw * 0.7 && place.w > place.pw * 0.25), place);
      const panelBar = await page.evaluate(() => [...document.querySelectorAll('[data-axf-beside] [data-axf-toolbar] button')].map((b) => b.textContent?.trim()));
      check(`[${label}] the panel's bar: Open as a tab and Close (no Pop out the host cannot draw)`, panelBar.some((t) => /Open as a tab/.test(t ?? '')) && panelBar.some((t) => /^Close/.test(t ?? '')) && !panelBar.some((t) => /Pop out/.test(t ?? '')), panelBar);
      await run('runpod.website.astab');

      // a site that refuses this browser: the tab says so, and it opens in the phone's own browser
      await run('runpod.website.open', { address: 'https://console.runpod.io/browser-refused/again' });
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
      const said = await page.waitForSelector('text=The site refuses this browser', { timeout: 8000 }).then(() => true, () => false);
      const opened = await until(async () => (await page.evaluate(() => (window as any).__opened)).some((u: string) => /browser-refused/.test(u)), 6000);
      check(`[${label}] a site that refuses this browser: the tab says so and opens it in the phone's own browser`, said && opened, await page.evaluate(() => (window as any).__opened));
      await run('runpod.website.home');
      await run('runpod.website.handback').catch(() => undefined);

      // a lost connection: the picture comes back by itself
      const lostAt = await page.evaluate(() => Number(document.querySelector('[data-axf-live]')?.getAttribute('data-axf-frames') ?? 0));
      service.server.closeAllConnections();
      const reconnecting = await page.waitForSelector('[data-axf-live][data-axf-picture="reconnecting"]', { timeout: 5000 }).then(() => true, () => false);
      const back = await until(async () => (await page.evaluate(() => ({ s: document.querySelector('[data-axf-live]')?.getAttribute('data-axf-picture'), n: Number(document.querySelector('[data-axf-live]')?.getAttribute('data-axf-frames') ?? 0) }))).n > lostAt + 2, 8000);
      check(`[${label}] a lost connection: the picture says it is connecting again, then comes back by itself`, reconnecting && back);

      // after a reload the tab works
      await page.reload();
      const again = await page.waitForSelector('[data-axf-live] svg image[href^="data:image/jpeg"]', { timeout: 15000 }).then(() => true, () => false);
      check(`[${label}] after a reload the Website tab works (the picture, the same session)`, again && service.svc.count() === 1);
      check(`[${label}] no error on the page`, !errors.length, errors);
      await ctx.close();
    }
    await browser.close();
  }

  /* ------------------------------------------------ the service away and back: the tab says so, then comes back */
  {
    await close(service.server);
    const away = await run('runpod.website.reload');
    const { all } = await screenOf(1200);
    check('lost: with the service away the press says so plainly, no crash', away.ok === false && /not answering/i.test(away.message ?? ''), away);
    check('lost: the tab says the website cannot be reached, with Try again and the phone\'s own browser', all.some((b) => b.id === 'website-away' && b.actions.some((a: any) => a.command === 'runpod.website.again') && b.actions.some((a: any) => a.command === 'runpod.website.outside')), all.map((b) => b.id));
    await listen(service.server, svcPort);
    const again = await run('runpod.website.again');
    check('lost: the service back, Try again opens the same session', again.ok && service.svc.count() === 1 && service.svc.state('brett')?.state === 'running', again);
  }

  /* ------------------------------------------------ the sign-in is kept after a restart */
  {
    const plain = service.profiles.dirFor('brett');
    const COOKIE = 'SESSION=made-up-runpod-sign-in-of-brett';
    mkdirSync(join(plain, 'Default'), { recursive: true });
    writeFileSync(join(plain, 'Default', 'Cookies'), COOKIE);
    const stopped = await run('amberx.browser', { method: 'POST', route: '/session/stop', body: {} });
    check('restart: the browser stops, the sign-in sealed on axHub', stopped.ok && stopped.status === 200 && [...hostStore.keys()].some((k) => k.startsWith('tables/runpod_browser_vault/')), stopped);
    check('restart: no process left', (await settle(0)) === 0, running());
    await close(service.server);
    await service.svc.shutdown();
    service = await startService();
    const r = await run('runpod.website.again');
    const { all } = await screenOf(1200);
    const signIn = all.find((b) => b.id === 'website-facts')?.items?.find((i: any) => i.label === 'Sign-in');
    check('restart: the sign-in is opened again (the same cookie, nothing to type)', r.ok && existsSync(join(service.profiles.dirFor('brett'), 'Default', 'Cookies')) && readFileSync(join(service.profiles.dirFor('brett'), 'Default', 'Cookies'), 'utf8') === COOKIE && service.svc.state('brett')?.profile?.restored === true, [r, service.svc.state('brett')?.profile]);
    check('restart: the tab says the sign-in is kept', /Kept/.test(signIn?.value ?? ''), signIn);
  }

  /* ------------------------------------------------ sleep leaves no process behind */
  {
    check('sleep: a browser is running', running().length > 0);
    const slept = await run('amberx.browser', { method: 'POST', route: '/session/sleep', body: {} });
    check('sleep: through the host', slept.ok && slept.answer?.session?.state === 'asleep', slept);
    check('sleep: no process left behind', (await settle(0)) === 0, running());
    await sleep(2100);
    const looked = await run('runpod.website.now');
    check('sleep: looking at the Website again wakes it on the same page', looked.ok && service.svc.state('brett')?.state === 'running' && /console\.runpod\.io/.test(service.svc.state('brett')?.address ?? ''), [looked, service.svc.state('brett')]);
    await run('amberx.browser', { method: 'POST', route: '/session/stop', body: {} });
    check('sleep: stopped, no process left behind', (await settle(0)) === 0, running());
  }

  await loader.unload?.('runpod');
  await close(site);
  await close(front);
  await close(service.server);
  await service.svc.shutdown();
  await close(inside);
  rmSync(tmp, { recursive: true, force: true });
  check('nothing runs after the tests', (await settle(0)) === 0, running());
  console.log(`RunPod Website live: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

const guard = setTimeout(() => { console.error('RunPod Website live: timed out'); process.exit(1); }, 240_000);
guard.unref();
main().catch((e) => { console.error(e); process.exit(1); });
