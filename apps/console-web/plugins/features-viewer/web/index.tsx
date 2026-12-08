import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { appMenu } from './menu';
import { FeaturesView, FOLDER, VIEW } from './ui';

export const plugin: AxfWebLibrary = {
  id: 'ai.amberx.axf.console.features-viewer', // must equal plugin.json "id"
  label: 'Features viewer',
  version: '0.1.0',
  appMenu,
  views: { [VIEW]: { title: 'Features', icon: 'list', render: () => <FeaturesView /> } },
  nav: { label: 'Framework', items: [{ id: VIEW, label: 'Features', icon: 'list', view: VIEW }] },
  settingsTabs: [{ id: FOLDER, label: 'Features viewer', icon: 'list', order: 90, parent: 'plugins' }], // a sub-tab of Settings → Plugins
  settingsPanels: [{ id: `${FOLDER}.lifecycle`, tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> }],
};
