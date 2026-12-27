/**
 * Click-through of the desktop's widgets (desktop-widgets@1) in a real browser, at phone and computer width, light
 * and dark: add, move, size, remove, a widget that cannot be read, a plugin that is removed, two people apart.
 *
 *   AXF_PLAYWRIGHT=<a playwright-core folder> npx -y tsx apps/devconsole/widgets.clickthrough.test.ts [--shots <dir>] [--must-run]
 *
 * The stage is the real host and the real page (`server/host.ts`, `index.html`, `main.mjs`, `desktop.css`, the
 * framework's stylesheet and look), one shell per person on a store kept in memory in the shape Postgres keeps it,
 * with a test app (Notes) and a test plugin of it (Forecast) that ship widgets in their manifests: the console itself
 * ships no widget yet. Who is asking is said the way axHub's wall says it (signed headers). Nothing of the live
 * console is touched. With no Playwright on the machine it says so and ends 0 (`SKIPPED`), unless `--must-run`.
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createAppSettings } from '../../framework/core/amberx-settings';
import { createAmberxShell, type ShellStore } from '../../framework/core/amberx-shell';
import { createSkinPreview } from '../../framework/core/amberx-skins';
import { createSettingsPages, type SettingsOwner } from '../../framework/core/settings-page';
import { loadHostFiles } from './server/files';
import { HOST_DOMAIN, HOST_ENV, createHost, wallSign } from './server/host';

const argv = process.argv.slice(2);
const arg = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : ''; };
const MUST = argv.includes('--must-run');
const SHOTS = arg('--shots');
const require = createRequire(import.meta.url);
let pw: any = null;
for (const name of [process.env.AXF_PLAYWRIGHT, 'playwright-core', 'playwright'].filter(Boolean)) { try { const m = require(name as string); if (m?.chromium) { pw = m; break; } } catch { /* the next one */ } }
if (!pw) { console.log('SKIPPED: no Playwright on this machine (set AXF_PLAYWRIGHT to a playwright-core folder).'); process.exit(MUST ? 1 : 0); }

