/**
 * The Skin Manager (the desktop plugin `skins`, amberx-skin-library@1), proven in a real browser: the real new console
 * as its own process on a throwaway Postgres 16 (`server/walls-stage.ts`), Chromium driving the page it serves, two
 * signing doors (the owner and a second user).
 *
 *   npx tsx apps/devconsole/skin-manager.clickthrough.test.ts [--shots <dir>] [--only manager,copy,users,phone]
 *
 *   manager  the dock's Skins button opens it; every skin is a card whose picture wears that skin's own colours;
 *            Try on (a window open) puts the whole page in it at once, Put it back and Keep; a card's bigger look;
 *            "try on the neon skin" by voice; light and dark
 *   copy     a copy is made, its main color and corners changed (the picture and the desktop follow), and deleted
 *            while in use after the question: the desktop goes back to the skin it came from
 *   users    the second user has the Skin Manager too; what she tries on or uses never changes the owner's desktop
 *   phone    the page on a phone: one card a row, presses a finger's size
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

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name: string): string | null => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] ?? '' : null; };
const SHOTS = resolve(arg('shots') ?? join(tmpdir(), 'axf-skin-manager-clickthrough'));
const ONLY = (arg('only') ?? '').split(',').map((x) => x.trim()).filter(Boolean);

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
        const { 'content-security-policy': _csp, ...rest } = up.headers;
        res.writeHead(up.statusCode ?? 502, rest); up.pipe(res);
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
  let going = 0;
  page.on('request', () => { going += 1; });
  for (const ev of ['requestfinished', 'requestfailed']) page.on(ev, () => { going = Math.max(0, going - 1); });
  const wait = page.waitForTimeout.bind(page);
  page.waitForTimeout = async (ms: number) => { await wait(ms); for (let i = 0; i < 100 && going > 0; i++) await wait(100); if (ms >= 300) await wait(150); };
}
async function open(browser: any, who: string, size: string, scheme = 'light', init = '') {
  const ctx = await browser.newContext({ ...SIZES[size], colorScheme: scheme });
  await ctx.addInitScript(NAMED + init);
  const page = await ctx.newPage();
  quiet(page);
  await page.goto(`${S[who]}/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);
  return page;
}
const shot = async (target: any, name: string) => { mkdirSync(SHOTS, { recursive: true }); await target.screenshot({ path: join(SHOTS, `${name}.png`) }); };
const tidy = async (who: string) => {
  await run(who, 'amberx.desktop.settings.close', {}); await run(who, 'amberx.settings.all.close', {}); await run(who, 'amberx.tips.close', {}); await run(who, 'amberx.skins.close', {}); await run(who, 'amberx.skins.putback', {});
  for (const w of (await shell(who)).workspace.windows) await run(who, 'amberx.window.close', { window: w.key ?? w.app });
};
const picBg = (page: any, id: string) => page.evaluate((s: string) => { const n = document.querySelector(`.amberx-skinpic[data-axf-skin-card="${s}"]`); return n ? getComputedStyle(n.querySelector('.amberx-skinpic__btn') as Element).backgroundColor : null; }, id);
const rootSkin = (page: any) => page.evaluate(() => document.documentElement.getAttribute('data-fx-skin'));
const pressAt = async (p: any, address: string) => { const loc = p.locator(`[data-axf-target="${address}"]`).first(); await loc.scrollIntoViewIfNeeded(); await loc.click(); await p.waitForTimeout(800); };
const PAGE = 'view:amberx-desktop/panel:skins';
const btn = (id: string) => `${PAGE}/button:${id}`;
const card = (id: string, b: string) => `${PAGE}/grid:list/row:${id}/button:${b}`;

/* ================================================================== manager */

