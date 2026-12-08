#!/usr/bin/env node
/**
 * Screenshots of the rule decisions grid for UI Review: one per layout option (one list, by decision, by who decided),
 * desktop and phone, with one row expanded, against the console's vite dev server with
 * /api/plugins/rule-decisions/… answered from a fixed fixture (no VPS).
 *
 * The grid lives in web/grid/; when the plugin's plugin.json or web/index.tsx is not there yet (built in parallel
 * steps), a minimal one is written for the run and removed afterwards (also on failure). Existing files are never
 * touched.
 *
 *   node apps/console-web/plugins/rule-decisions/web/grid/shots.mjs <out-dir>     PW_CHROMIUM=<chromium path>
 */
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = join(HERE, '../..');
const APP = join(PLUGIN, '../..');
const ROOT = join(APP, '../..');
const [OUT] = process.argv.slice(2);
if (!OUT) { console.error('usage: node shots.mjs <out-dir>'); process.exit(2); }
const OPTIONS = ['rule-decisions-grid-list', 'rule-decisions-grid-by-type', 'rule-decisions-grid-by-who'].map((id) => JSON.parse(readFileSync(join(HERE, 'options', `${id}.json`), 'utf8')));
const say = (m) => process.stderr.write(`${m}\n`);

// stand-ins for the plugin's own files while they are missing in this checkout
const temp = [];
const stand = (file, body) => { if (existsSync(file)) return; mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, body); temp.push(file); };
stand(join(PLUGIN, 'plugin.json'), `${JSON.stringify({ $axf: 'plugin@1', id: 'ai.amberx.axf.console.rule-decisions', name: 'Rule decisions', version: '0.1.0', kind: 'module', apiLevel: 1, author: 'Brett', description: 'Shots stand-in.', targets: ['axf-console'], provides: ['view:rule-decisions'], enabledByDefault: true }, null, 2)}\n`);
stand(join(PLUGIN, 'web/index.tsx'), [
  "import type { AxfWebLibrary } from '@console/axf/react/library';",
  "import { GRID_VIEW, ruleDecisionsGridView } from './grid/RuleDecisionsGrid';",
  "export const plugin: AxfWebLibrary = { id: 'ai.amberx.axf.console.rule-decisions', label: 'Rule decisions', version: '0.1.0', views: { [GRID_VIEW]: ruleDecisionsGridView } };",
  '',
].join('\n'));
const cleanup = () => { for (const f of temp.splice(0)) rmSync(f, { force: true }); };

const D = (number, title, type, decidedBy, extra = {}) => ({ id: String(number), number, title, type, decidedBy, decidedAt: '2026-12-07T16:20:00Z', decision: '', background: [], conflicts: [], conflictExplained: '', whyKept: '', ...extra });
const ROWS = [
  D(21, 'CI checks on every push', 'off', 'brett', { kept: false, decision: 'Switched off. CI runs once, on the build merged with its fix, before landing.', quote: 'We only need CI once, right before it lands.', background: ['Rule 15 already runs CI before landing.', 'Running it on every push spent slots and held the line.'], conflicts: [{ id: '15', kept: true }], conflictExplained: '21 asked for CI on every push; 15 asks for one CI run before landing. Both cannot hold without doubling the runs.', whyKept: '15 tests what actually lands; 21 tested intermediate pushes nobody merges.' }),
  D(33, 'One accounts rule', 'rewrite', 'brett', { decision: 'Rewritten: one account or multi account, Brett picks; the named account is tried first.', background: ['Merged with rule 72 (accounts recheck).', 'Built in step s23 and s24 of this build.'], conflicts: [{ id: '72', kept: false }], conflictExplained: '72 rechecked limited accounts on its own schedule; 33 now owns all account routing.', whyKept: 'One rule for accounts is easier to follow than two.' }),
  D(36, 'Right model, first time', 'keep', 'brett', { decision: 'Kept, with 38 and 58 merged into it.', background: ['Model gate check stays live (from 58).'], conflicts: [{ id: '38', kept: false }, { id: '58', kept: false }], conflictExplained: '38 and 58 said the same thing in other words.', whyKept: '36 carries the check; the others were text only.' }),
  D(38, 'Build on the right model, no redo later', 'merge', 'brett', { kept: false, mergedInto: '36', decision: 'Merged into 36: its line moved there, the rule switched off.', conflicts: [{ id: '36', kept: true }], conflictExplained: 'Same rule as 36.', whyKept: '36 has the model-gate check.' }),
  D(46, 'Protect main', 'new', 'amber', { decision: 'Suggested: only the lander merges to main, and every PR is scanned for secrets. Not decided by Brett.', background: ['Main moved under open PRs twice this week.'], supportBuild: 'watchdog-rule-support-builds s38' }),
  D(47, 'Pushes come from Phone Connect', 'rewrite', 'amber', { decision: 'Text rewritten to match today: every push goes through the Phone Connect app.', background: ['Brett confirmed the AmberX-app fallback is gone.'] }),
  D(52, 'Orchestrator tracks every build', 'keep', 'amber', { decision: 'Kept unchanged.' }),
  D(57, 'Agent jobs are builds', 'build', 'brett', { decision: 'Needs a build: agent jobs become builds store records.', supportBuild: 'watchdog-rule-support-builds s35' }),
  D(66, 'Pull main every step', 'off', 'brett', { kept: false, decision: 'Switched off: the lander merges main, steps do not.', conflicts: [{ id: '45', kept: false }] }),
  D(84, 'Rules first: every step knows its rules', 'open', 'amber', { decision: 'Open: waiting on the session-start build.' }),
];
const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR, '/tmp/sc-pw'].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { cleanup(); console.error('playwright not found'); process.exit(2); }

