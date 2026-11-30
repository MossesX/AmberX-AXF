/** Types for build-id.mjs (build-id@1: internal build names, max 40 characters). */
export const SCHEMA: 'build-id@1';
export const BUILD_ID_MAX: 40;
export const BUILD_ID_RE: RegExp;
export const FALLBACK_ID: 'build';
export const FILLER: Set<string>;
export function isBuildId(id: unknown): boolean;
export function slugWords(text: unknown): string;
export function cutAtDash(s: string, max?: number): string;
export function shortBuildId(text: unknown, max?: number): string;
export function uniqueBuildId(text: unknown, taken?: Set<string> | Iterable<string> | ((id: string) => boolean)): string;
export function namesOf(b: { id?: string; alias?: string } | null | undefined): string[];
export function planAliases(builds: Array<{ id?: string; alias?: string }>): Array<{ id: string; alias: string }>;

// ---- one build ID, made on the VPS (framework/spec/BUILD-ID.md)
export const RECORD: 'build-id-record@1';
export const REJECTION: 'build-rejection@1';
export type BuildIdOrigin = 'plan-studio' | 'legacy' | 'approved';
export type BuildIdVia = 'button' | 'console' | 'cli' | 'claude' | 'mcp' | 'voice' | 'migration';
export type RejectReason = 'missing-id' | 'bad-format' | 'not-from-plan-studio' | 'repeat';
export const ORIGINS: readonly BuildIdOrigin[];
export const VIAS: readonly BuildIdVia[];
export const REJECT_REASONS: Readonly<Record<RejectReason, string>>;
export const LANDED_STATUSES: readonly string[];
export const REJECTED_STATUS: 'rejected';
export const PLAN_SOURCE: 'plan-studio-2';
export interface BuildIdRecord { $axf: 'build-id-record@1'; id: string; title: string; origin: BuildIdOrigin; via: BuildIdVia; by: string; at: string; host: string; plan: string }
export interface BuildRejection { reason: RejectReason; detail: string; at: string; by: string; from: string; ref?: string; id?: string; title?: string; source?: string; alerted?: string; unrejected?: { at: string; by: string; as?: string } }
export type GateAnswer = { ok: true; id: string } | { ok: false; reason: RejectReason; detail: string };
type Taken = Set<string> | Iterable<string> | ((id: string) => boolean);
/** THE maker: the only function that names a new build (runs on the VPS, framework/cli/build-id.mjs). */
export function makeBuildId(o?: { title?: string; taken?: Taken; via?: BuildIdVia; by?: string; at?: string; host?: string; plan?: string; adopt?: string }): { id: string; record: BuildIdRecord };
export function legacyRecord(o?: { id?: string; title?: string; at?: string; by?: string; host?: string; plan?: string }): BuildIdRecord | null;
export function approvedRecord(o?: { id?: string; title?: string; at?: string; by?: string; host?: string; plan?: string; via?: BuildIdVia }): BuildIdRecord | null;
export function normRecord(r: unknown): BuildIdRecord | null;
export function isProvenanceOf(record: unknown, id: string): boolean;
export function isLanded(build: unknown): boolean;
export function validateBuildId(id: unknown, o?: { legacy?: boolean }): GateAnswer | { ok: false; reason: RejectReason; detail: string };
export function gateBuildId(id: unknown, o?: { record?: BuildIdRecord | null; build?: unknown; allowRepeat?: boolean }): GateAnswer;
export function normRejection(r: unknown): BuildRejection | null;
export function rejectionLine(r: BuildRejection | null | undefined): string;
export function resolveBuild<T extends { id?: string; alias?: string; planRef?: string; deleted?: boolean }>(builds: T[], ref: string): T | null;
export function planRefOf(b: { id?: string; planRef?: string; source?: string } | null | undefined): string;
export const REGISTRY: Readonly<Record<string, unknown>>;
export function jsonSchema(): Record<string, unknown>;
