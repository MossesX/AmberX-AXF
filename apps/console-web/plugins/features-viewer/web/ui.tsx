/**
 * Features viewer (rule 30): the features table (features@1, namespace `features`) as one searchable grid.
 *
 * Every row is one feature: its title, status, kind, where it lives (area, module, plugin, app) and the build and PR
 * that shipped it. Search matches every word in those fields (and #PR); the status filter cuts the grid to one status,
 * and its options carry the counts for the current search. A row opens to its notes and the rest of its fields.
 *
 * Read-only: the table is written by framework/cli/features.mjs. API: GET /api/plugins/features-viewer/features
 * (server/__init__.py). When the server part is off or the table was never imported, the screen says so.
 *
 * Built only from framework controls (TextField, SelectField, Chip, PageToolbar, DataGrid) and --fx-*
 * tokens; features-viewer.css only lays out.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Chip, PageToolbar, SelectField, TextField, useIsPhone, usePublishPageState, useRuntime, useToolbarHandlers } from '@console/axf/react';
import { DataGrid, type GridColumn, type GridSort } from '@console/axf/libs/datagrid';
import { EmptyState, LoadingSkeleton } from '@console/emptyState';
import { pluginApi } from '@console/plugins';
import './features-viewer.css';

export const FOLDER = 'features-viewer';
export const VIEW = 'features-viewer';
const T = 'Features';
const api = pluginApi(FOLDER, 'The features viewer', { unavailable: 'The features viewer is switched off or its server part is not running.' });

export const STATUSES = ['built', 'partial', 'placeholder', 'planned', 'shipped'] as const;
export type Status = (typeof STATUSES)[number];
const STATUS_LABEL: Record<Status, string> = { built: 'Built', partial: 'Partial', placeholder: 'Placeholder', planned: 'Planned', shipped: 'Shipped' };
const STATUS_TONE: Partial<Record<Status, 'accent' | 'success' | 'warning' | 'danger'>> = { built: 'success', partial: 'warning', shipped: 'accent' };
const ROW_TONE: Record<Status, string> = { built: 'success', partial: 'warning', placeholder: 'muted', planned: 'info', shipped: 'accent' };

export type Feature = {
  id: string; title: string; status: Status; kind: string; area: string; category: string; module: string; plugin: string; app: string;
  wave: number; build: string; branch: string; pr: number; source: string; shippedAt: string; updatedAt: string; notes: string;
};
type FeatureList = { available: boolean; total: number; count: number; byStatus: Record<Status, number>; features: Feature[] };

const where = (f: Feature) => [f.area, f.module, f.plugin, f.app].filter(Boolean).join(' · ');
const day = (iso: string) => (iso ? iso.slice(0, 10) : '');

export function StatusChip({ status }: { status: Status }) {
  return <Chip tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Chip>;
}

function FeatureDetail({ f }: { f: Feature }) {
  const facts: [string, string][] = [
    ['Id', f.id], ['Kind', f.kind], ['Category', f.category], ['Area', f.area], ['Module', f.module], ['Plugin', f.plugin], ['App', f.app],
    ['Wave', f.wave ? String(f.wave) : ''], ['Build', f.build], ['Branch', f.branch], ['PR', f.pr ? `#${f.pr}` : ''], ['Source', f.source],
    ['Shipped', day(f.shippedAt)], ['Updated', day(f.updatedAt)],
  ];
  return (
    <div className="axp-features-viewer__detail">
      {f.notes ? <p className="axp-features-viewer__notes">{f.notes}</p> : null}
      <dl className="axp-features-viewer__facts">
        {facts.filter(([, v]) => v).map(([k, v]) => <div key={k} className="axp-features-viewer__fact"><dt>{k}</dt><dd className={k === 'Id' || k === 'Branch' ? 'fx-mono' : ''}>{v}</dd></div>)}
      </dl>
    </div>
  );
}

export function FeaturesView() {
  const rt = useRuntime();
  const phone = useIsPhone();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<Status | ''>('');
  const [list, setList] = useState<FeatureList | null>(null);
  const [error, setError] = useState('');
  const [sort, setSort] = useState<GridSort>(null);
  const [expanded, setExpanded] = useState<string[]>([]);

  const load = useCallback((fresh = false) => {
    const p = new URLSearchParams();
    if (q.trim()) p.set('q', q.trim());
    if (status) p.set('status', status);
    if (fresh) p.set('fresh', '1');
    return api.call<FeatureList>(`features?${p}`).then((r) => { setList(r); setError(''); }, (e: Error) => setError(e.message));
  }, [q, status]);
  useEffect(() => { const t = window.setTimeout(() => { void load(); }, 200); return () => window.clearTimeout(t); }, [load]);

  const filtered = !!(q || status);
  usePublishPageState(VIEW, { count: list?.count ?? 0, total: list?.total ?? 0, filtered });
  useToolbarHandlers(VIEW, {
    'features-viewer.refresh': async () => { await load(true); rt.toast('Features reloaded', 'success', T); return { count: list?.count ?? 0 }; },
    'features-viewer.clear': () => { setQ(''); setStatus(''); return { cleared: true }; },
    'features-viewer.expand': () => { setExpanded(expanded.length ? [] : (list?.features ?? []).map((f) => f.id)); return { expanded: !expanded.length }; },
  });

  // one flexible column (the title): a row sizes its own tracks, so a second fr column would shift the cells row by row
  const columns: GridColumn<Feature>[] = useMemo(() => [
    { id: 'title', label: 'Feature', fixed: true, width: 'minmax(calc(var(--fx-space) * 46), 1fr)', sortValue: (f) => f.title.toLowerCase(),
      render: (f) => <span className="axp-features-viewer__title" title={f.id} data-axf-target={`feature:${f.id}`}>{f.title}</span> },
    { id: 'status', label: 'Status', width: 'calc(var(--fx-space) * 24)', sortValue: (f) => STATUSES.indexOf(f.status), render: (f) => <StatusChip status={f.status} /> },
    { id: 'kind', label: 'Kind', width: 'calc(var(--fx-space) * 18)', sortValue: (f) => f.kind, render: (f) => <span className="fx-small fx-muted">{f.kind}</span> },
    { id: 'where', label: 'Where', width: 'calc(var(--fx-space) * 56)', sortValue: (f) => where(f), render: (f) => <span className="axp-features-viewer__clip fx-small" title={where(f)}>{where(f)}</span> },
    { id: 'build', label: 'Build', width: 'calc(var(--fx-space) * 48)', sortValue: (f) => f.build,
      render: (f) => <span className="axp-features-viewer__clip fx-mono fx-small" title={f.build}>{f.build}</span> },
    { id: 'pr', label: 'PR', width: 'calc(var(--fx-space) * 14)', align: 'end', sortValue: (f) => f.pr, render: (f) => <span className="fx-mono fx-small">{f.pr ? `#${f.pr}` : ''}</span> },
    { id: 'updated', label: 'Updated', width: 'calc(var(--fx-space) * 24)', sortValue: (f) => f.updatedAt || f.shippedAt, render: (f) => <span className="fx-small fx-muted">{day(f.updatedAt || f.shippedAt)}</span> },
  ], []);

  const rows = useMemo(() => {
    const all = list?.features ?? [];
    const col = sort && columns.find((c) => c.id === sort.col);
    if (!sort || !col?.sortValue) return all;
    const v = col.sortValue;
    return [...all].sort((a, b) => { const x = v(a), y = v(b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir; });
  }, [list, sort, columns]);

  const statusOptions = STATUSES.map((s) => ({ value: s, label: `${STATUS_LABEL[s]} (${list?.byStatus?.[s] ?? 0})` }));
  const toggle = (id: string) => setExpanded((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
  const onSort = (col: string | null) => setSort((s) => (!col ? null : s?.col === col ? (s.dir === 1 ? { col, dir: -1 } : null) : { col, dir: 1 }));

  return (
    <div className="fx-stack fx-stack--lg axp-features-viewer" data-axf-target="panel:features-viewer">
      <header className="fx-pagehead">
        <div>
          <p className="fx-eyebrow">Features table · {list ? `${list.count} of ${list.total}` : '…'}</p>
          <h1>{T}</h1>
          <p className="fx-muted">Every feature of the framework, one row each: what it is, its status, where it lives and the build that shipped it.</p>
        </div>
      </header>
      <PageToolbar view={VIEW} />
      <div className="axp-features-viewer__filters" role="toolbar" aria-label="Features search and filter">
        <TextField className="axp-features-viewer__search" label="Search" type="search" placeholder="Title, area, plugin, build, #PR…" value={q} onChange={setQ} />
        <SelectField className="axp-features-viewer__status" label="Status" value={status} empty="Every status" options={statusOptions} onChange={(v) => setStatus(v as Status | '')} />
      </div>
      <div className="axp-features-viewer__grid">
        {error ? <EmptyState icon="alert">{error}</EmptyState>
          : !list ? <LoadingSkeleton />
          : !list.available ? <EmptyState icon="clock">The features table has not been imported here yet (framework/cli/features.mjs import).</EmptyState>
          : (
            <DataGrid<Feature>
              id="features-viewer" label="Features" columns={columns} rowId={(f) => f.id} rowLabel={(f) => f.title}
              groups={[{ id: 'all', title: `Features (${rows.length})`, icon: 'list', rows, groups: [], fixed: true }]}
              hidden={phone ? ['kind', 'where', 'build', 'updated'] : []}
              sort={sort} onSort={onSort}
              expanded={expanded} onToggleExpand={toggle}
              renderDetail={(f) => <FeatureDetail f={f} />}
              rowTone={(f) => ROW_TONE[f.status]}
              rowRef={(f) => ({ kind: 'feature', id: f.id })}
              empty={<EmptyState icon="search" compact>No feature matches this search{status ? ` with status ${STATUS_LABEL[status]}` : ''}.</EmptyState>}
            />
          )}
      </div>
    </div>
  );
}
