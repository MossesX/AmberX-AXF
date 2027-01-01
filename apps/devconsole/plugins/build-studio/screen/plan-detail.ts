/**
 * Build Studio's screen: an open plan or build (everything above its steps, its steps with the splitter's pieces set in
 * under them, its sub builds), and its row in a list.
 *
 * The plan's own page and the build's page are one drawing (`itemDetail`), so they show the same:
 *   - the splitter's pieces under each plan step (screen/steps.ts `stepsGrid` with `tablePieces`: live while it runs,
 *     the kept ones with how each ended after a stop or a landing), "Getting ready" on top, read only; no section of
 *     their own. The line "7 plan steps, 25 pieces: 8 done, 6 running, 11 to go" (or that it is being split) is above.
 *   - a step that moved to a sub build stays in the list, greyed, "Moved to the sub build" and why it failed; a tap
 *     opens the sub build (shared.ts `stepRow`).
 *   - a build's status says "Landed, 2 steps moved to a sub build", never just Landed; its sub builds are listed under
 *     the fold line ("1 sub build, waiting for you"), each opening with a tap.
 *   - a sub build's page starts with where it came from: the build (a tap opens it), the step that failed, why, and
 *     each try so far; while it waits for Brett's word it says so and offers to queue it (only on his tap).
 *   - a step with tries has a line for each: what it did, why it stopped, what the next one does differently.
 * Everything here is read from the document on each drawing, so a piece's change shows at once, and what is open or
 * folded is kept where it always is (`Live`, the rule at screen/shared.ts), so a live update folds nothing.
 */
import { CONTRACT } from '../contract';
import * as M from '../model';
import { shortStamp, timesLine } from '../orchorder';
import * as R from '../rows';
import * as SB from '../subbuilds';
import { itemMenu, recallItems, sendItems } from './plan-menu';
import { newStepForm, stepsGrid, tablePieces, piecesFolds } from './steps';
import { SCOPES, str, s, label, act, safe, statusChip, stepChip, timer, typeLabel, appName, modelWord, mut, typeOptions, appOptions, modelOptions, container, stepRow, piecesLineNote, joinLine, SUB_BUILD_CHIP } from './shared';
import type { Rec, Section, Draw } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */

/* ------------------------------------------------------------------ sub builds, moved steps and tries */

/** Where a plan or build opens when it is tapped: the list its status is in. */
const sectionOf = (it: Rec): Section => (M.EDITABLE.has(it.status) ? 'plans' : M.laneOf(it as M.Item) === 'test' ? 'test-lane' : 'builds');

/** One try as a line: what it did, why it stopped, what the next one does differently. */
export interface TryLine { n: number; label: string; value: string }
/** The tries of a step (or of a sub build's origin) as lines, in order. Pure. */
export function tryLines(tries: unknown): TryLine[] {
  return (Array.isArray(tries) ? tries : []).filter((t) => t && typeof t === 'object')
    .map((t: Rec, i) => ({ n: Number.isInteger(t.n) && t.n > 0 ? t.n : i + 1, did: str(t.did, 600), stopped: str(t.stopped, 600), next: str(t.next, 600) }))
    .sort((a, b) => a.n - b.n)
    .map((t) => ({ n: t.n, label: `Try ${t.n}`, value: [t.did ? `Did: ${t.did}` : 'No record of what it did', t.stopped ? `Stopped: ${t.stopped}` : '', t.next ? `Next: ${t.next}` : ''].filter(Boolean).join(' · ') }));
}

