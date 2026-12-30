#!/usr/bin/env node
/**
 * X Gallery, walked end to end in a real browser, with a screenshot of every step and a check behind each one.
 * Exits 1 when any check fails, 2 when it cannot run (no build, no Playwright, no Python).
 *
 *   cd apps/xgallery && npm ci && npm run build
 *   node e2e/shots.mjs [--out <dir>] [--only desktop,looks,tests] [--skins own|all]
 *     AXF_PLAYWRIGHT=<playwright-core folder>   XGALLERY_TEST_PYTHON=<python with server/requirements.txt>
 *
 * Three parts, each its own section of the report and its own folder of pictures under --out:
 *
 *   desktop  The new desktop (apps/devconsole's real host and page, on an in-memory stage, the same one its
 *            click-throughs use) with the X Gallery plugin (apps/devconsole/plugins/xgallery) loaded by the plugin
 *            loader: its own icon opens it in a window of its own, one window only; in every skin of the skins
 *            library, light and dark, the window wears the skin the desktop picked (the page's own skin mark and
 *            background are the desktop's), and every word in it fits inside its shape. Computer and phone width.
 *   looks    The gallery app itself (apps/xgallery: the FastAPI server on its in-memory store, serving dist/), seeded
 *            through the real routes with an album of 18 (a tall photo, a wide photo, a video), a private album and
 *            the public album AmberX. Every screen (feed, library, albums, an album, an item, favorites, upload,
 *            a share link, sign-in) in every skin the app ships (--skins own: its four; --skins all: every skin),
 *            light and dark, phone (390 x 844) and computer (1440 x 900): the skin and the side asked for are the
 *            ones in force, no sideways scroll, and every word on a button, chip, tab, label or heading fits inside
 *            its shape.
 *   tests    The gallery's own page tests, run as they are, each keeping its pictures in its folder (XG_SHOTS):
 *              tests/viewer-page.test.mjs  full-screen viewer at phone size upright and sideways, tall + wide photo
 *                                          + video in an album of 18: centred, as large as the screen allows, no
 *                                          sideways overflow; sideways the bar and thumbnails lie over the photo,
 *                                          hide by themselves and come back on a tap; turning refits at once
 *              tests/manage-page.test.mjs  upload many at once into a chosen album with progress per file and
 *                                          Try again for a failed one; select several and move / copy / remove /
 *                                          delete; create, name, rename, reorder albums, pick a cover, public/private
 *              tests/menus-voice.test.mjs  app menu, navigation menu, context menu (only what works on what was
 *                                          clicked), every screen by voice
 *              tests/public-page.test.mjs  signed-out visitor: a public link shows that album only; a private
 *                                          album's name answers exactly like a name nobody has; making it private
 *                                          stops the link and its files at once; AmberX is public
 *
 * Nothing outside the test processes is read or written: no axHub, no live gallery, no live console. Passwords are
 * made per run and never printed.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const repo = resolve(appDir, '../..');
const argv = process.argv.slice(2);
const arg = (name, dflt = '') => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : dflt; };
const OUT = resolve(arg('out', join(tmpdir(), 'xgallery-shots')));
const ONLY = new Set(arg('only', 'desktop,looks,tests').split(',').filter(Boolean));
const SKIN_SET = arg('skins', 'own');
const PY = process.env.XGALLERY_TEST_PYTHON || 'python3';
mkdirSync(OUT, { recursive: true });

const require = createRequire(import.meta.url);
let pw = null;
for (const name of [process.env.AXF_PLAYWRIGHT, 'playwright-core', 'playwright'].filter(Boolean)) { try { const m = require(name); if (m?.chromium) { pw = m; break; } } catch { /* the next one */ } }
if (!pw) { console.error('No Playwright: set AXF_PLAYWRIGHT to a playwright-core folder.'); process.exit(2); }
if (ONLY.has('looks') && !existsSync(join(appDir, 'dist', 'index.html'))) { console.error('Build the app first: cd apps/xgallery && npm run build'); process.exit(2); }

