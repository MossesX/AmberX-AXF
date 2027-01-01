#!/usr/bin/env node
/**
 * The AmberX desktop's page when something goes wrong (amberx-page-errors@1), and the crash it used to end in.
 *
 *   node apps/devconsole/page-errors.test.mjs
 *
 * CI runs it through the host's test (`apps/devconsole/server/host.test.ts` calls `pageErrorChecks`).
 *
 * The crash (Brett, Dec 23 2026, devconsole.amberxai.com in a tab of the Android console app): the page asked the
 * shell with a `fetch` nobody caught. When the request failed (a phone's network coming back, the container being
 * deployed) the page's script stopped with an unhandled "Failed to fetch": on a first load the desktop stayed empty
 * for good, and a tab of the app has no reload button. The page is run here, for real (`main.mjs` on a small
 * stand-in for the browser), through exactly that.
 *
 * Fails when:
 *   - the page stops or shows nothing when the shell does not answer on a first load, or does not ask again by itself
 *   - a desktop that is on screen is wiped because the shell was away for a moment (a deploy's 502)
 *   - a command the shell never got throws instead of saying so, or leaves the page unable to take the next press
 *   - an answer the page cannot draw leaves an empty page, or is not logged
 *   - an uncaught exception or an unhandled promise on the page is not sent to the shell as `amberx.page.error`, is
 *     sent more than once, or an error that could not be sent is lost instead of sent when the shell is back
 *   - a page that throws in a loop can flood the log, or the log grows past its ring of rows
 *   - what is logged holds anything but the cut-down fields (a query string, an unknown field, a long text)
 *   - the log is kept anywhere but the shell's rows on axHub: browser storage, a cookie or a file
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  PAGE_ERRORS_COMMAND, PAGE_ERRORS_FRAME, PAGE_ERRORS_KEPT, PAGE_ERRORS_PER_LOAD, PAGE_ERRORS_TABLE, PAGE_ERROR_COMMAND, PAGE_ERROR_FRAME,
  cleanPageError, createPageErrorLog, pageErrorCommands, pageErrorOf, retryDelay,
} from './page-errors.mjs';
import { joinParts } from './page-parts.mjs';

const file = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8');
/** A file of the page as it is served: the script is its start file with every part in place (amberx-page-parts@1). */
const text = (name) => (name === 'main.mjs' ? joinParts(file(name), file) : file(name));
/**
 * The page's script as a module to load: the whole script, as the host serves it, with the files it imports named
 * in full (the script is loaded from its text here, not from a folder).
 */
