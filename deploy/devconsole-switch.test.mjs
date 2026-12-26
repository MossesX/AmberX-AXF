#!/usr/bin/env node
/**
 * The switch (deploy/devconsole-switch.mjs), practised end to end on a small store: the real Pipeline and Build Studio
 * plugins on the real shell (the Pipeline plugin's own test console, over loopback), the real relay, and a stand-in
 * for the old side (deploy/devconsole-switch.drill.mjs).
 *
 *   node deploy/devconsole-switch.test.mjs
 *
 * Fails when:
 *   - anything switches without an ask, or on the first ask
 *   - the switch does not wait for a landing build, or changes something while it waits
 *   - a step is skipped, the old store is written on the way over, or a build in progress is not handed on as it was
 *   - a part that fails leaves anything but the old pipeline in charge, or does not say why
 *   - a switch cut off half way is not put back by the next look, or one that was whole and only lost its last word is undone
 *   - the way back loses a plan made, a build moved or a plan archived on the new console, or puts one there twice
 *   - a way back that fails leaves anything but the new pipeline in charge
 *   - the timer runs for the sandbox, or its line names a secret
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drill, oldSide } from './devconsole-switch.drill.mjs';
import { targetOf } from './build-studio-copy.mjs';
import { LOCK, canon, charge, cronFile, cronText, hands, main, tick } from './devconsole-switch.mjs';

const here = dirname(fileURLToPath(import.meta.url));
let passed = 0; let failed = 0;
const check = (name, ok, detail = '') => { if (ok) passed++; else { failed++; console.error(`FAIL ${name}${detail ? `: ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)}` : ''}`); } };

const T0 = '2026-12-25T09:00:00.000Z';
const step = (id, title, status, files, extra = {}) => ({ id, title, text: `Do ${title}`, status, done: status === 'done', files, model: '', createdAt: T0, updatedAt: T0, ...extra });
const plan = (id, title, status, extra = {}) => ({
  id, kind: 'plan', title, notes: `Notes of ${title}`, status, type: 'feature', app: 'devconsole', priority: 'P1', model: '', tags: [], scopes: [], emergency: false, queueRank: 0, createdAt: T0, updatedAt: T0, statusAt: T0, by: 'Brett',
  steps: [step(`${id}-s1`, 'One', 'todo', [`${id}/a.ts`]), step(`${id}-s2`, 'Two', 'todo', [`${id}/b.ts`])],
  history: [{ at: T0, by: 'Brett', from: '', to: 'planned', why: 'new plan' }], build: {}, ...extra,
});
const sent = (to) => [{ at: T0, by: 'Brett', from: '', to: 'planned', why: 'new plan' }, { at: T0, by: 'Brett', from: 'planned', to: 'queued', why: 'sent' }, ...(to === 'queued' ? [] : [{ at: T0, by: 'pipeline', from: 'queued', to, why: 'started' }])];

/** A small old store: plans, a queue, a build in progress with a running step, a landed build, an archive. */
const seed = () => ({
  doc: {
    rev: 41,
    items: [
      plan('p-plan', 'Tidy the settings', 'planned'),
      plan('p-q1', 'Queued first', 'queued', { queueRank: 1, sentAt: T0, history: sent('queued') }),
      plan('p-build', 'Port the grid', 'building', {
        queueRank: 0.5, sentAt: T0, startedAt: T0, history: sent('building'),
        steps: [step('g1', 'Model', 'done', ['grid/model.ts'], { result: 'the model is in', startedAt: T0, finishedAt: T0 }), step('g2', 'Screen', 'running', ['grid/screen.ts'], { startedAt: new Date().toISOString() }), step('g3', 'Tests', 'todo', ['grid/test.ts'])],
        build: { branch: 'claude/port-the-grid', split: { how: 'words', lines: ['3 steps'] }, pipeline: { adapter: 'pipeline-v1', state: 'queued' } },
      }),
      plan('p-done', 'Landed thing', 'landed', { finishedAt: T0, history: [...sent('building'), { at: T0, by: 'pipeline', from: 'landing', to: 'landed', why: 'merged' }] }),
    ],
    control: { paused: false, why: '', by: '', at: '' }, laneControl: { test: { paused: false, why: '', by: '', at: '' } },
    apps: [{ id: 'devconsole', name: 'Dev Console', description: '' }], undo: [], rules: [],
  },
  archive: [
    { id: 'bs-p-old1', kind: 'plan', title: 'Old plan one', status: 'planned', sourceSet: 'bs', sourceId: 'p-old1', archivedAt: T0, archivedBy: 'Brett', reason: 'done', item: { id: 'p-old1', title: 'Old plan one', steps: [] } },
    { id: 'orchestrator.build.77', kind: 'build-record', title: 'Old build 77', status: 'landed', sourceSet: 'orchestrator', sourceId: '77', archivedAt: T0, archivedBy: 'import', reason: '', item: { id: 'b-77', source: { raw: true } } },
  ],
  runs: [],
});

