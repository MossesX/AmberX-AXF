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
 * leaves the machine and nothing is changed.
 *
 * Part 2 (s16): on each screen every element is looked up through the driver by its own text / label (`find`, the call
 * voice and MCP make) and must resolve to itself alone; the menus (popup and context), banner expanders and dialogs
 * (buttons ending in "…") on each screen are opened and their contents checked the same way, each once per walk. Findings
 * (unreachable, unlabeled, outranked, ambiguous) carry the screen address, the surface, a CSS selector, the address
 * when the element has one, and for an ambiguous name what narrows it (in, role or nth). JSON in `--out`, a readable
 * summary beside it (`.md`).
 *   --no-reach (part 1 only) · --deep <n> menus/dialogs per screen (8) · --no-deep · --max-finds <n> names looked up a screen (400)
 *   · --strict (exit 1 on unreachable / unlabeled)
 * Exit: 0 walked (failures to open and findings are in the report), 1 --strict with findings, 2 no playwright / no dist.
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
const REACH = !flag('no-reach', false);
const DEEP = flag('no-deep', false) ? 0 : Number(flag('deep', 8)) || 0;
const STRICT = !!flag('strict', false);
const MAX_FINDS = Number(flag('max-finds', 400)) || 400;
const MD = OUT.replace(/\.json$/, '') + '.md';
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

/**
 * Runs in the page (part 2): every element on screen is looked up through the driver by its own name (`find`, the same
 * call voice and MCP make) and classified: `unique` (its name lands on it alone), `ambiguous` (it ties with others; a
 * `hint` says what narrows it: in, role or nth), `outranked` (its name lands on something else), `unreachable` (the
 * driver does not find it by its name), `unlabeled` (it has no name to say), `blocked` (behind a modal dialog the walk
 * opened; not a finding). Each element carries a CSS selector, matched to the DOM in document order. `before`: keys
 * already checked, so a menu or dialog only reports what it added.
 */
