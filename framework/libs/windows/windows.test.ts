/**
 * lib-windows (ai.amberx.axf.windows, window-frame@1): the window and dialog library.
 *
 *   npx -y tsx framework/libs/windows/windows.test.ts                 # every case on a stand-in page; the real-browser walk too where Playwright is
 *   npx -y tsx framework/libs/windows/windows.test.ts --shots <dir>   # and pictures of the walk (phone and wide, light and dark)
 *   npx -y tsx framework/libs/windows/windows.test.ts --must-walk     # fail when the real-browser walk cannot run
 *
 * On a stand-in page (just what the library touches: elements, attributes, focus, pointer capture, events that go down
 * and up the tree): the assets (window-frame, dialog, title-bar) and the library's description; a window opens
 * floating on a phone and on a wide screen and is never maximized by itself; a live value changes in the title bar
 * while a menu is open and the menu stays open; two apps show different things; a dialog opens, closes with Escape and
 * Back, goes back to where he was, and keeps what was typed when the page behind it updates; open, drag, resize, full
 * screen and back, by mouse and by touch, on a phone size and a wide one; size and place after a reload; three windows
 * at once; turning the screen; dragging and resizing never select text, scroll the page behind or press what is under
 * the finger; the commands voice runs; and the check (framework/spec/check-window-frame.mjs) fails a plugin that
 * draws its own frame and passes the ones there today.
 *
 * In a real browser (Playwright: AXF_PLAYWRIGHT names a playwright-core folder; AXF_ESBUILD an esbuild one): the
 * library itself, bundled as a page would get it, with the framework's stylesheet and the starter skin's look. A real
 * mouse and real touches drag, resize and double tap; the page behind is really not scrolled, no text is really
 * selected and the button under the finger is really not pressed; a real reload brings every window back.
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import {
  DIALOG_DEFAULT, DIALOG_DEFAULT_ASSET, TITLE_BAR_DEFAULT_ASSET, WINDOWS_LIBRARY_ID, WINDOWS_SETTINGS, WINDOWS_SETTING_KEYS, WINDOW_COMMANDS, WINDOW_FRAME_CONTRACT, WINDOW_FRAME_DEFAULT,
  WINDOW_FRAME_DEFAULT_ASSET, WINDOW_FRAME_MAP, WINDOW_FRAME_TYPE, WINDOW_MIN_SIZE, createWindows, frameAssetNames, registerWindowCommands, screenClass, windowFrameErrors, windowFrameOf,
  windowPlaceKey, windowsLibrary,
  type DialogCloseHow, type Rect, type TitleBarManifest, type TitleBarMenuItem, type WinDoc, type WinEvent, type WinNode, type WinView, type WindowPlace, type Windows, type WindowsEvent, type WindowsOptions,
} from './index';
import { createFrameworkMaps, mapForAssetType } from '../../core/engines/asset-maps.mjs';
import { CONSOLE_OWN_MAPS, registerConsoleAssets } from '../../core/engines/console-assets.mjs';
import { validateAsset } from '../../core/validate';
import { ASSET_TYPES } from '../../core/types';

/* ------------------------------------------------------------------ a stand-in page (just what the library touches) */

type Fn = (e: WinEvent) => void;
class FNode implements WinNode {
  className = '';
  value = '';
  disabled = false;
  parentNode: FNode | null = null;
  kids: FNode[] = [];
  attrs = new Map<string, string>();
  listeners: Array<{ type: string; fn: Fn; capture: boolean }> = [];
  private own = '';
  style = { props: new Map<string, string>(), setProperty: (n: string, v: string) => { this.style.props.set(n, v); }, removeProperty: (n: string) => { this.style.props.delete(n); } };
  constructor(readonly tagName: string, readonly doc: FDoc) {}
  get children(): FNode[] { return this.kids; }
  get hidden(): boolean { return this.attrs.has('hidden'); }
  get textContent(): string { return this.kids.length ? this.kids.map((k) => k.textContent).join('') : this.own; }
  set textContent(v: string | null) { for (const k of this.kids) k.parentNode = null; this.kids = []; this.own = v ?? ''; }
  get isConnected(): boolean { let top: FNode = this; while (top.parentNode) top = top.parentNode; return top === this.doc.documentElement; }
  setAttribute(n: string, v: string) { this.attrs.set(n, String(v)); }
  removeAttribute(n: string) { this.attrs.delete(n); }
  getAttribute(n: string) { return this.attrs.has(n) ? this.attrs.get(n)! : null; }
  private take(n: FNode) { if (n.parentNode) n.parentNode.kids = n.parentNode.kids.filter((k) => k !== n); n.parentNode = this; }
  append(...nodes: unknown[]) { for (const n of nodes as FNode[]) { this.take(n); this.kids.push(n); } }
  insertBefore(node: unknown, before: unknown) {
    const n = node as FNode;
    this.take(n);
    const i = before ? this.kids.indexOf(before as FNode) : -1;
    if (i >= 0) this.kids.splice(i, 0, n); else this.kids.push(n);
    return n;
  }
  removeChild(node: unknown) {
    const n = node as FNode;
    if (n.parentNode !== this) throw new Error('removeChild: not a child');
    this.kids = this.kids.filter((k) => k !== n); n.parentNode = null;
    // a node taken out of the page loses the focus, as in a browser
    const a = this.doc.activeElement as FNode | null;
    if (a && (a === n || n.all().includes(a))) this.doc.activeElement = null;
    return n;
  }
  remove() { this.parentNode?.removeChild(this); }
  addEventListener(type: string, fn: Fn, options?: boolean | { capture?: boolean }) { this.listeners.push({ type, fn, capture: options === true || (typeof options === 'object' && options?.capture === true) }); }
  removeEventListener(type: string, fn: Fn) { this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn)); }
  focus() { if (this.isConnected) this.doc.activeElement = this; }
  contains(other: unknown) { return other === this || this.all().includes(other as FNode); }
  setPointerCapture(id: number) { this.doc.captures.set(id, this); }
  releasePointerCapture(id: number) { if (this.doc.captures.get(id) === this) this.doc.captures.delete(id); }
  all(): FNode[] { return this.kids.flatMap((k) => [k, ...k.all()]); }
  find(attr: string, value?: string): FNode | undefined { return this.all().find((n) => (value === undefined ? n.attrs.has(attr) : n.attrs.get(attr) === value)); }
  findAll(attr: string): FNode[] { return this.all().filter((n) => n.attrs.has(attr)); }
}
interface Sent extends WinEvent { prevented: boolean; stopped: boolean }
class FDoc implements WinDoc {
  activeElement: unknown = null;
  captures = new Map<number, FNode>();
  listeners: Array<{ type: string; fn: Fn }> = [];
  documentElement: FNode = new FNode('HTML', this);
  body: FNode = new FNode('BODY', this);
  constructor() { this.documentElement.append(this.body); }
  createElement(tag: string) { return new FNode(tag.toUpperCase(), this); }
  addEventListener(type: string, fn: Fn) { this.listeners.push({ type, fn }); }
  removeEventListener(type: string, fn: Fn) { this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn)); }
  /** Send an event the way a browser does: down the tree (capture), then up (bubble); a captured pointer goes to its node. */
  send(target: FNode, type: string, init: Partial<WinEvent> = {}): Sent {
    const id = init.pointerId ?? 0;
    const held = /^pointer(move|up|cancel)$/.test(type) ? this.captures.get(id) : undefined;
    const to = held ?? target;
    const e: Sent = {
      type, target: to, ...init, prevented: false, stopped: false, defaultPrevented: false,
      preventDefault() { e.prevented = true; e.defaultPrevented = true; },
      stopPropagation() { e.stopped = true; },
    };
    const path: FNode[] = [];
    for (let n: FNode | null = to; n; n = n.parentNode) path.push(n);
    for (const n of [...path].reverse()) { for (const l of [...n.listeners]) if (l.type === type && l.capture) l.fn(e); if (e.stopped) break; }
    if (!e.stopped) for (const n of path) { for (const l of [...n.listeners]) if (l.type === type && !l.capture) l.fn(e); if (e.stopped) break; }
    if (!e.stopped) for (const l of [...this.listeners]) if (l.type === type) l.fn(e);
    if (/^pointer(up|cancel)$/.test(type)) this.captures.delete(id);
    return e;
  }
}
class FView implements WinView {
  listeners: Array<{ type: string; fn: Fn }> = [];
  constructor(public innerWidth: number, public innerHeight: number) {}
  addEventListener(type: string, fn: Fn) { this.listeners.push({ type, fn }); }
  removeEventListener(type: string, fn: Fn) { this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn)); }
  resizeTo(w: number, h: number) { this.innerWidth = w; this.innerHeight = h; for (const l of [...this.listeners]) if (l.type === 'resize') l.fn({ type: 'resize' }); }
}

