/**
 * Screenshots of the Pipeline screen (view:pipeline): the map, a build's detail, the services, the list and the
 * activity feed, desktop and phone, against `vite preview` of dist/ with the plugin's routes answered from a fixture
 * (no VPS). The fixture is made by the real snapshot code (deploy/pipeline-status/core.mjs), so the shots show what
 * the screen shows for those builds. Every shot opens its view through console-control, like a deep link does.
 *
 *   node scripts/pipeline-shots.mjs <out-dir>        (build first: npm run build)
 *   PIPELINE_SHOTS_ONLY=map,detail,services,list,activity · PIPELINE_SHOTS_DEVICES=desktop,phone
 *   PIPELINE_SHOTS_DESIGN=<map design id>            (the map's layout choice, when the build has one)
 *   PIPELINE_SHOTS_STALE=1                           (the VPS stopped writing: the stale note)
 *   PIPELINE_SHOTS_PORT=7098 · PW_CHROMIUM=<chromium path>
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(APP, '../..');
const OUT = process.argv[2];
if (!OUT) { console.error('usage: node scripts/pipeline-shots.mjs <out-dir>'); process.exit(2); }
const PORT = Number(process.env.PIPELINE_SHOTS_PORT) || 7098;
const ORCH = 'build-orchestrator'; // axf-plugin:build-orchestrator
const P = `/api/plugins/${ORCH}`;
let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR, '/tmp/sc-pw'].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { console.error('playwright not found'); process.exit(2); }
const C = await import(pathToFileURL(join(ROOT, 'deploy/pipeline-status/core.mjs')).href);

// ------------------------------------------------------------------ the fixture: one busy afternoon

const NOW = Date.now();
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const step = (id, text, extra = {}) => ({ id, text, model: 'Opus', ...extra });
const BESIDE = { hand: { at: ago(120), by: 'Brett' } };
const p2 = (id, title, status, extra = {}) => ({ id, title, flow: 'pipeline-2', status, statusAt: ago(30), createdAt: ago(600), priority: 'P2', steps: [step('s1', 'Build it')], notes: [], statusLog: [{ status: 'pending', at: ago(600), by: 'planner' }, { status, at: ago(30), by: 'orchestrator' }], ...extra });
const BUILDS = [
  p2('voice-notes-tags', 'Voice notes: tags and search', 'pending', { number: 'B-3490', statusAt: ago(300), steps: [] }),
  p2('theme-export', 'Theme export to a file', 'pending', { number: 'B-3491', statusAt: ago(180), priority: 'P3', steps: [] }),
  p2('plan-studio-undo', 'Plan Studio: undo for step edits', 'split', { number: 'B-3484', statusAt: ago(95), priority: 'P1', steps: [step('s1', 'Undo stack'), step('s2', 'Buttons and keys')] }),
  p2('icon-browser-filter', 'Icon browser: filter by pack', 'split', { number: 'B-3485', statusAt: ago(60), pipeline: { heldAt: ago(50), heldBy: 'Brett', heldWhy: 'after the icon pack lands' } }),
  p2('console-look-density', 'Console look: density presets', 'pulling-main', { number: 'B-3483', statusAt: ago(2), ...BESIDE }),
  p2('pipeline-tighten-up', 'Pipeline tighten-up: all in one build', 'building', { number: 'B-3472', statusAt: ago(48), priority: 'P1', branch: 'claude/pipeline-tighten-up', pipeline: { account: 'w1', session: 'axf-pipeline-tighten-up--joey' },
    steps: [step('s1', 'Stopped stays stopped', { status: 'completed', done: true }), step('s2', 'No two builds active', { status: 'completed', done: true }), step('s3', 'One true source for settings', { status: 'building', model: 'Fable', account: 'w2', tmux: 'axf-pipeline-tighten-up--s3--joey' }), step('s4', 'Fix sessions that die', { status: 'building', account: 'w1', tmux: 'axf-pipeline-tighten-up--s4--lenny' }), step('s5', 'Report'), step('s6', 'Open the PR')],
    notes: [{ at: ago(47), by: 'orchestrator', text: 'Took the active place.' }, { at: ago(20), by: 'model-triage', text: 's3 goes to Fable: it touches a contract.' }],
    statusLog: [{ status: 'pending', at: ago(400), by: 'planner' }, { status: 'split', at: ago(390), by: 'orchestrator', why: '6 steps' }, { status: 'pulling-main', at: ago(50), by: 'orchestrator' }, { status: 'building', at: ago(48), by: 'orchestrator', why: 's1 is in a slot' }] }),
  p2('agent-voice-barge-in', 'Agent voice: barge-in', 'building', { number: 'B-3470', statusAt: ago(400), ...BESIDE, pipeline: { heldAt: ago(260), heldBy: 'claude-overnight', heldWhy: 'stopped: claude-overnight asked for pending' } }),
  p2('fix-toast-stack-1', 'Fix: toast stack CI', 'building', { number: 'B-3489', createdAt: ago(40), statusAt: ago(9), fixFor: { build: 'toast-stack', attempt: 1 }, hand: { at: ago(40), by: 'lander' }, priority: 'P0', steps: [step('s1', 'Fix the failing check', { status: 'building', account: 'w3', tmux: 'axf-fix-toast-stack-1--moe' })] }),
  p2('banner-widgets', 'Banner widgets', 'build-complete', { number: 'B-3468', statusAt: ago(26), ...BESIDE, pr: '#912' }),
  p2('toast-stack', 'Toast stack', 'failed', { number: 'B-3466', ...BESIDE, failedFrom: 'running-ci', attempt: 2, statusAt: ago(45), pr: '#905', failure: { kind: 'ci-red', status: 'running-ci', why: 'CI is red on 7e6a5f9 (Web Dev Console › theme-swap)', at: ago(45), retry: 'fix-pr' } }),
  p2('datagrid-pinning', 'DataGrid: pinned columns', 'running-ci', { number: 'B-3465', statusAt: ago(14), ...BESIDE, pr: '#909' }),
  p2('settings-search', 'Settings search: synonyms', 'landed', { number: 'B-3460', landedAt: ago(18), statusAt: ago(18), landed: { sha: 'a'.repeat(40), pr: 901 }, pr: '#901' }),
  p2('phone-connect', 'Phone Connect: pairing', 'landed', { number: 'B-3455', landedAt: ago(300), statusAt: ago(300), landed: { sha: 'b'.repeat(40), pr: 890 }, pr: '#890' }),
  p2('wake-word-tuning', 'Wake word tuning', 'landed', { number: 'B-3451', landedAt: ago(700), statusAt: ago(700), landed: { sha: 'b'.repeat(40), pr: 884 }, pr: '#884' }),
];
const SLOTS = { cap: 4, used: 3, free: 1, queued: 0, emergency: { used: 0, cap: 2 }, running: [
  { id: 'hl-1', name: 'pipeline-tighten-up', kind: 'headless', priority: 'normal', build: 'pipeline-tighten-up', session: 'axf-pipeline-tighten-up--s3--joey', by: 'pipeline', startedAt: ago(21) },
  { id: 'hl-2', name: 'pipeline-tighten-up', kind: 'headless', priority: 'normal', build: 'pipeline-tighten-up', session: 'axf-pipeline-tighten-up--s4--lenny', by: 'pipeline', startedAt: ago(6) },
  { id: 'hl-3', name: 'fix-toast-stack-1', kind: 'headless', priority: 'urgent', build: 'fix-toast-stack-1', session: 'axf-fix-toast-stack-1--moe', by: 'lander', startedAt: ago(9) }] };
const svc = (id, label, about, state, o = {}) => ({ id, label, about, kind: o.cron ? 'cron' : 'timer', unit: o.cron ? `cron:${o.cron}` : `${o.unit ?? `axf-${id}`}.timer`, known: true, state, enabled: state === 'missing' ? null : state !== 'off',
  schedule: o.schedule ?? 'every minute', lastRun: o.never ? null : { at: ago(o.last ?? 1), result: state === 'running' ? 'running' : state === 'failed' ? 'failed' : 'ok', exit: state === 'failed' ? 1 : 0 }, nextRun: state === 'off' || state === 'missing' ? '' : ago(-(o.next ?? 1)),
  settings: o.settings ?? null, log: { source: `/var/log/axf-${id}.log`, lines: o.log ?? [] }, extra: o.extra ?? {} });
const SERVICES = [
  svc('lander', 'Lander', 'Lands finished builds one at a time: one PR, main pulled in, CI once, merge.', 'on', { settings: { cli: 'node deploy/lander/settings.mjs get', address: '', rest: '' }, log: [`${ago(2).slice(0, 19)}Z datagrid-pinning running-ci: CI is running on 4c1d2e3 (14 min)`, `${ago(1).slice(0, 19)}Z toast-stack failed in running-ci, attempt 2: fix PR #913 is open`], extra: { switch: 'on', paused: false, sizeCapLines: 4000 } }),
  svc('orchestrator-tick', 'Orchestrator tick', 'The dispatcher: splits builds, gives one the active place, sends steps to slots.', 'on', { cron: 'axf-orchestrator-tick', log: ['tick: 1 active, 3 in slots, 1 free', 'tick: nothing to send'], settings: { cli: 'node apps/console-web/plugins/build-orchestrator/pipeline.mjs settings', address: '', rest: '' } }), // axf-plugin:build-orchestrator
  svc('expected-state-watchdog', 'VPS watchdog', 'Stops sessions and claude processes that belong to no open build; flags missing infrastructure.', 'running', { schedule: 'every 30 seconds', log: ['pass: 14 sessions, 14 expected, nothing stopped'] }),
  svc('expected-state-guard', 'VPS guard', 'Keeps the watchdog up and watches disk, load and the console.', 'on', { schedule: 'every 2 minutes', log: ['disk 61% · load 2.4 · console up'] }),
  svc('watchdog-l2', 'Pipeline watchdog', 'Stuck statuses, dead sessions and usage limits: failed and retried forward.', 'on', { cron: 'axf-watchdog-l2', schedule: 'every 2 minutes', log: ['no issues'] }),
  svc('check-in', 'Overnight check-in', 'A headless Claude session that checks the pipeline and repairs what it can. It never queues a build.', 'off', { unit: 'claude-loop', schedule: 'every 30 minutes', last: 540, extra: { switch: 'off', everyMin: 30, model: 'opus' }, log: ['check-in: 2 builds failed at CI, both have a fix PR; nothing to repair'] }),
  svc('gate-drill', 'Gate drill', 'Every night: each gate is proved in a sandbox; a miss alerts the phone.', 'failed', { schedule: 'every day at 03:10 UTC', last: 560, next: 880, log: ['8 of 9 gates caught', 'MISSED size-cap: a 9,000 line PR went through as one'], extra: { lastOk: false, caught: 8, total: 9, missed: ['size-cap'] } }),
  svc('pipeline-status', 'Pipeline status', 'Writes this snapshot every minute.', 'on', { log: [] }),
  svc('reaper', 'Reaper', 'Removes finished sessions, stale slots and leftover test processes.', 'on', { cron: 'axf-reaper', schedule: 'every 10 minutes', last: 4, next: 6, log: ['removed 2 finished sessions'] }),
  svc('tmux-keepalive', 'tmux keepalive', 'Keeps the always-on tmux server up in its own scope.', 'missing', { unit: 'tmux-keepalive', never: true, schedule: '' }),
];
const facts = { host: 'vps', services: SERVICES, installed: (b) => (b.landed?.sha === 'b'.repeat(40) ? true : b.landed?.sha === 'a'.repeat(40) ? false : null),
  hold: { state: 'clear', since: '', history: [{ at: ago(900), event: 'held', build: 'wake-word-tuning' }] },
  triage: [{ model: 'Fable', rule: 'contracts', why: 'touches a schema', lane: 'step', at: ago(21), build: 'pipeline-tighten-up', step: 's3' }],
  issues: [{ kind: 'build-stuck', build: 'banner-widgets', status: 'build-complete', minutes: 26 }] };
const stale = process.env.PIPELINE_SHOTS_STALE === '1';
const snapshot = C.snapshotOf({ builds: BUILDS, slots: SLOTS, facts, now: stale ? NOW - 20 * 60000 : NOW });
const STATUS = { ok: true, snapshot, fresh: !stale, ageSec: stale ? 1200 : 8, maxAgeSec: 180, source: 'host-file' };
const detailOf = (id) => { const b = BUILDS.find((x) => x.id === id); return b ? { ok: true, generatedAt: new Date(NOW).toISOString(), build: C.buildDetail(b, { now: NOW, repo: 'example/repo', installed: facts.installed, log: { source: `/root/axf-builds/${id}/${id}.log`, lines: ['● Reading the settings resolver…', '● Edit framework/core/settings-sources.mjs', '● Bash(node framework/spec/check-settings-sources.mjs)', '  settings-sources: 122/122 checks passed', '● Committing s3'] } }) } : null; };
const ev = (min, source, service, build, kind, text, by = '') => ({ id: `${source}:${min}`, at: ago(min), source, service, build, kind, text, by });
const EVENTS = { ok: true, $axf: 'pipeline-events@1', cursor: 'c1', generatedAt: new Date(NOW).toISOString(), sources: { builds: 'ok', lander: 'ok', watchdog: 'ok' }, events: [
  ev(48, 'builds', 'orchestrator', 'pipeline-tighten-up', 'status', 'Pulling main → Building', 'orchestrator'), ev(45, 'lander', 'lander', 'toast-stack', 'failed', 'failed in running-ci, attempt 2: CI is red on 7e6a5f9'),
  ev(40, 'lander', 'lander', 'fix-toast-stack-1', 'fix', 'fix PR #913 opened for toast-stack'), ev(26, 'builds', 'orchestrator', 'banner-widgets', 'status', 'Building → Build complete', 'orchestrator'),
  ev(21, 'builds', 'model-triage', 'pipeline-tighten-up', 'step', 'step s3 goes to Fable (contracts)', 'model-triage'), ev(18, 'lander', 'lander', 'settings-search', 'landed', 'merged #901 into main'),
  ev(14, 'lander', 'lander', 'datagrid-pinning', 'status', 'Merging PR → Running CI'), ev(9, 'watchdog', 'watchdog-l2', 'agent-voice-barge-in', 'stuck', 'held for 4 h: stopped by claude-overnight'),
  ev(6, 'builds', 'orchestrator', 'pipeline-tighten-up', 'step', 'step s4 sent to slot 2 (w1)', 'orchestrator'), ev(2, 'builds', 'orchestrator', 'console-look-density', 'status', 'Split → Pulling main', 'orchestrator')] };
const LANDER = { ok: true, owner: 'deploy/lander/settings.mjs', from: {}, settings: { sizeCapLines: 4000, enabled: true, flakyReruns: 1, maxAttempts: 5, maxFixes: 2, ciTimeoutMin: 120, fixTimeoutMin: 60 },
  keys: [{ key: 'sizeCapLines', label: 'Size cap (lines per PR)', type: 'int', help: 'Lines changed one PR may carry before a build\'s steps are split into 2, 3 or more PRs.', min: 50, max: 10000000, default: 4000 },
    { key: 'enabled', label: 'Lander on', type: 'bool', help: 'Off: the timer still ticks and every tick does nothing.', default: true },
    { key: 'flakyReruns', label: 'Flaky reruns', type: 'int', help: 'Re-dispatches per head of a red CI that is an infra error with no test output.', min: 0, max: 1, default: 1 },
    { key: 'maxAttempts', label: 'Max attempts', type: 'int', help: 'Failures one landing run may have before it stops and waits for Brett.', min: 1, max: 20, default: 5 },
    { key: 'maxFixes', label: 'Max fixes', type: 'int', help: 'Fix sessions one PR may get on its own branch.', min: 0, max: 10, default: 2 },
    { key: 'ciTimeoutMin', label: 'CI timeout (minutes)', type: 'int', help: 'CI still running after this long counts as a failure.', min: 10, max: 600, default: 120 },
    { key: 'fixTimeoutMin', label: 'Fix timeout (minutes)', type: 'int', help: 'A fix session that pushed nothing within this long is a failed attempt.', min: 5, max: 600, default: 60 }] };
const CHECKIN = { ok: true, settings: { checkinOn: false, everyMin: 30, claudeModel: 'opus', claudeAccount: '', timeLimitMin: 25 }, labels: { checkinOn: 'Overnight check-in on', everyMin: 'Check-in every (minutes)', claudeModel: 'Check-in model', claudeAccount: 'Check-in Claude account', timeLimitMin: 'Check-in time limit (minutes)' }, limits: { everyMin: [5, 720], timeLimitMin: [5, 120] }, models: ['opus', 'fable'], session: '' };
const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };

// ------------------------------------------------------------------ the shots

/** view → what console-control opens, and what must be on screen before the picture is taken. */
const SHOTS = {
  map: { open: 'view:pipeline/tab:pipeline.view=map', wait: '.axp-pipeline-map' },
  detail: { open: 'view:pipeline/tab:pipeline.view=map', press: 'view:pipeline/grid:pipeline.map/row:pipeline-tighten-up/button:detail', wait: '#axp-pipeline-drawer .axp-pipeline-detail' },
  services: { open: 'view:pipeline/tab:pipeline.view=services', wait: '.axp-pipeline-services' },
  list: { open: 'view:pipeline/tab:pipeline.view=list', wait: '[data-pipeline-view="list"]' },
  activity: { open: 'view:pipeline/tab:pipeline.view=activity', wait: '[data-pipeline-view="activity"]' },
};
const DEVICES = { desktop: [{ width: 1440, height: 1000 }, false], phone: [{ width: 412, height: 915 }, true] };
const design = process.env.PIPELINE_SHOTS_DESIGN || '';

