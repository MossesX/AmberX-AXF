/**
 * The Queue full pop-up (Brett, Dec 18 2026: "queue full, would you like to increase or change? … A little pop up too,
 * not no big fucking dialogue. Just a little dialogue."): a send to queued that finds the queue at its limit isn't
 * queued; this small dialog opens right there with "Queue full (N of N)", a number stepper to change the limit on the
 * spot, Raise and queue and Cancel. Raise and queue saves the new limit and queues the build in one write (server send
 * with `limit`); Cancel leaves it unqueued.
 *
 * Both buttons are registered actions (index.tsx: build-studio.queue-raise:<id>:<limit>, build-studio.queue-full-cancel),
 * so voice, REST and MCP do what a tap does.
 */
import { useState } from 'react';
import { Button, IconButton, useRuntime } from '@console/axf/react';
import { byId, useStudio } from './api';
import { raisedLimit } from './orchorder';

export function QueueFullDialog({ props }: { props: Record<string, unknown>; close: () => void }) {
  const rt = useRuntime();
  const s = useStudio();
  const id = String(props.id ?? '');
  const emergency = props.emergency === true;
  const ql = s.state?.control?.queueLimit;
  const [n, setN] = useState(() => (ql ? raisedLimit(ql) : 1));
  if (!ql) return <p className="axp-bs-muted axp-bs-qfull">Loading the queue…</p>;
  const lo = Math.max(ql.min, ql.count + 1);
  const ok = n >= lo && n <= ql.max;
  const title = byId(id)?.title ?? id;
  return (
    <div className="axp-bs-qfull" data-bs-ctx="bg|orchestrator">
      <p className="axp-bs-qfull__head"><b>Queue full ({ql.count} of {ql.limit})</b></p>
      <p className="axp-bs-muted">{title} wasn't queued. Raise the limit to queue it.</p>
      <div className="axp-bs-qfull__step" role="group" aria-label="Queue limit">
        <IconButton icon="minus" label="One less" disabled={n <= lo} onClick={() => setN(Math.max(lo, n - 1))} />
        <span className="axp-bs-qfull__n" aria-live="polite">{n}</span>
        <IconButton icon="plus" label="One more" disabled={n >= ql.max} onClick={() => setN(Math.min(ql.max, n + 1))} />
      </div>
      <div className="axp-bs-actions">
        <Button tone="primary" icon="list" disabled={!ok} onClick={() => rt.dispatch(`build-studio.queue-raise:${encodeURIComponent(id)}:${n}${emergency ? ':emergency' : ''}`)}>Raise and queue</Button>
        <Button onClick={() => rt.dispatch('build-studio.queue-full-cancel')}>Cancel</Button>
      </div>
    </div>
  );
}
