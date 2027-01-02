/**
 * The power model: the list, the totals, the slot limit and why, with made-up answers (runpod-power@1).
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/power/model.test.ts
 *
 * Fails when:
 *   - no pods does not give a limit of 0 that says why
 *   - a pod's slots do not come from its cores and memory (a fixed number per pod), or several different pods do
 *     not add up
 *   - a GPU adds build slots, or the model does not say a GPU only counts for work that uses one
 *   - the spending limit or the Claude accounts' usage limits are not named when they are what runs out first
 *   - Brett's own number does not take automatic's place, is not told when it is more than the power carries and
 *     what would be needed, or going back to automatic does not give automatic's number again
 *   - more than 12 slots is cut down
 *   - the VPS alone is not worked out the same way, or does not keep room for the live apps (his own number too)
 *   - a history that is not enough does not say it is a guess
 *   - a pod lost in the middle of a build does not bring the limit down and count the steps past it
 *   - the list misses a pod, a GPU, a CPU or the VPS, or a row has no plain words on what it is good for
 *   - the model is not pure (the same input gives another answer, or the input is changed)
 */
import { AUTOMATIC, GUESS_STEP, POD_KEEPS, expectedStep, ownSlots, powerModel, vpsKeeps, type PodInput, type PowerInput, type StepInput } from './model';
import { ENOUGH_MEASUREMENTS, historyOf, measurementOf, type Measurement } from './usage-store';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/* ---------------------------------------------------------------- made-up things */

/** `n` measured steps that each used `cpu` cores, `mem` GB and `sec` seconds. */
const measured = (n: number, cpu = 1, mem = 2, sec = 600): Measurement[] => Array.from({ length: n }, (_x, i) => measurementOf({
  build: 'b-1', step: `s-${i}`, cpuCores: cpu, memGb: mem, seconds: sec, where: 'pod', pod: 'pod-a', at: new Date(Date.UTC(2027, 0, 1, 0, i)).toISOString(),
})!);
/** Enough history: a step uses 1 core and 2 GB for 10 minutes. */
const HISTORY = historyOf(measured(ENOUGH_MEASUREMENTS));

const small: PodInput = { id: 'pod-small', name: 'Small', cpu: 'AMD EPYC', cores: 4, memGb: 8, diskGb: 40, perHour: 0.1 };
const big: PodInput = { id: 'pod-big', name: 'Big', cores: 16, memGb: 64, diskGb: 200, perHour: 0.5 };
const mid: PodInput = { id: 'pod-mid', name: 'Mid', cores: 8, memGb: 12, diskGb: 80, perHour: 0.2 };
const gpu: PodInput = { id: 'pod-gpu', name: 'GPU box', cores: 4, memGb: 32, diskGb: 100, perHour: 1.9, gpus: [{ name: 'RTX A6000', memGb: 48 }, { name: 'RTX A6000', memGb: 48 }] };
const vps = { name: 'Hostinger VPS', cores: 8, memGb: 32, diskGb: 400, liveApps: { cores: 1, memGb: 6 } };
const base = (extra: Partial<PowerInput> = {}): PowerInput => ({ slotsOn: 'runpod', history: HISTORY, ...extra });
const stepsOf = (running: number, queued: number, on = 'pod-big'): StepInput[] => [
  ...Array.from({ length: running }, (_x, i) => ({ id: `r${i}`, state: 'running' as const, on })),
  ...Array.from({ length: queued }, (_x, i) => ({ id: `q${i}`, state: 'queued' as const })),
];

/* ---------------------------------------------------------------- what one step is expected to use */

const st = expectedStep(HISTORY);
check('enough history: a step is what was measured, and it is not a guess', st.cpuCores === 1 && st.memGb === 2 && st.seconds === 600 && st.guess === false && st.from === ENOUGH_MEASUREMENTS, st);
const none = expectedStep(null);
check('no history: the named guess, and it says it is a guess', none.guess === true && none.cpuCores === GUESS_STEP.cpuCores && none.memGb === GUESS_STEP.memGb && none.seconds === GUESS_STEP.seconds && /guess/i.test(none.says), none);
const few = expectedStep(historyOf(measured(ENOUGH_MEASUREMENTS - 1, 2.5, 5)));
check('not enough history says it is a guess, and never goes under what was measured', few.guess === true && few.cpuCores === 2.5 && few.memGb === 5 && few.from === ENOUGH_MEASUREMENTS - 1 && few.says.includes(`${ENOUGH_MEASUREMENTS - 1} of the ${ENOUGH_MEASUREMENTS}`), few);
const mixed = expectedStep(historyOf([...measured(15, 0.5, 1), ...measured(5, 3, 7).map((m, i) => ({ ...m, id: `x${i}`, step: `x${i}` }))]));
check('the expected use covers most steps, not the average one', mixed.guess === false && mixed.cpuCores === 0.5 && mixed.memGb === 7, mixed);
const guessModel = powerModel(base({ history: historyOf(measured(3)), pods: [big] }));
check('a model on too little history carries the guess flag', guessModel.slots.guess === true && guessModel.step.guess === true && guessModel.slots.limit === Math.min(Math.floor((16 - POD_KEEPS.cores) / GUESS_STEP.cpuCores), Math.floor((64 - POD_KEEPS.memGb) / GUESS_STEP.memGb)), guessModel.slots);

