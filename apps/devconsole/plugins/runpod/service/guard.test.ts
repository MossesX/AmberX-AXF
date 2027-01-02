/**
 * The guarded RunPod service (index.ts → guard.ts) against a made-up RunPod and settings in memory.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/service/guard.test.ts
 *
 * Fails when: a read does not run at once, creating / starting / a bigger size / a new volume / deleting runs
 * without a yes, the ask lacks the price per hour or what will be lost, a yes runs another call than the one asked,
 * runs twice or after it ran out, a pod over the most-per-hour limit (or with no limit set) runs, the limit is not
 * kept in settings, no key / a wrong key / RunPod not answering is not a plain error, or the key shows in any log
 * line or returned value.
 */
import { createRunpodService, ASK_TTL_MS, LIMIT_SETTING, KEY_SETTING, type SettingsLike } from './index';
import { fakeRunpod, stringsIn, GOOD_KEY } from './client.test';

/* eslint-disable @typescript-eslint/no-explicit-any */
let passed = 0; let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = '') => {
  if (ok) passed++; else { failed++; console.error(`FAIL ${name}${detail ? `: ${JSON.stringify(detail).slice(0, 500)}` : ''}`); }
};

function memorySettings(init: Record<string, unknown> = {}): SettingsLike & { doc: Record<string, unknown> } {
  const doc: Record<string, unknown> = { ...init };
  return { doc, get: async (k) => doc[k] ?? (k === LIMIT_SETTING ? 0 : ''), set: async (k, v) => { doc[k] = v; return v; }, reset: async (k) => { if (k) delete doc[k]; } };
}

