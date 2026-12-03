import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServerHost, createProjectStore, PluginHostError } from '../index.mjs';
import { manifest, errorsOf } from './helpers.mjs';

const BASE = '/api/android-builder/plugins';

function serverWithRoutes(options = {}) {
  const host = createServerHost({ project: createProjectStore({ name: 'Default' }), ...options });
  const h = host.forPlugin(manifest('exporter', { contributes: { settings: [{ key: 'format', default: 'apk' }] } })).host;
  h.routes.add('GET', '/exports', ({ query }) => ({ items: [], limit: Number(query.limit || 10) }));
  h.routes.add('GET', '/exports/latest', () => ({ id: 'latest' }));
  h.routes.add('GET', '/exports/:id', ({ params, settings }) => ({ id: params.id, format: settings.get('format') }));
  h.routes.add({ method: 'post', path: '/exports', description: 'Start an export', handler: ({ body, user }) => ({ status: 201, body: { started: body.name, by: user?.name } }) });
  h.routes.add('DELETE', '/exports/:id', () => undefined);
  h.routes.add('GET', '/boom', () => { throw new Error('secret stack detail'); });
  h.routes.add('GET', '/teapot', () => { throw new PluginHostError('not_found', 'No such export'); });
  h.routes.add('GET', '/health', () => 'ok', { public: true });
  h.routes.add('GET', '/text', () => ({ status: 200, headers: { 'content-type': 'text/plain' }, body: 'plain' }));
  h.routes.add('PATCH', '/projects/:projectId/name', ({ project, body }) => ({ name: project.patch({ name: body.name }).name }));
  return { host, h };
}

test('routes: mounted under the plugin id, matched by method and path, static beats param', async () => {
  const { host } = serverWithRoutes();
  assert.equal(host.routes.match('GET', `${BASE}/exporter/exports/42`).params.id, '42');
  assert.equal(host.routes.match('GET', '/exporter/exports/latest').route.path, '/exports/latest');
  assert.equal(host.routes.match('GET', '/exporter/nope'), null);

  assert.deepEqual((await host.routes.handle({ method: 'GET', path: `${BASE}/exporter/exports`, query: { limit: '5' } })).body, { items: [], limit: 5 });
  assert.deepEqual((await host.routes.handle({ method: 'GET', path: '/exporter/exports/latest' })).body, { id: 'latest' });
  assert.deepEqual((await host.routes.handle({ method: 'GET', path: '/exporter/exports/a%20b' })).body, { id: 'a b', format: 'apk' });
  const created = await host.routes.handle({ method: 'POST', path: '/exporter/exports', body: { name: 'tracker' }, user: { name: 'brett' } });
  assert.deepEqual([created.status, created.body], [201, { started: 'tracker', by: 'brett' }]);
  assert.equal((await host.routes.handle({ method: 'DELETE', path: '/exporter/exports/1' })).status, 204);
  assert.equal((await host.routes.handle({ method: 'GET', path: '/exporter/text' })).body, 'plain');
});

test('routes: 404, 405 and contained handler failures', async () => {
  const { host } = serverWithRoutes();
  assert.equal((await host.routes.handle({ method: 'GET', path: '/exporter/missing' })).status, 404);
  const wrong = await host.routes.handle({ method: 'PUT', path: '/exporter/exports/1' });
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.allow, 'GET, DELETE');
  const boom = await host.routes.handle({ method: 'GET', path: '/exporter/boom' });
  assert.equal(boom.status, 500);
  assert.equal(JSON.stringify(boom.body).includes('secret'), false, 'internal detail stays out of the response');
  assert.equal(boom.body.error.plugin, 'exporter');
  assert.equal(errorsOf(host, 'exporter')[0].message, 'secret stack detail');
  const teapot = await host.routes.handle({ method: 'GET', path: '/exporter/teapot' });
  assert.deepEqual([teapot.status, teapot.body.error.message], [404, 'No such export']);
  assert.equal((await host.routes.handle({ method: 'GET', path: '/exporter/exports/%E0%A4%A' })).status, 404);
});

