/**
 * James's photo and video gallery (`view:mcp-gallery`, server/gallery.py): the pictures and videos in his Files, in
 * albums. Photos and Videos are the two galleries (one tab group); each shows his albums (and Unsorted), an album
 * shows its thumbnails, and a tap opens the full-screen viewer (swipe or arrow keys between them; videos play in the
 * page and seek). He makes, renames, reorders and deletes albums, and moves files between them (Select, then Move).
 *
 * Private albums: only his console lists them, and they can't be shared. One with a PIN shows locked (its name only)
 * until the PIN is typed; the unlock lasts half an hour in this tab and is never stored.
 * Media: <img>/<video> can't send the console token, so the page asks the server for a viewer ticket (an hour) and
 * reads the plugin's device route with it; a ticket only reaches a locked album it was unlocked for.
 * Share link (an album, or the photo or video in the viewer): the dialog in share.tsx.
 *
 * Framework controls and engine classes only (Button, TabGroup, TextField, SelectField, Switch, Container, Note; fx-row,
 * fx-stack); tiles are tap cards (`data-fx-row`) laid out in a token-sized grid; everything visual is a token, so it
 * follows every theme, light and dark. Phone first. Every button is a console-control@1 target by itself, every field
 * one this file registers (`setting:mcpgallery.<id>`), every action a command by name (`function:mcpgallery.<x>`).
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { Button, Container, Icon, Note, SelectField, Switch, TabGroup, TextField, useControlTargets, useRuntime, type ControlTargetDef } from '@console/axf/react';
import { EmptyState, LoadingSkeleton } from '@console/emptyState';
import { pluginApi } from '@console/plugins';
import { FILES_VIEW, filesOn, formatBytes } from './hubFiles';
import { SHARES_VIEW, openShare } from './share';

export const GALLERY_VIEW = 'mcp-gallery';
export const GALLERY_TITLE = 'Gallery';
const FOLDER = 'hub-gallery';
const UNSORTED = 'unsorted';
const api = pluginApi(FOLDER, 'Gallery', { tokenHome: 'Home → Console token' });
const say = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

/* ---------- the server ---------- */

export type Kind = 'photo' | 'video';
const KIND_LABELS: Record<Kind, string> = { photo: 'Photos', video: 'Videos' };
export interface MediaRow { name: string; size: number; modified: string; type: string; kind: Kind }
export interface Album { id: string; name: string; private: boolean; hasPin: boolean; locked: boolean; count: number | null; photos: number | null; videos: number | null; cover: string | null; created?: string }
interface Overview { albums: Album[]; unsorted: Album }

