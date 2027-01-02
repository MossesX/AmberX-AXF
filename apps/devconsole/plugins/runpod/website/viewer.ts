/**
 * The Website section of the RunPod app: RunPod's real site, live in the app, from the browser service
 * (`../browser`). It is one piece of the app: for signing in, paying, and anything RunPod's API cannot do.
 *
 * Brett: "Driving the browser is just one piece of it."
 *
 *   const site = createWebsite({ client: httpBrowserClient({ base, fetch }) });
 *   await site.refresh()                 // asks the service; starts the browser when there is none
 *   await site.openAt('https://console.runpod.io/user/billing')   // "open the Website at this address"
 *   await site.back() / reload() / home()
 *   await site.tap(x, y) / type('text') / key('Enter') / scroll(x, y, dy)   // Brett's own input
 *   await site.claude({ kind: 'tap', x, y })                          // Claude's input: refused once Brett took over
 *   site.takeOver()                      // Brett takes the window: Claude stops at once
 *   site.letClaude()                     // Give back: Claude may act again
 *
 * With a `control` (control.ts: one lock per person, kept on axHub) every Claude input asks it first and runs as one
 * of its turns, so a Take over anywhere stops it, also half way. With a `highlighter` (highlight.ts) a tap of
 * Claude's is shown first, a large ring over the live picture, and is sent only if the ring stayed up.
 *   site.blocks({ narrow })              // the page (page@1): the toolbar, the state, the live picture
 *
 * Parts:
 *   - `httpBrowserClient` speaks the service's routes through the Dev Console's host (the host adds the shared secret
 *     and Brett's pass; the service publishes no port). Every call answers `{ ok, data }` or `{ ok: false, code,
 *     message }`, never throws; a connection that fails is `unreachable`.
 *   - `createWebsite` is the controller: the session's state, what went wrong in plain words, who has the window.
 *   - `createPictureLink` keeps the live picture: it reads the multipart stream frame by frame (`readFrames`) and,
 *     when the connection is lost, comes back by itself (1, 2, 4, 8, then every 15 seconds; a frame resets it).
 *   - `createGestures` turns touches into input: a tap is a tap, a drag scrolls the page, two fingers pinch to zoom
 *     the picture (and move it while zoomed). Positions are worked out in the site's own pixels (`toPage`).
 *   - `keyboardInput` turns what the phone's keyboard did to a text field into typing and keys.
 *   - `mountViewer` is the one piece with a DOM: the picture, the touch surface and the field the phone's keyboard
 *     types into, on an element the page drawing gives it. Sizes come from tokens; nothing is stored.
 *   - `WEBSITE_COMMANDS` are the section's commands (`runpod.website.*`): every press of its page, by tap, voice,
 *     REST and MCP alike. `openWebsiteAt` is the export the rest of the app uses (the lessons).
 *
 * The walls are the service's (site list, no internal addresses, owner only, needs Brett). This file never tries to
 * get around a human check: when the service says `needs_brett`, the page says so plainly, Claude's input is refused
 * here before it is sent, and the window is Brett's until he hands it back.
 *
 * Nothing is stored here: the sign-in is the service's sealed profile (Sign out and forget wipes it), the rest lives
 * only while the app runs.
 */
import type { BusRun } from '../tabs/contract';
import { currentHighlighter, mountHighlight, type Highlighter } from './highlight';
import type { FieldLike, LockWhy, SecretKind, WindowControl } from './control';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;

