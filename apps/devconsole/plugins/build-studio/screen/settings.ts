/**
 * Build Studio's screen, Settings: who drives the builds, and the pipeline with its brake and the switch for RunPod
 * slots or VPS slots (the same switch the orchestrator shows over the step slots: `switchBlocks`).
 */
import { CONTRACT } from '../contract';
import * as D from '../driver';
import * as M from '../model';
import { shortStamp } from '../orchorder';
import * as P from '../pipeline';
import { knobOf } from '../rows';
import { PLUGIN, pageHead, str, s, act, statusChip, mut } from './shared';
import type { Rec, ScreenDeps, Draw } from './shared';
import type { PluginContext } from '../../../../../framework/core/amberx-plugin-contract';
import { RUNPOD_SETTINGS_COMMAND, RUNPOD_SETTINGS_LABEL, createSwitch, type CheckView, type SlotsSwitchEngine, type SwitchState } from '../switch';
import type { SlotLimitAnswer, SlotLimiter } from '../slotlimit';

/* eslint-disable @typescript-eslint/no-explicit-any */

/* ------------------------------------------------------------------ the switch: RunPod slots or VPS slots */

const made = new WeakMap<PluginContext, SlotsSwitchEngine>();
/**
 * The switch the screens and the voice commands read and change: the pipeline's own when the plugin hands it over
 * (`deps.slotsSwitch`), else one made on the store (the same setting, the same rows on axHub; it does not know how
 * RunPod is answering until the pipeline's pool is handed over with it).
 */
export function switchOf(deps: ScreenDeps, ctx: PluginContext): SlotsSwitchEngine {
  const given = deps.slotsSwitch?.(ctx);
  if (given) return given;
  let sw = made.get(ctx);
  if (!sw) made.set(ctx, (sw = createSwitch({ store: deps.store(ctx), notify: (n) => ctx.run('phone-connect.tell', n as unknown as Record<string, unknown>) })));
  return sw;
}

const usd = (n: number) => M.usdSaid(Math.round(n * 100) / 100);
const SIDE_OF = (st: SwitchState, id: string) => st.sides.find((x) => x.id === id)!;

/** What every technical word of the switch means, in one plain line each. */
export const SWITCH_WORDS = Object.freeze([
  'A slot is one place where a build step runs. More slots means more steps at the same time.',
  'The VPS is your own server on Hostinger: steps there cost nothing extra.',
  'A build pod is a computer rented on RunPod by the hour. One holds several slots, and it stops by itself after 10 minutes with nothing to do.',
  'Switching never stops a step that is running: it finishes where it started. Only new steps go to the other side.',
]);

/** What the RunPod press asks before it turns RunPod on: this is the yes for its build pods to start, with the price. */
export function runpodQuestion(st: SwitchState): string {
  const rp = SIDE_OF(st, 'runpod');
  const limit = st.mostPerDay > 0 ? `at most ${usd(st.mostPerDay)} a day (the most per day)` : 'but no most-per-day limit is set yet, so new steps wait until you set one';
  const c = st.check;
  const first = c && c.state !== 'passed' ? ` First it is checked: one small build pod (${c.priceSaid}) runs one tiny step for a few minutes and is stopped again. RunPod is on only if that worked; until then steps run on the VPS.` : '';
  return `Turn RunPod slots on? This is your yes for RunPod build pods to start: ${rp.slots} slot${s(rp.slots)} on ${rp.pods} build pod${s(rp.pods)}, ${rp.perHourSaid}, ${limit}.${first} Steps that are running finish where they are.`;
}

const PART_TONE: Record<string, string> = { passed: 'success', failed: 'danger', running: 'accent', skipped: 'muted', todo: 'muted' };

/** The button to RunPod's settings (the one place the Connect screen shows). Shown, never pressed by itself. */
export const runpodSettingsButton = (): Rec => ({ id: 'runpod-settings', label: RUNPOD_SETTINGS_LABEL, command: RUNPOD_SETTINGS_COMMAND, hint: 'RunPod\'s settings, where its key is put in' });

/**
 * The RunPod check, in the switch's place: what it needs first (the key, with the button to RunPod's settings; the
 * most per day, asked for right there), each part as it goes in plain words with the price, and passed (when it was
 * last checked) or failed (which part, what to do; RunPod stays on the VPS). Nothing before it ever ran: no blocks.
 */
