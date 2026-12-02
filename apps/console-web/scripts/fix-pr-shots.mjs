/**
 * Screenshots of the Fix PR chip (fix-pr@1: red CI is fixed by its own PR off main) for UI Review, desktop and phone,
 * against `vite preview` of dist/ with the table and plan routes answered from a fixed fixture: axf-plugin:build-orchestrator
 *   the Build orchestrator table in each of the three looks (chip, chain, dot; choice set fix-pr-chip), with the
 *   build whose CI was red expanded to its card (every fix attempt) and its fix build ("Fixes <build>") in the list;
 *   the Plan Studio 2.0 plan that was sent as that build, with its Fix PR line and the way to the orchestrator.
 *
 *   node apps/console-web/scripts/fix-pr-shots.mjs <out-dir>     (build first: npm run build)
 *   FP_SHOTS_PORT=7096 · FP_SHOTS_APP=<a built console app dir> · PW_CHROMIUM=<chromium path>
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { fixBranchName } from '../../../framework/core/fix-pr.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = process.env.FP_SHOTS_APP || join(HERE, '..');
const ROOT = join(HERE, '../..');
const OUT = process.argv[2];
if (!OUT) { console.error('usage: node scripts/fix-pr-shots.mjs <out-dir>'); process.exit(2); }
const PORT = Number(process.env.FP_SHOTS_PORT) || 7096;
let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR, '/tmp/sc-pw'].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { console.error('playwright not found'); process.exit(2); }

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const REPO = 'https://github.com/MossesX/AmberX-AXF';
/** A PR as the screens write it. */
const prNo = (n) => `${'#'}${n}`;
const step = (id, title, status, model, account, slot, min, extra = {}) => ({ id, title, status, attempt: status === 'failed' ? 1 : 0, model, account, slot, prNumber: 0, at: ago(min), by: 'pipeline', uid: `st-${id}-${title.length}`, splitBy: '', split: '', modelBy: 'triage', ...extra });
const row = (id, title, status, steps, min, extra = {}) => {
  const done = steps.filter((s) => s.status === 'completed' || s.status === 'in-pr').length;
  const one = (k) => { const v = [...new Set(steps.map((s) => s[k]).filter(Boolean))]; return v.length === 1 ? v[0] : v.length ? 'mixed' : ''; };
  return { id, title, status, attempt: 0, flow: 'pipeline-2', emergency: false, emergencyBy: '', steps, done, total: steps.length, model: one('model'), account: one('account'), slot: one('slot'), prNumber: 0, pr: '', branch: `claude/${id}`, at: ago(min), by: 'lander', createdAt: ago(min + 95), updatedAt: ago(min), clash: null, fix: null, ...extra };
};
const TITLES = { 'skins-hot-swap': 'Skins: hot-swap tokens', 'help-coverage-gate': 'Help: coverage gate', 'voice-wake-word': 'Voice: wake word' };
const link = (build, attempt, state, pr, label, tone) => ({ attempt, build: `fix-${build}-${attempt}`, pr, branch: fixBranchName(build, attempt), state, label, tone, url: pr ? `${REPO}/pull/${pr}` : '', title: `Fix CI: ${TITLES[build]} (attempt ${attempt})`, at: ago(40 - attempt * 12), target: `row:${build}/fix-pr:${attempt}`, address: `row:${build}/step:fix-pr-${attempt}` });
const CHAIN = [link('skins-hot-swap', 1, 'ci-red', 1051, 'CI red', 'danger'), link('skins-hot-swap', 2, 'fix-open', 1053, 'Fix PR open', 'info')];
const ROWS = [
  row('skins-hot-swap', 'Skins: hot-swap tokens', 'failed', [
    step('s1', 'Token registry', 'in-pr', 'Opus', 'hulu0241', '1', 70, { prNumber: 1050 }), step('s2', 'Swap at runtime', 'in-pr', 'Opus', 'hulu0241', '2', 64, { prNumber: 1050 }), step('s3', 'Contract fixtures', 'in-pr', 'Fable', 'amberx-2', '3', 58, { prNumber: 1050 }),
  ], 44, { attempt: 1, prNumber: 1050, pr: `${REPO}/pull/1050`, fix: { fixFor: null, chain: CHAIN, state: 'fix-open', label: 'Fix PR open', tone: 'info', needsLook: false } }),
  row('fix-skins-hot-swap-2', 'Fix CI: Skins hot-swap tokens (attempt 2)', 'running-ci', [step('s1', 'Fix the red checks of skins-hot-swap', 'in-pr', 'Fable', 'amberx-2', '4', 9, { prNumber: 1053 })], 4,
    { prNumber: 1053, pr: `${REPO}/pull/1053`, branch: 'fix/skins-hot-swap-2', fix: { fixFor: { build: 'skins-hot-swap', attempt: 2, title: 'Skins: hot-swap tokens', target: 'row:skins-hot-swap', failedChecks: ['Framework checks', 'Console tests'] }, chain: [], state: '', label: '', tone: '', needsLook: false } }),
  row('help-coverage-gate', 'Help: coverage gate', 'running-ci', [step('s1', 'Gate', 'in-pr', 'Opus', 'hulu0241', '1', 30, { prNumber: 1049 })], 6,
    { prNumber: 1049, pr: `${REPO}/pull/1049`, fix: { fixFor: null, chain: [link('help-coverage-gate', 1, 'fix-landed', 1048, 'Fix landed', 'ok')], state: 'landing-on-fix', label: 'Landing on the fix', tone: 'accent', needsLook: false } }),
  row('voice-wake-word', 'Voice: wake word', 'failed', [step('s1', 'Wake word', 'in-pr', 'Opus', 'amberx-2', '2', 200, { prNumber: 1040 })], 95,
    { attempt: 1, prNumber: 1040, pr: `${REPO}/pull/1040`, fix: { fixFor: null, chain: [link('voice-wake-word', 1, 'ci-red', 1041, 'CI red', 'danger'), link('voice-wake-word', 2, 'ci-red', 1044, 'CI red', 'danger'), link('voice-wake-word', 3, 'fix-pending', 0, 'Fix pending', 'warn')], state: 'fix-pending', label: 'Fix pending', tone: 'warn', needsLook: true } }),
  row('console-dock-sizes', 'Console: dock sizes', 'building', [step('s1', 'Dock sizes', 'building', 'Opus', 'hulu0241', '3', 12), step('s2', 'Persist', 'ready', 'Opus', '', '', 3)], 12),
  row('glossary-index-search', 'Glossary index: search by alias', 'pending', [], 44),
];
const waitsOn = (r) => { const l = r.fix?.chain?.at(-1); return r.fix?.state && r.fix.state !== 'landing-on-fix' && l && l.state !== 'fix-landed' ? { buildId: l.build, number: '', title: l.title, reason: `Waiting for its fix PR: ${l.title}` } : null; };
for (const r of ROWS) r.view = { state: r.status === 'failed' ? 'failed' : r.status, label: r.fix?.state ? r.fix.label : r.status === 'failed' ? 'Failed, attempt 1' : r.status.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()), tone: r.fix?.state ? ({ danger: 'danger', warn: 'warning', ok: 'success', info: 'info', accent: 'accent' })[r.fix.tone] : r.status === 'failed' ? 'danger' : 'info', icon: 'circle', line: r.fix?.state === 'fix-open' ? 'Its CI was red: fix attempt 2 is landing as its own PR. This build lands on top of it.' : r.fix?.state === 'fix-pending' ? 'Its CI was red: fix attempt 3 is being built on its own branch off main.' : r.fix?.state === 'landing-on-fix' ? `Landing on top of fix PR ${prNo(1048)}: only the checks that were red are read.` : r.fix?.fixFor ? 'The fix PR for Skins: hot-swap tokens is in CI (one run).' : '', attempt: 1, waitingOn: waitsOn(r), mergeLine: null, split: null, fromStore: true };
for (const r of ROWS) { r.number = `B-${String(1200 + ROWS.indexOf(r)).padStart(4, '0')}`; r.split = null; r.splitLabel = ''; }
const TABLE = { ok: true, rev: 29890, updatedAt: ago(0), profile: 'all', rows: ROWS, limit: 100, offset: 0, total: ROWS.length };
/** The console's local storage prefix (src/api.ts LS). */
const LS = process.env.FP_SHOTS_LS || 'axf-console:';
const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };
const FIX_PRS = { ok: true, $axf: 'fix-prs@1', build: 'skins-hot-swap', title: 'Skins: hot-swap tokens', fixFor: null, fixPrs: CHAIN, chain: CHAIN, count: 2, state: 'fix-open', label: `Fix PR ${prNo(1053)} · attempt 2 · Fix PR open`, tone: 'info', needsLook: false, original: 'skins-hot-swap', status: 'failed' };

