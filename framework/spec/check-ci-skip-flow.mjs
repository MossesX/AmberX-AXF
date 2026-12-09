#!/usr/bin/env node
/**
 * The CI skip gate end to end (build ci-skip-gate; Brett, Nov 28 2026: "a gate/rule that decides when a build may merge
 * without CI", "after a CI skip, nothing new builds or lands until main is green again", "once main is patched, every
 * open build and branch re-pulls (merges) main before it continues building or lands"):
 *
 *   node framework/spec/check-ci-skip-flow.mjs [--strict]
 *
 * One story, told through the real parts with fakes at the edges (a bare git origin in a scratch folder, a fake GitHub,
 * an in-memory builds store for the lander, a scratch builds store for the dispatcher, a CI answer read from a file, a
 * launcher script that only writes down what it was asked to start). AXF_DATA_DIR=off: nothing on the hub, no network,
 * no model.
 *
 *   1. docs-only skip        a docs build does not skip by itself, whatever its rule is set to (rule 17, Brett, Dec 7
 *                            2026: no automatic CI skips); Brett asks for its head and it lands without waiting for
 *                            CI; the hold starts
 *   2. the hold blocks       the dispatcher starts nothing, the lander lands nothing; main green → clear, both go on
 *   3. the PR 945 shape      nobody is asked and nothing is written for a build that qualifies; a request for
 *                            another head, or one a rule signed, lands nothing; Brett's request for the head lands it
 *                            with CI red only on the last step's files, and the hold starts again
 *   4. main red              ONE fix-forward session on Fable, however often the hold is ticked; only its build gets
 *                            through the dispatcher and the lander
 *   5. main green            → patched: every open build re-pulls (the lander's, a session's worktree), a build that
 *                            has no branch yet owes nothing; when none owes the merge any more → clear
 *
 * The parts are other steps' files. A part that is not in this checkout is skipped with its name and the reason, and
 * the sections that need it with it; `--strict` (CI) turns any skip into a failure, so the full story always runs on main.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const STRICT = process.argv.includes('--strict') || process.env.AXF_CI_SKIP_FLOW_STRICT === '1';
const at = (rel) => join(ROOT, rel);
const load = (rel) => import(pathToFileURL(at(rel)).href);
const has = (rel, word = '') => existsSync(at(rel)) && (!word || readFileSync(at(rel), 'utf8').includes(word));

// ------------------------------------------------------------------ the parts, and what is here

const PLUGIN = 'apps/console-web/plugins/build-orchestrator'; // axf-plugin:build-orchestrator
const PARTS = {
  engine: { file: 'framework/core/ci-skip.mjs', what: 'the ci-skip@1 engine' },
  hold: { file: 'framework/core/main-hold.mjs', what: 'the main-hold@1 engine' },
  driver: { file: 'framework/cli/main-hold.mjs', what: 'the main-hold driver' },
  gate: { file: 'deploy/lander/ci-skip.mjs', what: 'the lander\'s CI skip gate' },
  lander: { file: 'deploy/lander/run.mjs', word: 'ciSkip', what: 'the lander tick with the CI skip gate wired in' },
  helpers: { file: 'deploy/lander/test/helpers.mjs', what: 'the lander\'s test fakes (git origin, GitHub)' },
  dispatcher: { file: `${PLUGIN}/pipeline.mjs`, word: 'export function mainHold', what: 'the dispatcher\'s main-hold check' },
  repull: { file: 'framework/cli/main-repull.mjs', what: 'the re-pull CLI' },
};
const here = Object.fromEntries(Object.entries(PARTS).map(([k, p]) => [k, has(p.file, p.word)]));
const missing = (keys) => keys.filter((k) => !here[k]);

let n = 0; const skipped = [];
const ok = (cond, what) => { assert.ok(cond, what); n += 1; };
const eq = (a, b, what) => { assert.deepEqual(a, b, what); n += 1; };
const skip = (section, keys) => {
  const why = keys.map((k) => `${PARTS[k].file} (${PARTS[k].what})`).join(', ');
  skipped.push(section);
  console.log(`skip ${section}: not in this worktree: ${why}`);
};
/** Run a section when every part it needs is here; otherwise name what is missing. */
async function section(name, needs, fn) {
  const gone = missing(needs);
  if (gone.length) return skip(name, gone);
  try { await fn(); console.log(`  ✓ ${name}`); } catch (e) { console.error(`✗ ${name}`); throw e; }
}

// ------------------------------------------------------------------ the scratch world

