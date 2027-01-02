/**
 * The RunPod client against a made-up RunPod (never the real one).
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/service/client.test.ts
 *
 * Fails when: a call goes to another path or method than RunPod's API v2 says, a call answers something untyped or
 * throws, no key / a wrong key / RunPod not answering is not a plain error, a list does not follow its pages, the log
 * stream is not read into lines, or the key shows in any log line or returned value.
 *
 * `fakeRunpod` is also used by keystore.test.ts and guard.test.ts.
 */
import { createRunpodClient, scrub, type FetchLike } from './client';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const GOOD_KEY = 'TESTKEY-abcdefghijklmnop0123';
export const OTHER_GOOD_KEY = 'TESTKEY-qrstuvwxyz98765432';

export interface FakeCall { method: string; path: string; body?: any; auth?: string }

/** A made-up RunPod: answers the API v2 paths from the state it holds. */
export function fakeRunpod(o: { keys?: string[]; down?: boolean | 'hang' | '500'; logs?: string[] } = {}) {
  const keys = o.keys ?? [GOOD_KEY, OTHER_GOOD_KEY];
  const calls: FakeCall[] = [];
  const state = {
    down: o.down ?? false as boolean | 'hang' | '500',
    pods: [
      { id: 'pod1', name: 'builder', status: 'RUNNING', cost: 0.44, cloud: 'SECURE', gpu: { id: 'NVIDIA GeForce RTX 4090', count: 1 }, disk: 20, image: 'img:1' },
      { id: 'pod2', name: 'idle', status: 'EXITED', cost: 0, cloud: 'SECURE', gpu: { id: 'NVIDIA A100 80GB PCIe', count: 2 }, disk: 50, image: 'img:2' },
      { id: 'pod3', name: 'cpu-box', status: 'EXITED', cost: 0, cpu: { id: 'cpu5c', vcpuCount: 4 }, disk: 10 },
    ] as any[],
    volumes: [{ id: 'vol1', name: 'data', size: 50, dataCenter: 'EU-RO-1', type: 'STANDARD' }] as any[],
    next: 10,
  };
  const gpus = [
    { id: 'NVIDIA GeForce RTX 4090', name: 'RTX 4090', memory: 24, secure: true, community: true, price: { secure: 0.69, community: 0.34 }, maxCount: 8, availability: 'HIGH' },
    { id: 'NVIDIA A100 80GB PCIe', name: 'A100 80GB', memory: 80, secure: true, community: false, price: { secure: 1.64, community: 0 }, maxCount: 8, availability: 'LOW' },
  ];
  const cpus = [{ id: 'cpu5c', name: 'Compute-Optimized', group: 'Gen 5', vcpu: { min: 2, max: 32 }, ramGbPerVcpu: 2, price: { securePerVcpu: 0.04 }, availability: 'MEDIUM' }];
  const res = (status: number, body?: unknown, stream?: string) => ({
    status, ok: status >= 200 && status < 300,
    text: async () => (stream ?? (body === undefined ? '' : JSON.stringify(body))),
    body: stream === undefined ? null : {
      getReader() {
        let sent = false;
        return {
          read: async () => { if (sent) return new Promise<never>(() => { /* the stream stays open, as RunPod's does */ }); sent = true; return { done: false, value: new TextEncoder().encode(stream) }; },
          cancel: async () => { /* closed */ },
        };
      },
    },
  });
  const fetch: FetchLike = async (url, init) => {
    const u = new URL(url);
    const path = u.pathname;
    const auth = init.headers.Authorization;
    calls.push({ method: init.method, path: path + u.search, body: init.body ? JSON.parse(init.body) : undefined, auth });
    if (state.down === true) throw new TypeError('fetch failed');
    if (state.down === 'hang') return new Promise((_, rej) => init.signal?.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); }));
    if (state.down === '500') return res(502, { title: 'Bad Gateway', status: 502, detail: 'upstream' });
    if (u.origin !== 'https://api.runpod.io') return res(404, { title: 'Not Found', status: 404, detail: 'wrong host' });
    const key = (auth ?? '').replace(/^Bearer /, '');
    // a bad key is echoed back in the detail, to prove it never reaches a result
    if (!keys.includes(key)) return res(401, { title: 'Unauthorized', status: 401, detail: `invalid api key ${key}` });
    const m = init.method;
    const body = init.body ? JSON.parse(init.body) : undefined;
    let mm: RegExpMatchArray | null;
    if (m === 'GET' && path === '/v2/pods') {
      // two pages, to prove the cursor is followed
      const c = u.searchParams.get('cursor');
      return c === 'p2' ? res(200, { pods: state.pods.slice(2), pagination: { hasNextPage: false, nextCursor: null } })
        : res(200, { pods: state.pods.slice(0, 2), pagination: { hasNextPage: state.pods.length > 2, nextCursor: 'p2' } });
    }
    if (m === 'POST' && path === '/v2/pods') { const p = { id: `pod${state.next++}`, status: 'PROVISIONING', cost: 0.69, ...body }; state.pods.push(p); return res(201, p); }
    if ((mm = path.match(/^\/v2\/pods\/([^/]+)$/))) {
      const p = state.pods.find((x) => x.id === mm![1]);
      if (!p) return res(404, { title: 'Not Found', status: 404, detail: 'pod not found' });
      if (m === 'GET') return res(200, p);
      if (m === 'PATCH') { Object.assign(p, body); return res(200, p); }
      if (m === 'DELETE') { state.pods = state.pods.filter((x) => x !== p); return res(204); }
    }
    if ((mm = path.match(/^\/v2\/pods\/([^/]+)\/action$/)) && m === 'POST') {
      const p = state.pods.find((x) => x.id === mm![1]);
      if (!p) return res(404, { title: 'Not Found', status: 404, detail: 'pod not found' });
      if (!['start', 'stop', 'restart', 'terminate'].includes(body?.action)) return res(422, { title: 'Unprocessable', status: 422, detail: 'bad action' });
      p.status = body.action === 'stop' ? 'EXITED' : 'RUNNING';
      // stop answers 204 (no body), the others the pod
      return body.action === 'stop' ? res(204) : res(200, p);
    }
    if ((mm = path.match(/^\/v2\/pods\/([^/]+)\/logs$/)) && m === 'GET') {
      const lines = o.logs ?? ['booting', 'ready'];
      return res(200, undefined, lines.map((l, i) => `id: ${i + 1}\ndata: ${JSON.stringify({ source: 'container', line: l, ts: '2027-01-02T00:00:0' + i + 'Z' })}\n\n`).join(''));
    }
    if (m === 'GET' && path === '/v2/catalog/gpus') return res(200, { gpus });
    if (m === 'GET' && path === '/v2/catalog/cpus') return res(200, { cpus });
    if ((mm = path.match(/^\/v2\/catalog\/datacenters\/([^/]+)$/)) && m === 'GET') {
      return mm[1] === 'EU-RO-1' ? res(200, { id: 'EU-RO-1', name: 'Romania 1', networkVolumePrice: { standardPerGbMonth: 0.07, highPerformancePerGbMonth: 0.14 } }) : res(404, { title: 'Not Found', status: 404, detail: 'no data center' });
    }
    if (m === 'GET' && path === '/v2/templates') return res(200, { templates: [{ id: 'tpl1', name: 'PyTorch', image: 'runpod/pytorch', serverless: false, public: true }], pagination: { hasNextPage: false, nextCursor: null } });
    if (m === 'GET' && path === '/v2/network-volumes') return res(200, { networkVolumes: state.volumes, pagination: { hasNextPage: false, nextCursor: null } });
    if (m === 'POST' && path === '/v2/network-volumes') { const v = { id: `vol${state.next++}`, type: 'STANDARD', ...body }; state.volumes.push(v); return res(201, v); }
    if ((mm = path.match(/^\/v2\/network-volumes\/([^/]+)$/))) {
      const v = state.volumes.find((x) => x.id === mm![1]);
      if (!v) return res(404, { title: 'Not Found', status: 404, detail: 'volume not found' });
      if (m === 'PATCH') { Object.assign(v, body); return res(200, v); }
      if (m === 'DELETE') { state.volumes = state.volumes.filter((x) => x !== v); return res(204); }
    }
    if (m === 'GET' && path === '/v2/billing/balance') return res(200, { balanceAmount: 25.5, billingMode: 'PREPAID' });
    if (m === 'GET' && path === '/v2/account/limits') return res(200, { spendRate: { limit: 40, current: 0.44 }, serverlessWorkers: { limit: 5 } });
    if (m === 'GET' && path === '/v2/billing/pods') return res(200, { records: [{ podId: 'pod1', totalAmount: 1.25 }, { podId: 'pod2', totalAmount: 2 }], metadata: { totals: { totalAmount: 3.25 } } });
    return res(404, { title: 'Not Found', status: 404, detail: `no route ${m} ${path}` });
  };
  return { fetch, calls, state };
}