// unlock keys for PIN albums: in memory only (a reload locks them again)
const keys = new Map<string, { key: string; until: number }>();
const liveKeys = (): string[] => { const now = Date.now(); for (const [id, k] of keys) if (k.until <= now) keys.delete(id); return [...keys.values()].map((k) => k.key); };
const unlockInit = (init: RequestInit = {}): RequestInit => ({ ...init, headers: { ...(init.headers as Record<string, string> | undefined), 'x-gallery-unlock': liveKeys().join(',') } });
const send = <T,>(path: string, method: string, body?: unknown) => api.call<T>(path, unlockInit({ method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));

export const galleryApi = {
  overview: (kind: Kind) => send<Overview>(`gallery?kind=${kind}`, 'GET'),
  items: (aid: string, kind: Kind) => send<{ album: Album; items: MediaRow[] }>(`gallery/albums/${encodeURIComponent(aid)}/items?kind=${kind}`, 'GET'),
  create: (name: string, priv: boolean, pin: string) => api.post<{ album: Album }>('gallery/albums', { name, private: priv, pin }),
  update: (aid: string, patch: { name?: string; private?: boolean; pin?: string }) => send<{ album: Album }>(`gallery/albums/${aid}`, 'PATCH', patch),
  order: (order: string[]) => api.post<{ order: string[] }>('gallery/albums/order', { order }),
  remove: (aid: string) => send<{ deleted: string; unsorted: number }>(`gallery/albums/${aid}`, 'DELETE'),
  unlock: (aid: string, pin: string) => api.post<{ key: string; expires: string }>(`gallery/albums/${aid}/unlock`, { pin }),
  move: (names: string[], album: string) => send<{ moved: number; albumName: string }>('gallery/move', 'POST', { names, album }),
  ticket: () => send<{ ticket: string; expires: string }>('gallery/ticket', 'POST', {}),
};

/* ---------- the page's store: what shows ---------- */

interface PageState { kind: Kind; album: string; tick: number; viewer: number; selecting: boolean; selected: string[]; making: boolean; renaming: boolean; unlocking: string; locks: number }
let state: PageState = { kind: 'photo', album: '', tick: 0, viewer: -1, selecting: false, selected: [], making: false, renaming: false, unlocking: '', locks: 0 };
const listeners = new Set<() => void>();
const set = (patch: Partial<PageState>) => { state = { ...state, ...patch }; for (const l of listeners) l(); };
export const galleryPage = {
  get: (): PageState => state,
  subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  setKind: (kind: Kind) => set({ kind, viewer: -1, selected: [] }),
  openAlbum: (album: string) => set({ album, viewer: -1, selecting: false, selected: [], renaming: false, unlocking: '' }),
  back: () => set({ album: '', viewer: -1, selecting: false, selected: [], renaming: false }),
  view: (viewer: number) => set({ viewer }),
  refresh: () => set({ tick: state.tick + 1 }),
  select: (selecting: boolean) => set({ selecting, selected: [] }),
  toggle: (name: string) => set({ selected: state.selected.includes(name) ? state.selected.filter((n) => n !== name) : [...state.selected, name] }),
  making: (making: boolean) => set({ making }),
  renaming: (renaming: boolean) => set({ renaming }),
  unlocking: (unlocking: string) => set({ unlocking }),
  unlocked: (aid: string, key: string, expires: string) => { keys.set(aid, { key, until: Date.parse(expires) || Date.now() + 25 * 60_000 }); ticket = null; set({ locks: state.locks + 1, unlocking: '', tick: state.tick + 1 }); },
  lockAll: () => { keys.clear(); ticket = null; set({ locks: state.locks + 1, album: '', viewer: -1, tick: state.tick + 1 }); },
};
const usePage = (): PageState => useSyncExternalStore(galleryPage.subscribe, galleryPage.get);

// the viewer ticket (asked again when it is near its end or the unlocks changed)
let ticket: { t: string; until: number; locks: number } | null = null;
async function mediaTicket(): Promise<string> {
  if (ticket && ticket.until > Date.now() + 60_000 && ticket.locks === state.locks) return ticket.t;
  const r = await galleryApi.ticket();
  ticket = { t: r.ticket, until: Date.parse(r.expires) || Date.now() + 50 * 60_000, locks: state.locks };
  return r.ticket;
}
export const mediaUrl = (t: string, name: string, download = false): string =>
  `/api/plugins/${FOLDER}/device/g/media?${new URLSearchParams({ t, name, ...(download ? { dl: '1' } : {}) }).toString()}`;

function useTicket(): string {
  const p = usePage();
  const [t, setT] = useState('');
  useEffect(() => {
    let live = true;
    mediaTicket().then((x) => { if (live) setT(x); }, () => { if (live) setT(''); });
    const again = window.setInterval(() => { void mediaTicket().then((x) => { if (live) setT(x); }, () => undefined); }, 10 * 60_000);
    return () => { live = false; window.clearInterval(again); };
  }, [p.locks]);
  return t;
}

/* ---------- commands: what buttons, menus, voice and remote callers run ---------- */

let albumsSeen: Album[] = [];
let itemsSeen: MediaRow[] = [];
const albumNamed = (word: string): Album | undefined => {
  const w = word.trim().toLowerCase();
  return albumsSeen.find((a) => a.id === w) ?? albumsSeen.find((a) => a.name.toLowerCase() === w) ?? (w === 'unsorted' ? { id: UNSORTED, name: 'Unsorted', private: false, hasPin: false, locked: false, count: null, photos: null, videos: null, cover: null } : undefined);
};
async function knownAlbums(): Promise<Album[]> {
  if (!albumsSeen.length) { try { albumsSeen = (await galleryApi.overview(state.kind)).albums; } catch { /* the toast below says it */ } }
  return albumsSeen;
}

export async function createAlbum(rt: AxfRuntime, name: string, priv = false, pin = ''): Promise<boolean> {
  try { const { album } = await galleryApi.create(name.trim(), priv, pin); rt.toast(`Album ${album.name} made.`, 'success', GALLERY_TITLE); galleryPage.making(false); galleryPage.refresh(); return true; } catch (e) { rt.toast(say(e, 'The album couldn\'t be made.'), 'danger', GALLERY_TITLE); return false; }
}
export async function updateAlbum(rt: AxfRuntime, aid: string, patch: { name?: string; private?: boolean; pin?: string }, done: string): Promise<boolean> {
  try { await galleryApi.update(aid, patch); rt.toast(done, 'success', GALLERY_TITLE); galleryPage.renaming(false); galleryPage.refresh(); return true; } catch (e) { rt.toast(say(e, 'The album couldn\'t be changed.'), 'danger', GALLERY_TITLE); return false; }
}
export async function deleteAlbum(rt: AxfRuntime, a: Album): Promise<boolean> {
  try { const r = await galleryApi.remove(a.id); keys.delete(a.id); rt.toast(`Album ${a.name} deleted; its ${r.unsorted} file${r.unsorted === 1 ? '' : 's'} are back in Unsorted.`, 'success', GALLERY_TITLE); galleryPage.back(); galleryPage.refresh(); return true; } catch (e) { rt.toast(say(e, 'The album couldn\'t be deleted.'), 'danger', GALLERY_TITLE); return false; }
}
export async function moveAlbum(rt: AxfRuntime, aid: string, by: -1 | 1): Promise<void> {
  const ids = (await knownAlbums()).map((a) => a.id);
  const i = ids.indexOf(aid); const j = i + by;
  if (i < 0 || j < 0 || j >= ids.length) return;
  const moved = ids.splice(i, 1);
  ids.splice(j, 0, ...moved);
  try { await galleryApi.order(ids); galleryPage.refresh(); } catch (e) { rt.toast(say(e, 'The albums couldn\'t be reordered.'), 'danger', GALLERY_TITLE); }
}
export async function unlockAlbum(rt: AxfRuntime, aid: string, pin: string): Promise<boolean> {
  try { const r = await galleryApi.unlock(aid, pin.trim()); galleryPage.unlocked(aid, r.key, r.expires); return true; } catch (e) { rt.toast(say(e, 'The album couldn\'t be opened.'), 'danger', GALLERY_TITLE); return false; }
}
export async function moveFiles(rt: AxfRuntime, names: string[], album: string): Promise<boolean> {
  if (!names.length) { rt.toast('Select the photos or videos to move first.', 'warning', GALLERY_TITLE); return false; }
  try { const r = await galleryApi.move(names, album); rt.toast(`${r.moved} moved to ${r.albumName}.`, 'success', GALLERY_TITLE); galleryPage.select(false); galleryPage.refresh(); return true; } catch (e) { rt.toast(say(e, 'The files couldn\'t be moved.'), 'danger', GALLERY_TITLE); return false; }
}

/** Every action of the gallery by name (`function:mcpgallery.<x>`); names may hold a colon, so parts are joined. */
export function registerGalleryActions(rt: AxfRuntime): void {
  const open = () => rt.navigate(GALLERY_VIEW);
  const withAlbum = async (word: string, fn: (a: Album) => unknown) => {
    await knownAlbums();
    const a = albumNamed(word);
    if (!a) { rt.toast(`No album "${word}".`, 'warning', GALLERY_TITLE); return; }
    await fn(a);
  };
  rt.actions.register('mcpgallery.open', open, { label: 'Open the Gallery', effect: 'navigate' });
  rt.actions.register('mcpgallery.photos', () => { galleryPage.setKind('photo'); open(); }, { label: 'Gallery: show the photos', effect: 'navigate' });
  rt.actions.register('mcpgallery.videos', () => { galleryPage.setKind('video'); open(); }, { label: 'Gallery: show the videos', effect: 'navigate' });
  rt.actions.register('mcpgallery.refresh', () => galleryPage.refresh(), { label: 'Gallery: read it again', effect: 'read' });
  rt.actions.register('mcpgallery.albums', () => { galleryPage.back(); open(); }, { label: 'Gallery: back to the albums', effect: 'navigate' });
  rt.actions.register('mcpgallery.album', ([...p]) => void withAlbum(p.join(':'), (a) => { galleryPage.openAlbum(a.id); open(); }), { label: 'Gallery: open an album (its name)', params: true, effect: 'navigate' });
  rt.actions.register('mcpgallery.new-album', ([...p]) => { const n = p.join(':').trim(); if (n) void createAlbum(rt, n); else { open(); galleryPage.making(true); } }, { label: 'Gallery: make an album (its name; none opens the form)', params: true, effect: 'write' });
  rt.actions.register('mcpgallery.rename-album', ([name = '', ...to]) => {
    if (!to.join(':').trim()) { rt.toast('Give the album\'s name, then its new name.', 'warning', GALLERY_TITLE); return; }
    void withAlbum(name, (a) => updateAlbum(rt, a.id, { name: to.join(':') }, `Album renamed to ${to.join(':')}.`));
  }, { label: 'Gallery: rename an album (its name, then the new name)', params: true, effect: 'write' });
  rt.actions.register('mcpgallery.album-earlier', ([...p]) => void withAlbum(p.join(':'), (a) => moveAlbum(rt, a.id, -1)), { label: 'Gallery: move an album earlier in the list (its name)', params: true, effect: 'write' });
  rt.actions.register('mcpgallery.album-later', ([...p]) => void withAlbum(p.join(':'), (a) => moveAlbum(rt, a.id, 1)), { label: 'Gallery: move an album later in the list (its name)', params: true, effect: 'write' });
  rt.actions.register('mcpgallery.delete-album', ([...p]) => void withAlbum(p.join(':'), (a) => deleteAlbum(rt, a)), { label: 'Gallery: delete an album (its name; its files go back to Unsorted)', params: true, effect: 'destructive' });
  rt.actions.register('mcpgallery.unlock', ([...p]) => void withAlbum(p.join(':'), (a) => { open(); galleryPage.unlocking(a.id); }), { label: 'Gallery: open a locked album (its name; asks for its PIN)', params: true, effect: 'navigate' });
  rt.actions.register('mcpgallery.lock-all', () => galleryPage.lockAll(), { label: 'Gallery: lock every opened private album again', effect: 'write' });
  rt.actions.register('mcpgallery.move', ([name = '', ...to]) => void withAlbum(to.join(':') || 'unsorted', (a) => moveFiles(rt, [name], a.id)), { label: 'Gallery: move a photo or video to an album (its file name, then the album)', params: true, effect: 'write' });
  rt.actions.register('mcpgallery.select', () => { open(); galleryPage.select(!state.selecting); }, { label: 'Gallery: start or stop selecting', effect: 'write' });
  rt.actions.register('mcpgallery.view', ([...p]) => { const i = itemsSeen.findIndex((r) => r.name === p.join(':')); if (i < 0) { rt.toast(`${p.join(':')} isn't in the open album.`, 'warning', GALLERY_TITLE); return; } open(); galleryPage.view(i); }, { label: 'Gallery: show a photo or video full screen (its file name, in the open album)', params: true, effect: 'navigate' });
  rt.actions.register('mcpgallery.next', () => { if (state.viewer >= 0) galleryPage.view((state.viewer + 1) % Math.max(1, itemsSeen.length)); }, { label: 'Gallery: the next photo or video', effect: 'navigate' });
  rt.actions.register('mcpgallery.previous', () => { if (state.viewer >= 0) galleryPage.view((state.viewer - 1 + itemsSeen.length) % Math.max(1, itemsSeen.length)); }, { label: 'Gallery: the previous photo or video', effect: 'navigate' });
  rt.actions.register('mcpgallery.close-viewer', () => galleryPage.view(-1), { label: 'Gallery: close the full-screen viewer', effect: 'navigate' });
  rt.actions.register('mcpgallery.share-album', ([...p]) => void withAlbum(p.join(':'), (a) => openShare(rt, 'album', a.id, a.name)), { label: 'Gallery: make a share link to an album (its name)', params: true, effect: 'navigate' });
  rt.actions.register('mcpgallery.share-file', ([...p]) => { const n = p.join(':'); if (n) openShare(rt, 'file', n, n); }, { label: 'Gallery: make a share link to one photo or video (its file name)', params: true, effect: 'navigate' });
  rt.actions.register('mcpgallery.links', () => rt.navigate(SHARES_VIEW), { label: 'Gallery: every share link', effect: 'navigate' });
}

/* ---------- fields as console-control targets ---------- */

function fieldTarget(id: string, label: string, get: () => unknown, setV: (v: string) => string | void, options?: () => string[]): ControlTargetDef {
  return {
    address: `setting:mcpgallery.${id}`, kind: 'setting', label, detail: `${GALLERY_TITLE} · ${options ? 'Choice' : 'Field'}`, icon: options ? 'list' : 'edit',
    keywords: ['gallery', 'album', 'photos', 'videos', id], can: ['state', 'set', 'focus'],
    get, set: (v) => setV(String(v ?? '').trim()) || undefined,
    state: () => ({ type: options ? 'choice' : 'text', ...(options ? { options: options() } : {}) }),
  };
}

/* ---------- layout (tokens only) ---------- */

const GRID: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(calc(var(--fx-space) * 14), 1fr))', gap: 'var(--fx-dens-gap-md)', listStyle: 'none', margin: 0, padding: 0 };
const TILE: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--fx-dens-gap-sm)', width: '100%', textAlign: 'start' };
const THUMB: CSSProperties = { width: '100%', aspectRatio: '1 / 1', objectFit: 'cover', display: 'block', borderRadius: 'var(--fx-radius-md)', background: 'var(--fx-surface2)' };
const THUMB_EMPTY: CSSProperties = { ...THUMB, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--fx-muted)' };
const PICKED: CSSProperties = { outline: 'calc(var(--fx-border-w) * 2) solid var(--fx-accent)', outlineOffset: 'var(--fx-border-w)' };
const VIEWER: CSSProperties = { position: 'fixed', inset: 0, zIndex: 65, // over the page and its banners, under dialogs (the Share link dialog opens on top)
   display: 'flex', flexDirection: 'column', gap: 'var(--fx-dens-gap-md)', padding: 'var(--fx-dens-gap-xl)', background: 'var(--fx-bg)', touchAction: 'pan-y' };
