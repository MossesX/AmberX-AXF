/**
 * Pipeline Autofixer: the one hook the screen reads its run through (autofix@1, framework/spec/PIPELINE-AUTOFIX.md).
 *
 * Over /api/plugins/pipeline-autofixer:
 *   GET status    the run, its totals, live / stale / dead, how many things are missing
 *   GET task      the task memory (doing, done, next, notes, when it is read again)
 *   GET missing   what the session could not get by itself
 *   GET events    server-sent events: `run`, `totals`, `activity-opened` / `-updated` / `-closed`
 *   POST start    start the session
 *   POST stop     two-step: the first call answers `confirmation_required` with a token, the second carries it
 *
 * The stream is followed with the framework's reconnecting reader. While it is not open (a refused stream, a proxy
 * that buffers, a phone between networks) the status is polled instead, so the totals never freeze. The task memory
 * and the missing list are not on the stream: they are read again whenever the stream says something moved, and on a
 * slow timer.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { followSse, sseJson } from '@console/axf/core/sse';
import { pluginFetch } from '@console/plugins';

export const FOLDER = 'pipeline-autofixer';

export type RunState = 'starting' | 'running' | 'stuck' | 'restarting' | 'waiting-missing' | 'passed' | 'stopped';
export const RUN_STATES: RunState[] = ['starting', 'running', 'stuck', 'restarting', 'waiting-missing', 'passed', 'stopped'];

/** One run of the headless session. `id` is '' when the autofixer has never run. */
export interface Run {
  id: string;
  state: RunState;
  startedAt: string;
  lastSeenAt: string;
  session: string;
  model: string;
  costUsd: number;
  lastTaskReadAt: string;
  title?: string;
  endedAt?: string;
  tokens?: unknown;
}

export type ActivityState = 'running' | 'pass' | 'fail' | 'skipped';
export type ActivityKind = 'action' | 'check' | 'test' | 'fix' | 'ci' | 'merge' | 'restart';

/** One row of the activity list as the events stream carries it (the details are on GET activities/{id}). */
export interface Activity {
  id: string;
  runId: string;
  kind: ActivityKind;
  title: string;
  state: ActivityState;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  costUsd: number;
  counts?: Partial<Record<'commands' | 'errors' | 'files' | 'prs' | 'ciRuns' | 'output', number>>;
}

/** When the session must read its task memory again (every 20 minutes, or at once when stuck). */
export interface Reread { due: boolean; inMin: number; rereadDueAt: string; lastTaskReadAt: string; everyMin: number }

/** The task memory: what the session is doing, has done and does next. */
export interface Task {
  doing: string;
  done: string[];
  next: string[];
  notes: string;
  updatedAt: string;
  rereadDueAt: string;
  reread?: Reread;
}

export interface Totals {
  progressPct: number;
  pass: number;
  fail: number;
  running: number;
  costUsd: number;
  /** the first thing in the task memory's next list, '' when there is none */
  next: string;
}

/** Something the session could not get by itself. `notified` is when Brett was told, '' until then. */
export interface Missing {
  id: string;
  what: string;
  kind: 'token' | 'key' | 'tool' | 'other';
  why: string;
  at: string;
  notified: string;
}

/** How the screen is being kept current. */
export type Feed = 'connecting' | 'live' | 'polling';

/** The answer of a start or stop call, in words the screen can show. */
export interface ActionResult { ok: boolean; message: string }

/** A stop that waits for its second step. */
export interface PendingStop { token: string; message: string; expiresAt: number }

export interface Autofix {
  /** false until the first status answer (or its failure) is in */
  loaded: boolean;
  /** why the last read failed, '' when it worked */
  error: string;
  feed: Feed;
  run: Run;
  totals: Totals;
  task: Task;
  missing: Missing[];
  /** open missing things as the status counts them (the list itself may lag one read behind) */
  missingCount: number;
  live: boolean;
  /** live on paper but silent past the stuck limit */
  stale: boolean;
  /** stopped without passing, or stale */
  dead: boolean;
  failingProbes: number;
  /** the row the stream reported last */
  lastActivity: Activity | null;
  /** server clock minus this device's clock (ms), for elapsed times */
  clockSkewMs: number;
  /** 'start' | 'stop' while that call is in flight */
  busy: '' | 'start' | 'stop';
  pendingStop: PendingStop | null;
  refresh: () => void;
  start: () => Promise<ActionResult>;
  /** first step of a stop: asks the server for the confirm token and parks it in `pendingStop` */
  stop: () => Promise<ActionResult>;
  /** second step: sends the parked token */
  confirmStop: () => Promise<ActionResult>;
  cancelStop: () => void;
}

