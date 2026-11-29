/**
 * Fixer watch: the one hook the page reads a run through (fixer-run@1, framework/spec/FIXER-RUN.md).
 *
 * Over /api/plugins/fixer-watch:
 *   GET run/<id>/stream   server-sent events, one per fixer event; resumes from Last-Event-ID
 *   GET runs              the run list for the picker (read on a slow timer and when a run ends)
 *   GET run/<id>/events   older terminal output by seq range
 *   POST kill             the kill switch: { confirm: true, reason }
 *
 * Every frame goes through the reference reducer (`step`), which keeps the cursor: an event applies only when it is
 * next in line, a repeat is dropped, a gap reconnects from the cursor, a snapshot replaces what the page holds. The
 * stream is followed with the framework's reconnecting reader (fetch, not EventSource: the console token goes in a
 * header, never in a URL), backing off from 1 second to 30. No event for 20 seconds on a live run is a drop. After
 * the run's `ended` event nothing reconnects. The page never reloads: what it shows is this hook's state.
 *
 * Frames are folded as they arrive and handed to React at most once per FLUSH_MS, so a burst of output is one render.
 * `syncedAt` is this device's monotonic clock when the timer last changed; the clocks add the time since then to the
 * emitter's figures and never compare the emitter's wall clock with this one.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { followSse, sseJson, type SseFollower } from '@console/axf/core/sse';
import { pluginFetch } from '@console/plugins';
import { emptyState, step, type Chunk, type FixerEvent, type FixerState } from './fixerRun';

export const FOLDER = 'fixer-watch';
/** The picker's "follow whichever run is live" choice. */
export const LIVE = 'current';

export type Feed = 'connecting' | 'live' | 'reconnecting' | 'ended' | 'none';

/** One line of the run list. */
export interface RunSummary {
  id: string; state: string; outcome: string; title: string; model: string; startedAt: string; endedAt: string;
  usd: number; tokens: number; plans: number; elapsedMs: number;
}

export interface ActionResult { ok: boolean; message: string }

export interface FixerStream {
  /** the run being shown ('' while there is none) */
  runId: string;
  state: FixerState;
  /** terminal chunks, oldest first: the reducer's tail plus what the buffer setting keeps beyond it */
  chunks: Chunk[];
  /** true when older terminal output than `chunks[0]` exists on the server */
  hasOlder: boolean;
  feed: Feed;
  /** why the stream is not open, '' when it is */
  error: string;
  /** performance.now() when `state.timer` last changed */
  syncedAt: number;
  runs: RunSummary[];
  /** the run the server calls current ('' when the fixer has never run) */
  currentId: string;
  killing: boolean;
  kill: (reason: string) => Promise<ActionResult>;
  loadOlder: () => Promise<void>;
  reconnect: () => void;
}

const FLUSH_MS = 80;
const RUNS_MS = 10_000;
const IDLE_MS = 20_000;
/** How many terminal chunks a snapshot carries at most (fixer-run@1 LIMITS.output). */
const SNAPSHOT_TAIL = 2000;
/** How many events back one press of Load earlier output reads (the server's page limit). */
const OLDER_WINDOW = 2000;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export function toRuns(v: unknown): RunSummary[] {
  return (Array.isArray(v) ? v : []).map(obj).filter((r) => str(r.id) !== '').map((r) => ({
    id: str(r.id), state: str(r.state), outcome: str(r.outcome), title: str(r.title), model: str(r.model), startedAt: str(r.startedAt),
    endedAt: str(r.endedAt), usd: num(r.usd), tokens: num(r.tokens), plans: num(r.plans), elapsedMs: num(r.elapsedMs),
  }));
}

/** An `output` event → a terminal chunk (the reducer's own shape). */
function chunkOf(e: FixerEvent): Chunk | null {
  if (e.kind !== 'output' || typeof e.text !== 'string' || e.text === '') return null;
  const stream = e.stream === 'err' || e.stream === 'in' ? e.stream : 'out';
  return { seq: e.seq, at: str(e.at), stream, text: e.text, node: str(e.node) };
}

