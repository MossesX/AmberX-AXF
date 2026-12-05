/**
 * X Gallery console panel: Media.
 *
 * Every photo and video in the library (xg-media@1, owner view), read through the plugin proxy
 * (/api/plugins/xgallery/media → the gallery's /api/media). One DataGrid row per item: thumbnail, kind, caption, date,
 * the albums it is in, and Delete (asks first through the Button's confirm gate; the server also drops its blobs,
 * album entries, likes and comments). A TabGroup filters by kind (all / photos / videos), the server's `?kind=` filter.
 * Lists are paged (xg-list@1): Load more follows `next`.
 *
 * Framework controls only; every size comes from --fx-* tokens.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Chip, Icon, TabGroup, useRuntime } from '@console/axf/react';
import { DataGrid, type GridColumn, type GridGroup, type GridSort } from '@console/axf/libs/datagrid';
import { EmptyState, LoadingSkeleton } from '@console/emptyState';
import { pluginApi } from '@console/plugins';

const FOLDER = 'xgallery';
const api = pluginApi(FOLDER, 'X Gallery', { unavailable: 'X Gallery is switched off or its server is not reachable.' });

type Kind = 'all' | 'photo' | 'video';
type Media = {
  id: string; kind: 'photo' | 'video'; status: string; caption: string; width: number; height: number;
  durationMs: number | null; takenAt: string | null; createdAt: string; updatedAt: string;
  urls: { thumb: string; display: string; poster?: string; original?: string };
  public: boolean; fileName?: string; albumIds?: string[]; postIds?: string[];
};
type Album = { id: string; title: string };
type List<T> = { items: T[]; next: string; total?: number };

const KINDS: { value: Kind; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'photo', label: 'Photos' },
  { value: 'video', label: 'Videos' },
];

/** The gallery returns blob URLs on its own origin (/api/media/<id>/blob?…); the proxy path drops the /api/ prefix. */
const proxyPath = (url: string) => url.replace(/^\/api\//, '');
const when = (m: Media) => m.takenAt || m.createdAt;
const fmtDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};
const fmtDuration = (ms: number | null) => {
  if (!ms) return '';
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const THUMB = { width: 'calc(var(--fx-space) * 6)', height: 'calc(var(--fx-space) * 6)', borderRadius: 'var(--fx-radius-sm)', objectFit: 'cover' as const, display: 'block' };

/** A thumbnail read with the console token (the blob route needs it), shown from an object URL. */
function Thumb({ m }: { m: Media }) {
  const [src, setSrc] = useState('');
  const path = m.urls.thumb || m.urls.poster || '';
  useEffect(() => {
    if (!path || m.status !== 'ready') return;
    let url = '';
    let live = true;
    api.blob(proxyPath(path), undefined, /^image\//).then((b) => {
      if (!live) return;
      url = URL.createObjectURL(b);
      setSrc(url);
    }, () => { /* no thumbnail: the icon stays */ });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [path, m.status]);
  if (!src) return <span className="fx-muted" style={THUMB} aria-hidden="true"><Icon name={m.kind === 'video' ? 'play' : 'file'} size={16} /></span>;
  return <img src={src} alt={m.caption || m.fileName || m.id} loading="lazy" style={THUMB} />;
}

export function MediaPanel() {
  const rt = useRuntime();
  const [kind, setKind] = useState<Kind>('all');
  const [rows, setRows] = useState<Media[]>([]);
  const [next, setNext] = useState('');
  const [total, setTotal] = useState<number | null>(null);
  const [albums, setAlbums] = useState<Map<string, string>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [sort, setSort] = useState<GridSort>({ col: 'date', dir: -1 });

  const load = useCallback(async (k: Kind, after = '') => {
    setLoading(true); setError('');
    try {
      const q = new URLSearchParams({ kind: k, limit: '100' });
      if (after) q.set('after', after);
      const list = await api.call<List<Media>>(`media?${q}`);
      setRows((prev) => (after ? [...prev, ...list.items] : list.items));
      setNext(list.next || '');
      setTotal(typeof list.total === 'number' ? list.total : null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(kind); }, [kind, load]);
  useEffect(() => {
    api.call<List<Album>>('albums?visibility=all&limit=100')
      .then((l) => setAlbums(new Map(l.items.map((a) => [a.id, a.title]))), () => { /* titles are a nicety; ids still count */ });
  }, []);

  const remove = async (m: Media) => {
    setBusy(m.id);
    try {
      await api.del(`media/${encodeURIComponent(m.id)}`);
      setRows((prev) => prev.filter((r) => r.id !== m.id));
      setTotal((t) => (t === null ? t : Math.max(0, t - 1)));
      rt.toast(`Deleted ${m.caption || m.fileName || m.id}.`, 'success');
    } catch (e) {
      rt.toast((e as Error).message, 'danger', 'Delete failed');
    } finally {
      setBusy('');
    }
  };

  const columns: GridColumn<Media>[] = useMemo(() => [
    { id: 'thumb', label: 'Preview', width: 'calc(var(--fx-space) * 8)', fixed: true, render: (m) => <Thumb m={m} /> },
    { id: 'kind', label: 'Kind', width: 'calc(var(--fx-space) * 11)', sortable: true, sortValue: (m) => m.kind,
      render: (m) => <span className="fx-row fx-row--tight"><Chip tone={m.kind === 'video' ? 'accent' : undefined}>{m.kind === 'video' ? 'Video' : 'Photo'}</Chip>{m.status !== 'ready' && <Chip tone={m.status === 'failed' ? 'danger' : 'warning'}>{m.status}</Chip>}</span> },
    { id: 'caption', label: 'Caption', width: 'minmax(calc(var(--fx-space) * 24), 4fr)', fixed: true, sortable: true, sortValue: (m) => (m.caption || '').toLowerCase(),
      render: (m) => (
        <span className="fx-stack fx-stack--xs">
          <span>{m.caption || <span className="fx-muted">No caption</span>}</span>
          <span className="fx-small fx-muted fx-mono">{[m.fileName, m.width && m.height ? `${m.width}×${m.height}` : '', fmtDuration(m.durationMs), m.public ? 'public' : 'not public'].filter(Boolean).join(' · ')}</span>
        </span>) },
    { id: 'date', label: 'Date', width: 'calc(var(--fx-space) * 15)', sortable: true, sortValue: (m) => when(m), render: (m) => <span className="fx-small">{fmtDate(when(m))}</span> },
    { id: 'albums', label: 'In albums', width: 'minmax(calc(var(--fx-space) * 18), 2fr)', sortable: true, sortValue: (m) => m.albumIds?.length ?? 0,
      render: (m) => {
        const ids = m.albumIds ?? [];
        if (!ids.length) return <span className="fx-small fx-muted">None</span>;
        const names = ids.map((id) => albums.get(id) ?? id);
        return <span className="fx-small" title={names.join(', ')}>{names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ')}</span>;
      } },
    { id: 'actions', label: 'Actions', width: 'calc(var(--fx-space) * 14)', align: 'end',
      render: (m) => (
        <Button id={`xgallery-media-delete-${m.id}`} tone="danger" size="sm" icon="trash" busy={busy === m.id}
          confirm={`Delete ${m.caption || m.fileName || 'this item'}? Its files, album entries, likes and comments go too.`}
          onClick={(e) => { e.stopPropagation(); void remove(m); }}>Delete</Button>) },
  ], [albums, busy]);

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const col = columns.find((c) => c.id === sort.col);
    if (!col?.sortValue) return rows;
    const v = col.sortValue;
    return [...rows].sort((a, b) => { const x = v(a); const y = v(b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir; });
  }, [rows, sort, columns]);

  const groups: GridGroup<Media>[] = [{ id: 'media', title: `${total ?? rows.length} item(s)`, rows: sorted, groups: [], fixed: true }];

  return (
    <section className="fx-stack" aria-label="X Gallery media">
      <TabGroup<Kind> id="xgallery.media.kind" label="Media kind" value={kind} onChange={setKind} tabs={KINDS}
        extra={<Button id="xgallery-media-refresh" size="sm" tone="ghost" icon="refresh" busy={loading} onClick={() => void load(kind)}>Refresh</Button>} />
      {error && <EmptyState icon="alert" compact action={{ label: 'Try again', icon: 'refresh', onClick: () => void load(kind) }}>{error}</EmptyState>}
      {!error && loading && !rows.length ? <LoadingSkeleton rows={6} label="Loading media" /> : !error && (
        <DataGrid<Media> id="xgallery.media" label="Media" groups={groups} columns={columns} hidden={[]}
          rowId={(m) => m.id} rowLabel={(m) => m.caption || m.fileName || m.id}
          sort={sort} onSort={(col) => setSort(col ? { col, dir: sort?.col === col ? (sort.dir === 1 ? -1 : 1) : 1 } : null)}
          rowTone={(m) => (m.status === 'failed' ? 'danger' : m.status !== 'ready' ? 'warning' : m.public ? 'success' : 'muted')}
          rowRef={(m) => ({ kind: 'xgallery-media', id: m.id })}
          empty={<EmptyState icon="folder" compact>{kind === 'all' ? 'No photos or videos yet.' : kind === 'photo' ? 'No photos yet.' : 'No videos yet.'}</EmptyState>} />
      )}
      {next && !error && (
        <div className="fx-row fx-row--end">
          <Button id="xgallery-media-more" size="sm" busy={loading} onClick={() => void load(kind, next)}>Load more</Button>
        </div>
      )}
    </section>
  );
}

const panel = { id: 'media', label: 'Media', icon: 'grid', Component: MediaPanel };
export const { id, label, icon, Component } = panel;
export default panel;
