#!/usr/bin/env node
/* axf-check@1 {"id":"keep-landed-e2e","command":"node framework/spec/check-keep-landed-e2e.mjs","applies":["framework/cli/watchdog-keep-landed.mjs","framework/cli/builds-live.mjs","framework/cli/builds-reconcile.mjs","framework/cli/builds-store.mjs","framework/core/pipeline-status.mjs","framework/plan/builds-store-core.mjs","apps/console-web/plugins/\u002a/pipeline.mjs","apps/console-web/plugins/\u002a/pipeline2.mjs","framework/spec/check-keep-landed-e2e.mjs"],"rules":[{"text":"A build whose every step branch is in origin/main is marked landed with the merging PR on the next watchdog pass; a second pass changes nothing.","pattern":"framework/cli/watchdog-keep-landed.mjs"},{"text":"A landed build stays landed through a stale step-exit record, a Builds live sync (older or newer copy) and a reconciler pass.","pattern":"framework/cli/builds-live.mjs"},{"text":"A build with a step branch not yet in main is left alone.","pattern":"framework/cli/watchdog-keep-landed.mjs"}],"generates":[]} */
/**
 * keep-landed, end to end (build watchdog-keep-landed): the two halves of the build working together, written against
 * the build's description alone (Brett, Nov 28 2026: "landed builds keep flipping back to building").
 *
 *   half 1 (step s1)  the watchdog rule "keep landed": every pass, a build not marked landed whose every step branch's
 *                     commits are in origin/main is marked landed, with the merging PR.
 *   half 2 (step s2)  a landed status is never downgraded: a stale step-exit record, the Builds live git sync and the
 *                     reconciler all leave a landed build landed.
 *
 * The contract, on a throwaway git repository (a bare origin and one clone) and a scratch builds store
 * (AXF_BUILDS_STORE), with the real modules run in child processes:
 *
 *   1. A Pipeline 2.0 build is `building`. Its two step branches are merged into origin/main by one squash commit
 *      "Land <build>: … (#77)". Step s2 is still `building` in the store: its exit never arrived (the lock-jam case).
 *   2. One watchdog pass marks the build landed, with PR 77 and a note saying the watchdog did it. A second pass does
 *      nothing.
 *   3. Then every suspected writer has its go, and the build is still landed with PR 77 after each one:
 *        - the stale step-exit record (pipeline.mjs exit-record, failed and clean; pipeline2.mjs step-exit);
 *        - the Builds live sync taking an OLDER non-landed copy of the build from main (pullFrom);
 *        - the Builds live sync taking a NEWER non-landed copy, fetched from origin/main through git (pullMain);
 *        - the reconciler applying a plan that would set the build running / pending again (applyPlan).
 *   4. A build whose second step branch is NOT in main is left alone by all of it.
 *
 * The steps of the build land in one PR but are written apart, so a tree may lack a half:
 *   - no framework/cli/watchdog-keep-landed.mjs (step s1): the watchdog checks are skipped, and the build is marked
 *     landed the way the lander does it so the second half still runs;
 *   - no framework/spec/check-landed-no-downgrade.mjs (step s2, the marker of its guard): the writers still run and
 *     what each one did to the landed build is printed, but nothing is asserted about it.
 * Each skip names the missing step. `--strict` (or AXF_KEEP_LANDED_E2E=strict) turns a missing half into a failure:
 * that is how the joined tree is checked.
 *
 *   node framework/spec/check-keep-landed-e2e.mjs [--strict] [--keep] [--verbose]
 *     --keep leaves the scratch folder for a look, --verbose prints what every writer answered
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const STRICT = process.argv.includes('--strict') || process.env.AXF_KEEP_LANDED_E2E === 'strict';
const KEEP = process.argv.includes('--keep');
const VERBOSE = process.argv.includes('--verbose');
const BUILD = 'watchdog-keep-landed';
const WATCHDOG_REL = 'framework/cli/watchdog-keep-landed.mjs';            // step s1
const GUARD_REL = 'framework/spec/check-landed-no-downgrade.mjs';         // step s2 (the one file it adds)
// The pipeline paths are the build orchestrator plugin's: uninstall strips the marker lines (lifecycle.mentions), the
// paths stay empty and the pipeline half skips instead of failing to load.
let PIPE_REL = ''; let PIPE2_REL = '';
PIPE_REL = 'apps/console-web/plugins/build-orchestrator/pipeline.mjs';    // axf-plugin:build-orchestrator
PIPE2_REL = 'apps/console-web/plugins/build-orchestrator/pipeline2.mjs';  // axf-plugin:build-orchestrator
const STORE_REL = '_claude/builds/store.json';
const has = (rel) => !!rel && existsSync(join(ROOT, rel));
const hasWatchdog = has(WATCHDOG_REL);
const hasGuard = has(GUARD_REL);
const hasPipeline = has(PIPE_REL) && has(PIPE2_REL);

const ID = 'keep-landed-demo';       // merged: both step branches are in origin/main
const OPEN = 'keep-landed-open';     // not merged: its second step branch is not in main
const PR = 77;
const LANDED = ['landed', 'complete'];

let pass = 0; let fail = 0; let noted = 0; const skipped = [];
const check = (ok, what) => { if (ok) pass += 1; else { fail += 1; console.log(`✗ ${what}`); } return !!ok; };
/** A check of the no-downgrade half: asserted when its guard is in this tree, printed as an observation when not. */
const guarded = (ok, what, got = '') => { if (hasGuard) return check(ok, `${what}${got ? ` (${got})` : ''}`); if (!ok) { noted += 1; console.log(`· without the guard, ${what.replace(/: the build (is still|still names).*$/, '')}: ${got || 'not as expected'}`); } return !!ok; };
const skip = (what, why) => { skipped.push(what); console.log(`- skipped: ${what}: ${why}`); };