export function checkBlocks(c: CheckView | undefined, st: SwitchState): Rec[] {
  if (!c || c.state === 'none') return [];
  if (c.state === 'needs') {
    const blocks: Rec[] = [{ kind: 'note', id: 'runpod-check', tone: 'warning', title: c.title, text: c.said, ...(c.needs.key ? { actions: [runpodSettingsButton()] } : {}) }];
    if (c.needs.limit) {
      blocks.push({ kind: 'form', id: 'runpod-check-limit', label: 'The most RunPod may cost a day',
        fields: [{ id: 'mostPerDay', arg: 'value', kind: 'number', label: `Most per day, in dollars (up to ${M.usdSaid(CONTRACT.slotsSwitch.mostPerDay.max)})`, value: st.mostPerDay, wide: true,
          hint: 'Needed before RunPod is checked or turned on. Once it is set, the check goes on by itself.',
          save: act('check-day-limit', 'Set the most per day', 'slots.day-limit', {}, { say: true }) }] });
    }
    return blocks;
  }
  const tone = c.state === 'passed' ? 'success' : c.state === 'failed' ? 'danger' : 'accent';
  const again = act('runpod-check-again', c.state === 'failed' ? 'Check RunPod again' : 'Check RunPod now', 'slots.check', {}, { say: true, hint: `Runs one tiny step on one small build pod (${c.priceSaid}), then stops it` });
  const items: Rec[] = c.parts.map((p) => ({ label: p.label, value: p.said || p.stateSaid, chip: { label: p.stateSaid, tone: PART_TONE[p.state] ?? 'muted', ...(p.state === 'running' ? { anim: 'building' } : {}) } }));
  items.push({ label: 'The check pod costs', value: `${c.priceSaid[0]!.toUpperCase()}${c.priceSaid.slice(1)}${c.cost > 0 ? `; this check cost ${c.costSaid}` : ''}. It is always stopped when the check is over.` });
  if (c.lastChecked) items.push({ label: 'Last checked', value: c.lastChecked });
  return [
    { kind: 'note', id: 'runpod-check', tone, title: c.title, text: c.said, ...(c.state === 'passed' || c.state === 'failed' ? { actions: [again] } : {}) },
    ...(c.state === 'failed' && c.todo ? [{ kind: 'note', id: 'runpod-check-todo', tone: 'warning', title: 'What to do', text: c.todo }] : []),
    { kind: 'facts', id: 'runpod-check-parts', label: 'The RunPod check, part by part', items },
  ];
}

/** The title of the switch, in words: which is on and whether new steps wait. */
export function switchTitle(st: SwitchState): string {
  if (st.where === 'vps') return 'VPS slots are on';
  if (st.waiting) return 'RunPod slots are on: new steps wait';
  if (st.usingVps) return 'RunPod slots are on: RunPod is down, new steps use the VPS';
  return 'RunPod slots are on';
}

/**
 * The switch, as it is drawn in Settings → Pipeline and over the step slots: the same blocks in both places, from
 * the same state, so they always show the same. `where` only adds the way to the other place.
 */
