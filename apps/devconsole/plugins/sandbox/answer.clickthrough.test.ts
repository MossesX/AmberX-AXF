/**
 * "The answer was taken", proven in a real browser: the real new console as its own process on a throwaway
 * Postgres 16 (`server/walls-stage.ts`), started as the sandbox, with Chromium driving the Sandbox page it serves.
 *
 *   PLAYWRIGHT_PKG=<a playwright folder> npx -y tsx apps/devconsole/plugins/sandbox/answer.clickthrough.test.ts [--shots <dir>] [--must-run]
 *
 * The gate (`deploy/sandbox-gate.mjs`) is not run here: its part is played by writing into the build's row what it
 * writes (state, stage, note), straight in Postgres. The page is never reloaded after it is first opened.
 *
 *   computer  a build is waiting; Approve is pressed (asked first). At once the page says Approved, with no Approve
 *             or Deny left to press. The row moves on (sent, testing, failed with why, live) and each time the page
 *             says so by itself. A second Approve (an old page, a second finger, voice) writes nothing
 *   phone     the same page at phone size, dark: Deny with a note, then "the build was told"; by voice "what is
 *             waiting" says where the answer is; the steps are read out for a screen reader
 *
 *   no screen a build that changed no screen (the gate's own pass): in the history as "No screen changed" with where
 *             its merge is, on the computer and the phone; never where a build waits for him; nothing to press
 *
 * With no Playwright or no Postgres on the machine it says so and ends 0 (`SKIPPED`), unless `--must-run`.
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time
import { mkdirSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { REPO, stage, type WallsStage, type Who } from '../../server/walls-stage';

const argv = process.argv.slice(2);
const arg = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] ?? '' : ''; };
const MUST = argv.includes('--must-run');
const SHOTS = resolve(arg('shots') || join(tmpdir(), 'axf-sandbox-answer-clickthrough'));
const skip = (why: string) => { console.log(`SKIPPED: ${why}`); process.exit(MUST ? 1 : 0); };

let chromium: any = null;
for (const pkg of [process.env.PLAYWRIGHT_PKG, join(REPO, 'apps/devconsole/node_modules/playwright'), '/root/expense-tracker/node_modules/playwright'].filter(Boolean) as string[]) {
  try { chromium = createRequire(join(pkg, 'package.json'))('playwright').chromium; break; } catch { /* the next place */ }
}
if (!chromium) skip('no Playwright on this machine (set PLAYWRIGHT_PKG to the folder of one).');

let passed = 0; let failed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; console.log(`ok     ${name}`); return; }
  failed++; console.log(`FAILED ${name}: ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 900)}`);
};

const SHA = 'c3'.repeat(20);
const BRETT: Who = ['brett', 'admin'];
let STAGE: WallsStage;
try { STAGE = await stage({ log: (l) => console.log(`# ${l}`), env: { AMBERX_SANDBOX: '1', AMBERX_SHA: SHA } }); } catch (e) { skip(`the console could not be staged: ${String((e as Error)?.message ?? e).split('\n')[0]}`); }
const closers: Array<() => unknown> = [() => STAGE.close()];

