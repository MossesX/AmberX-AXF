/**
 * Click-through of the desktop's page dialogs and text fields in a real browser, on a phone (412x915, touch) and a
 * wide screen (1440x900):
 *
 *   - every dialog of a page is the window and dialog library's (framework/libs/windows): it opens, closes with
 *     Escape, with Back (the phone's, `axfDesktopBack`) and with its Close, its buttons row runs the page's presses,
 *     and what was typed in it stays when the page behind it updates;
 *   - every text field is the shared one (desk/text-field.mjs): a 300 character plan name wraps and stays one value
 *     (Enter saves it, a pasted paragraph becomes one line), a step's text is a multi-line box (Enter is a new line,
 *     the line breaks are still there after a reload), long words and links break instead of pushing the page
 *     sideways, a log wraps with its Wrap switch, a name in a list may stop after three lines, and the cursor stays
 *     where it is while a live update draws the page again.
 *
 *   AXF_PLAYWRIGHT=<a playwright-core folder> npx -y tsx apps/devconsole/desk-dialogs-fields.clickthrough.test.ts [--shots <dir>] [--must-run]
 *
 * The stage is the real host and the real page (`server/host.ts`, `index.html`, `main.mjs`, `desktop.css`, the
 * framework's stylesheet, the look and the library bundled as /windows.mjs), one shell on a store kept in memory, with
 * a test app that answers a page@1 screen. Nothing of the live console is touched. With no Playwright it says so and
 * ends 0 (`SKIPPED`), unless `--must-run`.
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createAppSettings } from '../../framework/core/amberx-settings';
import { createAmberxShell, type ShellStore } from '../../framework/core/amberx-shell';
import { createSkinPreview } from '../../framework/core/amberx-skins';
import { createSettingsPages, type SettingsOwner } from '../../framework/core/settings-page';
import { pageProblems } from '../../framework/core/engines/page';
import { loadHostFiles } from './server/files';
import { HOST_DOMAIN, HOST_ENV, createHost, wallSign } from './server/host';

const argv = process.argv.slice(2);
const arg = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : ''; };
const MUST = argv.includes('--must-run');
const SHOTS = arg('--shots');
const require = createRequire(import.meta.url);
let pw: any = null;
for (const name of [process.env.AXF_PLAYWRIGHT, 'playwright-core', 'playwright'].filter(Boolean)) { try { const m = require(name as string); if (m?.chromium) { pw = m; break; } } catch { /* the next one */ } }
if (!pw) { console.log('SKIPPED: no Playwright on this machine (set AXF_PLAYWRIGHT to a playwright-core folder).'); process.exit(MUST ? 1 : 0); }

let failed = 0; let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') { if (ok) { passed++; return; } failed++; console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`); }

/* ------------------------------------------------------------------ the test app: a plan with a long name */

const LONG_NAME = `Plan ${'for the new desktop, where every window floats and every text field wraps, '.repeat(4)}`.slice(0, 300);
const LONG_LINK = `https://example.invalid/${'a-very-long-path-segment-with-no-spaces-'.repeat(6)}end`;
const LONG_ID = `p-${'e33c2e88'.repeat(5)}`;
const plan = { name: LONG_NAME, step: 'First line of the step', tick: 0, dialog: false, note: '', saves: 0, renames: 0 };
const fresh = () => Object.assign(plan, { name: LONG_NAME, step: 'First line of the step', tick: 0, dialog: false, note: '', saves: 0, renames: 0 });

