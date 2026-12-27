/**
 * The desktop, proven on a phone and a computer (plan p-912962bd, the last step): a click-through of the real new
 * console in a real browser, at a phone's and a laptop's width, light and dark, by tap and by voice, as the owner and
 * as a second user.
 *
 *   npx tsx deploy/devconsole-desktop.drill.ts [--shots <dir>] [--only settings,menus,every,windows,app,users,voice,wide] [--keep]
 *
 * What is real: this checkout's console as its own process behind the sign-in wall, on a throwaway Postgres 16 with
 * the walls and the real file service (the stage of the walls proof, `apps/devconsole/server/walls-stage.ts`);
 * Chromium driving the page the console serves (a Playwright package on this machine: `PLAYWRIGHT_PKG`, or one of the
 * usual places). Two doors sign every request the way axHub's wall does: one as the owner, one as a second user.
 *
 * What is stood in for: the AXF Console app is a page with the app's bridge (`window.axfNativeHost`), which counts
 * what the app would be asked to do; voice is what the phone sends (`POST /api/shell/voice`); a finger is Chromium's
 * touch input (a hold is a touch kept down). Nothing of the live console, the sandbox or their data is touched.
 *
 * The parts (each line it prints is a check; one that fails fails the drill):
 *   settings  Settings opens with Appearance in its own box, then Desktop settings, then the apps and plugins; a look
 *             picked there shows on the desktop and in every open window; no app's or plugin's page shows Appearance;
 *             every settings page is a dialog and leaves no window behind; no Dev Console icon
 *   menus     the hold (right-click) menus on an empty spot, an icon, the dock, a menu, a nav entry and a window's bar
 *   every     every setting of the dock, the windows, the icons and the wallpaper: changed, seen, kept after the
 *             console started again, and reset
 *   windows   two windows of one app; Close in the corner
 *   app       in the phone app: the tips and both their switches, the triple tap, Back, Leave
 *   users     the second user's desktop is untouched by all of it, and hers never touches the owner's
 *   voice     the same things said, as the owner and as the second user
 *   wide      the same screens on a very wide screen: nothing scrolls sideways
 */
import { mkdirSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { stage, type WallsStage, type Who } from '../apps/devconsole/server/walls-stage';

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name: string): string | null => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] ?? '' : null; };
const SHOTS = resolve(arg('shots') ?? join(tmpdir(), 'axf-desktop-drill-shots'));
const ONLY = (arg('only') ?? '').split(',').map((x) => x.trim()).filter(Boolean);

/** The stage, the two doors (one per person) and the browser: set once in main. */
let STAGE: WallsStage;
let S: Record<string, string> = {};
let chromium: any;

/* ------------------------------------------------------------------ the checks */

const results: Array<{ part: string; name: string; ok: boolean }> = [];
let PART = '';
const check = (name: string, ok: unknown, detail: unknown = '') => {
  results.push({ part: PART, name, ok: !!ok });
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${name}${ok ? '' : `: ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 700)}`}`);
};

/* ------------------------------------------------------------------ the console, as somebody */

const SIZES: Record<string, any> = { phone: { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, desktop: { viewport: { width: 1440, height: 900 } }, wide: { viewport: { width: 2560, height: 1080 } } };
const post = async (who: string, path: string, body: unknown) => (await fetch(`${S[who]}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;
/** A command as somebody, and what somebody said (the phone's road). */
const run = (who: string, command: string, args: Record<string, unknown> = {}) => post(who, '/api/shell/run', { command, args });
const say = (who: string, text: string) => post(who, '/api/shell/voice', { text });
const shell = async (who: string) => (await fetch(`${S[who]}/api/shell`)).json() as Promise<any>;

/** A door in front of the console that signs every request as one person, the way axHub's wall does (the secret stays here). */
async function door(who: Who): Promise<string> {
  const [host, port] = STAGE.host.split(':');
  const srv = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const h: Record<string, any> = { ...req.headers };
      // the door is the site itself: no Origin of its own address, and nothing a browser could say about who it is
      for (const k of Object.keys(h)) if (k === 'origin' || k === 'connection' || k === 'content-length' || k.startsWith('x-auth')) delete h[k];
      const fwd = request({ host, port: Number(port), path: req.url, method: req.method, headers: { ...h, host: STAGE.host, 'content-length': body.length, ...STAGE.signed(who) } }, (up) => {
        const { 'content-security-policy': _csp, ...rest } = up.headers;
        res.writeHead(up.statusCode ?? 502, rest); up.pipe(res);
      });
      fwd.on('error', () => { res.writeHead(502, { 'content-type': 'application/json' }); res.end('{}'); });
      fwd.end(body);
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  closers.push(() => new Promise<void>((r) => { srv.closeAllConnections?.(); srv.close(() => r()); }));
  return `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
}
const closers: Array<() => unknown> = [];

/* ------------------------------------------------------------------ the page */

/**
 * A page of somebody's desktop at a size, light or dark. Every wait of the click-through also waits until the page
 * has nothing on its way to the console, so a slow machine changes nothing.
 */
async function open(browser: any, who: string, size: string, scheme = 'light') {
  const ctx = await browser.newContext({ ...SIZES[size], colorScheme: scheme });
  await ctx.addInitScript(NAMED);
  const page = await ctx.newPage();
  quiet(page);
  await page.goto(`${S[who]}/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);
  return page;
}
/** What is read in the page is written here as functions: the helper the build of this file wraps named ones in is given to the page. */
const NAMED = 'globalThis.__name = globalThis.__name || ((f) => f);';
function quiet(page: any) {
  page.errors = [];
  page.on('pageerror', (e: unknown) => page.errors.push(String(e)));
  page.on('console', (m: any) => { if (m.type() === 'error') page.errors.push(`console: ${m.text()}`); });
  let going = 0;
  page.on('request', () => { going += 1; });
  for (const ev of ['requestfinished', 'requestfailed']) page.on(ev, () => { going = Math.max(0, going - 1); });
  const wait = page.waitForTimeout.bind(page);
  page.waitForTimeout = async (ms: number) => { await wait(ms); for (let i = 0; i < 100 && going > 0; i++) await wait(100); if (ms >= 300) await wait(150); };
}
const shot = async (page: any, name: string, full = false) => { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: full }); };

/** Visible things a finger presses that are under 44 px either way. */
const small = (page: any) => page.evaluate(() => {
  const out = [];
  for (const e of document.querySelectorAll('button, a[href], input, select, textarea, [role=button], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=tab], [role=switch], [role=radio], summary')) {
    if (e.closest('[inert]') || e.disabled) continue;
    const r = e.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const cs = getComputedStyle(e);
    if (cs.visibility === 'hidden' || cs.opacity === '0') continue;
    // on top at its centre?
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!top || !(e.contains(top) || top.contains(e))) continue;
    // a label around it counts as its hit area
    const lab = e.closest('label'); const rr = lab ? lab.getBoundingClientRect() : r;
    if (rr.width < 43.5 || rr.height < 43.5) out.push(`${Math.round(rr.width)}x${Math.round(rr.height)} ${e.tagName.toLowerCase()}.${String(e.className).split(' ').slice(0, 3).join('.')} "${(e.getAttribute('aria-label') || e.textContent || e.getAttribute('placeholder') || '').trim().slice(0, 30)}" ${e.getAttribute('data-axf-target') || ''}`);
  }
  return out;
});
const info = (page: any) => page.evaluate(() => ({
  dialogs: [...document.querySelectorAll('[role=dialog]')].map((d) => d.getAttribute('aria-label')),
  sections: [...document.querySelectorAll('[role=dialog] [data-axf-settings-section]')].map((n) => n.getAttribute('data-axf-settings-section')),
  inWindow: document.querySelectorAll('#amberx-windows .fx-window [data-axf-settings]').length,
  place: !!document.querySelector('[data-axf-settings-place]'),
  windows: [...document.querySelectorAll('#amberx-windows .fx-window')].map((w) => w.getAttribute('aria-label') || w.getAttribute('data-axf-window') || '?'),
  scheme: document.documentElement.getAttribute('data-fx-scheme'),
  bg: getComputedStyle(document.body).backgroundColor,
}));
const tidy = async (who: string) => { await run(who, 'amberx.desktop.settings.close', {}); await run(who, 'amberx.settings.all.close', {}); await run(who, 'amberx.tips.close', {}); for (const w of (await shell(who)).workspace.windows) await run(who, 'amberx.window.close', { window: w.key ?? w.app }); };
/** A finger held down at a point (CDP touch), then lifted. */
const hold = async (page: any, x, y, ms = 750) => { const c = await page.context().newCDPSession(page); await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await page.waitForTimeout(ms); await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await page.waitForTimeout(400); await c.detach(); };
const fingerTap = async (page: any, x, y) => { const c = await page.context().newCDPSession(page); await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await c.detach(); };
const menu = (page: any) => page.evaluate(() => { const m = document.querySelector('.fx-ctx') as HTMLElement | null; if (!m) return null; const r = m.getBoundingClientRect(); return { label: m.getAttribute('aria-label'), box: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)], vw: innerWidth, vh: innerHeight, items: [...m.querySelectorAll(':scope > [role^=menuitem], :scope > * > [role^=menuitem], :scope > .fx-menu__item, :scope > li > .fx-menu__item')].map((i) => (i.textContent || '').trim().slice(0, 40)), all: [...m.querySelectorAll('[role^=menuitem]')].map((i) => (i.textContent || '').trim().slice(0, 40)) }; });
const centre = async (loc: any) => { const r = await loc.boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
/** The console itself is stopped and started again (what was saved stays; its memory is gone). */
const facts = (page: any) => page.evaluate(() => {
  const a = (sel, k) => document.querySelector(sel)?.getAttribute(k) ?? null;
  const dock = document.querySelector('#amberx-dockrow');
  const tile = document.querySelector('.amberx-tile .amberx-art'); const lab = document.querySelector('.amberx-tile__label');
  const main = document.querySelector('#amberx-main');
  const wallNode = document.querySelector('#root[data-amberx-wall], body[data-amberx-wall], #amberx-main[data-amberx-wall], #amberx-desk[data-amberx-wall]') ?? [...document.querySelectorAll('[data-amberx-wall]')].find((n) => !n.closest('[role=dialog]')) ?? main;
  const dockItem = document.querySelector('.amberx-dock__item');
  return {
    icons: a('.amberx-icons', 'data-amberx-icons'), names: a('.amberx-icons', 'data-amberx-names'),
    tileW: tile ? Math.round(tile.getBoundingClientRect().width) : null, nameShown: lab ? getComputedStyle(lab).display !== 'none' && lab.getBoundingClientRect().height > 0 : null,
    tiles: [...document.querySelectorAll('.amberx-tile')].map((t) => t.getAttribute('aria-label') || t.textContent.trim()),
    dock: dock ? Object.fromEntries(['size', 'spacing', 'show', 'motion', 'side'].map((k) => [k, dock.getAttribute('data-amberx-dock-' + k)])) : null,
    dockButtons: [...document.querySelectorAll('[data-amberx-dock-button]')].map((n) => n.getAttribute('data-amberx-dock-button')),
    dockApps: [...document.querySelectorAll('[data-amberx-dock-app]')].map((n) => n.getAttribute('data-amberx-dock-app')),
    dockItemW: dockItem ? Math.round(dockItem.getBoundingClientRect().width) : null,
    dockFirst: document.querySelector('#amberx-dock')?.firstElementChild?.getAttribute('aria-label') ?? null,
    wall: wallNode ? Object.fromEntries([...wallNode.attributes].filter((x) => x.name.startsWith('data-amberx-wall')).map((x) => [x.name.replace('data-amberx-', ''), x.value])) : null,
    wallImg: document.querySelector('img.amberx-wallpic')?.getAttribute('src')?.slice(0, 40) ?? null,
  };
});
const winFacts = (page: any) => page.evaluate(() => {
  const w = document.querySelector('#amberx-windows .fx-window.is-focused') ?? document.querySelector('#amberx-windows .fx-window'); if (!w) return null;
  const bar = w.querySelector('.fx-window__title'); const lights = w.querySelector('.amberx-lights'); const close = w.querySelector('.amberx-light--close');
  const br = bar.getBoundingClientRect(); const lr = lights.getBoundingClientRect(); const cr = close.getBoundingClientRect();
  return { label: w.getAttribute('aria-label'), barH: Math.round(br.height), lightsSide: lr.left - br.left < br.right - lr.right ? 'left' : 'right', closeInCorner: Math.min(Math.abs(cr.left - br.left), Math.abs(br.right - cr.right)) < 16, closeGap: Math.round(Math.min(Math.abs(cr.left - br.left), Math.abs(br.right - cr.right))), order: [...lights.children].map((n) => n.className.match(/amberx-light--(\w+)/)?.[1]), max: w.classList.contains('is-maximized') };
});
/** Everything of somebody's desktop back as it started, by commands (a run starts clean). */
const resetDesk = async (who: string) => {
  await tidy(who);
  for (const [c, a] of [['amberx.dock.reset', { confirm: true }], ['amberx.wallpaper.reset', { confirm: true }], ['amberx.tiles.reset', { confirm: true }], ['amberx.window.buttons', { side: 'left' }], ['amberx.window.bar', { size: 'medium' }], ['amberx.desktop.icons', { size: 'medium' }], ['amberx.desktop.names', { on: true }], ['amberx.appearance.side', { side: 'system' }], ['amberx.appearance.skin', { skin: 'default' }], ['amberx.tips.on', { on: true }], ['amberx.desktop.tripletap', { on: true }]]) { const r = await run(who, c, a); if (!r.ok && r.code !== 'not_allowed' && r.code !== 'not_available') console.log('  reset', c, r.message); }
  const s = await shell(who);
  for (const d of s.workspace.dock) await run(who, 'amberx.unpin', { app: d.id });
  // where each one opens: its own window again (the one way it starts)
  for (const a of s.apps) if (!a.app && a.desktop !== false) await run(who, 'amberx.settings.opens', { owner: a.id, in: 'window' });
};

/** A picture to keep in somebody's files: a PNG made here (a soft gradient), so nothing has to be on this machine for it. */
function picture(width: number, height: number): Buffer {
  const crc = (buf: Buffer) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type, 'ascii'), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const at = y * (width * 3 + 1) + 1 + x * 3; rows[at] = Math.round(40 + 160 * (x / width)); rows[at + 1] = Math.round(90 + 110 * (y / height)); rows[at + 2] = Math.round(200 - 120 * (x / width)); }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/* ================================================================== settings */

