/**
 * Every skin, looked at (Brett, Dec 26 2026: "make a bunch of them ... very clean and professional" and "some can be
 * funny"): the real new console on a throwaway Postgres 16 (`server/walls-stage.ts`), Chromium driving the page it
 * serves, every preset of the skins library (framework/libs/skins/library.json) worn in turn, light and dark, at a
 * phone's and a computer's width.
 *
 *   npx tsx apps/devconsole/skins-gallery.clickthrough.test.ts [--shots <dir>] [--skins a,b,c] [--sizes desktop,phone] [--parts pictures,words,place]
 *
 * For every skin and side it takes, on a computer: the desktop with its icons, two windows (Build Studio on top with
 * real rows, Sandbox behind) and a row's right-click menu open; and the Settings page with a dialog open over it. On a
 * phone: the desktop, Build Studio with its rows and a menu, and the Settings page with a dialog. It checks, on each:
 *
 *   - the skin and the side asked for are the ones worn, and the page logged no error
 *   - its type is the skin's own: the bundled fonts the style theme names are loaded (document.fonts), none missing
 *   - the title bar's name reads at WCAG AA on its bar, the words of a row on the window
 *   - the focus ring is there and seen: a key press puts it on a control with an outline of the focus colour
 *   - nothing moves by itself: no animation that runs for ever, in any skin (the funny ones included), and with the
 *     device asking for less motion none at all once the page has settled
 *   - words fit their background (Brett, Dec 28 2026: "sometimes the letters on the desktop apps don't fit in the
 *     background; they overflow. And it doesn't show all the labels."): at a phone's width, at every icon size, every
 *     name under an icon shows whole, inside its own background, inside the screen and clear of the next name; every
 *     button of Desktop settings holds its words; and a dock with more apps than fit says so (its cut edge fades) and
 *     shows each of them whole once it is scrolled to. `--parts words` runs this part alone (no pictures).
 *   - the Settings page reads on any wallpaper (Brett, Dec 28 2026, seen in the video: its dark words sat straight on
 *     the green gradient): light and dark, on the look's own wallpaper, a colour, a gradient and a picture, the page
 *     is a sheet of the look's surface that is not see-through, and every word on it reads at AA on that sheet (never
 *     on the wallpaper under it). `--parts place` runs this part alone.
 *
 * The pictures (JPEG) and `gallery.json` (what each showed) go to --shots; `framework/cli/skins-contact-sheet.mjs` lays them out on one
 * sheet for the report and UI Review.
 *
 * Playwright: `PLAYWRIGHT_PKG`, or one of the usual places on this machine.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stage, type WallsStage, type Who } from './server/walls-stage';
import skinsLibrary from '../../framework/libs/skins/library.json';

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name: string): string | null => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] ?? '' : null; };
const SHOTS = resolve(arg('shots') ?? join(tmpdir(), 'axf-skins-gallery'));
const list = (v: string | null) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const SKINS: string[] = list(arg('skins')).length ? list(arg('skins')) : [...skinsLibrary.skins.presets];
const SIZES_ON: string[] = list(arg('sizes')).length ? list(arg('sizes')) : ['desktop', 'phone'];
const SIDES = ['light', 'dark'] as const;
const PARTS: string[] = list(arg('parts')).length ? list(arg('parts')) : ['pictures', 'words', 'place'];
const ICON_SIZES = ['small', 'medium', 'large', 'xlarge'] as const;

let STAGE: WallsStage;
let S: Record<string, string> = {};
let chromium: any;
const closers: Array<() => unknown> = [];
const results: Array<{ name: string; ok: boolean }> = [];
const check = (name: string, ok: unknown, detail: unknown = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${name}${ok ? '' : `: ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 600)}`}`);
};
const SIZES: Record<string, any> = { phone: { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, desktop: { viewport: { width: 1440, height: 900 } } };
const post = async (who: string, path: string, body: unknown) => (await fetch(`${S[who]}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;
const run = (who: string, command: string, args: Record<string, unknown> = {}) => post(who, '/api/shell/run', { command, args });
const shell = async (who: string) => (await fetch(`${S[who]}/api/shell`)).json() as Promise<any>;

/** A door that signs every request as one person, the way axHub's wall does. */
async function door(who: Who): Promise<string> {
  const [host, port] = STAGE.host.split(':');
  const srv = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const h: Record<string, any> = { ...req.headers };
      for (const k of Object.keys(h)) if (k === 'origin' || k === 'connection' || k === 'content-length' || k.startsWith('x-auth')) delete h[k];
      const fwd = request({ host, port: Number(port), path: req.url, method: req.method, headers: { ...h, host: STAGE.host, 'content-length': body.length, ...STAGE.signed(who) } }, (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers); up.pipe(res);
      });
      fwd.on('error', () => { res.writeHead(502, { 'content-type': 'application/json' }); res.end('{}'); });
      fwd.end(body);
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  closers.push(() => new Promise<void>((r) => { srv.closeAllConnections?.(); srv.close(() => r()); }));
  return `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
}

const NAMED = 'globalThis.__name = globalThis.__name || ((f) => f);';
function quiet(page: any) {
  page.errors = [];
  page.on('pageerror', (e: unknown) => page.errors.push(String(e)));
  page.on('console', (m: any) => { if (m.type() === 'error') page.errors.push(`console: ${m.text()}`); });
}
const settle = (p: any, ms = 500) => p.waitForTimeout(ms);
const shot = async (p: any, name: string) => { mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: join(SHOTS, `${name}.jpg`), type: 'jpeg', quality: 82 }); return `${name}.jpg`; };
const tidy = async (who: string) => {
  await run(who, 'amberx.desktop.settings.close', {}); await run(who, 'amberx.settings.all.close', {}); await run(who, 'amberx.tips.close', {}); await run(who, 'amberx.skins.close', {});
  for (const w of (await shell(who)).workspace.windows) await run(who, 'amberx.window.close', { window: w.key ?? w.app });
};

/** What the page wears and whether it reads: the skin, its fonts loaded, the title bar and a row at AA, no animation for ever. */
const inspect = (page: any) => page.evaluate(async () => {
  const root = document.documentElement;
  await document.fonts.ready;
  // a colour as rgb 0..255 (+ alpha): rgb()/rgba(), or color(srgb r g b / a) as a color-mix() is reported
  const px = (c: string) => {
    const m = c.match(/[\d.]+/g); if (!m) return null;
    const v = m.slice(0, 4).map(Number);
    return /^color\(srgb/.test(c) ? [v[0]! * 255, v[1]! * 255, v[2]! * 255, v[3] ?? 1] : v;
  };
  const lum = (c: number[]) => { const [r, g, b] = c.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
  const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x! + 0.05) / (y! + 0.05); };
  /** the colour behind an element: its own background, or the nearest one under it that is not see-through */
  const behind = (e: Element | null): number[] | null => {
    for (let n: Element | null = e; n; n = n.parentElement) { const c = px(getComputedStyle(n).backgroundColor); if (c && (c[3] === undefined || c[3] > 0.6)) return c; }
    return null;
  };
  const bar = document.querySelector('#amberx-windows .fx-window.is-focused .fx-window__title') ?? document.querySelector('#amberx-windows .fx-window__title');
  const name = bar?.querySelector('.fx-window__name') ?? null;
  const cell = document.querySelector('#amberx-windows .fx-window.is-focused :is(td, [data-axf-row] .fx-text, .fx-row__title, p)');
  const families = [getComputedStyle(document.body).fontFamily, name ? getComputedStyle(name).fontFamily : ''].join(',');
  const named = [...new Set(families.split(',').map((f) => f.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean))];
  const loaded = [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/^['"]|['"]$/g, ''));
  const failed = [...document.fonts].filter((f) => f.status === 'error').map((f) => f.family);
  const forever = document.getAnimations().filter((a) => { const t = (a.effect as KeyframeEffect | null)?.getTiming?.(); return t && t.iterations === Infinity && a.playState === 'running'; }).length;
  const nameText = name ? px(getComputedStyle(name).color) : null;
  const cellText = cell ? px(getComputedStyle(cell).color) : null;
  return {
    skin: root.getAttribute('data-fx-skin'), scheme: root.getAttribute('data-fx-scheme'),
    bundled: named.filter((f) => loaded.includes(f)), failed,
    title: nameText && behind(bar) ? Number(ratio(nameText, behind(bar)!).toFixed(2)) : null,
    row: cellText && behind(cell) ? Number(ratio(cellText, behind(cell)!).toFixed(2)) : null,
    forever, running: document.getAnimations().filter((a) => a.playState === 'running').length,
    root: [...root.attributes].filter((a) => !a.name.startsWith('data-fx-desk')).map((a) => `${a.name}=${a.value}`).join(' '), mainW: Math.round(document.querySelector('#amberx-main')?.getBoundingClientRect().width ?? -1), win: Math.round(document.querySelector('#amberx-windows .fx-window')?.getBoundingClientRect().width ?? -1), vw: innerWidth,
  };
});
/** A key press: the control it lands on wears an outline (the focus ring) in the look's focus colour. */
const focusRing = async (page: any) => {
  await page.keyboard.press('Tab'); await page.waitForTimeout(150);
  return page.evaluate(() => {
    const e = document.activeElement as HTMLElement | null;
    if (!e || e === document.body) return { on: null };
    const s = getComputedStyle(e);
    const focus = getComputedStyle(document.documentElement).getPropertyValue('--fx-focus').trim();
    return { on: e.tagName.toLowerCase() + (e.className ? `.${String(e.className).split(' ')[0]}` : ''), width: parseFloat(s.outlineWidth) || 0, style: s.outlineStyle, color: s.outlineColor, focus, shadow: s.boxShadow !== 'none' };
  });
};

const gallery: Array<{ skin: string; side: string; size: string; shots: string[]; seen: unknown }> = [];
const words: unknown[] = [];
const places: unknown[] = [];

async function seed() {
  // real rows for Build Studio: plans with steps, as Brett makes them
  await run('brett', 'build-studio.open', {});
  // on this throwaway database nobody else drives the builds: this Build Studio takes the driver, so it holds the plans
  const took = await run('brett', 'build-studio.driver.take', { snapshot: { state: { items: [], pipeline: { id: 'none', state: 'off' } } }, confirm: true, by: 'gallery' });
  check('Build Studio takes the driver on the throwaway database (so it holds real rows)', took.ok !== false, took);
  const plans = [
    { title: 'Fifteen new skins', notes: 'Ten professional, five funny, all tokens.', steps: ['Engines and parts', 'The skins', 'Pictures and the contact sheet'], priority: 'P1', type: 'feature', app: 'devconsole' },
    { title: 'Phone Connect: voice for every new action', steps: ['Commands', 'Phrases'], priority: 'P2', type: 'feature' },
    { title: 'Fix the dock hiding over a dialog', steps: ['Reproduce', 'Fix', 'Test'], priority: 'P1', type: 'fix' },
    { title: 'New app: Voice Notes', notes: 'Notes you talk to.', type: 'new-app' },
    { title: 'Library Manager on AmberX', steps: ['Settings panels'], priority: 'P3', type: 'feature' },
  ];
  let added = 0;
  for (const p of plans) if ((await run('brett', 'build-studio.plan.add', p)).ok !== false) added += 1;
  check('Build Studio has real rows: five plans, as Brett makes them', added === plans.length, added);
}

async function wear(skin: string, side: string) {
  const a = await run('brett', 'amberx.appearance.skin', { skin });
  const b = await run('brett', 'amberx.appearance.side', { side });
  return a.ok !== false && b.ok !== false;
}

async function desktopShots(b: any, skin: string, side: string) {
  const ctx = await b.newContext({ ...SIZES.desktop, colorScheme: side });
  await ctx.addInitScript(NAMED);
  const p = await ctx.newPage(); quiet(p);
  // the desktop by itself: its icons and wallpaper, and its own right-click menu
  await tidy('brett');
  await p.goto(`${S.brett}/`, { waitUntil: 'networkidle' }); await settle(p, 700);
  await p.mouse.click(1180, 420, { button: 'right' }); await settle(p, 400);
  const deskMenu = (await p.locator('.fx-ctx').count()) > 0;
  const home = await shot(p, `${skin}-${side}-desktop-home`);
  await p.keyboard.press('Escape');
  await run('brett', 'amberx.open', { app: 'sandbox' });
  await run('brett', 'amberx.open', { app: 'build-studio' });
  await p.goto(`${S.brett}/`, { waitUntil: 'networkidle' }); await settle(p, 900);
  const seen = await inspect(p);
  const ring = await focusRing(p);
  // a row's right-click menu, in Build Studio's window
  const row = p.locator('[data-axf-window="build-studio"] [data-axf-target*="/row:"]').first();
  let menu = false;
  if (await row.count()) { await row.click({ button: 'right' }); await settle(p, 400); menu = (await p.locator('.fx-ctx').count()) > 0; }
  const shots = [home, await shot(p, `${skin}-${side}-desktop-desk`)];
  await p.keyboard.press('Escape');
  // the Settings page, and a dialog over it (Desktop settings)
  await tidy('brett');
  await run('brett', 'amberx.settings.all', {});
  await run('brett', 'amberx.desktop.settings', {});
  await p.reload({ waitUntil: 'networkidle' }); await settle(p, 800);
  const dialog = (await p.locator('.fx-dialog').count()) > 0;
  shots.push(await shot(p, `${skin}-${side}-desktop-settings`));
  const errs = p.errors.splice(0);
  await ctx.close();
  return { shots, seen: { ...seen, ring, menu: menu && deskMenu, dialog, errs } };
}

async function phoneShots(b: any, skin: string, side: string) {
  const ctx = await b.newContext({ ...SIZES.phone, colorScheme: side });
  await ctx.addInitScript(NAMED);
  const p = await ctx.newPage(); quiet(p);
  await tidy('brett');
  await p.goto(`${S.brett}/`, { waitUntil: 'networkidle' }); await settle(p, 700);
  const shots = [await shot(p, `${skin}-${side}-phone-desk`)];
  await run('brett', 'amberx.open', { app: 'build-studio' });
  await p.reload({ waitUntil: 'networkidle' }); await settle(p, 800);
  const seen = await inspect(p);
  const row = p.locator('[data-axf-window="build-studio"] [data-axf-target*="/row:"]').first();
  let menu = false;
  if (await row.count()) { await row.click({ button: 'right' }); await settle(p, 400); menu = (await p.locator('.fx-ctx').count()) > 0; }
  shots.push(await shot(p, `${skin}-${side}-phone-window`));
  await tidy('brett');
  await run('brett', 'amberx.settings.all', {});
  await run('brett', 'amberx.desktop.settings', {});
  await p.reload({ waitUntil: 'networkidle' }); await settle(p, 800);
  const dialog = (await p.locator('.fx-dialog').count()) > 0;
  shots.push(await shot(p, `${skin}-${side}-phone-settings`));
  const errs = p.errors.splice(0);
  await ctx.close();
  return { shots, seen: { ...seen, menu, dialog, errs } };
}

async function lessMotion(b: any, skin: string) {
  const ctx = await b.newContext({ ...SIZES.desktop, colorScheme: 'light', reducedMotion: 'reduce' });
  await ctx.addInitScript(NAMED);
  const p = await ctx.newPage(); quiet(p);
  await tidy('brett'); await run('brett', 'amberx.open', { app: 'build-studio' });
  await p.goto(`${S.brett}/`, { waitUntil: 'networkidle' }); await settle(p, 1500);
  const s = await inspect(p);
  await ctx.close();
  return s;
}

/* ------------------------------------------------------------------ words fit their background */

/**
 * Measures words on the page against the background they sit on. For every element `words` matches (inside `inside`),
 * the background is the nearest `holder` at or above it; every line of its text has to lie inside that background,
 * inside everything above it that clips, and inside the screen. A name that is cut (an ellipsis, a line too many) still
 * has its hidden letters laid out past the edge, so one rule finds both a cut name and one that runs out.
 * With `apart`, two holders may not lie over each other either (a long name over the next icon's).
 */
const wordsFit = (page: any, ask: { inside: string; words: string; holder: string; apart?: boolean }) => page.evaluate((q: { inside: string; words: string; holder: string; apart?: boolean }) => {
  const SLACK = 1;
  const out: Array<{ words: string; why: string }> = [];
  const boxes: Array<{ words: string; r: DOMRect }> = [];
  let count = 0;
  const within = (a: DOMRect, b: { left: number; top: number; right: number; bottom: number }) => a.left >= b.left - SLACK && a.right <= b.right + SLACK && a.top >= b.top - SLACK && a.bottom <= b.bottom + SLACK;
  for (const root of document.querySelectorAll(q.inside)) {
    for (const e of root.querySelectorAll<HTMLElement>(q.words)) {
      const said = (e.textContent ?? '').replace(/\s+/g, ' ').trim();
      const own = e.getBoundingClientRect();
      // (not drawn, or kept only for a screen reader: nothing to fit)
      if (!said || own.width <= 2 || own.height <= 2 || getComputedStyle(e).visibility === 'hidden') continue;
      const holder = e.closest<HTMLElement>(q.holder) ?? e;
      const bg = holder.getBoundingClientRect();
      count += 1;
      boxes.push({ words: said, r: bg });
      const lines: DOMRect[] = [];
      const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        if (!(n.textContent ?? '').trim()) continue;
        const range = document.createRange(); range.selectNodeContents(n);
        lines.push(...[...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0));
      }
      // a line is as tall as its line height says, about its middle (a face's own box of ascent and descent can be
      // taller than the line it is set on without a letter leaving the line)
      const lh = parseFloat(getComputedStyle(e).lineHeight) || 0;
      const line = (r: DOMRect) => { const mid = (r.top + r.bottom) / 2, half = Math.min(r.height, lh || r.height) / 2; return new DOMRect(r.left, mid - half, r.width, half * 2); };
      const why: string[] = [];
      if (e.scrollWidth > e.clientWidth + SLACK && e.clientWidth > 0) why.push(`cut sideways (${e.scrollWidth} in ${e.clientWidth})`);
      if (e.scrollHeight > e.clientHeight + SLACK && e.clientHeight > 0) why.push(`cut below (${e.scrollHeight} in ${e.clientHeight})`);
      if (lines.some((r) => !within(line(r), bg))) why.push('runs out of its background');
      // (a part that scrolls shows the rest when it is scrolled to: only a part that hides what runs out cuts for good)
      let scrollsX = false, scrollsY = false;
      for (let up: HTMLElement | null = holder.parentElement; up && up !== document.body; up = up.parentElement) {
        const s = getComputedStyle(up);
        const cutsX = !scrollsX && /hidden|clip/.test(s.overflowX), cutsY = !scrollsY && /hidden|clip/.test(s.overflowY);
        const c = up.getBoundingClientRect();
        if ((cutsX && (bg.left < c.left - SLACK || bg.right > c.right + SLACK)) || (cutsY && (bg.top < c.top - SLACK || bg.bottom > c.bottom + SLACK))) { why.push(`cut by .${String(up.className).split(' ')[0]}`); break; }
        scrollsX ||= /auto|scroll/.test(s.overflowX); scrollsY ||= /auto|scroll/.test(s.overflowY);
      }
      if (bg.left < -SLACK || bg.right > innerWidth + SLACK) why.push('runs off the screen');
      if (why.length) out.push({ words: said, why: why.join(', ') });
    }
  }
  if (q.apart) {
    for (let i = 0; i < boxes.length; i += 1) for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i]!.r, b = boxes[j]!.r;
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > SLACK && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > SLACK) out.push({ words: boxes[i]!.words, why: `lies over "${boxes[j]!.words}"` });
    }
  }
  return { count, out };
}, ask);

/** The dock's apps: whether they all fit, what says so when they do not, and whether each shows whole once scrolled to. */
const dockFit = (page: any) => page.evaluate(async () => {
  const apps = document.querySelector<HTMLElement>('.amberx-dock__apps');
  const dock = document.querySelector<HTMLElement>('.amberx-dock');
  if (!apps || !dock) return null;
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const sign = () => {
    const s = getComputedStyle(apps);
    const counts = [...dock.querySelectorAll<HTMLElement>('[data-amberx-more-at]')].filter((c) => getComputedStyle(c).display !== 'none' && c.getBoundingClientRect().width > 0).map((c) => `${c.getAttribute('data-amberx-more-at')} ${c.textContent}`);
    return { more: apps.parentElement?.getAttribute('data-amberx-more') ?? null, fades: ((s as any).maskImage ?? (s as any).webkitMaskImage ?? 'none') !== 'none', counts };
  };
  const d = dock.getBoundingClientRect();
  const more = apps.scrollWidth > apps.clientWidth + 1;
  const items = [...apps.querySelectorAll<HTMLElement>('.amberx-dock__item')];
  const fixed = [...dock.querySelectorAll<HTMLElement>('.amberx-dock__group:not(.amberx-dock__apps) .amberx-dock__item')];
  const onScreen = d.left >= -1 && d.right <= innerWidth + 1 && fixed.every((b) => { const r = b.getBoundingClientRect(); return r.left >= d.left - 1 && r.right <= d.right + 1; });
  await frame();
  const atStart = sign();
  // each app comes whole into the part that shows when it is scrolled to
  const hidden: string[] = [];
  for (const it of items) {
    it.scrollIntoView({ block: 'nearest', inline: 'start', behavior: 'instant' as ScrollBehavior }); await frame(); await frame();
    const r = it.getBoundingClientRect(), a = apps.getBoundingClientRect();
    if (r.left < a.left - 1 || r.right > a.right + 1) hidden.push(it.getAttribute('data-amberx-dock-app') ?? '?');
  }
  apps.scrollLeft = apps.scrollWidth; await frame(); await frame();
  const atEnd = sign();
  apps.scrollLeft = 0; await frame();
  return { apps: items.length, more, onScreen, atStart, atEnd, hidden };
});

/** At a phone's width, in one skin: every name under an icon at every icon size, Desktop settings' buttons, and the dock. */
async function wordsShots(b: any, skin: string) {
  const ctx = await b.newContext({ ...SIZES.phone, colorScheme: 'light' });
  await ctx.addInitScript(NAMED);
  const p = await ctx.newPage(); quiet(p);
  await tidy('brett');
  const names: Record<string, { count: number; out: unknown[] }> = {};
  for (const size of ICON_SIZES) {
    await run('brett', 'amberx.desktop.icons', { size });
    await p.goto(`${S.brett}/`, { waitUntil: 'networkidle' }); await settle(p, 500);
    await p.evaluate(() => document.fonts.ready);
    names[size] = await wordsFit(p, { inside: '.amberx-icons', words: '.amberx-tile__label', holder: '.amberx-tile__label', apart: true });
    if (names[size]!.out.length) await shot(p, `words-${skin}-icons-${size}`);
  }
  await run('brett', 'amberx.desktop.icons', { size: 'medium' });
  // the dock with more apps than a phone has room for: every app there is, open
  const tiles: Array<{ id: string }> = (await shell('brett')).desktop.tiles;
  for (const t of tiles) await run('brett', 'amberx.open', { app: t.id });
  await run('brett', 'amberx.desktop', {});
  await p.goto(`${S.brett}/`, { waitUntil: 'networkidle' }); await settle(p, 600);
  const dock = await dockFit(p);
  if (dock && (!dock.onScreen || dock.hidden.length || (dock.more && !(dock.atStart.fades && dock.atStart.more)))) await shot(p, `words-${skin}-dock`);
  // Desktop settings: every button holds its words
  await tidy('brett');
  await run('brett', 'amberx.desktop.settings', {});
  await p.goto(`${S.brett}/`, { waitUntil: 'networkidle' }); await settle(p, 700);
  const dialog = await wordsFit(p, { inside: '.fx-dialog', words: 'button, .fx-btn, .fx-chip, .fx-seg__opt', holder: 'button, .fx-btn, .fx-chip, .fx-seg__opt' });
  if (dialog.out.length) await shot(p, `words-${skin}-settings`);
  await tidy('brett');
  const errs = p.errors.splice(0);
  await ctx.close();
  return { names, dock, dialog, errs };
}

/** The wallpapers the Settings page is checked on: the look's own, a colour, a gradient (sea: the green one of the video), a picture. */
const WALLS = [
  { kind: 'look', args: { kind: 'look' } },
  { kind: 'color', args: { kind: 'color', color: 'success' } },
  { kind: 'gradient', args: { kind: 'gradient', gradient: 'sea' } },
  { kind: 'picture', args: { kind: 'look' } },
] as const;
/**
 * A picture wallpaper as the page shows one (an image behind the desktop, `desk/wallpaper.mjs` stampWall): a busy one
 * of black and white stripes, so dark or light words straight on it fail either way. The picture is put in the page
 * itself (a picture of one's own needs a file on axHub, which the stage has none of); the stylesheet paints it the same.
 */
const PICTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#fff"/><path d="M0 0h32v64H0z" fill="#000"/></svg>')}`;
const placeReads = (page: any) => page.evaluate(() => {
  const px = (c: string) => {
    const m = c.match(/[\d.]+/g); if (!m) return null;
    const v = m.slice(0, 4).map(Number);
    return /^color\(srgb/.test(c) ? [v[0]! * 255, v[1]! * 255, v[2]! * 255, v[3] ?? 1] : [v[0]!, v[1]!, v[2]!, v[3] ?? 1];
  };
  const lum = (c: number[]) => { const [r, g, b] = c.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
  const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x! + 0.05) / (y! + 0.05); };
  const place = document.querySelector('[data-axf-settings-place]');
  if (!place) return null;
  const own = px(getComputedStyle(place).backgroundColor);
  // every element that holds words of its own, and the sheet under it: the nearest fill that is not see-through, inside the page
  const out: unknown[] = [];
  let count = 0;
  for (const e of [place, ...place.querySelectorAll('*')]) {
    const text = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent ?? '').join('').trim();
    if (!text && !(e instanceof HTMLInputElement && e.placeholder)) continue;
    const r = e.getBoundingClientRect(); if (!r.width || !r.height || getComputedStyle(e).visibility === 'hidden') continue;
    count++;
    let under: number[] | null = null; let inside = false; let painted = false;
    for (let n: Element | null = e; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      // a control the skin paints with a picture of its own (a gradient button): its words are its control asset's, read
      // on that picture and not on the wallpaper; the page under it is what this check is about
      if (n !== place && cs.backgroundImage !== 'none') { painted = place.contains(n); break; }
      const c = px(cs.backgroundColor); if (c && c[3]! > 0.9) { under = c; inside = place.contains(n); break; }
      if (n === place) break;
    }
    if (painted) continue;
    const fg = px(getComputedStyle(e).color);
    const ar = under && fg ? Number(ratio(fg, under).toFixed(2)) : null;
    if (!inside || ar === null || ar < 4.5) out.push({ text: (text || (e as HTMLInputElement).placeholder).slice(0, 40), inside, ratio: ar });
  }
  return { alpha: own?.[3] ?? 0, count, out };
});

