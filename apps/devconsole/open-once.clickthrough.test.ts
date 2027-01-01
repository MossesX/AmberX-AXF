/**
 * Click-through of open-once (Brett, Dec 28 2026: "all the settings dialogues blink, like they flash different stuff"):
 * an animation plays once, when a dialog or a menu opens. The desktop draws the whole screen again with every answer,
 * the open dialog and its backdrop included; before this they faded or popped in again on every draw and the desktop
 * showed through. Now what was already open is marked (`data-fx-shown`, desk/draw.mjs) and framework/ui/axf.css keeps
 * it solid.
 *
 *   AXF_PLAYWRIGHT=<a playwright-core folder> npx -y tsx apps/devconsole/open-once.clickthrough.test.ts [--skins a,b] [--must-run]
 *
 * In a real browser, on the real host and page (the same in-memory stage as the tips click-through):
 *   - computer: Desktop settings opens with one entrance (the polish library's move); a redraw then leaves the dialog and its backdrop solid
 *     on every frame (never below full opacity, never moved), in every skin of the skins library, light and dark, and
 *     with every dialog, drawer and pop-up animation the behaviour themes can pick; the same for a right-click menu
 *   - phone: a hold on the desktop opens its menu solid from its first frame while the finger is still down, and it
 *     stays solid when the finger lifts; while it is open it sits above the dock
 * With no Playwright on the machine it says so and ends 0 (`SKIPPED`), unless `--must-run`.
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time
import http from 'node:http';
import { createRequire } from 'node:module';
import { createAppSettings } from '../../framework/core/amberx-settings';
import { createAmberxShell, type ShellStore } from '../../framework/core/amberx-shell';
import { createSkinPreview } from '../../framework/core/amberx-skins';
import { createSettingsPages, type SettingsOwner } from '../../framework/core/settings-page';
import skinsLibrary from '../../framework/libs/skins/library.json';
import { loadHostFiles } from './server/files';
import { HOST_DOMAIN, HOST_ENV, createHost, wallSign } from './server/host';

const argv = process.argv.slice(2);
const arg = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : ''; };
const MUST = argv.includes('--must-run');
const SKINS: string[] = arg('--skins') ? arg('--skins').split(',').filter(Boolean) : ['default', ...skinsLibrary.skins.presets];
const require = createRequire(import.meta.url);
let pw: any = null;
for (const name of [process.env.AXF_PLAYWRIGHT, 'playwright-core', 'playwright'].filter(Boolean)) { try { const m = require(name as string); if (m?.chromium) { pw = m; break; } } catch { /* the next one */ } }
if (!pw) { console.log('SKIPPED: no Playwright on this machine (set AXF_PLAYWRIGHT to a playwright-core folder).'); process.exit(MUST ? 1 : 0); }

let failed = 0; let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') { if (ok) { passed++; return; } failed++; console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`); }

/* ------------------------------------------------------------------ the stage */

