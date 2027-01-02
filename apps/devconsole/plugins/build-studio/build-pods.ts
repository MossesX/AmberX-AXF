/**
 * The pool of build pods for the pipeline: CPU pods on RunPod, each with the repo, the tools and a runner, started from
 * an image so a new one is ready quickly.
 *
 *   const pool = createBuildPods({ runpod, runner, table, pod: { image }, allowed });
 *   const seat = await pool.take('p-02640dac/s-259d9a99');   // a slot on a pod; starts a pod when none has room
 *   await pool.tick();                                        // the clock: ready, dead, idle (or pool.watch())
 *   await pool.release('p-02640dac/s-259d9a99');              // the step is over; its slot is free
 *   pool.onDead((d) => …d.steps go back in line…);            // a pod died with these steps on it
 *   await pool.view();                                        // for the screens: how many, how busy, price, cost
 *
 * What it keeps to:
 *   - A pod holds as many steps as its power carries (`slotsOnPod`, the one place that number is worked out: its
 *     cores and its memory, after what the pod keeps for itself, against what one step uses). No fixed number per
 *     pod. A pod starts when a step needs a slot and none is free; a stopped pod of the pool is started again before
 *     a new one is made.
 *   - What a step uses can be handed in (`step`, from what steps really used). The slots of the running pods are
 *     worked out again at every look; a pod that then holds fewer never loses a running step: new ones go elsewhere.
 *     A new pod's runner is told the number (`AXF_POD_SLOTS`), and a pod never holds more than its runner was told.
 *   - Nothing starts without the yes of the pipeline's switch: `allowed()` says yes or no and the limit that goes with
 *     it. Not given = off. The RunPod service's own ask is answered only for a price inside that limit, and RunPod's
 *     own most-per-hour limit still holds on top.
 *   - A pod with nothing to do for 10 minutes is stopped, after the runner has stopped whatever was still on it.
 *   - A pod that dies (RunPod says it stopped or no longer has it, its runner stops answering, or it never comes up)
 *     is reported at once with the steps that were on it. Those steps lose their slot, so they are never counted as
 *     done; the report is kept until the pipeline says it heard it (`heard`), so a restart does not lose it.
 *   - RunPod with no key, no credit or not answering: the answer says which, and nothing is started.
 *
 * It reaches RunPod only through the guarded service it is handed (`RunpodDoor`, the shape of the RunPod plugin's
 * guard) and the pod's runner only through `BuildPodRunner`; it imports nothing and keeps its rows in the table it
 * is handed (the plugin's table on axHub), never in a file or the browser.
 */

/** A pod with nothing to do this long is stopped. */
export const IDLE_STOP_MS = 10 * 60_000;
/** A pod that is not ready this long after it was started is counted as dead. */
export const START_LIMIT_MS = 10 * 60_000;
/** A ready pod whose runner does not answer this many checks in a row is counted as dead. */
export const RUNNER_MISSES = 2;
/** How often `watch` looks. */
export const WATCH_MS = 15_000;
/** The runner on a pod holds this many steps unless it is told another number when the pod is made (`RUNNER_SLOTS_ENV`). */
export const RUNNER_SLOTS = 6;
/** How a new pod's runner is told how many steps the pod's power carries (runpod-step-runner@1). */
export const RUNNER_SLOTS_ENV = 'AXF_POD_SLOTS';
/** The size of a build pod when none is given. */
export const DEFAULT_CPU = Object.freeze({ id: 'cpu5c', vcpuCount: 8 });

/** What a pod is made of, as far as the slot count needs it: its CPU type and count, or its cores and memory as measured. */
export interface PodPower { cpu?: { id: string; vcpuCount: number } | null; cores?: number; memGb?: number }
/** What one build step uses. */
export interface StepNeeds { cpuCores: number; memGb: number }

/** What one build step is taken to use until steps have been measured (the power model's guess). */
export const STEP_NEEDS: StepNeeds = Object.freeze({ cpuCores: 1, memGb: 3 });
/** The least a step is ever counted as. */
export const STEP_NEEDS_FLOOR: StepNeeds = Object.freeze({ cpuCores: 0.25, memGb: 0.5 });
/** What a pod keeps back for itself (the power model's numbers). */
export const POD_KEEPS = Object.freeze({ cores: 0.5, memGb: 1 });
/** GB of memory for each vCPU of RunPod's CPU pods, by the last letter of the type: compute, general, memory. */
export const MEM_PER_VCPU: Record<string, number> = Object.freeze({ c: 2, g: 4, m: 8 });

