/*
 * James's app uses none of the Dev Console's assets (Brett, Dec 20 2026: "No top banner, there's no widgets, there's no
 * application menu, the context menu needs to be for its own app. It's not supposed to use any pre-existing assets.").
 * web/app.ts takes the application menu off; this file does the rest, from the same app config
 * (assets/james-app.json), once app.ts has marked the page as James's app (APP_ATTR on the page root):
 *
 *   - no top banner, no plugin banners, no toolbar: those slots are hidden by the app's own default (and its skin), and
 *     james.css keeps them off the page whatever a saved choice says
 *   - no widgets: everything a plugin attaches to the banner or the toolbar is taken off, also what is attached later
 *   - its own look: the app's skin, light and dark colour themes, style theme and layout are assets of this app only
 *     (look.assets). They are registered here, they are the app's defaults and its picks, and a pick that is not one
 *     of them is put back, so changing a Dev Console skin or asset never changes James's app
 *   - its own right-click (long-press) menu: the Dev Console's context menu is hidden (nothing of it opens, no plugin
 *     items, no console search) and <JamesContextMenu> draws the app's own menu asset for the exact spot clicked
 *     (jamesSpots.ts): on a file its file actions, on a photo or video its gallery actions, on a desktop icon its icon
 *     actions, on a banner item fix / open / dismiss, on empty space the page's own actions and then his pages and his
 *     start screen. Only actions that exist and work right now are listed; a delete asks first, in the same box.
 *
 *   - its own voice commands (jamesCommands.ts): everything on his pages can be said, by its own name, and nothing of
 *     the Dev Console's. Something that deletes asks first in the same box as a delete in the menu (askFirst).
 *
 * The menu is the framework's (MenuList in the engine's context-menu box); james.css only hides. In Brett's console
 * the page is never marked, so nothing here runs and the component draws nothing.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { AssetType, AxfRuntime, MenuItem } from '@console/axf/core';
import { MenuList, MenuScroll, useMenuFit, useRuntime } from '@console/axf/react';
import jamesApp from '../assets/james-app.json';
import { APP_ATTR } from './app';
import { startJamesCommands } from './jamesCommands';
import { onPluginList, pluginOn } from './jamesSettings';
import { menuForSpot, spotAt, type Spot, type SpotItem } from './jamesSpots';
import { shellPages } from './shell';
import './james.css';

/** The attribute James's own menu box carries (its value: what was clicked); james.css lets only this box show. */
export const JAMES_CTX_ATTR = 'data-axp-hub-ctx';
/** The slot the menu is mounted in: the page frame, over the shell (index.tsx). */
export const JAMES_CTX_SLOT = 'app.frame.cover';

interface AssetDoc { type: string; id: string; data: Record<string, unknown> }
const CTX = jamesApp.contextMenu.asset as unknown as AssetDoc;
const CTX_DATA = CTX.data as { showIcons?: boolean; showShortcuts?: boolean; targets: Record<string, SpotItem[]> };
/** `from`: asset types the app also takes from its own plugins (a tag for the app, registered by a plugin that is on). */
interface LookFrom { plugins: string[]; tag: string }
const LOOK = jamesApp.look as unknown as { skin: string; defaults: Record<string, string>; from?: Record<string, LookFrom>; assets: AssetDoc[] };
/** Widget hosts whose attachments are taken off (the banner's and the toolbar's widgets). */
const WIDGET_HOSTS = ['banner', 'toolbar'] as const;
/** Caps on putting things back, so two parts that disagree can never loop. */
const MAX_FIXES = 5;
const MAX_DETACHES = 200;

let inForce = false;
const watchers = new Set<() => void>();
const watch = (fn: () => void) => { watchers.add(fn); return () => { watchers.delete(fn); }; };

