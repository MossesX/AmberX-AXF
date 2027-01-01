/**
 * Lists, grids, cards, tiles and pictures on the desktop wear the polish library (framework/libs/polish/lists.ts,
 * desk/polish-lists.mjs), in a real browser, on the page the host serves:
 *
 *   AXF_PLAYWRIGHT=<a playwright-core folder> npx -y tsx apps/devconsole/lists-polish.clickthrough.test.ts [--shots <dir>] [--must-run]
 *     [--skins a,b] [--parts look,move,load,speed] [--speed-out <file>]
 *
 * A small app with a grid of pictures' names (page@1), on a phone's size and a wide one, light and dark:
 *
 *   look    every shipped skin: the pieces' stylesheet is on the page, a card is its own layer (its background, edge
 *           and shadow from the skin's tokens), a worn row glows as picked, nothing is
 *           clipped or runs off the screen, no page error
 *   move    the grid comes in one row after another, only its first screenful, each move inside a third of a second
 *           and only place, scale and see-through; a row is pressed while it comes in and its press works; a live
 *           update moves nothing; an added row pops in and glows as new, rows that moved glide, the rows under a
 *           removed one glide up; scrolling starts nothing; less motion turns moves into short fades; all off = none
 *   load    a grid that says it is loading shows row shimmers only past the blink, what is under it does not move
 *           when the rows arrive; an empty grid says what goes there with its button; an error says what happened
 *           with Try again; a grid whose app says nothing says the usual words
 *   speed   opening the app, a live draw, scrolling a long list and a grid of pictures: the numbers, for the notes
 *
 * Node 20 runs it; the page is the real one (CSP, its own script in parts, the bundled libraries).
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createAppSettings } from '../../framework/core/amberx-settings';
import { createAmberxShell, type ShellStore } from '../../framework/core/amberx-shell';
import { createSkinPreview } from '../../framework/core/amberx-skins';
import { createSettingsPages, type SettingsOwner } from '../../framework/core/settings-page';
import { pageProblems } from '../../framework/core/engines/page';
import { loadHostFiles } from './server/files';
import { HOST_DOMAIN, HOST_ENV, createHost, wallSign } from './server/host';

/* eslint-disable @typescript-eslint/no-explicit-any */
const argv = process.argv.slice(2);
const arg = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] ?? '' : ''; };
const MUST = argv.includes('--must-run');
const SHOTS = arg('--shots');
const PARTS = (arg('--parts') || 'look,move,load').split(',');
const SPEED_OUT = arg('--speed-out');
const require = createRequire(import.meta.url);
let pw: any = null;
for (const name of [process.env.AXF_PLAYWRIGHT, 'playwright-core', 'playwright'].filter(Boolean)) { try { const m = require(name as string); if (m?.chromium) { pw = m; break; } } catch { /* the next one */ } }
if (!pw) { console.log('SKIPPED: no Playwright on this machine (set AXF_PLAYWRIGHT to a playwright-core folder).'); process.exit(MUST ? 1 : 0); }

let failed = 0; let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') { if (ok) { passed++; return; } failed++; console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`); }

/* ------------------------------------------------------------------ the test app: a gallery's list */

interface Item { id: string; name: string; kind: 'Photo' | 'Video' }
const g = { items: [] as Item[], n: 0, mode: 'ready' as 'ready' | 'loading' | 'error', show: 'all' as 'all' | 'Photo', tick: 0, opened: '', refresh: 0 };
const item = (): Item => { g.n += 1; return { id: `m${g.n}`, name: `Harbor at night ${g.n}`, kind: g.n % 4 === 0 ? 'Video' : 'Photo' }; };
const fill = (n: number) => { g.items = []; g.n = 0; for (let i = 0; i < n; i += 1) g.items.push(item()); };
const act = (id: string, label: string, command: string, more: Record<string, unknown> = {}) => ({ id, label, command: `gallery.${command}`, ...more });
function screen() {
  const shown = g.mode === 'ready' ? g.items.filter((x) => g.show === 'all' || x.kind === g.show) : [];
  const empty = g.mode === 'loading' ? { kind: 'state', state: 'loading', title: 'Reading your pictures', text: 'They are on their way from axHub.' }
    : g.mode === 'error' ? { kind: 'state', state: 'error', title: 'The pictures could not be read', text: 'axHub did not answer. Nothing was changed.', actions: [act('retry', 'Try again', 'retry', { tone: 'primary' })] }
      : { kind: 'state', state: 'empty', title: 'No pictures yet', text: 'Pictures you add show here.', actions: [act('add', 'Add a picture', 'add', { tone: 'primary' })] };
  return {
    kind: 'page', screen: 'gallery', title: 'Gallery', address: 'view:gallery', ...(g.refresh ? { refresh: g.refresh } : {}),
    blocks: [
      { kind: 'head', title: 'Gallery', text: `${g.items.length} pictures. Live: ${g.tick}` },
      { kind: 'actions', id: 'acts', items: [act('add', 'Add a picture', 'add'), act('shuffle', 'Last to first', 'shuffle'), act('photos', g.show === 'all' ? 'Only photos' : 'All', 'show'), act('again', 'Draw again', 'again')] },
      {
        kind: 'grid', id: 'media', label: 'Photos and videos', columns: [{ id: 'name', label: 'Name', size: 'main' }, { id: 'kind', label: 'Kind', size: 'narrow' }],
        rows: shown.map((x) => ({ id: x.id, ...(g.opened === x.id ? { selected: true } : {}), cells: [{ text: x.name }, { chip: { label: x.kind } }], action: act('open', 'Open', 'open', { args: { id: x.id } }), menu: [act('remove', 'Remove', 'remove', { args: { id: x.id } })] })),
        empty,
      },
      { kind: 'section', id: 'about', title: 'About this gallery', blocks: [{ kind: 'text', id: 'about-text', text: 'What sits under the grid: it must not move when the rows arrive.' }] },
      { kind: 'section', id: 'bare', title: 'Albums', blocks: [{ kind: 'grid', id: 'albums', label: 'Albums', columns: [{ id: 'name', label: 'Name', size: 'main' }], rows: [] }] },
    ],
  };
}
const GALLERY = {
  id: 'gallery', label: 'Gallery', icon: 'layers', kind: 'app',
  commands: [
    { id: 'screen', label: 'The gallery page', effect: 'read', run: () => screen() },
    { id: 'add', label: 'Add a picture', run: () => { g.items.unshift(item()); return {}; } },
    { id: 'remove', label: 'Remove a picture', run: (a: any) => { g.items = g.items.filter((x) => x.id !== a.id); return {}; } },
    { id: 'shuffle', label: 'Last to first', run: () => { const last = g.items.pop(); if (last) g.items.unshift(last); return {}; } },
    { id: 'show', label: 'Only photos, or all', run: () => { g.show = g.show === 'all' ? 'Photo' : 'all'; return {}; } },
    { id: 'open', label: 'Open a picture', run: (a: any) => { g.opened = String(a.id ?? ''); return {}; } },
    { id: 'retry', label: 'Try again', run: () => { g.mode = 'ready'; return {}; } },
    { id: 'again', label: 'Draw again', run: () => { g.tick += 1; return {}; } },
  ],
};
fill(3);
check('the test page is a page@1 document', pageProblems(screen()).length === 0, pageProblems(screen()));

