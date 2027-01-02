/**
 * The switch: RunPod slots or VPS slots (switch.ts), with the real store (on rows kept in memory), the real pool of
 * build pods and the real dispatch, against a made-up RunPod, made-up pod runners, a made-up VPS and a made-up clock.
 * Never the real RunPod.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/switch.test.ts
 *
 * Fails when:
 *   - it does not start out on the VPS, with "use the VPS when RunPod is down" off and no limit, or keeps a row
 *     before anything was changed
 *   - changing it in the middle of a build, either way, ends or moves a running step, or a step started after the
 *     change does not go to the other side
 *   - turning RunPod on is not the yes for build pods to start, or a pod starts with VPS slots on, with no
 *     most-per-day limit, or with the limit reached
 *   - RunPod with no key, no credit or not answering does not say so and wait; goes over to the VPS with the
 *     fallback off; or does not go over to the VPS with it on, or does not come back to RunPod when RunPod is back
 *   - a refusal that is not RunPod being down (no price) goes over to the VPS
 *   - with the most-per-day limit reached a new step starts, a running step is ended, the phone gets no notice, or
 *     gets more than one that day; or the next day does not start again
 *   - the state for the screens does not say which is on, how many slots that gives, what it costs an hour while
 *     building, and the reason when it waits
 *   - a slot the pipeline reports does not say where it runs
 *   - a wrong value changes anything, or switch.ts keeps something in a file or the browser
 */
import { createBuildPods, type BuildPodInput, type PoolTable, type RunpodDoor, type RunpodPod } from './build-pods';
import { createDispatch, poolRunner, stepKey, type PodStepRunner, type RunnerAnswer, type StepJob, type StepOutcome, type VpsEnd } from './dispatch';
import * as M from './model';
import { slotsReport, stepWhere } from './pipeline';
import { ROW_SLOTS_DAY, ROW_SLOTS_SWITCH, createStore, type StoreContext } from './store';
import { CHECK_KEYS_WAIT_MS, CHECK_PARTS, CHECK_READY_MS, RUNPOD_CHECK_SCHEMA, RUNPOD_SETTINGS_COMMAND, createRunpodCheck, createSwitch, withCheck, type SwitchNotice } from './switch';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
let passed = 0; let failed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) passed++; else { failed++; console.error(`FAIL ${name}${detail !== '' ? `: ${JSON.stringify(detail)?.slice(0, 900)}` : ''}`); }
};
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const HOUR = 3_600_000;
const POD_PRICE = 0.32;

function memoryTable(): PoolTable & { doc: Map<string, unknown> } {
  const doc = new Map<string, unknown>();
  return {
    doc,
    get: async (id: string) => (doc.has(id) ? JSON.parse(JSON.stringify(doc.get(id))) : null),
    put: async (id: string, d: unknown) => { doc.set(id, JSON.parse(JSON.stringify(d))); },
    delete: async (id: string) => { doc.delete(id); },
    rows: async () => [...doc.keys()],
  };
}

/** A made-up RunPod behind the guarded service's shape. `mode` is what is wrong with it. */
function fakeRunpod() {
  const state = { pods: [] as RunpodPod[], asks: new Map<string, string>(), next: 1, mode: 'ok' as 'ok' | 'no_key' | 'no_credit' | 'not_answering' | 'no_price' };
  const calls: string[] = [];
  const down = (): any => (state.mode === 'no_key' ? { ok: false, code: 'no_key', message: 'RunPod has no key.' } : state.mode === 'not_answering' ? { ok: false, code: 'not_answering', message: 'RunPod did not answer.' } : null);
  const gated = (print: string, perHour: number, yes: string | undefined, run: () => RunpodPod): any => {
    if (yes !== undefined) {
      if (state.asks.get(yes) !== print) return { ok: false, code: 'refused', message: 'That yes is not for this.' };
      state.asks.delete(yes);
      return { ok: true, data: run() };
    }
    const id = `ask-${state.next++}`;
    state.asks.set(id, print);
    return { ok: false, code: 'ask', message: 'Say yes to go ahead.', ask: { id, perHour } };
  };
  const door: RunpodDoor = {
    listPods: async () => { calls.push('listPods'); return down() ?? { ok: true, data: state.pods.map((p) => ({ ...p })) }; },
    balance: async () => { calls.push('balance'); return down() ?? { ok: true, data: { balanceAmount: state.mode === 'no_credit' ? 0 : 25, billingMode: 'PREPAID' } }; },
    priceOf: async () => { calls.push('priceOf'); return down() ?? { ok: true, data: state.mode === 'no_price' ? null : POD_PRICE }; },
    stopPod: async (id) => { calls.push(`stopPod ${id}`); const p = state.pods.find((x) => x.id === id); if (p) p.status = 'EXITED'; return { ok: true, data: {} }; },
    createPod: async (input: BuildPodInput, y = {}) => {
      calls.push(`createPod${y.yes ? ' yes' : ''}`);
      return down() ?? gated(`create:${input.name}`, POD_PRICE, y.yes, () => { const p: RunpodPod = { id: `pod${state.next++}`, name: input.name, status: 'RUNNING', cost: POD_PRICE }; state.pods.push(p); return { ...p }; });
    },
    startPod: async (id, y = {}) => {
      calls.push(`startPod ${id}${y.yes ? ' yes' : ''}`);
      const p = state.pods.find((x) => x.id === id)!;
      return down() ?? gated(`start:${id}`, POD_PRICE, y.yes, () => { p.status = 'RUNNING'; return { ...p }; });
    },
  };
  return { door, state, calls, starts: () => calls.filter((c) => c === 'createPod yes' || /^startPod .* yes$/.test(c)).length };
}

/** The runners on the made-up pods. A step runs until the test finishes it. `killed` = stopped before it ended. */
function fakeRunners() {
  const steps = new Map<string, { pod: string; branch: string; state: string; ended: boolean }>();
  const killed: string[] = [];
  const tell = (id: string): RunnerAnswer => {
    const st = steps.get(id);
    if (!st) return { ok: false, code: 'unknown', message: 'The runner does not know this step.' };
    return { ok: true, step: { id, state: st.state, ended: st.ended, why: '', exitCode: st.ended ? 0 : null, branch: st.branch, commit: st.state === 'done' ? 'c0ffee1234567890c0ffee1234567890c0ffee12' : '', pushed: st.state === 'done', left: 0, bootId: 'boot-1' } };
  };
  const runner: PodStepRunner = {
    health: async () => ({ ok: true, bootId: 'boot-1' }),
    running: async (pod) => ({ ok: true, steps: [...steps].filter(([, st]) => st.pod === pod.id && !st.ended).map(([id]) => id) }),
    start: async (pod, body) => { steps.set(String(body.id), { pod: pod.id, branch: String(body.branch), state: 'running', ended: false }); return tell(String(body.id)); },
    state: async (_pod, step) => tell(step),
    log: async (_pod, _step, from) => ({ ok: true, next: from, lines: [] }),
    stop: async (_pod, step) => { const st = steps.get(step); if (st && !st.ended) { killed.push(step); st.state = 'stopped'; st.ended = true; } return tell(step); },
    forget: async (_pod, step) => { steps.delete(step); return { ok: true }; },
  };
  return { runner, steps, killed, finish: (id: string) => { const st = steps.get(stepKey(id)); if (st) { st.state = 'done'; st.ended = true; } }, has: (id: string) => steps.has(stepKey(id)) };
}