const pos = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The cores and memory of a pod: as measured when given, else from its CPU type and count. */
export function podPower(pod?: PodPower | null): { cores: number; memGb: number } {
  const cpu = pod?.cpu ?? (pod && (pos(pod.cores) || pos(pod.memGb)) ? null : DEFAULT_CPU);
  const cores = pos(pod?.cores) || pos(cpu?.vcpuCount);
  const per = MEM_PER_VCPU[String(cpu?.id ?? '').slice(-1).toLowerCase()] ?? MEM_PER_VCPU.c!;
  return { cores, memGb: pos(pod?.memGb) || cores * per };
}

/**
 * How many step slots one build pod holds, from its power: as many steps as its cores and its memory both carry,
 * after what the pod keeps for itself. The only place the number is worked out. No pod given = the default build
 * pod; no `step` given = the guess. A GPU adds nothing: builds need CPU and memory. There is no fixed number and no
 * top; a pod too small for a step holds none.
 */
export function slotsOnPod(pod?: PodPower | null, step?: Partial<StepNeeds> | null): number {
  const has = podPower(pod);
  const cpuEach = Math.max(STEP_NEEDS_FLOOR.cpuCores, pos(step?.cpuCores) || STEP_NEEDS.cpuCores);
  const memEach = Math.max(STEP_NEEDS_FLOOR.memGb, pos(step?.memGb) || STEP_NEEDS.memGb);
  const cpu = Math.floor((has.cores - POD_KEEPS.cores) / cpuEach + 1e-9);
  const mem = Math.floor((has.memGb - POD_KEEPS.memGb) / memEach + 1e-9);
  return Math.max(0, Math.min(cpu, mem));
}

/* ------------------------------------------------------------------ what the pool is handed */

type Answer<T> = { ok: true; data: T } | { ok: false; code: string; message: string; ask?: { id: string; perHour?: number } };

export interface RunpodPod { id: string; name: string; status: string; cost?: number; [more: string]: unknown }

export interface BuildPodInput {
  name: string;
  image?: string;
  templateId?: string;
  cpu: { id: string; vcpuCount: number };
  disk?: number;
  env?: Record<string, string>;
  ports?: string[];
  dataCenterIds?: string[];
  [more: string]: unknown;
}

/** The guarded RunPod service, as much of it as the pool uses (the RunPod plugin's `guard` fits). */
export interface RunpodDoor {
  listPods(): Promise<Answer<RunpodPod[]>>;
  createPod(input: BuildPodInput, o?: { yes?: string }): Promise<Answer<RunpodPod>>;
  startPod(id: string, o?: { yes?: string }): Promise<Answer<RunpodPod>>;
  stopPod(id: string): Promise<Answer<unknown>>;
  balance(): Promise<Answer<{ balanceAmount: number; billingMode?: string }>>;
  priceOf(input: { cpu?: { id: string; vcpuCount: number } | null }): Promise<Answer<number | null>>;
}

/** The runner on a build pod, as much of it as the pool uses. */
export interface BuildPodRunner {
  /** Is the runner on this pod answering, which steps does it have running, and how many it says its pod carries. */
  hello(pod: { id: string; name: string }): Promise<{ ok: boolean; running?: string[]; slots?: number; machine?: { cores: number; memGb: number } }>;
  /** Stop everything of a step on the pod, so nothing of it is left behind. */
  stop(pod: { id: string; name: string }, step: string): Promise<{ ok: boolean }>;
}

/** The plugin's table on axHub. */
export interface PoolTable {
  get(row: string): Promise<unknown>;
  put(row: string, data: unknown): Promise<void>;
  delete(row: string): Promise<void>;
  rows(): Promise<string[]>;
}

/** The switch's answer: may a build pod start, and within which limit. */
export interface StartLeave {
  yes: boolean;
  /** the most all build pods together may cost, USD per hour */
  mostPerHour?: number;
  /** the most build pods running at once */
  mostPods?: number;
  /** why not, in plain words */
  why?: string;
}
export type Allowed = () => Promise<StartLeave> | StartLeave;

/** What a build pod is started from: its image (or template), its environment, and what else RunPod is to be told. */
export type PodSpec = Omit<BuildPodInput, 'name' | 'cpu'>;

