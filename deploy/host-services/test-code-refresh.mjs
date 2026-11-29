#!/usr/bin/env node
/**
 * code-refresh test: host daemons restart on new code after a pull (deploy/host-services/code-refresh.mjs).
 *   1. pure rules: whose code a file is (imports followed), stale or not, restart order, the systems check item
 *   2. the pass against a fake host: only stale daemons, one at a time, host-api last, a daemon mid-job is waited for
 *      and then skipped, a daemon that does not come back ends the pass, a dry run restarts nothing
 *   3. headCommit without git: loose ref, packed refs, detached HEAD, a linked worktree
 *   4. end to end: a throwaway git checkout with three real daemons (two workers + the host API) behind a stub
 *      systemctl; a commit that touches one worker's import restarts that worker only; a commit to axf-hostd.mjs
 *      restarts all three, one after the other; a status-only commit restarts nothing; the host API shows each
 *      daemon's commit; the lock lets one refresh run at a time
 *   5. the callers: the update script runs the hook after every pull, the root tasks and the installers call it
 *   node deploy/host-services/test-code-refresh.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { request } from 'node:http';
import * as C from './code-refresh.mjs';
import { codeItem } from './workers/systems-check.mjs';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const T = mkdtempSync(join(tmpdir(), 'axf-code-refresh-'));
let n = 0;
const procs = new Set();
async function t(name, fn) { await fn(); n += 1; console.log(`  ✓ ${name}`); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const A = 'a'.repeat(40), B = 'b'.repeat(40), HEAD = 'f'.repeat(40);

try {
  // ---------------------------------------------------------------- 1. pure rules
  await t('codeFiles follows static, side-effect, dynamic and JSON imports, and nothing else', () => {
    const files = {
      'deploy/host-services/axf-hostd.mjs': "import { x } from '../../framework/core/a.mjs';\nimport * as H from \"../../framework/core/b.mjs\";\nimport fs from 'node:fs';\nimport pkg from 'some-package';",
      'framework/core/a.mjs': "import './side.mjs';\nconst m = await import('./lazy.mjs');\nexport { y } from './re.mjs';\nimport map from '../schemas/map.json' with { type: 'json' };",
      'framework/core/b.mjs': "// import './comment-only.mjs' is still followed when the file exists\nimport '../../../outside.mjs';",
      'framework/core/side.mjs': '', 'framework/core/lazy.mjs': '', 'framework/core/re.mjs': '', 'framework/schemas/map.json': '{}', 'framework/core/unrelated.mjs': "import './a.mjs';",
    };
    const got = [...C.codeFiles(['deploy/host-services/axf-hostd.mjs', 'deploy/host-services/workers/gone.mjs'], (f) => files[f] ?? null)].sort();
    assert.deepEqual(got, ['deploy/host-services/axf-hostd.mjs', 'framework/core/a.mjs', 'framework/core/b.mjs', 'framework/core/lazy.mjs', 'framework/core/re.mjs', 'framework/core/side.mjs', 'framework/schemas/map.json']);
  });

  await t('the real daemons: builds-live owns framework/cli/builds-live.mjs, hub-sync does not; every daemon owns axf-hostd.mjs', () => {
    const read = (f) => { try { return readFileSync(join(REPO, f), 'utf8'); } catch { return null; } };
    const of = (id) => C.codeFiles(C.ownCode({ id, runner: `deploy/host-services/workers/${id}.mjs` }).entries, read);
    assert.ok(of('builds-live').has('framework/cli/builds-live.mjs') && of('builds-live').has('deploy/host-services/axf-hostd.mjs'));
    assert.ok(!of('hub-sync').has('framework/cli/builds-live.mjs') && of('hub-sync').has('framework/core/host-services.mjs'));
    assert.ok(![...of('builds-live')].some((f) => f.startsWith('apps/console-web/web/') || f.startsWith('_claude/')));
    const api = C.ownCode({ id: 'host-api', runner: 'deploy/host-services/axf-hostd.mjs' });
    assert.deepEqual(api.entries, ['deploy/host-services/axf-hostd.mjs']);
    assert.ok(api.isManifest('deploy/host-services/services/builds-live.json') && api.isManifest('deploy/lander/host-service.json'));
    const bl = C.ownCode({ id: 'builds-live', runner: 'deploy/host-services/workers/builds-live.mjs' });
    assert.ok(bl.isManifest('deploy/host-services/services/builds-live.json') && !bl.isManifest('deploy/host-services/services/hub-sync.json'));
  });

  await t('verdict: stale only when its own files changed; behind main on other files is current', () => {
    const files = new Set(['deploy/host-services/axf-hostd.mjs', 'framework/cli/builds-live.mjs']);
    const run = { commit: A, startedAt: '2026-11-28T16:29:00.000Z' };
    assert.equal(C.verdict({ run: { ...run, commit: HEAD }, head: HEAD, changed: [], files }).stale, false);
    const behind = C.verdict({ run, head: HEAD, changed: ['_claude/builds/store.json', 'apps/console-web/web/app.tsx'], behind: 41, files });
    assert.deepEqual([behind.stale, behind.behind, behind.changedCount, behind.why], [false, 41, 0, '41 commit(s) behind HEAD, none touching its code']);
    const stale = C.verdict({ run, head: HEAD, changed: ['_claude/x.json', 'framework/cli/builds-live.mjs', 'deploy/host-services/services/builds-live.json'], behind: 3, files, isManifest: (f) => f.endsWith('services/builds-live.json') });
    assert.deepEqual([stale.stale, stale.changed, stale.commit, stale.startedAt], [true, ['deploy/host-services/services/builds-live.json', 'framework/cli/builds-live.mjs'], A, run.startedAt]);
    assert.equal(C.verdict({ run: { commit: '' }, head: HEAD, changed: [], files }).stale, true, 'a daemon that reports no commit predates the hook: restarted once');
    assert.equal(C.verdict({ run, head: HEAD, changed: null, files }).stale, true, 'a start commit git does not know cannot be called current');
    assert.equal(C.verdict({ run, head: '', changed: [], files }).stale, false, 'no HEAD: nothing to compare, nothing restarted');
    const many = C.verdict({ run, head: HEAD, changed: Array.from({ length: 60 }, (_, i) => `f${i}.mjs`), files: new Set(Array.from({ length: 60 }, (_, i) => `f${i}.mjs`)) });
    assert.deepEqual([many.changed.length, many.changedCount], [C.LIMITS.changedShown, 60]);
  });

  await t('restart order: workers by id, the host API last', () => {
    assert.deepEqual(C.restartOrder(['systems-check', 'host-api', 'builds-live', 'agent-swarm']), ['agent-swarm', 'builds-live', 'systems-check', 'host-api']);
  });

  await t('systems check item: green on current code, says a restart is under way, amber when it is still stale a pass later', () => {
    const row = (id, stale) => ({ id, active: true, commit: stale ? A : HEAD, startedAt: '2026-11-28T16:29:00.000Z', stale, why: stale ? '2 of its own file(s) changed since aaaaaaaaa' : 'on HEAD', changed: stale ? ['framework/cli/builds-live.mjs', 'framework/cli/builds-store.mjs'] : [], changedCount: stale ? 2 : 0 });
    const ok = codeItem({ head: HEAD, services: [row('builds-live', false), row('hub-sync', false), { id: 'maintenance', active: false }] });
    assert.deepEqual([ok.status, ok.stale], ['ok', []]); assert.match(ok.message, /2 host service\(s\) run current code \(HEAD fffffffff\): builds-live fffffffff, hub-sync fffffffff/);
    const first = codeItem({ head: HEAD, services: [row('builds-live', true), row('hub-sync', false)] }, []);
    assert.deepEqual([first.status, first.stale, first.fix], ['ok', ['builds-live'], null]); assert.match(first.message, /being restarted now/);
    const stuck = codeItem({ head: HEAD, services: [row('builds-live', true), row('hub-sync', false)] }, ['builds-live']);
    assert.equal(stuck.status, 'warn'); assert.deepEqual(stuck.fix, { service: 'systems-check', action: 'fix', args: { check: 'host-code' } });
    assert.match(stuck.message, /builds-live runs aaaaaaaaa loaded 2026-11-28T16:29:00.000Z: 2 of its own file\(s\) changed since aaaaaaaaa \(framework\/cli\/builds-live.mjs, framework\/cli\/builds-store.mjs\)/);
    assert.equal(codeItem(null).status, 'warn');
  });

  // ---------------------------------------------------------------- 2. the pass, against a fake host
  /** A fake host: services { id: { commit, files?: [own file], busyFor?: polls, dead?: true, active?: false } }. */
  function fake(services, { head = HEAD, changed = { [A]: ['own/a.mjs', 'deploy/host-services/axf-hostd.mjs'], [B]: ['_claude/builds/store.json'] } } = {}) {
    const log = []; let down = 0; let maxDown = 0;
    const st = Object.fromEntries(Object.entries(services).map(([id, s]) => [id, { pid: 100, active: true, busyFor: 0, ...s }]));
    const io = {
      hostApiId: 'host-api', log: () => {}, now: () => '2026-11-29T21:00:00.000Z', sleep: async () => {},
      manifests: () => Object.keys(st).map((id) => ({ id, unit: `axf-${id}.service`, kind: 'daemon', runner: `own/${st[id].file || 'a'}.mjs` })),
      read: (f) => (f.startsWith('own/') || f === 'deploy/host-services/axf-hostd.mjs' ? '' : null),
      head: async () => head,
      changed: async (from) => changed[from] ?? null,
      behind: async () => 7,
      // a restarted daemon takes three looks to come back (a dead one never does)
      active: async (m) => {
        const s = st[m.id];
        if (s.restarting && !s.dead) { s.restarting -= 1; if (!s.restarting) { s.commit = head; s.pid += 1; down -= 1; } }
        return s.active && !s.restarting;
      },
      running: async (m) => {
        const s = st[m.id];
        const busy = s.busyFor > 0 ? [{ what: 'tick', since: '2026-11-29T20:59:00.000Z' }] : [];
        if (s.busyFor > 0) s.busyFor -= 1;
        return { commit: s.commit, startedAt: '2026-11-28T16:29:00.000Z', pid: s.pid, busy, live: true };
      },
      restart: async (m) => { log.push(m.id); if (down > 0) maxDown = 2; down += 1; maxDown = Math.max(maxDown, down); st[m.id].restarting = 3; return { ok: !st[m.id].refuse, error: st[m.id].refuse ? 'Job failed' : '' }; },
    };
    return { io, log, st, maxDown: () => maxDown };
  }

  await t('only the daemons whose own code changed restart, one at a time, the host API last', async () => {
    const f = fake({ 'host-api': { commit: A }, 'builds-live': { commit: A }, 'hub-sync': { commit: B }, 'agent-swarm': { commit: HEAD }, maintenance: { commit: A, active: false }, 'shipped-features': { commit: A } });
    const out = await C.refresh(f.io, { from: 'test' });
    assert.deepEqual(f.log, ['builds-live', 'shipped-features', 'host-api']);
    assert.equal(f.maxDown(), 1, 'never two daemons down at once');
    assert.deepEqual([out.restarted, out.skipped, out.failed], [['builds-live', 'shipped-features', 'host-api'], [], []]);
    const by = Object.fromEntries(out.services.map((s) => [s.id, s]));
    assert.deepEqual([by['builds-live'].action, by['builds-live'].commit, by['builds-live'].was, by['builds-live'].stale], ['restarted', HEAD, A, false]);
    assert.deepEqual([by['hub-sync'].action, by['hub-sync'].stale, by['hub-sync'].behind], [undefined, false, 7], 'behind main on files that are not its own: left running');
    assert.deepEqual([by.maintenance.active, by.maintenance.stale], [false, false], 'a stopped unit is not started by a refresh');
    const rec = C.codeRecord(out, { at: 'x' });
    assert.deepEqual([rec.$axf, rec.head, rec.services['builds-live'].commit, rec.last.at], ['host-code@1', HEAD, HEAD, 'x']);
  });

  await t('a daemon mid-job is waited for; one that stays busy is skipped and taken by the next call', async () => {
    const f = fake({ 'builds-live': { commit: A, busyFor: 3 }, 'shipped-features': { commit: A, busyFor: 1000 }, 'host-api': { commit: HEAD } });
    const out = await C.refresh(f.io, { waitBusySec: 10 });
    assert.deepEqual([f.log, out.restarted, out.skipped], [['builds-live'], ['builds-live'], ['shipped-features']]);
    assert.match(out.services.find((s) => s.id === 'shipped-features').note, /^mid-job \(tick since 2026-11-29T20:59:00.000Z\): left running/);
    f.st['shipped-features'].busyFor = 0;
    const next = await C.refresh(f.io, { waitBusySec: 10 });
    assert.deepEqual([f.log, next.restarted], [['builds-live', 'shipped-features'], ['shipped-features']]);
  });

  await t('a daemon that does not come back ends the pass: nothing else is taken down', async () => {
    const f = fake({ 'agent-swarm': { commit: A, dead: true }, 'builds-live': { commit: A }, 'host-api': { commit: A } });
    const out = await C.refresh(f.io, { backSec: 5 });
    assert.deepEqual([f.log, out.restarted, out.failed], [['agent-swarm'], [], ['agent-swarm']]);
    assert.match(out.services.find((s) => s.id === 'agent-swarm').note, /did not answer with a new commit within 5 s/);
    const g = fake({ 'agent-swarm': { commit: A, refuse: true }, 'builds-live': { commit: A } });
    const refused = await C.refresh(g.io, { backSec: 5 });
    assert.deepEqual([g.log, refused.failed], [['agent-swarm'], ['agent-swarm']]); assert.match(refused.services[0].note, /systemctl restart axf-agent-swarm.service: Job failed/);
  });

  await t('a dry run names what it would restart and restarts nothing; a daemon with no commit is restarted once', async () => {
    const f = fake({ 'builds-live': { commit: '' }, 'hub-sync': { commit: B } });
    const dry = await C.refresh(f.io, { dryRun: true });
    assert.deepEqual([f.log, dry.services.map((s) => s.action)], [[], ['would-restart', undefined]]);
    const out = await C.refresh(f.io);
    assert.deepEqual(out.restarted, ['builds-live']);
    assert.deepEqual((await C.refresh(f.io)).restarted, [], 'the second pass has nothing to do');
  });

  // ---------------------------------------------------------------- 3 + 4. a real checkout, real daemons
  const root = join(T, 'root'); const data = join(T, 'data'); const run = join(T, 'run'); const units = join(T, 'units'); const bin = join(T, 'bin');
  for (const d of ['deploy/host-services/services', 'deploy/host-services/workers', 'framework/core', 'framework/schemas', '_claude/builds']) mkdirSync(join(root, d), { recursive: true });
  for (const d of [units, bin]) mkdirSync(d, { recursive: true });
  for (const f of ['framework/core/host-services.mjs', 'framework/core/data-files.mjs', 'framework/core/data-store.mjs', 'framework/core/clip.mjs', 'framework/core/tracking-paths.mjs', 'framework/schemas/data-store-paths.json',
    'deploy/host-services/axf-hostd.mjs', 'deploy/host-services/code-refresh.mjs', 'deploy/host-services/services/host-api.json']) cpSync(join(REPO, f), join(root, f));
  const manifest = (id) => ({ $axf: 'host-service@1', id, title: id, kind: 'daemon', unit: `axf-${id}.service`, plugin: 'console', runner: `deploy/host-services/workers/${id}.mjs`, health: { intervalSec: 5 }, settings: { intervalSec: { type: 'integer', default: 5, min: 5, max: 600 } } });
  for (const id of ['alpha', 'beta']) {
    writeFileSync(join(root, `deploy/host-services/services/${id}.json`), JSON.stringify(manifest(id)));
    writeFileSync(join(root, `deploy/host-services/workers/${id}.mjs`), `import { VALUE } from './${id}-lib.mjs';\nexport const intervalSec = 5;\nexport async function tick() { return { result: 'ok', message: '${id} ' + VALUE }; }\n`);
    writeFileSync(join(root, `deploy/host-services/workers/${id}-lib.mjs`), 'export const VALUE = 1;\n');
  }
  writeFileSync(join(root, '_claude/builds/store.json'), '{"n":0}\n');
  const git = (...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (msg) => { git('add', '-A'); git('commit', '-q', '-m', msg); return git('rev-parse', 'HEAD'); };
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  let head = commit('start');
  const D = await import(join(root, 'deploy/host-services/axf-hostd.mjs')).catch(() => null) || await import('./axf-hostd.mjs');

  await t('headCommit reads the commit without git: loose ref, packed refs, detached HEAD, a linked worktree', () => {
    assert.equal(D.headCommit(root), head);
    git('pack-refs', '--all');
    assert.ok(!existsSync(join(root, '.git/refs/heads/main')), 'the ref is packed');
    assert.equal(D.headCommit(root), head);
    const wt = join(T, 'wt'); git('worktree', 'add', '-q', '-b', 'side', wt);
    assert.equal(D.headCommit(wt), head);
    git('-C', wt, 'checkout', '-q', '--detach');
    assert.equal(D.headCommit(wt), head);
    git('worktree', 'remove', '--force', wt);
    assert.equal(D.headCommit(join(T, 'nowhere')), '');
  });

  // the stub systemctl: `show` answers from a pid file, `restart` stops the old daemon and starts a new one
  const port = 24000 + (process.pid % 2000);
  writeFileSync(join(bin, 'systemctl'), `#!/usr/bin/env node
const { spawn } = require('node:child_process'); const fs = require('node:fs');
const [verb, unit] = process.argv.slice(2); const id = unit.replace(/^axf-/, '').replace(/\\.service$/, '');
const pidFile = ${JSON.stringify(units)} + '/' + id + '.pid';
const pid = () => { try { const p = Number(fs.readFileSync(pidFile, 'utf8')); process.kill(p, 0); return p; } catch { return 0; } };
if (verb === 'show') { const p = pid(); console.log('ActiveState=' + (p ? 'active' : 'inactive') + '\\nMainPID=' + p + '\\nNRestarts=0\\nUnitFileState=enabled\\nLoadState=loaded'); process.exit(0); }
if (verb === 'restart' || verb === 'start') {
  const old = pid(); const t0 = Date.now();
  if (old) { process.kill(old, 'SIGTERM'); while (pid() && Date.now() - t0 < 10000) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); }
  const env = { ...process.env, AXF_HOST_MODE: 'host' }; if (id === 'host-api') env.AXF_HOST_PORT = '${port}'; else delete env.AXF_HOST_PORT;
  const c = spawn(process.execPath, [${JSON.stringify(join(root, 'deploy/host-services/axf-hostd.mjs'))}, id], { env, detached: true, stdio: ['ignore', fs.openSync(${JSON.stringify(join(T, 'daemons.log'))}, 'a'), fs.openSync(${JSON.stringify(join(T, 'daemons.log'))}, 'a')] }); c.unref();
  fs.writeFileSync(pidFile, String(c.pid));
  fs.appendFileSync(${JSON.stringify(join(T, 'restarts.log'))}, JSON.stringify({ id, stopped: t0, started: Date.now() }) + '\\n');
  process.exit(0);
}
process.exit(1);
`);
  chmodSync(join(bin, 'systemctl'), 0o755);
  const env = { ...process.env, AXF_HOST_ROOT: root, AXF_HOST_DATA: data, AXF_HOST_SOCKET_DIR: run, AXF_HOST_SYSTEMCTL: join(bin, 'systemctl'), AXF_HOST_TOKEN: 'tok', AXF_CODE_REFRESH: '' };
  delete env.AXF_HOST_PORT; delete env.AXHUB_PROJECTS_DIR;
  const pidOf = (id) => Number(readFileSync(join(units, `${id}.pid`), 'utf8'));
  const cli = (...a) => spawnSync(process.execPath, [join(root, 'deploy/host-services/code-refresh.mjs'), ...a], { env, encoding: 'utf8', timeout: 120000 });
  const json = (...a) => { const r = cli(...a, '--json'); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.trim().split('\n').pop()); };
  const call = (path) => new Promise((res, rej) => { const r = request({ socketPath: join(run, 'api.sock'), path, method: 'GET', agent: false }, (x) => { let s = ''; x.on('data', (c) => { s += c; }); x.on('end', () => res(JSON.parse(s))); }); r.on('error', rej); r.end(); });
  const restarts = () => (existsSync(join(T, 'restarts.log')) ? readFileSync(join(T, 'restarts.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const up = async (ids) => { for (let i = 0; i < 100; i += 1) { if (ids.every((id) => existsSync(join(run, id === 'host-api' ? 'api.sock' : `${id}.sock`)))) return; await sleep(100); } throw new Error('daemons did not start'); };
  for (const id of ['alpha', 'beta', 'host-api']) spawnSync(join(bin, 'systemctl'), ['start', `axf-${id}.service`], { env });
  for (const id of ['alpha', 'beta', 'host-api']) procs.add(() => { try { process.kill(pidOf(id), 'SIGKILL'); } catch { /* gone */ } });
  await up(['alpha', 'beta', 'host-api']);
  const started = restarts().length;

  await t('every daemon reports the commit it started on (socket, heartbeat, host API list)', async () => {
    const st = json('status');
    assert.deepEqual(st.services.map((s) => [s.id, s.active, s.commit, s.stale]), [['alpha', true, head, false], ['beta', true, head, false], ['host-api', true, head, false]]);
    await sleep(600); // the first loop pass writes the heartbeat
    const hb = JSON.parse(readFileSync(join(data, 'host-services/alpha/heartbeat.json'), 'utf8'));
    assert.deepEqual([hb.commit, typeof hb.startedAt, Array.isArray(hb.busy)], [head, 'string', true]);
    const list = await call('/v1/services');
    assert.deepEqual(list.services.map((s) => [s.id, s.runs?.commit, s.runs?.stale]), [['alpha', head, false], ['beta', head, false], ['host-api', head, false]]);
    assert.equal((await call('/v1/running')).commit, head);
  });

  await t('a status-only commit (builds store) restarts nothing, however far HEAD moves', async () => {
    for (let i = 1; i <= 3; i += 1) { writeFileSync(join(root, '_claude/builds/store.json'), `{"n":${i}}\n`); head = commit(`Builds live: ${i} [skip ci]`); }
    const out = json('run', '--from', 'test');
    assert.deepEqual([out.restarted, out.skipped, out.failed, restarts().length - started], [[], [], [], 0]);
    assert.deepEqual(out.services.map((s) => [s.id, s.stale, s.behind]), [['alpha', false, 3], ['beta', false, 3], ['host-api', false, 3]]);
  });

  await t('a commit to a file one worker imports restarts that worker only, on the new commit', async () => {
    const before = { alpha: pidOf('alpha'), beta: pidOf('beta'), api: pidOf('host-api') };
    writeFileSync(join(root, 'deploy/host-services/workers/alpha-lib.mjs'), 'export const VALUE = 2;\n');
    head = commit('alpha: the fix');
    const st = json('status');
    assert.deepEqual(st.services.map((s) => [s.id, s.stale, s.changed]), [['alpha', true, ['deploy/host-services/workers/alpha-lib.mjs']], ['beta', false, []], ['host-api', false, []]]);
    const out = json('run', '--from', 'test');
    assert.deepEqual([out.restarted, out.failed], [['alpha'], []]);
    assert.notEqual(pidOf('alpha'), before.alpha); assert.deepEqual([pidOf('beta'), pidOf('host-api')], [before.beta, before.api]);
    assert.equal(json('status').services[0].commit, head);
    const rec = JSON.parse(readFileSync(join(data, 'host-services/code.json'), 'utf8'));
    assert.deepEqual([rec.$axf, rec.head, rec.services.alpha.commit, rec.services.alpha.action, rec.last.restarted, rec.last.from], ['host-code@1', head, head, 'restarted', ['alpha'], 'test']);
    const hist = readFileSync(join(data, 'host-services/history.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.kind === 'code-refresh');
    assert.deepEqual([hist.length, hist[0].service, hist[0].ok, hist[0].to, hist[0].by], [1, 'alpha', true, head, 'code-refresh:test']);
    for (let i = 0; i < 50 && !/alpha 2/.test(JSON.stringify((await call('/v1/services')).services[0].lastRun || {})); i += 1) await sleep(100);
    assert.match((await call('/v1/services')).services[0].lastRun.message, /alpha 2/, 'the new code is what runs');
  });

  await t('a commit to axf-hostd.mjs restarts every daemon, one after the other, the host API last', async () => {
    const mark = restarts().length;
    writeFileSync(join(root, 'deploy/host-services/axf-hostd.mjs'), `${readFileSync(join(root, 'deploy/host-services/axf-hostd.mjs'), 'utf8')}\n// a change\n`);
    head = commit('hostd: a change');
    // what the console sees before the refresh: the check's verdict, per daemon
    json('status', '--write');
    const seen = (await call('/v1/services')).services.map((s) => [s.id, s.runs.stale, s.runs.changed]);
    assert.deepEqual(seen, ['alpha', 'beta', 'host-api'].map((id) => [id, true, ['deploy/host-services/axf-hostd.mjs']]));
    const out = json('run', '--from', 'test');
    assert.deepEqual([out.restarted, out.failed], [['alpha', 'beta', 'host-api'], []]);
    const rs = restarts().slice(mark);
    assert.deepEqual(rs.map((r) => r.id), ['alpha', 'beta', 'host-api']);
    for (let i = 1; i < rs.length; i += 1) assert.ok(rs[i].stopped >= rs[i - 1].started, 'the next daemon stops only after the last one started');
    await up(['host-api']);
    const list = await call('/v1/services');
    assert.deepEqual(list.services.map((s) => [s.id, s.runs.commit, s.runs.stale]), ['alpha', 'beta', 'host-api'].map((id) => [id, head, false]));
    assert.deepEqual(json('run').restarted, [], 'nothing left to restart');
  });

  await t('one refresh at a time: a second caller leaves a mark and goes; a dead holder does not block', async () => {
    const lock = join(data, 'host-services/code-refresh.lock');
    writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    const out = json('run');
    assert.deepEqual([out.locked, existsSync(`${lock}.again`)], [true, true]);
    writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 12345, at: new Date().toISOString() }));
    assert.deepEqual(json('run').restarted, []); assert.ok(!existsSync(lock), 'released');
    rmSync(`${lock}.again`, { force: true });
    const held = C.takeLock(lock); assert.equal(typeof held, 'function'); assert.equal(C.takeLock(lock), null); held(); assert.ok(!existsSync(lock));
  });

  await t('AXF_CODE_REFRESH=off and a checkout the units do not run from: nothing happens', () => {
    const off = spawnSync(process.execPath, [join(root, 'deploy/host-services/code-refresh.mjs'), 'run', '--json'], { env: { ...env, AXF_CODE_REFRESH: 'off' }, encoding: 'utf8' });
    assert.deepEqual(JSON.parse(off.stdout), { ok: true, off: true });
    // without the stub, systemctl (when there is one) names another checkout, or none: this clone is left alone
    const other = { ...env }; delete other.AXF_HOST_SYSTEMCTL;
    const r = spawnSync(process.execPath, [join(root, 'deploy/host-services/code-refresh.mjs'), 'pull', '--detach', '--json'], { env: { ...other, AXF_UPDATE_SCRIPT: join(T, 'must-not-run') }, encoding: 'utf8' });
    assert.deepEqual([r.status, JSON.parse(r.stdout)], [0, { ok: true, skipped: 'not-the-service-checkout' }]);
    assert.equal(cli('nonsense').status, 2);
  });

  // ---------------------------------------------------------------- 5. the callers
  await t('pull runs the host update script under its lock, then refreshes', () => {
    const script = join(T, 'update.sh'); writeFileSync(script, `#!/bin/sh\necho ran >> ${join(T, 'update.log')}\n`); chmodSync(script, 0o755);
    const r = spawnSync(process.execPath, [join(root, 'deploy/host-services/code-refresh.mjs'), 'pull', '--from', 'lander', '--json'], { env: { ...env, AXF_UPDATE_SCRIPT: script, AXF_UPDATE_LOCK: join(T, 'update.lock') }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([readFileSync(join(T, 'update.log'), 'utf8'), JSON.parse(r.stdout.trim().split('\n').pop()).restarted], ['ran\n', []]);
    assert.match(r.stderr, /pull \(lander\): .*update\.sh ran/);
  });

  await t('the update script runs the hook after every pull, before the "unchanged" exit', () => {
    const out = join(T, 'axf-update');
    const r = spawnSync('bash', ['-c', `set -euo pipefail; . "${join(REPO, 'framework/deploy/axf-deploy.sh')}"; AXF_UPDATE_AFTER_PULL='HOOK_LINE || true' axf_update_script "${out}" /opt/app main /var/log/app.log 'bash x' /opt/app/st.json; axf_update_script "${out}.plain" /opt/app main /var/log/app.log 'bash x'`], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const ls = readFileSync(out, 'utf8').split('\n');
    const at = (re) => ls.findIndex((l) => re.test(l));
    assert.ok(at(/git reset -q --hard origin\/main/) < at(/^HOOK_LINE \|\| true$/) && at(/^HOOK_LINE/) < at(/exit 0 {2}# unchanged/), ls.join('\n'));
    assert.ok(!readFileSync(`${out}.plain`, 'utf8').includes('HOOK_LINE'));
    assert.equal(spawnSync('bash', ['-n', out]).status, 0);
    const console_ = readFileSync(join(REPO, 'deploy/install-console.sh'), 'utf8');
    assert.match(console_, /AXF_UPDATE_AFTER_PULL="\[ -f \\"\$DIR\/deploy\/host-services\/code-refresh\.mjs\\" \] && node .*code-refresh\.mjs\\" run --detach --from update-cron .*\|\| true/);
    assert.match(console_, /code-refresh\.mjs" run --detach --from install-console \|\| true/);
    assert.match(readFileSync(join(REPO, 'deploy/install-data.sh'), 'utf8'), /code-refresh\.mjs" run --detach --from install-data \|\| true/);
  });

  await t('the root tasks: the builds-live pull and sync call the hook and keep their exit code; code-status and code-refresh exist', () => {
    const task = readFileSync(join(REPO, 'deploy/host-services/bin/axf-task'), 'utf8');
    assert.match(task, /builds-live-pull\) rc=0; node framework\/cli\/builds-live\.mjs pull \|\| rc=\$\?; code_refresh builds-live-pull; exit "\$rc" ;;/);
    assert.match(task, /builds-live-sync\) rc=0; node framework\/cli\/builds-live\.mjs sync \|\| rc=\$\?; code_refresh builds-live-sync; exit "\$rc" ;;/);
    assert.match(task, /code-status\) exec node deploy\/host-services\/code-refresh\.mjs status --json --write ;;/);
    assert.match(task, /code-refresh\) exec node deploy\/host-services\/code-refresh\.mjs run --detach --from systems-check --json ;;/);
    assert.equal(spawnSync('bash', ['-n', join(REPO, 'deploy/host-services/bin/axf-task')]).status, 0);
    const sc = JSON.parse(readFileSync(join(REPO, 'deploy/host-services/services/systems-check.json'), 'utf8'));
    for (const name of ['code-status', 'code-refresh']) assert.ok(sc.sudo.some((s) => s.cmd === `/opt/axf/deploy/host-services/bin/axf-task ${name}`), name);
    assert.ok(sc.actions.find((a) => a.id === 'fix').args.check.values.includes('host-code'));
    const sudoers = readFileSync(join(REPO, 'deploy/host-services/sudoers.d/axf-host'), 'utf8');
    assert.match(sudoers, /axf-task code-status\n/); assert.match(sudoers, /axf-task code-refresh\n/);
  });

  await t('the lander and the Autofixer call the hook after a merge', async () => {
    const { defaultCodeRefresh } = await import('../lander/run.mjs');
    assert.deepEqual(defaultCodeRefresh({ repo: join(T, 'nowhere') })(), { ok: true, skipped: true }, 'no hook in the checkout: skipped');
    const lander = readFileSync(join(REPO, 'deploy/lander/run.mjs'), 'utf8');
    assert.match(lander, /say\('done', `\$\{b\.id\} landed: [^\n]+\n[^\n]*\n\s+try \{ codeRefresh\('lander'\); \}/);
    const fix = readFileSync(join(REPO, 'apps/console-web/plugins/pipeline-autofixer/fix-cycle.mjs'), 'utf8');
    assert.match(fix, /emit\('merge', true, [^\n]+\n\s+codeRefresh\(\);\n\s+return EXIT\.ok;/);
    assert.match(fix, /\[hook, 'pull', '--detach', '--from', 'autofixer', '--json'\]/);
  });

  console.log(`✓ code-refresh: ${n} checks`);
} finally {
  for (const kill of procs) kill();
  if (process.env.DEBUG_LOG) try { console.log(readFileSync(join(T, 'daemons.log'), 'utf8').split('\n').filter((l) => !/"msg":"tick"/.test(l)).slice(-25).join('\n')); } catch {}
  rmSync(T, { recursive: true, force: true });
}
