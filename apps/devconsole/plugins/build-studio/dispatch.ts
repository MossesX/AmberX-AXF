/**
 * Where a build step runs, and running it there (build-studio-dispatch@1).
 *
 *   const dispatch = createDispatch({ vps: createVpsRunner(), pods, runner, keys });
 *   const where = await dispatch.where(job);                  // 'vps' | 'runpod'
 *   const out = await dispatch.run(job, { onPlaced });        // runs it there and answers when it is over
 *   await dispatch.stop(job.id);                              // ends it now, wherever it runs
 *
 * What it keeps to:
 *   - Where: the switch for RunPod slots or VPS slots says it (`switch.ts`, handed in as `placement`, `noPod` and
 *     `onPod`). With no switch handed in, `placement(job)` answers VPS for every step: that is how it starts out.
 *     The switch is asked once, when a step starts. Changing it never ends a running step: a step that runs stays
 *     where it is until it is over, and only steps started after the change go to the other side.
 *   - A step that has to wait (the switch says so: no most-per-day limit, the limit reached) or gets no build pod
 *     (no key, no credit, RunPod not answering, over a limit) is not started anywhere: it is `back`, in line again,
 *     with the reason in plain words. It goes over to the VPS only when the switch says so (`noPod` answers `vps`:
 *     "use the VPS when RunPod is down" is on and RunPod is down).
 *   - The same result from both places: `done` only when the run ended well (on a pod: the branch is on GitHub at
 *     `commit`), else `failed`, `stopped`, `timeout` or `back` (the step goes back in line). Only `done` is done.
 *   - A pod that dies in the middle (RunPod stopped it, its runner is gone or restarted, it never came up): the step
 *     is `back`, in line again, never done.
 *   - The keys and sign-ins a step needs are asked for (`keys(job)`) when it starts, handed to that one step (on a pod
 *     in its start call, on the VPS in its own environment) and dropped when it ends. They are in no answer and no
 *     log line: every line that leaves here has them blacked out, as written, URL-encoded and in base64.
 *   - How many steps run at once is the slot limit's to say (`slotlimit.ts`, asked by the driver before it comes
 *     here). A step it holds back is `back` with the reason (`waitingOutcome`): nothing of it was started.
 *   - When a step ends, every process it started is ended too. On a pod the runner does it (its process group and its
 *     marker) and says how many were left. On the VPS the step leads a process group of its own and carries
 *     `AXF_STEP_RUN=<id>`; when it finishes, fails, is stopped or times out the whole group and every process with
 *     the marker (the ones that left the group) get SIGTERM, then SIGKILL, until none is left.
 *
 *   - What the step used (CPU, memory, time) comes back on its result as `usage` when the place it ran says it: a
 *     pod's runner reports it with the step, and the host reports it for a step it ran on the VPS. `measure.ts`
 *     reads it; nothing here does.
 *   - A step that was running when the console restarted is carried on with, not started again (`again` on the run):
 *     the switch is not asked a second time, a step on a pod keeps its slot and its pod's runner answers `exists`.
 *
 * The pod's runner is spoken to as `services/runpod-build-pod/README.md` says (runpod-step-runner@1), over HTTP, so
 * nothing is imported from another plugin. The pool is `build-pods.ts`. Nothing is kept here: no file, no table, no
 * browser storage; a key lives only in the memory of the call that runs its step.
 */
import type { BuildPodRunner, BuildPods, Seat } from './build-pods';

/* eslint-disable @typescript-eslint/no-explicit-any */

export const DISPATCH_SCHEMA = 'build-studio-dispatch@1';
export const WHERES = Object.freeze(['vps', 'runpod'] as const);
export type Where = (typeof WHERES)[number];
/** The word a slot shows. */
export const WHERE_SAID: Record<Where, string> = Object.freeze({ vps: 'VPS', runpod: 'RunPod' });
/** The marker every process of a step on the VPS carries in its environment. */
export const VPS_MARK = 'AXF_STEP_RUN';
/** How long a step's processes get between SIGTERM and SIGKILL. */
export const END_GRACE_MS = 5_000;
/** How often a step on a pod is looked at. */
export const POLL_MS = 5_000;
/** A runner that does not answer this many looks in a row, on a pod the pool still has, is taken as gone. */
export const RUNNER_LOOKS = 6;
/** The runner's own port on a pod. */
export const RUNNER_PORT = 7300;

/** One step to run. */
export interface StepJob {
  /** the run's id (build and step); the pod knows the step by `stepKey(id)` */
  id: string;
  repo: string;
  branch: string;
  base?: string;
  /** the step's whole brief */
  brief: string;
  /** opus | fable (or their ids) */
  model: string;
  timeoutMs?: number;
  commitMessage?: string;
  /** VPS only: what the launcher runs today (its command line) and where */
  argv?: string[];
  cwd?: string;
  [more: string]: unknown;
}

