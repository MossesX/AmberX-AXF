/** Build Studio's screen: the steps of a plan or build as rows that open, and the line that adds a step. */
import * as M from '../model';
import { shortStamp } from '../orchorder';
import { str, s, safe, firstLine, span, act, stepChip, modelWord, mut, modelOptions } from './shared';
import type { Rec, Draw } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * A plan's or build's steps as rows that open. `kind`: `plan` = the plan's own steps (edited while the plan can be;
 * on a build the splitter made build steps for they are shown as they were written, each with the build steps that
 * do its work), `build` = the build steps the splitter made (what runs).
 */
export function stepsGrid(d: Draw, it: M.Item, kind: 'plan' | 'build' = 'plan'): Rec {
  const made = M.designView(it);
  const asWritten = kind === 'plan' && !!made; // the plan beside its build steps: it does not run
  const editable = kind === 'plan' && M.EDITABLE.has(it.status);
  const steps: Rec[] = kind === 'build' ? (it.buildSteps as Rec[]) : it.steps;
  const total = steps.length;
  const waits = asWritten ? new Map<string, string>() : M.waitLines(steps as M.Step[]);
  const planNo = new Map((it.steps as Rec[]).map((p, i) => [p.id as string, i + 1]));
  const rows = steps.map((st, i) => {
    const run = M.stepModel(it, st);
    const open = d.live.steps.has(st.id);
    const cover: Rec | null = asWritten ? ((made!.covers as Rec[])[i] ?? null) : null;
    const status = cover ? (cover.status as string) : (st.status as string) || 'todo';
    const running = !asWritten && status === 'running';
    const wait = waits.get(st.id) ?? '';
    const chip = cover ? stepChip({ status }) : stepChip(st);
    const builtBy = cover ? ((cover.by as number[]).length ? `built by build step${s((cover.by as number[]).length)} ${(cover.by as number[]).join(', ')} (${cover.done} of ${(cover.by as number[]).length} done)` : 'no build step does this') : '';
    const coversNos: number[] = kind === 'build' ? ((st.covers ?? []) as string[]).map((c) => planNo.get(c) ?? 0).filter(Boolean) : [];
    const covers = coversNos.length ? `does the plan's step${s(coversNos.length)} ${coversNos.join(', ')}` : '';
    const modelBit = asWritten ? (st.model ? `${M.modelLabel(st.model)} (set by hand)` : '') : `${M.modelLabel(run.model)} (${M.pickedBy(run.source)})`;
    const cap = (t: string) => (t ? t[0]!.toUpperCase() + t.slice(1) : '');
    const bits = [cap(builtBy), cap(covers), wait, modelBit, !asWritten && st.minutes ? `${st.minutes} min` : '', (st.files ?? []).length ? `${st.files.length} file${s(st.files.length)}` : '', running ? `running ${span(M.ranFor(st, d.at))}` : '', asWritten ? '' : firstLine(st.result, 90)].filter(Boolean).join(' · ');
    const menu: Rec[] = [act('open', open ? 'Close' : 'Open', 'step.show', { id: it.id, step: st.id })];
    if (editable) {
      menu.push(mut(d, act('done', st.done ? 'Mark not done' : 'Mark done', 'step.done', { id: it.id, step: st.id, done: !st.done })));
      menu.push({ id: 'add', label: 'Add a step', items: [act('above', 'Above this one', 'dialog', { dialog: 'step-new', id: it.id, step: st.id, where: 'before' }), act('below', 'Below this one', 'dialog', { dialog: 'step-new', id: it.id, step: st.id, where: 'after' })] });
      const moves: Rec[] = [];
      if (i > 0) moves.push(mut(d, act('first', 'To the start', 'step.move', { id: it.id, step: st.id, index: 0 })), mut(d, act('up', 'Up', 'step.move', { id: it.id, step: st.id, delta: -1 })));
      if (i < total - 1) moves.push(mut(d, act('down', 'Down', 'step.move', { id: it.id, step: st.id, delta: 1 })), mut(d, act('last', 'To the end', 'step.move', { id: it.id, step: st.id, index: 'end' })));
      moves.push(act('other', 'To another plan…', 'dialog', { dialog: 'step-move', id: it.id, step: st.id }));
      menu.push({ id: 'move', label: 'Move', items: moves });
      menu.push({ separator: true }, mut(d, act('archive', 'Archive this step', 'archive.add', { id: it.id, step: st.id }, { say: true })), mut(d, act('remove', 'Remove', 'step.remove', { id: it.id, step: st.id }, { tone: 'danger', hint: 'It can be brought back with Undo' })));
    }
    if (running && !st.kill) {
      menu.push({ separator: true });
      if (st.overtime) menu.push(mut(d, act('keep', 'Let it keep going', 'step.keep', { id: it.id, step: st.id }, { say: true })));
      menu.push(mut(d, act('kill', 'Stop this step', 'step.kill', { id: it.id, step: st.id }, { say: true, tone: 'danger', confirm: `Stop step ${i + 1}? It is reported failed and takes its normal fix or retry path.` })));
    }
    let detail: Rec[] = [];
    if (open) {
      const locked = !editable || M.IN_PIPELINE.has(it.status);
      if (editable) {
        const save = (field: string, text: string) => mut(d, act(`save-${field}`, text, 'step.edit', { id: it.id, step: st.id }));
        detail.push({ kind: 'form', id: `step-${safe(st.id)}`, label: `Step ${i + 1}`, fields: [
          { id: 'title', kind: 'text', label: 'Step', value: st.title, required: true, wide: true, max: 600, save: save('title', 'Save the step name'), ...(d.lock ? { disabled: d.lock } : {}) },
          { id: 'text', kind: 'area', label: 'What to do', value: st.text ?? '', rows: 5, max: 100_000, wide: true, save: save('text', 'Save what to do'), ...(d.lock ? { disabled: d.lock } : {}) },
          { id: 'files', kind: 'area', label: 'Files it may touch', hint: 'One path on a line. Steps that touch the same files never run side by side.', value: (st.files ?? []).join('\n'), rows: 3, save: save('files', 'Save the files'), ...(d.lock ? { disabled: d.lock } : {}) },
          { id: 'model', kind: 'select', label: 'Model', hint: `${modelWord(run.model)}: ${run.why}.`, value: st.model ?? '', options: modelOptions(`Not picked (${M.modelLabel(run.suggested)})`), save: mut(d, act('save-model', 'Set the model', 'model.set', { id: it.id, step: st.id })), ...(d.lock ? { disabled: d.lock } : {}) },
        ] });
      } else {
        detail.push({ kind: 'facts', items: [
          { label: 'Status', value: '', chip },
          ...(asWritten ? [{ label: 'Built by', value: cap(builtBy) }, ...(st.model ? [{ label: 'Model', value: `${M.modelLabel(st.model)}, set by hand: the build steps that do its work keep it` }] : [])]
            : [{ label: 'Model', value: `${M.modelLabel(run.model)}: ${run.why}` }]),
          ...(covers ? [{ label: 'From the plan', value: `It ${covers}: ${coversNos.map((n) => `${n}. ${str((it.steps as Rec[])[n - 1]?.title, 120)}`).join(' · ')}` }] : []),
          ...(kind === 'build' && st.minutes ? [{ label: 'Planned time', value: `${st.minutes} minute${s(st.minutes)}` }] : []),
          ...(wait ? [{ label: 'Waiting', value: st.waitWhy ? `${wait}: ${st.waitWhy}` : wait }] : []),
          ...(running ? [{ label: 'Running for', value: `${span(M.ranFor(st, d.at))}${st.overtime ? `, past the ${M.stepCap(d.doc).minutes} minute cap` : ''}` }] : []),
          ...(st.kill ? [{ label: 'Asked to stop', value: `${st.kill.reason === 'loop' ? 'Stuck in a loop' : `by ${st.kill.by || 'someone'}`}${st.kill.at ? `, ${shortStamp(st.kill.at)}` : ''}` }] : []),
          ...(st.stuck ? [{ label: 'Stuck', value: str(st.stuck.what, 300) }] : []),
          ...((st.files ?? []).length ? [{ label: 'Files', value: (st.files as string[]).join(', ') }] : []),
          ...((st.checks ?? []).length ? [{ label: 'Done means', value: (st.checks as string[]).join(' · ') }] : []),
        ] });
        if (st.text) detail.push({ kind: 'text', text: str(st.text, 20_000) });
        if (st.result && !asWritten) detail.push({ kind: 'section', id: `result-${safe(st.id)}`, title: 'Result', blocks: [{ kind: 'text', text: str(st.result, 4000), mono: true }] });
      }
      const acts = menu.filter((m) => !m.items && !m.separator && m.id !== 'open');
      if (acts.length && !locked) detail.push({ kind: 'actions', id: `step-acts-${safe(st.id)}`, items: acts });
      else if (running && !st.kill) detail.push({ kind: 'actions', id: `step-acts-${safe(st.id)}`, items: menu.filter((m) => m.id === 'keep' || m.id === 'kill') });
    }
    return {
      id: st.id, open, ...(open ? { detail } : {}), ...(running ? { anim: 'running' } : {}),
      cells: d.narrow ? [{ text: `${i + 1}. ${st.title}`, sub: bits }, { chip }]
        : [{ text: `${i + 1}. ${st.title}`, sub: bits }, asWritten ? { text: st.model ? M.modelLabel(st.model) : '', sub: st.model ? 'set by hand' : '' } : { text: M.modelLabel(run.model), sub: M.pickedBy(run.source) }, { chip }],
      action: act('open', open ? 'Close the step' : 'Open the step', 'step.show', { id: it.id, step: st.id }), menu,
    };
  });
  return {
    kind: 'grid', id: kind === 'build' ? 'build-steps' : 'steps', label: kind === 'build' ? `Build steps of ${it.title}` : made ? `The plan's own steps of ${it.title}` : `Steps of ${it.title}`,
    columns: d.narrow ? [{ id: 'step', label: 'Step', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }] : [{ id: 'step', label: 'Step', size: 'main' }, { id: 'model', label: 'Model', size: 'narrow' }, { id: 'status', label: 'Status', size: 'narrow' }],
    rows,
    empty: { kind: 'state', state: 'empty', title: 'No steps yet', text: editable ? 'Add the first step on the line below. A plan with no steps can still be queued: the pipeline builds it as one step.' : 'This build has no steps.' },
  };
}

/** The line under a plan's steps that adds one. */
export function newStepForm(d: Draw, it: M.Item): Rec {
  return { kind: 'form', id: 'step-add', label: 'Add a step', inline: true, fields: [{ id: 'title', kind: 'text', label: 'New step', placeholder: 'What this step builds', required: true, wide: true, max: 600, ...(d.lock ? { disabled: d.lock } : {}) }], actions: [mut(d, act('add', 'Add step', 'step.add', { id: it.id }, { fields: ['title'] }))] };
}
