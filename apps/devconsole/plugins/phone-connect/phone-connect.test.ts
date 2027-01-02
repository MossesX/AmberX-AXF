/**
 * The Phone Connect plugin, end to end on the Dev Console's own host parts with the real Build Studio, Pipeline and
 * Sandbox plugins beside it and the store on axHub in memory.
 *
 *   npx -y tsx apps/devconsole/plugins/phone-connect/phone-connect.test.ts               the checks below
 *   npx -y tsx apps/devconsole/plugins/phone-connect/phone-connect.test.ts serve [port]  a console for the carrier's
 *                                                                                        test: the same shell over
 *                                                                                        `POST /api/shell/run`
 *   PLAYWRIGHT_PKG=<…/package.json> npx -y tsx …/phone-connect.test.ts shots <dir>       the page in a real browser, in each
 *                                                                                        state, at phone, laptop and very wide
 *                                                                                        size, light and dark
 *
 * Fails when:
 *   - the folder breaks the plugin contract (amberx-plugin@1), or it is not a plugin on its own with its icon and window
 *   - a start approval, a step over its time cap, a stuck step, a failure or a landing does not become a notice for
 *     the phone, or becomes two
 *   - a kind that is switched off, the whole switch off, or the sandbox still sends
 *   - the carrier is handed a notice twice, a notice that was not sent is dropped without saying why, or old news is
 *     sent late
 *   - a carrier that stopped asking is not said
 *   - an action is not a registered command with words to say, or cannot be done by voice
 *   - another plugin missing breaks anything
 *   - its page is not a page@1 document in any state or size, or a press on it is not a registered command
 *   - anything is kept outside its own tables and settings on axHub, or one row or command is left after an uninstall
 */
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../../../../framework/core/amberx-plugin-loader';
import { checkPlugins } from '../../../../framework/core/amberx-plugin-contract';
import { createAppRegistry } from '../../../../framework/core/amberx-apps';
import { pageActions, pageProblems } from '../../../../framework/core/engines/page';
import { readPluginFolders } from '../../server/files';
import { pluginSource, standaloneFolders } from '../../server/plugins';
import { hostCommands, HOST_ENV } from '../../server/host';
import { CARRIER_SILENT_MS, HEARD, KINDS, STALE_MS, checkApprovals, fromEvent, noticeRow, safeUrl, statusOf } from './index';
import { kindSaid } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
const ID = 'phone-connect';
const OWNER = `plugins/${ID}`;
let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail: unknown = '') {
  if (ok) passed++; else { failed++; console.error(`FAIL ${name}${detail ? `: ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400)}` : ''}`); }
}

/**
 * The bare parts a page may not have (the app pass of build p-1bf9c395): the page opens with the shared header (a
 * head block, drawn as the header the polish library dresses), every list sits in a section's card, every list has a
 * designed empty state (the shared drawing shows the loading shimmer and the empty piece from it, never a blank
 * grid), and no look is written into the document (one-off styles).
 */
function barePartsOf(page: any): string[] {
  const out: string[] = [];
  const blocks: any[] = page?.blocks ?? [];
  if (blocks[0]?.kind !== 'head' || !blocks[0].title) out.push('it does not open with the shared header (a head block with a title)');
  for (const b of blocks) if (b.kind === 'grid') out.push(`list "${b.id}" stands bare on the page, not in a section's card`);
  const walk = (list: any[], where: string) => {
    for (const b of list ?? []) {
      if (b.kind === 'section' && !b.title) out.push(`${where}: section "${b.id}" has no heading`);
      if (b.kind === 'grid' && !(b.empty && b.empty.kind === 'state' && b.empty.title)) out.push(`${where}: list "${b.id}" has no designed empty state`);
      walk(b.blocks, `${where}/${b.id ?? b.kind}`);
      for (const r of b.rows ?? []) walk(r.detail, `${where}/${b.id}/${r.id}`);
    }
  };
  walk(blocks, 'page');
  JSON.stringify(page, (k, v) => { if (['style', 'className', 'class', 'css'].includes(k)) out.push(`a look of its own: "${k}"`); return v; });
  return out;
}