const T = mkdtempSync(join(tmpdir(), 'axf-keep-landed-e2e-'));
const ORIGIN = join(T, 'origin.git');
const REPO = join(T, 'repo');
const WHO = { GIT_AUTHOR_NAME: 'check', GIT_AUTHOR_EMAIL: 'check@example.com', GIT_COMMITTER_NAME: 'check', GIT_COMMITTER_EMAIL: 'check@example.com' };
/** The scratch environment every child runs in: nothing outside T is read or written, nothing is published. */
const ENV = {
  PATH: process.env.PATH, HOME: process.env.HOME || T, ...WHO,
  AXF_BUILDS_STORE: join(T, 'store', 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILDS_LIVE_GIT: REPO, AXF_BUILDS_EXPORT: '0', AXF_BUILD_HOOKS: 'off',
  AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off', AXF_CONSOLE_ROOT: 'off', AXF_BUILD_PROFILE: 'all', AXF_ACTOR: 'check-keep-landed',
  AXF_PIPELINE_DIR: join(T, 'pipe'), AXF_DISPATCH_DIR: join(T, 'pipe'), AXF_SLOTS_DIR: join(T, 'slots'), AXF_SLOTS_TMUX: 'off', AXF_BUILD_LOCK_TMUX: 'off',
  AXF_PIPELINE_CONSOLE: 'off', AXF_CREW_SAY: 'off', AXF_BUILD_LIMIT: 'off', AXF_HEADLESS_DIR: join(T, 'headless'), AXF_P2_ALIVE: '',
  AXF_PIPELINE_LOCK: join(T, 'axf-pipeline.lock'), AXF_PIPELINE_LOCKED: '1', AXF_PIPELINE_EXITS: join(T, 'exits'), AXF_PIPELINE_EXIT_SPOOL: join(T, 'exits'),
  AXF_RECONCILE_IDLE: 'off', AXF_RECONCILE_REQUEUE: 'off',
  AXF_WATCHDOG2_DIR: join(T, 'watchdog2'), AXF_WATCHDOG_KEEP_LANDED_REPO: REPO,
};

const git = (cwd, ...args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...WHO } }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
const put = (rel, text) => { mkdirSync(dirname(join(REPO, rel)), { recursive: true }); writeFileSync(join(REPO, rel), text); };
const commit = (rel, text, msg) => { put(rel, text); git(REPO, 'add', '-A'); git(REPO, 'commit', '-q', '-m', msg); return git(REPO, 'rev-parse', 'HEAD'); };

