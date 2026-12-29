/**
 * X Gallery's commands, registered once at start (src/main.tsx → installGallery):
 *
 *   - every command of ./words.ts as a runtime action under its own id (console-control@1 `function:<id>`), so a tap,
 *     a menu, the toolbar, REST, MCP and voice all run the same code;
 *   - the context menus: on a photo or video (`xg-media`, payload = its id), an album (`xg-album`, payload = its id),
 *     the screen's empty space (`xg-space`) and the full-screen viewer (`xg-viewer`). Each lists only what works on that
 *     thing for whoever is looking: a visitor gets Open and Share, Remove from album shows only inside an album, Copy
 *     link on an album only while it is public, Move to and Copy to list the other albums as a submenu;
 *   - voice: `xgallery.voice:<words>` (and `window.xgalleryVoice(words)` for Phone Connect's bridge) runs what was said
 *     on the screen in front, through the same actions.
 *
 * A command said or pressed where it cannot work answers in words (a toast) and changes nothing.
 */
import type { AxfRuntime } from '../axf/core';
import type { MenuEntry } from '../axf/core/engines/windows';
import { askYesNo } from '../axf/react';
import { deleteAlbum, listAlbums, listEveryAlbum, removeAlbumItem, type Album } from '../api/albums';
import { favoriteErrorMessage, setFavorite } from '../api/favorites';
import { bulkMedia, deleteMedia, mediaErrorMessage } from '../api/media';
import { setAlbumPrivate } from '../api/share';
import { copyText } from '../lib/clipboard';
import { isHttpError } from '../lib/http';
import { currentLocation, navigate } from '../lib/router';
import { ownerNow } from '../lib/session';
import { resolveView } from '../lib/views';
import {
  CTX, albumOf, currentScreen, currentViewer, forgetAlbum, forgetMedia, galleryChanged, knownAlbums, mediaOf,
  rememberAlbums, setFavoriteFlag, type LiveAlbum,
} from './live';
import { COMMANDS, commandById, findByName, matchVoice } from './words';

export { CTX };
export const VOICE_ACTION = 'xgallery.voice';
export const VOICE_DIALOG = 'xgallery.voice';
const MODULE = 'xgallery';

type Tone = 'info' | 'success' | 'warning' | 'danger';
let rt: AxfRuntime | null = null;
const say = (text: string, tone: Tone = 'info', title = 'X Gallery') => rt?.toast(text, tone, title);
const isOwner = () => ownerNow() === 'owner';
const screenId = () => currentScreen()?.screen ?? resolveView(currentLocation().pathname).id;
const failText = (e: unknown, what: string) => (isHttpError(e) ? `${what}: ${e.message}` : `${what}. Try again.`);

/* ---------------- the album list (submenus, nav, names said) ---------------- */

const asLive = (a: Album): LiveAlbum => ({ id: a.id, title: a.title, private: a.private, link: a.link ?? undefined, cover: a.cover ? { id: a.cover.id } : null });
let albumList: LiveAlbum[] = [];
let albumLoad: Promise<LiveAlbum[]> | null = null;
const albumListeners = new Set<(list: LiveAlbum[]) => void>();

/** Every album the person may see, in the owner's order: read once, again after any change. */
export function loadAlbums(force = false): Promise<LiveAlbum[]> {
  if (albumLoad && !force) return albumLoad;
  albumLoad = (isOwner() ? listEveryAlbum() : listAlbums({ limit: 200, sort: 'manual' }).then((p) => p.items))
    .then((list) => {
      albumList = list.map(asLive);
      rememberAlbums(albumList);
      for (const l of [...albumListeners]) l(albumList);
      return albumList;
    }, () => { albumLoad = null; return albumList; });
  return albumLoad;
}
export const albumsNow = (): LiveAlbum[] => albumList;
export function onAlbums(fn: (list: LiveAlbum[]) => void): () => void {
  albumListeners.add(fn);
  return () => { albumListeners.delete(fn); };
}

function changed(kind: 'media' | 'albums') {
  if (kind === 'albums') void loadAlbums(true);
  galleryChanged(kind);
}

async function albumByWords(words: string): Promise<LiveAlbum | null> {
  const id = words.trim();
  if (albumOf(id)) return albumOf(id)!;
  const list = await loadAlbums();
  return findByName(list.length ? list : knownAlbums(), words, (a) => a.title);
}

