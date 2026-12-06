/**
 * Text Threads console screen: the threads made from Brett's SMS Backup & Restore uploads, their share links and the
 * imports that made them. Three framework tabs (Threads, Share links, Imports), each a framework DataGrid with fixed
 * cell widths; every row and button is a console-control target (grid rows by the DataGrid, buttons by the framework
 * Button), so voice and Ctrl+K reach every action.
 *
 * Threads row actions: Open (the thread page on johnny.amberxai.com, new tab), Rename, Delete (asks first), Share
 * (optional expiry date and passcode; the new link is shown once, with Copy) and Revoke (the live link).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Chip, Container, Note, PageToolbar, TabGroup, TextField, usePublishPageState, useRuntime, useToolbarHandlers } from '@console/axf/react';
import { DataGrid, type GridColumn, type GridSort } from '@console/axf/libs/datagrid';
import {
  api, bytes, count, day, dayTime, expiryIso, importTotals, SITE, sortTime, threadShareState, threadTitle, threadUrl,
  type CreatedShare, type ImportRow, type Share, type Thread,
} from './api';

export const VIEW = 'text-threads';
type Tab = 'threads' | 'shares' | 'imports';
const TABS: { value: Tab; label: string; icon: string }[] = [
  { value: 'threads', label: 'Threads', icon: 'list' },
  { value: 'shares', label: 'Share links', icon: 'external' },
  { value: 'imports', label: 'Imports', icon: 'upload' },
];

/** One list from the server: data, error, loading and reload. */
function useList<T>(load: () => Promise<T[]>) {
  const [rows, setRows] = useState<T[] | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    try { setRows(await load()); setError(''); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [load]);
  useEffect(() => { void reload(); }, [reload]);
  return { rows, error, reload };
}

