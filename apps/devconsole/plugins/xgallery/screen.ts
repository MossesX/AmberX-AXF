/**
 * The X Gallery page, as a page@1 document drawn by the port with the framework's controls.
 *
 * Top to bottom:
 *
 *   head      X Gallery, how many photos and videos, the gear and Help
 *   toolbar   search by name; show All, Photos or Videos; Sort (newest first, oldest first, by name)
 *   media     every photo and video as a row: its name, Photo or Video (a word, never a colour alone), its size and
 *             when it was added. A row opens in place with what is known about it and Open full size; its menu holds
 *             only what works on that one item
 *
 * Every state says what happened and what to do next: nothing yet, nothing found, the gallery's files away (an
 * error, with Try again). A narrow window (a phone) gets fewer columns, the rest folded into the line under the name.
 *
 * The photos and videos are the plugin's own files on axHub's file service (amberx-files@1, `ctx.files`): this page
 * only shows them. Every press runs one of this plugin's registered commands.
 */
import type { PluginContext } from '../../../../framework/core/amberx-plugin-contract';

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

export function screenOf(args: Rec, ctx: PluginContext, o: { ui: Ui; items: Media[] | null; error: string; settings: Rec }): Rec {
  const engine = ctx.engines.get('page');
  const narrow = engine.pageNarrow(Number(args.width));
  const addr = (kind: 'button' | 'grid' | 'toolbar' | 'setting', id: string) => engine.pageAddress(PAGE_ADDRESS, kind, id);
  const act = (id: string, label: string, command: string, a: Rec = {}, more: Rec = {}) => ({ id, label, command, args: a, address: addr('button', id), ...more });
  const base = { $axf: engine.PAGE_CONTRACT, kind: engine.PAGE_KIND, screen: PLUGIN, title: 'X Gallery', address: PAGE_ADDRESS, asset: PAGE_ASSET, narrow };
  const gear = act('settings', 'Settings', `${PLUGIN}.settings`, {}, { icon: 'settings', tone: 'quiet', hint: 'What the gallery shows and how it is sorted' });
  const help = act('help', 'Help', `${PLUGIN}.help`, {}, { say: true, tone: 'quiet', hint: 'What X Gallery does' });

  if (!o.items) {
    return { ...base, blocks: [
      { kind: 'head', id: 'head', title: 'X Gallery', text: 'Your own photos and videos.', actions: [gear, help] },
      { kind: 'state', id: 'error', state: 'error', title: 'The gallery could not be read', text: 'Nothing was changed and nothing is lost: your photos and videos are kept on axHub. This is usually the file service being away for a moment: try again.', detail: cut(o.error, 400), actions: [act('again', 'Try again', `${PLUGIN}.open`, {}, { tone: 'primary' })] },
    ], dialog: null, said: 'The gallery could not be read.' };
  }

  const all = o.items;
  const photos = all.filter((m) => m.kind === 'image').length;
  const videos = all.filter((m) => m.kind === 'video').length;
  const shown = shownOf(all, o.ui);
  const cap = Math.max(10, Math.min(1000, Number(o.settings.pageSize) || 200));
  const listed = shown.slice(0, cap);
  const showDetails = o.settings.showDetails !== false;

  const toolbar: Rec = {
    kind: 'toolbar', id: 'tools', label: 'Gallery tools', groups: [
      { label: 'Search', items: [{ kind: 'search', id: 'search', label: 'Search the gallery', placeholder: 'Search by name or tag', value: o.ui.search, arg: 'text', action: act('search-go', 'Search', `${PLUGIN}.search`) }] },
      { label: 'Show', caption: 'Show', items: SHOWS.map((s) => act(`show-${s.id}`, s.label, `${PLUGIN}.filter`, { by: s.id }, { on: o.ui.show === s.id })) },
      { label: 'Sort', items: [{ kind: 'select', id: 'sort', label: 'Sort', value: o.ui.sort, arg: 'by', options: SORTS.map((s) => ({ id: s.id, label: s.label })), action: act('sort-go', 'Sort', `${PLUGIN}.sort`) }] },
    ],
  };

  const cols = narrow
    ? [{ id: 'name', label: 'Name', size: 'main' }, { id: 'kind', label: 'Kind', size: 'narrow' }]
    : [{ id: 'name', label: 'Name', size: 'main' }, { id: 'kind', label: 'Kind', size: 'narrow' }, { id: 'size', label: 'Size', size: 'narrow', align: 'end' }, { id: 'added', label: 'Added', size: 'narrow' }];

  const rows = listed.map((m) => {
    const isOpen = o.ui.open === m.id;
    const kind = { chip: { label: KIND_WORD[m.kind] ?? 'File', tone: m.kind === 'video' ? 'accent' : '' } };
    const name = { text: cut(m.name, 120), ...(narrow ? { sub: `${sizeOf(m.size)} · ${dayOf(m.at)}` } : m.folder ? { sub: cut(m.folder, 80) } : {}) };
    const full = act(`full-${m.id}`, 'Open full size', `${PLUGIN}.link`, { id: m.id }, { hint: 'Opens it in a new tab; the link works for a few minutes' });
    return {
      id: `m-${m.id}`,
      cells: narrow ? [name, kind] : [name, kind, { text: sizeOf(m.size) }, { text: dayOf(m.at) }],
      action: act(`row-${m.id}`, isOpen ? `Close ${cut(m.name, 60)}` : `Open ${cut(m.name, 60)}`, `${PLUGIN}.show`, { id: m.id, toggle: true }),
      menu: [act(`m-open-${m.id}`, isOpen ? 'Close it' : 'What is known about it', `${PLUGIN}.show`, { id: m.id, toggle: true }), full],
      ...(isOpen ? { open: true, flash: true, detail: [
        ...(showDetails ? [{ kind: 'facts', id: `facts-${m.id}`, items: [
          { label: 'Name', value: cut(m.name, 200) },
          { label: 'Kind', value: KIND_WORD[m.kind] ?? 'File', chip: kind.chip },
          { label: 'Type', value: m.type || 'Not known yet' },
          { label: 'Size', value: sizeOf(m.size) },
          { label: 'Added', value: dayOf(m.at) || 'Not known' },
          ...(m.folder ? [{ label: 'Album', value: cut(m.folder, 120) }] : []),
          ...(m.tags.length ? [{ label: 'Tags', value: cut(m.tags.join(', '), 200) }] : []),
        ] }] : []),
        { kind: 'actions', id: `do-${m.id}`, items: [{ ...full, id: `d-full-${m.id}`, address: addr('button', `d-full-${m.id}`), tone: 'primary' }] },
      ] } : {}),
    };
  });

  const nothingYet = all.length === 0;
  const empty = nothingYet
    ? { kind: 'state', state: 'empty', title: 'No photos or videos yet', text: 'Photos and videos put in X Gallery are listed here, newest first. They are kept on axHub, never in the console.' }
    : { kind: 'state', state: 'empty', title: 'Nothing matches', text: `No ${o.ui.show === 'video' ? 'video' : o.ui.show === 'image' ? 'photo' : 'photo or video'}${o.ui.search ? ` has "${cut(o.ui.search, 40)}" in its name or tags` : ' here'}.`, actions: [act('clear', 'Show everything', `${PLUGIN}.clear`, {}, { tone: 'primary' })] };

  const grid: Rec = {
    kind: 'grid', id: 'media', label: 'Photos and videos', columns: cols, rows, empty,
    ...(shown.length > listed.length ? { count: `The first ${listed.length} of ${shown.length}. Search to narrow it down.` } : {}),
  };
  const eyebrow = `${photos} photo${photos === 1 ? '' : 's'} · ${videos} video${videos === 1 ? '' : 's'}`;
  return { ...base, blocks: [
    { kind: 'head', id: 'head', title: 'X Gallery', eyebrow, text: 'Your own photos and videos.', actions: [gear, help] },
    ...(nothingYet ? [] : [toolbar]),
    grid,
  ], dialog: null, said: nothingYet ? 'The gallery is empty.' : `${eyebrow}.` };
}
