#!/usr/bin/env node
/**
 * The landing tick (deploy/devconsole-land.mjs) on a stand-in: a real git origin and clone in a temp folder, rows and
 * GitHub played by this file. Nothing on this machine changes and nothing leaves it.
 *
 *   node deploy/devconsole-land.test.mjs
 *
 * Fails when:
 *   - a landing writes anything but the checked tweaks' assets under apps/devconsole/assets, or a row that names
 *     another path, another app's asset, something that is not an asset, or a file not written as a landing writes it
 *     is not refused before git is touched
 *   - the branch is not made from a fresh main, or main is ever pushed to, or anything is merged by the tick
 *   - a landing made on a console that is behind main (its `was` is not what main holds) is not stopped
 *   - a row is not written back: running, ci with the pull request, merged with the commit, failed with why
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LAND_DIR, LAND_FRAME, LAND_STUCK_MS, checkLanding, landBranch, landTick, landWords } from './devconsole-land.mjs';

let failed = 0; let passed = 0;
const check = (name, ok, detail = '') => { if (ok) { passed++; return; } failed++; console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`); };

const T = mkdtempSync(join(tmpdir(), 'axf-land-test-'));
const sh = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
try {
  /* ---- a stand-in origin with main, and the tick's own clone of it */
  const origin = join(T, 'origin.git'); const seed = join(T, 'seed'); const repo = join(T, 'repo');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', seed]);
  mkdirSync(join(seed, LAND_DIR), { recursive: true });
  writeFileSync(join(seed, LAND_DIR, 'README.md'), 'landed tweaks\n');
  writeFileSync(join(seed, 'other.txt'), 'untouched\n');
  sh(seed, 'add', '-A'); sh(seed, 'commit', '-qm', 'base'); sh(seed, 'remote', 'add', 'origin', origin); sh(seed, 'push', '-q', 'origin', 'main');
  execFileSync('git', ['clone', '-q', origin, repo]);
  const mainSha = () => sh(seed, 'ls-remote', origin, 'refs/heads/main').split('\t')[0];
  const main0 = mainSha();

  const asset = (type, id, data) => `${JSON.stringify({ $axf: 'asset@1', type, id, name: 'x', version: '1.0.0', description: 'x', tags: ['amberx-edit', 'todo'], data }, null, 2)}\n`;
  const layoutPath = `${LAND_DIR}/layout/default-todo-layout.json`;
  const navPath = `${LAND_DIR}/nav-menu/default-todo-nav.json`;
  const landing = (id, files, more = {}) => ({
    $axf: LAND_FRAME, id, app: 'todo', appLabel: 'To Do', state: 'asked', askedAt: `2026-12-23T06:00:${id.slice(12, 14)}.000Z`, from: 'sandbox.amberxai.com', title: 'x',
    changes: [{ id: 'c1', at: 'x', summary: 'Put the navigation of To Do on the right' }, { id: 'c2', at: 'x', summary: 'Renamed Tools section to Utilities `$(rm -rf /)`' }], skipped: [], files, base: [], landed: [], ...more,
  });

  /* ---- the fake outside world */
  const table = [];
  const marks = [];
  const gits = [];
  const prs = new Map();
  const closed = [];
  let clock = Date.parse('2026-12-23T06:10:00Z');
  const io = {
    repo, log: () => {}, now: () => clock,
    rows: async () => table.filter((r) => ['asked', 'running', 'ci'].includes(r.data.state)).map((r) => ({ ...r, data: structuredClone(r.data) })),
    mark: async (db, owner, id, patch) => { marks.push({ id, ...patch }); const r = table.find((x) => x.db === db && x.owner === owner && x.id === id); Object.assign(r.data, patch); },
    git: (args) => { gits.push(args.join(' ')); return sh(repo, ...args); },
    github: {
      pull: async (n) => prs.get(n),
      open: async ({ head, title, body }) => { const number = 1300 + prs.size + 1; prs.set(number, { state: 'open', merged: false, head, title, body }); return { number, url: `https://github.example/pull/${number}` }; },
      dispatch: async (ref) => { gits.push(`dispatch ${ref}`); },
      close: async (n, why) => { closed.push({ n, why }); prs.set(n, { ...prs.get(n), state: 'closed', merged: false }); },
    },
  };
  const add = (db, id, files, more) => { const row = { db, owner: 'apps/todo', id, data: landing(id, files, more) }; table.push(row); return row; };

  /* ---- checkLanding: only what a landing may write */
  const good = [{ path: layoutPath, was: null, now: asset('layout', 'default-todo-layout', { nav: 'right' }) }];
  check('a landing of its own app\'s assets is taken', checkLanding(landing('00000000000001-0001', good)).ok === true);
  check('a landing of the skin picked in the skin preview is taken (the app\'s landed skin asset)', checkLanding(landing('00000000000001-0001', [{ path: `${LAND_DIR}/skin/default-todo-skin.json`, was: null, now: asset('skin', 'default-todo-skin', { pick: { skin: 'coral', side: 'dark' } }) }])).ok === true);
  const refusedFor = (files, more) => checkLanding(landing('00000000000001-0001', files, more));
  const bad = {
    'another folder': [{ path: 'framework/core/amberx-shell.ts', was: null, now: 'x' }],
    'a way out of the folder': [{ path: `${LAND_DIR}/layout/../../server/main.json`, was: null, now: asset('layout', 'main', {}) }],
    'a workflow': [{ path: '.github/workflows/android.yml', was: null, now: 'x' }],
    'a type a landing does not write': [{ path: `${LAND_DIR}/color-theme/default-todo-theme.json`, was: null, now: asset('color-theme', 'default-todo-theme', {}) }],
    'another app\'s skin': [{ path: `${LAND_DIR}/skin/default-notes-skin.json`, was: null, now: asset('skin', 'default-notes-skin', {}) }],
    'another app\'s asset': [{ path: `${LAND_DIR}/layout/default-notes-layout.json`, was: null, now: asset('layout', 'default-notes-layout', {}) }],
    'not JSON': [{ path: layoutPath, was: null, now: 'rm -rf /\n' }],
    'an asset not named as its file': [{ path: layoutPath, was: null, now: asset('layout', 'default-todo-other', {}) }],
    'an asset of another type': [{ path: layoutPath, was: null, now: asset('nav-menu', 'default-todo-layout', {}) }],
    'not written as a landing writes it': [{ path: layoutPath, was: null, now: JSON.stringify(JSON.parse(asset('layout', 'default-todo-layout', {}))) }],
    'no change': [{ path: layoutPath, was: asset('layout', 'default-todo-layout', {}), now: asset('layout', 'default-todo-layout', {}) }],
    'nothing to do': [{ path: layoutPath, was: null, now: null }],
    'the same file twice': [...good, ...good],
    'no files': [],
  };
  for (const [name, files] of Object.entries(bad)) check(`refused: ${name}`, refusedFor(files).ok === false && typeof refusedFor(files).why === 'string');
  check('refused: an id or an app that is not one', !refusedFor(good, { id: '../x' }).ok && !refusedFor(good, { app: 'To Do' }).ok && !refusedFor(good, { $axf: 'other@1' }).ok && !checkLanding(null).ok);
  const words = landWords(landing('00000000000001-0001', good));
  check('the commit and the pull request say what is landed, in plain characters only', words.title === 'To Do: land 2 edit-mode tweaks' && words.message.includes('- Put the navigation of To Do on the right') && !/[`$]/.test(words.message) && !words.body.includes('$(') && words.body.includes('landing `00000000000001-0001`'));

  /* ---- nothing asked: nothing happens */
  check('with nothing asked the tick does nothing', (await landTick(io)).length === 0 && gits.length === 0 && marks.length === 0);

  /* ---- a row that should never be written: refused before git */
  add('amberx_sandbox', '00000000000001-0001', bad['another folder']);
  let did = await landTick(io);
  check('a landing that names another path fails before git is touched', did.length === 1 && table[0].data.state === 'failed' && /not a file a landing may write/.test(table[0].data.note) && gits.length === 0 && mainSha() === main0, JSON.stringify(did));
  const wrongOwner = add('amberx', '00000000000002-0001', good); wrongOwner.owner = 'apps/notes';
  did = await landTick(io);
  check('a landing kept under another app\'s owner fails before git is touched', wrongOwner.data.state === 'failed' && gits.length === 0);

  /* ---- a good one: a branch off main, a pull request, never a merge */
  const first = add('amberx_sandbox', '00000000000003-0001', [...good, { path: navPath, was: null, now: asset('nav-menu', 'default-todo-nav', { style: 'list', sections: [{ id: 'tools', label: 'Utilities' }] }) }]);
  const older = add('amberx', '00000000000004-0001', good);
  did = await landTick(io);
  const branch = landBranch('todo', first.id);
  const onBranch = (path) => sh(seed, 'fetch', '-q', origin, `+refs/heads/${branch}:refs/remotes/land/x`) + sh(seed, 'show', `refs/remotes/land/x:${path}`);
  check('the oldest landing asked goes first, one a pass', first.data.state === 'ci' && older.data.state === 'asked' && did.length === 1, JSON.stringify(did));
  check('it is written back: running, then ci with the pull request and the branch', marks.filter((m) => m.id === first.id).map((m) => m.state).join() === 'running,ci' && first.data.pr === 1301 && first.data.branch === branch && /pull\/1301$/.test(first.data.url));
  check('the branch holds exactly the landing\'s files', onBranch(layoutPath) === good[0].now && JSON.parse(onBranch(navPath)).data.sections[0].label === 'Utilities');
  const changed = sh(seed, 'diff', '--name-only', main0, 'refs/remotes/land/x').trim().split('\n').sort();
  check('and nothing else differs from main', changed.join() === [layoutPath, navPath].sort().join(), changed.join());
  check('the branch is one commit on top of a fresh main', sh(seed, 'rev-parse', 'refs/remotes/land/x~1').trim() === main0 && /To Do: land 2 edit-mode tweaks/.test(sh(seed, 'log', '-1', '--format=%s', 'refs/remotes/land/x')));
  check('main was never pushed to and nothing was merged', mainSha() === main0 && !gits.some((g) => /^push\b.*refs\/heads\/main$/.test(g) || /\bmerge\b/.test(g)) && gits.some((g) => g === `push --quiet --force origin refs/heads/${branch}:refs/heads/${branch}`));
  check('a pull request is opened for it and CI is asked for on the branch', prs.get(1301).head === branch && prs.get(1301).title === 'To Do: land 2 edit-mode tweaks' && gits.includes(`dispatch ${branch}`));

  check('the row gets the commit that was pushed and when CI was asked for: the one commit the sandbox gate lets through on his flip of the switch', first.data.head === sh(seed, 'rev-parse', 'refs/remotes/land/x').trim() && /^[0-9a-f]{40}$/.test(first.data.head) && Number.isFinite(Date.parse(first.data.ciAskedAt)), JSON.stringify({ head: first.data.head, ci: first.data.ciAskedAt }));

  /* ---- CI still running: left alone; the next one asked starts */
  did = await landTick(io);
  check('while CI runs the landing stays in CI, and the next one asked gets its own pull request', first.data.state === 'ci' && older.data.state === 'ci' && older.data.pr === 1302);

  /* ---- merged on GitHub (by the merge queue, after CI): written back */
  sh(seed, 'fetch', '-q', origin, `+refs/heads/${branch}:refs/heads/landed`); sh(seed, 'push', '-q', origin, 'refs/heads/landed:refs/heads/main');
  const merged = mainSha();
  prs.set(1301, { state: 'closed', merged: true, sha: merged });
  prs.set(1302, { state: 'closed', merged: false });
  did = await landTick(io);
  check('merged on GitHub: the row says merged, with the commit', first.data.state === 'merged' && first.data.sha === merged && !!first.data.doneAt);
  check('closed without merging: the row says failed, and why', older.data.state === 'failed' && /closed without merging/.test(older.data.note));

  /* ---- a console that is behind main is stopped */
  const stale = add('amberx', '00000000000005-0001', [{ path: layoutPath, was: null, now: asset('layout', 'default-todo-layout', { nav: 'top' }) }]);
  const before = gits.filter((g) => g.startsWith('push')).length;
  did = await landTick(io);
  check('a landing made on a console behind main is failed, and nothing is pushed', stale.data.state === 'failed' && /main moved on/.test(stale.data.note) && gits.filter((g) => g.startsWith('push')).length === before && mainSha() === merged, JSON.stringify(did));
  const fresh = add('amberx', '00000000000006-0001', [{ path: layoutPath, was: good[0].now, now: null }]);
  did = await landTick(io);
  sh(seed, 'fetch', '-q', origin, `+refs/heads/${landBranch('todo', fresh.id)}:refs/remotes/land/y`);
  check('a landing that knows what main holds may change or remove it', fresh.data.state === 'ci' && sh(seed, 'ls-tree', '-r', '--name-only', 'refs/remotes/land/y').includes(navPath) && !sh(seed, 'ls-tree', '-r', '--name-only', 'refs/remotes/land/y').includes(layoutPath));

  /* ---- sent with the switch, and taken back */
  const sentWords = landWords(landing('00000000000001-0001', good, { send: { live: true, at: 'x' } }));
  check('a landing sent with the switch says so on its pull request: his approval of exactly this commit, CI started on the flip', /sent these live with the sandbox's switch/.test(sentWords.body) && /does not ask him again/.test(sentWords.body) && /nothing merges until it is green/.test(sentWords.body) && !/switch/.test(words.body));
  const undoWords = landWords(landing('00000000000009-0001', good, { send: { live: true, at: 'x' }, undo: '00000000000003-0001' }));
  check('a take-back says what it takes back', undoWords.title === 'To Do: take back 2 edit-mode tweaks' && /go back to what they held before landing 00000000000003-0001/.test(undoWords.message) && /took these back/.test(undoWords.body) && landWords(landing('00000000000009-0001', good, { undo: '../x' })).title === 'To Do: land 2 edit-mode tweaks');
  const pushes = () => gits.filter((g) => g.startsWith('push')).length;
  const pushed = pushes();
  prs.set(1400, { state: 'open', merged: false });
  const taken = add('amberx_sandbox', '00000000000008-0001', good, { state: 'ci', pr: 1400, branch: landBranch('todo', '00000000000008-0001'), send: { live: true, at: 'x' }, back: new Date(clock).toISOString() });
  prs.set(1401, { state: 'closed', merged: true, sha: merged });
  const tooLate = add('amberx_sandbox', '00000000000008-0002', good, { state: 'ci', pr: 1401, send: { live: true, at: 'x' }, back: new Date(clock).toISOString() });
  const noPr = add('amberx_sandbox', '00000000000008-0003', good, { state: 'ci', send: { live: true, at: 'x' }, back: new Date(clock).toISOString() });
  did = await landTick(io);
  check('a send taken back while it is in CI: its pull request is closed with why, and the row says taken back', taken.data.state === 'cancelled' && /taken back before it was live/.test(taken.data.note) && closed.length === 1 && closed[0].n === 1400 && /Taken back/.test(closed[0].why) && pushes() === pushed && mainSha() === merged, JSON.stringify(did));
  check('one that merged before the take-back reached it says merged: the console takes it back with an undo instead', tooLate.data.state === 'merged' && tooLate.data.sha === merged && noPr.data.state === 'cancelled' && closed.length === 1);

  /* ---- cut off half way */
  const stuck = add('amberx', '00000000000007-0001', good, { state: 'running', at: new Date(clock).toISOString() });
  await landTick(io);
  check('a landing that is running is left to run', stuck.data.state === 'running');
  clock += LAND_STUCK_MS + 1000;
  await landTick(io);
  check('one left running too long is failed, so its tweaks can be picked again', stuck.data.state === 'failed' && /cut off/.test(stuck.data.note));
  check('the clone holds no file outside the repo, and other files were never changed', existsSync(join(repo, 'other.txt')) && readFileSync(join(repo, 'other.txt'), 'utf8') === 'untouched\n');
} finally {
  rmSync(T, { recursive: true, force: true });
}

console.log(`${failed ? 'FAILED' : 'ok'}: devconsole-land ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
