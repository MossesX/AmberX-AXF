/**
 * The tab plugin contract of the RunPod app (runpod-tab@1, `contract.ts`). Made-up answers only: nothing here
 * reaches RunPod.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/tabs/contract.test.ts
 *
 * Fails when:
 *   - a manifest with one pod, with several or with none is not taken, or is kept other than it was written
 *   - a bad manifest is taken, or is refused without a plain reason
 *   - a plugin can see, start, stop, price, time, read the logs of or touch another plugin's pod, or can tell that it
 *     is there
 *   - a pod starts without a yes, a yes works twice, or a plugin can say yes itself
 *   - two plugins with a pod each, open at once: one stops or changes because of the other; ten tabs do not open
 *   - an idle pod is not stopped, or a pod in use is
 *   - a closed tab leaves a pod running without having been asked
 *   - a key opens another plugin's pods, or a call without a key is answered
 */
import {
  APP_COMMANDS, APP_ID, BROKER_CALLS, POD_STATE_WORDS, POD_STATES, TAB_COMMANDS, TAB_FRAME, TAB_LIMITS,
  brokerOverBus, createBrokerDoor, createMadeUpPods, normalizeTabManifest, podNeedsLine, tabManifestProblems, tabNeedsLine, tabPluginProblems,
  type TabManifest, type TabPodNeeds,
} from './contract';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;

let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
};
const j = (v: unknown) => JSON.stringify(v);

const gpu: TabPodNeeds = { id: 'model', label: 'Model', compute: 'gpu', gpus: 2, gpuMemoryGb: 24, cores: 8, memoryGb: 32, diskGb: 40, template: 'made-up/llm', ports: [{ port: 8000, kind: 'http', label: 'Chat' }, { port: 22, kind: 'tcp' }] };
const cpu: TabPodNeeds = { id: 'worker', label: 'Worker', compute: 'cpu', cores: 2, memoryGb: 4, diskGb: 10, template: 'made-up/worker' };
const manifest = (plugin: string, pods: TabPodNeeds[], more: Partial<TabManifest> = {}): TabManifest => ({ $axf: TAB_FRAME, plugin, label: plugin.replace(/-/g, ' '), pods, idleMinutes: 10, screen: TAB_COMMANDS.screen, ...more });