/** Run a module snippet in a child (the scratch env): `u(rel)` imports a module of this tree, `out(v)` answers. */
function inChild(body, arg = {}, env = {}) {
  const src = `
const u = (p) => import(${JSON.stringify(`${pathToFileURL(ROOT).href}/`)} + p);
const arg = ${JSON.stringify(arg)};
const BS = await u('framework/cli/builds-store.mjs');
const core = await u('framework/plan/builds-store-core.mjs');
const P2 = await u('framework/core/pipeline-status.mjs');
const out = (v) => process.stdout.write('\\n@@' + JSON.stringify(v ?? null) + '\\n');
${body}
`;
  const c = spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd: ROOT, env: { ...ENV, ...env }, encoding: 'utf8', timeout: 120e3 });
  const line = (c.stdout || '').split('\n').filter((l) => l.startsWith('@@')).pop();
  if (c.status !== 0 || !line) throw new Error(`child failed (exit ${c.status}): ${(c.stderr || c.stdout || '').slice(-1500)}`);
  return JSON.parse(line.slice(2));
}
/** A writer that refuses by throwing has done its job too: → { threw } instead of failing the run. */
const attempt = (fn) => { let r; try { r = fn(); } catch (e) { r = { threw: String(e?.message ?? e).slice(-400) }; } if (VERBOSE) console.log(`  writer answered: ${JSON.stringify(r).slice(0, 600)}`); return r; };
const cli = (rel, args, env = {}) => { const c = spawnSync(process.execPath, [join(ROOT, rel), ...args], { cwd: ROOT, env: { ...ENV, ...env }, encoding: 'utf8', timeout: 120e3 }); return { code: c.status, out: `${c.stdout || ''}${c.stderr || ''}`.trim() }; };

const prNum = (v) => Number(String(v ?? '').replace(/\D/g, '')) || 0;
/** A build as the store holds it now, in short. */
const look = (id) => inChild(`
const b = BS.loadStore().builds.find((x) => x.id === arg.id);
out(b ? { status: b.status, pr: b.pr, landedPr: b.landed?.pr ?? 0, landedSha: b.landed?.sha ?? '', mergedAt: b.mergedAt ?? '', steps: b.steps.map((s) => [s.id, s.status]), notes: (b.notes ?? []).map((n) => ({ text: n.text, by: n.by ?? '' })), updatedAt: b.updatedAt, rev: b.rev ?? 0 } : null);
`, { id });
/**
 * The landed build is still landed, with its PR: asserted (or observed) after one writer had its go. The store is then
 * put back as the landing left it, so every writer is judged alone.
 */
let landedText = '';
const stepNotes = new Set();
function stillLanded(after) {
  const b = look(ID);
  const ok = !!b && LANDED.includes(b.status) && prNum(b.pr) === PR && Number(b.landedPr) === PR;
  guarded(ok, `after ${after}: the build is still landed with PR ${PR}`, `it is ${b?.status ?? 'gone'}, pr ${b?.pr || 'none'}, landed.pr ${b?.landedPr ?? 0}`);
  // not part of the contract, worth seeing: the build kept its status but the writer still changed one of its steps
  const s2 = b?.steps.find((s) => s[0] === 's2')?.[1];
  if (ok && s2 && s2 !== 'building' && !stepNotes.has(after)) { stepNotes.add(after); console.log(`· note: after ${after} the build stayed landed, and its step s2 went from building to ${s2}`); }
  // every writer starts from the build as the landing left it: each is judged alone, one downgrade is one finding
  if (landedText) writeFileSync(ENV.AXF_BUILDS_STORE, landedText);
  return { ok, b };
}

