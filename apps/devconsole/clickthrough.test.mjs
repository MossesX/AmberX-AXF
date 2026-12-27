#!/usr/bin/env node
/**
 * Live click-through of the AmberX desktop at devconsole.amberxai.com (the running container `devconsole`), in a real
 * browser at phone and desktop width, light and dark.
 *
 *   node apps/devconsole/clickthrough.test.mjs [--sha <commit>] [--shots <dir>] [--container devconsole] [--domain devconsole.amberxai.com]
 *
 * Run on the VPS as root, after `deploy/install-devconsole.sh`. CI does not run it (there is no container there): with
 * no Docker, no running container or no Playwright it says so and ends 0 (`SKIPPED`), unless `--must-run` is given.
 *
 * What it checks, per width (412 x 915 touch, 1440 x 900) and per scheme (light, dark):
 *   1. the desktop renders: a page, not JSON, with an icon per installed app
 *   2. an icon opens its app in a window, and the window fits the screen
 *   3. the dock shows the open app
 *   4. the app's nav shows: drawn in its window (a strip above the screen on a phone), or opened by its nav button
 *   5. settings open as the default interface: the level toolbar, Notifications, About, Reset, and no Appearance
 *      (on the desktop the look is set once, in the box at the top of Settings); "dark mode" by voice makes the
 *      whole desktop dark, with no app given a look of its own, and the run puts the side back as it found it
 *   6. light and dark both render: the scheme's own background, text readable on it (WCAG AA)
 *   7. one action by voice: "open <app>" (the route Phone Connect uses), then "close <app>"
 *   8. edit mode: the dock's Edit flips it on, a tap on a piece picks it and the bar shows its changes; a section is
 *      made to collapse (it shows at once and is saved as an asset change), then put back by voice ("put it back")
 *      and edit mode is switched off by voice ("edit mode off")
 *   9. the selection matrix by voice: "selection matrix" lists every logged tweak with a checkbox, "check number N"
 *      checks one and Land is offered for just it, "uncheck all", "close the matrix"; no landing is ever asked here
 *  10. the skin preview by voice: "skins" opens it with every element on one screen and the page wears the skin
 *      tried on, "next skin" tries the next one, "close the skin preview" puts the look in force back; nothing is picked
 *      (Use is looked at, not pressed: it must be on screen beside Back to desktop, also at phone width)
 *  11. open an app and get back: a way back on the app's own screen (else the dock's Desktop) shows the desktop and
 *      its icons, the app stays in the dock; "open <app>" then "show the desktop" does the same by voice, and the
 *      dock brings the app back
 *  12. open Skins and get back: the dock's Skins opens the preview; its Back to desktop (still on screen with the
 *      preview scrolled to its end), the dock's Desktop and "show the desktop" each close it and give the icons back;
 *      the sample dialog over the preview closes by its own button
 *  13. settings pages by voice: "all settings" lists every app and plugin with the way to its settings page and has
 *      the way back, "show the desktop" closes the list
 *  14. Build Studio, where the host ships it: "build studio", "show the orchestrator" and "pipeline status" by voice,
 *      and its entry in the app's nav pressed. Reading only: nothing is planned, queued or changed
 *  15. Build Studio's plans by voice, where this Build Studio drives the builds: "new plan …" adds one, "rename plan
 *      … to …" changes it, "archive plan …" moves it to the archive; it is then deleted from the archive (asked
 *      twice), so nothing is left. While the old Build Studio drives, "new plan …" must be refused in plain words
 *      and add nothing; the run never flips the driver
 *  16. Build Studio's screen: pressing its nav entry shows its own page (page@1) in the app's window: a nav bar with
 *      Plans, Orchestrator, Testing, Archive and Settings and no row of tabs; Orchestrator drops its pages down; the
 *      step slots are one badge each in one row and a free one says free; a tap on a badge opens the dialog with every
 *      slot in a grid, the tapped row open and flashing, and it closes by its own button; Testing has the Fix
 *      Library; Settings has the way to the plugin's settings page; builds at once is not on the main screen.
 *      Looking only: nothing saved is changed
 *  17. tips by voice (desktop-tips@1): "show me the tips" puts the tips card on the desktop (a small widget, one tip
 *      at a time, no dialog and no backdrop), and its own X puts it away. The run never gets tips by itself (a browser driven by a test is not somebody opening their
 *      desktop), and the switch is left as it was
 *   and throughout: no sideways scroll, no page error, no failed request, and no screen without a way back. Every
 *   screen the run stands on (an app's window, its nav, its settings, edit mode, the selection matrix, the skin
 *   preview) must show a button that runs `amberx.desktop`: drawn, inside the screen, and on top where a press lands.
 *   A screen with none fails the run.
 * Once: signed out, the public address sends a browser to axHub's sign-in page, and the container runs `--sha`.
 *
 * How it gets in. The site is behind axHub's sign-in wall and a build never signs in as a person. So the browser
 * goes to the same running container on the Docker network, through a relay started inside the container for the
 * length of the run (`docker exec`): it adds the hub-signed admin session the wall would add, the way the installer's
 * own probe does. The wall secret is read inside the container and never leaves it; the relay answers only requests
 * carrying this run's random token, and ends when this script ends. Everything else is live: the deployed host, its
 * page, its look and its database. The one thing not covered is typing a password on the hub (named in the result).
 *
 * It leaves the shell as it found it: the window it opened is closed, settings are closed, nothing is pinned, no
 * setting is changed, edit mode is off and the one edit it made is put back (an app that already has edits saved is
 * only picked at, never changed). It stores nothing itself; screenshots are written only where `--shots` says.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const arg = (name, fallback = '') => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback; };
const CONTAINER = arg('container', 'devconsole');
const DOMAIN = arg('domain', 'devconsole.amberxai.com');
const WANT_SHA = arg('sha');
const SHOTS = arg('shots') ? resolve(arg('shots')) : '';
const MUST_RUN = process.argv.includes('--must-run');
const RELAY_PORT = 7399;
const HUB = 'axhub.amberxai.com';

const VIEWPORTS = [
  { id: 'phone', width: 412, height: 915, touch: true },
  { id: 'desktop', width: 1440, height: 900, touch: false },
];
const SCHEMES = ['light', 'dark'];

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? '  ok  ' : '  FAIL'}  ${name}${!ok && detail ? `\n          ${detail}` : ''}`);
}
function skip(why) {
  console.log(`SKIPPED: ${why}`);
  process.exit(MUST_RUN ? 1 : 0);
}

/* ------------------------------------------------------------------ what the run needs */

/** Playwright, wherever this machine has one: `AXF_PLAYWRIGHT` (a package folder), else an installed package. */
async function playwright() {
  const require = createRequire(import.meta.url);
  for (const name of [process.env.AXF_PLAYWRIGHT, 'playwright-core', 'playwright'].filter(Boolean)) {
    try { const m = require(name); if (m?.chromium) return m; } catch { /* the next one */ }
  }
  return null;
}

const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8' });

/** The relay, run by the container's own Node: signs every request as a hub admin, the way the wall does. */
const RELAY = `
const { createHmac } = require('node:crypto'); const http = require('node:http');
const [domain, token, port] = process.argv.slice(1);
const secret = (process.env.AMBERX_WALL_SECRET || '').trim(); const to = process.env.PORT || 7310;
if (!secret) { console.log('no-secret'); process.exit(1); }
const session = () => { const ts = Math.floor(Date.now() / 1000); const sig = 'v1.' + ts + '.' + createHmac('sha256', secret).update(['v1', ts, 'admin', 'admin', '*', domain.toLowerCase()].join('|')).digest('hex'); return { 'x-auth-via': 'session', 'x-auth-user': 'admin', 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': sig }; };
http.createServer((req, res) => {
  if (req.headers['x-clickthrough'] !== token) { res.writeHead(404); res.end(); return; }
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!k.startsWith('x-auth-') && k !== 'x-clickthrough') headers[k] = v;
  // the browser's own origin is this relay; to the host it is the site itself
  if (headers.origin === 'http://' + req.headers.host) headers.origin = 'https://' + domain;
  headers.host = domain;
  const up = http.request({ host: '127.0.0.1', port: to, path: req.url, method: req.method, headers: { ...headers, ...session() } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  up.on('error', () => { res.writeHead(502); res.end(); });
  req.pipe(up);
}).listen(Number(port), '0.0.0.0', () => console.log('ready'));
process.stdin.resume(); process.stdin.on('end', () => process.exit(0)); process.stdin.on('close', () => process.exit(0));
setTimeout(() => process.exit(0), 10 * 60 * 1000);
`;

