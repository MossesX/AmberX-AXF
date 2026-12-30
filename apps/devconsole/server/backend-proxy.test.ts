/**
 * backend-proxy@1 (backend-proxy.ts): the console role serves the page and passes every other call to the back end.
 *
 *   npx -y tsx apps/devconsole/server/backend-proxy.test.ts
 *
 * Three parts:
 *   1. the proxy alone, in this process, in front of a small stand-in back end: method, path, query, headers, body,
 *      status and answer headers pass unchanged; an event stream reaches the browser line by line while it is still
 *      open; a back end that is away answers a plain 503
 *   2. the real thing: the back end is main.ts as AXF_ROLE=backend on a throwaway Postgres 16 and the real file
 *      service (walls-stage.ts), and the console is main.ts as its own process with AXF_BACKEND_URL pointing at it and
 *      no database address. A read and a write for each store go through the console and are found in the back end's
 *      Postgres: file store, accounts, rules store, app registry, settings, skins, screen edits and landing, page
 *      error log. /mcp and /framework/rules answer through both.
 *   3. the back end stopped: the console still serves the page and answers every call with a plain error.
 *
 * Postgres: `AMBERX_WALLS_PG` (an admin address) or a throwaway `postgres:16-alpine` container started with docker.
 * Nothing is written outside the scratch database and folder, both removed at the end.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer as createHttpServer, request, type IncomingMessage, type Server } from 'node:http';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHmac, randomBytes } from 'node:crypto';
import { awayAnswer, createBackendProxy, isPagePath, PROXY_FRAME } from './backend-proxy';
import { HOST_ENV, PAGE_FILES, type HostPage, type HostResponse } from './host';
import { BACKEND_URL_ENV, ROLE_ENV } from './role';
import { RULES_API_PATH } from '../../../framework/core/rules-api';
import { REPO, freePort, stage, type Who } from './walls-stage';

const here = dirname(fileURLToPath(import.meta.url));
let failed = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = '') => { if (ok) passed++; else failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : ` (${detail})`}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const listen = (s: Server): Promise<number> => new Promise((ok) => s.listen(0, '127.0.0.1', () => ok((s.address() as { port: number }).port)));
const closeServer = (s: Server) => new Promise<void>((ok) => { s.closeAllConnections?.(); s.close(() => ok()); });

/* ================================================================== the code says what it does */
const mainText = readFileSync(join(here, 'main.ts'), 'utf8');
const consoleStart = mainText.slice(mainText.indexOf('function startConsole'), mainText.indexOf('async function main'));
check('main.ts starts the console role before anything opens the database', /if \(parts\.role === 'console'\) \{[^}]*startConsole\(parts\); return; \}/.test(mainText) && mainText.indexOf('startConsole(parts); return;') < mainText.indexOf('const sql = await openDatabase();'));
check('the console role opens no store (no database, shell, rules store or accounts in its start)', consoleStart.length > 0 && !/openDatabase\(|createAmberxDb|createAmberxShell|createRulesStore|createAccounts/.test(consoleStart));
check('main.ts mounts GET /framework/rules once, from the real rules store', mainText.split('handleFrameworkRules(').length === 2 && /parts\.stores && pathOfUrl\(req\.url\)\.replace\([^)]*\) === RULES_API_PATH/.test(mainText) && /\{ store: rules \}/.test(mainText));
check('the page\'s own files are the ones the host serves (one list, in host.ts)', PAGE_FILES.every((p) => isPagePath(p)) && isPagePath('/fonts/inter/inter-400.woff2') && !isPagePath('/look.css') && !isPagePath('/api/shell') && !isPagePath('/mcp') && !isPagePath(RULES_API_PATH));
const away = awayAnswer('connection refused');
const awayBody = JSON.parse(String(away.body));
check('the back end away is a plain 503: what happened and what to do', away.status === 503 && awayBody.ok === false && awayBody.code === 'not_available' && /Try again/.test(awayBody.message) && awayBody.via === PROXY_FRAME);