const PORT = await freePort();
for (const prep of ['scripts/sync-data.mjs', 'scripts/control-inventory.mjs']) execFileSync(process.execPath, [prep], { cwd: APP, stdio: 'ignore' });
const server = spawn('npx', ['vite', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: APP, detached: true, stdio: process.env.RDG_SHOTS_DEBUG ? 'inherit' : 'ignore' });
const stopServer = () => { try { process.kill(-server.pid, 'SIGTERM'); } catch { /* gone */ } };
process.on('exit', () => { cleanup(); stopServer(); });
let browser;
try {
  let up = false;
  for (let i = 0; i < 240 && !up; i++) { try { up = (await fetch(`http://127.0.0.1:${PORT}/`)).ok; } catch { /* not yet */ } if (!up) await sleep(500); }
  if (!up) throw new Error(`vite on :${PORT} never answered`);
  browser = await playwright.chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  mkdirSync(OUT, { recursive: true });
  const shots = [];
  for (const opt of OPTIONS) {
    for (const [device, viewport, mobile] of [['desktop', { width: 1440, height: 1100 }, false], ['phone', { width: 412, height: 915 }, true]]) {
      const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
      await ctx.addInitScript(([k, v]) => { try { const key = 'axf.settings'; const s = JSON.parse(localStorage.getItem(key) || '{}'); s[k] = v; localStorage.setItem(key, JSON.stringify(s)); } catch { /* ignore */ } }, ['axf.rule-decisions.grid.layout', opt.id]);
      const page = await ctx.newPage();
      await page.route('**/api/**', (r) => {
        const u = new URL(r.request().url());
        const json = (body, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
        if (u.pathname === '/api/me') return json(ME);
        if (/^\/api\/plugins\/rule-decisions\/(decisions|list)?$/.test(u.pathname)) return json({ $axf: 'rule-decisions@1', decisions: ROWS });
        if (r.request().method() === 'GET' && /\/events$/.test(u.pathname)) return r.abort();
        return r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'offline (shots)' }) });
      });
      await page.goto(`http://127.0.0.1:${PORT}/`);
      await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: 180_000 });
      const run = (cmd) => page.evaluate((c) => window.axfConsoleControl(c), cmd);
      let r;
      for (let i = 0; i < 30; i++) { r = await run({ verb: 'open', address: 'view:rule-decisions' }); if (r.ok) break; await sleep(2000); }
      await page.waitForSelector('[data-axf-target="panel:rule-decisions-grid"]', { timeout: 60_000 }).catch((e) => say(`view: ${e.message.split('\n')[0]}`));
      // the layout option, picked through the grid's own Layout field
      await page.locator('.axp-rule-decisions-grid__filters select').last().selectOption(opt.id).catch((e) => say(`layout: ${e.message.split('\n')[0]}`));
      await page.waitForSelector('[data-axf-grid="rule-decisions"] [data-axf-row="21"]', { timeout: 30_000 }).catch((e) => say(`rows: ${e.message.split('\n')[0]}`));
      await page.locator('[data-axf-grid="rule-decisions"] [data-axf-row="21"]').dblclick().catch((e) => say(`expand: ${e.message.split('\n')[0]}`));
      say(`${opt.id} ${device}: open → ${JSON.stringify(r).slice(0, 120)}`);
      await sleep(1200);
      const file = join(OUT, `opt-${opt.data.view}--rule-decisions-grid-${device}.png`);
      await page.screenshot({ path: file, fullPage: !mobile, timeout: 120_000 });
      shots.push(file);
      await ctx.close();
    }
  }
  console.log(shots.join('\n'));
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { cleanup(); await browser?.close(); stopServer(); }
process.exit(process.exitCode ?? 0);
