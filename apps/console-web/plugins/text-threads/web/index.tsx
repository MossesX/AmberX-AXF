import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { appMenu } from './menu';
import { FOLDER } from './api';
import TextThreadsView from './TextThreadsView';
import { TextThreadsSettings } from './Settings';
import './text-threads.css';

/** Text Threads: the threads made from SMS Backup & Restore uploads, their share links and imports (johnny.amberxai.com). */
export const plugin: AxfWebLibrary = {
  id: 'ai.amberx.axf.console.text-threads', // = plugin.json "id"
  label: 'Text Threads',
  version: '0.1.0',
  appMenu,
  views: { 'text-threads': { title: 'Text Threads', icon: 'list', render: () => <TextThreadsView /> } },
  nav: { label: 'Docs & media', items: [{ id: 'text-threads', label: 'Text Threads', icon: 'list', view: 'text-threads' }] },
  settingsTabs: [{ id: 'text-threads', label: 'Text Threads', icon: 'list', order: 90, parent: 'plugins' }],
  settingsPanels: [
    { id: 'text-threads.settings', tab: 'text-threads', title: 'Service', icon: 'settings', order: 10, render: () => <TextThreadsSettings /> },
    { id: 'text-threads.lifecycle', tab: 'text-threads', title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
};

export { TextThreadsView };
export * from './api';
