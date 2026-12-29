/**
 * What is on screen now, for the commands (src/gallery/commands.ts): the menus, the toolbar and voice act on the same
 * things a tap would. Nothing here is saved anywhere: it is the running page's own picture of what it shows, filled by
 * the screens as they load and thrown away when they leave.
 *
 *   rememberMedia(list) / rememberAlbums(list)  what the grids and cards drew (a right-click names one by its id)
 *   useScreen(hooks)                           the screen in front: its id, its album, what it can do (select…)
 *   useViewerHooks(hooks)                      the full-screen viewer while it is open
 *   galleryChanged() / useGalleryChanged(fn)   something changed on the server: screens read again
 */
import { useEffect, useRef } from 'react';

/** Context-menu targets (data-fx-ctx-target): a photo or video, an album, a screen's empty space, the viewer. */
export const CTX = { media: 'xg-media', album: 'xg-album', space: 'xg-space', viewer: 'xg-viewer' } as const;

export interface LiveMedia { id: string; kind: 'photo' | 'video'; caption?: string; favorite?: boolean; albumIds?: string[] }
export interface LiveAlbum { id: string; title: string; private?: boolean; link?: string; cover?: { id: string } | null }

const media = new Map<string, LiveMedia>();
const albums = new Map<string, LiveAlbum>();

export function rememberMedia(list: readonly LiveMedia[]): void {
  for (const m of list) media.set(m.id, { ...media.get(m.id), ...m });
}
export function rememberAlbums(list: readonly LiveAlbum[]): void {
  for (const a of list) albums.set(a.id, { ...albums.get(a.id), ...a });
}
export function forgetAlbum(id: string): void { albums.delete(id); }
export function forgetMedia(id: string): void { media.delete(id); }
export const mediaOf = (id: string): LiveMedia | undefined => media.get(id);
export const albumOf = (id: string): LiveAlbum | undefined => albums.get(id);
export const knownAlbums = (): LiveAlbum[] => [...albums.values()];
export function setFavoriteFlag(id: string, on: boolean): void {
  const m = media.get(id);
  if (m) media.set(id, { ...m, favorite: on });
}

/** What a screen can do, handed to the commands while it is on screen. Every hook is optional. */
export interface ScreenHooks {
  /** the view id (album, albums, library, favorites, feed, media, upload…) */
  screen: string;
  /** the album this screen shows (album screen) */
  albumId?: string;
  /** the photo or video this screen shows (item page) */
  mediaId?: string;
  reload?: () => void;
  select?: () => void;
  selectAll?: () => void;
  selectDone?: () => void;
  show?: (kind: 'all' | 'photo' | 'video') => void;
  /** open the full-screen viewer (at an item, else the first) */
  view?: (mediaId?: string) => void;
  /** album screen: open Edit / the cover picker */
  edit?: () => void;
  pickCover?: () => void;
  /** albums screen: open New album, its name filled in */
  newAlbum?: (name: string) => void;
  /** upload screen */
  upload?: {
    choose: () => void;
    send: () => boolean;
    stop: () => boolean;
    retry: () => number;
    clear: () => number;
    /** pick the album by what was said; answers its name, '' for the library, or null when none fits */
    album: (words: string) => string | null;
  };
}

export interface ViewerHooks {
  current: () => LiveMedia | null;
  next: () => void;
  previous: () => void;
  close: () => void;
  play: () => boolean;
  pause: () => boolean;
  /** a video is on screen and running now (its menu offers Pause then, Play otherwise) */
  playing?: () => boolean;
  favorite: (on: boolean) => void;
  /** Copy link / share the one on screen, the way the screen gives it out (a private album's private link) */
  share?: () => void;
  /** the album the viewer was opened from, when there is one */
  albumId?: string;
  /** an item left this list (deleted, removed from the album) */
  drop: (id: string) => void;
}

let screen: ScreenHooks | null = null;
let viewer: ViewerHooks | null = null;

export const currentScreen = (): ScreenHooks | null => screen;
export const currentViewer = (): ViewerHooks | null => viewer;

/** Hand the commands what this screen can do while it is mounted; the newest hooks are always the ones used. */
export function useScreen(hooks: ScreenHooks): void {
  const ref = useRef(hooks);
  ref.current = hooks;
  useEffect(() => {
    const proxy: ScreenHooks = new Proxy({} as ScreenHooks, { get: (_t, k: string) => (ref.current as unknown as Record<string, unknown>)[k] });
    screen = proxy;
    return () => { if (screen === proxy) screen = null; };
  }, []);
}

/** Same for the viewer: `hooks` is null while it is closed. */
export function useViewerHooks(hooks: ViewerHooks | null): void {
  const ref = useRef(hooks);
  ref.current = hooks;
  const open = !!hooks;
  useEffect(() => {
    if (!open) return;
    const proxy: ViewerHooks = new Proxy({} as ViewerHooks, { get: (_t, k: string) => (ref.current as unknown as Record<string, unknown> | null)?.[k] });
    viewer = proxy;
    return () => { if (viewer === proxy) viewer = null; };
  }, [open]);
}

export const CHANGED_EVENT = 'xgallery:changed';
export type ChangeKind = 'media' | 'albums';

/** Something changed on the server through a command: every screen showing it reads again. */
export function galleryChanged(kind: ChangeKind): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: { kind } }));
}

export function useGalleryChanged(fn: (kind: ChangeKind) => void): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const on = (e: Event) => ref.current(((e as CustomEvent).detail?.kind ?? 'media') as ChangeKind);
    window.addEventListener(CHANGED_EVENT, on);
    return () => window.removeEventListener(CHANGED_EVENT, on);
  }, []);
}
