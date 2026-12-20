/*
 * James's app has its own settings and its own plugins (Brett, Dec 20 2026: "Get rid of all the settings, everything...
 * get rid of the settings interface, everything. Give it its own. It has all kinds of shit in there, like theme. Get rid
 * of all that... We're gonna build our own stuff for it, its own plugins." Then: "Get rid of all the plugins. He's gonna
 * build his own."). From the same app config as the rest of his app (assets/james-app.json), once app.ts has marked
 * the page as James's app (APP_ATTR on the page root):
 *
 *   - no Dev Console plugin: the container switches every plugin that is not one of the app's own off
 *     (server/app_config.py, plugins.own), so the page never installs one, and none of their pages, commands, menu
 *     items or settings exist. A page that started before the switch reads the plugin list again, once.
 *   - none of the Dev Console's settings interface: every settings tab and every settings section that is not the
 *     app's own is taken off (Appearance and its theme pickers, the console's tabs, every plugin's tab, this plugin's
 *     console tab included), also ones added later. Only the tabs and their sections go: the values the framework's
 *     engines read keep their defaults.
 *   - one small settings tab of its own (settings.tab), drawn through the app's own settings asset: James's start
 *     screen, and the list of what is in his hub. The framework's settings interface draws it, so it carries the
 *     level toolbar (Simple / Basic / Developer / Administrator) like every settings interface.
 *   - every way into settings lands on that tab: `settings.open` with any tab (a plugin page's settings gear, a
 *     command, voice) opens James's settings, never a Dev Console tab.
 *
 * Brett's admin panel is not a settings tab here: the admin sign-in lands on it on the landing page (adminLog.tsx).
 * In Brett's console the page is never marked, so nothing here runs and his settings stay as they are.
 */
import { useEffect, useState } from 'react';
import { SETTINGS_TAB_DIALOG, type AxfRuntime } from '@console/axf/core';
import { Note } from '@console/axf/react';
import { LoadingSkeleton } from '@console/emptyState';
import { PLUGINS_CHANGED, fetchPluginStatus, type PluginStatus } from '@console/plugins';
import jamesApp from '../assets/james-app.json';
import { APP_ATTR } from './app';
import { LandingSettingsPanel } from './landing';

const MODULE = 'ai.amberx.axf.console.hub-landing';
const APP_URL = '/api/plugins/hub-landing/device/app';
/** The app's own settings tab: the only tab its settings interface has. */
export const JAMES_SETTINGS_TAB = jamesApp.settings.tab.id;
/** The app's own plugins (folders): the only plugins switched on in James's container. */
export const JAMES_PLUGINS: readonly string[] = jamesApp.plugins.own;
const OWN_TABS = new Set([JAMES_SETTINGS_TAB]);
const PANELS = { start: 'hub-landing.james.start', plugins: 'hub-landing.james.plugins' } as const;
/** How often a page that started with a Dev Console plugin installed reads the plugin list again. */
const MAX_RELOADS = 1;

/** The plugins that run in James's hub: his own, by name. Nothing here switches one on or off. */
export function JamesPluginsPanel() {
  const [list, setList] = useState<PluginStatus[] | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const load = () => void fetchPluginStatus().then((s) => { if (live) setList(s); });
    load();
    globalThis.addEventListener(PLUGINS_CHANGED, load);
    return () => { live = false; globalThis.removeEventListener(PLUGINS_CHANGED, load); };
  }, []);
  if (list === undefined) return <LoadingSkeleton rows={2} label="Loading what is in your hub" />;
  if (!list) return <Note tone="warning">The list of what is in your hub didn't load. Open settings again in a moment.</Note>;
  const on = list.filter((p) => p.enabled && JAMES_PLUGINS.includes(p.folder));
  if (!on.length) return <Note>Nothing is switched on in your hub yet.</Note>;
  return (
    <ul className="fx-stack fx-stack--tight" aria-label="What is in your hub" data-axf-target="panel:mcpjames.plugins">
      {on.map((p) => <li key={p.folder}><strong>{p.name}</strong> <span className="fx-small fx-muted">{p.version}</span></li>)}
    </ul>
  );
}

let inForce = false;
let reloads = 0;

