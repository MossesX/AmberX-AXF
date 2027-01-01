/**
 * desktop-tabname@1: the browser tab says what is in front on the desktop, with the app's icon.
 *
 *   npx -y tsx framework/core/desktop-tabname.test.ts
 *
 * Pure: "Build Studio: Polish library", "X Gallery", "Rules: My rules"; Desktop when no window is open; the sandbox's
 * tabs start with Sandbox; the name never carries " · " (the AXF Console app's tab strip cuts there); the picture is
 * the app's glyph on its tone. One tab's state: a window switch and a screen switch change it at once, the desktop's
 * own words stay while the same app is in front, two tabs each keep their own.
 * The page's half (apps/devconsole/desk/tab-name.mjs), run on a stand-in page: the same names as the rules here, a
 * window switch and a screen switch on the tab at once, `setFront` and `setFront(null)`, two tabs their own, Sandbox
 * first in the sandbox, the tab's picture the app's icon in the look's colours; the page starts as Desktop and the
 * script carries the part.
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time; the framework has no @types/node
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { DESKTOP_NAME, TAB_NAME_MAX, TAB_TONES, clean, createTabName, isSandboxHost, tabName, toneOf, type Front } from './desktop-tabname';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

async function main() {
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}

/* ------------------------------------------------------------------ pure: the name */

const studio: Front = { app: 'build-studio', name: 'Build Studio', open: 'Polish library', icon: 'layers' };
check('an app and what is open in it: "Build Studio: Polish library"', tabName(studio).title === 'Build Studio: Polish library');
check('an app with nothing in particular open: "X Gallery"', tabName({ app: 'xgallery', name: 'X Gallery' }).title === 'X Gallery');
check('a plugin and its screen: "Rules: My rules"', tabName({ app: 'rules', name: 'Rules', open: 'My rules' }).title === 'Rules: My rules');
check('no window open: Desktop', tabName(null).title === DESKTOP_NAME && tabName(undefined).title === 'Desktop' && tabName({}).title === 'Desktop' && !tabName(null).front);
check('what is open said again as the app\'s name is said once', tabName({ app: 'rules', name: 'Rules', open: 'rules' }).title === 'Rules');
check('the most telling words come first', tabName(studio).title.startsWith('Build Studio'));
check('an app with no name is called by its id', tabName({ app: 'notes' }).title === 'notes');
check('spaces folded and trimmed', tabName({ name: '  Build   Studio ', open: ' Polish\nlibrary ' }).title === 'Build Studio: Polish library');
check('never " · ": the app\'s tab strip would cut the name there', !tabName({ name: 'Files', open: 'a · b' }).title.includes(' · ') && clean('a · b') === 'a – b');
const long = tabName({ name: 'Files', open: 'x'.repeat(400) }).title;
check('a long name is cut at the end, the front kept', long.length === TAB_NAME_MAX && long.startsWith('Files: x') && long.endsWith('…'));

/* ------------------------------------------------------------------ pure: the sandbox */

check('the sandbox\'s tabs start with Sandbox', tabName(studio, { sandbox: true }).title === 'Sandbox – Build Studio: Polish library' && tabName(null, { sandbox: true }).title === 'Sandbox – Desktop');
check('the sandbox is known by its host name', isSandboxHost('sandbox.amberxai.com') && !isSandboxHost('devconsole.amberxai.com') && !isSandboxHost('') && !isSandboxHost('my-sandbox.example.com'));

/* ------------------------------------------------------------------ pure: the picture */

