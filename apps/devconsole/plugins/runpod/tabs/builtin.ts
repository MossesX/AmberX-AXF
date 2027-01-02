/**
 * The built-in tabs of the RunPod app, in the order they are shown: Claude, Pods, Website, Lessons, Power.
 *
 * Each is its own file exporting `{ title, ready, screen }`. A built-in that is not `ready` is not shown, and the app
 * opens on the first one that is. Settings is not a tab: it is the shared settings page (the gear, right-click,
 * Settings, or by voice), made by the framework from the app's plugin.json.
 *
 * A built-in tab is part of the app, not a plugin: it is always open and cannot be closed. Tabs a person adds are
 * plugins (runpod-tab@1, tabs/contract.ts).
 *
 * Pure: no DOM, nothing stored.
 */
import type { BusRun } from './contract';
import * as claude from './claude';
import * as pods from './pods';
import * as website from './website';
import * as lessons from './lessons';
import * as power from './power';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Block = Record<string, any>;

/** What a built-in tab's screen is given. */
export interface BuiltinScreenArgs {
  /** the tab's id */
  tab: string;
  /** the window's width, in CSS pixels */
  width?: number;
  /** drawn as a phone draws it */
  narrow: boolean;
  /** run a registered command through the shell */
  run: BusRun;
}

/** What a built-in tab's screen answers: its page@1 blocks, or its blocks and the one dialog it has up. */
export type BuiltinPage = Block[] | { blocks: Block[]; dialog?: Block | null };
/** A built-in tab's screen: the page@1 blocks drawn inside its tab (none = an empty tab). */
export type BuiltinScreen = (args: BuiltinScreenArgs) => BuiltinPage | Promise<BuiltinPage>;

export interface BuiltinTab {
  /** its id: the tab's id, and its file's name */
  id: string;
  title: string;
  /** shown only when ready */
  ready: boolean;
  screen: BuiltinScreen;
}

/** Every built-in tab, in the order they are shown. */
export const BUILTIN_TABS: readonly BuiltinTab[] = Object.freeze([
  { id: 'claude', ...claude },
  { id: 'pods', ...pods },
  { id: 'website', ...website },
  { id: 'lessons', ...lessons },
  { id: 'power', ...power },
].map((t) => Object.freeze({ id: t.id, title: t.title, ready: t.ready, screen: t.screen })));

/** The built-in tabs that are shown: the ready ones, in order. Pure. */
export const readyTabs = (tabs: readonly BuiltinTab[] = BUILTIN_TABS): BuiltinTab[] => tabs.filter((t) => t.ready === true);
