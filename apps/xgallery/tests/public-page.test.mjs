/**
 * X Gallery in the real page: the public album page (`/<link name>`) as a signed-out visitor, and the owner's link
 * editor, against the gallery's own server.
 *
 *   cd apps/xgallery && npm run build
 *   node tests/public-page.test.mjs        # AXF_PLAYWRIGHT=<playwright-core folder>, XGALLERY_TEST_PYTHON=<python>
 *   XG_SHOTS=<folder>                       # keep a screenshot of every step there
 *
 * It starts the FastAPI app (server/) on its in-memory data store, serving dist/; the owner seeds through the real
 * routes in a context of its own, the visitor never signs in. Every result is read back from the server.
 *
 * Visitor (phone 390 x 844 touch, and sideways):
 *   - the public album AmberX opens at /amberx and /AmberX (capitals do not matter), shows its name and its items only
 *   - no nav, no app menu, no owner button; no link on the page leads anywhere but the album; the page never asks the
 *     server for anything but that album (no /api/albums, /api/feed, /api/media, /api/auth)
 *   - the viewer opens from a tile: photo and video centred and as large as the screen allows both ways up, no sideways
 *     overflow; Back closes it
 *   - a private album's name and a name nobody has draw exactly the same page (same text, same title, same markup)
 *   - once the owner makes the album private its link stops at once: a fresh visit, the page already open (it asks
 *     again when it comes back into view), and the photo and video files
 *   - /login and the other app words are never the public page
 * Owner (phone, touch):
 *   - a public album shows its link; Copy link copies it with one tap; Edit link turns "Summer Trip 2026" into
 *     summer-trip-2026 and saves it, and the new link opens the album for a visitor at once
 *   - a name another album has, and a word the app uses (Login, upload), are refused in plain words and nothing changes
 *   - a private album shows no link
 * And the client mirror of the server's link rules (src/lib/linkname.ts) agrees with server/linknames.py.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.AXF_PLAYWRIGHT || 'playwright-core');
const PY = process.env.XGALLERY_TEST_PYTHON || 'python3';

const PHONE = { width: 390, height: 844 };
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

/* ---------------- the client's link rules agree with the server's ---------------- */

{
  const src = readFileSync(join(appDir, 'src/lib/linkname.ts'), 'utf8');
  const clientWords = new Set([...src.slice(src.indexOf('export const RESERVED'), src.indexOf(']);')).matchAll(/'([^']+)'/g)].map((m) => m[1]));
  const py = spawnSync(PY, ['-c', 'import json; from server.linknames import RESERVED, link_name; import sys; print(json.dumps({"reserved": sorted(RESERVED), "names": [link_name(s) for s in json.loads(sys.argv[1])]}))',
    JSON.stringify(['Summer at the Lake!', '  AmberX ', 'Café Crème_2026', 'a--b__c', '日本', 'x'.repeat(80)])], { cwd: appDir, encoding: 'utf8' });
  const server = JSON.parse(py.stdout);
  const missing = server.reserved.filter((w) => !clientWords.has(w));
  const extra = [...clientWords].filter((w) => !server.reserved.includes(w));
  check(!missing.length && !extra.length, 'linkname.ts RESERVED is the same list as server/linknames.py', JSON.stringify({ missing, extra }));
  // every screen's first path word is reserved, so no album link can ever hide a screen
  const firsts = readdirSync(join(appDir, 'src/views')).filter((f) => f.endsWith('.view.tsx'))
    .map((f) => /export const path = '\/([^/']*)/.exec(readFileSync(join(appDir, 'src/views', f), 'utf8'))?.[1]).filter(Boolean);
  check(firsts.every((w) => clientWords.has(w)), 'every screen in src/views starts with a reserved word', firsts.filter((w) => !clientWords.has(w)).join(', '));
  // linkName mirrors link_name (the same cases through both)
  const ts = src.match(/export function linkName[\s\S]*?\n}\n/)[0]
    .replace(/: string \| null \| undefined/, '').replace(/\): string \{/, ') {').replace('export function', 'function');
  const linkName = new Function(`const LINK_MAX = 64; ${ts}; return linkName;`)();
  const cases = ['Summer at the Lake!', '  AmberX ', 'Café Crème_2026', 'a--b__c', '日本', 'x'.repeat(80)];
  const mine = cases.map(linkName);
  check(JSON.stringify(mine) === JSON.stringify(server.names), 'linkName gives what the server gives', `${JSON.stringify(mine)} vs ${JSON.stringify(server.names)}`);
}

