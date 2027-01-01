/**
 * Settings with no levels and no Where it opens, clicked through in a real browser (Brett, Dec 31 2026, voice: "every
 * settings interface has the simple basic developer and administrator. I don't want that anymore. I just want
 * everything." and "rip out the where it opens. In every settings").
 *
 *   AXF_PLAYWRIGHT=<a playwright-core folder> npx -y tsx apps/devconsole/settings-no-levels.clickthrough.test.ts [--shots <dir>]
 *
 * The real page (index.html, main.mjs and its parts, axf.css, desktop.css) is served by the real host in front of a
 * real shell with an in-memory store. The apps on it list settings the way a manifest written before did: each names
 * one of the four old levels. Before the page is opened, the store is given what was saved before: a level and a
 * hidden level toolbar for an app, the same for the desktop, and where a plugin opens.
 *
 * Fails when, on a computer or a phone, light or dark:
 *   - a settings page (an app's, the desktop's) draws a level toolbar, a "More settings" container or any of the words
 *     Simple / Basic / Developer / Administrator as something to pick
 *   - a setting its manifest put at Developer or Administrator is not on the page, or is not in sight when scrolled to
 *   - Where it opens or Opens in is anywhere on a settings page
 *   - what was saved before breaks a page, or is still on axHub after the pages were opened
 *   - "settings level simple" or "opens in a tab", said out loud, changes anything
 *   - a window is drawn as a tab or a dialog because of a choice saved before
 *   - the page logs an error
 * With no Playwright on the machine it says so and ends 0 (`SKIPPED`), unless `--must-run`.
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time
import http from 'node:http';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { RETIRED_APP_SETTING_KEYS, appSettingsOwner, createAppSettings } from '../../framework/core/amberx-settings';
import { SHELL_STORE_OWNER, createAmberxShell, type ShellStore } from '../../framework/core/amberx-shell';
import { createSkinPreview } from '../../framework/core/amberx-skins';
import { RETIRED_DESKTOP_SETTINGS_DOC } from '../../framework/core/desktop-settings';
import { RETIRED_PLACEMENT_KEY } from '../../framework/core/settings-list';
import { RETIRED_PAGE_DOC, createSettingsPages, type SettingsOwner, type SettingsPages } from '../../framework/core/settings-page';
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

/* ------------------------------------------------------------------ the stage */

