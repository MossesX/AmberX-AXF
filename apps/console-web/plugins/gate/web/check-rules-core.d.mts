export interface CheckRuleRule { text: string; pattern: string; check?: string; command?: string; direct?: boolean }
export interface CheckRuleCheck { id: string; file?: string; line?: number; command: string; applies: string[]; rules: CheckRuleRule[]; generates?: { command: string; outputs: string[] }[]; heavy?: boolean; inCi?: boolean; paths?: string[] }
export interface CheckRuleGenerator { command: string; outputs: string[]; checks?: string[]; paths?: string[] }
/** GET /api/plugins/build-orchestrator/check-rules[?paths=…] (check-rules@1, or selectFor's answer when paths are given). */
export interface CheckRulesDoc { ok?: boolean; $axf?: string; paths?: string[]; checks?: CheckRuleCheck[]; generators?: CheckRuleGenerator[]; rules?: CheckRuleRule[]; missing?: string[]; problems?: { file: string; line?: number; error: string }[]; message?: string }
export interface CheckRuleRow { id: string; text: string; pattern: string; check: string; command: string; file: string; heavy: boolean; direct: boolean }
export interface CheckRuleGroup { id: string; pattern: string; title: string; rows: CheckRuleRow[] }
export function ruleRows(doc: CheckRulesDoc | null | undefined): CheckRuleRow[];
export function runCommand(r: { command: string; heavy?: boolean }): string;
export function searchRows(rows: CheckRuleRow[], q: string): CheckRuleRow[];
export function groupRows(rows: CheckRuleRow[]): CheckRuleGroup[];
export function mustPass(doc: CheckRulesDoc | null | undefined): { checks: { id: string; command: string }[]; generators: { command: string; outputs: string[] }[] };
export function cleanPath(p: string): string;