const files = loadHostFiles();
const SECRET = 'open-once-stage-secret-0123456789abcdef01234567';
const env: Record<string, string> = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'open-once' };
const data = new Map<string, unknown>();
const store = (owner: string): ShellStore => ({
  value: async (rel, fallback = null) => (data.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${owner}|${rel}`))) : fallback),
  set: async (rel, v) => { data.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
  delete: async (rel) => { data.delete(`${owner}|${rel}`); },
});
const shell = createAmberxShell({ store });
const owners: SettingsOwner[] = [];
let skins: ReturnType<typeof createSkinPreview> | null = null;
const settings = createSettingsPages({ shell, settings: createAppSettings({ shell, desktop: true, assets: files.assets, store }), skins: () => skins, owners: () => owners, store, tips: { who: 'owner', policy: { get: async () => 'off' as const } }, widgets: { own: () => [] } });
skins = createSkinPreview({ shell, assets: files.assets, store });
for (const [id, label, icon] of [['notes', 'Notes', 'layers'], ['forecast', 'Forecast', 'home']] as const) {
  shell.install({ id, label, icon, kind: 'app' } as never);
  owners.push({ id, label, kind: 'app', manifest: { noSettings: `${label} has nothing to choose.` } });
}
const host = createHost({ shell, settings, skins, env: (n) => env[n], page: files.page, assets: files.assets });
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

/* ------------------------------------------------------------------ the browser */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch();
const OPEN = '.fx-backdrop, .fx-dialog, .fx-ctx';

/**
 * Watch every open dialog, backdrop and menu frame by frame for `ms` (after `kick`, run in the page): the lowest
 * opacity any of them had (itself and every box above it), and whether one was ever moved or scaled by an animation.
 */
const watch = (page: any, ms: number, kick: 'redraw' | 'none') => page.evaluate(async ({ ms, kick, OPEN }) => {
  for (const n of document.querySelectorAll(OPEN)) (n as any).__before = true;
  let least = 1; let moved = false; let frames = 0; let seen = 0;
  const shown = (n: Element) => { let o = 1; for (let x: Element | null = n; x && x !== document.documentElement; x = x.parentElement) o *= Number(getComputedStyle(x).opacity); return o; };
  const sample = () => {
    frames++;
    for (const n of document.querySelectorAll(OPEN)) {
      seen++;
      least = Math.min(least, shown(n));
      for (const a of n.getAnimations()) if (a.playState === 'running') { const t = getComputedStyle(n).transform; if (t && t !== 'none' && t !== 'matrix(1, 0, 0, 1, 0, 0)') moved = true; }
    }
  };
  if (kick === 'redraw') window.dispatchEvent(new Event('resize'));
  const end = performance.now() + ms;
  await new Promise<void>((done) => { const step = () => { sample(); if (performance.now() < end) requestAnimationFrame(step); else done(); }; requestAnimationFrame(step); });
  const now = [...document.querySelectorAll(OPEN)];
  return { least, moved, frames, seen, count: now.length, redrawn: now.length > 0 && now.every((n) => !(n as any).__before), marked: now.every((n) => n.hasAttribute('data-fx-shown')) };
}, { ms, kick, OPEN });

const setLook = (page: any, attrs: Record<string, string | null>) => page.evaluate((attrs) => {
  for (const [k, v] of Object.entries(attrs)) { if (v === null) document.documentElement.removeAttribute(k); else document.documentElement.setAttribute(k, v); }
}, attrs);

async function computer(skin: string, side: 'light' | 'dark', variants: boolean) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: side });
  await ctx.addInitScript('globalThis.__name = (f) => f;');
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.message));
  const tag = `${skin} ${side}`;
  await run('amberx.desktop.settings.close');
  await page.goto(`${base}/`); await page.waitForSelector('#amberx-view .amberx-tile'); await sleep(600);

  // Desktop settings, opened by voice the way a press opens it: it comes in once (its own animation, unmarked)
  await page.evaluate(() => fetch('api/shell/voice', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'desktop settings' }) }));
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await page.waitForSelector('[data-axf-settings-dialog-of] .fx-dialog', { timeout: 5000 });
  const first = await page.evaluate(() => { const d = document.querySelector('[data-axf-settings-dialog-of] .fx-dialog'); return { marked: d?.hasAttribute('data-fx-shown'), anims: d ? d.getAnimations().length : -1 }; });
  // (since the polish library, build p-61bbc6a4: it grows in from what was tapped, by one move of the library; it is
  // marked as shown from the start so the stylesheet's own opening animation does not play as well)
  // (no move at all is right too: the library does less by itself when frames drop, as on a busy box)
  check(`[${tag}] Desktop settings opens with one entrance: the polish library's move, the stylesheet's own animation not on top of it`, first.marked === true && first.anims <= 1, first);
  await sleep(800);

  const combos: Array<Record<string, string | null>> = variants
    ? [{}, ...['none', 'scale', 'fade', 'slide', 'slide-down'].flatMap((a) => ['modal', 'sheet', 'drawer'].map((d) => ({ 'data-fx-dialog-anim': a, 'data-fx-dialog': d, 'data-fx-drawer-open': d === 'drawer' ? 'slide' : null })))]
    : [{}];
  for (const look of combos) {
    if (Object.keys(look).length) await setLook(page, look);
    const w = await watch(page, 700, 'redraw');
    const at = `[${tag}${Object.keys(look).length ? ` ${look['data-fx-dialog-anim']}/${look['data-fx-dialog']}` : ''}]`;
    check(`${at} a redraw draws the settings dialog again (the case Brett saw)`, w.redrawn, w);
    check(`${at} and it stays solid on every frame: no fade, no pop, nothing showing through`, w.least >= 0.999 && !w.moved && w.marked, w);
  }
  await run('amberx.desktop.settings.close');
  await page.evaluate(() => window.dispatchEvent(new Event('resize'))); await sleep(500);

  // a right-click menu on the desktop: pops in once, then every draw leaves it as it is, with each pop-up animation
  await page.mouse.click(1180, 420, { button: 'right' });
  await page.waitForSelector('[data-axf-ctxmenu]');
  // (since the polish library, build p-61bbc6a4: a menu unfolds from where it was asked, once, inside the cap of
  // about a third of a second; from then on it is solid and in place)
  const menuFirst = await watch(page, 400, 'none');
  const menuThen = await watch(page, 300, 'none');
  check(`[${tag}] the desktop's menu unfolds once and is solid and in place from then on`, menuFirst.count === 1 && menuFirst.marked && menuThen.least >= 0.999 && !menuThen.moved && !menuThen.redrawn, [menuFirst, menuThen]);
  for (const pop of variants ? [null, 'none', 'fade', 'scale', 'slide'] : [null]) {
    await setLook(page, { 'data-fx-popup-open': pop });
    const w = await watch(page, 500, 'redraw');
    check(`[${tag} popup ${pop ?? 'asset'}] a redraw leaves the open menu solid and in place`, w.redrawn && w.least >= 0.999 && !w.moved && w.marked, w);
  }
  await page.keyboard.press('Escape');
  check(`[${tag}] the page logged no error`, errors.length === 0, errors);
  await ctx.close();
}

async function phone() {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await ctx.addInitScript('globalThis.__name = (f) => f;');
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await page.goto(`${base}/`); await page.waitForSelector('#amberx-view .amberx-tile'); await sleep(600);
  // a finger held low on an empty spot, near the dock: the menu opens while it is still down
  const dock = await page.evaluate(() => { const r = document.getElementById('amberx-dock')!.getBoundingClientRect(); return { top: r.top }; });
  const at = { x: 300, y: Math.max(200, dock.top - 30) };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
  await page.waitForSelector('[data-axf-ctxmenu]', { timeout: 3000 });
  const held = await watch(page, 400, 'none');
  check('[phone] the hold menu is solid from the start while the finger is down', held.least >= 0.999, held);
  const above = await page.evaluate(() => {
    const m = document.querySelector('[data-axf-ctxmenu]')!.getBoundingClientRect();
    const z = (id: string) => Number(getComputedStyle(document.getElementById(id)!).zIndex) || 0;
    // every point of the menu is the menu's own: the dock (or its bottom edge) never shows over it
    const pts = [[0.5, 0.5], [0.1, 0.9], [0.9, 0.9], [0.5, 0.98]].map(([a, b]) => document.elementFromPoint(m.left + m.width * a, m.top + m.height * b));
    return { windows: z('amberx-windows'), dock: z('amberx-dockrow'), edge: z('amberx-dockedge'), ours: pts.every((p) => !!p?.closest('[data-axf-ctxmenu]')) };
  });
  check('[phone] the open menu is above the dock and its edge', above.ours && above.windows > Math.max(above.dock, above.edge, 56), above);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const lifted = await watch(page, 700, 'none');
  check('[phone] and it stays solid when the finger lifts', lifted.count > 0 && lifted.least >= 0.999, lifted);
  await ctx.close();
}

try {
  await phone();
  for (const skin of SKINS) {
    const r = await run('amberx.appearance.skin', { skin });
    if (r?.ok === false) { check(`skin ${skin} can be worn`, false, r); continue; }
    for (const side of ['light', 'dark'] as const) {
      await run('amberx.appearance.side', { side });
      await computer(skin, side, skin === 'default' && side === 'light');
    }
  }
} finally {
  await browser.close();
  server.close();
}
console.log(`open-once click-through: ${passed} passed, ${failed} failed (${SKINS.length} skins, light and dark)`);
process.exit(failed ? 1 : 0);
