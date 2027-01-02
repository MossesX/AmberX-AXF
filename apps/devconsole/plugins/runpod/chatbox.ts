/**
 * The RunPod app's chat box: a box at the bottom of every tab but Claude, to talk to Claude about what is on that
 * tab. What he types (Ask Claude) or says (Talk) opens the Claude tab with it, where Claude answers
 * (tabs/claude.ts: `chat.open` with the words, `chat.talk` to listen once).
 *
 * The app mounts it (app.ts) under every tab it applies to. While the chat is not connected here (no Claude tab set
 * with `useClaudeTab`), nothing is drawn: a box that leads nowhere is not shown.
 *
 * Pure: no DOM, nothing stored.
 */
import { CLAUDE_COMMAND_IDS, currentClaudeTab } from './tabs/claude';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Block = Record<string, any>;

/** The tabs that get no chat box: Claude is a chat already. */
export const CHATBOX_SKIPS: readonly string[] = Object.freeze(['claude']);

/** What the chat box is given for the tab in view. */
export interface ChatboxArgs {
  /** the tab's id */
  tab: string;
  /** the built-in tab's id, or the plugin the tab is of */
  builtin?: string;
  plugin?: string;
  narrow: boolean;
  /** the chat is connected (none = whether a Claude tab is set) */
  connected?: boolean;
  /** the app's id (commands are `<id>.chat.*`) */
  app?: string;
}

/** Whether a tab gets the chat box. Pure. */
export const hasChatbox = (a: Pick<ChatboxArgs, 'builtin'>): boolean => !(a.builtin && CHATBOX_SKIPS.includes(a.builtin));

/** What the box suggests, by the tab it is under. */
const HINTS: Readonly<Record<string, string>> = Object.freeze({
  pods: 'Ask about your pods, like "what is running" or "set up a 5090"',
  website: 'Ask about the website, like "read the website"',
  lessons: 'Ask about this lesson, like "why this step"',
  power: 'Ask about your power, like "what can my pods do"',
});

/** The chat box's page@1 blocks, drawn at the bottom of the tab. Pure. */
export function chatboxBlocks(args: ChatboxArgs): Block[] {
  const connected = args.connected ?? !!currentClaudeTab();
  if (!connected || !hasChatbox(args)) return [];
  const app = args.app ?? 'runpod';
  const addr = (id: string) => `view:amberx-desktop/panel:${app}/tab:${args.tab.replace(/[^A-Za-z0-9._=-]+/g, '-')}/button:${id}`;
  const from = args.builtin ?? args.plugin ?? args.tab;
  const placeholder = HINTS[args.builtin ?? ''] ?? 'Ask Claude about this tab, or say what pod you want';
  return [{
    kind: 'form', id: 'chatbox', label: 'Ask Claude', inline: !args.narrow,
    fields: [{ id: 'words', kind: 'text', label: 'Ask Claude', placeholder, max: 2000, wide: args.narrow, hint: 'Opens the Claude tab with what you typed. Never type a password, a card number or a key.' }],
    actions: [
      { id: 'chatbox-ask', label: 'Ask Claude', command: `${app}.${CLAUDE_COMMAND_IDS.open}`, args: { from }, fields: ['words'], tone: 'primary', icon: 'send', address: addr('chatbox-ask'), hint: 'Opens the Claude tab and sends it' },
      { id: 'chatbox-talk', label: 'Talk', command: `${app}.${CLAUDE_COMMAND_IDS.talk}`, args: { from }, icon: 'mic', address: addr('chatbox-talk'), hint: 'Opens the Claude tab and listens: say what you want' },
    ],
  }];
}
