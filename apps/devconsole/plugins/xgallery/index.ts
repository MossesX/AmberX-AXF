/**
 * X Gallery (amberx-plugin@1): Brett's own photos and videos, a plugin on its own on the new desktop, with its own
 * icon and its own window.
 *
 * The photos and videos are the plugin's own files on axHub's file service (amberx-files@1), reached through
 * `ctx.files` only: walled off for this plugin, the bytes never in the console. This file adds what a window needs on
 * top: the row that is open, the search, the kind shown and the sort (the running shell's, never saved), and the
 * words said back. Every press on its page is one of the commands below.
 *
 * It is the new console's X Gallery. The old console's X Gallery plugin and the Dec 2026 React app are left as they
 * are; nothing here imports them.
 */
import type { PluginContext, PluginModule, PluginRun } from '../../../../framework/core/amberx-plugin-contract';
import { HELP, PLUGIN, SHOWS, SORTS, screenOf, shownOf, sizeOf, type Media, type Rec, type Show, type Sort, type Ui } from './screen';

type Args = Record<string, unknown>;
const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
const str = (v: unknown, cap = 200): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, cap);

/** What is on screen now. The running shell's own: nothing of it is saved. */
const ui: Ui = { open: '', search: '', show: 'all', sort: 'newest' };
let primed = false;

const settingsOf = async (ctx: PluginContext): Promise<Rec> => { try { return await ctx.settings.all(); } catch { return {}; } };

/** The window starts the way its settings say, once; after that it keeps what the person picked. */
async function prime(ctx: PluginContext): Promise<void> {
  if (primed) return;
  primed = true;
  const s = await settingsOf(ctx);
  if (SHOWS.some((x) => x.id === s.show)) ui.show = s.show as Show;
  if (SORTS.some((x) => x.id === s.sort)) ui.sort = s.sort as Sort;
}

/** Every photo and video in the gallery (not the trash). */
async function media(ctx: PluginContext): Promise<Media[]> {
  const [images, videos] = await Promise.all([ctx.files.list({ kind: 'image' }), ctx.files.list({ kind: 'video' })]);
  return [...images, ...videos].map((f) => ({ id: f.id, name: f.name, kind: f.kind, type: f.type, size: f.size, at: f.at, folder: f.folder, tags: Array.isArray(f.tags) ? f.tags : [], by: f.by }));
}

const screen: PluginRun = async (args, ctx) => {
  await prime(ctx);
  let items: Media[] | null = null;
  let error = '';
  try { items = await media(ctx); } catch (e) { error = (e as Error).message || 'The file service did not answer.'; }
  if (items && ui.open && !items.some((m) => m.id === ui.open)) ui.open = '';
  return screenOf(args, ctx, { ui, items, error, settings: await settingsOf(ctx) });
};

function summary(items: Media[]): string {
  if (!items.length) return 'The gallery is empty.';
  const photos = items.filter((m) => m.kind === 'image').length;
  const videos = items.length - photos;
  const bytes = items.reduce((n, m) => n + (Number(m.size) || 0), 0);
  return `${photos} photo${photos === 1 ? '' : 's'} and ${videos} video${videos === 1 ? '' : 's'}, ${sizeOf(bytes)} in all.`;
}

/** Find the item a command names: its id, or the words said (its name). */
function findOf(items: Media[], args: Args): Media {
  const id = str(args.id, 80);
  const said = str(args.name ?? args.words).toLowerCase();
  const hit = (id && items.find((m) => m.id === id)) || (said && (items.find((m) => m.name.toLowerCase() === said) ?? items.find((m) => m.name.toLowerCase().includes(said))));
  if (!hit) throw fail('not_available', id || said ? `Nothing in the gallery is called "${id || said}".` : 'Say which photo or video.');
  return hit;
}