/** Takes every settings tab and section that is not the app's own off, and puts the app's own tab in. */
function holdSettings(rt: AxfRuntime): void {
  const s = rt.settings;
  const tab = jamesApp.settings.tab;
  if (!s.getTab(tab.id)) s.addTab({ id: tab.id, label: tab.label, icon: tab.icon, order: 10, description: tab.description, module: MODULE });
  const own = new Set(s.panelsIn(tab.id).map((p) => p.id));
  if (!own.has(PANELS.start)) s.addPanel({ id: PANELS.start, tab: tab.id, title: 'Start screen', icon: 'home', order: 10, module: MODULE, render: () => <LandingSettingsPanel where="james" /> });
  if (!own.has(PANELS.plugins)) s.addPanel({ id: PANELS.plugins, tab: tab.id, title: 'What is in your hub', icon: 'package', order: 20, module: MODULE, render: () => <JamesPluginsPanel /> });
  for (const t of s.listTabs()) {
    if (OWN_TABS.has(t.id)) continue;
    for (const p of s.panelsIn(t.id)) s.removePanel(p.id);
    s.removeTab(t.id);
  }
}

/** Every way into settings opens James's own tab (a tab that is not his does not exist here). */
function ownSettingsActions(rt: AxfRuntime): void {
  const open = () => rt.openDialog(SETTINGS_TAB_DIALOG, { tab: JAMES_SETTINGS_TAB });
  rt.actions.register('settings.open', open, { label: "Open James's hub settings", params: true, effect: 'navigate', module: MODULE });
  rt.actions.register('mcplanding.settings', open, { label: "Open James's hub settings", effect: 'navigate', module: MODULE });
  rt.actions.register('mcpjames.settings', open, { label: "James's hub: open its settings", effect: 'navigate', module: MODULE });
}

/** A Dev Console plugin still installed on this page (it started before the container switched them off)? Read again. */
async function dropOtherPlugins(rt: AxfRuntime): Promise<void> {
  if (jamesApp.plugins.others !== false || reloads >= MAX_RELOADS) return;
  let status = await fetchPluginStatus();
  if (!status) return;
  const others = () => (status ?? []).filter((p) => !JAMES_PLUGINS.includes(p.folder));
  if (others().some((p) => p.enabled)) {
    // the container switches them off when it is asked which app it is
    await fetch(APP_URL, { cache: 'no-store', credentials: 'same-origin' }).catch(() => null);
    status = await fetchPluginStatus();
  }
  const installed = new Set(rt.libraries.map((l) => l.id));
  if (!others().some((p) => p.enabled || (p.id && installed.has(p.id)))) return;
  reloads++;
  globalThis.dispatchEvent(new Event(PLUGINS_CHANGED));
}

/** James's settings and plugins, applied to this page: no Dev Console settings tab, no Dev Console plugin. */
export function applyJamesSettings(rt: AxfRuntime): void {
  // the actions again on every install: the settings library registers its own first, so the app's stay the ones in use
  ownSettingsActions(rt);
  if (inForce) { holdSettings(rt); return; }
  inForce = true;
  let busy = false;
  const hold = () => {
    if (busy) return;
    busy = true;
    try { holdSettings(rt); } finally { busy = false; }
  };
  hold();
  // a tab or section a library adds later (plugins install after the first paint) goes the same way
  rt.settings.subscribe(hold);
  void dropOtherPlugins(rt);
  rt.terminal.log('libraries', `${jamesApp.name}: its own settings (${JAMES_SETTINGS_TAB}), no Dev Console settings tab and no Dev Console plugin`);
}

let rtSeen: AxfRuntime | null = null;

/** On every install (after startHubApp): apply as soon as app.ts marks the page as James's app, now or after the answer. */
export function startJamesSettings(rt: AxfRuntime): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const mine = () => root.getAttribute(APP_ATTR) === jamesApp.id;
  if (mine()) { applyJamesSettings(rt); return; }
  if (rtSeen === rt || typeof MutationObserver === 'undefined') return;
  rtSeen = rt;
  const seen = new MutationObserver(() => {
    if (!mine()) return;
    seen.disconnect();
    applyJamesSettings(rt);
  });
  seen.observe(root, { attributes: true, attributeFilter: [APP_ATTR] });
}
