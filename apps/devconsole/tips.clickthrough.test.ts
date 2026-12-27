/**
 * Click-through of the tips card (desktop-tips@1: the tips are a small widget on the desktop, not a dialog) in a real
 * browser: a phone the size of a Galaxy S26 Ultra upright (412x915, touch) and on its side, and a computer
 * (1440x900), light and dark, and with the text size turned up.
 *
 *   AXF_PLAYWRIGHT=<a playwright-core folder> npx -y tsx apps/devconsole/tips.clickthrough.test.ts [--shots <dir>] [--must-run]
 *
 * The stage is the real host and the real page (`server/host.ts`, `index.html`, `main.mjs`, `desktop.css`, the
 * framework's stylesheet and look), one shell per person on a store kept in memory in the shape Postgres keeps it,
 * with two test apps so the desktop has icons. Who is asking is said the way axHub's wall says it (signed headers).
 * Nothing of the live console is touched. With no Playwright on the machine it says so and ends 0 (`SKIPPED`),
 * unless `--must-run`.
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
const SECRET = 'tips-stage-secret-0123456789abcdef0123456789abc';
const env: Record<string, string> = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'tips' };
const data = new Map<string, unknown>();
const storeOf = (person: string) => (owner: string): ShellStore => ({
  value: async (rel, fallback = null) => (data.has(`${person}|${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${person}|${owner}|${rel}`))) : fallback),
  set: async (rel, v) => { data.set(`${person}|${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
  delete: async (rel) => { data.delete(`${person}|${owner}|${rel}`); },
});
// the owner's Tips for users: one say for everybody else, as the real console keeps it in one row of its own
const usersSay = { users: 'choice' as 'choice' | 'off' };

function deskOf(person: string, role: 'admin' | 'user') {
  const store = storeOf(person);
  const shell = createAmberxShell({ store });
  const owners: SettingsOwner[] = [];
  let skins: ReturnType<typeof createSkinPreview> | null = null;
  const policy = { get: async () => usersSay.users, ...(role === 'admin' ? { set: async (next: 'choice' | 'off') => { usersSay.users = next; return next; } } : {}) };
  const settings = createSettingsPages({ shell, settings: createAppSettings({ shell, desktop: true, assets: files.assets, store }), skins: () => skins, owners: () => owners, store, tips: { who: role === 'admin' ? 'owner' : 'user', policy }, widgets: { own: () => [] } });
  skins = createSkinPreview({ shell, assets: files.assets, store });
  for (const [id, label, icon] of [['notes', 'Notes', 'layers'], ['forecast', 'Forecast', 'home']] as const) {
    shell.install({ id, label, icon, kind: 'app' } as never);
    owners.push({ id, label, kind: 'app', manifest: { noSettings: `${label} has nothing to choose.` } });
  }
  const host = createHost({ shell, settings, skins, env: (n) => env[n], page: files.page, assets: files.assets });
  return { shell, host, role };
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

const VIEWPORTS = [
  { id: 'phone', width: 412, height: 915, touch: true, turned: { width: 915, height: 412 } },
  { id: 'computer', width: 1440, height: 900, touch: false, turned: { width: 900, height: 700 } },
] as const;
const SCHEMES = ['light', 'dark'] as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch();
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

/** The card and what is around it: its box, its words, what it has, with the dock's, the icons' and the screen's boxes. */
const seen = (page: any) => page.evaluate(() => {
  const box = (n: Element | null) => { if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, r: r.right, b: r.bottom }; };
  const n = document.querySelector('[data-axf-widget="tips"]') as HTMLElement | null;
  const text = n?.querySelector('.amberx-widget__text') as HTMLElement | null;
  return {
    card: n ? {
      ...box(n)!, size: n.getAttribute('data-amberx-wsize'), text: text?.innerText ?? '', count: (n.querySelector('.amberx-widget__count') as HTMLElement | null)?.innerText ?? '',
      whole: !!text && text.scrollHeight <= text.clientHeight + 1 && n.scrollHeight <= n.clientHeight + 1 && n.scrollWidth <= n.clientWidth + 1,
      buttons: [...n.querySelectorAll('button')].map((b) => ({ part: b.getAttribute('data-axf-part'), label: b.getAttribute('aria-label') || (b as HTMLElement).innerText.trim(), off: (b as HTMLButtonElement).disabled, ...box(b)! })),
    } : null,
    dock: box(document.getElementById('amberx-dock')), tiles: [...document.querySelectorAll('#amberx-view .amberx-tile')].map((t) => box(t)!),
    screen: { w: document.documentElement.clientWidth, h: document.documentElement.clientHeight },
    backdrops: document.querySelectorAll('.fx-backdrop').length, dialogs: document.querySelectorAll('[role="dialog"]').length,
    focusIn: !!document.activeElement?.closest?.('[data-axf-widget]'), focusOn: document.activeElement?.tagName ?? '',
    said: (document.querySelector('.amberx-widgets__say') as HTMLElement | null)?.textContent ?? '',
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
});
const over = (a: any, b: any) => a.x < b.r - 1 && b.x < a.r - 1 && a.y < b.b - 1 && b.y < a.b - 1;
const inside = (s: any) => !!s.card && s.card.x >= 0 && s.card.y >= 0 && s.card.r <= s.screen.w + 0.5 && s.card.b <= s.screen.h + 0.5 && (!s.dock || s.card.b <= s.dock.y + 0.5);
const button = (s: any, part: string) => s.card?.buttons.find((b: any) => b.part === part);

