/** Types for settings-iface-rules.mjs (settings-iface@1). */

export type SettingsIfaceKind = 'app' | 'asset' | 'plugin' | 'chrome';
export interface SettingsIfaceAssetLike { id: string; name?: string; description?: string; data?: Record<string, unknown> }
export interface SettingsIfaceChoice { id: string; name: string; description: string; isDefault: boolean }
export interface SettingsIfacePick { id: string | null; defaultId: string | null; locked: boolean; source: 'pick' | 'default' }

export const SETTINGS_IFACE_CONTRACT: 'settings-iface@1';
export const SETTINGS_IFACE_KINDS: SettingsIfaceKind[];
export const SETTINGS_IFACE_FIELD: 'builtFor';
export const SETTINGS_IFACE_DEFAULT_PREFIX: 'default-';
export const SETTINGS_IFACE_PLUGIN_SUFFIX: '-plugin';
export const SETTINGS_IFACE_KEY_PREFIX: 'axf.settings.iface.';
export const SETTINGS_IFACE_DEFAULT_DATA: Record<string, unknown>;

export function parseBuiltFor(v: unknown): { kind: SettingsIfaceKind; name: string } | null;
export function ifaceOwner(kind: string, name?: string): string | null;
export function builtForErrors(v: unknown): string[];
export function pluginIfaceName(moduleId: unknown): string;
export function ifaceDefaultId(owner: string, assetTypes?: readonly string[]): string | null;
export function ifaceKey(owner: string): string | null;
export function ownerOfIfaceKey(key: unknown): string | null;
export function builtForOf(asset: SettingsIfaceAssetLike | null | undefined, assetTypes?: readonly string[]): string;
export function ifaceDefaultAsset(owner: string, opts?: { label?: string; assetTypes?: readonly string[] }): { $axf: 'asset@1'; type: 'settings'; id: string; name: string; version: string; description: string; author: string; tags: string[]; data: Record<string, unknown> } | null;
export function ifaceChoices(owner: string, assets: readonly SettingsIfaceAssetLike[], assetTypes?: readonly string[]): SettingsIfaceChoice[];
export function ifacePick(saved: unknown, owner: string, assets: readonly SettingsIfaceAssetLike[], assetTypes?: readonly string[]): SettingsIfacePick;
export function ifaceSet(owner: string, which: unknown, assets: readonly SettingsIfaceAssetLike[], assetTypes?: readonly string[]): { value: string | null; error?: undefined } | { error: string; value?: undefined };
export function parseIfaceArgs(args: readonly unknown[]): { owner: string; which: string } | null;
export function layerIface(appData: unknown, ownData: unknown): Record<string, unknown>;
export function ifacePickList(saved: unknown): { owner: string; interface: string }[];

/** A gap the build engine found on an app (appDefaultsReport). */
export interface AppDefaultGap { need: string; message: string }
export const APP_MUST_HAVE: readonly string[];
export const APP_MAY_HAVE: readonly string[];
export function appHasLanding(manifest: unknown): boolean;
export function appDefaultsMissing<T extends AppDefaultGap>(missing: readonly T[], manifest: unknown): T[];

/* ---------------- the long page (settings-long-page@1) ---------------- */

export type SettingsIfaceLayout = 'tabs-top' | 'tabs-side' | 'list' | 'long-page';
export type LongPageStyle = 'pills';
export const LONG_PAGE_CONTRACT: 'settings-long-page@1';
export const SETTINGS_LONG_PAGE: 'long-page';
export const SETTINGS_BASE_LAYOUTS: readonly ('tabs-top' | 'tabs-side' | 'list')[];
export const SETTINGS_IFACE_LAYOUTS: readonly SettingsIfaceLayout[];
export const SETTINGS_PAGE_FIELD: 'page';
export const LONG_PAGE_FALLBACK: 'list';
export const LONG_PAGE_STYLES: readonly LongPageStyle[];
export const LONG_PAGE_DEFAULT_STYLE: LongPageStyle;
export const LONG_PAGE_ALL: '';
export const LONG_PAGE_TEXT: Readonly<{ all: string; search: string; none: string; empty: string; linked: string; hook: string }>;

