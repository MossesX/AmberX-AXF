/**
 * The Pipeline screen's client side: the types of the pipeline snapshot (pipeline-snapshot@1, deploy/pipeline-status)
 * and the calls that read it. The same routes MCP (pipeline_status / pipeline_events / pipeline_service), the CLI
 * (`axf pipeline …`) and voice read; the screen adds nothing of its own.
 */
import { pluginApi } from '@console/plugins';
import { FOLDER } from '../ui';
import { FIX_MERGE_FAILED, fixMergeOf, type RowFixMerge } from '../status-table-core.mjs';
export { fixMergeOf, type RowFixMerge };

export type Tone = 'muted' | 'info' | 'accent' | 'warning' | 'success' | 'danger';
export interface ChipFlags { active: boolean; held: boolean; stopped: boolean; failed: boolean; stuck: boolean; emergency: boolean; hand: boolean; fix: boolean }
export interface BuildChip {
  id: string; number: string; title: string; status: string; label: string; stage: string; priority: string; model: string; account: string;
  since: string; ageSec: number | null; tone: Tone; flags: ChipFlags; why?: string; attempt?: number; failedFrom?: string; heldBy?: string; heldAt?: string;
  pr: string; steps: { done: number; total: number }; session: string;
}
export interface Stage { id: string; label: string; about: string; count: number; builds: BuildChip[] }
export interface Lane { slot: number; id: string; state: 'busy' | 'free'; build: string; title: string; number: string; step: string; stepText: string; model: string; account: string; session: string; kind: string; priority: string; by: string; startedAt: string; runningSec: number | null }
export interface Slots { cap: number; used: number; free: number; queued: number; emergency: { used: number; cap: number } | null; lanes: Lane[] }
export interface Trip { at: string; build: string; why: string }
export interface Gate { id: string; label: string; about: string; state: 'ok' | 'holding' | 'off' | 'unknown'; holding?: string[]; active?: string; lastTrip: Trip | null; lastTripAgeSec: number | null }
export interface AttentionRow { id: string; number: string; title: string; status: string; label: string; stage: string; ageSec: number | null; since: string; why: string; by?: string }
export interface ServiceRun { at: string; result: 'ok' | 'failed' | 'running' | 'unknown'; exit: number | null }
export interface Service {
  id: string; label: string; about: string; kind: 'timer' | 'cron'; unit: string; known: boolean;
  state: 'running' | 'on' | 'off' | 'failed' | 'missing' | 'unknown'; enabled: boolean | null; schedule: string; lastRun: ServiceRun | null; nextRun: string;
  settings: { cli: string; address: string; rest: string } | null; log: { source: string; lines: string[] }; extra: Record<string, unknown>;
}
export interface Snapshot {
  $axf: 'pipeline-snapshot@1'; generatedAt: string; host: string; repo?: string; stages: Stage[]; counts: Record<string, number>;
  active: { id: string; number: string; title: string; status: string; label: string; since: string; ageSec: number | null } | null; breach: string[];
  slots: Slots | null; gates: Gate[]; attention: { held: AttentionRow[]; stopped: AttentionRow[]; failed: AttentionRow[]; stuck: AttentionRow[] };
  services: Service[] | null; missing: string[];
}
export interface StatusAnswer { ok: boolean; snapshot: Snapshot; fresh: boolean; ageSec: number | null; maxAgeSec?: number; source: 'live' | 'host-file' | 'console' }
export interface PipelineEvent { id: string; at: string; source: 'builds' | 'lander' | 'watchdog'; service: string; build: string; kind: string; text: string; by: string }
export interface EventsAnswer { ok: boolean; events: PipelineEvent[]; cursor: string; generatedAt: string; sources: Record<string, string> }

/** One build in detail (GET /api/pipeline/build/<id>): the chip plus history, steps, notes, session, PR link, log tail. */
export interface BuildDetail extends Omit<BuildChip, 'steps'> {
  steps: { done: number; total: number }; prUrl: string; branch: string; sessions: string[];
  /** the actions that fit the build where it is (deploy/pipeline-status/core.mjs actionsFor) */
  actions: BuildActionId[];
  history: { status: string; label: string; at: string; by: string; why: string }[];
  stepList: { id: string; text: string; status: string; done: boolean; model: string; account: string; session: string }[];
  notes: { at: string; by: string; text: string }[];
  failure: { kind: string; why: string; at: string; retry: string; notBefore: string } | null;
  fixOnBranch: { reason: string; files: string[] } | null;
  /** builds@1 fix-merge-failed: the smoke checks that failed after the merge, its revert and the Fable fix build (when the read carries it) */
  fixMergeFailure?: { at?: string; mergeSha?: string; revertSha?: string; failed?: string[]; fixBuild?: string } | null;
  log: { source: string; lines: string[] };
}

/** The drawer's actions (the orchestrator's POST /pipeline/act; the MCP command pipeline-act; `axf pipeline act`). Queueing is not one. */
export type BuildActionId = 'hold' | 'stop' | 'release' | 'retry' | 'archive';
export const BUILD_ACTIONS: { id: BuildActionId; label: string; icon: string; about: string; confirm: boolean }[] = [
  { id: 'hold', label: 'Hold', icon: 'pause', about: 'It keeps its place in the line and is skipped until released.', confirm: false },
  { id: 'stop', label: 'Stop', icon: 'lock', about: 'It is held where it is and gives up the active place. Only a release or an archive moves it.', confirm: true },
  { id: 'release', label: 'Release', icon: 'play', about: 'Off hold: it takes its turn again, or goes on where it was stopped.', confirm: false },
  { id: 'retry', label: 'Retry', icon: 'refresh', about: 'It leaves failed forward from where it failed; the attempt counts start again.', confirm: false },
  { id: 'archive', label: 'Archive', icon: 'package', about: 'Out of the flow for good. A session still running ends on its own and nothing of it is landed.', confirm: true },
];
export interface ActAnswer { id: string; action: string; status: string; label: string; held: boolean; say: string }

