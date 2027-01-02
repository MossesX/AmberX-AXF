/**
 * The Website section of the RunPod app (website/viewer.ts, tabs/website.ts): RunPod's real site, live in the app.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/website/viewer.test.ts
 *
 * Made-up answers only: a made-up browser service (in memory, the same routes and answers as ../browser), made-up
 * timers and a made-up page for the viewer. Nothing reaches RunPod or a real browser.
 *
 * Fails when:
 *   - on a phone or wide, the page is not valid page@1, a piece cannot be picked in edit mode, a press is not one of
 *     the section's commands, a tap lands on the wrong spot of the site, or the picture can be wider than its place
 *   - what the phone's keyboard types (text, Enter, Backspace) does not reach the site, in order
 *   - the live picture does not come back by itself after the connection is lost, or a frame split across reads is lost
 *   - with the browser service off, the app stops working, or the Website does not offer the phone's own browser
 *   - Back, Reload and Home do not reach the site
 *   - after Take over, anything of Claude's reaches the site; a human check is worked around, or Claude's input
 *     reaches it while the site asks for a person
 *   - Sign out and forget does not ask first, or leaves the sign-in
 *   - an action does not work by voice
 */
import { pageProblems } from '../../../../../framework/core/engines/page';
import { editPageProblems } from '../../../../../framework/core/edit-pages';
import { ICON_NAMES } from '../../../../../framework/core/icon-names';
import {
  createGestures, createPictureLink, createWebsite, keyboardInput, mountViewer, openWebsiteAt, readFrames, toPage, useWebsite, websiteCommands,
  STREAM_BOUNDARY, WEBSITE_COMMAND_IDS, WEBSITE_HOME, WEBSITE_VIEWER, type BrowserClient, type Input, type SessionView, type Timers,
} from './viewer';
import * as websiteTab from '../tabs/website';
import { BUILTIN_TABS, readyTabs } from '../tabs/builtin';
import { createRunpodApp, memoryTabStore } from '../app';
import { createMadeUpPods, createBrokerDoor, type BusRun } from '../tabs/contract';
import { createTabRegistry } from '../tabs/registry';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
let passed = 0;
let failed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)}` : ''}`);
};
const flush = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

/* ---------------------------------------------------------------- a made-up browser service */

const enc = new TextEncoder();
const part = (bytes: number[]) => {
  const head = enc.encode(`--${STREAM_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${bytes.length}\r\n\r\n`);
  const out = new Uint8Array(head.length + bytes.length + 2);
  out.set(head); out.set(bytes, head.length); out.set(enc.encode('\r\n'), head.length + bytes.length);
  return out;
};

interface Stream { push(bytes: number[]): void; end(): void; fail(): void }
function madeUpService() {
  const s = {
    up: true,
    session: null as SessionView | null,
    history: [] as string[],
    inputs: [] as Array<{ i: Input; actor: string }>,
    forgotten: 0,
    streams: [] as Stream[],
    streamAsks: 0,
    /** the next input's answer is held until this resolves (to test Take over while Claude's call is on its way) */
    hold: null as null | Promise<void>,
  };
  const away = { ok: false as const, code: 'unreachable', message: 'connect ECONNREFUSED' };
  const view = () => ({ ...s.session! });
  const client: BrowserClient = {
    async session() { return s.up ? { ok: true, data: s.session ? view() : null } : away; },
    async start() {
      if (!s.up) return away;
      s.session ??= { state: 'running', address: 'about:blank', profile: { kept: true, why: null } };
      return { ok: true, data: view() };
    },
    async input(i, actor) {
      if (!s.up) return away;
      if (!s.session) return { ok: false, code: 'no_session', message: 'no session' };
      if (s.hold) await s.hold;
      if (s.session.state === 'needs_brett' && actor !== 'owner') return { ok: false, code: 'needs_brett', message: 'the site asks for a person' };
      s.inputs.push({ i, actor });
      if (i.kind === 'goto') {
        if (!/^https:\/\/([a-z0-9-]+\.)*runpod\.io(\/|$)/.test(i.address)) return { ok: false, code: 'not_allowed', message: 'that address is not allowed' };
        s.history.push(i.address); s.session.address = i.address;
        if (/captcha/.test(i.address)) { s.session.state = 'needs_brett'; s.session.needsBrett = { kind: 'human_check', says: 'RunPod asks you to prove you are a person.' }; }
        if (/refuse/.test(i.address)) { s.session.state = 'needs_brett'; s.session.needsBrett = { kind: 'browser_refused', says: 'RunPod does not open in this kind of browser.' }; }
      }
      if (i.kind === 'back' && s.history.length > 1) { s.history.pop(); s.session.address = s.history[s.history.length - 1]!; }
      return { ok: true, data: view() };
    },
    async handBack() {
      if (!s.up) return away;
      if (s.session) { s.session.state = 'running'; s.session.needsBrett = null; }
      return { ok: true, data: view() };
    },
    async forget() { if (!s.up) return away; s.session = null; s.forgotten++; s.history = []; return { ok: true, data: { forgotten: true } }; },
    async stream() {
      s.streamAsks++;
      if (!s.up) return away;
      let ctl: any;
      const rs = new ReadableStream<Uint8Array>({ start(c) { ctl = c; } });
      s.streams.push({ push: (b) => ctl.enqueue(part(b)), end: () => ctl.close(), fail: () => ctl.error(new Error('reset')) });
      return { ok: true, data: rs };
    },
  };
  return { s, client };
}

