#!/usr/bin/env node
/**
 * axf shot: save a screenshot to the console's UI Review → Screenshots tab (ui-review-item@1, kind screenshot), NOT the approve / reject
 * queue. For check sessions, live captures, PR before/after and anything else that isn't a planned UI for review.
 *
 *   node framework/cli/shot.mjs <file> [<file>…] --name "…" --app Breakroom --screen /breakroom [--group "<name>"] [--source …] [--by type:id]
 *        [--viewport phone|desktop] [--pair <id> --side before|after] [--note "…"] [--build B] [--pr N] [--console | --local]
 *        [--group "<name>"]   the named, timestamped group (same name today = same group; none = "<session> - <YYYY-MM-DD HH:mm>")
 *   node framework/cli/shot.mjs list | groups | group … | move … | promote <id> | migrate | paths   (see the plugin's shots.mjs)
 *   node framework/cli/shot.mjs capture <url> --out <file.png> [--viewport phone|desktop|laptop] [--capture main|page|<css>] [--full]
 *        [--scroll <px>|bottom] [--settle ms] [--scheme dark|light] [--name "…" --app … --screen … (then saved like <file>)]
 *   node framework/cli/shot.mjs check-capture      the capture check: a tall test page scrolled part-way (needs Playwright)
 *
 * Capturing (capturePane, used by `capture` here and by rebuild-shots.mjs): the picture is the MAIN CONTENT PANE at the
 * scroll position it has, not the top of the page and not the shell around it. The pane is the app's main scroll
 * container (`.fx-main`, else <main> / role=main, else the document). `full` captures the pane's whole content height
 * instead; `capture: "page"` is the whole viewport, shell included (a dialog, a toolbar, the navigation).
 *
 * Posts to the running console when AXF_CONSOLE_URL + AXF_TOKEN are set (else writes this checkout's data folder).
 * The handler is found by capability (a console plugin providing service:ui-screenshots@1 with shots.mjs), never by folder.
 */
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The plugin folder that provides service:ui-screenshots@1 and ships shots.mjs, or null. */
export function findShots(root = ROOT) {
  const plugins = join(root, 'apps/console-web/plugins');
  if (!existsSync(plugins)) return null;
  for (const n of readdirSync(plugins).sort()) {
    const d = join(plugins, n);
    try { if (JSON.parse(readFileSync(join(d, 'plugin.json'), 'utf8')).provides?.includes('service:ui-screenshots@1') && existsSync(join(d, 'shots.mjs'))) return d; } catch { /* not a plugin */ }
  }
  return null;
}

/** Browser contexts by device name (shared with rebuild-shots.mjs). */
export const VIEWPORTS = { phone: { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, desktop: { viewport: { width: 1366, height: 860 }, deviceScaleFactor: 1 }, laptop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 } };

/** Where the main content pane is looked for, in order; the last visible match wins (kept views leave hidden ones behind). */
export const MAIN_PANE_SELECTORS = ['.fx-main', '[data-axf-scroll="main"]', 'main', '[role="main"]'];
/** Chromium cannot draw a taller image than this many device pixels. */
const MAX_DEVICE_PX = 16384;

/** Playwright, from the first place that has it (an app's node_modules, PLAYWRIGHT_DIR, the global root), or null. */
export async function loadPlaywright(bases = []) {
  const globalRoot = (() => { try { return execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } })();
  for (const base of [...bases, join(ROOT, 'apps/console-web'), ROOT, process.cwd(), process.env.PLAYWRIGHT_DIR, globalRoot && join(globalRoot, '..'), '/tmp/sc-pw'].filter(Boolean)) {
    try { return createRequire(join(base, 'x.js'))('playwright'); } catch { /* next */ }
  }
  try { return await import('playwright'); } catch { return null; }
}

/**
 * Runs in the page: find the pane and measure it. `rect` is in viewport coordinates; `inner` says the pane scrolls its
 * own content (the console's `.fx-main`), as opposed to a pane laid out in a document that scrolls. With `mark`, the
 * pane is tagged with that attribute (and found by it next time), so the same element is measured after a resize.
 */
