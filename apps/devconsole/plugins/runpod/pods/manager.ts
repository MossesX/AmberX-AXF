/**
 * The pod manager: the real `TabPods` of the RunPod app (runpod-tab@1, `tabs/contract.ts`).
 *
 * The app does the shared part for every tab plugin: start, stop, price, time, logs, stopping an idle pod, and asking
 * Brett for the yes. No plugin talks to RunPod by itself or holds the key: everything goes through the RunPod
 * service's guard (`service/guard.ts`), and a plugin is handed a broker (`for(plugin)`) that reaches its own pods
 * only. A pod of another plugin answers `not_found`, exactly as one that does not exist.
 *
 *   const pods = createPodManager({ guard: rp.guard, store: createPodStore(ctx) });
 *   await pods.load();                        // what the store keeps, before anything else
 *   pods.open('llm-chat', 'tab-1', manifest); // a tab was opened: its pods are known, none is started
 *   const b = pods.for('llm-chat');           // what the plugin is handed (through the broker door)
 *   await b.start('tab-1', 'main');           // { ok: false, code: 'needs_yes', ask } : nothing runs yet
 *   await pods.yes(ask.id);                   // Brett said yes: now it is made or started on RunPod
 *   const stop = pods.every(60_000);          // idle stop: every minute, pods idle too long are stopped
 *
 * What asks Brett first (the guard's rule, with the price per hour or what will be lost): making a pod, starting one,
 * a bigger disk, and deleting. Nothing starts until he says yes. A start over the most-per-hour limit is refused.
 *
 * Stop keeps the pod's disk on RunPod (it still costs a little, by the GB); delete wipes it and it cannot be brought
 * back. Closing a tab stops its pods (only when told to) and keeps the ones still on RunPod in the app's own list,
 * so their disk can be deleted later; the plugin no longer sees them.
 *
 * Changing tabs never stops a pod: the manager has no tie to which tab is in view. It knows tabs that are open or
 * closed, nothing else.
 *
 * What the app itself sees (`overview`): every pod of every plugin with its name, what it is for, where it stands,
 * how long it has run, its price per hour and what it cost so far, and the totals. Its actions: start, stop, restart,
 * change (a bigger disk), delete, and stop all.
 *
 * Every change of a pod is written to the store (Postgres on axHub) as it happens, one write after the other;
 * `flush()` waits for them. Nothing is kept anywhere else.
 */
import {
  POD_STATE_WORDS, TAB_LIMITS, normalizeTabManifest, tabManifestProblems,
  type AppPodView, type BrokerAnswer, type BrokerCode, type BrokerNo, type PodAsk, type PodBroker, type PodPrice,
  type PodTime, type PodView, type TabManifest, type TabPodNeeds, type TabPods,
} from '../tabs/contract';
import type { CpuType, CreatePodInput, GpuType, GuardError, GuardResult, RunpodGuard } from '../service/index';
import { PODS_SCHEMA, type PendingAsk, type PendingOp, type PodRecord, type PodStore } from './store';

/** What the manager needs of the guard. */
export type PodGuard = Pick<RunpodGuard,
  'listPods' | 'getPod' | 'podLogs' | 'gpuTypes' | 'cpuTypes' | 'priceOf'
  | 'stopPod' | 'createPod' | 'startPod' | 'restartPod' | 'updatePod' | 'deletePod' | 'no'>;

/** The container disk of every pod, in GB: what is on it is lost at a stop; the pod's own disk (`diskGb`) is kept. */
export const CONTAINER_DISK_GB = 20;
/** Where the pod's kept disk is mounted in it. */
export const VOLUME_PATH = '/workspace';
/** How often the idle stop looks, when nobody says. */
export const SWEEP_EVERY_MS = 60_000;
/** What a stopped pod that still has its disk is told with. */
export const KEPT_DISK_NOTE = 'Stopped. Its disk is kept on RunPod and still costs a little until it is deleted.';

export interface PodManagerOptions {
  guard: PodGuard;
  store: PodStore;
  /** the clock, in milliseconds */
  now?: () => number;
  /** one line per thing that happened; never holds the key (the guard never hands it out) */
  log?: (line: string) => void;
}

/** What Brett is asked, as the app lists it. */
export type ManagerAsk = PodAsk & { plugin: string; op: PendingOp; loses?: string; expiresAt: string };

/** One pod, as the app itself sees it. */
export interface PodRow extends AppPodView {
  /** what it is for */
  purpose: string;
  /** its id on RunPod, once it was made */
  runpodId: string | null;
  /** seconds this run has lasted (0 while it is not running) */
  runningSeconds: number;
  /** US dollars it cost so far, all its runs */
  spent: number;
  idleMinutes: number;
  diskGb: number;
  /** its tab is open (false: the tab was closed and the pod is still on RunPod) */
  tabOpen: boolean;
  /** what a stopped pod still costs, in plain words */
  note?: string;
}