export const EMPTY_RUN: Run = { id: '', state: 'stopped', startedAt: '', lastSeenAt: '', session: '', model: '', costUsd: 0, lastTaskReadAt: '' };
export const EMPTY_TOTALS: Totals = { progressPct: 0, pass: 0, fail: 0, running: 0, costUsd: 0, next: '' };
export const EMPTY_TASK: Task = { doing: '', done: [], next: [], notes: '', updatedAt: '', rereadDueAt: '' };

const POLL_MS = 5000;
const SIDE_MS = 30_000;
const SIDE_DEBOUNCE_MS = 800;
const IDLE_MS = 60_000;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function toRun(v: unknown): Run {
  const r = obj(v);
  const id = str(r.id);
  const state = RUN_STATES.includes(r.state as RunState) ? (r.state as RunState) : id ? 'starting' : 'stopped';
  const run: Run = { id, state, startedAt: str(r.startedAt), lastSeenAt: str(r.lastSeenAt), session: str(r.session), model: str(r.model), costUsd: num(r.costUsd), lastTaskReadAt: str(r.lastTaskReadAt) };
  if (str(r.title)) run.title = str(r.title);
  if (str(r.endedAt)) run.endedAt = str(r.endedAt);
  if (r.tokens !== undefined && r.tokens !== null) run.tokens = r.tokens;
  return run;
}

export function toTotals(v: unknown): Totals {
  const t = obj(v);
  return { progressPct: Math.max(0, Math.min(100, Math.round(num(t.progressPct)))), pass: num(t.pass), fail: num(t.fail), running: num(t.running), costUsd: num(t.costUsd), next: str(t.next) };
}

export function toTask(v: unknown): Task {
  const t = obj(v);
  const task: Task = { doing: str(t.doing), done: texts(t.done), next: texts(t.next), notes: str(t.notes), updatedAt: str(t.updatedAt), rereadDueAt: str(t.rereadDueAt) };
  const r = obj(t.reread);
  if (typeof r.due === 'boolean') task.reread = { due: r.due, inMin: num(r.inMin), rereadDueAt: str(r.rereadDueAt), lastTaskReadAt: str(r.lastTaskReadAt), everyMin: num(r.everyMin) };
  return task;
}

export function toMissing(v: unknown): Missing[] {
  if (!Array.isArray(v)) return [];
  const kinds = ['token', 'key', 'tool', 'other'];
  return v.map(obj).filter((m) => str(m.id) !== '' || str(m.what) !== '').map((m) => ({
    id: str(m.id) || str(m.what), what: str(m.what), kind: (kinds.includes(str(m.kind)) ? str(m.kind) : 'other') as Missing['kind'], why: str(m.why), at: str(m.at), notified: str(m.notified),
  }));
}

export function toActivity(v: unknown): Activity | null {
  const a = obj(v);
  if (!str(a.id)) return null;
  return { ...(a as unknown as Activity), id: str(a.id), runId: str(a.runId), title: str(a.title), startedAt: str(a.startedAt), endedAt: str(a.endedAt), durationMs: num(a.durationMs), costUsd: num(a.costUsd) };
}

async function readJson(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const r = await pluginFetch(FOLDER, path, init);
  const body = obj(await r.json().catch(() => ({})));
  return { ok: r.ok, status: r.status, body };
}

const said = (body: Record<string, unknown>, fallback: string): string => str(body.message) || str(body.detail) || fallback;

interface Core {
  loaded: boolean; error: string; run: Run; totals: Totals; live: boolean; stale: boolean; dead: boolean;
  missingCount: number; failingProbes: number; clockSkewMs: number;
}
const CORE: Core = { loaded: false, error: '', run: EMPTY_RUN, totals: EMPTY_TOTALS, live: false, stale: false, dead: false, missingCount: 0, failingProbes: 0, clockSkewMs: 0 };

