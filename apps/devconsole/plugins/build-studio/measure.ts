/**
 * What a build step really uses: CPU, memory and time, measured while it runs (build-studio-measure@1).
 *
 *   const measure = createMeasure({ write });                 // `write` keeps one row (Postgres, through the shell)
 *   const run = measure.start(job, placed);                   // when the step starts, wherever it runs
 *   run.end(outcome);                                         // when it ends: the sampler stops now, one row is written
 *   await measure.idle();                                     // (tests) every row asked for is written or noted
 *
 * On the VPS the step leads a process group of its own and every process of it carries `AXF_STEP_RUN=<id>`
 * (`dispatch.ts`). The sampler looks at that group and that marker every `SAMPLE_MS`:
 *
 *   CPU      the CPU seconds the step's processes have used, with the ones of children that ended and were waited
 *            for; the most ever seen is the total, and the biggest rise between two looks is the most cores at once
 *   memory   the memory its live processes hold (resident), added up; the most ever seen
 *   time     from start to end, by the clock
 *
 * On a pod nothing can be sampled from here: the numbers are the ones the pod's runner reports (`usage` on the
 * step's result), and when it gives none the measurement is marked `timeOnly` (the time is still measured here).
 * A step on the VPS that no look ever caught (it ended first, this machine has no /proc, or the host started it
 * where the console cannot see its processes) takes the numbers the host reports with its end (`usage` on the
 * step's result, the same shape), and is time only when there are none.
 *
 * One row per run of a step that ended: done, failed, stopped or timed out. A step that goes back in line (its pod
 * died) never ran to an end and writes none. The row says the step's model, where it ran and the size of the machine.
 *
 * Measuring never fails or slows a step: nothing here throws, every error is a line for `note`, the row is written
 * after the step's result is handed back (nobody waits for it), and a look that goes wrong three times in a row ends
 * the sampler. The sampler is a timer in this process, not a process: it is ended with the step and leaves nothing.
 *
 * Nothing is kept here: no file, no table, no browser storage. The row goes where `write` puts it. The rows are the
 * RunPod plugin's (its Power tab works out the slot limit from them), so `write` is handed in by whoever wires the
 * two through the shell; nothing is imported from that plugin.
 */
import { VPS_MARK, nodeProc, stepKey, type EndState, type Placed, type StepJob } from './dispatch';

/* eslint-disable @typescript-eslint/no-explicit-any */

export const MEASURE_SCHEMA = 'build-studio-measure@1';
/** How often a running step is looked at. */
export const SAMPLE_MS = 5_000;
/** The first look, soon after the start, so a short step is caught at least once. */
export const FIRST_SAMPLE_MS = 500;
/** This many looks in a row that go wrong end the sampler (the step goes on; what was measured so far is kept). */
export const SAMPLE_ERRORS_MAX = 3;

const GB = 1024 ** 3;

/** The size of the machine a step ran on. */
export interface Machine { cores: number; memGb: number; gpu?: boolean }

/** One process of a step at one look. */
export interface Proc {
  pid: number;
  /** CPU seconds it has used so far, with its ended children's */
  cpuSeconds: number;
  /** the memory it holds now, in bytes (0 for one that ended and is not yet collected) */
  memBytes: number;
}

/** What measuring needs of the machine. The tests hand in made-up answers. */
export interface MeasureSys {
  /** a look at a step's processes: the ones in its group or carrying its marker, born since `sinceMs` */
  watch(mark: string, sinceMs: number): () => Promise<Proc[]>;
  /** the size of this machine (the VPS) */
  machine(): Machine | null;
}

/** One measured run of one step, as it is written. */
export interface StepUse {
  $axf: string;
  build: string;
  step: string;
  /** which try of the step this was, when the job says */
  attempt?: number;
  where: 'vps' | 'pod';
  pod?: string;
  /** the step's model */
  model: string;
  /** the size of the machine it ran on, when known */
  machine: Machine | null;
  /** cores used on average; 0 when `timeOnly` */
  cpuCores: number;
  /** the most cores used at once; 0 when `timeOnly` */
  cpuPeak: number;
  /** the most memory held at once, in GB; 0 when `timeOnly` */
  memGb: number;
  seconds: number;
  gpu: boolean;
  /** true when only the time was measured */
  timeOnly: boolean;
  /** how the run ended */
  ended: Exclude<EndState, 'back'>;
  /** how many looks the numbers are from (0 on a pod) */
  samples: number;
  at: string;
}

