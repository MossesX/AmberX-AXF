/**
 * The slot limit the pipeline runs by, worked out from the power there is (build-studio-slot-limit@1).
 *
 *   const limiter = createSlotLimit({ power, sources, store });
 *   const l = await limiter.work();                 // gathers the real input and asks the power model
 *   l.limit, l.why                                  // the number, and why in one line (what runs out first)
 *   await limiter.take('p-1/s-a');                  // a step may start only inside the limit; else it waits
 *   limiter.release('p-1/s-a');                     // the step is over
 *   await limiter.changed('pod_lost');              // a pod was added, changed, stopped or lost: worked out again
 *   await limiter.setOwn(14, 'brett');              // his own number in its place; says so when the power cannot carry it
 *   await limiter.automatic('brett');               // back to automatic
 *   M.withSlotLimit(doc, await limiter.now());      // the step slots of a command read it (model.ts)
 *
 * What it keeps to:
 *   - The number is the power model's (`power`, the RunPod app's `powerModel`, handed in: nothing is imported from
 *     another plugin). This file only gathers what it is asked with: the pods and the build pods, the VPS, the
 *     running and queued steps, the spending limit, the Claude accounts' usage limits and the usage history.
 *   - On RunPod there is no fixed top: the power says how many, and more than 12 is a valid answer. The slots of each
 *     pod come from its power. A GPU adds none.
 *   - On the VPS it is worked out the same way, room is always kept for the live apps on it, and the fixed top of
 *     the contract stays. The step slots set by hand hold there too (`cap`): automatic never goes over them, so the
 *     VPS never runs more steps than it did before the limit was worked out from the power.
 *   - The power model may be asked through the shell (it answers later): `power` may answer a promise.
 *   - A step that was running when the console restarted holds its slot again without being asked (`hold`).
 *   - It is worked out again when a pod is added, changed, stopped or lost (`changed`, `look`, `watch`), when the
 *     setting changes, and whenever what it has is older than the contract's `freshMs`.
 *   - A lower limit never ends a running step: `take` only refuses new ones, and they wait until enough have
 *     finished. A step on a lost pod goes back in line the usual way (the dispatch answers `back`), and its slot is
 *     free again when it is released.
 *   - Automatic is how it starts out. His own number takes its place, and he can go back. When his number is more
 *     than the power can carry, the answer says so and what would be needed.
 *   - A source that cannot be read keeps what it last said, and the answer names it (`unknown`); one never read does
 *     not limit. The pods and the VPS never read carry nothing, so nothing starts on power nobody has seen.
 *
 * Nothing is kept here but what is in memory for one run of the console (the last answer, who holds a slot). The
 * setting is a row of the store it is handed (`SlotLimitStore`): no file, no browser storage.
 */
import { CONTRACT } from './contract';
import {
  SLOTS_SIDE_SAID, changeSlotSetting, normSlotLimit, normSlotSetting, slotLimitFrom, slotSettingForPower, slotsTop,
  type SlotLimit, type SlotSetting, type SlotsSide,
} from './model';

export const SLOT_LIMIT_FRESH_MS = Math.max(0, CONTRACT.pipelineControl.slotLimit.freshMs);
/** What makes it work the limit out again. */
export const AGAIN: readonly string[] = Object.freeze([...CONTRACT.pipelineControl.slotLimit.again]);
export type Again = 'pod_added' | 'pod_changed' | 'pod_stopped' | 'pod_lost' | 'switch' | 'setting' | 'spending' | 'accounts' | 'usage' | 'first' | 'stale' | 'asked';

/* ------------------------------------------------------------------ what the power model is asked with
 * The shapes of the RunPod app's power model (runpod-power@1), written out here so nothing is imported from it. */