const open: PluginRun = async (_a, ctx) => {
  await prime(ctx);
  const items = await media(ctx);
  const r = await ctx.run('amberx.open', { app: PLUGIN }) as Rec;
  if (r && r.ok === false) throw fail(String(r.code ?? 'failed'), String(r.message ?? 'X Gallery could not be opened.'));
  return { screen: PLUGIN, said: summary(items) };
};
const list: PluginRun = async (_a, ctx) => {
  const items = await media(ctx);
  return { items: shownOf(items, ui).map((m) => ({ id: m.id, name: m.name, kind: m.kind, size: m.size, at: m.at })), said: summary(items) };
};
const show: PluginRun = async (args, ctx) => {
  const m = findOf(await media(ctx), args);
  ui.open = args.toggle === true && ui.open === m.id ? '' : m.id;
  return { screen: PLUGIN, item: { id: m.id, name: m.name, kind: m.kind }, said: ui.open ? `${m.name}: ${m.kind === 'video' ? 'a video' : 'a photo'}, ${sizeOf(m.size)}, added ${m.at.slice(0, 10)}.` : 'Closed.' };
};
const back: PluginRun = async () => { ui.open = ''; return { screen: PLUGIN, said: 'Back to the gallery.' }; };
const search: PluginRun = async (args) => { ui.search = str(args.text ?? args.words, 80); return { screen: PLUGIN, said: ui.search ? `Showing what matches "${ui.search}".` : 'Showing everything.' }; };
const filter: PluginRun = async (args) => {
  const asked = str(args.by ?? args.words, 40).toLowerCase().replace(/^the\s+/, '');
  const hit = SHOWS.find((s) => s.id === asked || s.label.toLowerCase() === asked || `${s.label.toLowerCase()}`.replace(/s$/, '') === asked.replace(/s$/, ''));
  if (!hit) throw fail('invalid', `Show one of: ${SHOWS.map((s) => s.label.toLowerCase()).join(', ')}.`);
  ui.show = hit.id;
  return { screen: PLUGIN, said: hit.id === 'all' ? 'Showing everything.' : `Showing only the ${hit.label.toLowerCase()}.` };
};
const sort: PluginRun = async (args) => {
  const asked = str(args.by ?? args.words, 40).toLowerCase().replace(/^(?:by\s+)?the\s+/, '');
  const hit = SORTS.find((s) => s.id === asked || s.label.toLowerCase() === asked || (s.id === 'name' && /name/.test(asked)) || (s.id === 'oldest' && /oldest/.test(asked)) || (s.id === 'newest' && /newest|date|latest/.test(asked)));
  if (!hit) throw fail('invalid', `Sort ${SORTS.map((s) => s.label.toLowerCase()).join(', ')}.`);
  ui.sort = hit.id;
  return { screen: PLUGIN, said: `Sorted ${hit.label.toLowerCase()}.` };
};
const only = (by: Show): PluginRun => async (_a, ctx) => filter({ by }, ctx);
const photos = only('image');
const videos = only('video');
const clear: PluginRun = async () => { ui.search = ''; ui.show = 'all'; return { screen: PLUGIN, said: 'Showing everything.' }; };
const link: PluginRun = async (args, ctx) => {
  const m = findOf(await media(ctx), args);
  const s = await settingsOf(ctx);
  const seconds = Math.max(60, Math.min(3600, Number(s.linkSeconds) || 300));
  const l = await ctx.files.link(m.id, { seconds });
  return { openUrl: l.url, expires: l.expires, said: `${m.name} opens in a new tab. The link works for ${Math.round(seconds / 60)} minute${seconds >= 120 ? 's' : ''}.` };
};
const help: PluginRun = async () => ({ help: HELP, said: HELP.join(' ') });

export const commands: PluginModule['commands'] = { screen, open, list, show, back, search, filter, photos, videos, sort, clear, link, help };

export function stop(): void { ui.open = ''; ui.search = ''; ui.show = 'all'; ui.sort = 'newest'; primed = false; }
