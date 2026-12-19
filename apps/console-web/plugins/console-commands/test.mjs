#!/usr/bin/env node
/**
 * Console commands plugin: CLI words → control@1 commands, the runner (gate + resolve + deliver), answers as text,
 * sending to a console (fake fetch), the `run` stdin entry the server uses.
 *   node apps/console-web/plugins/console-commands/test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.AXF_CONSOLE_COMMANDS_DATA_DIR = mkdtempSync(join(tmpdir(), 'cc-'));
const { commandFromArgv, formatAnswer, formatShotState, runConsole, saveShots, sendOverlay, sendToConsole, confirmSalt } = await import('./console.mjs');
const { inkOf, nativeFailure, shotLine, shotPlan, shotProblem, SHOT_MIN_INK } = await import('./web/shotcheck.mjs');

let n = 0;
const t = (name, fn) => { fn(); n++; };

t('CLI words', () => {
  assert.deepEqual(commandFromArgv(['open', 'plan', 'studio']).command, { op: 'act', target: 'console.screens', path: 'plan studio', action: 'open' });
  assert.deepEqual(commandFromArgv(['console', 'settings', 'plugins/sample-tools', '--anchor', 'setting:x', '--to', 'all']).command, { op: 'act', target: 'console.settings', path: 'plugins/sample-tools', action: 'open', input: { to: 'all', anchor: 'setting:x' } });
  assert.deepEqual(commandFromArgv(['action', 'swap', 'color-theme', 'dark', '--confirm', 'c1.x']).command, { op: 'act', target: 'console.actions', path: 'swap', action: 'run', input: { args: ['color-theme', 'dark'] }, confirm: 'c1.x' });
  assert.deepEqual(commandFromArgv(['back']).command, { op: 'act', target: 'console.nav', path: 'here', action: 'back' });
  assert.deepEqual(commandFromArgv(['where']).command, { op: 'get', target: 'console.nav', path: 'here' });
  assert.deepEqual(commandFromArgv(['list', 'actions', 'theme']).command, { op: 'list', target: 'console.actions', select: { q: 'theme' } });
  assert.deepEqual(commandFromArgv(['list', 'plan']).command, { op: 'list', target: 'console.screens', select: { q: 'plan' } });
  assert.deepEqual(commandFromArgv(['clients']).command, { op: 'list', target: 'console.clients' });
  assert.ok(commandFromArgv(['open']).error, 'open without a screen is a usage error');
  assert.ok(commandFromArgv(['explode']).error, 'unknown verb');
});

t('CLI overlay verbs (AmberX overlay on the phone)', () => {
  assert.deepEqual(commandFromArgv(['console', 'overlay', 'expand']).overlay, { verb: 'expand' });
  assert.deepEqual(commandFromArgv(['overlay', 'collapse']).overlay, { verb: 'collapse' });
  assert.deepEqual(commandFromArgv(['overlay', 'open', 'https://console.amberxai.com/?axf-view=builds']).overlay, { verb: 'open', url: 'https://console.amberxai.com/?axf-view=builds' });
  assert.ok(commandFromArgv(['overlay', 'open']).error, 'open needs a page');
  assert.ok(commandFromArgv(['overlay', 'spin']).error, 'unknown overlay verb');
});

const NOW = Date.now();
const clients = [{ id: 'tab-1', lastUsed: NOW, lastSeen: NOW, here: { screen: 'home' }, catalog: { items: [
  { kind: 'screen', id: 'plan-studio', label: 'Plan Studio' }, { kind: 'screen', id: 'home', label: 'Home' },
  { kind: 'action', id: 'assets.reset', label: 'Reset to defaults' }, { kind: 'action', id: 'terminal.open', label: 'Open output terminal' },
  { kind: 'bogus', id: 'x' },
] } }];

t('runner: gate, resolve, deliver', () => {
  const r = runConsole({ op: 'act', target: 'console.screens', path: 'plan studio', action: 'open' }, { clients, by: 'claude' });
  assert.ok(r.ok && r.deliver.to[0] === 'tab-1' && r.deliver.message.target === 'plan-studio' && r.audit.by === 'claude', JSON.stringify(r));
  assert.equal(runConsole({ op: 'act', target: 'console.screens', path: 'plan studio', action: 'open' }, { clients, grants: ['control.console.read'] }).code, 'denied', 'navigate needs its permission');
  assert.equal(runConsole({ op: 'list', target: 'tokens.layout' }, { clients }).code, 'invalid', 'only console targets');
  assert.equal(runConsole({ op: 'set', target: 'console.screens', path: 'home', value: 1 }, { clients }).code, 'invalid', 'screens are not set');
  const c1 = runConsole({ op: 'act', target: 'console.actions', path: 'assets.reset', action: 'run' }, { clients });
  assert.equal(c1.code, 'confirmation_required');
  assert.ok(runConsole({ op: 'act', target: 'console.actions', path: 'assets.reset', action: 'run', confirm: c1.confirm }, { clients }).ok, 'confirmed');
  assert.equal(runConsole({ op: 'list', target: 'console.screens' }, { clients }).items.length, 2, 'bogus catalog items dropped');
  const none = runConsole({ op: 'act', target: 'console.nav', path: 'here', action: 'back' }, { clients: [] });
  assert.equal(none.code, 'not_found', 'no console open');
  assert.equal(none.noConsole, true, 'no console open is flagged, so the server queues it (console-wake)');
  assert.ok(!runConsole({ op: 'act', target: 'console.screens', path: 'nothing-here', action: 'open' }, { clients: [{ id: 'tab-1', lastSeen: Date.now(), catalog: { items: [{ kind: 'screen', id: 'home', label: 'Home' }] } }] }).noConsole, 'an unknown screen is not flagged');
  assert.ok(confirmSalt().length >= 32, 'salt kept in the data folder');
});

t('recent = the console in front (Molly)', () => {
  const cat = { items: [{ kind: 'screen', id: 'home', label: 'Home' }] };
  // the console inside Molly was touched last but Molly shows another app now; the phone's console is on screen
  const two = [
    { id: 'in-molly', app: 'molly/console-web', host: 'molly', front: false, lastUsed: NOW, lastSeen: NOW, catalog: cat },
    { id: 'phone-1', front: true, lastUsed: NOW - 60_000, lastSeen: NOW, catalog: cat },
  ];
  const r = runConsole({ op: 'act', target: 'console.screens', path: 'home', action: 'open' }, { clients: two });
  assert.deepEqual(r.deliver.to, ['phone-1'], 'the visible one wins over the one used last');
  two[0].front = true;
  assert.deepEqual(runConsole({ op: 'act', target: 'console.screens', path: 'home', action: 'open' }, { clients: two }).deliver.to, ['in-molly'], 'both in front: used last');
  const list = runConsole({ op: 'list', target: 'console.clients' }, { clients: two });
  const m = list.items.find((c) => c.id === 'in-molly');
  assert.ok(m.app === 'molly/console-web' && m.host === 'molly' && m.front === true, JSON.stringify(m));
  assert.equal(list.items.find((c) => c.id === 'phone-1').host, undefined, 'standalone has no host');
});

t('answers as text', () => {
  assert.equal(formatAnswer({ ok: true, op: 'act', action: 'open', target: 'console.screens', item: { id: 'plan-studio', label: 'Plan Studio' }, delivered: [{ client: 'tab-1', ok: true, message: 'opened Plan Studio' }] }), '✓ open Plan Studio (plan-studio) → tab-1: opened Plan Studio');
  assert.ok(formatAnswer({ ok: true, op: 'act', action: 'open', target: 'console.screens', item: { id: 'home', label: 'Home' }, queued: true, message: 'queued, waiting for the console' }).startsWith('queued: open Home'), 'queued');
  assert.ok(formatAnswer({ ok: true, op: 'act', action: 'open', target: 'console.screens', item: { id: 'home', label: 'Home' }, delivery: { how: 'woke via AmberX' }, delivered: [{ client: 'tab-1', ok: true, message: 'opened Home' }] }).includes('(woke via AmberX)'), 'says how');
  assert.ok(formatAnswer({ ok: false, code: 'confirmation_required', message: 'm', confirm: 'c1.abc' }).includes('c1.abc'));
  assert.equal(formatAnswer({ ok: true, op: 'list', target: 'console.clients', items: [] }), 'no console is open right now');
  assert.ok(formatAnswer({ ok: true, op: 'get', target: 'console.nav', value: { screen: 'home' } }).includes('screen home'));
});

let sent = null;
const fakeFetch = async (url, init) => { sent = { url, init }; return { status: 200, text: async () => JSON.stringify({ ok: true, op: 'act', echoed: JSON.parse(init.body) }) }; };
const r = await sendToConsole({ op: 'act', target: 'console.nav', path: 'here', action: 'home' }, { base: 'https://c.example/', token: 'tok', fetch: fakeFetch });
{
  let seen = null;
  const o = await sendOverlay({ verb: 'expand' }, { base: 'https://c.example/', token: 'tok', fetch: async (url, init) => { seen = { url, init }; return { status: 200, text: async () => JSON.stringify({ ok: true, verb: 'expand', message: 'AmberX opened it full screen in its overlay' }) }; } });
  t('sendOverlay', () => {
    assert.equal(seen.url, 'https://c.example/api/console/overlay');
    assert.equal(seen.init.headers.authorization, 'Bearer tok');
    assert.deepEqual(JSON.parse(seen.init.body), { verb: 'expand' });
    assert.ok(o.ok);
  });
  const down = await sendOverlay({ verb: 'collapse' }, { base: 'https://c.example', fetch: async () => { throw new Error('offline'); } });
  t('sendOverlay never throws', () => assert.ok(!down.ok && /offline/.test(down.message)));
}
t('sendToConsole', () => {
  assert.equal(sent.url, 'https://c.example/api/console');
  assert.equal(sent.init.headers.authorization, 'Bearer tok');
  assert.equal(r.echoed.$axf, 'control@1');
});
const down = await sendToConsole({ op: 'list', target: 'console.clients' }, { base: 'https://c.example', fetch: async () => { throw new Error('offline'); } });
t('network trouble is an answer', () => assert.equal(down.code, 'unexpected'));

t('run on stdin (what the server calls)', () => {
  const p = spawnSync(process.execPath, [fileURLToPath(new URL('./console.mjs', import.meta.url)), 'run'], { input: JSON.stringify({ command: { op: 'act', target: 'console.screens', path: 'home', action: 'open' }, grants: ['*'], by: 'mcp', clients }), encoding: 'utf8', env: process.env });
  const j = JSON.parse(p.stdout.trim().split('\n').pop());
  assert.ok(j.ok && j.deliver.message.target === 'home', p.stderr || p.stdout);
});

t('screenshot: CLI words, saved image, one-line state', () => {
  assert.deepEqual(commandFromArgv(['screenshot']).command, { op: 'act', target: 'console.nav', path: 'here', action: 'screenshot' });
  const p = commandFromArgv(['console', 'screenshot', '--address', 'view:settings', '--to', 'all', '--out', 'x.png']);
  assert.deepEqual(p.command, { op: 'act', target: 'console.nav', path: 'here', action: 'screenshot', input: { to: 'all', address: 'view:settings' } });
  assert.equal(p.out, 'x.png');
  assert.deepEqual(commandFromArgv(['shot', '--selector', '.fx-dialog']).command.input, { selector: '.fx-dialog' });
  const dir = mkdtempSync(join(tmpdir(), 'cc-shot-'));
  const r = { ok: true, op: 'act', target: 'console.nav', action: 'screenshot', status: 'delivered', images: [{ client: 'cc-1', mime: 'image/png', data: Buffer.from('png').toString('base64'), width: 800, height: 600 }],
    state: { screen: 'settings', screenLabel: 'Settings', tabs: { 'view:settings/tab:settings.tabs': 'appearance' }, dialog: 'asset-json', selection: 'grid:q/row:b1', scroll: { fraction: 0.5 } } };
  const [file] = saveShots(r, join(dir, 'shot.png'));
  assert.equal(readFileSync(file, 'utf8'), 'png');
  assert.ok(!('data' in r.images[0]), 'the image data is dropped from what is printed');
  const line = formatAnswer(r);
  assert.ok(line.startsWith('✓ screenshot →') && line.includes('800×600'), line);
  assert.ok(formatAnswer({ ...r, images: [{ ...r.images[0], capture: 'native' }] }).includes('800×600 (native capture)'), 'the answer says which kind of capture came back');
  assert.ok(formatAnswer({ ...r, images: [{ ...r.images[0], capture: 'page' }] }).includes('(re-render of the page)'));
  assert.equal(formatShotState(r.state), 'screen Settings (settings) · tabs settings.tabs=appearance · dialog asset-json · selection grid:q/row:b1 · scroll 50%');
  assert.ok(formatAnswer({ ...r, images: [], status: 'failed', message: 'not on the screen' }).startsWith('✗ screenshot: not on the screen'));
  assert.ok(formatAnswer({ ...r, images: [], status: 'pending', queued: true }).startsWith('pending: screenshot'));
});

/**
 * A fake screen, W×H RGBA, laid out like Build Studio's Orchestrator tab on the phone: a banner across the top, the
 * tab row, and the middle pane (the orchestrator table) below. `ink` draws text-like strokes into a rectangle.
 */