export interface PodOverview {
  pods: PodRow[];
  running: number;
  /** US dollars an hour of every pod running now */
  perHourNow: number;
  /** US dollars every pod cost so far */
  spent: number;
}

export interface PodManager extends TabPods {
  /** read what the store keeps; every other call waits for it */
  load(): Promise<{ pods: number; problems: string[] }>;
  /** wait for every write so far; answers the writes that failed, in plain words */
  flush(): Promise<string[]>;
  asks(): ManagerAsk[];
  /** every pod of every plugin, open tab or closed, with the totals: the app's view, never a plugin's */
  overview(): PodOverview;
  /* the app's own actions (Brett's buttons): on any pod, whoever it belongs to */
  start(tab: string, pod: string): Promise<BrokerAnswer<{ pod: PodRow }>>;
  stop(tab: string, pod: string): Promise<BrokerAnswer<{ pod: PodRow }>>;
  restart(tab: string, pod: string): Promise<BrokerAnswer<{ pod: PodRow }>>;
  /** a bigger disk for the pod */
  change(tab: string, pod: string, to: { diskGb: number }): Promise<BrokerAnswer<{ pod: PodRow }>>;
  /** delete the pod on RunPod, its disk with it: asks first */
  remove(tab: string, pod: string): Promise<BrokerAnswer<{ pod: PodRow }>>;
  stopAll(): Promise<{ stopped: PodRow[]; failed: Array<{ pod: PodRow; message: string }> }>;
  /** read where each pod stands on RunPod, and follow it (a pod stopped or deleted there) */
  refresh(): Promise<BrokerAnswer<{ changed: PodRow[] }>>;
  /** run the idle stop every `ms` (the default a minute); answers how to stop it */
  every(ms?: number): () => void;
}

const no = (code: BrokerCode, message: string, ask?: PodAsk): BrokerNo => ({ ok: false, code, message, ...(ask ? { ask } : {}) });
const NOT_FOUND = 'There is no such pod in your tabs.';
const NOT_READ = 'The pods are still being read. Try again in a moment.';
const money = (n: number) => `$${n.toFixed(2)}`;
const round = (n: number, d = 4) => Math.round(n * 10 ** d) / 10 ** d;
const iso = (ms: number) => new Date(ms).toISOString();
const ms = (s: string | null | undefined) => (s ? Date.parse(s) : NaN);
const isWords = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const live = (r: PodRecord) => r.state !== 'stopped' && r.state !== 'failed';

/** A guard's "no" as a broker's. */
function fromGuard(r: GuardError): BrokerNo {
  switch (r.code) {
    case 'not_found': return no('not_found', r.message);
    case 'invalid': return no('invalid', r.message);
    case 'over_limit': case 'no_limit': case 'no_price': case 'refused': case 'not_allowed': return no('refused', r.message);
    default: return no('not_available', r.message); // not_answering, rate_limited, no_key, wrong_key, failed
  }
}

/** The cheapest GPU RunPod has that fits what the pod needs. Pure. */
export function pickGpu(types: readonly GpuType[], needs: TabPodNeeds): GpuType | null {
  const count = needs.gpus ?? 1;
  const fit = types.filter((g) => g && g.secure !== false && g.availability !== 'NONE' && Number(g.price?.secure) > 0
    && (needs.gpuMemoryGb === undefined || Number(g.memory) >= needs.gpuMemoryGb) && (!g.maxCount || g.maxCount >= count));
  fit.sort((a, b) => a.price.secure - b.price.secure || a.memory - b.memory || a.id.localeCompare(b.id));
  return fit[0] ?? null;
}

/** The cheapest CPU type RunPod has that fits, with how many vCPUs (enough cores and enough memory). Pure. */
export function pickCpu(types: readonly CpuType[], needs: TabPodNeeds): { type: CpuType; vcpuCount: number } | null {
  const out: Array<{ type: CpuType; vcpuCount: number; price: number }> = [];
  for (const c of types) {
    if (!c || c.availability === 'NONE' || !(Number(c.price?.securePerVcpu) > 0) || !(c.ramGbPerVcpu > 0)) continue;
    const vcpuCount = Math.max(needs.cores ?? 1, Math.ceil(needs.memoryGb / c.ramGbPerVcpu), c.vcpu?.min ?? 1);
    if (c.vcpu?.max && vcpuCount > c.vcpu.max) continue;
    out.push({ type: c, vcpuCount, price: c.price.securePerVcpu * vcpuCount });
  }
  out.sort((a, b) => a.price - b.price || a.type.id.localeCompare(b.type.id));
  return out[0] ? { type: out[0].type, vcpuCount: out[0].vcpuCount } : null;
}