async function main() {
const fs = await import('node:' + 'fs');
const path = await import('node:' + 'path');
const url = await import('node:' + 'url');
const os = await import('node:' + 'os');
const proc = (globalThis as any).process;
const argv: string[] = proc.argv.slice(2);
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const here = path.dirname(url.fileURLToPath(import.meta.url));
const fw = path.join(here, '..', '..');
const repo = path.join(fw, '..');
const json = (rel: string) => JSON.parse(fs.readFileSync(path.join(fw, rel), 'utf8'));
const text = (rel: string): string => fs.readFileSync(path.join(fw, rel), 'utf8');

/* ------------------------------------------------------------------ the assets, and the library's description */

{
  const own = json('schemas/asset-types.amberx.json');
  const registry = json('schemas/asset-types.json');
  const type = own.types[WINDOW_FRAME_TYPE];
  check('window-frame is an asset type, in the registry of the types only the AmberX shell draws', !!type && own.$id === 'axf/asset-types.amberx' && same(type.required, ['titleBar', 'buttons', 'resize']));
  check('…so the shared registry, and every list made from it, is as it was', !(WINDOW_FRAME_TYPE in registry.types) && !(ASSET_TYPES as readonly string[]).includes(WINDOW_FRAME_TYPE));
  const schema = json('schemas/json/window-frame.schema.json');
  check('its schema is generated from the registry', same(schema.properties?.data?.required, type?.required) && same(schema.properties?.data?.properties?.resize?.enum, ['all', 'none']));
  const iface = json('assets/settings/default-window-frame.json');
  check('it has its default settings interface', iface.type === 'settings' && iface.data.builtFor === `asset:${WINDOW_FRAME_TYPE}` && validateAsset(iface).ok);
  const maps = createFrameworkMaps({ assetTypes: registry.types, tokens: json('schemas/token-registry.json').tokens }).maps;
  const reg = registerConsoleAssets(maps);
  check('it has its own map in the map of maps, with the shell\'s own maps, and the desktop\'s frame is in it', reg.ok && same(CONSOLE_OWN_MAPS.find((m: { id: string }) => m.id === WINDOW_FRAME_TYPE), WINDOW_FRAME_MAP)
    && maps.mapOfMaps().maps.some((m: any) => m.id === WINDOW_FRAME_TYPE && m.assetTypes.includes(WINDOW_FRAME_TYPE)) && mapForAssetType(maps, WINDOW_FRAME_TYPE) === WINDOW_FRAME_TYPE
    && maps.has(`${WINDOW_FRAME_TYPE}:amberx.window-frame`) && maps.has(`${WINDOW_FRAME_TYPE}:amberx.window-frame#frame`) && maps.has(`${WINDOW_FRAME_TYPE}:amberx.window-frame#body`), reg.problems);

  const frame = json('assets/window-frame/default.json');
  check('the default window frame is a valid asset and says what the library\'s own default says', validateAsset(frame).ok && frame.id === WINDOW_FRAME_DEFAULT_ASSET && same(frame.data, { ...WINDOW_FRAME_DEFAULT }) && windowFrameErrors(frame.data).length === 0, validateAsset(frame));
  const dialog = json('assets/dialog/default.json');
  check('the default dialog is a valid asset and says what the library\'s own default says', validateAsset(dialog).ok && dialog.id === DIALOG_DEFAULT_ASSET && same(dialog.data, { ...DIALOG_DEFAULT }), validateAsset(dialog));
  check('…and is the new desktop\'s alone: it is not baked into the older apps', dialog.tags.includes('amberx-only'));
  const bar = json('assets/title-bar/default.json');
  check('the title bar asset is the one from the title bar step, and the frame wears it', bar.type === 'title-bar' && bar.id === TITLE_BAR_DEFAULT_ASSET && frame.data.titleBar === bar.id);
  check('a frame always has Close and the way to full screen', windowFrameErrors({ ...frame.data, buttons: ['minimize'] }).length === 2 && windowFrameErrors({ ...frame.data, buttons: ['close', 'maximize'] }).length === 0);
  check('what is wrong with a frame is said in plain words', same(windowFrameErrors({ titleBar: 'default', buttons: ['close', 'maximize'], resize: 'corners', keep: 'x', minSize: { w: 10, h: 10 }, colour: 'red' }).length, 4));
  check('a frame that is wrong is as good as the default', same(windowFrameOf({ titleBar: 7 }), { ...WINDOW_FRAME_DEFAULT }) && windowFrameOf({ ...frame.data, doubleTap: 'none' }).doubleTap === 'none');
  check('an app uses the default of each, or names another in its manifest', same(frameAssetNames({}), { titleBar: 'default', windowFrame: 'default', dialog: 'default' })
    && same(frameAssetNames({ titleBar: { asset: 'compact' }, window: { frame: 'tool' }, dialog: 'side-drawer' }), { titleBar: 'compact', windowFrame: 'tool', dialog: 'side-drawer' }) && frameAssetNames({ dialog: 'Not A Name' }).dialog === 'default');

  const lib = json('libs/windows/library.json');
  const skins = json('libs/skins/library.json');
  check('the library is described like the skins library (library@1: id, module, version, parts, engines, ports)', lib.$axf === 'library@1' && lib.id === WINDOWS_LIBRARY_ID && lib.id === 'ai.amberx.axf.windows' && lib.module === 'lib-windows'
    && Object.keys(skins).filter((k) => !['skins', 'settingsNone'].includes(k)).every((k) => k in lib) && windowsLibrary.id === lib.id && windowsLibrary.version === lib.version);
  check('it lists its settings, each with a plain name, a default and a level, and they are the ones it reads', same(lib.settings.map((s: any) => s.key).sort(), Object.values(WINDOWS_SETTING_KEYS).sort())
    && lib.settings.every((s: any) => s.label && s.default !== undefined && s.level) && lib.settings.every((s: any) => (WINDOWS_SETTINGS as any)[Object.entries(WINDOWS_SETTING_KEYS).find(([, k]) => k === s.key)![0]] === s.default));
  check('it names the three assets and where an app names another', same(Object.keys(lib.assets), ['title-bar', 'window-frame', 'dialog']) && Object.values(lib.assets).every((a: any) => fs.existsSync(path.join(repo, a.dir, `${a.default}.json`))));
  const head = text('libs/windows/index.ts').slice(0, 6000);
  check('the top of index.ts says what the library exports and how a page uses it', head.includes('WHAT IT EXPORTS') && head.includes('HOW A PAGE USES IT') && head.includes('createWindows(') && head.includes('registerWindowCommands('));
  const src = text('libs/windows/index.ts');
  check('it has no window engine and no title bar of its own: it uses the framework\'s', src.includes("from '../../core/engines/windows'") && src.includes("from '../../core/desktop-titlebar'") && !/class\s+\w*WindowManager/.test(src) && (src.match(/drawTitleBar\(/g) ?? []).length === 1);
  check('it keeps nothing in the browser', !/localStorage|sessionStorage|indexedDB|document\.cookie/.test(src));
  const css = text('libs/windows/windows.css');
  check('inside, an app follows the width of its window: the body is a container', /\.axf-windows-body\s*\{[^}]*container-type:\s*inline-size;[^}]*container-name:\s*axf-window/.test(css));
  check('the stylesheet sets no colour, size or font of its own', !/#[0-9a-f]{3,8}\b|\brgba?\(|\b\d+(?:\.\d+)?(?:px|rem|em)\b/i.test(css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/999px/g, '')));
}

/* ------------------------------------------------------------------ a page with a desktop on it */

const TIMER_BAR: TitleBarManifest = {
  left: ['logo-name', { kind: 'title', id: 'title', value: 'Tea' }],
  middle: [{ kind: 'count', id: 'running', label: 'Running', value: 0 }],
  right: [{ kind: 'menu', id: 'laps', label: 'Laps', items: [{ id: 'lap-1', label: 'Lap 1' }] }, { kind: 'search', id: 'find', label: 'Find a timer', command: 'timer.find' }, 'gear'],
};
const NOTES_BAR: TitleBarManifest = { left: ['logo-name'], right: [{ kind: 'badge', id: 'state', label: 'State', value: 'Saved', tone: 'success' }, 'clock'] };
const DOCK = 64;
interface Page { doc: FDoc; view: FView; host: FNode; under: FNode; pressed: string[]; windows: Windows; events: WindowsEvent[]; ran: Array<{ command: string; args: Record<string, unknown>; from: unknown }>; menus: Array<{ id: string; items(): TitleBarMenuItem[]; closed(): void; anchor: FNode }>; places: Map<string, WindowPlace>; now: { at: number } }
function page(width: number, height: number, more: Partial<WindowsOptions> & { places?: Map<string, WindowPlace>; person?: string } = {}): Page {
  const doc = new FDoc();
  const view = new FView(width, height);
  const host = doc.createElement('div');
  // something of the page behind the windows: a button a finger could land on
  const under = doc.createElement('button');
  const pressed: string[] = [];
  under.addEventListener('click', () => pressed.push('under'));
  for (const t of ['pointerdown', 'pointermove', 'pointerup']) under.addEventListener(t, () => pressed.push(`under:${t}`));
  doc.body.append(under, host);
  const places = more.places ?? new Map<string, WindowPlace>();
  const p: Page = { doc, view, host, under, pressed, windows: null as unknown as Windows, events: [], ran: [], menus: [], places, now: { at: 1000 } };
  const { places: _p, ...rest } = more;
  void _p;
  p.windows = createWindows({
    doc, view, host,
    area: () => ({ x: 0, y: 0, width: view.innerWidth, height: view.innerHeight - DOCK }),
    person: more.person ?? 'brett',
    places: { get: (k) => places.get(k), set: (k, v) => { places.set(k, v); } },
    run: (command, args, from) => { p.ran.push({ command, args, from }); },
    handlers: { menu: (m) => { p.menus.push({ id: m.id, items: m.items, closed: m.closed, anchor: m.anchor as FNode }); }, icon: (name) => { const n = doc.createElement('span'); n.className = 'fx-icon'; n.setAttribute('data-icon', name); return n; } },
    clock: () => p.now.at,
    onChange: (e) => { p.events.push(e); },
    ...rest,
  });
  return p;
}
const TIMER = { id: 'timer', name: 'Timer', icon: 'clock', titleBar: TIMER_BAR, window: { minSize: { w: 320, h: 240 } } };
const NOTES = { id: 'notes', name: 'Notes', icon: 'file', titleBar: NOTES_BAR };
const PHOTOS = { id: 'photos', name: 'Photos', icon: 'image' };
const rectOf = (n: FNode): Rect => ({ x: parseInt(n.style.props.get('left') ?? '0', 10), y: parseInt(n.style.props.get('top') ?? '0', 10), width: parseInt(n.style.props.get('width') ?? '0', 10), height: parseInt(n.style.props.get('height') ?? '0', 10) });
const z = (n: FNode) => Number(n.style.props.get('z-index') ?? 0);
const piece = (bar: WinNode, id: string) => (bar as FNode).find('data-axf-titlebar-piece', id);
const button = (bar: WinNode, id: string) => (bar as FNode).find('data-axf-window-button', id);
const inside = (r: Rect, a: Rect) => r.x >= a.x && r.y >= a.y && r.x + r.width <= a.x + a.width && r.y + r.height <= a.y + a.height;
const POINTERS = [{ type: 'mouse', id: 1 }, { type: 'touch', id: 7 }] as const;
const SCREENS = [{ name: 'a phone', width: 390, height: 844 }, { name: 'a wide screen', width: 1920, height: 1080 }] as const;
/** A press that goes somewhere: down on `on`, along the way in steps, up. Answers the events that were sent. */
function drag(p: Page, on: FNode, from: { x: number; y: number }, by: { x: number; y: number }, pointer: { type: string; id: number }) {
  const init = { pointerId: pointer.id, pointerType: pointer.type, button: 0, isPrimary: true };
  const down = p.doc.send(on, 'pointerdown', { ...init, clientX: from.x, clientY: from.y });
  const moves: Sent[] = [];
  for (let i = 1; i <= 4; i++) moves.push(p.doc.send(p.under, 'pointermove', { ...init, clientX: from.x + (by.x * i) / 4, clientY: from.y + (by.y * i) / 4 }));
  const during = { moving: p.doc.documentElement.attrs.has('data-axf-windows-moving'), held: p.doc.captures.get(pointer.id) };
  const up = p.doc.send(p.under, 'pointerup', { ...init, clientX: from.x + by.x, clientY: from.y + by.y });
  return { down, moves, up, during };
}
const tap = (p: Page, on: FNode, at: { x: number; y: number }, pointer: { type: string; id: number }) => {
  const init = { pointerId: pointer.id, pointerType: pointer.type, button: 0, isPrimary: true, clientX: at.x, clientY: at.y };
  p.doc.send(on, 'pointerdown', init); p.doc.send(on, 'pointerup', init);
};

/* ------------------------------------------------------------------ a window opens floating, on a phone too */

for (const s of SCREENS) {
  const p = page(s.width, s.height);
  const area = { x: 0, y: 0, width: s.width, height: s.height - DOCK };
  const w = p.windows.open({ id: 'timer', app: TIMER });
  const r = w.state().rect;
  check(`[${s.name}] a window opens floating, at a size that fits the screen, with the desktop showing on every side`, inside(r, area) && r.x > 0 && r.y > 0 && r.x + r.width < area.width && r.y + r.height < area.height && !w.state().fullScreen, r);
  check(`[${s.name}] …and is drawn where the engine put it`, same(rectOf(w.node as FNode), r) && same(rectOf((p.host as FNode).find('data-axf-window-grips', 'timer')!), r));
  check(`[${s.name}] its frame is the window-frame asset, its bar the one shared title bar piece`, w.node.getAttribute('data-axf-asset') === 'window-frame:default' && w.bar.getAttribute('data-axf-titlebar') === 'timer' && (w.node as FNode).kids[0] === w.bar && (w.node as FNode).kids[1] === w.body);
  check(`[${s.name}] Close, Minimize and Maximize are all there (Maximize on a phone too)`, !!button(w.bar, 'close') && !!button(w.bar, 'minimize') && !!button(w.bar, 'maximize'));
  check(`[${s.name}] it can be resized from every edge and corner`, same((p.host as FNode).findAll('data-axf-window-edge').map((n) => n.attrs.get('data-axf-window-edge')).sort(), ['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']));
  check(`[${s.name}] what is inside is the app's: its body is empty until the app draws in it, and says how wide the window is`, (w.body as FNode).kids.length === 0 && w.body.getAttribute('data-axf-window-width') === (r.width < 600 ? 'phone' : 'tablet'));
  const again = p.windows.open({ id: 'timer', app: TIMER });
  check(`[${s.name}] opening it again brings the same window to the top, never a second frame`, again === w && p.windows.list().length === 1);
}

/* ------------------------------------------------------------------ live values, with a menu open; two apps */

{
  const p = page(1440, 900);
  const w = p.windows.open({ id: 'timer', app: TIMER, host: { gear: { command: 'amberx.settings.show', args: { owner: 'timer' } } } });
  const n = p.windows.open({ id: 'notes', app: NOTES });
  const laps = piece(w.bar, 'laps')!;
  const running = piece(w.bar, 'running')!;
  const title = piece(w.bar, 'title')!;
  p.doc.send(laps, 'click');
  check('a press on a menu of the title bar opens it with the page\'s own menu', p.menus.length === 1 && p.menus[0]!.id === 'laps' && laps.getAttribute('aria-expanded') === 'true' && same(p.menus[0]!.items().map((i) => i.id), ['lap-1']));
  const search = (piece(w.bar, 'find') as FNode).all().find((x) => x.tagName === 'INPUT')!;
  search.focus(); search.value = 'te';
  p.doc.send(search, 'input');
  w.values({ running: 3, title: 'Green tea', laps: { items: [{ id: 'lap-1', label: 'Lap 1' }, { id: 'lap-2', label: 'Lap 2' }] } });
  check('a live value changes in the title bar while the menu is open…', running.textContent === '3' && title.textContent === 'Green tea');
  check('…and the menu stays open: its button is the same node, still open, and nothing opened it again', piece(w.bar, 'laps') === laps && laps.getAttribute('aria-expanded') === 'true' && p.menus.length === 1 && laps.isConnected);
  check('…the open menu reads what changed', same(p.menus[0]!.items().map((i) => i.id), ['lap-1', 'lap-2']));
  check('…and the cursor stays in the search box with what was typed', p.doc.activeElement === search && search.value === 'te' && search.isConnected);
  check('the window\'s name for a screen reader follows the changing title', w.node.getAttribute('aria-label') === 'Timer: Green tea' || String(w.node.getAttribute('aria-label')).includes('Green tea'), w.node.getAttribute('aria-label'));
  for (let i = 4; i < 40; i++) w.values({ running: i });
  check('forty values later nothing of the bar was made again', piece(w.bar, 'running') === running && running.textContent === '39' && laps.getAttribute('aria-expanded') === 'true' && p.doc.activeElement === search);
  p.menus[0]!.closed();
  check('the menu closes when the page says so', laps.getAttribute('aria-expanded') === 'false');

  const ids = (bar: WinNode) => (bar as FNode).findAll('data-axf-titlebar-piece').map((x) => x.attrs.get('data-axf-titlebar-piece'));
  check('two apps show different things, each in the same frame', !same(ids(w.bar), ids(n.bar)) && ids(w.bar).includes('running') && ids(n.bar).includes('state') && !ids(n.bar).includes('running')
    && w.node.getAttribute('data-axf-asset') === n.node.getAttribute('data-axf-asset'), [ids(w.bar), ids(n.bar)]);
  check('a status is a word as well as a colour', piece(n.bar, 'state')!.textContent === 'Saved' && piece(n.bar, 'state')!.getAttribute('data-tone') === 'success');
  n.values({ state: { text: 'Saving', tone: 'warning' } });
  check('…and changes by itself in the other app, the first one untouched', piece(n.bar, 'state')!.textContent === 'Saving' && running.textContent === '39');
  p.doc.send(piece(w.bar, 'settings') ?? piece(w.bar, 'gear')!, 'click');
  check('the gear runs what the page said, through the page', p.ran.length === 1 && p.ran[0]!.command === 'amberx.settings.show' && same(p.ran[0]!.from, { id: 'gear', window: 'timer' }), p.ran);

  // the window's own buttons are never pushed off or covered, however narrow the window gets
  for (const width of [WINDOW_MIN_SIZE.w, 320, 480, 900]) {
    w.resizeTo(width, 300);
    const r = w.state().rect;
    const lights = ['close', 'minimize', 'maximize'].map((b) => button(w.bar, b)).filter(Boolean);
    check(`at ${r.width}px wide the window's own buttons are all still on the bar`, lights.length === 3 && lights.every((b) => b!.isConnected));
  }
  w.resizeTo(320, 300);
  check('on a narrow window what does not fit goes into the More menu, by priority; the app\'s name stays', !!piece(w.bar, 'more') && !!piece(w.bar, 'logo-name') && (w.bar as FNode).findAll('data-axf-titlebar-piece').length < 7);
  w.resizeTo(1200, 600);
  check('…and comes back when the window is wide again', !piece(w.bar, 'more') && !!piece(w.bar, 'running') && !!piece(w.bar, 'find'));
}

/* ------------------------------------------------------------------ dialogs */

{
  const p = page(1440, 900, { assets: { dialog: (id) => (id === 'side-drawer' ? { variant: 'drawer', width: 420, backdrop: 'blur', animation: 'slide', header: 'filled', closeOnBackdrop: false } : null) } });
  const w = p.windows.open({ id: 'timer', app: { ...TIMER, dialog: 'side-drawer' } });
  const opener = p.doc.createElement('button');
  w.body.append(opener);
  opener.focus();
  const closes: Array<[DialogCloseHow, string | undefined]> = [];
  const field = p.doc.createElement('input');
  const openIt = (more: Record<string, unknown> = {}) => p.windows.dialog({
    id: 'rename', title: 'Rename', text: 'A name for this timer', owner: 'timer', content: (body) => { body.append(field); },
    buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'save', label: 'Save', kind: 'primary', command: 'timer.rename', args: { id: 1 } }],
    onClose: (how, b) => { closes.push([how, b]); }, ...more,
  });
  let d = openIt();
  const box = d.box as FNode;
  check('a dialog opens over the screen: a dialog for a screen reader, with its title, what the app shows and the buttons row', d.open && box.getAttribute('role') === 'dialog' && box.getAttribute('aria-modal') === 'true' && box.getAttribute('aria-label') === 'Rename'
    && (d.body as FNode).kids[0] === field && same(box.findAll('data-axf-dialog-button').map((b) => [b.attrs.get('data-axf-dialog-button'), b.textContent, b.className]), [['cancel', 'Cancel', 'fx-btn'], ['save', 'Save', 'fx-btn fx-btn--primary']]) && same(p.windows.dialogs(), ['rename']));
  check('it is drawn with the dialog asset its app names, through the dialog engine', box.getAttribute('data-axf-asset') === 'dialog:side-drawer' && d.node.getAttribute('data-fx-dialog') === 'drawer' && d.node.getAttribute('data-fx-dialog-header') === 'filled');
  check('it takes the keyboard: its first field', p.doc.activeElement === field);
  field.value = 'Oolong';
  // the page behind it updates: the window's live values, the window list, and the dialog's own title and buttons
  for (let i = 0; i < 10; i++) w.values({ running: i, title: `Tea ${i}` });
  p.windows.open({ id: 'notes', app: NOTES });
  d.update({ title: 'Rename the timer', buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'save', label: 'Save it', kind: 'primary', command: 'timer.rename', args: { id: 1 } }] });
  check('the page behind it updates and the dialog keeps what was typed, and the cursor', field.value === 'Oolong' && field.isConnected && (d.body as FNode).kids[0] === field && p.doc.activeElement === field && same(p.windows.dialogs(), ['rename']));
  check('…its title and its buttons were brought up to date in place', box.getAttribute('aria-label') === 'Rename the timer' && box.find('data-axf-dialog-button', 'save')!.textContent === 'Save it');
  check('asked for again while it is open, it is the same dialog, not a second one', openIt({ title: 'Rename the timer' }) === d && same(p.windows.dialogs(), ['rename']) && field.value === 'Oolong' && p.doc.activeElement === field);
  // the keyboard stays inside it
  const last = box.find('data-axf-dialog-button', 'save')!;
  last.focus();
  const tabbed = p.doc.send(last, 'keydown', { key: 'Tab' });
  check('Tab on its last button goes round to its first, never to the page behind', tabbed.prevented && box.contains(p.doc.activeElement) && p.doc.activeElement !== last);
  // Escape
  const esc = p.doc.send(field, 'keydown', { key: 'Escape' });
  check('Escape closes it', !d.open && same(p.windows.dialogs(), []) && !box.isConnected && esc.prevented && same(closes.pop(), ['escape', undefined]));
  check('…and he is back where he was: the keyboard is on what had it', p.doc.activeElement === opener);
  // Back
  d = openIt();
  check('Back closes it, and answers that it did', p.windows.back() === true && !d.open && same(closes.pop(), ['back', undefined]) && p.doc.activeElement === opener);
  check('…Back with nothing to close answers no, so the page does what Back does next', p.windows.back() === false);
  // a press beside it: this app's dialog asset says no
  d = openIt();
  p.doc.send((d.node as FNode).kids[0]!, 'click');
  check('a press beside it does not close a dialog whose asset says so', d.open);
  p.doc.send((d.box as FNode).find('data-axf-dialog-close')!, 'click');
  check('its Close button closes it', !d.open && same(closes.pop(), ['close', undefined]));
  // the default asset: a press beside it closes it
  const plain = p.windows.dialog({ id: 'about', title: 'About', owner: 'notes' });
  check('a dialog of an app that names none is drawn with the default dialog asset', plain.box.getAttribute('data-axf-asset') === 'dialog:default' && plain.node.getAttribute('data-fx-dialog') === DIALOG_DEFAULT.variant && plain.node.getAttribute('data-fx-backdrop') === DIALOG_DEFAULT.backdrop);
  check('…with nothing to type in, its Close has the keyboard', p.doc.activeElement === (plain.box as FNode).find('data-axf-dialog-close'));
  p.doc.send((plain.box as FNode).kids[1]!, 'click');
  check('a press inside it is its own', plain.open);
  p.doc.send((plain.node as FNode).kids[0]!, 'click');
  check('a press beside it closes it', !plain.open);
  // a button: it closes, then runs its command through the page
  d = openIt();
  p.ran.length = 0;
  p.doc.send((d.box as FNode).find('data-axf-dialog-button', 'save')!, 'click');
  check('a button of the row closes it and runs its command', !d.open && same(closes.pop(), ['button', 'save']) && p.ran.length === 1 && p.ran[0]!.command === 'timer.rename' && same(p.ran[0]!.from, { id: 'save', dialog: 'rename', window: 'timer' }));
  // something not saved: the app says no
  const keep = p.windows.dialog({ id: 'unsaved', title: 'Not saved', onClose: () => false });
  p.doc.send(keep.box as FNode, 'keydown', { key: 'Escape' });
  check('an app can keep its dialog open (something is not saved)', keep.open && p.windows.back() === true && keep.open);
  // closing a window takes its dialogs with it
  d = openIt();
  w.close();
  check('closing a window closes the dialogs that belong to it', !d.open && !p.windows.get('timer'));
}