const tmp = mkdtempSync(join(tmpdir(), 'axf-ci-skip-flow-'));
const holdFile = join(tmp, 'data', 'ci-skip', 'main-hold.json');
const ciFile = join(tmp, 'main-ci.json');
const launchLog = join(tmp, 'launches.log');
const launcher = join(tmp, 'launcher.sh');
const skipsDir = join(tmp, 'data', 'ci-skip', 'skips');
const gateDir = join(tmp, 'gate');
writeFileSync(launcher, `#!/bin/sh
name=""; all="$*"
while [ $# -gt 0 ]; do case "$1" in --name) name="$2"; shift 2;; --) break;; *) shift;; esac; done
echo "$name $all" >> ${JSON.stringify(launchLog)}
echo "started axf-$name in $PWD"
`);
chmodSync(launcher, 0o755);
// a build session's own marks stay out of the story
for (const k of ['AXF_DISPATCH_TOKEN', 'AXF_BUILD_ID', 'AXF_BUILD_STEP', 'AXF_SESSION', 'AXF_PIPELINE_LOCKED', 'AXF_ACTOR', 'AXHUB_PROJECTS_DIR', 'AXF_PIPELINE_MAIN_HOLD', 'AXF_MAIN_HOLD_WATCH', 'AXF_MAIN_REPULL_HOLD', 'AXF_LANDER_CI_SKIP', 'AXF_LANDER_MAIN_HOLD']) delete process.env[k];
Object.assign(process.env, {
  AXF_DATA_DIR: 'off',
  // the hold: one scratch document, CI on main from a file, a launcher that starts nothing, no worktree cut
  AXF_MAIN_HOLD_FILE: holdFile, AXF_MAIN_HOLD_CI: ciFile, AXF_MAIN_HOLD_LAUNCHER: launcher, AXF_MAIN_HOLD_GIT: 'off', AXF_MAIN_HOLD_ALIVE: JSON.stringify({ alive: true, exit: null }),
  AXF_MAIN_REPULL_ORCH: 'off',
  // the lander: skip records and the gate's rule set in the scratch folder, no chat, no console
  AXF_CI_SKIP_DIR: skipsDir, AXF_GATE_DIR: gateDir, AXF_CREW_SAY: 'off', AXF_LANDER_NOTIFY: 'off',
  // the UI Review hold asks the console for each PR's state; this story has no console, and a state that cannot be
  // read holds every landing, the fix-forward build's too. It has its own tests (deploy/lander/test/ui-hold.test.mjs)
  AXF_LANDER_UI_HOLD: 'off',
  // the dispatcher: a scratch builds store, no tmux, no console, one worker account
  AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_SHIPPED: 'off',
  AXF_PIPELINE_DIR: join(tmp, 'pipe'), AXF_DISPATCH_DIR: join(tmp, 'pipe'), AXF_SLOTS_DIR: join(tmp, 'slots'), AXF_SLOTS_TMUX: 'off', AXF_BUILD_LOCK_TMUX: 'off',
  AXF_PIPELINE_LAUNCHER: launcher, AXF_PIPELINE_WORKTREES: join(tmp, 'builds'), AXF_PIPELINE_WORKTREE_MODE: 'mkdir', AXF_PIPELINE_CONSOLE: 'off', AXF_BUILD_LIMIT: 'off',
  AXF_P2_SLOTS: '2', AXF_P2_ALIVE: '', AXF_P2_ACCOUNTS: JSON.stringify([{ name: 'a', usable: true, free: 3, running: 0, usageLeft: 0.9 }]),
});

const node = (rel, args) => {
  const r = spawnSync(process.execPath, [at(rel), ...args, '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 120e3 });
  let json = null; try { json = JSON.parse((r.stdout || '').trim()); } catch { json = null; }
  return { code: r.status, json, text: `${r.stdout || ''}${r.stderr || ''}`.trim() };
};
const holdCli = (...args) => node(PARTS.driver.file, args);
const holdNow = () => holdCli('status').json;
const fixLaunches = () => (existsSync(launchLog) ? readFileSync(launchLog, 'utf8').split('\n').filter((l) => l.startsWith('fix-forward-')) : []);
const mainCi = (run) => writeFileSync(ciFile, JSON.stringify(run));
const records = () => { try { return readdirSync(skipsDir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(skipsDir, f), 'utf8'))); } catch { return []; } };
const recordOf = (build) => records().find((x) => x.build === build);

