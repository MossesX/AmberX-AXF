/**
 * The built-in Power tab of the RunPod app: everything Brett has, what it can do, the slot limit worked out from it,
 * and what buying more would give.
 *
 *   const tab = createPowerTab({ sources, slots, buyer });   // index.ts makes one per plugin context
 *   await tab.run('power.view', { width: 390 })              // { blocks, dialog }: the tab's page@1 blocks and dialog
 *   await tab.run('power.own', { value: 14 })                // his own number in place of automatic
 *   await tab.run('power.automatic')                         // back to automatic
 *   await tab.run('power.buy', { option: 'like-pod-a' })     // asks first: the dialog shows the price per hour
 *   await tab.run('power.yes')                               // Brett's yes: only now is anything bought
 *
 * What it shows:
 *   - every pod, every GPU and every CPU, and the VPS next to them, each with its cores, memory, graphics memory and
 *     disk, and in plain English what it is good for (the power model's list, power/model.ts);
 *   - the total power, what is used now, what is free, and what the running and queued steps are expected to use
 *     (from what steps really used; a guess until enough were measured, and it says so);
 *   - the slot limit, and why in one line: what runs out first (CPU, memory, the spending limit or the Claude
 *     accounts). A GPU only counts for work that uses one, and it says so;
 *   - when a pod was added, changed, stopped or lost since the last look, the limit worked out again, from and to; a
 *     lower limit never ends a running step, new ones wait, and it says so;
 *   - automatic (how it starts out) or his own number, set by a tap and taken back by a tap; a number past what the
 *     power carries says so, and what would be needed;
 *   - what buying more would give (this size, this many more slots, this much per hour). Buying asks him first, with
 *     the price, through the buyer's yes (the RunPod guard's ask, as every other cost in the app).
 *
 * Every technical word has a plain line under it (POWER_PLAIN). The screen is drawn through the shell
 * (`runpod.power.view`), so the tab works the same by a tap, by voice, by REST and by MCP; every press on it is one
 * of the commands below (POWER_TAB_COMMANDS, declared in plugin.json).
 *
 * Pure: no DOM, nothing stored here. The sources, the slot setting's row and the buyer are handed in (index.ts): the
 * setting is a row on axHub, the asks are the guard's. What this keeps is what the running screen shows (the last
 * look, the dialog up), like any open window's.
 */
import type { BuiltinScreen, Block } from './builtin';
import { AUTOMATIC, ownSlots, powerModel, type AccountInput, type BuyOption, type OfferInput, type PodInput, type PowerModel, type PowerRow, type SlotSetting, type SpendingInput, type StepInput, type VpsInput } from '../power/model';
import type { UsageHistory } from '../power/usage-store';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;
type Maybe<T> = T | Promise<T>;

export const title = 'Power';
export const ready = true;

/** The app's id: its commands are `runpod.<local id>`. */
const APP = 'runpod';

/** The Power tab's commands (local ids, run as `runpod.<id>`). */
export const POWER_TAB_COMMANDS = Object.freeze({
  view: 'power.view', refresh: 'power.refresh', show: 'power.show', back: 'power.back',
  own: 'power.own', automatic: 'power.automatic', buy: 'power.buy', yes: 'power.yes', no: 'power.no', close: 'power.close',
} as const);

/**
 * How each command is declared in plugin.json (the test holds plugin.json to this list). `host` = only the app's own
 * window and voice on the phone run it, never a tool of another session: the yes is Brett's.
 */
export const POWER_TAB_MANIFEST = Object.freeze([
  { id: 'power.view', label: 'The Power tab', effect: 'host', takes: '{ width? }', phrases: ['draw the power tab'], group: 'Power' },
  { id: 'power.refresh', label: 'Work the power and the slot limit out again', effect: 'read', phrases: ['show my power', 'how much power do i have', 'what is the slot limit', 'why is the slot limit that', 'check the power again'], group: 'Power' },
  { id: 'power.show', label: 'Show one machine of the power list', effect: 'read', takes: '{ id } or { words: its name }', phrases: ['show power of *', 'what can * do'], group: 'Power' },
  { id: 'power.back', label: 'Close the machine details', effect: 'read', phrases: ['back to all the power'], group: 'Power' },
  { id: 'power.own', label: 'Set my own slot limit', effect: 'change', takes: '{ value? } (a whole number of 1 or more; without it opens the question)', phrases: ['set my own slot limit to *', 'use my own slot limit of *', 'set my own slot limit'], group: 'Power' },
  { id: 'power.automatic', label: 'Slot limit back to automatic', effect: 'change', phrases: ['slot limit back to automatic', 'make the slot limit automatic', 'automatic slot limit'], group: 'Power' },
  { id: 'power.buy', label: 'Buy more power', effect: 'change', takes: '{ option } or { words: its name } (asks first, with the price per hour)', phrases: ['buy more power', 'buy another *', 'buy the * pod'], group: 'Power' },
  { id: 'power.yes', label: 'Yes: buy what the power question asks', effect: 'host', takes: '{ ask? } (none = the question on screen)', phrases: ['yes buy it', 'yes buy the pod'], group: 'Power' },
  { id: 'power.no', label: 'No: do not buy it', effect: 'host', takes: '{ ask? } (none = the question on screen)', phrases: ['no do not buy it', 'no do not buy the pod'], group: 'Power' },
  { id: 'power.close', label: 'Close the power dialog', effect: 'read', phrases: ['close the power dialog'], group: 'Power' },
]);

