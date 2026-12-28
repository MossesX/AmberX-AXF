/**
 * The skins, proven the way Brett will use them (pv1 plan `p-ccf05508`, step 4): the real new console as its own
 * process on a throwaway Postgres 16 (`server/walls-stage.ts`), Chromium driving the page it serves, two signing doors
 * (the owner and a second user).
 *
 *   npx tsx apps/devconsole/skins-prove.clickthrough.test.ts [--shots <dir>] [--only desktop-light,phone-dark] [--skins a,b]
 *
 * Four rounds: a computer and a phone, light and dark; the computer light and the phone light by tap, the computer
 * dark and the phone dark by voice (said the way Phone Connect says it, `POST /api/shell/voice`, while the page sits
 * open and is not reloaded). In each round, as Brett, with three windows open (Build Studio with real rows, Sandbox,
 * the Skin Manager) and words typed into two of them and not sent:
 *
 *   - every skin is tried on in turn: the page wears it at once (no reload), every window is still open, each window
 *     reads the skin's own tokens and type (no window keeps a look of its own), the typed words are still there, and
 *     the sizes, the window buttons' side and the wallpaper Brett set are still as he set them
 *   - a settings dialog (Sandbox settings) open with a search typed in it: a skin tried on, the dialog stays open, its
 *     words stay, and it wears the skin
 *   - Put it back, Keep, Use, Make a copy, change it (main color and corners), Offer it to everybody, use it, then
 *     delete it while in use (asked first): the desktop goes back to the skin it was copied from, on the same side
 *   - the second user's desktop (her skin, side, look key and her own window buttons) is the same at the end of the
 *     round as at its start; she saw the offered copy come and go in her list, and nothing else
 *
 * Pictures go to --shots: one per round at its end, the dialog, the copy editor, the delete question, and her desktop.
 *
 * Playwright: `PLAYWRIGHT_PKG`, or one of the usual places on this machine.
 */
import { mkdirSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stage, type WallsStage, type Who } from './server/walls-stage';
import skinsLibrary from '../../framework/libs/skins/library.json';

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name: string): string | null => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] ?? '' : null; };
const list = (v: string | null) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const SHOTS = resolve(arg('shots') ?? join(tmpdir(), 'axf-skins-prove'));
const ONLY = list(arg('only'));
const SKINS: string[] = list(arg('skins')).length ? list(arg('skins')) : [...skinsLibrary.skins.presets];

let STAGE: WallsStage;
let S: Record<string, string> = {};
let chromium: any;
const closers: Array<() => unknown> = [];

const results: Array<{ part: string; name: string; ok: boolean }> = [];
let PART = '';
const check = (name: string, ok: unknown, detail: unknown = '') => {
  results.push({ part: PART, name, ok: !!ok });
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${name}${ok ? '' : `: ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 700)}`}`);
};

const SIZES: Record<string, any> = { phone: { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, desktop: { viewport: { width: 1440, height: 900 } } };
const post = async (who: string, path: string, body: unknown) => (await fetch(`${S[who]}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;
const run = (who: string, command: string, args: Record<string, unknown> = {}) => post(who, '/api/shell/run', { command, args });
const say = (who: string, text: string) => post(who, '/api/shell/voice', { text });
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
  // (which request a "failed to load" was, and what it was told)
  page.on('response', async (r: any) => { if (r.status() >= 400) page.errors.push(`${r.status()} ${r.request().method()} ${r.url().replace(/^https?:\/\/[^/]+/, '')} ${(await r.text().catch(() => '')).slice(0, 200)} ${(r.request().postData() ?? '').slice(0, 200)}`); });
}
const shot = async (p: any, name: string) => { mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: join(SHOTS, `${name}.jpg`), type: 'jpeg', quality: 82 }); };
const tidy = async (who: string) => {
  await run(who, 'amberx.desktop.settings.close', {}); await run(who, 'amberx.settings.all.close', {}); await run(who, 'amberx.settings.close', {}); await run(who, 'amberx.tips.close', {}); await run(who, 'amberx.skins.close', {}); await run(who, 'amberx.skins.putback', {});
  await run(who, 'amberx.skins.edit.close', {}); await run(who, 'amberx.skins.ask.close', {}); await run(who, 'amberx.skins.card.close', {});
  for (const w of (await shell(who)).workspace.windows) await run(who, 'amberx.window.close', { window: w.key ?? w.app });
};
const PAGE = 'view:amberx-desktop/panel:skins';
const BS = 'view:amberx-desktop/panel:devconsole/tab:page=build-studio';
const FIELDS = {
  plan: `${BS}/setting:new-plan-title`,
  branch: 'view:amberx-desktop/panel:sandbox/tab:page=sandbox/setting:reset-branch',
  search: 'view:amberx-desktop/panel:devconsole/tab:screen=settings/setting:search',
};
const cardBtn = (id: string, b: string) => `${PAGE}/grid:list/row:${id}/button:${b}`;
const NAMES: Record<string, string> = {};

