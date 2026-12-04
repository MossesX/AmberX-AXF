/**
 * The builds live channel (GET /api/builds/events, Server-Sent Events): the VPS pipeline and the lander send one
 * `builds.updated` { build, state, rev, at } after every change they write to the builds store (add, delete, status,
 * step), and every open screen re-reads the store at that moment. The event carries no step data: the store stays the
 * one source. The server drops its shared store reads before it sends, so that re-read sees the change.
 *
 * One stream serves every subscriber on the page; it closes when the last one leaves. A dropped stream (console
 * restart, proxy error) is opened again for as long as anyone listens, and every subscriber is called with
 * `{ reconnected: true }` when it is back, because events sent while it was down are not replayed (live-core.mjs).
 * While it is down `liveOpen()` is false and the table polls at its fast rate.
 */
import { createLive } from './live-core.mjs';

export type { BuildsUpdated } from './live-core.mjs';
export const BUILDS_EVENTS_URL = '/api/builds/events';
export const BUILDS_UPDATED = 'builds.updated';

const live = createLive({ url: BUILDS_EVENTS_URL, event: BUILDS_UPDATED });

/** Is the channel connected right now (the table polls slowly while it is). */
export const liveOpen = live.liveOpen;

/** Call `fn` on every `builds.updated` and after every reconnect; returns the unsubscribe (the stream closes with the
 * last subscriber). */
export const onBuildsUpdated = live.onBuildsUpdated;
