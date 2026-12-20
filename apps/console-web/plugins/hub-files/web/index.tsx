import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { appMenu } from './menu';
import { FILES_TITLE, FILES_VIEW, FilesPage, FilesSettingsPanel, registerFilesActions } from './files';

/*
 * Files for James's hub (split out of the MCP client plugin, Dec 2026): resumable uploads of any size from phone and
 * browser, the Files page (see, rename, sort, search, delete) and a disk quota with a warning before it is full.
 * Its page, nav entry, menu entries, commands and settings tab are all its own, so turning it off removes them all.
 * The gallery, landing page and ChatGPT connector read Files through the capability axf.hub-files@1 (server side).
 */

const FOLDER = 'hub-files';

export const plugin: AxfWebLibrary = {
  id: 'ai.amberx.axf.console.hub-files',
  label: 'Files',
  version: '1.0.0',
  register: (rt) => { registerFilesActions(rt); },
  appMenu,
  // design-ok: no page head. The pages moved unchanged from the MCP client plugin (Dec 2026 split: same pages for
  // James); adding page heads is a visible change that goes through UI Review as its own build.
  // literal id, title and icon: scripts/control-inventory.mjs and menu-reach read them
  views: { 'mcp-files': { title: 'Files', icon: 'folder', keywords: ['files', 'file storage', 'upload', 'quota', 'storage', 'hub files'], render: () => <FilesPage /> } },
  nav: { label: 'AI & agents', items: [{ id: FILES_VIEW, label: FILES_TITLE, icon: 'folder', view: FILES_VIEW }] },
  settingsTabs: [{ id: FOLDER, label: 'Files', icon: 'folder', parent: 'plugins', order: 61, description: "James's Files: the storage quota, the warning point, install and uninstall." }],
  settingsPanels: [
    { id: 'hub-files.storage', tab: FOLDER, title: 'File storage', icon: 'folder', order: 10, render: () => <FilesSettingsPanel /> },
    { id: 'hub-files.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
};
