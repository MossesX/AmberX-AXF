#!/usr/bin/env node
/**
 * Screenshots of the account mode control (rule 33: the one / multi account switch and the one-account picker) for UI
 * Review: its three layouts (switch, segmented, cards) on Builds → Claude accounts, desktop and phone, plus the
 * Settings → Plugins → Claude accounts sub-tab, against `vite preview` of dist/ with /api/plugins/claude-accounts…
 * answered from a fixed fixture (no VPS; POST mode changes the fixture, so the picture is what a click gives).
 *
 *   node apps/console-web/plugins/claude-accounts/shots.mjs <out-dir>        (build first: npm run build)
 *   CA_SHOTS_PORT=<port> (default: a free one) · PW_CHROMIUM=<chromium path> · CA_SHOTS_ONLY=switch,segmented,cards
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const APP = join(dirname(fileURLToPath(import.meta.url)), '../..');
const ROOT = join(APP, '../..');
const OUT = process.argv[2];
if (!OUT) { console.error('usage: node shots.mjs <out-dir>'); process.exit(2); }
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
const PORT = Number(process.env.CA_SHOTS_PORT) || await freePort();
let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR, '/tmp/sc-pw'].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { console.error('playwright not found'); process.exit(2); }

const NAMES = ['hulu0241', 'w-amy', 'w-bea', 'w-cy'];
const LABELS = { hulu0241: 'Hulu', 'w-amy': 'Amy', 'w-bea': 'Bea', 'w-cy': 'Cy' };
const rows = (mode) => NAMES.map((name, i) => ({ name, active: i === 0, email: `${name}@example.com`, plan: 'Max', type: 'login', kind: 'subscription', role: i === 0 ? 'interactive' : 'worker', label: LABELS[name], hasKey: true,
  limited: i === 3 ? { until: new Date(Date.now() + 95 * 60000).toISOString(), kind: 'usage', reason: 'weekly limit' } : null, running: [], queued: 0, building: 3, queue: 5, runsToday: i === 0 ? 6 : 2, costToday: 0, costWeek: 0, recent: [], spend: null, takesJobs: mode === 'multi' }));
const accounts = (s) => ({ ok: true, ready: true, why: '', active: 'hulu0241', loginChanged: false, pending: null, mode: s.mode, login: {}, accounts: rows(s.mode),
  note: s.mode === 'one' ? `One-account mode: every build runs on ${s.account}, and no other account takes over when it hits its limit. Running builds keep their account.` : "Running builds keep their account. New jobs go to the least busy worker, then the console's account; API keys only take jobs a routing rule sends them." });
const modeView = (s) => ({ ok: true, ready: true, mode: s.mode, 'accounts.mode': s.mode, account: s.account, effective: s.mode === 'one' ? s.account : '', pinned: '', stored: true, canChange: true,
  buildAccount: s.account, active: 'hulu0241', consoleMatches: !s.account || s.account === 'hulu0241', known: true, pending: null,
  options: rows(s.mode).map((a) => ({ name: a.name, label: a.label, email: a.email, plan: a.plan, active: a.active, limited: a.limited })) });
const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };
const LAYOUT = { switch: 'claude-accounts-mode-switch', segmented: 'claude-accounts-mode-segmented', cards: 'claude-accounts-mode-cards' };

const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: APP, detached: true, stdio: process.env.CA_SHOTS_DEBUG ? 'inherit' : 'ignore' });
const stopServer = () => { try { process.kill(-server.pid, 'SIGTERM'); } catch { /* gone */ } };
let exited = null;
server.on('exit', (code) => { exited = code ?? 'signal'; });
process.on('exit', stopServer);
let browser;
try {
  let up = false;
  for (let i = 0; i < 120 && !up; i++) {
    if (exited !== null) throw new Error(`vite preview exited (${exited}): is port ${PORT} taken?`);
    try { up = (await fetch(`http://127.0.0.1:${PORT}/`)).ok; } catch { /* not yet */ }
    if (!up) await sleep(500);
  }
  if (!up) throw new Error(`vite preview on :${PORT} (is dist/ built?)`);
  browser = await playwright.chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  mkdirSync(OUT, { recursive: true });
  const shots = [];
  const say = (m) => process.stderr.write(`${m}\n`);
  const layouts = (process.env.CA_SHOTS_ONLY || 'switch,segmented,cards').split(',');
  for (const [device, viewport, mobile] of [['desktop', { width: 1440, height: 1000 }, false], ['phone', { width: 412, height: 915 }, true]]) {
    const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
    const page = await ctx.newPage();
    const state = { mode: 'one', account: 'w-amy' };
    await page.route('**/api/**', (r) => {
      const u = new URL(r.request().url());
      const json = (body, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      const p = u.pathname.replace(/^\/api\/plugins\/claude-accounts/, '');
      const post = r.request().method() === 'POST';
      if (u.pathname === '/api/me') return json(ME);
      if (p === '/mode' && post) {
        const b = r.request().postDataJSON() ?? {};
        state.mode = b.mode === 'one' ? 'one' : 'multi';
        state.account = state.mode === 'one' ? (b.account || state.account || 'hulu0241') : '';
        return json({ ok: true, state: 'done', mode: state.mode, account: state.account, buildAccount: state.account,
          message: state.mode === 'one' ? `One-account mode: ${state.account} runs every build from the next one on, and nothing switches accounts.` : 'Multi-account mode: builds go to every worker again, from the next one on.' });
      }
      if (p === '/mode' || p === '/build-account') return json(modeView(state));
      if (p === '/accounts') return json(accounts(state));
      if (p === '/switches') return json({ switches: [] });
      if (p === '/waiting') return json({ waiting: [], byModel: [] });
      if (p === '/settings') return json({ apiOverflow: false, 'claudeAccounts.apiOverflow': false });
      if (r.request().method() === 'GET' && /\/events$/.test(u.pathname)) return r.abort();
      return r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'offline (shots)' }) });
    });
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: 90_000 });
    const run = (cmd) => page.evaluate((c) => window.axfConsoleControl(c), cmd);
    let known = false;
    for (let i = 0; i < 150 && !known; i++) { known = !!(await run({ verb: 'state', address: 'plugin:ai.amberx.axf.console.claude-accounts' })).ok; if (!known) await sleep(1000); }
    if (!known) say(`${device}: the claude-accounts plugin never registered`);
    const shoot = async (name, sel) => {
      await page.locator(sel).first().scrollIntoViewIfNeeded({ timeout: 10_000 }).catch((e) => say(`${name}: ${e.message.split('\n')[0]}`));
      await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'start' }), sel);
      await sleep(900);
      const file = join(OUT, `${name}-${device}.png`);
      await page.screenshot({ path: file, timeout: 120_000 });
      shots.push(file);
    };
    let r;
    for (let i = 0; i < 10; i++) { r = await run({ verb: 'open', address: 'view:claude-accounts' }); if (r.ok) break; await sleep(2000); }
    await page.waitForSelector('.axp-ca-mode', { timeout: 60_000 }).catch((e) => say(`view: ${e.message.split('\n')[0]}`));
    for (const layout of layouts) {
      await page.locator('.axp-ca-mode__layout select').first().selectOption(LAYOUT[layout], { timeout: 10_000 }).catch((e) => say(`layout ${layout}: ${e.message.split('\n')[0]}`));
      await shoot(`opt-${layout}--claude-accounts-mode-one`, '.axp-claude-accounts__mode');
    }
    // multi-account mode, by the click itself (the default layout)
    await page.locator('.axp-ca-mode__layout select').first().selectOption(LAYOUT.switch, { timeout: 10_000 }).catch(() => undefined);
    await page.locator('.axp-ca-mode [role="switch"]').first().click({ force: true, timeout: 10_000 }).catch((e) => say(`switch: ${e.message.split('\n')[0]}`));
    await shoot('opt-switch--claude-accounts-mode-multi', '.axp-claude-accounts__mode');
    await page.locator('.axp-ca-mode [role="switch"]').first().click({ force: true, timeout: 10_000 }).catch(() => undefined);
    // Settings → Plugins → Claude accounts
    r = await run({ verb: 'press', address: 'function:claude-accounts.open' });
    say(`${device}: settings → ${JSON.stringify(r).slice(0, 200)}`);
    if (await page.waitForSelector('[data-axf-target*="settings"] .axp-ca-mode, .fx-settings .axp-ca-mode, .axp-ca-mode', { timeout: 20_000 }).then(() => true, () => false)) await shoot('settings-plugins-claude-accounts-mode', '.axp-ca-mode');
    await ctx.close();
  }
  console.log(shots.join('\n'));
  await browser.close(); browser = null;
  stopServer(); process.exit(0);
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { await browser?.close(); }
