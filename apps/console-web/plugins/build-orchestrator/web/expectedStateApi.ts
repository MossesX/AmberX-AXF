/**
 * The expected-state watchdog's client side (expected-state-watchdog@1, framework/spec/EXPECTED-STATE.md): the same
 * REST routes MCP (expected-state-* plugin commands), the CLI (`node deploy/expected-state/watchdog.mjs …`) and voice
 * use (server/expected_state.py → expected-state.mjs / watchdog.mjs). The page's open tab lives here so the
 * expected-state.open action can switch it from outside.
 */
import { pluginApi } from '@console/plugins';
import { FOLDER } from './ui';

export type Entry = { match: string; label?: string; why?: string; by?: string; at?: string; until?: string; protected?: boolean };
export type ExpectedState = { rev: number; updatedAt?: string; updatedBy?: string; why?: string; sessions: Entry[]; builds: Entry[]; store?: { key: string; where: string; expectedBuilds: number; tolerance: number } };
export type StateRes = { state: ExpectedState; seeded: boolean; path: string };
export type Change = { rev: number; at: string; by: string; why: string; op: string; source?: string; said?: string; added?: { kind: string; match: string }[]; removed?: { kind: string; match: string }[] };

export type Verdict = 'allowed' | 'protected' | 'not-allowed' | 'grace' | 'kill-session' | 'kill-process' | 'park-build' | 'skip';
export type Seen = { sessions: { name: string; createdAt: string; launcher: string; verdict: Verdict }[]; builds: { id: string; status: string; verdict: Verdict }[]; processes: { pid: number; session: string; container: boolean; verdict: Verdict }[] };
export type Action = { kind: string; target: string; build?: string; session?: string; pid?: number; from?: string; why: string; ok?: boolean; error?: string; cause?: { key: string; kind?: string; name?: string; evidence?: string }; handoff?: string };
export type Pass = { $axf?: string; at: string; trigger?: string; dryRun?: boolean; rev?: number; lines?: string[]; actions?: Action[]; counts?: { sessions: number; processes: number; active: number; builds: number; open?: number }; storeUnreadableSince?: string; storeError?: string; store?: { ok: boolean | null; actual?: number; expected?: number; tolerance?: number; jump?: boolean; error?: string } | null; seen?: Seen; found?: number; storeCount?: number | null; fyi?: { sent: boolean } };
export type LogLine = Pass & { by?: string; why?: string; build?: string; to?: string; before?: Settings; after?: Settings };
export type Settings = { enabled: boolean; dryRun: boolean; intervalMin: number; graceSec: number; minGapSec: number; notify: boolean; serverWatch: boolean; cleanup: boolean; diskPct: number; loadFactor: number; at?: string; by?: string; why?: string };
export type GuardState = { at: string; watchdogDown?: string; consoleDown?: string; diskHigh?: string; loadHigh?: string; lastRun?: { at: string; actions: number; findings: string[]; events: string[] } };
export type GuardRun = { at: string; lines?: string[]; findings: { kind: string; why: string }[]; events: { kind: string; why: string }[]; facts?: { disk?: { mount: string; usePct: number; availGb: number }[]; load?: number[]; cores?: number } };
export type Block = { id: string; launcher: { key: string; kind?: string; name?: string }; thing: string; count: number; refused?: number; firstAt: string; lastAt: string; fix?: { build: string; at: string }; cleared?: { at: string; by: string; why: string } };
export type Status = { settings: Settings; last: Pass | null; parked: Record<string, { from: string; at: string; why: string }>; blocks: Block[] };

/**
 * What the screen calls each watchdog setting. The settings themselves have one owner, the watchdog's own file
 * (deploy/expected-state/watchdog-core.mjs DEFAULT_SETTINGS): this table only names them, and the screen's key list is
 * made from it (the watchdog's tests hold the two together).
 */
