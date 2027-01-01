/** Types for console-assets.mjs (console-assets@1): every screen of the new console as mapped assets. */

import type { AssetMaps } from './asset-map.mjs';

export const CONSOLE_ASSETS_CONTRACT: 'console-assets@1';
export const CONSOLE_APP: 'devconsole';
export const TITLE_BAR_MAP: { readonly id: 'title-bar'; readonly label: string; readonly plural: string; readonly assetTypes: readonly string[] };
export const WINDOW_FRAME_MAP: { readonly id: 'window-frame'; readonly label: string; readonly plural: string; readonly assetTypes: readonly string[] };
export const CONSOLE_OWN_MAPS: ReadonlyArray<{ readonly id: string; readonly label: string; readonly plural: string; readonly assetTypes: readonly string[] }>;

export const CONSOLE_ASSET_REFS: Readonly<{
  app: string; desktop: string; window: string; comingSoon: string; skinPreview: string; landing: string;
  sandbox: string; sandboxReview: string; sandboxReviews: string; sandboxHistory: string;
  settings: string; skinSample: string; toast: string;
  dock: string; editBar: string; levelBar: string; changesBar: string; skinBar: string; skinBack: string; skinSampleBar: string;
  tileArt: string; glyphs: string; dockDot: string; tweakState: string;
  settingsPlace: string; settingsSearch: string; contextMenu: string;
}>;

export interface ConsoleAssetPart { id: string; label: string; control?: string; element?: string }
export interface ConsoleAssetEntry {
  map: string; id: string; label: string; owner: string; in?: string;
  parts?: ConsoleAssetPart[]; holds?: string[];
  meta: { selector?: string; address?: string; layout?: SettingsLayout } & Record<string, unknown>;
}

export interface SettingsLayoutSection { id: string; label: string; settings: readonly string[] }
export type SettingsLayoutText = Readonly<Record<string, string>>;
export interface SettingsLayout {
  title: string;
  sections: readonly SettingsLayoutSection[];
  text: Record<string, SettingsLayoutText> & { reset: SettingsLayoutText; close: SettingsLayoutText };
}

export const APP_SETTINGS_LAYOUT: SettingsLayout;
export function fillText(text: unknown, vars?: Record<string, unknown>): string;
export function settingsPartId(section: string, key?: string): string;
export function consoleAssetEntries(): ConsoleAssetEntry[];
export function consoleAsset(ref: string): ConsoleAssetEntry | null;
export function registerConsoleAssets(maps: AssetMaps): { ok: boolean; problems: string[] };
export function settingsLayoutOf(entry: unknown, known?: readonly string[]): SettingsLayout;
