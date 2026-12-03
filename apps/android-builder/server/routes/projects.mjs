// Project CRUD over HTTP, and the same operations as actions so the CLI, MCP
// and voice reach them through the action registry.
//
//   GET    /api/projects                 → { projects: [summary], unreadable: [] }
//   POST   /api/projects                 { name, boilerplate, ... } or { doc } → 201 { project, rev }
//   GET    /api/projects/:id             → { project, rev, createdAt, updatedAt }   (ETag: "<rev>")
//   PATCH  /api/projects/:id             JSON Merge Patch, or { patch, rev }
//   PUT    /api/projects/:id             a whole document, or { project, rev }
//   DELETE /api/projects/:id             → { id, deleted: true }
//   POST   /api/projects/:id/duplicate   { name?, id?, packageName? } → 201 { project, rev }
//
// Send `If-Match: "<rev>"` (or `rev` in the body) on PATCH/PUT to get a 409
// instead of overwriting someone else's save.

import { httpError, isPlainObject } from '../lib/http.mjs';

const CREATE_KEYS = ['id', 'name', 'packageName', 'boilerplate', 'template', 'themeMode', 'features', 'doc'];

function parseRev(value) {
  if (value === undefined || value === null || value === '' || value === '*') return undefined;
  const text = String(value).replace(/^W\//, '').replace(/^"|"$/g, '');
  const rev = Number(text);
  if (!Number.isInteger(rev) || rev < 1) throw httpError(400, 'invalid_params', 'rev must be a positive integer');
  return rev;
}

const needObject = (body, what) => {
  if (!isPlainObject(body)) throw httpError(400, 'invalid_body', `Send ${what} as a JSON object`);
  return body;
};

function createInit(body) {
  const input = needObject(body ?? {}, 'the new project');
  for (const key of Object.keys(input)) {
    if (!CREATE_KEYS.includes(key)) throw httpError(400, 'invalid_params', `Unknown field "${key}". Allowed: ${CREATE_KEYS.join(', ')}`, { param: key });
  }
  if (input.name !== undefined && (typeof input.name !== 'string' || input.name.trim() === '')) throw httpError(400, 'invalid_params', 'name must be text', { param: 'name' });
  return input.name === undefined ? input : { ...input, name: input.name.trim() };
}

const withEtag = (status, result) => ({ status, headers: { etag: `"${result.rev}"` }, body: result });

// `{ patch, rev? }` / `{ project, rev? }` wrap the payload; anything else is the payload itself.
function unwrap(body, key) {
  const input = needObject(body, key === 'patch' ? 'the patch' : 'the project');
  const keys = Object.keys(input);
  if (isPlainObject(input[key]) && keys.every((k) => k === key || k === 'rev')) return { payload: input[key], rev: input.rev };
  return { payload: input, rev: undefined };
}

export function register(host) {
  const { routes, actions } = host;

  routes.add('GET', '/api/projects', ({ projects }) => projects.list(), { description: 'List your projects' });

  routes.add('POST', '/api/projects', async ({ projects, body }) => withEtag(201, await projects.create(createInit(body))), {
    description: 'Create a project from a name and boilerplate, or from a full document in "doc"',
  });

  routes.add('GET', '/api/projects/:id', async ({ projects, params }) => withEtag(200, await projects.get(params.id)), {
    description: 'Get a project document',
  });

  routes.add('PATCH', '/api/projects/:id', async ({ projects, params, body, headers }) => {
    const { payload, rev } = unwrap(body, 'patch');
    return withEtag(200, await projects.patch(params.id, payload, { rev: parseRev(rev ?? headers['if-match']) }));
  }, { description: 'Change part of a project with a JSON Merge Patch' });

  routes.add('PUT', '/api/projects/:id', async ({ projects, params, body, headers }) => {
    const { payload, rev } = unwrap(body, 'project');
    return withEtag(200, await projects.replace(params.id, payload, { rev: parseRev(rev ?? headers['if-match']) }));
  }, { description: 'Replace a project document' });

  routes.add('DELETE', '/api/projects/:id', ({ projects, params }) => projects.remove(params.id), { description: 'Delete a project' });

  routes.add('POST', '/api/projects/:id/duplicate', async ({ projects, params, body }) => {
    const input = needObject(body ?? {}, 'the options');
    for (const key of Object.keys(input)) {
      if (!['name', 'id', 'packageName'].includes(key)) throw httpError(400, 'invalid_params', `Unknown field "${key}"`, { param: key });
      if (typeof input[key] !== 'string') throw httpError(400, 'invalid_params', `${key} must be text`, { param: key });
    }
    return withEtag(201, await projects.duplicate(params.id, input));
  }, { description: 'Copy a project under a new name' });

  const projectId = { name: 'projectId', type: 'string', required: true, description: 'Project id' };

  actions.add('projects.list', {
    title: 'List projects',
    category: 'projects',
    voice: ['list my projects', 'show my projects', 'show my apps'],
    run: (_params, ctx) => ctx.projects.list(),
  });
  actions.add('projects.create', {
    title: 'New project',
    category: 'projects',
    params: [
      { name: 'name', type: 'string', required: true, description: 'App name' },
      { name: 'boilerplate', type: 'string', description: 'Boilerplate id, e.g. basic, tabbed, drawer' },
      { name: 'template', type: 'string', description: 'UI template id' },
      { name: 'packageName', type: 'string', description: 'Android application id' },
      { name: 'themeMode', type: 'string', enum: ['full-changer', 'light-dark'], description: 'In-app theme changer, or light/dark only' },
      { name: 'features', type: 'array', description: 'Features to start with: [{ id, config }]' },
    ],
    voice: ['make me an Android app', 'new project', 'create an app called {name}'],
    run: (params, ctx) => ctx.projects.create(createInit(params)),
  });
  actions.add('projects.get', {
    title: 'Open project',
    category: 'projects',
    params: [projectId],
    voice: ['open project {projectId}', 'open {projectId}'],
    run: (params, ctx) => ctx.projects.get(params.projectId),
  });
  actions.add('projects.patch', {
    title: 'Change project',
    category: 'projects',
    params: [
      projectId,
      { name: 'patch', type: 'object', required: true, description: 'JSON Merge Patch for the project document' },
      { name: 'rev', type: 'integer', description: 'Refuse the change if the project is no longer at this revision' },
    ],
    run: (params, ctx) => ctx.projects.patch(params.projectId, params.patch, { rev: parseRev(params.rev) }),
  });
  actions.add('projects.rename', {
    title: 'Rename project',
    category: 'projects',
    params: [projectId, { name: 'name', type: 'string', required: true, description: 'New app name' }],
    voice: ['rename the app to {name}', 'call it {name}'],
    run: (params, ctx) => ctx.projects.patch(params.projectId, { name: params.name.trim() }),
  });
  actions.add('projects.duplicate', {
    title: 'Duplicate project',
    category: 'projects',
    params: [projectId, { name: 'name', type: 'string', description: 'Name for the copy' }],
    voice: ['duplicate this project', 'make a copy'],
    run: (params, ctx) => ctx.projects.duplicate(params.projectId, params.name ? { name: params.name } : {}),
  });
  actions.add('projects.delete', {
    title: 'Delete project',
    category: 'projects',
    destructive: true,
    params: [projectId],
    voice: ['delete this project', 'delete project {projectId}'],
    run: (params, ctx) => ctx.projects.remove(params.projectId),
  });
}
