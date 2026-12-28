/**
 * Skins on the desktop, proven in a real browser (desk-skin@1, the skins library framework/libs/skins): the real new
 * console as its own process on a throwaway Postgres 16 (`server/walls-stage.ts`), Chromium driving the page it
 * serves, two signing doors (the owner and a second user).
 *
 *   npx tsx apps/devconsole/skins.clickthrough.test.ts [--shots <dir>] [--only live,apps,users,phone,preview]
 *
 *   live     a skin picked in Settings changes the open windows at once: no reload, the words typed in a window kept,
 *            the title bars, window buttons, dock and wallpaper are the new skin's
 *   apps     every app and plugin there is today (every icon on the desktop) opened in four skins, light and dark: its
 *            window wears the skin (title bar, window edge, scroll bars), it sets no colour, size or font of its own,
 *            and it shows no error. The list is written to <shots>/apps.json for the report
 *   users    a skin the owner picks never changes the second user's, and hers never changes his
 *   phone    in the phone app the tab bar's colours are handed over, the window buttons are a finger's size, and the
 *            window bar follows the person's own size over the skin's
 *   preview  the skin preview shows every preset's sample desktop (two windows, one on top, the dock, icons, a menu
 *            and a status bar), light and dark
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
const SHOTS = resolve(arg('shots') ?? join(tmpdir(), 'axf-skins-clickthrough'));
const ONLY = (arg('only') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const PRESETS: string[] = skinsLibrary.skins.presets;
/** Four presets that differ in every part a skin sets the most: the apps are seen in each, light and dark. */
const SEEN_IN = ['harbor', 'terminal', 'neon', 'coral'];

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
  await run(who, 'amberx.desktop.settings.close', {}); await run(who, 'amberx.settings.all.close', {}); await run(who, 'amberx.tips.close', {}); await run(who, 'amberx.skins.close', {});
  for (const w of (await shell(who)).workspace.windows) await run(who, 'amberx.window.close', { window: w.key ?? w.app });
};
const lookOf = (page: any) => page.evaluate(() => {
  const root = document.documentElement;
  const w = document.querySelector('#amberx-windows .fx-window.is-focused') ?? document.querySelector('#amberx-windows .fx-window');
  const bar = w?.querySelector('.fx-window__title');
  const attrs = Object.fromEntries([...root.attributes].filter((a) => a.name.startsWith('data-fx-desk-')).map((a) => [a.name.replace('data-fx-desk-', ''), a.value]));
  const dock = document.querySelector('.amberx-dock');
  const art = document.querySelector('.amberx-tile .amberx-art');
  return {
    skin: root.getAttribute('data-fx-skin'), scheme: root.getAttribute('data-fx-scheme'), attrs,
    bar: bar ? getComputedStyle(bar).backgroundColor : null, barText: bar ? getComputedStyle(bar).color : null,
    win: w ? { radius: getComputedStyle(w).borderTopLeftRadius, edge: getComputedStyle(w).borderTopWidth, shadow: getComputedStyle(w).boxShadow.slice(0, 40) } : null,
    dock: dock ? { radius: getComputedStyle(dock).borderTopLeftRadius, width: Math.round(dock.getBoundingClientRect().width) } : null,
    tile: art ? getComputedStyle(art).borderTopLeftRadius : null,
    wall: getComputedStyle(document.querySelector('.amberx-desk') ?? document.body).backgroundImage.slice(0, 60),
  };
});
/** What in a window sets a look of its own: an inline colour, size or font on any element of it. */
const ownLook = (page: any) => page.evaluate(() => {
  const out: string[] = [];
  for (const w of document.querySelectorAll('#amberx-windows .fx-window')) {
    for (const e of w.querySelectorAll('[style]')) {
      const s = e.getAttribute('style') ?? '';
      if (/(?:^|;)\s*(?:color|background(?:-color)?|font(?:-family|-size)?|border(?:-color)?|box-shadow)\s*:/i.test(s)) out.push(`${w.getAttribute('data-axf-window')}: <${e.tagName.toLowerCase()} style="${s.slice(0, 80)}">`);
    }
  }
  return out;
});
/** Visible things a finger presses that are under 44 px either way, in the windows. */
const small = (page: any) => page.evaluate(() => {
  const out: string[] = [];
  for (const e of document.querySelectorAll('#amberx-windows .fx-window__title :is(button, [role=button], [data-fx-row])')) {
    const r = e.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(e).display === 'none') continue;
    if (r.width < 43.5 || r.height < 43.5) out.push(`${Math.round(r.width)}x${Math.round(r.height)} ${String(e.className).split(' ').slice(0, 2).join('.')} ${e.getAttribute('aria-label') ?? ''}`);
  }
  return out;
});

