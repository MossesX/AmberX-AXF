#!/usr/bin/env node
/**
 * Screenshots of the Features viewer for UI Review: one per toolbar option (labels, dense, grouped), desktop and phone,
 * against the console's vite dev server with /api/plugins/features-viewer/… answered from a fixed fixture (no VPS).
 * Each option is drawn by writing its toolbar data into assets/toolbar/features-viewer.json for the shot; the file is
 * put back as it was afterwards (also on failure).
 *
 *   node apps/console-web/plugins/features-viewer/shots.mjs <out-dir> <choices.json>
 *   choices.json: ui-choices options [{ id, label, data }] (review.mjs --choices). PW_CHROMIUM=<chromium path>
 */
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '../..');
const ROOT = join(APP, '../..');
const [OUT, CHOICES] = process.argv.slice(2);
if (!OUT || !CHOICES) { console.error('usage: node shots.mjs <out-dir> <choices.json>'); process.exit(2); }
const MAIN = join(HERE, 'assets/toolbar/features-viewer.json');
const original = readFileSync(MAIN, 'utf8');
const options = JSON.parse(readFileSync(CHOICES, 'utf8')).options;
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
const PORT = await freePort();
let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR, '/tmp/sc-pw'].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { console.error('playwright not found'); process.exit(2); }

const F = (id, title, status, kind, extra = {}) => ({ id, title, status, kind, area: '', category: '', module: '', plugin: '', app: '', wave: 0, build: '', branch: '', pr: 0, source: kind === 'shipped' ? 'shipped-manifest' : 'catalog', shippedAt: '', updatedAt: '2026-12-07T18:00:00Z', notes: '', ...extra });
const ROWS = [
  F('agent-slots', 'Agent slots (VPS-wide heavy lock)', 'built', 'catalog', { area: 'deploy', module: 'framework/cli', wave: 3 }),
  F('approvals-voice', 'Approve and deny by voice', 'partial', 'catalog', { plugin: 'approvals-banner', app: 'console-web', notes: 'Tap works everywhere; voice only through the signed-in hub session.' }),
  F('builds-store', 'Builds store (builds@1)', 'built', 'catalog', { area: 'pipeline', module: 'framework/core', wave: 2 }),
  F('data-grid', 'Data grid control', 'built', 'catalog', { area: 'controls', module: 'datagrid', app: 'console-web', wave: 1 }),
  F('expected-state', 'Expected-state watchdog', 'shipped', 'shipped', { build: 'expected-state-watchdog', branch: 'claude/expected-state-watchdog', pr: 1094, shippedAt: '2026-12-02T21:10:00Z' }),
  F('features-table', 'Features table (features@1)', 'planned', 'catalog', { area: 'catalog', module: 'framework/core', notes: 'Rule 30: one row per feature in namespace features.' }),
  F('lander-stalls', 'Lander stalls on the merge queue', 'shipped', 'shipped', { plugin: 'build-orchestrator', build: 'lander-stall-watch', pr: 1112, shippedAt: '2026-12-05T09:40:00Z' }),
  F('phone-overlay', 'Phone overlay menu', 'partial', 'catalog', { plugin: 'phone-connect', app: 'axhub-android' }),
  F('rule-decisions', 'Rule decisions log', 'placeholder', 'manual', { area: 'watchdog' }),
  F('settings-store', 'One settings store', 'planned', 'catalog', { area: 'settings', module: 'framework/core' }),
  F('ui-review-choices', 'UI Review choices (three options)', 'shipped', 'shipped', { plugin: 'ui-review', build: 'ui-review-choices', pr: 988, shippedAt: '2026-11-21T14:00:00Z' }),
  F('voice-notes', 'Voice notes', 'built', 'catalog', { plugin: 'voice-notes', app: 'console-web' }),
];
const STATUSES = ['built', 'partial', 'placeholder', 'planned', 'shipped'];
const answer = (u) => {
  const q = (u.searchParams.get('q') || '').toLowerCase(); const st = u.searchParams.get('status') || '';
  const searched = ROWS.filter((r) => !q || JSON.stringify(r).toLowerCase().includes(q));
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, searched.filter((r) => r.status === s).length]));
  const hits = searched.filter((r) => !st || r.status === st);
  return { $axf: 'features@1', namespace: 'features', available: true, total: ROWS.length, count: hits.length, byStatus, statuses: STATUSES, features: hits };
};
const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };

