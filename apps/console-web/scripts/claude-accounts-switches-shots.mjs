/**
 * Screenshots of Builds → Claude accounts → Switches (account-switch@1, build watchdog-switches-accounts-when-credits)
 * for UI Review: the three layouts (list, split, compact), desktop and phone, against `vite preview` of dist/ with
 * /api/plugins/claude-accounts… answered from a fixed fixture (no VPS). axf-plugin:claude-accounts
 *
 *   node scripts/claude-accounts-switches-shots.mjs <out-dir>        (build first: npm run build)
 *   CA_SHOTS_PORT=<port> (default: a free one) · PW_CHROMIUM=<chromium path> · CA_SHOTS_ONLY=list,split,compact
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(APP, '../..');
const OUT = process.argv[2];
if (!OUT) { console.error('usage: node scripts/claude-accounts-switches-shots.mjs <out-dir>'); process.exit(2); }
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
const PORT = Number(process.env.CA_SHOTS_PORT) || await freePort();
let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR, '/tmp/sc-pw'].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { console.error('playwright not found'); process.exit(2); }

const NOW = Date.now();
const at = (min) => new Date(NOW - min * 60000).toISOString();
const R = { $axf: 'account-switch@1', jobKind: 'build-step', why: 'usage-limit', by: 'launcher' };
const SWITCHES = [
  { ...R, id: 'sw-6', job: 'axf-skins-asset-types--s4', build: 'skins-asset-types', step: 's4', from: 'hulu0241', to: '', model: 'fable', at: at(12), outcome: 'waiting', waitReason: 'no-account-with-model', retryAt: at(-95) },
  { ...R, id: 'sw-5', job: 'lander-fix-pr1049-1', jobKind: 'lander-fix', build: 'console-voice-all', from: 'w-amy', to: 'hulu0241', model: 'fable', at: at(31), outcome: 'switched', by: 'lander' },
  { ...R, id: 'sw-4', job: 'axf-whole-console-drivable-by-voice--s9', build: 'whole-console-drivable-by-voice', step: 's9', from: 'w-bea', to: 'w-amy', model: 'opus', why: 'credits', at: at(58), outcome: 'switched' },
  { ...R, id: 'sw-3', job: 'split-plan-studio-v3', jobKind: 'split', build: 'plan-studio-v3', from: 'w-cy', to: 'w-bea', model: 'opus', at: at(140), outcome: 'resumed', resumedOn: 'w-bea', resumedAt: at(120), by: 'pipeline' },
  { ...R, id: 'sw-2', job: 'pipeline-autofixer-run', jobKind: 'autofixer', from: 'hulu0241', to: 'w-cy', model: 'opus', at: at(300), outcome: 'switched', by: 'autofixer' },
  { ...R, id: 'sw-1', job: 'axf-one-build-id--s2', build: 'one-build-id-made-on-the-vps', step: 's2', from: 'w-amy', to: 'hulu-api', toKind: 'api', model: 'opus', at: at(1500), outcome: 'switched', by: 'watchdog' },
];
const WAITING = SWITCHES.filter((x) => x.outcome === 'waiting');
const BY_MODEL = [{ model: 'fable', jobs: 1, since: at(12), retryAt: at(-95), ids: ['sw-6'] }];
const ACCOUNTS = { ready: true, why: '', active: 'hulu0241', note: '', loginChanged: false, pending: null, accounts: ['hulu0241', 'w-amy', 'w-bea', 'w-cy'].map((name, i) => ({ name, active: i === 0, email: `${name}@example.com`, plan: 'Max', type: 'login', kind: 'subscription', role: i === 0 ? 'interactive' : 'worker', label: '', hasKey: true, limited: i === 0 ? { until: at(-95), kind: 'usage', reason: 'weekly limit' } : null, running: [], queued: 0, building: 3, queue: 5, runsToday: 4, costToday: 0, costWeek: 0, recent: [], spend: null })) };
const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };
const LAYOUT = { list: 'claude-accounts-switches-list', split: 'claude-accounts-switches-split', compact: 'claude-accounts-switches-compact' };

const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: APP, detached: true, stdio: process.env.CA_SHOTS_DEBUG ? 'inherit' : 'ignore' });
const stopServer = () => { try { process.kill(-server.pid, 'SIGTERM'); } catch { /* gone */ } };
let exited = null;
server.on('exit', (code) => { exited = code ?? 'signal'; });
process.on('exit', stopServer);
let browser;
try {
  let up = false;
  for (let i = 0; i < 120 && !up; i++) {
    if (exited !== null) throw new Error(`vite preview exited (${exited}): is port ${PORT} taken?`); try { up = (await fetch(`http://127.0.0.1:${PORT}/`)).ok; } catch { /* not yet */ } if (!up) await sleep(500); }
  if (!up) throw new Error(`vite preview on :${PORT} (is dist/ built?)`);
  browser = await playwright.chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  mkdirSync(OUT, { recursive: true });
  const shots = [];
  const say = (m) => process.stderr.write(`${m}\n`);
  const tabs = (process.env.CA_SHOTS_ONLY || 'list,split,compact').split(',');
  for (const [device, viewport, mobile] of [['desktop', { width: 1440, height: 1000 }, false], ['phone', { width: 412, height: 915 }, true]]) {
    const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
    const page = await ctx.newPage();
    await page.route('**/api/**', (r) => {
      const u = new URL(r.request().url());
      const json = (body, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      const p = u.pathname.replace(/^\/api\/plugins\/claude-accounts/, '');
      if (u.pathname === '/api/me') return json(ME);
      if (p === '/switches') return json({ switches: SWITCHES });
      if (p === '/waiting') return json({ waiting: WAITING, byModel: BY_MODEL });
      if (p === '/settings') return json({ apiOverflow: false, 'claudeAccounts.apiOverflow': false });
      if (p === '/accounts') return json(ACCOUNTS);
      if (r.request().method() === 'GET' && /\/events$/.test(u.pathname)) return r.abort();
      return r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'offline (shots)' }) });
    });
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: 90_000 });
    const run = (cmd) => page.evaluate((c) => window.axfConsoleControl(c), cmd);
    let known = false;
    for (let i = 0; i < 150 && !known; i++) { known = !!(await run({ verb: 'state', address: 'plugin:ai.amberx.axf.console.claude-accounts' })).ok; if (!known) await sleep(1000); } // axf-plugin:claude-accounts
    if (!known) say(`${device}: the claude-accounts plugin never registered`);
    for (const layout of tabs) {
      let r;
      for (let i = 0; i < 10; i++) { r = await run({ verb: 'open', address: 'view:claude-accounts' }); if (r.ok) break; await sleep(2000); }
      await page.waitForSelector('[data-axf-target="view:claude-accounts"]', { timeout: 60_000 }).catch((e) => say(`view: ${e.message.split('\n')[0]}`));
      await page.locator('[role="tab"]', { hasText: /^Switches/ }).first().click({ timeout: 10_000 }).catch((e) => say(`tab: ${e.message.split('\n')[0]}`));
      await page.locator('.axp-claude-accounts__switch-bar select').first().selectOption(LAYOUT[layout], { timeout: 10_000 }).catch((e) => say(`layout ${layout}: ${e.message.split('\n')[0]}`));
      say(`${layout} ${device}: open → ${JSON.stringify(r).slice(0, 160)}`);
      await sleep(1200);
      const file = join(OUT, `claude-accounts-switches-${layout}-${device}.png`);
      await page.screenshot({ path: file, fullPage: !mobile, timeout: 120_000 });
      shots.push(file);
    }
    await ctx.close();
  }
  console.log(shots.join('\n'));
  await browser.close(); browser = null;
  stopServer(); process.exit(0);
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { await browser?.close(); }
