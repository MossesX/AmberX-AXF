import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { appMenu } from './menu';
import { GALLERY_TITLE, GALLERY_VIEW, GalleryPage, registerGalleryActions } from './gallery';
import { SHARES_TITLE, SHARES_VIEW, SharesPage, registerShareActions, shareDialogs } from './share';

/*
 * James's photo and video gallery (split out of the MCP client plugin, Dec 2026): albums he makes, renames, reorders
 * and deletes, private albums locked with an optional PIN, and share links (open or with a password, optional expiry)
 * to an album or a single photo or video, each of which he can turn off. It shows what is in his Files. Its pages, nav
 * entries, menu entries, commands, dialog and settings tab are its own, so turning it off removes them all; links made
 * before the split keep their address (plugin.json deviceRouteAliases).
 */

const FOLDER = 'hub-gallery';

export const plugin: AxfWebLibrary = {
  id: 'ai.amberx.axf.console.hub-gallery',
  label: 'Gallery',
  version: '1.0.0',
  register: (rt) => { registerGalleryActions(rt); registerShareActions(rt); },
  appMenu,
  // design-ok: no page head. The pages moved unchanged from the MCP client plugin (Dec 2026 split: same pages for
  // James); adding page heads is a visible change that goes through UI Review as its own build.
  // literal id, title and icon: scripts/control-inventory.mjs and menu-reach read them
  views: { 'mcp-gallery': { title: 'Gallery', icon: 'grid', keywords: ['gallery', 'photos', 'videos', 'pictures', 'albums', 'private album', 'photo gallery', 'video gallery'], render: () => <GalleryPage /> },
    'mcp-shares': { title: 'Share links', icon: 'external', keywords: ['share', 'share links', 'public link', 'password link', 'shared albums'], render: () => <SharesPage /> } },
  dialogs: { ...shareDialogs },
  nav: { label: 'AI & agents', items: [{ id: GALLERY_VIEW, label: GALLERY_TITLE, icon: 'grid', view: GALLERY_VIEW }, { id: SHARES_VIEW, label: SHARES_TITLE, icon: 'external', view: SHARES_VIEW }] },
  settingsTabs: [{ id: FOLDER, label: 'Gallery', icon: 'grid', parent: 'plugins', order: 62, description: "James's gallery and share links: install and uninstall." }],
  settingsPanels: [
    { id: 'hub-gallery.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
};
