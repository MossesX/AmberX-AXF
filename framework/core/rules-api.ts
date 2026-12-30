/**
 * rules-api@1: the one door to the rules store (rules-store@1), served through axHub.
 *
 * Every reader asks here and nowhere else: the console, the pipeline and deploy/claude-headless.sh, the splitter,
 * the sandbox and merge gates, CI. Each asks for its own slice, by owner and by what it applies to, and gets the list
 * with its version. Nothing on the VPS or in CI reads the table or holds a database password: the host on axHub's
 * side holds the database, makes the store (`createRulesStore`) and mounts `createRulesApi(...).handle` on a route
 * (`RULES_API_PATH`). The Node readers use `rulesThroughDoor` in framework-rules.mjs; TypeScript ones `createRulesClient`.
 *
 *   GET    /                    ?owner=&kind=&appliesTo=&state=   a slice: { frame, source, version, rules }
 *                               &version=<the one you hold>        → { frame, source, version, same: true } when nothing changed
 *   GET    /differences         where Brett's row differs from the shipped default
 *   GET    /<id>                one row
 *   POST   /                    add a rule or gate                                  (Brett)
 *   PATCH  /<id>                change fields                                       (Brett; its owner where he allowed)
 *   DELETE /<id>                remove                                              (Brett)
 *   POST   /<id>/move           { to }       its place in its owner's list          (Brett)
 *   POST   /<id>/allow          { fields }   what its owner may change by itself    (Brett)
 *   POST   /<id>/reset          { fields? }  back to the default                    (Brett)
 *   POST   /<id>/restore        bring a removed default back                        (Brett)
 *   POST   /register            { owner, rules }   an owner's own rules and gates   (that owner, through the plugin contract)
 *   POST   /unregister          { owner }          they all go                      (that owner)
 *   POST   /seed                bring the shipped defaults in                       (Brett, or the host at start)
 *   POST   /bring-over          { rules, from }    the old table, read once         (Brett)
 *
 * Who asks is the host's to say (`caller`): it reads the hub session or token and hands in `{ name, person }` for
 * Brett's own signed-in session, `{ name, owner }` for an owner's code, or null for a reader. Reading needs no
 * caller; every change needs one, and the store refuses what that caller may not do. A change is never a command a
 * session can run for Brett: the host marks `person` only for his own session.
 *
 * When the database cannot be reached a read still answers: the shipped defaults, `source: 'defaults'`. A change
 * answers 503 and changes nothing. `handleFrameworkRules` (below) is the route axHub serves at GET /framework/rules:
 * it answers only what the store holds, and 503 (never the shipped defaults) when the store does not answer.
 *
 * Pure: no DOM, no React, no Node; `fetch` is handed in.
 */
import { RULES_FRAME, RulesError, defaultSlice, type RuleRow, type RulesBy, type RulesCode, type RulesQuery, type RulesSlice, type RulesStore } from './rules-store';

export const RULES_API_FRAME = 'rules-api@1';
/** Where axHub serves the door. */
export const RULES_API_PATH = '/framework/rules';
export const RULES_API_STATUS: Readonly<Record<RulesCode | 'no_caller' | 'no_route', number>> = Object.freeze({ invalid: 400, no_caller: 401, refused: 403, not_found: 404, no_route: 404, not_available: 503 });

export interface RulesRequest {
  method: string;
  /** the path under the mount: '/', '/differences', '/<id>', '/<id>/move' */
  path: string;
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
  /** who asks, as the host worked it out; null or absent = a reader */
  caller?: RulesBy | null;
}
export interface RulesResponse { status: number; body: Record<string, unknown> }
export interface RulesApi { readonly frame: typeof RULES_API_FRAME; handle(req: RulesRequest): Promise<RulesResponse> }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v.join(',') : v ?? '');

