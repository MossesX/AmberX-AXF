/**
 * Power: everything Brett has, what it can do, and the slot limit worked out from it (runpod-power@1).
 *
 * Pure functions on plain input: the pods (cores, memory, graphics memory, disk), the VPS, the running and queued
 * steps, the spending limit, the Claude accounts' usage limits and the usage history (`usage-store.ts`). Nothing
 * here reads a clock, a network or a store; the same input gives the same answer.
 *
 *   powerModel(input)   the whole answer for the Power tab and the pipeline: the list, the totals, the slot limit
 *                       and why, the slots of each pod, and what buying more would give
 *   expectedStep(h)     what one build step is expected to use, from the history; a guess until there is enough
 *   AUTOMATIC, ownSlots the slot setting: automatic (how it starts out), or Brett's own number in its place
 *
 * How the limit is worked out, the same way on the pods and on the VPS:
 *   a machine carries as many steps as its cores and its memory both carry, after what it keeps back (a pod: a
 *   little for itself; the VPS: room for the live apps on it, always). The spending limit pays for so many of the
 *   pods, and the Claude accounts carry so many steps at once. The slot limit is the smallest of those, and the one
 *   that is smallest is what runs out first. Builds need CPU and memory; a GPU adds no slots.
 *
 * There is no fixed top here: more than 12 slots is a valid answer when the power carries it.
 */
import { ENOUGH_MEASUREMENTS, type Measurement, type UsageHistory } from './usage-store';

/* ------------------------------------------------------------------ input */

export interface GpuInput { name: string; memGb: number }

export interface PodInput {
  id: string;
  name: string;
  /** the size it was bought as (RunPod's name for it) */
  size?: string;
  /** its processor's name */
  cpu?: string;
  cores: number;
  memGb: number;
  diskGb?: number;
  gpus?: readonly GpuInput[];
  /** dollars an hour while it runs */
  perHour?: number;
  /** none said = running */
  state?: 'running' | 'stopped' | 'starting' | 'lost';
  /** what it is using right now, when measured */
  used?: { cores: number; memGb: number };
}

export interface VpsInput {
  name?: string;
  cpu?: string;
  cores: number;
  memGb: number;
  diskGb?: number;
  /** what the live apps on it are using right now, when measured */
  liveApps?: { cores: number; memGb: number };
  /** what the whole machine is using right now, when measured */
  used?: { cores: number; memGb: number };
}

export interface StepInput {
  id: string;
  build?: string;
  state: 'running' | 'queued';
  /** where it runs: a pod's id, or 'vps' */
  on?: string;
  /** it uses a graphics card */
  gpu?: boolean;
}

export interface SpendingInput {
  /** the most dollars an hour; null or none = no limit */
  perHour?: number | null;
  /** dollars left of the limit for this period, with the hours left of it */
  left?: number | null;
  hoursLeft?: number | null;
}

export interface AccountInput {
  id: string;
  name?: string;
  /** how many steps it carries at once inside its usage limit */
  atOnce: number;
  /** how much of its usage limit is left, 0 to 1; none said = all of it */
  left?: number;
}

/** A pod or size that can be bought. */
export interface OfferInput {
  id: string;
  name: string;
  cores: number;
  memGb: number;
  diskGb?: number;
  gpus?: readonly GpuInput[];
  perHour: number;
}

export type SlotSetting = { mode: 'automatic' } | { mode: 'own'; slots: number };

export interface PowerInput {
  /** where the slots are */
  slotsOn: 'runpod' | 'vps';
  pods?: readonly PodInput[];
  vps?: VpsInput | null;
  steps?: readonly StepInput[];
  spending?: SpendingInput | null;
  /** null or none = not known, so they do not limit; an empty list = no account, so nothing runs */
  accounts?: readonly AccountInput[] | null;
  history?: UsageHistory | null;
  /** none = automatic */
  setting?: SlotSetting | null;
  offers?: readonly OfferInput[];
}

