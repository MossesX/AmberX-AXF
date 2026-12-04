#!/usr/bin/env node
// Repro for plans-must-collapse-to-one-line-show s1: Plan Studio 2.0 on a phone viewport (546 px tall), measured
// before and after Collapse all and after a reload. Serves the worktree's dist/ with vite preview; the plugin's API is
// a mock that keeps a stored tree and answers GET state with live-core liveView (as tree.mjs does) and POST collapse
// with tree-core setCollapsed on the stored tree (as tree.mjs does).
//   node repro.mjs <worktree> <out-dir> <fixture|real>
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [WT, OUT, MODE = 'fixture'] = process.argv.slice(2);
const PS2 = join(WT, 'apps/console-web/plugins/plan-studio-2');
const APP = join(WT, 'apps/console-web');
const tc = await import(join(PS2, 'web/tree-core.mjs'));
const live = await import(join(PS2, 'web/live-core.mjs'));
const playwright = createRequire('/tmp/sc-pw/x.js')('playwright');
const TAB = 'plan-studio-2';
const PORT = 7193 + (MODE === 'real' ? 1 : 0);
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();

let stored; let builds; let landedId; let landedTitle;
if (MODE === 'real') {
  stored = JSON.parse(readFileSync('/projects/amberx-axf/_data/plan-studio-2/tree.json', 'utf8'));
  // as Brett left it before Collapse all: every flag as stored
  builds = JSON.parse(readFileSync('/projects/amberx-axf/_data/plan-studio-2/sent-builds.cache.json', 'utf8')).builds;
} else {
  let s = tc.emptyState();
  const add = (o) => { const r = tc.add(s, o); s = r.state; return r.item.id; };
  const LONG = Array.from({ length: 14 }, (_, i) => `Paragraph ${i + 1}: Brett on the call explained what this plan is for, what was tried, and what is left. `.repeat(3)).join('\n\n');
  const mine = add({ kind: 'plan', title: 'Ideas for December', body: LONG });
  add({ kind: 'step', parent: mine, title: 'Sketch the dashboard', minutes: 30 }); add({ kind: 'step', parent: mine, title: 'Write it up', done: true });
  add({ kind: 'note', parent: mine, title: 'Brett, Dec 3 (voice): plans should collapse to one line and show the step text first, not who added it', body: 'Brett, Dec 3 (voice): plans should collapse to one line and show the step text first, not who added it', by: 'claude' });
  landedTitle = 'Voice notes: retry a failed upload';
  landedId = add({ kind: 'plan', title: landedTitle, body: 'Retry uploads that failed on a bad connection.' }); // no planning steps of its own
  const bare = add({ kind: 'plan', title: 'Console idle load fix' }); // landed, its steps not read back (no step rows at all)
  const other = add({ kind: 'plan', title: 'Group chat audio' }); add({ kind: 'step', parent: other, title: 'Hear agents talk while typing' });
  stored = s;
  const st = (id, text) => ({ id, uid: `st-${id}`, splitBy: 'vps-fable', text, status: 'in-pr', model: 'Opus', estimate: '10 min', done: true, statusAt: ago(30), attempt: 1, prNumber: 915 });
  const pv = { state: 'landed', label: 'Landed', tone: 'success', icon: 'check', line: 'Merged into main with CI green.', attempt: 1, waitingOn: null };
  const b = (id, planRef, steps, number, pr) => ({ id, title: id, planRef, flow: live.FLOW, status: 'landed', steps, split: { by: 'vps', model: 'claude-fable-5-2', at: ago(80), stepCount: steps.length }, profiles: ['all'], createdAt: ago(90), statusAt: ago(4), attempt: 1, number, pr, pipelineView: pv });
  builds = [b('voice-notes-retry', landedId, [st('s1', 'Retry queue'), st('s2', 'Toast on retry'), st('s3', 'Tests for the retry queue'), st('s4', 'Phone shots')], 36, 915), b('console-idle-load-fix', bare, [], 38, 918)];
}
const view = () => live.liveView(stored, builds);
const planBuild = (planId) => { const sent = live.sentBuilds(builds, planId); return sent.length ? { ok: true, plan: { id: planId }, ...live.buildDetail(sent[sent.length - 1]) } : { ok: true, plan: { id: planId }, build: null, steps: [] }; };
const STATE = () => { const v = view(); return { ok: true, $axf: tc.SCHEMA, rev: v.rev, items: v.items, trash: [], store: 'repro', onHub: false, watch: false, sent: builds.length }; };
const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };
const posts = [];