export function createRulesApi(o: { store: RulesStore }): RulesApi {
  const { store } = o;
  const ok = (body: Record<string, unknown>): RulesResponse => ({ status: 200, body: { ok: true, ...body } });
  const no = (code: keyof typeof RULES_API_STATUS, error: string): RulesResponse => ({ status: RULES_API_STATUS[code], body: { ok: false, code, error } });

  async function route(req: RulesRequest): Promise<RulesResponse> {
    const method = String(req.method || 'GET').toUpperCase();
    const parts = String(req.path || '/').split('?')[0]!.split('/').filter(Boolean);
    const [a, b] = parts;
    const body = isObj(req.body) ? req.body : {};
    const q = req.query ?? {};

    if (method === 'GET') {
      if (!a) {
        const s = await store.slice({ owner: one(q.owner), kind: one(q.kind), appliesTo: one(q.appliesTo), state: one(q.state) });
        if (one(q.version) && one(q.version) === s.version) return ok({ frame: s.frame, source: s.source, version: s.version, same: true });
        return ok({ ...s });
      }
      if (a === 'differences' && !b) return ok({ differences: await store.differences() });
      if (!b) {
        const rule = await store.get(a);
        return rule ? ok({ rule }) : no('not_found', `there is no rule "${a}"`);
      }
      return no('no_route', 'the rules door has no such path');
    }

    const by = req.caller;
    if (!by || (by.person !== true && !by.owner)) return no('no_caller', 'a change says who makes it: Brett signed in on axHub, or an owner');

    if (method === 'POST' && !a) return ok({ rule: await store.add(by, body as never) });
    if (method === 'POST' && !b) {
      if (a === 'register') return ok(await store.register(by, String(body.owner ?? by.owner ?? ''), (body.rules ?? []) as never));
      if (a === 'unregister') return ok({ removed: await store.unregister(by, String(body.owner ?? by.owner ?? '')) });
      if (a === 'seed') { if (by.person !== true) return no('refused', 'only Brett brings the defaults in'); return ok(await store.seed()); }
      if (a === 'bring-over') return ok({ ...(await store.bringOver(by, (body.rules ?? []) as never, String(body.from ?? ''))) });
      return no('no_route', 'the rules door has no such path');
    }
    if (method === 'POST' && a && b && parts.length === 2) {
      if (b === 'move') return ok({ rules: await store.move(by, a, Number(body.to)) });
      if (b === 'allow') return ok({ rule: await store.allow(by, a, (body.fields ?? []) as string[]) });
      if (b === 'reset') return ok({ rule: await store.reset(by, a, body.fields as string[] | undefined) });
      if (b === 'restore') return ok({ rule: await store.restore(by, a) });
      return no('no_route', 'the rules door has no such path');
    }
    if (method === 'PATCH' && a && !b) return ok({ rule: await store.change(by, a, body) });
    if (method === 'DELETE' && a && !b) { await store.remove(by, a); return ok({ removed: a }); }
    return no('no_route', 'the rules door has no such path');
  }

  return Object.freeze({
    frame: RULES_API_FRAME,
    async handle(req: RulesRequest): Promise<RulesResponse> {
      try { return await route(req); } catch (e) {
        if (e instanceof RulesError) return no(e.code, e.message);
        return no('not_available', `the rules store did not answer: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  });
}

/* ================================================================== GET /framework/rules, store only */

/** A request as the back end's server hands it in (the same form as `HostRequest` in apps/devconsole/server/host.ts). */
export interface FrameworkRulesRequest {
  method: string;
  /** the full path with its query: '/framework/rules?owner=pipeline&kind=gate' */
  url: string;
  headers?: Record<string, string | undefined>;
}
/** The answer, in the same form as `HostResponse`: status, headers, a JSON text. */
export interface FrameworkRulesResponse { status: number; headers: Record<string, string>; body: string }

/**
 * The one handler for GET /framework/rules (`RULES_API_PATH`): the rules in force, read from the real rules store
 * (rules-store@1, Postgres database amberx through amberx-db@1) and from nowhere else.
 *
 * How to mount it (a later step does this in the back end's server, apps/devconsole/server/main.ts), next to the
 * other routes, before `host.handle`, with the `rules` store main.ts already makes (`createRulesStore`):
 *
 *   const path = (request.url.split('?')[0] ?? '').replace(/\/+$/, '');
 *   if (path === RULES_API_PATH) return handleFrameworkRules(request, { store: rules });   // request: HostRequest
 *
 * and send its `{ status, headers, body }` the way main.ts sends a host answer (`res.writeHead(r.status, r.headers);
 * res.end(r.body)`). axHub serves it at https://axhub.amberxai.com/framework/rules.
 *
 * The answer has the shape every reader already reads (framework-rules.mjs `rulesThroughDoor`, `createRulesClient`):
 *   200 { ok: true, frame: 'rules-store@1', source: 'store', version, rules }        ?owner=&kind=&appliesTo=&state=
 *   200 { ok: true, frame, source: 'store', version, same: true }                    &version=<the one held>, unchanged
 *   503 { ok: false, code: 'not_available', error }   the store cannot be reached or holds nothing yet
 *   405 for any method but GET / HEAD, 404 for any other path.
 * It never answers the rules the framework ships as if they were the store's: when the store does not answer, the
 * status says so and no rules are sent, and each reader decides for itself to fall back (and says it did).
 */
export async function handleFrameworkRules(req: FrameworkRulesRequest, o: { store: RulesStore }): Promise<FrameworkRulesResponse> {
  const answer = (status: number, body: Record<string, unknown>, extra: Record<string, string> = {}): FrameworkRulesResponse =>
    ({ status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra }, body: JSON.stringify(body) });
  const url = String(req.url || '/');
  const at = url.indexOf('?');
  const path = (at < 0 ? url : url.slice(0, at)).replace(/\/+$/, '') || '/';
  if (path !== RULES_API_PATH) return answer(404, { ok: false, code: 'no_route', error: `this handler only answers ${RULES_API_PATH}` });
  const method = String(req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return answer(405, { ok: false, code: 'no_route', error: `${RULES_API_PATH} is read here with GET; changes go through the rules door's other routes` }, { allow: 'GET, HEAD' });

  const q = new URLSearchParams(at < 0 ? '' : url.slice(at + 1));
  const read = (k: string) => q.getAll(k).filter(Boolean).join(',');
  let slice: RulesSlice;
  try {
    slice = await o.store.slice({ owner: read('owner'), kind: read('kind'), appliesTo: read('appliesTo'), state: read('state') });
  } catch (e) {
    return answer(503, { ok: false, code: 'not_available', error: `The rules store could not be reached: ${e instanceof Error ? e.message : String(e)}. Try again in a moment.` });
  }
  if (slice.source !== 'store') {
    return answer(503, { ok: false, code: 'not_available', error: `The rules store did not answer (${slice.reason || 'no reason given'}), so no rules are sent. Try again in a moment.` });
  }
  const held = read('version');
  if (held && held === slice.version) return answer(200, { ok: true, frame: slice.frame, source: slice.source, version: slice.version, same: true });
  return answer(200, { ok: true, frame: slice.frame, source: slice.source, version: slice.version, rules: slice.rules });
}

/* ================================================================== the client */

type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: unknown }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface RulesClient {
  /** this reader's slice; the shipped defaults when the door cannot be reached (never throws, never no rules) */
  slice(q?: RulesQuery): Promise<RulesSlice>;
  /** the same, but `null` when the version it holds is still the one in force */
  changed(q: RulesQuery, version: string): Promise<RulesSlice | null>;
  /** any other call of the door; throws RulesError with the door's code */
  call(method: string, path: string, body?: unknown): Promise<Record<string, unknown>>;
}

/**
 * A reader's (or the Rules screen's) way to the door. `url` is where axHub serves it; `headers` carry the hub
 * session or token the host already has (never a database password); `defaults` are the shipped rows
 * (`rulesDefaults(doc)`), in force when the door does not answer.
 */
export function createRulesClient(o: { url: string; fetch: FetchLike; defaults: readonly RuleRow[]; headers?: () => Record<string, string> }): RulesClient {
  const base = String(o.url || '').replace(/\/+$/, '');
  const head = () => ({ accept: 'application/json', ...(o.headers ? o.headers() : {}) });
  const qs = (q: RulesQuery, version = ''): string => {
    const parts: string[] = [];
    for (const k of ['owner', 'kind', 'appliesTo', 'state'] as const) {
      const v = q[k]; const text = Array.isArray(v) ? v.join(',') : v ?? '';
      if (text) parts.push(`${k}=${encodeURIComponent(text)}`);
    }
    if (version) parts.push(`version=${encodeURIComponent(version)}`);
    return parts.length ? `?${parts.join('&')}` : '';
  };
  async function read(q: RulesQuery, version: string): Promise<RulesSlice | 'same'> {
    if (!base) return defaultSlice(o.defaults, q, 'no door was named');
    try {
      const res = await o.fetch(`${base}${qs(q, version)}`, { headers: head() });
      if (!res.ok) return defaultSlice(o.defaults, q, `the door answered ${res.status}`);
      const b = await res.json();
      if (!isObj(b) || b.frame !== RULES_FRAME || typeof b.version !== 'string') return defaultSlice(o.defaults, q, 'the door answered something that is not a slice');
      if (b.source !== 'store') return defaultSlice(o.defaults, q, typeof b.reason === 'string' ? b.reason : 'the store could not be reached');
      if (b.same === true) return 'same';
      if (!Array.isArray(b.rules)) return defaultSlice(o.defaults, q, 'the door answered something that is not a slice');
      return { frame: RULES_FRAME, source: 'store', version: b.version, rules: b.rules as RuleRow[] };
    } catch (e) {
      return defaultSlice(o.defaults, q, `the door could not be reached (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  return Object.freeze({
    async slice(q: RulesQuery = {}) { return (await read(q, '')) as RulesSlice; },
    async changed(q: RulesQuery, version: string) {
      const r = await read(q, version);
      return r === 'same' || r.version === version ? null : r;
    },
    async call(method: string, path: string, body?: unknown) {
      let res: Awaited<ReturnType<FetchLike>>;
      try {
        res = await o.fetch(`${base}${path.startsWith('/') ? path : `/${path}`}`, { method, headers: { ...head(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      } catch (e) { throw new RulesError('not_available', `the rules door could not be reached: ${e instanceof Error ? e.message : String(e)}`); }
      const b = await res.json().catch(() => null);
      if (!res.ok || !isObj(b) || b.ok !== true) {
        const code = isObj(b) && typeof b.code === 'string' ? b.code : '';
        throw new RulesError((['invalid', 'refused', 'not_found', 'not_available'] as const).find((c) => c === code) ?? (res.status === 401 || res.status === 403 ? 'refused' : 'not_available'),
          isObj(b) && typeof b.error === 'string' ? b.error : `the rules door answered ${res.status}`);
      }
      return b;
    },
  });
}