function measurePane({ selectors, mark }) {
  const visible = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  let el = mark ? document.querySelector(`[${mark}]`) : null;
  for (const sel of el ? [] : selectors) {
    const found = Array.from(document.querySelectorAll(sel)).filter(visible);
    if (found.length) { el = found[found.length - 1]; break; }
  }
  const doc = document.scrollingElement || document.documentElement;
  const page = { vw: window.innerWidth, vh: window.innerHeight, sx: window.scrollX, sy: window.scrollY, docHeight: doc.scrollHeight, dpr: window.devicePixelRatio || 1 };
  if (!el || el === document.body || el === document.documentElement) return { found: false, ...page };
  if (mark) el.setAttribute(mark, '');
  const r = el.getBoundingClientRect();
  const o = getComputedStyle(el).overflowY;
  return {
    found: true, ...page, selector: el.className && typeof el.className === 'string' ? `${el.tagName.toLowerCase()}.${el.className.trim().split(/\s+/).join('.')}` : el.tagName.toLowerCase(),
    rect: { x: r.left, y: r.top, width: r.width, height: r.height },
    scrollTop: el.scrollTop, scrollLeft: el.scrollLeft, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
    inner: (o === 'auto' || o === 'scroll' || o === 'overlay') && el.scrollHeight > el.clientHeight + 1,
  };
}

/**
 * Screenshot the main content pane of `page` (a Playwright page) as it is scrolled right now.
 *
 *   capture  'main' (default: the main scroll container) | 'page' (the whole viewport, shell included) | a CSS selector
 *   full     the pane's whole content height instead of the part in view (the scroll position is put back after)
 *   path     where the PNG goes (optional; the buffer is returned either way)
 *
 * Returns { buffer, path, pane, mode, width, height, scrollTop, truncated }: width / height in CSS pixels, `pane` the
 * element captured ('document' when the page has no pane and the document itself is the scroller), `truncated` when the
 * content is taller than one image can be.
 */
export async function capturePane(page, { path, capture = 'main', full = false, settle = 150 } = {}) {
  const shoot = (o = {}) => page.screenshot({ ...(path ? { path } : {}), ...o });
  const done = (buffer, extra) => ({ buffer, path: path ?? null, mode: full ? 'full' : 'view', truncated: false, ...extra });
  if (capture === 'page') {
    const m = await page.evaluate(measurePane, { selectors: [], mark: '' });
    return done(await shoot({ fullPage: !!full }), { pane: 'page', width: m.vw, height: full ? m.docHeight : m.vh, scrollTop: m.sy });
  }
  const selectors = capture === 'main' || !capture ? MAIN_PANE_SELECTORS : [capture];
  let m = await page.evaluate(measurePane, { selectors, mark: '' });
  if (!m.found) {
    if (capture !== 'main' && capture) throw new Error(`nothing visible matches ${capture}`);
    // no pane: the document is the scroller. The viewport at the window's scroll position, or the whole document.
    return done(await shoot({ fullPage: !!full }), { pane: 'document', width: m.vw, height: full ? m.docHeight : m.vh, scrollTop: m.sy });
  }
  if (!full) {
    // the part of the pane in view, exactly as scrolled: a clip never scrolls anything (an element screenshot would)
    const x = Math.max(0, m.rect.x), y = Math.max(0, m.rect.y);
    const width = Math.min(m.vw, m.rect.x + m.rect.width) - x, height = Math.min(m.vh, m.rect.y + m.rect.height) - y;
    if (width < 1 || height < 1) throw new Error(`the main pane (${m.selector}) is not on screen`);
    return done(await shoot({ clip: { x, y, width, height } }), { pane: m.selector, width, height, scrollTop: m.inner ? m.scrollTop : m.sy });
  }
  // Full content height.
  const mark = `data-axf-shot-pane-${Math.random().toString(36).slice(2, 8)}`;
  m = await page.evaluate(measurePane, { selectors, mark });
  const before = { viewport: page.viewportSize(), scrollTop: m.scrollTop, scrollLeft: m.scrollLeft, sx: m.sx, sy: m.sy, inner: m.inner, pane: m.selector };
  const maxCss = Math.floor(MAX_DEVICE_PX / m.dpr);
  let truncated = false;
  try {
    if (m.inner && before.viewport) {
      // a pane that scrolls inside a viewport-high shell: grow the viewport until all of its content is laid out
      for (let i = 0; i < 4 && m.scrollHeight > m.clientHeight + 1; i++) {
        const want = m.vh + (m.scrollHeight - m.clientHeight);
        const height = Math.min(want, maxCss);
        if (height <= m.vh) break;
        await page.setViewportSize({ width: before.viewport.width, height: Math.ceil(height) });
        await page.waitForTimeout(settle);
        m = await page.evaluate(measurePane, { selectors, mark });
        if (want > maxCss) break;
      }
      if (m.scrollHeight > m.clientHeight + 1) truncated = true; // taller than one image, or a pane with a fixed height: what fits is captured
    }
    // document coordinates, so a pane taller than the viewport (a document that scrolls) is whole as well
    const clip = { x: Math.max(0, m.rect.x + m.sx), y: Math.max(0, m.rect.y + m.sy), width: m.rect.width, height: m.rect.height };
    if (clip.y + clip.height > maxCss) { clip.height = Math.max(1, maxCss - clip.y); truncated = true; }
    const buffer = await shoot({ fullPage: true, clip });
    return done(buffer, { pane: before.pane, width: clip.width, height: clip.height, scrollTop: before.inner ? before.scrollTop : before.sy, truncated });
  } finally {
    if (before.viewport && page.viewportSize()?.height !== before.viewport.height) { await page.setViewportSize(before.viewport).catch(() => {}); await page.waitForTimeout(settle).catch(() => {}); }
    await page.evaluate(({ mark: k, top, left, sx, sy }) => {
      const el = document.querySelector(`[${k}]`);
      if (el) { el.scrollTop = top; el.scrollLeft = left; el.removeAttribute(k); }
      window.scrollTo(sx, sy);
    }, { mark, top: before.scrollTop, left: before.scrollLeft, sx: before.sx, sy: before.sy }).catch(() => { /* the page went away */ });
  }
}

