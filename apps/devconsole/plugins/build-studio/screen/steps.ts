/** Build Studio's screen: the steps of a plan or build as rows that open, and the line that adds a step. */
import * as M from '../model';
import { shortStamp } from '../orchorder';
import * as P from '../pieces';
import { str, s, safe, firstLine, span, act, stepChip, modelWord, mut, modelOptions, isOpen, setOpen, openKey } from './shared';
import type { Rec, Draw, Live } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */

/* ------------------------------------------------------------------ the reading view and the edit switch */

/**
 * An open step (or, the same way, a sub-step) is shown to read: everything it holds as plain words that wrap, with no
 * field, nothing cut off and nothing shown for what is empty. Its Edit press (also in its right-click menu, and
 * "edit step 3 of the port" by voice: `step.editing` in commands.ts) switches that one to its fields; Done editing
 * goes back. Which ones are being edited is kept by the rule at `Live` (`Live.open`, kind `editing`), so a live update
 * never throws one out of edit mode, and the fields keep their ids, so what is typed keeps its words and caret.
 *
 * For a sub-step: `editKey(plan, step, sub)`, `isEditing(live, plan, step, sub)`, `editPress(d, plan, step, editing, sub)`
 * and `reading(id, facts, text)` take the sub-step's id; `subStepReading` is one sub-step's reading view.
 */
export const EDIT_KIND = 'editing';
/** What being edited is kept by: the plan, the step and, for a sub-step, its id (`p-12/s-3`, `p-12/s-3/u-1`). */
export const editKey = (plan: string, step: string, sub?: string) => (sub ? `${plan}/${step}/${sub}` : `${plan}/${step}`);
export const isEditing = (live: Live, plan: string, step: string, sub?: string): boolean => isOpen(live, EDIT_KIND, editKey(plan, step, sub));
/** Switches one step (or sub-step) to its fields or back to reading (no `on`: the other way round). Only for a person's own command. */
export const setEditing = (live: Live, plan: string, step: string, sub?: string, on?: boolean): boolean => setOpen(live, EDIT_KIND, editKey(plan, step, sub), on);
/** Every step of a plan, and its sub-steps, back to reading (the steps were closed). */
export function stopEditing(live: Live, plan: string, step?: string): void {
  const at = `${EDIT_KIND}:${step ? editKey(plan, step) : plan}`;
  for (const key of [...live.open]) if (key === at || key.startsWith(`${at}/`)) live.open.delete(key);
}
/** The Edit press of an open step or sub-step, or Done editing while it is being edited. */
export function editPress(d: Draw, plan: string, step: string, editing: boolean, sub?: string): Rec {
  return mut(d, act('edit', editing ? 'Done editing' : 'Edit', editing ? 'step.reading' : 'step.editing', { id: plan, step, ...(sub ? { subStep: sub } : {}) }, editing ? { tone: 'primary' } : {}));
}

/** The longest words one text block holds (page@1); a longer line is shown in more than one, nothing is cut. */
const TEXT_BLOCK_MAX = 20_000;
/** Words to read, as text blocks: a block for each line that has words, so line breaks stay and nothing is cut. */
export function paragraphs(text: unknown): Rec[] {
  const out: Rec[] = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    const t = line.trimEnd();
    for (let at = 0; at < t.length; at += TEXT_BLOCK_MAX) out.push({ kind: 'text', text: t.slice(at, at + TEXT_BLOCK_MAX) });
  }
  return out;
}
/** A fact to read: shown only when it has words (or a chip). */
export type Fact = { label: string; value?: string; chip?: Rec };
/** A reading view: the facts that have something in them, then the full text. */
export function reading(facts: Fact[], text?: unknown): Rec[] {
  const items = facts.filter((f) => (f.value ?? '').trim() || f.chip).map((f) => ({ label: f.label, value: f.value ?? '', ...(f.chip ? { chip: f.chip } : {}) }));
  return [...(items.length ? [{ kind: 'facts', items }] : []), ...paragraphs(text)];
}
/** One sub-step to read: its number and title, then its text. */
export function subStepReading(n: string, sub: M.SubStep): Rec[] {
  return [{ kind: 'facts', id: `sub-${safe(sub.id)}`, items: [{ label: n, value: sub.title }] }, ...paragraphs(sub.text)];
}
/* ------------------------------------------------------------------ sub-steps, as rows under their step */