/* ------------------------------------------------------------------ the numbers behind it */

/** What one build step is taken to use until enough steps have been measured. */
export const GUESS_STEP = Object.freeze({ cpuCores: 1, memGb: 3, seconds: 1200 });
/** The least a step is ever counted as, however little was measured. */
export const STEP_FLOOR = Object.freeze({ cpuCores: 0.25, memGb: 0.5, seconds: 60 });
/** Of the measured steps, the share the expected use covers: most steps use no more than this. */
export const CPU_SHARE = 0.75;
export const MEM_SHARE = 0.9;
/** What a pod keeps back for itself. */
export const POD_KEEPS = Object.freeze({ cores: 0.5, memGb: 1 });
/** What the VPS keeps back for the live apps on it, at the least; and how much over what they use now. */
export const VPS_KEEPS = Object.freeze({ cores: 2, memGb: 4, share: 0.25, over: 1.25 });

export type RunsOut = 'cpu' | 'memory' | 'spending' | 'accounts';

export const AUTOMATIC: SlotSetting = Object.freeze({ mode: 'automatic' });

/** Brett's own number as a setting, or null when it is not a whole number of 1 or more. There is no top. */
export function ownSlots(value: unknown): SlotSetting | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? { mode: 'own', slots: n } : null;
}

/* ------------------------------------------------------------------ output */

export interface Has { cores: number; memGb: number; gpuMemGb: number; gpus: number; diskGb: number }
export interface Use { cores: number; memGb: number }

export interface StepUse {
  cpuCores: number;
  memGb: number;
  seconds: number;
  /** true until enough steps were measured */
  guess: boolean;
  /** how many measurements it is from, and how many are enough */
  from: number;
  enough: number;
  says: string;
}

export interface PowerRow {
  id: string;
  kind: 'pod' | 'cpu' | 'gpu' | 'vps';
  /** the pod or VPS a CPU or GPU belongs to */
  of?: string;
  name: string;
  has: Has;
  /** a pod or the VPS: the build steps it carries at once */
  slots?: number;
  state?: string;
  perHour?: number;
  /** in plain English, what it is good for */
  goodFor: string;
}

export interface Totals { total: Has; used: Use; free: Use }

export interface Expected {
  running: number;
  queued: number;
  /** of them, the steps that use a GPU */
  gpu: number;
  /** what they would use all at once */
  cores: number;
  memGb: number;
  /** all of their work, in core-hours */
  coreHours: number;
  /** about how long until the queue is empty at the slot limit; null when nothing can run */
  minutes: number | null;
  says: string;
}

export interface PodSlots {
  id: string;
  name: string;
  /** what its power carries: this takes the place of a fixed number per pod */
  slots: number;
  cpu: number;
  memory: number;
  runsOut: 'cpu' | 'memory';
  /** the spending limit pays for it */
  paidFor: boolean;
  running: boolean;
}

export interface TooHigh {
  own: number;
  /** what the power carries */
  carries: number;
  short: number;
  /** the limit stays at `carries` (the VPS keeps the live apps' room) */
  held: boolean;
  needs: { cores: number; memGb: number; perHour: number | null; accountSteps: number; buy: { id: string; name: string; count: number; perHour: number } | null };
  says: string;
}

export interface SlotLimit {
  /** the limit in force */
  limit: number;
  mode: 'automatic' | 'own';
  /** what automatic gives */
  automatic: number;
  own: number | null;
  runsOutFirst: RunsOut;
  /** why, in one line */
  why: string;
  /** what each thing alone would carry; null = it does not limit */
  caps: { cpu: number; memory: number; power: number; spending: number | null; accounts: number | null };
  guess: boolean;
  tooHigh: TooHigh | null;
  /** running steps past the limit (a pod was lost, or the limit came down) */
  over: number;
}