export const WEBSITE_TAB = 'website';
export const WEBSITE_TITLE = 'Website';
/** Where Home goes: RunPod's console. */
export const WEBSITE_HOME = 'https://console.runpod.io/';
/** The sites the service lets through (its own list decides; this is only for plain words before asking). */
export const WEBSITE_SITES = Object.freeze(['runpod.io', '*.runpod.io']);
/** The multipart boundary of the service's live picture (services/runpod-browser/src/stream.ts). */
export const STREAM_BOUNDARY = 'axfframe';
/** The most the service takes in one `type` (services/runpod-browser/src/stream.ts); longer text is sent in pieces. */
export const MAX_TYPE = 4000;
/** The keys the service's input channel takes. */
export const WEBSITE_KEYS = Object.freeze(['Enter', 'Backspace', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete', 'Home', 'End', 'PageUp', 'PageDown']);
/** How long the picture waits before it connects again, one after the other; then the last, for as long as it takes. */
export const RECONNECT_MS = Object.freeze([1000, 2000, 4000, 8000, 15000]);
export const ZOOM = Object.freeze({ min: 1, max: 4 });
/** What a `live` section names: the page drawing mounts `mountViewer` in it. */
export const WEBSITE_VIEWER = 'runpod.website';

/** The section's commands (local ids, run as `runpod.<id>`). */
export const WEBSITE_COMMAND_IDS = Object.freeze({
  open: 'website.open', back: 'website.back', reload: 'website.reload', home: 'website.home',
  type: 'website.type', key: 'website.key', tap: 'website.tap', scroll: 'website.scroll', zoom: 'website.zoom',
  again: 'website.again', outside: 'website.outside', forget: 'website.forget', handBack: 'website.handback',
  takeOver: 'website.takeover', letClaude: 'website.claude', keyboard: 'website.keyboard',
} as const);

const APP_ADDRESS = 'view:amberx-desktop/panel:runpod';
const address = (id: string) => `${APP_ADDRESS}/tab:${WEBSITE_TAB}/button:${id}`;

/* ================================================================== the service */

export type SessionState = 'starting' | 'running' | 'needs_brett' | 'asleep';
export interface SessionView {
  state: SessionState;
  address: string;
  watching?: number;
  sleptBecause?: string | null;
  needsBrett?: { kind: 'human_check' | 'browser_refused'; says: string; since?: number } | null;
  profile?: { kept: boolean; why: string | null; restored?: boolean };
}
export type Input =
  | { kind: 'tap'; x: number; y: number }
  | { kind: 'type'; text: string }
  | { kind: 'key'; key: string }
  | { kind: 'scroll'; x: number; y: number; dy: number; dx?: number }
  | { kind: 'back' } | { kind: 'reload' }
  | { kind: 'goto'; address: string };
export type Actor = 'owner' | 'agent';
export type Answer<T> = { ok: true; data: T } | { ok: false; code: string; message: string };

/** What the section asks of the browser service. */
export interface BrowserClient {
  session(): Promise<Answer<SessionView | null>>;
  start(): Promise<Answer<SessionView>>;
  input(i: Input, actor: Actor): Promise<Answer<SessionView>>;
  handBack(): Promise<Answer<SessionView>>;
  forget(): Promise<Answer<unknown>>;
  /** the live picture: the multipart stream's body */
  stream(signal?: AbortSignal): Promise<Answer<ReadableStream<Uint8Array>>>;
}

type Fetch = (url: string, init?: Rec) => Promise<{ ok: boolean; status: number; json(): Promise<any>; body?: any }>;

/**
 * The service through the Dev Console's host: `base` is the host's route to it (the host adds the shared secret and
 * a fresh pass for Brett, with `x-axf-actor` saying whether he or Claude acts). Never throws.
 */
export function httpBrowserClient(o: { base: string; fetch: Fetch }): BrowserClient {
  const base = o.base.replace(/\/+$/, '');
  async function call<T>(method: string, path: string, body?: unknown, actor: Actor = 'owner', pick: (j: any) => T = (j) => j.session): Promise<Answer<T>> {
    let res;
    try {
      res = await o.fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', 'x-axf-actor': actor }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    } catch (e) {
      return { ok: false, code: 'unreachable', message: String((e as Error)?.message ?? e).slice(0, 200) };
    }
    let j: any = null;
    try { j = await res.json(); } catch { /* no body */ }
    if (!res.ok || j?.error) {
      if (res.status >= 502 && !j?.error) return { ok: false, code: 'unreachable', message: `the browser service did not answer (${res.status})` };
      return { ok: false, code: String(j?.error?.code ?? 'failed'), message: String(j?.error?.message ?? `the browser service answered ${res.status}`) };
    }
    return { ok: true, data: pick(j) };
  }
  return {
    session: () => call('GET', '/session'),
    start: () => call('POST', '/session/start', {}),
    input: (i, actor) => call('POST', '/session/input', i, actor),
    handBack: () => call('POST', '/session/handback', {}),
    forget: () => call('POST', '/session/forget', {}, 'owner', (j) => j),
    async stream(signal) {
      try {
        const res = await o.fetch(`${base}/session/stream`, { method: 'GET', headers: { 'x-axf-actor': 'owner' }, ...(signal ? { signal } : {}) });
        if (!res.ok || !res.body) {
          let j: any = null;
          try { j = await res.json(); } catch { /* none */ }
          return { ok: false, code: String(j?.error?.code ?? (res.status >= 502 ? 'unreachable' : 'failed')), message: String(j?.error?.message ?? `the live picture answered ${res.status}`) };
        }
        return { ok: true, data: res.body as ReadableStream<Uint8Array> };
      } catch (e) {
        return { ok: false, code: 'unreachable', message: String((e as Error)?.message ?? e).slice(0, 200) };
      }
    },
  };
}

/* ================================================================== the live picture */

const enc = (s: string) => new TextEncoder().encode(s);
function indexOf(hay: Uint8Array, needle: Uint8Array, from = 0): number {
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    for (let k = 0; k < needle.length; k++) if (hay[i + k] !== needle[k]) continue outer;
    return i;
  }
  return -1;
}

/**
 * Reads a `multipart/x-mixed-replace` stream and hands over each JPEG frame whole, however the bytes arrive.
 * Resolves when the stream ends (the connection was lost or the pass ran out); rejects when reading fails.
 */
export async function readFrames(stream: ReadableStream<Uint8Array>, onFrame: (jpeg: Uint8Array) => void, boundary = STREAM_BOUNDARY): Promise<void> {
  const reader = stream.getReader();
  const mark = enc(`--${boundary}\r\n`);
  const headEnd = enc('\r\n\r\n');
  let buf = new Uint8Array(0);
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    if (value?.length) { const n = new Uint8Array(buf.length + value.length); n.set(buf); n.set(value, buf.length); buf = n; }
    for (;;) {
      const at = indexOf(buf, mark);
      if (at < 0) break;
      const he = indexOf(buf, headEnd, at + mark.length);
      if (he < 0) break;
      const head = new TextDecoder().decode(buf.subarray(at + mark.length, he));
      const len = Number(/content-length:\s*(\d+)/i.exec(head)?.[1]);
      if (!Number.isFinite(len)) { buf = buf.subarray(he + headEnd.length); continue; }
      const start = he + headEnd.length;
      if (buf.length < start + len) break;
      onFrame(buf.slice(start, start + len));
      buf = buf.subarray(start + len);
    }
  }
}

export interface Timers { set(fn: () => void, ms: number): unknown; clear(t: unknown): void }
const realTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t as any) };

export type PictureState = 'off' | 'connecting' | 'live' | 'reconnecting' | 'stopped';
export interface PictureLink {
  start(): void;
  stop(): void;
  state(): PictureState;
  /** connections tried in a row since the last frame */
  attempts(): number;
  /** when the next try is (ms from now), while reconnecting */
  nextIn(): number;
  /** try again now, without waiting */
  now(): void;
}

/** Keeps the live picture: reads frames, and when the connection is lost it connects again by itself. */
export function createPictureLink(o: { client: Pick<BrowserClient, 'stream'>; onFrame(jpeg: Uint8Array): void; onState?(s: PictureState): void; timers?: Timers; delays?: readonly number[] }): PictureLink {
  const timers = o.timers ?? realTimers;
  const delays = o.delays ?? RECONNECT_MS;
  let st: PictureState = 'off';
  let tries = 0;
  let timer: unknown = null;
  let wait = 0;
  let gen = 0;
  let abort: AbortController | null = null;
  const set = (s: PictureState) => { if (st !== s) { st = s; try { o.onState?.(s); } catch { /* a listener never stops the picture */ } } };

  function later() {
    if (st === 'stopped') return;
    wait = delays[Math.min(tries, delays.length - 1)] ?? 15000;
    tries++;
    set('reconnecting');
    timer = timers.set(() => { timer = null; void connect(); }, wait);
  }

  async function connect() {
    if (st === 'stopped') return;
    const mine = ++gen;
    if (st !== 'reconnecting') set('connecting');
    abort = typeof AbortController === 'function' ? new AbortController() : null;
    const r = await o.client.stream(abort?.signal);
    if (mine !== gen || st === 'stopped') return;
    if (!r.ok) { later(); return; }
    try {
      await readFrames(r.data, (f) => {
        if (mine !== gen) return;
        tries = 0;
        set('live');
        try { o.onFrame(f); } catch { /* a bad frame is skipped */ }
      });
    } catch { /* the connection broke: same as it ending */ }
    if (mine !== gen || st === 'stopped') return;
    later();
  }

  return {
    start() { if (st === 'off' || st === 'stopped') { st = 'off'; tries = 0; void connect(); } },
    stop() { gen++; if (timer) timers.clear(timer); timer = null; try { abort?.abort(); } catch { /* gone */ } set('stopped'); },
    state: () => st,
    attempts: () => tries,
    nextIn: () => (st === 'reconnecting' ? wait : 0),
    now() { if (st === 'reconnecting') { if (timer) timers.clear(timer); timer = null; void connect(); } },
  };
}

