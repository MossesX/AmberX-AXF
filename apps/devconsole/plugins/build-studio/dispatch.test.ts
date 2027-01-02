/**
 * Where a step runs, and running it there (dispatch.ts): against a made-up RunPod (its API behind the guarded
 * service's shape, and the pods' runners behind a made-up fetch that answers as the runner's README says), the real
 * pool (build-pods.ts), a made-up clock for the pods, and real processes on this machine for the VPS.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/dispatch.test.ts
 *
 * Fails when:
 *   - placement answers anything but VPS, or with placement VPS a step does not run as today (its command, in its
 *     folder), RunPod or a pod is touched at all, or the result is not done / failed by how the run ended
 *   - on the VPS a process of a step is left behind after it finished, failed, was stopped or timed out: one in its
 *     group, one that left the group (setsid), or one that ignores SIGTERM
 *   - a step on a pod does not run and come back as a branch at a commit, its slot is not freed, or something of it
 *     is left on the pod; seven steps at once do not make two pods (one pod for every 6 slots)
 *   - a pod that dies in the middle (RunPod stopped it, or its runner restarted) does not put the step back in line,
 *     counts it as done, or loses the pool's report of it
 *   - an idle pod is not stopped after 10 minutes, or is stopped before
 *   - a stopped step on a pod is not ended there
 *   - a key is in a log line, an answer, a row of the pool's table or another step's environment, is given to a step
 *     before it starts, or is sent anywhere but that step's own start call
 *   - no pod can be had (the switch is off) and the step is not back in line, or something was started
 *   - where the step runs is not told before anything starts, or a refusal there still starts it
 *   - the switch says a step waits and anything is started, or the step is not back in line with the reason; a step
 *     that got no build pod goes to the VPS without the switch's say, or does not when the switch says so; a change
 *     of the switch ends or moves a step that is running
 *   - what a step used (as its pod's runner, or the host for the VPS, reports it) is not on its result, or something
 *     other than the numbers and the machine's size is passed on
 *   - a step carried on with after a console restart asks the switch or its keys again, is started a second time, is
 *     not done when its pod says so, or is not back in line when its pod or its run there is gone
 *   - a console that stops ends a step on its pod, frees its slot, or leaves the run here going
 *   - dispatch.ts imports anything but the pool's types, or keeps something in a file or the browser
 */
import { createBuildPods, IDLE_STOP_MS, type BuildPodInput, type PoolTable, type RunpodDoor, type RunpodPod, type StartLeave } from './build-pods';
import {
  createDispatch, createPodRunner, createVpsRunner, DispatchHalted, hider, placement, poolRunner, stepKey, VPS_MARK, WHERE_SAID,
  type NoPod, type NoPodAnswer, type Placed, type Placement, type StepJob, type StepOutcome, type Where,
} from './dispatch';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
let passed = 0; let failed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) passed++; else { failed++; console.error(`FAIL ${name}${detail !== '' ? `: ${JSON.stringify(detail)?.slice(0, 700)}` : ''}`); }
};

const POD_TOKEN = 'pod-runner-token-do-not-log-8813';
const CLAUDE_KEY = 'sk-made-up-claude-login-0042+/=x';
const GIT_KEY = 'made-up git key & more 7731';
const KEYS = [POD_TOKEN, CLAUDE_KEY, GIT_KEY, encodeURIComponent(CLAUDE_KEY), encodeURIComponent(GIT_KEY), btoa(CLAUDE_KEY), btoa(GIT_KEY)];
const MIN = 60_000;

const stringsIn = (v: unknown, out: string[] = []): string[] => {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => stringsIn(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => stringsIn(x, out));
  return out;
};
const hasKey = (v: unknown) => stringsIn(v).some((s) => KEYS.some((k) => s.includes(k)));

/** A made-up RunPod behind the guarded service's shape: ask first, then once with the yes. */
function fakeRunpod() {
  const state = { pods: [] as RunpodPod[], asks: new Map<string, string>(), next: 1 };
  const calls: string[] = [];
  const gated = (op: string, args: unknown, perHour: number, yes: string | undefined, run: () => RunpodPod): any => {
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
    listPods: async () => { calls.push('listPods'); return { ok: true, data: state.pods.map((p) => ({ ...p })) }; },
    balance: async () => { calls.push('balance'); return { ok: true, data: { balanceAmount: 25, billingMode: 'PREPAID' } }; },
    priceOf: async (i) => { calls.push('priceOf'); return { ok: true, data: i.cpu ? Math.round(i.cpu.vcpuCount * 0.04 * 1000) / 1000 : null }; },
    stopPod: async (id) => {
      calls.push(`stopPod ${id}`);
      const p = state.pods.find((x) => x.id === id);
      if (!p) return { ok: false, code: 'not_found', message: 'RunPod has no such pod.' };
      p.status = 'EXITED';
      return { ok: true, data: { ...p } };
    },
    createPod: async (input: BuildPodInput, y = {}) => {
      calls.push(`createPod${y.yes ? ' yes' : ''}`);
      return gated('createPod', input, input.cpu.vcpuCount * 0.04, y.yes, () => {
        const p: RunpodPod = { id: `pod${state.next++}`, name: input.name, status: 'RUNNING', cost: input.cpu.vcpuCount * 0.04 };
        state.pods.push(p);
        return { ...p };
      });
    },
    startPod: async (id, y = {}) => {
      calls.push(`startPod ${id}${y.yes ? ' yes' : ''}`);
      const p = state.pods.find((x) => x.id === id)!;
      return gated('startPod', { id }, 0.32, y.yes, () => { p.status = 'RUNNING'; return { ...p }; });
    },
  };
  return { door, state, calls };
}