export interface BuyOption {
  id: string;
  name: string;
  /** a size on offer, or another like a pod he has */
  from: 'offer' | 'pod';
  has: Has;
  perHour: number;
  /** how many more slots its power carries */
  slots: number;
  /** of them, how many the spending limit and the Claude accounts would let run today */
  usable: number;
  perSlotHour: number | null;
  says: string;
}

export interface PowerModel {
  slotsOn: 'runpod' | 'vps';
  step: StepUse;
  list: PowerRow[];
  power: { pods: Totals; vps: Totals | null; on: Totals; expected: Expected };
  slots: SlotLimit;
  pods: PodSlots[];
  vps: { slots: number; cpu: number; memory: number; runsOut: 'cpu' | 'memory'; keeps: Use } | null;
  /** says a GPU only counts for work that uses one; '' when there is no GPU */
  gpuNote: string;
  buying: BuyOption[];
}

/* ------------------------------------------------------------------ small things */

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const r1 = (n: number): number => Math.round(n * 10) / 10;
const r2 = (n: number): number => Math.round(n * 100) / 100;
const usd = (n: number): string => `$${n.toFixed(2)}`;
const many = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;
const sum = (list: readonly number[]): number => list.reduce((a, b) => a + b, 0);

/** The value most of a list stays under (`share` of it), the list sorted. */
function under(values: readonly number[], share: number): number {
  const v = [...values].sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.max(0, Math.ceil(share * v.length) - 1))]! : 0;
}

const hasOf = (m: { cores: number; memGb: number; diskGb?: number; gpus?: readonly GpuInput[] }): Has => ({
  cores: num(m.cores), memGb: num(m.memGb), gpuMemGb: sum((m.gpus ?? []).map((g) => num(g.memGb))), gpus: (m.gpus ?? []).length, diskGb: num(m.diskGb),
});
const addHas = (list: readonly Has[]): Has => ({
  cores: r1(sum(list.map((h) => h.cores))), memGb: r1(sum(list.map((h) => h.memGb))), gpuMemGb: r1(sum(list.map((h) => h.gpuMemGb))),
  gpus: sum(list.map((h) => h.gpus)), diskGb: r1(sum(list.map((h) => h.diskGb))),
});

/* ------------------------------------------------------------------ what one step is expected to use */

/** What one build step is expected to use, from what steps really used. A guess until enough were measured. */
export function expectedStep(history?: UsageHistory | null): StepUse {
  const ms: readonly Measurement[] = history?.measurements ?? [];
  const from = ms.length;
  const guess = from < ENOUGH_MEASUREMENTS;
  const measured = from
    ? { cpuCores: under(ms.map((m) => m.cpuCores), CPU_SHARE), memGb: under(ms.map((m) => m.memGb), MEM_SHARE), seconds: under(ms.map((m) => m.seconds), 0.5) }
    : null;
  // a guess never goes under what was measured so far: the few steps seen may be the heavy ones
  const use = guess
    ? { cpuCores: Math.max(GUESS_STEP.cpuCores, measured?.cpuCores ?? 0), memGb: Math.max(GUESS_STEP.memGb, measured?.memGb ?? 0), seconds: measured?.seconds ?? GUESS_STEP.seconds }
    : measured!;
  const cpuCores = r2(Math.max(STEP_FLOOR.cpuCores, use.cpuCores));
  const memGb = r2(Math.max(STEP_FLOOR.memGb, use.memGb));
  const seconds = Math.round(Math.max(STEP_FLOOR.seconds, use.seconds));
  const each = `about ${many(cpuCores, 'core')} and ${memGb} GB of memory for ${Math.max(1, Math.round(seconds / 60))} min`;
  return {
    cpuCores, memGb, seconds, guess, from, enough: ENOUGH_MEASUREMENTS,
    says: guess
      ? `A guess: a step is taken to use ${each}. ${from} of the ${ENOUGH_MEASUREMENTS} measured steps it needs so far.`
      : `A step uses ${each}, from the last ${many(from, 'measured step')}.`,
  };
}

/* ------------------------------------------------------------------ what a machine carries */

