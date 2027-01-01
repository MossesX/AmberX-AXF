/**
 * The Pipeline plugin, end to end on the Dev Console's own host parts (the folder reader, the plugin source, the app
 * registry) with the real Build Studio beside it and the store on axHub in memory.
 *
 *   npx -y tsx apps/devconsole/plugins/pipeline/pipeline.test.ts              the checks below
 *   npx -y tsx apps/devconsole/plugins/pipeline/pipeline.test.ts serve [port]  a console for the host's tests (test.py):
 *                                                                             the same shell over `POST /api/shell/run`
 *   PLAYWRIGHT_PKG=<…/package.json> npx -y tsx …/pipeline.test.ts shots <dir>  the page in a real browser, in each state,
 *                                                                             at phone, laptop and very wide size, light and dark
 *
 * Fails when:
 *   - the folder breaks the plugin contract (amberx-plugin@1), or it is not a plugin on its own with its icon and window
 *   - an action is not a registered command with words to say, or cannot be done by voice
 *   - it is on before anyone switched it on, switches on while Build Studio's driver is off here (two pipelines), or
 *     switches without being asked twice
 *   - a pass from the host is not what its page and "how is the pipeline" show, or a host that went quiet is not said
 *   - an alert is kept twice, loses when it began, or is not closed and cleared
 *   - giving up on a build does not go through Build Studio's report with the driver's epoch
 *   - the switch from the old pipeline (or the way back) changes anything here by itself, is not asked twice, loses a step
 *     the VPS said, can be cancelled half way, or can be pressed in the sandbox
 *   - Build Studio missing breaks anything
 *   - its page is not a page@1 document in any state or size, or a press on it is not a registered command
 *   - a sub build is not set in under its build (joined, Sub build chip, fold line), a landed parent reads just Landed,
 *     a moved step is not greyed with a tap to the sub build, or a fold is lost after a reload
 *   - the splitter's pieces are not set in under their plan step (count, tick, "Getting ready", a piece for two steps
 *     counted once), can be edited, or are lost on a stopped or landed build; phone and wide, live updates
 *   - anything is kept outside its own tables and settings on axHub, or one row or command is left after an uninstall
 */
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../../../../framework/core/amberx-plugin-loader';
import { checkPlugins } from '../../../../framework/core/amberx-plugin-contract';
import { createAppRegistry } from '../../../../framework/core/amberx-apps';
import { pageActions, pageProblems } from '../../../../framework/core/engines/page';
import { readPluginFolders } from '../../server/files';
import { pluginSource, standaloneFolders } from '../../server/plugins';
import { alertRow, cleanPass, SILENT_MS } from './index';
import * as PAGE from '../../../../framework/core/engines/page';
import { looks, buildsOf, screenOf, OPEN_COMMAND, PIECES_FOLD_COMMAND, SUBS_FOLD_COMMAND, type BuildsView } from './screen';
// the test only (never the plugin's code): Build Studio's own row data, as its `pipeline.rows` hands it through the shell
import * as BR from '../build-studio/rows';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
const ID = 'pipeline';
const OWNER = `plugins/${ID}`;

/** A console in memory: the shell, the Dev Console app with its plugins (Build Studio among them), and this plugin on its own. */
async function consoleOf(o: { studio?: boolean } = {}) {
  const fs: any = await import('node:fs');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const pluginsDir = path.resolve(here, '..');
  const appManifest = JSON.parse(fs.readFileSync(path.resolve(here, '../../app.manifest.json'), 'utf8'));
  const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../framework/core/data-store.${'mjs'}`);
  const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const asked = new Set<string>();
  const store = (owner: string): PluginStore => { asked.add(owner); return ownerStore(data, owner); };
  const folders = readPluginFolders(pluginsDir);
  const shell = createAmberxShell({ store });
  const loader = createPluginLoader({ shell, source: pluginSource(folders), store });
  const apps = createAppRegistry({ shell, catalog: o.studio === false ? [] : [appManifest], loader, store });
  await apps.restore();
  const loaded = await loader.load(ID);
  const run = (command: string, args: Record<string, unknown> = {}) => shell.run(command, args) as Promise<any>;
  const keysOf = async (owner: string): Promise<string[]> => (await ownerStore(data, owner).list()).items.map((i: { path: string }) => i.path);
  /** Hand the driver to this Build Studio, as the hand-over does: one reading that says the old pipeline is off, then the switch. */
  const handOver = async () => {
    const state = { ok: true, rev: 1, items: [], queue: [], control: { paused: false }, pipeline: { id: 'none', label: 'No pipeline', built: false, state: 'off', note: '' }, apps: [] };
    const read = await run('build-studio.driver.sync', { state, by: 'test' });
    const took = await run('build-studio.driver.take', { confirm: true, by: 'test' });
    return { read, took };
  };
  return { shell, loader, apps, run, keysOf, asked, folders, loaded, handOver, here, fs, path, manifest: JSON.parse(fs.readFileSync(path.join(here, 'plugin.json'), 'utf8')) };
}

/** `serve`: the console over HTTP for the host's tests. Loopback only; nothing is signed, nothing is kept. */
async function serve(port: number) {
  const http: any = await import('node:http');
  const c = await consoleOf();
  const old = { on: false };   // the old pipeline's switch, stood in for (drive.py asks GET /api/plugins/pipeline-v1/status)
  const server = http.createServer((req: any, res: any) => {
    let body = '';
    req.on('data', (d: any) => { body += d; });
    req.on('end', async () => {
      const send = (status: number, data: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
      try {
        const args = body.trim() ? JSON.parse(body) : {};
        if (req.method === 'POST' && req.url === '/api/shell/run') { const r = await c.run(String(args.command), args.args ?? {}); return send(r.ok ? 200 : r.code === 'not_available' ? 404 : r.code === 'invalid' ? 400 : 500, r); }
        if (req.method === 'POST' && req.url === '/test/hand-over') return send(200, await c.handOver());
        if (req.method === 'POST' && req.url === '/test/old-pipeline') { old.on = args.on === true; return send(200, { on: old.on }); }
        if (req.method === 'GET' && req.url === '/api/plugins/pipeline-v1/status') return old.on ? send(200, { ok: true, id: 'pipeline-v1' }) : send(404, { detail: 'off' });
        if (req.method === 'GET' && req.url === '/test/keys') return send(200, { keys: await c.keysOf(OWNER) });
        if (req.method === 'POST' && req.url === '/test/stop') { send(200, { ok: true }); server.close(); setTimeout(() => proc.exit(0), 50); return; }
        return send(404, { ok: false, code: 'not_available', message: 'no such path' });
      } catch (e) { send(500, { ok: false, code: 'failed', message: e instanceof Error ? e.message : String(e) }); }
    });
  });
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', () => done()));
  console.log(`pipeline test console: http://127.0.0.1:${server.address().port}`);
}

/**
 * `shots <dir>`: the page as a browser draws it, for a look with one's own eyes (never run by CI). The Dev Console's
 * real host in memory (its page, its script, the framework's stylesheet and look), every request signed the way the
 * wall signs it, and the pipeline put into each state through its commands. Needs a Playwright package
 * (PLAYWRIGHT_PKG = the path of its package.json); without one it says so and ends.
 */