/** How a run ended, as much of it as measuring reads. `usage` is what a pod's runner reported, when it did. */
export interface Ended { state: EndState | string; usage?: unknown }

export interface MeasureRun {
  /** The step ended: the sampler stops now and the row is written behind. Never throws; a second call does nothing. */
  end(out: Ended | null | undefined): void;
}

export interface Measure {
  /** Start measuring a step that is about to run. Never throws. */
  start(job: StepJob & { build: string; step: string }, placed: Placed): MeasureRun;
  /** The steps with a sampler running now. */
  sampling(): string[];
  /** Resolves when every row asked for so far is written or noted. */
  idle(): Promise<void>;
}

export interface MeasureOptions {
  /** keeps one row; a throw or a refusal is noted and nothing more */
  write: (use: StepUse) => Promise<unknown> | unknown;
  /** a line for the pipeline's log when measuring went wrong */
  note?: (line: string) => void;
  sys?: MeasureSys;
  /** the size of the pod a step ran on, when the runner does not say */
  machineOf?: (placed: Placed) => Machine | null | undefined;
  sampleMs?: number;
  firstMs?: number;
  now?: () => number;
  timers?: { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };
}

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const r3 = (n: number): number => Math.round(n * 1000) / 1000;

/** A machine's size from what was handed in, or null when it names no cores or no memory. Pure. */
export function machineOf(v: unknown): Machine | null {
  if (!isObj(v)) return null;
  const cores = num(v.cores ?? v.vcpu ?? v.cpus);
  const memGb = num(v.memGb ?? v.memoryGb);
  if (!cores || !memGb) return null;
  return { cores: r3(cores), memGb: r3(memGb), ...(v.gpu === true || num(v.gpus) > 0 ? { gpu: true } : {}) };
}

/** What a pod's runner reported, as numbers, or null when it gave none (the measurement is then time only). Pure. */
export function usageOfRunner(v: unknown): { cpuCores: number; cpuPeak: number; memGb: number; seconds: number; gpu: boolean; machine: Machine | null } | null {
  if (!isObj(v)) return null;
  const cpuCores = num(v.cpuCores);
  const memGb = num(v.memGb) || num(v.memBytes) / GB;
  if (!cpuCores || !memGb) return null;
  return { cpuCores: r3(cpuCores), cpuPeak: r3(Math.max(cpuCores, num(v.cpuPeak))), memGb: r3(memGb), seconds: r3(num(v.seconds)), gpu: v.gpu === true, machine: machineOf(v.machine) };
}

/** The looks at one step, summed up. Pure. */
export interface Tally { add(procs: readonly Proc[], atMs: number): void; readonly samples: number; sum(seconds: number): { cpuCores: number; cpuPeak: number; memGb: number } }
export function createTally(): Tally {
  let samples = 0; let cpuMax = 0; let memMax = 0; let peak = 0;
  let last: { cpu: number; at: number } | null = null;
  return {
    add(procs, atMs) {
      let cpu = 0; let mem = 0;
      for (const p of procs) { cpu += num(p.cpuSeconds); mem += num(p.memBytes); }
      samples++;
      if (last && atMs > last.at && cpu > last.cpu) peak = Math.max(peak, (cpu - last.cpu) / ((atMs - last.at) / 1000));
      last = { cpu, at: atMs };
      cpuMax = Math.max(cpuMax, cpu); memMax = Math.max(memMax, mem);
    },
    get samples() { return samples; },
    sum(seconds) {
      const avg = seconds > 0 ? cpuMax / seconds : 0;
      return { cpuCores: r3(avg), cpuPeak: r3(Math.max(avg, peak)), memGb: r3(memMax / GB) };
    },
  };
}

/* ------------------------------------------------------------------ this machine: /proc */

const HZ = 100;          // clock ticks a second, as /proc counts CPU time on Linux
const PAGE = 4096;
/** Every this many looks, every process is read again, old ones too. */
const FULL_EVERY = 12;