const STAGE: CSSProperties = { flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' };
const MEDIA: CSSProperties = { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 'var(--fx-radius-md)' };

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'item';
const countText = (a: Album, kind: Kind): string => (a.locked ? 'Locked' : `${kind === 'photo' ? a.photos ?? 0 : a.videos ?? 0} ${kind === 'photo' ? 'photo' : 'video'}${(kind === 'photo' ? a.photos : a.videos) === 1 ? '' : 's'}`);

/* ---------- pieces ---------- */

function Thumb({ t, row, alt }: { t: string; row: { name: string; kind: Kind } | null; alt: string }) {
  if (!row || !t) return <span style={THUMB_EMPTY} aria-hidden="true"><Icon name="grid" /></span>;
  if (row.kind === 'video') return <video style={THUMB} src={`${mediaUrl(t, row.name)}#t=0.5`} preload="metadata" muted playsInline aria-label={alt} />;
  return <img style={THUMB} src={mediaUrl(t, row.name)} alt={alt} loading="lazy" decoding="async" />;
}

function AlbumTile({ a, t, kind }: { a: Album; t: string; kind: Kind }) {
  const coverKind: Kind = a.cover && /\.(mp4|m4v|webm|mov|ogv|mkv)$/i.test(a.cover) ? 'video' : 'photo';
  return (
    <li data-axf-target={`row:mcpgallery/album-${a.id}`}>
      <button type="button" data-fx-row style={TILE} aria-label={`${a.name}: ${countText(a, kind)}${a.private ? ', private' : ''}`}
        onClick={() => (a.locked ? galleryPage.unlocking(a.id) : galleryPage.openAlbum(a.id))}>
        {a.locked ? <span style={THUMB_EMPTY} aria-hidden="true"><Icon name="lock" /></span> : <Thumb t={t} row={a.cover ? { name: a.cover, kind: coverKind } : null} alt="" />}
        <span className="fx-row fx-row--tight">{a.private && <Icon name="lock" />}<strong className="fx-small">{a.name}</strong></span>
        <span className="fx-small fx-muted">{countText(a, kind)}</span>
      </button>
    </li>
  );
}

function UnlockForm({ a }: { a: Album }) {
  const rt = useRuntime();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  useControlTargets([fieldTarget('pin', `PIN for ${a.name}`, () => (pin ? 'typed' : ''), (v) => setPin(v))], `pin:${a.id}`);
  const go = async () => { setBusy(true); if (await unlockAlbum(rt, a.id, pin)) galleryPage.openAlbum(a.id); setBusy(false); setPin(''); };
  return (
    <Container title={`Open ${a.name}`} icon="lock">
      <div className="fx-stack">
        <p className="fx-small fx-muted">This private album is locked. Type its PIN to open it here for half an hour.</p>
        <TextField label="PIN" type="password" value={pin} onChange={setPin} autoFocus disabled={busy} />
        <div className="fx-row fx-row--wrap">
          <Button tone="primary" icon="key" id="mcpgallery-unlock-go" busy={busy} disabled={pin.trim().length < 4} onClick={() => void go()}>Open</Button>
          <Button icon="x" id="mcpgallery-unlock-cancel" onClick={() => galleryPage.unlocking('')}>Cancel</Button>
        </div>
      </div>
    </Container>
  );
}

function NewAlbumForm() {
  const rt = useRuntime();
  const [name, setName] = useState('');
  const [priv, setPriv] = useState(false);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  useControlTargets([
    fieldTarget('new-name', 'New album name', () => name, (v) => setName(v)),
    fieldTarget('new-private', 'New album is private', () => priv, (v) => setPriv(v === 'true' || v === 'on' || v === 'yes')),
    fieldTarget('new-pin', 'New album PIN', () => (pin ? 'set' : ''), (v) => { if (v && !/^\d{4,12}$/.test(v)) return 'A PIN is 4 to 12 digits'; setPin(v); }),
  ], 'new-album');
  const valid = !!name.trim() && (!pin || /^\d{4,12}$/.test(pin));
  const go = async () => { setBusy(true); await createAlbum(rt, name, priv, priv ? pin : ''); setBusy(false); };
  return (
    <Container title="New album" icon="plus">
      <div className="fx-stack">
        <TextField label="Album name" value={name} onChange={setName} autoFocus disabled={busy} />
        <Switch label="Private" checked={priv} onChange={setPriv} hint="Only you see it, and it can't be shared." />
        {priv && <TextField label="PIN (optional)" type="password" value={pin} onChange={setPin} hint="4 to 12 digits. With a PIN the album stays locked, even here, until the PIN is typed." />}
        <div className="fx-row fx-row--wrap">
          <Button tone="primary" icon="check" id="mcpgallery-new-save" busy={busy} disabled={!valid} onClick={() => void go()}>Make the album</Button>
          <Button icon="x" id="mcpgallery-new-cancel" onClick={() => galleryPage.making(false)}>Cancel</Button>
        </div>
      </div>
    </Container>
  );
}

function AlbumSettings({ a }: { a: Album }) {
  const rt = useRuntime();
  const p = usePage();
  const [name, setName] = useState(a.name);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setName(a.name); }, [a.name, p.renaming]);
  useControlTargets(p.renaming ? [
    fieldTarget('album-name', `Name of ${a.name}`, () => name, (v) => setName(v)),
    fieldTarget('album-pin', `PIN of ${a.name}`, () => (pin ? 'set' : ''), (v) => { if (v && !/^\d{4,12}$/.test(v)) return 'A PIN is 4 to 12 digits'; setPin(v); }),
  ] : [], `album:${a.id}:${p.renaming}`);
  if (!p.renaming) return null;
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); await fn(); setBusy(false); };
  return (
    <Container title={`Album ${a.name}`} icon="edit">
      <div className="fx-stack">
        <TextField label="Album name" value={name} onChange={setName} disabled={busy} />
        <div className="fx-row fx-row--wrap">
          <Button size="sm" tone="primary" icon="check" id="mcpgallery-rename-save" busy={busy} disabled={!name.trim() || name.trim() === a.name} onClick={() => void run(() => updateAlbum(rt, a.id, { name }, `Album renamed to ${name.trim()}.`))}>Save name</Button>
          <Button size="sm" icon="chevron-up" id="mcpgallery-album-earlier" onClick={() => void moveAlbum(rt, a.id, -1)}>Earlier in the list</Button>
          <Button size="sm" icon="chevron-down" id="mcpgallery-album-later" onClick={() => void moveAlbum(rt, a.id, 1)}>Later in the list</Button>
        </div>
        <Switch label="Private" checked={a.private} disabled={busy} onChange={(v) => void run(() => updateAlbum(rt, a.id, { private: v }, v ? `${a.name} is private: its share links stop working.` : `${a.name} isn't private any more.`))}
          hint="Only you see a private album, and it can't be shared. Turning it private stops every link to it at once." />
        {a.private && (
          <div className="fx-stack fx-stack--xs">
            <TextField label={a.hasPin ? 'New PIN' : 'PIN'} type="password" value={pin} onChange={setPin} disabled={busy} hint="4 to 12 digits: the album stays locked until it is typed." />
            <div className="fx-row fx-row--wrap">
              <Button size="sm" icon="key" id="mcpgallery-pin-save" busy={busy} disabled={!/^\d{4,12}$/.test(pin)} onClick={() => void run(async () => { if (await updateAlbum(rt, a.id, { pin }, 'PIN set.')) setPin(''); })}>{a.hasPin ? 'Change the PIN' : 'Set a PIN'}</Button>
              {a.hasPin && <Button size="sm" tone="quiet" icon="x" id="mcpgallery-pin-clear" busy={busy} confirm={`Remove the PIN from ${a.name}? It stays private.`} onClick={() => void run(() => updateAlbum(rt, a.id, { pin: '' }, 'PIN removed.'))}>Remove the PIN</Button>}
            </div>
          </div>
        )}
        <div className="fx-row fx-row--wrap">
          <Button size="sm" tone="danger" icon="trash" id="mcpgallery-album-delete" confirm={`Delete the album ${a.name}? Its photos and videos stay in Files and go back to Unsorted.`} onClick={() => void deleteAlbum(rt, a)}>Delete the album</Button>
          <Button size="sm" icon="x" id="mcpgallery-album-settings-close" onClick={() => galleryPage.renaming(false)}>Close</Button>
        </div>
      </div>
    </Container>
  );
}