/** A door that signs every request as Brett, the way axHub's wall does. */
async function door(who: Who): Promise<string> {
  const [host, port] = STAGE.host.split(':');
  const srv = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const h: Record<string, any> = { ...req.headers };
      for (const k of Object.keys(h)) if (k === 'origin' || k === 'connection' || k === 'content-length' || k.startsWith('x-auth')) delete h[k];
      const fwd = request({ host, port: Number(port), path: req.url, method: req.method, headers: { ...h, host: STAGE.host, 'content-length': body.length, ...STAGE.signed(who) } }, (up) => { res.writeHead(up.statusCode ?? 502, up.headers); up.pipe(res); });
      fwd.on('error', () => { res.writeHead(502, { 'content-type': 'application/json' }); res.end('{}'); });
      fwd.end(body);
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  closers.push(() => new Promise<void>((r) => { srv.closeAllConnections?.(); srv.close(() => r()); }));
  return `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
}

/* ------------------------------------------------------------------ the gate's part: rows straight in Postgres */

const run = async (command: string, args: Record<string, unknown> = {}) => (await STAGE.run(BRETT, command, args)).data;
// the plugin's own table is found by a row the plugin wrote itself (a reset asked for, then cancelled)
await run('sandbox.reset', { branch: 'main' });
await run('sandbox.cancel');
const schemas = (await STAGE.rows(`SELECT table_schema AS s FROM information_schema.tables WHERE table_name = 'amberx_rows'`)).map((r) => r.s);
let AT: { schema: string; owner: string; cols: Record<string, unknown> } | null = null;
for (const s of schemas) {
  const [row] = await STAGE.rows(`SELECT * FROM "${s}".amberx_rows WHERE tbl = 'requests' AND owner LIKE '%sandbox%' LIMIT 1`);
  if (row) { const { tbl: _t, id: _i, data: _d, updated_at: _u, created_at: _c, ...cols } = row; AT = { schema: s, owner: row.owner, cols }; break; }
}
if (!AT) { check('the plugin\'s rows are found in the database', false, schemas); }
const review = (pr: number, more: Record<string, unknown> = {}) => ({
  $axf: 'sandbox-review@1', kind: 'review', pr, branch: `claude/build-${pr}`, sha: SHA, state: 'showing', askedAt: new Date(Date.now() - 600000 + pr * 1000).toISOString(), round: 1,
  title: pr === 1 ? 'Timers: a history screen' : 'Timers: louder alarm', url: `https://github.com/x/y/pull/${pr}`, changed: 'Adds a history screen to Timers, with every timer that ran.',
  look: 'It changes what is on screen: look at it here in the sandbox.', proof: '5 of 5 checks passed.', screens: true, files: { count: 2, names: ['apps/timers/history.ts', 'apps/timers/history.test.ts'] }, ...more,
});
const idOf = (pr: number) => `v${String(pr).padStart(6, '0')}-${SHA.slice(0, 12)}`;
async function put(pr: number, data: Record<string, unknown>) {
  const keys = Object.keys(AT!.cols);
  await STAGE.rows(`INSERT INTO "${AT!.schema}".amberx_rows (${[...keys, 'tbl', 'id', 'data'].join(', ')}) VALUES (${[...keys, 'tbl', 'id', 'data'].map((_, i) => `$${i + 1}`).join(', ')})`, [...keys.map((k) => AT!.cols[k]), 'reviews', idOf(pr), JSON.stringify(data)]);
}
/** What the gate's `mark` does: its fields are folded into the row. */
const mark = (pr: number, patch: Record<string, unknown>) => STAGE.rows(`UPDATE "${AT!.schema}".amberx_rows SET data = data || $1::jsonb WHERE tbl = 'reviews' AND id = $2`, [JSON.stringify(patch), idOf(pr)]);
const rowOf = async (pr: number) => (await STAGE.rows(`SELECT data FROM "${AT!.schema}".amberx_rows WHERE tbl = 'reviews' AND id = $1`, [idOf(pr)]))[0]?.data;

/* ------------------------------------------------------------------ the browser */

