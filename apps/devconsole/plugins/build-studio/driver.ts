/**
 * Who drives the builds (build-studio-driver@1): the old Build Studio, or this one. Never both.
 *
 * Builds were running in the old console while this plugin was made. So this one starts with its driver **off**: it
 * holds a copy of what the old Build Studio holds (`importer.ts`), shows it, and changes nothing. One switch, flipped
 * by a person, hands the driver over; the same switch hands it back.
 *
 * The lock is one part of the store document (`driver`), read and written in the same write as the change it guards,
 * so there is no moment between "who drives?" and the change:
 *
 *   holder   `old` (the default: nothing saved = the old one drives) or `new`
 *   epoch    goes up by one with every hand-over. A pipeline is told the epoch with everything it takes and may send
 *            it back with what it reports; a report carrying an older one is refused, so a pipeline that was started
 *            before a hand-over can never move a build after it
 *
 * While the old one drives, here: nothing is handed to a pipeline, no report is taken, the clock stops no step and no
 * person changes a plan (they are changed in the old console, and read from it).
 *
 * The driver only moves while the side giving it up has its pipeline off, and never while a build is landing:
 *
 *   take      the last reading of the old Build Studio is fresh and says its pipeline is off
 *   release   no pipeline has said hello here in the last 10 minutes (or it said it is off)
 *
 * Running a step goes through here too (`runStep`): only while this one drives, through `dispatch.ts` (where the step
 * runs, and running it there), and where it runs (RunPod or VPS) is written on the step before anything starts, so
 * each slot can show it (`placeOf`, `slotsWithPlace`). What the step really uses (CPU, memory, time) is measured from
 * the moment it is placed until it ends (`measure.ts`), and one row is written for it: done, failed or stopped.
 * Measuring never fails or slows a step: it throws nothing, and nobody waits for its row.
 *
 * How many steps run at once follows the slot limit worked out from the power (`slotlimit.ts`, handed in as
 * `slots`): a step takes a slot before anything starts and gives it back when it ends, however it ends. With every
 * slot taken the step is not started: it is back in line with the reason, and it starts once a slot is free. A limit
 * that came down (a pod was lost, his own number) ends no step that runs.
 *
 * Pure: no I/O of its own (`runStep` is handed the dispatch, the way to write, the measuring and the slot limit).
 */
import { HELLO_MAX_MS, status as pipelineStatus } from './pipeline';
import { Refused, find, findStep, now, runSteps, type Doc, type Item, type Rec, type Step } from './model';
import type { Measure, MeasureRun } from './measure';
import { WHERES, WHERE_SAID, waitingOutcome, type Dispatch, type Placed, type RunOptions, type StepJob, type StepOutcome, type Where } from './dispatch';
import type { SlotLimiter } from './slotlimit';

export const DRIVER_SCHEMA = 'build-studio-driver@1';
/** The part of the store document the lock is kept in. */
export const DRIVER_PART = 'driver';
export const HOLDERS = Object.freeze(['old', 'new'] as const);
export type Holder = (typeof HOLDERS)[number];
/** A reading of the old Build Studio older than this is not proof of anything: read it again before the switch. */
export const SYNC_FRESH_MS = 2 * 60 * 1000;
export const DRIVER_LOG_MAX = 50;
/** What a refusal for the driver's sake carries as its reason. */
export const DRIVER_OFF = 'driver_off';
export const DRIVER_MOVED = 'driver_moved';

export const NAMES: Record<Holder, string> = Object.freeze({ old: 'The old Build Studio', new: 'This Build Studio' });

/** What the last reading of the old Build Studio was. */
export interface SyncInfo { at: string; by: string; plans: number; building: number; queued: number; pipeline: { id: string; label: string; state: string } }
export interface Driver { $axf: string; holder: Holder; epoch: number; at: string; by: string; why: string; sync: SyncInfo | null; log: Rec[] }

const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const t = (v: unknown, cap: number): string => (typeof v === 'string' ? v : '').slice(0, cap);

