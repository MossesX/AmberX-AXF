/**
 * Where the steps really run (build-studio-runs@1): the switch, the pool of build pods, the pods' runner, the
 * dispatch, the slot limit and the measuring, made once for the plugin, and the steps run through them.
 *
 *   const runs = createRuns({ ctx, store, read, change });    // once per plugin context (`index.ts`)
 *   await runs.slots();                                       // how many steps may run at once, and why
 *   await runs.place({ build, step });                        // where a step that starts now would go, or why it waits
 *   await runs.run({ build, step, repo, branch, brief, model, keys, epoch });   // placed and started; answers at once
 *   await runs.follow({ build, step, from });                 // its state, its log lines, and what to report when it is over
 *   await runs.stop({ build, step });                         // ends it now, wherever it runs
 *   await runs.ended({ build, step, state, usage });          // the host says a step it started itself is over
 *   await runs.pods();                                        // the build pods, for the screens and the host
 *
 * What it wires, and how each part reaches what is not Build Studio's:
 *   - RunPod is reached only through the RunPod app's guarded door, through the shell (`runpod.build.door`): what
 *     costs money is asked there first and runs on the yes, and the pool gives that yes only inside the switch's
 *     leave. The RunPod app not being there answers "not answering": nothing breaks, the steps wait (or use the VPS
 *     when the switch says so).
 *   - The image a build pod starts from is one setting (`pods.image`), read each time a pod is made. A private image
 *     is pulled with the registry sign-in kept in the secret settings (`pods.registryUser`, `pods.registryToken`).
 *   - The pipeline's key to the pods' runners is a secret setting on axHub (`pods.runnerToken`), made by itself the
 *     first time a pod is started, handed to a new pod in its environment, and sent as the bearer of every call.
 *   - A step's own keys (a Claude worker sign-in and a GitHub token) come with its start, live in memory until the
 *     dispatch hands them to that one step, and are dropped then. They are in no row, no log line and no answer.
 *   - The slot limit asks the RunPod app's power model through the shell with what the app's Power tab reads, the
 *     pool's own pods, the switch and Build Studio's running and waiting steps.
 *   - What a step used is kept in the RunPod app's usage table through the shell (`runpod.power.usage.record`), with
 *     the step's model and the machine's size; a run of which only the time is known is kept too.
 *
 * A step on the VPS is run by the host itself, as it always did (the console lives in a container and starts no
 * command of a caller's choosing): Build Studio places it, holds its slot and measures it, the host starts it, ends
 * its processes and tells its end (`ended`). So both sides are counted the same way, and the command that runs a
 * step can never be used to run something else on the console's machine.
 *
 * Every run is a row of the `step-runs` table (never its keys or its log), so a console restart carries on with a
 * step that was running: a step on a pod is picked up where it is (its pod's runner still has it), a step the host
 * runs waits for its end again. A dead pod's steps are answered `back` (in line again) and only then is the pool
 * told its report was heard.
 */
import type { PluginContext, PluginTable } from '../../../../framework/core/amberx-plugin-contract';
import { DEFAULT_CPU, createBuildPods, podPower, type BuildPods, type DeadPod, type PodSpec, type PoolView, type RunpodDoor } from './build-pods';
import {
  DispatchHalted, POLL_MS, RUNNER_PORT, WHERE_SAID, createDispatch, createPodRunner, poolRunner, stepKey,
  type Dispatch, type Place, type Placed, type PodStepRunner, type StepJob, type StepOutcome, type VpsEnd, type VpsRunner, type Where,
} from './dispatch';
import * as D from './driver';
import { createMeasure, type Measure, type StepUse } from './measure';
import * as M from './model';
import { rowKey } from './rows';
import { createSlotLimit, startRoom, type PowerAnswer, type PowerInput, type SlotLimitAnswer, type SlotLimiter, type TakeAnswer } from './slotlimit';
import { createSwitch, type SlotsSwitchEngine } from './switch';
import type { BuildStudioStore } from './store';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;

export const RUNS_SCHEMA = 'build-studio-runs@1';
/** The one setting the pool reads the build pod image from. */
export const IMAGE_SETTING = 'pods.image';
/** The pipeline's key to the pods' runners: a secret setting, made by itself. */
export const RUNNER_TOKEN_SETTING = 'pods.runnerToken';
/** The registry sign-in for a private image: a user name and a read token (a secret setting). Empty = a public image. */
export const REGISTRY_USER_SETTING = 'pods.registryUser';
export const REGISTRY_TOKEN_SETTING = 'pods.registryToken';
/** Seconds between two looks at a step on a build pod. */
export const POLL_SETTING = 'pods.pollSeconds';
/** The keys a step on a build pod cannot start without, by environment name. */
export const STEP_KEYS = Object.freeze(['CLAUDE_CODE_OAUTH_TOKEN', 'GITHUB_TOKEN'] as const);
/** How many of a run's log lines are kept in memory for `follow`. */
export const LOG_KEEP = 2000;
/** How long ended runs stay in the table for a late `follow`. */
export const ENDED_KEEP_MS = 24 * 3_600_000;
const KEY_NAME_RE = /^[A-Z][A-Z0-9_]{1,60}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const END_STATES: readonly string[] = ['done', 'failed', 'stopped', 'timeout'];

