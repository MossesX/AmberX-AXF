#!/usr/bin/env node
/**
 * Reachability walker, part 1 (build whole-console-drivable-by-voice, s15): open every screen, tab, settings sub-tab
 * and plugin screen of the built console, and on each collect every visible interactive element (buttons, switches,
 * fields, selects, menus, toolbars, grid rows, banner chips) with its role, name, scope and address.
 *
 *   node apps/console-web/scripts/reach-walk.mjs [--dist <dir>] [--out <file.json>] [--only <address prefix>] [--limit n]
 *                                                [--phone] [--quiet]
 *   PW_CHROMIUM=<chromium> · PLAYWRIGHT_DIR=<dir with node_modules/playwright> · REACH_PORT=7312
 *
 * Targets, deduplicated by address: the control inventory (scripts/control-inventory.mjs: every view, every tab of every
 * tab row, every settings tab and sub-tab), the live registry of the loaded console (`window.axfConsoleControl` list:
 * what plugins register at runtime) and the application menu (every `nav:<view>` item of the app-menu asset, the
 * console's menu and every plugin's menu). Each is opened through the console-control executor (the same path REST,
 * MCP, the CLI and voice use), then the elements on screen are read through the UI driver (`window.axfUiDriver`
 * `elements`: the ui-elements@1 snapshot), or, on a bundle built before the driver, a DOM collector of the same shape.
 *
 * The backend is mocked: /api/me as admin, /api/plugins with every plugin on, everything else offline, so nothing
 * leaves the machine and nothing is changed. Part 2 (s16+) drives what this collects.
 * Exit: 0 walked (failures to open are in the report), 2 no playwright / no dist.
 */
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildInventory } from './control-inventory.mjs';
import { navActions } from './plugin-screens.mjs';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(APP, '../..');
const args = process.argv.slice(2);
const flag = (k, d = undefined) => { const i = args.indexOf(`--${k}`); return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true) : d; };
const DIST = resolve(String(flag('dist', join(APP, 'dist'))));
const OUT = resolve(String(flag('out', join(APP, '.reach-walk', 'report.json'))));
const ONLY = typeof flag('only') === 'string' ? flag('only') : '';
const LIMIT = Number(flag('limit', 0)) || 0;
const QUIET = !!flag('quiet', false);
const PHONE = !!flag('phone', false);
const PORT = Number(process.env.REACH_PORT) || 7312;
const say = (s) => { if (!QUIET) console.log(s); };

let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { try { playwright = await import('playwright'); } catch { console.error('playwright not found (npm i -D playwright, or PLAYWRIGHT_DIR)'); process.exit(2); } }
if (!existsSync(join(DIST, 'index.html'))) { console.error(`no built console at ${DIST} (npm run build, or --dist <dir>)`); process.exit(2); }

/* ------------------------------------------------------------------ targets */

/** Every address the walker opens, with where it came from. */
export function staticTargets(app = APP) {
  const inv = buildInventory();
  const out = new Map();
  const add = (address, kind, label, from) => { if (address && !out.has(address)) out.set(address, { address, kind, label, from: [from] }); else if (address) out.get(address).from.push(from); };
  for (const v of inv.views) add(v.address, 'view', v.label, 'inventory');
  for (const g of inv.tabGroups ?? []) for (const t of g.tabs ?? []) if (t.address?.startsWith('view:')) add(t.address, 'tab', t.label, 'inventory');
  for (const t of inv.settingsTabs ?? []) add(t.address, t.address.includes('/subtab:') ? 'subtab' : 'tab', t.label, 'inventory');
  // the application menu: every nav:<view> item (asset, the console's own menu, every plugin's)
  const files = [join(app, 'src/menu.ts'), ...readdirSync(join(app, 'src/assets/app-menu')).map((n) => join(app, 'src/assets/app-menu', n))];
  for (const d of readdirSync(join(app, 'plugins'))) { const w = join(app, 'plugins', d, 'web'); if (existsSync(w)) for (const n of readdirSync(w)) if (/\.(ts|tsx)$/.test(n)) files.push(join(w, n)); }
  for (const f of files) { let t = ''; try { t = readFileSync(f, 'utf8'); } catch { continue; } for (const v of navActions(t)) add(`view:${v}`, 'view', v, 'app-menu'); }
  return out;
}