export function useAutofix(): Autofix {
  const [core, setCore] = useState<Core>(CORE);
  const [task, setTask] = useState<Task>(EMPTY_TASK);
  const [missing, setMissing] = useState<Missing[]>([]);
  const [lastActivity, setLastActivity] = useState<Activity | null>(null);
  const [feed, setFeed] = useState<Feed>('connecting');
  const [busy, setBusy] = useState<Autofix['busy']>('');
  const [pendingStop, setPendingStop] = useState<PendingStop | null>(null);
  const alive = useRef(true);
  const streamOpen = useRef(false);
  const statusSeq = useRef(0);
  const sideSeq = useRef(0);
  const sideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadStatus = useCallback(async () => {
    const mine = ++statusSeq.current;
    try {
      const { ok, status, body } = await readJson('status');
      if (!alive.current || mine !== statusSeq.current) return;
      if (!ok) { setCore((c) => ({ ...c, loaded: true, error: said(body, `Could not read the autofixer's status (${status}).`) })); return; }
      const at = Date.parse(str(body.at));
      setCore((c) => ({
        loaded: true, error: '', run: toRun(body.run), totals: toTotals(body.totals), live: body.live === true, stale: body.stale === true, dead: body.dead === true,
        missingCount: num(body.missing), failingProbes: num(body.failingProbes), clockSkewMs: Number.isFinite(at) ? at - Date.now() : c.clockSkewMs,
      }));
    } catch (e) {
      if (alive.current && mine === statusSeq.current) setCore((c) => ({ ...c, loaded: true, error: e instanceof Error ? e.message : "Could not read the autofixer's status." }));
    }
  }, []);

  /** The task memory and the missing list: not on the stream, so read on their own. A failed read keeps what is shown. */
  const loadSide = useCallback(async () => {
    const mine = ++sideSeq.current;
    const [t, m] = await Promise.all([readJson('task').catch(() => null), readJson('missing').catch(() => null)]);
    if (!alive.current || mine !== sideSeq.current) return;
    if (t?.ok) setTask(toTask(t.body));
    if (m?.ok) setMissing(toMissing(m.body.items));
  }, []);

  const loadSideSoon = useCallback(() => {
    if (sideTimer.current) return;
    sideTimer.current = setTimeout(() => { sideTimer.current = null; void loadSide(); }, SIDE_DEBOUNCE_MS);
  }, [loadSide]);

  const refresh = useCallback(() => { void loadStatus(); void loadSide(); }, [loadStatus, loadSide]);

  useEffect(() => {
    alive.current = true;
    refresh();
    const stop = followSse(
      (signal) => pluginFetch(FOLDER, 'events', { signal }),
      (f) => {
        if (!alive.current) return;
        if (f.event === 'run') {
          const j = obj(sseJson(f));
          setCore((c) => ({ ...c, loaded: true, error: '', run: toRun(j.run), live: j.live === true, stale: j.stale === true, dead: j.dead === true, missingCount: num(j.missing) }));
          loadSideSoon();
        } else if (f.event === 'totals') {
          setCore((c) => ({ ...c, totals: toTotals(sseJson(f)) }));
          loadSideSoon();
        } else if (f.event.startsWith('activity-')) {
          const a = toActivity(sseJson(f));
          if (a) setLastActivity(a);
          if (f.event !== 'activity-updated') loadSideSoon();
        }
      },
      {
        idleTimeoutMs: IDLE_MS,
        // The stream only sends a run frame when the state moves: a fresh status fills in everything else.
        onOpen: () => { streamOpen.current = true; if (alive.current) { setFeed('live'); refresh(); } },
        onDrop: () => { streamOpen.current = false; if (alive.current) setFeed('polling'); },
      },
    );
    // Polling fallback: the status every few seconds while no stream is open; the task memory and missing list always, slowly.
    const poll = setInterval(() => { if (!streamOpen.current && !document.hidden) void loadStatus(); }, POLL_MS);
    const side = setInterval(() => { if (!document.hidden) { void loadSide(); if (streamOpen.current) void loadStatus(); } }, SIDE_MS);
    const wake = () => { if (!document.hidden) { refresh(); if (!streamOpen.current) stop.reconnect(); } };
    document.addEventListener('visibilitychange', wake);
    return () => {
      alive.current = false;
      streamOpen.current = false;
      stop();
      clearInterval(poll);
      clearInterval(side);
      if (sideTimer.current) { clearTimeout(sideTimer.current); sideTimer.current = null; }
      document.removeEventListener('visibilitychange', wake);
    };
  }, [refresh, loadStatus, loadSide, loadSideSoon]);

  // A parked stop token is dropped when the server would no longer take it.
  useEffect(() => {
    if (!pendingStop) return undefined;
    const t = setTimeout(() => setPendingStop(null), Math.max(0, pendingStop.expiresAt - Date.now()));
    return () => clearTimeout(t);
  }, [pendingStop]);

  const post = useCallback(async (verb: 'start' | 'stop', payload?: Record<string, unknown>): Promise<{ ok: boolean; body: Record<string, unknown>; message: string }> => {
    try {
      const { ok, status, body } = await readJson(verb, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload ?? {}) });
      return { ok: ok && body.ok !== false, body, message: said(body, ok ? '' : `The ${verb} call failed (${status}).`) };
    } catch (e) {
      return { ok: false, body: {}, message: e instanceof Error ? e.message : `The ${verb} call failed.` };
    }
  }, []);

  const start = useCallback(async (): Promise<ActionResult> => {
    setBusy('start');
    try {
      const r = await post('start');
      refresh();
      return { ok: r.ok, message: r.message || (r.ok ? 'The autofixer is starting.' : 'The autofixer could not be started.') };
    } finally { if (alive.current) setBusy(''); }
  }, [post, refresh]);

  const stop = useCallback(async (): Promise<ActionResult> => {
    setBusy('stop');
    try {
      const r = await post('stop');
      if (str(r.body.code) === 'confirmation_required' && str(r.body.confirm)) {
        const ttl = num(r.body.ttlMs) || 60_000;
        if (alive.current) setPendingStop({ token: str(r.body.confirm), message: r.message || 'Stopping ends the run and its session.', expiresAt: Date.now() + ttl });
        return { ok: true, message: '' };
      }
      refresh();
      return { ok: r.ok, message: r.message || (r.ok ? 'The autofixer is stopping.' : 'The autofixer could not be stopped.') };
    } finally { if (alive.current) setBusy(''); }
  }, [post, refresh]);

  const confirmStop = useCallback(async (): Promise<ActionResult> => {
    const token = pendingStop?.token;
    if (!token) return { ok: false, message: 'The confirmation ran out: press Stop again.' };
    setBusy('stop');
    try {
      const r = await post('stop', { confirm: token });
      if (alive.current) setPendingStop(null);
      refresh();
      if (str(r.body.code) === 'confirmation_required') return { ok: false, message: 'The confirmation ran out: press Stop again.' };
      return { ok: r.ok, message: r.message || (r.ok ? 'The autofixer is stopping.' : 'The autofixer could not be stopped.') };
    } finally { if (alive.current) setBusy(''); }
  }, [pendingStop, post, refresh]);

  const cancelStop = useCallback(() => setPendingStop(null), []);

  return useMemo(() => ({
    ...core, feed, task, missing, missingCount: Math.max(core.missingCount, missing.length), lastActivity, busy, pendingStop,
    refresh, start, stop, confirmStop, cancelStop,
  }), [core, feed, task, missing, lastActivity, busy, pendingStop, refresh, start, stop, confirmStop, cancelStop]);
}

/** "$0.00", "$12.34", "$1,234". */
export function formatUsd(n: number): string {
  const v = Number.isFinite(n) ? Math.max(0, n) : 0;
  return v >= 1000 ? `$${Math.round(v).toLocaleString('en-US')}` : `$${v.toFixed(2)}`;
}

/** "42 s", "12 min 05 s", "3 h 07 min", "2 d 4 h". */
export function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ${String(m % 60).padStart(2, '0')} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

/** How long the run has been going at `now` (device clock, corrected by the server skew); a finished run stops at its end. */
export function runElapsedMs(run: Run, live: boolean, now: number, clockSkewMs = 0): number | null {
  const from = Date.parse(run.startedAt);
  if (!run.id || !Number.isFinite(from)) return null;
  const end = live ? now + clockSkewMs : Date.parse(run.endedAt || run.lastSeenAt || '');
  return Number.isFinite(end) ? Math.max(0, end - from) : null;
}
