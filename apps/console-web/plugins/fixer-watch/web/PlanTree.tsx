/**
 * Fixer watch: the Plan tree tab. Every plan the fixer makes, with each decision and action nested under what caused
 * it (fixer-run@1: an action hangs under its decision, the decision about a result hangs under that action).
 *
 * The rows are the reducer's (`flatRows`): parents first, siblings in the order they happened, a collapsed branch
 * keeps its own line and hides everything under it. Each row shows its type, its title, a live badge (running,
 * passed, failed, skipped), how long it has run and what it cost; a plan row shows the cost of everything under it.
 * The twisty opens and closes a branch; a single click on a row opens its details inline (RowDetails); right-click
 * (or a long press) opens the row's menu (context target `fixer-watch-row`). Arrow keys move through the rows the
 * way a tree does: up and down between rows, right opens a branch, left closes it or goes to the parent.
 *
 * Collapsed branches, open details and the selection are the page's own, keyed by node id (contextMenu.ts `tree`),
 * so they survive a reconnect and a snapshot.
 */
import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { Chip, Icon, IconButton } from '@console/axf/react';
import { ROW_TARGET, tree, useTree } from './contextMenu';
import { formatSpan, formatUsd } from './format';
import { flatRows, type FixerState, type NodeType, type Row, type Status, type Totals } from './fixerRun';
import { RowDetails } from './RowDetails';
import { TreeToolbar } from './TreeToolbar';
import type { Feed } from './useFixerStream';

const TYPE_ICON: Record<NodeType, string> = { plan: 'list', decision: 'branch', action: 'zap' };
const TYPE_WORD: Record<NodeType, string> = { plan: 'Plan', decision: 'Decision', action: 'Action' };
const STATUS_WORD: Record<Status, string> = { running: 'Running', passed: 'Passed', failed: 'Failed', skipped: 'Skipped' };
const STATUS_TONE: Record<Status, 'accent' | 'success' | 'danger' | undefined> = { running: 'accent', passed: 'success', failed: 'danger', skipped: undefined };
const STATUS_ICON: Record<Status, string> = { running: 'refresh', passed: 'check', failed: 'x', skipped: 'minus' };

/** The dollars a row shows: a plan its whole subtree, any other row its own spend. */
const shownUsd = (row: Row): number => (row.type === 'plan' ? row.subtreeCost.usd : row.cost.usd);

function TreeRow({ row, open, selected, focusable }: { row: Row; open: boolean; selected: boolean; focusable: boolean }) {
  const usd = shownUsd(row);
  const label = `${TYPE_WORD[row.type]}: ${row.title || row.id}, ${STATUS_WORD[row.status]}`;
  return (
    <li
      className={`axp-fixer-watch__node is-${row.type} is-${row.status}${selected ? ' is-selected' : ''}${open ? ' is-open' : ''}`}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-expanded={row.hasChildren ? !row.collapsed : undefined}
      aria-selected={selected}
      aria-label={label}
      data-row={row.id}
      data-fx-ctx-target={ROW_TARGET}
      data-fx-ctx-payload={row.id}
      data-axf-target={`row:fixer-watch.${row.id}`}
    >
      <div className="axp-fixer-watch__line" style={{ paddingInlineStart: `calc(var(--axp-fixer-watch-indent) * ${row.depth})` }}>
        {row.hasChildren
          ? <IconButton className="axp-fixer-watch__twisty" icon={row.collapsed ? 'chevron-right' : 'chevron-down'} label={`${row.collapsed ? 'Expand' : 'Collapse'} ${row.title || row.id}`} id={`twisty-${row.id}`} tabIndex={-1} onClick={() => tree.toggle(row.id)} />
          : <span className="axp-fixer-watch__twisty axp-fixer-watch__twisty--none" aria-hidden="true" />}
        <button type="button" data-fx-row className="axp-fixer-watch__row" tabIndex={focusable ? 0 : -1} aria-expanded={open} aria-controls={open ? `axp-fixer-watch-details-${row.id}` : undefined} title={open ? 'Hide the details' : 'Show the details'} onClick={() => tree.details(row.id)}>
          <span className="axp-fixer-watch__type" title={TYPE_WORD[row.type]}><Icon name={TYPE_ICON[row.type]} size={14} /></span>
          <span className="axp-fixer-watch__title">{row.title || row.id}</span>
          <span className="axp-fixer-watch__badge"><Chip tone={STATUS_TONE[row.status]}><Icon name={STATUS_ICON[row.status]} size={11} /> {STATUS_WORD[row.status]}</Chip></span>
          <span className="axp-fixer-watch__time fx-small fx-muted">{row.durationMs > 0 ? formatSpan(row.durationMs) : ''}</span>
          <span className={`axp-fixer-watch__cost fx-small${row.type === 'plan' ? ' is-plan' : ' fx-muted'}`} title={row.type === 'plan' ? 'Cost of this plan: everything under it' : 'Cost of this row'}>{usd > 0 || row.type === 'plan' ? formatUsd(usd) : ''}</span>
        </button>
      </div>
      {open && <div id={`axp-fixer-watch-details-${row.id}`} className="axp-fixer-watch__detailwrap" style={{ marginInlineStart: `calc(var(--axp-fixer-watch-indent) * ${row.depth + 1})` }}><RowDetails row={row} onShowInTerminal={(id) => tree.showInTerminal(id)} /></div>}
    </li>
  );
}