export function switchBlocks(st: SwitchState, where: 'settings' | 'slots'): Rec[] {
  const vps = SIDE_OF(st, 'vps');
  const rp = SIDE_OF(st, 'runpod');
  const tone = st.waiting ? 'warning' : st.usingVps ? 'warning' : st.where === 'runpod' ? 'success' : '';
  const presses: Rec[] = [
    act('slots-vps', 'VPS slots', 'slots.vps', {}, { on: st.where === 'vps', say: true, hint: `${vps.help} ${vps.slots} slot${s(vps.slots)}, ${vps.perHourSaid}. Steps that are running finish where they are.` }),
    act('slots-runpod', 'RunPod slots', 'slots.runpod', {}, { on: st.where === 'runpod', say: true, hint: `${rp.help} ${rp.slots} slot${s(rp.slots)} on ${rp.pods} build pod${s(rp.pods)}, ${rp.perHourSaid}.`, ...(st.where === 'runpod' ? {} : { confirm: runpodQuestion(st) }) }),
  ];
  const facts: Rec[] = [
    { label: 'On now', value: st.where === 'vps' ? 'VPS slots: steps run on your own server.' : 'RunPod slots: steps run on build pods rented by the hour.', chip: st.where === 'vps' ? { label: 'VPS', tone: 'success' } : st.waiting ? { label: 'RunPod, waiting', tone: 'warning' } : { label: 'RunPod', tone: 'success' } },
    { label: 'Slots', value: `${st.slots} slot${s(st.slots)}${st.where === 'runpod' ? ` on ${st.pods} build pod${s(st.pods)}` : ''}. That many steps can run at the same time.` },
    { label: 'Cost an hour while building', value: `${st.where === 'vps' ? 'Nothing extra: the VPS is paid for already.' : `${rp.perHourSaid[0]!.toUpperCase()}${rp.perHourSaid.slice(1)}, with every slot in use.`}${st.perHourNow > 0 ? ` Build pods running right now cost ${usd(st.perHourNow)} an hour.` : ''}` },
    ...(st.where === 'vps' ? [{ label: 'With RunPod slots', value: `${rp.slots} slot${s(rp.slots)} on ${rp.pods} build pod${s(rp.pods)}, ${rp.perHourSaid}.` }] : []),
    { label: 'Most per day', value: st.today.set ? `${usd(st.mostPerDay)} a day for build pods (UTC day). ${usd(st.today.spent)} spent today, ${usd(st.today.left)} left.` : 'Not set. RunPod slots wait until it is; the VPS does not need it.', ...(st.today.reached ? { chip: { label: 'Reached', tone: 'danger' } } : {}) },
    { label: 'Running now', value: `${st.running.vps} step${s(st.running.vps)} on the VPS, ${st.running.runpod} on RunPod.` },
  ];
  const blocks: Rec[] = [
    { kind: 'note', id: 'slots-switch', tone, title: switchTitle(st), text: st.line, actions: presses },
    ...checkBlocks(st.check, st),
    ...(st.waiting || st.usingVps ? [{ kind: 'note', id: 'slots-switch-why', tone: st.code === 'day_limit' ? 'danger' : 'warning', title: st.usingVps ? 'RunPod is down' : st.code === 'day_limit' ? 'The most per day is reached: new steps wait' : 'New steps wait', text: st.why }] : []),
    { kind: 'facts', id: 'slots-switch-facts', items: facts },
    { kind: 'text', id: 'slots-switch-words', text: SWITCH_WORDS.join(' ') },
  ];
  if (where === 'slots') blocks.push({ kind: 'actions', id: 'slots-switch-more', items: [act('slots-settings', 'The fallback and the most per day', 'go', { to: 'pipeline' }, { hint: `"${st.fallbackLabel}" and the most per day are in Settings, Pipeline` })] });
  return blocks;
}

/** The fallback and the most-per-day limit, as fields that save by themselves (Settings → Pipeline only). */
export function switchForm(st: SwitchState): Rec {
  return {
    kind: 'form', id: 'slots-switch-settings', label: 'RunPod slots: the fallback and the most per day',
    fields: [
      { id: 'fallbackToVps', arg: 'on', kind: 'check', label: st.fallbackLabel, value: st.fallbackToVps, wide: true,
        hint: `${CONTRACT.slotsSwitch.fallbackToVps.help} "Down" means RunPod has no key, no credit, or is not answering.`,
        save: act('fallback', `Turn "${st.fallbackLabel}" on or off`, 'slots.fallback', {}, { say: true }) },
      { id: 'mostPerDay', arg: 'value', kind: 'number', label: `Most per day, in dollars (0 = not set, up to ${M.usdSaid(CONTRACT.slotsSwitch.mostPerDay.max)})`, value: st.mostPerDay, wide: true,
        hint: CONTRACT.slotsSwitch.mostPerDay.help,
        save: act('day-limit', 'Set the most per day', 'slots.day-limit', {}, { say: true }) },
    ],
  };
}

/** The switch's section of Settings → Pipeline. */
export function switchSection(st: SwitchState): Rec {
  return { kind: 'section', id: 'slots-switch', title: 'Where the steps run: VPS or RunPod', text: 'One switch, the same one as over the step slots in the Orchestrator.', blocks: [...switchBlocks(st, 'settings'), switchForm(st)] };
}

/* ------------------------------------------------------------------ the step slots: the number worked out from the power
 *
 * The same number the pipeline runs by and the RunPod app's Power tab shows: both read `../slotlimit.ts`. The screen is
 * handed the limiter (`slotLimit` on its deps, the pipeline's own); with none handed over the step slots are still the
 * number set by hand in Build Studio's settings (1 to 12), and the control says so instead of making a number up.
 */

/** What the screen asks of the slot limit: the number in force, his own number, and back to automatic. */
export type SlotLimitControl = Pick<SlotLimiter, 'now' | 'setOwn' | 'automatic'>;
/** The screen's deps with the slot limit the pipeline runs by (not given = not handed over yet). */
export type LimitDeps = ScreenDeps & { slotLimit?(ctx: PluginContext): SlotLimitControl | null | undefined };

