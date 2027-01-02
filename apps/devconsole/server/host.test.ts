/**
 * The AmberX shell's own container (amberx-host@1): who gets in, what it answers, and that it stores nothing.
 *
 *   npx -y tsx apps/devconsole/server/host.test.ts
 *
 * Fails when:
 *   - the wall signature here and the fixture every port shares (`framework/spec/fixtures/wall-signature.json`) differ
 *   - anyone but a hub admin signed in on axHub gets past /api/health (no session, headers a client made up, a stale
 *     or foreign-host signature, the wall switched off), or a signed-in user gets anything but "not ready"
 *     (`accounts.test.ts` holds the rest of who is who)
 *   - a command sent from another site is run
 *   - the desktop, the commands and the engines are not what the shell itself says, or a command or spoken phrase
 *     does not reach the shell
 *   - the page is not served to a hub admin only, loads anything but this host's own files, sets a colour, size or
 *     font of its own, or has a button that is not one of the shell's commands (reachable by voice)
 *   - an app is anything more than a manifest: installing the one this host ships does not give it its icon, window,
 *     nav, app menu and voice commands, or uninstalling it (asked twice) leaves any of them behind
 *   - an app has no settings screen of its own, a press on it is not a command that also runs by voice, or a
 *     setting is saved anywhere but the app's rows on axHub
 *   - on the desktop an app's settings show Appearance, an app that was given a look of its own is drawn with it (it
 *     wears the desktop's look there), what was picked for it is deleted, or "dark mode" and "use the * skin" by
 *     voice are anything but the whole desktop's; or the same app, opened on its own, loses its look or its Appearance
 *   - edit mode cannot be flipped on from the page, a piece of an open app's screen cannot be picked and changed by a
 *     press and by voice, the change is not in the very next answer, or it is saved as anything but an asset change in
 *     the app's row on axHub
 *   - what goes wrong on the page is not logged as a row on axHub by a command of the shell (amberx-page-errors@1),
 *     or the page stops on a shell that does not answer (`page-errors.test.mjs`, run from here)
 *   - the look is not the starter skin made of axHub's default theme, light and dark with every token in both, or
 *     the skin axHub's appearance document names is not the one drawn
 *   - the host, its image or its installer can store data, settings or a credential outside Postgres on axHub: a way
 *     to write a file or use browser storage in the host's code, a volume or a secret in the image, a writable or
 *     published container, a secret passed as a docker argument, or anything of the old console's touched
 */
import { createHmac } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { connect as netConnect, type AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_FRAME, appManifestProblems, appMenuId, appNavId, createAppRegistry } from '../../../framework/core/amberx-apps';
import { EDIT_COMMANDS, EDIT_DOC, EDIT_FRAME, createAppEdit, pieceIds } from '../../../framework/core/amberx-edit';
import { LAND_COMMANDS, LAND_FRAME, LAND_TABLE, LAND_TYPES, createEditLand } from '../../../framework/core/amberx-edit-land';
import { ENGINE_IDS } from '../../../framework/core/amberx-engines';
import { validateAsset } from '../../../framework/core/validate';
import { HUB_DEFAULT_THEME, LOOK_ASSET_TYPES, LOOK_DOC, LOOK_FRAME, STARTER_SKIN, lookCss, previewLook, shellLook } from '../../../framework/core/amberx-look';
import { SKIN_COMMANDS, SKIN_PREVIEW_FRAME, createSkinPreview } from '../../../framework/core/amberx-skins';
import { SKIN_LIBRARY_COMMANDS, createSkinLibrary } from '../../../framework/core/amberx-skin-library';
import { APP_SETTINGS_DOC, APP_SETTINGS_FRAME, APP_SETTING_KEYS, PRESET_SKINS, appSettingsOwner, createAppSettings } from '../../../framework/core/amberx-settings';
import { createSettingsPages, type SettingsOwner } from '../../../framework/core/settings-page';
import { DOCK_DOC, WORKSPACE_FRAME } from '../../../framework/core/amberx-desktop';
import { SHELL_STORE_OWNER, createAmberxShell } from '../../../framework/core/amberx-shell';
import { createPluginLoader } from '../../../framework/core/amberx-plugin-loader';
import { LANDED_DIR, loadHostFiles, readLanded, readPluginFolders } from './files';
import { pluginSource } from './plugins';
import { PAGE_ERRORS_COMMAND, PAGE_ERRORS_TABLE, PAGE_ERROR_COMMAND, PAGE_ERROR_FRAME, pageErrorCommands } from '../page-errors.mjs';
import { pageErrorChecks } from '../page-errors.test.mjs';
import { PARTS_DIR, joinParts, partProblems, partsOf } from '../page-parts.mjs';
import { HOST_DOMAIN, HOST_ENV, HOST_FRAME, HOST_PORT, MAX_BODY_BYTES, MAX_RUN_BODY_BYTES, PAGE_CSP, RUN_PATH, SANDBOX_DOMAIN, bodyLimitOf, createHost, hostCommands, hostInfo, readBody, wallSign, wallVerify, type HostRequest } from './host';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../../..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');
/**
 * The page's script or the desktop's layout as it is served: its start file with every part in place
 * (amberx-page-parts@1). Every check on what the script or the layout holds reads all of it, part by part.
 */
const whole = (rel: string) => joinParts(read(rel), (part: string) => read(`apps/devconsole/${part}`));

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}

/**
 * How big a body may be (Dec 30 2026): /api/shell/run takes up to 1 MB (the pipeline reports a split's whole design
 * there), every other address 64 KB; a body over its limit is refused with the limit named, never run, never cut
 * short, and the server stops reading it at the limit.
 */
async function bodyLimits() {
  check('the limits: 1 MB on /api/shell/run, 64 KB everywhere else', MAX_RUN_BODY_BYTES === 1024 * 1024 && MAX_BODY_BYTES === 64 * 1024 && bodyLimitOf(RUN_PATH) === MAX_RUN_BODY_BYTES && bodyLimitOf(`${RUN_PATH}/?x=1`) === MAX_RUN_BODY_BYTES && bodyLimitOf('/api/shell/voice') === MAX_BODY_BYTES && bodyLimitOf('/mcp') === MAX_BODY_BYTES && bodyLimitOf('/api/shell') === MAX_BODY_BYTES);
  const SECRET = 'test-wall-secret-0123456789abcdef0123456789';
  const env: Record<string, string> = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'abc1234' };
  const shell = createAmberxShell();
  let got: Record<string, unknown> | null = null;
  let runs = 0;
  shell.install({
    id: 'reports', label: 'Reports', kind: 'app',
    commands: [{ id: 'take', label: 'Take a report', phrases: ['take a report'], run: (args: Record<string, unknown>) => { runs++; got = args; return { design: args.design }; } }],
  } as never);
  const NOW = 1_800_000_000;
  const host = createHost({ shell, env: (n) => env[n], now: () => NOW });
  const signed = () => ({ host: HOST_DOMAIN, 'x-auth-via': 'session', 'x-auth-user': 'brett', 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, 'brett', 'admin', '*', HOST_DOMAIN, NOW) });

  // the largest design a split reports: 40 steps of 12,000 characters each (a few of them not plain ASCII)
  const steps = Array.from({ length: 40 }, (_, i) => ({ id: `s${i + 1}`, title: `Step ${i + 1}`, text: `${i}: Ünïcode — ✓ ${'abcdefghij'.repeat(1200)}`.slice(0, 12_000) }));
  const report = JSON.stringify({ command: 'reports.take', args: { design: { steps } } });
  const bytes = Buffer.byteLength(report);
  check('the largest design is over 64 KB and under 1 MB', bytes > MAX_BODY_BYTES && bytes < MAX_RUN_BODY_BYTES && steps.every((s) => s.text.length === 12_000), String(bytes));
  const whole = (design: unknown) => { const back = (design as { steps?: typeof steps } | undefined)?.steps ?? []; return back.length === 40 && back.every((s, i) => s.text === steps[i].text && s.id === steps[i].id && s.title === steps[i].title); };
  const r1 = await host.handle({ method: 'POST', url: RUN_PATH, headers: signed(), body: report });
  const a1 = JSON.parse(String(r1.body));
  check('a design of 40 steps of 12,000 characters goes through /api/shell/run whole', r1.status === 200 && a1.ok === true && runs === 1 && whole((got as Record<string, unknown> | null)?.design), `${r1.status} ${String(r1.body).slice(0, 200)}`);
  check('and the answer carries it back whole, every step\'s text unchanged', whole(a1.result?.design ?? a1.design), Object.keys(a1).join());
  const big = JSON.stringify({ command: 'reports.take', args: { pad: 'y'.repeat(MAX_RUN_BODY_BYTES) } });
  const r2 = await host.handle({ method: 'POST', url: RUN_PATH, headers: signed(), body: big });
  const a2 = JSON.parse(String(r2.body));
  check('/api/shell/run over 1 MB is refused (413), the message names 1 MB, and nothing runs', r2.status === 413 && a2.ok === false && a2.code === 'invalid' && /over 1 MB/.test(a2.message) && /\/api\/shell\/run/.test(a2.message) && runs === 1, String(r2.body));
  const r2b = await host.handle({ method: 'POST', url: RUN_PATH, headers: signed(), body: '', bodyTooBig: true });
  check('a body the server stopped reading is refused the same way, and nothing runs', r2b.status === 413 && /over 1 MB/.test(JSON.parse(String(r2b.body)).message) && runs === 1);
  const voiceBig = JSON.stringify({ text: `take a report ${'z'.repeat(MAX_BODY_BYTES)}` });
  const r3 = await host.handle({ method: 'POST', url: '/api/shell/voice', headers: signed(), body: voiceBig });
  const a3 = JSON.parse(String(r3.body));
  check('another address (/api/shell/voice) still refuses over 64 KB, and names 64 KB', r3.status === 413 && /over 64 KB/.test(a3.message) && !/1 MB/.test(a3.message) && runs === 1, String(r3.body));
  const r3b = await host.handle({ method: 'POST', url: '/api/shell/voice', headers: signed(), body: JSON.stringify({ text: 'take a report', pad: 'é'.repeat(MAX_BODY_BYTES / 2 + 1) }) });
  check('the limit counts bytes, not characters', r3b.status === 413 && runs === 1);
  const r3c = await host.handle({ method: 'POST', url: '/api/shell', headers: signed(), body: 'q'.repeat(MAX_BODY_BYTES + 1) });
  check('any other address refuses a body over 64 KB', r3c.status === 413 && /over 64 KB/.test(JSON.parse(String(r3c.body)).message));

  /* ---------------------------------------------------------------- the read stops at the limit */
  const CHUNK = 16 * 1024;
  const endless = () => { let made = 0; const s = new Readable({ read() { made++; this.push(Buffer.alloc(CHUNK, 120)); } }); return { s, made: () => made * CHUNK }; };
  const e1 = endless();
  const b1 = await readBody(e1.s, MAX_RUN_BODY_BYTES);
  await new Promise((r) => setTimeout(r, 50));
  check('a body with no end: the read stops just past 1 MB and keeps nothing', b1.tooBig && b1.body === '' && b1.bytes <= MAX_RUN_BODY_BYTES + CHUNK && e1.made() <= MAX_RUN_BODY_BYTES + 8 * CHUNK, `${b1.bytes} read, ${e1.made()} made`);
  const e2 = endless();
  const b2 = await readBody(e2.s, MAX_BODY_BYTES);
  await new Promise((r) => setTimeout(r, 50));
  check('the same at 64 KB', b2.tooBig && b2.bytes <= MAX_BODY_BYTES + CHUNK && e2.made() <= MAX_BODY_BYTES + 8 * CHUNK, `${b2.bytes} read, ${e2.made()} made`);
  const e3 = endless();
  const b3 = await readBody(e3.s, MAX_BODY_BYTES, String(10 * MAX_BODY_BYTES));
  check('a Content-Length over the limit is refused before a byte is read', b3.tooBig && b3.bytes === 0);
  const e4 = endless();
  const b4 = await readBody(e4.s, MAX_BODY_BYTES, '10');
  check('a Content-Length that lies is not trusted: the bytes are counted', b4.tooBig && b4.bytes > MAX_BODY_BYTES && b4.bytes <= MAX_BODY_BYTES + CHUNK);
  const b5 = await readBody(Readable.from([Buffer.from(report.slice(0, 1000)), Buffer.from(report.slice(1000))]), MAX_RUN_BODY_BYTES);
  check('a body under the limit is read whole', !b5.tooBig && b5.body === report);

  /* ---------------------------------------------------------------- over real HTTP, as main.ts serves it */
  let readOnServer = 0;
  const server = createServer((req, res) => {
    req.on('error', () => { res.destroy(); });
    void readBody(req, bodyLimitOf(req.url), req.headers['content-length']).then((read) => {
      readOnServer = read.bytes;
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(',') : v;
      if (read.tooBig) { res.on('finish', () => { req.resume(); setTimeout(() => req.destroy(), 2_000).unref(); }); }
      void host.handle({ method: req.method ?? 'GET', url: req.url ?? '/', headers, body: read.body, ...(read.tooBig ? { bodyTooBig: true } : {}) }).then((r) => { res.writeHead(r.status, r.headers); res.end(r.body); });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;
  // streams `total` bytes (chunked, no Content-Length) and answers what came back, or why nothing did
  // A write that fails because the server already answered and closed (EPIPE / ECONNRESET while still streaming)
  // does not end the wait: the answer the server sent is still read and is what is checked; only when no answer
  // comes at all does the write error stand as the result.
  // The streamed case goes over a plain socket: Node's own http client drops an answer that arrives while its write
  // fails (EPIPE once the server refused and closed), which made this check flaky on CI. The socket keeps reading
  // after a failed write, stops sending once the answer starts, and the answer it got is parsed and checked.
  const stream = (path: string, total: number) => new Promise<{ status: number; text: string }>((done) => {
    const got: Buffer[] = [];
    let answered = false;
    let finished = false;
    const finish = () => {
      if (finished) return; finished = true;
      const raw = Buffer.concat(got).toString('latin1');
      const split = raw.indexOf('\r\n\r\n');
      const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(raw)?.[1] ?? 0);
      if (split < 0) { done({ status, text: raw }); return; }
      const head = raw.slice(0, split).toLowerCase();
      let rest = raw.slice(split + 4);
      if (/\r\ntransfer-encoding:\s*chunked/.test(head)) {
        let text = '';
        for (;;) { const nl = rest.indexOf('\r\n'); if (nl < 0) break; const n = parseInt(rest.slice(0, nl), 16); if (!(n > 0)) break; text += rest.slice(nl + 2, nl + 2 + n); rest = rest.slice(nl + 4 + n); }
        rest = text;
      }
      done({ status, text: Buffer.from(rest, 'latin1').toString('utf8') });
    };
    const sock = netConnect({ host: '127.0.0.1', port }, () => {
      const head = [`POST ${path} HTTP/1.1`, 'Content-Type: application/json', 'Transfer-Encoding: chunked',
        ...Object.entries(signed()).map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n');
      sock.write(head);
      let sent = 0;
      const chunk = Buffer.concat([Buffer.from(`${CHUNK.toString(16)}\r\n`), Buffer.alloc(CHUNK, 120), Buffer.from('\r\n')]);
      const more = () => { while (!answered && !sock.destroyed && sent < total) { sent += CHUNK; if (!sock.write(chunk)) { sock.once('drain', more); return; } } if (!answered && !sock.destroyed) sock.write('0\r\n\r\n'); };
      more();
    });
    sock.on('data', (d: Buffer) => { answered = true; got.push(d); });
    sock.on('error', () => { /* a write after the server closed; what was read is still the answer */ });
    sock.on('close', finish);
    setTimeout(() => { sock.destroy(); finish(); }, 10_000).unref();
  });
  const post = (path: string, body: string | { total: number }) => typeof body !== 'string' ? stream(path, body.total) : new Promise<{ status: number; text: string }>((done) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'POST', headers: { ...signed(), 'content-type': 'application/json' } }, (res) => {
      let text = ''; res.setEncoding('utf8'); res.on('data', (d) => { text += d; }); res.on('end', () => done({ status: res.statusCode ?? 0, text }));
      res.on('error', () => done({ status: res.statusCode ?? 0, text }));
      res.on('close', () => done({ status: res.statusCode ?? 0, text }));
    });
    req.on('error', (e) => { setTimeout(() => done({ status: 0, text: String(e) }), 1_000).unref(); });
    req.end(body);
  });
  try {
    const h1 = await post(RUN_PATH, report);
    const k1 = (() => { try { return JSON.parse(h1.text); } catch { return {}; } })();
    check('over HTTP: the largest design goes through /api/shell/run and comes back whole', h1.status === 200 && whole((got as Record<string, unknown> | null)?.design) && whole(k1.result?.design ?? k1.design), `${h1.status} ${h1.text.slice(0, 200)}`);
    const h2 = await post(RUN_PATH, { total: 8 * MAX_RUN_BODY_BYTES });
    check('over HTTP: 8 MB with no Content-Length on /api/shell/run is refused naming 1 MB, and the server read no more than the limit', h2.status === 413 && /over 1 MB/.test(h2.text) && readOnServer <= MAX_RUN_BODY_BYTES + CHUNK, `${h2.status} ${h2.text.slice(0, 200)} read ${readOnServer}`);
    const h3 = await post('/api/shell/voice', { total: 4 * MAX_BODY_BYTES });
    check('over HTTP: another address refuses over 64 KB, naming 64 KB, and stops reading', h3.status === 413 && /over 64 KB/.test(h3.text) && readOnServer <= MAX_BODY_BYTES + CHUNK, `${h3.status} ${h3.text.slice(0, 200)} read ${readOnServer}`);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(() => r(null)));
  }
}