/** Scroll the main pane (or the document when the pane does not scroll) to `to`: pixels, or 'bottom'. Returns the position reached. */
export async function scrollPane(page, to, capture = 'main') {
  const selectors = capture === 'main' || capture === 'page' || !capture ? MAIN_PANE_SELECTORS : [capture];
  return page.evaluate(({ selectors: sels, to: t }) => {
    const visible = (e) => e.getClientRects().length > 0;
    let el = null;
    for (const sel of sels) { const f = Array.from(document.querySelectorAll(sel)).filter(visible); if (f.length) { el = f[f.length - 1]; break; } }
    const o = el ? getComputedStyle(el).overflowY : '';
    if (!el || !((o === 'auto' || o === 'scroll' || o === 'overlay') && el.scrollHeight > el.clientHeight + 1)) el = document.scrollingElement || document.documentElement;
    el.style.scrollBehavior = 'auto';
    el.scrollTop = t === 'bottom' ? el.scrollHeight : Number(t) || 0;
    return el.scrollTop;
  }, { selectors, to });
}

const flagsOf = (argv) => { const f = {}, pos = []; for (let i = 0; i < argv.length; i++) { const v = argv[i]; if (v.startsWith('--')) { const n = argv[i + 1]; if (n === undefined || n.startsWith('--')) f[v.slice(2)] = true; else { f[v.slice(2)] = n; i++; } } else pos.push(v); } return { f, pos }; };
/** `capture` flags that are not passed on when the picture is saved to Screenshots (--viewport is: it names the device there too). */
const CAPTURE_ONLY = ['--out', '--capture', '--scroll', '--settle', '--scheme'];

/** `shot capture <url> --out <file>`: open the page, scroll if asked, capture the main pane; with --name it is saved to Screenshots too. */
async function captureCommand(argv) {
  const { f, pos } = flagsOf(argv);
  const url = pos[0];
  if (!url || typeof f.out !== 'string') throw new Error('usage: shot capture <url> --out <file.png> [--viewport phone|desktop|laptop] [--capture main|page|<css>] [--full] [--scroll <px>|bottom]');
  const vp = typeof f.viewport === 'string' ? f.viewport : 'desktop';
  if (!VIEWPORTS[vp]) throw new Error(`--viewport is one of ${Object.keys(VIEWPORTS).join(', ')}`);
  const playwright = await loadPlaywright();
  if (!playwright) throw new Error('playwright not found: npm i -D playwright, or set PLAYWRIGHT_DIR (browsers come from PLAYWRIGHT_BROWSERS_PATH)');
  const out = resolve(f.out); mkdirSync(dirname(out), { recursive: true });
  const browser = await playwright.chromium.launch();
  try {
    const ctx = await browser.newContext({ ...VIEWPORTS[vp], colorScheme: f.scheme === 'light' ? 'light' : 'dark' });
    // the running console's own pages open signed in (the token stays on this machine, in this throwaway browser)
    const consoleUrl = process.env.AXF_CONSOLE_URL, token = process.env.AXF_TOKEN;
    if (consoleUrl && token && (() => { try { return new URL(url).origin === new URL(consoleUrl).origin; } catch { return false; } })()) await ctx.addInitScript((t) => { try { localStorage.setItem('axf-console:token', t); } catch { /* blocked */ } }, token);
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForTimeout(Number(f.settle) || 1500);
    const capture = typeof f.capture === 'string' ? f.capture : 'main';
    if (f.scroll !== undefined && f.scroll !== true) { await scrollPane(page, f.scroll === 'bottom' ? 'bottom' : Number(f.scroll), capture); await page.waitForTimeout(300); }
    const r = await capturePane(page, { path: out, capture, full: !!f.full });
    console.log(`${out}  ${r.pane} ${r.mode} ${Math.round(r.width)}x${Math.round(r.height)} at scroll ${Math.round(r.scrollTop)}${r.truncated ? ' (truncated: taller than one image)' : ''}`);
  } finally { await browser.close(); }
  if (typeof f.name === 'string') {
    const rest = argv.filter((v, i) => v !== url && v !== '--full' && !CAPTURE_ONLY.includes(v) && !CAPTURE_ONLY.includes(argv[i - 1]));
    await main([out, ...rest]);
  }
}

