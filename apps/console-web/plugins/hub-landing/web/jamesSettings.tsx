/*
 * James's app has its own settings interface and its own plugins (Brett, Dec 20 2026: "Get rid of all the settings,
 * everything... Give it its own." Then: "You gotta remove the section where he can set the admin password. Like, get
 * rid of all the settings. Build its own settings interface with stuff that's only relative to his app. But the
 * settings interface will have a section for plugins that has a tab for every plugin."). From the same app config as
 * the rest of his app (assets/james-app.json), once app.ts has marked the page as James's app (APP_ATTR on the root):
 *
 *   - no Dev Console plugin: the container switches every plugin that is not one of the app's own off
 *     (server/app_config.py, plugins.own), so the page never installs one, and none of their pages, commands, menu
 *     items or settings exist. A page that started before the switch reads the plugin list again, once.
 *   - nothing carried over from the Dev Console's settings interface: every settings tab and section the app did not
 *     make or name is taken off (Appearance and its pickers, the console's tabs, every plugin's console tab and its
 *     install and uninstall, Brett's admin login with its password, backups and deploy panel), also ones added later.
 *     Only the tabs and their sections go: the values the framework's engines read keep their defaults.
 *   - its own tab (settings.tab): what matters to his app, today the screen his hub opens on.
 *   - a Plugins section (settings.plugins.tab) with exactly one tab for every plugin installed in his hub: the app
 *     makes the tab (what the plugin is for, a button to its page) and moves in only the plugin sections the app
 *     config names for it (settings.plugins.tabs.<folder>.panels). A plugin that is switched off has no tab; its tab
 *     comes back when it is switched on.
 *   - the framework's settings interface draws it through the app's own settings asset, so it carries the level
 *     toolbar (Simple / Basic / Developer / Administrator) like every settings interface.
 *   - every way into settings lands here: `settings.open` with any tab (a plugin page's settings gear, a command,
 *     voice) opens James's settings (on that plugin's tab when it names one of his), never a Dev Console tab.
 *
 * The admin password is never in it: no section of the admin login is named in the app config, so James's login has
 * no way to it from settings. Brett's admin panel is where the admin sign-in lands, on the landing page (adminLog.tsx).
 * In Brett's console the page is never marked, so nothing here runs and his settings stay as they are.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { SETTINGS_ALL_DIALOG, type AxfRuntime, type SettingsTab } from '@console/axf/core';
import { Button, Note, useRuntime } from '@console/axf/react';
import { LoadingSkeleton } from '@console/emptyState';
import { PLUGINS_CHANGED, fetchPluginStatus, type PluginStatus } from '@console/plugins';
import jamesApp from '../assets/james-app.json';
import { APP_ATTR } from './app';
import { HomeSwitch } from './desktop';
import { landingPage } from './landing';

const MODULE = 'ai.amberx.axf.console.hub-landing';
const APP_URL = '/api/plugins/hub-landing/device/app';
/** The settings interface remembers the tab it showed last under this key (the framework's own; no engine reads it). */
const LAST_TAB = 'axf.settings.lastTab';
const SETTINGS_TAB_EVENT = 'axf:settings-tab';
/** What Brett's console calls its plugins tab: a caller that asks for it gets James's Plugins section. */
const CONSOLE_PLUGINS_TAB = 'plugins';