const W = 360, H = 640;
const screen = (bg = [20, 22, 28]) => { const d = new Uint8ClampedArray(W * H * 4); for (let i = 0; i < W * H; i++) d.set([...bg, 255], i * 4); return d; };
const ink = (d, x0, y0, x1, y1, c = [230, 230, 235]) => { for (let y = y0; y < y1; y += 4) for (let x = x0; x < x1; x++) if ((x >> 2) % 3) d.set([...c, 255], (y * W + x) * 4); };
const BANNER = { name: 'the banner', x: 0, y: 0, w: W, h: 56, content: true };
const MIDDLE = { name: 'the main pane', x: 0, y: 104, w: W, h: 536, content: true };
const DIALOG = { name: 'the open dialog', x: 30, y: 200, w: 300, h: 240, content: true };

t('screenshot: the Orchestrator tab\'s middle pane is in the shot, never blank', () => {
  const drawn = screen();
  ink(drawn, 8, 8, 300, 48); ink(drawn, 8, 64, 340, 96); ink(drawn, 12, 120, 340, 600);
  assert.equal(shotProblem(drawn, W, H, [BANNER, MIDDLE]), '', 'a drawn orchestrator table passes');
  assert.ok(inkOf(drawn, W, H, MIDDLE).ink >= SHOT_MIN_INK, 'its rows are ink in the middle pane');
  // the old re-render: banner and tab row drawn, the middle pane one flat colour
  const blank = screen();
  ink(blank, 8, 8, 300, 48); ink(blank, 8, 64, 340, 96);
  const why = shotProblem(blank, W, H, [BANNER, MIDDLE]);
  assert.match(why, /blank in the main pane/, 'a blank middle pane is refused, saying where');
  // half-drawn: only the pane's border and one corner stroke (under the ink floor) made it
  const half = screen();
  ink(half, 8, 8, 300, 48);
  for (let x = 0; x < W; x++) half.set([90, 90, 90, 255], (104 * W + x) * 4);
  half.set([200, 200, 200, 255], (300 * W + 100) * 4);
  assert.match(shotProblem(half, W, H, [BANNER, MIDDLE]), /main pane/, 'a border and a speck are not content');
  // an empty pane (nothing to show) may be flat: only parts the page says hold content are checked
  assert.equal(shotProblem(blank, W, H, [BANNER, { ...MIDDLE, content: false }]), '');
  assert.match(shotProblem(screen(), W, H, []), /one flat colour/, 'a frame with nothing drawn at all is refused');
  assert.match(shotProblem(new Uint8ClampedArray(4), W, H, []), /no pixels/);
});

