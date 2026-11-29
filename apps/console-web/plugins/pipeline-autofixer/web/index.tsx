/**
 * Pipeline Autofixer (autofix@1): the console screen that watches the VPS fix the build pipeline by itself.
 * Builds → Pipeline Autofixer (`view:pipeline-autofixer`); settings tab Settings → Plugins → Pipeline Autofixer.
 */
import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { AutofixerView, PLUGIN_ID, VIEW_ID } from './AutofixerView';
import { appMenu } from './menu';
import { FOLDER } from './useAutofix';

const LABEL = 'Pipeline Autofixer';

export const plugin: AxfWebLibrary = {
  id: PLUGIN_ID, // must equal plugin.json "id"
  label: LABEL,
  version: '0.1.0',
  appMenu,
  views: { [VIEW_ID]: { title: LABEL, icon: 'hammer', render: () => <AutofixerView /> } },
  nav: { label: 'Builds', items: [{ id: VIEW_ID, label: LABEL, icon: 'hammer', view: VIEW_ID }] },
  settingsTabs: [{ id: VIEW_ID, label: LABEL, icon: 'hammer', order: 90, parent: 'plugins' }],
  settingsPanels: [{ id: `${VIEW_ID}.lifecycle`, tab: VIEW_ID, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> }],
};