/* ------------------------------------------------------------------ open, drag, resize, full screen and back: mouse and touch, phone and wide */

for (const s of SCREENS) for (const pointer of POINTERS) {
  const tag = `[${s.name}, ${pointer.type}]`;
  const p = page(s.width, s.height);
  const screen = { x: 0, y: 0, width: s.width, height: s.height };
  const area = { ...screen, height: s.height - DOCK };
  const w = p.windows.open({ id: 'timer', app: TIMER });
  const inner = p.doc.createElement('button');
  let innerPressed = 0;
  inner.addEventListener('click', () => { innerPressed += 1; });
  w.body.append(inner);
  const bar = w.bar as FNode;
  const start = w.state().rect;

  /* drag */
  const by = { x: -6, y: 30 };
  const grab = { x: start.x + start.width / 2, y: start.y + 10 };
  p.pressed.length = 0;
  const d = drag(p, bar, grab, by, pointer);
  const moved = w.state().rect;
  check(`${tag} a drag by the title bar moves the window with the pointer`, moved.x === start.x + by.x && moved.y === start.y + by.y && moved.width === start.width && moved.height === start.height && same(rectOf(w.node as FNode), moved), [start, moved]);
  check(`${tag} …it never selects text: the press is taken (no selection starts) and the page is marked while it moves`, d.down.prevented && d.during.moving && !p.doc.documentElement.attrs.has('data-axf-windows-moving') && d.moves.slice(1).every((m) => m.prevented));
  check(`${tag} …it never scrolls the page behind: the bar and every edge take the touch themselves`, bar.style.props.get('touch-action') === 'none' && (p.host as FNode).findAll('data-axf-window-edge').every((g) => g.style.props.get('touch-action') === 'none'));
  check(`${tag} …it never presses what is under the finger: the pointer is the bar's until it lifts`, d.during.held === bar && !p.doc.captures.has(pointer.id) && p.pressed.length === 0, p.pressed);
  p.doc.send(inner, 'click');
  check(`${tag} …and the click a drag ends in goes nowhere`, innerPressed === 0);
  p.doc.send(inner, 'pointerdown', { pointerId: pointer.id, pointerType: pointer.type });
  p.doc.send(inner, 'click');
  check(`${tag} …the next real press works`, innerPressed === 1);
  check(`${tag} the bar has the keyboard after a press on it, so the arrows move the window`, p.doc.activeElement === bar);
  check(`${tag} a press that starts on a button of the bar is the button's, never a drag`, (() => { const before = w.state().rect; drag(p, piece(bar, 'laps') ?? button(bar, 'minimize')!, grab, { x: 40, y: 40 }, pointer); return same(w.state().rect, before) || w.state().minimized; })());
  w.restore();
  check(`${tag} the page is told the window moved, and its place is kept for this person and screen size`, p.events.some((e) => e.kind === 'moved' && e.window === 'timer') && same((({ x, y, width, height }) => ({ x, y, width, height }))(p.places.get(windowPlaceKey({ person: 'brett', app: 'timer', screen }))!), moved));
  // a drag far off the screen: the window can never be lost
  drag(p, bar, { x: moved.x + 20, y: moved.y + 10 }, { x: -5000, y: -5000 }, pointer);
  const off = w.state().rect;
  check(`${tag} dragged far off, its title bar is still in reach`, off.y >= area.y && off.x + off.width >= 40 && off.x < area.width, off);
  w.moveTo(start.x, start.y);

  /* resize: every edge and corner */
  for (const edge of ['e', 's', 'se', 'w', 'n', 'nw', 'ne', 'sw']) {
    const before = w.state().rect;
    const grip = (p.host as FNode).find('data-axf-window-edge', edge)!;
    const dx = edge.includes('e') ? 10 : edge.includes('w') ? -10 : 0, dy = edge.includes('s') ? 10 : edge.includes('n') ? -10 : 0;
    const from = { x: edge.includes('w') ? before.x : before.x + before.width, y: edge.includes('n') ? before.y : before.y + before.height };
    const res = drag(p, grip, from, { x: dx, y: dy }, pointer);
    const after = w.state().rect;
    const wider = dx !== 0 ? 10 : 0, taller = dy !== 0 ? 10 : 0;
    check(`${tag} resize from the ${edge} edge: that side follows the pointer, the other side stays`, after.width === before.width + wider && after.height === before.height + taller
      && (edge.includes('w') ? after.x === before.x - 10 : after.x === before.x) && (edge.includes('n') ? after.y === before.y - 10 : after.y === before.y) && res.down.prevented && res.during.held === grip, [before, after]);
    // back to where it was for the next edge
    w.moveTo(before.x, before.y); w.resizeTo(before.width, before.height);
  }
  const grip = (p.host as FNode).find('data-axf-window-edge', 'se')!;
  const b0 = w.state().rect;
  drag(p, grip, { x: b0.x + b0.width, y: b0.y + b0.height }, { x: -3000, y: -3000 }, pointer);
  const small = w.state().rect;
  check(`${tag} it cannot be made smaller than its app's smallest size, so what is in it stays usable`, small.width === Math.min(320, area.width) && small.height === 240, small);
  check(`${tag} …and the bar was brought up to its width while it was resized (its buttons are all there)`, ['close', 'minimize', 'maximize'].every((b) => button(bar, b)?.isConnected));
  w.resizeTo(b0.width, b0.height); w.moveTo(b0.x, b0.y);
  p.doc.send(inner, 'pointerdown', { pointerId: pointer.id, pointerType: pointer.type });

  /* full screen and back */
  const float = w.state().rect;
  p.doc.send(button(bar, 'maximize')!, 'click');
  check(`${tag} the maximize button fills the whole screen, the dock included`, w.state().fullScreen && same(w.state().rect, screen) && same(rectOf(w.node as FNode), screen) && (w.node as FNode).className.includes('is-fullscreen') && p.host.getAttribute('data-axf-windows-full-screen') === '');
  check(`${tag} …the same bar, its buttons still there; nothing to pull at the edges`, ['close', 'minimize', 'maximize'].every((b) => button(bar, b)?.isConnected) && button(bar, 'maximize')!.getAttribute('aria-pressed') === 'true' && (p.host as FNode).find('data-axf-window-grips', 'timer')!.hidden);
  p.doc.send(button(bar, 'maximize')!, 'click');
  check(`${tag} the same button brings it back to the size and place it had`, !w.state().fullScreen && same(w.state().rect, float) && p.host.getAttribute('data-axf-windows-full-screen') === null && !(p.host as FNode).find('data-axf-window-grips', 'timer')!.hidden);
  const at = { x: float.x + float.width / 2, y: float.y + 10 };
  tap(p, bar, at, pointer); p.now.at += 120; tap(p, bar, at, pointer);
  check(`${tag} a double tap on the title bar goes to full screen`, w.state().fullScreen && same(w.state().rect, screen));
  const escape = p.doc.send(w.node as FNode, 'keydown', { key: 'Escape' });
  check(`${tag} Escape brings it back`, !w.state().fullScreen && same(w.state().rect, float) && escape.prevented);
  w.fullScreen(true);
  check(`${tag} Back brings it back`, p.windows.back() === true && !w.state().fullScreen && same(w.state().rect, float));
  p.now.at += 5000; tap(p, bar, at, pointer); p.now.at += 2000; tap(p, bar, at, pointer);
  check(`${tag} two slow taps are two taps, not a double tap`, !w.state().fullScreen);
  w.fullScreen(true);
  drag(p, bar, { x: 200, y: 10 }, { x: 60, y: 60 }, pointer);
  check(`${tag} a window in full screen is not dragged out of it`, w.state().fullScreen && same(w.state().rect, screen));
  w.putBack();
  check(`${tag} full screen is kept with its place`, p.events.some((e) => e.kind === 'full-screen') && p.events.some((e) => e.kind === 'put-back') && p.places.get(windowPlaceKey({ person: 'brett', app: 'timer', screen }))!.fullScreen === false);
}