/* ---------------- what a command acts on ---------------- */

/** The photo or video: the one right-clicked, else the viewer's, else the item page's. */
function mediaTarget(payload?: string): string {
  return payload || currentViewer()?.current()?.id || currentScreen()?.mediaId || '';
}
/** The album an item is being looked at in (for Move to and Remove from album). */
function fromAlbum(): string {
  return currentViewer()?.albumId || currentScreen()?.albumId || '';
}
function albumTarget(payload?: string): string {
  return payload || currentScreen()?.albumId || '';
}
const nameOf = (id: string) => albumOf(id)?.title ?? 'the album';

function needOwner(what: string): boolean {
  if (isOwner()) return true;
  say(`${what} is for the gallery’s owner. Sign in first.`, 'warning');
  return false;
}
function needMedia(id: string, what: string): boolean {
  if (id) return true;
  say(`${what} works on a photo or video: open one first, or right-click it.`, 'warning');
  return false;
}
function needAlbum(id: string, what: string): boolean {
  if (id) return true;
  say(`${what} works on an album: open one first, or right-click it.`, 'warning');
  return false;
}

/* ---------------- photo or video ---------------- */

function openMedia(id: string) {
  const s = currentScreen();
  if (s?.view && s.screen !== 'media') s.view(id);
  else if (s?.view && s.mediaId === id) s.view();
  else navigate(`/m/${encodeURIComponent(id)}`);
}

async function favoriteMedia(id: string, on: boolean) {
  const v = currentViewer();
  if (v && v.current()?.id === id) { v.favorite(on); return; }
  try {
    await setFavorite('media', id, on);
    setFavoriteFlag(id, on);
    say(on ? 'Added to favorites.' : 'Removed from favorites.', 'success', 'Favorites');
    changed('media');
  } catch (e) {
    say(favoriteErrorMessage(e), 'danger', 'Favorites');
  }
}

async function moveOrCopy(action: 'move' | 'copy', id: string, words: string) {
  const to = await albumByWords(words);
  if (!to) { say(words ? `There is no album called “${words}”.` : 'Say or pick the album it goes to.', 'warning'); return; }
  const from = fromAlbum();
  if (action === 'move' && !from) { say('Move to works inside an album. Copy to adds it to another album.', 'warning'); return; }
  if (action === 'move' && from === to.id) { say(`It is in “${to.title}” already.`, 'info'); return; }
  try {
    const r = await bulkMedia({ action, mediaIds: [id], fromAlbumId: action === 'move' ? from : undefined, toAlbumId: to.id });
    if (!r.done.length) { say(r.skipped[0]?.reason === 'already_in_album' ? `It is in “${to.title}” already.` : 'Nothing changed: it is not there any more.', 'info'); return; }
    if (action === 'move' && currentViewer()?.albumId === from) currentViewer()?.drop(id);
    say(action === 'move' ? `Moved to “${to.title}”.` : `Copied to “${to.title}”.`, 'success');
    changed('media');
    changed('albums');
  } catch (e) {
    say(mediaErrorMessage(e), 'danger');
  }
}

async function removeFromAlbum(id: string) {
  const from = fromAlbum();
  if (!from) { say('Remove from album works on a photo or video inside an album.', 'warning'); return; }
  try {
    await removeAlbumItem(from, id);
    currentViewer()?.drop(id);
    say(`Removed from “${nameOf(from)}”. It is still in the library.`, 'success');
    changed('media');
    changed('albums');
  } catch (e) {
    say(failText(e, 'Could not remove it'), 'danger');
  }
}

async function deleteOne(id: string) {
  const what = mediaOf(id)?.kind === 'video' ? 'video' : 'photo';
  const yes = await askYesNo({
    title: `Delete this ${what}?`,
    message: `The ${what} is deleted from the gallery and from every album it is in. This cannot be undone.`,
    yes: `Delete ${what}`,
    no: 'Keep',
    danger: true,
  });
  if (!yes) return;
  try {
    await deleteMedia(id);
    forgetMedia(id);
    currentViewer()?.drop(id);
    say(`The ${what} is deleted.`, 'success');
    if (currentScreen()?.screen === 'media' && currentScreen()?.mediaId === id) navigate('/library', { replace: true });
    changed('media');
    changed('albums');
  } catch (e) {
    say(mediaErrorMessage(e), 'danger');
  }
}