/* ---------- the full-screen viewer ---------- */

function Viewer({ items, t, album }: { items: MediaRow[]; t: string; album: Album }) {
  const rt = useRuntime();
  const p = usePage();
  const box = useRef<HTMLDivElement | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const i = Math.min(p.viewer, items.length - 1);
  const row = items[i];
  const go = useCallback((by: number) => galleryPage.view((i + by + items.length) % items.length), [i, items.length]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'ArrowRight') go(1); else if (e.key === 'ArrowLeft') go(-1); else if (e.key === 'Escape') galleryPage.view(-1); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [go]);
  useEffect(() => () => { if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined); }, []);
  if (!row) return null;
  const down = (e: ReactPointerEvent) => { start.current = { x: e.clientX, y: e.clientY }; };
  const up = (e: ReactPointerEvent) => {
    const s = start.current; start.current = null;
    if (!s || !box.current) return;
    const dx = e.clientX - s.x; const dy = e.clientY - s.y;
    if (Math.abs(dx) > box.current.clientWidth / 8 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1); // a swipe
  };
  const full = () => { const el = box.current; if (!el) return; if (document.fullscreenElement) void document.exitFullscreen(); else void el.requestFullscreen?.().catch(() => undefined); };
  return (
    <div ref={box} style={VIEWER} role="dialog" aria-modal="true" aria-label={`${row.name}, ${i + 1} of ${items.length}`} data-axf-target="panel:mcpgallery.viewer">
      <div className="fx-row fx-row--between fx-row--wrap">
        <span className="fx-small"><strong>{row.name}</strong> · {i + 1} of {items.length} · {formatBytes(row.size)}</span>
        <div className="fx-row fx-row--tight fx-row--wrap">
          {!album.private && <Button size="sm" icon="external" id="mcpgallery-viewer-share" onClick={() => openShare(rt, 'file', row.name, row.name)}>Share link</Button>}
          <Button size="sm" icon="download" id="mcpgallery-viewer-download" onClick={() => { window.location.href = mediaUrl(t, row.name, true); }}>Download</Button>
          <Button size="sm" icon="maximize" id="mcpgallery-viewer-full" onClick={full}>Full screen</Button>
          <Button size="sm" tone="primary" icon="x" id="mcpgallery-viewer-close" onClick={() => galleryPage.view(-1)}>Close</Button>
        </div>
      </div>
      <div style={STAGE} onPointerDown={down} onPointerUp={up}>
        {row.kind === 'video'
          ? <video key={row.name} style={MEDIA} src={mediaUrl(t, row.name)} controls autoPlay playsInline preload="metadata" aria-label={row.name} />
          : <img key={row.name} style={MEDIA} src={mediaUrl(t, row.name)} alt={row.name} draggable={false} />}
      </div>
      {items.length > 1 && (
        <div className="fx-row fx-row--between">
          <Button icon="chevron-left" id="mcpgallery-viewer-previous" onClick={() => go(-1)}>Previous</Button>
          <Button icon="chevron-right" id="mcpgallery-viewer-next" onClick={() => go(1)}>Next</Button>
        </div>
      )}
    </div>
  );
}