async function manager() {
  await tidy('brett');
  await run('brett', 'amberx.skins.reset', {});
  const b = await chromium.launch(); closers.push(() => b.close());
  for (const scheme of ['light', 'dark']) {
    const p = await open(b, 'brett', 'desktop', scheme);
    await run('brett', 'amberx.open', { app: 'notes' }).catch(() => null);
    await p.locator('[data-amberx-dock-button="skins"]').first().click(); await p.waitForTimeout(1200);
    const win = await p.locator('#amberx-windows [data-axf-window="skins"]').count();
    check(`${scheme}: the dock's Skins button opens the Skin Manager's window`, win === 1, win);
    const cards = await p.locator('.amberx-skincard').count();
    check(`${scheme}: every skin is a card`, cards >= 10, cards);
    const [h, n] = [await picBg(p, 'harbor'), await picBg(p, 'neon')];
    check(`${scheme}: each picture wears its own skin's colours`, !!h && !!n && h !== n, [h, n]);
    await shot(p, `manager-${scheme}`);
    if (scheme === 'light') {
      const before = await rootSkin(p);
      const windows = await p.locator('#amberx-windows .fx-window').count();
      await pressAt(p, card('coral', 'try-coral'));
      check('Try on puts the whole page in the skin at once, with the windows still open', (await rootSkin(p)) === 'coral' && (await p.locator('#amberx-windows .fx-window').count()) === windows, [before, await rootSkin(p)]);
      check('a note says it is tried on, with Keep and Put it back', (await p.locator(`[data-axf-target="${btn('keep')}"]`).count()) === 1);
      await shot(p, 'manager-trying-coral');
      await pressAt(p, btn('putback'));
      check('Put it back goes back', (await rootSkin(p)) === before, await rootSkin(p));
      await pressAt(p, card('sage', 'try-sage'));
      await pressAt(p, btn('keep'));
      check('Keep uses it', (await shell('brett')).look?.skin?.id === 'sage' && (await rootSkin(p)) === 'sage');
      await pressAt(p, card('harbor', 'open'));
      check('a card opens to a bigger look, light and dark', (await p.locator('.amberx-skinbig').count()) === 2);
      await shot(p, 'manager-bigger-look');
      await pressAt(p, `${PAGE}/panel:look/button:close`);
      const said = await post('brett', '/api/shell/voice', { text: 'try on the neon skin' });
      await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(800);
      check('"try on the neon skin", by voice, tries it on', said.ok !== false && (await rootSkin(p)) === 'neon', [said.said, await rootSkin(p)]);
      await post('brett', '/api/shell/voice', { text: 'put it back' });
    }
    check(`${scheme}: the page said no error`, p.errors.length === 0, p.errors);
    await p.context().close();
  }
}

/* ================================================================== copy */

