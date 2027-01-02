/**
 * Build Studio (amberx-plugin@1) of the Dev Console app: plans, the orchestrator and the pipeline hook in one plugin.
 *
 * Brought over from the old console's Build Studio. What it was there, it is here, as commands of the shell: every
 * one runs the same way by a tap, by voice from the phone, by REST (`POST /api/shell/run`) and by MCP.
 *
 *   plans         a plan is planned, then pending or queued; its steps, type, app, priority and model; undo
 *   orchestrator  the builds in the order they run, the queue and its order, the brake (pause, builds at once, step
 *                 slots, the queue limit, the step time cap, the loop check), the test lane
 *   pipeline      what a pipeline takes (`pipeline.next`, `.running`, `.groups`, `.slots`, `.waits`, `.kills`) and
 *                 what it reports (`pipeline.report`); only its reports move a build once it has started
 *   archive       archived plans and steps: never read with the live data, brought back or deleted for good
 *   apps          the list of apps a plan can be built in
 *   driver        who drives the builds: the old Build Studio (the start: this one shows, changes nothing) or this
 *                 one; one switch hands it over and back, and every write checks it (`driver.ts`, `importer.ts`)
 *   runs          where the steps really run (`runs.ts`, made once per plugin): the switch for RunPod slots or VPS
 *                 slots, the pool of build pods, the pods' runner, the dispatch, the slot limit worked out from the
 *                 power and the measuring. The pipeline places, runs, follows and stops a step through one host
 *                 command (`pipeline.step`), and `pipeline.pods` lists the build pods
 *
 *   screen        its page (page@1, `screen.ts`): the nav bar with drop-downs, the plans, the orchestrator with the
 *                 step slots as badges, testing with the Fix Library (`fixes.ts`), the archive and the settings
 *
 * This file is the commands and nothing else: what a plan, a build and a step are is `model.ts` (the app list
 * `apps.ts`, the pipeline's side `pipeline.ts`), and where they are kept is `store.ts` (rows in Postgres on axHub,
 * through the tables and settings the shell hands the plugin). It stores nothing by itself and imports nothing from
 * outside its folder but the contract's types.
 */
import type { PluginContext, PluginModule, PluginRun } from '../../../../framework/core/amberx-plugin-contract';
import * as A from './apps';
import { CONTRACT } from './contract';
import * as D from './driver';
import * as F from './fixes';
import * as FC from './forecast';
import * as I from './importer';
import * as M from './model';
import { defaultOrder, queuedAt, shortStamp } from './orchorder';
import * as P from './pipeline';
import { ARCHIVE_LIGHT, KNOBS, knobOf, light, type Row } from './rows';
import { IMAGE_SETTING, createRuns, type Runs } from './runs';
import { createScreen } from './screen';
import { createStore, type BuildStudioStore } from './store';
import { createRunpodCheck, withCheck, type CheckRow, type RunpodCheck, type SlotsSwitchEngine } from './switch';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Args = Record<string, unknown>;
type Rec = M.Rec;

const stores = new WeakMap<PluginContext, BuildStudioStore>();
/** deletes asked once and waiting for the second ask (in memory only: a restart forgets them, which is the safe side) */
const armed = new WeakMap<PluginContext, Map<string, number>>();
const clocks = new Set<ReturnType<typeof setInterval>>();
const ARM_MS = 30_000;
const TICK_MS = 60_000;
const PIPELINE_PART = 'pipeline';

const storeOf = (ctx: PluginContext): BuildStudioStore => {
  let s = stores.get(ctx);
  if (!s) stores.set(ctx, (s = createStore(ctx, { normalize: (d) => A.normalizeApps(M.normalize(d)) })));
  return s;
};

const refuse = (message: string, reason = 'invalid') => new M.Refused(message, reason);
/** What the store refuses (a write that met a newer one, a row it will not take) is an answer, never a crash. */
async function answered<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) {
    const code = (e as { code?: unknown } | null)?.code;
    if (e instanceof M.Refused || code === 'invalid' || code === 'not_available') throw e;
    if (code === 'conflict') throw refuse(`${e instanceof Error ? e.message : String(e)}`, 'conflict');
    throw e;
  }
}

const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, cap = 400): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v)).trim().slice(0, cap);
const who = (args: Args): string => str(args.by, 120) || 'console';
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const s = (n: number) => (n === 1 ? '' : 's');
/** Words that came by voice arrive in lower case: a title made from them starts with a capital. */
const titled = (v: string): string => (v ? v[0]!.toUpperCase() + v.slice(1) : v);
/** The plan a command is about: its id, or the words that name it. */
const ref = (args: Args): string => str(args.id ?? args.plan ?? args.build ?? args.words);

/** "X to Y" → [X, Y] (the last " to "); no " to " → [words, ""]. */
function splitTo(wordsSaid: string, sep = ' to '): [string, string] {
  const i = wordsSaid.toLowerCase().lastIndexOf(sep);
  return i < 0 ? [wordsSaid.trim(), ''] : [wordsSaid.slice(0, i).trim(), wordsSaid.slice(i + sep.length).trim()];
}
/** "3 of the port" / "step 3 in the port" → [step, plan]. */
function stepOf(wordsSaid: string): [string, string] {
  const m = wordsSaid.match(/^(?:step\s+)?(.+?)\s+(?:of|in|from)\s+(.+)$/i);
  return m ? [m[1]!.trim(), m[2]!.trim()] : ['', wordsSaid.trim()];
}
/** The plan and step a step command is about: `id` + `step`, or said as "<step> of <plan>". */
function stepRef(args: Args): { plan: string; step: string; rest: string } {
  if (args.step !== undefined && args.step !== null) return { plan: str(args.id ?? args.plan), step: str(args.step), rest: '' };
  const [left, rest] = splitTo(str(args.words), ' to ');
  const [step, plan] = stepOf(left);
  return { plan, step, rest };
}

/* ------------------------------------------------------------------ reading and changing, one turn at a time */

/** The live document as it is kept: every part in place and the brake's numbers on it, with no slot limit on it. */
async function readKept(ctx: PluginContext): Promise<M.Doc> {
  const st = storeOf(ctx);
  return answered(async () => M.openDoc(await st.load(), await st.knobs()));
}

/**
 * The live document as a command reads it: as it is kept, with the slot limit worked out from the power on it
 * (`runs.ts` → `limit`; none that can be used = the step slots set by hand hold). `fresh`: the pipeline's own
 * commands work the limit out now; every other command takes the last one and never waits for RunPod. Never written.
 */
async function read(ctx: PluginContext, fresh = false): Promise<M.Doc> {
  const doc = await readKept(ctx);
  return M.withSlotLimit(doc, await runsOf(ctx).limit(fresh));
}

function tell(ctx: PluginContext, notes: Rec[]): void {
  for (const n of notes) {
    const { kind, ...data } = n;
    const event = kind === 'ask' ? 'step.overtime' : kind === 'loop' ? 'step.stuck' : kind === 'kill' ? 'step.kill' : kind === 'resplit' ? 'build.resplit' : kind === 'stop' ? 'build.stop.asked' : '';
    if (event) ctx.emit(event, data);
  }
}

/**
 * Read, change, write, as one turn. What the change wants others to hear is told once the write is done.
 *
 * `whose` is whose change it is: a person's or the pipeline's are refused while the old Build Studio drives, checked
 * on the document the write is made from, so nothing can get in between; `driver` is the hand-over itself; `own` is
 * what only this Build Studio holds (the screen's filters, the Fix Library), changed whoever drives.
 */
async function change<T>(ctx: PluginContext, fn: (doc: M.Doc) => T, whose: 'person' | 'pipeline' | 'driver' | 'own' = 'person'): Promise<T> {
  const st = storeOf(ctx);
  let notes: Rec[] = [];
  // the slot limit is read before the turn (never inside it: working it out reads the document) and is never saved
  const slotLimit = await runsOf(ctx).limit(whose === 'pipeline');
  const out = await answered(async () => {
    const knobs = await st.knobs();
    return st.change((doc) => {
      M.openDoc(doc, knobs);
      M.withSlotLimit(doc, slotLimit);
      if (whose === 'person' || whose === 'pipeline') D.mustDrive(doc, whose);
      const r = plain(fn(doc));
      A.sync(doc);
      notes = plain(doc._notify ?? []);
      M.closeDoc(doc);
      return r;
    });
  });
  tell(ctx, notes);
  return out;
}

/* ------------------------------------------------------------------ how things are shown */

const label = (status: string) => M.STATUS[status]?.label ?? status;

/** One plan or build in a list: what a row shows, never its notes, step texts or history. */
function row(it: M.Item): Rec {
  const steps: Rec[] = M.runSteps(it); // what runs: the build steps the splitter made, when there are some
  const made = M.designView(it);
  return {
    id: it.id, title: it.title, status: it.status, statusLabel: label(it.status), stage: M.STATUS[it.status]?.stage ?? '', type: it.type, app: it.app,
    priority: it.priority, model: it.model, lane: M.laneOf(it), emergency: !!it.emergency, steps: steps.length, done: steps.filter((x) => x.status === 'done').length,
    running: steps.filter((x) => x.status === 'running').length, failed: steps.filter((x) => x.status === 'failed').length,
    updatedAt: it.updatedAt, statusAt: it.statusAt, when: shortStamp(it.statusAt), ...(it.pr ? { pr: it.pr } : {}), ...(it.stop ? { stopping: it.stop.to } : {}),
    ...(it.build?.pipeline?.note ? { note: it.build.pipeline.note } : {}), ...(it.build?.ci?.state ? { ci: it.build.ci.state } : {}),
    ...(made ? { planSteps: made.from, atOnce: made.atOnce, design: M.designSaid(it) } : {}),
  };
}

/** One plan or build in full: its steps with the model each runs on, what a person may do with it now. */
function full(it: M.Item): Rec {
  const inPipe = M.IN_PIPELINE.has(it.status);
  const over = M.endsOf(it).has(it.status);
  return {
    ...plain(it), statusLabel: label(it.status), stage: M.STATUS[it.status]?.stage ?? '', lane: M.laneOf(it),
    moves: M.allowedStudio(it.status), canEdit: M.EDITABLE.has(it.status), canStop: inPipe && !over && !CONTRACT.pipelineControl.stop.never.includes(it.status) && !it.stop,
    canAssign: !CONTRACT.modelAssignment.closed.includes(it.status), queuedAt: queuedAt(it as Rec),
    steps: (it.steps as Rec[]).map((st, i) => ({ ...plain(st), n: i + 1, runsOn: M.stepModel(it, st) })),
    groups: M.parallelGroups(M.runSteps(it)),
    // the build steps the splitter made from the plan (beside the plan's own `steps`, which stay as written): what runs
    ...(M.designed(it) ? {
      buildSteps: (it.buildSteps as Rec[]).map((st, i) => ({ ...plain(st), n: i + 1, runsOn: M.stepModel(it, st) })),
      design: { ...M.designView(it), said: M.designSaid(it), log: it.build?.split?.lines ?? [] },
    } : {}),
  };
}

function counts(doc: M.Doc): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(M.STATUSES.map((x) => [x, 0]));
  for (const it of doc.items) out[it.status] = (out[it.status] ?? 0) + 1;
  return out;
}

const pipeNow = (doc: M.Doc) => P.status(doc[PIPELINE_PART]);

/** A count in plain words: "3 planned, 1 queued". */
function countWords(c: Record<string, number>, of: readonly string[]): string {
  const parts = of.filter((x) => c[x]).map((x) => `${c[x]} ${label(x).toLowerCase()}`);
  return parts.length ? parts.join(', ') : 'nothing';
}

/* ------------------------------------------------------------------ plans */