/** The lock as it is now. Nothing saved, or anything that is not a lock, reads as: the old one drives. */
export function driverOf(doc: Doc): Driver {
  const d: Rec = isObj(doc[DRIVER_PART]) ? doc[DRIVER_PART] : {};
  const s: Rec | null = isObj(d.sync) ? d.sync : null;
  const p: Rec = s && isObj(s.pipeline) ? s.pipeline : {};
  return {
    $axf: DRIVER_SCHEMA, holder: d.holder === 'new' ? 'new' : 'old', epoch: Number.isInteger(d.epoch) && d.epoch > 0 ? d.epoch : 0,
    at: t(d.at, 40), by: t(d.by, 120), why: t(d.why, 400),
    sync: s && typeof s.at === 'string' ? { at: s.at, by: t(s.by, 120), plans: Number(s.plans) || 0, building: Number(s.building) || 0, queued: Number(s.queued) || 0, pipeline: { id: t(p.id, 60), label: t(p.label, 80), state: t(p.state, 30) || 'unknown' } } : null,
    log: (Array.isArray(d.log) ? d.log : []).filter(isObj).slice(-DRIVER_LOG_MAX),
  };
}

/** True when this Build Studio drives. */
export const drives = (doc: Doc): boolean => driverOf(doc).holder === 'new';

/** What a pipeline is told with everything it takes. */
export const stamp = (doc: Doc): { on: boolean; holder: Holder; epoch: number } => { const d = driverOf(doc); return { on: d.holder === 'new', holder: d.holder, epoch: d.epoch }; };

export const OFF_SAID = 'The old Build Studio is driving the builds. Here they are shown, not changed.';

/**
 * Refuse a change while the old one drives. `who` is whose change it is: a person's (a plan, the queue, the brake) or
 * the pipeline's (hello, a report, the clock's pass).
 */
export function mustDrive(doc: Doc, who: 'person' | 'pipeline' = 'person'): void {
  if (drives(doc)) return;
  throw new Refused(who === 'pipeline'
    ? 'The old Build Studio is driving the builds: no pipeline may take or move a build here until the driver is switched over.'
    : 'The old Build Studio is driving the builds, so plans and builds are changed there. To change them here, say "switch the driver over".', DRIVER_OFF);
}

/** Refuse what carries the epoch of an earlier hand-over. Nothing carried = nothing to check. */
export function mustBeNow(doc: Doc, epoch: unknown): void {
  if (epoch === undefined || epoch === null || epoch === '') return;
  const d = driverOf(doc);
  if (Number(epoch) !== d.epoch) throw new Refused(`The driver was handed over since this pipeline started (it has ${String(epoch)}, now ${d.epoch}): ask what is running again before moving a build.`, DRIVER_MOVED);
}

const landing = (doc: Doc): Item | undefined => doc.items.find((it) => it.status === 'landing');

function moved(doc: Doc, d: Driver, to: Holder, o: { by?: string; why?: string; at?: string }): Driver {
  const at = o.at || now();
  const next: Driver = { ...d, holder: to, epoch: d.epoch + 1, at, by: t(o.by, 120), why: t(o.why, 400) };
  next.log = [...d.log, { to, epoch: next.epoch, at, by: next.by, why: next.why }].slice(-DRIVER_LOG_MAX);
  doc[DRIVER_PART] = next;
  delete doc.pipeline; // whoever drove said hello to the other side's rules: the next one says hello again
  return next;
}

/** What stands in the way of taking the driver now ('' = nothing). */
export function takeProblem(doc: Doc, atMs = Date.now()): string {
  const d = driverOf(doc);
  if (d.holder === 'new') return 'This Build Studio already drives the builds.';
  if (!d.sync) return 'The old Build Studio has not been read yet, so its plans and builds are not here. Read it first (the hand-over relay: "relay.ts take"), then switch.';
  const age = atMs - Date.parse(d.sync.at);
  if (!(age <= SYNC_FRESH_MS)) return `The old Build Studio was last read ${Math.max(1, Math.round(age / 60000))} minutes ago, and it may have moved since. Read it again (the hand-over relay), then switch.`;
  if (d.sync.pipeline.state !== 'off') return `The old pipeline is still on (${d.sync.pipeline.label || d.sync.pipeline.id || 'its pipeline'}: ${d.sync.pipeline.state}). Two pipelines may never drive at once: switch it off in the old console, then switch the driver over.`;
  const l = landing(doc);
  if (l) return `'${l.title}' is landing on main. Wait until it has landed, then switch.`;
  return '';
}

