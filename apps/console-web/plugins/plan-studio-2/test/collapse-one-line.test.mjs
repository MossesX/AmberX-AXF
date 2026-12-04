#!/usr/bin/env node
/**
 * Plan Studio 2.0 browser check: every plan folds to one line on a phone (build plans-must-collapse-to-one-line-show).
 *
 * Playwright against `vite preview` of the built console (apps/console-web/dist). The hub is mocked: every
 * /api/plugins/plan-studio-2/* call is answered in-process by the plugin's own tree.mjs api() on a scratch tree and a
 * scratch builds store (as live.test.mjs does), so the fold rules, the landed build and the saved fold state are the
 * real code paths. The repo's data and the hub are never read or written.
 *
 * Seed: a landed plan with a build panel and no planning steps of its own; a plan with long notes, a step Brett added,
 * and an older note whose title only says "Added by Brett". Neither plan has a saved fold state; the landed one is
 * stored unfolded. Then, at a phone viewport (390 x 546):
 *   - plans load folded (a landed plan included), and the landed plan has a fold arrow;
 *   - the landed plan unfolds by its arrow (its build panel shows) and the added step reads as the step text;
 *   - the selected plan's long notes are clamped with Show more;
 *   - Collapse all: every plan row, the landed one included, is one line high (one line = the computed row-height
 *     token, --fx-row-h, or the icon-button size when that is taller) and no build panel is visible;
 *   - the folded state is saved on the hub and survives a reload.
 *
 *   node apps/console-web/plugins/plan-studio-2/test/collapse-one-line.test.mjs   (build first: npm run build in apps/console-web)
 *   PS2_TEST_PORT=7095 · PW_CHROMIUM=<chromium path> · PS2_TEST_SHOTS=<dir> (screenshots of each stage) · PS2_TEST_DEBUG=1
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = join(HERE, '..');
const APP = join(PLUGIN, '../..');
const ROOT = join(APP, '../..');
const TAB = 'plan-studio-2';
const B = 'axp-plan-studio-2';
const PORT = Number(process.env.PS2_TEST_PORT) || 7095;
const SHOTS = process.env.PS2_TEST_SHOTS || '';
const PHONE = { width: 390, height: 546 };

if (!existsSync(join(APP, 'dist', 'index.html'))) { console.error('collapse-one-line: apps/console-web/dist is not built (npm run build in apps/console-web first)'); process.exit(2); }
let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR, '/tmp/sc-pw'].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { console.error('collapse-one-line: playwright not found'); process.exit(2); }

/* ---- the mocked hub: the plugin's own api() on a scratch tree and builds store */
const dir = mkdtempSync(join(tmpdir(), 'ps2-collapse-'));
Object.assign(process.env, { AXF_PLAN_TREE_DIR: join(dir, 'tree'), AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off', AXF_PLAN_BUILDS_TTL: '0' });
const T = await import('../tree.mjs');
const BS = await import('../../../../../framework/cli/builds-store.mjs');
const P2 = await import('../../../../../framework/core/pipeline-status.mjs');
const core = await import('../../../../../framework/plan/builds-store-core.mjs');
const api = (r, by = 'Brett') => T.api(r, { by });
const treeFile = join(dir, 'tree', 'tree.json');
const stored = () => JSON.parse(readFileSync(treeFile, 'utf8'));

const LANDED = 'Voice notes: retry a failed upload';
const IDEAS = 'Ideas for December';
const STEP = 'Ask about colours for the dashboard';
const OLD_NOTE = 'Mute per agent in group chat';
const NOTES = Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of the notes: what it is, why it matters, how far it got, and what is still open.`).join('\n');
const LAST_NOTE_LINE = 'Line 12 of the notes';

// the landed plan: sent, split by the orchestrator into two steps, built and landed; no planning steps of its own
const landed = api({ op: 'add', kind: 'plan', title: LANDED, body: 'Retry a voice note upload that failed.' }).item;
const buildId = api({ op: 'build', id: landed.id }).build.id;
const move = (to, o = {}) => BS.setFlowStatus(buildId, to, { by: 'orchestrator', ...o });
{
  const at = new Date().toISOString();
  move('splitting');
  move('split', { mutate: (rec) => { rec.steps = ['Retry queue', 'Toast on retry'].map((text, i) => core.normStep(P2.transition({ id: `s${i + 1}`, text, model: 'Opus', estimate: '10 min' }, 'pending', { at, by: 'orchestrator', kind: 'step' }).rec, i)); } });
  for (const sid of ['s1', 's2']) for (const to of ['ready', 'sending', 'building', 'completed']) move(to, { step: sid });
  for (const to of ['ready', 'sending', 'building', 'build-complete', 'merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main']) move(to);
  move('landed', { mutate: (rec) => { const t = new Date().toISOString(); rec.pr = 915; rec.mergedAt = t; rec.landed = { pr: 915, mergedAt: t, sha: 'abc1234', ci: 'success' }; } });
}
// a plan with long notes, a step Brett added, and an older note that only says who added it
const ideas = api({ op: 'add', kind: 'plan', title: IDEAS, body: NOTES }).item;
api({ op: 'add', kind: 'step', parent: ideas.id, title: STEP });
api({ op: 'add', kind: 'note', parent: ideas.id, title: 'Added by Brett', body: OLD_NOTE });
// as the store holds them before this build: no saved fold state on either plan, the landed plan saved unfolded
{
  const s = stored();
  for (const it of s.items) if (it.kind === 'plan') { if (it.id === landed.id) it.collapsed = false; else delete it.collapsed; }
  writeFileSync(treeFile, JSON.stringify(s, null, 1));
}
const seeded = api({ op: 'state' });
const landedRow = seeded.items.find((i) => i.id === landed.id);
if (landedRow?.live?.state !== 'landed') { console.error(`collapse-one-line: the seeded plan is not landed (${landedRow?.live?.state ?? 'no live state'})`); process.exit(2); }

/* ---- the checks: every failure is kept, all are printed */
const fails = [];
let passed = 0;
const check = (ok, name, detail = '') => { if (ok) { passed += 1; console.log(`ok   ${name}`); } else { fails.push(name); console.log(`FAIL ${name}${detail ? `\n       ${detail}` : ''}`); } };

const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };
// a port someone else holds would serve another build: refuse it rather than test the wrong console
if (await fetch(`http://127.0.0.1:${PORT}/`).then(() => true, () => false)) { console.error(`collapse-one-line: port ${PORT} is already in use (set PS2_TEST_PORT)`); process.exit(2); }
// its own process group, so the whole of vite preview (npx and its child) goes when the test ends
const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: APP, detached: true, stdio: process.env.PS2_TEST_DEBUG ? 'inherit' : 'ignore' });
const cleanup = () => { try { process.kill(-server.pid, 'SIGTERM'); } catch { /* gone */ } try { rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } };
process.on('exit', cleanup);
let browser;
try {
  let up = false;
  for (let i = 0; i < 120 && !up && server.exitCode === null; i++) { try { up = (await fetch(`http://127.0.0.1:${PORT}/`)).ok; } catch { /* not yet */ } if (!up) await sleep(500); }
  if (!up) throw new Error(`vite preview on :${PORT} did not answer${server.exitCode !== null ? ` (it exited ${server.exitCode})` : ''}`);
  browser = await playwright.chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  const ctx = await browser.newContext({ viewport: PHONE, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const posts = [];
  await page.route('**/api/**', async (r) => {
    const req = r.request();
    const u = new URL(req.url());
    const json = (body, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (u.pathname === '/api/me') return json(ME);
    if (u.pathname === '/api/builds/events') return r.fulfill({ status: 200, contentType: 'text/event-stream', body: ': connected\n\n' });
    if (req.method() === 'GET' && u.pathname === '/api/events') return r.abort();
    const pre = `/api/plugins/${TAB}/`;
    if (!u.pathname.startsWith(pre)) return json({ ok: false, error: 'offline (test)' }, 503);
    const path = u.pathname.slice(pre.length);
    try {
      if (req.method() === 'GET' && path === 'state') return json(api({ op: 'state' }));
      const pb = /^plans\/([^/]+)\/build$/.exec(path);
      if (req.method() === 'GET' && pb) return json(api({ op: 'plan-build', id: decodeURIComponent(pb[1]) }));
      const del = /^item\/([^/]+)$/.exec(path);
      if (req.method() === 'DELETE' && del) return json(api({ op: 'delete', id: decodeURIComponent(del[1]) }));
      if (req.method() === 'POST' && /^[a-z-]+$/.test(path) && !['emergency', 'orchestrate', 'build'].includes(path)) {
        const body = JSON.parse(req.postData() || '{}');
        posts.push({ op: path, ...body });
        return json(api({ ...body, op: path }));
      }
      return json({ ok: false, error: `not mocked: ${req.method()} ${path}` }, 404);
    } catch (e) { return json({ ok: false, error: String(e?.message ?? e), code: e?.code }, 400); }
  });
  await page.route((u) => !u.href.startsWith(`http://127.0.0.1:${PORT}/`), (r) => r.abort());

  const shot = async (name) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `collapse-one-line-${name}.png`) }); };
  const run = (cmd) => page.evaluate((x) => window.axfConsoleControl(x), cmd);
  const open = async () => {
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: 30_000 });
    let opened = null;
    for (let i = 0; i < 40 && !opened?.ok; i++) { opened = await run({ verb: 'open', address: `view:${TAB}` }).catch((e) => ({ ok: false, message: String(e) })); if (!opened?.ok) await sleep(500); }
    await page.locator(`.${B}__tree .${B}__row`).first().waitFor({ timeout: 20_000 });
    await sleep(1200); // the build panels read GET plans/<id>/build
  };
  /** Every top-level row (a plan) and what a person sees of it: row height, fold arrow, the build panel under it. */
  const measure = () => page.evaluate((B) => {
    const tree = document.querySelector(`.${B}__tree`);
    // one line: the row-height token, or the icon-button size when a control on the row is taller (computed in the tree)
    const probe = (v) => { const d = document.createElement('div'); d.style.cssText = `position:absolute;visibility:hidden;block-size:${v};`; tree.appendChild(d); const h = d.getBoundingClientRect().height; d.remove(); return h; };
    const rowH = probe('var(--fx-row-h)');
    const btnH = probe('var(--fx-size-icon-button-size)');
    const line = Math.max(rowH, btnH);
    const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.height > 0 && r.width > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
    const plans = [...tree.querySelectorAll(`:scope > .${B}__row`)].filter((li) => (li.style.getPropertyValue('--axp-ps2-depth') || '0').trim() === '0');
    const rows = plans.map((li) => {
      const panel = li.nextElementSibling?.classList.contains(`${B}__buildrow`) ? li.nextElementSibling : null;
      const border = parseFloat(getComputedStyle(li).borderBottomWidth) + parseFloat(getComputedStyle(li).borderTopWidth) || 0;
      return {
        title: li.querySelector(`.${B}__text`)?.textContent ?? '',
        height: li.getBoundingClientRect().height, border,
        fold: !!li.querySelector(`button.${B}__fold`), expanded: li.getAttribute('aria-expanded'),
        panel: !!panel && visible(panel), panelH: panel ? panel.getBoundingClientRect().height : 0,
      };
    });
    const scroller = (() => { for (let el = tree; el; el = el.parentElement) { const cs = getComputedStyle(el); if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight) return el; } return document.scrollingElement; })();
    return { line, rowH, btnH, rows, texts: [...tree.querySelectorAll(`.${B}__row .${B}__text`)].map((t) => t.textContent ?? ''), page: scroller.scrollHeight, view: scroller.clientHeight };
  }, B);
  const rowOf = (m, title) => m.rows.find((r) => r.title === title);
  const oneLine = (m, r) => r.height <= m.line + r.border + 1;
  const planRow = (title) => page.locator(`.${B}__tree > .${B}__row`).filter({ has: page.locator(`.${B}__text`, { hasText: title }) }).first();

  /* 1. on load: plans folded, a landed plan included; the landed plan has a fold arrow */
  await open();
  await shot('1-load');
  let m = await measure();
  console.log(`# one line = ${m.line}px (--fx-row-h ${m.rowH}px, icon button ${m.btnH}px) · page ${m.page}px for a ${m.view}px view`);
  check(m.rows.length === 2, 'both seeded plans are drawn as top-level rows', JSON.stringify(m.rows.map((r) => r.title)));
  check(!!rowOf(m, LANDED)?.fold, 'the landed plan (no planning steps of its own) has a fold arrow', JSON.stringify(rowOf(m, LANDED)));
  for (const r of m.rows) check(r.expanded === 'false' && !r.panel, `plans load folded: "${r.title}"`, `aria-expanded=${r.expanded}, build panel visible=${r.panel}`);

  /* 2. unfold by the arrows: the landed plan's build panel shows; the added step reads as the step */
  // pressed only when the row is folded: on a build that loads plans open, a press would fold it instead
  for (const title of [LANDED, IDEAS]) {
    if ((await planRow(title).getAttribute('aria-expanded').catch(() => null)) === 'true') continue;
    await planRow(title).locator(`button.${B}__fold`).click({ timeout: 5000 }).catch((e) => check(false, `the fold arrow of "${title}" can be pressed`, e.message.split('\n')[0]));
  }
  await sleep(1200);
  await shot('2-unfolded');
  m = await measure();
  check(!!rowOf(m, LANDED)?.panel, 'unfolded, the landed plan shows its build panel', JSON.stringify(rowOf(m, LANDED)));
  check(m.texts.includes(STEP), 'the added step\'s row text is the step text', JSON.stringify(m.texts));
  check(m.texts.includes(OLD_NOTE), 'a note titled only "Added by Brett" shows its own text', JSON.stringify(m.texts));
  check(!m.texts.some((t) => /^\s*added by\b/i.test(t)), 'no row reads "Added by Brett"', JSON.stringify(m.texts.filter((t) => /added by/i.test(t))));

  /* 3. the selected plan's long notes: clamped, with Show more */
  await planRow(IDEAS).locator(`.${B}__title`).first().click({ timeout: 5000 });
  const editor = page.locator(`.${B}__editor`).first();
  await editor.waitFor({ timeout: 10_000 }).catch(() => {});
  await editor.scrollIntoViewIfNeeded().catch(() => {});
  await sleep(600);
  await shot('3-notes');
  const notes = await page.evaluate(({ B, last }) => {
    const ed = document.querySelector(`.${B}__editor`);
    if (!ed) return { editor: false };
    const clamp = ed.querySelector(`.${B}__notes--clamped`);
    const lh = clamp ? parseFloat(getComputedStyle(clamp).lineHeight) || parseFloat(getComputedStyle(clamp).fontSize) * 1.5 : 0;
    const ta = [...ed.querySelectorAll('textarea')].find((t) => t.value.includes(last));
    return {
      editor: true, clamped: !!clamp, clampH: clamp ? clamp.getBoundingClientRect().height : 0, clampFull: clamp ? clamp.scrollHeight : 0, lines: clamp ? Math.round(clamp.getBoundingClientRect().height / lh) : 0,
      showMore: [...ed.querySelectorAll('button')].some((b) => /^\s*show more\s*$/i.test(b.textContent ?? '')),
      wholeTextField: !!ta && ta.getBoundingClientRect().height > 0 && ta.scrollHeight <= ta.clientHeight + 1,
    };
  }, { B, last: LAST_NOTE_LINE });
  check(notes.editor, 'selecting the plan opens its editor', JSON.stringify(notes));
  check(notes.clamped && notes.clampH < notes.clampFull && notes.lines <= 5, 'long notes are clamped to a few lines', JSON.stringify(notes));
  check(notes.showMore, 'clamped notes carry Show more', JSON.stringify(notes));
  check(!notes.wholeTextField, 'the editor does not show the whole notes text before Show more', JSON.stringify(notes));

  /* 4. Collapse all: every plan row one line, the landed one included; no build panel */
  const btn = page.getByRole('button', { name: 'Collapse all' }).first();
  if (await btn.isVisible().catch(() => false)) await btn.click();
  else {
    // on a phone the page toolbar may carry it in its overflow menu; the toolbar handler is the same action
    const res = await run({ verb: 'press', address: 'handler:plan-studio-2.collapse' }).catch((e) => ({ ok: false, message: String(e) }));
    if (!res?.ok) { await page.getByRole('button', { name: /more/i }).first().click().catch(() => {}); await sleep(400); await page.getByRole('menuitem', { name: 'Collapse all' }).first().click({ timeout: 4000 }).catch(() => {}); }
  }
  await sleep(1500);
  await page.evaluate((B) => document.querySelector(`.${B}__tree`)?.scrollIntoView({ block: 'start' }), B);
  await sleep(300);
  await shot('4-collapse-all');
  m = await measure();
  console.log(`# after Collapse all: page ${m.page}px for a ${m.view}px view · rows ${m.rows.map((r) => `${r.title}=${Math.round(r.height)}px${r.panel ? `+panel ${Math.round(r.panelH)}px` : ''}`).join(', ')}`);
  check(posts.some((p) => p.op === 'collapse' && p.all === true && p.collapsed !== false), 'Collapse all reached the hub', JSON.stringify(posts));
  for (const r of m.rows) {
    check(oneLine(m, r), `after Collapse all "${r.title}" is one line high`, `${r.height}px > one line ${m.line}px (+${r.border}px border)`);
    check(!r.panel, `after Collapse all "${r.title}" shows no build panel`, `build panel ${Math.round(r.panelH)}px visible`);
    check(r.expanded === 'false', `after Collapse all "${r.title}" reads folded`, `aria-expanded=${r.expanded}`);
  }
  check(m.rows.some((r) => r.title === LANDED), 'the landed plan is among the rows measured');

  /* 5. remembered: saved on the hub, and still folded after a reload */
  const saved = stored().items.filter((i) => i.kind === 'plan');
  check(saved.every((i) => i.collapsed === true), 'Collapse all saved every plan folded on the hub, the landed one included', JSON.stringify(saved.map((i) => ({ title: i.title, collapsed: i.collapsed }))));
  await open();
  await shot('5-reload');
  m = await measure();
  for (const r of m.rows) check(r.expanded === 'false' && !r.panel && oneLine(m, r), `after a reload "${r.title}" is still folded to one line`, JSON.stringify(r));

  await ctx.close();
  await browser.close(); browser = null;
} catch (e) {
  check(false, 'the run finished', e?.stack ?? String(e));
  await browser?.close().catch(() => {});
}
console.log(`\n${passed} passed, ${fails.length} failed${fails.length ? `:\n - ${fails.join('\n - ')}` : ''}`);
cleanup();
process.exit(fails.length ? 1 : 0);