/** James's app, applied to this page (once): no banner, no widgets, no toolbar, its own look and its own menu. */
export function applyJamesApp(rt: AxfRuntime): void {
  if (inForce) return;
  inForce = true;
  const has = (a: AssetDoc) => rt.registry.has(a.type as AssetType, a.id) || rt.registry.register(a, 'app', 'hub-landing').ok;
  // the themes, style and layout first: the skin names them
  const registered = [CTX, ...LOOK.assets].map((a) => [a, has(a)] as const).filter(([, ok]) => ok).map(([a]) => a);
  const own: Record<string, string[]> = {};
  for (const a of registered) (own[a.type] ??= []).push(a.id);
  // The app's own defaults: a look that names nothing, and "back to default", land on James's assets.
  const defaults = rt.manifest.defaults as Record<string, string>;
  for (const [t, id] of Object.entries(LOOK.defaults)) if (own[t]?.includes(id)) defaults[t] = id;
  const manifest = rt.manifest as { hidden?: string[] };
  manifest.hidden = [...new Set([...(manifest.hidden ?? []), ...jamesApp.hidden])];
  const skin = own.skin?.includes(LOOK.skin) ? LOOK.skin : '';
  let busy = false;
  let detaches = 0;
  let skins = 0;
  let picks = 0;
  let hides = 0;
  const hold = () => {
    if (busy) return;
    busy = true;
    try {
      for (const host of WIDGET_HOSTS) for (const w of rt.hostAttachments(host)) {
        if (detaches >= MAX_DETACHES) break;
        detaches++;
        rt.detachFromHost(host, `${w.type}:${w.id}`);
      }
      // Changing the saved look needs the right to (the admin's, James's); without it the picks below still hold.
      const may = rt.can('assets.swap') && !rt.lockedByAppearance('assets.swap') && !!rt.appLook();
      if (skin && may && rt.skinAt().id !== skin && skins < MAX_FIXES) { skins++; rt.useSkin(true, skin); }
      const active = rt.getState().active as Record<string, string | undefined>;
      const back: Record<string, string> = {};
      for (const [t, id] of Object.entries(LOOK.defaults)) if (own[t]?.includes(id) && !own[t].includes(active[t] ?? '') && !fromPlugin(rt, t, active[t])) back[t] = id;
      if (Object.keys(back).length && picks < MAX_FIXES) { picks++; rt.swapAll(back); }
      for (const t of jamesApp.hidden) if (rt.can('assets.swap') && !rt.slotHidden(t as AssetType) && hides < MAX_FIXES) { hides++; rt.setSlotHidden(t as AssetType, true); }
    } finally { busy = false; }
  };
  hold();
  rt.subscribe(hold);
  // a plugin switched off: what it gave the app (look.from) is no longer the app's own, so the default goes back on
  onPluginList(hold);
  // a delete in the menu asks first; voice, REST and MCP run the real command (it carries its own effect: destructive)
  rt.actions.register(ASK_ACTION, ([id = '']) => { asking?.(id); }, { label: "James's right-click menu: ask before a delete (the item's id)", params: true, effect: 'navigate' });
  // everything in his app can be said (his own command list); a delete by voice asks in the menu's question box
  startJamesCommands(rt, { ask: askFirst });
  for (const fn of watchers) fn();
  rt.terminal.log('libraries', `${jamesApp.name}: no banner, no widgets, no toolbar, its own look (${skin || 'its own themes'}) and its own right-click menu`);
}

/**
 * An asset the app takes from one of its own plugins (look.from): tagged for the app and registered by a plugin the
 * app names that is switched on. While the plugin list is still being read it counts, so a reload never drops a pick
 * before the list says the plugin is off.
 */
export function fromPlugin(rt: AxfRuntime, type: string, id: string | undefined): boolean {
  const rule = LOOK.from?.[type];
  if (!rule || !id) return false;
  const a = rt.registry.list(type as AssetType).find((x) => x.id === id) as ({ tags?: string[]; __origin?: string } & AssetDoc) | undefined;
  const origin = a?.__origin;
  if (!a || !origin || !a.tags?.includes(rule.tag) || !rule.plugins.includes(origin)) return false;
  return pluginOn(origin) !== false;
}

