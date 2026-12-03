// Server-side HTTP routes contributed by plugins. A plugin's routes are
// mounted under `<basePath>/<pluginId>`; the host matches, authorises and
// dispatches them, and turns handler failures into JSON error responses so a
// broken handler never takes the server down.

import { PluginHostError, fail, isPlainObject, toError } from './util.mjs';

export const ROUTE_METHODS = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const SEGMENT = /^(?::[A-Za-z_][A-Za-z0-9_]*|[A-Za-z0-9._~-]+)$/;
const STATUS_BY_CODE = {
  invalid_params: 400, invalid_patch: 400, invalid_path: 400, invalid_project: 422, invalid_body: 400,
  unauthorized: 401, forbidden: 403, not_found: 404, unknown_action: 404, action_disabled: 409, too_large: 413,
};

const json = (status, body, headers = {}) => ({ status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers }, body });
const errorBody = (code, message, extra) => ({ error: { code, message, ...extra } });

function splitPath(path) {
  const clean = String(path).split('?')[0].replace(/\/+$/, '');
  return clean === '' ? [] : clean.replace(/^\//, '').split('/');
}

export function createRoutes(k, { basePath = '/api/android-builder/plugins', authorize, projects, maxBodyBytes = 1_048_576 } = {}) {
  const base = `/${splitPath(basePath).join('/')}`.replace(/\/$/, '');
  const routes = new Map();
  let seq = 0;

  const fullSegments = (owner, path) => [...(owner === 'core' ? [] : [owner]), ...splitPath(path)];

  const matchSegments = (segs) => {
    let best = null;
    const allowed = new Set();
    for (const route of routes.values()) {
      if (route.segments.length !== segs.length) continue;
      const params = {};
      let statics = 0;
      let ok = true;
      for (let i = 0; i < segs.length && ok; i++) {
        const want = route.segments[i];
        if (want.startsWith(':')) {
          try {
            params[want.slice(1)] = decodeURIComponent(segs[i]);
          } catch {
            ok = false;
          }
        } else if (want === segs[i]) statics++;
        else ok = false;
      }
      if (!ok) continue;
      allowed.add(route.method);
      if (!best || !best[route.method] || best[route.method].statics < statics) {
        best = best || {};
        best[route.method] = { route, params, statics };
      }
    }
    return { byMethod: best || {}, allowed: [...allowed] };
  };

  const api = {
    basePath: base,
    /**
     * add(method, path, handler, opts?) or add({ method, path, handler, ...opts }).
     * `path` is relative to the plugin: '/exports/:id'. Options: `public: true`
     * skips the host's authorize hook; `description` documents the route.
     */
    add(owner, a, b, c, d) {
      const def = isPlainObject(a) ? a : { ...(d || {}), method: a, path: b, handler: c };
      const method = String(def.method || 'GET').toUpperCase();
      if (!ROUTE_METHODS.includes(method)) fail('invalid_contribution', `Route method must be one of ${ROUTE_METHODS.join(', ')}`);
      if (typeof def.path !== 'string' || !def.path.startsWith('/')) fail('invalid_contribution', 'Route path must start with "/"');
      if (typeof def.handler !== 'function') fail('invalid_contribution', `Route ${method} ${def.path} needs a handler(ctx) function`);
      const local = splitPath(def.path);
      for (const seg of local) {
        if (!SEGMENT.test(seg) || seg === '.' || seg === '..') fail('invalid_contribution', `Route path "${def.path}" has an invalid segment "${seg}"`);
      }
      const segments = fullSegments(owner, def.path);
      const shape = segments.map((s) => (s.startsWith(':') ? ':' : s)).join('/');
      const key = `${method} ${shape}`;
      if (routes.has(key)) fail('duplicate_contribution', `Route ${method} ${def.path} is already registered by "${routes.get(key).plugin}"`);
      const route = Object.freeze({
        id: `${method} ${def.path}`,
        method,
        path: def.path,
        fullPath: `${base}/${segments.join('/')}`,
        segments: Object.freeze(segments),
        handler: def.handler,
        public: def.public === true,
        description: def.description ?? '',
        plugin: owner,
        seq: seq++,
      });
      routes.set(key, route);
      k.emit('routes:changed', { type: 'add', id: route.id, plugin: owner });
      return () => {
        if (routes.get(key) !== route) return;
        routes.delete(key);
        k.emit('routes:changed', { type: 'remove', id: route.id, plugin: owner });
      };
    },
    list: () => [...routes.values()].sort((x, y) => x.seq - y.seq),
    /** JSON-safe route table for API docs, the CLI and MCP. */
    describe: () => api.list().map(({ method, path, fullPath, description, plugin, public: open }) => ({ method, path, fullPath, description, plugin, public: open })),
    /** URL of a plugin's route: url('exporter', '/exports/7') → '<base>/exporter/exports/7'. */
    url: (owner, path = '') => `${base}/${fullSegments(owner, path).join('/')}`.replace(/\/$/, ''),
    /** Match a method and pathname (with or without the base path). */
    match(method, pathname) {
      let path = String(pathname).split('?')[0];
      if (base && (path === base || path.startsWith(`${base}/`))) path = path.slice(base.length);
      const found = matchSegments(splitPath(path)).byMethod[String(method).toUpperCase()];
      return found ? { route: found.route, params: found.params } : null;
    },
    /**
     * Dispatch a request: `{ method, path, query?, body?, headers?, user? }` →
     * `{ status, headers, body }`. Never rejects.
     */
    async handle(req) {
      const method = String(req?.method || 'GET').toUpperCase();
      let path = String(req?.path ?? req?.url ?? '').split('?')[0];
      if (base && (path === base || path.startsWith(`${base}/`))) path = path.slice(base.length);
      const { byMethod, allowed } = matchSegments(splitPath(path));
      const found = byMethod[method];
      if (!found) {
        return allowed.length
          ? json(405, errorBody('method_not_allowed', `${method} is not supported here`), { allow: allowed.join(', ') })
          : json(404, errorBody('not_found', 'No such plugin route'));
      }
      const { route, params } = found;
      const headers = req.headers || {};
      const query = req.query || {};
      let user = req.user;
      try {
        if (!route.public && authorize) {
          const verdict = await authorize({ ...req, method, path, params, query, headers }, route);
          if (!verdict) return json(req.user ? 403 : 401, errorBody(req.user ? 'forbidden' : 'unauthorized', 'Not allowed'));
          if (isPlainObject(verdict)) user = verdict;
        }
      } catch (e) {
        k.report('core', 'routes.authorize', e);
        return json(500, errorBody('internal_error', 'Authorisation failed'));
      }
      try {
        const projectId = params.projectId ?? query.project ?? headers['x-project-id'];
        const project = projectId !== undefined && projects?.open ? await projects.open(String(projectId), { user }) : k.project;
        const out = await route.handler({
          method, path, params, query, headers, body: req.body, user,
          project, projectId, settings: k.settingsFor(route.plugin), host: k.facade(route.plugin), request: req.raw,
        });
        if (isPlainObject(out) && Number.isInteger(out.status) && ('body' in out || 'headers' in out || Object.keys(out).length === 1)) {
          const isJson = out.body === undefined || isPlainObject(out.body) || Array.isArray(out.body);
          return isJson ? json(out.status, out.body, out.headers) : { status: out.status, headers: out.headers || {}, body: out.body };
        }
        return out === undefined ? { status: 204, headers: {}, body: undefined } : json(200, out);
      } catch (e) {
        const error = toError(e);
        if (error instanceof PluginHostError) {
          const status = Number.isInteger(error.status) ? error.status : STATUS_BY_CODE[error.code];
          if (status && status < 500) return json(status, errorBody(error.code, error.message, error.errors ? { errors: error.errors } : undefined));
        }
        k.report(route.plugin, `route ${route.id}`, error);
        // The cause stays in diagnostics; clients only learn that it failed.
        return json(500, errorBody('plugin_route_failed', 'The plugin could not handle this request', { plugin: route.plugin }));
      }
    },
    /**
     * Adapter for Node's http server and Express-style stacks:
     * `(req, res, next?)`. Requests outside the base path go to `next()`.
     * Reads a JSON body (up to `maxBodyBytes`) unless `req.body` is already set.
     */
    nodeHandler() {
      return async (req, res, next) => {
        const url = new URL(req.url, 'http://plugin-host.local');
        if (!(url.pathname === base || url.pathname.startsWith(`${base}/`))) {
          if (next) return next();
          res.statusCode = 404;
          return res.end();
        }
        let response;
        try {
          let body = req.body;
          if (body === undefined && !['GET', 'DELETE'].includes(req.method)) body = await readJson(req, maxBodyBytes);
          response = await api.handle({
            method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body, user: req.user, raw: req,
          });
        } catch (e) {
          const error = toError(e);
          const status = error instanceof PluginHostError ? STATUS_BY_CODE[error.code] || 400 : 500;
          response = json(status, errorBody(error.code || 'internal_error', status === 500 ? 'Request failed' : error.message));
        }
        res.statusCode = response.status;
        if (response.status === 413) res.setHeader('connection', 'close');
        for (const [name, value] of Object.entries(response.headers || {})) res.setHeader(name, value);
        const { body } = response;
        if (body === undefined || body === null) return res.end();
        return res.end(typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body));
      };
    },
  };
  return api;
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', (chunk) => {
      if (over) return; // keep draining so the 413 can be delivered, but hold nothing
      size += chunk.length;
      if (size > limit) {
        over = true;
        chunks.length = 0;
        reject(new PluginHostError('too_large', 'Request body is too large'));
      } else chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      if (over) return undefined;
      if (size === 0) return resolve(undefined);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new PluginHostError('invalid_body', 'Request body must be JSON'));
      }
    });
  });
}
