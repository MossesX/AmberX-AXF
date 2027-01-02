/**
 * Starting and ending Chromium for the browser service (RunPod app, browser service core).
 *
 * Every browser is started as the leader of a process group of its own, so everything it starts (zygote, renderers,
 * GPU and utility processes) is in that one group and is ended with it: `end()` signals the whole group, first
 * SIGTERM, then SIGKILL after a short grace, and waits until no process of the group is left.
 *
 * Nothing can be left behind:
 *   - stop, sleep and the service's own exit end the group (`endAllNow()` is wired to exit, SIGTERM, SIGINT and
 *     uncaught errors in server.ts);
 *   - the browser talks to the service over a pipe (`--remote-debugging-pipe`, fds 3 and 4), and Chromium shuts
 *     itself down when that pipe closes, so a service killed hard (SIGKILL, nothing runs) takes its browsers with it;
 *   - `sweep()` runs at start and ends every process group that still runs the browser binary or carries this
 *     service's marker switch, for the case where even that failed (a hung browser).
 *
 * Limits: the container has memory, CPU and process limits (README.md); on top of that every browser runs at a lower
 * CPU priority (nice), with a cap on renderer processes and on the V8 heap, and `usage()` measures the whole group so
 * the service can end a browser that goes over its memory or CPU budget (server.ts watchdog).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { setPriority } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';

/** The switch every browser this service starts carries, so a sweep can find leftovers by it. */
export const MARKER_SWITCH = '--axf-browser-service';

export interface LaunchOptions {
  /** The Chromium binary (`AXF_CHROMIUM`, /usr/bin/chromium in the container). */
  binary: string;
  /** Extra arguments put before the service's own (the test's stand-in takes its mode this way). */
  preArgs?: string[];
  /** The person's plain profile folder while the browser runs (profile.ts seals it when the browser ends). */
  profileDir: string;
  /** More switches, put last before the first page: the walls' proxy (policy.ts `proxyArgs`). */
  extraArgs?: string[];
  /** The marker value, one per service instance (`<MARKER_SWITCH>=<value>`). */
  marker: string;
  width?: number;
  height?: number;
  /** CPU priority of the group, 0..19 (10). */
  nice?: number;
  /** Most renderer processes (2). */
  rendererLimit?: number;
  /** Most V8 heap per renderer, in MB (512). */
  heapMb?: number;
  /**
   * Chromium's own sandbox (on). Off only where it cannot run: as root, or in a container without user namespaces
   * (`AXF_BROWSER_NO_SANDBOX=1`); there the locked-down container is the sandbox (README.md).
   */
  sandbox?: boolean;
}

/** Whether Chromium's own sandbox can be used here. */
export function sandboxDefault(env = process.env): boolean {
  if (env.AXF_BROWSER_NO_SANDBOX === '1') return false;
  return typeof process.getuid !== 'function' || process.getuid() !== 0;
}

export interface Browser {
  pid: number;
  /** The process group: the browser is its leader, so it equals pid. */
  pgid: number;
  /** The CDP pipe: the service writes to `input` (the browser's fd 3) and reads from `output` (its fd 4). */
  input: Writable;
  output: Readable;
  /** Resolves once the browser process has exited, with its exit code or signal. */
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /** Ends the whole process group and waits until none of it is left. Safe to call more than once. */
  end(graceMs?: number): Promise<void>;
}

const live = new Set<number>();