const files = loadHostFiles();
const SECRET = 'no-levels-stage-secret-0123456789abcdef01234567';
const env: Record<string, string> = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'no-levels' };
const data = new Map<string, unknown>();
const store = (owner: string): ShellStore => ({
  value: async (rel, fallback = null) => (data.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${owner}|${rel}`))) : fallback),
  set: async (rel, v) => { data.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
  delete: async (rel) => { data.delete(`${owner}|${rel}`); },
});
const shell = createAmberxShell({ store });
// manifests as they were written before: every setting names one of the four old levels
const NOTES = {
  id: 'notes', name: 'Notes', settings: [
    { key: 'autosave', label: 'Save as I type', type: 'boolean', default: true, level: 'simple', hint: 'Every change is kept as it is typed.' },
    { key: 'rowHeight', label: 'Row height', type: 'choice', options: ['compact', 'comfortable'], default: 'compact', level: 'basic' },
    { key: 'tint', label: 'Note tint', type: 'color', default: '#2266cc', level: 'developer', section: 'Look of a note' },
    { key: 'keep', label: 'History kept', type: 'number', default: 20, min: 1, max: 500, unit: 'versions', level: 'administrator', section: 'History', hint: 'Older versions are forgotten.' },
  ],
};
const FORECAST = {
  id: 'forecast', name: 'Forecast', settings: [
    { key: 'units', label: 'Units', type: 'choice', options: ['metric', 'imperial'], default: 'metric', level: 'simple' },
    { key: 'refresh', label: 'Minutes between updates', type: 'number', default: 30, min: 5, max: 240, unit: 'minutes', level: 'administrator' },
  ],
};
const owners: SettingsOwner[] = [];
let skins: ReturnType<typeof createSkinPreview> | null = null;
let pages: SettingsPages | null = null;
const defaults = createAppSettings({
  shell, desktop: true, assets: files.assets, store,
  sections: async (app) => (pages ? pages.sections(app) : []),
  listed: { changed: async (id) => (pages ? pages.listed.changed(id) : false), reset: async (id) => { await pages?.listed.reset(id); } },
});
pages = createSettingsPages({ shell, settings: defaults, skins: () => skins, owners: () => owners, store, tips: { who: 'owner', policy: { get: async () => 'choice', set: async (v) => v } } });
const settings = pages;
skins = createSkinPreview({ shell, assets: files.assets, store });
for (const [m, icon] of [[NOTES, 'layers'], [FORECAST, 'home']] as const) {
  shell.install({ id: m.id, label: m.name, icon, kind: 'app' } as never);
  owners.push({ id: m.id, label: m.name, kind: 'app', manifest: m });
}
// what was saved before Dec 31 2026
const OLD_APP = Object.fromEntries(RETIRED_APP_SETTING_KEYS.map((k) => [k, k === 'level' ? 'simple' : false]));
data.set(`${appSettingsOwner('notes')}|settings.json`, OLD_APP);
data.set(`${SHELL_STORE_OWNER}|${RETIRED_DESKTOP_SETTINGS_DOC}`, { level: 'simple', levelBar: false });
data.set(`plugins/notes|${RETIRED_PAGE_DOC}`, { [RETIRED_PLACEMENT_KEY]: 'dialog' });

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
const browser = await pw.chromium.launch();
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const LEVEL_WORDS = ['Simple', 'Basic', 'Developer', 'Administrator'];

/** What a settings page shows, read off the screen: its text, what can be pressed, and whether each named setting is there and in sight. */
const read = (page: any, owner: string, keys: string[]) => page.evaluate(async ({ owner, keys, LEVEL_WORDS }) => {
  const root = document.querySelector(`[data-axf-settings="${owner}"]`) as HTMLElement | null;
  if (!root) return { there: false };
  const text = root.innerText;
  const pressed = [...root.querySelectorAll('button, [role="switch"], [role="tab"], [role="radio"], option')].map((n) => ((n as HTMLElement).innerText || n.getAttribute('aria-label') || '').trim());
  const seen: Record<string, boolean> = {};
  for (const k of keys) {
    const node = [...root.querySelectorAll('[data-axf-target]')].find((n) => n.getAttribute('data-axf-target')!.endsWith(`/setting:${k}`)) as HTMLElement | undefined;
    if (!node) { seen[k] = false; continue; }
    node.scrollIntoView({ block: 'center' });
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    const r = node.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    seen[k] = r.width > 0 && r.height > 0 && !!hit && (node.contains(hit) || hit.contains(node) || !!hit.closest('[data-axf-settings]'));
  }
  return {
    there: true, text, seen,
    levelBar: root.querySelectorAll('[data-axf-toolbar$="-settings-level"], [aria-label="Settings level"]').length,
    more: root.querySelectorAll('[data-axf-settings-section="more"]').length + (/More settings/.test(text) ? 1 : 0),
    levelPicks: pressed.filter((p) => LEVEL_WORDS.includes(p)),
    // the row's own name, a section called Opens in, or one of its choices to press (not the words of another hint)
    opens: /Where it opens/i.test(text) || [...root.querySelectorAll('h3')].some((h) => /^opens in$/i.test((h as HTMLElement).innerText.trim())) || pressed.some((p) => /^(?:its own window|a tab|a dialog|inside an app)$/i.test(p)),
    sections: [...root.querySelectorAll('[data-axf-settings-section]')].map((n) => n.getAttribute('data-axf-settings-section')),
  };
}, { owner, keys, LEVEL_WORDS });

const say = (page: any, text: string) => page.evaluate(async (text: string) => (await fetch('api/shell/voice', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) })).json(), text);
const redraw = async (page: any) => { await page.evaluate(() => window.dispatchEvent(new Event('resize'))); await sleep(350); };

async function walk(tag: string, viewport: { width: number; height: number }, side: 'light' | 'dark', phone: boolean) {
  const ctx = await browser.newContext({ viewport, colorScheme: side, ...(phone ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}) });
  await ctx.addInitScript('globalThis.__name = (f) => f;');
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.message));
  const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${tag}.png`) }); };
  await page.goto(`${base}/`); await page.waitForSelector('#amberx-view .amberx-tile'); await sleep(500);

  // an app's settings: every setting its manifest lists, whatever level it named
  const opened = await say(page, 'notes settings');
  await redraw(page);
  await page.waitForSelector('[data-axf-settings="notes"]', { timeout: 6000 });
  const notes = await read(page, 'notes', ['notes.autosave', 'notes.rowHeight', 'notes.tint', 'notes.keep']);
  check(`[${tag}] "notes settings" opens the page, with a level and a hidden toolbar saved before`, opened.ok === true && notes.there, opened);
  check(`[${tag}] Notes: no level toolbar, no More settings, no level to pick`, notes.levelBar === 0 && notes.more === 0 && notes.levelPicks.length === 0, notes);
  check(`[${tag}] Notes: every setting is on the page and in sight, the Developer and Administrator ones too`, Object.values(notes.seen ?? {}).every(Boolean) && Object.keys(notes.seen ?? {}).length === 4, notes.seen);
  check(`[${tag}] Notes: no Where it opens`, notes.opens === false, notes.sections);
  await shot('notes-settings');

  // by voice: the old words pick nothing
  const before = JSON.stringify(await read(page, 'notes', []));
  const level = await say(page, 'settings level simple');
  const opens = await say(page, 'opens in a tab');
  await redraw(page);
  const after = await read(page, 'notes', ['notes.tint', 'notes.keep']);
  check(`[${tag}] "settings level simple" and "opens in a tab" are no commands and change nothing on the page`, level.command !== 'amberx.settings.level' && opens.command !== 'amberx.settings.opens' && after.seen['notes.tint'] && after.seen['notes.keep'] && JSON.stringify({ ...after, seen: undefined }) === JSON.stringify({ ...JSON.parse(before), seen: undefined }), { level, opens });

  // its window floats: a choice saved before (a dialog) is not read
  const win = await page.evaluate(() => { const w = document.querySelector('.fx-window'); return w ? { tabs: document.querySelectorAll('[data-axf-window-tabs], .amberx-wintabs').length, modal: w.getAttribute('aria-modal') } : null; });
  check(`[${tag}] the window is not drawn as a tab or a dialog from a choice saved before`, !win || (win.tabs === 0 && win.modal !== 'true'), win);
  await say(page, 'close notes settings');

  // another app, opened the way a press does
  await run('amberx.settings.open', { app: 'forecast' });
  await redraw(page);
  await page.waitForSelector('[data-axf-settings="forecast"]', { timeout: 6000 });
  const forecast = await read(page, 'forecast', ['forecast.units', 'forecast.refresh']);
  check(`[${tag}] Forecast: both settings show, no level toolbar, no Where it opens`, forecast.levelBar === 0 && forecast.more === 0 && forecast.levelPicks.length === 0 && !forecast.opens && Object.values(forecast.seen ?? {}).every(Boolean), forecast);
  await run('amberx.settings.close', { app: 'forecast' });

  // Desktop settings
  await say(page, 'desktop settings');
  await redraw(page);
  await page.waitForSelector('[data-axf-settings-dialog-of] [data-axf-settings]', { timeout: 6000 });
  const owner = await page.evaluate(() => document.querySelector('[data-axf-settings-dialog-of] [data-axf-settings]')!.getAttribute('data-axf-settings'));
  const desk = await read(page, owner, ['order', 'desktop.tips.users']);
  check(`[${tag}] Desktop settings: no level toolbar, no More settings, no level to pick, no Where it opens`, desk.there && desk.levelBar === 0 && desk.more === 0 && desk.levelPicks.length === 0 && !desk.opens, desk);
  check(`[${tag}] Desktop settings: the order of the icons (once Basic) and Tips for users (once Administrator, the owner's) show`, desk.seen.order && desk.seen['desktop.tips.users'], desk.seen);
  await shot('desktop-settings');
  await say(page, 'close the desktop settings');
  await redraw(page);

  check(`[${tag}] the page logged no error`, errors.length === 0, errors);
  await ctx.close();
}

try {
  await walk('computer-light', { width: 1440, height: 900 }, 'light', false);
  await walk('phone-dark', { width: 412, height: 915 }, 'dark', true);
  await walk('computer-dark', { width: 1440, height: 900 }, 'dark', false);
  await walk('phone-light', { width: 412, height: 915 }, 'light', true);
  // what was saved before is gone from axHub once the pages were opened (the app's rows go at its next save)
  check('the desktop\'s old level row is gone from axHub', !data.has(`${SHELL_STORE_OWNER}|${RETIRED_DESKTOP_SETTINGS_DOC}`), [...data.keys()]);
  const saved = await run('amberx.settings.notify', { app: 'notes', type: 'none' }).catch(() => null);
  void saved;
  await run('amberx.settings.set', { owner: 'notes', key: 'rowHeight', value: 'comfortable' });
  await run('amberx.settings.reset', { app: 'notes', confirm: true });
  check('after a reset of Notes its old level rows are gone too', !data.has(`${appSettingsOwner('notes')}|settings.json`), JSON.stringify(data.get(`${appSettingsOwner('notes')}|settings.json`)));
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ settings with no levels and no Where it opens: ${passed} checks in a real browser`);
process.exit(failed ? 1 : 0);
