/**
 * Pipeline Autofixer, the live activity list: every action, check, test, fix, CI run, merge and restart of one run.
 *
 * Reads GET /api/plugins/pipeline-autofixer/activities?run=<runId> once, then follows GET events (server-sent events:
 * activity-opened / -updated / -closed carry one row each). Every time the stream (re)opens the list is read again, so
 * nothing a dropped stream missed is lost. Running rows are pinned on top, the rest newest first; a running row's
 * duration ticks every second. Open rows stay open across every update (kept by id, not by position).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SelectField } from '@console/axf/react';
import { followSse, sseJson } from '@console/axf/core/sse';
import { EmptyState, LoadingSkeleton } from '@console/emptyState';
import { pluginFetch } from '@console/plugins';
import {
  ACTIVITY_KINDS, ACTIVITY_STATES, ActivityRow, FOLDER, KIND_LABEL, STATE_LABEL, toMs,
  type ActivityKind, type ActivityState, type ActivitySummary,
} from './ActivityRow';
import './activity-list.css';

const PAGE = 1000;
const ACTIVITY_EVENTS = new Set(['activity-opened', 'activity-updated', 'activity-closed']);

type StateFilter = '' | ActivityState;
type KindFilter = '' | ActivityKind;

function isSummary(v: unknown): v is ActivitySummary {
  return !!v && typeof v === 'object' && typeof (v as ActivitySummary).id === 'string' && (v as ActivitySummary).id !== '';
}

/** Running first (newest start on top), then everything else newest first; ties keep a stable id order. */
export function orderActivities(rows: ActivitySummary[]): ActivitySummary[] {
  const start = (a: ActivitySummary) => toMs(a.startedAt) ?? 0;
  return [...rows].sort((a, b) => {
    const ra = a.state === 'running' ? 0 : 1;
    const rb = b.state === 'running' ? 0 : 1;
    if (ra !== rb) return ra - rb;
    const d = start(b) - start(a);
    return d !== 0 ? d : b.id.localeCompare(a.id);
  });
}

