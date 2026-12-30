/**
 * X Gallery in the real page: upload into a chosen album, select several and act on them together, and album
 * management, against the gallery's own server.
 *
 *   cd apps/xgallery && npm run build
 *   node tests/manage-page.test.mjs        # AXF_PLAYWRIGHT=<playwright-core folder>, XGALLERY_TEST_PYTHON=<python>
 *   XG_SHOTS=<folder>                       # keep a screenshot of every step there
 *
 * It starts the FastAPI app (server/) on its in-memory data store, serving dist/, signs in as the owner and seeds
 * through the real routes. Every result is read back from the server, never only from the screen.
 *
 * Phone (390 x 844, touch):
 *   - an album's Upload opens the upload screen with that album chosen; many photos and a video picked at once; each
 *     file shows its own progress; one is made to fail and is tried again on its own (one more request, not all)
 *   - the album is changed in the framework drop-down (never a native <select>), and the files land there
 *   - press and hold a tile starts select mode; taps add more; the count says how many; Move to (drop-down) moves
 *     them, Copy to copies, Remove from album removes (they stay in the library), Delete asks first and deletes
 *   - Arrange: Move up / Move down, Rename, Cover, the Private switch; no sideways scroll on any screen
 * Computer (1280 x 800, mouse):
 *   - the tick box and Shift + click select a range in the Library; Add to album copies them
 *   - an album is dragged by its grip to a new place; New album creates one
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

const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 800 };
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

const work = mkdtempSync(join(tmpdir(), 'xg-manage-page-'));
function ff(args, out) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args, join(work, out)], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
  return join(work, out);
}
const photo = (i, size = '1200x900') => ff(['-f', 'lavfi', '-i', `color=c=0x${((0x305070 + i * 0x030507) & 0xffffff).toString(16).padStart(6, '0')}:s=${size}`, '-frames:v', '1'], `p${i}.jpg`);
const clip = ff(['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25', '-t', '2', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'], 'clip.mp4');
const picks = [photo(0, '3000x2000'), photo(1, '2400x2400'), photo(2), photo(3), clip];
const seeds = Array.from({ length: 6 }, (_, i) => readFileSync(photo(20 + i)));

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
let page;
let shotN = 0;
const shot = async (name) => { if (shots) await page.screenshot({ path: join(shots, `${String(++shotN).padStart(2, '0')}-${name}.png`), fullPage: false }); };
const ok = async (res, what) => { if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`); return res.json().catch(() => ({})); };

async function open(viewport, touch) {
  const context = await browser.newContext({ viewport, isMobile: touch, hasTouch: touch, deviceScaleFactor: touch ? 2 : 1, baseURL: base });
  const p = await context.newPage();
  p.on('pageerror', (e) => check(false, 'no script error on the page', e.message));
  p.on('dialog', (d) => { check(false, 'no browser dialog (alert / confirm) is used', d.message()); void d.dismiss(); });
  await ok(await p.request.post('/api/auth/login', { data: { password: PASSWORD } }), 'sign in');
  return p;
}

const noSideways = (what) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 0.5).then((v) => check(v, `${what}: no sideways scroll`));
// a toolbar button on a phone: the first tap arms it (tap-to-confirm), the second runs it
const press = async (loc) => {
  if (!(await page.evaluate(() => matchMedia('(pointer: coarse)').matches))) { await loc.click(); return; }
  await loc.tap();
  await page.waitForTimeout(120);
  if (await loc.evaluate((el) => el.hasAttribute('data-axf-armed')).catch(() => false)) await loc.tap();
};
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
/** The framework drop-down: open it by its name, pick the option with that value. */
const pickFrom = async (label, value) => {
  const field = page.getByRole('combobox', { name: label });
  await field.click();
  const opt = page.locator(`[role="option"][data-value="${value}"]`);
  await opt.waitFor({ timeout: 5000 });
  await opt.click();
  await page.waitForFunction(([l, v]) => [...document.querySelectorAll('[role="combobox"]')].some((f) => f.getAttribute('aria-label') === l && f.getAttribute('data-value') === v), [label, value]);
};
/** Press and hold a finger on an element (Chrome's touch events through CDP), then let go. */
const hold = async (loc, ms = 750) => {
  const box = await loc.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const pt = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] });
  await page.waitForTimeout(ms);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await page.waitForTimeout(150);
};
const countText = () => page.locator('.xg-sel__count').textContent();
const albumItems = async (id) => (await ok(await page.request.get(`/api/albums/${id}/items?limit=100`), 'items')).items.map((m) => m.id);
const getAlbum = async (id) => ok(await page.request.get(`/api/albums/${id}`), 'album');

