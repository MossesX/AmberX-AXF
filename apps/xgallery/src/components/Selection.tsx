/**
 * Select several photos and videos and act on them together (the Library screen and an album).
 *
 *   const sel = useSelection(items.map((m) => m.id));
 *   <li {...sel.pressProps(i)}> … <SelectTick sel={sel} index={i} label="Photo" /> … </li>
 *   <SelectionBar sel={sel} albumId={id} onDone={reload} />
 *
 * How a person selects:
 *   phone (touch, pen)  press and hold a tile: select mode starts with that tile ticked; then a tap ticks or unticks
 *   computer            the tick box on a tile (shown on hover and focus, always in select mode), Shift + click for
 *                       everything between the last tick and this one, Ctrl / Cmd + click for one more
 *   anywhere            the Select button on the screen's bar; Esc leaves select mode
 *
 * The bar shows how many are selected, Select all / Clear, and Move to, Copy to (the album picked from the framework's
 * drop-down), Remove from this album (inside an album) and Delete (asks first, through the framework's own question
 * box). Everything is sent in one request (POST /api/media/bulk); what the server skipped is said in words.
 *
 * Layout only: every colour, size, gap and radius is a theme token; controls are the framework's.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { Button, Checkbox, Dropdown, Note, askYesNo, useRuntime } from '../axf/react';
import { listEveryAlbum, type Album } from '../api/albums';
import { bulkMedia, mediaErrorMessage, type BulkAction, type BulkResult } from '../api/media';

/** How long a finger rests on a tile before select mode starts, and how far it may move: the behaviour theme's. */
const holdOf = (rt: ReturnType<typeof useRuntime>) => {
  const i = rt.behavior().interaction;
  return { ms: i.longPressMs, slop: Math.max(1, i.dragThreshold) };
};

export const SELECTION_CSS = `
.xg-sel__cell { position: relative; min-width: 0; -webkit-touch-callout: none; }
.xg-sel__cell[data-selecting] { user-select: none; -webkit-user-select: none; }
.xg-sel__tick {
  position: absolute;
  top: var(--fx-dens-gap-2xs);
  right: var(--fx-dens-gap-2xs);
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: var(--fx-row-h);
  min-height: var(--fx-row-h);
  border-radius: var(--fx-radius-sm);
  opacity: 0;
  transition: opacity var(--fx-motion) var(--fx-ease);
}
.xg-sel__tick .fx-checkrow {
  flex: 1 1 auto;
  align-self: stretch;
  justify-content: center;
  padding: var(--fx-dens-gap-2xs);
  border-radius: var(--fx-radius-sm);
  background: color-mix(in srgb, var(--fx-bg) calc(var(--fx-opacity-glass) * 100%), transparent);
  backdrop-filter: blur(var(--fx-blur));
}
.xg-sel__cell:hover .xg-sel__tick, .xg-sel__cell:focus-within .xg-sel__tick, .xg-sel__cell[data-selecting] .xg-sel__tick { opacity: 1; }
.xg-sel__cell[data-selected] > :is(a, button):first-of-type {
  outline: calc(var(--fx-border-w) * 3) solid var(--fx-accent);
  outline-offset: calc(var(--fx-border-w) * -3);
}
.xg-sel__cell[data-selected] img { transform: scale(0.92); }
:where([data-fx-narrow]) .xg-sel__cell:not([data-selecting]) .xg-sel__tick { display: none; }
.xg-sel__bar {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  gap: var(--fx-dens-gap-sm);
  padding: var(--fx-dens-gap-sm) var(--fx-dens-gap-md);
  border: var(--fx-border-w) solid var(--fx-border);
  border-radius: var(--fx-radius-md);
  background: var(--fx-surface);
  box-shadow: var(--fx-shadow-sm);
}
.xg-sel__row { display: flex; align-items: center; flex-wrap: wrap; gap: var(--fx-dens-gap-sm); }
.xg-sel__count { margin: 0; font-weight: var(--fx-type-weights-strong); color: var(--fx-text); font-variant-numeric: tabular-nums; }
.xg-sel__grow { flex: 1 1 auto; }
.xg-sel__pick { display: flex; align-items: center; flex-wrap: wrap; gap: var(--fx-dens-gap-sm); min-width: 0; }
.xg-sel__pick .fx-pick-host { flex: 1 1 calc(var(--fx-row-h) * 6); min-width: 0; }
:where([data-fx-narrow]) .xg-sel__bar { padding: var(--fx-dens-gap-sm); }
@media (pointer: coarse) {
  .xg-sel__tick { min-width: max(var(--fx-row-h), calc(var(--fx-font-size) * 3.2)); min-height: max(var(--fx-row-h), calc(var(--fx-font-size) * 3.2)); }
}
`;

