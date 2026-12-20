import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { BAR_SLOT, FOLDER, HubWidgets, MODULE, startHubWidgets } from './widgets';
import { appMenu } from './menu';

/*
 * The widgets bar of James's hub (Brett, Dec 20 2026): his own, not the Dev Console's. Clock, date, his hub's server
 * and axHub connection, and the widgets his other plugins add (his Follow Amber), each one switchable (widgets.tsx,
 * core.ts). Made for his app only: in Brett's console it draws nothing and registers no command, only its Install &
 * uninstall.
 */

export const plugin: AxfWebLibrary = {
  id: MODULE,
  label: "Widgets (James's hub)",
  version: '1.0.0',
  register: (rt) => { startHubWidgets(rt); },
  // above every page of James's app, above his banner (order 20)
  slots: { [BAR_SLOT]: [{ id: 'hub-widgets.bar', order: 10, render: () => <HubWidgets /> }] },
  appMenu,
  settingsTabs: [{ id: FOLDER, label: "Widgets (James's hub)", icon: 'layout', parent: 'plugins', order: 66, description: "The widgets bar of James's hub only: install and uninstall." }],
  settingsPanels: [
    { id: 'hub-widgets.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
};