const CHECK = async ({ before = null, maxFinds = 400 } = {}) => {
  const w = /** @type {any} */ (window);
  if (typeof w.axfUiDriver !== 'function') return { via: 'none', checks: [] };
  const got = await w.axfUiDriver({ verb: 'elements' });
  const snap = got?.elements;
  if (!snap?.elements) return { via: 'none', checks: [] };
  const els = snap.elements;
  const nameOf = (e) => e.text ?? e.label ?? e.ariaLabel ?? e.title ?? e.placeholder ?? '';
  const keyOf = (e) => [e.scope ?? 'page', e.scopeLabel ?? '', e.role, nameOf(e)].join('|');

  // selectors: the snapshot is in document order, so walk the DOM candidates alongside it
  const INTERACTIVE = new Set(['button', 'link', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'checkbox', 'switch', 'radio', 'textbox', 'searchbox', 'combobox', 'spinbutton', 'slider', 'row', 'treeitem', 'gridcell', 'listbox', 'radiogroup', 'tablist', 'menu']);
  const CAND = 'a[href],button,input:not([type="hidden"]),select,textarea,summary,[role],[tabindex]:not([tabindex="-1"]),[contenteditable=""],[contenteditable="true"],[data-axf-target]';
  const collapse = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
  const dom = [...document.querySelectorAll(CAND)].filter((d) => (!d.getAttribute('role') || INTERACTIVE.has(d.getAttribute('role'))) && d.getClientRects().length > 0);
  const isField = (d) => d.matches('input,select,textarea');
  const domNames = (d) => [isField(d) ? '' : collapse(d.textContent), collapse(d.getAttribute('aria-label')), collapse(d.getAttribute('title')), collapse(d.getAttribute('placeholder'))].filter(Boolean);
  const same = (a, b) => { const x = a.endsWith('…') ? a.slice(0, -1) : a; return b === a || b.startsWith(x); };
  const unique = (s) => { try { return document.querySelectorAll(s).length === 1; } catch { return false; } };
  const cssPath = (d) => {
    const parts = [];
    for (let n = d; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
      if (n.id && /^[A-Za-z][\w-]*$/.test(n.id)) { parts.unshift(`#${n.id}`); if (unique(parts.join(' > '))) break; continue; }
      let s = n.tagName.toLowerCase();
      const tgt = n.getAttribute('data-axf-target');
      if (tgt) s += `[data-axf-target="${tgt.replace(/"/g, '\\"')}"]`;
      else {
        const cls = [...n.classList].filter((c) => /^(fx|axf|axp)-[\w-]+$/.test(c)).slice(0, 2);
        if (cls.length) s += `.${cls.join('.')}`;
        const sib = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [];
        if (sib.length > 1) s += `:nth-of-type(${sib.indexOf(n) + 1})`;
      }
      parts.unshift(s);
      if (unique(parts.join(' > '))) break;
    }
    return parts.join(' > ');
  };
  const domOf = new Map();
  let cur = 0;
  for (const e of els) {
    const n = nameOf(e);
    for (let i = cur; i < Math.min(dom.length, cur + 60); i++) { // a short look-ahead: an element with no DOM twin must not rescan the page
      const d = dom[i];
      const ns = domNames(d);
      const ok = n ? ns.some((x) => same(n, x)) || (!e.text && isField(d)) : !ns.length;
      if (ok) { domOf.set(e.ref, d); cur = i + 1; break; }
    }
  }

  const byRef = new Map(els.map((e) => [e.ref, e]));
  const L = (ref) => byRef.get(ref)?.layer ?? 0;
  const seen = before ? new Set(before) : null;
  const cache = new Map();
  const deadline = Date.now() + 90_000;
  const checks = [];
  /** One name of one element through the driver's find: unique, outranked, ambiguous (+ what narrows it), unreachable. */
  const judge = async (e, name) => {
    let r = cache.get(name);
    if (!r && (cache.size >= maxFinds || Date.now() > deadline)) return { status: 'skipped' };
    if (!r) { r = await w.axfUiDriver({ verb: 'find', query: { name }, options: { limit: 50 } }); cache.set(name, r); }
    if (!r?.ok) return { status: 'unreachable', detail: `find failed: ${r?.code ?? ''} ${r?.message ?? ''}`.trim() };
    const m = r.matches ?? [];
    if (!m.some((x) => x.ref === e.ref)) {
      if ((r.count ?? 0) > m.length) return { status: 'ambiguous', count: r.count, detail: `"${name}" matches ${r.count} elements` };
      return { status: 'unreachable', detail: m.length ? `"${name}" finds ${m.length} other element(s), not this one` : `the driver finds nothing named "${name}"` };
    }
    let tied = m.filter((x) => x.score === m[0].score);
    const front = Math.max(...tied.map((x) => L(x.ref)));
    tied = tied.filter((x) => L(x.ref) === front);
    const on = tied.filter((x) => !byRef.get(x.ref)?.offscreen);
    if (on.length) tied = on;
    const matchedBy = m.find((x) => x.ref === e.ref).matchedBy;
    if (!tied.some((x) => x.ref === e.ref)) { const t = tied[0]; return { status: 'outranked', matchedBy, detail: `"${name}" goes to ${t.role} "${t.name}" (${t.scopeLabel ?? t.scope}) first` }; }
    if (tied.length === 1) return { status: 'unique', matchedBy };
    const where = e.scopeLabel ?? e.scope ?? 'page';
    const inScope = tied.filter((x) => (x.scopeLabel ?? x.scope) === where);
    const byRole = tied.filter((x) => x.role === e.role);
    const both = inScope.filter((x) => x.role === e.role);
    const hint = inScope.length === 1 ? { in: where } : byRole.length === 1 ? { role: e.role } : both.length === 1 ? { in: where, role: e.role } : { nth: tied.findIndex((x) => x.ref === e.ref) + 1 };
    return { status: 'ambiguous', count: tied.length, matchedBy, hint, detail: `"${name}" names ${tied.length} elements: ${tied.slice(0, 4).map((x) => `${x.role} in ${x.scopeLabel ?? x.scope}`).join(', ')}${tied.length > 4 ? ', …' : ''}` };
  };
  for (const e of els) {
    const key = keyOf(e);
    if (seen?.has(key)) continue;
    const name = nameOf(e).trim();
    const opens = e.menus?.includes('popup') ? 'popup' : e.expanded === false ? 'expand' : e.role === 'button' && /(…|\.\.\.)$/.test(name) ? 'click' : null;
    const c = { key, ref: e.ref, role: e.role, scope: e.scope ?? 'page', ...(e.scopeLabel ? { scopeLabel: e.scopeLabel } : {}), ...(name ? { name: name.slice(0, 120) } : {}), ...(e.target ? { target: e.target } : {}), ...(e.guard ? { guard: e.guard } : {}), ...(e.disabled ? { disabled: true } : {}), ...(e.destructive ? { destructive: true } : {}), ...(opens ? { opens } : {}), ...(e.menus?.includes('context') ? { context: true } : {}) };
    checks.push(c);
    if (typeof snap.modalLayer === 'number' && (e.layer ?? 0) < snap.modalLayer) { c.status = 'blocked'; continue; }
    if (!name) { c.status = 'unlabeled'; c.detail = e.target ? `no name; reachable only by its address ${e.target}` : 'no text, label, aria-label, title or placeholder'; continue; }
    // every name it can be called by (text, label, aria-label, title): reachable when any one of them finds it alone
    const alts = [...new Set([name, e.ariaLabel, e.label, e.title].map((x) => (x ?? '').trim()).filter(Boolean))];
    let first = null;
    for (const nm of alts) {
      const j = await judge(e, nm);
      if (j.status === 'skipped' && first) break;
      if (!first) first = j;
      if (j.status === 'unique') { Object.assign(c, j, nm !== name ? { via: nm.slice(0, 120) } : {}); first = null; break; }
    }
    if (first) Object.assign(c, first);
  }
  // a selector for each finding (only those: a uniqueness probe per element is too slow on a page of thousands)
  let n = 0;
  for (const c of checks) {
    if (c.status === 'unique' || c.status === 'blocked' || c.status === 'skipped') continue;
    const d = domOf.get(c.ref);
    if (d && n++ < 300) c.selector = cssPath(d);
  }
  return { via: 'ui-driver', checks, keys: els.map(keyOf), screen: snap.view ?? '' };
};