/** The Pipeline plugin's own test console (the real plugins on the real shell), over loopback. */
async function testConsole() {
  const test = resolve(here, '../apps/devconsole/plugins/pipeline/pipeline.test.ts'); // axf-not-plugin:pipeline (the new console's own plugin folder)
  const child = spawn('npx', ['-y', 'tsx', test, 'serve', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const url = await new Promise((done, bad) => {
    let out = '';
    const t = setTimeout(() => bad(new Error('the test console did not start in 90 s')), 90_000);
    child.stdout.on('data', (d) => { out += d; const m = /http:\/\/127\.0\.0\.1:\d+/.exec(out); if (m) { clearTimeout(t); done(m[0]); } });
    child.on('exit', (code) => bad(new Error(`the test console ended (${code})`)));
  });
  return { url, stop: async () => { try { await fetch(`${url}/test/stop`, { method: 'POST' }); } catch { /* gone */ } child.kill(); } };
}

/** In front of the console: everything goes through, but after `limit` steps of the switch no more are taken (the console "stops answering" for them). */
async function stepDropper(target) {
  const st = { limit: Infinity, steps: 0 };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', async () => {
      let command = '';
      try { command = JSON.parse(body || '{}').command ?? ''; } catch { /* not a command */ }
      if (command === 'pipeline.switchover.step' && ++st.steps > st.limit) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, code: 'failed', message: 'dropped by the test' })); return; }
      const r = await fetch(`${target}${req.url}`, { method: req.method, headers: { 'content-type': 'application/json' }, ...(req.method === 'POST' ? { body } : {}) });
      res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(await r.text());
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, st, close: () => new Promise((r) => server.close(r)) };
}

