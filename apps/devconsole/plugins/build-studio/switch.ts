/**
 * The switch: RunPod slots or VPS slots (build-studio-slots-switch@1). The engine side: what is on, what a step gets,
 * and the state the screens show. The screens and the voice command read and change it through this.
 *
 *   const sw = createSwitch({ store, pods: () => pool, podPrice, notify, running: () => dispatch.running(), slots: () => limiter.last() });
 *   const pool = createBuildPods({ …, allowed: sw.allowed });                    // turning RunPod on is the pods' yes
 *   const dispatch = createDispatch({ …, pods: pool, placement: sw.place, noPod: sw.noPod, onPod: sw.onPod });
 *   await sw.set({ where: 'runpod' }, 'brett');                                  // or { fallbackToVps }, { mostPerDay }
 *   await sw.state();                                                             // for the screens
 *
 * What it keeps to:
 *   - One setting, kept by the store (`store.ts`, the state row `slots-switch` on axHub): VPS is how it starts out,
 *     "use the VPS when RunPod is down" is off to begin with, and the most per day is not set.
 *   - Changing it never ends a running step. The dispatch asks `place` once, when a step starts; steps that run
 *     finish where they are, and steps started after the change go to the other side.
 *   - Turning RunPod on is the yes for its build pods to start, within the most-per-day limit: `allowed` is what the
 *     pool asks before it starts a pod. No limit set = no yes: the steps wait and the reason says to set it.
 *   - The most per day: what build pods cost since the day began (UTC; the pool's "spent so far" against where the
 *     day began). When it is reached new steps wait, no pod is started, and the phone gets one notice for that day.
 *     Steps that run finish; their pods stop by themselves when they have nothing to do.
 *   - RunPod with no key, no credit or not answering: it says so and the steps wait. They go over to the VPS only
 *     when "use the VPS when RunPod is down" is on; every new step still asks RunPod first, so it is back on RunPod
 *     as soon as RunPod is.
 *
 *   - How many slots, and so how many build pods: the slot limit's number when it is handed in (`slots`, the last
 *     one worked out from the power; on RunPod it has no fixed top), else the step slots set by hand.
 *
 * Nothing is kept here but what is in memory for one run of the console (the last refusal, for the reason line):
 * no file, no browser storage. The switch, the day's spending and "the phone was told" are rows of the store.
 */
import { DEFAULT_CPU, slotsOnPod, type Allowed, type BuildPodInput, type PodSpec, type PoolView, type RunpodDoor, type StartLeave } from './build-pods';
import type { NoPod, NoPodAnswer, Place, PodStepRunner, StepJob, Where } from './dispatch';
import {
  EMERGENCY_SLOTS, RUNPOD_DOWN, slotsSide, SLOTS, SLOTS_SIDES, SLOTS_SIDE_LABEL, SLOTS_SIDE_SAID, SLOTS_SWITCH_SCHEMA, slotsDayLeft, slotsDayOf, usdSaid,
  type SlotsDay, type SlotsSide, type SlotsSwitch, type SlotsSwitchChange,
} from './model';
import { CONTRACT } from './contract';

/** What the switch needs of the store (`BuildStudioStore` fits). */
export interface SwitchStore {
  slotsSwitch(): Promise<SlotsSwitch>;
  setSlotsSwitch(patch: Record<string, unknown>, by?: string, why?: string): Promise<{ switch: SlotsSwitch; changes: SlotsSwitchChange[] }>;
  slotsDay(day: string): Promise<SlotsDay>;
  slotsDayUpdate(day: string, total: number | null, o?: { noticed?: boolean }): Promise<{ day: SlotsDay; first: boolean }>;
  knobs(): Promise<Record<string, number>>;
}

/** What it needs of the pool of build pods: its view (how many, the price, the cost so far, what is wrong). */
export interface SwitchPods { view(): Promise<PoolView> }

/** The notice for the phone when the day's limit is reached. `key` is the same all day, so it is told once. */
export interface SwitchNotice { kind: 'note'; key: string; title: string; body: string }

export interface SwitchOptions {
  store: SwitchStore;
  /** the pool, or a way to it (the pool is made with this switch's `allowed`, so it comes after) */
  pods?: SwitchPods | (() => SwitchPods | null | undefined);
  /** what one build pod costs an hour (RunPod's price list); not given = what the running pods cost, else not known */
  podPrice?: () => Promise<number | null> | number | null;
  /** the console's notice to the phone (Phone Connect's `tell`); an answer with `ok: false`, or a throw, is not told */
  notify?: (n: SwitchNotice) => Promise<unknown> | unknown;
  /** the steps running now and where (the dispatch's `running`) */
  running?: () => Array<{ id: string; where: Where }>;
  /**
   * the slot limit as it was last worked out (`slotlimit.ts` → `last()`: never worked out from in here, the limit
   * itself asks this switch): its number, the side it is for, and what one step is taken to use. Not given, none
   * yet, or for the other side = the step slots set by hand
   */
  slots?: () => { limit: number; on?: string; step?: { cpuCores: number; memGb: number } } | null | undefined;
  now?: () => number;
  log?: (line: string) => void;
}

/** Why new steps wait. */
export type WaitCode = 'no_day_limit' | 'day_limit' | 'no_key' | 'wrong_key' | 'no_credit' | 'not_answering' | 'over_limit' | 'no_limit' | 'no_price' | 'full' | 'failed';

export interface SideState {
  id: SlotsSide;
  label: string;
  said: string;
  help: string;
  on: boolean;
  /** how many step slots it gives */
  slots: number;
  /** build pods those slots need (0 on the VPS) */
  pods: number;
  /** USD an hour while building with every slot in use; null = RunPod's price is not known yet */
  perHour: number | null;
  perHourSaid: string;
}

export interface SwitchState {
  $axf: string;
  where: SlotsSide;
  /** the side as a word: VPS | RunPod */
  said: string;
  label: string;
  fallbackToVps: boolean;
  fallbackLabel: string;
  mostPerDay: number;
  by: string;
  at: string;
  sides: SideState[];
  /** of the side that is on */
  slots: number;
  pods: number;
  perHour: number | null;
  /** what the build pods cost an hour right now (0 with none running) */
  perHourNow: number;
  today: { day: string; spent: number; limit: number; set: boolean; left: number; reached: boolean; noticed: boolean };
  /** new steps wait */
  waiting: boolean;
  code: WaitCode | '';
  /** the reason when it waits, or why steps run on the VPS with RunPod on */
  why: string;
  /** RunPod is on but down, and new steps run on the VPS for now */
  usingVps: boolean;
  /** steps running now, by where */
  running: { vps: number; runpod: number };
  /** one plain line */
  line: string;
  /** the RunPod check, when the switch has one (`withCheck`): RunPod only stays on when it passed */
  check?: CheckView;
}

export interface SlotsSwitchEngine {
  get(): Promise<SlotsSwitch>;
  /** Change it. Never ends a running step. With the RunPod check (`withCheck`), turning RunPod on goes through it. */
  set(patch: { where?: unknown; fallbackToVps?: unknown; mostPerDay?: unknown }, by?: string, why?: string): Promise<{ switch: SlotsSwitch; changes: SlotsSwitchChange[]; changed: boolean; said: string; check?: CheckView }>;
  /** Where a step that starts now goes, or that it waits and why: the dispatch's `placement`. */
  place(job?: StepJob): Promise<Place>;
  /** A step placed on RunPod got no build pod: over to the VPS, or wait: the dispatch's `noPod`. */
  noPod(job: StepJob | null, why: NoPod): Promise<NoPodAnswer>;
  /** A step got its slot on a build pod: the dispatch's `onPod`. */
  onPod(job?: StepJob): void;
  /** May a build pod start: the pool's `allowed`. */
  allowed: Allowed;
  state(): Promise<SwitchState>;
  /** the RunPod check in it (`withCheck`); none = a switch made without one (the tests of the switch alone) */
  check?: RunpodCheck;
}