async function share(url: string, title: string) {
  const nav = navigator as Navigator & { share?: (d: { url: string; title?: string }) => Promise<void> };
  if (nav.share && matchMedia('(pointer: coarse)').matches) {
    try { await nav.share({ url, title }); return; } catch (e) { if ((e as Error)?.name === 'AbortError') return; }
  }
  const ok = await copyText(url);
  say(ok ? 'Link copied.' : `Could not copy. The link is ${url}`, ok ? 'success' : 'warning', 'Share');
}

function shareMedia(id: string) {
  const v = currentViewer();
  if (v && v.current()?.id === id && v.share) { v.share(); return; }
  void share(new URL(`/m/${encodeURIComponent(id)}`, window.location.href).href, mediaOf(id)?.caption || 'X Gallery');
}

/* ---------------- album ---------------- */

function albumAddress(id: string, step = '') {
  navigate(`/albums/${encodeURIComponent(id)}${step ? `?do=${step}` : ''}`);
}

function renameAlbum(id: string) {
  const s = currentScreen();
  if (s?.albumId === id && s.edit) s.edit(); else albumAddress(id, 'edit');
}
function pickCover(id: string) {
  const s = currentScreen();
  if (s?.albumId === id && s.pickCover) s.pickCover(); else albumAddress(id, 'cover');
}

async function setPrivate(id: string, on: boolean) {
  const a = albumOf(id);
  if (a && !!a.private === on) { say(`“${a.title}” is ${on ? 'private' : 'public'} already.`, 'info'); return; }
  try {
    await setAlbumPrivate(id, on);
    rememberAlbums([{ ...(a ?? { id, title: 'The album' }), private: on }]);
    say(on ? `“${nameOf(id)}” is private now: only you and people with its private link see it.` : `“${nameOf(id)}” is public now.`, 'success');
    changed('albums');
  } catch (e) {
    say(failText(e, 'Could not change who sees it'), 'danger');
  }
}

async function copyAlbumLink(id: string) {
  const a = albumOf(id);
  if (a?.private) { say(`“${a.title}” is private. Make it public first, or give out its private link from Privacy and links.`, 'warning'); return; }
  const path = a?.link ? `/${encodeURIComponent(a.link)}` : `/albums/${encodeURIComponent(id)}`;
  const url = new URL(path, window.location.href).href;
  const ok = await copyText(url);
  say(ok ? `Link to “${nameOf(id)}” copied. Anyone with it can open the album.` : `Could not copy. The link is ${url}`, ok ? 'success' : 'warning', 'Copy link');
}

async function removeAlbum(id: string) {
  const title = nameOf(id);
  const yes = await askYesNo({
    title: `Delete the album “${title}”?`,
    message: 'The album goes away. Its photos and videos stay in the library and in any other album.',
    yes: 'Delete album',
    no: 'Keep',
    danger: true,
  });
  if (!yes) return;
  try {
    await deleteAlbum(id);
    forgetAlbum(id);
    say(`“${title}” is deleted. Its photos and videos are still in the library.`, 'success');
    if (currentScreen()?.albumId === id) navigate('/albums', { replace: true });
    changed('albums');
  } catch (e) {
    say(failText(e, 'Could not delete the album'), 'danger');
  }
}

/* ---------------- the action table ---------------- */

type Handler = (args: string[], payload?: string) => void | Promise<void>;
const words = (args: string[]) => args.join(':').trim();

const viewerDo = (what: string, fn: (v: NonNullable<ReturnType<typeof currentViewer>>) => void) => () => {
  const v = currentViewer();
  if (!v) { say(`${what} works in the full-screen viewer. Open a photo or video first.`, 'warning'); return; }
  fn(v);
};

const uploadDo = (what: string, fn: (u: NonNullable<NonNullable<ReturnType<typeof currentScreen>>['upload']>, w: string) => void): Handler => (args) => {
  const u = currentScreen()?.upload;
  if (!u) { say(`${what} works on the upload screen. Say “upload” to open it.`, 'warning'); return; }
  fn(u, words(args));
};

