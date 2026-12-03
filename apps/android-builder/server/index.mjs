#!/usr/bin/env node
// Android Builder server. Runs on its own: its own port, its own HTTP server,
// configuration from the environment, nothing imported from outside
// apps/android-builder. Serves the IDE shell and plugins as static files and
// the API under /api.
//
//   node apps/android-builder/server/index.mjs
//
// Environment (all optional):
//   AB_PORT=4780  AB_HOST=127.0.0.1  AB_DATA_DIR=<server>/.data
//   AB_TOKENS=token:user,...   API tokens (Authorization: Bearer). Unset = single-user mode.
//   AB_TRUST_USER_HEADER=1     trust x-ab-user from an authenticating reverse proxy
//   AB_TRUST_PROXY=1           believe X-Forwarded-For for rate limiting
//   AB_ALLOWED_ORIGINS=https://a,https://b   other origins allowed to call the API
//   AB_RATE_LIMIT=600  AB_RATE_LIMIT_WRITES=120  AB_RATE_LIMIT_STATIC=3000   per minute, 0 = off
//   AB_MAX_BODY_BYTES=8388608  AB_MAX_PROJECTS=200
//   AB_SHELL_DIR  AB_PLUGINS_DIR  AB_CORE_DIR  AB_ENGINE_DIR  AB_FRAMEWORK_UI_DIR
//   AB_DISABLED_PLUGINS=a,b  AB_CSP=...  AB_FRAME_ANCESTORS='self'  AB_HSTS=1
//   AB_ALLOW_OPEN=1            allow single-user mode on a non-loopback address

import { createServer as createHttpServer } from 'node:http';
import { existsSync, realpathSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorBody, httpError, isPlainObject, readJsonBody, send, toErrorResponse } from './lib/http.mjs';
import {
  checkOrigin, clientAddress, corsHeaders, createAuthenticator, createRateLimiter, parseTokens, rateHeaders, securityHeaders,
} from './lib/security.mjs';
import { createStatic } from './lib/static.mjs';
import { createServerHost, loadPluginServers, loadRouteFiles, PLUGIN_ID } from './router.mjs';
import { createProjectStore, loadDocs } from './store/index.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULE_ROOT = resolve(HERE, '..');
export const SERVER_NAME = 'android-builder';
export const SERVER_VERSION = '1.0.0';