const SW = CONTRACT.slotsSwitch;
const SIDE = (id: SlotsSide) => SW.sides.find((x) => x.id === id)!;
const RETRY_NOTICE_MS = 10 * 60_000;
/** A refusal that is not RunPod being down is shown as the reason this long after the last step that met it. */
const REFUSAL_SHOWN_MS = 10 * 60_000;

const DOWN_SAID: Record<string, string> = {
  no_key: 'RunPod has no key yet. Put it in on the RunPod app\'s Connect screen.',
  wrong_key: 'RunPod did not take the key. Put a new one in on the RunPod app\'s Connect screen.',
  no_credit: 'RunPod has no credit left. Add credit on RunPod.',
  not_answering: 'RunPod is not answering.',
};
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const perHourSaid = (n: number | null): string => (n === null ? 'price not known yet' : n === 0 ? 'nothing extra an hour' : `about $${n.toFixed(n < 1 ? 3 : 2)} an hour while building`);
const s = (n: number) => (n === 1 ? '' : 's');

export function createSwitch(o: SwitchOptions): SlotsSwitchEngine {
  const now = o.now ?? (() => Date.now());
  const log = (line: string) => { try { o.log?.(line); } catch { /* a log never stops the switch */ } };
  const pool = (): SwitchPods | null => (typeof o.pods === 'function' ? o.pods() ?? null : o.pods ?? null);
  /** the last time a step placed on RunPod got no pod; forgotten when one gets a pod */
  let refusal: { code: string; message: string; at: number; went: NoPodAnswer } | null = null;
  /** the day whose notice is being told, and when it was last tried without luck */
  const telling = new Map<string, Promise<boolean>>();
  const tried = new Map<string, number>();

  /** How many step slots the side has, and how many one build pod holds: the slot limit's when it is for that side. */
  const slotsFor = async (side: SlotsSide): Promise<{ slots: number; perPod: number }> => {
    let l: ReturnType<NonNullable<SwitchOptions['slots']>> = null;
    try { l = o.slots?.() ?? null; } catch { l = null; }
    const mine = l && (l.on ?? side) === side && Number.isFinite(l.limit) && l.limit >= 0 ? l : null;
    const slots = mine ? Math.floor(mine.limit) : (await o.store.knobs()).stepSlots ?? SLOTS;
    return { slots, perPod: Math.max(1, slotsOnPod(null, mine?.step ?? null)) };
  };

  const view = async (): Promise<PoolView | null> => {
    const p = pool();
    if (!p) return null;
    try { return await p.view(); } catch { return null; }
  };

  /** The day's spending, brought up to what the pool says now. */
  const today = async (v: PoolView | null, sw: SlotsSwitch): Promise<SlotsDay> => {
    const day = slotsDayOf(now());
    // with VPS slots on and never a cent spent on build pods there is nothing to keep of the day
    if (!v || (sw.where !== 'runpod' && !(v.spent > 0))) return o.store.slotsDay(day);
    return (await o.store.slotsDayUpdate(day, v.spent)).day;
  };

  /** Tell the phone the day's limit is reached: once a day, whoever asks and however many steps wait. */
  const tellReached = (sw: SlotsSwitch, d: SlotsDay): Promise<boolean> => {
    if (d.noticed) return Promise.resolve(false);
    const going = telling.get(d.day);
    if (going) return going;
    if (now() - (tried.get(d.day) ?? -Infinity) < RETRY_NOTICE_MS) return Promise.resolve(false);
    const mine = (async () => {
      const n: SwitchNotice = {
        kind: 'note', key: `build-studio:slots-day-limit:${d.day}`,
        title: `RunPod's limit for today is reached: ${usdSaid(sw.mostPerDay)}`,
        body: `Build pods cost ${usdSaid(Math.round(d.spent * 100) / 100)} today and the most per day is ${usdSaid(sw.mostPerDay)}. New steps wait; the ones running finish. Raise the limit or switch to VPS slots in Build Studio, or they start again tomorrow (UTC).`,
      };
      try {
        const r = o.notify ? await o.notify(n) : { ok: false };
        if (isObj(r) && r.ok === false) throw new Error('not told');
        await o.store.slotsDayUpdate(d.day, null, { noticed: true });
        log(`switch: the phone was told the most-per-day limit is reached (${d.day})`);
        return true;
      } catch {
        tried.set(d.day, now());   // tried again in a while; the key is the same, so it is never told twice
        return false;
      } finally { telling.delete(d.day); }
    })();
    telling.set(d.day, mine);
    return mine;
  };

  const noLimit = (): Place => ({ where: 'runpod', wait: true, code: 'no_day_limit', why: 'RunPod slots are on, but no most-per-day limit is set. Set the most per day and the steps start.' });
  const reachedSaid = (sw: SlotsSwitch, d: SlotsDay) => `RunPod's most-per-day limit is reached (${usdSaid(Math.round(d.spent * 100) / 100)} of ${usdSaid(sw.mostPerDay)} today). New steps wait until tomorrow (UTC), a higher limit, or VPS slots.`;

  const place: SlotsSwitchEngine['place'] = async () => {
    const sw = await o.store.slotsSwitch();
    if (sw.where !== 'runpod') return { where: 'vps' };
    if (!(sw.mostPerDay > 0)) return noLimit();
    const d = await today(await view(), sw);
    if (slotsDayLeft(sw, d).reached) {
      await tellReached(sw, d);
      return { where: 'runpod', wait: true, code: 'day_limit', why: reachedSaid(sw, d) };
    }
    return { where: 'runpod' };
  };

  const noPod: SlotsSwitchEngine['noPod'] = async (_job, why) => {
    const sw = await o.store.slotsSwitch();
    const code = String(why?.code ?? 'failed');
    const went: NoPodAnswer = sw.where === 'runpod' && sw.fallbackToVps && RUNPOD_DOWN.includes(code) ? 'vps' : 'wait';
    refusal = { code, message: String(why?.message ?? '').slice(0, 600), at: now(), went };
    log(`switch: no build pod (${code}); the step ${went === 'vps' ? 'runs on the VPS' : 'waits'}`);
    return went;
  };

  const allowed: Allowed = async (): Promise<StartLeave> => {
    const sw = await o.store.slotsSwitch();
    if (sw.where !== 'runpod') return { yes: false, why: 'VPS slots are on.' };
    if (!(sw.mostPerDay > 0)) return { yes: false, why: 'No most-per-day limit is set.' };
    // what is kept of the day, not the pool's view: the pool asks this from inside its own view
    const d = await o.store.slotsDay(slotsDayOf(now()));
    if (slotsDayLeft(sw, d).reached) return { yes: false, why: `The most-per-day limit is reached (${usdSaid(sw.mostPerDay)}).` };
    const { slots, perPod } = await slotsFor('runpod');
    return { yes: true, mostPods: Math.max(1, Math.ceil((slots + EMERGENCY_SLOTS) / perPod)) };
  };

  const state: SlotsSwitchEngine['state'] = async () => {
    const sw = await o.store.slotsSwitch();
    const v = await view();
    const d = await today(v, sw);
    const left = slotsDayLeft(sw, d);
    const bySide = { vps: await slotsFor('vps'), runpod: await slotsFor('runpod') };
    const { slots } = bySide[sw.where];
    const pods = Math.ceil(bySide.runpod.slots / bySide.runpod.perPod);
    let price: number | null = null;
    try { price = o.podPrice ? await o.podPrice() : null; } catch { price = null; }
    if (!(typeof price === 'number' && price > 0)) price = v ? v.list.reduce((m, p) => Math.max(m, p.perHour), 0) || null : null;
    const perHourOf: Record<SlotsSide, number | null> = { vps: 0, runpod: price === null ? null : Math.round(pods * price * 10_000) / 10_000 };
    const sides: SideState[] = SLOTS_SIDES.map((id) => ({
      id, label: SLOTS_SIDE_LABEL[id], said: SLOTS_SIDE_SAID[id], help: SIDE(id).help, on: sw.where === id,
      slots: bySide[id].slots, pods: id === 'runpod' ? pods : 0, perHour: perHourOf[id], perHourSaid: perHourSaid(perHourOf[id]),
    }));
    const on = sides.find((x) => x.on)!;

    let code: WaitCode | '' = '';
    let why = '';
    let usingVps = false;
    if (sw.where === 'runpod') {
      const fresh = refusal && now() - refusal.at < REFUSAL_SHOWN_MS ? refusal : null;
      const down = v?.trouble && RUNPOD_DOWN.includes(v.trouble.code) ? v.trouble.code : fresh && RUNPOD_DOWN.includes(fresh.code) ? fresh.code : '';
      if (!left.set) { code = 'no_day_limit'; why = noLimit().why!; }
      else if (left.reached) { code = 'day_limit'; why = reachedSaid(sw, d); }
      else if (down) {
        code = down as WaitCode;
        usingVps = sw.fallbackToVps;
        why = `${DOWN_SAID[down]} ${usingVps ? 'New steps run on the VPS until RunPod is back.' : `New steps wait. "${SW.fallbackToVps.label}" is off.`}`;
      } else if (fresh && fresh.went === 'wait') { code = (fresh.code as WaitCode) || 'failed'; why = fresh.message || 'No build pod could be started. New steps wait.'; }
    }
    const waiting = !!code && !usingVps;

    const run = { vps: 0, runpod: 0 };
    try { for (const r of o.running?.() ?? []) run[r.where === 'runpod' ? 'runpod' : 'vps'] += 1; } catch { /* the count is left at none */ }
    const other: SlotsSide = sw.where === 'runpod' ? 'vps' : 'runpod';
    const still = run[other] && !usingVps ? ` ${run[other]} step${s(run[other])} still finish${run[other] === 1 ? 'es' : ''} on ${SLOTS_SIDE_SAID[other]}.` : '';
    const spentSaid = sw.where === 'runpod' && left.set ? ` ${usdSaid(Math.round(d.spent * 100) / 100)} of ${usdSaid(sw.mostPerDay)} spent today.` : '';
    const head = sw.where === 'runpod'
      ? `RunPod slots are on: ${slots} slot${s(slots)} on ${pods} build pod${s(pods)}, ${on.perHourSaid}.`
      : `VPS slots are on: ${slots} slot${s(slots)}, ${on.perHourSaid}.`;
    const line = `${waiting ? `RunPod slots are on, and new steps wait: ${why}` : usingVps ? `RunPod slots are on, but ${why}` : `${head}${spentSaid}`}${still}`;

    return {
      $axf: SLOTS_SWITCH_SCHEMA, where: sw.where, said: SLOTS_SIDE_SAID[sw.where], label: SLOTS_SIDE_LABEL[sw.where],
      fallbackToVps: sw.fallbackToVps, fallbackLabel: SW.fallbackToVps.label, mostPerDay: sw.mostPerDay, by: sw.by, at: sw.at,
      sides, slots: on.slots, pods: on.pods, perHour: on.perHour, perHourNow: v?.perHour ?? 0,
      today: { day: d.day, spent: d.spent, limit: left.limit, set: left.set, left: left.left, reached: left.reached, noticed: d.noticed },
      waiting, code, why, usingVps, running: run, line,
    };
  };

  const set: SlotsSwitchEngine['set'] = async (patch, by = '', why = '') => {
    const out = await o.store.setSlotsSwitch(patch as Record<string, unknown>, by, why);
    const sw = out.switch;
    const said: string[] = [];
    for (const c of out.changes) {
      if (c.key === 'where') {
        refusal = null;
        said.push(`${SLOTS_SIDE_LABEL[sw.where]} are on. Steps that are running finish where they are; new steps go to ${SLOTS_SIDE_SAID[sw.where]}.`);
        if (sw.where === 'runpod' && !(sw.mostPerDay > 0)) said.push('No most-per-day limit is set yet, so new steps wait until you set one.');
      } else if (c.key === 'fallbackToVps') {
        said.push(sw.fallbackToVps ? `"${SW.fallbackToVps.label}" is on: with RunPod down, new steps run on the VPS.` : `"${SW.fallbackToVps.label}" is off: with RunPod down, new steps wait.`);
      } else said.push(sw.mostPerDay > 0 ? `Most per day: ${usdSaid(sw.mostPerDay)}.` : 'The most per day is not set: RunPod slots wait until it is.');
    }
    if (!out.changes.length) said.push('Nothing changed: it was already so.');
    else log(`switch: ${out.changes.map((c) => `${c.key} ${String(c.from)} -> ${String(c.to)}`).join(', ')}${by ? ` by ${by}` : ''}`);
    return { switch: sw, changes: out.changes, changed: out.changes.length > 0, said: said.join(' ') };
  };

  return Object.freeze({ get: () => o.store.slotsSwitch(), set, place, noPod, onPod: () => { refusal = null; }, allowed, state });
}

