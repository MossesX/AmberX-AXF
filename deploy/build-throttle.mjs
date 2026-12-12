#!/usr/bin/env node
/**
 * build-throttle.mjs — the load governor for build slots (build-throttle@1). Every headless build run (and everything it
 * spawns: CI, tests, compiles) runs in one parent cgroup v2, separate from the rest of the VPS. The console, axHub,
 * Postgres and every container stay outside it and are never throttled by it.
 *
 *   axfbuilds.slice                       the parent: CPUQuota = cpuPct of the whole box, MemoryHigh = memoryPct of RAM
 *   ├── axfbuilds-regular.slice           regular lane: CPUWeight/IOWeight = (100 - emergencyShare) %
 *   │   └── axf-slot-r-<run>.scope        one child cgroup per slot, equal CPUWeight: the regular share splits evenly
 *   └── axfbuilds-emergency.slice         emergency lane: CPUWeight/IOWeight = emergencyShare %, MemoryLow = its share
 *       └── axf-slot-e-<run>.scope        of MemoryHigh (reclaimed last)
 *
 * The lane weights only bite while both lanes have work: with no emergency build running the regular lane gets the
 * whole parent, so shares go back to even by themselves (cgroup v2 weights are work-conserving). MemoryHigh slows and
 * reclaims instead of killing, MemoryMax stays infinity: nothing is ever killed for load. Turning the throttle off
 * lifts the limits (CPUQuota / MemoryHigh = infinity); builds still run in their slots so the live view keeps working.
 *
 * Systemd owns the tree (transient slices + `systemd-run --scope`); nothing writes cgroup files by hand. Changes are
 * `systemctl set-property --runtime`, applied live to running builds, never restarting them; `apply` runs again at
 * every launch, so a reboot or a lost slice heals itself.
 *
 *   node deploy/build-throttle.mjs apply [--data <dir>] [--json]      read the settings, write the limits (root)
 *   node deploy/build-throttle.mjs plan [--data <dir>]                what apply would set (no writes)
 *   node deploy/build-throttle.mjs status [--sample-ms 800]           live use per lane and slot (any user; cgroupfs read)
 *   node deploy/build-throttle.mjs prefix --name <run> [--lane regular|emergency]
 *                                                                      the argv prefix that starts a run in its slot,
 *                                                                      one word per line; nothing when unavailable
 *
 * Settings: the host service's settings (deploy/host-services/services/build-throttle.json → settings; saved per key in
 * <data>/host-services/build-throttle/settings.json by the host API). The slot counts are Build Studio's (they gate its
 * queue); this file only shapes the load. AXF_THROTTLE=off makes `prefix` print nothing (runs go unwrapped).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '..');
export const MANIFEST = join(ROOT, 'deploy/host-services/services/build-throttle.json');
export const PARENT = 'axfbuilds.slice';
export const LANES = Object.freeze({ regular: 'axfbuilds-regular.slice', emergency: 'axfbuilds-emergency.slice' });
export const CGROOT = process.env.AXF_CGROUP_ROOT || '/sys/fs/cgroup';
const UNIT_RE = /^[A-Za-z0-9:_.-]{1,200}$/;

/** The manifest's settings with their defaults: { key: { type, default, min, max, title } }. */
export function settingDecls() {
  try { return JSON.parse(readFileSync(MANIFEST, 'utf8')).settings || {}; } catch { return {}; }
}

/** Where the shared data folder is: --data, AXF_HOST_DATA, the host env file's AXHUB_PROJECTS_DIR, else <root>/_data. */
export function dataDir(arg = '') {
  if (arg) return arg;
  if (process.env.AXF_HOST_DATA) return process.env.AXF_HOST_DATA;
  try {
    const p = /^AXHUB_PROJECTS_DIR=(.+)$/m.exec(readFileSync('/etc/axf-host/env', 'utf8'))?.[1]?.trim();
    if (p) return join(p, 'amberx-axf/_data');
  } catch { /* not a host with host services */ }
  return join(ROOT, '_data');
}