check('the tab\'s picture is the app\'s icon on its tone', tabName(studio).picture.glyph === 'layers' && tabName(studio).picture.tone === toneOf('build-studio'));
check('an app with no icon gets the default glyph', tabName({ app: 'notes', name: 'Notes' }).picture.glyph === 'grid');
check('the Desktop\'s picture is the home glyph on the system tone', tabName(null).picture.glyph === 'home' && tabName(null).picture.tone === 'system');
const lookJs = read('apps/devconsole/desk/look.mjs');
const deskTone = new Function(`${/const TONES = [^\n]*\n/.exec(lookJs)?.[0]}${/function toneOf\(id\) \{[\s\S]*?\n\}\n/.exec(lookJs)?.[0]}return toneOf;`)() as (id: string) => string;
const ids = ['build-studio', 'xgallery', 'rules', 'notes', 'sandbox', 'phone-connect', 'pipeline', 'skins', 'users', 'é😀'];
check('an app\'s tone is the one it wears on the desktop, the dock and its title bar', ids.every((id) => deskTone(id) === toneOf(id)) && ids.every((id) => (TAB_TONES as readonly string[]).includes(toneOf(id))));

/* ------------------------------------------------------------------ pure: one tab as it goes */

{
  const tab = createTabName();
  check('a tab starts as Desktop', tab.current.title === 'Desktop');
  check('a window switch shows at once', tab.seen({ app: 'xgallery', name: 'X Gallery' })?.title === 'X Gallery' && tab.current.title === 'X Gallery');
  check('the same front seen again changes nothing', tab.seen({ app: 'xgallery', name: 'X Gallery' }) === null);
  check('a screen switch shows at once', tab.seen({ app: 'rules', name: 'Rules', open: 'My rules' })?.title === 'Rules: My rules');
  check('the desktop\'s own words win: the plan open in Build Studio', tab.set(studio)?.title === 'Build Studio: Polish library');
  check('…and stay while Build Studio is what the page shows', tab.seen({ app: 'build-studio', name: 'Build Studio', open: 'Plans' }) === null && tab.current.title === 'Build Studio: Polish library');
  check('…until another window comes to the top', tab.seen({ app: 'xgallery', name: 'X Gallery' })?.title === 'X Gallery');
  check('the last window closed: Desktop', tab.seen(null)?.title === 'Desktop');
  check('setFront(null) says Desktop', (tab.set(studio), tab.set(null))?.title === 'Desktop');
  const other = createTabName({ sandbox: true });
  other.seen({ app: 'rules', name: 'Rules', open: 'My rules' });
  check('two tabs each keep their own', tab.current.title === 'Desktop' && other.current.title === 'Sandbox – Rules: My rules');
}

/* ------------------------------------------------------------------ the page's half on a stand-in page */

