/** Build Studio's screen: the dialog that is open, if one is (step slots, models, queue full, new step, move a step, columns, pause). */
import * as M from '../model';
import { raisedLimit, shortStamp } from '../orchorder';
import { slotViews } from './orchestrator';
import { COLUMNS, FLASH_MS, str, label, safe, cut, act, statusChip, stepChip, mut, modelOptions } from './shared';
import type { Rec, Draw } from './shared';
import type { SwitchState } from '../switch';
import type { SlotLimitAnswer } from '../slotlimit';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** The real numbers the slots dialog shows with its grid: the pipeline's switch and its slot limit (screen.ts hands them over). */
export interface SlotsNumbers { sw: SwitchState | null; lim: SlotLimitAnswer | null }

const usd = (n: number) => M.usdSaid(Math.round(n * 100) / 100);
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * Where the steps run and why they wait, over the slots' grid: the same words and numbers as the switch over the
 * badges (screen/settings.ts `switchBlocks`, from the same state) and the slot limit the pipeline runs by.
 */
export function slotsNumbersBlocks(n: SlotsNumbers | undefined, total: number): Rec[] {
  const sw = n?.sw ?? null;
  const lim = n?.lim ?? null;
  if (!sw && !lim) return [];
  const items: Rec[] = [];
  if (sw) {
    items.push(
      { label: 'Slots are on', value: sw.where === 'vps' ? 'The VPS' : `RunPod, ${many(sw.pods, 'build pod')}`, chip: sw.where === 'vps' ? { label: 'VPS', tone: 'success' } : sw.waiting ? { label: 'RunPod, waiting', tone: 'warning' } : sw.usingVps ? { label: 'RunPod down: VPS', tone: 'warning' } : { label: 'RunPod', tone: 'success' } },
      { label: 'Cost an hour', value: sw.where === 'vps' ? 'Nothing extra: the VPS is paid for already.' : `${sw.perHour === null ? 'Not known yet' : `${usd(sw.perHour)} an hour with every slot in use`}${sw.perHourNow > 0 ? `; ${usd(sw.perHourNow)} an hour right now` : ''}.` },
      { label: 'Spent today', value: sw.today.set ? `${usd(sw.today.spent)} of ${usd(sw.mostPerDay)} (UTC day), ${usd(sw.today.left)} left.` : `${usd(sw.today.spent)}. No most-per-day limit is set.`, ...(sw.today.reached ? { chip: { label: 'Reached', tone: 'danger' } } : {}) },
      { label: 'Running now', value: `${many(sw.running.vps, 'step')} on the VPS, ${sw.running.runpod} on RunPod.` },
    );
  }
  items.push({ label: 'How many', value: lim ? `${many(total, 'slot')}, ${lim.mode === 'own' ? 'your own number' : 'automatic'}. ${lim.why}` : `${many(total, 'slot')}, the number set by hand in Build Studio's settings.` });
  const blocks: Rec[] = [{ kind: 'facts', id: 'slots-numbers', items }];
  if (sw && (sw.waiting || sw.usingVps)) {
    blocks.push({ kind: 'note', id: 'slots-wait', tone: sw.code === 'day_limit' ? 'danger' : 'warning', title: sw.usingVps ? 'RunPod is down: new steps use the VPS' : sw.code === 'day_limit' ? 'The most per day is reached: new steps wait' : 'New steps wait', text: sw.why,
      actions: [act('slots-settings', 'Where the steps run', 'go', { to: 'pipeline' }, { hint: 'The switch, the fallback and the most per day are in Settings, Pipeline' })] });
  }
  return blocks;
}

