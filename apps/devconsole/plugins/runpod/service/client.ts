/**
 * RunPod's own REST API (v2, https://api.runpod.io, docs.runpod.io/api-reference-v2), called straight from the
 * console's side of axHub. Every call answers a typed result or a plain error; none of them throws.
 *
 * Why the REST API and not RunPod's MCP server: the MCP server is a separate Node process holding the key in its own
 * environment, which axHub would have to start, keep alive and feed the key to. The REST API is one HTTPS call with
 * the key in the Authorization header, so the key stays in axHub's store and this file is the only code between.
 *
 * The key is never kept here: the client asks for it (`key()`) right before each call and drops it afterwards. It is
 * never put in a result, an error or a log line (`scrub`).
 *
 * Calls (paths as in RunPod's OpenAPI file, v2):
 *   pods          GET /v2/pods, GET /v2/pods/{id}, POST /v2/pods, PATCH /v2/pods/{id}, DELETE /v2/pods/{id}
 *   start / stop / restart   POST /v2/pods/{id}/action { action }
 *   logs          GET /v2/pods/{id}/logs?tail=&source=   (an SSE stream: read for a moment, then closed)
 *   catalog       GET /v2/catalog/gpus?include=AVAILABILITY&product=POD, GET /v2/catalog/cpus (same),
 *                 GET /v2/catalog/datacenters/{id}
 *   templates     GET /v2/templates
 *   volumes       GET/POST /v2/network-volumes, PATCH/DELETE /v2/network-volumes/{id}
 *   money         GET /v2/billing/balance, GET /v2/account/limits, GET /v2/billing/pods?bucketSize=&lastN=
 */

export const RUNPOD_API = 'https://api.runpod.io';
/** How long a call may take before RunPod counts as not answering. */
export const CALL_TIMEOUT_MS = 20_000;
/** How long the log stream is read before it is closed and its lines are answered. */
export const LOG_READ_MS = 3_000;
/** The most pages a list follows (RunPod pages hold up to 1000 items). */
export const MAX_PAGES = 20;

export type RunpodErrorCode =
  | 'no_key'         // no RunPod key is stored on axHub
  | 'wrong_key'      // RunPod refused the key (401)
  | 'not_allowed'    // the key works but may not do this (403)
  | 'not_found'      // no such pod, volume or template (404)
  | 'invalid'        // RunPod refused what was asked (400, 409, 422)
  | 'rate_limited'   // too many calls (429)
  | 'not_answering'  // RunPod did not answer, answered too late, or answered with its own failure (5xx)
  | 'failed';        // anything else

export interface RunpodError { ok: false; code: RunpodErrorCode; message: string; status?: number }
export type RunpodResult<T> = { ok: true; data: T } | RunpodError;

export type PodStatus = 'PROVISIONING' | 'STARTING' | 'RUNNING' | 'EXITED' | 'ERROR' | 'TERMINATED';
export type Cloud = 'SECURE' | 'COMMUNITY';
export type Stock = 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH';

export interface Pod {
  id: string;
  name: string;
  status: PodStatus;
  image?: string;
  /** what RunPod bills for it, USD per hour */
  cost?: number;
  cloud?: Cloud;
  gpu?: { id: string; count?: number } | null;
  cpu?: { id: string; vcpuCount: number } | null;
  /** container disk, GB */
  disk?: number;
  dataCenterId?: string | null;
  template?: string | null;
  locked?: boolean;
  createdAt?: string;
  startedAt?: string | null;
  [more: string]: unknown;
}

/** A registry sign-in RunPod keeps for private images (`/v2/registries`): a new pod names it as `registry`. */
export interface Registry { id: string; name: string }

export interface CreatePodInput {
  name: string;
  image?: string;
  templateId?: string;
  cloud?: Cloud;
  gpu?: { id: string; count?: number };
  cpu?: { id: string; vcpuCount: number };
  disk?: number;
  env?: Record<string, string>;
  ports?: string[];
  dataCenterIds?: string[];
  mounts?: { network?: Array<{ id: string; path?: string }>; [more: string]: unknown };
  startSsh?: boolean;
  startJupyter?: boolean;
  [more: string]: unknown;
}

export interface UpdatePodInput {
  name?: string;
  image?: string;
  disk?: number;
  env?: Record<string, string>;
  ports?: string[];
  templateId?: string;
  locked?: boolean;
  [more: string]: unknown;
}