const pageModule = (load) => {
  const whole = text('main.mjs');
  const errors = new URL('./page-errors.mjs', import.meta.url).href;
  if (!whole.includes("from './page-errors.mjs';")) throw new Error('the page\'s script no longer imports ./page-errors.mjs as this test expects');
  // every file the script imports is beside it (`./<name>.mjs`: the page's error log, the desktop widgets' rules)
  // the window and dialog library is a file the host bundles when it starts (/windows.mjs), not one beside the script:
  // here it is a stand-in with the names the script imports. No window and no dialog is opened in this test
  // every name the script imports from one of them gets a stand-in; a few are given what the page needs at load
  const standIn = (file, own) => {
    const names = [...whole.matchAll(new RegExp(`import \\{([^}]*)\\} from '\\./${file}';`, 'g'))].flatMap((m) => m[1].split(',').map((n) => n.trim().split(/\s+as\s+/)[0]).filter(Boolean));
    const body = [...new Set(names)].map((n) => `export const ${n} = ${own[n] ?? (/^[A-Z][A-Z0-9_]+$/.test(n) ? '[]' : '() => null')};`).join('\n');
    return `data:text/javascript,${encodeURIComponent(`${body}\n`)}`;
  };
  // (`createRedrawn` is what the page's own menus and dialogs come and go through: here one that moves nothing)
  const windows = standIn('windows.mjs', { createWindows: '() => { throw new Error("the stand-in page has no window library"); }', createRedrawn: '() => ({ menu() {}, dialog() {}, done() {} })' });
  // the polish library is bundled by the host the same way (/polish.mjs): a stand-in that changes nothing on the page
  // (the pieces of lists, grids, cards and pictures do nothing here either: a list watcher that sees no list, shapes that are plain elements)
  const polish = standIn('polish.mjs', {
    polishClass: '(c) => c', sweepControls: '() => {}',
    polishStartLists: '() => () => {}', polishDelay: '() => 150',
    polishLists: '() => ({ before() {}, after() { return { entered: [], added: [], removed: [], signalled: null, moves: [] }; }, change(root, draw) { draw(); }, touched() {}, scrolled() {}, forget() {}, lastTouched: "" })',
    polishListEmpty: '() => document.createElement("div")', polishLineBone: '() => document.createElement("span")',
    polishLoadingGroup: '(doc, shapes) => { const n = doc.createElement("div"); n.append(...shapes); return n; }',
    polishWear: '(x) => x', polishMarkList: '(x) => x', polishMarkRow: '(x) => x', polishLoadingIn: '(x) => x', polishSayIn: '(x) => x',
  });
  const named = whole.replace("from './page-errors.mjs';", `from ${JSON.stringify(errors)};`)
    .replace("from './windows.mjs';", `from ${JSON.stringify(windows)};`)
    .replace("from './polish.mjs';", `from ${JSON.stringify(polish)};`)
    .replace(/from '(\.\/[\w-]+\.mjs)';/g, (_, rel) => `from ${JSON.stringify(new URL(rel, import.meta.url).href)};`);
  return `data:text/javascript;base64,${Buffer.from(`${named}\n// load ${load}\n`).toString('base64')}`;
};
const tick = () => new Promise((r) => setImmediate(r));
const settle = async () => { for (let i = 0; i < 12; i++) await tick(); };

/* ------------------------------------------------------------------ a small stand-in for the browser */

class FakeNode {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = new Map(); this.listeners = new Map(); this.className = ''; this.disabled = false; this.parent = null; this.style = { setProperty() {} }; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }
  append(...nodes) { for (const n of nodes) { if (n instanceof FakeNode) n.parent = this; this.children.push(n); } }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  fire(type, event = {}) { for (const fn of this.listeners.get(type) ?? []) fn({ stopPropagation() {}, preventDefault() {}, target: this, ...event }); }
  get parentElement() { return this.parent; }
  get childElementCount() { return this.children.filter((c) => c instanceof FakeNode).length; }
  get classList() { return { toggle: () => {}, add: () => {}, remove: () => {} }; }
  all(match, out = []) { for (const c of this.children) if (c instanceof FakeNode) { if (match(c)) out.push(c); c.all(match, out); } return out; }
  querySelector(sel) { return this.all((n) => n.className.split(' ').includes(sel.replace(/^\./, '')))[0] ?? null; }
  querySelectorAll(sel) { return this.all((n) => n.className.split(' ').includes(sel.replace(/^\./, ''))); }
  scrollIntoView() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 412, height: 800 }; }
  get said() { return this.children.map((c) => (c instanceof FakeNode ? c.said : String(c))).join(' '); }
}

/** A desktop with one app, the way `GET /api/shell` answers it. */
const DESKTOP = Object.freeze({
  ok: true,
  desktop: { tiles: [{ id: 'devconsole', label: 'Dev Console', icon: 'layers', address: 'view:amberx-desktop/button:devconsole' }], hidden: [] },
  workspace: { windows: [], dock: [], focused: null },
  commands: [{ id: 'amberx.open', label: 'Open an app', address: 'view:amberx-desktop/function:open' }, { id: 'amberx.desktop', label: 'Show the desktop', address: 'view:amberx-desktop' }],
});
const json = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
const notJson = (status) => ({ ok: false, status, json: async () => { throw new SyntaxError('Unexpected token B in JSON'); } });