/** The plain line under every technical word the tab shows. */
export const POWER_PLAIN = Object.freeze({
  power: 'Power is how much work your computers can do at once: their processors and their memory.',
  pod: 'A pod is one rented RunPod computer. It costs money for every hour it runs.',
  vps: 'The VPS is your own server. It runs the live apps, so room is always kept for them.',
  cpu: 'The CPU is the processor. Its cores are how many things it works on at once; build steps need them.',
  memory: 'Memory (RAM) is what a computer holds while it works. Every build step needs some.',
  gpu: 'A GPU is a graphics card. It is fast for AI models and pictures; build steps do not use it.',
  gpuMemory: 'Graphics memory is the GPU\'s own memory. It sets how big an AI model it can hold.',
  disk: 'The disk keeps files.',
  slot: 'A slot is room for one build step to run. The slot limit is how many steps run at once.',
  automatic: 'Automatic: the limit is worked out from the power you have, again every time it changes.',
  own: 'Your own number takes the place of automatic until you go back.',
  expected: 'Expected use is what the running and waiting steps need, from what steps really used before.',
  guess: 'It is a guess until enough steps have been measured.',
  spending: 'The spending limit is the most RunPod may cost an hour.',
  accounts: 'Each Claude account can only run so many steps at once inside its usage limit.',
  neverStops: 'A lower limit never stops a running step: it finishes, and new steps wait until there is room.',
  buy: 'Buying a pod starts paying for it by the hour. Nothing is bought until you say yes.',
});

/** What the numbers are read from. Each is asked every time the tab is worked out; not given = not known. */
export interface PowerSources {
  /** where the build slots are: the pipeline's switch */
  side?: () => Maybe<'runpod' | 'vps'>;
  pods?: () => Maybe<readonly PodInput[]>;
  vps?: () => Maybe<VpsInput | null>;
  steps?: () => Maybe<readonly StepInput[]>;
  spending?: () => Maybe<SpendingInput | null>;
  accounts?: () => Maybe<readonly AccountInput[] | null>;
  history?: () => Maybe<UsageHistory | null>;
  /** sizes that can be bought */
  offers?: () => Maybe<readonly OfferInput[]>;
}

/** Where the slot setting is kept (a row on axHub). Not given = it lives for this run only and starts automatic. */
export interface PowerSlotStore {
  get(): Promise<unknown>;
  set(setting: SlotSetting): Promise<void>;
}

/** What waits for Brett's yes before anything is bought. */
export interface PowerAsk { id: string; what: string; pricePerHour: number }
export type PowerBuyAnswer = { ok: true; said?: string } | { ok: false; code: string; message: string; ask?: PowerAsk };

/** Buys power, only ever with a yes: `buy` answers `needs_yes` with the ask, `yes` does it. */
export interface PowerBuyer {
  /** `make` = how RunPod makes one (its CPU or GPU type), when the offer or the pod it is like says so */
  buy(option: BuyOption, make: Rec | null): Promise<PowerBuyAnswer>;
  yes(ask: string): Promise<PowerBuyAnswer>;
  no(ask: string): Promise<PowerBuyAnswer> | PowerBuyAnswer;
}

export interface PowerTabOptions {
  /** the app's id (its commands are `<id>.<command>`) */
  id?: string;
  sources: PowerSources;
  slots?: PowerSlotStore;
  buyer?: PowerBuyer;
}

export interface PowerTabAnswer { ok: boolean; said: string; code?: string; [k: string]: unknown }

export interface PowerTab {
  run(command: string, args?: Record<string, unknown>): Promise<PowerTabAnswer>;
  view(args?: { width?: number }): Promise<{ blocks: Block[]; dialog: Rec | null }>;
  /** the last worked-out model (null before the first look) */
  last(): PowerModel | null;
}

/* ------------------------------------------------------------------ small things */

const NARROW = 720; // page@1's PAGE_NARROW: narrower is drawn as a phone draws it
const isNarrow = (w: unknown) => typeof w === 'number' && Number.isFinite(w) && w > 0 && w < NARROW;
const str = (v: unknown, cap = 200): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, cap);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const money = (n: number) => `$${(Number(n) || 0).toFixed(2)}`;
const slug = (s: string) => String(s).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const gb = (n: number) => `${n} GB`;

/** What runs out, as a word (never a colour alone). */
export const RUNS_OUT_SAID: Readonly<Record<string, string>> = Object.freeze({ cpu: 'CPU', memory: 'Memory', spending: 'The spending limit', accounts: 'The Claude accounts\' usage limits' });
const KIND_SAID: Readonly<Record<PowerRow['kind'], string>> = Object.freeze({ pod: 'Pod', cpu: 'CPU', gpu: 'GPU', vps: 'VPS' });
const SOURCE_SAID: Readonly<Record<string, string>> = Object.freeze({ side: 'where the slots are', pods: 'the pods', vps: 'the VPS', steps: 'the build steps', spending: 'the spending limit', accounts: 'the Claude accounts', history: 'what steps used before', offers: 'what can be bought' });

/** A machine's "has", in words: cores, memory, graphics memory, disk (only what it has). */
export function hasSaid(h: { cores: number; memGb: number; gpuMemGb: number; gpus: number; diskGb: number }): string {
  const out: string[] = [];
  if (h.cores) out.push(many(h.cores, 'core'));
  if (h.memGb) out.push(`${gb(h.memGb)} memory`);
  if (h.gpus) out.push(`${many(h.gpus, 'GPU')}, ${gb(h.gpuMemGb)} graphics memory`);
  else if (h.gpuMemGb) out.push(`${gb(h.gpuMemGb)} graphics memory`);
  if (h.diskGb) out.push(`${gb(h.diskGb)} disk`);
  return out.join(', ') || 'Not known';
}

/** A pod as one line: what tells an added, changed, stopped or lost pod from the look before. */
const markOf = (p: PodInput) => `${p.state ?? 'running'}|${p.cores}|${p.memGb}|${(p.gpus ?? []).length}|${p.perHour ?? 0}`;

type Change = { what: 'added' | 'changed' | 'stopped' | 'lost'; name: string; from: number; to: number };

function podChange(was: Map<string, { mark: string; name: string }>, now: readonly PodInput[]): Omit<Change, 'from' | 'to'> | null {
  const byId = new Map(now.map((p) => [p.id, p]));
  for (const [id, w] of was) {
    const p = byId.get(id);
    if (!p) return { what: 'lost', name: w.name };
    const m = markOf(p);
    if (m !== w.mark) return { what: m.startsWith('lost|') ? 'lost' : m.startsWith('stopped|') ? 'stopped' : 'changed', name: p.name };
  }
  for (const p of now) if (!was.has(p.id)) return { what: 'added', name: p.name };
  return null;
}

type Dialog = null | { kind: 'own'; problem?: string } | { kind: 'ask'; ask: PowerAsk; option: string };