/* ================================================================== touch and keyboard */

export interface Box { left: number; top: number; width: number; height: number }
export interface View { zoom: number; panX: number; panY: number }

/**
 * A point on the picture as it is shown (client pixels) to the site's own pixels. `box` is where the picture is
 * drawn, `frame` the size of the site's page, `view` the zoom and the move (as a share of the box). Pure.
 */
export function toPage(p: { x: number; y: number }, box: Box, frame: { width: number; height: number }, view: View = { zoom: 1, panX: 0, panY: 0 }): { x: number; y: number } | null {
  if (!(box.width > 0 && box.height > 0 && frame.width > 0 && frame.height > 0)) return null;
  // the picture fits the box keeping its shape, centred
  const scale = Math.min(box.width / frame.width, box.height / frame.height);
  const w = frame.width * scale;
  const h = frame.height * scale;
  const ox = box.left + (box.width - w) / 2;
  const oy = box.top + (box.height - h) / 2;
  // zoomed around the box's centre, then moved
  const cx = box.left + box.width / 2 + view.panX * box.width;
  const cy = box.top + box.height / 2 + view.panY * box.height;
  const ux = (p.x - cx) / view.zoom + box.left + box.width / 2;
  const uy = (p.y - cy) / view.zoom + box.top + box.height / 2;
  const x = (ux - ox) / scale;
  const y = (uy - oy) / scale;
  if (x < 0 || y < 0 || x > frame.width || y > frame.height) return null;
  return { x: Math.round(x), y: Math.round(y) };
}

const clampZoom = (z: number) => Math.min(ZOOM.max, Math.max(ZOOM.min, Number.isFinite(z) ? z : 1));
/** The move allowed at a zoom: the picture's edge never comes inside the box. */
const clampPan = (v: View): View => {
  const most = (v.zoom - 1) / 2;
  const c = (n: number) => Math.min(most, Math.max(-most, n));
  return { zoom: v.zoom, panX: c(v.panX), panY: c(v.panY) };
};

export interface GestureOut {
  tap(x: number, y: number): void;
  scroll(x: number, y: number, dy: number): void;
  view(v: View): void;
}

/** Touches (pointer events) to input: tap, drag to scroll, two fingers to pinch-zoom and move the picture. */
export function createGestures(o: { box(): Box; frame(): { width: number; height: number }; out: GestureOut; slop?: number }) {
  const slop = o.slop ?? 8;
  const down = new Map<number, { x: number; y: number; sx: number; sy: number }>();
  let view: View = { zoom: 1, panX: 0, panY: 0 };
  let moved = false;
  let pinch: { dist: number; zoom: number; mid: { x: number; y: number }; pan: { x: number; y: number } } | null = null;
  let scrollCarry = 0;
  const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
  const two = () => [...down.values()].slice(0, 2) as [{ x: number; y: number }, { x: number; y: number }];
  const setView = (v: View) => { view = clampPan({ ...v, zoom: clampZoom(v.zoom) }); o.out.view(view); };

  return {
    view: () => view,
    setZoom(z: number) { setView({ ...view, zoom: z }); },
    down(id: number, x: number, y: number) {
      down.set(id, { x, y, sx: x, sy: y });
      if (down.size === 1) { moved = false; scrollCarry = 0; }
      if (down.size === 2) {
        const [a, b] = two();
        moved = true;
        pinch = { dist: dist(a, b) || 1, zoom: view.zoom, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, pan: { x: view.panX, y: view.panY } };
      }
    },
    move(id: number, x: number, y: number) {
      const p = down.get(id);
      if (!p) return;
      const dx = x - p.x;
      const dy = y - p.y;
      p.x = x; p.y = y;
      if (pinch && down.size >= 2) {
        const [a, b] = two();
        const box = o.box();
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        setView({ zoom: pinch.zoom * (dist(a, b) / pinch.dist), panX: pinch.pan.x + (mid.x - pinch.mid.x) / (box.width || 1), panY: pinch.pan.y + (mid.y - pinch.mid.y) / (box.height || 1) });
        return;
      }
      if (!moved && Math.hypot(x - p.sx, y - p.sy) < slop) return;
      moved = true;
      // a drag scrolls the site (finger up = page down), in the site's pixels
      const box = o.box();
      const frame = o.frame();
      const scale = frame.width > 0 && frame.height > 0 ? Math.min(box.width / frame.width, box.height / frame.height) * view.zoom : 1;
      scrollCarry += -dy / (scale || 1);
      void dx;
      if (Math.abs(scrollCarry) >= 1) {
        const at = toPage({ x, y }, box, frame, view) ?? { x: Math.round(frame.width / 2), y: Math.round(frame.height / 2) };
        o.out.scroll(at.x, at.y, Math.round(scrollCarry));
        scrollCarry -= Math.round(scrollCarry);
      }
    },
    up(id: number, x: number, y: number) {
      const p = down.get(id);
      down.delete(id);
      if (down.size < 2) pinch = null;
      if (!p || moved || down.size) return;
      const at = toPage({ x, y }, o.box(), o.frame(), view);
      if (at) o.out.tap(at.x, at.y);
    },
    cancel(id: number) { down.delete(id); if (down.size < 2) pinch = null; moved = true; },
    /** a mouse wheel or a trackpad: scrolls the site; with Ctrl (a trackpad pinch) it zooms the picture */
    wheel(x: number, y: number, dy: number, ctrl = false) {
      if (ctrl) { setView({ ...view, zoom: view.zoom * (dy > 0 ? 0.9 : 1.1) }); return; }
      const at = toPage({ x, y }, o.box(), o.frame(), view);
      if (at) o.out.scroll(at.x, at.y, Math.round(dy));
    },
  };
}