/* ---------------------------------------------------------------- no pods */

const empty = powerModel(base());
check('no pods: no slots, and it says why', empty.slots.limit === 0 && empty.slots.automatic === 0 && empty.slots.mode === 'automatic' && /no pods/i.test(empty.slots.why) && same(empty.pods, []) && same(empty.list, []), empty.slots);
check('no pods: the totals are zero and nothing is queued', empty.power.on.total.cores === 0 && empty.power.on.free.memGb === 0 && empty.power.expected.says === 'Nothing is running or queued.', empty.power);
const waiting = powerModel(base({ steps: stepsOf(0, 3) }));
check('no pods with a queue: it says nothing can run', waiting.power.expected.minutes === null && /nothing can run/.test(waiting.power.expected.says), waiting.power.expected);
const stopped = powerModel(base({ pods: [{ ...big, state: 'stopped' }] }));
check('a stopped pod is listed and carries nothing now', stopped.slots.limit === 0 && /No pod is running/.test(stopped.slots.why) && stopped.pods[0]!.slots === 0 && stopped.list[0]!.slots === 0 && /Not running/.test(stopped.list[0]!.goodFor), stopped.slots);

/* ---------------------------------------------------------------- one small pod */

const one = powerModel(base({ pods: [small] }));
// 4 cores − 0.5 kept = 3.5 → 3 steps of 1 core; 8 GB − 1 kept = 7 → 3 steps of 2 GB
check('one small pod: its slots come from its cores and memory', one.slots.limit === 3 && one.pods[0]!.slots === 3 && one.pods[0]!.cpu === 3 && one.pods[0]!.memory === 3 && one.slots.runsOutFirst === 'cpu', one.slots);
check('why is one line that names what runs out first', /^CPU runs out first: /.test(one.slots.why) && !one.slots.why.includes('\n') && one.slots.why.includes('3 steps'), one.slots.why);
const memPod = powerModel(base({ pods: [mid] }));
// 8 cores → 7; 12 GB − 1 = 11 → 5
check('a pod short on memory: memory runs out first', memPod.slots.limit === 5 && memPod.slots.runsOutFirst === 'memory' && /^Memory runs out first: /.test(memPod.slots.why) && memPod.pods[0]!.runsOut === 'memory', memPod.slots);
check('the list has the pod and its CPU, each with what it has and what it is good for',
  same(one.list.map((r) => [r.id, r.kind]), [['pod-small', 'pod'], ['pod-small-cpu', 'cpu']]) && one.list[0]!.has.cores === 4 && one.list[0]!.has.memGb === 8 && one.list[0]!.has.diskGb === 40
  && one.list[1]!.name === 'AMD EPYC' && one.list.every((r) => r.goodFor.length > 20) && /3 build steps/.test(one.list[0]!.goodFor), one.list);

/* ---------------------------------------------------------------- several different pods */

const several = powerModel(base({ pods: [small, big, mid], steps: stepsOf(4, 10) }));
// small 3, big min(15, 31) = 15, mid 5
check('several different pods: each its own number, and they add up', same(several.pods.map((p) => [p.id, p.slots]), [['pod-small', 3], ['pod-big', 15], ['pod-mid', 5]]) && several.slots.limit === 23, several.pods);
check('the pods\' slots are not a fixed number each', new Set(several.pods.map((p) => p.slots)).size === 3);
check('the total power, what is used now and what is free', several.power.on.total.cores === 28 && several.power.on.total.memGb === 84 && several.power.on.total.diskGb === 320
  && same(several.power.on.used, { cores: 4, memGb: 8 }) && same(several.power.on.free, { cores: 24, memGb: 76 }), several.power.on);
check('what the running and queued steps are expected to use', several.power.expected.running === 4 && several.power.expected.queued === 10 && several.power.expected.cores === 14 && several.power.expected.memGb === 28
  && several.power.expected.coreHours === 2.3 && several.power.expected.minutes === Math.ceil((10 * 600) / 23 / 60) && /14 cores and 28 GB/.test(several.power.expected.says), several.power.expected);