const SIZES: Record<string, any> = { phone: { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, desktop: { viewport: { width: 1440, height: 900 } } };
const SECTION = '[data-axf-page="sandbox"] [data-axf-section="review"]';
const browser = await chromium.launch(); closers.push(() => browser.close());
const base = await door(BRETT);

async function open(size: string, scheme: string) {
  const ctx = await browser.newContext({ ...SIZES[size], colorScheme: scheme });
  await ctx.addInitScript('globalThis.__name = globalThis.__name || ((f) => f);');
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e: unknown) => page.errors.push(String(e)));
  let loads = 0;
  page.on('load', () => { loads += 1; });
  page.loads = () => loads;
  await run('amberx.open', { app: 'sandbox' });
  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector(SECTION, { timeout: 15000 });
  await page.evaluate(() => { (window as any).__sameDocument = 'yes'; });
  return page;
}
const shot = async (page: any, name: string) => { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `${name}.png`) }); };
/** What the answer part of the page says, as it is on screen now. */
const seen = (page: any) => page.evaluate((SECTION) => {
  const s = document.querySelector(SECTION);
  const vis = (n: Element) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  return {
    title: s?.getAttribute('aria-label') ?? '',
    steps: [...(s?.querySelectorAll('[data-axf-badge]') ?? [])].map((b) => b.getAttribute('aria-label')).join(', '),
    text: (s?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    presses: [...(s?.querySelectorAll('[data-axf-command="sandbox.approve"], [data-axf-command="sandbox.deny"]') ?? [])].filter(vis).length,
    wide: s ? s.scrollWidth > s.clientWidth + 1 : false,
    same: (window as any).__sameDocument === 'yes',
  };
}, SECTION);
/** Wait (the page reads itself again; nothing is pressed or reloaded) until the answer part says what is asked. */
async function until(page: any, want: (s: any) => boolean, ms = 6000) {
  const start = Date.now();
  let s = await seen(page);
  while (!want(s) && Date.now() - start < ms) { await page.waitForTimeout(150); s = await seen(page); }
  return { ...s, took: Date.now() - start, ok: want(s) };
}
const button = (page: any, command: string) => page.locator(`${SECTION} [data-axf-command="${command}"]`).first();

async function computer() {
  await put(1, review(1));
  const page = await open('desktop', 'light');
  const first = await until(page, (s) => s.presses === 2);
  check('[computer] the build waiting shows with Approve and Deny, once each', first.ok && /Timers: a history screen/.test(first.text), first);
  await shot(page, 'desktop-light-1-waiting');

  // Approve asks first: the first press arms it, the second is the answer
  await button(page, 'sandbox.approve').click();
  await page.waitForTimeout(300);
  check('[computer] the first press of Approve only asks; nothing is written', (await rowOf(1)).state === 'showing');
  const pressedAt = Date.now();
  await button(page, 'sandbox.approve').click();
  const taken = await until(page, (s) => /Approved/.test(s.steps) && s.presses === 0, 3000);
  check('[computer] right after the press the page says Approved, and Approve and Deny are gone', taken.ok && taken.title === 'Your answer' && taken.steps === 'Approved: Done, Sent: Now, Testing: Next, Live: Next' && /being sent to GitHub/.test(taken.text), taken);
  check('[computer] it said so in under a second', Date.now() - pressedAt < 1000 + 300, Date.now() - pressedAt);
  const row1 = await rowOf(1);
  check('[computer] the row says approved, on that commit', row1.state === 'approved' && row1.sha === SHA && typeof row1.answeredAt === 'string', row1);
  await shot(page, 'desktop-light-2-approved');

  // a second Approve: an old page, a second finger, or voice. Nothing is written twice
  const again = await run('sandbox.approve');
  const said = (await STAGE.say(BRETT, 'approve it')).data;
  check('[computer] a second Approve (a press, then by voice) writes nothing and says it was taken', again.ok && again.already === true && said.ok && said.already === true && /^Already approved; nothing was sent twice/.test(said.said) && (await rowOf(1)).answeredAt === row1.answeredAt, [again, said]);
  const no = await run('sandbox.deny', { note: 'changed my mind' });
  check('[computer] Deny after Approve is refused', no.ok === false && (await rowOf(1)).state === 'approved', no);

  // the gate's part, step by step; the page is only looked at
  await mark(1, { state: 'merging', stage: 'sent', note: 'Sent: CI is asked for on this commit; nothing merges until it is green' });
  const sent = await until(page, (s) => /Sent: Done/.test(s.steps));
  check('[computer] sent: the page says so by itself', sent.ok && sent.steps === 'Approved: Done, Sent: Done, Testing: Starting, Live: Next' && /Approved and sent/.test(sent.text) && sent.same, sent);
  check('[computer] within a few seconds', sent.took < 4500, sent.took);
  await shot(page, 'desktop-light-3-sent');
  const late = await run('sandbox.approve');
  check('[computer] Approve after it was sent does not put the row back', late.already === true && (await rowOf(1)).state === 'merging' && (await rowOf(1)).stage === 'sent', late);

  await mark(1, { stage: 'testing', note: 'Testing: CI is running on this commit; it goes live when CI is green' });
  const testing = await until(page, (s) => /Testing: Now/.test(s.steps));
  check('[computer] testing: the page says so by itself', testing.ok && /being tested/.test(testing.text) && /CI is running on this commit/.test(testing.text) && testing.took < 4500, testing);
  await shot(page, 'desktop-light-4-testing');

  await mark(1, { stage: 'failed', note: 'Failed: CI failed on this commit (Kernel tests, Web build). It did not merge; a fix is a new commit, which comes back to the sandbox' });
  const bad = await until(page, (s) => /Failed/.test(s.steps));
  check('[computer] failed: the page says Failed and why, in words', bad.ok && bad.steps === 'Approved: Done, Failed: It stopped here' && /CI failed on this commit \(Kernel tests, Web build\)/.test(bad.text) && bad.presses === 0, bad);
  await shot(page, 'desktop-light-5-failed');

  await mark(1, { stage: 'testing', note: 'Testing: CI is running on this commit; it goes live when CI is green' });
  await until(page, (s) => /Testing: Now/.test(s.steps), 40000);
  await mark(1, { state: 'merged', stage: 'live', note: 'Live: merged into main; the live console picks it up within minutes', mergedSha: 'e5'.repeat(20), doneAt: new Date().toISOString() });
  const live = await until(page, (s) => /Live: Done/.test(s.steps));
  check('[computer] live: every step is done', live.ok && live.steps === 'Approved: Done, Sent: Done, Testing: Done, Live: Done' && /Merged into main/i.test(live.text), live);
  check('[computer] the page was never loaded again, and logged no error', live.same && page.loads() === 1 && page.errors.length === 0, [live.same, page.loads(), page.errors]);
  await shot(page, 'desktop-light-6-live');
  const history = await page.evaluate(() => (document.querySelector('[data-axf-page="sandbox"] [data-axf-section="reviews"]')?.textContent ?? '').replace(/\s+/g, ' '));
  check('[computer] the history below says Live for it', /Timers: a history screen/.test(history) && /Live/.test(history), history.slice(0, 300));
  await page.context().close();
}

async function phone() {
  await put(2, review(2));
  const page = await open('phone', 'dark');
  const first = await until(page, (s) => s.presses === 2);
  check('[phone] the next build waits with Approve and Deny, and the last answer in one line above it', first.ok && /Timers: a history screen: live/.test(first.text) && !first.wide, first);
  await shot(page, 'phone-dark-1-waiting');
  const size = await button(page, 'sandbox.deny').evaluate((n: Element) => { const r = n.getBoundingClientRect(); return { w: r.width, h: r.height }; });
  check('[phone] Deny is big enough for a finger (44 px)', size.h >= 44 && size.w >= 44, size);

  await page.locator(`${SECTION} textarea`).first().fill('The alarm is still too quiet');
  const pressedAt = Date.now();
  await button(page, 'sandbox.deny').tap();
  // a toolbar-style press on touch may ask for a second tap; the page says which
  let taken = await until(page, (s) => /Denied: Done/.test(s.steps), 1500);
  if (!taken.ok && (await seen(page)).presses > 0) { await button(page, 'sandbox.deny').tap(); taken = await until(page, (s) => /Denied: Done/.test(s.steps), 3000); }
  check('[phone] right after Deny the page says Denied and that the build is being told, with nothing left to press', taken.ok && taken.steps === 'Denied: Done, Build told: Now' && taken.presses === 0 && /You said: The alarm is still too quiet/.test(taken.text) && !taken.wide, taken);
  check('[phone] it said so quickly', Date.now() - pressedAt < 3000, Date.now() - pressedAt);
  const row2 = await rowOf(2);
  check('[phone] the row says denied with his note', row2.state === 'denied' && row2.note === 'The alarm is still too quiet', row2);
  await shot(page, 'phone-dark-2-denied');

  const voice = (await STAGE.say(BRETT, 'what is waiting')).data;
  check('[phone] by voice: "what is waiting" says where the answer is', voice.ok && voice.command === 'sandbox.waiting' && /^Timers: louder alarm is denied\. The build is being told now/.test(voice.said), voice);
  const twice = (await STAGE.say(BRETT, 'deny it because again')).data;
  check('[phone] by voice: a second "deny" writes nothing', twice.ok && twice.already === true && (await rowOf(2)).note === 'The alarm is still too quiet', twice);

  await mark(2, { told: true, doneAt: new Date().toISOString() });
  const told = await until(page, (s) => /Build told: Done/.test(s.steps));
  check('[phone] once the gate told the build, the page says so by itself', told.ok && told.same && page.loads() === 1 && page.errors.length === 0, [told, page.loads(), page.errors]);
  await shot(page, 'phone-dark-3-told');
  await page.context().close();
}

/**
 * A build that changed no screen: the gate passed it without asking him. It is in the history as "No screen changed"
 * with where its merge is, never in the place where a build waits for his answer, and it has nothing to press.
 */
async function noScreen() {
  const HISTORY = '[data-axf-page="sandbox"] [data-axf-section="reviews"]';
  const historyOf = (page: any) => page.evaluate((sel: string) => (document.querySelector(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim(), HISTORY);
  const waitFor = async (page: any, re: RegExp, ms = 40000) => { const start = Date.now(); let text = ''; while (Date.now() - start < ms) { text = await historyOf(page); if (re.test(text)) return { ok: true, text }; await new Promise((r) => setTimeout(r, 250)); } return { ok: false, text }; };
  await put(3, review(3, {
    title: 'Pipeline: a quieter log', state: 'merging', send: 'noscreen', judged: 'none', passedAt: new Date().toISOString(), stage: 'testing', screens: false,
    changed: 'The pipeline writes one line per pass instead of five.', files: { count: 2, names: ['apps/devconsole/plugins/pipeline/host/driver.py', 'apps/devconsole/plugins/pipeline/test.py'] },
    look: 'No screen changed: all 2 of its files are notes, tests or server code, so it did not wait for you. It merges by itself once CI is green.',
    note: 'Testing: CI is running on this commit; it goes live when CI is green',
  }));
  for (const [size, scheme, name] of [['desktop', 'light', 'desktop-light-7-no-screen'], ['phone', 'dark', 'phone-dark-4-no-screen']]) {
    const page = await open(size, scheme);
    const first = await waitFor(page, /No screen changed: testing/, 15000);
    const top = await seen(page);
    check(`[${size}] a build that changed no screen is in the history as "No screen changed: testing", and says it was not asked`, first.ok && /Pipeline: a quieter log/.test(first.text) && /Not asked: it changed no screen/.test(first.text), first.text.slice(0, 400));
    check(`[${size}] it is not shown as a build waiting for his answer or as his answer, and has nothing to press`, !/Pipeline: a quieter log/.test(top.text) && top.presses === 0 && !top.wide, top);
    const fits = await page.evaluate((sel: string) => { const s = document.querySelector(sel); return !!s && s.scrollWidth <= s.clientWidth + 1 && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1; }, HISTORY);
    check(`[${size}] the history fits the window with the longer words`, fits);
    await page.locator(HISTORY).scrollIntoViewIfNeeded();
    await shot(page, name);
    if (size === 'phone') {
      await mark(3, { state: 'merged', stage: 'live', note: 'Live: merged into main; the live console picks it up within minutes', mergedSha: 'e6'.repeat(20), doneAt: new Date().toISOString() });
      const live = await waitFor(page, /No screen changed: live/);
      check('[phone] once it merged, the history says "No screen changed: live" by itself', live.ok && page.loads() === 1 && page.errors.length === 0, [live.text.slice(0, 300), page.loads(), page.errors]);
      await page.locator(HISTORY).scrollIntoViewIfNeeded();
      await shot(page, 'phone-dark-5-no-screen-live');
    }
    await page.context().close();
  }
  const listed = (await STAGE.say(BRETT, 'approval history')).data;
  check('by voice: "approval history" lists it as a build that changed no screen', listed.ok && listed.command === 'sandbox.reviews' && listed.reviews.some((r: any) => r.pr === 3 && r.noScreen === true && r.passed === 'live' && !r.answer), JSON.stringify(listed).slice(0, 500));
  const no = (await STAGE.say(BRETT, 'approve')).data;
  check('by voice: it cannot be approved, it was never asked', no.ok === false && (await rowOf(3)).state === 'merged' && !(await rowOf(3)).answeredAt, no);
  const help = (await STAGE.say(BRETT, 'sandbox help')).data;
  check('by voice: help says only a build that changes a screen waits for him', help.ok && /Only a build that changes something you can see/.test(help.said) && /does not wait for you/.test(help.said), help);
}

try {
  if (AT) {
    await computer();
    await phone();
    await noScreen();
  }
} catch (e) {
  check('the click-through ran to its end', false, String((e as Error)?.stack ?? e).slice(0, 900));
} finally {
  for (const c of closers.reverse()) { try { await c(); } catch { /* the rest is still closed */ } }
}
console.log(`\nsandbox answer click-through: ${passed} passed, ${failed} failed; the pictures are in ${SHOTS}`);
process.exit(failed ? 1 : 0);