/** The saved settings merged over the defaults; a saved value of the wrong type or out of range falls back. */
export function readSettings(data = dataDir(), decls = settingDecls()) {
  let saved = {};
  try { saved = JSON.parse(readFileSync(join(data, 'host-services/build-throttle/settings.json'), 'utf8')) || {}; } catch { /* none saved yet */ }
  const out = {};
  for (const [k, d] of Object.entries(decls)) {
    const v = saved[k];
    const ok = d.type === 'boolean' ? typeof v === 'boolean' : Number.isInteger(v) && (d.min === undefined || v >= d.min) && (d.max === undefined || v <= d.max);
    out[k] = ok ? v : d.default;
  }
  return out;
}

/**
 * What the slices get, from the settings and the box (pure): { units: [{ unit, props: { Prop: value } }], summary }.
 * facts = { cpus, memBytes }.
 */
export function plan(s, facts = { cpus: cpus().length, memBytes: totalmem() }) {
  const on = s.enabled !== false;
  const share = Math.min(95, Math.max(50, Number(s.emergencyShare) || 80));
  const quotaPct = Math.max(1, Math.round((Number(s.cpuPct) || 75) * facts.cpus));
  const memHigh = Math.floor((facts.memBytes * (Number(s.memoryPct) || 70)) / 100);
  const w = (pct) => String(Math.max(1, Math.min(10000, Math.round(pct * 100))));
  const emLow = on ? Math.floor((memHigh * share) / 100) : 0;
  return {
    units: [
      { unit: PARENT, props: { CPUQuota: on ? `${quotaPct}%` : 'infinity', MemoryHigh: on ? String(memHigh) : 'infinity', MemoryMax: 'infinity', CPUWeight: '100' } },
      { unit: LANES.regular, props: { CPUWeight: w(100 - share), IOWeight: w(100 - share), MemoryLow: '0' } },
      { unit: LANES.emergency, props: { CPUWeight: w(share), IOWeight: w(share), MemoryLow: String(emLow) } },
    ],
    summary: { on, cpuPct: s.cpuPct, cpus: facts.cpus, cpuQuotaPct: on ? quotaPct : null, memoryPct: s.memoryPct, memoryHighBytes: on ? memHigh : null, memBytes: facts.memBytes, emergencyShare: share, emergencyMemoryLowBytes: emLow },
  };
}

/** Can this host run builds in slots? (cgroup v2 mounted, systemd running, root for writes.) */
export function support() {
  const why = [];
  if (!existsSync(join(CGROOT, 'cgroup.controllers'))) why.push('cgroup v2 is not mounted');
  if (!existsSync('/run/systemd/system')) why.push('systemd is not running');
  const root = typeof process.getuid === 'function' && process.getuid() === 0;
  return { ok: why.length === 0, root, why };
}

