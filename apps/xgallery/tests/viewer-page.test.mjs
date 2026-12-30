/**
 * X Gallery in the real page, at phone size: the full-screen viewer opened from an album, the feed and an item's page,
 * with real data from the gallery's own server, plus favorites, share links and private albums.
 *
 *   cd apps/xgallery && npm run build
 *   node tests/viewer-page.test.mjs        # AXF_PLAYWRIGHT=<playwright-core folder>, XGALLERY_TEST_PYTHON=<python>
 *   XG_SHOTS=<folder>                       # keep a screenshot of every step there
 *
 * It starts the FastAPI app (server/) on its in-memory data store, serving dist/, signs in as the owner through the
 * sign-in route, and uploads through the real upload route: an album of 18 (a tall photo, a wide photo, a video and
 * 15 more photos), a private album, and a post. Nothing outside the test process is read or written.
 *
 * Checked at 390 x 844 (upright) and 844 x 390 (sideways), touch:
 *   - a tap on a tile opens the viewer at that item; the photo or video is centred and as large as the stage allows
 *     (it touches two opposite edges), with nothing wider than the screen whatever the bar and thumbnails hold
 *   - sideways the stage is the whole screen, the bar and thumbnails lie over it, hide by themselves and come back
 *     on a tap; turning the phone refits the photo at once
 *   - the video plays in the viewer
 *   - Favorite in the viewer is saved on the server, shows on the Favorites screen, and is unmarked there
 *   - Copy link copies the item's page; in a private album it copies the album's private link (/s/…)
 *   - the phone's Back closes the viewer and stays on the album; Details goes to the item's page
 *   - the item page's Full screen and the feed's tiles open the same viewer
 *   - albums show Private as a word; Add to favorites on an album lists it under Favorites
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.AXF_PLAYWRIGHT || 'playwright-core');

const UPRIGHT = { width: 390, height: 844 };
const SIDEWAYS = { width: 844, height: 390 };
const PASSWORD = randomBytes(18).toString('base64url');
const shots = process.env.XG_SHOTS ? resolve(process.env.XG_SHOTS) : '';
if (shots) mkdirSync(shots, { recursive: true });

let failed = 0;
let passed = 0;
function check(ok, what, detail = '') {
  if (ok) { passed += 1; console.log(`  ok   ${what}`); }
  else { failed += 1; console.log(`  FAIL ${what}${detail ? ` (${detail})` : ''}`); }
}

/* ---------------- test media, made with ffmpeg ---------------- */

