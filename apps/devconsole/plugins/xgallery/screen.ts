/**
 * The X Gallery page, as a page@1 document drawn by the port with the framework's controls.
 *
 * Top to bottom:
 *
 *   head      X Gallery, how many photos and videos, the gear and Help
 *   toolbar   search by name; show All, Photos or Videos; Sort (newest first, oldest first, by name)
 *   media     every photo and video as a row: its name, Photo or Video (a word, never a colour alone), its size and
 *             when it was added. Its menu holds only what works on that one item
 *   photo     the opened photo or video, as the page's dialog: what is known about it and Open full size
 *
 * How it moves is the framework's, never this page's (polish@1, framework/libs/polish; this file writes no keyframes,
 * times or sounds):
 *   - a photo opens out of its own place in the grid and closes back into it: the press on its row opens the page's
 *     dialog, and the windows library grows a dialog out of what was tapped and shrinks it back to that address
 *     (windows-polish: originOf / originRect). The row keeps its id and its address on every draw, so the way back is
 *     always there; the row glows as picked while its photo is open.
 *   - a live update never closes it: the dialog keeps one id (`photo`), so the port fills the open dialog again and
 *     never makes it anew; a draw while the gallery cannot be read keeps the photo open over the error, from what was
 *     last seen of it.
 *   - while the gallery is being read (`items: undefined`) the grid is drawn with its real columns and no rows, and
 *     the port shimmers rows in exactly that shape (the polish library's loading look, only past the blink).
 *
 * Every state says what happened and what to do next: loading, nothing yet (with the add button once uploading is
 * wired: `canUpload`), nothing found (Show everything), the gallery's files away (an error, with Try again). A narrow
 * window (a phone) gets fewer columns, the rest folded into the line under the name.
 *
 * The photos and videos are the plugin's own files on axHub's file service (amberx-files@1, `ctx.files`): this page
 * only shows them. Every press runs one of this plugin's registered commands.
 */
import type { PluginContext } from '../../../../framework/core/amberx-plugin-contract';
import { UPLOAD_COMMANDS } from './upload';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Rec = Record<string, any>;
export const PLUGIN = 'xgallery';
export const PAGE_ADDRESS = `view:amberx-desktop/panel:${PLUGIN}`;
export const PAGE_ASSET = 'page:xgallery.screen';

/** What the toolbar shows: everything, or one kind. */
export const SHOWS = Object.freeze([
  { id: 'all', label: 'All' },
  { id: 'image', label: 'Photos' },
  { id: 'video', label: 'Videos' },
] as const);
export type Show = (typeof SHOWS)[number]['id'];
export const SORTS = Object.freeze([
  { id: 'newest', label: 'Newest first' },
  { id: 'oldest', label: 'Oldest first' },
  { id: 'name', label: 'By name' },
] as const);
export type Sort = (typeof SORTS)[number]['id'];

/** One photo or video, as the file service keeps it (only what the page uses). */
export interface Media { id: string; name: string; kind: string; type: string; size: number; at: string; folder: string; tags: string[]; by: string }

/** What is on screen now: the running shell's, nothing of it is saved. */
export interface Ui { open: string; search: string; show: Show; sort: Sort }

export const HELP = Object.freeze([
  'X Gallery holds your own photos and videos. Each one is a row: its name, whether it is a photo or a video, its size and when it was added.',
  'Search by name, show only photos or only videos, and sort newest first, oldest first or by name.',
  'Open a row to see what is known about it, and Open full size to look at it in a new tab (the link works for a few minutes).',
  'The photos and videos are kept on axHub, not in the console: removing X Gallery keeps them for 30 days.',
  'Everything here can be said: "open the gallery", "show only the videos", "search the gallery for beach", "sort the gallery by name".',
]);

