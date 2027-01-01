/** Build Studio's screen: its own commands (go, filter, sort, search, what opens and closes), and what any command of the plugin does to the screen once it ran. */
import type { PluginContext, PluginRun } from '../../../../../framework/core/amberx-plugin-contract';
import * as A from '../apps';
import { CONTRACT } from '../contract';
import * as M from '../model';
import * as P from '../pipeline';
import * as PC from '../pieces';
import * as SB from '../subbuilds';
import { VIEW_PART, SECTIONS, isSection, SECTION_WORDS, PLAN_FILTERS, BUILD_FILTERS, FILTER_LABEL, NONE, COLUMNS, ARCHIVE_PAGE, defaultView, savedView, liveOf, str, cut, ms, span, STEP_LABEL, label } from './shared';
import type { Rec, Args, SavedView, ScreenDeps } from './shared';
import { setEditing, stopEditing, setSubOpen, rehomeSub, foldPieces } from './steps';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** The screen's own commands, by id (the page itself, `screen`, is put with them in `../screen.ts`). */
export function screenCommands(deps: ScreenDeps) {
  /** Change the saved view (filters, sort): Build Studio's own, whoever drives. */
  const saveView = (ctx: PluginContext, fn: (v: SavedView) => void) => deps.change(ctx, (doc) => { const v = savedView(doc); fn(v); doc[VIEW_PART] = v; return v; }, 'own');

  const go: PluginRun = async (args, ctx) => {
    const live = liveOf(ctx);
    const said = M.fold(args.to ?? args.words);
    const to = isSection(args.to) ? args.to : SECTION_WORDS[said] ?? SECTION_WORDS[said.replace(/^the /, '')];
    if (!to) throw new M.Refused(`Build Studio has no page called "${str(args.to ?? args.words)}". Its pages: ${SECTIONS.map((x) => x.label).join(', ')}.`, 'not_found');
    live.section = to;
    live.dialog = null;
    if (args.new === true) { live.draft = { type: str(args.type).toLowerCase(), app: M.appSlug(args.app) }; live.item = null; }
    return { section: to, said: `Build Studio shows ${SECTIONS.find((x) => x.id === to)!.label}.`, ...(args.new === true ? { focus: 'new-plan' } : {}) };
  };

  const filter: PluginRun = async (args, ctx) => {
    const which = str(args.list) || 'plans';
    let key = str(args.key);
    let value = str(args.value);
    if (!key && args.words !== undefined) { // "filter the plans by fixes" / "by planned" / "by media drop"
      const said = M.fold(args.words).replace(/^(?:the )?plans by /, '');
      const status = PLAN_FILTERS.find((x) => x === said || FILTER_LABEL[x]!.toLowerCase() === said);
      const type = said === 'no type' ? NONE : CONTRACT.types.list.find((t) => [t.id, t.label.toLowerCase(), `${t.label.toLowerCase()}s`, `${t.label.toLowerCase()}es`].includes(said) || t.id.replace(/-/g, ' ') === said)?.id;
      if (status) { key = 'status'; value = status; } else if (type) { key = 'type'; value = type; } else { key = 'app'; value = said === 'no app' ? NONE : M.appSlug(said); }
    }
    const flip = (have: string[]) => (args.on === false || (args.on !== true && have.includes(value)) ? have.filter((x) => x !== value) : [...new Set([...have, value])]);
    const v = await saveView(ctx, (view) => {
      if (which === 'plans' && key === 'status' && (PLAN_FILTERS as readonly string[]).includes(value)) view.plans.status = flip(view.plans.status);
      else if (which === 'plans' && key === 'type' && value) view.plans.type = flip(view.plans.type);
      else if (which === 'plans' && key === 'app' && value) view.plans.app = flip(view.plans.app);
      else if (which === 'builds' && key === 'status' && (BUILD_FILTERS as readonly string[]).includes(value)) view.builds.status = flip(view.builds.status);
      else if (which === 'archive' && key === 'kind') view.archive.kind = CONTRACT.archiveKinds.includes(value) ? value : '';
      else if (which === 'archive' && key === 'source') view.archive.source = value;
      else throw new M.Refused('say what to filter: the plans by status, type or app; the builds by status; the archive by kind or source', 'invalid');
    });
    if (which === 'archive') liveOf(ctx).archiveLimit = ARCHIVE_PAGE;
    return { view: v, said: `Filtered the ${which}.` };
  };

  const filterClear: PluginRun = async (args, ctx) => {
    const which = str(args.list) || 'plans';
    const live = liveOf(ctx);
    const d = defaultView();
    const v = await saveView(ctx, (view) => { if (which === 'builds') view.builds = d.builds; else if (which === 'archive') view.archive = d.archive; else view.plans = { ...d.plans, sort: view.plans.sort, dir: view.plans.dir }; });
    delete live.q[which === 'builds' ? 'builds' : which];
    if (which === 'archive') live.archiveLimit = ARCHIVE_PAGE;
    return { view: v, said: `The ${which} are back on their first filters.` };
  };

  const sort: PluginRun = async (args, ctx) => {
    const said = M.fold(args.by ?? args.words);
    const by = ({ name: 'title', title: 'title', status: 'status', changed: 'updated', updated: 'updated', 'when they changed': 'updated', 'my order': '', 'my own order': '', order: '', '': '' } as Record<string, string>)[said] ?? said;
    const v = await saveView(ctx, (view) => {
      if (!['', 'title', 'status', 'updated'].includes(by)) throw new M.Refused('the plans sort by title, status or updated', 'invalid');
      view.plans.dir = args.dir === 'desc' || args.dir === 'asc' ? args.dir : view.plans.sort === by && view.plans.dir === 'asc' ? 'desc' : by === 'updated' && view.plans.sort !== by ? 'desc' : 'asc';
      view.plans.sort = by;
    });
    return { view: v, said: by ? `The plans are sorted by ${by === 'updated' ? 'when they changed' : by}, ${v.plans.dir === 'asc' ? 'first to last' : 'last to first'}.` : 'The plans are in your own order again.' };
  };

  const search: PluginRun = async (args, ctx) => {
    let which = str(args.list) || 'plans';
    let q = str(args.q, 200);
    if (args.q === undefined && args.words !== undefined) { // "search build studio plans for login" / "archive for …" / "fixes for …"
      const m = str(args.words, 300).match(/^(?:the )?(plans|archive|fixes|fix library)\s+for\s+(.+)$/i);
      which = m ? (m[1]!.toLowerCase() === 'fix library' ? 'fixes' : m[1]!.toLowerCase()) : 'plans';
      q = m ? m[2]! : str(args.words, 200);
    }
    if (!['plans', 'archive', 'fixes'].includes(which)) throw new M.Refused('search the plans, the archive or the fixes', 'invalid');
    const live = liveOf(ctx);
    live.section = which === 'fixes' ? 'fixes' : which === 'archive' ? 'archive' : live.section === 'plans' || args.words !== undefined ? 'plans' : live.section;
    if (q) live.q[which] = q; else delete live.q[which];
    if (which === 'archive') live.archiveLimit = ARCHIVE_PAGE;
    return { list: which, q, said: q ? `Searching the ${which} for "${q}".` : `Showing all the ${which}.` };
  };

  const stepShow: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    const live = liveOf(ctx);
    let plan = str(args.id ?? args.plan);
    let step = str(args.step);
    if (!plan) { // "show step 3 of the port"
      const m = str(args.words).match(/^(?:step\s+)?(.+?)\s+(?:of|in)\s+(.+)$/i);
      if (!m) throw new M.Refused('say which step and its plan: "show step 3 of the port"', 'invalid');
      step = m[1]!; plan = m[2]!;
    }
    const it = M.find(doc, plan);
    // a sub-step ("show step 3.1 of the port", or `subStep` with its step): it opens or closes under its step
    const said = /^(\d+)\.(\d+)$/.exec(step);
    if (said && args.subStep === undefined) { step = said[1]!; args = { ...args, subStep: said[0] }; }
    if (args.subStep !== undefined && str(args.subStep)) {
      const [i, st] = M.findStep(it, step, it.steps as M.Step[]);
      const [j, sub] = M.findSubStep(st, str(args.subStep));
      const n = M.subStepNumber(i + 1, j);
      if (live.item !== it.id) { live.item = it.id; live.steps.clear(); live.section = M.EDITABLE.has(it.status) ? 'plans' : M.laneOf(it) === 'test' ? 'test-lane' : 'builds'; }
      live.steps.add(st.id);
      const open = setSubOpen(live, it.id, st.id, sub.id, args.on === true || args.words !== undefined ? true : undefined);
      // opened or closed, a sub-step is shown to read; Edit (step.editing with subStep) switches it to its fields
      setEditing(live, it.id, st.id, sub.id, false);
      return { plan: it.id, step: st.id, subStep: sub.id, open, said: `Sub-step ${n} of ${it.title}: ${sub.title}.${sub.text ? ` ${cut(String(sub.text), 300)}` : ''}` };
    }
    // a step is looked for among the steps that run first (the build steps the splitter made), then in the plan's own
    let list: M.Step[] = M.runSteps(it);
    let found: [number, M.Step];
    try { found = M.findStep(it, step, list); } catch (e) { if (!M.designed(it)) throw e; list = it.steps as M.Step[]; found = M.findStep(it, step, list); }
    const [i, st] = found;
    const ofPlan = M.designed(it) && list === it.steps;
    const was = live.item === it.id && live.steps.has(st.id);
    if (live.item !== it.id) { live.item = it.id; live.steps.clear(); live.section = M.EDITABLE.has(it.status) ? 'plans' : M.laneOf(it) === 'test' ? 'test-lane' : 'builds'; }
    if (was && args.on !== true && args.words === undefined) live.steps.delete(st.id); else live.steps.add(st.id);
    // a step opened or closed by a tap or by voice is shown to read; Edit (step.editing) switches it to its fields
    if (live.steps.has(st.id) !== was) stopEditing(live, it.id, st.id);
    const subs = M.subStepCount(st);
    const more = subs ? ` It has ${subs} sub-step${subs === 1 ? '' : 's'}.` : '';
    return { plan: it.id, step: st.id, open: live.steps.has(st.id), said: (ofPlan
      ? `Step ${i + 1} of the plan ${it.title}: ${st.title}. ${((M.designView(it)!.covers as Rec[])[i]!.by as number[]).length ? `Build step ${((M.designView(it)!.covers as Rec[])[i]!.by as number[]).join(', ')} of the splitter's do its work` : 'No build step does its work'}.${st.text ? ` ${cut(String(st.text), 300)}` : ''}`
      : `${M.designed(it) ? 'Build step' : 'Step'} ${i + 1} of ${it.title}: ${st.title}. It is ${(STEP_LABEL[st.status || 'todo'] ?? st.status).toLowerCase()}.${M.waitLines(list).get(st.id) ? ` ${M.waitLines(list).get(st.id)}.` : ''}${st.text ? ` ${cut(String(st.text), 300)}` : ''}`) + more };
  };

  const stepsExpand: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    const live = liveOf(ctx);
    const it = M.find(doc, str(args.id ?? args.plan ?? args.words));
    if (live.item !== it.id) { live.item = it.id; live.steps.clear(); live.section = M.EDITABLE.has(it.status) ? 'plans' : M.laneOf(it) === 'test' ? 'test-lane' : 'builds'; }
    stopEditing(live, it.id);
    if (args.all === false) live.steps.clear(); else for (const st of [...(M.designed(it) ? (it.buildSteps as Rec[]) : []), ...(it.steps as Rec[])]) live.steps.add(st.id);
    return { plan: it.id, open: live.steps.size, said: args.all === false ? `The steps of ${it.title} are closed.` : `Every step of ${it.title} is open.` };
  };
  const stepsCollapse: PluginRun = (args, ctx) => stepsExpand({ ...args, all: false }, ctx);

  /**
   * Switches an open step of a plan to its fields (`step.editing`) or back to reading (`step.reading`); `on` says which
   * way when sent. "edit step 3 of the port", "done editing step 3 of the port". `subStep` (its id, or its number
   * under the step) does the same for one sub-step. Opens the step (and its plan) when it is not open.
   */
  const stepEditing = (to: boolean): PluginRun => async (args, ctx) => {
    const doc = await deps.read(ctx);
    const live = liveOf(ctx);
    let plan = str(args.id ?? args.plan);
    let step = str(args.step);
    if (!plan) { // "edit step 3 of the port"
      const m = str(args.words).match(/^(?:step\s+)?(.+?)\s+(?:of|in)\s+(.+)$/i);
      if (!m) throw new M.Refused(`say which step and its plan: "${to ? 'edit' : 'done editing'} step 3 of the port"`, 'invalid');
      step = m[1]!; plan = m[2]!;
    }
    const it = M.find(doc, plan);
    const subNoSaid = /^(\d+)\.(\d+)$/.exec(step);
    if (subNoSaid && args.subStep === undefined) { step = subNoSaid[1]!; args = { ...args, subStep: subNoSaid[0] }; }
    if (!M.EDITABLE.has(it.status)) throw new M.Refused(`${it.title} is being built or was built, so its steps are shown to read and are not edited`, 'invalid');
    const [i, st] = M.findStep(it, step, it.steps as M.Step[]);
    let sub: M.SubStep | null = null;
    let subNo = '';
    if (args.subStep !== undefined && str(args.subStep)) {
      const subs = M.subStepsOf(st);
      const ref = str(args.subStep);
      const byNo = /^\d+(?:\.\d+)?$/.test(ref) ? Number(ref.split('.').pop()) - 1 : -1;
      const j = byNo >= 0 && byNo < subs.length ? byNo : subs.findIndex((u) => u.id === ref || M.fold(u.title) === M.fold(ref));
      if (j < 0) throw new M.Refused(`step ${i + 1} of ${it.title} has no sub-step "${ref}"`, 'not_found');
      sub = subs[j]!; subNo = M.subStepNumber(i + 1, j);
    }
    const on = typeof args.on === 'boolean' ? args.on : to;
    const what = sub ? `Sub-step ${subNo} of ${it.title}` : `Step ${i + 1} of ${it.title}`;
    // a command that names who asked (a pipeline, an agent) never moves his screen (the rule at `Live`)
    if (str(args.by)) return { plan: it.id, step: st.id, ...(sub ? { subStep: sub.id } : {}), editing: false, said: `${what} is left as it is: only his own press opens it to edit.` };
    if (live.item !== it.id) { live.item = it.id; live.steps.clear(); live.section = 'plans'; }
    live.steps.add(st.id);
    if (sub) setSubOpen(live, it.id, st.id, sub.id, true);
    const editing = setEditing(live, it.id, st.id, sub?.id, on);
    return { plan: it.id, step: st.id, ...(sub ? { subStep: sub.id } : {}), editing, said: editing ? `${what} is open to edit: ${(sub ?? st).title}.` : `${what} is shown to read: ${(sub ?? st).title}.` };
  };

  const appShow: PluginRun = async (args, ctx) => {
    const live = liveOf(ctx);
    const id = str(args.id) || (args.words !== undefined ? M.appSlug(args.words) : '') || NONE;
    if (live.apps.has(id) && args.words === undefined) live.apps.delete(id); else live.apps.add(id);
    live.section = 'by-app';
    return { app: id, open: live.apps.has(id), said: live.apps.has(id) ? `Its plans are shown.` : 'Closed.' };
  };

  const appOpen: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    const live = liveOf(ctx);
    const a = A.findApp(doc, str(args.id ?? args.app ?? args.words));
    live.app = live.app === a.id && args.words === undefined ? null : a.id;
    live.section = 'apps';
    return { app: A.appView(doc, a), open: live.app === a.id, said: `${a.name}${a.description ? `: ${a.description}` : ''}.` };
  };

  const slots: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    const live = liveOf(ctx);
    const all = M.stepSlots(doc);
    const said = str(args.words).match(/\d+/)?.[0];
    const n = Math.trunc(Number(args.slot ?? said)) || 0;
    const slot = n >= 1 && n <= all.total ? n : 0;
    live.dialog = { kind: 'slots', slot, at: Date.now(), open: slot ? [slot] : [] };
    const busy = (all.slots as Rec[]).filter((x) => !x.empty);
    const one = slot ? (all.slots as Rec[])[slot - 1] : null;
    return {
      slots: { total: all.total, used: all.used, free: all.free }, slot,
      said: one ? (one.empty ? `Slot ${slot} is free.` : `Slot ${slot}: step ${one.n} of ${one.title}, ${one.stepTitle}, running for ${span(Date.now() - ms(one.since))}.`)
        : `${all.used} of ${all.total} step slots in use${busy.length ? `: ${busy.map((x) => `${x.stepTitle} of ${x.title}`).join('; ')}` : ''}.`,
    };
  };

  const slotShow: PluginRun = async (args, ctx) => {
    const live = liveOf(ctx);
    const n = Math.trunc(Number(args.slot ?? str(args.words).match(/\d+/)?.[0])) || 0;
    if (live.dialog?.kind !== 'slots') live.dialog = { kind: 'slots', slot: 0, at: 0, open: [] };
    const open: number[] = live.dialog.open;
    live.dialog.open = open.includes(n) ? open.filter((x) => x !== n) : [...open, n];
    return { slot: n, open: live.dialog.open.includes(n), said: live.dialog.open.includes(n) ? `Slot ${n} is open.` : `Slot ${n} is closed.` };
  };

  const dialog: PluginRun = async (args, ctx) => {
    const kind = str(args.dialog ?? args.words).toLowerCase();
    if (!['step-new', 'step-move', 'pause', 'queue-full', 'columns'].includes(kind)) throw new M.Refused('that is not one of Build Studio\'s dialogs: say pause or columns', 'invalid');
    const doc = await deps.read(ctx);
    const id = kind === 'pause' || kind === 'columns' ? '' : M.find(doc, str(args.id)).id;
    liveOf(ctx).dialog = { kind, id, step: str(args.step), where: str(args.where), emergency: args.emergency === true };
    return { dialog: kind, said: kind === 'pause' ? 'Say why, then pause the pipeline.' : kind === 'columns' ? 'Tick the columns to show.' : kind === 'step-new' ? 'Type the new step.' : kind === 'step-move' ? 'Pick the plan it goes to.' : 'The queue is full.' };
  };

  const dialogClose: PluginRun = async (_args, ctx) => {
    liveOf(ctx).dialog = null;
    return { said: 'Closed.' };
  };

  /** Show or hide a column of the plans or the builds (`shown: false` hides; `all` shows every column again). */
  const columnSet = (shownByDefault: boolean): PluginRun => async (args, ctx) => {
    let which = str(args.list);
    let col = str(args.col);
    if (!col && args.words !== undefined) { // "hide the column model" / "show the column pr of the builds"
      const m = M.fold(args.words).match(/^(.+?)(?: (?:of|in) (?:the )?(plans|builds))?$/);
      const said = m?.[1] ?? '';
      which = m?.[2] ?? '';
      const lists = (which ? [which] : liveOf(ctx).section === 'builds' ? ['builds', 'plans'] : ['plans', 'builds']) as Array<'plans' | 'builds'>;
      for (const l of lists) { const hit = COLUMNS[l].find(([id, text]) => id === said || text.toLowerCase() === said); if (hit) { which = l; col = hit[0]; break; } }
    }
    const shown = args.shown === undefined ? shownByDefault : args.shown === true;
    const v = await saveView(ctx, (view) => {
      if (args.all === true) { view.plans.hidden = []; view.builds.hidden = []; return; }
      if ((which !== 'plans' && which !== 'builds') || !COLUMNS[which].some(([id]) => id === col)) throw new M.Refused(`say which column: ${COLUMNS.plans.map(([, t]) => t).join(', ')} of the plans; ${COLUMNS.builds.map(([, t]) => t).join(', ')} of the builds`, 'invalid');
      const have = view[which].hidden;
      view[which].hidden = shown ? have.filter((x) => x !== col) : [...new Set([...have, col])];
    });
    const name = which === 'plans' || which === 'builds' ? COLUMNS[which].find(([id]) => id === col)?.[1] : '';
    return { view: v, said: args.all === true ? 'Every column is shown again.' : `${name} of the ${which} is ${shown ? 'shown' : 'hidden'}.` };
  };

  const archiveMore: PluginRun = async (_args, ctx) => {
    const live = liveOf(ctx);
    live.archiveLimit = Math.min(2000, live.archiveLimit + ARCHIVE_PAGE);
    live.section = 'archive';
    return { limit: live.archiveLimit, said: `Showing up to ${live.archiveLimit} archived rows.` };
  };

  /* ---------------------------------------------------------------- sub builds and pieces (voice and axHub) */

  /** The build a command is about: the one named (its id, or words of its title), else the one open on the screen. */
  const buildOf = (doc: M.Doc, args: Args, ctx: PluginContext): M.Item => {
    const said = str(args.id ?? args.plan ?? args.build) || str(args.words).replace(/^(?:the\s+)?(?:build\s+)?/i, '');
    if (said) return M.find(doc, said);
    const open = liveOf(ctx).item;
    if (open && doc.items.some((it: M.Item) => it.id === open)) return M.find(doc, open);
    throw new M.Refused('say which build: "… of the port", or open it first', 'invalid');
  };
  /** A person's command shows what it is about; one that names who asked (`by`) never moves his screen. */
  const show = (args: Args, ctx: PluginContext, it: M.Item) => {
    if (str(args.by)) return;
    const live = liveOf(ctx);
    if (live.item !== it.id) live.steps.clear();
    live.item = it.id;
    live.section = M.EDITABLE.has(it.status) ? 'plans' : M.laneOf(it) === 'test' ? 'test-lane' : 'builds';
    live.dialog = null;
  };
  const brief = (it: M.Item) => ({ id: it.id, title: it.title, status: it.status, ...(it.parentId ? { parentId: it.parentId } : {}), ...(SB.isSub(it) ? { state: SB.subState(it) } : {}) });
  /** "2 sub builds: "A" (p-1), waiting for you; "B" (p-2), landed" */
  const named = (subs: M.Item[]) => subs.map((x) => `"${x.title}" (${x.id}), ${SB.SUB_STATE_WORDS[SB.subState(x)]}`).join('; ');
  /** One of a build's sub builds by its id or the words of its title; null when the words name none of them. */
  const pickSub = (subs: M.Item[], ref: string): M.Item | null => {
    const f = M.fold(ref);
    if (!f) return null;
    return subs.find((x) => x.id === ref) ?? subs.find((x) => M.fold(x.title) === f) ?? subs.find((x) => f.split(' ').every((w) => M.fold(x.title).includes(w))) ?? null;
  };

  /**
   * "open the sub build": the sub build of the build that is open or named; with more than one it asks which, naming
   * them (`sub` says which: its id or its title). On a sub build, the way back: the build it came from.
   */
  const subBuildOpen: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    const items = doc.items as M.Item[];
    let it = buildOf(doc, args, ctx);
    let sub: M.Item | null = null;
    // "open sub build <its name>": the words may name the sub build itself
    if (SB.isSub(it) && !str(args.sub) && str(args.words) && !SB.subsOf(items, it.id).length && args.back !== true) { sub = it; it = items.find((x) => x.id === it.parentId) ?? it; }
    const subs = SB.subsOf(items, it.id) as M.Item[];
    if (!sub && (args.back === true || (!subs.length && SB.isSub(it)))) {
      // the way back, from a sub build to the build it came from
      if (!SB.isSub(it)) throw new M.Refused(`"${it.title}" is not a sub build: it came from no other build`, 'not_found');
      const parent = items.find((x) => x.id === it.parentId) ?? null;
      if (!parent) {
        const kept = await deps.store(ctx).parent(it.id).catch(() => null);
        throw new M.Refused(`"${it.title}" came from ${kept?.item ? `"${kept.item.title}" (${it.parentId})` : it.parentId}, which is archived: say "show the archive" to find it`, 'not_found');
      }
      show(args, ctx, parent);
      return { plan: brief(parent), from: brief(it), open: true, said: `Back to "${parent.title}", the build "${it.title}" came from. ${SB.parentStatusWords(parent, label(parent.status))}.` };
    }
    if (!sub) {
      if (!subs.length) throw new M.Refused(`"${it.title}" has no sub build`, 'not_found');
      if (str(args.sub)) {
        sub = pickSub(subs, str(args.sub));
        if (!sub) throw new M.Refused(`"${it.title}" has no sub build "${str(args.sub)}". Its sub builds: ${named(subs)}`, 'not_found');
      } else if (subs.length > 1) {
        return { ask: true, plan: brief(it), subBuilds: subs.map(brief), open: false, said: `"${it.title}" has ${subs.length} sub builds: ${named(subs)}. Which one? Say "open sub build" and its name.` };
      } else sub = subs[0]!;
    }
    show(args, ctx, sub);
    const head = SB.subHead(items, sub);
    const tries = head?.tries.length ?? 0;
    const why = head ? [head.failedStep.title ? `It took over the step "${head.failedStep.title}"` : '', head.why ? `which failed: ${cut(head.why, 200)}` : '', tries ? `${tries} tr${tries === 1 ? 'y' : 'ies'} so far` : ''].filter(Boolean).join(', ') : '';
    return { plan: brief(sub), from: brief(it), open: !str(args.by), said: `The sub build "${sub.title}" of "${it.title}", ${SB.SUB_STATE_WORDS[SB.subState(sub)]}.${why ? ` ${why}.` : ''}` };
  };

  /**
   * "queue the sub build": Brett's word, and the only way a sub build is queued. It goes through the store's queue call,
   * which clears `subWaiting` (given before its build has landed, the word is kept and it is queued at the landing). A
   * command that names who asked (a pipeline, an agent) is refused: only he queues builds. Already queued, running,
   * landed or failed: it says so and does nothing.
   */
  const subBuildQueue: PluginRun = async (args, ctx) => {
    if (str(args.by)) throw new M.Refused('only Brett queues a sub build: it waits for his word', 'refused');
    const doc = await deps.read(ctx);
    const items = doc.items as M.Item[];
    const it = buildOf(doc, args, ctx);
    let sub: M.Item;
    if (SB.isSub(it) && !SB.subsOf(items, it.id).length) sub = it;
    else {
      const subs = SB.subsOf(items, it.id) as M.Item[];
      if (!subs.length) throw new M.Refused(`"${it.title}" has no sub build`, 'not_found');
      const picked = str(args.sub) ? pickSub(subs, str(args.sub)) : null;
      if (str(args.sub) && !picked) throw new M.Refused(`"${it.title}" has no sub build "${str(args.sub)}". Its sub builds: ${named(subs)}`, 'not_found');
      const waiting = subs.filter((x) => SB.subState(x) === 'waiting' && !x.subQueue);
      if (picked) sub = picked;
      else if (waiting.length > 1) return { ask: true, queued: false, plan: brief(it), subBuilds: waiting.map(brief), said: `"${it.title}" has ${waiting.length} sub builds waiting for you: ${named(waiting)}. Which one? Say "queue sub build" and its name.` };
      else sub = waiting[0] ?? SB.theSubBuild(items, it.id) as M.Item;
    }
    const parent = items.find((x) => x.id === sub.parentId) ?? null;
    if (sub.subQueue) return { queued: false, plan: brief(sub), said: `"${sub.title}" already has your word: it is queued once ${parent ? `"${parent.title}"` : 'its build'} has landed. Nothing changed.` };
    const state = SB.subState(sub);
    if (state !== 'waiting') return { queued: false, plan: brief(sub), said: `"${sub.title}" is already ${SB.SUB_STATE_WORDS[state]}: nothing to queue. Nothing changed.` };
    const out = await deps.change(ctx, (d) => {
      const q = M.queueSubBuild(d, sub.id, { by: 'Brett', why: str(args.why) });
      if (q.status === 'queued') P.handOver(q, 'accept', P.status(d[PIPELINE_PART]));
      return { plan: brief(q), queued: q.status === 'queued' };
    });
    return { ...out, said: out.queued ? `"${sub.title}" is queued.` : `Your word is kept: "${sub.title}" is queued once ${parent ? `"${parent.title}"` : 'its build'} has landed.` };
  };

  /** A build's answer: its status words (never just Landed when steps moved), its pieces line and its sub builds. */
  const buildStatus: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    const it = buildOf(doc, args, ctx);
    return { build: buildAnswer(doc, it), said: buildSaid(doc, it) };
  };

  /** "how many pieces": the line of 3 for the build that is open or named; a stopped or landed build's kept pieces. Read only. */
  const piecesCount: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    const it = buildOf(doc, args, ctx);
    const bp = PC.buildPieces(it);
    const kept = bp.source === 'kept' ? ` As they ended, when it ${it.status === 'landed' ? 'landed' : 'stopped'}.` : '';
    return { build: it.id, pieces: { source: bp.source, splitting: bp.splitting, running: bp.running, over: bp.over, totals: bp.totals, line: bp.line }, said: `${it.title}: ${bp.line}.${kept}` };
  };

  /**
   * The arrow of a build's sub builds (`subs.fold` { id, open? }): folds them away or shows them (no `open`: the other
   * way round). Kept on axHub with the view, so it lasts over a reload. A command that names who asked never folds.
   */
  const subsFold: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    const it = buildOf(doc, args, ctx);
    const items = doc.items as M.Item[];
    const subs = SB.subsOf(items, it.id);
    if (!subs.length) throw new M.Refused(`"${it.title}" has no sub build`, 'not_found');
    if (str(args.by)) { const now = SB.subsOpen(doc, items, it.id); return { id: it.id, open: now, said: `The sub builds of "${it.title}" are left as they are: only his own press folds them.` }; }
    const on = typeof args.open === 'boolean' ? args.open : undefined;
    const open = await deps.change(ctx, (d) => SB.setSubsOpen(d, d.items as M.Item[], it.id, on), 'own');
    return { id: it.id, open, said: open ? `The sub builds of "${it.title}" show: ${SB.foldLine(items, it.id)}.` : `Folded away the sub builds of "${it.title}".` };
  };

  /** The arrow of a plan step's pieces (`pieces.fold` { id, step, open? }): the splitter's pieces under it open or folded. */
  const piecesFold: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    let step = str(args.step);
    let rest = args;
    if (!step && str(args.words)) { // by voice: "show the pieces of step 2 of the port", "… of getting ready"
      const m = str(args.words).match(/^(?:step\s+)?(\d+|getting ready)(?:\s+(?:of|in)\s+(.+))?$/i);
      if (!m) throw new M.Refused('say which plan step: "show the pieces of step 2 of the port"', 'invalid');
      rest = { ...args, words: m[2] ?? '' };
      step = /^getting ready$/i.test(m[1]!) ? PC.GETTING_READY_ID : m[1]!;
    }
    const it = buildOf(doc, rest, ctx);
    if (/^\d+$/.test(step)) {
      const st = (it.steps as Rec[])[Number(step) - 1];
      if (!st) throw new M.Refused(`${it.title} has no step ${step}`, 'not-found');
      step = String(st.id);
    }
    step ||= PC.GETTING_READY_ID;
    return { id: it.id, step, ...foldPieces(liveOf(ctx), it, step, typeof args.open === 'boolean' ? args.open : undefined) };
  };

  return { go, filter, 'filter.clear': filterClear, sort, search, 'step.show': stepShow, 'steps.expand': stepsExpand, 'steps.collapse': stepsCollapse, 'step.editing': stepEditing(true), 'step.reading': stepEditing(false), 'app.show': appShow, 'app.open': appOpen, slots, 'slot.show': slotShow, dialog, 'dialog.close': dialogClose, 'archive.more': archiveMore, 'column.show': columnSet(true), 'column.hide': columnSet(false), 'sub-build.open': subBuildOpen, 'sub-build.queue': subBuildQueue, 'build.answer': buildStatus, pieces: piecesCount, 'subs.fold': subsFold, 'pieces.fold': piecesFold } as Record<string, PluginRun>;
}