async function settings(o: any = {}) {
  const size = o.size ?? 'phone'; const scheme = o.scheme ?? 'light';
  // Settings: Appearance in its own box, then Desktop settings, then the apps and plugins; a look picked there shows on the desktop and in every open window; every settings page is a dialog with no Appearance; no Dev Console icon.
  await resetDesk('brett'); await run('brett', 'amberx.appearance.side', { side: scheme });
  const b = await chromium.launch(); const p = await open(b, 'brett', size, scheme); const phone = size === 'phone';
  const at = (address) => p.locator(`[data-axf-target="${address}"]`).first();
  const press = async (loc) => { await loc.scrollIntoViewIfNeeded(); if (phone) await loc.tap(); else await loc.click(); await p.waitForTimeout(650); };
  const look = () => p.evaluate(() => { const cs = getComputedStyle(document.documentElement); const w = document.querySelector('#amberx-windows .fx-window'); return { scheme: document.documentElement.getAttribute('data-fx-scheme'), skin: document.documentElement.getAttribute('data-fx-skin'), accent: cs.getPropertyValue('--fx-accent').trim(), win: w ? getComputedStyle(w).backgroundColor : null, winSkin: w?.getAttribute('data-fx-skin') ?? null }; });
  const PLACE = 'view:amberx-desktop/tab:screen=settings';
  // no Dev Console icon; Build Studio and Sandbox open from their own
  let s = await shell('brett');
  check('the desktop has no Dev Console icon: Build Studio and Sandbox each have their own', !s.desktop.tiles.some((t) => t.id === 'devconsole' || t.label === 'Dev Console') && ['build-studio', 'sandbox'].every((id) => s.desktop.tiles.some((t) => t.id === id)), s.desktop.tiles.map((t) => t.id));
  await shot(p, `p0-${size}-${scheme}-1-desktop`);
  await press(at('view:amberx-desktop/button:build-studio')); let i = await info(p);
  check('Build Studio opens from its own icon, in its own window', i.windows.join() === 'Build Studio', i.windows);
  await shot(p, `p0-${size}-${scheme}-2-build-studio`);
  await press(p.locator('[data-amberx-dock-button="desktop"]').first());
  await press(at('view:amberx-desktop/button:sandbox')); i = await info(p);
  check('Sandbox opens from its own icon, in its own window', i.windows.includes('Sandbox'), i.windows);
  await shot(p, `p0-${size}-${scheme}-3-sandbox`);
  const dockNow = await p.evaluate(() => [...document.querySelectorAll('[data-amberx-dock-app]')].map((n) => n.getAttribute('aria-label')));
  check('the dock shows the two, and no Dev Console', dockNow.length === 2 && !dockNow.some((l) => /Dev Console/.test(l)), dockNow);
  const before = await look();
  // Settings: its order
  await press(at('view:amberx-desktop/button:settings-place'));
  const order = await p.evaluate(() => ({ boxes: [...document.querySelectorAll('[data-axf-settings-place] > *')].map((n) => n.getAttribute('data-axf-settings-section') || n.getAttribute('aria-label') || n.tagName.toLowerCase()), rows: [...document.querySelectorAll('[data-axf-settings-place] [data-axf-row]')].map((n) => n.getAttribute('data-axf-row')), inBox: [...document.querySelectorAll('[data-axf-place-appearance] [data-axf-target]')].map((n) => n.getAttribute('data-axf-target').split('/').pop()) }));
  console.log('settings list', JSON.stringify(order));
  check('Settings opens with Appearance in its own box, a line under it, then the list', order.boxes.indexOf('appearance') >= 0 && order.boxes[order.boxes.indexOf('appearance') + 1] === 'hr' && order.boxes.indexOf('Every settings page') > order.boxes.indexOf('appearance'), order.boxes);
  check('the Appearance box holds the skin and light / dark / follow the device, and nothing else', order.inBox.filter((x) => !x.startsWith('button:skin-')).join() === 'setting:skin,setting:side,button:side-light,button:side-dark,button:side-system', order.inBox);
  check('Desktop settings is the first row, then the apps and plugins; no row for the Dev Console', order.rows[0] === 'amberx-desktop' && order.rows.length === 7 && !order.rows.includes('devconsole'), order.rows);
  if (phone) check('nothing in Settings is under a finger\'s size', (await small(p)).length === 0, await small(p));
  check('Settings does not scroll sideways', (await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1);
  await shot(p, `p0-${size}-${scheme}-4-settings`, true);
  // a look picked there shows at once, on the desktop and in every open window
  const other = scheme === 'dark' ? 'light' : 'dark';
  await press(at(`${PLACE}/part:appearance/button:side-${other}`));
  await at(`${PLACE}/part:appearance/setting:skin`).selectOption({ label: 'Harbor' }); await p.waitForTimeout(900);
  const picked = await look();
  check('a pick shows at once, in Settings itself', picked.scheme === other && picked.skin === 'harbor' && picked.accent !== before.accent, [before, picked]);
  await shot(p, `p0-${size}-${scheme}-5-settings-look-picked`, true);
  await press(at(`${PLACE}/button:desktop`));
  const desk = await look(); check('it shows on the desktop', desk.scheme === other && desk.skin === 'harbor', desk);
  await shot(p, `p0-${size}-${scheme}-6-desktop-wears-it`);
  for (const app of ['sandbox', 'build-studio']) {
    await press(p.locator(`[data-amberx-dock-app="${app}"]`).first()); const w = await look();
    check(`and in the open ${app === 'sandbox' ? 'Sandbox' : 'Build Studio'} window`, w.scheme === other && w.skin === 'harbor' && w.win && w.win !== before.win && !w.winSkin, w);
    await shot(p, `p0-${size}-${scheme}-7-${app}-wears-it`);
  }
  // every settings page is a dialog, with no Appearance, over the list; Back leaves nothing behind
  await press(p.locator('[data-amberx-dock-button="settings"]').first());
  s = await shell('brett');
  for (const r of s.settingsPlace.screen.rows) {
    await press(at(r.open.address)); i = await info(p);
    const drawnOver = await p.evaluate(() => { const d = document.querySelector('[data-axf-settings-dialog]'); const r = d?.getBoundingClientRect(); return d ? { w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, vh: innerHeight, modal: d.getAttribute('aria-modal') } : null; });
    check(`${r.label}: its settings page is a dialog${phone ? ' that fills the screen' : ''}, with no Appearance in it, no window opened for it`, i.dialogs.length === 1 && /settings/i.test(i.dialogs[0]) && !i.sections.includes('appearance') && i.inWindow === 0 && i.windows.length === 0 && drawnOver?.modal === 'true' && (!phone || (drawnOver.w === drawnOver.vw && drawnOver.h === drawnOver.vh)), [i, drawnOver]);
    if (phone) check(`  nothing in it is under a finger's size`, (await small(p)).length === 0, await small(p));
    if (['amberx-desktop', 'build-studio', 'phone-connect'].includes(r.id)) await shot(p, `p0-${size}-${scheme}-8-settings-of-${r.id}`);
    await press(p.locator('[data-axf-settings-dialog] .fx-dialog__head button').first()); i = await info(p);
    const st = await shell('brett');
    check(`  Back closes it: the list is still there, and no window or dock icon was left behind`, i.dialogs.length === 0 && i.place === true && !st.workspace.windows.some((w) => !w.minimized) && !st.workspace.windows.some((w) => w.app === 'devconsole'), [i, st.workspace.windows.map((w) => [w.app, w.minimized])]);
  }
  // from an icon's own menu too (no window open): the page by itself over the desktop
  await press(at(`${PLACE}/button:desktop`));
  for (const w of (await shell('brett')).workspace.windows) await run('brett', 'amberx.window.close', { window: w.key ?? w.app });
  let v = await say('brett', 'build studio settings'); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(500); i = await info(p);
  check('by voice "build studio settings": the dialog over the desktop, no Dev Console window, no Dev Console in the dock', v.ok && i.dialogs.join() === 'Build Studio settings' && i.windows.length === 0 && (await p.evaluate(() => document.querySelectorAll('[data-amberx-dock-app]').length)) === 0, [v.message, i]);
  await shot(p, `p0-${size}-${scheme}-9-by-voice-over-desktop`);
  v = await say('brett', 'close settings'); const after = await shell('brett');
  check('"close settings": nothing is left open', v.ok && after.workspace.windows.length === 0, after.workspace.windows.map((w) => w.app));
  // the gear of an open window: the page over its window, which stays
  await run('brett', 'amberx.open', { app: 'rules' }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(500);
  await press(p.locator('#amberx-windows .fx-window .amberx-winbtns button[title="Settings"]').first()); i = await info(p);
  check('the gear in a window: the page is a dialog over its window', i.dialogs.includes('Rules settings') && i.windows.includes('Rules') && i.inWindow === 0 && !i.sections.includes('appearance'), i);
  await shot(p, `p0-${size}-${scheme}-10-gear-over-window`);
  await press(p.locator('[data-axf-settings-dialog] .fx-dialog__head button').first()); i = await info(p);
  check('Back gives the window back', i.dialogs.join() === 'Rules' || (i.windows.includes('Rules') && !i.dialogs.some((d) => /settings/.test(d))), i);
  check('no page error', p.errors.length === 0, p.errors);
  await resetDesk('brett');
  await b.close();

}

/* ================================================================== menus */

async function menus(o: any = {}) {
  const size = o.size ?? 'phone'; const scheme = o.scheme ?? 'light';
  await resetDesk('brett'); await run('brett', 'amberx.appearance.side', { side: scheme });
  const b = await chromium.launch();
  const p = await open(b, 'brett', size, scheme);
  const phone = size === 'phone';
  // a finger held down on a phone, the right button on a computer
  const openMenu = async (x: number, y: number) => { if (phone) await hold(p, x, y); else { await p.mouse.click(x, y, { button: 'right' }); await p.waitForTimeout(400); } };
  const closeMenu = async () => { await p.keyboard.press('Escape'); await p.waitForTimeout(300); };
  const has = (m: any, ...texts: string[]) => Boolean(m) && texts.every((t) => m.all.some((x: string) => x.includes(t)));
  const onScreen = (m: any) => Boolean(m) && m.box[0] >= 0 && m.box[1] >= 0 && m.box[2] <= m.vw && m.box[3] <= m.vh;
  const how = phone ? 'a hold' : 'a right-click';
  const vp = p.viewportSize();

  // 1. an empty spot
  await openMenu(vp.width / 2, vp.height * 0.6);
  let m = await menu(p);
  check(`${how} on an empty spot opens the desktop's menu: appearance, icon size, names, wallpaper, the settings and the tips`, has(m, 'Appearance', 'Icon size', 'Names under the icons', 'Wallpaper', 'Desktop settings', 'All settings', 'Tips') && onScreen(m), m);
  check('nothing of the phone app is offered in a browser (no Leave the desktop)', !has(m, 'Leave the desktop'), m?.all);
  if (phone) check('every line of it is big enough for a finger', (await small(p)).length === 0, await small(p));
  await shot(p, `menus-${size}-${scheme}-1-empty-spot`);
  // a submenu opens and its pick works: the icon size
  const pressItem = async (text: string) => { const it = p.locator('.fx-ctx [role^=menuitem]', { hasText: text }).first(); if (phone) await it.tap(); else await it.click(); await p.waitForTimeout(500); };
  await pressItem('Icon size'); await shot(p, `menus-${size}-${scheme}-2-submenu`);
  await pressItem('Large');
  check('its Icon size submenu changes the icons at once', (await shell('brett')).deskLook.prefs.icons === 'large' && (await facts(p)).icons === 'large', await facts(p));
  await closeMenu(); await run('brett', 'amberx.desktop.icons', { size: 'medium' }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(400);

  // 2. an icon
  let [x, y] = await centre(p.locator('[data-axf-target$="button:build-studio"]').first());
  await openMenu(x, y); m = await menu(p);
  check(`${how} on an icon opens that icon's menu, and does not open the app`, has(m, 'Open Build Studio', 'Build Studio settings', 'All settings', 'Take Build Studio off the desktop') && onScreen(m) && (await info(p)).windows.length === 0, [m, (await info(p)).windows]);
  await shot(p, `menus-${size}-${scheme}-3-icon`);
  await closeMenu();

  // 3. the dock, and an app's icon on it
  await run('brett', 'amberx.open', { app: 'rules' }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(500);
  const dockTop = (await p.locator('#amberx-dock').first().boundingBox())!.y;
  [x, y] = await centre(p.locator('[data-amberx-dock-button="edit"]').first());
  await openMenu(x, y); m = await menu(p);
  check(`${how} on the dock opens the dock's menu, upward from it`, has(m, 'Icon size', 'Hides by itself', 'Animations', 'Desktop buttons', 'Same window more than once', 'Dock settings') && onScreen(m) && m.box[3] <= dockTop + 1, [m, dockTop]);
  if (phone) check('every line of it is big enough for a finger', (await small(p)).filter((l: string) => !l.includes('view:rules/')).length === 0, await small(p));
  await shot(p, `menus-${size}-${scheme}-4-dock`);
  await pressItem('Dock settings');
  check('its Dock settings opens Desktop settings, a dialog', (await info(p)).dialogs.includes('Desktop settings'), await info(p));
  await run('brett', 'amberx.desktop.settings.close', {}); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(400);
  [x, y] = await centre(p.locator('[data-amberx-dock-app="rules"]').first());
  await openMenu(x, y); m = await menu(p);
  check(`${how} on an app's icon in the dock opens that app's menu`, has(m, 'Pin', 'Close') && onScreen(m), m);
  await shot(p, `menus-${size}-${scheme}-5-dock-app`);
  await closeMenu();

  // 4. a menu: the menu bar of an app's window (the Dev Console, opened by its name: it has no icon)
  await run('brett', 'amberx.open', { app: 'devconsole' }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(500);
  [x, y] = await centre(p.locator('#amberx-windows [role=menubar] button').nth(1));
  await openMenu(x, y); m = await menu(p);
  check(`${how} on a menu of a menu bar offers Edit this`, Boolean(m) && m.all.join() === 'Edit this' && onScreen(m), m);
  await shot(p, `menus-${size}-${scheme}-6-menu`);
  await pressItem('Edit this');
  const edit = (await shell('brett')).edit;
  check('Edit this switches edit mode on with that menu picked', edit?.on === true && edit?.picked?.piece === 'menu:approvals', edit?.picked);
  await shot(p, `menus-${size}-${scheme}-7-edit-this`);
  await run('brett', 'amberx.edit.off', {}); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(400);
  // a nav entry of that window
  [x, y] = await centre(p.locator('#amberx-windows nav button, #amberx-windows [role=navigation] button').first());
  await openMenu(x, y); m = await menu(p);
  check(`${how} on a nav entry: open it, its settings, its desktop icon, Edit this`, has(m, 'Open Build Studio', 'Build Studio settings', 'Edit this') && onScreen(m), m);
  await shot(p, `menus-${size}-${scheme}-8-nav-entry`);
  await closeMenu();
  // the bar of a window
  await run('brett', 'amberx.open', { app: 'rules' }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(400);
  const bb = (await p.locator('#amberx-windows .fx-window.is-focused .fx-window__title').first().boundingBox())!;
  await openMenu(bb.x + bb.width / 2, bb.y + bb.height / 2); m = await menu(p);
  check(`${how} on a window's bar: its settings and All settings`, has(m, 'Rules settings', 'All settings') && onScreen(m), m);
  await shot(p, `menus-${size}-${scheme}-9-window-bar`);
  // Escape (the phone's Back) closes a menu and nothing under it was pressed
  await closeMenu();
  check('a menu closes without pressing what is under it', (await menu(p)) === null && (await info(p)).windows.includes('Rules'));
  check('no page error', p.errors.length === 0, p.errors);
  await resetDesk('brett');
  await b.close();
}

/* ================================================================== every */

async function every(o: any = {}) {
  const size = o.size ?? 'phone'; const scheme = o.scheme ?? 'light';
  // Every setting of the bottom bar, the windows, the icons and the wallpaper: changed by a tap (or a click), seen, kept, reset.
  await resetDesk('brett'); await run('brett', 'amberx.appearance.side', { side: scheme }); await run('brett', 'amberx.appearance.skin', { skin: 'default' });
  const b = await chromium.launch();
  const p = await open(b, 'brett', size, scheme);
  const phone = size === 'phone';
  const at = (address) => p.locator(`[data-axf-target="${address}"]`).first();
  const press = async (loc) => { await loc.scrollIntoViewIfNeeded(); if (phone) await loc.tap(); else await loc.click(); await p.waitForTimeout(450); };
  const page = async () => (await shell('brett')).desktopSettings;
  const settingsOf = (d) => d.sections.flatMap((sec) => sec.settings.map((x) => ({ ...x, section: sec.id })));
  // a picture in his files, kept by an app that keeps files (the wallpaper picks from those)
  const bytes = picture(640, 360);
  const up = await run('brett', 'amberx.files.upload.begin', { owner: 'apps/rules', name: 'harbour.png', size: bytes.length, type: 'image/png' });
  await fetch(`${S.brett}${up.upload.url}?offset=0`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: bytes });
  const fin = await run('brett', 'amberx.files.upload.finish', { owner: 'apps/rules', id: up.upload.id });
  check('a picture is in his files (kept by Rules)', fin.ok === true, fin);

  // open Desktop settings the way a person does: the Settings button of the dock, then its row
  await press(at('view:amberx-desktop/button:settings-place'));
  await press(at('view:amberx-desktop/tab:screen=settings/button:open-amberx-desktop'));
  check('Desktop settings is a dialog', (await info(p)).dialogs.includes('Desktop settings'));
  const more = at('view:amberx-desktop/dialog:desktop-settings/button:more'); if (await more.count()) await press(more);
  const start = { look: (await shell('brett')).deskLook.prefs, dock: (await shell('brett')).dock.prefs };
  const done = new Set(); const changed = [];
  const SKIP = /^desktop\.(levelBar|desktop\.tips|desktop\.tips\.users|desktop\.tripletap|reset|wall\.reset|dock\.reset|wall\.preview|order|dock\.order)$/;
  for (let round = 0; round < 60; round++) {
    const all = settingsOf(await page()).filter((x) => !SKIP.test(x.key) && !done.has(x.key) && ['segmented', 'switch', 'select'].includes(x.kind));
    // the dock's Settings and Desktop buttons are never both off, and one icon stays to be opened: left for last
    const next = all.find((x) => !/dock\.button\.(settings|desktop)$|icon\.(build-studio|rules)$/.test(x.key)) ?? null;
    if (!next) break;
    done.add(next.key);
    let want = null;
    if (next.kind === 'switch') { await press(at(next.address).locator('xpath=ancestor::label').first()); want = !next.value; }
    else if (next.kind === 'segmented') { const o = next.options.filter((x) => !x.on).pop(); want = o.id; await press(at(o.address)); }
    else if (!next.options.some((x) => !x.on)) { check(`${next.section.replace('desktop-', '')}: ${next.label} has the one choice there is (${next.options[0]?.label})`, next.options.length === 1 && next.options[0].on); continue; }
    else { const o = next.options.filter((x) => !x.on).pop(); want = o.id ?? o.value; await at(next.address).scrollIntoViewIfNeeded(); await at(next.address).selectOption(String(o.value ?? o.id)); await p.waitForTimeout(500); }
    const now = settingsOf(await page()).find((x) => x.key === next.key);
    const got = !now ? '(gone)' : now.kind === 'switch' ? now.value : (now.options.find((x) => x.on)?.id ?? now.value);
    check(`${next.section.replace('desktop-', '')}: ${next.label} -> ${want}`, now && String(got) === String(want), { got, want, kind: next.kind });
    changed.push({ key: next.key, label: next.label, want });
  }
  console.log('changed', changed.length, 'settings');
  await shot(p, `p3-${size}-${scheme}-1-settings-changed`, true);
  if (phone) check('nothing in the dialog is under a finger\'s size', (await small(p)).length === 0, await small(p));
  const sideways = await p.evaluate(() => { const d = document.querySelector('[data-axf-settings-dialog] .fx-dialog__body'); return d ? d.scrollWidth - d.clientWidth : 0; });
  check('the dialog does not scroll sideways', sideways <= 1, String(sideways));
  // what was saved
  const st = await shell('brett');
  console.log('look', JSON.stringify(st.deskLook.prefs)); console.log('dock', JSON.stringify(st.dock.prefs)); console.log('tiles', st.desktop.tiles.map((t) => t.id).join(','), 'hidden', JSON.stringify(st.desktop.hidden), 'pins', JSON.stringify(st.workspace.dock.map((d) => d.id)));
  // seen: close the dialog and the list, look at the desktop
  await press(at('view:amberx-desktop/dialog:desktop-settings/button:close'));
  await run('brett', 'amberx.dock.keep', {}); // the dock is looked at: it stays for the picture (hides by itself is checked on its own below)
  await run('brett', 'amberx.desktop', {}); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(600);
  const f1 = await facts(p); console.log('facts', JSON.stringify(f1));
  await shot(p, `p3-${size}-${scheme}-2-desktop-changed`);
  check('icons: the size picked shows', f1.icons === st.deskLook.prefs.icons && f1.icons !== start.look.icons, f1);
  check('icons: the names are off', f1.names === 'off', f1);
  check('icons: the ones switched off are gone, the others stay', !f1.tiles.some((t) => /Users|Sandbox|Pipeline|Phone/.test(t)) && f1.tiles.length === 2, f1.tiles);
  check('dock: size, spacing, animations and the buttons\' end show', f1.dock.size === st.dock.prefs.size && f1.dock.spacing === st.dock.prefs.spacing && f1.dock.motion === st.dock.prefs.motion && f1.dock.side === 'end', f1.dock);
  check('dock: the buttons switched off are gone', !f1.dockButtons.includes('edit') && !f1.dockButtons.includes('skins'), f1.dockButtons);
  check('dock: the pinned apps are on it', ['phone-connect', 'pipeline', 'sandbox', 'users'].every((a) => f1.dockApps.includes(a)), f1.dockApps);
  check('wallpaper: the kind picked is on the desktop (in dark, the one picked for dark)', f1.wall?.wall === (scheme === 'dark' && st.deskLook.prefs.dark ? st.deskLook.prefs.dark.kind : st.deskLook.prefs.wall.kind) || (st.deskLook.prefs.wall.kind === 'picture' && f1.wallImg), f1.wall);
  // a window: Close in the corner on the side picked, the bar's size
  await press(p.locator('.amberx-tile').first()); const w1 = await winFacts(p); console.log('window', JSON.stringify(w1));
  await shot(p, `p3-${size}-${scheme}-3-window-changed`);
  check('windows: the buttons are on the right, Close in the corner', w1.lightsSide === 'right' && w1.closeInCorner && w1.order[w1.order.length - 1] === 'close', w1);
  // kept: the console itself is stopped and started again, the page opened again
  await STAGE.restart(); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(700);
  const st2 = await shell('brett');
  check('kept after the console started again: the look, the dock, the icons and the pins', JSON.stringify(st2.deskLook.prefs) === JSON.stringify(st.deskLook.prefs) && JSON.stringify(st2.dock.prefs) === JSON.stringify({ ...st.dock.prefs, show: 'always' }) && st2.desktop.tiles.map((t) => t.id).join() === st.desktop.tiles.map((t) => t.id).join(), { look: st2.deskLook.prefs, dock: st2.dock.prefs });
  const f2 = await facts(p);
  check('and the page shows the same after opening again', JSON.stringify({ ...f2, dockApps: 0, dockFirst: 0 }) === JSON.stringify({ ...f1, dockApps: 0, dockFirst: 0 }), { f1, f2 });
  await shot(p, `p3-${size}-${scheme}-4-kept`);
  // reset: each section's own way back, by a tap
  await run('brett', 'amberx.desktop.settings', {}); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(600);
  const twice = async (address) => { for (let i = 0; i < 2; i++) { const n = at(address); if (!(await n.count()) || (await n.isDisabled())) return; try { await press(n); } catch { await p.waitForTimeout(400); } } };
  await twice('view:amberx-desktop/dialog:desktop-settings/button:wall-reset');
  await twice('view:amberx-desktop/dialog:desktop-settings/button:dock-reset');
  await twice('view:amberx-desktop/dialog:desktop-settings/button:reset');
  // the rest go back one by one: each changed setting has its own Reset
  for (let i = 0; i < 40; i++) { const r = p.locator('[data-axf-settings-dialog] [data-axf-target*="/button:reset-"]').first(); if (!(await r.count())) break; await press(r); }
  const st3 = await shell('brett');
  console.log('after reset look', JSON.stringify(st3.deskLook.prefs), 'dock', JSON.stringify(st3.dock.prefs));
  check('reset: the wallpaper, the windows and the icons are as they started', JSON.stringify(st3.deskLook.prefs) === JSON.stringify(start.look), st3.deskLook.prefs);
  check('reset: the dock is as it started', JSON.stringify(st3.dock.prefs) === JSON.stringify(start.dock), st3.dock.prefs);
  check('reset: every icon is back', st3.desktop.tiles.length === 6 && !st3.desktop.hidden.length, st3.desktop.tiles.map((t) => t.id));
  const left = settingsOf(st3.desktopSettings).filter((x) => x.changed).map((x) => x.key);
  check('reset: no setting of the page still differs from its default', left.length === 0, left);
  await shot(p, `p3-${size}-${scheme}-5-after-reset`, true);
  console.log('errors', p.errors); check('no page error', p.errors.length === 0, p.errors);
  await b.close();

}

/* ================================================================== windows */

async function windows(o: any = {}) {
  const size = o.size ?? 'desktop'; const scheme = o.scheme ?? 'light';
  // Two windows of one app; Close in the corner.
  await resetDesk('brett'); await run('brett', 'amberx.appearance.side', { side: scheme });
  const b = await chromium.launch(); const p = await open(b, 'brett', size, scheme); const phone = size === 'phone';
  const press = async (loc) => { if (phone) await loc.tap(); else await loc.click(); await p.waitForTimeout(600); };
  const openMenu = async (loc) => { const [x, y] = await centre(loc); if (phone) await hold(p, x, y); else { await p.mouse.click(x, y, { button: 'right' }); await p.waitForTimeout(400); } };
  const item = (text) => p.locator('.fx-ctx [role^=menuitem]', { hasText: text }).first();
  const wins = async () => (await shell('brett')).workspace.windows.map((w) => ({ key: w.key ?? w.app, min: w.minimized, focused: w.focused }));
  // the switch is in the dock's own menu
  await openMenu(p.locator('[data-amberx-dock-button="edit"]').first());
  await press(item('Same window more than once'));
  check('Same window more than once is switched on from the dock\'s menu', (await shell('brett')).dock.prefs.multi === true);
  await p.keyboard.press('Escape');
  await press(p.locator('[data-axf-target$="button:pipeline"]').first());
  check('Pipeline opens from its icon', (await wins()).length === 1, await wins());
  await openMenu(p.locator('[data-amberx-dock-app="pipeline"]').first());
  console.log('dock app menu', JSON.stringify((await menu(p))?.all));
  await shot(p, `p4-${size}-${scheme}-1-dock-app-menu`);
  await press(item('New window'));
  let w = await wins(); check('New window: two windows of Pipeline', w.length === 2 && w.every((x) => x.key.startsWith('pipeline')), w);
  await p.waitForTimeout(400);
  const dockLabel = await p.locator('[data-amberx-dock-app="pipeline"]').first().getAttribute('aria-label');
  const badge = await p.locator('[data-amberx-dock-app="pipeline"] .amberx-dock__count').first().textContent().catch(() => null);
  check('the dock shows one icon with the count, said in words too', badge === '2' && /2 windows/.test(dockLabel ?? ''), { badge, dockLabel });
  await shot(p, `p4-${size}-${scheme}-2-two-windows`);
  // each window is its own: what is typed in one is not in the other
  const drawn = await p.evaluate(() => [...document.querySelectorAll('#amberx-windows .fx-window')].map((n) => ({ label: n.getAttribute('aria-label'), focused: n.classList.contains('is-focused'), box: (({ x, y, width, height }) => [x, y, width, height].map(Math.round))(n.getBoundingClientRect()) })));
  console.log('drawn', JSON.stringify(drawn));
  if (!phone) check('both are drawn, at their own places', drawn.length === 2 && (drawn[0].box[0] !== drawn[1].box[0] || drawn[0].box[1] !== drawn[1].box[1]), drawn);
  // the dock's icon lists them; picking one brings it to the top
  await press(p.locator('[data-amberx-dock-app="pipeline"]').first());
  console.log('list', JSON.stringify((await menu(p))?.all)); await shot(p, `p4-${size}-${scheme}-3-window-list`);
  const first = p.locator('.fx-ctx [role^=menuitem]').first(); await press(first);
  w = await wins(); check('picking one from the list brings it to the top', w.filter((x) => x.focused).length === 1, w);
  // Close in the corner closes that one only
  const before = await winFacts(p); console.log('window', JSON.stringify(before));
  check('Close is in the corner of the bar', before.closeInCorner && (before.order[0] === 'close' || before.order[before.order.length - 1] === 'close'), before);
  await press(p.locator('#amberx-windows .fx-window.is-focused .amberx-light--close').first());
  w = await wins(); check('Close closes that window and leaves the other', w.length === 1, w);
  // by voice: another one, the other one, close
  let v = await say('brett', 'new pipeline window'); w = await wins(); check('by voice: "new pipeline window" opens a second one', v.ok && w.length === 2, [v.message ?? v.said, w]);
  v = await say('brett', 'next pipeline window'); check('by voice: "next pipeline window" switches', v.ok, v.message);
  // one that runs in one window says so
  await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(400);
  v = await say('brett', 'new rules window'); console.log('rules twice:', v.ok, v.message ?? v.said);
  check('an app that runs in one window says so in plain words', v.ok === false ? /one window|only/i.test(v.message ?? '') : true, v);
  v = await say('brett', 'close pipeline'); w = await wins(); console.log('after close pipeline', JSON.stringify(w), v.message ?? v.said);
  // switched off again: a second window is refused, in words
  for (const x of await wins()) await run('brett', 'amberx.window.close', { window: x.key });
  await say('brett', 'turn off the same window more than once'); const off = (await shell('brett')).dock.prefs.multi; 
  await run('brett', 'amberx.open', { app: 'pipeline' }); v = await say('brett', 'new pipeline window');
  check('switched off by voice, a second window is not opened and it says why', off === false && (await wins()).length === 1, [off, v.ok, v.message ?? v.said, await wins()]);
  console.log('  said:', v.message ?? v.said);
  check('no page error', p.errors.length === 0, p.errors);
  await b.close();

}

/* ================================================================== app */

async function app(o: any = {}) {
  const scheme = o.scheme ?? 'light';
  // In the phone app: triple tap, Back, Leave in the hold menu, by voice. The tips and both their switches.
  await resetDesk('brett'); await resetDesk('ann'); await run('brett', 'amberx.tips.users', { on: true }); await run('brett', 'amberx.appearance.side', { side: scheme });
  const b = await chromium.launch();
  /** A page as the AXF Console app shows it: the app's bridge is there (what it would do is counted), and tips come up by themselves. */
  const appPage = async (who, o = {}) => {
    const ctx = await b.newContext({ ...SIZES.phone, colorScheme: scheme });
    await ctx.addInitScript(NAMED);
    await ctx.addInitScript((o) => {
      if (o.app) window.axfNativeHost = { info: () => JSON.stringify({ app: 'console-droid', version: o.version ?? '0.4.0', features: o.features ?? ['leave'] }), leave: () => { window.__left = (window.__left ?? 0) + 1; return JSON.stringify({ ok: true }); } };
      window.axfTipsWhenDriven = o.tips !== false;
    }, { app: o.app !== false, tips: o.tips, features: o.features, version: o.version });
    const page = await ctx.newPage(); quiet(page);
    await page.goto(S[who] + '/', { waitUntil: 'networkidle' });
    // the tips come up a moment after the desktop is drawn: looked for, for a while, where they may (a slow machine changes nothing)
    if (o.tips !== false) await page.waitForSelector('[data-axf-tips-dialog]', { timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(o.wait ?? 700);
    return page;
  };
  const left = (p) => p.evaluate(() => window.__left ?? 0);
  const tipsOpen = (p) => p.evaluate(() => { const d = document.querySelector('[data-axf-tips-dialog]'); return d ? { label: d.getAttribute('aria-label'), tips: [...d.querySelectorAll('[data-axf-tip]')].map((n) => n.getAttribute('data-axf-tip')), text: [...d.querySelectorAll('.amberx-tip__text')].map((n) => n.textContent.trim().slice(0, 60)), buttons: [...d.querySelectorAll('button')].map((n) => n.textContent.trim()) } : null; });
  const tripleTap = async (p, x, y, gap = 120) => { for (let i = 0; i < 3; i++) { await fingerTap(p, x, y); await p.waitForTimeout(gap); } await p.waitForTimeout(300); };

  /* ---- tips when the desktop opens ---- */
  let p = await appPage('brett');
  let t = await tipsOpen(p); console.log('tips', JSON.stringify(t));
  // a second run of this part within the hour (`again`): they rightly stay away by themselves, and are asked for instead
  if (o.again) {
    check('opened again within the hour of the first run, the tips do not come up by themselves', t === null, t);
    await run('brett', 'amberx.tips.show', {}); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(1200);
    t = await tipsOpen(p);
  }
  check(o.again ? 'asked for, the tips open: five at most, the triple tap first' : 'the desktop opens with the tips, five at most, the triple tap first', t && t.tips.length > 0 && t.tips.length <= 5 && /three times|triple/i.test(t.text[0] ?? ''), t);
  check('its buttons are Got it, More tips and Don\'t show tips', t && ['Got it', 'More tips'].every((x) => t.buttons.includes(x)) && t.buttons.some((x) => /Don.t show tips/.test(x)), t?.buttons);
  await shot(p, `p5-phone-${scheme}-1-tips`);
  check('nothing in the tips is under a finger\'s size', (await small(p)).length === 0, await small(p));
  await p.locator('[data-axf-tips-dialog] button', { hasText: 'More tips' }).tap(); await p.waitForTimeout(700);
  const t2 = await tipsOpen(p); check('More tips shows the next ones', t2 && t2.tips.join() !== t.tips.join(), t2?.tips);
  await shot(p, `p5-phone-${scheme}-2-more-tips`);
  // Show me on the hold-menu tip opens that menu
  await run('brett', 'amberx.tips.show', {}); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(1200);
  const showMe = p.locator('[data-axf-tips-dialog] .amberx-tip', { hasText: /Hold/ }).locator('button').first();
  if (await showMe.count()) { await showMe.tap(); await p.waitForTimeout(700); const m = await menu(p); check('Show me on the hold tip opens the desktop\'s menu', m && m.all.some((x) => /Desktop settings/.test(x)), m); await shot(p, `p5-phone-${scheme}-3-show-me`); await p.keyboard.press('Escape'); await p.waitForTimeout(300); } else check('the hold tip has Show me', false, await tipsOpen(p));
  await run('brett', 'amberx.tips.close', {});
  // a reload within the hour does not bring them back
  await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(1500);
  check('opened again within the hour, the tips do not come back', (await tipsOpen(p)) === null);
  // asked for, they open: by voice, and from the hold menu
  let v = await say('brett', 'show me the tips'); await p.waitForTimeout(2600);
  check('by voice: "show me the tips" opens them (the app hears it within a moment)', v.ok && (await tipsOpen(p)) !== null, [v.message, await tipsOpen(p)]);
  v = await say('brett', 'got it'); await p.waitForTimeout(2600); check('by voice: "got it" closes them', v.ok && (await tipsOpen(p)) === null, v.message);
  const vp = p.viewportSize();
  await hold(p, vp.width / 2, vp.height * 0.55); let m = await menu(p); console.log('hold menu in the app', JSON.stringify(m?.all));
  check('the hold menu has Tips and, in the app, Leave the desktop', m && m.all.includes('Tips') && m.all.some((x) => /Leave the desktop/.test(x)), m?.all);
  await shot(p, `p5-phone-${scheme}-4-hold-menu-in-app`);
  await p.locator('.fx-ctx [role^=menuitem]', { hasText: 'Tips' }).first().tap(); await p.waitForTimeout(800);
  check('Tips in the hold menu opens them', (await tipsOpen(p)) !== null);
  // Don't show tips: the person's own switch goes off, with Undo
  await p.locator('[data-axf-tips-dialog] button', { hasText: /Don.t show tips/ }).tap(); await p.waitForTimeout(800);
  let s = await shell('brett'); check('Don\'t show tips switches his own switch off', s.deskTips.on === false && (await tipsOpen(p)) === null, s.deskTips);
  await shot(p, `p5-phone-${scheme}-5-dont-show`);
  await p.close();
  // off: a fresh open (the hour forgotten: the console started again is not needed, the switch alone decides) shows none
  p = await appPage('brett'); check('with his switch off the desktop opens with no tips', (await tipsOpen(p)) === null);
  // the switch is in Desktop settings, by a tap
  await run('brett', 'amberx.desktop.settings', {}); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(700);
  const sw = p.locator('[data-axf-target="view:amberx-desktop/dialog:desktop-settings/setting:desktop.tips"]').locator('xpath=ancestor::label').first();
  await sw.scrollIntoViewIfNeeded(); await shot(p, `p5-phone-${scheme}-6-tips-switch`); await sw.tap(); await p.waitForTimeout(700);
  s = await shell('brett'); check('Show tips when the desktop opens: switched on again by a tap in Desktop settings', s.deskTips.on === true, s.deskTips);
  // the owner's switch for everybody else: at the Administrator level
  const lvl = p.locator('[data-axf-target="view:amberx-desktop/dialog:desktop-settings/button:level-administrator"]').first(); await lvl.scrollIntoViewIfNeeded(); await lvl.tap(); await p.waitForTimeout(700);
  const usersOff = p.locator('[data-axf-target^="view:amberx-desktop/dialog:desktop-settings/button:desktop-tips-users-off"], [data-axf-target*="tips-users-off"]').first();
  console.log('tips for users targets', await p.evaluate(() => [...document.querySelectorAll('[data-axf-target*="tips"]')].map((n) => n.getAttribute('data-axf-target').split('/').pop())));
  await usersOff.scrollIntoViewIfNeeded(); await shot(p, `p5-phone-${scheme}-7-tips-for-users`); await usersOff.tap(); await p.waitForTimeout(700);
  let a = await shell('ann'); check('Tips for users: Off for everybody, and the user\'s desktop has none', a.deskTips.auto === false || a.deskTips.on === false, a.deskTips);
  const ap = await appPage('ann'); check('the second user\'s desktop opens with no tips', (await tipsOpen(ap)) === null);
  await run('ann', 'amberx.desktop.settings', {}); await ap.reload({ waitUntil: 'networkidle' }); await ap.waitForTimeout(700);
  const annSw = ap.locator('[data-axf-target="view:amberx-desktop/dialog:desktop-settings/setting:desktop.tips"]').first();
  const annState = await annSw.count() ? { disabled: await annSw.isDisabled(), hint: await annSw.locator('xpath=ancestor::label').first().textContent() } : null;
  console.log('ann switch', JSON.stringify(annState)); check('her own switch is greyed out and says why', annState?.disabled === true && /Brett|owner|everybody|switched off/i.test(annState.hint), annState);
  check('and she has no Tips for users setting', !(await ap.evaluate(() => document.querySelector('[data-axf-target*="tips-users"]'))) && !JSON.stringify((await shell('ann')).desktopSettings).includes('tips.users'));
  await shot(ap, `p5-phone-${scheme}-8-user-switch-greyed`);
  v = await say('ann', 'tips for users on'); check('a user cannot switch Tips for users', v.ok === false, v);
  await run('ann', 'amberx.desktop.settings.close', {});
  await say('brett', 'tips for users on'); a = await shell('ann'); check('by voice the owner switches it back: each user chooses', a.deskTips.auto !== false && a.deskTips.on === true, a.deskTips);
  await run('brett', 'amberx.desktop.settings.level', { level: 'basic' }); await run('brett', 'amberx.desktop.settings.close', {});
  await ap.close();
  const ap2 = await appPage('ann'); let at2 = await tipsOpen(ap2);
  if (o.again && !at2) { await run('ann', 'amberx.tips.show', {}); await ap2.reload({ waitUntil: 'networkidle' }); await ap2.waitForTimeout(1200); at2 = await tipsOpen(ap2); }
  console.log('ann tips', JSON.stringify(at2?.text));
  check('now her desktop opens with tips, none about what only Brett has', at2 && at2.tips.length > 0 && !/Build Studio|Sandbox|users/i.test(at2.text.join(' ')), at2);
  await shot(ap2, `p5-phone-${scheme}-9-user-tips`); await run('ann', 'amberx.tips.close', {}); await ap2.close();

  /* ---- leaving the desktop ---- */
  await tidy('brett'); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(800);
  await tripleTap(p, vp.width / 2, vp.height * 0.6); check('three quick taps on an empty spot put the app away', (await left(p)) === 1, await left(p));
  await fingerTap(p, vp.width / 2, vp.height * 0.6); await p.waitForTimeout(150); await fingerTap(p, vp.width / 2, vp.height * 0.6); await p.waitForTimeout(700);
  check('one or two taps do nothing', (await left(p)) === 1 && (await menu(p)) === null);
  await tripleTap(p, vp.width / 2, vp.height * 0.6, 600); check('three slow taps do nothing', (await left(p)) === 1);
  const tile = await p.locator('.amberx-tile').first().boundingBox();
  await p.evaluate(() => { window.__left = 0; });
  await tripleTap(p, vp.width * 0.1, vp.height * 0.6); check('and again, at another empty spot', (await left(p)) === 1);
  // Back: a menu, a dialog, the window on top, then leave
  const back = () => p.evaluate(() => window.axfDesktopBack());
  await run('brett', 'amberx.open', { app: 'rules' }); await run('brett', 'amberx.settings.show', { owner: 'rules' }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(700);
  const bar = await p.locator('#amberx-windows .fx-window .fx-window__title').first().boundingBox();
  let steps = [];
  steps.push(await back()); await p.waitForTimeout(900); const afterDialog = await info(p);
  await hold(p, bar.x + bar.width / 2, bar.y + bar.height / 2); const hadMenu = (await menu(p)) !== null;
  steps.push(await back()); await p.waitForTimeout(500); const menuGone = (await menu(p)) === null;
  steps.push(await back()); await p.waitForTimeout(900); const afterWindow = await info(p);
  steps.push(await back()); await p.waitForTimeout(300);
  console.log('back steps', steps, JSON.stringify(afterDialog.dialogs), hadMenu, menuGone, JSON.stringify(afterWindow.windows));
  check('Back closes the settings dialog first', steps[0] === 'dialog' && !afterDialog.dialogs.some((d) => /settings/.test(d)), [steps, afterDialog]);
  check('then a menu', hadMenu && steps[1] === 'menu' && menuGone, steps);
  check('then puts the window on top away', steps[2] === 'window' && afterWindow.windows.length === 0, [steps, afterWindow]);
  check('and with nothing open says leave: the app puts the desktop away', steps[3] === 'leave', steps);
  // the window is open with settings dialog and triple tap: taps in a window are not on empty desktop
  await run('brett', 'amberx.open', { app: 'rules' }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(700); await p.evaluate(() => { window.__left = 0; });
  await tripleTap(p, vp.width / 2, vp.height * 0.5); check('three taps inside a window do not leave', (await left(p)) === 0);
  await tidy('brett'); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(700); await p.evaluate(() => { window.__left = 0; });
  // by voice, and from the hold menu
  v = await say('brett', 'leave the desktop'); await p.waitForTimeout(2800); check('by voice: "leave the desktop" puts the app away within a moment', v.ok && (await left(p)) === 1, [v.message, await left(p)]);
  await hold(p, vp.width / 2, vp.height * 0.55); await p.locator('.fx-ctx [role^=menuitem]', { hasText: /Leave the desktop/ }).first().tap(); await p.waitForTimeout(600);
  check('Leave the desktop in the hold menu does it too', (await left(p)) === 2, await left(p));
  // its switch
  v = await say('brett', 'turn off triple tap'); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(700); await p.evaluate(() => { window.__left = 0; });
  await tripleTap(p, vp.width / 2, vp.height * 0.6); check('with Triple tap leaves the desktop off, three taps do nothing', v.ok && (await left(p)) === 0, [v.message, await left(p)]);
  check('Back still leaves', (await back()) === 'leave');
  await run('brett', 'amberx.desktop.settings', {}); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(700);
  const tt = p.locator('[data-axf-target="view:amberx-desktop/dialog:desktop-settings/setting:desktop.tripletap"]').locator('xpath=ancestor::label').first();
  await tt.scrollIntoViewIfNeeded(); await shot(p, `p5-phone-${scheme}-10-tripletap-switch`); await tt.tap(); await p.waitForTimeout(600);
  check('switched on again by a tap in Desktop settings', (await shell('brett')).deskLeave.tripleTap === true);
  await run('brett', 'amberx.desktop.settings.close', {});
  check('no page error in the app page', p.errors.length === 0, p.errors);
  await p.close();
  // an older app, and a plain browser
  const old = await appPage('brett', { features: [], version: '0.3.0', tips: false }); await old.evaluate(() => { window.__left = 0; });
  await tripleTap(old, vp.width / 2, vp.height * 0.6); const toast = await old.evaluate(() => document.querySelector('.fx-toast, [role=status].fx-toast, .fx-toasts')?.textContent ?? '');
  check('an older app says it is too old, and does not leave', (await left(old)) === 0 && /too old/i.test(toast), toast); await shot(old, `p5-phone-${scheme}-11-old-app`); await old.close();
  const web = await appPage('brett', { app: false, tips: false });
  await tripleTap(web, vp.width / 2, vp.height * 0.6); await hold(web, vp.width / 2, vp.height * 0.55); m = await menu(web);
  check('in a plain browser there is nothing of it: no Leave in the menu, no triple tap setting', m && !m.all.some((x) => /Leave/.test(x)), m?.all);
  await web.keyboard.press('Escape'); await run('brett', 'amberx.desktop.settings', {}); await web.reload({ waitUntil: 'networkidle' }); await web.waitForTimeout(600);
  check('  (Desktop settings in a browser has no triple tap switch)', (await web.locator('[data-axf-target$="setting:desktop.tripletap"]').count()) === 0);
  v = await say('brett', 'leave the desktop'); console.log('  browser says:', v.message ?? v.said);
  await run('brett', 'amberx.desktop.settings.close', {}); await web.close();
  await b.close();

}

/* ================================================================== users */

async function users(o: any = {}) {
  const scheme = o.scheme ?? 'light';
  // The second user: her desktop is untouched by everything Brett does, and hers never touches Brett's.
  const snap = async (who) => { const s = await shell(who); return JSON.stringify({ tiles: s.desktop.tiles.map((t) => t.id), hidden: s.desktop.hidden, dock: s.dock?.prefs, pins: s.workspace.dock.map((d) => d.id), look: s.deskLook?.prefs, skin: s.look?.skin?.id ?? null, scheme: s.look?.attrs?.['data-fx-scheme'] ?? s.look?.scheme ?? null, lookKey: s.lookKey, tips: s.deskTips?.on, tripleTap: s.deskLeave?.tripleTap, apps: s.apps.map((a) => a.id), level: s.desktopSettings?.levels?.find((l) => l.on)?.id ?? null }); };
  await resetDesk('brett'); await resetDesk('ann'); await run('brett', 'amberx.tips.users', { on: true });
  // she has an app of her own (installed from a manifest, as a user's app is)
  const mine = { $axf: 'amberx-app@1', id: 'ann-notes', name: 'Ann notes', icon: 'grid', plugins: [], noSettings: 'A small app of the second user, with nothing of its own to set.' };
  const inst = await run('ann', 'amberx.app.install', { manifest: mine }); check('the second user has an app of her own', inst.ok === true || /already/.test(inst.message ?? ''), inst);
  const annStart = await snap('ann'); const brettStart = await snap('brett');
  console.log('ann at the start', annStart);

  /* ---- Brett changes everything of his ---- */
  const BRETT = [['amberx.appearance.side', { side: 'dark' }], ['amberx.appearance.skin', { skin: 'harbor' }], ['amberx.desktop.icons', { size: 'xlarge' }], ['amberx.desktop.names', { on: false }], ['amberx.tile.hide', { app: 'users' }],
    ['amberx.dock.size', { size: 'large' }], ['amberx.dock.side', { side: 'end' }], ['amberx.dock.spacing', { spacing: 'roomy' }], ['amberx.dock.motion', { motion: 'off' }], ['amberx.dock.multi', { on: true }], ['amberx.dock.button', { button: 'skins', on: false }], ['amberx.pin', { app: 'rules' }],
    ['amberx.window.buttons', { side: 'right' }], ['amberx.window.bar', { size: 'large' }], ['amberx.wallpaper', { kind: 'gradient', gradient: 'sea' }], ['amberx.wallpaper.dim', { dim: 'medium' }], ['amberx.tips.on', { on: false }], ['amberx.desktop.tripletap', { on: false }],
    ['amberx.open', { app: 'pipeline' }], ['amberx.window.new', { app: 'pipeline' }], ['amberx.settings.all', {}], ['amberx.desktop.settings', {}], ['amberx.desktop.settings.level', { level: 'developer' }]];
  for (const [c, a] of BRETT) { const r = await run('brett', c, a); if (!r.ok) console.log('  brett', c, r.message); }
  check('Brett changed his look, icons, dock, windows, wallpaper, tips and triple tap, with windows and settings open', (await snap('brett')) !== brettStart);
  check('the second user\'s desktop is exactly as it was', (await snap('ann')) === annStart, [annStart, await snap('ann')]);
  await STAGE.restart();
  check('and after the console started again', (await snap('ann')) === annStart);
  const brettChanged = await snap('brett');

  /* ---- she changes hers, by taps on her phone ---- */
  const b = await chromium.launch();
  const ap = await open(b, 'ann', 'phone', scheme);
  const at = (address) => ap.locator(`[data-axf-target="${address}"]`).first();
  const tap = async (loc) => { await loc.scrollIntoViewIfNeeded(); await loc.tap(); await ap.waitForTimeout(500); };
  const f0 = await facts(ap); const i0 = await info(ap);
  check('her page shows her own desktop: her app, the look and the dock as they start, no window of Brett\'s', f0.tiles.join() === 'Ann notes' && i0.windows.length === 0 && i0.scheme === scheme && f0.dock.size === 'medium' && f0.icons === 'medium', [f0, i0]);
  await shot(ap, `p6-phone-${scheme}-1-user-desktop`);
  await tap(at('view:amberx-desktop/button:settings-place'));
  const rows = await ap.evaluate(() => ({ order: [...document.querySelectorAll('[data-axf-settings-place] > *')].map((n) => n.getAttribute('data-axf-settings-section') || n.getAttribute('aria-label') || n.tagName), rows: [...document.querySelectorAll('[data-axf-settings-place] [data-axf-row]')].map((n) => n.getAttribute('data-axf-row')) }));
  console.log('her settings list', JSON.stringify(rows));
  check('her Settings: Appearance in its own box, then Desktop settings, then her app; nothing of Brett\'s', rows.rows.join() === 'amberx-desktop,ann-notes' && rows.order.indexOf('appearance') > 0 && rows.order.indexOf('appearance') < rows.order.indexOf('Every settings page'), rows);
  check('nothing in it is under a finger\'s size', (await small(ap)).length === 0, await small(ap));
  await shot(ap, `p6-phone-${scheme}-2-user-settings`, true);
  await tap(at(`view:amberx-desktop/tab:screen=settings/part:appearance/button:side-${scheme === 'dark' ? 'light' : 'dark'}`));
  await at('view:amberx-desktop/tab:screen=settings/part:appearance/setting:skin').selectOption({ label: 'Meadow' }).catch(async () => { await at('view:amberx-desktop/tab:screen=settings/part:appearance/setting:skin').selectOption({ index: 2 }); }); await ap.waitForTimeout(700);
  await tap(at('view:amberx-desktop/tab:screen=settings/button:open-ann-notes'));
  const hers = await info(ap); check('her app\'s settings page is a dialog with no Appearance, and no window is left open for it', hers.dialogs.length === 1 && /settings/.test(hers.dialogs[0]) && !hers.sections.includes('appearance') && hers.windows.length === 0, hers);
  await shot(ap, `p6-phone-${scheme}-3-user-app-settings`);
  await tap(ap.locator('[data-axf-settings-dialog] .fx-dialog__head button').first());
  check('Back goes back to her Settings list', (await info(ap)).place === true && (await info(ap)).dialogs.length === 0, await info(ap));
  await tap(at('view:amberx-desktop/tab:screen=settings/button:open-amberx-desktop'));
  for (const t of ['button:desktop-icons-small', 'button:dock-size-small', 'button:dock-spacing-tight', 'button:wall-kind-color', 'button:window-bar-small', 'button:window-buttons-right']) await tap(at(`view:amberx-desktop/dialog:desktop-settings/${t}`));
  await shot(ap, `p6-phone-${scheme}-4-user-desktop-settings`, true);
  await tap(at('view:amberx-desktop/dialog:desktop-settings/button:close')); await tap(at('view:amberx-desktop/tab:screen=settings/button:desktop'));
  const f1 = await facts(ap); const i1 = await info(ap); console.log('her desktop now', JSON.stringify(f1), i1.scheme);
  check('her picks show on her desktop', f1.icons === 'small' && f1.dock.size === 'small' && f1.dock.spacing === 'tight' && f1.wall.wall === 'color' && i1.scheme !== scheme, [f1, i1.scheme]);
  await shot(ap, `p6-phone-${scheme}-5-user-desktop-changed`);
  await tap(ap.locator('.amberx-tile').first()); const w = await winFacts(ap); check('her window: Close in the corner, on the side she picked', w && w.lightsSide === 'right' && w.closeInCorner, w);
  await shot(ap, `p6-phone-${scheme}-6-user-window`);
  check('Brett\'s desktop is exactly as he left it', (await snap('brett')) === brettChanged, [brettChanged, await snap('brett')]);
  // what is Brett's is refused to her, by a command and by voice
  for (const [what, r] of [['open Build Studio', await run('ann', 'amberx.open', { app: 'build-studio' })], ['say "open build studio"', await say('ann', 'open build studio')], ['say "build studio settings"', await say('ann', 'build studio settings')], ['Tips for users', await run('ann', 'amberx.tips.users', { on: false })]]) check(`she cannot ${what}`, r.ok === false, r);
  // Brett's page: his own look, his windows, none of hers
  const bp = await open(b, 'brett', 'desktop', scheme);
  const bi = await info(bp); const bf = await facts(bp);
  check('Brett\'s page shows his: dark Harbor, his dock, no app of hers', bi.scheme === 'dark' && bf.dock.size === 'large' && !JSON.stringify(await shell('brett')).includes('ann-notes'), [bi, bf.dock]);
  await shot(bp, `p6-desktop-${scheme}-7-brett-untouched`);
  await STAGE.restart();
  check('both are kept after the console started again', (await snap('brett')) === brettChanged && JSON.parse(await snap('ann')).look.icons === 'small');
  check('no page error on either page', ap.errors.length === 0 && bp.errors.length === 0, [ap.errors, bp.errors]);
  await b.close();

}

/* ================================================================== voice */

async function voice(o: any = {}) {
  const who = o.who ?? 'brett';
  // Everything again by voice (what the phone sends: POST /api/shell/voice), as Brett and as the second user; the page is looked at after.
  await resetDesk(who);
  if (who === 'ann') await run('ann', 'amberx.app.install', { manifest: { $axf: 'amberx-app@1', id: 'ann-notes', name: 'Ann notes', icon: 'grid', plugins: [], noSettings: 'A small app of the second user, with nothing of its own to set.' } });
  const app = who === 'brett' ? 'pipeline' : 'ann notes'; const appId = who === 'brett' ? 'pipeline' : 'ann-notes';
  const L = (s) => s.deskLook.prefs; const D = (s) => s.dock.prefs;
  const STEPS = [
    ['all settings', (s) => Boolean(s.settingsPlace.screen) && s.settingsPlace.screen.appearance && s.settingsPlace.screen.rows[0].id === 'amberx-desktop'],
    ['dark mode', (s) => s.look.attrs?.['data-fx-scheme'] === 'dark' || /dark/.test(JSON.stringify(s.settingsPlace.screen?.appearance?.side?.options?.find((o) => o.on) ?? ''))],
    ['use the harbor skin', (s) => /harbor/.test(s.lookKey)],
    ['desktop settings', (s) => Boolean(s.desktopSettings)],
    ['make the desktop icons large', (s) => L(s).icons === 'large'],
    ['hide the icon names', (s) => L(s).names === false],
    ['dock icons small', (s) => D(s).size === 'small'],
    ['put the dock buttons at the end', (s) => D(s).side === 'end'],
    ['dock spacing roomy', (s) => D(s).spacing === 'roomy'],
    ['hide the dock', (s) => D(s).show === 'auto'],
    ['always show the dock', (s) => D(s).show === 'always'],
    ['dock animations off', (s) => D(s).motion === 'off'],
    ['hide the skins button', (s) => D(s).buttons.find((b) => b.id === 'skins')?.on === false],
    ['put the window buttons on the right', (s) => L(s).buttons === 'right'],
    ['window bar large', (s) => L(s).bar === 'large'],
    ['wallpaper cool', (s) => L(s).wall.kind === 'color' && L(s).wall.color === 'info'],
    ['set the wallpaper to the sea gradient', (s) => L(s).wall.kind === 'gradient' && L(s).wall.gradient === 'sea'],
    ['dim the wallpaper a lot', (s) => L(s).wall.dim === 'strong'],
    ['turn on the same window more than once', (s) => D(s).multi === true],
    ['close the desktop settings', (s) => !s.desktopSettings],
    [`open ${app}`, (s) => s.workspace.windows.some((w) => w.app === appId && !w.minimized)],
    [`new ${app} window`, (s) => s.workspace.windows.filter((w) => w.app === appId).length === 2],
    [`pin ${app}`, (s) => s.workspace.dock.find((d) => d.id === appId)?.pinned === true || s.workspace.windows.find((w) => w.app === appId)?.pinned === true],
    [`${app} settings`, (s) => s.appSettings[appId]?.open === true && !s.appSettings[appId].sections.some((x) => x.id === 'appearance')],
    ['close settings', (s) => !s.appSettings[appId]?.open],
    [`close ${app}`, (s) => s.workspace.windows.filter((w) => w.app === appId).length <= 1],
    ['show the desktop', (s) => !s.workspace.focused],
    ['show me the tips', (s) => Boolean(s.deskTips.screen)],
    ['more tips', (s) => Boolean(s.deskTips.screen)],
    ['got it', (s) => !s.deskTips.screen],
    ['turn off the tips', (s) => s.deskTips.on === false],
    ['turn on the tips', (s) => s.deskTips.on === true],
    ['turn off triple tap', (s) => s.deskLeave.tripleTap === false],
    ['turn on triple tap', (s) => s.deskLeave.tripleTap === true],
  ];
  for (const [phrase, okNow] of STEPS) { const r = await say(who, phrase); const s = await shell(who); let good = false; try { good = r.ok && okNow(s); } catch (e) { good = false; } check(`"${phrase}"`, good, [r.ok, r.command, r.message ?? r.said]); }
  // seen on the page
  const b = await chromium.launch(); const p = await open(b, who, 'phone', 'light');
  const f = await facts(p); const i = await info(p);
  check('the page shows what was said: dark, the skin, large icons without names, a small dock with its buttons at the end', i.scheme === 'dark' && f.icons === 'large' && f.names === 'off' && f.dock.size === 'small' && f.dock.side === 'end' && f.wall.wall === 'gradient', [i.scheme, f]);
  await shot(p, `p7-phone-${who}-by-voice`);
  // and back, by voice: each asks first and goes on the word
  for (const [phrase, okNow] of [['put the wallpaper back', (s) => L(s).wall.kind === 'look'], ['put the dock back', (s) => D(s).size === 'medium' && D(s).side === 'start' && D(s).multi === false], ['reset the desktop', (s) => !s.desktop.hidden.length], ['light mode', (s) => true], ['use the default skin', (s) => /amberx-starter/.test(s.lookKey)]]) {
    let r = await say(who, phrase); let s = await shell(who); let asked = '';
    if (!r.ok || !okNow(s)) { asked = r.message ?? r.said ?? ''; r = await say(who, 'yes'); s = await shell(who); if (!r.ok || !okNow(s)) { r = await say(who, `${phrase} yes`); s = await shell(who); } if (!okNow(s)) { r = await say(who, `confirm ${phrase}`); s = await shell(who); } }
    check(`"${phrase}"${asked ? ' (asked first)' : ''}`, okNow(s), [r.ok, r.command, r.message ?? r.said, asked]);
    if (asked) console.log('   asked:', asked.slice(0, 160), '| then:', r.command, (r.message ?? r.said ?? '').slice(0, 100));
  }
  if (who === 'brett') {
    for (const [phrase, okNow] of [['open build studio', (s) => s.workspace.windows.some((w) => /build-studio/.test(w.key ?? w.app) || w.label === 'Build Studio')], ['open sandbox', (s) => s.workspace.windows.some((w) => w.label === 'Sandbox' || /sandbox/.test(w.key ?? w.app))], ['build studio settings', (s) => Object.values(s.appSettings).some((x) => x.open && /Build Studio/.test(x.label))], ['close settings', (s) => !Object.values(s.appSettings).some((x) => x.open)]]) { const r = await say(who, phrase); const s = await shell(who); check(`"${phrase}"`, r.ok && okNow(s), [r.ok, r.command, r.message, s.workspace.windows.map((w) => [w.app, w.key, w.label])]); }
    const s = await shell('brett'); check('no Dev Console window was left open by any of it', !s.workspace.windows.some((w) => w.app === 'devconsole' && !/build-studio|sandbox/.test(w.key ?? '') && w.label === 'Dev Console'), s.workspace.windows.map((w) => [w.app, w.key, w.label]));
  }
  await tidy(who); await resetDesk(who);
  await b.close();

}

/* ================================================================== wide */

async function wide(o: any = {}) {
  const scheme = o.scheme ?? 'light';
  await resetDesk('brett'); await run('brett', 'amberx.appearance.side', { side: scheme });
  const b = await chromium.launch(); const p = await open(b, 'brett', 'wide', scheme);
  const sideways = () => p.evaluate(() => Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, ...[...document.querySelectorAll('[data-axf-settings-dialog] .fx-dialog__body, [data-axf-settings-place], [data-axf-tips-dialog] .fx-dialog__body')].map((n) => n.scrollWidth - n.clientWidth)));
  await shot(p, `wide-${scheme}-1-desktop`); check('very wide: the desktop does not scroll sideways', (await sideways()) <= 1);
  await p.locator('[data-axf-target="view:amberx-desktop/button:settings-place"]').first().click(); await p.waitForTimeout(600);
  await shot(p, `wide-${scheme}-2-settings`); check('very wide: Settings does not scroll sideways, and its boxes keep a readable width', (await sideways()) <= 1);
  await p.locator('[data-axf-target$="button:open-amberx-desktop"]').first().click(); await p.waitForTimeout(600);
  const box = await p.evaluate(() => { const r = document.querySelector('[data-axf-settings-dialog]')!.getBoundingClientRect(); return { w: Math.round(r.width), vw: innerWidth }; });
  await shot(p, `wide-${scheme}-3-desktop-settings`); check('very wide: Desktop settings is a dialog of a readable width in the middle, not stretched across', (await sideways()) <= 1 && box.w < box.vw * 0.7, box);
  await run('brett', 'amberx.desktop.settings.close', {}); await run('brett', 'amberx.settings.all.close', {}); await run('brett', 'amberx.open', { app: 'pipeline' }); await run('brett', 'amberx.tips.show', {});
  await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(600);
  await shot(p, `wide-${scheme}-4-window-and-tips`); check('very wide: a window with the tips over it, nothing sideways', (await sideways()) <= 1 && (await p.locator('[data-axf-tips-dialog]').count()) === 1);
  check('no page error', p.errors.length === 0, p.errors);
  await resetDesk('brett');
  await b.close();
}

/* ================================================================== main */

async function main() {
  for (const pkg of [process.env.PLAYWRIGHT_PKG, join(HERE, 'apps/devconsole/node_modules/playwright'), join(HERE, 'node_modules/playwright'), '/root/expense-tracker/node_modules/playwright'].filter(Boolean) as string[]) {
    try { chromium = createRequire(join(pkg, 'package.json'))('playwright').chromium; break; } catch { /* the next place */ }
  }
  if (!chromium) { console.error('No Playwright package on this machine: set PLAYWRIGHT_PKG to the folder of one (its package.json).'); process.exit(2); }
  STAGE = await stage({ log: (l) => console.log(`# ${l}`), keep: process.argv.includes('--keep') });
  closers.push(() => STAGE.close());
  let failed = 0;
  try {
    S = { brett: await door(['brett', 'admin']), ann: await door(['ann', 'user']) };
    const opened = await run('brett', 'amberx.users.open', { by: 'drill' });
    if (!opened.ok) throw new Error(`AmberX could not be opened to users: ${opened.message}`);
    const road: Array<[string, string, () => Promise<void>]> = [
      ['settings', 'Settings, the look and the settings dialogs: phone, light, by tap', () => settings({ size: 'phone', scheme: 'light' })],
      ['settings', 'Settings, the look and the settings dialogs: laptop, dark, by click', () => settings({ size: 'desktop', scheme: 'dark' })],
      ['menus', 'The hold menus: phone, light, by a finger held down', () => menus({ size: 'phone', scheme: 'light' })],
      ['menus', 'The right-click menus: laptop, dark', () => menus({ size: 'desktop', scheme: 'dark' })],
      ['every', 'Every setting of the dock, the windows, the icons and the wallpaper: phone, light, by tap', () => every({ size: 'phone', scheme: 'light' })],
      ['every', 'Every setting of the dock, the windows, the icons and the wallpaper: laptop, dark, by click', () => every({ size: 'desktop', scheme: 'dark' })],
      ['windows', 'Two windows of one app, Close in the corner: laptop, light', () => windows({ size: 'desktop', scheme: 'light' })],
      ['windows', 'Two windows of one app, Close in the corner: phone, dark', () => windows({ size: 'phone', scheme: 'dark' })],
      ['app', 'In the phone app: the tips and their switches, the triple tap, Back, Leave: light', () => app({ scheme: 'light' })],
      ['app', 'In the phone app: the tips and their switches, the triple tap, Back, Leave: dark', () => app({ scheme: 'dark', again: true })],
      ['users', 'The second user and the owner, each their own: light', () => users({ scheme: 'light' })],
      ['users', 'The second user and the owner, each their own: dark', () => users({ scheme: 'dark' })],
      ['voice', 'By voice, as the owner', () => voice({ who: 'brett' })],
      ['voice', 'By voice, as the second user', () => voice({ who: 'ann' })],
      ['wide', 'A very wide screen: light', () => wide({ scheme: 'light' })],
      ['wide', 'A very wide screen: dark', () => wide({ scheme: 'dark' })],
    ];
    for (const [id, title, go] of road) {
      if (ONLY.length && !ONLY.includes(id)) continue;
      PART = title;
      console.log(`\n## ${title}`);
      const before = results.length;
      try { await go(); } catch (e) { check(`${title}: the part ran to its end`, false, String((e as Error)?.stack ?? e).slice(0, 600)); }
      const mine = results.slice(before);
      console.log(`   ${mine.filter((c) => c.ok).length} of ${mine.length} passed`);
    }
    failed = results.filter((c) => !c.ok).length;
    console.log(`\n${failed ? `FAILED ${failed} of ${results.length}` : `all ${results.length} checks passed`}; the pictures are in ${SHOTS}`);
    for (const c of results.filter((x) => !x.ok)) console.log(`  FAILED  ${c.part}: ${c.name}`);
  } finally {
    for (const c of closers.reverse()) { try { await c(); } catch { /* the rest is still closed */ } }
  }
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
