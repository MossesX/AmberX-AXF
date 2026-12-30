/**
 * One album (/albums/:id): its title, what it holds, and its items in album order. All / Photos / Videos is the
 * framework TabGroup (settings id `xgallery.album.kind`, tab-group asset `xg-album-kind`), so the row is restyled,
 * moved or folded from its own right-click settings like every other tab row.
 *
 * The owner also gets: Add from library (pick media not yet in the album), per-item Move earlier / Move later
 * (album order, on the All tab), Set as cover and Remove from album, Edit (title, description), Delete album, and
 * the public link (../components/AlbumLinkCard: shown on a public album only, edit it, copy it with one tap), and
 * Privacy, which lazily opens ../components/AlbumPrivacyDialog when that component is part of the app (and is not
 * offered when it is not), and Favorite, which marks the whole album as one of the owner's favorites.
 *
 * Select several: Select on the album's bar, a press and hold on a tile (phone), its tick box or Shift + click (computer).
 * The selection bar then moves, copies (to an album picked from the framework's drop-down), removes from this album or
 * deletes them together (delete asks first). Upload opens the upload screen with this album already chosen.
 *
 * A tap on a photo or video opens the full-screen viewer (../components/GalleryViewer) over the album, at that item,
 * with every loaded item of the current tab in album order. Copy link in the viewer gives out the album's private
 * link when the album is private (it is made when there is none), else the item's own page.
 *
 * Right-click (or the item's More in the viewer) on a photo or video, or on the screen's empty space, opens a menu of
 * only what works there (src/gallery/commands.ts); every action is also a command said by voice ("pick a cover",
 * "rename the album", "make it public"). `?do=edit` opens Edit and `?do=cover` the cover picker, so the menus and
 * voice reach them from any screen.
 *
 * Layout only below: every colour, size, gap and radius is a theme token; controls are the framework's.
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type FormEvent, type MouseEvent } from 'react';
import { Button, Container, Icon, IconButton, Note, TabGroup, TextField, askYesNo, type TabDef } from '../axf/react';
import {
  addAlbumItems, countLine, deleteAlbum, formatDuration, getAlbum, listAlbumItems, listAllAlbumItems, listLibraryMedia,
  patchAlbum, removeAlbumItem, reorderAlbumItems, stillOf, useIsOwner, type Album, type AlbumKind, type AlbumMedia,
} from '../api/albums';
import { favoriteErrorMessage, setFavorite } from '../api/favorites';
import { makeShareLink } from '../api/share';
import { currentShare } from '../api/social';
import { AlbumLinkCard } from '../components/AlbumLinkCard';
import { useGalleryViewer, type CopyLink, type GalleryMedia } from '../components/GalleryViewer';
import { SELECTION_CSS, SelectTick, SelectionBar, useSelection, type Selection } from '../components/Selection';
import { isHttpError } from '../lib/http';
import { navigate, useLocation } from '../lib/router';
import { CTX, rememberAlbums, rememberMedia, useGalleryChanged, useScreen } from '../gallery/live';
import type { ViewProps } from '../lib/views';

export const path = '/albums/:id';
export const title = 'Album';
export const icon = 'folder';

/* ---------------- the privacy dialog, when the app has it ---------------- */

/** What the album screen hands the privacy dialog. */
export interface AlbumPrivacyDialogProps {
  albumId: string;
  album: Album;
  open: boolean;
  onClose: () => void;
  /** privacy, password or links changed: the screen reads the album again */
  onChanged?: () => void;
}

type PrivacyModule = { default?: ComponentType<AlbumPrivacyDialogProps>; AlbumPrivacyDialog?: ComponentType<AlbumPrivacyDialogProps> };
// A lazy glob: an absent file is simply no entry, so the app builds and runs without the component.
const privacyLoader = Object.values(import.meta.glob<PrivacyModule>('../components/AlbumPrivacyDialog.tsx'))[0];
const PrivacyDialog = privacyLoader
  ? lazy(async () => {
      const mod = await privacyLoader();
      const C = mod.default ?? mod.AlbumPrivacyDialog;
      if (!C) throw new Error('AlbumPrivacyDialog exports no component');
      return { default: C };
    })
  : null;