const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: APP, stdio: process.env.PIPELINE_SHOTS_DEBUG ? 'inherit' : 'ignore' });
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
  for (const view of (process.env.PIPELINE_SHOTS_ONLY || Object.keys(SHOTS).join(',')).split(',').filter((v) => SHOTS[v])) {
    for (const device of (process.env.PIPELINE_SHOTS_DEVICES || 'desktop,phone').split(',').filter((d) => DEVICES[d])) {
      const [viewport, mobile] = DEVICES[device];
      const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => say(`${view} ${device}: page error: ${e.message.split('\n')[0]}`));
      await page.route('**/api/**', (r) => {
        const u = new URL(r.request().url());
        const json = (body) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
        if (u.pathname === '/api/me') return json(ME);
        if (u.pathname === `${P}/pipeline-status`) return json(STATUS);
        if (u.pathname === `${P}/pipeline-events`) return json(u.searchParams.get('since') ? { ...EVENTS, events: [] } : EVENTS);
        if (u.pathname === `${P}/lander-settings`) return json(LANDER);
        if (u.pathname === `${P}/check-in`) return json(CHECKIN);
        const b = /\/pipeline-build\/(.+)$/.exec(u.pathname);
        if (b) { const d = detailOf(decodeURIComponent(b[1])); return d ? json(d) : r.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ detail: 'no such build' }) }); }
        if (r.request().method() === 'GET' && u.pathname === '/api/events') return r.abort();
        return r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'offline (shots)' }) });
      });
      await page.goto(`http://127.0.0.1:${PORT}/`);
      await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: 30_000 });
      const run = (cmd) => page.evaluate((c) => window.axfConsoleControl(c), cmd).catch((e) => ({ ok: false, error: String(e).slice(0, 200) }));
      const shot = SHOTS[view];
      // the plugins install a moment after the shell: wait until the screen's own targets are there
      let installed = false;
      for (let i = 0; i < 80 && !installed; i++) { installed = await page.evaluate(async () => (await window.axfConsoleControl({ verb: 'list' })).targets?.some((t) => t.address === 'view:pipeline/tab:pipeline.view') === true).catch(() => false); if (!installed) await sleep(250); }
      if (!installed) say(`${view} ${device}: the Pipeline screen did not install`);
      if (design) say(`${view} ${device}: design ${design} → ${JSON.stringify(await run({ verb: 'set', address: 'view:settings/tab:settings.tabs=plugins/subtab:settings.subtabs=build-orchestrator/setting:pipeline.mapDesign', value: design })).slice(0, 160)}`);
      const opened = await run({ verb: 'open', address: shot.open });
      if (opened?.ok === false) say(`${view} ${device}: open → ${JSON.stringify(opened).slice(0, 200)}`);
      if (shot.press) { await page.waitForSelector('.axp-pipeline-map', { timeout: 15_000 }).catch(() => {}); const pr = await run({ verb: 'press', address: shot.press }); if (pr?.ok === false) say(`${view} ${device}: press → ${JSON.stringify(pr).slice(0, 200)}`); }
      await page.waitForSelector(shot.wait, { timeout: 15_000 }).catch((e) => say(`${view} ${device}: ${e.message.split('\n')[0]}`));
      await sleep(900);
      const file = join(OUT, `pipeline-${view}${design ? `-${design}` : ''}${stale ? '-stale' : ''}-${device}.png`);
      await page.screenshot({ path: file, fullPage: !mobile });
      shots.push(file);
      await ctx.close();
    }
  }
  console.log(shots.join('\n'));
  await browser.close(); browser = null;
  server.kill('SIGTERM'); process.exit(0);
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { await browser?.close(); }
