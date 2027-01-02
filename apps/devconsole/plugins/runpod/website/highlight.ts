/**
 * The highlight before Claude presses: a large ring over the live picture, where Claude is about to press, shown
 * first and for long enough to be seen (and to Take over) before the press is sent.
 *
 *   const hl = createHighlighter({ locate: (name) => spotOf(name) });   // a named thing → where it is on the site
 *   await hl.show({ x: 640, y: 400 }, { says: 'Deploy' })               // a spot, in the site's own pixels
 *   await hl.show({ name: 'Deploy' })                                     // or a named thing (a button, a field)
 *   hl.clear()
 *   highlightSpot({ x, y }) / highlightSpot({ name })                     // the export the rest of the app uses
 *
 * `show` answers once the ring has been up for `leadMs` (or at once with `shown: false` when it was cut short: Brett
 * took over, a new highlight came, or it was cleared). The viewer (`viewer.ts`) draws it over the picture with
 * `mountHighlight`; the controller (`createWebsite`) shows it before every press of Claude's and presses only if the
 * ring stayed up and Claude still may act.
 *
 * The ring does not move by itself (nothing to follow the reduce-motion setting for but its fade, which is the
 * theme's motion token). Sizes and colours are tokens. Nothing is stored.
 */
import type { Box, Timers, View } from './viewer';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** How long the ring is up before the press (ms). Long enough to see it and to Take over. */
export const HIGHLIGHT_LEAD_MS = 900;
/** How long it stays after the press, so the eye can follow what happened. */
export const HIGHLIGHT_LINGER_MS = 600;

export type HighlightTarget = { x: number; y: number } | { name: string };
export interface Spot { x: number; y: number; /** the thing's own size, when it is known (site pixels) */ width?: number; height?: number }
export interface HighlightNow { spot: Spot; says: string; name: string | null; phase: 'before' | 'pressing'; at: number }
export type HighlightAnswer = { ok: true; shown: boolean; spot: Spot } | { ok: false; code: 'not_found' | 'bad_spot'; said: string };

export interface Highlighter {
  /** shows the ring and answers once it has been up long enough (`shown: false` when cut short) */
  show(target: HighlightTarget, o?: { says?: string; signal?: AbortSignal | null; leadMs?: number }): Promise<HighlightAnswer>;
  /** the press is being sent now: the ring stays a moment, then goes */
  pressing(): void;
  clear(): void;
  current(): HighlightNow | null;
  onChange(fn: (h: HighlightNow | null) => void): () => void;
}

const realTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t as any) };
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);

/** Where a spot or a named thing is, in the site's pixels, or why not. Pure. */
export function resolveTarget(t: HighlightTarget, locate?: (name: string) => Spot | null | undefined): Spot | { code: 'not_found' | 'bad_spot'; said: string } {
  if (t && typeof t === 'object' && 'name' in t) {
    const name = String(t.name ?? '').trim();
    const s = name && locate ? locate(name) : null;
    if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.y)) return { code: 'not_found', said: `"${name || 'that'}" is not on the page, so nothing is highlighted.` };
    return { x: Math.round(s.x), y: Math.round(s.y), ...(s.width ? { width: s.width } : {}), ...(s.height ? { height: s.height } : {}) };
  }
  const x = num((t as any)?.x);
  const y = num((t as any)?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) return { code: 'bad_spot', said: 'That spot is not on the page.' };
  return { x: Math.round(x), y: Math.round(y) };
}

