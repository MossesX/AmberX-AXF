/**
 * The one door every other part of the RunPod plugin uses to reach RunPod (pod manager, build pods, strip, commands).
 *
 * Reading runs at once. What costs money or loses something asks Brett first:
 *   creating a pod, starting one (a restart of a pod that is not running is a start)   the price per hour
 *   a bigger size (a pod's disk, a volume's size)                                     what it adds per hour
 *   a change that restarts a pod (image, env, ports, template, disk)                  what will be lost
 *   a new network volume                                                             the price per hour
 *   deleting a pod or a volume                                                       what will be lost
 * Stopping a pod, renaming and locking run at once: they cost nothing and lose nothing.
 *
 * Asking: the call answers `{ ok: false, code: 'ask', ask }` (what, price per hour or what will be lost). The call
 * runs only when it is made again with `yes: <ask id>` for that exact ask (same call, same arguments), before the ask
 * runs out; a yes is used once. A pod (or a volume) dearer per hour than the most-per-hour limit Brett sets is
 * refused outright, asked or not; with no limit set, nothing that costs money runs.
 *
 * Every result is typed or a plain error; the key is never in one (see keystore.ts).
 */
import {
  createRunpodClient, fail, scrub, type Cloud, type CpuType, type CreatePodInput, type CreateVolumeInput, type FetchLike,
  type GpuType, type NetworkVolume, type Pod, type RunpodClient, type RunpodError, type RunpodResult, type UpdatePodInput,
} from './client';
import type { RunpodKeyStore, SettingsLike } from './keystore';

/** The setting the most-per-hour limit is kept under (USD per hour; 0 = not set). */
export const LIMIT_SETTING = 'maxPerHour';
/** The highest limit that can be set, USD per hour. */
export const LIMIT_CAP = 1000;
/** How long an ask waits for its yes. */
export const ASK_TTL_MS = 15 * 60_000;
/** RunPod bills volumes per GB per month; this many hours make its month. */
export const HOURS_PER_MONTH = 730;

export interface Ask {
  id: string;
  /** the guarded call */
  op: GuardedOp;
  /** what will happen, in plain words */
  what: string;
  /** what it costs, USD per hour (what it adds, for a bigger size) */
  perHour?: number;
  /** what will be lost */
  loses?: string;
  expiresAt: string;
}

export type GuardErrorCode = 'ask' | 'over_limit' | 'no_limit' | 'no_price' | 'refused';
export type GuardError =
  | RunpodError
  | { ok: false; code: 'ask'; message: string; ask: Ask }
  | { ok: false; code: Exclude<GuardErrorCode, 'ask'>; message: string; perHour?: number; limit?: number };
export type GuardResult<T> = { ok: true; data: T } | GuardError;

export type GuardedOp = 'createPod' | 'startPod' | 'restartPod' | 'updatePod' | 'deletePod' | 'createVolume' | 'updateVolume' | 'deleteVolume';

/** Where asks wait for their yes (the plugin's table on axHub; in memory when none is given). */
export interface AskStore {
  get(id: string): Promise<unknown>;
  put(id: string, data: unknown): Promise<void>;
  delete(id: string): Promise<void>;
}

export function memoryAsks(): AskStore {
  const m = new Map<string, unknown>();
  return { get: async (id) => m.get(id) ?? null, put: async (id, d) => { m.set(id, d); }, delete: async (id) => { m.delete(id); } };
}

export interface GuardOptions {
  keystore: RunpodKeyStore;
  /** the plugin's settings on axHub (the limit) */
  settings: SettingsLike;
  asks?: AskStore;
  fetch?: FetchLike;
  base?: string;
  timeoutMs?: number;
  logReadMs?: number;
  log?: (line: string) => void;
  now?: () => number;
  /** a client made elsewhere (tests); otherwise one on the keystore's key */
  client?: RunpodClient;
}

export interface Yes { yes?: string }

