/**
 * The drop-down library's demo page, served and walked in a real browser (dropdown@1).
 *
 *   npx -y tsx framework/spec/dropdown-demo.mts                 # click-through checks, phone + computer, light + dark
 *   npx -y tsx framework/spec/dropdown-demo.mts --shots <dir>   # and screenshots of every state
 *   npx -y tsx framework/spec/dropdown-demo.mts --serve         # just serve it (prints the address)
 *
 * The page is framework/libs/dropdown/demo/{index.html,demo.mjs} (this runner lives in spec/ so apps never bake it) with the framework's stylesheet and the starter skin's
 * look (framework/core/amberx-look.ts), light or dark (`/look.css?mode=dark`). Playwright: AXF_PLAYWRIGHT names a
 * playwright-core folder; without one the walk is skipped and says so (the rules are checked by
 * framework/spec/check-dropdown.mjs everywhere).
 */
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOOK_ASSET_TYPES, STARTER_SKIN, lookCss, previewLook, type LookAsset } from '../core/amberx-look';

const fw = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const here = join(fw, 'libs/dropdown/demo');
const args = process.argv.slice(2);
const shotsAt = args.includes('--shots') ? resolve(args[args.indexOf('--shots') + 1] ?? 'dropdown-shots') : '';

const byRef = new Map<string, LookAsset>();
for (const type of LOOK_ASSET_TYPES) {
  const dir = join(fw, 'assets', type);
  if (!existsSync(dir)) continue;
  for (const n of readdirSync(dir)) if (n.endsWith('.json')) { const a = JSON.parse(readFileSync(join(dir, n), 'utf8')) as LookAsset; if (a?.type === type && a.data) byRef.set(`${type}/${a.id}`, a); }
}
const skin = process.env.AXF_DEMO_SKIN || STARTER_SKIN;
const css = (mode: 'light' | 'dark') => { const l = previewLook((t, id) => byRef.get(`${t}/${id}`) ?? null, skin, mode); if (!l) throw new Error(`the skin ${skin} does not ship whole`); return lookCss(l); };

const files: Record<string, [string, () => string]> = {
  '/': ['text/html', () => readFileSync(join(here, 'index.html'), 'utf8')],
  '/demo.mjs': ['text/javascript', () => readFileSync(join(here, 'demo.mjs'), 'utf8')],
  '/dropdown.mjs': ['text/javascript', () => readFileSync(join(fw, 'core/dropdown.mjs'), 'utf8')],
  '/axf.css': ['text/css', () => readFileSync(join(fw, 'ui/axf.css'), 'utf8')],
};
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === '/look.css') { res.writeHead(200, { 'content-type': 'text/css' }); res.end(css(url.searchParams.get('mode') === 'dark' ? 'dark' : 'light')); return; }
  const f = files[url.pathname];
  if (!f) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': f[0], 'cache-control': 'no-store' });
  res.end(f[1]());
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;
if (args.includes('--serve')) { console.log(`dropdown demo: ${base}/`); await new Promise(() => {}); }

const pwDir = process.env.AXF_PLAYWRIGHT || ['/root/expense-tracker/node_modules/playwright-core'].find((d) => existsSync(join(d, 'package.json')));
if (!pwDir) { console.log('- dropdown demo walk skipped: no Playwright here (set AXF_PLAYWRIGHT)'); server.close(); process.exit(0); }
const { chromium } = createRequire(import.meta.url)(pwDir) as typeof import('playwright-core');

let failed = 0, passed = 0;
const check = (what: string, ok: boolean, more = '') => { if (ok) passed += 1; else { failed += 1; console.error(`✗ ${what}${more ? ` (${more})` : ''}`); } };
const browser = await chromium.launch();
const SIZES = [{ name: 'phone', width: 390, height: 844, touch: true }, { name: 'computer', width: 1280, height: 860, touch: false }];
if (shotsAt) mkdirSync(shotsAt, { recursive: true });

