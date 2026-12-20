import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { appMenu } from './menu';
import { CHATGPT_TITLE, CHATGPT_VIEW, ChatgptSetupPage, registerChatgptActions } from './chatgpt-setup';

/*
 * The ChatGPT connector for James's hub (split out of the MCP client plugin, Dec 2026): a ChatGPT-compatible MCP
 * endpoint over his Files (remote MCP with OAuth, the way ChatGPT connectors connect) and its setup page. Its page,
 * nav entry, menu entries, commands and settings tab are its own, so turning it off removes them all; a connector set
 * up before the split keeps its address (plugin.json deviceRouteAliases).
 */

const FOLDER = 'hub-chatgpt';

export const plugin: AxfWebLibrary = {
  id: 'ai.amberx.axf.console.hub-chatgpt',
  label: 'ChatGPT connector',
  version: '1.0.0',
  register: (rt) => { registerChatgptActions(rt); },
  appMenu,
  // design-ok: no page head. The pages moved unchanged from the MCP client plugin (Dec 2026 split: same pages for
  // James); adding page heads is a visible change that goes through UI Review as its own build.
  // literal id, title and icon: scripts/control-inventory.mjs and menu-reach read them
  views: { 'mcp-chatgpt': { title: 'ChatGPT', icon: 'sparkles', keywords: ['chatgpt', 'openai', 'connector', 'developer mode', 'mcp endpoint', 'oauth', 'search files'], render: () => <ChatgptSetupPage /> } },
  nav: { label: 'AI & agents', items: [{ id: CHATGPT_VIEW, label: CHATGPT_TITLE, icon: 'sparkles', view: CHATGPT_VIEW }] },
  settingsTabs: [{ id: FOLDER, label: 'ChatGPT connector', icon: 'sparkles', parent: 'plugins', order: 63, description: "The ChatGPT connector over James's Files: install and uninstall." }],
  settingsPanels: [
    { id: 'hub-chatgpt.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
};
