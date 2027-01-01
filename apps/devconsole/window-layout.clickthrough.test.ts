/**
 * Click-through of where the pieces of a window go and of each person's own title bar, in a real browser.
 *
 *   AXF_PLAYWRIGHT=<a playwright-core folder> npx -y tsx apps/devconsole/window-layout.clickthrough.test.ts [--shots <dir>] [--must-run]
 *
 * Part 1, the one layout engine in every window (desktop-layout@1, desk/windows.mjs, desk/toolbar.mjs):
 *   - the desktop is laid out as before: nav on the left, the menu bar shown, the toolbar on top
 *   - the same app's toolbar on top, at the bottom (the layout setting), on the left and on the right (his layout
 *     rules), live, with no reload: the bar is the same element, with what is half typed in its search box and the caret
 *   - switching skins moves nothing and loses no half-typed field
 *   - an app whose manifest keeps its toolbar where it is keeps it there, whatever the rules say, and says why
 *   - his own edit (edit mode, by voice) wins over a rule
 *   - a window as narrow as a phone gets a side toolbar on top
 * Part 2, his own title bar (desktop-titlebar-edits@1, desk/titlebar-settings.mjs, desk/app-settings.mjs):
 *   - every app's settings page has a Title bar section listing the bar's slots
 *   - Hide and Add (the framework's drop-down) change the open window's bar at once, in place (the bar is not made again)
 *   - two apps keep different title bars
 *   - his change stays after a reload, and Back to the app's own puts it back
 *   - by voice
 *   - on a phone, with every piece added, Close, Minimize and Maximize are all there and nothing covers them
 *
 * The stage is the real host and the real page (`server/host.ts`, `index.html`, `main.mjs` with its parts, the
 * framework's stylesheet and look) on a store kept in memory. With no Playwright it says so and ends 0 (`SKIPPED`),
 * unless `--must-run`.
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createAppRegistry } from '../../framework/core/amberx-apps';
import { EDIT_COMMANDS, createAppEdit } from '../../framework/core/amberx-edit';
import { createPluginLoader } from '../../framework/core/amberx-plugin-loader';
import { createAppSettings } from '../../framework/core/amberx-settings';
import { SHELL_STORE_OWNER, createAmberxShell, type ShellStore } from '../../framework/core/amberx-shell';
import { createSkinPreview } from '../../framework/core/amberx-skins';
import { TITLE_BAR_EDITS_DOC } from '../../framework/core/desktop-titlebar';
import { toolbarView } from '../../framework/core/desktop-toolbar';
import { createSettingsPages, type SettingsOwner } from '../../framework/core/settings-page';
import { loadHostFiles } from './server/files';
import { HOST_DOMAIN, HOST_ENV, createHost, wallSign } from './server/host';
import { pluginSource } from './server/plugins';

const argv = process.argv.slice(2);
const arg = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : ''; };
const MUST = argv.includes('--must-run');
const SHOTS = arg('--shots');
const require = createRequire(import.meta.url);
let pw: any = null;
for (const name of [process.env.AXF_PLAYWRIGHT, 'playwright-core', 'playwright'].filter(Boolean)) { try { const m = require(name as string); if (m?.chromium) { pw = m; break; } } catch { /* the next one */ } }
if (!pw) { console.log('SKIPPED: no Playwright on this machine (set AXF_PLAYWRIGHT to a playwright-core folder).'); process.exit(MUST ? 1 : 0); }

let failed = 0; let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') { if (ok) { passed++; return; } failed++; console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`); }

/* ------------------------------------------------------------------ the stage */

