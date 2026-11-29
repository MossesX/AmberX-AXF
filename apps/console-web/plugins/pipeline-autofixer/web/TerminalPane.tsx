/**
 * Pipeline Autofixer: live terminal pane.
 *
 * Streams the headless session's full input and output (SSE: GET /api/plugins/pipeline-autofixer/terminal/stream,
 * chunks {seq, stream: 'in' | 'out', text, at}), back-fills gaps and reconnects with GET terminal?after=<seq>, and
 * shows it in a virtualised monospace scrollback: only the rows on screen are in the DOM, so hours of output stay
 * smooth on a phone. Input and output are told apart by theme tokens, ANSI SGR colours map to theme tokens (never
 * literal colours), follow-tail pauses when the reader scrolls up and comes back with "Jump to live".
 */
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type UIEvent } from 'react';
import { Button, Chip, IconButton, TextField } from '@console/axf/react';
import './terminal-pane.css';

export interface TerminalChunk { seq: number; stream: 'in' | 'out'; text: string; at: string | number }

type Status = 'connecting' | 'live' | 'reconnecting' | 'ended';

const API = '/api/plugins/pipeline-autofixer/terminal';
/** Lines kept in memory; the oldest drop off past this (hours of output at a few lines a second). */
const MAX_LINES = 250_000;
/** Rows rendered above and below the viewport. */
const OVERSCAN = 30;
/** Search hits tracked at most (the count says "+" past it). */
const MAX_HITS = 20_000;
const TAB = 8;

/* ---------------- ANSI (SGR) → theme tokens ---------------- */

/** Colour names map to classes in terminal-pane.css, each one a theme token. */
const ANSI_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const;
type AnsiColour = typeof ANSI_NAMES[number];

interface Style { fg?: AnsiColour; bg?: AnsiColour; bold?: boolean; dim?: boolean; italic?: boolean; underline?: boolean }
interface Seg { text: string; style: Style }
interface Line { seq: number; stream: 'in' | 'out'; at: string | number; segs: Seg[]; plain: string; open: boolean }

/** xterm 256-colour index → nearest of the 8 base colours (0-15 direct, cube by dominant channel, greys by level). */
function from256(n: number): AnsiColour | undefined {
  if (n < 0 || n > 255) return undefined;
  if (n < 16) return ANSI_NAMES[n % 8];
  if (n >= 232) return n < 244 ? 'black' : 'white';
  const i = n - 16; return fromRgb(Math.floor(i / 36) * 51, (Math.floor(i / 6) % 6) * 51, (i % 6) * 51);
}
function fromRgb(r: number, g: number, b: number): AnsiColour {
  const hi = Math.max(r, g, b), lo = Math.min(r, g, b);
  if (hi - lo < 40) return hi > 128 ? 'white' : 'black';
  const t = (hi + lo) / 2;
  const bit = (v: number) => (v >= t ? 1 : 0);
  return ANSI_NAMES[bit(r) | (bit(g) << 1) | (bit(b) << 2)] ?? 'white';
}

function applySgr(style: Style, params: string): Style {
  const p = params === '' ? [0] : params.split(';').map((x) => (x === '' ? 0 : Number(x)));
  let s: Style = { ...style };
  for (let i = 0; i < p.length; i++) {
    const c = p[i] ?? 0;
    if (c === 0) s = {};
    else if (c === 1) s.bold = true;
    else if (c === 2) s.dim = true;
    else if (c === 3) s.italic = true;
    else if (c === 4) s.underline = true;
    else if (c === 22) { s.bold = false; s.dim = false; }
    else if (c === 23) s.italic = false;
    else if (c === 24) s.underline = false;
    else if (c >= 30 && c <= 37) s.fg = ANSI_NAMES[c - 30];
    else if (c >= 90 && c <= 97) { s.fg = ANSI_NAMES[c - 90]; }
    else if (c === 39) s.fg = undefined;
    else if (c >= 40 && c <= 47) s.bg = ANSI_NAMES[c - 40];
    else if (c >= 100 && c <= 107) s.bg = ANSI_NAMES[c - 100];
    else if (c === 49) s.bg = undefined;
    else if (c === 38 || c === 48) {
      let col: AnsiColour | undefined;
      if (p[i + 1] === 5) { col = from256(p[i + 2] ?? -1); i += 2; }
      else if (p[i + 1] === 2) { col = fromRgb(p[i + 2] ?? 0, p[i + 3] ?? 0, p[i + 4] ?? 0); i += 4; }
      if (c === 38) s.fg = col; else s.bg = col;
    }
  }
  return s;
}