/** Hand the driver to this Build Studio. Every build keeps its status, its steps and what the pipeline reported. */
export function take(doc: Doc, o: { by?: string; why?: string; at?: string } = {}): Driver {
  const problem = takeProblem(doc, o.at ? Date.parse(o.at) : Date.now());
  if (problem) throw new Refused(problem, 'conflict');
  return moved(doc, driverOf(doc), 'new', o);
}

/** What stands in the way of handing the driver back now ('' = nothing). */
export function releaseProblem(doc: Doc, atMs = Date.now()): string {
  const d = driverOf(doc);
  if (d.holder === 'old') return 'The old Build Studio already drives the builds.';
  const pipe = pipelineStatus(doc.pipeline, atMs);
  if (pipe.state !== 'off') return `The pipeline here is still on (${pipe.label}: ${pipe.state}). Two pipelines may never drive at once: stop it (it says hello with state "off", or is quiet for ${HELLO_MAX_MS / 60000} minutes), then hand the driver back.`;
  const l = landing(doc);
  if (l) return `'${l.title}' is landing on main. Wait until it has landed, then hand the driver back.`;
  return '';
}

/** Hand the driver back to the old Build Studio. Nothing here is removed; from now on it is shown, not changed. */
export function release(doc: Doc, o: { by?: string; why?: string; at?: string } = {}): Driver {
  const problem = releaseProblem(doc, o.at ? Date.parse(o.at) : Date.now());
  if (problem) throw new Refused(problem, 'conflict');
  return moved(doc, driverOf(doc), 'old', o);
}

/** The lock as it is shown: who drives, since when, the last reading of the old one, and what a switch would meet. */
export function view(doc: Doc, atMs = Date.now()): Rec {
  const d = driverOf(doc);
  const on = d.holder === 'new';
  const problem = on ? releaseProblem(doc, atMs) : takeProblem(doc, atMs);
  return {
    holder: d.holder, on, name: NAMES[d.holder], status: on ? 'On' : 'Off', epoch: d.epoch, at: d.at, by: d.by, why: d.why,
    sync: d.sync ? { ...d.sync, minutesAgo: Math.max(0, Math.round((atMs - Date.parse(d.sync.at)) / 60000)) } : null,
    canSwitch: !problem, blocked: problem, switchTo: on ? 'old' : 'new', log: [...d.log].reverse(),
  };
}

/* ------------------------------------------------------------------ running a step: where, and the record of it */

/** Where a step runs (or last ran), as it is kept on the step (`place`) and shown on its slot. */
export interface StepPlace { where: Where; said: string; pod: string; podName: string; at: string }

/** Where a step runs, read from the step. Nothing kept (a step from before this, or one that never ran) = null. */
export function placeOf(st: Step | null | undefined): StepPlace | null {
  const p: unknown = st?.place;
  if (!isObj(p) || !(WHERES as readonly string[]).includes(p.where)) return null;
  const where = p.where as Where;
  return { where, said: WHERE_SAID[where], pod: t(p.pod, 80), podName: t(p.podName, 120), at: t(p.at, 40) };
}

/**
 * Write on a step where it runs. Refused while the old one drives, or for a pipeline from before a hand-over
 * (`epoch`): a step is never started from here then.
 */
export function placeStep(doc: Doc, build: unknown, step: unknown, p: { where: Where; pod?: string; podName?: string }, o: { epoch?: unknown; at?: string } = {}): StepPlace {
  mustDrive(doc, 'pipeline');
  mustBeNow(doc, o.epoch);
  if (!(WHERES as readonly string[]).includes(p?.where)) throw new Refused(`a step runs on one of: ${WHERES.map((w) => WHERE_SAID[w]).join(', ')}`, 'invalid');
  const it = find(doc, build);
  const [, st] = findStep(it, step, runSteps(it));
  const place: StepPlace = { where: p.where, said: WHERE_SAID[p.where], pod: p.where === 'runpod' ? t(p.pod, 80) : '', podName: p.where === 'runpod' ? t(p.podName, 120) : '', at: o.at || now() };
  st.place = place;
  return place;
}