/** One run of one step, as it is kept and answered. Never its keys, never its log. */
export interface RunRow {
  $axf: string;
  /** `<build>/<step>` */
  id: string;
  build: string;
  step: string;
  attempt: number;
  /** starting (not placed yet) | running | done | failed | stopped | timeout | back (in line again, nothing is done) */
  state: string;
  ended: boolean;
  where: Where;
  whereSaid: string;
  pod: string;
  podName: string;
  /** who runs it: this console (through a pod's runner) or the host (the VPS, as it always did) */
  runBy: 'console' | 'host';
  why: string;
  branch: string;
  commit: string;
  pushed: boolean;
  exitCode: number | null;
  left: number;
  /** what the pipeline reports for the step once it is over (`pipeline.report` → steps) */
  report: Rec | null;
  epoch: number | null;
  startedAt: string;
  endedAt: string;
  /** the step as it was sent, without its keys: what a restart carries on with */
  job: Rec;
}

export interface RunsDeps {
  ctx: Pick<PluginContext, 'run' | 'settings' | 'emit'>;
  store: BuildStudioStore;
  /** the live document as it is kept, with no slot limit put on it (the limit reads the steps from it) */
  read(): Promise<M.Doc>;
  /** a change written as the pipeline's (refused while the old Build Studio drives) */
  change<T>(fn: (doc: M.Doc) => T): Promise<T>;
  now?: () => number;
  log?: (line: string) => void;
}

export interface Runs {
  /** the switch the screens and the voice commands read and change (a change works the slot limit out again) */
  sw: SlotsSwitchEngine;
  pool: BuildPods;
  dispatch: Dispatch;
  limiter: SlotLimiter;
  measure: Measure;
  /** the RunPod app's guarded door, the pods' runner and what a build pod starts from: the same ones the pool uses (the RunPod check uses them too) */
  door: RunpodDoor;
  runner: PodStepRunner;
  podSpec(): Promise<PodSpec>;
  /**
   * The slot limit to put on a document (`model.withSlotLimit`): worked out now when `fresh`, else the last one
   * (worked out again behind when it is old). Null = none that can be used: the step slots set by hand hold.
   */
  limit(fresh?: boolean): Promise<SlotLimitAnswer | null>;
  slots(): Promise<Rec>;
  place(args: Rec): Promise<Rec>;
  run(args: Rec): Promise<Rec>;
  follow(args: Rec): Promise<Rec>;
  stop(args: Rec): Promise<Rec>;
  ended(args: Rec): Promise<Rec>;
  list(): Promise<Rec>;
  pods(): Promise<Rec>;
  /** the clocks: the pool's looks, and carrying on with what was running before a restart */
  start(): void;
  /** the console is stopping: nothing more is looked at; steps on pods go on and are carried on with next time */
  halt(): void;
  /** (tests) resolves when what `start` carries on with has been taken up */
  settled(): Promise<void>;
}

/** What is refused is an answer of the shell (`invalid`, or `not_available` for a step nobody sent), never a crash. */
const refuse = (message: string, reason = 'invalid') => new M.Refused(message, reason);

const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, cap = 400): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').trim().slice(0, cap);
const many = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;
const iso = (ms: number) => new Date(ms).toISOString();

