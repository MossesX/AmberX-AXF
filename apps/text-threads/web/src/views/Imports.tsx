import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { ViewRoute } from '../App';
import { Button, Chip, Container, Note, useIsPhone } from '../axf/react';
import { DataGrid, type GridColumn, type GridGroup } from '../axf/libs/datagrid';
import { listImports, type ImportRow } from '../imports/api';
import { formatBytes, formatCount, formatDuration, formatEastern, isRunning, missingOf, nextSort, plural, statusLabel, statusTone, timeOf, type SortState } from '../imports/format';
import { usePolled } from '../imports/usePolled';
import '../imports/imports.css';

/** Every backup that was uploaded and what it brought in. A row opens its report. */
export const route: ViewRoute = { path: '/imports', title: 'Imports', nav: true, icon: 'download', order: 30 };

const GRID_ID = 'text-threads-imports';
/** Column tracks, in theme space units. */
const W = {
  file: 'minmax(calc(var(--fx-space) * 32), 3fr)',
  /** A phone scrolls the grid sideways: a fixed first track keeps every row's columns in line. */
  filePhone: 'calc(var(--fx-space) * 28)',
  status: 'calc(var(--fx-space) * 16)',
  count: 'calc(var(--fx-space) * 11)',
  wide: 'calc(var(--fx-space) * 14)',
  size: 'calc(var(--fx-space) * 13)',
  date: 'calc(var(--fx-space) * 30)',
};
/** Columns a phone starts without; the column menu brings them back. */
const PHONE_HIDDEN = ['size', 'attachments', 'claimed', 'finished'];

const keepPolling = (rows: ImportRow[]) => rows.some((r) => isRunning(r.status));
const missing = (r: ImportRow) => (r.status === 'done' ? missingOf(r.claimedCount, r.smsCount, r.mmsCount) : null);
const num = (value: number | null) => <span className="tt-imports__num">{formatCount(value)}</span>;

function rowTone(r: ImportRow): string {
  if (r.status === 'failed') return 'danger';
  if (r.status === 'importing') return 'accent';
  if (r.status === 'done') return (missing(r) ?? 0) > 0 ? 'warning' : 'success';
  return 'muted';
}

export default function Imports() {
  const navigate = useNavigate();
  const phone = useIsPhone();
  const { data, error, loading, reload } = usePolled(listImports, keepPolling, 'imports');
  const [hidden, setHidden] = useState<string[]>(() => (phone ? PHONE_HIDDEN : []));
  const [sort, setSort] = useState<SortState>(null);

  const rows = useMemo(() => data ?? [], [data]);
  const running = rows.filter((r) => isRunning(r.status)).length;
  const short = rows.filter((r) => (missing(r) ?? 0) > 0).length;
  const groups = useMemo<GridGroup<ImportRow>[]>(() => [{ id: 'all', title: 'Imports', rows, groups: [] }], [rows]);

  const columns = useMemo<GridColumn<ImportRow>[]>(() => [
    {
      id: 'filename', label: 'Backup file', width: phone ? W.filePhone : W.file, fixed: true, sortable: true, sortValue: (r) => r.filename.toLowerCase(),
      render: (r) => (
        <span className="tt-imports__name">
          <Link to={`/imports/${r.id}`} title={r.filename}>{r.filename || `Import ${r.id}`}</Link>
          {r.status === 'failed' && r.error && <span className="fx-muted" title={r.error}>{r.error}</span>}
        </span>
      ),
    },
    {
      id: 'status', label: 'Status', width: W.status, sortable: true, sortValue: (r) => statusLabel(r.status),
      render: (r) => <Chip tone={(missing(r) ?? 0) > 0 ? 'warning' : statusTone(r.status)}>{(missing(r) ?? 0) > 0 ? `${formatCount(missing(r))} missing` : statusLabel(r.status)}</Chip>,
    },
    { id: 'createdAt', label: 'Uploaded', width: W.date, sortable: true, sortValue: (r) => timeOf(r.createdAt) || 0, render: (r) => <span className="tt-imports__when">{formatEastern(r.createdAt)}</span> },
    { id: 'size', label: 'Size', width: W.size, align: 'end', sortable: true, sortValue: (r) => r.sizeBytes ?? 0, render: (r) => <span className="tt-imports__num">{formatBytes(r.sizeBytes)}</span> },
    { id: 'sms', label: 'SMS', width: W.count, align: 'end', sortable: true, sortValue: (r) => r.smsCount ?? 0, render: (r) => num(r.smsCount) },
    { id: 'mms', label: 'MMS/RCS', width: W.count, align: 'end', sortable: true, sortValue: (r) => r.mmsCount ?? 0, render: (r) => num(r.mmsCount) },
    { id: 'attachments', label: 'Attachments', width: W.wide, align: 'end', sortable: true, sortValue: (r) => r.attachmentCount ?? 0, render: (r) => num(r.attachmentCount) },
    { id: 'claimed', label: 'File claims', width: W.wide, align: 'end', sortable: true, sortValue: (r) => r.claimedCount ?? 0, render: (r) => num(r.claimedCount) },
    { id: 'new', label: 'New', width: W.count, align: 'end', sortable: true, sortValue: (r) => r.newMessages ?? 0, render: (r) => num(r.newMessages) },
    {
      id: 'finished', label: 'Finished', width: W.date, sortable: true, sortValue: (r) => timeOf(r.finishedAt) || 0,
      render: (r) => (r.finishedAt ? <span className="tt-imports__when" title={formatDuration(r.createdAt, r.finishedAt)}>{formatEastern(r.finishedAt)}</span> : <span className="fx-muted">{isRunning(r.status) ? 'Running' : '–'}</span>),
    },
  ], [phone]);

  return (
    <Container
      title="Imports" icon="download" className="tt-imports"
      actions={(
        <div className="fx-row fx-row--tight" role="toolbar" aria-label="Imports">
          <Button size="sm" icon="refresh" onClick={reload}>Refresh</Button>
          <Button size="sm" tone="primary" icon="upload" onClick={() => navigate('/upload')}>Upload a backup</Button>
        </div>
      )}
    >
      <div className="fx-stack">
        {error && <Note tone="danger">The imports could not be loaded: {error}</Note>}
        {running > 0 && <Note tone="info">{plural(running, 'import')} still running. This list updates by itself.</Note>}
        {short > 0 && <Note tone="warning">{plural(short, 'import')} read fewer messages than the backup file claims. Open the report to see the count.</Note>}
        <div className="tt-imports__scroll">
          <DataGrid<ImportRow>
            id={GRID_ID} label="Imports" groups={groups} columns={columns}
            rowId={(r) => String(r.id)} rowLabel={(r) => r.filename}
            hidden={hidden}
            onToggleColumn={(c, show) => setHidden((h) => ((show ?? h.includes(c)) ? h.filter((x) => x !== c) : [...h, c]))}
            onShowAll={() => setHidden([])}
            sort={sort} onSort={(c) => setSort((s) => nextSort(s, c))}
            rowTone={rowTone}
            onRowClick={(r, e) => { if (!(e.target as HTMLElement).closest('a, button, input')) navigate(`/imports/${r.id}`); }}
            empty={loading ? 'Loading the imports…' : error ? 'Nothing to show.' : 'No backups imported yet. Upload one to start.'}
          />
        </div>
      </div>
    </Container>
  );
}
