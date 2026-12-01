#!/usr/bin/env node
/**
 * End-to-end check (build whole-console-drivable-by-voice, s21): the Pipeline Autofixer is in the console's application
 * menu and is reached by what it says, through the same UI driver voice and MCP use.
 *
 *   node scripts/autofixer-menu-shots.mjs [<out-dir>]      (build first: npm run build)
 *   PW_CHROMIUM=<chromium> · PLAYWRIGHT_DIR=<dir with node_modules/playwright> · AUTOFIXER_SHOTS_PORT=7314
 *
 * Serves dist/ with the backend mocked (admin, every plugin on, everything else offline), then:
 *   1. opens the Builds menu of the app menu by its name (driver open-menu / click) and finds "Pipeline Autofixer" in it;
 *   2. clicks it by its name and checks the console is on view:pipeline-autofixer;
 *   3. opens it again by address through console-control (the deep link REST, MCP, CLI and voice send).
 * Screenshots of the menu and the screen go to <out-dir> (default .reach-walk/shots). Exit 1 when any step fails.
 */
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(APP, '../..');
const DIST = join(APP, 'dist');
const OUT = resolve(process.argv[2] ?? join(APP, '.reach-walk', 'shots'));
const PORT = Number(process.env.AUTOFIXER_SHOTS_PORT) || 7314;
let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { console.error('playwright not found (PLAYWRIGHT_DIR)'); process.exit(2); }
if (!existsSync(join(DIST, 'index.html'))) { console.error('no built console (npm run build)'); process.exit(2); }
mkdirSync(OUT, { recursive: true });

const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  const u = new URL(req.url ?? '/', 'http://x');
  let f = join(DIST, decodeURIComponent(u.pathname));
  if (!f.startsWith(DIST) || !existsSync(f) || statSync(f).isDirectory()) f = join(DIST, 'index.html');
  res.writeHead(200, { 'content-type': types[extname(f)] ?? 'application/octet-stream' }).end(readFileSync(f));
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const plugins = readdirSync(join(APP, 'plugins')).filter((d) => !d.startsWith('_') && existsSync(join(APP, 'plugins', d, 'plugin.json'))).map((folder) => {
  const m = JSON.parse(readFileSync(join(APP, 'plugins', folder, 'plugin.json'), 'utf8'));
  return { folder, id: m.id, name: m.name, version: m.version, enabled: true, server: 'loaded', error: null };
});
const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };

const results = [];
const step = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` · ${detail}` : ''}`); };
const browser = await playwright.chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.route('**/api/**', (r) => {
    const u = new URL(r.request().url());
    const json = (body, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (u.pathname === '/api/me') return json(ME);
    if (u.pathname === '/api/plugins') return json({ items: plugins });
    if (r.request().method() === 'GET' && /\/(events|stream)\b/.test(u.pathname)) return r.abort();
    return json({ ok: false, error: 'offline (autofixer-menu-shots)' }, 503);
  });
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => typeof window.axfUiDriver === 'function' && typeof window.axfConsoleControl === 'function', null, { timeout: 60_000 });
  // plugins load in waves after the first paint: wait until their menu contributions are in
  await sleep(Number(process.env.AUTOFIXER_SHOTS_SETTLE) || 10_000);
  const drive = (cmd) => page.evaluate((c) => window.axfUiDriver(c), cmd);

  // 1. the Builds menu of the app menu, by its name
  const builds = await drive({ verb: 'find', query: { name: 'Builds' }, options: { limit: 20 } });
  const opener = (builds.matches ?? []).find((m) => m.scope === 'nav' || m.role === 'menuitem' || /menu/i.test(m.scopeLabel ?? '')) ?? builds.matches?.[0];
  if (opener) {
    const how = opener.menus?.includes('popup') || opener.can?.includes('open-menu') ? 'open-menu' : 'click';
    await drive({ verb: how, query: { ref: opener.ref } });
    await sleep(400);
  }
  const inMenu = await drive({ verb: 'find', query: { name: 'Pipeline Autofixer' }, options: { limit: 10 } });
  const item = (inMenu.matches ?? []).find((m) => m.scope === 'menu') ?? inMenu.matches?.[0];
  step('Pipeline Autofixer is in the Builds menu', !!item && item.scope === 'menu', item ? `${item.role} in ${item.scopeLabel ?? item.scope}` : `${inMenu.code ?? 'not found'}`);
  if (item) { await drive({ verb: 'scroll', query: { ref: item.ref }, scroll: { dir: 'to' } }); await page.evaluate((r) => window.axfUiDriver({ verb: 'find', query: { ref: r } }), item.ref).catch(() => undefined); await page.getByRole('menuitem', { name: 'Pipeline Autofixer' }).first().hover().catch(() => undefined); await sleep(300); }
  await page.screenshot({ path: join(OUT, 'autofixer-in-builds-menu.png') });

  // 2. click it by its name: the console opens the Autofixer screen
  if (item) await drive({ verb: 'click', query: { ref: item.ref } });
  await sleep(1200);
  let st = await page.evaluate(() => window.axfConsoleControl({ verb: 'state' }));
  step('Clicking it by name opens view:pipeline-autofixer', st?.state?.screen === 'pipeline-autofixer', `screen ${st?.state?.screen}`);
  await page.screenshot({ path: join(OUT, 'autofixer-screen.png') });

  // 3. the deep link every channel sends (REST /do open, MCP console_show, axf console do open, voice "open pipeline autofixer")
  await page.evaluate(() => window.axfConsoleControl({ verb: 'open', address: 'view:home' })).catch(() => undefined);
  await sleep(600);
  const open = await page.evaluate(() => window.axfConsoleControl({ verb: 'open', address: 'view:pipeline-autofixer' }));
  await sleep(800);
  st = await page.evaluate(() => window.axfConsoleControl({ verb: 'state' }));
  step('console-control open view:pipeline-autofixer', !!open?.ok && st?.state?.screen === 'pipeline-autofixer', `screen ${st?.state?.screen}`);
} finally {
  await browser.close();
  server.close();
}
console.log(`shots → ${OUT}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