/* ================================================================== live: a pick changes what is open, at once */

async function live() {
  await tidy('brett'); await run('brett', 'amberx.appearance.skin', { skin: 'harbor' }); await run('brett', 'amberx.appearance.side', { side: 'light' });
  const b = await chromium.launch(); closers.push(() => b.close());
  const p = await open(b, 'brett', 'desktop', 'light');
  const at = (address: string) => p.locator(`[data-axf-target="${address}"]`).first();
  const press = async (loc: any) => { await loc.scrollIntoViewIfNeeded(); await loc.click(); await p.waitForTimeout(700); };
  // two windows open (the second opened by its command: the first covers its icon), then the page as it comes
  await press(at('view:amberx-desktop/button:build-studio'));
  await run('brett', 'amberx.open', { app: 'sandbox' }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(600);
  // something typed in a window that is open: it has to be there after the skin changed
  const field = p.locator('#amberx-windows .fx-window.is-focused :is(input[type="text"], input:not([type]), textarea, input[type="search"]):not([disabled])').first();
  const typed = (await field.count()) > 0 ? 'Typed before the skin changed' : '';
  if (typed) await field.fill(typed);
  // (the field by its own address and window, so it is the same field after another window comes up)
  const fieldAt = typed ? await field.evaluate((n: Element) => [n.getAttribute('data-axf-target'), n.closest('[data-axf-window-key]')?.getAttribute('data-axf-window-key')]) : null;
  const sameField = () => p.locator(`[data-axf-window-key="${fieldAt?.[1]}"] [data-axf-target="${fieldAt?.[0]}"]`).first();
  await p.evaluate(() => { (window as any).__sameDocument = 'yes'; });
  const before = await lookOf(p);
  await shot(p, 'live-1-harbor-light');
  // the skin is said by voice, as from the phone, while the windows stay open and the words typed stay in their field;
  // the page draws again on its next answer (here: the other window brought up from the dock) and wears it, with no reload
  await p.waitForTimeout(1200);
  const said = await post('brett', '/api/shell/voice', { text: 'use the terminal skin' });
  check('"use the terminal skin" is understood', said.ok !== false, said);
  const other = await p.evaluate(() => document.querySelector('#amberx-windows .fx-window:not(.is-focused)')?.getAttribute('data-axf-window'));
  await p.locator(`[data-amberx-dock-app="${other}"]`).first().click(); await p.waitForTimeout(900);
  const after = await lookOf(p);
  await shot(p, 'live-2-terminal-light');
  check('the page was not loaded again', (await p.evaluate(() => (window as any).__sameDocument)) === 'yes');
  check('the open windows are still open', (await p.locator('#amberx-windows .fx-window').count()) === 2);
  if (typed) check(`the words typed in a window are kept (${fieldAt?.[0]})`, (await sameField().inputValue().catch(() => '')) === typed, await sameField().inputValue().catch(() => '(gone)'));
  else check('(no window open here has a text field to type in; Build Studio and Sandbox opened)', true);
  check('the skin in force is the one picked', after.skin === 'terminal', after.skin);
  check('the title bar changed with it (fill and words)', after.bar !== before.bar && after.attrs['titlebar-fill'] === 'bg', [before.bar, after.bar, after.attrs['titlebar-fill']]);
  check('the window edge changed with it (square corners)', after.win?.radius === '0px' && before.win?.radius !== '0px', [before.win, after.win]);
  check('the window buttons changed with it (bare glyphs)', after.attrs['buttons-shape'] === 'glyph' && before.attrs['buttons-shape'] === 'square', [before.attrs['buttons-shape'], after.attrs['buttons-shape']]);
  check('the dock changed with it (edge to edge)', after.attrs['dock-style'] === 'edge' && (after.dock?.width ?? 0) >= 1400, after.dock);
  check('the icons changed with it', after.attrs['icons-tile'] === 'square' && before.attrs['icons-tile'] === 'rounded', [before.attrs['icons-tile'], after.attrs['icons-tile']]);
  check('the wallpaper changed with it (the skin\'s own for light)', after.attrs.wall === 'paper' && before.attrs.wall === 'horizon', [before.attrs.wall, after.attrs.wall]);
  // the other side, picked in Settings (the Appearance box), then back to the windows from the dock
  await press(p.locator('[data-amberx-dock-button="settings"]').first());
  await press(at('view:amberx-desktop/tab:screen=settings/part:appearance/button:side-dark'));
  await press(at('view:amberx-desktop/tab:screen=settings/button:desktop'));
  await press(p.locator('[data-amberx-dock-app="sandbox"]').first());
  const dark = await lookOf(p);
  check('dark, picked in Settings: the skin\'s own dark wallpaper and its dark colours, still no reload', dark.scheme === 'dark' && dark.attrs.wall === 'scan' && dark.bar !== after.bar && dark.win?.radius === '0px' && (await p.evaluate(() => (window as any).__sameDocument)) === 'yes', dark);
  await shot(p, 'live-3-terminal-dark');
  // a window opened later starts in it
  await press(p.locator('[data-amberx-dock-button="desktop"]').first());
  const tiles = (await shell('brett')).desktop.tiles.map((t: any) => t.id).filter((id: string) => !['build-studio', 'sandbox'].includes(id));
  if (tiles[0]) {
    await press(at(`view:amberx-desktop/button:${tiles[0]}`));
    const later = await lookOf(p);
    check(`a window opened later (${tiles[0]}) starts in the skin`, later.skin === 'terminal' && later.attrs['titlebar-fill'] === 'bg' && later.win?.radius === '0px', later);
    await shot(p, 'live-4-opened-later');
  }
  check('the page said no error', p.errors.length === 0, p.errors);
}

/* ================================================================== apps: every app and plugin, in four skins, light and dark */

async function apps() {
  await tidy('brett');
  const tiles: Array<{ id: string; label: string }> = (await shell('brett')).desktop.tiles.map((t: any) => ({ id: t.id, label: t.label }));
  check('there are apps and plugins on the desktop to see', tiles.length >= 3, tiles);
  const seen: Record<string, Record<string, string>> = {};
  const b = await chromium.launch(); closers.push(() => b.close());
  for (const skin of SEEN_IN) for (const side of ['light', 'dark']) {
    await run('brett', 'amberx.appearance.skin', { skin }); await run('brett', 'amberx.appearance.side', { side });
    const p = await open(b, 'brett', 'desktop', side);
    let bar0: string | null = null;
    for (const t of tiles) {
      await tidy('brett');
      const r = await run('brett', 'amberx.open', { app: t.id });
      await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(600);
      const l = await lookOf(p);
      const own = await ownLook(p);
      const errs = p.errors.splice(0);
      const ok = r.ok !== false && l.skin === skin && l.scheme === side && !!l.bar && own.length === 0 && errs.length === 0;
      bar0 ??= l.bar;
      (seen[t.id] ??= {})[`${skin}-${side}`] = ok ? 'seen' : `NOT: ${JSON.stringify({ opened: r.ok, skin: l.skin, scheme: l.scheme, bar: l.bar, own, errs }).slice(0, 300)}`;
      check(`${t.label} in ${skin}, ${side}: wears the skin, no look of its own, no error`, ok, seen[t.id]![`${skin}-${side}`]);
      check(`  its title bar is the skin's, the same as every other app's here`, l.bar === bar0, [l.bar, bar0]);
      await shot(p, `apps-${skin}-${side}-${t.id}`);
    }
    await p.context().close();
  }
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(join(SHOTS, 'apps.json'), `${JSON.stringify({ skins: SEEN_IN, sides: ['light', 'dark'], apps: tiles.map((t) => ({ ...t, seen: seen[t.id] })) }, null, 2)}\n`);
  await tidy('brett');
}

/* ================================================================== users: each their own */

async function users() {
  await tidy('brett'); await tidy('ann');
  await run('ann', 'amberx.appearance.skin', { skin: 'meadow' });
  await run('brett', 'amberx.appearance.skin', { skin: 'neon' });
  const ann = await shell('ann'); const brett = await shell('brett');
  check('the owner wears the skin he picked', brett.look?.skin?.id === 'neon', brett.look?.skin);
  check('the second user keeps hers', ann.look?.skin?.id === 'meadow', ann.look?.skin);
  await run('ann', 'amberx.appearance.skin', { skin: 'coral' });
  check('and hers never changes his', (await shell('brett')).look?.skin?.id === 'neon' && (await shell('ann')).look?.skin?.id === 'coral');
  await run('ann', 'amberx.appearance.skin', { skin: 'default' });
}

/* ================================================================== phone: the app's bars, a finger's size, the person's own size wins */

async function phone() {
  await tidy('brett'); await run('brett', 'amberx.appearance.skin', { skin: 'daybreak' }); await run('brett', 'amberx.appearance.side', { side: 'light' });
  const bridge = `window.__theme = []; window.axfNativeHost = { info: () => JSON.stringify({ ok: true, features: ['leave', 'theme'] }), leave: () => JSON.stringify({ ok: true }), theme: (j) => { window.__theme.push(JSON.parse(j)); return JSON.stringify({ ok: true }); } };`;
  const b = await chromium.launch(); closers.push(() => b.close());
  await run('brett', 'amberx.open', { app: 'build-studio' });
  const p = await open(b, 'brett', 'phone', 'light', bridge);
  const told = await p.evaluate(() => (window as any).__theme);
  const look = (await shell('brett')).look;
  check('the phone app is handed the tab bar\'s colours (the skin\'s phone part: the accent for Daybreak)', told.length >= 1 && told.at(-1)['--fx-surface'] === look.phone.light['--fx-surface'] && /^#|^rgb/.test(told.at(-1)['--fx-surface']), [told, look.phone?.light]);
  check('the window buttons on a phone are a finger\'s size in the skin', (await small(p)).length === 0, await small(p));
  await shot(p, 'phone-daybreak-light');
  // the skin's bar is its own; the person's own Large wins over it
  const h0 = await p.evaluate(() => Math.round(document.querySelector('#amberx-windows .fx-window__title')?.getBoundingClientRect().height ?? 0));
  await run('brett', 'amberx.window.bar', { size: 'large' }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(600);
  const h1 = await p.evaluate(() => Math.round(document.querySelector('#amberx-windows .fx-window__title')?.getBoundingClientRect().height ?? 0));
  check('the person\'s own window bar size wins over the skin\'s', h1 > h0, [h0, h1]);
  await run('brett', 'amberx.window.bar', { size: 'medium' });
  // dark: told again with the dark side
  await run('brett', 'amberx.appearance.side', { side: 'dark' }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(600);
  const told2 = await p.evaluate(() => (window as any).__theme);
  check('dark: the phone app is handed the dark side\'s colours', told2.at(-1)?.['--fx-surface'] === look.phone.dark['--fx-surface'], [told2.at(-1), look.phone?.dark]);
  check('nothing on a phone is under a finger\'s size in the dark side either', (await small(p)).length === 0, await small(p));
  await shot(p, 'phone-daybreak-dark');
  check('the page said no error', p.errors.length === 0, p.errors);
  await tidy('brett');
}

/* ================================================================== preview: every preset's sample desktop */

async function preview() {
  await tidy('brett'); await run('brett', 'amberx.appearance.skin', { skin: 'default' });
  const b = await chromium.launch(); closers.push(() => b.close());
  for (const side of ['light', 'dark']) {
    await run('brett', 'amberx.appearance.side', { side });
    const p = await open(b, 'brett', 'desktop', side);
    await p.locator('[data-amberx-dock-button="skins"]').first().click(); await p.waitForTimeout(800);
    for (const id of PRESETS) {
      await run('brett', 'amberx.skins.show', { skin: id }); await run('brett', 'amberx.skins.scheme', { scheme: side });
      await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(700);
      const card = p.locator('[data-axf-sample="desktop"]').first();
      const has = await p.evaluate(() => { const d = document.querySelector('[data-axf-sample="desktop"] .amberx-skindesk'); return d ? { windows: d.querySelectorAll('.fx-window').length, top: d.querySelectorAll('.fx-window.is-focused').length, dock: d.querySelectorAll('.amberx-dock .amberx-dock__item').length, icons: d.querySelectorAll('.amberx-tile').length, menu: d.querySelectorAll('.fx-menubar').length, status: d.querySelectorAll('.fx-statusbadges').length, skin: document.documentElement.getAttribute('data-fx-skin'), parts: document.querySelectorAll('[data-axf-sample="desktop"] .fx-facts__label').length } : null; });
      check(`${id}, ${side}: the preview shows two windows (one on top), the dock, icons, a menu and a status bar, and every part in words`, has && has.windows === 2 && has.top === 1 && has.dock >= 3 && has.icons >= 3 && has.menu === 2 && has.status === 1 && has.skin === id && has.parts === 11, has);
      if ((await card.count()) > 0) { await card.scrollIntoViewIfNeeded(); await shot(card, `preview-${id}-${side}`); }
    }
    check(`${side}: the page said no error`, p.errors.length === 0, p.errors);
    await p.context().close();
  }
  await run('brett', 'amberx.skins.close', {}); await run('brett', 'amberx.appearance.side', { side: 'system' });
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
      ['live', 'A pick changes what is open, at once', live],
      ['users', 'Each person their own skin', users],
      ['phone', 'The phone app', phone],
      ['preview', 'The skin preview: every preset, light and dark', preview],
      ['apps', 'Every app and plugin, in four skins, light and dark', apps],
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