/** Until a test on the page holds (the page follows by itself: never a reload), or the time is up. */
async function until(p: any, fn: () => Promise<boolean>, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn().catch(() => false)) return true; await p.waitForTimeout(120); }
  return false;
}
const rootSkin = (p: any) => p.evaluate(() => document.documentElement.getAttribute('data-fx-skin'));
/** A press, as the round makes them: a finger's tap on the phone, a click on the computer. */
async function press(p: any, address: string, size: string) {
  // the page draws again with every answer: a press that lands as its button is drawn anew is pressed again
  for (let i = 0; ; i++) {
    const loc = p.locator(`[data-axf-target="${address}"]`).first();
    try { if (size === 'phone') await loc.tap({ timeout: 4000 }); else await loc.click({ timeout: 4000 }); break; } catch (e) { if (i >= 3) throw e; await p.waitForTimeout(200); }
  }
  await p.waitForTimeout(250);
}
/** Type words into a field and leave them unsent (no Enter, the keyboard moves on). */
async function typeIn(p: any, address: string, text: string, size = 'desktop') {
  const sel = `[data-axf-target="${address}"]`;
  for (let i = 0; ; i++) {
    try {
      const loc = p.locator(sel).first();
      if (size === 'phone') await loc.tap({ timeout: 4000 }); else await loc.click({ timeout: 4000 });
      await p.keyboard.press('ControlOrMeta+A'); await p.keyboard.press('Backspace');
      // typed at the keyboard: the field keeps the keyboard (and what is typed) when the page draws again
      if (text) await p.keyboard.type(text, { delay: 5 });
      if ((await valueOf(p, address)) === text) return;
    } catch (e) { if (i >= 3) throw e; }
    if (i >= 3) return;
    await p.waitForTimeout(200);
  }
}
/** Bring an open window to the front by its button in the dock, as a finger or a mouse would. */
// (a second tap on the button of the window already in front puts it away: it is pressed again only once the first
// tap has plainly done nothing)
async function front(p: any, app: string, size: string) {
  const b = p.locator(`#amberx-dock [data-amberx-dock-app="${app}"]`).first();
  const isFront = async () => (await p.evaluate(() => document.querySelector('#amberx-windows .fx-window.is-focused')?.getAttribute('data-axf-window'))) === app;
  if (await isFront()) return true;
  // the dock is a toolbar: on touch the first tap says what it does and arms it, the second runs it (tap-to-confirm)
  if (await b.count()) { if (size === 'phone') { await b.tap(); if (!(await until(p, isFront, 1500))) await b.tap(); } else await b.click(); }
  return until(p, async () => (await p.evaluate(() => document.querySelector('#amberx-windows .fx-window.is-focused')?.getAttribute('data-axf-window'))) === app, 3000);
}
const valueOf = (p: any, address: string) => p.evaluate((a: string) => (document.querySelector(`[data-axf-target="${a}"]`) as HTMLInputElement | null)?.value ?? null, address);

/**
 * What the page shows of the look and of what Brett set for himself: the skin and side worn, the open windows, and,
 * for each window, whether it reads the root's tokens and type (a probe inside the window and one at the root resolve
 * the same tokens to the same values) and the bar size and button side it is drawn with; the icons' size and the
 * wallpaper on the desktop.
 */