/** This machine's size from /proc/cpuinfo and /proc/meminfo (as the host's own CPU count and total memory say). Pure. */
export function machineOfProc(cpuinfo: string, meminfo: string): Machine | null {
  const cores = (String(cpuinfo).match(/^processor\s*:/gm) ?? []).length;
  const kb = Number(String(meminfo).match(/^MemTotal:\s*(\d+)\s*kB/m)?.[1] ?? 0);
  return machineOf({ cores, memGb: (kb * 1024) / GB });
}

/** The real machine. Reads /proc only (through dispatch.ts's reader); starts no process. */
export async function nodeMeasureSys(): Promise<MeasureSys> {
  const fsp = await nodeProc();
  const size = machineOfProc(await fsp.readFile('/proc/cpuinfo').catch(() => ''), await fsp.readFile('/proc/meminfo').catch(() => ''));
  let bootMs = 0;
  return {
    machine: () => size,
    watch: (mark, sinceMs) => {
      const needle = `${VPS_MARK}=${mark}`;
      // a process is asked for its marker only while it is new: one born before the step is never the step's
      let seen = new Map<string, { ours: boolean; looks: number }>();
      // and one seen to be older than the step is not read again, but for every `FULL_EVERY`th look (its number may
      // have gone to a new process), so a look reads little more than the processes born during the step
      let older = new Set<string>();
      let count = 0;
      return async () => {
        const full = count++ % FULL_EVERY === 0;
        if (full) older = new Set();
        if (!bootMs) bootMs = Date.now() - parseFloat(await fsp.readFile('/proc/uptime')) * 1000;
        const names: string[] = await fsp.readdir('/proc');
        const rows: Array<{ pid: number; group: number; ours: boolean; cpu: number; mem: number }> = [];
        const next = new Map<string, { ours: boolean; looks: number }>();
        for (const n of names) {
          if (!/^\d+$/.test(n) || older.has(n)) continue;
          try {
            const stat: string = await fsp.readFile(`/proc/${n}/stat`);
            const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');   // f[k - 3] is field k of proc(5)
            if (bootMs + (Number(f[19]) / HZ) * 1000 < sinceMs - 2000) { older.add(n); continue; }
            const gone = f[0] === 'Z' || f[0] === 'X';
            const key = `${n}:${f[19]}`;
            const k = seen.get(key) ?? { ours: false, looks: 0 };
            if (!k.ours && k.looks < 3 && !gone) {
              k.looks++;
              try { k.ours = (await fsp.readFile(`/proc/${n}/environ`)).split('\0').includes(needle); } catch { /* not ours to read */ }
            }
            next.set(key, k);
            rows.push({ pid: Number(n), group: Number(f[2]), ours: k.ours, cpu: (Number(f[11]) + Number(f[12]) + Number(f[13]) + Number(f[14])) / HZ, mem: gone ? 0 : Number(f[21]) * PAGE });
          } catch { /* it ended while it was read */ }
        }
        seen = next;
        const groups = new Set(rows.filter((r) => r.ours && r.pid === r.group).map((r) => r.group));
        return rows.filter((r) => r.ours || groups.has(r.group)).map((r) => ({ pid: r.pid, cpuSeconds: r.cpu, memBytes: r.mem }));
      };
    },
  };
}

/* ------------------------------------------------------------------ measuring */

const ENDS: readonly string[] = ['done', 'failed', 'stopped', 'timeout'];

