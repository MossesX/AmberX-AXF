/**
 * The RunPod app's chat box: a box at the bottom of every tab but Claude, to ask about what is on that tab.
 *
 * Empty for now: a later step of the RunPod build fills it. The app already mounts it (app.ts) under every tab it
 * applies to; while it answers nothing, nothing is drawn.
 *
 * Pure: no DOM, nothing stored.
 */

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
}

/** Whether a tab gets the chat box. Pure. */
export const hasChatbox = (a: Pick<ChatboxArgs, 'builtin'>): boolean => !(a.builtin && CHATBOX_SKIPS.includes(a.builtin));

/** The chat box's page@1 blocks, drawn at the bottom of the tab. None yet. */
export function chatboxBlocks(_args: ChatboxArgs): Block[] {
  return [];
}