/**
 * What the phone's keyboard did to the text field, as input for the site. The field is emptied after each change,
 * so `before` is what it held and `after` what it holds now: new text is typed, text taken away is Backspace.
 */
export function keyboardInput(before: string, after: string): Input[] {
  let same = 0;
  while (same < before.length && same < after.length && before[same] === after[same]) same++;
  const out: Input[] = [];
  for (let i = 0; i < before.length - same; i++) out.push({ kind: 'key', key: 'Backspace' });
  const added = after.slice(same);
  const lines = added.split(/\r?\n/);
  lines.forEach((text, i) => {
    if (i > 0) out.push({ kind: 'key', key: 'Enter' });
    for (let k = 0; k < text.length; k += MAX_TYPE) out.push({ kind: 'type', text: text.slice(k, k + MAX_TYPE) });
  });
  return out;
}

/** A key the keyboard sent that is not text (Enter, Backspace on an empty field, the arrows…), or null. */
export const keyOf = (key: string): string | null => (WEBSITE_KEYS.includes(key) ? key : null);

/* ================================================================== the controller */

export type WebsiteState = 'off' | 'starting' | 'running' | 'needs_brett' | 'asleep' | 'unreachable' | 'denied' | 'forgotten';
export interface WebsiteAnswer { ok: boolean; said: string; code?: string; [k: string]: unknown }

export interface Website {
  /** asks the service; starts the browser when there is none (after Sign out and forget only with `start`) */
  refresh(o?: { start?: boolean }): Promise<WebsiteAnswer>;
  openAt(address: string): Promise<WebsiteAnswer>;
  back(): Promise<WebsiteAnswer>;
  reload(): Promise<WebsiteAnswer>;
  home(): Promise<WebsiteAnswer>;
  tap(x: number, y: number): Promise<WebsiteAnswer>;
  type(text: string): Promise<WebsiteAnswer>;
  key(key: string): Promise<WebsiteAnswer>;
  scroll(x: number, y: number, dy: number): Promise<WebsiteAnswer>;
  /**
   * Claude's input: refused here, before it is sent, while Brett has the window. `field` is what it types into or
   * presses (a secret one hands the window to Brett instead); `says` names what is pressed, under the highlight.
   */
  claude(i: Input, o?: { field?: FieldLike | null; says?: string }): Promise<WebsiteAnswer>;
  /** Brett takes the window: Claude stops at once (what Claude had waiting is dropped) */
  takeOver(): WebsiteAnswer;
  /** Give back: Brett lets Claude drive again */
  letClaude(): WebsiteAnswer;
  /** Brett hands the window back after a human check */
  handBack(): Promise<WebsiteAnswer>;
  /** Sign out and forget: asks first; `confirm` does it */
  forget(o?: { confirm?: boolean }): Promise<WebsiteAnswer>;
  /** the address to open in the phone's own browser */
  outside(): WebsiteAnswer;
  state(): { state: WebsiteState; address: string; takenOver: boolean; why: LockWhy | null; field: { name: string; kind: SecretKind } | null; problem: { code: string; message: string } | null; needsBrett: SessionView['needsBrett']; picture: PictureState; signedIn: boolean | null };
  /** the live picture's state, from the viewer on screen */
  pictureIs(s: PictureState): void;
  blocks(o?: { narrow?: boolean }): Rec[];
}

const isAddress = (a: string): boolean => { try { const u = new URL(a); return u.protocol === 'https:'; } catch { return false; } };
const PROBLEM_WORDS: Record<string, string> = {
  unreachable: 'The browser service is not answering.',
  not_owner: 'Only the console\'s owner can use the website here.',
  not_signed_in: 'You are not signed in on the desktop.',
  not_allowed: 'That address is not on the list of sites the app opens.',
  bad_address: 'That is not a web address the app can open.',
  busy: 'Too many browsers are running at once on the server.',
  launch_failed: 'The browser on the server could not start.',
  needs_brett: 'The site is asking for a person.',
  no_session: 'The browser is not running.',
  not_running: 'The browser is not running.',
  failed: 'The browser service had a problem.',
};
const plainProblem = (code: string, message: string) => PROBLEM_WORDS[code] ?? (message ? `${message.charAt(0).toUpperCase()}${message.slice(1)}.`.replace(/\.\.$/, '.') : 'The browser service had a problem.');

