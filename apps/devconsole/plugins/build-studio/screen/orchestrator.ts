/**
 * Build Studio's screen: the step slots as badges (each saying where its step runs, VPS or RunPod, under the switch
 * for RunPod slots or VPS slots), the builds of a lane (the Orchestrator and the test lane), and the queue.
 */
import { CONTRACT } from '../contract';
import * as D from '../driver';
import * as M from '../model';
import { defaultOrder, queuedAt, shortStamp } from '../orchorder';
import * as P from '../pipeline';
import { itemRow } from './plan-detail';
import { itemMenu } from './plan-menu';
import { PLUGIN, BUILD_FILTERS, FILTER_LABEL, str, s, cut, ms, span, act, statusChip, typeLabel, appName, mut, inFilter } from './shared';
import type { Rec, Draw, ScreenDeps } from './shared';
import { slotLimitNow, slotLimitSection, switchBlocks, switchOf } from './settings';
import type { SwitchState } from '../switch';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * What a step slot is doing, in words: the badge, its ticker and the dialog's row. A slot in use says where its step
 * runs (as it was placed when it started: the switch never moves it); a free one where the next step goes (`on`).
 */
export function slotViews(d: Draw, on: M.SlotsSide = M.SLOTS_SIDE_DEFAULT): Rec[] {
  const rep = P.slotsReport(d.doc, M.stepSlots(d.doc), on);
  const slots: Rec[] = rep.slots;
  return slots.map((r) => {
    if (r.empty) return { slot: r.slot, free: true, text: 'free', next: r.next, nextSaid: r.nextSaid };
    const it = d.doc.items.find((x) => x.id === r.id);
    const total = it ? M.runSteps(it).length : 0;
    const st = it ? M.runSteps(it).find((x) => x.id === r.step) : null;
    const chip = it ? statusChip(it, d.at) : { label: 'Running', anim: 'running' };
    const anim = st?.kill ? 'fixing' : chip.anim && chip.anim !== 'failed' ? chip.anim : 'running';
    const ran = span(d.at - ms(r.since));
    return {
      slot: r.slot, free: false, id: r.id, step: r.step, n: r.n, total, title: r.title, stepTitle: r.stepTitle, lane: r.lane, model: r.model, since: r.since, result: r.result, anim, st, it,
      where: r.where, whereSaid: r.whereSaid, pod: r.pod,
      text: `${r.whereSaid} · s${r.n}/${total} · ${cut(String(r.title), 24)}`,
      ticker: `step ${r.n} of ${total}: ${r.stepTitle} · ${r.title} · runs on ${r.whereSaid}${r.pod ? ` (${r.pod})` : ''} · ${M.modelLabel(r.model)} · ${chip.label.toLowerCase()} · ${ran}${st?.overtime ? ' · running long' : ''}${st?.kill ? ' · asked to stop' : ''}`,
      ran,
    };
  });
}
export const slotBadges = (d: Draw, on: M.SlotsSide = M.SLOTS_SIDE_DEFAULT): Rec => ({
  kind: 'badges', id: 'slots', label: 'Step slots',
  items: slotViews(d, on).map((v) => ({
    id: `slot-${v.slot}`, label: `${v.slot}`, text: v.text, ...(v.free ? {} : { ticker: v.ticker, anim: v.anim }),
    action: act(`slot-${v.slot}`, 'Open the step slots', 'slots', { slot: v.slot }, { hint: v.free ? `Slot ${v.slot} is free; the next step goes to ${v.nextSaid}` : `Slot ${v.slot}: ${v.ticker}` }),
  })),
});

/** The switch for RunPod slots or VPS slots over the step slots: the same blocks as in Settings → Pipeline. */
export const slotsSwitch = (sw: SwitchState): Rec => ({ kind: 'section', id: 'slots-switch', title: 'Where the steps run: VPS or RunPod', blocks: switchBlocks(sw, 'slots') });