for (const vp of VIEWPORTS) for (const scheme of SCHEMES) {
  if (process.env.TIPS_ONLY && process.env.TIPS_ONLY !== `${vp.id}-${scheme}`) continue;
  // every pass starts from desktops as they start
  for (const k of [...data.keys()]) data.delete(k);
  usersSay.users = 'choice';
  desks = { brett: deskOf('brett', 'admin'), sam: deskOf('sam', 'user') };
  const tag = `${vp.id} ${scheme}`;
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.touch, colorScheme: scheme, deviceScaleFactor: vp.touch ? 2 : 1 });
  // (tsx names the functions it hands to the page with a helper the page does not have); and this is a test of the
  // tips themselves: they come up by themselves here, as they do for a person
  await context.addInitScript('globalThis.__name = (f) => f; window.axfTipsWhenDriven = true;');
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.message));
  const cdp = await context.newCDPSession(page);
  const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}-${vp.id}-${scheme}.jpg`), type: 'jpeg', quality: 72 }); };
  const settle = async () => { await page.waitForFunction(() => !document.getElementById('amberx-view')?.hasAttribute('aria-busy')); await sleep(350); };
  const open = async (who: string, card = true) => {
    await page.goto(`${base}/${who}/`); await page.waitForSelector('#amberx-view .amberx-tile');
    if (card) await page.waitForSelector('[data-axf-widget="tips"]', { timeout: 5000 }).catch(() => undefined); else await sleep(1200);
    await settle();
  };
  const run = (who: string, command: string, args: Record<string, unknown> = {}) => desks[who]!.shell.run(command, args);
  const say = (text: string) => page.evaluate((t: string) => fetch('api/shell/voice', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: t }) }).then((r) => r.json()), text);
  const tap = async (x: number, y: number) => { if (vp.touch) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y); await settle(); };
  const pressPart = async (part: string) => { const b = button(await seen(page), part); await tap(b.x + b.w / 2, b.y + b.h / 2); };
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
  const menuItems = () => page.locator('[data-axf-ctxmenu] > ul > li > [role^="menuitem"]').evaluateAll((ns: Element[]) => ns.map((n) => (n as HTMLElement).innerText.replace(/[✓›]/g, '').replace(/\s+/g, ' ').trim()));
  const pick = async (label: string) => { await page.locator('[data-axf-ctxmenu] [role^="menuitem"]', { hasText: label }).first().click(); await settle(); };
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }, steps = 8, pause = 30) => {
    if (vp.touch) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
      for (let i = 1; i <= steps; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }] }); await sleep(pause); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else { await page.mouse.move(from.x, from.y); await page.mouse.down(); /* (a hand sets off slowly: the card is small) */ await page.mouse.move(from.x + Math.sign(to.x - from.x) * 14, from.y + Math.sign(to.y - from.y) * 6, { steps: 4 }); await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 }); await page.mouse.move(to.x, to.y, { steps: 5 }); await page.mouse.up(); }
    await settle();
  };
  /** the card's top line, clear of its buttons: where it is taken hold of */
  const grip = (c: any) => ({ x: c.x + 24, y: c.y + 24 });
  const emptySpot = async () => page.evaluate(() => {
    const main = document.getElementById('amberx-main')!.getBoundingClientRect();
    for (let y = main.bottom - 30; y > main.top + 30; y -= 20) for (let x = main.left + 30; x < main.right - 30; x += 20) {
      const free = [[0, 0], [-44, 0], [44, 0], [0, -44], [0, 44], [-30, -30], [30, 30], [-30, 30], [30, -30]].every(([dx, dy]) => { const t = document.elementFromPoint(x + dx!, y + dy!); return !t || !t.closest('[data-axf-widget], .amberx-tile, button'); });
      if (free) return { x, y };
    }
    return null;
  });
  const tipsState = async (who: string) => { const r: any = await run(who, 'amberx.tips.widget'); return r.widget; };

  /* ---- the desktop opens: a small card, not a dialog ---- */
  await open('brett');
  let s = await seen(page);
  check(`${tag}: the desktop opens and the tips come up as a card on it`, !!s.card && s.card.text.length > 20, JSON.stringify(s.card));
  check(`${tag}: no dialog and no backdrop: nothing is dimmed or blocked`, s.backdrops === 0 && s.dialogs === 0 && await page.evaluate(() => { const c = getComputedStyle(document.getElementById('amberx-widgets')!); return c.backgroundColor === 'rgba(0, 0, 0, 0)' && c.pointerEvents === 'none'; }));
  check(`${tag}: it takes no keyboard focus when it comes up`, !s.focusIn, s.focusOn);
  check(`${tag}: a screen reader is told quietly: a polite line with the tip, never an alert`, s.said === `Tips: ${s.card.text}` && await page.evaluate(() => { const n = document.querySelector('.amberx-widgets__say')!; return n.getAttribute('aria-live') === 'polite' && n.getAttribute('role') === 'status' && n.getBoundingClientRect().width <= 2; }), s.said);
  check(`${tag}: one tip at a time: its icon, its words whole, which one it is, an X, a menu, the next and the one before`,
    s.card.whole && /^1 of \d+$/.test(s.card.count) && !!button(s, 'close') && !!button(s, 'more') && !!button(s, 'next') && !!button(s, 'previous') && await page.locator('[data-axf-widget="tips"] .amberx-widget__icon svg').count() === 1, JSON.stringify(s.card));
  check(`${tag}: it is whole inside the screen and never over the dock`, inside(s), JSON.stringify([s.card, s.dock, s.screen]));
  check(`${tag}: nobody placed it: it keeps clear of every icon`, s.tiles.length === 2 && s.tiles.every((t: any) => !over(s.card, t)));
  if (vp.touch) {
    check(`${tag}: on a phone it is never the full width, and at most about a quarter of the height`, s.card.w <= s.screen.w * 0.6 && s.card.h <= s.screen.h * 0.3, `${Math.round(s.card.w)}x${Math.round(s.card.h)} of ${s.screen.w}x${s.screen.h} (${Math.round((s.card.w / s.screen.w) * 100)}% wide, ${Math.round((s.card.h / s.screen.h) * 100)}% high)`);
    check(`${tag}: every press on it is big enough for a finger (44 px)`, s.card.buttons.every((b: any) => b.w >= 43.5 && b.h >= 43.5), JSON.stringify(s.card.buttons.map((b: any) => [b.part, Math.round(b.w), Math.round(b.h)])));
  } else check(`${tag}: on a computer it is a small card`, s.card.w <= s.screen.w * 0.2 && s.card.h <= s.screen.h * 0.3, `${Math.round(s.card.w)}x${Math.round(s.card.h)}`);
  check(`${tag}: its words read on its box at AA contrast or better`, await page.evaluate(() => {
    const lum = (c: string) => { const m = c.match(/[\d.]+/g)!.slice(0, 3).map((v) => { const x = Number(v) / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * m[0]! + 0.7152 * m[1]! + 0.0722 * m[2]!; };
    const probe = document.createElement('div'); probe.style.background = 'var(--fx-surface)'; document.body.append(probe);
    const b = lum(getComputedStyle(probe).backgroundColor); probe.remove();
    return [...document.querySelectorAll('[data-axf-widget="tips"] :is(.amberx-widget__text, .amberx-widget__count)')].every((n) => { const a = lum(getComputedStyle(n).color); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5; });
  }));
  await shot('01-the-card');

  /* ---- every tip is whole on it, at this size ---- */
  const total = Number(s.card.count.split(' of ')[1]);
  const texts = [s.card.text];
  let worst = s.card.h; let allWhole = s.card.whole;
  for (let i = 1; i < total; i++) { await pressPart('next'); s = await seen(page); texts.push(s.card.text); worst = Math.max(worst, s.card.h); allWhole = allWhole && s.card.whole && inside(s); }
  check(`${tag}: the next press goes through every tip, each whole on the card and none twice`, new Set(texts).size === total && allWhole && s.card.count === `${total} of ${total}`, JSON.stringify(texts.map((t) => t.length)));
  if (vp.touch) check(`${tag}: the longest tip still keeps the card to about a quarter of the height`, worst <= s.screen.h * 0.3, `${Math.round(worst)} of ${s.screen.h}`);
  console.log(`${tag}: the card is ${Math.round(s.card.w)} x ${Math.round(texts.length ? worst : s.card.h)} px at its tallest, of ${s.screen.w} x ${s.screen.h} (${Math.round((s.card.w / s.screen.w) * 100)}% wide, ${Math.round((worst / s.screen.h) * 100)}% high)`);
  await pressPart('next'); s = await seen(page);
  check(`${tag}: after the last tip the next is the first again`, s.card.text === texts[0] && s.card.count === `1 of ${total}`);
  await pressPart('previous'); s = await seen(page);
  check(`${tag}: the one before goes back`, s.card.text === texts[total - 1]);
  check(`${tag}: a page turned is told quietly too`, s.said === `Tips: ${s.card.text}`);

  /* ---- a swipe turns it, and the card stays where it is ---- */
  await pressPart('next'); s = await seen(page); // on the first again
  const body = await page.locator('[data-axf-widget="tips"] .amberx-widget__text').boundingBox();
  const mid = { x: body.x + body.width / 2, y: body.y + body.height / 2 };
  const at0 = { x: s.card.x, y: s.card.y };
  await drag({ x: mid.x + 40, y: mid.y }, { x: mid.x - 60, y: mid.y + 4 }, 6, 20);
  s = await seen(page);
  check(`${tag}: a swipe to the left over its words is the next tip, and the card has not moved`, s.card.text === texts[1] && Math.abs(s.card.x - at0.x) < 1 && Math.abs(s.card.y - at0.y) < 1, JSON.stringify([s.card.text, texts[1]]));
  await drag({ x: mid.x - 40, y: mid.y }, { x: mid.x + 60, y: mid.y - 4 }, 6, 20);
  s = await seen(page);
  check(`${tag}: a swipe to the right is the one before`, s.card.text === texts[0]);

  /* ---- everything around it still works while it is up ---- */
  await sleep(500);
  const spot = (await emptySpot())!;
  await menuOn(spot.x, spot.y);
  const deskItems = await menuItems();
  check(`${tag}: the desktop's hold menu opens while the card is up, with Tips in it and no Widgets list for the card`, deskItems.includes('Tips') && !deskItems.includes('Widgets'), JSON.stringify(deskItems));
  await page.keyboard.press('Escape'); await settle();
  s = await seen(page);
  const tile = s.tiles[0];
  check(`${tag}: an icon beside the card is under nothing: a press there is the icon's`, await page.evaluate(([x, y]: number[]) => !!document.elementFromPoint(x!, y!)?.closest('.amberx-tile'), [tile.x + tile.w / 2, tile.y + tile.h / 2]));
  await tap(tile.x + tile.w / 2, tile.y + tile.h / 2);
  await page.waitForSelector('#amberx-windows .fx-window');
  await settle();
  s = await seen(page);
  check(`${tag}: an icon is pressed while the card is up: its window opens, and the card is still there`, !!s.card && await page.locator('#amberx-windows .fx-window').count() === 1);
  check(`${tag}: a window opens on top of the card, never under it`, await page.evaluate(() => {
    const w = document.querySelector('#amberx-windows .fx-window')!.getBoundingClientRect(); const c = document.querySelector('[data-axf-widget="tips"]')!.getBoundingClientRect();
    const x = Math.max(w.left, c.left) + 4; const y = Math.max(w.top, c.top) + 4;
    if (x > Math.min(w.right, c.right) || y > Math.min(w.bottom, c.bottom)) return true; // they do not meet on this screen
    const t = document.elementFromPoint(x, y); return !!t && !t.closest('#amberx-widgets');
  }));
  await shot('02-a-window-over-it');
  await run('brett', 'amberx.window.close', { app: s.tiles.length ? 'forecast' : 'notes' }); await run('brett', 'amberx.window.close', { app: 'notes' });
  await open('brett');
  s = await seen(page);
  check(`${tag}: loaded again while it is up, the card is still there on the same tip (and the hour's rule did not bring a second)`, !!s.card && s.card.text === texts[0] && await page.locator('[data-axf-widget="tips"]').count() === 1);
  await page.waitForSelector('#amberx-dock button');
  const dockButton = await page.locator('#amberx-dock button').first().boundingBox();
  await tap(dockButton.x + dockButton.width / 2, dockButton.y + dockButton.height / 2);
  check(`${tag}: the bottom bar is pressed while the card is up`, errors.length === 0 && await page.evaluate(([x, y]: number[]) => !!document.elementFromPoint(x!, y!)?.closest('#amberx-dock'), [dockButton.x + dockButton.width / 2, dockButton.y + dockButton.height / 2]));
  for (const app of ['notes', 'forecast']) await run('brett', 'amberx.window.close', { app });
  await open('brett');

  /* ---- Show me ---- */
  s = await seen(page);
  const withShow = texts.findIndex((t) => /menu: appearance/.test(t));
  for (let i = 0; i < withShow; i++) await pressPart('next');
  s = await seen(page);
  check(`${tag}: a tip that has one shows Show me`, withShow >= 0 && !!s.card.buttons.find((b: any) => b.label === 'Show me'), s.card.text);
  const show = s.card.buttons.find((b: any) => b.label === 'Show me');
  await tap(show.x + show.w / 2, show.y + show.h / 2);
  await page.waitForSelector('[data-axf-ctxmenu]', { timeout: 3000 }).catch(() => undefined);
  await sleep(350);
  check(`${tag}: Show me on the desktop-menu tip opens the desktop's menu, and the card stays`, (await menuItems()).includes('Tips') && !!(await seen(page)).card);
  await shot('03-show-me');
  await page.keyboard.press('Escape'); await settle();

  /* ---- its small menu ---- */
  if (vp.touch) await pressPart('more'); else { s = await seen(page); await menuOn(grip(s.card).x, grip(s.card).y); }
  await page.waitForSelector('[data-axf-ctxmenu]');
  let items = await menuItems();
  check(`${tag}: its menu (the More button, a hold or a right-click) has Don't show tips, and no Remove: its X puts it away`, items.includes('Don\'t show tips') && !items.some((i: string) => /Remove/.test(i)) && items.includes('Move to'), JSON.stringify(items));
  await sleep(350);
  await shot('04-its-menu');
  await page.keyboard.press('Escape'); await settle();

  /* ---- drag: another spot, inside the screen, above the dock, remembered ---- */
  s = await seen(page);
  const from = s.card;
  const to = { x: from.x > s.screen.w / 2 ? 30 : s.screen.w - 60, y: from.y + (vp.touch ? 330 : 360) };
  await drag(grip(from), { x: to.x, y: to.y });
  s = await seen(page);
  check(`${tag}: dragged by ${vp.touch ? 'finger' : 'mouse'}, it is at another spot, whole inside the screen`, (Math.abs(s.card.x - from.x) > 30 || Math.abs(s.card.y - from.y) > 30) && inside(s), JSON.stringify([from.x, from.y, s.card.x, s.card.y]));
  await drag(grip(s.card), { x: grip(s.card).x, y: s.screen.h + 300 });
  s = await seen(page);
  check(`${tag}: dragged past the bottom it stops above the dock, never over it`, inside(s) && s.card.b <= s.dock.y + 0.5, JSON.stringify([s.card.b, s.dock.y]));
  await drag(grip(s.card), { x: -200, y: -200 });
  s = await seen(page);
  check(`${tag}: dragged past a corner it stays inside the screen`, inside(s));
  // (and back to a spot clear of the icons, where it is left for the rest of the run)
  await drag(grip(s.card), { x: vp.touch ? 60 : s.screen.w * 0.3, y: s.screen.h * 0.45 });
  s = await seen(page);
  check(`${tag}: dropped on an empty part of the desktop, it is there, clear of the icons`, inside(s) && s.tiles.every((t: any) => !over(s.card, t)), JSON.stringify([s.card.x, s.card.y]));
  const spotKept = { x: s.card.x, y: s.card.y };
  await shot('05-dragged');
  await open('brett');
  s = await seen(page);
  check(`${tag}: its spot is remembered: the same after the page is loaded again`, Math.abs(s.card.x - spotKept.x) < 2 && Math.abs(s.card.y - spotKept.y) < 2, JSON.stringify([spotKept, s.card.x, s.card.y]));

  /* ---- the screen turns: still small, still inside, its spot for that shape of screen its own ---- */
  await page.setViewportSize(vp.turned);
  await sleep(900); await settle();
  s = await seen(page);
  check(`${tag}: the screen turned: the card is whole inside it, above the dock, its tip whole`, inside(s) && s.card.whole && s.sideways <= 1, JSON.stringify([s.card, s.screen]));
  if (vp.touch) check(`${tag}: on its side it is under half the width and as low as its presses allow (about a third of the short side)`, s.card.w <= s.screen.w * 0.5 && s.card.h <= s.screen.h * 0.36, `${Math.round(s.card.w)}x${Math.round(s.card.h)} of ${s.screen.w}x${s.screen.h} (${Math.round((s.card.h / s.screen.h) * 100)}% high)`);
  console.log(`${tag}: the screen turned, the card is ${Math.round(s.card.w)} x ${Math.round(s.card.h)} px of ${s.screen.w} x ${s.screen.h} (${Math.round((s.card.w / s.screen.w) * 100)}% wide, ${Math.round((s.card.h / s.screen.h) * 100)}% high)`);
  await shot('06-the-screen-turned');
  await page.setViewportSize({ width: vp.width, height: vp.height });
  await sleep(900); await settle();
  s = await seen(page);
  check(`${tag}: turned back, it is where it was put`, Math.abs(s.card.x - spotKept.x) < 2 && Math.abs(s.card.y - spotKept.y) < 2);

  /* ---- the text size turned up ---- */
  // (a) as a phone's own text size setting does it: the words 30% bigger, the presses and the grid as they were
  const fontOf = () => page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('[data-axf-widget="tips"] .amberx-widget__text')!).fontSize));
  const fontBefore = await fontOf();
  await page.evaluate((px: number) => {
    // (a rule put into the page's own stylesheet: the page lets no style in from anywhere else)
    const sheet = [...document.styleSheets].find((x) => { try { return x.cssRules.length > 0; } catch { return false; } })!;
    (window as any).__big = [sheet, sheet.insertRule(`[data-axf-widget] :is(.fx-text, .fx-heading, .fx-btn), #amberx-view .amberx-tile { font-size: ${px * 1.3}px !important; }`, sheet.cssRules.length)];
    window.dispatchEvent(new Event('resize'));
  }, fontBefore);
  await sleep(700); await settle();
  check(`${tag}: (the text size is really turned up: the tip's words are 30% bigger)`, (await fontOf()) >= fontBefore * 1.25, `${fontBefore} → ${await fontOf()}`);
  let bigWhole = true; let bigWorst = 0;
  for (let i = 0; i < total; i++) { s = await seen(page); bigWhole = bigWhole && s.card.whole && inside(s); bigWorst = Math.max(bigWorst, s.card.h); if (i === 0) await shot('07-text-size-up'); await pressPart('next'); }
  check(`${tag}: with the text size turned up (130%) every tip is still whole on the card, inside the screen, above the dock`, bigWhole, `${Math.round(bigWorst)} px high at most`);
  if (vp.touch) check(`${tag}: …and it is still never the full width, and under four tenths of the height with the longest tip`, s.card.w <= s.screen.w * 0.6 && bigWorst <= s.screen.h * 0.4, `${Math.round(bigWorst)} of ${s.screen.h}`);
  // (b) the look's own base size 30% up: words, presses and the grid all grow together
  await page.evaluate(() => {
    const [sheet, at] = (window as any).__big; sheet.deleteRule(at);
    const root = document.documentElement;
    root.style.setProperty('--fx-font-size', `${parseFloat(getComputedStyle(root).getPropertyValue('--fx-font-size')) * 1.3}px`);
    window.dispatchEvent(new Event('resize'));
  });
  await sleep(900); await settle();
  s = await seen(page);
  check(`${tag}: with the look's own text size 30% up the card grows with it and is still whole, inside the screen, above the dock`, (await fontOf()) >= fontBefore * 1.25 && s.card.whole && inside(s) && s.sideways <= 1, JSON.stringify([await fontOf(), s.card.w, s.card.h]));
  if (vp.touch) check(`${tag}: …with every press still big enough for a finger, and never the full width`, s.card.buttons.every((b: any) => b.w >= 43.5 && b.h >= 43.5) && s.card.w <= s.screen.w * 0.75, `${Math.round(s.card.w)} of ${s.screen.w}`);
  await shot('07b-look-text-size-up');
  await open('brett');

  /* ---- the X: away until the desktop opens again under the rules there are ---- */
  s = await seen(page);
  await pressPart('close');
  s = await seen(page);
  check(`${tag}: the X puts it away`, !s.card && (await tipsState('brett')).away === true && s.said === '');
  await open('brett', false);
  check(`${tag}: the desktop opened again within the hour: the tips do not come back by themselves`, !(await seen(page)).card);
  await shot('08-put-away');

  /* ---- back from the desktop's menu, and by voice ---- */
  await sleep(400);
  const again = (await emptySpot())!;
  await menuOn(again.x, again.y);
  await pick('Tips');
  s = await seen(page);
  check(`${tag}: Tips in the desktop's hold menu brings it back, where it was put, taking no focus`, !!s.card && Math.abs(s.card.x - spotKept.x) < 2 && Math.abs(s.card.y - spotKept.y) < 2 && !s.focusIn && s.backdrops === 0);
  let v = await say('close the tips'); await open('brett', false);
  check(`${tag}: by voice: "close the tips" puts it away`, v.ok && !(await seen(page)).card, v.message);
  v = await say('show me the tips'); await open('brett');
  s = await seen(page);
  check(`${tag}: by voice: "show me the tips" brings it back and says the tip`, v.ok && !!s.card && String(v.message).includes(s.card.text), v.message);
  v = await say('next tip'); await open('brett');
  check(`${tag}: by voice: "next tip" turns it`, v.ok && (await seen(page)).card.text !== s.card.text && String(v.message) === (await seen(page)).card.text, v.message);

  /* ---- the keyboard ---- */
  if (!vp.touch) {
    s = await seen(page);
    await page.locator('[data-axf-widget="tips"]').focus();
    await page.keyboard.press('ArrowRight'); await settle();
    const next = await seen(page);
    check(`${tag}: by keyboard: the right arrow on the card is the next tip, and the card keeps the focus, in sight`, next.card.text !== s.card.text && next.focusIn && await page.evaluate(() => { const c = getComputedStyle(document.activeElement!); return c.outlineStyle !== 'none' && parseFloat(c.outlineWidth) > 0; }));
    await page.keyboard.press('ArrowLeft'); await settle();
    check(`${tag}: …the left arrow is the one before`, (await seen(page)).card.text === s.card.text);
    await page.keyboard.press('Tab');
    const tabbed = await page.evaluate(() => document.activeElement?.getAttribute('data-axf-part'));
    check(`${tag}: …Tab goes through its presses`, ['more', 'close', 'previous', 'next', 'button'].includes(String(tabbed)), String(tabbed));
    await page.keyboard.press('Escape'); await settle();
    check(`${tag}: …Escape on the card is its X`, !(await seen(page)).card);
    await run('brett', 'amberx.tips.show'); await open('brett');
  }

  /* ---- the other person: their own card, at their own spot ---- */
  await open('sam');
  const sam = await seen(page);
  check(`${tag}: a second user's desktop has its own card, where a card starts: this one's spot is not theirs`, !!sam.card && (Math.abs(sam.card.x - spotKept.x) > 20 || Math.abs(sam.card.y - spotKept.y) > 20) && inside(sam) && sam.tiles.every((t: any) => !over(sam.card, t)), JSON.stringify([sam.card?.x, sam.card?.y, spotKept]));
  await drag(grip(sam.card), { x: grip(sam.card).x, y: sam.card.y + (vp.touch ? 420 : 300) });
  const samKept = (await seen(page)).card;
  await open('brett');
  s = await seen(page);
  check(`${tag}: …and theirs, moved, does not move this one's`, Math.abs(s.card.x - spotKept.x) < 2 && Math.abs(s.card.y - spotKept.y) < 2 && (Math.abs(samKept.x - s.card.x) > 20 || Math.abs(samKept.y - s.card.y) > 20));

  /* ---- both switches ---- */
  if (vp.touch) await pressPart('more'); else { await menuOn(grip(s.card).x, grip(s.card).y); }
  await page.waitForSelector('[data-axf-ctxmenu]');
  await pick('Don\'t show tips');
  s = await seen(page);
  const mine: any = await run('brett', 'amberx.tips.arrive', { device: { where: 'browser', touch: vp.touch } });
  check(`${tag}: Don't show tips, from its menu: the card goes, the person's own switch is off, and it is said with the way back`, !s.card && mine.tipsView.on === false && mine.tips.why === 'off' && await page.locator('#amberx-toasts', { hasText: 'Tips will not come up' }).count() === 1 && await page.locator('#amberx-toasts button', { hasText: 'Undo' }).count() === 1, JSON.stringify(mine.tips));
  await page.locator('#amberx-toasts button', { hasText: 'Undo' }).click(); await settle();
  check(`${tag}: …Undo turns them back on`, ((await run('brett', 'amberx.tips.arrive', {})) as any).tipsView.on === true);
  v = await say('turn off the tips');
  check(`${tag}: by voice: "turn off the tips" switches them off, and "turn on the tips" on again`, v.ok && ((await run('brett', 'amberx.tips.arrive', {})) as any).tipsView.on === false && (await say('turn on the tips')).ok && ((await run('brett', 'amberx.tips.arrive', {})) as any).tipsView.on === true, v.message);
  // the owner's: Tips for users, off for everybody else
  await run('sam', 'amberx.tips.close');
  for (const k of [...data.keys()]) if (k.startsWith('sam|') && k.endsWith('desk-tips.json')) data.delete(k); // (her hour starts over)
  const off: any = await run('brett', 'amberx.tips.users', { users: 'off' });
  await open('sam', false);
  check(`${tag}: the owner's Tips for users, off: a user's desktop opens with no card`, off.ok && !(await seen(page)).card);
  v = await say('show me the tips'); await open('sam');
  check(`${tag}: …asked for, a user's tips still come`, v.ok && !!(await seen(page)).card);
  await run('sam', 'amberx.tips.close');
  await run('brett', 'amberx.tips.users', { users: 'choice' });
  await open('sam');
  check(`${tag}: …each user chooses again: the card comes up when their desktop opens`, !!(await seen(page)).card);

  check(`${tag}: nothing went wrong on the page`, errors.length === 0, errors.join(' | '));
  await context.close();
}

await browser.close();
server.close();
console.log(`tips click-through: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
