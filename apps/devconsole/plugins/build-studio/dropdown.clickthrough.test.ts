/**
 * Click-through of Build Studio's drop-downs while live updates come in, in a real browser: a computer (1440x900, a
 * mouse) and a phone the size of a Galaxy S26 Ultra (412x915, a finger).
 *
 *   AXF_PLAYWRIGHT=<a playwright-core folder> npx -y tsx apps/devconsole/plugins/build-studio/dropdown.clickthrough.test.ts [--shots <dir>] [--only computer|phone] [--must-run]
 *
 * The bug it is here for (Brett, Dec 30 2026): any drop-down pressed in Build Studio stayed open for about a second,
 * then closed on its own. The desktop's page drew itself again every two seconds, whether anything had changed or
 * not, and a draw makes every field again: the open list's field was gone, so the list closed.
 *
 * The stage is the real host and the real page (`server/host.ts`, `index.html`, `main.mjs` with its parts, the
 * framework's drop-down and stylesheet) with the real Build Studio plugin, on the store on axHub in memory. A live
 * update is a command run on the shell by somebody else (`by: 'pipeline'`), the way the pipeline, another device,
 * voice, REST and MCP change things: the page hears it and draws again by itself. Nothing of the live console is
 * touched. With no Playwright on the machine it says so and ends 0 (`SKIPPED`), unless `--must-run`.
 *
 * Fails when:
 *   - the page draws itself again while nothing changed (it did, every two seconds)
 *   - a drop-down that is open closes while live updates come in, moves, changes what is picked or the row it is
 *     on, or the live updates do not come in while it is open: the New plan form's Type, an open plan's Priority
 *     (a field that saves by itself), an open step's Model, the Archive's Kind (a toolbar's drop-down)
 *   - a pick made after the updates is not what is sent (the form's Add, the field's own save, the toolbar's filter)
 *   - an open drop-down does not close on a pick, a press outside it, Escape or Back
 *   - a list whose field is gone after an update (its plan was archived by somebody else) stays on the screen
 *   - the navigation's drop-down or a row's menu closes or moves while live updates come in, or holds them back
 *   - an opened plan or an opened step closes with a live update
 *   - what is being typed in a field, its caret or selection, or the keyboard's place is lost with a live update
 *   - the page's scroll position jumps with a live update
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import { createRequire } from 'node:module';
import { createAppSettings } from '../../../../framework/core/amberx-settings';
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader } from '../../../../framework/core/amberx-plugin-loader';
import { createAppRegistry } from '../../../../framework/core/amberx-apps';
import { createSkinPreview } from '../../../../framework/core/amberx-skins';
import { createSettingsPages } from '../../../../framework/core/settings-page';
import { loadHostFiles, readPluginFolders } from '../../server/files';
import { HOST_DOMAIN, HOST_ENV, createHost, wallSign } from '../../server/host';
import { pluginSource } from '../../server/plugins';

const argv = process.argv.slice(2);
const arg = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : ''; };
const MUST = argv.includes('--must-run');
const SHOTS = arg('--shots');
const ONLY = arg('--only');
const require = createRequire(import.meta.url);
let pw: any = null;
for (const name of [process.env.AXF_PLAYWRIGHT, 'playwright-core', 'playwright'].filter(Boolean)) { try { const m = require(name as string); if (m?.chromium) { pw = m; break; } } catch { /* the next one */ } }
if (!pw) { console.log('SKIPPED: no Playwright on this machine (set AXF_PLAYWRIGHT to a playwright-core folder).'); process.exit(MUST ? 1 : 0); }

let failed = 0; let passed = 0;
let TAG = '';
function check(name: string, ok: unknown, detail: unknown = '') { if (ok) { passed++; return; } failed++; console.error(`FAIL ${TAG}: ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)}` : ''}`); }

const here = path.dirname(url.fileURLToPath(import.meta.url));
const ID = 'build-studio';
const PAGE = 'view:amberx-desktop/panel:devconsole/tab:page=build-studio';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** How many live updates come in while a thing is open. */
const UPDATES = 3;

/* ------------------------------------------------------------------ the stage: the real host, page and plugin */

const files = loadHostFiles();
const SECRET = 'dropdown-stage-secret-0123456789abcdef0123456789';
const env: Record<string, string> = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'dropdown' };
const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../framework/core/data-store.${'mjs'}`);
const appManifest = JSON.parse(fs.readFileSync(path.resolve(here, '../../app.manifest.json'), 'utf8'));
const folders = readPluginFolders(path.resolve(here, '..')).filter((f: any) => f.folder !== 'rules');

