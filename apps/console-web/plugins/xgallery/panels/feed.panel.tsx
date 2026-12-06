/**
 * X Gallery console panel: Feed.
 *
 * Every post (xg-post@1, owner view: hidden ones included), read through the plugin proxy
 * (/api/plugins/xgallery/posts → the gallery's /api/posts). One DataGrid row per post: text, media count (photos and
 * videos), likes, comments, date, and Delete. Delete asks first through the Button's confirm gate and goes through the
 * proxy's POST override (`?_method=DELETE&confirm=true`); the post's likes and comments go with it, its media stays.
 * Lists are paged (xg-list@1): Load more follows `next`.
 *
 * Post text is rendered as plain text. Framework controls only; every size comes from --fx-* tokens.
 */
import { useCallback, useEffect, useMemo, useState, type ComponentType } from 'react';
import { Button, Chip, TabGroup, useRuntime } from '@console/axf/react';
import { DataGrid, type GridColumn, type GridGroup, type GridSort } from '@console/axf/libs/datagrid';
import { EmptyState, LoadingSkeleton } from '@console/emptyState';
import { api, usePage, useXGallerySettings, type XGalleryPanel } from '../web/api';

type Media = { id: string; kind: 'photo' | 'video' };
type Post = {
  id: string; kind: string; text: string; media: Media[]; publishedAt: string; createdAt: string;
  likes: { count: number }; commentCount: number; hidden?: '' | 'private_media';
};
type List<T> = { items: T[]; next: string; total?: number };
type Show = 'all' | 'feed' | 'hidden';

const SHOWS: { value: Show; label: string }[] = [
  { value: 'all', label: 'All posts' },
  { value: 'feed', label: 'In the feed' },
  { value: 'hidden', label: 'Hidden' },
];

const TEXT_MAX = 140;
const when = (p: Post) => p.publishedAt || p.createdAt;
const fmtDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};
const short = (text: string) => (text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX - 1)}…` : text);
const mediaSummary = (p: Post) => {
  const photos = p.media.filter((m) => m.kind === 'photo').length;
  const videos = p.media.length - photos;
  return [photos ? `${photos} photo${photos === 1 ? '' : 's'}` : '', videos ? `${videos} video${videos === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
};
const postName = (p: Post) => (p.text.trim() ? `"${short(p.text.trim()).slice(0, 40)}"` : 'this post');