/** Where a step was put: handed to `onPlaced` before anything starts, and on the result. */
export interface Placed { where: Where; said: string; pod: string; podName: string }

export type EndState = 'done' | 'failed' | 'stopped' | 'timeout' | 'back';

export interface StepOutcome extends Placed {
  $axf: string;
  id: string;
  state: EndState;
  /** true only for `done` */
  done: boolean;
  /** the step goes back in line (its pod died, or no pod could take it) */
  backInLine: boolean;
  /** in plain words */
  why: string;
  branch: string;
  /** the commit the branch is at (a pod says it; on the VPS the host reads the branch, as today) */
  commit: string;
  pushed: boolean;
  exitCode: number | null;
  /** how many of the step's processes could not be ended (0 unless something is badly wrong) */
  left: number;
  /** what the step used, as the place it ran reports it (a pod's runner, or the host for the VPS); none = not told */
  usage?: unknown;
}

/** The switch's answer for a step: where it runs, or that it waits (nothing is started then) and why. */
export interface Place {
  where: Where;
  /** the step is not started now: it stays in line */
  wait?: boolean;
  /** why it waits, in plain words */
  why?: string;
  code?: string;
}

/** The switch: where a step runs. A plain `vps` or `runpod` is the same as `{ where }`. */
export type Placement = (job: StepJob) => Where | Place | Promise<Where | Place>;

/** Why a step placed on RunPod got no build pod: the pool's own code and words. */
export interface NoPod { code: string; message: string }
/** The switch's answer to that: go over to the VPS, or wait in line. */
export type NoPodAnswer = 'vps' | 'wait';

/** VPS for every step: how it starts out, and what holds when no switch is handed in. */
export function placement(_job?: StepJob): Where {
  return 'vps';
}

/** The keys a step needs, by environment name, asked for when it starts. */
export type Keys = (job: StepJob, where: Where) => Promise<Record<string, string>> | Record<string, string>;

/** A step's id as the pod's runner takes it: letters, digits, `.` `_` `-`, at most 80. */
export const stepKey = (id: string): string => String(id ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 80);

/* ------------------------------------------------------------------ no key in a line */

const SHAPES: RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g,
  /\brpa_[A-Za-z0-9]{8,}\b/g, /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, /(\w+:\/\/)[^/\s:@]+:[^/\s@]+@/g,
];
const b64 = (s: string): string => { try { return btoa(unescape(encodeURIComponent(s))); } catch { return ''; } };

/** A function that blacks the given keys out of a line: as written, URL-encoded, in base64, and anything shaped like a token. */
export function hider(keys: Iterable<string> = []): (line: unknown) => string {
  const words = new Set<string>();
  for (const k of keys) {
    if (typeof k !== 'string' || k.length < 4) continue;
    words.add(k); words.add(encodeURIComponent(k));
    const b = b64(k); if (b) { words.add(b); words.add(b.replace(/=+$/, '')); }
  }
  const list = [...words].sort((a, b) => b.length - a.length);
  return (line) => {
    let t = String(line ?? '');
    for (const w of list) t = t.split(w).join('[hidden]');
    for (const re of SHAPES) t = t.replace(re, (_m, scheme) => (typeof scheme === 'string' && scheme.endsWith('://') ? `${scheme}[hidden]@` : '[hidden]'));
    return t;
  };
}

/* ------------------------------------------------------------------ the pod's runner, over HTTP */

export interface PodRef { id: string; name: string }

/** A step as the pod's runner tells it. */
export interface PodStep {
  id: string; state: string; ended: boolean; why: string; exitCode: number | null;
  branch: string; commit: string; pushed: boolean; left: number; bootId: string;
  /** what the step used so far (`cpuCores`, `cpuPeak`, `memGb`, `seconds`, `machine`); null before the runner's first look */
  usage: Record<string, unknown> | null;
}
export type RunnerCode = 'unknown' | 'full' | 'exists' | 'draining' | 'refused' | 'not_allowed' | 'not_answering' | 'failed';
export type RunnerAnswer = { ok: true; step: PodStep } | { ok: false; code: RunnerCode; message: string; bootId?: string };

/** The pod's runner, as much of it as a step's run needs. */
export interface PodStepRunner {
  /** is it up; with how many steps the pod's power carries at once (`slots`) and its size, when the runner says */
  health(pod: PodRef): Promise<{ ok: boolean; bootId?: string; slots?: number; machine?: { cores: number; memGb: number } }>;
  running(pod: PodRef): Promise<{ ok: boolean; steps: string[] }>;
  start(pod: PodRef, body: Record<string, unknown>): Promise<RunnerAnswer>;
  state(pod: PodRef, step: string): Promise<RunnerAnswer>;
  log(pod: PodRef, step: string, from: number): Promise<{ ok: boolean; next: number; lines: string[] }>;
  stop(pod: PodRef, step: string): Promise<RunnerAnswer>;
  forget(pod: PodRef, step: string): Promise<{ ok: boolean }>;
}