export function createMeasure(o: MeasureOptions): Measure {
  const now = o.now ?? (() => Date.now());
  const timers = o.timers ?? {
    set: (fn: () => void, ms: number) => { const h: any = setTimeout(fn, ms); h?.unref?.(); return h; },   // never keeps the process alive
    clear: (h: unknown) => clearTimeout(h as any),
  };
  const sampleMs = o.sampleMs && o.sampleMs > 0 ? o.sampleMs : SAMPLE_MS;
  const firstMs = o.firstMs !== undefined && o.firstMs >= 0 ? o.firstMs : Math.min(FIRST_SAMPLE_MS, sampleMs);
  const note = (line: string) => { try { o.note?.(`measure: ${line}`); } catch { /* a note never stops a step */ } };
  const said = (e: unknown): string => String((e as any)?.message ?? e ?? 'error').slice(0, 200);
  const active = new Set<string>();
  const writes = new Set<Promise<void>>();
  let sys: MeasureSys | null = o.sys ?? null;
  let sysAsked: Promise<MeasureSys | null> | null = null;
  const theSys = (): Promise<MeasureSys | null> => (sysAsked ??= sys ? Promise.resolve(sys) : nodeMeasureSys().then((s) => (sys = s), (e) => { note(`this machine cannot be measured (${said(e)})`); return null; }));

  const NOTHING: MeasureRun = Object.freeze({ end: () => { /* nothing was started */ } });

  const start: Measure['start'] = (job, placed) => {
    try {
      const id = String(job.id);
      const startMs = now();
      const onVps = placed.where !== 'runpod';
      const tally = createTally();
      let over = false;
      let timer: unknown = null;
      let errors = 0;

      const stop = () => { over = true; if (timer !== null) { try { timers.clear(timer); } catch { /* gone already */ } timer = null; } active.delete(id); };
      const again = (ms: number) => { if (!over) timer = timers.set(() => { timer = null; void look(); }, ms); };
      let sample: (() => Promise<Proc[]>) | null = null;
      const look = async () => {
        if (over) return;
        try {
          if (!sample) {
            const s = await theSys();
            if (!s) { stop(); return; }
            sample = s.watch(stepKey(id), startMs);
          }
          const procs = await sample();
          if (over) return;   // the step ended during the look: it is not counted and nothing more is asked
          tally.add(procs, now());
          errors = 0;
        } catch (e) {
          if (over) return;
          if (++errors >= SAMPLE_ERRORS_MAX) { note(`${id}: looking at the step went wrong ${errors} times (${said(e)}); it is no longer sampled, the step goes on`); stop(); return; }
        }
        again(sampleMs);
      };
      if (onVps) { active.add(id); again(firstMs); }

      let ended = false;
      return {
        end(out) {
          if (ended) return;
          ended = true;
          try {
            stop();
            const state = String(out?.state ?? 'failed');
            if (!ENDS.includes(state)) return;   // back in line: the run never came to an end, so there is nothing to keep
            const wall = Math.max(0.001, (now() - startMs) / 1000);
            // what the place it ran reports: a pod's runner always; for the VPS, the host, when no look from here caught the step
            const told = onVps && tally.samples ? null : usageOfRunner(out?.usage);
            const used = onVps && tally.samples ? tally.sum(wall) : told;
            const timeOnly = !used || !(used.cpuCores > 0) || !(used.memGb > 0);
            let machine: Machine | null = null;
            try { machine = onVps ? told?.machine ?? sys?.machine() ?? null : told?.machine ?? machineOf(o.machineOf?.(placed)); } catch (e) { note(`${id}: the machine's size could not be read (${said(e)})`); }
            const attempt = Number.isInteger(job.attempt) && (job.attempt as number) > 0 ? (job.attempt as number) : 0;
            const use: StepUse = {
              $axf: MEASURE_SCHEMA, build: String(job.build), step: String(job.step), ...(attempt ? { attempt } : {}),
              where: onVps ? 'vps' : 'pod', ...(!onVps && placed.pod ? { pod: placed.pod } : {}),
              model: String(job.model ?? ''), machine,
              cpuCores: timeOnly ? 0 : used!.cpuCores, cpuPeak: timeOnly ? 0 : used!.cpuPeak, memGb: timeOnly ? 0 : used!.memGb,
              seconds: r3(told?.seconds || wall), gpu: told?.gpu === true, timeOnly,
              ended: state as StepUse['ended'], samples: onVps ? tally.samples : 0, at: new Date(now()).toISOString(),
            };
            const w: Promise<void> = Promise.resolve().then(() => o.write(use)).then(() => undefined, (e) => note(`${id}: the measurement was not kept (${said(e)}); the step goes on`)).finally(() => writes.delete(w));
            writes.add(w);
          } catch (e) { note(`${id}: summing up went wrong (${said(e)}); the step goes on`); }
        },
      };
    } catch (e) {
      active.delete(String((job as any)?.id ?? ''));
      note(`${String((job as any)?.id ?? '')}: measuring could not start (${said(e)}); the step goes on`);
      return NOTHING;
    }
  };

  return {
    start,
    sampling: () => [...active],
    idle: async () => { while (writes.size) await Promise.all([...writes]); },
  };
}