/* ------------------------------------------------------------------ the tab */

export function createPowerTab(o: PowerTabOptions): PowerTab {
  const id = o.id ?? APP;
  const cmd = (local: string) => `${id}.${local}`;
  const base = `view:amberx-desktop/panel:${id}/tab:power`;
  const a = (aid: string, label: string, local: string, args: Rec = {}, more: Rec = {}): Rec =>
    ({ id: aid, label, command: cmd(local), ...(Object.keys(args).length ? { args } : {}), address: `${base}/button:${slug(aid)}`, ...more });

  const kept = new Map<string, unknown>();
  let memory: SlotSetting = AUTOMATIC;
  let model: PowerModel | null = null;
  let unknown: string[] = [];
  let marks: Map<string, { mark: string; name: string }> | null = null;
  let change: Change | null = null;
  let opened: string | null = null;
  let dialog: Dialog = null;
  let problem: { title: string; text: string } | null = null;

  async function ask<T>(name: keyof PowerSources, miss: string[]): Promise<T | undefined> {
    const f = o.sources[name] as (() => Maybe<T>) | undefined;
    if (!f) return undefined;
    try { const v = await f(); kept.set(name, v); return v; } catch { miss.push(name); return kept.get(name) as T | undefined; }
  }

  const readSetting = async (): Promise<SlotSetting> => {
    if (!o.slots) return memory;
    try {
      const v = await o.slots.get() as Rec | null;
      memory = v && v.mode === 'own' ? (ownSlots(v.slots) ?? AUTOMATIC) : AUTOMATIC;
    } catch { /* what it last was */ }
    return memory;
  };

  /** Read every source and work the model out again. */
  async function work(): Promise<PowerModel> {
    const miss: string[] = [];
    const side = (await ask<'runpod' | 'vps'>('side', miss)) === 'runpod' ? 'runpod' : 'vps';
    const podsIn = await ask<readonly PodInput[]>('pods', miss);
    const pods = (Array.isArray(podsIn) ? podsIn : []).filter((p) => p && typeof p.id === 'string');
    const vps = (await ask<VpsInput | null>('vps', miss)) ?? null;
    const steps = await ask<readonly StepInput[]>('steps', miss);
    const spending = (await ask<SpendingInput | null>('spending', miss)) ?? null;
    const accountsIn = await ask<readonly AccountInput[] | null>('accounts', miss);
    const history = (await ask<UsageHistory | null>('history', miss)) ?? null;
    const offers = await ask<readonly OfferInput[]>('offers', miss);
    const setting = await readSetting();
    const next = powerModel({
      slotsOn: side, pods, vps, steps: Array.isArray(steps) ? steps : [], spending,
      accounts: Array.isArray(accountsIn) ? accountsIn : null, history, setting, offers: Array.isArray(offers) ? offers : [],
    });
    if (marks && model) {
      const c = podChange(marks, pods);
      if (c) change = { ...c, from: model.slots.limit, to: next.slots.limit };
    }
    marks = new Map(pods.map((p) => [p.id, { mark: markOf(p), name: p.name }]));
    model = next;
    unknown = miss;
    return next;
  }

  const limitSaid = (m: PowerModel) => `${many(m.slots.limit, 'step slot')} at once${m.slots.mode === 'own' ? ' (your own number)' : ''}. ${m.slots.mode === 'own' ? `Automatic would give ${m.slots.automatic}.` : m.slots.why}`;

  const setSetting = async (next: SlotSetting): Promise<void> => {
    if (o.slots) await o.slots.set(next);
    memory = next;
  };

  const findRow = (m: PowerModel, args: Rec): PowerRow | { no: string } => {
    const rid = str(args.id, 120);
    if (rid) return m.list.find((r) => r.id === rid) ?? { no: 'There is no such machine in the power list.' };
    const w = norm(str(args.words, 120)).replace(/^(?:the|my)\s+/, '');
    if (!w) return { no: 'Say which one: its name, as the Power tab shows it.' };
    const hits = m.list.filter((r) => norm(r.name) === w);
    const loose = hits.length ? hits : m.list.filter((r) => norm(r.name).includes(w));
    if (loose.length === 1) return loose[0]!;
    if (loose.length > 1) return { no: `More than one is called that: ${loose.map((r) => r.name).join(', ')}. Say the whole name.` };
    return { no: `There is nothing called "${str(args.words, 80)}" in the power list.` };
  };

  /** How RunPod makes one of an option: from the offer itself, or from the pod it is "another like". */
  const makeOf = (oid: string): Rec | null => {
    const offers = kept.get('offers');
    const offer = Array.isArray(offers) ? (offers as Rec[]).find((x) => x && x.id === oid) : null;
    if (offer && offer.make) return offer.make as Rec;
    if (oid.startsWith('like-')) {
      const pods = kept.get('pods');
      const pod = Array.isArray(pods) ? (pods as Rec[]).find((x) => x && `like-${x.id}` === oid) : null;
      if (pod && pod.make) return pod.make as Rec;
    }
    return null;
  };

  const findOption = (m: PowerModel, args: Rec): BuyOption | { no: string } => {
    const oid = str(args.option ?? args.id, 120);
    if (oid) return m.buying.find((b) => b.id === oid) ?? { no: 'That is not on the list of what can be bought.' };
    const w = norm(str(args.words, 120)).replace(/^(?:a|an|the|another|more)\s+/, '').replace(/\s+pod$/, '');
    if (!w || w === 'power') {
      const best = m.buying.find((b) => b.slots > 0);
      return best ?? { no: 'Nothing on offer would add a build slot.' };
    }
    const hits = m.buying.filter((b) => norm(b.name) === w || norm(b.name).replace(/^another like /, '') === w);
    const loose = hits.length ? hits : m.buying.filter((b) => norm(b.name).includes(w));
    if (loose.length === 1) return loose[0]!;
    if (loose.length > 1) return { no: `More than one size is called that: ${loose.map((b) => b.name).join(', ')}. Say the whole name.` };
    return { no: `Nothing called "${str(args.words, 80)}" can be bought here.` };
  };

  const commands: Record<string, (args: Rec) => Promise<PowerTabAnswer>> = {
    [POWER_TAB_COMMANDS.view]: async (args) => ({ ok: true, said: 'The Power tab.', ...(await view({ width: Number(args.width) || undefined })) }),
    [POWER_TAB_COMMANDS.refresh]: async () => {
      const m = await work();
      problem = null;
      return { ok: true, said: `${limitSaid(m)}${unknown.length ? ` Not read this time: ${unknown.map((u) => SOURCE_SAID[u] ?? u).join(', ')}.` : ''}` };
    },
    [POWER_TAB_COMMANDS.show]: async (args) => {
      const m = model ?? await work();
      const r = findRow(m, args);
      if ('no' in r) return { ok: false, code: 'invalid', said: r.no };
      opened = opened === r.id && args.toggle === true ? null : r.id;
      return { ok: true, said: `${r.name}: ${hasSaid(r.has)}. ${r.goodFor}` };
    },
    [POWER_TAB_COMMANDS.back]: async () => { opened = null; return { ok: true, said: 'Back to all the power.' }; },
    [POWER_TAB_COMMANDS.own]: async (args) => {
      const raw = args.value ?? args.slots ?? args.words;
      if (raw === undefined || raw === null || str(raw) === '') { dialog = { kind: 'own' }; return { ok: true, said: 'How many build steps should run at once?' }; }
      const n = ownSlots(typeof raw === 'string' ? str(raw).replace(/[^0-9.-]/g, '') : raw);
      if (!n) { dialog = { kind: 'own', problem: 'Give a whole number of 1 or more.' }; return { ok: false, code: 'invalid', said: 'Your own number is a whole number of 1 or more.' }; }
      await setSetting(n);
      dialog = null;
      const m = await work();
      const high = m.slots.tooHigh;
      return { ok: true, said: `Your own number is on: ${m.slots.own}. ${high ? high.says : `Automatic would give ${m.slots.automatic}.`} ${POWER_PLAIN.neverStops}` };
    },
    [POWER_TAB_COMMANDS.automatic]: async () => {
      const was = await readSetting();
      if (was.mode !== 'automatic') await setSetting(AUTOMATIC);
      const m = await work();
      return { ok: true, said: `${was.mode === 'automatic' ? 'It was already automatic.' : 'Back to automatic.'} ${limitSaid(m)} ${POWER_PLAIN.neverStops}` };
    },
    [POWER_TAB_COMMANDS.buy]: async (args) => {
      if (!o.buyer) return { ok: false, code: 'not_available', said: 'Buying is not available here right now. Nothing was bought.' };
      const m = model ?? await work();
      const opt = findOption(m, args);
      if ('no' in opt) return { ok: false, code: 'invalid', said: opt.no };
      const r = await o.buyer.buy(opt, makeOf(opt.id));
      if (!r.ok && r.code === 'needs_yes' && r.ask) {
        dialog = { kind: 'ask', ask: r.ask, option: opt.id };
        problem = null;
        return { ok: true, waiting: true, ask: r.ask.id, said: `${r.ask.what} ${money(r.ask.pricePerHour || opt.perHour)} an hour. It waits for your yes.` };
      }
      if (!r.ok) { problem = { title: `${opt.name} was not bought`, text: r.message }; return { ok: false, code: r.code === 'invalid' ? 'invalid' : 'failed', said: r.message }; }
      // a buyer that did it without a yes is a broken buyer: say so, never call it done quietly
      problem = { title: 'Bought without a yes', text: 'The buyer did not ask first. Check the pods: this should never happen.' };
      return { ok: false, code: 'failed', said: problem.text };
    },
    [POWER_TAB_COMMANDS.yes]: async (args) => {
      const askId = str(args.ask, 120) || (dialog?.kind === 'ask' ? dialog.ask.id : '');
      if (!askId || !o.buyer) { dialog = null; return { ok: false, code: 'invalid', said: 'Nothing waits for your yes.' }; }
      const label = dialog?.kind === 'ask' && dialog.ask.id === askId ? (model?.buying.find((b) => b.id === (dialog as { option: string }).option)?.name ?? 'It') : 'It';
      const r = await o.buyer.yes(askId);
      dialog = null;
      if (!r.ok) { problem = { title: `${label} was not bought`, text: r.message }; return { ok: false, code: r.code === 'invalid' ? 'invalid' : 'failed', said: r.message }; }
      problem = null;
      const m = await work();
      return { ok: true, said: `${r.said ?? `${label} is bought and starting.`} ${limitSaid(m)}` };
    },
    [POWER_TAB_COMMANDS.no]: async (args) => {
      const askId = str(args.ask, 120) || (dialog?.kind === 'ask' ? dialog.ask.id : '');
      dialog = null;
      if (!askId || !o.buyer) return { ok: false, code: 'invalid', said: 'That was already answered, or never asked.' };
      await o.buyer.no(askId);
      return { ok: true, said: 'Nothing was bought.' };
    },
    [POWER_TAB_COMMANDS.close]: async () => { dialog = null; return { ok: true, said: 'Closed. Nothing was bought or changed.' }; },
  };

  /* ---------------------------------------------------------------- drawing */

  const rowDetail = (r: PowerRow, m: PowerModel): Block[] => {
    const items: Rec[] = [
      { label: 'What it is', value: KIND_SAID[r.kind] },
      { label: 'What it has', value: hasSaid(r.has) },
    ];
    if (r.slots !== undefined) items.push({ label: 'Build steps at once', value: String(r.slots) });
    if (r.state) items.push({ label: 'Where it stands', value: r.state === 'running' ? 'Running' : r.state === 'lost' ? 'Lost' : r.state === 'stopped' ? 'Stopped' : 'Starting', chip: { label: r.state === 'running' ? 'Running' : r.state === 'lost' ? 'Lost' : r.state === 'stopped' ? 'Stopped' : 'Starting', tone: r.state === 'running' ? 'success' : r.state === 'lost' ? 'danger' : 'warning' } });
    if (r.perHour) items.push({ label: 'Price per hour', value: money(r.perHour) });
    const pod = m.pods.find((p) => p.id === r.id);
    if (pod && pod.running && m.slotsOn === 'runpod') items.push({ label: 'Paid for by the spending limit', value: pod.paidFor ? 'Yes' : 'No' });
    const plain = r.kind === 'gpu' ? `${POWER_PLAIN.gpu} ${POWER_PLAIN.gpuMemory}` : r.kind === 'cpu' ? `${POWER_PLAIN.cpu} ${POWER_PLAIN.memory}` : r.kind === 'vps' ? POWER_PLAIN.vps : POWER_PLAIN.pod;
    return [
      { kind: 'facts', id: `facts-${slug(r.id)}`, items },
      { kind: 'text', id: `good-${slug(r.id)}`, text: r.goodFor },
      { kind: 'text', id: `plain-${slug(r.id)}`, tone: 'muted', text: plain },
      { kind: 'actions', id: `act-${slug(r.id)}`, items: [a(`back-${r.id}`, 'Close details', POWER_TAB_COMMANDS.back, {}, { tone: 'quiet', hint: 'Back to all the power' })] },
    ];
  };

  const ownDialog = (d: { problem?: string }, m: PowerModel): Rec => {
    const blocks: Block[] = [
      { kind: 'text', id: 'own-plain', tone: 'muted', text: `${POWER_PLAIN.own} ${POWER_PLAIN.neverStops}` },
      { kind: 'form', id: 'own-form', label: 'Your own slot limit', fields: [
        { id: 'value', kind: 'number', label: 'Build steps at once', arg: 'value', value: m.slots.own ?? m.slots.automatic ?? 1, required: true, hint: `Automatic gives ${m.slots.automatic} from the power you have now.` },
      ] },
    ];
    if (d.problem) blocks.push({ kind: 'note', id: 'own-problem', tone: 'danger', title: 'That number does not work', text: d.problem });
    return {
      id: 'power-own', title: 'Your own slot limit', size: 'small', text: 'It takes the place of automatic until you go back.', blocks,
      actions: [
        a('own-cancel', 'Cancel', POWER_TAB_COMMANDS.close, {}, { hint: 'Nothing changes' }),
        a('own-go', 'Use this number', POWER_TAB_COMMANDS.own, {}, { tone: 'primary', fields: ['value'], hint: 'Says so if the power cannot carry it' }),
      ],
      close: a('own-close', 'Cancel', POWER_TAB_COMMANDS.close),
    };
  };

  const askDialog = (d: { ask: PowerAsk; option: string }, m: PowerModel): Rec => {
    const opt = m.buying.find((b) => b.id === d.option);
    const price = d.ask.pricePerHour || opt?.perHour || 0;
    const facts: Rec[] = [{ label: 'Price per hour', value: money(price) }];
    if (opt) facts.push({ label: 'What it has', value: hasSaid(opt.has) }, { label: 'More slots', value: String(opt.slots) }, { label: 'Usable today', value: String(opt.usable) });
    return {
      id: 'power-ask', title: `Buy ${opt?.name ?? 'this'}?`, size: 'small', text: d.ask.what,
      blocks: [
        { kind: 'facts', id: 'ask-facts', items: facts },
        { kind: 'text', id: 'ask-plain', tone: 'muted', text: `${POWER_PLAIN.buy} ${opt ? opt.says : ''}`.trim() },
      ],
      actions: [
        a('ask-no', 'No', POWER_TAB_COMMANDS.no, { ask: d.ask.id }, { hint: 'Nothing is bought' }),
        a('ask-yes', 'Yes, buy it', POWER_TAB_COMMANDS.yes, { ask: d.ask.id }, { tone: 'primary', hint: `Starts paying ${money(price)} an hour` }),
      ],
      close: a('ask-close', 'Not now', POWER_TAB_COMMANDS.close, {}, { hint: 'Nothing is bought' }),
    };
  };

  async function view(args: { width?: number } = {}): Promise<{ blocks: Block[]; dialog: Rec | null }> {
    const narrow = isNarrow(args.width);
    let m: PowerModel;
    try { m = await work(); } catch (e) {
      return { blocks: [{ kind: 'state', id: 'power-away', state: 'away', title: 'The power could not be worked out', text: `${str((e as Error)?.message ?? e)} Nothing was changed. Try again in a moment.`, actions: [a('away-again', 'Try again', POWER_TAB_COMMANDS.refresh, {}, { tone: 'primary' })] }], dialog: null };
    }
    const s = m.slots;
    const onSaid = m.slotsOn === 'runpod' ? 'RunPod' : 'the VPS';
    const blocks: Block[] = [
      { kind: 'head', id: 'power-head', title: 'Power', text: POWER_PLAIN.power },
      { kind: 'toolbar', id: 'power-tools', label: 'Power', groups: [{ label: 'Slot limit', items: [
        a('refresh', 'Check again', POWER_TAB_COMMANDS.refresh, {}, { icon: 'refresh', hint: 'Read the power again and work the slot limit out again', say: true }),
        s.mode === 'own'
          ? a('automatic', 'Back to automatic', POWER_TAB_COMMANDS.automatic, {}, { icon: 'undo', tone: 'primary', hint: POWER_PLAIN.automatic })
          : a('own', 'Set my own number', POWER_TAB_COMMANDS.own, {}, { icon: 'edit', hint: POWER_PLAIN.own }),
      ] }] },
    ];
    if (problem) blocks.push({ kind: 'note', id: 'power-problem', tone: 'warning', title: problem.title, text: problem.text });
    if (unknown.length) blocks.push({ kind: 'note', id: 'power-unread', tone: 'warning', title: 'Not read this time', text: `${unknown.map((u) => SOURCE_SAID[u] ?? u).join(', ')}: what was read last is shown. Check again in a minute.` });

    /* the slot limit */
    const limitBlocks: Block[] = [
      { kind: 'facts', id: 'slot-facts', items: [
        { label: 'Slot limit', value: String(s.limit) },
        { label: 'How it is set', value: s.mode === 'own' ? 'Your own number' : 'Automatic', chip: { label: s.mode === 'own' ? 'Your own number' : 'Automatic', tone: s.mode === 'own' ? 'warning' : 'success' } },
        { label: 'Automatic would give', value: String(s.automatic) },
        { label: 'Runs out first', value: RUNS_OUT_SAID[s.runsOutFirst] ?? s.runsOutFirst },
        { label: 'Steps running now', value: `${m.power.expected.running} of ${s.limit}` },
        { label: 'Slots are on', value: onSaid },
      ] },
      { kind: 'text', id: 'slot-why', text: s.why },
      { kind: 'text', id: 'slot-plain', tone: 'muted', text: `${POWER_PLAIN.slot} ${s.mode === 'own' ? POWER_PLAIN.own : POWER_PLAIN.automatic}` },
    ];
    if (s.runsOutFirst === 'spending') limitBlocks.push({ kind: 'text', id: 'slot-spending', tone: 'muted', text: POWER_PLAIN.spending });
    if (s.runsOutFirst === 'accounts') limitBlocks.push({ kind: 'text', id: 'slot-accounts', tone: 'muted', text: POWER_PLAIN.accounts });
    if (change) {
      const verb = { added: 'was added', changed: 'was changed', stopped: 'was stopped', lost: 'was lost' }[change.what];
      limitBlocks.push({ kind: 'note', id: 'slot-again', tone: change.to < change.from ? 'warning' : '', title: 'Worked out again',
        text: `${change.name} ${verb}: the slot limit went from ${change.from} to ${change.to}.${change.to < change.from ? ` ${POWER_PLAIN.neverStops}` : ''}` });
    }
    if (s.over > 0) limitBlocks.push({ kind: 'note', id: 'slot-over', tone: 'warning', title: `${many(s.over, 'step')} over the limit`, text: `${many(s.over, 'running step')} ${s.over === 1 ? 'is' : 'are'} past the limit of ${s.limit}. None is stopped: ${s.over === 1 ? 'it finishes' : 'they finish'}, and new steps wait until there is room.` });
    if (s.tooHigh) {
      const buy = s.tooHigh.needs.buy;
      limitBlocks.push({ kind: 'note', id: 'slot-too-high', tone: 'danger', title: 'More than the power can carry', text: s.tooHigh.says,
        actions: [
          a('too-high-auto', 'Back to automatic', POWER_TAB_COMMANDS.automatic, {}, { hint: POWER_PLAIN.automatic }),
          ...(buy && o.buyer ? [a('too-high-buy', `Buy ${buy.name}`, POWER_TAB_COMMANDS.buy, { option: buy.id }, { tone: 'primary', hint: `Asks you first, with the price (${money(buy.perHour / Math.max(1, buy.count))} an hour each)` })] : []),
        ] });
    }
    if (m.gpuNote) limitBlocks.push({ kind: 'note', id: 'slot-gpu', title: 'GPUs and builds', text: m.gpuNote });
    blocks.push({ kind: 'section', id: 'power-slots', title: 'Slot limit', text: POWER_PLAIN.slot, blocks: limitBlocks });

    /* the totals and the expected use */
    const t = m.power.on;
    const e = m.power.expected;
    blocks.push({ kind: 'section', id: 'power-totals', title: `Power on ${onSaid}`, text: `${POWER_PLAIN.cpu} ${POWER_PLAIN.memory}`, blocks: [
      { kind: 'facts', id: 'totals', items: [
        { label: 'Total', value: hasSaid(t.total) },
        { label: 'Used now', value: `${many(t.used.cores, 'core')}, ${gb(t.used.memGb)} memory` },
        { label: 'Free now', value: `${many(t.free.cores, 'core')}, ${gb(t.free.memGb)} memory` },
        { label: 'Expected use', value: `${many(e.cores, 'core')}, ${gb(e.memGb)} memory`, ...(m.step.guess ? { chip: { label: 'A guess', tone: 'warning' } } : {}) },
        { label: 'Steps running and waiting', value: `${e.running} running, ${e.queued} waiting` },
        { label: 'One step uses', value: `${many(m.step.cpuCores, 'core')}, ${gb(m.step.memGb)} memory, about ${Math.max(1, Math.round(m.step.seconds / 60))} min` },
      ] },
      { kind: 'text', id: 'expected-said', text: e.says },
      { kind: 'text', id: 'step-said', tone: m.step.guess ? 'warning' : 'muted', text: `${m.step.says}${m.step.guess ? ` ${POWER_PLAIN.guess}` : ''}` },
      { kind: 'text', id: 'expected-plain', tone: 'muted', text: POWER_PLAIN.expected },
    ] });
    if (m.slotsOn === 'runpod' && m.power.vps) {
      const v = m.power.vps;
      blocks.push({ kind: 'facts', id: 'vps-totals', items: [
        { label: 'The VPS has', value: hasSaid(v.total) },
        { label: 'The VPS uses now', value: `${many(v.used.cores, 'core')}, ${gb(v.used.memGb)} memory` },
      ] });
    }

    /* the list: every pod, every GPU and every CPU, and the VPS */
    const columns = narrow
      ? [{ id: 'name', label: 'Machine', size: 'main' }, { id: 'slots', label: 'Steps', size: 'narrow', align: 'end' }]
      : [{ id: 'name', label: 'Machine', size: 'main' }, { id: 'kind', label: 'What', size: 'narrow' }, { id: 'has', label: 'What it has', size: 'wide' }, { id: 'slots', label: 'Steps at once', size: 'narrow', align: 'end' }];
    const rows: Rec[] = m.list.map((r) => {
      const isOpen = opened === r.id;
      const stateWord = r.state && r.state !== 'running' ? (r.state === 'lost' ? 'Lost' : r.state === 'stopped' ? 'Stopped' : 'Starting') : '';
      const name = { text: `${r.name}${stateWord ? ` (${stateWord})` : ''}`, sub: narrow ? `${KIND_SAID[r.kind]}: ${hasSaid(r.has)}. ${r.goodFor}` : r.goodFor };
      const slotsCell = { text: r.slots === undefined ? '' : String(r.slots), ...(r.slots === undefined && r.kind === 'gpu' ? { text: 'None', sub: 'no build steps' } : {}) };
      const cells = narrow ? [name, slotsCell] : [name, { text: KIND_SAID[r.kind] }, { text: hasSaid(r.has) }, slotsCell];
      return {
        id: `row-${slug(r.id)}`, cells, open: isOpen, selected: isOpen,
        action: a(`open-${r.id}`, isOpen ? `Close ${r.name}` : `Open ${r.name}`, POWER_TAB_COMMANDS.show, { id: r.id, toggle: true }, { hint: `${r.name}: what it has and what it is good for` }),
        menu: [a(`m-${r.id}-open`, 'Details', POWER_TAB_COMMANDS.show, { id: r.id })],
        ...(isOpen ? { detail: rowDetail(r, m) } : {}),
      };
    });
    blocks.push({
      kind: 'grid', id: 'power-list', label: 'Everything you have', columns, rows, count: many(m.list.length, 'item'),
      empty: { kind: 'state', id: 'power-none', state: 'empty', title: 'Nothing to count yet', text: 'There are no pods, and the VPS was not read. Add a tab with a pod, or buy a pod below; nothing is bought until you say yes.', actions: [a('none-again', 'Check again', POWER_TAB_COMMANDS.refresh, {}, { tone: 'primary' })] },
    });
    blocks.push({ kind: 'text', id: 'list-plain', tone: 'muted', text: `${POWER_PLAIN.pod} ${POWER_PLAIN.vps} ${POWER_PLAIN.gpu} ${POWER_PLAIN.disk}` });

    /* what buying more would give */
    const buyBlocks: Block[] = m.buying.length
      ? m.buying.map((b) => ({
        kind: 'note', id: `buy-${slug(b.id)}`, title: `${b.name}: ${b.slots > 0 ? `${many(b.slots, 'more slot')}` : 'no build slots'}, ${money(b.perHour)} an hour`,
        text: `${hasSaid(b.has)}. ${b.says}${b.perSlotHour !== null ? ` That is ${money(b.perSlotHour)} an hour a slot.` : ''}`,
        ...(o.buyer ? { actions: [a(`buy-${b.id}`, `Buy ${b.name}`, POWER_TAB_COMMANDS.buy, { option: b.id }, { ...(b.slots > 0 ? { tone: 'primary' } : {}), hint: `Asks you first, with the price: ${money(b.perHour)} an hour` })] } : {}),
      }))
      : [{ kind: 'state', id: 'buy-none', state: 'empty', title: 'Nothing on offer right now', text: 'RunPod gave no sizes to buy. Check again in a minute.' }];
    if (!o.buyer && m.buying.length) buyBlocks.push({ kind: 'text', id: 'buy-off', tone: 'muted', text: 'Buying is not available here right now; what each size would give is still shown.' });
    blocks.push({ kind: 'section', id: 'power-buy', title: 'What buying more would give', text: POWER_PLAIN.buy, blocks: buyBlocks });

    let d: Rec | null = null;
    if (dialog?.kind === 'own') d = ownDialog(dialog, m);
    else if (dialog?.kind === 'ask') d = askDialog(dialog, m);
    return { blocks, dialog: d };
  }

  return {
    view,
    last: () => model,
    async run(command, args = {}) {
      const fn = commands[command];
      if (!fn) return { ok: false, code: 'not_available', said: `The Power tab has no "${command}".` };
      try { return await fn(args as Rec); } catch (e) {
        problem = { title: 'Something did not answer', text: `${str((e as Error)?.message ?? e)} Nothing was bought or changed; try again in a minute.` };
        return { ok: false, code: 'failed', said: problem.text };
      }
    },
  };
}