let failed = 0; let passed = 0;
function check(name: string, ok: unknown, detail = '') { if (ok) { passed++; return; } failed++; console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`); }

/* ------------------------------------------------------------------ the stage */

const files = loadHostFiles();
const SECRET = 'widgets-stage-secret-0123456789abcdef0123456789';
const env: Record<string, string> = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'widgets' };
const data = new Map<string, unknown>();
const storeOf = (person: string) => (owner: string): ShellStore => ({
  value: async (rel, fallback = null) => (data.has(`${person}|${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${person}|${owner}|${rel}`))) : fallback),
  set: async (rel, v) => { data.set(`${person}|${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
  delete: async (rel) => { data.delete(`${person}|${owner}|${rel}`); },
});
const NOTES_MANIFEST = { noSettings: 'Notes has nothing to choose.', widgets: [
  { id: 'today', name: 'Today', icon: 'star', sizes: ['wide', 'small', 'tall', 'large'], read: { command: 'notes.today' }, starts: 'on', settings: [{ key: 'done', label: 'Show done', type: 'switch', default: false }] },
  { id: 'count', name: 'Note count', icon: 'layers', sizes: ['small', 'wide'], shows: { number: { value: 12, label: 'notes' }, state: { label: 'Up to date', tone: 'success' }, buttons: [{ label: 'New note', command: 'notes.new' }] } },
  { id: 'boss', name: 'Owner only', icon: 'bell', sizes: ['small'], shows: { text: 'Only the owner has this one.' }, for: 'owner' },
] };
const FORECAST_MANIFEST = { noSettings: 'Forecast has nothing to choose.', widgets: [{ id: 'now', name: 'Forecast', icon: 'home', sizes: ['small', 'wide'], shows: { number: { value: '21°', label: 'Cranston' }, text: 'Clear until the evening.' }, starts: 'on' }] };

function deskOf(person: string, role: 'admin' | 'user') {
  const store = storeOf(person);
  const shell = createAmberxShell({ store });
  const owners: SettingsOwner[] = [];
  const state = { fail: '', made: 0 };
  let skins: ReturnType<typeof createSkinPreview> | null = null;
  const settings = createSettingsPages({ shell, settings: createAppSettings({ shell, desktop: true, assets: files.assets, store }), skins: () => skins, owners: () => owners, store, tips: { who: role === 'admin' ? 'owner' : 'user' }, widgets: { own: () => [] } });
  skins = createSkinPreview({ shell, assets: files.assets, store });
  shell.install({ id: 'notes', label: 'Notes', icon: 'layers', kind: 'app', commands: [
    { id: 'new', label: 'New note', phrases: ['new note'], run: async () => { state.made++; return { made: state.made, message: 'A new note.' }; } },
    { id: 'today', label: 'Today\'s notes', effect: 'read', run: async (args: Record<string, any>) => {
      if (state.fail) throw new Error(state.fail);
      const rows = [{ label: 'Call the plumber about the kitchen tap before noon', value: '9:00', command: 'notes.new' }, { label: 'Send the invoice', value: '11:30', command: 'notes.new' }, { label: 'Pick up coffee milk', value: '14:00' }, { label: 'Review the build', value: '16:00' }, { label: 'Gym', value: '18:00' }, { label: 'Read', value: '21:00' }];
      return { widget: { text: `${person === 'brett' ? 'Brett' : 'Sam'}, ${args.settings?.done ? 'six things, two done' : 'six things today'}.`, rows, buttons: [{ label: 'New note', command: 'notes.new' }] } };
    } },
  ] } as never);
  owners.push({ id: 'notes', label: 'Notes', kind: 'app', manifest: NOTES_MANIFEST });
  shell.install({ id: 'forecast', label: 'Forecast', icon: 'home', kind: 'app' } as never);
  owners.push({ id: 'forecast', label: 'Forecast', kind: 'app', manifest: FORECAST_MANIFEST });
  const host = createHost({ shell, settings, skins, env: (n) => env[n], page: files.page, assets: files.assets });
  const uninstall = async (id: string) => { owners.splice(owners.findIndex((o) => o.id === id), 1); return shell.uninstall(id); };
  return { shell, host, state, role, uninstall };
}
const desks: Record<string, ReturnType<typeof deskOf>> = { brett: deskOf('brett', 'admin'), sam: deskOf('sam', 'user') };

const server = http.createServer(async (req, res) => {
  const m = /^\/(brett|sam)(\/.*)?$/.exec(req.url ?? '');
  if (!m) { res.writeHead(404).end('no such desk'); return; }
  const d = desks[m[1]!]!;
  let body = '';
  for await (const chunk of req) body += chunk;
  const now = Math.floor(Date.now() / 1000);
  const headers = { ...Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v])), host: HOST_DOMAIN, ...(req.headers.origin ? { origin: `https://${HOST_DOMAIN}` } : {}), 'x-auth-via': 'session', 'x-auth-user': m[1]!, 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, m[1]!, 'admin', '*', HOST_DOMAIN, now) };
  // (the wall in front of the real console is https on its own domain: the stage says the same of the page's own requests)
  const r = await d.host.handle({ method: req.method ?? 'GET', url: m[2] || '/', headers, body });
  res.writeHead(r.status, r.headers).end(r.body);
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${(server.address() as any).port}`;

/* ------------------------------------------------------------------ the browser */

const VIEWPORTS = [
  { id: 'phone', width: 412, height: 915, touch: true, turned: { width: 915, height: 412 } },
  { id: 'computer', width: 1440, height: 900, touch: false, turned: { width: 900, height: 700 } },
] as const;
const SCHEMES = ['light', 'dark'] as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch();
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

/** Every widget on the page: its id, size and box, with the layer's, the dock's and the screen's boxes. */
const seen = (page: any) => page.evaluate(() => {
  const box = (n: Element | null) => { if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, r: r.right, b: r.bottom }; };
  return {
    widgets: [...document.querySelectorAll('[data-axf-widget]')].map((n) => ({ id: n.getAttribute('data-axf-widget'), size: n.getAttribute('data-amberx-wsize'), state: n.getAttribute('data-amberx-wstate'), text: (n as HTMLElement).innerText, ...box(n)! })),
    layer: box(document.getElementById('amberx-widgets')), dock: box(document.getElementById('amberx-dock')), tiles: [...document.querySelectorAll('#amberx-view .amberx-tile')].map((n) => box(n)!),
    screen: { w: document.documentElement.clientWidth, h: document.documentElement.clientHeight },
  };
});
const over = (a: any, b: any) => a.x < b.r - 1 && b.x < a.r - 1 && a.y < b.b - 1 && b.y < a.b - 1;
const sound = (s: any) => s.widgets.every((w: any) => w.x >= 0 && w.y >= 0 && w.r <= s.screen.w + 0.5 && w.b <= s.screen.h + 0.5 && (!s.dock || w.b <= s.dock.y + 0.5)) && s.widgets.every((a: any, i: number) => s.widgets.every((b: any, j: number) => i === j || !over(a, b)));
const of = (s: any, id: string) => s.widgets.find((w: any) => w.id === id);

for (const vp of VIEWPORTS) for (const scheme of SCHEMES) {
  if (process.env.WIDGETS_ONLY && process.env.WIDGETS_ONLY !== `${vp.id}-${scheme}`) continue;
  // every pass starts from a desktop as it starts
  for (const k of [...data.keys()]) data.delete(k);
  desks.brett = deskOf('brett', 'admin'); desks.sam = deskOf('sam', 'user');
  const tag = `${vp.id} ${scheme}`;
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.touch, colorScheme: scheme, deviceScaleFactor: vp.touch ? 2 : 1 });
  // (tsx names the functions it hands to the page with a helper the page does not have)
  await context.addInitScript('globalThis.__name = (f) => f;');
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.message));
  const cdp = await context.newCDPSession(page);
  const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}-${vp.id}-${scheme}.jpg`), type: 'jpeg', quality: 72 }); };
  const settle = async () => { await page.waitForFunction(() => !document.getElementById('amberx-view')?.hasAttribute('aria-busy')); await sleep(350); };
  const open = async (who: string) => { await page.goto(`${base}/${who}/`); await page.waitForSelector('#amberx-view .amberx-tile'); await settle(); };
  /** A hold with a finger, a right-click with a mouse: what opens a menu. */
  const menuOn = async (x: number, y: number) => {
    if (vp.touch) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await sleep(700);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(900); // the tap the finger lifts into is not a press, for a moment
    } else await page.mouse.click(x, y, { button: 'right' });
    await page.waitForSelector('[data-axf-ctxmenu]');
  };
  const pick = async (...labels: string[]) => { for (const l of labels) { await page.locator('[data-axf-ctxmenu] [role^="menuitem"]', { hasText: new RegExp(`^\\s*✓?\\s*${l}`) }).first().click(); await sleep(150); } await settle(); };
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    if (vp.touch) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
      for (let i = 1; i <= 8; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 }] }); await sleep(30); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else { await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 }); await page.mouse.move(to.x, to.y, { steps: 5 }); await page.mouse.up(); }
    await settle();
  };
  const grip = (w: any) => ({ x: w.x + w.w / 2, y: w.y + 14 });
  const emptySpot = async () => page.evaluate(() => {
    const main = document.getElementById('amberx-main')!.getBoundingClientRect();
    for (let y = main.bottom - 30; y > main.top + 30; y -= 20) for (let x = main.left + 30; x < main.right - 30; x += 20) {
      // (clear of everything by a finger's width: a phone's browser hands a touch to what is pressable right beside it)
      const free = [[0, 0], [-44, 0], [44, 0], [0, -44], [0, 44], [-30, -30], [30, 30], [-30, 30], [30, -30]].every(([dx, dy]) => { const t = document.elementFromPoint(x + dx!, y + dy!); return !t || !t.closest('[data-axf-widget], .amberx-tile, button'); });
      if (free) return { x, y };
    }
    return null;
  });

  /* a desktop as it starts */
  await open('brett');
  let s = await seen(page);
  check(`${tag}: the widgets that start on are drawn, beside the icons`, s.widgets.map((w: any) => w.id).sort().join() === 'forecast.now,notes.today' && /six things today/.test(of(s, 'notes.today').text));
  check(`${tag}: every widget is whole inside the screen, above the dock, and none covers another`, sound(s), JSON.stringify(s.widgets.map((w: any) => [w.id, w.x, w.y, w.r, w.b])));
  check(`${tag}: a widget nobody placed keeps clear of the icons`, s.widgets.every((w: any) => s.tiles.every((t: any) => !over(w, t))));
  check(`${tag}: the layer blocks nothing: an empty spot beside the widgets is still the desktop's`, await (async () => { const at = await emptySpot(); return at && await page.evaluate(([x, y]: number[]) => !document.elementFromPoint(x!, y!)!.closest('#amberx-widgets'), [at.x, at.y]); })());
  check(`${tag}: it dims nothing: the layer has no background of its own`, await page.evaluate(() => { const c = getComputedStyle(document.getElementById('amberx-widgets')!); return c.backgroundColor === 'rgba(0, 0, 0, 0)' && c.backgroundImage === 'none' && c.pointerEvents === 'none'; }));
  check(`${tag}: a widget reads on the desktop: its words at AA contrast or better on its box`, await page.evaluate(() => {
    const lum = (c: string) => { const m = c.match(/[\d.]+/g)!.slice(0, 3).map((v) => { const x = Number(v) / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * m[0]! + 0.7152 * m[1]! + 0.0722 * m[2]!; };
    const n = document.querySelector('[data-axf-widget] .amberx-widget__name')!;
    const probe = document.createElement('div'); probe.style.background = 'var(--fx-surface)'; document.body.append(probe);
    const a = lum(getComputedStyle(n).color); const b = lum(getComputedStyle(probe).backgroundColor); probe.remove();
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5;
  }));
  if (vp.touch) check(`${tag}: every press on a widget is at least 44 px`, await page.evaluate(() => [...document.querySelectorAll('[data-axf-widget] button')].every((b) => { const r = b.getBoundingClientRect(); return r.height >= 43.5 && r.width >= 43.5; })));
  await shot('01-as-it-starts');

  /* add: the desktop's hold menu, Widgets, a switch for each */
  const spot = (await emptySpot())!;
  await menuOn(spot.x, spot.y);
  await page.locator('[data-axf-ctxmenu] [role="menuitem"]', { hasText: 'Widgets' }).first().click();
  await sleep(200);
  const listed = await page.locator('[data-axf-ctxmenu] .fx-menu__sub [role="menuitemcheckbox"]').evaluateAll((ns: Element[]) => ns.map((n) => [(n as HTMLElement).innerText.replace(/\s+/g, ' ').trim().replace(/^✓ /, ''), n.getAttribute('aria-checked')]));
  check(`${tag}: the desktop's menu has Widgets, a list of what there is with a switch for each`, JSON.stringify(listed) === JSON.stringify([['Today', 'true'], ['Note count', 'false'], ['Owner only', 'false'], ['Forecast', 'true']]), JSON.stringify(listed));
  await sleep(350);
  await shot('02-desktop-menu-widgets');
  await pick('Note count');
  s = await seen(page);
  check(`${tag}: add: Note count is on the desktop, with its number, its state as a word and its button`, !!of(s, 'notes.count') && /12/.test(of(s, 'notes.count').text) && /Up to date/.test(of(s, 'notes.count').text) && /New note/.test(of(s, 'notes.count').text) && sound(s), JSON.stringify(s.widgets.map((w: any) => w.id)) + await page.locator('#amberx-toasts').innerText());
  await page.locator('[data-axf-widget="notes.count"] button', { hasText: 'New note' }).click();
  await settle();
  check(`${tag}: a widget's button runs its command`, desks.brett!.state.made === 1);
  await shot('03-added');

  /* move: a drag by finger or mouse, kept, and still there after the page is loaded again */
  s = await seen(page);
  const before = of(s, 'notes.today');
  const target = { x: Math.max(40, before.x - (vp.touch ? 0 : 420)) + before.w / 2, y: before.y + (vp.touch ? 260 : 300) };
  await drag(grip(before), { x: target.x, y: target.y + 14 });
  s = await seen(page);
  const after = of(s, 'notes.today');
  check(`${tag}: move: the widget is where it was dropped, inside the screen, apart from the others`, (Math.abs(after.x - before.x) > 30 || Math.abs(after.y - before.y) > 30) && sound(s), JSON.stringify([before.x, before.y, after.x, after.y]));
  await drag(grip(after), { x: after.x + after.w / 2, y: s.screen.h + 400 });
  s = await seen(page);
  check(`${tag}: …dragged past the bottom it stops above the dock, never over it or off the screen`, sound(s) && of(s, 'notes.today').b <= s.dock.y + 0.5);
  const kept = of(s, 'notes.today');
  await open('brett');
  s = await seen(page);
  check(`${tag}: …and it is kept: the same place after the page is loaded again`, Math.abs(of(s, 'notes.today').x - kept.x) < 2 && Math.abs(of(s, 'notes.today').y - kept.y) < 2);
  await shot('04-moved');

  /* size: its own menu, on a hold or a right-click */
  let w = of(s, 'notes.today');
  await menuOn(w.x + w.w / 2, w.y + 14);
  const items = await page.locator('[data-axf-ctxmenu] > ul > li > [role^="menuitem"]').evaluateAll((ns: Element[]) => ns.map((n) => (n as HTMLElement).innerText.replace(/[✓›]/g, '').replace(/\s+/g, ' ').trim()));
  check(`${tag}: a hold or right-click on a widget opens its menu: Size, Move to, its own settings, Read it again, Remove`, JSON.stringify(items) === JSON.stringify(['Size', 'Move to', 'Show done', 'Read it again', 'Remove from the desktop']), JSON.stringify(items));
  await sleep(350); // (the menu has finished coming in)
  await shot('05-widget-menu');
  await pick('Size', 'Tall');
  s = await seen(page);
  check(`${tag}: size: it is tall now, with more of its rows, still inside the screen and apart`, of(s, 'notes.today').size === 'tall' && of(s, 'notes.today').h > w.h * 1.5 && /Review the build/.test(of(s, 'notes.today').text) && sound(s), JSON.stringify(of(s, 'notes.today')));
  check(`${tag}: …every row is shown whole, or the rest is a count: never a cut-off line`, (/\d more/.test(of(s, 'notes.today').text) || /Read/.test(of(s, 'notes.today').text)) && await page.evaluate(() => [...document.querySelectorAll('[data-axf-widget] .amberx-widget__body')].every((b) => b.scrollHeight <= b.clientHeight + 1)));
  await shot('06-sized');

  /* its own setting, from its menu */
  w = of(s, 'notes.today');
  await page.locator('[data-axf-widget="notes.today"] .amberx-widget__more').click();
  await page.waitForSelector('[data-axf-ctxmenu]');
  await pick('Show done');
  s = await seen(page);
  check(`${tag}: a widget's own setting is switched from its menu (its More button), and it shows`, /two done/.test(of(s, 'notes.today').text));

  /* the screen turns or changes size */
  await page.setViewportSize(vp.turned);
  await sleep(900); await settle();
  s = await seen(page);
  check(`${tag}: the screen turns or changes size: every widget is still whole inside it, above the dock, apart`, s.widgets.length === 3 && sound(s), JSON.stringify(s.widgets.map((x: any) => [x.id, x.size, Math.round(x.x), Math.round(x.y), Math.round(x.r), Math.round(x.b)])) + JSON.stringify(s.screen));
  await shot('07-screen-turned');
  await page.setViewportSize({ width: vp.width, height: vp.height });
  await sleep(900); await settle();
  s = await seen(page);
  check(`${tag}: …and back: they are where they were`, sound(s) && of(s, 'notes.today').size === 'tall');

  /* a window opens over the widgets */
  await page.locator('#amberx-view .amberx-tile', { hasText: 'Notes' }).click();
  await page.waitForSelector('#amberx-windows .fx-window');
  await settle();
  check(`${tag}: a widget sits under every window`, await page.evaluate(() => { const r = document.querySelector('#amberx-windows .fx-window')!.getBoundingClientRect(); const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!t && !t.closest('#amberx-widgets') && !!t.closest('#amberx-windows'); }));
  await shot('08-under-a-window');
  await page.evaluate(() => fetch('api/shell/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command: 'amberx.window.close', args: { app: 'notes' } }) }));
  await open('brett');

  /* a broken widget */
  desks.brett!.state.fail = 'the notes are locked';
  await page.locator('[data-axf-widget="notes.today"] .amberx-widget__more').click();
  await page.waitForSelector('[data-axf-ctxmenu]');
  await pick('Read it again');
  s = await seen(page);
  check(`${tag}: a broken widget says so on itself, with the way to try again`, of(s, 'notes.today').state === 'problem' && /Not read/.test(of(s, 'notes.today').text) && /Today could not be read: the notes are locked/.test(of(s, 'notes.today').text) && /Try again/.test(of(s, 'notes.today').text));
  check(`${tag}: …and never takes the others down`, /12/.test(of(s, 'notes.count').text) && /21°/.test(of(s, 'forecast.now').text) && sound(s) && errors.length === 0, errors.join(' | '));
  await shot('09-a-broken-widget');
  desks.brett!.state.fail = '';
  await page.locator('[data-axf-widget="notes.today"] button', { hasText: 'Try again' }).click();
  await settle();
  s = await seen(page);
  check(`${tag}: …Try again brings it back`, !of(s, 'notes.today').state && /six things/.test(of(s, 'notes.today').text));

  /* remove, and the way back */
  w = of(s, 'notes.count');
  await menuOn(w.x + w.w / 2, w.y + 14);
  await pick('Remove from the desktop');
  s = await seen(page);
  check(`${tag}: remove: Note count is off the desktop, and what was said has the way back`, !of(s, 'notes.count') && await page.locator('#amberx-toasts', { hasText: 'Note count is off the desktop' }).count() === 1 && await page.locator('#amberx-toasts button', { hasText: 'Put it back' }).count() === 1);
  await shot('10-removed');
  await page.locator('#amberx-toasts button', { hasText: 'Put it back' }).click();
  await settle();
  check(`${tag}: …Put it back puts it back`, !!of(await seen(page), 'notes.count'));

  /* by voice */
  const say = (text: string) => page.evaluate((t: string) => fetch('api/shell/voice', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: t }) }).then((r) => r.json()), text);
  const said = await say('move the forecast widget to the bottom left');
  const sized = await say('make the forecast widget wide');
  await open('brett');
  s = await seen(page);
  check(`${tag}: by voice: "move the forecast widget to the bottom left" and "make the forecast widget wide"`, said.ok && sized.ok && of(s, 'forecast.now').size === 'wide' && of(s, 'forecast.now').x < 40 && s.dock.y - of(s, 'forecast.now').b < 60 && sound(s), JSON.stringify([said.message, sized.message, of(s, 'forecast.now')]));
  await shot('11-by-voice');

  /* the other person: their own widgets, places and settings */
  await open('sam');
  const sam = await seen(page);
  check(`${tag}: two people apart: the other has the widgets as they start, none of this one's places, sizes or settings`, sam.widgets.map((x: any) => x.id).sort().join() === 'forecast.now,notes.today' && of(sam, 'notes.today').size === 'wide' && of(sam, 'forecast.now').size === 'small' && /Sam, six things today/.test(of(sam, 'notes.today').text) && sound(sam));
  await sleep(600);
  const samSpot = (await emptySpot())!;
  await menuOn(samSpot.x, samSpot.y);
  await page.locator('[data-axf-ctxmenu] [role="menuitem"]', { hasText: 'Widgets' }).first().click();
  await sleep(200);
  check(`${tag}: …and a user is never offered a widget that is the owner's`, await page.locator('[data-axf-ctxmenu] [role="menuitemcheckbox"]', { hasText: 'Owner only' }).count() === 0 && await page.locator('[data-axf-ctxmenu] .fx-menu__sub [role="menuitemcheckbox"]').count() === 3);
  await page.keyboard.press('Escape');
  await shot('12-the-other-person');

  /* a plugin that is removed takes its widgets with it */
  await desks.brett!.uninstall('forecast');
  await sleep(50);
  await open('brett');
  s = await seen(page);
  check(`${tag}: a removed plugin takes its widget with it; the others stay where they were`, !of(s, 'forecast.now') && !!of(s, 'notes.today') && !!of(s, 'notes.count') && sound(s) && !JSON.stringify([...data.entries()].filter(([k]) => k.startsWith('brett|'))).includes('forecast.'));
  await sleep(600); // (a widget that moved into the room the removed one left has stopped sliding)
  const last = (await emptySpot())!;
  await menuOn(last.x, last.y);
  await page.locator('[data-axf-ctxmenu] [role="menuitem"]', { hasText: 'Widgets' }).first().click();
  await sleep(200);
  check(`${tag}: …and it is gone from the Widgets list`, await page.locator('[data-axf-ctxmenu] [role="menuitemcheckbox"]', { hasText: 'Forecast' }).count() === 0);
  await page.keyboard.press('Escape');
  await shot('13-a-plugin-removed');

  /* the keyboard */
  if (!vp.touch) {
    await page.locator('[data-axf-widget="notes.today"]').focus();
    await page.keyboard.press('Shift+F10');
    check(`${tag}: by keyboard: the menu key on a widget opens its menu`, await page.locator('[data-axf-ctxmenu] [role="menuitem"]', { hasText: 'Remove from the desktop' }).count() === 1);
    await page.keyboard.press('Escape');
  }
  check(`${tag}: nothing went wrong on the page`, errors.length === 0, errors.join(' | '));
  await context.close();
}

await browser.close();
server.close();
console.log(`widgets click-through: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