interface Carries { cpu: number; memory: number; slots: number; runsOut: 'cpu' | 'memory' }

function carries(cores: number, memGb: number, step: StepUse): Carries {
  const cpu = Math.max(0, Math.floor(cores / step.cpuCores + 1e-9));
  const memory = Math.max(0, Math.floor(memGb / step.memGb + 1e-9));
  return { cpu, memory, slots: Math.min(cpu, memory), runsOut: cpu <= memory ? 'cpu' : 'memory' };
}

const podCarries = (p: { cores: number; memGb: number }, step: StepUse): Carries => carries(num(p.cores) - POD_KEEPS.cores, num(p.memGb) - POD_KEEPS.memGb, step);

/** What the VPS keeps back: room for the live apps on it, always. */
export function vpsKeeps(v: VpsInput): Use {
  return {
    cores: r1(Math.min(num(v.cores), Math.max(VPS_KEEPS.cores, num(v.cores) * VPS_KEEPS.share, num(v.liveApps?.cores) * VPS_KEEPS.over))),
    memGb: r1(Math.min(num(v.memGb), Math.max(VPS_KEEPS.memGb, num(v.memGb) * VPS_KEEPS.share, num(v.liveApps?.memGb) * VPS_KEEPS.over))),
  };
}

const isRunning = (p: PodInput): boolean => (p.state ?? 'running') === 'running';

/* ------------------------------------------------------------------ plain English */

function gpuGoodFor(g: GpuInput): string {
  const size = num(g.memGb) >= 40 ? 'large AI models' : num(g.memGb) >= 16 ? 'mid-size AI models, speech and pictures' : 'small AI models and speech';
  return `Good for work that uses a graphics card: ${size}. Build steps do not use it, so it adds no slots.`;
}

function podGoodFor(p: PodInput, c: Carries): string {
  const gpus = (p.gpus ?? []).length;
  if (!isRunning(p)) return `Not running (${p.state}), so it carries nothing now. Running, it would carry ${many(c.slots, 'build step')} at once.`;
  const builds = c.slots > 0 ? `Carries ${many(c.slots, 'build step')} at once` : 'Too small to carry a build step';
  return gpus ? `${builds}, from its CPU and memory. Its ${many(gpus, 'GPU')} only ${gpus === 1 ? 'counts' : 'count'} for work that uses one.` : `${builds}. No GPU: good for builds, not for AI models.`;
}

/* ------------------------------------------------------------------ the model */

