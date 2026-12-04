// Types for live-core.mjs (builds-events@1 client).
export type BuildsUpdated = { build?: string; state?: string; rev?: number; at?: string; reconnected?: boolean };
export const BUILDS_EVENTS_URL: '/api/builds/events';
export const BUILDS_UPDATED: 'builds.updated';
export const RETRY_MS: number;
export const MAX_RETRY_MS: number;
export type LiveEnv = { EventSource?: unknown; setTimeout?: (fn: () => void, ms: number) => unknown; clearTimeout?: (t: unknown) => void; url?: string; event?: string; retryMs?: number; maxRetryMs?: number };
export type Live = { liveOpen(): boolean; onBuildsUpdated(fn: (e: BuildsUpdated) => void): () => void };
export function createLive(env?: LiveEnv): Live;
