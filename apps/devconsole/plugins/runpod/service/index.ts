/**
 * The RunPod service, for the plugin's other parts (pod manager, build pods, strip, commands): one guarded door to
 * RunPod's REST API v2 and the key store behind it. Nothing reaches RunPod except through `guard`.
 *
 *   const rp = createRunpodService({ settings: ctx.settings, asks: ctx.table('asks') });
 *   await rp.key.put(key)              // Connect screen: put, test, replace, remove, has (never the key)
 *   await rp.guard.listPods()          // reading runs at once
 *   const a = await rp.guard.startPod(id)          // { ok: false, code: 'ask', ask: { id, what, perHour } }
 *   await rp.guard.startPod(id, { yes: a.ask.id }) // runs once, for that exact ask
 *   await rp.guard.setLimit(1.5)       // the most per hour; a pod over it is refused
 */
import { createGuard, type AskStore, type RunpodGuard } from './guard';
import { createKeyStore, vaultFromSettings, type KeyVault, type RunpodKeyStore, type SettingsLike } from './keystore';
import type { FetchLike } from './client';

export interface RunpodServiceOptions {
  /** the plugin's settings on axHub: the key (`apiKey`, a secret setting) and the limit (`maxPerHour`) */
  settings: SettingsLike;
  /** where asks wait for their yes (the plugin's table on axHub); in memory when not given */
  asks?: AskStore;
  /** another secret store than the plugin's own secret setting */
  vault?: KeyVault;
  fetch?: FetchLike;
  base?: string;
  timeoutMs?: number;
  logReadMs?: number;
  log?: (line: string) => void;
  now?: () => number;
}

export interface RunpodService {
  key: Omit<RunpodKeyStore, 'keyGetter'>;
  guard: RunpodGuard;
}

export function createRunpodService(o: RunpodServiceOptions): RunpodService {
  const keystore = createKeyStore({ vault: o.vault ?? vaultFromSettings(o.settings), fetch: o.fetch, base: o.base, timeoutMs: o.timeoutMs, log: o.log });
  const guard = createGuard({ keystore, settings: o.settings, asks: o.asks, fetch: o.fetch, base: o.base, timeoutMs: o.timeoutMs, logReadMs: o.logReadMs, log: o.log, now: o.now });
  // the key getter stays between the key store and the guard: nothing handed out can read the key
  const { keyGetter: _kept, ...key } = keystore;
  return Object.freeze({ key: Object.freeze(key), guard });
}

export { createGuard, memoryAsks, LIMIT_SETTING, LIMIT_CAP, ASK_TTL_MS, HOURS_PER_MONTH } from './guard';
export type { Ask, AskStore, GuardError, GuardErrorCode, GuardResult, GuardedOp, RunpodGuard, Yes } from './guard';
export { createKeyStore, vaultFromSettings, KEY_SETTING } from './keystore';
export type { KeyState, KeyTest, KeyVault, RunpodKeyStore, SettingsLike } from './keystore';
export { RUNPOD_API, CALL_TIMEOUT_MS, LOG_READ_MS, scrub } from './client';
export type {
  Balance, Cloud, CpuType, CreatePodInput, CreateVolumeInput, DataCenter, FetchLike, GpuType, Limits, LogLine,
  NetworkVolume, Pod, PodStatus, RunpodError, RunpodErrorCode, RunpodResult, Spending, Stock, Template, UpdatePodInput,
} from './client';
