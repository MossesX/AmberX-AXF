export type LogLevel = 'info' | 'ok' | 'warn' | 'error';
/** One line of a log panel: the shape the framework's log library is guessed to take over later. */
export interface LogLine {
  id: string;
  /** ms since the epoch; 0 when the entry had no time */
  at: number;
  level: LogLevel;
  /** short word drawn before the text (Decided, Changed, …) */
  tag: string;
  who: string;
  /** what the line is about (here: a rule id) */
  subject: string;
  text: string;
  /** label / value rows shown when the line is opened */
  detail: [string, string][];
}
export const LEVELS: LogLevel[];
export const ACTIONS: Record<string, { label: string; level: LogLevel }>;
export function timeOf(v: unknown): number;
export function whoOf(v: unknown): string;
export function entriesOf(answer: unknown): unknown[];
export function fromRuleDecisionLog(raw: unknown, i?: number): LogLine | null;
export function normaliseLog(answer: unknown): LogLine[];
export function filterLog(lines: LogLine[], f?: { q?: string; who?: string; subject?: string }): LogLine[];
export function whoList(lines: LogLine[]): string[];
