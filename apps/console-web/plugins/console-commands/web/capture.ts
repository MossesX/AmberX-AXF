/**
 * Console screenshots (console-command@1 op `screenshot`).
 *
 * On the phone (the console-droid shell) the image is the screen's real pixels, copied natively by the app (see
 * nativeFrame below), so scrolling panes, plugin content, grids, badges, open dialogs and menus and animations
 * mid-frame come out exactly as shown; optionally the whole scrolling pane, stitched from real frames. `capture: 'native'`.
 * When the shell can't capture (no screenshot call, an error, a frame blank twice) the answer says why; no image is sent.
 *
 * Anywhere else (a desktop browser can't read its own pixels) it falls back to a re-render and says so
 * (`capture: 'page'` with a note): a small DOM-to-canvas capture, no library. The page is cloned
 * with what CSS can't see carried over (form values, scroll offsets of inner panes, canvases), wrapped with the page's
 * own stylesheets in an SVG foreignObject, drawn onto a canvas and encoded as PNG. The whole viewport is captured, or
 * the part one element covers (cloning the whole page keeps every ancestor selector working for that element).
 *
 * Limits of the approach: fonts and images loaded from URLs inside the clone may fall back (an SVG image loads nothing
 * from the network), and a browser that taints foreignObject canvases (Safari) cannot export the image; the error says so.
 * Password and secret inputs are never copied into the image.
 */
import { CONSOLE_SHOT_MAX_BYTES, CONSOLE_SHOT_MAX_WIDTH } from '@console/axf/core/engines/console-commands.mjs';
import { nativeFailure, shotPlan, shotProblem, type ShotPart } from './shotcheck.mjs';

const XHTML = 'http://www.w3.org/1999/xhtml';
const SKIP = new Set(['SCRIPT', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META']);
/** The smallest scale tried when the PNG is over the byte limit. */
const MIN_SCALE = 0.35;
/**
 * The longest a capture may take (find the element, draw, encode, upload) before the console answers that it failed.
 * Under the server's SHOT_WORK_S, so a console that said it is working always answers before the server moves on.
 */
export const CAPTURE_TIMEOUT_MS = 20_000;

/**
 * Wait until what was opened just before is painted: two animation frames, or a short timer. A tab in the background
 * runs no animation frames at all, and waiting on them alone left a screenshot there unanswered for good.
 */
export function painted(fallbackMs = 150): Promise<void> {
  return new Promise<void>((resolve) => {
    const t = setTimeout(resolve, fallbackMs);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); resolve(); }));
  });
}

/** `work`, or a rejection saying what took too long after `ms`. */
export function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { t = setTimeout(() => reject(new Error(`${what} took longer than ${Math.round(ms / 1000)} s`)), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(t));
}

/** How the image was made: `native` = the phone app's real pixels; `page` = a re-render of the page's code. */
export type CaptureKind = 'native' | 'page';
/** A capture; `note` says plainly when it is not the real screen (a re-render), or was cut short. */
export interface Capture { blob: Blob; width: number; height: number; scale: number; capture: CaptureKind; note?: string }

/** The page's stylesheets as text (same-origin ones; a cross-origin sheet's rules can't be read). `:root` is the html element of the clone. */
function pageCss(): string {
  const out: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try { for (const rule of Array.from(sheet.cssRules)) out.push(rule.cssText); } catch { /* cross-origin sheet */ }
  }
  return out.join('\n').replace(/:root\b/g, 'html');
}

const secret = (el: HTMLInputElement) => el.type === 'password' || el.autocomplete === 'current-password' || el.autocomplete === 'new-password' || el.dataset.secret !== undefined;