export function ActivityList({ runId }: { runId: string }) {
  const [rows, setRows] = useState<Map<string, ActivitySummary>>(() => new Map());
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [live, setLive] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [stateFilter, setStateFilter] = useState<StateFilter>('');
  const [kindFilter, setKindFilter] = useState<KindFilter>('');
  const [now, setNow] = useState(() => Date.now());
  const seq = useRef(0);

  const upsert = useCallback((a: ActivitySummary) => {
    setRows((prev) => {
      const old = prev.get(a.id);
      const next = new Map(prev);
      next.set(a.id, old ? { ...old, ...a } : a);
      return next;
    });
  }, []);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    if (!runId) { setLoaded(true); return; }
    try {
      const r = await pluginFetch(FOLDER, `activities?run=${encodeURIComponent(runId)}&limit=${PAGE}`);
      const j = (await r.json().catch(() => ({}))) as { items?: unknown[]; detail?: string };
      if (mine !== seq.current) return;
      if (!r.ok) { setError(typeof j.detail === 'string' ? j.detail : `Could not read the activities (${r.status}).`); return; }
      const next = new Map<string, ActivitySummary>();
      for (const it of j.items ?? []) if (isSummary(it)) next.set(it.id, it);
      setRows(next);
      setError('');
    } catch (e) {
      if (mine === seq.current) setError(e instanceof Error ? e.message : 'Could not read the activities.');
    } finally {
      if (mine === seq.current) setLoaded(true);
    }
  }, [runId]);

  // A new run is a new list; open rows from the old run are dropped.
  useEffect(() => {
    setRows(new Map());
    setExpanded(new Set());
    setLoaded(false);
    void load();
  }, [load]);

  useEffect(() => {
    if (!runId) return undefined;
    const stop = followSse(
      (signal) => pluginFetch(FOLDER, 'events', { signal }),
      (f) => {
        if (!ACTIVITY_EVENTS.has(f.event)) return;
        const a = sseJson<ActivitySummary>(f);
        if (!isSummary(a) || (a.runId && a.runId !== runId)) return;
        upsert(a);
      },
      { idleTimeoutMs: 60_000, onOpen: () => { setLive(true); void load(); }, onDrop: () => setLive(false) },
    );
    return () => { stop(); setLive(false); };
  }, [runId, load, upsert]);

  const all = useMemo(() => orderActivities([...rows.values()]), [rows]);
  const anyRunning = all.some((a) => a.state === 'running');

  // The duration clock ticks only while something runs.
  useEffect(() => {
    setNow(Date.now());
    if (!anyRunning) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [anyRunning]);

  const shown = useMemo(
    () => all.filter((a) => (!stateFilter || a.state === stateFilter) && (!kindFilter || a.kind === kindFilter)),
    [all, stateFilter, kindFilter],
  );

  const counts = useMemo(() => {
    const c: Record<ActivityState, number> = { running: 0, pass: 0, fail: 0, skipped: 0 };
    for (const a of all) c[a.state] += 1;
    return c;
  }, [all]);

  const toggle = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const stateOptions = ACTIVITY_STATES.map((s) => ({ value: s, label: `${STATE_LABEL[s]} (${counts[s]})` }));
  const kindOptions = ACTIVITY_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }));
  const filtered = !!stateFilter || !!kindFilter;

  return (
    <section className="axp-autofix-acts" aria-label="Activities" data-axf-target="list:autofix-activities">
      <div className="axp-autofix-acts__bar" role="toolbar" aria-label="Activity filters">
        <SelectField className="axp-autofix-acts__filter" label="State" value={stateFilter} empty={`All states (${all.length})`} options={stateOptions} onChange={(v) => setStateFilter(v as StateFilter)} />
        <SelectField className="axp-autofix-acts__filter" label="Kind" value={kindFilter} empty="All kinds" options={kindOptions} onChange={(v) => setKindFilter(v as KindFilter)} />
        <span className="axp-autofix-acts__live fx-small fx-muted" role="status">
          {live ? 'Live' : 'Reconnecting…'} · {filtered ? `${shown.length} of ${all.length}` : `${all.length}`} activit{all.length === 1 ? 'y' : 'ies'}
        </span>
      </div>
      {error && <p className="axp-autofix-acts__note fx-small" role="alert">{error}</p>}
      {!loaded ? (
        <LoadingSkeleton />
      ) : !runId ? (
        <EmptyState icon="list">No run yet: the activities show here once the autofixer starts.</EmptyState>
      ) : shown.length === 0 ? (
        <EmptyState icon="list">{filtered ? 'No activity matches these filters.' : 'No activity yet in this run.'}</EmptyState>
      ) : (
        <div className="axp-autofix-acts__scroll">
          <div className="axp-autofix-acts__cols fx-small fx-muted" aria-hidden="true">
            <span className="axp-autofix-acts__cell axp-autofix-acts__cell--state">State</span>
            <span className="axp-autofix-acts__cell axp-autofix-acts__cell--kind">Kind</span>
            <span className="axp-autofix-acts__cell axp-autofix-acts__cell--title">Title</span>
            <span className="axp-autofix-acts__cell axp-autofix-acts__cell--time">Start</span>
            <span className="axp-autofix-acts__cell axp-autofix-acts__cell--time">End</span>
            <span className="axp-autofix-acts__cell axp-autofix-acts__cell--num">Duration</span>
            <span className="axp-autofix-acts__cell axp-autofix-acts__cell--num axp-autofix-acts__cell--cost">Cost</span>
            <span className="axp-autofix-acts__cell axp-autofix-acts__cell--chev" />
          </div>
          <ul className="axp-autofix-acts__rows">
            {shown.map((a) => <ActivityRow key={a.id} activity={a} now={now} expanded={expanded.has(a.id)} onToggle={toggle} />)}
          </ul>
        </div>
      )}
    </section>
  );
}