export function powerModel(input: PowerInput): PowerModel {
  const pods = [...(input.pods ?? [])];
  const vps = input.vps ?? null;
  const steps = [...(input.steps ?? [])];
  const step = expectedStep(input.history);
  const onPods = input.slotsOn === 'runpod';

  /* ---- the slots of each pod, from its power */
  const podC = new Map(pods.map((p) => [p.id, podCarries(p, step)]));
  const live = pods.filter(isRunning);

  /* ---- the spending limit: the pods it pays for, the cheapest for a slot first */
  const s = input.spending ?? null;
  const perHourLimits = [
    typeof s?.perHour === 'number' && s.perHour >= 0 ? s.perHour : null,
    typeof s?.left === 'number' && typeof s?.hoursLeft === 'number' && s.hoursLeft > 0 ? Math.max(0, s.left) / s.hoursLeft : null,
  ].filter((x): x is number => x !== null);
  const spendLimit = perHourLimits.length ? Math.min(...perHourLimits) : null;
  const paid = new Set<string>();
  if (spendLimit === null) for (const p of live) paid.add(p.id);
  else {
    const perSlot = (p: PodInput) => { const n = podC.get(p.id)!.slots; return n > 0 ? num(p.perHour) / n : Infinity; };
    let cost = 0;
    for (const p of [...live].sort((a, b) => perSlot(a) - perSlot(b) || num(a.perHour) - num(b.perHour) || a.id.localeCompare(b.id))) {
      if (podC.get(p.id)!.slots === 0 || cost + num(p.perHour) > spendLimit + 1e-9) continue;
      cost += num(p.perHour);
      paid.add(p.id);
    }
  }
  const podRows: PodSlots[] = pods.map((p) => {
    const c = podC.get(p.id)!;
    const running = isRunning(p);
    return { id: p.id, name: p.name, slots: running ? c.slots : 0, cpu: c.cpu, memory: c.memory, runsOut: c.runsOut, paidFor: running && paid.has(p.id), running };
  });

  /* ---- the VPS, worked out the same way, with room kept for the live apps */
  const keeps = vps ? vpsKeeps(vps) : null;
  const vpsC = vps && keeps ? carries(num(vps.cores) - keeps.cores, num(vps.memGb) - keeps.memGb, step) : null;

  /* ---- the Claude accounts */
  const accounts = input.accounts ?? null;
  const accountsCap = accounts ? sum(accounts.filter((a) => (a.left ?? 1) > 0).map((a) => Math.max(0, Math.floor(num(a.atOnce))))) : null;

  /* ---- the caps, and the smallest of them */
  const cpuCap = onPods ? sum(live.map((p) => podC.get(p.id)!.cpu)) : vpsC?.cpu ?? 0;
  const memCap = onPods ? sum(live.map((p) => podC.get(p.id)!.memory)) : vpsC?.memory ?? 0;
  const powerCap = onPods ? sum(live.map((p) => podC.get(p.id)!.slots)) : vpsC?.slots ?? 0;
  const spendCap = onPods && spendLimit !== null ? sum(live.filter((p) => paid.has(p.id)).map((p) => podC.get(p.id)!.slots)) : null;
  const automatic = Math.max(0, Math.min(powerCap, spendCap ?? Infinity, accountsCap ?? Infinity));

  const usableCores = onPods ? sum(live.map((p) => Math.max(0, num(p.cores) - POD_KEEPS.cores))) : vps && keeps ? Math.max(0, num(vps.cores) - keeps.cores) : 0;
  const usableMem = onPods ? sum(live.map((p) => Math.max(0, num(p.memGb) - POD_KEEPS.memGb))) : vps && keeps ? Math.max(0, num(vps.memGb) - keeps.memGb) : 0;
  const place = onPods ? (live.length === 1 ? 'The pod' : `The ${live.length} pods`) : 'The VPS';
  const kept = !onPods && keeps ? `, with ${r1(keeps.cores)} cores and ${r1(keeps.memGb)} GB kept for the live apps` : '';

  let runsOutFirst: RunsOut;
  let why: string;
  if (powerCap <= (spendCap ?? Infinity) && powerCap <= (accountsCap ?? Infinity)) {
    runsOutFirst = cpuCap <= memCap ? 'cpu' : 'memory';
    if (onPods && !live.length) why = pods.length ? 'No pod is running, so there is no CPU for a build step to run on.' : 'There are no pods, so there is no CPU for a build step to run on.';
    else if (!onPods && !vps) why = 'The VPS is not known, so there is no CPU to count for a build step.';
    else if (runsOutFirst === 'cpu') why = `CPU runs out first: ${place.toLowerCase()} ${live.length > 1 && onPods ? 'have' : 'has'} ${r1(usableCores)} cores for builds, enough for ${many(powerCap, 'step')} at about ${step.cpuCores} each${kept}.`;
    else why = `Memory runs out first: ${place.toLowerCase()} ${live.length > 1 && onPods ? 'have' : 'has'} ${r1(usableMem)} GB for builds, enough for ${many(powerCap, 'step')} at about ${step.memGb} GB each${kept}.`;
  } else if ((spendCap ?? Infinity) <= (accountsCap ?? Infinity)) {
    runsOutFirst = 'spending';
    why = `The spending limit runs out first: ${usd(spendLimit!)} an hour pays for ${paid.size} of the ${many(live.length, 'running pod')}, so ${many(spendCap!, 'slot')}; the power could carry ${powerCap}.`;
  } else {
    runsOutFirst = 'accounts';
    const n = accounts!.length;
    why = n
      ? `The Claude accounts' usage limits run out first: ${n === 1 ? 'the account carries' : `the ${n} accounts carry`} ${many(accountsCap!, 'step')} at once; the power could carry ${powerCap}.`
      : 'The Claude accounts\' usage limits run out first: there is no Claude account to run a step on.';
  }

  /* ---- what buying more would give */
  const offers: Array<OfferInput & { from: 'offer' | 'pod' }> = (input.offers ?? []).map((o) => ({ ...o, from: 'offer' as const }));
  const sizeKey = (m: { cores: number; memGb: number; gpus?: readonly GpuInput[]; perHour?: number }) => `${num(m.cores)}/${num(m.memGb)}/${(m.gpus ?? []).map((g) => `${g.name}:${num(g.memGb)}`).join('+')}/${num(m.perHour)}`;
  const seen = new Set(offers.map(sizeKey));
  for (const p of pods) {
    if (!num(p.perHour) || seen.has(sizeKey(p))) continue;
    seen.add(sizeKey(p));
    offers.push({ id: `like-${p.id}`, name: `Another like ${p.name}`, cores: p.cores, memGb: p.memGb, diskGb: p.diskGb, gpus: p.gpus, perHour: num(p.perHour), from: 'pod' });
  }
  const spentNow = sum(live.map((p) => num(p.perHour)));
  const baseSlots = onPods ? automatic : 0; // bought slots are pod slots: on the VPS side they only count once the switch is on RunPod
  const buying: BuyOption[] = offers.map((o) => {
    const c = podCarries(o, step);
    const moneyOk = spendLimit === null || spentNow + o.perHour <= spendLimit + 1e-9;
    const usable = Math.max(0, Math.min(c.slots, moneyOk ? Infinity : 0, accountsCap === null ? Infinity : accountsCap - baseSlots));
    const has = hasOf(o);
    const what = `${o.name} (${many(has.cores, 'core')}, ${has.memGb} GB${has.gpus ? `, ${many(has.gpus, 'GPU')}` : ''})`;
    let says = c.slots > 0 ? `${what}: ${many(c.slots, 'more slot')}, ${usd(o.perHour)} an hour.` : `${what}: too small to carry a build step, ${usd(o.perHour)} an hour.`;
    if (has.gpus) says += ' Its GPU adds no build slots; it only counts for work that uses one.';
    if (c.slots > 0 && usable < c.slots) {
      says += !moneyOk
        ? ` The spending limit (${usd(spendLimit!)} an hour) does not pay for it on top of what runs now.`
        : ` The Claude accounts would let ${usable} of them run.`;
    }
    return { id: o.id, name: o.name, from: o.from, has, perHour: o.perHour, slots: c.slots, usable, perSlotHour: c.slots > 0 ? r2(o.perHour / c.slots) : null, says };
  }).sort((a, b) => (a.slots ? a.perHour / a.slots : Infinity) - (b.slots ? b.perHour / b.slots : Infinity) || a.perHour - b.perHour || a.id.localeCompare(b.id));

  /* ---- Brett's own number in its place */
  const setting = input.setting ?? AUTOMATIC;
  const own = setting.mode === 'own' && Number.isInteger(setting.slots) && setting.slots >= 1 ? setting.slots : null;
  let limit = automatic;
  let tooHigh: TooHigh | null = null;
  if (own !== null) {
    limit = own;
    if (own > automatic) {
      const short = own - automatic;
      const shortPower = Math.max(0, own - powerCap);
      // the cheapest way to the missing slots: as many of one size as it takes
      const costOf = (b: BuyOption) => Math.ceil(shortPower / b.slots) * b.perHour;
      const best = buying.filter((b) => b.slots > 0).sort((a, b) => costOf(a) - costOf(b))[0] ?? null;
      const count = best && shortPower > 0 ? Math.ceil(shortPower / best.slots) : 0;
      const buy = best && count ? { id: best.id, name: best.name, count, perHour: r2(count * best.perHour) } : null;
      const perHour = onPods && spendLimit !== null && (own > (spendCap ?? Infinity) || (buy && spentNow + buy.perHour > spendLimit)) ? r2(spentNow + (buy?.perHour ?? 0)) : null;
      const accountSteps = accountsCap !== null ? Math.max(0, own - accountsCap) : 0;
      const held = !onPods && own > powerCap; // the VPS always leaves room for the live apps
      if (held) limit = Math.max(0, Math.min(powerCap, accountsCap ?? Infinity));
      const parts: string[] = [];
      if (shortPower > 0) {
        parts.push(`${many(shortPower, 'more slot')} need about ${many(r1(shortPower * step.cpuCores), 'more core')} and ${r1(shortPower * step.memGb)} GB more memory`
          + (onPods ? (buy ? ` (${buy.count} × ${buy.name}, ${usd(buy.perHour)} an hour)` : '') : ' than the VPS has free of its live apps; the RunPod side can carry more'));
      }
      if (perHour !== null) parts.push(`a spending limit of at least ${usd(perHour)} an hour`);
      if (accountSteps > 0) parts.push(`Claude accounts that carry ${many(accountSteps, 'more step')} at once`);
      tooHigh = {
        own, carries: automatic, short, held,
        needs: { cores: r1(shortPower * step.cpuCores), memGb: r1(shortPower * step.memGb), perHour, accountSteps, buy: onPods ? buy : null },
        says: `Your number, ${own}, is more than the power can carry (${automatic}). It would need: ${parts.join('; ')}.${held ? ` The limit stays at ${limit} so the live apps keep their room.` : ''}`,
      };
    }
  }

  /* ---- used now, free, and what the running and queued steps are expected to use */
  const running = steps.filter((x) => x.state === 'running');
  const queued = steps.filter((x) => x.state === 'queued');
  const useOf = (n: number): Use => ({ cores: r1(n * step.cpuCores), memGb: r1(n * step.memGb) });
  const totalsOf = (total: Has, used: Use): Totals => ({
    total, used: { cores: r1(Math.min(total.cores, used.cores)), memGb: r1(Math.min(total.memGb, used.memGb)) },
    free: { cores: r1(Math.max(0, total.cores - used.cores)), memGb: r1(Math.max(0, total.memGb - used.memGb)) },
  });
  const podUsed = (p: PodInput): Use => (p.used ? { cores: num(p.used.cores), memGb: num(p.used.memGb) } : useOf(running.filter((x) => x.on === p.id).length));
  const podsUsed = live.map(podUsed);
  const podTotals = totalsOf(addHas(live.map(hasOf)), { cores: sum(podsUsed.map((u) => u.cores)), memGb: sum(podsUsed.map((u) => u.memGb)) });
  let vpsTotals: Totals | null = null;
  if (vps) {
    const stepsThere = useOf(running.filter((x) => x.on === 'vps' || (!onPods && !x.on)).length);
    const used = vps.used ? { cores: num(vps.used.cores), memGb: num(vps.used.memGb) } : { cores: num(vps.liveApps?.cores) + stepsThere.cores, memGb: num(vps.liveApps?.memGb) + stepsThere.memGb };
    vpsTotals = totalsOf(hasOf(vps), used);
  }
  const none: Totals = totalsOf(addHas([]), { cores: 0, memGb: 0 });
  const all = useOf(steps.length);
  const minutes = !queued.length ? 0 : limit > 0 ? Math.ceil((queued.length * step.seconds) / limit / 60) : null;
  const gpuSteps = steps.filter((x) => x.gpu).length;
  const expected: Expected = {
    running: running.length, queued: queued.length, gpu: gpuSteps, cores: all.cores, memGb: all.memGb,
    coreHours: r1((steps.length * step.cpuCores * step.seconds) / 3600), minutes,
    says: !steps.length
      ? 'Nothing is running or queued.'
      : `${many(running.length, 'running step')} and ${queued.length} queued are expected to use about ${many(all.cores, 'core')} and ${all.memGb} GB at once`
        + (minutes === null ? '; nothing can run until there is a slot.' : queued.length ? `; the queue clears in about ${minutes} min at ${many(limit, 'slot')}.` : '.')
        + (step.guess ? ' This is a guess until more steps have been measured.' : ''),
  };

  /* ---- the list: every pod, every GPU and every CPU, and the VPS next to them */
  const list: PowerRow[] = [];
  for (const p of pods) {
    const c = podC.get(p.id)!;
    const has = hasOf(p);
    list.push({ id: p.id, kind: 'pod', name: p.name, has, slots: isRunning(p) ? c.slots : 0, state: p.state ?? 'running', ...(num(p.perHour) ? { perHour: num(p.perHour) } : {}), goodFor: podGoodFor(p, c) });
    list.push({
      id: `${p.id}-cpu`, kind: 'cpu', of: p.id, name: p.cpu || `${many(has.cores, 'core')}`, has: { ...has, gpuMemGb: 0, gpus: 0, diskGb: 0 },
      goodFor: `Runs build steps: its ${many(has.cores, 'core')} carry ${c.cpu} at once, its ${has.memGb} GB of memory ${c.memory}.`,
    });
    (p.gpus ?? []).forEach((g, i) => list.push({
      id: `${p.id}-gpu-${i + 1}`, kind: 'gpu', of: p.id, name: g.name, has: { cores: 0, memGb: 0, gpuMemGb: num(g.memGb), gpus: 1, diskGb: 0 }, goodFor: gpuGoodFor(g),
    }));
  }
  if (vps && keeps && vpsC) {
    const has = hasOf(vps);
    list.push({
      id: 'vps', kind: 'vps', name: vps.name || 'VPS', has, slots: vpsC.slots, state: 'running',
      goodFor: `Runs the live apps, and ${many(vpsC.slots, 'build step')} at once beside them: ${r1(keeps.cores)} cores and ${r1(keeps.memGb)} GB are always kept for the apps. No GPU.`,
    });
    list.push({
      id: 'vps-cpu', kind: 'cpu', of: 'vps', name: vps.cpu || `${many(has.cores, 'core')}`, has: { ...has, gpuMemGb: 0, gpus: 0, diskGb: 0 },
      goodFor: `Runs the live apps and build steps: after the apps' room its cores carry ${vpsC.cpu} steps at once, its memory ${vpsC.memory}.`,
    });
  }

  const gpus = sum(pods.map((p) => (p.gpus ?? []).length));
  const gpuNote = gpus
    ? `Builds need CPU and memory. A GPU only counts for work that uses one: the ${many(gpus, 'GPU')} here ${gpus === 1 ? 'adds' : 'add'} no build slots${gpuSteps ? `; ${many(gpuSteps, 'step')} in the list ${gpuSteps === 1 ? 'uses' : 'use'} one` : ''}.`
    : '';

  return {
    slotsOn: input.slotsOn, step, list,
    power: { pods: podTotals, vps: vpsTotals, on: onPods ? podTotals : vpsTotals ?? none, expected },
    slots: {
      limit, mode: own !== null ? 'own' : 'automatic', automatic, own, runsOutFirst, why,
      caps: { cpu: cpuCap, memory: memCap, power: powerCap, spending: spendCap, accounts: accountsCap },
      guess: step.guess, tooHigh, over: Math.max(0, running.length - limit),
    },
    pods: podRows,
    vps: vps && keeps && vpsC ? { slots: vpsC.slots, cpu: vpsC.cpu, memory: vpsC.memory, runsOut: vpsC.runsOut, keeps } : null,
    gpuNote, buying,
  };
}
