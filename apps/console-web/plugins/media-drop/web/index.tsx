/**
 * Media Drop console plugin (ai.amberx.axf.console.media-drop). The skeleton: its tab under Settings → Plugins with the
 * Voice Cut defaults and the Install & uninstall panel, and its entry in the Plugins menu. The page, uploads and Voice
 * Cut come in their own steps. Nothing outside this folder names the plugin: the console finds it by folder, and what
 * must be known outside is added by install.mjs and removed by uninstall.mjs (outside.mjs).
 */
import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { DEFAULTS, FOLDER, ID, KEYS } from './core';
import { appMenu } from './menu';

export const plugin: AxfWebLibrary = {
  id: ID,
  label: 'Media Drop',
  version: '0.1.0',
  appMenu,
  settingsTabs: [{ id: FOLDER, label: 'Media Drop', icon: 'upload', parent: 'plugins', order: 58, description: 'Uploads for Claude and the tools that work on them: Voice Cut defaults, install and uninstall.' }],
  settings: [{
    id: 'media-drop.voicecut', label: 'Voice Cut defaults', icon: 'cut', tab: FOLDER, order: 10,
    settings: [
      { key: KEYS.buffer, label: 'Buffer around each voice part (seconds)', kind: 'number', default: DEFAULTS.buffer, min: 0, max: 60, step: 1, description: 'Kept before and after every part where a voice is heard.' },
      { key: KEYS.mergeGap, label: 'Join parts closer than (seconds)', kind: 'number', default: DEFAULTS.mergeGap, min: 0, max: 120, step: 1, description: 'Voice parts nearer to each other than this count as one.' },
      { key: KEYS.sensitivity, label: 'Sensitivity', kind: 'slider', default: DEFAULTS.sensitivity, min: 0, max: 100, step: 5, description: 'Higher finds quieter voices and may let more music through.' },
    ],
  }],
  settingsPanels: [{ id: 'media-drop.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> }],
};