/** The check page: a shell (header + sidebar) around a main pane whose content is 100px bands, each its own colour. */
const BANDS = 40, BAND_PX = 100, HEAD_PX = 56, NAV_PX = 72;
const bandColour = (i) => [(i * 37) % 256, (i * 91 + 60) % 256, (i * 53 + 120) % 256];
const SHELL = [255, 0, 255];
const checkPage = (kind) => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>
html,body{margin:0;${kind === 'pane' ? 'height:100%;overflow:hidden' : ''}}
.shell{${kind === 'pane' ? `display:grid;grid-template:"head head" ${HEAD_PX}px "nav main" 1fr / ${NAV_PX}px 1fr;height:100vh` : ''}}
.head{grid-area:head;height:${HEAD_PX}px;background:rgb(${SHELL})}.nav{grid-area:nav;background:rgb(${SHELL})}
.fx-main{grid-area:main;${kind === 'pane' ? 'overflow:auto;min-height:0' : ''}}
.band{height:${BAND_PX}px}</style></head><body><div class="shell">
<div class="head"></div>${kind === 'pane' ? '<div class="nav"></div>' : ''}
<main class="fx-main">${Array.from({ length: BANDS }, (_, i) => `<div class="band" style="background:rgb(${bandColour(i)})"></div>`).join('')}</main>
</div></body></html>`;

/**
 * check-capture: a tall test page scrolled part-way, in both layouts (the console's: a pane that scrolls inside a shell;
 * and a plain document that scrolls), at desktop and phone size. The capture must show the pane at its scroll position
 * with no shell in it, `full` must show every band, and the scroll position must be where it was afterwards.
 */
export async function checkCapture() {
  const playwright = await loadPlaywright();
  if (!playwright) { console.error('check-capture: playwright not found (npm i -D playwright, or set PLAYWRIGHT_DIR)'); return 2; }
  const browser = await playwright.chromium.launch();
  const fails = [], dir = mkdtempSync(join(tmpdir(), 'axf-shot-check-'));
  let n = 0;
  const ok = (cond, what) => { n++; if (!cond) fails.push(what); };
  try {
    const reader = await (await browser.newContext()).newPage();
    /** The PNG's size in device pixels, and the colour at each of `points` ([fraction of the width, y in device px; negative = from the bottom]). */
    const read = (buffer, points) => reader.evaluate(async ({ b64, pts }) => {
      const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      return { width: c.width, height: c.height, px: pts.map(([fx, py]) => Array.from(g.getImageData(Math.min(c.width - 1, Math.floor(fx * c.width)), Math.min(c.height - 1, Math.max(0, py < 0 ? c.height + py : py)), 1, 1).data.slice(0, 3))) };
    }, { b64: buffer.toString('base64'), pts: points });
    const same = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 2);
    const SCROLL = 1250; // part-way: half a band into band 12
    for (const vp of ['desktop', 'phone']) {
      for (const kind of ['pane', 'document']) {
        const tag = `${kind}/${vp}`;
        const ctx = await browser.newContext({ ...VIEWPORTS[vp] });
        const page = await ctx.newPage();
        await page.setContent(checkPage(kind));
        const dpr = VIEWPORTS[vp].deviceScaleFactor, { width: vw, height: vh } = VIEWPORTS[vp].viewport;
        const reached = await scrollPane(page, SCROLL);
        ok(reached === SCROLL, `${tag}: the test page scrolled to ${reached}, not ${SCROLL}`);
        // the first content pixel in view: in a document that scrolls, the header is above the bands and scrolls with them
        const offset = kind === 'pane' ? SCROLL : SCROLL - HEAD_PX;
        const bandAt = (y) => bandColour(Math.floor(y / BAND_PX));
        const paneW = kind === 'pane' ? vw - NAV_PX : vw, paneH = kind === 'pane' ? vh - HEAD_PX : vh;

        const view = await capturePane(page, { path: join(dir, `${kind}-${vp}-view.png`) });
        const v = await read(view.buffer, [[0.01, 1], [0.5, 1], [0.99, 1], [0.5, -2]]);
        ok(v.width === paneW * dpr && v.height === paneH * dpr, `${tag}: view capture is ${v.width}x${v.height}, expected the pane ${paneW * dpr}x${paneH * dpr}`);
        ok(v.px.slice(0, 3).every((p) => same(p, bandAt(offset))), `${tag}: the top of the capture is rgb(${v.px[1]}), expected the band at scroll ${SCROLL} rgb(${bandAt(offset)}) (the top of the page is rgb(${bandColour(0)}), the shell rgb(${SHELL}))`);
        ok(same(v.px[3], bandAt(offset + paneH - 1)), `${tag}: the bottom of the capture is rgb(${v.px[3]}), expected rgb(${bandAt(offset + paneH - 1)})`);
        ok(view.scrollTop === SCROLL && view.mode === 'view' && view.pane.includes('fx-main'), `${tag}: reported pane ${view.pane}, mode ${view.mode}, scroll ${view.scrollTop}`);

        const whole = await capturePane(page, { path: join(dir, `${kind}-${vp}-full.png`), full: true });
        const w = await read(whole.buffer, [[0.01, 1], [0.99, 1], [0.5, SCROLL * dpr + 2], [0.5, -2]]);
        ok(w.width === paneW * dpr && w.height === BANDS * BAND_PX * dpr, `${tag}: full capture is ${w.width}x${w.height}, expected ${paneW * dpr}x${BANDS * BAND_PX * dpr}`);
        ok(same(w.px[0], bandColour(0)) && same(w.px[1], bandColour(0)), `${tag}: full capture starts with rgb(${w.px[0]}), expected the first band rgb(${bandColour(0)})`);
        ok(same(w.px[2], bandAt(SCROLL)), `${tag}: full capture at ${SCROLL}px is rgb(${w.px[2]}), expected rgb(${bandAt(SCROLL)})`);
        ok(same(w.px[3], bandColour(BANDS - 1)), `${tag}: full capture ends with rgb(${w.px[3]}), expected the last band rgb(${bandColour(BANDS - 1)})`);
        ok(!whole.truncated, `${tag}: full capture reported truncated`);
        const after = await page.evaluate(() => ({ top: document.querySelector('.fx-main').scrollTop || window.scrollY, vh: window.innerHeight, marked: document.querySelector('.fx-main').getAttributeNames().some((a) => a.startsWith('data-axf-shot')) }));
        ok(after.top === SCROLL && after.vh === vh && !after.marked, `${tag}: after a full capture the scroll is ${after.top} and the viewport ${after.vh} high, expected ${SCROLL} and ${vh}`);

        // capture: 'page' is still the whole viewport, shell included
        const all = await capturePane(page, { capture: 'page' });
        const a = await read(all.buffer, [[0.5, 1]]);
        ok(a.width === vw * dpr && a.height === vh * dpr, `${tag}: page capture is ${a.width}x${a.height}, expected the viewport ${vw * dpr}x${vh * dpr}`);
        if (kind === 'pane') ok(same(a.px[0], SHELL), `${tag}: page capture should start with the shell, got rgb(${a.px[0]})`);
        await ctx.close();
      }
    }
  } finally { await browser.close(); rmSync(dir, { recursive: true, force: true }); }
  if (fails.length) { console.error(`check-capture: ${fails.length} of ${n} failed\n  ${fails.join('\n  ')}`); return 1; }
  console.log(`check-capture: ok (${n} checks: main pane at its scroll position, full content height, scroll restored; pane and document layouts, desktop and phone)`);
  return 0;
}

export async function main(argv = process.argv.slice(2)) {
  if (argv[0] === 'capture') return captureCommand(argv.slice(1));
  if (argv[0] === 'check-capture') { process.exitCode = await checkCapture(); return; }
  const owner = findShots();
  if (!owner) { console.error('shot: no console plugin provides ui-screenshots@1 here (UI Review removed?); nothing saved'); process.exitCode = 1; return; }
  const mod = await import(pathToFileURL(join(owner, 'shots.mjs')).href);
  await mod.main(argv);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`shot: ${e.message}`); process.exit(2); });
}
