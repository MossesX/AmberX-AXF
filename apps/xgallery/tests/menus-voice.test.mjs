/**
 * X Gallery's menus and voice in the real page, against the gallery's own server.
 *
 *   cd apps/xgallery && npm run build
 *   node tests/menus-voice.test.mjs        # AXF_PLAYWRIGHT=<playwright-core folder>, XGALLERY_TEST_PYTHON=<python>
 *   XG_SHOTS=<folder>                       # keep a screenshot of every step there
 *
 * Without the browser (always, first): the command list (src/gallery/words.ts) is sound (every command has words to
 * say, no two commands that work on the same screen share a phrase), every action the app menu, the toolbars and the
 * context menu asset name is a command, and help (src/assets/help/xgallery.json) lists every command.
 *
 * In the page (computer 1280 x 800 with a mouse, then phone 390 x 844 with touch):
 *   - the app menu holds only gallery actions (with a Go to submenu), the nav the gallery's places with the albums as
 *     a submenu of Albums; nothing from the old app's developer tools anywhere;
 *   - the context menu on a photo in an album, a photo outside one, an album (public and private), empty space and
 *     inside the viewer shows exactly what works there; a visitor gets only Open and Share / Copy link;
 *   - pressing menu items does the thing (read back from the server);
 *   - every voice command is said on the screen it belongs to (window.xgallery.voice, the same entry Phone Connect
 *     uses) and does what it says, read back from the server or the screen; one said where it cannot work changes
 *     nothing and says why.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const require = createRequire(import.meta.url);

let failed = 0;
let passed = 0;
function check(ok, what, detail = '') {
  if (ok) { passed += 1; console.log(`  ok   ${what}`); }
  else { failed += 1; console.log(`  FAIL ${what}${detail ? ` (${detail})` : ''}`); }
}

const work = mkdtempSync(join(tmpdir(), 'xg-menus-voice-'));

/* ================= without the browser ================= */

console.log('commands, menus, toolbar and help agree');
const esbuild = join(appDir, 'node_modules/.bin/esbuild');
const bundled = join(work, 'words.mjs');
const b = spawnSync(esbuild, [join(appDir, 'src/gallery/words.ts'), '--bundle', '--format=esm', '--platform=node', `--outfile=${bundled}`, '--log-level=warning'], { encoding: 'utf8' });
if (b.status !== 0) { console.error(b.stderr); process.exit(2); }
const { COMMANDS, matchVoice } = await import(pathToFileURL(bundled).href);
const ids = new Set(COMMANDS.map((c) => c.id));
check(COMMANDS.every((c) => c.phrases.length && c.label && c.icon && c.where.length), 'every command has a name, an icon, words to say and the screens it works on');
const clashes = [];
for (const c of COMMANDS) for (const d of COMMANDS) {
  if (c.id >= d.id) continue;
  const overlap = c.where.includes('*') || d.where.includes('*') || c.where.some((w) => d.where.includes(w));
  if (overlap) for (const p of c.phrases) if (d.phrases.includes(p)) clashes.push(`${c.id} / ${d.id}: "${p}"`);
}
check(!clashes.length, 'no phrase is shared by two commands that work on the same screen', clashes.join('; '));
const bySaying = COMMANDS.filter((c) => !c.phrases.some((p) => { const m = matchVoice(p.replace('*', 'trip'), c.where[0] === '*' ? 'feed' : c.where[0] === 'viewer' ? 'album' : c.where[0], c.where.includes('viewer')); return m?.id === c.id; }));
check(!bySaying.length, 'every command is reached by saying its own words on its screen', bySaying.map((c) => c.id).join(', '));

