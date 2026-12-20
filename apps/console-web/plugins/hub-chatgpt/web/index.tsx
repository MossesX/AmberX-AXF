import type { AxfRuntime } from '@console/axf/core';
import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { appMenu } from './menu';
import { CHATGPT_TITLE, CHATGPT_VIEW, ChatgptSetupPage, chatgptApi, registerChatgptActions } from './chatgpt-setup';

/*
 * The ChatGPT connector for James's hub (split out of the MCP client plugin, Dec 2026): a ChatGPT-compatible MCP
 * endpoint over his Files (remote MCP with OAuth, the way ChatGPT connectors connect) and its setup page. Its page,
 * nav entry, menu entries, commands and settings tab are its own, so turning it off removes them all; a connector set
 * up before the split keeps its address (plugin.json deviceRouteAliases).
 */

const FOLDER = 'hub-chatgpt';

/*
 * What ChatGPT needs from James goes to his hub's banner (the Banner plugin's one call: `hubbanner.post` with the item
 * as the payload, `hubbanner.clear:<id>` when it is fixed). The banner asks through this plugin's own
 * `mcpchatgpt.banner-check` command when it starts, so nothing here runs where there is no banner (Brett's console, or
 * the Banner plugin switched off): not connected yet = an item with a Connect button; the connector not answering = a
 * broken item.
 */
const NOT_CONNECTED = 'hub-chatgpt.connect';
const NOT_ANSWERING = 'hub-chatgpt.down';

export async function chatgptBannerCheck(rt: AxfRuntime): Promise<void> {
  if (!rt.actions.get('hubbanner.post')) return;
  const post = (item: Record<string, string>) => rt.dispatch('hubbanner.post', { payload: JSON.stringify({ ...item, plugin: FOLDER }) });
  let connected: boolean;
  try { connected = (await chatgptApi.setup()).connections.some((c) => c.connected); } catch {
    post({ id: NOT_ANSWERING, kind: 'broken', title: "The ChatGPT connector isn't answering", text: "ChatGPT can't read your files until it is back.", fix: 'mcpchatgpt.banner-check', fixLabel: 'Try again' });
    return;
  }
  rt.dispatch(`hubbanner.clear:${NOT_ANSWERING}`);
  if (connected) rt.dispatch(`hubbanner.clear:${NOT_CONNECTED}`);
  else post({ id: NOT_CONNECTED, kind: 'needs', title: "ChatGPT isn't connected", text: 'Connect it so ChatGPT can search and read your files.', fix: 'mcpchatgpt.open', fixLabel: 'Connect' });
}

/*
 * What James can say for ChatGPT goes to his hub's own command list (the landing plugin's one call: `mcpjames.voice`
 * with this plugin's commands as the payload). The list asks through this plugin's own `mcpchatgpt.voice-commands`
 * command, so nothing here runs where there is no list (Brett's console, or the landing plugin switched off). Every
 * button of the setup page can be said by its own name already; these are the names that work from any page.
 */
export const VOICE_COMMANDS = [
  { say: ['chatgpt', 'chatgpt setup', 'open chatgpt setup'], run: 'mcpchatgpt.open' },
  { say: ['connect chatgpt', 'make a connect code'], run: 'mcpchatgpt.code' },
  { say: ['copy the server address', 'copy the chatgpt address'], run: 'mcpchatgpt.copy-url' },
  { say: ['refresh chatgpt', 'read the chatgpt setup again'], run: 'mcpchatgpt.refresh' },
  { say: ['is chatgpt connected', 'check chatgpt'], run: 'mcpchatgpt.banner-check' },
  { say: ['disconnect {a}', 'disconnect chatgpt app {a}'], run: 'mcpchatgpt.disconnect:{a}', risky: true },
];

function registerVoiceCommands(rt: AxfRuntime): void {
  rt.actions.register('mcpchatgpt.voice-commands', () => {
    if (rt.actions.get('mcpjames.voice')) rt.dispatch('mcpjames.voice', { payload: JSON.stringify({ plugin: FOLDER, commands: VOICE_COMMANDS }) });
  }, { label: "ChatGPT: tell the hub's command list what James can say for it", effect: 'read' });
}

function registerBannerCheck(rt: AxfRuntime): void {
  rt.actions.register('mcpchatgpt.banner-check', () => void chatgptBannerCheck(rt), { label: "ChatGPT: tell the hub's banner whether it is connected", effect: 'read' });
}

export const plugin: AxfWebLibrary = {
  id: 'ai.amberx.axf.console.hub-chatgpt',
  label: 'ChatGPT connector',
  version: '1.0.0',
  register: (rt) => { registerChatgptActions(rt); registerBannerCheck(rt); registerVoiceCommands(rt); },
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