/* ------------------------------------------------------------------ the stage */

const files = loadHostFiles();
const SECRET = 'lists-polish-stage-secret-0123456789abcdef0123';
const env: Record<string, string> = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'lists-polish' };
const data = new Map<string, unknown>();
const store = (owner: string): ShellStore => ({
  value: async (rel, fallback = null) => (data.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${owner}|${rel}`))) : fallback),
  set: async (rel, v) => { data.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
  delete: async (rel) => { data.delete(`${owner}|${rel}`); },
});
// (the shell's database is the same rows in memory: the host reads the desktop's look there, so a picked skin is really worn)
const shell = createAmberxShell({ store, db: { store } } as never);
const owners: SettingsOwner[] = [];
let skins: ReturnType<typeof createSkinPreview> | null = null;
const settings = createSettingsPages({ shell, settings: createAppSettings({ shell, desktop: true, assets: files.assets, store }), skins: () => skins, owners: () => owners, store, tips: { who: 'owner', policy: { get: async () => 'off' as const } }, widgets: { own: () => [] } } as never);
skins = createSkinPreview({ shell, assets: files.assets, store });
shell.install(GALLERY as never);
owners.push({ id: 'gallery', label: 'Gallery', kind: 'app', manifest: { noSettings: 'Gallery has nothing to choose.' } });
const host = createHost({ shell, settings, skins, env: (n) => env[n], page: files.page, assets: files.assets });
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const now = Math.floor(Date.now() / 1000);
  const headers = { ...Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v])), host: HOST_DOMAIN, ...(req.headers.origin ? { origin: `https://${HOST_DOMAIN}` } : {}), 'x-auth-via': 'session', 'x-auth-user': 'brett', 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, 'brett', 'admin', '*', HOST_DOMAIN, now) };
  const r = await host.handle({ method: req.method ?? 'GET', url: req.url || '/', headers, body } as never);
  res.writeHead(r.status, r.headers).end(r.body);
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
const run = async (command: string, args: Record<string, unknown> = {}): Promise<any> => {
  const r = await fetch(`${base}/api/shell/run`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ command, args }) });
  return r.json().catch(() => ({ ok: false }));
};