/* ---------------- test media, made with ffmpeg ---------------- */

const work = mkdtempSync(join(tmpdir(), 'xg-public-page-'));
function ff(args, out) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args, join(work, out)], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
  return readFileSync(join(work, out));
}
const tall = ff(['-f', 'lavfi', '-i', 'color=c=0x306090:s=900x1600', '-frames:v', '1'], 'tall.jpg');
const wide = ff(['-f', 'lavfi', '-i', 'color=c=0x903060:s=2000x900', '-frames:v', '1'], 'wide.jpg');
const video = ff(['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25', '-t', '2', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'], 'clip.mp4');
const square = (i) => ff(['-f', 'lavfi', '-i', `color=c=0x${(0x507030 + i * 0x070301).toString(16).slice(-6)}:s=800x800`, '-frames:v', '1'], `sq${i}.jpg`);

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
const host = `127.0.0.1:${port}`;
const dist = join(appDir, 'dist');
if (!existsSync(join(dist, 'index.html'))) { console.error('Build the app first: npm run build'); process.exit(2); }
const env = { ...process.env, XGALLERY_DIST: dist, XGALLERY_SECRET: randomBytes(32).toString('base64url'), XG_TEST_PASSWORD: PASSWORD, XG_TEST_PORT: String(port), XGALLERY_PUBLIC_URL: base };
for (const name of ['AXF_DATA_URL', 'AXF_DATA_TOKEN', 'XGALLERY_SHARE_SECRET', 'XGALLERY_OWNER_PASSWORD_HASH']) delete env[name];
const server = spawn(PY, ['-c', BOOT], { cwd: appDir, env, stdio: ['ignore', 'inherit', 'inherit'] });
const stop = () => { try { server.kill(); } catch { /* gone */ } rmSync(work, { recursive: true, force: true }); };
for (let i = 0; i < 100; i += 1) {
  try { if ((await fetch(`${base}/api/auth/me`)).ok) break; } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 150));
}

