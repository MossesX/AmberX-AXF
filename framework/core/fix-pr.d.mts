// Types for fix-pr.mjs (fix-pr@1: red CI is fixed by its own PR off main; framework/spec/LANDING-LINE.md).
export type FixLinkState = 'fix-pending' | 'fix-open' | 'ci-red' | 'fix-landed';
export type FixFlowState = 'ci-red' | 'fix-pending' | 'fix-open' | 'fix-landed' | 'landing-on-fix';
/** On a fix build: the build whose one CI run was red, and which attempt this fix is. */
export interface FixFor { build: string; attempt: number; failedHead: string; failedChecks: string[] }
/** On the original build: one fix attempt. */
export interface FixPr { build: string; pr: number; branch: string; attempt: number; state: FixLinkState; at: string }
/** One fix attempt as every transport answers it. */
export interface FixPrView extends FixPr { n: number; label: string; tone: string; title: string; url: string; target: string; address: string }
/** fix-prs@1: the one answer REST, MCP, the CLI and voice give for a build. */
export interface FixPrsView {
  $axf: 'fix-prs@1'; build: string; title: string; fixFor: (FixFor & { title: string; target: string }) | null;
  fixPrs: FixPrView[]; count: number; state: FixFlowState | ''; label: string; tone: string; needsLook: boolean;
}
export const FIX_PRS_FRAME: 'fix-prs@1';
export const FIX_LINK_STATES: readonly FixLinkState[];
export const FIX_FLOW_STATES: readonly FixFlowState[];
export const FIX_STATE_LABEL: Readonly<Record<FixFlowState, string>>;
export const FIX_STATE_TONE: Readonly<Record<FixFlowState, string>>;
export const FIX_BANNER_AFTER: number;
export const FIXED_BY_PR: 'fixed-by-pr';
export const FIX_RULE_SAID: string;
export const FIX_RULE_AT: string;
export function isFixBuildId(id: unknown): boolean;
export function fixBuildTitle(build: string, n: number): string;
export const FIX_BRANCH_PREFIX: 'fix/';
/** The one maker of a fix build's branch: (original build, attempt), or (the fix build's own id). */
export function fixBranchName(build: unknown, attempt?: unknown): string;
export function isFixBranch(branch: unknown): boolean;
/** The older name of `fixBranchName(id)`. */
export function fixBranchOfId(id: unknown): string;
export function fixPrAddress(build: string, n: number): string;
export function fixPrTarget(build: string, n: number): string;
export function fixPrAddressOf<T>(address: T): T;
export function normFixFor(v: unknown): FixFor | null;
export function normFixPr(v: unknown): FixPr | null;
export function normFixPrs(v: unknown): FixPr[];
export function lastFixPr(b: unknown): FixPr | null;
export function nextFixAttempt(b: unknown): number;
export function fixNeedsLook(b: unknown): boolean;
export function withFixPr(list: unknown, link: unknown): FixPr[];
export function fixFlowState(b: unknown, opts?: { onFix?: boolean }): FixFlowState | '';
export function fixPrsView(b: unknown, opts?: { builds?: unknown[]; repoUrl?: string }): FixPrsView;
