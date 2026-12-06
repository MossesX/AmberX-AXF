/**
 * Threads — every conversation the imports have made, in the shared grid: name, numbers, message count, first and last
 * message (Eastern), media size and the share link's state. Sort by a column head, filter with the box and the chips.
 * A row opens in place with the full facts and its actions: Open, Rename, Share (when the share dialog is part of the
 * build) and Delete, which asks first. On a phone the grid keeps to name, messages, last date and share state; the
 * rest is in the opened row.
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Button, Chip, IconButton, Note, TextField, useIsPhone, useRuntime } from '../axf/react';
import { DataGrid, type GridColumn, type GridGroup } from '../axf/libs/datagrid';
import { deleteThread, listThreads, renameThread } from '../threads/api';
import { count } from '../threads/format';
import { filterRows, newestFirst, nextSort, openThread, showCount, SHOW_FILTERS, sortKeys, threadPath, toRows, type GridSort, type ShowFilter, type Thread, type ThreadRow } from '../threads/model';
import { hasShareDialog, loadShareDialog, type ShareDialogComponent } from '../threads/shareDialog';
import '../threads/threads.css';

export const route = { path: '/threads', title: 'Threads', nav: true };

const GRID = 'text-threads';
/** Columns a phone starts without, so the grid fits its width: they are in the opened row, and the row's edge shows the share state. */
const PHONE_HIDDEN = ['numbers', 'first', 'size', 'share'];
const sp = (n: number) => `calc(var(--fx-space) * ${n})`;
/** A short-value column: one width for every row, growing only when a dense skin makes that too tight for the value. */
const fit = (n: number) => `minmax(${sp(n)}, max-content)`;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

type RowMode = 'rename' | 'delete';