export interface PowerPod {
  id: string; name: string; size?: string; cpu?: string; cores: number; memGb: number; diskGb?: number;
  gpus?: ReadonlyArray<{ name: string; memGb: number }>; perHour?: number;
  state?: 'running' | 'stopped' | 'starting' | 'lost'; used?: { cores: number; memGb: number };
}
export interface PowerVps { name?: string; cpu?: string; cores: number; memGb: number; diskGb?: number; liveApps?: { cores: number; memGb: number }; used?: { cores: number; memGb: number } }
export interface PowerStep { id: string; build?: string; state: 'running' | 'queued'; on?: string; gpu?: boolean }
export interface PowerSpending { perHour?: number | null; left?: number | null; hoursLeft?: number | null }
export interface PowerAccount { id: string; name?: string; atOnce: number; left?: number }
export interface PowerInput {
  slotsOn: SlotsSide;
  pods?: readonly PowerPod[];
  vps?: PowerVps | null;
  steps?: readonly PowerStep[];
  spending?: PowerSpending | null;
  accounts?: readonly PowerAccount[] | null;
  /** the usage history as its store answers it (`usage-store.ts`); passed on as it is */
  history?: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  setting?: { mode: 'automatic' } | { mode: 'own'; slots: number } | null;
}

/** What the power model answers, as much of it as the pipeline reads. */
export interface PowerAnswer {
  step: { cpuCores: number; memGb: number; seconds?: number; guess: boolean; says?: string };
  slots: {
    limit: number; mode: 'automatic' | 'own'; automatic: number; own: number | null; runsOutFirst: string; why: string;
    caps: { cpu: number; memory: number; power: number; spending: number | null; accounts: number | null };
    guess: boolean;
    tooHigh: { own: number; carries: number; short: number; held: boolean; says: string; needs?: unknown } | null;
    over?: number;
  };
  pods: ReadonlyArray<{ id: string; name: string; slots: number; paidFor: boolean; running: boolean; runsOut?: string }>;
  vps: { slots: number; keeps: { cores: number; memGb: number } } | null;
  gpuNote?: string;
}
export type PowerModel = (input: PowerInput) => PowerAnswer | Promise<PowerAnswer>;

/* ------------------------------------------------------------------ where the input comes from */

type Maybe<T> = T | Promise<T>;

/** The pool of build pods as its view shows it (`build-pods.ts` → `view()` fits). */
export interface PoolLook {
  list: ReadonlyArray<{ id: string; name: string; state: string; cores?: number; memGb?: number; perHour?: number; slots?: number }>;
}
/** Build pods that are not there yet but may be started when a step needs one: how many, and what one is. */
export interface CanStart { pods: number; cores: number; memGb: number; perHour?: number; name?: string }

/** Every one is asked each time the limit is worked out. Not given = not known. */
export interface SlotLimitSources {
  /** where the slots are: the switch */
  side: () => Maybe<SlotsSide>;
  /** his pods on RunPod a build step can run on, with what they are made of */
  pods?: () => Maybe<readonly PowerPod[]>;
  /** the pipeline's own build pods (the pool's view); one that is also in `pods` is the same pod, and the pool knows its state */
  buildPods?: () => Maybe<PoolLook | null>;
  /** build pods the switch still lets start when a step needs one; they count as power he has */
  canStart?: () => Maybe<CanStart | null>;
  /** the VPS, with what the live apps on it use */
  vps?: () => Maybe<PowerVps | null>;
  /** the steps running and queued now */
  steps?: () => Maybe<readonly PowerStep[]>;
  spending?: () => Maybe<PowerSpending | null>;
  /** the Claude accounts and how many steps each carries inside its usage limit */
  accounts?: () => Maybe<readonly PowerAccount[] | null>;
  /** what steps really used (the usage store's history) */
  history?: () => Maybe<unknown>;
  /**
   * the most steps set by hand for the side that is on (the step slots setting, on the VPS); automatic never goes
   * over it. Null or not given = none (RunPod: the power says how many)
   */
  cap?: () => Maybe<number | null>;
}

/** Where the setting is kept (a row of the plugin's store on axHub). */
export interface SlotLimitStore {
  slotSetting(): Promise<unknown>;
  setSlotSetting(setting: SlotSetting): Promise<void>;
}

