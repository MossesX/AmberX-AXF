/**
 * The pool of build pods (build-pods.ts) against a made-up RunPod, a made-up runner and a made-up clock.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/build-pods.test.ts
 *
 * The made-up RunPod answers as the RunPod plugin's guarded service does: reads at once, stop at once, create and
 * start with an ask first and only once with the yes for that exact ask, its own most-per-hour limit on top.
 *
 * Fails when:
 *   - a pod starts without the switch's yes (off to begin with), or RunPod is called at all while it is off
 *   - the slots of a pod do not come from its power (its cores and memory after what it keeps, against what a step
 *     uses), a GPU or a fixed number decides them, or a pod that holds fewer than before loses a running step
 *   - a step that needs a slot does not start a pod, six steps do not share one, a seventh does not start a second,
 *     seven steps asking at once start more than two, or a step asked twice takes two slots
 *   - a pod does not turn ready when RunPod and its runner say so
 *   - an idle pod is stopped before 10 minutes or not at 10, still costs after it, a process is left on it, or a
 *     stopped pod is not started again before a new one is made
 *   - a pod that dies in the middle (RunPod says it stopped, no longer has it, its runner goes silent, or it never
 *     comes up) is not reported at once with exactly its steps, its steps keep a slot, or the report is lost on a
 *     restart before the pipeline heard it
 *   - the pool starts a pod over the switch's limit, past its most pods, or over RunPod's own limit
 *   - RunPod with no key, a wrong key, no credit or not answering does not say which, or starts something
 *   - how many, how busy, the price per hour or the cost so far on the view is wrong
 *   - a key or a pod's env shows in a log line or an answer, or the pool imports something or stores outside its table
 */
import {
  createBuildPods, slotsOnPod, podPower, DEFAULT_CPU, IDLE_STOP_MS, START_LIMIT_MS, RUNNER_MISSES, STEP_NEEDS, POD_KEEPS,
  type Allowed, type BuildPodInput, type BuildPodRunner, type DeadPod, type PoolTable, type RunpodDoor, type RunpodPod,
} from './build-pods';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
let passed = 0; let failed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) passed++; else { failed++; console.error(`FAIL ${name}${detail !== '' ? `: ${JSON.stringify(detail)?.slice(0, 600)}` : ''}`); }
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const KEY = 'rpa_TESTKEYabcdefghijklmnop0123';
const ENV_SECRET = 'runner-token-do-not-log-4471';
const PRICE = 0.32;               // 8 vCPU at $0.04

/** A made-up RunPod behind the guarded service's shape. */
function fakeRunpod(init: { key?: string | null; credit?: number; limit?: number } = {}) {
  const state = {
    key: init.key === undefined ? KEY : init.key as string | null,
    keys: [KEY],
    credit: init.credit ?? 25,
    limit: init.limit ?? 2,
    down: false,
    pods: [] as RunpodPod[],
    asks: new Map<string, string>(),
    inputs: [] as BuildPodInput[],
    next: 1,
  };
  const calls: string[] = [];
  const gate = (): { ok: false; code: string; message: string } | null => {
    if (!state.key) return { ok: false, code: 'no_key', message: 'RunPod has no key yet.' };
    if (state.down) return { ok: false, code: 'not_answering', message: 'RunPod is not answering.' };
    if (!state.keys.includes(state.key)) return { ok: false, code: 'wrong_key', message: 'RunPod did not take the key.' };
    return null;
  };
  /** the guard's ask-then-yes: the call runs only with the yes for this exact call, once */
  const gated = async (op: string, args: unknown, perHour: number, yes: string | undefined, run: () => RunpodPod): Promise<any> => {
    if (!state.limit) return { ok: false, code: 'no_limit', message: 'No most-per-hour limit is set.' };
    if (perHour > state.limit) return { ok: false, code: 'over_limit', message: 'Over your limit.' };
    const print = `${op}:${JSON.stringify(args)}`;
    if (yes !== undefined) {
      if (state.asks.get(yes) !== print) return { ok: false, code: 'refused', message: 'That yes is not for this.' };
      state.asks.delete(yes);
      return { ok: true, data: run() };
    }
    const id = `ask-${state.next++}`;
    state.asks.set(id, print);
    return { ok: false, code: 'ask', message: 'Say yes to go ahead.', ask: { id, what: op, perHour } };
  };
  const door: RunpodDoor = {
    listPods: async () => { calls.push('listPods'); return gate() ?? { ok: true, data: state.pods.map((p) => ({ ...p })) }; },
    balance: async () => { calls.push('balance'); return gate() ?? { ok: true, data: { balanceAmount: state.credit, billingMode: 'PREPAID' } }; },
    priceOf: async (i) => { calls.push('priceOf'); return gate() ?? { ok: true, data: i.cpu ? Math.round(i.cpu.vcpuCount * 0.04 * 1000) / 1000 : null }; },
    stopPod: async (id) => {
      calls.push(`stopPod ${id}`);
      const g = gate(); if (g) return g;
      const p = state.pods.find((x) => x.id === id);
      if (!p) return { ok: false, code: 'not_found', message: 'RunPod has no such pod.' };
      p.status = 'EXITED';
      return { ok: true, data: { ...p } };
    },
    createPod: async (input: BuildPodInput, y = {}) => {
      calls.push(`createPod${y.yes ? ' yes' : ''}`);
      if (y.yes) state.inputs.push(input);
      const g = gate(); if (g) return g;
      return gated('createPod', input, input.cpu.vcpuCount * 0.04, y.yes, () => {
        const p: RunpodPod = { id: `pod${state.next++}`, name: input.name, status: 'PROVISIONING', cost: input.cpu.vcpuCount * 0.04, image: input.image, env: input.env };
        state.pods.push(p);
        return { ...p };
      });
    },
    startPod: async (id, y = {}) => {
      calls.push(`startPod ${id}${y.yes ? ' yes' : ''}`);
      const g = gate(); if (g) return g;
      const p = state.pods.find((x) => x.id === id);
      if (!p) return { ok: false, code: 'not_found', message: 'RunPod has no such pod.' };
      return gated('startPod', { id }, PRICE, y.yes, () => { p.status = 'RUNNING'; return { ...p }; });
    },
  };
  return { door, state, calls, count: (s: string) => calls.filter((c) => c === s || c.startsWith(`${s} `)).length };
}

