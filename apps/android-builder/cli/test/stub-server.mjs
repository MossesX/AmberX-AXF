// A stand-in for the Android Builder server, for CLI and MCP tests. It speaks
// the same contract (action registry, project CRUD, error bodies, bearer
// tokens) and records every request so tests can assert on what was sent.

import { createServer } from 'node:http';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

class StubError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
const fail = (status, code, message, extra) => {
  throw new StubError(status, code, message, extra);
};

const typeOk = (type, v) =>
  type === 'any'
  || (type === 'string' && typeof v === 'string')
  || (type === 'number' && typeof v === 'number')
  || (type === 'integer' && Number.isInteger(v))
  || (type === 'boolean' && typeof v === 'boolean')
  || (type === 'object' && isPlainObject(v))
  || (type === 'array' && Array.isArray(v));

function mergePatch(target, patch) {
  if (!isPlainObject(patch)) return patch;
  const out = isPlainObject(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = mergePatch(out[k], v);
  }
  return out;
}

const slug = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';

/** The actions a real server would get from its core and its plugins. */
function defaultActions(state) {
  const projectId = { name: 'projectId', type: 'string', required: true, description: 'Project id' };
  const need = (id) => state.projects.get(id) ?? fail(404, 'not_found', `There is no project "${id}"`);
  const save = (id, patch) => {
    const entry = need(id);
    entry.project = mergePatch(entry.project, patch);
    entry.rev += 1;
    return { project: entry.project, rev: entry.rev };
  };
  return [
    { id: 'projects.list', title: 'List projects', category: 'projects', voice: ['list my projects'], run: () => state.list() },
    {
      id: 'projects.create',
      title: 'New project',
      category: 'projects',
      params: [
        { name: 'name', type: 'string', required: true, description: 'App name' },
        { name: 'boilerplate', type: 'string', description: 'Boilerplate id' },
        { name: 'themeMode', type: 'string', enum: ['full-changer', 'light-dark'], description: 'Theme changer' },
        { name: 'features', type: 'array', description: 'Features to start with' },
      ],
      voice: ['make me an Android app'],
      run: (params) => state.create(params),
    },
    { id: 'projects.get', title: 'Open project', category: 'projects', params: [projectId], run: (p) => state.get(p.projectId) },
    { id: 'projects.delete', title: 'Delete project', category: 'projects', destructive: true, params: [projectId], run: (p) => state.remove(p.projectId) },
    {
      id: 'wizard.setBoilerplate',
      title: 'Pick a boilerplate',
      description: 'Choose the starting point of the app.',
      category: 'wizard',
      plugin: 'wizard',
      params: [projectId, { name: 'boilerplate', type: 'string', required: true, enum: ['basic', 'tabbed', 'drawer', 'chat', 'map', 'media', 'dashboard'], description: 'Boilerplate id' }],
      voice: ['use the {boilerplate} boilerplate'],
      run: (p) => save(p.projectId, { boilerplate: p.boilerplate }),
    },
    {
      id: 'features.add',
      title: 'Add a feature',
      category: 'features',
      plugin: 'wizard',
      params: [projectId, { name: 'feature', type: 'string', required: true }, { name: 'config', type: 'object', default: {}, description: 'Feature settings' }],
      run: (p) => {
        const entry = need(p.projectId);
        return save(p.projectId, { features: [...(entry.project.features || []), { id: p.feature, config: p.config }] });
      },
    },
    {
      id: 'shell.nav.set',
      title: 'Set navigation',
      category: 'shell',
      plugin: 'shell',
      params: { kind: { type: 'string', enum: ['bottom-bar', 'drawer', 'rail', 'tabs', 'none'], required: true }, labels: { type: 'boolean', default: true }, maxItems: 'integer' },
      // No projectId param: this one works on the project named in the request context.
      run: (p, ctx) => save(ctx.projectId ?? fail(400, 'invalid_params', 'This action needs a project', { param: 'projectId' }), { shell: { nav: p } }),
    },
    {
      id: 'roll.all',
      title: 'Roll everything',
      category: 'roll',
      plugin: 'roll',
      params: [projectId, { name: 'seed', type: 'integer' }, { name: 'locks', type: 'array', description: 'Parts to keep' }, { name: 'wildness', type: 'number', default: 0.5 }],
      voice: ['roll it', 'surprise me'],
      run: (p) => ({ rolled: ['theme.colors', 'theme.font', 'shell.nav'].filter((part) => !(p.locks || []).includes(part)), seed: p.seed ?? 1, wildness: p.wildness }),
    },
    {
      id: 'editor.writeFile',
      title: 'Save a file',
      category: 'editor',
      plugin: 'editor',
      params: [projectId, { name: 'path', type: 'string', required: true }, { name: 'content', type: 'string', required: true }],
      run: (p) => ({ path: p.path, bytes: Buffer.byteLength(p.content), override: true }),
    },
    {
      id: 'ai.edit.preview',
      title: 'Preview an AI edit',
      category: 'ai',
      plugin: 'ai',
      params: [projectId, { name: 'prompt', type: 'string', required: true }, { name: 'options', type: 'any' }],
      run: (p) => ({ changeSet: { id: 'cs-1', prompt: p.prompt, files: 2, options: p.options ?? null } }),
    },
    { id: 'projects.generate', title: 'Generate the Android project', category: 'projects', plugin: 'generator', params: [projectId, { name: 'clean', type: 'boolean', default: false }], run: (p) => ({ projectId: need(p.projectId).project.id, files: 42, clean: p.clean }) },
    { id: 'build.apk', title: 'Build the APK', category: 'build', plugin: 'build', params: [projectId, { name: 'variant', type: 'string', enum: ['debug', 'release'], default: 'debug' }], run: (p) => ({ projectId: need(p.projectId).project.id, variant: p.variant, apk: `/api/plugins/build/${p.projectId}/app-${p.variant}.apk` }) },
    { id: 'app.about', title: 'About', category: 'app', run: () => 'Android Builder stub' },
    { id: 'app.crash', title: 'Crash', category: 'app', run: () => { throw new Error('boom'); } },
  ];
}

