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
 * Pure: no I/O.
 */
import { HELLO_MAX_MS, status as pipelineStatus } from './pipeline';
import { Refused, now, type Doc, type Item, type Rec } from './model';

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