export const pipelineApi = pluginApi(FOLDER, 'Pipeline', { unavailable: 'The build orchestrator is switched off or its server part is not running.' });
/** The whole pipeline in one snapshot (the same answer as GET /api/pipeline/status). */
export const loadStatus = () => pipelineApi.call<StatusAnswer>('pipeline-status');
/** One build in detail (the same answer as GET /api/pipeline/build/<id>). */
export const loadBuild = (id: string) => pipelineApi.call<{ ok: boolean; build: BuildDetail; generatedAt: string }>(`pipeline-build/${encodeURIComponent(id)}`);
/**
 * The failed merge after a fix PR of one build, as the builds table draws it (GET /table?status=fix-merge-failed: the
 * same rows MCP and the CLI read). Null when the build is not in that status.
 */
export async function loadFixMerge(id: string): Promise<RowFixMerge | null> {
  const r = await pipelineApi.call<{ ok: boolean; rows?: { id: string; fixMerge?: RowFixMerge | null }[] }>(`table?status=${FIX_MERGE_FAILED}&limit=200`);
  return r.rows?.find((x) => x.id === id)?.fixMerge ?? null;
}

/** What happened since `cursor` ('' = the newest), optionally for one build or one service. */
export const loadEvents = (cursor = '', q: { build?: string; service?: string; limit?: number } = {}) => {
  const p = new URLSearchParams();
  if (cursor) p.set('since', cursor);
  if (q.build) p.set('build', q.build);
  if (q.service) p.set('service', q.service);
  if (q.limit) p.set('limit', String(q.limit));
  const qs = p.toString();
  return pipelineApi.call<EventsAnswer>(`pipeline-events${qs ? `?${qs}` : ''}`);
};

// ------------------------------------------------------------------ plain words for times

/** "12 s", "8 min", "3 h", "2 d": how long, short enough for a chip. */
export function ageText(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return '';
  if (sec < 90) return `${Math.max(0, Math.round(sec))} s`;
  if (sec < 5400) return `${Math.round(sec / 60)} min`;
  if (sec < 48 * 3600) return `${Math.round(sec / 3600)} h`;
  return `${Math.round(sec / 86400)} d`;
}
/** The time of day of an ISO moment, in the reader's own clock: "14:05". */
export function clockText(iso: string | undefined): string {
  const t = Date.parse(iso ?? '');
  return Number.isFinite(t) ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
}
/** A running time that ticks: h:mm:ss (or m:ss) since `iso`, at `now`. */
export function runningText(iso: string | undefined, now: number): string {
  const t = Date.parse(iso ?? '');
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.floor((now - t) / 1000));
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** One drawer action on a build. The VPS decides; one that does not fit is refused with the reason (the error's message). */
export const actOnBuild = (id: string, action: BuildActionId, why = '') => {
  const confirm = BUILD_ACTIONS.find((a) => a.id === action)?.confirm === true;
  return pipelineApi.post<ActAnswer>('pipeline/act', { id, action, ...(why ? { why } : {}), ...(confirm ? { confirm: true } : {}) });
};

// ------------------------------------------------------------------ the Services view: switches and settings

/** A service's switch (POST pipeline-service/<id>; REST POST /api/pipeline/service/<id>; `axf pipeline service <id> on|off|run`). */
export type ServiceActionId = 'on' | 'off' | 'run';
export interface ServiceActAnswer { ok: boolean; id: string; action: ServiceActionId; say: string; requested?: string; service?: Service }
/** Turn a service on or off, or run it now. Off asks first on the screen and needs `confirm: true` here. */
export const actOnService = (id: string, action: ServiceActionId) =>
  pipelineApi.post<ServiceActAnswer>(`pipeline-service/${encodeURIComponent(id)}`, { action, ...(action === 'off' ? { confirm: true } : {}) });

/** One lander setting as its writer describes it (deploy/lander/settings.mjs SPEC). */
export interface LanderKey { key: string; label: string; type: 'int' | 'number' | 'bool' | 'list' | 'text' | 'choice'; help: string; min?: number; max?: number; options?: string[]; default: unknown }
export interface LanderForm { ok: boolean; settings: Record<string, unknown>; from: Record<string, string>; keys: LanderKey[]; owner: string; changed?: string[] }
export const loadLanderSettings = () => pipelineApi.call<LanderForm>('lander-settings');
/** Save lander settings through the lander's own writer; a refused value throws with the lander's words. */
export const saveLanderSettings = (patch: Record<string, unknown>) => pipelineApi.put<LanderForm>('lander-settings', patch);

/** The overnight check-in (claude-loop-status@1): its settings, labels, limits and the session running now. */
export interface CheckInAnswer {
  ok: boolean; settings: { checkinOn: boolean; everyMin: number; claudeModel: string; claudeAccount: string; timeLimitMin: number };
  labels: Record<string, string>; limits: Record<string, [number, number]>; models: string[]; session: string;
}
export const loadCheckIn = () => pipelineApi.call<CheckInAnswer>('check-in');
export const saveCheckIn = (patch: Record<string, unknown>) => pipelineApi.put<unknown>('check-in/settings', patch);
