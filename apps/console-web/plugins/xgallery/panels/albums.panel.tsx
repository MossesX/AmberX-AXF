/**
 * X Gallery console panel: Albums.
 *
 * Every album (xg-album@1, owner view) through the plugin proxy (/api/plugins/xgallery/albums → the gallery's
 * /api/albums). One DataGrid row per album: title, items (photos and videos), private, has a share link, has a
 * password. Row actions go to the album's privacy routes (xg-privacy@1):
 *   Make private / Make public   PUT  albums/{id}/privacy { private }   (turning private with no live link makes one)
 *   Copy link                    GET  albums/{id}/privacy → the newest live share's url (makes one when there is none)
 *   Revoke link                  DELETE albums/{id}/privacy/shares/{shareId} for every live link (asks first)
 *   Clear password               PUT  albums/{id}/privacy { password: null } (asks first; unlock cookies stop working)
 * A TabGroup narrows the list by visibility (the server's `?visibility=`).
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

type Visibility = 'all' | 'public' | 'private';
type Album = {
  id: string; title: string; description: string; photoCount: number; videoCount: number;
  createdAt: string; updatedAt: string; private: boolean; hasPassword: boolean; shareCount: number;
};
type Share = { id: string; albumId: string; label: string; token: string; url: string; createdAt: string; revokedAt: string | null; lastUsedAt: string | null };
type Privacy = { albumId: string; private: boolean; hasPassword: boolean; passwordSetAt: string | null; shares: Share[]; hiddenPosts: number };
type List<T> = { items: T[]; next: string; total?: number };

const VISIBILITY: { value: Visibility; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'public', label: 'Public' },
  { value: 'private', label: 'Private' },
];

const privacyPath = (a: Album) => `albums/${encodeURIComponent(a.id)}/privacy`;
const liveShares = (p: Privacy) => p.shares.filter((s) => !s.revokedAt);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function YesNo({ on, yes, no }: { on: boolean; yes: string; no?: string }) {
  return on ? <Chip tone="accent">{yes}</Chip> : <span className="fx-small fx-muted">{no ?? 'No'}</span>;
}

export function AlbumsPanel() {
  const rt = useRuntime();
  const [visibility, setVisibility] = useState<Visibility>('all');
  const [rows, setRows] = useState<Album[]>([]);
  const [next, setNext] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [sort, setSort] = useState<GridSort>(null);

  const load = useCallback(async (v: Visibility, after = '') => {
    setLoading(true); setError('');
    try {
      const q = new URLSearchParams({ visibility: v, limit: '100' });
      if (after) q.set('after', after);
      const list = await api.call<List<Album>>(`albums?${q}`);
      setRows((prev) => (after ? [...prev, ...list.items] : list.items));
      setNext(list.next || '');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(visibility); }, [visibility, load]);

  /** Fold an xg-privacy@1 answer back into the album's row. */
  const apply = (a: Album, p: Privacy) => setRows((prev) => {
    const row = { ...a, private: p.private, hasPassword: p.hasPassword, shareCount: liveShares(p).length };
    const keep = visibility === 'all' || (visibility === 'private') === row.private;
    return keep ? prev.map((r) => (r.id === a.id ? row : r)) : prev.filter((r) => r.id !== a.id);
  });

  const run = async (a: Album, what: string, fn: () => Promise<string | void>) => {
    setBusy(`${a.id}:${what}`);
    try {
      const msg = await fn();
      if (msg) rt.toast(msg, 'success');
    } catch (e) {
      rt.toast((e as Error).message, 'danger', `${what} failed`);
    } finally {
      setBusy('');
    }
  };

  const setPrivate = (a: Album, on: boolean) => run(a, on ? 'Make private' : 'Make public', async () => {
    const p = await api.put<Privacy>(privacyPath(a), { private: on });
    apply(a, p);
    return on ? `${a.title} is private${liveShares(p).length ? ' and has a share link' : ''}.` : `${a.title} is public.`;
  });

  const copyLink = (a: Album) => run(a, 'Copy link', async () => {
    let p = await api.call<Privacy>(privacyPath(a));
    let share = liveShares(p).sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];
    if (!share) {
      share = await api.post<Share>(`${privacyPath(a)}/shares`, { label: 'Console' });
      p = { ...p, shares: [...p.shares, share] };
    }
    apply(a, p);
    await navigator.clipboard.writeText(share.url);
    return `Link to ${a.title} copied.`;
  });

  const revokeLinks = (a: Album) => run(a, 'Revoke link', async () => {
    const p = await api.call<Privacy>(privacyPath(a));
    const live = liveShares(p);
    for (const s of live) await api.del(`${privacyPath(a)}/shares/${encodeURIComponent(s.id)}`);
    apply(a, { ...p, shares: [] });
    return live.length ? `${plural(live.length, 'link')} to ${a.title} revoked.` : `${a.title} had no live link.`;
  });

  const clearPassword = (a: Album) => run(a, 'Clear password', async () => {
    const p = await api.put<Privacy>(privacyPath(a), { password: null });
    apply(a, p);
    return `Password removed from ${a.title}.`;
  });

  const isBusy = (a: Album, what: string) => busy === `${a.id}:${what}`;
  const slug = (a: Album) => a.id.replace(/[^a-zA-Z0-9_-]/g, '');

  const columns: GridColumn<Album>[] = useMemo(() => [
    { id: 'title', label: 'Album', width: 'minmax(calc(var(--fx-space) * 24), 4fr)', fixed: true, sortable: true, sortValue: (a) => a.title.toLowerCase(),
      render: (a) => (
        <span className="fx-stack fx-stack--xs">
          <span className="fx-row fx-row--tight">{a.private && <Icon name="lock" size={12} />}<span>{a.title}</span></span>
          {a.description && <span className="fx-small fx-muted" title={a.description}>{a.description.length > 80 ? `${a.description.slice(0, 80)}…` : a.description}</span>}
        </span>) },
    { id: 'items', label: 'Items', width: 'calc(var(--fx-space) * 18)', sortable: true, sortValue: (a) => a.photoCount + a.videoCount,
      render: (a) => <span className="fx-small" title={`${plural(a.photoCount, 'photo')}, ${plural(a.videoCount, 'video')}`}>{a.photoCount + a.videoCount} <span className="fx-muted">({a.photoCount} / {a.videoCount})</span></span> },
    { id: 'private', label: 'Private', width: 'calc(var(--fx-space) * 11)', sortable: true, sortValue: (a) => (a.private ? 1 : 0), render: (a) => <YesNo on={a.private} yes="Private" no="Public" /> },
    { id: 'link', label: 'Share link', width: 'calc(var(--fx-space) * 12)', sortable: true, sortValue: (a) => a.shareCount ?? 0, render: (a) => <YesNo on={(a.shareCount ?? 0) > 0} yes={a.shareCount > 1 ? `${a.shareCount} links` : 'Link'} /> },
    { id: 'password', label: 'Password', width: 'calc(var(--fx-space) * 12)', sortable: true, sortValue: (a) => (a.hasPassword ? 1 : 0), render: (a) => <YesNo on={a.hasPassword} yes="Password" /> },
    { id: 'actions', label: 'Actions', width: 'calc(var(--fx-space) * 64)', align: 'end',
      render: (a) => (
        <span className="fx-row fx-row--tight fx-row--end fx-row--wrap" role="group" aria-label={`Actions for ${a.title}`} onClick={(e) => e.stopPropagation()}>
          {a.private
            ? <Button id={`xgallery-album-public-${slug(a)}`} size="sm" icon="eye" busy={isBusy(a, 'Make public')} onClick={() => void setPrivate(a, false)}>Make public</Button>
            : <Button id={`xgallery-album-private-${slug(a)}`} size="sm" icon="lock" busy={isBusy(a, 'Make private')} onClick={() => void setPrivate(a, true)}>Make private</Button>}
          <Button id={`xgallery-album-copy-${slug(a)}`} size="sm" icon="copy" disabled={!a.private} title={a.private ? undefined : 'Make the album private to share it by link'} busy={isBusy(a, 'Copy link')} onClick={() => void copyLink(a)}>Copy link</Button>
          <Button id={`xgallery-album-revoke-${slug(a)}`} size="sm" tone="danger" icon="x" disabled={!a.shareCount} busy={isBusy(a, 'Revoke link')}
            confirm={`Revoke every share link to ${a.title}? Anyone holding one loses access.`} onClick={() => void revokeLinks(a)}>Revoke link</Button>
          <Button id={`xgallery-album-clearpw-${slug(a)}`} size="sm" tone="danger" icon="key" disabled={!a.hasPassword} busy={isBusy(a, 'Clear password')}
            confirm={`Remove the password from ${a.title}? Anyone with a share link can open it without one.`} onClick={() => void clearPassword(a)}>Clear password</Button>
        </span>) },
  ], [busy, visibility]);

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const col = columns.find((c) => c.id === sort.col);
    if (!col?.sortValue) return rows;
    const v = col.sortValue;
    return [...rows].sort((a, b) => { const x = v(a); const y = v(b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir; });
  }, [rows, sort, columns]);

  const groups: GridGroup<Album>[] = [{ id: 'albums', title: plural(rows.length, 'album'), rows: sorted, groups: [], fixed: true }];

  return (
    <section className="fx-stack" aria-label="X Gallery albums">
      <TabGroup<Visibility> id="xgallery.albums.visibility" label="Album visibility" value={visibility} onChange={setVisibility} tabs={VISIBILITY}
        extra={<Button id="xgallery-albums-refresh" size="sm" tone="ghost" icon="refresh" busy={loading} onClick={() => void load(visibility)}>Refresh</Button>} />
      {error && <EmptyState icon="alert" compact action={{ label: 'Try again', icon: 'refresh', onClick: () => void load(visibility) }}>{error}</EmptyState>}
      {!error && loading && !rows.length ? <LoadingSkeleton rows={5} label="Loading albums" /> : !error && (
        <DataGrid<Album> id="xgallery.albums" label="Albums" groups={groups} columns={columns} hidden={[]}
          rowId={(a) => a.id} rowLabel={(a) => a.title}
          sort={sort} onSort={(col) => setSort(col ? { col, dir: sort?.col === col ? (sort.dir === 1 ? -1 : 1) : 1 } : null)}
          rowTone={(a) => (a.private ? (a.hasPassword ? 'warning' : 'accent') : 'success')}
          rowRef={(a) => ({ kind: 'xgallery-album', id: a.id })}
          empty={<EmptyState icon="folder" compact>{visibility === 'all' ? 'No albums yet.' : `No ${visibility} albums.`}</EmptyState>} />
      )}
      {next && !error && (
        <div className="fx-row fx-row--end">
          <Button id="xgallery-albums-more" size="sm" busy={loading} onClick={() => void load(visibility, next)}>Load more</Button>
        </div>
      )}
    </section>
  );
}

const panel = { id: 'albums', label: 'Albums', icon: 'folder', Component: AlbumsPanel };
export const { id, label, icon, Component } = panel;
export default panel;
