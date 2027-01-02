/**
 * The RunPod app's strip: a line of what is going on (pods running, what they cost), drawn at the top of the app
 * above every tab, and a badge in its title bar.
 *
 * Empty for now: a later step of the RunPod build fills it. The app already mounts both (app.ts): the strip's blocks
 * go above the tab row, and its title bar values go in the page's `titleBar`. While they answer nothing, nothing is
 * drawn. The badge piece itself (`STRIP_BADGE`) joins the app's title bar in plugin.json when the strip is filled:
 * a title bar badge always shows a word, so it is left out while there is nothing to say.
 *
 * Pure: no DOM, nothing stored.
 */
import type { AppPodView } from './tabs/contract';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Block = Record<string, any>;

/** What the strip is given each time the app is drawn. */
export interface StripArgs {
  /** every pod of every open tab */
  pods: readonly AppPodView[];
  narrow: boolean;
}

/** The title bar piece the strip fills (plugin.json → titleBar), and the id its value goes under. */
export const STRIP_BADGE = Object.freeze({ kind: 'badge', id: 'pods', label: 'Pods', priority: 5 });

/** The strip's page@1 blocks, drawn above the tab row. None yet. */
export function stripBlocks(_args: StripArgs): Block[] {
  return [];
}

/** The strip's title bar values, by piece id (`{ pods: { text, tone } }`). None yet. */
export function stripTitleBar(_args: StripArgs): Record<string, unknown> {
  return {};
}