const HANDLERS: Record<string, Handler> = {
  'xgallery.album.open': async (args, payload) => {
    if (payload) { albumAddress(payload); return; }
    const w = words(args);
    const a = await albumByWords(w);
    if (a) albumAddress(a.id); else say(w ? `There is no album called “${w}”.` : 'Say the album’s name.', 'warning');
  },
  'xgallery.album.new': (args) => {
    if (!needOwner('New album')) return;
    const name = words(args);
    const s = currentScreen();
    if (s?.newAlbum) s.newAlbum(name);
    else navigate(`/albums?new=${encodeURIComponent(name || '1')}`);
  },
  'xgallery.select': () => {
    if (!needOwner('Select')) return;
    const s = currentScreen();
    if (s?.select) s.select(); else navigate('/library?select=1');
  },
  'xgallery.select.all': () => { const s = currentScreen(); if (s?.selectAll) s.selectAll(); else say('Select all works in an album or the library.', 'warning'); },
  'xgallery.select.done': () => { const s = currentScreen(); if (s?.selectDone) s.selectDone(); else say('Nothing is being selected.', 'info'); },
  'xgallery.show.all': () => { const s = currentScreen(); if (s?.show) s.show('all'); else say('This screen has no photos and videos tabs.', 'warning'); },
  'xgallery.show.photo': () => { const s = currentScreen(); if (s?.show) s.show('photo'); else say('This screen has no photos and videos tabs.', 'warning'); },
  'xgallery.show.video': () => { const s = currentScreen(); if (s?.show) s.show('video'); else say('This screen has no photos and videos tabs.', 'warning'); },

  'xgallery.media.open': (_a, payload) => { const id = mediaTarget(payload); if (needMedia(id, 'Open')) openMedia(id); },
  'xgallery.media.favorite': (_a, payload) => { const id = mediaTarget(payload); if (needOwner('Favorites') && needMedia(id, 'Add to favorites')) void favoriteMedia(id, true); },
  'xgallery.media.unfavorite': (_a, payload) => { const id = mediaTarget(payload); if (needOwner('Favorites') && needMedia(id, 'Remove from favorites')) void favoriteMedia(id, false); },
  'xgallery.media.move': (args, payload) => { const id = mediaTarget(payload); if (needOwner('Move to') && needMedia(id, 'Move to')) void moveOrCopy('move', id, words(args)); },
  'xgallery.media.copy': (args, payload) => { const id = mediaTarget(payload); if (needOwner('Copy to') && needMedia(id, 'Copy to')) void moveOrCopy('copy', id, words(args)); },
  'xgallery.media.remove': (_a, payload) => { const id = mediaTarget(payload); if (needOwner('Remove from album') && needMedia(id, 'Remove from album')) void removeFromAlbum(id); },
  'xgallery.media.delete': (_a, payload) => { const id = mediaTarget(payload); if (needOwner('Delete') && needMedia(id, 'Delete')) void deleteOne(id); },
  'xgallery.media.share': (_a, payload) => { const id = mediaTarget(payload); if (needMedia(id, 'Share')) shareMedia(id); },

  'xgallery.viewer.next': viewerDo('Next', (v) => v.next()),
  'xgallery.viewer.previous': viewerDo('Previous', (v) => v.previous()),
  'xgallery.viewer.close': viewerDo('Close', (v) => v.close()),
  'xgallery.viewer.play': viewerDo('Play', (v) => { if (!v.play()) say('This one is a photo: there is nothing to play.', 'info'); }),
  'xgallery.viewer.pause': viewerDo('Pause', (v) => { if (!v.pause()) say('Nothing is playing.', 'info'); }),
  'xgallery.viewer.start': () => { const s = currentScreen(); if (s?.view) s.view(); else say('Open an album first: the viewer shows its photos and videos.', 'warning'); },

  'xgallery.album.rename': (_a, payload) => { const id = albumTarget(payload); if (needOwner('Rename') && needAlbum(id, 'Rename')) renameAlbum(id); },
  'xgallery.album.cover': (_a, payload) => { const id = albumTarget(payload); if (needOwner('Pick a cover') && needAlbum(id, 'Pick a cover')) pickCover(id); },
  'xgallery.album.public': (_a, payload) => { const id = albumTarget(payload); if (needOwner('Make public') && needAlbum(id, 'Make public')) void setPrivate(id, false); },
  'xgallery.album.private': (_a, payload) => { const id = albumTarget(payload); if (needOwner('Make private') && needAlbum(id, 'Make private')) void setPrivate(id, true); },
  'xgallery.album.link': (_a, payload) => { const id = albumTarget(payload); if (needAlbum(id, 'Copy link')) void copyAlbumLink(id); },
  'xgallery.album.delete': (_a, payload) => { const id = albumTarget(payload); if (needOwner('Delete album') && needAlbum(id, 'Delete album')) void removeAlbum(id); },

  'xgallery.upload.choose': uploadDo('Choose files', (u) => u.choose()),
  'xgallery.upload.album': uploadDo('Choosing the album', (u, w) => {
    const name = u.album(w);
    if (name === null) say(`There is no album called “${w}”.`, 'warning', 'Upload');
    else say(name ? `Uploads go into “${name}”.` : 'Uploads go into the library only, no album.', 'success', 'Upload');
  }),
  'xgallery.upload.send': uploadDo('Start the upload', (u) => { if (!u.send()) say('Nothing is waiting to go up. Choose files first.', 'info', 'Upload'); }),
  'xgallery.upload.stop': uploadDo('Stop the upload', (u) => { if (!u.stop()) say('Nothing is uploading.', 'info', 'Upload'); }),
  'xgallery.upload.retry': uploadDo('Try again', (u) => { const n = u.retry(); if (!n) say('Nothing failed.', 'info', 'Upload'); }),
  'xgallery.upload.clear': uploadDo('Clear finished', (u) => { const n = u.clear(); if (!n) say('Nothing has finished yet.', 'info', 'Upload'); }),

  'xgallery.voice.help': () => rt?.openDialog(VOICE_DIALOG),
};

