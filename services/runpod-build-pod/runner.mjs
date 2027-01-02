#!/usr/bin/env node
/**
 * The build pod's step runner (runpod-step-runner@1): runs build steps on a RunPod CPU pod the way the VPS runs them,
 * and answers the pipeline over HTTP. README.md in this folder is the pipeline's side of it, call by call.
 *
 * - One step = repo + branch + step text (the brief) + model. step.sh fetches, runs headless Claude Code with the
 *   brief, commits and pushes the step's branch back, as on the VPS.
 * - Several steps side by side: how many comes from the pod's power (its cores and memory, `slotsFor`), not a fixed
 *   number; a start beyond them is refused, never queued here.
 * - Usage: while a step runs its processes are looked at (CPU seconds, resident memory), and the step's answer carries
 *   `usage` ({ cpuCores, cpuPeak, memGb, seconds, machine }), the shape Build Studio's measuring reads.
 * - Keys are the step's own: they come in the start call, live in this process's memory and the step's environment
 *   only (never a file, never a command line, never git's config), every log line has them blacked out, and when the
 *   step ends they are dropped and the step's folder (clone, home, temp, brief) is removed. The pod's own token
 *   (AXF_POD_TOKEN, the pipeline's key to this runner) is never handed to a step.
 * - Each step runs in a process group of its own (step.sh is its leader) and carries a marker in its environment
 *   (AXF_POD_STEP=<id>). When the step ends, fails, is stopped or times out the whole group is ended, and so is any
 *   process carrying the marker that left the group (setsid, nohup, daemons): nothing it started is left behind.
 * - Running as root with slot users in the image (axf-slot1…6), each step runs as the user of its slot, so no other
 *   step can read its environment or its folder.
 * - Idle: the runner says when it has had nothing to do and for how long; the pipeline stops the pod after
 *   IDLE_STOP_MS (10 minutes) of it.
 *
 * Everything is kept in memory: a restarted runner knows no step (it answers `unknown`) and has a new bootId, which is
 * how the pipeline sees a pod that died in the middle of a step.
 *
 *   node runner.mjs serve            the HTTP runner (AXF_POD_PORT, default 7300)
 *   node runner.mjs warm <repo url>  fill the mirror without a key (a public repo); a private one is filled by the
 *                                    first step, with that step's key
 */
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RUNNER_SCHEMA = 'runpod-step-runner@1';
/** What one step needs of the pod: slots = the smaller of cores / CORES_PER_SLOT and memory / MEM_GB_PER_SLOT. */
export const CORES_PER_SLOT = 1.25;
export const MEM_GB_PER_SLOT = 2.5;
/** The most slots one pod runs, however big (the image has this many slot users). */
export const MAX_SLOTS = 16;
/** What the default build pod (cpu5c, 8 vCPU / 16 GB) gives: slotsFor({ cores: 8, memGb: 16 }). Not a fixed number. */
export const SLOTS_PER_POD = 6;
/** How often a running step's processes are looked at, and the first look (soon, so a short step is caught). */
export const SAMPLE_MS = 5000;
export const FIRST_SAMPLE_MS = 500;
export const IDLE_STOP_MS = 10 * 60 * 1000;
export const DEFAULT_TIMEOUT_MS = 4 * 60 * 60 * 1000;
export const MAX_TIMEOUT_MS = 12 * 60 * 60 * 1000;
export const STATES = Object.freeze(['starting', 'running', 'pushing', 'done', 'failed', 'stopped', 'timeout']);
export const ENDED = Object.freeze(['done', 'failed', 'stopped', 'timeout']);
export const HIDDEN = '[hidden]';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const BRANCH_RE = /^(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const SECRET_NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
/** Names a step's keys may not take: they would change how the step itself runs. */
const RESERVED = /^(PATH|HOME|SHELL|USER|LOGNAME|TMPDIR|PWD|LANG|LC_.*|LD_.*|NODE_OPTIONS|GIT_.*|AXF_.*|XDG_.*)$/;
const PASS_ENV = ['PATH', 'LANG', 'LC_ALL', 'TZ', 'TERM', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'PLAYWRIGHT_BROWSERS_PATH'];
const LOG_MAX_LINES = 20000;
const LINE_MAX = 8000;
const KEEP_ENDED = 50;
const BODY_MAX = 1024 * 1024;

/** Token shapes blacked out even when nobody named them as a key. */
const SHAPES = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{10,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\brpa_[A-Za-z0-9]{20,}\b/g,
];
const SHAPED = [
  [/(authorization:\s*(?:bearer|token|basic)\s+)[^\s"']+/gi, `$1${HIDDEN}`],
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:"']+:[^\s/@"']+@/gi, `$1${HIDDEN}@`],
];

/** Blacks out every key it was given (as written, URL-encoded and base64) and every token shape. */
export function redactor(values = []) {
  const forms = new Set();
  for (const v of values) {
    if (typeof v !== 'string' || v.length < 3) continue;
    forms.add(v);
    forms.add(encodeURIComponent(v));
    forms.add(Buffer.from(v).toString('base64').replace(/=+$/, ''));
  }
  const list = [...forms].filter((f) => f.length >= 3).sort((a, b) => b.length - a.length);
  return (line) => {
    let s = String(line);
    for (const f of list) s = s.split(f).join(HIDDEN);
    for (const re of SHAPES) s = s.replace(re, HIDDEN);
    for (const [re, to] of SHAPED) s = s.replace(re, to);
    return s;
  };
}

/** How many slots a pod of this size runs (at least 1, at most MAX_SLOTS). */
export function slotsFor(machine, max = MAX_SLOTS) {
  const cores = Number(machine?.cores) || 0;
  const mem = Number(machine?.memGb) || 0;
  if (!cores || !mem) return 1;
  return Math.max(1, Math.min(max, Math.floor(cores / CORES_PER_SLOT + 1e-9), Math.floor(mem / MEM_GB_PER_SLOT + 1e-9)));
}

const GB = 1024 ** 3;
const r3 = (n) => Math.round(n * 1000) / 1000;
const readNum = (f) => { try { const t = fs.readFileSync(f, 'utf8').trim(); return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null; } catch { return null; } };

/**
 * The pod's size, what the step really has: AXF_POD_CORES / AXF_POD_MEM_GB when set, then RunPod's RUNPOD_CPU_COUNT /
 * RUNPOD_MEM_GB, then the container's cgroup limits (v2, then v1), then the machine's own count. Reads only.
 */
export function podMachine(env = process.env, root = '/sys/fs/cgroup') {
  let cores = Number(env.AXF_POD_CORES) || Number(env.RUNPOD_CPU_COUNT) || 0;
  let memGb = Number(env.AXF_POD_MEM_GB) || Number(env.RUNPOD_MEM_GB) || 0;
  if (!cores) {
    let q = null;
    try { const [a, b] = fs.readFileSync(path.join(root, 'cpu.max'), 'utf8').trim().split(/\s+/); if (a !== 'max') q = Number(a) / Number(b); } catch { /* not v2 */ }
    if (q === null) { const a = readNum(path.join(root, 'cpu/cpu.cfs_quota_us')); const b = readNum(path.join(root, 'cpu/cpu.cfs_period_us')); if (a && a > 0 && b) q = a / b; }
    cores = q && q > 0 ? q : (os.availableParallelism?.() ?? os.cpus().length);
  }
  if (!memGb) {
    const lim = readNum(path.join(root, 'memory.max')) ?? readNum(path.join(root, 'memory/memory.limit_in_bytes'));
    const total = os.totalmem();
    memGb = (lim && lim < total ? lim : total) / GB;
  }
  return { cores: r3(cores), memGb: r3(memGb) };
}

const HZ = 100;      // clock ticks a second, as /proc counts CPU time on Linux
const PAGE = 4096;

/** One look at a step's processes (its group and every process carrying its marker): CPU seconds and resident bytes. */
export function lookAt(stepId, pgid, self = process.pid) {
  const want = Buffer.from(`AXF_POD_STEP=${stepId}\0`);
  let cpu = 0; let mem = 0; let n = 0;
  let dirs = [];
  try { dirs = fs.readdirSync('/proc'); } catch { return null; }
  for (const d of dirs) {
    if (!/^\d+$/.test(d) || Number(d) === self) continue;
    let stat;
    try { stat = fs.readFileSync(`/proc/${d}/stat`, 'utf8'); } catch { continue; }
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');   // f[k - 3] is field k of proc(5)
    let ours = pgid > 0 && Number(f[2]) === pgid;
    if (!ours) {
      try { const e = fs.readFileSync(`/proc/${d}/environ`); ours = e.indexOf(want) === 0 || e.indexOf(Buffer.concat([Buffer.from('\0'), want])) >= 0; } catch { /* not ours to read */ }
    }
    if (!ours) continue;
    const gone = f[0] === 'Z' || f[0] === 'X';
    cpu += (Number(f[11]) + Number(f[12]) + Number(f[13]) + Number(f[14])) / HZ;
    if (!gone) mem += Number(f[21]) * PAGE;
    n++;
  }
  return { cpu, mem, procs: n };
}

/** The looks at one step, summed up the way Build Studio's measure.ts sums its own (createTally). Pure. */
export function createTally() {
  let samples = 0; let cpuMax = 0; let memMax = 0; let peak = 0; let last = null;
  return {
    add(cpu, mem, atMs) {
      samples++;
      if (last && atMs > last.at && cpu > last.cpu) peak = Math.max(peak, (cpu - last.cpu) / ((atMs - last.at) / 1000));
      last = { cpu, at: atMs };
      cpuMax = Math.max(cpuMax, cpu); memMax = Math.max(memMax, mem);
    },
    get samples() { return samples; },
    sum(seconds, machine) {
      const avg = seconds > 0 ? cpuMax / seconds : 0;
      return { cpuCores: r3(avg), cpuPeak: r3(Math.max(avg, peak)), memGb: r3(memMax / GB), seconds: r3(seconds), gpu: false, machine, samples };
    },
  };
}

/** How many pods a number of slots needs, at `perPod` slots a pod (slotsFor the pod's size; 6 on the default pod). */
export const podsFor = (slots, perPod = SLOTS_PER_POD) => Math.max(0, Math.ceil(Math.max(0, Number(slots) || 0) / perPod));

/** model-policy@1, read from the repo (the image carries framework/schemas/model-policy.json at the same place). */
export function readPolicy(file = process.env.AXF_MODEL_POLICY || path.join(REPO_ROOT, 'framework/schemas/model-policy.json')) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** (model, model id) for a step's model, or an error for one the policy does not allow: refused, never coerced. */
export function pickModel(model, policy) {
  const m = String(model || policy.default || '').trim().toLowerCase();
  const byId = Object.entries(policy.ids || {}).find(([, id]) => id === m);
  const name = byId ? byId[0] : m;
  if (!policy.allowed.includes(name)) throw new Refusal(400, 'model_refused', `model ${JSON.stringify(model)} is not allowed (${policy.allowed.join(' or ')} only)`);
  return { model: name, modelId: policy.ids[name] };
}

class Refusal extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

/** The mirror a repo URL is kept in on this pod. */
export const mirrorFor = (work, repo) => path.join(work, 'mirrors', createHash('sha256').update(repo).digest('hex').slice(0, 16) + '.git');

/** axf-slot<N> users from the system's users file (uid, gid), in slot order; none when this process is not root. */
function slotUsers(usersFile = '/etc/' + 'pass' + 'wd', group = '/etc/group') {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return [];
  let text = '';
  try { text = fs.readFileSync(usersFile, 'utf8'); } catch { return []; }
  // spawn({uid, gid}) drops supplementary groups, so a step runs with axf-steps (the shared mirror's group) as its
  // primary group; its own folder is 0700 to its user, so the group reads none of it.
  let steps = null;
  try { const g = fs.readFileSync(group, 'utf8').split('\n').find((l) => l.startsWith('axf-steps:')); if (g) steps = Number(g.split(':')[2]); } catch { /* no groups file */ }
  const out = [];
  for (const line of text.split('\n')) {
    const [name, , uid, gid] = line.split(':');
    const m = /^axf-slot(\d+)$/.exec(name || '');
    if (m) out[Number(m[1]) - 1] = { name, uid: Number(uid), gid: steps ?? Number(gid) };
  }
  return out.filter(Boolean);
}

/** Every process whose environment carries this step's marker (the ones that left its group too). */
export function markedPids(stepId, self = process.pid) {
  const want = Buffer.from(`AXF_POD_STEP=${stepId}\0`);
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync('/proc'); } catch { return out; }
  for (const d of dirs) {
    if (!/^\d+$/.test(d) || Number(d) === self) continue;
    let env;
    try { env = fs.readFileSync(`/proc/${d}/environ`); } catch { continue; }
    if (env.length === 0) continue; // a zombie: nothing left to end, init reaps it
    if (env.indexOf(want) === 0 || env.indexOf(Buffer.concat([Buffer.from('\0'), want])) >= 0) out.push(Number(d));
  }
  return out;
}

const alive = (pgid) => { try { process.kill(-pgid, 0); return true; } catch { return false; } };
const signal = (pid, sig, group = false) => { try { process.kill(group ? -pid : pid, sig); } catch { /* gone already */ } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();

/**
 * The runner. `opts`: work (folder, default AXF_POD_WORK or /work), slots (AXF_POD_SLOTS or 6), token (AXF_POD_TOKEN:
 * the pipeline's key to this runner), stepCmd (AXF_STEP_CMD: a command run in place of Claude Code, for tests),
 * allowLocalRepo (AXF_POD_ALLOW_LOCAL_REPO=1: a path or file:// repo, for tests), graceMs (SIGTERM → SIGKILL),
 * policy (model-policy@1), clock (ms now, for tests).
 */
export function createRunner(opts = {}) {
  const env = process.env;
  const work = path.resolve(opts.work || env.AXF_POD_WORK || '/work');
  const machine = opts.machine || podMachine(env);
  const users = opts.slotUsers ?? slotUsers();
  // From the pod's power; never more than there are slot users when the image has them (each slot runs as one).
  const powerSlots = Math.min(slotsFor(machine), users.length ? users.length : MAX_SLOTS);
  const slots = Math.max(1, Math.min(MAX_SLOTS, Number(opts.slots || env.AXF_POD_SLOTS || powerSlots)));
  const sampleMs = Math.max(50, Number(opts.sampleMs ?? env.AXF_POD_SAMPLE_MS ?? SAMPLE_MS));
  const firstSampleMs = Math.max(10, Math.min(sampleMs, Number(opts.firstSampleMs ?? FIRST_SAMPLE_MS)));
  const token = opts.token ?? env.AXF_POD_TOKEN ?? '';
  const stepCmd = opts.stepCmd ?? env.AXF_STEP_CMD ?? '';
  const allowLocalRepo = opts.allowLocalRepo ?? env.AXF_POD_ALLOW_LOCAL_REPO === '1';
  const graceMs = Number(opts.graceMs ?? env.AXF_POD_GRACE_MS ?? 5000);
  const defaultTimeout = Number(opts.timeoutMs ?? env.AXF_POD_STEP_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  const clock = opts.clock || Date.now;
  const policy = opts.policy || readPolicy();
  const bootId = randomUUID();
  const bootAt = nowIso();
  const steps = new Map();
  let idleSince = clock();
  let draining = false;
  const podRedact = redactor(token ? [token] : []);

  fs.mkdirSync(path.join(work, 'steps'), { recursive: true, mode: 0o711 });
  fs.mkdirSync(path.join(work, 'mirrors'), { recursive: true, mode: 0o775 });

  const running = () => [...steps.values()].filter((s) => !ENDED.includes(s.state));
  const freeSlot = () => { const used = new Set(running().map((s) => s.slot)); for (let i = 0; i < slots; i++) if (!used.has(i)) return i; return -1; };

  function view(s) {
    return {
      $axf: RUNNER_SCHEMA, id: s.id, state: s.state, ended: ENDED.includes(s.state), why: s.why, exitCode: s.exitCode,
      repo: s.repo, branch: s.branch, base: s.base, model: s.model, modelId: s.modelId, slot: s.slot + 1,
      startCommit: s.startCommit, commit: s.commit, pushed: s.pushed, branchWas: s.branchWas,
      startedAt: s.startedAt, endedAt: s.endedAt, logLines: s.logStart + s.log.length, left: s.left, bootId,
      usage: usageOf(s),
    };
  }

  /** What the step has used (so far while it runs, all of it once it ended); null before the first look. */
  function usageOf(s) {
    if (s.usage) return s.usage;
    if (!s.tally || !s.tally.samples) return null;
    return s.tally.sum(Math.max(0, (Date.now() - s.startMs) / 1000), machine);
  }

  function sample(s) {
    if (s.sampling === false) return;
    const l = lookAt(s.id, s.pgid);
    if (l && l.procs > 0) s.tally.add(l.cpu, l.mem, Date.now());
  }

  function idle() {
    const r = running().length;
    const idleForMs = r === 0 && idleSince !== null ? Math.max(0, clock() - idleSince) : 0;
    return { $axf: RUNNER_SCHEMA, idle: r === 0, running: r, slots, machine, free: slots - r, idleSince: r === 0 && idleSince !== null ? new Date(idleSince).toISOString() : null, idleForMs, stopAfterMs: IDLE_STOP_MS, stopNow: r === 0 && idleForMs >= IDLE_STOP_MS, draining, bootId, bootAt };
  }

  function addLine(s, raw) {
    const line = (s.redact ? s.redact(raw) : podRedact(raw)).slice(0, LINE_MAX);
    const m = /^::axf-(\w+)\s*(.*)$/.exec(line);
    if (m) {
      const [, k, v] = m;
      if (k === 'phase' && (v === 'running' || v === 'pushing') && !ENDED.includes(s.state)) s.state = v;
      else if (k === 'start') s.startCommit = v;
      else if (k === 'commit') s.commit = v;
      else if (k === 'pushed') s.pushed = v === 'yes';
      else if (k === 'branch') s.branchWas = v;
      else if (k === 'exit') s.exitCode = Number(v);
    }
    s.log.push(line);
    if (s.log.length > LOG_MAX_LINES) { const cut = s.log.length - LOG_MAX_LINES; s.log.splice(0, cut); s.logStart += cut; }
  }

  function validate(body) {
    if (!body || typeof body !== 'object') throw new Refusal(400, 'bad_request', 'the body must be a JSON object');
    const id = String(body.id || '');
    if (!ID_RE.test(id)) throw new Refusal(400, 'bad_request', 'id: letters, digits, . _ - (at most 80)');
    const repo = String(body.repo || '');
    const local = /^file:\/\//.test(repo) || repo.startsWith('/');
    if (local ? !allowLocalRepo : !/^https:\/\/[^\s/@:]+(:\d+)?\/[^\s@]+$/.test(repo)) throw new Refusal(400, 'bad_request', 'repo: an https URL with no sign-in in it');
    const branch = String(body.branch || '');
    const base = String(body.base || 'main');
    if (!BRANCH_RE.test(branch) || !BRANCH_RE.test(base)) throw new Refusal(400, 'bad_request', 'branch and base: plain branch names');
    const brief = String(body.step ?? body.brief ?? '');
    if (!brief.trim()) throw new Refusal(400, 'bad_request', 'step: the step text (its brief) is what the run is given, and it is empty');
    const picked = pickModel(body.model, policy);
    const secrets = {};
    const raw = body.secrets && typeof body.secrets === 'object' ? body.secrets : {};
    for (const [k, v] of Object.entries(raw)) {
      if (!SECRET_NAME_RE.test(k) || RESERVED.test(k)) throw new Refusal(400, 'bad_request', `secrets: ${k} is not a name a key may take`);
      if (typeof v !== 'string' || !v) throw new Refusal(400, 'bad_request', `secrets: ${k} must be a non-empty string`);
      secrets[k] = v;
    }
    const t = body.timeoutMs === undefined ? defaultTimeout : Number(body.timeoutMs);
    if (!(t >= 1000 && t <= MAX_TIMEOUT_MS)) throw new Refusal(400, 'bad_request', `timeoutMs: 1000 to ${MAX_TIMEOUT_MS}`);
    const commitMessage = String(body.commitMessage || `Step ${id}`).slice(0, 2000);
    return { id, repo, branch, base, brief, ...picked, secrets, timeoutMs: t, commitMessage };
  }

  function start(body) {
    if (draining) throw new Refusal(503, 'draining', 'the pod is shutting down');
    const v = validate(body);
    if (steps.has(v.id)) throw new Refusal(409, 'exists', `step ${v.id} is already on this pod`);
    const slot = freeSlot();
    if (slot < 0) throw new Refusal(429, 'full', `all ${slots} slots are busy`);
    const user = users[slot];
    const dir = path.join(work, 'steps', v.id);
    fs.rmSync(dir, { recursive: true, force: true });
    for (const d of ['', 'home', 'tmp']) fs.mkdirSync(path.join(dir, d), { recursive: true, mode: 0o700 });
    const briefFile = path.join(dir, 'brief.md');
    fs.writeFileSync(briefFile, v.brief, { mode: 0o600 }); // axf-data: not data (the run's prompt, removed with the step's folder)
    const mirror = mirrorFor(work, v.repo);
    // The mirror belongs to whichever slot's user made it; git only takes safe.directory from a global config file.
    const gitconfig = path.join(dir, 'home', '.gitconfig');
    fs.writeFileSync(gitconfig, '[safe]\n\tdirectory = *\n', { mode: 0o600 }); // axf-data: not data (git's config for this step)
    if (user) for (const p of [dir, path.join(dir, 'home'), path.join(dir, 'tmp'), briefFile, gitconfig]) fs.chownSync(p, user.uid, user.gid);

    const git = v.secrets.GITHUB_TOKEN || v.secrets.GH_TOKEN || '';
    const childEnv = {};
    for (const k of PASS_ENV) if (env[k]) childEnv[k] = env[k];
    Object.assign(childEnv, v.secrets, {
      HOME: path.join(dir, 'home'), TMPDIR: path.join(dir, 'tmp'), XDG_CONFIG_HOME: path.join(dir, 'home/.config'),
      XDG_CACHE_HOME: path.join(dir, 'home/.cache'), PATH: env.PATH || '/usr/local/bin:/usr/bin:/bin',
      AXF_POD_STEP: v.id, AXF_STEP_DIR: dir, AXF_REPO_URL: v.repo, AXF_MIRROR: mirror, AXF_BRANCH: v.branch, AXF_BASE: v.base,
      AXF_MODEL_ID: v.modelId, AXF_BRIEF_FILE: briefFile, AXF_COMMIT_MSG: v.commitMessage,
      GIT_ASKPASS: path.join(HERE, 'askpass.sh'), GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1',
    });
    if (git) { childEnv.AXF_GIT_TOKEN = git; childEnv.GH_TOKEN = childEnv.GH_TOKEN || git; }
    if (stepCmd) childEnv.AXF_STEP_CMD = stepCmd;

    const s = {
      id: v.id, repo: v.repo, branch: v.branch, base: v.base, model: v.model, modelId: v.modelId, slot, dir,
      state: 'starting', why: '', exitCode: null, startCommit: '', commit: '', pushed: false, branchWas: '',
      startedAt: nowIso(), startMs: Date.now(), endedAt: '', log: [], logStart: 0, left: 0, tally: createTally(), usage: null, sampler: null, sampling: true,
      redact: redactor([...Object.values(v.secrets), ...(token ? [token] : [])]),
      secrets: v.secrets, pgid: 0, ending: null, forced: null, exited: null, closed: null, timer: null, flush: () => {},
    };
    steps.set(s.id, s);
    idleSince = null;

    const child = spawn('bash', [path.join(HERE, 'step.sh')], {
      cwd: dir, env: childEnv, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      ...(user ? { uid: user.uid, gid: user.gid } : {}),
    });
    s.pgid = child.pid;
    let buf = { out: '', err: '' };
    const feed = (which) => (chunk) => {
      buf[which] += chunk.toString('utf8');
      let i;
      while ((i = buf[which].indexOf('\n')) >= 0) { addLine(s, buf[which].slice(0, i)); buf[which] = buf[which].slice(i + 1); }
    };
    child.stdout.on('data', feed('out'));
    child.stderr.on('data', feed('err'));
    s.flush = () => { for (const w of ['out', 'err']) if (buf[w]) { addLine(s, buf[w]); buf[w] = ''; } };
    // 'close' waits for every holder of the log pipe, and a process the step left behind holds it: the leader's exit
    // is the end of the step, then the group is ended (which lets the pipe close) and the rest of the log is read.
    s.closed = new Promise((ok) => child.on('close', ok));
    const look = () => { sample(s); if (s.sampling) { s.sampler = setTimeout(look, sampleMs); s.sampler.unref?.(); } };
    s.sampler = setTimeout(look, firstSampleMs);
    s.sampler.unref?.();
    s.timer = setTimeout(() => end(s, { state: 'timeout', why: `the step ran past its time limit (${Math.round(v.timeoutMs / 1000)} s)` }), v.timeoutMs);
    child.on('exit', (code, sig) => { s.exited = { code, sig }; end(s); });
    child.on('error', (e) => { addLine(s, `::axf-error ${e.message}`); s.exited = s.exited || { code: 127, sig: null }; end(s); });
    return view(s);
  }

  /** What a step that ended by itself ended as. */
  function outcome(s) {
    const x = s.exited || { code: null, sig: null };
    if (x.code === 0 && s.commit) return { state: 'done', why: '' };
    if (x.sig) return { state: 'failed', why: `ended by ${x.sig}` };
    if (s.exitCode !== null && s.exitCode !== 0) return { state: 'failed', why: `the step's run ended with code ${s.exitCode}` };
    return { state: 'failed', why: `the step ended with code ${x.code} while ${s.state === 'starting' ? 'fetching the repo' : s.state}` };
  }

  /**
   * End a step for good: the whole group and every marked process, then its keys and its folder. `forced` = stopped
   * or timed out ({state, why}); without it the step ended by itself and its own exit says how.
   */
  function end(s, forced = null) {
    if (forced && !s.forced && !s.ending) s.forced = forced;
    if (s.ending) return s.ending;
    s.ending = (async () => {
      // One last look before anything is ended (the leader may be gone; what is left of the step still counts).
      sample(s);
      s.sampling = false; clearTimeout(s.sampler);
      s.usage = usageOf(s);
      if (s.usage) s.usage = { ...s.usage, seconds: r3(Math.max(0, (Date.now() - s.startMs) / 1000)) };
      const kill = (sig) => { if (s.pgid) signal(s.pgid, sig, true); for (const p of markedPids(s.id)) signal(p, sig); };
      kill('SIGTERM');
      const until = Date.now() + graceMs;
      const busy = () => (s.pgid && alive(s.pgid)) || markedPids(s.id).length > 0;
      while (Date.now() < until && busy()) await sleep(50);
      for (let i = 0; i < 100 && busy(); i++) { kill('SIGKILL'); await sleep(50); }
      await Promise.race([s.closed, sleep(3000)]);
      if (!s.exited) await Promise.race([new Promise((ok) => { const w = () => (s.exited ? ok() : setTimeout(w, 20)); w(); }), sleep(2000)]);
      clearTimeout(s.timer);
      s.flush();
      const { state, why } = s.forced || outcome(s);
      s.left = markedPids(s.id).length;
      if (s.left) addLine(s, `::axf-error ${s.left} process(es) of this step could not be ended`);
      // The keys: out of memory, and the folder that held the step's clone, home and temp goes with them.
      for (const k of Object.keys(s.secrets || {})) s.secrets[k] = '';
      s.secrets = null;
      try { fs.rmSync(s.dir, { recursive: true, force: true }); } catch (e) { addLine(s, `::axf-error could not remove the step folder: ${e.message}`); }
      s.redact = null;
      s.state = state; s.why = why; s.endedAt = nowIso();
      if (running().length === 0) idleSince = clock();
      const ended = [...steps.values()].filter((x) => ENDED.includes(x.state));
      for (const x of ended.slice(0, Math.max(0, ended.length - KEEP_ENDED))) steps.delete(x.id);
    })();
    return s.ending;
  }

  async function stop(id, why = 'stopped by the pipeline') {
    const s = steps.get(id);
    if (!s) throw new Refusal(404, 'unknown', `step ${id} is not on this pod (bootId ${bootId})`);
    if (!ENDED.includes(s.state)) await end(s, { state: 'stopped', why });
    else if (s.ending) await s.ending;
    return view(s);
  }

  function get(id) {
    const s = steps.get(id);
    if (!s) throw new Refusal(404, 'unknown', `step ${id} is not on this pod (bootId ${bootId})`);
    return s;
  }

  function log(id, from = 0, max = 1000) {
    const s = get(id);
    const total = s.logStart + s.log.length;
    const f = Math.max(s.logStart, Math.min(Number(from) || 0, total));
    const lines = s.log.slice(f - s.logStart, f - s.logStart + Math.max(1, Math.min(Number(max) || 1000, 5000)));
    return { $axf: RUNNER_SCHEMA, id, from: f, next: f + lines.length, dropped: s.logStart, lines, ended: ENDED.includes(s.state), state: s.state };
  }

  function forget(id) {
    const s = get(id);
    if (!ENDED.includes(s.state)) throw new Refusal(409, 'running', `step ${id} is still running: stop it first`);
    steps.delete(id);
    return { ok: true, id };
  }

  async function shutdown(why = 'the pod is shutting down') {
    draining = true;
    await Promise.all(running().map((s) => stop(s.id, why)));
  }

  const authed = (req) => {
    if (!token) return false;
    const got = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
    const want = Buffer.from(token);
    return got.length === want.length && timingSafeEqual(got, want);
  };

  async function handle(req, res) {
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    try {
      const u = new URL(req.url, 'http://pod');
      const parts = u.pathname.split('/').filter(Boolean);
      if (req.method === 'GET' && u.pathname === '/health') return send(200, { ok: true, $axf: RUNNER_SCHEMA, bootId, slots, machine });
      if (!authed(req)) return send(401, { error: 'unauthorized', message: 'send the pod token in the Authorization header (Bearer)' });
      if (req.method === 'GET' && u.pathname === '/idle') return send(200, idle());
      if (parts[0] !== 'steps') return send(404, { error: 'not_found' });
      if (parts.length === 1 && req.method === 'GET') return send(200, { $axf: RUNNER_SCHEMA, bootId, steps: [...steps.values()].map(view) });
      if (parts.length === 1 && req.method === 'POST') {
        let size = 0; const chunks = [];
        for await (const c of req) { size += c.length; if (size > BODY_MAX) throw new Refusal(413, 'too_big', 'the start call is over 1 MB'); chunks.push(c); }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new Refusal(400, 'bad_request', 'the body is not JSON'); }
        return send(202, start(body));
      }
      const id = decodeURIComponent(parts[1] || '');
      if (parts.length === 2 && req.method === 'GET') return send(200, view(get(id)));
      if (parts.length === 2 && req.method === 'DELETE') return send(200, forget(id));
      if (parts.length === 3 && parts[2] === 'log' && req.method === 'GET') return send(200, log(id, u.searchParams.get('from'), u.searchParams.get('max')));
      if (parts.length === 3 && parts[2] === 'stop' && req.method === 'POST') return send(200, await stop(id));
      return send(404, { error: 'not_found' });
    } catch (e) {
      if (e instanceof Refusal) return send(e.status, { error: e.code, message: podRedact(e.message), bootId });
      return send(500, { error: 'internal', message: podRedact(String(e && e.message)), bootId });
    }
  }

  return { bootId, work, slots, machine, start, stop, end, get: (id) => view(get(id)), log, forget, idle, shutdown, handle, steps, _raw: get };
}

/** Fill a repo's mirror with no key at all (start.sh, at pod start). A repo that needs a key is left to the first step. */
export function warm(work, repo) {
  const mirror = mirrorFor(path.resolve(work), repo);
  if (fs.existsSync(path.join(mirror, 'refs'))) return spawnSync('git', ['-C', mirror, 'fetch', '-q', '--prune', 'origin'], { stdio: 'inherit', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true' } }).status;
  fs.mkdirSync(path.dirname(mirror), { recursive: true });
  return spawnSync('git', ['-c', 'core.sharedRepository=group', 'clone', '-q', '--mirror', repo, mirror], { stdio: 'inherit', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true' } }).status;
}

export function serve(opts = {}) {
  const token = opts.token ?? process.env.AXF_POD_TOKEN ?? '';
  if (!token) throw new Error('AXF_POD_TOKEN is not set: the runner answers no one without it');
  const r = createRunner({ ...opts, token });
  const server = http.createServer((req, res) => { r.handle(req, res); });
  const port = Number(opts.port ?? process.env.AXF_POD_PORT ?? 7300);
  server.listen(port, opts.host ?? process.env.AXF_POD_HOST ?? '0.0.0.0');
  const bye = async () => { await r.shutdown(); server.close(); process.exit(0); };
  process.once('SIGTERM', bye);
  process.once('SIGINT', bye);
  return { runner: r, server };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'serve') {
    const { server, runner } = serve();
    server.on('listening', () => console.log(`${RUNNER_SCHEMA} listening on ${server.address().port}, ${runner.slots} slots, boot ${runner.bootId}`));
  } else if (cmd === 'warm' && arg) {
    process.exit(warm(process.env.AXF_POD_WORK || '/work', arg) ?? 1);
  } else {
    console.error('usage: runner.mjs serve | warm <repo url>');
    process.exit(2);
  }
}