/** Carry over what the clone loses: input values, checked boxes, selected options, canvases, inner scroll offsets. */
function carry(src: Element, dst: Element): void {
  if (src instanceof HTMLCanvasElement) {
    try {
      const img = document.createElement('img');
      img.src = src.toDataURL();
      for (const a of Array.from(src.attributes)) if (a.name !== 'width' && a.name !== 'height') img.setAttribute(a.name, a.value);
      img.width = src.clientWidth || src.width;
      img.height = src.clientHeight || src.height;
      dst.replaceWith(img);
    } catch { /* a tainted canvas stays blank */ }
    return;
  }
  if (src instanceof HTMLInputElement) {
    if (src.type === 'checkbox' || src.type === 'radio') { if (src.checked) dst.setAttribute('checked', ''); else dst.removeAttribute('checked'); }
    else dst.setAttribute('value', secret(src) ? (src.value ? '••••••••' : '') : src.value);
  } else if (src instanceof HTMLTextAreaElement) dst.textContent = src.value;
  else if (src instanceof HTMLSelectElement) {
    Array.from(src.options).forEach((o, i) => { const d = (dst as HTMLSelectElement).options[i]; if (d) { if (o.selected) d.setAttribute('selected', ''); else d.removeAttribute('selected'); } });
  }
  const srcKids = Array.from(src.children);
  const dstKids = Array.from(dst.children);
  if ((src.scrollTop || src.scrollLeft) && dst instanceof HTMLElement) {
    dst.style.overflow = 'hidden';
    for (const k of dstKids) if (k instanceof HTMLElement) k.style.translate = `${-src.scrollLeft}px ${-src.scrollTop}px`;
  }
  srcKids.forEach((k, i) => {
    const d = dstKids[i];
    if (!d) return;
    if (SKIP.has(k.tagName) || k.tagName === 'IFRAME' || k.tagName === 'VIDEO') { if (SKIP.has(k.tagName)) d.remove(); else d.replaceWith(document.createElement('div')); return; }
    carry(k, d);
  });
}

/** The page as an XHTML string laid out at the viewport size. */
function pageMarkup(vw: number, vh: number): string {
  const html = document.createElementNS(XHTML, 'html');
  for (const a of Array.from(document.documentElement.attributes)) html.setAttribute(a.name, a.value);
  html.setAttribute('style', `${document.documentElement.getAttribute('style') ?? ''};width:${vw}px;height:${vh}px;overflow:hidden;margin:0`);
  const style = document.createElementNS(XHTML, 'style');
  style.textContent = pageCss();
  const body = document.body.cloneNode(true) as HTMLElement;
  carry(document.body, body);
  if (window.scrollX || window.scrollY) body.style.translate = `${-window.scrollX}px ${-window.scrollY}px`;
  html.append(style, body);
  return new XMLSerializer().serializeToString(html);
}

const loadImage = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('the browser could not draw the page'));
  img.src = src;
});

const toPng = (canvas: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) => {
  try { canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('the browser returned no image'))), 'image/png'); } catch (e) {
    reject(new Error((e as Error)?.name === 'SecurityError' ? 'this browser blocks reading back a drawn page (Safari does); capture from Chrome or Firefox' : String((e as Error)?.message ?? e)));
  }
});

/** A capture that came back blank or half-drawn where the page shows content: answered with why, never sent. */
export class BlankShot extends Error {}

/**
 * What the page shows that a screenshot must not lose, in CSS pixels: the main pane and every open dialog, each
 * flagged with whether it holds text or pictures (an empty pane may well be one flat colour).
 */
function contentParts(): ShotPart[] {
  const out: ShotPart[] = [];
  const add = (name: string, n: Element | null) => {
    if (!(n instanceof HTMLElement)) return;
    const r = n.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || getComputedStyle(n).visibility === 'hidden') return;
    const content = (n.innerText ?? '').trim().length > 0 || !!n.querySelector('img, canvas, svg, video');
    out.push({ name, x: r.left, y: r.top, w: r.width, h: r.height, content });
  };
  add('the main pane', document.querySelector('main, [role="main"]'));
  document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]').forEach((d, i, all) => add(all.length > 1 ? `dialog ${i + 1}` : 'the open dialog', d));
  return out;
}

/** `parts` (CSS pixels) as image pixels of a capture of the region at (`x`, `y`) drawn `k` image pixels per CSS pixel. */
const partsIn = (parts: ShotPart[], x: number, y: number, k: number): ShotPart[] => parts.map((p) => ({ ...p, x: (p.x - x) * k, y: (p.y - y) * k, w: p.w * k, h: p.h * k }));

/** Throw BlankShot when the drawn canvas is blank where `parts` (canvas pixels) show content. */
function checkDrawn(ctx: CanvasRenderingContext2D, w: number, h: number, parts: ShotPart[]): void {
  let data: Uint8ClampedArray;
  try { data = ctx.getImageData(0, 0, w, h).data; } catch { return; /* a tainted canvas: toPng says why */ }
  const problem = shotProblem(data, w, h, parts);
  if (problem) throw new BlankShot(problem);
}