/* ------------------------------------------------------------------ wiring on the app's own parts (index.ts) */

/** What the wiring needs of the RunPod guard (service/guard.ts): reads, the limit, and the one gated buy. */
export interface PowerGuard {
  listPods(): Promise<{ ok: true; data: Rec[] } | { ok: false; code: string; message: string }>;
  cpuTypes(): Promise<{ ok: true; data: Rec[] } | { ok: false; code: string; message: string }>;
  gpuTypes(): Promise<{ ok: true; data: Rec[] } | { ok: false; code: string; message: string }>;
  getLimit(): Promise<number>;
  createPod(input: Rec, y?: { yes?: string }): Promise<{ ok: true; data: Rec } | { ok: false; code: string; message: string; ask?: { id: string; what: string; perHour?: number } }>;
  no(askId: string): Promise<unknown>;
}

const pos = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const okData = async <T>(p: Promise<{ ok: true; data: T } | { ok: false; code: string; message: string }>): Promise<T> => {
  const r = await p;
  if (!r.ok) throw new Error(r.message);
  return r.data;
};

/** The sizes offered to buy: the cheapest general CPU type at 8, 16 and 32 cores, inside what RunPod sells. */
export const OFFER_CORES: readonly number[] = Object.freeze([8, 16, 32]);