const part = read('apps/devconsole/desk/tab-name.mjs');
check('the part imports and exports nothing (a part of the one module)', !/^\s*(?:import\s*[\w{*'"]|export\s)/m.test(part));
check('the script carries the part', read('apps/devconsole/main.mjs').includes('//@part desk/tab-name.mjs\n'));
check('the part writes no style and no markup', !/\.style\b|style\s*=|cssText|innerHTML|insertAdjacentHTML|document\.write|localStorage|sessionStorage|document\.cookie/.test(part));
check('the page starts as Desktop until the first update', /<title>Desktop<\/title>/.test(read('apps/devconsole/index.html')) && !/<title>AmberX<\/title>/.test(read('apps/devconsole/index.html')));

interface FakeNode { attrs: Record<string, string>; text?: string; kids?: FakeNode[]; colors?: { backgroundColor: string; color: string } }
const node = (attrs: Record<string, string>, extra: Partial<FakeNode> = {}): FakeNode => ({ attrs, ...extra });
const attrOf = (n: FakeNode | null | undefined) => ({ getAttribute: (k: string) => n?.attrs[k] ?? null, get textContent() { return n?.text ?? ''; } });

/** A stand-in desktop page: the window on top (or none), its nav, the tiles on screen; `run` loads the part in it. */
function page(host = 'devconsole.amberxai.com') {
  const state: { top: FakeNode | null; navs: FakeNode[]; current: number; open: string; tiles: FakeNode[] } = { top: null, navs: [], current: -1, open: '', tiles: [] };
  const observers: Array<() => void> = [];
  const head: FakeNode[] = [];
  let link: Record<string, unknown> | null = null;
  const document = {
    title: 'Desktop',
    head: { append: (l: Record<string, unknown>) => { link = l; head.push(l as unknown as FakeNode); } },
    body: { appendChild: <T>(n: T) => n },
    documentElement: {},
    getElementById: (id: string) => (id === 'amberx-tab-icon' ? link : null),
    createElement: () => { const attrs: Record<string, string> = {}; return { attrs, setAttribute(k: string, v: string) { attrs[k] = v; } }; },
    querySelector: (sel: string) => {
      if (sel === '#amberx-windows .fx-window.is-focused') {
        if (!state.top) return null;
        const navs = state.navs.map((n) => ({ ...attrOf(n), n }));
        return {
          ...attrOf(state.top),
          querySelector: (s: string) => (s === '[data-axf-open]' ? (state.open ? attrOf(node({ 'data-axf-open': state.open })) : null) : s === 'nav.fx-nav [aria-current="page"]' ? navs[state.current] ?? null : null),
          querySelectorAll: (s: string) => (s === 'nav.fx-nav button:not([aria-expanded])' ? navs : []),
        };
      }
      const tone = /^\.amberx-art\[data-tone="([^"]+)"\]$/.exec(sel)?.[1];
      if (tone) return state.tiles.find((t) => t.attrs['data-tone'] === tone) ?? null;
      return null;
    },
  };
  const ctx = createContext({
    location: { hostname: host }, document, queueMicrotask, Object, String, Number, encodeURIComponent,
    // (a tile made for the reading, when none of that tone is on screen, gets what the stylesheet gives a tile of
    // its tone: the look's accent, or its surface and text for the Desktop's; the part names no token itself)
    getComputedStyle: (n: FakeNode | object) => ('colors' in n && n.colors ? n.colors : 'probe' in n ? ((n as { attrs: Record<string, string> }).attrs['data-tone'] === 'system' ? { backgroundColor: 'rgb(7, 8, 9)', color: 'rgb(10, 11, 12)' } : { backgroundColor: 'rgb(1, 2, 3)', color: 'rgb(4, 5, 6)' }) : { backgroundColor: '', color: '' }),
    el: (_tag: string, _cls: string, attrs: Record<string, string>) => ({ attrs, probe: true, remove() { /* stand-in */ } }),
    MutationObserver: class { constructor(cb: () => void) { observers.push(cb); } observe() { /* stand-in */ } },
    $: (id: string) => (id === 'amberx-windows' || id === 'amberx-dock' ? {} : null),
    toneOf, DEFAULT_ICON: 'grid', dark: { addEventListener() { /* stand-in */ } },
    icons: { grid: 24, stroke: 2, linecap: 'round', glyphs: { grid: { d: 'M3 3h7v7H3z' }, home: { d: 'M3 11l9-8 9 8' }, layers: { d: 'M12 2 2 7l10 5 10-5z' }, image: { d: 'M4 4h16v16H4z', fill: true } } },
    onDesktop: { apps: new Map([['build-studio', { icon: 'layers' }], ['xgallery', { icon: 'image' }]]) },
    shown: null,
  });
  runInContext(`${part}\nglobalThis.__tab = { setFront, tabNameOf };`, ctx);
  const api = (ctx as unknown as { __tab: { setFront: (f: Front | null) => void; tabNameOf: (f: Front | null) => { title: string; picture: { glyph: string; tone: string } } } }).__tab;
  /** The page is drawn again (a command answered): the part sees it at once, after the current task. */
  const drawn = async () => { observers.forEach((cb) => cb()); await Promise.resolve(); await Promise.resolve(); };
  return { state, document, api, drawn, icon: () => link as { attrs: Record<string, string> } | null, observers };
}

{
  const p = page();
  const cases: Array<Front | null> = [null, {}, studio, { app: 'xgallery', name: 'X Gallery' }, { app: 'rules', name: 'Rules', open: 'My rules' }, { name: 'Files', open: 'a · b' }, { name: 'Files', open: 'x'.repeat(300) }, { app: 'rules', name: 'Rules', open: 'RULES' }, { app: 'notes' }];
  check('the page names a tab exactly as the framework\'s rules do', cases.every((c) => { const a = p.api.tabNameOf(c); const b = tabName(c); return a.title === b.title && a.picture.glyph === b.picture.glyph && a.picture.tone === b.picture.tone; }), cases.map((c) => [p.api.tabNameOf(c).title, tabName(c).title]));
  check('the page follows what it draws (it watches the windows and the dock)', p.observers.length === 2);
  check('the page says Desktop when no window is open', p.document.title === 'Desktop');
  check('…with the Desktop\'s picture', !!p.icon() && decodeURIComponent(p.icon()!.attrs.href).includes('M3 11l9-8 9 8'));

  // a window switch
  p.state.top = node({ 'data-axf-window': 'xgallery', 'aria-label': 'X Gallery' });
  p.state.tiles = [node({ 'data-tone': toneOf('xgallery') }, { colors: { backgroundColor: 'rgb(200, 100, 50)', color: 'rgb(255, 255, 255)' } })];
  await p.drawn();
  check('a window switch shows on the tab at once: "X Gallery"', p.document.title === 'X Gallery');
  const svg = decodeURIComponent(p.icon()!.attrs.href);
  check('the tab\'s picture is the app\'s icon, in the colours of its tile on screen', svg.startsWith('data:image/svg+xml,<svg') && svg.includes('M4 4h16v16H4z') && svg.includes('fill="rgb(200, 100, 50)"') && svg.includes('fill="rgb(255, 255, 255)"'), svg);

  // a screen switch: the nav entry marked current (the first is the app's home and adds nothing)
  p.state.top = node({ 'data-axf-window': 'rules', 'aria-label': 'Rules' });
  p.state.navs = [node({ title: 'Home' }, { text: 'Home' }), node({ title: 'My rules' }, { text: 'My rules' })];
  p.state.current = 0;
  await p.drawn();
  check('the app\'s home screen is the app alone', p.document.title === 'Rules');
  p.state.current = 1;
  await p.drawn();
  check('a screen switch shows on the tab at once: "Rules: My rules"', p.document.title === 'Rules: My rules');
  check('…and an app with no tile on screen gets the look\'s accent', decodeURIComponent(p.icon()!.attrs.href).includes('fill="rgb(1, 2, 3)"'));

  // a screen that says what is open in it
  p.state.top = node({ 'data-axf-window': 'build-studio', 'aria-label': 'Build Studio' });
  p.state.navs = []; p.state.current = -1; p.state.open = 'Polish library';
  await p.drawn();
  check('a screen that says what is open in it: "Build Studio: Polish library"', p.document.title === 'Build Studio: Polish library' && decodeURIComponent(p.icon()!.attrs.href).includes('M12 2 2 7l10 5 10-5z'));

  // the desktop's own call
  p.state.open = '';
  await p.drawn();
  p.api.setFront({ app: 'build-studio', name: 'Build Studio', open: 'Ship the port', icon: 'layers' });
  check('setFront shows at once, before the page is drawn again', p.document.title === 'Build Studio: Ship the port');
  await p.drawn();
  check('…and stays while that app is on top', p.document.title === 'Build Studio: Ship the port');
  p.state.top = null;
  await p.drawn();
  check('the last window closed: Desktop', p.document.title === 'Desktop');
  p.api.setFront(studio);
  p.api.setFront(null);
  check('setFront(null) says Desktop', p.document.title === 'Desktop');

  // two tabs
  const q = page();
  q.state.top = node({ 'data-axf-window': 'xgallery', 'aria-label': 'X Gallery' });
  await q.drawn();
  check('two tabs each keep their own', q.document.title === 'X Gallery' && p.document.title === 'Desktop');
}

{
  const s = page('sandbox.amberxai.com');
  check('the sandbox\'s tab starts with Sandbox', s.document.title === 'Sandbox – Desktop');
  s.state.top = node({ 'data-axf-window': 'rules', 'aria-label': 'Rules' });
  s.state.navs = [node({ title: 'Home' }), node({ title: 'My rules' })];
  s.state.current = 1;
  await s.drawn();
  check('…for every app in it', s.document.title === 'Sandbox – Rules: My rules');
}

console.log(`desktop-tabname: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