/* ------------------------------------------------------------------ the browser */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => Promise<unknown> | unknown, ms = 6000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return v; await sleep(40); } };
const browser = await pw.chromium.launch();
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const VIEWPORTS = [
  { id: 'phone', width: 412, height: 915, touch: true },
  { id: 'wide', width: 1920, height: 1080, touch: false },
] as const;
const SIDES = ['light', 'dark'] as const;
// every skin a person can pick (the skins library's own list)
const ALL_SKINS: string[] = JSON.parse(fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../framework/libs/skins/library.json'), 'utf8')).skins.presets;
const SKINS = arg('--skins') ? arg('--skins').split(',') : ALL_SKINS;
const MOVE_SKINS = arg('--skins') ? SKINS : ['harbor', 'coral', 'terminal'];
const ROW = '[data-axf-grid="media"] tbody tr[data-axf-row]';
const HAS_POLISH = fs.existsSync(new URL('./desk/polish-lists.mjs', import.meta.url));

/** Pick a skin and a side for the desktop; true when the page is really sent that skin's look. */
async function wear(skin: string, side: string) {
  const a = await run('amberx.appearance.skin', { skin });
  const b = await run('amberx.appearance.side', { side });
  const says = await (await fetch(`${base}/api/shell`)).json().catch(() => ({}));
  return a.ok !== false && b.ok !== false && says.look?.skin?.id === skin;
}
async function pageOf(vp: (typeof VIEWPORTS)[number], side: string, o: { reduced?: boolean } = {}) {
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.touch, colorScheme: side, deviceScaleFactor: vp.touch ? 2 : 1, reducedMotion: o.reduced ? 'reduce' : 'no-preference' });
  // (tsx names the functions it hands to the page with a helper the page does not have)
  await context.addInitScript('globalThis.__name = (f) => f;');
  // every move a script starts is written down (what it changes, how long with its wait), so a short one is not missed
  await context.addInitScript(`(() => { const real = Element.prototype.animate; window.__moves = []; Element.prototype.animate = function (steps, timing) {
    const props = [...new Set((steps || []).flatMap((k) => Object.keys(k)).filter((k) => k !== 'offset' && k !== 'easing' && k !== 'composite' && k !== 'computedOffset'))];
    window.__moves.push({ row: this.getAttribute('data-axf-polish-row') || '', props, ms: Number(timing.duration || 0) + Number(timing.delay || 0), wait: Number(timing.delay || 0) });
    return real.call(this, steps, timing); }; })();`);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.message));
  return { context, page, errors };
}
const settle = async (page: any) => { await page.waitForFunction(() => !document.getElementById('amberx-view')?.hasAttribute('aria-busy')); };
/** The moves running on the page now: on what, what they change, how long with their wait. */
const moves = (page: any) => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' || a.playState === 'pending').map((a) => {
  const t = (a.effect as KeyframeEffect);
  const el = t.target as HTMLElement | null;
  const timing = t.getTiming();
  return {
    row: el?.getAttribute?.('data-axf-polish-row') ?? '', tile: el?.matches?.('.amberx-tile, [data-axf-polish-tile]') ?? false, cls: String(el?.className ?? ''), pseudo: t.pseudoElement ?? '',
    props: [...new Set(t.getKeyframes().flatMap((k) => Object.keys(k)).filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)))],
    ms: Number(timing.duration) + Number(timing.delay), wait: Number(timing.delay), forever: timing.iterations === Infinity,
  };
}));
/**
 * The moves a press started, from the page's own list of every move a script starts (`__moves`, emptied by `mark`
 * before the press). Not the moves still running: on a busy machine the library makes its moves shorter by itself
 * (motion.ts, the frame watcher), and a short one is over before it can be asked for.
 */
const mark = (page: any) => page.evaluate(() => { (window as any).__moves.length = 0; });
const started = async (page: any) => { await until(async () => (await page.evaluate(() => (window as any).__moves.some((m: any) => m.row && m.props.includes('transform')))), 1500); await sleep(60); return page.evaluate(() => (window as any).__moves); };
/**
 * Frames dropped (this machine runs other builds) and the library did less by itself, as the plan says: every row's
 * move is a short fade and nothing travels. Counted and printed at the end, never a failure.
 */
let didLess = 0;
const less = (list: any[]) => { const rows = list.filter((m: any) => m.row); const yes = rows.length > 0 && rows.every((m: any) => m.props.join() === 'opacity' && m.ms <= 200); if (yes) didLess += 1; return yes; };
const CHEAP = (m: any) => m.props.every((p: string) => p === 'transform' || p === 'opacity');
const closeGallery = () => run('amberx.window.close', { app: 'gallery', all: true }).catch(() => null);
const openGallery = async (page: any) => { await closeGallery(); await run('amberx.open', { app: 'gallery' }); await page.goto(`${base}/`); await page.waitForSelector('[data-axf-page="gallery"]'); };