/**
 * What RunPod is asked to make, from what the pod needs: the guard's own fields (`gpu` / `cpu`, `disk`) for its
 * price and its ask, and RunPod's (`gpuTypeIds`, `containerDiskInGb`, `volumeInGb`, …). Pure.
 */
export function createInputOf(rec: Pick<PodRecord, 'plugin' | 'label' | 'needs'>, pick: { gpu?: GpuType; cpu?: { type: CpuType; vcpuCount: number } }): CreatePodInput {
  const n = rec.needs;
  const image = /[/:]/.test(n.template);
  const input: CreatePodInput = {
    name: `${rec.plugin}: ${rec.label}`.slice(0, 120),
    ...(image ? { image: n.template, imageName: n.template } : { templateId: n.template }),
    cloud: 'SECURE',
    disk: n.diskGb,
    containerDiskInGb: CONTAINER_DISK_GB,
    volumeInGb: n.diskGb,
    volumeMountPath: VOLUME_PATH,
    ports: (n.ports ?? []).map((p) => `${p.port}/${p.kind}`),
  };
  if (pick.gpu) Object.assign(input, { computeType: 'GPU', gpu: { id: pick.gpu.id, count: n.gpus ?? 1 }, gpuTypeIds: [pick.gpu.id], gpuCount: n.gpus ?? 1 });
  else if (pick.cpu) Object.assign(input, { computeType: 'CPU', cpu: { id: pick.cpu.type.id, vcpuCount: pick.cpu.vcpuCount }, cpuFlavorIds: [pick.cpu.type.id], vcpuCount: pick.cpu.vcpuCount });
  return input;
}

