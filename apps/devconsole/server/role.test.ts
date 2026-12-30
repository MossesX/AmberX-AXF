/**
 * server-role@1 (role.ts): which parts of the console's server start, from AXF_ROLE.
 *
 *   npx -y tsx apps/devconsole/server/role.test.ts
 *
 * The rules first, then the real server: main.ts is started twice as its own process (no database, no file service,
 * a test wall secret), once with AXF_ROLE unset and once with AXF_ROLE=backend, and asked over HTTP. Nothing is
 * written anywhere; both processes are stopped at the end.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BACKEND_URL_ENV, HEALTHZ_PATH, ROLE_ENV, ROLE_FRAME, SERVER_ROLES, backendUrl, healthzAnswer, partsOf, pathOfUrl, serverParts, serverRole } from './role';
import { HOST_ENV, MCP_PATH, wallSign } from './host';
import { ROUTES, routeOf } from '../../../framework/core/amberx-access';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
let failed = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = '') => { if (ok) passed++; else failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : ` (${detail})`}`); };
const envOf = (o: Record<string, string>) => (n: string) => o[n];

/* ------------------------------------------------------------------ the rules */
check('the contract names stay as other steps rely on them', ROLE_ENV === 'AXF_ROLE' && HEALTHZ_PATH === '/healthz' && MCP_PATH === '/mcp' && SERVER_ROLES.join(',') === 'all,backend,console' && BACKEND_URL_ENV === 'AXF_BACKEND_URL');
check('unset is "all"', serverRole(envOf({})) === 'all');
check('blank is "all"', serverRole(envOf({ AXF_ROLE: '  ' })) === 'all');
check('"all" is "all"', serverRole(envOf({ AXF_ROLE: 'all' })) === 'all');
check('"backend" is the back end (case and spaces aside)', serverRole(envOf({ AXF_ROLE: 'backend' })) === 'backend' && serverRole(envOf({ AXF_ROLE: ' BackEnd ' })) === 'backend');
let thrown = '';
try { serverRole(envOf({ AXF_ROLE: 'frontend' })); } catch (e) { thrown = (e as Error).message; }
check('an unknown role stops the start, naming what it takes', /frontend/.test(thrown) && /all or backend or console/.test(thrown), thrown);
const all = partsOf('all');
check('"all" is today\'s server: page, stores and /mcp, and no extra address', all.page && all.stores && all.mcp && !all.healthz);
const back = partsOf('backend');
check('"backend" starts the stores and /mcp and /healthz, and no page', !back.page && back.stores && back.mcp && back.healthz);
const con = serverParts(envOf({ AXF_ROLE: 'console', AXF_BACKEND_URL: 'http://axf-backend:7310/' }));
check('"console" serves the page and passes everything else to the back end: no store, no /mcp of its own', con.role === 'console' && con.page && !con.stores && !con.mcp && con.healthz && con.backend === 'http://axf-backend:7310');
check('AXF_BACKEND_URL alone makes the console role (its undo is unsetting it)', serverRole(envOf({ AXF_BACKEND_URL: 'http://axf-backend:7310' })) === 'console' && serverRole(envOf({ AXF_BACKEND_URL: ' ' })) === 'all');
check('with AXF_ROLE=backend or all the address is not used', serverParts(envOf({ AXF_ROLE: 'backend', AXF_BACKEND_URL: 'http://x:1' })).backend === '' && serverParts(envOf({ AXF_ROLE: 'all', AXF_BACKEND_URL: 'http://x:1' })).stores);
let noUrl = '';
try { serverParts(envOf({ AXF_ROLE: 'console' })); } catch (e) { noUrl = (e as Error).message; }
check('"console" without AXF_BACKEND_URL stops the start, naming it', /AXF_BACKEND_URL/.test(noUrl), noUrl);
const badUrls = ['ftp://x:1', 'http://user:pw@x:1', 'http://x:1/api', 'x:1'].filter((u) => { try { backendUrl(envOf({ AXF_BACKEND_URL: u })); return true; } catch { return false; } });
check('AXF_BACKEND_URL is an address alone (no path, no user or password, http or https)', badUrls.length === 0 && backendUrl(envOf({ AXF_BACKEND_URL: 'https://axf-backend' })) === 'https://axf-backend', badUrls.join(' '));
check('serverParts asks the environment', serverParts(envOf({ AXF_ROLE: 'backend' })).role === 'backend' && serverParts(envOf({})).role === 'all');
check('a URL\'s path drops its query', pathOfUrl('/healthz?x=1') === '/healthz' && pathOfUrl(undefined) === '/' && pathOfUrl('') === '/');
const h = healthzAnswer('backend', 'GET', 'abc123');
const hb = JSON.parse(h.body);
check('/healthz answers 200 with the role', h.status === 200 && hb.$axf === ROLE_FRAME && hb.ok === true && hb.role === 'backend' && hb.sha === 'abc123');
check('/healthz is read with GET only', healthzAnswer('backend', 'POST').status === 405 && healthzAnswer('backend', 'HEAD').status === 200);
check('the answer is never cached', h.headers['cache-control'] === 'no-store');