const job = (id: string): StepJob => ({ id, repo: 'https://github.com/MossesX/AmberX-AXF.git', branch: `claude/pv1-${stepKey(id)}`, base: 'main', brief: `Step: ${id}`, model: 'opus', argv: ['true'] });
const tick = () => new Promise<void>((r) => setTimeout(r, 2));

/** Everything made up but the store, the switch, the pool and the dispatch. */
function world(o: { notify?: (n: SwitchNotice) => unknown } = {}) {
  let clock = Date.parse('2027-01-02T10:00:00Z');
  const tables = new Map<string, ReturnType<typeof memoryTable>>();
  const settings = new Map<string, unknown>();
  const ctx = {
    table: (id: string) => { if (!tables.has(id)) tables.set(id, memoryTable()); return tables.get(id)!; },
    settings: {
      all: async () => Object.fromEntries(settings), get: async (k: string) => settings.get(k),
      set: async (k: string, v: unknown) => { settings.set(k, v); return v; }, reset: async (k?: string) => { if (k) settings.delete(k); else settings.clear(); },
    },
  } as unknown as StoreContext;
  const store = createStore(ctx, { now: () => new Date(clock).toISOString() });
  const rp = fakeRunpod();
  const fr = fakeRunners();
  const notices: SwitchNotice[] = [];
  const logs: string[] = [];
  let pods: ReturnType<typeof createBuildPods> | null = null;
  let dispatch: ReturnType<typeof createDispatch> | null = null;
  const sw = createSwitch({
    store, pods: () => pods, podPrice: () => POD_PRICE, now: () => clock, log: (l) => logs.push(l),
    notify: o.notify ? (n) => { notices.push(n); return o.notify!(n); } : (n) => { notices.push(n); return { ok: true, queued: true }; },
    running: () => dispatch?.running() ?? [],
  });
  pods = createBuildPods({ runpod: rp.door, runner: poolRunner(fr.runner), table: memoryTable(), pod: { image: 'ghcr.io/mossesx/axf-build-pod:1' }, allowed: sw.allowed, now: () => clock, log: (l) => logs.push(l) });
  // the VPS: a step runs until the test finishes it; `vpsStopped` = asked to end before that
  const vps = new Map<string, (e: VpsEnd) => void>();
  const vpsRuns: string[] = [];
  const vpsStopped: string[] = [];
  dispatch = createDispatch({
    placement: sw.place, noPod: sw.noPod, onPod: sw.onPod, pods, runner: fr.runner, now: () => clock, pollMs: 5_000, sleep: tick, log: (l) => logs.push(l),
    vps: { run: (j, ctl) => new Promise<VpsEnd>((done) => { vpsRuns.push(j.id); ctl.onStop(() => { vpsStopped.push(j.id); done({ state: 'stopped', exitCode: null, why: 'The step was stopped.', left: 0 }); }); vps.set(j.id, done); }) },
  });
  const d = dispatch; const p = pods;
  /** Start a step and wait until it runs somewhere, or is over. */
  const start = async (id: string) => {
    let out: StepOutcome | null = null;
    const run = d.run(job(id)).then((r) => { out = r; return r; });
    for (let i = 0; i < 400 && !out && !vps.has(id) && !fr.has(id); i++) { await tick(); await p.tick(); }
    return { run, out: () => out };
  };
  return {
    store, sw, rp, fr, pods: p, dispatch: d, notices, logs, vpsRuns, vpsStopped, tables, start,
    finishVps: (id: string) => vps.get(id)?.({ state: 'done', exitCode: 0, why: '', left: 0 }),
    tickTo: (ms: number) => { clock += ms; }, now: () => clock,
    stateRow: (row: string) => tables.get('state')?.doc.get(row),
  };
}