const EFFECT: Record<string, 'navigate' | 'read' | 'write' | 'destructive'> = {
  'xgallery.media.delete': 'destructive', 'xgallery.album.delete': 'destructive',
};
const effectOf = (id: string) => EFFECT[id] ?? (/^xgallery\.(media\.(favorite|unfavorite|move|copy|remove)|album\.(public|private|new)|upload\.)/.test(id) ? 'write' : 'navigate');

/* ---------------- context menus ---------------- */

const item = (id: string, opts: { label?: string; action?: string } = {}): MenuEntry => {
  const c = commandById(id)!;
  return { id: `${MODULE}.${id}`, label: opts.label ?? c.label, icon: c.icon, action: opts.action ?? id };
};
const sep = (id: string): MenuEntry => ({ id: `${MODULE}.sep.${id}`, separator: true });
/** Separators only between groups that have something. */
const groups = (...parts: MenuEntry[][]): MenuEntry[] => parts.filter((p) => p.length).flatMap((p, i) => (i ? [sep(String(i)), ...p] : p));

function albumSubmenu(id: 'xgallery.media.move' | 'xgallery.media.copy', skip: ReadonlySet<string>): MenuEntry | null {
  const list = albumsNow().filter((a) => !skip.has(a.id));
  if (!list.length) return null;
  const c = commandById(id)!;
  return { id: `${MODULE}.${id}`, label: c.label, icon: c.icon, items: list.map((a) => ({ id: `${MODULE}.${id}.${a.id}`, label: a.title, icon: a.private ? 'lock' : 'folder', action: `${id}:${a.id}` })) };
}

/** What works on one photo or video, for whoever is looking. */
export function mediaMenu(id: string, inViewer = false): MenuEntry[] {
  if (!id) return [];
  const m = mediaOf(id);
  const owner = isOwner();
  const from = fromAlbum();
  const open = inViewer ? [] : [item('xgallery.media.open')];
  if (!owner) return groups(open, [item('xgallery.media.share')]);
  const inAlbums = new Set([...(m?.albumIds ?? []), ...(from ? [from] : [])]);
  const move = from ? albumSubmenu('xgallery.media.move', new Set([from])) : null;
  const copy = albumSubmenu('xgallery.media.copy', inAlbums);
  return groups(
    [...open, m?.favorite ? item('xgallery.media.unfavorite') : item('xgallery.media.favorite')],
    [...(move ? [move] : []), ...(copy ? [copy] : []), ...(from ? [item('xgallery.media.remove')] : [])],
    [item('xgallery.media.share')],
    [item('xgallery.media.delete')],
  );
}

export function albumMenu(id: string): MenuEntry[] {
  if (!id) return [];
  const a = albumOf(id);
  const open = [item('xgallery.album.open', { label: 'Open' })];
  if (!isOwner()) return groups(open, [item('xgallery.album.link')]);
  return groups(
    open,
    [item('xgallery.album.rename'), item('xgallery.album.cover')],
    [a?.private ? item('xgallery.album.public') : item('xgallery.album.private'), ...(a && !a.private ? [item('xgallery.album.link')] : [])],
    [item('xgallery.album.delete')],
  );
}