try {
  // ---------------------------------------------------------------- A. the rules alone (ci-skip@1)
  await section('rules: docs-only, last-step-only failure, never a skip by itself, whatever cannot be read counts against the skip', ['engine'], async () => {
    const E = await load(PARTS.engine.file);
    eq(E.SCHEMA, 'ci-skip@1', 'the contract is ci-skip@1');
    eq(E.CI_SKIP_RULES.map((x) => [x.id, x.decide, x.on]), [['docs-only', 'ask', true], ['last-step-only-failure', 'ask', true]], 'two starting rules, both on, both decided case by case');
    const docs = { build: { id: 'docs', steps: ['s1'] }, changedFiles: ['README.md', 'docs/guide.md', '_claude/builds/reports/x.md'] };
    let v = E.evaluateCiSkip(docs);
    eq([v.verdict, v.rule], ['ask', 'docs-only'], 'docs only: the build qualifies and a person decides');
    v = E.evaluateCiSkip({ ...docs, settings: { rules: { 'docs-only': { decide: 'auto' } } } });
    eq([v.verdict, v.rule], ['ask', 'docs-only'], 'a rule set to auto (as before Dec 7 2026) still only qualifies: nothing skips by itself');
    for (const f of ['framework/core/x.mjs', '.github/workflows/android.yml', 'framework/schemas/x.json', 'framework/assets/a/b.json']) {
      eq(E.evaluateCiSkip({ ...docs, changedFiles: [...docs.changedFiles, f] }).verdict, 'no', `one ${E.classifyFile(f)} file among the docs (${f}): CI decides`);
    }
    eq(E.evaluateCiSkip({ ...docs, settings: { enabled: false } }).verdict, 'no', 'the gate off: CI decides');
    eq(E.evaluateCiSkip({ ...docs, settings: { rules: { 'docs-only': { on: false } } } }).verdict, 'no', 'the rule off: CI decides');
    // PR 945: thirteen steps green, the one red check on the last step's own files
    const head = '9'.repeat(40);
    const p945 = (more = {}) => ({
      build: { id: 'p945', pr: 945, headSha: head, steps: ['s1', 's2', 's3'] },
      changedFiles: ['src/a.mjs', 'src/b.mjs', 'src/c.mjs'],
      stepFiles: { s1: ['src/a.mjs'], s2: ['src/b.mjs'], s3: ['src/c.mjs'] },
      ciRuns: [
        { name: 'checks', step: 's1', headSha: head, status: 'completed', conclusion: 'success' },
        { name: 'checks', step: 's2', headSha: head, status: 'completed', conclusion: 'success' },
        { name: 'checks', step: 's3', headSha: head, status: 'completed', conclusion: 'failure', failures: [{ check: 'engine sweep', file: 'src/c.mjs' }] },
      ],
      ...more,
    });
    v = E.evaluateCiSkip(p945());
    eq([v.verdict, v.rule], ['ask', 'last-step-only-failure'], 'the PR 945 shape: only the last step fails, on its own files → ask');
    const runs = p945().ciRuns;
    eq(E.evaluateCiSkip(p945({ ciRuns: [runs[0], { ...runs[1], conclusion: 'failure', failures: [{ file: 'src/b.mjs' }] }, runs[2]] })).verdict, 'no', 'an earlier step red as well: CI decides');
    eq(E.evaluateCiSkip(p945({ ciRuns: [runs[0], runs[1], { ...runs[2], failures: [{ check: 'engine sweep', file: 'src/a.mjs' }] }] })).verdict, 'no', 'the failure is on an earlier step\'s file: CI decides');
    eq(E.evaluateCiSkip(p945({ ciRuns: [runs[0], runs[1], { ...runs[2], failures: [] }] })).verdict, 'no', 'a failure no file can be tied to: CI decides');
    eq(E.evaluateCiSkip(p945({ ciRuns: [runs[0], runs[1], { ...runs[2], status: 'in_progress', conclusion: '' }] })).verdict, 'no', 'CI not finished: nothing to judge yet');
    const rec = E.skipRecordOf(v, { build: p945().build, mainSha: 'a'.repeat(40), at: '2026-11-28T18:00:00Z' });
    eq([rec.verdict, rec.decidedBy, E.recordAllows(rec, head)], ['ask', '', false], 'an open question allows nothing');
    ok(E.recordAllows({ ...rec, verdict: 'skip', decidedBy: 'Brett' }, head) && !E.recordAllows({ ...rec, verdict: 'skip', decidedBy: 'Brett' }, '8'.repeat(40)), 'an approval holds for exactly one head');
    ok(!E.requestAllows({ ...rec, verdict: 'skip', decidedBy: 'rule' }, head) && !E.requestAllows({ ...rec, verdict: 'skip', decidedBy: '' }, head), 'a skip no person signed allows nothing');
    const asked = E.skipRequest({ build: p945().build, by: 'Brett', at: '2026-12-08T10:00:00Z', result: v });
    eq([asked.verdict, asked.decidedBy, asked.rule, E.requestAllows(asked, head)], ['skip', 'Brett', 'last-step-only-failure', true], 'a person\'s request for one head is the one thing that allows a skip');
    eq([E.skipRequest({ build: 'p945', headSha: head, by: 'rule' }), E.skipRequest({ build: 'p945', headSha: head.slice(0, 9), by: 'Brett' })], [null, null], 'no person, or no full head: not a request');
  });

  // ---------------------------------------------------------------- B. the hold alone (main-hold@1)
  await section('hold: skip → watching → red → one fix → patched → every open build re-pulls → clear', ['hold'], async () => {
    const H = await load(PARTS.hold.file);
    eq(H.SCHEMA, 'main-hold@1', 'the contract is main-hold@1');
    eq([H.DEFAULTS.fixModel, H.DEFAULTS.maxFixAttempts], ['Fable', 3], 'the fix-forward runs on Fable, three attempts at most');
    const open = [{ id: 'other', status: 'building', branch: 'claude/other' }, { id: 'wip', status: 'building', branch: 'claude/wip' }, { id: 'fresh', status: 'queued' }];
    let s = H.afterSkip(H.initial(), { build: 'p945', pr: 945, mergeSha: 'a'.repeat(40) }, { at: '2026-11-28T18:00:00Z' });
    eq([s.state, H.mayBuild(s, open[0]).action, H.mayLand(s, open[0]).action, H.wantsFixForward(s)], ['watching', 'wait', 'wait', false], 'after a skip: nothing builds, nothing lands, no fix yet');
    s = H.onMainCi(s, { sha: 'a'.repeat(40), conclusion: 'failure' }, { at: '2026-11-28T18:20:00Z' });
    const plan = H.fixForwardPlan(s);
    eq([s.state, plan.model, plan.attempt, plan.skip.build], ['red', 'Fable', 1, 'p945'], 'main red: a Fable fix-forward is wanted, for the skip on record');
    s = H.onFixStarted(s, { session: 'axf-fix-forward-945-1', build: 'fix-forward-945-1' }, { at: '2026-11-28T18:21:00Z' });
    eq([s.state, H.wantsFixForward(s), H.onFixStarted(s, 'another').fix.attempts], ['fixing', false, 1], 'one session is on it: no second one is wanted or taken');
    eq([H.blocksBuilding(s, { id: 'fix-forward-945-1' }), H.blocksLanding(s, { id: 'fix-forward-945-1' }), H.blocksBuilding(s, open[0]), H.blocksLanding(s, open[0])], [false, false, true, true], 'only the fix-forward build gets through the hold');
    s = H.onMainCi(s, { sha: 'b'.repeat(40), conclusion: 'success' }, { at: '2026-11-28T19:00:00Z' });
    eq([s.state, s.patchedSha, open.map((b) => H.needsRepull(s, b))], ['patched', 'b'.repeat(40), [true, true, false]], 'main green: patched; every build with a branch owes the merge, one not cut yet does not');
    eq([H.mayBuild(s, open[0]).action, H.mayLand(s, open[0]).action], ['repull', 'repull'], 'a build that owes the merge neither continues nor lands');
    s = H.markRepulled(s, 'other');
    eq(H.settle(s, open).state, 'patched', 'one build still owes the merge: not clear yet');
    s = H.settle(H.markRepulled(s, 'wip'), open, { at: '2026-11-28T19:30:00Z' });
    eq([s.state, H.validate(s).ok, H.mayBuild(s, open[0]).ok, H.mayLand(s, open[0]).ok], ['clear', true, true, true], 'every open build merged main: clear');
  });

  // ---------------------------------------------------------------- C. the whole story through the real parts
  const STORY = ['engine', 'hold', 'driver', 'gate', 'lander', 'helpers'];
  if (missing(STORY).length) {
    skip('story: docs-only skip → hold → green → PR 945 ask → approval → red → one Fable fix-forward → patched → re-pull → clear', missing(STORY));
    for (const k of ['dispatcher', 'repull']) if (!here[k]) skip(`story: ${PARTS[k].what}`, [k]);
  } else {
    const E = await load(PARTS.engine.file);
    const C = await load(PARTS.gate.file);
    const T = await load(PARTS.helpers.file);
    const { tick } = await load(PARTS.lander.file);
    const { memoryStore } = await load('deploy/lander/store.mjs');
    const MP = await load('framework/core/model-policy.mjs');

    const r = T.repo({
      'claude/docs-s1': { 'docs/guide.md': '# Guide\n', 'README.md': '# Readme\n' },
      'claude/p945-s1': { 'src/a.mjs': 'export const a = 1;\n' },
      'claude/p945-s2': { 'src/b.mjs': 'export const b = 2;\n' },
      'claude/other-s1': { 'other.txt': 'other\n' },
    });
    const baseSha = T.sh(r.work, 'rev-parse', 'origin/main');
    const mainSha = () => { T.sh(r.work, 'fetch', '-q', 'origin'); return T.sh(r.work, 'rev-parse', 'origin/main'); };
    let ciMode = 'running';
    const gh = T.github(r, () => ciMode);
    const now = T.clock(Date.parse('2026-11-28T18:00:00Z'));
    const store = memoryStore([T.one('docs', 'claude/docs-s1')], { now });
    const add = (b) => store.list.push(JSON.parse(JSON.stringify(b)));
    const judged = [];
    // the real driver, as the lander runs it (one `main-hold.mjs … --json` per call), and the real engine
    const hold = C.defaultHold({ ...r.s, repo: ROOT });
    ok(hold.on === true, 'the lander finds the main-hold driver');
    const ciSkip = C.makeCiSkip({ s: r.s, env: process.env, dir: skipsDir, evaluate: (input) => { judged.push(input); return E.evaluateCiSkip(input); } });
    const said = [];
    const opts = () => T.base(r, gh, store, now, { hold, ciSkip, say: (ev, text) => said.push([ev, text]) });
    const land = async () => { now.add(1); const out = await tick(opts()); assert.equal(out.error, '', `lander tick: ${out.error}`); return out; };
    const until = async (cond, what, max = 8) => { let out; for (let i = 0; i < max && !cond(); i += 1) out = await land(); assert.ok(cond(), `${what} (after ${max} lander ticks)`); n += 1; return out; };
    const merges = () => gh.calls.filter((c) => c.startsWith('PUT')).length;
    const headOfPr = (pr) => { T.sh(r.work, 'fetch', '-q', 'origin'); return T.sh(r.work, 'rev-parse', `origin/${gh.prs.get(pr).head.ref}`); };
    // Brett's Skip CI on one head: the record the gate plugin's person-only route writes (`POST …/gate/ci-skip/<build>`)
    const brettAsks = (build, head, over = {}) => { mkdirSync(skipsDir, { recursive: true }); writeFileSync(C.skipFile(skipsDir, build, head), JSON.stringify({ $axf: C.RECORD_FRAME, ...E.skipRequest({ build, headSha: head, by: 'Brett', at: '2026-11-28T18:00:00Z' }), state: 'ci-skip-requested', ...over })); };

    // the dispatcher (optional part): its own scratch store, the real main-hold CLI behind its check
    let D = null;
    if (here.dispatcher) {
      const BS = await load('framework/cli/builds-store.mjs');
      const core = await load('framework/plan/builds-store-core.mjs');
      const P2 = await load('framework/core/pipeline-status.mjs');
      const PL = await load(`${PLUGIN}/pipeline.mjs`);
      const F = await load(`${PLUGIN}/pipeline2.mjs`);
      const get = (id) => BS.loadStore().builds.find((b) => b.id === id);
      const send = (id) => BS.withStore((s) => { s.builds.push(core.normBuild(P2.transition({ id, title: id, flow: P2.FLOW, steps: [P2.transition({ id: 's1', model: 'Opus', estimate: '5 min', text: `${id} work`, files: [id] }, 'pending', { kind: 'step', by: 'check' }).rec] }, 'pending', { by: 'check' }).rec)); return s; }, { by: 'check', action: 'check:add', note: id });
      D = { PL, F, get, send };
      D.send('alpha');
    } else skip(`story: ${PARTS.dispatcher.what}`, ['dispatcher']);
    // The pass holds the next build in line. A build that already has the active place keeps taking its steps (the
    // dispatcher's rule is "nothing new starts"), so the pass itself is only run while no build is active.
    const dispatcherHeld = (what, { pass: run = true } = {}) => {
      if (!D) return;
      const h = D.PL.mainHold(run ? 'alpha' : 'beta');
      ok(h.held === true && !!h.reason, `${what}: the dispatcher's check says held, with the hold's own reason`);
      if (!run) return;
      const pass = D.F.advance();
      eq([pass.active, pass.launched.length, pass.held.map((x) => x.id)], ['', 0, ['alpha']], `${what}: the next build in line does not start`);
      ok(pass.waits.some((w) => w.id === 'alpha' && w.why.startsWith(D.PL.MAIN_HOLD_LINE)), `${what}: the build says what it waits for`);
    };

    // -------- 1. docs-only skip
    await section('1. docs-only skip: nothing skips by itself; Brett asks for the head, the build lands without waiting for CI and the hold starts', [], async () => {
      mkdirSync(gateDir, { recursive: true });
      // a rule set saved before Dec 7 2026 with docs-only set to decide by itself: it reads as 'ask'
      writeFileSync(join(gateDir, 'rules.json'), JSON.stringify({ ciSkip: { enabled: true, rules: { 'docs-only': { on: true, decide: 'auto' } } } }));
      eq(C.readCiSkipSettings(r.s).rules, { 'docs-only': { on: true, decide: 'ask' }, 'last-step-only-failure': { on: true, decide: 'ask' } }, 'the settings come from the gate rule set; no setting lets a rule skip by itself');
      eq(holdNow().state, 'clear', 'main starts green: no hold');
      await until(() => gh.prs.size === 1, 'the docs build gets its PR');
      const out = await land();
      eq([T.byId(store, 'docs').status === 'landed', out.ciSkip, merges(), records(), judged.length], [false, '', 0, [], 0], 'a docs-only build with CI running: nothing lands, nobody is asked, nothing is written, the rules are not tried');
      brettAsks('docs', headOfPr(1));
      await until(() => T.byId(store, 'docs').status === 'landed', 'Brett asked for this head: the docs build lands while CI is still running');
      const b = T.byId(store, 'docs');
      ok(T.onMain(r, 'docs/guide.md') && T.onMain(r, 'README.md'), 'its files are on main');
      eq([b.landing.lastMerge.ciSkipped, b.landing.lastMerge.ciSkipRule, b.landing.ciSkip.state, b.landing.ciSkip.holdStarted], [true, 'docs-only', 'landed', true], 'the merge is marked as a CI skip by the docs-only rule');
      ok(!gh.calls.some((c) => /rerun-failed-jobs|dispatches/.test(c)), 'CI was neither waited for nor re-run');
      eq(judged[0].changedFiles.slice().sort(), ['README.md', 'docs/guide.md'], 'the engine was given what the PR changes');
      const rec = recordOf('docs');
      eq([rec.$axf, rec.rule, rec.verdict, rec.decidedBy, rec.state, rec.mergeSha, b.landing.ciSkip.by], ['ci-skip-record@1', 'docs-only', 'skip', 'Brett', 'landed', b.landing.lastMerge.sha, 'Brett'], 'the skip record: asked for by Brett, the rule it matched beside it, closed with the merge');
      const h = holdNow();
      eq([h.state, h.holding, h.skip.build, h.skip.mergeSha, h.fix.attempts], ['watching', true, 'docs', b.landing.lastMerge.sha, 0], 'the hold is on: main is watched for this merge, no fix is wanted yet');
    });

    // -------- 2. the hold blocks the dispatcher and the lander; main green ends it
    await section('2. hold after a skip: the dispatcher starts nothing, the lander lands nothing; main green → clear', [], async () => {
      rmSync(join(gateDir, 'rules.json')); // back to the defaults
      add({ id: 'p945', title: 'Build p945', status: 'build-complete', steps: [{ id: 's1', status: 'completed', branch: 'claude/p945-s1', title: 's1' }, { id: 's2', status: 'completed', branch: 'claude/p945-s2', title: 's2' }] });
      ciMode = 'failure'; gh.logs[7] = 'FAIL src/b.mjs: expected 1, got 2';
      const before = merges();
      const out = await land();
      ok(!!out.held && /main is held/.test(out.waiting), 'the lander says main is held');
      eq([T.byId(store, 'p945').status, merges() - before, gh.prs.size, out.actions], ['build-complete', 0, 1, []], 'the next build in line is not touched: no PR, no merge');
      eq(holdCli('blocks', 'landing', '--build', 'p945').code, 4, '`blocks landing` exits 4');
      eq(holdCli('blocks', 'building', '--build', 'alpha').code, 4, '`blocks building` exits 4');
      dispatcherHeld('watching');
      // CI on main has not answered, then answers on a commit from before the skip: neither ends the hold
      mainCi({ sha: baseSha, conclusion: 'success', runId: '100', covers: false });
      eq(holdCli('tick').json.state, 'watching', 'a green run that does not contain the skip merge proves nothing');
      mainCi({ sha: T.byId(store, 'docs').landing.lastMerge.sha, conclusion: 'success', runId: '101', covers: true });
      const t = holdCli('tick').json;
      eq([t.was, t.state, t.holding, t.started], ['watching', 'clear', false, null], 'main green on the skip merge: clear, no fix-forward');
      eq([holdNow().repull.requiredSince, fixLaunches().length], ['', 0], 'main was never red: no re-pull is owed, no session was started');
      eq([holdCli('blocks', 'landing', '--build', 'p945').code, holdCli('blocks', 'building', '--build', 'alpha').code], [0, 0], 'both gates are free again');
      if (D) {
        const pass = D.F.advance();
        eq([pass.active, pass.held], ['alpha', []], 'the dispatcher starts the build that waited');
      }
    });

    // -------- 3. the PR 945 shape: nobody is asked; only Brett's request for the head lands it
    let p945Head = '';
    await section('3. last-step-only failure (the PR 945 shape): nobody is asked, a request for another head or by a rule lands nothing, Brett\'s request for the head lands it', [], async () => {
      const before = merges(); const tried = judged.length; const asks = said.filter(([ev]) => ev === 'waiting').length;
      ciMode = 'running';
      await until(() => gh.prs.size === 2, 'the build gets its PR');
      let out = await land();
      let b = T.byId(store, 'p945');
      eq([b.status === 'landed', out.ciSkip, b.landing?.ciSkip || null, recordOf('p945') || null, merges() - before, judged.length - tried, said.filter(([ev]) => ev === 'waiting').length - asks], [false, '', null, null, 0, 0, 0], 'both rules on and nobody asked: no question, no record, no merge; CI goes on');
      eq([holdNow().state, fixLaunches().length], ['clear', 0], 'no skip: no hold');
      p945Head = headOfPr(2);
      brettAsks('p945', p945Head, { headSha: 'f'.repeat(40) });
      await land();
      eq([T.byId(store, 'p945').status === 'landed', merges() - before], [false, 0], 'a request is for one head only');
      brettAsks('p945', p945Head, { decidedBy: 'rule' });
      await land();
      eq([T.byId(store, 'p945').status === 'landed', merges() - before], [false, 0], 'a rule signs no skip');
      // CI turns red on the last step's files, and Brett asks for this head
      ciMode = 'failure';
      brettAsks('p945', p945Head);
      await until(() => T.byId(store, 'p945').status === 'landed', 'the build Brett asked for lands without CI');
      ok(!gh.calls.some((c) => /rerun-failed-jobs/.test(c)), 'no re-run and no fix session');
      const input = judged[judged.length - 1];
      eq([input.build.steps.map((s) => s.id), input.stepFiles, input.ciRuns.filter((x) => x.attributed).map((x) => [x.step, x.conclusion])], [['s1', 's2'], { s1: ['src/a.mjs'], s2: ['src/b.mjs'] }, [['s1', 'success'], ['s2', 'failure']]], 'the engine was given the steps, their files and the failure traced to the last step');
      let rec;
      b = T.byId(store, 'p945'); rec = recordOf('p945');
      ok(T.onMain(r, 'src/a.mjs') && T.onMain(r, 'src/b.mjs'), 'both steps are on main');
      eq([b.landing.lastMerge.ciSkipped, b.landing.lastMerge.ciSkipRule, b.landing.lastMerge.head], [true, 'last-step-only-failure', p945Head], 'merged pinned to the head Brett asked for, marked as a CI skip');
      eq([rec.verdict, rec.decidedBy, rec.state, rec.mergeSha], ['skip', 'Brett', 'landed', b.landing.lastMerge.sha], 'the record: skipped, signed by the person who asked; the rule it matched beside it');
      const h = holdNow();
      eq([h.state, h.skip.build, h.skip.pr, h.skip.mergeSha], ['watching', 'p945', String(b.landing.lastMerge.pr), b.landing.lastMerge.sha], 'the hold starts again with this merge');
    });

    // -------- 4. main red: one Fable fix-forward
    let fixBuild = '';
    await section('4. main red after the skip: one Fable fix-forward launch; only its build gets through', [], async () => {
      add(T.one('other', 'claude/other-s1'));
      ciMode = 'success';
      const skipSha = T.byId(store, 'p945').landing.lastMerge.sha;
      mainCi({ sha: skipSha, conclusion: 'failure', runId: '945001', url: 'https://github.com/o/r/actions/runs/945001', failing: ['Build engine sweep (Node)'], covers: true });
      let out = await land(); // the lander's tick ticks the hold first: it reads main and starts the session
      let h = holdNow(); fixBuild = h.fix.build;
      eq([h.state, h.redSha, h.fix.attempts, h.needsHand], ['fixing', skipSha, 1, false], 'main is red and a fix-forward session is on it');
      ok(/^fix-forward-\d+-1$/.test(fixBuild) && h.fix.session === `axf-${fixBuild}`, `the session is named for the skipped PR and the attempt (${fixBuild})`);
      let started = fixLaunches();
      eq(started.length, 1, 'one fix-forward session was launched');
      ok(started[0].includes(`--model ${MP.MODEL_IDS.fable}`) && started[0].includes('--priority urgent'), 'on Fable, at the front of the queue');
      const brief = readFileSync(join(process.env.AXF_PIPELINE_WORKTREES, '.main-hold', `${fixBuild}.md`), 'utf8');
      ok(brief.includes('Fix forward, do not revert') && brief.includes('945001') && brief.includes(skipSha.slice(0, 12)) && brief.includes('`p945`'), 'its brief names the red run, the skipped build and the rule: fix forward, do not revert');
      ok(!!out.held && T.byId(store, 'other').status === 'build-complete', 'the lander lands nothing while main is red');
      // ticked again and again (the lander, the watchdog, by hand): still one session
      await land(); await land(); holdCli('tick'); holdCli('tick');
      h = holdNow();
      eq([fixLaunches().length, h.state, h.fix.attempts], [1, 'fixing', 1], 'five ticks later: still exactly one launch');
      dispatcherHeld('fixing', { pass: false });
      eq([holdCli('blocks', 'building', '--build', fixBuild).code, holdCli('blocks', 'landing', '--build', fixBuild).code, holdCli('blocks', 'landing', '--build', 'other').code], [0, 0, 4], 'the fix-forward build is the one build the hold lets through');
      if (D) ok(D.PL.mainHold(fixBuild).held === false, 'the dispatcher lets the fix-forward build start');
      // the session pushes its fix; the lander lands that branch through the hold
      T.sh(r.work, 'fetch', '-q', 'origin'); T.sh(r.work, 'checkout', '-q', '-B', `claude/${fixBuild}`, 'origin/main');
      writeFileSync(join(r.work, 'src', 'b.mjs'), 'export const b = 1;\n');
      T.sh(r.work, 'commit', '-q', '-am', 'fix the engine sweep'); T.sh(r.work, 'push', '-q', 'origin', `HEAD:claude/${fixBuild}`); T.sh(r.work, 'checkout', '-q', '--detach', 'origin/main');
      add(T.one(fixBuild, `claude/${fixBuild}`));
      out = await until(() => T.byId(store, fixBuild).status === 'landed', 'the fix-forward build lands through the hold');
      ok(!!out.held && T.byId(store, 'other').status === 'build-complete' && !T.onMain(r, 'other.txt'), 'every other build still waits');
      eq([holdNow().state, fixLaunches().length], ['fixing', 1], 'the hold stays until CI on main answers');
    });

    // -------- 5. main green: patched, every open build re-pulls, clear
    await section('5. main green → patched → every open build re-pulls → clear', [], async () => {
      // a session's worktree, cut before the patch
      const wip = join(tmp, 'wip');
      if (here.repull) {
        T.sh(tmp, 'clone', '-q', r.origin, wip);
        for (const [k, v] of [['user.name', 't'], ['user.email', 't@t'], ['commit.gpgsign', 'false']]) T.sh(wip, 'config', k, v);
        T.sh(wip, 'checkout', '-q', '-b', 'claude/wip', baseSha);
        writeFileSync(join(wip, 'wip.txt'), 'wip\n'); T.sh(wip, 'add', '-A'); T.sh(wip, 'commit', '-q', '-m', 'wip work');
        eq(node(PARTS.repull.file, ['check', 'wip', '--worktree', wip]).code, 0, 'while main is only held, no re-pull is owed');
      } else skip(`story: ${PARTS.repull.what} (a session's worktree merges the patched main)`, ['repull']);

      const patched = mainSha();
      mainCi({ sha: patched, conclusion: 'success', runId: '945002', covers: true });
      const t = holdCli('tick').json;
      eq([t.was, t.state, t.holding], ['fixing', 'patched', false], 'CI green on the fix: main is patched, the hold is off');
      let h = holdNow();
      ok(h.patchedSha === patched && !!h.repull.requiredSince && h.repull.done.length === 0, 'the re-pull is owed from now, by every open build');
      eq([holdCli('blocks', 'building', '--build', 'beta').code, holdCli('blocks', 'landing', '--build', 'other').code], [0, 0], 'nothing is held any more');
      eq([holdCli('repull-needed', 'other').code, holdCli('repull-needed', 'wip', '--branch', 'claude/wip').code], [4, 4], 'a build that was open owes the merge (exit 4)');
      eq([holdCli('repull-needed', 'fresh', '--status', 'queued').code, holdCli('repull-needed', fixBuild, '--main-sha', patched).code], [0, 0], 'a build not cut yet and one already on the patched main owe nothing');
      if (D) { D.send('beta'); ok(D.PL.mainHold('beta').held === false, 'the dispatcher starts builds again'); }

      const M = await load(PARTS.driver.file);
      const open = [{ id: 'other', status: 'landing', branch: 'claude/other-s1' }, ...(here.repull ? [{ id: 'wip', status: 'building', branch: 'claude/wip' }] : []), { id: 'fresh', status: 'queued' }];
      eq((await M.settle(open)).state, 'patched', 'builds still owe the merge: the re-pull stays open');

      // the lander's build: main goes into its branch before it lands
      await until(() => T.byId(store, 'other').status === 'landed', 'the build that waited re-pulls and lands');
      ok(T.onMain(r, 'other.txt'), 'its work is on main');
      const otherHead = T.byId(store, 'other').landing.lastMerge.head;
      ok(T.holds(r, otherHead, patched), 'the head that landed contains the patched main');
      ok(holdNow().repull.done.includes('other'), 'the lander told the hold the build merged main');
      eq(holdCli('repull-needed', 'other').code, 0, 'it owes nothing any more');

      // the session's worktree: main-repull merges main and reports back
      if (here.repull) {
        eq((await M.settle(open)).state, 'patched', 'one worktree still owes the merge: not clear');
        const c = node(PARTS.repull.file, ['check', 'wip', '--worktree', wip]);
        eq([c.code, c.json.needed, c.json.patchedSha], [4, true, patched], '`main-repull check` says the worktree merges main first');
        const a = node(PARTS.repull.file, ['apply', 'wip', '--worktree', wip]);
        eq([a.code, a.json.state, a.json.recorded, a.json.branch], [0, 'merged', true, 'claude/wip'], '`main-repull apply` merges main into the branch and records it');
        ok(spawnSync('git', ['-C', wip, 'merge-base', '--is-ancestor', patched, 'HEAD']).status === 0 && existsSync(join(wip, 'wip.txt')), 'the worktree holds the patched main and its own work');
        eq([node(PARTS.repull.file, ['check', 'wip', '--worktree', wip]).code, node(PARTS.repull.file, ['apply', 'wip', '--worktree', wip]).json.state], [0, 'not-needed'], 'asked again: nothing owed');
      }

      const done = await M.settle(open);
      h = holdNow();
      eq([done.state, h.state, h.holding, h.skip, h.patchedSha, h.repull], ['clear', 'clear', false, null, '', { requiredSince: '', done: [] }], 'every open build merged main: the hold is clear');
      eq(h.history.map((x) => x.event).filter((e) => ['skip', 'fix-started', 'settle'].includes(e)), ['skip', 'skip', 'fix-started', 'settle'], 'the history: two skips, one fix-forward, one settle');
      eq([fixLaunches().length, holdCli('repull-needed', 'beta').code, holdCli('blocks', 'building').code, holdCli('blocks', 'landing').code], [1, 0, 0, 0], 'one fix-forward in the whole story; main is green and nothing is owed');
      eq(records().map((x) => [x.build, x.rule, x.verdict, x.state]).sort(), [['docs', 'docs-only', 'skip', 'landed'], ['p945', 'last-step-only-failure', 'skip', 'landed']], 'two skip records, one per rule');
    });
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (skipped.length && STRICT) {
  console.error(`FAIL check-ci-skip-flow: ${skipped.length} section(s) skipped under --strict (a part of the CI skip gate is missing from this checkout)`);
  process.exit(1);
}
console.log(`ok check-ci-skip-flow: ${n} checks${skipped.length ? `, ${skipped.length} section(s) skipped (parts not in this worktree)` : ''}`);
process.exit(0);