function systemctl(args) {
  return execFileSync('systemctl', args, { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Write the plan (root): start the slices (idempotent; never stop one, that would stop the builds in it), then
 *  set-property --runtime on each. Running builds feel it at once. */
export function apply({ data = dataDir(), quiet = false } = {}) {
  const sup = support();
  if (!sup.ok) return { ok: false, applied: false, why: sup.why.join('; ') };
  if (!sup.root) return { ok: false, applied: false, why: 'apply needs root (the host service runs it through axf-task throttle-apply)' };
  const s = readSettings(data);
  const p = plan(s);
  const errors = [];
  try { systemctl(['start', PARENT, LANES.regular, LANES.emergency]); } catch (e) { errors.push(`start: ${String(e.stderr || e.message).trim().slice(0, 200)}`); }
  for (const u of p.units) {
    try { systemctl(['set-property', '--runtime', u.unit, ...Object.entries(u.props).map(([k, v]) => `${k}=${v}`)]); } catch (e) { errors.push(`${u.unit}: ${String(e.stderr || e.message).trim().slice(0, 200)}`); }
  }
  const out = { ok: errors.length === 0, applied: true, settings: s, ...p.summary, errors, at: new Date().toISOString() };
  if (!quiet) process.stdout.write(`${JSON.stringify(out)}\n`);
  return out;
}

/** The unit name of a run's slot: axf-slot-<r|e>-<run>-<pid>.scope (unique per launch). */
export function slotUnit(name, lane, pid = process.pid) {
  const safe = String(name || 'run').replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'run';
  return `axf-slot-${lane === 'emergency' ? 'e' : 'r'}-${safe}-${pid}`;
}

/** The argv that starts a run in its slot (empty when the host can't, or AXF_THROTTLE=off). */
export function prefix(name, lane = 'regular', env = process.env) {
  if (env.AXF_THROTTLE === 'off') return [];
  const sup = support();
  if (!sup.ok || !sup.root) return [];
  try { execFileSync('systemd-run', ['--version'], { stdio: 'ignore', timeout: 5000 }); } catch { return []; }
  const ln = lane === 'emergency' ? 'emergency' : 'regular';
  const unit = slotUnit(name, ln);
  if (!UNIT_RE.test(unit)) return [];
  return ['systemd-run', '--scope', '--quiet', '--collect', `--slice=${LANES[ln]}`, `--unit=${unit}`, '-p', 'CPUWeight=100', '-p', 'IOWeight=100', '--'];
}

// ------------------------------------------------------------------ live view (reads cgroupfs only)

const rd = (p) => { try { return readFileSync(p, 'utf8').trim(); } catch { return ''; } };
const num = (v) => (v === '' || v === 'max' ? null : Number(v));
function kv(text) { const o = {}; for (const l of text.split('\n')) { const [k, v] = l.split(/\s+/); if (k) o[k] = Number(v); } return o; }
function psi(text) {
  const some = /^some avg10=([\d.]+) avg60=([\d.]+)/m.exec(text);
  const full = /^full avg10=([\d.]+)/m.exec(text);
  return { some10: some ? Number(some[1]) : 0, some60: some ? Number(some[2]) : 0, full10: full ? Number(full[1]) : 0 };
}

/** One reading of a cgroup: cumulative CPU, throttling counters, memory, pressure. */
export function readGroup(dir) {
  const cpu = kv(rd(join(dir, 'cpu.stat')));
  const max = rd(join(dir, 'cpu.max')).split(/\s+/);
  const ev = kv(rd(join(dir, 'memory.events')));
  return {
    usageUsec: cpu.usage_usec || 0, nrThrottled: cpu.nr_throttled || 0, throttledUsec: cpu.throttled_usec || 0,
    cpuMax: max[0] && max[0] !== 'max' ? { quota: Number(max[0]), period: Number(max[1] || 100000) } : null,
    weight: num(rd(join(dir, 'cpu.weight'))), memCurrent: num(rd(join(dir, 'memory.current'))) || 0,
    memHigh: num(rd(join(dir, 'memory.high'))), memLow: num(rd(join(dir, 'memory.low'))), memHighEvents: ev.high || 0,
    cpuPressure: psi(rd(join(dir, 'cpu.pressure'))), memPressure: psi(rd(join(dir, 'memory.pressure'))),
    procs: rd(join(dir, 'cgroup.procs')).split('\n').filter(Boolean).length,
  };
}

/** Each slot under a lane: { unit, run, lane, dir }. */
export function listSlots(cgroot = CGROOT) {
  const out = [];
  for (const [lane, slice] of Object.entries(LANES)) {
    const dir = join(cgroot, PARENT, slice);
    let names = [];
    try { names = readdirSync(dir).filter((n) => n.endsWith('.scope') && statSync(join(dir, n)).isDirectory()); } catch { /* lane not made yet */ }
    for (const n of names) {
      const m = /^axf-slot-[re]-(.+)-(\d+)\.scope$/.exec(n);
      out.push({ unit: n, run: m ? m[1] : n.replace(/\.scope$/, ''), lane, dir: join(dir, n) });
    }
  }
  return out;
}

/**
 * The live view from two readings `ms` apart (pure over the readings): per group CPU % of one core x cpus (0-100 of the
 * box), memory, its share, and whether throttling bites (cpu.max throttled in the window, memory.high hit, or pressure).
 */
export function liveView(a, b, ms, facts, meta = {}) {
  const box = Math.max(1, facts.cpus) * ms * 1000;
  const one = (x, y) => {
    const cpuPct = Math.max(0, Math.min(100, ((y.usageUsec - x.usageUsec) / box) * 100));
    const throttledCpu = y.nrThrottled > x.nrThrottled;
    const memHit = y.memHighEvents > x.memHighEvents;
    const pressure = Math.max(y.cpuPressure.some10, y.memPressure.some10);
    return { cpuPct: Math.round(cpuPct * 10) / 10, memBytes: y.memCurrent, memHighBytes: y.memHigh, memLowBytes: y.memLow, weight: y.weight, procs: y.procs,
      cpuQuotaPct: y.cpuMax ? Math.round((y.cpuMax.quota / y.cpuMax.period / Math.max(1, facts.cpus)) * 1000) / 10 : null,
      throttling: throttledCpu || memHit || pressure >= 10, why: [throttledCpu && 'cpu cap', memHit && 'memory cap', pressure >= 10 && `pressure ${pressure.toFixed(0)}%`].filter(Boolean),
      cpuPressure10: y.cpuPressure.some10, memPressure10: y.memPressure.some10 };
  };
  const lanes = {};
  for (const ln of Object.keys(LANES)) if (a.lanes[ln] && b.lanes[ln]) lanes[ln] = one(a.lanes[ln], b.lanes[ln]);
  const slots = [];
  for (const [unit, y] of Object.entries(b.slots)) {
    const x = a.slots[unit] || y;
    const m = meta[unit] || {};
    slots.push({ unit, run: m.run || unit, lane: m.lane || 'regular', ...one(x, y) });
  }
  // the share each slot gets right now: its lane's share (when both lanes have work), split evenly inside the lane
  const busy = { regular: slots.filter((s) => s.lane === 'regular').length, emergency: slots.filter((s) => s.lane === 'emergency').length };
  const wsum = (busy.regular ? lanes.regular?.weight || 0 : 0) + (busy.emergency ? lanes.emergency?.weight || 0 : 0);
  for (const s of slots) {
    const lw = lanes[s.lane]?.weight || 0;
    s.sharePct = wsum && busy[s.lane] ? Math.round(((lw / wsum) / busy[s.lane]) * 1000) / 10 : 0;
  }
  return { parent: a.parent && b.parent ? one(a.parent, b.parent) : null, lanes, slots, busy };
}

function sample(cgroot) {
  const slots = listSlots(cgroot);
  const parentDir = join(cgroot, PARENT);
  return {
    parent: existsSync(parentDir) ? readGroup(parentDir) : null,
    lanes: Object.fromEntries(Object.entries(LANES).filter(([, s]) => existsSync(join(parentDir, s))).map(([ln, s]) => [ln, readGroup(join(parentDir, s))])),
    slots: Object.fromEntries(slots.map((s) => [s.unit, readGroup(s.dir)])),
    meta: Object.fromEntries(slots.map((s) => [s.unit, s])),
  };
}

/** The live view: two readings `ms` apart, plus what the box is. Reads only; any user may run it. */
export async function status({ ms = 800, cgroot = CGROOT, data } = {}) {
  const facts = { cpus: cpus().length, memBytes: totalmem() };
  const sup = support();
  const settings = readSettings(data || dataDir());
  const planned = plan(settings, facts).summary;
  if (!existsSync(join(cgroot, PARENT))) return { ok: true, ready: false, support: sup, settings, planned, facts, note: 'no build has run in a slot yet (the parent slice is made by the first apply or launch)', parent: null, lanes: {}, slots: [], busy: { regular: 0, emergency: 0 }, at: new Date().toISOString() };
  const a = sample(cgroot);
  await new Promise((r) => setTimeout(r, Math.max(100, Math.min(5000, ms))));
  const b = sample(cgroot);
  return { ok: true, ready: true, support: sup, settings, planned, facts, ...liveView(a, b, ms, facts, b.meta), at: new Date().toISOString() };
}

// ------------------------------------------------------------------ CLI

function arg(argv, name, dflt = '') { const i = argv.indexOf(name); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : dflt; }

async function main(argv) {
  const cmd = argv[0];
  if (cmd === 'apply') { const r = apply({ data: arg(argv, '--data') || dataDir() }); process.exitCode = r.ok ? 0 : 1; return; }
  if (cmd === 'plan') { process.stdout.write(`${JSON.stringify(plan(readSettings(arg(argv, '--data') || dataDir())), null, 1)}\n`); return; }
  if (cmd === 'status') { process.stdout.write(`${JSON.stringify(await status({ ms: Number(arg(argv, '--sample-ms', '800')) || 800 }))}\n`); return; }
  if (cmd === 'prefix') { for (const w of prefix(arg(argv, '--name', 'run'), arg(argv, '--lane', 'regular'))) process.stdout.write(`${w}\n`); return; }
  process.stderr.write('usage: build-throttle.mjs apply | plan | status [--sample-ms n] | prefix --name <run> [--lane regular|emergency]\n');
  process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
