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
 *   4. the slide-out nav opens
 *   5. settings open, Appearance first, with the level toolbar and Override axHub
 *   6. light and dark both render: the scheme's own background, text readable on it (WCAG AA)
 *   7. one action by voice: "open <app>" (the route Phone Connect uses), then "close <app>"
 *   8. edit mode: the dock's Edit flips it on, a tap on a piece picks it and the bar shows its changes; a section is
 *      made to collapse (it shows at once and is saved as an asset change), then put back by voice ("put it back")
 *      and edit mode is switched off by voice ("edit mode off")
 *   9. the selection matrix by voice: "selection matrix" lists every logged tweak with a checkbox, "check number N"
 *      checks one and Land is offered for just it, "uncheck all", "close the matrix"; no landing is ever asked here
 *  10. the skin preview by voice: "skins" opens it with every element on one screen and the page wears the skin
 *      tried on, "next skin" tries the next one, "close the skin preview" puts the look in force back; nothing is picked
 *   and throughout: no sideways scroll, no page error, no failed request.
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
    const tile = tiles.first();
    const address = await tile.getAttribute('data-axf-target');
    const app = before.desktop.tiles.find((t) => t.address === address) ?? before.desktop.tiles[0];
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
    await press(tile);
    const win = page.locator(`#amberx-windows [data-axf-window="${app.id}"]`);
    await win.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    await page.waitForFunction(() => !document.getElementById('amberx-view').hasAttribute('aria-busy'), null, { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(400);                                  // the page tells the shell the screen size, then draws again
    const box = await win.boundingBox().catch(() => null);
    const fits = box && box.x >= -1 && box.y >= -1 && box.x + box.width <= vp.width + 1 && box.y + box.height <= vp.height + 1;
    check(`[${tag}] the ${app.label} icon opens it in a window that fits the screen`, Boolean(box) && fits && (await win.getAttribute('role')) === 'dialog',
      box ? `window at ${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)} on a ${vp.width}x${vp.height} screen` : 'no window was drawn');
    await shot('2-window');

    // 3. the dock shows it
    const dockButton = page.locator(`#amberx-dock button[aria-label^="${app.label} ("]`);
    const dockLabel = await dockButton.first().getAttribute('aria-label').catch(() => null);
    check(`[${tag}] the dock shows ${app.label} as the app on top`, dockLabel === `${app.label} (on top)` && (await dockButton.first().getAttribute('aria-pressed')) === 'true', `dock button: ${dockLabel ?? 'none'}`);

    // 4. the slide-out nav opens: something on the page opens the app's nav, and the nav then shows
    const navOpener = page.locator(`[data-axf-command="${app.id}.nav"], button[aria-label*="navigation" i], button[title*="navigation" i]`);
    const nav = page.locator('nav[data-axf-nav]');
    let navDetail = 'nothing on the page opens a nav (no button runs the app\'s nav command)';
    let navOpen = false;
    if (await navOpener.count()) {
      await press(navOpener.first());
      navOpen = await nav.first().waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false);
      navDetail = navOpen ? '' : 'the nav button was pressed and no nav showed';
    }
    const ownNav = (await shell()).appViews?.[app.id]?.nav;
    if (!navOpen) navDetail += `; the shell says ${app.label}'s own nav ${ownNav ? `has ${ownNav.sections.length} section(s)` : 'is not there'}`;
    check(`[${tag}] the slide-out nav opens`, navOpen, navDetail);
    if (navOpen) await shot('4-nav');

    // 5. settings open with Appearance first
    await press(win.locator('button[aria-label^="Open "][aria-label$="settings" i], button[title="Settings"]').first());
    const settings = page.locator(`[data-axf-settings="${app.id}"]`);
    await settings.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    const sections = await settings.locator('[data-axf-settings-section]').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-axf-settings-section'))).catch(() => []);
    const levels = await settings.locator('[role="toolbar"] .fx-seg__opt').allInnerTexts().catch(() => []);
    const override = await settings.locator('[data-axf-settings-section="appearance"] input[role="switch"]').first().getAttribute('aria-label').catch(() => null);
    const themes = await settings.locator('[data-axf-settings-section="appearance"] [role="radio"]').count().catch(() => 0);
    check(`[${tag}] settings open with Appearance first, the level toolbar, Override axHub and the preset themes`,
      sections[0] === 'appearance' && levels.join('/') === 'Simple/Basic/Developer/Administrator' && /override axhub/i.test(override ?? '') && themes > 0,
      `sections: ${sections.join(', ') || 'none'}; levels: ${levels.join('/') || 'none'}; switch: ${override ?? 'none'}; themes: ${themes}`);
    await shot('5-settings');
    check(`[${tag}] nothing scrolls sideways`, await noSideScroll());
    const back = settings.locator('button[data-axf-command="amberx.settings.close"]').first();
    if (await back.count()) await press(back);
    await settings.waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});

    const say = (text) => page.evaluate(async (t) => (await fetch('api/shell/voice', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: t }) })).json(), text);
    const runCommand = (command, args) => page.evaluate(async ([c, a]) => (await fetch('api/shell/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command: c, args: a }) })).json(), [command, args]);
    const idle = async () => { await page.waitForFunction(() => !document.getElementById('amberx-view').hasAttribute('aria-busy'), null, { timeout: 10000 }).catch(() => {}); await page.waitForTimeout(300); };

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
      const unticked = await say('uncheck all');
      check(`[${tag}] selection matrix by voice: "uncheck all" clears the boxes`, unticked.ok && unticked.checked === 0, JSON.stringify(unticked).slice(0, 160));
    }
    check(`[${tag}] nothing scrolls sideways in the selection matrix`, await noSideScroll());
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
    const nextSkin = await say('next skin');
    check(`[${tag}] skin preview by voice: "next skin" tries the next one on`, nextSkin.ok && (await shell()).skins?.screen?.skin?.n === (tryingOn?.skin?.n ?? 0) % 10 + 1, JSON.stringify(nextSkin).slice(0, 160));
    const skinsShut = await say('close the skin preview');
    await page.reload({ waitUntil: 'networkidle' });
    check(`[${tag}] skin preview by voice: "close the skin preview" puts the look in force back, and nothing was picked`,
      skinsShut.ok && (await shell()).skins?.open === false && (await shell()).look?.skin?.id === forceBefore && (await page.locator('[data-axf-skin-preview]').count()) === 0, JSON.stringify(skinsShut).slice(0, 160));

    // 7. by voice: close it, open it, the way the phone does (POST /api/shell/voice), then leave it as it was
    const closed = await say(`close ${app.label}`);
    const afterClose = await shell();
    const opened = await say(`open ${app.label}`);
    const afterOpen = await shell();
    check(`[${tag}] by voice: "close ${app.label}" closes its window and "open ${app.label}" opens it again`,
      closed.ok && !afterClose.workspace.windows.some((w) => w.app === app.id) && opened.ok && afterOpen.workspace.windows.some((w) => w.app === app.id && w.focused),
      `close: ${JSON.stringify(closed).slice(0, 140)}; open: ${JSON.stringify(opened).slice(0, 140)}`);
    if (!wasOpen) await say(`close ${app.label}`);
    const after = await shell();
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
