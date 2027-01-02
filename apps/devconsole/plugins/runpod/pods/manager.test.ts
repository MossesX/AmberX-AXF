/**
 * The pod manager (`manager.ts`): the shared part of every tab plugin's pods. Made-up answers only: a made-up RunPod
 * behind the real guard (`service/guard.ts`), a made-up clock, and the pod store on a table held in memory. Nothing
 * here reaches RunPod.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/pods/manager.test.ts
 *
 * Fails when:
 *   - two made-up plugins with a pod each cannot run at the same time, or one stops or changes because of the other
 *   - the manager has any tie to which tab is in view (changing tabs could stop a pod)
 *   - a plugin can see, start, stop, price, time, read the logs of or use another plugin's pod, or can tell it is there
 *   - a start without Brett's yes reaches RunPod, a yes works twice, or a plugin can say yes
 *   - a pod over the most-per-hour limit is asked about instead of refused
 *   - an idle pod is not stopped (made-up clock), a pod in use is, or a stop loses the disk
 *   - what a pod cost so far does not add up over its runs, or the totals do not
 *   - RunPod not answering breaks anything, or a pod is marked stopped that RunPod did not stop
 *   - delete or a bigger disk runs without a yes, or does not say what will be lost
 *   - closing a tab leaves a pod running without being asked, or forgets a pod that still has its disk
 *   - a new manager on the same store does not pick up where the last one was
 *   - ten tabs do not open side by side
 */
import { createGuard, type RunpodGuard } from '../service/index';
import type { CpuType, GpuType, LogLine, Pod, RunpodClient, RunpodResult } from '../service/client';
import type { RunpodKeyStore } from '../service/keystore';
import type { PluginTable } from '../../../../../framework/core/amberx-plugin-contract';
import { TAB_FRAME, type TabManifest } from '../tabs/contract';
import { KEPT_DISK_NOTE, createPodManager, pickCpu, pickGpu, type PodManager } from './manager';
import { createPodStore, type PodStore } from './store';

/* eslint-disable @typescript-eslint/no-explicit-any */
let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/* ---------------------------------------------------------------- a made-up RunPod */

const GPUS: GpuType[] = [
  { id: 'NVIDIA RTX A4000', name: 'RTX A4000', memory: 16, secure: true, community: true, price: { secure: 0.25, community: 0.17 }, maxCount: 8, availability: 'HIGH' },
  { id: 'NVIDIA RTX 4090', name: 'RTX 4090', memory: 24, secure: true, community: true, price: { secure: 0.5, community: 0.34 }, maxCount: 8, availability: 'HIGH' },
  { id: 'NVIDIA A100 80GB', name: 'A100 80GB', memory: 80, secure: true, community: false, price: { secure: 1.9, community: 0 }, maxCount: 8, availability: 'LOW' },
  { id: 'NVIDIA H100', name: 'H100', memory: 80, secure: true, community: false, price: { secure: 1.5, community: 0 }, maxCount: 8, availability: 'NONE' },
];
const CPUS: CpuType[] = [
  { id: 'cpu3c', name: 'Compute', group: 'cpu3', vcpu: { min: 2, max: 32 }, ramGbPerVcpu: 2, price: { securePerVcpu: 0.03 }, availability: 'HIGH' },
  { id: 'cpu3g', name: 'General', group: 'cpu3', vcpu: { min: 2, max: 32 }, ramGbPerVcpu: 4, price: { securePerVcpu: 0.04 }, availability: 'HIGH' },
];