/** The head of a sub build's page: the build it came from, the step that failed, why, and each try so far. */
function subBuildHead(d: Draw, it: M.Item): Rec[] {
  const items = d.doc.items as M.Item[];
  const head = SB.subHead(items as unknown as SB.SubItem[], it as unknown as SB.SubItem);
  if (!head) return [];
  const parent = items.find((x) => x.id === head.parent.id) ?? null;
  const waiting = !!it.subWaiting && !it.subQueue && SB.subState(it as unknown as SB.SubItem) === 'waiting';
  const blocks: Rec[] = [{ kind: 'facts', id: 'sub-build-facts', items: [
    { label: 'Came from', value: head.parent.found ? head.parent.title : `${head.parent.id} (no longer in the lists: archived)` },
    { label: 'The step that failed', value: head.failedStep.title || 'Not said' },
    ...(head.why ? [{ label: 'Why it failed', value: str(head.why, 2000) }] : []),
    ...(head.branch ? [{ label: 'Unfinished work', value: `Kept on the branch ${head.branch}` }] : []),
    { label: 'Tries so far', value: head.tries.length ? `${head.tries.length}` : 'None yet' },
  ] }];
  const tries = tryLines(head.tries);
  if (tries.length) blocks.push({ kind: 'facts', id: 'sub-build-tries', items: tries.map((t) => ({ label: t.label, value: t.value })) });
  if (waiting) {
    blocks.push({ kind: 'note', id: 'sub-build-waiting', tone: 'accent', text: `It waits for your word to be queued${parent && parent.status !== 'landed' ? `; it starts once "${parent.title}" has landed` : ''}.`,
      actions: [mut(d, act('sub-queue', 'Queue the sub build', 'sub-build.queue', { id: it.id }, { tone: 'primary', say: true, hint: 'Only your own tap queues it' }))] });
  } else if (it.subQueue) {
    blocks.push({ kind: 'note', id: 'sub-build-waiting', text: `Your word is kept: it is queued once ${parent ? `"${parent.title}"` : 'its build'} has landed.` });
  }
  const acts: Rec[] = parent ? [act('parent-open', 'Open the build it came from', 'plan', { id: parent.id, in: sectionOf(parent) }, { hint: `Open ${parent.title}` })] : [];
  if (acts.length) blocks.push({ kind: 'actions', id: 'sub-build-acts', items: acts });
  return [{ kind: 'section', id: 'sub-build-from', title: `Sub build of ${head.parent.title}`, blocks }];
}

/** The sub builds of a build, under the fold line ("1 sub build, waiting for you"); each opens with a tap. */
function subBuildsList(d: Draw, it: M.Item): Rec[] {
  const items = d.doc.items as M.Item[];
  const subs = SB.subsOf(items as unknown as SB.SubItem[], it.id) as unknown as M.Item[];
  if (!subs.length) return [];
  const rows = subs.map((sub, i) => {
    const state = SB.SUB_STATE_WORDS[SB.subState(sub as unknown as SB.SubItem)];
    const line = R.piecesLineOf(sub, d.doc);
    const chip = statusChip(sub, d.at);
    const head = { text: `${joinLine(i === subs.length - 1)} ${sub.title}`, sub: [state, line.totals.pieces || line.splitting ? line.line : ''].filter(Boolean).join(' · '), chips: [SUB_BUILD_CHIP] };
    const open = act('open', 'Open the sub build', 'plan', { id: sub.id, in: sectionOf(sub) }, { hint: `Open ${sub.title}` });
    const menu: Rec[] = [open];
    if (SB.subState(sub as unknown as SB.SubItem) === 'waiting' && !sub.subQueue) menu.push(mut(d, act('sub-queue', 'Queue the sub build', 'sub-build.queue', { id: it.id, sub: sub.id }, { say: true, hint: 'Only your own tap queues it' })));
    return { id: sub.id, kind: R.SUB_BUILD_ROW_KIND, sub: true, parentId: it.id, depth: 1, cells: [head, { chip }], action: open, menu };
  });
  return [{ kind: 'section', id: 'sub-builds', title: SB.foldLine(items as unknown as SB.SubItem[], it.id), badge: subs.length, blocks: [
    { kind: 'grid', id: 'sub-builds', label: `Sub builds of ${it.title}`, columns: [{ id: 'sub-build', label: 'Sub build', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }], rows },
  ] }];
}

/**
 * The steps table of the page: the plan's steps with the pieces set in under them (steps.ts), a step that moved to a
 * sub build greyed with its words and a tap that opens the sub build (shared.ts `stepRow`), and on a step with tries
 * how many on its row and a line for each when it is open.
 */