export interface PodRunnerOptions {
  /** the pipeline's key to a pod's runner (kept on axHub); asked for with every call, never kept here */
  tokenOf: (pod: PodRef) => Promise<string> | string;
  /** where a pod's runner answers; default: RunPod's proxy for the runner's port */
  urlOf?: (pod: PodRef) => string;
  fetch?: (url: string, init?: any) => Promise<any>;
  timeoutMs?: number;
}

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, cap = 400): string => (typeof v === 'string' ? v : '').slice(0, cap);

function podStep(j: Record<string, any>): PodStep {
  return {
    id: str(j.id, 80), state: str(j.state, 20), ended: j.ended === true, why: str(j.why, 1000), exitCode: Number.isInteger(j.exitCode) ? j.exitCode : null,
    branch: str(j.branch), commit: str(j.commit, 80), pushed: j.pushed === true, left: Number.isInteger(j.left) && j.left > 0 ? j.left : 0, bootId: str(j.bootId, 80),
    usage: usageOf(j.usage),
  };
}
/** What a runner reported a step used: its numbers and the machine's size, and nothing else of what it sent. */
function usageOf(v: unknown): Record<string, unknown> | null {
  if (!isObj(v)) return null;
  const out: Record<string, unknown> = {};
  for (const k of ['cpuCores', 'cpuPeak', 'memGb', 'memBytes', 'seconds', 'samples']) if (typeof v[k] === 'number' && Number.isFinite(v[k])) out[k] = v[k];
  if (v.gpu === true) out.gpu = true;
  const m = machineOf(v.machine);
  if (m) out.machine = m;
  return Object.keys(out).length ? out : null;
}
const machineOf = (v: unknown): { cores: number; memGb: number } | null =>
  (isObj(v) && typeof v.cores === 'number' && v.cores > 0 && typeof v.memGb === 'number' && v.memGb > 0 ? { cores: v.cores, memGb: v.memGb } : null);

const CODES: Record<number, RunnerCode> = { 400: 'refused', 401: 'not_allowed', 403: 'not_allowed', 404: 'unknown', 409: 'exists', 429: 'full', 503: 'draining' };

/** The runner on a build pod, spoken to as its README says. The pod's token is sent as a bearer and shows nowhere else. */
export function createPodRunner(o: PodRunnerOptions): PodStepRunner {
  const urlOf = o.urlOf ?? ((pod: PodRef) => `https://${pod.id}-${RUNNER_PORT}.proxy.runpod.net`);
  const f = o.fetch ?? ((globalThis as any).fetch as (url: string, init?: any) => Promise<any>);
  const call = async (pod: PodRef, method: string, path: string, body?: unknown, signed = true): Promise<{ status: number; json: Record<string, any> }> => {
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ac ? setTimeout(() => ac.abort(), o.timeoutMs ?? 20_000) : null;
    try {
      const headers: Record<string, string> = { accept: 'application/json' };
      if (signed) headers.authorization = `Bearer ${await o.tokenOf(pod)}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await f(`${urlOf(pod).replace(/\/+$/, '')}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), ...(ac ? { signal: ac.signal } : {}) });
      let json: unknown = null;
      try { json = await res.json(); } catch { /* an answer with no JSON is told by its status */ }
      return { status: Number(res.status) || 0, json: isObj(json) ? json : {} };
    } catch {
      return { status: 0, json: {} };   // never the error's own text: it may name the call
    } finally { if (timer) clearTimeout(timer); }
  };
  const answer = (r: { status: number; json: Record<string, any> }): RunnerAnswer => {
    if (r.status >= 200 && r.status < 300 && typeof r.json.id === 'string') return { ok: true, step: podStep(r.json) };
    const code: RunnerCode = r.status === 0 || r.status >= 500 && r.status !== 503 ? 'not_answering' : CODES[r.status] ?? 'failed';
    return { ok: false, code, message: str(r.json.message ?? r.json.error, 300) || (code === 'not_answering' ? 'The runner on the pod is not answering.' : `The runner answered ${r.status}.`), ...(typeof r.json.bootId === 'string' ? { bootId: r.json.bootId } : {}) };
  };
  const enc = encodeURIComponent;
  return {
    health: async (pod) => {
      const r = await call(pod, 'GET', '/health', undefined, false);
      const machine = machineOf(r.json.machine);
      return {
        ok: r.status === 200 && r.json.ok === true, ...(typeof r.json.bootId === 'string' ? { bootId: r.json.bootId } : {}),
        ...(Number.isInteger(r.json.slots) && r.json.slots > 0 ? { slots: r.json.slots } : {}), ...(machine ? { machine } : {}),
      };
    },
    running: async (pod) => {
      const r = await call(pod, 'GET', '/steps');
      const list: unknown[] = Array.isArray(r.json.steps) ? r.json.steps : [];
      return { ok: r.status === 200, steps: list.filter(isObj).filter((s) => s.ended !== true).map((s) => str(s.id, 80)).filter(Boolean) };
    },
    start: async (pod, body) => answer(await call(pod, 'POST', '/steps', body)),
    state: async (pod, step) => answer(await call(pod, 'GET', `/steps/${enc(step)}`)),
    log: async (pod, step, from) => {
      const r = await call(pod, 'GET', `/steps/${enc(step)}/log?from=${Math.max(0, Math.trunc(from))}&max=500`);
      const lines: unknown[] = Array.isArray(r.json.lines) ? r.json.lines : [];
      return { ok: r.status === 200, next: Number.isInteger(r.json.next) ? r.json.next : from, lines: lines.map((l) => String(l)) };
    },
    stop: async (pod, step) => answer(await call(pod, 'POST', `/steps/${enc(step)}/stop`)),
    forget: async (pod, step) => { const r = await call(pod, 'DELETE', `/steps/${enc(step)}`); return { ok: r.status === 200 || r.status === 204 || r.status === 404 }; },
  };
}