/** A key for the pods' runners: 48 hex characters from the machine's own randomness. */
function newToken(): string {
  const c = (globalThis as any).crypto;
  if (!c?.getRandomValues) throw new Error('this machine cannot make a key for the build pods');
  const bytes = new Uint8Array(24);
  c.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

interface Live {
  row: RunRow;
  lines: string[];
  dropped: number;
  /** the host tells the end of a step it runs itself */
  hostEnd: ((end: VpsEnd) => void) | null;
  over: Promise<void>;
}

export function createRuns(deps: RunsDeps): Runs {
  const { ctx, store } = deps;
  const clock = deps.now ?? (() => Date.now());
  const log = (line: string) => { try { deps.log?.(line); } catch { /* a log never stops a step */ } };
  const table = (): PluginTable => store.runsTable();

  let stopped = false;
  const sleepers = new Set<() => void>();
  const timers = new Set<() => void>();
  const sleep = (ms: number) => new Promise<void>((done) => {
    if (stopped) { done(); return; }
    const wake = () => { clearTimeout(t); sleepers.delete(wake); done(); };
    const t: any = setTimeout(wake, ms);
    t?.unref?.();
    sleepers.add(wake);
  });

  /* ---------------------------------------------------------------- the shell: the RunPod app, when it is there */

  const NOT_THERE = 'The RunPod app is not answering.';
  /** One of the RunPod app's commands. It not being there, or saying no, is a thrown plain error. */
  const runpod = async (command: string, args: Rec = {}): Promise<Rec> => {
    const r = (await ctx.run(`runpod.${command}`, args)) as Rec;
    if (!r || r.ok === false) throw Object.assign(new Error(str(r?.message, 300) || NOT_THERE), { code: str(r?.code, 40) || 'failed' });
    return r;
  };
  /** The guarded door to RunPod, through the shell. No door = RunPod is not answering, said the pool's way. */
  const doorCall = async (args: Rec): Promise<any> => {
    try {
      const r = await runpod('build.door', args);
      return isObj(r.answer) ? r.answer : { ok: false, code: 'not_answering', message: NOT_THERE };
    } catch {
      return { ok: false, code: 'not_answering', message: NOT_THERE };
    }
  };
  const door: RunpodDoor = {
    listPods: () => doorCall({ call: 'listPods' }),
    createPod: (input, o) => doorCall({ call: 'createPod', input, ...(o?.yes ? { yes: o.yes } : {}) }),
    startPod: (id, o) => doorCall({ call: 'startPod', id, ...(o?.yes ? { yes: o.yes } : {}) }),
    stopPod: (id) => doorCall({ call: 'stopPod', id }),
    balance: () => doorCall({ call: 'balance' }),
    priceOf: (input) => doorCall({ call: 'priceOf', cpu: input.cpu ?? null }),
  };

  /* ---------------------------------------------------------------- settings: the image, the runner's key, the sign-in */

  const setting = async (key: string): Promise<string> => { try { return str(await ctx.settings.get(key), 4096); } catch { return ''; } };
  let tokenMaking: Promise<string> | null = null;
  /** The pipeline's key to the pods' runners: read from the secret store, made and kept there the first time. */
  const runnerToken = async (): Promise<string> => {
    const have = await setting(RUNNER_TOKEN_SETTING);
    if (have) return have;
    return (tokenMaking ??= (async () => {
      try {
        const again = await setting(RUNNER_TOKEN_SETTING);
        if (again) return again;
        const made = newToken();
        await ctx.settings.set(RUNNER_TOKEN_SETTING, made);
        log('runs: a key for the build pods\' runners was made and kept in the secret store');
        return made;
      } finally { tokenMaking = null; }
    })());
  };
  /** What a new build pod is made from: the image of its one setting, the runner's key, and a sign-in when one is kept. */
  const podSpec = async (): Promise<PodSpec> => {
    const image = await setting(IMAGE_SETTING);
    if (!image) throw new Error('No image is set for the build pods (Build Studio settings, "Build pod image").');
    const user = await setting(REGISTRY_USER_SETTING);
    const token = await setting(REGISTRY_TOKEN_SETTING);
    return {
      image, env: { AXF_POD_TOKEN: await runnerToken() }, ports: [`${RUNNER_PORT}/http`],
      ...(token ? { registryAuth: { username: user || 'axf', password: token } } : {}),
    };
  };

  /* ---------------------------------------------------------------- the parts, made once */

  const keysOf = new Map<string, Record<string, string>>();
  const live = new Map<string, Live>();
  const hostWaits = new Map<string, (end: VpsEnd) => void>();
  /** a dead pod's steps that are still being answered `back`: its report is heard when the last one is */
  const deadWaits = new Map<string, Set<string>>();

  let priceAt = 0;
  let price: number | null = null;
  const podPrice = async (): Promise<number | null> => {
    if (clock() - priceAt < 60_000) return price;
    const r = await door.priceOf({ cpu: { ...DEFAULT_CPU } });
    priceAt = clock();
    price = r.ok && typeof r.data === 'number' && r.data > 0 ? r.data : null;
    return price;
  };

  let limiter: SlotLimiter | null = null;
  let pool: BuildPods | null = null;
  let dispatch: Dispatch | null = null;

  const rawSwitch = createSwitch({
    store, pods: () => pool, podPrice, running: () => dispatch?.running() ?? [], now: clock, log,
    // the day's limit reached: the phone is told once that day, through Phone Connect's `tell` (a note); with Phone
    // Connect missing or switched off it is tried again later, and the steps wait either way
    notify: (n) => ctx.run('phone-connect.tell', { kind: n.kind, key: n.key, title: n.title, body: n.body }),
    // the limit's last number, never worked out from in here: the limit itself asks this switch
    slots: () => limiter?.last() ?? null,
  });
  /** The switch as everyone else gets it: a change of it works the slot limit out again. */
  const sw: SlotsSwitchEngine = Object.freeze({
    ...rawSwitch,
    set: async (patch: Parameters<SlotsSwitchEngine['set']>[0], by?: string, why?: string) => {
      const out = await rawSwitch.set(patch, by, why);
      if (out.changed) void limiter?.changed('switch').catch(() => undefined);
      return out;
    },
  });

  /** A step on the VPS: the host runs it itself. It is over when the host says so (`ended`), or when it is stopped. */
  const vps: VpsRunner = {
    run: (job, ctl) => {
      return new Promise<VpsEnd>((done) => {
        const end = (e: VpsEnd) => { hostWaits.delete(job.id); done(e); };
        hostWaits.set(job.id, end);
        // the one who stops it is the host, which ends the step's processes itself
        ctl.onStop((why) => end({ state: why, exitCode: null, why: why === 'timeout' ? 'The step ran past its time limit and was ended.' : 'The step was stopped.', left: 0 }));
      });
    },
  };

  const measure = createMeasure({
    write: async (use: StepUse) => { await runpod('power.usage.record', { use }); },
    note: log,
    machineOf: () => podPower({ cpu: { ...DEFAULT_CPU } }),
    now: clock,
  });

  const runner = createPodRunner({ tokenOf: () => runnerToken() });
  let made: Promise<void> | null = null;
  /** The pool, the runner and the dispatch: made once, when first needed (the look interval is a setting). */
  const ready = (): Promise<void> => (made ??= (async () => {
    const seconds = Number(await ctx.settings.get(POLL_SETTING).catch(() => null));
    const pollMs = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : POLL_MS;
    pool = createBuildPods({
      runpod: door, runner: poolRunner(runner), table: store.podsTable(), pod: podSpec, allowed: sw.allowed,
      // what one step is taken to use: the power model's number, once the limit was worked out
      step: () => limiter?.last()?.step ?? null, now: clock, log,
    });
    dispatch = createDispatch({
      vps, pods: pool, runner, placement: sw.place, noPod: sw.noPod, onPod: sw.onPod,
      keys: (job) => { const k = keysOf.get(job.id) ?? {}; keysOf.delete(job.id); return k; },   // handed over once, then gone from here
      pollMs, now: clock, sleep, log, halted: () => stopped,
    });
    pool.onDead((d) => { void heardWhenBack(d).catch(() => undefined); });
    lim().watch(pool);
  })());

  /* ---------------------------------------------------------------- the slot limit, from the power */

  let readAt = 0;
  let readP: Promise<Rec> | null = null;
  /** What the RunPod app's Power tab reads (his pods, the VPS, the most per hour, the accounts, what steps used). */
  const readings = (): Promise<Rec> => {
    if (readP && clock() - readAt < 2_000) return readP;
    readAt = clock();
    return (readP = runpod('power.sources'));
  };
  const reading = (name: string) => async (): Promise<any> => {
    const r = await readings();
    if (Array.isArray(r.unknown) && r.unknown.includes(name)) throw new Error(`${name} could not be read`);
    return r[name] ?? null;
  };
  /** The side the steps really go to now: RunPod's when it is on, the VPS's while RunPod is down and the fallback is on. */
  const sideNow = async (): Promise<M.SlotsSide> => { const st = await rawSwitch.state(); return st.usingVps ? 'vps' : st.where; };

  const lim = (): SlotLimiter => (limiter ??= createSlotLimit({
    power: async (input: PowerInput) => (await runpod('power.model', { input })).model as PowerAnswer,
    store: { slotSetting: () => store.slotSetting(), setSlotSetting: (s) => store.setSlotSetting(s) },
    now: clock, log,
    sources: {
      side: sideNow,
      pods: reading('pods'),
      vps: reading('vps'),
      accounts: reading('accounts'),
      history: reading('history'),
      buildPods: async () => { await ready(); return pool!.view(); },
      canStart: async () => {
        await ready();
        const leave = await sw.allowed();
        if (!leave.yes) return null;
        const v = await pool!.view();
        const each = await podPrice();
        const most = Number((await readings().catch(() => ({} as Rec))).spending?.perHour);
        let pods = each && most > 0 ? startRoom({ yes: true, mostPerHour: most }, { pods: v.pods, perHour: v.perHour }, each) : 0;
        // with none up, one may always be tried: RunPod itself then says what is in the way (no key, no credit, a limit)
        if (!pods && !v.pods) pods = 1;
        return { pods, ...podPower({ cpu: { ...DEFAULT_CPU } }), ...(each ? { perHour: each } : {}) };
      },
      steps: async () => {
        const doc = await deps.read();
        const out: Array<{ id: string; build: string; state: 'running' | 'queued'; on?: string }> = [];
        for (const r of M.stepRuns(doc)) out.push({ id: `${r.id}/${r.step}`, build: String(r.id), state: 'running' });
        for (const it of doc.items) {
          if (!M.IN_PIPELINE.has(it.status) && it.status !== 'queued') continue;
          for (const st of M.runSteps(it) as Rec[]) if ((st.status || 'todo') === 'todo') out.push({ id: `${it.id}/${st.id}`, build: it.id, state: 'queued' });
        }
        return out;
      },
      spending: async () => {
        const r = await readings();
        const s = await rawSwitch.get();
        const perHour = Number(r.spending?.perHour) > 0 ? Number(r.spending.perHour) : null;
        if (s.where !== 'runpod' || !(s.mostPerDay > 0)) return { perHour };
        const day = await store.slotsDay(M.slotsDayOf(clock()));
        const end = new Date(clock()); end.setUTCHours(24, 0, 0, 0);
        return { perHour, left: M.slotsDayLeft(s, day).left, hoursLeft: Math.max(0.01, (end.getTime() - clock()) / 3_600_000) };
      },
      // on the VPS the step slots set by hand hold automatic back; RunPod has no such top
      cap: async () => ((await sideNow()) === 'vps' ? (await store.knobs()).stepSlots ?? null : null),
    },
  }));

  /** A limit that can be put on a document: on the VPS only one worked out from a VPS that was really read. */
  const usable = (l: SlotLimitAnswer | null): SlotLimitAnswer | null => (!l ? null : l.on === 'runpod' || (l.vps !== null && !l.unknown.includes('vps')) ? l : null);
  let behindAt = -Infinity;
  const limit: Runs['limit'] = async (fresh = false) => {
    if (stopped) return null;
    try {
      if (fresh) {
        let l = await lim().now();
        // what it was worked out from may have changed since (the switch, a key, credit, RunPod back): a limit for
        // the other side, or one that lets nothing start, is worked out again now rather than waited out
        if (l.limit === 0 || l.on !== await sideNow()) l = await lim().work('asked');
        return usable(l);
      }
      const last = lim().last();
      // worked out behind, at most every half minute: a command that only reads never waits for RunPod
      if ((!last || clock() - Date.parse(last.at) > 30_000) && clock() - behindAt > 30_000) {
        behindAt = clock();
        void lim().now().catch(() => undefined);
      }
      return usable(last);
    } catch {
      return null;   // the power could not be asked: the step slots set by hand hold, as before
    }
  };

  /* ---------------------------------------------------------------- the runs */

  const idOf = (args: Rec): { id: string; build: string; step: string } => {
    const given = str(args.id, 200);
    const [b, ...rest] = given.includes('/') ? given.split('/') : [str(args.build, 80), str(args.step, 80)];
    const build = str(args.build, 80) || str(b, 80);
    const step = str(args.step, 80) || rest.join('/');
    if (!ID_RE.test(build) || !ID_RE.test(step)) throw refuse('a step is named by its build and its own id: { build, step }');
    return { id: `${build}/${step}`, build, step };
  };
  const rowOf = (id: string) => rowKey(`run-${id}`);
  const save = async (row: RunRow) => { await table().put(rowOf(row.id), row); };
  const readRow = async (id: string): Promise<RunRow | null> => {
    const r = await table().get(rowOf(id));
    return isObj(r) && r.$axf === RUNS_SCHEMA && typeof r.id === 'string' ? (r as RunRow) : null;
  };
  /** A run as it is answered: everything but the step as it was sent. */
  const viewOf = (row: RunRow): Rec => { const { job: _sent, ...rest } = row; return { ...rest, over: row.ended, backInLine: row.state === 'back', done: row.state === 'done' }; };

  const jobOf = (args: Rec, at: { id: string; build: string; step: string }): StepJob & { build: string; step: string } => {
    const attempt = Number.isInteger(args.attempt) && args.attempt > 0 ? args.attempt : 1;
    const timeoutMs = Number(args.timeoutMs) > 0 ? Math.min(Math.trunc(Number(args.timeoutMs)), 12 * 3_600_000) : 0;
    return {
      id: at.id, build: at.build, step: at.step, attempt,
      repo: str(args.repo, 400), branch: str(args.branch, 250), base: str(args.base, 250) || 'main',
      brief: typeof args.brief === 'string' ? args.brief.slice(0, 400_000) : typeof args.stepText === 'string' ? args.stepText.slice(0, 400_000) : '',
      model: str(args.model, 80).toLowerCase(),
      ...(timeoutMs ? { timeoutMs } : {}), ...(str(args.commitMessage, 400) ? { commitMessage: str(args.commitMessage, 400) } : {}),
    };
  };

  const keysIn = (v: unknown): Record<string, string> => {
    const out: Record<string, string> = {};
    if (!isObj(v)) return out;
    for (const [k, val] of Object.entries(v)) if (KEY_NAME_RE.test(k) && typeof val === 'string' && val && val.length <= 16_384) out[k] = val;
    return out;
  };

  /** The slot a step takes before it starts. The switch's own reason (no limit set, the limit reached) comes first. */
  const slotsFor = (job: StepJob, again: boolean) => ({
    take: async (id: string): Promise<TakeAnswer> => {
      if (again) { lim().hold(id); return { ok: true, limit: 0, running: 0, on: 'vps' }; }
      let t: TakeAnswer;
      try { t = await lim().take(id); } catch {
        return { ok: true, limit: 0, running: 0, on: 'vps' };   // the power could not be asked: the step slots set by hand hold
      }
      if (t.ok) return t;
      // refused on what was worked out a moment ago: worked out again now, so a step never waits on an old answer
      try { await lim().work('asked'); t = await lim().take(id); } catch { /* the refusal stands */ }
      if (t.ok) return t;
      if (!usable(lim().last())) { lim().hold(id); return { ok: true, limit: t.limit, running: t.running, on: t.on }; }
      const p: Place = await dispatch!.place(job).catch(() => ({ where: t.on } as Place));
      return p.wait && p.why ? { ...t, why: p.why } : t;
    },
    release: (id: string) => lim().release(id),
  });

  async function heardWhenBack(d: DeadPod): Promise<void> {
    const waiting = new Set<string>();
    for (const l of live.values()) if (!l.row.ended && d.steps.includes(stepKey(l.row.id))) waiting.add(l.row.id);
    // said before anything is waited for: a step that is answered `back` meanwhile is counted off this list
    deadWaits.set(d.pod, waiting);
    // a step of the dead pod that nothing here follows any more (the console restarted since) is back in line too
    for (const name of await table().rows()) {
      const r = await table().get(name);
      if (!isObj(r) || r.$axf !== RUNS_SCHEMA || r.ended || live.has(r.id) || !d.steps.includes(stepKey(r.id))) continue;
      await finish(r as RunRow, backOutcome(r as RunRow, `${d.said} The step is back in line.`));
    }
    if (deadWaits.get(d.pod) === waiting && !waiting.size) {
      deadWaits.delete(d.pod);
      await pool!.heard(d.pod);
    }
  }

  const backOutcome = (row: RunRow, why: string): StepOutcome => ({
    $axf: 'build-studio-dispatch@1', id: row.id, where: row.where, said: WHERE_SAID[row.where], pod: row.pod, podName: row.podName,
    state: 'back', done: false, backInLine: true, why, branch: row.branch, commit: '', pushed: false, exitCode: null, left: 0,
  });

  /** The run is over: its row says how, with what the pipeline reports for the step. */
  async function finish(row: RunRow, out: StepOutcome & { report?: Rec }): Promise<void> {
    row.state = out.state; row.ended = true; row.why = str(out.why, 900);
    row.where = out.where; row.whereSaid = out.said; row.pod = out.pod || row.pod; row.podName = out.podName || row.podName;
    row.branch = out.branch || row.branch; row.commit = str(out.commit, 80); row.pushed = out.pushed === true;
    row.exitCode = out.exitCode; row.left = out.left || 0;
    row.report = out.report ?? D.stepReport(row.step, out);
    row.endedAt = iso(clock());
    keysOf.delete(row.id);
    await save(row).catch((e) => log(`runs: the end of ${row.id} could not be kept (${str((e as Error)?.message, 120)})`));
    try { ctx.emit('step.ended', { id: row.id, build: row.build, step: row.step, state: row.state, where: row.where, pod: row.podName || row.pod }); } catch { /* nobody listens */ }
    for (const [pod, waiting] of [...deadWaits]) {
      waiting.delete(row.id);
      if (waiting.size) continue;
      deadWaits.delete(pod);
      await pool!.heard(pod).catch(() => undefined);   // every step of the dead pod is back in line: the report was heard
    }
  }

  /** Start (or carry on with) a run; answers once the step is placed or over, whichever is first. */
  async function begin(row: RunRow, job: StepJob & { build: string; step: string }, again: { where: Where } | null): Promise<void> {
    await ready();
    const entry: Live = { row, lines: [], dropped: 0, hostEnd: null, over: Promise.resolve() };
    live.set(row.id, entry);
    let placedDone: () => void = () => undefined;
    const placed = new Promise<void>((done) => { placedDone = done; });
    // the measuring of a step carried on with (a step sent now is measured by the driver's `runStep`)
    const measuring: { run: ReturnType<Measure['start']> | null } = { run: null };
    const onLog = (line: string) => {
      entry.lines.push(String(line).slice(0, 4000));
      if (entry.lines.length > LOG_KEEP) { const cut = entry.lines.length - LOG_KEEP; entry.lines.splice(0, cut); entry.dropped += cut; }
    };
    const through: Dispatch = {
      ...dispatch!,
      run: (j, ro = {}) => dispatch!.run(j, {
        ...ro, ...(again ? { again } : {}),
        onPlaced: async (p: Placed) => {
          // a step carried on with was written on the document when it was first placed
          if (!again) await ro.onPlaced?.(p);
          else { try { measuring.run = measure.start(job, p); } catch { measuring.run = null; } }
          row.state = 'running'; row.where = p.where; row.whereSaid = p.said; row.pod = p.pod; row.podName = p.podName;
          row.runBy = p.where === 'vps' ? 'host' : 'console';
          await save(row);
          try { ctx.emit('step.placed', { id: row.id, build: row.build, step: row.step, where: p.where, pod: p.podName || p.pod, runBy: row.runBy }); } catch { /* nobody listens */ }
          placedDone();
        },
      }),
    };
    entry.over = (async () => {
      try {
        const out = await D.runStep({ dispatch: through, change: deps.change, ...(again ? {} : { measure }), slots: slotsFor(job, !!again) }, job, { epoch: row.epoch ?? undefined, onLog });
        try { measuring.run?.end(out); } catch { /* measuring never fails a step */ }
        await finish(row, out);
      } catch (e) {
        try { measuring.run?.end({ state: 'failed' }); } catch { /* the same */ }
        if (e instanceof DispatchHalted || stopped) return;   // the console is stopping: the row stays as it is, to be carried on with
        const refused = e instanceof M.Refused || (e as Rec)?.code === 'invalid' || (e as Rec)?.code === 'conflict';
        await finish(row, { ...backOutcome(row, ''), state: refused ? 'back' : 'failed', backInLine: refused, why: str((e as Error)?.message, 600) || 'The step could not be run.' });
      } finally {
        placedDone();
        keysOf.delete(row.id);
        live.delete(row.id);
      }
    })();
    await Promise.race([placed, entry.over]);
  }

  const run: Runs['run'] = async (args) => {
    const at = idOf(args);
    const job = jobOf(args, at);
    const now = live.get(at.id);
    if (now && !now.row.ended) return { run: viewOf(now.row), already: true, said: `${at.id} is already running on ${now.row.whereSaid}.` };
    // only while this Build Studio drives, and for the pipeline of this hand-over: else nothing is started
    const doc = await deps.read();
    D.mustDrive(doc, 'pipeline');
    D.mustBeNow(doc, args.epoch);
    const it = M.find(doc, at.build);
    M.findStep(it, at.step, M.runSteps(it));
    if (!job.branch) throw refuse('a step to run names its branch: { branch }');
    const keys = keysIn(args.keys);
    const side = (await rawSwitch.get()).where;
    if (side === 'runpod') {
      // a step that may go to a build pod carries everything the pod needs: nothing of it is on the pod before
      const missing = [!/^https:\/\/[^@\s]+$/.test(job.repo) && 'repo (https, no sign-in in it)', !job.brief && 'brief', !job.model && 'model'].filter(Boolean);
      if (missing.length) throw refuse(`a step for a build pod also names: ${missing.join(', ')}`);
      const noKeys = STEP_KEYS.filter((k) => !keys[k]);
      if (noKeys.length) throw refuse(`a step for a build pod is sent with its own keys, for that step only: { keys: { ${STEP_KEYS.join(', ')} } } (missing: ${noKeys.join(', ')})`);
    }
    if (Object.keys(keys).length) keysOf.set(at.id, keys);
    const row: RunRow = {
      $axf: RUNS_SCHEMA, id: at.id, build: at.build, step: at.step, attempt: job.attempt as number, state: 'starting', ended: false,
      where: side, whereSaid: WHERE_SAID[side], pod: '', podName: '', runBy: 'console', why: '', branch: job.branch, commit: '', pushed: false,
      exitCode: null, left: 0, report: null, epoch: Number.isInteger(args.epoch) ? args.epoch : null, startedAt: iso(clock()), endedAt: '', job: { ...job },
    };
    await save(row);
    await begin(row, job, null);
    const v = viewOf(row);
    return {
      run: v,
      said: row.state === 'back' ? `${at.id} waits: ${row.why}`
        : row.ended ? `${at.id} is over: ${row.state}${row.why ? ` (${row.why})` : ''}.`
          : row.runBy === 'host' ? `${at.id} runs on the VPS: the host starts it, and says when it is over.`
            : `${at.id} runs on ${row.whereSaid}${row.podName ? ` (${row.podName})` : ''}.`,
    };
  };

  const rowFor = async (args: Rec): Promise<{ row: RunRow; entry: Live | null }> => {
    const at = idOf(args);
    const entry = live.get(at.id) ?? null;
    const row = entry?.row ?? await readRow(at.id);
    if (!row) throw refuse(`no step ${at.id} was sent to run`, 'not_found');
    return { row, entry };
  };

  const follow: Runs['follow'] = async (args) => {
    const { row, entry } = await rowFor(args);
    const from = Math.max(0, Math.trunc(Number(args.from)) || 0);
    const first = entry ? entry.dropped : 0;
    const lines = entry ? entry.lines.slice(Math.max(0, from - first), Math.max(0, from - first) + 500) : [];
    const next = entry ? Math.max(from, first) + lines.length : from;
    return {
      run: viewOf(row), lines, next, dropped: first,
      ...(row.ended && row.report ? { report: row.report } : {}),
      said: row.ended ? `${row.id} is over: ${row.state}${row.why ? ` (${row.why})` : ''}.` : `${row.id} is ${row.state} on ${row.whereSaid}${row.podName ? ` (${row.podName})` : ''}.`,
    };
  };

  const stop: Runs['stop'] = async (args) => {
    const { row, entry } = await rowFor(args);
    if (row.ended) return { run: viewOf(row), stopped: false, said: `${row.id} was already over: ${row.state}.` };
    await ready();
    const asked = await dispatch!.stop(row.id);
    if (!asked) {
      // nothing here runs it (it was lost with a restart, or never placed): it is back in line
      await finish(row, backOutcome(row, 'The step was stopped before it ran here. The step is back in line.'));
      return { run: viewOf(row), stopped: true, said: `${row.id} is stopped.` };
    }
    // the answer waits for the end when it comes soon; a step on a pod is ended at the runner's next look
    if (entry) await Promise.race([entry.over, sleep(Math.min(15_000, Number(args.waitMs) > 0 ? Number(args.waitMs) : 5_000))]);
    return { run: viewOf(row), stopped: true, said: row.ended ? `${row.id} is stopped.` : `${row.id} is being stopped.` };
  };

  const ended: Runs['ended'] = async (args) => {
    const { row } = await rowFor(args);
    if (row.ended) return { run: viewOf(row), said: `${row.id} was already over: ${row.state}.` };
    const state = str(args.state, 20);
    if (!END_STATES.includes(state)) throw refuse(`the end of a step is one of: ${END_STATES.join(', ')}`);
    if (row.runBy !== 'host' || row.state !== 'running') throw refuse(`${row.id} is not run by the host: its end comes from where it runs`, 'conflict');
    const end: VpsEnd = {
      state: state as VpsEnd['state'], exitCode: Number.isInteger(args.exitCode) ? args.exitCode : null, why: str(args.why, 900),
      left: Number.isInteger(args.left) && args.left > 0 ? args.left : 0, ...(isObj(args.usage) ? { usage: args.usage } : {}),
    };
    const waiting = hostWaits.get(row.id);
    const entry = live.get(row.id);
    if (waiting && entry) { waiting(end); await entry.over; }
    else await finish(row, { ...backOutcome(row, ''), state: end.state, done: end.state === 'done', backInLine: false, why: end.why, exitCode: end.exitCode, left: end.left });
    return { run: viewOf(row), report: row.report, said: `${row.id} is over: ${row.state}.` };
  };

  const allRows = async (): Promise<RunRow[]> => {
    const out: RunRow[] = [];
    for (const name of await table().rows()) {
      const r = await table().get(name);
      if (isObj(r) && r.$axf === RUNS_SCHEMA && typeof r.id === 'string') out.push((live.get(r.id)?.row ?? r) as RunRow);
    }
    return out.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  };

  const list: Runs['list'] = async () => {
    const rows = await allRows();
    const going = rows.filter((r) => !r.ended);
    return { runs: rows.map(viewOf), running: going.length, said: going.length ? `${many(going.length, 'step')} running: ${going.map((r) => `${r.id} on ${r.whereSaid}`).join('; ')}.` : 'No step is running.' };
  };

  const slots: Runs['slots'] = async () => {
    await ready();
    const doc = await deps.read();
    const l = await limit(true);
    const st = await rawSwitch.state();
    M.withSlotLimit(doc, l);
    const s = M.stepSlots(doc);
    const total = Number(s.total) || 0;
    const used = Number(s.used) || 0;
    const held = lim().held().length;
    const running = Math.max(used, held);
    const free = Math.max(0, total - running);
    // why a step waits: the switch's reason first (no limit, the limit reached, RunPod down), then every slot taken
    const waits = st.waiting ? st.why : free ? '' : total ? `Every step slot is taken (${running} of ${total}). A step waits until one is free.` : `No step can start now. ${String(s.why ?? '')}`.trim();
    const top = M.slotsTop(l ? l.on : st.usingVps ? 'vps' : st.where);
    return {
      atOnce: total, running, free, over: Math.max(0, running - total), top,
      from: l ? 'power' : 'setting', mode: l ? l.mode : 'own', runsOutFirst: l ? l.runsOutFirst : '',
      on: st.usingVps ? 'vps' : st.where, switch: st.where, usingVps: st.usingVps,
      waits: !!waits, waitsCode: st.waiting ? st.code : waits ? 'full' : '', why: waits,
      limitWhy: String(s.why ?? ''), ...(l ? { limit: l } : {}),
      said: `${many(total, 'step')} may run at once on ${WHERE_SAID[st.usingVps ? 'vps' : st.where]}${top === null ? ' (no fixed top)' : ` (at most ${top})`}: ${String(s.why ?? '')}${waits ? ` New steps wait: ${waits}` : ` ${running} running, ${free} free.`}`,
    };
  };

  const place: Runs['place'] = async (args) => {
    const at = idOf(args);
    await ready();
    const p = await dispatch!.place(jobOf(args, at));
    const s = await slots();
    const waits = p.wait === true || s.waits;
    const why = p.wait ? p.why ?? '' : s.why;
    return {
      id: at.id, where: p.where, whereSaid: WHERE_SAID[p.where], waits, ...(waits ? { why, code: p.wait ? p.code ?? '' : s.waitsCode } : {}), slots: s,
      said: waits ? `${at.id} would wait: ${why}` : `${at.id} would run on ${WHERE_SAID[p.where]}.`,
    };
  };

  const pods: Runs['pods'] = async () => {
    await ready();
    const v: PoolView = await pool!.view();
    return { pods: v.list, view: { ...v, list: undefined }, image: await setting(IMAGE_SETTING), said: v.said };
  };

  /* ---------------------------------------------------------------- the clocks, and carrying on after a restart */

  let settling: Promise<void> = Promise.resolve();
  const carryOn = async (): Promise<void> => {
    await ready();
    const rows = await allRows();
    for (const row of rows) {
      if (row.ended) {
        if (clock() - Date.parse(row.endedAt || row.startedAt) > ENDED_KEEP_MS) await table().delete(rowOf(row.id)).catch(() => undefined);
        continue;
      }
      if (live.has(row.id)) continue;
      const job = { ...(row.job as StepJob & { build: string; step: string }), id: row.id, build: row.build, step: row.step };
      if (row.state !== 'running') {
        await finish(row, backOutcome(row, 'The console restarted before the step was placed. The step is back in line.'));
      } else {
        log(`runs: carrying on with ${row.id} on ${row.whereSaid}${row.podName ? ` (${row.podName})` : ''}`);
        await begin(row, job, { where: row.where }).catch((e) => log(`runs: ${row.id} could not be carried on with (${str((e as Error)?.message, 160)})`));
      }
    }
    // reports of pods that died while nobody was looking
    for (const d of await pool!.dead()) await heardWhenBack(d).catch(() => undefined);
  };

  return Object.freeze({
    sw,
    get pool() { return pool!; },
    get dispatch() { return dispatch!; },
    get limiter() { return lim(); },
    measure, door, runner, podSpec, limit, slots, place, run, follow, stop, ended, list, pods,
    start: () => {
      stopped = false;
      settling = carryOn().catch((e) => log(`runs: what was running could not be read (${str((e as Error)?.message, 160)})`));
      void settling.then(() => { if (!stopped && pool) timers.add(pool.watch()); });
    },
    halt: () => {
      stopped = true;
      for (const off of timers) { try { off(); } catch { /* already off */ } }
      timers.clear();
      for (const wake of [...sleepers]) wake();
      keysOf.clear();
    },
    settled: async () => { await settling; },
  });
}