const seen = (p: any) => p.evaluate(() => {
  const root = document.documentElement;
  const TOKENS = ['--fx-bg', '--fx-surface', '--fx-text', '--fx-accent', '--fx-border', '--fx-font-family', '--fx-radius-md'];
  const probe = (host: Element) => {
    const d = document.createElement('div');
    d.setAttribute('aria-hidden', 'true');
    d.style.position = 'absolute'; d.style.visibility = 'hidden';
    host.appendChild(d);
    const cs = getComputedStyle(d);
    const v = TOKENS.map((t) => cs.getPropertyValue(t).trim());
    d.style.backgroundColor = 'var(--fx-surface)'; d.style.color = 'var(--fx-text)'; d.style.fontFamily = 'var(--fx-font-family)';
    const out = [...v, cs.backgroundColor, cs.color, cs.fontFamily].join('|');
    d.remove();
    return out;
  };
  const base = probe(document.body);
  const wins = [...document.querySelectorAll('#amberx-windows .fx-window')].map((w) => ({
    app: w.getAttribute('data-axf-window'), key: w.getAttribute('data-axf-window-key'),
    same: probe(w.querySelector('.fx-window__body, .fx-window__content, [data-axf-screen], [data-axf-page]') ?? w) === base,
    ownSkin: w.getAttribute('data-fx-skin'),
    bar: w.getAttribute('data-amberx-bar'), buttons: w.querySelector('.fx-window__title')?.getAttribute('data-amberx-buttons') ?? null,
  }));
  const dialogs = [...document.querySelectorAll('[data-axf-settings-dialog], [data-axf-page-dialog]')].map((d) => ({ id: d.getAttribute('data-axf-settings-dialog') ?? d.getAttribute('data-axf-page-dialog'), same: probe(d) === base }));
  const desk = document.getElementById('root');
  return {
    skin: root.getAttribute('data-fx-skin'), scheme: root.getAttribute('data-fx-scheme'), wins, dialogs,
    icons: document.querySelector('.amberx-icons')?.getAttribute('data-amberx-icons') ?? null,
    wall: desk?.getAttribute('data-amberx-wall') ?? null, wallGradient: desk?.getAttribute('data-amberx-wall-gradient') ?? null,
  };
});

