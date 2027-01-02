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
import { slotsOnPod, type Allowed, type PoolView, type StartLeave } from './build-pods';
import type { NoPod, NoPodAnswer, Place, StepJob, Where } from './dispatch';
import {
  EMERGENCY_SLOTS, RUNPOD_DOWN, SLOTS, SLOTS_SIDES, SLOTS_SIDE_LABEL, SLOTS_SIDE_SAID, SLOTS_SWITCH_SCHEMA, slotsDayLeft, slotsDayOf, usdSaid,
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
}

export interface SlotsSwitchEngine {
  get(): Promise<SlotsSwitch>;
  /** Change it. Never ends a running step. */
  set(patch: { where?: unknown; fallbackToVps?: unknown; mostPerDay?: unknown }, by?: string, why?: string): Promise<{ switch: SlotsSwitch; changes: SlotsSwitchChange[]; changed: boolean; said: string }>;
  /** Where a step that starts now goes, or that it waits and why: the dispatch's `placement`. */
  place(job?: StepJob): Promise<Place>;
  /** A step placed on RunPod got no build pod: over to the VPS, or wait: the dispatch's `noPod`. */
  noPod(job: StepJob | null, why: NoPod): Promise<NoPodAnswer>;
  /** A step got its slot on a build pod: the dispatch's `onPod`. */
  onPod(job?: StepJob): void;
  /** May a build pod start: the pool's `allowed`. */
  allowed: Allowed;
  state(): Promise<SwitchState>;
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