export function createWebsite(o: { client: BrowserClient; home?: string; log?: (line: string) => void; control?: WindowControl | null; highlighter?: Highlighter | null }): Website {
  const home = o.home ?? WEBSITE_HOME;
  let st: WebsiteState = 'off';
  let session: SessionView | null = null;
  let problem: { code: string; message: string } | null = null;
  let takenOver = false;
  let asking: null | 'forget' = null;
  let picture: PictureState = 'off';
  let claudeGen = 0;
  let wanted = '';
  let why: LockWhy | null = null;
  let field: { name: string; kind: SecretKind } | null = null;
  const control = o.control ?? null;
  const log = (l: string) => { try { o.log?.(l); } catch { /* never stops a press */ } };
  // the lock moved (here, or Brett took or gave it on another device): Claude stops or may go on
  control?.onChange((w) => {
    if (w.holder === 'brett') { if (!takenOver) claudeGen++; takenOver = true; why = w.why; field = w.field ?? null; o.highlighter?.clear(); }
    else if (st !== 'needs_brett') { takenOver = false; why = null; field = null; }
  });
  const toBrett = (w: LockWhy) => { takenOver = true; why = w; claudeGen++; o.highlighter?.clear(); if (w === 'human_check') control?.humanCheck(); };

  const took = (s: SessionView | null) => {
    session = s;
    problem = null;
    st = !s ? 'off' : s.state;
    if (s?.state === 'needs_brett') toBrett('human_check'); // the window is Brett's: Claude stops
  };
  const failed = (code: string, message: string): WebsiteAnswer => {
    problem = { code, message };
    if (code === 'unreachable') st = 'unreachable';
    else if (code === 'not_owner' || code === 'not_signed_in') st = 'denied';
    else if (code === 'needs_brett') { st = 'needs_brett'; toBrett('human_check'); }
    return { ok: false, code, said: plainProblem(code, message) };
  };

  async function ensure(): Promise<WebsiteAnswer | null> {
    if (st === 'running' || st === 'needs_brett') return null;
    const r = await refresh();
    return r.ok ? null : r;
  }

  async function refresh(ro: { start?: boolean } = {}): Promise<WebsiteAnswer> {
    const s = await o.client.session();
    if (!s.ok) return failed(s.code, s.message);
    if (s.data && s.data.state !== 'asleep') { took(s.data); return { ok: true, said: said() }; }
    if (st === 'forgotten' && !wanted && !ro.start) { session = null; return { ok: true, said: said() }; }
    st = 'starting';
    const started = await o.client.start();
    if (!started.ok) return failed(started.code, started.message);
    took(started.data);
    if (wanted) { const w = wanted; wanted = ''; return send({ kind: 'goto', address: w }, `Opening ${w}.`); }
    if (!session || session.address === 'about:blank') return send({ kind: 'goto', address: home }, 'Opening RunPod.');
    return { ok: true, said: said() };
  }

  async function send(i: Input, done: string, actor: Actor = 'owner'): Promise<WebsiteAnswer> {
    const r = await o.client.input(i, actor);
    if (!r.ok) return failed(r.code, r.message);
    took(r.data);
    return { ok: true, said: session?.state === 'needs_brett' ? said() : done };
  }
  async function mine(i: Input, done: string): Promise<WebsiteAnswer> {
    const no = await ensure();
    if (no) return no;
    return send(i, done);
  }

  function said(): string {
    switch (st) {
      case 'off': return 'The website is not open.';
      case 'starting': return 'The browser is starting.';
      case 'running': return `The website is open${session?.address ? ` at ${session.address}` : ''}.`;
      case 'needs_brett': return `The site is asking for a person: ${session?.needsBrett?.says ?? 'answer it yourself'}. The window is yours until you give it back.`;
      case 'asleep': return 'The browser is asleep; it wakes when you look at it.';
      case 'unreachable': return 'The browser service is not answering. The rest of the app keeps working; you can open RunPod in the phone\'s own browser.';
      case 'denied': return plainProblem(problem?.code ?? 'not_owner', '');
      case 'forgotten': return 'You are signed out and the sign-in is forgotten.';
    }
  }

  const web: Website = {
    refresh,
    async openAt(addr) {
      const a = String(addr ?? '').trim();
      if (!isAddress(a)) return { ok: false, code: 'bad_address', said: 'That is not a web address the app can open (it starts with https://).' };
      if (st !== 'running' && st !== 'needs_brett') {
        wanted = a;
        const r = await refresh();
        if (!r.ok) { wanted = ''; return r; }
        if (!wanted) return r; // the new browser went there
        wanted = '';
      }
      return send({ kind: 'goto', address: a }, `Opening ${a}.`);
    },
    back: () => mine({ kind: 'back' }, 'Went back a page.'),
    reload: () => mine({ kind: 'reload' }, 'The page is loading again.'),
    home: () => mine({ kind: 'goto', address: home }, 'Back to RunPod\'s home.'),
    tap: (x, y) => mine({ kind: 'tap', x: Math.round(Number(x)), y: Math.round(Number(y)) }, 'Tapped.'),
    async type(text) {
      const t = String(text ?? '');
      if (!t) return { ok: false, code: 'bad_input', said: 'There is nothing to type.' };
      const no = await ensure();
      if (no) return no;
      for (const i of keyboardInput('', t)) { const r = await send(i, 'Typed.'); if (!r.ok) return r; }
      return { ok: true, said: 'Typed.' };
    },
    async key(k) {
      const key = keyOf(String(k ?? ''));
      if (!key) return { ok: false, code: 'bad_key', said: `That key is not one the site can be sent. It takes: ${WEBSITE_KEYS.join(', ')}.` };
      return mine({ kind: 'key', key }, `Pressed ${key}.`);
    },
    scroll: (x, y, dy) => mine({ kind: 'scroll', x: Math.round(Number(x) || 0), y: Math.round(Number(y) || 0), dy: Math.round(Number(dy) || 0) }, 'Scrolled.'),
    async claude(i, co = {}) {
      const stopped = (): WebsiteAnswer => ({ ok: false, code: 'taken_over', said: st === 'needs_brett' ? 'The site is asking for a person, so Claude does not touch it.' : why === 'secret_field' ? 'The site wants a secret, so the window is Brett\'s. Claude waits until he gives it back.' : 'Brett has the window, so Claude stopped.' });
      if (takenOver || st === 'needs_brett') return stopped();
      const mineGen = claudeGen;
      const still = () => mineGen === claudeGen && !takenOver;
      const run = async (signal: AbortSignal | null, turnStill: () => boolean): Promise<WebsiteAnswer> => {
        const no = await ensure();
        if (no) return no;
        if (!still() || !turnStill()) return stopped();
        // a tap is shown first: a large ring where Claude is about to press, then the press if it stayed up
        if (i.kind === 'tap' && o.highlighter) {
          const h = await o.highlighter.show({ x: i.x, y: i.y }, { says: co.says, signal });
          if (!h.ok || !h.shown || !still() || !turnStill()) { o.highlighter.clear(); return stopped(); }
          o.highlighter.pressing();
        }
        return send(i, 'Done.', 'agent');
      };
      // a password, sign-in code, card number or key: the window goes to Brett, Claude does not type or press it
      if (co.field && control) {
        const secret = control.atField(co.field);
        if (secret && !secret.ok) { toBrett('secret_field'); return { ok: false, code: 'taken_over', said: secret.said }; }
      }
      if (!control) return run(null, () => true);
      const r = await control.act((turn) => run(turn.signal, turn.still));
      if (!r.ok) { if (o.highlighter?.current()?.phase === 'before') o.highlighter.clear(); return { ok: false, code: r.code, said: r.said }; }
      return r.value;
    },
    takeOver() {
      takenOver = true; why = 'took_over'; field = null; claudeGen++;
      o.highlighter?.clear();
      control?.takeOver('took_over');
      log('Brett took the website window');
      return { ok: true, said: 'The window is yours. Claude stopped.' };
    },
    letClaude() {
      if (st === 'needs_brett') return { ok: false, code: 'needs_brett', said: 'The site is still asking for a person. Answer it, then give the window back.' };
      takenOver = false; why = null; field = null;
      if (control) void control.giveBack().then((g) => { if (!g.ok) log(g.said); });
      return { ok: true, said: 'Given back. Claude can use the website again.' };
    },
    async handBack() {
      const r = await o.client.handBack();
      if (!r.ok) return failed(r.code, r.message);
      took(r.data);
      if (st === 'running') { takenOver = false; why = null; field = null; if (control) { const g = await control.giveBack(); if (!g.ok) return { ok: false, code: g.code, said: g.said }; } }
      return { ok: true, said: st === 'running' ? 'Given back. Claude can go on.' : said() };
    },
    async forget(fo = {}) {
      if (!fo.confirm) { asking = 'forget'; return { ok: true, asked: true, said: 'Sign out of RunPod here and forget the sign-in? You will have to sign in again.' }; }
      asking = null;
      const r = await o.client.forget();
      if (!r.ok) return failed(r.code, r.message);
      session = null; problem = null; st = 'forgotten';
      log('the website sign-in was forgotten');
      return { ok: true, said: said() };
    },
    outside() {
      const url = session?.address && isAddress(session.address) ? session.address : home;
      return { ok: true, openUrl: url, said: `Opening ${url} in the phone's own browser.` };
    },
    state: () => ({ state: st, address: session?.address ?? '', takenOver, why: takenOver ? why ?? 'took_over' : null, field: takenOver ? field : null, problem, needsBrett: session?.needsBrett ?? null, picture, signedIn: session?.profile ? session.profile.kept : null }),
    pictureIs(s) { picture = s; },
    blocks: (bo = {}) => websiteBlocks(web, { narrow: !!bo.narrow, asking, home }),
  };
  return web;
}

