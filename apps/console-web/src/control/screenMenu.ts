/**
 * Every plugin screen is in the application menu (build whole-console-drivable-by-voice, s12).
 *
 * A plugin's own `appMenu` contribution is the normal way in (scripts/menu-reach.mts fails CI when a plugin with a page
 * has none). This is the runtime backstop: any screen a plugin registers that no menu item opens (`nav:<view>`) gets
 * one under Plugins › Screens, as a runtime contribution (rt.addAppMenuItems, never an edit of the app-menu asset),
 * so it is on screen and openable by name the moment it loads. The lister `scripts/plugin-screens.mjs` reports the
 * same gaps statically (menu entry, console_show address, names).
 */
import type { AxfRuntime, MenuItem } from '../axf/core';
import type { AppMenuContribution } from '../axf/core/engines/appmenu';

export const SCREEN_MENU_ID = 'console.plugin-screens';
export const SCREEN_MENU_MODULE = 'ai.amberx.axf.console.screens';

/** The views a list of menu items opens (`nav:<view>`, at any depth). */
export function menuNavTargets(items: readonly MenuItem[] | undefined, out = new Set<string>()): Set<string> {
  for (const it of items ?? []) {
    const a = typeof it.action === 'string' ? it.action : '';
    if (a.startsWith('nav:')) out.add(a.slice(4).split(/[/?#]/)[0]!);
    if (it.items?.length) menuNavTargets(it.items, out);
  }
  return out;
}

/** Views reached by the app-menu asset and every contribution except this module's own. */
export function reachedViews(asset: unknown, contributions: readonly AppMenuContribution[]): Set<string> {
  const out = new Set<string>();
  const menus = (asset as { menus?: { items?: MenuItem[] }[] } | null)?.menus ?? [];
  for (const m of menus) menuNavTargets(m.items, out);
  for (const c of contributions) if (c.id !== SCREEN_MENU_ID) menuNavTargets(c.items as MenuItem[], out);
  return out;
}

export interface ScreenDef { title: string; icon?: string }

/** The menu items for plugin screens no menu opens (sorted by title); empty when every one is reached. */
export function missingScreenItems(views: Record<string, ScreenDef>, reached: Set<string>): MenuItem[] {
  return Object.entries(views)
    .filter(([id, v]) => !reached.has(id) && !!v.title)
    .sort(([, a], [, b]) => a.title.localeCompare(b.title))
    .map(([id, v]) => ({ id: `screens.${id}`, label: v.title, ...(v.icon ? { icon: v.icon } : {}), action: `nav:${id}` }));
}

/** The contribution that adds them (null when there is nothing to add). */
export function screenMenuContribution(items: MenuItem[]): AppMenuContribution | null {
  if (!items.length) return null;
  return { id: SCREEN_MENU_ID, module: SCREEN_MENU_MODULE, menu: 'plugins', menuLabel: 'Plugins', path: [{ id: 'screens', label: 'Screens', icon: 'layers' }], order: 900, items };
}

/**
 * Keep the backstop current: `views()` answers the plugin screens registered now. Recomputed when the runtime changes
 * (a plugin loaded, enabled or removed), only touching the menu when the missing set changed. Returns a remover.
 */
export function installScreenMenu(rt: AxfRuntime, views: () => Record<string, ScreenDef>): () => void {
  let last = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sync = () => {
    const items = missingScreenItems(views(), reachedViews(rt.asset('app-menu').data, rt.appMenuContributed()));
    const key = items.map((i) => `${i.id}:${i.label}`).join('|');
    if (key === last) return;
    last = key;
    const c = screenMenuContribution(items);
    if (c) rt.addAppMenuItems(c); else rt.removeAppMenuItems(SCREEN_MENU_ID);
  };
  const off = rt.subscribe(() => { clearTimeout(timer); timer = setTimeout(sync, 250); });
  sync();
  return () => { off(); clearTimeout(timer); rt.removeAppMenuItems(SCREEN_MENU_ID); };
}