const PIPELINE_PART = 'pipeline';

/** A build as its answer reads it: status words, pieces line, the build it came from and its sub builds. Pure. */
export function buildAnswer(doc: M.Doc, it: M.Item): Rec {
  const items = doc.items as M.Item[];
  return {
    id: it.id, title: it.title, status: it.status, statusWords: SB.parentStatusWords(it, label(it.status)),
    pieces: PC.piecesLine(it), parentId: it.parentId ?? null,
    subBuilds: SB.subsOf(items, it.id).map((x) => ({ id: x.id, title: x.title, status: x.status, state: SB.subState(x) })),
    foldLine: SB.foldLine(items, it.id),
  };
}

/**
 * A build's answer in words (voice, axHub): "The port: Landed, 2 steps moved to a sub build. 7 plan steps, 25 pieces:
 * 8 done, 6 running, 11 to go. It has 1 sub build: "Fix the login" (p-9), waiting for you." Everything about sub builds
 * reads the one field, `parentId`. Pure.
 */
export function buildSaid(doc: M.Doc, it: M.Item): string {
  const items = doc.items as M.Item[];
  const pieces = PC.buildPieces(it);
  const subs = SB.subSentence(items, it);
  return [`${it.title}: ${SB.parentStatusWords(it, label(it.status))}.`, pieces.source !== 'none' || pieces.splitting ? `${pieces.line}.` : '', subs].filter(Boolean).join(' ');
}