export interface SlotLimitOptions {
  /** the RunPod app's power model */
  power: PowerModel;
  sources: SlotLimitSources;
  /** not given = the setting lives for this run only, and starts out automatic */
  store?: SlotLimitStore;
  freshMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

/* ------------------------------------------------------------------ what it answers */

export interface PodCarries { id: string; name: string; slots: number; paidFor: boolean; running: boolean; toStart: boolean }

/** The slot limit in force and everything said with it. It is a `SlotLimit` (model.ts), so `withSlotLimit` takes it. */
export interface SlotLimitAnswer extends SlotLimit {
  /** what each thing alone would carry; null = it does not limit */
  caps: { cpu: number; memory: number; power: number; spending: number | null; accounts: number | null };
  /** the slots of each pod, from its power */
  pods: PodCarries[];
  /** the VPS: its slots and what is kept for the live apps */
  vps: { slots: number; keeps: { cores: number; memGb: number } } | null;
  /** what one step is taken to use */
  step: { cpuCores: number; memGb: number; guess: boolean };
  /** steps holding a slot now, and how many more may start */
  running: number;
  free: number;
  /** running steps past the limit: none is ended, new ones wait */
  over: number;
  /** what could not be read this time (it kept what it last said) */
  unknown: string[];
  /** what made it be worked out */
  because: Again;
  /** where the number came from, in one line */
  from: string;
  /** the number and where it came from, as it is said */
  said: string;
}

export type TakeAnswer =
  | { ok: true; limit: number; running: number; on: SlotsSide }
  | { ok: false; code: 'full' | 'none'; limit: number; running: number; on: SlotsSide; why: string };

export interface SlotLimiter {
  /** Gather the input and ask the power model. */
  work(because?: Again): Promise<SlotLimitAnswer>;
  /** The limit in force: the last answer while it is fresh, else worked out again. */
  now(): Promise<SlotLimitAnswer>;
  /** The last answer, as it was; null before the first. */
  last(): SlotLimitAnswer | null;
  /** A pod was added, changed, stopped or lost (or the switch, the spending limit, the accounts): work it out again. */
  changed(what: Again): Promise<SlotLimitAnswer>;
  /** Look at the pods; works the limit out again when one was added, changed, stopped or lost. Null = nothing changed. */
  look(): Promise<SlotLimitAnswer | null>;
  /** Hear of a lost pod from the pool at once; answers a function that stops listening. */
  watch(pool: { onDead(fn: (d: { pod: string; steps?: string[] }) => void): () => void }): () => void;
  /** A slot for a step that is about to start. Refused (the step waits) when every slot is taken; nothing is ended. */
  take(step: string): Promise<TakeAnswer>;
  /** The step is over, however it ended. */
  release(step: string): void;
  /** A step that already runs (it was started before the console restarted) holds its slot again; never refused. */
  hold(step: string): void;
  /** The steps holding a slot through here. */
  held(): string[];
  setting(): Promise<SlotSetting>;
  /** His own number in place of automatic. */
  setOwn(slots: unknown, by?: string): Promise<{ setting: SlotSetting; changed: boolean; limit: SlotLimitAnswer; said: string }>;
  /** Back to automatic. */
  automatic(by?: string): Promise<{ setting: SlotSetting; changed: boolean; limit: SlotLimitAnswer; said: string }>;
  /** Told every time the limit was worked out and is another number; answers a function that stops listening. */
  onChange(fn: (now: SlotLimitAnswer, was: SlotLimitAnswer | null) => void): () => void;
}

/* ------------------------------------------------------------------ small things */

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v); // eslint-disable-line @typescript-eslint/no-explicit-any
const pos = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const many = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;

/** A pool pod as the power model takes it. One that is starting was bought and is coming up: it counts. */
function fromPool(p: PoolLook['list'][number]): PowerPod {
  const state: PowerPod['state'] = p.state === 'stopped' ? 'stopped' : p.state === 'lost' ? 'lost' : 'running';
  return { id: String(p.id), name: String(p.name ?? p.id), cores: pos(p.cores), memGb: pos(p.memGb), ...(pos(p.perHour) ? { perHour: pos(p.perHour) } : {}), state };
}

/**
 * How many more build pods may start, from the switch's leave and the pool's view: inside the most pods at once and
 * the most per hour. A helper for whoever hands in `canStart`.
 */
export function startRoom(leave: { yes: boolean; mostPods?: number; mostPerHour?: number } | null | undefined, up: { pods: number; perHour: number }, perPod: number | null): number {
  if (!leave || leave.yes !== true) return 0;
  const byCount = typeof leave.mostPods === 'number' ? Math.max(0, Math.floor(leave.mostPods) - pos(up.pods)) : Infinity;
  const byMoney = typeof leave.mostPerHour === 'number' ? (pos(perPod) ? Math.max(0, Math.floor((leave.mostPerHour - pos(up.perHour)) / pos(perPod) + 1e-9)) : 0) : Infinity;
  const n = Math.min(byCount, byMoney);
  return Number.isFinite(n) ? n : 0;   // with no bound at all there is nothing to count pods by
}

