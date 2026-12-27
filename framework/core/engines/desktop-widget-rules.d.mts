/** desktop-widget@1: types of desktop-widget-rules.mjs (the contract of a desktop widget and its pure rules). */
export const DESKTOP_WIDGET_TYPE: 'desktop-widget';
export const DESKTOP_WIDGET_CONTRACT: 'desktop-widget@1';
export const DESKTOP_WIDGET_MAP: { readonly id: 'desktop-widget'; readonly label: string; readonly plural: string; readonly assetTypes: readonly string[] };
export const WIDGET_DESKTOP_OWNER: 'desktop';
export type WidgetSize = 'small' | 'wide' | 'tall' | 'large';
export type WidgetTone = 'neutral' | 'success' | 'warning' | 'danger' | 'accent';
export type WidgetAnchor = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';
export type WidgetForm = 'narrow' | 'wide';
export const WIDGET_SIZES: Readonly<Record<WidgetSize, { w: number; h: number; rows: number; label: string }>>;
export const WIDGET_SIZE_IDS: readonly WidgetSize[];
export const WIDGET_TONES: readonly WidgetTone[];
export const WIDGET_FOR: readonly ['everybody', 'owner'];
export const WIDGET_STARTS: readonly ['on', 'off'];
export const WIDGET_SETTING_TYPES: readonly ['switch', 'choice'];
export const WIDGET_ICONS: readonly string[];
export const WIDGET_ANCHORS: readonly WidgetAnchor[];
export const WIDGET_ANCHOR_LABEL: Readonly<Record<WidgetAnchor, string>>;
export const WIDGET_FORMS: readonly WidgetForm[];
export const WIDGET_NARROW_BELOW: number;
export const WIDGET_LIMITS: Readonly<{ name: number; text: number; label: number; value: number; rows: number; buttons: number; menu: number; pages: number; settings: number; options: number; refresh: readonly [number, number]; widgets: number }>;
export const WIDGET_ID_RE: RegExp;

export interface WidgetPress { command: string; args: Record<string, unknown> }
export interface WidgetRow extends Partial<WidgetPress> { id: string; label: string; value?: string; icon?: string; /** what its press is called (none = the row itself is pressed) */ press?: string }
export interface WidgetButton extends WidgetPress { id: string; label: string }
/** What a widget shows: any of the five, as data. */
export interface WidgetContent {
  text?: string;
  number?: { value: number | string; label?: string };
  state?: { label: string; tone: WidgetTone };
  rows?: WidgetRow[];
  buttons?: WidgetButton[];
  /** only a read answers the rest: what makes a widget a small card that is paged and put away */
  /** the glyph beside its words */
  icon?: string;
  /** which of how many this is, and the commands that go to the next and the one before (two presses, and a swipe) */
  pages?: { at: number; of: number; next?: WidgetPress; previous?: WidgetPress };
  /** the command its X runs, and what the X is called */
  close?: WidgetPress & { label: string };
  /** more lines in its menu, before Remove */
  menu?: Array<WidgetButton & { hint?: string }>;
  /** its box ends where what it shows ends, and on a narrow screen it never takes the whole width while it has a narrower size */
  snug?: true;
}
export type WidgetSetting =
  | { key: string; label: string; type: 'switch'; default: boolean; hint?: string }
  | { key: string; label: string; type: 'choice'; default: string; options: Array<{ id: string; label: string }>; hint?: string };
/** One desktop widget, as the desktop takes it. */
export interface DesktopWidget {
  id: string; name: string; icon: string;
  /** `desktop`, or the app or plugin that ships it */
  owner: string;
  sizes: WidgetSize[];
  shows?: WidgetContent;
  read?: WidgetPress;
  settings?: WidgetSetting[];
  for: 'everybody' | 'owner';
  /** seconds between two reads; 0 = when the desktop is drawn */
  refresh: number;
  starts: 'on' | 'off';
  family?: string[];
}
/** `data` of a desktop-widget asset. */
export type DesktopWidgetData = Partial<Omit<DesktopWidget, 'id' | 'name' | 'family'>> & { sizes: WidgetSize[] };
export interface WidgetGrid { cols: number; rows: number }
export type WidgetPlace = { anchor: WidgetAnchor } | { col: number; row: number; cols: number; rows: number };
export interface WidgetBox { id: string; size: WidgetSize; col: number; row: number; w: number; h: number; placed: boolean }
export interface WidgetFinding { widget: string; problem: string }

export function widgetForm(cols: number): WidgetForm;
export function widgetContent(raw: unknown): WidgetContent | null;
export function widgetAway(raw: unknown): boolean;
export function contentCommands(content: unknown): string[];
export function normalizeWidget(raw: unknown, envelope?: { id?: unknown; name?: unknown }): DesktopWidget | null;
export function shippedWidgets(owner: string, manifest: unknown): DesktopWidget[];
export function widgetsFromAssets(assets: readonly unknown[]): DesktopWidget[];
export function widgetLocalId(w: { owner: string; id: string }): string;
export function widgetDataErrors(raw: unknown, at?: string): string[];
export function desktopWidgetErrors(type: unknown, data: unknown): string[];
export function desktopWidgetSchemaProperties(): Record<string, unknown>;
export function widgetFindings(widgets: readonly unknown[], o?: { commands?: ReadonlySet<string> | readonly string[] }): WidgetFinding[];
export function manifestWidgetProblems(owner: string, manifest: unknown, commands?: readonly string[]): string[];
export function normalizeGrid(raw: unknown): WidgetGrid;
export function normalizePlace(raw: unknown): WidgetPlace | null;
export function fitSize(sizes: readonly string[], asked: unknown, grid: unknown, snug?: boolean): { size: WidgetSize; w: number; h: number };
export function layoutWidgets(items: ReadonlyArray<{ id: string; sizes: readonly string[]; size?: string; place?: unknown; rank?: number; snug?: boolean }>, grid: unknown, taken?: ReadonlyArray<{ col: number; row: number; w: number; h: number }>): WidgetBox[];
export function dropCell(col: number, row: number, w: number, h: number, grid: unknown): { col: number; row: number; cols: number; rows: number };
