/**
 * The Archive tab: the archive table (build_studio_archive), its own grid. Search, filter by source set and kind, open
 * a row read-only with all its text and steps; Unarchive (back to Plans as planned), Send to pending, queued or the Tester lane (an
 * emergency send too) and Delete forever (asks first). Every move is one transaction on the server.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, IconButton, Note, PageToolbar, SelectField } from '@console/axf/react';
import { DataGrid, type GridColumn } from '@console/axf/libs/datagrid';
import { SOURCE_SETS, archiveDelete, archiveSend, copyText, openArchiveRow, planText, reloadArchive, unarchive, useStudio, type ArchiveFull, type ArchiveRow } from './api';
import { GRIDS, openMenuFor } from './ctxmenu';
import { Cell, DateCell, W, sortBy, stamp, ts, useGridPrefs } from './parts';

export const ARCHIVE_GRID = 'build-studio.archive';
const KIND_LABEL: Record<string, string> = { plan: 'Plan', step: 'Step', 'build-record': 'Build record' };
const setLabel = (id: string) => SOURCE_SETS.find((s) => s.id === id)?.label ?? id;

export function ArchiveTab() {
  const s = useStudio();
  const prefs = useGridPrefs('archive', { hidden: ['source'] });
  const [q, setQ] = useState(s.query.q);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => { if (!s.archive) void reloadArchive(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const page = s.archive;
  const rows = page?.rows ?? [];
  const cols = useMemo<GridColumn<ArchiveRow>[]>(() => [
    { id: 'title', label: 'Archived item', width: W(80, 62), fixed: true, sortable: true, sortValue: (r) => r.title.toLowerCase(),
      render: (r) => <Cell head={r.title} a={`${KIND_LABEL[r.kind] ?? r.kind}${r.plan ? ` of ${r.plan.title}` : ''} · ${setLabel(r.sourceSet)}`} b={r.reason || ' '} /> },
    { id: 'status', label: 'Was', width: W(22), sortable: true, sortValue: (r) => r.status, render: (r) => <Cell head={r.status || '—'} a="status when archived" /> },
    { id: 'archived', label: 'Archived', width: W(30), sortable: true, sortValue: (r) => ts(r.archivedAt), render: (r) => <DateCell iso={r.archivedAt} extra={`by ${r.archivedBy}`} /> },
    { id: 'source', label: 'Source id', width: W(36), sortable: true, sortValue: (r) => r.sourceId ?? '', render: (r) => <Cell head={r.sourceId || '—'} a={r.id} mono /> },
  ], []);
  GRIDS.set(ARCHIVE_GRID, { label: 'Archive', columns: cols, hidden: prefs.hidden, sort: prefs.sort });
  const sorted = useMemo(() => sortBy(rows, prefs.sort, cols.find((c) => c.id === prefs.sort?.col)?.sortValue), [rows, prefs.sort, cols]);
  const counts = page?.counts ?? { sourceSet: {}, kind: {} };
  const total = Object.values(counts.kind).reduce((a, b) => a + b, 0);
  const search = (v: string) => { setQ(v); clearTimeout(timer.current); timer.current = setTimeout(() => void reloadArchive({ q: v }), 300); };

  return (
    <div className={`axp-bs-split ${s.openRow ? 'has-side' : ''}`}>
      <section className="axp-bs-main" data-bs-ctx="bg|archive" aria-label="Archive">
        <PageToolbar view="build-studio" slot="archive" label="Archive actions" className="axp-bs-toolbar">
          <input className="fx-input axp-bs-search" type="search" value={q} placeholder="Search the archive" aria-label="Search the archive" onChange={(e) => search(e.target.value)} />
          <SelectField label="Source set" value={s.query.source} empty="Every set" options={Object.entries(counts.sourceSet).map(([id, n]) => ({ value: id, label: `${setLabel(id)} (${n})` }))} onChange={(v) => void reloadArchive({ source: v })} />
          <SelectField label="Kind" value={s.query.kind} empty="Every kind" options={Object.entries(counts.kind).map(([id, n]) => ({ value: id, label: `${KIND_LABEL[id] ?? id} (${n})` }))} onChange={(v) => void reloadArchive({ kind: v })} />
        </PageToolbar>
        {s.archiveError && <Note tone="danger">{s.archiveError}</Note>}
        <div className="axp-bs-gridwrap">
          <DataGrid<ArchiveRow> id={ARCHIVE_GRID} label="Archive" columns={cols} rowId={(r) => r.id} rowLabel={(r) => r.title}
            groups={[{ id: 'archive', title: page ? `${page.total} of ${total} archived${page.total > rows.length ? ` · showing the first ${rows.length}` : ''}` : 'Loading…', rows: sorted, groups: [], fixed: true }]}
            hidden={prefs.hidden} onToggleColumn={prefs.toggle} onShowAll={prefs.showAll} sort={prefs.sort} onSort={prefs.cycle}
            rowTone={(r) => (r.kind === 'build-record' ? 'info' : r.kind === 'step' ? 'warning' : 'muted')} selected={s.openRow?.id ?? null}
            rowCtx={(r) => ({ target: 'bs-archive', payload: `${r.id}|${r.kind}` })} onRowClick={(r) => void openArchiveRow(s.openRow?.id === r.id ? null : r.id)}
            empty={<div className="fx-empty">{s.query.q || s.query.source || s.query.kind ? 'Nothing in the archive matches.' : 'The archive is empty.'}</div>} />
        </div>
        {page && page.total > rows.length && <Button icon="chevron-down" onClick={() => void reloadArchive({ limit: Math.min(500, s.query.limit + 100) })}>Show more ({page.total - rows.length} more)</Button>}
      </section>
      {s.openRow && <aside className="axp-bs-side" aria-label="Archived item"><ArchiveView row={s.openRow} /></aside>}
    </div>
  );
}

/** One archive row, read-only: everything it holds, and the four things that can be done to it. */
export function ArchiveView({ row }: { row: ArchiveFull }) {
  const it = row.item ?? {};
  const steps = row.kind === 'step' ? [it as unknown as { id: string; title: string; text: string; done: boolean }] : (it.steps ?? []);
  const original = (it.source as Record<string, unknown> | undefined) ?? null;
  return (
    <div className="axp-bs-editor fx-stack" data-bs-ctx={`archive|${row.id}|${row.kind}`}>
      <header className="axp-bs-editor__head">
        <span className="axp-bs-badge" data-tone="muted">{KIND_LABEL[row.kind] ?? row.kind}</span>
        <span className="axp-bs-muted">{setLabel(row.sourceSet)}</span>
        <IconButton icon="more" label="Everything you can do to this" onClick={(e) => openMenuFor(e.currentTarget)} />
        <IconButton icon="x" label="Close" onClick={() => void openArchiveRow(null)} />
      </header>
      <h2 className="axp-bs-title-ro">{row.title}</h2>
      <div className="axp-bs-actions">
        <Button icon="undo" tone="primary" onClick={() => void unarchive(row.id)}>Unarchive</Button>
        <Button icon="clock" onClick={() => void archiveSend(row.id, 'pending')}>Send to pending</Button>
        <Button icon="list" disabled={!steps.length} onClick={() => void archiveSend(row.id, 'queued')}>Send to queued</Button>
        <Button icon="zap" disabled={!steps.length} onClick={() => void archiveSend(row.id, 'queued', true)}>Queue as emergency</Button>
        <Button icon="eye" disabled={!steps.length} onClick={() => void archiveSend(row.id, 'tester')}>Send to Tester</Button>
        <Button icon="copy" onClick={() => void copyText(planText({ title: row.title, notes: (it.notes as string) ?? '', steps: steps as never, status: row.status }))}>Copy text</Button>
        <Button icon="trash" tone="danger" confirm={`Delete “${row.title}” from the archive forever? This can't be undone.`} onClick={() => void archiveDelete(row.id)}>Delete forever</Button>
      </div>
      <dl className="axp-bs-meta">
        <dt>Archived</dt><dd>{stamp(row.archivedAt)} by {row.archivedBy}</dd>
        {row.reason && <><dt>Why</dt><dd className="axp-bs-prose">{row.reason}</dd></>}
        <dt>Status then</dt><dd>{row.status || '—'}</dd>
        {row.plan && <><dt>From the plan</dt><dd>{row.plan.title}</dd></>}
        {row.sourceId && <><dt>Original id</dt><dd className="axp-bs-mono">{row.sourceId}</dd></>}
        {it.createdAt && <><dt>Created</dt><dd>{stamp(it.createdAt)}</dd></>}
      </dl>
      {it.notes && <><h3 className="axp-bs-h3">Notes</h3><div className="axp-bs-prose">{it.notes}</div></>}
      <h3 className="axp-bs-h3">Steps <span className="axp-bs-muted">{steps.length}</span></h3>
      {steps.length ? (
        <ol className="axp-bs-buildsteps">
          {steps.map((st, i) => (
            <li key={st.id || i} className={`axp-bs-buildstep ${st.done ? 'is-done' : ''}`}>
              <span className="axp-bs-step__n">{i + 1}</span>
              <div className="axp-bs-step__body"><div className="axp-bs-step__title-ro">{st.title}</div>{st.text && <div className="axp-bs-prose axp-bs-muted">{st.text}</div>}</div>
              {st.done && <span className="axp-bs-badge" data-tone="success">done</span>}
            </li>
          ))}
        </ol>
      ) : <p className="axp-bs-muted">No steps.</p>}
      {original && (
        <details className="axp-bs-history">
          <summary>The original record</summary>
          <pre className="axp-bs-pre">{JSON.stringify(original, null, 1)}</pre>
        </details>
      )}
    </div>
  );
}