/**
 * Load the page's real script on the stand-in. `shell(path, body)` answers each request (or throws, the way `fetch`
 * does with no network). → the page's parts, the timers it set (run by hand), what it sent, and what it left uncaught.
 */
let loads = 0;
async function loadPage(shell) {
  const ids = Object.fromEntries(['amberx-view', 'amberx-dock', 'amberx-windows', 'amberx-toasts', 'amberx-main', 'amberx-look'].map((id) => [id, new FakeNode('div')]));
  // the page's frame holds its main part (index.html): what is laid over the desktop, the widgets, is put beside it
  new FakeNode('div').append(ids['amberx-main']);
  const timers = [];
  const sent = [];
  const uncaught = [];
  const win = new FakeNode('window');
  const doc = new FakeNode('document');
  Object.assign(doc, { documentElement: new FakeNode('html'), visibilityState: 'visible', getElementById: (id) => ids[id] ?? null, createElement: (tag) => new FakeNode(tag), createElementNS: (_ns, tag) => new FakeNode(tag) });
  Object.assign(win, { innerWidth: 412, innerHeight: 915, matchMedia: () => ({ matches: false, addEventListener() {} }) });
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, fetch: globalThis.fetch };
  const fakes = {
    document: doc, window: win, location: { pathname: '/', search: '?token=never-logged' },
    // a browser always has one (the tab names watch the windows and the dock with it); here it watches nothing
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    setTimeout: (fn, ms) => { timers.push({ fn, ms, id: timers.length + 1 }); return timers.length; },
    clearTimeout: (id) => { const t = timers.find((x) => x.id === id); if (t) t.fn = null; },
    fetch: async (path, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : null;
      sent.push({ path, body });
      return shell(path, body, sent.filter((s) => s.path === path).length);
    },
  };
  for (const [k, v] of Object.entries(fakes)) globalThis[k] = v;
  if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'test' }, configurable: true });
  const onUncaught = (e) => uncaught.push(e);
  process.on('unhandledRejection', onUncaught);
  const page = {
    view: ids['amberx-view'], dock: ids['amberx-dock'], toasts: ids['amberx-toasts'], window: win, document: doc, sent, uncaught, timers,
    // (the desktop's app tiles; a state's own press, Try now, is not one)
    tiles: () => ids['amberx-view'].all((n) => n.tag === 'button' && n.className.split(' ').includes('amberx-tile')),
    presses: () => ids['amberx-view'].all((n) => n.tag === 'button' && !n.className.split(' ').includes('amberx-tile')),
    logged: () => sent.filter((s) => s.body?.command === PAGE_ERROR_COMMAND).map((s) => s.body.args),
    /** Run the timers that wait `ms` (the retry), as if the time had passed. */
    async pass(ms) { for (const t of timers.filter((x) => x.fn && x.ms === ms)) { const fn = t.fn; t.fn = null; fn(); } await settle(); },
    close() { process.off('unhandledRejection', onUncaught); for (const k of Object.keys(fakes)) delete globalThis[k]; Object.assign(globalThis, real); },
  };
  await import(pageModule(++loads));
  await settle();
  return page;
}

/* ------------------------------------------------------------------ the checks */