const files = loadHostFiles();
const SECRET = 'window-layout-stage-secret-0123456789abcdef0123';
const env: Record<string, string> = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'window-layout' };
const data = new Map<string, unknown>();
const store = (owner: string): ShellStore => ({
  value: async (rel, fallback = null) => (data.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${owner}|${rel}`))) : fallback),
  set: async (rel, v) => { data.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
  delete: async (rel) => { data.delete(`${owner}|${rel}`); },
  list: async (q: { prefix?: string } = {}) => ({ items: [...data.keys()].filter((k) => k.startsWith(`${owner}|${q.prefix ?? ''}`)).map((k) => ({ path: k.slice(owner.length + 1) })) }),
});
const shell = createAmberxShell({ store });
const appSettings = createAppSettings({ shell, desktop: true, assets: files.assets, store });
const owners: SettingsOwner[] = [];
let skins: ReturnType<typeof createSkinPreview> | null = null;
const settings = createSettingsPages({ shell, settings: appSettings, skins: () => skins, owners: () => owners, store, tips: { who: 'owner', policy: { get: async () => 'off' as const } }, widgets: { own: () => [] } });
skins = createSkinPreview({ shell, assets: files.assets, store });

/** An app whose screen hands over a toolbar: a search box and a button (desktop-toolbar@1). */
const searched: Record<string, string[]> = {};
function toolApp(id: string, label: string, icon: string, more: Record<string, unknown> = {}) {
  searched[id] = [];
  shell.install({
    id, label, icon, kind: 'app', ...more,
    commands: [
      { id: 'screen', label: `${label} screen`, run: () => ({ kind: 'none', toolbar: toolbarView({ id: 'main', label: `${label} tools`, address: `view:amberx-desktop/panel:${id}`, groups: [{ id: 'find', label: 'Find', tools: [{ id: 'search', kind: 'search', label: `Search ${label}`, command: `${id}.find` }] }, { id: 'make', label: 'Make', tools: [{ id: 'new', kind: 'button', label: 'New', icon: 'plus', command: `${id}.new` }] }] }, { place: 'top' }) }) },
      { id: 'find', label: `Find in ${label}`, run: (a: { text?: string }) => { searched[id].push(String(a.text ?? '')); return {}; } },
      { id: 'new', label: `New ${label} item`, run: () => ({}) },
    ],
  } as never);
  owners.push({ id, label, kind: 'app', manifest: { noSettings: `${label} has nothing to choose.` } });
}
toolApp('notes', 'Notes', 'layers');
// Forecast keeps its toolbar where it ships it (its manifest says so, with the reason)
toolApp('forecast', 'Forecast', 'home', { layout: { keep: [{ piece: 'toolbar', reason: 'The forecast strip reads left to right under the map.' }] } });

// an app installed from its manifest, with its nav: edit mode can move its nav (his own edit)
const apps = createAppRegistry({ shell, catalog: files.apps, loader: createPluginLoader({ shell, source: pluginSource(files.plugins) }) });
const edit = createAppEdit({ shell, apps, settings: appSettings, store });
const shipped = files.apps[0];
const installedShipped = await apps.install(shipped);

/** The layout setting and his layout rules, as the host hands them to the page. */
let layoutNow: { setting?: string; rules?: unknown[] } = {};
const host = createHost({ shell, apps, settings, skins, edit, env: (n) => env[n], page: files.page, assets: files.assets, layout: () => layoutNow });
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const now = Math.floor(Date.now() / 1000);
  const headers = { ...Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v])), host: HOST_DOMAIN, ...(req.headers.origin ? { origin: `https://${HOST_DOMAIN}` } : {}), 'x-auth-via': 'session', 'x-auth-user': 'brett', 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, 'brett', 'admin', '*', HOST_DOMAIN, now) };
  const r = await host.handle({ method: req.method ?? 'GET', url: req.url || '/', headers, body });
  res.writeHead(r.status, r.headers).end(r.body);
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
const run = (command: string, args: Record<string, unknown> = {}) => shell.run(command, args);
/** The layout setting or rules changed: the next command anyone runs is seen by the page, which follows live. */
const relayout = async (next: typeof layoutNow) => { layoutNow = next; await run('amberx.titlebar.edits'); };

/* ------------------------------------------------------------------ the browser */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch();
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const shot = async (page: any, name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

async function until(page: any, fn: string | ((a: any) => unknown), arg: unknown = null, ms = 6000): Promise<boolean> {
  const f = typeof fn === 'string' ? new Function('arg', `return (${fn})(arg)`) : fn;
  try { await page.waitForFunction(f as never, arg, { timeout: ms }); return true; } catch { return false; }
}
/** One window as the page drew it: the engine's stamps, its toolbar and search box, its title bar's pieces. */
const win = (page: any, key: string) => page.evaluate((k: string) => {
  const f = document.querySelector(`[data-axf-window-key="${k}"]`) as HTMLElement | null;
  if (!f) return null;
  const a = (n: string) => f.getAttribute(n);
  const frame = f.querySelector('.amberx-toolframe') as HTMLElement | null;
  const bar = f.querySelector('.amberx-toolbar') as HTMLElement | null;
  const input = bar?.querySelector('input[role="searchbox"]') as HTMLInputElement | null;
  const title = f.querySelector(':scope > .fx-titlebar') as HTMLElement | null;
  const shownNode = (n: Element | null) => !!n && getComputedStyle(n).display !== 'none' && (n as HTMLElement).getBoundingClientRect().width > 0;
  const kids = frame ? [...frame.children].map((n) => (n === bar ? 'bar' : 'screen')) : [];
  return {
    layout: a('data-axf-layout'), size: a('data-axf-layout-size'), nav: a('data-axf-nav-side'), toolbar: a('data-axf-toolbar-place'), menubar: a('data-axf-menubar'), from: a('data-axf-layout-from'),
    framePlace: frame?.getAttribute('data-place') ?? null, barPlace: bar?.getAttribute('data-place') ?? null, order: kids.join(','), barColumn: bar ? getComputedStyle(bar).flexDirection : '',
    frameRow: frame ? getComputedStyle(frame).flexDirection : '', marked: (bar as any)?.__mark ?? null, typed: input?.value ?? null, focused: !!input && document.activeElement === input,
    caret: input ? [input.selectionStart, input.selectionEnd] : null,
    titleMark: (title as any)?.__mark ?? null,
    pieces: title ? [...title.querySelectorAll('[data-axf-titlebar-piece]')].filter((n) => shownNode(n)).map((n) => n.getAttribute('data-axf-titlebar-piece')) : [],
    buttons: title ? [...title.querySelectorAll('[data-axf-window-button]')].map((b) => { const r = (b as HTMLElement).getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { id: b.getAttribute('data-axf-window-button'), w: Math.round(r.width), h: Math.round(r.height), inside: r.left >= f.getBoundingClientRect().left - 1 && r.right <= f.getBoundingClientRect().right + 1, hit: !!at && (at === b || b.contains(at)) }; }) : [],
  };
}, key);
const mark = (page: any, key: string, what: 'bar' | 'title') => page.evaluate(([k, w]: string[]) => { const f = document.querySelector(`[data-axf-window-key="${k}"]`); const n = f?.querySelector(w === 'bar' ? '.amberx-toolbar' : ':scope > .fx-titlebar'); if (n) (n as any).__mark = `${w}-${k}`; return !!n; }, [key, what]);
const waitStamp = (page: any, key: string, attr: string, value: string) => until(page, `(a) => document.querySelector('[data-axf-window-key="' + a.k + '"]')?.getAttribute(a.n) === a.v`, { k: key, n: attr, v: value });
const section = (page: any, app: string) => page.evaluate((a: string) => {
  const s = document.querySelector(`[data-axf-titlebar-settings="${a}"]`);
  if (!s) return null;
  return { rows: [...s.querySelectorAll('[data-axf-titlebar-row]')].map((r) => `${r.getAttribute('data-axf-titlebar-slot')}:${r.getAttribute('data-axf-titlebar-row')}${r.getAttribute('data-axf-hidden') ? '(hidden)' : ''}`), reset: !!s.querySelector('[data-axf-target$="/button:titlebar-reset"]') };
}, app);

async function desktop() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: false });
  // (tsx names the functions it hands the page with a helper the page does not have)
  await ctx.addInitScript({ content: 'globalThis.__name = (f) => f;' });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.message));
  await run('amberx.open', { app: 'notes' });
  await page.goto(base, { waitUntil: 'load' });
  check('the notes window opens', await until(page, () => !!document.querySelector('[data-axf-window-key="notes"] .amberx-toolbar')), errors);

  /* ---- part 1: laid out as before ---- */
  let n = await win(page, 'notes');
  check('laid out as before: nav on the left, the menu bar shown, the toolbar on top, by the default layout', n?.layout === 'axhub-console' && n.nav === 'left' && n.menubar === 'shown' && n.toolbar === 'top' && n.framePlace === 'top' && n.order === 'bar,screen', n);
  await mark(page, 'notes', 'bar');
  const box = page.locator('[data-axf-window-key="notes"] .amberx-toolbar input[role="searchbox"]');
  await box.click();
  await box.type('half typ');
  await page.keyboard.press('ArrowLeft');
  await sleep(500);
  n = await win(page, 'notes');
  check('a half-typed search is in the box, with the caret where it was left', n.typed === 'half typ' && n.focused && n.caret?.[0] === 7, n);
  await shot(page, 'wide-top');

  // switching skins moves nothing and loses nothing
  const before = n;
  for (const skin of ['neon', 'harbor', 'default']) {
    const r = await run('amberx.appearance.skin', { skin });
    if (r.ok === false) { check(`skin ${skin} can be worn`, false, r); continue; }
    await until(page, (s: string) => document.documentElement.getAttribute('data-fx-skin') === s || s === 'default', skin);
    await sleep(400);
    const now = await win(page, 'notes');
    check(`switching to the ${skin} skin moves nothing`, now.nav === before.nav && now.toolbar === before.toolbar && now.menubar === before.menubar && now.order === before.order && now.layout === before.layout, { before, now });
    check(`and loses no half-typed field (${skin})`, now.marked === 'bar-notes' && now.typed === 'half typ' && now.focused && now.caret?.[0] === 7, now);
  }

  // the same app's toolbar in every place, live
  await relayout({ setting: 'canvas-studio' });
  check('the layout setting moves the toolbar to the bottom, live', await waitStamp(page, 'notes', 'data-axf-toolbar-place', 'bottom'));
  n = await win(page, 'notes');
  check('at the bottom: the bar comes after the screen, the same bar with the same words', n.framePlace === 'bottom' && n.order === 'screen,bar' && n.marked === 'bar-notes' && n.typed === 'half typ', n);
  await shot(page, 'wide-bottom');
  await relayout({ rules: [{ id: 'bar-left', text: 'Put the toolbar on the left', set: { toolbarPosition: 'left' } }] });
  check('a layout rule puts the toolbar on the left, live', await waitStamp(page, 'notes', 'data-axf-toolbar-place', 'left'));
  n = await win(page, 'notes');
  check('on the left: a column beside the screen, the same bar with the same words', n.framePlace === 'left' && n.order === 'bar,screen' && n.frameRow === 'row' && n.barColumn === 'column' && n.marked === 'bar-notes' && n.typed === 'half typ' && n.from.includes('toolbarPosition:rule'), n);
  await shot(page, 'wide-left');
  await relayout({ rules: [{ id: 'bar-left', set: { toolbarPosition: 'left' } }, { id: 'bar-right', text: 'No, on the right', set: { toolbarPosition: 'right' } }] });
  check('the later of two rules that go against each other wins: on the right', await waitStamp(page, 'notes', 'data-axf-toolbar-place', 'right'));
  n = await win(page, 'notes');
  check('on the right: after the screen, the same bar with the same words', n.framePlace === 'right' && n.order === 'screen,bar' && n.marked === 'bar-notes' && n.typed === 'half typ', n);
  await shot(page, 'wide-right');

  // an app that keeps its toolbar where it is
  await run('amberx.open', { app: 'forecast' });
  check('forecast opens', await until(page, () => !!document.querySelector('[data-axf-window-key="forecast"] .amberx-toolbar')));
  const fc = await win(page, 'forecast');
  check('an app whose manifest keeps its toolbar keeps it on top, whatever the rules say, and says why', fc.toolbar === 'top' && fc.framePlace === 'top' && fc.from.includes('toolbarPosition:keep'), fc);
  n = await win(page, 'notes');
  check('while the rule still moves the other app\'s', n.toolbar === 'right', n);

  // his own edit wins over a rule
  if (installedShipped?.ok !== false) {
    await relayout({ rules: [{ id: 'nav-top', text: 'Navigation on top', set: { nav: 'top' } }] });
    await run('amberx.open', { app: shipped.id });
    check('the app with a nav opens, its nav on top by the rule', await waitStamp(page, shipped.id, 'data-axf-nav-side', 'top'));
    const view0 = JSON.parse((await host.handle({ method: 'GET', url: '/api/shell', headers: { host: HOST_DOMAIN, 'x-auth-via': 'session', 'x-auth-user': 'brett', 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, 'brett', 'admin', '*', HOST_DOMAIN, Math.floor(Date.now() / 1000)) }, body: '' })).body);
    await run(view0.edit.toggle.command, view0.edit.toggle.args);
    const moved = await shell.voice('put the navigation on the right');
    // edit mode off again (its toggle says which way it flips now)
    const view1 = JSON.parse((await host.handle({ method: 'GET', url: '/api/shell', headers: { host: HOST_DOMAIN, 'x-auth-via': 'session', 'x-auth-user': 'brett', 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, 'brett', 'admin', '*', HOST_DOMAIN, Math.floor(Date.now() / 1000)) }, body: '' })).body);
    if (view1.edit?.on) await run(view1.edit.toggle.command, view1.edit.toggle.args);
    check('by voice in edit mode: "put the navigation on the right"', moved.ok && moved.command === `amberx.${EDIT_COMMANDS.nav}`, moved);
    check('his own edit wins over the rule', await waitStamp(page, shipped.id, 'data-axf-nav-side', 'right'));
    const sh = await win(page, shipped.id);
    check('and the window says it was his', sh.from.includes('nav:edit'), sh);
    await shot(page, 'wide-edit-wins');
    await run('amberx.window.close', { window: shipped.id });
  } else check('the app with a nav installs', false, installedShipped);
  await relayout({});
  const again = await waitStamp(page, 'notes', 'data-axf-nav-side', 'left');
  check('with no rules and the default layout, it is laid out as before again', again && (await win(page, 'notes'))?.toolbar === 'top', await win(page, 'notes'));

  /* ---- part 2: his own title bar ---- */
  await run('amberx.window.show', { window: 'notes' });
  await run('amberx.settings.open', { app: 'notes' });
  check('the settings page of Notes has its Title bar section', await until(page, () => !!document.querySelector('[data-axf-titlebar-settings="notes"]')));
  let s = await section(page, 'notes');
  check('it lists what is in each slot, left to right', s?.rows.join(' ') === 'left:logo-name right:clock right:account right:gear' && !s.reset, s);
  await mark(page, 'notes', 'title');
  n = await win(page, 'notes');
  check('the clock is in the Notes bar', n.pieces.includes('clock'), n.pieces);
  await page.locator('[data-axf-titlebar-settings="notes"] [data-axf-target$="/button:titlebar-clock-hide"]').click();
  check('Hide takes the clock out of the open window\'s bar at once', await until(page, () => ![...document.querySelectorAll('[data-axf-window-key="notes"] > .fx-titlebar [data-axf-titlebar-piece="clock"]')].some((x) => getComputedStyle(x).display !== 'none' && (x as HTMLElement).getBoundingClientRect().width > 0)));
  s = await section(page, 'notes');
  check('the section says it is hidden, with Show, and Back to the app\'s own', s.rows.includes('right:clock(hidden)') && s.reset && await page.locator('[data-axf-target$="/button:titlebar-clock-show"]').count() === 1, s);
  // Add, through the framework's drop-down
  await page.locator('[data-axf-titlebar-settings="notes"] [data-axf-target$="/button:titlebar-add"]').click();
  await page.locator('[role="option"]', { hasText: 'Count' }).first().click();
  check('Add puts the count in the open window\'s bar', await until(page, () => !!document.querySelector('[data-axf-window-key="notes"] > .fx-titlebar [data-axf-titlebar-piece="count"]')));
  n = await win(page, 'notes');
  check('in place: the bar is the same element, not made again', n.titleMark === 'title-notes', n);
  await shot(page, 'wide-titlebar-section');
  const kept = data.get(`${SHELL_STORE_OWNER}|${TITLE_BAR_EDITS_DOC}`) as { apps?: Record<string, unknown[]> } | undefined;
  check('kept on axHub, in the person\'s own store', kept?.apps?.notes?.length === 2, kept);

  // two apps keep different bars
  const f2 = await win(page, 'forecast');
  check('Forecast keeps its own bar: its clock, no count', f2.pieces.includes('clock') && !f2.pieces.includes('count'), f2.pieces);

  // after a reload
  await page.reload({ waitUntil: 'load' });
  check('after a reload the Notes window comes back', await until(page, () => !!document.querySelector('[data-axf-window-key="notes"] > .fx-titlebar')));
  await sleep(300);
  n = await win(page, 'notes');
  check('his own change stays after a reload', n.pieces.includes('count') && !n.pieces.includes('clock'), n.pieces);
  if (!(await section(page, 'notes'))) await run('amberx.settings.open', { app: 'notes' });
  await until(page, () => !!document.querySelector('[data-axf-titlebar-settings="notes"] [data-axf-target$="/button:titlebar-reset"]'));
  await page.locator('[data-axf-titlebar-settings="notes"] [data-axf-target$="/button:titlebar-reset"]').click();
  check('Back to the app\'s own puts the clock back and takes the count off', await until(page, () => { const t = document.querySelector('[data-axf-window-key="notes"] > .fx-titlebar'); return !!t?.querySelector('[data-axf-titlebar-piece="clock"]') && !t.querySelector('[data-axf-titlebar-piece="count"]'); }));
  s = await section(page, 'notes');
  check('and the section says it is the app\'s own again', s && !s.reset && s.rows.join(' ') === 'left:logo-name right:clock right:account right:gear', s);

  // by voice
  const v = await shell.voice('add the progress to the notes title bar');
  check('by voice: "add the progress to the notes title bar"', v.ok, v);
  check('and the open window follows', await until(page, () => !!document.querySelector('[data-axf-window-key="notes"] > .fx-titlebar [data-axf-titlebar-piece="progress"]')));
  await run('amberx.titlebar.reset', { app: 'notes' });
  await run('amberx.settings.close', { app: 'notes' }).catch(() => null);
  check('no error on the page', errors.length === 0, errors);
  await ctx.close();
}