const open: PluginRun = async (_args, ctx) => {
  const doc = await read(ctx);
  const c = counts(doc);
  const brake = M.control(doc);
  const pipe = pipeNow(doc);
  const plans = c.planned! + c.pending!;
  const building = doc.items.filter((it) => M.IN_PIPELINE.has(it.status)).length;
  return {
    screen: 'build-studio', sections: ['plans', 'orchestrator', 'archive', 'apps'], counts: c, queued: M.queue(doc).map(row),
    brake: { paused: brake.paused, why: brake.why, cap: brake.cap, active: brake.active, room: brake.room, stepSlots: { total: brake.stepSlots.total, used: brake.stepSlots.used }, queueLimit: { limit: brake.queueLimit.limit, count: brake.queueLimit.count } },
    pipeline: pipe, driver: D.view(doc),
    said: !D.drives(doc)
      ? `Build Studio: ${plans} plan${s(plans)} not sent, ${c.queued} queued, ${building} building. ${driverSaid(doc)}`
      : doc.items.length
        ? `Build Studio: ${plans} plan${s(plans)} not sent, ${c.queued} queued, ${building} building. ${brake.paused ? 'The pipeline is paused.' : pipe.state === 'off' ? 'No pipeline is running.' : `${pipe.label} is ${pipe.state}.`}`
        : 'Build Studio has no plans yet. Say "new plan" and its title to make one.',
  };
};

const plans: PluginRun = async (args, ctx) => {
  const doc = await read(ctx);
  const status = str(args.status).toLowerCase();
  const type = str(args.type).toLowerCase();
  const app = str(args.app) ? (M.appSlug(args.app) || str(args.app).toLowerCase()) : '';
  const wordsSaid = M.fold(args.q ?? args.words).split(' ').filter(Boolean);
  if (status && status !== 'all' && !M.STATUSES.includes(status)) throw refuse(`status is one of ${M.STATUSES.join(', ')}`);
  let list = doc.items.filter((it) => (status === 'all' ? true : status ? it.status === status : M.NOT_STARTED.has(it.status) || it.status === 'failed'));
  if (type) list = list.filter((it) => (type === 'none' ? !it.type : it.type === type));
  if (app) list = list.filter((it) => (app === 'none' ? !it.app : it.app === app));
  if (wordsSaid.length) list = list.filter((it) => wordsSaid.every((w) => M.fold(`${it.title} ${it.notes}`).includes(w)));
  const c = counts({ rev: 0, items: list });
  return {
    plans: list.map(row), total: list.length, counts: c, types: CONTRACT.types.list.map((t) => ({ id: t.id, label: t.label })), apps: doc.apps.map((a: Rec) => ({ id: a.id, name: a.name })),
    said: list.length ? `${list.length} plan${s(list.length)}: ${countWords(c, M.STATUSES)}. The first is ${list[0]!.title}.`
      : status || type || app || wordsSaid.length ? 'No plan matches that. Say "show the plans" for every plan not sent yet.'
        : doc.items.length ? `No plan is waiting to be sent. ${countWords(counts(doc), M.STATUSES)} in all; say "show the orchestrator" for the builds.` : 'There are no plans yet. Say "new plan" and its title to make one.',
  };
};

const plan: PluginRun = async (args, ctx) => {
  const doc = await read(ctx);
  const it = M.find(doc, ref(args));
  const steps: Rec[] = M.runSteps(it);
  const made = M.designSaid(it);
  return { plan: full(it), said: `${it.title} is ${label(it.status).toLowerCase()} with ${made || `${steps.length} step${s(steps.length)}`}${steps.length ? `: ${steps.slice(0, 5).map((x, i) => `${i + 1}, ${x.title}`).join('; ')}` : ''}.` };
};

/** A plan as words: its name, notes and steps. A tap copies them. */
const planTextOf: PluginRun = async (args, ctx) => {
  const doc = await read(ctx);
  const it = M.find(doc, ref(args));
  const words = M.planAsText(it); // the steps, each with its sub-steps under it (3.1, 3.2)
  return { id: it.id, text: words, copy: words, said: `Copied ${it.title} as text.` };
};

const planAdd: PluginRun = async (args, ctx) => {
  const title = str(args.title, 600) || titled(str(args.words, 600));
  const out = await change(ctx, (doc) => {
    const it = M.addPlan(doc, title, {
      notes: str(args.notes, 100_000), priority: str(args.priority), model: str(args.model).toLowerCase(), tags: Array.isArray(args.tags) ? args.tags : [],
      scopes: Array.isArray(args.scopes) ? args.scopes : [], steps: Array.isArray(args.steps) ? args.steps : [], by: who(args), index: args.index,
      type: str(args.type).toLowerCase() || null, app: str(args.app) ? (M.appSlug(args.app) || str(args.app)) : null,
    });
    return full(it);
  });
  ctx.emit('plan.added', { id: out.id, title: out.title });
  return { plan: out, said: `Planned: ${out.title}${out.type ? ` (${out.type}${out.app ? `, ${out.app}` : ''})` : ''}. Add its steps, then queue it.` };
};

const planEdit: PluginRun = async (args, ctx) => {
  let target = str(args.id ?? args.plan);
  let patch: Rec = args.patch && typeof args.patch === 'object' ? (args.patch as Rec) : {};
  if (!target && args.words !== undefined) { // "rename plan <plan> to <new title>"
    const [left, right] = splitTo(str(args.words));
    target = left;
    if (right) patch = { title: titled(right) };
  }
  for (const k of ['title', 'notes', 'type', 'app', 'priority', 'model', 'tags', 'scopes']) if (k in args && !(k in patch)) patch[k] = args[k];
  const out = await change(ctx, (doc) => full(M.editPlan(doc, target, patch)));
  ctx.emit('plan.changed', { id: out.id, fields: Object.keys(patch) });
  return { plan: out, said: `Changed ${Object.keys(patch).join(', ')} of ${out.title}.` };
};

/** One field of a plan set by saying it: "set the type of <plan> to fix". */
const setField = (field: 'type' | 'app' | 'priority'): PluginRun => async (args, ctx) => {
  let target = str(args.id ?? args.plan);
  let value = str(args[field] ?? args.value);
  if (!target) [target, value] = splitTo(str(args.words));
  if (!target) throw refuse('say which plan');
  const none = ['none', 'nothing', 'blank', 'not said', ''].includes(value.toLowerCase());
  const v = none ? '' : field === 'priority' ? value.toUpperCase() : field === 'type' ? (CONTRACT.types.list.find((t) => t.id === value.toLowerCase() || t.label.toLowerCase() === value.toLowerCase().replace(/^an? /, ''))?.id ?? value.toLowerCase()) : value;
  const out = await change(ctx, (doc) => {
    const app = field === 'app' && v ? (() => { try { return A.findApp(doc, v).id; } catch { return v; } })() : v;
    return full(M.editPlan(doc, target, { [field]: field === 'app' ? app : v }));
  });
  ctx.emit('plan.changed', { id: out.id, fields: [field] });
  return { plan: out, said: `${out.title}: ${field} is ${out[field] || 'not said'}.` };
};

const planRemove: PluginRun = async (args, ctx) => {
  const out = await change(ctx, (doc) => row(M.removePlan(doc, ref(args), who(args))));
  ctx.emit('plan.removed', { id: out.id, title: out.title });
  return { removed: out, undo: { command: 'undo', label: 'Undo' }, said: `Removed ${out.title}. Say "undo the last removal" to bring it back.` };
};

const planDuplicate: PluginRun = async (args, ctx) => {
  const out = await change(ctx, (doc) => full(M.duplicatePlan(doc, ref(args), who(args))));
  ctx.emit('plan.added', { id: out.id, title: out.title });
  return { plan: out, said: `Copied as ${out.title}.` };
};

const planMove: PluginRun = async (args, ctx) => {
  let target = str(args.id ?? args.plan);
  let index: unknown = args.index;
  let delta: unknown = args.delta;
  if (!target) {
    const m = str(args.words).match(/^(.+?)\s+(up|down|to the top|to the bottom|to the end)$/i);
    if (!m) throw refuse('say which plan and where: up, down, to the top or to the bottom');
    target = m[1]!;
    const where = m[2]!.toLowerCase();
    if (where === 'up') delta = -1; else if (where === 'down') delta = 1; else index = where === 'to the top' ? 0 : 1e9;
  }
  const out = await change<Rec>(ctx, (doc) => { const it = M.movePlan(doc, target, index, delta); return { ...row(it), place: M.indexOf(doc, it.id) + 1 }; });
  return { plan: out, said: `${out.title} is now number ${out.place} in the plans.` };
};

const undo: PluginRun = async (args, ctx) => {
  const out = await change(ctx, (doc) => undone(M.undo(doc, who(args))));
  return { ...out, said: undoSaid(out) };
};

const byApp: PluginRun = async (_args, ctx) => {
  const doc = await read(ctx);
  const ids: string[] = [...doc.apps.map((a: Rec) => a.id as string), ...doc.items.map((it) => it.app as string).filter(Boolean)];
  const list = [...new Set(ids)].map((id) => {
    const mine = doc.items.filter((it) => it.app === id);
    const a = A.getApp(doc, id);
    return { id, name: a?.name ?? id, description: a?.description ?? '', listed: !!a, plans: mine.length, counts: counts({ rev: 0, items: mine }) };
  });
  const none = doc.items.filter((it) => !it.app);
  if (none.length) list.push({ id: '', name: 'No app yet', description: '', listed: false, plans: none.length, counts: counts({ rev: 0, items: none }) });
  const busy = list.filter((a) => a.plans);
  return { apps: list, said: busy.length ? busy.map((a) => `${a.name}: ${a.plans} plan${s(a.plans)}`).join('. ') + '.' : 'No plan names an app yet.' };
};

/* ------------------------------------------------------------------ steps */

const stepAdd: PluginRun = async (args, ctx) => {
  let target = str(args.id ?? args.plan);
  let title = str(args.title, 600);
  if (!target) { // "add step <title> to <plan>"
    [title, target] = splitTo(str(args.words, 1000));
    title = titled(title);
    if (!target) throw refuse('say the step and its plan: "add step write the tests to the port"');
  }
  const out = await change(ctx, (doc) => {
    const [it, st] = M.addStep(doc, target, title, { text: str(args.text, 100_000), at: args.at, before: args.before, after: args.after, model: str(args.model).toLowerCase(), files: Array.isArray(args.files) ? args.files : [] });
    return { plan: full(it), step: { id: st.id, title: st.title, n: (it.steps as Rec[]).indexOf(st) + 1 } };
  });
  ctx.emit('plan.changed', { id: out.plan.id, fields: ['steps'] });
  return { ...out, said: `Step ${out.step.n} of ${out.plan.title}: ${out.step.title}.` };
};

const stepEdit: PluginRun = async (args, ctx) => {
  const r = stepRef(args);
  let patch: Rec = args.patch && typeof args.patch === 'object' ? (args.patch as Rec) : {};
  if (r.rest) patch = { title: titled(r.rest) }; // "rename step 2 of <plan> to <title>"
  for (const k of ['title', 'text', 'model', 'files', 'checks']) if (k in args && !(k in patch) && !(k === 'title' && r.rest)) patch[k] = args[k];
  // files and checks typed into a field: one on a line
  for (const k of ['files', 'checks']) if (typeof patch[k] === 'string') patch[k] = (patch[k] as string).split('\n').map((x) => x.trim()).filter(Boolean);
  const out = await change(ctx, (doc) => { const [it, st] = M.editStep(doc, r.plan, r.step, patch); return { plan: full(it), step: { id: st.id, title: st.title } }; });
  ctx.emit('plan.changed', { id: out.plan.id, fields: ['steps'] });
  return { ...out, said: `Changed the step ${out.step.title} of ${out.plan.title}.` };
};