/* ================================================================== the RunPod check (build-studio-runpod-check@1)
 *
 * Turning RunPod on first runs one real step on a real pod, and RunPod only stays on if it worked:
 *
 *   const check = createRunpodCheck({ store: rowOf(table), door, runner, spec, image, keyNow, sw, fetch });
 *   const sw2 = withCheck(sw, check);            // the switch the screens and the commands use
 *   await sw2.set({ where: 'runpod' }, 'brett');  // the first time (and after the key or the image changed): the check
 *   check.lend(keys, repo);                       // the pipeline's next step brings the Claude and GitHub keys
 *
 * The parts, each shown as it goes in plain words: the keys from the pipeline's next step, one small build pod
 * (with its price), its runner answering (the image was pulled and started), one tiny step of Claude Code on it, its
 * branch back on GitHub, that branch deleted, the pod stopped and seen stopped. Passed = RunPod is on, with when it
 * was checked. Failed = it stays on the VPS and says which part failed and what to do. The check pod is always
 * stopped, after a failure too.
 *
 * Before anything starts it needs both a RunPod key (none = it says so with a button to RunPod's settings; it never
 * opens anything by itself) and a most-per-day limit (none = it asks for the number right there). Turning the switch
 * on is the yes for the check pod, within the day's limit.
 *
 * It runs again only after the image changed (Build Studio's `pods.image` setting) or the key changed (RunPod said
 * "no key" or "wrong key" and later takes one again), never otherwise.
 *
 * Kept: one row on axHub (the plugin's `runpod-check` table): the state, the parts, the pod, the price, when it last
 * passed and with which image. Never a key: the keys a step brings are used by the check pod's one step and dropped.
 */

