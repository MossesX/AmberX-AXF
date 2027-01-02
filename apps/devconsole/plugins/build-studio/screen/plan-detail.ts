/** Build Studio's screen: an open plan or build (everything above its steps), and its row in a list. */
import { CONTRACT } from '../contract';
import * as M from '../model';
import { shortStamp, timesLine } from '../orchorder';
import { itemMenu, recallItems, sendItems } from './plan-menu';
import { newStepForm, stepsGrid } from './steps';
import { SCOPES, str, s, label, act, statusChip, timer, typeLabel, appName, modelWord, mut, typeOptions, appOptions, modelOptions, container, card } from './shared';
import type { Rec, Section, Draw } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Everything about a plan or build, under its row. */
export function itemDetail(d: Draw, it: M.Item, where: Section): Rec[] {
  const editable = M.EDITABLE.has(it.status);
  const steps: Rec[] = it.steps;
  const made = M.designView(it);
  const shown: Rec[] = made ? [...(it.buildSteps as Rec[]), ...steps] : steps;
  const out: Rec[] = [];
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
    above.push({ kind: 'facts', items: [
      { label: 'Status', value: it.stop ? `Being stopped: it goes back to ${it.stop.to} once the pipeline has cleared what it left` : '', chip: statusChip(it, d.at) },
      ...(t.head ? [{ label: t.sub === 'it took' ? 'It took' : t.sub === 'running' ? 'Running for' : 'Waiting for', value: t.head }] : []),
      ...timesLine(it as Rec).map((x) => ({ label: x.label, value: x.text })),
      { label: 'Lane', value: M.laneOf(it) === 'test' ? `Test lane${it.testLand ? ', then it lands' : ': it never lands on main'}` : `Live${it.emergency ? ', sent as an emergency' : ''}` },
      { label: 'Type and app', value: [typeLabel(it.type), appName(d.doc, it.app)].filter(Boolean).join(' · ') || 'Not said' },
      { label: 'Model', value: it.model ? `${M.modelLabel(it.model)} for the whole build` : M.buildModel(it).suggestedWhy },
      ...(pr ? [{ label: 'Pull request', value: `#${pr}${b.pr?.state ? ` (${b.pr.state})` : ''}${b.pr?.url ? ` · ${b.pr.url}` : ''}` }] : []),
      ...(b.ci?.state ? [{ label: 'CI', value: '', chip: { label: String(b.ci.state), ...(b.ci.state === 'green' || b.ci.state === 'passed' || b.ci.state === 'success' ? { tone: 'success' } : b.ci.state === 'red' || b.ci.state === 'failed' ? { tone: 'danger' } : { anim: 'ci' }) } }] : []),
      ...((b.fixPrs ?? []).length ? [{ label: 'Fix pull requests', value: (b.fixPrs as Rec[]).map((x) => `#${x.number} (${x.state})`).join(', ') }] : []),
      ...(made ? [{ label: 'Build steps', value: `The splitter made ${made.made} build step${s(made.made)} from the plan's ${made.from} step${s(made.from)}. ${made.atOnce} start${made.atOnce === 1 ? 's' : ''} at once${made.slots ? ` (cut for ${made.slots} step slot${s(made.slots)})` : ''}; they run in ${made.groups} group${s(made.groups)}.` }] : []),
      ...(b.pipeline?.note ? [{ label: 'The pipeline says', value: str(b.pipeline.note, 600) }] : []),
    ] });
    // the notes are a card of their own under the facts, not loose words on the page
    if (it.notes) above.push(card('plan-notes', 'Notes', [{ kind: 'text', text: str(it.notes, 20_000) }]));
  }
  // an open plan is three containers, one under the other: its details (named by its title, closed until asked for),
  // its steps (open) and the new step line (closed); each opens and closes by itself (screen/shared.ts `container`)
  if (where === 'plans') out.push(container(d, 'details', it.id, it.title, above, { hint: `the details of ${it.title}` }));
  else out.push(...above);
  const allOpen = shown.length > 0 && shown.every((st) => d.live.steps.has(st.id));
  const expand = shown.length > 1 ? [act('expand', allOpen ? 'Collapse all' : 'Expand all', 'steps.expand', { id: it.id, all: !allOpen }, { tone: 'quiet' })] : [];
  // the build steps the splitter made are what runs: they come first; the plan's own steps stay below, as written
  if (made) {
    // (the card's own line under its heading says what they are: no loose paragraph under a bare heading)
    out.push(card('build-steps', editable ? 'Build steps of the last run' : 'Build steps', [stepsGrid(d, it, 'build')], { badge: made.made, actions: expand, text: editable
      ? `The splitter made these ${made.made} from the plan's ${made.from} step${s(made.from)} for the run that failed. They are dropped when the plan is recalled; the next send makes new ones.`
      : `The splitter made these ${made.made} from the plan's ${made.from} step${s(made.from)}; ${made.atOnce} start${made.atOnce === 1 ? 's' : ''} at once. They are what runs. The plan below stays as it was written.` }));
  }
  out.push(container(d, 'steps', it.id, made ? "The plan's own steps" : steps.length ? 'Steps' : 'Steps: none yet', [stepsGrid(d, it)],
    { badge: steps.length, actions: made ? [] : expand, hint: `the steps of ${it.title}` }));
  if (editable) out.push(container(d, 'new-step', it.id, 'New step', [newStepForm(d, it)], { hint: 'the new step line' }));
  const splitLines: string[] = Array.isArray(b.split?.lines) ? b.split.lines : [];
  if (splitLines.length && where !== 'plans') {
    out.push(card('split-log', 'Split log', [{ kind: 'text', mono: true, text: str(splitLines.join('\n'), 20_000) }], { badge: splitLines.length }));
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
    out.push(card('history', 'What happened', [{ kind: 'grid', id: 'history', label: `What happened to ${it.title}`,
      columns: [{ id: 'what', label: 'What', size: 'main' }, { id: 'when', label: 'When', size: 'narrow' }],
      rows: history.map((h, i) => ({ id: `h${i}`, cells: [{ text: `${label(h.from)} to ${label(h.to)}`, sub: [h.by ? `by ${h.by}` : '', str(h.why, 200)].filter(Boolean).join(' · ') }, { text: shortStamp(h.at) }] })),
      empty: { kind: 'state', state: 'empty', title: 'Nothing happened yet', text: 'Each move of this plan or build shows here.' } }], { badge: history.length }));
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
