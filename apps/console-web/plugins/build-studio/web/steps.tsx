/**
 * A plan's or build's steps as expandable rows in the framework DataGrid (Brett, Dec 18 2026: "I want the steps to be as
 * expandable rows." … "It can be two lines. One header line and then more information in smaller text. In different
 * colors."). Collapsed (the default) a row is two lines: the number, the title on one line and the status badge (it
 * animates as that status when a status-animations provider answers); then a smaller line of pieces, each in its own
 * token tone (steprows.ts stepBits). Tap a row to expand it: the full title and text (editable in the Plans editor), the
 * result, files, checks and timings. Expand all / Collapse all sit above the rows. Rows stay open while Build Studio is
 * on screen; focusing a step (console-control `…/step:<id>`, `build-studio.step-show`, voice "show step 3 of X") opens
 * its row and scrolls to it.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { Button, Checkbox, IconButton, ModelBadge, escapeSelector, useRuntime } from '@console/axf/react';
import { DataGrid, type GridColumn } from '@console/axf/libs/datagrid';
import { addStep, clickStepRow, editStep, keepStep, killStep, moveStep, patchStore, removeStep, setStepRows, toggleStep, toggleStepRow, useStudio, type Item, type Step } from './api';
import { openMenuFor } from './ctxmenu';
import { animAttrs, paintGridRows, stepKey } from './anim';
import { useAnimations } from './slots';
import { Draft, stamp, useTick } from './parts';
import { STEP_TONE, overTime, openSteps, slotOf, stepBits, stepStatus, took } from './steprows';

type Where = 'plans' | 'orchestrator' | 'drawer';
/** The grid id of one plan's or build's steps in one place (the editor, the build's row, the build drawer). */
export const stepGridId = (where: Where, item: string) => `build-studio.steps.${where}.${item}`;

export function StepGrid({ it, where }: { it: Item; where: Where }) {
  const s = useStudio();
  const rt = useRuntime();
  const ed = where === 'plans' && it.editable;
  const slots = s.state?.control?.stepSlots?.slots;
  const capMin = s.state?.control?.stepCap?.minutes;
  const running = it.steps.some((st) => st.status === 'running');
  const now = useTick(running ? 1000 : 60000);
  const open = openSteps(s.stepsOpen, it.id);
  const id = stepGridId(where, it.id);
  const ref = useRef<HTMLDivElement>(null);
  const nOf = (st: Step) => it.steps.indexOf(st) + 1;

  // every row animates as its step status (anim.ts; plain when no provider answers)
  useAnimations();
  useLayoutEffect(() => paintGridRows(ref.current, id, (sid) => { const st = it.steps.find((x) => x.id === sid); return st ? stepKey(stepStatus(st)) : null; }));
  // a step being edited (added, moved with Alt+arrows, Edit in the menu) opens its row first
  useEffect(() => { if (ed && s.editStep && it.steps.some((x) => x.id === s.editStep) && !open.includes(s.editStep)) toggleStepRow(it.id, s.editStep, true); }, [ed, s.editStep]); // eslint-disable-line react-hooks/exhaustive-deps
  // focus / voice: scroll to the step once its row is drawn here
  useEffect(() => {
    const k = s.stepFocus;
    if (!k || !k.startsWith(`${it.id}|`)) return;
    const el = ref.current?.querySelector<HTMLElement>(`[data-axf-row="${escapeSelector(k.slice(it.id.length + 1))}"]`);
    if (!el || !el.offsetParent) return;
    el.scrollIntoView({ block: 'nearest' });
    patchStore({ stepFocus: null });
  });

  const cols: GridColumn<Step>[] = [{
    id: 'step', label: 'Step', width: 'minmax(0, 1fr)', fixed: true,
    render: (st) => {
      const status = stepStatus(st);
      const bits = stepBits(st, { slot: slotOf(slots, it.id, st.id), now, capMin });
      return (
        <span className="axp-bs-steprow">
          <span className="axp-bs-steprow__head">
            <span className="axp-bs-step__n">{nOf(st)}</span>
            <span className={`axp-bs-steprow__title ${status === 'done' ? 'is-done' : ''}`} title={st.title}>{st.title || 'Untitled step'}</span>
            <span className="axp-bs-badge" data-tone={STEP_TONE[status] ?? 'muted'} {...animAttrs(stepKey(status), 'badge')}>{status === 'todo' ? 'to do' : status}</span>
          </span>
          <span className="axp-bs-steprow__info">
            {bits.map((b) => <span key={b.id} className="axp-bs-bit" data-tone={b.tone} data-bit={b.id}>{b.text}</span>)}
          </span>
        </span>
      );
    },
  }];

  const done = it.steps.filter((x) => stepStatus(x) === 'done').length;
  return (
    <div className="axp-bs-stepgrid" ref={ref}>
      {it.steps.length > 0 && (
        <div className="axp-bs-steprows__bar">
          <span className="axp-bs-muted">{open.length ? `${open.length} of ${it.steps.length} open` : 'Tap a step for all of it'}</span>
          <Button size="sm" icon="chevron-down" disabled={open.length === it.steps.length} onClick={() => setStepRows(it.id, true)}>Expand all</Button>
          <Button size="sm" icon="chevron-up" disabled={!open.length} onClick={() => setStepRows(it.id, false)}>Collapse all</Button>
        </div>
      )}
      <DataGrid<Step> id={id} label={`Steps of ${it.title}`} dataset={false} rowKind="step" compact columns={cols} hidden={[]}
        rowId={(st) => st.id} rowLabel={(st) => `Step ${nOf(st)}: ${st.title}`} rowTone={(st) => STEP_TONE[stepStatus(st)] ?? 'muted'}
        groups={[{ id: 'steps', title: `${it.steps.length} step${it.steps.length === 1 ? '' : 's'} · ${done} done`, rows: it.steps, groups: [], fixed: true }]}
        rowCtx={(st) => ({ target: where === 'plans' ? 'bs-step' : 'bs-bstep', payload: `${it.id}|${st.id}` })}
        expanded={open} onToggleExpand={(sid) => toggleStepRow(it.id, sid)}
        onRowClick={(st, e) => clickStepRow(it.id, st.id, e.detail === 0)}
        onMove={ed ? (from, to, pos) => {
          if (from.kind !== 'row' || to.kind !== 'row') return;
          const list = it.steps.map((x) => x.id).filter((x) => x !== from.id);
          void moveStep(it.id, from.id, { index: Math.max(0, list.indexOf(to.id) + (pos === 'after' ? 1 : 0)) });
        } : undefined}
        renderDetail={(st) => <StepDetail it={it} st={st} n={nOf(st)} ed={ed} editing={ed && s.editStep === st.id} now={now} onRemoved={() => rt.closeContext()} />}
        empty={<div className="fx-empty">No steps yet.</div>} />
    </div>
  );
}

