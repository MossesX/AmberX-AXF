/**
 * The live picture and the input channel of one browser session (RunPod app, browser service core).
 *
 * The service drives Chromium over the DevTools protocol on a pipe (`--remote-debugging-pipe`: JSON messages ended
 * by a NUL byte), so no debugging port is ever open, not even inside the container.
 *
 *   picture  `Page.startScreencast` sends JPEG frames; every frame goes to every viewer of the session and is acked,
 *            so Chromium sends the next one only when the last was taken (backpressure).
 *   input    tap, typing, keys, scrolling, back, reload and go to an address become `Input.*` / `Page.*` calls.
 *   walls    every navigation (go to, back) and every request the page makes passes the `allowed(address)` hook
 *            first (`Fetch.requestPaused`); a refused one never leaves the browser. The next step fills the hook in
 *            (the site list and the internal addresses); here it is given by server.ts.
 */
import type { Readable, Writable } from 'node:stream';

export type Allowed = (address: string) => boolean | Promise<boolean>;

// ---- the DevTools pipe ------------------------------------------------------------------------------------------

type Handler = (params: any, sessionId?: string) => void;

export class CdpPipe {
  private next = 1;
  private waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private handlers = new Map<string, Set<Handler>>();
  private buffered = '';
  closed = false;

  constructor(private readonly input: Writable, output: Readable) {
    output.setEncoding('utf8');
    output.on('data', (chunk: string) => this.read(chunk));
    const close = () => this.close(new Error('the browser is gone'));
    output.on('end', close);
    output.on('close', close);
    input.on('error', () => close());
  }

  private read(chunk: string) {
    this.buffered += chunk;
    let at: number;
    while ((at = this.buffered.indexOf('\0')) >= 0) {
      const text = this.buffered.slice(0, at);
      this.buffered = this.buffered.slice(at + 1);
      let msg: any;
      try { msg = JSON.parse(text); } catch { continue; }
      if (typeof msg.id === 'number') {
        const w = this.waiting.get(msg.id);
        if (!w) continue;
        this.waiting.delete(msg.id);
        if (msg.error) w.reject(Object.assign(new Error(String(msg.error.message ?? 'cdp error')), { code: 'cdp_error' }));
        else w.resolve(msg.result ?? {});
      } else if (typeof msg.method === 'string') {
        for (const h of this.handlers.get(msg.method) ?? []) { try { h(msg.params ?? {}, msg.sessionId); } catch { /* a viewer's fault never stops the pipe */ } }
      }
    }
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 15000): Promise<T> {
    if (this.closed) return Promise.reject(Object.assign(new Error('the browser is gone'), { code: 'browser_gone' }));
    const id = this.next++;
    const msg: Record<string, unknown> = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(Object.assign(new Error(`${method} took too long`), { code: 'timeout' })); }, timeoutMs);
      timer.unref?.();
      this.waiting.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.input.write(JSON.stringify(msg) + '\0');
    });
  }

  on(method: string, h: Handler): () => void {
    let set = this.handlers.get(method);
    if (!set) this.handlers.set(method, (set = new Set()));
    set.add(h);
    return () => set!.delete(h);
  }

  close(err = new Error('closed')) {
    if (this.closed) return;
    this.closed = true;
    for (const w of this.waiting.values()) w.reject(Object.assign(err, { code: 'browser_gone' }));
    this.waiting.clear();
    for (const h of this.handlers.get('__closed') ?? []) { try { h({}); } catch { /* ignore */ } }
  }
}

// ---- one page: picture + input ----------------------------------------------------------------------------------

export interface Frame { jpeg: Buffer; width: number; height: number; at: number }
export type Viewer = (frame: Frame) => void;

export type Input =
  | { kind: 'tap'; x: number; y: number }
  | { kind: 'type'; text: string }
  | { kind: 'key'; key: 'Enter' | 'Backspace' | 'Tab' | 'Escape' | 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'Delete' | 'Home' | 'End' | 'PageUp' | 'PageDown' }
  | { kind: 'scroll'; x?: number; y?: number; dx?: number; dy: number }
  | { kind: 'back' }
  | { kind: 'reload' }
  | { kind: 'goto'; address: string };

const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' }, Backspace: { code: 'Backspace', keyCode: 8 }, Tab: { code: 'Tab', keyCode: 9 },
  Escape: { code: 'Escape', keyCode: 27 }, ArrowUp: { code: 'ArrowUp', keyCode: 38 }, ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 }, ArrowRight: { code: 'ArrowRight', keyCode: 39 }, Delete: { code: 'Delete', keyCode: 46 },
  Home: { code: 'Home', keyCode: 36 }, End: { code: 'End', keyCode: 35 }, PageUp: { code: 'PageUp', keyCode: 33 }, PageDown: { code: 'PageDown', keyCode: 34 },
};

const MAX_TEXT = 4000;

/** Thrown for input the channel will not take; `code` says why. */
export class InputError extends Error { constructor(public code: string, message: string) { super(message); } }

export interface PageStreamOptions { allowed: Allowed; width?: number; height?: number; quality?: number; everyNthFrame?: number }

export class PageStream {
  private viewers = new Set<Viewer>();
  private session = '';
  private casting = false;
  last: Frame | null = null;
  address = 'about:blank';

  private constructor(readonly cdp: CdpPipe, private readonly o: PageStreamOptions) {}