/** A RunPod pod as the power model takes it: its cores and memory from its CPU type (or what RunPod says it has). */
export function podFromRunpod(p: Rec, cpus: readonly Rec[], gpus: readonly Rec[]): PodInput & { make?: Rec } {
  const cpuType = p.cpu ? cpus.find((c) => c.id === p.cpu.id) : null;
  const cores = pos(p.vcpuCount) || pos(p.cpu?.vcpuCount);
  const memGb = pos(p.memoryInGb) || (cpuType ? cores * pos(cpuType.ramGbPerVcpu) : 0);
  const g = p.gpu ? gpus.find((x) => x.id === p.gpu.id) : null;
  const count = p.gpu ? Math.max(1, Math.floor(pos(p.gpu.count) || 1)) : 0;
  const status = String(p.status ?? '');
  return {
    id: String(p.id), name: str(p.name, 80) || String(p.id), ...(cpuType ? { cpu: str(cpuType.name, 80), size: `${cores} vCPU ${cpuType.id}` } : {}),
    cores, memGb, diskGb: pos(p.disk),
    ...(count ? { gpus: Array.from({ length: count }, () => ({ name: str(g?.name ?? p.gpu.id, 80), memGb: pos(g?.memory) })) } : {}),
    ...(pos(p.cost) ? { perHour: pos(p.cost) } : {}),
    ...(p.gpu ? { make: { gpu: { id: p.gpu.id, count } } } : p.cpu ? { make: { cpu: { id: p.cpu.id, vcpuCount: cores } } } : {}),
    state: status === 'RUNNING' ? 'running' : status === 'EXITED' || status === 'TERMINATED' ? 'stopped' : 'starting',
  };
}