/** The pods as one line each: what tells an added, changed, stopped or lost pod from the look before. */
const podMarks = (pods: readonly PowerPod[]): Map<string, string> =>
  new Map(pods.map((p) => [p.id, `${p.state ?? 'running'}|${pos(p.cores)}|${pos(p.memGb)}|${(p.gpus ?? []).length}|${pos(p.perHour)}`]));

function podsDiffer(was: Map<string, string>, now: Map<string, string>): Again | null {
  for (const [id, mark] of was) {
    const cur = now.get(id);
    if (cur === undefined) return 'pod_lost';
    if (cur !== mark) return cur.startsWith('lost|') ? 'pod_lost' : cur.startsWith('stopped|') ? 'pod_stopped' : 'pod_changed';
  }
  for (const id of now.keys()) if (!was.has(id)) return 'pod_added';
  return null;
}

/* ------------------------------------------------------------------ the limiter */

export function createSlotLimit(o: SlotLimitOptions): SlotLimiter {
  const clock = o.now ?? (() => Date.now());
  const freshMs = o.freshMs ?? SLOT_LIMIT_FRESH_MS;
  const log = (line: string) => { try { o.log?.(line); } catch { /* a log never stops the limit */ } };

  const holds = new Set<string>();
  const kept = new Map<string, unknown>();       // what each source last said
  const listeners = new Set<(now: SlotLimitAnswer, was: SlotLimitAnswer | null) => void>();
  let answer: SlotLimitAnswer | null = null;
  let answerAt = 0;
  let marks: Map<string, string> | null = null;
  let stale = false;
  let memory: SlotSetting = normSlotSetting(null);

  /* one at a time: two changes at once still end on the newest input */
  let line: Promise<unknown> = Promise.resolve();
  const one = <T>(f: () => Promise<T>): Promise<T> => {
    const p = line.then(f, f);
    line = p.catch(() => undefined);
    return p;
  };

  /** Ask a source. One that throws keeps what it last said and is named; one not given is not known. */
  async function ask<T>(name: keyof SlotLimitSources, unknown: string[]): Promise<T | undefined> {
    const f = o.sources[name] as (() => Maybe<T>) | undefined;
    if (!f) return undefined;
    try { const v = await f(); kept.set(name, v); return v; } catch { unknown.push(name); return kept.get(name) as T | undefined; }
  }

  const readSetting = async (): Promise<SlotSetting> => {
    if (!o.store) return memory;
    try { memory = normSlotSetting(await o.store.slotSetting()); } catch { /* what it last was */ }
    return memory;
  };

  /** Every pod a step can run on: his pods, the build pods (the pool knows their state), and the ones that may still start. */
  async function gatherPods(unknown: string[]): Promise<{ pods: PowerPod[]; toStart: Set<string> }> {
    const own = await ask<readonly PowerPod[]>('pods', unknown);
    const pool = await ask<PoolLook | null>('buildPods', unknown);
    const more = await ask<CanStart | null>('canStart', unknown);
    const byId = new Map<string, PowerPod>();
    for (const p of Array.isArray(own) ? own : []) if (isObj(p) && typeof p.id === 'string') byId.set(p.id, p as PowerPod);
    for (const row of isObj(pool) && Array.isArray(pool.list) ? pool.list : []) {
      if (!isObj(row) || typeof row.id !== 'string') continue;
      const mine = fromPool(row as PoolLook['list'][number]);
      const known = byId.get(mine.id);
      // RunPod's own list says what it is made of; the pool says whether it is up
      byId.set(mine.id, known ? { ...known, state: mine.state, ...(mine.perHour ? { perHour: mine.perHour } : {}) } : mine);
    }
    const toStart = new Set<string>();
    const n = isObj(more) ? Math.min(1000, Math.max(0, Math.floor(pos(more.pods)))) : 0;
    for (let i = 1; i <= n; i++) {
      const id = `to-start-${i}`;
      toStart.add(id);
      byId.set(id, { id, name: more!.name || 'A build pod that starts when a step needs it', cores: pos(more!.cores), memGb: pos(more!.memGb), ...(pos(more!.perHour) ? { perHour: pos(more!.perHour) } : {}), state: 'running' });
    }
    return { pods: [...byId.values()], toStart };
  }

  async function workNow(because: Again): Promise<SlotLimitAnswer> {
    const unknown: string[] = [];
    let on: SlotsSide = 'vps';
    try { on = (await o.sources.side()) === 'runpod' ? 'runpod' : 'vps'; kept.set('side', on); } catch { unknown.push('side'); on = (kept.get('side') as SlotsSide) ?? 'vps'; }
    const { pods, toStart } = await gatherPods(unknown);
    const vps = (await ask<PowerVps | null>('vps', unknown)) ?? null;
    const stepsIn = await ask<readonly PowerStep[]>('steps', unknown);
    const steps: PowerStep[] = (Array.isArray(stepsIn) ? stepsIn : []).filter((s) => isObj(s) && typeof s.id === 'string');
    // a step that holds a slot here runs, whatever the list says of it
    const listed = new Set(steps.filter((s) => s.state === 'running').map((s) => s.id));
    for (const id of holds) if (!listed.has(id)) steps.push({ id, state: 'running' });
    const spending = (await ask<PowerSpending | null>('spending', unknown)) ?? null;
    const accountsIn = await ask<readonly PowerAccount[] | null>('accounts', unknown);
    const accounts = Array.isArray(accountsIn) ? accountsIn : null;
    const history = (await ask<unknown>('history', unknown)) ?? null;
    const setting = await readSetting();
    const top = slotsTop(on);

    const capIn = await ask<number | null>('cap', unknown);
    const cap = typeof capIn === 'number' && Number.isFinite(capIn) && capIn >= 1 ? Math.floor(capIn) : null;

    const model = await o.power({ slotsOn: on, pods, vps, steps, spending, accounts, history, setting: slotSettingForPower(setting) });
    const s = model.slots;
    const whole = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
    let limit = whole(s.limit);
    let automatic = whole(s.automatic);
    let why = String(s.why ?? '');
    if (top !== null && automatic > top) {
      why = `${SLOTS_SIDE_SAID[on]} slots stop at ${top}; the power could carry ${automatic}. ${why}`;
      automatic = top;
    }
    if (top !== null && limit > top) limit = top;
    // the step slots set by hand hold automatic back; his own number for the limit is his to set past them
    if (cap !== null && s.mode !== 'own' && automatic > cap) {
      why = `The step slots setting holds it at ${cap}; the power could carry ${automatic}. ${why}`;
      automatic = cap;
      if (limit > cap) limit = cap;
    }
    const running = steps.filter((x) => x.state === 'running').length;
    const base = normSlotLimit({
      limit, mode: s.mode, automatic, own: s.own, on, runsOutFirst: s.runsOutFirst, why,
      tooHigh: s.tooHigh?.says ?? '', guess: s.guess === true, at: new Date(clock()).toISOString(),
    })!;
    const from = slotLimitFrom(base);
    const over = Math.max(0, running - base.limit);
    const next: SlotLimitAnswer = {
      ...base,
      caps: { ...s.caps },
      pods: model.pods.map((p) => ({ id: p.id, name: p.name, slots: p.slots, paidFor: p.paidFor, running: p.running, toStart: toStart.has(p.id) })),
      vps: model.vps ? { slots: model.vps.slots, keeps: { ...model.vps.keeps } } : null,
      step: { cpuCores: model.step.cpuCores, memGb: model.step.memGb, guess: model.step.guess === true },
      running, free: Math.max(0, base.limit - running), over, unknown, because, from,
      said: `${many(base.limit, 'step slot')} on ${SLOTS_SIDE_SAID[on]}. ${from}`
        + (over ? ` ${many(over, 'running step')} over the limit ${over === 1 ? 'finishes' : 'finish'}; new steps wait.` : '')
        + (unknown.length ? ` Not read this time: ${unknown.join(', ')}.` : ''),
    };
    const was = answer;
    answer = next;
    answerAt = clock();
    stale = false;
    marks = podMarks(pods);
    if (!was || was.limit !== next.limit || was.on !== next.on || was.mode !== next.mode) {
      log(`slot limit: ${was ? `${was.limit} -> ` : ''}${next.limit} on ${SLOTS_SIDE_SAID[on]} (${because}); ${next.mode === 'own' ? 'his own number' : `${next.runsOutFirst} runs out first`}`);
      for (const fn of listeners) { try { fn(next, was); } catch { /* one listener never stops the rest */ } }
    }
    return next;
  }

  const work: SlotLimiter['work'] = (because = 'asked') => one(() => workNow(because));
  const now: SlotLimiter['now'] = () => one(async () => {
    if (answer && !stale && clock() - answerAt <= freshMs) return answer;
    return workNow(answer ? 'stale' : 'first');
  });

  const look: SlotLimiter['look'] = () => one(async () => {
    const { pods } = await gatherPods([]);
    const what = marks ? podsDiffer(marks, podMarks(pods)) : 'first';
    return what ? workNow(what) : null;
  });

  const take: SlotLimiter['take'] = (step) => one(async () => {
    const id = String(step ?? '');
    const l = answer && !stale && clock() - answerAt <= freshMs ? answer : await workNow(answer ? 'stale' : 'first');
    if (holds.has(id)) return { ok: true as const, limit: l.limit, running: holds.size, on: l.on };
    const running = Math.max(holds.size, l.running);
    if (running >= l.limit) {
      const why = l.limit === 0
        ? `No step can start now: ${l.from} The step waits.`
        : `Every step slot is taken (${running} of ${l.limit}). ${l.from} The step waits until one is free.`;
      return { ok: false as const, code: l.limit === 0 ? 'none' as const : 'full' as const, limit: l.limit, running, on: l.on, why };
    }
    holds.add(id);
    if (answer) answer = { ...answer, running: Math.max(answer.running, holds.size), free: Math.max(0, answer.limit - Math.max(answer.running, holds.size)) };
    return { ok: true as const, limit: l.limit, running: holds.size, on: l.on };
  });

  const release: SlotLimiter['release'] = (step) => {
    if (!holds.delete(String(step ?? ''))) return;
    stale = true;   // the count of what runs is read again before the next step starts
  };

  async function change(patch: unknown, by: string): Promise<{ setting: SlotSetting; changed: boolean; limit: SlotLimitAnswer; said: string }> {
    return one(async () => {
      let on: SlotsSide = (kept.get('side') as SlotsSide) ?? 'vps';
      try { on = (await o.sources.side()) === 'runpod' ? 'runpod' : 'vps'; } catch { /* the side it last was */ }
      const r = changeSlotSetting(await readSetting(), patch, { on, by, at: new Date(clock()).toISOString() });
      if (r.changed) {
        if (o.store) await o.store.setSlotSetting(r.next);
        memory = r.next;
        log(`slot limit: the setting ${r.from} -> ${r.to}${by ? ` by ${by}` : ''}`);
      }
      const l = await workNow('setting');
      const head = !r.changed ? 'Nothing changed: it was already so.'
        : r.next.mode === 'own' ? `Your own number is on: ${r.next.slots}.` : 'Back to automatic.';
      const rest = l.mode === 'own' && l.tooHigh ? l.tooHigh : `${many(l.limit, 'step slot')} on ${SLOTS_SIDE_SAID[l.on]}. ${l.mode === 'own' ? `Automatic would give ${l.automatic}.` : l.why}`;
      return { setting: r.next, changed: r.changed, limit: l, said: `${head} ${rest} A running step is never stopped by this.` };
    });
  }

  return Object.freeze({
    work,
    now,
    last: () => answer,
    changed: (what: Again) => one(() => workNow(what)),
    look,
    watch: (pool: { onDead(fn: (d: { pod: string; steps?: string[] }) => void): () => void }) => pool.onDead(() => {
      stale = true;   // held back at once: the next step that asks is answered from the new power
      void one(() => workNow('pod_lost')).catch(() => undefined);
    }),
    take,
    release,
    hold: (step: string) => { const id = String(step ?? ''); if (id && !holds.has(id)) { holds.add(id); stale = true; } },
    held: () => [...holds],
    setting: readSetting,
    setOwn: (slots: unknown, by = '') => change({ mode: 'own', slots }, by),
    automatic: (by = '') => change({ mode: 'automatic' }, by),
    onChange: (fn: (now: SlotLimitAnswer, was: SlotLimitAnswer | null) => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
  });
}