export function createPodManager(o: PodManagerOptions): PodManager {
  const now = o.now ?? (() => Date.now());
  const g = o.guard;
  const log = (line: string) => { try { o.log?.(line); } catch { /* a log never stops a pod */ } };

  /** every pod record, open tab or closed, by tab then pod */
  const recs = new Map<string, Map<string, PodRecord>>();
  /** every open tab and its plugin */
  const tabs = new Map<string, string>();
  let loaded = false;
  let writes: Promise<unknown> = Promise.resolve();
  let writeProblems: string[] = [];
  const locks = new Map<PodRecord, Promise<unknown>>();

  const said = (r: PodRecord, line: string) => { r.log.push(`${iso(now())} ${line}`); log(`runpod pod ${r.plugin}/${r.tab}/${r.pod}: ${line}`); };
  const save = (r: PodRecord) => {
    r.updatedAt = iso(now());
    const copy = JSON.parse(JSON.stringify(r)) as PodRecord;
    writes = writes.then(() => o.store.put(copy)).catch((e) => { writeProblems.push(String((e as Error)?.message ?? e)); });
  };
  const drop = (r: PodRecord) => {
    writes = writes.then(() => o.store.remove(r.tab, r.pod)).catch((e) => { writeProblems.push(String((e as Error)?.message ?? e)); });
  };
  /** one change of a pod at a time: a second tap waits for the first */
  const locked = <T>(r: PodRecord, fn: () => Promise<T>): Promise<T> => {
    const before = locks.get(r) ?? Promise.resolve();
    const next = before.then(fn, fn);
    locks.set(r, next.catch(() => undefined));
    return next;
  };

  const runSeconds = (r: PodRecord) => (r.state === 'running' && r.startedAt ? Math.max(0, Math.floor((now() - ms(r.startedAt)) / 1000)) : 0);
  const thisRun = (r: PodRecord) => (r.state === 'running' && r.startedAt ? (Math.max(0, now() - ms(r.startedAt)) / 3_600_000) * r.pricePerHour : 0);
  const spent = (r: PodRecord) => round(r.spentBefore + thisRun(r));

  const own = (r: PodRecord): PodView => ({
    tab: r.tab, pod: r.pod, label: r.label, state: r.state, stateLabel: POD_STATE_WORDS[r.state], pricePerHour: r.pricePerHour,
    ...(r.state === 'running' && r.startedAt ? { startedAt: r.startedAt } : {}), ...(r.reason ? { reason: r.reason } : {}),
  });
  const view = (r: PodRecord): AppPodView => ({ plugin: r.plugin, ...own(r) });
  const row = (r: PodRecord): PodRow => ({
    ...view(r), purpose: r.purpose, runpodId: r.runpodId, runningSeconds: runSeconds(r), spent: spent(r),
    idleMinutes: r.needs.idleMinutes!, diskGb: r.needs.diskGb, tabOpen: !r.closedAt,
    ...(r.state === 'stopped' && r.runpodId ? { note: KEPT_DISK_NOTE } : {}),
  });
  const askView = (r: PodRecord): ManagerAsk | null => r.ask ? {
    id: r.ask.id, plugin: r.plugin, tab: r.tab, pod: r.pod, op: r.ask.op, what: r.ask.what, pricePerHour: r.ask.pricePerHour ?? 0,
    ...(r.ask.loses ? { loses: r.ask.loses } : {}), expiresAt: r.ask.expiresAt,
  } : null;

  const every = (): PodRecord[] => [...recs.values()].flatMap((m) => [...m.values()]);
  const get = (tab: string, pod: string): PodRecord | null => recs.get(tab)?.get(pod) ?? null;
  /** a pod of one plugin's own open tab; anything else is not there, whoever it belongs to */
  const find = (plugin: string, tab: string, pod: string): PodRecord | null => {
    const r = get(tab, pod);
    return r && r.plugin === plugin && tabs.get(tab) === plugin && !r.closedAt ? r : null;
  };
  const put = (r: PodRecord) => { let m = recs.get(r.tab); if (!m) recs.set(r.tab, (m = new Map())); m.set(r.pod, r); };
  const forget = (r: PodRecord) => { const m = recs.get(r.tab); m?.delete(r.pod); if (m && !m.size) recs.delete(r.tab); };

  /** the run ends: what it cost is added up, the pod is stopped */
  const settle = (r: PodRecord, reason: string) => {
    r.spentBefore = round(r.spentBefore + thisRun(r), 6);
    r.state = 'stopped'; r.startedAt = null; r.usedAt = null; r.reason = reason;
  };
  const begin = (r: PodRecord, startedAt = now()) => {
    r.state = 'running'; r.startedAt = iso(startedAt); r.usedAt = iso(now()); delete r.reason;
  };
  const clearAsk = (r: PodRecord, tellGuard: boolean) => {
    if (!r.ask) return;
    const id = r.ask.id;
    r.ask = null;
    if (tellGuard) void g.no(id).catch(() => undefined);
  };

  /** what to ask RunPod to make, and its price */
  const inputFor = async (r: PodRecord): Promise<{ ok: true; input: CreatePodInput } | BrokerNo> => {
    if (r.needs.compute === 'gpu') {
      const t = await g.gpuTypes(); if (!t.ok) return fromGuard(t);
      const gpu = pickGpu(t.data, r.needs);
      if (!gpu) return no('refused', `RunPod has no GPU free right now with ${r.needs.gpuMemoryGb ?? 'any'} GB graphics memory for ${r.needs.gpus ?? 1} GPU${(r.needs.gpus ?? 1) === 1 ? '' : 's'}.`);
      return { ok: true, input: createInputOf(r, { gpu }) };
    }
    const t = await g.cpuTypes(); if (!t.ok) return fromGuard(t);
    const cpu = pickCpu(t.data, r.needs);
    if (!cpu) return no('refused', `RunPod has no CPU pod free right now with ${r.needs.memoryGb} GB memory.`);
    return { ok: true, input: createInputOf(r, { cpu }) };
  };

  /** an ask from the guard is kept on the pod until Brett answers it */
  const keepAsk = (r: PodRecord, op: PendingOp, args: Record<string, unknown>, res: GuardResult<unknown>): BrokerNo | null => {
    if (res.ok || res.code !== 'ask') return null;
    const a = res.ask;
    const pending: PendingAsk = { id: a.id, op, args, what: a.what, ...(typeof a.perHour === 'number' ? { pricePerHour: a.perHour } : {}), ...(a.loses ? { loses: a.loses } : {}), expiresAt: a.expiresAt };
    r.ask = pending;
    if (op === 'create' || op === 'start' || (op === 'restart' && r.state !== 'running')) { r.state = 'waiting'; delete r.reason; }
    if ((op === 'create' || op === 'start' || op === 'restart') && typeof a.perHour === 'number') r.pricePerHour = a.perHour;
    said(r, `Asked: ${a.what}${typeof a.perHour === 'number' ? ` ${money(a.perHour)} an hour.` : ''} Waiting for a yes.`);
    save(r);
    return no('needs_yes', res.message, askView(r)!);
  };
  const waitingAsk = (r: PodRecord, ops: PendingOp[]): BrokerNo | null => {
    if (!r.ask || !ops.includes(r.ask.op)) return null;
    if (ms(r.ask.expiresAt) < now()) { clearAsk(r, true); if (r.state === 'waiting') r.state = 'stopped'; save(r); return null; }
    return no('needs_yes', `${r.ask.what} It waits for Brett's yes.`, askView(r)!);
  };

  /** start a pod: made on RunPod the first time, started after; always asks first */
  const startRec = (r: PodRecord): Promise<BrokerAnswer<{ rec: PodRecord }>> => locked(r, async () => {
    if (r.state === 'running' || r.state === 'starting') return { ok: true, rec: r };
    const waiting = waitingAsk(r, ['create', 'start', 'restart']); if (waiting) return waiting;
    clearAsk(r, true);
    for (let tries = 0; tries < 2; tries++) {
      if (r.runpodId) {
        const res = await g.startPod(r.runpodId);
        const asked = keepAsk(r, 'start', { id: r.runpodId }, res); if (asked) return asked;
        if (res.ok) { begin(r); said(r, 'Started'); save(r); return { ok: true, rec: r }; }
        if (res.code === 'not_found') { said(r, 'It was gone on RunPod: a new one is made'); r.runpodId = null; continue; }
        r.reason = res.message; said(r, `Not started: ${res.message}`); save(r);
        return fromGuard(res);
      }
      const inp = await inputFor(r);
      if (!inp.ok) { r.reason = inp.message; said(r, `Not started: ${inp.message}`); save(r); return inp; }
      const res = await g.createPod(inp.input);
      const asked = keepAsk(r, 'create', { input: inp.input }, res); if (asked) return asked;
      if (res.ok) { r.runpodId = res.data.id; begin(r); said(r, 'Made and started'); save(r); return { ok: true, rec: r }; }
      r.reason = res.message; said(r, `Not started: ${res.message}`); save(r);
      return fromGuard(res);
    }
    return no('not_available', 'RunPod did not keep the pod. Try again.');
  });

  /** stop a pod (or take back the start that waits for a yes); the disk stays */
  const stopRec = (r: PodRecord, reason: string): Promise<BrokerAnswer<{ rec: PodRecord }>> => locked(r, async () => {
    if (r.state === 'waiting') { clearAsk(r, true); r.state = 'stopped'; r.reason = `Not started: ${reason.replace(/^Stopped:?\s*/, '')}`; said(r, r.reason); save(r); return { ok: true, rec: r }; }
    if (!live(r)) return { ok: true, rec: r };
    if (!r.runpodId) { settle(r, reason); said(r, reason); save(r); return { ok: true, rec: r }; }
    const res = await g.stopPod(r.runpodId);
    if (!res.ok && res.code !== 'not_found') { said(r, `Could not stop: ${res.message}`); save(r); return fromGuard(res); }
    if (!res.ok) r.runpodId = null;
    settle(r, reason);
    said(r, r.runpodId ? `${reason}. Its disk is kept.` : `${reason}. It was already gone on RunPod.`);
    save(r);
    return { ok: true, rec: r };
  });

  const need = <T>(fn: () => Promise<BrokerAnswer<T>>): Promise<BrokerAnswer<T>> => (loaded ? fn() : Promise.resolve(no('not_available', NOT_READ)));

  const priceOf = async (r: PodRecord): Promise<BrokerAnswer<PodPrice>> => {
    let perHour = r.pricePerHour;
    if (!(perHour > 0) && !live(r)) {
      const inp = await inputFor(r);
      if (!inp.ok) return inp;
      const p = await g.priceOf({ gpu: inp.input.gpu ?? null, cpu: inp.input.cpu ?? null, cloud: inp.input.cloud });
      if (!p.ok) return fromGuard(p);
      if (p.data === null) return no('not_available', 'RunPod\'s catalog does not say what that pod costs.');
      perHour = p.data;
    }
    return { ok: true, pricePerHour: perHour, spent: round(spent(r), 2), currency: 'USD' };
  };

  const timeOf = (r: PodRecord): PodTime => {
    const idleMinutes = r.needs.idleMinutes!;
    const running = r.state === 'running' && !!r.startedAt;
    const idle = running ? Math.max(0, Math.floor((now() - ms(r.usedAt ?? r.startedAt)) / 1000)) : 0;
    return { startedAt: running ? r.startedAt : null, runningSeconds: runSeconds(r), idleSeconds: idle, idleMinutes, stopsInSeconds: running ? Math.max(0, idleMinutes * 60 - idle) : null };
  };

  const logsOf = async (r: PodRecord, lines = TAB_LIMITS.logLines.default): Promise<BrokerAnswer<{ lines: string[] }>> => {
    const n = Math.min(TAB_LIMITS.logLines.max, Math.max(1, Math.floor(Number(lines) || TAB_LIMITS.logLines.default)));
    const out = [...r.log];
    if (r.runpodId && live(r)) {
      const res = await g.podLogs(r.runpodId, { tail: n });
      if (res.ok) out.push(...res.data.map((l) => `${l.ts ?? ''} ${l.source ? `[${l.source}] ` : ''}${l.line}`.trim()));
      else out.push(`RunPod's logs could not be read: ${res.message}`);
    }
    return { ok: true, lines: out.slice(-n) };
  };

  const usedRec = (r: PodRecord) => { if (r.state === 'running') { r.usedAt = iso(now()); save(r); } };

  const brokerFor = (plugin: string): PodBroker => {
    const mine = <T>(tab: string, pod: string, fn: (r: PodRecord) => Promise<BrokerAnswer<T>>) => need(async () => {
      const r = find(plugin, String(tab), String(pod));
      return r ? fn(r) : no('not_found', NOT_FOUND);
    });
    return Object.freeze({
      list: async () => (loaded ? every().filter((r) => r.plugin === plugin && tabs.get(r.tab) === plugin && !r.closedAt).map(own) : []),
      start: (tab: string, pod: string) => mine(tab, pod, async (r) => { const a = await startRec(r); return a.ok ? { ok: true as const, pod: own(a.rec) } : a; }),
      stop: (tab: string, pod: string) => mine(tab, pod, async (r) => { const a = await stopRec(r, 'Stopped by its tab'); return a.ok ? { ok: true as const, pod: own(a.rec) } : a; }),
      price: (tab: string, pod: string) => mine(tab, pod, priceOf),
      time: (tab: string, pod: string) => mine(tab, pod, async (r) => ({ ok: true as const, ...timeOf(r) })),
      logs: (tab: string, pod: string, lo: { lines?: number } = {}) => mine(tab, pod, (r) => logsOf(r, lo.lines)),
      used: (tab: string, pod: string) => mine(tab, pod, async (r) => { usedRec(r); return { ok: true as const, pod: own(r) }; }),
    });
  };

  /** an app action on any pod */
  const app = (tab: string, pod: string, fn: (r: PodRecord) => Promise<BrokerAnswer<{ rec: PodRecord }>>) => need(async (): Promise<BrokerAnswer<{ pod: PodRow }>> => {
    const r = get(String(tab), String(pod));
    if (!r) return no('not_found', 'There is no such pod.');
    const a = await fn(r);
    return a.ok ? { ok: true, pod: row(a.rec) } : a;
  });

  const sweep = async (): Promise<AppPodView[]> => {
    if (!loaded) return [];
    const out: AppPodView[] = [];
    for (const r of every()) {
      if (r.state !== 'running' || !r.startedAt) continue;
      const mins = r.needs.idleMinutes!;
      if (now() - ms(r.usedAt ?? r.startedAt) < mins * 60_000) continue;
      const a = await stopRec(r, `Stopped: idle for ${mins} minute${mins === 1 ? '' : 's'}`);
      if (a.ok) out.push(view(r));
    }
    return out;
  };

  return {
    async load() {
      const all = await o.store.all();
      recs.clear(); tabs.clear();
      for (const r of all) { put(r); if (!r.closedAt) tabs.set(r.tab, r.plugin); }
      loaded = true;
      return { pods: all.length, problems: o.store.problems() };
    },
    async flush() {
      let seen: Promise<unknown>;
      do { seen = writes; await seen; } while (seen !== writes);
      const out = writeProblems; writeProblems = [];
      return out;
    },

    open(plugin, tab, manifest: TabManifest) {
      if (!loaded) return no('not_available', NOT_READ);
      const problems = tabManifestProblems(manifest, { plugin });
      if (problems.length) return no('invalid', `That tab cannot open: ${problems.join(' ')}`);
      if (!isWords(tab)) return no('invalid', 'A tab has an id.');
      if (tabs.has(tab)) return no('invalid', `Tab "${tab}" is already open.`);
      const m = normalizeTabManifest(manifest);
      const stamp = iso(now());
      const old = recs.get(tab);
      if (old) for (const r of [...old.values()]) if (r.plugin !== plugin || !m.pods.some((p) => p.id === r.pod)) {
        // a closed tab of another plugin (or a pod its manifest no longer has) under the same id: not this tab's
        if (r.runpodId) return no('invalid', `Tab "${tab}" was closed with a pod still on RunPod ("${r.label}"). Delete that pod first, or open the tab under another id.`);
        forget(r); drop(r);
      }
      const pods: AppPodView[] = [];
      for (const needs of m.pods) {
        const was = get(tab, needs.id);
        const r: PodRecord = was ?? {
          $axf: PODS_SCHEMA, plugin, tab, pod: needs.id, label: needs.label, purpose: m.description ?? m.label, needs,
          runpodId: null, state: 'stopped', startedAt: null, usedAt: null, spentBefore: 0, pricePerHour: 0, ask: null, log: [],
          openedAt: stamp, updatedAt: stamp,
        };
        if (was) { delete r.closedAt; r.needs = { ...needs, diskGb: Math.max(needs.diskGb, was.needs.diskGb) }; r.label = needs.label; r.purpose = m.description ?? m.label; }
        said(r, was ? 'Its tab was opened again' : 'Its tab was opened');
        put(r); save(r);
        pods.push(view(r));
      }
      tabs.set(tab, plugin);
      return { ok: true, pods };
    },

    async close(tab, co = {}) {
      if (!loaded) return no('not_available', NOT_READ);
      if (!tabs.has(tab)) return no('not_found', `Tab "${tab}" is not open.`);
      const mine = [...(recs.get(tab)?.values() ?? [])];
      const on = mine.filter(live);
      if (on.length && !co.stop) return no('refused', `${on.map((r) => r.label).join(' and ')} ${on.length === 1 ? 'is' : 'are'} still on. Stop ${on.length === 1 ? 'it' : 'them'} to close the tab.`);
      const stopped: AppPodView[] = [];
      for (const r of on) {
        const a = await stopRec(r, 'Stopped: its tab was closed');
        if (!a.ok) return no(a.code, `The tab stays open: ${r.label} could not be stopped. ${a.message}`);
        stopped.push(view(r));
      }
      for (const r of mine) {
        clearAsk(r, true);
        if (r.runpodId) { r.closedAt = iso(now()); said(r, 'Its tab was closed; its disk is kept on RunPod until it is deleted'); save(r); } else { forget(r); drop(r); }
      }
      tabs.delete(tab);
      return { ok: true, stopped };
    },

    for: brokerFor,
    all: () => (loaded ? every().filter((r) => !r.closedAt).map(view) : []),
    asks: () => every().map(askView).filter((a): a is ManagerAsk => !!a),

    yes: (askId) => need(async (): Promise<BrokerAnswer<{ pod: AppPodView }>> => {
      const r = every().find((x) => x.ask?.id === askId);
      if (!r || !r.ask) return no('not_found', 'That was already answered, or never asked.');
      return locked(r, async (): Promise<BrokerAnswer<{ pod: AppPodView }>> => {
        const a = r.ask;
        if (!a || a.id !== askId) return no('not_found', 'That was already answered, or never asked.');
        r.ask = null;
        const y = { yes: a.id };
        const failed = (res: GuardError): BrokerNo => {
          if (r.state === 'waiting') r.state = 'stopped';
          r.reason = res.message; said(r, `Not done: ${res.message}`); save(r);
          return fromGuard(res);
        };
        const id = String(a.args.id ?? '');
        if (a.op === 'create') {
          const res = await g.createPod(a.args.input as CreatePodInput, y);
          if (!res.ok) return failed(res);
          r.runpodId = res.data.id; begin(r); said(r, 'Brett said yes: made and started');
        } else if (a.op === 'start' || a.op === 'restart') {
          const was = r.state;
          const res = a.op === 'start' ? await g.startPod(id, y) : await g.restartPod(id, y);
          if (!res.ok) return failed(res);
          if (was !== 'running') begin(r);
          said(r, `Brett said yes: ${a.op === 'start' ? 'started' : 'started again'}`);
        } else if (a.op === 'change') {
          const input = a.args.input as { disk?: number };
          const res = await g.updatePod(id, input as Record<string, unknown>, y);
          if (!res.ok) return failed(res);
          if (typeof input.disk === 'number') r.needs = { ...r.needs, diskGb: input.disk };
          said(r, `Brett said yes: its disk is now ${r.needs.diskGb} GB`);
        } else {
          const res = await g.deletePod(id, y);
          if (!res.ok && res.code !== 'not_found') return failed(res);
          if (live(r)) settle(r, 'Deleted'); else r.reason = 'Deleted';
          r.runpodId = null;
          said(r, 'Brett said yes: deleted on RunPod, its disk with it');
          if (r.closedAt) { forget(r); drop(r); return { ok: true, pod: view(r) }; }
        }
        save(r);
        return { ok: true, pod: view(r) };
      });
    }),

    no(askId) {
      const r = every().find((x) => x.ask?.id === askId);
      if (!r || !r.ask) return no('not_found', 'That was already answered, or never asked.');
      const op = r.ask.op;
      clearAsk(r, true);
      if (r.state === 'waiting') { r.state = 'stopped'; r.reason = 'Not started: the answer was no'; }
      said(r, `The answer was no (${op})`);
      save(r);
      return { ok: true, pod: view(r) };
    },

    sweep,

    overview() {
      const pods = every().map(row).sort((a, b) => a.plugin.localeCompare(b.plugin) || a.tab.localeCompare(b.tab) || a.pod.localeCompare(b.pod));
      const running = pods.filter((p) => p.state === 'running');
      return { pods, running: running.length, perHourNow: round(running.reduce((s, p) => s + p.pricePerHour, 0)), spent: round(pods.reduce((s, p) => s + p.spent, 0)) };
    },

    start: (tab, pod) => app(tab, pod, (r) => (r.closedAt ? Promise.resolve(no('refused', 'Its tab is closed. Open the tab to start it.')) : startRec(r))),
    stop: (tab, pod) => app(tab, pod, (r) => stopRec(r, 'Stopped by Brett')),
    restart: (tab, pod) => app(tab, pod, (r) => {
      if (r.closedAt) return Promise.resolve(no('refused', 'Its tab is closed. Open the tab to start it.'));
      if (r.state !== 'running' || !r.runpodId) return startRec(r);
      return locked(r, async () => {
        const waiting = waitingAsk(r, ['restart']); if (waiting) return waiting;
        const res = await g.restartPod(r.runpodId!);
        const asked = keepAsk(r, 'restart', { id: r.runpodId }, res); if (asked) return asked;
        if (!res.ok) { said(r, `Could not start again: ${res.message}`); save(r); return fromGuard(res); }
        r.usedAt = iso(now()); said(r, 'Started again'); save(r);
        return { ok: true, rec: r };
      });
    }),
    change: (tab, pod, to) => app(tab, pod, (r) => locked(r, async () => {
      const disk = Number(to?.diskGb);
      if (!Number.isInteger(disk) || disk > TAB_LIMITS.diskGb.max) return no('invalid', `The disk is a whole number of GB, at most ${TAB_LIMITS.diskGb.max}.`);
      if (disk <= r.needs.diskGb) return no('invalid', `A disk can only grow: it is ${r.needs.diskGb} GB now.`);
      if (!r.runpodId) { r.needs = { ...r.needs, diskGb: disk }; said(r, `Its disk will be ${disk} GB when it is made`); save(r); return { ok: true, rec: r }; }
      const waiting = waitingAsk(r, ['change']); if (waiting) return waiting;
      const input = { disk, volumeInGb: disk };
      const res = await g.updatePod(r.runpodId, input);
      const asked = keepAsk(r, 'change', { id: r.runpodId, input }, res); if (asked) return asked;
      if (!res.ok) return fromGuard(res);
      r.needs = { ...r.needs, diskGb: disk }; said(r, `Its disk is now ${disk} GB`); save(r);
      return { ok: true, rec: r };
    })),
    remove: (tab, pod) => app(tab, pod, (r) => locked(r, async () => {
      if (!r.runpodId) return no('invalid', 'That pod is not on RunPod, so there is nothing to delete.');
      const waiting = waitingAsk(r, ['delete']); if (waiting) return waiting;
      const res = await g.deletePod(r.runpodId);
      const asked = keepAsk(r, 'delete', { id: r.runpodId }, res); if (asked) return asked;
      if (!res.ok) return fromGuard(res);
      settle(r, 'Deleted'); r.runpodId = null; said(r, 'Deleted on RunPod'); save(r);
      return { ok: true, rec: r };
    })),
    async stopAll() {
      const stopped: PodRow[] = [];
      const failed: Array<{ pod: PodRow; message: string }> = [];
      if (!loaded) return { stopped, failed };
      for (const r of every().filter(live)) {
        const a = await stopRec(r, 'Stopped: stop all');
        if (a.ok) stopped.push(row(r)); else failed.push({ pod: row(r), message: a.message });
      }
      return { stopped, failed };
    },

    refresh: () => need(async (): Promise<BrokerAnswer<{ changed: PodRow[] }>> => {
      const res = await g.listPods();
      if (!res.ok) return fromGuard(res);
      const on = new Map(res.data.map((p) => [p.id, p]));
      const changed: PodRow[] = [];
      for (const r of every()) {
        if (!r.runpodId) continue;
        const p = on.get(r.runpodId);
        let moved = false;
        if (!p || p.status === 'TERMINATED') {
          if (live(r) && r.state !== 'waiting') settle(r, 'It is gone on RunPod');
          r.runpodId = null; clearAsk(r, true); if (r.state === 'waiting') r.state = 'stopped';
          said(r, 'It is gone on RunPod'); moved = true;
        } else if ((p.status === 'EXITED' || p.status === 'ERROR') && (r.state === 'running' || r.state === 'starting')) {
          settle(r, p.status === 'ERROR' ? 'It failed on RunPod' : 'It was stopped on RunPod');
          if (p.status === 'ERROR') r.state = 'failed';
          said(r, r.reason!); moved = true;
        } else if (p.status === 'RUNNING' && (r.state === 'stopped' || r.state === 'failed')) {
          const at = ms(p.startedAt ?? null);
          begin(r, Number.isFinite(at) && at <= now() ? at : now()); said(r, 'It was started on RunPod'); moved = true;
        }
        if (typeof p?.cost === 'number' && p.cost > 0 && p.cost !== r.pricePerHour && live(r)) { r.pricePerHour = p.cost; moved = true; }
        if (moved) {
          if (r.closedAt && !r.runpodId) { forget(r); drop(r); } else save(r);
          changed.push(row(r));
        }
      }
      return { ok: true, changed };
    }),

    every(msEvery = SWEEP_EVERY_MS) {
      const t = setInterval(() => { void sweep().catch((e) => log(`runpod idle stop failed: ${String((e as Error)?.message ?? e)}`)); }, Math.max(1000, msEvery));
      (t as { unref?: () => void }).unref?.();
      return () => clearInterval(t);
    },
  };
}
