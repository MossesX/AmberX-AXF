/**
 * Watchdog (ai.amberx.axf.console.watchdog): the rules the VPS build watchdog holds the pipeline to.
 * Builds → Watchdog (`view:watchdog`); settings tab Settings → Plugins → Watchdog.
 *
 * Each rule is a panel on the page. First rule, Dec 5 2026: "Nothing dead may hold the line" (DeadLinePanel.tsx).
 */
import type { SettingsGroup } from '@console/axf/core';
import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { DeadLinePanel, DeadLineSettings, FOLDER, LAYOUT_DEFAULT, LAYOUT_KEY, RULE_TITLE, VIEW_ID } from './DeadLinePanel';
import { appMenu } from './menu';

const PLUGIN_ID = 'ai.amberx.axf.console.watchdog';
const LABEL = 'Watchdog';

/** How the page is laid out (UI Review choice set `watchdog-dead-line-layout`; assets/container carries the same ids). */
const pageGroup: SettingsGroup = {
  id: 'watchdog.page',
  label: 'Watchdog page',
  icon: 'layout',
  tab: 'watchdog',
  order: 20,
  description: 'How the Watchdog page shows the rule.',
  settings: [
    { key: LAYOUT_KEY, label: 'Layout', kind: 'choice', default: LAYOUT_DEFAULT, options: [{ value: 'card-first', label: 'Status card first' }, { value: 'log-first', label: 'Cleared log first' }, { value: 'compact', label: 'Compact' }],
      description: 'Status card first: the status and the settings on top, the cleared log under them. Cleared log first: the log on top. Compact: one status line, a dense log, the settings folded. On a phone every layout is one column.' },
  ],
};

function WatchdogView() {
  return (
    <div className="fx-stack fx-stack--lg axp-watchdog-page">
      <header className="fx-pagehead"><div><p className="fx-eyebrow">Builds</p><h1>Watchdog</h1><p className="fx-muted">The rules the build watchdog holds the pipeline to. It clears what it finds by itself and tells the phone.</p></div></header>
      <DeadLinePanel />
    </div>
  );
}

export const plugin: AxfWebLibrary = {
  id: PLUGIN_ID, // must equal plugin.json "id"
  label: LABEL,
  version: '0.1.0',
  builtWith: { model: 'fable', builtAt: '2026-12-06' },
  appMenu,
  // literal ids, titles and icons: scripts/control-inventory.mjs reads them (console_show / voice resolve the screen by name)
  views: { watchdog: { title: 'Watchdog', icon: 'shield', keywords: ['watchdog', 'dead', 'ghost', 'stuck', 'holder', 'cleared', 'rule', 'recovery'], render: () => <WatchdogView /> } },
  nav: { label: 'Builds', items: [{ id: VIEW_ID, label: LABEL, icon: 'shield', view: VIEW_ID }] },
  settings: [pageGroup],
  settingsTabs: [{ id: 'watchdog', label: 'Watchdog', icon: 'shield', order: 90, parent: 'plugins' }],
  settingsPanels: [
    { id: 'watchdog.dead-line', tab: 'watchdog', title: RULE_TITLE, icon: 'shield', order: 10, render: () => <DeadLineSettings /> },
    { id: 'watchdog.lifecycle', tab: 'watchdog', title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
};