let started = false;

/** At start (after startHubApp): apply James's app as soon as app.ts marks the page as his, now or after the answer. */
export function startJamesApp(rt: AxfRuntime): void {
  if (started || typeof document === 'undefined') return;
  started = true;
  const root = document.documentElement;
  let seen: MutationObserver | null = null;
  const check = () => {
    if (root.getAttribute(APP_ATTR) !== jamesApp.id) return;
    seen?.disconnect();
    applyJamesApp(rt);
  };
  if (typeof MutationObserver !== 'undefined') {
    seen = new MutationObserver(check);
    seen.observe(root, { attributes: true, attributeFilter: [APP_ATTR] });
  }
  check();
}

/** The command a delete in the menu runs first: it asks (in the same box) before the real one runs. */
export const ASK_ACTION = 'hubctx.ask';

/**
 * The menu for what was clicked (jamesSpots.ts): on a file, a photo or video, an album, the viewer, a desktop icon or a
 * banner item only that thing's actions; on empty space the page's own, then his pages and his start screen. Only
 * items that work there: an action that is not registered (its plugin is off), a page that is switched off and the
 * start screen already on screen are left out, and a submenu with nothing left goes with them.
 */
export function jamesMenuFor(rt: AxfRuntime, spot: Spot): SpotItem[] {
  const known = new Set(rt.actions.list().map((a) => a.id));
  const pages = new Set(shellPages(rt).map((p) => p.id));
  return menuForSpot(CTX_DATA.targets, spot, { known, pages });
}

/** A delete asks first (the behaviour theme says whether deletes ask): its item runs the ask, which shows the question. */
function withAsk(rt: AxfRuntime, items: SpotItem[], asks: Map<string, { text: string; action: string }>): MenuItem[] {
  return items.map((i) => {
    if (i.items) return { ...i, items: withAsk(rt, i.items, asks) };
    const { confirm, ...rest } = i;
    if (!confirm || !i.action || !rt.confirmDelete()) return rest;
    asks.set(i.id, { text: confirm, action: i.action });
    return { ...rest, action: `${ASK_ACTION}:${i.id}` };
  });
}

interface Open { x: number; y: number; spot: Spot }
interface Ask { x: number; y: number; text: string; action: string }

let asking: ((id: string) => void) | null = null;
let askingFor: ((text: string, action: string) => void) | null = null;

/**
 * Ask before a command that deletes, in the menu's own question box (Yes, do it / No, keep it), for a delete that did
 * not come from the menu (a voice command). false = the box is not on the page, so nothing was asked and nothing runs.
 */
export function askFirst(text: string, action: string): boolean {
  if (!askingFor) return false;
  askingFor(text, action);
  return true;
}

