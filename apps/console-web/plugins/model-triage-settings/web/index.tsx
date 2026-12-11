/**
 * Model triage settings (rule 36): the triage gate's automatic / manual setting and its config screen (a tree of
 * builds → steps and rule groups, a grid of picks and rules). Builds → Model triage (`view:model-triage-settings`); settings
 * tab Settings → Plugins → Model triage (the page's layout, install & uninstall).
 */
import type { SettingsGroup } from '@console/axf/core';
import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { appMenu } from './menu';
import { FOLDER, LAYOUT_DEFAULT, LAYOUT_KEY, ModelTriageView, PLUGIN_ID, VIEW_ID } from './ModelTriageView';

const LABEL = 'Model triage';

/** The page's layout (UI Review choice set `model-triage-settings-layout`; the option ids are the container assets' ids). */
const settingsGroup: SettingsGroup = {
  id: 'model-triage-settings.page',
  label: 'Page',
  icon: 'sliders',
  tab: VIEW_ID,
  order: 10,
  description: 'How the Model triage page lays out its tree and grid.',
  settings: [
    { key: LAYOUT_KEY, label: 'Layout', kind: 'choice', default: LAYOUT_DEFAULT, options: [{ value: 'split', label: 'Tree beside the grid' }, { value: 'picker', label: 'One picker over the grid' }, { value: 'grouped', label: 'Tree beside the grid, steps grouped by rule' }],
      description: 'Tree beside the grid shows builds → steps and the rule groups on the left. One picker puts a single build or rule-group picker above a full-width grid. Grouped is the tree, with a build\'s steps grouped by the gate\'s rule that decided them.' },
  ],
};

export const plugin: AxfWebLibrary = {
  id: PLUGIN_ID, // must equal plugin.json "id"
  label: LABEL,
  version: '0.1.0',
  builtWith: { model: 'opus', builtAt: '2026-12-08' },
  appMenu,
  register(rt) {
    // voice and the command palette reach the page by name: model-triage-settings.open
    rt.actions.register('model-triage-settings.open', () => rt.navigate(VIEW_ID), { label: 'Open Model triage' });
  },
  // literal ids, titles and icons: scripts/control-inventory.mjs reads them
  views: { 'model-triage-settings': { title: 'Model triage', icon: 'sliders', keywords: ['model triage', 'model pick', 'automatic', 'manual', 'opus', 'fable', 'triage rules', 'rule 36'], render: () => <ModelTriageView /> } },
  nav: { label: 'Builds', items: [{ id: VIEW_ID, label: LABEL, icon: 'sliders', view: VIEW_ID }] },
  settings: [settingsGroup],
  settingsTabs: [{ id: 'model-triage-settings', label: 'Model triage', icon: 'sliders', order: 90, parent: 'plugins' }],
  settingsPanels: [{ id: `${VIEW_ID}.lifecycle`, tab: VIEW_ID, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> }],
};