const measuredUse = powerModel(base({ pods: [{ ...big, used: { cores: 6.5, memGb: 20 } }] }));
check('a pod\'s measured use is what is used now', same(measuredUse.power.on.used, { cores: 6.5, memGb: 20 }) && same(measuredUse.power.on.free, { cores: 9.5, memGb: 44 }), measuredUse.power.on);

/* ---------------------------------------------------------------- a GPU pod that does not help builds */

const withGpu = powerModel(base({ pods: [gpu], steps: [{ id: 'g1', state: 'queued', gpu: true }] }));
const sameNoGpu = powerModel(base({ pods: [{ ...gpu, gpus: [] }] }));
check('a GPU adds no build slots', withGpu.slots.limit === 3 && withGpu.slots.limit === sameNoGpu.slots.limit && withGpu.slots.runsOutFirst === 'cpu', withGpu.slots);
check('it says a GPU only counts for work that uses one', /A GPU only counts for work that uses one/.test(withGpu.gpuNote) && /2 GPUs here add no build slots/.test(withGpu.gpuNote) && /1 step in the list uses one/.test(withGpu.gpuNote) && sameNoGpu.gpuNote === '', withGpu.gpuNote);
check('every GPU is in the list with its graphics memory and what it is good for', same(withGpu.list.map((r) => r.kind), ['pod', 'cpu', 'gpu', 'gpu']) && withGpu.list[2]!.has.gpuMemGb === 48 && withGpu.list[0]!.has.gpuMemGb === 96 && withGpu.list[0]!.has.gpus === 2
  && /large AI models/.test(withGpu.list[2]!.goodFor) && /adds no slots/.test(withGpu.list[2]!.goodFor) && /only count for work that uses one/.test(withGpu.list[0]!.goodFor), withGpu.list);
check('the totals carry the graphics memory, and the expected use counts the GPU step', withGpu.power.on.total.gpuMemGb === 96 && withGpu.power.on.total.gpus === 2 && withGpu.power.expected.gpu === 1, withGpu.power);

/* ---------------------------------------------------------------- the spending limit runs out first */

const spend = powerModel(base({ pods: [small, big, mid], spending: { perHour: 0.35 } }));
// cheapest for a slot first: small $0.033 a slot (3), big $0.033 (15), mid $0.04 (5): small + mid fit in $0.35, or big alone does not fit after small
check('the spending limit is what runs out first, and it says so', spend.slots.runsOutFirst === 'spending' && spend.slots.limit < 23 && spend.slots.limit === spend.slots.caps.spending && /^The spending limit runs out first: \$0\.35 an hour/.test(spend.slots.why) && spend.slots.why.includes('the power could carry 23'), spend.slots);
check('the pods it pays for cost no more than the limit', spend.pods.filter((p) => p.paidFor).reduce((a, p) => a + [small, big, mid].find((x) => x.id === p.id)!.perHour!, 0) <= 0.35 && spend.pods.some((p) => !p.paidFor), spend.pods);
const left = powerModel(base({ pods: [small, big], spending: { perHour: 5, left: 1.2, hoursLeft: 10 } }));
check('money left for the period counts as so much an hour', left.slots.runsOutFirst === 'spending' && left.slots.limit === 3 && /\$0\.12 an hour/.test(left.slots.why), left.slots);
const roomy = powerModel(base({ pods: [small, big, mid], spending: { perHour: 10 } }));
check('a spending limit with room does not limit', roomy.slots.limit === 23 && roomy.slots.runsOutFirst !== 'spending', roomy.slots);

/* ---------------------------------------------------------------- the Claude accounts' usage limits */