/** made-up timers: nothing waits, `run()` fires what is due */
function madeUpTimers(): Timers & { due: Array<{ fn: () => void; ms: number }>; fire(): void } {
  const due: Array<{ fn: () => void; ms: number }> = [];
  return {
    due,
    set(fn, ms) { const t = { fn, ms }; due.push(t); return t; },
    clear(t) { const i = due.indexOf(t as any); if (i >= 0) due.splice(i, 1); },
    fire() { const now = due.splice(0); for (const t of now) t.fn(); },
  };
}

/* ---------------------------------------------------------------- a made-up page for the viewer */

class El {
  children: El[] = [];
  parent: El | null = null;
  style: Record<string, string> = {};
  attrs: Record<string, string> = {};
  listeners = new Map<string, Array<(e: any) => void>>();
  value = '';
  src = '';
  focused = 0;
  naturalWidth = 0;
  naturalHeight = 0;
  rect = { left: 0, top: 0, width: 0, height: 0 };
  onload: null | (() => void) = null;
  className = '';
  tabIndex = -1;
  alt = '';
  draggable = true;
  constructor(public tag: string, public ownerDocument: any) {}
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  append(...c: El[]) { for (const x of c) { x.parent = this; this.children.push(x); } }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this); this.parent = null; }
  addEventListener(ev: string, fn: (e: any) => void) { this.listeners.set(ev, [...(this.listeners.get(ev) ?? []), fn]); }
  removeEventListener(ev: string, fn: (e: any) => void) { this.listeners.set(ev, (this.listeners.get(ev) ?? []).filter((f) => f !== fn)); }
  fire(ev: string, e: any = {}) { for (const f of this.listeners.get(ev) ?? []) f({ target: this, preventDefault() { this.prevented = true; }, ...e }); }
  focus() { this.focused++; }
  setPointerCapture() { /* made up */ }
  getBoundingClientRect() { return this.rect; }
}
const madeUpDocument = () => { const d: any = {}; d.createElement = (t: string) => new El(t, d); return d; };
const madeUpUrls = () => { let n = 0; const live = new Set<string>(); return { live, createObjectURL: () => { const u = `blob:${++n}`; live.add(u); return u; }, revokeObjectURL: (u: string) => { live.delete(u); } }; };

const actionsOf = (blocks: any[]): any[] => {
  const out: any[] = [];
  const walk = (bs: any[]) => {
    for (const b of bs ?? []) {
      for (const a of b.actions ?? []) out.push(a);
      if (b.kind === 'toolbar') for (const g of b.groups) for (const it of g.items) out.push(it);
      if (b.kind === 'form') for (const a of b.actions ?? []) out.push(a);
      if (b.kind === 'section') walk(b.blocks);
    }
  };
  walk(blocks);
  return out;
};
const page = (blocks: any[], narrow: boolean) => ({ $axf: 'page@1', kind: 'page', screen: 'runpod', title: 'RunPod', address: 'view:amberx-desktop/panel:runpod', asset: 'page:runpod', ...(narrow ? { narrow: true } : {}), blocks });