const cut = (v: unknown, n: number) => { const t = String(v ?? ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const KIND_WORD: Rec = { image: 'Photo', video: 'Video' };

/** 1234567 → "1.2 MB". */
export function sizeOf(bytes: number): string {
  const b = Math.max(0, Number(bytes) || 0);
  if (b < 1024) return `${b} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = b / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}
const dayOf = (iso: string) => (typeof iso === 'string' && iso.length >= 10 ? iso.slice(0, 10) : '');

/** The items the page shows, after the search, the kind and the sort. */
export function shownOf(items: readonly Media[], ui: Ui): Media[] {
  const q = ui.search.toLowerCase();
  const out = items.filter((m) => (ui.show === 'all' || m.kind === ui.show) && (!q || m.name.toLowerCase().includes(q) || m.tags.some((t) => t.toLowerCase().includes(q))));
  out.sort((a, b) => (ui.sort === 'name' ? a.name.localeCompare(b.name) : ui.sort === 'oldest' ? a.at.localeCompare(b.at) : b.at.localeCompare(a.at)));
  return out;
}

/** The id of the opened photo's dialog: one id for every photo, so a draw fills the open dialog and never makes it anew. */
export const PHOTO_DIALOG = 'photo';

/** What was last seen of each opened photo: a draw that cannot read the gallery keeps it open from this (the running shell's, never saved). */
let lastOpen: Media | null = null;
/** Forget what was last seen (the plugin stops). */
export function forgetScreen(): void { lastOpen = null; }

export interface ScreenO {
  ui: Ui;
  /** the gallery's photos and videos; null = it could not be read (`error` says why); undefined = it is being read */
  items: Media[] | null | undefined;
  error: string;
  settings: Rec;
  /** the plugin's upload is wired (its upload commands are registered): nothing yet then has its add button */
  canUpload?: boolean;
}

/** The columns of the grid: the same while it loads as when its rows are there, so the shimmer is in the real shape. */
export function columnsOf(narrow: boolean): Rec[] {
  return narrow
    ? [{ id: 'name', label: 'Name', size: 'main' }, { id: 'kind', label: 'Kind', size: 'narrow' }]
    : [{ id: 'name', label: 'Name', size: 'main' }, { id: 'kind', label: 'Kind', size: 'narrow' }, { id: 'size', label: 'Size', size: 'narrow', align: 'end' }, { id: 'added', label: 'Added', size: 'narrow' }];
}

export function screenOf(args: Rec, ctx: PluginContext, o: ScreenO): Rec {
  const engine = ctx.engines.get('page');
  const narrow = engine.pageNarrow(Number(args.width));
  const addr = (kind: 'button' | 'grid' | 'toolbar' | 'setting', id: string) => engine.pageAddress(PAGE_ADDRESS, kind, id);
  const act = (id: string, label: string, command: string, a: Rec = {}, more: Rec = {}) => ({ id, label, command, args: a, address: addr('button', id), ...more });
  const base = { $axf: engine.PAGE_CONTRACT, kind: engine.PAGE_KIND, screen: PLUGIN, title: 'X Gallery', address: PAGE_ADDRESS, asset: PAGE_ASSET, narrow };
  const gear = act('settings', 'Settings', `${PLUGIN}.settings`, {}, { icon: 'settings', tone: 'quiet', hint: 'What the gallery shows and how it is sorted' });
  const help = act('help', 'Help', `${PLUGIN}.help`, {}, { say: true, tone: 'quiet', hint: 'What X Gallery does' });
  const showDetails = o.settings.showDetails !== false;
  const cols = columnsOf(narrow);

  /** The opened photo or video, over the page: it grows out of its row and shrinks back into it (the windows library). */
  const photoDialog = (m: Media): Rec => {
    const full = act(`full-${m.id}`, 'Open full size', `${PLUGIN}.link`, { id: m.id }, { tone: 'primary', hint: 'Opens it in a new tab; the link works for a few minutes' });
    const word = KIND_WORD[m.kind] ?? 'File';
    return {
      id: PHOTO_DIALOG, title: cut(m.name, 120), text: `${word} · ${sizeOf(m.size)}${dayOf(m.at) ? ` · added ${dayOf(m.at)}` : ''}`,
      blocks: showDetails ? [{ kind: 'facts', id: `facts-${m.id}`, items: [
        { label: 'Name', value: cut(m.name, 200) },
        { label: 'Kind', value: word },
        { label: 'Type', value: m.type || 'Not known yet' },
        { label: 'Size', value: sizeOf(m.size) },
        { label: 'Added', value: dayOf(m.at) || 'Not known' },
        ...(m.folder ? [{ label: 'Album', value: cut(m.folder, 120) }] : []),
        ...(m.tags.length ? [{ label: 'Tags', value: cut(m.tags.join(', '), 200) }] : []),
      ] }] : [{ kind: 'text', id: `about-${m.id}`, text: 'Open full size to look at it in a new tab.' }],
      actions: [full],
      close: act('photo-close', 'Close', `${PLUGIN}.back`, {}, { hint: 'Back to the gallery, to its place in the grid' }),
    };
  };
  const head = (eyebrow?: string) => ({ kind: 'head', id: 'head', title: 'X Gallery', ...(eyebrow ? { eyebrow } : {}), text: 'Your own photos and videos.', actions: [gear, help] });

  if (o.items === undefined) {
    // being read: the grid in its real shape, the port shimmers its rows (never a blank window)
    return { ...base, blocks: [
      head(),
      { kind: 'grid', id: 'media', label: 'Photos and videos', columns: cols, rows: [], empty: { kind: 'state', state: 'loading', title: 'Reading your photos and videos', text: 'The gallery is being read from axHub.' } },
    ], dialog: null, said: 'Reading the gallery.' };
  }

  if (o.items === null) {
    // the gallery could not be read: an open photo stays open over the error, from what was last seen of it
    const keep = o.ui.open && lastOpen?.id === o.ui.open ? lastOpen : null;
    return { ...base, blocks: [
      head(),
      { kind: 'state', id: 'error', state: 'error', title: 'The gallery could not be read', text: 'Nothing was changed and nothing is lost: your photos and videos are kept on axHub. This is usually the file service being away for a moment: try again.', detail: cut(o.error, 400), actions: [act('again', 'Try again', `${PLUGIN}.open`, {}, { tone: 'primary' })] },
    ], dialog: keep ? photoDialog(keep) : null, said: 'The gallery could not be read.' };
  }

  const all = o.items;
  const photos = all.filter((m) => m.kind === 'image').length;
  const videos = all.filter((m) => m.kind === 'video').length;
  const shown = shownOf(all, o.ui);
  const cap = Math.max(10, Math.min(1000, Number(o.settings.pageSize) || 200));
  const listed = shown.slice(0, cap);
  const opened = o.ui.open ? all.find((m) => m.id === o.ui.open) ?? null : null;
  lastOpen = opened;

  const toolbar: Rec = {
    kind: 'toolbar', id: 'tools', label: 'Gallery tools', groups: [
      { label: 'Search', items: [{ kind: 'search', id: 'search', label: 'Search the gallery', placeholder: 'Search by name or tag', value: o.ui.search, arg: 'text', action: act('search-go', 'Search', `${PLUGIN}.search`) }] },
      { label: 'Show', caption: 'Show', items: SHOWS.map((s) => act(`show-${s.id}`, s.label, `${PLUGIN}.filter`, { by: s.id }, { on: o.ui.show === s.id })) },
      { label: 'Sort', items: [{ kind: 'select', id: 'sort', label: 'Sort', value: o.ui.sort, arg: 'by', options: SORTS.map((s) => ({ id: s.id, label: s.label })), action: act('sort-go', 'Sort', `${PLUGIN}.sort`) }] },
    ],
  };

  const rows = listed.map((m) => {
    const isOpen = opened?.id === m.id;
    const kind = { chip: { label: KIND_WORD[m.kind] ?? 'File', tone: m.kind === 'video' ? 'accent' : '' } };
    const name = { text: cut(m.name, 120), ...(narrow ? { sub: `${sizeOf(m.size)} · ${dayOf(m.at)}` } : m.folder ? { sub: cut(m.folder, 80) } : {}) };
    const full = act(`m-full-${m.id}`, 'Open full size', `${PLUGIN}.link`, { id: m.id }, { hint: 'Opens it in a new tab; the link works for a few minutes' });
    return {
      id: `m-${m.id}`,
      cells: narrow ? [name, kind] : [name, kind, { text: sizeOf(m.size) }, { text: dayOf(m.at) }],
      action: act(`row-${m.id}`, `Open ${cut(m.name, 60)}`, `${PLUGIN}.show`, { id: m.id }),
      menu: [act(`m-open-${m.id}`, isOpen ? 'Close it' : 'Open it', `${PLUGIN}.show`, { id: m.id, toggle: true }), full],
      ...(isOpen ? { selected: true } : {}),
    };
  });

  const nothingYet = all.length === 0;
  const add = o.canUpload ? [act('add', 'Upload photos and videos', `${PLUGIN}.${UPLOAD_COMMANDS.pick}`, {}, { tone: 'primary', icon: 'upload', hint: 'Pick many at once: on a phone your photo library opens; on a computer you can also drop them here' })] : [];
  const empty = nothingYet
    ? { kind: 'state', state: 'empty', title: 'No photos or videos yet', text: `Photos and videos put in X Gallery are listed here, newest first. They are kept on axHub, never in the console.${add.length ? ' Upload some to start.' : ''}`, ...(add.length ? { actions: add } : {}) }
    : { kind: 'state', state: 'empty', title: 'Nothing matches', text: `No ${o.ui.show === 'video' ? 'video' : o.ui.show === 'image' ? 'photo' : 'photo or video'}${o.ui.search ? ` has "${cut(o.ui.search, 40)}" in its name or tags` : ' here'}.`, actions: [act('clear', 'Show everything', `${PLUGIN}.clear`, {}, { tone: 'primary' })] };

  const grid: Rec = {
    kind: 'grid', id: 'media', label: 'Photos and videos', columns: cols, rows, empty,
    ...(shown.length > listed.length ? { count: `The first ${listed.length} of ${shown.length}. Search to narrow it down.` } : {}),
  };
  const eyebrow = `${photos} photo${photos === 1 ? '' : 's'} · ${videos} video${videos === 1 ? '' : 's'}`;
  return { ...base, blocks: [
    head(eyebrow),
    ...(nothingYet ? [] : [toolbar]),
    grid,
  ], dialog: opened ? photoDialog(opened) : null, said: nothingYet ? 'The gallery is empty.' : `${eyebrow}.` };
}
