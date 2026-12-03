// The action registry over HTTP. Everything the UI can do is an action, so
// this pair of routes is the whole remote-control surface for the CLI, MCP and
// voice:
//
//   GET  /api/actions            → [{ id, title, description, category, params, voice, destructive, plugin }]
//   GET  /api/actions/:id        → one of the above
//   POST /api/actions/:id        { params?, projectId? } → { ok: true, id, result }
//
// `projectId` (body, or the X-Project-Id header) names the project the action
// works on; it is passed to the action as ctx.projectId and, when the action
// declares a `projectId` param, filled in for it.

import { httpError, isPlainObject } from '../lib/http.mjs';

export function register(host) {
  const { routes, actions } = host;

  routes.add('GET', '/api/actions', ({ query }) => {
    const all = actions.describe();
    const { category, plugin } = query;
    return all.filter((a) => (!category || a.category === category) && (!plugin || a.plugin === plugin));
  }, { description: 'List every action that can be run' });

  routes.add('GET', '/api/actions/:id', ({ params }) => {
    const action = actions.describe(params.id);
    if (!action) throw httpError(404, 'unknown_action', `There is no action "${params.id}"`);
    return action;
  }, { description: 'Describe one action' });

  routes.add('POST', '/api/actions/:id', async (ctx) => {
    const { params, headers, user, projects } = ctx;
    const body = ctx.body ?? {};
    if (!isPlainObject(body)) throw httpError(400, 'invalid_body', 'Send { "params": { ... } } as a JSON object');
    for (const key of Object.keys(body)) {
      if (key !== 'params' && key !== 'projectId') throw httpError(400, 'invalid_params', `Unknown field "${key}". Send { "params": { ... } }`, { param: key });
    }
    const action = actions.get(params.id);
    if (!action) throw httpError(404, 'unknown_action', `There is no action "${params.id}"`);

    const projectId = body.projectId ?? headers['x-project-id'];
    if (projectId !== undefined && typeof projectId !== 'string') throw httpError(400, 'invalid_params', 'projectId must be text', { param: 'projectId' });
    let input = body.params;
    if (projectId !== undefined && action.params.some((p) => p.name === 'projectId') && (input === undefined || input === null || (isPlainObject(input) && input.projectId === undefined))) {
      input = { ...(input || {}), projectId };
    }

    const started = Date.now();
    const result = await actions.run(params.id, input, { user, projects, projectId, source: 'api', host });
    host.events.emit('action:ran', { id: params.id, user: user?.id, projectId, ms: Date.now() - started });
    return { ok: true, id: params.id, result: result === undefined ? null : result };
  }, { description: 'Run an action' });
}