async function stage() {
  const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const store = (owner: string) => ownerStore(data, owner);
  const shell = createAmberxShell({ store });
  const loader = createPluginLoader({ shell, source: pluginSource(folders), store });
  const apps = createAppRegistry({ shell, catalog: [appManifest], loader, store });
  await apps.restore();
  let skins: any = null;
  const settings = createSettingsPages({ shell, settings: createAppSettings({ shell, desktop: true, assets: files.assets, store }), skins: () => skins, owners: () => [], store, widgets: { own: () => [] } });
  skins = createSkinPreview({ shell, assets: files.assets, store });
  const host = createHost({ shell, apps, settings, skins, env: (n) => env[n], page: files.page, assets: files.assets });
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const now = Math.floor(Date.now() / 1000);
    const headers = { ...Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v])), host: HOST_DOMAIN, ...(req.headers.origin ? { origin: `https://${HOST_DOMAIN}` } : {}), 'x-auth-via': 'session', 'x-auth-user': 'brett', 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, 'brett', 'admin', '*', HOST_DOMAIN, now) };
    const r = await host.handle({ method: req.method ?? 'GET', url: req.url || '/', headers, body });
    res.writeHead(r.status, r.headers).end(r.body);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const run = async (command: string, args: Record<string, unknown> = {}) => { const r: any = await shell.run(`${ID}.${command}`, args); if (!r.ok) throw new Error(`${command}: ${r.message}`); return r; };
  return { shell, run, base: `http://127.0.0.1:${(server.address() as any).port}`, close: () => new Promise((ok) => { server.closeAllConnections?.(); server.close(ok); }) };
}

/* ------------------------------------------------------------------ the browser */

const VIEWPORTS = [
  { id: 'computer', width: 1440, height: 900, touch: false, how: 'a mouse' },
  { id: 'phone', width: 412, height: 915, touch: true, how: 'a finger' },
] as const;
const browser = await pw.chromium.launch();
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