async function copy() {
  await tidy('brett');
  const b = await chromium.launch(); closers.push(() => b.close());
  const p = await open(b, 'brett', 'desktop', 'light');
  await run('brett', 'amberx.open', { app: 'skins' }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(800);
  const made = await run('brett', 'amberx.skins.copy', { skin: 'harbor', name: 'Click copy' });
  check('a copy is made and its editor opens', made.ok && !!made.copy, made);
  await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(900);
  check('the editor is on screen with its fields', (await p.locator(`[data-axf-page-dialog="edit"]`).count()) === 1);
  const before = await picBg(p, made.copy);
  await run('brett', 'amberx.skins.change', { copy: made.copy, part: 'accent', value: '#0f766e' });
  await run('brett', 'amberx.skins.change', { copy: made.copy, part: 'corners', value: 'square' });
  await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(900);
  const after = await picBg(p, made.copy);
  check('its live picture follows the change', !!after && after !== before && /15, 118, 110/.test(after), [before, after]);
  await shot(p, 'copy-editor');
  await run('brett', 'amberx.skins.use', { skin: made.copy, scheme: 'light' });
  await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(900);
  check('in use, the desktop wears the copy', (await rootSkin(p)) === made.copy);
  await run('brett', 'amberx.skins.ask', { copy: made.copy });
  await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(700);
  check('Delete asks first', (await p.locator(`[data-axf-page-dialog="ask"]`).count()) === 1);
  await shot(p, 'copy-delete-question');
  await pressAt(p, btn('delete'));
  await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(900);
  check('deleted in use, the desktop goes back to the skin it came from', (await rootSkin(p)) === 'harbor', await rootSkin(p));
  check('the page said no error', p.errors.length === 0, p.errors);
  await p.context().close();
}

/* ================================================================== users */

async function users() {
  await tidy('brett'); await tidy('ann');
  await run('brett', 'amberx.skins.use', { skin: 'harbor', scheme: 'system' });
  const icons = (await shell('ann')).desktop?.tiles?.map((t: any) => t.id) ?? [];
  check('the second user has the Skin Manager on her desktop', icons.includes('skins'), icons);
  const tried = await run('ann', 'amberx.skins.try', { skin: 'neon' });
  check('what she tries on is hers alone', tried.ok && (await shell('ann')).look?.skin?.id === 'neon' && (await shell('brett')).look?.skin?.id === 'harbor');
  await run('ann', 'amberx.skins.keep', {});
  check('what she uses is hers alone', (await shell('ann')).look?.skin?.id === 'neon' && (await shell('brett')).look?.skin?.id === 'harbor');
  const offer = await run('ann', 'amberx.skins.offer', { copy: 'x' });
  check('she cannot offer a skin to everybody', offer.ok === false);
  const b = await chromium.launch(); closers.push(() => b.close());
  const p = await open(b, 'ann', 'desktop', 'light');
  await run('ann', 'amberx.open', { app: 'skins' }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(900);
  check('her page has no For everybody section', (await p.locator('[data-axf-section="everybody"]').count()) === 0 && (await p.locator('.amberx-skincard').count()) >= 10);
  await shot(p, 'user-ann');
  check('the page said no error', p.errors.length === 0, p.errors);
  await p.context().close();
}

/* ================================================================== phone */

async function phone() {
  await tidy('brett');
  const b = await chromium.launch(); closers.push(() => b.close());
  for (const scheme of ['light', 'dark']) {
    const p = await open(b, 'brett', 'phone', scheme);
    await run('brett', 'amberx.open', { app: 'skins' }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(1000);
    const widths = await p.evaluate(() => [...document.querySelectorAll('.amberx-skincard')].slice(0, 3).map((n) => Math.round(n.getBoundingClientRect().left)));
    check(`${scheme}: one card a row on a phone`, widths.length >= 2 && new Set(widths).size === 1, widths);
    const small = await p.evaluate(() => [...document.querySelectorAll('.amberx-skincard button')].filter((n) => { const r = n.getBoundingClientRect(); return r.width && r.height && r.height < 43.5; }).length);
    check(`${scheme}: every press on a card is a finger's size`, small === 0, small);
    await shot(p, `phone-${scheme}`);
    check(`${scheme}: the page said no error`, p.errors.length === 0, p.errors);
    await p.context().close();
  }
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
    const opened = await run('brett', 'amberx.users.open', { by: 'clickthrough' });
    if (!opened.ok) throw new Error(`AmberX could not be opened to users: ${opened.message}`);
    const road: Array<[string, string, () => Promise<void>]> = [
      ['manager', 'The Skin Manager: cards, try on, keep, voice', manager],
      ['copy', 'A copy: changed, used and deleted', copy],
      ['users', 'Each person their own', users],
      ['phone', 'On a phone', phone],
    ];
    for (const [id, title, go] of road) {
      if (ONLY.length && !ONLY.includes(id)) continue;
      PART = title;
      console.log(`\n## ${title}`);
      const before = results.length;
      try { await go(); } catch (e) { check(`${title}: the part ran to its end`, false, String((e as Error)?.stack ?? e).slice(0, 600)); }
      const mine = results.slice(before);
      console.log(`   ${mine.filter((c) => c.ok).length} of ${mine.length} passed`);
    }
    failed = results.filter((c) => !c.ok).length;
    console.log(`\n${failed ? `FAILED ${failed} of ${results.length}` : `all ${results.length} checks passed`}; the pictures are in ${SHOTS}`);
  } finally {
    for (const c of closers.reverse()) { try { await c(); } catch { /* the rest is still closed */ } }
  }
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