async function main() {
  const logs: string[] = [];
  const returned: unknown[] = [];
  const keep = <T>(r: T) => { returned.push(r); return r; };
  let clock = Date.parse('2027-01-02T10:00:00Z');
  const rp = fakeRunpod();
  const settings = memorySettings({ [KEY_SETTING]: GOOD_KEY });
  const svc = createRunpodService({ settings, fetch: rp.fetch, log: (l) => logs.push(l), logReadMs: 50, now: () => clock });
  const g = svc.guard;

  check('the key getter is not handed out', !('keyGetter' in svc.key));

  // reading runs at once
  const reads = await Promise.all([g.listPods(), g.getPod('pod1'), g.podLogs('pod1'), g.gpuTypes(), g.cpuTypes(), g.templates(), g.volumes(), g.balance(), g.limits(), g.spending(), g.dataCenter('EU-RO-1')]);
  reads.forEach((r) => keep(r));
  check('every read runs at once', reads.every((r) => r.ok), reads.filter((r) => !r.ok));

  // the limit
  check('no limit set at first', (await g.getLimit()) === 0);
  const c0 = keep(await g.createPod({ name: 'gpu', image: 'img', gpu: { id: 'NVIDIA GeForce RTX 4090', count: 1 } }));
  check('with no limit set, nothing that costs money runs', !c0.ok && c0.code === 'no_limit', c0);
  for (const bad of [0, -1, NaN, 5000, 'x' as any]) { const r = keep(await g.setLimit(bad)); check(`a limit of ${String(bad)} is refused`, !r.ok && r.code === 'invalid', r); }
  const sl = keep(await g.setLimit(1.234));
  check('set the limit: kept in settings, to the cent', sl.ok && sl.data.limit === 1.23 && settings.doc[LIMIT_SETTING] === 1.23, sl);
  check('get the limit', (await g.getLimit()) === 1.23);

  // creating asks, with the price per hour
  const before = rp.state.pods.length;
  const input = { name: 'gpu', image: 'img', gpu: { id: 'NVIDIA GeForce RTX 4090', count: 1 } };
  const a1 = keep(await g.createPod(input));
  check('create without a yes: refused, with an ask', !a1.ok && a1.code === 'ask' && rp.state.pods.length === before, a1);
  const ask1 = !a1.ok && a1.code === 'ask' ? a1.ask : null;
  check('the ask says what and the price per hour', !!ask1 && ask1.perHour === 0.69 && /new pod "gpu"/.test(ask1.what) && /\$0\.690 an hour/.test((a1 as any).message), ask1);
  check('no POST was made for the ask', !rp.calls.some((c) => c.method === 'POST' && c.path === '/v2/pods'));
  const wrongYes = keep(await g.createPod({ ...input, name: 'other' }, { yes: ask1!.id }));
  check('a yes for another call is refused', !wrongYes.ok && wrongYes.code === 'refused' && rp.state.pods.length === before, wrongYes);
  const madeUp = keep(await g.createPod(input, { yes: 'ask-madeup123456' }));
  check('a made-up yes is refused', !madeUp.ok && madeUp.code === 'refused');
  const reordered = { gpu: { count: 1, id: 'NVIDIA GeForce RTX 4090' }, image: 'img', name: 'gpu' };
  const y1 = keep(await g.createPod(reordered, { yes: ask1!.id }));
  check('create with the yes for that exact ask: runs', y1.ok && rp.state.pods.length === before + 1, y1);
  const y1again = keep(await g.createPod(input, { yes: ask1!.id }));
  check('a yes is used once', !y1again.ok && y1again.code === 'refused' && rp.state.pods.length === before + 1, y1again);

  // over the limit: refused outright
  const big = keep(await g.createPod({ name: 'big', image: 'img', gpu: { id: 'NVIDIA A100 80GB PCIe', count: 2 } }));
  check('a pod over the limit is refused, no ask', !big.ok && big.code === 'over_limit' && (big as any).perHour === 3.28 && (big as any).limit === 1.23, big);
  const cpu = keep(await g.createPod({ name: 'cpu', image: 'img', cpu: { id: 'cpu5c', vcpuCount: 4 } }));
  check('a CPU pod is priced per vCPU', !cpu.ok && cpu.code === 'ask' && (cpu as any).ask.perHour === 0.16, cpu);
  const unknown = keep(await g.createPod({ name: 'x', image: 'img', gpu: { id: 'NVIDIA H900', count: 1 } }));
  check('a type the catalog has no price for is refused', !unknown.ok && unknown.code === 'no_price', unknown);

  // starting asks; over the limit is refused even with a yes
  const s1 = keep(await g.startPod('pod3'));
  check('start without a yes: refused, with the price per hour', !s1.ok && s1.code === 'ask' && (s1 as any).ask.perHour === 0.16 && rp.state.pods.find((p) => p.id === 'pod3').status === 'EXITED', s1);
  const s1y = keep(await g.startPod('pod3', { yes: (s1 as any).ask.id }));
  check('start with its yes: runs', s1y.ok && rp.state.pods.find((p) => p.id === 'pod3').status === 'RUNNING', s1y);
  const s2 = keep(await g.startPod('pod2'));
  check('starting a pod over the limit is refused', !s2.ok && s2.code === 'over_limit' && rp.state.pods.find((p) => p.id === 'pod2').status === 'EXITED', s2);
  const r2 = keep(await g.restartPod('pod2'));
  check('restarting a stopped pod is a start: over the limit, refused', !r2.ok && r2.code === 'over_limit', r2);
  await g.setLimit(10);
  const s3 = keep(await g.startPod('pod2'));
  await g.setLimit(1);
  const s3y = keep(await g.startPod('pod2', { yes: (s3 as any).ask?.id }));
  check('a yes given, then the limit lowered: refused', !s3y.ok && s3y.code === 'over_limit' && rp.state.pods.find((p) => p.id === 'pod2').status === 'EXITED', s3y);
  const rr = keep(await g.restartPod('pod1'));
  check('restarting a running pod runs at once', rr.ok, rr);

  // a yes that ran out
  const s4 = keep(await g.startPod('pod3'));
  clock += ASK_TTL_MS + 1000;
  const s4y = keep(await g.startPod('pod3', { yes: (s4 as any).ask?.id }));
  check('a yes that ran out is refused', !s4y.ok && s4y.code === 'refused' && /ran out/.test((s4y as any).message), s4y);

  // stopping, renaming: at once; a change that restarts it asks with what is lost; a bigger disk asks
  const st = keep(await g.stopPod('pod1'));
  check('stop runs at once', st.ok && rp.state.pods.find((p) => p.id === 'pod1').status === 'EXITED', st);
  const rn = keep(await g.updatePod('pod1', { name: 'renamed' }));
  check('a rename runs at once', rn.ok && rp.state.pods.find((p) => p.id === 'pod1').name === 'renamed', rn);
  const grow = keep(await g.updatePod('pod1', { disk: 40 }));
  check('a bigger disk asks, saying what will be lost', !grow.ok && grow.code === 'ask' && /bigger/.test((grow as any).ask.what) && /lost/.test((grow as any).ask.loses) && rp.state.pods.find((p) => p.id === 'pod1').disk === 20, grow);
  const growY = keep(await g.updatePod('pod1', { disk: 40 }, { yes: (grow as any).ask.id }));
  check('the bigger disk with its yes: runs', growY.ok && rp.state.pods.find((p) => p.id === 'pod1').disk === 40, growY);

  // deleting asks with what will be lost
  const d1 = keep(await g.deletePod('pod1'));
  check('delete without a yes: refused, says what will be lost', !d1.ok && d1.code === 'ask' && /lost/.test((d1 as any).ask.loses) && rp.state.pods.some((p) => p.id === 'pod1'), d1);
  const no = await g.no((d1 as any).ask.id);
  check('a no drops the ask', no.data.dropped === true);
  const d1y = keep(await g.deletePod('pod1', { yes: (d1 as any).ask.id }));
  check('a yes after a no is refused', !d1y.ok && d1y.code === 'refused' && rp.state.pods.some((p) => p.id === 'pod1'), d1y);
  const d2 = keep(await g.deletePod('pod1'));
  const d2y = keep(await g.deletePod('pod1', { yes: (d2 as any).ask.id }));
  check('delete with its yes: runs', d2y.ok && !rp.state.pods.some((p) => p.id === 'pod1'), d2y);

  // volumes: a new one and a bigger one ask with the price per hour, deleting with what will be lost
  await g.setLimit(1.23);
  const v1 = keep(await g.createVolume({ name: 'cache', size: 100, dataCenter: 'EU-RO-1' }));
  check('a new volume asks, with its price per hour', !v1.ok && v1.code === 'ask' && (v1 as any).ask.perHour === 0.01 && rp.state.volumes.length === 1, v1);
  const v1y = keep(await g.createVolume({ name: 'cache', size: 100, dataCenter: 'EU-RO-1' }, { yes: (v1 as any).ask.id }));
  check('the new volume with its yes: made', v1y.ok && rp.state.volumes.length === 2, v1y);
  const vg = keep(await g.updateVolume('vol1', { size: 80 }));
  check('a bigger volume asks with what it adds per hour', !vg.ok && vg.code === 'ask' && (vg as any).ask.perHour === 0.003, vg);
  const vs = keep(await g.updateVolume('vol1', { size: 20 }));
  check('a volume never shrinks', !vs.ok && vs.code === 'invalid', vs);
  const vn = keep(await g.updateVolume('vol1', { name: 'renamed' }));
  check('renaming a volume runs at once', vn.ok, vn);
  const vd = keep(await g.deleteVolume('vol1'));
  check('deleting a volume asks with what will be lost', !vd.ok && vd.code === 'ask' && /50 GB/.test((vd as any).ask.loses), vd);
  const vdy = keep(await g.deleteVolume('vol1', { yes: (vd as any).ask.id }));
  check('the volume delete with its yes: runs', vdy.ok && !rp.state.volumes.some((v) => v.id === 'vol1'), vdy);

  // no key, a wrong key, RunPod not answering: plain errors through the guard too
  const noKey = createRunpodService({ settings: memorySettings({ [LIMIT_SETTING]: 5 }), fetch: rp.fetch, log: (l) => logs.push(l) });
  const nk = keep(await noKey.guard.listPods());
  check('no key: no_key', !nk.ok && nk.code === 'no_key', nk);
  const nks = keep(await noKey.guard.startPod('pod2'));
  check('start with no key: no_key, no ask', !nks.ok && nks.code === 'no_key', nks);
  const WRONG = 'WRONGKEY-zyxwvutsrqponm999';
  const wrong = createRunpodService({ settings: memorySettings({ [KEY_SETTING]: WRONG, [LIMIT_SETTING]: 5 }), fetch: rp.fetch, log: (l) => logs.push(l) });
  const wk = keep(await wrong.guard.createPod(input));
  check('a wrong key: wrong_key', !wk.ok && wk.code === 'wrong_key', wk);
  const down = fakeRunpod({ down: true });
  const dsvc = createRunpodService({ settings: memorySettings({ [KEY_SETTING]: GOOD_KEY, [LIMIT_SETTING]: 5 }), fetch: down.fetch, log: (l) => logs.push(l) });
  const dn = keep(await dsvc.guard.startPod('pod2'));
  check('RunPod not answering: not_answering', !dn.ok && dn.code === 'not_answering', dn);
  const dr = keep(await dsvc.guard.balance());
  check('a read while RunPod is down: not_answering', !dr.ok && dr.code === 'not_answering', dr);

  // the key never shows
  const everything = [...logs, ...returned.flatMap((r) => stringsIn(r))];
  check('log lines were written', logs.length > 30, logs.length);
  check('the key is in no log line or returned value', !everything.some((s) => s.includes(GOOD_KEY) || s.includes(WRONG)), everything.filter((s) => s.includes(GOOD_KEY) || s.includes(WRONG)));

  // what is kept of an ask is a mark of what was asked, never the thing itself (a new pod's environment can hold a key)
  {
    const kept = new Map<string, unknown>();
    const svc2 = createRunpodService({ settings, fetch: rp.fetch, now: () => clock, asks: { get: async (id) => kept.get(id) ?? null, put: async (id, d) => { kept.set(id, JSON.parse(JSON.stringify(d))); }, delete: async (id) => { kept.delete(id); } } });
    const POD_SECRET = 'pod-runner-key-do-not-keep-5521';
    const withEnv = { name: 'axf-build-1', image: 'img', gpu: { id: 'NVIDIA GeForce RTX 4090', count: 1 }, env: { AXF_POD_TOKEN: POD_SECRET } };
    const asked = await svc2.guard.createPod(withEnv);
    const row = [...kept.values()][0] as any;
    check('the row of an ask holds a mark of what was asked, not the new pod\'s environment', !asked.ok && asked.code === 'ask' && kept.size === 1 && /^createPod:[0-9a-f]{64}$/.test(String(row?.fingerprint)) && !JSON.stringify([...kept.values()]).includes(POD_SECRET), row);
    const other = await svc2.guard.createPod({ ...withEnv, env: { AXF_POD_TOKEN: 'another-key-entirely-7788' } }, { yes: (asked as any).ask.id });
    check('a yes still counts only for the exact thing that was asked', !other.ok && other.code === 'refused', other);
    const again = await svc2.guard.createPod(withEnv);
    const made = await svc2.guard.createPod(withEnv, { yes: (again as any).ask.id });
    check('and with the yes for that exact ask the pod is made', made.ok && kept.size === 1, made);
  }

  console.log(`runpod guard: ${passed} passed, ${failed} failed`);
  if (failed) (globalThis as any).process.exit(1);
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