/* ---------------------------------------------------------------- the checks */

async function phoneAndWide() {
  const { s, client } = madeUpService();
  const web = createWebsite({ client });
  const r = await web.refresh();
  check('the first look starts the browser and opens RunPod\'s home', r.ok && s.session?.address === WEBSITE_HOME && web.state().state === 'running', { r, s: s.session });
  const cmds = websiteCommands(web);
  for (const narrow of [true, false]) {
    const blocks = web.blocks({ narrow });
    const doc = page(blocks, narrow);
    const where = narrow ? 'phone' : 'wide';
    check(`${where}: the page is valid page@1`, !pageProblems(doc).length, pageProblems(doc));
    check(`${where}: every piece can be picked in edit mode`, !editPageProblems(doc as any).length, editPageProblems(doc as any));
    const acts = actionsOf(blocks);
    const bad = acts.filter((a) => !String(a.command).startsWith('runpod.') || !cmds[String(a.command).slice('runpod.'.length)]);
    check(`${where}: every press is one of the section's commands`, acts.length >= 6 && !bad.length, bad.map((a) => a.command));
    const icons = acts.filter((a) => a.icon && !(ICON_NAMES as readonly string[]).includes(a.icon));
    check(`${where}: every icon is one of the framework's`, !icons.length, icons.map((a) => a.icon));
    const tools = blocks.find((b) => b.id === 'website-toolbar')?.groups.flatMap((g: any) => g.items.map((i: any) => i.id)) ?? [];
    check(`${where}: Back, Reload and Home are in the toolbar, with Sign out and forget`, ['back', 'reload', 'home', 'forget', 'outside'].every((x) => tools.includes(x)), tools);
    const live = blocks.find((b) => b.id === 'website-live');
    check(`${where}: the live picture has its place, named for the viewer`, live?.kind === 'section' && live.live?.viewer === WEBSITE_VIEWER && live.live.narrow === narrow, live);
  }
  // a tap lands on the same spot of the site, on a phone and wide
  const frame = { width: 1280, height: 800 };
  const phone = { left: 0, top: 100, width: 360, height: 225 };
  const wide = { left: 200, top: 50, width: 1600, height: 1000 };
  const p1 = toPage({ x: 180, y: 212.5 }, phone, frame);
  const p2 = toPage({ x: 1000, y: 550 }, wide, frame);
  check('a tap in the middle of the picture is the middle of the site, phone and wide', p1?.x === 640 && p1.y === 400 && p2?.x === 640 && p2.y === 400, { p1, p2 });
  const z = toPage({ x: 180, y: 212.5 + 225 / 4 }, phone, frame, { zoom: 2, panX: 0, panY: 0 });
  check('zoomed in twice, a quarter down the box is an eighth down the site from the middle', z?.x === 640 && z.y === 500, z);
  check('a tap outside the picture is nothing', toPage({ x: 10, y: 10 }, phone, frame) === null);

  // the viewer keeps to its place: no sideways scroll, touch is the viewer's
  const doc = madeUpDocument();
  const host = new El('div', doc);
  const urls = madeUpUrls();
  const timers = madeUpTimers();
  const v = mountViewer(host, { website: web, client, document: doc, url: urls, timers });
  const frameEl = host.children[0]!;
  const img = frameEl.children[0]!;
  check('the picture is never wider than its place (no sideways page scroll on a phone)', frameEl.style.maxWidth === '100%' && frameEl.style.overflow === 'hidden' && img.style.width === '100%' && frameEl.style.touchAction === 'none', { f: frameEl.style, i: img.style });
  check('the viewer has a name a screen reader reads, and a console-control address', !!frameEl.attrs['aria-label'] && /tab:website\/live$/.test(frameEl.attrs['data-axf-target'] ?? ''), frameEl.attrs);
  await flush();
  s.streams[0]!.push([1, 2, 3]);
  await flush();
  check('a frame is shown', img.src.startsWith('blob:') && web.state().picture === 'live', { src: img.src, pic: web.state().picture });

  // tap through the viewer
  img.rect = phone; img.naturalWidth = 1280; img.naturalHeight = 800; img.onload?.();
  s.inputs.length = 0;
  frameEl.fire('pointerdown', { pointerId: 1, clientX: 180, clientY: 212.5 });
  frameEl.fire('pointerup', { pointerId: 1, clientX: 181, clientY: 213 });
  await flush();
  check('a tap on the picture taps the site there', s.inputs.some((x) => x.i.kind === 'tap' && Math.abs((x.i as any).x - 640) <= 4 && Math.abs((x.i as any).y - 400) <= 4 && x.actor === 'owner'), s.inputs);
  // drag to scroll
  s.inputs.length = 0;
  frameEl.fire('pointerdown', { pointerId: 2, clientX: 180, clientY: 300 });
  frameEl.fire('pointermove', { pointerId: 2, clientX: 180, clientY: 250 });
  frameEl.fire('pointerup', { pointerId: 2, clientX: 180, clientY: 250 });
  await flush();
  const scrolls = s.inputs.filter((x) => x.i.kind === 'scroll');
  check('a drag up scrolls the site down, and taps nothing', scrolls.length >= 1 && scrolls.every((x) => (x.i as any).dy > 0) && !s.inputs.some((x) => x.i.kind === 'tap'), s.inputs);
  // pinch to zoom
  frameEl.fire('pointerdown', { pointerId: 3, clientX: 100, clientY: 200 });
  frameEl.fire('pointerdown', { pointerId: 4, clientX: 200, clientY: 200 });
  frameEl.fire('pointermove', { pointerId: 4, clientX: 300, clientY: 200 });
  frameEl.fire('pointerup', { pointerId: 4, clientX: 300, clientY: 200 });
  frameEl.fire('pointerup', { pointerId: 3, clientX: 100, clientY: 200 });
  check('two fingers apart zoom the picture in, inside its place', /scale\(2\)/.test(img.style.transform ?? ''), img.style.transform);
  v.remove();
  check('removed, the viewer leaves nothing: no element, no picture kept, the connection stopped', host.children.length === 0 && urls.live.size === 0 && v.link.state() === 'stopped');
}