/* ------------------------------------------------------------------ main.ts uses it, and changes nothing else */
const mainText = readFileSync(resolve(here, 'main.ts'), 'utf8');
check('main.ts asks role.ts which parts to start', /const parts = serverParts\(env\);/.test(mainText));
check('main.ts hands the page to the host only when the role serves it', /\.\.\.\(parts\.page \? \{ page: files\.page \} : \{\}\)/.test(mainText) && mainText.split('page: files.page').length === 2);
check('main.ts answers /healthz only where the role has it', /if \(parts\.healthz && pathOfUrl\(req\.url\) === HEALTHZ_PATH\)/.test(mainText));
check('/healthz says who may use it (amberx-access@1): anyone, read only, answered by the back end and never by the host', ROUTES.some((r) => r.path === HEALTHZ_PATH && r.who === 'anyone' && r.at === 'backend' && r.methods.join() === 'GET,HEAD') && routeOf(HEALTHZ_PATH, 'host') === null);
check('role.ts reads no file, database or network', !/from 'node:|import\(/.test(readFileSync(resolve(here, 'role.ts'), 'utf8')));

/* ------------------------------------------------------------------ the real server, in both roles */
const SECRET = 'role-test-wall-secret-0123456789abcdef';
const DOMAIN = 'role-test.local';
const freePort = () => new Promise<number>((ok, no) => { const s = createServer(); s.once('error', no); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); }); });
const ask = (port: number, method: string, path: string, headers: Record<string, string> = {}, body = '') => new Promise<{ status: number; type: string; body: string }>((ok, no) => {
  const r = request({ host: '127.0.0.1', port, method, path, headers: { host: DOMAIN, ...headers, ...(body ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) } : {}) } }, (res) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => ok({ status: res.statusCode ?? 0, type: String(res.headers['content-type'] ?? ''), body: Buffer.concat(chunks).toString('utf8') }));
  });
  r.on('error', no);
  r.end(body || undefined);
});
const owner = () => { const ts = Math.floor(Date.now() / 1000); return { 'x-auth-via': 'session', 'x-auth-user': 'brett', 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, 'brett', 'admin', '*', DOMAIN, ts), accept: 'text/html' }; };

