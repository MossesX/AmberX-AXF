#!/usr/bin/env node
/**
 * Build status follows its PRs (build vps-fixes-the-pipeline-end-to-end-dec-4 s4; Brett, Dec 4 2026: builds stayed
 * active after their PRs merged). The builds reconciler (framework/cli/builds-reconcile.mjs, its pure rule
 * framework/plan/builds-reconcile-core.mjs mergedPlan) lands a Pipeline 2.0 build whose PRs are all merged, on the
 * next run, and frees the one active place and the build's expected-state entry:
 *
 *   1. the pure rule            one PR, 2 and 3 parts, the lander's merge and a hand merge, a part still waiting for
 *                               its PR, an open PR, a PR closed without merging (stays open), CI red / running / green
 *                               on main with the merge in, a hand merge before the landing run, a build not built yet
 *   2. GitHub's side            merged PRs carry their merge commit and CI; main's newest commit CI ran on
 *   3. on a scratch store       the Dec 3-4 case (merge recorded, no lander tick works on the build): landed with the
 *                               evidence, the active place free for the next build, the expected-state entry off (the
 *                               watchdog's open-build rule no longer lets it run), a second run changes nothing; 2 and 3 parts; a hand merge; a closed PR stays open; a
 *                               build on hold is landed or reported, never lost; the dry run writes nothing
 *
 *   node framework/spec/check-builds-reconcile.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const T = mkdtempSync(join(tmpdir(), 'axf-builds-reconcile-'));
Object.assign(process.env, {
  AXF_BUILDS_STORE: join(T, 'store.json'), AXF_BUILD_PROFILE: 'all', AXF_BUILDS_LIVE: '0', AXF_BUILDS_EXPORT: '0', AXF_BUILD_HOOKS: 'off',
  AXF_DATA_DIR: 'off', AXF_CONSOLE_ROOT: 'off', AXF_SHIPPED: 'off', AXF_RECONCILE_IDLE: 'off', AXF_RECONCILE_REQUEUE: 'off', AXF_ACTOR: 'check-reconcile',
});
const P2 = await import('../core/pipeline-status.mjs');
const core = await import('../plan/builds-store-core.mjs');
const C = await import('../plan/builds-reconcile-core.mjs');
const BS = await import('../cli/builds-store.mjs');
const R = await import('../cli/builds-reconcile.mjs');
const W = await import('../../deploy/expected-state/watchdog-core.mjs');

let pass = 0; let fail = 0;
const check = (ok, what) => { if (ok) pass += 1; else { fail += 1; console.log(`✗ ${what}`); } return !!ok; };
const quiet = async (fn) => { const w = process.stderr.write; process.stderr.write = () => true; try { return await fn(); } finally { process.stderr.write = w; } };
const T0 = '2026-12-03T10:00:00.000Z';   // the builds start
const T1 = '2026-12-03T12:00:00.000Z';   // the first merge
const T2 = '2026-12-03T13:00:00.000Z';
const T3 = '2026-12-03T14:00:00.000Z';
const NOW = '2026-12-04T09:00:00.000Z';
const sha = (c) => String(c).repeat(40).slice(0, 40);
const get = (id) => BS.readBuild(id);

// ------------------------------------------------------------------ records
const walk = (rec, path, kind, extra = null) => { for (const to of path) { const t = P2.transition(rec, to, { kind, by: 'test', why: 'seed', at: T0, extra: to === path.at(-1) ? extra : null }); if (!t.ok) throw new Error(`${kind} → ${to}: ${t.why}`); rec = t.rec; } return rec; };
const BUILT = ['pending', 'pulling-main', 'ready', 'sending', 'building', 'completed'];
const TO_BUILDING = ['pending', 'splitting', 'split', 'pulling-main', 'assigning-models', 'ready', 'sending', 'building'];
/**
 * A Pipeline 2.0 build. `parts`: [[step ids] per PR number] e.g. { 10: ['s1', 's2'], 11: ['s3'] }; `waiting`: steps
 * built and not in a PR yet; `building`: steps still building; `status`: where the build stands (after building).
 */