export interface GpuType {
  id: string;
  name: string;
  memory: number;
  secure: boolean;
  community: boolean;
  /** USD per hour for one GPU */
  price: { secure: number; community: number; serverless?: number };
  maxCount: number;
  availability?: Stock;
  [more: string]: unknown;
}

export interface CpuType {
  id: string;
  name: string;
  group: string;
  vcpu: { min: number; max: number };
  ramGbPerVcpu: number;
  /** USD per hour for one vCPU */
  price: { securePerVcpu: number; serverlessPerVcpu?: number };
  availability?: Stock;
  [more: string]: unknown;
}

export interface Template { id: string; name: string; image?: string; serverless?: boolean; public?: boolean; category?: string; [more: string]: unknown }
export interface NetworkVolume { id: string; name: string; size: number; dataCenter: string; type?: 'STANDARD' | 'HIGH_PERFORMANCE'; [more: string]: unknown }
export interface CreateVolumeInput { name: string; size: number; dataCenter: string; type?: 'STANDARD' | 'HIGH_PERFORMANCE' }
export interface DataCenter { id: string; name: string; networkVolumePrice?: { standardPerGbMonth?: number; highPerformancePerGbMonth?: number }; [more: string]: unknown }
export interface Balance { balanceAmount: number; billingMode: 'PREPAID' | 'POSTPAID' }
export interface Limits { spendRate: { limit: number | null; current: number } }
export interface LogLine { source: string; line: string; ts?: string; id?: string }
export interface Spending { records: Array<{ podId: string; totalAmount: number; startTime?: string; endTime?: string; [more: string]: unknown }>; total: number }

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  status: number;
  ok: boolean;
  text(): Promise<string>;
  body?: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null;
}>;

export interface RunpodClientOptions {
  /** the key, asked for right before each call; null or empty = no key */
  key: () => Promise<string | null | undefined> | string | null | undefined;
  fetch?: FetchLike;
  base?: string;
  timeoutMs?: number;
  logReadMs?: number;
  /** one line per call (method, path, outcome); never holds the key */
  log?: (line: string) => void;
}

const SAID: Record<RunpodErrorCode, string> = {
  no_key: 'No RunPod key is stored yet. Connect RunPod first.',
  wrong_key: 'RunPod refused the key. It may be mistyped, expired or removed on RunPod; put in a new one.',
  not_allowed: 'The RunPod key works but is not allowed to do this. Make a key with read and write access on RunPod.',
  not_found: 'RunPod has no such thing.',
  invalid: 'RunPod refused what was asked.',
  rate_limited: 'RunPod says too many calls were made. Try again in a minute.',
  not_answering: 'RunPod is not answering right now. Try again in a minute.',
  failed: 'The RunPod call failed.',
};

/** Take every trace of the key (and anything that looks like a bearer token) out of a text. */
export function scrub(text: string, key?: string | null): string {
  let t = String(text ?? '');
  if (key && key.length >= 4) t = t.split(key).join('[key]');
  return t.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [key]').replace(/\brpa_[A-Za-z0-9]{8,}\b/g, '[key]');
}

export const fail = (code: RunpodErrorCode, message?: string, status?: number): RunpodError =>
  ({ ok: false, code, message: message || SAID[code], ...(status !== undefined ? { status } : {}) });

const codeOf = (status: number): RunpodErrorCode =>
  status === 401 ? 'wrong_key' : status === 403 ? 'not_allowed' : status === 404 ? 'not_found'
    : status === 429 ? 'rate_limited' : status >= 500 ? 'not_answering' : status >= 400 ? 'invalid' : 'failed';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const enc = encodeURIComponent;

