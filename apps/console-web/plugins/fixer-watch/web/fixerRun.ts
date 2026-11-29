/**
 * The fixer-run@1 reference core (framework/core/fixer-run.mjs), typed for the page. The page folds the live stream
 * with the same `step` every other surface uses and draws from the same views (`flatRows`, `totals`, `healthOf`), so
 * the tabs and the strips cannot disagree. Nothing here is page logic: it is the core's shapes, declared.
 */
// @ts-ignore -- the reference core is plain JavaScript; its shapes are declared below
import * as core from '../../../../../framework/core/fixer-run.mjs';

export type Status = 'running' | 'passed' | 'failed' | 'skipped';
export type NodeType = 'plan' | 'decision' | 'action';
export type RunState = 'starting' | 'running' | 'stopping' | 'ended';
export type Outcome = '' | 'passed' | 'failed' | 'killed' | 'capped' | 'stopped';
export type Tone = 'info' | 'good' | 'warn' | 'bad';
export type KillPhase = '' | 'requested' | 'stopping' | 'done' | 'refused';

export interface Tokens { input: number; output: number; cacheRead: number; cacheWrite: number }
export interface Cost { tokens: Tokens; usd: number }
export interface Detail {
  goal: string; steps: string[]; why: string; options: { label: string; chosen: boolean; why: string }[];
  tool: string; commands: string[]; exitCode: number | null; output: string; errors: string[]; files: string[];
  links: { label: string; url: string }[]; summary: string;
}
export interface FixerNode {
  id: string; type: NodeType; parent: string; title: string; status: Status; explicit: boolean; seq: number;
  startedAt: string; endedAt: string; cost: Cost; subtreeCost: Cost; detail: Detail;
}
export interface Run {
  id: string; state: RunState; outcome: Outcome; title: string; model: string; session: string;
  startedAt: string; endedAt: string; cap: { ms: number; usd: number }; why: string;
}
export interface Timer { at: string; elapsedMs: number; capMs: number; leftMs: number; action: string; actionElapsedMs: number }
export interface Health {
  at: string; cpuPct: number; load1: number | null; cores: number | null; memUsedBytes: number; memTotalBytes: number;
  diskFreeBytes: number; diskTotalBytes: number; mount: string;
}
export interface HealthView extends Health { loadPct: number | null; memPct: number; diskUsedBytes: number; diskUsedPct: number }
export interface Say { seq: number; at: string; text: string; tone: Tone; node: string }
export interface Chunk { seq: number; at: string; stream: 'out' | 'err' | 'in'; text: string; node: string }
export interface FixerState {
  $axf: 'fixer-run@1'; seq: number; run: Run; nodes: FixerNode[]; cost: Cost; unattributed: Cost; timer: Timer;
  health: Health | null; kill: { phase: KillPhase; by: string; why: string; at: string }; says: Say[]; output: Chunk[];
}
/** One event off the stream: the envelope plus the fields of its kind. */
export interface FixerEvent { v?: number; run: string; seq: number; at: string; kind: string; [field: string]: unknown }
export type StepResult = 'applied' | 'unknown' | 'snapshot' | 'duplicate' | 'gap' | 'ended' | 'other-run' | 'invalid';
/** A tree row as drawn: the node, where it sits and how long it has run. */
export interface Row extends FixerNode { depth: number; plan: string; durationMs: number; children: Row[]; hasChildren: boolean; collapsed: boolean }
export interface Totals {
  runId: string; state: RunState; outcome: Outcome; live: boolean; runtimeMs: number; actionId: string; actionTitle: string;
  actionMs: number; capMs: number; leftMs: number; capFraction: number; tokens: number; tokensByClass: Tokens; usd: number;
  unattributedUsd: number; capUsd: number; usdLeft: number; usdFraction: number; killPhase: KillPhase; killing: boolean;
  canKill: boolean;
  counts: Record<'all' | NodeType, { total: number; running: number; passed: number; failed: number; skipped: number }>;
}
export interface PlanCost { id: string; parent: string; title: string; status: Status; tokens: number; usd: number; cost: Cost; share: number }

interface Core {
  emptyState(runId?: string): FixerState;
  step(state: FixerState, event: unknown): { state: FixerState; applied: boolean; result: StepResult };
  flatRows(state: FixerState, opts?: { collapsed?: Iterable<string> | Set<string>; sinceMs?: number }): Row[];
  branchIds(state: FixerState): string[];
  totals(state: FixerState, opts?: { sinceMs?: number }): Totals;
  healthOf(state: FixerState): HealthView | null;
  planCosts(state: FixerState): PlanCost[];
  tokenCount(cost: Cost): number;
  isLive(state: FixerState): boolean;
  isEnded(state: FixerState): boolean;
}

const c = core as unknown as Core;
export const { emptyState, step, flatRows, branchIds, totals, healthOf, planCosts, tokenCount, isLive, isEnded } = c;
