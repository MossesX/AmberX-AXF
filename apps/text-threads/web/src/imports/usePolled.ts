import { useCallback, useEffect, useRef, useState } from 'react';

/** How often a page asks again while an import is running. */
export const POLL_MS = 3000;

export interface Polled<T> {
  data: T | null;
  /** The last read failed; `data` keeps the last good answer. */
  error: string;
  /** True until the first answer (or failure) arrives. */
  loading: boolean;
  reload: () => void;
}

/**
 * Loads `load()` once, then again every POLL_MS for as long as `keepGoing(data)` is true (an import still running).
 * Polling pauses while the tab is hidden and a failed read is retried on the same clock, so a dropped connection
 * on a phone recovers by itself.
 */
export function usePolled<T>(load: (signal: AbortSignal) => Promise<T>, keepGoing: (data: T) => boolean, key: string): Polled<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const fns = useRef({ load, keepGoing });
  fns.current = { load, keepGoing };

  useEffect(() => { setData(null); setError(''); setLoading(true); }, [key]);

  useEffect(() => {
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = () => { timer = setTimeout(() => setTick((n) => n + 1), POLL_MS); };
    const run = () => {
      fns.current.load(ctl.signal).then(
        (next) => {
          if (ctl.signal.aborted) return;
          setData(next); setError(''); setLoading(false);
          if (fns.current.keepGoing(next)) again();
        },
        (err: unknown) => {
          if (ctl.signal.aborted) return;
          setError(err instanceof Error ? err.message : String(err)); setLoading(false);
          again();
        },
      );
    };
    if (document.visibilityState === 'hidden') {
      const onShow = () => { if (document.visibilityState !== 'hidden') setTick((n) => n + 1); };
      document.addEventListener('visibilitychange', onShow, { once: true });
      return () => { ctl.abort(); document.removeEventListener('visibilitychange', onShow); };
    }
    run();
    return () => { ctl.abort(); if (timer) clearTimeout(timer); };
  }, [key, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { data, error, loading, reload };
}