/**
 * What a command of the plugin does to the screen once it ran: a person's command (no `by`: a tap, voice) shows
 * what it is about; a dialog whose press went through closes. A command that names who asked (`by`: a pipeline, an
 * agent over REST) never moves his screen.
 */
export function after(ctx: PluginContext, id: string, args: Args, result: Rec): void {
  const live = liveOf(ctx);
  const person = !str(args.by);
  const closeIf = (...kinds: string[]) => { if (live.dialog && kinds.includes(live.dialog.kind)) live.dialog = null; };
  switch (id) {
    case 'plans': if (person) live.section = 'plans'; break;
    case 'by-app': if (person) live.section = 'by-app'; break;
    case 'apps': if (person) live.section = 'apps'; break;
    case 'orchestrator': if (person) live.section = M.laneName(args.lane) === 'test' ? 'test-lane' : 'builds'; break;
    case 'queue.show': if (person) live.section = M.laneName(args.lane) === 'test' ? 'test-lane' : 'queue'; break;
    case 'test-log': if (person) live.section = 'test-runs'; break;
    case 'archive': if (person) { live.section = 'archive'; if (args.q !== undefined || args.words !== undefined) { const q = str(args.q ?? args.words, 200); if (q) live.q.archive = q; else delete live.q.archive; } } break;
    case 'driver': if (person) live.section = 'driver'; break;
    case 'brake': if (person) live.section = 'pipeline'; break;
    case 'fix-library': if (person) live.section = 'fixes'; break;
    case 'plan': {
      if (!person) break;
      const it: Rec = result.plan ?? {};
      const where = isSection(args.in) ? args.in : M.EDITABLE.has(it.status) ? 'plans' : M.laneOf(it) === 'test' ? 'test-lane' : 'builds';
      if (args.toggle === true && live.item === it.id) { live.item = null; live.steps.clear(); break; }
      if (live.item !== it.id) live.steps.clear();
      live.item = it.id;
      live.section = where === 'queue' ? 'builds' : where;
      if (args.step) live.steps.add(str(args.step));
      live.dialog = null;
      break;
    }
    case 'plan.add': if (person && result.plan?.id) { live.item = result.plan.id; live.steps.clear(); live.section = 'plans'; live.draft = null; } break;
    case 'archive.restore': if (person && result.plan?.id) { live.archived = null; live.item = result.plan.id; live.steps.clear(); live.section = M.EDITABLE.has(result.plan.status) ? 'plans' : 'builds'; } break;
    case 'plan.duplicate': if (person && result.plan?.id) { live.item = result.plan.id; live.steps.clear(); } break;
    case 'models': if (person && result.models?.id) live.dialog = { kind: 'models', id: result.models.id }; break;
    case 'archive.show': if (person && result.row?.id) { live.section = 'archive'; live.archived = args.toggle === true && live.archived === result.row.id ? null : String(result.row.id); } break;
    case 'archive.delete': if (result.deleted && live.archived === result.deleted) live.archived = null; break;
    case 'test-log.run': if (person && result.run?.id) { live.section = 'test-runs'; live.run = args.toggle === true && live.run === result.run.id ? null : String(result.run.id); } break;
    case 'fix.show': if (person && result.fix?.id && args.copy !== true) { live.section = 'fixes'; live.fix = args.toggle === true && live.fix === result.fix.id ? null : String(result.fix.id); } break;
    case 'fix.add': if (person && result.fix?.id) { live.fix = String(result.fix.id); live.section = 'fixes'; } break;
    case 'fix.remove': if (live.fix === result.removed?.id) live.fix = null; break;
    case 'app.add': if (person && result.app?.id) live.app = String(result.app.id); break;
    // a step just added is open with its fields, to fill in
    case 'step.add': closeIf('step-new'); if (person && result.step?.id) { live.steps.add(String(result.step.id)); if (result.plan?.id) setEditing(live, String(result.plan.id), String(result.step.id), undefined, true); } break;
    case 'step.move': closeIf('step-move'); break;
    // a sub-step a person added is open with its fields, to fill in; one changed, moved or brought back is shown
    // where it is now (its plan, its step open, the sub-step open); one removed closes. Someone else's moves nothing.
    case 'sub-step.add': case 'sub-step.edit': case 'sub-step.move': case 'sub-step.undo': case 'undo': {
      const plan = str(result.plan?.id);
      const step = str(result.step?.id);
      const sub = str(result.subStep?.id);
      if (!plan || !step || !sub) break;
      rehomeSub(live, plan, sub, step); // what was open about it, under the step it is under now
      if (!person) break;
      if (live.item !== plan) { live.item = plan; live.steps.clear(); live.section = 'plans'; }
      live.steps.add(step);
      setSubOpen(live, plan, step, sub, true);
      if (id === 'sub-step.add') setEditing(live, plan, step, sub, true);
      break;
    }
    case 'sub-step.remove': if (result.plan?.id && result.subStep?.id) rehomeSub(live, String(result.plan.id), String(result.subStep.id), null); break;
    case 'pause': closeIf('pause'); break;
    case 'queue': case 'emergency': if (result.plan) closeIf('queue-full'); break;
    default:
  }
}