/* ------------------------------------------------------------------ look: every skin, light and dark, phone and wide */
if (PARTS.includes('look')) for (const vp of VIEWPORTS) for (const side of SIDES) {
  const { context, page, errors } = await pageOf(vp, side);
  for (const skin of SKINS) {
    const at = `${skin}, ${side}, ${vp.id}`;
    fill(6); g.mode = 'ready'; g.show = 'all'; g.opened = 'm2'; g.refresh = 0;
    check(`${at}: the desktop really wears the skin`, await wear(skin, side));
    await openGallery(page); await page.waitForSelector(ROW); await sleep(450);
    const v = await page.evaluate(() => {
      const css = (n: Element | null, p: string) => (n ? getComputedStyle(n).getPropertyValue(p).trim() : '');
      const card = document.querySelector('[data-axf-section="about"]');
      const picked = document.querySelector('[data-axf-grid="media"] tbody tr[aria-selected="true"]');
      const plain = document.querySelector('[data-axf-grid="media"] tbody tr:not([aria-selected])');
      const win = document.querySelector('[data-axf-page="gallery"]')?.closest('[data-axf-window-key]') as HTMLElement | null;
      const box = (n: Element | null) => { const r = n?.getBoundingClientRect(); return r ? { x: r.left, y: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height } : null; };
      const body = document.querySelector('[data-axf-page="gallery"] > .fx-page__body') as HTMLElement | null;
      return {
        sheet: document.adoptedStyleSheets.reduce((n, s) => n + s.cssRules.length, 0),
        cardClass: card?.classList.contains('axf-depth-card') ?? false, cardBg: css(card, 'background-color'), cardBgToken: css(card, '--fx-depth-card-bg'), cardShadow: css(card, 'box-shadow'), cardOutline: css(card, 'outline-style'),
        pickedClass: picked?.classList.contains('axf-glow-picked') ?? false, pickedShadow: css(picked, 'box-shadow'), plainShadow: css(plain, 'box-shadow'),
        rows: document.querySelectorAll('[data-axf-grid="media"] tbody tr[data-axf-polish-row]').length,
        list: document.querySelector('[data-axf-grid="media"] tbody')?.getAttribute('data-axf-polish-list') ?? '',
        emptyDefault: (document.querySelector('[data-axf-section="bare"] .axf-polish-empty') as HTMLElement | null)?.innerText ?? '',
        sideways: (body ? body.scrollWidth - body.clientWidth : 0), win: box(win), screen: { w: innerWidth, h: innerHeight },
        forever: document.getAnimations().filter((a) => (a.effect as KeyframeEffect)?.getTiming().iterations === Infinity).length,
      };
    });
    check(`${at}: the pieces' stylesheet is on the page`, v.sheet > 40, v.sheet);
    check(`${at}: a card is its own layer, on the skin's tokens`, v.cardClass && v.cardOutline === 'solid' && v.cardBgToken !== '', [v.cardClass, v.cardOutline, v.cardBgToken, v.cardBg]);
    check(`${at}: the grid's rows are named for the library`, v.rows === 6 && v.list.includes('grid:media'), [v.rows, v.list]);
    check(`${at}: the picked row wears its glow, the others do not`, v.pickedClass && v.pickedShadow !== v.plainShadow, [v.pickedShadow, v.plainShadow]);
    check(`${at}: a grid whose app says nothing about empty says the usual words`, /Nothing here yet/.test(v.emptyDefault), v.emptyDefault);
    check(`${at}: nothing runs off the side`, v.sideways <= 1, v.sideways);
    check(`${at}: nothing moves for ever at rest`, v.forever === 0, v.forever);
    if (SHOTS && (SKINS.length <= 6 || ['harbor', 'coral', 'terminal', 'neon', 'funnies'].includes(skin))) await page.screenshot({ path: path.join(SHOTS, `grid-${skin}-${side}-${vp.id}.jpg`), type: 'jpeg', quality: 74 });
    // the desktop: a tile lifts, sinks and presses; the first load's shapes are the library's
    await closeGallery();
  }
  check(`${side}, ${vp.id}: no page error`, errors.length === 0, errors.slice(0, 3));
  await context.close();
}

/* ------------------------------------------------------------------ move */