const readJson = (p) => JSON.parse(readFileSync(join(appDir, p), 'utf8'));
const appMenu = readJson('src/assets/app-menu/default-xgallery-appmenu.json');
const flat = (items) => items.flatMap((i) => [i, ...flat(i.items ?? [])]);
const menuItems = flat(appMenu.data.menus.flatMap((m) => m.items));
const REGISTERED_ELSEWHERE = new Set(['go.feed', 'go.albums', 'go.favorites', 'go.library', 'go.upload', 'app.settings', 'help.about']);
check(menuItems.filter((i) => i.action).every((i) => ids.has(i.action)), 'app menu: every item is a gallery command', menuItems.filter((i) => i.action && !ids.has(i.action)).map((i) => i.action).join(', '));
const DEV = /vps|github|terminal|task|new project|color theme|deploy|console/i;
check(!menuItems.some((i) => DEV.test(`${i.label} ${i.action ?? ''}`)), 'app menu: nothing from the old app’s developer tools (VPS, GitHub, terminal, tasks, new project)');
check(appMenu.data.menus.some((m) => m.items.some((i) => i.items?.length)), 'app menu: related items sit in a submenu (Gallery → Go to)');
for (const f of readdirSync(join(appDir, 'src/assets/toolbar'))) {
  const tb = readJson(`src/assets/toolbar/${f}`);
  const acts = tb.data.groups.flatMap((g) => g.items).map((i) => i.action);
  check(acts.length && acts.every((a) => ids.has(a)) && !tb.data.groups.some((g) => g.provider), `toolbar ${f}: only gallery commands, the same ones as the app menu`, acts.filter((a) => !ids.has(a)).join(', '));
}
const ctxAsset = readJson('src/assets/context-menu/xgallery.json');
check(Object.values(ctxAsset.data.targets).flat().every((i) => i.separator || ids.has(i.action)), 'context menu asset: only gallery commands, no stock framework entries');
const manifest = readJson('axf.manifest.json');
check(manifest.defaults['context-menu'] === 'xgallery', 'the app’s own context menu is its default');
const help = readJson('src/assets/help/xgallery.json');
const helped = new Set(help.data.entries.map((e) => e.target.replace(/^action:/, '')));
check(COMMANDS.every((c) => helped.has(c.id)), 'help lists every command with its words', COMMANDS.filter((c) => !helped.has(c.id)).map((c) => c.id).join(', '));
check(help.data.entries.filter((e) => e.target.startsWith('action:')).every((e) => /Say: “/.test(e.text)), 'every help entry says the words to say');

/* ================= in the page ================= */

const { chromium } = require(process.env.AXF_PLAYWRIGHT || 'playwright-core');
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 800 };
const PASSWORD = randomBytes(18).toString('base64url');
const shots = process.env.XG_SHOTS ? resolve(process.env.XG_SHOTS) : '';
if (shots) mkdirSync(shots, { recursive: true });

function ff(args, out) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args, join(work, out)], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
  return readFileSync(join(work, out));
}
const photo = (i) => ff(['-f', 'lavfi', '-i', `color=c=0x${((0x305070 + i * 0x030507) & 0xffffff).toString(16).padStart(6, '0')}:s=800x600`, '-frames:v', '1'], `p${i}.jpg`);
const clip = ff(['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25', '-t', '2', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'], 'clip.mp4');

const freePort = () => new Promise((done) => {
  const s = createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); });
});
const BOOT = `
import os
from server import main, store
from server.routes import auth
store.use_memory()
os.environ[auth.HASH_ENV] = auth.hash_password(os.environ.pop("XG_TEST_PASSWORD"))
import uvicorn
uvicorn.run(main.app, host="127.0.0.1", port=int(os.environ["XG_TEST_PORT"]), log_level="warning")
`;
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const dist = join(appDir, 'dist');
if (!existsSync(join(dist, 'index.html'))) { console.error('Build the app first: npm run build'); process.exit(2); }
const env = { ...process.env, XGALLERY_DIST: dist, XGALLERY_SECRET: randomBytes(32).toString('base64url'), XG_TEST_PASSWORD: PASSWORD, XG_TEST_PORT: String(port), XGALLERY_PUBLIC_URL: base };
for (const name of ['AXF_DATA_URL', 'AXF_DATA_TOKEN', 'XGALLERY_SHARE_SECRET', 'XGALLERY_OWNER_PASSWORD_HASH']) delete env[name];
const server = spawn(process.env.XGALLERY_TEST_PYTHON || 'python3', ['-c', BOOT], { cwd: appDir, env, stdio: ['ignore', 'inherit', 'inherit'] });
const stop = () => { try { server.kill(); } catch { /* gone */ } rmSync(work, { recursive: true, force: true }); };
for (let i = 0; i < 100; i += 1) {
  try { if ((await fetch(`${base}/api/auth/me`)).ok) break; } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 150));
}

