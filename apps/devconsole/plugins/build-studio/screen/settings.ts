/** Build Studio's screen, Settings: who drives the builds, and the pipeline with its brake. */
import { CONTRACT } from '../contract';
import * as D from '../driver';
import * as M from '../model';
import { shortStamp } from '../orchorder';
import * as P from '../pipeline';
import { knobOf } from '../rows';
import { PLUGIN, str, s, act, statusChip, mut } from './shared';
import type { Rec, ScreenDeps, Draw } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */

export function driverSection(d: Draw, deps: ScreenDeps): Rec[] {
  const v = D.view(d.doc);
  const take = act('take', 'Switch the driver over', 'driver.take', {}, { tone: 'primary', say: true, confirm: 'Switch the driver over? From then on this Build Studio drives the builds, and the old pipeline must stay off.', ...(v.on || v.canSwitch ? {} : { disabled: String(v.blocked) }) });
  const release = act('release', 'Hand the driver back', 'driver.release', {}, { say: true, confirm: 'Hand the driver back to the old Build Studio? This one stops driving and only shows the builds.', ...(v.on && !v.canSwitch ? { disabled: String(v.blocked) } : {}) });
  const log: Rec[] = (v.log as Rec[]).slice(0, 20);
  return [
    { kind: 'head', title: 'Who drives the builds', text: 'Only one Build Studio drives the builds: the old one, or this one. One switch hands them over, and back.' },
    { kind: 'note', id: 'driver', tone: v.on ? 'success' : 'warning', title: v.on ? 'This Build Studio drives the builds' : 'The old Build Studio drives the builds', text: deps.driverSaid(d.doc), actions: [v.on ? release : take] },
    { kind: 'facts', items: [
      { label: 'Driver', value: String(v.name), chip: { label: v.on ? 'On here' : 'Off here', tone: v.on ? 'success' : 'warning' } },
      ...(v.at ? [{ label: 'Since', value: `${shortStamp(v.at)}${v.by ? ` (${v.by})` : ''}` }] : []),
      ...(v.sync ? [{ label: 'Last reading of the old one', value: `${shortStamp(v.sync.at)}: ${v.sync.plans} plan${s(v.sync.plans)} and build${s(v.sync.plans)}, ${v.sync.building} building, ${v.sync.queued} queued` }] : [{ label: 'Last reading of the old one', value: 'Not read yet' }]),
      ...(v.blocked ? [{ label: v.on ? 'Before handing back' : 'Before the switch', value: String(v.blocked) }] : []),
    ] },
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
  return [
    { kind: 'head', title: 'Pipeline and brake', text: 'The pipeline builds what is queued. The brake says how much runs at once; its numbers are settings.' },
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
      { label: 'Step slots', value: `${brake.stepSlots.total} (${brake.stepSlots.used} in use)` },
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