/** A made-up runner: answers for the pods that are up, and knows what is running on each. */
function fakeRunner() {
  const up = new Set<string>();
  const running = new Map<string, Set<string>>();
  const stops: string[] = [];
  const runner: BuildPodRunner = {
    hello: async (pod) => (up.has(pod.id) ? { ok: true, running: [...(running.get(pod.id) ?? [])] } : { ok: false }),
    stop: async (pod, step) => { stops.push(`${pod.id} ${step}`); if (!up.has(pod.id)) return { ok: false }; running.get(pod.id)?.delete(step); return { ok: true }; },
  };
  const run = (pod: string, step: string) => { if (!running.has(pod)) running.set(pod, new Set()); running.get(pod)!.add(step); };
  return { runner, up, running, stops, run };
}

function memoryTable(): PoolTable & { doc: Map<string, unknown>; puts: number } {
  const doc = new Map<string, unknown>();
  const t = {
    doc, puts: 0,
    get: async (id: string) => (doc.has(id) ? JSON.parse(JSON.stringify(doc.get(id))) : null),
    put: async (id: string, d: unknown) => { t.puts++; doc.set(id, JSON.parse(JSON.stringify(d))); },
    delete: async (id: string) => { doc.delete(id); },
    rows: async () => [...doc.keys()],
  };
  return t;
}

const stringsIn = (v: unknown, out: string[] = []): string[] => {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => stringsIn(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => stringsIn(x, out));
  return out;
};

const MIN = 60_000;