/* ================================================================== 1. the proxy alone */
const SECRET = randomBytes(24).toString('hex');
const PAGE: HostPage = { html: '<!doctype html><html><body>page</body></html>', script: 'export {}', baseCss: ':root{}', desktopCss: '.d{}', errorsScript: '', widgetRules: '', dropdown: '' };
const send = (_req: IncomingMessage, res: import('node:http').ServerResponse, r: HostResponse) => { res.writeHead(r.status, r.headers); res.end(r.body); };
const signedFor = (secret: string, host: string, who: Who): Record<string, string> => {
  if (!who) return {};
  const ts = Math.floor(Date.now() / 1000);
  const [user, role] = who;
  const perms = role === 'admin' ? '*' : '';
  return { 'x-auth-via': 'session', 'x-auth-user': user, 'x-auth-role': role, 'x-auth-perms': perms, 'x-auth-sig': `v1.${ts}.${createHmac('sha256', secret).update(['v1', ts, user, role, perms, host.toLowerCase()].join('|')).digest('hex')}` };
};
interface Got { status: number; headers: Record<string, string | string[] | undefined>; text: string }
const raw = (port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Got> => new Promise((ok, no) => {
  const r = request({ host: '127.0.0.1', port, method, path, headers: { ...headers, ...(body !== undefined ? { 'content-length': String(Buffer.byteLength(body)) } : {}) } }, (res) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => ok({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
  });
  r.on('error', no);
  r.end(body);
});

{
  let seen: { method: string; url: string; headers: Record<string, unknown>; body: string } | null = null;
  let streamEnd: (() => void) | null = null;
  const stand = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      if (req.url === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
        res.write('data: one\n\n');
        streamEnd = () => { res.write('data: two\n\n'); res.end(); };
        return;
      }
      if (req.url === '/api/shell/leave') { res.writeHead(403, { 'content-type': 'application/json' }); res.end('{"ok":false,"code":"not_ready"}'); return; }
      res.writeHead(201, { 'content-type': 'application/json', 'x-from-back': 'yes', 'set-cookie': ['a=1', 'b=2'] });
      res.end(JSON.stringify({ echoed: true }));
    });
  });
  const standPort = await listen(stand);
  const env = (n: string) => ({ [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1' } as Record<string, string>)[n];
  const proxy = createBackendProxy({ backend: `http://127.0.0.1:${standPort}`, page: PAGE, env, send });
  const front = createHttpServer((req, res) => proxy.handle(req, res));
  const frontPort = await listen(front);
  const host = `127.0.0.1:${frontPort}`;

  const w = await raw(frontPort, 'PATCH', '/api/thing/7?x=1&y=two', { host, 'content-type': 'application/json', 'x-auth-user': 'brett', cookie: 'axhub=s', connection: 'keep-alive, x-only-hop', 'x-only-hop': 'drop me' }, '{"a":1}');
  const s1 = seen as typeof seen & object;
  check('a call passes on with its method, path and query', s1?.method === 'PATCH' && s1.url === '/api/thing/7?x=1&y=two', JSON.stringify(s1));
  check('…with its headers as they came (the Host the hub signed, the hub\'s headers, the cookie)', s1?.headers.host === host && s1.headers['x-auth-user'] === 'brett' && s1.headers.cookie === 'axhub=s' && s1.headers['content-type'] === 'application/json');
  check('…but not the headers of one hop', s1?.headers['x-only-hop'] === undefined);
  check('…and its body', s1?.body === '{"a":1}');
  check('the answer comes back with its status, headers (every cookie) and body', w.status === 201 && w.headers['x-from-back'] === 'yes' && Array.isArray(w.headers['set-cookie']) && (w.headers['set-cookie'] as string[]).join() === 'a=1,b=2' && JSON.parse(w.text).echoed === true, `${w.status} ${JSON.stringify(w.headers)}`);

  // an event stream: the first line reaches the browser while the back end still holds it open
  const firstLine = await new Promise<{ at: string; type: string; end: Promise<string> }>((ok, no) => {
    const r = request({ host: '127.0.0.1', port: frontPort, method: 'GET', path: '/api/events', headers: { host, accept: 'text/event-stream' } }, (res) => {
      let text = '';
      let told = false;
      const end = new Promise<string>((done) => res.on('end', () => done(text)));
      res.on('data', (c: Buffer) => { text += c.toString(); if (!told) { told = true; ok({ at: text, type: String(res.headers['content-type']), end }); } });
    });
    r.on('error', no);
    r.end();
    setTimeout(() => no(new Error('no first line in 5 s')), 5000).unref();
  }).catch((e: Error) => ({ at: `(${e.message})`, type: '', end: Promise.resolve('') }));
  check('an event stream is passed on as it comes: the first line arrives while the stream is still open', firstLine.at === 'data: one\n\n' && /event-stream/.test(firstLine.type), JSON.stringify(firstLine.at));
  (streamEnd as (() => void) | null)?.();
  check('…and the rest when the back end sends it', (await firstLine.end) === 'data: one\n\ndata: two\n\n');

  const own = await raw(frontPort, 'GET', '/', { host, accept: 'text/html', ...signedFor(SECRET, host, ['brett', 'admin']) });
  check('the owner gets the page from the console itself', own.status === 200 && own.text === PAGE.html && /text\/html/.test(String(own.headers['content-type'])) && /default-src 'none'/.test(String(own.headers['content-security-policy'])));
  check('…and its script', (await raw(frontPort, 'GET', '/main.mjs', { host, ...signedFor(SECRET, host, ['brett', 'admin']) })).text === PAGE.script);
  const userScript = await raw(frontPort, 'GET', '/main.mjs', { host, ...signedFor(SECRET, host, ['ann', 'user']) });
  check('somebody else\'s page files are the back end\'s to allow: a desktop not open to them gets its refusal', userScript.status === 403 && /not_ready/.test(userScript.text), `${userScript.status} ${userScript.text}`);
  check('…the framework\'s stylesheet goes to anybody signed in, as on the plain pages', (await raw(frontPort, 'GET', '/axf.css', { host, ...signedFor(SECRET, host, ['ann', 'user']) })).text === PAGE.baseCss);

  await closeServer(stand);
  const down = await raw(frontPort, 'POST', '/api/shell/run', { host, 'content-type': 'application/json', ...signedFor(SECRET, host, ['brett', 'admin']) }, '{"command":"amberx.apps"}');
  check('the back end away: a call answers a plain 503, not a crash', down.status === 503 && JSON.parse(down.text).code === 'not_available', `${down.status} ${down.text}`);
  check('…the owner still gets the page', (await raw(frontPort, 'GET', '/', { host, accept: 'text/html', ...signedFor(SECRET, host, ['brett', 'admin']) })).status === 200);
  const health = await raw(frontPort, 'GET', '/api/health', { host });
  check('…and /api/health says the console is up and the back end is not', health.status === 200 && JSON.parse(health.text).backend === 'not_reachable');
  await closeServer(front);
}

/* ================================================================== 2. the real back end and the real console */
const MCP_TOKEN = randomBytes(24).toString('hex');
const OWNER: Who = ['brett', 'admin'];
const s = await stage({ env: { [ROLE_ENV]: 'backend' }, mcpToken: MCP_TOKEN, log: (l) => console.log(`     (${l})`) });
let consoleProc: ChildProcess | null = null;
let consoleSaid = '';
try {
  check('the back end runs as its own process on Postgres (AXF_ROLE=backend)', /as backend/.test(s.consoleLog()), s.consoleLog().slice(-300));
  const cport = await freePort();
  const chost = `127.0.0.1:${cport}`;
  const cbase = `http://${chost}`;
  // no database address, no file service: only the page, the wall's secret and where the back end is
  const cenv: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', [HOST_ENV.port]: String(cport), [HOST_ENV.secret]: s.secret, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'proxy-test', [BACKEND_URL_ENV]: s.base };
  consoleProc = spawn(join(REPO, 'apps/devconsole/node_modules/.bin/tsx'), [join(here, 'main.ts')], { cwd: REPO, env: cenv, stdio: ['ignore', 'pipe', 'pipe'] });
  consoleProc.stdout!.on('data', (c: Buffer) => { consoleSaid += c.toString(); });
  consoleProc.stderr!.on('data', (c: Buffer) => { consoleSaid += c.toString(); });
  for (let i = 0; i < 240 && !/amberx-shell@1 on :/.test(consoleSaid) && consoleProc.exitCode === null; i++) await sleep(250);
  check('the console starts with no database address, as the console role', /amberx-shell@1 on :\d+ as console/.test(consoleSaid) && !Object.keys(cenv).includes(HOST_ENV.database) && !/database ready/.test(consoleSaid), consoleSaid.slice(-400));

  const ask = async (who: Who, method: string, path: string, body?: unknown, headers: Record<string, string> = {}, base = cbase, host = chost) => {
    const text = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const res = await fetch(`${base}${path}`, { method, redirect: 'manual', headers: { accept: 'application/json', ...(text !== undefined ? { 'content-type': 'application/json' } : {}), ...signedFor(s.secret, host, who), ...headers }, ...(text !== undefined ? { body: text } : {}), signal: AbortSignal.timeout(60_000) });
    const out = await res.text();
    let data: Record<string, any> = {};
    try { const v = JSON.parse(out); if (v && typeof v === 'object') data = v; } catch { /* not JSON */ }
    return { status: res.status, type: res.headers.get('content-type') ?? '', text: out, data };
  };
  const run = (command: string, args: Record<string, unknown> = {}, who: Who = OWNER) => ask(who, 'POST', '/api/shell/run', { command, args });
  /** whether a row in the back end's Postgres holds this text (every table in every owner's schema) */
  const inPostgres = async (marker: string): Promise<boolean> => {
    const tables = await s.rows("SELECT table_schema AS s, table_name AS t FROM information_schema.tables WHERE table_schema LIKE 'ax\\_%' AND table_type = 'BASE TABLE'");
    for (const { s: sc, t } of tables) {
      const hit = await s.rows(`SELECT 1 FROM "${sc}"."${t}" x WHERE x::text LIKE $1 LIMIT 1`, [`%${marker}%`]);
      if (hit.length) return true;
    }
    return false;
  };
  const tag = randomBytes(3).toString('hex');

  const page = await ask(OWNER, 'GET', '/', undefined, { accept: 'text/html' });
  check('the console serves the page', page.status === 200 && /text\/html/.test(page.type) && /<html/i.test(page.text), `${page.status} ${page.type}`);
  check('…and its script and stylesheets', (await Promise.all(['/main.mjs', '/axf.css', '/desktop.css'].map((p) => ask(OWNER, 'GET', p)))).every((r) => r.status === 200));
  const view = await ask(OWNER, 'GET', '/api/shell');
  check('the desktop as data comes from the back end through the console', view.status === 200 && Array.isArray(view.data.commands) && view.data.commands.length > 100, `${view.status} ${view.text.slice(0, 160)}`);
  const look = await ask(OWNER, 'GET', '/look.css');
  check('the look in force comes from the back end through the console (/look.css)', look.status === 200 && /text\/css/.test(look.type) && /--fx-/.test(look.text), `${look.status} ${look.text.slice(0, 120)}`);

  // ---- file store
  const fname = `proxy-${tag}.txt`;
  const begun = await run('amberx.files.upload.begin', { owner: 'apps/devconsole', name: fname, size: 5, type: 'text/plain' });
  const put = begun.data.upload ? await ask(OWNER, 'PUT', `${begun.data.upload.url}?offset=0`, 'hello', { 'content-type': 'application/octet-stream' }) : { status: 0, text: '' };
  const finished = begun.data.upload ? await run('amberx.files.upload.finish', { owner: 'apps/devconsole', id: begun.data.upload.id }) : begun;
  check('file store, write: an upload through the console (begin, bytes, finish)', begun.status === 200 && put.status === 200 && finished.status === 200, `${begun.status} ${put.status} ${finished.status} ${finished.text.slice(0, 160)}`);
  const flist = await run('amberx.files.list', { owner: 'apps/devconsole' });
  check('file store, read: the file is listed through the console and its record is in the back end\'s Postgres', flist.status === 200 && JSON.stringify(flist.data.files ?? []).includes(fname) && (await inPostgres(fname)), flist.text.slice(0, 200));

  // ---- accounts: a person seen for the first time gets an account row
  const newcomer = `proxy${tag}`;
  await ask([newcomer, 'user'], 'GET', '/api/shell');
  const accounts = await run('amberx.accounts.list');
  check('accounts, write and read: a newcomer signed in through the console has an account in the back end', JSON.stringify(accounts.data.accounts ?? []).includes(newcomer) && (await inPostgres(newcomer)), accounts.text.slice(0, 200));

  // ---- rules store
  const rtitle = `Proxy rule ${tag}`;
  const proposed = await run('amberx.rules.propose', { from: 'proxy-test', kind: 'add', rule: { title: rtitle, text: `A rule proposed through the console (${tag}).` } });
  const proposals = await run('amberx.rules.proposals');
  check('rules store, write and read: a proposal made through the console is in the back end', proposed.status === 200 && JSON.stringify(proposals.data.proposals ?? []).includes(rtitle) && (await inPostgres(rtitle)), `${proposed.status} ${proposed.text.slice(0, 160)}`);
  const listed = await run('amberx.rules.list');
  check('rules store, read: the rules list answers through the console', listed.status === 200 && listed.data.ok === true);

  // ---- settings
  const minutes = 37 + (parseInt(tag, 16) % 50);
  const set = await run('amberx.settings.set', { owner: 'pipeline', key: 'hangMinutes', value: minutes });
  const changed = await run('pipeline.settings');
  const changedText = JSON.stringify(changed.data);
  check('settings, write and read: a setting changed through the console is changed in the back end', set.status === 200 && changed.status === 200 && changedText.includes(`"value":${minutes}`) && (await inPostgres(`${minutes}`)), `${set.status} ${changed.status} ${minutes} ${changedText.includes(`"value":${minutes}`)} ${set.text.slice(0, 120)}`);

  // ---- skins
  const fav = await run('amberx.skins.favorite', { skin: 'harbor' });
  const skins = await run('amberx.skins.list');
  const harbor = (skins.data.skins ?? []).find((x: { id: string }) => x.id === 'harbor') ?? (skins.data.library?.groups ?? []).flatMap((g: { skins?: unknown[] }) => g.skins ?? []).find((x: any) => x.id === 'harbor');
  check('skins, write and read: a favorite marked through the console is kept in the back end', fav.status === 200 && JSON.stringify(fav.data).includes('"favorite":true') && skins.status === 200, `${fav.status} ${JSON.stringify(harbor ?? {}).slice(0, 160)}`);

  // ---- screen edits and landing
  await run('amberx.edit.on', { app: 'rules' });
  const edited = await run('amberx.edit.collapse', { app: 'rules', piece: 'section:about' });
  const changes = await run('amberx.edit.changes', { app: 'rules' });
  check('screen edits, write and read: a change made in edit mode through the console is in the back end', edited.status === 200 && (changes.data.changes ?? []).length >= 1, `${edited.status} ${edited.text.slice(0, 200)}`);
  await run('amberx.edit.check', { app: 'rules', all: true });
  const landed = await run('amberx.edit.land', { app: 'rules' });
  const landings = await run('amberx.edit.landings', { app: 'rules' });
  check('landing, write and read: the checked change asked to land through the console is a landing in the back end', landed.status === 200 && (landings.data.landings ?? []).length >= 1, `${landed.status} ${landed.text.slice(0, 200)} / ${landings.text.slice(0, 120)}`);

  // ---- page error log
  const perr = `Proxy page error ${tag}`;
  const logged = await run('amberx.page.error', { message: perr });
  const errors = await run('amberx.page.errors');
  check('page error log, write and read: an error logged through the console is a row in the back end', logged.status === 200 && JSON.stringify(errors.data.errors ?? []).includes(perr) && (await inPostgres(perr)), `${logged.status} ${logged.text.slice(0, 160)}`);

  // ---- app registry (last: it removes an app and puts it back)
  const removed = await run('devconsole.uninstall', { confirm: true });
  const available = await run('amberx.app.available');
  const installed = await run('amberx.app.install', { app: 'devconsole' });
  const apps = await run('amberx.apps');
  check('app registry, write and read: an app uninstalled and installed again through the console', removed.status === 200 && JSON.stringify(available.data.available ?? []).includes('devconsole') && installed.status === 200 && (apps.data.apps ?? []).some((a: { id: string }) => a.id === 'devconsole'), `${removed.status} ${removed.text.slice(0, 140)} / ${installed.status} ${installed.text.slice(0, 140)}`);

  // ---- the same rows, asked of the back end directly
  const direct = await s.run(OWNER, 'amberx.page.errors');
  check('the back end itself has what was written through the console', JSON.stringify(direct.data.errors ?? []).includes(perr));

  // ---- /mcp and /framework/rules through both
  const mcpBody = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  const viaConsole = await ask(null, 'POST', '/mcp', mcpBody, { authorization: `Bearer ${MCP_TOKEN}` });
  const viaBack = await s.ask(null, 'POST', '/mcp', mcpBody, { authorization: `Bearer ${MCP_TOKEN}` });
  check('/mcp answers axHub through the console and through the back end, the same tools', viaConsole.status === 200 && viaBack.status === 200 && Array.isArray(viaConsole.data.result?.tools) && JSON.stringify(viaConsole.data.result.tools.map((t: { name: string }) => t.name)) === JSON.stringify(viaBack.data.result?.tools?.map((t: { name: string }) => t.name)), `${viaConsole.status} ${viaConsole.text.slice(0, 160)}`);
  check('/mcp without axHub\'s token is refused through the console as by the back end', (await ask(null, 'POST', '/mcp', mcpBody)).status === 401);
  const rulesConsole = await ask(null, 'GET', `${RULES_API_PATH}?kind=rule`);
  const rulesBack = await s.ask(null, 'GET', `${RULES_API_PATH}?kind=rule`);
  check('GET /framework/rules answers the real rules store through the back end', rulesBack.status === 200 && rulesBack.data.source === 'store' && Array.isArray(rulesBack.data.rules) && rulesBack.data.rules.length > 0, `${rulesBack.status} ${rulesBack.text.slice(0, 160)}`);
  check('…and the same through the console', rulesConsole.status === 200 && rulesConsole.data.version === rulesBack.data.version && rulesConsole.data.rules?.length === rulesBack.data.rules.length);
  check('…asked with the version held, it says nothing changed', (await ask(null, 'GET', `${RULES_API_PATH}?kind=rule&version=${encodeURIComponent(String(rulesBack.data.version))}`)).data.same === true);
  check('…and it is read only', (await ask(null, 'POST', RULES_API_PATH, {})).status === 405);

  // ---- a user while AmberX is closed to users: the back end decides, the console passes its answer on
  const closed = await ask([newcomer, 'user'], 'GET', '/', undefined, { accept: 'text/html' });
  check('a user while AmberX is closed gets the back end\'s plain page, not the desktop', closed.status === 403 && /text\/html/.test(closed.type), `${closed.status} ${closed.type}`);
  check('…and not the desktop\'s script', (await ask([newcomer, 'user'], 'GET', '/main.mjs')).status === 403);
  check('nobody signed in is still refused, through the console', (await ask(null, 'GET', '/api/shell')).status === 401 && (await ask(null, 'GET', '/', undefined, { accept: 'text/html' })).status === 401);

  /* ================================================================== 3. the back end stopped */
  await s.close();
  const pageAway = await ask(OWNER, 'GET', '/', undefined, { accept: 'text/html' });
  check('back end stopped: the console still serves the page', pageAway.status === 200 && /<html/i.test(pageAway.text), `${pageAway.status}`);
  const runAway = await run('amberx.apps');
  check('back end stopped: a call answers a plain error (503, not_available), not a crash', runAway.status === 503 && runAway.data.code === 'not_available' && typeof runAway.data.message === 'string', `${runAway.status} ${runAway.text.slice(0, 160)}`);
  check('back end stopped: /mcp and /framework/rules answer the same plain error', (await ask(null, 'POST', '/mcp', mcpBody, { authorization: `Bearer ${MCP_TOKEN}` })).status === 503 && (await ask(null, 'GET', RULES_API_PATH)).status === 503);
  const healthAway = await ask(null, 'GET', '/api/health');
  check('back end stopped: /api/health says the console is up and the back end is not', healthAway.status === 200 && healthAway.data.backend === 'not_reachable');
  check('back end stopped: the console process is still running', consoleProc.exitCode === null, consoleSaid.slice(-300));
} finally {
  if (consoleProc && consoleProc.exitCode === null) consoleProc.kill('SIGKILL');
  await s.close().catch(() => undefined);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