test('routes: authorize guards every non-public route', async () => {
  const seen = [];
  const { host } = serverWithRoutes({
    authorize: (req, route) => { seen.push(route.id); return req.headers.authorization === 'Bearer good' ? { name: 'from-token' } : false; },
  });
  assert.equal((await host.routes.handle({ method: 'GET', path: '/exporter/exports' })).status, 401);
  assert.equal((await host.routes.handle({ method: 'GET', path: '/exporter/exports', user: { name: 'x' } })).status, 403);
  assert.equal((await host.routes.handle({ method: 'GET', path: '/exporter/health' })).status, 200);
  const ok = await host.routes.handle({ method: 'POST', path: '/exporter/exports', body: { name: 'n' }, headers: { authorization: 'Bearer good' } });
  assert.equal(ok.body.by, 'from-token');
  assert.equal(seen.includes('GET /health'), false);

  const failing = serverWithRoutes({ authorize: () => { throw new Error('auth backend down'); } }).host;
  assert.equal((await failing.routes.handle({ method: 'GET', path: '/exporter/exports' })).status, 500);
});

test('routes: a request that names a project gets that project', async () => {
  const stores = { p1: createProjectStore({ name: 'One' }), p2: createProjectStore({ name: 'Two' }) };
  const { host, h } = serverWithRoutes({ projects: { open: (id) => stores[id] ?? Promise.reject(new PluginHostError('not_found', `No project ${id}`)) } });
  const res = await host.routes.handle({ method: 'PATCH', path: '/exporter/projects/p2/name', body: { name: 'Renamed' } });
  assert.deepEqual(res.body, { name: 'Renamed' });
  assert.equal(stores.p2.get('name'), 'Renamed');
  assert.equal(stores.p1.get('name'), 'One');
  assert.equal(host.project.get('name'), 'Default');
  assert.equal(h.project.for('p1').get('name'), 'One');
  assert.equal((await host.routes.handle({ method: 'PATCH', path: '/exporter/projects/zz/name', body: {} })).status, 404);
});

test('routes: validation, duplicates, describe and removal with the plugin', () => {
  const host = createServerHost();
  const scope = host.forPlugin(manifest('api', { contributes: { routes: [{ method: 'GET', path: '/a/:id' }] } }));
  const h = scope.host;
  h.routes.add('GET', '/a/:id', () => 1);
  assert.throws(() => h.routes.add('GET', '/a/:other', () => 2), (e) => e.code === 'duplicate_contribution');
  assert.throws(() => h.routes.add('TRACE', '/a', () => 1), /method/);
  assert.throws(() => h.routes.add('GET', 'a', () => 1), /start with/);
  assert.throws(() => h.routes.add('GET', '/a/../b', () => 1), /invalid segment/);
  assert.throws(() => h.routes.add('GET', '/x'), /handler/);
  host.routes.add('GET', '/status', () => ({ ok: true }), { public: true });
  assert.deepEqual(host.routes.describe().map((r) => `${r.method} ${r.fullPath}`), [`GET ${BASE}/api/a/:id`, `GET ${BASE}/status`]);
  assert.equal(host.diagnostics.list({ level: 'warn' }).length, 0);
  scope.dispose();
  assert.deepEqual(host.routes.list().map((r) => r.plugin), ['core']);
});

test('routes: nodeHandler serves real HTTP, parses JSON and passes other paths on', async (t) => {
  const { host } = serverWithRoutes({ maxBodyBytes: 64 });
  const handler = host.routes.nodeHandler();
  const server = http.createServer((req, res) => handler(req, res, () => { res.statusCode = 418; res.end('elsewhere'); }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body) => {
    const res = await fetch(origin + path, { method, body, headers: body ? { 'content-type': 'application/json' } : {} });
    const text = await res.text();
    return { status: res.status, type: res.headers.get('content-type'), body: text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  };
  assert.deepEqual(await call('GET', `${BASE}/exporter/exports?limit=3`), { status: 200, type: 'application/json; charset=utf-8', body: { items: [], limit: 3 } });
  assert.deepEqual((await call('POST', `${BASE}/exporter/exports`, JSON.stringify({ name: 'app' }))).body, { started: 'app' });
  assert.equal((await call('POST', `${BASE}/exporter/exports`, '{not json')).status, 400);
  assert.equal((await call('POST', `${BASE}/exporter/exports`, JSON.stringify({ name: 'x'.repeat(200) }))).status, 413);
  assert.equal((await call('DELETE', `${BASE}/exporter/exports/9`)).status, 204);
  assert.equal((await call('GET', `${BASE}/exporter/text`)).body, 'plain');
  assert.equal((await call('GET', '/somewhere/else')).status, 418);
});
