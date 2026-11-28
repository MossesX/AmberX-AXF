/**
 * Screenshots of the Build store panel (build-store-profiles@1: Settings → Plugins → Build orchestrator → Build store)
 * for UI Review, desktop and phone, against `vite preview` of dist/ with the store-profiles routes answered from a
 * fixed fixture: the list with two stores, then the same list after a switch.
 *
 *   node apps/console-web/plugins/build-orchestrator/store-profiles-shots.mjs <out-dir>     (build first: npm run build)
 *   SP_SHOTS_PORT=7097 · PW_CHROMIUM=<chromium path>
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const APP = join(dirname(fileURLToPath(import.meta.url)), '../..');
const ROOT = join(APP, '../..');
const OUT = process.argv[2];
if (!OUT) { console.error('usage: node store-profiles-shots.mjs <out-dir>'); process.exit(2); }
const PORT = Number(process.env.SP_SHOTS_PORT) || 7097;
let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR, '/tmp/sc-pw'].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { console.error('playwright not found'); process.exit(2); }

const store = (id, name, active, plans, builds, status) => ({ id, name, description: '', active, rows: plans + builds, plans, builds, status });
const LIST = (active) => ({ ok: true, active, mode: 'cutover', profiles: [
  store('old', 'old', active === 'old', 183, 1158, { plan: 183, pending: 44, queued: 8, building: 370, built: 30, landed: 52, failed: 76, archived: 578 }),
  store('fresh', 'Fresh', active === 'fresh', 4, 52, { plan: 4, landed: 52 }),
] });
const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };
const API = '/api/plugins/build-orchestrator';
const prog = { builds: 52, complete: 52, done: 311, total: 311, pct: 100, active: 0 };
const BUILDS_STATE = { ok: true, rev: 20565, profile: 'all', active: 'all', profiles: [{ id: 'all', name: 'All', progress: prog }], builds: [], types: [], progress: prog, draft: { ops: [], count: 0, log: [] } };


const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: APP, stdio: process.env.SP_SHOTS_DEBUG ? 'inherit' : 'ignore' });
process.on('exit', () => { try { server.kill('SIGTERM'); } catch { /* gone */ } });
let browser;
try {
  let up = false;
  for (let i = 0; i < 120 && !up; i++) { try { up = (await fetch(`http://127.0.0.1:${PORT}/`)).ok; } catch { /* not yet */ } if (!up) await sleep(500); }
  if (!up) throw new Error(`vite preview on :${PORT} (is dist/ built?)`);
  browser = await playwright.chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  mkdirSync(OUT, { recursive: true });
  const shots = [];
  const say = (m) => process.stderr.write(`${m}\n`);
  for (const [device, viewport, mobile] of [['desktop', { width: 1440, height: 1000 }, false], ['phone', { width: 412, height: 915 }, true]]) {
    const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
    const page = await ctx.newPage();
    let active = 'old';
    await page.route('**/api/**', (r) => {
      const u = new URL(r.request().url());
      const json = (body) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      if (u.pathname === '/api/me') return json(ME);
      if (u.pathname === `${API}/store-profiles` && r.request().method() === 'GET') return json(LIST(active));
      if (u.pathname === `${API}/store-profiles/active` && r.request().method() === 'POST') { const from = active; active = JSON.parse(r.request().postData() || '{}').profile || active; return json({ ...LIST(active), from, changed: from !== active, say: `Build store switched to ${active} (was ${from}).` }); }
      // the page that hosts the slot (view:builds, whichever plugin provides it) draws its slots once its own state is
      // in: any other plugin's `state` read gets a small fixed one
      if (/^\/api\/plugins\/[a-z0-9-]+\/state$/.test(u.pathname) && !u.pathname.startsWith(API)) return json(BUILDS_STATE);
      if (r.request().method() === 'GET' && u.pathname === '/api/events') return r.abort();
      return r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'offline (shots)' }) });
    });
    page.on('pageerror', (e) => say(`page error: ${String(e.message).split('\n')[0]}`));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: 30_000 });
    const run = (cmd) => page.evaluate((c) => window.axfConsoleControl(c), cmd);
    // the address is this plugin's slot on the Builds page: it answers once the page has its state and the plugin's
    // chunk is in (a second or two on a cold console), so ask until it does
    let opened = null;
    for (let i = 0; i < 30 && !opened?.ok; i++) { opened = await run({ verb: 'open', address: 'view:builds/tab:store-profiles' }).catch((e) => ({ ok: false, message: String(e) })); if (!opened.ok) await sleep(500); }
    say(`${device}: open view:builds/tab:store-profiles → ${opened?.ok ? 'ok' : JSON.stringify(opened).slice(0, 200)}`);
    await page.waitForSelector('#build-orchestrator-store-profiles', { timeout: 20_000 }).catch(async (e) => { await page.screenshot({ path: join(OUT, `failed-${device}.png`) }); throw e; });
    await page.locator('#build-orchestrator-store-profiles-slot').scrollIntoViewIfNeeded();
    await sleep(1200);
    const a = join(OUT, `store-profiles-${device}.png`);
    await page.screenshot({ path: a, fullPage: false }); shots.push(a);
    // the switch, through the console action voice uses ("switch build store to fresh"); the deep link above opened the panel
    say(`${device}: switch → ${JSON.stringify(await run({ verb: 'press', address: 'function:build-orchestrator.store-profile-switch', value: 'switch build store to fresh' }).catch((e) => String(e))).slice(0, 200)}`);
    // the open panel reloads itself on a switch made anywhere in the console: wait for it to show the new store
    await page.waitForFunction(() => /^Fresh /.test(document.querySelector('#build-orchestrator-store-profiles select')?.selectedOptions?.[0]?.textContent ?? ''), null, { timeout: 10_000 });
    await sleep(600);
    const b = join(OUT, `store-profiles-switched-${device}.png`);
    await page.screenshot({ path: b, fullPage: false }); shots.push(b);
    await ctx.close();
  }
  console.log(shots.join('\n'));
  await browser.close(); browser = null;
  server.kill('SIGTERM'); process.exit(0);
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { await browser?.close(); }
