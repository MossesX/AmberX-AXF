import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { BANNER_SLOT, FOLDER, HubBanner, MODULE, startHubBanner } from './banner';
import { appMenu } from './menu';

/*
 * The banner of James's hub (Brett, Dec 20 2026): his own, not the Dev Console's. It shows only when something needs
 * him (a missing key or sign-in, anything broken, what is new), and any plugin posts an item to it with one framework
 * call (banner.tsx, items.ts). Made for his app only: in Brett's console it draws nothing and registers no command,
 * only its Install & uninstall.
 */

export const plugin: AxfWebLibrary = {
  id: MODULE,
  label: "Banner (James's hub)",
  version: '1.0.0',
  register: (rt) => { startHubBanner(rt); },
  // above every page of James's app; it draws nothing while nothing needs him, and nothing at all outside his app
  slots: { [BANNER_SLOT]: [{ id: 'hub-banner.items', order: 20, render: () => <HubBanner /> }] },
  appMenu,
  settingsTabs: [{ id: FOLDER, label: "Banner (James's hub)", icon: 'bell', parent: 'plugins', order: 65, description: "The banner of James's hub only: install and uninstall." }],
  settingsPanels: [
    { id: 'hub-banner.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
};
