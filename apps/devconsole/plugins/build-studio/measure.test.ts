/**
 * What a build step really uses is measured and kept: CPU, memory and time.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/measure.test.ts
 *
 * The machine is made up (`MeasureSys` with answers written here) and so are the timers and the clock, so every look
 * happens when the test says. One part at the end runs a real process through the real VPS runner and the real /proc.
 *
 * Fails when:
 *   - a step on the VPS does not write exactly one row with its CPU (average and most at once), its most memory, its
 *     time, its model, where it ran and the size of the machine
 *   - a failed, stopped or timed-out step writes no row, or a step back in line writes one
 *   - a step on a pod does not take the numbers its runner reports, or is not marked time only when it gives none
 *   - an error in measuring (the machine cannot be read, a look throws, the row cannot be written, the start itself
 *     throws) throws, or fails or holds up the step
 *   - a sampler or a timer is left after the step ends, or a look after the end is counted
 *   - a real step's processes (one that left the group included) are not measured from /proc
 */
import * as Dispatch from './dispatch';
import * as Me from './measure';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
const GB = 1024 ** 3;

async function main() {
  let failed = 0;
  let passed = 0;
  const check = (name: string, ok: unknown, detail: unknown = '') => {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}` : ''}`);
  };

  /** A made-up machine, clock and timers: `tick(ms)` moves the clock and runs what is due. */
  const world = (o: { looks?: Array<Me.Proc[] | Error>; machine?: Me.Machine | null | Error; write?: (u: Me.StepUse) => unknown; machineOf?: Me.MeasureOptions['machineOf'] } = {}) => {
    let t = Date.parse('2027-01-02T10:00:00.000Z');
    let n = 0;
    const due = new Map<number, { at: number; fn: () => void }>();
    const rows: Me.StepUse[] = [];
    const notes: string[] = [];
    const watched: Array<[string, number]> = [];
    let looked = 0;
    const looks = o.looks ?? [];
    const sys: Me.MeasureSys = {
      machine: () => { if (o.machine instanceof Error) throw o.machine; return o.machine === undefined ? { cores: 8, memGb: 32 } : o.machine; },
      watch: (mark, since) => { watched.push([mark, since]); return async () => { const a = looks[Math.min(looked++, looks.length - 1)] ?? []; if (a instanceof Error) throw a; return a; }; },
    };
    const measure = Me.createMeasure({
      sys, now: () => t, sampleMs: 5000, firstMs: 500, note: (l) => notes.push(l),
      write: o.write ?? ((u) => { rows.push(u); }),
      timers: { set: (fn, ms) => { due.set(++n, { at: t + ms, fn }); return n; }, clear: (h) => { due.delete(h as number); } },
      ...(o.machineOf ? { machineOf: o.machineOf } : {}),
    });
    const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
    const tick = async (ms: number) => {
      const end = t + ms;
      for (;;) {
        const next = [...due.entries()].filter(([, d]) => d.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        t = next[1].at; due.delete(next[0]); next[1].fn();
        await settle();
      }
      t = end;
    };
    return { measure, tick, rows, notes, watched, timers: () => due.size, looked: () => looked };
  };
  const job = (step: string, more: Record<string, unknown> = {}) => ({ id: `b/${step}`, build: 'b', step, repo: 'r', branch: `claude/b-${step}`, brief: 'Do it', model: 'fable', ...more });
  const VPS: Dispatch.Placed = { where: 'vps', said: 'VPS', pod: '', podName: '' };
  const POD: Dispatch.Placed = { where: 'runpod', said: 'RunPod', pod: 'pod7', podName: 'axf-build-1' };
  const p = (pid: number, cpuSeconds: number, memGb: number): Me.Proc => ({ pid, cpuSeconds, memBytes: memGb * GB });

  /* ---------------------------------------------------------------- the sums */
  {
    const tl = Me.createTally();
    tl.add([p(1, 1, 0.5)], 1000);
    tl.add([p(1, 3, 0.5), p(2, 8, 1.5)], 6000);      // 10 CPU seconds more in 5 s: 2 cores at once
    tl.add([p(1, 12, 0.25)], 11000);                 // a child ended and was waited for: its time is its parent's now
    tl.add([], 16000);                               // all gone: the total does not go back
    const s = tl.sum(20);
    check('the looks are summed up: the total CPU over the time, the biggest rise as the most cores, the most memory', tl.samples === 4 && s.cpuCores === 0.6 && s.cpuPeak === 2 && s.memGb === 2, s);
    check('no looks = nothing, never a made-up number', JSON.stringify(Me.createTally().sum(10)) === JSON.stringify({ cpuCores: 0, cpuPeak: 0, memGb: 0 }));
    check('a machine with no cores or no memory named is no machine; a GPU is said', Me.machineOf({ cores: 4 }) === null && Me.machineOf(null) === null && Me.machineOf({ vcpu: 8, memoryGb: 30, gpus: 1 })?.gpu === true);
    check('a runner that reports no numbers reports nothing', Me.usageOfRunner(undefined) === null && Me.usageOfRunner({ seconds: 9 }) === null && Me.usageOfRunner({ cpuCores: 1.5, memBytes: 2 * GB })?.memGb === 2);
  }

  /* ---------------------------------------------------------------- a step on the VPS: one row, CPU, memory, time */
  {
    const w = world({ looks: [[p(10, 0.2, 0.3)], [p(10, 4.2, 0.8), p(11, 6, 1.2)], [p(10, 14.5, 0.4)]] });
    const run = w.measure.start(job('s1', { attempt: 2 }), VPS);
    check('a step on the VPS is sampled from its start, by its marker', JSON.stringify(w.measure.sampling()) === '["b/s1"]' && w.timers() === 1);
    await w.tick(12_000);                            // looks at 0.5 s, 5.5 s, 10.5 s
    check('it is looked at at a light interval, not more', w.looked() === 3 && w.watched.length === 1 && w.watched[0]![0] === 'b-s1', [w.looked(), w.watched]);
    run.end({ state: 'done' });
    await w.measure.idle();
    const r = w.rows[0]!;
    check('a step on the VPS writes one row with CPU, memory and time', w.rows.length === 1 && r.cpuCores === r3(14.5 / 12) && r.cpuPeak === 2 && r.memGb === 2 && r.seconds === 12 && r.timeOnly === false && r.samples === 3, r);
    check('the row says the step, its model, where it ran, the size of the machine and how it ended', r.build === 'b' && r.step === 's1' && r.attempt === 2 && r.model === 'fable' && r.where === 'vps' && r.pod === undefined && r.machine?.cores === 8 && r.machine.memGb === 32 && r.ended === 'done' && r.at === '2027-01-02T10:00:12.000Z' && r.$axf === Me.MEASURE_SCHEMA, r);
    check('no sampler is left after the step ends: no timer, nothing sampling', w.timers() === 0 && w.measure.sampling().length === 0);
    await w.tick(60_000);
    run.end({ state: 'failed' });
    await w.measure.idle();
    check('and nothing looks again or writes again afterwards, whatever is called', w.looked() === 3 && w.rows.length === 1 && w.notes.length === 0, [w.looked(), w.rows.length, w.notes]);
  }

  /* ---------------------------------------------------------------- however it ends */
  for (const state of ['failed', 'stopped', 'timeout'] as const) {
    const w = world({ looks: [[p(10, 1, 0.5)], [p(10, 3, 0.5)]] });
    const run = w.measure.start(job('s2'), VPS);
    await w.tick(6000);
    run.end({ state });
    await w.measure.idle();
    check(`a ${state} step still writes its row`, w.rows.length === 1 && w.rows[0]!.ended === state && w.rows[0]!.cpuCores === 0.5 && w.rows[0]!.memGb === 0.5 && w.rows[0]!.seconds === 6 && w.timers() === 0, w.rows);
  }
  {
    const w = world({ looks: [[p(10, 1, 0.5)]] });
    const run = w.measure.start(job('s2'), VPS);
    await w.tick(1000);
    run.end({ state: 'back' });
    await w.measure.idle();
    check('a step that goes back in line never ended: no row, and its sampler is ended all the same', w.rows.length === 0 && w.timers() === 0 && w.measure.sampling().length === 0);
    const w2 = world({ looks: [[p(10, 1, 0.5)]] });
    w2.measure.start(job('s2'), VPS).end(null);
    await w2.measure.idle();
    check('a step that ended before the first look is time only, and says so', w2.rows.length === 1 && w2.rows[0]!.timeOnly === true && w2.rows[0]!.cpuCores === 0 && w2.rows[0]!.memGb === 0 && w2.rows[0]!.seconds > 0 && w2.rows[0]!.ended === 'failed' && w2.looked() === 0, w2.rows);
  }

  /* ---------------------------------------------------------------- a step on a pod */
  {
    const w = world();
    const run = w.measure.start(job('s3'), POD);
    check('a step on a pod is not sampled from here', w.timers() === 0 && w.measure.sampling().length === 0 && w.watched.length === 0);
    await w.tick(90_000);
    run.end({ state: 'done', usage: { cpuCores: 2.5, cpuPeak: 6, memGb: 5.25, seconds: 80, machine: { cores: 16, memGb: 62 } } });
    await w.measure.idle();
    const r = w.rows[0]!;
    check('a step on a pod takes the numbers the pod\'s runner reports', w.rows.length === 1 && r.where === 'pod' && r.pod === 'pod7' && r.cpuCores === 2.5 && r.cpuPeak === 6 && r.memGb === 5.25 && r.seconds === 80 && r.timeOnly === false && r.machine?.cores === 16 && r.model === 'fable' && r.samples === 0, r);

    const w2 = world({ machineOf: () => ({ cores: 4, memGb: 15 }) });
    const run2 = w2.measure.start(job('s3'), POD);
    await w2.tick(90_000);
    run2.end({ state: 'failed' });
    await w2.measure.idle();
    const r2 = w2.rows[0]!;
    check('when the runner gives none, the measurement is time only: the time measured here, no made-up CPU or memory', w2.rows.length === 1 && r2.timeOnly === true && r2.seconds === 90 && r2.cpuCores === 0 && r2.cpuPeak === 0 && r2.memGb === 0 && r2.where === 'pod' && r2.ended === 'failed' && r2.machine?.cores === 4, r2);
  }

  /* ---------------------------------------------------------------- measuring goes wrong: the step goes on */
  {
    const w = world({ looks: [new Error('no /proc here')] });
    const run = w.measure.start(job('s4'), VPS);
    await w.tick(30_000);
    check('a look that keeps going wrong ends the sampler and is noted once', w.looked() === Me.SAMPLE_ERRORS_MAX && w.timers() === 0 && w.measure.sampling().length === 0 && w.notes.length === 1 && /no longer sampled/.test(w.notes[0]!), [w.looked(), w.notes]);
    let threw = false;
    try { run.end({ state: 'done' }); } catch { threw = true; }
    await w.measure.idle();
    check('the step still ends and its row is time only', !threw && w.rows.length === 1 && w.rows[0]!.timeOnly === true && w.rows[0]!.seconds === 30, w.rows);

    const w2 = world({ looks: [[p(1, 1, 1)], new Error('once'), [p(1, 3, 1)]] });
    const run2 = w2.measure.start(job('s4'), VPS);
    await w2.tick(11_000);
    run2.end({ state: 'done' });
    await w2.measure.idle();
    check('one look that goes wrong is passed over and the sampling goes on', w2.rows[0]?.samples === 2 && w2.rows[0]!.timeOnly === false && w2.notes.length === 0, [w2.rows, w2.notes]);

    const w3 = world({ looks: [[p(1, 1, 1)]], write: () => { throw new Error('Postgres is away'); }, machine: new Error('no size') });
    const run3 = w3.measure.start(job('s4'), VPS);
    await w3.tick(1000);
    let threw3 = false;
    try { run3.end({ state: 'done' }); } catch { threw3 = true; }
    await w3.measure.idle();
    check('a row that cannot be written, or a machine that cannot be sized, is noted and nothing throws', !threw3 && w3.notes.some((l) => /not kept \(Postgres is away\)/.test(l)) && w3.notes.some((l) => /size could not be read/.test(l)) && w3.timers() === 0, w3.notes);

    let never: (() => void) | null = null;
    const w4 = world({ looks: [[p(1, 1, 1)]], write: () => new Promise<void>((done) => { never = done; }) });
    const run4 = w4.measure.start(job('s4'), VPS);
    await w4.tick(1000);
    run4.end({ state: 'done' });   // answers at once: the write has not even been asked for yet
    const asked = never !== null;
    await Promise.resolve(); await Promise.resolve();
    check('ending a step does not wait for its row to be written', !asked && typeof never === 'function' && w4.timers() === 0);
    (never as any)?.();
    await w4.measure.idle();

    const notes: string[] = [];
    const broken = Me.createMeasure({ write: () => undefined, note: (l) => notes.push(l), timers: { set: () => { throw new Error('no timers'); }, clear: () => undefined } });
    let threw5 = false;
    try { broken.start(job('s4'), VPS).end({ state: 'done' }); } catch { threw5 = true; }
    check('measuring that cannot even start is noted, and starting and ending still do not throw', !threw5 && notes.length === 1 && /could not start/.test(notes[0]!) && broken.sampling().length === 0, notes);
  }

  /* ---------------------------------------------------------------- a real step, the real /proc */
  const fs: any = await import('node:fs');
  if (fs.existsSync('/proc/self/stat')) {
    const rows: Me.StepUse[] = [];
    const notes: string[] = [];
    const measure = Me.createMeasure({ write: (u) => { rows.push(u); }, note: (l) => notes.push(l), sampleMs: 150, firstMs: 50 });
    const vps = Dispatch.createVpsRunner({ graceMs: 300 });
    // the step burns CPU for a while and holds 40 MB; one child of it leaves the group and holds 80 MB more
    const child = 'const b=Buffer.alloc(80*1024*1024,1);setTimeout(()=>process.exit(b[0]===1?0:1),1500)';
    const script = `const {spawn}=require("node:child_process");spawn(process.execPath,["-e",${JSON.stringify(child)}],{detached:true,stdio:"ignore"}).unref();const b=Buffer.alloc(40*1024*1024,1);const e=Date.now()+1800;while(Date.now()<e);process.exit(b[0]===1?0:1)`;
    const j = { ...job('real'), id: `measure-test-${proc.pid}/real`, argv: [proc.execPath, '-e', script] };
    const run = measure.start(j, VPS);
    const end = await vps.run(j, { keys: {}, onStop: () => undefined });
    run.end(end);
    await measure.idle();
    const r = rows[0];
    // the step alone holds about 0.085 GB; with the child that left its group, about 0.2 GB
    check('a real step on this machine is measured from /proc: CPU, memory and time, its whole group and what left it', end.state === 'done' && rows.length === 1 && !!r && r.timeOnly === false && r.samples >= 1 && r.cpuCores > 0.2 && r.cpuPeak >= r.cpuCores && r.memGb > 0.16 && r.memGb < 2 && r.seconds > 1.5 && r.seconds < 30 && (r.machine?.cores ?? 0) >= 1 && notes.length === 0, [end, r, notes]);
    check('and its sampler is gone with it', measure.sampling().length === 0);
  }

  /* ---------------------------------------------------------------- the VPS, when the host ran the step: what the host reports */
  {
    // no look from here ever caught the step (the host started it where the console cannot see its processes)
    const w = world({ looks: [[]], machine: { cores: 2, memGb: 4 } });
    const told = { cpuCores: 0.8, cpuPeak: 2.5, memGb: 1.7, seconds: 300, machine: { cores: 4, memGb: 16 } };
    const run = w.measure.start(job('host1', { model: 'opus' }), VPS);
    run.end({ state: 'done', usage: told });
    await w.measure.idle();
    const row = w.rows[0]!;
    check('a VPS step no look caught takes what the host reports with its end: the numbers, the time and the machine', w.rows.length === 1 && row.where === 'vps' && !row.timeOnly && row.cpuCores === 0.8 && row.cpuPeak === 2.5 && row.memGb === 1.7 && row.seconds === 300
      && same(row.machine, { cores: 4, memGb: 16 }) && row.model === 'opus' && row.ended === 'done' && row.samples === 0, row);

    const none = world({ looks: [[]] });
    const r2 = none.measure.start(job('host2'), VPS);
    await none.tick(7000);
    r2.end({ state: 'failed' });
    await none.measure.idle();
    check('with nothing reported either it is time only, with the model and this machine\'s size kept', none.rows.length === 1 && none.rows[0]!.timeOnly === true && none.rows[0]!.cpuCores === 0 && none.rows[0]!.seconds === 7 && none.rows[0]!.model === 'fable'
      && same(none.rows[0]!.machine, { cores: 8, memGb: 32 }) && none.rows[0]!.ended === 'failed', none.rows[0]);

    // looks from here did catch it: what was sampled here stands, whatever came with the end
    const seen = world({ looks: [[p(10, 1, 1)], [p(10, 6, 2)]] });
    const r3s = seen.measure.start(job('host3'), VPS);
    await seen.tick(6000);
    r3s.end({ state: 'done', usage: told });
    await seen.measure.idle();
    check('a VPS step that was sampled here keeps what was sampled here', seen.rows.length === 1 && seen.rows[0]!.samples === 2 && seen.rows[0]!.memGb === 2 && seen.rows[0]!.cpuCores !== 0.8 && same(seen.rows[0]!.machine, { cores: 8, memGb: 32 }), seen.rows[0]);
  }

  console.log(`build-studio measure: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}
const r3 = (n: number): number => Math.round(n * 1000) / 1000;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// a test that stops half way (something it waits for never comes) must fail, not end quietly
let finished = false;
proc.on('exit', (code: number) => { if (!finished && code === 0) { console.error('FAIL the test ended before its last check'); proc.exitCode = 1; } });
main().then(() => { finished = true; }).catch((e) => { console.error(e); proc.exit(1); });