const report = []; // { part, passed, failed, note }
let failed = 0;
let passed = 0;
function check(ok, what, detail = '') {
  if (ok) { passed += 1; return; }
  failed += 1;
  console.log(`  FAIL ${what}${detail ? ` (${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400)})` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((done) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });

/** Every word in a control or heading sits inside its shape (measured on the text itself, not on scrollWidth). */
const TEXT_FIT = (root) => {
  const scope = root ? document.querySelector(root) : document.body;
  if (!scope) return [{ what: `no ${root}` }];
  const bad = [];
  const sel = 'select, input, button, a.fx-btn, .fx-btn, .fx-chip, .fx-seg__opt, [role="tab"], [role="menuitem"], label, h1, h2, h3, .fx-badge, .amberx-tile__label';
  for (const el of scope.querySelectorAll(sel)) {
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height || getComputedStyle(el).visibility === 'hidden') continue;
    // text that is cut on purpose (an ellipsis) still fits its shape; only text drawn past the edges is wrong
    const range = document.createRange();
    range.selectNodeContents(el);
    for (const r of range.getClientRects()) {
      if (!r.width) continue;
      const cs = getComputedStyle(el);
      if (cs.textOverflow === 'ellipsis' && cs.overflow !== 'visible') continue;
      if (r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 2 || r.bottom > box.bottom + 2) {
        bad.push({ text: (el.textContent || '').trim().slice(0, 40), cls: String(el.className).slice(0, 60), box: [Math.round(box.width), Math.round(box.height)], text_at: [Math.round(r.left - box.left), Math.round(r.right - box.right)] });
        break;
      }
    }
    // the whole control is seen: no box around it cuts it off, unless that box scrolls sideways on purpose
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
      if (/auto|scroll/.test(cs.overflowX) && a.scrollWidth > a.clientWidth) break;
      const ar = a.getBoundingClientRect();
      if (box.right > ar.right + 1 || box.left < ar.left - 1) { bad.push({ cut: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 40), cls: String(el.className).slice(0, 60), by: String(a.className).slice(0, 60), past: Math.round(box.right - ar.right) }); }
      break;
    }
  }
  return bad;
};

/** At phone size every control can be tapped: at least 44 x 44 CSS px (rule 25.4). Links inside running text are exempt. */
const TAP_TARGETS = (root) => {
  const small = [];
  const scope = (root && document.querySelector(root)) || document;
  for (const el of scope.querySelectorAll('button, a.fx-btn, [role="tab"], [role="menuitem"], [role="switch"], input:not([type="hidden"]), select')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight || getComputedStyle(el).visibility === 'hidden') continue;
    if (r.height < 43.5 || r.width < 43.5) small.push(`${(el.textContent || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 24)} ${Math.round(r.width)}x${Math.round(r.height)}`);
  }
  return [...new Set(small)];
};

/** Nothing is laid over the screen that the walk did not open (a backdrop, a scrim, a modal). */
const COVERED = () => [...document.querySelectorAll('.fx-backdrop, .fx-scrim, [aria-modal="true"]')].filter((n) => n.getBoundingClientRect().width > 0).map((n) => String(n.className).slice(0, 60));

/* ================================================================== desktop: the new desktop's icon and window */

async function desktop() {
  const dir = join(OUT, 'desktop');
  mkdirSync(dir, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), 'xg-desk-'));
  const p = (rel) => JSON.stringify(join(repo, rel));
  // The stage is TypeScript (the host and the shell are), so it is written out and run with tsx. It prints one JSON
  // line per check: {ok, what, detail}.
  const stage = `// @ts-nocheck
import http from 'node:http';
import { createRequire } from 'node:module';
import { createAppSettings } from ${p('framework/core/amberx-settings')};
import { createAmberxShell } from ${p('framework/core/amberx-shell')};
import { createSkinPreview } from ${p('framework/core/amberx-skins')};
import { createSettingsPages } from ${p('framework/core/settings-page')};
import { createPluginLoader } from ${p('framework/core/amberx-plugin-loader')};
import skinsLibrary from ${p('framework/libs/skins/library.json')};
import { loadHostFiles, readPluginFolders } from ${p('apps/devconsole/server/files')};
import { pluginSource } from ${p('apps/devconsole/server/plugins')};
import { HOST_DOMAIN, HOST_ENV, createHost, wallSign } from ${p('apps/devconsole/server/host')};
const OUT = ${JSON.stringify(dir)};
const TEXT_FIT = ${TEXT_FIT.toString()};
const TAP_TARGETS = ${TAP_TARGETS.toString()};
const say = (ok, what, detail = '') => console.log(JSON.stringify({ ok: !!ok, what, detail }));
const require = createRequire(import.meta.url);
const pw = require(${JSON.stringify(process.env.AXF_PLAYWRIGHT || 'playwright-core')});
const files = loadHostFiles();
const SECRET = 'xgallery-shots-stage-secret-' + ${JSON.stringify(randomBytes(12).toString('hex'))};
const env = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'xgallery-shots' };
const { createDataStore, memoryBackend, ownerStore } = await import(${p('framework/core/data-store.mjs')});
const data = createDataStore({ backend: memoryBackend(), by: 'svc:xgallery-shots' });
const store = (o) => ownerStore(data, o);
const kv = new Map();
const shellStore = (owner) => ({
  value: async (rel, fallback = null) => (kv.has(owner + '|' + rel) ? JSON.parse(JSON.stringify(kv.get(owner + '|' + rel))) : fallback),
  set: async (rel, v) => { kv.set(owner + '|' + rel, JSON.parse(JSON.stringify(v))); },
  delete: async (rel) => { kv.delete(owner + '|' + rel); },
});
const at = (d) => '2026-12-' + String(d).padStart(2, '0') + 'T10:00:00.000Z';
const rec = (id, name, kind, size, d) => ({ id, owner: 'plugins/xgallery', name, folder: '', type: kind === 'video' ? 'video/mp4' : 'image/jpeg', kind, size, checksum: '', by: 'brett', at: at(d), tags: [] });
const media = [rec('a1', 'Beach sunset over the long pier at the end of the summer holiday.jpg', 'image', 2400000, 20), rec('a2', 'Dog in snow.jpg', 'image', 900000, 26), rec('v1', 'Birthday.mp4', 'video', 48000000, 24)];
const fileSvc = { of: () => ({ list: async (o = {}) => media.filter((r) => !o.kind || r.kind === o.kind), link: async (id) => ({ url: '/api/files/tok-' + id, token: 'tok-' + id, expires: 1 }) }) };
const shell = createAmberxShell({ store, files: () => fileSvc });
const owners = [];
let skins = null;
const settings = createSettingsPages({ shell, settings: createAppSettings({ shell, desktop: true, assets: files.assets, store: shellStore }), skins: () => skins, owners: () => owners, store: shellStore, tips: { who: 'owner', policy: { get: async () => 'off' } }, widgets: { own: () => [] } });
skins = createSkinPreview({ shell, assets: files.assets, store: shellStore });
const folders = readPluginFolders(${p('apps/devconsole/plugins')}).filter((f) => f.folder === 'xgallery');
const loaded = await createPluginLoader({ shell, source: pluginSource(folders), store }).load('xgallery');
say(loaded.ok, 'the X Gallery plugin loads on the new desktop', loaded.ok ? '' : loaded);
const app = shell.apps().find((a) => a.id === 'xgallery');
say(app && app.icon, 'X Gallery has its own icon on the desktop', app);
const host = createHost({ shell, settings, skins, env: (n) => env[n], page: files.page, assets: files.assets });
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const now = Math.floor(Date.now() / 1000);
  const headers = { ...Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v])), host: HOST_DOMAIN, ...(req.headers.origin ? { origin: 'https://' + HOST_DOMAIN } : {}), 'x-auth-via': 'session', 'x-auth-user': 'brett', 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, 'brett', 'admin', '*', HOST_DOMAIN, now) };
  let r;
  try { r = await host.handle({ method: req.method ?? 'GET', url: req.url || '/', headers, body }); }
  catch (e) { console.error('host error on ' + req.url + ': ' + (e && e.stack || e)); r = { status: 500, headers: {}, body: String(e) }; }
  if (r.status >= 500) console.error('host answered ' + r.status + ' on ' + req.method + ' ' + req.url + ': ' + String(r.body).slice(0, 300));
  res.writeHead(r.status, r.headers).end(r.body);
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = 'http://127.0.0.1:' + server.address().port;
const run = (command, args = {}) => shell.run(command, args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch();
const SKINS = process.env.XG_DESK_SKINS ? process.env.XG_DESK_SKINS.split(',') : ['default', ...skinsLibrary.skins.presets];
async function visit(tag, viewport, phone, side) {
  const ctx = await browser.newContext({ viewport, isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 2 : 1, colorScheme: side });
  await ctx.addInitScript('globalThis.__name = (f) => f;');
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await run('amberx.window.close', { app: 'xgallery' });
  await page.goto(base + '/');
  await page.waitForSelector('#amberx-view .amberx-tile');
  await sleep(500);
  const tile = page.locator('#amberx-view .amberx-tile', { hasText: 'X Gallery' }).first();
  say(await tile.count(), '[' + tag + '] the X Gallery icon is on the desktop');
  const deskSkin = await page.evaluate(() => ({ skin: document.documentElement.getAttribute('data-fx-skin'), scheme: document.documentElement.getAttribute('data-fx-scheme'), bg: getComputedStyle(document.documentElement).getPropertyValue('--fx-bg').trim() }));
  await page.screenshot({ path: OUT + '/' + tag + '-1-desktop.png' });
  await tile.click();
  const win = page.locator('[data-axf-window="xgallery"]');
  await win.first().waitFor({ timeout: 8000 }).catch(() => {});
  await sleep(600);
  const w = await page.evaluate(() => {
    const all = [...document.querySelectorAll('[data-axf-window="xgallery"]')];
    const n = all[0];
    if (!n) return null;
    const r = n.getBoundingClientRect();
    return { count: all.length, label: n.getAttribute('aria-label'), inside: r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1, words: n.textContent.slice(0, 400),
      skin: document.documentElement.getAttribute('data-fx-skin'), scheme: document.documentElement.getAttribute('data-fx-scheme'), bg: getComputedStyle(n).getPropertyValue('--fx-bg').trim(), sideways: document.documentElement.scrollWidth - innerWidth };
  });
  say(w && w.count === 1, '[' + tag + '] its icon opens X Gallery in one window of its own', w);
  say(w && /X Gallery/.test(w.label || ''), '[' + tag + '] the window is named X Gallery', w && w.label);
  say(w && w.inside && w.sideways <= 0, '[' + tag + '] the window fits the screen, no sideways scroll', w);
  say(w && /Beach sunset|Dog in snow|Birthday/.test(w.words), '[' + tag + '] the window lists the photos and videos', w && w.words.slice(0, 120));
  say(deskSkin.scheme === side, '[' + tag + '] the desktop shows the ' + side + ' side', deskSkin);
  say(w && w.skin === deskSkin.skin && w.scheme === deskSkin.scheme && w.bg === deskSkin.bg, '[' + tag + '] the window wears the skin and side the desktop picked', { desk: deskSkin, win: w && { skin: w.skin, scheme: w.scheme, bg: w.bg } });
  const bad = await page.evaluate(TEXT_FIT, '[data-axf-window="xgallery"]');
  say(bad.length === 0, '[' + tag + '] every word in the window fits inside its shape', bad.slice(0, 4));
  if (phone) { const small = await page.evaluate(TAP_TARGETS, '[data-axf-window="xgallery"]'); say(small.length === 0, '[' + tag + '] every control in the window is at least 44 px to tap', small.length + ': ' + small.slice(0, 6).join(', ')); }
  await page.screenshot({ path: OUT + '/' + tag + '-2-window.png' });
  say(errors.length === 0, '[' + tag + '] the page logged no error', errors);
  await ctx.close();
}
try {
  for (const skin of SKINS) {
    const r = await run('amberx.appearance.skin', { skin });
    if (r && r.ok === false) { say(false, 'skin ' + skin + ' can be worn on the desktop', r); continue; }
    for (const side of ['light', 'dark']) {
      const sr = await run('amberx.appearance.side', { side });
      if (sr && sr.ok === false) say(false, 'the desktop can be put on the ' + side + ' side', sr);
      await visit(skin + '-' + side + '-computer', { width: 1440, height: 900 }, false, side);
      await visit(skin + '-' + side + '-phone', { width: 412, height: 915 }, true, side);
    }
  }
  await run('amberx.appearance.side', { side: 'system' });
} finally {
  await browser.close();
  server.close();
}
`;
  const file = join(work, 'desktop-stage.mts');
  writeFileSync(file, stage);
  const r = spawnSync('npx', ['-y', 'tsx', file], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env } });
  if (process.env.XG_DEBUG) console.error(r.stderr);
  rmSync(work, { recursive: true, force: true });
  let n = 0;
  const before = { passed, failed };
  for (const line of (r.stdout || '').split('\n')) {
    if (!line.startsWith('{')) continue;
    try { const c = JSON.parse(line); n += 1; check(c.ok, `desktop: ${c.what}`, c.detail); } catch { /* not ours */ }
  }
  if (r.status !== 0 || n === 0) check(false, 'desktop: the stage ran to the end', (r.stderr || '').split('\n').filter(Boolean).slice(-8).join(' | '));
  report.push({ part: 'desktop', passed: passed - before.passed, failed: failed - before.failed, note: dir });
}

/* ================================================================== looks: every screen, every skin, light and dark */

function ff(work, args, out) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args, join(work, out)], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
  return readFileSync(join(work, out));
}

async function looks() {
  const dir = join(OUT, 'looks');
  mkdirSync(dir, { recursive: true });
  const before = { passed, failed };
  const work = mkdtempSync(join(tmpdir(), 'xg-looks-'));
  const PASSWORD = randomBytes(18).toString('base64url');
  const tall = ff(work, ['-f', 'lavfi', '-i', 'testsrc=size=600x1600:rate=1', '-frames:v', '1'], 'tall.jpg');
  const wide = ff(work, ['-f', 'lavfi', '-i', 'testsrc2=size=1600x500:rate=1', '-frames:v', '1'], 'wide.jpg');
  const video = ff(work, ['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25', '-t', '2', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'], 'clip.mp4');
  const squares = Array.from({ length: 17 }, (_, i) => ff(work, ['-f', 'lavfi', '-i', `color=c=0x${(0x203040 + i * 0x0a0b07).toString(16).padStart(6, '0')}:s=800x800`, '-frames:v', '1'], `sq${i}.jpg`));

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const BOOT = `
import os
from server import main, store
from server.routes import auth
store.use_memory()
os.environ[auth.HASH_ENV] = auth.hash_password(os.environ.pop("XG_TEST_PASSWORD"))
import uvicorn
uvicorn.run(main.app, host="127.0.0.1", port=int(os.environ["XG_TEST_PORT"]), log_level="warning")
`;
  const env = { ...process.env, XGALLERY_DIST: join(appDir, 'dist'), XGALLERY_SECRET: randomBytes(32).toString('base64url'), XG_TEST_PASSWORD: PASSWORD, XG_TEST_PORT: String(port), XGALLERY_PUBLIC_URL: base };
  for (const name of ['AXF_DATA_URL', 'AXF_DATA_TOKEN', 'XGALLERY_SHARE_SECRET', 'XGALLERY_OWNER_PASSWORD_HASH']) delete env[name];
  const server = spawn(PY, ['-c', BOOT], { cwd: appDir, env, stdio: ['ignore', 'inherit', 'inherit'] });
  let up = false;
  for (let i = 0; i < 100 && !up; i += 1) { try { up = (await fetch(`${base}/api/auth/me`)).ok; } catch { /* not up yet */ } if (!up) await sleep(150); }
  const browser = await pw.chromium.launch();
  try {
    check(up, 'looks: the gallery server starts');
    if (!up) return;
    /* seed through the real routes */
    const seedCtx = await browser.newContext({ baseURL: base });
    const api = seedCtx.request;
    const ok = async (res, what) => { if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`); return res.json().catch(() => ({})); };
    await ok(await api.post('/api/auth/login', { data: { password: PASSWORD } }), 'sign in');
    const album = await ok(await api.post('/api/albums', { data: { title: 'Summer at the lake, every single day of the long, long holiday', description: 'Eighteen items.' } }), 'album');
    const upload = async (buf, name, type, albumId) => (await ok(await api.post('/api/media/upload', { multipart: { file: { name, mimeType: type, buffer: buf }, albumId } }), `upload ${name}`)).item;
    const items = [await upload(tall, 'tall.jpg', 'image/jpeg', album.id), await upload(wide, 'wide.jpg', 'image/jpeg', album.id), await upload(video, 'clip.mp4', 'video/mp4', album.id)];
    for (let i = 0; i < 15; i += 1) items.push(await upload(squares[i], `sq${i}.jpg`, 'image/jpeg', album.id));
    check(items.length === 18, 'looks: seeded an album of 18 with a tall photo, a wide photo and a video');
    const hidden = await ok(await api.post('/api/albums', { data: { title: 'Family only' } }), 'private album');
    await upload(squares[15], 'sq15.jpg', 'image/jpeg', hidden.id);
    await ok(await api.put(`/api/albums/${hidden.id}/privacy`, { data: { private: true } }), 'make private');
    const albums = await ok(await api.get('/api/albums?visibility=all&limit=100'), 'albums');
    const list = Array.isArray(albums) ? albums : (albums.albums ?? albums.items ?? []);
    const amberx = list.find((a) => a.title === 'AmberX');
    check(!!amberx && !amberx.private, 'looks: the public album AmberX is there', list.map((a) => a.title));
    await ok(await api.put(`/api/favorites/media/${items[1].id}`, { data: {} }), 'favorite');
    await ok(await api.post('/api/posts', { data: { text: 'Back from the lake', mediaIds: [items[1].id, items[0].id, items[2].id] } }), 'post');
    const share = await api.post(`/api/albums/${hidden.id}/share`, { data: {} });
    const shareJson = share.ok() ? await share.json().catch(() => ({})) : {};
    const shareToken = shareJson.token ?? (shareJson.url ?? '').split('/s/')[1] ?? '';
    const storage = await seedCtx.storageState();
    await seedCtx.close();

    const SCREENS = [
      ['feed', '/'], ['library', '/library'], ['albums', '/albums'], ['album', `/albums/${album.id}`], ['item', `/m/${items[1].id}`],
      ['favorites', '/favorites'], ['upload', '/upload'], ...(shareToken ? [['share-link', `/s/${shareToken}`]] : []), ['sign-in', '/login', 'visitor'],
    ];
    const probe = await browser.newContext({ baseURL: base, storageState: storage });
    const pp = await probe.newPage();
    await pp.goto('/albums');
    await pp.waitForFunction(() => !!globalThis.AXF);
    const all = await pp.evaluate(() => globalThis.AXF.skinList().map((e) => e.id));
    await probe.close();
    const own = all.filter((id) => id === 'xgallery' || id.startsWith('xgallery-'));
    const SKINS = SKIN_SET === 'all' ? all : own;
    check(own.length >= 1, 'looks: the app ships its own skins', own);
    const VIEWPORTS = [['phone', { width: 390, height: 844 }, true], ['computer', { width: 1440, height: 900 }, false]];

    for (const [vpName, viewport, phone] of VIEWPORTS) {
      for (const [screen, path, who] of SCREENS) {
        const ctx = await browser.newContext({ baseURL: base, viewport, isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 2 : 1, ...(who === 'visitor' ? {} : { storageState: storage }) });
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(path);
        await page.waitForFunction(() => !!globalThis.AXF, null, { timeout: 15000 }).catch(() => {});
        await page.waitForLoadState('networkidle').catch(() => {});
        for (const skin of SKINS) {
          for (const side of ['light', 'dark']) {
            const tag = `${screen}-${skin}-${side}-${vpName}`;
            const state = await page.evaluate(async ({ skin, side }) => {
              const A = globalThis.AXF;
              const used = A.useSkin(true, skin);
              await new Promise((r) => setTimeout(r, 250));
              const mode = A.setSkinMode(side);
              await new Promise((r) => setTimeout(r, 900));
              const de = document.documentElement;
              return { used, mode, inForce: A.skinInForce().id, scheme: de.getAttribute('data-fx-scheme'), bg: getComputedStyle(de).getPropertyValue('--fx-bg').trim(), sideways: de.scrollWidth - innerWidth };
            }, { skin, side });
            check(state.used && state.mode && state.inForce === skin, `looks: [${tag}] the skin asked for is in force`, state);
            check(state.scheme === side, `looks: [${tag}] the ${side} side is in force`, state);
            check(state.sideways <= 0, `looks: [${tag}] no sideways scroll`, state.sideways);
            const bad = await page.evaluate(TEXT_FIT, null);
            check(bad.length === 0, `looks: [${tag}] every word fits inside its shape`, bad.slice(0, 4));
            const over = await page.evaluate(COVERED);
            check(over.length === 0, `looks: [${tag}] nothing is laid over the screen`, over);
            if (phone) {
              const small = await page.evaluate(TAP_TARGETS, null);
              check(small.length === 0, `looks: [${tag}] every control is at least 44 px to tap`, `${small.length}: ${small.slice(0, 6).join(', ')}`);
            }
            await page.screenshot({ path: join(dir, `${tag}.png`) });
          }
        }
        check(errors.length === 0, `looks: [${screen} ${vpName}] the page logged no error`, errors);
        await ctx.close();
      }
    }
  } catch (e) {
    check(false, 'looks: the walk ran to the end', e.message);
  } finally {
    await browser.close();
    server.kill();
    rmSync(work, { recursive: true, force: true });
    report.push({ part: 'looks', passed: passed - before.passed, failed: failed - before.failed, note: dir });
  }
}