/**
 * What an open sub-step is kept by (the rule at `Live`: `Live.open`, kind `sub-step`, `p-12/s-3/ss-1`), so a live
 * update never closes it. Opened and closed by `step.show` with `subStep`; Edit is `step.editing` with `subStep`.
 */
export const SUB_KIND = 'sub-step';
export const isSubOpen = (live: Live, plan: string, step: string, sub: string): boolean => isOpen(live, SUB_KIND, editKey(plan, step, sub));
export const setSubOpen = (live: Live, plan: string, step: string, sub: string, on?: boolean): boolean => setOpen(live, SUB_KIND, editKey(plan, step, sub), on);
/**
 * A sub-step moved to another step (or brought back under one): what was open or being edited about it under any step
 * of its plan is kept under the step it is under now. `forget` drops it instead (the sub-step was removed).
 */
export function rehomeSub(live: Live, plan: string, sub: string, to: string | null): void {
  for (const kind of [SUB_KIND, EDIT_KIND]) {
    const head = `${kind}:${plan}/`;
    for (const key of [...live.open]) {
      if (!key.startsWith(head) || !key.endsWith(`/${sub}`) || key.slice(head.length).split('/').length !== 2) continue;
      live.open.delete(key);
      if (to) live.open.add(`${kind}:${editKey(plan, to, sub)}`);
    }
  }
}
/** What "Add sub-step" names the new one: it opens with its fields, to type over. */
export const NEW_SUB_TITLE = 'New sub-step';

/** The "Add sub-step" press of a step (its button and its menu entry): adds one under it, open with its fields. */
export function addSubPress(d: Draw, plan: string, st: Rec): Rec {
  const full = M.subStepCount(st) >= M.SUB_STEPS_MAX;
  return mut(d, act('sub-add', 'Add sub-step', 'sub-step.add', { id: plan, step: st.id, title: NEW_SUB_TITLE }, { hint: 'Add a sub-step under this step', ...(full ? { disabled: `A step holds at most ${M.SUB_STEPS_MAX} sub-steps` } : {}) }));
}

/**
 * A step's sub-steps as rows under it, numbered from it (3.1, 3.2): click one to read it (its title and full text, as
 * words), Edit for its fields. On a plan that can be edited each has Edit, Up, Down, Move to another step and Remove
 * (Undo brings it back), as buttons when it is open and in its right-click (or hold) menu. One level only: a sub-step
 * has no "Add sub-step". Nothing is drawn for a step that has none.
 */
export function subStepsGrid(d: Draw, it: M.Item, st: Rec, stepNo: number, editable: boolean): Rec[] {
  const subs = M.subStepsOf(st);
  if (!subs.length) return [];
  const steps = it.steps as Rec[];
  const rows = subs.map((u, j) => {
    const n = M.subStepNumber(stepNo, j);
    const base = { id: it.id, step: st.id, subStep: u.id };
    const open = isSubOpen(d.live, it.id, st.id, u.id);
    const editing = editable && open && isEditing(d.live, it.id, st.id, u.id);
    const menu: Rec[] = [act('open', open ? 'Close' : 'Open', 'step.show', base)];
    const buttons: Rec[] = [];
    if (editable) {
      const edit = editPress(d, it.id, st.id, editing, u.id);
      const up = j > 0 ? mut(d, act('up', 'Up', 'sub-step.move', { ...base, delta: -1 })) : null;
      const down = j < subs.length - 1 ? mut(d, act('down', 'Down', 'sub-step.move', { ...base, delta: 1 })) : null;
      const others = steps.map((x, k) => [x, k] as const).filter(([x]) => x.id !== st.id)
        .map(([x, k]) => mut(d, act(`to-${safe(x.id)}`, `To step ${k + 1}: ${str(x.title, 80)}`, 'sub-step.move', { ...base, to: x.id })));
      const remove = mut(d, act('remove', 'Remove', 'sub-step.remove', base, { tone: 'danger', say: true, hint: 'It can be brought back with Undo' }));
      menu.push(edit);
      const moves = [up, down, ...others].filter(Boolean) as Rec[];
      if (moves.length) menu.push({ id: 'move', label: 'Move', items: moves });
      menu.push({ separator: true }, remove);
      buttons.push(edit, ...(up ? [up] : []), ...(down ? [down] : []), remove);
    }
    let detail: Rec[] = [];
    if (open) {
      if (editing) {
        const save = (field: string, text: string) => mut(d, act(`save-${field}`, text, 'sub-step.edit', base));
        const dis = d.lock ? { disabled: d.lock } : {};
        detail.push({ kind: 'form', id: `sub-step-${safe(u.id)}`, label: `Sub-step ${n}`, fields: [
          { id: 'title', kind: 'text', label: 'Sub-step', value: u.title, required: true, wide: true, max: 600, save: save('title', 'Save the sub-step name'), ...dis },
          { id: 'text', kind: 'area', label: 'What to do', value: u.text ?? '', rows: 4, max: 100_000, wide: true, save: save('text', 'Save what to do'), ...dis },
          ...(steps.length > 1 ? [{ id: 'step', kind: 'select', label: 'Under step', arg: 'to', value: st.id, options: steps.map((x, k) => ({ id: x.id as string, label: `${k + 1}. ${str(x.title, 120)}` })), save: mut(d, act('save-step', 'Move it to the step picked', 'sub-step.move', base)), ...dis }] : []),
        ] });
      } else detail.push(...subStepReading(n, u));
      if (buttons.length) detail.push({ kind: 'actions', id: `sub-acts-${safe(u.id)}`, items: buttons });
    }
    return {
      id: u.id, open, ...(open ? { detail } : {}),
      cells: [{ text: `${n} ${u.title}`, ...(open ? {} : { sub: firstLine(u.text, 90) }) }],
      action: act('open', open ? 'Close the sub-step' : 'Open the sub-step', 'step.show', base), menu,
    };
  });
  return [{ kind: 'grid', id: `sub-steps-${safe(st.id)}`, label: `Sub-steps of step ${stepNo}`, columns: [{ id: 'sub-step', label: `Sub-steps (${subs.length})`, size: 'main' }], rows }];
}