/** The offers: each a CPU pod RunPod sells, with its price per hour. */
export function offersFromRunpod(cpus: readonly Rec[]): Array<OfferInput & { make: Rec }> {
  const general = [...cpus].filter((c) => pos(c.price?.securePerVcpu) && pos(c.ramGbPerVcpu) && c.availability !== 'NONE')
    .sort((x, y) => pos(x.price.securePerVcpu) - pos(y.price.securePerVcpu) || String(x.id).localeCompare(String(y.id)))[0];
  if (!general) return [];
  return OFFER_CORES.filter((n) => n >= pos(general.vcpu?.min) && (!pos(general.vcpu?.max) || n <= pos(general.vcpu.max))).map((n) => ({
    id: `cpu-${slug(general.id)}-${n}`, name: `${n}-core ${str(general.name, 40) || general.id} pod`, cores: n, memGb: n * pos(general.ramGbPerVcpu),
    perHour: Math.round(n * pos(general.price.securePerVcpu) * 1000) / 1000, make: { cpu: { id: String(general.id), vcpuCount: n } },
  }));
}

/**
 * The sources on the app's own parts: the pods and the sizes from the RunPod guard, the spending limit from its most
 * per hour, what steps used from the usage store, where the slots are from Build Studio's switch (through the shell).
 * The VPS, the pipeline's steps and the Claude accounts are read through the shell when those commands answer.
 */