export function limiterOf(deps: ScreenDeps, ctx: PluginContext): SlotLimitControl | null {
  try { return (deps as LimitDeps).slotLimit?.(ctx) ?? null; } catch { return null; }
}

/** The slot limit in force, or null when none is handed over or it cannot be worked out now. */
export async function slotLimitNow(deps: ScreenDeps, ctx: PluginContext): Promise<SlotLimitAnswer | null> {
  const l = limiterOf(deps, ctx);
  if (!l) return null;
  try { return await l.now(); } catch { return null; }
}

const gb = (n: number) => `${Math.round(n * 10) / 10} GB`;

/** What is kept on the VPS for the live apps, in one line ('' when it is not known). */
export function vpsRoomSaid(l: SlotLimitAnswer): string {
  const k = l.vps?.keeps;
  if (!k) return 'Room is always kept on the VPS for the live apps on it.';
  return `Room is always kept on the VPS for the live apps on it: ${k.cores} core${s(k.cores)} and ${gb(k.memGb)} are never used by steps.`;
}

/** The top of his own number on the side the slots are on, in words. */
export function ownTopSaid(l: Pick<SlotLimitAnswer, 'on' | 'top'>): string {
  return l.top === null ? 'No fixed top on RunPod: the power of the pods says how many.' : `On the VPS it stops at ${l.top}.`;
}

/** The step slots control: the number, automatic or his own, where it came from, and the field for his own number. */
export function slotLimitBlocks(l: SlotLimitAnswer | null, handSet: number): Rec[] {
  if (!l) {
    return [
      { kind: 'note', id: 'slot-limit', tone: '', title: `${handSet} step slot${s(handSet)}: set by hand`,
        text: 'The slot limit is not worked out from the power yet, so the step slots are the number in Build Studio\'s settings (1 to 12). Once the pipeline hands it over, this shows the worked-out number and why.',
        actions: [{ id: 'slot-limit-settings', label: 'Change the step slots in settings', command: 'amberx.settings.show', args: { owner: PLUGIN }, hint: 'The step slots are one of Build Studio\'s settings' }] },
    ];
  }
  const own = l.mode === 'own';
  const high = own && !!l.tooHigh;
  const facts: Rec[] = [
    { label: 'Step slots', value: `${l.limit}. That many steps can run at the same time on ${M.SLOTS_SIDE_SAID[l.on]}.`, chip: own ? { label: 'Your number', tone: high ? 'warning' : 'accent' } : { label: 'Automatic', tone: 'success' } },
    { label: 'Where it came from', value: l.from },
    ...(own ? [{ label: 'Automatic would give', value: `${l.automatic}. ${l.why}`.trim() }] : [{ label: 'What runs out first', value: `${M.RUNS_OUT_SAID[l.runsOutFirst] ?? l.runsOutFirst}${l.guess ? ' (a guess until enough steps were measured)' : ''}.` }]),
    { label: 'Top', value: ownTopSaid(l) },
    ...(l.on === 'vps' ? [{ label: 'Live apps', value: vpsRoomSaid(l) }] : []),
    { label: 'Running now', value: `${l.running} step${s(l.running)}, ${l.free} more may start.` },
  ];
  const back = act('slot-limit-auto', 'Back to automatic', 'slots.limit.automatic', {}, { say: true, hint: 'Let the power say how many steps run at once again' });
  const blocks: Rec[] = [
    { kind: 'note', id: 'slot-limit', tone: high ? 'warning' : l.limit === 0 ? 'warning' : '', title: `${l.limit} step slot${s(l.limit)}: ${own ? 'your number' : 'automatic'}`, text: l.from, ...(own ? { actions: [back] } : {}) },
    ...(high ? [{ kind: 'note', id: 'slot-limit-too-high', tone: 'warning', title: 'Your number is more than the power can carry', text: l.tooHigh }] : []),
    ...(l.over > 0 ? [{ kind: 'note', id: 'slot-limit-over', tone: 'warning', title: 'More steps run than the limit', text: `${l.over} running step${s(l.over)} over the limit ${l.over === 1 ? 'finishes' : 'finish'}: a lower limit never stops a running step. New steps wait until fewer than ${l.limit} run.` }] : []),
    ...(l.unknown.length ? [{ kind: 'note', id: 'slot-limit-unknown', tone: 'warning', title: 'Not everything could be read', text: `It kept what it last knew of: ${l.unknown.join(', ')}. It is worked out again on its own.` }] : []),
    { kind: 'facts', id: 'slot-limit-facts', items: facts },
    { kind: 'form', id: 'slot-limit-own', label: 'Your own number of step slots',
      fields: [{ id: 'own', arg: 'value', kind: 'number', label: `Your own number (from ${M.OWN_SLOTS_MIN}${l.top === null ? '' : ` to ${l.top}`})`, value: own ? l.own : l.automatic, wide: true,
        hint: `It takes the place of automatic. ${ownTopSaid(l)} When it is more than the power can carry, it says so and what would be needed. Lowering it never stops a running step: new ones wait.`,
        save: act('slot-limit-set', 'Set your own number of step slots', 'slots.limit.set', {}, { say: true }) }] },
  ];
  return blocks;
}

