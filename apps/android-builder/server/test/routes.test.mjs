import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createApp, loadConfig } from '../index.mjs';
import { createRouter } from '../router.mjs';
import { createRateLimiter, parseTokens } from '../lib/security.mjs';
import { safeSegments } from '../lib/static.mjs';
import { fallbackDocs } from '../store/index.mjs';

const quiet = { error() {}, warn() {}, log() {} };
let root;
let app;
let base;

async function scaffold() {
  root = await mkdtemp(join(tmpdir(), 'ab-server-'));
  const put = async (path, text) => {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), text);
  };
  await put('shell/index.html', '<!doctype html><title>IDE</title>');
  await put('shell/main.mjs', 'export const ok = true;');
  await put('shell/.env', 'SECRET=1');
  await put('secret.txt', 'outside every mount');
  await symlink(join(root, 'secret.txt'), join(root, 'shell', 'link.txt'));
  await put('plugins/hello/plugin.json', JSON.stringify({ id: 'hello', name: 'Hello', version: '1.0.0' }));
  await put('plugins/hello/index.mjs', 'export function register() {}');
  await put('plugins/hello/server.mjs', `
    export function registerServer(host) {
      host.routes.add('GET', '/greet/:name', ({ params, user }) => ({ hello: params.name, user: user.id }));
      host.routes.add('GET', '/boom', () => { throw new Error('secret internals'); });
      host.routes.add('GET', '/files/*rest', ({ params }) => ({ rest: params.rest }));
      host.actions.add('hello.say', {
        title: 'Say hello',
        params: [{ name: 'times', type: 'integer', default: 1 }, { name: 'loud', type: 'boolean' }, { name: 'projectId', type: 'string' }],
        voice: ['say hello'],
        run: (params, ctx) => ({ params, user: ctx.user.id, source: ctx.source, projectId: ctx.projectId ?? null }),
      });
      host.actions.add('hello.fail', { title: 'Fail', run: () => { throw new Error('private stack detail'); } });
    }`);
  await put('plugins/broken/plugin.json', JSON.stringify({ id: 'broken', name: 'Broken', version: '1.0.0' }));
  await put('plugins/broken/server.mjs', `
    export function registerServer(host) {
      host.routes.add('GET', '/half', () => 'registered before the crash');
      host.actions.add('broken.act', { title: 'x', run() {} });
      throw new Error('plugin exploded');
    }`);
  await put('plugins/clientonly/plugin.json', JSON.stringify({ id: 'clientonly', name: 'Client only', version: '1.0.0' }));
  await put('plugins/_template/plugin.json', JSON.stringify({ id: '_template' }));
  return root;
}

const makeApp = (extra = {}) => createApp({
  dataDir: join(root, `data-${Math.random().toString(36).slice(2)}`),
  shellDir: join(root, 'shell'),
  pluginsDir: join(root, 'plugins'),
  coreDir: join(root, 'core'),
  engineDir: join(root, 'engine'),
  frameworkUiDir: join(root, 'fwui'),
  docs: fallbackDocs(),
  log: quiet,
  ...extra,
});