const stepRemove: PluginRun = async (args, ctx) => {
  const r = stepRef(args);
  const out = await change(ctx, (doc) => { const [it, st] = M.removeStep(doc, r.plan, r.step, who(args)); return { plan: full(it), step: { id: st.id, title: st.title } }; });
  ctx.emit('plan.changed', { id: out.plan.id, fields: ['steps'] });
  return { ...out, undo: { command: 'undo', label: 'Undo' }, said: `Removed the step ${out.step.title} from ${out.plan.title}. Say "undo the last removal" to bring it back.` };
};

const stepMove: PluginRun = async (args, ctx) => {
  let r = stepRef(args);
  let delta: unknown = args.delta;
  let index: unknown = args.index;
  if (args.step === undefined) { // "move step 2 of <plan> up"
    const m = str(args.words).match(/^(.+?)\s+(up|down|first|last)$/i);
    if (!m) throw refuse('say which step and where: "move step 2 of the port up"');
    r = stepRef({ words: m[1] });
    const where = m[2]!.toLowerCase();
    if (where === 'up') delta = -1; else if (where === 'down') delta = 1; else index = where === 'first' ? 0 : 'end';
  }
  const out = await change(ctx, (doc) => { const [it, st] = M.moveStep(doc, r.plan, r.step, { to: args.to, index, delta }); return { plan: full(it), step: { id: st.id, title: st.title, n: (it.steps as Rec[]).indexOf(st) + 1 } }; });
  ctx.emit('plan.changed', { id: out.plan.id, fields: ['steps'] });
  return { ...out, said: `${out.step.title} is now step ${out.step.n} of ${out.plan.title}.` };
};

const stepDone: PluginRun = async (args, ctx) => {
  let r = stepRef(args);
  let done = args.done !== false;
  if (args.step === undefined) { // "mark step 2 of <plan> done" / "… not done"
    const m = str(args.words).match(/^(.+?)\s+(done|not done|to do)$/i);
    if (!m) throw refuse('say which step and done or not done: "mark step 2 of the port done"');
    r = stepRef({ words: m[1] });
    done = m[2]!.toLowerCase() === 'done';
  }
  const out = await change(ctx, (doc) => { const [it, st] = M.editStep(doc, r.plan, r.step, { done }); return { plan: full(it), step: { id: st.id, title: st.title, done: st.done } }; });
  return { ...out, said: `${out.step.title} is ${out.step.done ? 'done' : 'not done'}.` };
};

/* ------------------------------------------------------------------ sub-steps (one level under a step) */

/** A sub-step's number said or sent: "3.1" → [step 3, its first]. */
const SUB_NUMBER_RE = /^(\d+)\.(\d+)$/;
/** "sub-step", "sub step", "substep" at the start of words. */
const SUB_WORD_RE = /^sub[- ]?steps?\b\s*/i;
/** One level only: what is said when a command would put a sub-step under a sub-step. */
const ONE_LEVEL = 'a sub-step can\'t hold sub-steps of its own: one level only';
const oneLevel = (where: string) => refuse(`${ONE_LEVEL}. ${where}`, 'invalid');
/** A step named by a sub-step's number ("3.1") or as "sub-step …" is a sub-step, never a step to put one under. */
const blankArg = (v: unknown): boolean => v === null || v === undefined || v === '';
const namesSubStep = (v: string): boolean => SUB_NUMBER_RE.test(v.trim()) || SUB_WORD_RE.test(v.trim());

/**
 * The plan, step and sub-step a sub-step command is about: `id` + `step` + `subStep` (its id, its number under the
 * step, or its title), or `id` + `subStep: "3.1"` (the step from its number), or said as "3.1 of <plan>" /
 * "<title> of step 3 of <plan>". `rest` is what was said after " to ".
 */
function subRef(args: Args): { plan: string; step: string; sub: string; rest: string } {
  const given = args.subStep ?? args.sub;
  if (given !== undefined && given !== null) {
    const sub = str(given);
    let step = str(args.step);
    const n = SUB_NUMBER_RE.exec(sub);
    if (n) {
      if (!step) step = n[1]!;
      else if (/^\d+$/.test(step) && step !== n[1]) throw refuse(`sub-step ${sub} is under step ${n[1]}, not step ${step}`, 'invalid');
    }
    if (!step) throw refuse('say which step the sub-step is under: { id, step, subStep }, or its number, as subStep: "3.1"');
    return { plan: str(args.id ?? args.plan), step, sub, rest: '' };
  }
  const [left, rest] = splitTo(str(args.words).replace(SUB_WORD_RE, ''), ' to ');
  const byNumber = left.match(/^(\d+)\.(\d+)\s+(?:of|in|from)\s+(.+)$/i);
  if (byNumber) return { plan: byNumber[3]!.trim(), step: byNumber[1]!, sub: `${byNumber[1]}.${byNumber[2]}`, rest };
  const byTitle = left.match(/^(.+?)\s+(?:of|in|under|from)\s+step\s+(\S+)\s+(?:of|in|from)\s+(.+)$/i);
  if (byTitle) return { plan: byTitle[3]!.trim(), step: byTitle[2]!, sub: byTitle[1]!.trim(), rest };
  throw refuse('say which sub-step and its plan: "3.1 of the port", or "<its title> of step 3 of the port"');
}

/** What a sub-step command answers with: the plan in full, the step it is under now, the sub-step and its number. */
function subAnswer(it: M.Item, st: M.Step, sub: M.SubStep): Rec {
  const n = (it.steps as Rec[]).indexOf(st) + 1;
  const i = M.subStepsOf(st).findIndex((u) => u.id === sub.id);
  return { plan: full(it), step: { id: st.id, title: st.title, n }, subStep: { id: sub.id, title: sub.title, n: M.subStepNumber(n, Math.max(0, i)) } };
}

const subStepAdd: PluginRun = async (args, ctx) => {
  let target = str(args.id ?? args.plan);
  let step = str(args.step);
  let title = str(args.title, 600);
  if (args.subSteps !== undefined) throw oneLevel('Add each one under its step instead.');
  if (!target) { // "add sub-step <title> to step 3 of <plan>"
    const [said, under] = splitTo(str(args.words, 1000));
    if (!under) throw refuse('say the sub-step, its step and its plan: "add sub-step write the tests to step 3 of the port"');
    if (namesSubStep(under)) throw oneLevel('Add it to a step: "add sub-step <title> to step 3 of <plan>".');
    [step, target] = stepOf(under);
    title = titled(said);
    if (!step) throw refuse('say which step it goes under: "add sub-step write the tests to step 3 of the port"');
  }
  if (!step) throw refuse('say which step it goes under: { id, step, title }');
  if (namesSubStep(step)) throw oneLevel(`Add it under step ${step.replace(SUB_WORD_RE, '').split('.')[0]} instead.`);
  const out = await change(ctx, (doc) => {
    const [it, st, sub] = M.addSubStep(doc, target, step, title, { text: str(args.text, 100_000), at: args.at, before: args.before, after: args.after });
    return subAnswer(it, st, sub);
  });
  ctx.emit('plan.changed', { id: out.plan.id, fields: ['steps'] });
  return { ...out, said: `Sub-step ${out.subStep.n} of ${out.plan.title}: ${out.subStep.title}.` };
};

const subStepEdit: PluginRun = async (args, ctx) => {
  const r = subRef(args);
  let patch: Rec = args.patch && typeof args.patch === 'object' ? { ...(args.patch as Rec) } : {};
  if (r.rest) patch = { title: titled(r.rest) }; // "rename sub-step 3.1 of <plan> to <title>"
  for (const k of ['title', 'text']) if (k in args && !(k in patch) && !(k === 'title' && r.rest)) patch[k] = args[k];
  if ('subSteps' in patch || 'subSteps' in args) throw oneLevel('Its title and text can be changed.');
  const out = await change(ctx, (doc) => { const [it, st, sub] = M.editSubStep(doc, r.plan, r.step, r.sub, patch); return subAnswer(it, st, sub); });
  ctx.emit('plan.changed', { id: out.plan.id, fields: ['steps'] });
  return { ...out, said: `Changed the sub-step ${out.subStep.n} ${out.subStep.title} of ${out.plan.title}.` };
};

const subStepRemove: PluginRun = async (args, ctx) => {
  const r = subRef(args);
  const out = await change(ctx, (doc) => { const [it, st, sub] = M.removeSubStep(doc, r.plan, r.step, r.sub, who(args)); return { plan: full(it), step: { id: st.id, title: st.title, n: (it.steps as Rec[]).indexOf(st) + 1 }, subStep: { id: sub.id, title: sub.title } }; });
  ctx.emit('plan.changed', { id: out.plan.id, fields: ['steps'] });
  return { ...out, undo: { command: 'sub-step.undo', label: 'Undo' }, said: `Removed the sub-step ${out.subStep.title} from step ${out.step.n} of ${out.plan.title}. Say "undo the sub-step removal" to bring it back.` };
};

const subStepMove: PluginRun = async (args, ctx) => {
  let r: ReturnType<typeof subRef>;
  let delta: unknown = args.delta;
  let index: unknown = args.index;
  let to: unknown = args.to;
  if (args.subStep === undefined && args.sub === undefined) { // "move sub-step 3.1 of <plan> up" / "… to step 4"
    const said = str(args.words);
    const m = said.match(/^(.+?)\s+(up|down|first|last)$/i);
    if (m) {
      r = subRef({ words: m[1] });
      const where = m[2]!.toLowerCase();
      if (where === 'up') delta = -1; else if (where === 'down') delta = 1; else index = where === 'first' ? 0 : 'end';
    } else {
      r = subRef({ words: said });
      if (!r.rest) throw refuse('say which sub-step and where: "move sub-step 3.1 of the port up", "… down" or "… to step 4"');
      to = r.rest.replace(/^step\s+/i, '');
      if (namesSubStep(r.rest)) throw oneLevel('Move it to a step: "move sub-step 3.1 of <plan> to step 4".');
    }
  } else r = subRef(args);
  if (!blankArg(to) && namesSubStep(str(to))) throw oneLevel('Move it to a step, not under another sub-step.');
  const out = await change(ctx, (doc) => { const [it, st, sub] = M.moveSubStep(doc, r.plan, r.step, r.sub, { to, index, delta }); return subAnswer(it, st, sub); });
  ctx.emit('plan.changed', { id: out.plan.id, fields: ['steps'] });
  return { ...out, said: `${out.subStep.title} is now sub-step ${out.subStep.n} of ${out.plan.title}.` };
};

/** Undo a sub-step's removal: the newest removal comes back when it is a sub-step (else it says what is newest). */
const subStepUndo: PluginRun = async (args, ctx) => {
  const out = await change(ctx, (doc) => {
    const last = doc.undo[doc.undo.length - 1];
    if (!last) throw refuse('nothing to undo', 'not_found');
    if (last.kind !== M.SUB_STEP_UNDO) throw refuse(`the last removal was a ${last.kind}, not a sub-step: say "undo the last removal" to bring it back`, 'invalid');
    const u = M.undo(doc, who(args));
    return undone(u);
  });
  ctx.emit('plan.changed', { id: out.plan.id, fields: ['steps'] });
  return { ...out, said: undoSaid(out) };
};

/** What an undo gives back, as a command answers it. A sub-step whose step is gone comes back as a step of its own. */
function undone(u: Rec): Rec {
  if (u.kind === M.SUB_STEP_UNDO) return { kind: u.kind, ...subAnswer(u.item, u.step, u.subStep), plan: row(u.item) };
  return { kind: u.kind, plan: row(u.item), ...(u.step ? { step: { id: u.step.id, title: u.step.title } } : {}), ...(u.from ? { from: u.from } : {}) };
}
function undoSaid(out: Rec): string {
  if (out.kind === 'plan') return `${out.plan.title} is back.`;
  if (out.kind === M.SUB_STEP_UNDO) return `The sub-step ${out.subStep.title} is back as ${out.subStep.n} in ${out.plan.title}.`;
  if (out.from === M.SUB_STEP_UNDO) return `Its step is gone, so the sub-step ${out.step?.title} is back as a step of ${out.plan.title}.`;
  return `The step ${out.step?.title} is back in ${out.plan.title}.`;
}