export async function pageErrorChecks() {
  const failures = [];
  let passed = 0;
  const check = (name, ok, detail = '') => { if (ok) passed++; else failures.push(`${name}${detail ? `\n     ${detail}` : ''}`); };

  /* ---- the crash: the shell does not answer on a first load ---- */
  let page = await loadPage((path, body, n) => {
    if (path === 'api/shell' && n === 1) throw new TypeError('Failed to fetch');
    return path === 'api/shell' ? json(DESKTOP) : json({ ok: true, logged: true });
  });
  try {
    check('first load, no network: the page does not stop on an error nobody caught', page.uncaught.length === 0, String(page.uncaught[0]));
    check('first load, no network: the page says the shell did not answer instead of showing nothing', /did not answer/.test(page.view.said) && page.tiles().length === 0, page.view.said);
    check('first load, no network: it asks again by itself', page.timers.some((t) => t.fn && t.ms === retryDelay(1)));
    check('first load, no network: it says what to do next, and has the press that asks now', /asked again by itself/.test(page.view.said) && page.presses().length === 1 && /Try now/.test(page.presses()[0].said), page.view.said);
    await page.pass(retryDelay(1));
    check('the shell is back: the desktop is drawn with no reload', page.tiles().length === 1 && /Dev Console/.test(page.view.said) && page.dock.childElementCount > 0, page.view.said);
    check('the shell is back: what happened is logged on axHub, once', page.logged().length === 1 && page.logged()[0].kind === 'shell' && /did not answer/.test(page.logged()[0].message), JSON.stringify(page.logged()));
    check('what is logged says where it ran and holds no query string', page.logged()[0]?.page === '/' && page.logged()[0]?.width === 412 && !JSON.stringify(page.logged()).includes('never-logged'));

    /* ---- the page's own errors ---- */
    page.window.fire('error', { message: 'Uncaught TypeError: x is not a function', filename: 'https://devconsole.amberxai.com/main.mjs?v=1', lineno: 12, colno: 3, error: new TypeError('x is not a function') });
    page.window.fire('unhandledrejection', { reason: new Error('nobody caught this') });
    page.window.fire('unhandledrejection', { reason: new Error('nobody caught this') });
    await settle();
    const own = page.logged().slice(1);
    check('an uncaught exception is sent to the shell as a command', own.some((e) => e.kind === 'error' && e.message === 'TypeError: x is not a function' && e.source === 'https://devconsole.amberxai.com/main.mjs' && e.line === 12 && e.stack.includes('TypeError')), JSON.stringify(own));
    check('an unhandled promise is sent too, and the same one only once', own.filter((e) => e.kind === 'rejection' && e.message === 'nobody caught this').length === 1, JSON.stringify(own));
  } finally { page.close(); }

  /* ---- a deploy: the proxy answers 502 while the desktop is on screen ---- */
  let down = false;
  page = await loadPage((path) => (down ? notJson(502) : path === 'api/shell' ? json(DESKTOP) : json({ ok: true })));
  try {
    check('a plain load draws the desktop and logs nothing', page.tiles().length === 1 && page.logged().length === 0 && page.uncaught.length === 0);
    down = true;
    page.tiles()[0].fire('click');
    await settle();
    check('the host is away: a press says it was not done', /was not done/.test(page.toasts.said) && page.uncaught.length === 0, page.toasts.said);
    check('the host is away: the desktop that is on screen stays', page.tiles().length === 1 && /Dev Console/.test(page.view.said));
    check('the host is away: said once, not twice', page.toasts.childElementCount === 1, page.toasts.said);
    down = false;
    await page.pass(retryDelay(1));
    const before = page.sent.filter((s) => s.body?.command === 'amberx.open').length;
    page.tiles()[0].fire('click');
    await settle();
    check('the host is back: the next press is taken', page.sent.filter((s) => s.body?.command === 'amberx.open').length === before + 1);
    check('the host is back: what could not be logged while it was away is sent now', page.logged().some((e) => e.kind === 'shell'), JSON.stringify(page.logged()));
    // the tab comes back in front while the shell is away: asked at once, not at the next timer
    down = true;
    page.window.fire('resize'); await page.pass(200);
    const asked = page.sent.filter((s) => s.path === 'api/shell').length;
    down = false;
    page.document.fire('visibilitychange');
    await settle();
    check('the tab is in front again: the shell is asked at once', page.sent.filter((s) => s.path === 'api/shell').length === asked + 1 && page.tiles().length === 1);
  } finally { page.close(); }

  /* ---- an answer the page cannot draw ---- */
  page = await loadPage((path) => (path === 'api/shell' ? json({ ...DESKTOP, commands: null }) : json({ ok: true })));
  try {
    check('an answer that cannot be drawn: the page says so instead of staying empty', /could not be drawn/.test(page.view.said) && page.uncaught.length === 0, page.view.said);
    check('an answer that cannot be drawn: it is logged', page.logged().some((e) => e.kind === 'draw' && e.stack.length > 0), JSON.stringify(page.logged()));
  } finally { page.close(); }

  /* ---- signed out is not "away": no retry loop against the wall ---- */
  page = await loadPage(() => notJson(401));
  try {
    check('signed out: the page says to sign in and does not keep asking', /Sign in on axHub/.test(page.view.said) && !page.timers.some((t) => t.fn && t.ms === retryDelay(1)), page.view.said);
  } finally { page.close(); }

  /* ---- the log on the page: once each, a cap, nothing lost ---- */
  check('the wait before asking again grows and stops at 30 s', [1, 2, 3, 4, 5, 9].map(retryDelay).join() === '2000,4000,8000,16000,30000,30000' && retryDelay(0) === 2000 && retryDelay('x') === 2000);
  let up = false;
  const got = [];
  const log = createPageErrorLog({ send: async (e) => { if (!up) throw new Error('away'); got.push(e); return true; }, where: () => ({ page: '/x?secret=1', agent: 'UA' }) });
  log.report('error', new RangeError('one'));
  log.report('error', new RangeError('one'));
  log.report('rejection', 'two');
  await settle();
  check('an error that cannot be sent waits', got.length === 0 && log.waiting() === 2);
  up = true;
  await log.flush();
  check('and is sent when the shell is back, in order, the repeat counted', got.length === 2 && got[0].message === 'RangeError: one' && got[0].times === 2 && got[1].message === 'two' && got[1].kind === 'rejection' && log.waiting() === 0, JSON.stringify(got));
  for (let i = 0; i < PAGE_ERRORS_PER_LOAD * 3; i++) log.report('error', new Error(`loop ${i}`));
  await settle();
  check('a page that throws in a loop cannot flood the log', got.length === PAGE_ERRORS_PER_LOAD, String(got.length));
  const broken = createPageErrorLog({ send: () => { throw new Error('sync throw'); }, where: () => { throw new Error('where throws'); } });
  let threw = false;
  try { broken.report('error', undefined); broken.report('error', { get message() { throw new Error('getter'); } }); await broken.flush(); } catch { threw = true; }
  check('logging never throws, whatever it is handed', !threw);

  /* ---- what is logged: only the cut-down fields ---- */
  const cut = cleanPageError({ kind: 'nope', message: `  ${'m'.repeat(900)}`, source: 'https://h/main.mjs?token=abc#frag', page: '/?axf-open=secret', stack: 's'.repeat(5000), agent: 'a'.repeat(900), line: '7', column: -4, width: 412.4, password: 'x', cookie: 'y', times: 3 });
  check('a logged error is cut to size and holds nothing it was not asked for', cut.kind === 'error' && cut.message.length === 500 && cut.source === 'https://h/main.mjs' && cut.page === '/' && cut.stack.length === 2000 && cut.agent.length === 300 && cut.line === 7 && cut.column === 0 && cut.width === 412 && cut.times === 3
    && Object.keys(cut).sort().join() === 'agent,column,height,kind,line,message,page,shell,source,stack,times,width', JSON.stringify(Object.keys(cut)));
  check('nothing to say is nothing to log', cleanPageError({}) === null && cleanPageError(null) === null && cleanPageError({ message: '   ' }) === null);
  check('a thrown value of any kind becomes a message', pageErrorOf('rejection', { reason: 'plain words' }).message === 'plain words' && pageErrorOf('error', 42).message === '42' && pageErrorOf('error', undefined).message === 'An error with no message');

  /* ---- the shell's half: rows in the store it is handed, a ring ---- */
  const rows = new Map();
  const ctx = { store: { value: async (rel, fallback = null) => rows.get(rel) ?? fallback, set: async (rel, data) => { rows.set(rel, JSON.parse(JSON.stringify(data))); return null; }, delete: async (rel) => { rows.delete(rel); return null; } }, user: () => ({ name: 'admin' }) };
  let clock = 0;
  const [logIt, listThem] = pageErrorCommands({ now: () => new Date(Date.UTC(2026, 11, 24, 0, 0, clock++)) });
  check('the two commands have the ids the page sends and words to say', `amberx.${logIt.id}` === PAGE_ERROR_COMMAND && `amberx.${listThem.id}` === PAGE_ERRORS_COMMAND && listThem.phrases.includes('show the page errors') && logIt.phrases.length > 0);
  check('with nothing logged the list says so', (await listThem.run({}, ctx)).said === 'No page errors are logged.');
  const first = await logIt.run({ kind: 'error', message: 'first', evil: '<script>' }, ctx);
  const row = rows.get(`tables/${PAGE_ERRORS_TABLE}/e0.json`);
  check('an error is one row of the page-errors table, stamped by the shell', first.logged === true && first.n === 0 && row?.$axf === PAGE_ERROR_FRAME && row.message === 'first' && row.by === 'admin' && row.at === '2026-12-24T00:00:00.000Z' && row.evil === undefined, JSON.stringify(row));
  let refused = null;
  try { await logIt.run({}, ctx); } catch (e) { refused = e; }
  check('an error with no message is refused as invalid, and nothing is written', refused?.code === 'invalid' && rows.size === 2);
  for (let i = 1; i < PAGE_ERRORS_KEPT + 5; i++) await logIt.run({ message: `error ${i}` }, ctx);
  const list = await listThem.run({ limit: 3 }, ctx);
  check('the log is a ring: never more rows than it keeps, the oldest written over', rows.size === PAGE_ERRORS_KEPT + 1 && rows.get(`tables/${PAGE_ERRORS_TABLE}/e0.json`).message === `error ${PAGE_ERRORS_KEPT}`, String(rows.size));
  check('the list is the newest first, with words to say', list.$axf === PAGE_ERRORS_FRAME && list.count === PAGE_ERRORS_KEPT && list.errors.map((e) => e.message).join() === `error ${PAGE_ERRORS_KEPT + 4},error ${PAGE_ERRORS_KEPT + 3},error ${PAGE_ERRORS_KEPT + 2}` && list.said.includes(`error ${PAGE_ERRORS_KEPT + 4}`), list.said);
  check('every row is under the one table', [...rows.keys()].every((k) => k.startsWith(`tables/${PAGE_ERRORS_TABLE}/`) && k.endsWith('.json')));

  /* ---- nothing is kept anywhere but axHub ---- */
  // spelled in parts, so this file never holds the words it forbids
  const keepers = [`local${'Storage'}`, `session${'Storage'}`, `indexed${'DB'}`, `document.${'cookie'}`, `node:${'fs'}`, `write${'File'}`, `append${'File'}`, `caches.${'open'}`];
  for (const file of ['page-errors.mjs', 'main.mjs']) {
    const hit = keepers.filter((w) => text(file).includes(w));
    check(`${file} keeps nothing in the browser or in a file`, hit.length === 0, hit.join(', '));
  }
  check('the log\'s commands write only through the store the shell hands them', (text('page-errors.mjs').match(/\.set\(/g) ?? []).length === 3 && (text('page-errors.mjs').match(/ctx\.store\.set\(/g) ?? []).length === 2 && text('page-errors.mjs').includes('seen.set(key, error)'));
  check('the page asks the shell in one place that cannot throw, and watches for its own errors before anything else runs', /catch \{ return AWAY; \}/.test(text('main.mjs')) && text('main.mjs').indexOf('pageErrors.watch(window)') < text('main.mjs').indexOf('async function ask('));

  return { passed, failures };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { passed, failures } = await pageErrorChecks();
  for (const f of failures) console.error(`FAIL ${f}`);
  console.log(failures.length ? `\n${failures.length} failed, ${passed} passed` : `✓ amberx-page-errors@1: ${passed} checks`);
  process.exit(failures.length ? 1 : 0);
}