interface FakeStep { id: string; state: string; ended: boolean; why: string; looks: number; procs: number; log: string[]; body: any; commit: string; pushed: boolean }

/**
 * The runners on the made-up pods, behind fetch, answering as `runpod/pod/README.md` says. `plan(id)` says how a
 * step goes: how many looks it runs for, and how it ends. A pod whose RunPod status is not RUNNING does not answer.
 */
function fakePodRunners(rp: ReturnType<typeof fakeRunpod>) {
  const boots = new Map<string, { bootId: string; steps: Map<string, FakeStep> }>();
  const plans = new Map<string, { looks?: number; ends?: 'done' | 'failed' | 'never'; why?: string; commit?: string; usage?: unknown }>();
  const seen: Array<{ method: string; path: string; pod: string; auth: string; body: any }> = [];
  let bootN = 1;
  const bootOf = (pod: string) => { if (!boots.has(pod)) boots.set(pod, { bootId: `boot-${bootN++}`, steps: new Map() }); return boots.get(pod)!; };
  const tell = (s: FakeStep, bootId: string) => ({
    $axf: 'runpod-step-runner@1', id: s.id, state: s.state, ended: s.ended, why: s.why, exitCode: s.ended ? (s.state === 'done' ? 0 : 1) : null,
    branch: s.body.branch, base: s.body.base, model: s.body.model, slot: 1, commit: s.commit, pushed: s.pushed, left: 0, logLines: s.log.length, bootId,
    usage: s.ended ? plans.get(s.id)?.usage ?? null : null,
  });
  const end = (s: FakeStep, state: string, why = '') => { s.state = state; s.ended = true; s.why = why; s.procs = 0; if (state === 'done') { s.commit = plans.get(s.id)?.commit ?? 'c0ffee1234567890c0ffee1234567890c0ffee12'; s.pushed = true; } };
  const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
  const fetch = async (url: string, init: any = {}) => {
    const u = new URL(url);
    const pod = u.hostname.split('-7300.')[0]!;
    const method = init.method ?? 'GET';
    const auth = String(init.headers?.authorization ?? '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    seen.push({ method, path: u.pathname, pod, auth, body });
    if (rp.state.pods.find((p) => p.id === pod)?.status !== 'RUNNING') throw new Error(`connect ECONNREFUSED ${url} ${auth}`);
    const b = bootOf(pod);
    if (u.pathname === '/health') return answer(200, { ok: true, $axf: 'runpod-step-runner@1', bootId: b.bootId, slots: 6, machine: { cores: 8, memGb: 16 } });
    if (auth !== `Bearer ${POD_TOKEN}`) return answer(401, { error: 'unauthorized' });
    if (u.pathname === '/steps' && method === 'GET') return answer(200, { steps: [...b.steps.values()].map((s) => tell(s, b.bootId)) });
    if (u.pathname === '/steps' && method === 'POST') {
      if (b.steps.has(body.id)) return answer(409, { error: 'exists', bootId: b.bootId });
      if ([...b.steps.values()].filter((s) => !s.ended).length >= 6) return answer(429, { error: 'full', bootId: b.bootId });
      if (!['opus', 'fable'].includes(body.model)) return answer(400, { error: 'model_refused', message: `model ${body.model} is refused`, bootId: b.bootId });
      // a runner that blacks nothing out: the worst case for what the dispatch passes on
      const s: FakeStep = { id: body.id, state: 'running', ended: false, why: '', looks: 0, procs: 3, body, commit: '', pushed: false, log: [
        '::axf-phase fetch', `git fetch https://x-access-token:${body.secrets?.GITHUB_TOKEN}@github.com/MossesX/AmberX-AXF.git`,
        `signed in with ${body.secrets?.CLAUDE_CODE_OAUTH_TOKEN} (${btoa(String(body.secrets?.CLAUDE_CODE_OAUTH_TOKEN))}) ${encodeURIComponent(String(body.secrets?.GITHUB_TOKEN))}`, 'working on the step',
      ] };
      b.steps.set(s.id, s);
      return answer(202, tell(s, b.bootId));
    }
    const m = /^\/steps\/([^/]+)(\/log|\/stop)?$/.exec(u.pathname);
    const s = m ? b.steps.get(decodeURIComponent(m[1]!)) : undefined;
    if (!m || !s) return answer(404, { error: 'unknown', bootId: b.bootId });
    if (m[2] === '/log') { const from = Number(u.searchParams.get('from') ?? 0); return answer(200, { from, next: s.log.length, dropped: 0, lines: s.log.slice(from), ended: s.ended, state: s.state }); }
    if (m[2] === '/stop') { if (!s.ended) end(s, 'stopped'); return answer(200, tell(s, b.bootId)); }
    if (method === 'DELETE') { if (!s.ended) return answer(409, { error: 'running' }); b.steps.delete(s.id); return answer(200, { ok: true }); }
    const plan = plans.get(s.id) ?? {};
    if (!s.ended && plan.ends !== 'never' && ++s.looks >= (plan.looks ?? 2)) end(s, plan.ends ?? 'done', plan.why ?? '');
    return answer(200, tell(s, b.bootId));
  };
  return {
    fetch, seen, plans, boots,
    restart: (pod: string) => { boots.set(pod, { bootId: `boot-${bootN++}`, steps: new Map() }); },
    procs: () => [...boots.values()].flatMap((b) => [...b.steps.values()]).reduce((n, s) => n + s.procs, 0),
    known: () => [...boots.values()].flatMap((b) => [...b.steps.keys()]),
  };
}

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

const job = (id: string, more: Partial<StepJob> = {}): StepJob => ({
  id, repo: 'https://github.com/MossesX/AmberX-AXF.git', branch: `claude/pv1-${stepKey(id)}`, base: 'main', brief: `Step: ${id}`, model: 'opus', ...more,
});

async function main() {
  const fs: any = await import('node:fs');
  const os: any = await import('node:os');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const logs: string[] = [];
  const answers: unknown[] = [];
  const keep = <T>(r: T) => { answers.push(r); return r; };

  /** Everything made up but the pool and the dispatch. `to` is the switch a later step brings. */
  const world = (o: { to?: Where; leave?: StartLeave; keys?: boolean; placement?: Placement; noPod?: (j: StepJob, why: NoPod) => NoPodAnswer } = {}) => {
    let clock = Date.parse('2027-01-02T10:00:00Z');
    const rp = fakeRunpod();
    const pr = fakePodRunners(rp);
    const table = memoryTable();
    const runner = createPodRunner({ tokenOf: () => POD_TOKEN, fetch: pr.fetch });
    const leave = { now: o.leave ?? { yes: true, mostPerHour: 2, mostPods: 4 } as StartLeave };
    const pods = createBuildPods({ runpod: rp.door, runner: poolRunner(runner), table, pod: { image: 'ghcr.io/mossesx/axf-build-pod:1', env: { AXF_POD_TOKEN: POD_TOKEN } }, allowed: () => leave.now, now: () => clock, log: (l) => logs.push(l) });
    const asked: Array<[string, Where]> = [];
    const vpsRuns: string[] = [];
    const gotPod: string[] = [];
    const hooks: Array<() => void | Promise<void>> = [];
    const dispatch = createDispatch({
      placement: o.placement ?? (o.to ? () => o.to! : undefined), noPod: o.noPod, onPod: (j) => { gotPod.push(j.id); }, pods, runner,
      vps: { run: async (j) => { vpsRuns.push(j.id); return { state: 'done', exitCode: 0, why: '', left: 0 }; } },
      keys: o.keys === false ? undefined : (j, w) => { asked.push([j.id, w]); return { CLAUDE_CODE_OAUTH_TOKEN: CLAUDE_KEY, GITHUB_TOKEN: GIT_KEY }; },
      now: () => clock, pollMs: 5_000, log: (l) => logs.push(l),
      sleep: async (ms) => { clock += ms; for (const h of hooks.splice(0)) await h(); },
    });
    return { rp, pr, table, pods, dispatch, asked, vpsRuns, gotPod, leave, next: (fn: () => void | Promise<void>) => hooks.push(fn), tickTo: (ms: number) => { clock += ms; }, now: () => clock };
  };

  /* ---------------------------------------------------------------- where: VPS, and then everything runs as today */

  check('placement answers VPS for every step', placement() === 'vps' && placement(job('a')) === 'vps' && placement(job('b', { model: 'fable' })) === 'vps');
  {
    const w = world();   // no switch handed in: the shipped placement
    const placed: Placed[] = [];
    const out = keep(await w.dispatch.run(job('b1/s1', { argv: ['true'] }), { onPlaced: (p) => { placed.push(p); } }));
    check('with placement VPS a step runs on the VPS and is done', out.where === 'vps' && out.said === 'VPS' && out.state === 'done' && out.done && !out.backInLine && out.pod === '' && same(w.vpsRuns, ['b1/s1']), out);
    check('with placement VPS RunPod is not called, no pod is asked for and no runner is spoken to', w.rp.calls.length === 0 && w.pr.seen.length === 0 && w.table.doc.size === 0, [w.rp.calls, w.pr.seen.length]);
    check('where it runs is told before it starts', placed.length === 1 && placed[0]!.where === 'vps' && placed[0]!.said === WHERE_SAID.vps, placed);
    check('asked where, the answer is VPS', (await w.dispatch.where(job('b1/s2'))) === 'vps');
  }

  /* ---------------------------------------------------------------- the switch: it waits, it goes over, it never moves a running step */
  {
    // the switch says wait: nothing is started anywhere
    const w = world({ placement: () => ({ where: 'runpod', wait: true, code: 'day_limit', why: 'The most-per-day limit is reached.' }) });
    const placed: Placed[] = [];
    const out = keep(await w.dispatch.run(job('sw/s1', { argv: ['true'] }), { onPlaced: (p) => { placed.push(p); } }));
    check('a step the switch makes wait is back in line with the reason, not done and not failed', out.state === 'back' && out.backInLine && !out.done && out.where === 'runpod' && out.why === 'The most-per-day limit is reached. The step is back in line.', out);
    check('and nothing was started for it: no pod, no RunPod call, no run on the VPS, no place written, no key asked', w.rp.calls.length === 0 && w.pr.seen.length === 0 && w.vpsRuns.length === 0 && placed.length === 0 && w.asked.length === 0 && w.dispatch.running().length === 0, [w.rp.calls, placed]);
    const asked = await w.dispatch.place(job('sw/s2'));
    check('asked for the whole answer, the dispatch gives where, that it waits and why', asked.where === 'runpod' && asked.wait === true && asked.code === 'day_limit' && asked.why === 'The most-per-day limit is reached.' && (await w.dispatch.where(job('sw/s2'))) === 'runpod', asked);
  }
  {
    // no build pod to be had: the switch is asked, and only its `vps` sends the step over
    const seen: NoPod[] = [];
    const to = { now: 'wait' as NoPodAnswer };
    const w = world({ to: 'runpod', leave: { yes: false, why: 'made-up: RunPod is down' }, noPod: (_j, why) => { seen.push(why); return to.now; } });
    const a = keep(await w.dispatch.run(job('sw/s3', { argv: ['true'] })));
    check('no build pod and the switch says wait: the step is back in line, nothing runs on the VPS', a.state === 'back' && a.where === 'runpod' && w.vpsRuns.length === 0 && seen.length === 1 && seen[0]!.code === 'off' && seen[0]!.message.length > 10, [a, seen]);
    to.now = 'vps';
    const placed: Placed[] = [];
    const b = keep(await w.dispatch.run(job('sw/s4', { argv: ['true'] }), { onPlaced: (p) => { placed.push(p); } }));
    check('no build pod and the switch says VPS: the step runs on the VPS, is done there, and its place says VPS', b.state === 'done' && b.where === 'vps' && same(w.vpsRuns, ['sw/s4']) && same(placed.map((p) => [p.where, p.pod]), [['vps', '']]) && w.gotPod.length === 0, [b, placed]);
    const none = world({ to: 'runpod', leave: { yes: false } });
    const c = keep(await none.dispatch.run(job('sw/s5', { argv: ['true'] })));
    check('with nobody to ask, a step that got no build pod waits: it never goes to the VPS by itself', c.state === 'back' && none.vpsRuns.length === 0, c);
  }
  {
    // the switch changes in the middle: the step that runs stays where it is
    const side = { now: 'runpod' as Where };
    const w = world({ placement: () => side.now });
    w.pr.plans.set(stepKey('sw/s6'), { looks: 4 });
    let late: Promise<StepOutcome> | null = null;
    // as soon as the step sits on its pod and waits: turn the switch, and start another step
    w.next(() => { side.now = 'vps'; late = w.dispatch.run(job('sw/s7', { argv: ['true'] })); });
    const first = keep(await w.dispatch.run(job('sw/s6')));
    const second = keep(await late!);
    check('the switch turned to VPS in the middle: the step on the pod finishes on the pod, done (not stopped, not moved)', first.state === 'done' && first.where === 'runpod' && !!first.commit && same(w.gotPod, ['sw/s6']) && !w.vpsRuns.includes('sw/s6'), first);
    check('and the step started after it runs on the VPS', second.state === 'done' && second.where === 'vps' && same(w.vpsRuns, ['sw/s7']), second);
  }

  /* ---------------------------------------------------------------- the VPS for real: a process group per step */

  const tmp: string = fs.mkdtempSync(path.join(os.tmpdir(), 'axf-dispatch-'));
  const fsp: any = await import('node:fs/promises');
  /** every live process carrying a step's marker, read from /proc by this test itself */
  const marked = async (id: string): Promise<number[]> => {
    const out: number[] = [];
    for (const n of await fsp.readdir('/proc')) {
      if (!/^\d+$/.test(n)) continue;
      try {
        const stat: string = await fsp.readFile(`/proc/${n}/stat`, 'utf8');
        if (['Z', 'X'].includes(stat.slice(stat.lastIndexOf(')') + 2)[0]!)) continue;
        if ((await fsp.readFile(`/proc/${n}/environ`, 'utf8')).split('\0').includes(`${VPS_MARK}=${stepKey(id)}`)) out.push(Number(n));
      } catch { /* gone */ }
    }
    return out;
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn: () => Promise<boolean> | boolean, ms = 5000) => { for (let t = 0; t < ms; t += 50) { if (await fn()) return true; await wait(50); } return false; };
  const hasProc = fs.existsSync('/proc/self/environ');
  if (!hasProc) console.log('dispatch: no /proc here, the VPS process checks are skipped');
  else {
    const real = (keys?: Record<string, string>) => createDispatch({ vps: createVpsRunner({ graceMs: 400 }), keys: keys ? () => keys : undefined, log: (l) => logs.push(l) });
    // a step that leaves behind: a child in its group, one that left the group (setsid), one that ignores SIGTERM
    const LEAVES = 'sleep 300 & setsid sleep 301 & (trap "" TERM; sleep 302) & ';
    const d = real({ GITHUB_TOKEN: GIT_KEY, CLAUDE_CODE_OAUTH_TOKEN: CLAUDE_KEY });

    const fin = keep(await d.run(job('v/finished', { cwd: tmp, argv: ['bash', '-c', `${LEAVES} pwd > where.txt; printf %s "$GITHUB_TOKEN" > got.txt; sleep 0.3; exit 0`] })));
    check('on the VPS a step runs as today: its command, in its folder, done when it ends well', fin.state === 'done' && fin.done && fin.where === 'vps' && fin.exitCode === 0 && fs.readFileSync(path.join(tmp, 'where.txt'), 'utf8').trim() === fs.realpathSync(tmp), fin);
    check('a finished step leaves no process behind on the VPS (its group, a setsid child, one ignoring SIGTERM)', fin.left === 0 && (await marked('v/finished')).length === 0, await marked('v/finished'));
    check('the step got its key in its own environment', fs.readFileSync(path.join(tmp, 'got.txt'), 'utf8') === GIT_KEY);

    const bad = keep(await d.run(job('v/failed', { cwd: tmp, argv: ['bash', '-c', `${LEAVES} sleep 0.2; echo "$CLAUDE_CODE_OAUTH_TOKEN" >&2; exit 3`] })));
    check('a failed step is failed, not done, and leaves no process behind', bad.state === 'failed' && !bad.done && bad.exitCode === 3 && bad.left === 0 && (await marked('v/failed')).length === 0, bad);

    const stopping = d.run(job('v/stopped', { cwd: tmp, argv: ['bash', '-c', `${LEAVES} sleep 300`] }));
    const up = await until(async () => (await marked('v/stopped')).length >= 4);
    check('a running step is listed with where it runs', up && same(d.running().map((r) => [r.id, r.where]), [['v/stopped', 'vps']]), d.running());
    const didStop = await d.stop('v/stopped');
    const stopped = keep(await stopping);
    check('a stopped step is stopped, not done, and leaves no process behind', didStop && stopped.state === 'stopped' && !stopped.done && stopped.left === 0 && (await marked('v/stopped')).length === 0 && d.running().length === 0 && (await d.stop('v/stopped')) === false, stopped);

    const late = keep(await d.run(job('v/timeout', { cwd: tmp, timeoutMs: 400, argv: ['bash', '-c', `${LEAVES} sleep 300`] })));
    check('a step past its time limit is ended, not done, and leaves no process behind', late.state === 'timeout' && !late.done && late.left === 0 && (await marked('v/timeout')).length === 0, late);

    const none = keep(await real().run(job('v/nokeys', { cwd: tmp, argv: ['bash', '-c', 'printf "%s|%s" "$GITHUB_TOKEN" "$CLAUDE_CODE_OAUTH_TOKEN" > next.txt'] })));
    check('a key is for that step only: the next step, given none, has none', none.done && fs.readFileSync(path.join(tmp, 'next.txt'), 'utf8') === '|' && proc.env.GITHUB_TOKEN !== GIT_KEY && proc.env.CLAUDE_CODE_OAUTH_TOKEN !== CLAUDE_KEY);
    const nocmd = keep(await real().run(job('v/nothing')));
    const nobin = keep(await real().run(job('v/nobin', { argv: ['/no/such/launcher-axf'] })));
    check('a step with no command, or one that cannot start, fails and says so', nocmd.state === 'failed' && /no command/.test(nocmd.why) && nobin.state === 'failed' && /could not start/.test(nobin.why), [nocmd, nobin]);
  }
  fs.rmSync(tmp, { recursive: true, force: true });

  /* ---------------------------------------------------------------- a step runs on a pod and comes back */

  {
    const w = world({ to: 'runpod' });
    const placed: Placed[] = [];
    const lines: string[] = [];
    let startsAtPlaced = -1;
    const j = job('p-1/s-a', { model: 'fable', commitMessage: 'Step A', timeoutMs: 30 * MIN });
    const out = keep(await w.dispatch.run(j, { onPlaced: (p) => { placed.push(p); startsAtPlaced = w.pr.seen.filter((c) => c.method === 'POST').length; }, onLog: (l) => lines.push(l) }));
    const start = w.pr.seen.find((c) => c.method === 'POST' && c.path === '/steps');
    check('a step placed on RunPod runs on a pod and comes back as its branch at a commit', out.state === 'done' && out.done && out.where === 'runpod' && out.said === 'RunPod' && out.pod === 'pod' + out.pod.slice(3) && !!out.podName && out.branch === j.branch && /^c0ffee/.test(out.commit) && out.pushed && out.left === 0, out);
    check('the pod was started for it with the switch\'s yes, and the step was sent as the runner\'s README says', w.rp.calls.includes('createPod yes') && !!start && start.body.id === 'p-1-s-a' && start.body.repo === j.repo && start.body.branch === j.branch && start.body.base === 'main' && start.body.step === j.brief && start.body.model === 'fable' && start.body.timeoutMs === 30 * MIN && start.body.commitMessage === 'Step A', start?.body && { ...start.body, secrets: '…' });
    check('where it runs (RunPod, and the pod) is told before anything starts on the pod', placed.length === 1 && placed[0]!.where === 'runpod' && placed[0]!.pod === out.pod && placed[0]!.podName === out.podName && startsAtPlaced === 0, [placed, startsAtPlaced]);
    check('its keys went in its start call, and in no other call', same(start?.body.secrets, { CLAUDE_CODE_OAUTH_TOKEN: CLAUDE_KEY, GITHUB_TOKEN: GIT_KEY }) && w.pr.seen.filter((c) => c !== start).every((c) => !hasKey(c.body) && !hasKey(c.path)) && same(w.asked, [['p-1/s-a', 'runpod']]), w.asked);
    const view = await w.pods.view();
    check('when it is over its slot is free, nothing of it runs on the pod and the runner has forgotten it', view.busy === 0 && (await w.pods.seatOf('p-1-s-a')) === null && w.pr.procs() === 0 && w.pr.known().length === 0 && w.dispatch.running().length === 0, [view.busy, w.pr.procs(), w.pr.known()]);
    check('its log comes through with every key blacked out (as written, URL-encoded, base64)', lines.length >= 4 && lines.some((l) => l.includes('[hidden]')) && lines.includes('working on the step') && !hasKey(lines), lines);
    check('the VPS ran nothing of it', w.vpsRuns.length === 0);

    // an idle pod stops: nothing to do for 10 minutes
    w.tickTo(IDLE_STOP_MS - 30_000);
    const before = await w.pods.tick();
    w.tickTo(60_000);
    const after = await w.pods.tick();
    check('an idle pod is not stopped before 10 minutes and is stopped at 10', before.stopped.length === 0 && same(after.stopped, [out.pod]) && w.rp.state.pods[0]!.status === 'EXITED' && w.rp.calls.includes(`stopPod ${out.pod}`), [before, after]);
    // the next step starts that pod again instead of making a new one
    const again = keep(await w.dispatch.run(job('p-1/s-b')));
    check('the next step starts the stopped pod again and runs on it', again.done && again.pod === out.pod && w.rp.state.pods.length === 1 && w.rp.calls.includes(`startPod ${out.pod} yes`), again);
  }

  /* ---------------------------------------------------------------- a pod holds what its power carries (the default pod: 5) */

  {
    const w = world({ to: 'runpod' });
    const outs = (await Promise.all(Array.from({ length: 7 }, (_, i) => w.dispatch.run(job(`p-2/s-${i + 1}`))))).map(keep);
    const per = new Map<string, number>();
    for (const o of outs) per.set(o.pod, (per.get(o.pod) ?? 0) + 1);
    check('seven steps at once run on two pods, five on the first: a pod holds as many as its power carries', outs.every((o) => o.done && o.where === 'runpod') && w.rp.state.pods.length === 2 && same([...per.values()].sort(), [2, 5]) && w.pr.procs() === 0, [...per]);
  }

  /* ---------------------------------------------------------------- a pod dies in the middle */

  {
    const w = world({ to: 'runpod' });
    w.pr.plans.set('p-3-s-a', { ends: 'never' });
    const dead: string[][] = [];
    w.pods.onDead((d) => dead.push(d.steps));
    const running = w.dispatch.run(job('p-3/s-a'));
    // after the step is on the pod, RunPod stops the pod under it
    const kill = () => { if (w.pr.known().includes('p-3-s-a')) w.rp.state.pods[0]!.status = 'EXITED'; else w.next(kill); };
    w.next(kill);
    const out = keep(await running);
    check('a pod that dies in the middle: the step is back in line and is not done', out.state === 'back' && out.backInLine && !out.done && out.commit === '' && out.where === 'runpod' && /back in line/.test(out.why), out);
    check('the pool reported the dead pod with exactly that step, the step has no slot, and the report waits to be heard', same(dead, [['p-3-s-a']]) && (await w.pods.seatOf('p-3-s-a')) === null && same((await w.pods.dead()).map((d) => d.steps), [['p-3-s-a']]), [dead, await w.pods.dead()]);
    // back in line: the next try makes a new pod and the step is done there
    w.pr.plans.delete('p-3-s-a');
    const retry = keep(await w.dispatch.run(job('p-3/s-a')));
    check('sent again, the step runs on another pod and is done there', retry.done && retry.pod !== out.pod && w.rp.state.pods.length === 2, retry);
  }
  {
    const w = world({ to: 'runpod' });
    w.pr.plans.set('p-4-s-a', { ends: 'never' });
    const running = w.dispatch.run(job('p-4/s-a'));
    const restart = () => { if (w.pr.known().includes('p-4-s-a')) w.pr.restart(w.rp.state.pods[0]!.id); else w.next(restart); };
    w.next(restart);
    const out = keep(await running);
    check('a pod whose runner restarted in the middle no longer knows the step: back in line, not done', out.state === 'back' && !out.done && /restarted/.test(out.why) && (await w.pods.view()).busy === 0, out);
  }

  /* ---------------------------------------------------------------- stopped, failed and refused on a pod */

  {
    const w = world({ to: 'runpod' });
    w.pr.plans.set('p-5-s-a', { ends: 'never' });
    const running = w.dispatch.run(job('p-5/s-a'));
    const stop = () => { if (w.pr.known().includes('p-5-s-a')) void w.dispatch.stop('p-5/s-a'); else w.next(stop); };
    w.next(stop);
    const out = keep(await running);
    check('a step stopped on a pod is ended there: stopped, not done, nothing of it left, its slot free', out.state === 'stopped' && !out.done && w.pr.procs() === 0 && (await w.pods.view()).busy === 0 && w.pr.seen.some((c) => c.path === '/steps/p-5-s-a/stop'), out);

    w.pr.plans.set('p-5-s-b', { ends: 'failed', why: `push failed for https://x-access-token:${GIT_KEY}@github.com/x.git with ${CLAUDE_KEY}` });
    const bad = keep(await w.dispatch.run(job('p-5/s-b')));
    check('a step that fails on a pod is failed, with why, and the why holds no key', bad.state === 'failed' && !bad.done && /push failed/.test(bad.why) && !hasKey(bad), bad);

    const sonnet = keep(await w.dispatch.run(job('p-5/s-c', { model: 'sonnet' })));
    check('a step the runner refuses (a model that is not Opus or Fable) fails and is not put back in line', sonnet.state === 'failed' && !sonnet.backInLine && /refused/.test(sonnet.why) && (await w.pods.view()).busy === 0, sonnet);
  }

  /* ---------------------------------------------------------------- no pod to be had; a refusal before the start */

  {
    const w = world({ to: 'runpod', leave: { yes: false, why: 'RunPod slots are switched off.' } });
    const out = keep(await w.dispatch.run(job('p-6/s-a')));
    check('with build pods switched off a step placed on RunPod is back in line, and nothing was started anywhere', out.state === 'back' && out.backInLine && !out.done && w.rp.calls.length === 0 && w.pr.seen.length === 0 && w.vpsRuns.length === 0 && w.asked.length === 0, [out, w.rp.calls]);
  }
  {
    const w = world({ to: 'runpod' });
    let threw = '';
    try { await w.dispatch.run(job('p-7/s-a'), { onPlaced: () => { throw new Error('the old Build Studio is driving'); } }); } catch (e: any) { threw = String(e?.message); }
    check('a refusal when the place is told starts nothing: no step on the pod, no key asked for, the slot free again', /old Build Studio/.test(threw) && !w.pr.seen.some((c) => c.method === 'POST' && c.path === '/steps') && w.asked.length === 0 && (await w.pods.seatOf('p-7-s-a')) === null && w.dispatch.running().length === 0, [threw, w.asked]);
    const twice = w.dispatch.run(job('p-7/s-b'));
    let second = '';
    try { await w.dispatch.run(job('p-7/s-b')); } catch (e: any) { second = String(e?.message); }
    await twice;
    check('the same step is never run twice at once', /already running/.test(second), second);
  }
  {
    // RunPod chosen, but nothing to run a pod step with: it runs where it always ran
    const ran: string[] = [];
    const d = createDispatch({ placement: () => 'runpod', vps: { run: async (j) => { ran.push(j.id); return { state: 'done', exitCode: 0, why: '', left: 0 }; } } });
    const out = keep(await d.run(job('p-8/s-a')));
    check('with no pool handed in, a step runs on the VPS and says so', out.done && out.where === 'vps' && same(ran, ['p-8/s-a']), out);
  }

  /* ---------------------------------------------------------------- what the step used is on its result */
  {
    const w = world({ to: 'runpod' });
    w.pr.plans.set('use-s1', { looks: 2, usage: { cpuCores: 1.4, cpuPeak: 3.9, memGb: 2.1, seconds: 812.4, gpu: false, machine: { cores: 8, memGb: 16 }, samples: 163, note: 'not a number', env: { KEY: 'x' } } });
    const out = keep(await w.dispatch.run(job('use/s1')));
    check('what a pod step used comes back on its result: the runner\'s numbers and the machine\'s size, and nothing else it sent',
      out.state === 'done' && same(out.usage, { cpuCores: 1.4, cpuPeak: 3.9, memGb: 2.1, seconds: 812.4, samples: 163, machine: { cores: 8, memGb: 16 } }), out.usage);
    const none = keep(await w.dispatch.run(job('use/s2')));
    check('a runner that reports none leaves the result without usage', none.state === 'done' && !('usage' in none), none);
    const h = await createPodRunner({ tokenOf: () => POD_TOKEN, fetch: w.pr.fetch }).health({ id: w.rp.state.pods[0]!.id, name: 'x' });
    check('the runner says how many steps its pod carries and its size, and the pool\'s runner passes it on', h.ok && h.slots === 6 && same(h.machine, { cores: 8, memGb: 16 })
      && (await poolRunner(createPodRunner({ tokenOf: () => POD_TOKEN, fetch: w.pr.fetch })).hello({ id: w.rp.state.pods[0]!.id, name: 'x' })).slots === 6, h);
    const onVps = createDispatch({ vps: { run: async () => ({ state: 'done', exitCode: 0, why: '', left: 0, usage: { cpuCores: 0.5, memGb: 1.2, seconds: 30, machine: { cores: 4, memGb: 16 }, who: 'host' } }) } });
    const v = keep(await onVps.run(job('use/v1')));
    check('what the host measured of a VPS step comes back the same way', v.state === 'done' && v.where === 'vps' && same(v.usage, { cpuCores: 0.5, memGb: 1.2, seconds: 30, machine: { cores: 4, memGb: 16 } }), v.usage);
  }

  /* ---------------------------------------------------------------- a console that stops, and carrying on after its restart */
  {
    const w = world({ to: 'runpod' });
    let asks = 0; let keyAsks = 0;
    const make = () => {
      const flag = { halted: false };
      const hooks: Array<() => void> = [];
      const d = createDispatch({
        placement: () => { asks++; return 'runpod'; }, pods: w.pods, runner: createPodRunner({ tokenOf: () => POD_TOKEN, fetch: w.pr.fetch }),
        vps: { run: async (j) => { w.vpsRuns.push(j.id); return { state: 'done', exitCode: 0, why: '', left: 0 }; } },
        keys: () => { keyAsks++; return { CLAUDE_CODE_OAUTH_TOKEN: CLAUDE_KEY, GITHUB_TOKEN: GIT_KEY }; },
        now: w.now, pollMs: 5_000, log: (l) => logs.push(l), halted: () => flag.halted,
        sleep: async (ms) => { w.tickTo(ms); for (const f of hooks) f(); },
      });
      return { d, flag, each: (f: () => void) => hooks.push(f) };
    };
    const posts = (id: string) => w.pr.seen.filter((x) => x.method === 'POST' && x.path === '/steps' && x.body?.id === id).length;
    const ends = (id: string) => w.pr.seen.filter((x) => (x.method === 'DELETE' || x.path.endsWith('/stop')) && x.path.includes(id)).length;

    // the console stops in the middle of a step on a pod
    w.pr.plans.set('again-s1', { ends: 'never' });
    const a = make();
    a.each(() => { if (w.pr.known().includes('again-s1')) a.flag.halted = true; });
    let thrown: unknown = null;
    try { await a.d.run(job('again/s1')); } catch (e) { thrown = e; }
    const seat = await w.pods.seatOf('again-s1');
    check('a console that stops lets go of a step on a pod: the run here ends, the step goes on on its pod and keeps its slot',
      thrown instanceof DispatchHalted && !!seat && w.pr.known().includes('again-s1') && ends('again-s1') === 0 && a.d.running().length === 0, { thrown: String(thrown), seat });

    // the console is up again: the step is carried on with where it is
    const before = { asks, keyAsks };
    w.pr.plans.set('again-s1', { looks: 1 });
    const b = make();
    const placed: Placed[] = [];
    const out = keep(await b.d.run(job('again/s1'), { again: { where: 'runpod' }, onPlaced: (p) => { placed.push(p); } }));
    check('a step carried on with is done when its pod says so, at its commit', out.state === 'done' && out.done && out.where === 'runpod' && out.pod === seat?.pod && !!out.commit, out);
    check('it was not started a second time, and neither the switch nor its keys were asked again', posts('again-s1') === 1 && asks === before.asks && keyAsks === before.keyAsks, { posts: posts('again-s1'), asks, keyAsks });
    check('where it runs is told again, with its pod', placed.length === 1 && placed[0]!.where === 'runpod' && placed[0]!.pod === seat?.pod, placed);
    check('and when it is over its slot is free and the runner forgot it', (await w.pods.seatOf('again-s1')) === null && !w.pr.known().includes('again-s1'));

    // carried on with, but its pod is gone: back in line
    const gone = keep(await b.d.run(job('again/ghost'), { again: { where: 'runpod' } }));
    check('a step whose pod is gone when it is carried on with is back in line, never done', gone.state === 'back' && gone.backInLine && !gone.done && /gone/.test(gone.why) && posts('again-ghost') === 0, gone);

    // carried on with, but the pod restarted meanwhile: its runner no longer knows the step
    w.pr.plans.set('again-s3', { ends: 'never' });
    const c = make();
    c.each(() => { if (w.pr.known().includes('again-s3')) c.flag.halted = true; });
    try { await c.d.run(job('again/s3')); } catch { /* let go of */ }
    const pod3 = (await w.pods.seatOf('again-s3'))!.pod;
    w.pr.restart(pod3);
    const lost = keep(await make().d.run(job('again/s3'), { again: { where: 'runpod' } }));
    check('a step its pod lost while the console was down is back in line, and is not started again with no keys', lost.state === 'back' && lost.backInLine && /lost the step/.test(lost.why) && posts('again-s3') === 1, lost);

    // a step on the VPS is carried on with where it was, whatever the switch says now
    const vAsks = asks;
    const v = keep(await make().d.run(job('again/v1'), { again: { where: 'vps' } }));
    check('a step that was on the VPS is carried on with there, and the switch is not asked', v.state === 'done' && v.where === 'vps' && asks === vAsks && w.vpsRuns.includes('again/v1'), v);
  }

  /* ---------------------------------------------------------------- no key in a log, an answer or a row */

  const hide = hider([CLAUDE_KEY, GIT_KEY]);
  const worst = `a ${CLAUDE_KEY} b ${encodeURIComponent(GIT_KEY)} c ${btoa(GIT_KEY)} d Bearer abcdefgh12345678 e https://user:pass@host/x f ghp_abcdefghijklmnopqrstuvwxyz0123 g rpa_ABCDEFGH12345678`;
  check('a line has every key blacked out: as written, URL-encoded, base64, and anything shaped like a token', !hasKey(hide(worst)) && !/abcdefgh12345678|user:pass|ghp_abc|rpa_ABC/.test(hide(worst)) && hide('plain words stay') === 'plain words stay', hide(worst));
  check('no key, and no pod token, is in any log line of the dispatch or the pool', logs.length > 10 && !hasKey(logs), logs.filter((l) => hasKey(l)));
  check('no key is in any answer', answers.length > 10 && !hasKey(answers), answers.filter((a) => hasKey(a)));

  const src: string = fs.readFileSync(path.join(here, 'dispatch.ts'), 'utf8');
  const imports = [...src.matchAll(/^import\s.*?from\s+'([^']+)'/gm)].map((m) => m[1]);
  check('dispatch.ts imports only the pool\'s types, and keeps nothing in a file or the browser', same(imports, ['./build-pods']) && /^import type /m.test(src) && !/localStorage|sessionStorage|indexedDB|writeFile|appendFile|document\.cookie/.test(src), imports);

  console.log(`build-studio dispatch: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

function same(a: unknown, b: unknown): boolean { return JSON.stringify(a) === JSON.stringify(b); }

main().catch((e) => { console.error(e); proc.exit(1); });
