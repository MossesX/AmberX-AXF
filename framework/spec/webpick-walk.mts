/**
 * webpick@1 in a real browser: the script the Android apps inject into their overlay WebViews
 * (framework/android/webpick/assets/axf-webpick.js), on a page with every kind of picker (framework/spec/webpick/).
 *
 *   npx -y tsx framework/spec/webpick-walk.mts                 # the walk: phone (touch) + computer, light + dark
 *   npx -y tsx framework/spec/webpick-walk.mts --shots <dir>   # and screenshots of the open lists
 *
 * It is injected the way the apps do it (after the page loaded, as a plain script) and switched on as the overlay
 * does (`axfWebPick.set({ active: true })`). Off (an ordinary app screen) it must leave every control to the browser.
 * A second page (`/old/`) has an older stylesheet without the drop-down's rules and a strict CSP: the script must add
 * its own copy and still draw. Playwright: AXF_PLAYWRIGHT names a playwright-core folder; without one the walk is
 * skipped and says so (framework/spec/check-webpick.mjs checks the rules and the bundle everywhere).
 */
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOOK_ASSET_TYPES, STARTER_SKIN, lookCss, previewLook, type LookAsset } from '../core/amberx-look';
import { pickCss } from '../cli/webpick-bundle.mjs';

const fw = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const here = join(fw, 'spec/webpick');
const args = process.argv.slice(2);
const shotsAt = args.includes('--shots') ? resolve(args[args.indexOf('--shots') + 1] ?? 'webpick-shots') : '';
const bundle = readFileSync(join(fw, 'android/webpick/assets/axf-webpick.js'), 'utf8');

const byRef = new Map<string, LookAsset>();
for (const type of LOOK_ASSET_TYPES) {
  const dir = join(fw, 'assets', type);
  if (!existsSync(dir)) continue;
  for (const n of readdirSync(dir)) if (n.endsWith('.json')) { const a = JSON.parse(readFileSync(join(dir, n), 'utf8')) as LookAsset; if (a?.type === type && a.data) byRef.set(`${type}/${a.id}`, a); }
}
const look = (mode: 'light' | 'dark') => { const l = previewLook((t, id) => byRef.get(`${t}/${id}`) ?? null, STARTER_SKIN, mode); if (!l) throw new Error('the starter skin does not ship whole'); return lookCss(l); };
const fullCss = readFileSync(join(fw, 'ui/axf.css'), 'utf8');
const oldCss = fullCss.replace(pickCss(fullCss), ''); // a page from before the drop-down library