function pageSteps(d: Draw, it: M.Item, pieces: ReturnType<typeof tablePieces> | null): Rec {
  const grid = stepsGrid(d, it, 'plan', pieces);
  const table = R.stepRows(it, { doc: d.doc, folds: piecesFolds(d.live, it.id) });
  const byId = new Map(table.rows.map((r) => [r.id, r]));
  const items = d.doc.items as M.Item[];
  const stepsById = new Map((it.steps as Rec[]).map((x) => [String(x.id), x]));
  grid.rows = (grid.rows as Rec[]).map((row) => {
    const st = stepsById.get(String(row.id));
    if (!st || row.kind) return row; // a piece, a named piece or "Getting ready": as steps.ts drew it
    let out = row;
    const data = byId.get(String(row.id));
    if (data?.moved) {
      // only what a move adds: steps.ts already drew the pieces' count, arrow and tick
      out = stepRow(d, row, { ...data, pieces: null }, it.id);
      const sub = items.find((x) => x.id === data.moved!.opens);
      out.menu = (out.menu as Rec[]).filter((m) => m.id !== 'open-sub');
      if (sub) {
        out.action = act('open-sub', 'Open the sub build', 'plan', { id: sub.id, in: sectionOf(sub) }, { hint: `${data.moved.label}. ${data.moved.why}` });
        out.menu.unshift(out.action);
      } else {
        delete out.action;
        out.cells = out.cells.map((c: Rec, i: number) => (i === 0 ? { ...c, sub: [c.sub, 'the sub build is archived'].filter(Boolean).join(' · ') } : c));
      }
    }
    const tries = tryLines(st.tries);
    if (tries.length) {
      out = { ...out, cells: out.cells.map((c: Rec, i: number) => (i === 0 ? { ...c, sub: [c.sub, `${tries.length} tr${tries.length === 1 ? 'y' : 'ies'}`].filter(Boolean).join(' · ') } : c)) };
      if (out.open && Array.isArray(out.detail)) out.detail = [...out.detail, { kind: 'facts', id: `tries-${safe(String(st.id))}`, items: tries.map((t) => ({ label: t.label, value: t.value })) }];
    }
    return out;
  });
  return grid;
}

/** The tries of the pieces (the build steps the splitter made), a line for each, since a piece's row is only read. */
function pieceTries(it: M.Item): Rec[] {
  const bs: Rec[] = Array.isArray(it.buildSteps) && it.buildSteps.length ? it.buildSteps : Array.isArray(it.keptPieces) ? it.keptPieces : [];
  const blocks: Rec[] = [];
  bs.forEach((st, i) => {
    const tries = tryLines(st.tries);
    if (!tries.length) return;
    blocks.push({ kind: 'facts', id: `piece-tries-${safe(String(st.id ?? i))}`, items: [{ label: `Piece ${i + 1}`, value: str(st.title, 300), chip: stepChip(st) }, ...tries.map((t) => ({ label: t.label, value: t.value }))] });
  });
  return blocks.length ? [{ kind: 'section', id: 'piece-tries', title: 'Tries of the pieces', badge: blocks.length, blocks }] : [];
}