async function gestures() {
  const sent: string[] = [];
  let zoom = 1;
  const g = createGestures({
    box: () => ({ left: 0, top: 0, width: 400, height: 250 }), frame: () => ({ width: 1280, height: 800 }),
    out: { tap: (x, y) => sent.push(`tap ${x},${y}`), scroll: (_x, _y, dy) => sent.push(`scroll ${dy}`), view: (v) => { zoom = v.zoom; } },
  });
  g.down(1, 10, 10); g.move(1, 12, 11); g.up(1, 12, 11);
  check('a small wobble is still a tap', sent.length === 1 && sent[0]!.startsWith('tap'), sent);
  g.down(1, 100, 100); g.down(2, 110, 100); g.move(2, 2000, 100); g.up(2, 2000, 100); g.up(1, 100, 100);
  check('zoom stops at four times', zoom === 4, zoom);
  g.down(1, 100, 100); g.down(2, 300, 100); g.move(2, 101, 100); g.up(2, 101, 100); g.up(1, 100, 100);
  check('and never goes below the whole page', zoom === 1, zoom);
  check('a pinch taps nothing', sent.length === 1, sent);
}

async function keyboard() {
  check('typed letters are typed', JSON.stringify(keyboardInput('', 'hi')) === JSON.stringify([{ kind: 'type', text: 'hi' }]));
  check('a letter taken away is Backspace', JSON.stringify(keyboardInput('hit', 'hi')) === JSON.stringify([{ kind: 'key', key: 'Backspace' }]));
  check('a new line is Enter', JSON.stringify(keyboardInput('a', 'a\nb')) === JSON.stringify([{ kind: 'key', key: 'Enter' }, { kind: 'type', text: 'b' }]));
  check('a word the keyboard swapped (autocorrect) is taken back and typed again', JSON.stringify(keyboardInput('teh', 'the ')) === JSON.stringify([{ kind: 'key', key: 'Backspace' }, { kind: 'key', key: 'Backspace' }, { kind: 'type', text: 'he ' }]));
  check('a long paste goes in pieces the service takes', keyboardInput('', 'x'.repeat(9000)).length === 3);

  const { s, client } = madeUpService();
  const web = createWebsite({ client });
  await web.refresh();
  const doc = madeUpDocument();
  const host = new El('div', doc);
  const v = mountViewer(host, { website: web, client, document: doc, url: madeUpUrls(), timers: madeUpTimers() });
  const field = host.children[0]!.children[1]!;
  v.keyboard();
  check('Keyboard opens the phone\'s keyboard (the field takes the focus)', field.focused >= 1 && field.style.pointerEvents === 'auto');
  check('the field is one the phone\'s keyboard types into, with no autocorrect surprises', field.tag === 'textarea' && field.attrs.autocapitalize === 'off' && field.attrs.autocomplete === 'off' && field.attrs['aria-label']);
  s.inputs.length = 0;
  field.value = 'my'; field.fire('input');
  field.value = 'my@'; field.fire('input');
  field.value = 'my'; field.fire('input');
  field.value = 'my@mail'; field.fire('input');
  field.fire('keydown', { key: 'Enter' });
  field.fire('keydown', { key: 'Unidentified' });
  await flush(30);
  const seen = s.inputs.map((x) => (x.i.kind === 'type' ? `type ${x.i.text}` : x.i.kind === 'key' ? `key ${x.i.key}` : x.i.kind)).join(' | ');
  check('typing with the phone\'s keyboard reaches the site, in order', seen === 'type my | type @ | key Backspace | type @mail | key Enter', seen);
  check('and the field is empty for the next line', field.value === '');
  v.remove();
}

