/** Application-menu entries this plugin adds (pure data: also read by apps/console-web/scripts/menu-reach.mts). */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'hub-files.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 52, items: [{
    id: 'files', label: 'Files', icon: 'folder',
    items: [
      { id: 'files-open', label: 'Files', icon: 'folder', action: 'nav:mcp-files' },
      { id: 'files-upload', label: 'Upload files', icon: 'upload', action: 'mcpfiles.upload' },
      { id: 'files-settings', label: 'File storage settings', icon: 'settings', action: 'settings.open:hub-files' },
    ],
  }] },
];