/**
 * Draw `src` (its `sw`×`sh` pixels) at `scale` and encode it, smaller until it is under the byte limit. `parts` (source
 * pixels): checked on the first drawing, so a blank capture is refused before it is encoded.
 */
async function encode(src: CanvasImageSource, sw: number, sh: number, scale: number, bg: string, capture: CaptureKind, note?: string, parts: ShotPart[] = []): Promise<Capture> {
  for (let first = true; ; first = false) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(sw * scale));
    canvas.height = Math.max(1, Math.round(sh * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('this browser has no 2D canvas');
    if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, canvas.width, canvas.height); }
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
    if (first) checkDrawn(ctx, canvas.width, canvas.height, partsIn(parts, 0, 0, canvas.width / sw));
    const blob = await toPng(canvas);
    if (blob.size <= CONSOLE_SHOT_MAX_BYTES) return { blob, width: canvas.width, height: canvas.height, scale: Math.round(scale * 100) / 100, capture, ...(note ? { note } : {}) };
    if (scale <= MIN_SCALE) throw new Error(`the screenshot stays over ${Math.round(CONSOLE_SHOT_MAX_BYTES / 1e6)} MB even small; capture one panel instead`);
    scale = Math.max(MIN_SCALE, scale * 0.7);
  }
}

/* ---- native: the console-droid shell's real pixels ---------------------------------------------------------------- */

/**
 * The shell's screenshot call (apps/console-droid NativeBridge, shell feature `screenshot`):
 *   axfNativeHost.screenshot('{"id":"<id>","maxWidth":1600}')
 * The shell copies the real pixels of the WebView's own area (PixelCopy of the window cropped to the WebView, or the
 * WebView drawn to a bitmap), so the image covers exactly this page's viewport, whatever is open or mid-animation.
 * It answers either at once with `{ok:true, png:<base64>, width, height}`, or `{ok:true, pending:true}` and later an
 * `axf-native` event `{type:'screenshot', data:{id, ok, png?, width?, height?, error?}}`. A shell without the call
 * (an older app, or a desktop browser with no shell) leaves the re-render below to do the job, flagged as one.
 */
interface ShotHost { screenshot?: (json: string) => string }
interface NativeFrame { ok?: boolean; id?: string; png?: string; width?: number; height?: number; error?: string; pending?: boolean }
const shotHost = (): ShotHost | undefined => (typeof window !== 'undefined' ? (window as unknown as { axfNativeHost?: ShotHost }).axfNativeHost : undefined);

/** Can this page get its real pixels from the shell around it? */
export const nativeCaptureAvailable = (): boolean => typeof shotHost()?.screenshot === 'function';

/** The longest one native frame may take before the capture gives up on the shell. */
const NATIVE_FRAME_MS = 6_000;
/** Full-length captures: at most this many frames, and never taller than a canvas may be. */
const STITCH_MAX_FRAMES = 24;
const STITCH_MAX_PX = 16_000;

const parse = (s: unknown): NativeFrame => { try { return (typeof s === 'string' ? JSON.parse(s) : s) as NativeFrame ?? {}; } catch { return { ok: false, error: 'the phone app answered something unreadable' }; } };