async function reconnect() {
  // a frame split across reads is still one frame
  const bytes = part([9, 8, 7, 6, 5]);
  const two = part([1]);
  const all = new Uint8Array(bytes.length + two.length); all.set(bytes); all.set(two, bytes.length);
  const got: number[][] = [];
  let i = 0;
  const rs = new ReadableStream<Uint8Array>({ pull(c) { if (i >= all.length) { c.close(); return; } c.enqueue(all.subarray(i, i + 7)); i += 7; } });
  await readFrames(rs, (f) => got.push([...f]));
  check('frames split across reads come whole, in order', JSON.stringify(got) === JSON.stringify([[9, 8, 7, 6, 5], [1]]), got);

  const { s, client } = madeUpService();
  await client.start();
  const timers = madeUpTimers();
  const frames: number[][] = [];
  const states: string[] = [];
  const link = createPictureLink({ client, timers, onFrame: (f) => frames.push([...f]), onState: (x) => states.push(x) });
  link.start();
  await flush();
  s.streams[0]!.push([1]);
  await flush();
  check('the picture is live', link.state() === 'live' && frames.length === 1);
  s.streams[0]!.end(); // the connection is lost
  await flush();
  check('the connection lost: it waits a second and connects again by itself', link.state() === 'reconnecting' && timers.due.length === 1 && timers.due[0]!.ms === 1000, { st: link.state(), due: timers.due.map((d) => d.ms) });
  s.up = false;
  timers.fire(); await flush();
  check('the service still away: it waits longer each time (2 s)', link.state() === 'reconnecting' && timers.due[0]?.ms === 2000, timers.due.map((d) => d.ms));
  timers.fire(); await flush();
  timers.fire(); await flush();
  timers.fire(); await flush();
  timers.fire(); await flush();
  check('then every 15 seconds, for as long as it takes', timers.due[0]?.ms === 15000 && link.attempts() >= 5, { due: timers.due.map((d) => d.ms), at: link.attempts() });
  s.up = true;
  timers.fire(); await flush();
  s.streams[s.streams.length - 1]!.push([2]);
  await flush();
  check('the picture comes back by itself once the connection does', link.state() === 'live' && frames.length === 2 && frames[1]![0] === 2 && link.attempts() === 0, { st: link.state(), frames });
  s.streams[s.streams.length - 1]!.fail(); // a broken connection, not a clean end
  await flush();
  check('a broken connection is the same as a lost one: it comes back, starting at a second again', link.state() === 'reconnecting' && timers.due[0]?.ms === 1000, timers.due.map((d) => d.ms));
  const asks = s.streamAsks;
  link.now(); await flush();
  check('Connect now does not wait', s.streamAsks === asks + 1 && timers.due.length === 0);
  link.stop();
  s.streams[s.streams.length - 1]!.end(); await flush();
  check('stopped, it does not connect again', link.state() === 'stopped' && timers.due.length === 0);
  check('the states went live, reconnecting, live', states.join(',').startsWith('connecting,live,reconnecting') && states.includes('stopped'), states);

  // the page says it, and offers to connect now
  const web = createWebsite({ client });
  await web.refresh();
  web.pictureIs('reconnecting');
  const b = web.blocks({ narrow: true });
  check('while it reconnects, the page says so plainly and offers Connect now', b.some((x) => x.id === 'website-reconnecting' && /comes back by itself/.test(x.text)), b.map((x) => x.id));
}