async function main() {
  /* ------------------------------------------------------------------ the signature is the one every port uses */
  const fx = JSON.parse(read('framework/spec/fixtures/wall-signature.json'));
  for (const c of fx.cases) {
    const got = wallVerify(c.secret ?? fx.secret, c.sig, c.user, c.role, c.perms, c.host, c.now ?? fx.now, fx.maxAgeS);
    check(`wall fixture: ${c.name}`, got === c.expect, `expected ${c.expect}, got ${got}`);
  }
  check('wall fixture has cases', fx.cases.length >= 5);
  check('sign makes what verify takes', wallVerify(fx.secret, wallSign(fx.secret, 'admin', 'admin', '*', HOST_DOMAIN, fx.now), 'admin', 'admin', '*', HOST_DOMAIN, fx.now));
  check('sign is HMAC-SHA256 of the pinned message', wallSign(fx.secret, 'a1', 'user', 'x', 'H.example', 5) === `v1.5.${createHmac('sha256', fx.secret).update('v1|5|a1|user|x|h.example').digest('hex')}`);

  /* ------------------------------------------------------------------ who gets in */
  const SECRET = 'test-wall-secret-0123456789abcdef0123456789';
  const NOW = 1_800_000_000;
  let envNow: Record<string, string> = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'abc1234' };
  const shell = createAmberxShell();
  let ran = 0;
  shell.install({
    id: 'notes', label: 'Notes', kind: 'app',
    commands: [{ id: 'add', label: 'Add a note', phrases: ['add a note *'], run: (args: Record<string, unknown>) => { ran++; return { saidWords: args.words ?? null, given: args.title ?? null }; } }],
  } as never);
  const host = createHost({ shell, env: (n) => envNow[n], now: () => NOW });
  const session = (user = 'brett', role = 'admin', perms = '*', o: { host?: string; ts?: number; secret?: string } = {}) => ({
    host: HOST_DOMAIN, 'x-auth-via': 'session', 'x-auth-user': user, 'x-auth-role': role, 'x-auth-perms': perms,
    'x-auth-sig': wallSign(o.secret ?? SECRET, user, role, perms, o.host ?? HOST_DOMAIN, o.ts ?? NOW),
  });
  const call = async (method: string, url: string, headers: Record<string, string | undefined> = { host: HOST_DOMAIN }, body?: unknown) => {
    const r = await host.handle({ method, url, headers, body: body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body) } as HostRequest);
    return { status: r.status, headers: r.headers, data: JSON.parse(r.body) };
  };

  const health = await call('GET', '/api/health');
  check('health is open and says up', health.status === 200 && health.data.ok === true && health.data.shell === 'amberx-shell@1' && health.data.sha === 'abc1234');
  check('health says there is no database when none was given', health.data.database === 'not_available');
  check('health tells nothing else', Object.keys(health.data).sort().join() === '$axf,database,ok,sha,shell');

  // which Dev Console this is: the live one, or the sandbox (AMBERX_SANDBOX=1, set only by deploy/install-sandbox.sh)
  check('the live host is not the sandbox', hostInfo(() => undefined).sandbox === false && hostInfo(() => undefined).domain === HOST_DOMAIN);
  const sbEnv: Record<string, string> = { AMBERX_SANDBOX: '1', AMBERX_DOMAIN: SANDBOX_DOMAIN, AMBERX_SHA: 'abc1234' };
  check('the sandbox says it is', hostInfo((n) => sbEnv[n]).sandbox === true && hostInfo((n) => sbEnv[n]).domain === SANDBOX_DOMAIN);
  check('a host name that is not one is not believed', hostInfo((n) => (n === 'AMBERX_DOMAIN' ? 'x y/z' : undefined)).domain === HOST_DOMAIN);
  const hc = hostCommands((n) => sbEnv[n]);
  check('the host has one command of its own, amberx.host, with a phrase', hc.length === 1 && hc[0].id === 'host' && (hc[0].phrases ?? []).length > 0);
  const hcRun = (await hc[0].run({}, {} as never)) as Record<string, unknown>;
  check('amberx.host answers the host name, sandbox or not and the commit, nothing else', JSON.stringify(Object.keys(hcRun).sort()) === '["domain","sandbox","sha"]' && hcRun.sandbox === true && hcRun.sha === 'abc1234');
  const sbHost = createHost({ shell: createAmberxShell(), env: (n) => sbEnv[n] });
  const sbHealth = JSON.parse((await sbHost.handle({ method: 'GET', url: '/api/health', headers: {} } as HostRequest)).body);
  check('the sandbox\'s health says it is the sandbox', sbHealth.ok === true && sbHealth.sandbox === true);
  check('answers are never cached or indexed', health.headers['cache-control'] === 'no-store' && /noindex/.test(health.headers['x-robots-tag']));

  for (const path of ['/', '/api/shell', '/api/shell/run', '/api/shell/voice', '/anything']) {
    const r = await call(path.includes('run') || path.includes('voice') ? 'POST' : 'GET', path, { host: HOST_DOMAIN }, { command: 'amberx.apps', text: 'desktop' });
    check(`signed out: ${path} is refused`, r.status === 401 && r.data.code === 'not_signed_in');
  }
  const forged = { host: HOST_DOMAIN, 'x-auth-via': 'session', 'x-auth-user': 'brett', 'x-auth-role': 'admin', 'x-auth-perms': '*' };
  check('headers without the hub\'s signature are refused', (await call('GET', '/api/shell', forged)).status === 401);
  check('a signature made with another secret is refused', (await call('GET', '/api/shell', session('brett', 'admin', '*', { secret: 'another-secret-0123456789abcdef0123456789' }))).status === 401);
  check('a signature for another host is refused', (await call('GET', '/api/shell', session('brett', 'admin', '*', { host: 'console.amberxai.com' }))).status === 401);
  check('an old signature is refused', (await call('GET', '/api/shell', session('brett', 'admin', '*', { ts: NOW - 121 }))).status === 401);
  check('a role changed after signing is refused', (await call('GET', '/api/shell', { ...session('conrad', 'user', ''), 'x-auth-role': 'admin' })).status === 401);
  check('a token-style caller (not a session) is refused', (await call('GET', '/api/shell', { ...session(), 'x-auth-via': 'token' })).status === 401);
  const user = await call('GET', '/api/shell', session('conrad', 'user', 'console.themes'));
  check('a signed-in user is told AmberX is not ready for them, and gets nothing', user.status === 403 && user.data.code === 'not_ready' && Object.keys(user.data).sort().join() === '$axf,code,message,ok');
  envNow = { ...envNow, [HOST_ENV.trust]: '0' };
  check('wall switched off: nobody gets in', (await call('GET', '/api/shell', session())).status === 401);
  envNow = { ...envNow, [HOST_ENV.trust]: '1', [HOST_ENV.secret]: 'short' };
  check('a short wall secret lets nobody in', (await call('GET', '/api/shell', { ...session('brett', 'admin', '*', { secret: 'short' }) })).status === 401);
  envNow = { ...envNow, [HOST_ENV.secret]: SECRET };

  /* ------------------------------------------------------------------ what a hub admin gets */
  const view = await call('GET', '/api/shell', session());
  check('admin: the shell as data', view.status === 200 && view.data.$axf === HOST_FRAME && view.data.shell === shell.frame);
  check('the desktop is the shell\'s own', JSON.stringify(view.data.desktop) === JSON.stringify(await shell.desktop()) && view.data.desktop.tiles.some((t: { id: string }) => t.id === 'notes'));
  check('every command is listed with its address and phrases', JSON.stringify(view.data.commands) === JSON.stringify(shell.commands()) && view.data.commands.every((c: { address: string; phrases: string[] }) => c.address && c.phrases.length > 0));
  check('every engine of the framework is there', JSON.stringify(view.data.engines) === JSON.stringify([...ENGINE_IDS]) && ENGINE_IDS.length > 20);
  check('the only screen of its own is the desktop', JSON.stringify(view.data.screens) === JSON.stringify(shell.screens()) && view.data.screens.length === 1);
  check('/ answers the same', JSON.stringify((await call('GET', '/', session())).data) === JSON.stringify(view.data));
  check('a query string does not change the path', (await call('GET', '/api/shell?x=1', session())).status === 200);

  const run = await call('POST', '/api/shell/run', session(), { command: 'notes.add', args: { title: 'milk' } });
  check('a command runs through the shell', run.status === 200 && run.data.ok === true && ran === 1 && run.data.given === 'milk', JSON.stringify(run.data));
  const said = await call('POST', '/api/shell/voice', session(), { text: 'add a note buy coffee milk' });
  check('a spoken phrase runs the same command', said.status === 200 && said.data.ok === true && ran === 2, JSON.stringify(said.data));
  // a command run anywhere (another device, voice through Phone Connect, MCP) moves the count an open page watches
  const turnBefore = (await call('GET', '/api/shell/leave', session())).data.turn;
  await call('POST', '/api/shell/run', session(), { command: 'notes.add', args: { title: 'tea' } });
  const turnAfter = (await call('GET', '/api/shell/leave', session())).data.turn;
  check('the page\'s watch: GET /api/shell/leave says how many commands ran, and a command moves it', typeof turnBefore === 'number' && turnAfter === turnBefore + 1 && (await call('GET', '/api/shell', session())).data.turn === turnAfter, [turnBefore, turnAfter]);
  ran -= 1;
  const own = await call('POST', '/api/shell/voice', { ...session(), origin: `https://${HOST_DOMAIN}` }, { text: 'list the apps' });
  check('the shell\'s own commands work by voice, from this site', own.status === 200 && own.data.ok === true, JSON.stringify(own.data));
  const missing = await call('POST', '/api/shell/run', session(), { command: 'nobody.home' });
  check('a command that is not there answers not_available and breaks nothing', missing.status === 404 && missing.data.code === 'not_available' && (await call('GET', '/api/shell', session())).status === 200);
  const unheard = await call('POST', '/api/shell/voice', session(), { text: 'make me a sandwich' });
  check('words that mean nothing answer not_available', unheard.status === 404 && unheard.data.ok === false);

  const before = ran;
  const cross = await call('POST', '/api/shell/run', { ...session(), origin: 'https://evil.example' }, { command: 'notes.add' });
  check('a command from another site is refused and not run', cross.status === 403 && ran === before);
  check('a GET never runs a command', (await call('GET', '/api/shell/run', session())).status === 405 && ran === before);
  check('a POST never reads the shell', (await call('POST', '/api/shell', session(), {})).status === 405);
  check('a body that is not an object is refused', (await call('POST', '/api/shell/run', session(), '[1]')).status === 400 && (await call('POST', '/api/shell/run', session(), '{nope')).status === 400);
  const overRun = await call('POST', '/api/shell/run', session(), JSON.stringify({ command: 'notes.add', pad: 'x'.repeat(MAX_RUN_BODY_BYTES) }));
  check('a body over the limit is refused, the limit named, and not run', overRun.status === 413 && overRun.data.code === 'invalid' && /over 1 MB/.test(overRun.data.message) && ran === before, JSON.stringify(overRun.data));
  await bodyLimits();
  check('no command named is refused', (await call('POST', '/api/shell/run', session(), {})).status === 400 && (await call('POST', '/api/shell/voice', session(), { text: ' ' })).status === 400);
  check('an unknown path is not there', (await call('GET', '/api/other', session())).status === 404);

  /* ------------------------------------------------------------------ the page and the look */
  const files = loadHostFiles();
  const asset = (type: string, id: string) => JSON.parse(read(`framework/assets/${type}/${id}.json`));
  // a stand-in for the shell's part of the store on axHub: one document, set by the test
  let saved: unknown = null;
  const asked: string[] = [];
  const hubDb = { store: (owner: string) => ({ value: async (rel: string, fallback: unknown = null) => { asked.push(`${owner}/${rel}`); return saved ?? fallback; }, set: async () => null, delete: async () => null }) };
  const pageShell = createAmberxShell({ db: hubDb as never });
  pageShell.install({ id: 'notes', label: 'Notes', kind: 'app', commands: [{ id: 'add', label: 'Add a note', run: () => ({}) }] } as never);
  // the page's Install button is the app registry's command
  createAppRegistry({ shell: pageShell, store: () => null });
  // and its Settings button is the app settings' command
  createAppSettings({ shell: pageShell, assets: files.assets, store: () => null });
  // and a tap on a piece in edit mode is edit mode's command
  createAppEdit({ shell: pageShell, store: () => null });
  const pageHost = createHost({ shell: pageShell, env: (n) => envNow[n], now: () => NOW, page: files.page, assets: files.assets });
  const get = (url: string, headers: Record<string, string | undefined> = session()) => pageHost.handle({ method: 'GET', url, headers, body: '' } as HostRequest);

  const page = await get('/');
  check('/ is the page', page.status === 200 && /^text\/html/.test(page.headers['content-type']) && page.body === read('apps/devconsole/index.html'));
  check('the page may load only this host\'s own files and cannot be framed', page.headers['content-security-policy'] === PAGE_CSP && /default-src 'none'/.test(PAGE_CSP) && !/unsafe|https?:|\*/.test(PAGE_CSP) && /frame-ancestors 'none'/.test(PAGE_CSP));
  const script = await get('/main.mjs');
  check('/main.mjs is the page\'s script', script.status === 200 && /^text\/javascript/.test(script.headers['content-type']) && script.body === whole('apps/devconsole/main.mjs'));
  const base = await get('/axf.css');
  check('/axf.css is the framework\'s base stylesheet, untouched', base.status === 200 && /^text\/css/.test(base.headers['content-type']) && base.body === read('framework/ui/axf.css'));
  const deskFile = await get('/desktop.css');
  // (the desktop's own layout, then the window and dialog library's: framework/libs/windows/windows.css, after it)
  const windowsCss = read('framework/libs/windows/windows.css');
  check('/desktop.css is the desktop\'s own layout, then the window and dialog library\'s', deskFile.status === 200 && /^text\/css/.test(deskFile.headers['content-type']) && deskFile.body === `${whole('apps/devconsole/desktop.css')}\n${windowsCss}`);
  const windowsFile = await get('/windows.mjs');
  check('/windows.mjs is the framework\'s window and dialog library, bundled into one module the script imports', windowsFile.status === 200 && /^text\/javascript/.test(windowsFile.headers['content-type']) && /\bcreateWindows\b/.test(windowsFile.body) && !/^import /m.test(windowsFile.body) && whole('apps/devconsole/main.mjs').includes("from './windows.mjs'"));
  check('the image bundles the window and dialog library and carries its stylesheet beside the page', /RUN npx esbuild \.\.\/\.\.\/framework\/libs\/windows\/index\.ts --bundle --format=esm/.test(read('apps/devconsole/Dockerfile')) && read('apps/devconsole/Dockerfile').includes('COPY --from=build /src/apps/devconsole/dist/windows.mjs ./web/windows.mjs') && read('apps/devconsole/Dockerfile').includes('COPY framework/libs/windows/windows.css ./web/windows.css'));
  // the script and the layout are kept as parts and served whole (amberx-page-parts@1): every part is in, once, and nothing else
  // (a part's own test sits beside it, `<part>.test.mjs`: it is run by CI, never served, and is not a part)
  const partFiles = readdirSync(resolve(ROOT, 'apps/devconsole', PARTS_DIR)).sort().filter((n) => !/\.test\.mjs$/.test(n)).map((n) => `${PARTS_DIR}/${n}`);
  for (const [start, served, kind] of [['main.mjs', script.body, 'mjs'], ['desktop.css', deskFile.body.slice(0, deskFile.body.length - windowsCss.length - 1), 'css']] as const) {
    const startText = read(`apps/devconsole/${start}`);
    const named = partsOf(startText);
    const problems = partProblems(startText, (part: string) => read(`apps/devconsole/${part}`), partFiles.filter((f) => f.endsWith(`.${kind}`)));
    check(`${start} names every part of its kind in ${PARTS_DIR}/, each once, and each is a part (no import, no part of its own)`, named.length >= 2 && problems.length === 0, problems.join('; '));
    check(`/${start} is served whole: every part's text is in it, in the order ${start} names them, and no part line is left`, named.every((part, i) => served.indexOf(read(`apps/devconsole/${part}`)) >= 0 && (i === 0 || served.indexOf(read(`apps/devconsole/${part}`)) > served.indexOf(read(`apps/devconsole/${named[i - 1]}`)))) && !/^(?:\/\/@|\/\*@)/m.test(served) && served.length === startText.split('\n').filter((l) => !/^(?:\/\/@|\/\*@)/.test(l)).join('\n').length + named.reduce((n, part) => n + read(`apps/devconsole/${part}`).length, 0));
  }
  check('a file in the parts folder is a part of the script, a part of the layout, or says what the parts are', partFiles.every((f) => /\.(?:mjs|css)$/.test(f) || f === `${PARTS_DIR}/README.md`), partFiles.join());
  let gone = '';
  try { joinParts('//@part desk/not-there.mjs\n', () => { throw new Error('no such file'); }); } catch (e) { gone = String(e); }
  let outside = '';
  try { joinParts('//@part ../server/host.ts\n', () => 'x'); } catch (e) { outside = String(e); }
  check('a part that is not there, or a path outside the parts folder, is never served', /no such file/.test(gone) && /not a part's path/.test(outside));
  const errorsFile = await get('/page-errors.mjs');
  check('/page-errors.mjs is what the script imports to log the page\'s errors', errorsFile.status === 200 && /^text\/javascript/.test(errorsFile.headers['content-type']) && errorsFile.body === read('apps/devconsole/page-errors.mjs') && whole('apps/devconsole/main.mjs').includes("from './page-errors.mjs'"));
  const rulesFile = await get('/desktop-widget-rules.mjs');
  check('/desktop-widget-rules.mjs is the framework\'s own rules, what the script imports to lay out the desktop\'s widgets', rulesFile.status === 200 && /^text\/javascript/.test(rulesFile.headers['content-type']) && rulesFile.body === read('framework/core/engines/desktop-widget-rules.mjs') && whole('apps/devconsole/main.mjs').includes("from './desktop-widget-rules.mjs'") && !/^import /m.test(rulesFile.body));
  check('the image carries the widgets\' rules beside the page and the desktop\'s own widgets', read('apps/devconsole/Dockerfile').includes('COPY framework/core/engines/desktop-widget-rules.mjs ./web/desktop-widget-rules.mjs') && read('apps/devconsole/Dockerfile').includes('COPY framework/assets/desktop-widget ./assets/desktop-widget'));
  const dropdownFile = await get('/dropdown.mjs');
  check('/dropdown.mjs is the framework\'s own drop-down, what the script imports to draw every drop-down (dropdown@1)', dropdownFile.status === 200 && /^text\/javascript/.test(dropdownFile.headers['content-type']) && dropdownFile.body === read('framework/core/dropdown.mjs') && whole('apps/devconsole/main.mjs').includes("from './dropdown.mjs'") && !/^import /m.test(dropdownFile.body));
  check('the image carries the drop-down beside the page', read('apps/devconsole/Dockerfile').includes('COPY framework/core/dropdown.mjs ./web/dropdown.mjs'));
  check('the desktop draws no <select> of its own: every drop-down is the framework\'s', !/el\(\s*'select'/.test(whole('apps/devconsole/main.mjs')));
  // the fonts the skins wear ship with the app (skin-fonts@1): bytes from the image, each family's licence beside them
  const fontNames = Object.keys(files.page.fonts ?? {});
  const aFont = fontNames.find((n) => n.endsWith('.woff2'));
  const fontRes = aFont ? await get(`/fonts/${aFont}`) : null;
  check('the host serves the bundled fonts as woff2 bytes, the same file that ships', !!fontRes && fontRes.status === 200 && fontRes.headers['content-type'] === 'font/woff2' && fontRes.body instanceof Uint8Array && Buffer.compare(Buffer.from(fontRes.body as Uint8Array), readFileSync(join(ROOT, 'framework/libs/skins/fonts', aFont!))) === 0, aFont);
  check('every bundled family has its licence beside it, served as text', fontNames.filter((n) => n.endsWith('.woff2')).every((n) => fontNames.includes(`${n.split('/')[0]}/OFL.txt`)) && (await get(`/fonts/${aFont!.split('/')[0]}/OFL.txt`)).status === 200);
  check('a font that does not ship, or a path that climbs out, is nothing', (await get('/fonts/nope/nope.woff2')).status === 404 && (await get('/fonts/../.env')).status !== 200 && (await get('/fonts/inter/x.js')).status === 404);
  check('a font is only read, and a user waiting to be let in gets it for the plain page', (await pageHost.handle({ method: 'POST', url: `/fonts/${aFont}`, headers: session(), body: '{}' } as HostRequest)).status === 405 && (await get(`/fonts/${aFont}`, session('conrad', 'user', ''))).status === 200);
  check('the image carries the fonts beside the page, and the skins library the engines import', read('apps/devconsole/Dockerfile').includes('COPY framework/libs/skins/fonts ./web/fonts') && read('apps/devconsole/Dockerfile').includes('COPY framework/libs/skins /src/framework/libs/skins') && read('apps/devconsole/Dockerfile.dockerignore').includes('!framework/libs/skins'));
  for (const path of ['/', '/main.mjs', '/page-errors.mjs', '/desktop-widget-rules.mjs', '/dropdown.mjs', '/windows.mjs', '/axf.css', '/look.css', '/desktop.css']) {
    check(`signed out: ${path} is refused`, (await get(path, { host: HOST_DOMAIN })).status === 401);
    // a user's "not ready" page is drawn with the framework's stylesheet and the starter look: those two and nothing else
    check(`a user does not get ${path}`, (await get(path, session('conrad', 'user', ''))).status === (path === '/axf.css' || path === '/look.css' ? 200 : 403));
    check(`${path} is only read`, (await pageHost.handle({ method: 'POST', url: path, headers: session(), body: '{}' } as HostRequest)).status === 405);
  }
  const html = read('apps/devconsole/index.html');
  const js = whole('apps/devconsole/main.mjs');
  const loaded = [...html.matchAll(/(?:href|src)="([^"]*)"/g)].map((m) => m[1]);
  check('the page loads the base stylesheet, then the look, then the desktop\'s layout, then its script, and nothing else', loaded.join() === 'axf.css,look.css,desktop.css,main.mjs');
  // the desktop's own stylesheet lays things out with the look's tokens only: no colour, size or font of its own, no token defined
  const deskCss = whole('apps/devconsole/desktop.css').replace(/\/\*[\s\S]*?\*\//g, '');
  // (a font is one of the look's font tokens, as the theme check allows: never a family named here)
  const deskLiteral = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(|\b\d+(?:\.\d+)?(?:px|rem|em|pt)\b|font-family(?!\s*:\s*var\(--fx-font[a-z-]*\)\s*[;}])|--fx-[a-z0-9-]+\s*:|var\([^)]*,/i;
  check('the desktop\'s stylesheet uses the look\'s tokens only (no literal colour, size or font, no fallback, no token of its own)', !deskLiteral.test(deskCss.replace(/999px/g, '')), deskLiteral.exec(deskCss.replace(/999px/g, ''))?.[0]);
  const deskClasses = new Set([...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)).concat([...js.matchAll(/\bel\('[a-z0-9]+', [`']([a-z][a-z0-9_ -]*)/g), ...js.matchAll(/, [`']((?:amberx-[a-z0-9_-]+ ?)+)/g)].flatMap((m) => m[1].trim().split(/\s+/))).filter((c) => c.startsWith('amberx-')));
  const deskKnown = new Set([...deskCss.matchAll(/\.(amberx-[a-z0-9_-]+)/g)].map((m) => m[1]));
  const deskUnknown = [...deskClasses].filter((c) => !deskKnown.has(c));
  check('every class of the page\'s own is laid out by the desktop\'s stylesheet', deskClasses.size >= 10 && deskUnknown.length === 0, deskUnknown.join(', '));
  // where a window is (its rectangle and stacking order, as the windows engine gave them) is written by the window
  // and dialog library (/windows.mjs), in one place; the page's own script places no window. Everything else about
  // how the page looks is the stylesheet's.
  const placeFn = /\n  const put = \(node: WinNode, r: Rect, z: number\) => \{\n([\s\S]*?)\n  \};\n/.exec(read('framework/libs/windows/index.ts'))?.[1] ?? '';
  // a part of a panes@1 screen gets the width the panes engine gave it, the same way: one function, one property
  const paneFn = /\nfunction placePane\(node, width\) \{\n([\s\S]*?)\n\}\n/.exec(js)?.[1] ?? '';
  // a right-click menu opens where the press was, the same way: one function, the two sides of a point
  const menuFn = /\nfunction placeMenu\(node, x, y\) \{\n([\s\S]*?)\n\}\n/.exec(js)?.[1] ?? '';
  // a widget on the desktop gets its cells of the grid, the same way: one function, counts as custom properties
  const cellsFn = /\nfunction placeCells\(node, cells\) \{\n([\s\S]*?)\n\}\n/.exec(js)?.[1] ?? '';
  const jsRest = js.replace(paneFn, '').replace(menuFn, '').replace(cellsFn, '');
  check('a widget gets its cells of the desktop\'s grid as counts, and that is all it sets: never a length', cellsFn.length > 0 && (cellsFn.match(/\.style\./g) ?? []).length === 1 && /setProperty\(`--amberx-w\$\{k\}`, String\(Math\.round\(/.test(cellsFn) && !/px|rem|em\b/.test(cellsFn), cellsFn);
  check('a right-click menu is put where the press was, and that is all it sets', menuFn.length > 0 && (menuFn.match(/\.style\./g) ?? []).length === 1 && /\[\['left', x\], \['top', y\]\]/.test(menuFn), menuFn);
  check('a pane gets the width the panes engine gave it, and that is all it sets', paneFn.length > 0 && (paneFn.match(/\.style\./g) ?? []).length === 1 && /setProperty\('width', /.test(paneFn) && !/;\s*\S/.test(paneFn.trim().replace(/;$/, '')), paneFn);
  check('the page has no inline style or script', !/<style|\\sstyle=|\\son[a-z]+=|<script(?![^>]*\bsrc=)/i.test(html) && !/\.style\b|style\s*=|cssText|innerHTML|insertAdjacentHTML|document\.write/.test(jsRest));
  const placed = [...placeFn.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]).sort();
  check('a window is placed where the windows engine put it, by the window library and nowhere in the page\'s own script', placeFn.length > 0 && placed.join() === 'height,left,top,width,z-index' && (placeFn.match(/\.style\?\./g) ?? []).length === 2 && /r\.x.*r\.y.*r\.width.*r\.height/.test(placeFn) && !/\nfunction place\(/.test(js) && !/\bopensInOf\b/.test(js), placed.join());
  // every visual value is a token: no colour, size or font is written in the page or its script
  const literal = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(|\b\d+(?:\.\d+)?(?:px|rem|em|pt)\b|font-family|--fx-/i;
  check('the page and its script write no colour, size, font or token', !literal.test(html.replace(/<!--[\s\S]*?-->/g, '')) && !literal.test(js.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')));
  const classes = new Set([...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)).concat([...js.matchAll(/'((?:fx-[a-z0-9_-]+ ?)+)'/g)].flatMap((m) => m[1].trim().split(/\s+/))));
  const known = new Set([...files.page.baseCss.matchAll(/\.(fx-[a-z0-9_-]+)/g)].map((m) => m[1]));
  // the page's own classes (amberx-*) are the desktop's layout, checked against desktop.css below
  const unknown = [...classes].filter((c) => !known.has(c) && !c.startsWith('amberx-'));
  check('everything on the page is drawn with the framework\'s own classes', classes.size >= 15 && unknown.length === 0, unknown.join(', '));

  // every button of the page is one of the shell's commands, so it runs by voice the same way
  const pressed = [...js.matchAll(/commands\.get\('([^']+)'\)/g)].map((m) => m[1]);
  const registered = new Map(pageShell.commands().map((c) => [c.id, c]));
  check('every button of the page runs a registered command with words to say', pressed.length >= 2 && pressed.every((id) => (registered.get(id)?.phrases.length ?? 0) > 0 && registered.get(id)!.address), pressed.join(', '));
  const post = (url: string, body: unknown) => pageHost.handle({ method: 'POST', url, headers: { ...session(), origin: `https://${HOST_DOMAIN}` }, body: JSON.stringify(body) } as HostRequest);
  const opened = JSON.parse((await post('/api/shell/voice', { text: 'open notes' })).body);
  check('by voice: "open notes" opens the app the tile opens', opened.ok === true && opened.command === 'amberx.open' && pageShell.state().app === 'notes', JSON.stringify(opened));
  const home = JSON.parse((await post('/api/shell/voice', { text: 'go to the desktop' })).body);
  check('by voice: "go to the desktop" is the Desktop button', home.ok === true && home.command === 'amberx.desktop' && pageShell.state().app === null, JSON.stringify(home));

  // the desktop for real: an icon per app, a window per open app, a dock of pinned and open apps
  const shellNow = async () => JSON.parse((await get('/api/shell')).body);
  let desk = await shellNow();
  check('the windows and the dock are the shell\'s own', JSON.stringify(desk.workspace) === JSON.stringify(await pageShell.workspace()) && desk.workspace.$axf === WORKSPACE_FRAME);
  check('the app opened by voice has a window, put away by "go to the desktop", and is in the dock', desk.workspace.windows.length === 1 && desk.workspace.windows[0].app === 'notes' && desk.workspace.windows[0].minimized === true && desk.workspace.dock.length === 1 && desk.workspace.dock[0].open === true && desk.workspace.focused === null);
  check('every icon on the desktop is an installed app with the command and address of its button', desk.desktop.tiles.length === 1 && desk.desktop.tiles.every((t: { id: string; command: string; address: string; icon: string }) => t.command === 'amberx.open' && t.address && t.icon));
  const tapped = JSON.parse((await post('/api/shell/run', { command: 'amberx.open', args: { app: 'notes' } })).body);
  desk = await shellNow();
  check('a tap on the icon runs the same command and opens the app in a window on top', tapped.ok === true && desk.workspace.focused === 'notes' && desk.workspace.windows[0].focused === true && desk.workspace.windows[0].minimized === false && desk.state.app === 'notes');
  const fitPhone = JSON.parse((await post('/api/shell/run', { command: 'amberx.windows.fit', args: { width: 412, height: 915, work: { x: 0, y: 0, width: 412, height: 850 } } })).body);
  desk = await shellNow();
  check('the page reports its screen, and on a phone the window fills the room above the dock', fitPhone.ok === true && desk.workspace.viewport.width === 412 && desk.workspace.windows[0].maximized === true && desk.workspace.windows[0].width === 412 && desk.workspace.windows[0].height === 850);
  const awayByVoice = JSON.parse((await post('/api/shell/voice', { text: 'minimize notes' })).body);
  check('by voice: "minimize notes" is the window\'s Minimize button', awayByVoice.ok === true && awayByVoice.command === 'amberx.window.minimize' && (await shellNow()).workspace.dock[0].minimized === true);
  const closedByVoice = JSON.parse((await post('/api/shell/voice', { text: 'close notes' })).body);
  desk = await shellNow();
  check('by voice: "close notes" is the window\'s Close button, and an app that is not pinned leaves the dock', closedByVoice.ok === true && closedByVoice.command === 'amberx.window.close' && desk.workspace.windows.length === 0 && desk.workspace.dock.length === 0);
  // pins are saved on axHub: a shell with a store that keeps what it is given
  const kept = new Map<string, unknown>();
  const keepDb = { store: (owner: string) => ({ value: async (rel: string, fallback: unknown = null) => kept.get(`${owner}/${rel}`) ?? fallback, set: async (rel: string, data: unknown) => { kept.set(`${owner}/${rel}`, JSON.parse(JSON.stringify(data))); return null; }, delete: async (rel: string) => { kept.delete(`${owner}/${rel}`); return null; } }) };
  const pinShell = createAmberxShell({ db: keepDb as never });
  pinShell.install({ id: 'notes', label: 'Notes', kind: 'app' } as never);
  const pinHost = createHost({ shell: pinShell, env: (n) => envNow[n], now: () => NOW, page: files.page, assets: files.assets });
  const pinned = JSON.parse((await pinHost.handle({ method: 'POST', url: '/api/shell/voice', headers: { ...session(), origin: `https://${HOST_DOMAIN}` }, body: JSON.stringify({ text: 'pin notes' }) } as HostRequest)).body);
  const pinView = JSON.parse((await pinHost.handle({ method: 'GET', url: '/api/shell', headers: session(), body: '' } as HostRequest)).body);
  check('by voice: "pin notes" keeps the app in the dock while it is closed', pinned.ok === true && pinned.command === 'amberx.pin' && pinView.workspace.dock.length === 1 && pinView.workspace.dock[0].pinned === true && pinView.workspace.dock[0].open === false);
  check('the pins are one row on axHub: a dock@1 snapshot in the shell\'s part of the store, and nothing else was saved', [...kept.keys()].join() === `${SHELL_STORE_OWNER}/${DOCK_DOC}` && (kept.get(`${SHELL_STORE_OWNER}/${DOCK_DOC}`) as { $axf: string }).$axf === 'dock@1');
  // the icons are the skin's icon pack, and the page draws only glyphs that pack has
  const drawn = [...js.matchAll(/icon\('([a-z-]+)'\)/g)].map((m) => m[1]);
  check('the look hands over the glyphs of the skin\'s icon pack', desk.look.icons.pack === asset('skin', STARTER_SKIN).data.iconPack && Object.keys(desk.look.icons.glyphs).length >= 10 && Object.values(desk.look.icons.glyphs).every((g) => typeof (g as { d: string }).d === 'string'));
  check('every icon the page draws by name is in that pack, and so is the default app icon', drawn.length >= 3 && [...drawn, 'grid'].every((n) => desk.look.icons.glyphs[n]), drawn.join(', '));
  check('the dock is a toolbar with an address, and the windows have their own layer', /id="amberx-dock" role="toolbar" aria-label="Dock" data-axf-toolbar="dock" data-axf-target="view:amberx-desktop\/toolbar:dock"/.test(html) && /id="amberx-windows"/.test(html) && /id="amberx-main"/.test(html));

  const starter = asset('skin', STARTER_SKIN);
  // axHub's default theme is the style theme and the colour theme the framework ships tagged `default`
  const tagged = (type: string) => files.assets(type, HUB_DEFAULT_THEME[type === 'style-theme' ? 'styleTheme' : 'colorTheme']) as { id: string; tags?: string[] } | null;
  check('axHub\'s default theme is the one the framework ships as the default', !!tagged('style-theme')?.tags?.includes('default') && !!tagged('color-theme')?.tags?.includes('default'));
  check('the starter skin is made of axHub\'s default theme', starter.data.styleTheme === HUB_DEFAULT_THEME.styleTheme && starter.data.colorTheme === HUB_DEFAULT_THEME.colorTheme && starter.data.colorThemes.dark === HUB_DEFAULT_THEME.colorTheme);
  const lightTheme = asset('color-theme', starter.data.colorThemes.light);
  const darkTheme = asset('color-theme', starter.data.colorThemes.dark);
  check('the starter skin ships a light and a dark colour theme', lightTheme.data.scheme === 'light' && darkTheme.data.scheme === 'dark');
  check('both schemes fill the same tokens, none empty', Object.keys(lightTheme.data.tokens).sort().join() === Object.keys(darkTheme.data.tokens).sort().join() && [...Object.values(lightTheme.data.tokens), ...Object.values(darkTheme.data.tokens)].every((v) => typeof v === 'string' && v.length > 0) && Object.keys(darkTheme.data.tokens).length >= 16);
  check('every asset the starter skin names ships', [['layout', starter.data.layoutTheme], ['style-theme', starter.data.styleTheme], ...Object.entries(starter.data.assets)].every(([t, id]) => { try { return asset(t as string, id as string).id === id; } catch { return false; } }));
  check('the host reads every asset type a look is compiled from', LOOK_ASSET_TYPES.every((t) => t === 'skin' ? !!files.assets(t, STARTER_SKIN) : true) && files.assetCount > 50 && !!files.assets('layout', starter.data.layoutTheme) && !!files.assets('popup', starter.data.assets.popup));

  const view0 = JSON.parse((await get('/api/shell')).body);
  check('with nothing saved on axHub the look is the starter skin, following the device', view0.look.$axf === LOOK_FRAME && view0.look.skin.id === STARTER_SKIN && view0.look.source === 'starter' && view0.look.mode === 'system' && view0.look.themes.light === lightTheme.id && view0.look.themes.dark === darkTheme.id && view0.look.vars === undefined);
  check('the look is asked of the shell\'s part of the store on axHub', asked.includes(`${SHELL_STORE_OWNER}/${LOOK_DOC}`));
  const css0 = await get('/look.css');
  const cssText = css0.body;
  check('/look.css is a stylesheet', css0.status === 200 && /^text\/css/.test(css0.headers['content-type']) && cssText === lookCss(shellLook(files.assets, null)));
  const [lightPart, darkPart = ''] = cssText.split('@media (prefers-color-scheme: dark)');
  check('light is drawn first, dark where the device asks for it', lightPart.includes(`--fx-bg: ${lightTheme.data.tokens.bg};`) && lightPart.includes('color-scheme: light;') && darkPart.includes(`--fx-bg: ${darkTheme.data.tokens.bg};`) && darkPart.includes('color-scheme: dark;'));
  const kebab = (k: string) => `--fx-${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
  check('every colour token of both themes is in the stylesheet', Object.entries(lightTheme.data.tokens).every(([k, v]) => lightPart.includes(`${kebab(k)}: ${v};`)) && Object.entries(darkTheme.data.tokens).every(([k, v]) => darkPart.includes(`${kebab(k)}: ${v};`)));
  const hubStyle = asset('style-theme', starter.data.styleTheme);
  check('the style, scale and layout tokens come from the engines', lightPart.includes(`--fx-font: ${hubStyle.data.fontFamily};`) && lightPart.includes(`--fx-font-size: ${hubStyle.data.fontSize}px;`) && /--fx-type-scale-md: /.test(lightPart) && /--fx-dens-gap-xl: /.test(lightPart) && /--fx-layout-main-pad-x: /.test(lightPart) && /--fx-btn-radius: /.test(lightPart));
  // every variable the base stylesheet reads is defined: by the look, or by the stylesheet's own root defaults
  const defined = new Set([...cssText.matchAll(/(--fx-[a-z0-9-]+):/g), ...files.page.baseCss.matchAll(/(--fx-[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  const pageRules = files.page.baseCss.split('}').filter((r) => [...classes].some((c) => new RegExp(`\\.${c}(?![a-z0-9_-])`).test(r.split('{')[0] ?? '')));
  const readVars = new Set(pageRules.flatMap((r) => [...r.matchAll(/var\((--fx-[a-z0-9-]+)\s*[,)]/g)].map((m) => m[1])));
  const gaps = [...readVars].filter((v) => !defined.has(v));
  check('every token the page\'s classes read is filled', readVars.size > 20 && gaps.length === 0, gaps.join(', '));

  saved = { $axf: 'appearance@1', defaultSkin: { id: 'clinic' } };
  const viewHub = JSON.parse((await get('/api/shell')).body);
  check('axHub\'s default skin is the one drawn', viewHub.look.skin.id === 'clinic' && viewHub.look.source === 'axhub' && viewHub.look.mode === 'system' && (await get('/look.css')).body.includes(`--fx-bg: ${asset('color-theme', asset('skin', 'clinic').data.colorThemes.light).data.tokens.bg};`));
  saved = { $axf: 'appearance@1', defaultSkin: { id: 'clinic' }, skin: { id: 'amberx-house', colorTheme: 'carbon-amber' } };
  const viewWide = JSON.parse((await get('/api/shell')).body);
  const cssWide = (await get('/look.css')).body;
  check('the hub-wide skin beats the default, and a colour picked inside it pins its scheme', viewWide.look.skin.id === 'amberx-house' && viewWide.look.mode === 'dark' && !cssWide.includes('@media') && cssWide.includes('color-scheme: dark;') && cssWide.includes(`--fx-bg: ${asset('color-theme', 'carbon-amber').data.tokens.bg};`));
  for (const bad of [{ $axf: 'appearance@1', defaultSkin: { id: 'not-shipped' } }, { defaultSkin: { id: 'clinic' } }, 'clinic', { $axf: 'appearance@1', defaultSkin: { id: 'x; } body { display: none' } }]) {
    saved = bad;
    const v = JSON.parse((await get('/api/shell')).body);
    check(`a document that names no skin this host ships draws the starter (${JSON.stringify(bad).slice(0, 40)})`, v.look.skin.id === STARTER_SKIN && v.look.source === 'starter' && (await get('/look.css')).body === cssText);
  }
  const hostile = shellLook((t, id) => (t === 'color-theme' && id === starter.data.colorThemes.light ? { ...lightTheme, data: { ...lightTheme.data, tokens: { ...lightTheme.data.tokens, bg: 'red; } html { display: none' } } } : files.assets(t, id)), null);
  check('a value that could break out of the stylesheet is left out', !lookCss(hostile).includes('display: none') && lookCss(hostile).includes('--fx-surface: '));
  const failing = createHost({ shell: createAmberxShell({ db: { store: () => ({ value: async () => { throw new Error('down'); }, set: async () => null, delete: async () => null }) } as never }), env: (n) => envNow[n], now: () => NOW, page: files.page, assets: files.assets });
  check('a store that does not answer still draws the starter', (await failing.handle({ method: 'GET', url: '/look.css', headers: session(), body: '' } as HostRequest)).body === cssText);
  check('a host given no page has none', (await call('GET', '/look.css', session())).status === 404 && (await call('GET', '/main.mjs', session())).status === 404 && view.data.look === undefined);

  /* ------------------------------------------------------------------ nothing is stored outside Postgres on axHub */
  // Spelled in parts, so this file never holds the words it forbids.
  const WRITERS = [
    ...['write', 'append'].flatMap((w) => [`${w}FileSync`, `${w}File`]), `create${'WriteStream'}`,
    ...['mkdir', 'rename', 'copyFile', 'truncate', 'symlink'].flatMap((w) => [`${w}Sync`, `${w}(`]),
    `local${'Storage'}`, `session${'Storage'}`, `indexed${'DB'}`, `document.${'cookie'}`, `node:${'fs'}`, `'${'fs'}'`, `set-${'cookie'}`,
  ];
  for (const file of ['apps/devconsole/server/host.ts', 'apps/devconsole/server/main.ts']) {
    const text = read(file);
    const hit = WRITERS.filter((w) => text.includes(w));
    check(`${file} cannot write a file, set a cookie or use browser storage`, hit.length === 0, hit.join(', '));
  }
  // the page keeps nothing in the browser, and the one file that opens files only reads them
  const fsWords = [`node:${'fs'}`, `'${'fs'}'`];
  for (const file of ['apps/devconsole/server/files.ts', 'apps/devconsole/page-parts.mjs', 'apps/devconsole/main.mjs', 'apps/devconsole/index.html', 'framework/core/amberx-look.ts', 'framework/core/amberx-settings.ts']) {
    // (the script is read whole: its start file and every part)
    const text = file.endsWith('/main.mjs') ? whole(file) : read(file);
    const hit = WRITERS.filter((w) => text.includes(w) && !(file.endsWith('files.ts') && fsWords.includes(w)));
    check(`${file} cannot write a file, set a cookie or use browser storage`, hit.length === 0, hit.join(', '));
  }
  check('files.ts takes only the reading half of the file system', /import \{ existsSync, readFileSync, readdirSync \} from 'node:fs';/.test(read('apps/devconsole/server/files.ts')) && !/from 'node:(?:fs\/promises|child_process|net|http)'/.test(read('apps/devconsole/server/files.ts')));
  const mainText = read('apps/devconsole/server/main.ts');
  check('the database is amberx-db@1 on the address it is given', mainText.includes('createAmberxDb') && mainText.includes('HOST_ENV.database') && !/postgres(?:ql)?:\/\//.test(mainText));

  /* ------------------------------------------------------------------ an app is a manifest */
  const shipped = JSON.parse(read('apps/devconsole/app.manifest.json'));
  check('the host ships its own app as a manifest: a name, an icon and its plugins', files.apps.length === 1 && JSON.stringify(files.apps[0]) === JSON.stringify(shipped) && shipped.$axf === APP_FRAME && appManifestProblems(shipped).length === 0 && shipped.name === 'Dev Console' && Array.isArray(shipped.plugins));
  check('its icon is a glyph of the skin\'s icon pack', !!asset('icon-pack', asset('skin', STARTER_SKIN).data.iconPack).data.glyphs[shipped.icon]);
  const appShell = createAmberxShell();
  const registry = createAppRegistry({ shell: appShell, catalog: files.apps });
  const appHost = createHost({ shell: appShell, apps: registry, env: (n) => envNow[n], now: () => NOW, page: files.page, assets: files.assets });
  const appView = async () => JSON.parse((await appHost.handle({ method: 'GET', url: '/api/shell', headers: session(), body: '' } as HostRequest)).body);
  const appPost = async (url: string, body: unknown) => JSON.parse((await appHost.handle({ method: 'POST', url, headers: { ...session(), origin: `https://${HOST_DOMAIN}` }, body: JSON.stringify(body) } as HostRequest)).body);
  let av = await appView();
  check('before it is installed the app is on offer, with the address of its Install button', av.desktop.tiles.length === 0 && av.available.length === 1 && av.available[0].id === shipped.id && av.available[0].name === 'Dev Console' && av.available[0].address === `view:amberx-desktop/button:install-${shipped.id}` && JSON.stringify(av.appViews) === '{}');
  const installedApp = await appPost('/api/shell/voice', { text: 'install dev console' });
  av = await appView();
  // (the Dev Console has no icon on the desktop: `desktop: false` in its manifest, Brett Dec 26 2026; its plugins each have their own)
  check('by voice: "install dev console" is the Install button; the app is installed and, as its manifest says, has no desktop icon', installedApp.ok === true && installedApp.command === 'amberx.app.install' && shipped.desktop === false && av.desktop.tiles.length === 0 && av.desktop.hidden.length === 0 && av.apps.length === 1 && av.apps[0].id === shipped.id && av.apps[0].label === 'Dev Console' && av.apps[0].icon === shipped.icon && av.apps[0].desktop === false && av.available.length === 0, JSON.stringify(installedApp));
  const namedApp = await appPost('/api/shell/voice', { text: 'dev console' });
  av = await appView();
  const mine = av.appViews[shipped.id];
  check('by voice: saying its name opens it in its own window', namedApp.ok === true && namedApp.command === `${shipped.id}.open` && av.workspace.windows.length === 1 && av.workspace.windows[0].app === shipped.id && av.workspace.focused === shipped.id, JSON.stringify(namedApp));
  check('the open app comes with its own app menu and nav', !!mine && mine.menu.id === appMenuId(shipped.id) && mine.nav.id === appNavId(shipped.id) && mine.menu.app === shipped.id && mine.nav.app === shipped.id);
  const menuItems = mine.menu.menus.flatMap((m: { items: Array<{ command: string; address: string; args: { app?: string } }> }) => m.items);
  const appCommands = new Map<string, { owner: string }>(av.commands.map((c: { id: string; owner: string }) => [c.id, c]));
  check('the menu is in submenus and holds only what this app has: itself and its window', mine.menu.menus.map((m: { label: string }) => m.label).join() === 'Dev Console,Window' && menuItems.length === 4 && !menuItems.some((i: { command: string }) => i.command === 'amberx.pin') && menuItems.every((i: { command: string; args: { app?: string } }) => appCommands.get(i.command)?.owner === shipped.id || (appCommands.get(i.command)?.owner === 'amberx' && i.args.app === shipped.id)), JSON.stringify(mine.menu.menus));
  check('an app with no plugins has no nav entry: nothing dead is listed', mine.nav.empty === true && mine.nav.sections.length === 0);
  check('every menu item has an address under the app\'s window', menuItems.every((i: { address: string }) => i.address.startsWith(`${av.workspace.windows[0].address}/button:menu-`)));
  const menuSaid = await appPost('/api/shell/voice', { text: 'dev console menu' });
  check('by voice: "dev console menu" answers the same menu', menuSaid.ok === true && JSON.stringify(menuSaid.menu) === JSON.stringify(mine.menu));
  const askedFirst = await appPost('/api/shell/run', { command: `${shipped.id}.uninstall`, args: {} });
  check('Uninstall asks first: a single press removes nothing', askedFirst.ok === true && askedFirst.needsConfirm === true && (await appView()).apps.length === 1);
  const removedApp = await appPost('/api/shell/run', { command: `${shipped.id}.uninstall`, args: { confirm: true } });
  av = await appView();
  check('the second press uninstalls it: the icon, the window, the menu, the nav and every command of it are gone', removedApp.ok === true && removedApp.leftovers.clean === true && av.desktop.tiles.length === 0 && av.workspace.windows.length === 0 && av.workspace.dock.length === 0 && JSON.stringify(av.appViews) === '{}' && !av.commands.some((c: { owner: string }) => c.owner === shipped.id) && av.apps.length === 0, JSON.stringify(removedApp));
  check('and it is on offer again; nothing answers to its name', av.available.length === 1 && (await appPost('/api/shell/voice', { text: 'dev console menu' })).ok === false);
  check('by voice: "confirm uninstall dev console" does the same after installing it again', (await appPost('/api/shell/run', { command: 'amberx.app.install', args: { app: shipped.id } })).ok === true && (await appPost('/api/shell/voice', { text: 'confirm uninstall dev console' })).ok === true && (await registry.leftovers(shipped.id)).clean);
  check('a host with no app registry answers as before', view.data.appViews === undefined && view.data.available === undefined);
  check('the page draws the app menu, the nav and the Install button with the framework\'s controls', ['fx-menubar__btn', 'fx-menu__item', 'fx-nav__section', 'view.appViews', 'view.available', 'item.confirm'].every((w) => js.includes(w)));
  check('the process installs the shipped apps from the registry at start, with their plugins', mainText.includes('createAppRegistry({ shell, catalog: files.apps, loader })') && mainText.includes('apps.restore()'));
  check('the process loads the plugin folders that ship through the shell\'s plugin loader', mainText.includes('createPluginLoader({ shell, source: pluginSource(files.plugins) })'));
  check('the process adds the host\'s own command before any plugin asks it', mainText.includes('shell.extend(hostCommands(env))') && mainText.indexOf('shell.extend(hostCommands') < mainText.indexOf('apps.restore()'));

  /* ------------------------------------------------------------------ every app has a settings screen of its own */
  const rows = new Map<string, unknown>();
  const rowDb = { store: (owner: string) => ({ value: async (rel: string, fallback: unknown = null) => rows.get(`${owner}/${rel}`) ?? fallback, set: async (rel: string, data: unknown) => { rows.set(`${owner}/${rel}`, JSON.parse(JSON.stringify(data))); return null; }, delete: async (rel: string) => { rows.delete(`${owner}/${rel}`); return null; } }) };
  const setShell = createAmberxShell({ db: rowDb as never });
  // wired the way the process wires it: what an app's manifest says, and the build of this host
  const SET_SHA = '89abcdef0123456789abcdef0123456789abcdef';
  let setRegistry: ReturnType<typeof createAppRegistry> | null = null;
  // this host is the desktop: its app settings are made for the desktop, with the settings pages and the skin preview on top
  const setDefaults = createAppSettings({ shell: setShell, desktop: true, assets: files.assets, info: (id) => setRegistry?.apps().find((a) => a.id === id) ?? null, build: () => SET_SHA });
  const setApps = createAppRegistry({ shell: setShell, catalog: files.apps });
  setRegistry = setApps;
  let setSkins: ReturnType<typeof createSkinPreview> | null = null;
  const setSettings = createSettingsPages({
    shell: setShell, settings: setDefaults, skins: () => setSkins,
    owners: (): SettingsOwner[] => [...setApps.apps().map((a): SettingsOwner => ({ id: a.id, label: a.name, kind: 'app', manifest: a })), { id: 'notes', label: 'Notes', kind: 'app', manifest: { noSettings: 'Notes has nothing to choose.' } }],
  });
  setSkins = createSkinPreview({ shell: setShell, assets: files.assets });
  await setApps.restore();
  setShell.install({ id: 'notes', label: 'Notes', kind: 'app' } as never);
  const setHost = createHost({ shell: setShell, apps: setApps, settings: setSettings, skins: setSkins, env: (n) => envNow[n], now: () => NOW, page: files.page, assets: files.assets });
  const setView = async () => JSON.parse((await setHost.handle({ method: 'GET', url: '/api/shell', headers: session(), body: '' } as HostRequest)).body);
  const setCss = async () => (await setHost.handle({ method: 'GET', url: '/look.css?turn=1', headers: session(), body: '' } as HostRequest)).body;
  const setPost = async (url: string, body: unknown) => JSON.parse((await setHost.handle({ method: 'POST', url, headers: { ...session(), origin: `https://${HOST_DOMAIN}` }, body: JSON.stringify(body) } as HostRequest)).body);
  const settingRows = () => [...rows.keys()].filter((k) => k.startsWith('apps/')).sort();
  type SetSection = { id: string; label: string; note?: string; settings: Array<{ key: string; kind: string; value: string; flip?: unknown; action?: unknown; options?: unknown[] }> };
  const sectionOf = (screen: { sections: SetSection[] }, id: string) => screen.sections.find((x) => x.id === id)!;
  /** No shared look on a settings page: no Appearance section, no Skin or Light or dark setting anywhere on it. */
  const noLook = (screen: { sections: SetSection[]; skin: unknown; mode: unknown }) => !screen.sections.some((x) => x.id === 'appearance' || x.label === 'Appearance' || x.settings.some((i) => i.key.startsWith('appearance.'))) && screen.skin === null && screen.mode === null;
  let sv = await setView();
  check('with no window open no settings screen is sent, and no app has a look of its own', JSON.stringify(sv.appSettings) === '{}' && JSON.stringify(sv.appLooks) === '{}' && typeof sv.lookKey === 'string');
  const css1 = await setCss();
  check('/look.css is the look in force alone: everything on the desktop wears it', css1 === lookCss(shellLook(files.assets, null)) && !css1.includes('data-axf-window'));
  const setOpened = await setPost('/api/shell/voice', { text: 'dev console settings' });
  sv = await setView();
  const devScreen = sv.appSettings[shipped.id];
  check('by voice: "dev console settings" opens the app\'s own settings screen in its window', setOpened.ok === true && setOpened.command === 'amberx.settings.open' && devScreen?.$axf === APP_SETTINGS_FRAME && devScreen.open === true && sv.workspace.focused === shipped.id, JSON.stringify(setOpened));
  check('on the desktop it is the default settings interface without Appearance: Notifications, About, Reset', devScreen.sections.map((s: { id: string }) => s.id).filter((x: string) => ['appearance', 'notifications', 'about', 'reset'].includes(x)).join() === 'notifications,about,reset' && noLook(devScreen), devScreen.sections.map((s: { id: string }) => s.id).join());
  check('About says what is running: the name, the version of its manifest and the build of this host', sectionOf(devScreen, 'about').settings.map((s) => s.value).join() === `${shipped.name},${shipped.version},${SET_SHA.slice(0, 7)}` && sectionOf(devScreen, 'notifications').note === `${shipped.name} sends no notifications.`, JSON.stringify(sectionOf(devScreen, 'about').settings.map((s) => s.value)));
  check('it has no level toolbar and no level: every setting shows', !('levelBar' in devScreen) && !('levels' in devScreen) && !('level' in devScreen) && devScreen.sections.every((x: SetSection) => x.settings.every((i) => !('level' in i) && !('shown' in i))) && !sv.commands.some((c: { id: string }) => ['amberx.settings.level', 'amberx.settings.levelbar', 'amberx.settings.opens'].includes(c.id)));
  const setCommands = new Map<string, { phrases: string[]; address: string }>(sv.commands.map((c: { id: string }) => [c.id, c]));
  const setPresses = [devScreen.close, ...devScreen.sections.flatMap((s: SetSection) => s.settings.flatMap((i) => [...(i.flip ? [i.flip] : []), ...(i.action ? [i.action] : []), ...(i.options ?? [])]))] as Array<{ command: string; address: string }>;
  check('everything pressed on the settings screen is one of the shell\'s commands, with words to say', setPresses.length >= 2 && setPresses.every((a) => (setCommands.get(a.command)?.phrases.length ?? 0) > 0 && a.address.startsWith(`${devScreen.address}/`)));
  check('the app\'s own menu has its Settings entry', sv.appViews[shipped.id].menu.menus[0].items.some((i: { id: string; command: string; args: { app: string } }) => i.id === 'settings' && i.command === 'amberx.settings.open' && i.args.app === shipped.id));
  check('nothing was saved by looking', settingRows().length === 0);
  // the look is set once, in the Appearance box at the top of the desktop's Settings
  await setPost('/api/shell/run', { command: 'amberx.settings.all', args: {} });
  sv = await setView();
  check('Appearance is at the top of the desktop\'s Settings, by itself', sv.settingsPlace.screen.appearance.id === 'appearance' && sv.settingsPlace.screen.appearance.skin.options.map((x: { id: string }) => x.id).join() === ['default', ...PRESET_SKINS].join() && PRESET_SKINS.length === 25 && !PRESET_SKINS.includes(STARTER_SKIN) && sv.settingsPlace.screen.appearance.side.options.length === 3);
  await setPost('/api/shell/run', { command: 'amberx.desktop', args: {} });
  // an app that was given a look of its own before: it wears the desktop's look here, and what was picked is kept
  const ownRow = `${appSettingsOwner(shipped.id)}/${APP_SETTINGS_DOC}`;
  const given = { [APP_SETTING_KEYS.skin]: PRESET_SKINS[1], [APP_SETTING_KEYS.mode]: 'dark' };
  rows.set(ownRow, { ...given });
  await setPost('/api/shell/voice', { text: 'dev console settings' });
  sv = await setView();
  const cssOwn = await setCss();
  check('an app given a look of its own wears the desktop\'s look on the desktop: no window has a stylesheet or a skin of its own', JSON.stringify(sv.appLooks) === '{}' && !cssOwn.includes('data-axf-window') && cssOwn === css1 && !sv.lookKey.includes(`${shipped.id}=`) && noLook(sv.appSettings[shipped.id]));
  check('what was picked for it is not deleted', JSON.stringify(rows.get(ownRow)) === JSON.stringify(given) && JSON.stringify(await setDefaults.ownLooks()) === JSON.stringify({ [shipped.id]: { skin: PRESET_SKINS[1], mode: 'dark' } }));
  const keyBefore = sv.lookKey;
  const darkSaid = await setPost('/api/shell/voice', { text: 'dark mode' });
  sv = await setView();
  const darkCss = await setCss();
  check('by voice: "dark mode" with an app on top makes the whole desktop dark, whatever the device is on', darkSaid.ok === true && darkSaid.command === 'amberx.settings.mode' && darkSaid.desktop === true && sv.look.mode === 'dark' && sv.lookKey !== keyBefore && JSON.stringify(sv.appLooks) === '{}' && !darkCss.includes('data-axf-window') && !darkCss.includes('prefers-color-scheme'), JSON.stringify(darkSaid).slice(0, 200));
  const deskSkinSaid = await setPost('/api/shell/voice', { text: `use the ${asset('skin', PRESET_SKINS[0]).name} skin` });
  sv = await setView();
  const deskSkinCss = await setCss();
  const deskDark = asset('color-theme', asset('skin', PRESET_SKINS[0]).data.colorThemes.dark).data.tokens.bg;
  check('by voice: "use the <skin> skin" puts the whole desktop in it, on the side it was on', deskSkinSaid.ok === true && deskSkinSaid.command === 'amberx.settings.skin' && sv.look.skin.id === PRESET_SKINS[0] && sv.look.mode === 'dark' && deskSkinCss.includes(`--fx-bg: ${deskDark};`) && !deskSkinCss.includes('data-axf-window') && JSON.stringify(sv.appLooks) === '{}', JSON.stringify(deskSkinSaid).slice(0, 200));
  check('the pick is the desktop\'s, kept in the shell\'s own part of the store; the app\'s own is as it was', (rows.get(`${SHELL_STORE_OWNER}/${LOOK_DOC}`) as { skin?: { id?: string } })?.skin?.id === PRESET_SKINS[0] && JSON.stringify(rows.get(ownRow)) === JSON.stringify(given) && settingRows().join() === ownRow);
  // axHub names another skin: everything follows it, the window of the app that was given a look too
  rows.set(`${SHELL_STORE_OWNER}/${LOOK_DOC}`, { $axf: 'appearance@1', defaultSkin: { id: 'clinic' } });
  const css2 = await setCss();
  const clinicBg = asset('color-theme', asset('skin', 'clinic').data.colorThemes.light).data.tokens.bg;
  check('axHub\'s skin is drawn everywhere, in every window', css2.includes(`--fx-bg: ${clinicBg};`) && !css2.includes('data-axf-window') && (await setView()).look.skin.id === 'clinic');
  const nothing = await setPost('/api/shell/voice', { text: 'confirm reset settings' });
  check('with only its kept look saved the app has nothing to reset', nothing.ok === true && nothing.reset === false && JSON.stringify(rows.get(ownRow)) === JSON.stringify(given));
  // saved before Dec 31 2026: the page at Developer with its level toolbar hidden. Neither is read any more
  rows.set(ownRow, { ...given, level: 'developer', levelBar: false });
  const oldLevel = (await setView()).appSettings[shipped.id];
  const resetAsked = await setPost('/api/shell/voice', { text: 'reset settings' });
  check('a level and a hidden toolbar saved before break nothing: the screen is whole with no level, and "reset settings" has nothing to put back', oldLevel?.open === true && !('level' in oldLevel) && !('levelBar' in oldLevel) && oldLevel.sections.length === devScreen.sections.length && resetAsked.ok === true && resetAsked.reset === false && !/skin|light or dark|level/i.test(resetAsked.message) && settingRows().length === 1, JSON.stringify(resetAsked).slice(0, 300));
  const noLevel = await setPost('/api/shell/run', { command: 'amberx.settings.level', args: { app: shipped.id, level: 'simple' } });
  check('the level command is gone, and nothing it is sent changes a row', noLevel.ok === false && (rows.get(ownRow) as Record<string, unknown>).level === 'developer');
  rows.set(ownRow, given);
  check('the look the app was given is as it was, and no app wears one of its own on the desktop', !(await setCss()).includes('data-axf-window') && JSON.stringify((await setView()).appLooks) === '{}', JSON.stringify(rows.get(ownRow)));
  // the same rows read by an app opened on its own, outside the desktop: it wears what it was given, and its settings keep Appearance
  {
    const alone = createAmberxShell({ db: rowDb as never });
    alone.install({ id: shipped.id, label: shipped.name, kind: 'app' } as never);
    const own = createAppSettings({ shell: alone, assets: files.assets });
    const screen = await own.screen(shipped.id);
    check('opened on its own the app wears the look it was given, and its settings keep Appearance', screen?.sections[0]?.id === 'appearance' && screen.skin === PRESET_SKINS[1] && screen.mode === 'dark' && JSON.stringify(await own.looks()) === JSON.stringify({ [shipped.id]: { skin: PRESET_SKINS[1], mode: 'dark' } }));
    own.dispose(); alone.dispose();
  }
  const setGone = await setPost('/api/shell/run', { command: `${shipped.id}.uninstall`, args: { confirm: true } });
  await setSettings.idle();
  sv = await setView();
  check('uninstalling the app removes its settings rows and its look', setGone.ok === true && settingRows().length === 0 && (await setSettings.leftovers(shipped.id)).clean && JSON.stringify(sv.appLooks) === '{}' && !sv.appSettings[shipped.id]);
  check('the page draws the settings screen with the framework\'s controls', ['view.appSettings', 'view.appLooks', 'fx-switch__input', 'fx-input fx-field__input', 'fx-seg__opt', 'item.locked', 'section.note', 'pressItem(a)', "role: 'toolbar'"].every((w) => js.includes(w)) && /id="amberx-look"/.test(html));
  check('the page draws no level toolbar and no More settings', !js.includes('screen.levelBar') && !js.includes('screen.levels') && !js.includes('-settings-level') && !js.includes("'More settings'"));
  check('the process gives every app its settings before the apps are installed, as the desktop\'s: no Appearance on any page', mainText.includes('createAppSettings({ shell, desktop: true, assets: files.assets, info: (id) => registry?.apps().find((a) => a.id === id) ?? null, build: () => info.sha') && mainText.indexOf('createAppSettings(') < mainText.indexOf('createAppRegistry(') && mainText.includes('createHost({ shell, apps, settings,'));
  check('every user\'s own desktop is made the same way', /createAppSettings\(\{\s*shell, desktop: true,/.test(read('apps/devconsole/server/user-desks.ts')));
  check('no host of this console makes app settings that are not the desktop\'s', ['apps/devconsole/server/main.ts', 'apps/devconsole/server/user-desks.ts'].every((f) => { const t = read(f); const made = t.split('createAppSettings({').length - 1; return made >= 1 && made === t.split(/createAppSettings\(\{\s*shell, desktop: true,/).length - 1; }));
  check('a host with no app settings answers as before', view.data.appSettings === undefined && view.data.appLooks === undefined && view.data.lookKey === undefined);

  /* ------------------------------------------------------------------ edit mode: tap a piece, change it there */
  // the same rows, with the listing the plugin loader asks for when a plugin's saved data is cleared
  const editDb = { store: (owner: string) => ({ ...rowDb.store(owner), list: async (q: { prefix?: string } = {}) => ({ items: [...rows.keys()].filter((k) => k.startsWith(`${owner}/${q.prefix ?? ''}`)).map((k) => ({ path: k.slice(owner.length + 1) })) }) }) };
  const editShell = createAmberxShell({ db: editDb as never });
  const editSettings = createAppSettings({ shell: editShell, assets: files.assets });
  const editApps = createAppRegistry({ shell: editShell, catalog: files.apps, loader: createPluginLoader({ shell: editShell, source: pluginSource(files.plugins) }) });
  const editMode = createAppEdit({ shell: editShell, apps: editApps, settings: editSettings });
  const editLand = createEditLand({ shell: editShell, edit: editMode, dir: LANDED_DIR, host: () => SANDBOX_DOMAIN });
  await editApps.install(files.apps[0]);
  const editHost = createHost({ shell: editShell, apps: editApps, settings: editSettings, edit: editMode, land: editLand, env: (n) => envNow[n], now: () => NOW, page: files.page, assets: files.assets });
  const editView = async () => JSON.parse((await editHost.handle({ method: 'GET', url: '/api/shell', headers: session(), body: '' } as HostRequest)).body);
  const editPost = async (url: string, body: unknown) => JSON.parse((await editHost.handle({ method: 'POST', url, headers: { ...session(), origin: `https://${HOST_DOMAIN}` }, body: JSON.stringify(body) } as HostRequest)).body);
  const editRows = () => [...rows.keys()].filter((k) => k.endsWith(`/${EDIT_DOC}`)).sort();
  const editAssetsNow = () => ((rows.get(`${appSettingsOwner(shipped.id)}/${EDIT_DOC}`) as { assets?: Array<{ type: string; data: Record<string, unknown> }> } | undefined)?.assets ?? []);
  await editPost('/api/shell/run', { command: 'amberx.open', args: { app: shipped.id } });
  let ev = await editView();
  check('the shell says edit mode is off, with the button that flips it', ev.edit.$axf === EDIT_FRAME && ev.edit.on === false && ev.edit.toggle.command === `amberx.${EDIT_COMMANDS.on}` && ev.commands.some((c: { id: string }) => c.id === ev.edit.toggle.command) && ev.edit.apps[shipped.id].pieces.length === 0 && ev.edit.apps[shipped.id].bar === null);
  const shippedNavNow = JSON.stringify(ev.appViews[shipped.id].nav.sections.map((x: { id: string; items: Array<{ id: string }> }) => [x.id, x.items.map((i) => i.id)]));
  const flipped = await editPost('/api/shell/run', { command: ev.edit.toggle.command, args: ev.edit.toggle.args });
  ev = await editView();
  const devEdit = ev.edit.apps[shipped.id];
  check('one press flips it on, and every piece of the open app can be tapped', flipped.ok === true && ev.edit.on === true && ev.edit.toggle.on === true && devEdit.bar.title === 'Edit mode'
    && ['menu', 'menu-item', 'nav-section', 'nav-item', 'layout'].every((k) => devEdit.pieces.some((p: { kind: string }) => p.kind === k)), devEdit.pieces.map((p: { id: string }) => p.id).join(' '));
  const editIds = new Set(ev.commands.map((c: { id: string }) => c.id));
  check('every change on every piece is a registered command with an address', devEdit.pieces.every((p: { address: string; actions: Array<{ command: string; address: string }> }) => p.address && p.actions.every((a) => editIds.has(a.command) && a.address)));
  const toolsPiece = devEdit.nav.sections.find((x: { label?: string }) => x.label === 'Tools').piece;
  const pickedNow = await editPost('/api/shell/run', { command: `amberx.${EDIT_COMMANDS.pick}`, args: { app: shipped.id, piece: toolsPiece } });
  ev = await editView();
  check('a tap picks the piece, and the bar offers its changes', pickedNow.ok === true && ev.edit.picked.piece === toolsPiece && ev.edit.apps[shipped.id].bar.title === 'Editing: Tools section' && ev.edit.apps[shipped.id].bar.actions.some((a: { id: string }) => a.id === 'collapse') && editRows().length === 0);
  const collapseAction = ev.edit.apps[shipped.id].bar.actions.find((a: { id: string }) => a.id === 'collapse');
  const collapsedNow = await editPost('/api/shell/run', { command: collapseAction.command, args: collapseAction.args });
  ev = await editView();
  check('making a row collapse shows in the very next answer', collapsedNow.ok === true && ev.appViews[shipped.id].nav.sections.find((x: { label?: string }) => x.label === 'Tools').collapsed === true);
  check('and is saved as an asset change in the app\'s row on axHub, and nowhere else', editRows().join() === `${appSettingsOwner(shipped.id)}/${EDIT_DOC}` && editAssetsNow().length === 1 && editAssetsNow()[0].type === 'nav-menu' && editAssetsNow().every((a) => validateAsset(a).ok));
  const movedNow = await editPost('/api/shell/voice', { text: 'put the navigation on the right' });
  ev = await editView();
  check('the layout moves by voice', movedNow.ok === true && movedNow.command === `amberx.${EDIT_COMMANDS.nav}` && ev.edit.apps[shipped.id].layout.nav === 'right' && editAssetsNow().some((a) => a.type === 'layout' && a.data.nav === 'right') && editAssetsNow().every((a) => validateAsset(a).ok));
  const firstMenu = ev.appViews[shipped.id].menu.menus[0].id;
  const menuMoved = await editPost('/api/shell/run', { command: `amberx.${EDIT_COMMANDS.later}`, args: { app: shipped.id, piece: pieceIds.menu(firstMenu) } });
  ev = await editView();
  check('a menu moves, and the app menu the page draws is the edited one', menuMoved.ok === true && ev.appViews[shipped.id].menu.menus[1].id === firstMenu && editAssetsNow().some((a) => a.type === 'app-menu') && editAssetsNow().every((a) => validateAsset(a).ok));
  const resetNow = await editPost('/api/shell/run', { command: `amberx.${EDIT_COMMANDS.resetAll}`, args: { app: shipped.id, confirm: true } });
  ev = await editView();
  check('Reset every edit puts the app back as it shipped and leaves no row', resetNow.ok === true && editRows().length === 0 && ev.edit.apps[shipped.id].changed === false && ev.appViews[shipped.id].menu.menus[0].id === firstMenu
    && JSON.stringify(ev.appViews[shipped.id].nav.sections.map((x: { id: string; items: Array<{ id: string }> }) => [x.id, x.items.map((i) => i.id)])) === shippedNavNow);
  await editPost('/api/shell/run', { command: `amberx.${EDIT_COMMANDS.nav}`, args: { app: shipped.id, side: 'top' } });

  /* ---- the selection matrix: every logged tweak with a checkbox; land just the checked ones ---- */
  const landRows = () => [...rows.keys()].filter((k) => k.includes(`/tables/${LAND_TABLE}/`)).sort();
  ev = await editView();
  const changesButton = ev.landing.apps[shipped.id].toggle;
  check('the shell says each open app has a Changes button, and no matrix until it is pressed', ev.landing.$axf === LAND_FRAME && changesButton.command === `amberx.${LAND_COMMANDS.matrix}` && ev.commands.some((c: { id: string }) => c.id === changesButton.command) && ev.landing.apps[shipped.id].matrix === null);
  await editPost('/api/shell/run', { command: changesButton.command, args: changesButton.args });
  ev = await editView();
  let matrix = ev.landing.apps[shipped.id].matrix;
  check('pressed, the matrix lists every logged tweak with a checkbox that is a registered command', matrix.rows.length >= 4 && matrix.rows.filter((x: { landable: boolean }) => x.landable).every((x: { toggle: { command: string; address: string } }) => ev.commands.some((c: { id: string }) => c.id === x.toggle.command) && x.toggle.address) && matrix.checked === 0 && !matrix.bar.land, String(matrix.rows.length));
  const topRow = matrix.rows.find((x: { change: string }) => x.change === 'nav');
  const ticked = await editPost('/api/shell/run', { command: topRow.toggle.command, args: topRow.toggle.args });
  ev = await editView();
  matrix = ev.landing.apps[shipped.id].matrix;
  check('a press on a checkbox checks that tweak, and Land is offered for just it', ticked.ok === true && matrix.checked === 1 && matrix.rows.find((x: { id: string }) => x.id === topRow.id).checked === true && matrix.bar.land.label === 'Land 1 change' && landRows().length === 0);
  const landedNow = await editPost('/api/shell/voice', { text: 'land them' });
  ev = await editView();
  matrix = ev.landing.apps[shipped.id].matrix;
  const landingRow = rows.get(landRows()[0] ?? '') as { state: string; from: string; files: Array<{ path: string; now: string | null; was: string | null }>; changes: Array<{ id: string }> } | undefined;
  check('"land them" asks for the landing by voice: one row in the app\'s part of the store, nothing merged or written here', landedNow.ok === true && landedNow.command === `amberx.${LAND_COMMANDS.land}` && landRows().length === 1 && landRows()[0].startsWith(`${appSettingsOwner(shipped.id)}/`) && landingRow?.state === 'asked' && landingRow.from === SANDBOX_DOMAIN && landingRow.changes.length === 1, JSON.stringify(landedNow).slice(0, 300));
  check('the landing is only the checked tweak: one layout asset, a file of the landed folder, valid', !!landingRow && landingRow.files.length === 1 && landingRow.files[0].path.startsWith(`${LANDED_DIR}/layout/`) && landingRow.files[0].was === null && validateAsset(JSON.parse(landingRow.files[0].now ?? 'null')).ok && JSON.parse(landingRow.files[0].now ?? 'null').data.nav === 'top');
  check('the tweak stands as asked and the others are still to pick', matrix.rows.find((x: { id: string }) => x.id === topRow.id).state === 'asked' && matrix.rows.some((x: { state: string; landable: boolean }) => x.state === 'logged' && x.landable) && matrix.bar.cancel.command === `amberx.${LAND_COMMANDS.cancel}`);
  check('the page draws the matrix with the framework\'s controls: check rows, chips and a toolbar of commands', ['view.landing?.apps', 'drawMatrix', 'fx-checkrow', "'fx-check'", 'fx-chip', 'landing?.toggle', "'data-axf-toolbar': `${w.app}-changes`", 'bar.land', 'bar.checkAll'].every((w) => js.includes(w)));
  check('the process hands the landed tweaks to edit mode and the matrix to the host', mainText.includes('shell, edit, dir: LANDED_DIR, host:') && mainText.includes('createEditLand({') && mainText.includes('createHost({ shell, apps, settings, edit, land,'));
  check('the landed folder ships in the image and holds only assets a landing writes', read('apps/devconsole/Dockerfile').includes('COPY apps/devconsole/assets ./landed') && read('apps/devconsole/Dockerfile.dockerignore').includes('!apps/devconsole/assets') && LANDED_DIR === 'apps/devconsole/assets'
    && Array.isArray(files.landed) && files.landed.length === readLanded(resolve(ROOT, LANDED_DIR)).length && (files.landed as Array<{ type: string }>).every((a) => validateAsset(a).ok && (LAND_TYPES as readonly string[]).includes(a.type)));
  const editGone = await editPost('/api/shell/run', { command: `${shipped.id}.uninstall`, args: { confirm: true } });
  await editMode.idle();
  await editLand.idle();
  check('uninstalling the app removes its edits', editGone.ok === true && editRows().length === 0 && (await editMode.leftovers(shipped.id)).clean, `${JSON.stringify(editGone).slice(0, 300)} ${editRows().join()}`);
  check('the page draws edit mode with the framework\'s controls: the bar, the pieces and the switch', ['view.edit?.toggle', 'drawEditBar', 'fx-arrange__item', 'fx-control-focus', 'data-axf-piece', "commands.get('amberx.edit.pick')", 'edit: winEditChoice(edited)', 'layout.menubar.shown'].every((w) => js.includes(w)));
  check('uninstalling the app removes its landings', landRows().length === 0 && (await editLand.leftovers(shipped.id)).clean);
  check('the process switches edit mode on for every app', mainText.includes('createAppEdit({ shell, apps, settings, landed:') && mainText.includes('createHost({ shell, apps, settings, edit,'));
  check('a host with no edit mode answers as before', view.data.edit === undefined && sv.edit === undefined);

  /* ------------------------------------------------------------------ the skin preview: a preset tried on, every element on one screen */
  const skinRows = new Map<string, unknown>();
  const skinDb = { store: (owner: string) => ({ value: async (rel: string, fallback: unknown = null) => skinRows.get(`${owner}/${rel}`) ?? fallback, set: async (rel: string, data: unknown) => { skinRows.set(`${owner}/${rel}`, JSON.parse(JSON.stringify(data))); return null; }, delete: async (rel: string) => { skinRows.delete(`${owner}/${rel}`); return null; } }) };
  const skinShell = createAmberxShell({ db: skinDb as never });
  const skinSettings = createAppSettings({ shell: skinShell, assets: files.assets });
  const skinApps = createAppRegistry({ shell: skinShell, catalog: files.apps });
  await skinApps.restore();
  const skinPreview = createSkinPreview({ shell: skinShell, assets: files.assets });
  const skinHost = createHost({ shell: skinShell, apps: skinApps, settings: skinSettings, skins: skinPreview, env: (n) => envNow[n], now: () => NOW, page: files.page, assets: files.assets });
  const skinView = async () => JSON.parse((await skinHost.handle({ method: 'GET', url: '/api/shell', headers: session(), body: '' } as HostRequest)).body);
  const skinCss = async () => (await skinHost.handle({ method: 'GET', url: '/look.css?turn=2', headers: session(), body: '' } as HostRequest)).body;
  const skinPost = async (url: string, body: unknown) => JSON.parse((await skinHost.handle({ method: 'POST', url, headers: { ...session(), origin: `https://${HOST_DOMAIN}` }, body: JSON.stringify(body) } as HostRequest)).body);
  let kv = await skinView();
  const key0 = kv.lookKey;
  const rowsBefore = [...skinRows.keys()].sort().join();
  check('the shell is told of the skin preview: closed, with the dock\'s Skins button and the skin in force', kv.skins?.$axf === SKIN_PREVIEW_FRAME && kv.skins.open === false && kv.skins.screen === null && kv.skins.toggle.command === `amberx.${SKIN_COMMANDS.open}` && kv.skins.inForce.id === STARTER_SKIN && kv.look.skin.id === STARTER_SKIN);
  const skinTap = await skinPost('/api/shell/run', { command: kv.skins.toggle.command, args: kv.skins.toggle.args });
  kv = await skinView();
  check('a press on Skins opens the preview: the page wears the skin tried on, and is told the look changed', skinTap.ok === true && kv.skins.open === true && kv.skins.screen.skin.id === PRESET_SKINS[0] && kv.look.skin.id === PRESET_SKINS[0] && kv.look.source === 'preview' && kv.lookKey !== key0 && kv.skins.inForce.id === STARTER_SKIN);
  check('/look.css is the skin tried on, as it ships', (await skinCss()) === lookCss(previewLook(files.assets, PRESET_SKINS[0]!, 'system')!) && (await skinCss()) !== lookCss(shellLook(files.assets, null)));
  check('the preview holds every kind of element the step names', ['buttons', 'fields', 'tables', 'rows', 'menus', 'tabs', 'dialogs', 'toolbars', 'cards'].every((k) => Object.keys(kv.skins.screen.samples).includes(k)) && kv.skins.screen.skins.length === PRESET_SKINS.length);
  const skinSaid = await skinPost('/api/shell/voice', { text: 'preview the neon skin' });
  const skinDark = await skinPost('/api/shell/voice', { text: 'preview in dark' });
  kv = await skinView();
  const neonDark = asset('color-theme', asset('skin', 'neon').data.colorThemes.dark).data.tokens.bg;
  check('by voice: "preview the neon skin", then "preview in dark": the page wears Neon\'s dark side only', skinSaid.ok === true && skinSaid.command === `amberx.${SKIN_COMMANDS.show}` && skinDark.ok === true && kv.look.skin.id === 'neon' && kv.look.mode === 'dark' && (await skinCss()).includes(`--fx-bg: ${neonDark};`) && !(await skinCss()).includes('@media'));
  check('nothing was saved by looking', [...skinRows.keys()].sort().join() === rowsBefore && !skinRows.has(`${SHELL_STORE_OWNER}/${LOOK_DOC}`));
  const skinUsed = await skinPost('/api/shell/run', kv.skins.screen.bar.use);
  const skinNew = [...skinRows.keys()].filter((k) => !rowsBefore.split(',').includes(k)).sort();
  check('Use saves the pick in axHub\'s appearance document and logs it as a row, both the shell\'s own, and nowhere else', skinUsed.ok === true && skinNew.length === 2 && skinNew[0] === `${SHELL_STORE_OWNER}/${LOOK_DOC}` && skinNew[1].startsWith(`${SHELL_STORE_OWNER}/tables/skin-picks/`) && (skinRows.get(skinNew[1]) as { skin: string; side: string }).skin === 'neon' && (skinRows.get(skinNew[1]) as { skin: string; side: string }).side === 'dark' && (skinRows.get(`${SHELL_STORE_OWNER}/${LOOK_DOC}`) as { skin: { id: string } }).skin.id === 'neon');
  const skinShut = await skinPost('/api/shell/voice', { text: 'close the skin preview' });
  kv = await skinView();
  check('closing the preview puts the look in force back: now the skin that was picked, on the side it was picked on (what was on screen stays)', skinShut.ok === true && kv.skins.open === false && kv.look.skin.id === 'neon' && kv.look.source === 'axhub' && kv.look.mode === 'dark' && (await skinCss()).includes(`--fx-bg: ${neonDark};`) && !(await skinCss()).includes('@media') && (await skinCss()) === lookCss(shellLook(files.assets, skinRows.get(`${SHELL_STORE_OWNER}/${LOOK_DOC}`))));
  const skinBack = await skinPost('/api/shell/voice', { text: 'back to the default skin' });
  check('by voice: "back to the default skin" takes the pick away', skinBack.ok === true && (await skinView()).look.skin.id === STARTER_SKIN);
  // a skin tried on in the Skin Manager is shown before the skin in use: every way of picking a skin ends the try-on,
  // so the page wears what was picked at once (Brett: "when you click use, it doesn't use it")
  const tryShell = createAmberxShell({ db: skinDb as never });
  const tryLib = createSkinLibrary({ shell: tryShell, assets: files.assets, owner: true });
  const tryPreview = createSkinPreview({ shell: tryShell, assets: files.assets, library: tryLib });
  const tryHost = createHost({ shell: tryShell, skins: tryPreview, skinLibrary: tryLib, env: (n) => envNow[n], now: () => NOW, page: files.page, assets: files.assets });
  const tryLook = async () => JSON.parse((await tryHost.handle({ method: 'GET', url: '/api/shell', headers: session(), body: '' } as HostRequest)).body).look;
  const tryCss = async () => (await tryHost.handle({ method: 'GET', url: '/look.css?turn=3', headers: session(), body: '' } as HostRequest)).body;
  const tryPost = async (url: string, body: unknown) => JSON.parse((await tryHost.handle({ method: 'POST', url, headers: { ...session(), origin: `https://${HOST_DOMAIN}` }, body: JSON.stringify(body) } as HostRequest)).body);
  const tryOn = async (skin: string) => { const r = await tryPost('/api/shell/run', { command: `amberx.${SKIN_LIBRARY_COMMANDS.tryOn}`, args: { skin } }); const l = await tryLook(); return r.ok === true && l.skin.id === skin && l.source === 'preview'; };
  const [tryA, tryB, tryC] = PRESET_SKINS.filter((x) => x !== STARTER_SKIN);
  const worn = async (skin: string) => { const l = await tryLook(); return l.skin.id === skin && l.source !== 'preview' && tryLib.trying() === null && (await tryCss()) === lookCss(shellLook(files.assets, skinRows.get(`${SHELL_STORE_OWNER}/${LOOK_DOC}`) ?? null)); };
  check('a skin tried on in the Skin Manager is what the page wears', await tryOn(tryA!));
  check('Use on another skin while one is tried on: the page wears the skin used at once', (await tryPost('/api/shell/run', { command: `amberx.${SKIN_COMMANDS.use}`, args: { skin: tryB, scheme: 'system' } })).ok === true && (await worn(tryB!)));
  check('by voice, while one is tried on: the page wears the skin said at once', (await tryOn(tryA!)) && (await tryPost('/api/shell/voice', { text: `use the ${asset('skin', tryC!).name} skin` })).ok === true && (await worn(tryC!)));
  check('the Skin list in Settings (a skin named, no side), while one is tried on', (await tryOn(tryA!)) && (await tryPost('/api/shell/run', { command: `amberx.${SKIN_COMMANDS.use}`, args: { skin: tryB } })).ok === true && (await worn(tryB!)));
  check('back to the default, while one is tried on: the page wears the default at once', (await tryOn(tryA!)) && (await tryPost('/api/shell/run', { command: `amberx.${SKIN_COMMANDS.reset}`, args: {} })).ok === true && (await worn(STARTER_SKIN)));
  check('Keep still uses the skin tried on', (await tryOn(tryA!)) && (await tryPost('/api/shell/run', { command: `amberx.${SKIN_LIBRARY_COMMANDS.keep}`, args: {} })).ok === true && (await worn(tryA!)));
  await tryPost('/api/shell/run', { command: `amberx.${SKIN_COMMANDS.reset}`, args: {} });
  check('signed out nobody is shown a skin being tried on', (await skinHost.handle({ method: 'GET', url: '/api/shell', headers: { host: HOST_DOMAIN }, body: '' } as HostRequest)).status === 401);
  check('the page draws Use beside Back to desktop, where it stays on screen on a phone', js.includes('screen.pick') && js.includes("'data-axf-toolbar': 'skin-preview-back'"));
  check('the page draws the preview with the framework\'s controls: buttons, fields, a table, collapsible cards, a menu, tabs, a dialog, a toolbar and cards', ['drawSkins', 'view.skins?.toggle', 'data-axf-skin-preview', 'fx-btn--primary', 'fx-btn--danger', 'fx-field__input', 'fx-table', 'data-fx-collapsible', 'fx-menu__item', 'fx-tabs', 'fx-dialog__head', 'fx-backdrop', "role: 'toolbar', 'aria-label': 'Sample toolbar'", 'fx-card__actions', 'fx-note', 'fx-switch__input', 'fx-check'].every((x) => js.includes(x)));
  check('the process gives the host the skin preview', mainText.includes('createSkinPreview({ shell, assets: files.assets, landed: () => files.landed') && mainText.includes('skins.adopt()') && mainText.includes('createHost({ shell, apps, settings, edit, land, skins,'));
  check('the process gives the preview and the host the owner\'s skin library (amberx-skin-library@1), with what he shares as the console\'s own rows', mainText.includes('createSkinLibrary({') && mainText.includes('library: skinLibrary') && mainText.includes('createSharedSkins({') && mainText.includes('...(skinLibrary ? { skinLibrary } : {})'));
  check('a host with no skin preview answers as before', view.data.skins === undefined);

  const docker = read('apps/devconsole/Dockerfile');
  const instructions = docker.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
  check('the image declares no volume', !instructions.some((l) => /^\s*VOLUME\b/i.test(l)));
  check('the image carries no secret, database address or env file', !instructions.some((l) => /SECRET|PASSWORD|TOKEN|DATABASE_URL|(^|[\s\/])\.env\b/i.test(l)));
  check('the image runs unprivileged on the host\'s port', instructions.some((l) => /^USER node$/.test(l.trim())) && instructions.some((l) => l.trim() === `EXPOSE ${HOST_PORT}`));
  const ignore = read('apps/devconsole/Dockerfile.dockerignore').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  check('the build context is closed, then opened for the host and the framework only', ignore[0] === '*' && ignore.filter((l) => l.startsWith('!')).every((l) => /^!(apps\/devconsole\/|framework\/(core|schemas|ui\/axf\.css|libs\/skins|libs\/windows|libs\/polish)$)/.test(l) || LOOK_ASSET_TYPES.some((t) => l === `!framework/assets/${t}`) || l === '!framework/assets/desktop-widget') && ignore.includes('**/*.env'));

  // Every repo path the Dockerfile copies must be in the build context (the ignore file's `!` lines) and in the
  // 'Sandbox end to end' workflow's SEED (the folders it copies into the throwaway origin it builds the image from).
  const contextGaps = (dockerText: string, ctxOpened: string[], seed: string[]) => {
    const sources = dockerText.split('\n').map((l) => l.trim()).filter((l) => /^COPY\s/i.test(l) && !/--from=/.test(l))
      .flatMap((l) => l.split(/\s+/).slice(1, -1).filter((p) => !p.startsWith('--')));
    const under = (p: string, list: string[]) => list.some((x) => p === x || p.startsWith(`${x}/`));
    return { context: sources.filter((p) => !under(p, ctxOpened)), seed: sources.filter((p) => !under(p, seed)) };
  };
  const seedOf = (workflow: string) => JSON.parse((/const SEED = (\[[^\]]*\]);/.exec(workflow)?.[1] ?? '[]').replace(/'/g, '"')) as string[];
  const ctxOpened = ignore.filter((l) => l.startsWith('!')).map((l) => l.slice(1));
  const e2eSeed = seedOf(read('.github/workflows/sandbox-e2e.yml'));
  const ctxGaps = contextGaps(docker, ctxOpened, e2eSeed);
  check('every repo path the image copies is in its build context', e2eSeed.length > 0 && ctxGaps.context.length === 0, `not in Dockerfile.dockerignore: ${ctxGaps.context.join(', ')}`);
  check('every repo path the image copies is in the sandbox end-to-end test\'s SEED', ctxGaps.seed.length === 0, `not in SEED of .github/workflows/sandbox-e2e.yml: ${ctxGaps.seed.join(', ')}`);
  const oldSeed = contextGaps(docker, ctxOpened, e2eSeed.filter((p) => p !== 'framework/libs/skins'));
  check('a SEED without the skins library is named for the fonts and the library the image copies (run 52253486732)', oldSeed.seed.join(',') === 'framework/libs/skins,framework/libs/skins/fonts', oldSeed.seed.join(','));
  check('a build context without a folder the image copies is named', contextGaps(docker, ctxOpened.filter((p) => p !== 'framework/libs/skins'), e2eSeed).context.join(',') === 'framework/libs/skins,framework/libs/skins/fonts');

  check('the image carries the plugin folders: bundled, and as text for the contract check', instructions.filter((l) => l.trim() === 'COPY apps/devconsole/plugins ./plugins').length === 2 && ignore.includes('!apps/devconsole/plugins') && ignore.includes('**/*.test.ts'));
  check('the image leaves out the setup a plugin\'s tests share, as it leaves out the tests', ignore.includes('**/test-setup.ts'));

  /* ---- a plugin with code in a sub-folder (build-studio/screen/ is the first): read, checked, loaded and run ---- */
  // A small plugin made for this test, in a folder of its own outside the repo: its index.ts imports a file of a
  // sub-folder, which imports one a folder deeper. Its tests and their shared setup import from outside the folder,
  // as a plugin's tests do; they never ship as its code, so they must not count against the contract.
  const subRoot = mkdtempSync(join(tmpdir(), 'amberx-subfolder-plugins-'));
  try {
    const put = (rel: string, text: string) => { mkdirSync(dirname(join(subRoot, rel)), { recursive: true }); writeFileSync(join(subRoot, rel), text); };
    const probeManifest = (id: string) => `{ "$axf": "amberx-plugin@1", "id": "${id}", "label": "Sub-folder probe", "version": "1.0.0",
      "commands": [{ "id": "hello", "label": "Say hello from the sub-folder", "effect": "read", "phrases": ["say hello from the sub folder ${id}"] }] }\n`;
    put('sub-probe/plugin.json', probeManifest('sub-probe'));
    put('sub-probe/index.ts', "import { greet } from './parts/greet';\nexport const commands = { hello: async () => ({ ok: true, said: greet('the sub-folder') }) };\n");
    put('sub-probe/parts/greet.ts', "import { WORD } from './deeper/word';\nexport function greet(where: string): string { return `${WORD} from ${where}`; }\n");
    put('sub-probe/parts/deeper/word.ts', "export const WORD = 'hello';\n");
    put('sub-probe/parts/greet.test.ts', "import { readPluginFolders } from '../../../../server/files';\nimport { greet } from './greet';\nconsole.log(greet('a test'), readPluginFolders);\n");
    put('sub-probe/parts/test-setup.ts', "import { createAmberxShell } from '../../../../../framework/core/amberx-shell';\nexport const shell = createAmberxShell();\n");
    // the same plugin, but a file in its sub-folder reaches outside the folder: the contract covers sub-folders too
    put('sub-leak/plugin.json', probeManifest('sub-leak'));
    put('sub-leak/index.ts', "import { leak } from './parts/leak';\nexport const commands = { hello: async () => ({ ok: true, said: String(leak) }) };\n");
    put('sub-leak/parts/leak.ts', "export { pluginSource as leak } from '../../../server/plugins';\n");
    const subFolders = readPluginFolders(subRoot);
    const probe = subFolders.find((f) => f.folder === 'sub-probe');
    check('a plugin\'s files are read from its sub-folders too, by their path inside the folder', !!probe && Object.keys(probe.files).sort().join() === 'index.ts,parts/deeper/word.ts,parts/greet.ts', Object.keys(probe?.files ?? {}).join());
    check('its tests and their shared setup, in a sub-folder, are left out as the tests beside index.ts are', !!probe && !Object.keys(probe.files).some((k) => /\.test\.|test-setup/.test(k)));
    const subShell = createAmberxShell();
    const subLoader = createPluginLoader({ shell: subShell, source: pluginSource(subFolders, { root: subRoot }) });
    const subLoaded = await subLoader.load('sub-probe');
    check('the plugin loader loads a plugin whose main file imports a file of its sub-folder', subLoaded.ok === true, JSON.stringify(subLoaded).slice(0, 400));
    const subSaid = await subShell.run('sub-probe.hello', {});
    check('and its command runs the sub-folder\'s code', subSaid.ok === true && (subSaid as { said?: string }).said === 'hello from the sub-folder', JSON.stringify(subSaid).slice(0, 300));
    const subVoice = await subShell.voice('say hello from the sub folder sub-probe');
    check('by voice too', subVoice.ok === true && (subVoice as { said?: string }).said === 'hello from the sub-folder', JSON.stringify(subVoice).slice(0, 300));
    const leaked = await subLoader.load('sub-leak');
    check('a file in a sub-folder that imports from outside the plugin\'s folder is refused by the contract', leaked.ok === false && leaked.code === 'invalid' && /parts\/leak\.ts: imports/.test(leaked.message ?? ''), JSON.stringify(leaked).slice(0, 300));
  } finally { rmSync(subRoot, { recursive: true, force: true }); }

  check('the image carries the app manifest', instructions.includes('COPY apps/devconsole/app.manifest.json ./apps/devconsole.json') && ignore.includes('!apps/devconsole/app.manifest.json'));
  check('the image carries the page, the desktop\'s layout, the base stylesheet and every asset type of the look', /COPY apps\/devconsole\/index\.html apps\/devconsole\/main\.mjs apps\/devconsole\/page-errors\.mjs apps\/devconsole\/desktop\.css framework\/ui\/axf\.css \.\/web\/$/m.test(docker) && ignore.includes('!apps/devconsole/desktop.css') && LOOK_ASSET_TYPES.every((t) => instructions.includes(`COPY framework/assets/${t} ./assets/${t}`) && ignore.includes(`!framework/assets/${t}`)));
  check('the image carries the parts of the script and of the layout, and what puts them together', instructions.includes(`COPY apps/devconsole/${PARTS_DIR} ./web/${PARTS_DIR}`) && ignore.includes(`!apps/devconsole/${PARTS_DIR}`) && instructions.includes('COPY apps/devconsole/page-parts.mjs ./page-parts.mjs') && ignore.includes('!apps/devconsole/page-parts.mjs') && /from '\.\.\/page-parts\.mjs'/.test(read('apps/devconsole/server/files.ts')));

  /* ------------------------------------------------------------------ what goes wrong on the page is logged on axHub */
  const errRows = new Map<string, unknown>();
  const errDb = { store: (owner: string) => ({ value: async (rel: string, fallback: unknown = null) => errRows.get(`${owner}/${rel}`) ?? fallback, set: async (rel: string, data: unknown) => { errRows.set(`${owner}/${rel}`, JSON.parse(JSON.stringify(data))); return null; }, delete: async (rel: string) => { errRows.delete(`${owner}/${rel}`); return null; } }) };
  const errShell = createAmberxShell({ db: errDb as never });
  check('the shell takes the page error log\'s commands', errShell.extend(pageErrorCommands()).ok === true && [PAGE_ERROR_COMMAND, PAGE_ERRORS_COMMAND].every((id) => errShell.commands().some((c) => c.id === id && c.phrases.length > 0)));
  const errHost = createHost({ shell: errShell, env: (n) => envNow[n], now: () => NOW, page: files.page, assets: files.assets });
  const errPost = async (url: string, body: unknown, headers = { ...session(), origin: `https://${HOST_DOMAIN}` }) => { const r = await errHost.handle({ method: 'POST', url, headers, body: JSON.stringify(body) } as HostRequest); return { status: r.status, data: JSON.parse(r.body) }; };
  const loggedErr = await errPost('/api/shell/run', { command: PAGE_ERROR_COMMAND, args: { kind: 'rejection', message: 'Failed to fetch', page: '/?x=1', agent: 'AXFConsoleApp/1.0', token: 'no' } });
  const errRow = errRows.get(`${SHELL_STORE_OWNER}/tables/${PAGE_ERRORS_TABLE}/e0.json`) as Record<string, unknown> | undefined;
  check('a page error sent the way the page sends it is a row in the shell\'s own rows on axHub', loggedErr.status === 200 && loggedErr.data.ok === true && errRow?.$axf === PAGE_ERROR_FRAME && errRow.message === 'Failed to fetch' && errRow.kind === 'rejection' && errRow.page === '/' && errRow.token === undefined && typeof errRow.at === 'string', JSON.stringify(errRow));
  check('and it is nowhere else: every row it made is under that table', [...errRows.keys()].every((k) => k.startsWith(`${SHELL_STORE_OWNER}/tables/${PAGE_ERRORS_TABLE}/`)), [...errRows.keys()].join(', '));
  const saidErr = await errPost('/api/shell/voice', { text: 'show the page errors' });
  check('by voice: "show the page errors" reads the log back', saidErr.data.ok === true && saidErr.data.count === 1 && /Failed to fetch/.test(saidErr.data.said) && saidErr.data.errors[0].message === 'Failed to fetch', JSON.stringify(saidErr.data));
  check('an error with nothing in it is refused', (await errPost('/api/shell/run', { command: PAGE_ERROR_COMMAND, args: {} })).status === 400);
  check('signed out, or from another site, nothing is logged', (await errPost('/api/shell/run', { command: PAGE_ERROR_COMMAND, args: { message: 'x' } }, { host: HOST_DOMAIN } as never)).status === 401 && (await errPost('/api/shell/run', { command: PAGE_ERROR_COMMAND, args: { message: 'x' } }, { ...session(), origin: 'https://elsewhere.example' })).status === 403 && errRows.size === 2);
  const noStore = createAmberxShell();
  noStore.extend(pageErrorCommands());
  check('with no store the log answers not available and breaks nothing', (await noStore.run(PAGE_ERROR_COMMAND, { message: 'x' })).code === 'not_available');
  check('the process adds the page error log to the shell', mainText.includes('shell.extend(pageErrorCommands())') && mainText.indexOf('shell.extend(pageErrorCommands') < mainText.indexOf('apps.restore()'));
  const dockerfile = read('apps/devconsole/Dockerfile');
  check('the image ships the page error log to the build and to the page', dockerfile.includes('COPY apps/devconsole/page-errors.mjs ./page-errors.mjs') && /COPY [^\n]*apps\/devconsole\/page-errors\.mjs[^\n]* \.\/web\/\n/.test(dockerfile) && read('apps/devconsole/Dockerfile.dockerignore').includes('!apps/devconsole/page-errors.mjs'));
  // the page itself, run through the crash it used to end in (a shell that does not answer), and the log's own rules
  const pageRun = await pageErrorChecks();
  for (const f of pageRun.failures) check(`page-errors.test.mjs: ${f}`, false);
  check('page-errors.test.mjs ran its checks', pageRun.passed + pageRun.failures.length >= 30);

  const inst = read('deploy/install-devconsole.sh');
  const code = inst.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  // What the container is created with: the RUN array (the router and wall labels are added to it by the shared helpers).
  const runArgs = (/\nRUN=\(\n([\s\S]*?)\n\)\n/.exec(code)?.[1] ?? '').split(/\s+/).filter(Boolean);
  check('the container\'s file system is read-only and it has no capabilities', runArgs.includes('--read-only') && runArgs.includes('--cap-drop') && runArgs.includes('no-new-privileges'));
  const open = runArgs.filter((a) => /^(-v|--volume|--mount|--tmpfs|-p|--publish|-P|-e|--env|--privileged|--user)(=|$)/.test(a));
  check('the container has no volume, no published port and no env on the command line', runArgs.length > 5 && open.length === 0, open.join(' '));
  check('nothing is added to the container but labels', !/RUN\+=/.test(code) && !/docker run\b/.test(code));
  check('secrets go in by the root-only env file', /--env-file "\$ENV_FILE"/.test(code) && /umask 077/.test(code) && /chmod 600 "\$ENV_FILE/.test(code));
  check('the wall is in front of every path', /axf_wall_labels RUN/.test(code) && !/AXF_ROUTER_PATHS/.test(code));
  check(`the installer serves ${HOST_DOMAIN} on the host's port`, code.includes(`DOMAIN="\${DOMAIN:-${HOST_DOMAIN}}"`) && code.includes(`PORT=${HOST_PORT}`));
  // The old console: its container, host name, installer and database are never named in a command.
  const old = [/(?<![\w.-])axf-console\b/, /(?<![\w-])console\.amberxai\.com/, /install-console/, /\baxfdata\b/].filter((w) => w.test(code)).map(String);
  check('the installer touches nothing of the old console', old.length === 0, old.join(', '));
  check('the old console\'s wall secret is only read', !/>\s*"?\$CONSOLE_WSEC/.test(code));

  console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ amberx-host@1: ${passed} checks`);
  if (failed) process.exit(1);
}

void main();