async function main() {
  /* ---------------------------------------------------------------- VPS at the start */
  {
    const w = world();
    const sw = await w.sw.get();
    check('it starts out on the VPS, with "use the VPS when RunPod is down" off and no most-per-day limit', sw.where === 'vps' && sw.fallbackToVps === false && sw.mostPerDay === 0 && M.slotsSwitchIsDefault(sw), sw);
    const st = await w.sw.state();
    check('the state says VPS slots are on, how many slots that gives and that it costs nothing extra', st.where === 'vps' && st.said === 'VPS' && st.slots === 6 && st.pods === 0 && st.perHour === 0 && !st.waiting && st.why === '' && /^VPS slots are on: 6 slots, nothing extra an hour\.$/.test(st.line), st);
    check('it shows both sides, with what RunPod would give and cost an hour while building', same(st.sides.map((x) => [x.id, x.on, x.slots, x.pods, x.perHour]), [['vps', true, 6, 0, 0], ['runpod', false, 6, 2, 2 * POD_PRICE]]) && st.sides.every((x) => x.label && x.help && x.perHourSaid), st.sides);
    check('with VPS slots on no build pod may start', (await w.sw.allowed()).yes === false, await w.sw.allowed());
    const a = await w.start('b0/s1');
    check('a step runs on the VPS', same(w.vpsRuns, ['b0/s1']) && same(w.dispatch.running().map((r) => r.where), ['vps']));
    w.finishVps('b0/s1');
    const out = await a.run;
    check('and is done there; RunPod was never called', out.state === 'done' && out.where === 'vps' && w.rp.calls.length === 0, [out, w.rp.calls]);
    check('nothing is kept of a switch nobody changed, and no notice went out', w.stateRow(ROW_SLOTS_SWITCH) === undefined && w.stateRow(ROW_SLOTS_DAY) === undefined && w.notices.length === 0);
  }

  /* ---------------------------------------------------------------- both ways in the middle of a build */
  {
    const w = world();
    const v1 = await w.start('b1/s1');
    check('a step is running on the VPS', same(w.dispatch.running().map((r) => [r.id, r.where]), [['b1/s1', 'vps']]));
    await w.sw.set({ mostPerDay: 5 }, 'brett');
    const on = await w.sw.set({ where: 'runpod' }, 'brett', 'the VPS is throttled');
    check('turning RunPod on says running steps finish where they are', on.changed && on.switch.where === 'runpod' && /finish where they are; new steps go to RunPod/.test(on.said), on);
    const leave = await w.sw.allowed();
    check('turning RunPod on is the yes for its build pods to start', leave.yes === true && (leave.mostPods ?? 0) >= 1, leave);
    const r1 = await w.start('b1/s2');
    check('the step started after the change runs on a build pod', w.fr.has('b1/s2') && w.rp.starts() === 1 && same(w.dispatch.running().map((r) => [r.id, r.where]).sort(), [['b1/s1', 'vps'], ['b1/s2', 'runpod']]), [w.dispatch.running(), w.rp.calls]);
    check('the step that was running on the VPS was not ended or moved', v1.out() === null && w.vpsStopped.length === 0 && same(w.vpsRuns, ['b1/s1']), [v1.out(), w.vpsStopped]);
    const mid = await w.sw.state();
    check('in the middle the state counts the steps on each side and says the one on the VPS still finishes there', same(mid.running, { vps: 1, runpod: 1 }) && mid.where === 'runpod' && !mid.waiting && /1 step still finishes on VPS\./.test(mid.line), mid);
    check('the state says RunPod slots are on: the slots, the pods, the price an hour while building and what is spent today', mid.slots === 6 && mid.pods === 2 && mid.perHour === 2 * POD_PRICE && mid.perHourNow === POD_PRICE && mid.today.limit === 5 && mid.today.set && !mid.today.reached && /^RunPod slots are on: 6 slots on 2 build pods, about \$0\.640 an hour while building\. \$0 of \$5 spent today\./.test(mid.line), mid);
    w.finishVps('b1/s1');
    const v1out = await v1.run;
    check('the VPS step finishes on the VPS, done', v1out.state === 'done' && v1out.where === 'vps', v1out);

    // and back: RunPod -> VPS with a step running on a pod
    const off = await w.sw.set({ where: 'the VPS' }, 'brett');
    check('turning VPS slots on again says the same', off.changed && off.switch.where === 'vps' && /new steps go to VPS/.test(off.said), off);
    const starts = w.rp.starts();
    const v2 = await w.start('b1/s3');
    check('the step started after the change runs on the VPS, and no pod was started for it', same(w.vpsRuns, ['b1/s1', 'b1/s3']) && w.rp.starts() === starts && !w.fr.has('b1/s3'));
    check('the step that was running on the pod was not ended or moved', r1.out() === null && w.fr.killed.length === 0 && w.fr.steps.get(stepKey('b1/s2'))?.ended === false, [r1.out(), w.fr.killed]);
    const back = await w.sw.state();
    check('the state says VPS slots are on and one step still finishes on RunPod', back.where === 'vps' && same(back.running, { vps: 1, runpod: 1 }) && /1 step still finishes on RunPod\./.test(back.line) && back.perHourNow === POD_PRICE, back);
    check('with VPS slots on again no new build pod may start', (await w.sw.allowed()).yes === false);
    w.fr.finish('b1/s2');
    const r1out = await r1.run;
    check('the pod step finishes on its pod, done, as its branch at a commit', r1out.state === 'done' && r1out.where === 'runpod' && !!r1out.commit && w.fr.killed.length === 0, r1out);
    w.finishVps('b1/s3');
    check('and the VPS step is done on the VPS', (await v2.run).state === 'done');
    const log = await w.store.slotsSwitchLog();
    check('every change is kept: who, when, from what to what, why', same(log.map((c) => [c.key, c.from, c.to, c.by, c.why]), [['mostPerDay', 0, 5, 'brett', ''], ['where', 'vps', 'runpod', 'brett', 'the VPS is throttled'], ['where', 'runpod', 'vps', 'brett', '']]) && log.every((c) => !!c.at), log);
    check('the switch is one row of the store, the same one a store that remembers nothing reads', (w.stateRow(ROW_SLOTS_SWITCH) as any)?.where === 'vps' && (await w.store.slotsSwitch()).mostPerDay === 5, w.stateRow(ROW_SLOTS_SWITCH));
  }

  /* ---------------------------------------------------------------- RunPod on with no most-per-day limit: waits */
  {
    const w = world();
    const on = await w.sw.set({ where: 'RunPod slots' }, 'amber');
    check('RunPod can be turned on before a limit is set, and it says new steps wait until one is', on.switch.where === 'runpod' && /No most-per-day limit is set yet/.test(on.said), on);
    const a = await w.start('b2/s1');
    const out = await a.run;
    check('with no limit a step waits: back in line, not started anywhere, and the reason says to set the limit', out.state === 'back' && out.backInLine && !out.done && out.where === 'runpod' && /no most-per-day limit is set/i.test(out.why) && w.vpsRuns.length === 0 && w.rp.calls.length === 0, [out, w.rp.calls]);
    check('and no build pod may start', (await w.sw.allowed()).yes === false);
    const st = await w.sw.state();
    check('the state says it waits, and why', st.waiting && st.code === 'no_day_limit' && /Set the most per day/.test(st.why) && /new steps wait/.test(st.line), st);
  }

  /* ---------------------------------------------------------------- no key, no credit, not answering: fallback off and on */
  for (const [mode, word] of [['no_key', /no key/i], ['no_credit', /no credit/i], ['not_answering', /not answering/i]] as const) {
    const w = world();
    await w.sw.set({ where: 'runpod', mostPerDay: 10 }, 'brett');
    w.rp.state.mode = mode;
    const a = await w.start(`b3-${mode}/s1`);
    const out = await a.run;
    check(`${mode}, fallback off: the step waits (back in line), says so, and is not run on the VPS`, out.state === 'back' && out.backInLine && out.where === 'runpod' && word.test(out.why) && w.vpsRuns.length === 0 && w.rp.starts() === 0, out);
    const st = await w.sw.state();
    check(`${mode}, fallback off: the state says it waits and why, and that the fallback is off`, st.waiting && st.code === mode && word.test(st.why) && /New steps wait/.test(st.why) && !st.usingVps && st.fallbackToVps === false, st);

    const fb = await w.sw.set({ fallbackToVps: true }, 'brett');
    check(`${mode}: turning "use the VPS when RunPod is down" on says what it does`, fb.changed && fb.switch.fallbackToVps === true && /new steps run on the VPS/.test(fb.said), fb);
    const b = await w.start(`b3-${mode}/s2`);
    check(`${mode}, fallback on: the step goes over to the VPS`, same(w.vpsRuns, [`b3-${mode}/s2`]) && same(w.dispatch.running().map((r) => r.where), ['vps']) && w.rp.starts() === 0, [w.vpsRuns, w.dispatch.running()]);
    const st2 = await w.sw.state();
    check(`${mode}, fallback on: the state says RunPod is down and steps run on the VPS, not that it waits`, !st2.waiting && st2.usingVps && st2.code === mode && word.test(st2.why) && /run on the VPS until RunPod is back/.test(st2.why), st2);
    w.finishVps(`b3-${mode}/s2`);
    const bout = await b.run;
    check(`${mode}, fallback on: it is done on the VPS`, bout.state === 'done' && bout.where === 'vps', bout);

    w.rp.state.mode = 'ok';
    const c = await w.start(`b3-${mode}/s3`);
    check(`${mode}: RunPod back, the next step runs on a build pod again`, w.fr.has(`b3-${mode}/s3`) && w.rp.starts() === 1, w.rp.calls);
    const st3 = await w.sw.state();
    check(`${mode}: and the state no longer says it is down`, !st3.waiting && !st3.usingVps && st3.code === '' && st3.why === '', st3);
    w.fr.finish(`b3-${mode}/s3`);
    check(`${mode}: that step is done on RunPod`, (await c.run).where === 'runpod');
  }

  /* ---------------------------------------------------------------- a refusal that is not "down" never goes to the VPS */
  {
    const w = world();
    await w.sw.set({ where: 'runpod', mostPerDay: 10, fallbackToVps: true }, 'brett');
    w.rp.state.mode = 'no_price';
    const out = await (await w.start('b4/s1')).run;
    check('no price for a pod, with the fallback on: the step still waits (the fallback is only for RunPod being down)', out.state === 'back' && w.vpsRuns.length === 0, out);
    const st = await w.sw.state();
    check('and the state says it waits, with the pool\'s own words', st.waiting && st.code === 'no_price' && !st.usingVps && st.why.length > 10, st);
  }

  /* ---------------------------------------------------------------- the most per day: reached, one notice, the next day */
  {
    const w = world();
    await w.sw.set({ where: 'runpod', mostPerDay: 0.5 }, 'brett');
    const a = await w.start('b5/s1');
    check('under the limit a step runs on a build pod', w.fr.has('b5/s1') && w.notices.length === 0);
    w.tickTo(2 * HOUR);   // 2 h at $0.32 = $0.64, over $0.50
    const b = await (await w.start('b5/s2')).run;
    check('the limit reached: a new step waits (back in line) and says so; nothing is started', b.state === 'back' && b.where === 'runpod' && /most-per-day limit is reached \(\$0\.64 of \$0\.50 today\)/.test(b.why) && w.vpsRuns.length === 0 && w.rp.starts() === 1, b);
    check('the phone gets a notice, through the console\'s notice', w.notices.length === 1 && w.notices[0]!.kind === 'note' && w.notices[0]!.key === 'build-studio:slots-day-limit:2027-01-02' && /limit for today is reached: \$0\.50/.test(w.notices[0]!.title) && /New steps wait/.test(w.notices[0]!.body), w.notices);
    const c = await (await w.start('b5/s3')).run;
    const d = await (await w.start('b5/s4')).run;
    await w.sw.state();
    check('more steps wait too, and the phone got one notice, not one a step', c.state === 'back' && d.state === 'back' && w.notices.length === 1, w.notices.length);
    check('the running step was not ended', a.out() === null && w.fr.killed.length === 0 && w.fr.steps.get(stepKey('b5/s1'))?.ended === false);
    check('with the limit reached no build pod may start', (await w.sw.allowed()).yes === false && /limit is reached/.test((await w.sw.allowed()).why ?? ''), await w.sw.allowed());
    const st = await w.sw.state();
    check('the state says it waits, why, what was spent today and that the phone was told', st.waiting && st.code === 'day_limit' && st.today.reached && st.today.noticed && st.today.spent === 0.64 && st.today.left === 0 && /most-per-day limit is reached/.test(st.why), st);
    check('the day and the notice are a row of the store', same([(w.stateRow(ROW_SLOTS_DAY) as any)?.day, (w.stateRow(ROW_SLOTS_DAY) as any)?.noticed], ['2027-01-02', true]), w.stateRow(ROW_SLOTS_DAY));
    check('with the fallback on, a reached limit still waits (it is not RunPod being down)', (await w.sw.set({ fallbackToVps: true })).changed && (await (await w.start('b5/s5')).run).state === 'back' && w.vpsRuns.length === 0 && w.notices.length === 1);

    const up = await w.sw.set({ mostPerDay: '$2' }, 'brett');
    check('a higher limit is taken as said ("$2")', up.switch.mostPerDay === 2 && /Most per day: \$2\./.test(up.said), up);
    const e = await w.start('b5/s6');
    check('with a higher limit new steps start again, on RunPod', w.fr.has('b5/s6') && (await w.sw.state()).waiting === false);
    w.fr.finish('b5/s6'); await e.run;

    await w.sw.set({ mostPerDay: 0.5 }, 'brett');
    check('back on the low limit it waits again, and the phone is not told a second time that day', (await (await w.start('b5/s7')).run).state === 'back' && w.notices.length === 1, w.notices.length);

    w.tickTo(15 * HOUR);   // 2027-01-03 03:00 UTC: a new day
    const f = await w.start('b5/s8');
    const next = await w.sw.state();
    check('the next day starts again: new steps run, and the day counts from nothing', w.fr.has('b5/s8') && next.today.day === '2027-01-03' && next.today.spent === 0 && !next.today.reached && !next.today.noticed && !next.waiting, next.today);
    w.tickTo(2 * HOUR);
    const g = await (await w.start('b5/s9')).run;
    check('reached again the next day: it waits and the phone gets that day\'s one notice', g.state === 'back' && w.notices.length === 2 && w.notices[1]!.key.endsWith('2027-01-03'), w.notices.map((n) => n.key));
    w.fr.finish('b5/s1'); w.fr.finish('b5/s8');
    check('the steps that were running all along finish, done', (await a.run).state === 'done' && (await f.run).state === 'done' && w.fr.killed.length === 0);
  }
  {
    // a notice that could not be handed over is not counted as told, and is tried again later: still one
    let ok = false;
    const w = world({ notify: () => ({ ok, code: 'not_available' }) });
    await w.sw.set({ where: 'runpod', mostPerDay: 0.1 }, 'brett');
    const a = await w.start('b6/s1');
    w.tickTo(HOUR);
    await (await w.start('b6/s2')).run;
    await (await w.start('b6/s3')).run;
    check('Phone Connect not there: the step still waits, the notice is not marked as told, and it is not tried at every step', w.notices.length === 1 && (await w.sw.state()).today.noticed === false && (await w.sw.state()).waiting, w.notices.length);
    ok = true;
    w.tickTo(11 * 60_000);
    await (await w.start('b6/s4')).run;
    await (await w.start('b6/s5')).run;
    check('tried again later it is told, once', w.notices.length === 2 && new Set(w.notices.map((n) => n.key)).size === 1 && (await w.sw.state()).today.noticed === true, w.notices.length);
    w.fr.finish('b6/s1'); await a.run;
  }

  /* ---------------------------------------------------------------- what a change may be */
  {
    const w = world();
    const bad: string[] = [];
    for (const p of [{ where: 'aws' }, { fallbackToVps: 'yes' }, { mostPerDay: -1 }, { mostPerDay: 'lots' }, { mostPerDay: 100000 }, {}, { where: 'runpod', mostPerDay: 'lots' }]) {
      try { await w.sw.set(p as any, 'brett'); bad.push(JSON.stringify(p)); } catch (e) { if (!String((e as Error).message).length) bad.push('no words'); }
    }
    check('a value that is not one of its kind is refused in plain words, and nothing is changed or kept', bad.length === 0 && M.slotsSwitchIsDefault(await w.sw.get()) && w.stateRow(ROW_SLOTS_SWITCH) === undefined, bad);
    check('a side is taken as it is said', same(['runpod', 'RunPod', 'RunPod slots', 'run pod', 'the RunPod pods', 'vps', 'VPS slots', 'the VPS', 'aws', ''].map(M.slotsSide), ['runpod', 'runpod', 'runpod', 'runpod', 'runpod', 'vps', 'vps', 'vps', null, null]));
    check('a limit is dollars and cents in the contract\'s range', same([5, '5', '$7.50', 7.499, 0, -1, 'x', true, null, 1000, 1000.01].map(M.dayLimitValue), [5, 5, 7.5, 7.5, 0, null, null, null, null, 1000, null]));
    const again = await w.sw.set({ where: 'vps' });
    check('setting it to what it already is changes nothing and says so', !again.changed && again.changes.length === 0 && /already so/.test(again.said) && w.stateRow(ROW_SLOTS_SWITCH) === undefined, again);
    check('a day kept for another day reads as a new day; a pool that counts from less keeps what was spent',
      same(M.slotsDay({ day: '2027-01-01', base: 3, spent: 2, noticed: true }, '2027-01-02', 4), { day: '2027-01-02', base: 4, spent: 0, noticed: false })
      && same(M.slotsDay({ day: '2027-01-02', base: 3, spent: 2, noticed: true }, '2027-01-02', 6), { day: '2027-01-02', base: 3, spent: 3, noticed: true })
      && same(M.slotsDay({ day: '2027-01-02', base: 3, spent: 2, noticed: false }, '2027-01-02', 1), { day: '2027-01-02', base: 0, spent: 2, noticed: false }));
  }

  /* ---------------------------------------------------------------- each slot says where it runs */
  {
    const doc: M.Doc = { rev: 1, items: [{ id: 'b7', title: 'B', status: 'building', steps: [
      { id: 's1', title: 'One', status: 'running', place: { where: 'runpod', said: 'RunPod', pod: 'pod9', podName: 'axf-build-1', at: '2027-01-02T10:00:00Z' } },
      { id: 's2', title: 'Two', status: 'running', place: { where: 'vps', said: 'VPS', pod: '', podName: '', at: '2027-01-02T10:00:00Z' } },
      { id: 's3', title: 'Three', status: 'running' },
    ] }] };
    const slots = { total: 4, used: 3, free: 1, slots: [{ slot: 1, id: 'b7', step: 's1' }, { slot: 2, id: 'b7', step: 's2' }, { slot: 3, id: 'b7', step: 's3' }, { slot: 4, empty: true }] };
    const r = slotsReport(doc, slots, 'runpod');
    check('what the pipeline reports says of each slot in use where its step runs, RunPod or VPS', same(r.slots.slice(0, 3).map((x: any) => [x.slot, x.where, x.whereSaid, x.pod]), [[1, 'runpod', 'RunPod', 'axf-build-1'], [2, 'vps', 'VPS', ''], [3, 'vps', 'VPS', '']]), r.slots);
    check('a free slot says where the next step goes, and the report counts each side', same([r.slots[3].next, r.slots[3].nextSaid, r.where, r.whereSaid, r.running], ['runpod', 'RunPod', 'runpod', 'RunPod', { vps: 2, runpod: 1 }]) && r.whereLine === '1 on RunPod, 2 on VPS. New steps go to RunPod.' && r.total === 4, r);
    check('with no switch given a free slot goes to the VPS, and a step with no place ran on the VPS', slotsReport(doc, slots).slots[3].next === 'vps' && stepWhere(null).where === 'vps' && stepWhere({ place: { where: 'moon' } }).where === 'vps');
  }

  /* ---------------------------------------------------------------- nothing kept in a file or the browser */
  {
    const fs: any = await import('node:fs');
    const path: any = await import('node:path');
    const url: any = await import('node:url');
    const src: string = fs.readFileSync(path.join(path.dirname(url.fileURLToPath(import.meta.url)), 'switch.ts'), 'utf8');
    const imports = [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]).sort();
    check('switch.ts reads only files of its own plugin, and keeps nothing in a file or the browser', same(imports, ['./build-pods', './contract', './dispatch', './model']) && !/localStorage|sessionStorage|indexedDB|writeFile|appendFile|document\.cookie|node:/.test(src), imports);
  }

  /* ---------------------------------------------------------------- how many slots and pods: the slot limit's number, when there is one */
  {
    const w = world();
    let last: { limit: number; on?: string; step?: { cpuCores: number; memGb: number } } | null = null;
    const sw = createSwitch({ store: w.store, podPrice: () => POD_PRICE, slots: () => last });
    await sw.set({ where: 'runpod', mostPerDay: 20 }, 'brett');
    const none = await sw.state();
    check('with no slot limit worked out yet, the slots are the step slots set by hand', none.slots === 6 && none.pods === 2 && (await sw.allowed()).mostPods === Math.ceil((6 + M.EMERGENCY_SLOTS) / 5), none.slots);
    last = { limit: 22, on: 'runpod', step: { cpuCores: 1, memGb: 3 } };
    const st = await sw.state();
    const leave = await sw.allowed();
    check('the slot limit\'s number is what the switch shows on RunPod: more than 12 slots, on as many pods as carry them', st.slots === 22 && st.pods === 5 && st.sides.find((x) => x.id === 'runpod')?.slots === 22 && st.perHour === Math.round(5 * POD_PRICE * 10_000) / 10_000 && /22 slots on 5 build pods/.test(st.line), st.line);
    check('and as many build pods may start as that number needs, with the emergency slots', leave.yes === true && leave.mostPods === Math.ceil((22 + M.EMERGENCY_SLOTS) / 5), leave);
    check('a limit worked out for RunPod says nothing of the VPS side: that stays the step slots set by hand', st.sides.find((x) => x.id === 'vps')?.slots === 6);
    last = { limit: 12, on: 'runpod', step: { cpuCores: 0.5, memGb: 1 } };
    check('lighter steps, more on a pod: fewer pods for the same slots', (await sw.state()).pods === 1 && (await sw.allowed()).mostPods === 1);
    last = { limit: 4, on: 'vps' };
    check('a limit worked out for the VPS is not taken for RunPod\'s', (await sw.state()).slots === 6 && (await sw.state()).sides.find((x) => x.id === 'vps')?.slots === 4);
    last = { limit: 0, on: 'runpod' };
    check('a limit of none still lets one pod be tried, so RunPod itself can say what is in the way', (await sw.allowed()).mostPods === 1 && (await sw.state()).slots === 0);
    const broken = createSwitch({ store: w.store, slots: () => { throw new Error('no limit yet'); } });
    check('a limit that cannot be read is the step slots set by hand, not an error', (await broken.state()).slots === 6);
  }

  await checkTests();

  console.log(`build-studio switch: ${passed} passed, ${failed} failed`);
  proc.exit(failed ? 1 : 0);
}