async function start(role: string | null): Promise<{ port: number; proc: ChildProcess; out: () => string }> {
  const port = await freePort();
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', [HOST_ENV.port]: String(port), [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.domain]: DOMAIN, [HOST_ENV.sha]: 'roletest' };
  if (role !== null) env[ROLE_ENV] = role;
  // the same loader this test runs under (tsx), so main.ts runs from its source as it is
  const proc = spawn(process.execPath, [...process.execArgv, resolve(here, 'main.ts')], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  proc.stdout!.on('data', (c: Buffer) => { out += c.toString(); });
  proc.stderr!.on('data', (c: Buffer) => { out += c.toString(); });
  const until = Date.now() + 60_000;
  while (Date.now() < until && !/amberx-shell@1 on :/.test(out) && proc.exitCode === null) await new Promise((r) => setTimeout(r, 200));
  return { port, proc, out: () => out };
}

async function exitsWith(role: string): Promise<{ code: number | null; out: string }> {
  const s = await start(role);
  const until = Date.now() + 30_000;
  while (Date.now() < until && s.proc.exitCode === null) await new Promise((r) => setTimeout(r, 100));
  if (s.proc.exitCode === null) s.proc.kill('SIGKILL');
  return { code: s.proc.exitCode, out: s.out() };
}

const procs: ChildProcess[] = [];
try {
  const today = await start(null);
  procs.push(today.proc);
  check('AXF_ROLE unset: the server starts as it does today', /amberx-shell@1 on :\d+ \(/.test(today.out()) && !/role /.test(today.out()), today.out().slice(-400));
  const page = await ask(today.port, 'GET', '/', owner());
  check('AXF_ROLE unset: / is the page', page.status === 200 && /text\/html/.test(page.type) && /<html/i.test(page.body), `${page.status} ${page.type}`);
  check('AXF_ROLE unset: /main.mjs is served', (await ask(today.port, 'GET', '/main.mjs', owner())).status === 200);
  check('AXF_ROLE unset: no /healthz is added', (await ask(today.port, 'GET', '/healthz')).status !== 200);
  check('AXF_ROLE unset: /api/health still answers', (await ask(today.port, 'GET', '/api/health')).status === 200);

  const be = await start('backend');
  procs.push(be.proc);
  check('AXF_ROLE=backend: the same server starts, saying its role', /role backend: the stores, their routes and \/mcp, no page/.test(be.out()) && /amberx-shell@1 on :\d+ as backend/.test(be.out()), be.out().slice(-400));
  const hz = await ask(be.port, 'GET', '/healthz');
  const hzBody = (() => { try { return JSON.parse(hz.body); } catch { return {}; } })();
  check('AXF_ROLE=backend: GET /healthz answers 200 and says the role, with no session', hz.status === 200 && hzBody.role === 'backend' && hzBody.ok === true, `${hz.status} ${hz.body}`);
  check('AXF_ROLE=backend: GET /healthz?probe=1 answers the same', (await ask(be.port, 'GET', '/healthz?probe=1')).status === 200);
  check('AXF_ROLE=backend: POST /healthz is refused', (await ask(be.port, 'POST', '/healthz', {}, '{}')).status === 405);
  const bePage = await ask(be.port, 'GET', '/', owner());
  check('AXF_ROLE=backend: / is not the page (the shell as data)', !/<html/i.test(bePage.body) && /json/.test(bePage.type), `${bePage.status} ${bePage.type} ${bePage.body.slice(0, 120)}`);
  check('AXF_ROLE=backend: the page\'s script, stylesheets and fonts are not served', (await Promise.all(['/main.mjs', '/axf.css', '/desktop.css', '/page-errors.mjs'].map((p) => ask(be.port, 'GET', p, owner())))).every((r) => r.status !== 200));
  const shellView = await ask(be.port, 'GET', '/api/shell', owner());
  check('AXF_ROLE=backend: the shell\'s routes answer the owner (/api/shell)', shellView.status === 200 && /json/.test(shellView.type), `${shellView.status} ${shellView.body.slice(0, 160)}`);
  const run = await ask(be.port, 'POST', '/api/shell/run', { ...owner(), origin: `https://${DOMAIN}` }, JSON.stringify({ command: 'amberx.rules.list', input: {} }));
  check('AXF_ROLE=backend: the rules store answers through its route (amberx.rules.list)', run.status === 200 && /"ok":\s*true/.test(run.body), `${run.status} ${run.body.slice(0, 200)}`);
  check('AXF_ROLE=backend: /api/health still answers', (await ask(be.port, 'GET', '/api/health')).status === 200);
  const mcp = await ask(be.port, 'POST', '/mcp', {}, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  check('AXF_ROLE=backend: /mcp is there (no token here, so it says it is not connected, as the console does)', mcp.status === 404 && /not connected to axHub/.test(mcp.body), `${mcp.status} ${mcp.body.slice(0, 160)}`);
  check('AXF_ROLE=backend: a request with no session is still refused', (await ask(be.port, 'GET', '/api/shell')).status === 401);

  const bad = await exitsWith('frontend');
  check('AXF_ROLE=frontend: the server does not start', bad.code === 1 && /could not start: AXF_ROLE="frontend"/.test(bad.out), `${bad.code} ${bad.out.slice(-300)}`);
} finally {
  for (const p of procs) if (p.exitCode === null) p.kill('SIGTERM');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