export function dialogOf(d: Draw, numbers?: SlotsNumbers): Rec | null {
  const g = d.live.dialog;
  if (!g) return null;
  const close = act('close', 'Close', 'dialog.close');
  if (g.kind === 'slots') {
    const views = slotViews(d, numbers?.sw?.where);
    const flash = typeof g.slot === 'number' && d.at - Number(g.at) < FLASH_MS ? g.slot : 0;
    const open: number[] = Array.isArray(g.open) ? g.open : [];
    return {
      id: 'slots', title: 'Step slots', size: 'wide', asset: 'dialog:build-studio.slots', close,
      text: `${views.filter((v) => !v.free).length} of ${views.length} in use. A step run starts only in a free slot.${numbers?.sw ? ` ${numbers.sw.line}` : ' How many there are is in Build Studio settings.'}`,
      blocks: [...slotsNumbersBlocks(numbers, views.length), { kind: 'grid', id: 'slots', label: 'Step slots',
        columns: d.narrow ? [{ id: 'slot', label: 'Slot', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }] : [{ id: 'slot', label: 'Slot', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }, { id: 'model', label: 'Model', size: 'narrow' }, { id: 'time', label: 'Running for', size: 'narrow' }],
        rows: views.map((v) => {
          const isOpen = open.includes(v.slot);
          const chip = v.free ? { label: 'Free', tone: 'muted' } : { label: v.st ? stepChip(v.st).label : 'Running', anim: v.anim };
          const it: M.Item | undefined = v.it;
          const st: Rec | undefined = v.st;
          const detail: Rec[] = v.free
            ? [{ kind: 'state', id: `slot-free-${v.slot}`, state: 'empty', title: `Slot ${v.slot} is free`, text: `Nothing runs in this slot. The next step that is due takes it${v.nextSaid ? `, on ${v.nextSaid}` : ''}.` }]
            : [
              { kind: 'facts', items: [
                { label: 'Build', value: String(v.title), ...(it ? { chip: statusChip(it, d.at) } : {}) },
                { label: 'Step', value: `${v.n} of ${v.total}: ${v.stepTitle}` },
                { label: 'Lane', value: v.lane === 'test' ? 'Test lane' : 'Live' },
                ...(v.whereSaid ? [{ label: 'Runs on', value: `${v.whereSaid}${v.pod ? ` (build pod ${v.pod})` : ''}` }] : []),
                { label: 'Model', value: `${M.modelLabel(String(v.model))}${it && st ? ` (${M.pickedBy(M.stepModel(it, st).source)}): ${M.stepModel(it, st).why}` : ''}` },
                { label: 'Running since', value: `${shortStamp(String(v.since))} (${v.ran})${st?.overtime ? `, past the ${M.stepCap(d.doc).minutes} minute cap` : ''}` },
                ...(it ? [{ label: 'Steps done', value: `${M.runSteps(it).filter((x) => x.status === 'done').length} of ${v.total}` }] : []),
                ...(st?.kill ? [{ label: 'Asked to stop', value: st.kill.reason === 'loop' ? 'Stuck in a loop' : `by ${st.kill.by || 'someone'}` }] : []),
                ...((st?.files ?? []).length ? [{ label: 'Files', value: (st!.files as string[]).join(', ') }] : []),
                ...(it?.build?.pipeline?.note ? [{ label: 'The pipeline says', value: str(it.build.pipeline.note, 600) }] : []),
              ] },
              ...(st?.text ? [{ kind: 'text', text: str(st.text, 6000) }] : []),
              ...(v.result ? [{ kind: 'section', id: `slot-result-${v.slot}`, title: 'What it said last', blocks: [{ kind: 'text', text: String(v.result), mono: true }] }] : []),
              { kind: 'actions', id: `slot-acts-${v.slot}`, items: [
                act('build', 'Open the build', 'plan', { id: v.id, in: 'builds', step: v.step }, { tone: 'primary' }),
                ...(st?.overtime && !st?.kill ? [mut(d, act('keep', 'Let it keep going', 'step.keep', { id: v.id, step: v.step }, { say: true }))] : []),
                ...(!st?.kill ? [mut(d, act('kill', 'Stop this step', 'step.kill', { id: v.id, step: v.step }, { say: true, tone: 'danger', confirm: `Stop step ${v.n} of "${cut(String(v.title), 50)}"? It is reported failed and takes its normal fix or retry path.` }))] : []),
              ] },
            ];
          return {
            id: `slot-${v.slot}`, open: isOpen, detail, ...(flash === v.slot ? { flash: true } : {}), ...(v.free ? {} : { anim: v.anim }),
            cells: d.narrow ? [{ text: v.free ? `Slot ${v.slot}` : `Slot ${v.slot}: ${v.stepTitle}`, sub: v.free ? '' : `step ${v.n} of ${v.total} · ${v.title} · ${v.ran}` }, { chip }]
              : [{ text: v.free ? `Slot ${v.slot}` : `Slot ${v.slot}: ${v.stepTitle}`, sub: v.free ? '' : `step ${v.n} of ${v.total} · ${v.title}` }, { chip }, { text: v.free ? '' : M.modelLabel(String(v.model)) }, { text: v.free ? '' : String(v.ran) }],
            action: act('open', isOpen ? 'Close' : 'Open', 'slot.show', { slot: v.slot }),
          };
        }) }],
    };
  }
  const it = g.id ? d.doc.items.find((x) => x.id === g.id) : null;
  if (g.kind === 'models' && it) {
    const v = M.modelsView(it);
    const lock = v.closed ? 'This build has nothing left to run, so its models are not changed.' : d.lock;
    return {
      id: 'models', title: 'Model assignment', size: 'wide', asset: 'dialog:build-studio.models', close, text: `${v.title}. ${String(v.build.suggestedWhy)[0]!.toUpperCase()}${String(v.build.suggestedWhy).slice(1)}.${v.split ? ' It was split already: a change splits it again with these models.' : ''}`,
      blocks: [
        { kind: 'toolbar', id: 'models-build', label: 'For the whole build', groups: [{ label: 'For the whole build', items: [
          { kind: 'text', id: 'build-label', text: 'For the whole build:' },
          ...[['', 'Let the splitter pick'], ['fable', M.modelLabel('fable')], ['opus', M.modelLabel('opus')]].map(([id, text]) => ({ ...act(`build-${id || 'auto'}`, text!, 'model.set', { id: it.id, model: id || 'auto' }, { on: (it.model || '') === id }), ...(lock ? { disabled: lock } : {}) })),
        ] }] },
        { kind: 'form', id: 'models-steps', label: 'For each step', fields: (v.steps as Rec[]).map((st) => ({
          id: safe(String(st.id)), arg: 'model', kind: 'select', label: `${st.n}. ${cut(String(st.title), 80)}`, value: st.pick ?? '', hint: `Runs on ${M.modelLabel(String(st.model))}: ${st.why}.`,
          options: modelOptions(`Not picked (${st.source === 'build' ? 'the build\'s' : `suggested ${M.modelLabel(String(st.suggested))}`})`),
          save: act(`step-${safe(String(st.id))}`, `Set the model of step ${st.n}`, 'model.set', { id: it.id, step: st.id }),
          ...(st.locked ? { disabled: 'This step is running or has run: it keeps the model it ran on.' } : lock ? { disabled: lock } : {}),
        })) },
        ...((v.steps as Rec[]).length ? [] : [{ kind: 'state', id: 'models-no-steps', state: 'empty', title: 'No steps yet', text: 'The splitter picks a model for each step once there are some.' }]),
      ],
      actions: [act('done', 'Done', 'dialog.close', {}, { tone: 'primary' })],
    };
  }
  if (g.kind === 'queue-full' && it) {
    const limit = M.queueLimit(d.doc);
    const to = raisedLimit({ limit: limit.limit, count: limit.count, max: limit.max });
    return {
      id: 'queue-full', title: `Queue full (${limit.count} of ${limit.limit})`, size: 'small', asset: 'dialog:build-studio.queue-full', close: act('close', 'Cancel', 'dialog.close'),
      text: `"${cut(it.title, 80)}" was not queued. Raise the limit to queue it now, or cancel and leave it as it is.`,
      blocks: [{ kind: 'form', id: 'queue-full', label: 'Queue limit', fields: [{ id: 'limit', kind: 'number', label: `Queue limit (${limit.min} to ${limit.max})`, value: to, required: true }],
        actions: [mut(d, act('raise', 'Raise and queue', g.emergency ? 'emergency' : 'queue', { id: it.id }, { tone: 'primary', fields: ['limit'], say: true })), act('cancel', 'Cancel', 'dialog.close')] }],
    };
  }
  if (g.kind === 'step-new' && it) {
    const [i] = g.step ? (() => { try { return M.findStep(it, g.step); } catch { return [-1]; } })() : [-1];
    const where = g.where === 'before' ? 'before' : 'after';
    return {
      id: 'step-new', title: i >= 0 ? `New step ${where === 'before' ? 'above' : 'below'} step ${i + 1}` : 'New step', size: 'small', asset: 'dialog:build-studio.step-new', close: act('close', 'Cancel', 'dialog.close'),
      blocks: [{ kind: 'form', id: 'step-new', label: 'New step', fields: [
        { id: 'title', kind: 'text', label: 'Step', placeholder: 'What this step builds', required: true, wide: true, max: 600 }, { id: 'text', kind: 'area', label: 'What to do', rows: 4, max: 100_000, wide: true },
      ], actions: [mut(d, act('add', 'Add step', 'step.add', { id: it.id, ...(g.step ? { [where]: g.step } : {}) }, { tone: 'primary', fields: ['title', 'text'] })), act('cancel', 'Cancel', 'dialog.close')] }],
    };
  }
  if (g.kind === 'step-move' && it) {
    const targets = d.doc.items.filter((x) => x.id !== it.id && M.EDITABLE.has(x.status));
    let title = '';
    try { title = String(M.findStep(it, g.step)[1].title); } catch { return null; }
    return {
      id: 'step-move', title: 'Move the step to another plan', size: 'small', asset: 'dialog:build-studio.step-move', close: act('close', 'Cancel', 'dialog.close'),
      text: `"${cut(title, 80)}" leaves "${cut(it.title, 60)}" and goes to the end of the plan picked.`,
      blocks: targets.length
        ? [{ kind: 'form', id: 'step-move', label: 'Move the step', fields: [{ id: 'to', kind: 'select', label: 'Plan', value: targets[0]!.id, options: targets.map((x) => ({ id: x.id, label: `${cut(x.title, 70)} (${label(x.status).toLowerCase()})` })) }],
          actions: [mut(d, act('move', 'Move it', 'step.move', { id: it.id, step: g.step }, { tone: 'primary', fields: ['to'], say: true })), act('cancel', 'Cancel', 'dialog.close')] }]
        : [{ kind: 'state', state: 'empty', title: 'No other plan can take it', text: 'A step moves only to a plan that is not sent yet. Make another plan first.', actions: [act('cancel', 'Close', 'dialog.close', {}, { tone: 'primary' })] }],
    };
  }
  if (g.kind === 'columns') {
    const field = (which: 'plans' | 'builds', name: string) => COLUMNS[which].map(([id, text]) => ({
      id: `${which}-${id}`, arg: 'shown', kind: 'check', label: `${name}: ${text}`, value: !d.view[which].hidden.includes(id), save: act(`${which}-${id}`, `Show or hide ${text}`, 'column.show', { list: which, col: id }),
    }));
    return {
      id: 'columns', title: 'Columns', size: 'small', asset: 'dialog:build-studio.columns', close,
      text: 'Which columns the plans and the builds show on a computer. The name and the status always show; a phone shows those two.',
      blocks: [{ kind: 'form', id: 'columns', label: 'Columns', fields: [...field('plans', 'Plans'), ...field('builds', 'Builds')] }],
      actions: [act('reset', 'Show every column', 'column.show', { all: true }), act('done', 'Done', 'dialog.close', {}, { tone: 'primary' })],
    };
  }
  if (g.kind === 'pause') {
    return {
      id: 'pause', title: 'Pause the pipeline', size: 'small', asset: 'dialog:build-studio.pause', close: act('close', 'Cancel', 'dialog.close'),
      text: 'Nothing new starts while it is paused. Builds that already started carry on to the end.',
      blocks: [{ kind: 'form', id: 'pause', label: 'Pause the pipeline', fields: [{ id: 'why', kind: 'text', label: 'Why (shown to everyone while it is paused)', placeholder: 'main is red', wide: true, max: 400 }],
        actions: [mut(d, act('pause', 'Pause the pipeline', 'pause', {}, { tone: 'primary', fields: ['why'], say: true })), act('cancel', 'Cancel', 'dialog.close')] }],
    };
  }
  return null;
}
