import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { AdminPanel } from './adminLog';
import { startHubApp } from './app';
import { BackupsPanel } from './backups';
import { JamesHubPanel } from './desktop';
import { JAMES_CTX_SLOT, JamesContextMenu, startJamesApp } from './jamesContextMenu';
import { startJamesSettings } from './jamesSettings';
import { appMenu } from './menu';
import { LANDING_TITLE, LANDING_VIEW, LandingPage, LandingSettingsPanel, registerLandingActions } from './landing';
import { VIEW_AS_SLOT, ViewAsJamesBar, registerViewAsActions } from './viewAsJames';

/*
 * James's landing page (split out of the MCP client plugin, Dec 2026): the page his hub opens on, which he edits
 * himself on the page (title, text, theme colours, logo and picture from his Files, links and sections), or the
 * desktop launcher he can flip to instead (desktop.tsx). In his pages container the app is his own (app.ts,
 * jamesContextMenu.tsx, assets/james-app.json): no application menu, no top banner, no widgets, no toolbar, its own
 * look and its own right-click menu; none of the Dev Console's assets. No Dev Console plugin runs there and none of
 * the Dev Console's settings interface: his app has its own (jamesSettings.tsx): one tab with what matters to his app and a
 * Plugins section with one tab for every installed plugin. Nothing of Brett's is in it: no admin login, no admin
 * password. Its page, nav entry, menu entries, commands and settings tab are its own, so turning it off removes them all.
 * Everything in it is voice controlled through its own command list (jamesCommands.ts, started with his app): every
 * button, tab, setting and menu item by its own name, his plugins' commands, and none of the Dev Console's.
 * Brett sees all of it from his admin panel with View as James (viewAsJames.tsx): James's app as James sees it,
 * read-only, with Back to admin above every page.
 */

const FOLDER = 'hub-landing';

export const plugin: AxfWebLibrary = {
  id: 'ai.amberx.axf.console.hub-landing',
  label: 'Landing page',
  version: '1.0.0',
  // startHubApp: in James's pages container the app is his own (assets/james-app.json), so no application menu there.
  // startJamesApp: and no banner, widgets or toolbar, its own look and its own right-click menu (jamesContextMenu.tsx).
  // startJamesSettings: and no Dev Console plugin and its own settings interface (jamesSettings.tsx): his own tab and a
  // Plugins section with one tab per installed plugin. The settings tab and panels below are Brett's console's: in
  // James's app every one of them is taken off (the app config names none of them for his settings).
  register: (rt) => { registerLandingActions(rt); registerViewAsActions(rt); startHubApp(rt); startJamesApp(rt); startJamesSettings(rt); },
  // James's own right-click menu sits over the page frame; it draws nothing outside James's app.
  // View as James: while Brett's admin login is viewing James's app (read-only), Back to admin sits above every page.
  slots: { [JAMES_CTX_SLOT]: [{ id: 'hub-landing.james-context', render: () => <JamesContextMenu /> }], [VIEW_AS_SLOT]: [{ id: 'hub-landing.view-as-james', render: () => <ViewAsJamesBar /> }] },
  appMenu,
  // design-ok: no page head. The landing page is James's own start page: its title, text and picture are what he
  // set on it, so the console's page head would sit on top of his page (moved unchanged in the Dec 2026 split).
  // literal id, title and icon: scripts/control-inventory.mjs and menu-reach read them
  views: { 'mcp-landing': { title: 'Landing page', icon: 'home', keywords: ['landing', 'landing page', 'home page', 'start page', 'welcome', 'james', 'desktop', 'launcher', 'home screen', 'app icons', 'wallpaper'], render: () => <LandingPage /> } },
  nav: { label: 'AI & agents', items: [{ id: LANDING_VIEW, label: LANDING_TITLE, icon: 'home', view: LANDING_VIEW }] },
  settingsTabs: [{ id: FOLDER, label: 'Landing page', icon: 'home', parent: 'plugins', order: 60, description: "James's landing page: where it opens, install and uninstall." }],
  settingsPanels: [
    { id: 'hub-landing.page', tab: FOLDER, title: 'Landing page', icon: 'home', order: 10, render: () => <LandingSettingsPanel /> },
    // Brett's disclosed admin login (admin / admin, a new password on the first sign-in); its access log shows only to it.
    // Brett's console only: James's settings never carry it (jamesSettings.tsx), so his login cannot reach the admin password.
    { id: 'hub-landing.admin', tab: FOLDER, title: 'Admin login', icon: 'shield', order: 50, render: () => <AdminPanel /> },
    { id: 'hub-landing.james', tab: FOLDER, title: "James's hub", icon: 'user', order: 20, render: () => <JamesHubPanel /> },
    // James's nightly backups (plain .tar.gz on the VPS, not encrypted), restored from here (server/backup.py).
    { id: 'hub-landing.backups', tab: FOLDER, title: "James's backups", icon: 'download', order: 30, render: () => <BackupsPanel /> },
    { id: 'hub-landing.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
};
