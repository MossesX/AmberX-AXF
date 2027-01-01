/**
 * Click-through of the desktop's windows in a real browser: every app and plugin opens in a floating window of the
 * framework's window library (framework/libs/windows, served whole as /windows.mjs), with one banner title bar.
 *
 *   AXF_PLAYWRIGHT=<a playwright-core folder> npx -y tsx apps/devconsole/floating-windows.clickthrough.test.ts [--shots <dir>] [--must-run]
 *
 * What it walks, on a phone the size of a Galaxy S26 Ultra (412x915) and on a wide screen (1440x900), each by touch
 * and by mouse:
 *   - a window opens floating, at a size that fits the screen, the desktop showing around it; never maximized by itself
 *   - drag by the title bar; resize from every edge and corner; nothing is selected, scrolled or pressed by it
 *   - full screen by the Maximize button (there on a phone too) and by a double tap on the bar; it covers the dock;
 *     the same button, Back and Escape bring the window back to the size and place it had
 *   - size, place and full screen after a reload, and after the shell started again: kept on axHub, per person
 *   - three windows at once, each a little to the side of the last; a tap brings one to the front
 *   - turning the screen brings every window back into view
 *   - every app and a plugin: one banner title bar, no frame of the page's own, the gear and Pin work
 *   - a choice of Where it opens saved before (a tab, a dialog) breaks nothing: the window floats
 *   - by voice: "full screen notes", "put notes back", "make notes bigger"
 *   - the page's name follows the window in front, and says Desktop when none is open
 *
 * The stage is the real host and the real page (`server/host.ts`, `index.html`, `main.mjs` with its parts, the
 * framework's stylesheet and look), one shell per person on a store kept in memory in the shape Postgres keeps it.
 * Who is asking is said the way axHub's wall says it (signed headers). Nothing of the live console is touched. With
 * no Playwright on the machine it says so and ends 0 (`SKIPPED`), unless `--must-run`.
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createAppSettings } from '../../framework/core/amberx-settings';
import { WINDOW_PLACES_DOC } from '../../framework/core/amberx-desktop';
import { SHELL_STORE_OWNER, createAmberxShell, type ShellStore } from '../../framework/core/amberx-shell';
import { createSkinPreview } from '../../framework/core/amberx-skins';
import { createSettingsPages, type SettingsOwner } from '../../framework/core/settings-page';
import { loadHostFiles } from './server/files';
import { HOST_DOMAIN, HOST_ENV, createHost, wallSign } from './server/host';

const argv = process.argv.slice(2);
const arg = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : ''; };
const MUST = argv.includes('--must-run');
const SHOTS = arg('--shots');
const ONLY = process.env.WINDOWS_ONLY ?? '';
const require = createRequire(import.meta.url);
let pw: any = null;
for (const name of [process.env.AXF_PLAYWRIGHT, 'playwright-core', 'playwright'].filter(Boolean)) { try { const m = require(name as string); if (m?.chromium) { pw = m; break; } } catch { /* the next one */ } }
if (!pw) { console.log('SKIPPED: no Playwright on this machine (set AXF_PLAYWRIGHT to a playwright-core folder).'); process.exit(MUST ? 1 : 0); }

let failed = 0; let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') { if (ok) { passed++; return; } failed++; console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`); }

/* ------------------------------------------------------------------ the stage */

