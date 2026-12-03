// HTTP client for the Android Builder server. The CLI and the MCP server are
// both thin layers over this file, and this file knows only two things about
// the server: the action registry and project CRUD.
//
//   GET  /api/actions            → [{ id, title, description, category, params, destructive, ... }]
//   GET  /api/actions/:id        → one of the above
//   POST /api/actions/:id        { params?, projectId? } → { ok, id, result }
//   GET|POST /api/projects, GET|PATCH|PUT|DELETE /api/projects/:id, POST /api/projects/:id/duplicate
//
// No dependencies beyond Node 18+ (global fetch).

export const DEFAULT_URL = 'http://127.0.0.1:4780';
export const DEFAULT_TIMEOUT_MS = 120_000;

/** Anything that goes wrong talking to the server. `code` is machine-readable. */
export class BuilderError extends Error {
  /**
   * @param {string} code e.g. 'unknown_action', 'invalid_params', 'unreachable', 'timeout'
   * @param {string} message safe to show
   * @param {{ status?: number, details?: object }} [extra]
   */
  constructor(code, message, { status, details } = {}) {
    super(message);
    this.name = 'BuilderError';
    this.code = code;
    this.status = status;
    this.details = details;
  }

  toJSON() {
    return { code: this.code, message: this.message, ...(this.status ? { status: this.status } : {}), ...(this.details || {}) };
  }
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Normalise the server address: no trailing slash, no trailing `/api`, http(s) only. */
export function normalizeBaseUrl(input) {
  const text = String(input ?? '').trim() || DEFAULT_URL;
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    throw new BuilderError('invalid_url', `"${text}" is not a valid server address`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new BuilderError('invalid_url', 'The server address must start with http:// or https://');
  if (url.username || url.password) throw new BuilderError('invalid_url', 'Do not put credentials in the server address; use a token');
  const path = url.pathname.replace(/\/+$/, '').replace(/\/api$/, '');
  return `${url.origin}${path}`;
}

/** Params may be declared as an array or as `{ name: spec }`; always hand back the array form. */
export function normalizeParamSpecs(params) {
  const list = Array.isArray(params)
    ? params
    : isPlainObject(params)
      ? Object.entries(params).map(([name, spec]) => (typeof spec === 'string' ? { name, type: spec } : { ...spec, name }))
      : [];
  return list
    .filter((p) => isPlainObject(p) && typeof p.name === 'string' && p.name)
    .map((p) => ({
      name: p.name,
      type: typeof p.type === 'string' ? p.type : 'string',
      required: p.required === true,
      enum: Array.isArray(p.enum) && p.enum.length > 0 ? [...p.enum] : undefined,
      default: p.default,
      description: typeof p.description === 'string' ? p.description : '',
    }));
}

/** Fill in the optional fields of an action description so callers never branch on them. */
export function normalizeAction(raw) {
  if (!isPlainObject(raw) || typeof raw.id !== 'string' || !raw.id) return null;
  return {
    id: raw.id,
    title: typeof raw.title === 'string' && raw.title ? raw.title : raw.id,
    description: typeof raw.description === 'string' ? raw.description : '',
    category: typeof raw.category === 'string' && raw.category ? raw.category : raw.id.split(/[._-]/)[0],
    params: normalizeParamSpecs(raw.params),
    voice: Array.isArray(raw.voice) ? raw.voice.filter((v) => typeof v === 'string') : [],
    destructive: raw.destructive === true,
    plugin: typeof raw.plugin === 'string' ? raw.plugin : 'core',
  };
}

/**
 * @param {object} [options]
 * @param {string} [options.url] server address (default http://127.0.0.1:4780)
 * @param {string} [options.token] API token, sent as `Authorization: Bearer`
 * @param {typeof fetch} [options.fetch]
 * @param {number} [options.timeoutMs] per request; 0 = no limit
 * @param {string} [options.userAgent]
 */
export function createClient({ url, token, fetch: fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS, userAgent = 'axf-android' } = {}) {
  const baseUrl = normalizeBaseUrl(url);
  if (typeof fetchImpl !== 'function') throw new BuilderError('no_fetch', 'This Node version has no fetch; use Node 18 or newer');
  if (token !== undefined && token !== null && /[\r\n]/.test(String(token))) throw new BuilderError('invalid_token', 'The token contains a line break');

  async function request(method, path, { body, query, headers = {} } = {}) {
    const target = new URL(`${baseUrl}${path}`);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') target.searchParams.set(k, String(v));
    const init = { method, headers: { accept: 'application/json', 'user-agent': userAgent, ...headers }, redirect: 'error' };
    if (token) init.headers.authorization = `Bearer ${token}`;
    if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const controller = timeoutMs > 0 ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    if (controller) init.signal = controller.signal;

    let response;
    let text;
    try {
      response = await fetchImpl(target, init);
      text = await response.text();
    } catch (e) {
      if (controller?.signal.aborted) throw new BuilderError('timeout', `The server at ${baseUrl} did not answer within ${Math.round(timeoutMs / 1000)}s`);
      const reason = e?.cause?.code || e?.cause?.message || e?.message || 'network error';
      throw new BuilderError('unreachable', `Cannot reach the Android Builder server at ${baseUrl} (${reason})`);
    } finally {
      if (timer) clearTimeout(timer);
    }

    let data;
    if (text !== '') {
      try {
        data = JSON.parse(text);
      } catch {
        if (response.ok) throw new BuilderError('bad_response', `The server at ${baseUrl} did not answer with JSON; is this the Android Builder?`, { status: response.status });
      }
    }
    if (!response.ok) {
      const err = isPlainObject(data) && isPlainObject(data.error) ? data.error : {};
      const { code, message, ...details } = err;
      throw new BuilderError(
        typeof code === 'string' ? code : `http_${response.status}`,
        typeof message === 'string' && message ? message : `The server answered ${response.status}`,
        { status: response.status, details: Object.keys(details).length ? details : undefined },
      );
    }
    return { data, etag: response.headers.get('etag') || undefined, status: response.status };
  }

  const json = async (...args) => (await request(...args)).data;
  const projectPath = (id) => {
    if (typeof id !== 'string' || id.trim() === '') throw new BuilderError('invalid_params', 'A project id is needed');
    return `/api/projects/${encodeURIComponent(id)}`;
  };
  const ifMatch = (rev) => (rev === undefined || rev === null ? {} : { 'if-match': `"${rev}"` });

  return {
    baseUrl,
    request,

    /** Every action the server can run, normalised. */
    async listActions({ category, plugin } = {}) {
      const data = await json('GET', '/api/actions', { query: { category, plugin } });
      const list = Array.isArray(data) ? data : Array.isArray(data?.actions) ? data.actions : null;
      if (!list) throw new BuilderError('bad_response', 'The server did not return a list of actions');
      return list.map(normalizeAction).filter(Boolean);
    },

    async getAction(id) {
      const action = normalizeAction(await json('GET', `/api/actions/${encodeURIComponent(id)}`));
      if (!action) throw new BuilderError('bad_response', `The server did not describe action "${id}"`);
      return action;
    },

    /** Run an action. Resolves the action's result (the `result` field of the server's answer). */
    async runAction(id, params, { projectId } = {}) {
      const body = {};
      if (params !== undefined && params !== null) body.params = params;
      if (projectId) body.projectId = projectId;
      const data = await json('POST', `/api/actions/${encodeURIComponent(id)}`, { body });
      return isPlainObject(data) && 'result' in data ? data.result : data ?? null;
    },

    projects: {
      /** → { projects: [summary], unreadable: [] } */
      async list() {
        const data = await json('GET', '/api/projects');
        if (Array.isArray(data)) return { projects: data, unreadable: [] };
        return { projects: Array.isArray(data?.projects) ? data.projects : [], unreadable: Array.isArray(data?.unreadable) ? data.unreadable : [] };
      },
      /** → { project, rev, ... } */
      create: (init) => json('POST', '/api/projects', { body: init ?? {} }),
      get: (id) => json('GET', projectPath(id)),
      patch: (id, patch, { rev } = {}) => json('PATCH', projectPath(id), { body: patch, headers: ifMatch(rev) }),
      replace: (id, project, { rev } = {}) => json('PUT', projectPath(id), { body: project, headers: ifMatch(rev) }),
      remove: (id) => json('DELETE', projectPath(id)),
      duplicate: (id, options = {}) => json('POST', `${projectPath(id)}/duplicate`, { body: options }),
    },
  };
}

/**
 * Find the action that performs a project-level verb (generate, build, ...)
 * without hard-coding its id: the registry is searched for the usual spellings
 * first and then for any action whose id ends in the verb. More than one
 * candidate is an error that names them, never a guess.
 */
export function resolveVerbAction(actions, verb, { override } = {}) {
  if (override) {
    const exact = actions.find((a) => a.id === override);
    if (!exact) throw new BuilderError('unknown_action', `There is no action "${override}"`);
    return exact;
  }
  const preferred = [`projects.${verb}`, `project.${verb}`, verb, `${verb}.run`, `${verb}.start`, `${verb}.project`, `${verb}.apk`];
  for (const id of preferred) {
    const hit = actions.find((a) => a.id === id);
    if (hit) return hit;
  }
  const segments = (id) => id.split(/[._-]/);
  const tail = actions.filter((a) => segments(a.id).at(-1).toLowerCase() === verb);
  const pool = tail.length ? tail : actions.filter((a) => segments(a.id)[0].toLowerCase() === verb);
  if (pool.length === 1) return pool[0];
  if (pool.length > 1) {
    throw new BuilderError('ambiguous_action', `More than one action could ${verb} a project: ${pool.map((a) => a.id).join(', ')}. Pick one with --action <id>`, {
      details: { candidates: pool.map((a) => a.id) },
    });
  }
  throw new BuilderError('unknown_action', `This server has no action to ${verb} a project. See what it offers with "axf-android actions"`);
}
