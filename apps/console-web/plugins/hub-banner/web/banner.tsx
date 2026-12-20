/*
 * James's banner (Brett, Dec 20 2026, voice: "Build a banner plugin too that will show any required keys or anything
 * broken. And new. New stuff."). His own, made for his app (axhub-james-web) only; it is not the Dev Console's banner
 * and uses none of it:
 *
 *   - it shows only when something needs him: a key or sign-in that is missing (with a button that fixes it), anything
 *     broken, and what is new. No items means nothing is drawn at all
 *   - any plugin posts an item with one framework call, rt.dispatch('hubbanner.post', { payload }), and takes it back
 *     with hubbanner.clear:<id> (items.ts has the contract); a plugin that has a `<its>.banner-check` command is asked
 *     when the banner starts and on Check again, so load order never matters
 *   - what the banner looks at itself: a plugin that is switched on and didn't load, the hub's server not answering,
 *     this browser's storage being full, and a plugin that is new in his hub (announced once)
 *   - Dismiss hides an item and it stays hidden after a reload; when the thing is fixed and breaks again it shows again
 *   - everything is a command (hubbanner.fix, .dismiss, .check, .restore, .show-new), so voice, REST and MCP do what
 *     the buttons do
 *
 * It sits in the page frame's top slot, above every page (index.tsx). Framework controls and engine classes only
 * (Note, Button, Switch; fx-row, fx-stack): no stylesheet. In Brett's console the page is never marked as James's app,
 * so nothing here runs and the component draws nothing.
 */
import { useState, useSyncExternalStore } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { Button, Note, Switch, useRuntime } from '@console/axf/react';
import { PLUGINS_CHANGED, fetchPluginStatus } from '@console/plugins';
import {
  APP_ATTR, APP_ID, CHECK_SUFFIX, KEYS, SERVER_ID, STORAGE_ID, brokenId, brokenPlugins, idList, itemOf, newPlugins, slug, visibleItems, withItem,
  type BannerItem, type Kind,
} from './items';

export const FOLDER = 'hub-banner';
export const MODULE = 'ai.amberx.axf.console.hub-banner';
/** The page frame's slot the banner is drawn in: above every page (the Dev Console's banners are not in his app). */
export const BANNER_SLOT = 'app.frame.top';
/** The banner's own settings section; the app config names it for James's tab of this plugin. */
export const SETTINGS_PANEL = 'hub-banner.settings';
const TITLE = 'Needs you';
/** How many items show before "Show more" (a phone screen stays usable). */
const FIRST = 3;
/** How many remembered ids are kept. */
const MAX_IDS = 200;

const isJames = (): boolean => typeof document !== 'undefined' && document.documentElement.getAttribute(APP_ATTR) === APP_ID;

/* ---------- one state for the banner, its settings and the commands ---------- */

