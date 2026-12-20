import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { appMenu } from './menu';
import { FOLDER, MODULE, startHubThemes } from './themes';

/*
 * Themes for James's hub (Brett, Dec 20 2026): 20 ready-made colour themes, 10 light and 10 dark, picked from this
 * plugin's tab in his Plugins settings; the pick applies to every page of his app and survives a reload (themes.tsx).
 * Made for his app only: in Brett's console it registers no theme and adds no picker, only its Install & uninstall.
 */

export const plugin: AxfWebLibrary = {
  id: MODULE,
  label: "Themes (James's hub)",
  version: '1.0.0',
  register: (rt) => { startHubThemes(rt); },
  appMenu,
  settingsTabs: [{ id: FOLDER, label: "Themes (James's hub)", icon: 'palette', parent: 'plugins', order: 64, description: "Colour themes for James's hub only: install and uninstall." }],
  settingsPanels: [
    { id: 'hub-themes.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
};