/** Everything about a plan or build, under its row. */
export function itemDetail(d: Draw, it: M.Item, where: Section): Rec[] {
  const editable = M.EDITABLE.has(it.status);
  const steps: Rec[] = it.steps;
  const made = M.designView(it);
  // the splitter's pieces: live while it runs, the kept ones (with how each ended) after a stop or a landing
  const pieces = tablePieces(d, it);
  const line = R.piecesLineOf(it, d.doc);
  const out: Rec[] = [...subBuildHead(d, it)];
  // everything above the steps: in its own container on the Plans screen (`details`, below), as it is elsewhere
  const above: Rec[] = [];
  const b: Rec = it.build ?? {};
  if (editable) {
    const save = (field: string, text: string) => mut(d, act(`save-${field}`, text, 'plan.edit', { id: it.id }));
    const dis = d.lock ? { disabled: d.lock } : {};
    above.push({ kind: 'form', id: 'plan', label: `Plan: ${it.title}`, fields: [
      { id: 'title', kind: 'text', label: 'Plan', value: it.title, required: true, wide: true, max: 600, save: save('title', 'Save the name'), ...dis },
      { id: 'notes', kind: 'area', label: 'Notes', value: it.notes ?? '', rows: 5, max: 100_000, wide: true, placeholder: 'What it is for, and anything a build has to know', save: save('notes', 'Save the notes'), ...dis },
      { id: 'type', kind: 'select', label: 'Type', value: it.type ?? '', options: typeOptions(), save: save('type', 'Set the type'), ...dis },
      { id: 'app', kind: 'select', label: 'App', value: it.app ?? '', options: [...appOptions(d), ...(it.app && !d.apps.some((a) => a.id === it.app) ? [{ id: it.app as string, label: it.app as string }] : [])], save: save('app', 'Set the app'), ...dis },
      { id: 'priority', kind: 'select', label: 'Priority', value: it.priority ?? '', options: CONTRACT.priorities.map((p) => ({ id: p, label: p || 'No priority' })), save: save('priority', 'Set the priority'), ...dis },
      { id: 'model', kind: 'select', label: 'Build model', value: it.model ?? '', options: modelOptions(), hint: M.buildModel(it).suggestedWhy, save: save('model', 'Set the model'), ...dis },
    ] });
    const scopes: string[] = it.scopes ?? [];
    above.push({ kind: 'toolbar', id: 'plan-kind', label: 'Kind of build', groups: [{ label: 'Kind of build', items: [
      { kind: 'text', id: 'kind-label', text: scopes.length ? 'Kind of build (it reads the rules for these):' : 'Kind of build (none picked: it reads every rule):' },
      ...SCOPES.map(([id, text]) => mut(d, act(`scope-${id}`, text, 'plan.edit', { id: it.id, scopes: scopes.includes(id) ? scopes.filter((x) => x !== id) : [...scopes, id] }, { on: scopes.includes(id) }))),
    ] }] });
  } else {
    const t = timer(it, d.at);
    const pr = b.pr?.number ?? it.pr;
    const chip = statusChip(it, d.at);
    above.push({ kind: 'facts', items: [
      // never just Landed when steps moved: "Landed, 2 steps moved to a sub build"
      { label: 'Status', value: it.stop ? `Being stopped: it goes back to ${it.stop.to} once the pipeline has cleared what it left` : '', chip: { ...chip, label: SB.parentStatusWords(it as unknown as SB.SubItem, String(chip.label)) } },
      ...(t.head ? [{ label: t.sub === 'it took' ? 'It took' : t.sub === 'running' ? 'Running for' : 'Waiting for', value: t.head }] : []),
      ...timesLine(it as Rec).map((x) => ({ label: x.label, value: x.text })),
      { label: 'Lane', value: M.laneOf(it) === 'test' ? `Test lane${it.testLand ? ', then it lands' : ': it never lands on main'}` : `Live${it.emergency ? ', sent as an emergency' : ''}` },
      { label: 'Type and app', value: [typeLabel(it.type), appName(d.doc, it.app)].filter(Boolean).join(' · ') || 'Not said' },
      { label: 'Model', value: it.model ? `${M.modelLabel(it.model)} for the whole build` : M.buildModel(it).suggestedWhy },
      ...(pr ? [{ label: 'Pull request', value: `#${pr}${b.pr?.state ? ` (${b.pr.state})` : ''}${b.pr?.url ? ` · ${b.pr.url}` : ''}` }] : []),
      ...(b.ci?.state ? [{ label: 'CI', value: '', chip: { label: String(b.ci.state), ...(b.ci.state === 'green' || b.ci.state === 'passed' || b.ci.state === 'success' ? { tone: 'success' } : b.ci.state === 'red' || b.ci.state === 'failed' ? { tone: 'danger' } : { anim: 'ci' }) } }] : []),
      ...((b.fixPrs ?? []).length ? [{ label: 'Fix pull requests', value: (b.fixPrs as Rec[]).map((x) => `#${x.number} (${x.state})`).join(', ') }] : []),
      ...(made ? [{ label: 'Build steps', value: `The splitter made ${made.made} build step${s(made.made)} from the plan's ${made.from} step${s(made.from)}. ${made.atOnce} start${made.atOnce === 1 ? 's' : ''} at once${made.slots ? ` (cut for ${made.slots} step slot${s(made.slots)})` : ''}; they run in ${made.groups} group${s(made.groups)}. Each stands as a piece under the plan step it does.` }] : []),
      ...(b.pipeline?.note ? [{ label: 'The pipeline says', value: str(b.pipeline.note, 600) }] : []),
    ] });
    if (it.notes) above.push({ kind: 'text', text: str(it.notes, 20_000) });
  }
  // an open plan is three containers, one under the other: its details (named by its title, closed until asked for),
  // its steps (open) and the new step line (closed); each opens and closes by itself (screen/shared.ts `container`)
  if (where === 'plans') out.push(container(d, 'details', it.id, it.title, above, { hint: `the details of ${it.title}` }));
  else out.push(...above);
  out.push(...subBuildsList(d, it));
  const allOpen = steps.length > 0 && steps.every((st) => d.live.steps.has(st.id));
  const expand = steps.length > 1 ? [act('expand', allOpen ? 'Collapse all' : 'Expand all', 'steps.expand', { id: it.id, all: !allOpen }, { tone: 'quiet' })] : [];
  // the pieces stand under the plan steps they do (no section of their own); the line counts them, live
  const hasPieces = pieces.pieces.length > 0;
  const stepBlocks: Rec[] = [...(hasPieces || line.splitting ? [piecesLineNote(line, it.id)] : []), pageSteps(d, it, hasPieces ? pieces : null)];
  out.push(container(d, 'steps', it.id, steps.length ? 'Steps' : 'Steps: none yet', stepBlocks, { badge: steps.length, actions: expand, hint: `the steps of ${it.title}` }));
  out.push(...pieceTries(it));
  if (editable) out.push(container(d, 'new-step', it.id, 'New step', [newStepForm(d, it)], { hint: 'the new step line' }));
  const splitLines: string[] = Array.isArray(b.split?.lines) ? b.split.lines : [];
  if (splitLines.length && where !== 'plans') {
    out.push({ kind: 'section', id: 'split-log', title: 'Split log', badge: splitLines.length,
      blocks: [{ kind: 'text', mono: true, text: str(splitLines.join('\n'), 20_000) }] });
  }
  const send = sendItems(d, it);
  const back = recallItems(d, it);
  const more: Rec[] = [];
  if (!CONTRACT.modelAssignment.closed.includes(it.status)) more.push(act('models', 'Model assignment', 'models', { id: it.id }));
  more.push(act('text', 'Copy as text', 'plan.text', { id: it.id }, { say: true }));
  if (M.EDITABLE.has(it.status) || it.status === 'landed') more.push(mut(d, act('archive', 'Archive', 'archive.add', { id: it.id }, { say: true })));
  if (editable) more.push(mut(d, act('remove', 'Remove', 'plan.remove', { id: it.id }, { tone: 'danger', hint: 'It can be brought back with Undo' })));
  out.push({ kind: 'actions', id: 'plan-acts', items: [...send, ...back, ...more] });
  const history: Rec[] = (it.history ?? []).slice(-12).reverse();
  if (history.length && where !== 'plans') {
    out.push({ kind: 'section', id: 'history', title: 'What happened', blocks: [{ kind: 'grid', id: 'history', label: `What happened to ${it.title}`,
      columns: [{ id: 'what', label: 'What', size: 'main' }, { id: 'when', label: 'When', size: 'narrow' }],
      rows: history.map((h, i) => ({ id: `h${i}`, cells: [{ text: `${label(h.from)} to ${label(h.to)}`, sub: [h.by ? `by ${h.by}` : '', str(h.why, 200)].filter(Boolean).join(' · ') }, { text: shortStamp(h.at) }] })) }] });
  }
  return out;
}