/**
 * @param {object} [options]
 * @param {Record<string,string>} [options.tokens] token → user; when given, every request needs one
 * @param {Array<object>} [options.actions] replace the default actions
 * @returns {Promise<{ url: string, requests: Array<object>, state: object, addAction(a: object): void, removeAction(id: string): void, close(): Promise<void> }>}
 */
export async function startStubServer({ tokens, actions: customActions } = {}) {
  const requests = [];
  let nextId = 1;
  const state = {
    projects: new Map(),
    list() {
      return {
        projects: [...state.projects.values()].map(({ project: p, rev, updatedAt }) => ({
          id: p.id, name: p.name, packageName: p.packageName, boilerplate: p.boilerplate ?? null, template: p.template ?? null,
          featureCount: (p.features || []).length, rev, createdAt: updatedAt, updatedAt,
        })),
        unreadable: [],
      };
    },
    create(init = {}) {
      const doc = init.doc ?? {};
      const name = init.name ?? doc.name;
      if (typeof name !== 'string' || !name.trim()) fail(422, 'invalid_project', 'The project is not valid', { errors: [{ path: '/name', message: 'is required' }] });
      const id = init.id ?? doc.id ?? `${slug(name)}-${nextId++}`;
      if (state.projects.has(id)) fail(409, 'conflict', `Project "${id}" already exists`);
      const project = {
        ...doc, id, name: name.trim(), packageName: init.packageName ?? doc.packageName ?? `com.example.${slug(name).replace(/-/g, '')}`,
        boilerplate: init.boilerplate ?? doc.boilerplate ?? 'basic', template: init.template ?? doc.template ?? null,
        themeMode: init.themeMode ?? doc.themeMode ?? 'light-dark', features: init.features ?? doc.features ?? [],
      };
      const entry = { project, rev: 1, updatedAt: '2026-12-03T10:00:00.000Z' };
      state.projects.set(id, entry);
      return { project, rev: 1 };
    },
    get(id) {
      const entry = state.projects.get(id) ?? fail(404, 'not_found', `There is no project "${id}"`);
      return { project: entry.project, rev: entry.rev, createdAt: entry.updatedAt, updatedAt: entry.updatedAt };
    },
    remove(id) {
      if (!state.projects.delete(id)) fail(404, 'not_found', `There is no project "${id}"`);
      return { id, deleted: true };
    },
  };

  const actions = new Map();
  const addAction = (def) => {
    const params = Array.isArray(def.params)
      ? def.params
      : Object.entries(def.params || {}).map(([name, spec]) => (typeof spec === 'string' ? { name, type: spec } : { ...spec, name }));
    actions.set(def.id, { description: '', voice: [], destructive: false, plugin: 'core', category: def.id.split('.')[0], ...def, params: params.map((p) => ({ type: 'string', required: false, description: '', ...p })) });
  };
  for (const def of customActions ?? defaultActions(state)) addAction(def);
  const describe = ({ run: _run, ...rest }) => rest;

  function resolveParams(action, raw) {
    if (!(raw === undefined || raw === null || isPlainObject(raw))) fail(400, 'invalid_params', `Action "${action.id}": params must be an object`);
    const input = raw || {};
    for (const key of Object.keys(input)) if (!action.params.some((p) => p.name === key)) fail(400, 'invalid_params', `Action "${action.id}" has no param "${key}"`, { param: key });
    const out = {};
    for (const spec of action.params) {
      const value = input[spec.name];
      if (value === undefined || value === null || value === '') {
        if (spec.default !== undefined) out[spec.name] = structuredClone(spec.default);
        else if (spec.required) fail(400, 'invalid_params', `Action "${action.id}" needs param "${spec.name}"`, { param: spec.name });
        continue;
      }
      if (!typeOk(spec.type, value)) fail(400, 'invalid_params', `Action "${action.id}": param "${spec.name}" must be a ${spec.type}`, { param: spec.name });
      if (spec.enum && !spec.enum.includes(value)) fail(400, 'invalid_params', `Action "${action.id}": param "${spec.name}" must be one of ${spec.enum.join(', ')}`, { param: spec.name });
      out[spec.name] = value;
    }
    return out;
  }

  async function route(method, path, query, body, headers) {
    let m;
    if (path === '/api/actions' && method === 'GET') {
      return { body: [...actions.values()].filter((a) => (!query.get('category') || a.category === query.get('category')) && (!query.get('plugin') || a.plugin === query.get('plugin'))).map(describe) };
    }
    if ((m = /^\/api\/actions\/([^/]+)$/.exec(path))) {
      const id = decodeURIComponent(m[1]);
      const action = actions.get(id) ?? fail(404, 'unknown_action', `There is no action "${id}"`);
      if (method === 'GET') return { body: describe(action) };
      if (method === 'POST') {
        const input = body ?? {};
        if (!isPlainObject(input)) fail(400, 'invalid_body', 'Send { "params": { ... } } as a JSON object');
        for (const key of Object.keys(input)) if (key !== 'params' && key !== 'projectId') fail(400, 'invalid_params', `Unknown field "${key}"`, { param: key });
        const projectId = input.projectId ?? headers['x-project-id'];
        let params = input.params;
        if (projectId !== undefined && action.params.some((p) => p.name === 'projectId') && (params === undefined || params === null || (isPlainObject(params) && params.projectId === undefined))) params = { ...(params || {}), projectId };
        const result = await action.run(resolveParams(action, params), { projectId, source: 'api' });
        return { body: { ok: true, id, result: result === undefined ? null : result } };
      }
    }
    if (path === '/api/projects') {
      if (method === 'GET') return { body: state.list() };
      if (method === 'POST') {
        const made = state.create(body ?? {});
        return { status: 201, headers: { etag: `"${made.rev}"` }, body: made };
      }
    }
    if ((m = /^\/api\/projects\/([^/]+)\/duplicate$/.exec(path)) && method === 'POST') {
      const source = state.get(decodeURIComponent(m[1])).project;
      const made = state.create({ doc: { ...structuredClone(source), id: undefined }, name: body?.name ?? `${source.name} copy` });
      return { status: 201, body: made };
    }
    if ((m = /^\/api\/projects\/([^/]+)$/.exec(path))) {
      const id = decodeURIComponent(m[1]);
      if (method === 'GET') return { body: state.get(id) };
      if (method === 'DELETE') return { body: state.remove(id) };
      if (method === 'PATCH' || method === 'PUT') {
        const entry = state.projects.get(id) ?? fail(404, 'not_found', `There is no project "${id}"`);
        const match = headers['if-match'];
        if (match !== undefined && Number(String(match).replace(/"/g, '')) !== entry.rev) fail(409, 'conflict', `Project "${id}" has changed (now at rev ${entry.rev})`, { rev: entry.rev });
        if (!isPlainObject(body)) fail(400, 'invalid_body', 'Send the change as a JSON object');
        entry.project = method === 'PUT' ? { ...body, id } : mergePatch(entry.project, body);
        entry.rev += 1;
        return { headers: { etag: `"${entry.rev}"` }, body: { project: entry.project, rev: entry.rev } };
      }
    }
    return fail(404, 'not_found', `Nothing at ${method} ${path}`);
  }

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url, 'http://stub');
    let body;
    let out;
    try {
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          fail(400, 'invalid_body', 'Request body must be valid JSON');
        }
      }
      requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body });
      if (tokens) {
        const given = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''))?.[1];
        if (!given || !Object.hasOwn(tokens, given)) fail(401, 'unauthorized', 'Sign in to use the Android Builder');
      }
      out = await route(req.method, url.pathname, url.searchParams, body, req.headers);
    } catch (e) {
      out = e instanceof StubError
        ? { status: e.status, body: { error: { code: e.code, message: e.message, ...(e.extra || {}) } } }
        : { status: 500, body: { error: { code: 'internal_error', message: 'The server could not handle this request' } } };
    }
    res.writeHead(out.status ?? 200, { 'content-type': 'application/json; charset=utf-8', ...(out.headers || {}) });
    res.end(JSON.stringify(out.body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    state,
    addAction,
    removeAction: (id) => actions.delete(id),
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}