// what `npm run dev` generates before vite starts (both outputs are git-ignored)
for (const prep of ['scripts/sync-data.mjs', 'scripts/control-inventory.mjs']) execFileSync(process.execPath, [prep], { cwd: APP, stdio: 'ignore' });
const server = spawn('npx', ['vite', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: APP, detached: true, stdio: process.env.FV_SHOTS_DEBUG ? 'inherit' : 'ignore' });
const stopServer = () => { try { process.kill(-server.pid, 'SIGTERM'); } catch { /* gone */ } };
const restore = () => { try { writeFileSync(MAIN, original); } catch { /* checked by git status */ } };
process.on('exit', () => { restore(); stopServer(); });
let browser;
try {
  let up = false;
  for (let i = 0; i < 240 && !up; i++) { try { up = (await fetch(`http://127.0.0.1:${PORT}/`)).ok; } catch { /* not yet */ } if (!up) await sleep(500); }
  if (!up) throw new Error(`vite on :${PORT} never answered`);
  browser = await playwright.chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  mkdirSync(OUT, { recursive: true });
  const shots = [];
  const say = (m) => process.stderr.write(`${m}\n`);
  for (const opt of options) {
    const asset = JSON.parse(original);
    writeFileSync(MAIN, `${JSON.stringify({ ...asset, data: opt.data }, null, 2)}\n`);
    await sleep(1500);
    for (const [device, viewport, mobile] of [['desktop', { width: 1440, height: 1000 }, false], ['phone', { width: 412, height: 915 }, true]]) {
      const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
      const page = await ctx.newPage();
      await page.route('**/api/**', (r) => {
        const u = new URL(r.request().url());
        const json = (body, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
        if (u.pathname === '/api/me') return json(ME);
        if (u.pathname === '/api/plugins/features-viewer/features') return json(answer(u));
        if (r.request().method() === 'GET' && /\/events$/.test(u.pathname)) return r.abort();
        return r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'offline (shots)' }) });
      });
      await page.goto(`http://127.0.0.1:${PORT}/`);
      await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: 180_000 });
      const run = (cmd) => page.evaluate((c) => window.axfConsoleControl(c), cmd);
      let r;
      for (let i = 0; i < 30; i++) { r = await run({ verb: 'open', address: 'view:features-viewer' }); if (r.ok) break; await sleep(2000); }
      await page.waitForSelector('[data-axf-target="panel:features-viewer"]', { timeout: 60_000 }).catch((e) => say(`view: ${e.message.split('\n')[0]}`));
      await page.waitForSelector('.axp-features-viewer__title', { timeout: 30_000 }).catch((e) => say(`rows: ${e.message.split('\n')[0]}`));
      if (opt.id === 'grouped') { // the grouped option also shows the filter in use
        await page.locator('.axp-features-viewer__status select').first().selectOption('shipped').catch((e) => say(`status: ${e.message.split('\n')[0]}`));
        await sleep(800);
      }
      say(`${opt.id} ${device}: open → ${JSON.stringify(r).slice(0, 120)}`);
      await sleep(1200);
      const file = join(OUT, `opt-${opt.id}--features-viewer-${device}.png`);
      await page.screenshot({ path: file, fullPage: !mobile, timeout: 120_000 });
      shots.push(file);
      await ctx.close();
    }
  }
  console.log(shots.join('\n'));
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { restore(); await browser?.close(); stopServer(); }
process.exit(process.exitCode ?? 0);
