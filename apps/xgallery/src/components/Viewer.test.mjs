/**
 * The full-screen viewer (Viewer.tsx) in a real browser, at phone size upright (390 x 844) and sideways (844 x 390).
 *
 *   cd apps/xgallery && npm ci
 *   node src/components/Viewer.test.mjs                 # AXF_PLAYWRIGHT=<playwright-core folder> if it is not installed here
 *   XG_VIEWER_SHOTS=<folder> node src/components/Viewer.test.mjs   # also saves a picture of each case
 *
 * It bundles the component alone (esbuild, which vite brings), feeds it an album of 18 items holding a tall photo, a
 * wide photo and a video (ffmpeg makes the clip), serves it on a free local port, and checks, both ways up:
 *   - the photo or video is centred on the stage and as large as the stage allows (it touches two opposite edges)
 *   - sideways the stage is the whole screen; upright it is everything between the bar and the thumbnails
 *   - the page never overflows sideways, the title is cut with an ellipsis, every button is on the screen, the
 *     thumbnail row scrolls inside itself
 *   - sideways, the bar and thumbnails lie over the photo, hide by themselves, and a tap brings them back
 *   - turning the phone refits the photo in the very next frame
 *   - next / previous by swipe, by the arrow keys and by a thumbnail; the video plays inside the viewer
 * Nothing outside a temporary folder is written (except the pictures, when asked for).
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const app = resolve(here, '../..');
const require = createRequire(join(app, 'package.json'));
const { build } = require('esbuild');
const { chromium } = require(process.env.AXF_PLAYWRIGHT || 'playwright-core');

let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
};

/* ---------------------------------------------------------------- the album's files */

const dir = mkdtempSync(join(tmpdir(), 'xg-viewer-'));
// theme-ok-begin: the test's own picture files (photos of known sizes), not UI
const svg = (w, h, fill, word) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${fill}"/><text x="50%" y="50%" font-size="${Math.min(w, h) / 6}" text-anchor="middle" fill="#fff">${word}</text></svg>`;
writeFileSync(join(dir, 'tall.svg'), svg(900, 2400, '#3a6', 'tall'));
writeFileSync(join(dir, 'wide.svg'), svg(2400, 900, '#36a', 'wide'));
writeFileSync(join(dir, 'square.svg'), svg(1200, 1200, '#a63', 'square'));
writeFileSync(join(dir, 'thumb.svg'), svg(120, 120, '#666', 't'));
// theme-ok-end
const ff = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25:duration=3', '-c:v', 'libvpx', '-b:v', '200k', '-y', join(dir, 'clip.webm')]);
if (ff.status !== 0) { console.error(`ffmpeg could not make the test video: ${ff.error?.message || ff.stderr}`); process.exit(1); }

const LONG = 'A very long title for the wide photo that goes on and on, far wider than any phone, so it has to be cut with an ellipsis and must never push the buttons off the edge';
const items = Array.from({ length: 18 }, (_, i) => {
  if (i === 0) return { id: 'tall', kind: 'photo', url: '/tall.svg', thumbUrl: '/thumb.svg', title: 'Tall photo' };
  if (i === 1) return { id: 'wide', kind: 'photo', url: '/wide.svg', thumbUrl: '/thumb.svg', title: LONG };
  if (i === 2) return { id: 'clip', kind: 'video', url: '/clip.webm', thumbUrl: '/thumb.svg', title: 'A video' };
  return { id: `p${i}`, kind: 'photo', url: '/square.svg', thumbUrl: i % 4 ? '/thumb.svg' : null, title: `Photo ${i + 1}` };
});