const act = (id: string, label: string, command: string, more: Record<string, unknown> = {}) => ({ id, label, command: `plans.${command}`, ...more });
function screen() {
  return {
    kind: 'page', screen: 'plans', title: 'Plans', address: 'view:plans',
    blocks: [
      { kind: 'head', title: plan.name, text: `Its link: ${LONG_LINK}` },
      {
        kind: 'form', id: 'plan', label: 'The plan', fields: [
          { id: 'name', kind: 'text', label: 'Name', value: plan.name, max: 400, save: act('rename', 'Rename', 'rename') },
          { id: 'step', kind: 'area', label: 'Step text', value: plan.step, max: 4000, save: act('step', 'Save the step', 'step') },
          { id: 'reason', kind: 'text', label: 'Reason', value: '', max: 400 },
          { id: 'count', kind: 'number', label: 'Steps', value: 3 },
        ],
      },
      { kind: 'grid', id: 'list', label: 'Plans', columns: [{ id: 'name', label: 'Name', size: 'main' }, { id: 'id', label: 'Id' }], rows: [{ id: 'p1', cells: [{ text: plan.name }, { text: LONG_ID, mono: true }], action: act('open', 'Open the plan', 'dialog.open') }] },
      { kind: 'text', id: 'log', label: 'Log', mono: true, text: `build ${LONG_ID} ${'x'.repeat(220)}\nsecond line of the log` },
      { kind: 'text', id: 'live', text: `Live: ${plan.tick}` },
      { kind: 'actions', id: 'acts', items: [act('notes', 'Edit notes', 'dialog.open')] },
    ],
    ...(plan.dialog ? {
      dialog: {
        id: 'notes', title: `Notes for ${plan.name}`.slice(0, 300), text: `Live: ${plan.tick}`,
        blocks: [
          { kind: 'form', id: 'notes', label: 'Notes', fields: [{ id: 'note', kind: 'text', label: 'Note', value: plan.note, max: 2000 }, { id: 'title', kind: 'text', label: 'Title', max: 200 }] },
          { kind: 'text', id: 'dlive', text: `Dialog live: ${plan.tick}` },
        ],
        actions: [act('cancel', 'Cancel', 'dialog.close'), act('save', 'Save', 'notes.save', { tone: 'primary' })],
        close: act('close', 'Close', 'dialog.close'),
      },
    } : {}),
  };
}
const PLANS = {
  id: 'plans', label: 'Plans', icon: 'layers', kind: 'app',
  commands: [
    { id: 'screen', label: 'The plans page', effect: 'read', run: () => screen() },
    { id: 'rename', label: 'Rename the plan', run: (a) => { plan.name = String(a.name ?? ''); plan.renames++; return {}; } },
    { id: 'step', label: 'Save the step', run: (a) => { plan.step = String(a.step ?? ''); return {}; } },
    { id: 'dialog.open', label: 'Edit notes', phrases: ['edit the notes'], run: () => { plan.dialog = true; return {}; } },
    { id: 'dialog.close', label: 'Close the notes', run: () => { plan.dialog = false; return {}; } },
    { id: 'notes.save', label: 'Save the notes', run: () => { plan.saves++; return {}; } },
    { id: 'tick', label: 'Tick', run: () => { plan.tick++; return {}; } },
  ],
};
plan.dialog = true;
check('the test page is a page@1 document (with its dialog)', pageProblems(screen()).length === 0, pageProblems(screen()));
plan.dialog = false;

/* ------------------------------------------------------------------ the stage */