/* ---------- one album ---------- */

function AlbumView({ aid, albums, t }: { aid: string; albums: Album[]; t: string }) {
  const rt = useRuntime();
  const p = usePage();
  const [data, setData] = useState<{ album: Album; items: MediaRow[] } | null>(null);
  const [error, setError] = useState('');
  const [to, setTo] = useState('');
  useEffect(() => {
    let live = true;
    setData(null); setError('');
    galleryApi.items(aid, p.kind).then((d) => { if (!live) return; setData(d); itemsSeen = d.items; }, (e: unknown) => { if (live) setError(say(e, 'The album couldn\'t be read.')); });
    return () => { live = false; };
  }, [aid, p.kind, p.tick, p.locks]);
  const targets = albums.filter((a) => a.id !== aid && !a.locked);
  const options = [...(aid !== UNSORTED ? [{ value: UNSORTED, label: 'Unsorted' }] : []), ...targets.map((a) => ({ value: a.id, label: a.private ? `${a.name} (private)` : a.name }))];
  useControlTargets(p.selecting ? [fieldTarget('move-to', 'Move to album', () => to, (v) => { const a = albumNamed(v); if (!a) return 'No such album'; setTo(a.id); }, () => options.map((o) => o.label))] : [], `move:${aid}:${p.selecting}:${options.length}`);
  const album = data?.album;
  const isReal = aid !== UNSORTED && !!album;
  return (
    <div className="fx-stack fx-stack--lg">
      <Container title={album?.name ?? 'Album'} icon={album?.private ? 'lock' : 'grid'} actions={(
        <div className="fx-row fx-row--tight fx-row--wrap">
          <Button size="sm" icon="arrow-left" id="mcpgallery-back" onClick={() => galleryPage.back()}>Albums</Button>
          {data && data.items.length > 0 && <Button size="sm" icon="check" id="mcpgallery-select" onClick={() => galleryPage.select(!p.selecting)}>{p.selecting ? 'Stop selecting' : 'Select'}</Button>}
          {isReal && !album.private && <Button size="sm" icon="external" id="mcpgallery-share-album" onClick={() => openShare(rt, 'album', album.id, album.name)}>Share link</Button>}
          {isReal && <Button size="sm" icon="edit" id="mcpgallery-album-settings" onClick={() => galleryPage.renaming(!p.renaming)}>Album settings</Button>}
        </div>
      )}>
        <div className="fx-stack">
          {error && <Note tone="danger">{error}</Note>}
          {album?.private && <p className="fx-small fx-muted">Private: only you see this album, and it can't be shared.</p>}
          {p.selecting && (
            <div className="fx-row fx-row--wrap">
              <span className="fx-small">{p.selected.length} selected</span>
              <SelectField label="Move to" value={to} options={[{ value: '', label: 'Choose an album' }, ...options]} onChange={setTo} />
              <Button size="sm" tone="primary" icon="move" id="mcpgallery-move" disabled={!to || !p.selected.length} onClick={() => void moveFiles(rt, p.selected, to)}>Move</Button>
              {p.selected.length === 1 && !album?.private && <Button size="sm" icon="external" id="mcpgallery-share-selected" onClick={() => { const n = p.selected[0] ?? ''; openShare(rt, 'file', n, n); }}>Share link</Button>}
            </div>
          )}
          {!data && !error && <LoadingSkeleton rows={2} label="Loading the album" />}
          {data && data.items.length === 0 && <EmptyState icon="grid">{`No ${p.kind === 'photo' ? 'photos' : 'videos'} here yet.`} {aid === UNSORTED ? 'Upload them on the Files page.' : 'Move some in from Unsorted or another album (Select, then Move).'}</EmptyState>}
          {data && data.items.length > 0 && (
            <ul style={GRID}>
              {data.items.map((r, idx) => {
                const picked = p.selected.includes(r.name);
                return (
                  <li key={r.name} data-axf-target={`row:mcpgallery/${slug(r.name)}`}>
                    <button type="button" data-fx-row style={{ ...TILE, ...(picked ? PICKED : {}) }} aria-pressed={p.selecting ? picked : undefined}
                      aria-label={p.selecting ? `${picked ? 'Unselect' : 'Select'} ${r.name}` : `Show ${r.name}`}
                      onClick={() => (p.selecting ? galleryPage.toggle(r.name) : galleryPage.view(idx))}>
                      <Thumb t={t} row={r} alt={r.name} />
                      <span className="fx-row fx-row--tight">{r.kind === 'video' && <Icon name="play" />}<span className="fx-small" style={{ overflowWrap: 'anywhere' }}>{r.name}</span></span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Container>
      {isReal && <AlbumSettings a={album} />}
      {data && p.viewer >= 0 && t && <Viewer items={data.items} t={t} album={data.album} />}
    </div>
  );
}

/* ---------- the page ---------- */

export function GalleryPage() {
  const rt = useRuntime();
  const p = usePage();
  const t = useTicket();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    galleryApi.overview(p.kind).then((d) => { if (!live) return; setData(d); albumsSeen = d.albums; setError(''); }, (e: unknown) => { if (live) setError(say(e, 'The gallery couldn\'t be read.')); });
    return () => { live = false; };
  }, [p.kind, p.tick, p.locks]);
  const albums = data?.albums ?? [];
  const unlocking = albums.find((a) => a.id === p.unlocking);
  const anyUnlocked = albums.some((a) => a.private && a.hasPin && !a.locked);
  return (
    <div className="fx-stack fx-stack--lg" data-axf-target="panel:mcpgallery.page">
      <TabGroup<Kind> id="mcp-gallery.kind" label="Gallery" value={p.kind} onChange={(k) => galleryPage.setKind(k)}
        tabs={(['photo', 'video'] as Kind[]).map((k) => ({ value: k, label: KIND_LABELS[k], icon: k === 'photo' ? 'eye' : 'play' }))} />
      {error && <Note tone="danger">{error}</Note>}
      {unlocking && <UnlockForm a={unlocking} />}
      {p.album ? (
        <AlbumView aid={p.album} albums={albums} t={t} />
      ) : (
        <>
          {p.making && <NewAlbumForm />}
          <Container title={`${KIND_LABELS[p.kind]}: albums`} icon="grid" actions={(
            <div className="fx-row fx-row--tight fx-row--wrap">
              <Button size="sm" tone="primary" icon="plus" id="mcpgallery-new" onClick={() => galleryPage.making(!p.making)}>New album</Button>
              {anyUnlocked && <Button size="sm" icon="lock" id="mcpgallery-lock-all" onClick={() => galleryPage.lockAll()}>Lock again</Button>}
              <Button size="sm" icon="external" id="mcpgallery-links" onClick={() => rt.navigate(SHARES_VIEW)}>Share links</Button>
              <Button size="sm" icon="refresh" id="mcpgallery-refresh" onClick={() => galleryPage.refresh()}>Refresh</Button>
            </div>
          )}>
            <div className="fx-stack">
              {!data && !error && <LoadingSkeleton rows={2} label="Loading the gallery" />}
              {data && albums.length === 0 && (data.unsorted.count ?? 0) === 0 && (
                <EmptyState icon="grid">{`No ${p.kind === 'photo' ? 'photos' : 'videos'} yet. Upload them on the Files page, then sort them into albums here.`}</EmptyState>
              )}
              {data && (albums.length > 0 || (data.unsorted.count ?? 0) > 0) && (
                <ul style={GRID}>
                  {albums.map((a) => <AlbumTile key={a.id} a={a} t={t} kind={p.kind} />)}
                  {(data.unsorted.count ?? 0) > 0 && <AlbumTile a={{ ...data.unsorted, private: false, hasPin: false, locked: false }} t={t} kind={p.kind} />}
                </ul>
              )}
              <div className="fx-row fx-row--wrap">
                {filesOn(rt) && <Button size="sm" icon="upload" id="mcpgallery-upload" onClick={() => rt.dispatch('mcpfiles.upload')}>Upload photos and videos</Button>}
                {filesOn(rt) && <Button size="sm" icon="folder" id="mcpgallery-files" onClick={() => rt.navigate(FILES_VIEW)}>Files</Button>}
              </div>
            </div>
          </Container>
        </>
      )}
    </div>
  );
}