const browser = await chromium.launch();
let shotN = 0;
const ok = async (res, what) => { if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`); return res.json().catch(() => ({})); };

async function context(viewport, { owner = false } = {}) {
  const ctx = await browser.newContext({ viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2, baseURL: base });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => check(false, 'no script error on the page', e.message));
  page.on('dialog', (d) => { check(false, 'no browser dialog (alert / confirm) is used', d.message()); void d.dismiss(); });
  if (owner) await ok(await page.request.post('/api/auth/login', { data: { password: PASSWORD } }), 'sign in');
  return page;
}
const shotOf = (page) => async (name) => { if (shots) await page.screenshot({ path: join(shots, `${String(++shotN).padStart(2, '0')}-${name}.png`) }); };

try {
  /* ---------------- seed, as the owner ---------------- */
  const owner = await context(PHONE, { owner: true });
  const api = owner.request;
  const albums = (await ok(await api.get('/api/albums?visibility=all&limit=100'), 'albums')).items;
  const amberx = albums.find((a) => a.title === 'AmberX');
  check(!!amberx && amberx.link === 'amberx' && !amberx.private, 'the public album AmberX is there, with link amberx', JSON.stringify(amberx));
  const upload = async (buf, name, type, albumId) => (await ok(await api.post('/api/media/upload', { multipart: { file: { name, mimeType: type, buffer: buf }, ...(albumId ? { albumId } : {}) } }), `upload ${name}`)).item;
  const ax = [await upload(tall, 'tall.jpg', 'image/jpeg', amberx.id), await upload(wide, 'wide.jpg', 'image/jpeg', amberx.id), await upload(video, 'clip.mp4', 'video/mp4', amberx.id)];
  const trip = await ok(await api.post('/api/albums', { data: { title: 'Trip', description: 'Only on its own link.' } }), 'album Trip');
  const tripPhoto = await upload(square(1), 'trip1.jpg', 'image/jpeg', trip.id);
  const tripVideo = await upload(video, 'trip.mp4', 'video/mp4', trip.id);
  const family = await ok(await api.post('/api/albums', { data: { title: 'Family' } }), 'album Family');
  await upload(square(2), 'fam.jpg', 'image/jpeg', family.id);
  await ok(await api.put(`/api/albums/${family.id}/privacy`, { data: { private: true } }), 'Family private');
  const secret = await upload(square(3), 'secret.jpg', 'image/jpeg');
  check(trip.link === 'trip' && family.link === 'family', 'new albums take their name as their link', `${trip.link}, ${family.link}`);

  /* ---------------- visitor: the AmberX album ---------------- */
  const page = await context(PHONE);
  const shot = shotOf(page);
  const asked = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/')) asked.push(u.pathname); });
  check(!(await (await page.request.get('/api/auth/me')).json()).owner, 'the visitor is signed out');

  await page.goto('/amberx');
  await page.locator('[data-xg-public][data-xg-status="ready"]').waitFor({ timeout: 15000 });
  await page.locator('.xg-pub__tile').nth(2).waitFor();
  await shot('visitor-amberx-phone');
  check(await page.getByRole('heading', { level: 1 }).textContent() === 'AmberX', 'visitor: /amberx shows the album AmberX');
  check(await page.locator('.xg-pub__tile').count() === 3, 'visitor: its three items, nothing else');
  check(await page.title() === 'AmberX · X Gallery', 'visitor: the tab title names the album', await page.title());
  const chrome = await page.evaluate(() => ({
    nav: document.querySelectorAll('.fx-nav, nav, [role="navigation"], .fx-menubar, .fx-banner, .fx-appbar').length,
    toolbars: [...document.querySelectorAll('[role="toolbar"]')].map((t) => t.getAttribute('aria-label')),
    hrefs: [...document.querySelectorAll('a[href]')].map((a) => new URL(a.href).pathname),
    buttons: [...document.querySelectorAll('button')].map((b) => b.textContent.trim()).filter(Boolean),
    text: document.body.innerText,
  }));
  check(chrome.nav === 0 && chrome.toolbars.length === 0, 'visitor: no nav, no app menu, no banner, no toolbar', JSON.stringify(chrome));
  check(chrome.hrefs.length === 3 && chrome.hrefs.every((p) => p === '/amberx'), 'visitor: every link on the page stays on the album', chrome.hrefs.join(' '));
  check(!/Trip|Family|Albums|Feed|Upload|Sign in|Settings/.test(chrome.text), 'visitor: no other album, no feed, no owner words on the page');
  check(asked.every((p) => p.startsWith('/api/link/amberx')), 'visitor: the page asks the server for that album only', [...new Set(asked)].join(' '));
  const scripts = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => new URL(r.name).pathname).filter((p) => p.endsWith('.js')));
  check(scripts.some((s) => /\/public-/.test(s)) && !scripts.some((s) => /\/App-/.test(s)), 'visitor: only the public page code is loaded, never the gallery\'s', scripts.join(' '));
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 0.5), 'visitor: no sideways scroll on the album');
  const tile = await page.locator('.xg-pub__tile').first().boundingBox();
  check(tile.width >= 44 && tile.height >= 44, 'visitor: tiles are at least 44 px to tap', `${tile.width}x${tile.height}`);

  /* the viewer */
  const fit = () => page.evaluate(() => {
    const v = document.querySelector('[data-xg-viewer]');
    const el = v?.querySelector('[data-xg-part="media"]');
    const st = v?.querySelector('[data-xg-part="stage"]');
    if (!v || !el || !st) return null;
    const r = el.getBoundingClientRect(); const s = st.getBoundingClientRect();
    const nw = el.naturalWidth || el.videoWidth || 0; const nh = el.naturalHeight || el.videoHeight || 0;
    const k = nw && nh ? Math.min(r.width / nw, r.height / nh) : 0;
    const w = nw * k; const h = nh * k;
    const widest = Math.max(document.documentElement.scrollWidth, ...[...v.querySelectorAll('[data-xg-part]')].map((p) => p.getBoundingClientRect().right));
    return {
      kind: el.getAttribute('data-kind'),
      centred: Math.abs((s.left + s.width / 2) - (r.left + r.width / 2)) < 1 && Math.abs((s.top + s.height / 2) - (r.top + r.height / 2)) < 1,
      large: Math.abs(w - s.width) < 1.5 || Math.abs(h - s.height) < 1.5, overflow: widest - innerWidth,
      w: Math.round(w), h: Math.round(h), sw: Math.round(s.width), sh: Math.round(s.height),
    };
  });
  const waitLoaded = (at) => page.waitForFunction((want) => {
    const v = document.querySelector('[data-xg-viewer]');
    const el = v?.querySelector('[data-xg-part="media"]');
    if (want && v?.querySelector('[data-xg-part="counter"]')?.textContent !== want) return false;
    return !!el && !v.querySelector('[aria-busy="true"]') && ((el.naturalWidth ?? 0) > 0 || (el.videoWidth ?? 0) > 0);
  }, at, { timeout: 15000 });
  const assertFit = (f, what) => {
    check(!!f && f.centred, `${what}: centred`, JSON.stringify(f));
    check(!!f && f.large, `${what}: as large as the screen allows`, f ? `${f.w}x${f.h} in ${f.sw}x${f.sh}` : '');
    check(!!f && f.overflow <= 0.5, `${what}: nothing wider than the screen`, f ? String(f.overflow) : '');
  };
  await page.locator('.xg-pub__tile').first().tap();
  await waitLoaded('1 of 3');
  check(new URL(page.url()).search === `?item=${ax[0].id}`, 'viewer: the address names the photo on screen');
  assertFit(await fit(), 'viewer upright, tall photo');
  await shot('visitor-viewer-upright');
  await page.setViewportSize(SIDEWAYS);
  await page.waitForTimeout(250);
  assertFit(await fit(), 'viewer sideways, tall photo');
  await page.keyboard.press('ArrowRight');
  await waitLoaded('2 of 3');
  assertFit(await fit(), 'viewer sideways, wide photo');
  await page.keyboard.press('ArrowRight');
  await waitLoaded('3 of 3');
  const vf = await fit();
  check(vf?.kind === 'video', 'viewer: the video plays in the viewer');
  assertFit(vf, 'viewer sideways, video');
  await shot('visitor-viewer-sideways-video');
  await page.setViewportSize(PHONE);
  await page.waitForTimeout(250);
  assertFit(await fit(), 'viewer upright, video');
  await page.goBack();
  await page.locator('[data-xg-viewer]').waitFor({ state: 'detached', timeout: 5000 });
  check(new URL(page.url()).pathname === '/amberx' && await page.locator('.xg-pub__tile').count() === 3, 'viewer: Back closes it and stays on the album');

  /* capitals and a cold ?item= */
  await page.goto('/AmberX');
  await page.locator('[data-xg-public][data-xg-status="ready"]').waitFor({ timeout: 15000 });
  check(await page.getByRole('heading', { level: 1 }).textContent() === 'AmberX', 'visitor: /AmberX opens the same album (capitals do not matter)');
  await page.waitForFunction(() => location.pathname === '/amberx');
  check(true, 'visitor: the address bar then shows /amberx');
  await page.goto(`/AMBERX?item=${ax[1].id}`);
  await waitLoaded('2 of 3');
  check(true, 'visitor: a link to one item opens the viewer at that item');

  /* private and unknown look exactly the same */
  const notFound = async (path) => {
    await page.goto(path);
    await page.locator('[data-xg-public][data-xg-status="missing"]').waitFor({ timeout: 15000 });
    return page.evaluate(() => ({ title: document.title, html: document.querySelector('[data-xg-public]').outerHTML, text: document.body.innerText }));
  };
  const priv = await notFound('/family');
  await shot('visitor-private-name');
  const none = await notFound('/no-such-album');
  const none2 = await notFound('/Family-Holidays');
  check(priv.html === none.html && priv.title === none.title && none.html === none2.html, 'visitor: a private album\'s name and a name nobody has draw exactly the same page');
  check(/Not found/.test(priv.text) && !/Family|private/i.test(priv.text), 'visitor: the not-found page says Not found and nothing about the album', priv.text);
  const [rp, rn] = await Promise.all([page.request.get('/api/link/family'), page.request.get('/api/link/no-such-album')]);
  check(rp.status() === 404 && rn.status() === 404 && (await rp.text()) === (await rn.text()), 'visitor: the server answers both the same (404, same body)');

  /* the app's own words never open the public page */
  await page.goto('/login');
  await page.waitForTimeout(800);
  check(await page.locator('[data-xg-public]').count() === 0, 'visitor: /login is the sign-in screen, never an album');
  await page.goto('/Albums');
  await page.waitForTimeout(800);
  check(await page.locator('[data-xg-public]').count() === 0, 'visitor: /Albums is never an album either');
  // nothing reachable from the album page: other albums and loose photos are not served through its link
  const r1 = await page.request.get(`/api/link/amberx/media/${tripPhoto.id}/file`);
  const r2 = await page.request.get(`/api/link/amberx/media/${secret.id}/file`);
  check(r1.status() === 404 && r2.status() === 404, 'visitor: another album\'s photo and a loose photo are not served through the AmberX link');

  /* ---------------- owner: the link card ---------------- */
  const oshot = shotOf(owner);
  await owner.goto(`/albums/${trip.id}`);
  const card = owner.locator('[data-xg-public-link]');
  await card.locator('[data-xg-link-url]').waitFor({ timeout: 15000 });
  check(await card.locator('[data-xg-link-url]').textContent() === `${base}/trip`, 'owner: a public album shows its link', await card.locator('[data-xg-link-url]').textContent());
  await oshot('owner-link-card');
  const copyBtn = card.getByRole('button', { name: 'Copy link', exact: true });
  const cb = await copyBtn.boundingBox();
  check(cb.height >= 44, 'owner: Copy link is at least 44 px tall on the phone', String(cb.height));
  await owner.evaluate(() => navigator.clipboard.writeText(''));
  await copyBtn.tap();
  await owner.waitForTimeout(250);
  check(await owner.evaluate(() => navigator.clipboard.readText()) === `${base}/trip`, 'owner: Copy link copies the link with one tap');

  const edit = async (name) => {
    if (!(await card.getByRole('textbox', { name: 'Link name' }).count())) await card.getByRole('button', { name: 'Edit link', exact: true }).tap();
    const field = card.getByRole('textbox', { name: 'Link name' });
    await field.fill(name);
    await owner.waitForTimeout(500);
  };
  await edit('Summer Trip 2026');
  check(/summer-trip-2026/.test(await card.locator('[data-xg-link-preview]').textContent()), 'owner: what is typed shows as the link it turns into', await card.locator('[data-xg-link-preview]').textContent());
  await oshot('owner-link-edit');
  await card.getByRole('button', { name: 'Save link', exact: true }).tap();
  await card.locator('[data-xg-link-url]').waitFor({ timeout: 5000 });
  const saved = await ok(await api.get(`/api/albums/${trip.id}/link`), 'link');
  check(saved.link === 'summer-trip-2026', 'owner: the new link is saved on the server', saved.link);
  check(await card.locator('[data-xg-link-url]').textContent() === `${base}/summer-trip-2026`, 'owner: the card shows the new link');

  await page.goto('/Summer-Trip-2026');
  await page.locator('[data-xg-public][data-xg-status="ready"]').waitFor({ timeout: 15000 });
  check(await page.getByRole('heading', { level: 1 }).textContent() === 'Trip', 'visitor: the new link opens the album at once');
  const oldLink = await page.request.get('/api/link/trip');
  check(oldLink.status() === 404, 'visitor: the old link no longer opens it');

  await edit('AmberX');
  check(/Another album already has this link/.test(await card.textContent()), 'owner: a name another album has is refused while typing');
  await card.getByRole('button', { name: 'Save link', exact: true }).tap();
  await owner.waitForTimeout(500);
  check(/Another album already has this link/.test(await card.textContent()), 'owner: saving it anyway, the server\'s refusal is said in plain words');
  await oshot('owner-link-taken');
  await edit('Login');
  check(/The app itself uses/.test(await card.textContent()), 'owner: Login is refused: the app itself uses it');
  await card.getByRole('button', { name: 'Save link', exact: true }).tap();
  await owner.waitForTimeout(500);
  check(/The app itself uses this word/.test(await card.textContent()), 'owner: saving Login anyway, the server refuses it in plain words');
  await oshot('owner-link-reserved');
  await edit('upload');
  await card.getByRole('button', { name: 'Save link', exact: true }).tap();
  await owner.waitForTimeout(500);
  check(/The app itself uses this word/.test(await card.textContent()), 'owner: upload is refused too');
  check((await ok(await api.get(`/api/albums/${trip.id}/link`), 'link')).link === 'summer-trip-2026', 'owner: after the refusals the link is still summer-trip-2026');
  await card.getByRole('button', { name: 'Cancel', exact: true }).tap();
  check(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 0.5), 'owner: no sideways scroll on the album with its link');

  await owner.goto(`/albums/${family.id}`);
  await owner.getByRole('heading', { name: 'Family' }).waitFor({ timeout: 15000 });
  await owner.waitForTimeout(400);
  check(await owner.locator('[data-xg-public-link]').count() === 0, 'owner: a private album shows no link');

  /* ---------------- going private stops the link at once ---------------- */
  await page.goto('/summer-trip-2026');
  await page.locator('.xg-pub__tile').nth(1).waitFor({ timeout: 15000 });
  const fileUrls = await page.evaluate(() => [...document.querySelectorAll('.xg-pub__img')].map((i) => i.src));
  const linkFiles = [`/api/link/summer-trip-2026/media/${tripPhoto.id}/file`, `/api/link/summer-trip-2026/media/${tripVideo.id}/file`];
  check((await page.request.get(linkFiles[0])).status() === 200 && (await page.request.get(linkFiles[1], { headers: { range: 'bytes=0-99' } })).status() === 206, 'visitor: while public, the photo and the video are served');
  await ok(await api.put(`/api/albums/${trip.id}/privacy`, { data: { private: true } }), 'Trip private');
  const after = await Promise.all([...linkFiles, ...fileUrls.map((u) => new URL(u).pathname)].map((p) => page.request.get(p).then((r) => r.status())));
  check(after.every((s) => s === 404), 'visitor: right after it goes private, its photo, video and thumbnail files answer 404', after.join(' '));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.locator('[data-xg-public][data-xg-status="missing"]').waitFor({ timeout: 5000 });
  check(await page.locator('.xg-pub__tile').count() === 0, 'visitor: the open page drops the album as soon as it looks again');
  const gonePage = await notFound('/summer-trip-2026');
  check(gonePage.html === none.html, 'visitor: the link now looks exactly like a name nobody has');
  await shot('visitor-after-private');

  // and the owner on the album link: the public page too, nothing of the gallery
  await owner.goto('/amberx');
  await owner.locator('[data-xg-public][data-xg-status="ready"]').waitFor({ timeout: 15000 });
  check(await owner.locator('nav, .fx-nav, [role="toolbar"]').count() === 0, 'owner on /amberx: the same visitor page, no gallery around it');
} catch (e) {
  check(false, 'the run finished', e?.stack || String(e));
} finally {
  await browser.close();
  stop();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