/** How well a dialog's title reads on its head: the contrast of its words on the colour behind them (WCAG). */
const headContrast = (p: any, sel: string) => p.evaluate((q: string) => {
  const h = document.querySelector(`${q} .fx-dialog__head :is(h2, .fx-heading)`);
  if (!h) return null;
  const px = (c: string) => { const m = c.match(/[\d.]+/g); if (!m) return null; const v = m.slice(0, 4).map(Number); return /^color\(srgb/.test(c) ? [v[0]! * 255, v[1]! * 255, v[2]! * 255, v[3] ?? 1] : v; };
  const lum = (c: number[]) => { const [r, g, b] = c.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
  let bg: number[] | null = null;
  for (let n: Element | null = h; n && !bg; n = n.parentElement) { const c = px(getComputedStyle(n).backgroundColor); if (c && (c[3] === undefined || c[3] > 0.6)) bg = c; }
  const fg = px(getComputedStyle(h).color);
  if (!fg || !bg) return null;
  const [x, y] = [lum(fg), lum(bg)].sort((a, b) => b - a);
  return Number(((x! + 0.05) / (y! + 0.05)).toFixed(2));
}, sel);

/** What the second user wears, from her own shell: nothing Brett does may change it. */
const herDesk = async () => {
  const v = await shell('ann');
  // (the look key's `r<n>` is her skin list's revision: an offered copy coming and going is her list, not her desktop)
  return JSON.stringify({ skin: v.look?.skin?.id, mode: v.look?.mode, key: String(v.lookKey ?? '').replace(/ r\d+\b/, ''), prefs: v.deskLook?.prefs, walls: v.deskLook?.walls });
};

/** Brett's own sizes, button side and wallpaper, as he set them before the rounds. */
const MINE = { bar: 'large', buttons: 'right', icons: 'large', wall: 'gradient', gradient: 'sea' };
function keptMine(v: any, at: string) {
  const wins = v.wins as any[];
  const off = wins.filter((w) => w.bar !== MINE.bar || w.buttons !== MINE.buttons).map((w) => `${w.app}: bar ${w.bar}, buttons ${w.buttons}`);
  return { ok: !off.length && (v.icons === null || v.icons === MINE.icons) && v.wall === MINE.wall && v.wallGradient === MINE.gradient, said: `${at}: ${JSON.stringify({ off, icons: v.icons, wall: v.wall, g: v.wallGradient })}` };
}

async function seed() {
  await run('brett', 'build-studio.open', {});
  const took = await run('brett', 'build-studio.driver.take', { snapshot: { state: { items: [], pipeline: { id: 'none', state: 'off' } } }, confirm: true, by: 'skins-prove' });
  check('Build Studio takes the driver on the throwaway database (so it holds real rows)', took.ok !== false, took);
  let added = 0;
  for (const p of [
    { title: 'Prove the skins on a phone and a computer', steps: ['Every skin with three windows', 'Copies', 'Two users'], priority: 'P1', type: 'feature', app: 'devconsole' },
    { title: 'Phone Connect: voice for every new action', steps: ['Commands', 'Phrases'], priority: 'P2', type: 'feature' },
    { title: 'Fix the dock hiding over a dialog', steps: ['Reproduce', 'Fix', 'Test'], priority: 'P1', type: 'fix' },
  ]) if ((await run('brett', 'build-studio.plan.add', p)).ok !== false) added += 1;
  check('Build Studio has real rows', added === 3, added);
  // what Brett set for himself: big window bars with the buttons on the right, large icons, the sea gradient
  const mine = [
    await run('brett', 'amberx.window.buttons', { side: MINE.buttons }), await run('brett', 'amberx.window.bar', { size: MINE.bar }),
    await run('brett', 'amberx.desktop.icons', { size: MINE.icons }), await run('brett', 'amberx.wallpaper', { kind: 'gradient', gradient: MINE.gradient }),
  ];
  check('Brett sets his own window bar, button side, icon size and wallpaper', mine.every((r) => r.ok !== false), mine);
  // the second user: her own skin, side and window buttons
  const hers = [await run('ann', 'amberx.skins.use', { skin: 'meadow', scheme: 'dark' }), await run('ann', 'amberx.window.buttons', { side: 'left' })];
  check('the second user wears her own skin (Meadow, dark) and window buttons', hers.every((r) => r.ok !== false), hers);
  const lib = await run('brett', 'amberx.skins.library', {});
  for (const c of lib.library?.cards ?? []) NAMES[c.id] = c.name;
  check('every skin has a name to say', SKINS.every((s) => NAMES[s]), SKINS.filter((s) => !NAMES[s]));
}

/** One round: a size, a side, by tap or by voice. */
async function round(b: any, size: 'desktop' | 'phone', side: 'light' | 'dark', by: 'tap' | 'voice') {
  const at = `${size} ${side} by ${by}`;
  await tidy('brett');
  await run('brett', 'amberx.skins.use', { skin: 'harbor', scheme: side });
  const herBefore = await herDesk();
  const ctx = await b.newContext({ ...SIZES[size], colorScheme: side });
  await ctx.addInitScript(NAMED);
  const p = await ctx.newPage(); quiet(p);
  // three windows: Build Studio with its rows, Sandbox, and the Skin Manager in front
  for (const app of ['build-studio', 'sandbox', 'skins']) await run('brett', 'amberx.open', { app });
  await run('brett', 'amberx.skins.look', { side });
  await p.goto(`${S.brett}/`, { waitUntil: 'networkidle' }); await p.waitForTimeout(900);
  const keys = ((await seen(p)).wins as any[]).map((w) => w.key).sort().join(',');
  check(`${at}: three windows are open (Build Studio, Sandbox, the Skin Manager)`, keys === 'build-studio,sandbox,skins', keys);
  const rows = await p.locator('[data-axf-window="build-studio"] [data-axf-target*="/row:"]').count();
  check(`${at}: Build Studio shows its rows`, rows >= 3, rows);
  // words typed and not sent, in two windows (on a phone each window is brought up to type in it)
  const typed = { plan: `A plan typed on the ${size}, ${side}`, branch: `typed/${size}-${side}` };
  await front(p, 'build-studio', size);
  await typeIn(p, FIELDS.plan, typed.plan, size);
  await front(p, 'sandbox', size);
  await typeIn(p, FIELDS.branch, typed.branch, size);
  check(`${at}: the Skin Manager comes to the front from the dock`, await front(p, 'skins', size));

  /* ---- every skin, tried on with the three windows open ---- */
  const missed: string[] = []; const lostTyped: string[] = []; const notWorn: string[] = []; const mineOff: string[] = []; const closed: string[] = [];
  for (const skin of SKINS) {
    if (by === 'tap') await press(p, cardBtn(skin, `try-${skin}`), size);
    else await say('brett', `try on the ${NAMES[skin]} skin`);
    const on = await until(p, async () => (await rootSkin(p)) === skin);
    if (!on) { missed.push(`${skin} (${await rootSkin(p)})`); continue; }
    await p.waitForTimeout(150);
    const v = await seen(p);
    const nowKeys = (v.wins as any[]).map((w) => w.key).sort().join(',');
    if (nowKeys !== keys) closed.push(`${skin}: ${nowKeys}`);
    const off = (v.wins as any[]).filter((w) => !w.same || (w.ownSkin && w.ownSkin !== skin)).map((w) => w.app);
    if (off.length || v.scheme !== side) notWorn.push(`${skin}: ${off.join(' ')} ${v.scheme}`);
    const k = keptMine(v, skin); if (!k.ok) mineOff.push(k.said);
    const [a, c] = [await valueOf(p, FIELDS.plan), await valueOf(p, FIELDS.branch)];
    if (a !== typed.plan || c !== typed.branch) lostTyped.push(`${skin}: ${JSON.stringify([a, c])}`);
    if (skin === 'funnies' || skin === 'pitch') await shot(p, `${size}-${side}-${by}-trying-${skin}`);
  }
  check(`${at}: every skin (${SKINS.length}) is worn at once when tried on, with no reload`, !missed.length, missed);
  check(`${at}: no window closed while trying them on`, !closed.length, closed);
  check(`${at}: every open window wears every skin, on the side asked for`, !notWorn.length, notWorn);
  check(`${at}: nothing typed was lost (two windows, words not sent)`, !lostTyped.length, lostTyped);
  check(`${at}: the window bars, button side, icon size and wallpaper Brett set stay as he set them`, !mineOff.length, mineOff);

  /* ---- Put it back, Keep, Use ---- */
  if (by === 'tap') await press(p, `${PAGE}/button:putback`, size); else await say('brett', 'put it back');
  check(`${at}: Put it back goes back to the skin in use`, await until(p, async () => (await rootSkin(p)) === 'harbor'), await rootSkin(p));
  if (by === 'tap') { await press(p, cardBtn('graphite', 'try-graphite'), size); await until(p, async () => (await rootSkin(p)) === 'graphite'); await press(p, `${PAGE}/button:keep`, size); }
  else { await say('brett', `try on the ${NAMES.graphite} skin`); await until(p, async () => (await rootSkin(p)) === 'graphite'); await say('brett', 'keep it'); }
  await p.waitForTimeout(400);
  check(`${at}: Keep uses the skin tried on, on the side it was tried on`, (await shell('brett')).look?.skin?.id === 'graphite' && (await rootSkin(p)) === 'graphite' && (await seen(p)).scheme === side);
  if (by === 'tap') await press(p, cardBtn('boardroom', 'use-boardroom'), size);
  else await say('brett', `try on the ${NAMES.boardroom} skin`).then(() => say('brett', 'keep it'));
  check(`${at}: Use puts a skin on straight away`, await until(p, async () => (await rootSkin(p)) === 'boardroom') && (await shell('brett')).look?.skin?.id === 'boardroom');

  /* ---- a settings dialog open, words typed in its search: a skin tried on ---- */
  await front(p, 'sandbox', size);
  await press(p, await p.locator('[data-axf-window="sandbox"] .fx-window__title [aria-label$="settings"]').first().getAttribute('data-axf-target'), size);
  await until(p, async () => (await p.locator('[data-axf-settings-dialog]').count()) > 0, 8000);
  const dialogOpen = (await p.locator('[data-axf-settings-dialog]').count()) > 0;
  check(`${at}: Sandbox's settings dialog opens over the three windows`, dialogOpen);
  if (dialogOpen) {
    await typeIn(p, FIELDS.search, 'branch', size);
    await p.waitForTimeout(700);
    await say('brett', `try on the ${NAMES.diner} skin`);
    const worn = await until(p, async () => (await rootSkin(p)) === 'diner');
    const v = await seen(p);
    check(`${at}: with the dialog open, a skin said by voice is worn at once`, worn, await rootSkin(p));
    const hc = await headContrast(p, '[data-axf-settings-dialog]');
    check(`${at}: the dialog's title reads at AA on its head, in Diner`, hc === null || hc >= 4.5, hc);
    check(`${at}: the dialog stays open and wears it, its search words kept`, (v.dialogs as any[]).some((d) => d.id && d.same) && (await valueOf(p, FIELDS.search)) === 'branch', [v.dialogs, await valueOf(p, FIELDS.search)]);
    await shot(p, `${size}-${side}-${by}-dialog-diner`);
    const back = await say('brett', 'put it back');
    check(`${at}: "put it back", said with the dialog open, goes back at once`, await until(p, async () => (await rootSkin(p)) === 'boardroom'), [back.said ?? back.message, await rootSkin(p), (await shell('brett')).look?.skin?.id]);
    await typeIn(p, FIELDS.search, '', size);
    await p.locator('[data-axf-settings-dialog] .fx-dialog__head button').first().click();
    check(`${at}: the dialog closes from its own button`, await until(p, async () => (await p.locator('[data-axf-settings-dialog]').count()) === 0, 5000));
    check(`${at}: the Skin Manager comes back to the front`, await front(p, 'skins', size));
  }

  /* ---- a copy: made, changed, offered, used, deleted while in use ---- */
  const herCardsBefore = ((await run('ann', 'amberx.skins.library', {})).library?.cards ?? []).length;
  const copyName = `Prove ${size} ${side}`;
  let copyId = '';
  if (by === 'tap') {
    await press(p, cardBtn('harbor', 'menu'), size);
    await p.locator('.fx-ctx [role="menuitem"]', { hasText: 'Make a copy' }).first().click();
    await p.waitForTimeout(600);
  } else await say('brett', `make a copy of ${NAMES.harbor}`);
  await until(p, async () => (await p.locator('[data-axf-page-dialog="edit"]').count()) === 1);
  copyId = (await run('brett', 'amberx.skins.library', {})).library?.edit?.copy?.id ?? '';
  check(`${at}: a copy is made and its editor opens`, !!copyId && (await p.locator('[data-axf-page-dialog="edit"]').count()) === 1, copyId);
  if (copyId) {
    if (by === 'tap') {
      for (const [field, text] of [['parts-name', copyName], ['parts-accent-hex', '#0f766e']]) {
        const address = await p.locator(`[data-axf-page-dialog="edit"] [data-axf-target$="/setting:${field}"]`).first().getAttribute('data-axf-target');
        await typeIn(p, address, text, size);
        await p.keyboard.press('Enter'); await p.waitForTimeout(700);
      }
    } else {
      await say('brett', `call this skin ${copyName}`);
      await say('brett', 'make the main color #0f766e');
      await say('brett', 'set the corners to square');
    }
    const L = (await run('brett', 'amberx.skins.library', {})).library ?? {};
    const c = (L.cards ?? []).find((x: any) => x.id === copyId);
    const accent = (L.edit?.parts ?? []).find((x: any) => x.id === 'accent')?.value;
    check(`${at}: the copy is renamed and its main color changed`, c && c.name === copyName && /^#?0f766e$/i.test(String(accent)), { name: c?.name, accent });
    // and its live picture follows: the card's sample button is the new main color
    check(`${at}: the copy's picture shows its new main color`, await until(p, async () => /15, 118, 110/.test(await p.evaluate((id: string) => { const n = document.querySelector(`.amberx-skinpic[data-axf-skin-card="${id}"] .amberx-skinpic__btn`); return n ? getComputedStyle(n).backgroundColor : ''; }, copyId))));
    const ec = await headContrast(p, '[data-axf-page-dialog="edit"]');
    check(`${at}: the copy editor's title reads at AA on its head`, ec === null || ec >= 4.5, ec);
    await shot(p, `${size}-${side}-${by}-copy-editor`);
    // offered to everybody (the owner's own), then used
    if (by === 'tap') { await run('brett', 'amberx.skins.edit.close', {}); await p.locator(`[data-axf-target="${PAGE}/dialog:edit/button:edit-close"], [data-axf-page-dialog="edit"] [data-axf-target$="/button:edit-close"]`).first().click().catch(() => null); await p.waitForTimeout(500); }
    else await say('brett', 'done changing the skin');
    if (by === 'tap') {
      await until(p, async () => (await p.locator(`[data-axf-target="${cardBtn(copyId, 'menu')}"]`).count()) > 0);
      await press(p, cardBtn(copyId, 'menu'), size);
      await p.locator('.fx-ctx [role="menuitem"]', { hasText: 'For everybody' }).first().click(); await p.waitForTimeout(300);
      await p.locator('.fx-ctx [role="menuitem"]', { hasText: 'Offer it to everybody' }).first().click(); await p.waitForTimeout(600);
    } else await say('brett', `offer the ${copyName} skin to everybody`);
    const herCards = ((await run('ann', 'amberx.skins.library', {})).library?.cards ?? []) as any[];
    check(`${at}: offered, the copy shows in the second user's list`, herCards.some((x) => x.id === copyId) && herCards.length === herCardsBefore + 1, herCards.length);
    if (by === 'tap') { await until(p, async () => (await p.locator(`[data-axf-target="${cardBtn(copyId, `use-${copyId}`)}"]`).count()) > 0); await press(p, cardBtn(copyId, `use-${copyId}`), size); }
    else await say('brett', `try on the ${copyName} skin`).then(() => say('brett', 'keep it'));
    check(`${at}: the copy is in use, and the whole page wears it`, await until(p, async () => (await rootSkin(p)) === copyId), await rootSkin(p));
    const k = keptMine(await seen(p), 'the copy in use');
    check(`${at}: in the copy, Brett's bars, button side, icons and wallpaper are still his`, k.ok, k.said);
    // deleted while in use: asked first
    if (by === 'tap') {
      await press(p, cardBtn(copyId, 'menu'), size);
      await p.locator('.fx-ctx [role="menuitem"]', { hasText: 'Delete' }).first().click(); await p.waitForTimeout(500);
    } else await say('brett', `delete my ${copyName} copy`);
    const asked = await until(p, async () => (await p.locator('[data-axf-page-dialog="ask"]').count()) === 1);
    check(`${at}: Delete asks first, and says the desktop goes back to Harbor`, asked && /Harbor/.test(await p.locator('[data-axf-page-dialog="ask"]').innerText().catch(() => '')));
    await shot(p, `${size}-${side}-${by}-delete-question`);
    if (by === 'tap') await press(p, `${PAGE}/button:delete`, size); else await say('brett', 'confirm delete the skin');
    check(`${at}: deleted while in use, the desktop goes back to the skin it came from, same side`, await until(p, async () => (await rootSkin(p)) === 'harbor') && (await seen(p)).scheme === side, await rootSkin(p));
    const herAfter = ((await run('ann', 'amberx.skins.library', {})).library?.cards ?? []) as any[];
    check(`${at}: gone from the second user's list too`, !herAfter.some((x) => x.id === copyId) && herAfter.length === herCardsBefore, herAfter.length);
  }

  const v = await seen(p);
  check(`${at}: the three windows are still open at the end`, (v.wins as any[]).map((w) => w.key).sort().join(',') === keys, v.wins);
  check(`${at}: the typed words are still there at the end`, (await valueOf(p, FIELDS.plan)) === typed.plan && (await valueOf(p, FIELDS.branch)) === typed.branch, [await valueOf(p, FIELDS.plan), await valueOf(p, FIELDS.branch)]);
  const k = keptMine(v, 'the end');
  check(`${at}: Brett's own sizes, button side and wallpaper, at the end`, k.ok, k.said);
  const prefs = (await shell('brett')).deskLook?.prefs;
  check(`${at}: and they are what is saved for him`, prefs?.buttons === MINE.buttons && prefs?.bar === MINE.bar && prefs?.icons === MINE.icons && prefs?.wall?.gradient === MINE.gradient, prefs);
  check(`${at}: the second user's desktop never changed`, (await herDesk()) === herBefore, [herBefore, await herDesk()]);
  await shot(p, `${size}-${side}-${by}-end`);
  check(`${at}: the page said no error`, p.errors.length === 0, p.errors);
  await ctx.close();
}

/** Her desktop, in a browser of its own, after every round: her skin and side, her window buttons, his never. */
async function hers(b: any) {
  const ctx = await b.newContext({ ...SIZES.desktop, colorScheme: 'light' });
  await ctx.addInitScript(NAMED);
  const p = await ctx.newPage(); quiet(p);
  await tidy('ann'); await run('ann', 'amberx.open', { app: 'skins' });
  await p.goto(`${S.ann}/`, { waitUntil: 'networkidle' }); await p.waitForTimeout(900);
  const v = await seen(p);
  check('her desktop wears her skin and side (Meadow, dark), not his', v.skin === 'meadow' && v.scheme === 'dark', [v.skin, v.scheme]);
  check('her window buttons are on her side, his bar size is not hers', (v.wins as any[]).every((w) => w.buttons === 'left' && w.bar === 'medium'), v.wins);
  check('she has no For everybody section', (await p.locator('[data-axf-section="everybody"]').count()) === 0);
  await shot(p, 'second-user-desktop');
  check('her page said no error', p.errors.length === 0, p.errors);
  await ctx.close();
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
    S = { brett: await door(['brett', 'admin']), ann: await door(['ann', 'user']) };
    const opened = await run('brett', 'amberx.users.open', { by: 'skins-prove' });
    if (!opened.ok) throw new Error(`AmberX could not be opened to users: ${opened.message}`);
    PART = 'seed'; console.log('\n## Set up');
    await seed();
    const b = await chromium.launch(); closers.push(() => b.close());
    const rounds: Array<['desktop' | 'phone', 'light' | 'dark', 'tap' | 'voice']> = [['desktop', 'light', 'tap'], ['desktop', 'dark', 'voice'], ['phone', 'light', 'tap'], ['phone', 'dark', 'voice']];
    for (const [size, side, by] of rounds) {
      const id = `${size}-${side}`;
      if (ONLY.length && !ONLY.includes(id)) continue;
      PART = id; console.log(`\n## ${size}, ${side}, by ${by}`);
      const before = results.length;
      try { await round(b, size, side, by); } catch (e) { check(`${id}: the round ran to its end`, false, String((e as Error)?.stack ?? e).slice(0, 600)); }
      const mine = results.slice(before);
      console.log(`   ${mine.filter((c) => c.ok).length} of ${mine.length} passed`);
    }
    PART = 'second user'; console.log('\n## The second user');
    await hers(b);
    failed = results.filter((c) => !c.ok).length;
    console.log(`\n${failed ? `FAILED ${failed} of ${results.length}` : `all ${results.length} checks passed`}; the pictures are in ${SHOTS}`);
  } finally {
    for (const c of closers.reverse()) { try { await c(); } catch { /* the rest still close */ } }
  }
  process.exit(failed ? 1 : 0);
}

void main();
