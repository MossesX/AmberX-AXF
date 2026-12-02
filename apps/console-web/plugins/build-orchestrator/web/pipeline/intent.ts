/**
 * Where the Pipeline screen should open: which of its views (map, services, list, activity) and what to bring into
 * view there (a service card, a build chip). Set by whoever sends the user there (a Settings search result, a deep
 * link, a command); the screen takes it once when it opens and listens while it is open. In memory only: nothing is
 * stored.
 */
export type PipelineViewId = 'map' | 'services' | 'list' | 'activity'; // axf-not-plugin:activity
export const PIPELINE_VIEW = 'pipeline';
export const PIPELINE_VIEWS: readonly PipelineViewId[] = ['map', 'services', 'list', 'activity']; // axf-not-plugin:activity
export interface PipelineIntent { view?: PipelineViewId; focus?: string }

let wanted: PipelineIntent | null = null;
const subs = new Set<() => void>();

export const pipelineIntent = {
  /** Ask the screen to open on `view`, with `focus` (a card or chip id) brought into view. */
  set(next: PipelineIntent) { wanted = { ...next }; for (const fn of subs) fn(); },
  /** The pending intent, cleared: the screen applies it once. */
  take(): PipelineIntent | null { const w = wanted; wanted = null; return w; },
  subscribe(fn: () => void): () => void { subs.add(fn); return () => { subs.delete(fn); }; },
};

/** `services:service.lander` → { view, focus }: the argument of the `pipeline.show` action. */
export function parsePipelineArg(arg: string | undefined): PipelineIntent {
  const [v, ...rest] = String(arg ?? '').split(':');
  const view = (PIPELINE_VIEWS as readonly string[]).includes(v ?? '') ? (v as PipelineViewId) : undefined;
  const focus = rest.join(':').trim();
  return { ...(view ? { view } : {}), ...(focus ? { focus } : {}) };
}
