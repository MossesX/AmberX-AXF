/**
 * The five things Brett showed in his video of Dec 28 2026, done again the way he did them: with a finger on a
 * phone-sized touch screen that has an on-screen keyboard, and with a mouse on a computer. The real new console on a
 * throwaway Postgres 16 (`apps/devconsole/server/walls-stage.ts`), Chromium driving the page it serves.
 *
 *   npx tsx deploy/devconsole-touch.drill.ts --label before|after [--shots <dir>] [--only use,keys,names,blink,place] [--sizes phone,desktop]
 *
 * The same file runs on the code before the fixes and on the code after them (copy it into a checkout of the older
 * commit): each run takes its pictures as `<label>-<size>-<part>-<n>.jpg` and says, check by check, what it saw. On
 * the old code the checks fail the way Brett saw it; on the new code they pass.
 *
 *   use    "when you click use, it doesn't use it": Meadow is tried on in the Skin Manager, then Use is pressed on
 *          Arctic. The desktop wears Arctic at once.
 *   keys   "you can't close the keyboard ... it flashes and pops right back up": Desktop settings is opened by
 *          presses, its search is pressed and typed in, the keyboard is closed. It stays closed, the words stay, and
 *          the next press on the field brings it up again. Opening the dialog brings no keyboard up by itself.
 *   names  "the letters on the desktop apps don't fit in the background ... it doesn't show all the labels": Meadow,
 *          small icons; the dock with every app open; "Put the wallpaper back as it was".
 *   blink  "all the settings dialogues blink": a press on a setting inside Desktop settings draws the page again; the
 *          dialog and its backdrop stay solid on every frame. The same for a menu (a held finger, a right click).
 *   place  the Settings page on the green gradient wallpaper: it is a sheet of its own and its words read.
 *
 * The on-screen keyboard is a stand-in: Chromium on a server has none. It comes up when a field that takes typing
 * gets the focus (or is pressed while it has it), unless the field says `inputmode="none"`; it takes the lower part of
 * the screen away from the page (the page is resized, as in the Android app's web view); the Back key closes it and
 * leaves the focus where it is. That is how Brett's phone behaved in the video, not a measurement of his phone.
 *
 * Playwright: `PLAYWRIGHT_PKG`, or one of the usual places on this machine. Needs Docker (or `AMBERX_WALLS_PG`).
 */
// @ts-nocheck -- a drill: what the page hands back is read as it comes
import { mkdirSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stage, type WallsStage, type Who } from '../apps/devconsole/server/walls-stage';

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name: string): string | null => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] ?? '' : null; };
const list = (v: string | null) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const LABEL = arg('label') || 'after';
const SHOTS = resolve(arg('shots') ?? join(tmpdir(), 'axf-touch-drill'));
const ONLY = list(arg('only'));
const SIZES_ON = list(arg('sizes')).length ? list(arg('sizes')) : ['phone', 'desktop'];
const SKIN = arg('skin') || 'meadow';