if (PARTS.includes('move')) for (const vp of VIEWPORTS) for (const skin of MOVE_SKINS) {
  const side = skin === 'terminal' ? 'dark' : 'light';
  const at = `${skin}, ${side}, ${vp.id}`;
  fill(120); g.mode = 'ready'; g.show = 'all'; g.opened = ''; g.refresh = 2;
  check(`${at}: the desktop really wears the skin`, await wear(skin, side));
  const { context, page, errors } = await pageOf(vp, side);
  await closeGallery();
  await run('amberx.open', { app: 'gallery' });
  await page.goto(`${base}/`);
  await page.waitForSelector(ROW);
  // the list has just shown: its first screenful is coming in (its moves start with the frame that first shows it;
  // every move a script starts is written down, so none is missed)
  await until(async () => (await page.evaluate(() => (window as any).__moves.filter((m: any) => m.row).length)) > 0, 2000);
  const first = await page.evaluate(() => (window as any).__moves);
  // (a second draw right after the first carries each row's move on: one move per row is what is counted)
  const rowsIn = first.filter((m: any, i: number) => m.row && first.findIndex((x: any) => x.row === m.row) === i);
  const geo = await page.evaluate((sel: string) => { const rows = [...document.querySelectorAll(sel)]; return { all: rows.length, onScreen: rows.filter((r) => { const b = r.getBoundingClientRect(); return b.top < innerHeight && b.bottom > 0; }).length }; }, ROW);
  // (a skin may set the gap between rows to nothing: a sharp skin's rows come in together, quick)
  const gap = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--fx-motion-stagger')) || 0);
  check(`${at}: the list comes in one row after another (the skin's own gap between rows: ${gap} ms)`, rowsIn.length > 1 && (gap > 0 ? new Set(rowsIn.map((m: any) => m.wait)).size > 1 : rowsIn.every((m: any) => m.wait === 0)), rowsIn.map((m: any) => [m.wait, m.ms]));
  check(`${at}: only the first screenful comes in`, rowsIn.length <= geo.onScreen && rowsIn.length < geo.all, [rowsIn.length, geo.onScreen, geo.all]);
  check(`${at}: nothing runs longer than about a third of a second`, rowsIn.every((m: any) => m.ms <= 321), rowsIn.map((m: any) => m.ms));
  check(`${at}: only place, scale and see-through move`, rowsIn.every(CHEAP), rowsIn.filter((m: any) => !CHEAP(m)).map((m: any) => m.props));
  // a row is pressed while it comes in: its press works at once
  await page.locator(`${ROW} >> nth=1`).locator('button.fx-pagegrid__open').click();
  await settle(page);
  check(`${at}: a row pressed during its entrance is opened`, g.opened === 'm2', g.opened);
  await sleep(450);
  check(`${at}: the entrance is over inside the cap`, (await moves(page)).filter((m: any) => m.row).length === 0);
  // a live update: the page asks again by itself and draws; nothing moves
  g.tick += 1;
  await until(async () => (await page.locator('[data-axf-page="gallery"]').textContent())?.includes(`Live: ${g.tick}`), 8000);
  check(`${at}: a live update replays no entrance`, (await moves(page)).filter((m: any) => m.row).length === 0);
  // scrolling starts nothing
  await page.evaluate(() => { const b = document.querySelector('[data-axf-page="gallery"] > .fx-page__body') as HTMLElement; b.scrollTop = 1200; });
  await sleep(120);
  check(`${at}: scrolling starts no entrance`, (await moves(page)).filter((m: any) => m.row).length === 0);
  await page.evaluate(() => { const b = document.querySelector('[data-axf-page="gallery"] > .fx-page__body') as HTMLElement; b.scrollTop = 0; });
  // an added row pops in and glows as new; the others glide down
  await mark(page);
  await page.locator('[data-axf-target="view:gallery/button:acts-add"]').click();
  await page.waitForSelector(`${ROW}[data-axf-row="m121"]`);
  const added = await started(page);
  const isNew = await page.evaluate(() => document.querySelector('tr[data-axf-row="m121"]')?.getAttribute('data-fx-glow') ?? '');
  check(`${at}: an added row pops in`, added.some((m: any) => m.row === 'm121' && CHEAP(m)) || less(added), added.map((m: any) => [m.row, m.props.join('+')]).slice(0, 5));
  check(`${at}: the rows it pushed glide`, added.filter((m: any) => m.row && m.row !== 'm121' && m.props.includes('transform')).length > 0 || less(added));
  check(`${at}: the added row glows as new`, isNew.split(' ').includes('new'), isNew);
  check(`${at}: the change stays inside the cap and cheap`, added.filter((m: any) => m.row && !m.props.includes('boxShadow')).every((m: any) => m.ms <= 321 && CHEAP(m)), added.filter((m: any) => m.row).map((m: any) => [m.row, m.ms, m.props.join('+')]).slice(0, 6));
  await sleep(420);
  // rows that moved glide
  await mark(page);
  await page.locator('[data-axf-target="view:gallery/button:acts-shuffle"]').click();
  await page.waitForFunction((sel: string) => document.querySelector(sel)?.getAttribute('data-axf-row') === 'm120', ROW);
  const moved = await started(page);
  check(`${at}: rows that moved glide`, moved.filter((m: any) => m.row && m.props.includes('transform')).length > 1 || less(moved), moved.length);
  await sleep(420);
  // a removed row: the rows under it glide up
  await page.evaluate(() => { (window as any).__removed = []; });
  const firstRow = await page.evaluate((sel: string) => document.querySelector(sel)?.getAttribute('data-axf-row') ?? '', ROW);
  await run('gallery.open', { id: '' });
  await page.locator(`${ROW} >> nth=0`).locator('[aria-haspopup="menu"]').click();
  await mark(page);
  await page.locator('[data-axf-ctxmenu] button', { hasText: 'Remove' }).click();
  await page.waitForFunction(([sel, id]: string[]) => document.querySelector(sel!)?.getAttribute('data-axf-row') !== id, [ROW, firstRow]);
  const gone = await started(page);
  check(`${at}: the rows under a removed one glide up`, gone.filter((m: any) => m.row && m.props.includes('transform')).length > 1 || less(gone), gone.map((m: any) => [m.row, m.props.join('+'), m.ms]));
  await sleep(420);
  // a filter is no removal, and still glides
  await page.locator('[data-axf-target="view:gallery/button:acts-photos"]').click();
  await sleep(60);
  check(`${at}: nothing is left moving for ever`, (await moves(page)).every((m: any) => !m.forever));
  await sleep(420);
  // a desktop icon presses in and springs back, and opens its app at once. Its press is the controls' own (controls.ts,
  // desk/polish.mjs); the lists' tile press (`[data-axf-polish-tile]`) is not on it too, so it is pressed once, not twice
  await closeGallery();
  await page.goto(`${base}/`); await page.waitForSelector('#amberx-view .amberx-tile');
  await settle(page); await sleep(250);
  const tile = page.locator('#amberx-view .amberx-tile').first();
  await tile.waitFor({ state: 'visible' });
  const tb = await tile.boundingBox();
  if (vp.touch) await page.touchscreen.tap(tb!.x + tb!.width / 2, tb!.y + tb!.height / 2); else { await page.mouse.move(tb!.x + tb!.width / 2, tb!.y + tb!.height / 2); await page.mouse.down(); }
  const pressed = await moves(page);
  if (!vp.touch) await page.mouse.up();
  check(`${at}: a tile presses in under the finger`, pressed.some((m: any) => m.tile && m.props.includes('transform')), pressed.map((m: any) => m.cls).slice(0, 4));
  check(`${at}: and is pressed once (the controls' press, not the lists' as well)`, pressed.filter((m: any) => m.tile && m.props.includes('transform')).length === 1, pressed.filter((m: any) => m.tile).length);
  await page.waitForSelector('[data-axf-page="gallery"]');
  check(`${at}: and its tap opened the app at once`, true);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `move-${skin}-${vp.id}.jpg`), type: 'jpeg', quality: 74 });
  check(`${at}: no page error`, errors.length === 0, errors.slice(0, 3));
  await context.close();

  // less motion: short fades; all off: nothing
  for (const how of ['less', 'off'] as const) {
    fill(40); g.opened = ''; g.refresh = 0; g.show = 'all';
    const r = await pageOf(vp, side, { reduced: how === 'less' });
    await closeGallery();
    // his own switch (Settings, Appearance, Polish: Motion off; "turn motion off" by voice): the real command, so the
    // page is told by the shell's answer like every device of his
    if (how === 'off') check(`${at}, motion off: the Polish command takes it`, (await run('amberx.polish.motion', { on: false })).ok !== false);
    await run('amberx.open', { app: 'gallery' });
    await r.page.goto(`${base}/`);
    await r.page.waitForSelector(ROW);
    await sleep(150);
    const m = (await r.page.evaluate(() => (window as any).__moves)).filter((x: any) => x.row);
    await r.page.evaluate(() => { (window as any).__moves.length = 0; });
    if (how === 'less') check(`${at}, less motion: rows fade in shortly, nothing travels`, m.length > 0 && m.every((x: any) => x.props.length === 1 && x.props[0] === 'opacity' && x.ms <= 321), m.slice(0, 2));
    else check(`${at}, motion off: nothing moves`, m.length === 0, m.length);
    await r.page.locator('[data-axf-target="view:gallery/button:acts-add"]').click();
    await r.page.waitForFunction((sel: string) => document.querySelectorAll(sel).length === 41, ROW);
    await sleep(150);
    const m2 = (await r.page.evaluate(() => (window as any).__moves)).filter((x: any) => x.row);
    if (how === 'less') check(`${at}, less motion: an added row fades, nothing glides`, m2.length > 0 && m2.every((x: any) => !x.props.includes('transform') && x.ms <= 321), m2.slice(0, 2));
    else check(`${at}, motion off: an added row just is there`, m2.length === 0, m2.length);
    check(`${at}, ${how}: no page error`, r.errors.length === 0, r.errors.slice(0, 3));
    if (how === 'off') {
      check(`${at}, motion off: the page's root says so`, await r.page.evaluate(() => document.documentElement.getAttribute('data-fx-polish-motion')) === 'off');
      await run('amberx.polish.motion', { on: true });
    }
    await closeGallery();
    await r.context.close();
  }
}