let mode: 'light' | 'dark' = 'light';
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const old = url.pathname.startsWith('/old/');
  const name = url.pathname.replace(/^\/old\//, '/').replace(/^\//, '') || 'index.html';
  const send = (type: string, body: string, extra: Record<string, string> = {}) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', ...extra }); res.end(body); };
  if (name === 'look.css') return send('text/css', look(mode));
  if (name === 'axf.css') return send('text/css', old ? oldCss : fullCss);
  if (['index.html', 'page.css', 'page.mjs'].includes(name)) {
    const type = name.endsWith('.html') ? 'text/html' : name.endsWith('.css') ? 'text/css' : 'text/javascript';
    return send(type, readFileSync(join(here, name), 'utf8'), old && type === 'text/html' ? { 'content-security-policy': "default-src 'self'; style-src 'self'; script-src 'self'" } : {});
  }
  res.writeHead(404); res.end();
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const pwDir = process.env.AXF_PLAYWRIGHT || ['/root/expense-tracker/node_modules/playwright-core'].find((d) => existsSync(join(d, 'package.json')));
if (!pwDir) { console.log('- webpick walk skipped: no Playwright here (set AXF_PLAYWRIGHT)'); server.close(); process.exit(0); }
const { chromium } = createRequire(import.meta.url)(pwDir) as typeof import('playwright-core');

let failed = 0, passed = 0;
const check = (what: string, ok: boolean, more = '') => { if (ok) passed += 1; else { failed += 1; console.error(`✗ ${what}${more ? ` (${more})` : ''}`); } };
const browser = await chromium.launch();
if (shotsAt) mkdirSync(shotsAt, { recursive: true });
const SIZES = [{ name: 'phone', width: 390, height: 844, touch: true }, { name: 'computer', width: 1280, height: 860, touch: false }];
const PANEL = '.fx-pick__panel';

for (const size of SIZES) for (const m of ['light', 'dark'] as const) {
  mode = m;
  const tag = `${size.name} ${m}`;
  const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch, colorScheme: m, deviceScaleFactor: size.touch ? 2 : 1 });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const tap = (sel: string, force = false) => (size.touch ? page.tap(sel, { force, timeout: 5000 }) : page.click(sel, { force, timeout: 5000 }));
  const shot = async (name: string) => { if (shotsAt) { await page.waitForTimeout(350); await page.screenshot({ path: join(shotsAt, `${size.name}-${m}-${name}.png`) }); } };
  const events = () => page.evaluate(() => (window as unknown as { events: string[] }).events.splice(0));
  const open = () => page.locator(PANEL).count();
  const state = () => page.evaluate(() => (window as unknown as { axfWebPick: { state(): { open: string } } }).axfWebPick.state());

  for (const prefix of ['/', '/old/']) {
    const t = `${tag}${prefix === '/old/' ? ' (older page, strict CSP)' : ''}`;
    await page.goto(`${base}${prefix}`);
    await page.waitForSelector('html[data-ready="1"]');
    // as the apps do: after the page loaded, as a plain script; a second time changes nothing
    await page.evaluate(bundle);
    await page.evaluate(bundle);
    check(`${t}: installed once`, await page.evaluate(() => typeof (window as unknown as { axfWebPick?: unknown }).axfWebPick === 'object'));

    // ---- off: an ordinary app screen keeps the browser's own list ----
    await tap('#fruit');
    check(`${t}: off, a tap opens nothing of ours`, (await open()) === 0);
    check(`${t}: off, the select took the focus as usual`, await page.evaluate(() => document.activeElement?.id === 'fruit'));
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());

    // ---- on: the overlay ----
    await page.evaluate(() => (window as unknown as { axfWebPick: { set(o: object): void } }).axfWebPick.set({ active: true, keys: true }));
    await events();
    await tap('#fruit');
    check(`${t}: a tap opens the list`, (await open()) === 1);
    const look1 = await page.locator(PANEL).evaluate((p) => {
      const cs = getComputedStyle(p);
      const probe = document.createElement('i'); probe.style.color = 'var(--fx-surface)'; document.body.append(probe);
      const surface = getComputedStyle(probe).color; probe.remove();
      return { position: cs.position, bg: cs.backgroundColor, surface, options: p.querySelectorAll('[role=option]').length, selected: p.querySelector('[aria-selected=true]')?.textContent ?? '', disabled: p.querySelectorAll('[aria-disabled=true]').length, groups: [...p.querySelectorAll('.fx-pick__grouphead')].map((g) => g.textContent) };
    });
    check(`${t}: drawn as the framework's list (fixed, in the page's theme)`, look1.position === 'fixed' && look1.bg === look1.surface, JSON.stringify(look1));
    check(`${t}: every choice, the current one marked, disabled shown, groups headed`, look1.options === 6 && look1.selected === 'Banana' && look1.disabled === 1 && look1.groups.join() === 'Citrus', JSON.stringify(look1));
    if (size.touch) {
      const h = await page.locator(`${PANEL} [role=option]`).first().evaluate((n) => n.getBoundingClientRect().height);
      check(`${t}: choices sized for a thumb (44 px or more)`, h >= 44, String(h));
    }
    await shot(`fruit-open${prefix === '/old/' ? '-old' : ''}`);
    await tap(`${PANEL} [role=option]:has-text("Lime")`);
    check(`${t}: a pick closes the list`, (await open()) === 0);
    check(`${t}: the select holds the pick`, await page.evaluate(() => (document.getElementById('fruit') as HTMLSelectElement).value === 'lime'));
    const ev1 = await events();
    check(`${t}: the page hears input then change, once each`, ev1.join() === 'input:fruit=lime,change:fruit=lime', ev1.join());
    check(`${t}: the focus is back on the select`, await page.evaluate(() => document.activeElement?.id === 'fruit'));

    // a disabled choice is never picked
    await tap('#fruit');
    await tap(`${PANEL} [role=option]:has-text("Cherry")`, true);
    check(`${t}: a disabled choice is not picked`, await page.evaluate(() => (document.getElementById('fruit') as HTMLSelectElement).value === 'lime') && (await events()).length === 0);
    // a tap outside closes, nothing changes
    await page.mouse.click(5, size.height - 5);
    check(`${t}: a tap outside closes it`, (await open()) === 0 && (await events()).length === 0);
    // Back
    await tap('#fruit');
    const back1 = await page.evaluate(() => (window as unknown as { axfWebPick: { back(): boolean } }).axfWebPick.back());
    const back2 = await page.evaluate(() => (window as unknown as { axfWebPick: { back(): boolean } }).axfWebPick.back());
    check(`${t}: Back closes the list first, then is the page's again`, back1 === true && back2 === false && (await open()) === 0);
    // the same control tapped again closes its list
    await tap('#fruit');
    await tap('#fruit');
    check(`${t}: a second tap on the control closes its list`, (await open()) === 0);
    // keyboard: Enter opens, Escape closes
    await page.focus('#fruit');
    await page.keyboard.press('Enter');
    check(`${t}: Enter opens it`, (await open()) === 1);
    await page.keyboard.press('Escape');
    check(`${t}: Escape closes it`, (await open()) === 0);

    // a long list: a sheet on a phone, a list under the field on a computer; scrolls; search while the window takes typing
    await tap('#long');
    const longLook = await page.locator(PANEL).evaluate((p) => { const l = p.querySelector('.fx-pick__list') as HTMLElement; return { sheet: p.classList.contains('fx-pick__panel--sheet'), search: Boolean(p.querySelector('input[type=search]')), scrolls: l.scrollHeight > l.clientHeight, marked: p.querySelector('[aria-selected=true]')?.textContent ?? '' }; });
    check(`${t}: a long list is a ${size.touch ? 'sheet' : 'list'}, scrolls, has search, marks Norway`, longLook.sheet === size.touch && longLook.search && longLook.scrolls && longLook.marked === 'Norway', JSON.stringify(longLook));
    await shot(`long-open${prefix === '/old/' ? '-old' : ''}`);
    await page.keyboard.type('pe');
    await page.keyboard.press('Enter');
    check(`${t}: search then Enter picks`, await page.evaluate(() => (document.getElementById('long') as HTMLSelectElement).value === 'peru'));
    await events();
    // a window that takes no typing (Phone Connect's): no search box
    await page.evaluate(() => (window as unknown as { axfWebPick: { set(o: object): void } }).axfWebPick.set({ keys: false }));
    await tap('#long');
    check(`${t}: no typing, no search box`, (await page.locator(`${PANEL} input[type=search]`).count()) === 0);
    await page.evaluate(() => (window as unknown as { axfWebPick: { back(): boolean } }).axfWebPick.back());
    await page.evaluate(() => (window as unknown as { axfWebPick: { set(o: object): void } }).axfWebPick.set({ keys: true }));

    // many choices
    await tap('#many');
    await tap(`${PANEL} [role=option]:has-text("Olive")`);
    check(`${t}: many: a pick adds and the list stays open`, (await open()) === 1);
    await page.mouse.click(5, size.height - 5);
    const many = await page.evaluate(() => [...(document.getElementById('many') as HTMLSelectElement).selectedOptions].map((o) => o.value).join());
    check(`${t}: many: both chosen`, many === 'cheese,olive', many);
    const evm = (await events()).join();
    check(`${t}: many: the page heard it`, evm === 'input:many=cheese,change:many=cheese', evm);

    // date, time, date and time, month, week
    await tap('#day');
    check(`${t}: a date opens a month`, (await page.locator(`${PANEL} .fx-pick__day`).count()) >= 28);
    check(`${t}: its day is marked, days past max off`, (await page.locator(`${PANEL} .fx-pick__day.is-selected`).getAttribute('data-date')) === '2026-12-24');
    await shot(`date-open${prefix === '/old/' ? '-old' : ''}`);
    await tap(`${PANEL} [data-date="2026-12-29"]`);
    check(`${t}: date picked`, await page.evaluate(() => (document.getElementById('day') as HTMLInputElement).value === '2026-12-29') && (await events()).join() === 'input:day=2026-12-29,change:day=2026-12-29');

    await tap('#time');
    const times = await page.locator(`${PANEL} [role=option]`).count();
    check(`${t}: a time lists every 15 minutes`, times === 96, String(times));
    check(`${t}: its time is marked`, (await page.locator(`${PANEL} [aria-selected=true]`).getAttribute('data-value')) === '10:00');
    await tap(`${PANEL} [data-value="10:15"]`);
    check(`${t}: time picked`, await page.evaluate(() => (document.getElementById('time') as HTMLInputElement).value === '10:15') && (await events()).length === 2);

    await tap('#when');
    await tap(`${PANEL} [data-date="2026-12-30"]`);
    await page.waitForTimeout(50);
    check(`${t}: date and time: the time comes next`, (await page.locator(`${PANEL} [role=option]`).count()) > 0 && (await events()).length === 0);
    await tap(`${PANEL} [data-value="14:00"]`);
    check(`${t}: date and time picked`, await page.evaluate(() => (document.getElementById('when') as HTMLInputElement).value === '2026-12-30T14:00') && (await events()).length === 2);

    await tap('#month');
    await tap(`${PANEL} [data-date="2026-12-15"]`);
    await tap('#week');
    await tap(`${PANEL} [data-date="2026-12-31"]`);
    const mw = await page.evaluate(() => [(document.getElementById('month') as HTMLInputElement).value, (document.getElementById('week') as HTMLInputElement).value].join());
    check(`${t}: month and week picked`, mw === '2026-12,2026-W53', mw);
    await events();

    // a datalist: suggestions under the field, the field keeps the focus
    await tap('#colour');
    await page.keyboard.type('ap');
    check(`${t}: suggestions for what is typed`, (await page.locator(`${PANEL}[data-axf-webpick=datalist] [role=option]`).count()) === 1);
    await shot(`datalist-open${prefix === '/old/' ? '-old' : ''}`);
    await events();
    await tap(`${PANEL}[data-axf-webpick=datalist] [role=option]`);
    check(`${t}: a suggestion picked`, await page.evaluate(() => (document.getElementById('colour') as HTMLInputElement).value === 'Apricot' && document.activeElement?.id === 'colour') && (await events()).join() === 'input:colour=Apricot,change:colour=Apricot');
    check(`${t}: and closed`, (await state()).open === '');
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());

    // a menu the page draws itself still works
    await tap('#own-menu');
    check(`${t}: the page's own menu opens`, await page.evaluate(() => !document.getElementById('own-list')!.hidden));
    await tap('#own-menu');

    // switched off again: nothing of ours, and an open list goes
    await tap('#fruit');
    await page.evaluate(() => (window as unknown as { axfWebPick: { set(o: object): void } }).axfWebPick.set({ active: false }));
    check(`${t}: off closes an open list`, (await open()) === 0);
    await tap('#fruit');
    check(`${t}: off again, the browser's own list`, (await open()) === 0);
  }
  check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
  await ctx.close();
}
await browser.close();
server.close();
console.log(`${failed ? '✗' : '✓'} webpick walk: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