/** An open step: all of it. In the Plans editor its title and text are editable, with done, reorder and remove. */
function StepDetail({ it, st, n, ed, editing, now, onRemoved }: { it: Item; st: Step; n: number; ed: boolean; editing: boolean; now: number; onRemoved: () => void }) {
  const s = useStudio();
  const ref = useRef<HTMLDivElement>(null);
  const slot = slotOf(s.state?.control?.stepSlots?.slots, it.id, st.id);
  useEffect(() => {
    if (!editing) return;
    ref.current?.querySelector('textarea')?.focus();
    ref.current?.scrollIntoView({ block: 'nearest' });
    patchStore({ editStep: null });
  }, [editing]);
  const last = n === it.steps.length;
  return (
    <div ref={ref} className="axp-bs-stepdetail" data-bs-ctx={`${ed ? 'step' : 'bstep'}|${it.id}|${st.id}`}
      onKeyDown={(e) => {
        if (!ed || !e.altKey) return;
        if (e.key === 'ArrowUp' && n > 1) { e.preventDefault(); void moveStep(it.id, st.id, { delta: -1 }).then(() => patchStore({ editStep: st.id })); }
        if (e.key === 'ArrowDown' && !last) { e.preventDefault(); void moveStep(it.id, st.id, { delta: 1 }).then(() => patchStore({ editStep: st.id })); }
        if (e.key === 'Enter') { e.preventDefault(); void addStep(it.id, { title: 'New step', after: st.id }); }
      }}>
      {ed ? (
        <>
          <Checkbox label={st.done ? 'Done' : 'Not done yet'} checked={st.done} onChange={() => void toggleStep(it.id, st.id)} />
          <Draft label="Title" value={st.title} placeholder="Step title" onSave={(v) => { if (v.trim()) void editStep(it.id, st.id, { title: v }); }} className="axp-bs-step__title" />
          <Draft label="Details" value={st.text} placeholder="Details (optional): what to change, files, how to check it" onSave={(v) => void editStep(it.id, st.id, { text: v })} className="axp-bs-step__text" />
        </>
      ) : (
        <>
          <div className="axp-bs-step__title-ro">{st.title}</div>
          {st.text && <div className="axp-bs-prose axp-bs-muted">{st.text}</div>}
        </>
      )}
      <RunMarks it={it} st={st} n={n} now={now} capMin={s.state?.control?.stepCap?.minutes} />
      {st.result && <><h4 className="axp-bs-h4">Result</h4><div className="axp-bs-prose axp-bs-bit" data-tone={stepBits(st).find((b) => b.id === 'result')?.tone ?? 'muted'}>{st.result}</div></>}
      {st.files.length > 0 && <><h4 className="axp-bs-h4">Files ({st.files.length})</h4><ul className="axp-bs-stepdetail__list axp-bs-mono">{st.files.map((f) => <li key={f}>{f}</li>)}</ul></>}
      {!!st.checks?.length && <><h4 className="axp-bs-h4">Checks ({st.checks.length})</h4><ul className="axp-bs-stepdetail__list">{st.checks.map((c, i) => <li key={i}>{c}</li>)}</ul></>}
      <dl className="axp-bs-meta">
        <dt>Status</dt><dd>{stepStatus(st)}{slot ? ` · slot ${slot.slot}${slot.lane === 'test' ? ' (test lane)' : ''}` : ''}</dd>
        {st.model && <><dt>Model</dt><dd><ModelBadge model={st.model} compact /></dd></>}
        {slot?.since && <><dt>Running since</dt><dd>{stamp(slot.since)} ({stepBits(st, { slot, now }).find((b) => b.id === 'time')?.text})</dd></>}
        <dt>Created</dt><dd>{stamp(st.createdAt)}</dd>
        <dt>Changed</dt><dd>{stamp(st.updatedAt)}</dd>
      </dl>
      {ed && (
        <span className="axp-bs-step__tools" data-axf-not-toolbar="one step's own inline controls (the row is the target; its menu has the rest)">
          <IconButton icon="chevron-up" label="Move up" disabled={n === 1} onClick={() => void moveStep(it.id, st.id, { delta: -1 })} />
          <IconButton icon="chevron-down" label="Move down" disabled={last} onClick={() => void moveStep(it.id, st.id, { delta: 1 })} />
          <IconButton icon="trash" label="Remove (undo brings it back)" onClick={() => { void removeStep(it.id, st.id); onRemoved(); }} />
          <IconButton icon="more" label="More for this step" onClick={(e) => openMenuFor(e.currentTarget)} />
        </span>
      )}
    </div>
  );
}


