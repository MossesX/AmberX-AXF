/** Types for ./shotcheck.mjs (screenshot checks). */
export const SHOT_TOLERANCE: number;
export const SHOT_MIN_INK: number;
export const SHOT_INSET: number;
export interface ShotPart { name: string; x: number; y: number; w: number; h: number; content: boolean }
export function shotPlan(opts?: { shell?: boolean; native?: boolean }): { kind: 'native' | 'page'; error?: string };
export function nativeFailure(why: string): string;
export function inkOf(data: ArrayLike<number>, w: number, h: number, rect?: { x: number; y: number; w: number; h: number }): { ink: number; area: number; color: [number, number, number] };
export function shotProblem(data: ArrayLike<number>, w: number, h: number, parts?: ShotPart[]): string;
export function shotLine(what: string, shot: { width: number; height: number; capture: 'native' | 'page'; note?: string }): string;