export interface RunpodGuard {
  /* reading: runs at once */
  listPods: RunpodClient['listPods'];
  getPod: RunpodClient['getPod'];
  podLogs: RunpodClient['podLogs'];
  gpuTypes: RunpodClient['gpuTypes'];
  cpuTypes: RunpodClient['cpuTypes'];
  dataCenter: RunpodClient['dataCenter'];
  templates: RunpodClient['templates'];
  volumes: RunpodClient['volumes'];
  registries: RunpodClient['registries'];
  /* keeps a sign-in on RunPod; costs nothing and starts nothing: runs at once */
  createRegistry: RunpodClient['createRegistry'];
  balance: RunpodClient['balance'];
  limits: RunpodClient['limits'];
  spending: RunpodClient['spending'];
  /* costs nothing, loses nothing: runs at once */
  stopPod(id: string): Promise<GuardResult<Pod>>;
  /* asks first */
  createPod(input: CreatePodInput, o?: Yes): Promise<GuardResult<Pod>>;
  startPod(id: string, o?: Yes): Promise<GuardResult<Pod>>;
  restartPod(id: string, o?: Yes): Promise<GuardResult<Pod>>;
  updatePod(id: string, input: UpdatePodInput, o?: Yes): Promise<GuardResult<Pod>>;
  deletePod(id: string, o?: Yes): Promise<GuardResult<{ id: string; deleted: true }>>;
  createVolume(input: CreateVolumeInput, o?: Yes): Promise<GuardResult<NetworkVolume>>;
  updateVolume(id: string, input: { name?: string; size?: number }, o?: Yes): Promise<GuardResult<NetworkVolume>>;
  deleteVolume(id: string, o?: Yes): Promise<GuardResult<{ id: string; deleted: true }>>;
  /** drop an ask that was answered no */
  no(askId: string): Promise<{ ok: true; data: { dropped: boolean } }>;
  /* the most-per-hour limit (USD; 0 = not set) */
  getLimit(): Promise<number>;
  setLimit(perHour: number): Promise<GuardResult<{ limit: number }>>;
  /** what one hour of this pod would cost, from RunPod's catalog (null when it cannot be told) */
  priceOf(input: { gpu?: { id: string; count?: number } | null; cpu?: { id: string; vcpuCount: number } | null; cloud?: Cloud }): Promise<RunpodResult<number | null>>;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const usd = (n: number) => `$${n.toFixed(n < 1 ? 3 : 2)}`;
const cents = (n: number) => Math.round(n * 1000) / 1000;

/** The same arguments in the same order, whatever order their keys came in. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

/** A mark of a text (SHA-256), the same every time: it says "this exact ask" without holding what was asked. */
async function markOf(text: string): Promise<string> {
  const c = (globalThis as { crypto?: { subtle?: { digest(a: string, d: Uint8Array): Promise<ArrayBuffer> } } }).crypto;
  if (!c?.subtle) throw new Error('this machine cannot make a mark of an ask');
  const sum = new Uint8Array(await c.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...sum].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function askId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return `ask-${c.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  return `ask-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/** Fields of a pod change that make RunPod restart it (the container disk starts empty again). */
const RESTARTING_FIELDS = ['image', 'env', 'ports', 'templateId', 'disk', 'args', 'cmd', 'entrypoint', 'registry', 'mounts'];
const LOSES_CONTAINER = 'The pod restarts, and whatever is on its container disk and not on a volume is lost.';

export function createGuard(o: GuardOptions): RunpodGuard {
  const now = o.now ?? (() => Date.now());
  const asks = o.asks ?? memoryAsks();
  const log = (line: string) => { try { o.log?.(scrub(line)); } catch { /* never stops a call */ } };
  const client = o.client ?? createRunpodClient({ key: o.keystore.keyGetter(), fetch: o.fetch, base: o.base, timeoutMs: o.timeoutMs, logReadMs: o.logReadMs, log: o.log });

  const getLimit = async (): Promise<number> => {
    try { const v = Number(await o.settings.get(LIMIT_SETTING)); return Number.isFinite(v) && v > 0 ? v : 0; } catch { return 0; }
  };

  /** Is a cost per hour within the limit (a plain error when it is not). */
  const withinLimit = async (perHour: number): Promise<GuardError | null> => {
    const limit = await getLimit();
    if (!limit) return { ok: false, code: 'no_limit', message: 'No most-per-hour limit is set, so nothing that costs money runs. Set the limit first.', perHour };
    if (perHour > limit + 1e-9) return { ok: false, code: 'over_limit', message: `That costs ${usd(perHour)} an hour, over your limit of ${usd(limit)} an hour, so it was refused.`, perHour, limit };
    return null;
  };

  const gpuPrice = (gpus: GpuType[], id: string, count: number, cloud: Cloud): number | null => {
    const g = gpus.find((x) => x.id === id || x.name === id);
    const each = g && isObj(g.price) ? Number(cloud === 'COMMUNITY' ? g.price.community : g.price.secure) : NaN;
    return Number.isFinite(each) && each > 0 ? each * Math.max(1, count) : null;
  };
  const cpuPrice = (cpus: CpuType[], id: string, vcpu: number): number | null => {
    const c = cpus.find((x) => x.id === id);
    const each = c && isObj(c.price) ? Number(c.price.securePerVcpu) : NaN;
    return Number.isFinite(each) && each > 0 ? each * Math.max(1, vcpu) : null;
  };

  const priceOf: RunpodGuard['priceOf'] = async (p) => {
    const cloud: Cloud = p.cloud === 'COMMUNITY' ? 'COMMUNITY' : 'SECURE';
    if (p.gpu && typeof p.gpu.id === 'string') {
      const g = await client.gpuTypes(); if (!g.ok) return g;
      const v = gpuPrice(g.data, p.gpu.id, Number(p.gpu.count ?? 1), cloud);
      return { ok: true, data: v === null ? null : cents(v) };
    }
    if (p.cpu && typeof p.cpu.id === 'string') {
      const c = await client.cpuTypes(); if (!c.ok) return c;
      const v = cpuPrice(c.data, p.cpu.id, Number(p.cpu.vcpuCount));
      return { ok: true, data: v === null ? null : cents(v) };
    }
    return { ok: true, data: null };
  };

  /** What a pod that exists costs per hour: what RunPod bills for it, else the catalog's price. */
  const podPrice = async (pod: Pod): Promise<RunpodResult<number | null>> => {
    if (typeof pod.cost === 'number' && pod.cost > 0) return { ok: true, data: cents(pod.cost) };
    return priceOf({ gpu: pod.gpu ?? null, cpu: pod.cpu ?? null, cloud: pod.cloud });
  };

  /**
   * The ask-then-yes step. `plan` says what the call will do (or refuses it); the call runs only with a yes for this
   * exact op and arguments, once.
   */
  async function gated<T>(
    op: GuardedOp, args: unknown, yes: string | undefined,
    plan: () => Promise<{ what: string; perHour?: number; loses?: string } | GuardError | null>,
    run: () => Promise<RunpodResult<T>>,
  ): Promise<GuardResult<T>> {
    const p = await plan();
    if (p && 'ok' in p) return p;                         // refused (over the limit, no price, RunPod down…)
    if (p === null) return run();                           // nothing to ask: costs nothing, loses nothing
    // what is kept of the ask is a mark of what was asked, never the thing itself: a new pod's environment can hold a key
    const fingerprint = `${op}:${await markOf(stable(args))}`;
    if (yes !== undefined) {
      const saved = typeof yes === 'string' && /^ask-[a-z0-9]{6,40}$/.test(yes) ? await asks.get(yes) : null;
      if (!isObj(saved) || saved.fingerprint !== fingerprint) {
        log(`runpod ${op}: yes refused (not this ask)`);
        return { ok: false, code: 'refused', message: 'That yes is not for this. Nothing was done; ask again.' };
      }
      await asks.delete(yes);                               // a yes is used once, even when the call then fails
      if (Number(saved.expires) < now()) {
        log(`runpod ${op}: yes refused (ran out)`);
        return { ok: false, code: 'refused', message: 'That yes ran out. Nothing was done; ask again.' };
      }
      if (typeof p.perHour === 'number' && typeof saved.perHour === 'number' && p.perHour > saved.perHour + 1e-9) {
        log(`runpod ${op}: yes refused (price went up)`);
        return { ok: false, code: 'refused', message: `The price went up to ${usd(p.perHour)} an hour since you said yes. Nothing was done; ask again.` };
      }
      log(`runpod ${op}: yes given, running`);
      return run();
    }
    const ask: Ask = {
      id: askId(), op, what: p.what,
      ...(typeof p.perHour === 'number' ? { perHour: p.perHour } : {}),
      ...(p.loses ? { loses: p.loses } : {}),
      expiresAt: new Date(now() + ASK_TTL_MS).toISOString(),
    };
    await asks.put(ask.id, { fingerprint, expires: now() + ASK_TTL_MS, perHour: ask.perHour ?? null, op });
    log(`runpod ${op}: asked`);
    const cost = typeof ask.perHour === 'number' ? ` It costs ${usd(ask.perHour)} an hour.` : '';
    return { ok: false, code: 'ask', message: `${ask.what}${cost}${ask.loses ? ` ${ask.loses}` : ''} Say yes to go ahead.`, ask };
  }

  /** A priced step: refused when the price cannot be told or is over the limit. */
  const priced = async (what: string, price: RunpodResult<number | null>, loses?: string) => {
    if (!price.ok) return price;
    if (price.data === null) return { ok: false as const, code: 'no_price' as const, message: 'RunPod\'s catalog does not say what that costs, so it was not done.' };
    const over = await withinLimit(price.data);
    if (over) return over;
    return { what, perHour: price.data, ...(loses ? { loses } : {}) };
  };

  const startPlan = (id: string) => async () => {
    const pod = await client.getPod(id); if (!pod.ok) return pod;
    return priced(`Start the pod "${pod.data.name || id}".`, await podPrice(pod.data));
  };

  return Object.freeze({
    listPods: client.listPods,
    getPod: client.getPod,
    podLogs: client.podLogs,
    gpuTypes: client.gpuTypes,
    cpuTypes: client.cpuTypes,
    dataCenter: client.dataCenter,
    templates: client.templates,
    volumes: client.volumes,
    registries: client.registries,
    createRegistry: client.createRegistry,
    balance: client.balance,
    limits: client.limits,
    spending: client.spending,
    stopPod: (id: string) => client.stopPod(id),

    createPod: (input: CreatePodInput, y: Yes = {}) => gated('createPod', input, y.yes, async () => {
      if (!isObj(input) || typeof input.name !== 'string' || !input.name.trim()) return fail('invalid', 'A new pod needs a name.');
      if (!input.gpu && !input.cpu) return fail('invalid', 'A new pod needs a GPU or a CPU type.');
      const size = input.gpu ? `${input.gpu.count ?? 1} × ${input.gpu.id}` : `${input.cpu!.vcpuCount} vCPU ${input.cpu!.id}`;
      return priced(`Make a new pod "${input.name}" on ${size}.`, await priceOf({ gpu: input.gpu, cpu: input.cpu, cloud: input.cloud }));
    }, () => client.createPod(input)),

    startPod: (id: string, y: Yes = {}) => gated('startPod', { id }, y.yes, startPlan(id), () => client.startPod(id)),

    restartPod: (id: string, y: Yes = {}) => gated('restartPod', { id }, y.yes, async () => {
      const pod = await client.getPod(id); if (!pod.ok) return pod;
      if (pod.data.status === 'RUNNING') return null;    // already running: a restart adds no cost
      return priced(`Start the pod "${pod.data.name || id}" again.`, await podPrice(pod.data));
    }, () => client.restartPod(id)),

    updatePod: (id: string, input: UpdatePodInput, y: Yes = {}) => gated('updatePod', { id, input }, y.yes, async () => {
      if (!isObj(input) || !Object.keys(input).length) return fail('invalid', 'Nothing to change was given.');
      const restarting = Object.keys(input).filter((k) => RESTARTING_FIELDS.includes(k));
      if (!restarting.length) return null;               // a name or a lock: costs nothing, loses nothing
      const pod = await client.getPod(id); if (!pod.ok) return pod;
      const name = pod.data.name || id;
      const grows = typeof input.disk === 'number' && typeof pod.data.disk === 'number' && input.disk > pod.data.disk;
      const what = grows ? `Make the pod "${name}" bigger: its disk from ${pod.data.disk} GB to ${input.disk} GB.` : `Change the pod "${name}" (${restarting.join(', ')}).`;
      return { what, loses: LOSES_CONTAINER };
    }, () => client.updatePod(id, input)),

    deletePod: (id: string, y: Yes = {}) => gated('deletePod', { id }, y.yes, async () => {
      const pod = await client.getPod(id); if (!pod.ok) return pod;
      return { what: `Delete the pod "${pod.data.name || id}" for good.`, loses: 'Everything on the pod that is not on a network volume is lost, and it cannot be brought back.' };
    }, () => client.deletePod(id)),

    createVolume: (input: CreateVolumeInput, y: Yes = {}) => gated('createVolume', input, y.yes, async () => {
      if (!isObj(input) || !input.name || !input.dataCenter || !Number.isInteger(input.size) || input.size < 10) return fail('invalid', 'A new volume needs a name, a size of at least 10 GB and a data center.');
      const dc = await client.dataCenter(input.dataCenter); if (!dc.ok) return dc;
      const vp = isObj(dc.data.networkVolumePrice) ? dc.data.networkVolumePrice : {};
      const perGb = Number(input.type === 'HIGH_PERFORMANCE' ? vp.highPerformancePerGbMonth : vp.standardPerGbMonth);
      const price: RunpodResult<number | null> = { ok: true, data: Number.isFinite(perGb) && perGb > 0 ? cents((perGb * input.size) / HOURS_PER_MONTH) : null };
      return priced(`Make a new ${input.size} GB network volume "${input.name}" in ${input.dataCenter}.`, price);
    }, () => client.createVolume(input)),

    updateVolume: (id: string, input: { name?: string; size?: number }, y: Yes = {}) => gated('updateVolume', { id, input }, y.yes, async () => {
      if (!isObj(input) || !Object.keys(input).length) return fail('invalid', 'Nothing to change was given.');
      if (input.size === undefined) return null;          // a new name
      const all = await client.volumes(); if (!all.ok) return all;
      const v = all.data.find((x) => x.id === id);
      if (!v) return fail('not_found', 'RunPod has no such volume.');
      if (!(Number(input.size) > v.size)) return fail('invalid', `A volume can only grow: it is ${v.size} GB now.`);
      const dc = await client.dataCenter(v.dataCenter); if (!dc.ok) return dc;
      const vp = isObj(dc.data.networkVolumePrice) ? dc.data.networkVolumePrice : {};
      const perGb = Number(v.type === 'HIGH_PERFORMANCE' ? vp.highPerformancePerGbMonth : vp.standardPerGbMonth);
      const whole = Number.isFinite(perGb) && perGb > 0 ? cents((perGb * Number(input.size)) / HOURS_PER_MONTH) : null;
      const added = whole === null ? null : cents((perGb * (Number(input.size) - v.size)) / HOURS_PER_MONTH);
      // the limit is for the whole volume; the ask says what the growth adds
      const p = await priced(`Make the volume "${v.name}" bigger: from ${v.size} GB to ${input.size} GB.`, { ok: true, data: whole });
      return 'ok' in p ? p : { ...p, perHour: added ?? p.perHour };
    }, () => client.updateVolume(id, input)),

    deleteVolume: (id: string, y: Yes = {}) => gated('deleteVolume', { id }, y.yes, async () => {
      const all = await client.volumes(); if (!all.ok) return all;
      const v = all.data.find((x) => x.id === id);
      if (!v) return fail('not_found', 'RunPod has no such volume.');
      return { what: `Delete the network volume "${v.name}" (${v.size} GB, ${v.dataCenter}) for good.`, loses: `All ${v.size} GB on it is lost, and it cannot be brought back.` };
    }, () => client.deleteVolume(id)),

    no: async (askId: string) => {
      const had = typeof askId === 'string' && /^ask-[a-z0-9]{6,40}$/.test(askId) && isObj(await asks.get(askId));
      if (had) { await asks.delete(askId); log('runpod ask dropped: answered no'); }
      return { ok: true as const, data: { dropped: had } };
    },

    getLimit,
    setLimit: async (perHour: number) => {
      const v = Number(perHour);
      if (!Number.isFinite(v) || v <= 0 || v > LIMIT_CAP) return { ok: false as const, code: 'invalid' as const, message: `The limit is dollars an hour, more than 0 and at most ${LIMIT_CAP}.` };
      const limit = Math.round(v * 100) / 100;
      try { await o.settings.set(LIMIT_SETTING, limit); } catch (e) { return fail('failed', `axHub did not keep the limit: ${scrub(String((e as Error)?.message ?? e))}`); }
      log(`runpod limit set to ${usd(limit)} an hour`);
      return { ok: true as const, data: { limit } };
    },
    priceOf,
  });
}
