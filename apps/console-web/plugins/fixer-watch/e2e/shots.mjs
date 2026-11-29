/**
 * Screenshots of Builds → Fixer Watch for UI Review: desktop and phone, one per scene, against `vite preview` of
 * dist/ with /api/plugins/fixer-watch answered in the page from a scripted run (no fixer, no server part):
 *   tree      the Plan tree mid-run: nested decisions and actions, every badge, a row's details open, cost per plan;
 *             once per layout (strips, rail, split: the UI Review choice set in ../choices.json)
 *   terminal  the Terminal tab following the live output
 *   plain     the Plain English tab
 *   kill      the kill switch asking for its reason
 *   ended     the same run after the kill: clocks frozen, nothing left running
 *   empty     no run yet
 *
 * The run is a real event script folded by the reference core, sent the way the server sends it: one snapshot, then
 * live events on a stream that stays open (a timer and a line of output every second), so the page is truly live in
 * the pictures and the hook, the reducer and every tab run for real.
 *
 *   node apps/console-web/plugins/fixer-watch/e2e/shots.mjs <out-dir>     (build first: npm run build in apps/console-web)
 *   FW_SHOTS_ONLY=tree,kill picks scenes · FW_SHOTS_PORT=<port> · PW_CHROMIUM=<chromium path> · FW_SHOTS_DEBUG=1
 * Also checks what it pictures: exits 1 when a scene does not show what it should (rows, badges, live clocks).
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '../../..');
const ROOT = join(APP, '../..');
const OUT = process.argv[2];
if (!OUT) { console.error('usage: node shots.mjs <out-dir>'); process.exit(2); }
const CORE = join(ROOT, 'framework/core/fixer-run.mjs');
if (!existsSync(CORE)) { console.error('framework/core/fixer-run.mjs is not here: the page folds its stream with it'); process.exit(2); }
const core = await import(pathToFileURL(CORE).href);

const freePort = () => new Promise((res, rej) => { const s = createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
const PORT = Number(process.env.FW_SHOTS_PORT) || await freePort();
let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR, '/tmp/sc-pw'].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { console.error('playwright not found'); process.exit(2); }

// ---------------------------------------------------------------- the scripted run

const RUN = 'run-20261129-0912';
const T0 = Date.parse('2026-11-29T09:12:00Z');
let seq = 0;
const ev = (sec, kind, fields = {}) => ({ v: 1, run: RUN, seq: ++seq, at: new Date(T0 + sec * 1000).toISOString(), kind, ...fields });
const tok = (input, output, cacheRead = 0, cacheWrite = 0) => ({ input, output, cacheRead, cacheWrite });
let spent = { tokens: tok(0, 0), usd: 0 };
const cost = (sec, node, tokens, usd) => {
  spent = { tokens: tok(spent.tokens.input + tokens.input, spent.tokens.output + tokens.output, spent.tokens.cacheRead + tokens.cacheRead, spent.tokens.cacheWrite + tokens.cacheWrite), usd: Math.round((spent.usd + usd) * 1e6) / 1e6 };
  return ev(sec, 'cost', { node, tokens, usd, total: spent, model: 'claude-fable-5', estimated: true });
};
const health = (sec, cpuPct, memGb, diskFreeGb) => ev(sec, 'health', { cpuPct, load1: Math.round(cpuPct * 0.08 * 100) / 100, cores: 8, memUsedBytes: Math.round(memGb * 2 ** 30), memTotalBytes: 16 * 2 ** 30, diskFreeBytes: Math.round(diskFreeGb * 2 ** 30), diskTotalBytes: 160 * 2 ** 30, mount: '/' });
const out = (sec, text, node = '', stream = 'out') => ev(sec, 'output', { text, node, stream });

const SCRIPT = [
  ev(0, 'run', { state: 'starting', title: 'Get the nightly deploy green', model: 'claude-fable-5', cap: { ms: 45 * 60_000, usd: 20 } }),
  ev(0, 'timer', { elapsedMs: 0, capMs: 45 * 60_000, leftMs: 45 * 60_000 }),
  ev(1, 'run', { state: 'running', session: 'axf-fixer' }),
  ev(1, 'say', { text: 'The fixer has started.' }),
  out(1, '[session started · claude-fable-5]\n'),
  ev(4, 'plan', { id: 'plan-1', parent: '', title: 'Get the nightly deploy green', detail: { goal: 'The nightly deploy finishes and the site answers.', steps: ['Find out why the deploy fails', 'Fix the cause', 'Run the deploy again', 'Check the site answers'] } }),
  ev(4, 'say', { text: 'Made a plan with 4 steps: get the nightly deploy green.', node: 'plan-1' }),
  out(5, 'The nightly deploy has failed three nights in a row. I will read the last run first.\n'),
  ev(6, 'decision', { id: 'd-1', parent: 'plan-1', title: 'Read the last failed deploy before changing anything', detail: { why: 'Three nights failed the same way. The log of the last one says where it stops, and reading it costs nothing.', options: [{ label: 'Read the last deploy log', chosen: true, why: 'It shows the first error.' }, { label: 'Run the deploy again and watch', why: 'Slow, and it would fail the same way.' }] } }),
  ev(6, 'say', { text: 'The deploy has failed three nights running, so I am reading the last failure first.', node: 'd-1' }),
  ev(7, 'action-start', { id: 'a-1', parent: 'd-1', title: 'Read the last deploy log', detail: { tool: 'bash', commands: ['journalctl -u axf-deploy --since yesterday | tail -n 200'] } }),
  out(7, '$ journalctl -u axf-deploy --since yesterday | tail -n 200\n', 'a-1', 'in'),
  out(9, 'Nov 29 02:00:07 vps deploy[4121]: pulling images…\nNov 29 02:03:41 vps deploy[4121]: write /var/lib/docker/tmp/GetImageBlob: no space left on device\nNov 29 02:03:41 vps deploy[4121]: deploy failed (exit 1)\n', 'a-1'),
  ev(10, 'action-end', { id: 'a-1', status: 'passed', detail: { exitCode: 0, output: 'write /var/lib/docker/tmp/GetImageBlob: no space left on device\ndeploy failed (exit 1)\n', summary: 'The deploy stops while pulling images: the disk is full.' } }),
  cost(10, 'a-1', tok(4200, 380, 61000), 0.0765),
  health(10, 34.2, 9.1, 3.4),
  ev(12, 'decision', { id: 'd-2', parent: 'a-1', title: 'Free disk space, then deploy again', detail: { why: 'The log says the disk is full. Old images and build cache are the usual cause and are safe to remove.', options: [{ label: 'Remove unused images and build cache', chosen: true, why: 'Safe: nothing running uses them.' }, { label: 'Grow the disk', why: 'Needs a person and costs money every month.' }] } }),
  ev(12, 'say', { text: 'The server ran out of disk space while downloading the new version. I am going to clear out old files it no longer needs.', node: 'd-2' }),
  ev(13, 'action-start', { id: 'a-2', parent: 'd-2', title: 'Measure what is using the disk', detail: { tool: 'bash', commands: ['df -h /', 'docker system df'] } }),
  out(13, '$ df -h / && docker system df\n', 'a-2', 'in'),
  out(15, 'Filesystem      Size  Used Avail Use% Mounted on\n/dev/sda1       160G  157G  3.4G  98% /\nTYPE            TOTAL     ACTIVE    SIZE      RECLAIMABLE\nImages          212       14        96.3GB    81.2GB (84%)\nBuild Cache     1840      0         31.7GB    31.7GB\n', 'a-2'),
  ev(16, 'action-end', { id: 'a-2', status: 'passed', detail: { exitCode: 0, summary: 'Old images and build cache hold 113 GB that can be removed.' } }),
  cost(16, 'a-2', tok(900, 210, 66000), 0.036),
  ev(17, 'action-start', { id: 'a-3', parent: 'd-2', title: 'Remove unused images', detail: { tool: 'bash', commands: ['docker image prune -a --force --filter "until=72h"'] } }),
  out(17, '$ docker image prune -a --force --filter "until=72h"\n', 'a-3', 'in'),
  out(24, 'Error response from daemon: a prune operation is already running\n', 'a-3', 'err'),
  ev(25, 'action-end', { id: 'a-3', status: 'failed', detail: { exitCode: 1, errors: ['Error response from daemon: a prune operation is already running'], output: 'Error response from daemon: a prune operation is already running\n', summary: 'Another clean-up was already running, so this one was refused.' } }),
  ev(25, 'say', { text: 'A step did not work: another clean-up was already running. Looking at what went wrong.', tone: 'warn', node: 'a-3' }),
  cost(25, 'a-3', tok(700, 160, 67000), 0.0318),
  health(25, 71.5, 9.6, 3.4),
  ev(27, 'decision', { id: 'd-3', parent: 'a-3', title: 'Wait for the other clean-up, then try again', detail: { why: 'The nightly maintenance job prunes at the same time. Waiting for it is safer than stopping it.' } }),
  ev(27, 'say', { text: 'The nightly maintenance is cleaning up too. I will let it finish and then try again.', node: 'd-3' }),
  ev(28, 'action-start', { id: 'a-4', parent: 'd-3', title: 'Wait for the running clean-up to finish', detail: { tool: 'bash', commands: ['while pgrep -f "docker.*prune" >/dev/null; do sleep 5; done'] } }),
  ev(58, 'action-end', { id: 'a-4', status: 'passed', detail: { exitCode: 0, summary: 'The other clean-up finished after 30 seconds.' } }),
  ev(59, 'action-start', { id: 'a-5', parent: 'd-3', title: 'Remove unused images (second try)', detail: { tool: 'bash', commands: ['docker image prune -a --force --filter "until=72h"'], files: [] } }),
  out(59, '$ docker image prune -a --force --filter "until=72h"\n', 'a-5', 'in'),
  out(96, 'Deleted Images: 187\nTotal reclaimed space: 78.4GB\n', 'a-5'),
  ev(97, 'action-end', { id: 'a-5', status: 'passed', detail: { exitCode: 0, output: 'Deleted Images: 187\nTotal reclaimed space: 78.4GB\n', summary: '187 old images removed: 78 GB free again.' } }),
  ev(97, 'say', { text: 'Cleared 78 GB of old files. The server has room again.', tone: 'good', node: 'a-5' }),
  cost(97, 'a-5', tok(1100, 240, 69000), 0.0402),
  health(97, 22.8, 8.9, 81.9),
  ev(99, 'action-start', { id: 'a-6', parent: 'd-2', title: 'Clear the build cache', detail: { tool: 'bash', commands: ['docker builder prune --force'] } }),
  ev(99, 'action-end', { id: 'a-6', status: 'skipped', detail: { summary: 'Not needed: there is enough room now, and the cache makes the next deploy faster.' } }),
  ev(101, 'plan', { id: 'plan-2', parent: 'd-3', title: 'Stop this from happening again', detail: { goal: 'The disk does not fill up between deploys.', steps: ['Move the nightly clean-up to run before the deploy', 'Alert when the disk is under 15% free'] } }),
  ev(101, 'say', { text: 'Made a second plan so the disk does not fill up again: clean up before each deploy, and warn when space gets low.', node: 'plan-2' }),
  ev(103, 'decision', { id: 'd-4', parent: 'plan-2', title: 'Run the clean-up before the deploy, not at the same time', detail: { why: 'Both start at 02:00 today, which is why the prune collided. The clean-up should finish first.' } }),
  ev(104, 'action-start', { id: 'a-7', parent: 'd-4', title: 'Edit maintenance.timer', detail: { tool: 'edit', files: ['deploy/systemd/axf-maintenance.timer'] } }),
  ev(109, 'action-end', { id: 'a-7', status: 'passed', detail: { summary: 'The clean-up now starts at 01:30.', links: [{ label: 'Pull request 963: clean up before the nightly deploy', url: 'https://github.com/example/axf/pull/963' }] } }),
  cost(109, 'a-7', tok(2600, 900, 71000), 0.0888),
  ev(111, 'decision', { id: 'd-5', parent: 'plan-1', title: 'Run the deploy again now that there is room' }),
  ev(111, 'say', { text: 'Running the deploy again now that the server has room.', node: 'd-5' }),
  ev(112, 'action-start', { id: 'a-8', parent: 'd-5', title: 'Run the nightly deploy', detail: { tool: 'bash', commands: ['systemctl start axf-deploy && journalctl -fu axf-deploy'] } }),
  out(112, '$ systemctl start axf-deploy && journalctl -fu axf-deploy\n', 'a-8', 'in'),
  out(114, 'Nov 29 09:13:54 vps deploy[9920]: pulling images…\n', 'a-8'),
  out(131, 'Nov 29 09:14:11 vps deploy[9920]: \u001b[32m✓\u001b[0m console-web pulled (412 MB)\n', 'a-8'),
  cost(131, 'a-8', tok(1900, 420, 74000), 0.0585),
  health(133, 58.3, 10.4, 80.6),
  ev(134, 'timer', { elapsedMs: 134_000, capMs: 45 * 60_000, leftMs: 45 * 60_000 - 134_000, action: 'a-8', actionElapsedMs: 22_000 }),
];
const LIVE = core.replay(SCRIPT).state;
const KILL_WHY = 'It is deploying on top of a release that is being rolled back.';
let endSeq = seq;
const endEv = (sec, kind, fields) => ({ v: 1, run: RUN, seq: ++endSeq, at: new Date(T0 + sec * 1000).toISOString(), kind, ...fields });
const ENDING = [
  endEv(140, 'kill', { phase: 'requested', by: 'brett', why: KILL_WHY }),
  endEv(140, 'say', { text: 'The kill switch was pulled. Stopping the fixer.', tone: 'warn' }),
  endEv(140, 'run', { state: 'stopping' }),
  endEv(140, 'kill', { phase: 'stopping', by: 'brett', why: KILL_WHY }),
  endEv(142, 'kill', { phase: 'done', by: 'brett', why: KILL_WHY }),
  endEv(142, 'say', { text: 'The fixer was stopped.', tone: 'warn' }),
  endEv(142, 'run', { state: 'ended', outcome: 'killed', why: KILL_WHY }),
];
const ENDED = core.replay(ENDING, LIVE).state;
for (const [name, list, from] of [['script', SCRIPT, null], ['ending', ENDING, LIVE]]) {
  let s = from ?? core.emptyState();
  for (const e of list) { const v = core.validateEvent(e, s); if (!v.ok) { console.error(`${name}: event ${e.seq} (${e.kind}) is not valid: ${v.errors.join('; ')}`); process.exit(2); } s = core.reduce(s, e); }
}
const summary = (s) => ({ id: s.run.id, state: s.run.state, outcome: s.run.outcome, title: s.run.title, model: s.run.model, startedAt: s.run.startedAt, endedAt: s.run.endedAt, seq: s.seq, usd: s.cost.usd, tokens: core.tokenCount(s.cost), plans: 2, actions: {}, elapsedMs: s.timer.elapsedMs });
const OLD = { id: 'run-20261128-0200', state: 'ended', outcome: 'failed', title: 'Get the nightly deploy green', model: 'claude-opus-4', startedAt: '2026-11-28T02:00:00.000Z', endedAt: '2026-11-28T02:31:00.000Z', seq: 412, usd: 3.42, tokens: 1_840_000, plans: 1, actions: {}, elapsedMs: 31 * 60_000 };

/** What the page's fetch answers for /api/plugins/fixer-watch/*, per scene. Runs in the page. */
function installFixerApi({ scene, live, ended, ending, runs }) {
  const real = window.fetch.bind(window);
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const enc = new TextEncoder();
  const frame = (e) => enc.encode(`id: ${e.seq}\nevent: ${e.kind}\ndata: ${JSON.stringify(e)}\n\n`);
  const snap = (state) => ({ v: 1, run: state.run.id, seq: state.seq, at: state.timer.at, kind: 'snapshot', state });
  let killed = scene === 'ended';
  const streams = new Set();
  window.__fixerKills = [];
  window.fetch = (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    const at = url.pathname.indexOf('/api/plugins/fixer-watch/');
    if (at < 0) return real(input, init);
    const path = url.pathname.slice(at + '/api/plugins/fixer-watch/'.length);
    if (path === 'runs') return Promise.resolve(json(scene === 'empty' ? { current: '', runs: [] } : { current: live.run.id, runs: killed ? [{ ...runs[0], state: 'ended', outcome: 'killed' }, runs[1]] : runs }));
    if (path === 'health/interval') return Promise.resolve(json({ ok: true, intervalS: 5 }));
    if (path === 'kill') {
      window.__fixerKills.push(JSON.parse(init.body || '{}'));
      killed = true;
      for (const push of streams) push();
      return Promise.resolve(json({ ok: true, phase: 'done', run: live.run.id, message: 'The fixer was stopped.' }));
    }
    if (path.endsWith('/stream')) {
      if (scene === 'empty') return Promise.resolve(json({ detail: 'no fixer run yet' }, 404));
      const body = new ReadableStream({
        start(c) {
          if (killed) { c.enqueue(frame(snap(ended))); c.close(); return; }
          c.enqueue(frame(snap(live)));
          // a live run: the stream stays open; a timer every second keeps the clocks honest
          let n = live.seq;
          const base = Date.parse(live.timer.at);
          const began = performance.now();
          const tick = setInterval(() => {
            // the emitter's own clock: real time since the stream opened, however late this tick fires
            const ms = Math.round(performance.now() - began);
            n += 1;
            c.enqueue(frame({ v: 1, run: live.run.id, seq: n, at: new Date(base + ms).toISOString(), kind: 'timer', elapsedMs: live.timer.elapsedMs + ms, capMs: live.timer.capMs, leftMs: live.timer.capMs - live.timer.elapsedMs - ms, action: live.timer.action, actionElapsedMs: live.timer.actionElapsedMs + ms }));
          }, 1000);
          const push = () => {
            clearInterval(tick);
            streams.delete(push);
            // the receipt of the kill: a snapshot of the ended run (the scripted ending, folded), then the stream closes
            try { c.enqueue(frame({ ...snap(ended), seq: Math.max(ended.seq, n + ending.length), state: { ...ended, seq: Math.max(ended.seq, n + ending.length) } })); c.close(); } catch { /* the reader left */ }
          };
          streams.add(push);
          init.signal?.addEventListener('abort', () => { clearInterval(tick); streams.delete(push); try { c.close(); } catch { /* closed */ } });
        },
      });
      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    }
    if (path.endsWith('/state')) return Promise.resolve(json(killed ? ended : live));
    if (path.includes('/events')) return Promise.resolve(json({ run: live.run.id, items: [], next: 0, last: live.seq, more: false }));
    return Promise.resolve(json({ detail: 'not in the shots fixture' }, 404));
  };
}