/** The step slots section (Settings → Pipeline and over the slots in the Orchestrator: the same blocks). */
export function slotLimitSection(l: SlotLimitAnswer | null, handSet: number): Rec {
  return { kind: 'section', id: 'slot-limit', title: 'Step slots: how many steps run at once', text: 'The same number the pipeline runs by and the RunPod app\'s Power tab shows.', blocks: slotLimitBlocks(l, handSet) };
}

export function driverSection(d: Draw, deps: ScreenDeps): Rec[] {
  const v = D.view(d.doc);
  const take = act('take', 'Switch the driver over', 'driver.take', {}, { tone: 'primary', say: true, confirm: 'Switch the driver over? From then on this Build Studio drives the builds, and the old pipeline must stay off.', ...(v.on || v.canSwitch ? {} : { disabled: String(v.blocked) }) });
  const release = act('release', 'Hand the driver back', 'driver.release', {}, { say: true, confirm: 'Hand the driver back to the old Build Studio? This one stops driving and only shows the builds.', ...(v.on && !v.canSwitch ? { disabled: String(v.blocked) } : {}) });
  const log: Rec[] = (v.log as Rec[]).slice(0, 20);
  return [
    pageHead(d, 'Who drives the builds', 'Only one Build Studio drives the builds: the old one, or this one. One switch hands them over, and back.', [], v.on ? 'This one drives' : 'The old one drives'),
    { kind: 'note', id: 'driver', tone: v.on ? 'success' : 'warning', title: v.on ? 'This Build Studio drives the builds' : 'The old Build Studio drives the builds', text: deps.driverSaid(d.doc), actions: [v.on ? release : take] },
    { kind: 'section', id: 'driver-facts', title: 'The driver', blocks: [{ kind: 'facts', items: [
      { label: 'Driver', value: String(v.name), chip: { label: v.on ? 'On here' : 'Off here', tone: v.on ? 'success' : 'warning' } },
      ...(v.at ? [{ label: 'Since', value: `${shortStamp(v.at)}${v.by ? ` (${v.by})` : ''}` }] : []),
      ...(v.sync ? [{ label: 'Last reading of the old one', value: `${shortStamp(v.sync.at)}: ${v.sync.plans} plan${s(v.sync.plans)} and build${s(v.sync.plans)}, ${v.sync.building} building, ${v.sync.queued} queued` }] : [{ label: 'Last reading of the old one', value: 'Not read yet' }]),
      ...(v.blocked ? [{ label: v.on ? 'Before handing back' : 'Before the switch', value: String(v.blocked) }] : []),
    ] }] },
    ...(log.length ? [{ kind: 'section', id: 'driver-log', title: 'Hand-overs', blocks: [{ kind: 'grid', id: 'driver-log', label: 'Hand-overs', columns: [{ id: 'what', label: 'What', size: 'main' }, { id: 'when', label: 'When', size: 'narrow' }],
      rows: log.map((e, i) => ({ id: `d${i}`, cells: [{ text: e.to === 'new' ? 'Switched over to this Build Studio' : 'Handed back to the old Build Studio', sub: [e.by ? `by ${e.by}` : '', str(e.why, 200)].filter(Boolean).join(' · ') }, { text: shortStamp(e.at) }] })) }] }] : []),
  ];
}