async function run() {
  // the timer
  const line = cronText({ node: '/usr/bin/node', script: '/opt/axf/deploy/devconsole-switch.mjs', log: '/var/log/devconsole-switch.log', file: '/etc/cron.d/devconsole-switch' });
  check('the timer is one look a minute, one at a time, as root, for the live console', line.includes('* * * * * root if [ -f /opt/axf/deploy/devconsole-switch.mjs ]; then flock -n /run/devconsole-switch.lock timeout 7200 /usr/bin/node /opt/axf/deploy/devconsole-switch.mjs tick --to live >> /var/log/devconsole-switch.log 2>&1; else rm -f /etc/cron.d/devconsole-switch; fi'), line);
  check('the timer names no secret', !/token|secret|bearer/i.test(line));
  check('the switch holds the lock both pipelines\' passes take', LOCK === '/run/axf-pipeline-v1.lock');
  const dir = mkdtempSync(join(tmpdir(), 'switch-test-'));
  const said = [];
  check('the sandbox gets no timer', (await main(['install', '--to', 'sandbox'], { AXF_SWITCH_CRON_DIR: dir }, (l) => said.push(l))) === 0 && !existsSync(cronFile(dir)) && /nothing switches there/.test(said.join(' ')), said);
  check('the live console gets it, and uninstall removes it', (await main(['install', '--to', 'live'], { AXF_SWITCH_CRON_DIR: dir, AXF_SWITCH_LOG: '/tmp/x.log' }, () => undefined)) === 0 && /tick --to live/.test(readFileSync(cronFile(dir), 'utf8'))
    && (await main(['uninstall'], { AXF_SWITCH_CRON_DIR: dir }, () => undefined)) === 0 && !existsSync(cronFile(dir)));
  check('an unknown verb is refused', (await main(['switch-now'], {}, () => undefined)) === 2);
  check('two values with their keys in another order are the same', canon({ a: 1, b: { c: [1, { e: 2, d: 3 }] } }) === canon({ b: { c: [1, { d: 3, e: 2 }] }, a: 1 }) && canon({ a: 1 }) !== canon({ a: 2 }));

  // the whole practice, on the real plugins
  const wallFile = join(dir, 'env');
  writeFileSync(wallFile, 'AMBERX_WALL_SECRET=a-wall-secret-for-the-test-console-0123456789\n');
  const consoleNow = await testConsole();
  const stand = await oldSide(seed());
  try {
    const out = await drill({ stand, full: true, env: { PATH: process.env.PATH, HOME: process.env.HOME, BUILD_STUDIO_COPY_URL: consoleNow.url, BUILD_STUDIO_COPY_WALL_FILE: wallFile, BUILD_STUDIO_COPY_STATE_DIR: dir, AXF_DATA_CONF: join(dir, 'no-conf') }, log: process.argv.includes('--verbose') ? console.log : undefined, verbose: process.argv.includes('--verbose') });
    for (const c of out.checks) check(c.name, c.ok, c.detail);
    check('the drill ran every part', out.checks.length >= 29, String(out.checks.length));

    // telling must never break or undo the switch: the console takes the first word, then no step at all
    const proxy = await stepDropper(consoleNow.url);
    try {
      const env = { PATH: process.env.PATH, HOME: process.env.HOME, BUILD_STUDIO_COPY_URL: proxy.url, BUILD_STUDIO_COPY_WALL_FILE: wallFile, BUILD_STUDIO_COPY_STATE_DIR: dir, AXF_DATA_CONF: join(dir, 'no-conf'), BUILD_STUDIO_COPY_DATA_URL: stand.url, BUILD_STUDIO_COPY_OLD_URL: stand.url,
        BUILD_STUDIO_COPY_RELAY: resolve(here, '../apps/devconsole/plugins/build-studio/relay.ts'), AXF_SWITCH_COUNTS: 'off', AXF_SWITCH_COPY_TIMER: 'off', AXF_SWITCH_LOCK: 'off', AXF_SWITCH_BACKUP: 'off' }; // axf-not-plugin:build-studio (the new console's own plugin folder)
      const io = () => hands(targetOf(['--to', 'sandbox']), env, () => undefined);
      const asked = await io().run('pipeline.switchover', { confirm: true, rehearsal: true, by: 'test' });
      proxy.st.steps = 0; proxy.st.limit = 1;
      const code = await tick(io());
      const c = await charge(io());
      const row = (await io().run('pipeline.switchover.status')).run;
      check('the console stops taking the steps: the switch still goes all the way', asked.asked === true && code === 0 && c.driverNew && c.newOn && c.oldOn === false, { code, c });
      check('the row was not told, so it still reads as switching', row.state === 'running', row.state);
      proxy.st.limit = Infinity;
      const next = await tick(io());
      const c2 = await charge(io());
      const row2 = (await io().run('pipeline.switchover.status')).run;
      check('the next look finds it done and undoes nothing', next === 0 && row2.state === 'done' && row2.result === 'switched' && c2.driverNew && c2.newOn && c2.oldOn === false, { state: row2.state, note: row2.note, c2 });
    } finally { await proxy.close(); }
  } finally { await stand.close(); await consoleNow.stop(); rmSync(dir, { recursive: true, force: true }); }
}

run().then(() => {
  console.log(`devconsole-switch: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}, (e) => { console.error(`devconsole-switch: the test itself failed: ${e instanceof Error ? e.stack : e}`); process.exit(1); });