/** Every string anywhere inside a value. */
export function stringsIn(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => stringsIn(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => stringsIn(x, out));
  return out;
}

async function main() {
  let passed = 0; let failed = 0;
  const check = (name: string, ok: boolean, detail: unknown = '') => {
    if (ok) passed++; else { failed++; console.error(`FAIL ${name}${detail ? `: ${JSON.stringify(detail).slice(0, 400)}` : ''}`); }
  };
  const logs: string[] = [];
  const returned: unknown[] = [];
  const keep = <T>(r: T) => { returned.push(r); return r; };

  const rp = fakeRunpod();
  const c = createRunpodClient({ key: () => GOOD_KEY, fetch: rp.fetch, log: (l) => logs.push(l), logReadMs: 50 });

  // every call, on its documented path
  const pods = keep(await c.listPods());
  check('list pods follows the pages', pods.ok && pods.data.length === 3 && rp.calls.filter((x) => x.path.startsWith('/v2/pods')).length === 2, pods);
  check('the key goes in the Authorization header', rp.calls[0]?.auth === `Bearer ${GOOD_KEY}`);
  const pod = keep(await c.getPod('pod1'));
  check('get a pod', pod.ok && pod.data.name === 'builder' && pod.data.status === 'RUNNING', pod);
  const made = keep(await c.createPod({ name: 'new', image: 'img:3', gpu: { id: 'NVIDIA GeForce RTX 4090', count: 1 } }));
  check('create a pod: POST /v2/pods', made.ok && made.data.id === 'pod10' && rp.calls.at(-1)!.method === 'POST' && rp.calls.at(-1)!.path === '/v2/pods', made);
  const changed = keep(await c.updatePod('pod1', { name: 'renamed' }));
  check('change a pod: PATCH', changed.ok && changed.data.name === 'renamed' && rp.calls.at(-1)!.method === 'PATCH', changed);
  const stopped = keep(await c.stopPod('pod1'));
  check('stop a pod: POST action stop, then read again (204)', stopped.ok && stopped.data.status === 'EXITED' && rp.calls.at(-2)!.body?.action === 'stop' && rp.calls.at(-1)!.method === 'GET', stopped);
  const started = keep(await c.startPod('pod1'));
  check('start a pod: POST action start', started.ok && started.data.status === 'RUNNING' && rp.calls.at(-1)!.path === '/v2/pods/pod1/action' && rp.calls.at(-1)!.body?.action === 'start', started);
  const restarted = keep(await c.restartPod('pod1'));
  check('restart a pod: POST action restart', restarted.ok && rp.calls.at(-1)!.body?.action === 'restart', restarted);
  const logLines = keep(await c.podLogs('pod1', { tail: 50 }));
  check('read logs: the SSE stream into lines, then closed', logLines.ok && logLines.data.length === 2 && logLines.data[1].line === 'ready' && logLines.data[0].id === '1' && rp.calls.at(-1)!.path === '/v2/pods/pod1/logs?tail=50', logLines);
  const deleted = keep(await c.deletePod('pod10'));
  check('delete a pod: DELETE, 204', deleted.ok && deleted.data.deleted === true && rp.calls.at(-1)!.method === 'DELETE', deleted);
  const gpus = keep(await c.gpuTypes());
  check('GPU types with price and stock', gpus.ok && gpus.data[0].price.secure === 0.69 && gpus.data[1].availability === 'LOW' && rp.calls.at(-1)!.path === '/v2/catalog/gpus?include=AVAILABILITY&product=POD', gpus);
  const cpus = keep(await c.cpuTypes());
  check('CPU types with price and stock', cpus.ok && cpus.data[0].price.securePerVcpu === 0.04 && cpus.data[0].availability === 'MEDIUM', cpus);
  const dc = keep(await c.dataCenter('EU-RO-1'));
  check('a data center with its volume prices', dc.ok && dc.data.networkVolumePrice?.standardPerGbMonth === 0.07, dc);
  const tpl = keep(await c.templates());
  check('templates', tpl.ok && tpl.data[0].id === 'tpl1', tpl);
  const vols = keep(await c.volumes());
  check('network volumes', vols.ok && vols.data[0].id === 'vol1', vols);
  const nv = keep(await c.createVolume({ name: 'more', size: 20, dataCenter: 'EU-RO-1' }));
  check('create a volume', nv.ok && nv.data.size === 20, nv);
  const gv = keep(await c.updateVolume('vol1', { size: 60 }));
  check('grow a volume', gv.ok && gv.data.size === 60, gv);
  const dv = keep(await c.deleteVolume(nv.ok ? nv.data.id : 'x'));
  check('delete a volume', dv.ok, dv);
  const bal = keep(await c.balance());
  check('credits: the balance', bal.ok && bal.data.balanceAmount === 25.5 && bal.data.billingMode === 'PREPAID', bal);
  const lim = keep(await c.limits());
  check('the spend rate now and RunPod\'s own limit', lim.ok && lim.data.spendRate.current === 0.44, lim);
  const sp = keep(await c.spending({ lastN: 7 }));
  check('spending', sp.ok && sp.data.total === 3.25 && sp.data.records.length === 2 && rp.calls.at(-1)!.path === '/v2/billing/pods?bucketSize=day&lastN=7', sp);

  // plain errors, never a throw
  const nf = keep(await c.getPod('nope'));
  check('no such pod: not_found', !nf.ok && nf.code === 'not_found', nf);
  const badId = keep(await c.getPod('../etc'));
  check('a bad id never reaches RunPod', !badId.ok && badId.code === 'invalid', badId);
  const noName = keep(await c.createPod({ name: '' } as any));
  check('a pod without a name is refused here', !noName.ok && noName.code === 'invalid');

  // no key
  const before = rp.calls.length;
  const none = createRunpodClient({ key: () => null, fetch: rp.fetch, log: (l) => logs.push(l) });
  const nk = keep(await none.listPods());
  check('no key: a plain error, and RunPod is not called', !nk.ok && nk.code === 'no_key' && rp.calls.length === before, nk);
  const throwing = createRunpodClient({ key: () => { throw new Error('vault down'); }, fetch: rp.fetch });
  const tk = await throwing.balance();
  check('a key store that fails is no key', !tk.ok && tk.code === 'no_key', tk);

  // a wrong key (RunPod echoes it back in its detail)
  const WRONG = 'WRONGKEY-zyxwvutsrqponm999';
  const wrong = createRunpodClient({ key: () => WRONG, fetch: rp.fetch, log: (l) => logs.push(l) });
  const wk = keep(await wrong.listPods());
  check('a wrong key: wrong_key, said plainly', !wk.ok && wk.code === 'wrong_key' && /refused the key/.test(wk.message), wk);
  const wk2 = keep(await wrong.getPod('pod1'));
  check('a wrong key is never echoed back', !wk2.ok && !JSON.stringify(wk2).includes(WRONG), wk2);

  // RunPod not answering
  for (const down of [true, '500', 'hang'] as const) {
    const d = fakeRunpod({ down });
    const dc2 = createRunpodClient({ key: () => GOOD_KEY, fetch: d.fetch, timeoutMs: 50, log: (l) => logs.push(l) });
    const r = keep(await dc2.listPods());
    check(`RunPod not answering (${String(down)}): not_answering`, !r.ok && r.code === 'not_answering', r);
  }
  const noFetch = createRunpodClient({ key: () => GOOD_KEY, fetch: undefined as any });
  check('a client never throws', typeof (await noFetch.balance()).ok === 'boolean');

  // the key never shows
  const all = [...logs, ...returned.flatMap((r) => stringsIn(r))];
  check('log lines were written', logs.length > 20, logs.length);
  check('the key is in no log line', !logs.some((l) => l.includes(GOOD_KEY) || l.includes(WRONG)), logs.filter((l) => l.includes(GOOD_KEY) || l.includes(WRONG)));
  check('the key is in no returned value', !all.some((s) => s.includes(GOOD_KEY) || s.includes(WRONG)));
  check('scrub takes the key and bearer tokens out', scrub(`Bearer abc.def ${GOOD_KEY} rpa_ABCDEFGH12345678`, GOOD_KEY) === 'Bearer [key] [key] [key]', scrub(`Bearer abc.def ${GOOD_KEY} rpa_ABCDEFGH12345678`, GOOD_KEY));

  console.log(`runpod client: ${passed} passed, ${failed} failed`);
  if (failed) (globalThis as any).process.exit(1);
}

const argv1 = (globalThis as any).process?.argv?.[1] ?? '';
if (/client\.test\.[mc]?[jt]s$/.test(argv1)) main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