/* ------------------------------------------------------------------ size and place after a reload */

for (const s of SCREENS) {
  const places = new Map<string, WindowPlace>();
  const first = page(s.width, s.height, { places });
  const a = first.windows.open({ id: 'timer', app: TIMER });
  a.resizeTo(300 + 20, 260); a.moveTo(31, 47);
  const left = a.state().rect;
  const b = first.windows.open({ id: 'notes', app: NOTES });
  const floatB = b.state().rect;
  b.fullScreen(true);
  first.windows.destroy();
  check(`[${s.name}] the page keeps nothing itself: a closed layer leaves nothing behind`, (first.host as FNode).kids.length === 0);
  // the page is loaded again: a new layer, the same places (they were kept on axHub)
  const again = page(s.width, s.height, { places });
  const a2 = again.windows.open({ id: 'timer', app: TIMER });
  check(`[${s.name}] after a reload a window opens at the size and place it had`, same(a2.state().rect, left) && !a2.state().fullScreen, [left, a2.state().rect]);
  const b2 = again.windows.open({ id: 'notes', app: NOTES });
  check(`[${s.name}] …and one left in full screen opens in full screen`, b2.state().fullScreen && same(b2.state().rect, { x: 0, y: 0, width: s.width, height: s.height }));
  b2.putBack();
  check(`[${s.name}] …and goes back to where it floated before`, same(b2.state().rect, floatB), [floatB, b2.state().rect]);
  // another person, another screen size: their own places
  const other = page(s.width, s.height, { places, person: 'angel' });
  check(`[${s.name}] places are per person`, !same(other.windows.open({ id: 'timer', app: TIMER }).state().rect, left));
  const keys = [...places.keys()];
  check(`[${s.name}] …and per app and per screen size`, keys.includes(`brett/timer/${screenClass(s)}`) && keys.includes(`brett/notes/${screenClass(s)}`) && keys.every((k) => k.endsWith(screenClass(s))), keys);
  const off = page(s.width, s.height, { places, settings: () => ({ rememberPlaces: false }) });
  check(`[${s.name}] with the setting off a window opens fresh and nothing is kept`, !same(off.windows.open({ id: 'timer', app: TIMER }).state().rect, left));
}