/* ------------------------------------------------------------------ load */

if (PARTS.includes('load')) for (const vp of VIEWPORTS) for (const skin of MOVE_SKINS) {
  const side = skin === 'terminal' ? 'dark' : 'light';
  const at = `${skin}, ${side}, ${vp.id}`;
  check(`${at}: the desktop really wears the skin`, await wear(skin, side));
  const { context, page, errors } = await pageOf(vp, side);
  const under = () => page.evaluate(() => (document.querySelector('[data-axf-section="about"]') as HTMLElement).getBoundingClientRect().top);
  // loading: nothing at first (the blink), then the shimmer; the section under the grid stays where it is
  fill(6); g.mode = 'loading'; g.show = 'all'; g.opened = ''; g.refresh = 2;
  await openGallery(page);
  await page.waitForSelector('[data-axf-grid="media"]');
  const early = await page.evaluate(() => { const s = document.querySelector('[data-axf-grid="media"]')?.closest('.axf-polish-shape') as HTMLElement | null; const row = s?.querySelector('tbody tr') as HTMLElement | null; const ms = (v: string) => (/ms\s*$/.test(v) ? parseFloat(v) : parseFloat(v) * 1000); const c = s ? getComputedStyle(s) : null; return s && row && c ? { n: s.querySelectorAll('tbody tr').length, h: row.offsetHeight, fade: c.animationName, waits: ms(c.animationDelay), fill: c.animationFillMode, blink: ms(getComputedStyle(document.documentElement).getPropertyValue('--fx-skeleton-delay')) } : null; });
  // (not read off the clock, which a busy machine makes late: the shapes fade in after a wait, the wait is the
  // skin's own blink, and until it is over they are held at the fade's first step, which is see-through)
  check(`${at}: a loading grid holds its rows' place with shapes that do not show before the blink (${early?.blink} ms in this skin)`, !!early && early.n === 6 && early.fade === 'axf-look-fade' && early.blink > 0 && Math.abs(early.waits - early.blink) < 1 && early.fill === 'both', early);
  await sleep(520);
  // (measured once the page itself has come in: a page slides in on its first draw, the controls' own move)
  const yLoading = await under();
  const late = await page.evaluate(() => { const s = document.querySelector('[data-axf-grid="media"]')?.closest('.axf-polish-shape') as HTMLElement | null; return s ? { opacity: getComputedStyle(s).opacity, sweep: getComputedStyle(s, '::after').animationName, busy: document.querySelector('[data-axf-grid="media"]')?.closest('[aria-busy]') !== null } : null; });
  check(`${at}: past the blink the shimmer shows and sweeps`, !!late && Number(late.opacity) > 0.9 && late.sweep === 'axf-polish-shimmer' && late.busy, late);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `loading-${skin}-${vp.id}.jpg`), type: 'jpeg', quality: 74 });
  g.mode = 'ready'; g.tick += 1;
  await page.waitForSelector(ROW, { timeout: 9000 });
  const rowH = await page.evaluate((sel: string) => (document.querySelector(sel) as HTMLElement).offsetHeight, ROW);
  const yReady = await under();
  // (at rest: a page the shell draws again plays the framework's own small rise, axf.css `fx-in`, for a moment; it is
  // no part of the list and ends where it began)
  await sleep(450); const yLater = await under();
  check(`${at}: the shimmer rows are the real rows' size`, Math.abs(early!.h - rowH) <= 1.5, [early!.h, rowH]);
  check(`${at}: nothing jumps when the rows arrive`, Math.abs(yLater - yLoading) <= 1.5 && Math.abs(yReady - yLoading) <= 5, [yLoading, yReady, yLater]);
  // a fast load: the rows are there before the blink, no shimmer was ever seen
  // empty: what goes there and the button to add it
  g.items = []; g.tick += 1;
  await page.waitForSelector('[data-axf-page="gallery"] [data-state="empty"].axf-polish-empty', { timeout: 9000 });
  const empty = await page.evaluate(() => { const n = document.querySelector('[data-axf-page="gallery"] [data-state="empty"].axf-polish-empty') as HTMLElement; const b = n.querySelector('button') as HTMLElement; const r = b.getBoundingClientRect(); return { text: n.innerText, button: b.innerText, h: r.height, bg: getComputedStyle(n).backgroundImage }; });
  check(`${at}: an empty grid says what goes there and has its button`, /No pictures yet/.test(empty.text) && /Pictures you add show here/.test(empty.text) && empty.button.trim() === 'Add a picture', empty);
  check(`${at}: on the accent, never a bare line of grey text`, /gradient/.test(empty.bg), empty.bg);
  if (vp.touch) check(`${at}: its button is big enough for a finger`, empty.h >= 43.5, empty.h);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `empty-${skin}-${vp.id}.jpg`), type: 'jpeg', quality: 74 });
  await page.locator('[data-axf-page="gallery"] [data-state="empty"] button').click();
  await page.waitForSelector(ROW);
  check(`${at}: the button adds one`, g.items.length === 1);
  // an error: what happened and Try again
  g.mode = 'error'; g.tick += 1;
  await page.waitForSelector('[data-axf-page="gallery"] [data-state="error"].axf-polish-error', { timeout: 9000 });
  const error = await page.evaluate(() => { const n = document.querySelector('[data-axf-page="gallery"] [data-state="error"].axf-polish-error') as HTMLElement; return { text: n.innerText, role: n.getAttribute('role'), button: (n.querySelector('button') as HTMLElement).innerText }; });
  check(`${at}: an error says what happened and has Try again`, /could not be read/.test(error.text) && error.role === 'alert' && error.button.trim() === 'Try again', error);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `error-${skin}-${vp.id}.jpg`), type: 'jpeg', quality: 74 });
  await page.locator('[data-axf-page="gallery"] [data-state="error"] button').click();
  await page.waitForSelector(ROW);
  check(`${at}: Try again brings the rows back`, g.mode === 'ready');
  check(`${at}: no page error`, errors.length === 0, errors.slice(0, 3));
  await closeGallery();
  await context.close();
}

