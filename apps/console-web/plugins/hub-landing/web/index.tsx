import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { appMenu } from './menu';
import { LANDING_TITLE, LANDING_VIEW, LandingPage, LandingSettingsPanel, registerLandingActions } from './landing';

/*
 * James's landing page (split out of the MCP client plugin, Dec 2026): the page his hub opens on, which he edits
 * himself on the page (title, text, theme colours, logo and picture from his Files, links and sections), or the
 * desktop launcher he can flip to instead (desktop.tsx). Its page, nav entry, menu entries, commands and settings tab are its own, so turning it off removes them all.
 */

const FOLDER = 'hub-landing';

export const plugin: AxfWebLibrary = {
  id: 'ai.amberx.axf.console.hub-landing',
  label: 'Landing page',
  version: '1.0.0',
  register: (rt) => { registerLandingActions(rt); },
  appMenu,
  // design-ok: no page head. The landing page is James's own start page: its title, text and picture are what he
  // set on it, so the console's page head would sit on top of his page (moved unchanged in the Dec 2026 split).
  // literal id, title and icon: scripts/control-inventory.mjs and menu-reach read them
  views: { 'mcp-landing': { title: 'Landing page', icon: 'home', keywords: ['landing', 'landing page', 'home page', 'start page', 'welcome', 'james', 'desktop', 'launcher', 'home screen', 'app icons', 'wallpaper'], render: () => <LandingPage /> } },
  nav: { label: 'AI & agents', items: [{ id: LANDING_VIEW, label: LANDING_TITLE, icon: 'home', view: LANDING_VIEW }] },
  settingsTabs: [{ id: FOLDER, label: 'Landing page', icon: 'home', parent: 'plugins', order: 60, description: "James's landing page: where it opens, install and uninstall." }],
  settingsPanels: [
    { id: 'hub-landing.page', tab: FOLDER, title: 'Landing page', icon: 'home', order: 10, render: () => <LandingSettingsPanel /> },
    { id: 'hub-landing.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
};