/** fetch() normalises paths, so traversal attempts need a raw request. */
function raw(url, path, { method = 'GET', headers = {} } = {}) {
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname, port, path, method, headers }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function api(path, { method = 'GET', body, headers = {}, url = base } = {}) {
  const res = await fetch(url + path, {
    method,
    redirect: 'manual',
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, json, text };
}

before(async () => {
  await scaffold();
  app = await makeApp();
  base = (await app.listen({ port: 0 })).url;
});
after(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

test('health is public and every response carries the security headers', async () => {
  const res = await api('/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'.*object-src 'none'.*frame-ancestors 'self'/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.ok(res.headers.get('ratelimit-remaining'));
  const page = await api('/shell/');
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  const missing = await api('/nope');
  assert.equal(missing.headers.get('x-content-type-options'), 'nosniff');
});

test('projects: create, list, get, patch, replace, duplicate, delete', async () => {
  const made = await api('/api/projects', { method: 'POST', body: { name: '  Family Tracker ' } });
  assert.equal(made.status, 201);
  assert.equal(made.json.project.id, 'family-tracker');
  assert.equal(made.json.project.name, 'Family Tracker');
  assert.equal(made.headers.get('etag'), '"1"');

  const listed = await api('/api/projects');
  assert.deepEqual(listed.json.projects.map((p) => p.id), ['family-tracker']);

  const got = await api('/api/projects/family-tracker');
  assert.equal(got.status, 200);
  assert.equal(got.json.rev, 1);

  const patched = await api('/api/projects/family-tracker', { method: 'PATCH', body: { name: 'Tracker' }, headers: { 'if-match': '"1"' } });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.project.name, 'Tracker');
  assert.equal(patched.json.rev, 2);

  const stale = await api('/api/projects/family-tracker', { method: 'PATCH', body: { patch: { name: 'Stale' }, rev: 1 } });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error.code, 'conflict');

  const wrapped = await api('/api/projects/family-tracker', { method: 'PATCH', body: { patch: { name: 'Wrapped' }, rev: 2 } });
  assert.equal(wrapped.json.project.name, 'Wrapped');

  const replaced = await api('/api/projects/family-tracker', { method: 'PUT', body: { ...wrapped.json.project, name: 'Replaced' } });
  assert.equal(replaced.status, 200);
  assert.equal(replaced.json.project.name, 'Replaced');

  const copy = await api('/api/projects/family-tracker/duplicate', { method: 'POST', body: { name: 'Second' } });
  assert.equal(copy.status, 201);
  assert.equal(copy.json.project.id, 'second');

  const gone = await api('/api/projects/second', { method: 'DELETE' });
  assert.deepEqual(gone.json, { id: 'second', deleted: true });
  assert.equal((await api('/api/projects/second')).status, 404);
  assert.equal((await api('/api/projects/second', { method: 'DELETE' })).status, 404);
});

test('projects: input validation', async () => {
  const cases = [
    ['/api/projects', 'POST', { name: 'X', admin: true }, 400, 'invalid_params'],
    ['/api/projects', 'POST', { name: '   ' }, 400, 'invalid_params'],
    ['/api/projects', 'POST', { name: 7 }, 400, 'invalid_params'],
    ['/api/projects', 'POST', ['x'], 400, 'invalid_body'],
    ['/api/projects', 'POST', '{ broken', 400, 'invalid_body'],
    ['/api/projects', 'POST', { name: 'X', id: 'Not Valid' }, 400, 'invalid_id'],
    ['/api/projects', 'POST', { name: 'x'.repeat(61) }, 422, 'invalid_project'],
    ['/api/projects/UPPER', 'GET', undefined, 400, 'invalid_id'],
    ['/api/projects/..%2F..%2Fetc', 'GET', undefined, 400, 'invalid_id'],
    ['/api/projects/family-tracker', 'PATCH', { packageName: 'nope' }, 422, 'invalid_project'],
    ['/api/projects/family-tracker', 'PATCH', { id: 'renamed' }, 422, 'invalid_project'],
    ['/api/projects/family-tracker', 'PATCH', { patch: { name: 'A' }, rev: 'abc' }, 400, 'invalid_params'],
    ['/api/projects/family-tracker/duplicate', 'POST', { name: 5 }, 400, 'invalid_params'],
    ['/api/projects/missing', 'PATCH', { name: 'A' }, 404, 'not_found'],
  ];
  for (const [path, method, body, status, code] of cases) {
    const res = await api(path, { method, body });
    assert.equal(res.status, status, `${method} ${path} ${JSON.stringify(body)}`);
    assert.equal(res.json.error.code, code, `${method} ${path}`);
  }
  const invalid = await api('/api/projects/family-tracker', { method: 'PATCH', body: { name: '' } });
  assert.equal(invalid.json.error.errors[0].path, 'name');
  const notJson = await api('/api/projects', { method: 'POST', body: 'name=x', headers: { 'content-type': 'text/plain' } });
  assert.equal(notJson.status, 415);
  assert.equal((await api('/api/projects', { method: 'DELETE' })).status, 405);
  assert.equal((await api('/api/unknown')).status, 404);
});

test('oversized bodies are refused', async (t) => {
  const small = await makeApp({ maxBodyBytes: 2048 });
  const { url } = await small.listen({ port: 0 });
  t.after(() => small.close());
  const res = await api('/api/projects', { method: 'POST', body: { name: 'Big', doc: { x: 'y'.repeat(5000) } }, url });
  assert.equal(res.status, 413);
  assert.equal(res.json.error.code, 'too_large');
});

test('actions: list, describe and run, with params validated and coerced', async () => {
  const list = await api('/api/actions');
  assert.equal(list.status, 200);
  const ids = list.json.map((a) => a.id);
  for (const id of ['projects.list', 'projects.create', 'projects.get', 'projects.patch', 'projects.duplicate', 'projects.delete', 'hello.say']) assert.ok(ids.includes(id), id);
  assert.ok(!ids.includes('broken.act'), 'a failed plugin leaves nothing behind');
  const create = list.json.find((a) => a.id === 'projects.create');
  assert.equal(create.title, 'New project');
  assert.ok(create.voice.includes('make me an Android app'));
  assert.deepEqual(create.params.find((p) => p.name === 'name'), { name: 'name', type: 'string', required: true, description: 'App name' });
  assert.equal(create.params.find((p) => p.name === 'name').required, true);
  assert.equal(list.json.find((a) => a.id === 'projects.delete').destructive, true);
  assert.deepEqual((await api('/api/actions?plugin=hello')).json.map((a) => a.id), ['hello.say', 'hello.fail']);
  assert.equal((await api('/api/actions/hello.say')).json.plugin, 'hello');
  assert.equal((await api('/api/actions/nope')).status, 404);

  const made = await api('/api/actions/projects.create', { method: 'POST', body: { params: { name: 'Voice App', boilerplate: 'tabbed' } } });
  assert.equal(made.status, 200);
  assert.equal(made.json.ok, true);
  assert.equal(made.json.result.project.id, 'voice-app');
  assert.equal(made.json.result.project.boilerplate, 'tabbed');

  const renamed = await api('/api/actions/projects.rename', { method: 'POST', body: { projectId: 'voice-app', params: { name: 'Spoken' } } });
  assert.equal(renamed.json.result.project.name, 'Spoken');
  const viaHeader = await api('/api/actions/projects.get', { method: 'POST', headers: { 'x-project-id': 'voice-app' } });
  assert.equal(viaHeader.json.result.project.name, 'Spoken');

  const said = await api('/api/actions/hello.say', { method: 'POST', body: { params: { times: '3', loud: 'true' } } });
  assert.deepEqual(said.json.result, { params: { times: 3, loud: true }, user: 'local', source: 'api', projectId: null });
  const defaults = await api('/api/actions/hello.say', { method: 'POST' });
  assert.deepEqual(defaults.json.result.params, { times: 1 });

  for (const [id, body, status, code] of [
    ['nope', {}, 404, 'unknown_action'],
    ['projects.create', { params: {} }, 400, 'invalid_params'],
    ['projects.create', { params: { name: 'A', extra: 1 } }, 400, 'invalid_params'],
    ['projects.create', { params: { name: 'A', themeMode: 'neon' } }, 400, 'invalid_params'],
    ['hello.say', { params: { times: 'many' } }, 400, 'invalid_params'],
    ['hello.say', { params: [1] }, 400, 'invalid_params'],
    ['hello.say', { nope: 1 }, 400, 'invalid_params'],
    ['projects.get', { params: { projectId: 'missing' } }, 404, 'not_found'],
    ['projects.get', { params: { projectId: '../x' } }, 400, 'invalid_id'],
  ]) {
    const res = await api(`/api/actions/${id}`, { method: 'POST', body });
    assert.equal(res.status, status, `${id} ${JSON.stringify(body)}`);
    assert.equal(res.json.error.code, code, id);
  }
  const failed = await api('/api/actions/hello.fail', { method: 'POST' });
  assert.equal(failed.status, 500);
  assert.ok(!failed.text.includes('private stack detail'));
});

test('plugins: server modules are namespaced, isolated and listed', async () => {
  const greet = await api('/api/plugins/hello/greet/Brett%20B');
  assert.deepEqual(greet.json, { hello: 'Brett B', user: 'local' });
  assert.deepEqual((await api('/api/android-builder/plugins/hello/greet/x')).json.hello, 'x');
  assert.deepEqual((await api('/api/plugins/hello/files/a/b/c.txt')).json, { rest: 'a/b/c.txt' });
  const boom = await api('/api/plugins/hello/boom');
  assert.equal(boom.status, 500);
  assert.ok(!boom.text.includes('secret internals'));
  assert.equal((await api('/api/plugins/broken/half')).status, 404, 'a failed plugin is rolled back');

  const states = Object.fromEntries((await api('/api/plugins')).json.map((p) => [p.id, p]));
  assert.equal(states.hello.status, 'active');
  assert.equal(states.broken.status, 'failed');
  assert.match(states.broken.error, /plugin exploded/);
  assert.equal(states.clientonly.status, 'client-only');
  assert.ok(!('_template' in states));

  assert.deepEqual((await api('/plugins/index.json')).json, { plugins: ['broken', 'clientonly', 'hello'] });
  const routes = (await api('/api/routes')).json;
  assert.ok(routes.some((r) => r.method === 'GET' && r.path === '/api/plugins/hello/greet/:name' && r.plugin === 'hello'));
});

test('static: serves the shell and plugin browser files', async () => {
  const home = await api('/');
  assert.equal(home.status, 302);
  assert.equal(home.headers.get('location'), '/shell/');
  const index = await api('/shell/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type'), /text\/html/);
  assert.match(index.text, /IDE/);
  const mod = await api('/shell/main.mjs');
  assert.match(mod.headers.get('content-type'), /text\/javascript/);
  const cached = await api('/shell/main.mjs', { headers: { 'if-none-match': mod.headers.get('etag') } });
  assert.equal(cached.status, 304);
  assert.equal((await api('/plugins/hello/plugin.json')).json.id, 'hello');
  assert.equal((await api('/plugins/hello/index.mjs')).status, 200);
  const head = await raw(base, '/shell/main.mjs', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.text, '');
  assert.equal((await raw(base, '/shell/main.mjs', { method: 'POST' })).status, 405);
});

