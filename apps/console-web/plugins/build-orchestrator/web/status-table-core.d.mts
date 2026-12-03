// Types for status-table-core.mjs (status-table@1, Pipeline 2.0).
import type { PipelineView, SplitInfo } from './pipeline-view-core.mjs';
export type BuildStatus = 'pending' | 'splitting' | 'split' | 'pulling-main' | 'assigning-models' | 'ready' | 'sending' | 'building' | 'build-complete' | 'merging-pr' | 'pr-pulling-main' | 'running-ci' | 'merging-main' | 'landed' | 'failed';
export type StepStatus = 'pending' | 'pulling-main' | 'ready' | 'sending' | 'building' | 'completed' | 'in-pr' | 'failed';
export type StepRow = { id: string; title: string; status: StepStatus; attempt: number; model: string; account: string; slot: string; prNumber: number; at: string; by: string; uid: string; splitBy: string; split: string; modelBy: string };
/** One fix attempt of a build (fix-pr@1), as the row draws it. */
export type FixLink = { attempt: number; build: string; pr: number; branch: string; state: 'fix-pending' | 'fix-open' | 'ci-red' | 'fix-landed'; label: string; tone: string; url: string; title: string; at: string; target: string; address: string };
/** The fix PRs of a build, or the build a fix build fixes. */
export type RowFix = { fixFor: { build: string; attempt: number; title: string; target: string; failedChecks: string[] } | null; chain: FixLink[]; state: string; label: string; tone: string; needsLook: boolean };
export type RowClash = { reason: string; answer: '' | 'run-all' | 'defer'; answeredBy: string; auto: boolean; canAnswer: boolean; runAllLabel: string; deferLabel: string; runAllLine: string; deferLine: string };
/** A merge right after a green fix PR that broke the smoke test on main and was reverted (builds@1 fixMergeFailure). */
export type RowFixMerge = { at: string; mergeSha: string; revertSha: string; revertShort: string; failed: string[]; fixBuild: string; fixTitle: string; fixStatus: string; fixLanded: boolean; line: string; target: string };
export type TableRow = { fixMerge?: RowFixMerge | null; clash?: RowClash | null; fix?: RowFix | null; id: string; title: string; status: BuildStatus; attempt: number; flow: string; emergency: boolean; emergencyBy: string; steps: StepRow[]; done: number; total: number; model: string; account: string; slot: string; prNumber: number; pr: string; branch: string; at: string; by: string; createdAt: string; updatedAt: string; number: string; view: PipelineView; split: SplitInfo | null; splitLabel: string };
export type TableFilter = { status?: string | string[]; queue?: boolean; landed?: boolean; account?: string; model?: string; date?: string; text?: string };
export const BUILD_STATUSES: readonly BuildStatus[];
export const FIX_MERGE_FAILED: 'fix-merge-failed';
export const PARKED_STATUSES: readonly string[];
export const QUEUE_VIEW: readonly string[];
export const TABLE_STATUSES: readonly string[];
export const STEP_STATUSES: readonly StepStatus[];
export const MERGE_QUEUE: readonly BuildStatus[];
export const TERMINAL: readonly BuildStatus[];
export const LEGACY_BUILD: Readonly<Record<string, BuildStatus | null>>;
export const DATE_RANGES: Readonly<Record<string, string>>;
export function statusLabel(status: string, attempt?: number): string;
export function isEmergency(b: unknown): boolean;
export function canSendEmergency(r: Pick<TableRow, 'flow' | 'emergency' | 'status'> | null | undefined): boolean;
export function buildStatus(b: unknown): BuildStatus | null;
export function stepStatus(s: unknown, build: BuildStatus | null): StepStatus;
export function attemptOf(x: unknown): number;
export function statusSince(x: unknown): string;
export function statusBy(x: unknown): string;
export function stepRow(s: unknown, build: BuildStatus | null, b?: unknown): StepRow;
export function prNumber(b: unknown): number;
export function buildRow(b: unknown, all?: unknown[]): TableRow | null;
export function ensureViews(rows: unknown[] | null | undefined): TableRow[];
export function tableRows(store: { builds?: unknown[] } | null | undefined): TableRow[];
export function filterOptions(rows: TableRow[]): { counts: Record<BuildStatus, number>; accounts: string[]; models: string[] };
export function filterRows(rows: TableRow[], f?: TableFilter, now?: number): TableRow[];
export function formatElapsed(ms: number | null): string;
export function timers(r: { status: string; at: string; createdAt: string }, now?: number): { inStatus: number | null; total: number | null };
export function clashOf(b: unknown): RowClash | null;
export function fixMergeOf(b: unknown, all?: unknown[]): RowFixMerge | null;
export function fixOf(b: unknown, all?: unknown[]): RowFix | null;