export interface RunpodClient {
  listPods(): Promise<RunpodResult<Pod[]>>;
  getPod(id: string): Promise<RunpodResult<Pod>>;
  createPod(input: CreatePodInput): Promise<RunpodResult<Pod>>;
  updatePod(id: string, input: UpdatePodInput): Promise<RunpodResult<Pod>>;
  startPod(id: string): Promise<RunpodResult<Pod>>;
  stopPod(id: string): Promise<RunpodResult<Pod>>;
  restartPod(id: string): Promise<RunpodResult<Pod>>;
  deletePod(id: string): Promise<RunpodResult<{ id: string; deleted: true }>>;
  podLogs(id: string, o?: { tail?: number; source?: 'container' | 'system' }): Promise<RunpodResult<LogLine[]>>;
  gpuTypes(): Promise<RunpodResult<GpuType[]>>;
  cpuTypes(): Promise<RunpodResult<CpuType[]>>;
  dataCenter(id: string): Promise<RunpodResult<DataCenter>>;
  templates(): Promise<RunpodResult<Template[]>>;
  volumes(): Promise<RunpodResult<NetworkVolume[]>>;
  /** registry sign-ins kept on RunPod for private images: their id and name, never what is in them */
  registries(): Promise<RunpodResult<Registry[]>>;
  /** keep a registry sign-in on RunPod; RunPod answers its id and name and never gives the password back */
  createRegistry(input: { name: string; username: string; password: string }): Promise<RunpodResult<Registry>>;
  createVolume(input: CreateVolumeInput): Promise<RunpodResult<NetworkVolume>>;
  updateVolume(id: string, input: { name?: string; size?: number }): Promise<RunpodResult<NetworkVolume>>;
  deleteVolume(id: string): Promise<RunpodResult<{ id: string; deleted: true }>>;
  balance(): Promise<RunpodResult<Balance>>;
  limits(): Promise<RunpodResult<Limits>>;
  spending(o?: { bucketSize?: 'hour' | 'day' | 'week' | 'month'; lastN?: number; podId?: string }): Promise<RunpodResult<Spending>>;
}