async function pngBitmap(b64: string): Promise<ImageBitmap> {
  const bin = atob(b64.replace(/^data:image\/png;base64,/, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return createImageBitmap(new Blob([bytes], { type: 'image/png' }));
}

/** One real frame of the WebView from the shell, as a bitmap that maps onto the viewport. */
function nativeFrame(): Promise<ImageBitmap> {
  const host = shotHost();
  if (!host?.screenshot) return Promise.reject(new Error('the phone app has no screenshot call (update the console app)'));
  const id = `shot-${Math.random().toString(36).slice(2, 10)}`;
  return new Promise<ImageBitmap>((resolve, reject) => {
    let done = false;
    const finish = (f: NativeFrame) => {
      if (done) return;
      done = true;
      window.removeEventListener('axf-native', onEvent);
      clearTimeout(timer);
      if (!f.ok || !f.png) { reject(new Error(f.error || 'the phone app returned no image')); return; }
      pngBitmap(f.png).then(resolve, () => reject(new Error('the phone app sent an image the page could not read')));
    };
    const onEvent = (e: Event) => {
      const d = (e as CustomEvent<{ type?: string; data?: unknown }>).detail;
      if (d?.type !== 'screenshot') return;
      const f = parse(d.data);
      if (f.id === undefined || f.id === id) finish(f);
    };
    window.addEventListener('axf-native', onEvent);
    const timer = setTimeout(() => finish({ ok: false, error: `the phone app took longer than ${NATIVE_FRAME_MS / 1000} s to capture the screen` }), NATIVE_FRAME_MS);
    let first: NativeFrame;
    try { first = parse(host.screenshot!(JSON.stringify({ id, maxWidth: CONSOLE_SHOT_MAX_WIDTH }))); } catch (e) { first = { ok: false, error: String((e as Error)?.message ?? e) }; }
    if (!first.ok || first.png || !first.pending) finish(first);
  });
}

/** The viewport rectangle `el` shows (clipped to the screen), or the whole viewport. */
function visibleRect(el: Element | null, vw: number, vh: number, what: string): { x: number; y: number; w: number; h: number } {
  if (!el) return { x: 0, y: 0, w: vw, h: vh };
  const r = el.getBoundingClientRect();
  const x = Math.max(0, r.left), y = Math.max(0, r.top);
  const w = Math.min(vw, r.right) - x, h = Math.min(vh, r.bottom) - y;
  if (w < 1 || h < 1) throw new Error(`${what} is not on screen (scrolled away or hidden)`);
  return { x, y, w, h };
}

/**
 * The real pixels of the viewport, or the part `el` covers, scaled to at most CONSOLE_SHOT_MAX_WIDTH wide. A frame that
 * comes back blank where the page shows content (the WebView not drawn yet, mid-way through a transition) is taken
 * once more after the next paint; blank twice is an error saying where.
 */
async function captureNative(el: Element | null, what: string, vw: number, vh: number, bg: string): Promise<Capture> {
  try { return await captureNativeOnce(el, what, vw, vh, bg); } catch (e) {
    if (!(e instanceof BlankShot)) throw e;
    await painted(400);
    return captureNativeOnce(el, what, vw, vh, bg);
  }
}

async function captureNativeOnce(el: Element | null, what: string, vw: number, vh: number, bg: string): Promise<Capture> {
  const rect = visibleRect(el, vw, vh, what);
  const parts = contentParts();
  const frame = await nativeFrame();
  try {
    const k = frame.width / vw; // image pixels per CSS pixel (the shell may have scaled it down)
    const sw = Math.max(1, Math.round(rect.w * k)), sh = Math.max(1, Math.round(rect.h * k));
    const crop = document.createElement('canvas');
    crop.width = sw; crop.height = sh;
    const ctx = crop.getContext('2d');
    if (!ctx) throw new Error('this browser has no 2D canvas');
    ctx.drawImage(frame, Math.round(rect.x * k), Math.round(rect.y * k), sw, sh, 0, 0, sw, sh);
    return await encode(crop, sw, sh, Math.min(1, CONSOLE_SHOT_MAX_WIDTH / sw), bg, 'native', undefined, partsIn(parts, rect.x, rect.y, k));
  } finally { frame.close(); }
}

/** The pane that scrolls `el` (or the page's main scrolling pane): the element a full-length capture walks down. */
function scrollPane(el: Element | null): HTMLElement | null {
  const scrolls = (n: Element): n is HTMLElement => n instanceof HTMLElement && n.scrollHeight > n.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(n).overflowY);
  for (let n: Element | null = el; n; n = n.parentElement) if (scrolls(n)) return n;
  if (el && scrolls(el)) return el;
  const main = document.querySelector('main, [role="main"]');
  if (main) { if (scrolls(main)) return main; for (const n of Array.from(main.querySelectorAll('*'))) if (scrolls(n)) return n; }
  const doc = document.scrollingElement;
  return doc instanceof HTMLElement && doc.scrollHeight > doc.clientHeight + 1 ? doc : null;
}

/**
 * Full length: walk the scrolling pane down a screen at a time, take a real frame at each stop, and stitch the pane's
 * part of each frame into one tall image. The pane is scrolled back to where it was afterwards.
 */
async function captureNativeFull(el: Element | null, what: string, vw: number, vh: number, bg: string): Promise<Capture> {
  const pane = scrollPane(el);
  if (!pane) return captureNative(el, what, vw, vh, bg);
  const isDoc = pane === document.scrollingElement;
  const rect = isDoc ? { x: 0, y: 0, w: vw, h: vh } : visibleRect(pane, vw, vh, what);
  const start = pane.scrollTop;
  const total = pane.scrollHeight;
  const step = Math.max(1, Math.floor(rect.h));
  let out: HTMLCanvasElement | null = null;
  let k = 1;
  try {
    for (let i = 0, top = 0; i < STITCH_MAX_FRAMES; i++, top += step) {
      pane.scrollTop = top;
      await painted();
      const at = pane.scrollTop; // clamped at the bottom: the last frame overlaps the one before it
      const frame = await nativeFrame();
      try {
        if (!out) {
          k = frame.width / vw;
          out = document.createElement('canvas');
          out.width = Math.max(1, Math.round(rect.w * k));
          out.height = Math.max(1, Math.min(STITCH_MAX_PX, Math.round(total * k)));
        }
        const ctx = out.getContext('2d');
        if (!ctx) throw new Error('this browser has no 2D canvas');
        const sh = Math.round(rect.h * k);
        ctx.drawImage(frame, Math.round(rect.x * k), Math.round(rect.y * k), out.width, sh, 0, Math.round(at * k), out.width, sh);
      } finally { frame.close(); }
      if (at + rect.h >= total - 1 || Math.round((at + rect.h) * k) >= STITCH_MAX_PX) break;
    }
  } finally { pane.scrollTop = start; }
  if (!out) throw new Error('the phone app returned no image');
  return encode(out, out.width, out.height, Math.min(1, CONSOLE_SHOT_MAX_WIDTH / out.width), bg, 'native', Math.round(total * k) > STITCH_MAX_PX ? 'cut at the longest image a canvas holds' : undefined);
}

/* ---- page: a re-render of the page's code (desktop browsers) ------------------------------------------------------ */

export interface CaptureOptions {
  /** Full length on the phone: scroll the pane `el` sits in (or the main pane) and stitch real frames. */
  full?: boolean;
}

/**
 * Capture the viewport, or the part of it `el` covers, as a PNG at most CONSOLE_SHOT_MAX_WIDTH wide and
 * CONSOLE_SHOT_MAX_BYTES big (it is drawn smaller until it fits). `what` names it in errors.
 *
 * Inside the console app (console-droid) the shell hands over the screen's real pixels: `capture: 'native'`. In a
 * desktop browser the page can't read its own pixels, so it re-renders its own markup and says so: `capture: 'page'`
 * with a note. On the phone a failed native capture is an error saying why, never a re-render; and any capture that
 * comes back blank where the main pane or an open dialog shows content is refused with where (shotcheck.mjs).
 */
export async function capturePage(el: Element | null, what: string, opts: CaptureOptions = {}): Promise<Capture> {
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = document.documentElement.clientHeight || window.innerHeight;
  const bg = getComputedStyle(document.body).backgroundColor || getComputedStyle(document.documentElement).backgroundColor;
  const plan = shotPlan({ shell: onPhoneShell(), native: nativeCaptureAvailable() });
  if (plan.error) throw new Error(nativeFailure(plan.error));
  if (plan.kind === 'native') {
    // on the phone only the real pixels go out: a re-render there drew panes blank, so a failure says why instead
    try { return await (opts.full ? captureNativeFull(el, what, vw, vh, bg) : captureNative(el, what, vw, vh, bg)); } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      if (/not on screen/.test(msg)) throw e;
      throw new Error(nativeFailure(msg));
    }
  }
  return capturePageRender(el, what, vw, vh, bg, 'a desktop browser cannot read its own pixels; this is a re-render of the page, not its real pixels');
}

/** Is this page inside the console app's shell on the phone (console-droid), with or without its screenshot call? */
const onPhoneShell = (): boolean => !!shotHost();

async function capturePageRender(el: Element | null, what: string, vw: number, vh: number, bg: string, note: string): Promise<Capture> {
  const { x, y, w, h } = visibleRect(el, vw, vh, what);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${x} ${y} ${w} ${h}"><foreignObject x="0" y="0" width="${vw}" height="${vh}">${pageMarkup(vw, vh)}</foreignObject></svg>`;
  const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  // a decoded image draws at once (some browsers fire onload before an SVG image can be drawn)
  try { await img.decode(); } catch { /* drawImage still works or the error below says why */ }
  return encode(img, w, h, Math.min(window.devicePixelRatio || 1, CONSOLE_SHOT_MAX_WIDTH / w), bg, 'page', note, partsIn(contentParts(), x, y, 1));
}