/* ================================================================== the RunPod check: one real step on a real pod
 * A made-up RunPod (the guarded door), a made-up runner on the check pod, a made-up GitHub behind fetch and a clock
 * that moves only when the check sleeps. The real store and the real switch. */

const CLAUDE = 'sk-ant-oat01-made-up-claude-sign-in-9XyZ';
const GITHUB = 'ghs_madeUpGitHubAppToken0123456789abcd';
const KEYS = { CLAUDE_CODE_OAUTH_TOKEN: CLAUDE, GITHUB_TOKEN: GITHUB };
const REPO = 'https://github.com/MossesX/AmberX-AXF.git';
const CHECK_PRICE = 0.08;
const COMMIT = 'abc1234def567890abc1234def567890abc12345';

type CheckMode = 'ok' | 'no_key' | 'wrong_key' | 'no_credit' | 'pull_fails' | 'runner_silent' | 'step_fails' | 'no_branch' | 'no_delete' | 'no_stop' | 'no_price';

function checkWorld(o: { mode?: CheckMode; limit?: number; image?: string } = {}) {
  let clock = Date.parse('2027-01-02T10:00:00Z');
  const tables = new Map<string, ReturnType<typeof memoryTable>>();
  const settings = new Map<string, unknown>();
  const ctx = {
    table: (id: string) => { if (!tables.has(id)) tables.set(id, memoryTable()); return tables.get(id)!; },
    settings: { all: async () => Object.fromEntries(settings), get: async (k: string) => settings.get(k), set: async (k: string, v: unknown) => { settings.set(k, v); return v; }, reset: async () => undefined },
  } as unknown as StoreContext;
  const store = createStore(ctx, { now: () => new Date(clock).toISOString() });
  const w = { mode: (o.mode ?? 'ok') as CheckMode, image: o.image ?? 'ghcr.io/mossesx/axf-build-pod:stable' };
  const calls: string[] = [];
  const pods: RunpodPod[] = [];
  const made: BuildPodInput[] = [];
  let n = 0;
  const keyNo = (): any => (w.mode === 'no_key' ? { ok: false, code: 'no_key', message: 'RunPod has no key.' } : w.mode === 'wrong_key' ? { ok: false, code: 'wrong_key', message: 'RunPod refused the key.' } : null);
  const door: RunpodDoor = {
    listPods: async () => { calls.push('listPods'); return keyNo() ?? { ok: true, data: pods.map((p) => ({ ...p })) }; },
    balance: async () => { calls.push('balance'); return keyNo() ?? { ok: true, data: { balanceAmount: 20, billingMode: 'PREPAID' } }; },
    priceOf: async () => { calls.push('priceOf'); return keyNo() ?? { ok: true, data: w.mode === 'no_price' ? null : CHECK_PRICE }; },
    stopPod: async (id) => { calls.push(`stopPod ${id}`); const p = pods.find((x) => x.id === id); if (p && w.mode !== 'no_stop') p.status = 'EXITED'; return { ok: true, data: {} }; },
    startPod: async (id) => { calls.push(`startPod ${id}`); return { ok: false, code: 'invalid', message: 'not here' }; },
    createPod: async (input, y = {}) => {
      calls.push(`createPod${y.yes ? ' yes' : ''}`);
      const k = keyNo(); if (k) return k;
      if (w.mode === 'no_credit') return { ok: false, code: 'no_credit', message: 'RunPod has no credit left.' };
      if (!y.yes) return { ok: false, code: 'ask', message: 'Say yes.', ask: { id: `ask-${++n}`, perHour: CHECK_PRICE } };
      made.push(JSON.parse(JSON.stringify(input)));
      const p: RunpodPod = { id: `chk${++n}`, name: input.name, status: 'RUNNING', cost: CHECK_PRICE };
      pods.push(p);
      // the image cannot be pulled: RunPod gives up on the pod after a while
      if (w.mode === 'pull_fails') setTimeout(() => undefined, 0);
      return { ok: true, data: { ...p } };
    },
  };
  let looks = 0;
  const started: any[] = [];
  const stopped: string[] = [];
  const runner: PodStepRunner = {
    health: async () => { looks++; if (w.mode === 'pull_fails' && looks >= 2) pods.forEach((p) => { p.status = 'EXITED'; }); return { ok: w.mode !== 'pull_fails' && w.mode !== 'runner_silent' }; },
    running: async () => ({ ok: true, steps: [] }),
    start: async (_pod, body) => { started.push(JSON.parse(JSON.stringify(body))); if (w.mode !== 'no_branch') branches.set(String(body.branch), COMMIT); return { ok: true, step: { id: String(body.id), state: 'running', ended: false, why: '', exitCode: null, branch: String(body.branch), commit: '', pushed: false, left: 0, bootId: 'b1', usage: null } }; },
    state: async (_pod, step) => ({ ok: true, step: { id: step, state: w.mode === 'step_fails' ? 'failed' : 'done', ended: true, why: w.mode === 'step_fails' ? `claude could not sign in with ${CLAUDE}` : '', exitCode: w.mode === 'step_fails' ? 1 : 0, branch: '', commit: w.mode === 'step_fails' ? '' : COMMIT, pushed: w.mode !== 'step_fails', left: 0, bootId: 'b1', usage: null } }),
    log: async (_p, _s, from) => ({ ok: true, next: from, lines: [] }),
    stop: async (_pod, step) => { stopped.push(step); return { ok: false, code: 'unknown', message: '' }; },
    forget: async () => ({ ok: true }),
  };
  const branches = new Map<string, string>();
  const gh: string[] = [];
  const bearers = new Set<string>();
  const fetch = async (url: string, init: any = {}) => {
    const u = new URL(url); const m = String(init.method ?? 'GET');
    gh.push(`${m} ${u.pathname}`); bearers.add(String(init.headers?.authorization ?? ''));
    const res = (status: number, body?: unknown) => ({ status, json: async () => body });
    const b = u.pathname.match(/^\/repos\/MossesX\/AmberX-AXF\/branches\/(.+)$/);
    if (b && m === 'GET') { const name = decodeURIComponent(b[1]!); return branches.has(name) ? res(200, { name, commit: { sha: branches.get(name) } }) : res(404, { message: 'Branch not found' }); }
    const r = u.pathname.match(/^\/repos\/MossesX\/AmberX-AXF\/git\/refs\/heads\/(.+)$/);
    if (r && m === 'DELETE') { const name = r[1]!.split('/').map(decodeURIComponent).join('/'); if (w.mode === 'no_delete') return res(403, { message: 'Resource not accessible by integration' }); return branches.delete(name) ? res(204) : res(422, { message: 'Reference does not exist' }); }
    return res(404, {});
  };
  const raw = createSwitch({ store, now: () => clock });
  const notices: SwitchNotice[] = [];
  const check2 = createRunpodCheck({
    store: { get: () => ctx.table('runpod-check').get('check'), put: (row) => ctx.table('runpod-check').put('check', row) },
    door, runner, sw: () => raw, fetch, now: () => clock, sleep: async (ms) => { clock += ms; }, notify: (x) => { notices.push(x); return { ok: true }; },
    spec: async () => { if (!w.image) throw new Error('No image is set for the build pods (Build Studio settings, "Build pod image").'); return { image: w.image, env: { AXF_POD_TOKEN: 'pod-token-made-up' }, ports: ['7300/http'] }; },
    image: async () => w.image,
  });
  const sw = withCheck(raw, check2);
  return {
    w, store, raw, sw, check: check2, door, calls, pods, made, started, stopped, branches, gh, bearers, notices, tables,
    row: () => tables.get('runpod-check')?.doc.get('check') as any,
    setup: async () => { if (o.limit !== 0) await raw.set({ mostPerDay: o.limit ?? 5 }, 'brett'); },
    tickTo: (ms: number) => { clock += ms; }, now: () => clock,
    creates: () => calls.filter((c) => c.startsWith('createPod')).length,
  };
}