export function createRunpodClient(opts: RunpodClientOptions): RunpodClient {
  const base = (opts.base ?? RUNPOD_API).replace(/\/+$/, '');
  const timeoutMs = opts.timeoutMs ?? CALL_TIMEOUT_MS;
  const logReadMs = opts.logReadMs ?? LOG_READ_MS;
  const doFetch: FetchLike | undefined = opts.fetch ?? ((globalThis as unknown as { fetch?: FetchLike }).fetch);

  type Raw = { ok: true; status: number; json: unknown; res: Awaited<ReturnType<FetchLike>> } | RunpodError;

  /** One HTTPS call. `stream`: the body is not read here (the log stream). */
  async function call(method: string, path: string, body?: unknown, stream = false): Promise<Raw> {
    let key: string | null | undefined;
    try { key = await opts.key(); } catch { key = null; }
    key = typeof key === 'string' ? key.trim() : '';
    const line = (outcome: string) => { try { opts.log?.(scrub(`runpod ${method} ${path.split('?')[0]} ${outcome}`, key)); } catch { /* a log that fails never stops a call */ } };
    if (!key) { line('no key'); return fail('no_key'); }
    if (!doFetch) { line('no network'); return fail('not_answering', 'This host cannot make network calls, so RunPod cannot be reached.'); }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await doFetch(`${base}${path}`, {
        method,
        headers: { Authorization: `Bearer ${key}`, Accept: stream ? 'text/event-stream' : 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: ctl.signal,
      });
      if (!res.ok) {
        let detail = '';
        try { const j = JSON.parse(await res.text()); if (isObj(j)) detail = [j.title, j.detail, ...(Array.isArray(j.errors) ? j.errors : [])].filter((x) => typeof x === 'string' && x).join(': '); } catch { /* no body */ }
        const code = codeOf(res.status);
        line(`${res.status} ${code}`);
        const said = code === 'invalid' || code === 'not_found' ? `${SAID[code]}${detail ? ` ${scrub(detail, key).slice(0, 300)}` : ''}` : SAID[code];
        return fail(code, said, res.status);
      }
      if (stream) { line(`${res.status} stream`); return { ok: true, status: res.status, json: null, res }; }
      const text = res.status === 204 ? '' : await res.text();
      let json: unknown = null;
      if (text) { try { json = JSON.parse(text); } catch { line(`${res.status} unreadable`); return fail('not_answering', 'RunPod answered with something that is not JSON.'); } }
      line(`${res.status} ok`);
      return { ok: true, status: res.status, json, res };
    } catch (e) {
      const late = (e as { name?: string })?.name === 'AbortError';
      line(late ? 'timed out' : 'network error');
      return fail('not_answering', late ? `RunPod did not answer within ${Math.round(timeoutMs / 1000)} seconds.` : SAID.not_answering);
    } finally {
      clearTimeout(timer);
      key = null;
    }
  }

  const one = async <T>(method: string, path: string, body?: unknown, pick?: (j: unknown) => unknown): Promise<RunpodResult<T>> => {
    const r = await call(method, path, body);
    if (!r.ok) return r;
    const data = pick ? pick(r.json) : r.json;
    if (!isObj(data)) return fail('not_answering', 'RunPod answered without what was asked for.');
    return { ok: true, data: data as T };
  };

  /** A list that may come in pages (`pagination.nextCursor`). */
  const list = async <T>(path: string, field: string): Promise<RunpodResult<T[]>> => {
    const out: T[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const sep = path.includes('?') ? '&' : '?';
      const r = await call('GET', cursor ? `${path}${sep}cursor=${enc(cursor)}` : path);
      if (!r.ok) return r;
      const j = r.json;
      const items = isObj(j) ? j[field] : null;
      if (!Array.isArray(items)) return fail('not_answering', 'RunPod answered without the list that was asked for.');
      out.push(...(items.filter(isObj) as T[]));
      const p = isObj(j) && isObj(j.pagination) ? j.pagination : null;
      cursor = p && p.hasNextPage && typeof p.nextCursor === 'string' && p.nextCursor ? p.nextCursor : null;
      if (!cursor) break;
    }
    return { ok: true, data: out };
  };

  const gone = async (path: string, id: string): Promise<RunpodResult<{ id: string; deleted: true }>> => {
    const r = await call('DELETE', path);
    return r.ok ? { ok: true, data: { id, deleted: true } } : r;
  };

  const need = (id: string): RunpodError | null => (typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id) ? null : fail('invalid', 'That is not a RunPod id.'));

  const action = async (id: string, act: 'start' | 'stop' | 'restart'): Promise<RunpodResult<Pod>> => {
    const bad = need(id); if (bad) return bad;
    const r = await call('POST', `/v2/pods/${enc(id)}/action`, { action: act });
    if (!r.ok) return r;
    // 204 answers no body: the pod is then read again
    if (isObj(r.json)) return { ok: true, data: r.json as Pod };
    return one<Pod>('GET', `/v2/pods/${enc(id)}`);
  };

  async function readLogs(id: string, o: { tail?: number; source?: 'container' | 'system' } = {}): Promise<RunpodResult<LogLine[]>> {
    const bad = need(id); if (bad) return bad;
    const tail = Math.max(0, Math.min(5000, Math.floor(o.tail ?? 200)));
    const q = `tail=${tail}${o.source ? `&source=${o.source}` : ''}`;
    const r = await call('GET', `/v2/pods/${enc(id)}/logs?${q}`, undefined, true);
    if (!r.ok) return r;
    let text = '';
    const reader = r.res.body?.getReader?.();
    if (reader) {
      const dec = new TextDecoder();
      const until = Date.now() + logReadMs;
      try {
        while (Date.now() < until) {
          const left = until - Date.now();
          const step = await Promise.race([reader.read(), new Promise<{ done: true }>((res) => setTimeout(() => res({ done: true }), Math.max(1, left)))]);
          if (step.done || !('value' in step) || !step.value) break;
          text += dec.decode(step.value, { stream: true });
        }
      } catch { /* a stream cut short keeps what came */ }
      try { await reader.cancel(); } catch { /* already closed */ }
    } else {
      try { text = await r.res.text(); } catch { text = ''; }
    }
    const lines: LogLine[] = [];
    for (const ev of text.split(/\r?\n\r?\n/)) {
      let evId: string | undefined; let data = '';
      for (const l of ev.split(/\r?\n/)) {
        if (l.startsWith('id:')) evId = l.slice(3).trim();
        else if (l.startsWith('data:')) data += l.slice(5).trim();
      }
      if (!data) continue;
      try {
        const j = JSON.parse(data);
        if (isObj(j) && typeof j.line === 'string') lines.push({ source: String(j.source ?? ''), line: j.line, ...(typeof j.ts === 'string' ? { ts: j.ts } : {}), ...(evId ? { id: evId } : {}) });
      } catch { lines.push({ source: '', line: data, ...(evId ? { id: evId } : {}) }); }
    }
    return { ok: true, data: lines };
  }

  return Object.freeze({
    listPods: () => list<Pod>('/v2/pods', 'pods'),
    getPod: (id: string) => need(id) ? Promise.resolve(need(id) as RunpodError) : one<Pod>('GET', `/v2/pods/${enc(id)}`),
    createPod: (input: CreatePodInput) => (isObj(input) && typeof input.name === 'string' && input.name.trim()
      ? one<Pod>('POST', '/v2/pods', input) : Promise.resolve(fail('invalid', 'A new pod needs a name.'))),
    updatePod: (id: string, input: UpdatePodInput) => need(id) ? Promise.resolve(need(id) as RunpodError)
      : isObj(input) && Object.keys(input).length ? one<Pod>('PATCH', `/v2/pods/${enc(id)}`, input) : Promise.resolve(fail('invalid', 'Nothing to change was given.')),
    startPod: (id: string) => action(id, 'start'),
    stopPod: (id: string) => action(id, 'stop'),
    restartPod: (id: string) => action(id, 'restart'),
    deletePod: (id: string) => need(id) ? Promise.resolve(need(id) as RunpodError) : gone(`/v2/pods/${enc(id)}`, id),
    podLogs: readLogs,
    gpuTypes: () => list<GpuType>('/v2/catalog/gpus?include=AVAILABILITY&product=POD', 'gpus'),
    cpuTypes: () => list<CpuType>('/v2/catalog/cpus?include=AVAILABILITY&product=POD', 'cpus'),
    dataCenter: (id: string) => (typeof id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(id) ? one<DataCenter>('GET', `/v2/catalog/datacenters/${enc(id)}`) : Promise.resolve(fail('invalid', 'That is not a RunPod data center.'))),
    templates: () => list<Template>('/v2/templates', 'templates'),
    volumes: () => list<NetworkVolume>('/v2/network-volumes', 'networkVolumes'),
    registries: () => list<Registry>('/v2/registries', 'registries'),
    createRegistry: (input: { name: string; username: string; password: string }) => (isObj(input) && [input.name, input.username, input.password].every((v) => typeof v === 'string' && v.trim())
      ? one<Registry>('POST', '/v2/registries', { name: input.name, username: input.username, password: input.password }) : Promise.resolve(fail('invalid', 'A registry sign-in needs a name, a user name and a password.'))),
    createVolume: (input: CreateVolumeInput) => (isObj(input) && input.name && input.dataCenter && Number.isInteger(input.size)
      ? one<NetworkVolume>('POST', '/v2/network-volumes', input) : Promise.resolve(fail('invalid', 'A new volume needs a name, a size in GB and a data center.'))),
    updateVolume: (id: string, input: { name?: string; size?: number }) => need(id) ? Promise.resolve(need(id) as RunpodError)
      : isObj(input) && Object.keys(input).length ? one<NetworkVolume>('PATCH', `/v2/network-volumes/${enc(id)}`, input) : Promise.resolve(fail('invalid', 'Nothing to change was given.')),
    deleteVolume: (id: string) => need(id) ? Promise.resolve(need(id) as RunpodError) : gone(`/v2/network-volumes/${enc(id)}`, id),
    balance: () => one<Balance>('GET', '/v2/billing/balance'),
    limits: () => one<Limits>('GET', '/v2/account/limits'),
    spending: async (o: { bucketSize?: 'hour' | 'day' | 'week' | 'month'; lastN?: number; podId?: string } = {}): Promise<RunpodResult<Spending>> => {
      const q = [`bucketSize=${o.bucketSize ?? 'day'}`, `lastN=${Math.max(1, Math.min(366, Math.floor(o.lastN ?? 30)))}`, ...(o.podId && !need(o.podId) ? [`podId=${enc(o.podId)}`] : [])].join('&');
      const r = await call('GET', `/v2/billing/pods?${q}`);
      if (!r.ok) return r;
      const j = r.json;
      const records = isObj(j) && Array.isArray(j.records) ? (j.records.filter(isObj) as Spending['records']) : null;
      if (!records) return fail('not_answering', 'RunPod answered without the spending records.');
      const totals = isObj(j) && isObj(j.metadata) && isObj(j.metadata.totals) ? j.metadata.totals : null;
      const total = totals && typeof totals.totalAmount === 'number' ? totals.totalAmount : records.reduce((s, x) => s + (Number(x.totalAmount) || 0), 0);
      return { ok: true, data: { records, total } };
    },
  });
}