async function serviceOff() {
  // the tab itself, with no browser service connected
  useWebsite(null);
  check('the Website tab is ready, third of the built-ins', websiteTab.ready === true && BUILTIN_TABS[2]?.id === 'website' && BUILTIN_TABS[2].ready === true);
  const blocks = await websiteTab.screen({ tab: 'website', narrow: true, run: async () => ({ ok: true }) });
  const away = blocks.find((b) => b.id === 'website-away');
  check('with no browser service the tab says the website cannot be reached', away?.kind === 'state' && /keeps working/.test(away.text), blocks.map((b) => b.id));
  check('and offers to open the site in the phone\'s own browser', away?.actions.some((a: any) => a.id === 'outside'));
  check('and its page is still valid, and pickable in edit mode', !pageProblems(page(blocks, true)).length && !editPageProblems(page(blocks, true) as any).length, pageProblems(page(blocks, true)));
  const toolbar = blocks.find((b) => b.id === 'website-toolbar');
  const backBtn = toolbar.groups[0].items.find((i: any) => i.id === 'back');
  check('Back says why it cannot be pressed', !!backBtn.disabled);

  const { s, client } = madeUpService();
  s.up = false;
  const web = createWebsite({ client });
  const cmds = websiteCommands(web);
  const r = await cmds[WEBSITE_COMMAND_IDS.back]!({});
  check('a press with the service off answers plainly, nothing breaks', !r.ok && r.code === 'unreachable' && /not answering/.test(r.said), r);
  const out = await cmds[WEBSITE_COMMAND_IDS.outside]!({});
  check('Open in the phone\'s browser answers RunPod\'s address to open outside the app', out.ok && out.openUrl === WEBSITE_HOME, out);
  const les = await openWebsiteAt('https://docs.runpod.io/pods/overview', { website: null });
  check('the lessons\' "open the Website at this address" still answers, with the address for the phone\'s browser', !les.ok && les.code === 'not_available' && les.openUrl === 'https://docs.runpod.io/pods/overview', les);
  s.up = true;
  const again = await cmds[WEBSITE_COMMAND_IDS.again]!({});
  check('once the service is back, Try again opens it', again.ok && web.state().state === 'running', again);

  // the whole app, with the Website tab shown and the service off
  const run: BusRun = async (command) => (command === 'amberx.apps' ? { ok: true, apps: [] } : { ok: false, code: 'not_available', message: 'none' });
  const pods = createMadeUpPods();
  const app = createRunpodApp({
    run, registry: createTabRegistry({ run }), pods, door: createBrokerDoor(pods), store: memoryTabStore(),
    connect: { screen: async () => ({ kind: 'page', blocks: [{ kind: 'text', id: 'connect-here', text: 'Put in the key' }] }) },
    hasKey: async () => true, builtin: BUILTIN_TABS,
  });
  await app.load();
  const shown = readyTabs(BUILTIN_TABS).map((t) => t.id);
  const p = await app.screen({ width: 390 });
  check('the app opens, with the Website tab in its row', shown.includes('website') && p.blocks.some((b: any) => b.kind === 'nav' && b.items.some((i: any) => i.id === 't-website')), shown);
  check('the app\'s page is valid with the service off', !pageProblems(p).length, pageProblems(p));
  const add = await app.adding();
  check('and the rest of the app works (Add tab answers)', add.ok, add);
  const conn = app.connect();
  const c = await app.screen({ width: 1400 });
  check('and Connect still opens', conn.ok && c.blocks.some((b: any) => b.id === 'connect-here'));
}

