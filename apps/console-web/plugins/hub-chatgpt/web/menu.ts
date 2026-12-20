/** Application-menu entries this plugin adds (pure data: also read by apps/console-web/scripts/menu-reach.mts). */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'hub-chatgpt.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 54, items: [{
    id: 'chatgpt', label: 'ChatGPT', icon: 'sparkles',
    items: [
      { id: 'chatgpt-open', label: 'ChatGPT setup', icon: 'sparkles', action: 'nav:mcp-chatgpt' },
      { id: 'chatgpt-code', label: 'Make a connect code', icon: 'key', action: 'mcpchatgpt.code' },
      { id: 'chatgpt-copy', label: 'Copy the MCP server address', icon: 'copy', action: 'mcpchatgpt.copy-url' },
      { id: 'chatgpt-settings', label: 'ChatGPT connector settings', icon: 'settings', action: 'settings.open:hub-chatgpt' },
    ],
  }] },
];