export const SETTING_TITLE = { enabled: 'Watchdog on', dryRun: 'Dry run (decide and tell, stop nothing)', intervalMin: 'Check every (minutes, 5 to 20)', graceSec: 'Grace for a new session (seconds)', notify: 'FYI to the phone', serverWatch: 'Watch the server (disk, load, console)', cleanup: 'Clean up and stop the cause by itself', diskPct: 'Disk use that starts a cleanup (%)', loadFactor: 'Load is high above cores ×' } as const;
export type SettingKey = keyof typeof SETTING_TITLE;
export const SETTING_KEYS = Object.keys(SETTING_TITLE) as SettingKey[];
const NUMBER_KEYS: readonly string[] = ['intervalMin', 'graceSec', 'diskPct', 'loadFactor'];
export const isSettingKey = (k: string): k is SettingKey => (SETTING_KEYS as readonly string[]).includes(k);
const truthy = (v: unknown) => v === true || ['on', 'true', '1', 'yes'].includes(String(v).toLowerCase());
/** A spoken or typed value as the setting's type. */
export const parseSetting = (k: SettingKey, v: unknown): boolean | number => (NUMBER_KEYS.includes(k) ? Number(v) : truthy(v));

export const esApi = pluginApi(FOLDER, 'VPS watchdog', { unavailable: 'The build orchestrator is switched off or its server part is not running.' });
export const loadState = () => esApi.call<StateRes>('expected-state');
export const loadStatus = () => esApi.call<Status & { ok: boolean }>('expected-state/watchdog');
export const loadLog = (limit = 50) => esApi.call<{ log: LogLine[] }>(`expected-state/watchdog/log?limit=${limit}`);
export const loadBlocks = (all = false) => esApi.call<{ blocks: Block[] }>(`expected-state/watchdog/blocks${all ? '?all=1' : ''}`);
export const loadGuard = () => esApi.call<{ state: GuardState | null; outbox: number }>('expected-state/guard');
export const loadGuardLog = (limit = 30) => esApi.call<{ log: GuardRun[] }>(`expected-state/guard/log?limit=${limit}`);
export const loadHistory = (limit = 50) => esApi.call<{ history: Change[] }>(`expected-state/history?limit=${limit}`);
export const saveSetting = (patch: Partial<Record<SettingKey, boolean | number>>, why: string) => esApi.put<{ settings: Settings }>('expected-state/watchdog/settings', { ...patch, why });
export const restoreBuild = (build: string, why: string) => esApi.post<{ build: string; status: string }>('expected-state/watchdog/restore', { build, why });
export const clearBlock = (what: string, why: string) => esApi.post<{ cleared: string[]; blocks: Block[] }>('expected-state/watchdog/clear', { what, why });

/** One line for the status (toasts, voice). */
export function statusLine(s: Status): string {
  const st = s.settings;
  const last = s.last;
  const head = `VPS watchdog ${st.enabled ? 'on' : 'off'}${st.dryRun ? ', dry run' : ''}, every ${st.intervalMin} min.`;
  if (!last) return `${head} No check yet.`;
  const bad = last.lines?.length ?? 0;
  return `${head} Last check ${new Date(last.at).toLocaleString()}: ${bad ? `${bad} thing${bad === 1 ? '' : 's'} that belong${bad === 1 ? 's' : ''} to no open build` : 'everything running is allowed'}. ${Object.keys(s.parked).length} parked, ${s.blocks.length} launcher${s.blocks.length === 1 ? '' : 's'} blocked.`;
}

/** The stops in the log (kills and parks), newest first, with the pass they came from. */
export function stopsOf(log: LogLine[]): (Action & { at: string; dryRun: boolean })[] {
  return log.flatMap((p) => (p.actions ?? []).filter((a) => ['kill-session', 'kill-process', 'park-build', 'store-jump'].includes(a.kind)).map((a) => ({ ...a, at: p.at, dryRun: Boolean(p.dryRun) })));
}

// ---------------------------------------------------------------- the open tab (switchable from actions)
export const ES_TABS = [
  { id: 'running', label: 'Allowed vs running' },
  { id: 'stopped', label: 'Stopped' },
  { id: 'blocks', label: 'Launchers & fixes' },
  { id: 'checks', label: 'Checks' },
  { id: 'changes', label: 'List changes' },
  { id: 'settings', label: 'Settings' },
] as const;
export type EsTab = (typeof ES_TABS)[number]['id'];
let current: EsTab = 'running';
const listeners = new Set<(t: EsTab) => void>();
export const esTab = () => current;
export const isEsTab = (s: string): s is EsTab => ES_TABS.some((t) => t.id === s);
export function showEsTab(t: EsTab): void { current = t; for (const l of listeners) l(t); }
export function onEsTab(fn: (t: EsTab) => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }
