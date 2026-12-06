// Types for preflight-core.mjs (preflight@1 on the step row).
export type PreflightState = 'green' | 'red' | 'stale' | 'none';
export type PreflightCheck = { id: string; command: string; ok: boolean; ms: number | null; output: string };
export type PreflightGenerator = { command: string; ok: boolean; dirty: string[] };
export type PreflightView = {
  state: PreflightState; at: string; head: string; changed: string[]; checks: PreflightCheck[]; generators: PreflightGenerator[];
  failed: PreflightCheck[]; dirty: PreflightGenerator[]; passed: number; total: number;
};
export const PREFLIGHT_SCHEMA: 'preflight@1';
export const PREFLIGHT_STATES: readonly PreflightState[];
export const PREFLIGHT_CONTROL: 'button:preflight';
export function preflightPath(build: string, step: string): string;
export function preflightTarget(build: string, step: string): string;
export function preflightView(raw: unknown): PreflightView;
export function preflightChip(v: PreflightView): { tone: 'success' | 'danger' | 'warning' | undefined; label: string };
export function preflightLine(v: PreflightView): string;
export function fmtMs(ms: number | null | undefined): string;
export function ranAgo(at: string, now?: number): string;
export function outputTail(text: string, lines?: number): { text: string; cut: number };
export function loadPreflight(api: { call: <T>(path: string) => Promise<T> }, build: string, step: string): Promise<{ view: PreflightView | null; error: string }>;