export const RUNPOD_CHECK_SCHEMA = 'build-studio-runpod-check@1';
/** The command that opens RunPod's settings (the RunPod app's `OPEN_SETTINGS_COMMAND`), and its button. */
export const RUNPOD_SETTINGS_COMMAND = 'runpod.connect.show';
export const RUNPOD_SETTINGS_LABEL = 'Open RunPod settings';
/** The check pod: the build pods' own CPU type at its smallest size (2 vCPU), one slot. */
export const CHECK_CPU = Object.freeze({ id: DEFAULT_CPU.id, vcpuCount: 2 });
/** How long the check waits for the pipeline's next step to bring the keys. */
export const CHECK_KEYS_WAIT_MS = 30 * 60_000;
/** How long the pod may take until its runner answers, the step may run, and the pod may take to stop. */
export const CHECK_READY_MS = 10 * 60_000;
export const CHECK_STEP_MS = 12 * 60_000;
export const CHECK_STOP_LOOKS = 8;
export const CHECK_POLL_MS = 5_000;
/** The most the check may cost, in hours of the pod: it is started only when that much of the day's limit is left. */
export const CHECK_MOST_HOURS = (CHECK_READY_MS + CHECK_STEP_MS + CHECK_STOP_LOOKS * CHECK_POLL_MS) / 3_600_000;
const CHECK_KEYS = ['CLAUDE_CODE_OAUTH_TOKEN', 'GITHUB_TOKEN'] as const;
const KEY_LOOK_MS = 30_000;

export type CheckPartId = 'keys' | 'pod' | 'runner' | 'step' | 'branch' | 'delete' | 'stop';
export type CheckPartState = 'todo' | 'running' | 'passed' | 'failed' | 'skipped';
export type CheckState = 'none' | 'needs' | 'waiting' | 'running' | 'passed' | 'failed';
export type CheckReason = 'first' | 'key' | 'image' | 'asked';

/** The parts of the check, in order, in plain words. */
export const CHECK_PARTS: ReadonlyArray<{ id: CheckPartId; label: string }> = Object.freeze([
  { id: 'keys', label: 'Claude and GitHub keys from the pipeline\'s next step' },
  { id: 'pod', label: 'Start one small build pod' },
  { id: 'runner', label: 'The pod\'s runner answers (its image was pulled and started)' },
  { id: 'step', label: 'Claude Code runs one tiny step on it' },
  { id: 'branch', label: 'The step\'s branch is back on GitHub' },
  { id: 'delete', label: 'That branch is deleted again' },
  { id: 'stop', label: 'The pod is stopped, and says it stopped' },
]);
export const CHECK_PART_SAID: Record<CheckPartState, string> = Object.freeze({ todo: 'To do', running: 'Running', passed: 'Passed', failed: 'Failed', skipped: 'Skipped' });
export const CHECK_STATE_SAID: Record<CheckState, string> = Object.freeze({ none: 'Not checked yet', needs: 'Needs a key or a limit', waiting: 'Waiting for the keys', running: 'Checking', passed: 'Passed', failed: 'Failed' });
const REASON_SAID: Record<CheckReason, string> = { first: 'RunPod is turned on for the first time', key: 'the RunPod key changed', image: 'the build pod image changed', asked: 'you asked for it' };

export interface CheckPart { id: CheckPartId; label: string; state: CheckPartState; said: string; at: string }

/** The check's one row, as it is kept. Never a key. */
export interface CheckRow {
  $axf: string;
  state: CheckState;
  reason: CheckReason | '';
  /** RunPod is turned on when it passes (the switch was turned on, or it was on when the key or image changed) */
  resume: boolean;
  by: string;
  wantedAt: string;
  /** the image being checked, and the one the last passed check had */
  image: string;
  passedImage: string;
  passedAt: string;
  /** RunPod said "no key" or "wrong key" since the last pass: a key taken again is a new key */
  keyGap: boolean;
  needs: { key: boolean; limit: boolean; keyCode: string };
  parts: CheckPart[];
  pod: { id: string; name: string; perHour: number } | null;
  perHour: number | null;
  cost: number;
  startedAt: string;
  endedAt: string;
  failedPart: CheckPartId | '';
  todo: string;
}

/** The check as the screens, the commands and voice show it. */
export interface CheckView {
  $axf: string;
  state: CheckState;
  stateSaid: string;
  /** a short title and one plain line */
  title: string;
  said: string;
  reason: string;
  parts: Array<CheckPart & { stateSaid: string }>;
  perHour: number | null;
  priceSaid: string;
  cost: number;
  costSaid: string;
  passedAt: string;
  /** "Last checked …" when it passed */
  lastChecked: string;
  failedPart: CheckPartId | '';
  todo: string;
  needs: { key: boolean; limit: boolean };
  /** the button to RunPod's settings when there is no key (shown, never pressed by itself) */
  action: { command: string; label: string } | null;
}

/** The row the check is kept in (a row of the plugin's `runpod-check` table on axHub). */
export interface CheckStore { get(): Promise<unknown>; put(row: CheckRow): Promise<void> }

export interface RunpodCheckOptions {
  store: CheckStore;
  /** the RunPod app's guarded door (the same one the pool uses) */
  door: RunpodDoor | (() => RunpodDoor | null | undefined);
  /** the build pods' runner (the same one the dispatch uses) */
  runner: PodStepRunner | (() => PodStepRunner | null | undefined);
  /** what a build pod starts from: the image of its one setting, the runner's key, the registry sign-in */
  spec(): Promise<PodSpec>;
  /** the image setting as it is now (what "the image changed" is measured against) */
  image(): Promise<string>;
  /** the switch it belongs to (not wrapped): its setting and its state */
  sw: () => SlotsSwitchEngine;
  /** GitHub's API (the branch read and deleted with the step's own GitHub key) */
  fetch?: (url: string, init?: any) => Promise<any>;
  /** a phone notice when it passed or failed (Phone Connect's `tell`); optional */
  notify?: (n: SwitchNotice) => Promise<unknown> | unknown;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
  pollMs?: number;
}

export interface RunpodCheck {
  /** The switch was turned on: check first when it must (else turn it on at once). */
  turnOn(by?: string): Promise<{ started: boolean; on: boolean; said: string; view: CheckView; refused?: string }>;
  /** "check runpod": the same check, asked for. Keys given = it starts at once. */
  ask(by?: string, keys?: Record<string, unknown> | null, repo?: unknown): Promise<{ started: boolean; said: string; view: CheckView; refused?: string }>;
  /** The switch was turned back to the VPS: a check that waits is dropped, one running does not turn RunPod on. */
  cancel(): Promise<void>;
  /** A step the pipeline sends brings its keys: a copy is lent to the check when it waits for them. */
  lend(keys: unknown, repo: unknown): boolean;
  /** Does the check wait for the keys of the pipeline's next step. */
  wantsKeys(): Promise<boolean>;
  /** Look whether the key or the image changed (RunPod on: it is checked again), and whether waiting ran out. */
  watch(st?: SwitchState): Promise<void>;
  view(): Promise<CheckView>;
  /** (tests) resolves when a check that runs is over */
  settled(): Promise<void>;
}

const iso = (ms: number) => new Date(ms).toISOString();
const money = (n: number) => Math.round(n * 10_000) / 10_000;
const cents = (n: number) => (n > 0 && n < 0.01 ? 'less than $0.01' : usdSaid(Math.round(n * 100) / 100));
const priceSaid = (n: number | null) => (n === null ? 'price not known yet' : `about $${n.toFixed(n < 1 ? 3 : 2)} an hour`);
const mins = (ms: number) => `${Math.round(ms / 60_000)} minutes`;

function freshParts(): CheckPart[] { return CHECK_PARTS.map((p) => ({ id: p.id, label: p.label, state: 'todo', said: '', at: '' })); }

function emptyRow(): CheckRow {
  return {
    $axf: RUNPOD_CHECK_SCHEMA, state: 'none', reason: '', resume: false, by: '', wantedAt: '', image: '', passedImage: '', passedAt: '',
    keyGap: false, needs: { key: true, limit: true, keyCode: '' }, parts: freshParts(), pod: null, perHour: null, cost: 0, startedAt: '', endedAt: '', failedPart: '', todo: '',
  };
}