/* ------------------------------------------------------------------ the page side */

/** Runs in the page: the ui-elements@1 snapshot through the driver, else a DOM collector of the same shape. */
const COLLECT = async () => {
  const w = /** @type {any} */ (window);
  if (typeof w.axfUiDriver === 'function') {
    const r = await w.axfUiDriver({ verb: 'elements' });
    if (r?.ok && r.elements?.elements) return { via: 'ui-driver', elements: r.elements.elements };
  }
  const SEL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=checkbox],[role=switch],[role=radio],[role=textbox],[role=searchbox],[role=combobox],[role=slider],[role=spinbutton],[role=row],[role=treeitem],[role=gridcell],[data-axf-target]';
  const scopeOf = (el) => (el.closest('[role=menu],.fx-ctx') ? 'menu' : el.closest('[role=dialog],[role=alertdialog],dialog[open],.fx-dialog') ? 'dialog' : el.closest('[data-fx-ctx-target=banner],[data-fx-ctx-target=axf-banner],.fx-banner,[role=banner]') ? 'banner' : el.closest('[role=toolbar]') ? 'toolbar' : el.closest('nav,[role=navigation],[role=menubar]') ? 'nav' : 'page');
  const roleOf = (el) => el.getAttribute('role') || (el.tagName === 'A' ? 'link' : el.tagName === 'SELECT' ? 'combobox' : el.tagName === 'TEXTAREA' ? 'textbox' : el.tagName === 'INPUT' ? ({ checkbox: 'checkbox', radio: 'radio', range: 'slider', number: 'spinbutton', search: 'searchbox' })[el.type] ?? (['button', 'submit', 'reset'].includes(el.type) ? 'button' : 'textbox') : 'button');
  const out = [];
  for (const el of document.querySelectorAll(SEL)) {
    if (el.closest('[hidden],[aria-hidden=true],[inert]')) continue;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const text = (el.matches('input,select,textarea') ? '' : el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const e = { ref: `e${out.length + 1}`, role: roleOf(el), scope: scopeOf(el) };
    if (text) e.text = text;
    const aria = el.getAttribute('aria-label'); if (aria) e.ariaLabel = aria;
    const title = el.getAttribute('title'); if (title) e.title = title;
    const ph = el.getAttribute('placeholder'); if (ph) e.placeholder = ph;
    const t = el.getAttribute('data-axf-target'); if (t) e.target = t;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') e.disabled = true;
    out.push(e);
  }
  return { via: 'dom', elements: out };
};

/* ------------------------------------------------------------------ walk */