/* ------------------------------------------------------------------ sending and recalling */

/** Send a plan on: `to` pending or queued; `emergency` to the front; `lane: test` to the test lane; `limit` raises the queue limit first. */
const sendTo = (to: 'pending' | 'queued', fixed: { emergency?: boolean; lane?: string; land?: boolean } = {}): PluginRun => async (args, ctx) => {
  const target = ref(args);
  if (!target) throw refuse('say which plan');
  const by = who(args);
  const o = { emergency: fixed.emergency ?? args.emergency === true, lane: fixed.lane ?? args.lane, land: fixed.land ?? args.land === true, by, why: str(args.why) };
  if (args.limit !== undefined && args.limit !== null && to === 'queued') { // "raise and queue"
    D.mustDrive(await read(ctx));
    await answered(() => storeOf(ctx).setKnob('queueLimit', args.limit, by, `raised to queue ${target}`));
    ctx.emit('limit.changed', { key: 'queueLimit' });
  }
  let out: { plan: Rec; place: ReturnType<typeof M.queuePlaces> | null };
  try {
    out = await change(ctx, (doc) => {
      const it = M.send(doc, target, to, o);
      if (to === 'queued') P.handOver(it, 'accept', pipeNow(doc));
      return { plan: full(it), place: to === 'queued' ? M.queuePlaces(doc, it.id) : null };
    });
  } catch (e) {
    // a tap that finds the queue full gets the little pop-up (raise the limit and queue, or cancel) instead of a refusal
    if (args.ask !== true || !(e instanceof M.Refused) || !e.message.startsWith(M.QUEUE_FULL)) throw e;
    const doc = await read(ctx);
    const it = M.find(doc, target);
    S.queueFull(ctx, it.id, o.emergency);
    const limit = M.queueLimit(doc);
    return { queued: false, full: true, asked: true, limit: { limit: limit.limit, count: limit.count }, said: `The queue is full (${limit.count} of ${limit.limit}), so ${it.title} was not queued. Raise the limit to queue it.` };
  }
  if (to === 'queued') ctx.emit('build.queued', { id: out.plan.id, title: out.plan.title, lane: out.plan.lane, emergency: !!out.plan.emergency });
  const where = out.plan.lane === 'test' ? "the test lane's queue" : 'the queue';
  return { ...out, said: to === 'pending' ? `${out.plan.title} is pending: ready for you to queue it.` : `${out.plan.title} is number ${out.place?.place} of ${out.place?.size} in ${where}${o.emergency ? ', as an emergency' : ''}. ${out.plan.build?.pipeline?.note ?? ''}`.trim() };
};

const recall: PluginRun = async (args, ctx) => {
  let target = str(args.id ?? args.plan ?? args.build);
  let to = str(args.to).toLowerCase();
  if (!target) {
    const [left, right] = splitTo(str(args.words));
    if (['planned', 'pending'].includes(right.toLowerCase())) { target = left; to = right.toLowerCase(); } else target = str(args.words);
  }
  const out = await change(ctx, (doc) => {
    const was = M.find(doc, target).status;
    const it = M.recall(doc, target, to || 'planned', { by: who(args), why: str(args.why) });
    return { plan: full(it), was, stopping: !!it.stop };
  });
  if (!out.stopping) ctx.emit('build.recalled', { id: out.plan.id, title: out.plan.title, from: out.was, to: out.plan.status });
  return { ...out, said: out.stopping ? `${out.plan.title} is being stopped: it goes back to ${out.plan.stop.to} once the pipeline has stopped its runs and cleared what it left.` : `${out.plan.title} is back to ${label(out.plan.status).toLowerCase()}.` };
};

/* ------------------------------------------------------------------ the orchestrator */

function brakeView(doc: M.Doc, lane = 'live'): Rec {
  return plain(M.control(doc, lane));
}

const orchestrator: PluginRun = async (args, ctx) => {
  const doc = await read(ctx);
  const lane = M.laneName(args.lane);
  const q = M.queue(doc, lane);
  const builds = defaultOrder(M.inLane(doc, lane).filter((it) => it.status !== 'planned' && it.status !== 'landed').map((it): Rec & { id: string; status: string } => ({ ...row(it), id: it.id, status: it.status, queueRank: it.queueRank })), q.map((it) => it.id));
  const brake = brakeView(doc, lane);
  const going = builds.filter((b) => M.IN_PIPELINE.has(b.status));
  return {
    lane, builds, queue: q.map((it) => it.id), brake, pipeline: pipeNow(doc), driver: D.stamp(doc),
    said: `${D.drives(doc) ? '' : `${D.OFF_SAID} `}${going.length} build${s(going.length)} in the pipeline${going.length ? ` (${going.slice(0, 3).map((b) => `${b.title}, ${String(b.statusLabel).toLowerCase()}`).join('; ')})` : ''}, ${q.length} queued. ${brake.paused ? `Paused${brake.why ? `: ${brake.why}` : ''}.` : `${brake.room} more may start.`} Step slots: ${brake.stepSlots.used} of ${brake.stepSlots.total} in use.`,
  };
};

const queueShow: PluginRun = async (args, ctx) => {
  const doc = await read(ctx);
  const lane = M.laneName(args.lane);
  const q = M.queue(doc, lane);
  const limit = M.queueLimit(doc);
  return {
    lane, queue: q.map((it, i) => ({ ...row(it), place: i + 1 })), limit: lane === 'live' ? { limit: limit.limit, count: limit.count, full: limit.full, room: limit.room } : null, held: M.control(doc, lane).held,
    said: q.length ? `${q.length} queued${lane === 'live' ? ` of ${limit.limit}` : ' in the test lane'}: ${q.slice(0, 5).map((it, i) => `${i + 1}, ${it.title}${it.emergency ? ' (emergency)' : ''}`).join('; ')}.` : 'Nothing is queued.',
  };
};

const queueMove: PluginRun = async (args, ctx) => {
  let target = str(args.id ?? args.build ?? args.plan);
  const o: { place?: unknown; to?: unknown; delta?: unknown; by: string } = { place: args.place, to: args.to, delta: args.delta, by: who(args) };
  if (!target) { // "move build <build> to the front | to the back | earlier | later | to place 2"
    const m = str(args.words).match(/^(.+?)\s+(to the front|to the back|earlier|later|up|down|to place (\d+))$/i);
    if (!m) throw refuse('say which build and where: to the front, to the back, earlier, later or to place 2');
    target = m[1]!;
    const where = m[2]!.toLowerCase();
    if (where === 'to the front') o.to = 'front'; else if (where === 'to the back') o.to = 'back'; else if (where === 'earlier' || where === 'up') o.delta = -1; else if (where === 'later' || where === 'down') o.delta = 1; else o.place = Number(m[3]);
  }
  const out = await change(ctx, (doc) => { const it = M.moveQueue(doc, target, o); return { build: row(it), place: M.queuePlaces(doc, it.id) }; });
  return { ...out, said: `${out.build.title} is number ${out.place.place} of ${out.place.size} in the queue.` };
};

const setPaused = (paused: boolean, lane: 'live' | 'test'): PluginRun => async (args, ctx) => {
  const out = await change(ctx, (doc) => plain(M.setPaused(doc, paused, { by: who(args), why: str(args.why ?? args.words), lane })));
  ctx.emit(paused ? 'pipeline.paused' : 'pipeline.resumed', { lane, by: who(args) });
  const name = lane === 'test' ? 'The test lane' : 'The pipeline';
  return { brake: out, said: paused ? `${name} is paused: nothing new starts; builds already started carry on.` : `${name} is running again. ${out.room} more may start.` };
};

const brake: PluginRun = async (_args, ctx) => {
  const doc = await read(ctx);
  const live = brakeView(doc);
  const log = await answered(() => storeOf(ctx).knobLog());
  return {
    live, test: brakeView(doc, 'test'), settings: KNOBS.map((k) => ({ key: k.key, label: k.label, min: k.min, max: k.max, default: k.default })), log,
    said: `${live.paused ? 'Paused. ' : ''}Builds at once: ${live.cap} (${live.active} running). Step slots: ${live.stepSlots.used} of ${live.stepSlots.total}. Queue: ${live.queueLimit.count} of ${live.queueLimit.limit}. Step time cap: ${live.stepCap.minutes} minutes.`,
  };
};

/** One of the brake's numbers, set by a command (who and why are logged). They are settings of the plugin too. */
const setKnob = (key: string, said: (n: number) => string): PluginRun => async (args, ctx) => {
  const k = knobOf(key)!;
  const raw = args.value ?? args[key] ?? str(args.words).replace(/^to\s+/i, '');
  if (raw === '' || raw === undefined || raw === null) throw refuse(`${k.label} is a whole number from ${k.min} to ${k.max}`);
  D.mustDrive(await read(ctx));
  const c = await answered(() => storeOf(ctx).setKnob(key, raw, who(args), str(args.why)));
  ctx.emit('limit.changed', { key, from: c.from, to: c.to });
  return { changed: c, said: said(c.to) };
};

const loopCheck: PluginRun = async (args, ctx) => {
  const names: Record<string, string> = { repeats: 'loop.repeats', errors: 'loop.errors', stallminutes: 'loop.stallMinutes', stall: 'loop.stallMinutes', 'stall minutes': 'loop.stallMinutes' };
  const wanted: Array<[string, unknown]> = [];
  for (const [n, key] of [['repeats', 'loop.repeats'], ['errors', 'loop.errors'], ['stallMinutes', 'loop.stallMinutes']] as const) if (args[n] !== undefined) wanted.push([key, args[n]]);
  if (!wanted.length) { // "set loop repeats to 6"
    const [left, right] = splitTo(str(args.words));
    const key = names[left.toLowerCase()];
    if (!key || !right) throw refuse('say which loop-check limit to set: repeats, errors or stall minutes, and the number');
    wanted.push([key, right]);
  }
  const st = storeOf(ctx);
  // every number is checked before one is changed
  for (const [key, v] of wanted) { const k = knobOf(key)!; if (M.rangeValue(v, k.min, k.max) === null) throw refuse(`${k.label} is a whole number from ${k.min} to ${k.max}`); }
  D.mustDrive(await read(ctx));
  const changes = [];
  for (const [key, v] of wanted) changes.push(await answered(() => st.setKnob(key, v, who(args), str(args.why))));
  ctx.emit('limit.changed', { key: 'loop' });
  return { changed: changes, said: `Loop check: ${changes.map((c) => `${knobOf(c.key)!.label.toLowerCase()} ${c.to}`).join(', ')}.` };
};

const stepKill: PluginRun = async (args, ctx) => {
  const r = stepRef(args);
  const out = await change(ctx, (doc) => full(M.stepKill(doc, r.plan, r.step, { by: who(args), why: str(args.why), via: str(args.via, 40) || 'console' })));
  return { plan: out, said: `Asked the pipeline to stop that step of ${out.title}. It is reported failed and takes its normal fix or retry path.` };
};

const stepKeep: PluginRun = async (args, ctx) => {
  const r = stepRef(args);
  const out = await change(ctx, (doc) => full(M.stepKeep(doc, r.plan, r.step, { by: who(args) })));
  return { plan: out, said: `That step of ${out.title} keeps going. You are asked again after another cap's worth of time.` };
};