const files = loadHostFiles();
const SECRET = 'windows-stage-secret-0123456789abcdef0123456789';
const env: Record<string, string> = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'windows' };
const data = new Map<string, unknown>();
const storeOf = (person: string) => (owner: string): ShellStore => ({
  value: async (rel, fallback = null) => (data.has(`${person}|${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${person}|${owner}|${rel}`))) : fallback),
  set: async (rel, v) => { data.set(`${person}|${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
  delete: async (rel) => { data.delete(`${person}|${owner}|${rel}`); },
});
const APPS = [['notes', 'Notes', 'layers'], ['forecast', 'Forecast', 'home'], ['mail', 'Mail', 'star']] as const;

function deskOf(person: string) {
  const store = storeOf(person);
  const shell = createAmberxShell({ store });
  const owners: SettingsOwner[] = [];
  let skins: ReturnType<typeof createSkinPreview> | null = null;
  const settings = createSettingsPages({ shell, settings: createAppSettings({ shell, desktop: true, assets: files.assets, store }), skins: () => skins, owners: () => owners, store, widgets: { own: () => [] } });
  skins = createSkinPreview({ shell, assets: files.assets, store });
  for (const [id, label, icon] of APPS) {
    shell.install({ id, label, icon, kind: 'app' } as never);
    owners.push({ id, label, kind: 'app', manifest: { noSettings: `${label} has nothing to choose.` } });
  }
  // a plugin of Notes with a screen of its own and its icon on the desktop: it opens in a window like an app
  // (a plugin has a screen of its own when it answers `<id>.screen`; this one has no page yet, so its window says so)
  shell.install({ id: 'tags', label: 'Tags', icon: 'grid', kind: 'plugin', app: 'notes', desktop: true, commands: [{ id: 'screen', label: 'Tags screen', run: () => ({ kind: 'none' }) }] } as never);
  owners.push({ id: 'tags', label: 'Tags', kind: 'plugin', app: 'notes', manifest: { noSettings: 'Tags has nothing to choose.' } } as never);
  const host = createHost({ shell, settings, skins, env: (n) => env[n], page: files.page, assets: files.assets });
  return { shell, host };
}
let desks: Record<string, ReturnType<typeof deskOf>> = {};

const server = http.createServer(async (req, res) => {
  const m = /^\/(brett|sam)(\/.*)?$/.exec(req.url ?? '');
  if (!m) { res.writeHead(404).end('no such desk'); return; }
  const d = desks[m[1]!]!;
  let body = '';
  for await (const chunk of req) body += chunk;
  const now = Math.floor(Date.now() / 1000);
  const headers = { ...Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v])), host: HOST_DOMAIN, ...(req.headers.origin ? { origin: `https://${HOST_DOMAIN}` } : {}), 'x-auth-via': 'session', 'x-auth-user': m[1]!, 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, m[1]!, 'admin', '*', HOST_DOMAIN, now) };
  const r = await d.host.handle({ method: req.method ?? 'GET', url: m[2] || '/', headers, body });
  res.writeHead(r.status, r.headers).end(r.body);
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${(server.address() as any).port}`;

/* ------------------------------------------------------------------ the browser */

const PASSES = [
  { id: 'phone-touch', width: 412, height: 915, touch: true, whole: true, turned: { width: 915, height: 412 } },
  { id: 'wide-mouse', width: 1440, height: 900, touch: false, whole: true, turned: { width: 900, height: 700 } },
  { id: 'phone-mouse', width: 412, height: 915, touch: false, whole: false, turned: { width: 915, height: 412 } },
  { id: 'wide-touch', width: 1440, height: 900, touch: true, whole: false, turned: { width: 900, height: 700 } },
] as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch();
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

/** Every window on the page, as it is drawn, with the desktop around it. */
const seen = (page: any) => page.evaluate(() => {
  const box = (n: Element | null) => { if (!n) return null; const r = n.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), r: Math.round(r.right), b: Math.round(r.bottom) }; };
  const shownNode = (n: Element | null) => !!n && getComputedStyle(n).display !== 'none' && n.getBoundingClientRect().width > 0;
  const frames = [...document.querySelectorAll('#amberx-windows .axf-windows-frame')] as HTMLElement[];
  return {
    windows: frames.map((f) => {
      const bar = f.querySelector(':scope > .fx-titlebar');
      const body = f.querySelector(':scope > .axf-windows-body') as HTMLElement | null;
      const lights = Object.fromEntries(['close', 'min', 'max'].map((k) => { const b = f.querySelector(`.amberx-light--${k}`); return [k, b && shownNode(b) ? { ...box(b)!, pressed: b.getAttribute('aria-pressed'), label: b.getAttribute('aria-label') } : null]; }));
      return {
        key: f.getAttribute('data-axf-window-key'), app: f.getAttribute('data-axf-window'), ...box(f)!, hidden: !shownNode(f), focused: f.classList.contains('is-focused'), full: f.classList.contains('is-fullscreen'),
        z: Number(getComputedStyle(f).zIndex) || 0, label: f.getAttribute('aria-label'), bars: f.querySelectorAll('.fx-titlebar').length, oldBars: [...f.querySelectorAll('.fx-window__title, .amberx-winbtns')].filter((n) => !n.classList.contains('fx-titlebar')).length,
        bar: box(bar), name: (bar?.querySelector('.fx-window__name') as HTMLElement | null)?.innerText ?? '', lights,
        gear: box(bar?.querySelector('[data-axf-target$="/button:settings"]') ?? null), pin: box(bar?.querySelector('[data-axf-target$="/button:pin"]') ?? null), pinPressed: bar?.querySelector('[data-axf-target$="/button:pin"]')?.getAttribute('aria-pressed') ?? null,
        desktop: box(bar?.querySelector('[data-axf-target$="/button:desktop"]') ?? null),
        width: body?.getAttribute('data-axf-window-width') ?? '', container: body ? getComputedStyle(body).containerType : '', words: body?.innerText.replace(/\s+/g, ' ').trim().slice(0, 80) ?? '',
        grips: shownNode(document.querySelector(`[data-axf-window-grips="${f.getAttribute('data-axf-window-key')}"]`)),
      };
    }),
    ownFrames: [...document.querySelectorAll('#amberx-windows .fx-window')].filter((n) => !n.classList.contains('axf-windows-frame')).length,
    tabs: document.querySelectorAll('[data-axf-tab-group="desktop-tabs"]').length, dialogsOf: document.querySelectorAll('[data-axf-dialog-of]').length,
    settingsDialogs: document.querySelectorAll('[data-axf-settings-dialog-of]').length,
    room: box(document.getElementById('amberx-main')), dock: box(document.getElementById('amberx-dock')),
    screen: { w: document.documentElement.clientWidth, h: document.documentElement.clientHeight },
    title: document.title, selected: String(getSelection() ?? ''), scrolled: [window.scrollX, window.scrollY, document.documentElement.scrollLeft, document.scrollingElement?.scrollTop ?? 0].some((n) => n !== 0),
    menus: document.querySelectorAll('[data-axf-ctxmenu]').length, moving: document.documentElement.hasAttribute('data-axf-windows-moving'),
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
});
const winOf = (s: any, key: string) => s.windows.find((w: any) => w.key === key);
const rectOf = (w: any) => (w ? [w.x, w.y, w.w, w.h] : null);
const near = (a: number, b: number, by = 2) => Math.abs(a - b) <= by;
const sameRect = (a: any, b: any, by = 1) => !!a && !!b && near(a.x, b.x, by) && near(a.y, b.y, by) && near(a.w, b.w, by) && near(a.h, b.h, by);

for (const vp of PASSES) {
  if (ONLY && ONLY !== vp.id) continue;
  // every pass starts from desktops as they start
  for (const k of [...data.keys()]) data.delete(k);
  // a choice of Where it opens saved before this build (a tab for Notes, a dialog for Forecast): read by nobody now
  for (const [id, was] of [['notes', 'tab'], ['forecast', 'dialog'], ['tags', 'tab']] as const) for (const owner of [`plugins/${id}`, id]) data.set(`brett|${owner}|settings-page.json`, { placement: was });
  desks = { brett: deskOf('brett'), sam: deskOf('sam') };
  const tag = vp.id;
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.touch && vp.width < 600, colorScheme: vp.id === 'wide-mouse' ? 'dark' : 'light', deviceScaleFactor: vp.width < 600 ? 2 : 1 });
  // (tsx names the functions it hands to the page with a helper the page does not have)
  await context.addInitScript('globalThis.__name = (f) => f;');
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.message));
  const cdp = await context.newCDPSession(page);
  const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${vp.id}-${name}.png`) }); };
  const settle = async (ms = 450) => { await page.waitForFunction(() => !document.getElementById('amberx-view')?.hasAttribute('aria-busy')).catch(() => undefined); await sleep(ms); };
  const load = async (who = 'brett') => { await page.goto(`${base}/${who}/`); await page.waitForSelector('#amberx-view .amberx-tile'); await settle(700); };
  /** Something done somewhere else (another device, voice): the shell changes, and the page reads it again. */
  const redraw = async () => { await page.evaluate(() => window.dispatchEvent(new Event('resize'))); await sleep(450); await settle(); };
  const shellRun = async (command: string, args: Record<string, unknown> = {}, who = 'brett') => { const r = await desks[who]!.shell.run(command, args); await redraw(); return r; };
  const say = async (text: string) => { const r = await page.evaluate((t: string) => fetch('api/shell/voice', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: t }) }).then((x) => x.json()), text); await redraw(); return r; };
  const workspace = (who = 'brett') => desks[who]!.shell.workspace();
  const tap = async (x: number, y: number, wait = true) => { if (vp.touch) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y); if (wait) await settle(); };
  const tapBox = async (b: any) => tap(b.x + b.w / 2, b.y + b.h / 2);
  const doubleTap = async (x: number, y: number) => { await tap(x, y, false); await sleep(90); await tap(x, y, false); await settle(); };
  const drag = async (from: { x: number; y: number }, by: { x: number; y: number }, steps = 8) => {
    const to = { x: from.x + by.x, y: from.y + by.y };
    if (vp.touch) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
      for (let i = 1; i <= steps; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + (by.x * i) / steps, y: from.y + (by.y * i) / steps }] }); await sleep(20); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else { await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps }); await page.mouse.up(); }
    await settle();
  };
  /** A spot on a window's title bar that is the bar itself (no button, no field): where it is taken hold of. */
  const grip = (key: string) => page.evaluate((k: string) => {
    const bar = document.querySelector(`.axf-windows-frame[data-axf-window-key="${k}"] > .fx-titlebar`)!;
    const r = bar.getBoundingClientRect();
    for (let x = r.left + r.width / 2; x < r.right - 4; x += 6) {
      const t = document.elementFromPoint(x, r.top + r.height / 2);
      if (t && bar.contains(t) && !t.closest('button, input, a, [data-axf-nodrag]')) return { x: Math.round(x), y: Math.round(r.top + r.height / 2) };
    }
    return null;
  }, key);
  /** The middle of one of the eight handles a window is resized by. */
  const edge = (key: string, e: string) => page.evaluate(([k, at]: string[]) => { const n = document.querySelector(`[data-axf-window-grips="${k}"] [data-axf-window-edge="${at}"]`); if (!n) return null; const r = n.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) }; }, [key, e]);
  const openByTile = async (label: string) => { await page.locator('#amberx-view .amberx-tile', { hasText: label }).first().click(); await settle(); };
  const placesRow = (who = 'brett') => (data.get(`${who}|${SHELL_STORE_OWNER}|${WINDOW_PLACES_DOC}`) ?? null) as Record<string, any> | null;

  /* ---- a window opens floating ---- */
  await load();
  let s = await seen(page);
  check(`${tag}: with no window open the page is named Desktop`, s.title === 'Desktop' && s.windows.length === 0, s.title);
  await openByTile('Notes');
  s = await seen(page);
  let notes = winOf(s, 'notes');
  check(`${tag}: a tap on its icon opens Notes in a window of the window library`, !!notes && !notes.hidden && notes.app === 'notes' && s.ownFrames === 0, s.windows);
  if (!notes) { console.error(`FAIL ${tag}: no window to walk`); failed++; await context.close(); continue; }
  check(`${tag}: it floats: smaller than the room above the dock on every side, the desktop showing around it, and not full screen`, !notes.full && notes.x > s.room.x && notes.y > s.room.y && notes.r < s.room.r && notes.b < s.room.b && notes.b <= s.dock.y, [rectOf(notes), s.room, s.dock]);
  check(`${tag}: one banner title bar, with its name, and none of the page's own`, notes.bars === 1 && notes.oldBars === 0 && notes.name === 'Notes' && notes.bar.y >= notes.y && notes.bar.w >= notes.w - 4, notes);
  check(`${tag}: Close, Minimize and Maximize are all there${vp.touch ? ', each a finger\'s size' : ''}`, ['close', 'min', 'max'].every((k) => notes.lights[k] && (!vp.touch || (notes.lights[k].w >= 40 && notes.lights[k].h >= 40))), notes.lights);
  check(`${tag}: it can be resized: its handles are there, and what is inside follows the window's width (a container)`, notes.grips && notes.container === 'inline-size' && notes.width !== '', [notes.grips, notes.container, notes.width]);
  check(`${tag}: the page is named after the window in front`, s.title === 'Notes', s.title);
  check(`${tag}: a choice of Where it opens saved before draws no tab strip and no dialog of a window`, s.tabs === 0 && s.dialogsOf === 0);
  await shot('1-open');

  /* ---- drag by the title bar ---- */
  // (a dragged window pulls onto an edge of the room it comes near: the drag stays clear of them)
  const by = vp.width < 600 ? { x: 0, y: -70 } : { x: -110, y: -50 };
  let g = await grip('notes');
  check(`${tag}: the title bar has room to take hold of`, !!g, notes.bar);
  await drag(g!, by);
  s = await seen(page);
  let moved = winOf(s, 'notes');
  check(`${tag}: dragged by its title bar the window goes where it was put, the same size`, near(moved.x - notes.x, by.x, 3) && near(moved.y - notes.y, by.y, 3) && moved.w === notes.w && moved.h === notes.h, [rectOf(notes), rectOf(moved), by]);
  check(`${tag}: the drag selected nothing, scrolled nothing, opened nothing, and is over`, s.selected === '' && !s.scrolled && s.menus === 0 && !s.moving && s.windows.length === 1 && (await workspace()).windows.length === 1 && s.sideways <= 0, [s.selected, s.scrolled, s.menus, s.moving]);
  notes = moved;

  /* ---- resize from the edges and corners ---- */
  const pulls: Array<[string, { x: number; y: number }, (a: any, b: any) => boolean]> = [
    ['se', { x: -30, y: -40 }, (a, b) => near(b.w - a.w, -30, 3) && near(b.h - a.h, -40, 3) && near(b.x, a.x) && near(b.y, a.y)],
    ['nw', { x: 20, y: 24 }, (a, b) => near(b.w - a.w, -20, 3) && near(b.h - a.h, -24, 3) && near(b.r, a.r) && near(b.b, a.b)],
    ...(vp.whole ? [
      // (the sides grow it again, so the window never comes down to the smallest it may be)
      ['e', { x: 18, y: 0 }, (a: any, b: any) => near(b.w - a.w, 18, 3) && b.h === a.h && near(b.x, a.x)],
      ['w', { x: -16, y: 0 }, (a: any, b: any) => near(b.w - a.w, 16, 3) && b.h === a.h && near(b.r, a.r)],
      ['s', { x: 0, y: 22 }, (a: any, b: any) => near(b.h - a.h, 22, 3) && b.w === a.w && near(b.y, a.y)],
      ['n', { x: 0, y: -18 }, (a: any, b: any) => near(b.h - a.h, 18, 3) && b.w === a.w && near(b.b, a.b)],
      ['ne', { x: -14, y: 16 }, (a: any, b: any) => near(b.w - a.w, -14, 3) && near(b.h - a.h, -16, 3) && near(b.x, a.x) && near(b.b, a.b)],
      ['sw', { x: 14, y: -16 }, (a: any, b: any) => near(b.w - a.w, -14, 3) && near(b.h - a.h, -16, 3) && near(b.r, a.r) && near(b.y, a.y)],
    ] as Array<[string, { x: number; y: number }, (a: any, b: any) => boolean]> : []),
  ];
  for (const [at, pull, right] of pulls) {
    const h = await edge('notes', at);
    const before = winOf(await seen(page), 'notes');
    check(`${tag}: the ${at} handle is there${vp.touch ? ', big enough for a thumb' : ''}`, !!h && (!vp.touch || Math.min(h.w, h.h) >= 40), h);
    if (!h) continue;
    await drag(h, pull);
    s = await seen(page);
    const after = winOf(s, 'notes');
    check(`${tag}: pulled by its ${at} handle the window changes size from that side only`, right(before, after), [at, rectOf(before), rectOf(after), pull]);
    check(`${tag}: resizing by ${at} selected nothing and scrolled nothing`, s.selected === '' && !s.scrolled && !s.moving && s.windows.length === 1);
  }
  notes = winOf(await seen(page), 'notes');
  await sleep(500); // (the place is handed to the shell a moment after the last move)
  const kept = placesRow();
  const keptKey = kept ? Object.keys(kept).find((k) => /^me\/notes\//.test(k)) : null;
  check(`${tag}: where it was left is one row on axHub, in the shell's own part of the person's store, by window and screen size`, !!keptKey && near(kept![keptKey].x, notes.x) && near(kept![keptKey].y, notes.y) && near(kept![keptKey].width, notes.w) && near(kept![keptKey].height, notes.h) && kept![keptKey].fullScreen === false, [keptKey, kept?.[keptKey ?? ''], rectOf(notes)]);
  check(`${tag}: it is the person's own: nobody else has a place`, placesRow('sam') === null);

  /* ---- full screen and back ---- */
  const floating = notes;
  await tapBox(notes.lights.max);
  s = await seen(page);
  let full = winOf(s, 'notes');
  const dockMid = { x: s.dock.x + s.dock.w / 2, y: s.dock.y + s.dock.h / 2 };
  const overDock = await page.evaluate((p: { x: number; y: number }) => !!document.elementFromPoint(p.x, p.y)?.closest('.axf-windows-frame'), dockMid);
  check(`${tag}: Maximize fills the whole screen, the dock included`, full.full && full.x === 0 && full.y === 0 && full.w >= s.screen.w && full.h >= s.screen.h && overDock, [rectOf(full), s.screen, overDock]);
  check(`${tag}: in full screen it has the same banner, window buttons included, and a way back to the desktop`, full.bars === 1 && ['close', 'min', 'max'].every((k) => full.lights[k]) && full.lights.max.pressed === 'true' && /^Restore/.test(full.lights.max.label) && !!full.desktop && !full.grips, full);
  await shot('2-full-screen');
  await tapBox(full.lights.max);
  s = await seen(page);
  check(`${tag}: the same button brings it back to the size and place it had`, sameRect(winOf(s, 'notes'), floating) && !winOf(s, 'notes').full, [rectOf(floating), rectOf(winOf(s, 'notes'))]);
  g = await grip('notes');
  await doubleTap(g!.x, g!.y);
  s = await seen(page);
  check(`${tag}: a double ${vp.touch ? 'tap' : 'click'} on the title bar fills the screen`, winOf(s, 'notes').full && winOf(s, 'notes').w >= s.screen.w, rectOf(winOf(s, 'notes')));
  await page.keyboard.press('Escape');
  await settle();
  s = await seen(page);
  check(`${tag}: Escape brings it back to the size and place it had`, sameRect(winOf(s, 'notes'), floating) && !winOf(s, 'notes').full, [rectOf(floating), rectOf(winOf(s, 'notes'))]);
  await tapBox(winOf(s, 'notes').lights.max);
  check(`${tag}: full screen again`, winOf(await seen(page), 'notes').full);
  await page.evaluate(() => history.back());
  await settle(600);
  s = await seen(page);
  check(`${tag}: Back brings it back to the size and place it had, and the desktop is still there`, sameRect(winOf(s, 'notes'), floating) && !winOf(s, 'notes').full && /\/brett\/$/.test(page.url()), [rectOf(floating), rectOf(winOf(s, 'notes')), page.url()]);
  check(`${tag}: nothing went wrong on the page so far`, errors.length === 0, errors);

  if (!vp.whole) { await context.close(); continue; }

  /* ---- after a reload, and after the shell started again ---- */
  await page.reload();
  await page.waitForSelector('#amberx-windows .axf-windows-frame');
  await settle(700);
  s = await seen(page);
  check(`${tag}: after a reload the window is where it was left, the same size`, sameRect(winOf(s, 'notes'), floating) && !winOf(s, 'notes').full, [rectOf(floating), rectOf(winOf(s, 'notes'))]);
  await tapBox(winOf(s, 'notes').lights.max);
  await sleep(500);
  check(`${tag}: full screen is kept too`, placesRow()![keptKey!].fullScreen === true && near(placesRow()![keptKey!].width, floating.w), placesRow()![keptKey!]);
  await page.reload();
  await page.waitForSelector('#amberx-windows .axf-windows-frame');
  await settle(700);
  s = await seen(page);
  check(`${tag}: a window left in full screen opens in full screen after a reload, with the way back on its bar`, winOf(s, 'notes').full && !!winOf(s, 'notes').desktop, winOf(s, 'notes'));
  await page.keyboard.press('Escape');
  await settle();
  s = await seen(page);
  check(`${tag}: and Escape still gives it the size and place it had before`, sameRect(winOf(s, 'notes'), floating), [rectOf(floating), rectOf(winOf(s, 'notes'))]);
  // the shell starts again (a deploy): nothing is open; what it kept on axHub is all there is
  await sleep(500);
  desks = { brett: deskOf('brett'), sam: deskOf('sam') };
  await load();
  check(`${tag}: after the shell started again nothing is open`, (await seen(page)).windows.length === 0 && (await seen(page)).title === 'Desktop');
  await shellRun('amberx.open', { app: 'notes' });
  s = await seen(page);
  check(`${tag}: and Notes opens where it was left, the same size: read from axHub`, sameRect(winOf(s, 'notes'), floating) && !winOf(s, 'notes').full, [rectOf(floating), rectOf(winOf(s, 'notes'))]);
  notes = winOf(s, 'notes');

  /* ---- the gear and Pin of the bar work: on the bar, or in its More menu where the window is narrow ---- */
  const more = () => page.evaluate(() => { const n = document.querySelector('.axf-windows-frame[data-axf-window-key="notes"] [data-axf-target$="/button:more"]'); if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const menuItems = () => page.locator('[data-axf-ctxmenu] [role^="menuitem"]').evaluateAll((ns: Element[]) => ns.map((n) => (n as HTMLElement).innerText.replace(/\s+/g, ' ').trim()));
  const pickItem = async (label: RegExp) => { await page.locator('[data-axf-ctxmenu] [role^="menuitem"]', { hasText: label }).first().click(); await settle(); };
  const pinned = async () => (await workspace()).dock.some((d: any) => d.id === 'notes' && d.pinned);
  if (notes.pin && notes.gear) {
    check(`${tag}: the bar has its gear and Pin`, notes.pinPressed === 'false', notes);
    await tapBox(notes.pin);
    s = await seen(page);
    check(`${tag}: Pin pins the app to the dock, and the button says so`, (await pinned()) && winOf(s, 'notes').pinPressed === 'true', winOf(s, 'notes').pinPressed);
    await tapBox(winOf(s, 'notes').pin);
    check(`${tag}: and unpins it again`, !(await pinned()) && winOf(await seen(page), 'notes').pinPressed === 'false');
    await tapBox(winOf(await seen(page), 'notes').gear);
  } else {
    const m = await more();
    check(`${tag}: a narrow bar keeps the window's own buttons and puts the gear and Pin in its More menu${vp.touch ? ', a finger\'s size' : ''}`, !!m && (!vp.touch || (m.w >= 40 && m.h >= 40)), m);
    await tapBox(m);
    let items = await menuItems();
    check(`${tag}: the More menu is the desktop's own menu, with Pin and the settings in it`, items.some((t: string) => /^Pin$/.test(t)) && items.some((t: string) => /settings/i.test(t)), items);
    await pickItem(/^Pin$/);
    check(`${tag}: Pin, from the menu, pins the app to the dock`, await pinned());
    await tapBox(await more());
    items = await menuItems();
    check(`${tag}: and the menu says Unpin now`, items.some((t: string) => /^Unpin$/.test(t)), items);
    await pickItem(/^Unpin$/);
    check(`${tag}: which unpins it again`, !(await pinned()));
    await tapBox(await more());
    await pickItem(/settings/i);
  }
  s = await seen(page);
  check(`${tag}: the gear opens the app's settings page, a dialog over the window`, s.settingsDialogs === 1 && s.windows.length === 1, s.settingsDialogs);
  await page.keyboard.press('Escape');
  await settle();
  if ((await seen(page)).settingsDialogs) await shellRun('amberx.settings.close', { app: 'notes' });
  check(`${tag}: and it closes again`, (await seen(page)).settingsDialogs === 0);

  /* ---- three windows at once ---- */
  await shellRun('amberx.open', { app: 'forecast' });
  await shellRun('amberx.open', { app: 'mail' });
  s = await seen(page);
  const three = ['notes', 'forecast', 'mail'].map((k) => winOf(s, k));
  check(`${tag}: three windows float at once, each in the room above the dock`, three.every((w) => w && !w.hidden && !w.full && w.x >= s.room.x && w.y >= s.room.y && w.r <= s.room.r && w.b <= s.room.b), three.map(rectOf));
  check(`${tag}: a new one opens a little to the side of the last, never on top of it`, three[2].x !== three[1].x && three[2].y !== three[1].y && Math.abs(three[2].x - three[1].x) <= 80 && Math.abs(three[2].y - three[1].y) <= 80, three.map(rectOf));
  check(`${tag}: the last one opened is in front, and the page is named after it`, three[2].focused && !three[0].focused && !three[1].focused && three[2].z > three[1].z && s.title === 'Mail', [three.map((w) => [w.focused, w.z]), s.title]);
  check(`${tag}: every window has one banner title bar with its own name`, three.every((w) => w.bars === 1 && w.oldBars === 0) && three.map((w) => w.name).join() === 'Notes,Forecast,Mail', three.map((w) => w.name));
  check(`${tag}: Forecast, saved before as a dialog, and Notes, saved before as a tab, float like the rest`, s.tabs === 0 && s.dialogsOf === 0 && s.ownFrames === 0);
  await shot('3-three-windows');
  // a tap on one behind brings it to the front: a spot of Forecast that no other window covers
  // (the corner of Forecast that Mail, a step to the side, leaves in sight; a handle of Mail may lie over it: a tap
  // on a handle that did not pull it goes to what is under it)
  const fc = winOf(s, 'forecast'), ml = winOf(s, 'mail');
  // (its left edge, under its bar: nothing of its own to press there)
  const spot = fc.x < ml.x ? { x: fc.x + Math.min(5, (ml.x - fc.x) / 2), y: fc.bar.b + 30 } : fc.r > ml.r ? { x: fc.r - 4, y: fc.b - 30 } : null;
  check(`${tag}: a part of the window behind can be seen`, !!spot);
  await tap(spot!.x, spot!.y);
  await settle(500);
  s = await seen(page);
  check(`${tag}: a tap brings the window behind to the front: on the page, in the shell, and in the page's name`, winOf(s, 'forecast').focused && winOf(s, 'forecast').z > winOf(s, 'mail').z && (await workspace()).focused === 'forecast' && s.title === 'Forecast' && sameRect(winOf(s, 'forecast'), three[1]), [s.windows.map((w: any) => [w.key, w.focused, w.z]), (await workspace()).focused, s.title]);

  /* ---- minimize, and back from the dock ---- */
  await tapBox(winOf(s, 'forecast').lights.min);
  s = await seen(page);
  check(`${tag}: Minimize puts the window away: it is out of sight, still open in the shell, and the next one is in front`, winOf(s, 'forecast').hidden && (await workspace()).windows.find((w: any) => w.app === 'forecast')?.minimized === true && s.title !== 'Forecast' && s.windows.filter((w: any) => !w.hidden).length === 2, [s.title]);
  await shellRun('amberx.window.show', { app: 'forecast' });
  s = await seen(page);
  check(`${tag}: brought back, it is where it was and in front`, !winOf(s, 'forecast').hidden && winOf(s, 'forecast').focused && sameRect(winOf(s, 'forecast'), three[1]) && s.title === 'Forecast', [rectOf(winOf(s, 'forecast')), rectOf(three[1])]);

  /* ---- a plugin opens in a window too ---- */
  await shellRun('amberx.open', { app: 'tags' });
  s = await seen(page);
  const tags = winOf(s, 'tags');
  check(`${tag}: a plugin opens in a floating window with one banner title bar, like an app`, !!tags && !tags.full && !tags.hidden && tags.bars === 1 && tags.oldBars === 0 && tags.name === 'Tags' && tags.focused && s.title === 'Tags' && s.ownFrames === 0 && s.tabs === 0, tags);
  await tapBox(tags.lights.close);
  s = await seen(page);
  check(`${tag}: Close closes it: gone from the page and from the shell`, !winOf(s, 'tags') && !(await workspace()).windows.some((w: any) => w.app === 'tags') && s.windows.length === 3, s.windows.map((w: any) => w.key));

  /* ---- turning the screen ---- */
  await page.setViewportSize(vp.turned);
  await sleep(600); await settle(600);
  s = await seen(page);
  const inView = (w: any) => w.hidden || (w.x >= 0 && w.y >= 0 && w.r <= s.screen.w + 1 && w.b <= s.screen.h + 1);
  check(`${tag}: turned (${vp.turned.width}x${vp.turned.height}), every window is back in view, whole, with its bar and buttons`, s.windows.length === 3 && s.windows.every((w: any) => inView(w) && !w.full && w.bars === 1 && w.lights.close && w.lights.max) && s.sideways <= 0, [s.windows.map(rectOf), s.screen]);
  await shot('4-turned');
  await page.setViewportSize({ width: vp.width, height: vp.height });
  await sleep(600); await settle(600);
  s = await seen(page);
  check(`${tag}: turned back, every window is in view again`, s.windows.every((w: any) => inView(w) && !w.full), s.windows.map(rectOf));

  /* ---- by voice ---- */
  const beforeVoice = winOf(s, 'notes');
  let heard = await say('full screen notes');
  s = await seen(page);
  check(`${tag}: by voice, "full screen notes" fills the screen with Notes and brings it to the front`, heard.ok === true && winOf(s, 'notes').full && winOf(s, 'notes').focused && s.title === 'Notes', [heard, rectOf(winOf(s, 'notes'))]);
  heard = await say('put notes back');
  s = await seen(page);
  check(`${tag}: "put notes back" gives it the size and place it had`, heard.ok === true && sameRect(winOf(s, 'notes'), beforeVoice) && !winOf(s, 'notes').full, [heard, rectOf(beforeVoice), rectOf(winOf(s, 'notes'))]);
  heard = await say('make notes smaller');
  s = await seen(page);
  check(`${tag}: "make notes smaller" makes it smaller, still in view`, heard.ok === true && winOf(s, 'notes').w * winOf(s, 'notes').h < beforeVoice.w * beforeVoice.h && inView(winOf(s, 'notes')), [heard, rectOf(beforeVoice), rectOf(winOf(s, 'notes'))]);
  await redraw();
  check(`${tag}: what was asked by voice is done once, not again with every draw`, sameRect(winOf(await seen(page), 'notes'), winOf(s, 'notes')));

  /* ---- what is inside follows the width of its window ---- */
  if (vp.width >= 600) {
    const e = await edge('notes', 'e');
    const now = winOf(await seen(page), 'notes');
    await drag(e!, { x: -(now.w - 420), y: 0 }, 12);
    s = await seen(page);
    check(`${tag}: a window made as narrow as a phone on a wide screen says so to what is inside it`, winOf(s, 'notes').w <= 430 && winOf(s, 'notes').width === 'phone', [rectOf(winOf(s, 'notes')), winOf(s, 'notes').width]);
  }

  /* ---- the page's name says Desktop when no window is open ---- */
  for (const k of ['notes', 'forecast', 'mail']) { const w = winOf(await seen(page), k); if (w && !w.hidden) { await shellRun('amberx.window.show', { window: k }); await tapBox(winOf(await seen(page), k).lights.close); } }
  s = await seen(page);
  check(`${tag}: with every window closed the page is named Desktop again, and the shell has none open`, s.windows.length === 0 && s.title === 'Desktop' && (await workspace()).windows.length === 0, [s.title, s.windows.map((w: any) => w.key)]);
  check(`${tag}: nothing went wrong on the page`, errors.length === 0, errors);
  await context.close();
}

await browser.close();
server.close();
console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ floating windows: ${passed} checks`);
process.exit(failed ? 1 : 0);
