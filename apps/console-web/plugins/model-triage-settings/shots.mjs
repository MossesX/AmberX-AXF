#!/usr/bin/env node
/**
 * Screenshots of Builds → Model triage (rule 36) for UI Review: its three layouts (split, picker, grouped), desktop and
 * phone, in manual mode with a build's steps, plus the rule-group grid, against `vite preview` of dist/ with
 * /api/plugins/model-triage-settings… answered from a fixed fixture (no VPS; POSTs change the fixture).
 *
 *   node apps/console-web/plugins/model-triage-settings/shots.mjs <out-dir>        (build first: npm run build)
 *   MT_SHOTS_PORT=<port> (default: a free one) · PW_CHROMIUM=<chromium path> · MT_SHOTS_ONLY=split,picker,grouped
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
const PORT = Number(process.env.MT_SHOTS_PORT) || await freePort();
let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR, '/tmp/sc-pw'].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { console.error('playwright not found'); process.exit(2); }

const RULES = [
  ['ci-fix', 'CI failures', 'A red CI is fixed on the stronger model.', 'fable'], ['merge-clash', 'Merge clashes', 'A merge that conflicts in code needs both sides understood.', 'fable'],
  ['second-try', 'Second try', 'The lower model already tried this step and failed: the retry goes up.', 'fable'], ['contracts', 'Contracts', 'Touching a schema, a spec, the builds store or shared core code.', 'fable'],
  ['blast-radius', 'Blast radius', 'Many other files depend on what the step touches.', 'fable'], ['size', 'Size', 'A step over a set size.', 'fable'],
  ['cross-cutting', 'Cross-cutting or architectural', 'Work that spans several plugins or apps.', 'fable'], ['designer', 'Splitter\'s suggestion', 'The splitting stage judged which model it needs.', 'fable'],
  ['fable-words', 'Work that might need Fable', 'The model policy\'s word list.', 'fable'], ['simple-work', 'Clearly simple work', 'Renames, copy edits, docs, boilerplate.', 'opus'],
].map(([id, title, text, model]) => ({ id, title, text, model, enabled: true, lanes: [] }));
const GROUPS = [{ id: 'fixes', label: 'Fixes and retries', rules: ['ci-fix', 'merge-clash', 'second-try'] }, { id: 'shape', label: 'Shape of the work', rules: ['contracts', 'blast-radius', 'size', 'cross-cutting'] }, { id: 'judgement', label: 'Judgement and words', rules: ['designer', 'fable-words', 'simple-work'] }];
const STEPS = [
  ['s1', 'Builds store fields: kind, queued by, install result', 'fable', 'contracts', 'done'], ['s2', 'Rule support tables in axf-data', 'fable', 'contracts', 'done'],
  ['s3', 'Watchdog rules as one pure core', 'fable', 'blast-radius', 'done'], ['s22', 'Catalog reads the features table', 'opus', 'designer', 'building'],
  ['s24', 'One account / multi account switch', 'fable', 'second-try', 'building'], ['s25', 'Model triage settings and config screen', 'opus', 'designer', 'building'],
  ['s26', 'One settings store, contract', 'fable', 'contracts', 'pending'], ['s28', 'Settings store screen', 'opus', 'designer', 'pending'], ['s30', 'Help pages for the new screens', 'opus', 'simple-work', 'pending'],
];
const state = { mode: 'manual', picks: { s28: 'fable', s30: 'opus' }, rules: RULES };
const runs = (s) => state.mode === 'manual' && state.picks[s[0]] ? state.picks[s[0]] : s[2];
const rows = () => STEPS.map((s) => ({ build: 'watchdog-rule-support-builds', id: s[0], title: s[1], status: s[4], pick: state.picks[s[0]] ?? '', pin: state.mode === 'manual' ? state.picks[s[0]] ?? '' : '', pinBy: 'model-triage-settings:console:brett', ours: true,
  gate: s[2], rule: s[3], why: `${s[3]}: the gate's rule decided it`, runs: runs(s), open: s[4] !== 'done' }));
const npicks = () => Object.keys(state.picks).length;
const settings = () => ({ ok: true, mode: state.mode, picks: npicks(), canChange: true,
  line: state.mode === 'manual' ? `Manual: Brett's pick stands on ${npicks()} steps; every other step is decided by the gate.` : `Automatic: the gate decides every step's model. ${npicks()} picks are kept for manual mode.`,
  gate: { enabled: true, rules: state.rules }, groups: GROUPS });
const tree = () => ({ ok: true, mode: state.mode, groups: [], builds: [
  { id: 'watchdog-rule-support-builds', number: 'B-0425', title: 'Watchdog rule support builds', status: 'building', picks: npicks(), stepCount: 40, stepsDone: 21 },
  { id: 'banner-widgets', number: 'B-0106', title: 'Banner widgets', status: 'pending', picks: 0, stepCount: 7, stepsDone: 6 },
  { id: 'home-cards', number: 'B-0103', title: 'Console Home cards', status: 'pending', picks: 0, stepCount: 18, stepsDone: 0 },
  { id: 'rules-first-every-build-step-knows-runs', number: 'B-0023', title: 'Rules first: every build step knows its checks', status: 'failed', picks: 0, stepCount: 15, stepsDone: 9 },
] });
const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };

const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: APP, detached: true, stdio: process.env.MT_SHOTS_DEBUG ? 'inherit' : 'ignore' });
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
  const layouts = (process.env.MT_SHOTS_ONLY || 'split,picker,grouped').split(',');
  for (const [device, viewport, mobile] of [['desktop', { width: 1440, height: 1000 }, false], ['phone', { width: 412, height: 915 }, true]]) {
    const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
    const page = await ctx.newPage();
    await page.route('**/api/**', (r) => {
      const u = new URL(r.request().url());
      const json = (body, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      const p = u.pathname.replace(/^\/api\/plugins\/model-triage-settings/, '');
      const post = r.request().method() === 'POST';
      const b = post ? r.request().postDataJSON() ?? {} : {};
      if (u.pathname === '/api/me') return json(ME);
      if (p === '/settings' && post) { state.mode = b.mode === 'manual' ? 'manual' : 'automatic'; return json({ ok: true, mode: state.mode, message: state.mode === 'manual' ? 'Manual: Brett\'s picks stand.' : 'Automatic: the gate decides.' }); }
      if (p === '/settings') return json(settings());
      if (p === '/tree') return json(tree());
      if (p.startsWith('/build/')) return json({ ok: true, mode: state.mode, build: { id: 'watchdog-rule-support-builds', number: 'B-0425', title: 'Watchdog rule support builds', status: 'building', closed: false }, rows: rows() });
      if (p === '/pick' && post) { if (b.model === 'auto') delete state.picks[b.step]; else state.picks[b.step] = b.model; return json({ ok: true, pick: b.model, message: `${b.step} runs on ${b.model}.` }); }
      if (p === '/rule' && post) { const x = state.rules.find((y) => y.id === b.id); if (x) Object.assign(x, 'enabled' in b ? { enabled: b.enabled } : {}, b.model ? { model: b.model } : {}); return json({ ok: true, rule: x }); }
      if (r.request().method() === 'GET' && /\/events$/.test(u.pathname)) return r.abort();
      return r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'offline (shots)' }) });
    });
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: 90_000 });
    const run = (cmd) => page.evaluate((c) => window.axfConsoleControl(c), cmd);
    let known = false;
    for (let i = 0; i < 150 && !known; i++) { known = !!(await run({ verb: 'state', address: 'plugin:ai.amberx.axf.console.model-triage-settings' })).ok; if (!known) await sleep(1000); }
    if (!known) say(`${device}: the plugin never registered`);
    const shoot = async (name) => {
      for (let i = 0; i < 3; i++) { await page.keyboard.press("Escape").catch(() => undefined); await sleep(300); } // the screen's Help intro, once per screen
      await sleep(900);
      const file = join(OUT, `${name}-${device}.png`);
      await page.screenshot({ path: file, timeout: 120_000, fullPage: mobile });
      shots.push(file);
    };
    for (const layout of layouts) {
      const r = await run({ verb: 'set', address: 'setting:model-triage-settings.layout', value: layout });
      if (!r.ok && layout !== 'split') say(`${layout}: ${JSON.stringify(r).slice(0, 160)}`); // split is the default: before the view is drawn there is nothing to set
      for (let i = 0; i < 10; i++) { const o = await run({ verb: 'open', address: 'view:model-triage-settings' }); if (o.ok) break; await sleep(2000); }
      await page.waitForSelector(`.axp-model-triage[data-layout="${layout}"]`, { timeout: 20_000 }).catch((e) => say(`layout ${layout}: ${e.message.split('\n')[0]}`));
      await page.waitForSelector('.axp-model-triage__main [role="grid"], .axp-model-triage__main .axf-grid', { timeout: 30_000 }).catch(() => undefined);
      await shoot(`opt-${layout}--model-triage-settings-manual`);
    }
    // the rule-group grid (default layout), by the tree's own control target
    await run({ verb: 'set', address: 'setting:model-triage-settings.layout', value: 'split' });
    say(`tree → group: ${JSON.stringify(await run({ verb: 'set', address: 'panel:model-triage-settings.tree', value: 'group:shape' })).slice(0, 300)}`);
    await shoot('opt-split--model-triage-settings-rules');
    // automatic mode, by the mode's own target
    await run({ verb: 'set', address: 'setting:model-triage-settings.mode', value: 'automatic' });
    await run({ verb: 'set', address: 'panel:model-triage-settings.tree', value: 'build:watchdog-rule-support-builds' });
    await shoot('opt-split--model-triage-settings-automatic');
    await run({ verb: 'set', address: 'setting:model-triage-settings.mode', value: 'manual' });
    await ctx.close();
  }
  console.log(shots.join('\n'));
  await browser.close(); browser = null;
  stopServer(); process.exit(0);
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { await browser?.close(); }