/* ------------------------------------------------------------------ three windows at once */

for (const s of SCREENS) {
  const p = page(s.width, s.height);
  const area = { x: 0, y: 0, width: s.width, height: s.height - DOCK };
  const a = p.windows.open({ id: 'timer', app: TIMER });
  const b = p.windows.open({ id: 'notes', app: NOTES });
  const c = p.windows.open({ id: 'photos', app: PHOTOS });
  const r = [a, b, c].map((w) => w.state().rect);
  check(`[${s.name}] three windows float over each other, each a little to the side of the last, all in view`, r.every((x) => inside(x, area)) && new Set(r.map((x) => `${x.x},${x.y}`)).size === 3 && r[1]!.x !== r[0]!.x && r[2]!.x !== r[1]!.x, r);
  check(`[${s.name}] the last opened is on top and the only one marked so`, c.state().focused && !a.state().focused && !b.state().focused && z(c.node as FNode) > z(b.node as FNode) && z(b.node as FNode) > z(a.node as FNode)
    && [a, b, c].filter((w) => (w.node as FNode).className.includes('is-focused')).length === 1);
  p.doc.send(a.body as FNode, 'pointerdown', { pointerId: 1, pointerType: 'touch' });
  check(`[${s.name}] a tap on one behind brings it to the front`, a.state().focused && z(a.node as FNode) > z(c.node as FNode) && same(p.windows.list().map((w) => w.id), ['notes', 'photos', 'timer']) && !(c.node as FNode).className.includes('is-focused'));
  a.minimize();
  check(`[${s.name}] minimized, it is put away and the next one is on top`, a.state().minimized && (a.node as FNode).hidden && c.state().focused && !a.state().focused);
  a.restore();
  check(`[${s.name}] …and comes back where it was, on top`, !a.state().minimized && !(a.node as FNode).hidden && a.state().focused && same(a.state().rect, r[0]));
  let asked = 0;
  const d = p.windows.open({ id: 'draft', app: { id: 'draft', name: 'Draft' }, onClose: () => { asked += 1; return asked > 1; } });
  p.doc.send(button(d.bar, 'close')!, 'click');
  check(`[${s.name}] a window with something not saved is asked before it closes, and a Close that was refused is not sent on to the page`, asked === 1 && !!p.windows.get('draft') && p.ran.length === 0);
  p.doc.send(button(d.bar, 'close')!, 'click');
  check(`[${s.name}] Close closes it, its frame is gone, and the one under it is on top`, !p.windows.get('draft') && !(p.host as FNode).find('data-axf-window-key', 'draft') && !(p.host as FNode).find('data-axf-window-grips', 'draft') && p.windows.list().length === 3 && a.state().focused);
}

/* ------------------------------------------------------------------ turning the screen, a smaller screen */

{
  const places = new Map<string, WindowPlace>();
  const p = page(390, 844, { places });
  const a = p.windows.open({ id: 'timer', app: TIMER });
  const b = p.windows.open({ id: 'notes', app: NOTES });
  const c = p.windows.open({ id: 'photos', app: PHOTOS });
  a.moveTo(20, 100);
  c.fullScreen(true);
  const tall = a.state().rect;
  p.view.resizeTo(844, 390);
  const wide = { x: 0, y: 0, width: 844, height: 390 - DOCK };
  check('turning the phone brings every floating window back into view', [a, b].every((w) => inside(w.state().rect, wide)), [a.state().rect, b.state().rect]);
  check('…a window in full screen covers the screen as it is now', c.state().fullScreen && same(c.state().rect, { x: 0, y: 0, width: 844, height: 390 }));
  check('…and its title bar was brought up to the new width', ['close', 'minimize', 'maximize'].every((x) => button(a.bar, x)?.isConnected));
  check('…turning by itself is not a change he made: what was kept for the upright phone is still there', same((({ x, y, width, height }) => ({ x, y, width, height }))(places.get('brett/timer/phone-tall')!), tall) && !places.has('brett/timer/phone-wide'));
  a.moveTo(300, 0);
  const lying = a.state().rect;
  p.view.resizeTo(390, 844);
  check('turned back, the window is where it was left upright', same(a.state().rect, tall), [tall, a.state().rect]);
  p.view.resizeTo(844, 390);
  check('…and on its side again, where it was left on its side: each screen size keeps its own', same(a.state().rect, lying), [lying, a.state().rect]);
  c.putBack();
  check('out of full screen after a turn, the window is back in view', inside(c.state().rect, wide), c.state().rect);
  // a browser made much smaller
  const q = page(1920, 1080);
  const big = q.windows.open({ id: 'timer', app: TIMER });
  big.moveTo(900, 300);
  q.view.resizeTo(700, 500);
  check('a smaller screen brings a window back into view, no smaller than it must be', inside(big.state().rect, { x: 0, y: 0, width: 700, height: 500 - DOCK }) && big.state().rect.width >= 320, big.state().rect);
}

/* ------------------------------------------------------------------ the keyboard */

{
  const p = page(1440, 900);
  const w = p.windows.open({ id: 'timer', app: TIMER });
  const bar = w.bar as FNode;
  const r0 = w.state().rect;
  check('the title bar can be reached by the keyboard', bar.getAttribute('tabindex') === '0' && w.node.getAttribute('tabindex') === '-1');
  const right = p.doc.send(bar, 'keydown', { key: 'ArrowRight' });
  check('an arrow key on it moves the window', w.state().rect.x > r0.x && right.prevented);
  p.doc.send(bar, 'keydown', { key: 'ArrowLeft' });
  const r1 = w.state().rect;
  p.doc.send(bar, 'keydown', { key: 'ArrowDown', shiftKey: true });
  check('Shift and an arrow makes it bigger or smaller', w.state().rect.width > r1.width);
  p.doc.send(bar, 'keydown', { key: 'ArrowUp', shiftKey: true });
  p.doc.send(bar, 'keydown', { key: 'Enter' });
  check('Enter on it goes to full screen, and Enter again comes back', w.state().fullScreen);
  p.doc.send(bar, 'keydown', { key: 'Enter' });
  check('…back', !w.state().fullScreen);
  const input = (piece(bar, 'find') as FNode).all().find((x) => x.tagName === 'INPUT')!;
  const before = w.state().rect;
  p.doc.send(input, 'keydown', { key: 'ArrowRight' });
  check('an arrow typed in the bar\'s search box is the box\'s, not a move', same(w.state().rect, before));
}

/* ------------------------------------------------------------------ commands: what a tap, a menu and voice run */

{
  const p = page(1440, 900);
  const w = p.windows.open({ id: 'timer', app: TIMER });
  p.windows.open({ id: 'notes', app: NOTES });
  const registered = new Map<string, (args?: Record<string, unknown>) => { ok: boolean; window?: string; message?: string }>();
  registerWindowCommands((spec, run) => { registered.set(spec.id, run); }, p.windows);
  const want = ['close', 'minimize', 'maximize', 'show', 'bigger', 'smaller', 'left', 'right', 'up', 'down', 'fullscreen', 'back'].map((x) => `amberx.window.${x}`);
  check('every window command is registered, each with an address and spoken phrases', same([...registered.keys()], want) && WINDOW_COMMANDS.every((c) => c.address.includes('/function:window-') && c.phrases.length > 0 && c.label) && same(p.windows.commands().map((c) => c.id), want));
  const said = (phrase: string) => WINDOW_COMMANDS.find((c) => c.phrases.includes(phrase))?.id;
  check('voice: "make * bigger", "make * smaller", "move * left", "move * right", "full screen *", "put * back" each name one', same(['make * bigger', 'make * smaller', 'move * left', 'move * right', 'full screen *', 'put * back'].map(said),
    ['amberx.window.bigger', 'amberx.window.smaller', 'amberx.window.left', 'amberx.window.right', 'amberx.window.fullscreen', 'amberx.window.back']));
  const r0 = w.state().rect;
  check('"make timer bigger" makes it bigger, by its name', registered.get(said('make * bigger')!)!({ app: 'Timer' }).ok && w.state().rect.width > r0.width && w.state().rect.height > r0.height);
  const r1 = w.state().rect;
  registered.get(said('make * smaller')!)!({ app: 'timer' });
  check('"make timer smaller" makes it smaller', w.state().rect.width < r1.width);
  const r2 = w.state().rect;
  registered.get(said('move * left')!)!({ window: 'timer' });
  check('"move timer left" moves it left, never off the screen', w.state().rect.x < r2.x && w.state().rect.x >= 0);
  const r3 = w.state().rect;
  registered.get(said('move * right')!)!({ window: 'timer' });
  check('"move timer right" moves it right', w.state().rect.x > r3.x);
  const float = w.state().rect;
  registered.get(said('full screen *')!)!({ window: 'timer' });
  check('"full screen timer" fills the screen', w.state().fullScreen);
  registered.get(said('put * back')!)!({ window: 'timer' });
  check('"put timer back" puts it back where it was', !w.state().fullScreen && same(w.state().rect, float));
  check('a command with no window named goes to the one on top', p.windows.run('amberx.window.minimize').window === 'timer' && w.state().minimized);
  check('a window that is not open says so, and nothing breaks', p.windows.run('amberx.window.bigger', { app: 'nothing' }).ok === false && p.windows.run('timer.start').ok === false);
  check('close by voice closes it', p.windows.run('amberx.window.close', { app: 'notes' }).ok && !p.windows.get('notes'));
}

/* ------------------------------------------------------------------ the frame asset: an app's own frame, settings */