function p2Build(id, { parts = {}, waiting = [], building = [], status = ['build-complete', 'merging-pr'], more = {} } = {}) {
  const step = (sid, extra = {}) => ({ id: sid, uid: `${id}-${sid}`, text: `Step ${sid}`, model: 'Opus', estimate: '5 min', files: [`x/${id}/${sid}`], ...extra });
  const steps = [
    ...Object.entries(parts).flatMap(([n, ids]) => ids.map((sid) => walk(step(sid), [...BUILT, 'in-pr'], 'step', { prNumber: Number(n) }))),
    ...waiting.map((sid) => walk(step(sid), BUILT, 'step')),
    ...building.map((sid) => walk(step(sid), BUILT.slice(0, -1), 'step')),
  ];
  const prs = Object.keys(parts).map(Number);
  const b = walk({ id, title: id, flow: P2.FLOW, steps, branch: `lander/${id}`, createdAt: T0, updatedAt: T0 }, [...TO_BUILDING, ...status], 'build');
  return { ...b, ...(prs.length ? { pr: String(prs.at(-1)) } : {}), ...more };
}
const failedIn = (b, kind, retry = 'hold') => ({ ...P2.transition(b, 'failed', { kind: 'build', by: 'lander', why: kind, at: T2 }).rec, failure: { status: b.status, kind, retry, why: kind, at: T2 } });
const pr = (number, state, extra = {}) => ({ number, state, branch: `lander/pr-${number}`, title: `PR ${number}`, body: '', updatedAt: T3, commits: [], mergedAt: state === 'merged' ? T1 : '', mergeSha: state === 'merged' ? sha(number % 10) : '', ci: state === 'merged' ? 'success' : '', ...extra });
const landerMerge = (n, extra = {}) => ({ merged: [n], lastMerge: { pr: n, sha: sha('b'), head: sha('c'), at: T1, ...extra } });
const one = (b, prs, opts) => C.mergedPlan([b], prs, { now: NOW, ...opts });

