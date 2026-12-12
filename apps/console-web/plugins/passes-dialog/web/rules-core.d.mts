export type Decision = 'allow' | 'veto' | 'confirm' | 'deny';
export interface Rule { match: string; policy?: Decision; vetoSeconds?: number; off?: boolean }
export interface RuleView extends Rule { off: boolean; decides: number; sample: string[] }
export interface ServiceView {
  service: string; displayName: string; type: string; enabled: boolean; tools: number; own: number;
  counts: Record<Decision, number>; live: Rule[]; rules: RuleView[]; off: number; clearOwn: boolean; stale: boolean; changed: boolean;
}
export interface SaveBody { changes?: { service: string; tool: string; policy: null }[]; rules?: { service: string; rules: Rule[] }[]; reason: string }
export interface ApprovalRules {
  $axf: 'approval-rules@1'; ok: true; at: string; hub: string; available: boolean; message?: string;
  decisions: Decision[]; services: ServiceView[]; pending: number; off: number;
  draft: { by: string; at: string; reason: string } | null; save: SaveBody | null;
  hold: { default: number; min: number; max: number };
  canSave?: boolean; staged?: boolean;
}
export type StageOp =
  | { op: 'add'; service: string; rule: Partial<Rule> & { vetoSeconds?: number | string }; index?: number }
  | { op: 'edit'; service: string; index: number; rule: { match?: string; policy?: string | null; vetoSeconds?: number | string | null } }
  | { op: 'remove'; service: string; index: number }
  | { op: 'move'; service: string; index: number; to: number }
  | { op: 'toggle'; service: string; index: number; on?: boolean }
  | { op: 'set'; service: string; rules?: Rule[]; clearOwn?: boolean }
  | { op: 'clear-own'; service: string; on?: boolean }
  | { op: 'discard'; service?: string }
  | { op: 'saved' };
export const FRAME: 'approval-rules@1';
export const DRAFT_FRAME: 'approval-rules-draft@1';
export const DECISIONS: readonly Decision[];
export const HOLD_MIN: number;
export const HOLD_MAX: number;
export const HOLD_DEFAULT: number;
export const OPS: readonly string[];
export function matches(pattern: string, name: string): boolean;
export function ruleProblem(rule: unknown): string;
export function onRules(rules: Rule[]): Rule[];
export function lines(v: ApprovalRules): string[];
export function putRules(hub: string, body: SaveBody | null, opts?: { fetch?: typeof fetch }): Promise<{ ok: boolean; code?: string; message?: string }>;
