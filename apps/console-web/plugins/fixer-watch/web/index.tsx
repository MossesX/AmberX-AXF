/**
 * Fixer Watch (fixer-run@1): the console page that follows the autonomous VPS fixer live.
 * Builds → Fixer Watch (`view:fixer-watch`); settings tab Settings → Plugins → Fixer Watch.
 */
import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { registerActions, ROW_TARGET, rowMenu, VIEW_ID } from './contextMenu';
import { FixerWatchView, PLUGIN_ID } from './FixerWatchView';
import { appMenu } from './menu';
import { settingsGroup } from './Settings';
import { FOLDER } from './useFixerStream';

const LABEL = 'Fixer Watch';

export const plugin: AxfWebLibrary = {
  id: PLUGIN_ID, // must equal plugin.json "id"
  label: LABEL,
  version: '0.1.0',
  register: registerActions,
  appMenu,
  // literal ids, titles and icons: scripts/control-inventory.mjs reads them (console_show / voice resolve the screen by name)
  views: { 'fixer-watch': { title: 'Fixer Watch', icon: 'monitor', keywords: ['fixer', 'autonomous', 'live', 'terminal', 'plan', 'tree', 'cost', 'kill'], render: () => <FixerWatchView /> } },
  nav: { label: 'Builds', items: [{ id: VIEW_ID, label: LABEL, icon: 'monitor', view: VIEW_ID }] },
  // the plan tree's right-click menu (target fixer-watch-row, payload = the row id)
  contextMenu: [{ id: 'fixer-watch.row', target: ROW_TARGET, items: rowMenu }],
  settings: [settingsGroup],
  settingsTabs: [{ id: 'fixer-watch', label: 'Fixer Watch', icon: 'monitor', order: 90, parent: 'plugins' }],
  settingsPanels: [{ id: `${VIEW_ID}.lifecycle`, tab: VIEW_ID, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> }],
};