/* ---------------- styles: layout only, tokens only ---------------- */

const CSS = `
.xg-album { display: flex; flex-direction: column; gap: var(--fx-dens-gap-lg); padding: var(--fx-dens-gap-lg); min-width: 0; }
.xg-album__head { display: flex; flex-direction: column; gap: var(--fx-dens-gap-sm); }
.xg-album__bar { display: flex; align-items: center; flex-wrap: wrap; gap: var(--fx-dens-gap-sm); }
.xg-album__bar--split { justify-content: space-between; }
.xg-album__titles { display: flex; align-items: baseline; flex-wrap: wrap; gap: var(--fx-dens-gap-xs) var(--fx-dens-gap-md); min-width: 0; }
.xg-album__title { margin: 0; font-family: var(--fx-font-display); font-size: var(--fx-type-scale-2xl); color: var(--fx-text); overflow-wrap: anywhere; }
.xg-album__sub { display: inline-flex; align-items: center; gap: var(--fx-dens-gap-xs); margin: 0; font-size: var(--fx-type-scale-sm); color: var(--fx-muted); }
.xg-album__desc { margin: 0; max-width: 70ch; font-size: var(--fx-type-scale-sm); color: var(--fx-text); white-space: pre-wrap; overflow-wrap: anywhere; }
.xg-album__form { display: flex; flex-direction: column; gap: var(--fx-dens-gap-md); }
.xg-album__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(calc(var(--fx-row-h) * 5), 1fr));
  gap: var(--fx-dens-gap-sm);
  margin: 0;
  padding: 0;
  list-style: none;
}
.xg-album__cell { position: relative; min-width: 0; }
.xg-album__tile, .xg-album__pick {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 1;
  overflow: hidden;
  border-radius: var(--fx-radius-sm);
  background: var(--fx-surface2);
}
.xg-album__tile:focus-visible, .xg-album__pick:focus-visible { outline: calc(var(--fx-border-w) * 2) solid var(--fx-focus); outline-offset: var(--fx-border-w); }
.xg-album__img { display: block; width: 100%; height: 100%; object-fit: cover; transition: transform var(--fx-motion) var(--fx-ease); }
.xg-album__tile:hover .xg-album__img { transform: scale(1.04); }
.xg-album__chip {
  position: absolute;
  display: inline-flex;
  align-items: center;
  gap: var(--fx-dens-gap-2xs);
  padding: var(--fx-dens-gap-2xs) var(--fx-dens-gap-xs);
  border-radius: var(--fx-radius-sm);
  font-size: var(--fx-type-scale-xs);
  font-variant-numeric: tabular-nums;
  color: var(--fx-text);
  background: color-mix(in srgb, var(--fx-bg) calc(var(--fx-opacity-glass) * 100%), transparent);
  backdrop-filter: blur(var(--fx-blur));
  pointer-events: none;
}
.xg-album__chip--dur { right: var(--fx-dens-gap-xs); bottom: var(--fx-dens-gap-xs); }
.xg-album__chip--cover { left: var(--fx-dens-gap-xs); top: var(--fx-dens-gap-xs); }
.xg-album__chip--pick { right: var(--fx-dens-gap-xs); top: var(--fx-dens-gap-xs); }
.xg-album__tools {
  position: absolute;
  left: var(--fx-dens-gap-xs);
  right: var(--fx-dens-gap-xs);
  bottom: var(--fx-dens-gap-xs);
  display: flex;
  justify-content: center;
  flex-wrap: wrap;
  gap: var(--fx-dens-gap-2xs);
  padding: var(--fx-dens-gap-2xs);
  border-radius: var(--fx-radius-sm);
  background: color-mix(in srgb, var(--fx-bg) calc(var(--fx-opacity-glass) * 100%), transparent);
  backdrop-filter: blur(var(--fx-blur));
  opacity: 0;
  transition: opacity var(--fx-motion) var(--fx-ease);
}
.xg-album__cell:hover .xg-album__tools, .xg-album__cell:focus-within .xg-album__tools { opacity: 1; }
.xg-album__cell:hover .xg-album__chip--dur, .xg-album__cell:focus-within .xg-album__chip--dur { opacity: 0; }
.xg-album__pick[aria-pressed='true'] { outline: calc(var(--fx-border-w) * 2) solid var(--fx-accent); outline-offset: calc(var(--fx-border-w) * -2); }
.xg-album__pick[aria-pressed='true'] .xg-album__img { transform: scale(0.92); }
.xg-album__picker { display: flex; flex-direction: column; gap: var(--fx-dens-gap-md); }
.xg-album__empty { margin: 0; padding: var(--fx-dens-gap-xl); text-align: center; color: var(--fx-muted); }
.xg-album__more { display: flex; justify-content: center; }
:where([data-fx-narrow]) .xg-album { padding: var(--fx-dens-gap-sm); gap: var(--fx-dens-gap-md); }
:where([data-fx-narrow]) .xg-album__title { font-size: var(--fx-type-scale-lg); }
:where([data-fx-narrow]) .xg-album__grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--fx-dens-gap-2xs); }
:where([data-fx-narrow]) .xg-album__tools { position: static; opacity: 1; background: transparent; backdrop-filter: none; }
:where([data-fx-narrow]) .xg-album__cell:hover .xg-album__chip--dur { opacity: 1; }
`;