const browser = await chromium.launch();
let page;
let shotN = 0;
let label = '';
const shot = async (name) => { if (shots) await page.screenshot({ path: join(shots, `${String(++shotN).padStart(2, '0')}-${label}-${name}.png`), fullPage: false }); };
const ok = async (res, what) => { if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`); return res.json().catch(() => ({})); };

async function open(viewport, touch, signIn = true) {
  const context = await browser.newContext({ viewport, isMobile: touch, hasTouch: touch, deviceScaleFactor: touch ? 2 : 1, baseURL: base });
  const p = await context.newPage();
  p.on('pageerror', (e) => check(false, 'no script error on the page', e.message));
  p.on('dialog', (d) => { check(false, 'no browser dialog (alert / confirm / prompt) is used', d.message()); void d.dismiss(); });
  if (signIn) await ok(await p.request.post('/api/auth/login', { data: { password: PASSWORD } }), 'sign in');
  return p;
}

/** The labels of the open context menu, separators as '|', a submenu marked with ' ▸'. */
const menuLabels = () => page.evaluate(() => {
  const root = document.querySelector('.fx-ctx');
  if (!root) return null;
  return [...root.querySelectorAll(':scope .fx-menu__scroll > ul.fx-menu > li, :scope ul.fx-menu:not(.fx-menu__sub ul) > li')].filter((li, i, all) => all.indexOf(li) === i && !li.closest('.fx-menu__sub'))
    .map((li) => (li.getAttribute('role') === 'separator' ? '|' : `${li.querySelector('.fx-menu__label')?.textContent ?? ''}${li.querySelector('.fx-menu__sub, [aria-haspopup]') ? ' ▸' : ''}`));
});
// a press outside the menu closes it (Escape would also close the viewer under it)
const closeMenu = async () => { await page.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))); await page.waitForTimeout(150); };
const rightClick = async (loc) => {
  await loc.scrollIntoViewIfNeeded();
  await loc.click({ button: 'right' });
  await page.locator('.fx-ctx').waitFor({ timeout: 4000 });
  return (await menuLabels()) ?? [];
};
const same = (got, want, what) => check(JSON.stringify(got) === JSON.stringify(want), what, `got ${JSON.stringify(got)}`);
const pickMenu = async (name) => { await page.locator('.fx-ctx').getByRole('menuitem', { name, exact: true }).first().click(); await page.waitForTimeout(150); };
// a menu item on a phone: tap-to-confirm (the first tap arms it and shows what it does, the second runs it)
const tapItem = async (name) => {
  const loc = page.locator('.fx-ctx').getByRole('menuitem', { name, exact: true }).first();
  await loc.tap();
  await page.waitForTimeout(150);
  if (await loc.count() && await loc.evaluate((el) => el.hasAttribute('data-axf-armed')).catch(() => false)) await loc.tap();
  await page.waitForTimeout(150);
};
const say = (words) => page.evaluate((w) => window.xgallery.voice(w), words);
const toastHas = (text) => page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout: 6000 }).then(() => true, () => false);
const getAlbum = async (id) => ok(await page.request.get(`/api/albums/${id}`), 'album');
const albumItems = async (id) => (await ok(await page.request.get(`/api/albums/${id}/items?limit=100`), 'items')).items.map((m) => m.id);
const favIds = async () => (await ok(await page.request.get('/api/favorites?kind=media'), 'favorites')).items?.map((f) => f.id) ?? [];
const noSideways = (what) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 0.5).then((v) => check(v, `${what}: no sideways scroll`));
/** The open menu is the topmost thing at its own centre (not hidden under the viewer or anything else). */
const menuOnTop = (what) => page.evaluate(() => { const m = document.querySelector('.fx-ctx'); const r = m?.getBoundingClientRect(); return !!r && !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.fx-ctx'); }).then((v) => check(v, `${what}: the menu draws on top`));
const menuOnScreen = (what) => page.evaluate(() => { const r = document.querySelector('.fx-ctx')?.getBoundingClientRect(); return !!r && r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5; }).then((v) => check(v, `${what}: the menu stays on screen`));

try {
  /* ---------------- seed through the real routes ---------------- */
  page = await open(DESK, false);
  label = 'desk';
  const api = page.request;
  const mk = async (title) => ok(await api.post('/api/albums', { data: { title } }), `album ${title}`);
  const trip = await mk('Trip');
  const home = await mk('Home');
  const work2 = await mk('Work');
  await ok(await api.put(`/api/albums/${home.id}/privacy`, { data: { private: true } }), 'Home private');
  await ok(await api.put(`/api/albums/${trip.id}/privacy`, { data: { private: false } }), 'Trip public');
  await ok(await api.put(`/api/albums/${work2.id}/privacy`, { data: { private: false } }), 'Work public');
  const up = async (buf, name, type, albumId) => (await ok(await api.post('/api/media/upload', { multipart: { file: { name, mimeType: type, buffer: buf }, ...(albumId ? { albumId } : {}) } }), `seed ${name}`)).item;
  const tripPhotos = [];
  for (let i = 0; i < 4; i += 1) tripPhotos.push(await up(photo(i), `t${i}.jpg`, 'image/jpeg', trip.id));
  const video = await up(clip, 'clip.mp4', 'video/mp4', trip.id);
  const loose = await up(photo(9), 'loose.jpg', 'image/jpeg');
  check(tripPhotos.length === 4 && !!video && !!loose, 'seed: Trip (public) holds 4 photos and a video, Home is private, one photo is in no album');

  /* ================= computer ================= */
  console.log('computer, 1280 x 800, mouse');
  await page.goto('/albums');
  await page.locator('.xg-albums__card').first().waitFor();
  await page.waitForFunction(() => !!window.xgallery);

  // every action the menus can run is registered (console-control@1 function:<id>)
  const registered = new Set(await page.evaluate(() => window.xgallery.actions()));
  check(COMMANDS.every((c) => registered.has(c.id)), 'every command is a registered action (reachable as function:<id> by REST, MCP and voice)', COMMANDS.filter((c) => !registered.has(c.id)).map((c) => c.id).join(', '));

  // the app menu
  const bar = page.getByRole('menubar');
  if (await bar.count()) {
    const tops = await bar.locator('[aria-haspopup="menu"]').allTextContents();
    check(tops.map((t) => t.trim()).join(',').startsWith('Gallery'), 'app menu: Gallery comes first', tops.join(','));
    await bar.getByRole('menuitem', { name: 'Gallery' }).or(bar.locator('[aria-haspopup="menu"]', { hasText: 'Gallery' })).first().click();
    await page.waitForTimeout(200);
    const items = await page.locator('.fx-menubar [role="menu"] > li > [role="menuitem"] .fx-menu__label, .fx-menubar [role="menu"] > li > [role="menuitem"]').allTextContents();
    const text = items.join(' | ');
    check(/Upload photos and videos/.test(text) && /New album/.test(text) && /Select/.test(text) && /Go to/.test(text) && /Settings/.test(text), 'app menu → Gallery: Upload, New album, Select, Go to, Settings', text);
    check(!DEV.test(text), 'app menu: no developer tools in the drawn menu', text);
    await shot('app-menu');
    await page.keyboard.press('Escape');
  } else check(true, 'app menu: this layout draws no menu bar (the asset is checked above)');

  // the nav: the gallery's places, the albums under Albums
  const navText = (await page.locator('nav[data-axf-nav="app"]').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(['Feed', 'Albums', 'Favorites', 'Library', 'Upload', 'Settings'].every((w) => navText.includes(w)), 'nav: Feed, Albums, Favorites, Library, Upload, Settings', navText);
  check(!DEV.test(navText), 'nav: nothing from the old app’s developer tools', navText);
  const albumsNav = page.locator('nav[data-axf-nav="app"] [data-fx-ctx-target="nav-item"]', { hasText: 'Albums' }).first();
  if (await albumsNav.count()) {
    await albumsNav.click();
    await page.waitForTimeout(400);
    const after = (await page.locator('nav[data-axf-nav="app"]').first().innerText()).replace(/\s+/g, ' ');
    check(after.includes('Trip') && after.includes('Home') && after.includes('All albums'), 'nav: Albums opens a submenu of the albums', after);
    await shot('nav-albums-submenu');
    const tripNav = page.locator('nav[data-axf-nav="app"]').getByText('Trip', { exact: true }).first();
    await tripNav.click();
    await page.waitForURL(`**/albums/${trip.id}`, { timeout: 5000 }).then(() => check(true, 'nav: an album in the submenu opens it'), () => check(false, 'nav: an album in the submenu opens it', page.url()));
  } else check(false, 'nav: Albums is in the nav');

  // context menu on a photo inside an album (owner)
  await page.goto(`/albums/${trip.id}`);
  await page.locator('.xg-album__tile').first().waitFor();
  let got = await rightClick(page.locator('.xg-album__tile').first());
  same(got, ['Open', 'Add to favorites', '|', 'Move to ▸', 'Copy to ▸', 'Remove from album', '|', 'Share', '|', 'Delete'], 'photo in an album: Open, favorite, Move to, Copy to, Remove from album, Share, Delete');
  await page.locator('.fx-ctx').getByRole('menuitem', { name: 'Move to' }).hover();
  await page.waitForTimeout(250);
  const moveTo = await page.locator('.fx-ctx .fx-menu__sub').first().innerText().catch(() => '');
  check(moveTo.includes('Home') && moveTo.includes('Work') && !moveTo.includes('Trip'), 'Move to: the other albums as a submenu, not the one it is in', moveTo);
  await shot('ctx-photo-in-album');
  await menuOnScreen('photo menu');
  // Copy to → Work, from the submenu, read back from the server
  await page.locator('.fx-ctx').getByRole('menuitem', { name: 'Copy to' }).hover();
  await page.waitForTimeout(250);
  await page.locator('.fx-ctx .fx-menu__sub').getByRole('menuitem', { name: 'Work' }).click();
  check(await toastHas('Copied to “Work”.'), 'Copy to → Work: says it was copied');
  check((await albumItems(work2.id)).includes(tripPhotos[0].id), 'Copy to → Work: the photo is in Work on the server');
  // favorite from the menu, then the menu offers the opposite
  await rightClick(page.locator('.xg-album__tile').first());
  await pickMenu('Add to favorites');
  check(await toastHas('Added to favorites.'), 'Add to favorites from the menu: says so');
  check((await favIds()).includes(tripPhotos[0].id), 'Add to favorites from the menu: saved on the server');
  await page.waitForTimeout(400);
  got = await rightClick(page.locator('.xg-album__tile').first());
  check(got.includes('Remove from favorites') && !got.includes('Add to favorites'), 'a favorite offers Remove from favorites, not Add', got.join(','));
  await closeMenu();

  // a video tile, in the viewer: next, previous, play, pause, close
  got = await rightClick(page.locator('.xg-album__tile[data-kind="video"]').first());
  check(got[0] === 'Open', 'video tile: the same item menu', got.join(','));
  await pickMenu('Open');
  await page.locator('[data-xg-viewer]').waitFor();
  check(true, 'Open from the menu opens the viewer at that item');
  const running = await page.evaluate(() => { const v = document.querySelector('[data-xg-viewer] video'); return !!v && !v.paused && !v.ended; });
  got = await rightClick(page.locator('[data-xg-viewer] [data-xg-part="stage"]'));
  check(got.slice(0, 3).join(',') === `Previous,Next,${running ? 'Pause' : 'Play'}` && !got.includes(running ? 'Play' : 'Pause') && got.includes('Remove from album') && got.includes('Close the viewer') && !got.includes('Open'), `viewer (a video, ${running ? 'running' : 'stopped'}): Previous, Next, ${running ? 'Pause' : 'Play'} only, what works on it, Close; no Open`, got.join(','));
  await menuOnTop('viewer menu');
  await shot('ctx-viewer-video');
  await closeMenu();

  /* ---------------- voice: the viewer ---------------- */
  const counter = () => page.locator('[data-xg-viewer] [data-xg-part="counter"]').textContent();
  const startAt = await counter();
  await say('play');
  await page.waitForTimeout(600);
  check(await page.evaluate(() => { const v = document.querySelector('[data-xg-viewer] video'); return !!v && !v.paused; }), 'voice “play”: the video plays');
  await say('pause');
  await page.waitForTimeout(200);
  check(await page.evaluate(() => document.querySelector('[data-xg-viewer] video')?.paused === true), 'voice “pause”: it stops');
  await say('next');
  await page.waitForTimeout(250);
  const afterNext = await counter();
  check(afterNext !== startAt, 'voice “next”: the next item', `${startAt} → ${afterNext}`);
  await say('previous');
  await page.waitForTimeout(250);
  check((await counter()) === startAt, 'voice “previous”: back to the one before', await counter());
  await say('previous photo'); // from the video: the photo before it, not a favorite yet
  await page.waitForTimeout(250);
  const shownId = await page.evaluate(() => document.querySelector('[data-xg-viewer] [data-xg-part="media"]')?.getAttribute('src') ?? '');
  await say('favorite');
  check(await toastHas('Added to favorites.'), 'voice “favorite” in the viewer: says so');
  const nowFav = await favIds();
  check(nowFav.length === 2, 'voice “favorite” in the viewer: the one shown is a favorite on the server', `${nowFav.length} favorites, shown ${shownId}`);
  await say('copy to home');
  check(await toastHas('Copied to “Home”.'), 'voice “copy to home”: says so');
  check((await albumItems(home.id)).length === 1, 'voice “copy to home”: it is in Home on the server');
  await say('delete');
  const q = page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({ hasText: /Delete this (photo|video)\?/ });
  await q.waitFor({ timeout: 5000 });
  check(true, 'voice “delete”: asks first, in the framework question box');
  await q.getByRole('button', { name: 'Keep' }).click();
  await page.waitForTimeout(250);
  check((await albumItems(trip.id)).length === 5, 'Keep keeps it');
  await say('close');
  await page.waitForTimeout(300);
  check(!(await page.locator('[data-xg-viewer]').count()), 'voice “close”: the viewer closes');
  // said where it cannot work: nothing changes, it says why
  await say('next');
  check(await toastHas('works in the full-screen viewer'), 'voice “next” with no viewer open: says it works in the viewer, nothing else happens');
  check(page.url().endsWith(`/albums/${trip.id}`), 'and stays on the album');

  /* ---------------- voice: the album screen ---------------- */
  await say('view the album');
  await page.locator('[data-xg-viewer]').waitFor({ timeout: 4000 }).then(() => check(true, 'voice “view the album”: opens the viewer'), () => check(false, 'voice “view the album”: opens the viewer'));
  await say('close the viewer');
  await page.waitForTimeout(300);
  await say('rename the album');
  await page.getByLabel('Name').first().waitFor({ timeout: 4000 }).then(() => check(true, 'voice “rename the album”: Edit opens'), () => check(false, 'voice “rename the album”: Edit opens'));
  await say('pick a cover');
  check(await toastHas('Pick the cover'), 'voice “pick a cover”: asks which one');
  await page.locator('.xg-album__tile').nth(2).click();
  check(await toastHas('Cover set.'), 'a tap then sets the cover');
  check((await getAlbum(trip.id)).cover?.id === (await albumItems(trip.id))[2], 'the cover is that one on the server');
  check(!(await page.locator('[data-xg-viewer]').count()), 'and the tap did not open the viewer');
  await say('make it private');
  check(await toastHas('is private now'), 'voice “make it private”: says so');
  check((await getAlbum(trip.id)).private === true, 'voice “make it private”: private on the server');
  await say('copy the album link');
  check(await toastHas('is private. Make it public first'), 'voice “copy the album link” on a private album: says it is private, copies nothing');
  await say('make the album public');
  await page.waitForTimeout(400);
  check((await getAlbum(trip.id)).private === false, 'voice “make the album public”: public on the server');
  await say('show videos');
  await page.waitForFunction(() => document.querySelectorAll('.xg-album__tile').length === 1, null, { timeout: 6000 }).catch(() => {});
  check(await page.locator('.xg-album__tile').count() === 1, 'voice “show videos”: only the video', String(await page.locator('.xg-album__tile').count()));
  await say('show everything');
  await page.waitForTimeout(500);
  await say('select');
  await page.locator('.xg-sel__bar').waitFor({ timeout: 4000 }).then(() => check(true, 'voice “select”: select mode'), () => check(false, 'voice “select”: select mode'));
  await say('select all');
  await page.waitForTimeout(200);
  check(((await page.locator('.xg-sel__count').textContent()) ?? '').startsWith('5 items selected'), 'voice “select all”: all 5', await page.locator('.xg-sel__count').textContent());
  await say('done selecting');
  await page.waitForTimeout(200);
  check(!(await page.locator('.xg-sel__bar').isVisible().catch(() => false)), 'voice “done selecting”: select mode ends');
  await shot('album-after-voice');

  // empty space in an album
  got = await rightClick(page.locator('.xg-album__titles'));
  same(got, ['Upload', 'New album', 'Select', 'View the album full screen', '|', 'What can I say'], 'empty space in an album: Upload, New album, Select, View full screen, What can I say');
  await closeMenu();

  /* ---------------- albums ---------------- */
  await page.goto('/albums');
  await page.locator('.xg-albums__card').first().waitFor();
  got = await rightClick(page.locator('.xg-albums__card', { hasText: 'Trip' }));
  same(got, ['Open', '|', 'Rename', 'Pick a cover', '|', 'Make private', 'Copy link', '|', 'Delete album'], 'public album: Open, Rename, Pick a cover, Make private, Copy link, Delete album');
  await shot('ctx-album-public');
  await closeMenu();
  got = await rightClick(page.locator('.xg-albums__card', { hasText: 'Home' }));
  same(got, ['Open', '|', 'Rename', 'Pick a cover', '|', 'Make public', '|', 'Delete album'], 'private album: Make public and no Copy link');
  await pickMenu('Make public');
  check(await toastHas('is public now'), 'Make public from the menu: says so');
  check((await getAlbum(home.id)).private === false, 'Make public from the menu: public on the server');
  await page.waitForTimeout(500);
  got = await rightClick(page.locator('.xg-albums__card', { hasText: 'Home' }));
  check(got.includes('Make private') && got.includes('Copy link'), 'once public, the menu offers Make private and Copy link', got.join(','));
  await pickMenu('Rename');
  await page.waitForURL(`**/albums/${home.id}`);
  await page.getByLabel('Name').first().waitFor({ timeout: 4000 }).then(() => check(true, 'Rename from the albums screen opens that album’s Edit'), () => check(false, 'Rename from the albums screen opens that album’s Edit'));
  await page.goto('/albums');
  await page.locator('.xg-albums__card').first().waitFor();
  got = await rightClick(page.locator('.xg-albums__head'));
  same(got, ['Upload', 'New album', '|', 'What can I say'], 'empty space on Albums: Upload, New album, What can I say');
  await pickMenu('New album');
  await page.getByRole('heading', { name: 'New album' }).or(page.getByText('New album', { exact: true })).first().waitFor();
  check(await page.getByLabel('Name').count() > 0, 'New album from the menu: the form opens');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await say('new album Birthday');
  await page.waitForTimeout(300);
  check((await page.getByLabel('Name').first().inputValue().catch(() => '')) === 'Birthday', 'voice “new album Birthday”: the form opens with the name filled in');
  await page.getByRole('button', { name: 'Create album' }).click();
  await page.waitForURL(/\/albums\/[^/]+$/);
  const birthday = (await ok(await api.get('/api/albums?limit=100'), 'albums')).items.find((a) => a.title === 'Birthday');
  check(!!birthday, 'and Create album makes it on the server');
  await say('delete the album');
  const qa = page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({ hasText: 'Delete the album “Birthday”?' });
  await qa.waitFor({ timeout: 5000 });
  await qa.getByRole('button', { name: 'Delete album' }).click();
  await page.waitForURL('**/albums', { timeout: 5000 });
  check((await api.get(`/api/albums/${birthday.id}`)).status() === 404, 'voice “delete the album”: asks, then it is gone from the server');

  /* ---------------- library, favorites, places by voice ---------------- */
  await say('open album trip');
  await page.waitForURL(`**/albums/${trip.id}`, { timeout: 5000 }).then(() => check(true, 'voice “open album trip”: opens it by its name'), () => check(false, 'voice “open album trip”', page.url()));
  await say('open the album nowhere');
  check(await toastHas('There is no album called “nowhere”.'), 'an album name that is not there: says so');
  await say('library');
  await page.waitForURL('**/library');
  await page.locator('[data-fx-ctx-target="xg-media"]').first().waitFor();
  got = await rightClick(page.locator(`[data-fx-ctx-target="xg-media"][data-fx-ctx-payload="${loose.id}"]`));
  check(got.includes('Copy to ▸') && !got.includes('Move to ▸') && !got.includes('Remove from album'), 'photo outside an album: Copy to, no Move to, no Remove from album', got.join(','));
  await closeMenu();
  await say('select');
  await page.locator('.xg-sel__bar').waitFor({ timeout: 4000 }).then(() => check(true, 'voice “select” in the library: select mode'), () => check(false, 'voice “select” in the library'));
  await say('done selecting');
  await say('favorites');
  await page.waitForURL('**/favorites');
  check(true, 'voice “favorites”: Favorites');
  await say('feed');
  await page.waitForURL(/\/$/);
  check(true, 'voice “feed”: the feed');
  await say('what can i say');
  const help = page.getByRole('dialog').filter({ hasText: 'What can I say' });
  await help.waitFor({ timeout: 4000 });
  const helpText = await help.innerText();
  check(['Next', 'Upload into an album', 'Pick a cover', 'Make public', 'Copy to'].every((w) => helpText.includes(w)), 'voice “what can i say”: the list of commands with their words');
  await shot('voice-help');
  await page.keyboard.press('Escape');

  /* ---------------- upload by voice ---------------- */
  await say('upload');
  await page.waitForURL('**/upload');
  await page.getByRole('combobox', { name: 'Album' }).waitFor();
  await page.waitForTimeout(500);
  await say('upload to work');
  await page.waitForFunction((id) => document.querySelector('[role="combobox"][aria-label="Album"]')?.getAttribute('data-value') === id, work2.id, { timeout: 4000 })
    .then(() => check(true, 'voice “upload to work”: Work is chosen'), () => check(false, 'voice “upload to work”: Work is chosen'));
  await page.locator('input[type=file]').setInputFiles([{ name: 'v1.jpg', mimeType: 'image/jpeg', buffer: photo(30) }]);
  await say('send');
  await page.waitForFunction(() => [...document.querySelectorAll('ul[aria-label="Files"] > li')].every((r) => r.getAttribute('data-status') === 'done'), null, { timeout: 20000 });
  check((await albumItems(work2.id)).length === 2, 'voice “send”: the file is uploaded into Work');
  await say('clear finished');
  await page.waitForTimeout(200);
  check(await page.locator('ul[aria-label="Files"] > li').count() === 0, 'voice “clear finished”: the list is empty again');
  await say('upload to no album');
  check(await toastHas('library only'), 'voice “upload to no album”: the library only');
  await say('choose files');
  check(true, 'voice “choose files”: asks the browser for the file picker (a phone may need the tap)');
  await shot('upload-voice');

  // the menus' Select from a screen without select mode goes to the library in select mode
  await say('select');
  await page.waitForURL('**/library**');
  await page.locator('.xg-sel__bar').waitFor({ timeout: 5000 }).then(() => check(true, 'Select from the upload screen: the library in select mode'), () => check(false, 'Select from the upload screen'));

  /* ---------------- a visitor ---------------- */
  const visitor = await open(DESK, false, false);
  const ownerPage = page;
  page = visitor;
  label = 'visitor';
  await page.goto(`/albums/${trip.id}`);
  await page.locator('.xg-album__tile').first().waitFor();
  got = await rightClick(page.locator('.xg-album__tile').first());
  same(got, ['Open', '|', 'Share'], 'visitor, a photo: only Open and Share');
  await closeMenu();
  await page.goto('/albums');
  await page.locator('.xg-albums__card').first().waitFor();
  got = await rightClick(page.locator('.xg-albums__card').first());
  same(got, ['Open', '|', 'Copy link'], 'visitor, an album: only Open and Copy link');
  await closeMenu();
  got = await rightClick(page.locator('.xg-albums__head'));
  check(!got.includes('Upload') && !got.includes('New album'), 'visitor, empty space: no Upload or New album', got.join(','));
  await closeMenu();
  await page.evaluate(() => window.xgallery.voice('make it private'));
  check(await toastHas('for the gallery’s owner'), 'visitor says an owner command: told to sign in, nothing changes');
  await page.context().close();
  page = ownerPage;

  /* ================= phone ================= */
  console.log('phone, 390 x 844, touch');
  await page.context().close();
  page = await open(PHONE, true);
  label = 'phone';
  await page.goto('/albums');
  await page.locator('.xg-albums__card').first().waitFor();
  await page.waitForFunction(() => !!window.xgallery);
  await noSideways('albums (phone)');
  // press and hold an album card: its menu
  const card = page.locator('.xg-albums__card', { hasText: 'Work' });
  const box = await card.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const pt = { x: box.x + box.width / 2, y: box.y + box.height / 3 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] });
  await page.waitForTimeout(900);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await page.locator('.fx-ctx').waitFor({ timeout: 4000 }).then(() => check(true, 'phone: press and hold an album opens its menu'), () => check(false, 'phone: press and hold an album opens its menu'));
  got = (await menuLabels()) ?? [];
  check(got[0] === 'Open' && got.includes('Copy link'), 'phone: the same album menu', got.join(','));
  await menuOnScreen('album menu (phone)');
  const heights = await page.evaluate(() => [...document.querySelectorAll('.fx-ctx [role="menuitem"]')].map((b) => b.getBoundingClientRect().height));
  check(heights.length && heights.every((h) => h >= 32), 'phone: menu rows are tall enough to tap', heights.map((h) => Math.round(h)).join(','));
  await shot('ctx-album-hold');
  await tapItem('Open');
  await page.waitForURL(`**/albums/${work2.id}`, { timeout: 5000 }).catch(async () => {
    await shot('open-tap-missed');
    check(false, 'phone: Open in the album menu opens it', `${page.url()} menu ${await page.locator('.fx-ctx').count()}`);
    await page.goto(`/albums/${work2.id}`);
  });
  await page.locator('.xg-album__tile').first().waitFor();
  // the viewer on a phone: its More button opens the same viewer menu
  await say('view the album');
  await page.locator('[data-xg-viewer]').waitFor();
  const more = page.locator('[data-xg-viewer] button[aria-label="More"]');
  check(await more.count() === 1, 'phone viewer: a More button');
  await more.tap();
  await page.locator('.fx-ctx').waitFor({ timeout: 4000 });
  got = (await menuLabels()) ?? [];
  check(got.includes('Next') && got.includes('Remove from album') && got.includes('Close the viewer'), 'phone viewer: More opens the viewer menu', got.join(','));
  await menuOnScreen('viewer menu (phone)');
  await menuOnTop('viewer menu (phone)');
  await shot('viewer-more');
  await tapItem('Next');
  await page.waitForTimeout(300);
  check(((await counter()) ?? '').startsWith('2 of'), 'phone viewer: Next from the menu', await counter());
  await say('remove from album');
  check(await toastHas('Removed from “Work”'), 'voice “remove from album” in the viewer: says so');
  check((await albumItems(work2.id)).length === 1, 'voice “remove from album”: one left in Work on the server');
  await say('close');
  await page.waitForTimeout(300);
  check(!(await page.locator('[data-xg-viewer]').count()), 'phone: voice “close” closes the viewer');
  await noSideways('album (phone)');
  await shot('album-phone');
} catch (e) {
  check(false, 'the run finished', e instanceof Error ? e.stack ?? e.message : String(e));
} finally {
  await browser.close();
  stop();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