const STATES: readonly string[] = ['none', 'needs', 'waiting', 'running', 'passed', 'failed'];
function normRow(v: unknown): CheckRow {
  const e = emptyRow();
  if (!isObj(v) || v.$axf !== RUNPOD_CHECK_SCHEMA) return e;
  const txt = (x: unknown, cap = 600) => (typeof x === 'string' ? x.slice(0, cap) : '');
  const parts = Array.isArray(v.parts) ? v.parts : [];
  return {
    ...e,
    state: STATES.includes(String(v.state)) ? v.state as CheckState : 'none',
    reason: ['first', 'key', 'image', 'asked'].includes(String(v.reason)) ? v.reason as CheckReason : '',
    resume: v.resume === true, by: txt(v.by, 120), wantedAt: txt(v.wantedAt, 40), image: txt(v.image, 400), passedImage: txt(v.passedImage, 400), passedAt: txt(v.passedAt, 40),
    keyGap: v.keyGap === true,
    needs: isObj(v.needs) ? { key: v.needs.key === true, limit: v.needs.limit === true, keyCode: txt(v.needs.keyCode, 40) } : e.needs,
    parts: CHECK_PARTS.map((p) => {
      const got = parts.find((x: unknown) => isObj(x) && x.id === p.id) as Record<string, unknown> | undefined;
      const st = String(got?.state ?? 'todo');
      return { id: p.id, label: p.label, state: (['todo', 'running', 'passed', 'failed', 'skipped'].includes(st) ? st : 'todo') as CheckPartState, said: txt(got?.said, 600), at: txt(got?.at, 40) };
    }),
    pod: isObj(v.pod) && typeof v.pod.id === 'string' ? { id: txt(v.pod.id, 120), name: txt(v.pod.name, 200), perHour: Number(v.pod.perHour) || 0 } : null,
    perHour: typeof v.perHour === 'number' && v.perHour > 0 ? v.perHour : null, cost: Number(v.cost) > 0 ? Number(v.cost) : 0,
    startedAt: txt(v.startedAt, 40), endedAt: txt(v.endedAt, 40), failedPart: CHECK_PARTS.some((p) => p.id === v.failedPart) ? v.failedPart as CheckPartId : '', todo: txt(v.todo, 600),
  };
}

/** What to do when a part failed, in plain words. */
const TODO: Record<CheckPartId, string> = {
  keys: 'The pipeline did not send a step with its Claude and GitHub keys. Check that the pipeline is on, that a Claude worker account has a saved token and that the GitHub App is set up, then say "check runpod" again.',
  pod: 'Look at what RunPod said above: add credit, raise RunPod\'s own limit, or set the build pod image in Build Studio\'s settings, then turn RunPod slots on again.',
  runner: 'Check the build pod image in Build Studio\'s settings ("Build pod image"): it must be the published one, and RunPod must be able to pull it (a private image needs its registry sign-in). Then turn RunPod slots on again.',
  step: 'Look at what the step said above. Most often the Claude worker\'s token has run out: save a new one on the VPS, then turn RunPod slots on again.',
  branch: 'The pod ran the step but its branch did not reach GitHub. Check that the GitHub App may push to the repository, then turn RunPod slots on again.',
  delete: 'The check\'s branch could not be deleted. Delete it on GitHub by hand; check that the GitHub App may delete branches, then turn RunPod slots on again.',
  stop: 'The check pod did not say it stopped. Stop it in the RunPod app (Pods tab) so it costs nothing more, then turn RunPod slots on again.',
};

/** owner/name of an https GitHub repository address, or null. */
export function githubRepoOf(url: unknown): { owner: string; name: string } | null {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100}?)(?:\.git)?\/?$/.exec(String(url ?? '').trim());
  return m ? { owner: m[1]!, name: m[2]! } : null;
}

