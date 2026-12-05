/**
 * X Gallery console panel: Comments (moderation).
 *
 * The owner's moderation queue: every comment on every photo, video and post, newest first, hidden ones flagged
 * (xg-comment@1 owner view), read through the plugin proxy (/api/plugins/xgallery/comments/recent → the gallery's
 * /api/comments/recent). One DataGrid row per comment: name, text, a link to what it is on, date, and Hide / Unhide /
 * Delete. A TabGroup filters all / visible / hidden.
 *
 * Writes go to the comment's own route on its target, through the proxy's POST override:
 *   Hide / Unhide  POST {media|posts}/{id}/comments/{commentId}?_method=PATCH   { hidden: bool }
 *   Delete         POST {media|posts}/{id}/comments/{commentId}?_method=DELETE&confirm=true   (asks first)
 *
 * Comment text and names are what visitors typed: they are rendered as React text nodes only (plain text, never
 * markup). Framework controls only; every size comes from --fx-* tokens.
 */
import { useCallback, useEffect, useMemo, useState, type ComponentType } from 'react';
import { Button, Chip, TabGroup, useRuntime } from '@console/axf/react';
import { DataGrid, type GridColumn, type GridGroup, type GridSort } from '@console/axf/libs/datagrid';
import { EmptyState, LoadingSkeleton } from '@console/emptyState';
import { api, usePage, useXGallerySettings, type XGalleryPanel } from '../web/api';

type Comment = {
  id: string; targetKind: 'media' | 'post'; targetId: string; author: 'owner' | 'visitor'; name: string;
  body: string; text?: string; createdAt: string; hidden?: boolean;
};
type List<T> = { items: T[]; next: string };
type Show = 'all' | 'visible' | 'hidden';

const SHOWS: { value: Show; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'visible', label: 'Visible' },
  { value: 'hidden', label: 'Hidden' },
];
const TEXT_MAX = 280;

const fmtDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};
const textOf = (c: Comment) => c.body ?? c.text ?? '';
const short = (text: string, max = TEXT_MAX) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
/** The proxy area (and app route segment) for a comment's target. */
const area = (c: Comment) => (c.targetKind === 'media' ? 'media' : 'posts');
const commentPath = (c: Comment) => `${area(c)}/${encodeURIComponent(c.targetId)}/comments/${encodeURIComponent(c.id)}`;
/** Where the comment shows in the app: a photo or video has its own page; posts live in the feed. */
const targetHref = (appUrl: string, c: Comment) => (c.targetKind === 'media' ? `${appUrl}/m/${encodeURIComponent(c.targetId)}` : `${appUrl}/`);
const targetLabel = (c: Comment) => (c.targetKind === 'media' ? 'Photo or video' : 'Post');