test('static: path traversal, dotfiles, symlinks out and server code are all refused', async () => {
  for (const path of [
    '/shell/../secret.txt',
    '/shell/%2e%2e/secret.txt',
    '/shell/..%2fsecret.txt',
    '/shell/%2e%2e%2fsecret.txt',
    '/shell/..%5csecret.txt',
    '/shell/....//secret.txt',
    '/shell//etc/passwd',
    '/shell/%00',
    '/shell/main.mjs%00.html',
    '/shell/%zz',
    '/shell/.env',
    '/shell/link.txt',
    '/plugins/hello/server.mjs',
    '/plugins/../secret.txt',
    '/plugins/hello/../../secret.txt',
    '/secret.txt',
    '/data/users',
  ]) {
    const res = await raw(base, path);
    assert.ok([400, 404].includes(res.status), `${path} → ${res.status}`);
    assert.ok(!res.text.includes('outside every mount') && !res.text.includes('SECRET') && !res.text.includes('registerServer'), path);
  }
  assert.equal(safeSegments('/a/b.txt').join('/'), 'a/b.txt');
  for (const bad of ['/../x', '/a/./b', '/a//b', '/.git/config', '/a\\b', '/c:/x', '/node_modules/x.js', '/x/server/y.mjs', '/x/a.test.mjs', '/package.json']) {
    assert.equal(safeSegments(bad), null, bad);
  }
});