/** What the app config says about one plugin's tab. `from` is the plugin's tab in Brett's console; `panels` are the only sections taken from it. */
interface PluginTabDef { label: string; icon: string; from: string; panels: string[]; about: string; open?: string; openLabel?: string }
const PLUGIN_SECTION = jamesApp.settings.plugins.tab;
const PLUGIN_TABS = jamesApp.settings.plugins.tabs as Record<string, PluginTabDef>;
/** The app's own settings tab: what matters to his app. */
export const JAMES_SETTINGS_TAB = jamesApp.settings.tab.id;
/** The Plugins section of his settings: one tab under it for every installed plugin. */
export const JAMES_PLUGINS_TAB = PLUGIN_SECTION.id;
/** The app's own plugins (folders): the only plugins switched on in James's container. */
export const JAMES_PLUGINS: readonly string[] = jamesApp.plugins.own;
/** The id of a plugin's one tab in James's settings. */
export const jamesPluginTab = (folder: string): string => `${jamesApp.settings.plugins.tabPrefix}${folder}`;
const PANELS = { start: 'hub-landing.james.start', plugins: 'hub-landing.james.plugins', about: (folder: string) => `hub-landing.james.plugin.${folder}` } as const;
/** How often a page that started with a Dev Console plugin installed reads the plugin list again. */
const MAX_RELOADS = 1;

/** One installed plugin as James's settings show it: its folder, its one tab, and what the app config says about it. */
export interface InstalledPlugin extends PluginTabDef { folder: string; tab: string }

/** The plugins installed in James's hub: his own that are switched on, in the app config's order. */
export function installedPlugins(status: readonly PluginStatus[] | null | undefined): InstalledPlugin[] {
  const on = new Set((status ?? []).filter((p) => p.enabled).map((p) => p.folder));
  return JAMES_PLUGINS.flatMap((folder) => { const def = PLUGIN_TABS[folder]; return def && on.has(folder) ? [{ ...def, folder, tab: jamesPluginTab(folder) }] : []; });
}

/* ---------- the plugin list: one copy for the tabs and the panels ---------- */

let statusNow: PluginStatus[] | null | undefined;
const statusListeners = new Set<() => void>();
const pluginList = {
  get: (): PluginStatus[] | null | undefined => statusNow,
  set: (s: PluginStatus[] | null): void => { statusNow = s; for (const l of statusListeners) l(); },
  subscribe: (l: () => void) => { statusListeners.add(l); return () => { statusListeners.delete(l); }; },
  load: (): Promise<void> => fetchPluginStatus().then((s) => pluginList.set(s)),
};
const usePluginList = (): PluginStatus[] | null | undefined => useSyncExternalStore(pluginList.subscribe, pluginList.get);

/** Is one of James's plugins switched on right now? undefined while the plugin list hasn't been read yet (or didn't load). */
export function pluginOn(folder: string): boolean | undefined {
  const list = pluginList.get();
  return list ? list.some((p) => p.folder === folder && p.enabled) : undefined;
}
/** Call `fn` whenever the plugin list is read again (a plugin switched on or off). */
export const onPluginList = (fn: () => void): (() => void) => pluginList.subscribe(fn);

/* ---------- what the tabs show ---------- */

/** Runs one of James's own commands from a settings button: the settings dialog closes, the page it opens shows. */
function run(rt: AxfRuntime, action: string): void {
  rt.closeDialog();
  rt.dispatch(action);
}

/** His own tab: the screen his hub opens on, and the way to change what is on it. */
export function JamesStartPanel() {
  const rt = useRuntime();
  useEffect(() => { void landingPage.load(); }, []);
  return (
    <div className="fx-stack" data-axf-target="panel:mcpjames.start">
      <HomeSwitch where="james" />
      <div className="fx-row fx-row--wrap">
        <Button icon="edit" id="mcpjames-edit-landing" onClick={() => run(rt, 'mcplanding.edit')}>Edit the landing page</Button>
        <Button icon="grid" id="mcpjames-edit-desktop" onClick={() => run(rt, 'mcpdesktop.edit')}>Edit desktop</Button>
      </div>
    </div>
  );
}

