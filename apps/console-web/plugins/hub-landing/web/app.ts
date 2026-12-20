/*
 * James's hub is its own app (hub-app@1, assets/james-app.json). His pages container (axhub-james-web) is built from
 * the Dev Console's code, so without this it would carry the Dev Console's application menu and every plugin's
 * application-menu items. The container names its app config (AXF_HUB_APP in assets/james-hub.compose.yml), the
 * plugin's open route hands it to the page (server/app_config.py, device/app) and this file applies it:
 *
 *   - the application menu is the app's own asset (no menus), never the Dev Console's: it is the app's default and
 *     its pick, so the Dev Console's menu entries don't exist there (not in the bar, not in search, not by voice)
 *   - no plugin's application-menu items: every contribution is taken off, also ones a plugin adds later
 *   - no application menu bar on any page (shell.css); the navigation menu is the only menu bar
 *   - right-click (long-press) menus, the nav menu and the admin panel are left as they are
 *
 * A console with no app config (Brett's) gets `{ app: null }` and nothing here runs. The last answer is remembered in
 * the browser so the next start applies it before the first paint instead of after the answer.
 */
import type { AxfRuntime } from '@console/axf/core';
import './shell.css';

/** The attribute the page root carries while an app config is in force; shell.css takes the menu bar off with it. */
export const APP_ATTR = 'data-axp-hub-app';
const REMEMBERED = 'axp-hub-landing.app';
const APP_URL = '/api/plugins/hub-landing/device/app';
/** Tries to put the app's own application menu back when something else moved it; a cap, so it can never loop. */
const MAX_PICKS = 5;

export interface HubApp {
  $axf: 'hub-app@1';
  id: string;
  name: string;
  appMenu: { show: boolean; contributions: boolean; asset: { type: 'app-menu'; id: string } & Record<string, unknown> };
}

/** A hub-app@1 document, or null for anything else (a console that is not a hub's app answers null). */
export function hubAppOf(raw: unknown): HubApp | null {
  const a = raw as Partial<HubApp> | null;
  const m = a?.appMenu;
  if (!a || a.$axf !== 'hub-app@1' || typeof a.id !== 'string' || !m || m.asset?.type !== 'app-menu' || typeof m.asset.id !== 'string') return null;
  return a as HubApp;
}

function remembered(): HubApp | null {
  try { return hubAppOf(JSON.parse(window.localStorage.getItem(REMEMBERED) ?? 'null')); } catch { return null; }
}

function remember(app: HubApp | null): void {
  try { if (app) window.localStorage.setItem(REMEMBERED, JSON.stringify(app)); else window.localStorage.removeItem(REMEMBERED); } catch { /* storage unavailable */ }
}

let inForce: string | null = null;

/** Put an app config in force on this page (once): its own application menu, no contributed items, no menu bar. */
export function applyHubApp(rt: AxfRuntime, app: HubApp): void {
  if (inForce) return;
  inForce = app.id;
  document.documentElement.setAttribute(APP_ATTR, app.id);
  const menu = app.appMenu.asset;
  const has = rt.registry.has('app-menu', menu.id) || rt.registry.register(menu, 'app', 'hub-landing').ok;
  // The app's own default: a look that names no application menu, and "back to default", land on this one.
  if (has) (rt.manifest.defaults as Record<string, string>)['app-menu'] = menu.id;
  let busy = false;
  let picks = 0;
  const hold = () => {
    if (busy) return;
    busy = true;
    try {
      if (!app.appMenu.contributions) for (const c of rt.appMenuContributed()) rt.removeAppMenuItems(c.id);
      if (has && rt.getState().active['app-menu'] !== menu.id && picks < MAX_PICKS) { picks++; rt.swapAll({ 'app-menu': menu.id }); }
    } finally { busy = false; }
  };
  hold();
  rt.subscribe(hold);
  rt.terminal.log('libraries', `${app.name}: its own app (${app.id}), no application menu`);
}

let started = false;

/** At start: apply what the browser remembers right away, then ask the container which app it is. */
export function startHubApp(rt: AxfRuntime): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  const before = remembered();
  if (before) applyHubApp(rt, before);
  void fetch(APP_URL, { cache: 'no-store', credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((body: { app?: unknown }) => {
      const app = hubAppOf(body.app);
      remember(app);
      if (app) applyHubApp(rt, app);
      // No app config any more (the browser remembered one from another container): the next start is the console's.
    })
    .catch(() => { /* no answer: what the browser remembered stays in force */ });
}