export interface BuildPodsOptions {
  runpod: RunpodDoor;
  runner: BuildPodRunner;
  table: PoolTable;
  /**
   * What a build pod is started from: its image (or template), and its size when not the default. A function is
   * asked each time a new pod is made, so the image is read from its one setting then (and the runner's key from
   * the secret store); its pods are the size of `cpu`.
   */
  pod: (PodSpec & { cpu?: { id: string; vcpuCount: number } }) | (() => PodSpec | Promise<PodSpec>);
  /** the size of a build pod when `pod` is a function; not given = the default */
  cpu?: { id: string; vcpuCount: number };
  /** the yes of the pipeline's switch; not given = off, nothing starts */
  allowed?: Allowed;
  /** what one step is expected to use (from what steps really used); not given, or nothing answered = the guess */
  step?: () => Partial<StepNeeds> | null | undefined;
  /** the start of a pod's name */
  prefix?: string;
  idleMs?: number;
  startLimitMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

/* ------------------------------------------------------------------ what the pool answers */

export type PoolCode =
  | 'off' | 'no_key' | 'wrong_key' | 'no_credit' | 'not_answering'
  | 'over_limit' | 'no_limit' | 'no_price' | 'full' | 'not_found' | 'invalid' | 'failed';
export interface PoolError { ok: false; code: PoolCode; message: string }
export type PoolResult<T> = { ok: true; data: T } | PoolError;

export type PodState = 'starting' | 'ready' | 'stopped';
export type DeadReason = 'gone' | 'stopped' | 'runner_silent' | 'never_ready';

export interface Seat {
  step: string;
  pod: string;
  podName: string;
  /** the pod is up and its runner answers; while false the step waits for `tick` to say so */
  ready: boolean;
  /** this call started (or started again) the pod */
  started: boolean;
}

export interface DeadPod {
  pod: string;
  name: string;
  reason: DeadReason;
  /** in plain words */
  said: string;
  /** the steps that were on it: they go back in line and are not done */
  steps: string[];
  at: string;
}

export interface PodView {
  id: string;
  name: string;
  state: PodState;
  /** the state as a word for the screen */
  said: string;
  /** what it is made of: the slots come from this */
  cores: number;
  memGb: number;
  /** the steps its power carries at once */
  slots: number;
  busy: number;
  steps: string[];
  /** USD per hour while it runs (0 while stopped) */
  perHour: number;
  /** USD so far */
  spent: number;
  /** ms with nothing to do (null when busy or stopped) */
  idleMs: number | null;
}

export interface PoolView {
  /** the switch says build pods may start */
  on: boolean;
  /** how many build pods are running (starting or ready) */
  pods: number;
  starting: number;
  ready: number;
  stopped: number;
  slots: number;
  busy: number;
  free: number;
  /** how busy, 0 to 100 */
  busyPct: number;
  /** USD per hour right now */
  perHour: number;
  /** USD so far, every build pod there ever was */
  spent: number;
  /** one plain line */
  said: string;
  /** the last thing that went wrong with RunPod, until a call works again */
  trouble: { code: PoolCode; message: string; at: string } | null;
  /** pods that died and whose report the pipeline has not heard yet */
  dead: DeadPod[];
  list: PodView[];
}

export interface TickResult { ready: string[]; dead: DeadPod[]; stopped: string[] }

export interface BuildPods {
  /** A slot for a step; starts a pod when none has room. The same step asked twice keeps its slot. */
  take(step: string): Promise<PoolResult<Seat>>;
  /** The step is over (done, failed or stopped): its slot is free and the runner stops what is left of it. */
  release(step: string): Promise<{ ok: true; data: { seated: boolean; pod: string | null } }>;
  /** Where a step sits; null when it has no slot (never had one, released, or its pod died). */
  seatOf(step: string): Promise<Seat | null>;
  /** The clock: which pods became ready, which died (with their steps), which idle ones were stopped. */
  tick(o?: { stopIdleNow?: boolean }): Promise<TickResult>;
  /** Hear of a dead pod at once; answers a function that stops listening. */
  onDead(fn: (d: DeadPod) => void): () => void;
  /** Dead pods whose report is still waiting to be heard. */
  dead(): Promise<DeadPod[]>;
  /** The pipeline put the dead pod's steps back in line; the report is dropped. */
  heard(pod: string): Promise<void>;
  view(): Promise<PoolView>;
  /** Run `tick` on a timer; answers a function that stops it. */
  watch(everyMs?: number): () => void;
}

/* ------------------------------------------------------------------ the pool */

interface PodRow {
  id: string;
  name: string;
  state: PodState;
  perHour: number;
  slots: number;
  /** what it was made as; none kept (a pod from before this) = the pool's size */
  cpu: { id: string; vcpuCount: number } | null;
  /** how many steps its runner was told it holds when the pod was made: the pod never holds more than that */
  runnerSlots: number;
  steps: string[];
  /** when this run of it started (ms) */
  since: number;
  /** when it last had nothing to do (ms); null while busy */
  idleSince: number | null;
  /** USD of its earlier runs */
  spent: number;
  misses: number;
}

/* Row names the plugin's table takes: letters, digits, dashes and underscores, at most 64 (the shell refuses others). */
const POD_ROW = 'pod-';
const DEAD_ROW = 'dead-';
const rowOf = (prefix: string, id: string): string => `${prefix}${String(id).replace(/[^A-Za-z0-9_-]+/g, '_')}`.slice(0, 64);
const TOTALS_ROW = 'totals';
const NOTHING = 'No build pod was started.';
const SAID: Record<string, string> = {
  off: 'Build pods are switched off.',
  no_key: 'RunPod has no key yet. Put it in on the RunPod app\'s Connect screen.',
  wrong_key: 'RunPod did not take the key. Put a new one in on the RunPod app\'s Connect screen.',
  no_credit: 'RunPod has no credit left. Add credit on RunPod.',
  not_answering: 'RunPod is not answering. It is tried again when the next step needs a pod.',
  no_limit: 'No most-per-hour limit is set on the RunPod app, so nothing that costs money runs. Set the limit first.',
};
const DEAD_SAID: Record<DeadReason, string> = {
  gone: 'RunPod no longer has this pod.',
  stopped: 'RunPod says this pod stopped.',
  runner_silent: 'The runner on this pod stopped answering.',
  never_ready: 'This pod never came up.',
};
const STATE_SAID: Record<PodState, string> = { starting: 'Starting', ready: 'Ready', stopped: 'Stopped' };
const GONE_STATUS = ['EXITED', 'ERROR', 'TERMINATED'];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const money = (n: number) => Math.round(n * 10_000) / 10_000;
const usd = (n: number) => `$${n.toFixed(n < 1 ? 3 : 2)}`;
/** Keys and bearer tokens never reach a log line or a message. */
const scrub = (t: unknown) => String(t ?? '').replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [key]').replace(/\brpa_[A-Za-z0-9]{8,}\b/g, '[key]');

export function createBuildPods(o: BuildPodsOptions): BuildPods {
  const now = o.now ?? (() => Date.now());
  const idleMs = o.idleMs ?? IDLE_STOP_MS;
  const startLimitMs = o.startLimitMs ?? START_LIMIT_MS;
  const prefix = o.prefix ?? 'axf-build';
  const cpu = (typeof o.pod === 'function' ? o.cpu : o.pod.cpu ?? o.cpu) ?? { ...DEFAULT_CPU };
  /** What a new pod is made from, read when it is made. */
  const specNow = async (): Promise<PodSpec> => {
    if (typeof o.pod !== 'function') { const { cpu: _size, ...spec } = o.pod; return spec; }
    return o.pod();
  };
  const rp = o.runpod;
  const log = (line: string) => { try { o.log?.(scrub(line)); } catch { /* a log never stops the pool */ } };

  const pods = new Map<string, PodRow>();
  const listeners = new Set<(d: DeadPod) => void>();
  let closedSpent = 0;             // USD of pods that are gone
  let made = 0;
  let trouble: PoolView['trouble'] = null;
  let loaded: Promise<void> | null = null;

  const needs = (): Partial<StepNeeds> | null => { try { return o.step?.() ?? null; } catch { return null; } };
  /** What a pod's power carries now. A pod always has a slot for the step it was started for. */
  const slotsOf = (c: { id: string; vcpuCount: number } | null, runnerSlots = Infinity): number => Math.max(1, Math.min(runnerSlots, slotsOnPod({ cpu: c ?? cpu }, needs())));
  const cpuOf = (v: unknown): { id: string; vcpuCount: number } | null => (isObj(v) && typeof v.id === 'string' && pos(v.vcpuCount) ? { id: v.id, vcpuCount: Number(v.vcpuCount) } : null);

  /* one thing at a time: seven steps asking at once still make two pods, not seven */
  let line: Promise<unknown> = Promise.resolve();
  const one = <T>(f: () => Promise<T>): Promise<T> => {
    const p = line.then(f, f);
    line = p.catch(() => undefined);
    return p;
  };

  const load = (): Promise<void> => (loaded ??= (async () => {
    for (const id of await o.table.rows()) {
      const d = await o.table.get(id);
      if (id === TOTALS_ROW && isObj(d)) { closedSpent = Number(d.spent) || 0; made = Number(d.made) || 0; }
      if (id.startsWith(POD_ROW) && isObj(d) && typeof d.id === 'string') {
        pods.set(d.id, {
          id: d.id, name: String(d.name ?? d.id), state: d.state === 'ready' || d.state === 'stopped' ? d.state : 'starting',
          perHour: Number(d.perHour) || 0, slots: Number(d.slots) || slotsOf(cpuOf(d.cpu), pos(d.runnerSlots) || RUNNER_SLOTS), cpu: cpuOf(d.cpu), runnerSlots: pos(d.runnerSlots) || RUNNER_SLOTS, steps: Array.isArray(d.steps) ? d.steps.map(String) : [],
          since: Number(d.since) || now(), idleSince: typeof d.idleSince === 'number' ? d.idleSince : null, spent: Number(d.spent) || 0, misses: 0,
        });
      }
    }
  })());

  const save = (r: PodRow) => o.table.put(rowOf(POD_ROW, r.id), { id: r.id, name: r.name, state: r.state, perHour: r.perHour, slots: r.slots, ...(r.cpu ? { cpu: r.cpu } : {}), runnerSlots: r.runnerSlots, steps: [...r.steps], since: r.since, idleSince: r.idleSince, spent: r.spent });
  const saveTotals = () => o.table.put(TOTALS_ROW, { spent: closedSpent, made });
  const running = (r: PodRow) => r.state !== 'stopped';
  const runCost = (r: PodRow) => (running(r) ? (Math.max(0, now() - r.since) / 3_600_000) * r.perHour : 0);
  const costOf = (r: PodRow) => money(r.spent + runCost(r));
  const perHourNow = () => [...pods.values()].filter(running).reduce((n, r) => n + r.perHour, 0);
  const podOf = (step: string) => [...pods.values()].find((r) => running(r) && r.steps.includes(step)) ?? null;
  const seatFor = (r: PodRow, step: string, started: boolean): Seat => ({ step, pod: r.id, podName: r.name, ready: r.state === 'ready', started });

  const refuse = (code: PoolCode, message: string): PoolError => {
    const e: PoolError = { ok: false, code, message: scrub(message) };
    log(`build pods: ${code}: nothing started`);
    return e;
  };
  const codeOf = (e: { code: string }): PoolCode => {
    const known = ['no_key', 'wrong_key', 'not_answering', 'no_limit', 'over_limit', 'no_price', 'not_found', 'invalid'];
    return (known.includes(e.code) ? e.code : 'failed') as PoolCode;
  };
  /** RunPod with no key, a wrong key or not answering is kept for the screens until a call works again. */
  const note = (e: { code: string; message: string }) => {
    const code = codeOf(e);
    if (code === 'no_key' || code === 'wrong_key' || code === 'not_answering') trouble = { code, message: SAID[code]!, at: new Date(now()).toISOString() };
    return code;
  };
  /** A RunPod answer that is not a yes, as the pool's own plain error. */
  const fromRunpod = (e: { code: string; message: string }): PoolError => {
    const code = note(e);
    return refuse(code, `${SAID[code] ?? `RunPod said: ${scrub(e.message)}`} ${NOTHING}`);
  };

  /** Put a pod's run into its cost and take it off the clock. */
  const closeRun = (r: PodRow) => { r.spent = costOf(r); r.state = 'stopped'; r.steps = []; r.idleSince = null; r.misses = 0; };

  /** Start a pod for a step: a stopped one of the pool again, else a new one. Nothing without the switch's yes. */
  async function startOne(): Promise<PoolResult<PodRow>> {
    let leave: StartLeave;
    try { leave = o.allowed ? await o.allowed() : { yes: false }; } catch { leave = { yes: false, why: 'The switch could not be read.' }; }
    if (!leave || leave.yes !== true) return refuse('off', `${SAID.off}${leave?.why ? ` ${leave.why}` : ''} ${NOTHING}`);
    const up = [...pods.values()].filter(running).length;
    if (typeof leave.mostPods === 'number' && up >= leave.mostPods) return refuse('full', `Every build pod is full and the switch allows ${leave.mostPods} at once. The step waits for a free slot. ${NOTHING}`);

    const bal = await rp.balance();
    if (!bal.ok) return fromRunpod(bal);
    trouble = null;
    const credit = Number(bal.data.balanceAmount);
    if (bal.data.billingMode !== 'POSTPAID' && !(credit > 0)) {
      trouble = { code: 'no_credit', message: SAID.no_credit!, at: new Date(now()).toISOString() };
      return refuse('no_credit', `${SAID.no_credit} ${NOTHING}`);
    }
    const room = typeof leave.mostPerHour === 'number' ? leave.mostPerHour - perHourNow() : Infinity;
    const overSwitch = (perHour: number) => refuse('over_limit', `A build pod costs ${usd(perHour)} an hour; with the ones running that is over the ${usd(leave.mostPerHour ?? 0)} an hour the switch allows. ${NOTHING}`);
    /** Ask the RunPod service, and give the yes only for a price inside the switch's limit. */
    const askThenYes = async (call: (y?: { yes?: string }) => Promise<Answer<RunpodPod>>, expected: number | null): Promise<PoolResult<{ pod: RunpodPod; perHour: number }>> => {
      const a = await call();
      if (a.ok) return { ok: true, data: { pod: a.data, perHour: Number(a.data.cost) > 0 ? Number(a.data.cost) : expected ?? 0 } };
      if (a.code !== 'ask' || !a.ask) return fromRunpod(a);
      const perHour = typeof a.ask.perHour === 'number' ? a.ask.perHour : expected;
      if (perHour === null || !(perHour > 0)) return refuse('no_price', `RunPod does not say what a build pod costs. ${NOTHING}`);
      if (perHour > room + 1e-9) return overSwitch(perHour);
      const b = await call({ yes: a.ask.id });
      if (!b.ok) return fromRunpod(b);
      return { ok: true, data: { pod: b.data, perHour: Number(b.data.cost) > 0 ? Number(b.data.cost) : perHour } };
    };

    // a stopped pod of the pool comes back before a new one is made
    for (const r of [...pods.values()].filter((x) => x.state === 'stopped')) {
      const again = await askThenYes((y) => rp.startPod(r.id, y), r.perHour || null);
      if (!again.ok) {
        if (again.code === 'not_found') { await drop(r); continue; }   // RunPod no longer has it
        return again;
      }
      r.state = 'starting'; r.perHour = again.data.perHour; r.since = now(); r.idleSince = null; r.misses = 0; r.steps = [];
      r.slots = slotsOf(r.cpu, r.runnerSlots);
      await save(r);
      log(`build pods: started ${r.name} again, ${usd(r.perHour)} an hour`);
      return { ok: true, data: r };
    }

    const price = await rp.priceOf({ cpu });
    if (!price.ok) return fromRunpod(price);
    if (price.data === null || !(price.data > 0)) return refuse('no_price', `RunPod's catalog does not say what a build pod costs. ${NOTHING}`);
    if (price.data > room + 1e-9) return overSwitch(price.data);
    made += 1;
    // the runner is told how many steps this pod's power carries; the pod never holds more than it was told
    const holds = slotsOf(cpu);
    let spec: PodSpec;
    try { spec = await specNow(); } catch (e) {
      made -= 1;
      return refuse('invalid', `${scrub((e as Error)?.message ?? 'What a build pod is started from could not be read.')} ${NOTHING}`);
    }
    if (!spec || (!spec.image && !spec.templateId)) { made -= 1; return refuse('invalid', `No image is set for the build pods. ${NOTHING}`); }
    const input: BuildPodInput = { ...spec, cpu, name: `${prefix}-${made}-${now().toString(36)}`, env: { ...(spec.env ?? {}), [RUNNER_SLOTS_ENV]: String(holds) } };
    const fresh = await askThenYes((y) => rp.createPod(input, y), price.data);
    if (!fresh.ok) return fresh;
    const r: PodRow = {
      id: fresh.data.pod.id, name: fresh.data.pod.name || input.name, state: 'starting', perHour: fresh.data.perHour,
      slots: holds, cpu: { ...cpu }, runnerSlots: holds, steps: [], since: now(), idleSince: null, spent: 0, misses: 0,
    };
    pods.set(r.id, r);
    await save(r);
    await saveTotals();
    log(`build pods: started ${r.name}, ${usd(r.perHour)} an hour, ${r.slots} slots`);
    return { ok: true, data: r };
  }

  /** A pod leaves the pool: its cost stays in the total. */
  async function drop(r: PodRow) {
    closedSpent = money(closedSpent + costOf(r));
    pods.delete(r.id);
    await o.table.delete(rowOf(POD_ROW, r.id));
    await saveTotals();
  }

  async function died(r: PodRow, reason: DeadReason): Promise<DeadPod> {
    const d: DeadPod = { pod: r.id, name: r.name, reason, said: DEAD_SAID[reason], steps: [...r.steps], at: new Date(now()).toISOString() };
    // the report is kept first, so a crash right here still has it
    await o.table.put(rowOf(DEAD_ROW, r.id), d);
    if (reason !== 'gone') { try { await rp.stopPod(r.id); } catch { /* it is reported either way */ } }
    await drop(r);
    log(`build pods: ${r.name} died (${reason}) with ${d.steps.length} step(s) on it`);
    for (const fn of listeners) { try { fn(d); } catch { /* one listener never stops the rest */ } }
    return d;
  }

  const hello = async (r: PodRow): Promise<{ ok: boolean; running: string[]; slots: number }> => {
    try { const h = await o.runner.hello({ id: r.id, name: r.name }); return { ok: h?.ok === true, running: Array.isArray(h?.running) ? h.running.map(String) : [], slots: Number.isInteger(h?.slots) && (h!.slots as number) > 0 ? (h!.slots as number) : 0 }; } catch { return { ok: false, running: [], slots: 0 }; }
  };
  const stopStep = async (r: PodRow, step: string): Promise<boolean> => {
    try { return (await o.runner.stop({ id: r.id, name: r.name }, step))?.ok === true; } catch { return false; }
  };

  const readDead = async (): Promise<DeadPod[]> => {
    const out: DeadPod[] = [];
    for (const id of await o.table.rows()) {
      if (!id.startsWith(DEAD_ROW)) continue;
      const d = await o.table.get(id);
      if (isObj(d) && typeof d.pod === 'string') out.push({ pod: d.pod, name: String(d.name ?? d.pod), reason: (d.reason as DeadReason) ?? 'gone', said: String(d.said ?? ''), steps: Array.isArray(d.steps) ? d.steps.map(String) : [], at: String(d.at ?? '') });
    }
    return out.sort((a, b) => a.at.localeCompare(b.at));
  };

  const take: BuildPods['take'] = (step) => one(async () => {
    if (typeof step !== 'string' || !step.trim()) return refuse('invalid', 'A slot is for a step: give the step\'s id.');
    await load();
    const has = podOf(step);
    if (has) return { ok: true, data: seatFor(has, step, false) };
    // the fullest pod with room first, so the others can run empty and stop
    const open = [...pods.values()].filter((r) => running(r) && r.steps.length < r.slots)
      .sort((a, b) => (b.steps.length - a.steps.length) || (a.state === b.state ? a.since - b.since : a.state === 'ready' ? -1 : 1));
    let r = open[0];
    let started = false;
    if (!r) {
      const s = await startOne();
      if (!s.ok) return s;
      r = s.data; started = true;
    }
    r.steps.push(step);
    r.idleSince = null;
    await save(r);
    return { ok: true, data: seatFor(r, step, started) };
  });

  const release: BuildPods['release'] = (step) => one(async () => {
    await load();
    const r = podOf(String(step));
    if (!r) return { ok: true as const, data: { seated: false, pod: null } };
    r.steps = r.steps.filter((s) => s !== step);
    if (!r.steps.length) r.idleSince = now();
    await save(r);
    if (!(await stopStep(r, step))) log(`build pods: the runner on ${r.name} did not confirm the stop of a step; it is stopped again at the next look`);
    return { ok: true as const, data: { seated: true, pod: r.id } };
  });

  const tick: BuildPods['tick'] = (t = {}) => one(async () => {
    await load();
    const out: TickResult = { ready: [], dead: [], stopped: [] };
    if (!pods.size) return out;
    const seen = await rp.listPods();
    if (!seen.ok) log(`build pods: could not read the pods (${note(seen)})`);
    else if (trouble && trouble.code !== 'no_credit') trouble = null;
    for (const r of [...pods.values()]) {
      const at = seen.ok ? seen.data.find((p) => p.id === r.id) ?? null : undefined;   // undefined = RunPod did not say
      if (r.state === 'stopped') {
        if (at === null) await drop(r);                       // deleted on RunPod
        else if (at && at.status === 'RUNNING') {             // started by hand: it is on the clock again
          r.state = 'starting'; r.since = now(); r.idleSince = now(); r.misses = 0;
          await save(r);
        }
        continue;
      }
      if (at === null) { out.dead.push(await died(r, 'gone')); continue; }
      if (at && GONE_STATUS.includes(at.status)) { out.dead.push(await died(r, 'stopped')); continue; }
      // its slots from its power, again: what a step uses may have been measured since. Fewer never ends a step on it
      const carries = slotsOf(r.cpu, r.runnerSlots);
      if (carries !== r.slots) { log(`build pods: ${r.name} holds ${carries} slots now (it was ${r.slots})`); r.slots = carries; await save(r); }
      const coming = !!at && at.status !== 'RUNNING';        // RunPod is still bringing it up
      const h = coming ? { ok: false, running: [] as string[], slots: 0 } : await hello(r);
      if (h.ok) {
        r.misses = 0;
        // the runner says how many steps its pod carries (from the pod's real size): the pod never holds more than that
        if (h.slots && h.slots !== r.runnerSlots) {
          r.runnerSlots = h.slots;
          const fits = slotsOf(r.cpu, r.runnerSlots);
          if (fits !== r.slots) { log(`build pods: the runner on ${r.name} carries ${h.slots}; it holds ${fits} slots now (it was ${r.slots})`); r.slots = fits; }
          await save(r);
        }
        if (r.state === 'starting') { r.state = 'ready'; out.ready.push(r.id); await save(r); log(`build pods: ${r.name} is ready`); }
        // what the runner still has of steps that are no longer on this pod is stopped: nothing is left behind
        for (const s of h.running) if (!r.steps.includes(s)) await stopStep(r, s);
      } else if (r.state === 'starting') {
        if (now() - r.since >= startLimitMs) { out.dead.push(await died(r, 'never_ready')); continue; }
      } else {
        r.misses += 1;
        if (r.misses >= RUNNER_MISSES) { out.dead.push(await died(r, 'runner_silent')); continue; }
      }
      if (r.steps.length) continue;
      if (r.idleSince === null) { r.idleSince = now(); await save(r); }
      if (!t.stopIdleNow && now() - r.idleSince < idleMs) continue;
      const stop = await rp.stopPod(r.id);
      if (!stop.ok) { log(`build pods: could not stop ${r.name} (${note(stop)})`); continue; }            // still on the clock; tried again at the next look
      closeRun(r);
      await save(r);
      out.stopped.push(r.id);
      log(`build pods: stopped ${r.name}, nothing to do for ${Math.round(idleMs / 60_000)} minutes`);
    }
    return out;
  });

  const view: BuildPods['view'] = async () => {
    await load();
    let on = false;
    try { on = o.allowed ? (await o.allowed())?.yes === true : false; } catch { on = false; }
    const list: PodView[] = [...pods.values()].sort((a, b) => a.name.localeCompare(b.name)).map((r) => ({
      id: r.id, name: r.name, state: r.state, said: STATE_SAID[r.state], ...podPower({ cpu: r.cpu ?? cpu }), slots: r.slots, busy: r.steps.length, steps: [...r.steps],
      perHour: running(r) ? r.perHour : 0, spent: costOf(r), idleMs: running(r) && r.idleSince !== null ? Math.max(0, now() - r.idleSince) : null,
    }));
    const up = list.filter((p) => p.state !== 'stopped');
    const slots = up.reduce((n, p) => n + p.slots, 0);
    const busy = up.reduce((n, p) => n + p.busy, 0);
    const free = up.reduce((n, p) => n + Math.max(0, p.slots - p.busy), 0);   // a pod over what it holds now has none
    const perHour = money(up.reduce((n, p) => n + p.perHour, 0));
    const spent = money(closedSpent + list.reduce((n, p) => n + p.spent, 0));
    const said = trouble ? trouble.message
      : !up.length ? (on ? 'No build pod is running. One starts when a step needs it.' : SAID.off!)
        : `${up.length} build ${up.length === 1 ? 'pod' : 'pods'}, ${busy} of ${slots} slots busy, ${usd(perHour)} an hour.`;
    return {
      on, pods: up.length, starting: up.filter((p) => p.state === 'starting').length, ready: up.filter((p) => p.state === 'ready').length,
      stopped: list.length - up.length, slots, busy, free, busyPct: slots ? Math.min(100, Math.round((busy / slots) * 100)) : 0,
      perHour, spent, said, trouble: trouble ? { ...trouble } : null, dead: await readDead(), list,
    };
  };

  return Object.freeze({
    take,
    release,
    seatOf: async (step: string) => { await load(); const r = podOf(String(step)); return r ? seatFor(r, step, false) : null; },
    tick,
    onDead: (fn: (d: DeadPod) => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    dead: readDead,
    heard: async (pod: string) => { await o.table.delete(rowOf(DEAD_ROW, String(pod))); },
    view,
    watch: (everyMs: number = WATCH_MS) => {
      const g = globalThis as unknown as { setInterval(f: () => void, ms: number): unknown; clearInterval(h: unknown): void };
      const h = g.setInterval(() => { tick().catch((e) => log(`build pods: a look failed: ${String((e as Error)?.message ?? e)}`)); }, Math.max(1_000, everyMs));
      (h as { unref?: () => void })?.unref?.();
      return () => g.clearInterval(h);
    },
  });
}
