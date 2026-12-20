/*
 * The pure part of James's banner (no React, no runtime): what an item is, which items show, and what counts as new.
 * test.mts runs it with plain Node.
 *
 * The contract for every plugin (the ones James builds later too):
 *
 *   post    rt.dispatch('hubbanner.post', { payload: JSON.stringify({ id, kind, title, text?, fix?, fixLabel?, plugin? }) })
 *             id        the item's own id, in the plugin's namespace ("my-plugin.key"); posting it again updates it
 *             kind      "needs" (a key or sign-in is missing), "broken" (something stopped working) or "new"
 *             title     one short line; text: one more line
 *             fix       a command that fixes it ("myplugin.open"); the item gets a button that runs it (fixLabel)
 *             plugin    the plugin's folder: its items go when the plugin is switched off
 *   clear   rt.dispatch('hubbanner.clear:<id>')   it is fixed: the item goes, and shows again if it comes back
 *   asked   a plugin with a command named `<anything>.banner-check` is asked when the banner starts and on Check again,
 *           so it never has to know whether the banner loaded before it
 *
 * The commands only exist while the banner runs (James's app, plugin on): check rt.actions.get('hubbanner.post') first,
 * or post from a `.banner-check` command, which is only ever run by the banner.
 */

/** The app this banner is made for: hub-app@1 marks the page root with this id (APP_ATTR) while it is in force. */
export const APP_ID = 'axhub-james-web';
/** The attribute a hub-app@1 page root carries while an app config is in force (its value: the app's id). */
export const APP_ATTR = 'data-axp-hub-app';
/** A command with this ending is a plugin's own check: the banner runs every one when it starts and on Check again. */
export const CHECK_SUFFIX = '.banner-check';

/** Saved in the browser's settings, like every other saved choice of the app. */
export const KEYS = {
  /** ids of the items James dismissed */
  dismissed: 'axf.hub-banner.dismissed',
  /** ids of the "new" items that were already shown once */
  shown: 'axf.hub-banner.shown',
  /** the plugins that were in his hub the last time it was read (what "a new plugin" is measured against) */
  plugins: 'axf.hub-banner.plugins',
  /** false = new things are not announced */
  showNew: 'axf.hub-banner.showNew',
} as const;

export const KINDS = ['broken', 'needs', 'new'] as const;
export type Kind = (typeof KINDS)[number];

export interface BannerItem {
  id: string;
  kind: Kind;
  title: string;
  text?: string;
  /** a command that fixes it; the button only shows while that command exists */
  fix?: string;
  fixLabel?: string;
  /** the folder of the plugin that posted it */
  plugin?: string;
}

const ID = /^[a-z0-9][a-z0-9._:-]{0,79}$/i;
const line = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** A posted item (an object, or its JSON), or null when it has no id, kind or title. */
export function itemOf(raw: unknown): BannerItem | null {
  let r = raw;
  if (typeof r === 'string') { try { r = JSON.parse(r); } catch { return null; } }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const o = r as Record<string, unknown>;
  const id = line(o.id, 80);
  const title = line(o.title, 120);
  if (!ID.test(id) || !KINDS.includes(o.kind as Kind) || !title) return null;
  const item: BannerItem = { id, kind: o.kind as Kind, title };
  const text = line(o.text, 240);
  const fix = line(o.fix, 120);
  const fixLabel = line(o.fixLabel, 24);
  const plugin = line(o.plugin, 60);
  if (text) item.text = text;
  if (fix) { item.fix = fix; if (fixLabel) item.fixLabel = fixLabel; }
  if (plugin) item.plugin = plugin;
  return item;
}

/** The list with one item posted: a new id is added, a known one is updated in place. */
export function withItem(items: readonly BannerItem[], item: BannerItem): BannerItem[] {
  return items.some((i) => i.id === item.id) ? items.map((i) => (i.id === item.id ? item : i)) : [...items, item];
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
export const idList = strings;

/**
 * What the banner shows: broken first, then what needs him, then what is new; never a dismissed item, never an item of
 * a plugin that is switched off, and nothing new while new things are not announced. Empty = no banner.
 */
export function visibleItems(items: readonly BannerItem[], opts: { dismissed?: unknown; showNew?: unknown; pluginsOn?: readonly string[] | null } = {}): BannerItem[] {
  const gone = new Set(strings(opts.dismissed));
  const on = opts.pluginsOn ? new Set(opts.pluginsOn) : null;
  return items
    .filter((i) => !gone.has(i.id) && (opts.showNew !== false || i.kind !== 'new') && (!i.plugin || !on || on.has(i.plugin)))
    .map((i, n) => [i, n] as const)
    .sort(([a, x], [b, y]) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || x - y)
    .map(([i]) => i);
}

/** One plugin as the plugin list gives it. */
export interface PluginRow { folder: string; name?: string; enabled: boolean; server?: string; error?: string | null }

export const brokenId = (folder: string): string => `hub-banner.plugin.${folder}`;
export const newId = (folder: string): string => `hub-banner.new.${folder}`;
export const SERVER_ID = 'hub-banner.server';
export const STORAGE_ID = 'hub-banner.storage';
const nameOf = (p: PluginRow): string => p.name || p.folder;

/** Plugins that are switched on and didn't load: one broken item each. */
export function brokenPlugins(list: readonly PluginRow[]): BannerItem[] {
  return list.filter((p) => p.enabled && p.server === 'error').map((p) => ({
    id: brokenId(p.folder), kind: 'broken' as const, title: `${nameOf(p)} didn't load`,
    text: 'That part of your hub is not working right now.', fix: 'hubbanner.check', fixLabel: 'Check again', plugin: p.folder,
  }));
}

/**
 * What is new since the last read: the plugins switched on now that were not there before. The very first read has
 * nothing to compare with, so it announces nothing. `seen` is what to save for the next read.
 */
export function newPlugins(list: readonly PluginRow[], saved: unknown, self: string): { items: BannerItem[]; seen: string[] } {
  const on = list.filter((p) => p.enabled);
  const before = Array.isArray(saved) ? new Set(strings(saved)) : null;
  const items = before ? on.filter((p) => !before.has(p.folder) && p.folder !== self).map((p) => ({
    id: newId(p.folder), kind: 'new' as const, title: `New in your hub: ${nameOf(p)}`,
    text: 'You will find it in your settings, under Plugins.', fix: `settings.open:${p.folder}`, fixLabel: 'Show me', plugin: p.folder,
  })) : [];
  return { items, seen: [...new Set([...(before ?? []), ...on.map((p) => p.folder)])].sort() };
}

/** A string that is safe in an element id. */
export const slug = (id: string): string => id.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