// ------------------------------------------------------------------ 1. the pure rule
{
  // one PR, merged by the lander, the merge recorded, no tick worked on the build since (Dec 3-4)
  const recorded = p2Build('one', { parts: { 10: ['s1', 's2'] }, more: { landing: landerMerge(10) } });
  let r = one(recorded, [pr(10, 'merged', { ci: 'none' })]);
  check(r.land.length === 1 && r.land[0].id === 'one' && r.land[0].byHand === false && r.land[0].landed.pr === 10 && r.land[0].landed.sha === sha('b') && r.land[0].landed.ci === 'success' && r.land[0].mergedAt === T1, `the lander's recorded merge lands the build with the lander's own evidence (${JSON.stringify(r)})`);
  check(one(recorded, []).land.length === 1, 'the lander\'s record is enough when the PR has dropped off GitHub\'s recent list');
  // the same build, the merge not recorded (the lander was busy: "a lander tick is running: it reads the PRs itself")
  const unrecorded = p2Build('one', { parts: { 10: ['s1', 's2'] }, status: ['build-complete', 'merging-pr', 'pr-pulling-main', 'running-ci'] });
  r = one(unrecorded, [pr(10, 'merged')]);
  check(r.land.length === 1 && r.land[0].byHand === true && r.land[0].landed.sha === sha(0) && r.land[0].from === 'running-ci', 'a merge nobody recorded is read from GitHub: merge commit, time, CI');
  check(one(unrecorded, [pr(10, 'open')]).land.length === 0 && one(unrecorded, [pr(10, 'open')]).open.length === 0, 'an open PR: nothing');
  check(one(unrecorded, []).land.length === 0 && one(unrecorded, []).open.length === 0, 'a PR GitHub\'s list does not show: nothing is decided');
  // a PR closed without merging: the build stays open, and the report says why
  r = one(unrecorded, [pr(10, 'closed')]);
  check(r.land.length === 0 && r.open.length === 1 && r.open[0].kind === 'closed' && r.open[0].pr === 10 && /closed without merging/.test(r.open[0].why), 'a PR closed without merging leaves the build open');

  // two parts
  const two = p2Build('two', { parts: { 20: ['s1', 's2'], 21: ['s3'] } });
  r = one(two, [pr(20, 'merged', { mergedAt: T1 }), pr(21, 'merged', { mergedAt: T2, mergeSha: sha('e') })]);
  check(r.land.length === 1 && r.land[0].prs.join() === '20,21' && r.land[0].landed.pr === 21 && r.land[0].landed.sha === sha('e') && r.land[0].mergedAt === T2 && /all 2 PRs \(#20, #21\)/.test(r.land[0].why), '2 parts, both merged: landed, the evidence is the last merge');
  check(one(two, [pr(20, 'merged'), pr(21, 'open')]).land.length === 0, '2 parts, part 2 open: not landed');
  r = one(two, [pr(20, 'merged'), pr(21, 'closed')]);
  check(r.land.length === 0 && r.open[0]?.kind === 'closed' && r.open[0].pr === 21, '2 parts, part 1 merged and part 2 closed without merging: stays open');
  // part 1 merged, part 2 not in a PR yet (the lander opens it next): never landed on part 1 alone
  const between = p2Build('between', { parts: { 20: ['s1', 's2'] }, waiting: ['s3'], more: { landing: landerMerge(20) } });
  r = one(between, [pr(20, 'merged')]);
  check(r.land.length === 0 && r.open.length === 0, 'part 1 merged while part 2 waits for its PR: not every PR is out, nothing is decided');

  // three parts
  const three = p2Build('three', { parts: { 30: ['s1'], 31: ['s2'], 32: ['s3', 's4'] } });
  check(one(three, [pr(30, 'merged'), pr(31, 'merged'), pr(32, 'open')]).land.length === 0, '3 parts, two merged: not landed');
  r = one(three, [pr(30, 'merged', { mergedAt: T1 }), pr(32, 'merged', { mergedAt: T3, mergeSha: sha('f') }), pr(31, 'merged', { mergedAt: T2 })]);
  check(r.land.length === 1 && r.land[0].prs.join() === '30,31,32' && r.land[0].landed.pr === 32 && r.land[0].landed.sha === sha('f'), '3 parts, all merged: landed on the last merge');
  // 3 parts: two recorded by the lander, the third merged by hand
  const mixed = { ...three, landing: { merged: [30, 31], lastMerge: { pr: 31, sha: sha('b'), at: T2 } } };
  r = one(mixed, [pr(32, 'merged', { mergedAt: T3, mergeSha: sha('f') })]);
  check(r.land.length === 1 && r.land[0].landed.pr === 32 && r.land[0].landed.sha === sha('f') && r.land[0].byHand === true, '3 parts, the lander recorded two and part 3 was merged by hand: the evidence is part 3\'s merge, not the lander\'s record of part 2');

  // CI on a hand merge
  r = one(unrecorded, [pr(10, 'merged', { ci: 'failure' })]);
  check(r.land.length === 0 && r.open[0]?.kind === 'ci' && /is red/.test(r.open[0].why), 'a hand merge with red CI: not landed, the report says so');
  r = one(unrecorded, [pr(10, 'merged', { ci: 'running' })]);
  check(r.land.length === 0 && /still running/.test(r.open[0]?.why ?? ''), 'a hand merge whose CI still runs: not landed yet');
  r = one(unrecorded, [pr(10, 'merged', { ci: 'failure' })], { mainCi: { sha: sha('9'), state: 'SUCCESS', at: T3 } });
  check(r.land.length === 1, 'red on the merge, green on main with the merge in (the fix-forward landed): landed');
  check(one(unrecorded, [pr(10, 'merged', { ci: 'failure' })], { mainCi: { sha: sha('9'), state: 'SUCCESS', at: T0 } }).land.length === 0, 'a green main from before the merge proves nothing');
  check(one(unrecorded, [pr(10, 'merged', { ci: 'failure' })], { mainCi: { sha: sha('9'), state: 'FAILURE', at: T3 } }).land.length === 0, 'a red main after the merge: not landed');
  check(one(unrecorded, [pr(10, 'merged', { mergeSha: '' })]).open[0]?.kind === 'evidence', 'no merge commit read: not landed, read again on the next run');
  // the lander read the hand merge red and stopped the build (x-gallery, Dec 4); main is green since
  const stopped = failedIn(p2Build('hand', { parts: { 40: ['s1'], 41: ['s2'] }, more: { landing: { merged: [40, 41], lastMerge: { pr: 41, sha: sha('d'), head: sha('c'), at: T2, byHand: true, ci: 'failure', by: 'brett' } } } }), 'hand-merge');
  check(stopped.status === 'failed' && stopped.failedFrom === 'merging-pr', 'seed: a build the lander stopped on a hand merge with red CI');
  r = one(stopped, [pr(40, 'merged'), pr(41, 'merged', { mergedAt: T2, ci: 'failure' })]);
  check(r.land.length === 0 && r.open[0]?.kind === 'ci', 'stopped on a red hand merge, CI still red: stays as it is');
  r = one(stopped, [pr(40, 'merged'), pr(41, 'merged', { mergedAt: T2, ci: 'failure' })], { mainCi: { sha: sha('9'), state: 'SUCCESS', at: T3 } });
  check(r.land.length === 1 && r.land[0].byHand === true && r.land[0].from === 'failed' && r.land[0].landed.sha === sha('d'), 'the same build once main is green with the merge in: landed');

  // a hand merge of the build's own PR before the landing run started
  const early = p2Build('early', { waiting: ['s1', 's2'], status: ['build-complete'], more: { pr: '50' } });
  r = one(early, [pr(50, 'merged')]);
  check(r.land.length === 1 && r.land[0].prs.join() === '50' && r.land[0].byHand === true, 'built, its own PR merged by hand before the lander took it: landed');
  check(one({ ...early, pr: '#50' }, [pr(50, 'merged')]).land.length === 1, 'the PR field as "#50" reads the same');
  const notBuilt = p2Build('not-built', { waiting: ['s1'], building: ['s2'], status: [], more: { pr: '51' } });
  check(one(notBuilt, [pr(51, 'merged')]).land.length === 0, 'a build still building is never landed by a merged PR: its steps are not on it');

  // never this rule's business
  check(one({ ...recorded, flow: undefined, status: 'running' }, [pr(10, 'merged')]).land.length === 0, 'a build of the old flow is left to the plan and the idle rule');
  check(one({ ...recorded, deleted: true }, [pr(10, 'merged')]).land.length === 0, 'a deleted build is left alone');
  check(one({ ...recorded, status: 'landed' }, [pr(10, 'merged')]).land.length === 0, 'a landed build is left alone');
  check(one({ ...recorded, status: 'archived', archivedFrom: 'merging-pr' }, [pr(10, 'merged')]).land.length === 0, 'an archived build is left alone');
  check(one({ ...recorded, status: 'fix-merge-failed' }, [pr(10, 'merged')]).land.length === 0, 'a build whose merge was reverted waits for its fix build');
  check(one({ ...recorded, landing: { ...recorded.landing, afterFix: { state: 'smoke-running', pr: 10, head: sha('c') } } }, [pr(10, 'merged')]).land.length === 0, 'a merge whose smoke test on main still runs is the lander\'s');
  check(C.ciWord('SUCCESS') === 'success' && C.ciWord('PENDING') === 'running' && C.ciWord('ERROR') === 'failure' && C.ciWord(null) === 'none' && C.ciBest(['failure', 'success']) === 'success' && C.ciBest(['none', 'failure', 'running']) === 'running' && C.ciBest([]) === 'none', 'CI words: green anywhere is green');
}

// ------------------------------------------------------------------ 2. GitHub's side
{
  const node = (number, state, extra = {}) => ({ number, headRefName: `lander/b${number}`, title: 't', body: '', state, mergedAt: state === 'MERGED' ? T1 : null, updatedAt: T1, ...extra });
  let asked = '';
  const gh = { json: async (m, p, body) => { asked = body.query; return { data: { repository: {
    open: { nodes: [node(3, 'OPEN', { commits: { nodes: [{ commit: { messageHeadline: 'work' } }] } })] },
    done: { nodes: [
      node(1, 'MERGED', { mergeCommit: { oid: sha('a'), statusCheckRollup: { state: 'FAILURE' } }, head: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] } }),
      node(2, 'CLOSED', { mergeCommit: null, head: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] } }),
      node(4, 'MERGED', { mergeCommit: { oid: sha('b'), statusCheckRollup: null }, head: { nodes: [{ commit: { statusCheckRollup: { state: 'PENDING' } } }] } }),
      node(5, 'MERGED'),
    ] },
    main: { target: { history: { nodes: [{ oid: sha('1'), committedDate: T3, statusCheckRollup: null }, { oid: sha('2'), committedDate: T2, statusCheckRollup: { state: 'SUCCESS' } }, { oid: sha('3'), committedDate: T1, statusCheckRollup: { state: 'FAILURE' } }] } } },
  } } }; } };
  const g = await R.gather({ gh, repo: 'o/r', branches: false });
  const by = Object.fromEntries(g.prs.map((p) => [p.number, p]));
  check(/mergeCommit \{ oid statusCheckRollup/.test(asked) && /defaultBranchRef/.test(asked), 'the one GraphQL query asks for the merge commit, its CI and main');
  check(by[1].state === 'merged' && by[1].mergeSha === sha('a') && by[1].ci === 'success', 'a merged PR: merge commit, and CI green on the merged head counts');
  check(by[2].state === 'closed' && by[2].mergeSha === '' && by[2].ci === '', 'a closed PR carries no merge');
  check(by[4].ci === 'running' && by[5].ci === 'none' && by[5].mergeSha === '', 'CI still running, and a merged PR GitHub gives no commit for');
  check(by[3].state === 'open' && by[3].commits.join() === 'work' && by[1].commits.length === 0, 'open PRs keep their commit subjects');
  check(g.mainCi?.sha === sha('2') && g.mainCi.state === 'SUCCESS' && g.mainCi.at === T2, 'main: the newest commit CI ran on (a status commit that skips CI is passed over)');
  const none = await R.gather({ gh: { json: async () => ({ data: { repository: { open: { nodes: [] }, done: { nodes: [] } } } }) }, repo: 'o/r', branches: false });
  check(none.mainCi === null && none.prs.length === 0, 'an answer without main is read as "not known"');
}

