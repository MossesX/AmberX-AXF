/**
 * The Pipeline screen's live data: one snapshot, re-read every few seconds while the page is open and visible.
 *
 * `live` is true only while the newest answer is fresh (the VPS wrote it within its freshness window). When a read
 * fails, or the answer is stale, the last good snapshot stays on screen and `live` goes false with `lastDataAt`: the
 * screen then says "VPS not reachable, last data hh:mm" and drops its live markings. It never shows old data as now.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { loadStatus, type Snapshot } from './api';

/** How often the open page re-reads. The VPS writes a new snapshot every minute; the console caches a read for 5 s. */
export const POLL_MS = 5000;

export interface PipelineData {
  /** the last snapshot that could be read (null until the first one) */
  snapshot: Snapshot | null;
  /** the newest read worked and its snapshot is fresh */
  live: boolean;
  /** when the snapshot on screen was made (its generatedAt) */
  lastDataAt: string;
  /** why it is not live: the read's error, or that the VPS stopped writing */
  problem: string;
  /** where the answer came from: live | host-file | console */
  source: string;
  loading: boolean;
  reload: () => void;
}

export function usePipelineStatus(pollMs = POLL_MS): PipelineData {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [live, setLive] = useState(false);
  const [problem, setProblem] = useState('');
  const [source, setSource] = useState('');
  const [loading, setLoading] = useState(true);
  const busy = useRef(false);
  const read = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const r = await loadStatus();
      setSnapshot(r.snapshot); setSource(r.source);
      setLive(r.fresh !== false);
      setProblem(r.fresh === false ? 'the VPS has stopped writing the pipeline status' : '');
    } catch (e) {
      // the last good snapshot stays; it is no longer live
      setLive(false); setProblem(e instanceof Error ? e.message : String(e));
    } finally { busy.current = false; setLoading(false); }
  }, []);
  useEffect(() => {
    void read();
    const tick = () => { if (document.visibilityState === 'visible') void read(); };
    const id = window.setInterval(tick, pollMs);
    document.addEventListener('visibilitychange', tick);
    return () => { window.clearInterval(id); document.removeEventListener('visibilitychange', tick); };
  }, [read, pollMs]);
  return { snapshot, live, lastDataAt: snapshot?.generatedAt ?? '', problem, source, loading, reload: () => { void read(); } };
}

/** A clock that ticks once a second while mounted: what running times are counted against. */
export function useNow(everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), everyMs); return () => window.clearInterval(id); }, [everyMs]);
  return now;
}