/**
 * An open running step's time-cap and loop marks: over time (how long of the cap, when Brett was asked and what he
 * said) with Kill it / Keep going (the same as the pop-up on his phone, the row's menu and voice "kill that step" /
 * "let it run"), being stopped, or stuck in a loop with what it kept repeating. Never stops a step by itself.
 */
function RunMarks({ it, st, n, now, capMin }: { it: Item; st: Step; n: number; now: number; capMin?: number }) {
  const over = overTime(st, capMin, now);
  const running = st.status === 'running';
  if (over === null && !st.kill && !st.stuck) return null;
  return (
    <div className="axp-bs-runmarks" data-bs-ctx={`bstep|${it.id}|${st.id}`}>
      {over !== null && (
        <p className="axp-bs-bit" data-tone="warning" data-bit="overtime">
          Over time: running {took(over)}, the cap is {capMin} min.{st.overtime?.askedAt ? ` Asked on the phone ${stamp(st.overtime.askedAt)}${st.overtime.asks > 1 ? ` (${st.overtime.asks} times)` : ''}.` : ''}
          {st.overtime?.answer === 'keep' ? ` Keep going${st.overtime.answeredBy ? ` (${st.overtime.answeredBy})` : ''}; asked again ${stamp(st.overtime.nextAt)}.` : ' No answer keeps it running.'}
        </p>
      )}
      {st.kill && running && <p className="axp-bs-bit" data-tone="danger" data-bit="kill">Being stopped{st.kill.reason === 'loop' ? ': stuck in a loop' : ` (Kill it${st.kill.by ? `, ${st.kill.by}` : ''}${st.kill.via ? ` from ${st.kill.via}` : ''})`} {stamp(st.kill.at)}. It goes to its normal fix or retry path.</p>}
      {st.stuck && <p className="axp-bs-bit" data-tone="danger" data-bit="stuck">Stuck in a loop {stamp(st.stuck.at)}: {st.stuck.what}</p>}
      {running && !st.kill && (
        <span className="axp-bs-actions">
          <Button size="sm" tone="danger" icon="x" confirm={`Kill step ${n} of ${it.title}? It goes to its normal fix or retry path.`} onClick={() => void killStep(it.id, st.id)}>Kill it</Button>
          {over !== null && <Button size="sm" icon="play" onClick={() => void keepStep(it.id, st.id)}>Keep going</Button>}
        </span>
      )}
    </div>
  );
}
