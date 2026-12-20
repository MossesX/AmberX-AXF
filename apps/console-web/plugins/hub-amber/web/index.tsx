import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { AmberWidget, FOLDER, MODULE, WIDGET_ID, WIDGETS_SLOT, startHubAmber } from './amber';
import { appMenu } from './menu';

/*
 * Follow Amber for James's hub (Brett, Dec 20 2026): his own copy of Brett's Follow Amber, scoped to his app, his
 * screens and his approvals (amber.tsx, core.ts). Its widget goes in his widgets bar through the bar's slot; with the
 * Widgets plugin gone the slot is gone and nothing is left of it. In Brett's console it draws nothing and registers no
 * command, only its Install & uninstall.
 */

export const plugin: AxfWebLibrary = {
  id: MODULE,
  label: "Follow Amber (James's hub)",
  version: '1.0.0',
  register: (rt) => { startHubAmber(rt); },
  slots: { [WIDGETS_SLOT]: [{ id: 'hub-amber.widget', order: 50, render: (p) => ((p as { shown?: (id: string) => boolean }).shown?.(WIDGET_ID) === false ? null : <AmberWidget />) }] },
  appMenu,
  settingsTabs: [{ id: FOLDER, label: "Follow Amber (James's hub)", icon: 'mic', parent: 'plugins', order: 67, description: "Follow Amber for James's hub only: install and uninstall." }],
  settingsPanels: [
    { id: 'hub-amber.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
};