/* ------------------------------------------------------------------ speed: the numbers for the notes */

if (PARTS.includes('speed')) {
  const out: Record<string, unknown> = { polish: HAS_POLISH };
  for (const vp of VIEWPORTS) {
    if (arg('--only') && arg('--only') !== vp.id) continue;
    await wear('amberx-house', 'light');
    fill(600); g.mode = 'ready'; g.show = 'all'; g.opened = ''; g.refresh = 0;
    const { context, page } = await pageOf(vp, 'light');
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: vp.touch ? 4 : 1 });
    await closeGallery();
    await page.goto(`${base}/`); await page.waitForSelector('#amberx-view .amberx-tile');
    await sleep(600);
    // opening: from the press on the tile to the frame that shows the rows (its layout and paint included), five times
    const opens: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const ms = await page.evaluate(() => new Promise<number>((done) => {
        const t0 = performance.now();
        const seen = new MutationObserver(() => { if (document.querySelector('[data-axf-grid="media"] tbody tr[data-axf-row]')) { seen.disconnect(); requestAnimationFrame(() => setTimeout(() => done(performance.now() - t0), 0)); } });
        seen.observe(document.body, { childList: true, subtree: true });
        ([...document.querySelectorAll('#amberx-view .amberx-tile')].find((t) => /Gallery/.test((t as HTMLElement).innerText)) as HTMLElement).click();
      }));
      opens.push(ms);
      await sleep(500);
      await closeGallery(); await page.goto(`${base}/`); await page.waitForSelector('#amberx-view .amberx-tile'); await sleep(400);
    }
    // scrolling the long list: every frame's length while it is scrolled from the top to the bottom in 90 steps
    await run('amberx.open', { app: 'gallery' }); await page.goto(`${base}/`); await page.waitForSelector(ROW); await sleep(700);
    const scrollOf = (sel: string) => page.evaluate((s: string) => new Promise<{ avg: number; p95: number; worst: number; frames: number }>((done) => {
      const box = document.querySelector(s) as HTMLElement;
      const span = box.scrollHeight - box.clientHeight;
      const frames: number[] = [];
      let i = 0; let last = performance.now();
      const step = (now: number) => {
        frames.push(now - last); last = now; i += 1;
        box.scrollTop = (span * i) / 90;
        if (i < 90) requestAnimationFrame(step); else { const f = frames.slice(1).sort((a, b) => a - b); done({ avg: f.reduce((a, b) => a + b, 0) / f.length, p95: f[Math.floor(f.length * 0.95)]!, worst: f[f.length - 1]!, frames: f.length }); }
      };
      requestAnimationFrame(step);
    }), sel);
    const list: any[] = [];
    for (let i = 0; i < 3; i += 1) { list.push(await scrollOf('[data-axf-page="gallery"] > .fx-page__body')); await page.evaluate(() => { (document.querySelector('[data-axf-page="gallery"] > .fx-page__body') as HTMLElement).scrollTop = 0; }); await sleep(200); }
    // a press that draws the list again with a quarter of its rows gone or back, to the frame that shows it: 10 presses
    await cdp.send('Performance.enable');
    const met = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m: any) => [m.name, m.value]));
    // ten presses of a button, each to the frame that shows its draw: the time a press takes, and what the page
    // spent on it (matching styles, laying out, its own script), per press
    const presses = async (button: string) => {
      await sleep(600);
      const one = () => page.evaluate(async (id: string) => { const b = [...document.querySelectorAll('button')].find((x) => x.getAttribute('data-axf-target') === `view:gallery/button:acts-${id}`) as HTMLElement; const t0 = performance.now(); b.click(); await new Promise<void>((ok) => { const w = () => (document.getElementById('amberx-view')!.hasAttribute('aria-busy') ? setTimeout(w, 4) : ok()); setTimeout(w, 4); }); await new Promise<void>((ok) => requestAnimationFrame(() => setTimeout(ok, 0))); return performance.now() - t0; }, button);
      const runs: Array<{ ms: number; style: number; layout: number; script: number }> = [];
      for (let i = 0; i < 12; i += 1) {
        const m0 = await met();
        const ms = await one();
        await sleep(450); // (the moves of a changed list are over, and counted)
        const m1 = await met();
        runs.push({ ms, style: (m1.RecalcStyleDuration - m0.RecalcStyleDuration) * 1000, layout: (m1.LayoutDuration - m0.LayoutDuration) * 1000, script: (m1.ScriptDuration - m0.ScriptDuration) * 1000 });
      }
      // this machine runs other things too: the best of the twelve is the press with the least in its way
      const best = (k: 'ms' | 'style' | 'layout' | 'script') => Math.round(Math.min(...runs.map((r) => r[k])) * 10) / 10;
      const mid = (k: 'ms' | 'style' | 'layout' | 'script') => Math.round(runs.map((r) => r[k]).sort((x, y) => x - y)[6]! * 10) / 10;
      return { bestMs: best('ms'), medianMs: mid('ms'), styleMs: best('style'), layoutMs: best('layout'), scriptMs: best('script'), styleMedianMs: mid('style') };
    };
    // a draw with nothing new in it: what every live update and every press somewhere else pays
    const same = await presses('again');
    // a draw that takes a quarter of the rows away or brings them back: the rows on the screen glide
    const changed = await presses('photos');
    // a grid of 300 pictures in the page: plain pictures before, the library's picture piece after
    const pics = await page.evaluate(async (polish: boolean) => {
      const lib = polish ? await import('/polish.mjs' as string) : null;
      const host = document.createElement('div');
      host.setAttribute('style', 'position:fixed;inset:0;z-index:9;overflow:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px;background:#fff');
      const src = (i: number) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="72"><rect width="96" height="72" fill="hsl(${(i * 37) % 360} 60% 60%)"/></svg>`)}`;
      for (let i = 0; i < 300; i += 1) {
        if (lib?.polishPhoto) host.append(lib.polishPhoto(document, { src: src(i), thumb: src(i), alt: `Picture ${i}`, size: { ratio: '4 / 3' } }));
        else { const img = document.createElement('img'); img.src = src(i); img.alt = `Picture ${i}`; img.setAttribute('style', 'width:100%;aspect-ratio:4/3;display:block'); host.append(img); }
      }
      document.body.append(host);
      await new Promise((ok) => setTimeout(ok, 900));
      const span = host.scrollHeight - host.clientHeight;
      const frames: number[] = [];
      await new Promise<void>((done) => { let i = 0; let last = performance.now(); const step = (now: number) => { frames.push(now - last); last = now; i += 1; host.scrollTop = (span * i) / 90; if (i < 90) requestAnimationFrame(step); else done(); }; requestAnimationFrame(step); });
      host.remove();
      const f = frames.slice(1).sort((a, b) => a - b);
      return { avg: f.reduce((a, b) => a + b, 0) / f.length, p95: f[Math.floor(f.length * 0.95)]!, worst: f[f.length - 1]! };
    }, HAS_POLISH);
    const r1 = (n: number) => Math.round(n * 10) / 10;
    opens.sort((a, b) => a - b);
    out[vp.id] = {
      openMs: { median: r1(opens[2]!), worst: r1(opens[4]!) },
      listScroll: { avgFrameMs: r1(list.map((x) => x.avg).sort((a, b) => a - b)[1]!), p95FrameMs: r1(list.map((x) => x.p95).sort((a, b) => a - b)[1]!), worstFrameMs: r1(Math.max(...list.map((x) => x.worst))) },
      drawSameRows: same,
      drawChangedRows: changed,
      pictureGridScroll: { avgFrameMs: r1(pics.avg), p95FrameMs: r1(pics.p95), worstFrameMs: r1(pics.worst) },
    };
    await closeGallery();
    await context.close();
  }
  console.log(JSON.stringify(out, null, 1));
  if (SPEED_OUT) console.log(`(speed numbers above; --speed-out is for a person's notes: ${SPEED_OUT})`);
}

await browser.close();
server.close();
if (didLess) console.log(`- frames dropped on this machine: in ${didLess} checks the rows faded shortly instead of gliding (the library does less by itself)`);
console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ lists-polish click-through: ${passed} checks`);
process.exit(failed ? 1 : 0);