/* ================================================================== the page */

const cmd = (local: string) => `runpod.${local}`;
const act = (id: string, label: string, local: string, more: Rec = {}): Rec => ({ id, label, command: cmd(local), address: address(id), ...more });

/** The Website section's page@1 blocks. Pure. */
export function websiteBlocks(web: Pick<Website, 'state'>, o: { narrow: boolean; asking?: null | 'forget'; home?: string }): Rec[] {
  const s = web.state();
  const I = WEBSITE_COMMAND_IDS;
  const off = s.state === 'unreachable' || s.state === 'denied';
  const why = off ? 'The browser service is not answering.' : undefined;
  const outside = act('outside', 'Open in the phone\'s browser', I.outside, { icon: 'external', hint: 'Opens this page in the phone\'s own browser, outside the app', say: true });
  const blocks: Rec[] = [
    { kind: 'head', id: 'website-head', title: WEBSITE_TITLE, text: 'RunPod\'s own site, live. Use it to sign in, pay, and do what the app cannot do for you.' },
    {
      kind: 'toolbar', id: 'website-toolbar', label: 'Website',
      groups: [
        { label: 'Go', items: [
          act('back', 'Back', I.back, { icon: 'arrow-left', hint: 'The page before this one', ...(why ? { disabled: why } : {}) }),
          act('reload', 'Reload', I.reload, { icon: 'refresh', hint: 'Load this page again', ...(why ? { disabled: why } : {}) }),
          act('home', 'Home', I.home, { icon: 'home', hint: 'RunPod\'s console home page', ...(why ? { disabled: why } : {}) }),
        ] },
        { label: 'Who drives', items: s.takenOver
          ? [act('claude', 'Give back', I.letClaude, { icon: 'robot', hint: 'Claude may use the website again', ...(s.state === 'needs_brett' ? { disabled: 'The site is asking for a person first' } : {}) })]
          : [act('takeover', 'Take over', I.takeOver, { icon: 'user', tone: 'primary', hint: 'The window is yours; Claude stops at once' })] },
        { label: 'More', items: [
          outside,
          act('forget', 'Sign out and forget', I.forget, { icon: 'sign-out', tone: 'danger', confirm: 'Sign out and forget the sign-in?', hint: 'Signs out of RunPod here and wipes the kept sign-in', ...(off ? { disabled: 'The browser service is not answering' } : {}) }),
        ] },
      ],
    },
    {
      kind: 'form', id: 'website-go', label: 'Go to an address', inline: true,
      fields: [{ id: 'address', kind: 'text', label: 'Address', placeholder: o.home ?? WEBSITE_HOME, value: s.address && s.address !== 'about:blank' ? s.address : '', wide: true }],
      actions: [act('go', 'Go', I.open, { fields: ['address'], tone: 'primary', hint: 'Open this address on RunPod\'s site', ...(why ? { disabled: why } : {}) })],
    },
  ];

  if (s.state === 'needs_brett') {
    const refused = s.needsBrett?.kind === 'browser_refused';
    blocks.push({
      kind: 'note', id: 'website-needs-brett', tone: 'warning', title: refused ? 'The site refuses this browser' : 'The site is asking for a person',
      text: `${s.needsBrett?.says ?? 'Answer it yourself on the picture below.'} The window is yours: Claude stopped and does not touch it. ${refused ? 'You can open the site in the phone\'s own browser instead.' : 'When you are done, give the window back.'}`,
      actions: [act('handback', 'Give back', I.handBack, { icon: 'check', tone: 'primary', hint: 'You answered it: Claude may go on' }), ...(refused ? [outside] : [])],
    });
  } else if (s.takenOver && s.why === 'secret_field') {
    blocks.push({
      kind: 'note', id: 'website-secret', tone: 'warning', title: 'Yours to type',
      text: `The site wants ${s.field?.kind === 'password' ? 'a password' : s.field?.kind === 'one-time code' ? 'a sign-in code' : s.field?.kind === 'key or secret' ? 'a key' : 'card details'}${s.field?.name ? ` (${s.field.name})` : ''}. Claude never types or reads it, so the window is yours. When you are done, give it back and Claude goes on.`,
      actions: [act('claude', 'Give back', I.letClaude, { icon: 'robot', tone: 'primary', hint: 'You typed it: Claude may go on' })],
    });
  } else if (s.state === 'unreachable') {
    blocks.push({
      kind: 'state', id: 'website-away', state: 'away', title: 'The website cannot be reached',
      text: 'The browser service on the server is not answering. The rest of the RunPod app keeps working. Try again, or open RunPod in the phone\'s own browser.',
      actions: [act('again', 'Try again', I.again, { icon: 'refresh', tone: 'primary' }), outside],
      ...(s.problem?.message ? { detail: s.problem.message.slice(0, 300) } : {}),
    });
  } else if (s.state === 'denied') {
    blocks.push({ kind: 'state', id: 'website-denied', state: 'denied', title: 'Not for this account', text: `${plainProblem(s.problem?.code ?? 'not_owner', '')} You can still open RunPod in the phone's own browser.`, actions: [outside] });
  } else if (s.state === 'forgotten') {
    blocks.push({ kind: 'state', id: 'website-forgotten', state: 'empty', title: 'Signed out', text: 'The sign-in is forgotten. Open the website again to sign in.', actions: [act('again', 'Open the website', I.again, { icon: 'sign-in', tone: 'primary' })] });
  } else if (s.state === 'off' || s.state === 'starting') {
    blocks.push({ kind: 'state', id: 'website-loading', state: 'loading', title: 'Opening RunPod', text: 'The browser on the server is starting. It takes a few seconds the first time.' });
  } else if (s.problem) {
    blocks.push({ kind: 'note', id: 'website-problem', tone: 'danger', title: 'That did not work', text: `${plainProblem(s.problem.code, s.problem.message)} Nothing else changed.` });
  }
  if (s.state === 'asleep') blocks.push({ kind: 'note', id: 'website-asleep', tone: 'muted', title: 'Asleep', text: 'Nobody was looking, so the browser went to sleep. It wakes on the same page as soon as the picture shows.' });

  if (s.state === 'running' || s.state === 'needs_brett' || s.state === 'asleep') {
    const pic = s.picture === 'reconnecting' ? { tone: 'warning', title: 'Connection lost', text: 'The picture comes back by itself as soon as the connection does. Nothing on the site was lost.' } : null;
    if (pic) blocks.push({ kind: 'note', id: 'website-reconnecting', ...pic, actions: [act('again', 'Connect now', I.again, { icon: 'refresh' })] });
    // the live picture: a section the page drawing gives to the viewer (`live` names it; mountViewer draws in it)
    const hint = o.narrow ? 'Tap to press, drag to scroll, pinch to zoom. Keyboard opens the phone\'s keyboard.' : 'Click to press, scroll to move down the page, Ctrl and scroll to zoom. Type straight in.';
    blocks.push({
      kind: 'section', id: 'website-live', title: 'RunPod\'s site, live', text: hint,
      live: { viewer: WEBSITE_VIEWER, address: s.address, state: s.state, picture: s.picture, narrow: o.narrow },
      actions: [act('keyboard', 'Keyboard', I.keyboard, { icon: 'edit', hint: 'Opens the phone\'s keyboard to type on the site' })],
      blocks: [{ kind: 'text', id: 'website-live-words', label: 'What the picture shows', text: s.picture === 'live' ? `Showing ${s.address || 'the site'}.` : s.picture === 'reconnecting' ? 'Connecting again…' : 'The picture is on its way.', tone: 'muted' }],
    });
    blocks.push({ kind: 'facts', id: 'website-facts', label: 'About this page', items: [
      { label: 'Page', value: s.address || 'none yet' },
      { label: 'Who drives', value: s.takenOver ? 'You' : 'Claude, when asked', chip: { label: s.takenOver ? 'You' : 'Claude', tone: s.takenOver ? 'accent' : 'muted' } },
      { label: 'Sign-in', value: s.signedIn === true ? 'Kept, sealed, for you only' : s.signedIn === false ? 'Not kept: you sign in again next time' : 'Not known yet' },
    ] });
  }
  return blocks;
}