// Plan Studio 2.0: one plan, sent as the build whose CI was red
const PLAN = 'plan-skins';
const item = (id, kind, title, parent, extra = {}) => ({ id, kind, title, body: '', parent, order: 0, status: 'open', done: false, priority: '', model: '', minutes: 0, tags: [], links: [], collapsed: false, createdAt: ago(900), updatedAt: ago(60), ...extra });
const LIVE = { $axf: 'plan-live@1', build: 'skins-hot-swap', number: 'B-1200', profile: 'all', status: 'failed', label: 'Failed, attempt 1', state: 'failed', stateLabel: 'Failed', attempt: 1, at: ago(44), steps: { done: 3, total: 3 }, held: false, locked: true, split: true, pr: 1050 };
const TREE = { ok: true, rev: 41, store: 'fixture', onHub: false, watch: false, sent: 1, trash: [], items: [
  item(PLAN, 'plan', 'Skins: hot-swap tokens', null, { priority: 'P1', links: [{ type: 'build', ref: 'all:skins-hot-swap', label: 'skins-hot-swap' }], live: LIVE, locked: true }),
  item('plan-help', 'plan', 'Help: coverage gate', null, { order: 1 }),
] };
const PLAN_BUILD = { ok: true, plan: { id: PLAN, title: 'Skins: hot-swap tokens', status: 'open' }, earlier: [], say: '',
  build: { id: 'skins-hot-swap', number: 'B-1200', title: 'Skins: hot-swap tokens', status: 'failed', label: 'Failed, attempt 1', state: 'failed', stateLabel: 'Failed', attempt: 1, at: ago(44), pipelineView: { state: 'failed', label: 'CI red: fix PR open', tone: 'warning', icon: 'alert', line: 'Its CI was red: the fix goes out as its own PR off main, then this build lands on top.', attempt: 1, waitingOn: null, mergeLine: null, split: null }, split: null, clash: null, pr: 1050, prUrl: `${REPO}/pull/1050`, branch: 'claude/skins-hot-swap', held: false, landed: false,
    fix: { state: 'fix-open', label: 'Fix PR open', tone: 'info', needsLook: false, fixFor: null, chain: CHAIN.map(({ attempt, build, pr, branch, state, label, tone, url, target }) => ({ attempt, build, pr, branch, state, label, tone, url, target })) } },
  steps: ROWS[0].steps.map((s) => ({ id: s.id, uid: s.uid, row: `orch:skins-hot-swap:${s.id}`, title: s.title, text: s.title, model: s.model, modelBy: 'triage', splitBy: 'vps', status: 'in-pr', label: `In PR ${prNo(1050)}`, state: 'sent', stateLabel: 'Sent', attempt: 1, done: true, minutes: 15, pr: 1050 })) };