export async function buildsSection(d: Draw, lane: 'live' | 'test', deps?: ScreenDeps): Promise<Rec[]> {
  const sw = lane === 'live' && deps ? await switchOf(deps, d.ctx).state() : null;
  // the slot limit the pipeline runs by (slotlimit.ts), put on a copy of the document so the slots read it
  const lim = lane === 'live' && deps ? await slotLimitNow(deps, d.ctx) : null;
  if (lim) d = { ...d, doc: M.withSlotLimit({ ...d.doc }, lim) };
  const { doc, view } = d;
  const q = M.queue(doc, lane);
  const brake = M.control(doc, lane);
  const pipe = P.status(doc.pipeline);
  const picked = lane === 'live' ? view.builds.status : [];
  const all = M.inLane(doc, lane).filter((it) => it.status !== 'planned');
  const shown = defaultOrder(all.filter((it) => inFilter(it, picked)).map((it) => ({ ...it, id: it.id, status: it.status, queueRank: it.queueRank })), q.map((it) => it.id)) as unknown as M.Item[];
  const open = d.live.item ? doc.items.find((it) => it.id === d.live.item && M.laneOf(it) === lane && it.status !== 'planned') : null;
  const rows = open && !shown.some((it) => it.id === open.id) ? [open, ...shown] : shown;
  const count = (st: string) => all.filter((it) => inFilter(it, [st])).length;
  const going = all.filter((it) => M.IN_PIPELINE.has(it.status)).length;
  const slots = M.stepSlots(doc);
  const head = lane === 'live'
    ? { kind: 'head', id: 'head', title: 'Orchestrator', eyebrow: brake.paused ? 'Paused' : going ? `${going} running` : q.length ? `${q.length} queued` : 'Nothing running', text: `${going} of ${brake.cap} build${s(brake.cap)} running, ${q.length} queued of ${brake.queueLimit.limit}. Step slots: ${slots.used} of ${slots.total} in use${lim ? ` (${lim.mode === 'own' ? 'your number' : 'automatic'})` : ''}.${D.drives(doc) && pipe.state === 'off' ? ' No pipeline is running: queued builds wait in queue order.' : pipe.state !== 'off' ? ` ${pipe.label} is ${pipe.state}.` : ''}` }
    : { kind: 'head', id: 'head', title: 'Test lane', eyebrow: brake.paused ? 'Paused' : going ? `${going} running` : 'Nothing running', text: `${CONTRACT.lanes.list.find((x) => x.id === 'test')!.help} ${going} running, ${q.length} queued.`,
      actions: [brake.paused ? mut(d, act('resume', 'Resume the test lane', 'test-lane.resume', {}, { say: true, tone: 'primary' })) : mut(d, act('pause', 'Pause the test lane', 'test-lane.pause', {}, { say: true }))] };
  const cols = d.narrow
    ? [{ id: 'build', label: 'Build', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }]
    : [{ id: 'build', label: 'Build', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }, { id: 'steps', label: 'Steps', size: 'narrow' }, { id: 'time', label: 'Time', size: 'narrow' }, { id: 'pr', label: 'PR', size: 'narrow' }, { id: 'when', label: 'Since', size: 'narrow' }].filter((c) => !view.builds.hidden.includes(c.id));
  return [
    head,
    ...(lane === 'test' && brake.paused ? [{ kind: 'note', id: 'test-paused', tone: 'warning', title: 'The test lane is paused', text: `No test build starts; one already started carries on.${brake.why ? ` Why: ${brake.why}.` : ''}` }] : []),
    ...(sw ? [slotsSwitch(sw)] : []),
    ...(lane === 'live' && deps ? [slotLimitSection(lim, slots.total)] : []),
    ...(lane === 'live' ? [slotBadges(d, sw?.where), { kind: 'toolbar', id: 'builds', label: 'Filter the builds', groups: [
      { label: 'Status', caption: 'Status', items: BUILD_FILTERS.map((st) => act(`status-${st}`, `${FILTER_LABEL[st]} ${count(st)}`, 'filter', { list: 'builds', key: 'status', value: st }, { on: picked.includes(st), hint: `Show the builds that are ${FILTER_LABEL[st]!.toLowerCase()}` })) },
      { label: 'Pipeline', items: [brake.paused ? mut(d, act('resume', 'Resume', 'resume', {}, { say: true, hint: 'Let builds start again' })) : mut(d, act('pause', 'Pause', 'dialog', { dialog: 'pause' }, { hint: 'Nothing new starts; builds already started carry on' }))] },
    ] }] : []),
    { kind: 'grid', id: lane === 'live' ? 'builds' : 'test-builds', label: lane === 'live' ? 'Builds' : 'Test builds', columns: cols, rows: rows.map((it) => itemRow(d, it, lane === 'live' ? 'builds' : 'test-lane')),
      count: `${rows.length} of ${all.length} build${s(all.length)}`,
      empty: all.length
        ? { kind: 'state', state: 'empty', title: 'Nothing matches', text: 'No build is in the statuses picked above. Pick another status to see the rest.', actions: [act('clear', 'Show what is going on', 'filter.clear', { list: 'builds' }, { tone: 'primary' })] }
        : { kind: 'state', state: 'empty', title: lane === 'live' ? 'No builds yet' : 'No test builds yet', text: lane === 'live' ? 'A plan becomes a build when it is sent to pending or to the queue. Send one from Plans.' : 'Send a plan to the test lane from its menu in Plans: a real build through the real pipeline that never lands on main.', actions: [act('plans', 'Go to the plans', 'go', { to: 'plans' }, { tone: 'primary' })] },
    },
  ];
}