/* ================================================================== tests: the gallery's own page tests */

function pageTests() {
  for (const name of ['viewer-page', 'manage-page', 'menus-voice', 'public-page']) {
    const dir = join(OUT, name);
    mkdirSync(dir, { recursive: true });
    const r = spawnSync(process.execPath, [join(appDir, 'tests', `${name}.test.mjs`)], { cwd: appDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, XG_SHOTS: dir, XGALLERY_TEST_PYTHON: PY }, timeout: 15 * 60 * 1000 });
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    const oks = (out.match(/^\s*ok\s/gm) || []).length;
    const fails = out.split('\n').filter((l) => /\bFAIL\b/.test(l));
    for (const l of fails) console.log(`  ${name}: ${l.trim()}`);
    check(r.status === 0 && fails.length === 0, `tests: ${name} passes`, r.status === 0 ? '' : `exit ${r.status}${r.error ? ` ${r.error.message}` : ''}`);
    report.push({ part: `tests/${name}`, passed: oks, failed: fails.length + (r.status === 0 ? 0 : 1), note: dir });
  }
}

/* ================================================================== run */

if (ONLY.has('desktop')) await desktop();
if (ONLY.has('looks')) await looks();
if (ONLY.has('tests')) pageTests();

console.log('\nX Gallery e2e shots');
for (const r of report) console.log(`  ${r.failed ? 'FAIL' : 'ok  '} ${r.part.padEnd(22)} ${String(r.passed).padStart(4)} passed ${String(r.failed).padStart(3)} failed   ${r.note}`);
console.log(`  pictures in ${OUT}`);
console.log(`xgallery shots: ${passed} checks passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