/** The clock's pass over every running step. Nothing is written when no step is running. */
async function tick(ctx: PluginContext): Promise<Rec[]> {
  const doc = await read(ctx);
  if (!D.drives(doc)) return []; // the old Build Studio drives: its clock watches the steps, this one stops none
  if (!doc.items.some((it) => M.IN_PIPELINE.has(it.status) && M.runSteps(it).some((st) => st.status === 'running'))) return [];
  if (!M.timeCheck(plain(doc)).length) return [];
  return change(ctx, (d) => M.timeCheck(d), 'pipeline');
}

const timeCheck: PluginRun = async (_args, ctx) => {
  const did = await tick(ctx);
  return { did, said: did.length ? `${did.length} step${s(did.length)} need a look: ${did.map((n) => `${n.stepTitle} of ${n.title} (${n.kind === 'ask' ? `running ${n.minutes} minutes` : 'stuck in a loop, stopped'})`).join('; ')}.` : 'No step is over its time cap or stuck.' };
};

const models: PluginRun = async (args, ctx) => {
  const doc = await read(ctx);
  const v = M.modelsView(M.find(doc, ref(args)));
  return { models: v, said: `${v.title}: ${v.build.suggestedWhy}${v.build.model ? `. The build is set to ${M.modelLabel(v.build.model)}` : ''}.` };
};

const modelSet: PluginRun = async (args, ctx) => {
  let target = str(args.id ?? args.plan ?? args.build);
  let build: unknown = args.model ?? args.build_model;
  let steps: unknown = args.steps;
  // one step's pick, as its own field sends it: { id, step, model } ("" = let the splitter pick)
  if (target && args.step !== undefined && args.step !== null && steps === undefined) { steps = { [str(args.step)]: str(args.model).toLowerCase() || 'auto' }; build = undefined; }
  if (!target) { // "set the model of <plan> to opus" / "set the model of step 3 of <plan> to fable"
    const [left, right] = splitTo(str(args.words));
    if (!right) throw refuse('say the plan and the model: "set the model of the port to opus" (fable, opus or auto)');
    const [step, planSaid] = /^step\s/i.test(left) ? stepOf(left) : ['', left];
    target = planSaid;
    const word = right.toLowerCase().replace(/^the splitter.*$/, 'auto');
    if (step) { steps = { [step]: word }; build = undefined; } else build = word;
  }
  const out = await change(ctx, (doc) => { const r = M.assignModels(doc, target, { build, steps, by: who(args) }); return { models: M.modelsView(r.item), changed: r.changed, resplit: r.resplit }; });
  return { ...out, said: out.changed.length ? `${out.models.title}: ${out.changed.join('; ')}${out.resplit ? '. It is split again with these models' : ''}.` : `${out.models.title}: nothing changed.` };
};

/* ------------------------------------------------------------------ the archive */

const archive: PluginRun = async (args, ctx) => {
  const list = await answered(() => storeOf(ctx).archiveList({ q: str(args.q ?? args.words), source: str(args.source), kind: str(args.kind), limit: Number(args.limit) || 100, offset: Number(args.offset) || 0, order: str(args.order) }));
  return { ...list, said: list.total ? `${list.total} in the archive. The newest is ${String(list.rows[0]?.title ?? '')}.` : 'The archive is empty.' };
};

const archiveShow: PluginRun = async (args, ctx) => {
  const found = await findArchived(ctx, str(args.id ?? args.words));
  if (args.copy === true) { const words = M.planAsText(found.item && typeof found.item === 'object' ? { title: found.title, ...(found.item as Rec) } : { title: found.title }); return { row: light(found, ARCHIVE_LIGHT), text: words, copy: words, said: `Copied ${String(found.title)} as text.` }; }
  return { row: found, said: `${String(found.title)}: archived ${shortStamp(String(found.archivedAt))} by ${String(found.archivedBy)}${found.reason ? `, because ${String(found.reason)}` : ''}.` };
};

/** An archived row by its id, else by the words of its title (the newest that fits). */
async function findArchived(ctx: PluginContext, said: string): Promise<Row> {
  if (!said) throw refuse('say which archived plan');
  const st = storeOf(ctx);
  const byId = await answered(() => st.archiveGet(said));
  if (byId) return byId;
  const list = await answered(() => st.archiveList({ q: said, limit: 1 }));
  const hit = list.rows[0] ? await answered(() => st.archiveGet(String(list.rows[0]!.id))) : null;
  if (!hit) throw refuse(`nothing in the archive is named '${said}'`, 'not_found');
  return hit;
}

/** A write that moves between the live plans and the archive: both sides in one write, or neither. Tried again once when another write got in first. */
async function moved<T>(ctx: PluginContext, fn: (doc: M.Doc) => { out: T; put?: Row[]; remove?: string[] }): Promise<T> {
  const st = storeOf(ctx);
  for (let attempt = 0; ; attempt++) {
    try {
      const doc = M.openDoc(await st.load(), await st.knobs());
      D.mustDrive(doc);
      const r = fn(doc);
      const out = plain(r.out);
      A.sync(doc);
      M.closeDoc(doc);
      await st.move(doc, r.put ?? [], r.remove ?? []);
      return out;
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code;
      if (code === 'conflict' && attempt === 0) continue;
      if (code === 'conflict') throw refuse(e instanceof Error ? e.message : String(e), 'conflict');
      throw e;
    }
  }
}

const archiveAdd: PluginRun = async (args, ctx) => {
  let target = str(args.id ?? args.plan);
  let step = args.step === undefined || args.step === null ? '' : str(args.step);
  let reason = str(args.reason, 2000);
  if (!target) { // "archive plan <plan>" / "archive plan <plan> because <why>"
    const [left, why] = splitTo(str(args.words, 1000), ' because ');
    target = left;
    reason = reason || why;
  }
  const by = who(args);
  const out = await moved<Rec>(ctx, (doc) => {
    const it = M.find(doc, target);
    if (!M.EDITABLE.has(it.status) && it.status !== 'landed') throw refuse(`'${it.title}' is ${label(it.status).toLowerCase()}: the pipeline has it, so it can't be archived now (recall it first)`, 'conflict');
    if (step) {
      const [i, st] = M.findStep(it, step);
      if (!M.EDITABLE.has(it.status)) throw refuse(`'${it.title}' is ${label(it.status).toLowerCase()}: its steps can't be archived now`, 'conflict');
      it.steps.splice(i, 1);
      it.updatedAt = M.now();
      const r = M.archiveRow(st, { kind: 'step', by, reason, plan: it, rowId: M.archiveId('bs', it.id, st.id) });
      return { out: { archived: light(r, ARCHIVE_LIGHT), plan: row(it) }, put: [r] };
    }
    doc.items.splice(M.indexOf(doc, it.id), 1);
    const r = M.archiveRow(it, { kind: 'plan', by, reason });
    return { out: { archived: light(r, ARCHIVE_LIGHT), plan: null }, put: [r] };
  });
  ctx.emit('archive.changed', { id: out.archived.id, op: 'archived' });
  return { ...out, said: `Archived ${out.archived.title}${out.plan ? ` from ${out.plan.title}` : ''}. It never comes back by itself; say "unarchive" and its name to bring it back.` };
};

const archiveRestore: PluginRun = async (args, ctx) => {
  const found = await findArchived(ctx, str(args.id ?? args.words));
  // `to`: brought back and sent on in the same write (pending, or queued; an emergency send too)
  const to = str(args.to).toLowerCase();
  if (to && to !== 'pending' && to !== 'queued') throw refuse('an archived plan comes back as a plan, pending or queued');
  const out = await moved<Rec>(ctx, (doc) => {
    const it = M.fromArchive(found, who(args));
    if (doc.items.some((x) => x.id === it.id)) it.id = M.newId('p');
    doc.items.unshift(it);
    if (to) {
      M.send(doc, it.id, to, { emergency: args.emergency === true, by: who(args), why: 'sent from the archive' });
      if (to === 'queued') P.handOver(it, 'accept', pipeNow(doc));
    }
    return { out: full(it), remove: [String(found.id)] };
  });
  ctx.emit('archive.changed', { id: String(found.id), op: 'restored' });
  ctx.emit('plan.added', { id: out.id, title: out.title });
  if (to === 'queued') ctx.emit('build.queued', { id: out.id, title: out.title, lane: out.lane, emergency: !!out.emergency });
  return { plan: out, said: to ? `${out.title} is back and ${to === 'queued' ? 'queued' : 'pending'}.` : `${out.title} is back as a plan.` };
};

const archiveDelete: PluginRun = async (args, ctx) => {
  const found = await findArchived(ctx, str(args.id ?? args.words));
  const id = String(found.id);
  let mine = armed.get(ctx);
  if (!mine) armed.set(ctx, (mine = new Map()));
  const sure = args.confirm === true || (mine.get(id) ?? 0) > Date.now();
  if (!sure) {
    D.mustDrive(await read(ctx));
    mine.set(id, Date.now() + ARM_MS);
    return { deleted: null, confirm: true, row: light(found, ARCHIVE_LIGHT), said: `Delete ${String(found.title)} from the archive for good? It cannot be brought back. Say it again within ${ARM_MS / 1000} seconds to delete it.` };
  }
  mine.delete(id);
  D.mustDrive(await read(ctx));
  await answered(() => storeOf(ctx).move(null, [], [id]));
  ctx.emit('archive.changed', { id, op: 'deleted' });
  return { deleted: id, confirm: false, said: `${String(found.title)} is deleted from the archive for good.` };
};

/* ------------------------------------------------------------------ the app list */

const apps: PluginRun = async (_args, ctx) => {
  const doc = await read(ctx);
  const list = doc.apps.map((a: Rec) => A.appView(doc, a));
  return { apps: list, said: list.length ? `${list.length} app${s(list.length)}: ${list.map((a: Rec) => a.name).join(', ')}.` : 'The app list is empty.' };
};

const appAdd: PluginRun = async (args, ctx) => {
  const out = await change(ctx, (doc) => A.appView(doc, A.addApp(doc, args.name ?? titled(str(args.words)).replace(/\b[a-z]/g, (ch) => ch.toUpperCase()), { description: args.description, id: args.id, by: who(args) })));
  return { app: out, said: `${out.name} is in the app list.` };
};

const appEdit: PluginRun = async (args, ctx) => {
  let target = str(args.id ?? args.app);
  let patch: Rec = args.patch && typeof args.patch === 'object' ? (args.patch as Rec) : {};
  if (!target) { const [left, right] = splitTo(str(args.words)); target = left; if (right) patch = { name: right.replace(/\b[a-z]/g, (ch) => ch.toUpperCase()) }; }
  for (const k of ['name', 'description']) if (k in args && !(k in patch)) patch[k] = args[k];
  const out = await change(ctx, (doc) => A.appView(doc, A.editApp(doc, target, patch, who(args))));
  return { app: out, said: `Changed ${out.name}.` };
};

const appRemove: PluginRun = async (args, ctx) => {
  const out = await change<Rec>(ctx, (doc) => { const a = A.removeApp(doc, str(args.id ?? args.app ?? args.words)); return { ...a, plans: doc.items.filter((it) => it.app === a.id).length }; });
  return { removed: out, said: `${out.name} is off the app list.${out.plans ? ` ${out.plans} plan${s(out.plans)} still name${out.plans === 1 ? 's' : ''} it.` : ''} Say "add app ${out.name}" to put it back.` };
};

/* ------------------------------------------------------------------ the pipeline's side */

const rulesOf = (args: Args): P.BuildRule[] => (Array.isArray(args.rules) ? args.rules : []).filter((r): r is P.BuildRule => !!r && typeof r === 'object' && typeof (r as Rec).title === 'string')
  .map((r, i) => ({ id: str(r.id, 120) || `r${i + 1}`, n: i + 1, title: str(r.title, 300), text: str(r.text, 20_000), why: str(r.why, 2000), appliesTo: Array.isArray(r.appliesTo) ? r.appliesTo.map((x) => str(x, 40)) : [] }));