async function main() {
  const logs: string[] = [];
  const returned: unknown[] = [];
  const keep = <T>(r: T) => { returned.push(r); return r; };
  let clock = Date.parse('2027-01-02T10:00:00Z');
  const now = () => clock;
  const podSpec = { image: 'ghcr.io/mossesx/axf-build-pod:1', env: { RUNNER_TOKEN: ENV_SECRET } };
  /** what a step uses, as measured (made up): with it the default pod (8 cores, 16 GB) carries 6 */
  let stepUse: { cpuCores: number; memGb: number } | null = { cpuCores: 1, memGb: 2.5 };
  /** a pool with everything made up; `leave` is the switch */
  const world = (o: { leave?: Allowed | null; rp?: ReturnType<typeof fakeRunpod>; table?: ReturnType<typeof memoryTable>; rn?: ReturnType<typeof fakeRunner> } = {}) => {
    const rp = o.rp ?? fakeRunpod();
    const rn = o.rn ?? fakeRunner();
    const table = o.table ?? memoryTable();
    const dead: DeadPod[] = [];
    const pool = createBuildPods({ runpod: rp.door, runner: rn.runner, table, pod: podSpec, now, step: () => stepUse, log: (l) => logs.push(l), ...(o.leave === null ? {} : { allowed: o.leave ?? (() => ({ yes: true, mostPerHour: 1 })) }) });
    pool.onDead((d) => dead.push(d));
    /** RunPod brings every pod up and its runner answers */
    const bringUp = () => { for (const p of rp.state.pods) if (p.status === 'PROVISIONING' || p.status === 'RUNNING') { p.status = 'RUNNING'; rn.up.add(p.id); } };
    return { rp, rn, table, pool, dead, bringUp };
  };

  /* ---- the slots of a pod come from its power, not a fixed number */
  check('a pod\'s cores and memory come from its CPU type and count, or as measured', same(podPower({ cpu: { id: 'cpu5c', vcpuCount: 8 } }), { cores: 8, memGb: 16 }) && same(podPower({ cpu: { id: 'cpu3g', vcpuCount: 4 } }), { cores: 4, memGb: 16 })
    && same(podPower({ cpu: { id: 'cpu5m', vcpuCount: 2 } }), { cores: 2, memGb: 16 }) && same(podPower({ cores: 12, memGb: 48 }), { cores: 12, memGb: 48 }) && same(podPower(), { cores: 8, memGb: 16 }));
  check('the default pod (8 cores, 16 GB) carries 5 steps on the guess: memory runs out first', slotsOnPod() === 5 && slotsOnPod({ cpu: { id: 'cpu5c', vcpuCount: 8 } }) === Math.min(Math.floor((8 - POD_KEEPS.cores) / STEP_NEEDS.cpuCores), Math.floor((16 - POD_KEEPS.memGb) / STEP_NEEDS.memGb)));
  check('a bigger pod holds more, a smaller one fewer: no fixed 6, and no top', slotsOnPod({ cpu: { id: 'cpu5c', vcpuCount: 32 } }) === 21 && slotsOnPod({ cpu: { id: 'cpu5g', vcpuCount: 32 } }) === 31 && slotsOnPod({ cpu: { id: 'cpu5c', vcpuCount: 2 } }) === 1 && slotsOnPod({ cores: 96, memGb: 384 }) === 95);
  check('a pod too small for one step holds none', slotsOnPod({ cores: 1, memGb: 2 }) === 0 && slotsOnPod({ cores: 0.5, memGb: 64 }) === 0);
  check('what a step really uses changes it: lighter steps, more slots; heavier, fewer', slotsOnPod({ cpu: { id: 'cpu5c', vcpuCount: 8 } }, { cpuCores: 0.5, memGb: 1 }) === 15 && slotsOnPod({ cpu: { id: 'cpu5c', vcpuCount: 8 } }, { cpuCores: 2, memGb: 6 }) === 2 && slotsOnPod({ cpu: { id: 'cpu5c', vcpuCount: 8 } }, { cpuCores: 1, memGb: 2.5 }) === 6);
  check('a GPU adds no slots: only cores and memory count', slotsOnPod({ cores: 8, memGb: 16, gpus: [{ name: 'RTX 4090', memGb: 24 }] } as any) === slotsOnPod({ cores: 8, memGb: 16 }));
  check('nothing measured, or nonsense, is the guess', slotsOnPod(null, null) === 5 && slotsOnPod(undefined, { cpuCores: -1, memGb: Number.NaN }) === 5);
  check('an idle pod stops after 10 minutes', IDLE_STOP_MS === 10 * MIN);

  /* ---- off to begin with: no yes, no start */
  {
    const w = world({ leave: null });
    const r = keep(await w.pool.take('b1/s1'));
    check('off to begin with: a step gets no pod', !r.ok && r.code === 'off' && /switched off/.test(r.message) && /No build pod was started/.test(r.message), r);
    check('off: RunPod was not called at all', w.rp.calls.length === 0, w.rp.calls);
    const v = keep(await w.pool.view());
    check('off: the view says so, in words', v.on === false && v.pods === 0 && /switched off/.test(v.said), v);
    const w2 = world({ leave: () => ({ yes: false, why: 'The pipeline runs on VPS slots.' }) });
    const r2 = keep(await w2.pool.take('b1/s1'));
    check('the switch says no: nothing starts, and why is said', !r2.ok && r2.code === 'off' && /VPS slots/.test(r2.message) && w2.rp.state.pods.length === 0 && w2.rp.calls.length === 0, r2);
    const w3 = world({ leave: () => { throw new Error('switch broke'); } });
    const r3 = keep(await w3.pool.take('b1/s1'));
    check('a switch that cannot be read counts as no', !r3.ok && r3.code === 'off' && w3.rp.calls.length === 0, r3);
    const w4 = world({ leave: () => ({ yes: 'yes' } as any) });
    check('only a real yes counts', (await w4.pool.take('b1/s1')).ok === false && w4.rp.calls.length === 0);
  }

  /* ---- a pod starts when a step needs it; a seventh step starts a second pod */
  const w = world();
  const s1 = keep(await w.pool.take('b1/s1'));
  check('a step that needs a slot starts a pod', s1.ok && s1.data.started && !s1.data.ready && w.rp.state.pods.length === 1, s1);
  check('the pod was asked for, then made with the yes for that ask, once', w.rp.count('createPod') === 2 && w.rp.calls.filter((c) => c === 'createPod yes').length === 1, w.rp.calls);
  check('it is a CPU pod from the image', !!w.rp.state.pods[0] && w.rp.state.pods[0].image === podSpec.image && /^axf-build-/.test(w.rp.state.pods[0].name), w.rp.state.pods[0]);
  const again = keep(await w.pool.take('b1/s1'));
  check('the same step asked twice keeps its one slot', again.ok && s1.ok && again.data.pod === s1.data.pod && !again.data.started && (await w.pool.view()).busy === 1);
  let t = keep(await w.pool.tick());
  check('not ready while RunPod is still bringing it up', t.ready.length === 0 && t.dead.length === 0, t);
  w.bringUp();
  t = keep(await w.pool.tick());
  check('ready when RunPod and the runner say so', s1.ok && t.ready.length === 1 && t.ready[0] === s1.data.pod && (await w.pool.seatOf('b1/s1'))?.ready === true, t);
  for (const n of [2, 3, 4, 5, 6]) { const r = keep(await w.pool.take(`b1/s${n}`)); check(`step ${n} sits on the first pod`, r.ok && s1.ok && r.data.pod === s1.data.pod && !r.data.started, r); }
  check('six steps, still one pod', w.rp.state.pods.length === 1);
  const s7 = keep(await w.pool.take('b1/s7'));
  check('a seventh step starts a second pod', s7.ok && s1.ok && s7.data.started && s7.data.pod !== s1.data.pod && w.rp.state.pods.length === 2, s7);
  w.bringUp(); await w.pool.tick();
  for (const n of [1, 2, 3, 4, 5, 6]) w.rn.run(s1.ok ? s1.data.pod : '', `b1/s${n}`);
  w.rn.run(s7.ok ? s7.data.pod : '', 'b1/s7');

  /* ---- seven steps at once: two pods, not seven */
  {
    const c = world();
    const all = await Promise.all([1, 2, 3, 4, 5, 6, 7].map((n) => c.pool.take(`b2/s${n}`)));
    all.forEach((r) => keep(r));
    check('seven steps asking at once start two pods', all.every((r) => r.ok) && c.rp.state.pods.length === 2 && new Set(all.map((r) => (r.ok ? r.data.pod : ''))).size === 2, c.rp.state.pods.length);
  }

  /* ---- the screens: how many, how busy, price per hour, cost so far */
  clock += 30 * MIN;
  let v = keep(await w.pool.view());
  check('view: two build pods, 7 of 12 slots busy', v.on && v.pods === 2 && v.ready === 2 && v.slots === 12 && v.busy === 7 && v.free === 5 && v.busyPct === 58, v);
  check('view: the price per hour', v.perHour === 0.64, v.perHour);
  check('view: the cost so far (two pods, half an hour)', Math.abs(v.spent - 0.32) < 1e-6, v.spent);
  check('view: a plain line, and a word for each pod', /2 build pods, 7 of 12 slots busy, \$0\.640 an hour/.test(v.said) && v.list.every((p) => p.said === 'Ready'), v.said);

  /* ---- an idle pod stops after 10 minutes, and nothing is left on it */
  const pod1 = s1.ok ? s1.data.pod : ''; const pod2 = s7.ok ? s7.data.pod : '';
  const rel = keep(await w.pool.release('b1/s7'));
  check('a released step frees its slot and the runner stops what is left of it', rel.data.seated && rel.data.pod === pod2 && w.rn.stops.includes(`${pod2} b1/s7`) && (await w.pool.seatOf('b1/s7')) === null, rel);
  check('releasing a step with no slot is not an error', (await w.pool.release('b9/nope')).data.seated === false);
  w.rn.run(pod2, 'b0/left-over');                                    // something nobody has a slot for
  clock += 9 * MIN + 59_000;
  t = keep(await w.pool.tick());
  check('an idle pod is not stopped before 10 minutes', t.stopped.length === 0 && w.rp.state.pods.find((p) => p.id === pod2)?.status === 'RUNNING', t);
  check('what the runner still had of a step with no slot was stopped', w.rn.stops.includes(`${pod2} b0/left-over`) && (w.rn.running.get(pod2)?.size ?? 0) === 0, w.rn.stops);
  clock += 1_000;
  t = keep(await w.pool.tick());
  check('an idle pod stops after 10 minutes', t.stopped.length === 1 && t.stopped[0] === pod2 && w.rp.state.pods.find((p) => p.id === pod2)?.status === 'EXITED', t);
  check('the busy pod keeps running', w.rp.state.pods.find((p) => p.id === pod1)?.status === 'RUNNING' && t.dead.length === 0);
  check('no process is left on the stopped pod', (w.rn.running.get(pod2)?.size ?? 0) === 0);
  v = keep(await w.pool.view());
  const spentAtStop = v.list.find((p) => p.id === pod2)?.spent ?? -1;
  check('view: one running, one stopped; the stopped one costs nothing an hour', v.pods === 1 && v.stopped === 1 && v.perHour === 0.32 && v.list.find((p) => p.id === pod2)?.said === 'Stopped', v);
  clock += 20 * MIN;
  v = keep(await w.pool.view());
  check('a stopped pod costs nothing more', v.list.find((p) => p.id === pod2)?.spent === spentAtStop, [spentAtStop, v.list.find((p) => p.id === pod2)?.spent]);
  t = keep(await w.pool.tick());
  check('a stopped pod is not a dead pod', t.dead.length === 0 && w.dead.length === 0, t);

  /* ---- a stopped pod is started again before a new one is made */
  const s8 = keep(await w.pool.take('b1/s8'));
  check('the stopped pod is started again, with a yes, and no new pod is made', s8.ok && s8.data.pod === pod2 && s8.data.started && w.rp.state.pods.length === 2 && w.rp.calls.includes(`startPod ${pod2} yes`), s8);
  w.bringUp(); await w.pool.tick();
  w.rn.run(pod2, 'b1/s8');

  /* ---- a pod dies in the middle: reported at once with its steps */
  w.rp.state.pods.find((p) => p.id === pod1)!.status = 'EXITED'; w.rn.up.delete(pod1);
  t = keep(await w.pool.tick());
  const d1 = t.dead[0];
  check('a pod that dies is reported at the next look', t.dead.length === 1 && d1?.pod === pod1 && d1.reason === 'stopped' && !!d1.said, t);
  check('the report names exactly the steps that were on it', !!d1 && d1.steps.slice().sort().join() === [1, 2, 3, 4, 5, 6].map((n) => `b1/s${n}`).join(), d1?.steps);
  check('whoever listens hears it at once', w.dead.length === 1 && w.dead[0]?.pod === pod1);
  check('its steps have no slot any more (never counted as done)', (await Promise.all([1, 2, 3, 4, 5, 6].map((n) => w.pool.seatOf(`b1/s${n}`)))).every((x) => x === null) && (await w.pool.release('b1/s3')).data.seated === false);
  check('the step on the other pod is untouched', (await w.pool.seatOf('b1/s8'))?.pod === pod2);
  check('the report waits until the pipeline heard it', (await w.pool.dead()).length === 1 && (await w.pool.view()).dead.length === 1);
  {
    // the console restarts before the pipeline heard it: a new pool on the same table still has the report and the seats
    const again2 = world({ rp: w.rp, rn: w.rn, table: w.table });
    check('a restart keeps the report of the dead pod', (await again2.pool.dead())[0]?.steps.length === 6);
    check('a restart keeps the seats and the cost so far', (await again2.pool.seatOf('b1/s8'))?.pod === pod2 && Math.abs((await again2.pool.view()).spent - (await w.pool.view()).spent) < 1e-6);
  }
  await w.pool.heard(pod1);
  check('heard: the report is dropped', (await w.pool.dead()).length === 0);
  const back = keep(await w.pool.take('b1/s1'));
  check('a step of the dead pod goes back in line and gets a slot again', back.ok && back.data.pod === pod2, back);
  v = keep(await w.pool.view());
  check('the dead pod\'s cost stays in the cost so far', v.pods === 1 && v.spent > spentAtStop + 0.3, v.spent);

  /* ---- the other ways to die */
  {
    const g = world();
    await g.pool.take('b3/s1'); await g.pool.take('b3/s2'); g.bringUp(); await g.pool.tick();
    g.rp.state.pods.length = 0;                                       // deleted under it
    const r = keep(await g.pool.tick());
    check('RunPod no longer has the pod: dead, with its steps', r.dead[0]?.reason === 'gone' && r.dead[0].steps.length === 2 && g.dead.length === 1 && g.rp.count('stopPod') === 0, r);

    const q = world();
    await q.pool.take('b4/s1'); q.bringUp(); await q.pool.tick();
    q.rn.up.clear();                                                  // RunPod says RUNNING, the runner is silent
    const r1 = keep(await q.pool.tick());
    check('one missed answer of the runner is not yet a death', r1.dead.length === 0 && RUNNER_MISSES === 2, r1);
    const r2 = keep(await q.pool.tick());
    check('a runner that stays silent: dead, with its step, and the pod is stopped so it stops costing', r2.dead[0]?.reason === 'runner_silent' && r2.dead[0].steps.join() === 'b4/s1' && q.rp.state.pods[0]?.status === 'EXITED', r2);

    const n = world();
    await n.pool.take('b5/s1');
    clock += START_LIMIT_MS - 1_000;
    check('a pod still coming up is given its time', (await n.pool.tick()).dead.length === 0);
    clock += 1_000;
    const r3 = keep(await n.pool.tick());
    check('a pod that never comes up: dead, with its step', r3.dead[0]?.reason === 'never_ready' && r3.dead[0].steps.join() === 'b5/s1' && (await n.pool.seatOf('b5/s1')) === null, r3);

    const x = world();
    await x.pool.take('b6/s1'); x.bringUp(); await x.pool.tick();
    x.rp.state.down = true;                                            // RunPod is down, the runner still answers
    const r4 = keep(await x.pool.tick());
    check('RunPod not answering is not a death while the runner answers', r4.dead.length === 0 && (await x.pool.seatOf('b6/s1')) !== null && (await x.pool.view()).trouble?.code === 'not_answering', r4);
    x.rp.state.down = false;
    await x.pool.tick();
    check('the trouble clears when RunPod answers again', (await x.pool.view()).trouble === null);
  }

  /* ---- a pod holds fewer than before (steps turned out heavier): no running step is lost, new ones go elsewhere */
  {
    const h = world();
    for (const n of [1, 2, 3, 4, 5, 6]) await h.pool.take(`b10/s${n}`);
    h.bringUp(); await h.pool.tick();
    const v0 = await h.pool.view();
    check('view: a pod says what it is made of, and its slots come from that', v0.list[0]?.cores === 8 && v0.list[0]?.memGb === 16 && v0.list[0]?.slots === 6 && v0.free === 0, v0.list[0]);
    stepUse = { cpuCores: 1, memGb: 5 };                               // measured since: 16 GB now carries 3
    const t = keep(await h.pool.tick());
    const v1 = await h.pool.view();
    check('the pod\'s slots are worked out again at the next look', v1.list[0]?.slots === 3 && v1.list[0]?.busy === 6, v1.list[0]);
    check('no running step on it was ended or lost its seat', t.dead.length === 0 && t.stopped.length === 0 && h.rn.stops.length === 0 && (await Promise.all([1, 2, 3, 4, 5, 6].map((n) => h.pool.seatOf(`b10/s${n}`)))).every((x) => x?.pod === v1.list[0]?.id));
    check('view: a pod over what it holds has no free slot, and is not more than full', v1.free === 0 && v1.busyPct === 100, [v1.free, v1.busyPct]);
    const r = keep(await h.pool.take('b10/s7'));
    check('a new step does not go on the full pod: a second pod starts for it, with the new number of slots', r.ok && r.data.started && r.data.pod !== v1.list[0]?.id && (await h.pool.view()).list.find((p) => r.ok && p.id === r.data.pod)?.slots === 3, r);
    stepUse = null;                                                     // nothing measured: the guess
    await h.pool.tick();
    const v2 = await h.pool.view();
    check('with nothing measured the slots are the guess\'s, and never more than the pod\'s runner was told when it was made', same(v2.list.map((p) => p.slots).sort(), [3, 5]), v2.list.map((p) => p.slots));
    check('a new pod\'s runner is told how many steps its power carries', same(h.rp.state.inputs.map((i: any) => i.env?.AXF_POD_SLOTS), ['6', '3']), h.rp.state.inputs.map((i: any) => i.env?.AXF_POD_SLOTS));
    stepUse = { cpuCores: 1, memGb: 2.5 };
  }

  /* ---- the switch's limit, and RunPod's own */
  {
    const a = world({ leave: () => ({ yes: true, mostPerHour: 0.5 }) });
    for (const n of [1, 2, 3, 4, 5, 6]) await a.pool.take(`b7/s${n}`);
    const r = keep(await a.pool.take('b7/s7'));
    check('a second pod over the switch\'s limit is not started', !r.ok && r.code === 'over_limit' && a.rp.state.pods.length === 1 && a.rp.calls.filter((c) => c === 'createPod yes').length === 1, r);
    const b = world({ leave: () => ({ yes: true, mostPods: 1 }) });
    for (const n of [1, 2, 3, 4, 5, 6]) await b.pool.take(`b8/s${n}`);
    const r2 = keep(await b.pool.take('b8/s7'));
    check('past the most pods at once: the step waits, nothing starts', !r2.ok && r2.code === 'full' && b.rp.state.pods.length === 1, r2);
    const c = world({ rp: fakeRunpod({ limit: 0.1 }) });
    const r3 = keep(await c.pool.take('b9/s1'));
    check('RunPod\'s own most-per-hour limit still holds', !r3.ok && r3.code === 'over_limit' && c.rp.state.pods.length === 0, r3);
    const d = world({ rp: fakeRunpod({ limit: 0 }) });
    const r4 = keep(await d.pool.take('b9/s1'));
    check('no limit set on RunPod: nothing starts, and it says so', !r4.ok && r4.code === 'no_limit' && /limit/.test(r4.message) && d.rp.state.pods.length === 0, r4);
    // the ask comes back dearer than the catalog said: no yes is given
    const e = world({ leave: () => ({ yes: true, mostPerHour: 0.35 }) });
    const create = e.rp.door.createPod;
    e.rp.door.createPod = async (input, y) => { const r5: any = await create(input, y); if (r5.code === 'ask') r5.ask.perHour = 0.9; return r5; };
    const r5 = keep(await e.pool.take('b9/s1'));
    check('an ask dearer than the switch allows gets no yes', !r5.ok && r5.code === 'over_limit' && e.rp.state.pods.length === 0 && !e.rp.calls.includes('createPod yes'), r5);
  }

  /* ---- RunPod with no key, a wrong key, no credit, not answering: says which, starts nothing */
  {
    const started = (x: ReturnType<typeof world>) => x.rp.state.pods.length > 0 || x.rp.count('createPod') > 0 || x.rp.count('startPod') > 0;
    const nk = world({ rp: fakeRunpod({ key: null }) });
    const r1 = keep(await nk.pool.take('c1/s1'));
    check('no key: says so, starts nothing', !r1.ok && r1.code === 'no_key' && /no key/.test(r1.message) && /No build pod was started/.test(r1.message) && !started(nk), r1);
    check('no key: on the view', (await nk.pool.view()).trouble?.code === 'no_key' && /no key/.test((await nk.pool.view()).said));
    const wk = world({ rp: fakeRunpod({ key: 'rpa_WRONGKEYabcdefgh987654' }) });
    const r2 = keep(await wk.pool.take('c1/s1'));
    check('a wrong key: says so, starts nothing', !r2.ok && r2.code === 'wrong_key' && !started(wk), r2);
    const nc = world({ rp: fakeRunpod({ credit: 0 }) });
    const r3 = keep(await nc.pool.take('c1/s1'));
    check('no credit: says so, starts nothing', !r3.ok && r3.code === 'no_credit' && /no credit/.test(r3.message) && !started(nc) && (await nc.pool.view()).trouble?.code === 'no_credit', r3);
    const na = world();
    na.rp.state.down = true;
    const r4 = keep(await na.pool.take('c1/s1'));
    check('RunPod not answering: says so, starts nothing', !r4.ok && r4.code === 'not_answering' && /not answering/.test(r4.message) && !started(na), r4);
    na.rp.state.down = false;
    const r5 = keep(await na.pool.take('c1/s1'));
    check('when RunPod answers again the step gets its pod', r5.ok && na.rp.state.pods.length === 1 && (await na.pool.view()).trouble === null, r5);
    check('a step needs an id', (await na.pool.take('' as any)).ok === false);
  }

  /* ---- switched off later: what runs keeps its slots, nothing new starts, idle pods can be stopped at once */
  {
    let on = true;
    const sw = world({ leave: () => ({ yes: on }) });
    await sw.pool.take('d1/s1'); sw.bringUp(); await sw.pool.tick();
    on = false;
    const r = keep(await sw.pool.take('d1/s2'));
    check('switched off: a free slot on a running pod is still used', r.ok && !r.data.started, r);
    await sw.pool.release('d1/s1'); await sw.pool.release('d1/s2');
    const r2 = keep(await sw.pool.tick({ stopIdleNow: true }));
    check('idle pods can be stopped at once', r2.stopped.length === 1 && sw.rp.state.pods[0]?.status === 'EXITED', r2);
    const r3 = keep(await sw.pool.take('d1/s3'));
    check('switched off: a stopped pod is not started again', !r3.ok && r3.code === 'off' && sw.rp.count('startPod') === 0, r3);
  }

  /* ---- nothing secret in a log or an answer; nothing kept outside the table; nothing imported */
  const everything = [...logs, ...returned.flatMap((r) => stringsIn(r))];
  check('log lines were written', logs.length > 20, logs.length);
  check('no key and no pod env in a log line or an answer', !everything.some((s) => s.includes(KEY) || s.includes(ENV_SECRET) || s.includes('WRONGKEY')), everything.filter((s) => s.includes(KEY) || s.includes(ENV_SECRET)));
  check('the pool\'s rows are in the table it was handed', w.table.puts > 10 && [...w.table.doc.keys()].every((k) => /^(pod-|dead-|totals$)/.test(k) && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(k)), [...w.table.doc.keys()]);
  check('no pod env is kept in the table', !stringsIn([...w.table.doc.values()]).some((s) => s.includes(ENV_SECRET)));
  {
    const fs: any = await import('node:fs');
    const url: any = await import('node:url');
    const src: string = fs.readFileSync(url.fileURLToPath(new URL('./build-pods.ts', import.meta.url)), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');
    check('the pool imports nothing (RunPod and the runner are handed to it)', !/\b(import|require)\b/.test(code));
    check('the pool stores nothing in a file or the browser and calls no address itself', !/\b(localStorage|sessionStorage|indexedDB|document\.cookie|writeFile|appendFile|fetch\s*\(|XMLHttpRequest)\b/.test(code));
    check('no fixed number of slots on a pod is left: it is worked out in one place, from the power', !/\breturn 6\b/.test(code) && (code.match(/\bslotsOnPod\s*\(/g) ?? []).length === 2, code.match(/.*\bslotsOnPod\s*\(.*/g));
  }

  /* ---- what a pod is made from is read when it is made; the runner says how many steps its pod carries */
  {
    const rp = fakeRunpod();
    const rn = fakeRunner();
    const table = memoryTable();
    let image = 'ghcr.io/mossesx/axf-build-pod:stable';
    let reads = 0;
    const pool = createBuildPods({ runpod: rp.door, runner: rn.runner, table, pod: async () => { reads++; if (!image) return { image: '' }; return { image, env: { AXF_POD_TOKEN: ENV_SECRET }, ports: ['7300/http'] }; }, now, step: () => stepUse, log: (l) => logs.push(l), allowed: () => ({ yes: true, mostPerHour: 5 }) });
    const a = keep(await pool.take('fn/s1'));
    const made1 = rp.state.inputs[0] as any;
    check('a pod made from a function is made from what it answers then: the image, the environment, the port, and the pool\'s size', a.ok && reads === 1 && made1?.image === image && made1.env?.AXF_POD_TOKEN === ENV_SECRET && same(made1.ports, ['7300/http']) && made1.cpu?.id === DEFAULT_CPU.id && Number(made1.env?.AXF_POD_SLOTS) >= 1, { ...made1, env: Object.keys(made1?.env ?? {}) });
    image = 'ghcr.io/mossesx/axf-build-pod:sha-abc';
    for (let i = 2; i <= 8; i++) await pool.take(`fn/s${i}`);
    const made2 = rp.state.inputs[1] as any;
    check('the next pod reads it again: a changed image setting is what a new pod starts from', rp.state.inputs.length === 2 && made2?.image === 'ghcr.io/mossesx/axf-build-pod:sha-abc' && reads === 2, rp.state.inputs.map((x: any) => x.image));
    // the runner says its pod carries fewer than the pool worked out: the pod never holds more than that
    for (const p of rp.state.pods) { p.status = 'RUNNING'; rn.up.add(p.id); }
    const first = rp.state.pods[0]!.id;
    const real = rn.runner.hello;
    rn.runner.hello = async (pod) => ({ ...(await real(pod)), ...(pod.id === first ? { slots: 3, machine: { cores: 4, memGb: 8 } } : {}) });
    await pool.tick();
    const v = await pool.view();
    check('a runner that says its pod carries 3 holds the pod to 3 slots; no running step is ended by it', v.list.find((p) => p.id === first)?.slots === 3 && v.list.find((p) => p.id === first)!.busy > 3 && rn.stops.length === 0, v.list.map((p) => [p.slots, p.busy]));
    const more = keep(await pool.take('fn/s9'));
    check('and a new step goes to the pod with room, not the one over what it holds', more.ok && more.data.pod !== first, more);
    rn.runner.hello = real;

    image = '';
    const none = keep(await createBuildPods({ runpod: fakeRunpod().door, runner: rn.runner, table: memoryTable(), pod: async () => ({ image }), now, allowed: () => ({ yes: true }) }).take('fn/none'));
    check('no image set: nothing is started, and it says so', !none.ok && none.code === 'invalid' && /No image is set/.test(none.message), none);
    const broke = keep(await createBuildPods({ runpod: fakeRunpod().door, runner: rn.runner, table: memoryTable(), pod: async () => { throw new Error('the secret store did not answer Bearer abcdefgh12345678'); }, now, allowed: () => ({ yes: true }) }).take('fn/broke'));
    check('what a pod is made from cannot be read: nothing is started, and no key is in the words', !broke.ok && broke.code === 'invalid' && !/abcdefgh12345678/.test(broke.message), broke);
  }

  console.log(`build pods: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); proc.exit(1); });
