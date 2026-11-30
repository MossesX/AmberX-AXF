/**
 * Screenshots of the VPS watchdog page (view:expected-state, build expected-state-watchdog-vps-only-what) for UI
 * Review → Screenshots: desktop and phone, one per tab (ES_SHOTS_ONLY=running,stopped picks tabs), against
 * `vite preview` of dist/ with /api/plugins/build-orchestrator/expected-state… answered from a fixed fixture (no VPS).
 *
 *   node scripts/expected-state-shots.mjs <out-dir>        (build first: npm run build)
 *   ES_SHOTS_PORT=<port> (default: a free one) · PW_CHROMIUM=<chromium path>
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
if (!OUT) { console.error('usage: node scripts/expected-state-shots.mjs <out-dir>'); process.exit(2); }
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
const PORT = Number(process.env.ES_SHOTS_PORT) || await freePort();
let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR, '/tmp/sc-pw'].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { console.error('playwright not found'); process.exit(2); }

const NOW = Date.now();
const at = (min) => new Date(NOW - min * 60000).toISOString();
const STATE = { ok: true, seeded: true, path: '/projects/amberx-axf/_data/expected-state/state.json', state: { $axf: 'expected-state@1', rev: 12, updatedAt: at(40), updatedBy: 'axf-expected-state-watchdog-vps-only-what--paulie', why: 'the build runs its Opus phase',
  sessions: [
    { match: 'axf-pipeline-autofixer-*', label: 'Pipeline Autofixer', why: 'the one thing that always runs', by: 'seed', at: at(2000), protected: true },
    { match: 'axf-autofix-*', label: 'Autofixer canaries', why: 'its own fix sessions', by: 'seed', at: at(2000), protected: true },
    { match: 'axf-expected-state-watchdog-vps-only-what--*', why: 'Brett queued it', by: 'dispatcher', at: at(40), until: '' },
  ],
  builds: [
    { match: 'autofix-*', label: 'Autofixer builds', why: 'files its own fixes', by: 'seed', at: at(2000), protected: true },
    { match: 'expected-state-watchdog-vps-only-what', why: 'Brett queued it', by: 'dispatcher', at: at(40) },
  ],
  store: { key: 'builds/store.json', where: 'axf-data', mode: 'cutover', expectedBuilds: 1086, tolerance: 25 } } };
const cause = { key: 'lander:axf-lander.service', kind: 'lander', evidence: 'parent chain: node gate/lander.mjs tick ← systemd axf-lander.service' };
const PASS = { $axf: 'expected-state-watchdog-run@1', at: at(3), trigger: 'timer', dryRun: true, rev: 12, counts: { sessions: 4, processes: 3, active: 3, builds: 1090 },
  store: { ok: true, actual: 1090, expected: 1086, tolerance: 25, jump: false },
  lines: ['would have stopped session axf-old-landing--amy: not on the expected-state list · launched by lander:axf-lander.service', 'would have parked (archived) build old-landing (was landing): active (landing) but not on the expected-state list'],
  actions: [{ kind: 'kill-session', target: 'session axf-old-landing--amy', session: 'axf-old-landing--amy', build: 'old-landing', why: 'not on the expected-state list', cause, handoff: 'would block it and hand it to a Fable fix build' },
    { kind: 'park-build', target: 'build old-landing', build: 'old-landing', from: 'landing', why: 'active (landing) but not on the expected-state list', cause }],
  seen: { sessions: [{ name: 'axf-pipeline-autofixer-1', createdAt: at(900), launcher: 'systemd:axf-pipeline-autofixer.service', verdict: 'protected' }, { name: 'axf-expected-state-watchdog-vps-only-what--paulie', createdAt: at(40), launcher: 'dispatcher:pipeline.mjs', verdict: 'allowed' }, { name: 'axf-old-landing--amy', createdAt: at(30), launcher: 'lander:axf-lander.service', verdict: 'kill-session' }, { name: 'axf-new-one--bea', createdAt: at(1), launcher: 'console', verdict: 'grace' }],
    builds: [{ id: 'expected-state-watchdog-vps-only-what', status: 'building', verdict: 'allowed' }, { id: 'autofix-canary-17', status: 'running', verdict: 'protected' }, { id: 'old-landing', status: 'landing', verdict: 'park-build' }],
    processes: [{ pid: 41210, session: 'axf-pipeline-autofixer-1', container: false, verdict: 'protected' }, { pid: 41877, session: 'axf-expected-state-watchdog-vps-only-what--paulie', container: false, verdict: 'allowed' }, { pid: 512, session: '', container: true, verdict: 'skip' }] } };
const ENFORCED = { ...PASS, at: at(180), trigger: 'path', dryRun: false, fyi: { sent: true }, lines: ['stopped session axf-legacy-landing--cy: not on the expected-state list · launched by lander:axf-lander.service · blocked; fix build watchdog-fix-lander-1x9k'],
  actions: [{ kind: 'kill-session', target: 'session axf-legacy-landing--cy', session: 'axf-legacy-landing--cy', build: 'legacy-landing', why: 'not on the expected-state list', ok: true, cause },
    { kind: 'park-build', target: 'build legacy-landing', build: 'legacy-landing', from: 'landing', why: 'active (landing) but not on the expected-state list', ok: true, cause },
    { kind: 'store-jump', target: 'store axf-data:builds/store.json', why: '+152 since the last pass (938 → 1090)' }] };
const SETTINGS = { enabled: true, dryRun: true, intervalMin: 5, graceSec: 90, minGapSec: 30, notify: true, at: at(600), by: 'axf-expected-state-watchdog-vps-only-what--gina', why: 'dry run until every launcher writes the list first' };
const BLOCKS = [{ id: 'lander-axf-lander-1x9k', launcher: { key: 'lander:axf-lander.service', kind: 'lander' }, thing: 'build:legacy-landing', count: 2, refused: 3, firstAt: at(180), lastAt: at(60), fix: { build: 'watchdog-fix-lander-axf-lander-1x9k', at: at(179) }, cleared: null },
  { id: 'cron-orchestrator-2b7q', launcher: { key: 'cron:orchestrator.mjs tick', kind: 'cron' }, thing: 'session:axf-old-split--dee', count: 1, refused: 0, firstAt: at(2900), lastAt: at(2900), fix: { build: 'watchdog-fix-cron-orchestrator-2b7q', at: at(2899) }, cleared: { at: at(1500), by: 'watchdog-fix-cron-orchestrator-2b7q', why: 'fix merged in #1029' } }];
const STATUS = { ok: true, $axf: 'expected-state-watchdog@1', settings: SETTINGS, last: PASS, parked: { 'legacy-landing': { from: 'landing', at: at(180), why: 'active (landing) but not on the expected-state list' } }, blocks: BLOCKS.filter((b) => !b.cleared) };
const LOG = { ok: true, log: [PASS, { $axf: 'expected-state-watchdog-settings@1', at: at(600), by: SETTINGS.by, why: SETTINGS.why, before: { ...SETTINGS, dryRun: false }, after: SETTINGS }, ENFORCED] };
const HISTORY = { ok: true, history: [
  { rev: 12, at: at(40), by: 'dispatcher', why: 'the build runs its Opus phase', op: 'allow', source: 'dispatcher', said: 'expected-state launch expected-state-watchdog-vps-only-what --why "the build runs its Opus phase" --until 6h', added: [{ kind: 'build', match: 'expected-state-watchdog-vps-only-what' }, { kind: 'session', match: 'axf-expected-state-watchdog-vps-only-what--*' }] },
  { rev: 11, at: at(400), by: 'console:brett', why: 'done with it', op: 'disallow', source: 'api', said: 'POST /api/plugins/build-orchestrator/expected-state/finish {"build":"old-split","why":"done with it"}', removed: [{ kind: 'build', match: 'old-split' }] }] };
const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };

const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: APP, detached: true, stdio: process.env.ES_SHOTS_DEBUG ? 'inherit' : 'ignore' });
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
  const tabs = (process.env.ES_SHOTS_ONLY || 'running,stopped,blocks,checks,changes,settings').split(',');
  for (const [device, viewport, mobile] of [['desktop', { width: 1440, height: 1000 }, false], ['phone', { width: 412, height: 915 }, true]]) {
    const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
    const page = await ctx.newPage();
    await page.route('**/api/**', (r) => {
      const u = new URL(r.request().url());
      const json = (body, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      const p = u.pathname.replace(/^\/api\/plugins\/build-orchestrator/, '');
      if (u.pathname === '/api/me') return json(ME);
      if (p === '/expected-state') return json(STATE);
      if (p === '/expected-state/history') return json(HISTORY);
      if (p === '/expected-state/watchdog') return json(STATUS);
      if (p === '/expected-state/watchdog/log') return json(LOG);
      if (p === '/expected-state/watchdog/blocks') return json({ ok: true, blocks: BLOCKS });
      if (r.request().method() === 'GET' && /\/events$/.test(u.pathname)) return r.abort();
      return r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'offline (shots)' }) });
    });
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: 90_000 });
    const run = (cmd) => page.evaluate((c) => window.axfConsoleControl(c), cmd);
    let known = false;
    for (let i = 0; i < 150 && !known; i++) { known = !!(await run({ verb: 'state', address: 'plugin:ai.amberx.axf.console.build-orchestrator' })).ok; if (!known) await sleep(1000); } // axf-plugin:build-orchestrator
    if (!known) say(`${device}: the build-orchestrator plugin never registered`);
    for (const tab of tabs) {
      let r;
      for (let i = 0; i < 10; i++) { r = await run({ verb: 'invoke', address: `fn:expected-state.open`, args: [tab] }); if (r.ok) break; r = await page.evaluate((t) => { window.location.hash = '#/expected-state'; return { ok: true, via: 'hash', t }; }, tab); await sleep(2000); }
      await page.waitForSelector('[data-axf-target="view:expected-state"]', { timeout: 60_000 }).catch((e) => say(`view: ${e.message.split('\n')[0]}`));
      await page.locator(`[role="tab"]`, { hasText: new RegExp(`^${{ running: 'Allowed vs running', stopped: 'Stopped', blocks: 'Launchers', checks: 'Checks', changes: 'List changes', settings: 'Settings' }[tab]}`) }).first().click({ timeout: 10_000 }).catch((e) => say(`tab ${tab}: ${e.message.split('\n')[0]}`));
      say(`${tab} ${device}: open → ${JSON.stringify(r).slice(0, 160)}`);
      await sleep(900);
      const file = join(OUT, `expected-state-${tab}-${device}.png`);
      await page.screenshot({ path: file, fullPage: !mobile, timeout: 120_000 });
      shots.push(file);
    }
    await ctx.close();
  }
  console.log(shots.join('\n'));
  await browser.close(); browser = null;
  stopServer(); process.exit(0);
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { await browser?.close(); }