for (const size of SIZES) for (const mode of ['light', 'dark'] as const) {
  const tag = `${size.name} ${mode}`;
  const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch, colorScheme: mode, deviceScaleFactor: size.touch ? 2 : 1 });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.route('**/look.css', (r) => r.continue({ url: `${base}/look.css?mode=${mode}` }));
  await page.goto(`${base}/`);
  await page.waitForSelector('#one');
  const shot = async (name: string) => { if (shotsAt) await page.waitForTimeout(400); if (shotsAt) await page.screenshot({ path: join(shotsAt, `${size.name}-${mode}-${name}.png`), fullPage: name === 'page' }); };
  // tap targets on a phone (measured first: a full-page screenshot resets the touch emulation for a moment)
  if (size.touch) {
    const h = await page.locator('#one').evaluate((n) => [n.getBoundingClientRect().height, matchMedia('(pointer: coarse)').matches, getComputedStyle(n).minHeight]);
    check(`[${tag}] the field is at least 44 px tall to a finger`, h[0] >= 44, JSON.stringify(h));
  }
  await shot('page');
  const panel = page.locator('.fx-pick__panel');
  const inView = async () => page.evaluate(() => { const p = document.querySelector('.fx-pick__panel'); if (!p) return false; const r = p.getBoundingClientRect(); return r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 0.5 && r.right <= innerWidth + 0.5 && r.height > 0; });

  // one choice: open, screen reader attributes, keyboard, pick
  const one = page.locator('#one');
  check(`[${tag}] the field is a closed combobox that opens a listbox`, (await one.getAttribute('role')) === 'combobox' && (await one.getAttribute('aria-expanded')) === 'false' && (await one.getAttribute('aria-haspopup')) === 'listbox');
  await one.click();
  check(`[${tag}] a press opens the list, in the page (not a window of its own), whole on the screen`, (await panel.count()) === 1 && (await one.getAttribute('aria-expanded')) === 'true' && await inView());
  const opts = page.locator('.fx-pick__option');
  check(`[${tag}] each choice says its place in the list and whether it is chosen`, (await opts.nth(1).getAttribute('aria-posinset')) === '2' && (await opts.nth(1).getAttribute('aria-setsize')) === '3' && (await opts.nth(1).getAttribute('aria-selected')) === 'true');
  await shot('one-open');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  check(`[${tag}] Arrow down and Enter pick the next choice and close the list`, (await panel.count()) === 0 && (await one.innerText()).includes('Large') && (await page.locator('#demo-said').innerText()) === 'Size: l');
  check(`[${tag}] the focus goes back to the field`, await one.evaluate((n) => document.activeElement === n));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  check(`[${tag}] Escape closes without changing it`, (await panel.count()) === 0 && (await one.innerText()).includes('Large'));
  await one.click();
  await page.locator('h1').click();
  check(`[${tag}] a tap outside closes it`, (await panel.count()) === 0);

  // groups, disabled, long words
  await page.locator('#groups').click();
  check(`[${tag}] groups have headings and a disabled choice cannot be picked`, (await page.locator('.fx-pick__grouphead').count()) === 2 && (await page.locator('.fx-pick__option.is-disabled').getAttribute('aria-disabled')) === 'true');
  await page.locator('.fx-pick__option.is-disabled').click({ force: true });
  check(`[${tag}] pressing the disabled choice changes nothing`, (await page.locator('#groups').innerText()).includes('Apple'));
  await shot('groups-open');
  await page.keyboard.press('Escape');

  // a long list: search; a sheet on a phone
  await page.locator('#search').click();
  const sheet = (await page.locator('.fx-pick__panel--sheet').count()) === 1;
  check(`[${tag}] a long list opens as a sheet on a phone and as a list on a computer`, size.touch ? sheet : !sheet);
  check(`[${tag}] a long list has a search box, and it has the focus`, await page.locator('.fx-pick__search').evaluate((n) => document.activeElement === n));
  await page.keyboard.type('new');
  check(`[${tag}] the search narrows the list`, (await page.locator('.fx-pick__option').count()) === 1 && (await page.locator('.fx-pick__option').innerText()).includes('New Zealand'));
  await shot('search-open');
  await page.keyboard.type('zzz');
  check(`[${tag}] a search with no match says so`, (await page.locator('.fx-pick__state').innerText()).includes('No match'));
  await page.keyboard.press('Escape');

  // many choices
  await page.locator('#many').click();
  await page.locator('.fx-pick__option', { hasText: 'Wednesday' }).click();
  check(`[${tag}] many choices: a press adds one and the list stays open`, (await panel.count()) === 1 && (await page.locator('#demo-said').innerText()) === 'Days: Monday, Wednesday, Friday');
  await shot('many-open');
  await page.keyboard.press('Escape');
  check(`[${tag}] many choices read as how many are chosen`, (await page.locator('#many').innerText()).includes('3 chosen'));

  // loading, empty, off, error
  await page.locator('#loading').click();
  check(`[${tag}] loading says so, and the list is busy`, (await page.locator('.fx-pick__list').getAttribute('aria-busy')) === 'true');
  await page.keyboard.press('Escape');
  await page.locator('#empty').click();
  check(`[${tag}] no choices says what to do`, (await page.locator('.fx-pick__state').innerText()).includes('Build Studio'));
  await page.keyboard.press('Escape');
  check(`[${tag}] a turned-off field cannot be opened`, await page.locator('#off').isDisabled());
  check(`[${tag}] a field in error says so to screen readers`, (await page.locator('#bad').getAttribute('aria-invalid')) === 'true');

  // inside a scrolling box: never cut off by it
  await page.locator('#inbox').scrollIntoViewIfNeeded();
  await page.locator('#inbox').click();
  const clip = await page.evaluate(() => { const p = document.querySelector('.fx-pick__panel')!.getBoundingClientRect(); const b = document.getElementById('demo-scrollbox')!.getBoundingClientRect(); return { outside: p.bottom > b.bottom || p.top < b.top, inLayer: document.querySelector('.fx-pick__panel')!.parentElement === document.body }; });
  check(`[${tag}] in a scrolling box the list goes past the box's edge and is whole on screen`, clip.outside && clip.inLayer && await inView());
  await shot('scrollbox-open');
  await page.keyboard.press('Escape');

  // time and date
  await page.locator('#time').click();
  check(`[${tag}] the time picker lists the times`, (await page.locator('.fx-pick__option').count()) === 21);
  await page.keyboard.press('Escape');
  await page.locator('#date').click();
  await shot('date-open');
  await page.locator('.fx-pick__day[data-date="2026-12-31"]').click();
  check(`[${tag}] the date picker picks a day`, (await page.locator('#date').innerText()).includes('2026-12-31'));

  // voice: every drop-down is reached by its address and set by what was said
  const voice = await page.evaluate(async () => { const m = await import('/dropdown.mjs'); const d = m.dropdownAt('setting:demo-search'); const a = d.say('choose japan'); const b = d.say('united'); return { a, b, now: d.value(), listed: m.listDropdowns().length }; });
  check(`[${tag}] voice sets a drop-down by its address, and says when it is not clear`, voice.a.value === 'Japan' && voice.now === 'Japan' && !!voice.b.error && voice.listed >= 12, JSON.stringify(voice));

  // the question and the message box
  await page.locator('#demo-ask').click();
  await shot('question');
  check(`[${tag}] the question is a dialog with its buttons; the safe answer has the focus`, (await page.locator('[role=alertdialog]').count()) === 1 && (await page.evaluate(() => document.activeElement?.textContent)) === 'Keep');
  await page.keyboard.press('Escape');
  check(`[${tag}] Escape answers no`, (await page.locator('#demo-said').innerText()) === 'Answered: keep' && (await page.locator('[role=alertdialog]').count()) === 0);
  await page.locator('#demo-msg').click();
  await page.locator('[role=alertdialog] button').click();
  check(`[${tag}] the message box closes with OK`, (await page.locator('#demo-said').innerText()) === 'Message closed');

  check(`[${tag}] no error on the page`, errors.length === 0, errors.join(' | '));
  await ctx.close();
}
await browser.close();
server.close();
console.log(failed ? `✗ dropdown demo: ${failed} failed, ${passed} passed` : `✓ dropdown demo: ${passed} checks passed (phone and computer, light and dark)`);
process.exit(failed ? 1 : 0);