/* ------------------------------------------------------------------ the splitter's pieces, as rows under their plan step */

/**
 * The splitter's pieces (pieces.ts, build-studio-pieces@1) are set in under each plan step as rows of a kind of their
 * own (`kind: 'piece'`, `readOnly: true`): never edited, moved, added or removed here, and never mixed up with the
 * sub-steps he writes himself (those stay in the step's own sub-step list, with everything they can do).
 *
 * Open or folded per plan step (or "Getting ready") is kept by the rule at `Live`: in `open`, as the way a person left
 * it (`pieces-open:<plan>/<group>` or `pieces-folded:<plan>/<group>`); nothing kept = open while the build runs,
 * folded otherwise. The fold press is the command `pieces.fold` ({ id, step, open }); `foldPieces` is what it does.
 */
export const PIECES_OPEN = 'pieces-open';
export const PIECES_FOLDED = 'pieces-folded';
export const PIECES_FOLD = 'pieces.fold';

/** The fold choices a person made on one build, as pieces.ts reads them. */
export function piecesFolds(live: Live, plan: string): P.FoldState {
  const mine: Record<string, boolean> = {};
  for (const key of live.open) {
    for (const [kind, on] of [[PIECES_OPEN, true], [PIECES_FOLDED, false]] as const) {
      const head = openKey(kind, `${plan}/`);
      if (key.startsWith(head) && key.length > head.length) mine[key.slice(head.length)] = on;
    }
  }
  return Object.keys(mine).length ? { [plan]: mine } : {};
}

/** Opens or folds the pieces of one plan step (or "Getting ready") of a build, as a person left them. */
export function setPiecesOpen(live: Live, plan: string, group: string, open: boolean): boolean {
  const id = `${plan}/${group}`;
  live.open.delete(openKey(PIECES_OPEN, id));
  live.open.delete(openKey(PIECES_FOLDED, id));
  live.open.add(openKey(open ? PIECES_OPEN : PIECES_FOLDED, id));
  return open;
}

/** A build's pieces as its tables read them: live while it runs, kept after a stop or a landing, with his folds. */
export const tablePieces = (d: Draw, it: M.Item): P.BuildPieces => P.buildPieces(it, { doc: d.doc, folds: piecesFolds(d.live, it.id) });

/**
 * What the `pieces.fold` command does: opens or folds the pieces under one plan step (no `open`: the other way round).
 * `group` is the plan step's id or `P.GETTING_READY_ID`. Answers where it is now and the words to say.
 */