test('cross-site writes are refused; same-origin and non-browser writes pass', async () => {
  const cross = await api('/api/projects', { method: 'POST', body: { name: 'Evil' }, headers: { origin: 'https://evil.example' } });
  assert.equal(cross.status, 403);
  const fetchSite = await api('/api/projects', { method: 'POST', body: { name: 'Evil' }, headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(fetchSite.status, 403);
  const same = await api('/api/projects', { method: 'POST', body: { name: 'Same origin' }, headers: { origin: base } });
  assert.equal(same.status, 201);
  assert.equal(same.headers.get('access-control-allow-origin'), null);
  const read = await api('/api/projects', { headers: { origin: 'https://evil.example' } });
  assert.equal(read.headers.get('access-control-allow-origin'), null, 'no CORS grant, so the browser hides the response');
});

test('tokens: sign-in required, users see only their own projects', async (t) => {
  const tokens = parseTokens('amy-token-0123456789:amy,bob-token-0123456789:bob');
  const secured = await makeApp({ tokens, allowedOrigins: ['https://ide.example'] });
  const { url } = await secured.listen({ port: 0 });
  t.after(() => secured.close());
  const as = (token) => ({ authorization: `Bearer ${token}` });

  assert.equal((await api('/api/health', { url })).status, 200);
  assert.equal((await api('/api/projects', { url })).status, 401);
  assert.equal((await api('/api/projects', { url, headers: as('wrong-token-0123456789') })).status, 401);
  assert.equal((await api('/api/actions/projects.list', { url, method: 'POST' })).status, 401);
  assert.equal((await api('/api/projects', { url, headers: { 'x-ab-user': 'amy' } })).status, 401, 'the user header is not trusted by default');

  await api('/api/projects', { url, method: 'POST', body: { name: 'Amys App' }, headers: as('amy-token-0123456789') });
  assert.equal((await api('/api/projects', { url, headers: as('amy-token-0123456789') })).json.projects.length, 1);
  assert.deepEqual((await api('/api/projects', { url, headers: as('bob-token-0123456789') })).json.projects, []);
  assert.equal((await api('/api/projects/amys-app', { url, headers: as('bob-token-0123456789') })).status, 404);
  assert.equal((await api('/api/me', { url, headers: { cookie: 'x=1; ab_token=bob-token-0123456789' } })).json.user.id, 'bob');

  const pre = await api('/api/projects', { url, method: 'OPTIONS', headers: { origin: 'https://ide.example', 'access-control-request-method': 'POST' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), 'https://ide.example');
  const denied = await api('/api/projects', { url, method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
  const allowed = await api('/api/projects', { url, method: 'POST', body: { name: 'Cross' }, headers: { ...as('amy-token-0123456789'), origin: 'https://ide.example' } });
  assert.equal(allowed.status, 201);

  assert.throws(() => parseTokens('short:amy'), /16 characters/);
});

test('a trusted proxy header names the user when enabled', async (t) => {
  const proxied = await makeApp({ trustUserHeader: true });
  const { url } = await proxied.listen({ port: 0 });
  t.after(() => proxied.close());
  assert.equal((await api('/api/me', { url })).status, 401);
  assert.equal((await api('/api/me', { url, headers: { 'x-ab-user': 'customer-7' } })).json.user.id, 'customer-7');
});

test('rate limiting: 429 with Retry-After, writes limited separately per user', async (t) => {
  const tight = await makeApp({ rateLimit: 5, rateLimitWrites: 2 });
  const { url } = await tight.listen({ port: 0 });
  t.after(() => tight.close());
  assert.equal((await api('/api/projects', { url, method: 'POST', body: { name: 'One' } })).status, 201);
  assert.equal((await api('/api/projects', { url, method: 'POST', body: { name: 'Two' } })).status, 201);
  const third = await api('/api/projects', { url, method: 'POST', body: { name: 'Three' } });
  assert.equal(third.status, 429);
  assert.equal(third.json.error.code, 'rate_limited');
  assert.ok(Number(third.headers.get('retry-after')) >= 1);
  assert.equal((await api('/api/projects', { url })).status, 200);
  assert.equal((await api('/api/projects', { url })).status, 200);
  const sixth = await api('/api/projects', { url });
  assert.equal(sixth.status, 429);
  assert.equal(sixth.headers.get('ratelimit-remaining'), '0');
  assert.equal((await api('/shell/', { url })).status, 200, 'static files have their own budget');
});

test('rate limiter windows reset and memory stays bounded', () => {
  let t = 0;
  const limiter = createRateLimiter({ limit: 2, windowMs: 1000, maxKeys: 3, now: () => t });
  assert.equal(limiter.take('a').ok, true);
  assert.equal(limiter.take('a').ok, true);
  assert.equal(limiter.take('a').ok, false);
  assert.equal(limiter.take('b').ok, true);
  t = 1001;
  assert.equal(limiter.take('a').ok, true);
  for (const key of ['c', 'd', 'e', 'f', 'g']) limiter.take(key);
  assert.ok(limiter.size <= 3);
  assert.equal(createRateLimiter({ limit: 0 }).take('x').ok, true);
});

test('refuses to listen beyond this machine without sign-in', async () => {
  const open = await makeApp();
  await assert.rejects(open.listen({ port: 0, host: '0.0.0.0' }), /without sign-in/);
  const allowed = await makeApp({ allowOpen: true });
  await allowed.listen({ port: 0, host: '0.0.0.0' });
  await allowed.close();
});

test('config comes from the environment', () => {
  const config = loadConfig({ AB_PORT: '5001', AB_HOST: '0.0.0.0', AB_DATA_DIR: '/tmp/ab', AB_TOKENS: 'a-very-long-token-000:amy', AB_RATE_LIMIT: '0', AB_ALLOWED_ORIGINS: 'https://a, https://b', AB_DISABLED_PLUGINS: 'x' });
  assert.equal(config.port, 5001);
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.dataDir, '/tmp/ab');
  assert.equal(config.tokens.get('a-very-long-token-000'), 'amy');
  assert.equal(config.rateLimit, 0);
  assert.deepEqual(config.allowedOrigins, ['https://a', 'https://b']);
  assert.deepEqual(config.disabledPlugins, ['x']);
  assert.equal(loadConfig({}).port, 4780);
  assert.equal(loadConfig({}).host, '127.0.0.1');
  assert.throws(() => loadConfig({ AB_PORT: 'abc' }), /integer/);
  assert.throws(() => loadConfig({ AB_PORT: '70000' }), /integer/);
});

test('router: specificity, wildcards, 405 and bad registrations', () => {
  const router = createRouter();
  const h = () => {};
  router.add('GET', '/api/things/:id', h);
  router.add('GET', '/api/things/special', h);
  router.add('POST', '/api/things/:id/run', h);
  router.add('GET', '/api/files/*path', h);
  assert.equal(router.match('GET', '/api/things/special').route.path, '/api/things/special');
  assert.deepEqual(router.match('GET', '/api/things/a%20b').params, { id: 'a b' });
  assert.equal(router.match('HEAD', '/api/things/7').route.method, 'GET');
  assert.deepEqual(router.match('DELETE', '/api/things/7'), { allowed: ['GET'] });
  assert.deepEqual(router.match('GET', '/api/files/a/b').params, { path: 'a/b' });
  assert.equal(router.match('GET', '/api/nothing'), null);
  assert.equal(router.match('GET', '/api/things/%zz'), null);
  assert.throws(() => router.add('GET', '/api/things/:other', h), (e) => e.code === 'duplicate_route');
  assert.throws(() => router.add('TRACE', '/x', h), (e) => e.code === 'invalid_route');
  assert.throws(() => router.add('GET', 'x', h), (e) => e.code === 'invalid_route');
  assert.throws(() => router.add('GET', '/a/../b', h), (e) => e.code === 'invalid_route');
  assert.throws(() => router.add('GET', '/a/*rest/b', h), (e) => e.code === 'invalid_route');
  assert.throws(() => router.add('GET', '/x'), (e) => e.code === 'invalid_route');
  const dispose = router.add('GET', '/gone', h);
  dispose();
  assert.equal(router.match('GET', '/gone'), null);
});