function startRelay(token) {
  return new Promise((done) => {
    const child = spawn('docker', ['exec', '-i', CONTAINER, 'node', '-e', RELAY, DOMAIN, token, String(RELAY_PORT)], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => done({ child, ok: false, why: `the relay did not start (${out.trim() || 'no answer'})` }), 15000);
    child.stdout.on('data', (d) => { out += d; if (out.includes('ready')) { clearTimeout(timer); done({ child, ok: true }); } });
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', () => { clearTimeout(timer); done({ child, ok: false, why: `the relay ended (${out.trim() || 'no output'})` }); });
  });
}

/* ------------------------------------------------------------------ colour */

/** WCAG contrast of two `rgb()` colours as the browser reports them. */
function contrast(a, b) {
  const lum = (c) => {
    const [r, g, bl] = (c.match(/[\d.]+/g) ?? []).slice(0, 3).map((n) => { const v = Number(n) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/* ------------------------------------------------------------------ one pass: a width in a scheme */

async function pass(browser, base, token, vp, scheme, seen) {
  const tag = `${vp.id}, ${scheme}`;
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.touch, colorScheme: scheme,
    extraHTTPHeaders: { 'x-clickthrough': token },
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  page.on('requestfailed', (r) => errors.push(`request failed: ${r.url()}`));
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
  const press = (locator) => (vp.touch ? locator.tap() : locator.click());
  const shot = async (name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${vp.id}-${scheme}-${name}.png`) }); };
  const shell = () => page.evaluate(async () => (await fetch('api/shell', { cache: 'no-store' })).json());
  const noSideScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  /**
   * The ways back to the desktop a person can press right now: every button that runs `amberx.desktop`, drawn, inside
   * the screen and on top at its middle (nothing over it). A button edit mode turned into a piece is not one: a press
   * there picks the piece.
   */
  const waysBack = () => page.evaluate(() => [...document.querySelectorAll('button[data-axf-command="amberx.desktop"]')].flatMap((b) => {
    if (b.disabled || b.closest('[data-axf-piece]')) return [];
    const r = b.getBoundingClientRect();
    const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
    if (r.width < 1 || r.height < 1 || x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return [];
    const hit = document.elementFromPoint(x, y);
    if (!hit || !(hit === b || b.contains(hit))) return [];
    return [{ address: b.getAttribute('data-axf-target'), label: b.getAttribute('aria-label') || b.textContent.trim() || b.getAttribute('title'), where: b.closest('[data-axf-window]') ? 'window' : b.closest('#amberx-dock') ? 'dock' : 'page' }];
  }));
  /** Fails the run when the screen it stands on has no way back to the desktop. */
  const wayBack = async (screen) => {
    const ways = await waysBack();
    check(`[${tag}] ${screen}: a way back to the desktop is on screen`, ways.length > 0, 'no button that runs amberx.desktop is drawn, inside the screen and on top');
    return ways;
  };
  const backButton = (way) => page.locator(`button[data-axf-command="amberx.desktop"][data-axf-target="${way.address}"]`).first();
  /** The desktop is what shows: no app on top, no window drawn, no skin preview, and an app icon that can be pressed. */
  const onDesktop = async () => {
    const s = await shell();
    const windows = await page.locator('#amberx-windows [data-axf-window]').count();
    const previews = await page.locator('[data-axf-skin-preview]').count();
    const icon = await page.evaluate(() => {
      const b = document.querySelector('#amberx-view [role="list"][aria-label="Apps"] [role="listitem"] button');
      if (!b) return false;
      const r = b.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return Boolean(hit) && (hit === b || b.contains(hit));
    });
    return { ok: !s.workspace.focused && windows === 0 && previews === 0 && s.skins?.open !== true && icon, detail: `on top: ${s.workspace.focused ?? 'nothing'}; ${windows} window(s) drawn; ${previews} skin preview(s); skins open: ${s.skins?.open}; an icon can be pressed: ${icon}`, shell: s };
  };

  try {
    // 1. the desktop renders, not JSON
    const first = await page.goto(`${base}/`, { waitUntil: 'networkidle' });
    const type = first?.headers()['content-type'] ?? '';
    const tiles = page.locator('#amberx-view [role="list"][aria-label="Apps"] [role="listitem"] button');
    await tiles.first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
    const count = await tiles.count();
    check(`[${tag}] the desktop renders (a page, not JSON), with an icon per app`, type.includes('text/html') && count > 0 && (await page.locator('#amberx-dock button').count()) > 0,
      `content-type "${type}", ${count} app icon(s); the page says: ${(await page.locator('body').innerText().catch(() => '')).slice(0, 160)}`);
    if (!count) { await shot('1-desktop'); return; }
    const before = await shell();
    // the app the run works on, found by what it is, never by where its icon sits: the app whose plugins each have
    // their own icon (the Dev Console: no icon of its own, opened by its name); on a host with no such app, the
    // first app's icon (a plugin's own icon, e.g. Build Studio, opens a window with no app nav or app settings)
    const kindOf = new Map((before.apps ?? []).map((a) => [a.id, a.kind]));
    const iconless = (before.apps ?? []).find((a) => a.kind === 'app' && a.desktop === false);
    const noIcon = Boolean(iconless);
    const app = iconless ? { id: iconless.id, label: iconless.label, address: `view:amberx-desktop/panel:${iconless.id}` }
      : before.desktop.tiles.find((t) => kindOf.get(t.id) !== 'plugin') ?? before.desktop.tiles[0];
    const tile = page.locator(`#amberx-view [data-axf-target="${app.address}"]`).first();
    const wasOpen = before.workspace.windows.some((w) => w.app === app.id);
    seen.app = app;
    await shot('1-desktop');

    // 6. this scheme renders: its own background from the look, text readable on it
    const paint = await page.evaluate(() => {
      const cs = getComputedStyle(document.body); const root = getComputedStyle(document.documentElement);
      const probe = document.createElement('span'); probe.style.setProperty('color', 'var(--fx-bg)'); document.body.append(probe);
      const bgToken = getComputedStyle(probe).color; probe.remove();
      return { scheme: document.documentElement.getAttribute('data-fx-scheme'), bg: cs.backgroundColor, rootBg: root.backgroundColor, fg: cs.color, bgToken, skin: document.documentElement.getAttribute('data-fx-skin') };
    });
    const bg = paint.bg === 'rgba(0, 0, 0, 0)' ? paint.rootBg : paint.bg;
    seen.bg[`${vp.id}-${scheme}`] = bg;
    const ratio = contrast(paint.fg, bg);
    check(`[${tag}] the ${scheme} scheme renders: the look's own background, text readable on it`, paint.scheme === scheme && bg === paint.bgToken && ratio >= 4.5,
      `data-fx-scheme "${paint.scheme}", background ${bg} (token --fx-bg ${paint.bgToken}), text ${paint.fg}, contrast ${ratio.toFixed(2)}`);

    // 2. an icon opens its app in a window
    if (noIcon) {
      // the app has no icon and no pin: nothing of it is on the desktop or in the dock until it is opened
      check(`[${tag}] ${app.label} has no icon on the desktop and no pin in the dock; each of its plugins with a page has its own icon`,
        (await page.locator(`#amberx-view [data-axf-target="view:amberx-desktop/button:${app.id}"]`).count()) === 0 && !before.workspace.dock.some((d) => d.id === app.id && d.pinned)
          && (before.apps ?? []).filter((a) => a.kind === 'plugin' && a.app === app.id && a.screen && a.desktop).every((a) => before.desktop.tiles.some((t) => t.id === a.id)),
        `tiles: ${before.desktop.tiles.map((t) => t.id).join(', ')}; dock: ${before.workspace.dock.map((d) => d.id).join(', ') || 'empty'}`);
      // an icon still opens what it stands for, in its own window: each plugin of the app, by its icon
      for (const t of before.desktop.tiles.filter((x) => (before.apps ?? []).some((a) => a.id === x.id && a.kind === 'plugin' && a.app === app.id))) {
        const wasUp = before.workspace.windows.some((w) => w.app === t.id);
        // the desktop first: a window left up from before must not sit on the icon
        await page.evaluate(async () => { await fetch('api/shell/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command: 'amberx.desktop', args: {} }) }); });
        await page.reload({ waitUntil: 'networkidle' });
        await press(page.locator(`#amberx-view [data-axf-target="${t.address}"]`).first());
        const own = page.locator(`#amberx-windows [data-axf-window="${t.id}"]`);
        const up = await own.waitFor({ state: 'visible', timeout: 10000 }).then(() => true, () => false);
        await page.waitForFunction(() => !document.getElementById('amberx-view').hasAttribute('aria-busy'), null, { timeout: 10000 }).catch(() => {});
        await page.waitForTimeout(400);
        const now = await shell();
        check(`[${tag}] the ${t.label} icon opens it in its own window, with its own page, and ${app.label} does not open`,
          up && now.workspace.focused === t.id && now.appScreens?.[t.id]?.ok === true && (await own.locator(`[data-axf-page="${t.id}"]`).count()) === 1 && !now.workspace.windows.some((w) => w.app === app.id && !before.workspace.windows.some((b) => b.app === app.id)),
          `on top: ${now.workspace.focused ?? 'nothing'}; its page: ${JSON.stringify(now.appScreens?.[t.id] ?? null).slice(0, 160)}`);
        await shot(`2-${t.id}`);
        await wayBack(`${t.label} open from its icon`);
        // it is left as it was found: closed again, unless it was open when the run began
        if (!wasUp) await page.evaluate(async (id) => { await fetch('api/shell/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command: 'amberx.window.close', args: { app: id } }) }); }, t.id);
        await page.reload({ waitUntil: 'networkidle' });
      }
      // the app itself is opened by its name, the way voice and a link do
      const named = await page.evaluate(async (t) => (await fetch('api/shell/voice', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: t }) })).json(), `open the ${app.label}`);
      check(`[${tag}] by voice: "open the ${app.label}" still opens it`, named.ok === true, JSON.stringify(named).slice(0, 200));
      await page.reload({ waitUntil: 'networkidle' });
    } else await press(tile);
    const win = page.locator(`#amberx-windows [data-axf-window="${app.id}"]`);
    await win.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    await page.waitForFunction(() => !document.getElementById('amberx-view').hasAttribute('aria-busy'), null, { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(400);                                  // the page tells the shell the screen size, then draws again
    const box = await win.boundingBox().catch(() => null);
    const fits = box && box.x >= -1 && box.y >= -1 && box.x + box.width <= vp.width + 1 && box.y + box.height <= vp.height + 1;
    check(`[${tag}] ${noIcon ? `${app.label}, opened by its name, is` : `the ${app.label} icon opens it`} in a window that fits the screen`, Boolean(box) && fits && (await win.getAttribute('role')) === 'dialog',
      box ? `window at ${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)} on a ${vp.width}x${vp.height} screen` : 'no window was drawn');
    await shot('2-window');
    await wayBack(`${app.label} open`);

    // 3. the dock shows it
    const dockButton = page.locator(`#amberx-dock button[aria-label^="${app.label} ("]`);
    const dockLabel = await dockButton.first().getAttribute('aria-label').catch(() => null);
    check(`[${tag}] the dock shows ${app.label} as the app on top`, dockLabel === `${app.label} (on top)` && (await dockButton.first().getAttribute('aria-pressed')) === 'true', `dock button: ${dockLabel ?? 'none'}`);

    // 4. the app's nav shows: an app with a nav of its own has it drawn in its window; where a button opens it
    //    instead, the button is pressed and the nav then shows
    const navOpener = page.locator(`[data-axf-command="${app.id}.nav"], button[aria-label*="navigation" i], button[title*="navigation" i]`);
    const nav = page.locator('nav[data-axf-nav]');
    let navDetail = 'no nav is drawn in the window and nothing on the page opens one (no button runs the app\'s nav command)';
    let navOpen = await win.locator('nav[data-axf-nav]').first().isVisible().catch(() => false);
    if (navOpen) navOpen = (await win.locator('nav[data-axf-nav] button').count()) > 0;
    else if (await navOpener.count()) {
      await press(navOpener.first());
      navOpen = await nav.first().waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false);
      navDetail = navOpen ? '' : 'the nav button was pressed and no nav showed';
    }
    const ownNav = (await shell()).appViews?.[app.id]?.nav;
    if (!navOpen) navDetail += `; the shell says ${app.label}'s own nav ${ownNav ? `has ${ownNav.sections.length} section(s)` : 'is not there'}`;
    check(`[${tag}] ${app.label}'s nav shows, with its entries`, navOpen, navDetail);
    if (navOpen) { await shot('4-nav'); await wayBack(`${app.label}'s nav`); }

    // 5. settings open: the default settings interface
    await press(win.locator('button[aria-label^="Open "][aria-label$="settings" i], button[title="Settings"]').first());
    const settings = page.locator(`[data-axf-settings="${app.id}"]`);
    await settings.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    const sections = await settings.locator('[data-axf-settings-section]').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-axf-settings-section'))).catch(() => []);
    const levels = await settings.locator('[role="toolbar"] .fx-seg__opt').allInnerTexts().catch(() => []);
    // the default settings interface on the desktop: the app's notifications, About, Reset, and no Appearance: no
    // section of that name, no skin dropdown, no Light or dark anywhere on an app's or a plugin's page
    const lookSections = await settings.locator('[data-axf-settings-section="appearance"]').count().catch(() => -1);
    const lookSettings = await settings.locator('[data-axf-target*="/setting:appearance."]').count().catch(() => -1);
    const about = await settings.locator('[data-axf-settings-section="about"] .fx-label').allInnerTexts().catch(() => []);
    const resetButton = await settings.locator('[data-axf-settings-section="reset"] button[data-axf-command="amberx.settings.reset"]').count().catch(() => 0);
    check(`[${tag}] settings are the default interface: the level toolbar, Notifications, About, Reset, and no Appearance on the desktop`,
// (an app's own sections, e.g. its plugins' pages and Users, come before Notifications: the three of the default interface are there, in their order)
      sections.filter((x) => ['appearance', 'notifications', 'about', 'reset'].includes(x)).join() === 'notifications,about,reset' && levels.join('/') === 'Simple/Basic/Developer/Administrator' && lookSections === 0 && lookSettings === 0 && about.join('/') === 'Name/Version/Build' && resetButton === 1,
      `sections: ${sections.join(', ') || 'none'}; levels: ${levels.join('/') || 'none'}; Appearance sections: ${lookSections}; skin or light / dark settings: ${lookSettings}; about: ${about.join('/') || 'none'}; reset buttons: ${resetButton}`);
    // by voice (the route Phone Connect uses), with the app's settings open on top: "dark mode" is the whole desktop's
    // now, no app is given a look of its own, and the app's page still has no Appearance. The side is put back as it
    // was found, so the run leaves the desktop as it was.
    const voice = (text) => page.evaluate(async (t) => (await fetch('api/shell/voice', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: t }) })).json(), text);
    const sideWas = (await shell()).skins?.inForce?.mode ?? 'system';
    const darkSaid = await voice('dark mode');
    // (said, not pressed: the page is read again, as it is when the phone says it)
    await page.reload({ waitUntil: 'networkidle' });
    const darkView = await shell();
    const stillNoLook = await page.locator(`[data-axf-settings="${app.id}"] [data-axf-settings-section="appearance"]`).count().catch(() => -1);
    const sideBack = await page.evaluate(async (side) => (await fetch('api/shell/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command: 'amberx.appearance.side', args: { side } }) })).json(), sideWas).catch(() => ({}));
    await page.reload({ waitUntil: 'networkidle' });
    const sideNow = (await shell()).skins?.inForce?.mode ?? 'system';
    check(`[${tag}] by voice: "dark mode" makes the whole desktop dark, gives no app a look of its own, and the side goes back as it was`,
      darkSaid.ok && darkSaid.command === 'amberx.settings.mode' && darkSaid.desktop === true && darkView.skins?.inForce?.mode === 'dark' && Object.keys(darkView.appLooks ?? {}).length === 0 && stillNoLook === 0 && sideBack.ok === true && sideNow === sideWas,
      `dark: ${JSON.stringify(darkSaid).slice(0, 160)}; the desktop's side: ${darkView.skins?.inForce?.mode}; apps with a look of their own: ${Object.keys(darkView.appLooks ?? {}).join(', ') || 'none'}; Appearance on the app's page: ${stillNoLook}; back to ${sideWas}: ${sideNow}`);
    await shot('5-settings');
    // every settings page is a dialog over what is open, never the window's own body; on a phone it fills the screen.
    // Its Back closes it and gives the window back, with the window's own way to the desktop
    const settingsBox = await page.locator(`[data-axf-settings-dialog="${app.id}"]`).first().boundingBox().catch(() => null);
    const inWindow = await page.locator(`[data-axf-window] [data-axf-settings="${app.id}"]`).count();
    check(`[${tag}] ${app.label}'s settings open in a dialog over its window${vp.touch ? ', filling the screen' : ''}`,
      !!settingsBox && inWindow === 0 && (!vp.touch || (settingsBox.width >= vp.width - 1 && settingsBox.height >= vp.height - 1)), `${JSON.stringify(settingsBox)}; in the window: ${inWindow}`);
    const dialogBack = page.locator(`[data-axf-settings-dialog="${app.id}"] .fx-dialog__head button`).first();
    await press(dialogBack).catch(() => {});
    await page.locator(`[data-axf-settings-dialog="${app.id}"]`).first().waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
    check(`[${tag}] ${app.label}'s settings dialog closes by its own Back`, (await page.locator(`[data-axf-settings-dialog="${app.id}"]`).count()) === 0);
    await wayBack(`${app.label} after its settings`);
    check(`[${tag}] nothing scrolls sideways`, await noSideScroll());
    const back = settings.locator('button[data-axf-command="amberx.settings.close"]').first();
    if (await back.count()) await press(back);
    await settings.waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});

    const say = (text) => page.evaluate(async (t) => (await fetch('api/shell/voice', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: t }) })).json(), text);
    const runCommand = (command, args) => page.evaluate(async ([c, a]) => (await fetch('api/shell/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command: c, args: a }) })).json(), [command, args]);
    const idle = async () => { await page.waitForFunction(() => !document.getElementById('amberx-view').hasAttribute('aria-busy'), null, { timeout: 10000 }).catch(() => {}); await page.waitForTimeout(300); };

    // 11. open an app and get back: by a button on the app's own screen where it has one (the title bar of a window
    //     that fills the screen, the screen of an app with no page yet), else the dock's Desktop; then by voice
    const fromApp = await waysBack();
    const own = fromApp.find((w) => w.where === 'window') ?? fromApp[0];
    if (own) {
      await press(backButton(own));
      await idle();
      const home = await onDesktop();
      const docked = home.shell.workspace.dock.find((d) => d.id === app.id);
      check(`[${tag}] back from ${app.label} by its ${own.where === 'window' ? 'own' : `${own.where}'s`} button ("${own.label}"): the desktop and its icons show, and ${app.label} stays in the dock`, home.ok && docked?.open === true && docked?.minimized === true, `${home.detail}; dock: ${JSON.stringify(docked ?? null)}`);
      await shot('11-back-from-app');
    }
    const reopened = await say(`open ${app.label}`);
    await page.reload({ waitUntil: 'networkidle' });
    const againOpen = (await shell()).workspace.focused === app.id && (await win.count()) === 1;
    await wayBack(`${app.label} opened by voice`);
    const homeSaid = await say('show the desktop');
    await page.reload({ waitUntil: 'networkidle' });
    const homeByVoice = await onDesktop();
    check(`[${tag}] by voice: "open ${app.label}" opens it and "show the desktop" gets back to the desktop and its icons`, reopened.ok && againOpen && homeSaid.ok && homeByVoice.ok, `open: ${JSON.stringify(reopened).slice(0, 120)}; show the desktop: ${JSON.stringify(homeSaid).slice(0, 120)}; ${homeByVoice.detail}`);
    // the dock brings it back: the rest of the run works on its window
    await press(page.locator(`#amberx-dock button[aria-label^="${app.label} ("]`).first());
    await idle();
    check(`[${tag}] the dock brings ${app.label} back on top`, (await shell()).workspace.focused === app.id && (await win.count()) === 1);

    // 8. edit mode: flip it on, tap a piece, change it there; put it back and switch it off by voice
    const editToggle = page.locator('#amberx-dock [data-axf-command="amberx.edit.on"]');
    if (!(await editToggle.count())) check(`[${tag}] edit mode: the dock has the Edit switch`, false, 'no button on the dock runs amberx.edit.on');
    else {
      const savedBefore = (await runCommand('amberx.edit.pieces', { app: app.id })).assets ?? [];
      await press(editToggle.first());
      await idle();
      const bar = page.locator(`[data-axf-edit-bar="${app.id}"]`);
      const pieces = page.locator(`[data-axf-window="${app.id}"] [data-axf-piece]`);
      const pieceCount = await pieces.count();
      check(`[${tag}] edit mode: Edit flips it on, the edit bar shows and the pieces of ${app.label} can be tapped`, (await bar.count()) === 1 && pieceCount > 0 && (await shell()).edit?.on === true, `${pieceCount} piece(s), ${await bar.count()} edit bar(s)`);
      // a section that collapses when the app has one (a nav section), else whatever piece comes first
      const section = page.locator(`[data-axf-window="${app.id}"] [data-axf-piece^="nav-section:"]`);
      const target = (await section.count()) ? section.first() : pieces.first();
      const pieceId = pieceCount ? await target.getAttribute('data-axf-piece') : null;
      if (pieceId) { await press(target); await idle(); }
      const pickedNow = (await shell()).edit?.picked;
      const offered = await bar.locator('button[data-axf-command^="amberx.edit."]').count();
      check(`[${tag}] edit mode: a tap picks the piece and the bar offers its changes`, Boolean(pieceId) && pickedNow?.piece === pieceId && offered > 1, `tapped ${pieceId ?? 'nothing'}; picked ${JSON.stringify(pickedNow)}; ${offered} button(s) on the bar`);
      await shot('8-edit');
      await wayBack('edit mode');
      const collapse = bar.locator('button[data-axf-command="amberx.edit.collapse"]');
      if (savedBefore.length === 0 && (await collapse.count())) {
        await press(collapse.first());
        await idle();
        const now = await runCommand('amberx.edit.pieces', { app: app.id });
        const made = (now.pieces ?? []).find((x) => x.id === pieceId);
        check(`[${tag}] edit mode: Collapse shows at once and is saved as an asset change`, made?.collapsed === true && (now.assets ?? []).length === 1 && now.assets[0].$axf === 'asset@1', `piece: ${JSON.stringify(made ?? null).slice(0, 160)}; assets: ${(now.assets ?? []).map((a) => `${a.type}/${a.id}`).join(', ') || 'none'}`);
        await shot('8-edit-collapsed');
        const back = await say('put it back');
        const then = await runCommand('amberx.edit.pieces', { app: app.id });
        check(`[${tag}] edit mode by voice: "put it back" puts the piece back and no asset change is left`, back.ok && (then.assets ?? []).length === 0, `${JSON.stringify(back).slice(0, 160)}; assets left: ${(then.assets ?? []).length}`);
      }
      check(`[${tag}] nothing scrolls sideways in edit mode`, await noSideScroll());
      const off = await say('edit mode off');
      await page.reload({ waitUntil: 'networkidle' });
      check(`[${tag}] edit mode by voice: "edit mode off" switches it off`, off.ok && (await shell()).edit?.on === false && (await page.locator('[data-axf-piece]').count()) === 0, JSON.stringify(off).slice(0, 160));
      const savedAfter = (await runCommand('amberx.edit.pieces', { app: app.id })).assets ?? [];
      check(`[${tag}] edit mode: the app's saved edits are as they were found`, JSON.stringify(savedAfter) === JSON.stringify(savedBefore), `${savedBefore.length} before, ${savedAfter.length} after`);
    }

    // 9. the selection matrix, by voice: every logged tweak with its checkbox; a box is checked and unchecked by
    //    voice and the matrix closed again. Nothing is asked to land: a landing would open a pull request.
    const landingsBefore = ((await runCommand('amberx.edit.landings', { app: app.id })).landings ?? []).length;
    const matrixOpened = await say('selection matrix');
    await page.reload({ waitUntil: 'networkidle' });
    const matrix = (await shell()).landing?.apps?.[app.id]?.matrix ?? null;
    const boxes = await page.locator(`[data-axf-matrix="${app.id}"] input.fx-check`).count();
    check(`[${tag}] selection matrix by voice: "selection matrix" lists every logged tweak with a checkbox`, matrixOpened.ok && Boolean(matrix) && boxes === matrix.rows.length && (await page.locator(`[data-axf-toolbar="${app.id}-changes"]`).count()) === 1, `${JSON.stringify(matrixOpened).slice(0, 160)}; ${boxes} box(es), ${matrix?.rows?.length ?? 'no'} row(s)`);
    const pickable = matrix?.rows?.find((r) => r.landable);
    if (pickable) {
      const ticked = await say(`check number ${pickable.n}`);
      await page.reload({ waitUntil: 'networkidle' });
      check(`[${tag}] selection matrix by voice: "check number ${pickable.n}" checks that tweak and Land is offered for just it`, ticked.ok && ticked.checked === 1 && (await page.locator(`[data-axf-matrix="${app.id}"] input.fx-check:checked`).count()) === 1 && (await page.getByRole('button', { name: 'Land 1 change' }).count()) === 1, JSON.stringify(ticked).slice(0, 160));
      // the one switch: drawn once, a registered command with words to say. It is never flipped here (it would send
      // real tweaks live); the engine's own test flips it by voice and takes the send back
      const sendCommand = (await shell()).commands?.find((c) => c.id === 'amberx.edit.send-live');
      check(`[${tag}] selection matrix: the one switch "Send it live" is drawn once and is a command that can be said`, (await page.getByRole('button', { name: 'Send it live' }).count()) === 1 && Boolean(sendCommand) && (sendCommand.phrases ?? []).includes('send it live'), JSON.stringify(sendCommand ?? null).slice(0, 160));
      const unticked = await say('uncheck all');
      check(`[${tag}] selection matrix by voice: "uncheck all" clears the boxes`, unticked.ok && unticked.checked === 0, JSON.stringify(unticked).slice(0, 160));
    }
    check(`[${tag}] nothing scrolls sideways in the selection matrix`, await noSideScroll());
    await wayBack('the selection matrix');
    const shut = await say('close the matrix');
    await page.reload({ waitUntil: 'networkidle' });
    const landingsAfter = ((await runCommand('amberx.edit.landings', { app: app.id })).landings ?? []).length;
    check(`[${tag}] selection matrix by voice: "close the matrix" closes it, and no landing was asked`, shut.ok && (await page.locator(`[data-axf-matrix="${app.id}"]`).count()) === 0 && landingsAfter === landingsBefore, `${JSON.stringify(shut).slice(0, 160)}; landings ${landingsBefore} -> ${landingsAfter}`);

    // 10. the skin preview, by voice: "skins" opens it on the desktop with every element on one screen and the page
    //     wears the skin tried on; "next skin" tries the next one; "close the skin preview" puts the look in force
    //     back. Nothing is picked here: a pick would change the look of the running console.
    const forceBefore = (await shell()).look?.skin?.id;
    const skinsOpened = await say('skins');
    await page.reload({ waitUntil: 'networkidle' });
    const tryingOn = (await shell()).skins?.screen;
    const kinds = ['buttons', 'fields', 'tables', 'rows', 'menus', 'tabs', 'dialogs', 'toolbars', 'cards'];
    const drawn = await page.locator('[data-axf-skin-preview] [data-axf-sample]').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-axf-sample')));
    check(`[${tag}] skin preview by voice: "skins" opens it with every element on one screen, and the page wears the skin tried on`,
      skinsOpened.ok && Boolean(tryingOn) && kinds.every((k) => drawn.includes(k)) && (await shell()).look?.source === 'preview' && (await page.locator('html').getAttribute('data-fx-skin')) === tryingOn.skin.id,
      `${JSON.stringify(skinsOpened).slice(0, 160)}; drawn: ${drawn.join()}`);
    check(`[${tag}] the preview offers the ten preset skins`, (tryingOn?.skins ?? []).length === 10 && (await page.locator('[data-axf-skin-preview] .fx-choice').count()) === 10);
    check(`[${tag}] nothing scrolls sideways in the skin preview`, await noSideScroll());
    await wayBack('the skin preview (opened by voice)');
    const nextSkin = await say('next skin');
    check(`[${tag}] skin preview by voice: "next skin" tries the next one on`, nextSkin.ok && (await shell()).skins?.screen?.skin?.n === (tryingOn?.skin?.n ?? 0) % 10 + 1, JSON.stringify(nextSkin).slice(0, 160));
    // Use stays on screen beside Back to desktop, however narrow the screen: a skin left without it is not kept.
    // It is only looked at here, never pressed: nothing is picked by this run.
    await page.reload({ waitUntil: 'networkidle' });
    const pickShown = (await shell()).skins?.screen?.pick;
    const pickBox = pickShown ? await page.locator('[data-axf-target$="button:pick"]').boundingBox().catch(() => null) : null;
    check(`[${tag}] Use is on screen beside Back to desktop while a skin that is not in force is tried on`,
      !pickShown || (pickBox && pickBox.x >= 0 && pickBox.x + pickBox.width <= vp.width && pickBox.y >= 0 && pickBox.y + pickBox.height <= vp.height && (!vp.touch || pickBox.height >= 44)), JSON.stringify(pickBox));
    const skinsShut = await say('close the skin preview');
    await page.reload({ waitUntil: 'networkidle' });
    check(`[${tag}] skin preview by voice: "close the skin preview" puts the look in force back, and nothing was picked`,
      skinsShut.ok && (await shell()).skins?.open === false && (await shell()).look?.skin?.id === forceBefore && (await page.locator('[data-axf-skin-preview]').count()) === 0, JSON.stringify(skinsShut).slice(0, 160));

    // 13. settings pages (settings-page@1), by voice: "all settings" lists every app and plugin with the way to its
    //     page, and has the way back; "show the desktop" closes the list again. Nothing is changed.
    const placeOpened = await say('all settings');
    await page.reload({ waitUntil: 'networkidle' });
    const placeRows = (await shell()).settingsPlace?.screen?.rows ?? [];
    const placeDrawn = await page.locator('[data-axf-settings-place] [data-axf-row]').count();
    // (desktop-settings@1: Appearance in its own box first, then Desktop settings, then every app and plugin as before)
    const appRows = placeRows.filter((r) => r.id !== 'amberx-desktop');
    const lookFirst = await page.evaluate(() => {
      const place = document.querySelector('[data-axf-settings-place]');
      const look = place?.querySelector('[data-axf-place-appearance]');
      const firstRow = place?.querySelector('[data-axf-row]');
      return !!look && !!firstRow && !!(look.compareDocumentPosition(firstRow) & Node.DOCUMENT_POSITION_FOLLOWING) && firstRow.getAttribute('data-axf-row') === 'amberx-desktop'
        && !!look.querySelector('select') && look.querySelectorAll('[role="radio"]').length === 3;
    });
    check(`[${tag}] the list of settings starts with Appearance in its own box (skin, light / dark / follow the device), then Desktop settings`,
      lookFirst && placeRows[0]?.id === 'amberx-desktop' && placeRows[0]?.open?.command === 'amberx.desktop.settings');
    check(`[${tag}] settings by voice: "all settings" lists every app and plugin with the way to its settings page`,
      placeOpened.ok && appRows.length > 0 && placeDrawn === placeRows.length && appRows.every((r) => r.open?.command === 'amberx.settings.show')
        // an app with no icon has no row of its own here; each of its plugins keeps its row
        && (noIcon ? !placeRows.some((r) => r.id === app.id) && (before.apps ?? []).filter((a) => a.kind === 'plugin' && a.app === app.id).every((a) => placeRows.some((r) => r.id === a.id)) : placeRows.some((r) => r.id === app.id)),
      `${JSON.stringify(placeOpened).slice(0, 160)}; ${placeDrawn} drawn of ${placeRows.length}`);
    check(`[${tag}] nothing scrolls sideways in the list of settings pages`, await noSideScroll());
    await shot('13-settings-list');
    // the desktop's own settings page, by voice: a dialog over the list, with Desktop, Dock and Windows, and Back
    const deskSaid = await say('desktop settings');
    await page.reload({ waitUntil: 'networkidle' });
    const deskDialog = page.locator('[data-axf-settings-dialog="amberx-desktop"]');
    const deskSections = await deskDialog.locator('[data-axf-settings-section]').evaluateAll((n) => n.map((x) => x.getAttribute('aria-label'))).catch(() => []);
    check(`[${tag}] "desktop settings" opens the desktop's own settings in a dialog: Desktop, Dock, Windows, and no Appearance`,
      deskSaid.ok && (await deskDialog.count()) === 1 && ['Desktop', 'Dock', 'Windows'].every((x) => deskSections.includes(x)) && !deskSections.includes('Appearance'), `${JSON.stringify(deskSaid).slice(0, 120)}; ${deskSections.join(', ')}`);
    await shot('13-desktop-settings');
    await press(deskDialog.locator('.fx-dialog__head button').first()).catch(() => {});
    await idle();
    check(`[${tag}] the desktop settings close by their own Back, back to the list`, (await deskDialog.count()) === 0 && (await page.locator('[data-axf-settings-place]').count()) === 1);
    await wayBack('the list of settings pages (opened by voice)');
    const placeShut = await say('show the desktop');
    await page.reload({ waitUntil: 'networkidle' });
    check(`[${tag}] settings by voice: "show the desktop" closes the list of settings pages`,
      placeShut.ok && (await shell()).settingsPlace?.toggle?.on === false && (await page.locator('[data-axf-settings-place]').count()) === 0, JSON.stringify(placeShut).slice(0, 160));

    // 17. tips by voice (desktop-tips@1): "show me the tips" puts the card on the desktop: one tip, its X, no dialog and
    //     no backdrop; its own X puts it away. A browser driven by a test never gets it by itself, and nothing of the switch is changed.
    if ((await shell()).commands?.some((c) => c.id === 'amberx.tips.show')) {
      const tipsSaid = await say('show me the tips');
      await page.reload({ waitUntil: 'networkidle' });
      const tipsCard = page.locator('[data-axf-widget="tips"]');
      const tipWords = (await tipsCard.locator('.amberx-widget__text').innerText().catch(() => '')).trim();
      check(`[${tag}] tips by voice: "show me the tips" puts the tips card on the desktop: one tip, with its X, and no dialog over the screen`,
        tipsSaid.ok && (await tipsCard.count()) === 1 && tipWords.length > 0 && (await tipsCard.locator('[data-axf-part="close"]').count()) === 1 && (await page.locator('.fx-backdrop').count()) === 0, `${JSON.stringify(tipsSaid).slice(0, 120)}; "${tipWords}"`);
      check(`[${tag}] nothing scrolls sideways with the tips up`, await noSideScroll());
      await shot('17-tips');
      await press(tipsCard.locator('[data-axf-part="close"]').first()).catch(() => {});
      await idle();
      check(`[${tag}] the tips are put away by their own X`, (await tipsCard.count()) === 0 && (await shell()).deskTips?.card === null);
    }

    // 12. open Skins and get back: by its own Back to desktop (still there with the preview scrolled to its end), by
    //     the dock's Desktop, and by voice. Each time the preview closes, the icons come back and nothing was picked.
    const skinsButton = page.locator('#amberx-dock button[aria-label="Skins"]');
    const preview = page.locator('[data-axf-skin-preview]');
    const openSkins = async () => { await press(skinsButton.first()); await idle(); return preview.first().waitFor({ state: 'visible', timeout: 10000 }).then(() => true, () => false); };
    const backFromSkins = async (how) => {
      const home = await onDesktop();
      check(`[${tag}] back from Skins by ${how}: the preview closes, the desktop and its icons show, and nothing was picked`, home.ok && home.shell.look?.skin?.id === forceBefore, `${home.detail}; skin in force ${home.shell.look?.skin?.id} (was ${forceBefore})`);
    };
    if (!(await skinsButton.count())) check(`[${tag}] the dock has the Skins button`, false, 'no button on the dock is labelled Skins');
    else {
      check(`[${tag}] the dock's Skins button opens the skin preview`, await openSkins());
      // to the end of the preview: Back to desktop does not scroll away with it
      await page.evaluate(() => {
        for (let n = document.querySelector('[data-axf-skin-preview]'); n; n = n.parentElement) n.scrollTop = n.scrollHeight;
        window.scrollTo(0, document.documentElement.scrollHeight);
      });
      await page.waitForTimeout(300);
      const scrolled = await wayBack('the skin preview, scrolled to its end');
      const corner = scrolled.find((w) => w.where === 'page');
      check(`[${tag}] the skin preview keeps its own Back to desktop on screen at its end`, Boolean(corner), `ways back on screen: ${scrolled.map((w) => `${w.label} (${w.where})`).join(', ') || 'none'}`);
      await shot('12-skins-end');
      // the sample dialog is over the whole preview: it closes by its own button, and the way back is there again
      const dialog = (await shell()).skins?.screen?.dialog;
      const opener = dialog ? page.locator(`[data-axf-skin-preview] button[data-axf-target="${dialog.address}"]`) : null;
      if (opener && (await opener.count())) {
        await opener.first().scrollIntoViewIfNeeded();
        await press(opener.first());
        await idle();
        const closer = page.locator('[data-axf-sample-dialog="open"] .fx-dialog__head button');
        const shown = (await closer.count()) === 1;
        await shot('12-skins-dialog');
        if (shown) { await press(closer.first()); await idle(); }
        check(`[${tag}] the sample dialog over the skin preview closes by its own button`, shown && (await page.locator('[data-axf-sample-dialog="open"]').count()) === 0 && (await shell()).skins?.screen?.dialog?.on === false, `close buttons on the open dialog: ${await closer.count()}`);
        await wayBack('the skin preview, after its sample dialog');
      }
      const out = (await waysBack()).find((w) => w.where === 'page');
      if (out) { await press(backButton(out)); await idle(); }
      await backFromSkins('its Back to desktop button');
      await shot('12-back-from-skins');
      check(`[${tag}] the dock's Skins button opens the skin preview again`, await openSkins());
      await press(page.locator('#amberx-dock button[data-axf-command="amberx.desktop"]').first());
      await idle();
      await backFromSkins('the dock\'s Desktop button');
      check(`[${tag}] the dock's Skins button opens the skin preview a third time`, await openSkins());
      const said = await say('show the desktop');
      await page.reload({ waitUntil: 'networkidle' });
      check(`[${tag}] by voice: "show the desktop" is heard while Skins is open`, said.ok === true, JSON.stringify(said).slice(0, 160));
      await backFromSkins('voice ("show the desktop")');
    }

    // 14. Build Studio, where the host ships it: by voice the way the phone does, and from its entry in the app's nav.
    //     Reading only (the overview, the orchestrator, the pipeline's status): nothing is planned, queued or changed.
    const buildStudio = (await shell()).commands?.some((c) => c.id === 'build-studio.open');
    if (buildStudio) {
      const overview = await say('build studio');
      const builds = await say('show the orchestrator');
      const pipe = await say('pipeline status');
      check(`[${tag}] Build Studio by voice: "build studio", "show the orchestrator" and "pipeline status" each answer in plain words`,
        overview.ok && overview.command === 'build-studio.open' && typeof overview.said === 'string' && builds.ok && Array.isArray(builds.builds) && typeof builds.said === 'string' && pipe.ok && typeof pipe.pipeline?.state === 'string',
        `overview: ${JSON.stringify(overview).slice(0, 140)}; orchestrator: ${JSON.stringify(builds).slice(0, 140)}; pipeline: ${JSON.stringify(pipe).slice(0, 140)}`);
      // who drives the builds, by voice (reading only: the switch itself is Brett's, and is never flipped by a test)
      const driver = await say('who drives the builds');
      check(`[${tag}] Build Studio by voice: "who drives the builds" says who drives and whether the driver here is on or off`,
        driver.ok && driver.command === 'build-studio.driver' && ['old', 'new'].includes(driver.driver?.holder) && ['On', 'Off'].includes(driver.driver?.status) && typeof driver.said === 'string', JSON.stringify(driver).slice(0, 300));
      // from the app's nav, the way a person gets there: the app's window is brought up, its nav is opened where a
      // button folds it away, and Build Studio's entry is pressed. The run then goes back to the desktop it stood on
      const entry = page.locator('nav[data-axf-nav] [data-axf-command="build-studio.open"]').first();
      const entryShows = () => entry.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false);
      await runCommand('amberx.open', { app: app.id });
      await page.reload({ waitUntil: 'networkidle' });
      let inNav = await entryShows();
      if (!inNav && (await navOpener.count())) { await press(navOpener.first()); inNav = await entryShows(); }
      const before13 = errors.length;
      if (inNav) { await entry.scrollIntoViewIfNeeded().catch(() => {}); await press(entry); await page.waitForTimeout(400); }
      await shot('13-build-studio');
      check(`[${tag}] Build Studio from the app's nav: its entry is in ${app.label}'s nav, it is pressed and nothing breaks`, inNav && errors.length === before13,
        inNav ? errors.slice(before13, before13 + 3).join(' | ') : `no entry running build-studio.open showed in ${app.label}'s nav`);
      // 16. Build Studio's screen (page@1): its nav bar with drop-downs, the step slots as badges, the slots dialog,
      //     Testing with the Fix Library. Looking only: what is pressed opens and closes things on the screen and
      //     changes nothing that is saved.
      const bsPage = page.locator('[data-axf-page="build-studio"]').first();
      const pageShows = inNav && await bsPage.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false);
      check(`[${tag}] Build Studio's screen: pressing its nav entry shows its own page in ${noIcon ? 'its own window, once on screen' : `${app.label}'s window`} (not "still being built")`,
        pageShows && (await page.locator('[data-axf-page="build-studio"]').count()) === 1 && (!noIcon || (await shell()).workspace.focused === 'build-studio'), 'no [data-axf-page="build-studio"] was drawn, or it was drawn twice');
      if (pageShows) {
        const before16 = errors.length;
        const navBar = bsPage.locator('nav[data-axf-nav="build-studio-nav"]');
        const entries = await navBar.locator('.fx-pagenav__btn').allTextContents();
        check(`[${tag}] Build Studio's screen: a nav bar with Plans, Orchestrator, Testing, Archive and Settings, and no row of tabs`,
          ['Plans', 'Orchestrator', 'Testing', 'Archive', 'Settings'].every((w) => entries.some((t) => t.includes(w))) && (await bsPage.locator('[role="tablist"]').count()) === 0, entries.join(' | '));
        const drop = (id) => navBar.locator(`[data-axf-target$="/toolbar:nav/button:${id}"]`).first();
        const item = (id) => page.locator(`[data-axf-ctxmenu] [data-axf-target$="/menu:${id}"]`).first();
        await drop('orchestrator').scrollIntoViewIfNeeded().catch(() => {});
        await press(drop('orchestrator'));
        const dropped = await item('builds').waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false);
        const inMenu = dropped ? await page.locator('[data-axf-ctxmenu] [role^="menuitem"]').allTextContents() : [];
        check(`[${tag}] Build Studio's screen: Orchestrator drops down Builds, Queue and Step slots, inside the screen`,
          dropped && ['Builds', 'Queue', 'Step slots'].every((w) => inMenu.some((t) => t.includes(w))) && await page.evaluate(() => { const r = document.querySelector('[data-axf-ctxmenu]')?.getBoundingClientRect(); return !!r && r.left >= 0 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1; }), inMenu.join(' | '));
        if (dropped) { await press(item('builds')); await page.waitForTimeout(400); }
        const slots = (await runCommand('build-studio.pipeline.slots', {})).slots ?? {};
        const badges = bsPage.locator('.fx-statusbadges .fx-statusbadge');
        const badgeCount = await badges.count();
        const freeSaid = await badges.evaluateAll((list) => list.filter((b) => !b.hasAttribute('data-fx-anim')).every((b) => /free/.test(b.textContent)));
        check(`[${tag}] Build Studio's screen: the step slots are one badge each in one row, a free one says free`, badgeCount === slots.total && badgeCount > 0 && freeSaid
          && await bsPage.locator('.fx-statusbadges').evaluate((n) => new Set([...n.children].map((c) => Math.round(c.getBoundingClientRect().top))).size === 1), `${badgeCount} badge(s) for ${slots.total} slot(s)`);
        check(`[${tag}] Build Studio's screen: builds at once is not on the main screen`, !(await bsPage.innerText()).match(/builds at once/i) || (await bsPage.locator('input, select').evaluateAll((list) => !list.some((n) => /builds at once/i.test(n.getAttribute('aria-label') ?? '')))));
        if (badgeCount) {
          await badges.nth(Math.min(1, badgeCount - 1)).scrollIntoViewIfNeeded().catch(() => {});
          await press(badges.nth(Math.min(1, badgeCount - 1)));
          const dialog = page.locator('[data-axf-page-dialog="slots"]').first();
          const opened = await dialog.waitFor({ state: 'visible', timeout: 4000 }).then(() => true, () => false);
          const rows = opened ? await dialog.locator('tbody tr[data-axf-row]').count() : 0;
          const tappedOpen = opened && await dialog.locator('tbody tr[data-axf-row]').nth(Math.min(1, badgeCount - 1)).evaluate((tr) => tr.hasAttribute('data-open') && tr.classList.contains('fx-flash'));
          await shot('16-build-studio-slots');
          check(`[${tag}] Build Studio's screen: a tap on a badge opens the dialog with every slot in a grid, the tapped row open and flashing, inside the screen`,
            opened && rows === slots.total && tappedOpen && await dialog.evaluate((n) => { const r = n.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth + 1 && r.top >= 0 && r.bottom <= window.innerHeight + 1; }), `${rows} row(s); tapped row open and flashing: ${tappedOpen}`);
          if (opened) { await press(dialog.locator('[data-axf-target$="/button:close"]').first()); await page.waitForTimeout(300); }
          check(`[${tag}] Build Studio's screen: the dialog closes by its own button`, (await page.locator('[data-axf-page-dialog]').count()) === 0);
        }
        await drop('testing').scrollIntoViewIfNeeded().catch(() => {});
        await press(drop('testing'));
        const fixes = await item('fixes').waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false);
        if (fixes) { await press(item('fixes')); await page.waitForTimeout(400); }
        check(`[${tag}] Build Studio's screen: Testing has the Fix Library in it, and it opens`, fixes && /Fix Library/.test(await bsPage.locator('.fx-pagehead').first().innerText().catch(() => '')));
        await drop('settings').scrollIntoViewIfNeeded().catch(() => {});
        await press(drop('settings'));
        const settingsDrop = await page.locator('[data-axf-ctxmenu] [role^="menuitem"]').allTextContents().catch(() => []);
        check(`[${tag}] Build Studio's screen: Settings has the way to the plugin's settings page`, settingsDrop.some((t) => /Build Studio settings/.test(t)), settingsDrop.join(' | '));
        await page.keyboard.press('Escape');
        await shot('16-build-studio-screen');
        check(`[${tag}] Build Studio's screen: no sideways scroll, nothing broke, and a way back to the desktop is on screen`, await noSideScroll() && errors.length === before16, errors.slice(before16, before16 + 3).join(' | '));
        await wayBack("Build Studio's screen");
        await runCommand('build-studio.dialog.close', {});
        await runCommand('build-studio.go', { to: 'plans' });
      }
      await runCommand('amberx.desktop', {});
      await page.reload({ waitUntil: 'networkidle' });

      // 15. a plan added, renamed and archived by voice, then deleted from the archive, so the run leaves nothing.
      //     Only where this Build Studio drives. While the old one drives, the same words must be refused in plain
      //     words and leave nothing here (the switch is Brett's: a run never flips it).
      const mark = `clickthrough ${vp.id} ${scheme} ${randomBytes(3).toString('hex')}`;
      const titles = async () => ((await runCommand('build-studio.plans', {})).plans ?? []).map((p) => String(p.title).toLowerCase());
      if (driver.driver?.holder === 'new') {
        const added = await say(`new plan ${mark}`);
        const listed = (await titles()).includes(mark);
        check(`[${tag}] Build Studio by voice: "new plan …" adds a plan and the plans list shows it`,
          added.ok && added.command === 'build-studio.plan.add' && typeof added.plan?.id === 'string' && listed, JSON.stringify(added).slice(0, 240));
        const renamed = await say(`rename plan ${mark} to ${mark} edited`);
        const shown = added.plan?.id ? await runCommand('build-studio.plan', { id: added.plan.id }) : {};
        check(`[${tag}] Build Studio by voice: "rename plan … to …" changes it, and the plan reads back with its new name`,
          renamed.ok && renamed.command === 'build-studio.plan.edit' && renamed.plan?.id === added.plan?.id && String(shown.plan?.title ?? '').toLowerCase() === `${mark} edited`,
          `renamed: ${JSON.stringify(renamed).slice(0, 160)}; read back: ${JSON.stringify(shown).slice(0, 160)}`);
        const archived = await say(`archive plan ${mark} edited`);
        const gone = !(await titles()).some((t) => t.startsWith(mark));
        const inArchive = archived.archived?.id ? await runCommand('build-studio.archive.show', { id: archived.archived.id }) : {};
        check(`[${tag}] Build Studio by voice: "archive plan …" takes it out of the plans and puts it in the archive`,
          archived.ok && archived.command === 'build-studio.archive.add' && gone && inArchive.ok === true && String(inArchive.row?.title ?? '').toLowerCase() === `${mark} edited`,
          `archived: ${JSON.stringify(archived).slice(0, 160)}; still a plan: ${!gone}; in the archive: ${JSON.stringify(inArchive).slice(0, 120)}`);
        // leave nothing: the archived row is deleted for good (it asks first; the second ask deletes), or, if the
        // archive step failed, the plan itself is archived and deleted by its id
        const rowId = archived.archived?.id ?? (added.plan?.id ? (await runCommand('build-studio.archive.add', { id: renamed.plan?.id ?? added.plan.id })).archived?.id : '');
        const asked = rowId ? await runCommand('build-studio.archive.delete', { id: rowId }) : {};
        const deleted = rowId ? await runCommand('build-studio.archive.delete', { id: rowId }) : {};
        const before14 = errors.length;
        const after = rowId ? await runCommand('build-studio.archive.show', { id: rowId }) : {};
        errors.length = before14;                                       // "not there" is the answer wanted here
        check(`[${tag}] Build Studio: deleting from the archive asks first, the second ask deletes, and the run leaves no plan and no archived row`,
          asked.confirm === true && asked.deleted === null && deleted.ok === true && after.ok === false && !(await titles()).some((t) => t.startsWith(mark)),
          `asked: ${JSON.stringify(asked).slice(0, 140)}; deleted: ${JSON.stringify(deleted).slice(0, 140)}; after: ${JSON.stringify(after).slice(0, 100)}`);
      } else {
        const before14 = errors.length;
        const refusedAdd = await say(`new plan ${mark}`);
        errors.length = before14;                                       // the refusal is the answer wanted here
        check(`[${tag}] Build Studio while the old one drives: "new plan …" is refused in plain words and nothing is added here`,
          refusedAdd.ok === false && /old Build Studio is driving/.test(JSON.stringify(refusedAdd)) && !(await titles()).includes(mark), JSON.stringify(refusedAdd).slice(0, 300));
      }
    } else console.log(`[${tag}] this host ships no Build Studio: its step is left out`);

    // 16. Phone Connect, where the host ships it: by voice the way the phone does. Reading only (how it is, which
    //     notices go to the phone): no test notice is sent, so a run never buzzes his phone.
    const phoneConnect = (await shell()).commands?.some((c) => c.id === 'phone-connect.status'); // axf-not-plugin:phone-connect (the new console's own plugin)
    if (phoneConnect) {
      const how = await say('is my phone getting notices');
      const kinds = await say('which notices go to my phone');
      check(`[${tag}] Phone Connect by voice: "is my phone getting notices" and "which notices go to my phone" each answer in plain words`,
        how.ok && how.command === 'phone-connect.status' && typeof how.state === 'string' && typeof how.said === 'string' && kinds.ok && Array.isArray(kinds.kinds) && kinds.kinds.length >= 5 && typeof kinds.said === 'string', // axf-not-plugin:phone-connect
        `status: ${JSON.stringify(how).slice(0, 200)}; kinds: ${JSON.stringify(kinds).slice(0, 140)}`);
    } else console.log(`[${tag}] this host ships no Phone Connect: its step is left out`);

    // 17. the switch from the old pipeline, where the host ships it: by voice, reading only. "How is the switch" says
    //     who runs the builds and every step of the last switch. The switch itself is Brett's press: a test never asks for it.
    const switchThere = (await shell()).commands?.some((c) => c.id === 'pipeline.switchover.status'); // axf-not-plugin:pipeline (the new console's own plugin)
    if (switchThere) {
      const how = await say('how is the switch');
      check(`[${tag}] the switch by voice: "how is the switch" says who runs the builds, in plain words, and changes nothing`,
        how.ok && how.command === 'pipeline.switchover.status' && typeof how.said === 'string' && /runs the builds|drives the builds|switch/i.test(how.said) && typeof how.inCharge?.driverOn === 'boolean', // axf-not-plugin:pipeline
        JSON.stringify(how).slice(0, 240));
    } else console.log(`[${tag}] this host ships no pipeline switch: its step is left out`);

    // 18. the proof build, where the host ships it: by voice, reading only. "Is the port proven" says whether a proof
    //     build has landed and every check of the last one. The proof build itself is a real build: a test never asks for it.
    const proofThere = (await shell()).commands?.some((c) => c.id === 'pipeline.proof.status'); // axf-not-plugin:pipeline (the new console's own plugin)
    if (proofThere) {
      const proven = await say('is the port proven');
      check(`[${tag}] the proof by voice: "is the port proven" says whether the port is proven, in plain words, and changes nothing`,
        proven.ok && proven.command === 'pipeline.proof.status' && typeof proven.done === 'boolean' && typeof proven.said === 'string' && /port is (proven|not done)|proof build/i.test(proven.said) && Array.isArray(proven.checks) && proven.checks.length === 7, // axf-not-plugin:pipeline
        JSON.stringify(proven).slice(0, 240));
    } else console.log(`[${tag}] this host ships no proof build: its step is left out`);

    // 7. by voice: close it, open it, the way the phone does (POST /api/shell/voice), then leave it as it was
    const closed = await say(`close ${app.label}`);
    const afterClose = await shell();
    const opened = await say(`open ${app.label}`);
    const afterOpen = await shell();
    check(`[${tag}] by voice: "close ${app.label}" closes its window and "open ${app.label}" opens it again`,
      closed.ok && !afterClose.workspace.windows.some((w) => w.app === app.id) && opened.ok && afterOpen.workspace.windows.some((w) => w.app === app.id && w.focused),
      `close: ${JSON.stringify(closed).slice(0, 140)}; open: ${JSON.stringify(opened).slice(0, 140)}`);
    if (!wasOpen) await say(`close ${app.label}`);
    // a plugin's own window the run opened on the way (Build Studio's, from the app's nav and by voice) is closed again
    for (const w of (await shell()).workspace.windows) if (w.app !== app.id && !before.workspace.windows.some((b) => b.app === w.app)) await runCommand('amberx.window.close', { app: w.app });
    // showing the desktop put every window away: the ones that were up when the run began come back, in their order
    const wereUp = before.workspace.windows.filter((w) => !w.minimized && w.app !== app.id).sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
    for (const w of wereUp) await runCommand('amberx.open', { app: w.app });
    if (wereUp.length && wasOpen && before.workspace.focused === app.id) await runCommand('amberx.open', { app: app.id });
    const after = await shell();
    const up = (view) => view.workspace.windows.filter((w) => !w.minimized && w.app !== app.id).map((w) => w.app).sort().join();
    check(`[${tag}] every other window is up or put away as it was found`, up(after) === up(before), `before: ${up(before) || 'none up'}; after: ${up(after) || 'none up'}`);
    check(`[${tag}] the shell is left as it was found`, after.workspace.windows.some((w) => w.app === app.id) === wasOpen && JSON.stringify(after.workspace.dock.map((d) => [d.id, d.pinned, d.open])) === JSON.stringify(before.workspace.dock.map((d) => [d.id, d.pinned, d.open])),
      `windows: ${after.workspace.windows.map((w) => w.app).join(', ') || 'none'}; dock: ${after.workspace.dock.map((d) => d.id).join(', ') || 'empty'}`);
    check(`[${tag}] no page error and no failed request`, errors.length === 0, errors.slice(0, 5).join(' | '));
  } catch (e) {
    check(`[${tag}] the click-through ran to its end`, false, String(e?.message ?? e).split('\n')[0]);
    await shot('error').catch(() => {});
  } finally {
    await context.close();
  }
}

/* ------------------------------------------------------------------ the run */

if (docker('version', '--format', '{{.Server.Version}}').status !== 0) skip('Docker is not here; this is the live check, run on the VPS.');
if (docker('inspect', '-f', '{{.State.Running}}', CONTAINER).stdout.trim() !== 'true') skip(`the container ${CONTAINER} is not running (sudo bash deploy/install-devconsole.sh).`);
const pw = await playwright();
if (!pw) skip('no Playwright on this machine (set AXF_PLAYWRIGHT to a playwright-core folder).');
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const ips = docker('inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}', CONTAINER).stdout.trim().split(/\s+/).filter(Boolean);
const token = randomBytes(24).toString('hex');
const relay = await startRelay(token);
let failed = false;
let browser = null;
try {
  if (!relay.ok) { check('the relay inside the container started', false, relay.why); throw new Error('no relay'); }
  // the address of the container this machine can reach
  let base = '';
  let health = null;
  for (const ip of ips) {
    try {
      const r = await fetch(`http://${ip}:${RELAY_PORT}/api/health`, { headers: { 'x-clickthrough': token }, signal: AbortSignal.timeout(4000) });
      if (r.ok) { base = `http://${ip}:${RELAY_PORT}`; health = await r.json(); break; }
    } catch { /* the next network */ }
  }
  check('the running container answers with its database', Boolean(health?.ok) && health?.database === 'ready', health ? JSON.stringify(health) : `no answer on ${ips.join(', ') || 'any network'}`);
  if (WANT_SHA) check(`the container runs the code asked for (${WANT_SHA.slice(0, 9)})`, typeof health?.sha === 'string' && (health.sha.startsWith(WANT_SHA) || WANT_SHA.startsWith(health.sha)), `it runs ${health?.sha ?? 'nothing'}`);
  const refused = base ? await fetch(`${base}/api/shell`, { signal: AbortSignal.timeout(4000) }).then((r) => r.status, () => 0) : 0;
  check('the relay answers only this run', refused === 404, `without the run's token it answered ${refused}`);
  if (!base) throw new Error('no base');

  browser = await pw.chromium.launch();

  // signed out, the public address is the hub's sign-in page (certificate errors are not ignored)
  for (const vp of VIEWPORTS) {
    const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.touch });
    const page = await context.newPage();
    try {
      await page.goto(`https://${DOMAIN}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const at = new URL(page.url());
      check(`[${vp.id}] signed out, https://${DOMAIN} sends the browser to axHub's sign-in page`, at.hostname === HUB && at.pathname.startsWith('/auth/login') && (at.searchParams.get('rd') ?? '').includes(DOMAIN), page.url());
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `${vp.id}-signed-out.png`) });
    } catch (e) {
      check(`[${vp.id}] signed out, https://${DOMAIN} sends the browser to axHub's sign-in page`, false, String(e?.message ?? e).split('\n')[0]);
    } finally { await context.close(); }
  }

  const seen = { app: null, bg: {} };
  for (const vp of VIEWPORTS) for (const scheme of SCHEMES) await pass(browser, base, token, vp, scheme, seen);
  for (const vp of VIEWPORTS) {
    const [light, dark] = SCHEMES.map((s) => seen.bg[`${vp.id}-${s}`]);
    check(`[${vp.id}] light and dark are two looks, not one`, Boolean(light) && Boolean(dark) && light !== dark, `light ${light ?? 'not drawn'}, dark ${dark ?? 'not drawn'}`);
  }
} catch (e) {
  if (!['no relay', 'no base'].includes(e?.message)) check('the run finished', false, String(e?.message ?? e).split('\n')[0]);
} finally {
  await browser?.close().catch(() => {});
  relay.child.stdin.end();                                           // the relay ends with its input
  setTimeout(() => relay.child.kill(), 2000).unref();
}

failed = results.some((r) => !r.ok);
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length} of ${results.length} checks pass${bad.length ? `; failing:\n${bad.map((r) => `  - ${r.name}`).join('\n')}` : '.'}`);
console.log('Not covered: typing a password on axHub and coming back through the wall (a build never signs in as a person).');
process.exit(failed ? 1 : 0);