interface Shown { state: FixerState; chunks: Chunk[]; syncedAt: number; hasOlder: boolean }

export function useFixerStream(pick: string, buffer: number): FixerStream {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [currentId, setCurrentId] = useState('');
  const [runsLoaded, setRunsLoaded] = useState(false);
  const [shown, setShown] = useState<Shown>(() => ({ state: emptyState(), chunks: [], syncedAt: performance.now(), hasOlder: false }));
  const [feed, setFeed] = useState<Feed>('connecting');
  const [error, setError] = useState('');
  const [killing, setKilling] = useState(false);

  const runId = pick === LIVE ? currentId : pick;
  const live = useRef<Shown>(shown);
  const follower = useRef<SseFollower | null>(null);
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bufferRef = useRef(buffer);
  bufferRef.current = buffer;
  const alive = useRef(true);

  const loadRuns = useCallback(async () => {
    try {
      const r = await pluginFetch(FOLDER, 'runs');
      const body = obj(await r.json().catch(() => ({})));
      if (!alive.current) return;
      if (r.ok) { setRuns(toRuns(body.runs)); setCurrentId(str(body.current)); }
      setRunsLoaded(true);
    } catch { if (alive.current) setRunsLoaded(true); }
  }, []);

  useEffect(() => {
    alive.current = true;
    void loadRuns();
    const t = setInterval(() => { if (!document.hidden) void loadRuns(); }, RUNS_MS);
    return () => { alive.current = false; clearInterval(t); };
  }, [loadRuns]);

  const flush = useCallback(() => {
    flushTimer.current = null;
    if (alive.current) setShown(live.current);
  }, []);
  const flushSoon = useCallback(() => { if (!flushTimer.current) flushTimer.current = setTimeout(flush, FLUSH_MS); }, [flush]);

  // The stream of one run. A new run id (the picker, or a new live run) starts from an empty document.
  useEffect(() => {
    live.current = { state: emptyState(runId), chunks: [], syncedAt: performance.now(), hasOlder: false };
    setShown(live.current);
    setError('');
    if (!runId) { setFeed(runsLoaded ? 'none' : 'connecting'); return undefined; }
    setFeed('connecting');
    let stopped = false;
    const onEvent = (e: FixerEvent) => {
      const cur = live.current;
      const r = step(cur.state, e);
      if (r.result === 'gap') { follower.current?.reconnect(); return; }
      if (!r.applied) return;
      let chunks = cur.chunks;
      let hasOlder = cur.hasOlder;
      if (r.result === 'snapshot') {
        // keep what the page already holds before the snapshot's tail, as long as the two join without a hole
        const tail = r.state.output;
        const first = tail[0]?.seq ?? Infinity;
        const kept = cur.state.run.id === r.state.run.id && cur.state.seq > 0 && first <= cur.state.seq + 1 ? cur.chunks.filter((c) => c.seq < first) : [];
        chunks = [...kept, ...tail];
        // the snapshot's tail is capped: a full one means the server holds more before it
        hasOlder = kept.length ? cur.hasOlder : tail.length >= SNAPSHOT_TAIL;
      } else {
        const chunk = chunkOf(e);
        if (chunk) chunks = [...chunks, chunk];
      }
      const cap = Math.max(100, bufferRef.current);
      if (chunks.length > cap) { chunks = chunks.slice(chunks.length - cap); hasOlder = true; }
      live.current = { state: r.state, chunks, hasOlder, syncedAt: r.state.timer !== cur.state.timer ? performance.now() : cur.syncedAt };
      flushSoon();
      if (r.state.run.state === 'ended' && !stopped) {
        // nothing follows the ended event: stop following, read the run list once more
        stopped = true;
        follower.current?.();
        setFeed('ended');
        void loadRuns();
      }
    };
    const f = followSse(
      (signal) => {
        const cursor = live.current.state.seq;
        return pluginFetch(FOLDER, `run/${encodeURIComponent(runId)}/stream`, { signal, headers: cursor > 0 ? { 'Last-Event-ID': String(cursor) } : {} });
      },
      (frame) => { const e = sseJson<FixerEvent>(frame); if (e && alive.current && !stopped) onEvent(e); },
      {
        initialDelayMs: 1000,
        maxDelayMs: 30_000,
        idleTimeoutMs: IDLE_MS,
        onOpen: () => { if (alive.current && !stopped) { setFeed('live'); setError(''); } },
        onDrop: (err) => {
          if (!alive.current || stopped) return;
          setFeed('reconnecting');
          const status = (err as { status?: number } | null)?.status;
          setError(status === 404 ? 'This run is not on the server yet.' : status === 401 ? 'Console token required (Settings → Account & security).' : '');
        },
      },
    );
    follower.current = f;
    const wake = () => { if (!document.hidden && !stopped && !f.open()) f.reconnect(); };
    document.addEventListener('visibilitychange', wake);
    return () => {
      stopped = true;
      f();
      follower.current = null;
      document.removeEventListener('visibilitychange', wake);
      if (flushTimer.current) { clearTimeout(flushTimer.current); flushTimer.current = null; }
    };
  }, [runId, runsLoaded, flushSoon, loadRuns]);

  const loadOlder = useCallback(async () => {
    const cur = live.current;
    const first = cur.chunks[0]?.seq ?? cur.state.seq + 1;
    if (!runId || first <= 1) return;
    // one window of events before the oldest chunk shown; the output among them is what gets added
    const since = Math.max(0, first - 1 - OLDER_WINDOW);
    const found: Chunk[] = [];
    try {
      const r = await pluginFetch(FOLDER, `run/${encodeURIComponent(runId)}/events?kinds=output&since=${since}&limit=${OLDER_WINDOW}`);
      if (!r.ok) return;
      const body = obj(await r.json().catch(() => ({})));
      for (const e of (Array.isArray(body.items) ? body.items : []) as FixerEvent[]) { const chunk = e.seq < first ? chunkOf(e) : null; if (chunk) found.push(chunk); }
    } catch { return; /* what is shown stays */ }
    if (!alive.current || live.current.state.run.id !== cur.state.run.id) return;
    const now = live.current;
    const firstNow = now.chunks[0]?.seq ?? Infinity;
    live.current = { ...now, chunks: [...found.filter((c) => c.seq < firstNow), ...now.chunks], hasOlder: since > 0 };
    setShown(live.current);
  }, [runId]);

  const kill = useCallback(async (reason: string): Promise<ActionResult> => {
    setKilling(true);
    try {
      const r = await pluginFetch(FOLDER, 'kill', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true, reason, run: runId }) });
      const body = obj(await r.json().catch(() => ({})));
      const ok = r.ok && body.ok !== false;
      return { ok, message: str(body.message) || str(body.detail) || (ok ? 'The fixer was stopped.' : `The fixer could not be stopped (${r.status}).`) };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : 'The fixer could not be stopped.' };
    } finally { if (alive.current) setKilling(false); }
  }, [runId]);

  const reconnect = useCallback(() => { follower.current?.reconnect(); void loadRuns(); }, [loadRuns]);

  return useMemo(() => ({
    runId, state: shown.state, chunks: shown.chunks, hasOlder: shown.hasOlder, syncedAt: shown.syncedAt, feed, error, runs, currentId, killing, kill, loadOlder, reconnect,
  }), [runId, shown, feed, error, runs, currentId, killing, kill, loadOlder, reconnect]);
}

/** A clock that ticks once a second while `on`: the page's own time for the counters between two timer events. */
export function useTick(on: boolean): number {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    setNow(performance.now());
    if (!on) return undefined;
    const t = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}