export function createHighlighter(o: { locate?: (name: string) => Spot | null | undefined; timers?: Timers; leadMs?: number; lingerMs?: number; now?: () => number } = {}): Highlighter {
  const timers = o.timers ?? realTimers;
  const clock = o.now ?? Date.now;
  let now: HighlightNow | null = null;
  let gen = 0;
  let wait: { timer: unknown; done: (shown: boolean) => void } | null = null;
  let linger: unknown = null;
  const listeners = new Set<(h: HighlightNow | null) => void>();
  const tell = () => { for (const f of [...listeners]) { try { f(now); } catch { /* a listener never stops a press */ } } };
  const cut = () => { if (wait) { timers.clear(wait.timer); const d = wait.done; wait = null; d(false); } };
  const stopLinger = () => { if (linger) timers.clear(linger); linger = null; };

  const h: Highlighter = {
    show(target, so = {}) {
      const s = resolveTarget(target, o.locate);
      if ('code' in s) return Promise.resolve({ ok: false, code: s.code, said: s.said });
      cut(); stopLinger();
      const mine = ++gen;
      now = { spot: s, says: String(so.says ?? '').slice(0, 80), name: 'name' in target ? String(target.name) : null, phase: 'before', at: clock() };
      tell();
      if (so.signal?.aborted) { h.clear(); return Promise.resolve({ ok: true, shown: false, spot: s }); }
      return new Promise((resolve) => {
        const done = (shown: boolean) => { so.signal?.removeEventListener?.('abort', onAbort); resolve({ ok: true, shown, spot: s }); };
        const onAbort = () => { if (mine === gen) h.clear(); };
        so.signal?.addEventListener?.('abort', onAbort);
        wait = { timer: timers.set(() => { wait = null; done(mine === gen && !!now); }, Math.max(0, so.leadMs ?? o.leadMs ?? HIGHLIGHT_LEAD_MS)), done };
      });
    },
    pressing() {
      if (!now) return;
      now = { ...now, phase: 'pressing' };
      tell();
      const mine = gen;
      stopLinger();
      linger = timers.set(() => { linger = null; if (mine === gen) { now = null; tell(); } }, o.lingerMs ?? HIGHLIGHT_LINGER_MS);
    },
    clear() { gen++; cut(); stopLinger(); if (now) { now = null; tell(); } },
    current: () => now,
    onChange(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
  return h;
}

/* ------------------------------------------------------------------ where it is drawn */

/**
 * A spot of the site (its pixels) to where it shows on the picture (client pixels): the opposite of `toPage`
 * (viewer.ts), with the same fit, zoom and move. Pure.
 */
export function fromPage(p: { x: number; y: number }, box: Box, frame: { width: number; height: number }, view: View = { zoom: 1, panX: 0, panY: 0 }): { x: number; y: number } | null {
  if (!(box.width > 0 && box.height > 0 && frame.width > 0 && frame.height > 0)) return null;
  const scale = Math.min(box.width / frame.width, box.height / frame.height);
  const ox = box.left + (box.width - frame.width * scale) / 2;
  const oy = box.top + (box.height - frame.height * scale) / 2;
  const ux = ox + p.x * scale;
  const uy = oy + p.y * scale;
  const cx = box.left + box.width / 2 + view.panX * box.width;
  const cy = box.top + box.height / 2 + view.panY * box.height;
  return { x: (ux - box.left - box.width / 2) * view.zoom + cx, y: (uy - box.top - box.height / 2) * view.zoom + cy };
}

/** Where the ring goes inside the picture's place, as shares of it (0..1), or null when it is out of view. Pure. */
export function ringPlace(spot: Spot, box: Box, area: Box, frame: { width: number; height: number }, view?: View): { left: number; top: number } | null {
  const c = fromPage(spot, box, frame, view);
  if (!c || !(area.width > 0 && area.height > 0)) return null;
  const left = (c.x - area.left) / area.width;
  const top = (c.y - area.top) / area.height;
  if (left < 0 || top < 0 || left > 1 || top > 1) return null;
  return { left, top };
}

/**
 * Draws the highlighter's ring on `host` (the viewer's frame). The ring is large (several rows tall, at the
 * theme's spacing), the accent colour with a soft fill, and a word under it saying what Claude is about to press;
 * a screen reader hears it (`aria-live`). Answers the remover.
 */
export function mountHighlight(host: any, o: { highlighter: Highlighter; document?: any; box(): Box; area(): Box; frame(): { width: number; height: number }; view(): View }): { remove(): void; draw(): void } {
  const doc = o.document ?? host.ownerDocument;
  const ring = doc.createElement('div');
  ring.className = 'axp-runpod-highlight';
  ring.setAttribute('aria-hidden', 'true');
  ring.setAttribute('data-axf-target', 'view:amberx-desktop/panel:runpod/tab:website/highlight');
  const s = ring.style;
  s.position = 'absolute';
  s.pointerEvents = 'none';
  s.display = 'none';
  s.width = 'calc(var(--fx-row-h) * 2)';
  s.height = 'calc(var(--fx-row-h) * 2)';
  s.transform = 'translate(-50%, -50%)';
  s.borderRadius = '50%';
  s.border = 'calc(var(--fx-border-w) * 3) solid var(--fx-accent)';
  s.background = 'color-mix(in srgb, var(--fx-accent) calc(var(--fx-opacity-tint) * 100%), transparent)';
  s.boxShadow = '0 0 0 var(--fx-space) color-mix(in srgb, var(--fx-accent) calc(var(--fx-opacity-muted) * 100%), transparent)';
  s.transition = 'opacity var(--fx-motion) var(--fx-ease)';
  const word = doc.createElement('span');
  word.className = 'fx-chip axp-runpod-highlight__says';
  word.style.position = 'absolute';
  word.style.top = '100%';
  word.style.left = '50%';
  word.style.transform = 'translate(-50%, var(--fx-space))';
  word.style.whiteSpace = 'nowrap';
  ring.append(word);
  const heard = doc.createElement('div');
  heard.className = 'axp-runpod-highlight__heard';
  heard.setAttribute('aria-live', 'assertive');
  heard.setAttribute('role', 'status');
  heard.style.position = 'absolute';
  heard.style.width = 'var(--fx-border-w)';
  heard.style.height = 'var(--fx-border-w)';
  heard.style.overflow = 'hidden';
  heard.style.clipPath = 'inset(50%)';
  host.append(ring, heard);

  function draw() {
    const h = o.highlighter.current();
    if (!h) { s.display = 'none'; ring.setAttribute('data-axf-highlight', 'off'); heard.textContent = ''; return; }
    const at = ringPlace(h.spot, o.box(), o.area(), o.frame(), o.view());
    const words = h.phase === 'pressing' ? `Claude pressed ${h.says || 'here'}` : `Claude is about to press ${h.says || 'here'}`;
    word.textContent = words;
    heard.textContent = words;
    ring.setAttribute('data-axf-highlight', h.phase);
    if (!at) { s.display = 'none'; return; }
    s.display = 'block';
    s.left = `${(at.left * 100).toFixed(3)}%`;
    s.top = `${(at.top * 100).toFixed(3)}%`;
    s.opacity = h.phase === 'pressing' ? 'var(--fx-opacity-muted)' : '1';
  }
  const off = o.highlighter.onChange(draw);
  draw();
  return { draw, remove() { off(); ring.remove(); heard.remove(); } };
}

/* ------------------------------------------------------------------ the app's one highlighter */

let shared: Highlighter | null = null;
export const useHighlighter = (h: Highlighter | null): void => { shared = h; };
export const currentHighlighter = (): Highlighter | null => shared;

/** Highlight this spot or this named thing on the live picture (the app's highlighter; none = says so). */
export async function highlightSpot(target: HighlightTarget, o: { says?: string; signal?: AbortSignal | null; highlighter?: Highlighter | null } = {}): Promise<HighlightAnswer | { ok: false; code: 'not_available'; said: string }> {
  const h = o.highlighter ?? shared;
  if (!h) return { ok: false, code: 'not_available', said: 'The website is not on screen, so nothing can be highlighted.' };
  return h.show(target, { says: o.says, signal: o.signal });
}