async function checkTests() {
  /* ---- passed: turning RunPod on checks first, then it is on, with when it was checked */
  {
    const c = checkWorld();
    await c.setup();
    const on = await c.sw.set({ where: 'runpod' }, 'brett');
    check('check: turning RunPod on the first time does not turn it on yet: it is checked first, and says why and the price', on.changed === true && (await c.raw.get()).where === 'vps' && on.check?.state === 'waiting' && /checked first/.test(on.said) && /first time/.test(on.check.reason) && /\$0\.080 an hour/.test(on.said) && c.creates() === 0, on);
    check('check: until the check passed steps go to the VPS', (await c.raw.place()).where === 'vps' && (await c.raw.allowed()).yes === false);
    check('check: it waits for the keys of the pipeline\'s next step', await c.check.wantsKeys() === true && /next step/.test((await c.sw.state()).check!.said));
    check('check: keys without a GitHub repository are not taken', c.check.lend(KEYS, 'https://example.com/x.git') === false && c.check.lend({ CLAUDE_CODE_OAUTH_TOKEN: CLAUDE }, REPO) === false);
    check('check: the keys of a step are lent to it', c.check.lend({ ...KEYS }, REPO) === true);
    await c.check.settled();
    const st = await c.sw.state();
    const v = st.check!;
    check('check passed: every part passed, in order, each said in plain words', v.state === 'passed' && v.parts.length === CHECK_PARTS.length && v.parts.every((p) => p.state === 'passed' && p.said.length > 10 && p.stateSaid === 'Passed'), v.parts.map((p) => [p.id, p.state, p.said]));
    check('check passed: RunPod is on now, and steps go to RunPod', st.where === 'runpod' && (await c.raw.place()).where === 'runpod' && (await c.raw.get()).by === 'brett', st.where);
    check('check passed: it says when it was last checked, and what it cost', /^Last checked 2027-01-02 \d\d:\d\d UTC: passed\.$/.test(v.lastChecked) && /cost/.test(v.said) && v.cost >= 0 && v.priceSaid === 'about $0.080 an hour', [v.lastChecked, v.said]);
    check('check passed: one small build pod was started with the yes, from the image, one slot', c.made.length === 1 && c.made[0]!.cpu.vcpuCount === 2 && c.made[0]!.image === c.w.image && c.made[0]!.env?.AXF_POD_SLOTS === '1' && c.calls.includes('createPod yes'), c.made);
    const sent = c.started[0] ?? {};
    check('check passed: one tiny step of Claude Code was sent, on its own branch off main, with the keys, on Opus', sent.branch?.startsWith('axf-check/runpod-') && sent.base === 'main' && sent.model === 'opus' && sent.repo === REPO && same(sent.secrets, KEYS) && /RUNPOD-CHECK\.md/.test(sent.step), { ...sent, secrets: Object.keys(sent.secrets ?? {}) });
    check('check passed: its branch was read back from GitHub and deleted, with the step\'s own GitHub key', c.gh.some((g) => g.startsWith('GET /repos/MossesX/AmberX-AXF/branches/axf-check')) && c.gh.some((g) => g.startsWith('DELETE /repos/MossesX/AmberX-AXF/git/refs/heads/axf-check/')) && c.branches.size === 0 && same([...c.bearers], [`Bearer ${GITHUB}`]), c.gh);
    check('check passed: the pod was stopped, and RunPod says it stopped', c.calls.includes(`stopPod ${c.pods[0]!.id}`) && c.pods[0]!.status === 'EXITED');
    const kept = JSON.stringify([...c.tables.values()].map((t) => [...t.doc.values()]));
    check('check passed: no key is kept anywhere, and the row is the check\'s own schema', !kept.includes(CLAUDE) && !kept.includes(GITHUB) && c.row()?.$axf === RUNPOD_CHECK_SCHEMA, kept.slice(0, 200));
    check('check passed: the phone was told once', c.notices.length === 1 && /passed/.test(c.notices[0]!.title), c.notices);

    /* ---- it runs again only after the key or the image changed */
    const creates = c.creates();
    await c.sw.set({ where: 'vps' }, 'brett');
    const again = await c.sw.set({ where: 'runpod' }, 'brett');
    check('check: turned on again with nothing changed, RunPod is on at once with no new check', again.check?.state === 'passed' && (await c.raw.get()).where === 'runpod' && c.creates() === creates && /Last checked/.test(again.said), again.said);
    for (let i = 0; i < 3; i++) await c.sw.state();
    check('check: looked at again and again with nothing changed, it never runs again', c.creates() === creates && (await c.raw.get()).where === 'runpod' && c.row().state === 'passed');
    c.w.image = 'ghcr.io/mossesx/axf-build-pod:sha-1234567';
    const st2 = await c.sw.state();
    check('check: the image changed with RunPod on: back to the VPS and it is checked again, saying why', st2.where === 'vps' && st2.check?.state === 'waiting' && st2.check.reason === 'the build pod image changed', [st2.where, st2.check?.state, st2.check?.reason]);
    c.check.lend({ ...KEYS }, REPO);
    await c.check.settled();
    check('check: it passed with the new image and RunPod is on again, by itself', (await c.raw.get()).where === 'runpod' && c.row().state === 'passed' && c.row().passedImage === c.w.image && c.creates() === creates + 2);
    // the key: RunPod says it has none (the key was removed), then takes one again
    const k1 = c.creates();
    await c.check.watch({ ...(await c.raw.state()), code: 'no_key' });
    c.w.mode = 'ok';
    check('check: RunPod saying it has no key is noted, nothing runs yet', c.row().keyGap === true && c.creates() === k1 && c.row().state === 'passed');
    c.tickTo(60_000);
    const st3 = await c.sw.state();
    check('check: the key taken again (a new key): back to the VPS and checked again', st3.where === 'vps' && st3.check?.state === 'waiting' && st3.check.reason === 'the RunPod key changed', st3.check);
    c.check.lend({ ...KEYS }, REPO);
    await c.check.settled();
    check('check: passed with the new key, RunPod on again, and the key change is forgotten', (await c.raw.get()).where === 'runpod' && c.row().keyGap === false);

    /* ---- "check runpod" asked for: the same check; RunPod stays where it was */
    const ask = await c.check.ask('brett', KEYS, REPO);
    await c.check.settled();
    check('check runpod: asked with keys it starts at once and passes; RunPod stays on', ask.started === true && c.row().state === 'passed' && c.row().reason === 'asked' && (await c.raw.get()).where === 'runpod', ask.said);
  }

  /* ---- failed at each part: stays on the VPS, says which part and what to do, the pod is stopped every time */
  const fails: Array<[CheckMode, string, RegExp]> = [
    ['no_credit', 'pod', /no credit/i],
    ['no_price', 'pod', /does not say what the check pod costs/],
    ['pull_fails', 'runner', /could not be pulled or did not start/],
    ['runner_silent', 'runner', /never answered in 10 minutes/],
    ['step_fails', 'step', /ended failed/],
    ['no_branch', 'branch', /is not on GitHub/],
    ['no_delete', 'delete', /did not delete/],
    ['no_stop', 'stop', /did not say it stopped/],
  ];
  for (const [mode, at, said] of fails) {
    const c = checkWorld({ mode });
    await c.setup();
    await c.sw.set({ where: 'runpod' }, 'brett');
    c.check.lend({ ...KEYS }, REPO);
    await c.check.settled();
    const st = await c.sw.state();
    const v = st.check!;
    const p = v.parts.find((x) => x.id === at)!;
    check(`check failed (${mode}): it fails at "${at}" and says it in plain words`, v.state === 'failed' && v.failedPart === at && p.state === 'failed' && said.test(p.said) && v.title.startsWith('RunPod check failed: '), [v.state, v.failedPart, p?.said]);
    check(`check failed (${mode}): RunPod stays off, steps run on the VPS, and it says what to do`, st.where === 'vps' && (await c.raw.place()).where === 'vps' && v.todo.length > 30 && /stays off/.test(v.said), [st.where, v.todo]);
    const podMade = c.pods.length > 0;
    check(`check failed (${mode}): the check pod is stopped${podMade ? '' : ' (none was started)'}`, podMade ? c.calls.includes(`stopPod ${c.pods[0]!.id}`) : v.parts.find((x) => x.id === 'stop')!.state === 'skipped', c.calls);
    check(`check failed (${mode}): the parts after it did not run, except the clean-up`, v.parts.slice(v.parts.findIndex((x) => x.id === at) + 1).every((x) => ['skipped', 'passed', 'failed'].includes(x.state) && (x.id === 'delete' || x.id === 'stop' || x.state === 'skipped')), v.parts.map((x) => [x.id, x.state]));
    check(`check failed (${mode}): no key in what it says or keeps`, !JSON.stringify([v, c.row()]).includes(CLAUDE) && !JSON.stringify([v, c.row()]).includes(GITHUB));
  }
  {
    // a failed check with RunPod on (the image changed) turns RunPod off again
    const c = checkWorld();
    await c.setup();
    await c.sw.set({ where: 'runpod' }, 'brett');
    c.check.lend({ ...KEYS }, REPO); await c.check.settled();
    c.w.image = 'ghcr.io/mossesx/not-a-build-pod:1'; c.w.mode = 'pull_fails';
    await c.sw.state();
    c.check.lend({ ...KEYS }, REPO); await c.check.settled();
    check('check failed after the image changed: RunPod is off, on the VPS, and the pod stopped', (await c.raw.get()).where === 'vps' && c.row().state === 'failed' && c.row().failedPart === 'runner' && c.pods.every((p) => p.status === 'EXITED'));
  }
  {
    // the day's limit leaves too little for the check pod
    const c = checkWorld({ limit: 0.02 });
    await c.setup();
    await c.sw.set({ where: 'runpod' }, 'brett');
    c.check.lend({ ...KEYS }, REPO); await c.check.settled();
    const v = (await c.sw.state()).check!;
    check('check: within the day\'s limit: too little left and no pod is started', v.failedPart === 'pod' && /only \$0\.02 of today/.test(v.parts.find((x) => x.id === 'pod')!.said) && c.creates() === 0, v.parts[1]);
  }
  {
    // no image set
    const c = checkWorld({ image: '' });
    await c.setup();
    await c.sw.set({ where: 'runpod' }, 'brett');
    c.check.lend({ ...KEYS }, REPO); await c.check.settled();
    check('check: no image set: it fails at the pod and says where to set it', c.row().failedPart === 'pod' && /Build pod image/.test(c.row().parts[1].said) && c.creates() === 0);
  }

  /* ---- no key, no limit: both are needed before anything starts */
  {
    const c = checkWorld({ mode: 'no_key', limit: 0 });
    const out = await c.sw.set({ where: 'runpod' }, 'brett');
    const v = out.check!;
    check('no key and no limit: it says both, starts nothing and RunPod stays off', v.state === 'needs' && v.needs.key && v.needs.limit && /not connected yet/.test(out.said) && /most-per-day limit/.test(out.said) && /nothing was started/.test(out.said) && (await c.raw.get()).where === 'vps' && c.creates() === 0 && !(await c.check.wantsKeys()), out.said);
    check('no key: the way to RunPod\'s settings is a button, to press; the check itself only asks RunPod through the door', v.action?.command === RUNPOD_SETTINGS_COMMAND && v.action.label === 'Open RunPod settings' && c.calls.every((x) => ['balance', 'priceOf', 'listPods'].includes(x)), [v.action, c.calls]);
    check('keys lent while it needs the key and the limit are not taken', c.check.lend({ ...KEYS }, REPO) === true && (await c.check.settled(), c.creates() === 0 && c.row().state === 'needs'));
    c.w.mode = 'ok';
    c.tickTo(60_000);   // RunPod is asked again whether it has a key after half a minute
    await c.sw.state();
    check('the key put in, but still no limit: it still waits for the number', c.row().state === 'needs' && c.row().needs.limit === true && c.row().needs.key === false);
    await c.raw.set({ mostPerDay: 5 }, 'brett');
    const st = await c.sw.state();
    check('the limit set right there: the check goes on by itself (waits for the keys), RunPod still off', st.check?.state === 'waiting' && st.where === 'vps');
    c.check.lend({ ...KEYS }, REPO); await c.check.settled();
    check('and once it passed RunPod is on', (await c.raw.get()).where === 'runpod');
  }
  {
    const c = checkWorld({ mode: 'wrong_key' });
    await c.setup();
    const out = await c.sw.set({ where: 'runpod' }, 'brett');
    check('a key RunPod does not take: it says so, with the same button, and starts nothing', out.check?.state === 'needs' && out.check.needs.key && !out.check.needs.limit && /did not take its key/.test(out.said) && out.check.action?.command === RUNPOD_SETTINGS_COMMAND && c.creates() === 0, out.said);
  }
  {
    const c = checkWorld({ limit: 0 });
    const out = await c.sw.set({ where: 'runpod' }, 'brett');
    check('no limit only: it asks for the number and starts nothing', out.check?.state === 'needs' && !out.check.needs.key && out.check.needs.limit && /set the most per day to/.test(out.said) && out.check.action === null && c.creates() === 0, out.said);
  }

  /* ---- waiting: turned back to the VPS drops it; no keys in half an hour fails at the keys */
  {
    const c = checkWorld();
    await c.setup();
    await c.sw.set({ where: 'runpod' }, 'brett');
    await c.sw.set({ where: 'vps' }, 'brett');
    check('turned back to the VPS while the check waits: it no longer waits, nothing started', !(await c.check.wantsKeys()) && c.creates() === 0 && c.row().state === 'none');
    await c.sw.set({ where: 'runpod' }, 'brett');
    c.tickTo(CHECK_KEYS_WAIT_MS + 1000);
    const st = await c.sw.state();
    check('no step brought the keys in half an hour: failed at the keys, says what to do, nothing started', st.check?.state === 'failed' && st.check.failedPart === 'keys' && /Claude worker/.test(st.check.todo) && c.creates() === 0 && st.where === 'vps', st.check);
  }
  {
    // the runner never answers: the clock passes the ready limit and the pod is stopped
    const c = checkWorld({ mode: 'runner_silent' });
    await c.setup();
    await c.sw.set({ where: 'runpod' }, 'brett');
    const t0 = c.now();
    c.check.lend({ ...KEYS }, REPO); await c.check.settled();
    check('the runner never answers: it gave up after the ready limit, not before, and stopped the pod', c.now() - t0 >= CHECK_READY_MS && c.pods[0]!.status === 'EXITED' && c.started.length === 0);
  }
}

main().catch((e) => { console.error(e); proc.exit(1); });