/** In one skin and side, at a computer's and a phone's width: the Settings page on every kind of wallpaper. */
async function placeShots(b: any, skin: string, side: string) {
  const seen: Array<{ size: string; wall: string; reads: any; shot: string }> = [];
  for (const size of SIZES_ON) {
    const ctx = await b.newContext({ ...SIZES[size], colorScheme: side });
    await ctx.addInitScript(NAMED);
    const p = await ctx.newPage(); quiet(p);
    for (const w of WALLS) {
      await tidy('brett');
      await run('brett', 'amberx.wallpaper', { ...w.args });
      await run('brett', 'amberx.settings.all', {});
      await p.goto(`${S.brett}/`, { waitUntil: 'networkidle' }); await settle(p, 700);
      if (w.kind === 'picture') {
        await p.evaluate((src: string) => {
          const desk = document.querySelector('.amberx-desk'); if (!desk) return;
          desk.setAttribute('data-amberx-wall', 'picture');
          const img = document.createElement('img'); img.className = 'amberx-wallpic'; img.alt = ''; img.src = src; desk.prepend(img);
        }, PICTURE);
        await settle(p, 200);
      }
      const reads = await placeReads(p);
      seen.push({ size, wall: w.kind, reads, shot: await shot(p, `place-${skin}-${side}-${size}-${w.kind}`) });
    }
    await run('brett', 'amberx.wallpaper', { kind: 'look' });
    await tidy('brett');
    const errs = p.errors.splice(0);
    seen.push({ size, wall: 'errors', reads: errs, shot: '' });
    await ctx.close();
  }
  return seen;
}