export function powerSources(o: { guard: PowerGuard; usage: { history(): Promise<UsageHistory> }; run?: (command: string, args?: Rec) => Promise<unknown> }): PowerSources {
  const types = async () => ({ cpus: await okData(o.guard.cpuTypes()).catch(() => [] as Rec[]), gpus: await okData(o.guard.gpuTypes()).catch(() => [] as Rec[]) });
  const viaShell = <T>(command: string, pick: (r: Rec) => T) => async (): Promise<T> => {
    if (!o.run) throw new Error('no shell');
    const r = await o.run(command, {}) as Rec;
    if (!r || r.ok === false) throw new Error(String(r?.message ?? 'not answering'));
    return pick(r);
  };
  return {
    side: viaShell('build-studio.slots.which', (r) => (r.where === 'runpod' || r.on === 'runpod' || r.side === 'runpod' ? 'runpod' : 'vps')),
    pods: async () => { const list = await okData(o.guard.listPods()); const t = await types(); return list.map((p) => podFromRunpod(p, t.cpus, t.gpus)); },
    spending: async () => { const limit = await o.guard.getLimit(); return { perHour: pos(limit) }; },
    history: () => o.usage.history(),
    offers: async () => offersFromRunpod((await types()).cpus),
  };
}

/** His slot setting, a row of the `power-state` table on axHub. */
export const SLOT_SETTING_ROW = 'slot-setting';
export function powerSlotStore(table: { get(id: string): Promise<unknown>; put(id: string, data: unknown): Promise<void> }): PowerSlotStore {
  return {
    get: () => table.get(SLOT_SETTING_ROW),
    set: (s) => table.put(SLOT_SETTING_ROW, s.mode === 'own' ? { mode: 'own', slots: s.slots } : { mode: 'automatic' }),
  };
}

