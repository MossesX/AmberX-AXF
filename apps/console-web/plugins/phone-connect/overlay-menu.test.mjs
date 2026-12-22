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
 * Notifications: the list is GET /overlay-menu/notifications and prints the count not seen and each one with its
 * Eastern time and buttons; seen, dismiss and clear post to their routes; no line presses a notification's button.
 * The overlay's own settings (`look`): the read is GET /overlay-menu/look and prints every setting; `look set` PUTs the
 * keys with typed values (true / false, numbers, words); reset, presets and preset save / apply / delete go to their
 * routes; a bad line sends nothing.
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
  {
    // status as server/overlay_menu.py `menu` answers it: the phone, whether its menu is down, and what stops it
    const row = (id, name, more = {}) => ({ id, name, label: name, state: 'off', since: '', file: '', reason: '', ...more });
    const items = [row('mic-mute', 'Mute mic'), row('call-record', 'Record call', { state: 'on', label: 'Recording call', since: '2026-12-22T15:00:00.000Z', file: 'call-1.m4a' })];
    const menu = (phone, more = {}) => ({ ok: true, $axf: 'overlay-menu-view@1', phone: { paired: true, online: true, presence: 'online', capable: true, name: 'samsung SM-S948U1', ...phone }, reported: true, open: false, items, ...more });
    answer = { status: 200, body: menu({}, { open: true }) };
    let r = await one(['status']);
    yes(/^phone: samsung SM-S948U1, online, menu open$/m.test(r.stdout) && /Recording call\s+on\s+since .*call-1\.m4a/.test(r.stdout) && !/!/.test(r.stdout), `status: the phone, its open menu and the live states (${r.stdout})`);
    answer = { status: 200, body: menu({ capable: false }, { reported: false }) };
    r = await one(['status']);
    yes(/does not have the overlay menu yet: update the app/.test(r.stdout), 'status: a phone whose app has no overlay menu is said plainly');
    yes(/Mute mic\s+not reported/.test(r.stdout) && !/\bon\b\s+since/.test(r.stdout), 'status: with nothing reported no state is made up');
    answer = { status: 200, body: menu({}, { reported: false }) };
    r = await one(['status']);
    yes(/has not reported its overlay menu yet/.test(r.stdout) && /Record call\s+not reported/.test(r.stdout), 'status: a phone that has not reported yet is said too');
    answer = { status: 200, body: menu({ paired: false, online: false, presence: 'not paired', capable: false, name: '' }, { reported: false }) };
    r = await one(['status']);
    yes(/^phone: not paired/m.test(r.stdout) && !/does not have the overlay menu/.test(r.stdout), 'status: no phone paired is its own line');
    // capabilities: what Record call records, in the server's words (its `items` are not states and are never printed as such)
    answer = { status: 200, body: { ok: true, $axf: 'overlay-menu-capabilities@1', phone: { paired: true, online: true, presence: 'online', capable: true, name: 'samsung SM-S948U1' },
      callRecord: { statement: 'Record call captures both sides.', mode: 'both-sides', records: 'Both sides.', cannot: 'The helper must be on.', never: ['The raw call stream.'] },
      screenOff: 'A foreground service with Stop.', bgAudio: { note: 'The two-track recorder.' }, items: [{ id: 'mic-mute', label: 'Mute mic', kind: 'switch' }] } };
    r = await one(['capabilities']);
    eq([r.code, r.reqs[0].method, r.reqs[0].path], [0, 'GET', `${BASE}/capabilities`], 'capabilities reads GET /overlay-menu/capabilities');
    yes(['Record call (mode both-sides)', 'Record call captures both sides.', 'Records: Both sides.', 'Does not record: The helper must be on.', 'Never: The raw call stream.', 'A foreground service with Stop.', 'The two-track recorder.'].every((t) => r.stdout.includes(t)),
      `capabilities prints the call-record statement (${r.stdout})`);
    yes(!/Mute mic\s+off/.test(r.stdout), 'capabilities never prints its item list as states');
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

  // ---- per-recorder start overrides: each setting is configurable from the command line too --------------------------
  {
    const r = await one(['call-record', 'start', '--mode', 'both-sides']);
    eq([r.code, r.reqs[0].body?.command, r.reqs[0].body?.arguments], [0, 'overlay.call-record.start', { mode: 'both-sides' }], 'call-record start --mode both-sides rides along (our own capture)');
  }
  {
    const r = await one(['bg-video', 'start', '--camera', 'front', '--quality', '720p', '--fps', '60', '--bitrate', 'high', '--orientation', 'landscape']);
    eq([r.code, r.reqs[0].body?.command], [0, 'overlay.bg-video.start'], 'bg-video start with overrides exits 0');
    eq(r.reqs[0].body?.arguments, { camera: 'front', quality: '720p', fps: '60', bitrate: 'high', orientation: 'landscape' }, 'bg-video start carries camera, quality, fps, bitrate and orientation');
    yes(!('mic' in (r.reqs[0].body?.arguments || {})) && !('recordMic' in (r.reqs[0].body?.arguments || {})), 'bg-video start never carries the mic track: it is a setting');
  }
  for (const argv of [['bg-video', 'start', '--fps', '120'], ['call-record', 'start', '--mode', 'open-samsung-recorder'], ['bg-video', 'start', '--recordMic', 'false']]) {
    const r = await one(argv);
    yes(r.code !== 0, `${argv.join(' ')}: a value outside the contract is refused`);
    eq(r.reqs.length, 0, `${argv.join(' ')} sends nothing`);
  }

  let optional = 0;
  for (const [argv, command] of OPTIONAL) {
    const r = await one(argv);
    if (r.code !== 0 || !r.reqs.length) continue; // not offered by this CLI
    eq([r.reqs[0].method, r.reqs[0].path, r.reqs[0].body?.command], ['POST', `${BASE}/command`, command], `${argv.join(' ')} sends ${command}`);
    optional++;
  }

  // ---- notifications: the row at the top of the menu ------------------------------------------------------------------
  const NOTES = {
    ok: true, $axf: 'overlay-menu-notifications@1', label: 'Notifications', position: 'top', count: 2, unseen: 1, waiting: 1, items: [
      { id: 'n-2', kind: 'veto', title: 'Restart the console', line: 'Restart the console', time: 'Dec 19, 3:42 PM ET', open: true, waiting: true, seen: false, secondsLeft: 61,
        buttons: [{ id: 'deny', label: 'Deny' }, { id: 'approve', label: 'Approve' }], outcome: '' },
      { id: 'n-1', kind: 'alert', title: 'Build finished', line: 'Build finished', time: 'Dec 19, 3:40 PM ET', open: false, waiting: false, seen: true, buttons: [], outcome: 'OK.' },
    ],
  };
  {
    answer = { status: 200, body: NOTES };
    const r = await one(['notifications']);
    eq(r.code, 0, `notifications exits 0 (stderr: ${r.stderr.slice(0, 300)})`);
    eq([r.reqs.length, r.reqs[0].method, r.reqs[0].path, r.reqs[0].query], [1, 'GET', `${BASE}/notifications`, ''], 'notifications reads GET /overlay-menu/notifications');
    yes(/1 not seen, 2 in all, 1 waiting/.test(r.stdout), 'the count not seen leads');
    const lines = r.stdout.trim().split('\n');
    yes(lines[1].startsWith('•') && /Dec 19, 3:42 PM ET/.test(lines[1]) && /runs in 61 s/.test(lines[1]) && /Deny \/ Approve/.test(lines[1]) && lines[1].endsWith('n-2'), 'an open veto: not seen, its Eastern time, its countdown, its buttons, its id');
    yes(!lines[2].startsWith('•') && /\(OK\.\)/.test(lines[2]), 'a finished one: seen, and what became of it');
    answer = { status: 200, body: NOTES };
    const l = await one(['notifications', '--limit', '5']);
    eq([l.code, l.reqs[0].path, l.reqs[0].query], [0, `${BASE}/notifications`, '?limit=5'], '--limit rides along');
  }
  for (const [argv, path, body, said] of [
    [['notifications', 'seen'], '/notifications/seen', {}, { ...NOTES, unseen: 0, marked: 1 }],
    [['notifications', 'seen', 'n-2', 'n-1'], '/notifications/seen', { ids: ['n-2', 'n-1'] }, { ...NOTES, unseen: 0, marked: 1 }],
    [['notifications', 'dismiss', 'n-1'], '/notifications/n-1/dismiss', {}, { ...NOTES, dismissed: 'n-1' }],
    [['notifications', 'clear'], '/notifications/clear', {}, { ...NOTES, cleared: 1, kept: 1 }],
  ]) {
    answer = { status: 200, body: said };
    const r = await one(argv);
    const line = argv.join(' ');
    eq([r.code, r.reqs.length], [0, 1], `${line} exits 0 with one request (stderr: ${r.stderr.slice(0, 300)})`);
    eq([r.reqs[0].method, r.reqs[0].path, r.reqs[0].body], ['POST', `${BASE}${path}`, body], `${line} posts to ${path}`);
    eq(r.reqs[0].auth, `Bearer ${TOKEN}`, `${line} sends the console token`);
    yes(/marked 1 seen|dismissed n-1|cleared 1, 1 still waiting/.test(r.stdout), `${line} says what it did`);
  }
  for (const argv of [['notifications', 'dismiss'], ['notifications', 'dismiss', 'a', 'b'], ['notifications', 'clear', 'n-1'], ['notifications', 'approve', 'n-2'],
    ['notifications', 'act', 'n-2', 'deny'], ['notifications', '--limit', 'lots']]) {
    const r = await one(argv);
    yes(r.code !== 0, `${argv.join(' ')} exits non-zero`);
    eq(r.reqs.length, 0, `${argv.join(' ')} sends nothing: no line presses a notification's button`);
  }

  // ---- look: the overlay's own settings (what holding the overlay opens) -------------------------------------------------
  const LOOK = {
    ok: true, $axf: 'overlay-look@1', preset: '', changed: ['look.shape'],
    catalog: { 'phoneConnect.overlay.look.shape': { key: 'phoneConnect.overlay.look.shape', path: 'look.shape' }, 'phoneConnect.overlay.behavior.haptics': { key: 'phoneConnect.overlay.behavior.haptics', path: 'behavior.haptics' } },
    flat: { 'phoneConnect.overlay.look.shape': 'pill', 'phoneConnect.overlay.behavior.haptics': true },
  };
  {
    answer = { status: 200, body: LOOK };
    const r = await one(['look']);
    eq([r.code, r.reqs.length, r.reqs[0].method, r.reqs[0].path], [0, 1, 'GET', `${BASE}/look`], 'look reads GET /overlay-menu/look');
    const lines = r.stdout.trim().split('\n');
    yes(/1 changed from the default/.test(lines[0]) && /^• look\.shape\s+pill$/.test(lines[1]) && /^\s+behavior\.haptics\s+true$/.test(lines[2]), 'every setting with its value, a changed one marked');
    answer = { status: 200, body: { ok: true, $axf: 'overlay-look-presets@1', preset: 'loud', presets: [{ id: 'loud', label: 'Loud', scope: 'all', builtin: true }, { id: 'colors-mono', label: 'Mono', scope: 'colors', builtin: true }, { id: 'mine', label: 'Mine', scope: 'all', builtin: false }] } };
    const p = await one(['look', 'presets']);
    eq([p.code, p.reqs[0].method, p.reqs[0].path], [0, 'GET', `${BASE}/look/presets`], 'look presets reads GET /overlay-menu/look/presets');
    const pl = p.stdout.trimEnd().split('\n');
    yes(pl[0].startsWith('• loud') && /colours only/.test(pl[1]) && /\(saved\)/.test(pl[2]), 'the loaded preset is marked, a colour set and a saved one are said');
  }
  for (const [argv, method, path, body, said, says] of [
    [['look', 'set', 'look.shape', 'pill'], 'PUT', '/look', { 'look.shape': 'pill' }, LOOK, /Overlay settings/],
    [['look', 'set', 'look.opacity', '75', 'behavior.haptics', 'false', 'colors.background', 'accent', 'behavior.idleAfter', '5s'], 'PUT', '/look',
      { 'look.opacity': 75, 'behavior.haptics': false, 'colors.background': 'accent', 'behavior.idleAfter': '5s' }, LOOK, /Overlay settings/],
    [['look', 'reset'], 'POST', '/look/reset', {}, { ...LOOK, reset: 'all' }, /reset everything to default/],
    [['look', 'reset', 'colors'], 'POST', '/look/reset', { group: 'colors' }, { ...LOOK, reset: 'colors' }, /reset colors to default/],
    [['look', 'preset', 'save', 'My', 'pill'], 'POST', '/look/presets', { name: 'My pill' }, { ...LOOK, saved: 'my-pill', preset: 'my-pill' }, /saved preset my-pill/],
    [['look', 'preset', 'apply', 'glass-pill'], 'POST', '/look/presets/glass-pill/apply', {}, { ...LOOK, applied: 'glass-pill', preset: 'glass-pill' }, /loaded preset glass-pill/],
    [['look', 'preset', 'delete', 'my-pill'], 'POST', '/look/presets/my-pill/delete', {}, { ...LOOK, deleted: 'my-pill' }, /deleted preset my-pill/],
  ]) {
    answer = { status: 200, body: said };
    const r = await one(argv);
    const line = argv.join(' ');
    eq([r.code, r.reqs.length], [0, 1], `${line} exits 0 with one request (stderr: ${r.stderr.slice(0, 300)})`);
    eq([r.reqs[0].method, r.reqs[0].path, r.reqs[0].body], [method, `${BASE}${path}`, body], `${line} goes to ${method} ${path}`);
    eq(r.reqs[0].auth, `Bearer ${TOKEN}`, `${line} sends the console token`);
    yes(says.test(r.stdout), `${line} says what it did`);
  }
  for (const argv of [['look', 'set'], ['look', 'set', 'look.shape'], ['look', 'set', 'shape', 'pill'], ['look', 'reset', 'sounds'], ['look', 'reset', 'look', 'colors'],
    ['look', 'preset'], ['look', 'preset', 'save'], ['look', 'preset', 'apply'], ['look', 'preset', 'apply', 'a', 'b'], ['look', 'presets', 'x'], ['look', 'wipe']]) {
    const r = await one(argv);
    yes(r.code !== 0, `${argv.join(' ')} exits non-zero`);
    eq(r.reqs.length, 0, `${argv.join(' ')} sends nothing`);
  }

  // ---- bad lines: refused, nothing sent ---------------------------------------------------------------------------------
  for (const argv of [['call-record'], ['bg-video', 'pause'], ['bg-audio', 'begin'], ['selfdestruct']]) {
    const r = await one(argv);
    yes(r.code !== 0, `${argv.join(' ')} exits non-zero`);
    eq(r.reqs.length, 0, `${argv.join(' ')} sends nothing`);
  }

  // ---- bubble: show / hide it on the phone ------------------------------------------------------------------------------
  for (const [verb, shown, says] of [['show', true, /bubble shown: sent to the phone/], ['hide', false, /bubble hidden: sent to the phone/]]) {
    answer = { status: 200, body: { ok: true, $axf: 'overlay-bubble@1', shown, pushed: { sent: true, id: 'c-1' } } };
    const r = await one(['bubble', verb]);
    eq([r.code, r.reqs[0].method, r.reqs[0].path, r.reqs[0].body], [0, 'PUT', `${BASE}/bubble`, { shown }], `bubble ${verb} PUTs /overlay-menu/bubble`);
    yes(says.test(r.stdout), `bubble ${verb} says what happened`);
  }
  for (const argv of [['bubble'], ['bubble', 'toggle'], ['bubble', 'show', 'now']]) {
    const r = await one(argv);
    yes(r.code !== 0 && r.reqs.length === 0, `${argv.join(' ')} is refused and sends nothing`);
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
