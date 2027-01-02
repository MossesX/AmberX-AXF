/**
 * The slot limit the pipeline runs by (slotlimit.ts), against made-up pods, a made-up VPS, made-up spending and
 * Claude accounts, and the RunPod app's real power model.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/slotlimit.test.ts
 *
 * Nothing here reaches RunPod, the VPS or axHub: every answer is made up.
 *
 * Fails when:
 *   - no pods: a step starts anyway, or the reason does not say there is no pod
 *   - one small pod, several different pods: the limit is not the sum of what each pod's power carries, or a pod's
 *     slots are a fixed number
 *   - a GPU pod: its GPU adds a slot
 *   - a pod is lost in the middle of a build: a running step on another pod is ended, a new step starts past the new
 *     limit, the lost pod's step is counted as done or not put back in line, or the limit is not worked out again
 *   - the spending limit or the Claude accounts run out first and the limit or its one-line reason does not say so
 *   - his own number is more than the power can carry and nothing says so, or what would be needed is missing
 *   - going back to automatic does not bring the worked-out number back
 *   - more than 12 steps cannot hold a slot at the same time on RunPod, or the model still stops at 12 there
 *   - the VPS alone: the limit leaves no room for the live apps, goes past the VPS's fixed top, or his own number
 *     takes the apps' room
 *   - a pod is added, changed or stopped and the limit is not worked out again; a source that cannot be read drops
 *     the limit instead of keeping what it last said
 *   - the pipeline's report does not say the number and where it came from
 *   - a power model that answers later (it is asked through the shell) is not waited for, or one that cannot be asked
 *     leaves an old limit in force without saying so
 *   - on the VPS automatic goes over the step slots set by hand, or the hand-set number holds RunPod or his own number
 *   - a step that ran before the console restarted cannot hold its slot again, or is refused
 *   - the setting is kept anywhere but the store it is handed, or slotlimit.ts imports from outside its folder
 */
import { powerModel } from '../runpod/power/model';
import * as Dispatch from './dispatch';
import * as D from './driver';
import * as M from './model';
import { limitReport, slotsReport } from './pipeline';
import { slotsOnPod } from './build-pods';
import {
  AGAIN, SLOT_LIMIT_FRESH_MS, createSlotLimit, startRoom,
  type CanStart, type PoolLook, type PowerAccount, type PowerModel, type PowerPod, type PowerSpending, type PowerStep, type PowerVps, type SlotLimitStore,
} from './slotlimit';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
let passed = 0; let failed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) passed++; else { failed++; console.error(`FAIL ${name}${detail !== '' ? `: ${JSON.stringify(detail)?.slice(0, 700)}` : ''}`); }
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const pod = (id: string, cores: number, memGb: number, more: Partial<PowerPod> = {}): PowerPod => ({ id, name: `pod ${id}`, cores, memGb, perHour: 0.32, ...more });

/** A made-up world: everything the limit is worked out from, changed by the test. */
function world(init: { side?: 'runpod' | 'vps'; pods?: PowerPod[]; vps?: PowerVps | null; store?: boolean } = {}) {
  const w = {
    side: init.side ?? 'runpod' as 'runpod' | 'vps',
    pods: init.pods ?? [] as PowerPod[],
    pool: null as PoolLook | null,
    canStart: null as CanStart | null,
    vps: init.vps ?? null as PowerVps | null,
    steps: [] as PowerStep[],
    spending: null as PowerSpending | null,
    accounts: null as PowerAccount[] | null,
    history: null as unknown,
    broken: new Set<string>(),
    asked: [] as any[],
    clock: Date.parse('2027-01-02T10:00:00Z'),
    rows: new Map<string, unknown>(),
    logs: [] as string[],
  };
  const read = <T>(name: string, f: () => T) => () => { if (w.broken.has(name)) throw new Error(`${name} is not answering`); return f(); };
  const store: SlotLimitStore = {
    slotSetting: async () => w.rows.get('slot-setting') ?? null,
    setSlotSetting: async (s) => { if (M.slotSettingIsDefault(s)) w.rows.delete('slot-setting'); else w.rows.set('slot-setting', JSON.parse(JSON.stringify(s))); },
  };
  const power: PowerModel = (input) => { w.asked.push(input); return powerModel(input as any) as any; };
  const limiter = createSlotLimit({
    power, now: () => w.clock, log: (l) => w.logs.push(l), ...(init.store === false ? {} : { store }),
    sources: {
      side: read('side', () => w.side), pods: read('pods', () => w.pods), buildPods: read('buildPods', () => w.pool), canStart: read('canStart', () => w.canStart),
      vps: read('vps', () => w.vps), steps: read('steps', () => w.steps), spending: read('spending', () => w.spending),
      accounts: read('accounts', () => w.accounts), history: read('history', () => w.history),
    },
  });
  return Object.assign(w, { limiter });
}