const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: APP, stdio: 'ignore' });
process.on('exit', () => { try { server.kill('SIGTERM'); } catch { /* gone */ } });
const out = { mode: MODE, viewport: { width: 390, height: 546 } };
let browser; let page;
try {
  let up = false;
  for (let i = 0; i < 120 && !up; i++) { try { up = (await fetch(`http://127.0.0.1:${PORT}/`)).ok; } catch { /* not yet */ } if (!up) await sleep(500); }
  if (!up) throw new Error('vite preview did not start');
  mkdirSync(OUT, { recursive: true });
  browser = await playwright.chromium.launch();
  const ctx = await browser.newContext({ viewport: out.viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  page = await ctx.newPage();
  await page.route('**/api/**', async (r) => {
    const u = new URL(r.request().url());
    const json = (body) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (u.pathname === '/api/me') return json(ME);
    if (u.pathname === `/api/plugins/${TAB}/state`) return json(STATE());
    const pb = new RegExp(`^/api/plugins/${TAB}/plans/([^/]+)/build$`).exec(u.pathname);
    if (pb) return json(planBuild(decodeURIComponent(pb[1])));
    if (r.request().method() === 'POST' && u.pathname === `/api/plugins/${TAB}/collapse`) {
      const b = JSON.parse(r.request().postData() || '{}');
      const ids = b.all ? null : [tc.resolve(stored, b.id)?.id].filter(Boolean);
      const res = tc.setCollapsed(stored, ids, b.collapsed !== false); stored = res.state; posts.push({ ...b, storedChanged: res.changed });
      return json({ ok: true, changed: res.changed });
    }
    if (u.pathname === '/api/builds/events') return r.fulfill({ status: 200, contentType: 'text/event-stream', body: ': connected\n\n' });
    if (r.request().method() === 'GET' && u.pathname === '/api/events') return r.abort();
    return r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'offline (repro)' }) });
  });
  await page.route((u) => !u.href.startsWith(`http://127.0.0.1:${PORT}/`), (r) => r.abort());
  const open = async () => {
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: 30_000 });
    let o = null;
    for (let i = 0; i < 40 && !o?.ok; i++) { o = await page.evaluate((x) => window.axfConsoleControl(x), { verb: 'open', address: `view:${TAB}` }).catch(() => null); if (!o?.ok) await sleep(500); }
    for (let i = 0; i < 6; i++) {
      if (await page.waitForSelector('.axp-plan-studio-2__row', { timeout: 8_000, state: 'attached' }).then(() => true, () => false)) break;
      await page.evaluate((x) => window.axfConsoleControl(x), { verb: 'open', address: `view:${TAB}` }).catch(() => null);
    }
    await page.waitForSelector('.axp-plan-studio-2__row', { timeout: 8_000, state: 'attached' });
    await sleep(1500);
  };
  const measure = (title) => page.evaluate((title) => {
    const scrollers = [document.scrollingElement, ...document.querySelectorAll('*')].filter((e) => e && e.scrollHeight > e.clientHeight + 2 && getComputedStyle(e).overflowY !== 'visible' && getComputedStyle(e).overflowY !== 'hidden');
    const top = scrollers.sort((a, b) => b.scrollHeight - a.scrollHeight)[0] || document.scrollingElement;
    const rows = [...document.querySelectorAll('.axp-plan-studio-2__tree > .axp-plan-studio-2__row')];
    const plans = rows.filter((li) => li.style.getPropertyValue('--axp-ps2-depth') === '0');
    const rowOf = (li) => {
      const t = li.querySelector('.axp-plan-studio-2__text')?.textContent ?? '';
      const next = li.nextElementSibling?.classList.contains('axp-plan-studio-2__buildrow') ? li.nextElementSibling : null;
      // the plan's whole block: its row, its build panel, and every deeper row under it until the next plan
      let end = li.nextElementSibling; let block = li.getBoundingClientRect().height;
      while (end && !(end.classList.contains('axp-plan-studio-2__row') && end.style.getPropertyValue('--axp-ps2-depth') === '0')) { block += end.getBoundingClientRect().height; end = end.nextElementSibling; }
      return { title: t, row: Math.round(li.getBoundingClientRect().height), panel: next ? Math.round(next.getBoundingClientRect().height) : 0, block: Math.round(block), fold: !!li.querySelector('button.axp-plan-studio-2__fold'), leaf: !!li.querySelector('.axp-plan-studio-2__fold.is-leaf'), expanded: li.getAttribute('aria-expanded'), table: !!next?.querySelector('table') };
    };
    const tree = document.querySelector('.axp-plan-studio-2__tree');
    const ed = document.querySelector('.axp-plan-studio-2__editor');
    return {
      scroller: top === document.scrollingElement ? 'document' : `${top.tagName.toLowerCase()}.${[...top.classList].join('.')}`,
      pageHeight: top.scrollHeight, viewHeight: top.clientHeight, screens: +(top.scrollHeight / innerHeight).toFixed(1),
      treeHeight: tree ? Math.round(tree.getBoundingClientRect().height) : 0, editorHeight: ed ? Math.round(ed.getBoundingClientRect().height) : 0,
      rowLineHeight: Math.round(document.querySelector('.axp-plan-studio-2__row')?.getBoundingClientRect().height ?? 0),
      planRows: plans.length, sentPanels: document.querySelectorAll('.axp-plan-studio-2__buildrow').length, openTables: document.querySelectorAll('.axp-plan-studio-2__stepstable').length,
      target: title ? plans.map(rowOf).find((r) => r.title === title) ?? null : null,
      tallest: plans.map(rowOf).sort((a, b) => b.block - a.block).slice(0, 8),
    };
  }, title);
  const shot = async (name, full = false) => { const p = join(OUT, `${MODE}-${name}.png`); await page.screenshot({ path: p, fullPage: full }); return p; };
  const scrollTo = async (title) => { await page.evaluate((t) => [...document.querySelectorAll('.axp-plan-studio-2__row')].find((li) => li.querySelector('.axp-plan-studio-2__text')?.textContent === t)?.scrollIntoView({ block: 'start' }), title); await sleep(400); };

  await open();
  if (MODE === 'real') {
    const lv = view().items.filter((i) => i.kind === 'plan' && i.live?.state === 'landed');
    const noOwn = lv.filter((p) => !tc.children(stored, p.id).length);
    out.store = { items: stored.items.length, plans: stored.items.filter((i) => i.kind === 'plan').length, landedPlans: lv.length, landedWithoutOwnSteps: noOwn.length };
    landedTitle = (noOwn.find((p) => view().items.some((r) => r.parent === p.id)) ?? noOwn[0])?.title;
  }
  out.landedTitle = landedTitle;
  out.before = await measure(landedTitle);
  out.shots = [await shot('1-open-top')];
  if (landedTitle) { await scrollTo(landedTitle); out.shots.push(await shot('2-landed-before-collapse')); }
  // Collapse all: the page toolbar button (handler plan-studio-2.collapse); on a phone it may sit in the overflow menu
  const btn = page.getByRole('button', { name: 'Collapse all' }).first();
  if (await btn.isVisible().catch(() => false)) await btn.click(); else {
    await page.getByRole('button', { name: /more/i }).first().click().catch(() => {});
    await sleep(400);
    await page.getByRole('menuitem', { name: 'Collapse all' }).first().click({ timeout: 4000 }).catch(async () => { await page.evaluate(() => window.axfConsoleControl({ verb: 'press', address: 'handler:plan-studio-2.collapse' })); });
  }
  await sleep(1500);
  out.afterCollapseAll = await measure(landedTitle);
  await page.evaluate(() => (document.scrollingElement.scrollTop = 0)); await sleep(300);
  out.shots.push(await shot('3-after-collapse-all-top'));
  if (landedTitle) { await scrollTo(landedTitle); out.shots.push(await shot('4-landed-after-collapse-all')); }
  // the landed plan's fold arrow, pressed by hand
  if (landedTitle) {
    const fold = page.getByRole('button', { name: `Collapse ${landedTitle}` }).first();
    out.landedFoldButton = await fold.count() ? 'Collapse button present' : ((await page.getByRole('button', { name: `Expand ${landedTitle}` }).count()) ? 'Expand button present (folded)' : 'no fold button');
  }
  // select the plan with the long notes: the editor on a phone
  if (MODE === 'fixture') {
    await page.evaluate(() => [...document.querySelectorAll('.axp-plan-studio-2__title')].find((b) => b.textContent.includes('Ideas for December'))?.click());
    await sleep(800);
    await page.evaluate(() => document.querySelector('.axp-plan-studio-2__editor')?.scrollIntoView({ block: 'start' })); await sleep(400);
    out.editor = await measure(null).then((m) => ({ editorHeight: m.editorHeight, pageHeight: m.pageHeight }));
    out.notesField = await page.evaluate(() => { const ta = document.querySelector('.axp-plan-studio-2__editor textarea'); return ta ? { rows: ta.rows, chars: ta.value.length, clientHeight: ta.clientHeight, scrollHeight: ta.scrollHeight } : null; });
    out.shots.push(await shot('5-editor-long-notes'));
    await page.getByRole('button', { name: 'Expand Ideas for December' }).first().click().catch(() => {});
    await sleep(600);
    await scrollTo('Ideas for December'); out.shots.push(await shot('6-plan-note-row'));
    out.noteRow = await page.evaluate(() => { const li = [...document.querySelectorAll('.axp-plan-studio-2__row')].find((x) => x.querySelector('.axp-plan-studio-2__text')?.textContent.startsWith('Brett, Dec 3')); return li ? { kindIcon: !!li.querySelector('.axp-plan-studio-2__kind'), checkbox: !!li.querySelector('input[type=checkbox]'), visibleText: li.querySelector('.axp-plan-studio-2__text').textContent.slice(0, 40), textWidth: Math.round(li.querySelector('.axp-plan-studio-2__text').getBoundingClientRect().width), scrollWidth: li.querySelector('.axp-plan-studio-2__text').scrollWidth } : null; });
  }
  // reload: what the server stored
  await open();
  out.afterReload = await measure(landedTitle);
  out.posts = posts;
  writeFileSync(join(OUT, `${MODE}-measure.json`), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
  await browser.close(); server.kill('SIGTERM'); process.exit(0);
} catch (e) { console.error(e.stack || e.message); try { await page.screenshot({ path: join(OUT, "fail.png") }); console.error(await page.evaluate(() => document.body.innerText.slice(0, 800))); } catch {} writeFileSync(join(OUT, `${MODE}-measure.json`), JSON.stringify(out, null, 1)); await browser?.close(); server.kill('SIGTERM'); process.exit(1); }