export function queueSection(d: Draw): Rec[] {
  const { doc } = d;
  const q = M.queue(doc);
  const limit = M.queueLimit(doc);
  const held: Rec[] = M.control(doc).held ?? [];
  return [
    { kind: 'head', id: 'head', title: 'Queue', eyebrow: limit.count >= limit.limit ? 'Full' : limit.count ? `${limit.count} queued` : 'Empty', text: `${limit.count} of ${limit.limit} queued. Builds start from the top; an emergency send goes to the front. The limit is in Build Studio settings.`,
      actions: [{ id: 'settings', label: 'Queue limit', command: 'amberx.settings.show', args: { owner: PLUGIN }, hint: 'The queue limit is one of Build Studio\'s settings' }] },
    { kind: 'grid', id: 'queue', label: 'Queue',
      columns: d.narrow ? [{ id: 'build', label: 'Build', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }] : [{ id: 'place', label: 'Place', size: 'narrow', align: 'end' }, { id: 'build', label: 'Build', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }, { id: 'queued', label: 'Queued', size: 'narrow' }, { id: 'waiting', label: 'Waiting', size: 'narrow' }],
      rows: q.map((it, i) => {
        const why = held.find((h) => h.id === it.id);
        const sub = [typeLabel(it.type), appName(doc, it.app), why?.why ? `waits: ${str(why.why, 160)}` : ''].filter(Boolean).join(' · ');
        return {
          id: it.id, cells: d.narrow ? [{ text: `${i + 1}. ${it.title}`, sub }, { chip: statusChip(it, d.at) }] : [{ text: String(i + 1) }, { text: it.title, sub }, { chip: statusChip(it, d.at) }, { text: shortStamp(queuedAt(it as Rec)) }, { text: span(d.at - ms(it.sentAt || it.statusAt)) }],
          action: act('open', 'Open the build', 'plan', { id: it.id, in: 'builds' }), menu: itemMenu(d, it, 'queue').filter((m) => m.id !== 'open'),
        };
      }),
      empty: { kind: 'state', state: 'empty', title: 'Nothing is queued', text: 'Queue a plan from Plans and it waits here until the pipeline takes it.', actions: [act('plans', 'Go to the plans', 'go', { to: 'plans' }, { tone: 'primary' })] },
    },
  ];
}