async function shots(dir: string) {
  const http: any = await import('node:http');
  const mod: any = await import('node:module');
  const c = await consoleOf();
  const { createHost, wallSign, HOST_DOMAIN, HOST_ENV, hostCommands } = await import('../../server/host');
  const { loadHostFiles } = await import('../../server/files');
  const { createAppSettings } = await import('../../../../framework/core/amberx-settings');
  const { createSettingsPages } = await import('../../../../framework/core/settings-page');
  const files = loadHostFiles();
  const SECRET = 'shots-wall-secret-0123456789abcdef0123456789';
  const env = (n: string) => ({ [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'shots' } as Record<string, string>)[n];
  c.shell.extend(hostCommands(env));
  const defaults = createAppSettings({ shell: c.shell, assets: files.assets, info: (id: string) => c.apps.apps().find((a: any) => a.id === id) ?? null });
  const settings = createSettingsPages({ shell: c.shell, settings: defaults, owners: () => [
    ...c.apps.apps().map((a: any) => ({ id: a.id, label: a.name, kind: 'app', manifest: a })),
    ...c.loader.plugins().map((p: any) => ({ id: p.id, label: p.label, kind: 'plugin', ...(p.app ? { app: p.app } : {}), manifest: c.folders.find((f) => f.folder === p.folder)?.manifest ?? {} })),
  ] as any });
  const host = createHost({ shell: c.shell, apps: c.apps, settings: settings as any, env, page: files.page, assets: files.assets });
  const server = http.createServer((req: any, res: any) => {
    let body = '';
    req.on('data', (d: any) => { body += d; });
    req.on('end', async () => {
      const ts = Math.floor(Date.now() / 1000);
      const headers = { host: HOST_DOMAIN, 'x-auth-via': 'session', 'x-auth-user': 'brett', 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, 'brett', 'admin', '*', HOST_DOMAIN, ts), 'content-type': req.headers['content-type'] };
      const r = await host.handle({ method: req.method, url: req.url, headers, body } as any);
      const { 'content-security-policy': _csp, ...rest } = r.headers as Record<string, string>;
      res.writeHead(r.status, rest); res.end(r.body);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  const base = `http://127.0.0.1:${server.address().port}`;
  let playwright: any;
  try { playwright = mod.createRequire(proc.env.PLAYWRIGHT_PKG || `${proc.cwd()}/package.json`)('playwright'); } catch { console.log('no Playwright here (PLAYWRIGHT_PKG): no shots'); server.close(); return; }
  c.fs.mkdirSync(dir, { recursive: true });
  const browser = await playwright.chromium.launch();
  const at = new Date().toISOString();
  const states: Record<string, () => Promise<void>> = {
    'off-driver-off': async () => undefined,
    // the switch from the old pipeline: asked and waiting for a landing build, half way, failed and put back, done
    'switch-waiting': async () => {
      const a = await c.run('pipeline.switchover', { confirm: true, by: 'Brett' });
      await c.run('pipeline.switchover.step', { id: a.run.id, state: 'waiting', note: "'Skins cover every asset type' is landing on main; the switch starts when it has landed" });
    },
    'switch-running': async () => {
      const id = (await c.run('pipeline.switchover.status')).run.id;
      await c.run('pipeline.switchover.step', { id, state: 'running', step: { id: 'wait', state: 'done', note: 'nothing is landing' } });
      await c.run('pipeline.switchover.step', { id, step: { id: 'old-off', state: 'done', note: 'off, and it answers as off' } });
      await c.run('pipeline.switchover.step', { id, step: { id: 'copy', state: 'done', note: 'backed up to /root/hub/data/amberx-axf/backups/build-studio-copy-live-20261226T071500Z' } });
      await c.run('pipeline.switchover.step', { id, step: { id: 'check', state: 'running' } });
    },
    'switch-failed': async () => {
      const id = (await c.run('pipeline.switchover.status')).run.id;
      await c.run('pipeline.switchover.step', { id, step: { id: 'check', state: 'failed', note: 'the copy is not the same as the old store (the differences are in /var/log/devconsole-switch.log)' } });
      await c.run('pipeline.switchover.step', { id, step: { id: 'put-back', label: 'Put the old pipeline back in charge', state: 'done', note: 'the old pipeline switched on' } });
      await c.run('pipeline.switchover.step', { id, state: 'failed', result: 'put-back', note: 'The check failed: the copy is not the same as the old store (the differences are in /var/log/devconsole-switch.log). Put back: the old pipeline switched on.' });
    },
    'switch-done': async () => {
      const a = await c.run('pipeline.switchover', { confirm: true, by: 'Brett' });
      const notes: Record<string, string> = { wait: 'nothing is landing', 'old-off': 'off, and it answers as off', copy: 'backed up to /root/hub/data/amberx-axf/backups/build-studio-copy-live-20261226T071500Z', check: 'nothing lost, nothing twice', driver: '1 build in progress carries on, 0 queued', 'new-on': 'on; its first pass comes within two minutes' };
      for (const [sid, note] of Object.entries(notes)) await c.run('pipeline.switchover.step', { id: a.run.id, state: 'running', step: { id: sid, state: 'done', note } });
      await c.handOver();
      await c.run('pipeline.on', { confirm: true, by: 'switch' });
      await c.run('pipeline.switchover.step', { id: a.run.id, state: 'done', result: 'switched', note: '1 build in progress carries on, 0 queued. To undo it, say "switch back to the old pipeline".' });
    },
    'off-ready-to-switch': async () => { await c.handOver(); },
    'starting': async () => { await c.run('pipeline.on', { confirm: true, by: 'Brett' }); },
    'ready': async () => { await c.run('pipeline.pass', { lane: 'live', at, host: 'srv1837178', state: 'ready', note: 'idle', did: [], rules: { version: '27-7208ebe0', source: 'store', count: 27 }, stepSlots: { total: 6, used: 0, free: 6 } }); },
    'needs-a-look': async () => {
      await c.run('pipeline.pass', {
        lane: 'live', at, host: 'srv1837178', state: 'stuck', note: '1 stuck, holding the line; 1 waiting for Brett in the sandbox', epoch: 3,
        did: ['Skins cover every asset type: step s-4c1f20aa done (exit 0)', 'Skins cover every asset type: open-pr opened (PR 1264 opened (3 commits on claude/pv1-p-71aa02c4); CI dispatched)', 'Pipeline runs builds from the new console: run-step started (s-9e126849)'],
        stuck: [{ id: 'p-c13103b7', title: 'Rules plugin: every framework rule in one place, with real checks, and a settings page every app and plugin gets', why: 'land: Brett denied PR 1259 in the sandbox: the history button is too small on a phone', doing: 'Brett denied it in the sandbox, so it does not merge. Nothing is rebuilt by itself: re-plan it in Build Studio with his note, or give up on it', reason: 'sandbox-denied' }],
        fixing: [{ id: 'p-4143c48d', title: 'Pipeline runs builds from the new console', why: 'step The pipeline runs builds from the new console: the run ended with exit 1 (crash)', doing: 'try 2 of 3 is running on Fable in a fresh session, with the failure and the last log', reason: 'step-s-9e126849' }],
        signin: [{ id: 'p-203284ea', title: 'New console database walls', account: 'w2', state: 'wait', kind: 'usage', why: 'step Walls: w2 is out until 14:00 (hit its weekly limit)', doing: 'the build waits for the account\'s limit to reset or another account to be free for its model' }],
        parked: [{ id: 'p-71aa02c4', title: 'Skins cover every asset type', why: 'PR 1264 waits for Brett\'s answer in the sandbox (commit 9869e10d)', gate: 'pending' }],
        rules: { version: '27-7208ebe0', source: 'store', count: 27 }, stepSlots: { total: 6, used: 2, free: 4 },
      });
      await c.run('pipeline.pass', { lane: 'test', at, state: 'working', note: '1 of 1 running', did: ['Drill: step s-f5d9b542 done (exit 0)'] });
      await c.run('pipeline.alert', { key: 'pipeline:stuck:p-c13103b7:sandbox-denied', severity: 'error', title: 'Pipeline stuck: Rules plugin: every framework rule in one place', body: 'land: Brett denied PR 1259 in the sandbox: the history button is too small on a phone\nStuck for 17 min.' });
      await c.run('pipeline.alert', { key: 'pipeline:limit:w2', severity: 'warning', title: 'Claude account w2 is at its usage limit', body: 'New console database walls: it comes back by itself when the limit resets.' });
      await c.run('pipeline.alert', { key: 'pipeline:landed:p-9a3c1c05', severity: 'success', title: 'Landed on main: Settings pages', body: 'PR 1259 merged into main (5a182fc9)' });
    },
    // the proof build: on its way (waiting for his approval in the sandbox), then failed
    'proof-building': async () => {
      await c.run('pipeline.pass', { lane: 'live', at, host: 'srv1837178', state: 'working', note: '1 of 1 running; 1 waiting for Brett in the sandbox', did: [], rules: { version: '27-7208ebe0', source: 'store', count: 27 }, stepSlots: { total: 6, used: 0, free: 6 } });
      await c.run('pipeline.alerts.clear');
      const a = await c.run('pipeline.proof', { confirm: true, by: 'the switch' });
      const build = { id: 'p-5a7ba684', title: a.run.plan.title, status: 'built', pr: 1302 };
      await c.run('pipeline.proof.step', { id: a.run.id, state: 'building', build, check: { id: 'made', state: 'done', note: 'plan p-5a7ba684, sent to the queue' } });
      for (const [cid, state, note] of [['taken', 'done', 'split into 1 step'], ['built', 'done', '1 step done'], ['pr', 'done', 'pull request 1302'], ['ci', 'done', 'the checks are green'], ['landed', 'running', 'waiting for your approval in the sandbox']]) await c.run('pipeline.proof.step', { id: a.run.id, build, check: { id: cid, state, note } });
    },
    'proof-failed': async () => {
      const id = (await c.run('pipeline.proof.status')).run.id;
      await c.run('pipeline.proof.step', { id, state: 'failed', check: { id: 'landed', state: 'failed', note: 'Brett denied PR 1302 in the sandbox' }, note: 'The build failed: Brett denied PR 1302 in the sandbox: the line has a typo. It is in Build Studio as "Proof build pf-my450lgt: one line in the proof log".' });
    },
  };
  const sizes = [['phone', 412, 915], ['laptop', 1440, 900], ['wide', 2560, 1200]] as const;
  const FULL = ['needs-a-look', 'switch-running', 'proof-building'];   // these also in dark and at the very wide size
  for (const [name, set] of Object.entries(states)) {
    await set();
    for (const [size, width, height] of sizes) {
      for (const scheme of FULL.includes(name) ? ['light', 'dark'] : ['light']) {
        if (!FULL.includes(name) && size === 'wide') continue;
        const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: size === 'phone', isMobile: size === 'phone' });
        const page = await ctx.newPage();
        const errors: string[] = [];
        page.on('pageerror', (e: any) => errors.push(String(e)));
        await page.goto(base, { waitUntil: 'networkidle' });
        await page.evaluate(async () => { await fetch('/api/shell/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command: 'amberx.open', args: { app: 'pipeline' } }) }); });
        await page.reload({ waitUntil: 'networkidle' });
        await page.waitForTimeout(700);
        // the proof is below the switch: bring it up, as a person scrolls to it
        if (name.startsWith('proof-')) { await page.evaluate(() => [...document.querySelectorAll('h1,h2,h3,h4,.fx-section__title,strong,span,div')].find((e) => e.children.length === 0 && (e.textContent ?? '').trim() === 'The proof')?.scrollIntoView({ block: 'start' })); await page.waitForTimeout(300); }
        const file = `${dir}/${name}-${size}-${scheme}.png`;
        await page.screenshot({ path: file, fullPage: size === 'phone' });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        console.log(`${file}${errors.length ? `  PAGE ERRORS: ${errors.join(' | ')}` : ''}${overflow > 0 ? `  SIDEWAYS SCROLL ${overflow}px` : ''}`);
        await ctx.close();
      }
    }
  }
  await browser.close();
  server.close();
}

/*
 * The builds section of the page: Build Studio's row data (rows.ts, build-studio-rows@1) drawn the way Build Studio
 * draws it. The rows go through JSON, as they do through the shell; a "reload" is the same document read again.
 */
type Check = (name: string, ok: unknown, detail?: unknown) => void;
async function buildsChecks(check: Check) {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const plan = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `q${i + 1}`, title: `Plan step ${i + 1}`, text: '', status: 'todo' }));
  const piece = (id: string, covers: string[], extra: Record<string, unknown> = {}) => ({ id, title: `Piece ${id}`, text: '', covers, status: 'todo', minutes: 10, after: [], ...extra });
  const parent = (extra: Record<string, unknown> = {}): any => ({
    id: 'p-1', kind: 'plan', title: 'Desktop windows', status: 'landed',
    steps: [{ id: 'q1', title: 'Windows', text: '', status: 'done' }, { id: 'q2', title: 'Title bar', text: '', status: 'failed', movedTo: 'p-2', movedWhy: 'CI red on the banner test' }, { id: 'q3', title: 'Snap', text: '', status: 'failed', movedTo: 'p-2', movedWhy: 'CI red on the banner test' }],
    moved: ['q2', 'q3'], ...extra,
  });
  const sub = (extra: Record<string, unknown> = {}): any => ({
    id: 'p-2', kind: 'plan', title: 'Desktop windows: title bar', status: 'pending', parentId: 'p-1', subWaiting: true,
    origin: { failedStep: 'q2', why: 'CI red on the banner test', branch: 'claude/pv1-p-1', tries: [{ n: 1, did: 'Drew it', stopped: 'CI red', next: 'Banner frame' }] },
    steps: plan(1), ...extra,
  });
  const other = (extra: Record<string, unknown> = {}): any => ({ id: 'p-9', kind: 'plan', title: 'Another build', status: 'queued', steps: plan(2), ...extra });
  /** Build Studio's answer for these builds, through JSON as the shell carries it. */
  const viewOf = (items: any[], doc: Record<string, unknown> = {}, folds?: Record<string, Record<string, boolean>>): BuildsView => JSON.parse(JSON.stringify({
    there: true, rows: BR.buildRows(items, { doc: { items, ...doc } as any }), steps: Object.fromEntries(items.map((it) => [it.id, BR.stepRows(it, { doc: { items, ...doc } as any, ...(folds ? { folds } : {}) })])),
  }));
  const ctx: any = { engines: { get: () => PAGE } };
  const st: any = { state: 'working', label: 'Working', on: true, sw: { on: true }, studio: { there: true, driverOn: true, epoch: 1, pipeline: {}, active: 1, queued: 0, paused: false, message: '' }, passes: { live: null, test: null }, alerts: [], said: 'The pipeline is working: idle.' };
  const held: any = { run: null };
  const pageOf = (view: BuildsView | undefined, width: number) => screenOf({ width }, ctx, st, { held, sides: { studio: { driverOn: true }, sw: { on: true }, sandbox: false } as any, ...(view ? { builds: view } : {}) });
  const section = (pg: any) => pg.blocks.find((b: any) => b.id === 'builds');
  const grid = (pg: any) => section(pg)?.blocks[0];
  const row = (pg: any, id: string) => grid(pg)?.rows.find((r: any) => r.id === `build-${id}`);
  const stepsOf = (r: any) => r?.detail?.[0];
  const stepRow = (r: any, id: string) => stepsOf(r)?.rows.find((x: any) => x.id === `step-${r.id.slice(6)}-${id}`);
  const ours = new Set([OPEN_COMMAND, SUBS_FOLD_COMMAND, PIECES_FOLD_COMMAND]);

  check('without builds handed in, the page has no builds section (as before)', !section(pageOf(undefined, 1200)));

  for (const [w, width] of [['wide', 1600], ['phone', 390]] as Array<[string, number]>) {
    const narrow = width < 600;
    /* the parent landed, with its sub build waiting, running, failed and landed */
    for (const [name, over, line, shown] of [
      ['waiting', { status: 'pending', subWaiting: true }, '1 sub build, waiting for you', true],
      ['running', { status: 'building', subWaiting: false }, '1 sub build, running', false],
      ['failed', { status: 'failed', subWaiting: false }, '1 sub build, failed', false],
      ['landed', { status: 'landed', subWaiting: false }, '1 sub build, landed', false],
    ] as Array<[string, Record<string, unknown>, string, boolean]>) {
      const pg = pageOf(viewOf([parent(), sub(over), other()]), width);
      const p = row(pg, 'p-1');
      check(`${w}, sub build ${name}: the page is a valid page@1 document with the builds section`, pageProblems(pg).length === 0 && grid(pg).columns.length === (narrow ? 2 : 3), pageProblems(pg));
      check(`${w}, sub build ${name}: the parent's row folds its sub builds and says "${line}"`, p && new RegExp(`^${shown ? '▾' : '▸'} ${line}`).test(p.cells[0].sub) && p.menu.some((m: any) => m.command === SUBS_FOLD_COMMAND && m.args.id === 'p-1' && m.args.open === !shown), p?.cells[0]);
      check(`${w}, sub build ${name}: the parent says "Landed, 2 steps moved to a sub build", never just Landed`, p.cells[p.cells.length - 1].chip.label === 'Landed, 2 steps moved to a sub build' && p.cells[p.cells.length - 1].chip.tone === 'success', p.cells);
      const rows = grid(pg).rows.map((r: any) => r.id);
      check(`${w}, sub build ${name}: the sub build is ${shown ? 'right under its build' : 'folded away'}`, shown ? rows.indexOf('build-p-2') === rows.indexOf('build-p-1') + 1 : !rows.includes('build-p-2'), rows);
      if (shown) {
        const s = row(pg, 'p-2');
        check(`${w}: the sub build is set in, joined by a line, with the Sub build chip, its own status and a press to its build`,
          s.depth === 1 && s.sub && s.joined && s.cells[0].text.startsWith('└─ ') && s.cells[0].chips.some((c: any) => c.label === 'Sub build') && s.cells[s.cells.length - 1].chip.label !== p.cells[p.cells.length - 1].chip.label
          && s.menu.some((m: any) => m.id === 'parent-open' && m.command === OPEN_COMMAND && m.args.id === 'p-1'), s);
      }
      const moved = stepRow(p, 'q2');
      check(`${w}, sub build ${name}: a moved step stays in the list, greyed, "Moved to the sub build" and why; a tap opens the sub build`,
        moved && moved.greyed && moved.movedTo === 'p-2' && moved.cells[0].sub.startsWith('Moved to the sub build · Failed: CI red') && moved.action.command === OPEN_COMMAND && moved.action.args.id === 'p-2'
        && moved.cells[0].chips.some((c: any) => c.label === 'Moved to the sub build') && !stepRow(p, 'q1').greyed, moved);
      check(`${w}, sub build ${name}: every press is one of Build Studio's or the pipeline's commands`, pageActions(pg).every((a) => ours.has(a.command) || a.command.startsWith('pipeline.')), pageActions(pg).map((a) => a.command));
    }

    /* folded and open kept after a reload (Build Studio keeps the folds on axHub) */
    const items = [parent(), sub({ status: 'building', subWaiting: false }), other({ status: 'building', buildSteps: [piece('a', ['q1']), piece('b', ['q2'])] })];
    const kept = { subFold: { open: ['p-1'], shut: [] } };
    const before = pageOf(viewOf(items, kept, { 'p-9': { q1: false } }), width);
    const reloaded = pageOf(viewOf(JSON.parse(JSON.stringify(items)), JSON.parse(JSON.stringify(kept)), JSON.parse(JSON.stringify({ 'p-9': { q1: false } }))), width);
    check(`${w}: a build he opened shows its running sub build, and still does after a reload`, !!row(before, 'p-2') && same(grid(before), grid(reloaded)), grid(before).rows.map((r: any) => r.id));
    const b9 = row(reloaded, 'p-9');
    check(`${w}: a plan step he folded stays folded after a reload; the other stays open while it runs`, b9.open === true && stepRow(b9, 'q1').cells[0].sub.startsWith('▸ 0 of 1 piece done') && !stepsOf(b9).rows.some((r: any) => r.id === 'p-9-piece-q1-a') && stepsOf(b9).rows.some((r: any) => r.id === 'p-9-piece-q2-b'), stepsOf(b9).rows.map((r: any) => r.id));
    const shut = pageOf(viewOf(items, { subFold: { open: [], shut: ['p-1'] } }), width);
    check(`${w}: a build he folded hides its sub build; the fold line still names it`, !row(shut, 'p-2') && row(shut, 'p-1').cells[0].sub.startsWith('▸ 1 sub build, running'));

    /* a piece that covers two plan steps; the splitter's own pieces under "Getting ready" */
    const two = other({ status: 'building', steps: plan(3), buildSteps: [piece('a', ['q2', 'q1'], { status: 'running', model: 'opus', slot: 1 }), piece('b', ['q2'], { status: 'done' }), piece('c', ['q3'], { status: 'done' }), piece('shape', [])] });
    const tp = pageOf(viewOf([two]), width);
    const tr = row(tp, 'p-9');
    const ids = stepsOf(tr).rows.map((r: any) => r.id);
    check(`${w}: "Getting ready" on top, then each plan step with its pieces set in under it`, same(ids, ['step-p-9-getting-ready', 'p-9-piece-getting-ready-shape', 'step-p-9-q1', 'p-9-piece-q1-a', 'step-p-9-q2', 'p-9-piece-q2-b', 'p-9-named-q2-a', 'step-p-9-q3', 'p-9-piece-q3-c']), ids);
    const named = stepsOf(tr).rows.find((r: any) => r.id === 'p-9-named-q2-a');
    check(`${w}: a piece for two plan steps stands under the first and is named under the other, counted once`, named.named && /stands under plan step 1/.test(named.cells[0].sub) && stepRow(tr, 'q2').cells[0].sub.startsWith('▾ ✓ 1 of 1 piece done')
      && stepsOf(tr).count === '3 plan steps, 4 pieces: 2 done, 1 running, 1 to go' && (narrow ? tr.cells[0].sub : tr.cells[1].text).includes('3 plan steps, 4 pieces: 2 done, 1 running, 1 to go'), [named, stepsOf(tr).count]);
    const ticked = stepRow(tr, 'q3');
    check(`${w}: a plan step with all its pieces done is ticked off`, ticked.cells[0].chips.some((c: any) => c.label === 'All pieces done') && !stepRow(tr, 'q1').cells[0].chips, ticked);
    const pieceRows = stepsOf(tr).rows.filter((r: any) => r.kind === 'piece');
    check(`${w}: piece rows are read only: no open, edit, move or drag, only the fold`, pieceRows.length === 5 && pieceRows.every((r: any) => r.readOnly && !r.action && !r.drag && r.menu.length === 1 && r.menu[0].command === PIECES_FOLD_COMMAND), pieceRows);
    const a = stepsOf(tr).rows.find((r: any) => r.id === 'p-9-piece-q1-a');
    check(`${w}: a running piece has its state, slot, model and what else it does`, a.anim === 'running' && a.cells[a.cells.length - 1].chip.label === 'Running' && /slot 1/.test(JSON.stringify(a.cells)) && /Opus/.test(JSON.stringify(a.cells)) && /also does plan step 2/.test(a.cells[0].sub), a);
    check(`${w}: the steps grid is as wide as the page allows`, stepsOf(tr).columns.length === (narrow ? 2 : 3) && stepsOf(tr).rows.every((r: any) => r.cells.length === (narrow ? 2 : 3)));

    /* a build with one step and one piece */
    const one = pageOf(viewOf([other({ status: 'building', steps: plan(1), buildSteps: [piece('only', ['q1'], { status: 'running', model: 'opus', minutes: 25, slot: 2 })] })]), width);
    const o = row(one, 'p-9');
    check(`${w}: one step, one piece: open while it runs, singular words, slot, model and minutes`, o.open && stepsOf(o).count === '1 plan step, 1 piece: 0 done, 1 running, 0 to go' && stepsOf(o).rows.length === 2 && /slot [1-9]/.test(JSON.stringify(stepsOf(o).rows[1])) && /25 min/.test(stepsOf(o).rows[1].cells[0].sub), stepsOf(o));

    /* a stopped and a landed build keep their pieces, with how each one ended */
    const keptPieces = [piece('a', ['q1'], { status: 'done', ended: 'Done' }), piece('b', ['q2'], { status: 'running', ended: 'Stopped while running' }), piece('c', ['q2'])];
    const stopped = pageOf(viewOf([other({ status: 'failed', stop: true, steps: plan(2), keptPieces })], {}, { 'p-9': { q2: true } }), width);
    const so = row(stopped, 'p-9');
    const ended = stepsOf(so).rows.filter((r: any) => r.kind === 'piece').map((r: any) => (r.cells[0].sub.match(/ended: (.*)$/) ?? [])[1]);
    check(`${w}: a stopped build keeps its pieces, folded unless he opened them, each saying how it ended`, !so.open && stepsOf(so).count === '2 plan steps, 3 pieces: 1 done, 1 running, 1 to go' && stepRow(so, 'q1').cells[0].sub.startsWith('▸') && same(ended, ['Stopped while running', 'Never started']), [stepsOf(so).count, ended]);
    const landed = pageOf(viewOf([other({ status: 'landed', steps: plan(2), keptPieces: [piece('a', ['q1'], { status: 'done' }), piece('b', ['q2'], { status: 'done' })] })], {}, { 'p-9': { q1: true } }), width);
    const lo = row(landed, 'p-9');
    check(`${w}: a landed build keeps its pieces, every plan step ticked off, readable with how they ended`, lo.cells[lo.cells.length - 1].chip.label === 'Landed' && stepsOf(lo).count === '2 plan steps, 2 pieces: 2 done, 0 running, 0 to go'
      && stepsOf(lo).rows.filter((r: any) => r.kind === 'plan-step').every((r: any) => r.cells[0].chips?.some((c: any) => c.label === 'All pieces done')) && /ended: Done/.test(JSON.stringify(stepsOf(lo).rows)), stepsOf(lo));
    const splitting = pageOf(viewOf([other({ status: 'splitting', steps: plan(7) })]), width);
    check(`${w}: while a build is being split its row says so`, JSON.stringify(row(splitting, 'p-9').cells).includes('7 plan steps, being split into pieces') && row(splitting, 'p-9').anim === 'splitting');

    /* live updates while a row is open */
    const live = other({ status: 'building', steps: plan(2), buildSteps: [piece('a', ['q1']), piece('b', ['q1'], { after: ['a'] }), piece('c', ['q2'])] });
    const at0 = row(pageOf(viewOf([live]), width), 'p-9');
    live.buildSteps[0].status = 'done'; live.buildSteps[1].status = 'running';
    const at1 = row(pageOf(viewOf([live]), width), 'p-9');
    live.buildSteps[1].status = 'done';
    const at2 = row(pageOf(viewOf([live]), width), 'p-9');
    check(`${w}: live updates while the row is open: the count, the wait and the line follow, the row stays open`,
      at0.open && at1.open && at2.open && /Waits for piece 1/.test(stepsOf(at0).rows.find((r: any) => r.id === 'p-9-piece-q1-b').cells[0].sub)
      && stepRow(at1, 'q1').cells[0].sub.startsWith('▾ 1 of 2 pieces done') && stepsOf(at1).count === '2 plan steps, 3 pieces: 1 done, 1 running, 1 to go'
      && stepRow(at2, 'q1').cells[0].chips.some((c: any) => c.label === 'All pieces done') && !stepRow(at2, 'q2').cells[0].chips, [stepsOf(at1).count, stepRow(at2, 'q1').cells[0]]);
    const folded = row(pageOf(viewOf([live], {}, { 'p-9': { q1: false } }), width), 'p-9');
    check(`${w}: a step he folded stays folded through a live update`, !stepsOf(folded).rows.some((r: any) => r.under === 'q1') && stepsOf(folded).rows.some((r: any) => r.under === 'q2'));

    /* a search hit shows its partner folded */
    const searched: BuildsView = JSON.parse(JSON.stringify({ there: true, rows: BR.buildRows([parent(), sub()], { match: (it) => it.id === 'p-2' }), steps: { 'p-1': BR.stepRows(parent()), 'p-2': BR.stepRows(sub()) } }));
    const sp = pageOf(searched, width);
    check(`${w}: a hit on the sub build shows its build too, drawn folded`, row(sp, 'p-1').folded && row(sp, 'p-1').open === false && !row(sp, 'p-2').folded, grid(sp).rows.map((r: any) => [r.id, r.folded]));
    check(`${w}: no builds: the grid says so`, grid(pageOf({ there: true, rows: [], steps: {} }, width)).empty.title === 'No builds in the pipeline');
  }

  /* what the page asks Build Studio, through the shell */
  const away = await buildsOf({ run: async () => ({ ok: false, code: 'not_available', message: 'No such command: build-studio.pipeline.rows' }) } as any);
  const awayPage = pageOf(away, 1200);
  check('Build Studio not handing its rows: the section says so in words and the page still draws', !away.there && pageProblems(awayPage).length === 0 && section(awayPage).blocks[0].state === 'away' && /cannot be shown here/.test(section(awayPage).blocks[0].title), section(awayPage));
  const asked: string[] = [];
  const given = await buildsOf({ run: async (cmd: string) => { asked.push(cmd); return { ok: true, ...viewOf([parent(), sub()]), steps: { ...viewOf([parent(), sub()]).steps, junk: { rows: 'no' } } }; } } as any);
  check('it asks Build Studio once, through the shell, and keeps only row tables it can read', same(asked, ['build-studio.pipeline.rows']) && given.there && given.rows.length === 2 && Object.keys(given.steps).sort().join() === 'p-1,p-2', [asked, Object.keys(given.steps)]);
}

async function main() {
  let failed = 0;
  let passed = 0;
  const check = (name: string, ok: unknown, detail: unknown = '') => {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}` : ''}`);
  };

  /* ---------------------------------------------------------------- the folder keeps the contract; a plugin on its own */

  const c = await consoleOf();
  const { shell, run, manifest } = c;
  const contract = checkPlugins(c.folders);
  check('every Dev Console plugin folder keeps the contract, this one among them', contract.ok && c.folders.some((f) => f.folder === ID), contract.problems.join('\n     '));
  const mine = c.folders.find((f) => f.folder === ID)!;
  check('its tests and the host\'s Python are not shipped as its code', !Object.keys(mine.files).some((f) => f.endsWith('.test.ts') || f.endsWith('.py')), Object.keys(mine.files).join(', '));
  check('it stands on its own: it names no app, so the Dev Console app\'s list is not touched', manifest.app === undefined && standaloneFolders(c.folders).includes(ID));
  check('the loader loads it', c.loaded.ok, c.loaded.message);
  check('it is its own app with an icon on the desktop', shell.apps().some((a) => a.id === ID && a.kind === 'app' && a.label === 'Pipeline') && (await shell.desktop()).tiles.some((t) => t.id === ID));
  check('it has no nav entry and no menu of its own to add (none was asked for)', manifest.nav === undefined);
  check('it lists its settings, each with a plain name, a default and a level', Array.isArray(manifest.settings) && manifest.settings.length >= 3 && manifest.settings.every((x: any) => x.label && x.default !== undefined && x.level));

  const cmds = shell.commands(ID);
  for (const m of manifest.commands) {
    const reg = cmds.find((x: any) => x.id === `${ID}.${m.id}`) as any;
    check(`${ID}.${m.id} is a registered command with an address and words to say`, !!reg && !!reg.address && reg.phrases.length > 0, reg);
  }
  const others = shell.commands().filter((x: any) => !x.id.startsWith(`${ID}.`)).flatMap((x: any) => x.phrases as string[]);
  const clash = cmds.flatMap((x: any) => x.phrases as string[]).filter((p) => others.includes(p));
  check('none of its phrases is another command\'s', !clash.length, clash.join(', '));

  /* ---------------------------------------------------------------- it stays off until the switch */

  const first = await run('pipeline.switch');
  check('it starts off', first.ok && first.on === false && first.settings.stuckAlertMinutes === 15 && first.settings.testLane === true && first.settings.hangMinutes === 15 && first.settings.throttle === true, first);
  const how0 = await shell.voice('how is the pipeline') as any;
  check('by voice: "how is the pipeline" says it is off and why it cannot start yet', how0.ok && how0.command === 'pipeline.status' && how0.state === 'off' && /driver is off here/.test(how0.said), how0);
  const early = await run('pipeline.on', { confirm: true });
  check('on is refused while Build Studio\'s driver is off here: never two pipelines', !early.ok && early.code === 'invalid' && /two pipelines never run at once/.test(early.message) && (await run('pipeline.switch')).on === false, early);

  const over = await c.handOver();
  check('the driver is handed to this Build Studio (the test\'s hand-over)', over.took.ok && over.took.switched === true, over);
  const heard: any[] = [];
  shell.on('pipeline.switched', (d) => heard.push(d));
  const ask = await shell.voice('switch the pipeline on') as any;
  check('by voice: the first ask only says what would happen', ask.ok && ask.command === 'pipeline.on' && ask.switched === false && ask.confirm === true && (await run('pipeline.switch')).on === false, ask);
  const yes = await shell.voice('switch the pipeline on') as any;
  check('the second ask switches it on, and everyone is told', yes.ok && yes.switched === true && (await run('pipeline.switch')).on === true && heard.length === 1 && heard[0].on === true, [yes, heard]);
  check('on again says it is already on', (await run('pipeline.on')).switched === false);
  const row = await (async () => (await c.keysOf(OWNER)))();
  check('the switch is a row of its own table on axHub', row.includes('tables/state/switch.json'), row);

  /* ---------------------------------------------------------------- what the host posts is what is shown */

  const starting = await run('pipeline.status');
  check('on, with no pass yet: it waits for its first pass', starting.state === 'starting' && /first pass/.test(starting.said), starting);
  const junk = cleanPass({ lane: 'nonsense', did: ['a'.repeat(900), 7, null], stuck: [{ id: 'p-1', title: 'T', why: 'w'.repeat(900), secret: 'x' }, 'no'], throttle: { on: 1 }, epoch: 'x' });
  check('a pass is cleaned: nothing a host sends is kept as it came', junk.lane === 'live' && junk.did.length === 2 && junk.did[0].length === 300 && junk.stuck.length === 1 && junk.stuck[0].why.length === 300 && junk.stuck[0].secret === undefined && junk.throttle.on === false && junk.epoch === undefined, junk);
  const posted = await run('pipeline.pass', {
    lane: 'live', at: new Date().toISOString(), host: 'vps', state: 'stuck', note: '1 stuck, holding the line', epoch: 1, did: ['Grid: step s-1 done (exit 0)'],
    stuck: [{ id: 'p-9', title: 'Port the grid', why: 'land: PR #9 did not land', doing: 'it tries again every pass', reason: 'land' }],
    fixing: [{ id: 'p-8', title: 'Tidy', why: 'step One: exit 1', doing: 'try 2 of 3 is running on Fable', reason: 'step-s-1' }],
    signin: [{ id: 'p-7', title: 'Wait', account: 'w1', state: 'wait', why: 'step Two: w1 needs a sign-in', doing: 'the build waits for the account' }],
    parked: [{ id: 'p-6', title: 'Skins', why: 'PR #6 waits for Brett\'s answer in the sandbox', gate: 'pending' }],
    rules: { version: '27-abc', source: 'store', count: 27 }, stepSlots: { total: 6, used: 2, free: 4 },
  });
  check('the host\'s pass is recorded', posted.ok && posted.recorded === true && (await c.keysOf(OWNER)).includes('tables/passes/live.json'), posted);
  const stuck = await run('pipeline.status');
  check('"how is the pipeline" says what the pass found', stuck.state === 'stuck' && stuck.label === 'Stuck' && /1 stuck/.test(stuck.said) && stuck.passes.live.rules.version === '27-abc', stuck);

  const page = await run('pipeline.screen', { width: 1200 });
  check('its page is a page@1 document', page.ok && page.kind === 'page' && pageProblems(page).length === 0, pageProblems(page));
  const registered = new Set(shell.commands().map((x: any) => x.id));
  const presses = pageActions(page);
  check('every press on the page is a registered command', presses.length >= 4 && presses.every((p) => registered.has(p.command)), presses.filter((p) => !registered.has(p.command)).map((p) => p.command));
  const text = JSON.stringify(page);
  check('the page shows the four kinds of "needs a look", each with a word', ['Stuck', 'Fixing itself', 'Needs a sign-in', 'Needs your answer'].every((w) => text.includes(w)) && text.includes('Port the grid') && text.includes('27 from the Rules plugin'), text.slice(0, 600));
  check('a stuck build can be given up on from its row, asked first', presses.some((p) => p.command === 'pipeline.give-up' && p.args?.id === 'p-9' && !!p.confirm) && !presses.some((p) => p.command === 'pipeline.give-up' && p.args?.id === 'p-6'));
  check('the switch on the page asks first', presses.some((p) => p.command === 'pipeline.off' && !!p.confirm));
  const phone = await run('pipeline.screen', { width: 390 });
  check('a phone gets the same page, drawn narrow, with fewer columns in its lists', pageProblems(phone).length === 0 && phone.narrow === true && phone.blocks.find((b: any) => b.id === 'did').blocks[0].columns.length === 1 && page.blocks.find((b: any) => b.id === 'did').blocks[0].columns.length === 2, pageProblems(phone));
  check('what holds a build and what the pipeline does about it are one cell that wraps, at every size (never a column cut off at the edge)', [page, phone].every((pg: any) => pg.blocks.find((b: any) => b.id === 'looks').blocks[0].columns.length === 2 && /Now: it tries again every pass/.test(JSON.stringify(pg))));
  const long = await run('pipeline.pass', { lane: 'live', state: 'working', note: 'n'.repeat(5000), did: Array.from({ length: 40 }, (_, i) => `line ${i} ${'x'.repeat(600)}`), stuck: Array.from({ length: 40 }, (_, i) => ({ id: `p-${i}`, title: 't'.repeat(900), why: 'w'.repeat(900) })) });
  const longPage = await run('pipeline.screen', { width: 2400 });
  check('very long text and many rows still make a valid page, cut to size', long.ok && pageProblems(longPage).length === 0 && JSON.stringify(longPage).length < 60_000, [pageProblems(longPage), JSON.stringify(longPage).length]);
  check('the rows of "needs a look" come only from a pipeline that is on', looks({ on: false, passes: { live: { stuck: [{ id: 'x' }] }, test: null } } as any).length === 0);

  // a host that went quiet
  const { ownerStore } = await import(/* @vite-ignore */ `../../../../framework/core/data-store.${'mjs'}`);
  void ownerStore;
  await run('pipeline.pass', { lane: 'live', state: 'ready', note: 'idle', did: [] });
  const liveRow = (await run('pipeline.status')).passes.live;
  check('a fresh pass with nothing to do reads ready', (await run('pipeline.status')).state === 'ready' && liveRow.did.length === 0);
  const realNow = Date.now;
  Date.now = () => realNow() + SILENT_MS + 60_000;
  const quiet = await run('pipeline.status');
  const quietPage = await run('pipeline.screen', { width: 1000 });
  Date.now = realNow;
  check('a host that has made no pass for ten minutes is said, on the page too', quiet.state === 'silent' && /made no pass/.test(quiet.said) && JSON.stringify(quietPage).includes('The VPS is not making passes') && pageProblems(quietPage).length === 0, quiet);

  for (const [state, note] of [['blocked', 'the old pipeline (Pipeline v1 in the old console) is still switched on'], ['waiting', 'Build Studio\'s driver is off here'], ['paused', 'paused: main is red']] as const) {
    await run('pipeline.pass', { lane: 'live', state, note, did: [] });
    const st = await run('pipeline.status');
    const pg = await run('pipeline.screen', { width: 800 });
    check(`a pass that says "${state}" is shown as that, on a valid page`, st.state === state && st.said.includes(note.slice(0, 20)) && pageProblems(pg).length === 0, [st.said, pageProblems(pg)]);
  }
  await run('pipeline.pass', { lane: 'test', state: 'ready', note: 'idle', did: ['Drill: step s-1 done (exit 0)'] });
  check('the test lane\'s pass is kept apart from the live one', (await run('pipeline.status')).passes.test.did.length === 1 && (await run('pipeline.status')).passes.live.state === 'paused');

  /* ---------------------------------------------------------------- alerts */

  const tolds: any[] = [];
  shell.on('pipeline.alert', (d) => tolds.push(d));
  const KEY = 'pipeline:stuck:p-9:land';
  const a1 = await run('pipeline.alert', { key: KEY, severity: 'info', title: 'Pipeline stuck: Port the grid', body: 'land: PR #9 did not land' });
  const began = (await run('pipeline.alerts')).alerts[0].firstAt;
  await new Promise((r) => setTimeout(r, 5));
  const a2 = await run('pipeline.alert', { key: KEY, severity: 'error', title: 'Pipeline stuck: Port the grid', body: 'land: PR #9 did not land\nStuck for 15 min.', meta: { otherWay: 'sent by sms.send' } });
  const a3 = await run('pipeline.alert', { key: KEY, severity: 'error', title: 'Pipeline stuck: Port the grid', body: 'land: PR #9 did not land\nStuck for 17 min.' });
  const list = await run('pipeline.alerts', { open: true });
  check('an alert is one row per key: it keeps when it began and what was added to it', a1.new === true && a2.new === false && a3.ok && list.alerts.length === 1 && list.alerts[0].firstAt === began && list.alerts[0].severity === 'error' && list.alerts[0].meta.otherWay === 'sent by sms.send' && /17 min/.test(list.alerts[0].body), list);
  check('it is told when it is new and once more when it turns loud, not on every pass', tolds.length === 2 && tolds[1].severity === 'error', tolds);
  check('an alert with no key or title is refused', (await run('pipeline.alert', { title: 'x' })).code === 'invalid' && (await run('pipeline.alert', { key: 'k' })).code === 'invalid');
  check('a long key gets a row of its own', alertRow('k'.repeat(300)).length <= 64 && alertRow(`${'k'.repeat(299)}a`) !== alertRow(`${'k'.repeat(299)}b`) && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(alertRow(':odd key/∆')));
  const said = await shell.voice('pipeline alerts') as any;
  check('by voice: "pipeline alerts" says what there is', said.ok && said.command === 'pipeline.alerts' && said.open === 1 && /Port the grid/.test(said.said), said);
  const closed = await run('pipeline.alert.resolve', { keys: [KEY, 'not-there'] });
  check('the host closes the alerts that are over', closed.resolved === 1 && (await run('pipeline.alerts', { open: true })).alerts.length === 0 && (await run('pipeline.alerts')).alerts.length === 1, closed);
  const again = await run('pipeline.alert', { key: KEY, severity: 'info', title: 'Pipeline stuck: Port the grid', body: 'again' });
  check('the same thing coming back is a new alert with a new start', again.new === true && (await run('pipeline.alerts', { open: true })).alerts[0].firstAt > began);
  for (let i = 0; i < 60; i++) await run('pipeline.alert', { key: `pipeline:landed:p-${i}`, severity: 'success', title: `Landed on main: ${i}`, body: '' });
  const cleared = await shell.voice('clear the pipeline alerts') as any;
  check('by voice: "clear the pipeline alerts" clears them, and only the newest 50 closed ones are kept', cleared.ok && cleared.cleared === 61 && (await run('pipeline.alerts', { open: true })).alerts.length === 0 && (await run('pipeline.alerts')).alerts.length === 50, [cleared, (await run('pipeline.alerts')).alerts.length]);
  // advice marked for the phone (a build that could use more slots): told once with its own words, though it is not loud
  const SLOTS = 'pipeline:more-slots:p-9';
  const before = tolds.length;
  await run('pipeline.alert', { key: SLOTS, severity: 'warning', title: 'Could use more slots: Port the grid', body: 'COULD USE MORE SLOTS: 3 steps and never two side by side, with 6 step slots.', phone: true });
  await run('pipeline.alert', { key: SLOTS, severity: 'warning', title: 'Could use more slots: Port the grid', body: 'COULD USE MORE SLOTS: 3 steps and never two side by side, with 6 step slots.', phone: true });
  const IDLE = 'pipeline:idle-slots:p-9';
  await run('pipeline.alert', { key: IDLE, severity: 'info', title: 'Step slots stay empty: Port the grid', body: 'step 3 could start' });
  await run('pipeline.alert', { key: IDLE, severity: 'warning', title: 'Step slots stay empty: Port the grid', body: 'step 3 could start\nFree for 10 min.', phone: true });
  await run('pipeline.alert', { key: IDLE, severity: 'warning', title: 'Step slots stay empty: Port the grid', body: 'step 3 could start\nFree for 12 min.' });
  const marked = tolds.slice(before);
  const rows = (await run('pipeline.alerts', { open: true })).alerts.filter((a: any) => a.key === SLOTS || a.key === IDLE);
  check('an alert marked for the phone is told once with its words, new or when the mark is added, and the row keeps the mark',
    marked.length === 3 && marked[0].phone === true && /never two side by side/.test(marked[0].body) && marked[0].severity === 'warning' && marked[1].phone === undefined && marked[1].key === IDLE
    && marked[2].phone === true && /Free for 10 min/.test(marked[2].body) && rows.length === 2 && rows.every((a: any) => a.phone === true), [marked, rows]);
  await run('pipeline.alerts.clear');

  /* ---------------------------------------------------------------- give up goes through Build Studio's report, with the epoch */

  const plan = await run('build-studio.plan.add', { title: 'Give me up', steps: ['one'], by: 'test' });
  const planId = plan.plan?.id ?? plan.id;
  check('a plan is made in Build Studio', plan.ok && !!planId, plan);
  const queued = await run('build-studio.queue', { id: planId, by: 'test' });
  await run('build-studio.pipeline.hello', { adapter: 'pipeline', label: 'Pipeline', state: 'working' });
  const epoch = (await run('build-studio.pipeline.status')).driver.epoch;
  const started = await run('build-studio.pipeline.report', { report: { id: planId, status: 'building', note: 'started', epoch }, by: 'pipeline' });
  check('the build is in the pipeline', queued.ok && started.ok && started.build.status === 'building', [queued, started]);
  const gaveAsk = await shell.voice('give up on give me up') as any;
  check('by voice: "give up on …" asks first', gaveAsk.ok && gaveAsk.command === 'pipeline.give-up' && gaveAsk.confirm === true && gaveAsk.gaveUp === null, gaveAsk);
  const gave = await run('pipeline.give-up', { id: planId, why: 'not worth it', by: 'Brett' });
  const after = await run('build-studio.plan', { id: planId });
  check('the second ask reports it failed through Build Studio, in his name', gave.ok && gave.gaveUp === planId && JSON.stringify(after).includes('"failed"') && JSON.stringify(after).includes('given up: not worth it') && JSON.stringify(after).includes('pipeline (Brett)'), [gave, JSON.stringify(after).slice(0, 400)]);
  check('giving up on a build that is not in the pipeline is refused, and says what is', (await run('pipeline.give-up', { id: 'nothing like it', confirm: true })).code === 'invalid');

  /* ---------------------------------------------------------------- off */

  const offAsk = await run('pipeline.off');
  const offYes = await shell.voice('switch the pipeline off') as any;
  check('off asks first, then switches it off', offAsk.confirm === true && offAsk.switched === false && offYes.ok && offYes.switched === true && (await run('pipeline.switch')).on === false && heard.length === 2 && heard[1].on === false, [offAsk, offYes]);
  const offPage = await run('pipeline.screen', { width: 1000 });
  check('off: the page says so and offers the switch', pageProblems(offPage).length === 0 && pageActions(offPage).some((p) => p.command === 'pipeline.on' && !p.disabled) && (await run('pipeline.status')).state === 'off');
  const helped = await shell.voice('pipeline help') as any;
  check('by voice: "pipeline help" says what it is', helped.ok && helped.command === 'pipeline.help' && /only one pipeline ever runs/.test(helped.said));
  const setting = await run('pipeline.settings.set', { key: 'hangMinutes', value: 30 });
  check('a setting changed on its settings page is what the host reads', setting.ok && (await run('pipeline.switch')).settings.hangMinutes === 30, setting);

  /* ---------------------------------------------------------------- the switch from the old pipeline, and back: asked here, carried out by the VPS */

  const told: any[] = [];
  shell.on('pipeline.switchover', (d) => told.push(d));
  const phoneLoaded = await c.loader.load('phone-connect'); // the plugin that tells the phone, beside it as on the real console
  const halfWay = await run('pipeline.switchover', { confirm: true });
  check('with the driver already here and only the pipeline off, the switch says to switch the pipeline on', halfWay.code === 'invalid' && /switch the pipeline on/.test(halfWay.message), halfWay);
  const backAsk = await run('pipeline.switchback');
  check('the way back asks first, and keeps nothing', backAsk.ok && backAsk.confirm === true && backAsk.asked === false && /carries every plan and build made or moved here/.test(backAsk.said) && (await run('pipeline.switchover.status')).run === null, backAsk);
  const backYes = await shell.voice('switch back to the old pipeline') as any;
  const kept = await run('pipeline.switchover.status');
  check('by voice: the second ask is kept for the VPS, and nothing is switched here', backYes.ok && backYes.command === 'pipeline.switchback' && backYes.asked === true && kept.run.state === 'asked' && kept.run.want === 'old' && kept.inCharge.driverOn === true
    && (await run('build-studio.driver')).driver.on === true && told.length === 1 && told[0].state === 'asked', [backYes, kept.run]);
  check('the ask is one row of its own table on axHub', (await c.keysOf(OWNER)).includes('tables/switchover/now.json'));
  check('a second ask while one is under way starts nothing new', (await run('pipeline.switchback', { confirm: true })).asked === false && (await run('pipeline.switchover.status')).run.id === kept.run.id);
  const how = await shell.voice('how is the switch') as any;
  check('by voice: "how is the switch" says it is asked and nothing has changed', how.ok && how.command === 'pipeline.switchover.status' && /asked/.test(how.said) && /nothing has changed yet/.test(how.said), how.said);
  const road = kept.run.steps.map((x: any) => `${x.id}:${x.state}`).join(' ');
  check('the road back is shown whole before it starts: wait, off, carry, check, driver, on', road === 'wait:todo new-off:todo carry:todo check:todo driver:todo old-on:todo', road);
  const wrong = await run('pipeline.switchover.step', { id: 'sw-other', state: 'running' });
  check('a step for another switch is refused', wrong.ok === false && wrong.code === 'invalid' && /no switch/.test(wrong.message), wrong);
  const s1 = await run('pipeline.switchover.step', { id: kept.run.id, state: 'running', step: { id: 'wait', state: 'done', note: 'nothing is landing' } });
  const s2 = await run('pipeline.switchover.step', { id: kept.run.id, step: { id: 'new-off', state: 'running' } });
  check('the VPS says each step, and the run reads as switching', s1.ok && s2.ok && s2.run.state === 'running' && s2.run.steps[0].word === 'Done' && s2.run.steps[1].word === 'Now' && /turn this pipeline off/i.test(s2.said), s2);
  check('a switch that is being carried out cannot be cancelled half way', (await run('pipeline.switchover.cancel')).code === 'invalid');
  const swPage = await run('pipeline.screen', { width: 1000 });
  const swPhone = await run('pipeline.screen', { width: 380 });
  const sect = swPage.blocks.find((b: any) => b.id === 'switchover');
  check('the page shows the switch: who is in charge, and every step with a word', pageProblems(swPage).length === 0 && pageProblems(swPhone).length === 0 && !!sect && JSON.stringify(sect).includes('Carry what was made here') === false
    && sect.blocks.some((b: any) => b.id === 'switch-steps' && b.rows.length === 6 && b.rows[1].cells[1].chip.label === 'Now') && sect.blocks[0].items[0].label === 'In charge of the builds', sect);
  const s3 = await run('pipeline.switchover.step', { id: kept.run.id, step: { id: 'carry', state: 'failed', note: 'the old store refused the write' } });
  const s4 = await run('pipeline.switchover.step', { id: kept.run.id, step: { id: 'put-back', label: 'Put the new pipeline back in charge', state: 'done', note: 'the new pipeline switched on' } });
  const s5 = await run('pipeline.switchover.step', { id: kept.run.id, state: 'failed', result: 'put-back', note: 'Carrying the plans to the old Build Studio failed: the old store refused the write. Put back: the new pipeline switched on.' });
  check('a switch that failed says why and who is back in charge, and is over', s3.ok && s4.ok && s5.ok && s5.ended === true && s5.run.state === 'failed' && s5.run.result === 'put-back' && /failed/.test(s5.said) && /this pipeline was put back in charge/.test(s5.said) && /refused the write/.test(s5.said)
    && s5.run.steps.some((x: any) => x.id === 'put-back' && x.word === 'Done') && (await run('pipeline.switchover.step', { id: kept.run.id, state: 'done' })).code === 'invalid', s5);
  const failedPage = await run('pipeline.screen', { width: 1000 });
  const failedSect = failedPage.blocks.find((b: any) => b.id === 'switchover');
  check('the page says the failure in words and offers the way back again, asked first', pageProblems(failedPage).length === 0 && failedSect.blocks.some((b: any) => b.id === 'switch-failed' && /back in charge/.test(b.title)) && pageActions(failedPage).some((p) => p.command === 'pipeline.switchback' && !!p.confirm), failedSect);
  const phoneTold = await run('phone-connect.notices');
  check('how it ended is told to the phone through Phone Connect', phoneLoaded.ok && phoneTold.ok && JSON.stringify(phoneTold).includes('The switch back to the old pipeline failed'), phoneTold);
  check('every press on the page is still a registered command', pageActions(failedPage).every((p) => new Set(shell.commands().map((x: any) => x.id)).has(p.command)), pageActions(failedPage).map((p) => p.command));

  // the other way, on a console where the old pipeline still runs the builds
  const fresh = await consoleOf();
  const overAsk = await fresh.run('pipeline.switchover');
  const overYes = await fresh.shell.voice('switch to the new pipeline') as any;
  check('the switch over asks first, in words that say what it does and that the old one is put back if a part fails', overAsk.confirm === true && /waits for a landing build/.test(overAsk.said) && /old pipeline is put back in charge/.test(overAsk.said) && overYes.ok && overYes.asked === true, [overAsk, overYes]);
  check('asking switches nothing: the driver stays with the old Build Studio and the pipeline stays off', (await fresh.run('build-studio.driver')).driver.on === false && (await fresh.run('pipeline.switch')).on === false);
  const freshPage = await fresh.run('pipeline.screen', { width: 1000 });
  check('while it waits for the VPS the page offers Cancel', pageProblems(freshPage).length === 0 && pageActions(freshPage).some((p) => p.command === 'pipeline.switchover.cancel'));
  const cancelled = await fresh.shell.voice('cancel the switch') as any;
  check('by voice: "cancel the switch" takes the ask back, and the VPS is then refused', cancelled.ok && cancelled.cancelled === true && (await fresh.run('pipeline.switchover.step', { id: overYes.run.id, state: 'running' })).code === 'invalid', cancelled);
  check('with the old pipeline in charge, "switch back" says so and asks nothing', (await fresh.run('pipeline.switchback', { confirm: true })).asked === false);
  const idle = await fresh.run('pipeline.screen', { width: 1000 });
  check('with nothing asked the page offers the one press, asked first', pageActions(idle).some((p) => p.command === 'pipeline.switchover' && !!p.confirm && !p.disabled));

  // the sandbox is a test copy: a press there reaches nothing
  const { hostCommands, HOST_ENV } = await import('../../server/host');
  const sbx = await consoleOf();
  sbx.shell.extend(hostCommands((n: string) => ({ [HOST_ENV.sandbox]: '1' } as Record<string, string>)[n]));
  const inSbx = await sbx.run('pipeline.switchover', { confirm: true });
  const sbxPage = await sbx.run('pipeline.screen', { width: 1000 });
  check('in the sandbox the switch is refused and says where it is pressed; only a rehearsal may ask', inSbx.code === 'invalid' && /live console/.test(inSbx.message) && pageActions(sbxPage).some((p) => p.command === 'pipeline.switchover' && /sandbox/.test(String(p.disabled)))
    && (await sbx.run('pipeline.switchover', { confirm: true, rehearsal: true })).asked === true, inSbx);

  /* ---------------------------------------------------------------- the proof build: until it passes, the port is not done */

  const pf = await consoleOf();
  const pfHeard: any[] = [];
  pf.shell.on('pipeline.proof', (d: any) => pfHeard.push(d));
  await pf.loader.load('phone-connect');
  const pfEarly = await pf.run('pipeline.proof', { confirm: true });
  const earlyStatus = await pf.run('pipeline.proof.status');
  check('before the switch a proof build is refused and says to switch first; the port is said to be not done', pfEarly.code === 'invalid' && /switch to the new pipeline/.test(pfEarly.message) && earlyStatus.ok && earlyStatus.done === false && earlyStatus.run === null && /not done yet/.test(earlyStatus.said), [pfEarly, earlyStatus.said]);
  const earlyPage = await pf.run('pipeline.screen', { width: 1000 });
  const earlySect = earlyPage.blocks.find((b: any) => b.id === 'proof');
  check('the page has The proof: "Not proven yet" in words, what a proof build is, and its button greyed out with the reason', pageProblems(earlyPage).length === 0 && !!earlySect && JSON.stringify(earlySect).includes('Not proven yet') && earlySect.blocks.some((b: any) => b.id === 'proof-how')
    && pageActions(earlyPage).some((p) => p.command === 'pipeline.proof' && /switch to it first/.test(String(p.disabled))), earlySect);
  // a switch that Brett pressed and that went through starts the proof by itself
  const swAsk = await pf.run('pipeline.switchover', { confirm: true, by: 'Brett' });
  await pf.run('pipeline.switchover.step', { id: swAsk.run.id, state: 'running', step: { id: 'wait', state: 'done' } });
  await pf.handOver();
  await pf.run('pipeline.on', { confirm: true, by: 'switch' });
  const swDone = await pf.run('pipeline.switchover.step', { id: swAsk.run.id, state: 'done', result: 'switched', note: 'done' });
  const auto = await pf.run('pipeline.proof.status');
  check('a finished switch to this pipeline asks for the proof build by itself', swDone.ok && swDone.ended === true && auto.run?.state === 'asked' && auto.run.by === 'the switch' && auto.done === false && pfHeard.some((d) => d.state === 'asked'), auto.run);
  check('"how is the switch" says the port is not done until the proof has landed', /not done yet/.test((await pf.run('pipeline.switchover.status')).said));
  check('the ask carries the plan the VPS makes: one step, one file, one exact line', auto.run.plan.steps.length === 1 && auto.run.plan.steps[0].files.length === 1 && auto.run.plan.steps[0].files[0] === auto.run.plan.file && auto.run.plan.line.includes(auto.run.id) && auto.run.plan.steps[0].text.includes(auto.run.plan.line), auto.run.plan);
  check('the ask is one row of its own table on axHub', (await pf.keysOf(OWNER)).includes('tables/proof/now.json'));
  check('a second ask while one is under way starts nothing new', (await pf.run('pipeline.proof', { confirm: true })).asked === false && (await pf.run('pipeline.proof.status')).run.id === auto.run.id);
  const pid = auto.run.id;
  check('a check of a proof that is not the one kept here is refused', (await pf.run('pipeline.proof.step', { id: 'pf-other', state: 'building' })).code === 'invalid');
  const p1 = await pf.run('pipeline.proof.step', { id: pid, state: 'building', build: { id: 'p-proof1', title: auto.run.plan.title, status: 'queued' }, check: { id: 'made', state: 'done', note: 'plan p-proof1, queued' } });
  const p2 = await pf.run('pipeline.proof.step', { id: pid, check: { id: 'taken', state: 'running', note: 'second in the queue' } });
  check('the VPS says each check, and they show in order with a word for each state', p1.ok && p2.ok && p2.run.state === 'building' && p2.run.checks.length === 7 && p2.run.checks[0].word === 'Done' && p2.run.checks[1].word === 'Now' && p2.run.checks[2].word === 'To do' && p2.run.build.id === 'p-proof1', p2.run);
  check('a proof build in the pipeline cannot be cancelled here; it says pfHow to give it up', (await pf.run('pipeline.proof.cancel')).code === 'invalid');
  const pfHow = await pf.shell.voice('how is the proof build') as any;
  check('by voice: "how is the proof build" says pfHow far it is, and that the port is not done until it lands', pfHow.ok && pfHow.command === 'pipeline.proof.status' && /on its way/.test(pfHow.said) && /not done until it has landed/.test(pfHow.said), pfHow.said);
  const midPage = await pf.run('pipeline.screen', { width: 390 });
  const midSect = midPage.blocks.find((b: any) => b.id === 'proof');
  check('while it builds the page shows the checks and refreshes often, on a phone too', pageProblems(midPage).length === 0 && midSect.blocks.find((b: any) => b.id === 'proof-checks').rows.length === 7 && midPage.refresh <= 15 && !pageActions(midPage).some((p) => p.command === 'pipeline.proof'), midSect);
  for (const [cid, note] of [['taken', 'split into 1 step'], ['built', 'done in one run'], ['pr', 'pull request 1300'], ['ci', 'CI green'], ['landed', 'merged'], ['main', 'the line is on main']]) await pf.run('pipeline.proof.step', { id: pid, check: { id: cid, state: 'done', note } });
  const pDone = await pf.run('pipeline.proof.step', { id: pid, state: 'passed', build: { id: 'p-proof1', title: auto.run.plan.title, status: 'landed', pr: 1300 }, note: 'a plan went from the queue to main in 14 minutes' });
  const pfAfter = await pf.run('pipeline.proof.status');
  const pfTold = await pf.run('phone-connect.notices');
  check('passed: the port is proven, with the build and its pull request, and nothing more is taken for that run', pDone.ok && pDone.ended === true && pfAfter.done === true && pfAfter.proven.pr === 1300 && pfAfter.proven.build === 'p-proof1' && /The port is proven/.test(pfAfter.said)
    && (await pf.run('pipeline.proof.step', { id: pid, state: 'failed' })).code === 'invalid', pfAfter);
  check('the result is told to the phone through Phone Connect', pfTold.ok && JSON.stringify(pfTold).includes('The proof build landed'), pfTold);
  const donePage = await pf.run('pipeline.screen', { width: 1000 });
  check('the page then says Proven, in words, and offers to run it again (asked first)', pageProblems(donePage).length === 0 && JSON.stringify(donePage.blocks.find((b: any) => b.id === 'proof')).includes('"Proven"') && pageActions(donePage).some((p) => p.command === 'pipeline.proof' && !!p.confirm && !p.disabled));
  // a second proof that fails does not take the first one's proof away; a rehearsal never proves the port
  const again1 = await pf.run('pipeline.proof');
  const again2 = await pf.shell.voice('run the proof build') as any;
  check('"run the proof build" asks first; said again, it is asked', again1.confirm === true && again1.asked === false && /costs one small Claude run/.test(again1.said) && again2.ok && again2.asked === true, [again1, again2]);
  const pFail = await pf.run('pipeline.proof.step', { id: again2.run.id, state: 'failed', check: { id: 'ci', state: 'failed', note: 'CI red three times' }, note: 'The checks did not pass: the build was given up on pfAfter 3 fixes.' });
  const failPage = await pf.run('pipeline.screen', { width: 1000 });
  check('a failed proof says why, on the page and to the phone, and an earlier proof stays', pFail.ok && pFail.run.state === 'failed' && (await pf.run('pipeline.proof.status')).done === true && pageProblems(failPage).length === 0
    && failPage.blocks.find((b: any) => b.id === 'proof').blocks.some((b: any) => b.id === 'proof-failed' && /given up on pfAfter 3 fixes/.test(b.text)) && JSON.stringify(await pf.run('phone-connect.notices')).includes('The proof build failed'), pFail);
  const reh = await consoleOf();
  await reh.handOver(); await reh.run('pipeline.on', { confirm: true });
  const rAsk = await reh.run('pipeline.proof', { confirm: true, rehearsal: true });
  const rDone = await reh.run('pipeline.proof.step', { id: rAsk.run.id, state: 'passed', note: 'rehearsed' });
  const rCancelAsk = await reh.run('pipeline.proof', { confirm: true, rehearsal: true });
  const rCancel = await reh.shell.voice('cancel the proof build') as any;
  check('a rehearsal that passes never makes the port proven', rAsk.asked === true && rDone.ok && rDone.run.state === 'passed' && (await reh.run('pipeline.proof.status')).done === false && /rehearsal/.test(rDone.said), rDone.said);
  check('by voice: "cancel the proof build" takes an ask back before it is made, and the VPS is then refused', rCancelAsk.asked === true && rCancel.ok && rCancel.cancelled === true && (await reh.run('pipeline.proof.step', { id: rCancelAsk.run.id, state: 'building' })).code === 'invalid', rCancel);
  const sbxProof = await sbx.run('pipeline.proof', { confirm: true });
  check('in the sandbox a proof build is refused (it would prove nothing about the live pipeline); a switch rehearsal asks for none', (sbxProof.code === 'invalid') && (await sbx.run('pipeline.proof.status')).run === null, sbxProof);

  /* ---------------------------------------------------------------- builds: sub builds under their build, pieces under each plan step */

  await buildsChecks(check);

  /* ---------------------------------------------------------------- Build Studio missing breaks nothing */

  const bare = await consoleOf({ studio: false });
  const bareStatus = await bare.run('pipeline.status');
  const bareOn = await bare.run('pipeline.on', { confirm: true });
  const barePage = await bare.run('pipeline.screen', { width: 900 });
  check('without Build Studio it loads, says so, stays off and still draws its page', bare.loaded.ok && bareStatus.ok && bareStatus.state === 'off' && /not installed/.test(bareStatus.said) && bareOn.code === 'not_available' && pageProblems(barePage).length === 0
    && JSON.stringify(barePage).includes('Build Studio is not installed here') && pageActions(barePage).some((p) => p.command === 'pipeline.on' && !!p.disabled), [bareStatus, bareOn]);
  check('giving up without Build Studio answers not_available', (await bare.run('pipeline.give-up', { id: 'x', confirm: true })).code === 'not_available');

  /* ---------------------------------------------------------------- only axHub; uninstalling leaves nothing */

  const keys = await c.keysOf(OWNER);
  check('everything it keeps is in its own part of the store on axHub: its settings and its five tables', keys.length > 0 && keys.every((k) => k === 'settings.json' || /^tables\/(state|passes|alerts|switchover|proof)\//.test(k)), keys);
  check('the store was asked for nobody\'s part but the shell\'s, each plugin\'s own and the apps\'', [...c.asked].every((o) => o === 'plugins/amberx-shell' || o.startsWith('plugins/') || o.startsWith('apps/')), [...c.asked]);
  const un = await c.loader.uninstall(ID);
  const left = await c.loader.leftovers(ID);
  check('uninstalling removes its commands, its icon and every row it saved', un.ok && left.clean && !shell.commands(ID).length && !(await shell.desktop()).tiles.some((t) => t.id === ID) && !(await c.keysOf(OWNER)).length, left);
  check('Build Studio carries on without it', (await run('build-studio.pipeline.status')).ok && (await run('pipeline.status')).code === 'not_available');

  console.log(`pipeline plugin: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

const argv: string[] = proc.argv.slice(2);
if (argv[0] === 'serve') void serve(Number(argv[1]) || 0);
else if (argv[0] === 'shots') void shots(argv[1] || '/tmp/pipeline-shots').then(() => proc.exit(0), (e) => { console.error(e); proc.exit(1); });
else void main();
