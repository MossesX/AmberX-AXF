/**
 * The gallery's full-screen viewer: ./Viewer (props only, fetches nothing) plus what the gallery adds to it.
 *
 *   const viewer = useGalleryViewer({ label: album.title, linkFor });
 *   <a href={`/m/${id}`} onClick={viewer.click(items, i)}>…</a>
 *   {viewer.element}
 *
 * What it adds to the bar:
 *   - Favorite (the owner only): marks or unmarks the photo or video at once, the star lit while it is one; a failed
 *     save puts it back and says why. Before the first answer the state comes from the item's own `favorite` flag,
 *     then from the owner's favorites list (feed items do not carry the flag).
 *   - Copy link: the link that opens what is on screen for someone else. The screen decides what that is (a private
 *     album's private link, say); by default it is the item's own page.
 *   - Details: the item's own page (/m/<id>), with its caption, date, likes and comments.
 *
 * The phone's Back button closes the viewer instead of leaving the screen: opening it adds one history entry on the
 * same address, closing it takes that entry away again. A click with a modifier key (or the middle button) is left to
 * the browser, so "open in a new tab" still goes to the item's page.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { useRuntime } from '../axf/react';
import { favoriteErrorMessage, listFavorites, setFavorite } from '../api/favorites';
import { copyText } from '../lib/clipboard';
import { navigate } from '../lib/router';
import { useOwnerState } from '../lib/session';
import { Viewer, type ViewerAction, type ViewerItem } from './Viewer';

/** What a screen hands over: the media shape every gallery client answers with. */
export interface GalleryMedia {
  id: string;
  kind: 'photo' | 'video';
  url: string;
  thumbUrl?: string | null;
  caption?: string;
  /** owner views only */
  favorite?: boolean;
}

export interface CopyLink {
  url: string;
  /** what the toast says once it is copied */
  note?: string;
}

export interface GalleryViewerOptions {
  /** the album's or screen's name, for screen readers */
  label?: string;
  /** the link Copy link copies for this item; default its own page */
  linkFor?: (item: GalleryMedia) => Promise<CopyLink | null> | CopyLink | null;
  /** hide Copy link (a link would not open for anyone else) */
  noLink?: boolean;
  /** hide Details (the screen is the item's page already) */
  noDetails?: boolean;
  /** a favorite was marked or unmarked */
  onFavorite?: (id: string, on: boolean) => void;
}

const BACK_KEY = 'xgViewer';

const pageLink = (item: GalleryMedia): CopyLink => ({ url: new URL(`/m/${encodeURIComponent(item.id)}`, window.location.href).href });

