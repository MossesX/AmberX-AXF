/**
 * The Pipeline screen's List view: every build on the pipeline in one framework DataGrid.
 *
 * One row per build of the snapshot (the same builds the map draws): id, title, stage, status, priority, model,
 * account, age and PR. Every column sorts (a click on its header: up, down, back to the pipeline's own order, which is
 * stage by stage as the map reads). A click on a row opens the build's detail drawer, the same one the map opens.
 *
 * Deep links: the grid is view:pipeline/grid:pipeline.list and every row view:pipeline/grid:pipeline.list/row:<build>
 * (the DataGrid registers them). pipeline.show:list:row:<build> opens the list with that row picked;
 * pipeline.show:list:row:<build>/detail opens its detail too. The data is GET /api/pipeline/status, so MCP
 * (pipeline_status), `axf pipeline status` and voice read the same rows.
 */
import { useMemo, useState } from 'react';
import { Chip, ModelBadge, safeHref } from '@console/axf/react';
import { DataGrid, type GridColumn, type GridSort } from '@console/axf/libs/datagrid';
import { ageText, type BuildChip, type Snapshot } from './api';
import { chipTrouble } from './MapView';

export const LIST_GRID = 'pipeline.list';
interface Row extends BuildChip { stageLabel: string; stageAt: number; prNumber: number; prUrl: string }

const nextSort = (cur: GridSort, col: string | null): GridSort => (!col ? null : cur?.col === col ? (cur.dir === 1 ? { col, dir: -1 } : null) : { col, dir: 1 });
const PRIORITY_AT: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3, P4: 4 };
const em = (n: number) => `calc(var(--fx-font-size) * ${n})`;

export function ListView({ s, live, focus, onOpen }: { s: Snapshot; live: boolean; focus: string; onOpen: (t: { kind: 'build'; id: string }) => void }) {
  const [sort, setSort] = useState<GridSort>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const repo = s.repo ?? '';
  const rows = useMemo<Row[]>(() => s.stages.flatMap((st, i) => st.builds.map((b) => {
    const n = Number(/(\d+)/.exec(b.pr)?.[1] ?? 0);
    return { ...b, stageLabel: st.label, stageAt: i, prNumber: n, prUrl: n && repo ? `https://github.com/${repo}/pull/${n}` : '' };
  })), [s, repo]);
  const cols = useMemo<GridColumn<Row>[]>(() => [
    { id: 'id', label: 'Id', width: em(5.5), sortable: true, sortValue: (r) => r.number || r.id, render: (r) => <span className="fx-mono fx-small" title={r.id}>{r.number || r.id}</span> },
    { id: 'title', label: 'Title', width: `minmax(${em(10)}, ${em(16)})`, fixed: true, sortable: true, sortValue: (r) => r.title.toLowerCase(), render: (r) => <span className="axp-pipeline-list__title" title={r.why || r.title}>{r.title}</span> },
    { id: 'stage', label: 'Stage', width: em(7.5), sortable: true, sortValue: (r) => r.stageAt, render: (r) => <span className="fx-small">{r.stageLabel}</span> },
    { id: 'status', label: 'Status', width: em(10.5), sortable: true, sortValue: (r) => r.label.toLowerCase(), render: (r) => {
      const t = chipTrouble(r);
      return <span className="axp-pipeline-list__status"><span className="fx-small">{r.label}</span>{t && t.word !== r.label && <Chip tone={live ? t.tone : undefined}>{t.word}</Chip>}{r.flags.active && live && <Chip tone="accent">Active</Chip>}</span>;
    } },
    { id: 'priority', label: 'Priority', width: em(4.5), sortable: true, sortValue: (r) => PRIORITY_AT[r.priority] ?? 9, render: (r) => <span className="fx-small">{r.priority || '—'}</span> },
    { id: 'model', label: 'Model', width: em(4.5), sortable: true, sortValue: (r) => r.model, render: (r) => (r.model ? <ModelBadge model={r.model} compact /> : <span className="fx-muted">—</span>) },
    { id: 'account', label: 'Account', width: em(5), sortable: true, sortValue: (r) => r.account, render: (r) => <span className="fx-small">{r.account || '—'}</span> },
    { id: 'age', label: 'Age', width: em(4.5), align: 'end', sortable: true, sortValue: (r) => r.ageSec ?? -1, render: (r) => <span className="fx-small fx-muted" title={r.since ? `at this status since ${r.since}` : undefined}>{live ? ageText(r.ageSec) || '—' : '—'}</span> },
    { id: 'pr', label: 'PR', width: em(4), align: 'end', sortable: true, sortValue: (r) => r.prNumber, render: (r) => (r.prUrl ? <a className="fx-small" href={safeHref(r.prUrl)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{r.pr}</a> : <span className="fx-small">{r.pr || '—'}</span>) },
  ], [live]);
  const sorted = useMemo(() => {
    const c = sort ? cols.find((x) => x.id === sort.col) : null;
    if (!sort || !c?.sortValue) return rows;
    const v = c.sortValue;
    return [...rows].sort((a, b) => { const x = v(a); const y = v(b); return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * sort.dir; });
  }, [rows, sort, cols]);
  const picked = /^(?:row:)?([^/]+)/.exec(focus)?.[1] ?? '';
  return (
    <div className="axp-pipeline-list">
      <DataGrid<Row> id={LIST_GRID} label="Pipeline: every build" columns={cols} rowId={(r) => r.id} rowLabel={(r) => r.title}
        groups={[{ id: 'builds', title: `${rows.length} build${rows.length === 1 ? '' : 's'}${sort ? ` · sorted by ${cols.find((c) => c.id === sort.col)?.label.toLowerCase() ?? sort.col}` : ' · in pipeline order'}`, rows: sorted, groups: [], fixed: true }]}
        hidden={hidden} onToggleColumn={(c, show) => setHidden((h) => (show ?? h.includes(c) ? h.filter((x) => x !== c) : [...h, c]))} onShowAll={() => setHidden([])}
        sort={sort} onSort={(c) => setSort((cur) => nextSort(cur, c))}
        rowTone={(r) => (live ? r.tone : 'muted')} selected={rows.some((r) => r.id === picked) ? picked : null}
        onRowClick={(r) => onOpen({ kind: 'build', id: r.id })}
        empty={<div className="fx-empty">No builds are on the pipeline.</div>} />
    </div>
  );
}