export function spaceMenu(): MenuEntry[] {
  const s = currentScreen();
  if (!isOwner()) return groups([item('go.feed'), item('go.albums')], [item('xgallery.voice.help')]);
  return groups(
    [item('go.upload', { label: 'Upload' }), item('xgallery.album.new'), ...(s?.select ? [item('xgallery.select')] : []), ...(s?.view && s.screen === 'album' ? [item('xgallery.viewer.start')] : [])],
    [item('xgallery.voice.help')],
  );
}

export function viewerMenu(): MenuEntry[] {
  const v = currentViewer();
  const cur = v?.current();
  if (!v || !cur) return [];
  const moving = [item('xgallery.viewer.previous'), item('xgallery.viewer.next'), ...(cur.kind === 'video' ? [item(v.playing?.() ? 'xgallery.viewer.pause' : 'xgallery.viewer.play')] : [])];
  return groups(moving, mediaMenu(cur.id, true), [item('xgallery.viewer.close')]);
}

/* ---------------- voice ---------------- */

export interface VoiceAnswer { ok: boolean; command?: string; words?: string; text: string }

/** The words a phrase's `*` caught, as they were said (a new album's name keeps its capitals). */
function asSaid(text: string, folded: string): string {
  const parts = folded.split(' ').filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const m = new RegExp(parts.join('[\\s,.!?;:’\'"“”-]+'), 'i').exec(text);
  return (m?.[0] ?? folded).trim();
}

/** Run what Brett said on the screen in front of him. */
export function voice(text: unknown): VoiceAnswer {
  const screen = screenId();
  const m = matchVoice(text, screen, !!currentViewer());
  if (!m) {
    const t = `Nothing in X Gallery answers to “${String(text ?? '').trim()}”. Say “what can I say” for the list.`;
    say(t, 'warning', 'Voice');
    return { ok: false, text: t };
  }
  // said where it does not work, the handler says so in words (or goes where it can: an album named, a place)
  const c = commandById(m.id)!;
  const caught = m.words ? asSaid(String(text ?? ''), m.words) : '';
  const spec = caught ? `${m.id}:${caught.replace(/:/g, ' ')}` : m.id;
  const ok = !!rt?.dispatch(spec);
  return { ok, command: m.id, words: m.words, text: c.label };
}

/* ---------------- install ---------------- */

export function installGallery(runtime: AxfRuntime): void {
  rt = runtime;
  for (const c of COMMANDS) {
    const h = HANDLERS[c.id];
    if (!h) continue; // go.*, app.settings and help.about are registered by the app and the settings library
    runtime.actions.register(c.id, (args, ctx) => { void h(args, ctx.payload); }, { label: c.label, module: MODULE, effect: effectOf(c.id) });
  }
  runtime.actions.register(VOICE_ACTION, (args) => { voice(words(args)); }, { label: 'Say a command to X Gallery', module: MODULE, params: true, effect: 'write' });

  runtime.contextExtras.set(CTX.media, (_t, payload) => mediaMenu(payload ?? ''));
  runtime.contextExtras.set(CTX.album, (_t, payload) => albumMenu(payload ?? ''));
  runtime.contextExtras.set(CTX.space, () => spaceMenu());
  runtime.contextExtras.set(CTX.viewer, () => viewerMenu());

  if (typeof window !== 'undefined') {
    // Phone Connect's bridge (and the page tests): say something, list what is registered
    const w = window as unknown as { xgalleryVoice?: typeof voice; xgallery?: { voice: typeof voice; actions: () => string[] } };
    w.xgalleryVoice = voice;
    w.xgallery = { voice, actions: () => runtime.actions.list().map((a) => a.id) };
    // a press and hold opens the menu; the finger lifting off must not then follow the album's or photo's link
    window.addEventListener('click', (e) => {
      const t = e.target as Element | null;
      if (!runtime.getState().context || !t?.closest?.('[data-fx-ctx-target^="xg-"]') || t.closest('.fx-ctx')) return;
      e.preventDefault();
      e.stopPropagation();
    }, true);
    window.addEventListener('xgallery:session', () => { albumLoad = null; void loadAlbums(true); });
  }
}
