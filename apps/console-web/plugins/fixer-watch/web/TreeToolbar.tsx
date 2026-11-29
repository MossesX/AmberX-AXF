/**
 * Fixer watch: the plan tree's toolbar. Expand all, Collapse all, Go to the running row, and the badge counts.
 *
 * The buttons are the page toolbar asset `view:fixer-watch` (assets/toolbar/fixer-watch.json; handlers
 * `fixer-watch.expand-all | collapse-all | running`), so they can be restyled, reordered and pressed through the API
 * like every page toolbar. The handwritten bar is its fallback while the asset is not loaded.
 */
import { Button, Chip, PageToolbar, usePublishPageState, useToolbarHandlers } from '@console/axf/react';
import { tree, VIEW_ID } from './contextMenu';
import type { Totals } from './fixerRun';

export function TreeToolbar({ counts, collapsedCount, runningId }: { counts: Totals['counts']; collapsedCount: number; runningId: string }) {
  const rows = counts.all.total;
  const a = counts.action;
  usePublishPageState(VIEW_ID, { rows: rows > 0, collapsed: collapsedCount > 0, running: !!runningId });
  useToolbarHandlers(VIEW_ID, {
    'fixer-watch.expand-all': () => { tree.expandAll(); return { ok: true }; },
    'fixer-watch.collapse-all': () => { tree.collapseAll(); return { ok: true }; },
    'fixer-watch.running': () => ({ ok: runningId ? tree.select(runningId) : false }),
  });
  return (
    <div className="axp-fixer-watch__treebar">
      <PageToolbar view="fixer-watch" label="Plan tree" fallback={(
        <div className="axp-fixer-watch__bar" role="toolbar" aria-label="Plan tree">
          <Button size="sm" tone="neutral" icon="maximize" disabled={!rows || !collapsedCount} id="expand-all" onClick={() => tree.expandAll()}>Expand all</Button>
          <Button size="sm" tone="neutral" icon="minimize" disabled={!rows} id="collapse-all" onClick={() => tree.collapseAll()}>Collapse all</Button>
          <Button size="sm" tone="quiet" icon="zap" disabled={!runningId} id="go-to-running" onClick={() => tree.select(runningId)}>Go to running</Button>
        </div>
      )} />
      <p className="axp-fixer-watch__counts fx-small" role="status" aria-label="Actions by result" data-axf-target="status:fixer-watch.counts">
        <Chip tone={a.running ? 'accent' : undefined}>{a.running} running</Chip>
        <Chip tone={a.passed ? 'success' : undefined}>{a.passed} passed</Chip>
        <Chip tone={a.failed ? 'danger' : undefined}>{a.failed} failed</Chip>
        <Chip>{a.skipped} skipped</Chip>
        <span className="fx-muted">{counts.plan.total} plan{counts.plan.total === 1 ? '' : 's'} · {counts.decision.total} decision{counts.decision.total === 1 ? '' : 's'}</span>
      </p>
    </div>
  );
}