/** One plan or build as a row of a list. */
export function itemRow(d: Draw, it: M.Item, where: Section): Rec {
  const steps: Rec[] = M.runSteps(it); // what runs and is counted: the build steps the splitter made, when there are some
  const done = steps.filter((x) => x.status === 'done').length;
  const open = d.live.item === it.id;
  const sub = [typeLabel(it.type), appName(d.doc, it.app), it.priority, M.laneOf(it) === 'test' ? 'test lane' : '', M.designSaid(it) || `${steps.length} step${s(steps.length)}`].filter(Boolean).join(' · ');
  const chip = statusChip(it, d.at);
  const t = timer(it, d.at);
  const stepsCell = steps.length ? { text: `${done} of ${steps.length}`, meter: { value: done, max: steps.length } } : { text: 'None' };
  const pr = it.build?.pr?.number ?? it.pr;
  // (the cells follow the columns of the grid they are in: the ones he hid are left out, `shownColumns`)
  const hidden = where === 'plans' ? d.view.plans.hidden : d.view.builds.hidden;
  const all: Array<[string, Rec]> = where === 'plans'
    ? [['title', { text: it.title, sub }], ['status', { chip }], ['steps', stepsCell], ['model', { text: modelWord(it.model) }], ['updated', { text: shortStamp(it.updatedAt) }]]
    : [['build', { text: it.title, sub }], ['status', { chip }], ['steps', stepsCell], ['time', { text: t.head, sub: t.sub }], ['pr', { text: pr ? `#${pr}` : '' }], ['when', { text: shortStamp(it.statusAt) }]];
  const cells = d.narrow
    ? [{ text: it.title, sub: [sub, t.head ? `${t.sub} ${t.head}` : ''].filter(Boolean).join(' · ') }, { chip }]
    : all.filter(([id]) => !hidden.includes(id)).map(([, c]) => c);
  return {
    id: it.id, cells, open, ...(open ? { detail: itemDetail(d, it, where) } : {}), ...(chip.anim && chip.anim !== 'landed' ? { anim: chip.anim } : {}),
    action: act('open', open ? `Close` : `Open`, 'plan', { id: it.id, in: where, toggle: true }), menu: itemMenu(d, it, where),
  };
}