function fakeRunpod() {
  const pods = new Map<string, Pod>();
  const calls: string[] = [];
  const created: any[] = [];
  let down = false;
  let n = 0;
  const off = (): RunpodResult<never> => ({ ok: false, code: 'not_answering', message: 'RunPod is not answering right now. Try again in a minute.' });
  const gone = (): RunpodResult<never> => ({ ok: false, code: 'not_found', message: 'RunPod has no such thing.' });
  const at = <T>(fn: () => RunpodResult<T>) => async (): Promise<RunpodResult<T>> => (down ? off() : fn());
  const priceOf = (p: Pod) => p.gpu ? (GPUS.find((g) => g.id === p.gpu!.id)!.price.secure * (p.gpu.count ?? 1)) : (CPUS.find((c) => c.id === p.cpu!.id)!.price.securePerVcpu * p.cpu!.vcpuCount);
  const act = (id: string, status: Pod['status'], word: string) => (down ? off() : (() => {
    calls.push(`${word} ${id}`);
    const p = pods.get(id); if (!p) return gone();
    p.status = status;
    return { ok: true as const, data: { ...p } };
  })());
  const client: RunpodClient = {
    listPods: at(() => ({ ok: true, data: [...pods.values()].map((p) => ({ ...p })) })),
    getPod: async (id) => (down ? off() : pods.has(id) ? { ok: true, data: { ...pods.get(id)! } } : gone()),
    createPod: async (input) => {
      if (down) return off();
      calls.push(`create ${input.name}`);
      created.push(input);
      const p: Pod = { id: `pod${++n}abc`, name: input.name, status: 'RUNNING', gpu: input.gpu ?? null, cpu: input.cpu ?? null, disk: input.disk, cloud: 'SECURE' };
      p.cost = priceOf(p);
      pods.set(p.id, p);
      return { ok: true, data: { ...p } };
    },
    updatePod: async (id, input) => { if (down) return off(); calls.push(`update ${id}`); const p = pods.get(id); if (!p) return gone(); Object.assign(p, input); return { ok: true, data: { ...p } }; },
    startPod: async (id) => act(id, 'RUNNING', 'start'),
    stopPod: async (id) => act(id, 'EXITED', 'stop'),
    restartPod: async (id) => act(id, 'RUNNING', 'restart'),
    deletePod: async (id) => { if (down) return off(); calls.push(`delete ${id}`); if (!pods.delete(id)) return gone(); return { ok: true, data: { id, deleted: true } }; },
    podLogs: async (id) => (down ? off() : pods.has(id) ? { ok: true, data: [{ source: 'container', line: `hello from ${id}`, ts: '2027-01-02T10:00:00Z' } as LogLine] } : gone()),
    gpuTypes: at(() => ({ ok: true, data: GPUS })),
    cpuTypes: at(() => ({ ok: true, data: CPUS })),
    dataCenter: at(() => ({ ok: true, data: { id: 'EU-RO-1', name: 'Romania' } })),
    templates: at(() => ({ ok: true, data: [] })),
    volumes: at(() => ({ ok: true, data: [] })),
    createVolume: async () => off(),
    updateVolume: async () => off(),
    deleteVolume: async () => off(),
    balance: at(() => ({ ok: true, data: { balanceAmount: 10, billingMode: 'PREPAID' as const } })),
    limits: at(() => ({ ok: true, data: { spendRate: { limit: null, current: 0 } } })),
    spending: at(() => ({ ok: true, data: { records: [], total: 0 } })),
  };
  return { client, pods, calls, created, setDown: (v: boolean) => { down = v; } };
}

function memoryTable(): PluginTable & { rows_: Map<string, unknown> } {
  const rows_ = new Map<string, unknown>();
  return {
    rows_,
    get: async (r) => (rows_.has(r) ? JSON.parse(JSON.stringify(rows_.get(r))) : null),
    put: async (r, d) => { rows_.set(r, JSON.parse(JSON.stringify(d))); },
    delete: async (r) => { rows_.delete(r); },
    rows: async () => [...rows_.keys()],
  };
}

function world(limit = 5) {
  let clock = Date.parse('2027-01-02T09:00:00Z');
  const rp = fakeRunpod();
  const settings = new Map<string, unknown>([['maxPerHour', limit]]);
  const guard: RunpodGuard = createGuard({
    keystore: {} as RunpodKeyStore, client: rp.client, now: () => clock,
    settings: { get: async (k) => settings.get(k) ?? null, set: async (k, v) => { settings.set(k, v); return v; }, reset: async () => { settings.clear(); } },
  });
  const table = memoryTable();
  const store: PodStore = createPodStore({ table: () => table });
  const lines: string[] = [];
  const make = () => createPodManager({ guard, store, now: () => clock, log: (l) => lines.push(l) });
  return { rp, guard, settings, table, store, make, lines, tick: (minutes: number) => { clock += minutes * 60_000; }, now: () => clock };
}

