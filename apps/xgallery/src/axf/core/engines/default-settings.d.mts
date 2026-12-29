export const DEFAULT_SETTINGS_CONTRACT: 'default-settings@1';
export const DEFAULT_SETTING_KEYS: Readonly<{
  skin: 'appearance.skin'; mode: 'appearance.mode';
  aboutName: 'about.name'; aboutVersion: 'about.version'; aboutBuild: 'about.build';
  reset: 'reset';
}>;
/** the shared look settings: on an app opened on its own, never on the desktop */
export const DEFAULT_LOOK_SETTINGS: readonly ['appearance.skin', 'appearance.mode'];
export const NOTIFICATION_SETTINGS: 'notify.*';
export const NOTIFICATION_KEY_PREFIX: 'notify.';
export function notificationSettingKey(typeId: string): string;
export const DEFAULT_SETTINGS_MODES: readonly ['light', 'dark'];
export const DEFAULT_SKIN_OPTION: 'default';

export type DefaultSettingKind = 'select' | 'segmented' | 'switch' | 'info' | 'action' | 'choice';
export const DEFAULT_SETTINGS_CONTROLS: Readonly<Record<DefaultSettingKind, string>>;
export const DEFAULT_SETTING_KINDS: Readonly<Record<string, DefaultSettingKind>>;
export const DEFAULT_SETTINGS_KNOWN: readonly string[];

export interface DefaultSettingsSection { id: string; label: string; settings: readonly string[] }
export interface DefaultSettingsLayout {
  title: string;
  sections: readonly DefaultSettingsSection[];
  /** the words of each setting (and of `notifications`, `reset`, `close`), by key */
  text: Readonly<Record<string, Readonly<Record<string, string>>>>;
}
export const DEFAULT_SETTINGS_LAYOUT: DefaultSettingsLayout;

export function fillSettingsText(text: unknown, vars?: Record<string, unknown>): string;
export function defaultSettingsPartId(section: string, key?: string): string;
export function defaultSettingKind(key: string): DefaultSettingKind | '';
export function defaultSettingsParts(layout?: DefaultSettingsLayout): Array<[id: string, label: string, control: string]>;
export function defaultSettingsLayoutOf(entry: unknown, known?: readonly string[]): DefaultSettingsLayout;
/** a layout as the desktop shows it: without the shared look settings, and without a section that held nothing else */
export function desktopSettingsLayoutOf(layout?: DefaultSettingsLayout): DefaultSettingsLayout;
export function aboutOf(app: unknown, hostBuild?: string): { name: string; version: string; build: string };