export function foldPieces(live: Live, it: M.Item, group: string, open?: boolean): { open: boolean; said: string } {
  const at = P.buildPieces(it, { folds: piecesFolds(live, it.id) }).groups.find((g) => g.id === group);
  if (!at) throw new M.Refused(`${it.title} has no plan step '${group}'`, 'not-found');
  const now = setPiecesOpen(live, it.id, group, open ?? !at.open);
  const where = at.gettingReady ? 'Getting ready' : `step ${at.n}`;
  return { open: now, said: `${now ? 'The pieces of' : 'Folded the pieces of'} ${where} of ${it.title}${now ? ` are open: ${at.count || 'none stand there'}` : ''}.` };
}

/** The fold press (the arrow) of a plan step's pieces. */
function foldPress(it: M.Item, g: P.PieceGroup): Rec {
  const where = g.gettingReady ? '"Getting ready"' : `step ${g.n}`;
  return act('pieces-fold', g.open ? `Fold the pieces of ${where}` : `Show the pieces of ${where}`, PIECES_FOLD, { id: it.id, step: g.id, open: !g.open }, { hint: g.open ? 'Hide the pieces under it' : 'Show the pieces under it' });
}
const arrow = (open: boolean) => (open ? '▾' : '▸');

/** What a plan step's own row says about its pieces: the arrow and the count, ticked off when all are done. */
function groupLine(g: P.PieceGroup): string {
  if (!g.total) return g.named.length ? `${arrow(g.open)} no pieces of its own, ${g.named.length} named here` : '';
  return `${arrow(g.open)} ${g.ticked ? '✓ ' : ''}${g.count}`;
}
const TICKED: Rec = { label: 'All pieces done', tone: 'success' };

/** One piece as a row set in under its plan step: its state, what it waits for, its slot, model and minutes, how it ended. */
function pieceRow(d: Draw, it: M.Item, g: P.PieceGroup, p: P.Piece, planNo: Map<string, number>, fold: Rec): Rec {
  const also = p.alsoFor.map((x) => planNo.get(x) ?? 0).filter(Boolean);
  const chip = stepChip({ status: p.state });
  const bits = [
    p.waits,
    p.slot ? `slot ${p.slot}` : '',
    d.narrow ? M.modelLabel(p.model) : '',
    p.minutes ? `${p.minutes} min` : '',
    also.length ? `also does plan step${s(also.length)} ${also.join(', ')}` : '',
    p.ended ? `ended: ${p.ended}` : '',
  ].filter(Boolean).join(' · ');
  const head = { text: `↳ Piece ${p.n}: ${p.title}`, sub: bits };
  return {
    id: `piece-${safe(g.id)}-${safe(p.id)}`, kind: P.PIECE_KIND, readOnly: true, piece: p.id, under: g.id,
    ...(p.state === 'running' && !p.ended ? { anim: 'running' } : {}),
    cells: d.narrow ? [head, { chip }] : [head, { text: M.modelLabel(p.model), sub: p.slot ? `slot ${p.slot}` : 'piece' }, { chip }],
    menu: [fold],
  };
}

/** A piece named under another plan step it also does the work of: a mention, never counted here. */
function namedRow(d: Draw, g: P.PieceGroup, np: P.NamedPiece, fold: Rec): Rec {
  const chip = stepChip({ status: np.state });
  const head = { text: `↳ Piece ${np.n}: ${np.title}`, sub: `Also does this step; it stands under plan step ${np.standsUnderN} and is counted there` };
  return {
    id: `named-${safe(g.id)}-${safe(np.id)}`, kind: P.PIECE_KIND, readOnly: true, named: true, piece: np.id, under: g.id,
    cells: d.narrow ? [head, { chip }] : [head, { text: '', sub: '' }, { chip }], menu: [fold],
  };
}

/** The rows a group's pieces add under its plan step (nothing while it is folded). */
function groupRows(d: Draw, it: M.Item, g: P.PieceGroup, planNo: Map<string, number>): Rec[] {
  if (!g.open) return [];
  const fold = foldPress(it, g);
  return [...g.pieces.map((p) => pieceRow(d, it, g, p, planNo, fold)), ...g.named.map((np) => namedRow(d, g, np, fold))];
}

/**
 * A plan's or build's steps as rows that open. `kind`: `plan` = the plan's own steps (edited while the plan can be;
 * on a build the splitter made build steps for they are shown as they were written, each with the build steps that
 * do its work), `build` = the build steps the splitter made (what runs).
 *
 * `pieces` (the plan's own steps only): the build's pieces (`tablePieces(d, it)`: its live ones, or its kept ones after
 * it was stopped or has landed). Each plan step then has its pieces set in under it as read-only rows, its count and
 * its fold arrow; pieces the splitter made by itself stand on top under "Getting ready". With none it is as before.
 */