const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: APP, stdio: process.env.FP_SHOTS_DEBUG ? 'inherit' : 'ignore' });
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
  const DEVICES = [['desktop', { width: 1440, height: 1000 }, false], ['phone', { width: 412, height: 915 }, true]];
  const open = async (viewport, mobile, layout) => {
    const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
    const page = await ctx.newPage();
    // the look under test, as the console keeps it (api.ts writeLocal: `<LS>orch-fix-pr-layout`), before the page loads
    await page.addInitScript(([key, v]) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* storage off */ } }, [`${LS}orch-fix-pr-layout`, layout]);
    await page.route('**/api/**', (r) => {
      const u = new URL(r.request().url());
      const json = (body) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      if (u.pathname === '/api/me') return json(ME);
      if (u.pathname === '/api/plugins/build-orchestrator/table') return json(u.searchParams.get('since') === String(TABLE.rev) ? { ok: true, unchanged: true, rev: TABLE.rev } : TABLE); // axf-plugin:build-orchestrator
      if (u.pathname.startsWith('/api/plugins/build-orchestrator/fix-prs/')) return json(FIX_PRS); // axf-plugin:build-orchestrator
      if (u.pathname === '/api/plugins/plan-studio-2/state') return json(TREE); // axf-plugin:plan-studio-2
      if (u.pathname === `/api/plugins/plan-studio-2/plans/${PLAN}/build`) return json(PLAN_BUILD); // axf-plugin:plan-studio-2
      if (r.request().method() === 'GET' && /\/events$/.test(u.pathname)) return r.abort();
      return r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'offline (shots)' }) });
    });
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: 30_000 });
    const run = (cmd) => page.evaluate((c) => window.axfConsoleControl(c), cmd);
    return { ctx, page, run };
  };
  // 1. the orchestrator: the three looks of the chip, the red build's card open
  for (const layout of ['chip', 'chain', 'dot']) {
    for (const [device, viewport, mobile] of DEVICES) {
      const { ctx, page, run } = await open(viewport, mobile, layout);
      say(`orchestrator ${layout} ${device}: open → ${JSON.stringify(await run({ verb: 'open', address: 'view:build-orchestrator' }).catch((e) => String(e))).slice(0, 120)}`);
      await page.waitForSelector('.st-page .axf-grid-row', { timeout: 20_000 });
      // the build whose CI was red: its card (every fix attempt). The title is clicked: the "waiting for" link opens the fix build
      await page.locator('.st-page .axf-grid-row .oc-cell-title strong', { hasText: /^Skins: hot-swap tokens$/ }).first().click({ timeout: 5000 }).catch((e) => say(`row click: ${e.message.split('\n')[0]}`));
      await sleep(1200);
      for (const t of await page.locator('.fx-toast, [role="status"].fx-toast').all()) await t.evaluate((el) => el.remove()).catch(() => undefined);
      const file = join(OUT, `opt-${layout}--fix-pr-orchestrator-${device}.png`);
      await page.screenshot({ path: file, fullPage: !mobile });
      shots.push(file); say(`  ${file} · chips ${await page.locator('[data-fix-pr]').count()} · card ${await page.locator('[data-fix-prs]').count()}`);
      await ctx.close();
    }
  }
  // 2. Plan Studio 2.0: the sent plan with its Fix PR line (the same in every look: it links to the orchestrator row)
  for (const [device, viewport, mobile] of DEVICES) {
    const { ctx, page, run } = await open(viewport, mobile, 'chip');
    say(`plan studio ${device}: open → ${JSON.stringify(await run({ verb: 'open', address: 'view:plan-studio-2' }).catch((e) => String(e))).slice(0, 120)}`);
    await page.waitForSelector('[data-ps2-build], .axp-plan-studio-2', { timeout: 20_000 }).catch((e) => say(`plan studio: ${e.message.split('\n')[0]}`));
    await sleep(1500);
    const file = join(OUT, `fix-pr-plan-studio-${device}.png`);
    await page.screenshot({ path: file, fullPage: !mobile });
    shots.push(file); say(`  ${file} · fix line ${await page.locator('[data-ps2-line="fix-prs"]').count()}`);
    await ctx.close();
  }
  console.log(shots.join('\n'));
  await browser.close(); browser = null;
  server.kill('SIGTERM'); process.exit(0);
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { await browser?.close(); }