t('screenshot: an open dialog shows in the shot', () => {
  const withDialog = screen();
  ink(withDialog, 12, 120, 340, 600);
  for (let y = DIALOG.y; y < DIALOG.y + DIALOG.h; y++) for (let x = DIALOG.x; x < DIALOG.x + DIALOG.w; x++) withDialog.set([44, 46, 56, 255], (y * W + x) * 4);
  ink(withDialog, DIALOG.x + 12, DIALOG.y + 12, DIALOG.x + DIALOG.w - 12, DIALOG.y + 80);
  assert.equal(shotProblem(withDialog, W, H, [MIDDLE, DIALOG]), '', 'the dialog\'s text is in the image');
  const lost = screen();
  ink(lost, 12, 120, 340, 600);
  for (let y = DIALOG.y; y < DIALOG.y + DIALOG.h; y++) for (let x = DIALOG.x; x < DIALOG.x + DIALOG.w; x++) lost.set([44, 46, 56, 255], (y * W + x) * 4);
  assert.match(shotProblem(lost, W, H, [MIDDLE, DIALOG]), /blank in the open dialog/, 'a dialog drawn as an empty box is refused');
});

t('screenshot: native on the phone, says which kind, and why when it fails', () => {
  assert.deepEqual(shotPlan({ shell: true, native: true }), { kind: 'native' }, 'the phone shell: the real pixels');
  assert.equal(shotPlan({ shell: false, native: false }).kind, 'page', 'a desktop browser: a re-render');
  const old = shotPlan({ shell: true, native: false });
  assert.ok(old.kind === 'native' && /no screenshot call/.test(old.error), 'a phone shell with no screenshot call errors, never re-renders');
  assert.match(nativeFailure('the phone app took longer than 6 s'), /real screen capture failed \(the phone app took longer than 6 s\); no image was sent/);
  assert.equal(shotLine('', { width: 360, height: 640, capture: 'native' }), 'captured the screen (360×640, native capture)');
  assert.match(shotLine('view:build-studio', { width: 1600, height: 900, capture: 'page', note: 'a desktop browser cannot read its own pixels' }), /re-render of the page\): a desktop browser/);
  const src = readFileSync(fileURLToPath(new URL('./web/capture.ts', import.meta.url)), 'utf8');
  assert.ok(src.includes('shotPlan(') && src.includes('nativeFailure(') && src.includes('shotProblem('), 'the capture uses these checks');
  assert.ok(!/re-render[^\n]*\(\$\{shellError\}/.test(src) && !src.includes('shellError'), 'no fallback to a re-render after a failed native capture');
});

console.log(`✓ console-commands: ${n} tests passed`);
