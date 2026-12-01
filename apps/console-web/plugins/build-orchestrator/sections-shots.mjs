/**
 * The collapsible sections of the Build orchestrator screen, checked in a real browser and photographed for UI Review
 * (build build-orchestrator-collapsible), desktop and phone, with the plugin's routes answered from a fixed fixture.
 *
 * Checked on each device: every section of the inventory is drawn; a click on the header, on the chevron, Enter and
 * Space on the chevron all toggle; aria-expanded follows and focus stays on the chevron; a folded section keeps its
 * title and count; the state survives a reload; Expand all / Collapse all; the console-control targets (state, set,
 * press, open) and the voice actions by name; on the phone the header spans the section and is a full row tall.
 *
 *   node apps/console-web/plugins/build-orchestrator/sections-shots.mjs <out-dir> [<console url>]
 * With no url it serves the app itself (vite, SECTIONS_SHOTS_PORT, default 7098). PW_CHROMIUM=<chromium path>.
 * SECTIONS_SHOTS_TIMEOUT=<ms> is how long each wait gets (default 120 s: a dev server draws slowly).
 * Prints the pictures it made, one per line. Exit 1 when a check fails.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const APP = join(dirname(fileURLToPath(import.meta.url)), '../..');
const ROOT = join(APP, '../..');
const OUT = process.argv[2];
if (!OUT) { console.error('usage: node sections-shots.mjs <out-dir> [<console url>]'); process.exit(2); }
const PORT = Number(process.env.SECTIONS_SHOTS_PORT) || 7098;
// a dev server draws slowly (every module unbundled): each wait gets this long
const TIMEOUT = Number(process.env.SECTIONS_SHOTS_TIMEOUT) || 120_000;
let URL_ = process.argv[3] || '';
let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR, '/tmp/sc-pw'].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { console.error('playwright not found: npm i -D playwright (browsers come from PLAYWRIGHT_BROWSERS_PATH)'); process.exit(2); }

const PAGE = ['summary', 'slots', 'rejected', 'filters', 'builds'];
const BUILD = ['status', 'fix-prs', 'details', 'steps', 'deps'];
const API = '/api/plugins/build-orchestrator';
const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };
const AT = '2026-12-01T09:00:00.000Z';
const step = (id, title, status, model, slot = '') => ({ id, title, status, attempt: 0, model, account: slot ? 'main' : '', slot, prNumber: 0, at: AT, by: 'dispatcher', uid: `S-0412-${id}`, splitBy: 'Fable', split: '', modelBy: 'triage' });
const row = (id, title, status, steps, extra = {}) => ({ id, title, status, attempt: 0, flow: 'normal', emergency: false, emergencyBy: '', steps, done: steps.filter((s) => s.status === 'completed').length, total: steps.length, model: 'Fable', account: 'main', slot: status === 'building' ? '2' : '', prNumber: 0, pr: '', branch: `claude/${id}`, at: AT, by: 'dispatcher', createdAt: AT, updatedAt: AT, ...extra });
const ROWS = [
  row('collapsible-sections', 'Build orchestrator: collapsible containers', 'building', [step('s1', 'Survey the screen and write the section inventory', 'completed', 'Fable'), step('s2', 'Wrap every section in the collapsible container', 'building', 'Opus', '2'), step('s3', 'Voice actions by section name', 'ready', 'Opus'), step('s4', 'Tests and screenshots', 'pending', 'Opus')],
    { fix: { fixFor: null, state: 'fix-open', label: 'Fix PR open', tone: 'warn', needsLook: false, chain: [{ attempt: 1, build: 'fix-collapsible-sections', pr: 1061, branch: 'lander/fix-collapsible-sections', state: 'fix-open', label: 'open', tone: 'warn', url: '', title: 'Fix: red CI', at: AT, target: 'main', address: 'row:collapsible-sections/step:fix-pr-1' }] } }),
  row('status-styles-pass', 'Status styles: second pass', 'ready', [step('s1', 'Tokens for the new states', 'ready', 'Opus'), step('s2', 'Phone layout', 'pending', 'Opus')]),
  row('plan-studio-intake', 'Plan Studio: intake gate copy', 'pending', []),
  row('merge-queue-notes', 'Merge queue: notes on a waiting build', 'merging-pr', [step('s1', 'Notes field', 'completed', 'Opus')], { prNumber: 1058, pr: 'https://example.invalid/pr/1058' }),
];
const FILL = (build) => ({ ok: true, at: AT, settings: { fillSlots: true, autoQueuePending: false, maxParallelPerBuild: 3 },
  slots: { cap: 4, used: 1, free: 3, rows: [{ n: 1, id: 'slot-1', name: '', build: '', step: '', state: 'free', session: '', since: '', main: false }, { n: 2, id: 'slot-2', name: 'collapsible-sections', build: 'collapsible-sections', step: 's2', state: 'running', session: 'collapsible-sections--s2', since: AT, main: false }, { n: 3, id: 'slot-3', name: '', build: '', step: '', state: 'free', session: '', since: '', main: false }, { n: 4, id: 'slot-4', name: '', build: '', step: '', state: 'free', session: '', since: '', main: false }] },
  ready: [], builds: [], plan: { launches: [], waits: [], free: 3, blocked: '' }, limit: 0, offset: 0, total: 0, totals: { ready: 0, builds: 0 },
  ...(build ? { build: { id: build, title: build, status: 'building', branch: `claude/${build}`, steps: (ROWS.find((r) => r.id === build)?.steps ?? []).map((s, i, all) => ({ id: s.id, text: s.title, model: s.model, estimate: '8 min', done: s.status === 'completed', skip: false, dependsOn: i ? [all[i - 1].id] : [], explicit: null, parallel: false, files: [], state: s.status === 'completed' ? 'done' : s.status === 'building' ? 'running' : s.status === 'ready' ? 'ready' : 'waiting', waitingOn: [], why: '', runningIn: null })) } } : {}) });
const REJECTED = { ok: true, canUnreject: true, rejected: [{ kind: 'build', key: 'build:old-idea', id: 'old-idea', title: 'An old idea', reason: 'already-built', detail: '', line: 'This build was already built.', at: AT }] };

let server = null;
if (!URL_) {
  server = spawn('npx', ['vite', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: APP, stdio: process.env.SECTIONS_SHOTS_DEBUG ? 'inherit' : 'ignore' });
  URL_ = `http://127.0.0.1:${PORT}/`;
}
process.on('exit', () => { try { server?.kill('SIGTERM'); } catch { /* gone */ } });
const say = (m) => process.stderr.write(`${m}\n`);
let browser;
try {
  let up = false;
  for (let i = 0; i < 120 && !up; i++) { try { up = (await fetch(URL_)).ok; } catch { /* not yet */ } if (!up) await sleep(500); }
  if (!up) throw new Error(`no console at ${URL_}`);
  browser = await playwright.chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  mkdirSync(OUT, { recursive: true });
  const shots = [];
  for (const [device, viewport, mobile] of [['desktop', { width: 1440, height: 1000 }, false], ['phone', { width: 412, height: 915 }, true]]) {
    const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
    const page = await ctx.newPage();
    page.setDefaultTimeout(TIMEOUT);
    await page.route('**/api/**', (r) => {
      const u = new URL(r.request().url());
      const json = (body) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      if (u.pathname === '/api/me') return json(ME);
      if (u.pathname === `${API}/table`) return json({ ok: true, rev: 7, rows: ROWS, limit: 50, offset: 0, total: ROWS.length });
      if (u.pathname === `${API}/pipeline/fill`) return json(FILL(u.searchParams.get('build') || ''));
      if (u.pathname === `${API}/rejected`) return json(REJECTED);
      if (r.request().method() === 'GET' && /\/events$/.test(u.pathname)) return r.abort();
      return r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'offline (shots)' }) });
    });
    page.on('pageerror', (e) => say(`page error: ${String(e.message).split('\n')[0]}`));
    const sec = (id) => `[data-orch-section="${id}"]`;
    const ROW = `${sec('builds')} .axf-grid-row[data-fx-ctx-target="axf-orchestrator-build"]`;
    const toggle = (id) => `${sec(id)} > .fx-card > .fx-card__head .fx-card__toggle`;
    const collapsed = (id) => page.getAttribute(sec(id), 'data-collapsed').then((v) => v === 'true');
    const run = (cmd) => page.evaluate((c) => window.axfConsoleControl(c), cmd);
    const shot = async (name) => { await sleep(500); const f = join(OUT, `sections-${name}-${device}.png`); await page.screenshot({ path: f, fullPage: false }); shots.push(f); };
    const openScreen = async () => {
      await page.goto(URL_);
      await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: TIMEOUT });
      let opened = null;
      for (let i = 0; i < 40 && !opened?.ok; i++) { opened = await run({ verb: 'open', address: 'view:build-orchestrator' }).catch((e) => ({ ok: false, message: String(e) })); if (!opened.ok) await sleep(500); }
      await page.waitForSelector(`${ROW}`, { timeout: TIMEOUT }).catch(async (e) => { await page.screenshot({ path: join(OUT, `failed-${device}.png`) }); throw e; });
    };
    const openBuild = async () => { if (!(await page.$(sec('steps')))) await page.locator(`${ROW}`).first().click(); await page.waitForSelector(sec('deps'), { timeout: TIMEOUT }); };

    await openScreen();
    await openBuild();
    // every section of the inventory is on the screen, open, with a named chevron that is a control target
    for (const id of [...PAGE, ...BUILD]) {
      assert.ok(await page.$(sec(id)), `${device}: section ${id} is drawn`);
      assert.equal(await collapsed(id), false, `${device}: ${id} starts open`);
      assert.equal(await page.getAttribute(toggle(id), 'aria-expanded'), 'true');
      assert.equal(await page.getAttribute(toggle(id), 'data-axf-target'), `button:orchestrator-section-${id}`);
      assert.match(await page.getAttribute(toggle(id), 'aria-label'), /^Collapse /);
    }
    await shot('expanded');
    await page.locator(sec('steps')).scrollIntoViewIfNeeded();
    await shot('build-expanded');

    // a click on the header (its title, not the chevron) folds; the title and the count stay
    await page.locator(`${sec('slots')} > .fx-card > .fx-card__head .oc-sec__title`).click();
    assert.equal(await collapsed('slots'), true, `${device}: the header click folds`);
    assert.equal(await page.getAttribute(toggle('slots'), 'aria-expanded'), 'false');
    assert.match(await page.getAttribute(toggle('slots'), 'aria-label'), /^Expand Agent slots$/);
    assert.equal(await page.locator(`${sec('slots')} .fx-card__body`).count(), 0, 'the body is gone');
    assert.equal((await page.textContent(`${sec('slots')} .oc-sec__title`)).trim(), 'Agent slots');
    assert.equal((await page.textContent(`${sec('slots')} .oc-sec__count`)).trim(), '1/4');
    // the chevron, then Enter and Space on it; focus stays on the chevron
    await page.locator(toggle('slots')).click();
    assert.equal(await collapsed('slots'), false, `${device}: the chevron opens`);
    await page.locator(toggle('slots')).focus();
    await page.keyboard.press('Enter');
    assert.equal(await collapsed('slots'), true, `${device}: Enter folds`);
    assert.equal(await page.evaluate((s) => document.activeElement === document.querySelector(s), toggle('slots')), true, `${device}: focus stays on the chevron`);
    await page.keyboard.press('Space');
    assert.equal(await collapsed('slots'), false, `${device}: Space opens`);
    // a section in a build folds by itself and leaves the one around it alone
    await page.locator(`${sec('steps')} > .fx-card > .fx-card__head .oc-sec__title`).click();
    assert.deepEqual([await collapsed('steps'), await collapsed('builds')], [true, false]);
    assert.equal((await page.textContent(`${sec('steps')} .oc-sec__count`)).trim(), '1/4');

    // remembered: the same sections are folded after a reload
    await page.locator(toggle('slots')).click();
    await openScreen(); await openBuild();
    assert.deepEqual([await collapsed('slots'), await collapsed('steps'), await collapsed('summary')], [true, true, false], `${device}: the state survives a reload`);
    await shot('some-collapsed');

    // console control: state, set, press, and the settings key behind it
    const address = (id) => `view:build-orchestrator/panel:section:${id}`;
    let r = await run({ verb: 'state', address: address('steps') });
    assert.deepEqual([r.ok, r.state?.collapsed, r.state?.value, r.state?.key], [true, true, true, 'axf.orchestrator.section.steps.collapsed'], JSON.stringify(r).slice(0, 300));
    r = await run({ verb: 'set', address: address('steps'), value: false });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    await page.waitForSelector(`${sec('steps')}[data-collapsed="false"]`);
    r = await run({ verb: 'press', address: address('details'), value: 'collapse' });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    await page.waitForSelector(`${sec('details')}[data-collapsed="true"]`);
    r = await run({ verb: 'state', address: 'setting:axf.orchestrator.section.details.collapsed' }).catch((e) => ({ ok: false, message: String(e) }));
    say(`${device}: setting target → ${r.ok ? `value ${r.state?.value}` : JSON.stringify(r).slice(0, 160)}`);
    // voice: the actions by name, through the same action bus AmberX uses
    r = await run({ verb: 'press', address: 'function:orchestrator.section.collapse', value: 'the queue' });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    await page.waitForSelector(`${sec('builds')}[data-collapsed="true"]`);
    assert.equal((await page.textContent(`${sec('builds')} .oc-sec__count`)).trim(), String(ROWS.length));
    r = await run({ verb: 'press', address: 'function:orchestrator.section.toggle', value: 'Builds' });
    await page.waitForSelector(`${sec('builds')}[data-collapsed="false"]`);
    r = await run({ verb: 'press', address: 'function:orchestrator.section.collapseAll' });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    await page.waitForSelector(`${sec('summary')}[data-collapsed="true"]`);
    for (const id of PAGE) assert.equal(await collapsed(id), true, `${device}: collapse all folds ${id}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot('all-collapsed');
    if (mobile) {
      // phone: the header spans the section and is at least a row tall; the chevron is on screen
      const m = await page.evaluate((s) => { const w = document.querySelector(s); const h = w.querySelector('.fx-card__head'); const t = h.querySelector('.fx-card__toggle'); const row = parseFloat(getComputedStyle(h).getPropertyValue('--fx-row-h')) || 0; const a = h.getBoundingClientRect(); const b = t.getBoundingClientRect(); return { head: a.width, wrap: w.getBoundingClientRect().width, height: a.height, row, chevron: b.width > 0 && b.right <= innerWidth }; }, sec('builds'));
      assert.ok(m.wrap - m.head <= 4 && m.height >= m.row && m.chevron, `phone header: ${JSON.stringify(m)}`);
    }
    // the toolbar: Expand all opens everything; Collapse all is then on, Expand all off
    assert.equal(await page.getAttribute('[data-axf-toolbar="build-orchestrator.sections"]', 'role'), 'toolbar');
    assert.ok(await page.getAttribute('[data-axf-toolbar="build-orchestrator.sections"]', 'aria-label'));
    assert.equal(await page.isDisabled('#orchestrator-sections-collapse-all'), true);
    await page.click('#orchestrator-sections-expand-all');
    for (const id of PAGE) assert.equal(await collapsed(id), false, `${device}: expand all opens ${id}`);
    assert.equal(await page.isDisabled('#orchestrator-sections-expand-all'), true);
    await page.click('#orchestrator-sections-collapse-all');
    assert.equal(await collapsed('filters'), true);
    // deep link: open on a section's address shows the screen with it expanded
    r = await run({ verb: 'open', address: address('builds') });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    await page.waitForSelector(`${sec('builds')}[data-collapsed="false"]`);
    await page.evaluate(() => { location.hash = '#/build-orchestrator/section:slots'; });
    r = await run({ verb: 'press', address: 'function:build-orchestrator.section', value: 'slots' });
    await page.waitForSelector(`${sec('slots')}[data-collapsed="false"]`);
    await run({ verb: 'press', address: 'function:orchestrator.section.expandAll' });
    say(`${device}: every check passed`);
    await ctx.close();
  }
  console.log(shots.join('\n'));
  await browser.close(); browser = null;
  server?.kill('SIGTERM'); process.exit(0);
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { await browser?.close(); }