export function CommentsPanel() {
  const rt = useRuntime();
  const { refresh } = usePage();
  const { appUrl } = useXGallerySettings();
  const [show, setShow] = useState<Show>('all');
  const [rows, setRows] = useState<Comment[]>([]);
  const [next, setNext] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [sort, setSort] = useState<GridSort>({ col: 'date', dir: -1 });

  const load = useCallback(async (cursor = '') => {
    setLoading(true); setError('');
    try {
      const q = new URLSearchParams({ limit: '100' });
      if (cursor) q.set('cursor', cursor);
      const list = await api.call<List<Comment>>(`comments/recent?${q}`);
      const items = list.items ?? [];
      setRows((prev) => (cursor ? [...prev, ...items] : items));
      setNext(list.next || '');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load, refresh]);

  const setHidden = async (c: Comment, hidden: boolean) => {
    setBusy(c.id);
    try {
      const out = await api.post<Comment>(`${commentPath(c)}?_method=PATCH`, { hidden });
      setRows((prev) => prev.map((r) => (r.id === c.id ? { ...r, hidden: typeof out?.hidden === 'boolean' ? out.hidden : hidden } : r)));
      rt.toast(hidden ? 'Comment hidden. Visitors no longer see it.' : 'Comment shown again.', 'success');
    } catch (e) {
      rt.toast((e as Error).message, 'danger', hidden ? 'Hide failed' : 'Unhide failed');
    } finally {
      setBusy('');
    }
  };

  const remove = async (c: Comment) => {
    setBusy(c.id);
    try {
      await api.post(`${commentPath(c)}?_method=DELETE&confirm=true`);
      setRows((prev) => prev.filter((r) => r.id !== c.id));
      rt.toast('Comment deleted.', 'success');
    } catch (e) {
      rt.toast((e as Error).message, 'danger', 'Delete failed');
    } finally {
      setBusy('');
    }
  };

  const columns: GridColumn<Comment>[] = useMemo(() => [
    { id: 'name', label: 'Name', width: 'calc(var(--fx-space) * 18)', fixed: true, sortable: true, sortValue: (c) => (c.name || '').toLowerCase(),
      render: (c) => (
        <span className="fx-stack fx-stack--xs">
          <span title={c.name}>{short(c.name || 'Guest', 40)}</span>
          {c.author === 'owner' && <span><Chip tone="accent">You</Chip></span>}
        </span>) },
    { id: 'text', label: 'Comment', width: 'minmax(calc(var(--fx-space) * 28), 5fr)', fixed: true, sortable: true, sortValue: (c) => textOf(c).toLowerCase(),
      render: (c) => (
        <span className="fx-stack fx-stack--xs">
          <span className={c.hidden ? 'fx-muted' : undefined} title={textOf(c)}>{short(textOf(c))}</span>
          {c.hidden && <span><Chip tone="warning">Hidden</Chip></span>}
        </span>) },
    { id: 'target', label: 'On', width: 'calc(var(--fx-space) * 16)', fixed: true, sortable: true, sortValue: (c) => `${c.targetKind}/${c.targetId}`,
      render: (c) => (
        <a className="fx-small" href={targetHref(appUrl, c)} target="_blank" rel="noopener noreferrer" title={`${targetLabel(c)} ${c.targetId}`}
          onClick={(e) => e.stopPropagation()}>{targetLabel(c)}</a>) },
    { id: 'date', label: 'Date', width: 'calc(var(--fx-space) * 20)', fixed: true, sortable: true, sortValue: (c) => c.createdAt || '',
      render: (c) => <span className="fx-small">{fmtDate(c.createdAt)}</span> },
    { id: 'actions', label: 'Actions', width: 'calc(var(--fx-space) * 26)', fixed: true, align: 'end',
      render: (c) => (
        <span className="fx-row fx-row--tight fx-row--end">
          {c.hidden
            ? <Button id={`xgallery-comment-unhide-${c.id}`} size="sm" tone="ghost" icon="eye" busy={busy === c.id}
                onClick={(e) => { e.stopPropagation(); void setHidden(c, false); }}>Unhide</Button>
            : <Button id={`xgallery-comment-hide-${c.id}`} size="sm" tone="ghost" icon="minus" busy={busy === c.id}
                onClick={(e) => { e.stopPropagation(); void setHidden(c, true); }}>Hide</Button>}
          <Button id={`xgallery-comment-delete-${c.id}`} size="sm" tone="danger" icon="trash" busy={busy === c.id}
            confirm={`Delete the comment from ${short(c.name || 'Guest', 40)}? This cannot be undone.`}
            onClick={(e) => { e.stopPropagation(); void remove(c); }}>Delete</Button>
        </span>) },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [busy, appUrl]);

  const shown = useMemo(() => (show === 'all' ? rows : rows.filter((c) => (show === 'hidden') === !!c.hidden)), [rows, show]);

  const sorted = useMemo(() => {
    if (!sort) return shown;
    const col = columns.find((c) => c.id === sort.col);
    if (!col?.sortValue) return shown;
    const v = col.sortValue;
    return [...shown].sort((a, b) => { const x = v(a); const y = v(b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir; });
  }, [shown, sort, columns]);

  const hiddenCount = rows.filter((c) => c.hidden).length;
  const title = `${shown.length}${next ? '+' : ''} comment(s)${show === 'all' && hiddenCount ? ` · ${hiddenCount} hidden` : ''}`;
  const groups: GridGroup<Comment>[] = [{ id: 'comments', title, rows: sorted, groups: [], fixed: true }];

  return (
    <section className="fx-stack" aria-label="X Gallery comments">
      <TabGroup<Show> id="xgallery.comments.show" label="Which comments" value={show} onChange={setShow} tabs={SHOWS}
        extra={<Button id="xgallery-comments-refresh" size="sm" tone="ghost" icon="refresh" busy={loading} onClick={() => void load()}>Refresh</Button>} />
      {error && <EmptyState icon="alert" compact action={{ label: 'Try again', icon: 'refresh', onClick: () => void load() }}>{error}</EmptyState>}
      {!error && loading && !rows.length ? <LoadingSkeleton rows={6} label="Loading comments" /> : !error && (
        <DataGrid<Comment> id="xgallery.comments" label="Comments" groups={groups} columns={columns} hidden={[]}
          rowId={(c) => c.id} rowLabel={(c) => `${c.name || 'Guest'}: ${short(textOf(c), 60)}`}
          sort={sort} onSort={(col) => setSort(col ? { col, dir: sort?.col === col ? (sort.dir === 1 ? -1 : 1) : 1 } : null)}
          rowTone={(c) => (c.hidden ? 'muted' : '')}
          rowRef={(c) => ({ kind: 'xgallery-comment', id: c.id })}
          empty={<EmptyState icon="list" compact>{show === 'hidden' ? 'No hidden comments.' : show === 'visible' ? 'No visible comments.' : 'No comments yet.'}</EmptyState>} />
      )}
      {next && !error && (
        <div className="fx-row fx-row--end">
          <Button id="xgallery-comments-more" size="sm" busy={loading} onClick={() => void load(next)}>Load more</Button>
        </div>
      )}
    </section>
  );
}

const Component: ComponentType = CommentsPanel;
export const id = 'comments';
export const label = 'Comments';
export const icon = 'list';
export { Component };
/** The plugin's panel loader (index.tsx) reads `panel`; `{ id, label, icon, Component }` are exported as well. */
export const panel: XGalleryPanel & { Component: ComponentType } = { id, label, icon, order: 40, Component, render: () => <CommentsPanel /> };
export default panel;