/** A console in memory: the shell, the host's own command, the Dev Console app with its plugins, and the plugins on their own. */
async function consoleOf(o: { app?: boolean; sandbox?: boolean; others?: boolean } = {}) {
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
  const env: Record<string, string> = { [HOST_ENV.domain]: o.sandbox ? 'sandbox.amberxai.com' : 'devconsole.amberxai.com', ...(o.sandbox ? { [HOST_ENV.sandbox]: '1' } : {}) };
  shell.extend(hostCommands((n) => env[n]));
  const loader = createPluginLoader({ shell, source: pluginSource(folders), store });
  const apps = createAppRegistry({ shell, catalog: o.app === false ? [] : [appManifest], loader, store });
  await apps.restore();
  let loaded: any = null;
  for (const folder of standaloneFolders(folders)) {
    if (o.others === false && folder !== ID) continue;
    const r = await loader.load(folder);
    if (folder === ID) loaded = r;
  }
  const run = (command: string, args: Record<string, unknown> = {}) => shell.run(command, args) as Promise<any>;
  const keysOf = async (owner: string): Promise<string[]> => (await ownerStore(data, owner).list()).items.map((i: { path: string }) => i.path);
  const handOver = async () => {
    const state = { ok: true, rev: 1, items: [], queue: [], control: { paused: false }, pipeline: { id: 'none', label: 'No pipeline', built: false, state: 'off', note: '' }, apps: [] };
    const read = await run('build-studio.driver.sync', { state, by: 'test' });
    const took = await run('build-studio.driver.take', { confirm: true, by: 'test' });
    return read.ok && took.ok;
  };
  const sandboxStore = ownerStore(data, 'plugins/sandbox');
  const own = ownerStore(data, OWNER);
  /** let the listeners (which do not wait for anyone) write their rows */
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 2)); };
  return { shell, loader, apps, run, keysOf, asked, folders, loaded, handOver, here, fs, path, sandboxStore, own, settle, manifest: JSON.parse(fs.readFileSync(path.join(here, 'plugin.json'), 'utf8')) };
}

