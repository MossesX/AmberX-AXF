/** Build Studio's screen: what a plan or build can be sent to or recalled from, and its menu. */
import { CONTRACT } from '../contract';
import * as M from '../model';
import { PLUGIN, cut, act, mut } from './shared';
import type { Rec, Section, Draw } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */

export function sendItems(d: Draw, it: M.Item): Rec[] {
  const moves = M.allowedStudio(it.status);
  const out: Rec[] = [];
  if (moves.includes('pending')) out.push(mut(d, act('pend', 'To pending', 'pend', { id: it.id }, { say: true, hint: 'Ready, waiting for you to queue it' })));
  if (moves.includes('queued')) {
    out.push(mut(d, act('queue', 'To the queue', 'queue', { id: it.id, ask: true }, { say: true, tone: 'primary' })));
    out.push(mut(d, act('emergency', 'To the queue, as an emergency', 'emergency', { id: it.id, ask: true }, { say: true, hint: 'It goes to the front of the queue' })));
    out.push(mut(d, act('test-lane', 'To the test lane', 'test-lane', { id: it.id }, { say: true, hint: 'A real build that never lands on main' })));
  }
  return out;
}
export function recallItems(d: Draw, it: M.Item): Rec[] {
  const out: Rec[] = [];
  if (it.status === 'queued') out.push(mut(d, act('recall-pending', 'Back to pending', 'recall', { id: it.id, to: 'pending' }, { say: true })));
  if (it.status === 'queued' || it.status === 'pending') out.push(mut(d, act('recall-planned', 'Back to planned', 'recall', { id: it.id, to: 'planned' }, { say: true })));
  if (it.status === 'failed') out.push(mut(d, act('replan', 'Plan it again', 'recall', { id: it.id, to: 'planned' }, { say: true, hint: 'A failed build goes back to planned' })));
  const canStop = M.IN_PIPELINE.has(it.status) && !M.endsOf(it).has(it.status) && !CONTRACT.pipelineControl.stop.never.includes(it.status) && !it.stop;
  if (canStop) out.push(mut(d, act('stop', 'Stop the build', 'recall', { id: it.id, to: 'planned' }, { say: true, tone: 'danger', confirm: `Stop "${cut(it.title, 60)}"? The pipeline stops its runs and clears what it left, then it goes back to planned.` })));
  return out;
}

/** The menu of a plan or build: only what works on it now, in groups. */
export function itemMenu(d: Draw, it: M.Item, where: Section): Rec[] {
  const open = d.live.item === it.id;
  const out: Rec[] = [act('open', open ? 'Close' : 'Open', 'plan', { id: it.id, in: where, toggle: true })];
  const send = sendItems(d, it);
  if (send.length) out.push({ id: 'send', label: 'Send', items: send });
  const back = recallItems(d, it);
  if (back.length === 1) out.push(back[0]!); else if (back.length) out.push({ id: 'recall', label: 'Recall', items: back });
  if (it.status === 'queued' && M.laneOf(it) === 'live') {
    out.push({ id: 'queue-move', label: 'Move in the queue', items: [
      mut(d, act('front', 'To the front', 'queue.move', { id: it.id, to: 'front' }, { say: true })), mut(d, act('earlier', 'Earlier', 'queue.move', { id: it.id, delta: -1 }, { say: true })),
      mut(d, act('later', 'Later', 'queue.move', { id: it.id, delta: 1 }, { say: true })), mut(d, act('back', 'To the back', 'queue.move', { id: it.id, to: 'back' }, { say: true })),
    ] });
  }
  if (!CONTRACT.modelAssignment.closed.includes(it.status)) {
    out.push({ id: 'model', label: 'Model', items: [
      act('models', 'Model assignment…', 'models', { id: it.id }, { hint: 'The model of the build and of every step' }),
      mut(d, act('model-fable', `${M.modelLabel('fable')} for the whole build`, 'model.set', { id: it.id, model: 'fable' }, { say: true, on: it.model === 'fable' })),
      mut(d, act('model-opus', `${M.modelLabel('opus')} for the whole build`, 'model.set', { id: it.id, model: 'opus' }, { say: true, on: it.model === 'opus' })),
      mut(d, act('model-auto', 'Let the splitter pick', 'model.set', { id: it.id, model: 'auto' }, { say: true, on: !it.model })),
    ] });
  }
  if (M.EDITABLE.has(it.status) && where === 'plans' && !d.view.plans.sort) {
    out.push({ id: 'move', label: 'Move in the list', items: [
      mut(d, act('top', 'To the top', 'plan.move', { id: it.id, index: 0 })), mut(d, act('up', 'Up', 'plan.move', { id: it.id, delta: -1 })),
      mut(d, act('down', 'Down', 'plan.move', { id: it.id, delta: 1 })), mut(d, act('bottom', 'To the bottom', 'plan.move', { id: it.id, index: 1e9 })),
    ] });
  }
  out.push({ id: 'copy', label: 'Copy', items: [mut(d, act('duplicate', 'Copy the plan', 'plan.duplicate', { id: it.id }, { say: true })), act('text', 'Copy as text', 'plan.text', { id: it.id }, { say: true })] });
  if (M.EDITABLE.has(it.status) || it.status === 'landed') out.push({ separator: true }, mut(d, act('archive', 'Archive', 'archive.add', { id: it.id }, { say: true, hint: 'It leaves the plans and is kept in the archive' })));
  if (M.EDITABLE.has(it.status)) out.push(mut(d, act('remove', 'Remove', 'plan.remove', { id: it.id }, { tone: 'danger', hint: 'It can be brought back with Undo' })));
  // the settings that go with these lists: one tap from any row
  out.push({ separator: true }, { id: 'settings', label: 'Settings', items: [
    { id: 'settings-page', label: 'Build Studio settings', command: 'amberx.settings.show', args: { owner: PLUGIN } },
    act('columns', 'Columns…', 'dialog', { dialog: 'columns' }, { hint: 'Which columns the plans and the builds show' }),
    act('brake', 'Pipeline and brake', 'go', { to: 'pipeline' }),
  ] });
  return out;
}