/** The rules a build reads: the ones for every build, and the ones for one of its scopes (no scopes named = every rule). */
const rulesFor = (rules: P.BuildRule[], it: M.Item): P.BuildRule[] => rules.filter((r) => !it.scopes?.length || !r.appliesTo?.length || r.appliesTo.includes('all') || r.appliesTo.some((x) => it.scopes.includes(x)));

const pipelineStatus: PluginRun = async (_args, ctx) => {
  const doc = await read(ctx);
  const pipe = pipeNow(doc);
  const live = M.control(doc);
  if (!D.drives(doc)) return { pipeline: pipe, driver: D.stamp(doc), paused: live.paused, active: live.active, queued: M.queue(doc).length, startable: 0, said: `${D.OFF_SAID} ${live.active} building, ${M.queue(doc).length} queued there.` };
  return { pipeline: pipe, driver: D.stamp(doc), paused: live.paused, active: live.active, queued: M.queue(doc).length, startable: live.startable, said: `${pipe.state === 'off' ? pipe.note : `${pipe.label} is ${pipe.state}${pipe.note ? `: ${pipe.note}` : ''}.`} ${live.active} building, ${M.queue(doc).length} queued${live.paused ? ', paused' : ''}.` };
};

const pipelineHello: PluginRun = async (args, ctx) => {
  if (!str(args.adapter ?? args.id)) throw refuse('a pipeline says who it is: { adapter, label, state, note }');
  const pipe = P.hello(args);
  const driver = await change(ctx, (doc) => { doc[PIPELINE_PART] = pipe; return D.stamp(doc); }, 'pipeline');
  return { pipeline: pipe, driver, said: `${pipe.label} is ${pipe.state}.` };
};

const pipelineNext: PluginRun = async (args, ctx) => {
  const doc = await read(ctx, true);
  const lane = M.laneName(args.lane);
  const limit = Math.max(1, Math.min(Math.trunc(Number(args.limit)) || 1, 20));
  const rules = rulesOf(args);
  if (!D.drives(doc)) return { lane, builds: [], control: brakeView(doc, lane), driver: D.stamp(doc), said: `Nothing may start here. ${D.OFF_SAID}` };
  // every step handed out carries what steps like it changed beyond their forecast before (`forecast`, forecast.ts;
  // PIPELINE.md §8): the splitter adds those files to its own forecast, so the next split of a similar step knows better
  const known = (it: M.Item, out: M.Item): M.Item => {
    const got = FC.learned(doc, it);
    return Object.keys(got).length ? { ...out, steps: (out.steps as Rec[]).map((st) => (got[st.id] ? { ...st, forecast: got[st.id] } : st)) } : out;
  };
  const builds = M.take(doc, lane, limit).map((it) => known(it, P.forPipeline(it, rulesFor(rules, it))));
  // queued: every queued build of the lane with its steps, so the pipeline works out their real files before one is taken
  const queued = args.queued ? M.queue(doc, lane).slice(0, 20).map((it) => known(it, P.forPipeline(it, []))) : undefined;
  return { lane, builds, ...(queued ? { queued } : {}), control: brakeView(doc, lane), driver: D.stamp(doc), said: builds.length ? `Next: ${builds.map((b) => b.title).join('; ')}.` : 'Nothing may start now.' };
};

const pipelineRunning: PluginRun = async (args, ctx) => {
  const doc = await read(ctx, true);
  const lane = M.laneName(args.lane);
  const rules = rulesOf(args);
  // nothing is handed to a pipeline while the old Build Studio drives: its builds are its own pipeline's to move
  if (!D.drives(doc)) return { lane, builds: [], control: brakeView(doc, lane), kills: [], driver: D.stamp(doc), said: `Nothing is handed to a pipeline here. ${D.OFF_SAID}` };
  // a test build that is over (built, unless it was sent to land) is no longer the pipeline's to move: listing it made the driver try to land it every pass and call the test lane stuck
  const builds = M.activeIn(doc, lane).map((it): Rec => ({ ...P.forPipeline(it, rulesFor(rules, it)), groups: M.parallelGroups(M.runSteps(it)) }));
  return { lane, builds, control: brakeView(doc, lane), kills: M.kills(doc), driver: D.stamp(doc), said: builds.length ? `In the pipeline: ${builds.map((b) => `${b.title} (${label(b.status).toLowerCase()})`).join('; ')}.` : 'Nothing is in the pipeline.' };
};

const pipelineGroups: PluginRun = async (args, ctx) => {
  const doc = await read(ctx);
  const it = M.find(doc, ref(args));
  const groups = M.parallelGroups(M.runSteps(it));
  return { id: it.id, title: it.title, groups, said: `${it.title} runs in ${groups.length} group${s(groups.length)}: ${groups.map((g, i) => `${i + 1} has ${g.length} step${s(g.length)}`).join(', ')}.` };
};

const pipelineSlots: PluginRun = async (args, ctx) => {
  const doc = await read(ctx, true);
  const target = ref(args);
  // every slot in use says where its step runs (VPS or RunPod, and the pod); a free one where the next step goes
  const side = (await runsOf(ctx).sw.get()).where;
  const slots = plain(P.slotsReport(doc, M.stepSlots(doc, target ? M.find(doc, target).id : ''), side));
  return { slots, said: `${slots.used} of ${slots.total} step slots in use${slots.used ? `: ${(slots.slots as Rec[]).filter((x) => !x.empty).map((x) => `${x.stepTitle} of ${x.title}`).join('; ')}` : ''}.` };
};

/* ------------------------------------------------------------------ where the steps really run (runs.ts) */

const runsBy = new WeakMap<PluginContext, Runs>();
const running = new Set<Runs>();

/**
 * The switch, the pool of build pods, the pods' runner, the dispatch, the slot limit and the measuring of this
 * plugin: made once, the first time anything asks. The screens read the same ones (`runsOf(ctx).sw`,
 * `runsOf(ctx).limiter`), so every place shows one switch and one number.
 */
export function runsOf(ctx: PluginContext): Runs {
  let r = runsBy.get(ctx);
  if (!r) {
    runsBy.set(ctx, (r = createRuns({
      ctx, store: storeOf(ctx),
      read: () => readKept(ctx),
      change: (fn) => change(ctx, fn, 'pipeline'),
    })));
  }
  return r;
}

/* ------------------------------------------------------------------ the RunPod check (switch.ts) */

/** The row the RunPod check is kept in, in its table on axHub (`store.checkTable()`). */
const CHECK_ROW = 'check';
const checksBy = new WeakMap<PluginContext, { check: RunpodCheck; sw: SlotsSwitchEngine }>();

/**
 * The RunPod check and the switch with it, made once per plugin on the pipeline's own parts: the RunPod app's door,
 * the pods' runner and what a build pod starts from (the same ones the pool uses), the image setting, and the switch
 * itself. Turning RunPod on goes through it everywhere (the screens, the commands, voice), so RunPod is on only once
 * one real step ran on a real pod.
 */
export function checkOf(ctx: PluginContext): { check: RunpodCheck; sw: SlotsSwitchEngine } {
  let c = checksBy.get(ctx);
  if (!c) {
    const r = runsOf(ctx);
    const table = () => storeOf(ctx).checkTable();
    const check = createRunpodCheck({
      store: { get: () => table().get(CHECK_ROW), put: (row: CheckRow) => table().put(CHECK_ROW, row) },
      door: () => r.door, runner: () => r.runner, spec: () => r.podSpec(), sw: () => r.sw,
      image: async () => str(await ctx.settings.get(IMAGE_SETTING).catch(() => ''), 400),
      notify: (n) => ctx.run('phone-connect.tell', { kind: n.kind, key: n.key, title: n.title, body: n.body }),
    });
    checksBy.set(ctx, (c = { check, sw: withCheck(r.sw, check) }));
  }
  return c;
}

/** What `pipeline.step` does, by its `do`. */
const STEP_DOES = ['slots', 'place', 'run', 'follow', 'stop', 'ended', 'list'] as const;

/**
 * The pipeline's one command for a step's run (host only; PIPELINE.md §9): how many steps may run at once and why
 * a step waits (`slots`), where a step would go (`place`), start it there (`run`), its state and log (`follow`),
 * end it (`stop`), the end of a step the host ran itself (`ended`), and every run (`list`).
 */
const pipelineStep: PluginRun = async (args, ctx) => {
  const what = str(args.do, 20).toLowerCase();
  const r = runsOf(ctx);
  const { check } = checkOf(ctx);
  // the key or the image changed with RunPod on: it is checked again (and the steps use the VPS until it passed)
  if (what === 'slots' || what === 'place' || what === 'run') await check.watch(await r.sw.state()).catch(() => undefined);
  const wants = what === 'slots' || what === 'run' ? await check.wantsKeys().catch(() => false) : false;
  // a step sent while the check waits brings its keys: the check gets a copy for its own one step, and the step
  // itself runs where the switch is (the VPS until the check passed)
  if (what === 'run' && wants && isObj(args.keys)) check.lend(args.keys, args.repo);
  const out = await answered(async () => {
    switch (what) {
      // the check waits for keys: the pipeline is told RunPod, so its next step comes with them (it still runs on the VPS)
      case 'slots': { const sl = await r.slots(); return wants ? { ...sl, switch: 'runpod', check: 'wants-keys', checkSaid: 'RunPod is checked first: the next step brings the keys for the check pod, and itself runs on the VPS.' } : sl; }
      case 'place': return r.place(args);
      case 'run': return r.run(args);
      case 'follow': return r.follow(args);
      case 'stop': return r.stop(args);
      case 'ended': return r.ended(args);
      case 'list': return r.list();
      default: throw refuse(`say what to do with the step: { do: ${STEP_DOES.join(' | ')} }`);
    }
  });
  return { do: what, driver: D.stamp(await readKept(ctx)), ...out };
};

/** The build pods: how many, how busy, what they cost, and each one with its steps. */
const pipelinePods: PluginRun = async (_args, ctx) => answered(() => runsOf(ctx).pods());

const pipelineWaits: PluginRun = async (args, ctx) => {
  const doc = await read(ctx);
  const it = M.find(doc, ref(args));
  const ids = Array.isArray(args.steps) ? args.steps.map((x) => str(x)) : M.dueSteps(it).filter((x) => (x.status || 'todo') === 'todo').map((x) => x.id as string);
  const waits = M.stepWaits(doc, it.id, ids, args.files && typeof args.files === 'object' ? (args.files as Record<string, unknown>) : null);
  return { id: it.id, steps: ids, waits, said: waits.length ? waits.map(M.waitsText).join('; ') : `No step of ${it.title} waits on another.` };
};

const pipelineKills: PluginRun = async (_args, ctx) => {
  const doc = await read(ctx);
  const list = D.drives(doc) ? M.kills(doc) : [];
  return { kills: list, driver: D.stamp(doc), said: list.length ? `${list.length} step${s(list.length)} to stop: ${list.map((k) => `${k.stepTitle} of ${k.title}`).join('; ')}.` : 'No step is asked to stop.' };
};

const pipelineReport: PluginRun = async (args, ctx) => {
  const report: Rec = args.report && typeof args.report === 'object' ? (args.report as Rec) : args;
  if (!str(report.id)) throw refuse('a report names its build: { id, status?, steps?, design?, pr?, ci?, fixPr?, merged?, note? }');
  const out = await change(ctx, (doc) => {
    D.mustBeNow(doc, report.epoch ?? args.epoch);
    const before = M.find(doc, report.id);
    const was = before.status;
    const listed: Record<string, string[]> = Object.fromEntries(M.runSteps(before).map((st) => [st.id, [...(st.files ?? [])]]));
    const it = M.pipelineReport(doc, report, str(args.by, 120) || 'pipeline');
    // what a step changed beyond the splitter's forecast is kept, so the next split of a similar step knows better
    for (const sr of (Array.isArray(report.steps) ? report.steps : []) as Rec[]) {
      const st = M.runSteps(it).find((x) => x.id === sr?.id);
      if (st && sr.status === 'done' && Array.isArray(sr.beyond) && sr.beyond.length) {
        FC.addMiss(doc, { title: st.title, app: it.app, listed: (listed[st.id] ?? []).filter((f) => !sr.beyond.includes(f)), beyond: sr.beyond, build: it.id, step: st.id });
      }
    }
    return { build: full(it), was };
  }, 'pipeline');
  if (out.was !== out.build.status) ctx.emit('build.status', { id: out.build.id, title: out.build.title, from: out.was, to: out.build.status });
  return { build: out.build, said: `${out.build.title} is ${label(out.build.status).toLowerCase()}.` };
};

