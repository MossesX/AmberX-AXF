/**
 * Fixer watch: the timer. Total runtime, time on the current action, time left in the cap.
 *
 * The figures are the reducer's (`totals`): the emitter's last sync plus this device's own time since it arrived, so
 * the clocks count between two timer events and freeze on the last figures once the run has ended.
 */
import { Icon, Meter } from '@console/axf/react';
import { formatClock } from './format';
import type { Totals } from './fixerRun';

export function TimerStrip({ totals: t }: { totals: Totals }) {
  const capped = t.capMs > 0;
  const low = capped && t.live && t.leftMs <= Math.min(t.capMs * 0.1, 5 * 60_000);
  return (
    <section className="axp-fixer-watch__strip axp-fixer-watch__strip--timer" aria-label="Timer" data-axf-target="section:fixer-watch.timer">
      <h2 className="axp-fixer-watch__striphead fx-small fx-muted"><Icon name="clock" size={12} /> Timer</h2>
      <dl className="axp-fixer-watch__figures">
        <div className="axp-fixer-watch__figure" data-axf-target="stat:fixer-watch.runtime">
          <dt className="fx-small fx-muted">Total runtime</dt>
          <dd className="axp-fixer-watch__value" role="timer" aria-live="off">{formatClock(t.runtimeMs)}</dd>
        </div>
        <div className="axp-fixer-watch__figure" data-axf-target="stat:fixer-watch.action-time">
          <dt className="fx-small fx-muted">Current action</dt>
          <dd className="axp-fixer-watch__value" role="timer" aria-live="off">{t.actionId ? formatClock(t.actionMs) : '–'}</dd>
          <dd className="axp-fixer-watch__sub fx-small fx-muted" title={t.actionTitle}>{t.actionId ? t.actionTitle || t.actionId : t.live ? 'Between actions' : 'Not running'}</dd>
        </div>
        <div className={`axp-fixer-watch__figure${low ? ' is-low' : ''}`} data-axf-target="stat:fixer-watch.time-left">
          <dt className="fx-small fx-muted">Time left</dt>
          <dd className="axp-fixer-watch__value" role="timer" aria-live="off">{capped ? formatClock(t.leftMs) : 'No cap'}</dd>
          {capped && <dd className="axp-fixer-watch__sub"><Meter value={Math.round(t.capFraction * 100)} active={t.live} small label={`Time cap used: ${Math.round(t.capFraction * 100)}% of ${formatClock(t.capMs)}`} /></dd>}
        </div>
      </dl>
    </section>
  );
}