/** James's own right-click (long-press) menu. Draws nothing, and listens to nothing, outside James's app. */
export function JamesContextMenu() {
  const rt = useRuntime();
  const on = useSyncExternalStore(watch, () => inForce, () => false);
  const [at, setAt] = useState<Open | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const asks = useRef(new Map<string, { text: string; action: string }>());
  const last = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const ref = useRef<HTMLDivElement>(null);

  // the ask a delete runs: the question opens where the menu was
  useEffect(() => {
    if (!on) return;
    asking = (id) => { const a = asks.current.get(id); if (a) setAsk({ ...last.current, ...a }); };
    // a delete asked for by voice: no pointer, so the question opens in the upper middle of the page
    askingFor = (text, action) => { setAt(null); setAsk({ x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight / 3), text, action }); };
    return () => { asking = null; askingFor = null; };
  }, [on]);

  useEffect(() => {
    if (!on) return;
    // typing fields keep the browser's own menu (paste, spelling); the menu itself is not a target
    const skip = (t: Element | null) => !t?.closest || !!t.closest(`input, textarea, [contenteditable="true"], [${JAMES_CTX_ATTR}]`);
    const open = (t: Element, x: number, y: number) => { setAsk(null); setAt({ x, y, spot: spotAt(t) }); };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let start: { x: number; y: number } | null = null;
    const onCtx = (e: MouseEvent) => {
      const t = e.target as Element | null;
      // a touch long-press also fires the browser's contextmenu: the timer below opens the menu, once
      if (start) { e.preventDefault(); e.stopPropagation(); return; }
      if (skip(t)) return;
      // James's menu only: nothing behind it (the Dev Console's menu, a plugin's own) gets the click
      e.preventDefault();
      e.stopPropagation();
      open(t!, e.clientX, e.clientY);
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t?.closest?.(`[${JAMES_CTX_ATTR}]`)) { setAt(null); setAsk(null); }
      if (e.pointerType !== 'touch' || skip(t)) return;
      start = { x: e.clientX, y: e.clientY };
      timer = setTimeout(() => open(t!, e.clientX, e.clientY), rt.behavior().interaction.longPressMs);
    };
    const cancel = (e: Event) => {
      const p = e as PointerEvent;
      if (start && e.type === 'pointermove' && Math.hypot(p.clientX - start.x, p.clientY - start.y) < Math.max(1, rt.behavior().interaction.dragThreshold)) return;
      clearTimeout(timer);
      start = null;
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setAt(null); setAsk(null); } };
    const close = () => { setAt(null); setAsk(null); };
    document.addEventListener('contextmenu', onCtx, true);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointermove', cancel, true);
    document.addEventListener('pointerup', cancel, true);
    // scrolling on a phone ends the touch with pointercancel (no move / up), so the timer stops there too
    document.addEventListener('pointercancel', cancel, true);
    document.addEventListener('scroll', cancel, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('contextmenu', onCtx, true);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointermove', cancel, true);
      document.removeEventListener('pointerup', cancel, true);
      document.removeEventListener('pointercancel', cancel, true);
      document.removeEventListener('scroll', cancel, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', close);
    };
  }, [rt, on]);

  // on screen: below-right of the pointer, flipped or shifted to fit (menu-fit@1), like every framework menu
  const box = at ?? ask;
  useMenuFit(ref, 'point', () => box && { left: box.x, right: box.x, top: box.y, bottom: box.y }, {}, [at, ask]);

  if (!on || !box) return null;
  if (ask) {
    const items: MenuItem[] = [{ id: 'ask-yes', label: 'Yes, do it', icon: 'check', action: ask.action }, { id: 'ask-no', label: 'No, keep it', icon: 'x' }];
    return (
      <div ref={ref} className="fx-ctx fx-popover" role="alertdialog" aria-label={ask.text} {...{ [JAMES_CTX_ATTR]: 'ask' }} style={{ left: ask.x, top: ask.y }} onContextMenu={(e) => e.preventDefault()}>
        <p className="fx-small">{ask.text}</p>
        <MenuList items={items} onDone={() => setAsk(null)} showIcons={CTX_DATA.showIcons !== false} showShortcuts={false} />
      </div>
    );
  }
  if (!at) return null;
  asks.current.clear();
  const items = withAsk(rt, jamesMenuFor(rt, at.spot), asks.current);
  if (!items.length) return null;
  return (
    <div ref={ref} className="fx-ctx fx-popover" {...{ [JAMES_CTX_ATTR]: at.spot.target }} style={{ left: at.x, top: at.y }} onContextMenu={(e) => e.preventDefault()}>
      <MenuScroll box={ref}>
        <MenuList items={items} onDone={() => { last.current = { x: at.x, y: at.y }; setAt(null); }} showIcons={CTX_DATA.showIcons !== false} showShortcuts={CTX_DATA.showShortcuts === true} />
      </MenuScroll>
    </div>
  );
}