export function createRunpodCheck(o: RunpodCheckOptions): RunpodCheck {
  const now = o.now ?? (() => Date.now());
  const poll = o.pollMs ?? CHECK_POLL_MS;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((done) => { const t: any = setTimeout(done, ms); t?.unref?.(); }));
  const log = (line: string) => { try { o.log?.(line); } catch { /* a log never stops the check */ } };
  const door = (): RunpodDoor | null => (typeof o.door === 'function' ? (o.door as () => RunpodDoor | null | undefined)() ?? null : o.door);
  const runner = (): PodStepRunner | null => (typeof o.runner === 'function' ? (o.runner as () => PodStepRunner | null | undefined)() ?? null : o.runner);
  const f = o.fetch ?? ((globalThis as any).fetch as (url: string, init?: any) => Promise<any>);

  let going: Promise<void> | null = null;
  let keyLookAt = -Infinity;
  let keyLook: { ok: boolean; code: string } = { ok: false, code: '' };
  /** the GitHub key of the check that runs, for reading and deleting its branch; dropped when it is over */
  let lentToken = '';

  const read = async (): Promise<CheckRow> => { try { return normRow(await o.store.get()); } catch { return emptyRow(); } };
  const keep = async (r: CheckRow) => { try { await o.store.put(r); } catch (e) { log(`runpod check: the check could not be kept (${String((e as Error)?.message ?? '').slice(0, 120)})`); } };
  const imageNow = async (): Promise<string> => { try { return String(await o.image() ?? '').trim().slice(0, 400); } catch { return ''; } };

  /** Is there a RunPod key that RunPod takes: asked of RunPod through the door (the key itself is never seen here). */
  const keyNow = async (fresh = true): Promise<{ ok: boolean; code: string }> => {
    if (!fresh && now() - keyLookAt < KEY_LOOK_MS) return keyLook;
    const d = door();
    let out: { ok: boolean; code: string };
    if (!d) out = { ok: false, code: 'not_answering' };
    else {
      try { const b = await d.balance(); out = b.ok ? { ok: true, code: '' } : { ok: false, code: String(b.code || 'failed') }; } catch { out = { ok: false, code: 'not_answering' }; }
    }
    keyLookAt = now(); keyLook = out;
    return out;
  };
  const keyMissing = (code: string) => code === 'no_key' || code === 'wrong_key';
  /** Before anything starts: a key RunPod takes. RunPod not answering (or its app not there) cannot say it has one. */
  const keyNeeded = (code: string) => keyMissing(code) || code === 'not_answering' || code === 'failed';

  const needSaid = (needs: { key: boolean; limit: boolean; keyCode: string }): string => {
    const out: string[] = [];
    if (needs.key) {
      out.push(needs.keyCode === 'wrong_key' ? `RunPod did not take its key. Put a new one in RunPod's settings ("${RUNPOD_SETTINGS_LABEL}").`
        : needs.keyCode === 'not_answering' || needs.keyCode === 'failed' ? `RunPod is not answering, so it cannot say it has a key. Look in RunPod's settings ("${RUNPOD_SETTINGS_LABEL}"), or try again in a while.`
          : `RunPod is not connected yet: put your RunPod key in RunPod's settings ("${RUNPOD_SETTINGS_LABEL}").`);
    }
    if (needs.limit) out.push('No most-per-day limit is set: set the most RunPod may cost a day, in dollars ("set the most per day to 5 dollars").');
    return `${out.join(' ')} Both are needed before anything starts; nothing was started.`;
  };

  const view = async (row?: CheckRow): Promise<CheckView> => {
    const r = row ?? await read();
    const done = r.state === 'passed' || r.state === 'failed';
    const at = r.passedAt ? r.passedAt.replace('T', ' ').slice(0, 16) + ' UTC' : '';
    const lastChecked = r.passedAt ? `Last checked ${at}: passed.` : '';
    const failed = r.parts.find((p) => p.id === r.failedPart);
    const title = r.state === 'none' ? 'RunPod is not checked yet'
      : r.state === 'needs' ? (r.needs.key && (r.needs.keyCode === 'not_answering' || r.needs.keyCode === 'failed') ? 'RunPod is not answering: nothing was started'
        : r.needs.key && r.needs.limit ? 'RunPod needs a key and a most-per-day limit first' : r.needs.key ? 'RunPod needs its key first' : 'RunPod needs a most-per-day limit first')
        : r.state === 'waiting' ? 'RunPod is checked first: waiting for the pipeline\'s next step'
          : r.state === 'running' ? 'Checking RunPod with one real step'
            : r.state === 'passed' ? 'RunPod check passed' : `RunPod check failed: ${failed?.label.toLowerCase() ?? 'a part failed'}`;
    const said = r.state === 'none' ? 'RunPod is checked with one real step on a real pod the first time it is turned on.'
      : r.state === 'needs' ? needSaid(r.needs)
        : r.state === 'waiting' ? `RunPod is checked first, because ${REASON_SAID[r.reason || 'first']}: one small build pod (${priceSaid(r.perHour)}) runs one tiny step of Claude Code. It starts when the pipeline sends its next step, which brings the Claude and GitHub keys. Until it has passed, steps run on the VPS.`
          : r.state === 'running' ? `${r.parts.find((p) => p.state === 'running')?.label ?? 'Starting'}… The check pod costs ${priceSaid(r.perHour)}; it is stopped when the check is over, also if it fails. Until it has passed, steps run on the VPS.`
            : r.state === 'passed' ? `${lastChecked} One real step ran on a real pod and came back as its branch; the branch was deleted and the pod stopped. It cost ${cents(r.cost)}.`
              : `${failed ? `${failed.label}: ${failed.said}` : ''} RunPod stays off: steps run on the VPS. ${r.todo}${r.pod ? ` The check pod ${r.parts.find((p) => p.id === 'stop')?.state === 'passed' ? 'was stopped' : 'may still run: stop it in the RunPod app'}. It cost ${cents(r.cost)}.` : ''}`.trim();
    return {
      $axf: RUNPOD_CHECK_SCHEMA, state: r.state, stateSaid: CHECK_STATE_SAID[r.state], title, said, reason: r.reason ? REASON_SAID[r.reason] : '',
      parts: r.parts.map((p) => ({ ...p, stateSaid: CHECK_PART_SAID[p.state] })),
      perHour: r.perHour, priceSaid: priceSaid(r.perHour), cost: r.cost, costSaid: cents(r.cost), passedAt: r.passedAt, lastChecked,
      failedPart: done ? r.failedPart : '', todo: r.state === 'failed' ? r.todo : '',
      needs: { key: r.state === 'needs' && r.needs.key, limit: r.state === 'needs' && r.needs.limit },
      action: r.state === 'needs' && r.needs.key ? { command: RUNPOD_SETTINGS_COMMAND, label: RUNPOD_SETTINGS_LABEL } : null,
    };
  };

  /** What needs a check, or '' when the last pass still holds. */
  const neededFor = (r: CheckRow, image: string): CheckReason | '' => (!r.passedAt ? 'first' : r.passedImage !== image ? 'image' : r.keyGap ? 'key' : '');

  /** The key and the limit, asked before anything starts. Null = both there. */
  const needsOf = async (fresh = true): Promise<CheckRow['needs'] | null> => {
    const sw = await o.sw().get();
    const k = await keyNow(fresh);
    const needs = { key: keyNeeded(k.code), limit: !(sw.mostPerDay > 0), keyCode: k.code };
    return needs.key || needs.limit ? needs : null;
  };

  /** The check pod's price an hour, for the words and the day's limit. */
  const priceNow = async (): Promise<number | null> => {
    const d = door();
    if (!d) return null;
    try { const p = await d.priceOf({ cpu: { ...CHECK_CPU } }); return p.ok && typeof p.data === 'number' && p.data > 0 ? p.data : null; } catch { return null; }
  };

  const want = async (r: CheckRow, reason: CheckReason, resume: boolean, by: string): Promise<CheckRow> => {
    const next: CheckRow = {
      ...r, state: 'waiting', reason, resume, by, wantedAt: iso(now()), image: await imageNow(), needs: { key: false, limit: false, keyCode: '' },
      parts: freshParts(), pod: null, perHour: await priceNow(), cost: 0, startedAt: '', endedAt: '', failedPart: '', todo: '',
    };
    await keep(next);
    log(`runpod check: wanted (${REASON_SAID[reason]})${resume ? '; RunPod is turned on when it passes' : ''}`);
    return next;
  };

  /* ---------------------------------------------------------------- the run */

  const part = (r: CheckRow, id: CheckPartId, state: CheckPartState, said = '') => {
    const p = r.parts.find((x) => x.id === id)!;
    p.state = state; p.said = said.slice(0, 600); p.at = iso(now());
  };

  const gh = async (method: string, path: string, token: string): Promise<{ status: number; json: any }> => {
    try {
      const res = await f(`https://api.github.com${path}`, { method, headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28', 'user-agent': 'build-studio-runpod-check' } });
      let json: any = null;
      try { json = await res.json(); } catch { /* 204 has none */ }
      return { status: Number(res.status) || 0, json };
    } catch { return { status: 0, json: null }; }
  };

  async function runCheck(keys: Record<string, string>, repo: string): Promise<void> {
    let r = await read();
    if (r.state !== 'waiting') return;
    const d = door(); const run = runner();
    const stamp = now().toString(36);
    const stepId = `runpod-check-${stamp}`;
    const branch = `axf-check/runpod-${stamp}`;
    const nonce = `runpod-check ${stamp}`;
    const gitRepo = githubRepoOf(repo);
    r = { ...r, state: 'running', startedAt: iso(now()) };
    part(r, 'keys', 'passed', 'The pipeline\'s next step brought them; they are used for this check\'s one step only and kept nowhere.');
    await keep(r);
    let pod: { id: string; name: string } | null = null;
    let podAt = 0;
    let fail: { part: CheckPartId; said: string } | null = null;
    let commit = '';
    const failAt = (id: CheckPartId, said: string) => { fail = { part: id, said }; part(r, id, 'failed', said); };
    const secret = Object.values(keys).filter((k) => k.length >= 8);   // kept only to black them out of what the pod says
    const hide = (t: string) => { let x = String(t ?? ''); for (const k of secret) x = x.split(k).join('[hidden]'); return x; };
    try {
      // 1. one small build pod, within the day's limit: turning the switch on was the yes
      part(r, 'pod', 'running'); await keep(r);
      if (!d || !run) { failAt('pod', 'The RunPod app is not answering.'); return; }
      const sw = await o.sw().get();
      const price = await priceNow();
      r.perHour = price;
      if (price === null) { failAt('pod', 'RunPod does not say what the check pod costs, so it was not started.'); return; }
      const st = await o.sw().state();
      const left = st.today.set ? st.today.left : sw.mostPerDay;
      if (price * CHECK_MOST_HOURS > left + 1e-9) { failAt('pod', `The check pod costs ${priceSaid(price)} and may take up to ${mins(CHECK_MOST_HOURS * 3_600_000)}; only ${cents(left)} of today's ${usdSaid(sw.mostPerDay)} is left. Raise the most per day, or try again tomorrow (UTC).`); return; }
      let spec: PodSpec;
      try { spec = await o.spec(); } catch (e) { failAt('pod', String((e as Error)?.message ?? 'What a build pod starts from could not be read.').slice(0, 300)); return; }
      if (!spec || (!spec.image && !spec.templateId)) { failAt('pod', 'No image is set for the build pods (Build Studio settings, "Build pod image").'); return; }
      const input: BuildPodInput = { ...spec, cpu: { ...CHECK_CPU }, name: `axf-check-${stamp}`, env: { ...(spec.env ?? {}), AXF_POD_SLOTS: '1' } };
      let made = await d.createPod(input);
      if (!made.ok && made.code === 'ask' && made.ask) {
        const asked = typeof made.ask.perHour === 'number' ? made.ask.perHour : price;
        if (asked * CHECK_MOST_HOURS > left + 1e-9) { failAt('pod', `RunPod asks ${priceSaid(asked)} for the check pod, more than today's limit leaves room for.`); return; }
        made = await d.createPod(input, { yes: made.ask.id });
      }
      if (!made.ok) { failAt('pod', `RunPod did not start the pod: ${DOWN_SAID[made.code] ?? String(made.message || made.code).slice(0, 300)}`); return; }
      pod = { id: made.data.id, name: made.data.name || input.name };
      podAt = now();
      const perHour = Number(made.data.cost) > 0 ? Number(made.data.cost) : price;
      r.pod = { ...pod, perHour }; r.perHour = perHour;
      part(r, 'pod', 'passed', `${pod.name} started, ${priceSaid(perHour)}.`); await keep(r);

      // 2. its runner answers: the image was pulled and started
      part(r, 'runner', 'running'); await keep(r);
      let up = false;
      for (const until = now() + CHECK_READY_MS; now() < until;) {
        const h = await run.health(pod).catch(() => ({ ok: false }));
        if (h.ok) { up = true; break; }
        const list = await d.listPods().catch(() => null);
        const mine = list && list.ok ? list.data.find((p) => p.id === pod!.id) : undefined;
        if (list && list.ok && (!mine || /^(EXITED|TERMINATED|DEAD|FAILED)$/i.test(String(mine.status)))) {
          failAt('runner', `The pod stopped before its runner answered (RunPod says ${mine ? String(mine.status).toLowerCase() : 'it is gone'}): the image ${spec.image ?? ''} could not be pulled or did not start.`.replace('  ', ' '));
          return;
        }
        await sleep(poll);
      }
      if (!up) { failAt('runner', `The pod is there but its runner never answered in ${mins(CHECK_READY_MS)}: the image may not be the build pod image, or it could not be pulled.`); return; }
      part(r, 'runner', 'passed', 'The runner answered: the image was pulled and started.'); await keep(r);

      // 3. one tiny step of Claude Code
      part(r, 'step', 'running'); await keep(r);
      if (!gitRepo) { failAt('step', 'The step the pipeline sent names no GitHub repository (https://github.com/owner/name).'); return; }
      const begun = await run.start(pod, {
        id: stepId, repo, branch, base: 'main', model: 'opus', secrets: { ...keys }, timeoutMs: CHECK_STEP_MS, commitMessage: 'RunPod check (deleted right after)',
        step: `This is a check that a build pod works; nothing else is asked. Make one new file named RUNPOD-CHECK.md at the top of the repository with exactly this one line: ${nonce}. Change nothing else, and stop.`,
      });
      for (const k of Object.keys(keys)) delete keys[k];   // the pod has them now; nothing of them stays here
      if (!begun.ok) { failAt('step', `The pod's runner did not take the step (${begun.code}): ${hide(begun.message)}`); return; }
      let ended: { state: string; why: string; commit: string; branch: string } | null = null;
      let silent = 0;
      for (const until = now() + CHECK_STEP_MS + 60_000; now() < until;) {
        const s1 = await run.state(pod, stepId).catch(() => ({ ok: false as const, code: 'not_answering' as const, message: '' }));
        if (s1.ok) { silent = 0; if (s1.step.ended) { ended = s1.step; break; } }
        else if (++silent >= 6) { failAt('step', 'The pod\'s runner stopped answering in the middle of the step.'); return; }
        await sleep(poll);
      }
      if (!ended) { await run.stop(pod, stepId).catch(() => undefined); failAt('step', `The step did not end in ${mins(CHECK_STEP_MS)}.`); return; }
      if (ended.state !== 'done' || !ended.commit) { failAt('step', `The step ended ${ended.state || 'without a result'}${ended.why ? `: ${hide(ended.why)}` : ''}.`); return; }
      commit = ended.commit;
      part(r, 'step', 'passed', `Claude Code made its commit ${commit.slice(0, 7)} on the pod.`); await keep(r);
    } finally {
      const token = lentToken;
      // 4. its branch back on GitHub, 5. deleted again (tried whenever the step may have pushed it)
      if (!fail) {
        part(r, 'branch', 'running'); await keep(r);
        const b = gitRepo && token ? await gh('GET', `/repos/${gitRepo.owner}/${gitRepo.name}/branches/${encodeURIComponent(branch)}`, token) : { status: 0, json: null };
        const sha = String(b.json?.commit?.sha ?? '');
        if (b.status === 200 && sha && (!commit || sha.startsWith(commit) || commit.startsWith(sha))) part(r, 'branch', 'passed', `${branch} is on GitHub at ${sha.slice(0, 7)}.`);
        else failAt('branch', b.status === 404 ? `${branch} is not on GitHub.` : b.status === 200 ? `${branch} is on GitHub, but not at the step's commit.` : `GitHub could not be asked about ${branch}${b.status ? ` (it answered ${b.status})` : ''}.`);
      } else for (const id of ['runner', 'step', 'branch'] as CheckPartId[]) if (r.parts.find((p) => p.id === id)!.state === 'todo') part(r, id, 'skipped', 'Not reached: an earlier part failed.');
      if (gitRepo && token && (commit || pod)) {
        part(r, 'delete', 'running'); await keep(r);
        const del = await gh('DELETE', `/repos/${gitRepo.owner}/${gitRepo.name}/git/refs/heads/${branch.split('/').map(encodeURIComponent).join('/')}`, token);
        if (del.status === 204 || del.status === 200) part(r, 'delete', 'passed', `${branch} was deleted.`);
        else if ((del.status === 404 || del.status === 422) && !commit) part(r, 'delete', 'passed', 'The step pushed no branch: nothing to delete.');
        else if (!fail) failAt('delete', `GitHub did not delete ${branch}${del.status ? ` (it answered ${del.status})` : ''}.`);
        else part(r, 'delete', 'failed', `GitHub did not delete ${branch}${del.status ? ` (it answered ${del.status})` : ''}: delete it by hand.`);
      } else part(r, 'delete', 'skipped', 'No branch was made.');
      lentToken = '';

      // 6. the pod is always stopped, and seen stopped
      if (pod && d) {
        part(r, 'stop', 'running'); await keep(r);
        let stopped = false;
        for (let i = 0; i < CHECK_STOP_LOOKS && !stopped; i++) {
          if (i === 0 || i % 3 === 0) await d.stopPod(pod.id).catch(() => undefined);
          const list = await d.listPods().catch(() => null);
          const mine = list && list.ok ? list.data.find((p) => p.id === pod!.id) : undefined;
          stopped = !!list && list.ok && (!mine || /^(EXITED|TERMINATED|STOPPED)$/i.test(String(mine.status)));
          if (!stopped) await sleep(poll);
        }
        r.cost = money(((r.pod?.perHour ?? 0) * (now() - podAt)) / 3_600_000);
        if (stopped) part(r, 'stop', 'passed', `${pod.name} is stopped (RunPod says so). It cost ${cents(r.cost)}.`);
        else if (!fail) failAt('stop', `${pod.name} did not say it stopped.`);
        else part(r, 'stop', 'failed', `${pod.name} did not say it stopped: stop it in the RunPod app (Pods tab).`);
      } else part(r, 'stop', 'skipped', 'No pod was started.');

      const failed = fail as { part: CheckPartId; said: string } | null;
      r.endedAt = iso(now());
      const latest = await read();   // turned back to the VPS meanwhile: it does not turn RunPod on
      const resume = r.resume && latest.resume;
      if (!failed) {
        r = { ...r, state: 'passed', passedAt: r.endedAt, passedImage: r.image, keyGap: false, failedPart: '', todo: '', resume: false };
        await keep(r);
        log(`runpod check: passed (${cents(r.cost)})`);
        if (resume) await o.sw().set({ where: 'runpod' }, r.by || 'runpod-check', 'The RunPod check passed').catch(() => undefined);
      } else {
        r = { ...r, state: 'failed', failedPart: failed.part, todo: TODO[failed.part], resume: false };
        await keep(r);
        log(`runpod check: failed at ${failed.part}`);
        if ((await o.sw().get()).where === 'runpod') await o.sw().set({ where: 'vps' }, 'runpod-check', 'The RunPod check failed').catch(() => undefined);
      }
      try {
        const v = await view(r);
        await o.notify?.({ kind: 'note', key: `build-studio:runpod-check:${r.startedAt}`, title: v.title, body: v.said });
      } catch { /* the phone not told is not the check failing */ }
    }
  }

  const start = (keys: Record<string, string>, repo: string): boolean => {
    if (going) return false;
    lentToken = keys.GITHUB_TOKEN ?? '';
    going = runCheck(keys, repo).catch((e) => log(`runpod check: stopped (${String((e as Error)?.message ?? '').slice(0, 160)})`)).finally(() => { going = null; lentToken = ''; });
    return true;
  };

  const keysOf = (v: unknown): Record<string, string> | null => {
    if (!isObj(v)) return null;
    const out: Record<string, string> = {};
    for (const k of CHECK_KEYS) { const x = v[k]; if (typeof x === 'string' && x.trim() && x.length <= 16_384) out[k] = x.trim(); }
    return Object.keys(out).length === CHECK_KEYS.length ? out : null;
  };

  const begin = async (reason: CheckReason, resume: boolean, by: string, keys: Record<string, string> | null, repo: string): Promise<{ started: boolean; said: string; view: CheckView; refused?: string }> => {
    const r = await read();
    if (r.state === 'running' || going) {
      if (resume && !r.resume) await keep({ ...r, resume: true });
      return { started: false, said: 'RunPod is being checked now.', view: await view() };
    }
    const needs = await needsOf();
    if (needs) {
      const next: CheckRow = { ...r, state: 'needs', resume, by, reason, needs, wantedAt: iso(now()), parts: freshParts(), failedPart: '', todo: '' };
      await keep(next);
      return { started: false, said: needSaid(needs), view: await view(next), refused: needs.key ? 'no_key' : 'no_day_limit' };
    }
    const w = await want(r, reason, resume, by);
    if (keys && repo) start(keys, repo);
    return { started: true, said: (await view(w)).said, view: await view() };
  };

  const api: RunpodCheck = {
    turnOn: async (by = '') => {
      const r = await read();
      const reason = neededFor(r, await imageNow());
      if (!reason) {
        if (!(await needsOf())) {
          const out = await o.sw().set({ where: 'runpod' }, by);
          const v = await view();
          return { started: false, on: true, said: `${out.said} ${v.lastChecked}`.trim(), view: v };
        }
      }
      const b = await begin(reason || 'key', true, by, null, '');
      return { ...b, on: false };
    },
    ask: async (by = '', keys = null, repo = '') => begin('asked', (await o.sw().get()).where === 'runpod', by, keysOf(keys), typeof repo === 'string' ? repo : ''),
    cancel: async () => {
      const r = await read();
      if (r.state === 'waiting' || r.state === 'needs') await keep({ ...r, state: r.passedAt ? 'passed' : 'none', resume: false, needs: { key: false, limit: false, keyCode: '' } });
      else if (r.resume) await keep({ ...r, resume: false });
    },
    lend: (keys, repo) => {
      const k = keysOf(keys);
      const url = typeof repo === 'string' ? repo.trim() : '';
      // a copy: the step that brought them gets its own; this one is dropped when the check's step has it
      return !!k && !!githubRepoOf(url) && start(k, url);   // a check that does not wait for keys takes nothing
    },
    wantsKeys: async () => !going && (await read()).state === 'waiting',
    watch: async (st) => {
      const r = await read();
      if (going) return;
      if (r.state === 'waiting' && now() - Date.parse(r.wantedAt || iso(now())) > CHECK_KEYS_WAIT_MS) {
        const next = { ...r, state: 'failed' as CheckState, failedPart: 'keys' as CheckPartId, todo: TODO.keys, resume: false, endedAt: iso(now()) };
        part(next, 'keys', 'failed', `No step came with its keys in ${mins(CHECK_KEYS_WAIT_MS)}.`);
        for (const p of next.parts) if (p.state === 'todo') { p.state = 'skipped'; p.said = 'Not reached: an earlier part failed.'; }
        await keep(next);
        return;
      }
      if (r.state === 'needs' && r.resume) {
        const needs = await needsOf(false);
        if (!needs) await want(r, r.reason || 'first', true, r.by);
        else if (needs.key !== r.needs.key || needs.limit !== r.needs.limit || needs.keyCode !== r.needs.keyCode) await keep({ ...r, needs });
        return;
      }
      if (r.state !== 'passed') return;
      // RunPod said "no key" or "wrong key": a key it takes again is a new key
      const code = st?.code ?? '';
      if (!r.keyGap && keyMissing(code)) { await keep({ ...r, keyGap: true }); return; }
      const on = (st?.where ?? (await o.sw().get()).where) === 'runpod';
      if (!on) return;
      const image = await imageNow();
      let reason: CheckReason | '' = r.passedImage !== image ? 'image' : '';
      if (!reason && r.keyGap) { const k = await keyNow(false); if (k.ok) reason = 'key'; }
      if (!reason) return;
      // RunPod stays on only with a check that holds: back to the VPS until it passed again
      await o.sw().set({ where: 'vps' }, 'runpod-check', `The RunPod check runs again: ${REASON_SAID[reason]}`).catch(() => undefined);
      await want(r, reason, true, r.by || 'runpod-check');
    },
    view: () => view(),
    settled: async () => { while (going) await going; },
  };
  return Object.freeze(api);
}

/**
 * The switch with the RunPod check in it: turning RunPod on goes through the check (RunPod is on only once it
 * passed), turning it back to the VPS drops a check that waits, and the state carries the check. Everything else is
 * the switch as it was.
 */
export function withCheck(sw: SlotsSwitchEngine, check: RunpodCheck): SlotsSwitchEngine {
  const set: SlotsSwitchEngine['set'] = async (patch, by = '', why = '') => {
    const side = patch.where === undefined ? null : slotsSide(patch.where);
    if (side === 'runpod' && (await sw.get()).where !== 'runpod') {
      const { where: _w, ...rest } = patch;
      const first = Object.keys(rest).length ? await sw.set(rest, by, why) : null;
      const c = await check.turnOn(by);
      const now = await sw.get();
      return { switch: now, changes: first?.changes ?? [], changed: (first?.changed ?? false) || c.on || c.started, said: [first?.said, c.said].filter(Boolean).join(' '), check: c.view };
    }
    if (side === 'vps') await check.cancel();
    return sw.set(patch, by, why);
  };
  const state: SlotsSwitchEngine['state'] = async () => {
    await check.watch(await sw.state());
    return { ...(await sw.state()), check: await check.view() };
  };
  return Object.freeze({ ...sw, set, state, check });
}
