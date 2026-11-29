/**
 * Fixer watch: the live cost meter, in dollars and in tokens.
 *
 * The dollars are the run's authoritative total (the newest `cost` event's `total`), so a page that just reconnected
 * shows the same figure as one that never dropped. Tokens are split by price class. With a spend cap the bar shows
 * how much of it is used. Cost per plan is in the tree, on each plan's row.
 */
import { Icon, Meter } from '@console/axf/react';
import { formatTokens, formatUsd } from './format';
import type { Totals } from './fixerRun';

const CLASSES: { key: keyof Totals['tokensByClass']; label: string }[] = [
  { key: 'input', label: 'In' },
  { key: 'output', label: 'Out' },
  { key: 'cacheRead', label: 'Cache read' },
  { key: 'cacheWrite', label: 'Cache write' },
];

export function CostMeter({ totals: t }: { totals: Totals }) {
  const capped = t.capUsd > 0;
  const pct = Math.round(t.usdFraction * 100);
  return (
    <section className="axp-fixer-watch__strip axp-fixer-watch__strip--cost" aria-label="Cost" data-axf-target="section:fixer-watch.cost">
      <h2 className="axp-fixer-watch__striphead fx-small fx-muted"><Icon name="chart" size={12} /> Cost</h2>
      <dl className="axp-fixer-watch__figures">
        <div className="axp-fixer-watch__figure" data-axf-target="stat:fixer-watch.usd">
          <dt className="fx-small fx-muted">Dollars</dt>
          <dd className="axp-fixer-watch__value" aria-live="off">{formatUsd(t.usd)}</dd>
          {capped
            ? <dd className="axp-fixer-watch__sub"><Meter value={pct} active={t.live} small label={`Spend cap used: ${pct}% of ${formatUsd(t.capUsd)}`} /></dd>
            : <dd className="axp-fixer-watch__sub fx-small fx-muted">No spend cap</dd>}
        </div>
        <div className="axp-fixer-watch__figure" data-axf-target="stat:fixer-watch.tokens">
          <dt className="fx-small fx-muted">Tokens</dt>
          <dd className="axp-fixer-watch__value" aria-live="off" title={`${t.tokens.toLocaleString('en-US')} tokens`}>{formatTokens(t.tokens)}</dd>
          <dd className="axp-fixer-watch__sub">
            <ul className="axp-fixer-watch__classes fx-small fx-muted" aria-label="Tokens by price class">
              {CLASSES.map((c) => <li key={c.key} title={`${t.tokensByClass[c.key].toLocaleString('en-US')} tokens`}>{c.label} <b>{formatTokens(t.tokensByClass[c.key])}</b></li>)}
            </ul>
          </dd>
        </div>
      </dl>
    </section>
  );
}