interface State { on: boolean; items: BannerItem[]; pluginsOn: string[] | null }
let state: State = { on: false, items: [], pluginsOn: null };
const subs = new Set<() => void>();
const set = (patch: Partial<State>) => { state = { ...state, ...patch }; subs.forEach((f) => f()); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
/** "New" items that were already shown on an earlier visit: they are not shown a second time. */
let shownBefore = new Set<string>();

const saved = (rt: AxfRuntime, key: string): string[] => idList(rt.settings.get(key));
const save = (rt: AxfRuntime, key: string, ids: string[]): void => { if (ids.length) rt.settings.set(key, ids.slice(-MAX_IDS)); else rt.settings.clear(key); };

/** Every posted item (shown or not). */
export const allItems = (): readonly BannerItem[] => state.items;

/** What the banner shows right now. Empty = no banner. */
export function bannerItems(rt: AxfRuntime): BannerItem[] {
  if (!state.on) return [];
  return visibleItems(state.items, { dismissed: rt.settings.get(KEYS.dismissed), showNew: rt.settings.get(KEYS.showNew), pluginsOn: state.pluginsOn });
}

/** Post an item (an object or its JSON). A known id is updated; something new that was shown before stays away. */
export function post(rt: AxfRuntime, raw: unknown): boolean {
  const item = itemOf(raw);
  if (!item) return false;
  if (item.kind === 'new') {
    if (shownBefore.has(item.id)) return false;
    const shown = saved(rt, KEYS.shown);
    if (!shown.includes(item.id)) save(rt, KEYS.shown, [...shown, item.id]);
  }
  set({ items: withItem(state.items, item) });
  return true;
}

/** It is fixed: the item goes. A dismissal of it is forgotten, so it shows again if it comes back. */
export function clear(rt: AxfRuntime, id: string): boolean {
  const dismissed = saved(rt, KEYS.dismissed);
  if (dismissed.includes(id)) save(rt, KEYS.dismissed, dismissed.filter((x) => x !== id));
  if (!state.items.some((i) => i.id === id)) return false;
  set({ items: state.items.filter((i) => i.id !== id) });
  return true;
}

/** Hide one item (or every item on screen). It stays hidden after a reload. */
export function dismiss(rt: AxfRuntime, id?: string): number {
  const which = bannerItems(rt).filter((i) => !id || i.id === id);
  if (!which.length) return 0;
  // something new was shown once and never comes back; the rest is remembered as dismissed
  const news = new Set(which.filter((i) => i.kind === 'new').map((i) => i.id));
  const rest = which.filter((i) => i.kind !== 'new').map((i) => i.id);
  if (rest.length) save(rt, KEYS.dismissed, [...new Set([...saved(rt, KEYS.dismissed), ...rest])]);
  if (news.size) set({ items: state.items.filter((i) => !news.has(i.id)) }); else set({});
  return which.length;
}

/** Bring back every dismissed item that still needs him. */
export function restore(rt: AxfRuntime): void {
  save(rt, KEYS.dismissed, []);
  set({});
}

/** The command that fixes an item, when it exists right now (a button for a command that is gone would be dead). */
export function fixOf(rt: AxfRuntime, item: BannerItem): string | null {
  return item.fix && rt.actions.get(item.fix.split(':')[0] ?? '') ? item.fix : null;
}

/** Run an item's fix. Something new has been looked at then, so it goes. */
export function fix(rt: AxfRuntime, id: string): boolean {
  const item = state.items.find((i) => i.id === id);
  const action = item && fixOf(rt, item);
  if (!item || !action) return false;
  if (item.kind === 'new') dismiss(rt, item.id);
  return rt.dispatch(action);
}

function storageFull(): boolean {
  try {
    const k = 'axp-hub-banner.probe';
    globalThis.localStorage.setItem(k, '1');
    globalThis.localStorage.removeItem(k);
    return false;
  } catch (e) { return (e as { name?: string } | null)?.name === 'QuotaExceededError'; }
}

/**
 * Look at what needs him now: every plugin's own check (`<its>.banner-check`), then what the banner sees itself: this
 * browser's storage, the hub's server, plugins that didn't load and plugins that are new.
 */
export async function check(rt: AxfRuntime): Promise<void> {
  for (const a of rt.actions.list()) if (a.id.endsWith(CHECK_SUFFIX)) rt.dispatch(a.id);
  if (storageFull()) post(rt, { id: STORAGE_ID, kind: 'broken', title: "This browser's storage is full", text: 'What you pick here cannot be saved until some space is freed.', plugin: FOLDER });
  else clear(rt, STORAGE_ID);
  const list = await fetchPluginStatus().catch(() => null);
  if (!list) {
    post(rt, { id: SERVER_ID, kind: 'broken', title: "Your hub's server isn't answering", text: 'Some pages may not load until it is back.', fix: 'hubbanner.check', fixLabel: 'Try again', plugin: FOLDER });
    return;
  }
  clear(rt, SERVER_ID);
  set({ pluginsOn: list.filter((p) => p.enabled).map((p) => p.folder) });
  const broken = brokenPlugins(list);
  for (const i of state.items) if (i.id.startsWith(brokenId('')) && !broken.some((b) => b.id === i.id)) clear(rt, i.id);
  for (const b of broken) post(rt, b);
  const fresh = newPlugins(list, rt.settings.get(KEYS.plugins), FOLDER);
  if (fresh.seen.join() !== saved(rt, KEYS.plugins).join() || rt.settings.get(KEYS.plugins) === null) rt.settings.set(KEYS.plugins, fresh.seen);
  for (const n of fresh.items) post(rt, n);
}

/* ---------- what is drawn ---------- */

const TONE: Record<Kind, 'danger' | 'warning' | 'info'> = { broken: 'danger', needs: 'warning', new: 'info' };
const ICON: Record<Kind, string> = { broken: 'alert', needs: 'key', new: 'sparkles' };
const FIX_LABEL: Record<Kind, string> = { broken: 'Fix', needs: 'Fix', new: 'Open' };

/** Re-draws when the items change and when a saved choice (dismissed, announce new things) changes. */
function useBannerItems(rt: AxfRuntime): BannerItem[] {
  useSyncExternalStore(subscribe, () => state, () => state);
  useSyncExternalStore((l) => rt.settings.subscribe(l), () => `${saved(rt, KEYS.dismissed).join()}|${rt.settings.get(KEYS.showNew)}`, () => '');
  return bannerItems(rt);
}

/** Above every page of James's app while something needs him. Draws nothing otherwise, and nothing outside his app. */
export function HubBanner() {
  const rt = useRuntime();
  const items = useBannerItems(rt);
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  const list = all ? items : items.slice(0, FIRST);
  const more = items.length - list.length;
  return (
    <div role="region" aria-label={TITLE} data-axf-target="panel:hubbanner.items">
      <div className="fx-stack fx-stack--tight">
        {list.map((item) => {
          const action = fixOf(rt, item);
          return (
            <Note key={item.id} tone={TONE[item.kind]} icon={ICON[item.kind]}>
              <div className="fx-row fx-row--between fx-row--wrap">
                <span><strong>{item.title}</strong>{item.text ? ` ${item.text}` : ''}</span>
                <div className="fx-row">
                  {action && <Button tone="primary" size="sm" icon="chevron-right" id={`hubbanner-fix-${slug(item.id)}`} aria-label={`${item.fixLabel ?? FIX_LABEL[item.kind]}: ${item.title}`} onClick={() => fix(rt, item.id)}>{item.fixLabel ?? FIX_LABEL[item.kind]}</Button>}
                  <Button tone="quiet" size="sm" icon="x" id={`hubbanner-dismiss-${slug(item.id)}`} aria-label={`Dismiss: ${item.title}`} onClick={() => dismiss(rt, item.id)}>Dismiss</Button>
                </div>
              </div>
            </Note>
          );
        })}
        {(more > 0 || (all && items.length > FIRST)) && (
          <div className="fx-row">
            <Button tone="quiet" size="sm" icon={all ? 'chevron-up' : 'chevron-down'} id="hubbanner-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show ${more} more`}</Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** The banner's settings, in James's tab of this plugin: announce new things or not, dismissed items back, check again. */
export function HubBannerSettings() {
  const rt = useRuntime();
  const items = useBannerItems(rt);
  const hidden = saved(rt, KEYS.dismissed).length;
  const showNew = rt.settings.get(KEYS.showNew) !== false;
  return (
    <div className="fx-stack" data-axf-target="panel:hubbanner.settings">
      <p className="fx-muted">The bar at the top of your hub shows only when something needs you: a key or sign-in that is missing, something that is broken, or something new.</p>
      <Switch label="Tell me what is new" hint="A new plugin in your hub is announced once." checked={showNew} onChange={(v) => showNewThings(rt, v)} />
      <div className="fx-row fx-row--wrap">
        <Button size="sm" icon="refresh" id="hubbanner-check" onClick={() => void check(rt)}>Check again</Button>
        <Button size="sm" icon="eye" id="hubbanner-restore" disabled={!hidden} onClick={() => restore(rt)}>Show dismissed again</Button>
      </div>
      <span className="fx-small fx-muted">{items.length ? `${items.length} on screen` : 'Nothing needs you right now'}{hidden ? `, ${hidden} dismissed` : ''}.</span>
    </div>
  );
}

/** Announce new things, or not (the default is on). */
export function showNewThings(rt: AxfRuntime, on: boolean): void {
  if (on) rt.settings.clear(KEYS.showNew); else rt.settings.set(KEYS.showNew, false);
  set({});
}

/* ---------- in James's app only ---------- */

function registerActions(rt: AxfRuntime): void {
  const id = (parts: string[]) => parts.join(':');
  rt.actions.register('hubbanner.post', ([kind, itemId, ...title], ctx) => { post(rt, ctx.payload ?? { kind, id: itemId, title: title.join(':') }); },
    { label: "James's hub banner: post an item (payload: its JSON; or kind:id:title)", params: true, effect: 'write', module: MODULE });
  rt.actions.register('hubbanner.clear', (parts) => { clear(rt, id(parts)); }, { label: "James's hub banner: an item is fixed, take it off (its id)", params: true, effect: 'write', module: MODULE });
  rt.actions.register('hubbanner.dismiss', (parts) => { dismiss(rt, id(parts) || undefined); }, { label: "James's hub banner: dismiss an item (its id), or every item", params: true, effect: 'write', module: MODULE });
  rt.actions.register('hubbanner.fix', (parts) => { if (!fix(rt, id(parts))) rt.toast('Nothing to fix under that name.', 'warning', TITLE); }, { label: "James's hub banner: run an item's fix (its id)", params: true, effect: 'write', module: MODULE });
  rt.actions.register('hubbanner.check', () => { void check(rt); }, { label: "James's hub banner: check again what needs him", effect: 'read', module: MODULE });
  rt.actions.register('hubbanner.restore', () => { restore(rt); }, { label: "James's hub banner: show dismissed items again", effect: 'write', module: MODULE });
  rt.actions.register('hubbanner.show-new', ([v]) => { showNewThings(rt, v !== 'off'); }, { label: "James's hub banner: announce new things (on or off)", params: true, effect: 'write', module: MODULE });
}

/** The settings section already moved into James's tab for this plugin (the app moves it out of this plugin's console tab). */
function jamesHasPanel(rt: AxfRuntime): boolean {
  return rt.settings.listTabs().some((t) => rt.settings.panelsIn(t.id).some((p) => p.id === SETTINGS_PANEL));
}

let applied: AxfRuntime | null = null;
const later = (fn: () => void): void => { void Promise.resolve().then(fn); };

/** Once the page is James's app: the commands, the settings section, and a first look at what needs him. */
export function applyHubBanner(rt: AxfRuntime): void {
  registerActions(rt);
  if (!jamesHasPanel(rt)) {
    rt.settings.addPanel({ id: 'hub-banner.settings', tab: FOLDER, title: 'Banner', icon: 'bell', order: 10, module: MODULE, render: () => <HubBannerSettings /> });
  }
  // after every library has registered (this one may be installed before a plugin that has its own check)
  later(() => void check(rt));
  if (applied === rt) return;
  applied = rt;
  shownBefore = new Set(saved(rt, KEYS.shown));
  set({ on: true });
  // a plugin switched on or off: its items go or come, something new is announced
  globalThis.addEventListener?.(PLUGINS_CHANGED, () => void check(rt));
  rt.terminal.log('libraries', "Banner (James's hub): shows only when something needs him");
}

let watched: AxfRuntime | null = null;

/** On every install: in James's app now, or as soon as the page is marked as his. Anywhere else nothing happens. */
export function startHubBanner(rt: AxfRuntime): void {
  if (typeof document === 'undefined') return;
  if (isJames()) { applyHubBanner(rt); return; }
  if (watched === rt || typeof MutationObserver === 'undefined') return;
  watched = rt;
  const seen = new MutationObserver(() => {
    if (!isJames()) return;
    seen.disconnect();
    applyHubBanner(rt);
  });
  seen.observe(document.documentElement, { attributes: true, attributeFilter: [APP_ATTR] });
}