const work = mkdtempSync(join(tmpdir(), 'xg-viewer-page-'));
function ff(args, out) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args, join(work, out)], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
  return readFileSync(join(work, out));
}
const tall = ff(['-f', 'lavfi', '-i', 'testsrc=size=600x1600:rate=1', '-frames:v', '1'], 'tall.jpg');
const wide = ff(['-f', 'lavfi', '-i', 'testsrc2=size=1600x500:rate=1', '-frames:v', '1'], 'wide.jpg');
const video = ff(['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25', '-t', '2', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'], 'clip.mp4');
const squares = Array.from({ length: 16 }, (_, i) => ff(['-f', 'lavfi', '-i', `color=c=0x${(0x203040 + i * 0x0a0b07).toString(16).padStart(6, '0')}:s=800x800`, '-frames:v', '1'], `sq${i}.jpg`));

/* ---------------- the server ---------------- */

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
const context = await browser.newContext({ viewport: UPRIGHT, isMobile: true, hasTouch: true, deviceScaleFactor: 2, baseURL: base });
await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
const page = await context.newPage();
page.on('pageerror', (e) => check(false, 'no script error on the page', e.message));
const api = page.request;
const ok = async (res, what) => { if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`); return res.json().catch(() => ({})); };
let shotN = 0;
const shot = async (name) => { if (shots) await page.screenshot({ path: join(shots, `${String(++shotN).padStart(2, '0')}-${name}.png`) }); };

try {
  /* ---------------- seed through the real routes ---------------- */
  await ok(await api.post('/api/auth/login', { data: { password: PASSWORD } }), 'sign in');
  const album = await ok(await api.post('/api/albums', { data: { title: 'Summer at the lake, every single day of the long, long holiday', description: 'Eighteen items.' } }), 'album');
  const upload = async (buf, name, type, albumId) => (await ok(await api.post('/api/media/upload', { multipart: { file: { name, mimeType: type, buffer: buf }, albumId } }), `upload ${name}`)).item;
  const items = [];
  items.push(await upload(tall, 'tall.jpg', 'image/jpeg', album.id));
  items.push(await upload(wide, 'wide.jpg', 'image/jpeg', album.id));
  items.push(await upload(video, 'clip.mp4', 'video/mp4', album.id));
  for (let i = 0; i < 15; i += 1) items.push(await upload(squares[i], `sq${i}.jpg`, 'image/jpeg', album.id));
  check(items.length === 18 && items[2].kind === 'video', 'seed: an album of 18 with a tall photo, a wide photo and a video');
  const hidden = await ok(await api.post('/api/albums', { data: { title: 'Family only' } }), 'private album');
  await upload(squares[15], 'sq15.jpg', 'image/jpeg', hidden.id);
  await ok(await api.put(`/api/albums/${hidden.id}/privacy`, { data: { private: true } }), 'make private');
  await ok(await api.post('/api/posts', { data: { text: 'Back from the lake', mediaIds: [items[1].id, items[0].id, items[2].id] } }), 'post');

  /* ---------------- helpers in the page ---------------- */
  // a toolbar button on a phone: the first tap arms it (tap-to-confirm), the second runs it
  const confirmTap = async (loc) => {
    await loc.tap();
    await page.waitForTimeout(120);
    if (await loc.evaluate((el) => el.hasAttribute('data-axf-armed')).catch(() => false)) await loc.tap();
  };
  const vbtn = (name) => page.locator('[data-xg-viewer]').getByRole('button', { name, exact: true });
  const fit = () => page.evaluate(() => {
    const v = document.querySelector('[data-xg-viewer]');
    const el = v?.querySelector('[data-xg-part="media"]');
    const st = v?.querySelector('[data-xg-part="stage"]');
    if (!v || !el || !st) return null;
    const r = el.getBoundingClientRect();
    const s = st.getBoundingClientRect();
    const nw = el.naturalWidth || el.videoWidth || 0;
    const nh = el.naturalHeight || el.videoHeight || 0;
    const k = nw && nh ? Math.min(r.width / nw, r.height / nh) : 0;
    const w = nw * k; const h = nh * k;
    const widest = Math.max(document.documentElement.scrollWidth, ...[...v.querySelectorAll('[data-xg-part]')].map((p) => p.getBoundingClientRect().right));
    const bar = v.querySelector('[data-xg-part="bar"]');
    return {
      layout: v.getAttribute('data-xg-layout'), chrome: v.getAttribute('data-xg-chrome'), kind: el.getAttribute('data-kind'),
      nw, nh, w, h, stage: { w: s.width, h: s.height, x: s.left, y: s.top },
      centreDx: Math.abs((s.left + s.width / 2) - (r.left + r.width / 2)), centreDy: Math.abs((s.top + s.height / 2) - (r.top + r.height / 2)),
      touchesW: Math.abs(w - s.width) < 1.5, touchesH: Math.abs(h - s.height) < 1.5,
      fills: Math.abs(r.width - s.width) < 1 && Math.abs(r.height - s.height) < 1,
      overflow: widest - innerWidth, vw: innerWidth, vh: innerHeight,
      barOverflow: bar ? bar.scrollWidth - bar.clientWidth : 0,
      counter: v.querySelector('[data-xg-part="counter"]')?.textContent ?? '',
    };
  });
  // the item on screen has loaded (and, when `at` is given, it is that one: "3 of 18")
  const waitLoaded = (at) => page.waitForFunction((want) => {
    const v = document.querySelector('[data-xg-viewer]');
    const el = v?.querySelector('[data-xg-part="media"]');
    if (want && v?.querySelector('[data-xg-part="counter"]')?.textContent !== want) return false;
    return !!el && v.getAttribute('aria-busy') !== 'true' && !v.querySelector('[aria-busy="true"]') && ((el.naturalWidth ?? 0) > 0 || (el.videoWidth ?? 0) > 0);
  }, at, { timeout: 15000 });
  const assertFit = (f, what) => {
    check(!!f, `${what}: the viewer is open`);
    if (!f) return;
    check(f.fills && f.centreDx < 1 && f.centreDy < 1, `${what}: centred on the stage`, JSON.stringify({ dx: f.centreDx, dy: f.centreDy }));
    check(f.touchesW || f.touchesH, `${what}: as large as the stage allows`, `${Math.round(f.w)}x${Math.round(f.h)} in ${Math.round(f.stage.w)}x${Math.round(f.stage.h)}`);
    check(f.overflow <= 0.5 && f.barOverflow <= 0, `${what}: nothing wider than the screen`, `overflow ${f.overflow}, bar ${f.barOverflow}`);
  };

  /* ---------------- albums: private as a word ---------------- */
  await page.goto('/albums');
  await page.getByRole('heading', { name: 'Albums' }).waitFor();
  await page.locator('.xg-albums__card').first().waitFor();
  const privateCard = page.locator('.xg-albums__card', { hasText: 'Family only' });
  check((await privateCard.locator('.xg-albums__lock').textContent())?.includes('Private'), 'albums: a private album says Private');
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'albums: no sideways scroll at phone size');
  await shot('albums-upright');

  /* ---------------- album → viewer, upright ---------------- */
  await page.locator('.xg-albums__card', { hasText: 'Summer at the lake' }).tap();
  await page.locator('.xg-album__tile').nth(17).waitFor();
  check(await page.locator('.xg-album__tile').count() === 18, 'album: 18 tiles');
  await page.locator('.xg-album__tile').nth(0).tap();
  await waitLoaded();
  let f = await fit();
  check(f?.layout === 'stacked' && f.counter === '1 of 18', 'album: a tap opens the viewer at that item, upright layout', JSON.stringify(f && { l: f.layout, c: f.counter }));
  check(page.url().endsWith(`/albums/${album.id}`), 'viewer: the address stays the album');
  assertFit(f, 'upright, tall photo');
  check(f?.touchesH, 'upright, tall photo: touches top and bottom of the stage');
  await shot('viewer-upright-tall');

  await vbtn('Next').tap();
  await waitLoaded('2 of 18');
  f = await fit();
  assertFit(f, 'upright, wide photo');
  check(f?.touchesW && f.w >= UPRIGHT.width - 2, 'upright, wide photo: the full width of the screen', JSON.stringify(f));
  await shot('viewer-upright-wide');

  await vbtn('Next').tap();
  await waitLoaded('3 of 18');
  f = await fit();
  check(f?.kind === 'video', 'upright: the third item is the video');
  assertFit(f, 'upright, video');
  const played = await page.evaluate(async () => {
    const v = document.querySelector('[data-xg-viewer] video');
    v.muted = true;
    try { await v.play(); } catch (e) { return String(e); }
    await new Promise((r) => setTimeout(r, 700));
    return v.currentTime > 0 ? 'playing' : `stuck at ${v.currentTime}`;
  });
  check(played === 'playing', 'upright: the video plays in the viewer', played);
  await shot('viewer-upright-video');

  /* ---------------- turned sideways ---------------- */
  await page.evaluate(() => document.querySelector('[data-xg-viewer] video')?.pause());
  await vbtn('Previous').tap();
  await vbtn('Previous').tap();
  await waitLoaded('1 of 18');
  const turned = Date.now();
  await page.setViewportSize(SIDEWAYS);
  await page.waitForFunction((w) => {
    const st = document.querySelector('[data-xg-viewer] [data-xg-part="stage"]')?.getBoundingClientRect();
    return !!st && st.width === w.width && st.height === w.height;
  }, SIDEWAYS, { timeout: 1000, polling: 'raf' }).catch(() => {});
  const refitMs = Date.now() - turned;
  f = await fit();
  check(f?.layout === 'overlay' && f.stage.w === SIDEWAYS.width && f.stage.h === SIDEWAYS.height && refitMs < 1000, `sideways: refits at once (${refitMs} ms after the turn, resize included), the stage is the whole screen`, JSON.stringify(f && f.stage));
  assertFit(f, 'sideways, tall photo');
  check(f?.touchesH, 'sideways, tall photo: top to bottom of the screen');
  await shot('viewer-sideways-tall-chrome');
  await page.waitForFunction(() => document.querySelector('[data-xg-viewer]')?.getAttribute('data-xg-chrome') === 'hidden', null, { timeout: 6000 }).catch(() => {});
  f = await fit();
  check(f?.chrome === 'hidden', 'sideways: the bar and thumbnails hide by themselves');
  await shot('viewer-sideways-tall-clear');
  await page.touchscreen.tap(SIDEWAYS.width / 2, SIDEWAYS.height / 2);
  f = await fit();
  check(f?.chrome === 'shown', 'sideways: a tap brings them back');
  await vbtn('Next').tap();
  await waitLoaded('2 of 18');
  f = await fit();
  assertFit(f, 'sideways, wide photo');
  await vbtn('Next').tap();
  await waitLoaded('3 of 18');
  f = await fit();
  assertFit(f, 'sideways, video');
  await shot('viewer-sideways-video');
  await page.setViewportSize(UPRIGHT);
  await page.waitForFunction(() => document.querySelector('[data-xg-viewer]')?.getAttribute('data-xg-layout') === 'stacked', null, { timeout: 3000 }).catch(() => {});
  f = await fit();
  check(f?.layout === 'stacked', 'upright again: back to the stacked layout', JSON.stringify(f && { l: f.layout, vw: f.vw, vh: f.vh }));
  assertFit(f, 'upright again, video');

  /* ---------------- favorite, copy link, back, details ---------------- */
  await vbtn('Previous').tap();
  await waitLoaded('2 of 18');
  await vbtn('Add to favorites').tap();
  await vbtn('Remove from favorites').waitFor();
  const favs = await ok(await api.get('/api/favorites?kind=media'), 'favorites');
  check(favs.items?.some((x) => x.id === items[1].id), 'viewer: Favorite is saved on the server');
  await page.locator('.fx-toast', { hasText: 'Added to favorites' }).waitFor({ timeout: 4000 }).then(() => check(true, 'viewer: Favorite says it was added'), () => check(false, 'viewer: Favorite says it was added'));
  await vbtn('Copy link').tap();
  await page.locator('.fx-toast', { hasText: 'Link copied' }).waitFor({ timeout: 4000 }).catch(() => {});
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  check(copied === `${base}/m/${items[1].id}`, 'viewer: Copy link copies the item page', copied);
  await shot('viewer-favorite-copied');
  await page.goBack();
  await page.waitForFunction(() => !document.querySelector('[data-xg-viewer]'));
  check(page.url().endsWith(`/albums/${album.id}`) && await page.locator('.xg-album__tile').count() === 18, "phone Back: closes the viewer and stays on the album");
  await page.locator('.xg-album__tile').nth(5).tap();
  await waitLoaded('6 of 18');
  check((await fit())?.counter === '6 of 18', 'album: the sixth tile opens at 6 of 18');
  await vbtn('Details and comments').tap();
  await page.waitForURL(`**/m/${items[5].id}`);
  check(true, 'viewer: Details goes to the item page');

  /* ---------------- item page: Full screen ---------------- */
  await confirmTap(page.getByRole('button', { name: 'Full screen' }));
  await waitLoaded();
  f = await fit();
  assertFit(f, 'item page Full screen');
  check(f?.counter === '1 of 1', 'item page: Full screen shows that one item');
  await vbtn('Close').tap();
  await page.waitForFunction(() => !document.querySelector('[data-xg-viewer]'));
  check(page.url().endsWith(`/m/${items[5].id}`), 'item page: Close stays on the page');
  await page.goBack();
  await page.waitForURL(`**/albums/${album.id}`);
  check(true, 'item page: Back returns to the album (the viewer left no extra history)');

  /* ---------------- album favorite + favorites screen ---------------- */
  await confirmTap(page.getByRole('button', { name: 'Add to favorites' }));
  await page.getByText('Album added to favorites.').waitFor();
  check(true, 'album: Add to favorites');
  await page.goto('/favorites');
  await page.getByRole('heading', { name: 'Favorites' }).waitFor();
  await page.locator('.xg-favs__tile').first().waitFor();
  check(await page.locator('.xg-favs__tile').count() === 1, 'favorites: the favorite photo is listed');
  check(await page.locator('.xg-favs__album').count() === 1, 'favorites: the favorite album is listed');
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'favorites: no sideways scroll at phone size');
  await shot('favorites');
  await page.locator('.xg-favs__tile').first().tap();
  await waitLoaded();
  assertFit(await fit(), 'favorites viewer');
  await vbtn('Remove from favorites').tap();
  await vbtn('Add to favorites').waitFor();
  await vbtn('Close').tap();
  await page.waitForFunction(() => !document.querySelector('.xg-favs__tile'));
  check(true, 'favorites: unmarked in the viewer, it leaves the list when the viewer closes');
  await page.getByRole('button', { name: 'Remove from favorites' }).tap();
  await page.getByText('No favorites yet.').waitFor();
  check(true, 'favorites: Remove from favorites on the album, then the empty state');

  /* ---------------- private album: Copy link gives the private link ---------------- */
  await page.goto(`/albums/${hidden.id}`);
  await page.locator('.xg-album__tile').first().waitFor();
  check((await page.locator('.xg-album__sub').textContent())?.includes('Private'), 'private album: says Private');
  await page.locator('.xg-album__tile').first().tap();
  await waitLoaded();
  await vbtn('Copy link').tap();
  await page.locator('.fx-toast', { hasText: 'Private link copied' }).waitFor({ timeout: 4000 }).catch(() => {});
  const privateLink = await page.evaluate(() => navigator.clipboard.readText());
  check(/\/s\/[^/]+$/.test(privateLink), 'private album viewer: Copy link copies the album\'s private link', privateLink);
  await vbtn('Close').tap();
  await confirmTap(page.getByRole('button', { name: 'Privacy and links' }));
  await page.getByRole('dialog').waitFor();
  await shot('privacy-and-links');
  check(await page.getByRole('dialog').getByText(/\/s\//).count() > 0 || (await page.getByRole('dialog').textContent()).includes('/s/'), 'Privacy and links: shows the private link to copy or remove');
  await page.keyboard.press('Escape');

  /* ---------------- feed → viewer ---------------- */
  await page.goto('/');
  await page.locator('.xg-post__tile').first().waitFor();
  await page.locator('.xg-post__tile').nth(1).tap();
  await waitLoaded();
  f = await fit();
  check(f?.counter === '2 of 3', 'feed: a tile opens the viewer over the post at that item', f?.counter);
  assertFit(f, 'feed viewer');
  await shot('feed-viewer');
  await page.goBack();
  await page.waitForFunction(() => !document.querySelector('[data-xg-viewer]'));
  check(new URL(page.url()).pathname === '/', 'feed: Back closes the viewer and stays on the feed');
} catch (e) {
  check(false, 'the run finished', e?.stack || String(e));
  await shot('failure').catch(() => {});
} finally {
  await browser.close();
  stop();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
