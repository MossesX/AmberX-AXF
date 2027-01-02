/** Build Studio's screen: its own commands (go, filter, sort, search, what opens and closes, the switch for RunPod slots or VPS slots), and what any command of the plugin does to the screen once it ran. */
import type { PluginContext, PluginRun } from '../../../../../framework/core/amberx-plugin-contract';
import * as A from '../apps';
import { CONTRACT } from '../contract';
import * as M from '../model';
import { VIEW_PART, SECTIONS, isSection, SECTION_WORDS, PLAN_FILTERS, BUILD_FILTERS, FILTER_LABEL, NONE, COLUMNS, ARCHIVE_PAGE, defaultView, savedView, liveOf, str, cut, ms, span, STEP_LABEL } from './shared';
import type { Rec, Args, SavedView, ScreenDeps } from './shared';
import { setEditing, stopEditing, setSubOpen, rehomeSub } from './steps';
import { limiterOf, ownTopSaid, runpodQuestion, switchOf, vpsRoomSaid } from './settings';
import type { SwitchState } from '../switch';
import type { SlotLimitAnswer } from '../slotlimit';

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

  /* ---------------- the switch: RunPod slots or VPS slots (tap, voice, REST) ---------------- */

  /** Turning RunPod on is asked first (its build pods start on it): the press sends `confirm`, voice says it twice. */
  const armed = new WeakMap<PluginContext, number>();
  const ARM_MS = 30_000;
  const who = (args: Args) => str(args.by, 120) || 'console';
  /** What is running stays where it is: said in every answer that changes the side. */
  const stays = (st: SwitchState) => {
    const n = st.running.vps + st.running.runpod;
    return n ? ` ${[st.running.vps ? `${st.running.vps} on the VPS` : '', st.running.runpod ? `${st.running.runpod} on RunPod` : ''].filter(Boolean).join(' and ')} ${n === 1 ? 'is' : 'are'} running and ${n === 1 ? 'finishes' : 'finish'} there: switching never stops a running step.` : ' No step is running now; switching never stops a running step.';
  };
  const answer = async (ctx: PluginContext, said: string) => {
    const st = await switchOf(deps, ctx).state();
    return { switch: st, said: `${said}${st.waiting ? ` New steps wait: ${st.why}` : ''}`.trim() };
  };
  const toSide = (where: 'vps' | 'runpod'): PluginRun => async (args, ctx) => {
    const sw = switchOf(deps, ctx);
    const before = await sw.state();
    if (before.where === where) return { switch: before, changed: false, confirm: false, said: `${before.label} are already on. ${before.line}` };
    if (where === 'runpod' && args.confirm !== true && (armed.get(ctx) ?? 0) <= Date.now()) {
      armed.set(ctx, Date.now() + ARM_MS);
      return { switch: before, changed: false, confirm: true, said: `${runpodQuestion(before)} Say it again within ${ARM_MS / 1000} seconds to turn it on.` };
    }
    armed.delete(ctx);
    const out = await sw.set({ where }, who(args), str(args.why, 200));
    const st = await sw.state();
    if (out.check && st.where !== where) {
      // RunPod is checked first (or needs its key or a limit): it is not on yet, and steps stay on the VPS
      if (out.check.state === 'needs' && out.check.needs.key) throw new M.Refused(out.said, 'not_available');   // nothing opens by itself
      return { switch: st, check: out.check, changed: out.changed, confirm: false, asks: out.check.needs.limit ? 'mostPerDay' : '', said: out.said };
    }
    return { ...(await answer(ctx, `${out.said}${stays(st)}`)), changed: out.changed, confirm: false };
  };
  const slotsWhich: PluginRun = async (_args, ctx) => {
    const st = await switchOf(deps, ctx).state();
    return { switch: st, said: `${st.line}${st.where === 'vps' ? ` RunPod slots would give ${st.sides[1]!.slots} slot${st.sides[1]!.slots === 1 ? '' : 's'}, ${st.sides[1]!.perHourSaid}.` : ''}` };
  };
  const onOff = (args: Args): boolean => {
    if (typeof args.on === 'boolean') return args.on;
    const said = M.fold(args.words ?? args.on);
    if (/^(on|yes|true|use it|use the vps)$/.test(said)) return true;
    if (/^(off|no|false|wait)$/.test(said)) return false;
    throw new M.Refused('say on or off: "vps fallback on" or "vps fallback off"', 'invalid');
  };
  const slotsFallback: PluginRun = async (args, ctx) => {
    const out = await switchOf(deps, ctx).set({ fallbackToVps: onOff(args) }, who(args), str(args.why, 200));
    return { ...(await answer(ctx, out.said)), changed: out.changed };
  };
  const slotsDayLimit: PluginRun = async (args, ctx) => {
    const v = args.value ?? args.words;
    const out = await switchOf(deps, ctx).set({ mostPerDay: typeof v === 'string' ? v.replace(/\s*(dollars?|bucks|a day|per day)$/i, '').trim() : v }, who(args), str(args.why, 200));
    return { ...(await answer(ctx, out.said)), changed: out.changed };
  };

  /* ---------------- the RunPod check: one real step on a real pod (tap, voice "check runpod", REST) ---------------- */

  const checkOf = (ctx: PluginContext) => {
    const c = switchOf(deps, ctx).check;
    if (!c) throw new M.Refused('the RunPod check is not here: this Build Studio has no build pods to check', 'not_available');
    return c;
  };
  /** "check runpod": the same check turning RunPod on runs. A key and a most-per-day limit first; it opens nothing by itself. */
  const slotsCheck: PluginRun = async (args, ctx) => {
    const out = await checkOf(ctx).ask(who(args), args.keys && typeof args.keys === 'object' ? args.keys as Record<string, unknown> : null, args.repo);
    // no key: the shell's "no", with the way to RunPod's settings named (the page shows the button); nothing opens
    if (out.refused) throw new M.Refused(out.said, out.refused === 'no_key' ? 'not_available' : 'invalid');
    return { check: out.view, started: out.started, said: out.said };
  };
  const slotsCheckShow: PluginRun = async (_args, ctx) => {
    const st = await switchOf(deps, ctx).state();
    const v = st.check ?? await checkOf(ctx).view();
    const parts = v.parts.filter((p) => p.state !== 'todo').map((p) => `${p.label}: ${p.stateSaid.toLowerCase()}${p.said ? ` (${p.said})` : ''}`).join('; ');
    return { check: v, said: `${v.title}. ${v.said}${parts && v.state !== 'passed' ? ` ${parts}.` : ''}` };
  };

  /* ---------------- the slot limit: the number worked out from the power, or his own (tap, voice, REST) ---------------- */

  const limiter = (ctx: PluginContext) => {
    const l = limiterOf(deps, ctx);
    if (!l) throw new M.Refused('the slot limit is not worked out from the power yet: the step slots are the number in Build Studio\'s settings ("set step slots to 8")', 'refused');
    return l;
  };
  /** What the answer adds on the side the slots are on: the room kept for the live apps, or no fixed top. */
  const sideSaid = (l: SlotLimitAnswer) => (l.on === 'vps' ? ` ${vpsRoomSaid(l)}` : ` ${ownTopSaid(l)}`);
  const slotLimitRead: PluginRun = async (_args, ctx) => {
    const l = await limiter(ctx).now();
    return { limit: l, said: `${l.said}${sideSaid(l)}` };
  };
  /** After a change: when the limit went down below what runs, the steps running finish and new ones wait. */
  const lowered = (was: SlotLimitAnswer, now: SlotLimitAnswer) => (now.limit < was.limit
    ? ` Lowered from ${was.limit} to ${now.limit}: no running step is stopped${now.over ? `; ${now.over} over the limit ${now.over === 1 ? 'finishes' : 'finish'}, and new steps wait until fewer than ${now.limit} run` : '; new steps wait when every slot is taken'}.`
    : '');
  const slotLimitSet: PluginRun = async (args, ctx) => {
    const l = limiter(ctx);
    const raw = args.value ?? args.slots ?? args.words;
    const said = typeof raw === 'string' ? M.fold(raw).replace(/\s*(step\s+)?slots?$/, '').trim() : raw;
    const was = await l.now();
    if (typeof said === 'string' && /^(back to )?auto(matic)?$/.test(said)) {
      const out = await l.automatic(who(args));
      return { setting: out.setting, changed: out.changed, limit: out.limit, said: `${out.said}${lowered(was, out.limit)}${sideSaid(out.limit)}` };
    }
    const out = await l.setOwn(said, who(args));
    return { setting: out.setting, changed: out.changed, limit: out.limit, tooHigh: out.limit.mode === 'own' && !!out.limit.tooHigh, said: `${out.said}${lowered(was, out.limit)}${sideSaid(out.limit)}` };
  };
  const slotLimitAutomatic: PluginRun = async (args, ctx) => {
    const l = limiter(ctx);
    const was = await l.now();
    const out = await l.automatic(who(args));
    return { setting: out.setting, changed: out.changed, limit: out.limit, said: `${out.said}${lowered(was, out.limit)}${sideSaid(out.limit)}` };
  };

  return { 'slots.limit': slotLimitRead, 'slots.limit.set': slotLimitSet, 'slots.limit.automatic': slotLimitAutomatic,
    'slots.which': slotsWhich, 'slots.check': slotsCheck, 'slots.check.show': slotsCheckShow, 'slots.runpod': toSide('runpod'), 'slots.vps': toSide('vps'), 'slots.fallback': slotsFallback, 'slots.day-limit': slotsDayLimit,
    go, filter, 'filter.clear': filterClear, sort, search, 'step.show': stepShow, 'steps.expand': stepsExpand, 'steps.collapse': stepsCollapse, 'step.editing': stepEditing(true), 'step.reading': stepEditing(false), 'app.show': appShow, 'app.open': appOpen, slots, 'slot.show': slotShow, dialog, 'dialog.close': dialogClose, 'archive.more': archiveMore, 'column.show': columnSet(true), 'column.hide': columnSet(false) } as Record<string, PluginRun>;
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