async function backReloadHome() {
  const { s, client } = madeUpService();
  const web = createWebsite({ client });
  await web.refresh();
  const cmds = websiteCommands(web);
  await cmds[WEBSITE_COMMAND_IDS.open]!({ address: 'https://console.runpod.io/pods' });
  await cmds[WEBSITE_COMMAND_IDS.open]!({ address: 'https://console.runpod.io/user/billing' });
  s.inputs.length = 0;
  const b = await cmds[WEBSITE_COMMAND_IDS.back]!({});
  check('Back goes to the page before', b.ok && s.session?.address === 'https://console.runpod.io/pods' && s.inputs[0]?.i.kind === 'back', { b, a: s.session?.address });
  const r = await cmds[WEBSITE_COMMAND_IDS.reload]!({});
  check('Reload loads the page again', r.ok && s.inputs[1]?.i.kind === 'reload');
  const h = await cmds[WEBSITE_COMMAND_IDS.home]!({});
  check('Home goes to RunPod\'s console home', h.ok && s.session?.address === WEBSITE_HOME && (s.inputs[2]?.i as any).address === WEBSITE_HOME);
  const no = await web.openAt('https://example.com/');
  check('an address not on the site list is refused in plain words, and the page stays', !no.ok && no.code === 'not_allowed' && /list of sites/.test(no.said) && s.session?.address === WEBSITE_HOME, no);
  check('and the page says it did not work', web.blocks({}).some((x) => x.id === 'website-problem'));
  const bad = await web.openAt('javascript:alert(1)');
  check('what is not an https address is not even sent', !bad.ok && bad.code === 'bad_address' && !s.inputs.some((x) => (x.i as any).address === 'javascript:alert(1)'));

  // the lessons' export puts the tab in view and goes there
  const asked: string[] = [];
  useWebsite(web);
  const les = await openWebsiteAt('https://console.runpod.io/serverless', { run: async (c, a) => { asked.push(`${c} ${JSON.stringify(a)}`); return { ok: true }; } });
  check('"open the Website at this address" shows the Website tab and opens it', les.ok && asked[0] === 'runpod.tab.show {"tab":"website"}' && s.session?.address === 'https://console.runpod.io/serverless', { les, asked });
  useWebsite(null);

  // a new browser (asleep or none) goes straight to the wanted address
  const two = madeUpService();
  const web2 = createWebsite({ client: two.client });
  const o2 = await web2.openAt('https://console.runpod.io/user/billing');
  check('with no browser running, opening an address starts one and goes there', o2.ok && two.s.session?.address === 'https://console.runpod.io/user/billing' && two.s.inputs.length === 1, two.s.inputs);
}

async function takeOverAndNeedsBrett() {
  const { s, client } = madeUpService();
  const web = createWebsite({ client });
  await web.refresh();
  const c1 = await web.claude({ kind: 'tap', x: 1, y: 1 });
  check('Claude can drive while Brett has not taken over', c1.ok && s.inputs.some((x) => x.actor === 'agent'));
  // a call of Claude's on its way when Brett takes over
  let release: () => void = () => {};
  s.hold = new Promise((r) => { release = r; });
  s.inputs.length = 0;
  const onItsWay = web.claude({ kind: 'type', text: 'on its way' });
  const t = web.takeOver();
  const after = await web.claude({ kind: 'tap', x: 5, y: 5 });
  check('Take over stops Claude at once: the next call of his is refused without reaching the site', t.ok && !after.ok && after.code === 'taken_over');
  release(); s.hold = null;
  await onItsWay;
  check('and nothing Claude sends after it reaches the site', !s.inputs.some((x) => x.actor === 'agent' && (x.i as any).x === 5), s.inputs);
  const mine = await web.tap(3, 3);
  check('Brett\'s own taps still go through', mine.ok && s.inputs.some((x) => x.actor === 'owner' && x.i.kind === 'tap'));
  check('the page says who drives, with Let Claude drive', web.blocks({}).find((b) => b.id === 'website-toolbar').groups[1].items[0].id === 'claude');
  web.letClaude();

  // a human check
  await web.openAt('https://console.runpod.io/captcha');
  const st = web.state();
  check('a human check: the window is Brett\'s, Claude stopped', st.state === 'needs_brett' && st.takenOver === true);
  const blocks = web.blocks({ narrow: true });
  const note = blocks.find((b) => b.id === 'website-needs-brett');
  check('the page says so plainly, with what the site asks, and offers Hand back', note?.tone === 'warning' && /prove you are a person/.test(note.text) && note.actions.some((a: any) => a.id === 'handback'), note);
  const before = s.inputs.length;
  const cl = await web.claude({ kind: 'tap', x: 9, y: 9 });
  check('Claude\'s input is refused here, before it is sent: nothing gets around the check', !cl.ok && s.inputs.length === before, cl);
  check('Let Claude drive waits until the check is answered', !web.letClaude().ok);
  const mineNow = await web.tap(10, 10);
  check('Brett answers it himself on the picture', mineNow.ok && s.inputs[s.inputs.length - 1]?.actor === 'owner');
  const hb = await websiteCommands(web)[WEBSITE_COMMAND_IDS.handBack]!({});
  check('Hand back: the site is running again and Claude may go on', hb.ok && web.state().state === 'running' && !web.state().takenOver, hb);

  await web.openAt('https://console.runpod.io/refuse');
  const rb = web.blocks({});
  const rn = rb.find((b) => b.id === 'website-needs-brett');
  check('a site refusing this browser: said plainly, and the phone\'s own browser offered', /refuses this browser/.test(rn?.title) && rn.actions.some((a: any) => a.id === 'outside'), rn);
}