export async function pipelineSection(d: Draw, deps: ScreenDeps): Promise<Rec[]> {
  const { doc } = d;
  const pipe = P.status(doc.pipeline);
  const brake = M.control(doc);
  const log = await deps.store(d.ctx).knobLog();
  const settings = { id: 'settings', label: 'Change these in settings', command: 'amberx.settings.show', args: { owner: PLUGIN }, hint: 'Builds at once, step slots, the queue limit, the step time cap and the loop check are Build Studio\'s settings' };
  const loop = brake.loopCheck;
  const sw = await switchOf(deps, d.ctx).state();
  const lim = await slotLimitNow(deps, d.ctx);
  const slots = lim ? { total: lim.limit, used: Math.max(lim.running, brake.stepSlots.used) } : brake.stepSlots;
  return [
    pageHead(d, 'Pipeline and brake', 'The pipeline builds what is queued. The brake says how much runs at once; its numbers are settings.', [], brake.paused ? 'Paused' : pipe.state === 'off' ? 'Pipeline off' : `Pipeline ${pipe.state}`),
    switchSection(sw),
    slotLimitSection(lim, brake.stepSlots.total),
    { kind: 'section', id: 'pipeline', title: 'Pipeline', blocks: [
      { kind: 'facts', items: [
        { label: 'Pipeline', value: pipe.label, chip: pipe.state === 'off' ? { label: 'Off', tone: 'muted' } : { label: pipe.state[0]!.toUpperCase() + pipe.state.slice(1), ...(pipe.state === 'working' ? { anim: 'building' } : pipe.state === 'stuck' || pipe.state === 'error' ? { tone: 'danger' } : { tone: 'success' }) } },
        ...(pipe.note ? [{ label: 'It says', value: pipe.note }] : []), ...(pipe.at ? [{ label: 'Heard from', value: shortStamp(pipe.at) }] : []),
      ] },
      { kind: 'actions', id: 'pipeline-acts', items: [
        brake.paused ? mut(d, act('resume', 'Resume the pipeline', 'resume', {}, { tone: 'primary', say: true })) : mut(d, act('pause', 'Pause the pipeline', 'dialog', { dialog: 'pause' })),
        act('time-check', 'Check the step times', 'time-check', {}, { say: true, hint: 'Ask about steps over their time cap and stop one stuck in a loop' }),
      ] },
    ] },
    { kind: 'section', id: 'brake', title: 'The brake', actions: [settings], blocks: [{ kind: 'facts', items: [
      { label: 'Pipeline', value: brake.paused ? `Paused${brake.why ? `: ${brake.why}` : ''}` : 'Running', chip: brake.paused ? { label: 'Paused', tone: 'warning' } : { label: 'Running', tone: 'success' } },
      { label: 'Builds at once', value: `${brake.cap} (${brake.active} running, ${brake.room} more may start)` },
      { label: 'Step slots', value: `${slots.total} (${slots.used} in use)${lim ? `, ${lim.mode === 'own' ? 'your number' : 'automatic'}` : ''}` },
      { label: 'Queue limit', value: `${brake.queueLimit.limit} (${brake.queueLimit.count} queued)` },
      { label: 'Step time cap', value: `${brake.stepCap.minutes} minutes, then a step is asked about; it is never stopped just for running long` },
      { label: 'Loop check', value: `Stopped after the same thing ${loop.repeats} times in a row, the same error ${loop.errors} times, or ${loop.stallMinutes} minutes with no progress` },
    ] }] },
    ...(log.length ? [{ kind: 'section', id: 'brake-log', title: 'Changes to the numbers', blocks: [{ kind: 'grid', id: 'brake-log', label: 'Changes to the numbers', columns: [{ id: 'what', label: 'What', size: 'main' }, { id: 'when', label: 'When', size: 'narrow' }],
      rows: [...log].reverse().slice(0, 20).map((c, i) => ({ id: `k${i}`, cells: [{ text: `${knobOf(c.key)?.label ?? c.key}: ${c.from} to ${c.to}`, sub: [c.by ? `by ${c.by}` : '', c.why].filter(Boolean).join(' · ') }, { text: shortStamp(c.at) }] })) }] }] : []),
    { kind: 'section', id: 'statuses', title: 'Statuses and who moves them', blocks: [{ kind: 'grid', id: 'statuses', label: 'Statuses', columns: [{ id: 'status', label: 'Status', size: 'narrow' }, { id: 'help', label: 'What it means', size: 'main' }],
      rows: CONTRACT.statuses.map((x) => ({ id: x.id, cells: [{ chip: statusChip({ status: x.id, finishedAt: '' }, d.at) }, { text: x.help, sub: x.by === 'studio' ? 'Moved by you' : 'Moved by the pipeline' }] })) }] },
  ];
}