const PHONE = { width: 412, height: 915 };
/** How much of a phone's screen the stand-in keyboard takes. */
const KEYS_ROOM = 340;
const SIZES: Record<string, any> = { phone: { viewport: PHONE, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, desktop: { viewport: { width: 1440, height: 900 } } };

let STAGE: WallsStage;
let S: Record<string, string> = {};
let chromium: any;
const closers: Array<() => unknown> = [];
const results: Array<{ name: string; ok: boolean }> = [];
let PART = '';
const check = (name: string, ok: unknown, detail: unknown = '') => {
  results.push({ name: `${PART}: ${name}`, ok: !!ok });
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${PART}: ${name}${ok ? '' : `: ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 500)}`}`);
};
const post = async (who: string, path: string, body: unknown) => (await fetch(`${S[who]}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;
const run = (command: string, args: Record<string, unknown> = {}) => post('brett', '/api/shell/run', { command, args });
const shell = async () => (await fetch(`${S.brett}/api/shell`)).json() as Promise<any>;

/** A door in front of the console that signs every request as one person, the way axHub's wall does. */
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

/* ------------------------------------------------------------------ the page, the finger and the keyboard */

const NAMED = 'globalThis.__name = globalThis.__name || ((f) => f);';
/**
 * The page's half of the stand-in keyboard: it tells the drill when a field that takes typing gets the focus or is
 * pressed (the keyboard comes up), and when the focus is somewhere else for a moment (it goes down).
 */
const KEYS_IN_PAGE = `(() => {
  const NOT = ['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image', 'hidden'];
  const types = (n) => !!n && (n.tagName === 'TEXTAREA' || (n.tagName === 'INPUT' && !NOT.includes(n.type)) || n.isContentEditable === true);
  const wants = (n) => types(n) && n.getAttribute('inputmode') !== 'none';
  const tell = (what, why) => { try { window.__keys && window.__keys(what, why); } catch (e) { /* no keyboard on this screen */ } };
  let down = 0;
  document.addEventListener('focusin', (e) => { if (wants(e.target)) { clearTimeout(down); tell('up', 'a field got the focus'); } }, true);
  document.addEventListener('focusout', () => { clearTimeout(down); down = setTimeout(() => { if (!wants(document.activeElement)) tell('down', 'no field has the focus'); }, 300); }, true);
  document.addEventListener('click', (e) => { const f = e.target && e.target.closest ? e.target.closest('input, textarea, [contenteditable]') : null; if (wants(f) && document.activeElement === f) tell('up', 'a field was pressed'); }, true);
})();`;

function quiet(page: any) {
  page.errors = [];
  page.on('pageerror', (e: unknown) => page.errors.push(String(e)));
  page.on('console', (m: any) => { if (m.type() === 'error') page.errors.push(`console: ${m.text()}`); });
  let going = 0;
  page.on('request', () => { going += 1; });
  for (const ev of ['requestfinished', 'requestfailed']) page.on(ev, () => { going = Math.max(0, going - 1); });
  const wait = page.waitForTimeout.bind(page);
  page.waitForTimeout = async (ms: number) => { await wait(ms); for (let i = 0; i < 100 && going > 0; i++) await wait(100); if (ms >= 300) await wait(150); };
}

interface Keys { up: boolean; log: Array<{ at: number; what: string; why: string }>; close(): Promise<void> }

/** A page of Brett's desktop at a size. On the phone it has a finger (touch) and the stand-in keyboard. */
async function open(browser: any, size: string, scheme = 'light') {
  const ctx = await browser.newContext({ ...SIZES[size], colorScheme: scheme });
  await ctx.addInitScript(NAMED + (size === 'phone' ? KEYS_IN_PAGE : ''));
  const page = await ctx.newPage();
  quiet(page);
  const keys: Keys = { up: false, log: [], close: async () => undefined };
  if (size === 'phone') {
    const set = async (up: boolean, what: string, why: string) => {
      keys.log.push({ at: Date.now(), what, why });
      if (keys.up === up) return;
      keys.up = up;
      await page.setViewportSize(up ? { width: PHONE.width, height: PHONE.height - KEYS_ROOM } : PHONE);
    };
    await ctx.exposeBinding('__keys', (_src: unknown, what: string, why: string) => set(what === 'up', what, why));
    // the Back key of the phone: the keyboard goes away, the focus stays where it is
    keys.close = () => set(false, 'closed', 'the person closed it');
  }
  page.keys = keys;
  page.size = size;
  await page.goto(`${S.brett}/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);
  return page;
}
const at = (p: any, address: string) => p.locator(`[data-axf-target="${address}"]`).first();
/** A press: a finger's tap on the phone, a click on the computer. */
const press = async (p: any, loc: any, wait = 700) => { await loc.scrollIntoViewIfNeeded(); if (p.size === 'phone') await loc.tap(); else await loc.click(); await p.waitForTimeout(wait); };
const again = async (p: any) => { await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(600); };

let board: any = null;
/** A picture. With the stand-in keyboard up, the keyboard is drawn under what the page has left of the screen. */
async function shot(p: any, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  const file = join(SHOTS, `${LABEL}-${p.size}-${name}.jpg`);
  if (!p.keys.up) { await p.screenshot({ path: file, type: 'jpeg', quality: 80 }); return; }
  const top = (await p.screenshot({ type: 'jpeg', quality: 90 })).toString('base64');
  const rows = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'].map((r) => `<p>${[...r].map((k) => `<b>${k}</b>`).join('')}</p>`).join('');
  await board.setContent(`<body style="margin:0;font:16px system-ui;background:ButtonFace;color:ButtonText"><img style="display:block;width:100%" src="data:image/jpeg;base64,${top}"><div style="box-sizing:border-box;height:${KEYS_ROOM}px;padding:12px 6px;border-top:2px solid GrayText"><small style="display:block;text-align:center;padding-bottom:8px">On-screen keyboard (a stand-in: the test browser has none)</small>${rows}<p><b style="flex:5">space</b></p></div><style>p{display:flex;justify-content:center;gap:5px;margin:0 0 9px}b{flex:0 1 34px;height:48px;display:flex;align-items:center;justify-content:center;background:Canvas;color:CanvasText;border-radius:6px;font-weight:500}</style></body>`);
  await board.screenshot({ path: file, type: 'jpeg', quality: 80 });
}

const tidy = async () => {
  for (const c of ['amberx.desktop.settings.close', 'amberx.settings.all.close', 'amberx.tips.close', 'amberx.skins.close', 'amberx.skins.putback']) await run(c, {});
  for (const w of (await shell()).workspace.windows) await run('amberx.window.close', { window: w.key ?? w.app });
};
const rootSkin = (p: any) => p.evaluate(() => document.documentElement.getAttribute('data-fx-skin'));
const wear = async (skin: string) => { await run('amberx.skins.use', { skin, scheme: 'light' }); await run('amberx.appearance.side', { side: 'light' }); };

/* ------------------------------------------------------------------ use */

const SKINS_PAGE = 'view:amberx-desktop/panel:skins';
const card = (id: string, b: string) => `${SKINS_PAGE}/grid:list/row:${id}/button:${b}`;

async function use(b: any, size: string) {
  await tidy();
  await run('amberx.skins.reset', {});
  const p = await open(b, size);
  const start = await rootSkin(p);
  await press(p, p.locator('[data-amberx-dock-button="skins"]'), 1200);
  check('the dock\'s Skins button opens the Skin Manager', (await p.locator('.amberx-skincard').count()) >= 10);
  await press(p, at(p, card('meadow', 'try-meadow')), 900);
  check('Try on puts Meadow on the desktop', (await rootSkin(p)) === 'meadow', await rootSkin(p));
  await p.evaluate(() => [...document.querySelectorAll('.amberx-skincard')].find((c) => /Arctic/.test(c.textContent ?? ''))?.scrollIntoView({ block: 'start' }));
  await p.waitForTimeout(300);
  await shot(p, 'use-1-meadow-tried-on');
  await press(p, at(p, card('arctic', 'use-arctic')), 900);
  const worn = await rootSkin(p);
  const saidInUse = await p.evaluate(() => [...document.querySelectorAll('.amberx-skincard')].filter((c) => /In use/.test(c.textContent ?? '')).map((c) => c.getAttribute('data-axf-row') ?? c.querySelector('[data-axf-skin-card]')?.getAttribute('data-axf-skin-card') ?? (c.querySelector('h3, .fx-card__title, strong')?.textContent ?? '').trim()));
  check('Use on Arctic: its card says In use', saidInUse.some((x) => /arctic/i.test(String(x))), saidInUse);
  check('and the desktop wears Arctic at once, with no other press (Brett: "when you click use, it doesn\'t use it")', worn === 'arctic', `the page wears ${worn}`);
  const saved = (await shell()).look?.skin?.id;
  check('what is saved and what is worn are the same skin', saved === worn, [saved, worn]);
  // the same card as in the picture before the press
  await p.evaluate(() => [...document.querySelectorAll('.amberx-skincard')].find((c) => /Arctic/.test(c.textContent ?? ''))?.scrollIntoView({ block: 'start' }));
  await p.waitForTimeout(300);
  await shot(p, 'use-2-use-pressed-on-arctic');
  await run('amberx.desktop', {});
  await again(p);
  await shot(p, 'use-3-the-desktop');
  check('the page said no error', p.errors.length === 0, p.errors);
  await p.context().close();
  await tidy();
  await run('amberx.skins.reset', {});
  void start;
}

/* ------------------------------------------------------------------ keys */

const DESK_SETTINGS = '[data-axf-settings-dialog-of] .fx-dialog, [data-axf-settings-dialog] .fx-dialog, [data-axf-settings-dialog]';
const focused = (p: any) => p.evaluate(() => {
  const e = document.activeElement as HTMLInputElement | null;
  const field = !!e && (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA');
  return { tag: e?.tagName.toLowerCase() ?? '', field, value: field ? e!.value : '', mode: e?.getAttribute('inputmode') ?? '', caret: field ? e!.selectionStart : null, label: e?.getAttribute('aria-label') ?? e?.textContent?.trim().slice(0, 30) ?? '' };
});

async function openDeskSettings(p: any) {
  await press(p, p.locator('[data-amberx-dock-button="settings"]'), 900);
  const s = await shell();
  const row = s.settingsPlace?.screen?.rows?.find((r: any) => r.id === 'amberx-desktop') ?? s.settingsPlace?.screen?.rows?.[0];
  await press(p, at(p, row.open.address), 1000);
  return (await p.locator(DESK_SETTINGS).count()) > 0;
}

async function keys(b: any, size: string) {
  await tidy(); await wear(SKIN);
  const p = await open(b, size);
  const k: Keys = p.keys;
  check('Settings, then Desktop settings, open by presses', await openDeskSettings(p));
  const search = p.locator(`:is(${DESK_SETTINGS}) input[type="search"]`).first();
  if (size === 'desktop') {
    // a computer has a keyboard of its own: the dialog's search takes the focus as it always did
    const f = await focused(p);
    check('on a computer the dialog opens with the cursor in its search, as before', f.field, f);
    await p.keyboard.type('dock', { delay: 120 }); await p.waitForTimeout(900);
    const g = await focused(p);
    check('typing goes on while the page draws again: the words and the cursor stay', g.field && g.value === 'dock' && g.caret === 4, g);
    await shot(p, 'keys-1-typed-in-the-search');
    await p.context().close(); await tidy();
    return;
  }
  await p.waitForTimeout(600);
  const opened = await focused(p);
  check('opening the dialog brings no keyboard up by itself (nobody pressed a field)', !k.up, { keyboard: k.up ? 'up' : 'down', focus: opened });
  await shot(p, 'keys-1-dialog-opened');
  if (k.up) { await k.close(); await p.waitForTimeout(1500); }
  // a press on the search: now the keyboard is asked for
  await press(p, search, 900);
  check('a press on the search brings the keyboard up', k.up, k.log.slice(-3));
  await p.keyboard.type('dock', { delay: 150 }); await p.waitForTimeout(1200);
  const typed = await focused(p);
  check('typing while the page draws again: the words and the cursor stay, the keyboard stays up', k.up && typed.field && typed.value === 'dock' && typed.caret === 4, { keyboard: k.up, typed });
  await shot(p, 'keys-2-typing');
  // the Back key: the keyboard is closed. Brett: "When you try to close it, it flashes and pops right back up."
  const mark = Date.now();
  await k.close();
  await p.waitForTimeout(2500);
  const cameBack = k.log.filter((e) => e.at > mark && e.what === 'up');
  const after = await focused(p);
  check('the keyboard is closed and stays closed (Brett: "it flashes and pops right back up")', !k.up && cameBack.length === 0, { 'came up again': cameBack.length, why: cameBack[0]?.why ?? '' });
  check('the field still has the focus and its words', after.field && after.value === 'dock', after);
  await shot(p, 'keys-3-keyboard-closed');
  // and it is not gone for good: the next press on the field brings it up
  await press(p, search, 900);
  const back = await focused(p);
  check('the next press on the field brings the keyboard up again, the words still there', k.up && back.field && back.value === 'dock' && back.mode !== 'none', { keyboard: k.up, back });
  await shot(p, 'keys-4-pressed-again');
  await k.close(); await p.waitForTimeout(800);
  check('the page said no error', p.errors.length === 0, p.errors);
  await p.context().close(); await tidy();
}

/* ------------------------------------------------------------------ names */

/** Words against the background they sit on: every line inside it, nothing cut, nothing off the screen. */
const wordsFit = (page: any, q: { inside: string; words: string; apart?: boolean }) => page.evaluate((q: { inside: string; words: string; apart?: boolean }) => {
  const SLACK = 1;
  const out: string[] = [];
  const boxes: Array<{ words: string; r: DOMRect }> = [];
  let count = 0;
  for (const root of document.querySelectorAll(q.inside)) for (const e of root.querySelectorAll<HTMLElement>(q.words)) {
    const said = (e.textContent ?? '').replace(/\s+/g, ' ').trim();
    const bg = e.getBoundingClientRect();
    if (!said || bg.width <= 2 || bg.height <= 2 || getComputedStyle(e).visibility === 'hidden') continue;
    count += 1; boxes.push({ words: said, r: bg });
    const lh = parseFloat(getComputedStyle(e).lineHeight) || 0;
    const lines: DOMRect[] = [];
    const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) { if (!(n.textContent ?? '').trim()) continue; const range = document.createRange(); range.selectNodeContents(n); lines.push(...[...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)); }
    const why: string[] = [];
    if (e.scrollWidth > e.clientWidth + SLACK && e.clientWidth > 0) why.push('cut sideways');
    if (e.scrollHeight > e.clientHeight + SLACK && e.clientHeight > 0) why.push('cut below');
    if (lines.some((r) => { const mid = (r.top + r.bottom) / 2, half = Math.min(r.height, lh || r.height) / 2; return r.left < bg.left - SLACK || r.right > bg.right + SLACK || mid - half < bg.top - SLACK || mid + half > bg.bottom + SLACK; })) why.push('runs out of its background');
    if (bg.left < -SLACK || bg.right > innerWidth + SLACK) why.push('runs off the screen');
    if (why.length) out.push(`"${said}" ${why.join(', ')}`);
  }
  if (q.apart) for (let i = 0; i < boxes.length; i += 1) for (let j = i + 1; j < boxes.length; j += 1) {
    const a = boxes[i]!.r, c = boxes[j]!.r;
    if (Math.min(a.right, c.right) - Math.max(a.left, c.left) > SLACK && Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top) > SLACK) out.push(`"${boxes[i]!.words}" lies over "${boxes[j]!.words}"`);
  }
  return { count, out };
}, q);

const dockSays = (page: any) => page.evaluate(() => {
  const apps = document.querySelector<HTMLElement>('.amberx-dock__apps'); const dock = document.querySelector<HTMLElement>('.amberx-dock');
  if (!apps || !dock) return null;
  const a = apps.getBoundingClientRect();
  const items = [...apps.querySelectorAll<HTMLElement>('.amberx-dock__item')];
  const whole = items.filter((it) => { const r = it.getBoundingClientRect(); return r.left >= a.left - 1 && r.right <= a.right + 1; }).length;
  const half = items.filter((it) => { const r = it.getBoundingClientRect(); return (r.left < a.right - 1 && r.right > a.right + 1) || (r.right > a.left + 1 && r.left < a.left - 1); }).length;
  const s = getComputedStyle(apps);
  const counts = [...dock.querySelectorAll<HTMLElement>('[data-amberx-more-at]')].filter((c) => getComputedStyle(c).display !== 'none' && c.getBoundingClientRect().width > 0).map((c) => (c.textContent ?? '').trim());
  const d = dock.getBoundingClientRect();
  return { apps: items.length, whole, half, more: apps.scrollWidth > apps.clientWidth + 1, fades: ((s as any).maskImage ?? (s as any).webkitMaskImage ?? 'none') !== 'none', counts, onScreen: d.left >= -1 && d.right <= innerWidth + 1 };
});

async function names(b: any, size: string) {
  await tidy(); await wear(SKIN);
  await run('amberx.desktop.icons', { size: 'small' });
  const p = await open(b, size);
  await p.evaluate(() => document.fonts.ready);
  const icons = await wordsFit(p, { inside: '.amberx-icons', words: '.amberx-tile__label', apart: true });
  check(`small icons: every name under an icon shows whole, inside its background (${icons.count} names)`, icons.count > 0 && icons.out.length === 0, icons.out);
  await shot(p, 'names-1-small-icons');
  await run('amberx.desktop.icons', { size: 'medium' });
  // the dock with every app there is, open
  for (const t of (await shell()).desktop.tiles) await run('amberx.open', { app: t.id });
  await run('amberx.desktop', {});
  await again(p);
  const dock = await dockSays(p);
  check('the dock is inside the screen and no app in it is half cut', dock?.onScreen && dock.half === 0 && dock.whole > 0, dock);
  check('a dock with more apps than fit says so (its edge fades, a count says how many more)', dock && (!dock.more || (dock.fades && dock.counts.length > 0)), dock);
  await shot(p, 'names-2-dock-every-app-open');
  await tidy();
  // Desktop settings: "Put the wallpaper back as it was"
  await run('amberx.wallpaper', { kind: 'gradient', gradient: 'sea' });
  await again(p);
  await openDeskSettings(p);
  const buttons = await wordsFit(p, { inside: '.fx-dialog', words: 'button, .fx-btn, .fx-chip, .fx-seg__opt' });
  check(`Desktop settings: every button holds its words (${buttons.count} buttons)`, buttons.count > 0 && buttons.out.length === 0, buttons.out);
  // (on the old code the keyboard keeps coming up here and the page keeps drawing: the button is found anew each time)
  if (p.keys.up) await p.keys.close();
  for (let i = 0; i < 3; i += 1) { await p.evaluate(() => [...document.querySelectorAll('.fx-dialog button')].find((n) => /Put the wallpaper back/.test(n.textContent ?? ''))?.scrollIntoView({ block: 'center' })); await p.waitForTimeout(250); }
  await shot(p, 'names-3-wallpaper-button');
  check('the page said no error', p.errors.length === 0, p.errors);
  await p.context().close();
  await run('amberx.wallpaper', { kind: 'look' }); await tidy();
}

/* ------------------------------------------------------------------ blink */

const OPEN = '.fx-backdrop, .fx-dialog, .fx-ctx';
/** Start watching every open dialog, backdrop and menu frame by frame (in the page); `watched` hands back what was seen. */
const watch = (page: any, ms: number) => page.evaluate(({ ms, OPEN }: { ms: number; OPEN: string }) => {
  for (const n of document.querySelectorAll(OPEN)) (n as any).__before = true;
  const shown = (n: Element) => { let o = 1; for (let x: Element | null = n; x && x !== document.documentElement; x = x.parentElement) o *= Number(getComputedStyle(x).opacity); return o; };
  let least = 1, moved = false, frames = 0;
  const end = performance.now() + ms;
  (window as any).__watched = new Promise((done) => {
    const step = () => {
      frames += 1;
      for (const n of document.querySelectorAll(OPEN)) {
        least = Math.min(least, shown(n));
        for (const a of n.getAnimations()) if (a.playState === 'running') { const t = getComputedStyle(n).transform; if (t && t !== 'none' && t !== 'matrix(1, 0, 0, 1, 0, 0)') moved = true; }
      }
      if (performance.now() < end) requestAnimationFrame(step);
      else { const now = [...document.querySelectorAll(OPEN)]; done({ least: Number(least.toFixed(3)), moved, frames, open: now.length, drawnAgain: now.length > 0 && now.every((n) => !(n as any).__before) }); }
    };
    requestAnimationFrame(step);
  });
}, { ms, OPEN });
const watched = (page: any) => page.evaluate(() => (window as any).__watched);
/** A setting inside the open dialog: its first switch. It is pressed twice in all, so it ends as it started. */
const aSetting = (p: any) => p.locator('.fx-dialog .fx-switchrow:not(.is-disabled) .fx-switch').first();

async function blink(b: any, size: string) {
  await tidy(); await wear(SKIN);
  const p = await open(b, size);
  const cdp = await p.context().newCDPSession(p);
  check('Settings, then Desktop settings, open by presses', await openDeskSettings(p));
  await p.waitForTimeout(600);
  // a press on a setting in the dialog: the answer draws the whole page again, the dialog and its backdrop included
  const one = aSetting(p);
  await one.scrollIntoViewIfNeeded();
  await watch(p, 1400);
  await press(p, one, 100);
  const w = await watched(p);
  check('a press on a setting draws the dialog again (the case Brett saw)', w.drawnAgain, w);
  check('and the dialog and its backdrop stay solid on every frame (Brett: "all the settings dialogues blink")', w.open > 0 && w.least >= 0.999 && !w.moved, `the least it was solid: ${Math.round(w.least * 100)} %${w.moved ? ', and it moved' : ''} (${w.frames} frames)`);
  // the same press with the page's animations slowed to a tenth, so a still picture can catch one
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.1 });
  const two = aSetting(p);
  await p.evaluate((OPEN: string) => { for (const n of document.querySelectorAll(OPEN)) (n as any).__old = true; }, OPEN);
  if (size === 'phone') await two.tap(); else await two.click();
  await p.waitForFunction((OPEN: string) => { const n = document.querySelector('.fx-dialog'); return !!n && !(n as any).__old; }, OPEN, { timeout: 5000 }).catch(() => null);
  await new Promise((r) => setTimeout(r, 250));
  await shot(p, 'blink-1-dialog-just-after-a-press');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 });
  await p.waitForTimeout(900);
  await run('amberx.desktop.settings.close', {}); await run('amberx.settings.all.close', {});
  await again(p);
  // a menu on the desktop: a held finger on the phone, a right click on the computer
  const dock = await p.evaluate(() => document.getElementById('amberx-dock')!.getBoundingClientRect().top);
  const spot = size === 'phone' ? { x: 300, y: Math.max(200, dock - 30) } : { x: 1180, y: 420 };
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.1 });
  if (size === 'phone') await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [spot] });
  else await p.mouse.click(spot.x, spot.y, { button: 'right' });
  const came = await p.waitForSelector('[data-axf-ctxmenu]', { timeout: 4000 }).catch(() => null);
  check(size === 'phone' ? 'a held finger opens the desktop\'s menu' : 'a right click opens the desktop\'s menu', !!came);
  await watch(p, 500);
  const m = await watched(p);
  await shot(p, size === 'phone' ? 'blink-2-menu-finger-still-down' : 'blink-2-menu-just-opened');
  check('the menu is solid from its first frame', m.open > 0 && m.least >= 0.999, `the least it was solid: ${Math.round(m.least * 100)} %`);
  if (size === 'phone') {
    const above = await p.evaluate(() => {
      const r = document.querySelector('[data-axf-ctxmenu]')!.getBoundingClientRect();
      return [[0.5, 0.5], [0.1, 0.9], [0.9, 0.9], [0.5, 0.98], [0.5, 0.9], [0.3, 0.85], [0.7, 0.85], [0.5, 0.8]].every(([a, c]) => !!document.elementFromPoint(r.left + r.width * a!, r.top + r.height * c!)?.closest('[data-axf-ctxmenu]'));
    });
    check('and no part of it is under the dock', above);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 });
  await p.waitForTimeout(500);
  // with the menu open the page draws again: it stays as it is
  await watch(p, 900);
  await p.evaluate(() => window.dispatchEvent(new Event('resize')));
  const r = await watched(p);
  check('the open menu stays solid and in place when the page draws again', r.open > 0 && r.least >= 0.999 && !r.moved, `open: ${r.open}, the least it was solid: ${Math.round(r.least * 100)} %${r.moved ? ', and it moved' : ''}`);
  check('the page said no error', p.errors.length === 0, p.errors);
  await p.context().close(); await tidy();
}

/* ------------------------------------------------------------------ place */

const placeReads = (page: any) => page.evaluate(() => {
  const px = (c: string) => { const m = c.match(/[\d.]+/g); if (!m) return null; const v = m.slice(0, 4).map(Number); return /^color\(srgb/.test(c) ? [v[0]! * 255, v[1]! * 255, v[2]! * 255, v[3] ?? 1] : [v[0]!, v[1]!, v[2]!, v[3] ?? 1]; };
  const lum = (c: number[]) => { const [r, g, b] = c.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
  const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x! + 0.05) / (y! + 0.05); };
  const place = document.querySelector('[data-axf-settings-place]');
  if (!place) return null;
  const own = px(getComputedStyle(place).backgroundColor);
  const out: string[] = []; let count = 0;
  for (const e of [place, ...place.querySelectorAll('*')]) {
    const text = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent ?? '').join('').trim();
    if (!text) continue;
    const r = e.getBoundingClientRect(); if (!r.width || !r.height || getComputedStyle(e).visibility === 'hidden') continue;
    count += 1;
    let under: number[] | null = null, inside = false, painted = false;
    for (let n: Element | null = e; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (n !== place && cs.backgroundImage !== 'none') { painted = place.contains(n); break; }
      const c = px(cs.backgroundColor); if (c && c[3]! > 0.9) { under = c; inside = place.contains(n); break; }
      if (n === place) break;
    }
    if (painted) continue;
    const fg = px(getComputedStyle(e).color);
    const ar = under && fg ? Number(ratio(fg, under).toFixed(2)) : null;
    if (!inside) out.push(`"${text.slice(0, 30)}" sits straight on the wallpaper`); else if (ar === null || ar < 4.5) out.push(`"${text.slice(0, 30)}" ${ar}:1`);
  }
  return { solid: Number((own?.[3] ?? 0).toFixed(2)), count, out };
});

async function place(b: any, size: string) {
  await tidy(); await wear(SKIN);
  // the wallpaper of the video: the green gradient
  await run('amberx.wallpaper', { kind: 'gradient', gradient: 'sea' });
  const p = await open(b, size);
  await press(p, p.locator('[data-amberx-dock-button="settings"]'), 900);
  const reads = await placeReads(p);
  check('the dock\'s Settings button opens the Settings page', !!reads);
  check('on the green gradient the Settings page is a sheet of its own, not see-through', reads && reads.solid > 0.9, `how solid the page is: ${Math.round((reads?.solid ?? 0) * 100)} %`);
  check(`and every word on it reads on that sheet at AA, none straight on the wallpaper (${reads?.count} pieces)`, reads && reads.count > 0 && reads.out.length === 0, reads?.out);
  await shot(p, 'place-1-settings-on-the-green-gradient');
  check('the page said no error', p.errors.length === 0, p.errors);
  await p.context().close();
  await run('amberx.wallpaper', { kind: 'look' }); await tidy();
}

/* ------------------------------------------------------------------ the run */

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
    const b = await chromium.launch(); closers.push(() => b.close());
    const side = await b.newContext({ viewport: PHONE, deviceScaleFactor: 2 });
    board = await side.newPage();
    const road: Array<[string, string, (b: any, size: string) => Promise<void>]> = [
      ['use', 'Use puts a skin on right away', use],
      ['keys', 'The keyboard closes when it is closed', keys],
      ['names', 'Names fit their background', names],
      ['blink', 'Dialogs and menus do not blink', blink],
      ['place', 'The Settings page reads on any wallpaper', place],
    ];
    for (const size of SIZES_ON) for (const [id, title, go] of road) {
      if (ONLY.length && !ONLY.includes(id)) continue;
      PART = `[${LABEL}, ${size === 'phone' ? 'phone, touch' : 'computer'}] ${title}`;
      console.log(`\n## ${PART}`);
      try { await go(b, size); } catch (e) { check('the part ran to its end', false, String((e as Error)?.stack ?? e).slice(0, 500)); await tidy().catch(() => null); await run('amberx.wallpaper', { kind: 'look' }).catch(() => null); }
    }
    failed = results.filter((c) => !c.ok).length;
    console.log(`\n${failed ? `FAILED ${failed} of ${results.length}` : `all ${results.length} checks passed`} (${LABEL}); the pictures are in ${SHOTS}`);
  } finally {
    for (const c of closers.reverse()) { try { await c(); } catch { /* the rest still close */ } }
  }
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