const sameStyle = (a: Style, b: Style) => a.fg === b.fg && a.bg === b.bg && !!a.bold === !!b.bold && !!a.dim === !!b.dim && !!a.italic === !!b.italic && !!a.underline === !!b.underline;

/** Streaming parser: one per stream, so a colour or a line split across chunks carries over. */
class AnsiParser {
  style: Style = {};
  private pending = '';
  /** Feeds text; calls `emit` with text runs, `newline` at each line end and `erase` at a bare carriage return. */
  feed(text: string, emit: (t: string, s: Style) => void, newline: () => void, erase: () => void) {
    let src = this.pending + text;
    this.pending = '';
    // An escape sequence cut off at the end of the chunk waits for the next one.
    const cut = src.lastIndexOf('\x1b');
    if (cut >= 0 && cut > src.length - 64 && !/^\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/.test(src.slice(cut))) {
      this.pending = src.slice(cut); src = src.slice(0, cut);
    }
    if (src.endsWith('\r')) { this.pending = '\r' + this.pending; src = src.slice(0, -1); }
    const re = /\x1b\[([0-?]*)([ -/]*)([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|\r\n|\n|\r|\t|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
    let last = 0; let m: RegExpExecArray | null; let col = 0;
    const out = (t: string) => { if (t) { emit(t, this.style); col += t.length; } };
    while ((m = re.exec(src))) {
      out(src.slice(last, m.index));
      last = re.lastIndex;
      const tok = m[0];
      if (m[3] === 'm' && !m[2]) this.style = applySgr(this.style, m[1] ?? '');
      else if (tok === '\n' || tok === '\r\n') { newline(); col = 0; }
      else if (tok === '\r') { erase(); col = 0; }
      else if (tok === '\t') out(' '.repeat(TAB - (col % TAB)));
      // Every other control or escape (cursor moves, OSC titles, bells) is dropped: a scrollback has no cursor.
    }
    out(src.slice(last));
  }
}

/* ---------------- transcript store (outside React state: appends are hot) ---------------- */

class Transcript {
  lines: Line[] = [];
  lastSeq = -1;
  maxLen = 0;
  dropped = 0;
  private parsers = { in: new AnsiParser(), out: new AnsiParser() };

  reset() { this.lines = []; this.lastSeq = -1; this.maxLen = 0; this.dropped = 0; this.parsers = { in: new AnsiParser(), out: new AnsiParser() }; }

  /** Applies chunks in seq order, skipping ones already seen. Returns true when anything changed. */
  apply(chunks: TerminalChunk[]): boolean {
    let changed = false;
    for (const c of [...chunks].sort((a, b) => a.seq - b.seq)) {
      if (typeof c?.seq !== 'number' || c.seq <= this.lastSeq) continue;
      this.lastSeq = c.seq; changed = true;
      const stream = c.stream === 'in' ? 'in' : 'out';
      let cur = this.tail(stream, c);
      this.parsers[stream].feed(String(c.text ?? ''),
        (t, s) => {
          const prev = cur.segs[cur.segs.length - 1];
          if (prev && sameStyle(prev.style, s)) prev.text += t; else cur.segs.push({ text: t, style: { ...s } });
          cur.plain += t;
          if (cur.plain.length > this.maxLen) this.maxLen = cur.plain.length;
        },
        () => { cur.open = false; cur = this.push(stream, c); },
        () => { cur.segs = []; cur.plain = ''; });
    }
    // Trim in batches so the row layout is rebuilt once per batch, not on every frame at the cap.
    if (this.lines.length > MAX_LINES * 1.1) { const n = this.lines.length - MAX_LINES; this.lines.splice(0, n); this.dropped += n; }
    return changed;
  }

  /** The open line of this stream to append to, or a new one. */
  private tail(stream: 'in' | 'out', c: TerminalChunk): Line {
    const last = this.lines[this.lines.length - 1];
    if (last && last.open && last.stream === stream) return last;
    // An empty line left open by a trailing newline is taken over, not left as a blank row.
    if (last && last.open && !last.plain) { last.stream = stream; last.seq = c.seq; last.at = c.at; last.segs = []; return last; }
    if (last && last.open) last.open = false;
    return this.push(stream, c);
  }
  private push(stream: 'in' | 'out', c: TerminalChunk): Line {
    const l: Line = { seq: c.seq, stream, at: c.at, segs: [], plain: '', open: true };
    this.lines.push(l); return l;
  }

  text(): string { return this.lines.map((l) => (l.stream === 'in' ? '› ' : '') + l.plain).join('\n'); }
}

/* ---------------- networking ---------------- */

function asChunks(body: unknown): { chunks: TerminalChunk[]; ended: boolean; more: boolean } {
  const b = body as { chunks?: TerminalChunk[]; ended?: boolean; more?: boolean; done?: boolean } | TerminalChunk[] | TerminalChunk | null;
  if (Array.isArray(b)) return { chunks: b, ended: false, more: false };
  if (b && Array.isArray((b as { chunks?: unknown }).chunks)) {
    const o = b as { chunks: TerminalChunk[]; ended?: boolean; more?: boolean; done?: boolean };
    return { chunks: o.chunks, ended: !!(o.ended || o.done), more: !!o.more };
  }
  if (b && typeof (b as TerminalChunk).seq === 'number') return { chunks: [b as TerminalChunk], ended: false, more: false };
  return { chunks: [], ended: !!(b && ((b as { ended?: boolean }).ended || (b as { done?: boolean }).done)), more: false };
}

const qs = (runId: string, after: number) => `runId=${encodeURIComponent(runId)}&after=${after}`;

/* ---------------- measurement ---------------- */

interface Metrics { lineH: number; charW: number; cols: number; viewH: number }

function rowsOf(l: Line, wrap: boolean, cols: number) { return wrap && cols > 0 ? Math.max(1, Math.ceil(l.plain.length / cols)) : 1; }

/** First line whose start row is > row, minus one (offsets is ascending). */
function lineAtRow(offsets: number[], row: number) {
  let lo = 0, hi = offsets.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if ((offsets[mid] ?? Infinity) <= row) lo = mid; else hi = mid - 1; }
  return lo;
}

/* ---------------- rendering a row ---------------- */

interface Hit { line: number; start: number; end: number }

function segClass(s: Style) {
  let c = 'axp-term__seg';
  if (s.fg) c += ` axp-term__fg-${s.fg}`;
  if (s.bg) c += ` axp-term__bg-${s.bg}`;
  if (s.bold) c += ' is-bold';
  if (s.dim) c += ' is-dim';
  if (s.italic) c += ' is-italic';
  if (s.underline) c += ' is-underline';
  return c;
}

/** Renders the segments, cutting them at search hits so a hit can span colours. */
function renderSegs(segs: Seg[], hits: Hit[], currentHit: Hit | undefined): ReactNode[] {
  const out: ReactNode[] = [];
  let pos = 0; let h = 0; let k = 0;
  for (const seg of segs) {
    let i = 0;
    while (i < seg.text.length) {
      const abs = pos + i;
      while (h < hits.length && hits[h]!.end <= abs) h++;
      const hit = hits[h];
      const inHit = !!hit && hit.start <= abs;
      const stop = Math.min(seg.text.length, (inHit ? hit.end : hit ? hit.start : Infinity) - pos);
      const piece = seg.text.slice(i, stop);
      const span = <span key={k++} className={segClass(seg.style)}>{piece}</span>;
      out.push(inHit ? <mark key={k++} className={`axp-term__hit${hit === currentHit ? ' is-current' : ''}`}>{span}</mark> : span);
      i = stop;
    }
    pos += seg.text.length;
  }
  return out;
}

function fmtTime(at: string | number) {
  const d = new Date(typeof at === 'number' && at < 1e12 ? at * 1000 : at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/* ---------------- the pane ---------------- */

const STATUS: Record<Status, { label: string; tone?: 'success' | 'warning' | 'danger' | 'accent' }> = {
  connecting: { label: 'Connecting', tone: 'accent' },
  live: { label: 'Live', tone: 'success' },
  reconnecting: { label: 'Reconnecting', tone: 'warning' },
  ended: { label: 'Ended' },
};

export function TerminalPane({ runId }: { runId: string }) {
  const store = useRef(new Transcript()).current;
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<Status>('connecting');
  const [follow, setFollow] = useState(true);
  const [wrap, setWrap] = useState(true);
  const [query, setQuery] = useState('');
  const [hitIndex, setHitIndex] = useState(0);
  const [note, setNote] = useState('');
  const [metrics, setMetrics] = useState<Metrics>({ lineH: 0, charW: 0, cols: 0, viewH: 0 });
  const [scrollTop, setScrollTop] = useState(0);

  const scroller = useRef<HTMLDivElement | null>(null);
  const probe = useRef<HTMLSpanElement | null>(null);
  const followRef = useRef(true);
  const programmatic = useRef(false);
  followRef.current = follow;

  /* ----- batching: chunks land in a queue and render once a frame ----- */
  const queue = useRef<TerminalChunk[]>([]);
  const frame = useRef(0);
  const flush = useCallback(() => {
    frame.current = 0;
    const q = queue.current; queue.current = [];
    if (q.length && store.apply(q)) setVersion((v) => v + 1);
  }, [store]);
  const enqueue = useCallback((chunks: TerminalChunk[]) => {
    if (!chunks.length) return;
    queue.current.push(...chunks);
    if (!frame.current) frame.current = requestAnimationFrame(flush);
  }, [flush]);

  /* ----- stream: back-fill, then SSE; on error back-fill from the last seq and reopen ----- */
  useEffect(() => {
    store.reset(); queue.current = []; setVersion((v) => v + 1);
    setStatus('connecting'); setFollow(true);
    let es: EventSource | null = null;
    let stopped = false;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let backfilling: Promise<boolean> | null = null;
    const ctrl = new AbortController();

    /** Pulls every chunk after the last seq this pane has (pages until the server says there is no more). */
    const backfill = (): Promise<boolean> => {
      if (backfilling) return backfilling;
      backfilling = (async () => {
        let ended = false;
        for (let page = 0; page < 200 && !stopped; page++) {
          flush();
          const after = Math.max(store.lastSeq, queue.current.reduce((m, c) => Math.max(m, c.seq), -1));
          const r = await fetch(`${API}?${qs(runId, after)}`, { signal: ctrl.signal, headers: { accept: 'application/json' } });
          if (!r.ok) throw new Error(`terminal ${r.status}`);
          const { chunks, ended: e, more } = asChunks(await r.json());
          enqueue(chunks); ended = e;
          if (!more || !chunks.length) break;
        }
        return ended;
      })().finally(() => { backfilling = null; });
      return backfilling;
    };

    const end = () => { stopped = true; es?.close(); es = null; flush(); setStatus('ended'); };

    const schedule = () => {
      if (stopped) return;
      es?.close(); es = null;
      setStatus('reconnecting');
      const wait = Math.min(15_000, 1000 * 2 ** retry++);
      timer = setTimeout(connect, wait);
    };

    const onChunk = (data: string) => {
      let body: unknown;
      try { body = JSON.parse(data); } catch { return; }
      const { chunks, ended } = asChunks(body);
      const known = Math.max(store.lastSeq, queue.current.reduce((m, c) => Math.max(m, c.seq), -1));
      const first = chunks.reduce((m, c) => Math.min(m, c.seq), Infinity);
      // A gap (a dropped event or a server restart) is filled from the back-fill endpoint before going on.
      if (known >= 0 && first > known + 1) backfill().catch(() => {}).finally(() => enqueue(chunks));
      else enqueue(chunks);
      if (ended) end();
    };

    async function connect() {
      if (stopped) return;
      try {
        if (await backfill()) { end(); return; }
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return;
        schedule(); return;
      }
      if (stopped) return;
      flush();
      es = new EventSource(`${API}/stream?${qs(runId, store.lastSeq)}`);
      es.onopen = () => { retry = 0; setStatus('live'); };
      es.onmessage = (ev) => onChunk(ev.data);
      es.addEventListener('chunk', (ev) => onChunk((ev as MessageEvent).data));
      es.addEventListener('end', end);
      es.addEventListener('ended', end);
      es.onerror = () => { if (!stopped) schedule(); };
    }

    connect();
    return () => {
      stopped = true; ctrl.abort(); es?.close(); clearTimeout(timer);
      if (frame.current) cancelAnimationFrame(frame.current); frame.current = 0;
    };
  }, [runId, store, enqueue, flush]);

  /* ----- metrics: line height and character width from a probe in the theme's mono font ----- */
  useLayoutEffect(() => {
    const el = scroller.current; const p = probe.current;
    if (!el || !p) return;
    const measure = () => {
      const r = p.getBoundingClientRect();
      const lineH = r.height || 1; const charW = r.width / 10 || 1;
      const cs = getComputedStyle(el);
      const inner = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const gutter = el.querySelector<HTMLElement>('.axp-term__gutter-probe')?.getBoundingClientRect().width ?? 0;
      const cols = Math.max(1, Math.floor((inner - gutter) / charW));
      setMetrics((m) => (m.lineH === lineH && m.charW === charW && m.cols === cols && m.viewH === el.clientHeight ? m : { lineH, charW, cols, viewH: el.clientHeight }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el); ro.observe(p);
    return () => ro.disconnect();
  }, []);

  /* ----- row offsets (visual rows before each line) ----- */
  const layout = useRef<{ offsets: number[]; wrap: boolean; cols: number; count: number; dropped: number }>({ offsets: [0], wrap, cols: 0, count: 0, dropped: 0 });
  const offsets = useMemo(() => {
    const L = layout.current; const lines = store.lines;
    const reuse = L.wrap === wrap && L.cols === metrics.cols && L.dropped === store.dropped && L.count > 0 && L.count <= lines.length;
    let offs: number[]; let from: number;
    if (reuse) { offs = L.offsets; from = L.count - 1; offs.length = from + 1; } // the last line may have grown
    else { offs = [0]; from = 0; }
    for (let i = from; i < lines.length; i++) offs[i + 1] = offs[i]! + rowsOf(lines[i]!, wrap, metrics.cols);
    layout.current = { offsets: offs, wrap, cols: metrics.cols, count: lines.length, dropped: store.dropped };
    return offs;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, wrap, metrics.cols, store]);
  const totalRows = offsets[store.lines.length] ?? 0;

  /* ----- search ----- */
  const q = useDeferredValue(query.trim().toLowerCase());
  const hitCache = useRef<{ q: string; dropped: number; count: number; hits: Hit[] }>({ q: '', dropped: 0, count: 0, hits: [] });
  const hits = useMemo<Hit[]>(() => {
    if (!q) return [];
    const lines = store.lines;
    const C = hitCache.current;
    // Appends only touch the last line onward, so a running search rescans just that tail.
    const reuse = C.q === q && C.dropped === store.dropped && C.count > 0 && C.count <= lines.length;
    const from = reuse ? C.count - 1 : 0;
    const out: Hit[] = reuse ? C.hits.filter((h) => h.line < from) : [];
    for (let i = from; i < lines.length && out.length < MAX_HITS; i++) {
      const t = lines[i]!.plain.toLowerCase();
      for (let j = t.indexOf(q); j >= 0 && out.length < MAX_HITS; j = t.indexOf(q, j + q.length)) out.push({ line: i, start: j, end: j + q.length });
    }
    hitCache.current = { q, dropped: store.dropped, count: lines.length, hits: out };
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, version, store]);
  const current = hits.length ? hits[Math.min(hitIndex, hits.length - 1)] : undefined;
  useEffect(() => { setHitIndex(0); }, [q]);

  /** Scrolls without counting as the reader scrolling (only flags it when the position really moves, or the flag would swallow their next scroll). */
  const setScroll = useCallback((el: HTMLElement, top: number) => {
    const target = Math.max(0, Math.min(Math.round(top), el.scrollHeight - el.clientHeight));
    if (Math.abs(el.scrollTop - target) < 1) return;
    programmatic.current = true; el.scrollTop = target;
  }, []);

  const scrollToRow = useCallback((row: number) => {
    const el = scroller.current; if (!el || !metrics.lineH) return;
    const top = row * metrics.lineH; const pad = metrics.lineH * 3;
    if (top < el.scrollTop + pad || top > el.scrollTop + el.clientHeight - pad) setScroll(el, top - el.clientHeight / 2);
  }, [metrics.lineH, setScroll]);

  const goHit = useCallback((dir: 1 | -1) => {
    if (!hits.length) return;
    const n = (Math.min(hitIndex, hits.length - 1) + dir + hits.length) % hits.length;
    setHitIndex(n); setFollow(false);
    const h = hits[n]!;
    const extra = wrap && metrics.cols ? Math.floor(h.start / metrics.cols) : 0;
    scrollToRow((offsets[h.line] ?? 0) + extra);
  }, [hits, hitIndex, wrap, metrics.cols, offsets, scrollToRow]);

  /* ----- follow-tail ----- */
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !follow) return;
    setScroll(el, el.scrollHeight - el.clientHeight);
    setScrollTop(el.scrollTop);
  }, [follow, totalRows, metrics.lineH, metrics.viewH, setScroll]);

  const onScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    setScrollTop(el.scrollTop);
    if (programmatic.current) { programmatic.current = false; return; }
    const fromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
    const near = fromBottom <= Math.max(2, metrics.lineH * 1.5);
    if (near !== followRef.current) setFollow(near);
  }, [metrics.lineH]);

  const jumpLive = useCallback(() => setFollow(true), []);

  /* ----- copy ----- */
  const copy = useCallback(async () => {
    const selection = window.getSelection();
    const picked = selection && scroller.current?.contains(selection.anchorNode) ? selection.toString() : '';
    const sel = picked.trim() ? picked : '';
    const text = sel || store.text();
    try {
      await navigator.clipboard.writeText(text);
      setNote(sel ? 'Selection copied' : `Copied ${store.lines.length.toLocaleString()} lines`);
    } catch {
      setNote('Copy failed: the browser blocked the clipboard');
    }
  }, [store]);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(''), 2500); return () => clearTimeout(t); }, [note]);

  /* ----- visible window ----- */
  const lines = store.lines;
  const lineH = metrics.lineH || 1;
  const firstRow = Math.max(0, Math.floor(scrollTop / lineH) - OVERSCAN);
  const lastRow = Math.min(totalRows, Math.ceil((scrollTop + (metrics.viewH || 0)) / lineH) + OVERSCAN);
  const firstLine = lines.length ? lineAtRow(offsets, firstRow) : 0;
  const rows: ReactNode[] = [];
  if (metrics.lineH) {
    let h = 0;
    while (h < hits.length && hits[h]!.line < firstLine) h++;
    for (let i = firstLine; i < lines.length && offsets[i]! < lastRow; i++) {
      const l = lines[i]!;
      const lineHits: Hit[] = [];
      while (h < hits.length && hits[h]!.line === i) lineHits.push(hits[h++]!);
      rows.push(
        <div key={i + store.dropped} role="listitem" className={`axp-term__row axp-term__row--${l.stream}${lineHits.length ? ' has-hit' : ''}`}
          style={{ transform: `translateY(${offsets[i]! * lineH}px)` }} title={fmtTime(l.at)}>
          <span className="axp-term__gutter" aria-label={l.stream === 'in' ? 'input' : 'output'}>{l.stream === 'in' ? '›' : ''}</span>
          <span className="axp-term__text">{l.plain ? renderSegs(l.segs, lineHits, current) : '​'}</span>
        </div>,
      );
    }
  }

  const st = STATUS[status];
  const hitLabel = !q ? '' : hits.length ? `${Math.min(hitIndex, hits.length - 1) + 1} / ${hits.length.toLocaleString()}${hits.length >= MAX_HITS ? '+' : ''}` : 'No matches';
  const sizerWidth = !wrap && metrics.charW ? `calc(${Math.ceil(store.maxLen * metrics.charW)}px + var(--axp-term-gutter))` : undefined;

  return (
    <section className={`axp-term${wrap ? ' is-wrap' : ''}`} data-axf-target={`pane:terminal-${runId}`} aria-label="Session terminal">
      <div className="axp-term__bar" role="toolbar" aria-label="Terminal tools">
        <span className={`axp-term__status axp-term__status--${status}`} role="status" aria-live="polite" data-axf-target="status:terminal">
          <Chip tone={st.tone}><span className="axp-term__dot" aria-hidden="true" />{st.label}</Chip>
        </span>
        <span className="axp-term__search" data-axf-target="field:terminal-search"
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); goHit(e.shiftKey ? -1 : 1); } else if (e.key === 'Escape') setQuery(''); }}>
          <TextField label="Search output" value={query} onChange={setQuery} placeholder="Search" mono />
        </span>
        {q && <span className="axp-term__count fx-small fx-muted" aria-live="polite">{hitLabel}</span>}
        <IconButton icon="chevron-up" label="Previous match" data-axf-target="button:terminal-prev-match" disabled={!hits.length} onClick={() => goHit(-1)} />
        <IconButton icon="chevron-down" label="Next match" data-axf-target="button:terminal-next-match" disabled={!hits.length} onClick={() => goHit(1)} />
        <span className="axp-term__spacer" />
        <IconButton icon="list" label={wrap ? 'Turn line wrap off' : 'Turn line wrap on'} aria-pressed={wrap}
          data-axf-target="button:terminal-wrap" onClick={() => setWrap((w) => !w)} />
        <IconButton icon="copy" label="Copy output" data-axf-target="button:terminal-copy" disabled={!lines.length} onClick={copy} />
        {note && <span className="axp-term__note fx-small fx-muted" role="status">{note}</span>}
      </div>

      <div className="axp-term__view">
        <div ref={scroller} className="axp-term__scroll" onScroll={onScroll} tabIndex={0} aria-label="Session input and output"
          data-axf-target="list:terminal-lines">
          <span ref={probe} className="axp-term__probe" aria-hidden="true">MMMMMMMMMM</span>
          <span className="axp-term__gutter axp-term__gutter-probe" aria-hidden="true" />
          {store.dropped > 0 && <div className="axp-term__dropped fx-small fx-muted">{store.dropped.toLocaleString()} older lines trimmed; Copy takes what is kept</div>}
          <div className="axp-term__sizer" role="list" style={{ height: `${totalRows * lineH}px`, minWidth: sizerWidth }}>
            {rows}
          </div>
          {!lines.length && <div className="axp-term__empty fx-muted">{status === 'ended' ? 'The session ended with no output.' : 'Waiting for the session…'}</div>}
        </div>
        {!follow && (
          <div className="axp-term__jump">
            <Button tone="primary" size="sm" icon="chevron-down" data-axf-target="button:terminal-jump-live" onClick={jumpLive}>
              {status === 'ended' ? 'Jump to end' : 'Jump to live'}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

export default TerminalPane;