const files = loadHostFiles();
const SECRET = 'dialogs-fields-stage-secret-0123456789abcdef012';
const env: Record<string, string> = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'dialogs-fields' };
const data = new Map<string, unknown>();
const store = (owner: string): ShellStore => ({
  value: async (rel, fallback = null) => (data.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${owner}|${rel}`))) : fallback),
  set: async (rel, v) => { data.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
  delete: async (rel) => { data.delete(`${owner}|${rel}`); },
});
const shell = createAmberxShell({ store });
const owners: SettingsOwner[] = [];
let skins: ReturnType<typeof createSkinPreview> | null = null;
const settings = createSettingsPages({ shell, settings: createAppSettings({ shell, desktop: true, assets: files.assets, store }), skins: () => skins, owners: () => owners, store, tips: { who: 'owner', policy: { get: async () => 'off' as const } }, widgets: { own: () => [] } });
skins = createSkinPreview({ shell, assets: files.assets, store });
shell.install(PLANS as never);
owners.push({ id: 'plans', label: 'Plans', kind: 'app', manifest: { noSettings: 'Plans has nothing to choose.' } });
const host = createHost({ shell, settings, skins, env: (n) => env[n], page: files.page, assets: files.assets });
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const now = Math.floor(Date.now() / 1000);
  const headers = { ...Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v])), host: HOST_DOMAIN, ...(req.headers.origin ? { origin: `https://${HOST_DOMAIN}` } : {}), 'x-auth-via': 'session', 'x-auth-user': 'brett', 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, 'brett', 'admin', '*', HOST_DOMAIN, now) };
  const r = await host.handle({ method: req.method ?? 'GET', url: req.url || '/', headers, body });
  res.writeHead(r.status, r.headers).end(r.body);
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
const run = (command: string, args: Record<string, unknown> = {}) => shell.run(command, args);

/* ------------------------------------------------------------------ the browser */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => Promise<unknown> | unknown, ms = 5000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return v; await sleep(80); } };
const browser = await pw.chromium.launch();
const FIELD = (id: string) => `[data-axf-target="view:plans/setting:plan-${id}"]`;
const NOTE = '[data-axf-target="view:plans/panel:notes/setting:notes-note"]';
const DIALOG = '.axf-windows-dialog[data-axf-page-dialog="notes"]';
/** the page draws again, the way a live update does: the shell said something changed, and the page reads it again */
const liveUpdate = async (page: any) => { await run('plans.tick'); await page.evaluate(() => window.dispatchEvent(new Event('resize'))); };

async function pass(tag: string, viewport: { width: number; height: number }, phone: boolean) {
  fresh();
  const ctx = await browser.newContext({ viewport, ...(phone ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}) });
  await ctx.addInitScript('globalThis.__name = (f) => f;');
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.message));
  await run('amberx.open', { app: 'plans' });
  const w = shell.workspace?.().windows?.find?.((x) => x.app === 'plans');
  if (w && !w.maximized) await run('amberx.window.maximize', { window: w.key ?? 'plans' }).catch(() => {});
  await page.goto(`${base}/`);
  await page.waitForSelector(FIELD('name'), { timeout: 15000 });
  await sleep(500);

  /* -- the fields are the shared one -- */
  const kinds = await page.evaluate(() => Object.fromEntries(['name', 'step', 'reason', 'count'].map((id) => { const n = document.querySelector(`[data-axf-target="view:plans/setting:plan-${id}"]`); return [id, n ? `${n.localName}:${n.getAttribute('data-axf-textfield')}` : 'none']; })));
  check(`[${tag}] a name is one value that wraps, a step's text and a reason are multi-line boxes, a number stays one line`, kinds.name === 'textarea:value' && kinds.step === 'textarea:lines' && kinds.reason === 'textarea:lines' && kinds.count === 'input:line', kinds);
  const fit = await page.evaluate(() => {
    const n = document.querySelector('[data-axf-target="view:plans/setting:plan-name"]') as HTMLTextAreaElement;
    const cs = getComputedStyle(n);
    const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
    const head = document.querySelector('[data-axf-page="plans"] .fx-pagehead h2') as HTMLElement;
    const link = document.querySelector('[data-axf-page="plans"] .fx-pagehead .fx-muted') as HTMLElement;
    const body = document.querySelector('[data-axf-page="plans"] .fx-page__body') as HTMLElement;
    return {
      value: n.value.length, lines: Math.round(n.clientHeight / line), fieldSide: n.scrollWidth - n.clientWidth,
      pageSide: document.documentElement.scrollWidth - window.innerWidth, bodySide: body.scrollWidth - body.clientWidth,
      head: head.textContent === n.value && head.scrollHeight <= head.clientHeight + 1 && getComputedStyle(head).textOverflow !== 'ellipsis',
      link: link.scrollWidth <= link.clientWidth + 1 && link.scrollHeight <= link.clientHeight + 1 && link.textContent.endsWith('end'),
    };
  });
  check(`[${tag}] the 300 character name is whole in its field, wrapped over more than one line, never sideways`, fit.value === 300 && fit.lines >= 2 && fit.fieldSide <= 1, fit);
  check(`[${tag}] the page never scrolls sideways (a long name, a long link, a long id)`, fit.pageSide <= 0 && fit.bodySide <= 1, fit);
  check(`[${tag}] the plan's name on its page is shown whole, not cut off with dots, and the long link breaks`, fit.head && fit.link, fit);
  const list = await page.evaluate(() => {
    const name = document.querySelector('[data-axf-grid="list"] [data-axf-row="p1"] .fx-pagegrid__text') as HTMLElement;
    const id = document.querySelectorAll('[data-axf-grid="list"] [data-axf-row="p1"] .fx-pagegrid__text')[1] as HTMLElement;
    return { whole: name?.textContent?.length, lines: name?.getAttribute('data-lines'), wrap: name?.classList.contains('amberx-wrap'), idBreaks: id ? id.scrollWidth <= id.clientWidth + 1 : false };
  });
  check(`[${tag}] in the list the name is whole text that may stop after a few lines (a compact list), and a long id breaks`, list.whole === 300 && list.lines === '3' && list.wrap && list.idBreaks, list);
  const log = await page.evaluate(() => { const c = document.querySelector('[data-axf-target="view:plans/part:log"]') as HTMLElement; const pre = c?.querySelector('pre') as HTMLElement; return { wrap: c?.getAttribute('data-wrap'), side: pre ? pre.scrollWidth - pre.clientWidth : -1, lines: pre?.textContent?.includes('\n') }; });
  if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.evaluate(() => document.querySelector('[data-axf-page="plans"] .fx-page__body')?.scrollTo(0, 0)); await page.screenshot({ path: path.join(SHOTS, `${tag}-1-long-name.png`) }); }
  check(`[${tag}] a log wraps, its lines kept`, log.wrap === 'on' && log.side <= 1 && log.lines, log);
  await page.locator('[data-axf-target="view:plans/part:log/switch:wrap"]').click({ force: true });
  const logOff = await page.evaluate(() => { const c = document.querySelector('[data-axf-target="view:plans/part:log"]') as HTMLElement; const pre = c.querySelector('pre') as HTMLElement; return { wrap: c.getAttribute('data-wrap'), side: pre.scrollWidth - pre.clientWidth, pageSide: document.documentElement.scrollWidth - window.innerWidth }; });
  check(`[${tag}] its Wrap switch shows the lines whole, scrolled inside the block only`, logOff.wrap === 'off' && logOff.side > 0 && logOff.pageSide <= 0, logOff);

  /* -- one value: Enter saves it, a pasted paragraph is one line -- */
  const name = page.locator(FIELD('name'));
  await name.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('A pasted paragraph,\nwith line breaks\r\nin it.');
  const pasted = await name.inputValue();
  check(`[${tag}] line breaks pasted into a name become spaces`, pasted === 'A pasted paragraph, with line breaks in it.', pasted);
  await page.keyboard.press('Enter');
  await until(() => plan.renames > 0);
  check(`[${tag}] Enter saves the name, with no line break in it`, plan.renames === 1 && plan.name === 'A pasted paragraph, with line breaks in it.', plan);

  /* -- lines: Enter is a new line, kept after a reload -- */
  const step = page.locator(FIELD('step'));
  await step.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('one');
  await page.keyboard.press('Enter');
  await page.keyboard.type('two');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('pasted\nparagraph');
  const typed = await step.inputValue();
  check(`[${tag}] Enter makes a new line in a step's text, and pasted line breaks stay`, typed === 'one\ntwo\npasted\nparagraph', typed);
  const tall = await step.evaluate((n: HTMLTextAreaElement) => n.clientHeight > parseFloat(getComputedStyle(n).lineHeight) * 3);
  check(`[${tag}] the box grew with the text`, tall);
  await page.locator(FIELD('reason')).click();
  await until(() => plan.step.includes('\n'));
  check(`[${tag}] leaving the step's text saves it with its line breaks`, plan.step === 'one\ntwo\npasted\nparagraph', plan.step);
  await page.reload();
  await page.waitForSelector(FIELD('step'), { timeout: 15000 });
  const after = await page.locator(FIELD('step')).inputValue();
  check(`[${tag}] the line breaks are still there after a reload`, after === 'one\ntwo\npasted\nparagraph', after);

  /* -- typing during a live update: the cursor and what is typed stay -- */
  const reason = page.locator(FIELD('reason'));
  await reason.click();
  await page.keyboard.type('because ');
  await liveUpdate(page);
  await page.keyboard.type('it ');
  await until(async () => (await page.locator('[data-axf-page="plans"]').textContent())?.includes(`Live: ${plan.tick}`));
  await page.keyboard.type('wraps');
  const during = await page.evaluate(() => { const n = document.activeElement as HTMLTextAreaElement; return { id: n?.getAttribute('data-axf-target'), value: n?.value, caret: n?.selectionStart, length: n?.value.length }; });
  check(`[${tag}] typing during a live update: every letter is kept, the field keeps the keyboard and the cursor its place`, during.id === 'view:plans/setting:plan-reason' && during.value === 'because it wraps' && during.caret === during.length, during);
  await reason.evaluate((n: HTMLTextAreaElement) => n.setSelectionRange(3, 3));
  await liveUpdate(page);
  await until(async () => (await page.locator('[data-axf-page="plans"]').textContent())?.includes(`Live: ${plan.tick}`));
  await sleep(150);
  const mid = await page.evaluate(() => { const n = document.activeElement as HTMLTextAreaElement; return { id: n?.getAttribute('data-axf-target'), caret: n?.selectionStart }; });
  check(`[${tag}] a cursor in the middle of the text stays there through a live update`, mid.id === 'view:plans/setting:plan-reason' && mid.caret === 3, mid);

  /* -- dialogs: the library's, opened, closed with Escape, Back and Close -- */
  const openNotes = async () => {
    await page.locator('[data-axf-target="view:plans/button:acts-notes"]').click();
    return page.waitForSelector(DIALOG, { timeout: 5000 }).then(() => true, () => false);
  };
  check(`[${tag}] Edit notes opens the dialog, drawn by the window and dialog library`, await openNotes());
  const made = await page.evaluate(() => {
    const d = document.querySelector('.axf-windows-dialog[data-axf-page-dialog="notes"]') as HTMLElement;
    return {
      layer: Boolean(d?.closest('.axf-windows-dialog-layer')), role: d?.getAttribute('role'), modal: d?.getAttribute('aria-modal'),
      title: d?.querySelector('.fx-dialog__head .fx-heading')?.textContent, close: Boolean(d?.querySelector('[data-axf-dialog-close][data-axf-target="view:plans/panel:notes/button:close"]')),
      buttons: [...(d?.querySelectorAll('[data-axf-dialog-buttons] [data-axf-dialog-button]') ?? [])].map((b) => b.getAttribute('data-axf-target')),
      focus: document.activeElement?.getAttribute('data-axf-target'), own: document.querySelectorAll('.fx-dialog:not(.axf-windows-dialog)').length,
      headSide: (() => { const h = d?.querySelector('.fx-dialog__head .fx-heading') as HTMLElement; return h ? h.scrollWidth - h.clientWidth : -1; })(),
    };
  });
  check(`[${tag}] the dialog has the library's title, Close and buttons row, and no dialog is drawn another way`, made.layer && made.role === 'dialog' && made.modal === 'true' && made.title === `Notes for ${plan.name}`.slice(0, 300) && made.close && made.buttons.join() === 'view:plans/panel:notes/button:dialog-cancel,view:plans/panel:notes/button:dialog-save' && made.own === 0, made);
  check(`[${tag}] a long name in a dialog's title is shown whole, wrapped`, made.headSide <= 1, made);
  check(`[${tag}] the dialog that opened took the keyboard: its first field`, made.focus === 'view:plans/panel:notes/setting:notes-note', made);
  await page.keyboard.type('kept through the update');
  const tickBefore = plan.tick;
  await liveUpdate(page);
  await until(async () => (await page.locator(DIALOG).textContent().catch(() => ''))?.includes(`Dialog live: ${tickBefore + 1}`));
  await page.keyboard.type('!');
  const kept = await page.evaluate(() => { const n = document.activeElement as HTMLTextAreaElement; const d = document.querySelector('.axf-windows-dialog[data-axf-page-dialog="notes"]'); return { id: n?.getAttribute('data-axf-target'), value: n?.value, live: d?.textContent?.includes('Dialog live:'), count: document.querySelectorAll('.axf-windows-dialog').length }; });
  check(`[${tag}] what was typed in the dialog stays when the page behind it updates, and the dialog is not made twice`, kept.id === 'view:plans/panel:notes/setting:notes-note' && kept.value === 'kept through the update!' && kept.count === 1, kept);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${tag}-2-dialog.png`) });
  await page.locator('[data-axf-target="view:plans/panel:notes/button:dialog-save"]').click();
  await until(() => plan.saves > 0);
  check(`[${tag}] a button of the buttons row runs the page's press`, plan.saves === 1, plan);
  // (pressed at once, while the Save may still be on its way: the close goes right after it, never dropped)
  await page.keyboard.press('Escape');
  const escaped = await until(async () => !(await page.$(DIALOG)) && !plan.dialog);
  check(`[${tag}] Escape closes the dialog, and the shell is told`, escaped, plan);
  const back = await until(async () => (await page.evaluate(() => document.activeElement?.getAttribute('data-axf-target'))) === 'view:plans/button:acts-notes', 2000);
  check(`[${tag}] and the keyboard goes back to where he was`, back, await page.evaluate(() => document.activeElement?.getAttribute('data-axf-target')));
  await openNotes();
  const said = await page.evaluate(() => (window as any).axfDesktopBack());
  const backed = await until(async () => !(await page.$(DIALOG)) && !plan.dialog);
  check(`[${tag}] Back closes the dialog`, said === 'dialog' && backed, { said, plan });
  await openNotes();
  await page.locator('[data-axf-target="view:plans/panel:notes/button:close"]').click();
  check(`[${tag}] its Close closes it`, await until(async () => !(await page.$(DIALOG)) && !plan.dialog));
  await openNotes();
  await run('plans.dialog.close');
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  check(`[${tag}] a dialog the shell closed (a command, by voice) goes from the screen`, await until(async () => !(await page.$(DIALOG))));
  // by voice: the same command as the press
  await page.evaluate(() => fetch('api/shell/voice', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'edit the notes' }) }));
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  check(`[${tag}] said by voice, the notes dialog opens`, await page.waitForSelector(DIALOG, { timeout: 5000 }).then(() => plan.dialog, () => false));
  await page.keyboard.press('Escape');
  await until(async () => !(await page.$(DIALOG)));

  check(`[${tag}] the page logged no error`, errors.length === 0, errors);
  await ctx.close();
  await run('amberx.close', { app: 'plans' }).catch(() => {});
}

try {
  await pass('phone', { width: 412, height: 915 }, true);
  await pass('wide', { width: 1440, height: 900 }, false);
} finally {
  await browser.close();
  server.close();
}
console.log(`desk dialogs and fields click-through: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
