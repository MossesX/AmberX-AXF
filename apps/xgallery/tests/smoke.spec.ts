/**
 * X Gallery browser smoke: the built web app on its own server, driven as a visitor would.
 *
 *   feed                 posts newest first, a private album's post left out, a like and a comment through the UI
 *   album filter tabs    All / Photos / Videos (the framework TabGroup) narrow the grid
 *   shared link          a private album's link opens the app, asks for the password, refuses a wrong one, opens
 *   light and dark       the theme switch flips every painted colour; nothing hard-coded, nothing stale on the way back
 *   phone viewport       390 x 844: narrow layout, no sideways scroll, nav and controls in reach
 *
 * It starts its own server: the FastAPI app (server/) on its in-memory data store, serving `dist/`, on a free port,
 * with a one-off owner password and signing secret. Nothing outside the test process is read or written; no axf-data.
 * Each test stands on its own, so one broken screen fails its test and the others still report.
 *
 *   cd apps/xgallery
 *   npm run build                                  # the smoke serves dist/
 *   npm i --no-save @playwright/test               # the runner is not a dependency of the app
 *   npx playwright test tests/smoke.spec.ts
 *
 * Environment (all optional):
 *   XGALLERY_SMOKE_DIST     a built app other than ./dist
 *   XGALLERY_SMOKE_PYTHON   the Python that has server/requirements.txt (default python3)
 *   PLAYWRIGHT_BROWSERS_PATH as for any Playwright run
 */
import { expect, request as playwrightRequest, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

const ALBUM_PASSWORD = 'open sesame';
const OWNER_PASSWORD = randomBytes(18).toString('base64url');
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

/** What the seed made, for the tests to look for. */
interface Seed {
  publicAlbum: { id: string; title: string };
  privateAlbum: { id: string; title: string };
  shareToken: string;
  publicPostText: string;
  privatePostText: string;
}

let server: ChildProcess | undefined;
let serverLog = '';
let base = '';
let seed: Seed;

/* ---------------- fixtures: bytes ---------------- */

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

/** A real PNG of one flat colour (the server sniffs the bytes, the browser draws them). */
function png(rgb: [number, number, number], size = 64): Buffer {
  const chunk = (tag: string, body: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    const tagged = Buffer.concat([Buffer.from(tag, 'ascii'), body]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(tagged));
    return Buffer.concat([head, tagged, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, Buffer.from(rgb))]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** The opening box of an MP4: enough for the server to file it as a video (it is never played here). */
function mp4(): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(24);
  return Buffer.concat([head, Buffer.from('ftypisom', 'ascii'), Buffer.from([0, 0, 2, 0]), Buffer.from('isomiso2', 'ascii'), Buffer.alloc(256)]);
}

/* ---------------- the server ---------------- */

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => done(port));
    });
  });
}

/** The app on the memory store. The owner password reaches the process through the environment, never a file. */
const BOOT = `
import os
from server import main, store
from server.routes import auth
store.use_memory()
os.environ[auth.HASH_ENV] = auth.hash_password(os.environ.pop("XGALLERY_SMOKE_OWNER_PASSWORD"))
import uvicorn
uvicorn.run(main.app, host="127.0.0.1", port=int(os.environ["XGALLERY_SMOKE_PORT"]), log_level="warning")
`;