/* ================================================================== the commands */

export type WebsiteRun = (args: Rec, o?: { run?: BusRun }) => Promise<WebsiteAnswer>;

/**
 * The section's commands, for the app to register as `runpod.website.*`. `words` (voice) is read where a value is
 * said rather than typed: "open the website at console.runpod.io/user/billing", "type hello".
 */
export function websiteCommands(web: Website): Record<string, WebsiteRun> {
  const I = WEBSITE_COMMAND_IDS;
  const s = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').trim();
  const addr = (a: Rec) => {
    const w = s(a.address ?? a.url ?? a.words).replace(/^(?:open|go to|show)\s+(?:the website\s+)?(?:at\s+)?/i, '');
    return !w ? '' : /^https:\/\//i.test(w) ? w : /^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(w) ? `https://${w}` : w;
  };
  return {
    [I.open]: (a) => web.openAt(addr(a)),
    [I.back]: () => web.back(),
    [I.reload]: () => web.reload(),
    [I.home]: () => web.home(),
    [I.type]: (a) => web.type(s(a.text ?? a.words).replace(/^type\s+/i, '')),
    [I.key]: (a) => web.key(s(a.key ?? a.words).replace(/^press\s+/i, '')),
    [I.tap]: (a) => web.tap(Number(a.x), Number(a.y)),
    [I.scroll]: (a) => web.scroll(Number(a.x) || 0, Number(a.y) || 0, Number(a.dy) || (/up/i.test(s(a.words)) ? -600 : 600)),
    [I.zoom]: async () => ({ ok: true, said: 'Pinch the picture to zoom it; the site itself is not changed.' }),
    [I.again]: () => web.refresh({ start: true }),
    [I.outside]: async () => web.outside(),
    [I.forget]: (a) => web.forget({ confirm: a.confirm === true || a.yes === true }),
    [I.handBack]: () => web.handBack(),
    [I.takeOver]: async () => web.takeOver(),
    [I.letClaude]: async () => web.letClaude(),
    [I.keyboard]: async () => ({ ok: true, keyboard: true, said: 'The keyboard is open: what you type goes to the site.' }),
  };
}

let shared: Website | null = null;
/** The app's one Website (set by the app when it has the host's route to the browser service). */
export const useWebsite = (w: Website | null): void => { shared = w; };
export const currentWebsite = (): Website | null => shared;

/**
 * Open the Website at this address: for the other parts of the app (the lessons). Puts the Website tab in view and
 * goes there. With no browser service it still answers, with the address to open in the phone's own browser.
 */
export async function openWebsiteAt(addr: string, o: { run?: BusRun; website?: Website | null } = {}): Promise<WebsiteAnswer> {
  const web = o.website ?? shared;
  await o.run?.(cmd('tab.show'), { tab: WEBSITE_TAB }).catch(() => undefined);
  if (!web) return { ok: false, code: 'not_available', openUrl: isAddress(addr) ? addr : WEBSITE_HOME, said: 'The website is not connected here. Open it in the phone\'s own browser.' };
  const r = await web.openAt(addr);
  return r.ok ? r : { ...r, openUrl: isAddress(addr) ? addr : WEBSITE_HOME };
}