export function PlanTree({ state, totals, sinceMs, feed }: { state: FixerState; totals: Totals; sinceMs: number; feed: Feed }) {
  const ui = useTree();
  const box = useRef<HTMLUListElement>(null);
  const rows = useMemo(() => flatRows(state, { collapsed: ui.collapsed, sinceMs }), [state, ui.collapsed, sinceMs]);
  const runningId = totals.actionId || [...state.nodes].reverse().find((n) => n.type === 'action' && n.status === 'running')?.id || '';
  const focusId = rows.some((r) => r.id === ui.selected) ? ui.selected : rows[0]?.id ?? '';

  // "Select row" and "Go to running": bring the row into view and put the keyboard on it.
  useEffect(() => {
    if (!ui.reveal) return;
    const el = box.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(ui.reveal.id)}"] .axp-fixer-watch__row`);
    if (!el) return;
    el.scrollIntoView({ block: 'nearest' });
    el.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ui.reveal?.n]);

  const focusRow = (id: string) => {
    tree.select(id);
  };
  const onKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const at = (e.target as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset.row;
    if (!at || !(e.target as HTMLElement).classList.contains('axp-fixer-watch__row')) return;
    const i = rows.findIndex((r) => r.id === at);
    const row = rows[i];
    if (!row) return;
    let handled = true;
    if (e.key === 'ArrowDown') { const next = rows[i + 1]; if (next) focusRow(next.id); }
    else if (e.key === 'ArrowUp') { const prev = rows[i - 1]; if (prev) focusRow(prev.id); }
    else if (e.key === 'Home') { const first = rows[0]; if (first) focusRow(first.id); }
    else if (e.key === 'End') { const last = rows[rows.length - 1]; if (last) focusRow(last.id); }
    else if (e.key === 'ArrowRight') { if (row.hasChildren && row.collapsed) tree.expand(row.id); else { const next = rows[i + 1]; if (next && next.depth > row.depth) focusRow(next.id); } }
    else if (e.key === 'ArrowLeft') { if (row.hasChildren && !row.collapsed) tree.collapse(row.id); else if (row.parent && rows.some((r) => r.id === row.parent)) focusRow(row.parent); }
    else handled = false;
    if (handled) e.preventDefault();
  };

  return (
    <div className="axp-fixer-watch__pane axp-fixer-watch__pane--tree" data-axf-target="pane:fixer-watch.tree">
      <TreeToolbar counts={totals.counts} collapsedCount={ui.collapsed.size} runningId={runningId} />
      {rows.length === 0
        ? <p className="axp-fixer-watch__empty fx-small fx-muted">{feed === 'none' ? 'The fixer has not run yet. Every plan it makes will be added here.' : feed === 'ended' ? 'This run made no plan.' : 'No plan yet. The first one appears here as soon as the fixer makes it.'}</p>
        : (
          <ul ref={box} className="axp-fixer-watch__tree" role="tree" aria-label="Plan tree" onKeyDown={onKey}>
            {rows.map((row) => <TreeRow key={row.id} row={row} open={ui.open.has(row.id)} selected={ui.selected === row.id} focusable={row.id === focusId} />)}
          </ul>
        )}
    </div>
  );
}