/** The Chromium arguments for one session. Exported for the test (and the README's example). */
export function chromiumArgs(o: LaunchOptions): string[] {
  const w = o.width ?? 1280;
  const h = o.height ?? 800;
  return [
    ...(o.preArgs ?? []),
    `${MARKER_SWITCH}=${o.marker}`,
    '--headless=new',
    '--remote-debugging-pipe',
    `--user-data-dir=${o.profileDir}`,
    `--window-size=${w},${h}`,
    `--renderer-process-limit=${o.rendererLimit ?? 2}`,
    `--js-flags=--max-old-space-size=${o.heapMb ?? 512}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-extensions',
    '--disable-dev-shm-usage',
    '--mute-audio',
    ...((o.sandbox ?? sandboxDefault()) ? [] : ['--no-sandbox']),
    '--password-store=basic',
    ...(o.extraArgs ?? []),
    'about:blank',
  ];
}

/** Starts one browser as the leader of its own process group. */
export function launch(o: LaunchOptions): Browser {
  mkdirSync(o.profileDir, { recursive: true, mode: 0o700 });
  const child: ChildProcess = spawn(o.binary, chromiumArgs(o), {
    detached: true, // setsid: the browser leads a new process group (and session)
    stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    env: { ...process.env, HOME: o.profileDir },
  });
  if (!child.pid) throw Object.assign(new Error(`could not start the browser (${o.binary})`), { code: 'launch_failed' });
  const pid = child.pid;
  live.add(pid);
  try { setPriority(pid, o.nice ?? 10); } catch { /* not allowed here: the container's limits still hold */ }
  child.stderr?.resume(); // never kept: Chromium's stderr may name pages the person visits
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
    child.once('error', () => resolve({ code: null, signal: null }));
  });
  let ending: Promise<void> | null = null;
  const browser: Browser = {
    pid,
    pgid: pid,
    input: child.stdio[3] as Writable,
    output: child.stdio[4] as Readable,
    exited,
    end(graceMs = 2000) {
      if (!ending) ending = endGroup(pid, graceMs).finally(() => live.delete(pid));
      return ending;
    },
  };
  (browser.input as Writable).on('error', () => {});
  (browser.output as Readable).on('error', () => {});
  return browser;
}

/** Signals a whole process group; false when none of it is left. */
function signalGroup(pgid: number, signal: NodeJS.Signals): boolean {
  try { process.kill(-pgid, signal); return true; } catch { return false; }
}

/** Ends a process group: SIGTERM, then SIGKILL after `graceMs`, then waits until no process of it is left. */
export async function endGroup(pgid: number, graceMs = 2000): Promise<void> {
  if (pgid <= 1 || pgid === groupOf(process.pid)) return; // never ourselves
  if (!signalGroup(pgid, 'SIGTERM')) return;
  const until = Date.now() + graceMs;
  while (Date.now() < until && groupPids(pgid).length) await sleep(25);
  signalGroup(pgid, 'SIGKILL');
  const hard = Date.now() + 5000;
  while (Date.now() < hard && groupPids(pgid).length) await sleep(25);
}

/** Ends every browser this process started, at once (exit handlers: nothing async runs there). */
export function endAllNow(): void {
  for (const pgid of live) signalGroup(pgid, 'SIGKILL');
  live.clear();
}

/** The process groups this process has started and not ended yet. */
export function liveGroups(): number[] { return [...live]; }

// ---- /proc ------------------------------------------------------------------------------------------------------

interface ProcInfo { pid: number; pgid: number; rssPages: number; cpuTicks: number; state: string }

function statOf(pid: number): ProcInfo | null {
  try {
    const s = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const rest = s.slice(s.lastIndexOf(')') + 2).split(' ');
    // rest[0] = state (field 3), rest[2] = pgrp (5), rest[11] utime (14), rest[12] stime (15), rest[21] rss (24)
    return { pid, state: rest[0], pgid: Number(rest[2]), cpuTicks: Number(rest[11]) + Number(rest[12]), rssPages: Number(rest[21]) };
  } catch { return null; }
}

function allPids(): number[] {
  try { return readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map(Number); } catch { return []; }
}

function groupOf(pid: number): number { return statOf(pid)?.pgid ?? -1; }

/** The live (not zombie) processes of a process group. */
export function groupPids(pgid: number): number[] {
  return allPids().filter((p) => { const s = statOf(p); return !!s && s.pgid === pgid && s.state !== 'Z'; });
}

function cmdlineOf(pid: number): string[] {
  try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean); } catch { return []; }
}

const PAGE = 4096;
const TICKS = 100; // USER_HZ on Linux

/** Memory (bytes, resident) and CPU time (seconds) used by a whole process group right now. */
export function usage(pgid: number): { processes: number; rssBytes: number; cpuSeconds: number } {
  let rss = 0; let ticks = 0; let n = 0;
  for (const p of allPids()) {
    const s = statOf(p);
    if (!s || s.pgid !== pgid || s.state === 'Z') continue;
    n++; rss += s.rssPages * PAGE; ticks += s.cpuTicks;
  }
  return { processes: n, rssBytes: rss, cpuSeconds: ticks / TICKS };
}

/**
 * Ends every leftover browser: every process group (not ours) with a process running `binary` or carrying the
 * marker switch (`marker` given: only that value; otherwise any). Returns the groups it ended.
 */
export async function sweep(binary: string, marker?: string): Promise<number[]> {
  const mine = groupOf(process.pid);
  const groups = new Set<number>();
  for (const p of allPids()) {
    if (p === process.pid) continue;
    const argv = cmdlineOf(p);
    if (!argv.length) continue;
    const marked = argv.some((a) => a === `${MARKER_SWITCH}=${marker}` || (!marker && a.startsWith(`${MARKER_SWITCH}=`)));
    const runsBinary = argv[0] === binary || argv.slice(0, 2).includes(binary);
    if (!marked && !runsBinary) continue;
    const g = groupOf(p);
    if (g > 1 && g !== mine) groups.add(g);
  }
  await Promise.all([...groups].map((g) => endGroup(g, 500)));
  return [...groups];
}

/** Removes a plain profile folder (the sign-in itself is kept sealed by profile.ts). */
export function removeProfile(dir: string): void {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* already gone */ }
}

/** The profile folder of one person under the service's profile root (a safe name, one folder per person). */
export function profileDirOf(root: string, person: string): string {
  const safe = person.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80) || 'person';
  return join(root, safe);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