/** A build with `n` steps that touch a file each, the first `running` of them running. */
function docWith(n: number, running: number) {
  const steps = Array.from({ length: n }, (_, i) => ({ id: `s${i + 1}`, title: `Step ${i + 1}`, text: 'Do it.', files: [`f${i + 1}.ts`], status: i < running ? 'running' : 'todo', ...(i < running ? { runAt: `2027-01-02T10:00:${String(i).padStart(2, '0')}.000Z` } : {}) }));
  const doc = M.openDoc(M.normalize({ items: [{ id: 'p-b', title: 'Big build', app: 'devconsole', status: 'building', startedAt: '2027-01-02T09:59:00.000Z', noRounds: true, steps }] }), { buildsAtOnce: 2, stepSlots: 6, queueLimit: 20, stepMinutes: 30 } as any);
  return doc;
}
const statuses = (doc: M.Doc) => M.runSteps(M.find(doc, 'p-b')).map((s) => s.status || 'todo');

async function main() {
  /* ---------------------------------------------------------------- the contract: no fixed top on RunPod */
  {
    check('on RunPod there is no fixed top; on the VPS the top of 12 stays', M.slotsTop('runpod') === null && M.slotsTop('vps') === 12 && M.slotsTop('vps') === M.SLOTS_MAX);
    check('it starts out automatic', M.SLOT_MODE_DEFAULT === 'automatic' && M.normSlotSetting(null).mode === 'automatic' && M.slotSettingIsDefault(M.normSlotSetting({ mode: 'own', slots: 'many' })));
    check('it is worked out again when a pod is added, changed, stopped or lost', ['pod_added', 'pod_changed', 'pod_stopped', 'pod_lost'].every((x) => AGAIN.includes(x)) && SLOT_LIMIT_FRESH_MS > 0);
  }

  /* ---------------------------------------------------------------- no pods */
  {
    const w = world();
    const l = await w.limiter.work();
    check('no pods: no slot, and the one line says why', l.limit === 0 && l.mode === 'automatic' && l.on === 'runpod' && /There are no pods/.test(l.why) && l.runsOutFirst === 'cpu' && /^0 step slots on RunPod\. Automatic, from the power on RunPod\./.test(l.said), l);
    const t = await w.limiter.take('p-1/s-a');
    check('no pods: a step does not start; it waits and says why', !t.ok && t.code === 'none' && /No step can start now/.test(t.why) && /There are no pods/.test(t.why) && w.limiter.held().length === 0, t);
    // through the driver: nothing is started, placed or measured, and the step is to do again
    let ran = 0; let placed = 0; let measured = 0;
    const dispatch: any = { run: async () => { ran += 1; throw new Error('must not run'); } };
    const out = await D.runStep({ dispatch, change: async () => { placed += 1; return undefined as any; }, measure: { start: () => { measured += 1; return { end: () => {} } as any; } }, slots: w.limiter }, { id: 'p-1/s-a', build: 'p-1', step: 's-a', repo: 'r', branch: 'claude/p-1-s-a', brief: 'b', model: 'opus' });
    check('the driver starts nothing for it: back in line, to do, never done', ran === 0 && placed === 0 && measured === 0 && out.state === 'back' && out.backInLine && !out.done && out.where === 'runpod' && out.report.status === 'todo' && /There are no pods/.test(out.report.result), out);
    const doc = M.withSlotLimit(docWith(3, 0), l);
    let why = '';
    try { M.pipelineReport(doc, { id: 'p-b', steps: [{ id: 's1', status: 'running' }] }); } catch (e: any) { why = `${e?.reason}: ${e?.message}`; }
    check('the model refuses the start too, and the refusal says where the number came from', /^conflict: every step slot is taken \(0 of 0/.test(why) && /There are no pods/.test(why) && same(statuses(doc), ['todo', 'todo', 'todo']), why);
  }

  /* ---------------------------------------------------------------- one small pod */
  {
    const w = world({ pods: [pod('a', 2, 4)] });
    const l = await w.limiter.work();
    check('one small pod (2 cores, 4 GB): one slot, from its power', l.limit === 1 && same(l.pods.map((p) => [p.id, p.slots]), [['a', 1]]) && l.caps.power === 1 && l.step.guess === true && l.guess === true, l);
    const a = await w.limiter.take('p-1/s-a'); const b = await w.limiter.take('p-1/s-b');
    check('one step holds its slot, the second waits; nothing is ended', a.ok && !b.ok && b.code === 'full' && /Every step slot is taken \(1 of 1\)/.test(b.why) && same(w.limiter.held(), ['p-1/s-a']), b);
    check('the same step asked twice holds one slot', (await w.limiter.take('p-1/s-a')).ok && w.limiter.held().length === 1);
    w.limiter.release('p-1/s-a');
    check('when it is over its slot is free for the one that waited', (await w.limiter.take('p-1/s-b')).ok && same(w.limiter.held(), ['p-1/s-b']));
  }

  /* ---------------------------------------------------------------- several different pods; more than 12 full at once */
  {
    const w = world({ pods: [pod('a', 8, 16), pod('b', 16, 64, { perHour: 0.9 }), pod('c', 4, 8, { perHour: 0.16 })] });
    const l = await w.limiter.work();
    check('several different pods: each pod\'s slots come from its own power, and the limit is their sum', same(l.pods.map((p) => [p.id, p.slots]), [['a', 5], ['b', 15], ['c', 2]]) && l.limit === 22 && l.automatic === 22 && l.top === null, l.pods);
    check('the pool works a pod\'s slots out the same way as the power model', slotsOnPod({ cores: 8, memGb: 16 }) === 5 && slotsOnPod({ cores: 16, memGb: 64 }) === 15 && slotsOnPod({ cores: 4, memGb: 8 }) === 2);
    check('the one line says what runs out first', (l.runsOutFirst === 'cpu' || l.runsOutFirst === 'memory') && /runs out first/.test(l.why) && l.from.startsWith('Automatic, from the power on RunPod.'), l.why);
    const takes = [];
    for (let i = 1; i <= 23; i++) takes.push(await w.limiter.take(`p-9/s-${i}`));
    check('more than 12 slots full at the same time: 22 steps hold a slot at once, the 23rd waits', takes.slice(0, 22).every((t) => t.ok) && !takes[22]!.ok && w.limiter.held().length === 22, takes.filter((t) => !t.ok));
    // the model: the step slots follow the limit, past 12
    const doc = M.withSlotLimit(docWith(24, 13), l);
    const sl = M.stepSlots(doc);
    check('the model\'s step slots are the limit, with no top on RunPod', sl.total === 22 && sl.used === 13 && sl.free === 9 && sl.max === null && sl.from === 'power' && sl.mode === 'automatic' && !sl.over && sl.slots.length === 22, [sl.total, sl.used, sl.max, sl.from]);
    M.pipelineReport(doc, { id: 'p-b', steps: Array.from({ length: 9 }, (_, i) => ({ id: `s${14 + i}`, status: 'running' })) });
    check('22 steps run at the same time in the model, and a 23rd is refused', M.stepSlots(doc).used === 22 && (() => { try { M.pipelineReport(doc, { id: 'p-b', steps: [{ id: 's23', status: 'running' }] }); return false; } catch (e: any) { return e?.reason === 'conflict' && /22 of 22/.test(e.message); } })());
    const plain = docWith(24, 12);
    check('with no limit handed over the number set by hand holds, as before: 6, and 12 at the most', M.stepSlots(plain).total === 6 && M.stepSlots(plain).max === 12 && M.stepSlots(plain).from === 'setting' && M.stepSlots(plain).over === true);
    const rep = slotsReport(doc, M.stepSlots(doc), 'runpod');
    check('the pipeline reports the number and where it came from', rep.limit === 22 && rep.limitFrom === 'power' && rep.limitMode === 'automatic' && rep.limitModeSaid === 'Automatic' && rep.limitTop === null && rep.runsOutFirst === l.runsOutFirst && !!rep.runsOutFirstSaid
      && rep.limitWhy === l.from && /^22 step slots\. Automatic, from the power on RunPod\./.test(rep.limitLine) && /Every slot is taken: new steps wait\.$/.test(rep.limitLine) && rep.waiting === true && rep.where === 'runpod', rep.limitLine);
    const byHand = limitReport(M.stepSlots(plain));
    check('with the number set by hand it reports that', byHand.limit === 6 && byHand.limitFrom === 'setting' && byHand.limitModeSaid === 'Set by hand' && byHand.limitTop === 12 && byHand.over === 6 && /none is stopped, new steps wait/.test(byHand.limitLine), byHand);
  }

  /* ---------------------------------------------------------------- a GPU pod that does not help builds */
  {
    const w = world({ pods: [pod('g', 4, 16, { perHour: 0.79, gpus: [{ name: 'RTX A6000', memGb: 48 }] })] });
    const withGpu = await w.limiter.work();
    w.pods = [pod('g', 4, 16, { perHour: 0.79 })];
    const without = await w.limiter.changed('pod_changed');
    check('a GPU pod carries only what its CPU and memory carry: the GPU adds no slot', withGpu.limit === 3 && without.limit === 3 && same(withGpu.pods.map((p) => p.slots), [3]), [withGpu.limit, without.limit]);
    w.pods = [pod('g', 1, 4, { perHour: 0.79, gpus: [{ name: 'H100', memGb: 80 }, { name: 'H100', memGb: 80 }] })];
    const tiny = await w.limiter.changed('pod_changed');
    check('two big GPUs on a pod with one core: no slot at all', tiny.limit === 0 && tiny.pods[0]!.slots === 0 && !(await w.limiter.take('p-1/s-a')).ok, tiny.pods);
  }

  /* ---------------------------------------------------------------- a pod lost in the middle of a build */
  {
    const a = pod('a', 8, 16); const b = pod('b', 8, 16);
    const w = world({ pods: [a, b] });
    const before = await w.limiter.work();
    check('two pods of 5: the limit is 10', before.limit === 10);

    // a made-up pool (who sits where, and who hears of a dead pod) and a made-up dispatch that runs until told
    const deadListeners = new Set<(d: { pod: string; steps: string[] }) => void>();
    const pool = { onDead: (fn: any) => { deadListeners.add(fn); return () => { deadListeners.delete(fn); }; } };
    const unwatch = w.limiter.watch(pool);
    const going = new Map<string, { pod: string; end: (state: Dispatch.EndState, why?: string) => void }>();
    const stopped: string[] = [];
    let n = 0;
    const dispatch: any = {
      run: (job: Dispatch.StepJob, o: Dispatch.RunOptions) => new Promise<Dispatch.StepOutcome>((resolve) => {
        const on = n++ < 5 ? 'a' : 'b';
        const placed = { where: 'runpod' as const, said: 'RunPod', pod: on, podName: `pod ${on}` };
        void Promise.resolve(o.onPlaced?.(placed)).then(() => {
          going.set(job.id, { pod: on, end: (state, why = '') => { going.delete(job.id); resolve({ $axf: Dispatch.DISPATCH_SCHEMA, id: job.id, ...placed, state, done: state === 'done', backInLine: state === 'back', why, branch: job.branch, commit: state === 'done' ? 'abc1234567890' : '', pushed: state === 'done', exitCode: state === 'done' ? 0 : null, left: 0 }); } });
        });
      }),
      stop: async (id: string) => { stopped.push(id); return true; },
    };
    const doc = docWith(12, 0);
    const change = async <T>(fn: (d: M.Doc) => T): Promise<T> => fn(doc);
    (doc as any).driver = { holder: 'new', epoch: 1 };
    const job = (i: number) => ({ id: `p-b/s${i}`, build: 'p-b', step: `s${i}`, repo: 'r', branch: `claude/p-b-s${i}`, brief: 'b', model: 'opus' });
    const start = (i: number) => {
      const p = D.runStep({ dispatch, change, slots: w.limiter }, job(i));
      return p;
    };
    const tick = () => new Promise<void>((r) => setTimeout(r, 5));
    const runs = new Map<number, Promise<any>>();
    for (let i = 1; i <= 8; i++) { runs.set(i, start(i)); await tick(); }
    M.withSlotLimit(doc, before);
    M.pipelineReport(doc, { id: 'p-b', steps: Array.from({ length: 8 }, (_, i) => ({ id: `s${i + 1}`, status: 'running' })) });
    check('8 steps run: 5 on the first pod, 3 on the second, each holding a slot', going.size === 8 && w.limiter.held().length === 8 && [...going.values()].filter((g) => g.pod === 'a').length === 5 && M.stepSlots(doc).used === 8, [...going.keys()]);

    // the second pod is lost: RunPod no longer has it
    w.pods = [a];
    const lostSteps = [...going].filter(([, g]) => g.pod === 'b').map(([id]) => id);
    for (const fn of deadListeners) fn({ pod: 'b', steps: lostSteps });
    const early = await w.limiter.take('p-b/s9');
    const after = w.limiter.last()!;
    check('the limit is worked out again at once: 5, from the pod that is left', after.limit === 5 && after.because === 'pod_lost' && same(after.pods.map((p) => p.id), ['a']) && w.logs.some((l) => /slot limit: 10 -> 5 on RunPod \(pod_lost\)/.test(l)), [after.limit, after.because, w.logs]);
    check('a new step waits: it is not started past the new limit', !early.ok && early.code === 'full' && early.limit === 5, early);
    check('no running step on the other pod was ended', stopped.length === 0 && [...going.values()].filter((g) => g.pod === 'a').length === 5 && after.over === 3 && /3 running steps over the limit finish; new steps wait\./.test(after.said), [stopped, after.said]);
    M.withSlotLimit(doc, after);
    const slNow = M.stepSlots(doc);
    check('the model shows it: 8 running against 5, over, nothing free, every step still running', slNow.total === 5 && slNow.used === 8 && slNow.over === true && slNow.free === 0 && statuses(doc).slice(0, 8).every((s) => s === 'running'), [slNow.total, slNow.used]);

    // the dispatch answers for the lost pod's steps: back in line
    for (const id of lostSteps) going.get(id)!.end('back', 'RunPod no longer has this pod. The step is back in line.');
    const backs = await Promise.all([6, 7, 8].map((i) => runs.get(i)!));
    check('the lost pod\'s steps go back in line: to do again, never done', backs.every((o) => o.state === 'back' && o.backInLine && !o.done && o.report.status === 'todo' && /back in line/.test(o.report.result)), backs.map((o) => o.report));
    M.pipelineReport(doc, { id: 'p-b', steps: backs.map((o) => o.report) });
    check('reported, they are to do and not done; the five on the other pod still run', same(statuses(doc).slice(0, 8), ['running', 'running', 'running', 'running', 'running', 'todo', 'todo', 'todo']) && M.runSteps(M.find(doc, 'p-b')).slice(5, 8).every((s) => s.done !== true) && same(w.limiter.held().sort(), [1, 2, 3, 4, 5].map((i) => `p-b/s${i}`)));
    const full = await D.runStep({ dispatch, change, slots: w.limiter }, job(6));
    check('with the five slots still full the step that went back waits its turn', full.state === 'back' && full.report.status === 'todo' && /Every step slot is taken \(5 of 5\)/.test(full.why) && going.size === 5, full.why);
    let refused = '';
    try { M.pipelineReport(doc, { id: 'p-b', steps: [{ id: 's6', status: 'running' }] }); } catch (e: any) { refused = String(e?.reason); }
    check('the model refuses that start as well', refused === 'conflict' && M.stepSlots(doc).used === 5, refused);

    // one of the five finishes: the step that went back takes its slot
    going.get('p-b/s1')!.end('done');
    const done1 = await runs.get(1)!;
    M.pipelineReport(doc, { id: 'p-b', steps: [done1.report] });
    const again = start(6); await tick();
    check('when a step on the other pod finishes, the one that went back starts in its slot', done1.done && done1.report.status === 'done' && going.has('p-b/s6') && w.limiter.held().length === 5 && stopped.length === 0, [...going.keys()]);
    for (const g of [...going.values()]) g.end('done');
    await Promise.all([again, ...[2, 3, 4, 5].map((i) => runs.get(i)!)]);
    check('every slot is given back when the steps end', w.limiter.held().length === 0);

    // a run that throws gives its slot back too
    const bad = await D.runStep({ dispatch: { run: async () => { throw new Error('the dispatch broke'); } } as any, change, slots: w.limiter }, job(9)).then(() => 'no throw', (e) => String(e?.message));
    check('a run that throws gives its slot back', bad === 'the dispatch broke' && w.limiter.held().length === 0, bad);
    unwatch();
    check('it stops listening when asked', deadListeners.size === 0);
  }

  /* ---------------------------------------------------------------- a pod added, changed, stopped: worked out again */
  {
    const w = world({ pods: [pod('a', 8, 16)] });
    check('the first look works it out', (await w.limiter.look())?.limit === 5);
    check('nothing changed: the look answers nothing and the model is not asked again', (await w.limiter.look()) === null && w.asked.length === 1);
    w.pods = [pod('a', 8, 16), pod('b', 8, 16)];
    const added = await w.limiter.look();
    check('a pod is added: worked out again, more slots', added?.limit === 10 && added.because === 'pod_added', added?.because);
    w.pods = [pod('a', 8, 16), pod('b', 16, 32)];
    const changedPod = await w.limiter.look();
    check('a pod is changed (made bigger): worked out again', changedPod?.limit === 15 && changedPod.because === 'pod_changed', changedPod?.limit);
    w.pods = [pod('a', 8, 16), pod('b', 16, 32, { state: 'stopped' })];
    const stoppedPod = await w.limiter.look();
    check('a pod is stopped: worked out again, it carries nothing now', stoppedPod?.limit === 5 && stoppedPod.because === 'pod_stopped' && same(stoppedPod.pods.map((p) => [p.id, p.slots, p.running]), [['a', 5, true], ['b', 0, false]]), stoppedPod?.pods);
    w.pods = [];
    const lost = await w.limiter.look();
    check('a pod is lost: worked out again', lost?.limit === 0 && lost.because === 'pod_lost');
    const changes: number[] = [];
    const off = w.limiter.onChange((now) => changes.push(now.limit));
    w.pods = [pod('a', 8, 16)];
    await w.limiter.look();
    off();
    w.pods = [];
    await w.limiter.look();
    check('whoever listens is told the new number, until it stops listening', same(changes, [5]));

    // the pipeline's own build pods, and the ones that may still start
    w.pods = [];
    w.pool = { list: [{ id: 'bp1', name: 'axf-build-1', state: 'ready', cores: 8, memGb: 16, perHour: 0.32, slots: 5 }, { id: 'bp2', name: 'axf-build-2', state: 'starting', cores: 8, memGb: 16, perHour: 0.32, slots: 5 }, { id: 'bp3', name: 'axf-build-3', state: 'stopped', cores: 8, memGb: 16, perHour: 0, slots: 5 }] };
    const pooled = await w.limiter.work();
    check('build pods count from the pool\'s view: one that is up or coming up carries its slots, a stopped one none', pooled.limit === 10 && same(pooled.pods.map((p) => [p.id, p.slots]), [['bp1', 5], ['bp2', 5], ['bp3', 0]]), pooled.pods);
    w.canStart = { pods: 2, cores: 8, memGb: 16, perHour: 0.32 };
    const more = await w.limiter.work();
    check('build pods that may still start when a step needs one count as power he has, and are named so', more.limit === 20 && more.pods.filter((p) => p.toStart).length === 2 && more.pods.filter((p) => p.toStart).every((p) => p.slots === 5), more.pods);
    check('how many more may start: inside the most pods at once and the most per hour, none without the yes', startRoom({ yes: true, mostPods: 4, mostPerHour: 1 }, { pods: 2, perHour: 0.64 }, 0.32) === 1 && startRoom({ yes: true, mostPods: 4 }, { pods: 1, perHour: 0.32 }, 0.32) === 3
      && startRoom({ yes: false, mostPods: 4 }, { pods: 0, perHour: 0 }, 0.32) === 0 && startRoom({ yes: true }, { pods: 0, perHour: 0 }, 0.32) === 0 && startRoom({ yes: true, mostPerHour: 1 }, { pods: 0, perHour: 0 }, null) === 0);

    // a source that cannot be read keeps what it last said
    w.canStart = null;
    await w.limiter.work();
    w.broken.add('buildPods'); w.broken.add('accounts');
    const blip = await w.limiter.work();
    check('a source that cannot be read keeps what it last said, and is named: the limit does not drop to nothing', blip.limit === 10 && same(blip.unknown, ['buildPods', 'accounts']) && /Not read this time: buildPods, accounts\./.test(blip.said), blip.unknown);
    w.broken.clear();

    // older than fresh: worked out again before it is used
    const asked = w.asked.length;
    await w.limiter.now();
    check('a fresh answer is used as it is', w.asked.length === asked);
    w.clock += SLOT_LIMIT_FRESH_MS + 1;
    w.pool = { list: [{ id: 'bp1', name: 'axf-build-1', state: 'ready', cores: 8, memGb: 16, perHour: 0.32 }] };
    const fresh = await w.limiter.now();
    check('an old answer is worked out again before it is used', w.asked.length === asked + 1 && fresh.limit === 5 && fresh.because === 'stale');
  }

  /* ---------------------------------------------------------------- the spending limit, and the accounts, run out first */
  {
    const w = world({ pods: [pod('a', 8, 16), pod('b', 8, 16), pod('c', 8, 16)] });
    w.spending = { perHour: 0.7 };
    const l = await w.limiter.work();
    check('the spending limit runs out first: it pays for 2 of the 3 pods, so 10 slots, and the line says so', l.limit === 10 && l.runsOutFirst === 'spending' && l.caps.power === 15 && l.caps.spending === 10 && /^The spending limit runs out first: \$0\.70 an hour pays for 2 of the 3 running pods, so 10 slots; the power could carry 15\.$/.test(l.why)
      && same(l.pods.map((p) => p.paidFor), [true, true, false]), l.why);
    w.spending = { left: 1.6, hoursLeft: 4 };
    const day = await w.limiter.changed('spending');
    check('what is left of the day\'s money counts the same way: $1.60 for 4 hours pays for one pod', day.limit === 5 && day.runsOutFirst === 'spending' && day.because === 'spending', day.why);
    w.spending = null;
    w.accounts = [{ id: 'main', atOnce: 4 }, { id: 'worker-1', atOnce: 3 }, { id: 'worker-2', atOnce: 5, left: 0 }];
    const acc = await w.limiter.changed('accounts');
    check('the Claude accounts\' usage limits run out first: 7 at once, one account is used up', acc.limit === 7 && acc.runsOutFirst === 'accounts' && acc.caps.accounts === 7 && /Claude accounts' usage limits run out first/.test(acc.why), acc.why);
    const rep = limitReport(M.stepSlots(M.withSlotLimit(docWith(2, 0), acc)));
    check('the pipeline says it in the same words', rep.runsOutFirst === 'accounts' && rep.runsOutFirstSaid === "the Claude accounts' usage limits" && rep.limit === 7);

    // what steps really used changes the number
    w.accounts = null;
    w.history = { measurements: Array.from({ length: 25 }, (_, i) => ({ cpuCores: 0.5, memGb: 1.5, seconds: 600 + i })), count: 25, enough: 20, guess: false };
    const measured = await w.limiter.changed('usage');
    check('with enough measured steps it is no guess any more, and lighter steps give more slots', measured.guess === false && measured.step.cpuCores === 0.5 && measured.limit === 30 && same(measured.pods.map((p) => p.slots), [10, 10, 10]), [measured.limit, measured.step]);
  }

  /* ---------------------------------------------------------------- his own number too high; back to automatic */
  {
    const w = world({ pods: [pod('a', 8, 16), pod('b', 8, 16)] });
    check('it starts out automatic, and nothing is kept for that', (await w.limiter.setting()).mode === 'automatic' && (await w.limiter.work()).limit === 10 && w.rows.size === 0);
    const own = await w.limiter.setOwn(8, 'brett');
    check('his own number takes its place', own.changed && own.setting.mode === 'own' && own.setting.slots === 8 && own.setting.by === 'brett' && own.limit.limit === 8 && own.limit.mode === 'own' && own.limit.own === 8 && own.limit.automatic === 10 && own.limit.tooHigh === ''
      && /^Your own number is on: 8\. 8 step slots on RunPod\. Automatic would give 10\. A running step is never stopped by this\.$/.test(own.said), own.said);
    check('it is one row of the store it was handed, and the power model was asked with it', same([...w.rows.keys()], ['slot-setting']) && same(w.asked.at(-1).setting, { mode: 'own', slots: 8 }));
    const high = await w.limiter.setOwn('40', 'brett');
    check('his own number too high: it says so, and what would be needed', high.limit.mode === 'own' && high.limit.own === 40 && high.limit.automatic === 10 && /^Your number, 40, is more than the power can carry \(10\)\. It would need: 30 more slots need about 30 more cores and 90 GB more memory \(6 × Another like pod a, \$1\.92 an hour\)\.$/.test(high.limit.tooHigh)
      && high.said.includes(high.limit.tooHigh) && high.limit.from === high.limit.tooHigh, high.limit.tooHigh);
    check('more than 12 is a number he can set on RunPod', high.limit.limit === 40 && high.limit.top === null && M.stepSlots(M.withSlotLimit(docWith(2, 0), high.limit)).total === 40);
    const rep = limitReport(M.stepSlots(M.withSlotLimit(docWith(2, 0), high.limit)));
    check('the pipeline reports that the number is his own, with what it says', rep.limitFrom === 'power' && rep.limitMode === 'own' && rep.limitModeSaid === 'My own number' && rep.limitAutomatic === 10 && /more than the power can carry/.test(rep.limitLine), rep.limitLine);
    w.spending = { perHour: 0.5 };
    const money = await w.limiter.changed('spending');
    check('with a spending limit in the way it names the limit he would need', /a spending limit of at least \$/.test(money.tooHigh), money.tooHigh);
    w.spending = null;
    const wrong = await Promise.all([0, -3, 2.5, 'lots', null].map((v) => w.limiter.setOwn(v, 'brett').then(() => 'taken', (e) => String(e?.reason))));
    check('a number that is not a whole number of 1 or more is refused, and nothing changes', wrong.every((x) => x === 'invalid') && (await w.limiter.setting()).slots === 40, wrong);
    const sameAgain = await w.limiter.setOwn(40, 'brett');
    check('the same number again changes nothing', !sameAgain.changed && /^Nothing changed/.test(sameAgain.said));

    const back = await w.limiter.automatic('brett');
    check('back to automatic: the worked-out number is in force again, and nothing is kept', back.changed && back.setting.mode === 'automatic' && back.limit.limit === 10 && back.limit.mode === 'automatic' && back.limit.own === null && back.limit.tooHigh === '' && w.rows.size === 0
      && /^Back to automatic\. 10 step slots on RunPod\. /.test(back.said) && same(w.asked.at(-1).setting, { mode: 'automatic' }), back.said);
    check('every change of the setting worked the limit out again', w.logs.filter((l) => /the setting/.test(l)).length === 3 && back.limit.because === 'setting', w.logs);

    // a lower number of his own never ends a running step
    for (let i = 1; i <= 6; i++) await w.limiter.take(`p-2/s-${i}`);
    const low = await w.limiter.setOwn(3, 'brett');
    check('a lower limit ends no running step: the six keep their slots, it says three are over, and a new one waits', low.limit.limit === 3 && low.limit.over === 3 && w.limiter.held().length === 6 && !(await w.limiter.take('p-2/s-7')).ok, low.limit.said);
    for (let i = 1; i <= 4; i++) w.limiter.release(`p-2/s-${i}`);
    check('new steps start again once enough have finished', (await w.limiter.take('p-2/s-7')).ok && w.limiter.held().length === 3 && !(await w.limiter.take('p-2/s-8')).ok);

    // with no store handed in the setting lives for this run only
    const bare = world({ pods: [pod('a', 8, 16)], store: false });
    check('with no store it still works, for this run', (await bare.limiter.setOwn(2)).limit.limit === 2 && (await bare.limiter.automatic()).limit.limit === 5 && bare.rows.size === 0);
    check('the setting\'s change is plain: by its number or by its word', M.changeSlotSetting(null, { slots: 14 }, { on: 'runpod' }).next.slots === 14 && M.changeSlotSetting({ mode: 'own', slots: 14 }, 'automatic').next.mode === 'automatic' && M.changeSlotSetting({ mode: 'own', slots: 14 }, { mode: 'Automatic' }).to === 'automatic' && M.changeSlotSetting(null, 9).to === '9');
  }

  /* ---------------------------------------------------------------- the VPS alone */
  {
    const vps: PowerVps = { name: 'Hostinger VPS', cores: 8, memGb: 32, liveApps: { cores: 2, memGb: 6 } };
    const w = world({ side: 'vps', vps });
    const l = await w.limiter.work();
    check('the VPS alone: worked out the same way, with room kept for the live apps', l.on === 'vps' && l.limit === 5 && l.vps?.slots === 5 && same(l.vps?.keeps, { cores: 2.5, memGb: 8 }) && l.pods.length === 0 && l.top === 12
      && /^CPU runs out first: the vps has 5\.5 cores for builds, enough for 5 steps at about 1 each, with 2\.5 cores and 8 GB kept for the live apps\.$/.test(l.why), l.why);
    vps.liveApps = { cores: 5, memGb: 20 };
    const busy = await w.limiter.changed('usage');
    check('when the live apps use more, more is kept for them and fewer steps run', busy.limit === 1 && busy.vps!.keeps.cores === 6.3 && busy.vps!.keeps.memGb === 25, busy.vps);
    vps.liveApps = { cores: 2, memGb: 6 };
    const high = await w.limiter.setOwn(10, 'brett');
    check('his own number past what the VPS carries: the limit stays, so the live apps keep their room, and it says so', high.limit.limit === 5 && high.limit.mode === 'own' && high.limit.own === 10 && /is more than the power can carry \(5\)/.test(high.limit.tooHigh) && /The limit stays at 5 so the live apps keep their room\.$/.test(high.limit.tooHigh), high.limit.tooHigh);
    const past = await w.limiter.setOwn(20, 'brett').then(() => 'taken', (e) => `${e?.reason}: ${e?.message}`);
    check('on the VPS a number past the fixed top of 12 is refused', /^invalid: on the VPS the step slots stop at 12/.test(past), past);
    await w.limiter.automatic('brett');
    w.vps = { cores: 64, memGb: 256, liveApps: { cores: 2, memGb: 6 } };
    const big = await w.limiter.changed('usage');
    check('a very big VPS still stops at 12, and the line says the power could carry more', big.limit === 12 && big.automatic === 12 && /^VPS slots stop at 12; the power could carry 48\./.test(big.why), big.why);
    w.vps = null;
    const none = await w.limiter.changed('usage');
    check('a VPS nobody has read carries nothing', none.limit === 0 && /The VPS is not known/.test(none.why));

    // pods there, but the slots are on the VPS: they do not count; switching to RunPod works it out again
    const both = world({ side: 'vps', vps: { cores: 8, memGb: 32, liveApps: { cores: 2, memGb: 6 } }, pods: [pod('a', 16, 64), pod('b', 16, 64)] });
    const onVps = await both.limiter.work();
    both.side = 'runpod';
    const onPods = await both.limiter.changed('switch');
    check('the limit is the side\'s the switch is on: 5 on the VPS, 30 on RunPod, with no top there', onVps.limit === 5 && onVps.on === 'vps' && onPods.limit === 30 && onPods.on === 'runpod' && onPods.top === null && onPods.because === 'switch', [onVps.limit, onPods.limit]);
  }

  /* ---------------------------------------------------------------- nothing kept by itself, nothing imported from outside */
  {
    const fs: any = await import('node:fs');
    const url: any = await import('node:url');
    const src: string = fs.readFileSync(url.fileURLToPath(new URL('./slotlimit.ts', import.meta.url)), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');
    const from = [...code.matchAll(/\bfrom\s+'([^']+)'/g)].map((m) => m[1]);
    check('slotlimit.ts imports only from its own folder (the power model is handed to it)', from.length > 0 && from.every((f) => /^\.\/[a-z-]+$/.test(f!)) && !/\brequire\b|\bimport\s*\(/.test(code), from);
    check('it stores nothing in a file or the browser and calls no address itself', !/\b(localStorage|sessionStorage|indexedDB|document\.cookie|writeFile|appendFile|fetch\s*\(|XMLHttpRequest)\b/.test(code));
    check('no fixed top and no fixed number per pod is written in it', !/\b12\b/.test(code) && !/\b6\b/.test(code));
  }

  /* ---------------------------------------------------------------- asked through the shell; the step slots set by hand; a slot held again */
  {
    // the power model answers later, as it does through the shell
    let calls = 0;
    let broken = false;
    const later = createSlotLimit({
      power: async (input) => { calls++; await new Promise((r) => setTimeout(r, 5)); if (broken) throw new Error('the RunPod app is not answering'); return powerModel(input as any) as any; },
      sources: { side: () => 'runpod', pods: () => [pod('a', 16, 64), pod('b', 16, 64)] },
    });
    const l = await later.work();
    check('a power model that answers later is waited for', calls === 1 && l.on === 'runpod' && l.limit === 30 && l.top === null, [calls, l.limit]);
    broken = true;
    const thrown = await later.work().then(() => '', (e) => String(e?.message));
    check('a power model that cannot be asked is an error for whoever asked, not a made-up number', /not answering/.test(thrown) && later.last()?.limit === 30, thrown);
    broken = false;

    // the VPS: automatic never goes over the step slots set by hand
    const vps: PowerVps = { name: 'Hostinger VPS', cores: 16, memGb: 64, liveApps: { cores: 2, memGb: 6 } };
    let side: 'vps' | 'runpod' = 'vps';
    let cap: number | null = 6;
    const rows = new Map<string, unknown>();
    const held = createSlotLimit({
      power: (input) => powerModel(input as any) as any,
      store: { slotSetting: async () => rows.get('s') ?? null, setSlotSetting: async (v) => { rows.set('s', v); } },
      sources: { side: () => side, vps: () => vps, pods: () => [pod('a', 16, 64), pod('b', 16, 64)], cap: () => (side === 'vps' ? cap : null) },
    });
    const a = await held.work();
    check('on the VPS automatic stops at the step slots set by hand, and says the power could carry more', a.on === 'vps' && a.limit === 6 && a.automatic === 6 && /^The step slots setting holds it at 6; the power could carry \d+\./.test(a.why), a.why);
    cap = 3;
    check('a lower number set by hand holds it lower', (await held.changed('setting')).limit === 3);
    cap = 12;
    const open = await held.changed('setting');
    check('a number set by hand above what the power carries changes nothing: the power says how many', open.limit > 6 && open.limit <= 12 && !/step slots setting/.test(open.why), open.why);
    cap = 3;
    const own = await held.setOwn(8, 'brett');
    check('his own number for the limit is his to set past the step slots setting', own.limit.mode === 'own' && own.limit.limit === 8, own.limit);
    await held.automatic('brett');
    side = 'runpod';
    const pods = await held.changed('switch');
    check('on RunPod the step slots set by hand hold nothing: the power says how many, with no top', pods.on === 'runpod' && pods.limit === 30 && pods.top === null, pods.limit);

    // a step that was running before the console restarted holds its slot again, whatever the limit says now
    const w = world({ side: 'runpod', pods: [pod('a', 4, 8)] });
    const first = await w.limiter.work();
    for (let i = 1; i <= first.limit; i++) await w.limiter.take(`new/s${i}`);
    const full = await w.limiter.take('new/extra');
    w.limiter.hold('old/s1');
    w.limiter.hold('old/s1');
    check('a step carried on with holds its slot again, once, and is never refused', !full.ok && w.limiter.held().includes('old/s1') && w.limiter.held().filter((x) => x === 'old/s1').length === 1 && w.limiter.held().length === first.limit + 1, w.limiter.held());
    const after = await w.limiter.now();
    check('it counts as running, over the limit: none is ended, and a new step waits until enough have finished', after.running === first.limit + 1 && after.over === 1 && !(await w.limiter.take('new/late')).ok, [after.running, after.over]);
    w.limiter.release('old/s1');
    w.limiter.release('new/s1');
    check('and when steps finish a new one gets a slot again', (await w.limiter.take('new/late')).ok);
  }

  console.log(`build-studio slot limit: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); proc.exit(1); });