/** The Plugins section's first page: what is installed in his hub, each with the way to its tab. Nothing here switches one on or off. */
export function JamesPluginsPanel() {
  const rt = useRuntime();
  const list = usePluginList();
  if (list === undefined) return <LoadingSkeleton rows={2} label="Loading what is in your hub" />;
  if (!list) return <Note tone="warning">The list of what is in your hub didn't load. Open settings again in a moment.</Note>;
  const on = installedPlugins(list);
  if (!on.length) return <Note>Nothing is switched on in your hub yet.</Note>;
  return (
    <ul className="fx-stack fx-stack--tight" aria-label="What is in your hub" data-axf-target="panel:mcpjames.plugins">
      {on.map((p) => (
        <li key={p.folder} className="fx-row fx-row--wrap">
          <Button size="sm" icon={p.icon} id={`mcpjames-plugin-${p.folder}`} onClick={() => rt.dispatch(`settings.open:${p.folder}`)}>{p.label}</Button>
          <span className="fx-small fx-muted">{p.about}</span>
        </li>
      ))}
    </ul>
  );
}

/** The top of one plugin's tab: what it is for, its version, and the way to its page. */
export function JamesPluginPanel({ folder }: { folder: string }) {
  const rt = useRuntime();
  const def = PLUGIN_TABS[folder];
  const version = (usePluginList() ?? []).find((p) => p.folder === folder)?.version;
  if (!def) return null;
  const { open } = def;
  return (
    <div className="fx-stack fx-stack--tight" data-axf-target={`panel:mcpjames.plugin.${folder}`}>
      <p className="fx-muted">{def.about}</p>
      <div className="fx-row fx-row--wrap">
        {open && <Button icon={def.icon} id={`mcpjames-plugin-open-${folder}`} onClick={() => run(rt, open)}>{def.openLabel ?? `Open ${def.label}`}</Button>}
        {version && <span className="fx-small fx-muted">Version {version}</span>}
      </div>
    </div>
  );
}

/* ---------- the settings interface: James's tabs only ---------- */

type OwnTab = Pick<SettingsTab, 'id' | 'label' | 'icon' | 'order' | 'description' | 'parent'>;

/** Every tab James's settings have for this plugin list: his own, the Plugins section, and one per installed plugin. */
export function jamesTabs(status: readonly PluginStatus[] | null | undefined): OwnTab[] {
  const app = jamesApp.settings.tab;
  return [
    { id: app.id, label: app.label, icon: app.icon, order: 10, description: app.description },
    { id: PLUGIN_SECTION.id, label: PLUGIN_SECTION.label, icon: PLUGIN_SECTION.icon, order: 20, description: PLUGIN_SECTION.description },
    ...installedPlugins(status).map((p, i) => ({ id: p.tab, label: p.label, icon: p.icon, order: 10 * (i + 1), description: p.about, parent: PLUGIN_SECTION.id })),
  ];
}

/** Plugin section id → the console tab it comes from, for every section the app config names for James. */
const NAMED_PANELS = new Map(Object.values(PLUGIN_TABS).flatMap((d) => d.panels.map((id) => [id, d.from] as const)));

const sameTab = (a: SettingsTab | undefined, b: OwnTab): boolean => !!a && a.label === b.label && a.icon === b.icon && a.order === b.order && a.description === b.description && a.parent === b.parent;

/**
 * Makes the settings interface James's: his tabs (jamesTabs) with the app's own sections and the plugin sections the
 * app config names, and nothing else. Every other tab and section is taken off, whoever added it.
 */