const manifest = (plugin: string, pods: Array<Partial<TabManifest['pods'][number]> & { id: string }>, idleMinutes = 30, more: Partial<TabManifest> = {}): TabManifest => ({
  $axf: TAB_FRAME, plugin, label: `${plugin} tab`, description: `What ${plugin} is for`, screen: 'tab.screen', idleMinutes,
  pods: pods.map((p) => ({ label: `${p.id} pod`, compute: 'gpu', gpus: 1, gpuMemoryGb: 24, memoryGb: 32, diskGb: 40, template: 'runpod-torch-v240', ports: [{ port: 8888, kind: 'http' }], ...p })) as TabManifest['pods'],
  ...more,
});

/** start a pod through the plugin's broker and say yes as Brett */
async function startWithYes(m: PodManager, plugin: string, tab: string, pod: string) {
  const a: any = await m.for(plugin).start(tab, pod);
  if (a.ok || a.code !== 'needs_yes') return { asked: a, yes: null };
  return { asked: a, yes: await m.yes(a.ask.id) };
}

async function main() {
  /* ---------------------------------------------------------------- picking what RunPod makes */
  {
    const n = manifest('a', [{ id: 'main' }]).pods[0]!;
    check('the cheapest GPU with enough graphics memory is picked', pickGpu(GPUS, n)?.id === 'NVIDIA RTX 4090');
    check('a GPU RunPod has none of is never picked', pickGpu(GPUS, { ...n, gpuMemoryGb: 80 })?.id === 'NVIDIA A100 80GB');
    check('no GPU fits: none is picked', pickGpu(GPUS, { ...n, gpuMemoryGb: 192 }) === null);
    const c = pickCpu(CPUS, { ...n, compute: 'cpu', gpus: undefined, gpuMemoryGb: undefined, memoryGb: 16, cores: 2 });
    check('a CPU pod gets enough vCPUs for its memory, the cheapest way', c?.type.id === 'cpu3g' && c.vcpuCount === 4, c);
  }

  /* ---------------------------------------------------------------- two plugins, a pod each, at the same time */
  {
    const w = world();
    const m = w.make();
    check('the manager reads the store first', same(await m.load(), { pods: 0, problems: [] }));
    const oa: any = m.open('alpha', 'tab-a', manifest('alpha', [{ id: 'main' }]));
    const ob: any = m.open('beta', 'tab-b', manifest('beta', [{ id: 'main', compute: 'cpu', gpus: undefined, gpuMemoryGb: undefined, memoryGb: 8 }]));
    check('two tabs open, a pod each, none started', oa.ok && ob.ok && m.all().every((p) => p.state === 'stopped') && w.rp.calls.length === 0, [oa, ob, w.rp.calls]);

    // a start without a yes does nothing
    const ask: any = await m.for('alpha').start('tab-a', 'main');
    check('a start asks first, with the price per hour', !ask.ok && ask.code === 'needs_yes' && ask.ask?.pricePerHour === 0.5 && /\$0\.500 an hour/.test(ask.message), ask);
    check('nothing reached RunPod without a yes', w.rp.calls.length === 0, w.rp.calls);
    check('the pod waits for a yes, in words', m.all().find((p) => p.plugin === 'alpha')?.stateLabel === 'Waiting for a yes');
    const again: any = await m.for('alpha').start('tab-a', 'main');
    check('asking twice is the same ask, not two', again.code === 'needs_yes' && again.ask.id === ask.ask.id && m.asks().length === 1);
    check('the plugin is handed no way to say yes', !('yes' in m.for('alpha')) && Object.keys(m.for('alpha')).sort().join() === 'list,logs,price,stop,start,time,used'.split(',').sort().join());
    check('a made-up yes does nothing', !(await m.yes('ask-madeup123')).ok && w.rp.calls.length === 0);
    const y: any = await m.yes(ask.ask.id);
    check('Brett\'s yes makes and starts it', y.ok && y.pod.state === 'running' && w.rp.calls.length === 1 && /^create /.test(w.rp.calls[0]!), [y, w.rp.calls]);
    check('a yes is used once', (await m.yes(ask.ask.id)).ok === false && w.rp.calls.length === 1);
    const made = w.rp.created[0];
    check('RunPod is asked for what the manifest needs (GPU, disk, template, ports)', made.gpu?.id === 'NVIDIA RTX 4090' && made.gpuTypeIds?.[0] === 'NVIDIA RTX 4090' && made.volumeInGb === 40 && made.templateId === 'runpod-torch-v240' && same(made.ports, ['8888/http']), made);

    const b = await startWithYes(m, 'beta', 'tab-b', 'main');
    check('the second plugin\'s pod starts too', (b.yes as any)?.ok && (b.asked as any).ask.pricePerHour === 0.08, b);
    check('both run at the same time', m.all().filter((p) => p.state === 'running').length === 2 && w.rp.pods.size === 2);

    // a plugin cannot see another's pod
    const la = await m.for('alpha').list();
    check('a plugin lists its own pods only', la.length === 1 && la[0]!.tab === 'tab-a' && !('plugin' in la[0]!), la);
    const theirs: any[] = await Promise.all([
      m.for('alpha').start('tab-b', 'main'), m.for('alpha').stop('tab-b', 'main'), m.for('alpha').price('tab-b', 'main'),
      m.for('alpha').time('tab-b', 'main'), m.for('alpha').logs('tab-b', 'main'), m.for('alpha').used('tab-b', 'main'),
    ]);
    const nothing: any = await m.for('alpha').stop('tab-zz', 'main');
    check('every call on another plugin\'s pod answers as one that is not there', theirs.every((r) => !r.ok && r.code === 'not_found' && r.message === nothing.message), theirs);
    check('the other plugin\'s pod still runs', m.all().find((p) => p.plugin === 'beta')?.state === 'running');
    check('a plugin that has no tab sees nothing', (await m.for('gamma').list()).length === 0);

    // changing tabs: there is nothing to tell the manager, so nothing can stop
    const fsName = 'fs';
    const src = String(await import(/* @vite-ignore */ `node:${fsName}`).then((fs: any) => (fs.default ?? fs).readFileSync(new URL('./manager.ts', import.meta.url), 'utf8')));
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    check('the manager has no tie to which tab is in view', !/\b(?:focus|visible|visibility|inView|active[A-Z]?\w*|selected|currentTab|onShow|onHide)\b/.test(code), code.match(/\b(?:focus|visible|visibility|inView|active[A-Z]?\w*|selected|currentTab|onShow|onHide)\b/)?.[0]);
    check('no call the app makes is about a tab being in view', !Object.keys(m).some((k) => /show|hide|focus|view(?!$)|select|switch/i.test(k) && k !== 'overview'), Object.keys(m));
    w.tick(10);
    await m.for('alpha').used('tab-a', 'main');
    w.tick(10);
    check('going back and forth between tabs stops neither pod', m.all().every((p) => p.state === 'running'));

    // price, time, logs of its own pod
    const price: any = await m.for('alpha').price('tab-a', 'main');
    check('its price and what it cost so far', price.ok && price.pricePerHour === 0.5 && price.spent === round2(0.5 * 20 / 60), price);
    const time: any = await m.for('alpha').time('tab-a', 'main');
    check('its time: running, idle, when it stops', time.ok && time.runningSeconds === 1200 && time.idleSeconds === 600 && time.idleMinutes === 30 && time.stopsInSeconds === 1200, time);
    const logs: any = await m.for('alpha').logs('tab-a', 'main');
    check('its logs: what happened to it and what RunPod says', logs.ok && logs.lines.some((l: string) => /Brett said yes/.test(l)) && logs.lines.some((l: string) => /hello from pod1abc/.test(l)), logs);
    check('the logs of the other plugin\'s pod are not in it', !logs.lines.some((l: string) => /pod2abc/.test(l)));

    // the app's own view
    const ov = m.overview();
    const rowA = ov.pods.find((p) => p.plugin === 'alpha')!;
    check('the app sees every pod of every plugin', ov.pods.length === 2 && ov.running === 2 && ov.perHourNow === 0.58, ov);
    check('with its name, what it is for, how long and the cost so far', rowA.label === 'main pod' && rowA.purpose === 'What alpha is for' && rowA.runningSeconds === 1200 && rowA.spent === round4(0.5 / 3) && rowA.runpodId === 'pod1abc', rowA);

    // stop all
    const all = await m.stopAll();
    check('stop all stops every pod', all.stopped.length === 2 && !all.failed.length && m.all().every((p) => p.state === 'stopped'), all);
    check('a stopped pod keeps its disk, and says it still costs', m.overview().pods.every((p) => p.note === KEPT_DISK_NOTE && p.runpodId) && w.rp.pods.size === 2);
    check('every change was kept on axHub without a problem', same(await m.flush(), []));
  }

  /* ---------------------------------------------------------------- over the most-per-hour limit */
  {
    const w = world(0.3);
    const m = w.make(); await m.load();
    m.open('alpha', 'tab-a', manifest('alpha', [{ id: 'main' }]));
    const r: any = await m.for('alpha').start('tab-a', 'main');
    check('over the limit is refused, not asked', !r.ok && r.code === 'refused' && /over your limit/.test(r.message) && m.asks().length === 0, r);
    check('nothing reached RunPod and the pod says why', w.rp.calls.length === 0 && /over your limit/.test(m.all()[0]!.reason ?? ''), m.all());
    w.settings.delete('maxPerHour');
    const r2: any = await m.for('alpha').start('tab-a', 'main');
    check('with no limit set, nothing that costs money starts', !r2.ok && r2.code === 'refused' && w.rp.calls.length === 0, r2);
  }

  /* ---------------------------------------------------------------- idle stop (made-up clock) */
  {
    const w = world();
    const m = w.make(); await m.load();
    m.open('alpha', 'tab-a', manifest('alpha', [{ id: 'quick', idleMinutes: 5 }, { id: 'slow', idleMinutes: 60 }]));
    await startWithYes(m, 'alpha', 'tab-a', 'quick');
    await startWithYes(m, 'alpha', 'tab-a', 'slow');
    w.tick(4);
    check('a pod not yet idle long enough is not stopped', (await m.sweep()).length === 0);
    await m.for('alpha').used('tab-a', 'quick');
    w.tick(4);
    check('using a pod starts its idle time again', (await m.sweep()).length === 0);
    w.tick(2);
    const stopped = await m.sweep();
    check('an idle pod stops', stopped.length === 1 && stopped[0]!.pod === 'quick' && /idle for 5 minutes/.test(stopped[0]!.reason ?? ''), stopped);
    check('on RunPod it was stopped, not deleted (its disk is kept)', w.rp.calls.includes('stop pod1abc') && w.rp.pods.get('pod1abc')?.status === 'EXITED');
    check('the pod in use with a longer idle time still runs', m.all().find((p) => p.pod === 'slow')?.state === 'running');
    w.tick(60);
    check('it stops too once it is idle long enough', (await m.sweep()).map((p) => p.pod).join() === 'slow');
    const stop = m.every(60_000);
    check('the idle stop runs on a timer, and can be stopped', typeof stop === 'function');
    stop();
  }

  /* ---------------------------------------------------------------- cost so far adds up */
  {
    const w = world();
    const m = w.make(); await m.load();
    m.open('alpha', 'tab-a', manifest('alpha', [{ id: 'main' }], 600));
    await startWithYes(m, 'alpha', 'tab-a', 'main');
    w.tick(120);
    await m.stop('tab-a', 'main');
    w.tick(300);
    check('a stopped pod costs nothing more by the hour', m.overview().spent === 1, m.overview());
    const again = await startWithYes(m, 'alpha', 'tab-a', 'main');
    check('a second start asks again, and starts the same pod', (again.asked as any).ask?.what?.startsWith('Start the pod') && w.rp.calls.filter((c) => c.startsWith('create')).length === 1 && w.rp.calls.includes('start pod1abc'), [again, w.rp.calls]);
    w.tick(60);
    const price: any = await m.for('alpha').price('tab-a', 'main');
    check('cost so far is every run added up: 2 h + 1 h at $0.50', price.spent === 1.5 && m.overview().spent === 1.5, [price, m.overview()]);

    // a new manager on the same store picks up where this one was
    await m.flush();
    const m2 = w.make();
    const l = await m2.load();
    const p2 = m2.overview().pods[0]!;
    check('a new manager reads the pods back from axHub', l.pods === 1 && p2.state === 'running' && p2.spent === 1.5 && p2.runpodId === 'pod1abc', [l, p2]);
    check('the plugin sees its pod again through the new manager', (await m2.for('alpha').list()).length === 1);
  }

  /* ---------------------------------------------------------------- RunPod not answering */
  {
    const w = world();
    const m = w.make(); await m.load();
    m.open('alpha', 'tab-a', manifest('alpha', [{ id: 'main' }]));
    await startWithYes(m, 'alpha', 'tab-a', 'main');
    w.rp.setDown(true);
    const s: any = await m.for('alpha').stop('tab-a', 'main');
    check('a stop RunPod does not answer says so', !s.ok && s.code === 'not_available' && /not answering/.test(s.message), s);
    check('the pod is not marked stopped when RunPod did not stop it', m.all()[0]!.state === 'running');
    const logs: any = await m.for('alpha').logs('tab-a', 'main');
    check('its logs still answer, and say RunPod\'s could not be read', logs.ok && logs.lines.some((l: string) => /could not be read/.test(l)), logs);
    check('reading where pods stand says RunPod is not there', (await m.refresh() as any).code === 'not_available');
    m.open('beta', 'tab-b', manifest('beta', [{ id: 'main' }]));
    const st: any = await m.for('beta').start('tab-b', 'main');
    check('a start while RunPod is down asks nothing and says so', !st.ok && st.code === 'not_available' && m.asks().length === 0, st);
    w.tick(60);
    const swept = await m.sweep();
    check('an idle stop RunPod does not answer is tried again later, the pod still counted', swept.length === 0 && m.all().find((p) => p.plugin === 'alpha')?.state === 'running');
    w.rp.setDown(false);
    check('once RunPod answers again, the idle pod stops', (await m.sweep()).length === 1);

    // RunPod stopped a pod by itself: refresh follows it
    await startWithYes(m, 'beta', 'tab-b', 'main');
    w.rp.pods.get('pod2abc')!.status = 'EXITED';
    const r: any = await m.refresh();
    check('a pod stopped on RunPod shows as stopped', r.ok && r.changed.length === 1 && m.all().find((p) => p.plugin === 'beta')?.state === 'stopped', r);
  }

  /* ---------------------------------------------------------------- change, restart, delete ask first */
  {
    const w = world();
    const m = w.make(); await m.load();
    m.open('alpha', 'tab-a', manifest('alpha', [{ id: 'main' }]));
    await startWithYes(m, 'alpha', 'tab-a', 'main');
    const rs: any = await m.restart('tab-a', 'main');
    check('restart of a running pod runs at once (it costs nothing more)', rs.ok && w.rp.calls.includes('restart pod1abc'), rs);
    const small: any = await m.change('tab-a', 'main', { diskGb: 20 });
    check('a disk can only grow', !small.ok && small.code === 'invalid');
    const ch: any = await m.change('tab-a', 'main', { diskGb: 100 });
    check('a bigger disk asks first, saying what will be lost', !ch.ok && ch.code === 'needs_yes' && /bigger/.test(ch.ask.what) && /lost/.test(ch.ask.loses ?? '') && !w.rp.calls.some((c) => c.startsWith('update')), ch);
    check('after the yes the disk is bigger', (await m.yes(ch.ask.id)).ok && m.overview().pods[0]!.diskGb === 100 && w.rp.pods.get('pod1abc')?.disk === 100);
    const del: any = await m.remove('tab-a', 'main');
    check('delete asks first, saying the disk is lost for good', !del.ok && del.code === 'needs_yes' && /cannot be brought back/.test(del.ask.loses ?? '') && w.rp.pods.has('pod1abc'), del);
    const nope: any = m.no(del.ask.id);
    check('a no keeps the pod', nope.ok && w.rp.pods.has('pod1abc') && m.all()[0]!.state === 'running');
    const del2: any = await m.remove('tab-a', 'main');
    const yd: any = await m.yes(del2.ask.id);
    check('after the yes it is deleted on RunPod and its cost kept', yd.ok && !w.rp.pods.has('pod1abc') && m.overview().pods[0]!.runpodId === null && m.overview().pods[0]!.state === 'stopped', [yd, m.overview()]);
  }

  /* ---------------------------------------------------------------- closing a tab */
  {
    const w = world();
    const m = w.make(); await m.load();
    m.open('alpha', 'tab-a', manifest('alpha', [{ id: 'main' }]));
    await startWithYes(m, 'alpha', 'tab-a', 'main');
    const c: any = await m.close('tab-a');
    check('closing a tab with a running pod asks about it first', !c.ok && c.code === 'refused' && /main pod is still on/.test(c.message) && m.all()[0]!.state === 'running', c);
    const c2: any = await m.close('tab-a', { stop: true });
    check('told to, it stops the pod and closes the tab', c2.ok && c2.stopped.length === 1 && w.rp.pods.get('pod1abc')?.status === 'EXITED', c2);
    check('the plugin no longer sees it', (await m.for('alpha').list()).length === 0 && (await m.for('alpha').start('tab-a', 'main') as any).code === 'not_found');
    const row = m.overview().pods[0];
    check('the app still lists the pod whose disk is kept, so it can be deleted', row?.tabOpen === false && row.runpodId === 'pod1abc', row);
    const d: any = await m.remove('tab-a', 'main');
    await m.yes(d.ask.id);
    await m.flush();
    check('deleted, it is gone from the list and the store', m.overview().pods.length === 0 && w.table.rows_.size === 0, [...w.table.rows_.keys()]);
  }

  /* ---------------------------------------------------------------- ten tabs */
  {
    const w = world(50);
    const m = w.make(); await m.load();
    for (let i = 1; i <= 10; i++) m.open(`plug-${i}`, `tab-${i}`, manifest(`plug-${i}`, [{ id: 'main', compute: 'cpu', gpus: undefined, gpuMemoryGb: undefined, memoryGb: 4 }]));
    for (let i = 1; i <= 10; i++) await startWithYes(m, `plug-${i}`, `tab-${i}`, 'main');
    check('ten tabs run side by side, each plugin seeing one pod', m.overview().running === 10 && (await Promise.all(Array.from({ length: 10 }, (_, i) => m.for(`plug-${i + 1}`).list()))).every((l) => l.length === 1));
    await m.flush();
    check('ten rows on axHub', w.table.rows_.size === 10);
  }

  /* ---------------------------------------------------------------- before the store is read */
  {
    const w = world();
    const m = w.make();
    check('nothing opens before the store is read', (m.open('alpha', 'tab-a', manifest('alpha', [{ id: 'main' }])) as any).code === 'not_available');
    check('a bad manifest is refused with plain reasons', await m.load().then(() => (m.open('alpha', 'tab-a', { ...manifest('alpha', [{ id: 'main' }]), plugin: 'beta' }) as any).code === 'invalid'));
  }

  console.log(`pods/manager: ${passed} passed, ${failed} failed`);
  if (failed) (globalThis as any).process.exit(1);
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
