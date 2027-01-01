/** Types of framework/core/dropdown.mjs (dropdown@1; spec framework/spec/DROPDOWN.md). */

export declare const DROPDOWN: 'dropdown@1';
export declare const DROPDOWN_DEFAULTS: Readonly<{ searchAt: number; sheetAt: number; phoneMax: number; gap: number; minList: number; page: number }>;
export declare const DROPDOWN_WORDS: Readonly<Record<string, string>>;

export interface DropdownOptionInput { value: string; label?: string; group?: string; icon?: string; hint?: string; disabled?: boolean }
export interface DropdownOption { value: string; label: string; group: string; icon: string; hint: string; disabled: boolean; none: boolean }
export type DropdownRow = { kind: 'group'; label: string } | { kind: 'option'; index: number; pos: number; size: number };
export type DropdownValue = string | string[];
export type DropdownIntent = 'open' | 'close' | 'pick' | 'toggle' | 'move' | 'tab' | 'type' | 'none';
export interface DropdownPlace { side: 'below' | 'above'; top: number; left: number; width: number; maxHeight: number; hidden: boolean }
export interface Box { top: number; left: number; width: number; height: number }
export interface VoiceResult { value?: string; label?: string; clear?: boolean; error?: string; near?: string[] }

export declare function fold(text: unknown): string;
export declare function normalizeOptions(options: ReadonlyArray<DropdownOptionInput | string>, o?: { none?: string | boolean | null }): DropdownOption[];
export declare function matches(option: DropdownOption, query: string): boolean;
export declare function rowsOf(options: DropdownOption[], query?: string): DropdownRow[];
export declare function shownIndexes(rows: DropdownRow[]): number[];
export declare function moveActive(options: DropdownOption[], shown: number[], active: number, key: string, page?: number): number;
export declare function typeahead(options: DropdownOption[], shown: number[], active: number, typed: string): number;
export declare function keyIntent(key: string, state?: { open?: boolean; multiple?: boolean; inSearch?: boolean; alt?: boolean }): DropdownIntent;
export declare function pick(options: DropdownOption[], value: DropdownValue, index: number, o?: { multiple?: boolean }): { value: DropdownValue; close: boolean; changed: boolean };
export declare function summary(options: DropdownOption[], value: DropdownValue, o?: { multiple?: boolean; placeholder?: string }): { text: string; empty: boolean };
export declare function wantsSearch(count: number, search?: 'auto' | boolean, at?: number): boolean;
export declare function presentation(o: { width: number; count: number; sheet?: 'auto' | boolean; phoneMax?: number; sheetAt?: number }): 'list' | 'sheet';
export declare function placeList(o: { anchor: Box; bounds: Box; want: number; minWidth?: number; gap?: number; minList?: number }): DropdownPlace;
export declare function ariaOf(o: { open?: boolean; listId: string; label?: string; multiple?: boolean; activeId?: string | null; disabled?: boolean }): {
  field: Record<string, string>; list: Record<string, string>;
  option: (o: { selected: boolean; disabled: boolean; pos: number; size: number }) => Record<string, string>;
};
export declare function voicePick(options: DropdownOption[], spoken: string): VoiceResult;
export declare function timeOptions(o?: { step?: number; from?: string; to?: string; hours?: 12 | 24 }): { value: string; label: string }[];
export declare function monthGrid(o: { year: number; month: number; weekStart?: number; min?: string; max?: string }): { title: string; days: string[]; weeks: { date: string; day: number; inMonth: boolean; disabled: boolean }[][] };
export declare function shiftMonth(ym: string, by: number): string;
export declare function questionButtons(kind: 'question' | 'message', o?: { yes?: string; no?: string; ok?: string; danger?: boolean }): { buttons: { id: string; label: string; primary: boolean; danger?: boolean }[]; dismiss: string; focus: string };

export interface CreateDropdownOptions {
  options?: ReadonlyArray<DropdownOptionInput | string>;
  value?: DropdownValue;
  multiple?: boolean;
  none?: string | boolean | null;
  placeholder?: string;
  label?: string;
  title?: string;
  id?: string;
  describedBy?: string;
  invalid?: boolean;
  required?: boolean;
  disabled?: boolean;
  loading?: boolean;
  empty?: string;
  search?: 'auto' | boolean;
  /** a list this long or longer gets a search box (default DROPDOWN_DEFAULTS.searchAt) */
  searchAt?: number;
  sheet?: 'auto' | boolean;
  size?: 'sm';
  className?: string;
  /** no fx-input look: `className` styles the field */
  bare?: boolean;
  kind?: 'select' | 'time' | 'date';
  time?: { step?: number; from?: string; to?: string; hours?: 12 | 24 };
  min?: string;
  max?: string;
  weekStart?: number;
  minWidth?: number;
  page?: number;
  address?: string;
  command?: string;
  iconText?: (icon: string) => string;
  onChange?: (value: DropdownValue, option: DropdownOption | null) => void;
  /** the list closed (a pick, Escape, Back, a tap outside, the field gone); `refocus`: the focus went back to the field */
  onClose?: (refocus: boolean) => void;
  layer?: HTMLElement;
  within?: HTMLElement;
  doc?: Document;
}
export interface DropdownHandle {
  el: HTMLButtonElement;
  readonly address: string;
  label(): string;
  isConnected(): boolean;
  isOpen(): boolean;
  value(): DropdownValue;
  options(): DropdownOption[];
  open(): void;
  close(refocus?: boolean): void;
  setValue(v: DropdownValue): void;
  choose(v: string): { value?: DropdownValue; error?: string };
  say(spoken: string): VoiceResult | { value: DropdownValue };
  update(next: Partial<CreateDropdownOptions>): void;
  destroy(): void;
}
export declare function createDropdown(o?: CreateDropdownOptions): DropdownHandle;
/** What dresses a list as it opens and closes (the polish library's `dropdownDress`); null takes it off. */
export interface DropdownDress {
  opened?(panel: unknown, field: unknown, o: { sheet?: boolean }): void;
  closing?(panel: unknown, field: unknown, then: () => void, o: { sheet?: boolean; scrim?: unknown }): void;
  asked?(box: unknown, doc?: unknown): unknown;
  answered?(box: unknown, back: unknown, then: () => void, o: { doc?: unknown; origin?: unknown }): void;
}
export declare function setDropdownDress(dress: DropdownDress | null): void;
export declare function closeOpenDropdown(): boolean;
export declare function dropdownAt(address: string): DropdownHandle | null;
export declare function listDropdowns(): { address: string; label: string; value: DropdownValue }[];
export declare function askYesNo(o?: { title?: string; message?: string; yes?: string; no?: string; danger?: boolean; layer?: HTMLElement; doc?: Document }): Promise<boolean>;
export declare function tellMessage(o?: { title?: string; message?: string; ok?: string; layer?: HTMLElement; doc?: Document }): Promise<void>;