/**
 * Buying through the RunPod guard: the first call only asks (the guard answers its ask, with the price per hour);
 * the pod is made only on `yes`, for that exact ask. What was asked waits in memory for this run, as the guard's ask
 * waits in its table; a restart forgets it and nothing is bought.
 */
export function powerBuyer(guard: PowerGuard): PowerBuyer {
  const waiting = new Map<string, Rec>();
  return {
    async buy(option, make) {
      if (!make || (!make.cpu && !make.gpu)) return { ok: false, code: 'invalid', message: `${option.name} cannot be bought from here: RunPod did not say how it is made. Nothing was bought.` };
      const input = { name: `power-${slug(option.id)}`.slice(0, 60), ...(make.gpu ? { gpu: make.gpu } : { cpu: make.cpu }), cloud: 'SECURE' };
      const r = await guard.createPod(input);
      if (!r.ok && r.code === 'ask' && r.ask) {
        waiting.set(r.ask.id, input);
        return { ok: false, code: 'needs_yes', message: r.ask.what, ask: { id: r.ask.id, what: r.ask.what, pricePerHour: pos(r.ask.perHour) || option.perHour } };
      }
      if (!r.ok) return { ok: false, code: r.code === 'invalid' ? 'invalid' : 'refused', message: r.message };
      return { ok: true, said: 'Bought.' };
    },
    async yes(ask) {
      const input = waiting.get(ask);
      if (!input) return { ok: false, code: 'invalid', message: 'That was already answered, or never asked.' };
      waiting.delete(ask);
      const r = await guard.createPod(input, { yes: ask });
      return r.ok ? { ok: true, said: `${str(r.data.name) || 'The pod'} is bought and starting.` } : { ok: false, code: 'refused', message: r.message };
    },
    async no(ask) { waiting.delete(ask); try { await guard.no(ask); } catch { /* it runs out by itself */ } return { ok: true }; },
  };
}

/**
 * The tab's screen, drawn through the shell: `runpod.power.view` answers the blocks and the dialog (index.ts runs it
 * on the app's power tab). The shell not answering is a state on the tab, never a broken app.
 */
export const screen: BuiltinScreen = async ({ run, width }) => {
  const r: Rec = await run(`${APP}.${POWER_TAB_COMMANDS.view}`, width ? { width } : {}).catch((e) => ({ ok: false, message: String((e as Error)?.message ?? e) }));
  if (!r.ok || !Array.isArray(r.blocks)) {
    return [{ kind: 'state', id: 'power-away', state: 'away', title: 'The power could not be read', text: `${str(r.message) || 'RunPod did not answer.'} Nothing was changed. Show the tab again in a moment.`,
      actions: [{ id: 'power-again', label: 'Try again', command: `${APP}.tab.show`, args: { tab: 'power' }, address: `view:amberx-desktop/panel:${APP}/tab:power/button:power-again`, tone: 'primary' }] }];
  }
  return { blocks: r.blocks as Block[], dialog: (r.dialog as Rec | null) ?? null };
};
