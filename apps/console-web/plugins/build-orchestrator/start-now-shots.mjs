#!/usr/bin/env node
/**
 * Screenshots of Start now (start-now@1) for UI Review: a build row's menu on the Build orchestrator page with the
 * item in each of its three places (first, group, last), desktop and phone, plus one with three rows marked. Runs
 * against `vite preview` of the console's dist/ with GET /api/plugins/<this plugin>/table answered from a fixture.
 *
 *   node apps/console-web/plugins/build-orchestrator/start-now-shots.mjs <out-dir>     (build first: npm run build)
 *   SN_SHOTS_PORT=7097 · PW_CHROMIUM=<chromium path>
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const HERE = dirname(fileURLToPath(import.meta.url));
const FOLDER = basename(HERE);
const APP = join(HERE, '../..');
const ROOT = join(APP, '../..');
const OUT = process.argv[2];
if (!OUT) { console.error('usage: node start-now-shots.mjs <out-dir>'); process.exit(2); }
const PORT = Number(process.env.SN_SHOTS_PORT) || 7097;
let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR, '/tmp/sc-pw'].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { console.error('playwright not found'); process.exit(2); }

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const step = (id, title, status, model, min) => ({ id, title, status, attempt: 0, model, account: '', slot: '', prNumber: 0, at: ago(min), by: 'pipeline' });
const row = (n, id, title, status, steps, min) => ({ id, number: `B-${String(n).padStart(4, '0')}`, title, status, attempt: status === 'failed' ? 2 : 0, flow: 'pipeline-2', emergency: false, emergencyBy: '', steps, done: steps.filter((s) => s.status === 'completed').length, total: steps.length, model: steps[0]?.model ?? '', account: '', slot: '', prNumber: 0, pr: '', branch: `claude/${id}`, at: ago(min), by: 'pipeline', createdAt: ago(min + 60), updatedAt: ago(min) });
const ROWS = [
  row(61, 'icon-packs-every-toolbar', 'Icon packs for every toolbar', 'split', [step('s1', 'Pack schema', 'pending', 'Fable', 22), step('s2', 'Toolbar picker', 'pending', 'Opus', 22)], 22),
  row(62, 'skins-round-two', 'Skins round two: per-screen skins', 'split', [step('s1', 'Skin slots', 'pending', 'Opus', 35), step('s2', 'Skin picker', 'pending', 'Opus', 35)], 35),
  row(63, 'voice-notes-retry', 'Voice notes: retry a failed upload', 'failed', [step('s1', 'Retry queue', 'failed', 'Opus', 48), step('s2', 'Toast on retry', 'completed', 'Opus', 70)], 48),
  row(64, 'glossary-index-search', 'Glossary index: search by alias', 'pending', [], 90),
  row(65, 'merge-queue-read-only', 'Merge queue: read-only view', 'build-complete', [step('s1', 'View', 'completed', 'Opus', 15)], 12),
];
const TABLE = { ok: true, rev: 9412, updatedAt: ago(0), profile: 'all', rows: ROWS };
const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };
const PLACES = ['first', 'group', 'last'];
const TARGET = 'Icon packs for every toolbar';

const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: APP, stdio: process.env.SN_SHOTS_DEBUG ? 'inherit' : 'ignore' });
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
  const open = async (place, device, viewport, mobile) => {
    const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
    const page = await ctx.newPage();
    await page.addInitScript((p) => { try { localStorage.setItem('axf-console:start-now-menu', JSON.stringify(p)); } catch { /* private mode */ } }, place);
    await page.route('**/api/**', (r) => {
      const u = new URL(r.request().url());
      const json = (body) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      if (u.pathname === '/api/me') return json(ME);
      if (u.pathname === `/api/plugins/${FOLDER}/table`) return json(u.searchParams.get('since') === String(TABLE.rev) ? { ok: true, unchanged: true, rev: TABLE.rev } : TABLE);
      if (r.request().method() === 'GET' && u.pathname === '/api/events') return r.abort();
      return r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'offline (shots)' }) });
    });
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: 30_000 });
    say(`${place} ${device}: open → ${JSON.stringify(await page.evaluate((c) => window.axfConsoleControl(c), { verb: 'open', address: 'view:build-orchestrator' }).catch((e) => String(e))).slice(0, 120)}`);
    await page.waitForSelector('.st-page .axf-grid-row', { timeout: 20_000 });
    await sleep(800);
    return { ctx, page };
  };
  const rowOf = (page, text) => page.locator('.st-page .axf-grid-row', { hasText: text }).first();
  const menu = async (page, text) => {
    const box = await rowOf(page, text).boundingBox();
    await rowOf(page, text).dispatchEvent('contextmenu', { bubbles: true, cancelable: true, clientX: Math.round(box.x + Math.min(160, box.width / 3)), clientY: Math.round(box.y + box.height / 2), button: 2 });
    await sleep(700);
  };
  for (const place of PLACES) {
    for (const [device, viewport, mobile] of [['desktop', { width: 1440, height: 1000 }, false], ['phone', { width: 412, height: 915 }, true]]) {
      const { ctx, page } = await open(place, device, viewport, mobile);
      await menu(page, TARGET);
      if (place === 'group') { await page.getByText('Build', { exact: true }).last().hover().catch(() => undefined); await page.getByText('Build', { exact: true }).last().click().catch((e) => say(`group open: ${e.message.split('\n')[0]}`)); await sleep(500); }
      const file = join(OUT, `opt-${place}--start-now-menu-${device}.png`);
      await page.screenshot({ path: file });
      shots.push(file);
      await ctx.close();
    }
  }
  // three rows marked (Ctrl-click): one tap starts them all
  {
    const { ctx, page } = await open('first', 'desktop', { width: 1440, height: 1000 }, false);
    for (const t of [TARGET, 'Skins round two', 'Voice notes']) await rowOf(page, t).click({ modifiers: ['Control'] });
    await menu(page, TARGET);
    const file = join(OUT, 'opt-first--start-now-marked-desktop.png');
    await page.screenshot({ path: file });
    shots.push(file);
    await ctx.close();
  }
  console.log(shots.join('\n'));
  await browser.close(); browser = null;
  server.kill('SIGTERM'); process.exit(0);
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { await browser?.close(); }