/* ---------------- tiles ---------------- */

function Still({ m }: { m: AlbumMedia }) {
  const src = stillOf(m);
  return src ? <img className="xg-album__img" src={src} alt="" loading="lazy" /> : null;
}

function DurationChip({ m }: { m: AlbumMedia }) {
  if (m.kind !== 'video') return null;
  return (
    <span className="xg-album__chip xg-album__chip--dur">
      <Icon name="play" size={10} />
      {m.duration ? formatDuration(m.duration) : 'Video'}
    </span>
  );
}

const describe = (m: AlbumMedia) => `${m.kind === 'video' ? 'Video' : 'Photo'}${m.caption ? `: ${m.caption}` : ''}`;

interface ItemTools {
  canMove: boolean;
  first: boolean;
  last: boolean;
  isCover: boolean;
  busy: boolean;
  onMove: (delta: -1 | 1) => void;
  onCover: () => void;
  onRemove: () => void;
}

function Tile({ m, isCover, tools, onOpen, sel, index }: { m: AlbumMedia; isCover: boolean; tools?: ItemTools; onOpen?: (e: MouseEvent) => void; sel?: Selection; index: number }) {
  const moveHint = tools && !tools.canMove ? ' (on the All tab)' : '';
  const press = sel ? sel.pressProps(index) : null;
  return (
    <li {...(press ?? {})} className={`xg-album__cell${press ? ` ${press.className}` : ''}`}>
      {sel && <SelectTick sel={sel} index={index} id={m.id} label={describe(m)} />}
      <a className="xg-album__tile" href={`/m/${encodeURIComponent(m.id)}`} data-kind={m.kind} data-fx-ctx-target={CTX.media} data-fx-ctx-payload={m.id} title={m.caption || undefined} aria-label={describe(m)} onClick={onOpen}>
        <Still m={m} />
        <DurationChip m={m} />
        {isCover && <span className="xg-album__chip xg-album__chip--cover"><Icon name="star" size={10} />Cover</span>}
      </a>
      {tools && !sel?.active && (
        <div className="xg-album__tools" role="toolbar" aria-label="Item tools" data-axf-toolbar="xgallery.album.item">
          <IconButton icon="arrow-left" label={`Move earlier${moveHint}`} disabled={tools.busy || !tools.canMove || tools.first} onClick={() => tools.onMove(-1)} />
          <IconButton icon="arrow-right" label={`Move later${moveHint}`} disabled={tools.busy || !tools.canMove || tools.last} onClick={() => tools.onMove(1)} />
          <IconButton icon="star" label={tools.isCover ? 'This is the cover' : 'Set as cover'} disabled={tools.busy || tools.isCover} onClick={tools.onCover} />
          <IconButton icon="x" label="Remove from album" disabled={tools.busy} onClick={tools.onRemove} />
        </div>
      )}
    </li>
  );
}

/* ---------------- owner: add from the library ---------------- */