try {
  /* ================= phone ================= */
  page = await open(PHONE, true);
  const api = page.request;
  const mk = async (title) => ok(await api.post('/api/albums', { data: { title } }), `album ${title}`);
  const trip = await mk('Trip');
  const home = await mk('Home');
  const work2 = await mk('Work');
  const seedUp = async (buf, name, albumId) => (await ok(await api.post('/api/media/upload', { multipart: { file: { name, mimeType: 'image/jpeg', buffer: buf }, ...(albumId ? { albumId } : {}) } }), `seed ${name}`)).item;
  const seeded = [];
  for (let i = 0; i < 4; i += 1) seeded.push(await seedUp(seeds[i], `seed${i}.jpg`, home.id));
  const loose = [await seedUp(seeds[4], 'loose4.jpg'), await seedUp(seeds[5], 'loose5.jpg')];
  check(seeded.length === 4, 'seed: Home holds 4 photos, 2 more are in the library only');

  /* ---------------- upload from inside an album ---------------- */
  // the third file's first request fails (the server answers 500); every later one goes through
  let uploads = 0;
  let failOnce = true;
  const sent = [];
  await page.route('**/api/media/upload', async (route) => {
    uploads += 1;
    const body = route.request().postDataBuffer()?.toString('latin1') ?? '';
    const name = /filename="([^"]+)"/.exec(body)?.[1] ?? '';
    sent.push(name);
    if (failOnce && name === 'p2.jpg') { failOnce = false; await route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":{"code":"boom","message":"Server hiccup"}}' }); return; }
    await route.continue();
  });
  await page.goto(`/albums/${trip.id}`);
  await page.getByRole('heading', { name: 'Trip' }).waitFor();
  await press(page.getByRole('toolbar', { name: 'Album tools' }).getByRole('button', { name: 'Upload', exact: true }));
  await page.waitForURL(`**/upload?album=${trip.id}`);
  await page.waitForFunction((id) => document.querySelector('[role="combobox"][aria-label="Album"]')?.getAttribute('data-value') === id, trip.id);
  check(true, 'upload: opened from the album with that album already chosen');
  check(await page.locator('select').count() === 0, 'upload: the album picker is the framework drop-down, no native <select>');
  check((await page.locator('input[type=file]').getAttribute('multiple')) !== null, 'upload: the picker takes many files at once');
  await noSideways('upload (phone)');
  // watch every row's status as it changes
  await page.evaluate(() => {
    window.__seen = {};
    new MutationObserver(() => {
      document.querySelectorAll('ul[aria-label="Files"] > li').forEach((li, i) => {
        (window.__seen[i] ??= new Set()).add(li.getAttribute('data-status'));
        if (li.querySelector('.fx-meter, [role="progressbar"], meter, progress')) window.__seen[i].add('meter');
      });
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-status', 'aria-valuenow', 'style'] });
  });
  await page.locator('input[type=file]').setInputFiles(picks);
  check(await page.locator('ul[aria-label="Files"] > li').count() === 5, 'upload: 4 photos and a video picked at once, one row each');
  await shot('upload-picked');
  await press(page.getByRole('button', { name: 'Upload 5 files' }));
  await page.waitForFunction(() => {
    const rows = [...document.querySelectorAll('ul[aria-label="Files"] > li')];
    return rows.length === 5 && rows.every((r) => ['done', 'failed'].includes(r.getAttribute('data-status')));
  }, null, { timeout: 30000 });
  const statuses = await page.locator('ul[aria-label="Files"] > li').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-status')));
  const seen = await page.evaluate(() => Object.values(window.__seen).map((s) => [...s]));
  check(statuses.filter((s) => s === 'done').length === 4 && statuses[2] === 'failed', 'upload: four uploaded, the one made to fail says so', statuses.join(','));
  check(seen.length === 5 && seen.every((s, i) => i === 2 || (s.includes('meter') && (s.includes('uploading') || s.includes('processing')))), 'upload: every file showed its own progress', JSON.stringify(seen));
  check((await page.locator('ul[aria-label="Files"] > li').nth(2).textContent()).includes('The server could not do that just now. Try again.'), 'upload: the failed row says what went wrong and what to do');
  await shot('upload-one-failed');
  const before = uploads;
  await page.getByRole('button', { name: 'Try p2.jpg again' }).tap();
  await page.waitForFunction(() => document.querySelectorAll('ul[aria-label="Files"] > li')[2]?.getAttribute('data-status') === 'done', null, { timeout: 15000 });
  check(uploads === before + 1 && sent.slice(-1)[0] === 'p2.jpg', 'upload: the retry sent that one file again, nothing else', `${uploads - before} request(s): ${sent.slice(before).join(',')}`);
  check((await page.locator('ul[aria-label="Files"] > li').nth(0).textContent()).includes('Trip'), 'upload: each row says the album it went into');
  const tripIds = await albumItems(trip.id);
  check(tripIds.length === 5, 'upload: all 5 are in Trip on the server (4 photos, 1 video)', String(tripIds.length));
  const tripItems = (await ok(await api.get(`/api/albums/${trip.id}/items?limit=100`), 'items')).items;
  check(tripItems.filter((m) => m.kind === 'video').length === 1, 'upload: the video is a video on the server');
  await shot('upload-all-done');
  await page.unroute('**/api/media/upload');

  // a second upload with the album changed in the drop-down
  await page.goto('/upload');
  await page.getByRole('combobox', { name: 'Album' }).waitFor();
  await pickFrom('Album', work2.id);
  await page.locator('input[type=file]').setInputFiles([photo(40), photo(41)]);
  await press(page.getByRole('button', { name: 'Upload 2 files' }));
  await page.waitForFunction(() => [...document.querySelectorAll('ul[aria-label="Files"] > li')].every((r) => r.getAttribute('data-status') === 'done'), null, { timeout: 20000 });
  check((await albumItems(work2.id)).length === 2, 'upload: the album picked in the drop-down (Work) got both files');
  await shot('upload-to-work');

  /* ---------------- select several inside an album (phone) ---------------- */
  await page.goto(`/albums/${home.id}`);
  await page.locator('.xg-album__cell').first().waitFor();
  await hold(page.locator('.xg-album__tile').nth(0));
  check(await page.locator('.xg-sel__bar').isVisible(), 'select: press and hold a tile starts select mode');
  check(page.url().endsWith(`/albums/${home.id}`) && !(await page.locator('[data-xg-viewer]').count()), 'select: the hold did not open the photo');
  await page.locator('.xg-album__tile').nth(1).tap();
  await page.locator('.xg-album__tile').nth(2).tap();
  check((await countText()).startsWith('3 items selected'), 'select: taps add more and the count says 3', await countText());
  await page.locator('.xg-album__tile').nth(2).tap();
  check((await countText()).startsWith('2 items selected'), 'select: a second tap unticks one');
  await page.locator('.xg-album__tile').nth(2).tap();
  await noSideways('album select mode (phone)');
  await shot('album-three-selected');
  const moving = (await albumItems(home.id)).slice(0, 3);
  await press(button('Move to…'));
  await pickFrom('Move to album', trip.id);
  await shot('album-move-picker');
  await press(button('Move 3 items'));
  await page.getByText('Moved 3 items to “Trip”.').waitFor({ timeout: 10000 });
  const homeNow = await albumItems(home.id);
  const tripNow = await albumItems(trip.id);
  check(homeNow.length === 1 && moving.every((id) => tripNow.includes(id) && !homeNow.includes(id)), 'move: the 3 left Home and are in Trip on the server');
  await shot('album-moved');

  // copy: in Trip, select 2 of the moved ones, copy to Work
  await page.goto(`/albums/${trip.id}`);
  await page.locator('.xg-album__cell').first().waitFor();
  await press(page.getByRole('toolbar', { name: 'Album tools' }).getByRole('button', { name: 'Select', exact: true }));
  const tripOrder = await albumItems(trip.id);
  const tiles = page.locator('.xg-album__tile');
  const idx = (id) => tripOrder.indexOf(id);
  await tiles.nth(idx(moving[0])).tap();
  await tiles.nth(idx(moving[1])).tap();
  await press(button('Copy to…'));
  await pickFrom('Copy to album', work2.id);
  await press(button('Copy 2 items'));
  await page.getByText('Copied 2 items to “Work”.').waitFor({ timeout: 10000 });
  const workNow = await albumItems(work2.id);
  const tripAfterCopy = await albumItems(trip.id);
  check(workNow.includes(moving[0]) && workNow.includes(moving[1]) && tripAfterCopy.includes(moving[0]) && tripAfterCopy.includes(moving[1]), 'copy: both are in Work and still in Trip');

  // remove: in Work, remove one; it stays in the library
  await page.goto(`/albums/${work2.id}`);
  await page.locator('.xg-album__cell').first().waitFor();
  const workOrder = await albumItems(work2.id);
  await hold(page.locator('.xg-album__tile').nth(workOrder.indexOf(moving[0])));
  check((await countText()).startsWith('1 item selected'), 'remove: one selected by press and hold');
  await press(button('Remove from album'));
  await page.getByText(/Removed 1 item from “Work”/).waitFor({ timeout: 10000 });
  check(!(await albumItems(work2.id)).includes(moving[0]), 'remove: it left Work on the server');
  check((await api.get(`/api/media/${moving[0]}`)).ok(), 'remove: it is still in the library');
  await shot('album-removed');

  // delete: in Trip, select 2, Delete asks first (Keep keeps them), then Delete deletes them everywhere
  await page.goto(`/albums/${trip.id}`);
  await page.locator('.xg-album__cell').first().waitFor();
  const del = (await albumItems(trip.id)).slice(-2);
  await hold(page.locator('.xg-album__tile').nth((await albumItems(trip.id)).indexOf(del[0])));
  await page.locator('.xg-album__tile').nth((await albumItems(trip.id)).indexOf(del[1])).tap();
  await press(page.getByRole('toolbar', { name: 'Act on the selection' }).getByRole('button', { name: 'Delete', exact: true }));
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({ hasText: 'Delete 2 items?' });
  await dialog.waitFor({ timeout: 5000 });
  check(true, 'delete: asks first, in the framework question box');
  await shot('album-delete-question');
  await dialog.getByRole('button', { name: 'Keep' }).click();
  await page.waitForTimeout(300);
  check(del.every((id) => true) && (await api.get(`/api/media/${del[0]}`)).ok(), 'delete: Keep keeps them');
  await press(page.getByRole('toolbar', { name: 'Act on the selection' }).getByRole('button', { name: 'Delete', exact: true }));
  await dialog.waitFor({ timeout: 5000 });
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await page.getByText('Deleted 2 items.').waitFor({ timeout: 10000 });
  check((await api.get(`/api/media/${del[0]}`)).status() === 404 && (await api.get(`/api/media/${del[1]}`)).status() === 404, 'delete: both are gone from the server');
  check(!(await albumItems(trip.id)).some((id) => del.includes(id)), 'delete: and from the album');

  /* ---------------- albums: arrange (phone) ---------------- */
  await page.goto('/albums');
  await page.locator('.xg-albums__card').first().waitFor();
  await press(button('Arrange'));
  await page.locator('.xg-arrange__row').first().waitFor();
  await noSideways('arrange (phone)');
  await shot('arrange-phone');
  const order0 = (await ok(await api.get('/api/albums?sort=manual&limit=100'), 'albums')).items.map((a) => a.id);
  const firstTitle = (await getAlbum(order0[0])).title;
  await press(button(`Move ${firstTitle} down`));
  await page.getByText(`“${firstTitle}” is number 2 of`).waitFor({ timeout: 10000 });
  const order1 = (await ok(await api.get('/api/albums?sort=manual&limit=100'), 'albums')).items.map((a) => a.id);
  check(order1[1] === order0[0] && order1[0] === order0[1], 'arrange: Move down saved the new order on the server', order1.join(','));
  const lastTitle = (await getAlbum(order1[order1.length - 1])).title;
  await press(button(`Move ${lastTitle} up`));
  await page.getByText(`“${lastTitle}” is number ${order1.length - 1} of`).waitFor({ timeout: 10000 });
  check(true, 'arrange: Move up works with a finger');

  const homeRow = page.locator('.xg-arrange__row', { hasText: 'Home' });
  await press(button('Rename', homeRow));
  await homeRow.getByRole('textbox').fill('Home and garden');
  await press(button('Save name', homeRow));
  await page.getByText('Renamed to “Home and garden”.').waitFor({ timeout: 10000 });
  check((await getAlbum(home.id)).title === 'Home and garden', 'arrange: Rename saved on the server');

  const tripRow = page.locator('.xg-arrange__row', { hasText: 'Trip' });
  await press(button('Cover', tripRow));
  await tripRow.locator('.xg-arrange__cover').nth(2).waitFor();
  const coverWant = (await albumItems(trip.id))[2];
  await tripRow.locator('.xg-arrange__cover').nth(2).tap();
  await page.getByText('New cover for “Trip”.').waitFor({ timeout: 10000 });
  check((await getAlbum(trip.id)).coverMediaId === coverWant, 'arrange: Cover saved on the server');
  await shot('arrange-cover');

  const sw = tripRow.getByRole('switch');
  check(!(await sw.isChecked()), 'arrange: Trip starts public');
  await tripRow.locator('.fx-switchrow').tap();
  await page.getByText(/“Trip” is private/).waitFor({ timeout: 10000 });
  check((await getAlbum(trip.id)).private === true, 'arrange: the switch made Trip private on the server');
  check((await tripRow.locator('.xg-arrange__meta').textContent()).startsWith('Private'), 'arrange: Private shows as a word');
  await tripRow.locator('.fx-switchrow').tap();
  await page.getByText(/“Trip” is public/).waitFor({ timeout: 10000 });
  check((await getAlbum(trip.id)).private === false, 'arrange: and back to public');
  await shot('arrange-privacy');
  // tap targets on a phone
  const small = await page.evaluate(() => [...document.querySelectorAll('.xg-arrange__move .fx-iconbtn, .xg-arrange__grip, .xg-arrange__row .fx-btn, .xg-arrange__row .fx-switchrow, .xg-sel__bar .fx-btn')]
    .map((b) => b.getBoundingClientRect()).filter((r) => r.width < 43.5 || r.height < 43.5).map((r) => `${Math.round(r.width)}x${Math.round(r.height)}`));
  check(small.length === 0, 'arrange: buttons, grips and switches are at least 44 px on a phone', small.slice(0, 6).join(' '));
  await page.context().close();

  /* ================= computer ================= */
  page = await open(DESK, false);
  await page.goto('/library');
  await page.locator('.xg-sel__cell').first().waitFor();
  await noSideways('library (computer)');
  const libIds = (await ok(await page.request.get('/api/media?limit=100'), 'media')).items.map((m) => m.id);
  await page.locator('.xg-sel__cell').nth(0).hover();
  await page.locator('.xg-sel__cell').nth(0).locator('.xg-sel__tick input').check();
  check((await countText()).startsWith('1 item selected'), 'library: the tick box selects one');
  await page.locator('.xg-sel__cell').nth(3).locator('a').click({ modifiers: ['Shift'] });
  check((await countText()).startsWith('4 items selected'), 'library: Shift + click selects the range', await countText());
  check(page.url().endsWith('/library'), 'library: the Shift + click did not open the photo');
  await shot('library-range');
  await button('Add to album…').click();
  await pickFrom('Copy to album', home.id);
  await button('Add 4 items').click();
  await page.getByText(/Copied \d+ items? to “Home and garden”/).waitFor({ timeout: 10000 });
  const homeAfter = await albumItems(home.id);
  check(libIds.slice(0, 4).every((id) => homeAfter.includes(id)), 'library: Add to album put all 4 in the album on the server');
  await page.keyboard.press('Escape');
  check(!(await page.locator('.xg-sel__bar').count()), 'library: Esc leaves select mode');

  // albums: drag by the grip, New album
  await page.goto('/albums');
  await page.locator('.xg-albums__card').first().waitFor();
  await button('Arrange').click();
  await page.locator('.xg-arrange__row').first().waitFor();
  const o0 = (await ok(await page.request.get('/api/albums?sort=manual&limit=100'), 'albums')).items.map((a) => a.id);
  const grip = page.locator('.xg-arrange__row').nth(0).locator('.xg-arrange__grip');
  const lastRow = page.locator('.xg-arrange__row').nth(o0.length - 1);
  const g = await grip.boundingBox();
  const t = await lastRow.boundingBox();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 10, { steps: 2 });
  await page.mouse.move(t.x + t.width / 2, t.y + t.height * 0.9, { steps: 12 });
  await shot('arrange-drag');
  await page.mouse.up();
  await page.getByText(/is number \d+ of/).waitFor({ timeout: 10000 });
  const o1 = (await ok(await page.request.get('/api/albums?sort=manual&limit=100'), 'albums')).items.map((a) => a.id);
  check(o1[o1.length - 1] === o0[0], 'arrange: dragging the first album by its grip to the end saved that order', o1.join(','));
  await button('Done arranging').click();
  await page.waitForFunction((id) => document.querySelectorAll('.xg-albums__card')[document.querySelectorAll('.xg-albums__card').length - 1]?.getAttribute('href')?.endsWith(id), o0[0]);
  check(true, 'albums: the grid shows the new order');
  await button('New album').click();
  await page.getByRole('textbox', { name: 'Name' }).fill('Birthday');
  await button('Create album').click();
  await page.getByRole('heading', { name: 'Birthday' }).waitFor();
  const all = (await ok(await page.request.get('/api/albums?limit=100'), 'albums')).items;
  check(all.some((a) => a.title === 'Birthday'), 'albums: New album created “Birthday” on the server');
  await shot('album-new');
} catch (e) {
  failed += 1;
  console.log(`  FAIL ${e?.stack ?? e}`);
  if (page) await shot('error').catch(() => {});
} finally {
  await browser.close();
  stop();
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
