/**
 * Pipeline Autofixer (autofix@1): the console screen that watches the VPS fix the build pipeline by itself.
 * Builds → Pipeline Autofixer (`view:pipeline-autofixer`); settings tab Settings → Plugins → Pipeline Autofixer.
 * Reached without the UI: console_show / console_open "pipeline autofixer" (or "autofixer"), REST POST
 * /api/console-control/focus {address: "view:pipeline-autofixer"}, `axf console focus view:pipeline-autofixer`, voice
 * "open the pipeline autofixer"; its state and actions are plugin commands (plugins.commands pipeline-autofixer/…).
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
  // literal title / icon / keywords: scripts/control-inventory.mjs reads them, so the screen has its address, icon and
  // names (console_show "autofixer", voice "open the pipeline autofixer") while no console is open too
  views: { 'pipeline-autofixer': { title: 'Pipeline Autofixer', icon: 'hammer', keywords: ['autofixer', 'autofix', 'pipeline fixer', 'fix the pipeline', 'pipeline 2.0', 'autofix session'], render: () => <AutofixerView /> } },
  nav: { label: 'Builds', items: [{ id: 'pipeline-autofixer', label: 'Pipeline Autofixer', icon: 'hammer', view: 'pipeline-autofixer' }] }, // literal ids: scripts/menu-reach.mts reads them (= VIEW_ID)
  settingsTabs: [{ id: 'pipeline-autofixer', label: 'Pipeline Autofixer', icon: 'hammer', order: 90, parent: 'plugins' }], // literal: the control inventory reads it
  settingsPanels: [{ id: `${VIEW_ID}.lifecycle`, tab: VIEW_ID, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> }],
};