export default function Threads() {
  const rt = useRuntime();
  const phone = useIsPhone();
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [readAt, setReadAt] = useState(() => Date.now());
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [text, setText] = useState('');
  const [show, setShow] = useState<ShowFilter>('all');
  const [sort, setSort] = useState<GridSort>(null);
  /** null = the default for this screen size, until a column is shown or hidden by hand */
  const [hiddenPick, setHiddenPick] = useState<string[] | null>(null);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [modes, setModes] = useState<Record<string, RowMode | undefined>>({});
  const [shareFor, setShareFor] = useState<string | null>(null);
  const [ShareDialog, setShareDialog] = useState<ShareDialogComponent | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const list = await listThreads();
      setThreads(list);
      setReadAt(Date.now());
      setError('');
    } catch (e) {
      setError(message(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  const rows = useMemo(() => newestFirst(toRows(threads ?? [], readAt)), [threads, readAt]);
  const shown = useMemo(() => filterRows(rows, text, show), [rows, text, show]);
  const groups = useMemo<GridGroup<ThreadRow>[]>(() => [{ id: 'threads', title: 'Threads', rows: shown, groups: [], fixed: true }], [shown]);
  const hidden = hiddenPick ?? (phone ? PHONE_HIDDEN : []);
  const sharing = shareFor ? rows.find((r) => r.id === shareFor) ?? null : null;

  const setMode = useCallback((id: string, mode: RowMode | undefined) => {
    setModes((m) => ({ ...m, [id]: mode }));
    if (mode) setExpanded((x) => (x.includes(id) ? x : [...x, id]));
  }, []);
  const toggleRow = useCallback((id: string) => setExpanded((x) => (x.includes(id) ? x.filter((i) => i !== id) : [...x, id])), []);

  const openShare = useCallback((id: string) => {
    setShareFor(id);
    loadShareDialog().then((C) => setShareDialog(() => C)).catch((e) => { setShareFor(null); rt.toast(message(e), 'danger', 'Share'); });
  }, [rt]);

  const onRenamed = useCallback((id: string, t: Thread) => {
    setThreads((list) => (list ?? []).map((x) => (String(x.id) === id ? t : x)));
    setMode(id, undefined);
    rt.toast('Renamed.', 'success', 'Threads');
  }, [rt, setMode]);
  const onDeleted = useCallback((id: string, title: string) => {
    setThreads((list) => (list ?? []).filter((x) => String(x.id) !== id));
    setExpanded((x) => x.filter((i) => i !== id));
    setMode(id, undefined);
    setShareFor((s) => (s === id ? null : s));
    rt.toast(`Deleted ${title}.`, 'success', 'Threads');
  }, [rt, setMode]);

  const columns = useMemo<GridColumn<ThreadRow>[]>(() => [
    { id: 'name', label: 'Name', width: `minmax(${sp(phone ? 30 : 50)}, 3fr)`, fixed: true, sortable: true, sortValue: sortKeys.name,
      render: (r) => <span className="tt-clip"><a className="fx-link" href={threadPath(r.id)} title={`Open ${r.title}`}>{r.title}</a></span> },
    { id: 'numbers', label: 'Numbers', width: `minmax(${sp(40)}, 2fr)`, sortable: true, sortValue: sortKeys.numbers,
      render: (r) => <span className="fx-muted tt-clip" title={r.numbers || undefined}>{r.numbers || '—'}</span> },
    { id: 'messages', label: 'Messages', width: fit(20), align: 'end', sortable: true, sortValue: sortKeys.messages, render: (r) => <span className="tt-value">{r.messages}</span> },
    { id: 'first', label: 'First', width: fit(28), sortable: true, sortValue: sortKeys.first, render: (r) => <span className="tt-value" title={r.firstFull}>{r.first}</span> },
    { id: 'last', label: 'Last', width: fit(28), sortable: true, sortValue: sortKeys.last, render: (r) => <span className="tt-value" title={r.lastFull}>{r.last}</span> },
    { id: 'size', label: 'Size', width: fit(20), align: 'end', sortable: true, sortValue: sortKeys.size, render: (r) => <span className="tt-value">{r.size}</span> },
    { id: 'share', label: 'Share link', width: fit(28), sortable: true, sortValue: sortKeys.share,
      render: (r) => <span className="tt-value" title={r.shareDetail}><Chip tone={r.shareTone}>{r.shareLabel}</Chip></span> },
    ...(phone ? [] : [{
      id: 'actions', label: 'Actions', width: fit(hasShareDialog ? 26 : 18),
      render: (r: ThreadRow) => (
        <span className="fx-row" role="toolbar" aria-label={`Actions for ${r.title}`}>
          <IconButton icon="edit" label="Rename" title={`Rename ${r.title}`} onClick={() => setMode(r.id, 'rename')} />
          {hasShareDialog && <IconButton icon="upload" label="Share" title={`Share ${r.title}`} onClick={() => openShare(r.id)} />}
          <IconButton icon="trash" label="Delete" title={`Delete ${r.title}`} onClick={() => setMode(r.id, 'delete')} />
        </span>
      ),
    } satisfies GridColumn<ThreadRow>]),
  ], [phone, setMode, openShare]);

  const total = rows.length;
  return (
    <div className="fx-stack fx-stack--lg">
      <header className="fx-pagehead">
        <div>
          <h1>Threads</h1>
          <p className="fx-muted">
            {threads === null ? 'Every conversation from your backups.' : total === 0 ? 'No threads yet.'
              : shown.length === total ? `${count(total)} ${total === 1 ? 'thread' : 'threads'}. Dates are Eastern time.`
              : `${count(shown.length)} of ${count(total)} threads. Dates are Eastern time.`}
          </p>
        </div>
        <div className="fx-row fx-row--wrap" role="toolbar" aria-label="Threads">
          <Button icon="refresh" busy={loading} onClick={() => void reload()}>Refresh</Button>
        </div>
      </header>

      {error && <Note tone="danger">{threads === null ? `The threads could not be read. ${error}` : `The list could not be refreshed. ${error}`}</Note>}
      {threads === null && !error && <p className="fx-muted">Reading the threads…</p>}
      {threads !== null && total === 0 && <Note tone="info">No threads yet. Upload a backup and its conversations show up here.</Note>}

      {total > 0 && (
        <>
          <div className="fx-stack fx-stack--sm">
            <TextField type="search" label="Filter" placeholder="Name or number" value={text} onChange={setText} />
            <div className="fx-row fx-row--wrap" role="group" aria-label="Show">
              {SHOW_FILTERS.map((f) => (
                <button key={f.id} type="button" className={`fx-chip${show === f.id ? ' is-on' : ''}`} aria-pressed={show === f.id} onClick={() => setShow(f.id)}>
                  {f.label} · {count(showCount(rows, f.id))}
                </button>
              ))}
            </div>
          </div>
          <div className="fx-tablewrap">
            <DataGrid<ThreadRow>
              id={GRID}
              label="Threads"
              groups={groups}
              columns={columns}
              rowId={(r) => r.id}
              rowLabel={(r) => r.title}
              hidden={hidden}
              onToggleColumn={(c, on) => setHiddenPick((h0) => { const h = h0 ?? hidden; return on ?? h.includes(c) ? h.filter((x) => x !== c) : [...h, c]; })}
              onShowAll={() => setHiddenPick([])}
              sort={sort}
              onSort={(c) => setSort((s) => nextSort(s, c))}
              expanded={expanded}
              onToggleExpand={toggleRow}
              // A tap on the row opens it in place; taps on its link and buttons do their own thing.
              onRowClick={(r, e) => { if (!(e.target as Element).closest?.('button, a, input, select, textarea')) toggleRow(r.id); }}
              renderDetail={(r) => (
                <RowDetail row={r} mode={modes[r.id]} setMode={(m) => setMode(r.id, m)} onShare={hasShareDialog ? () => openShare(r.id) : undefined}
                  onRenamed={(t) => onRenamed(r.id, t)} onDeleted={() => onDeleted(r.id, r.title)} />
              )}
              rowTone={(r) => r.shareTone ?? 'muted'}
              empty="No threads match the filter."
            />
          </div>
        </>
      )}

      {sharing && ShareDialog && (
        <ShareDialog threadId={sharing.thread.id} threadName={sharing.title} share={sharing.thread.share}
          onClose={() => setShareFor(null)} onChanged={() => void reload()} />
      )}
    </div>
  );
}

/** The opened row: every fact of the thread (the ones a phone's grid leaves out too) and its actions. */
function RowDetail({ row, mode, setMode, onShare, onRenamed, onDeleted }: {
  row: ThreadRow; mode: RowMode | undefined; setMode: (m: RowMode | undefined) => void; onShare?: () => void;
  onRenamed: (t: Thread) => void; onDeleted: () => void;
}) {
  const t = row.thread;
  const facts: [string, string][] = [
    [t.isGroup ? 'Group' : 'Number', row.numbers || '—'],
    ['Messages', row.messages],
    ['First message', row.firstFull],
    ['Last message', row.lastFull],
    ['Photos, videos and files', row.size],
    ['Share link', row.shareState === 'none' ? row.shareDetail : `${row.shareLabel} · ${row.shareDetail}`],
  ];
  return (
    <div className="fx-stack">
      <div className="fx-stack fx-stack--xs">
        {facts.map(([k, v]) => <div key={k}><span className="fx-muted">{k}: </span>{v}</div>)}
      </div>
      {mode === 'rename' && <RenameForm row={row} onCancel={() => setMode(undefined)} onRenamed={onRenamed} />}
      {mode === 'delete' && <DeleteConfirm row={row} onCancel={() => setMode(undefined)} onDeleted={onDeleted} />}
      {!mode && (
        <div className="fx-row fx-row--wrap" role="toolbar" aria-label={`Actions for ${row.title}`}>
          <Button tone="primary" icon="external" onClick={() => openThread(row.id)}>Open</Button>
          <Button icon="edit" onClick={() => setMode('rename')}>Rename</Button>
          {onShare && <Button icon="upload" onClick={onShare}>Share</Button>}
          <Button icon="trash" tone="danger" onClick={() => setMode('delete')}>Delete</Button>
        </div>
      )}
    </div>
  );
}

function RenameForm({ row, onCancel, onRenamed }: { row: ThreadRow; onCancel: () => void; onRenamed: (t: Thread) => void }) {
  const [name, setName] = useState(row.thread.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try { onRenamed(await renameThread(row.thread.id, name.trim())); }
    catch (err) { setError(message(err)); setBusy(false); }
  };
  return (
    <form className="fx-stack" onSubmit={(e) => void save(e)}>
      <TextField label="Name" value={name} onChange={setName} autoFocus disabled={busy} error={error || undefined}
        hint="Leave it empty to go back to the contact names or numbers." />
      <div className="fx-row fx-row--wrap" role="toolbar" aria-label={`Rename ${row.title}`}>
        <Button tone="primary" icon="check" busy={busy} type="submit">Save name</Button>
        <Button icon="x" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function DeleteConfirm({ row, onCancel, onDeleted }: { row: ThreadRow; onCancel: () => void; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true); setError('');
    try { await deleteThread(row.thread.id); onDeleted(); }
    catch (err) { setError(message(err)); setBusy(false); }
  };
  const n = row.thread.messageCount;
  return (
    <div className="fx-stack">
      <Note tone="danger">
        Delete {row.title}? Its {row.messages} {n === 1 ? 'message' : 'messages'}, its photos, videos and files{row.shareState === 'none' ? '' : ' and its share link'} go
        with it. This cannot be undone.
      </Note>
      {error && <Note tone="danger">{error}</Note>}
      <div className="fx-row fx-row--wrap" role="toolbar" aria-label={`Delete ${row.title}`}>
        <Button tone="danger" icon="trash" busy={busy} onClick={() => void go()}>Delete thread</Button>
        <Button icon="x" disabled={busy} onClick={onCancel}>Keep it</Button>
      </div>
    </div>
  );
}
