/**
 * Overlay menu CLI (apps/console-web/plugins/phone-connect/overlay-menu.mjs) against a mocked console.
 *
 *   node apps/console-web/plugins/phone-connect/overlay-menu.test.mjs
 *
 * Each command line runs the real CLI as a child process pointed at a local HTTP server that records the request. The
 * test holds: the argument → route mapping (status is GET /overlay-menu, every action is POST /overlay-menu/command with
 * its overlay.* command), the console token from the environment as a Bearer header, command names equal to
 * framework/core/overlay-menu.mjs COMMANDS when that engine is present (else the names fixed by the build), no command
 * carrying `mic` / `micToo`, bad lines refused without a request, and a refused answer (phone offline) failing the run.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../../..');
const CLI = join(HERE, 'overlay-menu.mjs');
const BASE = '/api/plugins/phone-connect/overlay-menu';
const TOKEN = 'axf-test-token-0123456789';

if (!existsSync(CLI)) {
  console.log('overlay-menu cli: SKIPPED, overlay-menu.mjs is not on this branch (the voice/CLI step lands it)');
  process.exit(0);
}

const BUILD_COMMANDS = ['overlay.menu.open', 'overlay.mic.mute', 'overlay.mic.unmute', 'overlay.mic.toggle',
  'overlay.call-record.start', 'overlay.call-record.stop', 'overlay.bg-video.start', 'overlay.bg-video.stop',
  'overlay.bg-audio.start', 'overlay.bg-audio.stop'];
const ENGINE = join(ROOT, 'framework/core/overlay-menu.mjs');
const COMMANDS = existsSync(ENGINE) ? [...(await import(pathToFileURL(ENGINE).href)).COMMAND_NAMES] : BUILD_COMMANDS;

let checks = 0;
const eq = (got, want, msg) => { assert.deepEqual(got, want, msg); checks++; };
const yes = (cond, msg) => { assert.ok(cond, msg); checks++; };

eq([...COMMANDS].sort(), [...BUILD_COMMANDS].sort(), 'the engine\'s commands are the build\'s commands');

// ---- the mocked console -----------------------------------------------------------------------------------------------

const seen = [];
let answer = null; // { status, body } for the next request, else the default below
const ITEMS = [
  { id: 'mic-mute', state: 'off', since: '', file: '', reason: '' },
  { id: 'call-record', state: 'off', since: '', file: '', reason: '' },
  { id: 'bg-video', state: 'off', since: '', file: '', reason: '' },
  { id: 'bg-audio', state: 'off', since: '', file: '', reason: '' },
];
const server = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    let body;
    try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw; }
    const url = new URL(req.url, 'http://x');
    seen.push({ method: req.method, path: url.pathname, query: url.search, body, auth: req.headers.authorization || '' });
    const a = answer || (req.method === 'GET'
      ? { status: 200, body: { ok: true, online: true, items: ITEMS, state: { $axf: 'overlay-menu@1', open: false, items: ITEMS } } }
      : { status: 200, body: { ok: true, id: 'cmd-1', command: { id: 'cmd-1', command: body?.command, status: 'queued' } } });
    answer = null;
    res.writeHead(a.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(a.body));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const ENV = {
  ...process.env,
  AXF_CONSOLE_URL: ORIGIN, AXF_CONSOLE: ORIGIN, AXF_URL: ORIGIN,
  AXF_TOKEN: TOKEN, AXF_CONSOLE_TOKEN: TOKEN,
  AXF_SESSION: 'overlay-menu-test',
};

function run(argv) {
  return new Promise((done) => {
    execFile(process.execPath, [CLI, ...argv], { env: ENV, timeout: 20_000 }, (err, stdout, stderr) => {
      done({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
    });
  });
}

async function one(argv) {
  const before = seen.length;
  const r = await run(argv);
  return { ...r, reqs: seen.slice(before) };
}

// ---- argument mapping -------------------------------------------------------------------------------------------------

const ACTIONS = [
  [['mute'], 'overlay.mic.mute'],
  [['unmute'], 'overlay.mic.unmute'],
  [['call-record', 'start'], 'overlay.call-record.start'],
  [['call-record', 'stop'], 'overlay.call-record.stop'],
  [['bg-video', 'start'], 'overlay.bg-video.start'],
  [['bg-video', 'stop'], 'overlay.bg-video.stop'],
  [['bg-audio', 'start'], 'overlay.bg-audio.start'],
  [['bg-audio', 'stop'], 'overlay.bg-audio.stop'],
];
// Lines the CLI may offer beyond its brief; held to the same mapping when it does.
const OPTIONAL = [
  [['toggle'], 'overlay.mic.toggle'],
  [['mic', 'toggle'], 'overlay.mic.toggle'],
  [['open'], 'overlay.menu.open'],
  [['menu', 'open'], 'overlay.menu.open'],
];

try {
  {
    const r = await one(['status']);
    eq(r.code, 0, `status exits 0 (stderr: ${r.stderr.slice(0, 300)})`);
    eq(r.reqs.length, 1, 'status makes one request');
    eq([r.reqs[0].method, r.reqs[0].path.replace(/\/$/, '')], ['GET', BASE], 'status reads GET /overlay-menu');
    eq(r.reqs[0].auth, `Bearer ${TOKEN}`, 'status sends the console token from the environment');
    yes(/mic-mute|mute/i.test(r.stdout), 'status prints the items');
  }

  const sent = new Set();
  for (const [argv, command] of ACTIONS) {
    const r = await one(argv);
    const line = argv.join(' ');
    eq(r.code, 0, `${line} exits 0 (stderr: ${r.stderr.slice(0, 300)})`);
    eq(r.reqs.length, 1, `${line} makes one request`);
    const q = r.reqs[0];
    eq([q.method, q.path], ['POST', `${BASE}/command`], `${line} posts to /overlay-menu/command`);
    eq(q.body?.command, command, `${line} sends ${command}`);
    eq(q.auth, `Bearer ${TOKEN}`, `${line} sends the console token`);
    yes(COMMANDS.includes(q.body.command), `${line}: ${q.body.command} is a contract command`);
    const args = q.body.arguments || {};
    yes(!('mic' in args) && !('micToo' in args) && !('mic' in q.body) && !('micToo' in q.body), `${line} never carries mic / micToo`);
    sent.add(command);
  }
  eq(sent.size, ACTIONS.length, 'every action line maps to its own command');

  let optional = 0;
  for (const [argv, command] of OPTIONAL) {
    const r = await one(argv);
    if (r.code !== 0 || !r.reqs.length) continue; // not offered by this CLI
    eq([r.reqs[0].method, r.reqs[0].path, r.reqs[0].body?.command], ['POST', `${BASE}/command`, command], `${argv.join(' ')} sends ${command}`);
    optional++;
  }

  // ---- bad lines: refused, nothing sent ---------------------------------------------------------------------------------
  for (const argv of [['call-record'], ['bg-video', 'pause'], ['bg-audio', 'begin'], ['selfdestruct']]) {
    const r = await one(argv);
    yes(r.code !== 0, `${argv.join(' ')} exits non-zero`);
    eq(r.reqs.length, 0, `${argv.join(' ')} sends nothing`);
  }

  // ---- a refused answer (phone offline) fails the run and says so -------------------------------------------------------
  answer = { status: 409, body: { ok: false, error: { code: 'offline', message: 'Phone offline: open Phone Connect on the phone and try again.', retryable: true } } };
  {
    const r = await one(['mute']);
    yes(r.code !== 0, 'phone offline exits non-zero');
    yes(/offline/i.test(r.stdout + r.stderr), 'phone offline is said plainly');
  }
  answer = { status: 200, body: { ok: false, error: { code: 'offline', message: 'Phone offline.', retryable: true } } };
  {
    const r = await one(['bg-audio', 'stop']);
    yes(r.code !== 0, 'ok:false in a 200 answer also exits non-zero');
  }

  console.log(`overlay-menu cli: ${checks} checks passed${optional ? ` (${optional} optional lines offered)` : ''}`);
} finally {
  server.close();
}
