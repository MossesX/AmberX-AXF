#!/usr/bin/env node
/**
 * Tests for deploy/build-throttle.mjs (the load governor for build slots): the plan the slices get from the settings,
 * the live view from two cgroup readings (a fake cgroupfs), the slot unit names, the settings fallback, and that the
 * launcher and the host service use it. Nothing here touches systemd.
 *
 *   node deploy/build-throttle.test.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as T from './build-throttle.mjs';

let n = 0;
const t = (name, fn) => { fn(); n += 1; console.log(`  ✓ ${name}`); };
const facts = { cpus: 8, memBytes: 32 * 2 ** 30 };
const D = T.settingDecls();

console.log('build-throttle');
t('the manifest declares the four settings with their defaults', () => {
  assert.deepEqual(Object.keys(D), ['enabled', 'cpuPct', 'memoryPct', 'emergencyShare']);
  assert.deepEqual(Object.fromEntries(Object.entries(D).map(([k, d]) => [k, d.default])), { enabled: true, cpuPct: 75, memoryPct: 70, emergencyShare: 80 });
});
t('plan: the parent gets the CPU cap (of every core) and memory.high, never memory.max', () => {
  const p = T.plan({ enabled: true, cpuPct: 50, memoryPct: 50, emergencyShare: 80 }, facts);
  const parent = p.units.find((u) => u.unit === T.PARENT).props;
  assert.equal(parent.CPUQuota, '400%');
  assert.equal(parent.MemoryHigh, String(16 * 2 ** 30));
  assert.equal(parent.MemoryMax, 'infinity');
});
t('plan: the emergency lane gets its share of the weight and memory.low; regular the rest', () => {
  const p = T.plan({ enabled: true, cpuPct: 50, memoryPct: 50, emergencyShare: 80 }, facts);
  const em = p.units.find((u) => u.unit === T.LANES.emergency).props;
  const reg = p.units.find((u) => u.unit === T.LANES.regular).props;
  assert.equal(Number(em.CPUWeight) / (Number(em.CPUWeight) + Number(reg.CPUWeight)), 0.8);
  assert.equal(em.IOWeight, em.CPUWeight);
  assert.equal(Number(em.MemoryLow), Math.floor(16 * 2 ** 30 * 0.8));
  assert.equal(reg.MemoryLow, '0');
});
t('plan: off lifts the caps (infinity) but keeps the lanes', () => {
  const p = T.plan({ enabled: false, cpuPct: 50, memoryPct: 50, emergencyShare: 80 }, facts);
  const parent = p.units.find((u) => u.unit === T.PARENT).props;
  assert.equal(parent.CPUQuota, 'infinity');
  assert.equal(parent.MemoryHigh, 'infinity');
  assert.equal(p.units.length, 3);
  assert.equal(p.summary.on, false);
});
t('readSettings: saved values win, a wrong type or out-of-range value falls back to the default', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bt-'));
  mkdirSync(join(dir, 'host-services/build-throttle'), { recursive: true });
  writeFileSync(join(dir, 'host-services/build-throttle/settings.json'), JSON.stringify({ cpuPct: 40, memoryPct: 500, emergencyShare: '90', enabled: false }));
  assert.deepEqual(T.readSettings(dir), { enabled: false, cpuPct: 40, memoryPct: 70, emergencyShare: 80 });
  assert.deepEqual(T.readSettings(join(dir, 'none')), { enabled: true, cpuPct: 75, memoryPct: 70, emergencyShare: 80 });
});
t('slot units: lane letter, a safe run name and the pid', () => {
  assert.equal(T.slotUnit('axf-build x/y', 'emergency', 42), 'axf-slot-e-axf-build-x-y-42');
  assert.equal(T.slotUnit('', 'regular', 7), 'axf-slot-r-run-7');
});
t('prefix: AXF_THROTTLE=off starts runs unwrapped', () => {
  assert.deepEqual(T.prefix('x', 'regular', { AXF_THROTTLE: 'off' }), []);
});

// a fake cgroupfs with one regular and one emergency slot
const root = mkdtempSync(join(tmpdir(), 'cg-'));
const group = (dir, { usage, thr = 0, mem = 0, high = 0, weight = 100, max = 'max 100000', psi = 0 }) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'cpu.stat'), `usage_usec ${usage}\nnr_throttled ${thr}\nthrottled_usec 0\n`);
  writeFileSync(join(dir, 'cpu.max'), max);
  writeFileSync(join(dir, 'cpu.weight'), String(weight));
  writeFileSync(join(dir, 'memory.current'), String(mem));
  writeFileSync(join(dir, 'memory.high'), 'max');
  writeFileSync(join(dir, 'memory.low'), '0');
  writeFileSync(join(dir, 'memory.events'), `low 0\nhigh ${high}\nmax 0\noom 0\n`);
  writeFileSync(join(dir, 'cpu.pressure'), `some avg10=${psi} avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`);
  writeFileSync(join(dir, 'memory.pressure'), 'some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n');
  writeFileSync(join(dir, 'cgroup.procs'), '1\n2\n');
};
const P = join(root, T.PARENT);
const R = join(P, T.LANES.regular);
const E = join(P, T.LANES.emergency);
group(P, { usage: 0, max: '600000 100000' });
group(R, { usage: 0, weight: 2000 });
group(E, { usage: 0, weight: 8000 });
group(join(R, 'axf-slot-r-axf-a-11.scope'), { usage: 0 });
group(join(E, 'axf-slot-e-pv1-hot-22.scope'), { usage: 0 });
t('listSlots: each slot with its run name and lane', () => {
  const s = T.listSlots(root).map((x) => [x.run, x.lane]);
  assert.deepEqual(s, [['axf-a', 'regular'], ['pv1-hot', 'emergency']]);
});
t('liveView: CPU % of the box between two readings, throttling when the cap or memory.high bites, shares by lane', () => {
  const read = () => ({ parent: T.readGroup(P), lanes: { regular: T.readGroup(R), emergency: T.readGroup(E) },
    slots: Object.fromEntries(T.listSlots(root).map((s) => [s.unit, T.readGroup(s.dir)])), meta: Object.fromEntries(T.listSlots(root).map((s) => [s.unit, s])) });
  const a = read();
  group(P, { usage: 4_000_000, thr: 3, max: '600000 100000' });
  group(join(R, 'axf-slot-r-axf-a-11.scope'), { usage: 800_000 });
  group(join(E, 'axf-slot-e-pv1-hot-22.scope'), { usage: 3_200_000, high: 2, mem: 5 * 2 ** 30 });
  const b = read();
  const v = T.liveView(a, b, 1000, facts, b.meta);
  assert.equal(v.parent.cpuPct, 50);
  assert.equal(v.parent.cpuQuotaPct, 75);
  assert.equal(v.parent.throttling, true);
  assert.deepEqual(v.parent.why, ['cpu cap']);
  const hot = v.slots.find((s) => s.run === 'pv1-hot');
  const reg = v.slots.find((s) => s.run === 'axf-a');
  assert.equal(hot.cpuPct, 40);
  assert.equal(hot.throttling, true);
  assert.deepEqual(hot.why, ['memory cap']);
  assert.equal(hot.sharePct, 80);
  assert.equal(reg.sharePct, 20);
  assert.deepEqual(v.busy, { regular: 1, emergency: 1 });
});
t('the launcher starts every run in its slot, and pipeline v1 passes the lane', () => {
  const sh = readFileSync(new URL('./claude-headless.sh', import.meta.url), 'utf8');
  assert.match(sh, /node "\$THROTTLE_JS" prefix --name "\$session" --lane "\$lane"/);
  assert.match(sh, /"\$\{slot\[@\]\}" bash "\$HERE\/claude-headless.sh"/);
  const pv = readFileSync(new URL('../apps/console-web/plugins/pipeline-v1/server/launcher.py', import.meta.url), 'utf8'); // axf-plugin:pipeline-v1
  assert.match(pv, /"--lane", lane/);
});
t('the host service: apply is one fixed root task, status reads cgroupfs as the service user', () => {
  const m = JSON.parse(readFileSync(T.MANIFEST, 'utf8'));
  assert.deepEqual(m.sudo.map((s) => s.cmd), ['/opt/axf/deploy/host-services/bin/axf-task throttle-apply']);
  assert.match(readFileSync(new URL('./host-services/bin/axf-task', import.meta.url), 'utf8'), /throttle-apply\) exec node deploy\/build-throttle\.mjs apply --data "\$DATA"/);
});
console.log(`build-throttle: ${n} ok`);