const testLog: PluginRun = async (args, ctx) => {
  const list = await answered(() => storeOf(ctx).testLogList({ build: str(args.build), state: str(args.state), limit: Number(args.limit) || 50 }));
  return { ...list, said: list.total ? `${list.total} test run${s(list.total)}. The newest, ${String(list.rows[0]?.title ?? '')}, is ${String(list.rows[0]?.state ?? '')}.` : 'No test run yet.' };
};

const testLogRun: PluginRun = async (args, ctx) => {
  const id = str(args.id ?? args.run ?? args.words);
  if (!id) throw refuse('say which test run');
  const run = await answered(() => storeOf(ctx).testLogGet(id));
  if (!run) throw refuse(`no test run '${id}'`, 'not_found');
  return { run, said: `${String(run.title)}: ${String(run.state)}, ${Array.isArray(run.events) ? run.events.length : 0} events.` };
};

/* ------------------------------------------------------------------ who drives the builds (driver.ts, importer.ts) */

const ago = (minutes: number): string => (minutes < 1 ? 'just now' : `${minutes} minute${s(minutes)} ago`);

/** Who drives, in plain words, and what to say to change it. */
function driverSaid(doc: M.Doc): string {
  const v = D.view(doc);
  if (v.on) return `This Build Studio drives the builds${v.at ? `, since ${shortStamp(v.at)}` : ''}${v.by ? ` (switched by ${v.by})` : ''}. Say "hand the driver back" to give them back to the old one.`;
  const read = v.sync ? `It shows what the old one held ${ago(v.sync.minutesAgo)}: ${v.sync.plans} plan${s(v.sync.plans)} and build${s(v.sync.plans)}, ${v.sync.building} building, ${v.sync.queued} queued.` : 'The old one has not been read yet, so its plans are not here.';
  return `The old Build Studio drives the builds. This one is off: it shows them and changes nothing. ${read} ${v.canSwitch ? 'Say "switch the driver over" to drive from here.' : `Before the switch: ${v.blocked}`}`;
}

const driver: PluginRun = async (_args, ctx) => {
  const doc = await read(ctx);
  return { driver: D.view(doc), reads: [...I.READS], said: driverSaid(doc) };
};

/** Every archived row this Build Studio holds, without its item. */
async function archivedAll(st: BuildStudioStore): Promise<Row[]> {
  const out: Row[] = [];
  for (;;) {
    const page = await st.archiveList({ limit: 500, offset: out.length });
    out.push(...page.rows);
    if (!page.rows.length || out.length >= page.total) return out;
  }
}

/** One reading of the old Build Studio, written whole or not at all: the plans, the archived rows, the test runs. */
async function mirrored(ctx: PluginContext, imp: I.Imported, by: string): Promise<Rec> {
  const st = storeOf(ctx);
  const out = await answered(async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        const doc = M.openDoc(await st.load(), await st.knobs());
        const counts = I.mirror(doc, imp, { by }); // refused when this Build Studio drives
        // a reading by name that this Build Studio cannot make whole yet: nothing was changed, the answer says which plans to send
        if (counts.want?.length) return { ...counts, archived: 0, archiveRemoved: 0, testRuns: 0 };
        const gone = I.archiveGone(imp, imp.archiveIds ? await archivedAll(st) : []);
        A.normalizeApps(doc);
        M.closeDoc(doc);
        await st.move(doc, I.archiveRows(imp), gone, imp.testLog);
        return { ...counts, archived: imp.archive.length, archiveRemoved: gone.length, testRuns: imp.testLog.length };
      } catch (e) {
        if ((e as { code?: unknown } | null)?.code === 'conflict' && !(e instanceof M.Refused) && attempt === 0) continue;
        throw e;
      }
    }
  });
  // the brake's numbers are settings: set to what the old one has, each logged
  if (!imp.live || imp.more || out.want?.length || out.piece) return out;
  const now = await st.knobs();
  for (const [key, v] of Object.entries(imp.knobs)) if (now[key] !== v) await answered(() => st.setKnob(key, v, by, 'read from the old Build Studio'));
  return out;
}

const snapshotOf = (args: Args): unknown => args.snapshot ?? (['state', 'archive', 'archiveIds', 'testLog', 'piece'].some((k) => args[k] !== undefined) ? args : null);

const driverSync: PluginRun = async (args, ctx) => {
  const imp = I.read(snapshotOf(args));
  const got = await mirrored(ctx, imp, who(args));
  if (got.piece) return { read: got, said: `Piece ${got.piece.n} of ${got.piece.of} of a reading is kept. It is read when the last one is in.` };
  if (got.want?.length) return { read: got, said: `Nothing was changed: ${got.want.length} plan${s(got.want.length)} of the old Build Studio ${got.want.length === 1 ? 'is' : 'are'} not here as the old one has ${got.want.length === 1 ? 'it' : 'them'}. Send ${got.want.length === 1 ? 'it' : 'them'} first, then name every plan again.` };
  const doc = await read(ctx);
  if (imp.more) return { read: got, said: `Kept ${got.plans} plan${s(got.plans)} of the old Build Studio (${got.added} new, ${got.changed} changed). Nothing was changed there.` };
  const state = imp.live ? `${got.plans} plan${s(got.plans)} and build${s(got.plans)} (${got.added} new, ${got.changed} changed, ${got.removed} gone, ${got.building} building, ${got.queued} queued)` : '';
  const rest = [got.archived || got.archiveRemoved ? `${got.archived} archived row${s(got.archived)}${got.archiveRemoved ? `, ${got.archiveRemoved} no longer there removed` : ''}` : '', got.testRuns ? `${got.testRuns} test run${s(got.testRuns)}` : ''].filter(Boolean);
  return { read: got, driver: D.view(doc), said: `Read from the old Build Studio: ${[state, ...rest].filter(Boolean).join('; ') || 'nothing new'}. Nothing was changed there.` };
};

/** A switch asks first: the first ask says what would happen, the second within 30 seconds does it. */
function sure(ctx: PluginContext, key: string, args: Args): boolean {
  let mine = armed.get(ctx);
  if (!mine) armed.set(ctx, (mine = new Map()));
  if (args.confirm === true || (mine.get(key) ?? 0) > Date.now()) { mine.delete(key); return true; }
  mine.set(key, Date.now() + ARM_MS);
  return false;
}

const driverTake: PluginRun = async (args, ctx) => {
  const by = who(args);
  if (snapshotOf(args)) await mirrored(ctx, I.read(snapshotOf(args)), by); // read and switch in one go: nothing moves in between
  const before = await read(ctx);
  const problem = D.takeProblem(before);
  if (problem) throw refuse(problem, 'conflict');
  const going = before.items.filter((it) => M.IN_PIPELINE.has(it.status));
  if (!sure(ctx, 'driver.take', args)) {
    return { switched: false, confirm: true, driver: D.view(before), said: `Switch the driver over? From then on this Build Studio drives: ${going.length} build${s(going.length)} in progress carr${going.length === 1 ? 'ies' : 'y'} on from where ${going.length === 1 ? 'it is' : 'they are'}, ${M.queue(before).length} queued. The old pipeline must stay off. Say it again within ${ARM_MS / 1000} seconds to switch.` };
  }
  const out = await change(ctx, (doc) => { const d = D.take(doc, { by, why: str(args.why) }); return { driver: D.view(doc), epoch: d.epoch, building: doc.items.filter((it) => M.IN_PIPELINE.has(it.status)).map(row), queued: M.queue(doc).length }; }, 'driver');
  ctx.emit('driver.changed', { holder: 'new', epoch: out.epoch, by });
  return { switched: true, confirm: false, ...out, said: `This Build Studio drives the builds now. ${out.building.length} build${s(out.building.length)} in progress carr${out.building.length === 1 ? 'ies' : 'y'} on${out.building.length ? ` (${out.building.slice(0, 3).map((b: Rec) => `${b.title}, ${String(b.statusLabel).toLowerCase()}`).join('; ')})` : ''}, ${out.queued} queued. They start when a pipeline says hello here. Say "hand the driver back" to undo this.` };
};

const driverRelease: PluginRun = async (args, ctx) => {
  const by = who(args);
  const before = await read(ctx);
  const problem = D.releaseProblem(before);
  if (problem) throw refuse(problem, 'conflict');
  if (!sure(ctx, 'driver.release', args)) {
    const moved = (I.exportDoc(before, D.driverOf(before).at).changed as Rec[]).length;
    return { switched: false, confirm: true, driver: D.view(before), said: `Hand the driver back to the old Build Studio? This one stops driving and only shows the builds. ${moved} plan${s(moved)} and build${s(moved)} made or moved here ${moved === 1 ? 'is' : 'are'} listed for the old one. Say it again within ${ARM_MS / 1000} seconds to hand it back.` };
  }
  const out = await change(ctx, (doc) => { const exported = I.exportDoc(doc, D.driverOf(doc).at); const d = D.release(doc, { by, why: str(args.why) }); return { driver: D.view(doc), epoch: d.epoch, export: exported }; }, 'driver');
  ctx.emit('driver.changed', { holder: 'old', epoch: out.epoch, by });
  const moved = (out.export.changed as Rec[]).length;
  return { switched: true, confirm: false, ...out, said: `The old Build Studio drives the builds again. Nothing here was removed; it is shown, not changed. ${moved} plan${s(moved)} and build${s(moved)} made or moved here ${moved === 1 ? 'is' : 'are'} in the answer for the old one${moved ? ` (${(out.export.changed as Rec[]).slice(0, 3).map((x) => x.title).join('; ')})` : ''}. Say "switch the driver over" to take it again.` };
};

/**
 * What a hand-back carries to the old Build Studio, read only: which plans and builds were made or moved here since
 * this one took the driver, every plan's id in order, the brake and the app list. With `id`: that one plan as the old
 * one keeps it (no marks of a copy, nothing the screen adds). The carrier of the switch reads it before the driver is
 * handed back, so nothing made here is lost on the way.
 */
const driverExport: PluginRun = async (args, ctx) => {
  const doc = await read(ctx);
  const d = D.driverOf(doc);
  const since = d.holder === 'new' ? d.at : '';
  const exported = I.exportDoc(doc, since);
  const items = exported.state.items as Rec[];
  const id = str(args.id);
  if (id) {
    const item = items.find((it) => it.id === id);
    if (!item) throw refuse(`No plan or build "${id}" here.`, 'invalid');
    return { item, said: `${String(item.title)}, as the old Build Studio keeps it.` };
  }
  const changed = exported.changed as Rec[];
  const made = changed.filter((c) => c.change === 'added').length;
  return {
    holder: d.holder, since, order: items.map((it) => String(it.id)), changed, control: exported.state.control, laneControl: exported.state.laneControl, apps: exported.state.apps,
    said: changed.length
      ? `A hand-back carries ${changed.length} plan${s(changed.length)} and build${s(changed.length)} to the old Build Studio: ${made} made here, ${changed.length - made} moved here${changed.length ? ` (${changed.slice(0, 3).map((c) => String(c.title)).join('; ')})` : ''}.`
      : 'Nothing was made or moved here: a hand-back carries nothing to the old Build Studio.',
  };
};