// ------------------------------------------------------------------ 3. on a scratch store
const seed = (builds) => BS.withStore((s) => { for (const b of builds) s.builds.push(core.normBuild(b)); return s; }, { by: 'test', action: 'seed' });
const builds = () => BS.loadStore().builds.filter((b) => !b.deleted);
const run = (prs, opts = {}) => quiet(() => R.landMerged(builds(), prs, { apply: true, now: NOW, ...opts }));
{
  // the Dec 3-4 case: the merge is recorded, the build holds the active place, the next build waits behind it
  seed([p2Build('stuck', { parts: { 10: ['s1', 's2'] }, more: { landing: landerMerge(10), mergeLine: { position: 1 } } })]);
  seed([walk({ id: 'next', title: 'next', flow: P2.FLOW, steps: [], createdAt: T0, updatedAt: T0 }, ['pending', 'splitting', 'split'], 'build')]);
  check(P2.holdsActive(get('stuck')) && get('stuck').status === 'merging-pr', 'seed: the build sits at merging-pr with its PR merged and holds the active place');
  const refusedBefore = await quiet(() => { try { BS.setFlowStatus('next', 'pulling-main', { by: 'dispatcher' }); return ''; } catch (e) { return e.message; } });
  check(/holds the active place/.test(refusedBefore), `while it does, the next build cannot start (${refusedBefore})`);
  check(W.isOpen(get('stuck')) && W.ownerOf('axf-stuck--s1--earl', builds()).open === true, 'and expected-state lets it and its sessions run: it is an open build');

  // dry run: the plan only
  const dry = await R.landMerged(builds(), [pr(10, 'merged')], { apply: false, now: NOW });
  check(dry.landed.length === 1 && dry.landed[0].id === 'stuck' && get('stuck').status === 'merging-pr' && W.isOpen(get('stuck')), 'a dry run says what it would land and writes nothing');
  check(/^would land stuck: PR #10 merged/m.test(R.text({ apply: false, changes: [], suggestions: [], orphans: { prs: [], branches: [] }, live: {}, merged: dry, prs: 1, branches: 0 })), 'the dry run\'s report line');

  const r = await run([pr(10, 'merged')]);
  const b = get('stuck');
  check(r.landed.length === 1 && r.refused.length === 0 && b.status === 'landed', `the next reconcile lands it (${JSON.stringify(r.refused)})`);
  check(b.mergedAt === T1 && b.landed?.pr === 10 && b.landed.sha === sha('b') && b.landed.ci === 'success' && !b.failure && !b.mergeLine, 'with the evidence of the landed write: PR, merge commit, merge time, CI green; off the merge line');
  check(b.statusBy === 'reconciler' && b.statusLog.at(-1).status === 'landed' && /PR #10 merged/.test(b.statusLog.at(-1).why ?? ''), 'through the flow contract: who and why are on the status log');
  check(b.notes.some((n) => /^Reconciler: PR #10 merged, CI green on the merge: landed/.test(n.text)) && !b.notes.some((n) => /refused/.test(n.text)), 'one note on the build, no refused write');
  check(!P2.holdsActive(b), 'the active place is free');
  const moved = await quiet(() => { try { return BS.setFlowStatus('next', 'pulling-main', { by: 'dispatcher' }).build.status; } catch (e) { return e.message; } });
  check(moved === 'pulling-main', `the next build takes the active place (${moved})`);
  check(!W.isOpen(b) && W.ownerOf('axf-stuck--s1--earl', builds()).open === false, 'its expected-state entry is gone: neither the build nor a session of it may run any more');
  check(/^landed stuck: PR #10 merged.*the active place and its expected-state entry are free/m.test(R.text({ apply: true, changes: [], suggestions: [], orphans: { prs: [], branches: [] }, live: {}, merged: r, prs: 1, branches: 0 })), 'the report line says landed and released');
  const rev = BS.loadStore().rev;
  const again = await run([pr(10, 'merged')]);
  check(again.landed.length === 0 && again.open.length === 0 && BS.loadStore().rev === rev, 'a second run changes nothing');
  BS.withStore((s) => { const x = s.builds.find((y) => y.id === 'next'); x.deleted = true; return s; }, { by: 'test', action: 'seed' });
}
{
  // 2 parts merged by hand, 3 parts (the lander's two and a hand merge), a closed PR, an open PR: one run
  seed([
    p2Build('two', { parts: { 20: ['s1', 's2'], 21: ['s3'] }, status: ['build-complete', 'merging-pr', 'pr-pulling-main', 'running-ci'] }),
  ]);
  let r = await run([pr(20, 'merged', { mergedAt: T1 }), pr(21, 'open')]);
  check(r.landed.length === 0 && get('two').status === 'running-ci', '2 parts, part 2 still open: the build stays where it is');
  r = await run([pr(20, 'merged', { mergedAt: T1 }), pr(21, 'merged', { mergedAt: T2, mergeSha: sha('e') })]);
  let b = get('two');
  check(r.landed.length === 1 && b.status === 'landed' && b.landed.pr === 21 && b.landed.sha === sha('e') && b.mergedAt === T2, '2 parts merged by hand: landed on the next run, on the last merge');
  check(b.landing.merged.join() === '20,21' && b.landing.lastMerge.pr === 21 && b.landing.lastMerge.byHand === true && !P2.holdsActive(b) && !W.isOpen(b), 'both merges are on its landing record; the active place and the expected-state entry are free');
  check(b.steps.every((s) => s.status === 'in-pr' && s.done), 'its steps are as they were');
}
{
  seed([p2Build('three', { parts: { 30: ['s1'], 31: ['s2'], 32: ['s3', 's4'] }, more: { landing: { merged: [30, 31], lastMerge: { pr: 31, sha: sha('b'), at: T2 } } } })]);
  let r = await run([pr(30, 'merged'), pr(31, 'merged', { mergedAt: T2 })]);
  check(r.landed.length === 0 && get('three').status === 'merging-pr', '3 parts, part 3 not seen merged: stays');
  r = await run([pr(32, 'merged', { mergedAt: T3, mergeSha: sha('f') })]);
  const b = get('three');
  check(r.landed.length === 1 && b.status === 'landed' && b.landed.pr === 32 && b.landed.sha === sha('f') && b.landing.merged.join() === '30,31,32', '3 parts, the lander\'s two and a hand merge: landed with all three on record');
}
{
  // a closed-unmerged PR: stays open, however often the reconciler runs
  seed([p2Build('closed', { parts: { 60: ['s1'], 61: ['s2'] } })]);
  const before = get('closed');
  for (let i = 0; i < 2; i += 1) {
    const r = await run([pr(60, 'merged'), pr(61, 'closed')]);
    check(r.landed.length === 0 && r.open.some((x) => x.id === 'closed' && x.kind === 'closed' && x.pr === 61) && get('closed').status === 'merging-pr' && P2.holdsActive(get('closed')), `run ${i + 1}: a PR closed without merging leaves the build open, in the report`);
  }
  check(get('closed').rev === before.rev && get('closed').notes.length === before.notes.length, 'nothing is written on it');
  const r = await run([pr(60, 'merged'), pr(61, 'closed')]);
  check(/^open closed: PR #61 was closed without merging/m.test(R.text({ apply: true, changes: [], suggestions: [], orphans: { prs: [], branches: [] }, live: {}, merged: r, prs: 2, branches: 0 })), 'the report line');
  BS.withStore((s) => { s.builds.find((y) => y.id === 'closed').deleted = true; return s; }, { by: 'test', action: 'seed' });
}
{
  // the lander stopped it on a red hand merge; main went green with the merge in
  seed([failedIn(p2Build('hand', { parts: { 40: ['s1'], 41: ['s2'] }, more: { landing: { merged: [40, 41], lastMerge: { pr: 41, sha: sha('d'), head: sha('c'), at: T2, byHand: true, ci: 'failure', by: 'brett' } } } }), 'hand-merge')]);
  let r = await run([pr(40, 'merged'), pr(41, 'merged', { mergedAt: T2, ci: 'failure' })], { mainCi: { sha: sha('9'), state: 'FAILURE', at: T3 } });
  check(r.landed.length === 0 && r.open[0]?.kind === 'ci' && get('hand').status === 'failed', 'a hand merge with red CI and a red main: the build stays failed');
  r = await run([pr(40, 'merged'), pr(41, 'merged', { mergedAt: T2, ci: 'failure' })], { mainCi: { sha: sha('9'), state: 'SUCCESS', at: T3 } });
  const b = get('hand');
  check(r.landed.length === 1 && b.status === 'landed' && !b.failure && !b.failedFrom && b.landed.sha === sha('d') && b.landed.ci === 'success' && b.landing.lastMerge.by === 'brett', `main green with the merge in: landed, the lander's record of the hand merge kept (${JSON.stringify(r.refused)})`);
}
{
  // a hand merge of the build's own PR before the landing run
  seed([p2Build('early', { waiting: ['s1', 's2'], status: ['build-complete'], more: { pr: '50' } })]);
  const r = await run([pr(50, 'merged')]);
  const b = get('early');
  check(r.landed.length === 1 && b.status === 'landed' && b.landed.pr === 50 && b.landing.merged.join() === '50' && b.landing.lastMerge.byHand === true, `built and merged by hand before the lander took it: landed (${JSON.stringify(r.refused)})`);
}
{
  // a build that was stopped while landing, its PR merged all the same: its work is on main, so it is landed, not left
  // holding its status for ever; whatever the store's guard answers, the build is landed or reported, never lost
  seed([p2Build('held', { parts: { 70: ['s1'] }, more: { landing: landerMerge(70), pipeline: { heldAt: T2, heldBy: 'brett', heldWhy: 'everything stopped', stopped: true } } })]);
  check(P2.isHeld(get('held')), 'seed: a build on hold with its PR merged');
  const r = await run([pr(70, 'merged')]);
  check(r.landed.length + r.refused.length === 1 && (r.refused.length ? get('held').status === 'merging-pr' && r.refused[0].id === 'held' && r.refused[0].why.length > 0 : get('held').status === 'landed' && !P2.holdsActive(get('held'))), `a held build whose PR merged is landed, or the refusal is in the report (${JSON.stringify(r)})`);
  check(/^not landed b9: the store said no$/m.test(R.text({ apply: true, changes: [], suggestions: [], orphans: { prs: [], branches: [] }, live: {}, merged: { landed: [], open: [], refused: [{ id: 'b9', why: 'the store said no' }] }, prs: 1, branches: 0 })), 'a refused landing has its report line');
}
{
  const rep = R.failedReport(new Error('boom'));
  check(rep.merged && rep.merged.landed.length === 0 && typeof R.text(rep, true) === 'string', 'a failed run\'s report has the same shape');
}

rmSync(T, { recursive: true, force: true });
console.log(`check-builds-reconcile: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
