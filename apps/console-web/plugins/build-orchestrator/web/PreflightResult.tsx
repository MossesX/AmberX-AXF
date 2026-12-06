/**
 * A step's pre-flight on its expanded row (preflight@1; build rules-first-every-build-step-knows-runs, Dec 2026): the
 * chip (green, red, stale, none), when it ran and on which head, each check with its command and pass or fail, the
 * generators that left output uncommitted, and each failing output collapsed behind its own Show output button.
 *
 * Reads GET /api/plugins/build-orchestrator/preflight/<build>/<step> (the same record the dispatcher reads before it
 * marks a step done). Marked data-axf-target="row:<build>/step:<sN>/preflight"; registered as the console-control
 * target button:preflight inside the step row's scope (press re-reads it, state returns the result).
 * Shown by the Build orchestrator table (StatusTable.tsx) and the Pipeline cards (pipeline.tsx) on an expanded step.
 */
import { useEffect, useState } from 'react';
import { Button, Chip, Note, useControlTarget } from '@console/axf/react';
import { PREFLIGHT_CONTROL, fmtMs, loadPreflight, outputTail, preflightChip, preflightLine, preflightTarget, ranAgo, type PreflightView } from './preflight-core.mjs';
import './preflight.css';

type Api = { call: <T>(path: string) => Promise<T> };

export function PreflightResult({ api, build, step }: { api: Api; build: string; step: string }) {
  const [view, setView] = useState<PreflightView | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    setBusy(true);
    const r = await loadPreflight(api, build, step);
    setView(r.view); setError(r.error); setBusy(false);
  };
  useEffect(() => { void load(); }, [build, step]);
  const target = preflightTarget(build, step);
  const ref = useControlTarget({
    address: PREFLIGHT_CONTROL, kind: 'button', label: `${step} pre-flight`, detail: view ? preflightChip(view).label : 'Pre-flight',
    keywords: [build, step, 'preflight', 'pre-flight', 'checks', view?.state ?? ''], can: ['focus', 'state', 'press'],
    get: () => view?.state ?? 'none', invoke: () => load(),
    state: () => ({ build, step, target, state: view?.state ?? 'none', at: view?.at ?? '', head: view?.head ?? '', failed: view?.failed.map((c) => c.id) ?? [], dirty: view?.dirty.flatMap((g) => g.dirty) ?? [] }),
  }, [build, step, view?.state, view?.at]);
  const flip = (id: string) => setOpen((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]));

  if (error) return <div className="bo-preflight" data-axf-target={target} ref={ref}><Note tone="warning">Pre-flight for {step}: {error}</Note></div>;
  if (!view) return <p className="fx-small fx-muted" data-axf-target={target} ref={ref}>Loading pre-flight…</p>;
  const chip = preflightChip(view);
  return (
    <section className="bo-preflight fx-stack" data-axf-target={target} data-preflight={view.state} aria-label={`${step} pre-flight`} ref={ref}>
      <div className="bo-preflight__head">
        <Chip tone={chip.tone}>{chip.label}</Chip>
        {view.at && <span className="fx-small fx-muted" title={new Date(view.at).toLocaleString()}>ran {ranAgo(view.at)}{view.head ? ` on ${view.head.slice(0, 9)}` : ''}</span>}
        {view.changed.length > 0 && <span className="fx-small fx-muted" title={view.changed.join('\n')}>{view.changed.length} changed file{view.changed.length === 1 ? '' : 's'}</span>}
        <Button size="sm" tone="quiet" icon="refresh" disabled={busy} onClick={() => void load()}>Re-read</Button>
      </div>
      <p className="fx-small">{preflightLine(view)}</p>
      {view.checks.length > 0 && (
        <ul className="bo-preflight__list" aria-label={`${step} checks`}>
          {view.checks.map((c) => {
            const shown = open.includes(c.id);
            const tail = c.ok ? null : outputTail(c.output);
            return (
              <li key={c.id} className="bo-preflight__check" data-check={c.id} data-ok={c.ok ? 'true' : 'false'}>
                <div className="bo-preflight__row">
                  <Chip tone={c.ok ? 'success' : 'danger'}>{c.ok ? 'pass' : 'fail'}</Chip>
                  <span className="fx-small">{c.id}</span>
                  <code className="fx-mono fx-small bo-preflight__cmd" title={c.command}>{c.command}</code>
                  {c.ms !== null && <span className="fx-small fx-muted">{fmtMs(c.ms)}</span>}
                  {tail && tail.text && <Button size="sm" tone="quiet" icon={shown ? 'chevron-up' : 'chevron-down'} aria-expanded={shown} onClick={() => flip(c.id)}>{shown ? 'Hide output' : 'Show output'}</Button>}
                </div>
                {tail && shown && <pre className="fx-code bo-preflight__out">{tail.cut ? `… ${tail.cut} earlier line${tail.cut === 1 ? '' : 's'}\n` : ''}{tail.text}</pre>}
              </li>
            );
          })}
        </ul>
      )}
      {view.generators.length > 0 && (
        <ul className="bo-preflight__list" aria-label={`${step} generators`}>
          {view.generators.map((g, i) => (
            <li key={`${g.command}-${i}`} className="bo-preflight__check" data-generator={g.command} data-ok={g.ok ? 'true' : 'false'}>
              <div className="bo-preflight__row">
                <Chip tone={g.ok ? 'success' : g.dirty.length ? 'warning' : 'danger'}>{g.ok ? 'clean' : g.dirty.length ? 'dirty' : 'fail'}</Chip>
                <span className="fx-small">generator</span>
                <code className="fx-mono fx-small bo-preflight__cmd" title={g.command}>{g.command}</code>
              </div>
              {g.dirty.length > 0 && <p className="fx-small fx-muted">Left uncommitted: <span className="fx-mono">{g.dirty.join(', ')}</span></p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