for (const vp of VIEWPORTS) {
  if (ONLY && ONLY !== vp.id) continue;
  TAG = `${vp.id}, ${vp.how}`;
  const st = await stage();
  const { run } = st;
  // this Build Studio drives the builds (else every field says the old one does), and there is something to look at
  await run('driver.take', { snapshot: { state: { items: [], pipeline: { id: 'none', state: 'off' } } }, confirm: true, by: 'test' });
  const plans: any[] = [];
  for (let i = 1; i <= 14; i++) plans.push((await run('plan.add', { title: `Plan number ${i}`, type: 'feature', by: 'test' })).plan);
  const first = plans[0];
  const steps: any[] = [];
  for (const t of ['Draw it', 'Test it']) steps.push((await run('step.add', { id: first.id, title: t, by: 'test' })).step);
  await run('open');

  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.touch, deviceScaleFactor: vp.touch ? 2 : 1 });
  // (tsx names the functions it hands to the page with a helper the page does not have)
  await context.addInitScript('globalThis.__name = (f) => f;');
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.message));
  const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}-${vp.id}.jpg`), type: 'jpeg', quality: 72 }); };
  await page.goto(`${st.base}/`);
  await page.waitForSelector(`[data-axf-page="${ID}"]`, { timeout: 20000 });
  await sleep(800);
  // every draw makes the windows again: counted where they are put
  await page.evaluate(() => { (window as any).__draws = 0; new MutationObserver(() => { (window as any).__draws += 1; }).observe(document.getElementById('amberx-windows')!, { childList: true }); });
  const draws = () => page.evaluate(() => (window as any).__draws as number);
  const at = (address: string) => page.locator(`[data-axf-target="${address}"]`).first();
  const press = async (loc: any) => {
    await loc.scrollIntoViewIfNeeded();
    const b = await loc.boundingBox();
    if (vp.touch) await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2); else await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await sleep(250);
  };
  const pressAt = async (x: number, y: number) => { if (vp.touch) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y); await sleep(250); };
  const hasText = (text: string) => page.evaluate((t: string) => (document.querySelector('#amberx-windows') as HTMLElement).innerText.includes(t), text);
  /** A change made by somebody else; answers once the page shows it (it hears it by itself). */
  let n = 0;
  const liveUpdate = async (target = plans[1]): Promise<{ came: boolean; word: string }> => {
    const word = `Live update ${++n}`;
    await run('plan.edit', { id: target.id, patch: { title: word }, by: 'pipeline' });
    for (let i = 0; i < 40; i++) { if (await hasText(word)) return { came: true, word }; await sleep(150); }
    return { came: false, word };
  };

  /* ---------------------------------------------------------------- nothing changed: nothing is drawn again */

  const before = await draws();
  await sleep(5200);
  check('with nothing changed the page is not drawn again (it was, every two seconds)', (await draws()) === before, `${(await draws()) - before} draws in 5 seconds`);

  /* ---------------------------------------------------------------- a drop-down stays open while live updates come in */

  /** The open drop-down as it is now: its list (marked, so the same one is known again), where it is, what is picked. */
  const openList = (address: string, mark = '') => page.evaluate(([a, m]: string[]) => {
    const panel = document.querySelector('[data-axf-dropdown-panel]') as HTMLElement | null;
    const field = [...document.querySelectorAll('[data-axf-target]')].find((x) => x.getAttribute('data-axf-target') === a) as HTMLElement | undefined;
    if (!panel || !field) return { open: false, field: !!field };
    if (m) (panel as any).__mark = m;
    const r = panel.getBoundingClientRect(); const f = field.getBoundingClientRect();
    const on = panel.querySelector('[role="option"].is-active, [role="option"][aria-selected="true"]') as HTMLElement | null;
    return {
      open: true, mark: (panel as any).__mark ?? '', expanded: field.getAttribute('aria-expanded'), value: field.getAttribute('data-value'), words: field.innerText.trim(),
      box: [r.left, r.top, r.width, r.height].map((x) => Math.round(x)), fieldBox: [f.left, f.top].map((x) => Math.round(x)), on: on?.innerText.trim() ?? '',
      options: [...panel.querySelectorAll('[role="option"]')].map((o) => (o as HTMLElement).innerText.trim().split('\n')[0]), panels: document.querySelectorAll('[data-axf-dropdown-panel]').length,
      focusInList: panel.contains(document.activeElement), connected: field.isConnected,
    };
  }, [address, mark]);
  const pickOption = async (label: string) => {
    const opt = page.locator('[data-axf-dropdown-panel] [role="option"]', { hasText: label }).first();
    const b = await opt.boundingBox();
    await pressAt(b.x + b.width / 2, b.y + b.height / 2);
  };
  /** Opens the drop-down at an address, lets live updates come in, and says what was seen. */
  const staysOpen = async (what: string, address: string, target = plans[1]) => {
    await press(at(address));
    const was: any = await openList(address, what);
    check(`${what}: a press opens its list`, was.open && was.expanded === 'true' && was.options.length >= 2, was);
    if (!was.open) return null;
    let all = true;
    for (let i = 1; i <= UPDATES; i++) {
      const up = await liveUpdate(target);
      const now: any = await openList(address);
      check(`${what}: live update ${i} came in while the list was open`, up.came, up.word);
      const same = now.open && now.mark === what && now.panels === 1 && now.expanded === 'true';
      check(`${what}: the list is still open after live update ${i} (the same list, not one opened again)`, same, now);
      check(`${what}: it did not move with live update ${i}`, same && JSON.stringify(now.box) === JSON.stringify(was.box) && JSON.stringify(now.fieldBox) === JSON.stringify(was.fieldBox), { was: was.box, now: now.box });
      check(`${what}: what is picked did not change with live update ${i}`, same && now.value === was.value && now.words === was.words && now.on === was.on && JSON.stringify(now.options) === JSON.stringify(was.options), { was: [was.value, was.words, was.on], now: [now.value, now.words, now.on] });
      all &&= same;
    }
    return all ? was : null;
  };
  const closed = async () => !(await page.evaluate(() => document.querySelectorAll('[data-axf-dropdown-panel], .fx-pick__scrim').length));

  // 1. the New plan form's Type: a field of a form (what is picked is sent with the form's Add)
  const typeAt = `${PAGE}/setting:new-plan-type`;
  let seen: any = await staysOpen('New plan, Type', typeAt);
  await shot('1-new-plan-type-open-after-updates');
  if (seen) {
    const want = seen.options.find((o: string) => /fix/i.test(o)) ?? seen.options[2];
    await pickOption(want);
    check('New plan, Type: a pick closes the list and is what the field says', (await closed()) && (await at(typeAt).innerText()).trim() === want, await at(typeAt).innerText());
    // the pick is what the form sends, also after another update
    await liveUpdate();
    check('New plan, Type: the pick is kept through the next live update', (await at(typeAt).innerText()).trim() === want);
    await at(`${PAGE}/setting:new-plan-title`).fill('Made after the updates');
    await press(page.locator('[data-axf-form="new-plan"] [data-axf-form-send]'));
    await sleep(900);
    const made = (await run('plans', { by: 'test' })).plans.find((p: any) => p.title === 'Made after the updates');
    const picked = seen.options.indexOf(want);
    check('New plan, Type: Add plan sends the type picked after the updates', made && typeof made.type === 'string' && new RegExp(made.type, 'i').test(want), { made: made?.type, want, picked });
    if (made) await run('plan.remove', { id: made.id, confirm: true, by: 'test' }).catch(() => run('archive.add', { id: made.id, by: 'test' }));
    await run('go', { to: 'plans' });
    await sleep(2600);
  }

  // closes on a press outside, Escape and Back, and only then
  for (const [how, close] of [
    ['a press outside it', async () => { const b = await page.locator(`[data-axf-page="${ID}"] .fx-pagenav`).boundingBox(); await pressAt(b.x + b.width - 6, b.y + 4); }],
    ['Escape', async () => { await page.keyboard.press('Escape'); await sleep(200); }],
    ['Back', async () => { await page.evaluate(() => (window as any).axfDesktopBack()); await sleep(200); }],
  ] as const) {
    await press(at(typeAt));
    const open: any = await openList(typeAt);
    await sleep(2600); // longer than it used to live
    const still: any = await openList(typeAt);
    await close();
    check(`an open drop-down stays open by itself, and closes on ${how}`, open.open && still.open && (await closed()), { open: open.open, still: still.open });
  }

  // 2. an open plan's Priority: a field that saves by itself; the plan stays open too
  await press(page.locator(`[data-axf-row="${first.id}"] [data-fx-row]`).first());
  await page.waitForSelector(`[data-axf-detail-of="${first.id}"]`, { timeout: 5000 });
  const prioAt = await page.evaluate((id: string) => [...document.querySelectorAll(`[data-axf-detail-of="${id}"] .fx-pick`)].map((x) => x.getAttribute('data-axf-target')).find((a) => /priority$/.test(a ?? '')) ?? '', first.id);
  check('an open plan has its Priority drop-down', !!prioAt, prioAt);
  seen = prioAt ? await staysOpen('Open plan, Priority', prioAt) : null;
  await shot('2-plan-priority-open-after-updates');
  check('the opened plan is still open after the live updates', (await page.locator(`[data-axf-detail-of="${first.id}"]`).count()) === 1);
  if (seen) {
    await pickOption('P1');
    await sleep(900);
    const p = (await run('plan', { id: first.id, by: 'test' })).plan;
    check('Open plan, Priority: the pick made after the updates is saved, once', (await closed()) && p.priority === 'P1', p.priority);
  }

  // 3. an open step's Model: a drop-down inside an opened row inside an opened row; the step stays open
  const stepRow = page.locator(`[data-axf-detail-of="${first.id}"] [data-axf-row="${steps[0].id}"] [data-fx-row]`).first();
  if (await stepRow.count()) {
    await press(stepRow);
    await page.waitForSelector(`[data-axf-detail-of="${steps[0].id}"]`, { timeout: 5000 });
    const modelAt = await page.evaluate((id: string) => [...document.querySelectorAll(`[data-axf-detail-of="${id}"] .fx-pick`)].map((x) => x.getAttribute('data-axf-target')).find((a) => /model$/.test(a ?? '')) ?? '', steps[0].id);
    check('an open step has its Model drop-down', !!modelAt, modelAt);
    if (modelAt) await staysOpen('Open step, Model', modelAt);
    await page.keyboard.press('Escape'); await sleep(200);
    check('the opened step and its plan are still open after the live updates', (await page.locator(`[data-axf-detail-of="${steps[0].id}"]`).count()) === 1 && (await page.locator(`[data-axf-detail-of="${first.id}"]`).count()) === 1);
  } else check('an open plan lists its steps as rows that open', false);

  // 4. a list whose field is gone after an update closes instead of hanging in the air
  if (prioAt) {
    await press(at(prioAt));
    const open: any = await openList(prioAt);
    await run('archive.add', { id: first.id, reason: 'done elsewhere', by: 'pipeline' });
    for (let i = 0; i < 40 && (await page.locator(`[data-axf-row="${first.id}"]`).count()); i++) await sleep(150);
    await sleep(400);
    check('a drop-down whose field is gone after an update (its plan was archived by somebody else) closes', open.open && (await closed()));
  }

  /* ---------------------------------------------------------------- what is typed, the caret and the scroll */

  const titleAt = `${PAGE}/setting:new-plan-title`;
  await at(titleAt).scrollIntoViewIfNeeded();
  await press(at(titleAt));
  await page.keyboard.type('Half a plan name');
  await page.evaluate((a: string) => { const f = [...document.querySelectorAll('[data-axf-target]')].find((x) => x.getAttribute('data-axf-target') === a) as HTMLInputElement; f.setSelectionRange(5, 6); }, titleAt);
  const typedNow = () => page.evaluate((a: string) => { const f = [...document.querySelectorAll('[data-axf-target]')].find((x) => x.getAttribute('data-axf-target') === a) as HTMLInputElement; return { value: f.value, from: f.selectionStart, to: f.selectionEnd, focus: document.activeElement === f }; }, titleAt);
  for (let i = 1; i <= UPDATES; i++) {
    const up = await liveUpdate();
    const t = await typedNow();
    check(`a field being typed in: live update ${i} came in, and the words, the selection and the keyboard are where they were`, up.came && t.value === 'Half a plan name' && t.from === 5 && t.to === 6 && t.focus, { up, t });
  }
  await page.keyboard.type('the');
  check('typing goes on where the caret was', (await typedNow()).value === 'Half the plan name', await typedNow());
  await at(titleAt).fill('');

  const body = `[data-axf-page="${ID}"] > .fx-page__body`;
  const room = await page.evaluate((sel: string) => { const b = document.querySelector(sel) as HTMLElement; b.scrollTop = 180; return { top: b.scrollTop, can: b.scrollHeight - b.clientHeight }; }, body);
  if (room.top > 0) {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    for (let i = 1; i <= UPDATES; i++) {
      const up = await liveUpdate(plans[2]);
      const top = await page.evaluate((sel: string) => (document.querySelector(sel) as HTMLElement).scrollTop, body);
      check(`the page stays scrolled where it was through live update ${i}`, up.came && top === room.top, { up, top, was: room.top });
    }
    await page.evaluate((sel: string) => { (document.querySelector(sel) as HTMLElement).scrollTop = 0; }, body);
  } else check('the plans are long enough to scroll the page', false, room);

  /* ---------------------------------------------------------------- menus: the navigation's drop-down and a row's menu */

  const menuNow = () => page.evaluate(() => {
    const m = document.querySelector('[data-axf-ctxmenu]') as HTMLElement | null;
    if (!m) return { open: false };
    const r = m.getBoundingClientRect();
    return { open: true, box: [r.left, r.top, r.width, r.height].map((x) => Math.round(x)), items: [...m.querySelectorAll('[role^="menuitem"]')].map((x) => (x as HTMLElement).innerText.trim()), menus: document.querySelectorAll('[data-axf-ctxmenu]').length };
  });
  for (const [what, opener] of [
    ['the navigation\'s Orchestrator drop-down', at(`${PAGE}/toolbar:nav/button:orchestrator`)],
    ['a plan row\'s menu', page.locator(`[data-axf-row="${plans[3].id}"] [aria-haspopup="menu"]`).first()],
  ] as const) {
    await press(opener);
    const was: any = await menuNow();
    check(`${what}: a press opens it`, was.open && was.items.length >= 2, was);
    for (let i = 1; was.open && i <= UPDATES; i++) {
      const up = await liveUpdate(plans[2]);
      const now: any = await menuNow();
      check(`${what}: live update ${i} came in while it was open, and it is still open, where it was, with the same items`, up.came && now.open && now.menus === 1 && JSON.stringify(now.box) === JSON.stringify(was.box) && JSON.stringify(now.items) === JSON.stringify(was.items), { up, was, now });
    }
    if (what.startsWith('the navigation')) await shot('3-nav-menu-open-after-updates');
    await page.keyboard.press('Escape'); await sleep(250);
    check(`${what}: Escape closes it`, !(await menuNow()).open);
  }
  // a row's menu whose row is gone after an update goes with it
  await press(page.locator(`[data-axf-row="${plans[13].id}"] [aria-haspopup="menu"]`).first());
  const hung: any = await menuNow();
  await run('archive.add', { id: plans[13].id, reason: 'done elsewhere', by: 'pipeline' });
  for (let i = 0; i < 40 && (await page.locator(`[data-axf-row="${plans[13].id}"]`).count()); i++) await sleep(150);
  await sleep(300);
  check('a row\'s menu whose row is gone after an update (archived by somebody else) closes', hung.open && !(await menuNow()).open);

  /* ---------------------------------------------------------------- a toolbar's drop-down: the Archive's Kind */

  await run('archive.add', { id: plans[4].id, reason: 'not needed', by: 'test' });
  await run('go', { to: 'archive' });
  const kindAt = `${PAGE}/setting:archive-kind`;
  const hasKind = await page.waitForSelector(`.fx-toolbar [data-axf-target="${kindAt}"][data-axf-dropdown]`, { timeout: 8000 }).then(() => true, () => false);
  check('the Archive has its Kind drop-down in a toolbar', hasKind, kindAt);
  if (hasKind) {
    // (the archive's rows are what shows there: the update is another plan archived by somebody else)
    let k = 5;
    const archiveUpdate = async () => { const p = plans[k++]; await run('archive.add', { id: p.id, reason: 'by the pipeline', by: 'pipeline' }); for (let i = 0; i < 40; i++) { if (await hasText(p.title)) return { came: true, word: p.title }; await sleep(150); } return { came: false, word: p.title }; };
    await press(at(kindAt));
    const was: any = await openList(kindAt, 'Archive, Kind');
    check('Archive, Kind: a press opens its list', was.open, was);
    for (let i = 1; was.open && i <= UPDATES; i++) {
      const up = await archiveUpdate();
      const now: any = await openList(kindAt);
      check(`Archive, Kind: live update ${i} came in, and the list is still open, where it was, with the same pick`, up.came && now.open && now.mark === 'Archive, Kind' && JSON.stringify(now.box) === JSON.stringify(was.box) && now.value === was.value, { up, was: was.box, now });
    }
    await shot('4-archive-kind-open-after-updates');
    if (was.open) {
      // (a choice says how many it has, and the updates changed that: it is picked by its name)
      const name = was.options[1].replace(/\s*\(\d+\)$/, '');
      await pickOption(name);
      await sleep(900);
      check('Archive, Kind: the pick made after the updates filters the archive', (await closed()) && (await at(kindAt).innerText()).trim().startsWith(name) && (await at(kindAt).getAttribute('data-value')) !== '', await at(kindAt).innerText());
    }
  }

  check('no error on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
  await context.close();
  await st.close();
}

await browser.close();
console.log(`build-studio drop-downs, live: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
