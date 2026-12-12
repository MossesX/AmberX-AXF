/**
 * Pipeline v1 console plugin (ai.amberx.axf.console.pipeline-v1): the real pipeline adapter for Build Studio
 * (build-pipeline@1), built one piece at a time. So far the server part is the splitter only; its page is Build
 * Studio's Orchestrator. Here: its settings tab with the Install & uninstall panel.
 */
import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { appMenu } from './menu';

const FOLDER = 'pipeline-v1';

export const plugin: AxfWebLibrary = {
  id: 'ai.amberx.axf.console.pipeline-v1',
  label: 'Pipeline v1',
  version: '0.1.0',
  provides: ['build-pipeline@1'],
  appMenu,
  settingsTabs: [{ id: FOLDER, label: 'Pipeline v1', icon: 'shuffle', parent: 'plugins', order: 44, description: 'The pipeline adapter Build Studio hands queued builds to (splitter only so far).' }],
  settingsPanels: [{ id: 'pipeline-v1.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> }],
};