/* ================================================================== the viewer on screen */

/**
 * Draws the live picture on `host` (the place the page drawing keeps for the `live` block): the picture, touch,
 * mouse, wheel, and a text field the phone's keyboard types into. Answers the remover. The picture keeps to the
 * host's width (no sideways page scroll), zoom and move are a transform inside it.
 */
export function mountViewer(host: any, o: { website: Website; client: Pick<BrowserClient, 'stream'>; document?: any; url?: { createObjectURL(b: any): string; revokeObjectURL(u: string): void }; timers?: Timers; onSaid?: (said: string) => void; highlighter?: Highlighter | null }): { remove(): void; keyboard(): void; link: PictureLink; highlight: { draw(): void } | null } {
  const doc = o.document ?? host.ownerDocument;
  const URLs = o.url ?? (globalThis as any).URL;
  const frame = doc.createElement('div');
  frame.className = 'axp-runpod-live';
  frame.setAttribute('role', 'application');
  frame.setAttribute('aria-label', 'RunPod\'s site, live. Tap to press, drag to scroll, pinch to zoom.');
  frame.setAttribute('data-axf-target', `${APP_ADDRESS}/tab:${WEBSITE_TAB}/live`);
  frame.tabIndex = 0;
  frame.style.touchAction = 'none';
  frame.style.overflow = 'hidden';
  frame.style.maxWidth = '100%';
  frame.style.position = 'relative';
  const img = doc.createElement('img');
  img.className = 'axp-runpod-live__picture';
  img.alt = 'The website, live';
  img.draggable = false;
  img.style.display = 'block';
  img.style.width = '100%';
  img.style.height = 'auto';
  img.style.transformOrigin = '50% 50%';
  const field = doc.createElement('textarea');
  field.className = 'fx-input axp-runpod-live__keys';
  field.setAttribute('aria-label', 'Type on the website');
  field.setAttribute('autocapitalize', 'off');
  field.setAttribute('autocomplete', 'off');
  field.setAttribute('spellcheck', 'false');
  field.setAttribute('enterkeyhint', 'send');
  field.style.position = 'absolute';
  field.style.opacity = '0';
  field.style.inset = '0';
  field.style.pointerEvents = 'none';
  frame.append(img, field);
  host.append(frame);
  // where Claude is about to press: drawn over the picture (highlight.ts), after the picture and the keyboard's field
  const highlighter = o.highlighter ?? currentHighlighter();
  let ring: { remove(): void; draw(): void } | null = null;

  let size = { width: 0, height: 0 };
  let url = '';
  let queue: Promise<unknown> = Promise.resolve();
  const say = (r: WebsiteAnswer) => { if (!r.ok) o.onSaid?.(r.said); };
  const then = (f: () => Promise<WebsiteAnswer>) => { queue = queue.then(f).then(say, () => undefined); };
  img.onload = () => { size = { width: img.naturalWidth, height: img.naturalHeight }; };

  const link = createPictureLink({
    client: o.client, timers: o.timers,
    onFrame(jpeg) {
      const next = URLs.createObjectURL(new Blob([jpeg as any], { type: 'image/jpeg' }));
      const old = url; url = next; img.src = next;
      if (old) URLs.revokeObjectURL(old);
    },
    onState(s) { o.website.pictureIs(s); frame.setAttribute('data-axf-picture', s); },
  });

  const box = (): Box => { const r = img.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; };
  const g = createGestures({
    box, frame: () => size,
    out: {
      tap: (x, y) => { then(() => o.website.tap(x, y)); field.focus({ preventScroll: true }); },
      scroll: (x, y, dy) => then(() => o.website.scroll(x, y, dy)),
      view: (v) => { img.style.transform = `translate(${v.panX * 100}%, ${v.panY * 100}%) scale(${v.zoom})`; ring?.draw(); },
    },
  });
  const on = (el: any, ev: string, fn: (e: any) => void, opts?: any) => { el.addEventListener(ev, fn, opts); return () => el.removeEventListener(ev, fn, opts); };
  let typed = '';
  const offs = [
    on(frame, 'pointerdown', (e) => { frame.setPointerCapture?.(e.pointerId); g.down(e.pointerId, e.clientX, e.clientY); }),
    on(frame, 'pointermove', (e) => g.move(e.pointerId, e.clientX, e.clientY)),
    on(frame, 'pointerup', (e) => g.up(e.pointerId, e.clientX, e.clientY)),
    on(frame, 'pointercancel', (e) => g.cancel(e.pointerId)),
    on(frame, 'wheel', (e) => { e.preventDefault(); g.wheel(e.clientX, e.clientY, e.deltaY, !!e.ctrlKey); }, { passive: false }),
    on(field, 'input', () => {
      const now = String(field.value ?? '');
      for (const i of keyboardInput(typed, now)) then(() => (i.kind === 'type' ? o.website.type(i.text) : o.website.key((i as any).key)));
      typed = now;
      if (now.length > 200) { field.value = ''; typed = ''; }
    }),
    on(field, 'keydown', (e) => {
      const k = keyOf(e.key);
      // Enter, Backspace on an empty field, the arrows and the rest: sent as keys (text comes through `input`)
      if (k && (k !== 'Backspace' || !field.value)) {
        if (k === 'Enter') { field.value = ''; typed = ''; }
        e.preventDefault();
        then(() => o.website.key(k));
      }
    }),
    on(frame, 'keydown', (e) => { if (e.target === frame && (e.key.length === 1 || keyOf(e.key))) { field.focus({ preventScroll: true }); } }),
  ];
  if (highlighter) {
    const rect = (el: any): Box => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; };
    ring = mountHighlight(frame, { highlighter, document: doc, box, area: () => rect(frame), frame: () => size, view: () => g.view() });
  }
  link.start();
  return {
    link,
    highlight: ring,
    keyboard() { field.style.pointerEvents = 'auto'; field.focus({ preventScroll: true }); },
    remove() { link.stop(); offs.forEach((f) => f()); ring?.remove(); if (url) URLs.revokeObjectURL(url); frame.remove(); },
  };
}