async function forget() {
  const { s, client } = madeUpService();
  const web = createWebsite({ client });
  await web.refresh();
  const cmds = websiteCommands(web);
  const ask = await cmds[WEBSITE_COMMAND_IDS.forget]!({});
  check('Sign out and forget asks first, and forgets nothing yet', ask.ok && ask.asked === true && s.forgotten === 0 && !!s.session);
  const btn = web.blocks({}).find((b) => b.id === 'website-toolbar').groups[2].items.find((i: any) => i.id === 'forget');
  check('its button is marked as destroying, with its question', btn.tone === 'danger' && !!btn.confirm);
  const yes = await cmds[WEBSITE_COMMAND_IDS.forget]!({ confirm: true });
  check('with the yes, the sign-in is gone and the page says so', yes.ok && s.forgotten === 1 && !s.session && web.state().state === 'forgotten' && web.blocks({}).some((b) => b.id === 'website-forgotten'), yes);
  await web.refresh();
  check('a look after it does not start a browser by itself', !s.session);
  const again = await cmds[WEBSITE_COMMAND_IDS.again]!({});
  check('Open the website starts a fresh one, on RunPod\'s home', again.ok && s.session?.address === WEBSITE_HOME);
}

async function voice() {
  const { s, client } = madeUpService();
  const web = createWebsite({ client });
  await web.refresh();
  const cmds = websiteCommands(web);
  const o = await cmds[WEBSITE_COMMAND_IDS.open]!({ words: 'open the website at console.runpod.io/user/billing' });
  check('by voice: "open the website at console.runpod.io/user/billing"', o.ok && s.session?.address === 'https://console.runpod.io/user/billing', { o, a: s.session?.address });
  s.inputs.length = 0;
  const t = await cmds[WEBSITE_COMMAND_IDS.type]!({ words: 'type hello there' });
  check('by voice: "type hello there"', t.ok && (s.inputs[0]?.i as any).text === 'hello there', s.inputs);
  const k = await cmds[WEBSITE_COMMAND_IDS.key]!({ words: 'press Enter' });
  check('by voice: "press Enter"', k.ok && (s.inputs[1]?.i as any).key === 'Enter', s.inputs);
  const sc = await cmds[WEBSITE_COMMAND_IDS.scroll]!({ words: 'scroll up' });
  check('by voice: "scroll up"', sc.ok && (s.inputs[2]?.i as any).dy < 0, s.inputs);
  const every = Object.values(WEBSITE_COMMAND_IDS).every((id) => typeof cmds[id] === 'function');
  check('every command of the section answers', every);
  for (const [id, run] of Object.entries(cmds)) {
    const r = await run({});
    if (typeof r.said !== 'string' || !r.said) check(`${id} has words to say`, false, r);
  }
}

async function main() {
  await phoneAndWide();
  await gestures();
  await keyboard();
  await reconnect();
  await serviceOff();
  await backReloadHome();
  await takeOverAndNeedsBrett();
  await forget();
  await voice();
  console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ RunPod Website: ${passed} checks`);
  if (failed) proc.exit(1);
}

void main().catch((e) => { console.error(e); proc.exit(1); });