const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = createServer((req, res) => {
  const u = new URL(req.url ?? '/', 'http://x');
  let f = join(DIST, decodeURIComponent(u.pathname));
  if (!f.startsWith(DIST) || !existsSync(f) || statSync(f).isDirectory()) f = join(DIST, 'index.html');
  res.writeHead(200, { 'content-type': types[extname(f)] ?? 'application/octet-stream' }).end(readFileSync(f));
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const plugins = readdirSync(join(APP, 'plugins')).filter((d) => !d.startsWith('_') && existsSync(join(APP, 'plugins', d, 'plugin.json'))).map((folder) => {
  const m = JSON.parse(readFileSync(join(APP, 'plugins', folder, 'plugin.json'), 'utf8'));
  return { folder, id: m.id, name: m.name, version: m.version, enabled: true, server: 'loaded', error: null };
});
const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };

const browser = await playwright.chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
const report = { $axf: 'reach-walk@1', at: new Date().toISOString(), dist: DIST, viewport: PHONE ? 'phone' : 'desktop', targets: 0, opened: 0, failed: 0, elements: 0, byRole: {}, screens: [], errors: [] };
try {
  const page = await browser.newPage(PHONE ? { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true } : { viewport: { width: 1400, height: 900 } });
  page.on('pageerror', (e) => report.errors.push(String(e).slice(0, 300)));
  await page.route('**/api/**', (r) => {
    const u = new URL(r.request().url());
    const json = (body, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (u.pathname === '/api/me') return json(ME);
    if (u.pathname === '/api/plugins') return json({ items: plugins });
    if (r.request().method() === 'GET' && /\/(events|stream)\b/.test(u.pathname)) return r.abort();
    return json({ ok: false, error: 'offline (reach-walk)' }, 503);
  });
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: 60_000 });
  await sleep(4000); // plugins load in waves after the first paint

  const targets = staticTargets();
  const live = await page.evaluate(async () => (await window.axfConsoleControl({ verb: 'list' }))?.targets ?? []);
  for (const t of live) {
    const leaf = t.address.slice(t.address.lastIndexOf('/') + 1);
    const openable = t.kind === 'view' || ((t.kind === 'tab' || t.kind === 'subtab') && leaf.includes('='));
    if (!openable) continue;
    if (targets.has(t.address)) targets.get(t.address).from.push('live'); else targets.set(t.address, { address: t.address, kind: t.kind, label: t.label, from: ['live'] });
  }
  let list = [...targets.values()].filter((t) => !ONLY || t.address.startsWith(ONLY)).sort((a, b) => a.address.localeCompare(b.address));
  if (LIMIT) list = list.slice(0, LIMIT);
  report.targets = list.length;
  say(`reach-walk: ${list.length} targets (${DIST})`);

  for (const t of list) {
    const row = { address: t.address, kind: t.kind, label: t.label, from: [...new Set(t.from)] };
    try {
      const a = await Promise.race([
        page.evaluate((address) => window.axfConsoleControl({ verb: 'open', address }), t.address),
        sleep(20_000).then(() => ({ ok: false, code: 'timeout', message: 'no answer in 20 s' })),
      ]);
      row.ok = !!a.ok;
      if (!a.ok) { row.code = a.code; row.message = String(a.message ?? '').slice(0, 200); }
      row.screen = a.state?.screen ?? null;
      if (a.state?.dialog) row.dialog = a.state.dialog;
      await sleep(350);
      const got = await page.evaluate(COLLECT);
      row.via = got.via;
      row.elements = got.elements.map((e) => {
        const name = e.text ?? e.label ?? e.ariaLabel ?? e.title ?? e.placeholder ?? '';
        return { ref: e.ref, role: e.role, ...(name ? { name: String(name).slice(0, 120) } : {}), scope: e.scope ?? 'page', ...(e.scopeLabel ? { scopeLabel: e.scopeLabel } : {}), ...(e.target ? { target: e.target } : {}), ...(e.disabled ? { disabled: true } : {}), ...(e.guard ? { guard: e.guard } : {}), ...(e.destructive ? { destructive: true } : {}), ...(e.offscreen ? { offscreen: true } : {}) };
      });
      row.count = row.elements.length;
      for (const e of row.elements) report.byRole[e.role] = (report.byRole[e.role] ?? 0) + 1;
      report.elements += row.count;
      if (row.ok) report.opened++; else report.failed++;
      say(`${row.ok ? '✓' : '✗'} ${t.address}  ${row.count} elements${row.ok ? '' : `  (${row.code}: ${row.message})`}`);
    } catch (e) {
      row.ok = false; row.code = 'unexpected'; row.message = String(e?.message ?? e).slice(0, 200);
      report.failed++;
      say(`✗ ${t.address}  ${row.message}`);
    }
    report.screens.push(row);
    // close whatever the open left in front (settings open in a floating dialog), so the next one starts clean
    await page.keyboard.press('Escape').catch(() => undefined);
    await page.keyboard.press('Escape').catch(() => undefined);
  }
} finally {
  await browser.close();
  server.close();
}

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(report, null, 1));
console.log(`reach-walk: ${report.opened}/${report.targets} opened, ${report.failed} failed, ${report.elements} elements (${Object.entries(report.byRole).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${v} ${k}`).join(', ')}) → ${OUT}`);