const acc = powerModel(base({ pods: [big], accounts: [{ id: 'a', atOnce: 4 }, { id: 'b', atOnce: 4, left: 0 }, { id: 'c', atOnce: 3, left: 0.4 }] }));
check('the Claude accounts\' usage limits are what runs out first; an account on its limit carries nothing', acc.slots.limit === 7 && acc.slots.runsOutFirst === 'accounts' && /^The Claude accounts' usage limits run out first/.test(acc.slots.why) && acc.slots.caps.accounts === 7, acc.slots);
const noAcc = powerModel(base({ pods: [big], accounts: [] }));
check('no Claude account: nothing runs', noAcc.slots.limit === 0 && noAcc.slots.runsOutFirst === 'accounts', noAcc.slots);

/* ---------------------------------------------------------------- his own number, too high, and back to automatic */

check('his own number is a whole number of 1 or more, with no top', same(ownSlots(40), { mode: 'own', slots: 40 }) && same(ownSlots('7'), { mode: 'own', slots: 7 }) && ownSlots(0) === null && ownSlots(2.5) === null && ownSlots('') === null && ownSlots('many') === null);
const auto = powerModel(base({ pods: [small, big] }));
check('automatic is how it starts out', auto.slots.mode === 'automatic' && auto.slots.own === null && auto.slots.limit === 18 && auto.slots.tooHigh === null && same(powerModel(base({ pods: [small, big], setting: AUTOMATIC })).slots, auto.slots), auto.slots);
const lower = powerModel(base({ pods: [small, big], setting: ownSlots(5) }));
check('his own number takes automatic\'s place', lower.slots.limit === 5 && lower.slots.mode === 'own' && lower.slots.own === 5 && lower.slots.automatic === 18 && lower.slots.tooHigh === null, lower.slots);
const high = powerModel(base({ pods: [small, big], setting: ownSlots(30), offers: [{ id: 'cpu8', name: 'CPU 8', cores: 8, memGb: 32, perHour: 0.24 }] }));
const th = high.slots.tooHigh!;
check('his own number too high: it says so', high.slots.limit === 30 && !!th && th.own === 30 && th.carries === 18 && th.short === 12 && /^Your number, 30, is more than the power can carry \(18\)/.test(th.says), high.slots);
// 12 more slots at 1 core and 2 GB each; the cheapest way there: four more like Small ($0.40), not two CPU 8 ($0.48)
check('and what would be needed', th.needs.cores === 12 && th.needs.memGb === 24 && same(th.needs.buy, { id: 'like-pod-small', name: 'Another like Small', count: 4, perHour: 0.4 }) && /12 more slots need about 12 more cores and 24 GB more memory \(4 × Another like Small, \$0\.40 an hour\)/.test(th.says), th);
const highMoney = powerModel(base({ pods: [small, big], setting: ownSlots(20), spending: { perHour: 0.6 }, accounts: [{ id: 'a', atOnce: 18 }] })).slots.tooHigh!;
check('what is needed names the spending limit and the Claude accounts too', highMoney.needs.perHour !== null && highMoney.needs.perHour > 0.6 && highMoney.needs.accountSteps === 2 && /a spending limit of at least \$/.test(highMoney.says) && /Claude accounts that carry 2 more steps at once/.test(highMoney.says), highMoney);
const back = powerModel(base({ pods: [small, big], setting: AUTOMATIC, offers: [{ id: 'cpu8', name: 'CPU 8', cores: 8, memGb: 32, perHour: 0.24 }] }));
check('back to automatic gives automatic\'s number again', back.slots.mode === 'automatic' && back.slots.limit === 18 && back.slots.own === null && back.slots.tooHigh === null && same(back.slots, auto.slots), back.slots);

/* ---------------------------------------------------------------- more than 12 slots */

const four = [1, 2, 3, 4].map((i) => ({ ...big, id: `pod-big-${i}`, name: `Big ${i}` }));
const lots = powerModel(base({ pods: four, steps: stepsOf(60, 0, 'pod-big-1') }));
check('more than 12 slots is a valid answer when the power carries it', lots.slots.limit === 60 && lots.slots.automatic === 60 && lots.pods.every((p) => p.slots === 15) && lots.slots.over === 0 && lots.power.expected.running === 60, lots.slots);
check('his own number above 12 stands too', powerModel(base({ pods: four, setting: ownSlots(40) })).slots.limit === 40);

/* ---------------------------------------------------------------- a pod lost in the middle of a build */

const before = powerModel(base({ pods: [small, big], steps: stepsOf(18, 2) }));
const lost = powerModel(base({ pods: [small, { ...big, state: 'lost' }], steps: stepsOf(18, 2) }));
check('a pod lost in the middle of a build: the limit comes down and the steps past it are counted', before.slots.limit === 18 && before.slots.over === 0 && lost.slots.limit === 3 && lost.slots.over === 15 && lost.pods[1]!.running === false, lost.slots);

/* ---------------------------------------------------------------- the VPS alone */

const keeps = vpsKeeps(vps);
check('the VPS keeps room for the live apps: more than they use now, and never under its least', keeps.cores === 2 && keeps.memGb === 8, keeps);
const alone = powerModel({ slotsOn: 'vps', vps, history: HISTORY, steps: [{ id: 'r', state: 'running' }] });
// 8 − 2 = 6 cores → 6; 32 − 8 = 24 GB → 12
check('the VPS alone: worked out the same way, after the live apps\' room', alone.slots.limit === 6 && alone.slots.runsOutFirst === 'cpu' && alone.vps?.slots === 6 && /kept for the live apps/.test(alone.slots.why) && same(alone.pods, []), alone.slots);
check('the VPS is in the list with its CPU', same(alone.list.map((r) => [r.id, r.kind]), [['vps', 'vps'], ['vps-cpu', 'cpu']]) && alone.list[0]!.has.memGb === 32 && /always kept for the apps/.test(alone.list[0]!.goodFor), alone.list);
check('what the VPS uses now is the live apps and the steps on it', same(alone.power.on.used, { cores: 2, memGb: 8 }) && same(alone.power.on.free, { cores: 6, memGb: 24 }), alone.power.on);
const busy = powerModel({ slotsOn: 'vps', vps: { ...vps, liveApps: { cores: 5, memGb: 20 } }, history: HISTORY });
check('busier live apps leave fewer slots', busy.slots.limit === 1 && busy.vps!.keeps.cores === 6.3, busy.vps);
const vpsHigh = powerModel({ slotsOn: 'vps', vps, history: HISTORY, setting: ownSlots(20) });
check('his own number too high on the VPS: it says so, and the live apps keep their room', vpsHigh.slots.limit === 6 && vpsHigh.slots.tooHigh?.held === true && /so the live apps keep their room/.test(vpsHigh.slots.tooHigh!.says) && vpsHigh.slots.tooHigh!.needs.cores === 14, vpsHigh.slots);
check('the spending limit does not limit the VPS', powerModel({ slotsOn: 'vps', vps, history: HISTORY, spending: { perHour: 0 } }).slots.limit === 6);
const both = powerModel(base({ pods: [small], vps }));
check('with the slots on RunPod the VPS is still listed next to the pods, and adds no slots', both.slots.limit === 3 && both.list.some((r) => r.kind === 'vps') && both.vps?.slots === 6 && both.power.vps?.total.cores === 8, both.slots);

/* ---------------------------------------------------------------- what buying more would give */

const buy = powerModel(base({ pods: [small], offers: [
  { id: 'cpu8', name: 'CPU 8', cores: 8, memGb: 32, perHour: 0.24 },
  { id: 'gpu-a', name: 'A6000', cores: 8, memGb: 32, perHour: 1.2, gpus: [{ name: 'RTX A6000', memGb: 48 }] },
  { id: 'tiny', name: 'Tiny', cores: 1, memGb: 1, perHour: 0.02 },
] }));
const cpu8 = buy.buying.find((b) => b.id === 'cpu8')!;
check('buying more: this size, this many more slots, this much an hour', cpu8.slots === 7 && cpu8.perHour === 0.24 && cpu8.perSlotHour === 0.03 && cpu8.usable === 7 && cpu8.says === 'CPU 8 (8 cores, 32 GB): 7 more slots, $0.24 an hour.', cpu8);
check('a GPU size gives the same slots for more money, and says its GPU adds none', buy.buying.find((b) => b.id === 'gpu-a')!.slots === 7 && /Its GPU adds no build slots/.test(buy.buying.find((b) => b.id === 'gpu-a')!.says));
check('another like a pod he has is offered, the cheapest for a slot first, too small last', buy.buying.some((b) => b.id === 'like-pod-small' && b.from === 'pod' && b.slots === 3) && buy.buying[0]!.id === 'like-pod-small' && buy.buying[1]!.id === 'cpu8' && buy.buying[buy.buying.length - 1]!.id === 'tiny' && /too small/.test(buy.buying[buy.buying.length - 1]!.says), buy.buying.map((b) => b.id));
const buyCapped = powerModel(base({ pods: [small], spending: { perHour: 0.2 }, offers: [{ id: 'cpu8', name: 'CPU 8', cores: 8, memGb: 32, perHour: 0.24 }] })).buying.find((b) => b.id === 'cpu8')!;
check('buying says when the spending limit would not pay for it', buyCapped.usable === 0 && /spending limit \(\$0\.20 an hour\) does not pay for it/.test(buyCapped.says), buyCapped);

/* ---------------------------------------------------------------- pure */

const input = base({ pods: [small, big, gpu], vps, steps: stepsOf(3, 4), spending: { perHour: 3 }, accounts: [{ id: 'a', atOnce: 30 }], setting: ownSlots(9) });
const frozen = JSON.stringify(input);
const a1 = powerModel(input);
const a2 = powerModel(JSON.parse(frozen));
check('the same input gives the same answer, and the input is left as it was', same(a1, a2) && JSON.stringify(input) === frozen);

console.log(`runpod power model: ${passed} passed, ${failed} failed`);
if (failed) proc.exit(1);