function LibraryPicker({ albumId, kind, inAlbum, onAdded, onClose }: {
  albumId: string;
  kind: AlbumKind;
  inAlbum: ReadonlySet<string>;
  onAdded: (added: number, already: number, hiddenPosts: number) => void;
  onClose: () => void;
}) {
  const [media, setMedia] = useState<AlbumMedia[]>([]);
  const [next, setNext] = useState('');
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [more, setMore] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async (after = '') => {
    if (after) setMore(true); else setState('loading');
    try {
      const page = await listLibraryMedia({ kind, limit: 60, after });
      setMedia((list) => (after ? [...list, ...page.items.filter((m) => !list.some((x) => x.id === m.id))] : page.items));
      setNext(page.next);
      setState('ready');
    } catch {
      setState('error');
    } finally {
      setMore(false);
    }
  }, [kind]);

  useEffect(() => { void load(); }, [load]);

  const choices = useMemo(
    () => media.filter((m) => (m.status ?? 'ready') === 'ready' && !inAlbum.has(m.id) && !(m.albumIds ?? []).includes(albumId)),
    [media, inAlbum, albumId],
  );

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const add = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await addAlbumItems(albumId, picked);
      onAdded(r.added, r.already, r.hiddenPosts);
    } catch (err) {
      setBusy(false);
      setError(isHttpError(err) ? err.message : 'Could not add to the album. Try again.');
    }
  };

  return (
    <Container title="Add from library" icon="plus">
      <div className="xg-album__picker">
        {state === 'loading' && <p className="xg-album__empty" role="status" aria-live="polite">Loading the library…</p>}
        {state === 'error' && <Note tone="warning">Could not load the library.</Note>}
        {state === 'ready' && !choices.length && !next && (
          <p className="xg-album__empty">Everything in the library{kind === 'all' ? '' : kind === 'photo' ? ' (photos)' : ' (videos)'} is already in this album.</p>
        )}
        {choices.length > 0 && (
          <ul className="xg-album__grid" aria-label="Library">
            {choices.map((m) => {
              const on = picked.includes(m.id);
              return (
                <li key={m.id} className="xg-album__cell">
                  <button type="button" className="xg-album__pick" data-fx-row aria-pressed={on} aria-label={describe(m)} title={m.caption || undefined} onClick={() => toggle(m.id)}>
                    <Still m={m} />
                    <DurationChip m={m} />
                    {on && <span className="xg-album__chip xg-album__chip--pick"><Icon name="check" size={10} />Picked</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {next && state === 'ready' && (
          <div className="xg-album__more">
            <Button tone="ghost" icon="chevron-down" busy={more} onClick={() => void load(next)}>More from the library</Button>
          </div>
        )}
        {error && <Note tone="danger">{error}</Note>}
        <div className="xg-album__bar" role="toolbar" aria-label="Add from library" data-axf-toolbar="xgallery.album.add">
          <Button tone="primary" icon="plus" busy={busy} disabled={!picked.length} onClick={() => void add()}>
            {picked.length ? `Add ${picked.length} to album` : 'Pick photos or videos'}
          </Button>
          {picked.length > 0 && <Button tone="ghost" disabled={busy} onClick={() => setPicked([])}>Clear</Button>}
          <Button tone="ghost" disabled={busy} onClick={onClose}>Close</Button>
        </div>
      </div>
    </Container>
  );
}

/* ---------------- owner: edit title and description ---------------- */

function EditDetails({ album, onSaved, onCancel }: { album: Album; onSaved: (a: Album) => void; onCancel: () => void }) {
  const [name, setName] = useState(album.title);
  const [description, setDescription] = useState(album.description);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const t = name.trim();
    if (!t) { setError('Give the album a name.'); return; }
    if (t.length > 120) { setError('Keep the name to 120 characters.'); return; }
    setBusy(true);
    setError('');
    try {
      onSaved(await patchAlbum(album.id, { title: t, description: description.trim() }));
    } catch (err) {
      setBusy(false);
      setError(isHttpError(err) ? err.message : 'Could not save. Try again.');
    }
  };

  return (
    <Container title="Edit album" icon="edit">
      <form className="xg-album__form" onSubmit={(e) => void submit(e)} noValidate>
        <TextField label="Name" value={name} onChange={setName} required autoFocus error={error || undefined} />
        <TextField label="Description" value={description} onChange={setDescription} rows={3} />
        <div className="xg-album__bar" role="toolbar" aria-label="Edit album" data-axf-toolbar="xgallery.album.edit">
          <Button tone="primary" icon="check" type="submit" busy={busy}>Save</Button>
          <Button tone="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>
        </div>
      </form>
    </Container>
  );
}

/* ---------------- the screen ---------------- */

type Status = 'loading' | 'ready' | 'missing' | 'error';
type Panel = '' | 'add' | 'edit';
interface Message { tone: 'success' | 'warning' | 'danger'; text: string }

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function Component({ params }: ViewProps) {
  const id = params.id ?? '';
  const owner = useIsOwner();
  const [album, setAlbum] = useState<Album | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  const [kind, setKind] = useState<AlbumKind>('all');
  const [items, setItems] = useState<AlbumMedia[]>([]);
  const [next, setNext] = useState('');
  const [itemsState, setItemsState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [more, setMore] = useState(false);
  const [panel, setPanel] = useState<Panel>('');
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [faving, setFaving] = useState(false);
  /** Pick a cover: the next tap on a photo or video makes it the cover instead of opening it */
  const [picking, setPicking] = useState(false);
  const location = useLocation();
  // the newest items request wins: a slow answer for an old tab never overwrites the current one
  const seq = useRef(0);

  /** Copy link in the viewer: a private album's private link (made when there is none), else the item's page. */
  const linkFor = useCallback(async (m: GalleryMedia): Promise<CopyLink | null> => {
    if (album?.private) {
      if (!owner) return null;
      const p = await makeShareLink(id);
      return p.link ? { url: p.link.url, note: 'Private link copied. It opens this whole album, nothing else.' } : null;
    }
    const share = currentShare();
    const url = new URL(`/m/${encodeURIComponent(m.id)}`, window.location.href);
    if (share) url.searchParams.set('share', share);
    return { url: url.href };
  }, [album?.private, owner, id]);
  const viewer = useGalleryViewer({
    label: album?.title,
    albumId: id,
    linkFor,
    onFavorite: (mid, on) => setItems((list) => list.map((x) => (x.id === mid ? { ...x, favorite: on } : x))),
  });

  const toggleAlbumFavorite = async () => {
    if (!album || faving) return;
    const on = !album.favorite;
    setFaving(true);
    setAlbum({ ...album, favorite: on });
    try {
      await setFavorite('album', id, on);
      setMessage({ tone: 'success', text: on ? 'Album added to favorites.' : 'Album removed from favorites.' });
    } catch (err) {
      setAlbum((a) => (a ? { ...a, favorite: !on } : a));
      setMessage({ tone: 'danger', text: favoriteErrorMessage(err) });
    } finally {
      setFaving(false);
    }
  };

  const loadAlbum = useCallback(async () => {
    try {
      setAlbum(await getAlbum(id));
      setStatus('ready');
    } catch (err) {
      setStatus(isHttpError(err, 404, 400) ? 'missing' : 'error');
    }
  }, [id]);

  /** The owner reads the whole album (reorder needs every item); a visitor pages through it. */
  const loadItems = useCallback(async () => {
    const mine = ++seq.current;
    setItemsState('loading');
    try {
      if (owner) {
        const all = await listAllAlbumItems(id, { kind });
        if (mine !== seq.current) return;
        setItems(all);
        setNext('');
      } else {
        const page = await listAlbumItems(id, { kind, limit: 60 });
        if (mine !== seq.current) return;
        setItems(page.items);
        setNext(page.next);
      }
      setItemsState('ready');
    } catch {
      if (mine === seq.current) setItemsState('error');
    }
  }, [id, kind, owner]);

  useEffect(() => { setStatus('loading'); setPanel(''); setMessage(null); void loadAlbum(); }, [loadAlbum, owner]);
  useEffect(() => { if (status === 'ready') void loadItems(); }, [loadItems, status]);

  useEffect(() => { if (album) document.title = document.title.replace(/^[^·]*·/, `${album.title} ·`); }, [album]);

  const loadMore = async () => {
    if (!next || more) return;
    const mine = seq.current;
    setMore(true);
    try {
      const page = await listAlbumItems(id, { kind, limit: 60, after: next });
      if (mine !== seq.current) return;
      setItems((list) => [...list, ...page.items.filter((m) => !list.some((x) => x.id === m.id))]);
      setNext(page.next);
    } catch {
      setMessage({ tone: 'warning', text: 'Could not load more. Try again.' });
    } finally {
      setMore(false);
    }
  };

  const fail = (err: unknown, what: string) => {
    if (isHttpError(err, 409)) {
      setMessage({ tone: 'warning', text: 'The album changed in the meantime. It has been read again.' });
      void loadAlbum();
      void loadItems();
      return;
    }
    setMessage({ tone: 'danger', text: isHttpError(err) ? `${what}: ${err.message}` : `${what}. Try again.` });
  };

  const move = async (index: number, delta: -1 | 1) => {
    const to = index + delta;
    if (kind !== 'all' || to < 0 || to >= items.length || busyId) return;
    const before = items;
    const after = [...items];
    [after[index], after[to]] = [after[to]!, after[index]!];
    setItems(after);
    setBusyId(after[to]!.id);
    try {
      await reorderAlbumItems(id, after.map((m) => m.id));
    } catch (err) {
      setItems(before);
      fail(err, 'Could not change the order');
    } finally {
      setBusyId('');
    }
  };

  const setCover = async (m: AlbumMedia) => {
    if (busyId) return;
    setBusyId(m.id);
    try {
      setAlbum(await patchAlbum(id, { coverMediaId: m.id }));
      setMessage({ tone: 'success', text: 'Cover set.' });
    } catch (err) {
      fail(err, 'Could not set the cover');
    } finally {
      setBusyId('');
    }
  };

  const remove = async (m: AlbumMedia) => {
    if (busyId) return;
    setBusyId(m.id);
    try {
      await removeAlbumItem(id, m.id);
      setItems((list) => list.filter((x) => x.id !== m.id));
      setMessage({ tone: 'success', text: `${m.kind === 'video' ? 'Video' : 'Photo'} removed from the album. It is still in the library.` });
      void loadAlbum(); // counts and, when it was the cover, the cover
    } catch (err) {
      fail(err, 'Could not remove it');
    } finally {
      setBusyId('');
    }
  };

  const removeAlbum = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await deleteAlbum(id);
      navigate('/albums', { replace: true });
    } catch (err) {
      setDeleting(false);
      fail(err, 'Could not delete the album');
    }
  };

  const askRemoveAlbum = async () => {
    if (!album || deleting) return;
    const yes = await askYesNo({
      title: `Delete the album “${album.title}”?`,
      message: 'The album goes away. Its photos and videos stay in the library and in any other album.',
      yes: 'Delete album',
      no: 'Keep',
      danger: true,
    });
    if (yes) void removeAlbum();
  };

  const added = (n: number, already: number, hiddenPosts: number) => {
    setPanel('');
    const parts = [n ? `Added ${plural(n, 'item')}.` : 'Nothing new to add.'];
    if (already) parts.push(`${plural(already, 'item')} ${already === 1 ? 'was' : 'were'} already here.`);
    if (hiddenPosts) parts.push(`${plural(hiddenPosts, 'post')} left the public feed: this album is private.`);
    setMessage({ tone: hiddenPosts ? 'warning' : 'success', text: parts.join(' ') });
    void loadAlbum();
    void loadItems();
  };

  // what the menus and voice act on (src/gallery/live.ts)
  useEffect(() => {
    if (album) rememberAlbums([{ id: album.id, title: album.title, private: album.private, link: album.link ?? undefined, cover: album.cover ? { id: album.cover.id } : null }]);
  }, [album]);
  useEffect(() => { rememberMedia(items.map((m) => ({ id: m.id, kind: m.kind, caption: m.caption, favorite: m.favorite, albumIds: m.albumIds }))); }, [items]);
  useGalleryChanged(() => { void loadAlbum(); void loadItems(); });

  // ?do=edit / ?do=cover (a menu or voice on another screen): open it once the album is here, then drop it
  useEffect(() => {
    if (status !== 'ready' || !owner) return;
    const step = new URLSearchParams(location.search).get('do');
    if (!step) return;
    if (step === 'edit') { setPicking(false); setPanel('edit'); }
    if (step === 'cover') { setPanel(''); setPicking(true); }
    navigate(`/albums/${encodeURIComponent(id)}`, { replace: true });
  }, [status, owner, location.search, id]);

  const inAlbum = useMemo(() => new Set(items.map((m) => m.id)), [items]);
  const itemIds = useMemo(() => items.map((m) => m.id), [items]);
  const sel = useSelection(itemIds);
  const bulkDone = () => { void loadAlbum(); void loadItems(); };
  const coverId = album?.cover?.id ?? items[0]?.id ?? '';

  useScreen({
    screen: 'album',
    albumId: id,
    reload: () => { void loadAlbum(); void loadItems(); },
    ...(owner && items.length ? { select: sel.start, selectAll: sel.selectAll } : {}),
    ...(sel.active ? { selectDone: sel.exit } : {}),
    show: (k) => { sel.exit(); setKind(k); },
    ...(items.length ? { view: (mid?: string) => viewer.open(items, Math.max(0, items.findIndex((m) => m.id === mid))) } : {}),
    ...(owner ? {
      edit: () => { setPicking(false); setPanel('edit'); },
      pickCover: () => {
        if (!items.length) { setMessage({ tone: 'warning', text: 'The album is empty: add a photo or video first, then pick it as the cover.' }); return; }
        setPanel('');
        sel.exit();
        setPicking(true);
      },
    } : {}),
  });

  if (status === 'loading') {
    return <div className="xg-album"><style>{CSS}</style><p className="xg-album__empty" role="status" aria-live="polite">Loading the album…</p></div>;
  }
  if (status !== 'ready' || !album) {
    return (
      <div className="xg-album">
        <style>{CSS}</style>
        <Note tone="warning">{status === 'missing' ? 'This album is not here. It may have been deleted, or it is private.' : 'Could not load the album.'}</Note>
        <div className="xg-album__bar" role="toolbar" aria-label="Album" data-axf-toolbar="xgallery.album.nav">
          <Button tone="primary" icon="arrow-left" onClick={() => navigate('/albums')}>All albums</Button>
          {status === 'error' && <Button tone="ghost" icon="refresh" onClick={() => { setStatus('loading'); void loadAlbum(); }}>Try again</Button>}
        </div>
      </div>
    );
  }

  const total = album.photoCount + album.videoCount;
  const tabs: TabDef<AlbumKind>[] = [
    { value: 'all', label: 'All', badge: total },
    { value: 'photo', label: 'Photos', badge: album.photoCount },
    { value: 'video', label: 'Videos', icon: 'play', badge: album.videoCount },
  ];
  const emptyText = kind === 'photo' ? 'No photos in this album.' : kind === 'video' ? 'No videos in this album.' : 'This album is empty.';

  return (
    <div className="xg-album">
      <style>{CSS}</style>
      {owner && <style>{SELECTION_CSS}</style>}
      <header className="xg-album__head">
        <div className="xg-album__bar xg-album__bar--split">
          <div className="xg-album__bar" role="toolbar" aria-label="Album" data-axf-toolbar="xgallery.album.nav">
            <Button tone="ghost" size="sm" icon="arrow-left" onClick={() => navigate('/albums')}>Albums</Button>
          </div>
          {owner && (
            <div className="xg-album__bar" role="toolbar" aria-label="Album tools" data-axf-toolbar="xgallery.album.tools">
              <Button tone="primary" size="sm" icon="upload" onClick={() => navigate(`/upload?album=${encodeURIComponent(id)}`)}>Upload</Button>
              <Button size="sm" icon="plus" onClick={() => setPanel(panel === 'add' ? '' : 'add')} aria-expanded={panel === 'add'}>Add from library</Button>
              {!sel.active && <Button size="sm" icon="check" disabled={!items.length} onClick={sel.start}>Select</Button>}
              <Button size="sm" icon="star" aria-pressed={!!album.favorite} busy={faving} onClick={() => void toggleAlbumFavorite()}>
                {album.favorite ? 'Favorite' : 'Add to favorites'}
              </Button>
              {PrivacyDialog && <Button size="sm" icon="lock" onClick={() => setPrivacyOpen(true)}>Privacy and links</Button>}
              <Button size="sm" icon="edit" onClick={() => setPanel(panel === 'edit' ? '' : 'edit')} aria-expanded={panel === 'edit'}>Edit</Button>
              <Button tone="danger" size="sm" icon="trash" busy={deleting} onClick={() => void askRemoveAlbum()}>Delete album</Button>
            </div>
          )}
        </div>
        <div className="xg-album__titles">
          <h1 className="xg-album__title">{album.title}</h1>
          <p className="xg-album__sub">
            {album.private && <><Icon name="lock" size={12} />{album.hasPassword ? 'Private, password set ·' : 'Private ·'}</>}
            {countLine(album.photoCount, album.videoCount)}
          </p>
        </div>
        {album.description && <p className="xg-album__desc">{album.description}</p>}
      </header>

      {owner && !album.private && <AlbumLinkCard albumId={id} album={album} />}

      {message && (
        <Note tone={message.tone}>
          {message.text} <Button size="sm" tone="ghost" icon="x" onClick={() => setMessage(null)}>Dismiss</Button>
        </Note>
      )}

      {owner && picking && (
        <Note tone="info" icon="star">
          Pick the cover: tap the photo or video to use. <Button size="sm" tone="ghost" icon="x" onClick={() => setPicking(false)}>Cancel</Button>
        </Note>
      )}

      {owner && panel === 'edit' && (
        <EditDetails album={album} onCancel={() => setPanel('')} onSaved={(a) => { setAlbum(a); setPanel(''); setMessage({ tone: 'success', text: 'Saved.' }); }} />
      )}
      {owner && panel === 'add' && (
        <LibraryPicker albumId={id} kind={kind} inAlbum={inAlbum} onAdded={added} onClose={() => setPanel('')} />
      )}

      {owner && <SelectionBar sel={sel} albumId={id} albumTitle={album.title} onDone={bulkDone} />}

      <TabGroup id="xgallery.album.kind" asset="xg-album-kind" label="Show" value={kind} onChange={(k) => { sel.exit(); setKind(k); }} tabs={tabs} />

      {itemsState === 'loading' && <p className="xg-album__empty" role="status" aria-live="polite">Loading…</p>}
      {itemsState === 'error' && (
        <Note tone="warning">
          Could not load the items. <Button size="sm" tone="ghost" icon="refresh" onClick={() => void loadItems()}>Try again</Button>
        </Note>
      )}
      {itemsState === 'ready' && !items.length && (
        <p className="xg-album__empty">{emptyText}{owner && kind === 'all' ? ' Add from library fills it.' : ''}</p>
      )}
      {itemsState === 'ready' && items.length > 0 && (
        <ul className="xg-album__grid" aria-label={`${album.title}: ${kind === 'all' ? 'all items' : kind === 'photo' ? 'photos' : 'videos'}`}>
          {items.map((m, i) => (
            <Tile
              key={m.id}
              m={m}
              isCover={m.id === coverId}
              index={i}
              sel={owner ? sel : undefined}
              onOpen={picking ? (e) => { e.preventDefault(); setPicking(false); void setCover(m); } : viewer.click(items, i)}
              tools={owner ? {
                canMove: kind === 'all',
                first: i === 0,
                last: i === items.length - 1,
                isCover: m.id === album.cover?.id,
                busy: !!busyId,
                onMove: (d) => void move(i, d),
                onCover: () => void setCover(m),
                onRemove: () => void remove(m),
              } : undefined}
            />
          ))}
        </ul>
      )}
      {next && itemsState === 'ready' && (
        <div className="xg-album__more">
          <Button tone="ghost" icon="chevron-down" busy={more} onClick={() => void loadMore()}>More</Button>
        </div>
      )}

      {viewer.element}

      {owner && PrivacyDialog && privacyOpen && (
        <Suspense fallback={null}>
          <PrivacyDialog
            albumId={id}
            album={album}
            open={privacyOpen}
            onClose={() => { setPrivacyOpen(false); void loadAlbum(); }}
            onChanged={() => { void loadAlbum(); }}
          />
        </Suspense>
      )}
    </div>
  );
}