/** The same runner as the pool wants it (`BuildPodRunner`): is it up, which steps run, stop a step. */
export function poolRunner(r: PodStepRunner): BuildPodRunner {
  return {
    hello: async (pod) => {
      const h = await r.health(pod);
      if (!h.ok) return { ok: false };
      const run = await r.running(pod);
      return { ok: true, running: run.ok ? run.steps : [], ...(h.slots ? { slots: h.slots } : {}), ...(h.machine ? { machine: h.machine } : {}) };
    },
    stop: async (pod, step) => {
      const s = await r.stop(pod, stepKey(step));
      return { ok: s.ok ? s.step.ended : s.code === 'unknown' };   // a step the pod does not know has nothing left on it
    },
  };
}

/* ------------------------------------------------------------------ the VPS: a process group per step */

export interface VpsEnd {
  state: Exclude<EndState, 'back'>; exitCode: number | null; why: string; left: number;
  /** what the step used, when whoever ran it measured it (the host, for a step it starts itself) */
  usage?: unknown;
}
export interface VpsCtl {
  /** the step's keys, for its environment only */
  keys: Record<string, string>;
  /** the runner hands over how to end the step now; `why` is `stopped` or `timeout` */
  onStop(end: (why: 'stopped' | 'timeout') => void): void;
}
export interface VpsRunner { run(job: StepJob, ctl: VpsCtl): Promise<VpsEnd> }

/** What the VPS runner needs of the machine (made up in no test: the tests run real processes). */
export interface VpsSys {
  spawn(argv: string[], o: { cwd?: string; env: Record<string, string> }): { pid: number; exited: Promise<{ code: number | null; signal: string | null; error?: string }> };
  kill(pid: number, signal: string): void;
  /** the live processes (not zombies) in the group or carrying the marker */
  alive(group: number, mark: string): Promise<number[]>;
}

/**
 * What build-studio-measure@1 reads of this machine: /proc, read only (this is the one file of the plugin that reaches
 * the machine, so measure.ts reads through this and imports nothing of the machine itself).
 */
export interface ProcReader {
  readFile(path: string): Promise<string>;
  readdir(path: string): Promise<string[]>;
}

export async function nodeProc(): Promise<ProcReader> {
  const fsp: any = await import('node:fs/promises');
  return { readFile: (path) => fsp.readFile(path, 'utf8'), readdir: (path) => fsp.readdir(path) };
}

async function nodeSys(): Promise<VpsSys> {
  const cp: any = await import('node:child_process');
  const fsp: any = await import('node:fs/promises');
  const proc: any = (globalThis as any).process;
  return {
    spawn: (argv, o) => {
      // detached = setsid: the step leads a session and a process group of its own (its group id is its pid)
      const child = cp.spawn(argv[0], argv.slice(1), { cwd: o.cwd, env: o.env, stdio: 'ignore', detached: true });
      const exited = new Promise<{ code: number | null; signal: string | null; error?: string }>((done) => {
        child.once('error', (e: any) => done({ code: null, signal: null, error: String(e?.code ?? 'spawn failed') }));
        child.once('exit', (code: number | null, signal: string | null) => done({ code, signal }));
      });
      return { pid: child.pid ?? 0, exited };
    },
    kill: (pid, signal) => { try { proc.kill(pid, signal); } catch { /* already gone */ } },
    alive: async (group, mark) => {
      const out: number[] = [];
      let names: string[];
      try { names = await fsp.readdir('/proc'); } catch {
        try { proc.kill(-group, 0); return [group]; } catch { return []; }   // no /proc: the group is all that can be asked
      }
      const needle = `${VPS_MARK}=${mark}`;
      for (const n of names) {
        if (!/^\d+$/.test(n)) continue;
        const pid = Number(n);
        if (pid === proc.pid || pid <= 1) continue;
        try {
          const stat: string = await fsp.readFile(`/proc/${n}/stat`, 'utf8');
          const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');   // state ppid pgrp …
          if (rest[0] === 'Z' || rest[0] === 'X') continue;
          if (Number(rest[2]) === group) { out.push(pid); continue; }
          const env: string = await fsp.readFile(`/proc/${n}/environ`, 'utf8');
          if (env.split('\0').includes(needle)) out.push(pid);
        } catch { /* it ended while it was read, or is not ours to read */ }
      }
      return out;
    },
  };
}