const statuses: PluginRun = async () => ({
  statuses: CONTRACT.statuses, studio: CONTRACT.studio, pipeline: CONTRACT.pipeline, stepStatuses: CONTRACT.stepStatuses, priorities: CONTRACT.priorities,
  types: CONTRACT.types.list.map((t) => ({ id: t.id, label: t.label, help: t.help })), models: CONTRACT.models, lanes: CONTRACT.lanes.list,
  said: `A plan is planned, then pending or queued. Once the pipeline starts it: ${M.STATUSES.filter((x) => M.STATUS[x]!.by === 'pipeline').map((x) => label(x).toLowerCase()).join(', ')}.`,
});

const reload: PluginRun = async (_args, ctx) => {
  storeOf(ctx).forget();
  const doc = await read(ctx);
  return { plans: doc.items.length, said: `Read again from axHub: ${doc.items.length} plan${s(doc.items.length)} and build${s(doc.items.length)}.` };
};

/* ------------------------------------------------------------------ the Fix Library (fixes.ts) */

const fixLibrary: PluginRun = async (args, ctx) => {
  const doc = await read(ctx);
  const all = F.fixes(doc);
  const q = str(args.q ?? args.words, 200);
  const hits = F.searchFixes(doc, q, args.app);
  return {
    fixes: hits, total: all.length,
    said: !all.length ? 'The Fix Library is empty. Say "new fix" and what goes wrong to add one.'
      : q ? (hits.length ? `${hits.length} fix${hits.length === 1 ? '' : 'es'} for "${q}". The first is ${hits[0]!.title}${hits[0]!.fix ? `: ${hits[0]!.fix.split('\n')[0]}` : ''}.` : `No fix in the library holds "${q}".`)
        : `${all.length} fix${all.length === 1 ? '' : 'es'} in the library. The newest is ${all[0]!.title}.`,
  };
};

const fixShow: PluginRun = async (args, ctx) => {
  const f = F.findFix(await read(ctx), args.id ?? args.words);
  const words = [`# ${f.title}`, f.fails ? `What fails:\n${f.fails}` : '', f.fix ? `What fixes it:\n${f.fix}` : ''].filter(Boolean).join('\n\n');
  if (args.copy === true) return { fix: f, text: words, copy: words, said: `Copied ${f.title} as text.` };
  return { fix: f, said: `${f.title}.${f.fails ? ` It fails with: ${f.fails.split('\n')[0]}.` : ''}${f.fix ? ` The fix: ${f.fix.split('\n')[0]}.` : ' No fix is written yet.'}` };
};

const fixAdd: PluginRun = async (args, ctx) => {
  const out = await change(ctx, (doc) => F.addFix(doc, { title: args.title ?? titled(str(args.words, 200)), fails: args.fails, fix: args.fix, app: args.app, by: who(args) }), 'own');
  return { fix: out, said: `${out.title} is in the Fix Library.${out.fix ? '' : ' Write what fixes it next.'}` };
};

const fixEdit: PluginRun = async (args, ctx) => {
  let target = str(args.id ?? args.fix_id);
  let patch: Rec = args.patch && typeof args.patch === 'object' ? (args.patch as Rec) : {};
  if (!target && args.words !== undefined) { const [left, right] = splitTo(str(args.words)); target = left; if (right) patch = { title: titled(right) }; }
  for (const k of ['title', 'fails', 'fix', 'app']) if (k in args && !(k in patch)) patch[k] = args[k];
  const out = await change(ctx, (doc) => F.editFix(doc, target, patch, who(args)), 'own');
  return { fix: out, said: `Changed ${Object.keys(patch).join(', ') || 'nothing'} of ${out.title}.` };
};

const fixRemove: PluginRun = async (args, ctx) => {
  const out = await change(ctx, (doc) => F.removeFix(doc, args.id ?? args.words), 'own');
  return { removed: out, undo: { command: 'fix.undo', label: 'Undo' }, said: `Removed ${out.title} from the Fix Library. Say "undo the fix removal" to bring it back.` };
};

const fixUndo: PluginRun = async (_args, ctx) => {
  const out = await change(ctx, (doc) => F.undoFix(doc), 'own');
  return { fix: out, said: `${out.title} is back in the Fix Library.` };
};

/** The library as a fix run reads it (PIPELINE.md §7): the entries of the build's app first. */
const pipelineFixes: PluginRun = async (args, ctx) => {
  const doc = await read(ctx);
  const target = ref(args);
  const app = target ? M.find(doc, target).app : str(args.app);
  const all = F.fixes(doc);
  return { fixes: all, brief: F.fixesBrief(doc, app), said: all.length ? `${all.length} fix${all.length === 1 ? '' : 'es'} in the library.` : 'The Fix Library is empty.' };
};

/* ------------------------------------------------------------------ the screen (screen.ts) */

/**
 * The slot limit as the screens and `slots.limit` see it: the pipeline's own limiter (`runsOf(ctx).limiter`), so the
 * Orchestrator, Settings → Pipeline, the slots dialog and the voice answers show the number the steps really run by.
 * `now` is the limit a command's document carries (`runs.ts` → `limit`); none that can be used = the step slots set
 * by hand hold, and the screen says so.
 *
 * His own number is one setting with the RunPod app's Power tab: a change made here is written to the Power tab's
 * own row too, through its own commands (`runpod.power.own` / `runpod.power.automatic`), only when it changed, so a
 * Power tab that writes back through `slots.limit.set` never loops. The RunPod app not there: the limiter's row holds.
 */
function slotLimitOf(ctx: PluginContext) {
  const r = runsOf(ctx);
  const toPowerTab = async (out: { setting: M.SlotSetting; changed: boolean }) => {
    if (!out.changed) return;
    try {
      await ctx.run(out.setting.mode === 'own' ? 'runpod.power.own' : 'runpod.power.automatic', out.setting.mode === 'own' ? { value: out.setting.slots, by: 'build-studio' } : { by: 'build-studio' });
    } catch { /* the RunPod app is not there: the limiter's own row holds */ }
  };
  return {
    now: async () => {
      const l = await r.limit(true);
      if (!l) throw new M.Refused('The slot limit could not be worked out from the power just now (the VPS was not read), so the step slots set by hand hold.', 'not_available');
      return l;
    },
    setOwn: async (slots: unknown, by?: string) => { const out = await r.limiter.setOwn(slots, by); await toPowerTab(out); return out; },
    automatic: async (by?: string) => { const out = await r.limiter.automatic(by); await toPowerTab(out); return out; },
  };
}

// the screens read the pipeline's own switch and slot limit: one switch and one number in every place
const S = createScreen({ read, change, store: storeOf, driverSaid, slotsSwitch: (ctx) => checkOf(ctx).sw, slotLimit: slotLimitOf });

/**
 * `slots.which` as other plugins read it too: the screen's answer (`switch`, `said`) with the side new steps really go
 * to at its top (`side`: RunPod's when it is on, the VPS's while RunPod is down and the fallback is on). The RunPod
 * app's Power tab reads `side`, so it works the power out for the same side as the slot limit does.
 */
const slotsWhich: PluginRun = async (args, ctx) => {
  const out = await S.commands['slots.which']!(args, ctx) as Rec;
  const st = out.switch as Rec | undefined;
  return { ...out, side: st?.usingVps ? 'vps' : st?.where ?? 'vps' };
};

const own: Record<string, PluginRun> = {
  open, plans, plan, 'plan.text': planTextOf, 'plan.add': planAdd, 'plan.edit': planEdit, 'plan.type': setField('type'), 'plan.app': setField('app'), 'plan.priority': setField('priority'),
  'plan.remove': planRemove, 'plan.duplicate': planDuplicate, 'plan.move': planMove, undo, 'by-app': byApp,
  'step.add': stepAdd, 'step.edit': stepEdit, 'step.remove': stepRemove, 'step.move': stepMove, 'step.done': stepDone,
  'sub-step.add': subStepAdd, 'sub-step.edit': subStepEdit, 'sub-step.move': subStepMove, 'sub-step.remove': subStepRemove, 'sub-step.undo': subStepUndo,
  queue: sendTo('queued'), pend: sendTo('pending'), emergency: sendTo('queued', { emergency: true }), 'test-lane': sendTo('queued', { lane: 'test' }), recall,
  orchestrator, 'queue.show': queueShow, 'queue.move': queueMove,
  pause: setPaused(true, 'live'), resume: setPaused(false, 'live'), 'test-lane.pause': setPaused(true, 'test'), 'test-lane.resume': setPaused(false, 'test'), brake,
  'builds-at-once': setKnob('buildsAtOnce', (n) => `Builds at once is ${n}. A running build is never stopped by this.`),
  'step-slots': setKnob('stepSlots', (n) => `Step slots: ${n}. A running step is never stopped by this.`),
  'queue-limit': setKnob('queueLimit', (n) => `The queue limit is ${n}.`),
  'step-cap': setKnob('stepMinutes', (n) => `A step is asked about after ${n} minutes. It is never stopped just for running long.`),
  'loop-check': loopCheck, 'step.kill': stepKill, 'step.keep': stepKeep, 'time-check': timeCheck, models, 'model.set': modelSet,
  archive, 'archive.show': archiveShow, 'archive.add': archiveAdd, 'archive.restore': archiveRestore, 'archive.delete': archiveDelete,
  apps, 'app.add': appAdd, 'app.edit': appEdit, 'app.remove': appRemove,
  'pipeline.status': pipelineStatus, 'pipeline.hello': pipelineHello, 'pipeline.next': pipelineNext, 'pipeline.running': pipelineRunning, 'pipeline.groups': pipelineGroups,
  'pipeline.slots': pipelineSlots, 'pipeline.waits': pipelineWaits, 'pipeline.kills': pipelineKills, 'pipeline.report': pipelineReport,
  'pipeline.step': pipelineStep, 'pipeline.pods': pipelinePods,
  'test-log': testLog, 'test-log.run': testLogRun, statuses, reload,
  driver, 'driver.sync': driverSync, 'driver.take': driverTake, 'driver.release': driverRelease, 'driver.export': driverExport,
  'fix-library': fixLibrary, 'fix.show': fixShow, 'fix.add': fixAdd, 'fix.edit': fixEdit, 'fix.remove': fixRemove, 'fix.undo': fixUndo, 'pipeline.fixes': pipelineFixes,
  ...S.commands,
  'slots.which': slotsWhich,
};

/**
 * Every command, with what it does to the screen once it ran (`screen.ts` → `after`): a person's command shows what
 * it is about, a dialog whose press went through closes. What a command answers is never changed by it.
 */
export const commands: PluginModule['commands'] = Object.fromEntries(Object.entries(own).map(([id, run]): [string, PluginRun] => [id, async (args, ctx) => {
  const out = await run(args, ctx);
  try { if (out && typeof out === 'object') S.after(ctx, id, args, out as Rec); } catch { /* the screen's own trouble: the command stands */ }
  return out;
}]));

/**
 * The clocks: once a minute, steps over their time cap are asked about and a step stuck in a loop is stopped; and the
 * steps that were running before the console restarted are carried on with (a step on a build pod is picked up where
 * it is), with the pool of build pods looked at from then on.
 */
export function start(ctx: PluginContext): void {
  const t = setInterval(() => { tick(ctx).catch(() => undefined); }, TICK_MS);
  (t as { unref?: () => void }).unref?.();
  clocks.add(t);
  const r = runsOf(ctx);
  running.add(r);
  r.start();
}

export function stop(): void {
  for (const t of clocks) clearInterval(t);
  clocks.clear();
  // steps on build pods go on where they are; the next start carries on with them
  for (const r of running) { try { r.halt(); } catch { /* already stopped */ } }
  running.clear();
}
