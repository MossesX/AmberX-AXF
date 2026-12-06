/**
 * Screenshots of the X Gallery console page for UI Review: desktop and phone, against a running console
 * (a Watch live preview, `vite preview` of dist/, or the dev server), with /api answered in the page: no gallery and
 * no server part are needed.
 *   up        Overview with the app up and the console signed in as the owner
 *   down      Overview with the app down
 *   settings  Settings → Plugins → X Gallery
 *
 *   node apps/console-web/plugins/xgallery/e2e/shots.mjs <console-url> <out-dir>
 *   PW_CHROMIUM=<chromium path> · PLAYWRIGHT_DIR=<folder with node_modules/playwright>
 * Also checks what it pictures: exits 1 when a scene does not show what it should.
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '../../..');
const ROOT = join(APP, '../..');
const [URL_, OUT] = process.argv.slice(2);
if (!URL_ || !OUT) { console.error('usage: node shots.mjs <console-url> <out-dir>'); process.exit(2); }
let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR, '/tmp/sc-pw'].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { console.error('playwright not found'); process.exit(2); }

const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };
const CONFIG = { url: 'http://xgallery:8000', urlOk: true, tokenSet: true, uploadMaxBytes: 256 * 1024 * 1024, restartReady: true };
const n = (v) => ({ n: v, more: false, ok: true });
const STATUS = {
  up: { $axf: 'xgallery-console-status@1', at: '2026-12-05T18:04:00Z', ...CONFIG, up: true, owner: true,
    health: { up: true, status: 200, detail: '', data: true, secret: true, web: true, routes: ['albums', 'auth', 'feed', 'media', 'social'] },
    counts: { media: n(1284), albums: n(23), posts: n(96), comments: n(412) } },
  down: { $axf: 'xgallery-console-status@1', at: '2026-12-05T18:04:00Z', ...CONFIG, up: false, owner: null,
    health: { up: false, status: 0, detail: 'X Gallery did not answer.' }, counts: {} },
};
const VIEW = '[data-axf-target="view:xgallery"]';
const problems = [];
const say = (m) => process.stderr.write(`${m}\n`);

mkdirSync(OUT, { recursive: true });
const browser = await playwright.chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
try {
  for (const scene of ['up', 'down', 'settings']) {
    for (const [device, viewport, mobile] of [['desktop', { width: 1440, height: 1000 }, false], ['phone', { width: 412, height: 915 }, true]]) {
      const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
      const page = await ctx.newPage();
      const json = (r, body, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      await page.route('**/api/**', (r) => {
        const path = new URL(r.request().url()).pathname;
        const at = path.indexOf('/api/');
        if (at !== 0 && !path.slice(0, at).endsWith('/console-web')) return r.continue(); // a source file, not the API
        const api = path.slice(at);
        if (api === '/api/me') return json(r, ME);
        if (api === '/api/plugins/xgallery/status') return json(r, STATUS[scene === 'down' ? 'down' : 'up']);
        if (api === '/api/plugins/xgallery/config') return json(r, CONFIG);
        return json(r, { ok: false, error: 'offline (shots)' }, 503);
      });
      await page.goto(URL_);
      await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: 120_000 });
      const run = (cmd) => page.evaluate((c) => window.axfConsoleControl(c), cmd);
      let known = false;
      for (let i = 0; i < 150 && !known; i++) { known = !!(await run({ verb: 'state', address: 'plugin:ai.amberx.axf.console.xgallery' })).ok; if (!known) await sleep(1000); }
      if (!known) problems.push(`${scene} ${device}: the plugin never registered`);
      const expect = async (what, fn) => { let ok = false; try { ok = await fn(); } catch (e) { say(`${scene} ${device}: ${what}: ${e.message.split('\n')[0]}`); } if (!ok) problems.push(`${scene} ${device}: ${what}`); };
      if (scene === 'settings') {
        let opened;
        for (let i = 0; i < 20; i++) { opened = await run({ verb: 'open', address: 'setting:xgallery.appUrl' }); if (opened.ok) break; await sleep(1500); }
        await expect('the App URL setting opens by its address', async () => !!opened?.ok);
        await expect('the App URL and upload cap settings show', async () => { await page.getByText('Upload size cap (MB)').first().waitFor({ timeout: 30_000 }); return (await page.getByText('App URL').count()) > 0; });
      } else {
        let opened;
        for (let i = 0; i < 20; i++) { opened = await run({ verb: 'open', address: 'view:xgallery' }); if (opened.ok) break; await sleep(1500); }
        await expect('view:xgallery opens by its address', async () => !!opened?.ok);
        await page.waitForSelector(VIEW, { timeout: 60_000 }).catch((e) => problems.push(`${scene} ${device}: ${e.message.split('\n')[0]}`));
        const view = page.locator(VIEW);
        await expect('the Overview tab is in the tab row', async () => (await view.getByRole('tab', { name: 'Overview' }).count()) === 1);
        await expect('the page toolbar shows Refresh', async () => { await view.getByRole('toolbar', { name: 'X Gallery' }).first().waitFor({ timeout: 30_000 }); return (await view.getByRole('button', { name: 'Refresh' }).count()) > 0; });
        if (scene === 'up') {
          await expect('the counts show', async () => { await view.getByText('1,284').waitFor({ timeout: 30_000 }); return (await view.getByText('Signed in as owner').count()) === 1; });
        } else {
          await expect('down is said in plain words', async () => { await view.getByText('X Gallery is down: it did not answer.').waitFor({ timeout: 30_000 }); return (await view.getByText('–').count()) === 4; });
        }
        const state = await run({ verb: 'state', address: 'view:xgallery/tab:xgallery.console.tabs=overview' });
        await expect('the tab has a console-control address', async () => !!state.ok);
      }
      await sleep(600);
      const file = join(OUT, `xgallery-${scene}-${device}.png`);
      await page.screenshot({ path: file });
      say(`✓ ${file}`);
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}
if (problems.length) { for (const p of problems) console.error(`✗ ${p}`); process.exit(1); }
console.log('xgallery shots: every scene shows what it should');