{
  const p = page(1440, 900, { assets: { windowFrame: (id) => (id === 'fixed' ? { ...WINDOW_FRAME_DEFAULT, buttons: ['close', 'maximize'], resize: 'none', move: false, doubleTap: 'none', remember: false } : null) }, settings: () => ({ doubleTapFullScreen: false }) });
  const fixed = p.windows.open({ id: 'tool', app: { id: 'tool', name: 'Tool', window: { frame: 'fixed' } } });
  const r = fixed.state().rect;
  drag(p, fixed.bar as FNode, { x: r.x + 100, y: r.y + 10 }, { x: 50, y: 50 }, POINTERS[0]);
  check('a frame asset that says so: no minimize, no resize, no move, nothing kept', fixed.node.getAttribute('data-axf-asset') === 'window-frame:fixed' && button(fixed.bar, 'minimize')!.hidden && !button(fixed.bar, 'maximize')!.hidden && !button(fixed.bar, 'close')!.hidden && (p.host as FNode).find('data-axf-window-grips', 'tool')!.hidden && same(fixed.state().rect, r) && p.places.size === 0);
  const w = p.windows.open({ id: 'timer', app: TIMER });
  const at = { x: w.state().rect.x + 200, y: w.state().rect.y + 10 };
  tap(p, w.bar as FNode, at, POINTERS[1]); p.now.at += 100; tap(p, w.bar as FNode, at, POINTERS[1]);
  check('with the double tap setting off, a double tap does nothing; the button still goes to full screen', !w.state().fullScreen && (p.doc.send(button(w.bar, 'maximize')!, 'click'), w.state().fullScreen));
  check('the layer says what it is, for the stylesheet and the check', p.host.getAttribute('data-axf-windows') === WINDOW_FRAME_CONTRACT);
  // a press whose end never comes (the phone took the finger away for a gesture of its own)
  w.putBack();
  const bar = w.bar as FNode, r0 = w.state().rect;
  const lost = { pointerId: 3, pointerType: 'touch', button: 0, isPrimary: true };
  p.doc.send(bar, 'pointerdown', { ...lost, clientX: r0.x + 200, clientY: r0.y + 10 });
  p.doc.send(bar, 'pointermove', { ...lost, clientX: r0.x + 200, clientY: r0.y + 60 });
  p.doc.send(bar, 'lostpointercapture', lost);
  check('a drag whose finger is taken away ends there: the page is no longer marked as moving, and the window stays where it got to', !p.doc.documentElement.attrs.has('data-axf-windows-moving') && w.state().rect.y === r0.y + 50);
  p.doc.send(bar, 'pointermove', { ...lost, clientX: r0.x + 200, clientY: r0.y + 300 });
  check('…and a move that comes after it moves nothing', w.state().rect.y === r0.y + 50);
}

/* ------------------------------------------------------------------ the check: no app draws its own frame */