const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };
const VIEW = '[data-axf-target="view:fixer-watch"]';
const SCENES = (process.env.FW_SHOTS_ONLY || 'tree,terminal,plain,kill,ended,empty').split(',');
const LAYOUTS = ['strips', 'rail', 'split'];
const problems = [];
const say = (m) => process.stderr.write(`${m}\n`);

const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: APP, detached: true, stdio: process.env.FW_SHOTS_DEBUG ? 'inherit' : 'ignore' });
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
  for (const [scene, layout] of SCENES.flatMap((sc) => (sc === 'tree' ? LAYOUTS : ['strips']).map((l) => [sc, l]))) {
    for (const [device, viewport, mobile] of [['desktop', { width: 1440, height: 1000 }, false], ['phone', { width: 412, height: 915 }, true]]) {
      const tag = layout === 'strips' ? '' : `-${layout}`;
      const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('**/api/**', (r) => {
        const u = new URL(r.request().url());
        if (u.pathname === '/api/me') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ME) });
        if (r.request().method() === 'GET' && u.pathname === '/api/events') return r.abort();
        return r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'offline (shots)' }) });
      });
      // the layout being shown: the page's own setting, seeded in the console's saved settings before it starts
      if (layout !== 'strips') await page.addInitScript((pick) => { const k = 'axf:axf-console:settings'; const v = JSON.parse(localStorage.getItem(k) || '{}'); v['fixer-watch.layout'] = pick; localStorage.setItem(k, JSON.stringify(v)); }, layout);
      await page.addInitScript(installFixerApi, { scene, live: LIVE, ended: ENDED, ending: ENDING, runs: [summary(LIVE), OLD] });
      await page.goto(`http://127.0.0.1:${PORT}/`);
      await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: 90_000 });
      const run = (cmd) => page.evaluate((c) => window.axfConsoleControl(c), cmd);
      let known = false;
      for (let i = 0; i < 150 && !known; i++) { known = !!(await run({ verb: 'state', address: 'plugin:ai.amberx.axf.console.fixer-watch' })).ok; if (!known) await sleep(1000); }
      if (!known) problems.push(`${scene}${tag} ${device}: the plugin never registered`);
      // the deep link: console_show / console_open land on the page by its address
      let opened;
      for (let i = 0; i < 20; i++) { opened = await run({ verb: 'open', address: 'view:fixer-watch' }); if (opened.ok) break; await sleep(1500); }
      if (!opened?.ok) problems.push(`${scene}${tag} ${device}: view:fixer-watch did not open (${JSON.stringify(opened).slice(0, 200)})`);
      await page.waitForSelector(VIEW, { timeout: 60_000 }).catch((e) => problems.push(`${scene}${tag} ${device}: ${e.message.split('\n')[0]}`));
      const view = page.locator(VIEW);
      const tab = async (name) => { await view.getByRole('tab', { name }).first().click({ timeout: 15_000 }).catch((e) => problems.push(`${scene}${tag} ${device}: tab ${name}: ${e.message.split('\n')[0]}`)); };
      const expect = async (what, fn) => { let ok = false; try { ok = await fn(); } catch (e) { say(`${scene}${tag} ${device}: ${what}: ${e.message.split('\n')[0]}`); } if (!ok) problems.push(`${scene}${tag} ${device}: ${what}`); };

      if (scene === 'empty') {
        await sleep(1500);
        await expect('says it is waiting for a run', async () => (await view.innerText()).includes('The fixer has not run yet'));
      } else {
        await view.locator('[role="treeitem"]').first().waitFor({ timeout: 30_000 }).catch(() => {});
        if (scene === 'tree' || scene === 'kill' || scene === 'ended') {
          await expect('the tree shows every row, nested', async () => (await view.locator('[role="treeitem"]').count()) === LIVE.nodes.length);
          await expect('an action sits two levels under its plan', async () => (await view.locator('[data-row="a-1"]').getAttribute('aria-level')) === '3');
          await expect('a retry nests under the failure that caused it', async () => (await view.locator('[data-row="a-5"]').getAttribute('aria-level')) === '7');
        }
        if (scene === 'tree') {
          await expect('the page is in the layout asked for', async () => (await view.getAttribute('data-layout')) === layout);
          if (layout === 'split' && !mobile) await expect('the tree stays in view beside the terminal', async () => (await view.locator('[role="tree"]').count()) === 1 && (await view.locator('[data-axf-target="pane:fixer-watch.terminal"]').count()) === 1);
          await expect('all four badges show', async () => { const t = await view.locator('[role="tree"]').innerText(); return ['Running', 'Passed', 'Failed', 'Skipped'].every((w) => t.includes(w)); });
          await expect('a plan row shows the cost of everything under it', async () => (await view.locator('[data-row="plan-1"] .axp-fixer-watch__cost').first().innerText()) === '$0.33');
          const clock = view.locator('[data-axf-target="stat:fixer-watch.runtime"] dd').first();
          const before = await clock.innerText();
          await expect('the clock counts without a refresh', async () => { for (let i = 0; i < 20; i++) { if ((await clock.innerText()) !== before) return true; await sleep(500); } return false; });
          await expect('the page says it is live', async () => (await view.locator('[data-axf-target="status:fixer-watch.run"]').getAttribute('data-feed')) === 'live');
          // collapse a branch, expand all, then open one row's details with a single click
          await run({ verb: 'run', address: 'action:fixer-watch.collapse', args: ['plan-2'] }).catch(() => {});
          await view.locator('[data-row="plan-2"] .axp-fixer-watch__twisty').click();
          await expect('a collapsed branch hides its rows', async () => (await view.locator('[data-row="a-7"]').count()) === 0);
          await view.locator('[data-row="a-3"] .axp-fixer-watch__row').click();
          await expect('a single click opens the details inline', async () => (await view.locator('[data-axf-target="details:fixer-watch.a-3"]').innerText()).includes('a prune operation is already running'));
          if (!mobile && layout === 'strips') {
            await view.locator('[data-row="d-3"] .axp-fixer-watch__row').click({ button: 'right' });
            await expect('right-click opens the row menu', async () => (await page.getByText('Expand everything under it').count()) > 0);
            await sleep(600);
            const file = join(OUT, `fixer-watch-tree-menu-${device}.png`);
            await page.screenshot({ path: file, timeout: 120_000 });
            shots.push(file);
            await page.keyboard.press('Escape');
            await sleep(300);
          }
        }
        if (scene === 'terminal') {
          await tab('Terminal');
          await expect('the terminal shows the raw output, colour escapes taken out', async () => { const t = await view.locator('[role="log"]').innerText(); return t.includes('no space left on device') && t.includes('✓ console-web pulled') && !t.includes('[32m'); });
        }
        if (scene === 'plain') {
          await tab('Plain English');
          await expect('plain English has no commands or paths', async () => { const t = await view.locator('[role="log"]').innerText(); return t.includes('ran out of disk space') && !/docker|journalctl|\/var\//.test(t); });
        }
        if (scene === 'kill') {
          await view.getByRole('button', { name: 'Kill switch' }).click();
          await expect('nothing is stopped before a reason is given', async () => (await view.getByRole('button', { name: 'Stop the fixer' }).isDisabled()) && (await page.evaluate(() => window.__fixerKills.length)) === 0);
          await view.getByLabel('Why are you stopping it?').fill(KILL_WHY);
          await sleep(300);
        }
        if (scene === 'ended') {
          await view.locator('[data-row="a-8"]').waitFor({ timeout: 15_000 }).catch(() => {});
          await expect('nothing is left running', async () => !(await view.locator('[role="tree"]').innerText()).includes('Running'));
          await expect('the header says how it ended', async () => (await view.innerText()).includes('Stopped with the kill switch'));
        }
      }
      await sleep(700);
      const file = join(OUT, `fixer-watch-${scene}${tag}-${device}.png`);
      await page.screenshot({ path: file, fullPage: !mobile, timeout: 120_000 });
      shots.push(file);
      if (scene === 'kill') {
        // the kill itself: the POST carries confirm and the reason, and the page waits for the stream's receipt
        await view.getByRole('button', { name: 'Stop the fixer' }).click();
        await expect('the kill carries confirm and the reason', async () => { const k = await page.evaluate(() => window.__fixerKills); return k.length === 1 && k[0].confirm === true && k[0].reason === KILL_WHY; });
        await expect('the page shows the run ended once the stream says so', async () => { await view.getByText('Stopped with the kill switch').first().waitFor({ timeout: 10_000 }); return true; });
      }
      if (errors.length) problems.push(`${scene}${tag} ${device}: page errors: ${errors.slice(0, 3).join(' | ')}`);
      await ctx.close();
    }
  }
  // the choice set beside its pictures: review.mjs submit --name "…" --choices <out-dir>/choices.json
  copyFileSync(join(HERE, '../choices.json'), join(OUT, 'choices.json'));
  console.log(shots.join('\n'));
  await browser.close(); browser = null;
  stopServer();
  if (problems.length) { console.error(`\n${problems.length} problem(s):\n  ${problems.join('\n  ')}`); process.exit(1); }
  process.exit(0);
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { await browser?.close(); }