/**
 * End every process of a step on the VPS: SIGTERM to its group and to every process with its marker, `graceMs` to
 * go, then SIGKILL until none is left. Answers how many could not be ended.
 */
export async function endStepProcesses(sys: VpsSys, group: number, mark: string, graceMs = END_GRACE_MS, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<number> {
  if (!(group > 1)) return 0;
  const signal = async (sig: string): Promise<number> => {
    const list = await sys.alive(group, mark);
    if (list.length) sys.kill(-group, sig);
    for (const pid of list) sys.kill(pid, sig);
    return list.length;
  };
  if (!(await signal('SIGTERM'))) return 0;
  for (let waited = 0; waited < graceMs; waited += 100) {
    await sleep(100);
    if (!(await sys.alive(group, mark)).length) return 0;
  }
  for (let i = 0; i < 20; i++) {
    if (!(await signal('SIGKILL'))) return 0;
    await sleep(100);
  }
  return (await sys.alive(group, mark)).length;
}

/**
 * The VPS runner: what runs today (`job.argv` in `job.cwd`), as the leader of a process group of its own, with the
 * step's keys in its environment only. However it ends, the whole group and every marked process is ended.
 */
export function createVpsRunner(o: { sys?: VpsSys; graceMs?: number; env?: Record<string, string> } = {}): VpsRunner {
  return {
    async run(job, ctl) {
      if (!Array.isArray(job.argv) || !job.argv.length || job.argv.some((a) => typeof a !== 'string')) return { state: 'failed', exitCode: null, why: 'The step has no command to run on the VPS.', left: 0 };
      const sys = o.sys ?? await nodeSys();
      const base: Record<string, string> = o.env ?? { ...((globalThis as any).process?.env ?? {}) };
      const mark = stepKey(job.id);
      const child = sys.spawn(job.argv, { cwd: job.cwd, env: { ...base, ...ctl.keys, [VPS_MARK]: mark } });
      let asked: 'stopped' | 'timeout' | '' = '';
      let ending: Promise<number> | null = null;
      const endAll = () => (ending ??= endStepProcesses(sys, child.pid, mark, o.graceMs));
      ctl.onStop((why) => { if (!asked) { asked = why; void endAll(); } });
      const timer = job.timeoutMs && job.timeoutMs > 0 ? setTimeout(() => { if (!asked) { asked = 'timeout'; void endAll(); } }, job.timeoutMs) : null;
      let end: { code: number | null; signal: string | null; error?: string };
      let left = 0;
      try {
        end = await child.exited;
      } finally {
        if (timer) clearTimeout(timer);
        // finished, failed, stopped or timed out: nothing of the step outlives it
        if (ending) await ending;
        ending = null;
        left = await endAll();
      }
      if (asked) return { state: asked, exitCode: end.code, why: asked === 'timeout' ? 'The step ran past its time limit and was ended.' : 'The step was stopped.', left };
      if (end.error) return { state: 'failed', exitCode: null, why: `The step could not start (${end.error}).`, left };
      if (end.code === 0) return { state: 'done', exitCode: 0, why: '', left };
      return { state: 'failed', exitCode: end.code, why: end.signal ? `The step's run was ended by ${end.signal}.` : `The step's run ended with code ${end.code}.`, left };
    },
  };
}

/* ------------------------------------------------------------------ the dispatch */

export interface DispatchOptions {
  /** where a step runs: the switch (`switch.ts` → place); not given = `placement` (VPS) */
  placement?: Placement;
  /** a step placed on RunPod got no build pod: the switch says whether it goes over to the VPS or waits; not given = waits */
  noPod?: (job: StepJob, why: NoPod) => NoPodAnswer | Promise<NoPodAnswer>;
  /** a step placed on RunPod got its slot on a build pod (the switch forgets the last refusal) */
  onPod?: (job: StepJob) => void;
  vps: VpsRunner;
  /** the pool of build pods and the pods' runner: needed only once a step is placed on RunPod */
  pods?: BuildPods;
  runner?: PodStepRunner;
  /** the keys a step needs, asked for when it starts */
  keys?: Keys;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** lines for the pipeline's log; every one has the step's keys blacked out */
  log?: (line: string) => void;
  /**
   * The console is stopping (the plugin is unloaded): a step on a pod is let go of as it is, not ended. Its slot and
   * its run on the pod stay, so the next start carries on with it (`again`). The run here ends with `DispatchHalted`.
   */
  halted?: () => boolean;
}

/** Thrown out of a run that was let go of because the console is stopping; the step itself goes on where it runs. */
export class DispatchHalted extends Error {
  constructor(id: string) { super(`The console is stopping; step ${id} is left running where it is.`); this.name = 'DispatchHalted'; }
}

export interface RunOptions {
  /** told where the step runs before anything starts (the driver records it on the step); a throw starts nothing */
  onPlaced?: (p: Placed) => Promise<void> | void;
  /** the step's log lines as they come (a pod's; the VPS launcher keeps its own), keys blacked out */
  onLog?: (line: string) => void;
  /**
   * Carry on with a step that was already placed (the console restarted in the middle of it): the switch is not
   * asked again and nothing is started twice. On RunPod the step keeps the slot the pool still holds for it and its
   * pod's runner answers `exists`; with no slot left its pod is gone and the step is back in line.
   */
  again?: { where: Where };
}

export interface Dispatch {
  where(job: StepJob): Promise<Where>;
  /** The switch's whole answer for a step: where, and whether it waits and why. */
  place(job: StepJob): Promise<Place>;
  run(job: StepJob, o?: RunOptions): Promise<StepOutcome>;
  /** End a running step now. False when it is not running here. */
  stop(id: string): Promise<boolean>;
  /** The steps running through this dispatch now, and where. */
  running(): Array<{ id: string } & Placed>;
}

/**
 * The result of a step that was not started because every step slot is taken (the slot limit): it is back in line,
 * never done, nothing of it ran anywhere. `where` is the side the slots are on.
 */
export function waitingOutcome(job: Pick<StepJob, 'id' | 'branch'>, where: Where, why: string): StepOutcome {
  const w: Where = where === 'runpod' ? 'runpod' : 'vps';
  return {
    $axf: DISPATCH_SCHEMA, id: job.id, where: w, said: WHERE_SAID[w], pod: '', podName: '', state: 'back', done: false, backInLine: true,
    why: String(why ?? '').slice(0, 900) || 'Every step slot is taken. The step waits.', branch: job.branch, commit: '', pushed: false, exitCode: null, left: 0,
  };
}

const placedOn = (where: Where, seat?: Seat | null): Placed => ({ where, said: WHERE_SAID[where], pod: seat?.pod ?? '', podName: seat?.podName ?? '' });

export function createDispatch(o: DispatchOptions): Dispatch {
  const now = o.now ?? (() => Date.now());
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = o.pollMs ?? POLL_MS;
  const halted = (): boolean => { try { return o.halted?.() === true; } catch { return false; } };
  const active = new Map<string, { placed: Placed; stop: () => void }>();
  let lastTick = 0;

  const place: Dispatch['place'] = async (job) => {
    const a = await (o.placement ?? placement)(job);
    if (!isObj(a)) return { where: a === 'runpod' ? 'runpod' : 'vps' };
    const w: Where = a.where === 'runpod' ? 'runpod' : 'vps';
    return a.wait === true ? { where: w, wait: true, why: str(a.why, 600), code: str(a.code, 40) } : { where: w };
  };
  const where: Dispatch['where'] = async (job) => (await place(job)).where;

  const outcome = (job: StepJob, p: Placed, state: EndState, more: Partial<StepOutcome> = {}): StepOutcome => ({
    $axf: DISPATCH_SCHEMA, id: job.id, ...p, state, done: state === 'done', backInLine: state === 'back', why: '',
    branch: job.branch, commit: '', pushed: false, exitCode: null, left: 0, ...more,
  });

  const keysFor = async (job: StepJob, w: Where): Promise<Record<string, string>> => {
    const got = o.keys ? await o.keys(job, w) : {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(isObj(got) ? got : {})) if (typeof v === 'string' && v) out[k] = v;
    return out;
  };

  async function onVps(job: StepJob, p: Placed, hide: { fn: (l: unknown) => string }): Promise<StepOutcome> {
    const keys = await keysFor(job, 'vps');
    hide.fn = hider(Object.values(keys));
    let end: ((why: 'stopped' | 'timeout') => void) | null = null;
    let early = false;
    active.get(job.id)!.stop = () => { if (end) end('stopped'); else early = true; };
    const r = await o.vps.run(job, { keys, onStop: (fn) => { end = fn; if (early) fn('stopped'); } });
    for (const k of Object.keys(keys)) delete keys[k];
    return outcome(job, p, r.state, { why: hide.fn(r.why), exitCode: r.exitCode, left: r.left, ...(usageOf(r.usage) ? { usage: usageOf(r.usage) } : {}) });
  }

  async function onPod(job: StepJob, seat0: Seat, hide: { fn: (l: unknown) => string }, ro: RunOptions): Promise<StepOutcome> {
    const pods = o.pods!; const runner = o.runner!;
    const key = stepKey(job.id);
    const pod: PodRef = { id: seat0.pod, name: seat0.podName };
    const p = placedOn('runpod', seat0);
    const back = (why: string) => outcome(job, p, 'back', { why });
    let stopAsked = false;
    active.get(job.id)!.stop = () => { stopAsked = true; };
    let dead = '';
    const unhear = pods.onDead((d) => { if (d.pod === pod.id) dead = d.said || 'The pod died.'; });
    const look = async () => { if (now() - lastTick >= pollMs) { lastTick = now(); try { await pods.tick(); } catch { /* the next look tries again */ } } };
    let started = false;
    let ended: PodStep | null = null;
    try {
      // wait for the pod: up and its runner answering, or dead
      for (;;) {
        if (halted()) throw new DispatchHalted(job.id);
        const seat = await pods.seatOf(key);
        if (dead || !seat) return back(`${dead || 'The pod is gone.'} The step is back in line.`);
        if (stopAsked) return outcome(job, p, 'stopped', { why: 'The step was stopped before it started.' });
        if (seat.ready) break;
        await sleep(pollMs);
        await look();
      }
      let bootId = '';
      if (ro.again) {
        // the step was started before the console restarted: its keys went to the pod then and are not asked for
        // again; it is only looked at. A runner that no longer knows it lost it (the pod restarted meanwhile)
        const was = await runner.state(pod, key);
        if (was.ok) bootId = was.step.bootId;
        else if (was.code === 'unknown') return back('The pod lost the step in the middle (it restarted). The step is back in line.');
        started = true;
      } else {
        const keys = await keysFor(job, 'runpod');
        hide.fn = hider(Object.values(keys));
        const begun = await runner.start(pod, {
          id: key, repo: job.repo, branch: job.branch, base: job.base || 'main', step: job.brief, model: job.model, secrets: keys,
          ...(job.timeoutMs ? { timeoutMs: job.timeoutMs } : {}), ...(job.commitMessage ? { commitMessage: job.commitMessage } : {}),
        });
        for (const k of Object.keys(keys)) delete keys[k];   // the pod has them now; nothing of them stays here but the blacking out
        if (begun.ok) { started = true; bootId = begun.step.bootId; }
        else if (begun.code === 'exists') started = true;    // this very step is already on the pod: carry on with it
        else if (begun.code === 'refused') return outcome(job, p, 'failed', { why: hide.fn(`The pod's runner refused the step: ${begun.message}`) });
        else return back(hide.fn(`The pod could not take the step (${begun.code}): ${begun.message} The step is back in line.`));
      }

      let from = 0; let silent = 0;
      const limit = job.timeoutMs && job.timeoutMs > 0 ? now() + job.timeoutMs + 60_000 : 0;   // the pod keeps the limit itself; this is for a pod that no longer does
      for (;;) {
        if (halted()) throw new DispatchHalted(job.id);
        if (dead) return back(`${dead} The step is back in line.`);
        const s = stopAsked || (limit && now() > limit) ? await runner.stop(pod, key) : await runner.state(pod, key);
        if (s.ok) {
          silent = 0;
          if (bootId && s.step.bootId && s.step.bootId !== bootId) return back('The pod restarted in the middle of the step. The step is back in line.');
          bootId ||= s.step.bootId;
          if (ro.onLog) {
            const l = await runner.log(pod, key, from);
            if (l.ok) { from = l.next; for (const line of l.lines) ro.onLog(hide.fn(line)); }
          }
          if (s.step.ended) { ended = s.step; break; }
        } else if (s.code === 'unknown') {
          // the runner does not know the step: the pod restarted or lost it in the middle
          started = false;
          return back('The pod lost the step in the middle (it restarted). The step is back in line.');
        } else if (++silent >= RUNNER_LOOKS) {
          return back('The runner on the pod stopped answering in the middle of the step. The step is back in line.');
        }
        if (!(await pods.seatOf(key))) return back(`${dead || 'The pod died in the middle of the step.'} The step is back in line.`);
        await sleep(pollMs);
        await look();
      }
      const state: EndState = ended.state === 'done' ? 'done' : ended.state === 'stopped' ? 'stopped' : ended.state === 'timeout' ? 'timeout' : 'failed';
      const more = { why: hide.fn(ended.why), branch: ended.branch || job.branch, commit: ended.commit, pushed: ended.pushed, exitCode: ended.exitCode, left: ended.left, ...(ended.usage ? { usage: ended.usage } : {}) };
      // done = the branch is on GitHub at a commit; a `done` with no commit is not taken as done
      if (state === 'done' && !ended.commit) return outcome(job, p, 'failed', { ...more, why: 'The pod said the step was done but named no commit on its branch.' });
      return outcome(job, p, state, more);
    } finally {
      unhear();
      // the console is stopping: the step goes on on its pod and keeps its slot, to be carried on with
      if (!halted()) {
        // the step is over here: the runner ends what is left of it (release stops it on the pod), then forgets it
        try { await pods.release(key); } catch { /* the pool stops it again at its next look */ }
        if (started) { try { await runner.forget(pod, key); } catch { /* the runner keeps only the last 50 anyway */ } }
      }
    }
  }

  const run: Dispatch['run'] = async (job, ro = {}) => {
    if (!job || typeof job.id !== 'string' || !job.id.trim()) throw new Error('A step to run has an id.');
    if (active.has(job.id)) throw new Error(`Step ${job.id} is already running here.`);
    const hide = { fn: hider() };
    const say = (line: string) => { try { o.log?.(hide.fn(line)); } catch { /* a log never stops a step */ } };
    const mine = { placed: placedOn('vps'), stop: () => { /* set by the run */ } };
    active.set(job.id, mine);   // taken before the first wait, so the same step is never started twice
    try {
      // a step carried on with after a restart is where it was: the switch is not asked again
      if (ro.again) {
        const w0: Where = ro.again.where === 'runpod' ? 'runpod' : 'vps';
        let seat0: Seat | null = null;
        if (w0 === 'runpod') {
          seat0 = o.pods && o.runner ? await o.pods.seatOf(stepKey(job.id)) : null;
          if (!seat0) {
            say(`dispatch: ${job.id} was on a build pod that is gone; it is back in line`);
            return outcome(job, placedOn('runpod'), 'back', { why: 'The pod the step ran on is gone. The step is back in line.' });
          }
        }
        const p0 = placedOn(w0, seat0);
        mine.placed = p0;
        if (ro.onPlaced) await ro.onPlaced(p0);
        say(`dispatch: ${job.id} is carried on with on ${p0.said}${p0.podName ? ` (${p0.podName})` : ''}`);
        const again = w0 === 'runpod' ? await onPod(job, seat0!, hide, ro) : await onVps(job, p0, hide);
        say(`dispatch: ${job.id} on ${p0.said}: ${again.state}${again.why ? ` (${again.why})` : ''}`);
        return again;
      }
      // the switch is asked once, here: a step that runs is never moved or ended by a later change of it
      const asked = await place(job);
      let w = asked.where;
      if (asked.wait) {
        say(`dispatch: ${job.id} waits (${asked.code || 'the switch'}); nothing was started`);
        return outcome(job, placedOn(w), 'back', { why: `${asked.why || 'The step waits.'} The step is back in line.` });
      }
      let seat: Seat | null = null;
      if (w === 'runpod') {
        if (!o.pods || !o.runner) w = 'vps';   // nothing to run it on a pod with: it runs where it always ran
        else {
          const t = await o.pods.take(stepKey(job.id));
          if (t.ok) {
            seat = t.data;
            try { o.onPod?.(job); } catch { /* the switch's note never stops a step */ }
          } else {
            // no build pod: it waits in line, unless the switch says it goes over to the VPS
            let to: NoPodAnswer = 'wait';
            try { to = o.noPod ? await o.noPod(job, { code: t.code, message: t.message }) : 'wait'; } catch { to = 'wait'; }
            if (to !== 'vps') {
              say(`dispatch: ${job.id} got no build pod (${t.code}); it is back in line`);
              return outcome(job, placedOn('runpod'), 'back', { why: `${t.message} The step is back in line.` });
            }
            say(`dispatch: ${job.id} got no build pod (${t.code}); it runs on the VPS`);
            w = 'vps';
          }
        }
      }
      const p = placedOn(w, seat);
      mine.placed = p;
      if (ro.onPlaced) {
        try { await ro.onPlaced(p); } catch (e) {
          if (seat) { try { await o.pods!.release(stepKey(job.id)); } catch { /* freed at the pool's next look */ } }
          throw e;
        }
      }
      say(`dispatch: ${job.id} runs on ${p.said}${p.podName ? ` (${p.podName})` : ''}`);
      const out = w === 'runpod' ? await onPod(job, seat!, hide, ro) : await onVps(job, p, hide);
      say(`dispatch: ${job.id} on ${p.said}: ${out.state}${out.why ? ` (${out.why})` : ''}${out.left ? `, ${out.left} process(es) could not be ended` : ''}`);
      return out;
    } finally {
      active.delete(job.id);
      hide.fn = hider();
    }
  };

  return {
    where, place, run,
    stop: async (id) => { const a = active.get(id); if (!a) return false; a.stop(); return true; },
    running: () => [...active.entries()].map(([id, a]) => ({ id, ...a.placed })),
  };
}