{
  const { windowFrameFindings, WINDOW_FRAME_DIRS } = await import(path.join(fw, 'spec', 'check-window-frame.mjs'));
  const today = WINDOW_FRAME_DIRS.map((d: string) => windowFrameFindings(d));
  check('the check passes the apps and plugins on the new desktop today', today.every((r: any) => r.findings.length === 0) && today.reduce((n: number, r: any) => n + r.plugins.length, 0) >= 8, today.flatMap((r: any) => r.findings));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'axf-window-frame-'));
  try {
    const put = (rel: string, body: string) => { const f = path.join(tmp, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
    put('good/plugin.json', JSON.stringify({ id: 'good', titleBar: { left: ['logo-name'], asset: 'default' }, dialog: 'default', window: { minSize: { w: 320, h: 240 } } }));
    put('good/screen.ts', "// a page@1 screen: its dialog is data, and a comment may say fx-window or role=\"dialog\"\nexport const screen = () => ({ blocks: [], dialog: { id: 'rename', title: 'Rename', blocks: [] } });\n");
    put('good/good.test.ts', "document.querySelector('.fx-dialog');\n");
    put('own-window/plugin.json', JSON.stringify({ id: 'own-window' }));
    put('own-window/screen.ts', "export const draw = (el: any) => el('section', 'fx-window', {}, el('header', 'fx-window__title', {}, el('button', 'amberx-light amberx-light--close')));\n");
    put('own-dialog/plugin.json', JSON.stringify({ id: 'own-dialog' }));
    put('own-dialog/screen.ts', "export const ask = (el: any) => el('div', 'my-box', { role: 'dialog', 'aria-modal': 'true' });\n");
    put('own-dialog/styles.css', ".fx-backdrop { inset: 0; }\n");
    put('native-dialog/plugin.json', JSON.stringify({ id: 'native-dialog' }));
    put('native-dialog/screen.ts', "export const ask = () => { const d = document.createElement('dialog'); d.showModal(); };\n");
    put('own-layer/plugin.json', JSON.stringify({ id: 'own-layer' }));
    put('own-layer/screen.ts', "import { WindowManager } from 'x';\nexport const wm = new WindowManager('mine');\n");
    put('missing-asset/plugin.json', JSON.stringify({ id: 'missing-asset', dialog: 'no-such-dialog', titleBar: { asset: 'no-such-bar' } }));
    const r = windowFrameFindings(tmp, { root: tmp });
    const by = (plugin: string) => r.findings.filter((f: any) => f.plugin === plugin);
    check('the check fails a plugin that draws its own window frame and title bar, named by file and line', by('own-window').length >= 2 && by('own-window').every((f: any) => f.file === 'own-window/screen.ts' && f.line === 1 && f.fix.includes('framework/libs/windows')) && by('own-window').some((f: any) => f.rule === 'window-class') && by('own-window').some((f: any) => f.rule === 'titlebar-class'), by('own-window'));
    check('…one that makes a dialog by hand, in its code or its stylesheet', by('own-dialog').some((f: any) => f.rule === 'dialog-role') && by('own-dialog').some((f: any) => f.rule === 'dialog-class' && f.file === 'own-dialog/styles.css'), by('own-dialog'));
    check('…one that uses the browser\'s own dialog', by('native-dialog').some((f: any) => f.rule === 'dialog-element'), by('native-dialog'));
    check('…one that makes a window layer of its own', by('own-layer').some((f: any) => f.rule === 'engine' && f.line === 2), by('own-layer'));
    check('…and one whose manifest names a frame asset the framework does not have', by('missing-asset').length === 2 && by('missing-asset').every((f: any) => f.rule === 'asset'), by('missing-asset'));
    check('…and passes one that only says what it wants (a comment or a test that names a frame is not one)', by('good').length === 0 && r.plugins.length === 6, by('good'));
    const cp = await import('node:' + 'child_process');
    const run = (args: string[], cwd: string) => cp.spawnSync(proc.execPath, [path.join(fw, 'spec', 'check-window-frame.mjs'), ...args], { cwd, encoding: 'utf8' });
    const bad = run(['--dir', '.'], tmp);
    check('run as CI runs it, it exits 1 and names each one in plain words', bad.status === 1 && bad.stderr.includes('own-window/screen.ts:1') && bad.stderr.includes('No app draws its own frame'), bad.stderr.slice(0, 400));
    const good = run([], repo);
    check('…and exits 0 on the repo as it is', good.status === 0 && good.stdout.includes('none draws'), good.stderr.slice(0, 400));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/* ------------------------------------------------------------------ in a real browser */

await walk();

console.log(`lib-windows: ${passed} passed, ${failed} failed`);
if (failed) proc.exit(1);

async function walk() {
  const must = argv.includes('--must-walk');
  const shotsAt = argv.includes('--shots') ? path.resolve(argv[argv.indexOf('--shots') + 1] ?? 'windows-shots') : '';
  const mod = await import('node:' + 'module');
  const http = await import('node:' + 'http');
  const require = mod.createRequire(import.meta.url);
  const firstOf = (names: Array<string | undefined>, ok: (m: any) => boolean) => { for (const n of names) { if (!n) continue; try { const m = require(n); if (ok(m)) return m; } catch { /* the next one */ } } return null; };
  const pw = firstOf([proc.env.AXF_PLAYWRIGHT, 'playwright-core', 'playwright', '/root/expense-tracker/node_modules/playwright-core'], (m) => !!m?.chromium);
  const esbuild = firstOf([proc.env.AXF_ESBUILD, 'esbuild', '/root/expense-tracker/node_modules/esbuild'], (m) => typeof m?.build === 'function');
  if (!pw || !esbuild) {
    console.log(`- lib-windows: the real-browser walk was skipped: no ${!pw ? 'Playwright' : 'esbuild'} here (set AXF_PLAYWRIGHT to a playwright-core folder${!esbuild ? ' and AXF_ESBUILD to an esbuild one' : ''})`);
    if (must) check('the real-browser walk ran', false, 'asked for with --must-walk');
    return;
  }
  const look = await import(path.join(fw, 'core', 'amberx-look.ts'));
  const byRef = new Map<string, any>();
  for (const type of look.LOOK_ASSET_TYPES as string[]) {
    const dir = path.join(fw, 'assets', type);
    if (!fs.existsSync(dir)) continue;
    for (const n of fs.readdirSync(dir)) if (n.endsWith('.json')) { const a = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); if (a?.type === type && a.data) byRef.set(`${type}/${a.id}`, a); }
  }
  const lookOf = (mode: 'light' | 'dark') => look.previewLook((t: string, id: string) => byRef.get(`${t}/${id}`) ?? null, proc.env.AXF_DEMO_SKIN || look.STARTER_SKIN, mode);
  // the library as a page gets it: one module, bundled from index.ts
  const built = await esbuild.build({
    stdin: { contents: PAGE_SCRIPT, resolveDir: here, loader: 'ts', sourcefile: 'windows-walk.ts' },
    bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent', loader: { '.json': 'json' },
  });
  const script: string = built.outputFiles[0].text;
  const saved: Record<string, unknown> = {};
  const html = (mode: 'light' | 'dark') => {
    const attrs = Object.entries(lookOf(mode).attrs as Record<string, string>).map(([k, v]) => ` ${k}="${String(v).replace(/"/g, '&quot;')}"`).join('');
    return `<!doctype html><html lang="en"${attrs}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>Windows and dialogs</title>
<link rel="stylesheet" href="/axf.css"><link rel="stylesheet" href="/look.css?mode=${mode}"><link rel="stylesheet" href="/windows.css"><link rel="stylesheet" href="/page.css"></head>
<body><main id="behind"><h1>The desktop behind</h1><button id="under" class="fx-btn" type="button">Under the finger</button>${Array.from({ length: 60 }, (_, i) => `<p class="fx-text">Line ${i + 1} of the page behind the windows, with words that could be selected.</p>`).join('')}</main>
<div id="windows"></div><footer id="dock" class="fx-text">Dock</footer><script type="module" src="/walk.mjs"></script></body></html>`;
  };
  // the test page's own layout only (tokens of the look; nothing of the frame is restyled)
  const pageCss = `body { margin: 0; background: var(--fx-bg); color: var(--fx-text); font-family: var(--fx-font); font-size: var(--fx-font-size); }
#behind { padding: var(--fx-dens-gap-3xl); }
#dock { position: fixed; left: 0; right: 0; bottom: 0; height: calc(var(--fx-size-button-height) * 2); display: flex; align-items: center; justify-content: center; background: var(--fx-surface2); border-top: var(--fx-border-w) solid var(--fx-border); z-index: 55; }
.walk-app { padding: var(--fx-dens-gap-2xl); display: flex; flex-direction: column; gap: var(--fx-dens-gap-lg); }
.walk-menu { position: fixed; z-index: 90; display: flex; flex-direction: column; padding: var(--fx-dens-gap-sm); background: var(--fx-surface); border: var(--fx-border-w) solid var(--fx-border); border-radius: var(--fx-radius-md); box-shadow: var(--fx-shadow-lg); }
@container axf-window (max-width: 420px) { .walk-app [data-wide-only] { display: none; } }`;
  const server = http.createServer((req: any, res: any) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const send = (type: string, body: string) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
    const mode = u.searchParams.get('mode') === 'dark' ? 'dark' : 'light';
    if (u.pathname === '/') return send('text/html', html(mode));
    if (u.pathname === '/walk.mjs') return send('text/javascript', script);
    if (u.pathname === '/axf.css') return send('text/css', text('ui/axf.css'));
    if (u.pathname === '/windows.css') return send('text/css', text('libs/windows/windows.css'));
    if (u.pathname === '/page.css') return send('text/css', pageCss);
    if (u.pathname === '/look.css') return send('text/css', look.lookCss(lookOf(mode)));
    // where the page keeps its places (axHub, in the real thing)
    if (u.pathname === '/places' && req.method === 'POST') { let body = ''; req.on('data', (c: unknown) => { body += String(c); }); req.on('end', () => { try { const { key, place } = JSON.parse(body); saved[key] = place; } catch { /* not a place */ } send('application/json', '{}'); }); return; }
    if (u.pathname === '/places') return send('application/json', JSON.stringify(saved));
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await pw.chromium.launch();
  if (shotsAt) fs.mkdirSync(shotsAt, { recursive: true });
  const SIZES = [{ name: 'phone', width: 390, height: 844, touch: true }, { name: 'wide', width: 1920, height: 1080, touch: false }];
  try {
    for (const size of SIZES) for (const mode of ['light', 'dark'] as const) {
      for (const k of Object.keys(saved)) delete saved[k];
      const tag = `[browser, ${size.name}, ${mode}]`;
      const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch, deviceScaleFactor: size.touch ? 2 : 1, colorScheme: mode });
      const pg = await ctx.newPage();
      const errors: string[] = [];
      pg.on('pageerror', (e: unknown) => errors.push(String(e)));
      const cdp = await ctx.newCDPSession(pg);
      const load = async () => { await pg.goto(`${base}/?mode=${mode}`); await pg.waitForFunction(() => (window as any).T?.ready === true); };
      // this walk measures where things end up, so it looks once a move is over (a window grows in, slides to the dock,
      // stretches to full screen: the polish library's moves, proved in framework/libs/polish/windows-polish.test.ts)
      const rested = () => pg.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || !Number.isFinite(Number(a.effect?.getComputedTiming().endTime))));
      const evaluateNow = pg.evaluate.bind(pg);
      pg.evaluate = async (...args: unknown[]) => { await rested(); return evaluateNow(...args); };
      await load();
      const shot = async (name: string) => { if (shotsAt) { await pg.waitForTimeout(250); await pg.screenshot({ path: path.join(shotsAt, `${size.name}-${mode}-${name}.png`) }); } };
      const rect = (id: string): Promise<Rect> => pg.evaluate((k: string) => (window as any).T.windows.get(k).state().rect, id);
      const state = (id: string) => pg.evaluate((k: string) => (window as any).T.windows.get(k).state(), id);
      const drawn = (id: string): Promise<Rect> => pg.evaluate((k: string) => { const r = document.querySelector(`[data-axf-window-key="${k}"]`)!.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }; }, id);
      /** A real drag: the mouse on a wide screen, a finger (real touch events) on a phone. */
      const dragBy = async (from: { x: number; y: number }, by: { x: number; y: number }) => {
        const steps = 6;
        if (size.touch) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] });
          for (let i = 1; i <= steps; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + (by.x * i) / steps, y: from.y + (by.y * i) / steps }] }); await pg.waitForTimeout(16); }
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
          await pg.mouse.move(from.x, from.y); await pg.mouse.down();
          for (let i = 1; i <= steps; i++) await pg.mouse.move(from.x + (by.x * i) / steps, from.y + (by.y * i) / steps);
          await pg.mouse.up();
        }
        await pg.waitForTimeout(60);
      };
      const tapAt = async (at: { x: number; y: number }) => { if (size.touch) await pg.touchscreen.tap(at.x, at.y); else await pg.mouse.click(at.x, at.y); };
      const dock = await pg.evaluate(() => document.getElementById('dock')!.getBoundingClientRect().height);
      const area = { x: 0, y: 0, width: size.width, height: size.height - dock };

      // open: floating, the desktop around it, drawn where the engine says
      const r0 = await rect('timer');
      check(`${tag} a window opens floating with the desktop showing around it, and is drawn there`, inside(r0, area) && r0.x > 0 && r0.y > 0 && r0.x + r0.width < size.width && same(await drawn('timer'), r0) && !(await state('timer')).fullScreen, r0);
      const lights = await pg.evaluate(() => [...document.querySelectorAll('[data-axf-window-key="timer"] [data-axf-window-button]')].map((n) => { const r = n.getBoundingClientRect(); const w = n.closest('[data-axf-window-key]')!.getBoundingClientRect(); return { id: n.getAttribute('data-axf-window-button'), w: r.width, h: r.height, in: r.left >= w.left && r.right <= w.right && r.top >= w.top, top: n.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) }; }));
      check(`${tag} Close, Minimize and Maximize are on the bar, inside the window, nothing over them${size.touch ? ', each a finger\'s size' : ''}`, lights.length === 3 && lights.every((l: any) => l.in && l.top && (!size.touch || (l.w >= 44 && l.h >= 44))), lights);
      await shot('1-open');

      // drag
      await pg.evaluate(() => { scrollTo(0, 0); getSelection()?.removeAllRanges(); (window as any).T.pressed.length = 0; });
      const grab = { x: r0.x + r0.width / 2, y: r0.y + 14 };
      const by = size.touch ? { x: 10, y: 40 } : { x: 260, y: 140 };
      await dragBy(grab, by);
      const r1 = await rect('timer');
      check(`${tag} a real ${size.touch ? 'finger' : 'mouse'} drags it by its title bar`, Math.abs(r1.x - (r0.x + by.x)) <= 2 && Math.abs(r1.y - (r0.y + by.y)) <= 2 && r1.width === r0.width && same(await drawn('timer'), r1), [r0, r1]);
      const after = await pg.evaluate(() => ({ y: scrollY, selected: String(getSelection()), pressed: (window as any).T.pressed.slice(), moving: document.documentElement.hasAttribute('data-axf-windows-moving') }));
      check(`${tag} …the page behind did not scroll, no text was selected, nothing under the ${size.touch ? 'finger' : 'pointer'} was pressed`, after.y === 0 && after.selected === '' && after.pressed.length === 0 && !after.moving, after);

      // resize from a corner and an edge
      // the edges lie outside the window: the press is just off its corner
      const corner = { x: r1.x + r1.width + 5, y: r1.y + r1.height + 5 };
      const grow = size.touch ? { x: 0, y: -80 } : { x: 120, y: 90 };
      await dragBy(corner, grow);
      const r2 = await rect('timer');
      check(`${tag} a real ${size.touch ? 'finger' : 'mouse'} resizes it from its corner; its other corner stays`, r2.x === r1.x && r2.y === r1.y && Math.abs(r2.height - (r1.height + grow.y)) <= 2 && Math.abs(r2.width - Math.max(320, r1.width + grow.x)) <= 2, [r1, r2]);
      await dragBy({ x: r2.x + r2.width / 2, y: r2.y - 5 }, { x: 0, y: size.touch ? 30 : -40 });
      const r3 = await rect('timer');
      check(`${tag} …and from its top edge; its bottom stays`, r3.y + r3.height === r2.y + r2.height && Math.abs(r3.y - (r2.y + (size.touch ? 30 : -40))) <= 2, [r2, r3]);
      const still = await pg.evaluate(() => ({ y: scrollY, selected: String(getSelection()), pressed: (window as any).T.pressed.slice() }));
      check(`${tag} …resizing did not scroll, select or press either`, still.y === 0 && still.selected === '' && still.pressed.length === 0, still);
      const handle = await pg.evaluate(() => { const r = document.querySelector('[data-axf-window-grips="timer"] [data-axf-window-edge="se"]')!.getBoundingClientRect(); return Math.min(r.width, r.height); });
      check(`${tag} the handles are big enough${size.touch ? ' for a thumb' : ''}`, handle >= (size.touch ? 40 : 16), handle);
      // inside follows the width of the window, not of the screen
      await pg.evaluate(() => (window as any).T.windows.get('timer').resizeTo(340, 300));
      const narrow = await pg.evaluate(() => getComputedStyle(document.querySelector('[data-axf-window-body="timer"] [data-wide-only]')!).display);
      if (!size.touch) { await pg.evaluate(() => (window as any).T.windows.get('timer').resizeTo(700, 400)); const wideNow = await pg.evaluate(() => getComputedStyle(document.querySelector('[data-axf-window-body="timer"] [data-wide-only]')!).display); check(`${tag} what is inside follows the width of its window: hidden in a narrow window, shown in a wide one, on the same screen`, narrow === 'none' && wideNow !== 'none', [narrow, wideNow]); }
      else check(`${tag} what is inside follows the width of its window`, narrow === 'none', narrow);
      await pg.evaluate((r: Rect) => { const w = (window as any).T.windows.get('timer'); w.resizeTo(r.width, r.height); w.moveTo(r.x, r.y); }, r3);

      // a live value while a menu is open
      await pg.evaluate(() => (window as any).T.windows.get('timer').resizeTo(Math.min(innerWidth - 24, 900), 320));
      const menuButton = pg.locator('[data-axf-window-key="timer"] [data-axf-titlebar-piece="laps"], [data-axf-window-key="timer"] [data-axf-titlebar-piece="more"]').first();
      await menuButton.click();
      const openBefore = await pg.locator('.walk-menu').count();
      await pg.evaluate(() => { for (let i = 1; i <= 25; i++) (window as any).T.windows.get('timer').values({ running: i, title: `Tea ${i}` }); });
      const live = await pg.evaluate(() => ({ menus: document.querySelectorAll('.walk-menu').length, count: document.querySelector('[data-axf-window-key="timer"] [data-axf-titlebar-piece="running"]')?.textContent ?? 'in More', label: document.querySelector('[data-axf-window-key="timer"]')!.getAttribute('aria-label') }));
      check(`${tag} a live value changes in the title bar while a menu is open and the menu stays open`, openBefore === 1 && live.menus === 1 && (live.count === '25' || live.count === 'in More') && String(live.label).includes('Tea 25'), live);
      await shot('2-menu-open-live-value');
      await pg.keyboard.press('Escape');
      await pg.evaluate(() => document.querySelector('.walk-menu')?.remove());

      // three windows, then full screen
      await pg.evaluate(() => { (window as any).T.open('notes'); (window as any).T.open('photos'); });
      const three = await pg.evaluate(() => (window as any).T.windows.list().map((w: any) => ({ id: w.id, rect: w.rect, focused: w.focused })));
      check(`${tag} three windows at once: each a little to the side, all in view, the last on top`, three.length === 3 && three.every((w: any) => inside(w.rect, area)) && three[2].id === 'photos' && three[2].focused && new Set(three.map((w: any) => `${w.rect.x},${w.rect.y}`)).size === 3, three);
      await shot('3-three-windows');
      const notes = await rect('notes');
      // what shows of the window behind: a strip beside the one on top (where that one's edge to resize by lies over it)
      const free = await pg.evaluate((k: string) => { const r = document.querySelector(`[data-axf-window-key="${k}"]`)!.getBoundingClientRect(); for (let y = r.bottom - 6; y > r.top + 60; y -= 8) for (let x = r.left + 4; x < r.right; x += 6) { const n = document.elementsFromPoint(x, y).find((e) => !e.closest('[data-axf-window-grips]')); if (n && n.closest(`[data-axf-window-key="${k}"]`) && !n.closest('button, input')) return { x, y }; } return null; }, 'notes');
      check(`${tag} some of the window behind shows`, !!free, notes);
      if (free) { await tapAt(free); await pg.waitForTimeout(60); check(`${tag} a tap on a window behind brings it to the front`, (await state('notes')).focused, [free, notes]); }
      const bar = await pg.evaluate(() => { const r = document.querySelector('[data-axf-window-key="notes"] [data-axf-titlebar]')!.getBoundingClientRect(); const t = document.querySelector('[data-axf-window-key="notes"] .fx-titlebar__slot--middle')!.getBoundingClientRect(); return { x: Math.round(t.left + t.width / 2) || Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; });
      const before = await rect('notes');
      await tapAt(bar); await pg.waitForTimeout(80); await tapAt(bar);
      await pg.waitForTimeout(80);
      const full = await state('notes');
      const covers = await pg.evaluate(() => { const n = document.querySelector('[data-axf-window-key="notes"]')!; const d = document.getElementById('dock')!.getBoundingClientRect(); return n.contains(document.elementFromPoint(d.left + d.width / 2, d.top + d.height / 2)); });
      check(`${tag} a double ${size.touch ? 'tap' : 'click'} on the title bar goes to full screen: the whole screen, the dock under it`, full.fullScreen && same(full.rect, { x: 0, y: 0, width: size.width, height: size.height }) && covers, full);
      await shot('4-full-screen');
      await pg.locator('[data-axf-window-key="notes"] [data-axf-window-button="maximize"]').click();
      check(`${tag} the maximize button brings it back to the size and place it had`, same(await rect('notes'), before) && !(await state('notes')).fullScreen);
      await pg.locator('[data-axf-window-key="notes"] [data-axf-window-button="maximize"]').click();
      await pg.keyboard.press('Escape');
      check(`${tag} …and so does Escape`, same(await rect('notes'), before));

      // a dialog
      await pg.evaluate(() => (window as any).T.ask());
      await pg.locator('.axf-windows-dialog input').fill('Oolong');
      await pg.evaluate(() => { const T = (window as any).T; for (let i = 0; i < 10; i++) T.windows.get('timer').values({ running: 100 + i }); T.dialogHandle.update({ title: 'Rename the timer' }); });
      const typed = await pg.evaluate(() => ({ value: (document.querySelector('.axf-windows-dialog input') as HTMLInputElement).value, focused: document.activeElement === document.querySelector('.axf-windows-dialog input'), title: document.querySelector('.axf-windows-dialog h2')!.textContent, inView: (() => { const r = document.querySelector('.axf-windows-dialog')!.getBoundingClientRect(); return r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })() }));
      check(`${tag} a dialog keeps what was typed and the cursor while the page behind it updates, and is whole on the screen`, typed.value === 'Oolong' && typed.focused && typed.title === 'Rename the timer' && typed.inView, typed);
      await shot('5-dialog');
      await pg.keyboard.press('Escape');
      const back = await pg.evaluate(() => ({ open: document.querySelectorAll('.axf-windows-dialog').length, focus: document.activeElement?.id }));
      check(`${tag} Escape closes it and the keyboard is back where it was`, back.open === 0 && back.focus === 'ask', back);
      await pg.evaluate(() => (window as any).T.ask());
      // (closed at once: what is left of it for the length of its way out takes no tap and no key, and is marked as leaving)
      check(`${tag} Back closes it`, await evaluateNow(() => (window as any).T.windows.back() === true && (window as any).T.windows.dialogs().length === 0 && document.querySelectorAll('.axf-windows-dialog:not([data-axf-polish-leaving])').length === 0));
      check(`${tag} …and what is left of it is gone when its way out is over`, await pg.evaluate(() => document.querySelectorAll('.axf-windows-dialog, .axf-windows-dialog-layer').length === 0));

      // a reload
      await pg.evaluate(() => (window as any).T.windows.get('photos').fullScreen(true));
      const kept = { timer: await rect('timer'), notes: await rect('notes') };
      await pg.waitForFunction((n: number) => (window as any).T.saving === 0 && n >= 0, 0);
      await load();
      await pg.evaluate(() => { (window as any).T.open('notes'); (window as any).T.open('photos'); });
      check(`${tag} after a real reload every window is at the size and place it had, the full-screen one in full screen`, same(await rect('timer'), kept.timer) && same(await rect('notes'), kept.notes) && (await state('photos')).fullScreen, [kept, await rect('timer'), await rect('notes')]);
      await pg.evaluate(() => (window as any).T.windows.get('photos').putBack());

      // turning the screen
      await pg.setViewportSize({ width: size.height, height: size.width });
      await pg.waitForTimeout(150);
      const turned = await pg.evaluate(() => { const d = document.getElementById('dock')!.getBoundingClientRect().height; return (window as any).T.windows.list().map((w: any) => ({ id: w.id, ok: w.rect.x >= 0 && w.rect.y >= 0 && w.rect.x + w.rect.width <= innerWidth && w.rect.y + w.rect.height <= innerHeight - d, rect: w.rect })); });
      check(`${tag} turning the screen brings every window back into view`, turned.length === 3 && turned.every((w: any) => w.ok), turned);
      await shot('6-turned');
      check(`${tag} the page made no error of its own`, errors.length === 0, errors);
      await ctx.close();
    }
  } finally { await browser.close(); server.close(); }
}
}