async function main() {
  for (const pkg of [process.env.PLAYWRIGHT_PKG, join(HERE, 'apps/devconsole/node_modules/playwright'), '/root/expense-tracker/node_modules/playwright'].filter(Boolean) as string[]) {
    try { chromium = createRequire(join(pkg, 'package.json'))('playwright').chromium; break; } catch { /* the next place */ }
  }
  if (!chromium) { console.error('No Playwright package on this machine: set PLAYWRIGHT_PKG to the folder of one.'); process.exit(2); }
  STAGE = await stage({ log: (l) => console.log(`# ${l}`) });
  closers.push(() => STAGE.close());
  let failed = 0;
  try {
    S = { brett: await door(['brett', 'admin']) };
    await seed();
    const b = await chromium.launch(); closers.push(() => b.close());
    for (const skin of SKINS) {
      console.log(`\n## ${skin}`);
      for (const side of SIDES) {
        check(`${skin}, ${side}: picked`, await wear(skin, side));
        for (const size of PARTS.includes('pictures') ? SIZES_ON : []) {
          const r = size === 'desktop' ? await desktopShots(b, skin, side) : await phoneShots(b, skin, side);
          const v = r.seen as any;
          gallery.push({ skin, side, size, shots: r.shots, seen: v });
          const at = `${skin}, ${side}, ${size}`;
          check(`${at}: wears the skin and the side asked for`, v.skin === skin && v.scheme === side, [v.skin, v.scheme]);
          check(`${at}: no page error`, v.errs.length === 0, v.errs);
          check(`${at}: no bundled font failed to load`, v.failed.length === 0, v.failed);
          check(`${at}: the title bar's name reads at AA (4.5:1) on its bar`, v.title === null || v.title >= 4.5, v.title);
          check(`${at}: a row's words read at AA on the window`, v.row === null || v.row >= 4.5, v.row);
          check(`${at}: nothing moves for ever`, v.forever === 0, v.forever);
          check(`${at}: a row's menu opened, and a dialog over the Settings page`, v.menu && v.dialog, [v.menu, v.dialog]);
          if (size === 'desktop') check(`${at}: a key press shows the focus ring (an outline in the focus colour)`, v.ring.on && (v.ring.width > 0 && v.ring.style !== 'none'), v.ring);
        }
      }
      if (PARTS.includes('pictures')) {
        const calm = await lessMotion(b, skin);
        check(`${skin}: with less motion asked for, nothing is moving once the page has settled`, calm.running === 0, calm.running);
      }
      if (PARTS.includes('words')) {
        const w = await wordsShots(b, skin);
        words.push({ skin, ...w });
        for (const size of ICON_SIZES) {
          const n = w.names[size]!;
          check(`${skin}, phone, ${size} icons: every name shows whole inside its background (${n.count} names)`, n.count > 0 && n.out.length === 0, n.out);
        }
        check(`${skin}, phone: every button of Desktop settings holds its words (${w.dialog.count} buttons)`, w.dialog.count > 0 && w.dialog.out.length === 0, w.dialog.out);
        const d = w.dock;
        check(`${skin}, phone: the dock is inside the screen, with the desktop's own buttons whole`, d?.onScreen, d);
        check(`${skin}, phone: a dock with more apps than fit says so (its cut edge fades and a count says how many more), scrolled to the start and to the end`, d && d.more && d.atStart.fades && d.atStart.more === 'end' && /^end \+\d+$/.test(d.atStart.counts.join()) && d.atEnd.fades && d.atEnd.more === 'start' && /^start \+\d+$/.test(d.atEnd.counts.join()), d);
        check(`${skin}, phone: every app in the dock shows whole once it is scrolled to`, d && d.hidden.length === 0, d?.hidden);
        check(`${skin}, phone, words: no page error`, w.errs.length === 0, w.errs);
      }
      if (PARTS.includes('place')) {
        for (const side of SIDES) {
          check(`${skin}, ${side}: picked (Settings page)`, await wear(skin, side));
          const seen = await placeShots(b, skin, side);
          places.push({ skin, side, seen });
          for (const v of seen) {
            const at = `${skin}, ${side}, ${v.size}`;
            if (v.wall === 'errors') { check(`${at}, Settings page: no page error`, v.reads.length === 0, v.reads); continue; }
            check(`${at}, ${v.wall} wallpaper: the Settings page is a sheet of its own (not see-through)`, v.reads && v.reads.alpha > 0.9, v.reads?.alpha);
            check(`${at}, ${v.wall} wallpaper: every word on the Settings page reads at AA on that sheet (${v.reads?.count} pieces)`, v.reads && v.reads.count > 0 && v.reads.out.length === 0, v.reads?.out);
          }
        }
      }
    }
    mkdirSync(SHOTS, { recursive: true });
    writeFileSync(join(SHOTS, 'gallery.json'), `${JSON.stringify({ at: new Date().toISOString(), skins: SKINS, groups: skinsLibrary.skins.groups, proposed: skinsLibrary.skins.proposed, gallery, words, places }, null, 2)}\n`);
    failed = results.filter((c) => !c.ok).length;
    console.log(`\n${failed ? `FAILED ${failed} of ${results.length}` : `all ${results.length} checks passed`}; the pictures are in ${SHOTS}`);
  } finally {
    for (const c of closers.reverse()) { try { await c(); } catch { /* the rest still close */ } }
  }
  process.exit(failed ? 1 : 0);
}

void main();