const entry = `
import { createRoot } from 'react-dom/client';
import { createElement as h, useState } from 'react';
import { Viewer } from './src/components/Viewer.tsx';
import { scaleThemeVars } from './src/axf/core/engines/scale.ts';
import density from './src/assets/density/xgallery.json';
import sizing from './src/assets/sizing/xgallery.json';
// the app's own scale assets compiled by the framework's engine, as the runtime does at start
for (const [k, v] of Object.entries(scaleThemeVars({ density: density.data, sizing: sizing.data }))) document.documentElement.style.setProperty(k, v);
const q = new URLSearchParams(location.search);
const items = ${JSON.stringify(items)};
window.__log = [];
function Page() {
  const [open, setOpen] = useState(true);
  return open ? h(Viewer, {
    items, index: Number(q.get('i') || 0), label: 'Test album', hideAfterMs: 1200,
    actions: [{ id: 'fav', label: 'Favourite', icon: 'star', on: true }, { id: 'share', label: 'Share', icon: 'external' }, { id: 'download', label: 'Download', icon: 'download' }, { id: 'delete', label: 'Delete', icon: 'trash' }],
    onClose: () => { window.__log.push('close'); setOpen(false); },
    onIndexChange: (i) => window.__log.push('index:' + i),
    onAction: (id, it) => window.__log.push(id + ':' + it.id),
  }) : h('p', null, 'closed');
}
createRoot(document.getElementById('root')).render(h(Page));
`;
const out = await build({ stdin: { contents: entry, resolveDir: app, loader: 'jsx' }, bundle: true, format: 'esm', write: false, jsx: 'automatic', loader: { '.json': 'json' }, define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' }, logLevel: 'silent' });
writeFileSync(join(dir, 'app.js'), out.outputFiles[0].text);
const css = readFileSync(join(app, 'src/axf/ui/axf.css'), 'utf8');
writeFileSync(join(dir, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><style>${css}</style><style>body{margin:0}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`);

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webm': 'video/webm' };
const server = createServer((req, res) => {
  const name = (new URL(req.url, 'http://x').pathname.slice(1)) || 'index.html';
  try { const body = readFileSync(join(dir, name.replace(/[^a-z0-9.]/gi, ''))); res.writeHead(200, { 'content-type': TYPES[extname(name)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const shots = process.env.XG_VIEWER_SHOTS ? resolve(process.env.XG_VIEWER_SHOTS) : '';
if (shots) mkdirSync(shots, { recursive: true });

/* ---------------------------------------------------------------- measuring the page */

/** Where the stage, the media and its fitted picture are, and whether anything sticks out sideways. */
const measure = () => {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, r: b.right, b: b.bottom }; };
  const q = (p) => document.querySelector(`[data-xg-part="${p}"]`);
  const m = q('media');
  const nw = m ? (m.naturalWidth || m.videoWidth) : 0;
  const nh = m ? (m.naturalHeight || m.videoHeight) : 0;
  const box = r(m);
  let fit = null;
  if (box && nw && nh) { const s = Math.min(box.w / nw, box.h / nh); const w = nw * s; const h = nh * s; fit = { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h }; }
  const vw = innerWidth;
  const v = document.querySelector('[data-xg-viewer]');
  const bar = q('bar');
  const title = q('title');
  const outside = [...document.querySelectorAll('[data-xg-part="buttons"] button, [data-xg-part="bar"] button')].filter((b) => { const x = b.getBoundingClientRect(); return x.left < -0.5 || x.right > vw + 0.5; }).map((b) => b.getAttribute('aria-label'));
  const strip = q('strip');
  return {
    vw, vh: innerHeight, layout: v?.dataset.xgLayout, chrome: v?.dataset.xgChrome,
    stage: r(q('stage')), actions: r(q('actions')), box, fit, nw, nh, bar: r(bar), strip: r(strip),
    barOpacity: bar ? getComputedStyle(bar).opacity : '', barVisibility: bar ? getComputedStyle(bar).visibility : '',
    pageOverflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - vw,
    titleCut: title ? title.scrollWidth > title.clientWidth && getComputedStyle(title).textOverflow === 'ellipsis' : false,
    titleRight: title ? title.getBoundingClientRect().right : 0,
    outside, buttons: document.querySelectorAll('[data-xg-viewer] [role="toolbar"]:not([data-xg-part="strip"]) button').length,
    smallest: Math.min(...[...document.querySelectorAll('[data-xg-viewer] button')].map((b) => { const x = b.getBoundingClientRect(); return Math.min(x.width, x.height); })),
    gap: bar ? parseFloat(getComputedStyle(bar).paddingTop) : 0,
    stripScrolls: strip ? strip.scrollWidth > strip.clientWidth + 1 : false,
    counter: q('counter')?.textContent || '', busy: q('stage')?.getAttribute('aria-busy'),
  };
};
const near = (a, b, tol = 1.5) => Math.abs(a - b) <= tol;

const UPRIGHT = { width: 390, height: 844 };
const SIDEWAYS = { width: 844, height: 390 };
const browser = await chromium.launch();
const nextFrame = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

async function open(ctx, i) {
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}/?i=${i}`);
  await page.waitForSelector('[data-xg-part="stage"][aria-busy="false"]', { timeout: 10000 });
  return { page, errors };
}

/** The checks every case gets: centred, as large as allowed, nothing sideways. */
function fits(name, m, sideways) {
  check(`${name}: the viewer drew its media`, m.fit && m.nw > 0, m);
  if (!m.fit) return;
  const st = m.stage;
  check(`${name}: the stage spans the screen's width`, near(st.x, 0) && near(st.r, m.vw), st);
  if (sideways) check(`${name}: sideways the stage is the whole screen`, near(st.y, 0) && near(st.b, m.vh), st);
  else check(`${name}: upright the stage is everything between the bar and the button row`, near(st.y, m.bar.b) && near(st.b, m.actions.y) && near(m.actions.b, m.strip ? m.strip.y : m.vh), { st, bar: m.bar, actions: m.actions, strip: m.strip });
  check(`${name}: the media box is the stage`, near(m.box.x, st.x) && near(m.box.y, st.y) && near(m.box.w, st.w) && near(m.box.h, st.h), { box: m.box, st });
  check(`${name}: centred`, near(m.fit.x + m.fit.w / 2, st.x + st.w / 2) && near(m.fit.y + m.fit.h / 2, st.y + st.h / 2), { fit: m.fit, st });
  check(`${name}: as large as the screen allows (touches two opposite edges)`, near(m.fit.w, st.w) || near(m.fit.h, st.h), { fit: m.fit, st });
  check(`${name}: fully on the screen`, m.fit.x >= -1 && m.fit.x + m.fit.w <= m.vw + 1 && m.fit.y >= -1 && m.fit.y + m.fit.h <= m.vh + 1, m.fit);
  check(`${name}: the page has no sideways overflow`, m.pageOverflow <= 0, m.pageOverflow);
  check(`${name}: every button is on the screen`, m.outside.length === 0 && m.buttons >= 7, m.outside);
  check(`${name}: every button and thumbnail is at least 44 px to a finger`, m.smallest >= 44, m.smallest);
  check(`${name}: the bar has the density's spacing`, m.gap > 0, m.gap);
  check(`${name}: the thumbnail row scrolls inside itself and stays within the screen`, m.stripScrolls && m.strip && m.strip.x >= -0.5 && m.strip.r <= m.vw + 0.5, m.strip);
}

const results = [];
for (const [way, size] of [['upright', UPRIGHT], ['sideways', SIDEWAYS]]) {
  const ctx = await browser.newContext({ viewport: size, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  for (const [i, what] of [[0, 'tall photo'], [1, 'wide photo'], [2, 'video']]) {
    const name = `${way}, ${what}`;
    const { page, errors } = await open(ctx, i);
    const m = await page.evaluate(measure);
    results.push({ name, fit: m.fit && { w: Math.round(m.fit.w), h: Math.round(m.fit.h) }, stage: { w: Math.round(m.stage.w), h: Math.round(m.stage.h) } });
    check(`${name}: layout is ${way === 'sideways' ? 'overlay' : 'stacked'}`, m.layout === (way === 'sideways' ? 'overlay' : 'stacked'), m.layout);
    fits(name, m, way === 'sideways');
    if (i === 1) check(`${name}: the long title is cut with an ellipsis before the buttons`, m.titleCut && m.titleRight <= m.vw, m);
    if (shots) await page.screenshot({ path: join(shots, `${way}-${what.replace(' ', '-')}.png`) });

    if (way === 'sideways') {
      check(`${name}: the bar lies over the photo`, near(m.bar.y, m.stage.y) && m.bar.b < m.stage.b, { bar: m.bar, stage: m.stage });
      check(`${name}: the thumbnails lie over the photo`, near(m.strip.b, m.stage.b) && m.strip.y > m.stage.y, { strip: m.strip, stage: m.stage });
      await page.waitForFunction(() => document.querySelector('[data-xg-viewer]')?.dataset.xgChrome === 'hidden', null, { timeout: 4000 }).catch(() => {});
      await page.waitForTimeout(400);
      const hid = await page.evaluate(measure);
      check(`${name}: the bar and thumbnails hide by themselves`, hid.chrome === 'hidden' && hid.barVisibility === 'hidden' && hid.barOpacity === '0', hid);
      if (shots) await page.screenshot({ path: join(shots, `${way}-${what.replace(' ', '-')}-hidden.png`) });
      await page.touchscreen.tap(hid.stage.x + hid.stage.w / 2, hid.stage.y + hid.stage.h / 3);
      await page.waitForTimeout(300);
      const back = await page.evaluate(measure);
      check(`${name}: a tap brings them back`, back.chrome === 'shown' && back.barVisibility === 'visible', back);
      const stay = await page.evaluate(measure);
      check(`${name}: the photo does not move when they show or hide`, near(stay.fit.x, m.fit.x) && near(stay.fit.w, m.fit.w), { before: m.fit, after: stay.fit });
    }

    if (i === 2) {
      const played = await page.evaluate(async () => {
        const v = document.querySelector('video[data-xg-part="media"]');
        v.muted = true;
        await v.play();
        await new Promise((r) => setTimeout(r, 700));
        return { paused: v.paused, t: v.currentTime, inside: !!v.closest('[data-xg-viewer]') };
      });
      check(`${name}: the video plays inside the viewer`, !played.paused && played.t > 0.2 && played.inside, played);
    }
    check(`${name}: no page errors`, errors.length === 0, errors);
    await page.close();
  }
  await ctx.close();
}

/* ---------------------------------------------------------------- turning the phone */

{
  const ctx = await browser.newContext({ viewport: UPRIGHT, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const { page } = await open(ctx, 0);
  const a = await page.evaluate(measure);
  await page.setViewportSize(SIDEWAYS);
  await nextFrame(page);
  const b = await page.evaluate(measure);
  check('turned sideways: overlay in the next frame', b.layout === 'overlay', b.layout);
  fits('turned sideways (tall photo)', b, true);
  check('turned sideways: the photo was refitted (height now the screen\'s)', b.fit && near(b.fit.h, SIDEWAYS.height) && b.fit.h !== a.fit.h, { a: a.fit, b: b.fit });
  await page.setViewportSize(UPRIGHT);
  await nextFrame(page);
  const c = await page.evaluate(measure);
  check('turned upright again: stacked in the next frame', c.layout === 'stacked', c.layout);
  fits('turned upright again (tall photo)', c, false);
  check('turned upright again: the same fit as before', c.fit && near(c.fit.w, a.fit.w) && near(c.fit.h, a.fit.h), { a: a.fit, c: c.fit });

  /* ---- next and previous ---- */
  const cdp = await ctx.newCDPSession(page);
  const swipe = async (from, to, y) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y }] });
    for (let k = 1; k <= 6; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from + ((to - from) * k) / 6, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(150);
  };
  const y = c.stage.y + c.stage.h / 2;
  await swipe(320, 60, y);
  check('a swipe to the left shows the next one', (await page.evaluate(measure)).counter === '2 of 18');
  await swipe(60, 320, y);
  check('a swipe to the right shows the previous one', (await page.evaluate(measure)).counter === '1 of 18');
  await swipe(60, 320, y);
  check('before the first comes the last', (await page.evaluate(measure)).counter === '18 of 18');
  await page.keyboard.press('ArrowRight');
  check('the right arrow key shows the next one', (await page.evaluate(measure)).counter === '1 of 18');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  check('the right arrow again', (await page.evaluate(measure)).counter === '3 of 18');
  await page.keyboard.press('ArrowLeft');
  check('the left arrow key shows the previous one', (await page.evaluate(measure)).counter === '2 of 18');
  await page.locator('[data-xg-part="strip"] button').nth(12).click();
  const t = await page.evaluate(() => {
    const s = document.querySelector('[data-xg-part="strip"]');
    const b = s.querySelector('[aria-current="true"]').getBoundingClientRect();
    const r = s.getBoundingClientRect();
    return { left: b.left, right: b.right, sl: r.left, sr: r.right, scroll: s.scrollLeft };
  });
  check('a thumbnail opens its item', (await page.evaluate(measure)).counter === '13 of 18');
  await page.waitForTimeout(500);
  check('the current thumbnail is scrolled into the row, not the page', (await page.evaluate(() => scrollX)) === 0 && t.scroll >= 0);
  await page.getByRole('button', { name: 'Share' }).click();
  await page.getByRole('button', { name: 'Close' }).click();
  const log = await page.evaluate(() => window.__log);
  check('the buttons call back with the item on screen', log.includes('share:p12') && log.includes('close'), log);
  check('the album page is back when it closes', (await page.textContent('body')).includes('closed'));
  await ctx.close();
}

/* ---------------------------------------------------------------- the item could not be loaded */

{
  const ctx = await browser.newContext({ viewport: UPRIGHT, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.route('**/wide.svg', (r) => r.abort());
  await page.goto(`${base}/?i=1`);
  await page.waitForSelector('.fx-note', { timeout: 10000 });
  const words = await page.textContent('[data-xg-part="stage"]');
  check('a photo that cannot load says so, with Try again', /could not be loaded/.test(words) && /Try again/.test(words), words);
  await page.unroute('**/wide.svg');
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.waitForSelector('[data-xg-part="stage"][aria-busy="false"] [data-xg-part="media"]', { timeout: 10000 });
  check('Try again loads it', !!(await page.evaluate(measure)).fit);
  await ctx.close();
}

await browser.close();
server.close();
rmSync(dir, { recursive: true, force: true });
for (const r of results) console.log(`  ${r.name}: picture ${r.fit?.w}x${r.fit?.h} on a stage of ${r.stage.w}x${r.stage.h}`);
console.log(`${failed ? 'FAIL' : 'ok'} viewer: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