async function phone() {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  // (tsx names the functions it hands the page with a helper the page does not have)
  await ctx.addInitScript({ content: 'globalThis.__name = (f) => f;' });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.message));
  await relayout({ rules: [{ id: 'bar-right', set: { toolbarPosition: 'right' } }] });
  await run('amberx.open', { app: 'notes' });
  await page.goto(base, { waitUntil: 'load' });
  check('[phone] the notes window opens', await until(page, () => !!document.querySelector('[data-axf-window-key="notes"] .amberx-toolbar')), errors);
  const n = await win(page, 'notes');
  check('[phone] a side toolbar goes on top in a window as narrow as a phone, and the nav is a strip', n.size === 'narrow' && n.toolbar === 'top' && n.nav === 'top' && n.from.includes('toolbarPosition:rule+fit'), n);
  // every piece there is to add
  const offers: unknown[] = ['logo-name', 'title', 'badge', 'count', 'progress', 'clock', 'account', 'gear',
    { kind: 'search', label: 'Search', command: 'notes.find' }, { kind: 'button', id: 'btn-new', label: 'New Notes item', command: 'notes.new' },
    { kind: 'menu', label: 'Notes', items: [{ id: 'new', label: 'New Notes item', command: 'notes.new' }, { id: 'find', label: 'Find in Notes', command: 'notes.find' }] }];
  for (const [i, piece] of offers.entries()) await run('amberx.titlebar.add', { app: 'notes', piece, slot: (['left', 'middle', 'right'] as const)[i % 3] });
  await until(page, () => !!document.querySelector('[data-axf-window-key="notes"] > .fx-titlebar [data-axf-titlebar-piece="progress"]'));
  await sleep(500);
  const all = await win(page, 'notes');
  check('[phone] with every piece added, Close, Minimize and Maximize are all there, inside the window, and nothing covers them', all.buttons.length === 3 && all.buttons.every((b) => b.inside && b.hit && b.w >= 40 && b.h >= 40), all.buttons);
  await shot(page, 'phone-every-piece');
  await run('amberx.titlebar.reset', { app: 'notes' });
  await relayout({});
  check('[phone] no error on the page', errors.length === 0, errors);
  await ctx.close();
}

try {
  await desktop();
  await phone();
} finally {
  await browser.close();
  server.close();
}
console.log(`window-layout click-through: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