async function startServer(appDir: string): Promise<string> {
  const dist = resolve(process.env.XGALLERY_SMOKE_DIST ?? join(appDir, 'dist'));
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`smoke: no built app at ${dist}. Run \`npm run build\` in apps/xgallery first.`);
  const port = await freePort();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    XGALLERY_DIST: dist,
    XGALLERY_SECRET: randomBytes(32).toString('base64url'),
    XGALLERY_SMOKE_OWNER_PASSWORD: OWNER_PASSWORD,
    XGALLERY_SMOKE_PORT: String(port),
    XGALLERY_PUBLIC_URL: `http://127.0.0.1:${port}`,
  };
  for (const name of ['AXF_DATA_URL', 'AXF_DATA_TOKEN', 'XGALLERY_SHARE_SECRET', 'XGALLERY_OWNER_PASSWORD_HASH']) delete env[name];
  server = spawn(process.env.XGALLERY_SMOKE_PYTHON ?? 'python3', ['-c', BOOT], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout?.on('data', (d) => { serverLog += String(d); });
  server.stderr?.on('data', (d) => { serverLog += String(d); });
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`smoke: the server stopped while starting (exit ${server.exitCode}).\n${serverLog}`);
    try {
      const r = await fetch(`${url}/api/health`);
      if (r.ok) return url;
    } catch { /* not listening yet */ }
    if (Date.now() > deadline) throw new Error(`smoke: the server did not answer on ${url} in 30 s.\n${serverLog}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function ok<T>(what: string, response: Awaited<ReturnType<APIRequestContext['get']>>): Promise<T> {
  if (!response.ok()) throw new Error(`smoke seed: ${what} answered ${response.status()}: ${(await response.text()).slice(0, 300)}`);
  return (response.status() === 204 ? undefined : await response.json()) as T;
}

/**
 * The gallery the tests look at, made through the API as the owner: a public album with two photos and a video, a
 * private album with a password and a link, and three posts (one of them only from the private album).
 */
async function seedGallery(url: string): Promise<Seed> {
  const api = await playwrightRequest.newContext({ baseURL: url, extraHTTPHeaders: { origin: url } });
  try {
    await ok('login', await api.post('/api/auth/login', { data: { password: OWNER_PASSWORD } }));
    const upload = async (name: string, mimeType: string, buffer: Buffer, caption: string) => {
      const body = await ok<{ items: { id: string }[] }>(`upload ${name}`, await api.post('/api/media', { multipart: { file: { name, mimeType, buffer }, caption } }));
      return body.items[0].id;
    };
    const beach = await upload('beach.png', 'image/png', png([212, 122, 40]), 'Beach at noon');
    const pier = await upload('pier.png', 'image/png', png([40, 120, 200]), 'The pier');
    const waves = await upload('waves.mp4', 'video/mp4', mp4(), 'Waves');
    const family = await upload('family.png', 'image/png', png([90, 160, 90]), 'Family dinner');
    const toast = await upload('toast.mp4', 'video/mp4', mp4(), 'The toast');

    const publicAlbum = await ok<{ id: string; title: string }>('album', await api.post('/api/albums', { data: { title: 'Summer trip', description: 'Two weeks by the sea' } }));
    await ok('album items', await api.post(`/api/albums/${publicAlbum.id}/items`, { data: { mediaIds: [beach, pier, waves] } }));
    const privateAlbum = await ok<{ id: string; title: string }>('private album', await api.post('/api/albums', { data: { title: 'Family only' } }));
    await ok('private album items', await api.post(`/api/albums/${privateAlbum.id}/items`, { data: { mediaIds: [family, toast] } }));

    const privatePostText = 'Dinner with everyone';
    const publicPostText = 'Back from the sea. Two weeks of this.';
    // posted while its album is still public; the album going private must take its media out of the feed
    await ok('post', await api.post('/api/posts', { data: { mediaIds: [family] } }));
    await ok('post', await api.post('/api/posts', { data: { text: 'First post: the gallery is open.' } }));
    await ok('post', await api.post('/api/posts', { data: { text: publicPostText, mediaIds: [beach, waves] } }));

    await ok('make private', await api.put(`/api/albums/${privateAlbum.id}/privacy`, { data: { private: true } }));
    const share = await ok<{ token: string }>('share link', await api.post(`/api/albums/${privateAlbum.id}/share`, { data: { password: ALBUM_PASSWORD } }));
    if (!share.token) throw new Error('smoke seed: the private album has no share token');
    await ok('logout', await api.post('/api/auth/logout'));
    return { publicAlbum, privateAlbum, shareToken: share.token, publicPostText, privatePostText };
  } finally {
    await api.dispose();
  }
}

test.beforeAll(async ({}, testInfo) => {
  testInfo.setTimeout(90_000);
  base = await startServer(resolve(dirname(testInfo.file), '..'));
  seed = await seedGallery(base);
});

test.afterAll(async () => {
  if (!server || server.exitCode !== null) return;
  const gone = new Promise((done) => server!.once('exit', done));
  server.kill('SIGTERM');
  await Promise.race([gone, new Promise((r) => setTimeout(r, 5_000))]);
  if (server.exitCode === null) server.kill('SIGKILL');
});

/* ---------------- helpers ---------------- */

/** Page errors and failed app requests seen while a test ran; a smoke passes only when there were none. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`console error: ${m.text().slice(0, 300)}`); });
  page.on('response', (r) => { if (r.status() >= 500) problems.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
  return problems;
}

async function openFeed(page: Page): Promise<void> {
  await page.goto(`${base}/`);
  await expect(page.locator('.xg-post').first()).toBeVisible();
}

async function openAlbum(page: Page): Promise<void> {
  await page.goto(`${base}/albums/${seed.publicAlbum.id}`);
  await expect(page.getByRole('heading', { level: 1, name: seed.publicAlbum.title })).toBeVisible();
  await expect(page.getByRole('tablist', { name: 'Show' })).toBeVisible();
}

const scheme = (page: Page) => page.evaluate(() => document.documentElement.getAttribute('data-fx-scheme'));

async function switchTheme(page: Page, to: 'Dark' | 'Light'): Promise<void> {
  await page.getByRole('button', { name: `Switch to ${to} theme` }).click();
  await expect.poll(() => scheme(page)).toBe(to.toLowerCase());
  // colours ease from one theme to the other; read them once they have stopped moving
  await expect.poll(async () => {
    const a = await page.evaluate(() => getComputedStyle(document.body).backgroundColor + getComputedStyle(document.body).color);
    await page.waitForTimeout(150);
    const b = await page.evaluate(() => getComputedStyle(document.body).backgroundColor + getComputedStyle(document.body).color);
    return a === b;
  }).toBe(true);
  await page.waitForTimeout(400);
}

interface Painted { path: string; paints: Record<string, string> }
interface Snapshot { palette: string[]; nodes: Painted[] }

/**
 * Every colour the screen paints right now, element by element (text, background, borders, SVG fill and stroke, each
 * as `r,g,b,a`), and the theme's palette: every colour a custom property on the page resolves to.
 */
function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const seen = new Map<string, number[]>();
    // any CSS colour (rgb, color-mix, oklch) → the pixel it paints
    const rgba = (css: string): number[] => {
      const hit = seen.get(css);
      if (hit) return hit;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      const out = [d[0], d[1], d[2], d[3]];
      seen.set(css, out);
      return out;
    };

    const names = new Set<string>();
    const root = document.documentElement;
    for (let i = 0; i < root.style.length; i++) if (root.style[i].startsWith('--')) names.add(root.style[i]);
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList;
      try { rules = sheet.cssRules; } catch { continue; }
      for (const rule of Array.from(rules)) for (const name of rule.cssText.match(/--[\w-]+(?=\s*:)/g) ?? []) names.add(name);
    }
    const holder = document.createElement('div');
    holder.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;color:rgb(1,2,3)';
    const probe = document.createElement('span');
    holder.appendChild(probe);
    document.body.appendChild(holder);
    const palette = new Set<string>();
    for (const name of names) {
      probe.style.color = '';
      probe.style.color = `var(${name})`;
      const c = rgba(getComputedStyle(probe).color);
      // a property that is not a colour leaves the probe on its parent's marker colour
      if (c[3] > 0 && !(c[0] === 1 && c[1] === 2 && c[2] === 3)) palette.add(c.slice(0, 3).join(','));
    }
    holder.remove();

    const pathOf = (el: Element) => {
      const parts: string[] = [];
      for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) parts.unshift(e.tagName.toLowerCase() + (e.classList[0] ? `.${e.classList[0]}` : ''));
      return parts.slice(-4).join(' > ');
    };
    const nodes: { path: string; paints: Record<string, string> }[] = [];
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
      const paints: Record<string, string> = {};
      if (Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim())) paints.text = rgba(cs.color).join(',');
      paints.background = rgba(cs.backgroundColor).join(',');
      for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
        if (parseFloat(cs[`border${side}Width`]) > 0 && cs[`border${side}Style`] !== 'none') paints[`border-${side.toLowerCase()}`] = rgba(cs[`border${side}Color`]).join(',');
      }
      if (el instanceof SVGElement && el.tagName !== 'svg') {
        if (cs.fill !== 'none') paints.fill = rgba(cs.fill).join(',');
        if (cs.stroke !== 'none') paints.stroke = rgba(cs.stroke).join(',');
      }
      nodes.push({ path: pathOf(el), paints });
    }
    return { palette: Array.from(palette), nodes };
  });
}

const channels = (c: string) => c.split(',').map(Number);
const solid = (c: string) => channels(c)[3] >= 128;
const inPalette = (c: string, palette: string[]) => {
  const [r, g, b] = channels(c);
  return palette.some((p) => { const q = channels(p); return Math.abs(q[0] - r) <= 2 && Math.abs(q[1] - g) <= 2 && Math.abs(q[2] - b) <= 2; });
};

/**
 * Colours left behind by a theme swap: a solid colour that is the same in both themes and is not one of the new
 * theme's own colours. (A colour both themes share, an accent say, is in the palette and is fine.)
 */
function leftBehind(before: Snapshot, after: Snapshot): string[] {
  const out = new Set<string>();
  before.nodes.forEach((node, i) => {
    const other = after.nodes[i];
    if (!other || other.path !== node.path) return;
    for (const [what, colour] of Object.entries(node.paints)) {
      if (solid(colour) && other.paints[what] === colour && !inPalette(colour, after.palette)) out.add(`${node.path}: ${what} stays rgba(${colour})`);
    }
  });
  return Array.from(out);
}

/** How many solid paints there are, and how many of them differ between two snapshots. */
function changed(a: Snapshot, b: Snapshot): { solid: number; differ: number } {
  let total = 0;
  let differ = 0;
  a.nodes.forEach((node, i) => {
    for (const [what, colour] of Object.entries(node.paints)) {
      if (!solid(colour)) continue;
      total++;
      if (b.nodes[i]?.paints[what] !== colour) differ++;
    }
  });
  return { solid: total, differ };
}

/**
 * A press with a finger. On touch the framework arms a toolbar, tab or nav button on the first tap (it shows what the
 * button does) and runs it on the second; anything else runs at once. This taps the way a person has to.
 */
async function press(target: Locator): Promise<void> {
  await target.tap();
  // a press that ran may have taken the button off the screen: not finding it means it was not armed
  const armed = await target.evaluate((el) => el.closest('[data-axf-armed]') !== null, undefined, { timeout: 1500 }).catch(() => false);
  if (armed) await target.tap();
}

const luminance = (c: string) => { const [r, g, b] = channels(c); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const wide: string[] = [];
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      // inside a scroller (a tab row that scrolls sideways) being wider than the screen is the point
      let scrolled = false;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX;
        if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') { scrolled = true; break; }
      }
      if (!scrolled && box.right > width + 1) wide.push(`${el.tagName.toLowerCase()}.${el.classList[0] ?? ''} (${Math.round(box.right)} > ${width})`);
    }
    return { page: document.documentElement.scrollWidth - width, wide: wide.slice(0, 8) };
  });
  expect(overflow.page, 'the page scrolls sideways').toBeLessThanOrEqual(1);
  expect(overflow.wide, 'elements wider than the screen').toEqual([]);
}

/* ---------------- the smoke ---------------- */

test.describe('desktop', () => {
  test.use({ viewport: DESKTOP });

  test('feed: public posts, newest first, with likes and comments', async ({ page }) => {
    const problems = watch(page);
    await openFeed(page);
    await expect(page).toHaveTitle(/Feed/);

    const posts = page.getByRole('list', { name: 'Posts' }).locator('.xg-post');
    await expect(posts).toHaveCount(2); // the third post holds only private media: not in the feed
    await expect(posts.nth(0)).toContainText(seed.publicPostText);
    await expect(posts.nth(1)).toContainText('First post: the gallery is open.');
    await expect(posts.nth(0).locator('.xg-post__tile')).toHaveCount(2);
    await expect(posts.nth(0).locator('.xg-post__tile[data-kind="video"]')).toHaveCount(1);
    await expect(page.locator('#root')).not.toContainText('Family');
    // a visitor gets no composer and no owner tools
    await expect(page.getByRole('toolbar', { name: 'Post tools' })).toHaveCount(0);
    // the photo in the post is really served
    const picture = posts.nth(0).locator('img.xg-post__img').first();
    await expect(picture).toBeVisible();
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);

    // like and comment as a visitor
    const card = posts.nth(0);
    await card.getByRole('button', { name: 'Like or comment' }).click();
    const social = card.getByRole('region', { name: 'Likes and comments' });
    const like = social.getByRole('button', { name: 'Like', exact: true });
    await expect(like).toBeEnabled();
    await like.click();
    await expect(social.getByRole('button', { name: 'Liked' })).toHaveAttribute('aria-pressed', 'true');
    await expect(social.getByRole('toolbar', { name: 'Likes' })).toContainText('1 like');

    await social.getByRole('textbox', { name: 'Your name' }).fill('Dana');
    await social.getByRole('textbox', { name: 'Comment', exact: true }).fill('Lovely <b>light</b>');
    await social.getByRole('button', { name: 'Post comment' }).click();
    const comments = social.getByRole('list', { name: 'Comments' });
    await expect(comments.locator('.xg-social__item')).toHaveCount(1);
    await expect(comments).toContainText('Dana');
    await expect(comments.locator('.xg-social__body')).toHaveText('Lovely <b>light</b>'); // shown as typed, never as markup
    await expect(comments.locator('b')).toHaveCount(0);

    // both are kept: a fresh load of the feed counts them
    await openFeed(page);
    await expect(page.locator('.xg-post').first().getByRole('toolbar', { name: 'Likes and comments' })).toContainText(/1 like\s*1 comment(?!s)/);
    expect(problems).toEqual([]);
  });

  test('album: All, Photos and Videos tabs filter the grid', async ({ page }) => {
    const problems = watch(page);
    await page.goto(`${base}/albums`);
    await expect(page.getByRole('heading', { level: 1, name: 'Albums' })).toBeVisible();
    const cards = page.locator('.xg-albums__card');
    await expect(cards).toHaveCount(1); // the private album is not listed for a visitor
    await expect(cards.first()).toContainText(seed.publicAlbum.title);
    await expect(cards.first()).toContainText('2 photos · 1 video');
    await cards.first().click();

    await expect(page).toHaveURL(new RegExp(`/albums/${seed.publicAlbum.id}$`));
    await expect(page.getByRole('heading', { level: 1, name: seed.publicAlbum.title })).toBeVisible();
    const tabs = page.getByRole('tablist', { name: 'Show' });
    await expect(tabs).toHaveAttribute('data-axf-tab-group', 'xgallery.album.kind'); // the framework TabGroup, not a look-alike
    await expect(tabs.getByRole('tab')).toHaveCount(3);
    const tiles = page.locator('.xg-album__tile');
    const kinds = () => tiles.evaluateAll((els) => els.map((e) => e.getAttribute('data-kind')).sort());

    await expect(tabs.getByRole('tab', { name: /^All/ })).toHaveAttribute('aria-selected', 'true');
    await expect(tiles).toHaveCount(3);
    expect(await kinds()).toEqual(['photo', 'photo', 'video']);

    await tabs.getByRole('tab', { name: /^Photos/ }).click();
    await expect(tabs.getByRole('tab', { name: /^Photos/ })).toHaveAttribute('aria-selected', 'true');
    await expect(tiles).toHaveCount(2);
    expect(await kinds()).toEqual(['photo', 'photo']);

    await tabs.getByRole('tab', { name: /^Videos/ }).click();
    await expect(tabs.getByRole('tab', { name: /^Videos/ })).toHaveAttribute('aria-selected', 'true');
    await expect(tiles).toHaveCount(1);
    expect(await kinds()).toEqual(['video']);

    await tabs.getByRole('tab', { name: /^All/ }).click();
    await expect(tiles).toHaveCount(3);

    // the private album is not there for a visitor who guesses its address either
    await page.goto(`${base}/albums/${seed.privateAlbum.id}`);
    await expect(page.locator('#root')).not.toContainText(seed.privateAlbum.title);
    await expect(page.locator('.xg-album__tile')).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test('shared link: opens the app, asks for the password, then shows the album', async ({ page }) => {
    const problems = watch(page);
    const link = `${base}/s/${seed.shareToken}`;

    // The link is what the owner sends out: it is opened cold, as an address, not from inside the app.
    const cold = await page.goto(link);
    expect.soft(cold?.status(), `a cold load of ${new URL(link).pathname.slice(0, 12)}… must serve the app, not an error`).toBe(200);
    if (cold?.status() !== 200) {
      // Keep checking the screen itself: enter the same address from inside the app.
      await page.goto(`${base}/`);
      await page.evaluate((path) => { history.pushState({}, '', path); dispatchEvent(new PopStateEvent('popstate')); }, `/s/${seed.shareToken}`);
    }

    const prompt = page.getByRole('region', { name: 'Album password' });
    await expect(prompt).toBeVisible();
    await expect(prompt.getByRole('heading', { level: 1 })).toHaveText(seed.privateAlbum.title);
    await expect(prompt).toContainText('This album is private');
    await expect(page.locator('img[src*="/api/media/"]')).toHaveCount(0); // nothing of the album before the password
    const password = prompt.getByRole('textbox', { name: 'Password' });
    await expect(password).toHaveAttribute('type', 'password');
    const open = prompt.getByRole('button', { name: 'Open album' });

    await open.click();
    await expect(prompt).toContainText('Enter the password.');

    await password.fill('not the password');
    await open.click();
    await expect(prompt).toContainText('Wrong password');
    await expect(prompt).toBeVisible();

    await password.fill(ALBUM_PASSWORD);
    await open.click();
    await expect(prompt).toHaveCount(0);
    await expect(page.locator('#root')).toContainText(seed.privateAlbum.title);
    await expect(page.locator('#root')).toContainText('1 photo · 1 video');
    const tabs = page.getByRole('tablist', { name: 'Show' });
    await expect(tabs.getByRole('tab')).toHaveCount(3);
    await tabs.getByRole('tab', { name: /^Videos/ }).click();
    await expect(tabs.getByRole('tab', { name: /^Videos/ })).toHaveAttribute('aria-selected', 'true');

    // the unlock is this browser's and this link's: the album is still not in the public lists
    await page.goto(`${base}/albums`);
    await expect(page.locator('.xg-albums__card')).toHaveCount(1);
    await expect(page.locator('#root')).not.toContainText(seed.privateAlbum.title);
    expect(problems).toEqual([]);
  });

  test('light and dark: the theme swap leaves no colour behind', async ({ page }) => {
    const problems = watch(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });

    const screens: { name: string; open: () => Promise<void> }[] = [
      {
        name: 'feed',
        open: async () => {
          await openFeed(page);
          await page.locator('.xg-post').first().getByRole('button', { name: /^Like or/ }).click();
          await expect(page.getByRole('form', { name: 'Write a comment' })).toBeVisible();
        },
      },
      { name: 'albums', open: async () => { await page.goto(`${base}/albums`); await expect(page.locator('.xg-albums__card').first()).toBeVisible(); } },
      { name: 'album', open: () => openAlbum(page) },
    ];

    for (const screen of screens) {
      await test.step(screen.name, async () => {
        await screen.open();
        if ((await scheme(page)) !== 'light') await switchTheme(page, 'Light');
        const light = await snapshot(page);

        await switchTheme(page, 'Dark');
        const dark = await snapshot(page);
        expect(dark.nodes.length, 'the same screen in both themes').toBe(light.nodes.length);

        // the page really went dark: a dark ground with light text on it
        const ground = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--fx-bg').trim());
        expect(ground).not.toBe('');
        const lightText = light.nodes.filter((n) => n.paints.text).map((n) => luminance(n.paints.text));
        const darkText = dark.nodes.filter((n) => n.paints.text).map((n) => luminance(n.paints.text));
        const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
        expect(mean(darkText), 'text is light on dark').toBeGreaterThan(mean(lightText) + 0.3);

        // every solid colour either changed with the theme or is one of the dark theme's own colours
        const moved = changed(light, dark);
        expect(moved.solid).toBeGreaterThan(10);
        expect(moved.differ / moved.solid, 'share of colours that changed').toBeGreaterThan(0.8);
        expect(leftBehind(light, dark), `${screen.name}: colours that did not follow the theme`).toEqual([]);

        // and back: light again is exactly the light it started from
        await switchTheme(page, 'Light');
        const again = await snapshot(page);
        expect(again.nodes, `${screen.name}: light after dark differs from light before`).toEqual(light.nodes);
        expect(leftBehind(dark, again)).toEqual([]);
      });
    }

    await test.step('the check itself catches a hard-coded colour', async () => {
      await openFeed(page);
      await page.evaluate(() => {
        const stray = document.createElement('div');
        stray.className = 'smoke-stray';
        stray.textContent = 'hard-coded';
        stray.style.cssText = 'background:#123456;color:#fedcba;padding:4px';
        document.querySelector('.xg-feed')!.prepend(stray);
      });
      const light = await snapshot(page);
      await switchTheme(page, 'Dark');
      const found = leftBehind(light, await snapshot(page));
      expect(found.filter((line) => line.includes('smoke-stray'))).toHaveLength(2);
      expect(found.filter((line) => !line.includes('smoke-stray'))).toEqual([]);
    });

    await test.step('the choice is kept across a reload', async () => {
      await page.reload();
      await expect(page.locator('.xg-post').first()).toBeVisible();
      expect(await scheme(page)).toBe('dark');
      await switchTheme(page, 'Light');
    });
    expect(problems).toEqual([]);
  });
});

test.describe('phone', () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

  test('phone viewport: feed, album tabs and the password prompt fit and work by touch', async ({ page }) => {
    const problems = watch(page);

    await test.step('feed', async () => {
      await openFeed(page);
      await expect.poll(() => page.evaluate(() => document.documentElement.hasAttribute('data-fx-narrow'))).toBe(true);
      await expectNoSidewaysScroll(page);
      const card = await page.locator('.xg-post').first().boundingBox();
      expect(card!.width).toBeGreaterThan(PHONE.width * 0.85); // the card uses the screen, no desktop gutters
      expect(card!.x + card!.width).toBeLessThanOrEqual(PHONE.width + 1);
      // the nav is in reach and takes a tap
      const albums = page.getByRole('button', { name: 'Albums' });
      await expect(albums).toBeInViewport();
      await press(albums);
      await expect(page).toHaveURL(/\/albums$/);
      await expect(page.locator('.xg-albums__card')).toHaveCount(1);
      await expectNoSidewaysScroll(page);
    });

    await test.step('album tabs', async () => {
      await press(page.locator('.xg-albums__card').first());
      const tabs = page.getByRole('tablist', { name: 'Show' });
      await expect(tabs).toBeVisible();
      await expectNoSidewaysScroll(page);
      for (const tab of await tabs.getByRole('tab').all()) {
        const box = await tab.boundingBox();
        expect(box!.x).toBeGreaterThanOrEqual(-1);
        expect(box!.x + box!.width).toBeLessThanOrEqual(PHONE.width + 1);
        expect(box!.height, 'a tab is tall enough to tap (WCAG 2.2 target size)').toBeGreaterThanOrEqual(24);
      }
      await press(tabs.getByRole('tab', { name: /^Videos/ }));
      await expect(page.locator('.xg-album__tile')).toHaveCount(1);
      await press(tabs.getByRole('tab', { name: /^Photos/ }));
      await expect(page.locator('.xg-album__tile')).toHaveCount(2);
      // three across on a phone, edge to edge
      const first = await page.locator('.xg-album__tile').first().boundingBox();
      expect(first!.width).toBeGreaterThan(PHONE.width / 4);
      expect(first!.width).toBeLessThan(PHONE.width / 2);
    });

    await test.step('comment form', async () => {
      await openFeed(page);
      await press(page.locator('.xg-post').first().getByRole('button', { name: /^Like or/ }));
      const form = page.getByRole('form', { name: 'Write a comment' });
      await expect(form).toBeVisible();
      await expectNoSidewaysScroll(page);
      const field = await form.getByRole('textbox', { name: 'Comment', exact: true }).boundingBox();
      expect(field!.x + field!.width).toBeLessThanOrEqual(PHONE.width + 1);
    });

    await test.step('password prompt', async () => {
      const cold = await page.goto(`${base}/s/${seed.shareToken}`);
      if (cold?.status() !== 200) { // the cold load is the shared-link test's to fail; here the screen is what counts
        await page.goto(`${base}/`);
        await page.evaluate((path) => { history.pushState({}, '', path); dispatchEvent(new PopStateEvent('popstate')); }, `/s/${seed.shareToken}`);
      }
      const prompt = page.getByRole('region', { name: 'Album password' });
      await expect(prompt).toBeVisible();
      await expectNoSidewaysScroll(page);
      const box = await prompt.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(PHONE.width + 1);
      await prompt.getByRole('textbox', { name: 'Password' }).fill(ALBUM_PASSWORD);
      await press(prompt.getByRole('button', { name: 'Open album' }));
      await expect(page.getByRole('tablist', { name: 'Show' })).toBeVisible();
      await expectNoSidewaysScroll(page);
    });

    await test.step('dark on a phone', async () => {
      await openFeed(page);
      await press(page.getByRole('button', { name: 'Switch to Dark theme' }));
      await expect.poll(() => scheme(page)).toBe('dark');
      await expectNoSidewaysScroll(page);
    });
    expect(problems).toEqual([]);
  });
});