const int = (value, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) => {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Expected an integer between ${min} and ${max}, got "${value}"`);
  return n;
};
const flag = (value) => /^(1|true|yes|on)$/i.test(String(value ?? ''));
const list = (value) => String(value ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** Read the server's configuration from environment variables. */
export function loadConfig(env = process.env) {
  const dir = (name, fallback) => resolve(env[name] || fallback);
  // The IDE loads the framework stylesheet from /framework/ui: inside the repo
  // that is the framework's own folder, a peeled copy carries it in the module.
  const bundledUi = join(MODULE_ROOT, 'framework', 'ui');
  return {
    port: int(env.AB_PORT ?? env.PORT, 4780, { max: 65535 }),
    host: env.AB_HOST || '127.0.0.1',
    dataDir: dir('AB_DATA_DIR', join(HERE, '.data')),
    shellDir: dir('AB_SHELL_DIR', join(MODULE_ROOT, 'shell')),
    pluginsDir: dir('AB_PLUGINS_DIR', join(MODULE_ROOT, 'plugins')),
    coreDir: dir('AB_CORE_DIR', join(MODULE_ROOT, 'core')),
    engineDir: dir('AB_ENGINE_DIR', join(MODULE_ROOT, 'engine')),
    frameworkUiDir: dir('AB_FRAMEWORK_UI_DIR', existsSync(bundledUi) ? bundledUi : resolve(MODULE_ROOT, '..', '..', 'framework', 'ui')),
    routesDir: join(HERE, 'routes'),
    tokens: parseTokens(env.AB_TOKENS),
    trustUserHeader: flag(env.AB_TRUST_USER_HEADER),
    trustProxy: flag(env.AB_TRUST_PROXY),
    allowedOrigins: list(env.AB_ALLOWED_ORIGINS),
    rateLimit: int(env.AB_RATE_LIMIT, 600),
    rateLimitWrites: int(env.AB_RATE_LIMIT_WRITES, 120),
    rateLimitStatic: int(env.AB_RATE_LIMIT_STATIC, 3000),
    maxBodyBytes: int(env.AB_MAX_BODY_BYTES, 8 * 1024 * 1024, { min: 1024 }),
    maxProjectsPerUser: int(env.AB_MAX_PROJECTS, 200, { min: 1 }),
    disabledPlugins: list(env.AB_DISABLED_PLUGINS),
    csp: env.AB_CSP || undefined,
    frameAncestors: env.AB_FRAME_ANCESTORS || "'self'",
    hsts: flag(env.AB_HSTS),
    allowOpen: flag(env.AB_ALLOW_OPEN),
  };
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// Settings a client may know about. Paths, tokens and limits stay on the server.
const publicConfig = (config) => ({ name: SERVER_NAME, version: SERVER_VERSION, multiUser: !config.open });

/**
 * Build the server without listening.
 * @param {object} [options] any loadConfig() field, plus:
 * @param {object} [options.store] a project store (default: one on options.dataDir)
 * @param {(req) => (string|{id:string}|null|Promise)} [options.authenticate] custom sign-in check
 * @param {object} [options.log]
 * @returns {Promise<{ handler, host, store, config, plugins, listen, close }>}
 */
export async function createApp(options = {}) {
  const config = { ...loadConfig(options.env ?? {}), ...options };
  if (!(config.tokens instanceof Map)) config.tokens = new Map(Object.entries(config.tokens || {}));
  config.open = !options.authenticate && config.tokens.size === 0 && !config.trustUserHeader;
  const log = options.log ?? console;
  const store = options.store ?? createProjectStore({
    dataDir: config.dataDir,
    docs: options.docs ?? await loadDocs(),
    maxDocBytes: config.maxBodyBytes,
    maxProjectsPerUser: config.maxProjectsPerUser,
  });
  const host = createServerHost({ store, config: Object.freeze(publicConfig(config)), log, settingsDir: join(config.dataDir, 'settings') });

  const identify = createAuthenticator({ authenticate: options.authenticate, tokens: config.tokens, trustUserHeader: config.trustUserHeader });
  const baseHeaders = securityHeaders({ csp: config.csp, frameAncestors: config.frameAncestors, hsts: config.hsts });
  const limits = {
    api: createRateLimiter({ limit: config.rateLimit }),
    writes: createRateLimiter({ limit: config.rateLimitWrites }),
    static: createRateLimiter({ limit: config.rateLimitStatic }),
  };
  const mounts = [
    { prefix: '/shell', dir: config.shellDir },
    { prefix: '/plugins', dir: config.pluginsDir },
    { prefix: '/core', dir: config.coreDir },
    { prefix: '/engine', dir: config.engineDir },
    { prefix: '/framework/ui', dir: config.frameworkUiDir },
    ...(options.staticMounts ?? []),
  ];
  const serveStatic = createStatic(mounts);

  // Built-in routes. Everything else comes from routes/*.mjs and plugins.
  host.routes.add('GET', '/api/health', () => ({ ok: true, name: SERVER_NAME, version: SERVER_VERSION, uptime: Math.round(process.uptime()) }), {
    public: true, description: 'Is the server up',
  });
  host.routes.add('GET', '/api/routes', () => host.routes.describe(), { description: 'Every API route' });
  host.routes.add('GET', '/api/plugins', () => host.plugins.list(), { description: 'Installed plugins and whether their server side loaded' });
  host.routes.add('GET', '/api/me', ({ user }) => ({ user: { id: user.id, name: user.name ?? user.id }, ...publicConfig(config) }), { description: 'Who is signed in' });

  await loadRouteFiles(host, config.routesDir);
  const plugins = await loadPluginServers(host, config.pluginsDir, { disabled: config.disabledPlugins });

  // The plugin index the browser loader reads: every folder with a plugin.json.
  async function pluginIndex() {
    const names = await readdir(config.pluginsDir, { withFileTypes: true }).catch(() => []);
    const ids = [];
    for (const d of names) {
      if (!d.isDirectory() || !PLUGIN_ID.test(d.name) || config.disabledPlugins.includes(d.name)) continue;
      const manifest = await readFile(join(config.pluginsDir, d.name, 'plugin.json'), 'utf8').then(JSON.parse).catch(() => null);
      if (isPlainObject(manifest) && manifest.id === d.name && manifest.enabled !== false) ids.push(d.name);
    }
    return { plugins: ids.sort() };
  }

  const limited = (limiter, key, extraHeaders) => {
    const verdict = limiter.take(key);
    Object.assign(extraHeaders, rateHeaders(verdict));
    if (!verdict.ok) throw httpError(429, 'rate_limited', 'Too many requests. Try again shortly.');
  };

  async function handleApi(req, res, url, extraHeaders) {
    const method = req.method;
    const address = clientAddress(req, config);
    Object.assign(extraHeaders, { 'cache-control': 'no-store' }, corsHeaders(req, config));

    if (method === 'OPTIONS') {
      // Preflight: only allow-listed origins get CORS headers; others get a bare 204 the browser rejects.
      limited(limits.api, `ip:${address}`, extraHeaders);
      return { status: 204 };
    }
    // Before sign-in, limit by address so guessing tokens is throttled too.
    limited(limits.api, `ip:${address}`, extraHeaders);
    checkOrigin(req, config);

    const found = host.router.match(method, url.pathname);
    if (!found) throw httpError(404, 'not_found', 'There is no such API route');
    if (found.allowed) {
      extraHeaders.allow = found.allowed.join(', ');
      throw httpError(405, 'method_not_allowed', `${method} is not supported here`);
    }
    const { route, params } = found;

    let user = null;
    if (!route.public) {
      user = await identify(req);
      if (typeof user?.id !== 'string' || user.id === '') throw httpError(401, 'unauthorized', 'Sign in to use the Android Builder');
      if (WRITE_METHODS.has(method)) limited(limits.writes, `user:${user.id}`, extraHeaders);
    }

    let body;
    if (WRITE_METHODS.has(method) && method !== 'DELETE') body = await readJsonBody(req, Math.min(route.maxBodyBytes ?? config.maxBodyBytes, config.maxBodyBytes));
    else req.resume();

    let out;
    try {
      out = await route.handler({
        method, path: url.pathname, params, query: Object.fromEntries(url.searchParams), headers: req.headers, body,
        user, projects: user ? store.forUser(user) : null, store, host, request: req, response: res,
      });
    } catch (e) {
      const failure = toErrorResponse(e);
      if (failure.status >= 500) log.error?.(`[android-builder] ${route.id} (${route.plugin}) failed:`, e);
      return failure;
    }
    if (res.writableEnded || res.headersSent) return null; // the handler answered by itself (downloads, streams)
    if (out === undefined) return { status: 204 };
    if (isPlainObject(out) && Number.isInteger(out.status) && Object.keys(out).every((k) => k === 'status' || k === 'headers' || k === 'body')) return out;
    return { status: 200, body: out };
  }

  async function handler(req, res) {
    const extraHeaders = {};
    for (const [name, value] of Object.entries(baseHeaders)) res.setHeader(name, value);
    let response;
    try {
      let url;
      try {
        url = new URL(req.url, 'http://android-builder.local');
      } catch {
        throw httpError(400, 'bad_request', 'Bad request URL');
      }
      // Tolerate the console-style prefix so the same clients work mounted or standalone.
      if (url.pathname === '/api/android-builder' || url.pathname.startsWith('/api/android-builder/')) url.pathname = `/api${url.pathname.slice('/api/android-builder'.length)}`;
      const { pathname } = url;

      if (pathname === '/api' || pathname.startsWith('/api/')) {
        response = await handleApi(req, res, url, extraHeaders);
      } else if (pathname === '/' || pathname === '/index.html') {
        response = { status: 302, headers: { location: '/shell/' } };
      } else if (pathname === '/plugins/index.json' && (req.method === 'GET' || req.method === 'HEAD')) {
        response = { status: 200, headers: { 'cache-control': 'no-cache' }, body: await pluginIndex() };
      } else {
        limited(limits.static, `ip:${clientAddress(req, config)}`, {});
        if (await serveStatic(req, res, pathname)) return;
        response = { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: 'Not found\n' };
      }
    } catch (e) {
      response = toErrorResponse(e);
      if (response.status >= 500) log.error?.('[android-builder] request failed:', e);
    }
    if (!response) return;
    try {
      send(res, { ...response, headers: { ...extraHeaders, ...(response.headers || {}) } }, { head: req.method === 'HEAD' });
    } catch (e) {
      log.error?.('[android-builder] could not send the response:', e);
      res.destroy();
    }
  }

  let server;
  return {
    handler,
    host,
    store,
    config,
    plugins,
    /** Start listening. Resolves with `{ port, host, url }`. */
    listen({ port = config.port, host: hostname = config.host } = {}) {
      // Without sign-in every caller is the same user, so only this machine may connect unless that is asked for.
      if (config.open && !LOOPBACK.has(hostname) && !config.allowOpen) {
        return Promise.reject(new Error(`Refusing to listen on ${hostname} without sign-in. Set AB_TOKENS, or AB_TRUST_USER_HEADER=1 behind an authenticating proxy, or AB_ALLOW_OPEN=1 to accept the risk.`));
      }
      server = createHttpServer({ requestTimeout: 60_000, headersTimeout: 15_000, keepAliveTimeout: 5_000 }, (req, res) => {
        handler(req, res).catch((e) => {
          log.error?.('[android-builder] unhandled request error:', e);
          if (!res.headersSent) send(res, { status: 500, body: errorBody('internal_error', 'The server could not handle this request') });
          else res.destroy();
        });
      });
      server.on('clientError', (_e, socket) => {
        if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      });
      return new Promise((done, reject) => {
        server.once('error', reject);
        server.listen(port, hostname, () => {
          server.off('error', reject);
          const actual = server.address().port;
          done({ port: actual, host: hostname, url: `http://${hostname.includes(':') ? `[${hostname}]` : hostname}:${actual}` });
        });
      });
    },
    close() {
      return new Promise((done) => {
        if (!server) return done();
        server.close(() => done());
        server.closeAllConnections?.();
        server = undefined;
      });
    },
    get server() {
      return server;
    },
  };
}

const isMain = () => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
};

if (isMain()) {
  try {
    const app = await createApp({ env: process.env });
    const { url } = await app.listen();
    const failed = app.plugins.filter((p) => p.status === 'failed');
    console.log(`[android-builder] listening on ${url} (data: ${app.config.dataDir}, project rules: ${app.store.docs.source})`);
    console.log(`[android-builder] ${app.host.routes.list().length} routes, ${app.host.actions.list().length} actions, ${app.plugins.filter((p) => p.server).length} plugin server modules`);
    for (const p of failed) console.warn(`[android-builder] plugin "${p.id}" did not load: ${p.error}`);
    if (app.config.open) console.warn('[android-builder] single-user mode: no sign-in configured (AB_TOKENS). Every caller shares one set of projects.');
    const stop = (signal) => {
      console.log(`[android-builder] ${signal}, shutting down`);
      app.close().then(() => process.exit(0));
      setTimeout(() => process.exit(1), 5000).unref();
    };
    process.on('SIGINT', () => stop('SIGINT'));
    process.on('SIGTERM', () => stop('SIGTERM'));
  } catch (e) {
    console.error(`[android-builder] could not start: ${e?.message || e}`);
    process.exit(1);
  }
}