function gitRig() {
  git(T, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  git(T, 'clone', '-q', ORIGIN, 'repo');
  commit('base.txt', 'base\n', 'base'); git(REPO, 'push', '-q', '-u', 'origin', 'HEAD:main');
  const branch = (name, files) => { git(REPO, 'checkout', '-q', '-b', name, 'main'); let tip = ''; for (const [rel, text, msg] of files) tip = commit(rel, text, msg); git(REPO, 'push', '-q', 'origin', name); git(REPO, 'checkout', '-q', 'main'); return tip; };
  // the merged build: two step branches, two commits on the first
  branch(`claude/${ID}--s1`, [['one.txt', 'one\n', 's1: one'], ['one.txt', 'one\nmore\n', 's1: more']]);
  branch(`claude/${ID}--s2`, [['two.txt', 'two\n', 's2: two']]);
  // the open build: its first step branch gets merged by hand, its second never is
  branch(`claude/${OPEN}--s1`, [['open-one.txt', 'open one\n', 'open s1']]);
  branch(`claude/${OPEN}--s2`, [['open-two.txt', 'open two\n', 'open s2']]);
  // main moves on, then the lander joins the two steps and squash-merges them as one PR
  commit('other.txt', 'other\n', 'Other work (#70)');
  git(REPO, 'checkout', '-q', '-b', `lander/${ID}`); git(REPO, 'merge', '-q', '--no-edit', `claude/${ID}--s1`); git(REPO, 'merge', '-q', '--no-edit', `claude/${ID}--s2`);
  git(REPO, 'checkout', '-q', 'main'); git(REPO, 'merge', '-q', '--squash', `lander/${ID}`); git(REPO, 'commit', '-q', '-m', `Land ${ID}: a demo build (#${PR})`); git(REPO, 'branch', '-q', '-D', `lander/${ID}`);
  const mergeSha = git(REPO, 'rev-parse', 'HEAD');
  git(REPO, 'merge', '-q', '--squash', `claude/${OPEN}--s1`); git(REPO, 'commit', '-q', '-m', `Land ${OPEN}: its first step only (#78)`);
  commit('later.txt', 'later\n', `Builds live: ${ID} → build-complete [skip ci]`);
  // origin has it all; the clone's origin/main is one commit behind until someone fetches (the pass must fetch)
  git(REPO, 'push', '-q', 'origin', 'HEAD:main');
  git(REPO, 'update-ref', 'refs/remotes/origin/main', mergeSha);
  return { mergeSha };
}

/** Two Pipeline 2.0 builds, `building`, walked there through the status contract: s1 completed, s2 still building. */
function seed() {
  return inChild(`
const walk = (rec, path, kind) => { for (const to of path) { const t = P2.transition(rec, to, { kind, by: 'test', why: 'seed' }); if (!t.ok) throw new Error(kind + ' → ' + to + ': ' + t.why); rec = t.rec; } return rec; };
const build = (id) => {
  const steps = ['s1', 's2'].map((sid) => {
    let s = walk({ id: sid, text: 'Step ' + sid, model: 'Opus', estimate: '5 min', files: ['x/' + sid] }, ['pending', 'pulling-main', 'ready', 'sending', 'building'], 'step');
    s = { ...s, tmux: 'axf-' + id + '--' + sid, account: 'a', branch: 'claude/' + id + '--' + sid };
    return sid === 's1' ? walk(s, ['completed'], 'step') : s;
  });
  return walk({ id, title: id, flow: P2.FLOW, steps }, ['pending', 'splitting', 'split', 'pulling-main', 'assigning-models', 'ready', 'sending', 'building'], 'build');
};
BS.withStore((s) => { for (const id of arg.ids) s.builds.push(core.normBuild(build(id))); return s; }, { by: 'test', action: 'seed' });
out(BS.loadStore().builds.map((b) => [b.id, b.status, b.pr || '', b.steps.map((s) => s.status).join(',')]));
`, { ids: [ID, OPEN] });
}

/** Without the watchdog rule in this tree: the landed write the lander makes (status, PR, merge evidence), so half 2 runs. */
function landByHand(mergeSha) {
  return inChild(`
const at = new Date().toISOString();
const r = BS.withStore((s) => {
  const i = s.builds.findIndex((b) => b.id === arg.id);
  const t = P2.transition(s.builds[i], 'landed', { at, by: 'lander', why: 'merged as PR #' + arg.pr });
  if (!t.ok) throw new Error(t.why);
  s.builds[i] = { ...t.rec, pr: String(arg.pr), mergedAt: at, landedAt: at, updatedAt: at, landed: { pr: arg.pr, sha: arg.sha, mergedAt: at, ci: 'success', ciAt: at } };
  return s;
}, { by: 'lander', action: 'landed', note: arg.id });
out({ refused: [...(r?.refused ?? []), ...(r?.flowRefused ?? [])] });
`, { id: ID, pr: PR, sha: mergeSha });
}

function main() {
  const { mergeSha } = gitRig();
  const seeded = seed();
  check(seeded.length === 2 && seeded.every((b) => b[1] === 'building' && b[3] === 'completed,building'), `two builds seeded as building, step s2 still building: ${JSON.stringify(seeded)}`);
  const stale = { text: readFileSync(ENV.AXF_BUILDS_STORE, 'utf8') };   // the store as it was before the landing: what a stale writer holds
  check(look(ID).status === 'building' && !look(ID).pr, 'before the pass the build is building, with no PR on record');

  // ---------------------------------------------------------------- half 1: the watchdog pass
  if (hasWatchdog) {
    const scan = cli(WATCHDOG_REL, ['scan']);
    check(scan.code === 0 && look(ID).status === 'building', `a dry scan changes nothing: ${scan.out.slice(-300)}`);
    const run = cli(WATCHDOG_REL, ['run', '--json']);
    check(run.code === 0, `the watchdog pass ran: ${run.out.slice(-400)}`);
    let actions = []; try { actions = JSON.parse(run.out.slice(run.out.indexOf('['))); } catch { /* checked below */ }
    check(actions.some((a) => a.build === ID && prNum(a.pr) === PR), `the pass reports ${ID} landed with PR ${PR}: ${run.out.slice(-300)}`);
    check(!actions.some((a) => a.build === OPEN), `the pass reports nothing for ${OPEN} (its second step branch is not in main)`);
    check(git(REPO, 'rev-parse', 'origin/main') === git(ORIGIN, 'rev-parse', 'main'), 'the pass fetched origin/main before judging');
    const b = look(ID);
    check(b.status === 'landed', `the watchdog marked the build landed (it is ${b.status})`);
    check(prNum(b.pr) === PR && Number(b.landedPr) === PR, `with the merging PR, read from the merge commit on main (pr ${b.pr || 'none'}, landed.pr ${b.landedPr})`);
    check(String(b.landedSha) === mergeSha, `and the merge commit (${String(b.landedSha).slice(0, 12)} / ${mergeSha.slice(0, 12)})`);
    check(b.notes.some((n) => /watchdog/i.test(`${n.by} ${n.text}`) && new RegExp(`#?${PR}\\b`).test(n.text)), `and a note saying the watchdog did it: ${JSON.stringify(b.notes.at(-1))}`);
    const o = look(OPEN);
    check(o.status === 'building' && !o.pr, `a build with one step branch not in main is left alone (it is ${o.status})`);
    const again = cli(WATCHDOG_REL, ['run', '--json']);
    let more = null; try { more = JSON.parse(again.out.slice(again.out.indexOf('['))); } catch { /* checked below */ }
    check(again.code === 0 && Array.isArray(more) && more.length === 0, `a second pass has nothing to do: ${again.out.slice(-200)}`);
  } else {
    const why = `${WATCHDOG_REL} is not in this tree (step s1 of ${BUILD})`;
    if (STRICT) check(false, `--strict: ${why}`); else skip('the watchdog pass marks the build landed with the merging PR', why);
    git(REPO, 'fetch', '-q', 'origin');
    const r = landByHand(mergeSha);
    check(r.refused.length === 0 && look(ID).status === 'landed', `the build is marked landed the way the lander does it: ${JSON.stringify(r.refused)}`);
  }
  if (!hasGuard) {
    const why = `${GUARD_REL} is not in this tree (step s2 of ${BUILD}): the writers run, what they do is printed, nothing is asserted`;
    if (STRICT) check(false, `--strict: ${why}`); else skip('a landed build stays landed after a stale step-exit, a Builds live sync and a reconciler pass', why);
  }
  const landedAt = look(ID);
  landedText = readFileSync(ENV.AXF_BUILDS_STORE, 'utf8');

  // ---------------------------------------------------------------- half 2: every suspected writer has its go
  // a NEWER non-landed copy on origin/main: a stale writer pushed its building copy after the landing (later stamps, a
  // higher revision); the sync takes main through git (fetch, then the newer-wins merge)
  const future = new Date(Date.now() + 3600e3).toISOString();
  const newer = JSON.parse(stale.text);
  newer.rev = (landedAt.rev || newer.rev || 0) + 50; newer.updatedAt = future;
  for (const b of newer.builds) if (b.id === ID) {
    b.updatedAt = future; b.statusAt = future; b.rev = (landedAt.rev || b.rev || 0) + 50;
    if (Array.isArray(b.statusLog) && b.statusLog.length) b.statusLog[b.statusLog.length - 1] = { ...b.statusLog.at(-1), at: future };
    b.notes = [...(b.notes ?? []), { text: 'a stale writer: still building', at: future, by: 'stale-writer' }];
  }
  git(REPO, 'checkout', '-q', 'main'); git(REPO, 'reset', '-q', '--hard', 'origin/main');
  commit(STORE_REL, `${JSON.stringify(newer, null, 1)}\n`, `Builds live: ${ID} → building [skip ci]`);
  git(REPO, 'push', '-q', 'origin', 'HEAD:main');

  const session = `axf-${ID}--s2`;
  const exitRecord = (exit) => () => cli(PIPE_REL, ['exit-record', ID, '--session', session, '--exit', String(exit), '--kind', exit ? 'crash' : 'phase-done', '--step', 's2', '--by', 'headless']);
  const stepExit = (exit) => () => cli(PIPE2_REL, ['step-exit', ID, 's2', '--exit', String(exit), '--session', session]);
  const reconcile = (status, why) => () => inChild(`
const R = await u('framework/cli/builds-reconcile.mjs');
out(R.applyPlan({ changes: [{ id: arg.id, set: { status: arg.status }, steps: [], stepNotes: {}, why: [arg.why] }], stepResets: [], stepBranches: new Map() }).changes.length);
`, { id: ID, status, why });
  /** [what, the write, must it answer without throwing?] A writer that refuses by throwing has done its job too. */
  const writers = [
    // (a) the stale step-exit record: step s2's session ended long ago, its exit arrives after the landing
    ...(hasPipeline ? [
      ['a stale failed step-exit record (pipeline.mjs exit-record, exit 1)', exitRecord(1)],
      ['a stale clean step-exit record (pipeline.mjs exit-record, exit 0)', exitRecord(0)],
      ['a clean Pipeline 2.0 step exit (pipeline2.mjs step-exit: every step completed → build-complete)', stepExit(0)],
      ['a failed Pipeline 2.0 step exit (pipeline2.mjs step-exit, exit 1)', stepExit(1)],
    ] : []),
    // (b) the Builds live sync, an OLDER non-landed copy: main still holds the store as it was before the landing
    ['a Builds live sync with an older non-landed copy (pullFrom)', () => inChild(`
const L = await u('framework/cli/builds-live.mjs');
out(L.pullFrom({ [arg.rel]: arg.text }));
`, { rel: STORE_REL, text: stale.text })],
    // (c) the Builds live sync, the NEWER non-landed copy, fetched from origin/main
    ['a Builds live sync with a newer non-landed copy from origin/main (pullMain)', () => inChild(`
const L = await u('framework/cli/builds-live.mjs');
out(L.pullMain());
`, {}, { AXF_BUILDS_LIVE: '1', AXF_BUILDS_LIVE_PUSH: 'landed' })],
    // (d) the reconciler: plans that would set the build running again (a step branch "not merged back"), or idle
    ['a reconciler pass that would set it running (a step branch not merged back)', reconcile('running', `step branch claude/${ID}--s2 not merged back: not built yet`)],
    ['a reconciler pass that would set it building', reconcile('building', 'a live session works on it')],
    ['a reconciler pass that would set it pending', reconcile('pending', 'no live session works on it')],
  ];
  if (!hasPipeline) skip('the stale step-exit record', 'the build-orchestrator plugin is not installed in this tree');

  // each writer alone, on the build as the landing left it
  for (const [what, write] of writers) { attempt(write); stillLanded(what); }
  // then all of them in a row with nothing put back in between: the order they met the real builds in
  for (const [, write] of writers) attempt(write);

  // ---------------------------------------------------------------- the end state
  const end = look(ID);
  guarded(LANDED.includes(end.status) && end.status === landedAt.status, `after every writer in a row: the build is still ${landedAt.status}`, `it is ${end.status}`);
  guarded(prNum(end.pr) === PR && Number(end.landedPr) === PR && end.landedSha === landedAt.landedSha, `after every writer in a row: the build still names PR ${PR} and its merge commit`, `pr ${end.pr || 'none'}, landed.pr ${end.landedPr}`);
  if (hasWatchdog) {
    // whatever the writers did, the next pass leaves a landed build landed (and puts back one that was flipped)
    const run = cli(WATCHDOG_REL, ['run', '--json']);
    const b = look(ID);
    check(run.code === 0 && b.status === 'landed', `after the next watchdog pass the build is landed (it is ${b.status}): ${run.out.slice(-200)}`);
    const o = look(OPEN);
    check(!!o && !LANDED.includes(o.status), `the build with a step branch not in main was never marked landed (it is ${o?.status})`);
  }
}

let crashed = null;
try { main(); } catch (e) { crashed = e; }
if (KEEP) console.log(`scratch folder kept: ${T}`); else rmSync(T, { recursive: true, force: true });
if (crashed) { console.error(`✗ keep-landed e2e crashed: ${crashed?.stack || crashed}`); process.exit(1); }
const tail = [skipped.length ? `${skipped.length} skipped (a step of ${BUILD} is not in this tree)` : '', noted ? `${noted} downgrade(s) seen without the guard` : ''].filter(Boolean).join(', ');
if (fail) { console.error(`✗ keep-landed e2e: ${fail} failed, ${pass} passed${tail ? `, ${tail}` : ''}`); process.exit(1); }
console.log(`✓ keep-landed e2e: ${pass} checks${tail ? `, ${tail}` : ''}`);
