export type SettingType = 'switch' | 'number' | 'text' | 'choice' | 'list' | 'json' | string;
/** One setting tied to at least one rule (settings-view@1 joined with its registered definition). */
export interface RuleSetting {
  key: string;
  plugin: string;
  id: string;
  label: string;
  description: string;
  type: SettingType;
  value: unknown;
  default: unknown;
  source: string;
  ownerOnly: boolean;
  rules: string[];
  options: string[];
  min?: number;
  max?: number;
  integer: boolean;
  maxLength?: number;
}
export type Parsed = { ok: true; value: unknown } | { ok: false; why: string };
export function ruleOrder(a: string, b: string): number;
export function ruleSettings(list: unknown, registry: unknown, rule?: string): RuleSetting[];
export function rulesOf(rows: RuleSetting[]): string[];
export function editText(row: RuleSetting, value?: unknown): string;
export function showValue(row: RuleSetting, value?: unknown): string;
export function parseEdit(row: RuleSetting, text: unknown): Parsed;
export function refusalText(status: number, body: unknown): string;
