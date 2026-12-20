/** Application-menu entries this plugin adds (pure data: also read by apps/console-web/scripts/menu-reach.mts). */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'mcp-client.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 50, items: [{
    id: 'mcp', label: 'MCP servers', icon: 'cloud',
    items: [
      { id: 'servers', label: 'MCP servers', icon: 'cloud', action: 'nav:mcp' },
      { id: 'settings', label: 'MCP server settings', icon: 'settings', action: 'settings.open:mcp' },
    ],
  }, {
    id: 'landing', label: 'Landing page', icon: 'home',
    items: [
      { id: 'landing-open', label: 'Landing page', icon: 'home', action: 'nav:mcp-landing' },
      { id: 'landing-edit', label: 'Edit the landing page', icon: 'edit', action: 'mcplanding.edit' },
      { id: 'landing-settings', label: 'Landing page settings', icon: 'settings', action: 'settings.open:mcp' },
    ],
  }, {
    id: 'files', label: 'Files', icon: 'folder',
    items: [
      { id: 'files-open', label: 'Files', icon: 'folder', action: 'nav:mcp-files' },
      { id: 'files-upload', label: 'Upload files', icon: 'upload', action: 'mcpfiles.upload' },
      { id: 'files-settings', label: 'File storage settings', icon: 'settings', action: 'settings.open:mcp' },
    ],
  }, {
    id: 'gallery', label: 'Gallery', icon: 'grid',
    items: [
      { id: 'gallery-photos', label: 'Photos', icon: 'eye', action: 'mcpgallery.photos' },
      { id: 'gallery-videos', label: 'Videos', icon: 'play', action: 'mcpgallery.videos' },
      { id: 'gallery-new-album', label: 'New album', icon: 'plus', action: 'mcpgallery.new-album' },
      { id: 'gallery-links', label: 'Share links', icon: 'external', action: 'nav:mcp-shares' },
    ],
  }, {
    id: 'chatgpt', label: 'ChatGPT', icon: 'sparkles',
    items: [
      { id: 'chatgpt-open', label: 'ChatGPT setup', icon: 'sparkles', action: 'nav:mcp-chatgpt' },
      { id: 'chatgpt-code', label: 'Make a connect code', icon: 'key', action: 'mcpchatgpt.code' },
      { id: 'chatgpt-copy', label: 'Copy the MCP server address', icon: 'copy', action: 'mcpchatgpt.copy-url' },
    ],
  }, {
    id: 'account', label: 'Your account', icon: 'user',
    items: [
      { id: 'account-password', label: 'Change password', icon: 'key', action: 'nav:mcp-account' },
      { id: 'account-settings', label: 'Account settings', icon: 'settings', action: 'settings.open:mcp' },
    ],
  }] },
];