export interface Selection {
  /** select mode is on */
  active: boolean;
  /** the ticked ids, in list order */
  ids: string[];
  count: number;
  has: (id: string) => boolean;
  start: () => void;
  exit: () => void;
  selectAll: () => void;
  clear: () => void;
  /** tick or untick the item at `index`; with `range`, everything from the last ticked one to it */
  toggle: (index: number, range?: boolean) => void;
  /** pointer and click handlers for one tile's cell: long press, and taps while selecting */
  pressProps: (index: number) => {
    onPointerDown: (e: PointerEvent) => void;
    onPointerMove: (e: PointerEvent) => void;
    onPointerUp: () => void;
    onPointerCancel: () => void;
    onContextMenu: (e: MouseEvent) => void;
    onClickCapture: (e: MouseEvent) => void;
    /** a hold on a tile selects it: the shell's long-press menu is not opened there */
    'data-fx-ctx-ignore': '';
    'data-selecting'?: '';
    'data-selected'?: '';
    className: string;
  };
}

/** Selection over a list of ids (the order the screen shows them in). Ids that leave the list leave the selection. */
export function useSelection(order: readonly string[]): Selection {
  const rt = useRuntime();
  const [active, setActive] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const anchor = useRef(-1);
  const hold = useRef<{ timer: number; x: number; y: number; index: number } | null>(null);
  const fired = useRef(false);
  const orderRef = useRef(order);
  orderRef.current = order;

  // an item deleted or moved out of the list is no longer selected
  useEffect(() => {
    setPicked((p) => {
      if (![...p].some((id) => !order.includes(id))) return p;
      return new Set([...p].filter((id) => order.includes(id)));
    });
  }, [order]);

  // Esc leaves select mode
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setActive(false); setPicked(new Set()); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active]);

  const toggle = useCallback((index: number, range = false) => {
    const list = orderRef.current;
    const id = list[index];
    if (id === undefined) return;
    setActive(true);
    // read the anchor now: the updater below runs later, after it has moved to this item
    const from = anchor.current;
    setPicked((p) => {
      const next = new Set(p);
      if (range && from >= 0 && from < list.length) {
        const [a, b] = from < index ? [from, index] : [index, from];
        for (let i = a; i <= b; i += 1) next.add(list[i]!);
      } else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    anchor.current = index;
  }, []);

  const cancelHold = () => {
    if (hold.current) window.clearTimeout(hold.current.timer);
    hold.current = null;
  };

  const ids = useMemo(() => order.filter((id) => picked.has(id)), [order, picked]);

  const pressProps: Selection['pressProps'] = (index) => {
    const id = order[index] ?? '';
    const on = picked.has(id);
    return {
      className: 'xg-sel__cell',
      'data-fx-ctx-ignore': '',
      ...(active ? { 'data-selecting': '' as const } : {}),
      ...(on ? { 'data-selected': '' as const } : {}),
      onPointerDown: (e) => {
        fired.current = false;
        if (e.pointerType === 'mouse' || e.button !== 0) return;
        cancelHold();
        const timer = window.setTimeout(() => {
          hold.current = null;
          fired.current = true;
          if (!(active && picked.has(id))) toggle(index);
          navigator.vibrate?.(10);
        }, holdOf(rt).ms);
        hold.current = { timer, x: e.clientX, y: e.clientY, index };
      },
      onPointerMove: (e) => {
        const h = hold.current;
        if (h && Math.hypot(e.clientX - h.x, e.clientY - h.y) > holdOf(rt).slop) cancelHold();
      },
      onPointerUp: cancelHold,
      onPointerCancel: cancelHold,
      // the phone's own long-press menu (save image, open link) would cover the tile; a right-click with a mouse opens
      // the tile's own menu (data-fx-ctx-target inside the cell): the shell skips the cell, which a hold selects
      onContextMenu: (e) => {
        if (fired.current || hold.current || active) { e.preventDefault(); return; }
        const el = (e.target as Element).closest('[data-fx-ctx-target]');
        if (!el || !(e.currentTarget as Element).contains(el)) return;
        e.preventDefault();
        rt.openContext(e.clientX, e.clientY, el.getAttribute('data-fx-ctx-target') ?? 'default', el.getAttribute('data-fx-ctx-payload') ?? undefined);
      },
      onClickCapture: (e) => {
        // the tick box handles its own clicks
        if ((e.target as HTMLElement).closest('.xg-sel__tick')) return;
        if (fired.current) { fired.current = false; e.preventDefault(); e.stopPropagation(); return; }
        const range = e.shiftKey;
        const one = e.ctrlKey || e.metaKey;
        if (active || range || one) {
          e.preventDefault();
          e.stopPropagation();
          toggle(index, range);
        }
      },
    };
  };

  return {
    active,
    ids,
    count: ids.length,
    has: (id) => picked.has(id),
    start: () => setActive(true),
    exit: () => { setActive(false); setPicked(new Set()); anchor.current = -1; },
    selectAll: () => { setActive(true); setPicked(new Set(orderRef.current)); },
    clear: () => { setPicked(new Set()); anchor.current = -1; },
    toggle,
    pressProps,
  };
}

/** The tick box in a tile's corner (computer: shown on hover and focus; phone: only in select mode). */
export function SelectTick({ sel, index, id, label }: { sel: Selection; index: number; id: string; label: string }) {
  const on = sel.has(id);
  return (
    <span
      className="xg-sel__tick"
      onClickCapture={(e) => {
        // Shift on the tick box selects the range too; the box's own change event does the plain tick
        if (e.shiftKey) { e.preventDefault(); e.stopPropagation(); sel.toggle(index, true); }
      }}
    >
      <Checkbox label="" title={on ? `Unselect ${label}` : `Select ${label}`} checked={on} onChange={() => sel.toggle(index)} />
    </span>
  );
}

/* ---------------- the bar ---------------- */

type Mode = '' | 'move' | 'copy';

export interface SelectionBarProps {
  sel: Selection;
  /** inside an album: Move and Remove work from it, and it is left out of the album choices */
  albumId?: string;
  albumTitle?: string;
  /** after the server answered: the screen reads its list again */
  onDone: (result: BulkResult) => void;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function sentence(r: BulkResult, toTitle: string, fromTitle: string): { tone: 'success' | 'warning'; text: string } {
  const n = r.done.length;
  const what = plural(n, 'item');
  const head = r.action === 'move' ? `Moved ${what} to “${toTitle}”.`
    : r.action === 'copy' ? `Copied ${what} to “${toTitle}”.`
    : r.action === 'remove' ? `Removed ${what} from “${fromTitle}”. ${n === 1 ? 'It is' : 'They are'} still in the library.`
    : `Deleted ${what}.`;
  const already = r.skipped.filter((s) => s.reason === 'already_in_album').length;
  const missing = r.skipped.filter((s) => s.reason === 'missing').length;
  const notIn = r.skipped.length - already - missing;
  const parts = [n ? head : 'Nothing changed.'];
  if (already) parts.push(`${plural(already, 'item was', 'items were')} already in “${toTitle}”.`);
  if (missing) parts.push(`${plural(missing, 'item was', 'items were')} already gone.`);
  if (notIn) parts.push(`${plural(notIn, 'item was', 'items were')} no longer in this album.`);
  return { tone: r.skipped.length && !n ? 'warning' : 'success', text: parts.join(' ') };
}

export function SelectionBar({ sel, albumId, albumTitle = '', onDone }: SelectionBarProps) {
  const [albums, setAlbums] = useState<Album[] | null>(null);
  const [albumsError, setAlbumsError] = useState(false);
  const [mode, setMode] = useState<Mode>('');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState<BulkAction | ''>('');
  const [message, setMessage] = useState<{ tone: 'success' | 'warning' | 'danger'; text: string } | null>(null);

  const loadAlbums = useCallback(async () => {
    setAlbumsError(false);
    try { setAlbums(await listEveryAlbum()); } catch { setAlbumsError(true); }
  }, []);
  // the album list is read when the person first asks to move or copy, and again each time (a new album since)
  useEffect(() => { if (mode) void loadAlbums(); }, [mode, loadAlbums]);
  useEffect(() => { if (!sel.active) { setMode(''); setTarget(''); } }, [sel.active]);

  const choices = useMemo(
    () => (albums ?? []).filter((a) => a.id !== albumId).map((a) => ({
      value: a.id,
      label: a.title,
      icon: a.private ? 'lock' : 'folder',
      hint: a.private ? 'Private' : 'Public',
    })),
    [albums, albumId],
  );

  if (!sel.active) return null;

  const run = async (action: BulkAction) => {
    if (busy || !sel.count) return;
    if (action === 'delete') {
      const yes = await askYesNo({
        title: `Delete ${plural(sel.count, 'item')}?`,
        message: `${sel.count === 1 ? 'This photo or video is' : 'These photos and videos are'} deleted everywhere: from every album and post, and the files too. This cannot be undone.`,
        yes: 'Delete',
        no: 'Keep',
        danger: true,
      });
      if (!yes) return;
    }
    if ((action === 'move' || action === 'copy') && !target) return;
    setBusy(action);
    setMessage(null);
    try {
      const r = await bulkMedia({ action, mediaIds: sel.ids, fromAlbumId: albumId, toAlbumId: action === 'move' || action === 'copy' ? target : undefined });
      const to = albums?.find((a) => a.id === target)?.title ?? '';
      setMessage(sentence(r, to, albumTitle));
      setMode('');
      setTarget('');
      sel.clear();
      onDone(r);
    } catch (e) {
      setMessage({ tone: 'danger', text: mediaErrorMessage(e) });
    } finally {
      setBusy('');
    }
  };

  const none = !sel.count;
  return (
    <section className="fx-page xg-sel__bar" aria-label="Selected items">
      <div className="xg-sel__row" role="toolbar" aria-label="Selection" data-axf-toolbar="xgallery.selection">
        <p className="xg-sel__count" role="status" aria-live="polite">{sel.count ? `${plural(sel.count, 'item')} selected` : 'Nothing selected'}</p>
        <span className="xg-sel__grow" />
        <Button size="sm" tone="ghost" icon="check" onClick={sel.selectAll}>Select all</Button>
        {sel.count > 0 && <Button size="sm" tone="ghost" icon="minus" onClick={sel.clear}>Clear</Button>}
        <Button size="sm" tone="ghost" icon="x" onClick={sel.exit}>Done</Button>
      </div>
      <div className="xg-sel__row" role="toolbar" aria-label="Act on the selection" data-axf-toolbar="xgallery.selection.actions">
        {albumId && <Button size="sm" icon="move" disabled={none || !!busy} aria-expanded={mode === 'move'} onClick={() => setMode(mode === 'move' ? '' : 'move')}>Move to…</Button>}
        <Button size="sm" icon="copy" disabled={none || !!busy} aria-expanded={mode === 'copy'} onClick={() => setMode(mode === 'copy' ? '' : 'copy')}>{albumId ? 'Copy to…' : 'Add to album…'}</Button>
        {albumId && <Button size="sm" icon="minus" disabled={none || !!busy} busy={busy === 'remove'} onClick={() => void run('remove')}>Remove from album</Button>}
        <Button size="sm" tone="danger" icon="trash" disabled={none || !!busy} busy={busy === 'delete'} onClick={() => void run('delete')}>Delete</Button>
      </div>
      {mode && (
        <div className="xg-sel__pick">
          <Dropdown
            label={mode === 'move' ? 'Move to album' : 'Copy to album'}
            placeholder="Pick an album"
            value={target}
            options={choices}
            loading={albums === null && !albumsError}
            empty={albumId ? 'There is no other album yet. Make one on Albums.' : 'There are no albums yet. Make one on Albums.'}
            onChange={(v) => setTarget(String(v))}
            target={`setting:xgallery.selection.${mode}-to`}
          />
          <Button size="sm" tone="primary" icon={mode === 'move' ? 'move' : 'copy'} disabled={!target || none} busy={busy === mode} onClick={() => void run(mode)}>
            {mode === 'move' ? `Move ${plural(sel.count, 'item')}` : albumId ? `Copy ${plural(sel.count, 'item')}` : `Add ${plural(sel.count, 'item')}`}
          </Button>
          <Button size="sm" tone="ghost" onClick={() => { setMode(''); setTarget(''); }}>Cancel</Button>
        </div>
      )}
      {albumsError && mode && (
        <Note tone="warning">Could not load the albums. <Button size="sm" tone="ghost" icon="refresh" onClick={() => void loadAlbums()}>Try again</Button></Note>
      )}
      {message && (
        <Note tone={message.tone}>
          {message.text} <Button size="sm" tone="ghost" icon="x" onClick={() => setMessage(null)}>Dismiss</Button>
        </Note>
      )}
    </section>
  );
}