export function useGalleryViewer(options: GalleryViewerOptions = {}) {
  const rt = useRuntime();
  const owner = useOwnerState() === 'owner';
  const [open, setOpen] = useState<{ items: readonly GalleryMedia[]; index: number } | null>(null);
  const [at, setAt] = useState(0);
  const [favs, setFavs] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState('');
  const opts = useRef(options);
  opts.current = options;
  const pushed = useRef(false);

  const show = useCallback((items: readonly GalleryMedia[], index: number) => {
    if (!items.length) return;
    const i = Math.max(0, Math.min(items.length - 1, index));
    setFavs(Object.fromEntries(items.filter((m) => typeof m.favorite === 'boolean').map((m) => [m.id, !!m.favorite])));
    setAt(i);
    setOpen({ items, index: i });
    if (!pushed.current && typeof history !== 'undefined') {
      history.pushState({ ...(history.state ?? {}), [BACK_KEY]: true }, '', window.location.href);
      pushed.current = true;
    }
  }, []);

  const close = useCallback(() => {
    setOpen(null);
    if (pushed.current) {
      pushed.current = false;
      if ((history.state as Record<string, unknown> | null)?.[BACK_KEY]) history.back();
    }
  }, []);

  // Back on the phone (or the browser) closes the viewer and stays on the screen
  useEffect(() => {
    if (!open) return;
    const onPop = () => { if (pushed.current) { pushed.current = false; setOpen(null); } };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [open]);

  // the owner's favorites, for items whose answer did not carry the flag (feed posts)
  useEffect(() => {
    if (!open || !owner || open.items.every((m) => typeof m.favorite === 'boolean')) return;
    const ctl = new AbortController();
    listFavorites('media', ctl.signal).then((list) => {
      if (ctl.signal.aborted) return;
      const on = new Set(list.map((f) => f.id));
      setFavs((was) => ({ ...Object.fromEntries(open.items.map((m) => [m.id, on.has(m.id)])), ...was }));
    }, () => { /* the star starts off; a tap still saves */ });
    return () => ctl.abort();
  }, [open, owner]);

  const toggleFavorite = useCallback(async (id: string) => {
    if (busy) return;
    const on = !favs[id];
    setBusy(id);
    setFavs((f) => ({ ...f, [id]: on }));
    try {
      await setFavorite('media', id, on);
      opts.current.onFavorite?.(id, on);
      rt.toast(on ? 'Added to favorites.' : 'Removed from favorites.', 'success', 'Favorites');
    } catch (e) {
      setFavs((f) => ({ ...f, [id]: !on }));
      rt.toast(favoriteErrorMessage(e), 'danger', 'Favorites');
    } finally {
      setBusy('');
    }
  }, [busy, favs, rt]);

  const copyLink = useCallback(async (item: GalleryMedia) => {
    try {
      const link = (await (opts.current.linkFor ? opts.current.linkFor(item) : pageLink(item))) ?? null;
      if (!link) { rt.toast('There is no link to give out for this one.', 'warning', 'Copy link'); return; }
      const ok = await copyText(link.url);
      rt.toast(ok ? (link.note ?? 'Link copied. Anyone with it can open this.') : `Could not copy. The link is ${link.url}`, ok ? 'success' : 'warning', 'Copy link');
    } catch (e) {
      rt.toast(e instanceof Error && e.message ? e.message : 'Could not make the link. Try again.', 'danger', 'Copy link');
    }
  }, [rt]);

  const current = open?.items[at];
  const actions = useMemo<ViewerAction[]>(() => {
    if (!current) return [];
    const list: ViewerAction[] = [];
    if (owner) {
      const on = !!favs[current.id];
      list.push({ id: 'favorite', icon: 'star', label: on ? 'Remove from favorites' : 'Add to favorites', on, disabled: busy === current.id });
    }
    if (!opts.current.noLink) list.push({ id: 'link', icon: 'copy', label: 'Copy link' });
    if (!opts.current.noDetails) list.push({ id: 'details', icon: 'info', label: 'Details and comments' });
    return list;
  }, [current, owner, favs, busy]);

  const onAction = useCallback((id: string, _v: ViewerItem, index: number) => {
    const item = open?.items[index];
    if (!item) return;
    if (id === 'favorite') void toggleFavorite(item.id);
    else if (id === 'link') void copyLink(item);
    else if (id === 'details') {
      setOpen(null);
      // the viewer's own history entry becomes the item's page, so Back returns to the screen
      pushed.current = false;
      navigate(`/m/${encodeURIComponent(item.id)}`, { replace: true });
    }
  }, [open, toggleFavorite, copyLink]);

  const viewerItems = useMemo<ViewerItem[]>(
    () => (open?.items ?? []).map((m) => ({ id: m.id, kind: m.kind, url: m.url, thumbUrl: m.thumbUrl ?? null, title: m.caption || undefined })),
    [open],
  );

  /** An onClick for a tile link: opens the viewer at `index`, unless the click asks the browser for a new tab. */
  const click = useCallback((items: readonly GalleryMedia[], index: number) => (e: ReactMouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    show(items, index);
  }, [show]);

  const element: ReactNode = open ? (
    <Viewer
      items={viewerItems}
      index={open.index}
      label={options.label}
      onClose={close}
      onIndexChange={(i) => setAt(i)}
      actions={actions}
      onAction={onAction}
    />
  ) : null;

  return { open: show, close, click, element, isOpen: !!open, favorites: favs };
}

export default useGalleryViewer;