/** The page the real-browser walk loads: the library as an app's page uses it. */
const PAGE_SCRIPT = `
import { createWindows, registerWindowCommands } from './index';
const saved = await (await fetch('/places')).json();
const T = { ready: false, pressed: [], ran: [], saving: 0, windows: null, open: null, ask: null, dialogHandle: null, commands: new Map() };
window.T = T;
const under = document.getElementById('under');
under.addEventListener('click', () => T.pressed.push('under'));
const NS = 'http://www.w3.org/2000/svg';
const PATHS = { x: 'M6 6l12 12M18 6L6 18', menu: 'M4 7h16M4 12h16M4 17h16', settings: 'M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v3M12 19v3M2 12h3M19 12h3', user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0', clock: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3 2', search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM16 16l5 5' };
const icon = (name) => { const s = document.createElementNS(NS, 'svg'); s.setAttribute('class', 'fx-icon'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '2'); s.setAttribute('aria-hidden', 'true'); const p = document.createElementNS(NS, 'path'); p.setAttribute('d', PATHS[name] || PATHS.menu); s.append(p); return s; };
const dock = document.getElementById('dock');
const windows = createWindows({
  doc: document, view: window, host: document.getElementById('windows'),
  area: () => ({ x: 0, y: 0, width: innerWidth, height: innerHeight - dock.getBoundingClientRect().height }),
  person: 'brett',
  places: { get: (k) => saved[k], set: (k, place) => { saved[k] = place; T.saving += 1; fetch('/places', { method: 'POST', body: JSON.stringify({ key: k, place }), keepalive: true }).finally(() => { T.saving -= 1; }); } },
  run: (command, args) => T.ran.push([command, args]),
  handlers: {
    icon,
    menu: (m) => {
      const r = m.anchor.getBoundingClientRect();
      const box = document.createElement('div');
      box.className = 'walk-menu'; box.setAttribute('role', 'menu');
      box.style.setProperty('left', Math.max(0, Math.min(r.left, innerWidth - 200)) + 'px'); box.style.setProperty('top', r.bottom + 'px');
      for (const it of m.items()) { const b = document.createElement('button'); b.type = 'button'; b.className = 'fx-btn fx-btn--quiet'; b.setAttribute('role', 'menuitem'); b.textContent = it.label; box.append(b); }
      document.body.append(box);
      const off = (e) => { if (e.key === 'Escape') { e.preventDefault(); box.remove(); m.closed(); document.removeEventListener('keydown', off, true); } };
      document.addEventListener('keydown', off, true);
    },
  },
});
T.windows = windows;
registerWindowCommands((spec, run) => T.commands.set(spec.id, run), windows);
const APPS = {
  timer: { id: 'timer', name: 'Timer', icon: 'clock', window: { minSize: { w: 320, h: 240 } }, titleBar: { left: ['logo-name', { kind: 'title', id: 'title', value: 'Tea' }], middle: [{ kind: 'count', id: 'running', label: 'Running', value: 0 }], right: [{ kind: 'menu', id: 'laps', label: 'Laps', items: [{ id: 'lap-1', label: 'Lap 1' }, { id: 'lap-2', label: 'Lap 2' }] }, 'clock'] } },
  notes: { id: 'notes', name: 'Notes', icon: 'menu', titleBar: { left: ['logo-name'], right: [{ kind: 'badge', id: 'state', label: 'State', value: 'Saved', tone: 'success' }] } },
  photos: { id: 'photos', name: 'Photos', icon: 'search' },
};
T.open = (id) => windows.open({ id, app: APPS[id], content: (body) => {
  const box = document.createElement('div'); box.className = 'walk-app';
  const h = document.createElement('h2'); h.className = 'fx-heading'; h.textContent = APPS[id].name + ': what the app shows';
  const p = document.createElement('p'); p.className = 'fx-text fx-muted'; p.setAttribute('data-wide-only', ''); p.textContent = 'This line shows only while the window is wide.';
  const b = document.createElement('button'); b.type = 'button'; b.className = 'fx-btn'; b.id = id === 'timer' ? 'ask' : 'in-' + id; b.textContent = 'Rename';
  b.addEventListener('click', () => T.pressed.push('in-' + id));
  box.append(h, p, b); body.append(box);
} });
T.ask = () => {
  document.getElementById('ask').focus();
  T.dialogHandle = windows.dialog({ id: 'rename', title: 'Rename', text: 'A name for this timer', owner: 'timer', content: (body) => { const i = document.createElement('input'); i.className = 'fx-input'; i.setAttribute('aria-label', 'Name'); body.append(i); }, buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'save', label: 'Save', kind: 'primary', command: 'timer.rename' }] });
};
T.open('timer');
T.ready = true;
`;

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