/** Runs in the page: open the menu, expander or dialog of the element with this key (refs from a fresh snapshot). */
const ACT = async ({ key, how }) => {
  const w = /** @type {any} */ (window);
  const nameOf = (e) => e.text ?? e.label ?? e.ariaLabel ?? e.title ?? e.placeholder ?? '';
  const keyOf = (e) => [e.scope ?? 'page', e.scopeLabel ?? '', e.role, nameOf(e)].join('|');
  const snap = (await w.axfUiDriver({ verb: 'elements' }))?.elements;
  const e = snap?.elements?.find((x) => keyOf(x) === key);
  if (!e) return { ok: false, code: 'not_found', message: 'no longer on screen' };
  if (how === 'collapse') return e.expanded === true ? w.axfUiDriver({ verb: 'click', query: { ref: e.ref } }) : { ok: true };
  if (how === 'popup' || how === 'context') return w.axfUiDriver({ verb: 'open-menu', query: { ref: e.ref }, options: { menu: how } });
  return w.axfUiDriver({ verb: 'click', query: { ref: e.ref } });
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
const report = { $axf: 'reach-walk@1', at: new Date().toISOString(), dist: DIST, viewport: PHONE ? 'phone' : 'desktop', targets: 0, opened: 0, failed: 0, elements: 0, byRole: {}, reach: { checked: 0, unique: 0, ambiguous: 0, outranked: 0, unreachable: 0, unlabeled: 0, blocked: 0, skipped: 0, surfaces: 0 }, issues: [], screens: [], errors: [] };
const issues = new Map();
const opened = new Set(); // opener keys already walked (a banner menu is walked once, not on every screen)
/** Fold one screen's (or surface's) checks into the counts and the deduplicated issue list. */
const tally = (checks, address, surface) => {
  const counts = { checked: 0, unique: 0, ambiguous: 0, outranked: 0, unreachable: 0, unlabeled: 0, blocked: 0, skipped: 0 };
  for (const c of checks) {
    counts.checked++; counts[c.status] = (counts[c.status] ?? 0) + 1;
    report.reach.checked++; report.reach[c.status] = (report.reach[c.status] ?? 0) + 1;
    if (c.status === 'unique' || c.status === 'blocked' || c.status === 'skipped') continue;
    const id = `${c.status}|${c.key}|${c.selector ?? ''}`;
    let it = issues.get(id);
    if (!it) { it = { kind: c.status, address, ...(surface ? { surface } : {}), role: c.role, ...(c.name ? { name: c.name } : {}), scope: c.scope, ...(c.scopeLabel ? { scopeLabel: c.scopeLabel } : {}), ...(c.selector ? { selector: c.selector } : {}), ...(c.target ? { target: c.target } : {}), ...(c.hint ? { hint: c.hint } : {}), ...(c.count ? { count: c.count } : {}), ...(c.guard ? { guard: c.guard } : {}), detail: c.detail ?? '', screens: [] }; issues.set(id, it); }
    if (!it.screens.includes(address)) it.screens.push(address);
  }
  return counts;
};
/** CHECK with a deadline: a screen that does not answer in 120 s is reported, not waited on. */
const check = (page, arg) => Promise.race([page.evaluate(CHECK, arg), sleep(120_000).then(() => ({ via: 'timeout', timeout: true, checks: [], keys: [] }))]);
/** Open the menus, expanders and dialogs on this screen and check what each adds; then put the screen back. */
const walkSurfaces = async (page, address, checks, keys) => {
  const out = [];
  const queue = [];
  // the context menu first, once per kind of surface (it is the same menu everywhere in that surface)
  for (const scope of ['banner', 'toolbar', 'nav', 'page']) {
    const c = checks.find((x) => x.context && x.scope === scope && !x.guard && x.status !== 'blocked');
    if (c && !opened.has(`context:${scope}`)) queue.push({ key: c.key, how: 'context', label: `${scope} context menu`, once: `context:${scope}` });
  }
  for (const c of checks) {
    if (!c.opens || c.disabled || c.guard || c.destructive || c.status === 'blocked' || opened.has(c.key)) continue;
    queue.push({ key: c.key, how: c.opens, label: c.name ?? c.role });
  }
  for (const q of queue.slice(0, DEEP)) {
    const s = { opener: q.label, how: q.how, ok: false };
    try {
      const a = await Promise.race([page.evaluate(ACT, { key: q.key, how: q.how }), sleep(10_000).then(() => ({ ok: false, code: 'timeout', message: 'no answer in 10 s' }))]);
      s.ok = !!a?.ok;
      if (!a?.ok) {
        s.code = a?.code; s.message = String(a?.message ?? '').slice(0, 200); out.push(s);
        if (a?.code === 'timeout') break; // a screen too busy to answer: leave its openers for a later screen
        opened.add(q.once ?? q.key);
        continue;
      }
      opened.add(q.once ?? q.key);
      if (a.changes?.dialogOpened) s.dialog = a.changes.dialogOpened;
      if (a.changes?.screenChanged) s.navigated = a.changes.screen ?? true;
      await sleep(400);
      const got = await check(page, { before: keys, maxFinds: MAX_FINDS });
      s.added = got.checks.length;
      s.counts = tally(got.checks, address, `${q.how}: ${q.label}`);
      report.reach.surfaces++;
    } catch (e) { s.code = 'unexpected'; s.message = String(e?.message ?? e).slice(0, 200); }
    out.push(s);
    // put the screen back: close what opened, fold an expander, re-open the screen when the press moved away
    await page.keyboard.press('Escape').catch(() => undefined);
    await page.keyboard.press('Escape').catch(() => undefined);
    if (q.how === 'expand') await page.evaluate(ACT, { key: q.key, how: 'collapse' }).catch(() => undefined);
    if (s.navigated || q.how === 'click') await page.evaluate((address) => window.axfConsoleControl({ verb: 'open', address }), address).catch(() => undefined);
    await sleep(150);
  }
  return out;
};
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
      if (REACH && row.ok) {
        const got = await check(page, { maxFinds: MAX_FINDS });
        if (got.timeout) row.reachTimeout = true;
        row.reach = tally(got.checks, t.address);
        if (DEEP) { const surfaces = await walkSurfaces(page, t.address, got.checks, got.keys); if (surfaces.length) row.surfaces = surfaces; }
      }
      const r = row.reach;
      say(`${row.ok ? '✓' : '✗'} ${t.address}  ${row.count} elements${r ? `  ${r.unique} unique, ${r.ambiguous + r.outranked} ambiguous, ${r.unreachable} unreachable, ${r.unlabeled} unlabeled${r.skipped ? `, ${r.skipped} skipped` : ''}${row.surfaces ? `, ${row.surfaces.length} menus/dialogs` : ''}` : ''}${row.ok ? '' : `  (${row.code}: ${row.message})`}`);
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

const KIND_ORDER = ['unreachable', 'unlabeled', 'outranked', 'ambiguous'];
report.issues = [...issues.values()].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || b.screens.length - a.screens.length || a.address.localeCompare(b.address));
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(report, null, 1));
writeFileSync(MD, summary(report));
console.log(`reach-walk: ${report.opened}/${report.targets} opened, ${report.failed} failed, ${report.elements} elements (${Object.entries(report.byRole).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${v} ${k}`).join(', ')}) → ${OUT}`);
if (REACH) {
  const by = (k) => report.issues.filter((i) => i.kind === k).length;
  console.log(`reach: ${report.reach.checked} checked, ${report.reach.unique} unique · findings ${by('unreachable')} unreachable, ${by('unlabeled')} unlabeled, ${by('ambiguous') + by('outranked')} ambiguous · ${report.reach.surfaces} menus/dialogs/banners walked → ${MD}`);
  if (STRICT && report.issues.some((i) => i.kind === 'unreachable' || i.kind === 'unlabeled')) process.exit(1);
}

/** The readable summary: counts, then each finding with where it is, its selector and what narrows it. */
function summary(r) {
  const lines = [`# Reach walk (${r.viewport})`, '', `${r.at} · ${r.opened}/${r.targets} screens opened, ${r.failed} failed · ${r.elements} elements`, ''];
  if (!REACH) return `${lines.join('\n')}Name checks were off (--no-reach).\n`;
  const x = r.reach;
  lines.push(`Checked ${x.checked} elements by their own name through the UI driver: ${x.unique} unique, ${x.ambiguous} ambiguous, ${x.outranked} outranked, ${x.unreachable} unreachable, ${x.unlabeled} unlabeled (${x.blocked} behind a dialog, not counted; ${x.skipped} not looked up past ${MAX_FINDS} names a screen, --max-finds).${r.screens.some((s) => s.reachTimeout) ? ` Checks timed out on ${r.screens.filter((s) => s.reachTimeout).map((s) => s.address).join(', ')}.` : ''} ${x.surfaces} menus, dialogs and banner expanders walked.`, '');
  const failedScreens = r.screens.filter((s) => !s.ok);
  if (failedScreens.length) { lines.push(`## Screens that did not open (${failedScreens.length})`, ''); for (const s of failedScreens) lines.push(`- \`${s.address}\`: ${s.code} ${s.message ?? ''}`); lines.push(''); }
  const heads = { unreachable: 'Unreachable: the driver does not find them by their own name', unlabeled: 'Unlabeled: nothing to say to reach them', outranked: 'Outranked: their name lands on something else', ambiguous: 'Ambiguous: their name lands on several things' };
  const where = (i) => `${i.scope}${i.scopeLabel ? ` › ${i.scopeLabel}` : ''}`;
  for (const k of KIND_ORDER) {
    const list = r.issues.filter((i) => i.kind === k);
    if (!list.length) continue;
    lines.push(`## ${heads[k]} (${list.length})`, '');
    for (const i of list.slice(0, 150)) {
      const hint = i.hint ? ` · say it with ${Object.entries(i.hint).map(([a, b]) => `${a}: ${b}`).join(', ')}` : '';
      const n = i.screens.length > 1 ? ` (+${i.screens.length - 1} more screens)` : '';
      lines.push(`- \`${i.address}\`${i.surface ? ` [${i.surface}]` : ''}${n} · ${i.role}${i.name ? ` "${i.name}"` : ''} in ${where(i)}${i.selector ? ` · \`${i.selector}\`` : ''}${i.target ? ` · ${i.target}` : ''} · ${i.detail}${hint}`);
    }
    if (list.length > 150) lines.push(`- … ${list.length - 150} more in the JSON report`);
    lines.push('');
  }
  if (!r.issues.length) lines.push('No findings: every element is reached by its own name.', '');
  return lines.join('\n');
}