async function main() {
  /* ---------------------------------------------------------------- a manifest with one pod, several and none */

  const one = manifest('chat', [gpu]);
  const several = manifest('render', [gpu, cpu, { ...cpu, id: 'cache', label: 'Cache', idleMinutes: 3 }]);
  const none = manifest('notes', [], { idleMinutes: undefined });
  check('a manifest with one pod is taken', tabManifestProblems(one, { plugin: 'chat' }).length === 0, tabManifestProblems(one).join('\n     '));
  check('a manifest with several pods is taken', tabManifestProblems(several, { plugin: 'render' }).length === 0, tabManifestProblems(several).join('\n     '));
  check('a manifest with no pod is taken, and needs no idle time', tabManifestProblems(JSON.parse(j(none)), { plugin: 'notes' }).length === 0, tabManifestProblems(JSON.parse(j(none))).join('\n     '));
  const kept = normalizeTabManifest(several);
  check('every pod is kept with what it asked for', kept.pods.length === 3 && kept.pods[0]!.gpus === 2 && kept.pods[0]!.gpuMemoryGb === 24 && kept.pods[0]!.memoryGb === 32 && kept.pods[0]!.diskGb === 40 && kept.pods[0]!.template === 'made-up/llm' && j(kept.pods[0]!.ports) === j(gpu.ports), j(kept.pods[0]));
  check('a pod that says no idle time gets the manifest\'s, one that says its own keeps it', kept.pods[0]!.idleMinutes === 10 && kept.pods[1]!.idleMinutes === 10 && kept.pods[2]!.idleMinutes === 3, j(kept.pods.map((p) => p.idleMinutes)));
  check('a GPU pod that names no count asks for one GPU; a CPU pod asks for none', normalizeTabManifest(manifest('a', [{ ...gpu, gpus: undefined }])).pods[0]!.gpus === 1 && !('gpus' in kept.pods[1]!));
  check('what a pod needs reads as one plain line', podNeedsLine(gpu) === '2 GPUs, 24 GB graphics memory, 8 cores, 32 GB memory, 40 GB disk' && podNeedsLine(cpu) === 'CPU, 2 cores, 4 GB memory, 10 GB disk', `${podNeedsLine(gpu)} | ${podNeedsLine(cpu)}`);
  check('what a tab needs reads as one plain line: no pod, one pod, several', tabNeedsLine(none) === 'No pod' && tabNeedsLine(one).startsWith('1 pod: 2 GPUs') && tabNeedsLine(several).startsWith('3 pods: Model ('), `${tabNeedsLine(none)} | ${tabNeedsLine(one)} | ${tabNeedsLine(several)}`);
  check('there is no limit on tabs or plugins in the contract: only on what one tab asks for', !('tabs' in TAB_LIMITS) && !('plugins' in TAB_LIMITS));

  /* ---------------------------------------------------------------- a bad manifest is refused, with a plain reason */

  const bad: Array<[string, unknown, RegExp]> = [
    ['not an object', 'a pod please', /did not answer a tab manifest/],
    ['another frame', { ...one, $axf: 'something@1' }, /does not say it is a tab manifest/],
    ['a key the contract does not name', { ...one, runpodKey: 'rp_x' }, /"runpodKey" is not part of a tab manifest/],
    ['another plugin\'s name', manifest('render', [cpu]), /"chat" answered: a plugin names itself only/],
    ['the app\'s own name', manifest(APP_ID, [cpu]), /"plugin" is the id of the plugin/],
    ['no name', { ...one, label: ' ' }, /has no name/],
    ['no screen', { ...one, screen: undefined }, /brings no screen/],
    ['pods that are not a list', { ...one, pods: { main: cpu } }, /"pods" is the list of its pods/],
    ['too many pods', manifest('chat', Array.from({ length: 9 }, (_x, i) => ({ ...cpu, id: `p${i}` }))), /8 pods at most \(9 here\)/],
    ['a pod twice', manifest('chat', [cpu, cpu]), /Pod "worker" is there twice/],
    ['a pod with no id', manifest('chat', [{ ...cpu, id: 'Worker One' }]), /Pod 1 has no id/],
    ['a pod that does not say GPU or CPU', manifest('chat', [{ ...cpu, compute: 'quantum' as any }]), /"compute" is gpu or cpu/],
    ['a CPU pod asking for GPUs', manifest('chat', [{ ...cpu, gpus: 1 }]), /runs on CPU and asks for GPUs/],
    ['a CPU pod asking for graphics memory', manifest('chat', [{ ...cpu, gpuMemoryGb: 24 }]), /runs on CPU and asks for graphics memory/],
    ['no memory', manifest('chat', [{ ...cpu, memoryGb: undefined as any }]), /does not say how much memory it needs/],
    ['memory that is not a number', manifest('chat', [{ ...cpu, memoryGb: '4' as any }]), /does not say how much memory it needs/],
    ['no disk', manifest('chat', [{ ...cpu, diskGb: 0 }]), /does not say how much disk it needs/],
    ['no template', manifest('chat', [{ ...cpu, template: '' }]), /does not say what it starts from/],
    ['a port out of range', manifest('chat', [{ ...cpu, ports: [{ port: 70000, kind: 'http' }] }]), /"port" is a whole number from 1 to 65535/],
    ['a port twice', manifest('chat', [{ ...cpu, ports: [{ port: 80, kind: 'http' }, { port: 80, kind: 'tcp' }] }]), /names port 80 twice/],
    ['a port of no kind', manifest('chat', [{ ...cpu, ports: [{ port: 80, kind: 'udp' as any }] }]), /"kind" is http or tcp/],
    ['no idle time anywhere', manifest('chat', [cpu], { idleMinutes: undefined }), /does not say how long it may sit idle before it stops/],
    ['an idle time of never', manifest('chat', [cpu], { idleMinutes: 0 }), /"idleMinutes" is a whole number of minutes from 1 to 1440/],
    ['a pod that is left on for days', manifest('chat', [{ ...cpu, idleMinutes: 100000 }]), /Pod "worker": "idleMinutes" is a whole number/],
    ['something a pod cannot ask for', manifest('chat', [{ ...cpu, apiKey: 'rp_x' } as any]), /"apiKey" is not something a pod can ask for/],
  ];
  for (const [name, raw, why] of bad) {
    const problems = tabManifestProblems(JSON.parse(j(raw) ?? 'null'), { plugin: 'chat' });
    check(`a bad manifest is refused: ${name}`, problems.length > 0 && problems.some((p) => why.test(p)), problems.join('\n     ') || 'it was taken');
    check(`the reason is a plain sentence: ${name}`, problems.every((p) => /^[A-Z"]/.test(p) && /[.)]$/.test(p) && p.length < 260), problems.join('\n     '));
  }
  check('a plugin.json without the tab commands is not a tab plugin, and each missing one is named', tabPluginProblems({ commands: [{ id: 'tab' }, { id: 'open' }] }).length === 3 && tabPluginProblems({ commands: Object.values(TAB_COMMANDS).map((id) => ({ id })) }).length === 0);

  /* ---------------------------------------------------------------- the made-up pods: two plugins, a pod each */

  let clock = Date.UTC(2027, 0, 2, 12, 0, 0);
  const minutes = (n: number) => { clock += n * 60_000; };
  const pods = createMadeUpPods({ now: () => clock });
  const a = pods.for('chat');
  const b = pods.for('render');
  check('a tab opens with its pods known and none started', (() => { const r = pods.open('chat', 't1', one); return r.ok && r.pods.length === 1 && r.pods[0]!.state === 'stopped'; })());
  check('a second plugin opens its own tab', pods.open('render', 't2', manifest('render', [cpu])).ok);
  check('a tab is opened for the plugin its manifest names, and once', !pods.open('render', 't3', one).ok && !pods.open('chat', 't1', one).ok);

  // a start asks first; only the app's side can say yes
  const asked = await a.start('t1', 'model');
  check('a start without a yes is not a start: it answers what Brett is asked, with the price', !asked.ok && asked.code === 'needs_yes' && !!asked.ask && asked.ask.pricePerHour === 1 && /costs \$1\.00 an hour/.test(asked.message), j(asked));
  check('nothing was started, and the pod says it waits, as a word', pods.calls().started.length === 0 && (await a.list())[0]!.state === 'waiting' && (await a.list())[0]!.stateLabel === 'Waiting for a yes');
  check('asking again asks the same thing once', await (async () => { const again = await a.start('t1', 'model'); return !again.ok && again.ask?.id === (asked as any).ask.id && pods.asks().length === 1; })());
  check('what a plugin is handed cannot say yes: it has the seven calls and nothing else', j(Object.keys(a).sort()) === j([...BROKER_CALLS].sort()), j(Object.keys(a)));
  const yes = await pods.yes((asked as any).ask.id);
  check('a yes starts it', yes.ok && yes.pod.state === 'running' && pods.calls().started.join() === 't1/model', j(yes));
  check('a yes is used once', !(await pods.yes((asked as any).ask.id)).ok);
  const askedB = await b.start('t2', 'worker');
  await pods.yes((askedB as any).ask.id);
  check('both pods run at the same time', pods.all().filter((p) => p.state === 'running').length === 2, j(pods.all()));

  // a plugin cannot see another's pod
  check('a plugin lists its own pods only', j((await a.list()).map((p) => `${p.tab}/${p.pod}`)) === j(['t1/model']) && j((await b.list()).map((p) => `${p.tab}/${p.pod}`)) === j(['t2/worker']));
  check('what a plugin sees of a pod does not name any plugin', !('plugin' in (await a.list())[0]!));
  const ghost = await a.price('nope', 'nope');
  const calls: Array<[string, () => Promise<any>]> = [
    ['start', () => a.start('t2', 'worker')], ['stop', () => a.stop('t2', 'worker')], ['price', () => a.price('t2', 'worker')], ['time', () => a.time('t2', 'worker')],
    ['logs', () => a.logs('t2', 'worker')], ['used', () => a.used('t2', 'worker')],
  ];
  for (const [name, run] of calls) {
    const r = await run();
    check(`a plugin cannot ${name} another plugin's pod, and it answers exactly as a pod that is not there`, !r.ok && r.code === 'not_found' && r.message === (ghost as any).message && !('ask' in r), j(r));
  }
  check('the other plugin\'s pod is untouched by all of that', pods.all().find((p) => p.tab === 't2')!.state === 'running' && pods.calls().stopped.length === 0 && pods.asks().length === 0, j(pods.all()));
  check('a plugin that has no tab open sees nothing', (await pods.for('stranger').list()).length === 0 && !(await pods.for('stranger').logs('t1', 'model')).ok);

  // price, time, logs of its own
  minutes(6);
  await a.used('t1', 'model');
  minutes(3);
  const price = await a.price('t1', 'model');
  const time = await a.time('t1', 'model');
  const logs = await a.logs('t1', 'model');
  check('a plugin reads the price of its own pod', price.ok && price.pricePerHour === 1 && price.spent === 0.15 && price.currency === 'USD', j(price));
  check('a plugin reads the time of its own pod: running, idle, and when it stops', time.ok && time.runningSeconds === 540 && time.idleSeconds === 180 && time.idleMinutes === 10 && time.stopsInSeconds === 420 && time.startedAt === '2027-01-02T12:00:00.000Z', j(time));
  check('a plugin reads the logs of its own pod, and none of the other\'s', logs.ok && logs.lines.length === 2 && /Started$/.test(logs.lines[1]!) && logs.lines.every((l) => !/worker|t2/.test(l)), j(logs));

  // changing tabs is nothing the pods hear about: with both under their idle time, a sweep stops neither
  check('changing tabs stops neither: both are still running, and a sweep stops nothing that is in its time', (await pods.sweep()).length === 0 && pods.all().filter((p) => p.state === 'running').length === 2 && pods.calls().stopped.length === 0, j(pods.all()));
  // an idle pod stops; one in use does not. t2/worker was last used at 12:00, t1/model at 12:06; it is 12:11
  minutes(2);
  const swept = await pods.sweep();
  check('the pod idle past its time is the one that stopped', swept.length === 1 && swept[0]!.tab === 't2' && swept[0]!.state === 'stopped' && swept[0]!.reason === 'Stopped: idle for 10 minutes', j(swept));
  check('the pod that was used keeps running', pods.all().find((p) => p.tab === 't1')!.state === 'running');
  check('a stopped pod costs nothing more and has no time left to run', await (async () => { const t = await b.time('t2', 'worker'); const p = await b.price('t2', 'worker'); return t.ok && t.stopsInSeconds === null && t.startedAt === null && p.ok && p.spent === 0; })());
  minutes(20);
  check('left alone long enough the other one stops too', (await pods.sweep()).map((p) => p.tab).join() === 't1' && pods.all().every((p) => p.state === 'stopped'));

  // a no
  const again = await b.start('t2', 'worker');
  const said = pods.no((again as any).ask.id);
  check('a no starts nothing', said.ok && said.pod.state === 'stopped' && pods.calls().started.length === 2 && pods.asks().length === 0, j(said));

  // closing a tab
  const third = await a.start('t1', 'model');
  await pods.yes((third as any).ask.id);
  const refusedClose = await pods.close('t1');
  check('closing a tab whose pod is on is refused until its pod is answered for', !refusedClose.ok && refusedClose.code === 'refused' && /Model is still on/.test(refusedClose.message) && pods.all().some((p) => p.tab === 't1' && p.state === 'running'), j(refusedClose));
  const closed = await pods.close('t1', { stop: true });
  check('closing it with stop stops its pod and the tab is gone', closed.ok && closed.stopped.length === 1 && !pods.all().some((p) => p.tab === 't1') && (await a.list()).length === 0, j(closed));
  check('a tab with nothing on closes at once', (await pods.close('t2')).ok && pods.all().length === 0);

  /* ---------------------------------------------------------------- ten tabs, open at once */

  const many = createMadeUpPods({ now: () => clock });
  for (let i = 1; i <= 10; i++) many.open(i % 2 ? 'chat' : 'render', `tab-${i}`, i % 2 ? one : manifest('render', [cpu]));
  for (let i = 1; i <= 10; i++) { const r = await many.for(i % 2 ? 'chat' : 'render').start(`tab-${i}`, i % 2 ? 'model' : 'worker'); await many.yes((r as any).ask.id); }
  check('ten tabs are open at once, each with its own pod running', many.all().length === 10 && many.all().every((p) => p.state === 'running') && new Set(many.all().map((p) => p.tab)).size === 10);
  await many.for('chat').stop('tab-1', 'model');
  check('stopping one tab\'s pod stops no other', many.all().filter((p) => p.state === 'running').length === 9 && many.all().find((p) => p.tab === 'tab-1')!.reason === 'Stopped by its tab');
  check('two tabs of one plugin each have their own pod', (await many.for('chat').list()).length === 5 && (await many.for('render').list()).length === 5);
  check('every state has its word', POD_STATES.every((s) => !!POD_STATE_WORDS[s]));

  /* ---------------------------------------------------------------- the key: a broker handed across as data */

  let made = 0;
  const door = createBrokerDoor(many, { makeKey: () => `key-${++made}` });
  const keyA = door.keyFor('chat');
  const keyB = door.keyFor('render');
  check('a plugin has one key, made once', keyA !== keyB && door.keyFor('chat') === keyA);
  const run = async (command: string, args: Record<string, unknown> = {}) => {
    const call = Object.entries(APP_COMMANDS).find(([, id]) => command === `${APP_ID}.${id}`)?.[0];
    return call ? { ok: true, answer: await door.run(call, args) } : { ok: false, code: 'not_available', message: `"${command}" is not there` };
  };
  const viaA = brokerOverBus(run, keyA);
  const viaB = brokerOverBus(run, keyB);
  check('through its key a plugin lists its own pods only', (await viaA.list()).length === 5 && (await viaA.list()).every((p) => /^tab-[13579]$/.test(p.tab)) && (await viaB.list()).every((p) => /^tab-(2|4|6|8|10)$/.test(p.tab)));
  check('through its key a plugin cannot reach another\'s pod', await (async () => { const r = await viaA.stop('tab-2', 'worker'); return !r.ok && r.code === 'not_found' && many.all().find((p) => p.tab === 'tab-2')!.state === 'running'; })());
  check('through its key a plugin reaches its own pod', await (async () => { const r = await viaB.time('tab-2', 'worker'); return r.ok && r.idleMinutes === 10; })());
  check('a call with no key, or a made-up key, opens nothing', await (async () => { const r1 = await door.run('list', {}); const r2 = await door.run('stop', { key: 'key-99', tab: 'tab-2', pod: 'worker' }); return !r1.ok && r1.code === 'refused' && !r2.ok && r2.code === 'refused'; })());
  check('naming another plugin in the call changes nothing: only the key counts', await (async () => { const r = await door.run('list', { key: keyA, plugin: 'render' }); return r.ok && (r.pods as any[]).length === 5 && (r.pods as any[]).every((p) => /^tab-[13579]$/.test(p.tab)); })());
  check('the door answers only what a pod can be asked', await (async () => { const r = await door.run('yes', { key: keyA, ask: 'ask-1' }); return !r.ok && r.code === 'invalid'; })());
  door.forget('chat');
  check('a key that was taken away opens nothing, and the plugin gets a new one next time', await (async () => { const r = await door.run('list', { key: keyA }); return !r.ok && door.keyFor('chat') !== keyA; })());
  check('with the app missing a plugin is told so and nothing breaks', await (async () => { const lone = brokerOverBus(async () => ({ ok: false, code: 'not_available', message: 'RunPod is not installed.' }), 'k'); const r = await lone.start('t', 'p'); return !r.ok && r.code === 'not_available' && (await lone.list()).length === 0; })());

  console.log(`runpod tab contract: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); proc.exit(1); });