/** The step slots (`model.stepSlots`) with where each running step runs: `where`, `whereSaid`, `pod` on its row. */
export function slotsWithPlace(doc: Doc, slots: Rec): Rec {
  const rows: Rec[] = Array.isArray(slots?.slots) ? slots.slots : [];
  return {
    ...slots,
    slots: rows.map((row) => {
      if (row.empty) return row;
      const it = doc.items.find((x) => x.id === row.id);
      const p = it ? placeOf(runSteps(it).find((s) => s.id === row.step)) : null;
      // a step started before places were kept ran where every step ran: the VPS
      return { ...row, where: p?.where ?? 'vps', whereSaid: p?.said ?? WHERE_SAID.vps, pod: p?.podName || p?.pod || '' };
    }),
  };
}

/** What the pipeline reports for a step when its run is over: done only when it is; a step that is back in line is to do again. */
export function stepReport(step: string, out: StepOutcome): Rec {
  const on = out.podName ? `${out.said} (${out.podName})` : out.said;
  if (out.state === 'done') return { id: step, status: 'done', result: `Done on ${on}${out.commit ? `: branch ${out.branch} at ${out.commit.slice(0, 12)}` : ''}.` };
  if (out.state === 'back' || out.state === 'stopped') return { id: step, status: 'todo', result: out.why || (out.state === 'back' ? 'The step is back in line.' : 'The step was stopped.') };
  return { id: step, status: 'failed', result: out.why || `The step failed on ${on}.`, error: out.why || out.state };
}

/** What `runStep` is handed: the dispatch, the way a change is written (on the rows, checked there), and the measuring. */
export interface RunIo {
  dispatch: Dispatch;
  change<T>(fn: (doc: Doc) => T): Promise<T>;
  /** measures what the step uses and writes its row (`createMeasure`); not given = nothing is measured */
  measure?: Pick<Measure, 'start'>;
  /** the slot limit worked out from the power (`createSlotLimit`); not given = only the model's step slots hold */
  slots?: Pick<SlotLimiter, 'take' | 'release'>;
}

/**
 * Run one step through the dispatch. Only while this Build Studio drives (and for the pipeline of this hand-over):
 * else it is refused and nothing starts. Where it runs is written on the step first; the answer is the run's result
 * with what to report for the step.
 *
 * Measuring starts when the step is placed and ends with it, however it ends (a run that throws is measured as
 * failed). An error in measuring is the measuring's own to note: the step goes on and its result is the same.
 *
 * With a slot limit handed in, the step takes a slot first. Every slot taken = nothing is started, placed or
 * measured: the answer is `back` (in line again, to do) with the limit's reason. The slot is given back when the run
 * is over, also when it throws or its pod was lost.
 */
export async function runStep(io: RunIo, job: StepJob & { build: string; step: string }, o: { epoch?: unknown; onLog?: RunOptions['onLog'] } = {}): Promise<StepOutcome & { report: Rec }> {
  let measuring: MeasureRun | null = null;
  const endMeasuring = (out: StepOutcome | null) => { try { measuring?.end(out ?? { state: 'failed' }); } catch { /* measuring never fails a step */ } measuring = null; };
  if (io.slots) {
    const seat = await io.slots.take(job.id);
    if (!seat.ok) {
      const waits = waitingOutcome(job, seat.on, seat.why);
      return { ...waits, report: stepReport(job.step, waits) };
    }
  }
  let out: StepOutcome;
  try {
    out = await io.dispatch.run(job, {
      onPlaced: async (p: Placed) => {
        await io.change((doc) => placeStep(doc, job.build, job.step, p, { epoch: o.epoch }));
        try { measuring = io.measure?.start(job, p) ?? null; } catch { measuring = null; }
      },
      ...(o.onLog ? { onLog: o.onLog } : {}),
    });
  } catch (e) {
    endMeasuring(null);
    io.slots?.release(job.id);
    throw e;
  }
  io.slots?.release(job.id);
  endMeasuring(out);
  return { ...out, report: stepReport(job.step, out) };
}