/** `serve`: the console over HTTP for the carrier's test (deploy/devconsole-phone.test.mjs). Loopback only; nothing is signed. */
async function serve(port: number) {
  const http: any = await import('node:http');
  const c = await consoleOf();
  const server = http.createServer((req: any, res: any) => {
    let body = '';
    req.on('data', (d: any) => { body += d; });
    req.on('end', async () => {
      const send = (status: number, data: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
      try {
        const args = body.trim() ? JSON.parse(body) : {};
        if (req.method === 'POST' && req.url === '/api/shell/run') { const r = await c.run(String(args.command), args.args ?? {}); return send(r.ok ? 200 : r.code === 'not_available' ? 404 : r.code === 'invalid' ? 400 : 500, r); }
        if (req.method === 'POST' && req.url === '/test/stop') { send(200, { ok: true }); server.close(); setTimeout(() => proc.exit(0), 50); return; }
        return send(404, { ok: false, code: 'not_available', message: 'no such path' });
      } catch (e) { send(500, { ok: false, code: 'failed', message: e instanceof Error ? e.message : String(e) }); }
    });
  });
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', () => done()));
  console.log(`phone-connect test console: http://127.0.0.1:${server.address().port}`);
}

/**
 * `shots <dir>`: the page as a browser draws it, for a look with one's own eyes (never run by CI). The Dev Console's
 * real host in memory (its page, its script, the framework's stylesheet and look), every request signed the way the
 * wall signs it, and the plugin put into each state through its commands. Needs a Playwright package
 * (PLAYWRIGHT_PKG = the path of its package.json); without one it says so and ends.
 */
async function shots(dir: string) {
  const http: any = await import('node:http');
  const mod: any = await import('node:module');
  const c = await consoleOf();
  const { createHost, wallSign, HOST_DOMAIN } = await import('../../server/host');
  const { loadHostFiles } = await import('../../server/files');
  const { createAppSettings } = await import('../../../../framework/core/amberx-settings');
  const { createSettingsPages } = await import('../../../../framework/core/settings-page');
  const files = loadHostFiles();
  const SECRET = 'shots-wall-secret-0123456789abcdef0123456789';
  const env = (n: string) => ({ [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'shots' } as Record<string, string>)[n];
  const defaults = createAppSettings({ shell: c.shell, assets: files.assets, info: (id: string) => c.apps.apps().find((a: any) => a.id === id) ?? null });
  const settings = createSettingsPages({ shell: c.shell, settings: defaults, owners: () => [
    ...c.apps.apps().map((a: any) => ({ id: a.id, label: a.name, kind: 'app', manifest: a })),
    ...c.loader.plugins().map((p: any) => ({ id: p.id, label: p.label, kind: 'plugin', ...(p.app ? { app: p.app } : {}), manifest: c.folders.find((f: any) => f.folder === p.folder)?.manifest ?? {} })),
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
  const carry = async (results: (n: any, i: number) => Record<string, unknown>) => {
    const o = await c.run(`${ID}.outbox`, { host: 'srv1837178', tool: 'phone.notify' });
    await c.run(`${ID}.sent`, { results: o.notices.map((n: any, i: number) => ({ id: n.id, ...results(n, i) })) });
  };
  const states: Record<string, () => Promise<void>> = {
    'first-look': async () => undefined,
    'empty-ready': async () => { await carry(() => ({ ok: true })); },
    'many': async () => {
      await c.handOver();
      await build(c, 'Skins cover every asset type', ['building', 'built', 'landing', 'landed']);
      await build(c, 'Rules plugin: every framework rule in one place, with real checks, and a settings page every app and plugin gets', ['building', 'failed']);
      await c.sandboxStore.set('tables/reviews/v000001-a1a1a1a1a1a1.json', { $axf: 'sandbox-review@1', kind: 'review', pr: 1266, branch: 'claude/pv1-p-4143c48d', sha: 'a1'.repeat(20), state: 'showing', askedAt: new Date().toISOString(), round: 1, title: 'Claude, voice and the phone reach the new Build Studio', look: 'It adds the Phone Connect page: look at it here in the sandbox.' });
      await checkApprovals(ctxOf(c));
      await c.run(`${ID}.tell`, { kind: 'overtime', key: 'shot-over', title: 'Over its time cap: Write the importer', body: 'Step 3 of Build Studio\'s store brought over has run 42 minutes (the cap is 30). It keeps running until you say otherwise: "keep step 3 going" or "kill step 3".' });
      await carry(() => ({ ok: true, how: 'phone.notify' }));
      await c.run(`${ID}.tell`, { kind: 'stuck', key: 'shot-stuck', title: 'Stuck and stopped: Run the click-through', body: 'Step 5 of Pipeline runs builds from the new console was stuck in a loop (the same thing 5 times in a row) and was stopped. It takes its normal retry or fix path.' });
      await c.run(`${ID}.tell`, { title: 'the nightly deploy is done', body: 'All green.', key: 'shot-note', by: 'Amber' });
    },
    'not-getting-through': async () => { await c.run(`${ID}.settings.set`, { key: 'tries', value: 1 }); await carry(() => ({ ok: false, error: 'phone.notify: offline: Galaxy S26 Ultra is offline: last seen 12 min ago. Open the app or switch the watch on.' })); await c.run(`${ID}.settings.reset`, { key: 'tries' }); },
    'one-kind-off': async () => { await c.run(`${ID}.retry`); await carry(() => ({ ok: true, how: 'phone.notify' })); await c.run(`${ID}.kind.off`, { kind: 'landed' }); },
    'off': async () => { await c.run(`${ID}.off`); },
  };
  const sizes = [['phone', 412, 915], ['laptop', 1440, 900], ['wide', 2560, 1200]] as const;
  for (const [name, set] of Object.entries(states)) {
    await set();
    const full = name === 'many' || name === 'not-getting-through';
    for (const [size, width, height] of sizes) {
      for (const scheme of full ? ['light', 'dark'] : ['light']) {
        if (!full && size === 'wide') continue;
        const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: size === 'phone', isMobile: size === 'phone' });
        const page = await ctx.newPage();
        const errors: string[] = [];
        page.on('pageerror', (e: any) => errors.push(String(e)));
        await page.goto(base, { waitUntil: 'networkidle' });
        await page.evaluate(async (id: string) => { await fetch('/api/shell/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command: 'amberx.open', args: { app: id } }) }); }, ID);
        await page.reload({ waitUntil: 'networkidle' });
        await page.waitForTimeout(700);
        const file = `${dir}/${name}-${size}-${scheme}.png`;
        await page.screenshot({ path: file, fullPage: size === 'phone' });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        const small = size === 'phone' ? await page.evaluate(() => [...document.querySelectorAll('.amberx-window button, .amberx-window [role="button"]')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && (r.height < 43.5 || r.width < 43.5); }).map((b) => `${(b.textContent || b.getAttribute('aria-label') || '').trim().slice(0, 24)} ${Math.round(b.getBoundingClientRect().width)}x${Math.round(b.getBoundingClientRect().height)}`)) : [];
        console.log(`${file}${errors.length ? `  PAGE ERRORS: ${errors.join(' | ')}` : ''}${overflow > 0 ? `  SIDEWAYS SCROLL ${overflow}px` : ''}${small.length ? `  SMALL TAP TARGETS: ${small.join(', ')}` : ''}`);
        await ctx.close();
      }
    }
  }
  await browser.close();
  server.close();
}

async function main() {
  const c = await consoleOf();
  const { shell, run } = c;

  /* ---------------------------------------------------------------- the contract; a plugin on its own */
  const report = checkPlugins(c.folders.map((f: any) => ({ folder: f.folder, manifest: f.manifest, files: f.files })));
  check('the folder keeps the plugin contract', report.ok, report);
  check('it loads on its own', c.loaded?.ok === true, c.loaded);
  check('it has its own icon on the desktop', (await shell.desktop()).tiles.some((t: any) => t.id === ID));
  check('its manifest names no app and no other plugin', c.manifest.app === undefined && !('dependsOn' in c.manifest));
  check('every command says what it does', c.manifest.commands.every((x: any) => ['read', 'change', 'remove', 'host'].includes(x.effect)));
  check('the carrier\'s two commands and the page are the host\'s', ['outbox', 'sent', 'screen'].every((id) => c.manifest.commands.find((x: any) => x.id === id).effect === 'host'));

  /* ---------------------------------------------------------------- every action is a command, and works by voice */
  const mine = shell.commands(ID);
  check('every command of the manifest is registered', c.manifest.commands.every((x: any) => mine.some((m) => m.id === `${ID}.${x.id}`)));
  const unheard = mine.filter((m) => shell.match(m.phrases[0]!.replace(/\*/g, 'landing'))?.command !== m.id).map((m) => m.id);
  check('every command is run by what is said', unheard.length === 0, unheard.join(', '));
  const heard = await shell.voice('is my phone getting notices') as any;
  check('by voice: "is my phone getting notices"', heard.ok && heard.command === `${ID}.status` && typeof heard.said === 'string');

  /* ---------------------------------------------------------------- what an event becomes */
  check('it listens to the five events', HEARD.length === 5);
  const over = fromEvent('build-studio.step.overtime', { id: 'p-1', title: 'Fix the banner', step: 's-2', n: 2, stepTitle: 'Write the test', minutes: 42, cap: 30, asks: 1 })!;
  check('a step over its time cap is an overtime notice that says what to do', over.kind === 'overtime' && /Write the test/.test(over.title) && /42 minutes/.test(over.body!) && /keep step 2/.test(over.body!));
  check('asked again a cap later is a new notice', fromEvent('build-studio.step.overtime', { id: 'p-1', step: 's-2', asks: 2 })!.key !== over.key);
  const loop = fromEvent('build-studio.step.stuck', { id: 'p-1', title: 'Fix the banner', step: 's-2', n: 2, stepTitle: 'Write the test', what: 'same thing 5 times' })!;
  check('a step stopped in a loop is a stuck notice', loop.kind === 'stuck' && /Stuck and stopped/.test(loop.title) && /same thing 5 times/.test(loop.body!));
  check('a failed build is a failure', fromEvent('build-studio.build.status', { id: 'p-1', title: 'Fix the banner', from: 'building', to: 'failed' })!.kind === 'failed');
  check('a landed build is a landing', fromEvent('build-studio.build.status', { id: 'p-1', title: 'Fix the banner', from: 'landing', to: 'landed' })!.kind === 'landed');
  check('a build that only moves on is not told', fromEvent('build-studio.build.status', { id: 'p-1', to: 'testing' }) === null);
  check('a build given up on is a failure', fromEvent('pipeline.gave-up', { id: 'p-1', title: 'Fix the banner', by: 'Brett' })!.kind === 'failed');
  check('a quiet pipeline alert is not told, a loud one is', fromEvent('pipeline.alert', { key: 'k', severity: 'warning', title: 'x' }) === null && fromEvent('pipeline.alert', { key: 'k', severity: 'error', title: 'Stuck: Fix the banner' })!.kind === 'stuck');
  const slots = fromEvent('pipeline.alert', { key: 'pipeline:more-slots:p-1', severity: 'warning', title: 'Could use more slots: Fix the banner', phone: true, body: 'COULD USE MORE SLOTS: 3 steps and never two side by side, with 6 step slots. What ties the steps together: every step changes banner.ts' })!;
  check('advice the pipeline marks for the phone is a note in its own words, though it is not loud', slots.kind === 'note' && slots.key === 'alert:pipeline:more-slots:p-1' && slots.title === 'Could use more slots: Fix the banner' && /every step changes banner\.ts/.test(slots.body ?? '')
    && !/cannot move/.test(slots.body ?? '') && fromEvent('pipeline.alert', { key: 'k', severity: 'warning', title: 'x', phone: 'yes' }) === null, slots);
  check('a failure told twice in a minute is one notice; later it is told again', fromEvent('build-studio.build.status', { id: 'p', to: 'failed' }, 60_000)!.key === fromEvent('pipeline.gave-up', { id: 'p' }, 61_000)!.key && fromEvent('build-studio.build.status', { id: 'p', to: 'failed' }, 60_000)!.key !== fromEvent('build-studio.build.status', { id: 'p', to: 'failed' }, 600_000)!.key);
  check('something else is nothing', fromEvent('build-studio.plan.added', { id: 'p' }) === null);
  check('only an https page of his own site goes to the phone', safeUrl('https://devconsole.amberxai.com/x') !== '' && safeUrl('http://devconsole.amberxai.com/') === '' && safeUrl('https://evil.example/amberxai.com') === '' && safeUrl('https://x@amberxai.com/') === '' && safeUrl('intent://x') === '');
  check('a long key keeps its own row', noticeRow('a'.repeat(200)) !== noticeRow(`${'a'.repeat(199)}b`) && noticeRow('a'.repeat(200)).length <= 60);
  check('a kind is found by what is said', kindSaid('landing')?.id === 'landed' && kindSaid('start approvals')?.id === 'approval' && kindSaid('the stuck step notices')?.id === 'stuck' && kindSaid('sandwich') === undefined);

  /* ---------------------------------------------------------------- nothing yet */
  const empty = await run(`${ID}.status`);
  check('before the carrier has asked, it says nothing reaches the phone', empty.ok && empty.state === 'silent' && /never asked/.test(empty.said), empty);
  check('nothing was sent', (await run(`${ID}.notices`)).notices.length === 0);

  /* ---------------------------------------------------------------- the real events: a failure and a landing */
  check('the driver is handed to this Build Studio', await c.handOver());
  const plan = await run('build-studio.plan.add', { title: 'Fix the banner', steps: ['one'], by: 'test' });
  const planId = plan.plan.id;
  await run('build-studio.queue', { id: planId, by: 'test' });
  await run('build-studio.pipeline.hello', { adapter: 'pipeline', label: 'Pipeline', state: 'working' });
  const epoch = (await run('build-studio.pipeline.status')).driver.epoch;
  const report1 = async (status: string) => run('build-studio.pipeline.report', { report: { id: planId, status, epoch }, by: 'pipeline' });
  check('the build starts', (await report1('building')).ok);
  await c.settle();
  check('a build that only starts tells the phone nothing', (await run(`${ID}.notices`)).notices.length === 0);
  check('the build fails', (await report1('failed')).ok);
  await c.settle();
  const afterFail = (await run(`${ID}.notices`)).notices;
  check('a failure is a notice, waiting to go', afterFail.length === 1 && afterFail[0].kind === 'failed' && afterFail[0].state === 'queued' && /Failed: Fix the banner/.test(afterFail[0].title) && afterFail[0].priority === 'high' && afterFail[0].url === 'https://devconsole.amberxai.com/', afterFail);

  const plan2 = await run('build-studio.plan.add', { title: 'Land me', steps: ['one'], by: 'test' });
  const id2 = plan2.plan.id;
  await run('build-studio.queue', { id: id2, by: 'test' });
  for (const status of ['building', 'built', 'landing', 'landed']) await run('build-studio.pipeline.report', { report: { id: id2, status, epoch, ...(status === 'landed' ? { merged: { sha: 'abc', at: new Date().toISOString() } } : {}) }, by: 'pipeline' });
  await c.settle();
  const landed = (await run(`${ID}.notices`, { kind: 'landed' })).notices;
  check('a landing is a notice', landed.length === 1 && /Landed: Land me/.test(landed[0].title) && landed[0].priority === 'normal', landed);

  /* ---------------------------------------------------------------- a start approval: a build waits in the sandbox */
  check('with nothing in the sandbox nothing is told', (await checkApprovals(ctxOf(c))) === 0);
  await c.sandboxStore.set('tables/reviews/v000001-a1a1a1a1a1a1.json', { $axf: 'sandbox-review@1', kind: 'review', pr: 7, branch: 'claude/x', sha: 'a1'.repeat(20), state: 'showing', askedAt: '2026-12-26T06:00:00.000Z', round: 1, title: 'Build 7', look: 'It changes what is on screen.' });
  check('a build waiting for his answer is told', (await checkApprovals(ctxOf(c))) === 1);
  check('and told once', (await checkApprovals(ctxOf(c))) === 0);
  const appr = (await run(`${ID}.notices`, { kind: 'approval' })).notices;
  check('the approval notice says what waits and opens the sandbox', appr.length === 1 && /Waiting for your answer: Build 7/.test(appr[0].title) && /approve/.test(appr[0].body) && appr[0].url === 'https://sandbox.amberxai.com/' && appr[0].priority === 'high', appr);

  /* ---------------------------------------------------------------- the carrier */
  const out = await run(`${ID}.outbox`, { host: 'vps', tool: 'phone.notify' });
  check('the carrier is handed what waits, oldest first', out.ok && out.notices.length === 3 && out.notices[0].kind === 'failed' && out.notices.every((n: any) => n.title && n.wire && n.url), out);
  check('a notice is never handed out twice', (await run(`${ID}.outbox`, { host: 'vps', tool: 'phone.notify' })).notices.length === 0);
  const afterAsk = await run(`${ID}.status`);
  check('asking is the carrier\'s check-in', afterAsk.carrier?.host === 'vps' && afterAsk.carrier.tool === 'phone.notify' && afterAsk.state === 'waiting', afterAsk);
  const rep = await run(`${ID}.sent`, { results: [{ id: out.notices[0].id, ok: true, how: 'phone.notify' }, { id: out.notices[1].id, ok: false, error: 'the phone is offline', retryable: true }, { id: out.notices[2].id, ok: false, error: 'axHub refused the call', retryable: false }] });
  check('the carrier says what happened', rep.ok && rep.sent === 1 && rep.again === 1 && rep.failed === 1, rep);
  const states = Object.fromEntries((await run(`${ID}.notices`)).notices.map((n: any) => [n.id, n]));
  check('sent is sent, with how and when', states[out.notices[0].id].state === 'sent' && states[out.notices[0].id].how === 'phone.notify' && states[out.notices[0].id].sentAt > 0);
  check('one to try again waits, and says why', states[out.notices[1].id].state === 'queued' && states[out.notices[1].id].error === 'the phone is offline');
  check('one that cannot be sent says why, and is kept', states[out.notices[2].id].state === 'failed' && states[out.notices[2].id].error === 'axHub refused the call');
  const failing = await run(`${ID}.status`);
  check('the status says a notice did not get through, and why', failing.state === 'failing' && /axHub refused the call/.test(failing.said) && failing.failed === 1, failing);
  const again = await run(`${ID}.outbox`, { host: 'vps', tool: 'phone.notify' });
  check('the one that waits is handed out again, counted', again.notices.length === 1 && again.notices[0].tries === 2);
  check('a report for a notice that is not out is ignored', (await run(`${ID}.sent`, { results: [{ id: 'nope', ok: true }, { id: out.notices[0].id, ok: false }] })).sent === 0);
  await run(`${ID}.sent`, { results: [{ id: again.notices[0].id, ok: true }] });
  const retried = await shell.voice('send the failed notices again') as any;
  check('by voice: "send the failed notices again"', retried.ok && retried.retried === 1);
  const third = await run(`${ID}.outbox`, { host: 'vps', tool: 'phone.notify' });
  await run(`${ID}.sent`, { results: third.notices.map((n: any) => ({ id: n.id, ok: true })) });
  const ready = await run(`${ID}.status`);
  check('with everything sent it is ready', ready.state === 'ready' && ready.sentToday === 3 && ready.failed === 0, ready);

  // tries run out
  await run(`${ID}.settings.set`, { key: 'tries', value: 2 });
  await run(`${ID}.tell`, { title: 'try me', key: 'tries' });
  for (let i = 0; i < 2; i++) { const o = await run(`${ID}.outbox`, {}); await run(`${ID}.sent`, { results: o.notices.map((n: any) => ({ id: n.id, ok: false, error: 'the phone is offline' })) }); }
  const spent = (await run(`${ID}.notices`, { state: 'failed' })).notices;
  check('after its tries a notice is given up on, with the reason', spent.length === 1 && spent[0].tries === 2 && spent[0].error === 'the phone is offline', spent);
  await run(`${ID}.settings.reset`, { key: 'tries' });

  // old news
  await run(`${ID}.tell`, { title: 'old news', key: 'old' });
  const oldId = noticeRow('note:old');
  const oldRow = await c.own.value(`tables/notices/${oldId}.json`, null) as any;
  await c.own.set(`tables/notices/${oldId}.json`, { ...oldRow, at: Date.now() - STALE_MS - 1000 });
  const stale = await run(`${ID}.outbox`, {});
  const staleRow = (await run(`${ID}.notices`)).notices.find((n: any) => n.id === oldId);
  check('old news is not sent late, and says so', stale.notices.every((n: any) => n.id !== oldId) && staleRow.state === 'failed' && /old news is not sent late/.test(staleRow.error), staleRow);

  // a carrier that stopped asking
  const st = await statusOf(ctxOf(c), Date.now() + CARRIER_SILENT_MS + 1000);
  check('a carrier that stopped asking is said', st.state === 'silent' && /last asked/.test(st.said));

  /* ---------------------------------------------------------------- tell, test, the switches */
  const told = await run(`${ID}.tell`, { title: 'the deploy is done', body: 'All green.', key: 'deploy-1', by: 'Amber' });
  check('tell: a note goes to the phone, in the name of who asked', told.ok && told.queued && told.notice.kind === 'note' && told.notice.title === 'The deploy is done' && told.notice.from === 'Amber');
  check('the same key is sent once', (await run(`${ID}.tell`, { title: 'the deploy is done', key: 'deploy-1' })).queued === false);
  check('a page outside his own site is refused', !(await run(`${ID}.tell`, { title: 'x', url: 'https://example.com/' })).ok);
  check('a kind that does not exist is refused', !(await run(`${ID}.tell`, { title: 'x', kind: 'party' })).ok);
  const byVoice = await shell.voice('tell my phone lunch is ready') as any;
  check('by voice: "tell my phone …"', byVoice.ok && byVoice.notice.title === 'Lunch is ready');
  const tested = await shell.voice('send a test notice to my phone') as any;
  check('by voice: a test notice', tested.ok && /Test from the Dev Console/.test(tested.notice.title));

  const offKind = await shell.voice('stop sending landing notices to my phone') as any;
  check('by voice: a kind is switched off', offKind.ok && offKind.kind === 'landed' && offKind.on === false, offKind);
  check('it is a setting of the plugin', (await run(`${ID}.settings`, { quiet: true })).settings.find((x: any) => x.key === 'landed').value === false);
  await build(c, 'Quiet', ['building', 'built', 'landing', 'landed']);
  check('a kind that is off is not sent', !(await run(`${ID}.notices`)).notices.some((n: any) => /Quiet/.test(n.title)));
  check('"which notices go to my phone" says it', /landings/.test((await shell.voice('which notices go to my phone') as any).said) === false && (await run(`${ID}.kinds`)).kinds.find((k: any) => k.id === 'landed').on === false);
  check('and it is switched back on by voice', (await shell.voice('send landing notices to my phone') as any).on === true);

  const before = (await run(`${ID}.notices`, { state: 'queued' })).count;
  const off = await shell.voice('switch the phone notices off') as any;
  check('by voice: the whole switch off drops what waits, and says so', off.ok && off.on === false && before > 0 && new RegExp(`${before} that`).test(off.said), off);
  check('off: nothing is queued', !(await run(`${ID}.test`)).ok && (await run(`${ID}.notices`, { state: 'queued' })).count === 0);
  check('off: the carrier is handed nothing', (await run(`${ID}.outbox`, {})).notices.length === 0);
  check('off: the status says so', (await run(`${ID}.status`)).state === 'off');
  check('off twice changes nothing', (await run(`${ID}.off`)).switched === false);
  check('on again', (await run(`${ID}.on`)).switched === true && (await run(`${ID}.test`)).ok);

  const cleared = await shell.voice('clear the phone notices') as any;
  const left = (await run(`${ID}.notices`)).notices;
  check('clear takes the sent and unsent ones and leaves the ones waiting', cleared.ok && cleared.cleared > 0 && left.length === 1 && left[0].state === 'queued', left);
  await c.sandboxStore.set('tables/reviews/v000001-a1a1a1a1a1a1.json', { $axf: 'sandbox-review@1', kind: 'review', pr: 7, branch: 'claude/x', sha: 'a1'.repeat(20), state: 'showing', askedAt: '2026-12-26T06:00:00.000Z', round: 1, title: 'Build 7' });
  check('a cleared approval is not told a second time', (await checkApprovals(ctxOf(c))) === 0);

  // the list is trimmed, and one that waits is never dropped
  await run(`${ID}.settings.set`, { key: 'keep', value: 10 });
  for (let i = 0; i < 14; i++) { await run(`${ID}.tell`, { title: `n ${i}`, key: `trim-${i}` }); const o = await run(`${ID}.outbox`, {}); await run(`${ID}.sent`, { results: o.notices.map((n: any) => ({ id: n.id, ok: true })) }); }
  await run(`${ID}.tell`, { title: 'still waiting', key: 'wait' });
  const kept = (await run(`${ID}.notices`, { limit: 200 })).notices;
  check('only the newest finished notices are kept, and a waiting one always', kept.filter((n: any) => n.state === 'sent').length === 10 && kept.some((n: any) => n.title === 'Still waiting'), kept.length);

  /* ---------------------------------------------------------------- its page, in every state and size */
  const cmds = new Set(shell.commands().map((x) => x.id));
  const pageOk = async (name: string, width: number) => {
    const page = await run(`${ID}.screen`, { width, height: 700 });
    const problems = page.ok ? pageProblems(page) : ['it did not answer'];
    const unknown = page.ok ? pageActions(page).map((a: any) => a.command).filter((x: string) => !cmds.has(x)) : [];
    check(`the page is a page@1 document (${name}, ${width})`, problems.length === 0, problems.slice(0, 3));
    check(`every press on it is a registered command (${name}, ${width})`, unknown.length === 0, unknown);
    return page;
  };
  for (const w of [360, 1280, 2400]) await pageOk('waiting', w);
  const pageNow = await pageOk('waiting', 1280);
  check('the page lists every kind with a word for its state', JSON.stringify(pageNow).includes('Steps over their time cap') && KINDS.every((k) => JSON.stringify(pageNow).includes(k.label)));
  await run(`${ID}.off`);
  const pageOff = await pageOk('off', 360);
  check('off: the page says so and offers the switch', JSON.stringify(pageOff).includes('Phone notices are off') && pageActions(pageOff).some((a: any) => a.command === `${ID}.on`));
  await run(`${ID}.on`);
  await run(`${ID}.clear`);
  await run(`${ID}.test`);
  const o2 = await run(`${ID}.outbox`, {}); await run(`${ID}.sent`, { results: o2.notices.map((n: any) => ({ id: n.id, ok: false, error: 'no axHub token on the host', retryable: false })) });
  const pageFail = await pageOk('failing', 1280);
  check('a notice that did not get through shows why, with Send again', JSON.stringify(pageFail).includes('no axHub token on the host') && pageActions(pageFail).some((a: any) => a.command === `${ID}.retry`));
  await run(`${ID}.clear`);
  const pageEmpty = await pageOk('empty', 1280);
  check('empty: the page says what will show here', JSON.stringify(pageEmpty).includes('Nothing has been sent yet'));

  /* ---------------------------------------------------------------- the app pass: shared pieces, no bare parts */
  const { CONTROL_SELECTORS } = await import('../../../../framework/libs/polish/controls');
  const { polishFindingsInText } = await import('../../../../framework/libs/polish/check');
  for (const [name, pg] of [['waiting', pageNow], ['off', pageOff], ['failing', pageFail], ['empty', pageEmpty]] as const) {
    const bare = barePartsOf(pg);
    check(`the page is drawn with the shared pieces: the header, its lists in cards, a designed empty and loading, no look of its own (${name})`, bare.length === 0, bare);
  }
  check('its header is the shared header piece the polish library dresses', CONTROL_SELECTORS.header.split(', ').includes('.fx-pagehead'));
  {
    const fs: any = await import('node:fs');
    const path: any = await import('node:path');
    const url: any = await import('node:url');
    const here = path.dirname(url.fileURLToPath(import.meta.url));
    // the polish check on its screen file, with the known offenders list left out: none may be on it
    const found = ['screen.ts'].flatMap((f) => polishFindingsInText(`apps/devconsole/plugins/${ID}/${f}`, fs.readFileSync(path.join(here, f), 'utf8'), `devconsole/plugins/${ID}`));
    check('its screen writes no keyframes, times or sounds of its own (the polish check, no known offenders)', found.length === 0, found.map((f) => `${f.file}:${f.line} ${f.found}`));
  }

  /* ---------------------------------------------------------------- the sandbox tells the phone nothing */
  const sb = await consoleOf({ sandbox: true });
  const sbTest = await sb.run(`${ID}.test`);
  await sb.handOver();
  await build(sb, 'In the sandbox', ['building', 'failed']);
  check('the sandbox queues nothing', !sbTest.ok && /sandbox/.test(sbTest.message) && (await sb.run(`${ID}.notices`)).notices.length === 0, sbTest);
  check('and says so', (await sb.run(`${ID}.status`)).state === 'sandbox');
  const pageSb = await sb.run(`${ID}.screen`, { width: 1280 });
  check('its page says so', pageSb.ok && pageProblems(pageSb).length === 0 && JSON.stringify(pageSb).includes('The sandbox tells the phone nothing'));

  /* ---------------------------------------------------------------- the others missing break nothing */
  const alone = await consoleOf({ app: false, others: false });
  check('with no Build Studio, Pipeline or Sandbox it still loads and answers', alone.loaded?.ok === true && (await alone.run(`${ID}.status`)).ok && (await checkApprovals(ctxOf(alone))) === 0 && (await alone.run(`${ID}.test`)).ok);
  const pageAlone = await alone.run(`${ID}.screen`, { width: 360 });
  check('and its page draws', pageAlone.ok && pageProblems(pageAlone).length === 0);

  /* ---------------------------------------------------------------- only axHub; uninstalling leaves nothing */
  const keys = await c.keysOf(OWNER);
  check('everything it keeps is in its own tables and settings on axHub', keys.length > 0 && keys.every((k) => k.startsWith('tables/notices/') || k.startsWith('tables/state/') || k.startsWith('settings')), keys.slice(0, 5));
  const un = await c.loader.uninstall(ID);
  const lo = await c.loader.leftovers(ID);
  check('uninstalling removes its commands, its icon and every row it saved', un.ok && lo.clean && !shell.commands(ID).length && !(await shell.desktop()).tiles.some((t: any) => t.id === ID) && !(await c.keysOf(OWNER)).length, lo);
  await build(c, 'After', ['building', 'failed']);
  check('once gone it hears nothing', !(await c.keysOf(OWNER)).length);

  console.log(`phone-connect: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

/** The plugin's own context, for the parts a clock runs (they take it, not a command's arguments). */
function ctxOf(c: any): any {
  const table = (id: string) => ({
    get: (row: string) => c.own.value(`tables/${id}/${row}.json`, null),
    put: (row: string, data: unknown) => c.own.set(`tables/${id}/${row}.json`, data),
    delete: (row: string) => c.own.delete(`tables/${id}/${row}.json`),
    rows: async () => (await c.own.list({ prefix: `tables/${id}/` })).items.map((i: any) => i.path.slice(`tables/${id}/`.length).replace(/\.json$/, '')),
  });
  return {
    id: ID, engines: c.shell.engines, table,
    settings: { get: async (key: string) => (await c.run(`${ID}.settings`, { quiet: true })).settings.find((x: any) => x.key === key)?.value, all: async () => Object.fromEntries((await c.run(`${ID}.settings`, { quiet: true })).settings.map((x: any) => [x.key, x.value])) },
    run: (command: string, args?: Record<string, unknown>) => c.shell.run(command, args), on: () => () => undefined, emit: () => undefined,
  };
}

/** One build through the real Build Studio, moved by the pipeline's reports: what the plugin hears is the real event. */
async function build(c: any, title: string, statuses: string[]): Promise<string> {
  const plan = await c.run('build-studio.plan.add', { title, steps: ['one'], by: 'test' });
  const id = plan.plan.id;
  await c.run('build-studio.queue', { id, by: 'test' });
  await c.run('build-studio.pipeline.hello', { adapter: 'pipeline', label: 'Pipeline', state: 'working' });
  const epoch = (await c.run('build-studio.pipeline.status')).driver.epoch;
  for (const status of statuses) await c.run('build-studio.pipeline.report', { report: { id, status, epoch, ...(status === 'landed' ? { merged: { sha: 'abc', at: new Date().toISOString() } } : {}) }, by: 'pipeline' });
  await c.settle();
  return id;
}

const mode = proc.argv[2];
(mode === 'serve' ? serve(Number(proc.argv[3]) || 0) : mode === 'shots' ? shots(proc.argv[3] || '/tmp/phone-connect-shots') : main()).catch((e: unknown) => { console.error(e); proc.exit(1); });