export function holdJamesSettings(rt: AxfRuntime, status: readonly PluginStatus[] | null | undefined): void {
  const s = rt.settings;
  const tabs = jamesTabs(status);
  for (const t of tabs) if (!sameTab(s.getTab(t.id), t)) s.addTab({ ...t, module: MODULE });
  /** tab id → the section ids that belong on it */
  const keep = new Map<string, Set<string>>(tabs.map((t) => [t.id, new Set<string>()]));
  const own = (tab: string, id: string, title: string, icon: string, render: () => unknown) => {
    keep.get(tab)?.add(id);
    if (!s.panelsIn(tab).some((p) => p.id === id)) s.addPanel({ id, tab, title, icon, order: 10, module: MODULE, render });
  };
  own(JAMES_SETTINGS_TAB, PANELS.start, 'Start screen', 'home', () => <JamesStartPanel />);
  own(JAMES_PLUGINS_TAB, PANELS.plugins, 'What is in your hub', 'package', () => <JamesPluginsPanel />);
  for (const plugin of installedPlugins(status)) {
    const { folder, tab } = plugin;
    own(tab, PANELS.about(folder), `About ${plugin.label}`, plugin.icon, () => <JamesPluginPanel folder={folder} />);
    // the plugin's own sections named for James move into its tab; they keep their plugin as the module
    for (const p of s.panelsIn(plugin.from)) if (plugin.panels.includes(p.id)) s.addPanel({ ...p, tab });
    for (const id of plugin.panels) keep.get(tab)?.add(id);
  }
  for (const t of s.listTabs()) {
    const mine = keep.get(t.id);
    // a section named for James waits (on no tab, so nowhere on screen) until its plugin's tab is there to take it
    for (const p of s.panelsIn(t.id)) if (!mine?.has(p.id) && !(!mine && NAMED_PANELS.get(p.id) === t.id)) s.removePanel(p.id);
    if (!mine) s.removeTab(t.id);
  }
}

/** The tab of James's settings a caller means: one of his tabs, or one of his plugins by folder or by its console tab. */
export function jamesTabFor(which: string | undefined, status: readonly PluginStatus[] | null | undefined): string {
  if (!which) return JAMES_SETTINGS_TAB;
  const tabs = new Set(jamesTabs(status).map((t) => t.id));
  if (tabs.has(which)) return which;
  if (which === CONSOLE_PLUGINS_TAB) return JAMES_PLUGINS_TAB;
  const plugin = installedPlugins(status).find((p) => p.folder === which || p.from === which);
  return plugin ? plugin.tab : JAMES_SETTINGS_TAB;
}

/** Every way into settings opens James's own settings interface (a tab that is not his does not exist here). */
function ownSettingsActions(rt: AxfRuntime): void {
  const open = (which?: string) => {
    const tab = jamesTabFor(which, pluginList.get());
    // which tab it shows: the interface's own last-tab memory, and the event for one that is already open
    rt.settings.set(LAST_TAB, tab);
    rt.openDialog(SETTINGS_ALL_DIALOG, {});
    globalThis.dispatchEvent?.(new CustomEvent(SETTINGS_TAB_EVENT, { detail: tab }));
  };
  rt.actions.register('settings.open', ([tab]) => open(tab || undefined), { label: "Open James's hub settings (on one of its tabs or plugins)", params: true, effect: 'navigate', module: MODULE });
  rt.actions.register('mcplanding.settings', () => open(), { label: "Open James's hub settings", effect: 'navigate', module: MODULE });
  rt.actions.register('mcpjames.settings', () => open(), { label: "James's hub: open its settings", effect: 'navigate', module: MODULE });
}

let inForce = false;
let reloads = 0;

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

/** James's settings and plugins, applied to this page: his own settings interface, no Dev Console plugin. */
export function applyJamesSettings(rt: AxfRuntime): void {
  // the actions again on every install: the settings library registers its own first, so the app's stay the ones in use
  ownSettingsActions(rt);
  if (inForce) { holdJamesSettings(rt, pluginList.get()); return; }
  inForce = true;
  let busy = false;
  const hold = () => {
    if (busy) return;
    busy = true;
    try { holdJamesSettings(rt, pluginList.get()); } finally { busy = false; }
  };
  hold();
  // a tab or section a library adds later (plugins install after the first paint) goes the same way
  rt.settings.subscribe(hold);
  // one tab per installed plugin: the tabs follow the plugin list, so switching a plugin off takes its tab off
  pluginList.subscribe(hold);
  void pluginList.load();
  globalThis.addEventListener?.(PLUGINS_CHANGED, () => void pluginList.load());
  void dropOtherPlugins(rt);
  rt.terminal.log('libraries', `${jamesApp.name}: its own settings interface (${JAMES_SETTINGS_TAB}, ${JAMES_PLUGINS_TAB} with a tab per installed plugin), nothing of the Dev Console's settings and no Dev Console plugin`);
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