  /** Attaches to the browser's page (makes one if there is none) and turns the walls on. */
  static async open(cdp: CdpPipe, o: PageStreamOptions): Promise<PageStream> {
    const s = new PageStream(cdp, o);
    const { targetInfos = [] } = await cdp.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>('Target.getTargets');
    let page = targetInfos.find((t) => t.type === 'page');
    if (!page) { const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' }); page = { targetId, type: 'page', url: 'about:blank' }; }
    const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    s.session = sessionId;
    s.address = page.url || 'about:blank';
    cdp.on('Page.screencastFrame', (p, sid) => { if (sid === s.session) s.frame(p); });
    cdp.on('Page.frameNavigated', (p, sid) => { if (sid === s.session && !p.frame?.parentId && p.frame?.url) s.address = p.frame.url; });
    cdp.on('Fetch.requestPaused', (p, sid) => { if (sid === s.session) void s.wall(p); });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: o.width ?? 1280, height: o.height ?? 800, deviceScaleFactor: 1, mobile: false }, sessionId);
    return s;
  }

  /** The `allowed(address)` check on every request the page makes. A check that throws refuses. */
  private async wall(p: { requestId: string; request: { url: string } }) {
    let ok = false;
    try { ok = await this.o.allowed(p.request.url); } catch { ok = false; }
    if (ok) await this.cdp.send('Fetch.continueRequest', { requestId: p.requestId }, this.session).catch(() => {});
    else await this.cdp.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }, this.session).catch(() => {});
  }

  private frame(p: { data: string; sessionId: number; metadata?: { deviceWidth?: number; deviceHeight?: number } }) {
    const f: Frame = { jpeg: Buffer.from(p.data, 'base64'), width: p.metadata?.deviceWidth ?? 0, height: p.metadata?.deviceHeight ?? 0, at: Date.now() };
    this.last = f;
    for (const v of this.viewers) { try { v(f); } catch { this.viewers.delete(v); } }
    void this.cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }, this.session).catch(() => {});
  }

  /** Adds a viewer of the live picture; the screencast runs only while someone watches. Returns the remover. */
  watch(v: Viewer): () => void {
    this.viewers.add(v);
    if (this.last) { try { v(this.last); } catch { /* ignore */ } }
    if (!this.casting) {
      this.casting = true;
      void this.cdp.send('Page.startScreencast', { format: 'jpeg', quality: this.o.quality ?? 70, everyNthFrame: this.o.everyNthFrame ?? 1 }, this.session).catch(() => { this.casting = false; });
    }
    return () => {
      this.viewers.delete(v);
      if (!this.viewers.size && this.casting) { this.casting = false; void this.cdp.send('Page.stopScreencast', {}, this.session).catch(() => {}); }
    };
  }

  get watching(): number { return this.viewers.size; }

  /** Goes to an address, after the `allowed` check (refused: nothing is sent to the browser). */
  async goto(address: string): Promise<void> {
    let url: URL;
    try { url = new URL(address); } catch { throw new InputError('bad_address', 'that is not a web address'); }
    if (!(await this.check(url.href))) throw new InputError('not_allowed', 'that address is not allowed');
    const r = await this.cdp.send<{ errorText?: string }>('Page.navigate', { url: url.href }, this.session);
    if (r.errorText && r.errorText !== 'net::ERR_ABORTED') throw new InputError('navigation_failed', r.errorText);
    this.address = url.href;
  }

  private async check(address: string): Promise<boolean> {
    try { return await this.o.allowed(address); } catch { return false; }
  }

  /** One piece of input from the desktop. */
  async input(i: Input): Promise<void> {
    const s = this.session;
    switch (i?.kind) {
      case 'tap': {
        const x = num(i.x); const y = num(i.y);
        await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, s);
        await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, s);
        await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, s);
        return;
      }
      case 'type': {
        const text = String(i.text ?? '');
        if (!text) return;
        if (text.length > MAX_TEXT) throw new InputError('too_long', `type at most ${MAX_TEXT} characters at a time`);
        await this.cdp.send('Input.insertText', { text }, s);
        return;
      }
      case 'key': {
        const k = KEYS[i.key];
        if (!k) throw new InputError('bad_key', 'that key is not one the channel takes');
        const base = { key: i.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode };
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...(k.text ? { text: k.text } : {}) }, s);
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, s);
        return;
      }
      case 'scroll': {
        await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: num(i.x ?? 0), y: num(i.y ?? 0), deltaX: num(i.dx ?? 0), deltaY: num(i.dy) }, s);
        return;
      }
      case 'back': {
        const h = await this.cdp.send<{ currentIndex: number; entries: { id: number; url: string }[] }>('Page.getNavigationHistory', {}, s);
        const prev = h.entries?.[h.currentIndex - 1];
        if (!prev) return;
        if (!(await this.check(prev.url))) throw new InputError('not_allowed', 'that address is not allowed');
        await this.cdp.send('Page.navigateToHistoryEntry', { entryId: prev.id }, s);
        return;
      }
      case 'reload': { await this.cdp.send('Page.reload', {}, s); return; }
      case 'goto': { await this.goto(String(i.address ?? '')); return; }
      default: throw new InputError('bad_input', 'that is not a kind of input the channel takes');
    }
  }
}

function num(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > 100000) throw new InputError('bad_input', 'a position or distance is not a number');
  return n;
}

// ---- the picture over HTTP --------------------------------------------------------------------------------------

export const STREAM_BOUNDARY = 'axfframe';

/** One frame as a part of a `multipart/x-mixed-replace` stream (shows live in an <img> on the desktop). */
export function framePart(f: Frame): Buffer {
  const head = `--${STREAM_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${f.jpeg.length}\r\n\r\n`;
  return Buffer.concat([Buffer.from(head), f.jpeg, Buffer.from('\r\n')]);
}
