import { useCallback, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { ViewProps, ViewRoute } from '../App';
import { Button, Chip, Container, Note, useIsPhone } from '../axf/react';
import { DataGrid, type GridColumn, type GridGroup } from '../axf/libs/datagrid';
import { getImport, type ImportReportData, type ImportThreadRow } from '../imports/api';
import { formatBytes, formatCount, formatDuration, formatEastern, isRunning, nextSort, plural, statusLabel, statusTone, type SortState } from '../imports/format';
import { usePolled } from '../imports/usePolled';
import '../imports/imports.css';

/** One import's report: what was read, next to what the backup file says it holds, in total and per thread. */
export const route: ViewRoute = { path: '/imports/:id', title: 'Import report' };

const W = {
  name: 'minmax(calc(var(--fx-space) * 32), 3fr)',
  /** A phone scrolls the grid sideways: a fixed first track keeps every row's columns in line. */
  namePhone: 'calc(var(--fx-space) * 28)',
  count: 'calc(var(--fx-space) * 11)',
  wide: 'calc(var(--fx-space) * 14)',
};

const keepPolling = (report: ImportReportData) => isRunning(report.status);
const num = (value: number) => <span className="tt-imports__num">{formatCount(value)}</span>;

function Total({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="tt-imports__total">
      <dt>{label}</dt>
      <dd>{formatCount(value)}</dd>
    </div>
  );
}

/** The plain answer to "did every message come across?". */
function Verdict({ report }: { report: ImportReportData }) {
  const { totals } = report;
  if (report.status === 'failed') return <Note tone="danger">This import failed{report.error ? `: ${report.error}` : '.'} The counts below are what was read before it stopped.</Note>;
  if (isRunning(report.status)) return <Note tone="info">{report.status === 'importing' ? 'The import is still running.' : 'The import has not started yet.'} This page updates by itself.</Note>;
  const missing = totals.missing;
  if (missing === null) return <Note tone="info">The backup file does not say how many messages it holds, so there is no count to check against. {plural(totals.messages, 'message')} read.</Note>;
  if (missing > 0) {
    return (
      <Note tone="warning">
        {plural(missing, 'message')} missing. The backup file claims {formatCount(totals.claimed)}, the import read {formatCount(totals.messages)} ({formatCount(totals.sms)} SMS and {formatCount(totals.mms)} MMS/RCS).
      </Note>
    );
  }
  if (missing < 0) return <Note tone="info">The import read {plural(-missing, 'message')} more than the backup file claims ({formatCount(totals.messages)} read, {formatCount(totals.claimed)} claimed). Nothing is missing.</Note>;
  return <Note tone="success">Every message is counted: the backup file claims {formatCount(totals.claimed)} and the import read {formatCount(totals.messages)}.</Note>;
}

export default function ImportReport({ params }: ViewProps) {
  const id = params.id ?? '';
  const navigate = useNavigate();
  const phone = useIsPhone();
  const load = useCallback((signal: AbortSignal) => getImport(id, signal), [id]);
  const { data: report, error, loading, reload } = usePolled(load, keepPolling, `import:${id}`);
  const [sort, setSort] = useState<SortState>(null);

  const threads = useMemo(() => report?.threads ?? [], [report]);
  const groups = useMemo<GridGroup<ImportThreadRow>[]>(() => [{ id: 'all', title: 'Threads', rows: threads, groups: [] }], [threads]);
  const columns = useMemo<GridColumn<ImportThreadRow>[]>(() => [
    {
      id: 'name', label: 'Thread', width: phone ? W.namePhone : W.name, fixed: true, sortable: true, sortValue: (r) => (r.name || r.numbers.join(', ')).toLowerCase(),
      render: (r) => (
        <span className="tt-imports__name">
          <Link to={`/threads/${r.threadId}`} title="Open the thread">{r.name || r.numbers.join(', ') || `Thread ${r.threadId}`}</Link>
          {r.name && r.numbers.length > 0 && <span className="fx-muted">{r.numbers.join(', ')}</span>}
        </span>
      ),
    },
    { id: 'sms', label: 'SMS', width: W.count, align: 'end', sortable: true, sortValue: (r) => r.sms, render: (r) => num(r.sms) },
    { id: 'mms', label: 'MMS/RCS', width: W.count, align: 'end', sortable: true, sortValue: (r) => r.mms, render: (r) => num(r.mms) },
    { id: 'attachments', label: 'Attachments', width: W.wide, align: 'end', sortable: true, sortValue: (r) => r.attachments, render: (r) => num(r.attachments) },
    { id: 'newMessages', label: 'New', width: W.count, align: 'end', sortable: true, sortValue: (r) => r.newMessages, render: (r) => num(r.newMessages) },
  ], [phone]);

  const toolbar = (
    <div className="fx-row fx-row--tight" role="toolbar" aria-label="Import report">
      <Button size="sm" icon="chevron-left" onClick={() => navigate('/imports')}>All imports</Button>
      <Button size="sm" icon="refresh" onClick={reload}>Refresh</Button>
    </div>
  );

  if (!report) {
    return (
      <Container title="Import report" icon="download" className="tt-imports" actions={toolbar}>
        {loading
          ? <div className="fx-empty" role="status" aria-live="polite">Loading the report…</div>
          : <Note tone="danger">{error === 'no such import' ? 'There is no import at this address.' : `The report could not be loaded: ${error}`}</Note>}
      </Container>
    );
  }

  const { totals } = report;
  const took = formatDuration(report.createdAt, report.finishedAt);
  return (
    <div className="fx-stack tt-imports">
      <Container title={report.filename || `Import ${report.id}`} icon="download" actions={toolbar}>
        <div className="fx-stack">
          {error && <Note tone="danger">The report could not be refreshed: {error}</Note>}
          <Verdict report={report} />
          <p className="fx-row fx-row--wrap tt-imports__facts">
            <Chip tone={statusTone(report.status)}>{statusLabel(report.status)}</Chip>
            <span>{formatBytes(report.sizeBytes)}</span>
            <span className="fx-muted">Uploaded {formatEastern(report.createdAt)}</span>
            {report.finishedAt && <span className="fx-muted">Finished {formatEastern(report.finishedAt)}{took ? ` (${took})` : ''}</span>}
          </p>
          <dl className="tt-imports__totals" aria-label="Totals">
            <Total label="SMS" value={totals.sms} />
            <Total label="MMS/RCS" value={totals.mms} />
            <Total label="Messages read" value={totals.messages} />
            <Total label="Backup file claims" value={totals.claimed} />
            <Total label="Missing" value={totals.missing === null ? null : Math.max(totals.missing, 0)} />
            <Total label="Attachments" value={totals.attachments} />
            <Total label="New messages" value={totals.newMessages} />
            <Total label="Threads" value={totals.threads} />
          </dl>
          {report.status === 'done' && totals.newMessages === 0 && totals.messages > 0 && (
            <p className="fx-muted tt-imports__facts">Nothing new: every message in this backup was already here from an earlier import.</p>
          )}
        </div>
      </Container>
      <Container title="Per thread" icon="list">
        <div className="tt-imports__scroll">
          <DataGrid<ImportThreadRow>
            id="text-threads-import-threads" label="Threads in this import" groups={groups} columns={columns}
            rowId={(r) => String(r.threadId)} rowLabel={(r) => `${r.name} ${r.numbers.join(' ')}`}
            hidden={[]}
            sort={sort} onSort={(c) => setSort((s) => nextSort(s, c))}
            onRowClick={(r, e) => { if (!(e.target as HTMLElement).closest('a, button, input')) navigate(`/threads/${r.threadId}`); }}
            empty={isRunning(report.status) ? 'Threads appear here as the import reads them.' : 'This import did not bring in any thread.'}
          />
        </div>
      </Container>
    </div>
  );
}
