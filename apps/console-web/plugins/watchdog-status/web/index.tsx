/**
 * Watchdog status (watchdog-status@1): the console page that shows every watcher of the pipeline, the standing
 * sessions and the builds that stand still. Builds → Watchdog status (`view:watchdog-status`); settings tab
 * Settings → Plugins → Watchdog status (the page's layout, install & uninstall).
 */
import type { SettingsGroup } from '@console/axf/core';
import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { appMenu } from './menu';
import { FOLDER, LAYOUT_DEFAULT, LAYOUT_KEY, PLUGIN_ID, VIEW_ID, WatchdogStatusView } from './WatchdogStatusView';

const LABEL = 'Watchdog status';

/** The page's layout (UI Review choice set `watchdog-status-layout`; the option ids are the container assets' ids). */
const settingsGroup: SettingsGroup = {
  id: 'watchdog-status.page',
  label: 'Page',
  icon: 'shield',
  tab: VIEW_ID,
  order: 10,
  description: 'How the Watchdog status page lays out the watchers.',
  settings: [
    { key: LAYOUT_KEY, label: 'Layout', kind: 'choice', default: LAYOUT_DEFAULT, options: [{ value: 'table', label: 'Table: one row a watcher' }, { value: 'cards', label: 'Cards: one card a watcher' }, { value: 'attention', label: 'Needs a look first' }],
      description: 'Table shows every watcher as a grid row. Cards gives each watcher its own card with its last log line in full. Needs a look first gathers failed or stale watchers and stuck builds in one panel on top.' },
  ],
};

export const plugin: AxfWebLibrary = {
  id: PLUGIN_ID, // must equal plugin.json "id"
  label: LABEL,
  version: '0.1.0',
  builtWith: { model: 'fable', builtAt: '2026-12-06' },
  appMenu,
  register(rt) {
    // voice and the command palette reach the page by name, the same screen REST, MCP and the CLI read: watchdog-status.open
    rt.actions.register('watchdog-status.open', () => rt.navigate(VIEW_ID), { label: 'Open Watchdog status' });
  },
  // literal ids, titles and icons: scripts/control-inventory.mjs reads them (console_show / voice resolve the screen by name)
  views: { 'watchdog-status': { title: 'Watchdog status', icon: 'shield', keywords: ['watchdog', 'watcher', 'stale', 'stuck', 'layer 2', 'audit', 'check-in', 'recovery', 'standing sessions'], render: () => <WatchdogStatusView /> } },
  nav: { label: 'Builds', items: [{ id: VIEW_ID, label: LABEL, icon: 'shield', view: VIEW_ID }] },
  settings: [settingsGroup],
  settingsTabs: [{ id: 'watchdog-status', label: 'Watchdog status', icon: 'shield', order: 90, parent: 'plugins' }],
  settingsPanels: [{ id: `${VIEW_ID}.lifecycle`, tab: VIEW_ID, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> }],
};