export function stepsGrid(d: Draw, it: M.Item, kind: 'plan' | 'build' = 'plan', pieces?: P.BuildPieces | null): Rec {
  const made = M.designView(it);
  const asWritten = kind === 'plan' && !!made; // the plan beside its build steps: it does not run
  const editable = kind === 'plan' && M.EDITABLE.has(it.status);
  const steps: Rec[] = kind === 'build' ? (it.buildSteps as Rec[]) : it.steps;
  const total = steps.length;
  const waits = asWritten ? new Map<string, string>() : M.waitLines(steps as M.Step[]);
  const planNo = new Map((it.steps as Rec[]).map((p, i) => [p.id as string, i + 1]));
  // the splitter's pieces under the plan's own steps; open or folded as he left them (else open while it runs)
  const folds = piecesFolds(d.live, it.id);
  const groups: P.PieceGroup[] = kind === 'plan' && pieces && pieces.pieces.length
    ? pieces.groups.map((g) => ({ ...g, open: P.isOpen(folds, it.id, g.id, pieces.running).open }))
    : [];
  const groupOf = new Map(groups.map((g) => [g.id, g]));
  const ready = groupOf.get(P.GETTING_READY_ID);
  const top: Rec[] = ready ? [{
    id: P.GETTING_READY_ID, kind: 'piece-group', readOnly: true,
    cells: d.narrow ? [{ text: P.GETTING_READY, sub: `${groupLine(ready)} · pieces the splitter made by itself`, ...(ready.ticked ? { chips: [TICKED] } : {}) }, { chip: stepChip({ status: ready.ticked ? 'done' : ready.running ? 'running' : 'todo' }) }]
      : [{ text: P.GETTING_READY, sub: `${groupLine(ready)} · pieces the splitter made by itself`, ...(ready.ticked ? { chips: [TICKED] } : {}) }, { text: '', sub: '' }, { chip: stepChip({ status: ready.ticked ? 'done' : ready.running ? 'running' : 'todo' }) }],
    action: foldPress(it, ready), menu: [foldPress(it, ready)],
  }, ...groupRows(d, it, ready, planNo)] : [];
  const rows = [...top, ...steps.flatMap((st, i) => {
    const group = groupOf.get(st.id as string);
    const hasPieces = !!group && (group.total > 0 || group.named.length > 0);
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
    const bits = [hasPieces ? groupLine(group!) : '', cap(builtBy), cap(covers), wait, modelBit, !asWritten && st.minutes ? `${st.minutes} min` : '', (st.files ?? []).length ? `${st.files.length} file${s(st.files.length)}` : '', M.subStepCount(st) ? `${M.subStepCount(st)} sub-step${s(M.subStepCount(st))}` : '', running ? `running ${span(M.ranFor(st, d.at))}` : '', asWritten ? '' : firstLine(st.result, 90)].filter(Boolean).join(' · ');
    const editing = editable && open && isEditing(d.live, it.id, st.id);
    const menu: Rec[] = [act('open', open ? 'Close' : 'Open', 'step.show', { id: it.id, step: st.id })];
    if (hasPieces) menu.push(foldPress(it, group!));
    if (editable) {
      menu.push(editPress(d, it.id, st.id, editing));
      if (kind === 'plan') menu.push(addSubPress(d, it.id, st));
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
      if (editing) {
        const save = (field: string, text: string) => mut(d, act(`save-${field}`, text, 'step.edit', { id: it.id, step: st.id }));
        detail.push({ kind: 'form', id: `step-${safe(st.id)}`, label: `Step ${i + 1}`, fields: [
          { id: 'title', kind: 'text', label: 'Step', value: st.title, required: true, wide: true, max: 600, save: save('title', 'Save the step name'), ...(d.lock ? { disabled: d.lock } : {}) },
          { id: 'text', kind: 'area', label: 'What to do', value: st.text ?? '', rows: 5, max: 100_000, wide: true, save: save('text', 'Save what to do'), ...(d.lock ? { disabled: d.lock } : {}) },
          { id: 'files', kind: 'area', label: 'Files it may touch', hint: 'One path on a line. Steps that touch the same files never run side by side.', value: (st.files ?? []).join('\n'), rows: 3, save: save('files', 'Save the files'), ...(d.lock ? { disabled: d.lock } : {}) },
          { id: 'model', kind: 'select', label: 'Model', hint: `${modelWord(run.model)}: ${run.why}.`, value: st.model ?? '', options: modelOptions(`Not picked (${M.modelLabel(run.suggested)})`), save: mut(d, act('save-model', 'Set the model', 'model.set', { id: it.id, step: st.id })), ...(d.lock ? { disabled: d.lock } : {}) },
        ] }, ...subStepsGrid(d, it, st, i + 1, true));
      } else if (editable) {
        // the reading view: everything the step holds, as words; Edit switches it to the fields above
        detail.push(...reading([
          { label: 'Status', chip },
          { label: 'Model', value: `${M.modelLabel(run.model)}: ${run.why}` },
          { label: 'Waiting', value: wait ? (st.waitWhy ? `${wait}: ${st.waitWhy}` : wait) : '' },
          { label: 'Files', value: (st.files ?? []).join(', ') },
          { label: 'Done means', value: (st.checks ?? []).join(' · ') },
        ], st.text), ...subStepsGrid(d, it, st, i + 1, true));
        if (st.result) detail.push({ kind: 'section', id: `result-${safe(st.id)}`, title: 'Result', blocks: [{ kind: 'text', text: str(st.result, 4000), mono: true }] });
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
        detail.push(...paragraphs(st.text), ...(kind === 'plan' ? subStepsGrid(d, it, st, i + 1, false) : []));
        if (st.result && !asWritten) detail.push({ kind: 'section', id: `result-${safe(st.id)}`, title: 'Result', blocks: [{ kind: 'text', text: str(st.result, 4000), mono: true }] });
      }
      const acts = menu.filter((m) => !m.items && !m.separator && m.id !== 'open');
      if (editing && locked) detail.push({ kind: 'actions', id: `step-acts-${safe(st.id)}`, items: acts.filter((m) => m.id === 'edit' || m.id === 'keep' || m.id === 'kill') });
      else if (acts.length && !locked) detail.push({ kind: 'actions', id: `step-acts-${safe(st.id)}`, items: acts });
      else if (running && !st.kill) detail.push({ kind: 'actions', id: `step-acts-${safe(st.id)}`, items: menu.filter((m) => m.id === 'keep' || m.id === 'kill') });
    }
    const head: Rec = { text: `${i + 1}. ${st.title}`, sub: bits, ...(hasPieces && group!.ticked ? { chips: [TICKED] } : {}) };
    return [{
      id: st.id, open, ...(open ? { detail } : {}), ...(running ? { anim: 'running' } : {}),
      ...(hasPieces ? { pieces: { count: group!.count, done: group!.done, total: group!.total, ticked: group!.ticked, open: group!.open } } : {}),
      cells: d.narrow ? [head, { chip }]
        : [head, asWritten ? { text: st.model ? M.modelLabel(st.model) : '', sub: st.model ? 'set by hand' : '' } : { text: M.modelLabel(run.model), sub: M.pickedBy(run.source) }, { chip }],
      action: act('open', open ? 'Close the step' : 'Open the step', 'step.show', { id: it.id, step: st.id }), menu,
    }, ...(group ? groupRows(d, it, group, planNo) : [])];
  })];
  return {
    kind: 'grid', id: kind === 'build' ? 'build-steps' : 'steps', label: kind === 'build' ? `Build steps of ${it.title}` : made ? `The plan's own steps of ${it.title}` : `Steps of ${it.title}`,
    columns: d.narrow ? [{ id: 'step', label: 'Step', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }] : [{ id: 'step', label: 'Step', size: 'main' }, { id: 'model', label: 'Model', size: 'narrow' }, { id: 'status', label: 'Status', size: 'narrow' }],
    rows,
    ...(groups.length ? { count: pieces!.line } : {}),
    empty: { kind: 'state', state: 'empty', title: 'No steps yet', text: editable ? 'Add the first step on the line below. A plan with no steps can still be queued: the pipeline builds it as one step.' : 'This build has no steps.' },
  };
}

/** The line under a plan's steps that adds one. */
export function newStepForm(d: Draw, it: M.Item): Rec {
  return { kind: 'form', id: 'step-add', label: 'Add a step', inline: true, fields: [{ id: 'title', kind: 'text', label: 'New step', placeholder: 'What this step builds', required: true, wide: true, max: 600, ...(d.lock ? { disabled: d.lock } : {}) }], actions: [mut(d, act('add', 'Add step', 'step.add', { id: it.id }, { fields: ['title'] }))] };
}