function nextSort(s: GridSort, col: string | null): GridSort {
  if (!col) return null;
  if (!s || s.col !== col) return { col, dir: 1 };
  return s.dir === 1 ? { col, dir: -1 } : null;
}
function sorted<R>(rows: R[], cols: GridColumn<R>[], s: GridSort): R[] {
  const c = s && cols.find((x) => x.id === s.col);
  if (!s || !c?.sortValue) return rows;
  const v = c.sortValue;
  return [...rows].sort((a, b) => { const x = v(a), y = v(b); return (x < y ? -1 : x > y ? 1 : 0) * s.dir; });
}
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function TextThreadsView() {
  const rt = useRuntime();
  const [tab, setTab] = useState<Tab>('threads');
  const threads = useList(api.threads);
  const shares = useList(api.shares);
  const imports = useList(api.imports);
  const reloadAll = useCallback(async () => { await Promise.all([threads.reload(), shares.reload(), imports.reload()]); }, [threads.reload, shares.reload, imports.reload]);
  const live = (shares.rows ?? []).filter((s) => s.state === 'live').length;
  // the site the Open button goes to: the service URL from Settings → Plugins → Text Threads, else johnny.amberxai.com
  const [site, setSite] = useState(SITE);
  useEffect(() => { api.settings().then((s) => { if (s?.serviceUrl) setSite(s.serviceUrl.replace(/\/+$/, '')); }, () => { /* default site */ }); }, []);

  usePublishPageState(VIEW, { tab, threads: threads.rows?.length ?? 0, liveShares: live, imports: imports.rows?.length ?? 0 });
  useToolbarHandlers(VIEW, {
    'text-threads.refresh': async () => { await reloadAll(); return { threads: threads.rows?.length ?? 0 }; },
    'text-threads.open-site': () => { window.open(`${site}/`, '_blank', 'noopener'); return { url: site }; },
    'text-threads.threads': () => { setTab('threads'); return { tab: 'threads' }; },
    'text-threads.shares': () => { setTab('shares'); return { tab: 'shares' }; },
    'text-threads.imports': () => { setTab('imports'); return { tab: 'imports' }; },
  });

  return (
    <div className="fx-stack fx-stack--lg axp-text-threads">
      <header className="fx-pagehead">
        <div>
          <p className="fx-eyebrow">Plugin · {site.replace(/^https:\/\//, '')}</p>
          <h1>Text Threads</h1>
          <p className="fx-muted">Conversations from your text-message backups. Open one, rename it, or share just that one with a link.</p>
        </div>
      </header>
      <PageToolbar view={VIEW} label="Text Threads" />
      <TabGroup<Tab> id="text-threads.tabs" label="Text Threads sections" value={tab} onChange={setTab}
        tabs={TABS.map((t) => ({ ...t, badge: t.value === 'threads' ? threads.rows?.length : t.value === 'shares' ? live : imports.rows?.length }))} />
      {tab === 'threads' && <ThreadsTab site={site} list={threads} onChanged={() => void reloadAll()} toast={rt.toast.bind(rt)} />}
      {tab === 'shares' && <SharesTab list={shares} onChanged={() => void reloadAll()} toast={rt.toast.bind(rt)} />}
      {tab === 'imports' && <ImportsTab list={imports} />}
    </div>
  );
}

type Toast = (msg: string, tone?: 'success' | 'danger' | 'info' | 'warning') => void;
interface ListState<T> { rows: T[] | null; error: string; reload: () => Promise<void> }

/* ---------------- Threads ---------------- */

type Panel = { id: string; mode: 'rename' | 'share' };

function ThreadsTab({ site, list, onChanged, toast }: { site: string; list: ListState<Thread>; onChanged: () => void; toast: Toast }) {
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<GridSort>({ col: 'last', dir: -1 });
  const [hidden, setHidden] = useState<string[]>([]);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [busy, setBusy] = useState('');
  const open = (id: string, mode: Panel['mode']) => setPanel((p) => (p && p.id === id && p.mode === mode ? null : { id, mode }));

  const run = async (key: string, what: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try { await what(); toast(done, 'success'); onChanged(); }
    catch (e) { toast(errText(e), 'danger'); }
    finally { setBusy(''); }
  };

  // Fixed tracks in text sizes (every row is its own CSS grid on one template); the row actions sit next to the name as
  // icon buttons with plain-word labels, so they stay on screen on a phone and voice says "open", "share", "delete".
  const columns: GridColumn<Thread>[] = [
    { id: 'name', label: 'Thread', width: 'calc(var(--fx-font-size) * 13)', fixed: true, sortable: true, sortValue: (t) => threadTitle(t).toLowerCase(),
      render: (t) => <span className="axp-text-threads__cut" title={threadTitle(t)}><strong>{threadTitle(t)}</strong>{t.isGroup && <> <Chip>Group</Chip></>}</span> },
    { id: 'actions', label: 'Actions', width: 'calc(var(--fx-font-size) * 11)', render: (t) => {
      const id = String(t.id);
      const name = threadTitle(t);
      return (
        <div className="axp-text-threads__actions" role="toolbar" aria-label={`Actions for ${name}`}>
          <Button size="sm" tone="quiet" icon="external" aria-label="Open" title={`Open ${name} on the site (new tab)`} onClick={() => window.open(threadUrl(t.id, site), '_blank', 'noopener')} />
          <Button size="sm" tone="quiet" icon="edit" aria-label="Rename" title={`Rename ${name}`} onClick={() => open(id, 'rename')} />
          <Button size="sm" tone="quiet" icon="plus" aria-label="Create share link" title={`Create a share link to ${name}`} onClick={() => open(id, 'share')} />
          <Button size="sm" tone="quiet" icon="x-circle" aria-label="Revoke" title={t.share ? `Revoke the share link to ${name}` : 'No live share link'} disabled={!t.share || busy === `revoke:${id}`} busy={busy === `revoke:${id}`}
            confirm={`Revoke the share link to ${name}? It stops working at once.`}
            onClick={() => { if (t.share) void run(`revoke:${id}`, () => api.revoke(t.share!.id), 'Share link revoked.'); }} />
          <Button size="sm" tone="danger" icon="trash" aria-label="Delete" title={`Delete ${name}`} disabled={busy === `delete:${id}`} busy={busy === `delete:${id}`}
            confirm={`Delete ${name}? Its ${count(t.messageCount)} messages, media and share links are removed for good.`}
            onClick={() => void run(`delete:${id}`, () => api.remove(t.id), 'Thread deleted.')} />
        </div>
      );
    } },
    { id: 'share', label: 'Share link', width: 'calc(var(--fx-font-size) * 6)', sortable: true, sortValue: (t) => threadShareState(t),
      render: (t) => { const s = threadShareState(t); return s === 'none' ? <span className="fx-muted">None</span> : <Chip tone={s === 'live' ? 'success' : 'warning'}>{s === 'live' ? 'Live' : 'Expired'}</Chip>; } },
    { id: 'messages', label: 'Messages', width: 'calc(var(--fx-font-size) * 5.5)', align: 'end', sortable: true, sortValue: (t) => t.messageCount, render: (t) => count(t.messageCount) },
    { id: 'first', label: 'First', width: 'calc(var(--fx-font-size) * 7)', sortable: true, sortValue: (t) => sortTime(t.firstAt), render: (t) => <span title={dayTime(t.firstAt)}>{day(t.firstAt)}</span> },
    { id: 'last', label: 'Last', width: 'calc(var(--fx-font-size) * 7)', sortable: true, sortValue: (t) => sortTime(t.lastAt), render: (t) => <span title={dayTime(t.lastAt)}>{day(t.lastAt)}</span> },
    { id: 'size', label: 'Size', width: 'calc(var(--fx-font-size) * 5)', align: 'end', sortable: true, sortValue: (t) => t.mediaBytes, render: (t) => bytes(t.mediaBytes) },
    { id: 'numbers', label: 'Numbers', width: 'calc(var(--fx-font-size) * 11)', sortable: true, sortValue: (t) => t.numbers.join(','),
      render: (t) => <span className="axp-text-threads__cut fx-mono" title={t.numbers.join(', ')}>{t.numbers.join(', ') || '—'}</span> },
  ];

  const q = filter.trim().toLowerCase();
  const rows = useMemo(() => {
    const all = list.rows ?? [];
    const hit = q ? all.filter((t) => `${threadTitle(t)} ${t.numbers.join(' ')}`.toLowerCase().includes(q)) : all;
    return sorted(hit, columns, sort);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.rows, q, sort]);
  const total = list.rows?.length ?? 0;
  const messages = (list.rows ?? []).reduce((n, t) => n + t.messageCount, 0);

  return (
    <div className="fx-stack">
      <div className="axp-text-threads__bar" role="toolbar" aria-label="Threads">
        <TextField className="axp-text-threads__filter" label="Filter threads" type="search" value={filter} onChange={setFilter} placeholder="Name or number" />
        <span className="fx-muted axp-text-threads__count">{q ? `${rows.length} of ${total}` : `${total} threads`} · {count(messages)} messages</span>
        <Button icon="refresh" onClick={() => void list.reload()}>Refresh threads</Button>
      </div>
      {list.error && <Note tone="danger">{list.error}</Note>}
      {!list.rows && !list.error && <p className="fx-muted">Reading the threads…</p>}
      {list.rows && (
        <div className="axp-text-threads__grid">
          <DataGrid<Thread>
            id="text-threads.threads"
            label="Threads"
            groups={[{ id: 'all', title: 'Threads', rows, groups: [], fixed: true }]}
            columns={columns}
            rowId={(t) => String(t.id)}
            rowLabel={(t) => `${threadTitle(t)} ${t.numbers.join(' ')}`}
            hidden={hidden}
            onToggleColumn={(c, show) => setHidden((h) => ((show ?? h.includes(c)) ? h.filter((x) => x !== c) : [...h, c]))}
            onShowAll={() => setHidden([])}
            sort={sort}
            onSort={(c) => setSort((s) => nextSort(s, c))}
            expanded={panel ? [panel.id] : []}
            onToggleExpand={(id) => setPanel((p) => (p?.id === id ? null : { id, mode: 'rename' }))}
            renderDetail={(t) => (panel && panel.id === String(t.id)
              ? (panel.mode === 'rename'
                ? <RenamePanel thread={t} toast={toast} onDone={() => { setPanel(null); onChanged(); }} />
                : <SharePanel thread={t} toast={toast} onChanged={onChanged} onClose={() => setPanel(null)} />)
              : null)}
            rowTone={(t) => (threadShareState(t) === 'live' ? 'success' : threadShareState(t) === 'expired' ? 'warning' : 'muted')}
            empty={q ? 'No thread matches.' : 'No threads yet: upload a backup on the site first.'}
          />
        </div>
      )}
    </div>
  );
}

function RenamePanel({ thread, toast, onDone }: { thread: Thread; toast: Toast; onDone: () => void }) {
  const [name, setName] = useState(thread.name);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { await api.rename(thread.id, name.trim()); toast(name.trim() ? 'Thread renamed.' : 'Custom name cleared.', 'success'); onDone(); }
    catch (e) { toast(errText(e), 'danger'); }
    finally { setBusy(false); }
  };
  return (
    <div className="axp-text-threads__panel">
      <TextField label="Thread name" value={name} onChange={setName} hint="Empty goes back to the contact names or numbers." autoFocus />
      <div className="axp-text-threads__row">
        <Button tone="primary" icon="check" busy={busy} disabled={busy} onClick={() => void save()}>Save name</Button>
        <Button tone="ghost" onClick={onDone}>Cancel rename</Button>
      </div>
    </div>
  );
}

function SharePanel({ thread, toast, onChanged, onClose }: { thread: Thread; toast: Toast; onChanged: () => void; onClose: () => void }) {
  const [expires, setExpires] = useState('');
  const [passcode, setPasscode] = useState('');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<CreatedShare | null>(null);
  const create = async () => {
    setBusy(true);
    try {
      const body: { expiresAt?: string; passcode?: string } = {};
      const iso = expiryIso(expires);
      if (iso) body.expiresAt = iso;
      if (passcode) body.passcode = passcode;
      setMade(await api.share(thread.id, body));
      setPasscode('');
      onChanged();
    } catch (e) { toast(errText(e), 'danger'); }
    finally { setBusy(false); }
  };
  const copy = async () => {
    if (!made) return;
    try { await navigator.clipboard.writeText(made.url); toast('Link copied.', 'success'); }
    catch { toast('Copy failed: select the link and copy it by hand.', 'warning'); }
  };
  if (made) {
    return (
      <div className="axp-text-threads__panel">
        <Note tone="warning">This link is shown once. Copy it now: the site keeps only a fingerprint of it.</Note>
        <code className="axp-text-threads__url fx-mono">{made.url}</code>
        <p className="fx-muted">{made.expiresAt ? `Works until ${dayTime(made.expiresAt)} Eastern.` : 'No expiry.'} {made.hasPasscode ? 'Asks for the passcode.' : 'No passcode.'}</p>
        <div className="axp-text-threads__row">
          <Button tone="primary" icon="copy" onClick={() => void copy()}>Copy link</Button>
          <Button tone="ghost" onClick={onClose}>Done</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="axp-text-threads__panel">
      {thread.share && <Note tone="info">This thread already has a live link: a new one revokes it.</Note>}
      <div className="axp-text-threads__fields">
        <TextField label="Expires (optional)" type="date" value={expires} onChange={setExpires} hint="The link stops at the end of that day, Eastern." />
        <TextField label="Passcode (optional)" type="password" autoComplete="new-password" value={passcode} onChange={setPasscode} hint="Whoever opens the link must type it." />
      </div>
      <div className="axp-text-threads__row">
        <Button tone="primary" icon="external" busy={busy} disabled={busy} onClick={() => void create()}>Create share link</Button>
        <Button tone="ghost" onClick={onClose}>Cancel share</Button>
      </div>
    </div>
  );
}

/* ---------------- Share links ---------------- */

const STATE_TONE = { live: 'success', expired: 'warning', revoked: undefined } as const;
const STATE_ORDER = { live: 0, expired: 1, revoked: 2 } as const;

function SharesTab({ list, onChanged, toast }: { list: ListState<Share>; onChanged: () => void; toast: Toast }) {
  const [sort, setSort] = useState<GridSort>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const revoke = async (s: Share) => {
    setBusy(String(s.id));
    try { await api.revoke(s.id); toast('Share link revoked.', 'success'); onChanged(); }
    catch (e) { toast(errText(e), 'danger'); }
    finally { setBusy(''); }
  };
  const columns: GridColumn<Share>[] = [
    { id: 'thread', label: 'Thread', width: 'calc(var(--fx-font-size) * 16)', fixed: true, sortable: true, sortValue: (s) => (s.threadName || '').toLowerCase(),
      render: (s) => <span className="axp-text-threads__cut" title={s.threadName}><strong>{s.threadName || `Thread ${s.threadId}`}</strong></span> },
    { id: 'actions', label: 'Actions', width: 'calc(var(--fx-font-size) * 8)', render: (s) => (s.state === 'revoked' ? null : (
      <Button size="sm" icon="x-circle" aria-label="Revoke" title={`Revoke this link to ${s.threadName || `thread ${s.threadId}`}`} busy={busy === String(s.id)} disabled={busy === String(s.id)}
        confirm={`Revoke this link to ${s.threadName || `thread ${s.threadId}`}? It stops working at once.`} onClick={() => void revoke(s)}>Revoke</Button>
    )) },
    { id: 'state', label: 'State', width: 'calc(var(--fx-font-size) * 6)', sortable: true, sortValue: (s) => STATE_ORDER[s.state] ?? 3,
      render: (s) => <Chip tone={STATE_TONE[s.state]}>{s.state === 'live' ? 'Live' : s.state === 'expired' ? 'Expired' : 'Revoked'}</Chip> },
    { id: 'created', label: 'Created', width: 'calc(var(--fx-font-size) * 7)', sortable: true, sortValue: (s) => sortTime(s.createdAt), render: (s) => <span title={dayTime(s.createdAt)}>{day(s.createdAt)}</span> },
    { id: 'expires', label: 'Expires', width: 'calc(var(--fx-font-size) * 7)', sortable: true, sortValue: (s) => sortTime(s.expiresAt), render: (s) => (s.expiresAt ? <span title={dayTime(s.expiresAt)}>{day(s.expiresAt)}</span> : <span className="fx-muted">Never</span>) },
    { id: 'revoked', label: 'Revoked', width: 'calc(var(--fx-font-size) * 7)', sortable: true, sortValue: (s) => sortTime(s.revokedAt), render: (s) => (s.revokedAt ? <span title={dayTime(s.revokedAt)}>{day(s.revokedAt)}</span> : '—') },
    { id: 'passcode', label: 'Passcode', width: 'calc(var(--fx-font-size) * 6)', render: (s) => (s.hasPasscode ? 'Yes' : 'No') },
  ];
  const rows = useMemo(() => {
    const all = list.rows ?? [];
    return sort ? sorted(all, columns, sort) : [...all].sort((a, b) => (STATE_ORDER[a.state] - STATE_ORDER[b.state]) || sortTime(b.createdAt) - sortTime(a.createdAt));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.rows, sort]);
  return (
    <div className="fx-stack">
      <div className="axp-text-threads__bar" role="toolbar" aria-label="Share links">
        <span className="fx-muted axp-text-threads__count">{(list.rows ?? []).filter((s) => s.state === 'live').length} live · {list.rows?.length ?? 0} in all</span>
        <Button icon="refresh" onClick={() => void list.reload()}>Refresh share links</Button>
      </div>
      {list.error && <Note tone="danger">{list.error}</Note>}
      {!list.rows && !list.error && <p className="fx-muted">Reading the share links…</p>}
      {list.rows && (
        <div className="axp-text-threads__grid">
          <DataGrid<Share>
            id="text-threads.shares"
            label="Share links"
            groups={[{ id: 'all', title: 'Share links', rows, groups: [], fixed: true }]}
            columns={columns}
            rowId={(s) => String(s.id)}
            rowLabel={(s) => `${s.threadName} ${s.state}`}
            hidden={hidden}
            onToggleColumn={(c, show) => setHidden((h) => ((show ?? h.includes(c)) ? h.filter((x) => x !== c) : [...h, c]))}
            onShowAll={() => setHidden([])}
            sort={sort}
            onSort={(c) => setSort((s) => nextSort(s, c))}
            rowTone={(s) => (s.state === 'live' ? 'success' : s.state === 'expired' ? 'warning' : 'muted')}
            empty="No share links yet: make one from a thread's Share button."
          />
        </div>
      )}
    </div>
  );
}

/* ---------------- Imports ---------------- */

function ImportsTab({ list }: { list: ListState<ImportRow> }) {
  const [sort, setSort] = useState<GridSort>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const columns: GridColumn<ImportRow>[] = [
    { id: 'file', label: 'Backup file', width: 'calc(var(--fx-font-size) * 16)', fixed: true, sortable: true, sortValue: (r) => r.filename.toLowerCase(),
      render: (r) => <span className="axp-text-threads__cut fx-mono" title={r.filename}>{r.filename}</span> },
    { id: 'check', label: 'Check', width: 'calc(var(--fx-font-size) * 8)', sortable: true, sortValue: (r) => importTotals(r).missing ?? -1, render: (r) => {
      const { missing } = importTotals(r);
      if (missing === null) return <span className="fx-muted">—</span>;
      return missing === 0 ? <Chip tone="success">All counted</Chip> : missing > 0 ? <Chip tone="danger">{count(missing)} missing</Chip> : <Chip tone="warning">{count(-missing)} extra</Chip>;
    } },
    { id: 'counted', label: 'Counted', width: 'calc(var(--fx-font-size) * 6)', align: 'end', sortable: true, sortValue: (r) => importTotals(r).counted ?? -1, render: (r) => count(importTotals(r).counted) },
    { id: 'claimed', label: 'File claims', width: 'calc(var(--fx-font-size) * 6)', align: 'end', sortable: true, sortValue: (r) => r.claimedCount ?? -1, render: (r) => count(r.claimedCount) },
    { id: 'sms', label: 'SMS', width: 'calc(var(--fx-font-size) * 6)', align: 'end', sortable: true, sortValue: (r) => r.smsCount ?? -1, render: (r) => count(r.smsCount) },
    { id: 'mms', label: 'MMS/RCS', width: 'calc(var(--fx-font-size) * 6)', align: 'end', sortable: true, sortValue: (r) => r.mmsCount ?? -1, render: (r) => count(r.mmsCount) },
    { id: 'attachments', label: 'Attachments', width: 'calc(var(--fx-font-size) * 6)', align: 'end', sortable: true, sortValue: (r) => r.attachmentCount ?? -1, render: (r) => count(r.attachmentCount) },
    { id: 'new', label: 'New', width: 'calc(var(--fx-font-size) * 6)', align: 'end', sortable: true, sortValue: (r) => r.newMessages ?? -1, render: (r) => count(r.newMessages) },
    { id: 'status', label: 'Status', width: 'calc(var(--fx-font-size) * 7)', sortable: true, sortValue: (r) => r.status,
      render: (r) => <span title={r.error ?? undefined}><Chip tone={r.status === 'done' ? 'success' : r.status === 'failed' ? 'danger' : 'accent'}>{r.status}</Chip></span> },
    { id: 'uploaded', label: 'Uploaded', width: 'calc(var(--fx-font-size) * 7)', sortable: true, sortValue: (r) => sortTime(r.createdAt), render: (r) => <span title={dayTime(r.createdAt)}>{day(r.createdAt)}</span> },
    { id: 'size', label: 'Size', width: 'calc(var(--fx-font-size) * 6)', align: 'end', sortable: true, sortValue: (r) => r.sizeBytes ?? 0, render: (r) => bytes(r.sizeBytes) },
  ];
  const rows = useMemo(() => {
    const all = list.rows ?? [];
    return sort ? sorted(all, columns, sort) : [...all].sort((a, b) => sortTime(b.createdAt) - sortTime(a.createdAt));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.rows, sort]);
  return (
    <div className="fx-stack">
      <div className="axp-text-threads__bar" role="toolbar" aria-label="Imports">
        <span className="fx-muted axp-text-threads__count">{list.rows?.length ?? 0} imports · Counted = SMS + MMS/RCS, next to the count the backup file claims</span>
        <Button icon="refresh" onClick={() => void list.reload()}>Refresh imports</Button>
      </div>
      {list.error && <Note tone="danger">{list.error}</Note>}
      {!list.rows && !list.error && <p className="fx-muted">Reading the imports…</p>}
      {list.rows && (
        <Container title="Imports" icon="upload">
          <div className="axp-text-threads__grid">
            <DataGrid<ImportRow>
              id="text-threads.imports"
              label="Imports"
              groups={[{ id: 'all', title: 'Imports', rows, groups: [], fixed: true }]}
              columns={columns}
              rowId={(r) => String(r.id)}
              rowLabel={(r) => `${r.filename} ${r.status}`}
              hidden={hidden}
              onToggleColumn={(c, show) => setHidden((h) => ((show ?? h.includes(c)) ? h.filter((x) => x !== c) : [...h, c]))}
              onShowAll={() => setHidden([])}
              sort={sort}
              onSort={(c) => setSort((s) => nextSort(s, c))}
              rowTone={(r) => { const m = importTotals(r).missing; return r.status === 'failed' || (m !== null && m > 0) ? 'danger' : r.status === 'done' ? 'success' : 'accent'; }}
              empty="No imports yet: upload a backup on the site."
            />
          </div>
        </Container>
      )}
    </div>
  );
}