export function FeedPanel() {
  const rt = useRuntime();
  const { refresh } = usePage();
  const { appUrl } = useXGallerySettings();
  const [rows, setRows] = useState<Post[]>([]);
  const [next, setNext] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [sort, setSort] = useState<GridSort>({ col: 'date', dir: -1 });
  const [show, setShow] = useState<Show>('all');

  const load = useCallback(async (after = '') => {
    setLoading(true); setError('');
    try {
      const q = new URLSearchParams({ limit: '100' });
      if (after) q.set('after', after);
      const list = await api.call<List<Post>>(`posts?${q}`);
      const items = (list.items ?? []).map((p) => ({ ...p, text: p.text ?? '', media: p.media ?? [] }));
      setRows((prev) => (after ? [...prev, ...items] : items));
      setNext(list.next || '');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load, refresh]);

  const remove = async (p: Post) => {
    setBusy(p.id);
    try {
      await api.post(`posts/${encodeURIComponent(p.id)}?_method=DELETE&confirm=true`);
      setRows((prev) => prev.filter((r) => r.id !== p.id));
      rt.toast('Post deleted. Its media stays in the library.', 'success');
    } catch (e) {
      rt.toast((e as Error).message, 'danger', 'Delete failed');
    } finally {
      setBusy('');
    }
  };

  const columns: GridColumn<Post>[] = useMemo(() => [
    { id: 'text', label: 'Post', width: 'minmax(calc(var(--fx-space) * 28), 5fr)', fixed: true, sortable: true, sortValue: (p) => p.text.toLowerCase(),
      render: (p) => (
        <span className="fx-stack fx-stack--xs">
          <span>{p.text.trim() ? short(p.text.trim()) : <span className="fx-muted">No text</span>}</span>
          {p.hidden === 'private_media' && <span><Chip tone="warning">Hidden: uses private media</Chip></span>}
        </span>) },
    { id: 'media', label: 'Media', width: 'calc(var(--fx-space) * 16)', fixed: true, sortable: true, sortValue: (p) => p.media.length,
      render: (p) => <span className="fx-small" title={mediaSummary(p)}>{p.media.length ? mediaSummary(p) : <span className="fx-muted">Text only</span>}</span> },
    { id: 'likes', label: 'Likes', width: 'calc(var(--fx-space) * 9)', fixed: true, align: 'end', sortable: true, sortValue: (p) => p.likes?.count ?? 0,
      render: (p) => <span className="fx-mono">{p.likes?.count ?? 0}</span> },
    { id: 'comments', label: 'Comments', width: 'calc(var(--fx-space) * 11)', fixed: true, align: 'end', sortable: true, sortValue: (p) => p.commentCount ?? 0,
      render: (p) => <span className="fx-mono">{p.commentCount ?? 0}</span> },
    { id: 'date', label: 'Published', width: 'calc(var(--fx-space) * 20)', fixed: true, sortable: true, sortValue: (p) => when(p),
      render: (p) => <span className="fx-small">{fmtDate(when(p))}</span> },
    { id: 'actions', label: 'Actions', width: 'calc(var(--fx-space) * 14)', fixed: true, align: 'end',
      render: (p) => (
        <Button id={`xgallery-feed-delete-${p.id}`} tone="danger" size="sm" icon="trash" busy={busy === p.id}
          confirm={`Delete ${postName(p)}? Its likes and comments go too; the photos and videos stay in the library.`}
          onClick={(e) => { e.stopPropagation(); void remove(p); }}>Delete</Button>) },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [busy]);

  const shown = useMemo(() => (show === 'all' ? rows : rows.filter((p) => (show === 'hidden') === !!p.hidden)), [rows, show]);

  const sorted = useMemo(() => {
    if (!sort) return shown;
    const col = columns.find((c) => c.id === sort.col);
    if (!col?.sortValue) return shown;
    const v = col.sortValue;
    return [...shown].sort((a, b) => { const x = v(a); const y = v(b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir; });
  }, [shown, sort, columns]);

  const hiddenCount = rows.filter((p) => p.hidden === 'private_media').length;
  const title = `${shown.length}${next ? '+' : ''} post(s)${hiddenCount ? ` · ${hiddenCount} hidden by private media` : ''}`;
  const groups: GridGroup<Post>[] = [{ id: 'posts', title, rows: sorted, groups: [], fixed: true }];

  return (
    <section className="fx-stack" aria-label="X Gallery feed">
      <TabGroup<Show> id="xgallery.feed.show" label="Which posts" value={show} onChange={setShow} tabs={SHOWS}
        extra={<>
          <Button id="xgallery-feed-open" size="sm" tone="ghost" icon="external" onClick={() => window.open(`${appUrl}/`, '_blank', 'noopener,noreferrer')}>Open feed</Button>
          <Button id="xgallery-feed-refresh" size="sm" tone="ghost" icon="refresh" busy={loading} onClick={() => void load()}>Refresh</Button>
        </>} />
      {error && <EmptyState icon="alert" compact action={{ label: 'Try again', icon: 'refresh', onClick: () => void load() }}>{error}</EmptyState>}
      {!error && loading && !rows.length ? <LoadingSkeleton rows={6} label="Loading posts" /> : !error && (
        <DataGrid<Post> id="xgallery.feed" label="Posts" groups={groups} columns={columns} hidden={[]}
          rowId={(p) => p.id} rowLabel={(p) => short(p.text.trim()) || p.id}
          sort={sort} onSort={(col) => setSort(col ? { col, dir: sort?.col === col ? (sort.dir === 1 ? -1 : 1) : 1 } : null)}
          rowTone={(p) => (p.hidden ? 'warning' : '')}
          rowRef={(p) => ({ kind: 'xgallery-post', id: p.id })}
          empty={<EmptyState icon="file" compact>{show === 'hidden' ? 'No hidden posts: every post is in the feed.' : show === 'feed' ? 'No posts in the feed.' : 'No posts yet. Posts are written in the gallery app.'}</EmptyState>} />
      )}
      {next && !error && (
        <div className="fx-row fx-row--end">
          <Button id="xgallery-feed-more" size="sm" busy={loading} onClick={() => void load(next)}>Load more</Button>
        </div>
      )}
    </section>
  );
}

const Component: ComponentType = FeedPanel;
export const id = 'feed';
export const label = 'Feed';
export const icon = 'grid';
export { Component };
/** The plugin's panel loader (index.tsx) reads `panel`; `{ id, label, icon, Component }` are exported as well. */
export const panel: XGalleryPanel & { Component: ComponentType } = { id, label, icon, order: 30, Component, render: () => <FeedPanel /> };
export default panel;