/** A setting as an app lists it in a section: its key, or the key with the words the search reads. */
export type LongPageSettingIn = string | { key: string; label?: string; description?: string; text?: string };
/** A section as an app supplies it. */
export interface LongPageSectionIn {
  id: string; label?: string; icon?: string; description?: string;
  /** starts folded on the long page */
  collapsed?: boolean;
  settings?: readonly LongPageSettingIn[];
  /** keys of settings other sections own, shown here as hooks */
  hooks?: readonly string[];
  /** sub tabs: one bar inside the section */
  subs?: readonly { id: string; label?: string; icon?: string; settings?: readonly LongPageSettingIn[] }[];
}
export interface LongPageRow {
  kind: 'setting' | 'hook';
  key: string; label: string; description: string; text: string;
  /** the sub tab it is on ('' = the section itself) */
  sub: string;
  /** a hook: the section that owns the setting, its label and the sub tab the setting is on there */
  owner?: string; ownerLabel?: string; ownerSub?: string;
}
export interface LongPageIndex {
  contract: typeof LONG_PAGE_CONTRACT;
  sections: { id: string; label: string; icon: string; description: string; collapsed: boolean; rows: LongPageRow[]; subs: { id: string; label: string; icon: string }[] }[];
  /** setting key → the section that owns it */
  owner: Record<string, string>;
  subOf: Record<string, string>;
  /** section id → the sections it is linked to by a hook, either way */
  links: Record<string, string[]>;
}
export interface LongPageState {
  query: string;
  open: Record<string, boolean>;
  /** the sections open as tabs, in the order they were opened */
  tabs: string[];
  /** the tab on top; '' = the long page */
  active: string;
  sub: Record<string, string>;
  focus: { section: string; key: string; n: number } | null;
  /** how many times the focus was moved */
  seq: number;
}
export interface LongPageLink { id: string; label: string; open: boolean }
export interface LongPageTab { id: string; label: string; icon: string; active: boolean; page: boolean; linked: boolean }
export interface LongPageSectionView {
  id: string; label: string; icon: string; description: string;
  open: boolean; collapsible: boolean; tab: boolean;
  subs: { id: string; label: string; icon: string; active: boolean }[]; sub: string;
  rows: LongPageRow[]; empty: boolean; linked: LongPageLink[];
}
export interface LongPageView {
  contract: typeof LONG_PAGE_CONTRACT;
  search: { query: string; searching: boolean; matches: number };
  tabs: LongPageTab[];
  header: { id: string; label: string; icon: string; description: string; linked: LongPageLink[] } | null;
  sections: LongPageSectionView[];
  focus: { section: string; key: string; n: number } | null;
}

/** A settings interface the settings library offers. */
export interface SettingsInterface { id: string; label: string; asset: string; layout: SettingsIfaceLayout; style: LongPageStyle; aliases: readonly string[] }
export const SETTINGS_INTERFACES: readonly SettingsInterface[];
export function settingsInterface(id: unknown): SettingsInterface | null;
export function ifacePageOf(data: unknown): { layout: 'long-page'; style: LongPageStyle } | null;
export function ifaceLayoutOf(data: unknown): SettingsIfaceLayout | null;
export function ifacePageErrors(data: unknown): string[];
export function longPageIndex(sections: readonly LongPageSectionIn[] | unknown, extraHooks?: Record<string, readonly string[]> | null): LongPageIndex;
export function longPageStart(index: LongPageIndex): LongPageState;
export function longPageState(index: LongPageIndex, raw: unknown): LongPageState;
export function longPageToggle(index: LongPageIndex, state: unknown, sectionId: string): LongPageState;
export function longPageOpenTab(index: LongPageIndex, state: unknown, sectionId: string, key?: string): LongPageState;
export function longPageHook(index: LongPageIndex, state: unknown, key: string): LongPageState;
export function longPageSelect(index: LongPageIndex, state: unknown, tabId: string): LongPageState;
export function longPageCloseTab(index: LongPageIndex, state: unknown, tabId: string): LongPageState;
export function longPageSearch(index: LongPageIndex, state: unknown, query: string): LongPageState;
export function longPageSub(index: LongPageIndex, state: unknown, sectionId: string, subId: string): LongPageState;
export function longPageMatches(row: { label?: string; key?: string; description?: string; text?: string; ownerLabel?: string } | null | undefined, query: unknown): boolean;
export function longPageView(index: LongPageIndex, state: unknown): LongPageView;
