#!/usr/bin/env node
/**
 * The sandbox gate (deploy/sandbox-gate.mjs) on a stand-in: rows, GitHub and the sandbox are played by this file, the
 * signatures are real. Nothing on this machine changes and nothing leaves it.
 *
 *   node deploy/sandbox-gate.test.mjs
 *
 * Fails when:
 *   - an open pull request into main has no review row for its head commit (a build could skip the sandbox), or a
 *     draft, a fork or a branch that is not a plain name gets one
 *   - more than one build is put in the sandbox at a time, or one waiting on Brett is ever answered, merged, timed
 *     out or moved on by the tick itself
 *   - anything is merged that Brett did not approve, or a commit other than the exact one he approved
 *   - an approval carries over to a new commit, or a denial is not told to the pull request with his note
 *   - GitHub's side records an answer that is not signed by the gate's key, is for another repository, pull request,
 *     commit or answer than the one signed, is old, or is for a commit the pull request has left
 *   - the workflow can be started by a build (any trigger but repository_dispatch), or the status it writes is not
 *     the one main's ruleset requires
 *   - an old pull request (open before the gate was on) reaches Brett's line, is closed, or is touched at all before he
 *     said what to do with them
 *   - an emergency build, or any build nobody answered, is merged, however green and however long it waits
 *   - CI is started, or waited for, before a build is shown (work that stays in the sandbox runs no CI), CI is not
 *     started once when he sends it live, or anything merges before CI is green on the commit he sent
 *   - a build is shown while main has moved on past it, a red or conflicting build holds the line up, or a second
 *     build is put in the sandbox while one he sent is still on its way into main
 *   - a send does not say where it is in plain words (sent, testing, live, failed and why), or cannot be taken back
 *     before it is live
 *   - tweaks he sent live with the switch are asked a second time, or anything but that exact landing gets through
 *     unasked: another commit, another branch, a file the landing does not name, a landing that was not sent with the
 *     switch, was taken back, or names something a landing may not write
 *   - his answer (approve, deny, take it back) waits for the timer instead of starting a pass at once, two passes
 *     run at the same time, the watch does anything but start passes, starts one with no answer of his, or keeps
 *     starting them for an answer that could not be sent; or the 5-minute timer is gone
 *   - a build that changes a screen (or a file the gate does not know, a list of files it could not read whole, or
 *     the gate itself) merges without his answer; a build that changes nothing on screen is put in the sandbox or
 *     waits for him; the gate believes what a build says about itself instead of the files it changes; a no-screen
 *     pass is not signed, does not say in plain words that no screen changed, is not kept in the history, carries
 *     over to a later commit, or is recorded by GitHub for a pull request whose files could change a screen
 *   - the gate would be switched on while the sandbox does not answer with a valid certificate
 *   - the gate reaches into the old console
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicKey } from 'node:crypto';
import { LAND_DIR, LAND_FRAME, landBranch } from './devconsole-land.mjs';
import { GATE_STAGES, sentLanding, GATE_CONTEXT, GATE_EVENT, GATE_FRESH_MS, GATE_MERGE_WAIT_MS, GATE_OLD_UPTO, GATE_PUBKEY_VAR, GATE_PUBLIC_LINE, GATE_STUCK_MS, PROTECT_STEPS, REVIEW_FRAME, checkAnswer, ciOf, cronLine, describeBuild, gateTick, groupOld, isOld, newGateKey, proofText, publicLineOf, reachSandbox, recordAnswer, reviewId, signAnswer, statusOf } from './sandbox-gate.mjs';
import { GATE_CHECK, REQUIRED_CHECKS, ruleset } from './branch-protection.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let failed = 0; let passed = 0;
const check = (name, ok, detail = '') => { if (ok) { passed++; return; } failed++; console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`); };

const REPO = 'example/repo';
const sha = (c) => c.repeat(40);
const GREEN = REQUIRED_CHECKS.map((name) => ({ name, conclusion: 'success' }));
const key = newGateKey();
const other = newGateKey();

/* ---- the stand-in: rows in memory, a GitHub that remembers what it was asked, a sandbox that takes minutes of nothing */
function world() {
  const w = {
    t: Date.parse('2026-12-23T07:00:00.000Z'), rows: new Map(), pulls: [], closed: new Map(), dispatched: [], merged: [], comments: [], sandboxed: [], logs: [],
    mergeable: new Set(), sandboxAnswer: null, files: ['framework/core/x.ts'], checks: GREEN, checksOf: new Map(),
    behind: new Set(), conflicts: new Set(), updated: [], ciStarted: [], mergeTried: [], next: 0,
  };
  // the Pipeline's settings: the gate is switched on in this stand-in unless a test says otherwise
  w.settings = { sandboxGate: true };
  w.settingsRead = 0;
  w.io = {
    slug: REPO, db: 'amberx_sandbox', merge: true, now: () => w.t, log: (l) => w.logs.push(l), required: REQUIRED_CHECKS,
    async settings() { w.settingsRead += 1; if (w.settings instanceof Error) throw w.settings; return w.settings; },
    sign: (answer) => signAnswer(key.privatePem, answer),
    async rows() { return [...w.rows].map(([id, data]) => ({ db: 'amberx_sandbox', id, data: structuredClone(data) })); },
    async put(db, id, data) { if (!w.rows.has(id)) w.rows.set(id, structuredClone(data)); },
    async mark(db, id, patch, from) { const r = w.rows.get(id); if (r && r.state === from) Object.assign(r, structuredClone(patch)); },
    async drop(db, id) { w.rows.delete(id); },
    async sandbox(branch, s) { w.sandboxed.push({ branch, sha: s }); return w.sandboxAnswer ?? { ok: true, sha: s }; },
    github: {
      async pulls() { return structuredClone(w.pulls); },
      async pull(n) { const p = w.pulls.find((x) => x.number === n); return p ? { state: 'open', merged: false, sha: p.sha, base: 'main' } : (w.closed.get(n) ?? { state: 'closed', merged: false }); },
      async files() { return w.files; },
      async checks(s) { return w.checksOf.get(s) ?? w.checks; },
      async behind(n) { return w.behind.has(n); },
      // GitHub pulls main into the branch: a new commit on it (CI has not run on that one)
      async update(n, s) {
        const p = w.pulls.find((x) => x.number === n);
        if (!p || p.sha !== s) return { ok: false, why: 'expected head sha did not match' };
        if (w.conflicts.has(n)) return { ok: false, why: 'merge conflict between base and head' };
        p.sha = (w.next++).toString(16).padStart(2, '0').repeat(20); w.behind.delete(n); w.checksOf.set(p.sha, []); w.updated.push({ n, from: s, to: p.sha });
        return { ok: true };
      },
      async startCi(branch) { w.ciStarted.push(branch); },
      async dispatch(payload) { w.dispatched.push(structuredClone(payload)); },
      async merge(n, s) {
        w.mergeTried.push({ n, sha: s });
        const p = w.pulls.find((x) => x.number === n);
        if (p && w.behind.has(n)) return { merged: false, why: 'Head branch is out of date. Merge the latest changes from main into it.' };
        if (!p || p.sha !== s) return { merged: false, why: 'Head branch was modified. Review and try the merge again.' };
        if (!w.mergeable.has(s)) return { merged: false, why: 'Required status check "Light PR checks" is expected.' };
        w.merged.push({ n, sha: s }); w.pulls = w.pulls.filter((x) => x.number !== n); w.closed.set(n, { state: 'closed', merged: true, mergeSha: sha('f') });
        return { merged: true, sha: sha('f') };
      },
      async comment(n, body) { w.comments.push({ n, body }); },
    },
  };
  w.pr = (number, s, more = {}) => ({ number, sha: s, branch: `claude/build-${number}`, title: `Build ${number}`, body: `What build ${number} does.`, draft: false, sameRepo: true, ...more });
  w.row = (n, s) => w.rows.get(reviewId(n, s));
  w.tick = async (minutes = 5) => { w.t += minutes * 60 * 1000; return gateTick(w.io); };
  // Brett, in the sandbox: the plugin writes his answer into the row and nothing else
  w.answer = (n, s, state, note = '') => Object.assign(w.row(n, s), { state, note, answeredAt: new Date(w.t).toISOString() });
  return w;
}

/* ================================================================== every build is asked, one at a time, and parked */
{
  const w = world();
  w.pulls = [w.pr(1, sha('a')), w.pr(2, sha('b')), w.pr(3, sha('c'), { draft: true }), w.pr(4, sha('d'), { sameRepo: false }), w.pr(5, sha('e'), { branch: 'x; rm -rf /' })];
  await w.tick();
  check('every open pull request into main gets a row for its head commit, unasked', w.row(1, sha('a'))?.$axf === REVIEW_FRAME && !!w.row(2, sha('b')), JSON.stringify([...w.rows.keys()]));
  check('a draft, a fork and a branch that is not a plain name get none', w.rows.size === 2, JSON.stringify([...w.rows.keys()]));
  check('the oldest is put in the sandbox from its own branch, at its own commit', w.sandboxed.length === 1 && w.sandboxed[0].branch === 'claude/build-1' && w.sandboxed[0].sha === sha('a'), JSON.stringify(w.sandboxed));
  const one = w.row(1, sha('a'));
  check('it is showing, with what changed in plain words and the proof it works', one.state === 'showing' && one.changed === 'What build 1 does.' && one.proof === `${GREEN.length} of ${GREEN.length} checks passed.` && one.screens === true && /cannot tell whether it changes a screen/.test(one.look) && one.files.count === 1, JSON.stringify(one));
  check('the commit is told "waiting for Brett", signed', w.dispatched.length === 1 && w.dispatched[0].state === 'pending' && w.dispatched[0].pr === 1 && w.dispatched[0].sha === sha('a') && checkAnswer(w.dispatched[0], { publicLine: key.publicLine, repo: REPO, now: w.t }).ok, JSON.stringify(w.dispatched));
  check('the second build waits its turn', w.row(2, sha('b')).state === 'asked');

  // parked: a month of passes changes nothing, costs nothing and merges nothing
  const before = JSON.stringify([...w.rows]);
  let noise = 0;
  for (let i = 0; i < 30; i++) noise += (await w.tick(24 * 60)).length;
  check('while it waits on Brett nothing happens: no time cap, no second build in the sandbox, no merge, nothing sent', noise === 0 && JSON.stringify([...w.rows]) === before && w.sandboxed.length === 1 && w.merged.length === 0 && w.dispatched.length === 1 && w.comments.length === 0);

  /* ---- denied, with a note */
  w.answer(1, sha('a'), 'denied', 'the list is upside down');
  await w.tick();
  const no = w.dispatched.at(-2);
  check('a denial is signed and sent with his note, and written on the pull request', no?.state === 'denied' && no.note === 'the list is upside down' && w.comments.length === 1 && w.comments[0].n === 1 && /the list is upside down/.test(w.comments[0].body) && w.row(1, sha('a')).told === true, JSON.stringify([no, w.comments]));
  check('a denied build is never merged', w.merged.length === 0);
  check('the sandbox is free: the next build goes in on the same pass', w.row(2, sha('b')).state === 'showing' && w.sandboxed.length === 2 && w.dispatched.at(-1).state === 'pending' && w.dispatched.at(-1).pr === 2);
  await w.tick();
  check('a denial is told once', w.comments.length === 1 && w.dispatched.length === 3);

  /* ---- a different version comes back and is asked again */
  w.pulls[0].sha = sha('1');
  await w.tick();
  const again = w.row(1, sha('1'));
  check('a different version is a new commit: it gets its own row, round 2, with what he said', again?.state === 'asked' && again.round === 2 && again.after === 'the list is upside down', JSON.stringify(again));
  check('the denied commit stays denied', w.row(1, sha('a')).state === 'denied');

  /* ---- approved: that exact commit, once CI is green */
  w.answer(2, sha('b'), 'approved');
  await w.tick();
  const yes = w.dispatched.find((d) => d.state === 'approved');
  check('an approval is signed and sent for that exact commit', yes?.pr === 2 && yes.sha === sha('b') && checkAnswer(yes, { publicLine: key.publicLine, repo: REPO, now: w.t }).ok && w.row(2, sha('b')).state === 'merging', JSON.stringify(yes));
  check('nothing is merged on the pass that sends it (GitHub has not recorded it yet)', w.merged.length === 0);
  check('the next build waits while the approved one is on its way into main (main does not move under what he looks at)', w.row(1, sha('1')).state === 'asked' && w.sandboxed.length === 2);
  await w.tick();
  check('while GitHub still waits on CI it stays approved and says why', w.merged.length === 0 && w.row(2, sha('b')).state === 'merging' && /not merged yet: Required status check/.test(w.row(2, sha('b')).note), JSON.stringify(w.row(2, sha('b'))));
  w.mergeable.add(sha('b'));
  await w.tick();
  check('and the next build goes into the sandbox on that pass', w.row(1, sha('1')).state === 'showing' && w.sandboxed.at(-1).sha === sha('1'));
  check('then that exact commit is merged', w.merged.length === 1 && w.merged[0].n === 2 && w.merged[0].sha === sha('b') && w.row(2, sha('b')).state === 'merged' && w.row(2, sha('b')).mergedSha === sha('f'), JSON.stringify([w.merged, w.row(2, sha('b'))]));

  /* ---- the code has to change to merge: back to the sandbox */
  w.answer(1, sha('1'), 'approved');
  await w.tick();
  w.pulls.find((p) => p.number === 1).sha = sha('2'); // main moved on: the build updated its branch
  w.mergeable.add(sha('1')); w.mergeable.add(sha('2'));
  await w.tick();
  check('an approval never carries over: the approved commit is closed when the branch moves', w.row(1, sha('1')).state === 'closed' && w.merged.length === 1, JSON.stringify(w.row(1, sha('1'))));
  check('the new commit goes back to the sandbox and asks again', w.row(1, sha('2'))?.state === 'showing' && w.row(1, sha('2')).round === 3 && w.sandboxed.at(-1).sha === sha('2'), JSON.stringify(w.row(1, sha('2'))));
  await w.tick(); await w.tick();
  check('and is not merged until he approves it', w.merged.length === 1);
  w.answer(1, sha('2'), 'approved');
  await w.tick(); await w.tick();
  check('approved again, it merges', w.merged.length === 2 && w.merged[1].sha === sha('2') && w.row(1, sha('2')).state === 'merged');
  check('only what he approved was ever merged', w.merged.every((m) => [...w.rows.values()].some((r) => r.sha === m.sha && r.state === 'merged' && r.answeredAt)));
}

/* ================================================================== the edges */
{
  const w = world();
  w.pulls = [w.pr(7, sha('7'))];
  w.sandboxAnswer = { ok: false, why: 'the sandbox could not be built from it' };
  await w.tick();
  check('a build the sandbox cannot be built from is failed, told, and not left in the way', w.row(7, sha('7')).state === 'failed' && w.dispatched.at(-1).state === 'failed' && w.merged.length === 0, JSON.stringify(w.row(7, sha('7'))));
  w.sandboxAnswer = { ok: false, moved: true };
  w.pulls = [w.pr(8, sha('8'))];
  await w.tick();
  check('a branch that moved while it was being put in is left asked', w.row(8, sha('8')).state === 'asked');
  w.sandboxAnswer = null;
  w.rows.get(reviewId(8, sha('8'))).state = 'building'; w.rows.get(reviewId(8, sha('8'))).at = new Date(w.t).toISOString();
  await w.tick();
  check('a build being put in is left alone', w.row(8, sha('8')).state === 'building');
  w.t += GATE_STUCK_MS;
  await w.tick();
  check('one cut off half way is tried again', w.row(8, sha('8')).state === 'showing');
  w.pulls = [];
  await w.tick();
  check('a pull request closed while it waits closes its row', w.row(8, sha('8')).state === 'closed');

  // the queue merges instead (GATE_MERGE=off): the tick sends the answer and never merges
  const q = world(); q.io.merge = false; q.pulls = [q.pr(9, sha('9'))];
  await q.tick(); q.answer(9, sha('9'), 'approved'); q.mergeable.add(sha('9'));
  await q.tick(); await q.tick();
  check('with merging left to the queue the tick sends the approval and merges nothing', q.merged.length === 0 && q.row(9, sha('9')).state === 'merging' && q.dispatched.some((d) => d.state === 'approved'));
  q.pulls = []; q.closed.set(9, { state: 'closed', merged: true, mergeSha: sha('f') });
  await q.tick();
  check('and sees the queue\'s merge', q.row(9, sha('9')).state === 'merged');

  // a row the tick did not write, or that Brett's answer was forged into without ever showing, is still bound to its commit
  const f = world(); f.pulls = [f.pr(3, sha('3'))];
  f.rows.set('not-a-review', { $axf: REVIEW_FRAME, pr: 3, sha: sha('3'), state: 'approved' });
  f.rows.set(reviewId(3, sha('4')), { $axf: REVIEW_FRAME, pr: 3, sha: sha('4'), state: 'approved', askedAt: '2026-12-23T00:00:00.000Z' });
  await f.tick();
  check('a row with another id, or for a commit the pull request is not at, approves nothing', f.dispatched.every((d) => d.state !== 'approved') && f.merged.length === 0, JSON.stringify(f.dispatched));
}

/* ================================================================== old pull requests are kept out of his line */
{
  const w = world();
  w.io.oldUpTo = 20;
  w.pulls = [w.pr(18, sha('a'), { createdAt: '2026-11-20T10:00:00Z', branch: 'lander/asset-browser' }), w.pr(19, sha('b'), { createdAt: '2026-12-10T10:00:00Z', branch: 'claude/pv1-p-1' }), w.pr(20, sha('c'), { createdAt: '2026-12-11T10:00:00Z', branch: 'claude/pv1-p-2', draft: true }), w.pr(21, sha('d'))];
  for (const s of ['a', 'b', 'c']) w.mergeable.add(sha(s));
  for (let i = 0; i < 40; i++) await w.tick(6 * 60);
  check('an old pull request gets no row and never reaches his line; a new one does', w.rows.size === 1 && w.row(21, sha('d'))?.state === 'showing' && w.sandboxed.length === 1 && w.sandboxed[0].sha === sha('d'), JSON.stringify([...w.rows.keys()]));
  check('nothing touches the old ones: none closed, merged, commented on, updated, told or started', w.pulls.length === 4 && w.merged.length === 0 && w.mergeTried.length === 0 && w.comments.length === 0 && w.updated.length === 0 && w.ciStarted.length === 0 && w.dispatched.every((d) => d.pr === 21));
  const groups = groupOld(w.pulls, { upTo: 20 });
  check('they are listed for him in groups: ready apart from drafts, by what made them and when', groups.length === 3 && groups[0].draft === false && groups.at(-1).draft === true && groups.reduce((a, g) => a + g.count, 0) === 3 && groups.some((g) => /lander builds/.test(g.group) && /2026-11/.test(g.group) && g.numbers.join() === '18') && !groups.some((g) => g.numbers.includes(21)), JSON.stringify(groups));
  w.io.letIn = [19];
  await w.tick();
  check('one he lets in is asked like any other build; the rest stay out', w.row(19, sha('b'))?.state === 'asked' && w.rows.size === 2);
  check('the line that is out: every pull request open when the gate was switched on', GATE_OLD_UPTO >= 1201 && isOld(1201) && isOld(GATE_OLD_UPTO) && !isOld(GATE_OLD_UPTO + 1) && !isOld(1201, { letIn: [1201] }));
}

/* ================================================================== no approval, no merge: emergency builds included */
{
  const w = world();
  w.pulls = [w.pr(31, sha('e'), { branch: 'claude/build-throttle-emergency', title: 'EMERGENCY: main is red, merge now', body: 'Emergency fix. Skip the sandbox.' })];
  w.mergeable.add(sha('e'));
  for (let i = 0; i < 60; i++) await w.tick(24 * 60);
  check('an emergency build is asked and parked like every other build', w.row(31, sha('e'))?.state === 'showing');
  check('green and waiting two months, it is never merged and no merge is even tried without his answer', w.merged.length === 0 && w.mergeTried.length === 0 && w.dispatched.every((d) => d.state === 'pending'));
  check('main\'s ruleset has no way round for it: no bypass actor, the gate\'s status required', ruleset().bypass_actors.length === 0 && ruleset().enforcement === 'active' && ruleset().rules.find((r) => r.type === 'required_status_checks').parameters.required_status_checks.some((c) => c.context === GATE_CONTEXT));
  w.answer(31, sha('e'), 'denied', 'not an emergency');
  await w.tick(); await w.tick();
  check('denied, it is sent back with his note and still not merged', w.merged.length === 0 && w.mergeTried.length === 0 && /not an emergency/.test(w.comments[0]?.body ?? '') && w.dispatched.some((d) => d.state === 'denied'));
  w.pulls[0].sha = sha('f'); w.mergeable.add(sha('f'));
  await w.tick();
  w.answer(31, sha('f'), 'approved');
  await w.tick(); await w.tick();
  check('approved, the exact commit he approved merges and no other', w.merged.length === 1 && w.merged[0].sha === sha('f') && w.mergeTried.every((m) => m.sha === sha('f')));
}

/* ================================================================== shown without CI; CI runs when he sends it live */
{
  const w = world();
  w.pulls = [w.pr(41, sha('a')), w.pr(42, sha('b')), w.pr(43, sha('c')), w.pr(44, sha('d'))];
  w.checksOf.set(sha('a'), [{ name: 'Light PR checks', conclusion: 'success' }, { name: 'Build engine sweep (Node)', conclusion: 'failure' }]);
  w.conflicts.add(42); w.behind.add(42);
  w.behind.add(43);
  await w.tick();
  check('a build whose CI already ran red is not shown and says why', w.row(41, sha('a')).state === 'asked' && /CI failed on this commit \(Build engine sweep \(Node\)\)/.test(w.row(41, sha('a')).note), JSON.stringify(w.row(41, sha('a'))));
  check('a build that conflicts with main is failed and told, and does not hold the line up', w.row(42, sha('b')).state === 'failed' && /cannot be pulled into the branch/.test(w.row(42, sha('b')).note) && w.dispatched.some((d) => d.pr === 42 && d.state === 'failed'));
  const to = w.updated[0]?.to;
  check('main moved on past the next one: main is pulled into its branch before he is asked, and nothing is shown yet', w.updated.length === 1 && w.updated[0].n === 43 && w.sandboxed.length === 0);
  await w.tick();
  const again = w.row(43, to);
  check('the new commit is a new row that keeps its place in the line', w.row(43, sha('c')).state === 'closed' && again?.round === 2 && again.since === w.row(43, sha('c')).askedAt, JSON.stringify(again));
  check('no CI has run on it and none is started: it goes in the sandbox as it is, and he is asked', again.state === 'showing' && w.ciStarted.length === 0 && !again.ciAskedAt && w.sandboxed.length === 1 && w.sandboxed[0].sha === to && /CI has not run on this commit: it runs when you send it live/.test(again.proof), JSON.stringify(again));
  for (let i = 0; i < 20; i++) await w.tick(60);
  check('however long it stays in the sandbox, nothing is tested and the build behind it waits', w.ciStarted.length === 0 && w.row(43, to).state === 'showing' && w.row(44, sha('d')).state === 'asked' && w.sandboxed.length === 1);

  // he sends it live: now CI runs, and nothing merges until it is green
  w.answer(43, to, 'approved'); w.mergeable.add(to);
  await w.tick();
  check('sent live: the answer is signed and sent, and the row says "sent"', w.row(43, to).state === 'merging' && w.row(43, to).stage === 'sent' && /^Sent: /.test(w.row(43, to).note) && w.dispatched.at(-1).state === 'approved' && w.merged.length === 0);
  await w.tick();
  check('CI is started on the commit he sent, once, and only now', w.ciStarted.join() === 'claude/build-43' && !!w.row(43, to).ciAskedAt && w.row(43, to).stage === 'sent' && /CI was started/.test(w.row(43, to).note) && w.mergeTried.length === 0);
  await w.tick(); await w.tick();
  check('it is started once, nothing merges before CI reports, and the next build does not jump the line', w.ciStarted.length === 1 && w.mergeTried.length === 0 && w.row(44, sha('d')).state === 'asked');
  w.checksOf.set(to, [...GREEN.slice(1), { name: GREEN[0].name, conclusion: null }]);
  await w.tick();
  check('while CI runs the row says "testing" and nothing merges', w.row(43, to).stage === 'testing' && /^Testing: CI is running/.test(w.row(43, to).note) && w.mergeTried.length === 0 && w.merged.length === 0);
  w.checksOf.set(to, [...GREEN.slice(1), { name: GREEN[0].name, conclusion: 'failure' }]);
  await w.tick();
  check('CI red: the row says failed and why, nothing merges, and it no longer holds the line', w.row(43, to).stage === 'failed' && new RegExp(`^Failed: CI failed on this commit \\(${GREEN[0].name.replace(/[()]/g, '\\$&')}\\)`).test(w.row(43, to).note) && w.mergeTried.length === 0 && w.row(44, sha('d')).state === 'showing', JSON.stringify(w.row(43, to)));
  w.checksOf.set(to, GREEN);
  await w.tick();
  check('CI green on the exact commit he sent: it merges, and the row says "live"', w.merged.length === 1 && w.merged[0].sha === to && w.row(43, to).state === 'merged' && w.row(43, to).stage === 'live' && /^Live: merged into main/.test(w.row(43, to).note) && w.mergeTried.every((m) => m.sha === to));
  check('every place a send can be has its own word', GATE_STAGES.join() === 'sent,testing,live,failed');

  // CI that never reports
  const n = world(); n.pulls = [n.pr(61, sha('a'))]; n.checks = [];
  await n.tick(); n.answer(61, sha('a'), 'approved'); await n.tick(); await n.tick();
  n.t += GATE_STUCK_MS; await n.tick();
  check('CI that was started and never reported: failed, and why', n.ciStarted.length === 1 && n.row(61, sha('a')).stage === 'failed' && /never reported/.test(n.row(61, sha('a')).note) && n.merged.length === 0);

  // sent, but main moved on before the merge: the code has to change, so it comes back
  const v = world(); v.pulls = [v.pr(71, sha('a'))];
  await v.tick(); v.answer(71, sha('a'), 'approved'); await v.tick();
  v.behind.add(71); v.mergeable.add(sha('a'));
  await v.tick();
  const back = v.updated.at(-1);
  check('sent but main moved on first: nothing merges, main is pulled in, and the row says why', v.merged.length === 0 && back?.n === 71 && back.from === sha('a') && v.row(71, sha('a')).stage === 'failed' && /main moved on before it merged/.test(v.row(71, sha('a')).note));
  v.mergeable.add(back.to);
  await v.tick(); await v.tick(); await v.tick();
  check('the approval does not carry over: the new commit is shown and waits for him again', v.row(71, sha('a')).state === 'closed' && v.row(71, back.to)?.state === 'showing' && v.merged.length === 0 && v.mergeTried.every((m) => m.sha === sha('a')));
  v.checksOf.set(back.to, GREEN);
  v.answer(71, back.to, 'approved');
  await v.tick(); await v.tick();
  check('sent again, that exact commit merges', v.merged.length === 1 && v.merged[0].sha === back.to);

  // taken back before it is live
  const b = world(); b.pulls = [b.pr(81, sha('a'))]; b.checks = []; b.mergeable.add(sha('a'));
  await b.tick(); b.answer(81, sha('a'), 'approved'); await b.tick(); await b.tick();
  Object.assign(b.row(81, sha('a')), { back: true });
  await b.tick();
  b.checks = GREEN;
  await b.tick(); await b.tick();
  check('a send he took back before it was live is told to GitHub as denied and never merges, however green', b.row(81, sha('a')).state === 'denied' && b.row(81, sha('a')).told === true && /taken back/.test(b.row(81, sha('a')).note) && b.dispatched.at(-1).state === 'denied' && /taken back/.test(b.dispatched.at(-1).note) && b.merged.length === 0 && b.mergeTried.length === 0 && b.comments.length === 1, JSON.stringify(b.row(81, sha('a'))));

  // a merge that hangs does not hold the line for ever
  const h = world(); h.pulls = [h.pr(51, sha('a')), h.pr(52, sha('b'))];
  await h.tick(); h.answer(51, sha('a'), 'approved'); await h.tick(); await h.tick();
  check('an approved build GitHub will not merge yet holds the line', h.row(52, sha('b')).state === 'asked');
  h.t += GATE_MERGE_WAIT_MS; await h.tick();
  check('but not for ever: the next build goes in', h.row(52, sha('b')).state === 'showing' && h.row(51, sha('a')).state === 'merging' && h.merged.length === 0);

  check('CI: none until every required check reported, running, red with the names, green', ciOf([], REQUIRED_CHECKS).state === 'none' && ciOf(GREEN.slice(1), REQUIRED_CHECKS).state === 'none' && ciOf([...GREEN, { name: 'x', conclusion: null }], REQUIRED_CHECKS).state === 'running' && ciOf([...GREEN, { name: 'x', conclusion: 'cancelled' }], REQUIRED_CHECKS).failed.join() === 'x' && ciOf([...GREEN.slice(1), { name: GREEN[0].name, conclusion: 'skipped' }], REQUIRED_CHECKS).state === 'green');
}

/* ================================================================== tweaks sent live with the switch are not asked again */
{
  const asset = (type, id, data) => `${JSON.stringify({ $axf: 'asset@1', type, id, name: 'x', version: '1.0.0', description: 'x', tags: [], data }, null, 2)}\n`;
  const layoutPath = `${LAND_DIR}/layout/default-todo-layout.json`;
  const lid = '01798000000000-0001';
  const branch = landBranch('todo', lid);
  const landing = (more = {}) => ({ db: 'amberx_sandbox', owner: 'apps/todo', id: lid, data: {
    $axf: LAND_FRAME, id: lid, app: 'todo', appLabel: 'To Do', state: 'ci', askedAt: '2026-12-25T06:00:00.000Z', from: 'sandbox.amberxai.com', title: 'To Do: land 1 edit-mode tweak',
    changes: [{ id: 'c1', at: 'x', summary: 'Put the navigation of To Do on the right' }], skipped: [], files: [{ path: layoutPath, was: null, now: asset('layout', 'default-todo-layout', { nav: 'right' }) }], base: [], landed: [],
    send: { live: true, at: '2026-12-25T06:00:00.000Z' }, pr: 90, branch, head: sha('a'), ciAskedAt: '2026-12-25T06:04:00.000Z', ...more,
  } });
  const pull = { number: 90, sha: sha('a'), branch };
  check('a pull request that is exactly the landing he sent is his', sentLanding(pull, [landing()], [layoutPath])?.id === lid);
  const not = {
    'a landing that was not sent with the switch (a plain Land)': [pull, [landing({ send: undefined })], [layoutPath]],
    'another commit than the one the landing tick pushed': [{ ...pull, sha: sha('b') }, [landing()], [layoutPath]],
    'a landing with no pushed commit written back': [pull, [landing({ head: undefined })], [layoutPath]],
    'another pull request': [{ ...pull, number: 91 }, [landing()], [layoutPath]],
    'another branch': [{ ...pull, branch: 'land/todo-other' }, [landing({ branch: 'land/todo-other' })], [layoutPath]],
    'a branch that is not a landing\'s': [{ ...pull, branch: 'claude/x' }, [landing({ branch: 'claude/x' })], [layoutPath]],
    'a pull request that changes a file the landing does not name': [pull, [landing()], [layoutPath, 'deploy/sandbox-gate.mjs']],
    'a pull request whose files could not be read': [pull, [landing()], []],
    'a landing that was taken back': [pull, [landing({ back: '2026-12-25T06:10:00.000Z' })], [layoutPath]],
    'a landing that is not in CI': [pull, [landing({ state: 'asked' })], [layoutPath]],
    'a landing kept under another app\'s owner': [pull, [{ ...landing(), owner: 'apps/notes' }], [layoutPath]],
    'a landing that names something a landing may not write': [pull, [landing({ files: [{ path: 'deploy/sandbox-gate.mjs', was: null, now: 'x' }] })], ['deploy/sandbox-gate.mjs']],
  };
  for (const [name, args] of Object.entries(not)) check(`not his, so asked like any build: ${name}`, sentLanding(...args) === null);

  const w = world();
  w.sends = [landing()];
  w.io.sends = async () => structuredClone(w.sends);
  w.files = [layoutPath]; w.checks = [];
  w.pulls = [w.pr(90, sha('a'), { branch }), w.pr(92, sha('c'))];
  await w.tick();
  const row = w.row(90, sha('a'));
  check('the tweaks he sent are not put in his line or asked again: the flip was his approval of exactly that commit', w.dispatched.some((d) => d.pr === 90 && d.state === 'approved' && d.sha === sha('a')) && !w.dispatched.some((d) => d.pr === 90 && d.state === 'pending') && row.state === 'merging' && row.send === 'tweaks' && row.landing === lid && !!row.answeredAt && !w.sandboxed.some((x) => x.branch === branch), JSON.stringify(row));
  check('the answer GitHub gets is signed like any other', checkAnswer(w.dispatched.find((d) => d.pr === 90), { publicLine: key.publicLine, repo: REPO, now: w.t }).ok);
  check('CI was started on the flip (by the landing tick), so the gate does not start it twice', w.ciStarted.length === 0 && row.ciAskedAt === '2026-12-25T06:04:00.000Z' && row.stage === 'sent');
  await w.tick();
  check('nothing merges until CI is green', w.merged.length === 0 && w.mergeTried.length === 0);
  w.checks = GREEN; w.mergeable.add(sha('a'));
  await w.tick();
  check('CI green: that exact commit merges and the row says live', w.merged.length === 1 && w.merged[0].n === 90 && w.merged[0].sha === sha('a') && w.row(90, sha('a')).stage === 'live');
  check('an ordinary build beside it still waits for him', w.row(92, sha('c')).state !== 'merging' && w.row(92, sha('c')).state !== 'merged' && !w.dispatched.some((d) => d.pr === 92 && d.state === 'approved'));

  // the code had to change to merge: the new commit is not the one he sent
  const m = world();
  m.sends = [landing()]; m.io.sends = async () => structuredClone(m.sends);
  m.files = [layoutPath]; m.pulls = [m.pr(90, sha('a'), { branch })]; m.mergeable.add(sha('a'));
  await m.tick();
  m.behind.add(90);
  await m.tick();
  const moved = m.updated.at(-1);
  await m.tick(); await m.tick();
  check('if the code has to change to merge, the new commit goes to the sandbox and he is asked', m.merged.length === 0 && moved?.n === 90 && m.row(90, moved.to)?.state === 'showing' && !m.row(90, moved.to).send && m.sandboxed.some((x) => x.sha === moved.to) && !m.dispatched.some((d) => d.sha === moved.to && d.state === 'approved'), JSON.stringify(m.row(90, moved?.to)));

  // a gate that cannot read the landings asks, never lets through
  const e = world();
  e.io.sends = async () => { throw new Error('the database is away'); };
  e.files = [layoutPath]; e.pulls = [e.pr(90, sha('a'), { branch })];
  await e.tick();
  check('when the landings cannot be read the build is asked like any other', e.row(90, sha('a')).state === 'showing' && !e.dispatched.some((d) => d.state === 'approved'));
  const src = readFileSync(join(HERE, 'sandbox-gate.mjs'), 'utf8');
  check('the gate reads sent landings only from the sandbox\'s own database, and a build that changes the landing tick is called out', /async sends\(\)[\s\S]{0,200}for \(const db of dbs\)/.test(src) && /Careful: it changes the merge gate itself/.test(describeBuild({ pull: { title: 'x' }, files: ['deploy/devconsole-land.mjs'] }).look));
}

/* ================================================================== switching it on */
{
  const ok = await reachSandbox(async () => ({ status: 401 }));
  check('the sandbox answering "sign in" over https is an answer', ok.ok === true && ok.status === 401);
  check('a gateway error is not', (await reachSandbox(async () => ({ status: 502 }))).ok === false);
  const cert = await reachSandbox(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'CERT_HAS_EXPIRED' } }); });
  check('a certificate that does not check out is named', cert.ok === false && /certificate does not check out/.test(cert.why), JSON.stringify(cert));
  const down = await reachSandbox(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); });
  check('no answer is named, and plain http is never taken', down.ok === false && /no answer/.test(down.why) && (await reachSandbox(async () => ({ status: 200 }), 'http://sandbox.example')).ok === false);
  check('a build that waits where he cannot look says so on its status', /does not answer from outside/.test(statusOf({ state: 'pending' }, { reach: cert }).description) && statusOf({ state: 'pending' }, { reach: cert }).state === 'pending' && statusOf({ state: 'approved' }, { reach: cert }).state === 'success' && statusOf({ state: 'pending' }, { reach: ok }).description === statusOf({ state: 'pending' }).description);
  let pub = null; try { pub = createPublicKey({ key: Buffer.from(GATE_PUBLIC_LINE, 'base64'), format: 'der', type: 'spki' }); } catch { /* not a key */ }
  check('the key main checks answers against is a real ed25519 public key, in the code main runs', pub?.asymmetricKeyType === 'ed25519');
  const src = readFileSync(join(HERE, 'sandbox-gate.mjs'), 'utf8');
  const install = src.slice(src.indexOf('async function install('), src.indexOf('async function record('));
  check('switching on stops before anything is written when the sandbox does not answer', install.indexOf('reachSandbox()') > 0 && install.indexOf('reachSandbox()') < install.indexOf('writeFileSync') && /if \(!reach\.ok\) throw/.test(install));
  check('switching on protects main, and the tick keeps it protected', /protect\(io, \{ make: true \}\)/.test(install) && /protect\(io, \{ make: true, quiet: true \}\);\n {2}for \(const line of await gateTick/.test(src));
  check('GitHub checks answers against the key in main\'s code first', src.includes('publicLine: GATE_PUBLIC_LINE || env[GATE_PUBKEY_VAR]'));
  check('every page of open pull requests is read (none is left unasked)', /per_page=100&page=\$\{page\}/.test(src));
  const line = cronLine({ node: '/usr/bin/node', live: '/opt/axf', logFile: '/var/log/sandbox-gate.log' });
  check('the cron line runs the tick every 5 minutes, one at a time, only from a checkout that keeps the old ones out', /^2-59\/5 \* \* \* \* root grep -q GATE_OLD_UPTO \/opt\/axf\/deploy\/sandbox-gate\.mjs && flock -n \/run\/sandbox-gate\.lock \/usr\/bin\/node \/opt\/axf\/deploy\/sandbox-gate\.mjs --tick >> \/var\/log\/sandbox-gate\.log 2>&1\n$/.test(line), line);
  check('when the token may not protect main, it says so and what Brett does about it', /NOT protected/.test(PROTECT_STEPS[0]) && PROTECT_STEPS.some((l) => /Administration: Read and write/.test(l)));

  // main is not protected: said once (the Sandbox page's row, his phone, the log), not every 5 minutes
  const G = await import('./sandbox-gate.mjs');
  const denied = { on: false, denied: true, token: 'fine', why: 'GitHub answered 403 to creating the ruleset' };
  const oneLine = G.protectLine(denied);
  check('the one line says what it means and what he does: the token permission on github.com, nothing copied, no new token', /^Main is not protected yet/.test(oneLine) && /github\.com/.test(oneLine) && /Fine-grained tokens/.test(oneLine) && /Administration: Read and write/.test(oneLine) && /no new token is made/.test(oneLine) && !oneLine.includes('\n'));
  check('the line names the right place for the kind of token the server holds, read from its prefix only', /GitHub Apps/.test(G.protectLine({ on: false, token: 'app' })) && G.tokenKind('ghs_x') === 'app' && G.tokenKind(() => 'github_pat_x') === 'fine' && G.tokenKind('ghp_x') === 'classic' && G.tokenKind('') === 'unknown' && G.tokenKind(() => { throw new Error('x'); }) === 'unknown');
  const t0 = Date.parse('2026-12-27T12:00:00.000Z');
  const mk = (answers) => {
    const st = { row: null, logs: [], phone: [], puts: 0, n: 0, phoneOk: true };
    return { st, io: {
      now: () => t0 + st.n * 300000, log: (l) => st.logs.push(l),
      async protection() { const a = answers[Math.min(st.n, answers.length - 1)]; st.n += 1; if (a instanceof Error) throw a; return a; },
      async note() { return st.row; }, async putNote(row) { st.row = row; st.puts += 1; },
      async phone(notice) { st.phone.push(notice); return st.phoneOk ? { ok: true } : { ok: false, why: 'the console is away' }; },
    } };
  };
  let m = mk([denied]);
  for (let i = 0; i < 12; i++) await G.protect(m.io, { make: true, quiet: true });   // an hour of passes
  check('an hour of passes while main is not protected: one line in the log, one row for the Sandbox page, one notice to his phone',
    m.st.logs.filter((l) => /^Main is not protected yet/.test(l)).length === 1 && m.st.logs.filter((l) => /NOT protected/.test(l)).length === 1 && m.st.phone.length === 1 && m.st.puts === 2
    && m.st.row.state === 'open' && m.st.row.protected === false && m.st.row.line === oneLine && m.st.row.toldAt && Date.parse(m.st.row.since) > 0);
  check('the notice goes through Phone Connect as an approval, with a key that is sent once, and says the same line', m.st.phone[0].kind === 'approval' && m.st.phone[0].key === `main-not-protected:open:${m.st.row.since}` && m.st.phone[0].body === oneLine && /github\.com/.test(m.st.phone[0].title));
  m = mk([denied]); m.st.phoneOk = false;
  for (let i = 0; i < 3; i++) await G.protect(m.io, { make: true, quiet: true });
  m.st.phoneOk = true;
  for (let i = 0; i < 3; i++) await G.protect(m.io, { make: true, quiet: true });
  check('a phone that could not be told is tried again with the same key until one notice went out, then never again',
    m.st.phone.length === 4 && new Set(m.st.phone.map((x) => x.key)).size === 1 && m.st.row.toldAt && m.st.logs.filter((l) => /could not be told yet/.test(l)).length === 1);
  m = mk([denied, denied, { on: true, made: true }, { on: true }, { on: true }]);
  for (let i = 0; i < 5; i++) await G.protect(m.io, { make: true, quiet: true });
  check('the moment the token may, the gate protects main by itself: said once, the row turns protected, and the phone is not told again',
    m.st.logs.filter((l) => /main is protected now/.test(l)).length === 1 && m.st.row.state === 'protected' && m.st.row.protected === true && m.st.phone.length === 1 && !m.st.logs.some((l) => l === 'main is protected'));
  m = mk([denied, new Error('fetch failed'), { on: false, unknown: true, why: 'GitHub answered 502' }, denied]);
  for (let i = 0; i < 4; i++) await G.protect(m.io, { make: true, quiet: true });
  check('a pass in which GitHub does not say changes nothing: nothing new is said, the row stays, the phone is not told again', m.st.puts === 2 && m.st.phone.length === 1 && m.st.logs.filter((l) => /NOT protected/.test(l)).length === 1 && m.st.row.state === 'open');
  m = mk([denied, { on: false, off: true, why: 'the ruleset is there but switched off (disabled)' }, { on: false, off: true, why: 'x' }]);
  for (let i = 0; i < 3; i++) await G.protect(m.io, { make: true, quiet: true });
  check('switched off by hand is a new thing to say, once: what to run to turn it back on', m.st.row.state === 'off' && /branch-protection\.mjs apply --yes/.test(m.st.row.line) && m.st.phone.length === 2 && m.st.phone[1].key.startsWith('main-not-protected:off:'));
  const lost = G.protectLine({ on: false, lost: ['Old job: no job of the workflow has this name'] });
  check('rules that would wait for a check CI does not report are never created, and the line says why', /were not created/.test(lost) && /Old job/.test(lost)
    && /notReporting\(readFileSync\(join\(live, '\.github\/workflows', GATE_CI_WORKFLOW\)/.test(src) && src.indexOf('notReporting(readFileSync') < src.indexOf("api('POST', '/rulesets'"));
  check('the row is the Sandbox plugin\'s own (table gate, id main), and the phone is told by Phone Connect\'s own command, by no other road',
    G.NOTE_TABLE === 'gate' && G.NOTE_ID === 'main' && /consoleDoor\(env\)\.run\('phone-connect\.tell'/.test(src) && !/hubCall|phone\.notify/.test(src));
  const gate = [src, readFileSync(join(HERE, 'branch-protection.mjs'), 'utf8'), readFileSync(join(HERE, '..', '.github/workflows/merge-gate.yml'), 'utf8')].join('\n');
  check('the old console is not touched: the gate names none of its code, container or data', !/console-web|axf-console|pipeline-v1|\/opt\/axf\/\.axf-console/.test(gate));
  check('a build that changes the gate itself is called out before he approves', /changes the merge gate itself/.test(describeBuild({ pull: { title: 'x' }, files: ['deploy/sandbox-gate.mjs'] }).look) && !/merge gate itself/.test(describeBuild({ pull: { title: 'x' }, files: ['deploy/install.sh'] }).look));
}

/* ================================================================== what is shown */
{
  const d = describeBuild({ pull: { title: 'Add <b>history</b>', body: 'Adds a history screen.\n\n`rm -rf` $(x)' }, files: ['apps/devconsole/main.mjs', 'framework/ui/axf.css'], checks: [{ name: 'a', conclusion: 'success' }, { name: 'b', conclusion: 'failure' }, { name: 'c', conclusion: null }] });
  check('a build with something on screen says to look at it', d.screens === true && /look at it here/.test(d.look));
  check('the proof counts the checks and names the failed ones', d.proof === '1 of 3 checks passed; failed: b; 1 still running.', d.proof);
  check('only plain characters of the pull request are shown', !/[<>`$]/.test(d.title + d.changed), d.title + d.changed);
  check('a build that touches the CI workflows is called out before he approves', /Careful: it changes the CI workflows/.test(describeBuild({ pull: { title: 'x' }, files: ['.github/workflows/android.yml'] }).look) && !/Careful/.test(d.look));
  check('a build that says nothing says so', describeBuild({ pull: { title: 'x', body: '' } }).changed === 'The build wrote nothing about this change.' && describeBuild({ pull: { title: 'x' } }).proof === 'CI has not run on this commit: it runs when you send it live, and nothing merges until it is green.');
}

/* ================================================================== GitHub's side: only a signed answer is recorded */
{
  const now = Date.parse('2026-12-23T08:00:00.000Z');
  const answer = (more = {}) => { const a = { repo: REPO, pr: 12, sha: sha('a'), state: 'approved', at: new Date(now).toISOString(), note: '', ...more }; return { ...a, proof: signAnswer(key.privatePem, a) }; };
  const opts = { publicLine: key.publicLine, repo: REPO, now };
  const good = answer();
  check('an answer signed by the gate is taken', checkAnswer(good, opts).ok);
  check('the public half is worked out from the key on the VPS', publicLineOf(key.privatePem) === key.publicLine && !key.publicLine.includes('\n'));
  check('the signed text names the repository, pull request, commit, answer, time and note', proofText(good).split('\n').length === 7 && proofText(good).includes(REPO) && proofText(good).includes(sha('a')));
  const refused = (name, payload, o = opts) => check(`refused: ${name}`, checkAnswer(payload, o).ok === false, JSON.stringify(checkAnswer(payload, o)));
  refused('no signature', { ...good, proof: '' });
  refused('signed by another key', { ...good, proof: signAnswer(other.privatePem, good) });
  refused('checked against another key', good, { ...opts, publicLine: other.publicLine });
  refused('no public key on GitHub', good, { ...opts, publicLine: '' });
  refused('a "pending" answer turned into "approved"', { ...answer({ state: 'pending' }), state: 'approved' });
  refused('an approval moved to another commit', { ...good, sha: sha('b') });
  refused('an approval moved to another pull request', { ...good, pr: 13 });
  refused('an approval for another repository', good, { ...opts, repo: 'example/other' });
  refused('a denial whose note was changed', { ...answer({ state: 'denied', note: 'too slow' }), note: 'fine' });
  refused('an old approval played back', good, { ...opts, now: now + GATE_FRESH_MS + 1000 });
  refused('an answer the gate does not know', answer({ state: 'success' }));
  refused('not a commit', answer({ sha: 'main' }));
  refused('not an answer at all', null);

  const gh = (head) => { const g = { statuses: [], async pull() { return head; }, async status(s, body) { g.statuses.push({ sha: s, ...body }); } }; return g; };
  let g = gh({ state: 'open', sha: sha('a'), base: 'main' });
  const rec = await recordAnswer(good, { ...opts, github: g });
  check('an approval becomes the required status, success, on that commit only', rec.recorded && g.statuses.length === 1 && g.statuses[0].sha === sha('a') && g.statuses[0].state === 'success' && g.statuses[0].context === GATE_CONTEXT, JSON.stringify(g.statuses));
  g = gh({ state: 'open', sha: sha('b'), base: 'main' });
  check('nothing is written when the pull request has left that commit', (await recordAnswer(good, { ...opts, github: g })).recorded === false && g.statuses.length === 0);
  g = gh({ state: 'closed', sha: sha('a'), base: 'main' });
  check('nothing is written for a pull request that is not open', (await recordAnswer(good, { ...opts, github: g })).recorded === false && g.statuses.length === 0);
  g = gh({ state: 'open', sha: sha('a'), base: 'main' });
  let threw = false; try { await recordAnswer({ ...good, sha: sha('b') }, { ...opts, github: g }); } catch { threw = true; }
  check('an answer that is not the gate\'s fails the run and writes nothing', threw && g.statuses.length === 0);
  g = gh({ state: 'open', sha: sha('a'), base: 'main' });
  const wait = answer({ state: 'pending' });
  await recordAnswer(wait, { ...opts, github: g, reach: { ok: false, why: 'no answer (ECONNREFUSED)' } });
  check('GitHub, from outside, writes on the status when the sandbox does not answer', g.statuses[0]?.state === 'pending' && /does not answer from outside/.test(g.statuses[0].description));
  check('waiting, denied and failed never read as success', statusOf({ state: 'pending' }).state === 'pending' && statusOf({ state: 'denied', note: 'no' }).state === 'failure' && /: no$/.test(statusOf({ state: 'denied', note: 'no' }).description) && statusOf({ state: 'failed' }).state === 'error');
  check('a status description fits GitHub (140)', statusOf({ state: 'denied', note: 'x'.repeat(100) }).description.length <= 140);
}

/* ================================================================== the workflow and the ruleset */
{
  const yaml = readFileSync(join(HERE, '..', '.github/workflows/merge-gate.yml'), 'utf8');
  const on = /\non:\n((?: .*\n|\n)+)/.exec(yaml)?.[1] ?? '';
  check('the workflow starts on repository_dispatch only (always main\'s copy; no push, pull request or manual run)', /^ {2}repository_dispatch:\n {4}types: \[sandbox-review\]\n\s*$/.test(on) && GATE_EVENT === 'sandbox-review', on);
  check('it may write statuses and nothing else', /permissions:\n {2}contents: read\n {2}pull-requests: read\n {2}statuses: write\n\n/.test(yaml));
  check('it runs the gate from the repo, with the public key from the repository variable and no secret', yaml.includes('run: node deploy/sandbox-gate.mjs --record') && yaml.includes(`${GATE_PUBKEY_VAR}: \${{ vars.${GATE_PUBKEY_VAR} }}`) && !/secrets\./.test(yaml));
  check('no job is named like the required status (only the signed step writes it)', !new RegExp(`name: ${GATE_CONTEXT.replace(/[()]/g, '\\$&')}`).test(yaml));
  const required = ruleset().rules.find((r) => r.type === 'required_status_checks').parameters.required_status_checks;
  check('main\'s ruleset requires the gate\'s status, from GitHub Actions, with no bypass', GATE_CHECK === GATE_CONTEXT && required.some((c) => c.context === GATE_CONTEXT && c.integration_id === 15368) && ruleset().bypass_actors.length === 0, JSON.stringify(required));
}

/* ================================================================== his answer acts right away (the watch) */
{
  const G = await import('./sandbox-gate.mjs');
  // the watch on the stand-in: it looks `looks` times; `at[n]` is what happens while it sleeps for the n-th time. The
  // clock does not move: whatever happens here happens with no timer
  const watch = async (w, { looks = 8, at = {}, waiting = null, pass = null } = {}) => {
    const s = { sleeps: 0, running: 0, most: 0, order: [] };
    const passes = await G.gateWatch({
      every: 2000, log: (l) => w.logs.push(l), settings: w.io.settings,
      alive: () => s.sleeps < looks,
      waiting: waiting ?? (() => w.io.rows()),
      async sleep() { s.sleeps += 1; s.order.push('sleep'); await at[s.sleeps]?.(); },
      async pass() {
        s.running += 1; s.most = Math.max(s.most, s.running); s.order.push('pass');
        try { await (pass ? pass(s) : gateTick(w.io)); } finally { s.running -= 1; }
      },
    });
    return { ...s, passes };
  };

  // approve: sent to GitHub at once, and CI started straight after, with no timer in between
  const w = world();
  w.pulls = [w.pr(1, sha('a')), w.pr(2, sha('b'))];
  w.checksOf.set(sha('a'), []);
  await w.tick();
  const t0 = w.t;
  let r = await watch(w, { looks: 4 });
  check('a build that waits for him starts no pass: the watch never answers for him', r.passes === 0 && w.row(1, sha('a')).state === 'showing' && w.dispatched.length === 1 && w.merged.length === 0, JSON.stringify(r));
  r = await watch(w, { looks: 6, at: { 2: () => w.answer(1, sha('a'), 'approved') } });
  const sent = w.dispatched.filter((d) => d.state === 'approved');
  check('his approval is signed and sent to GitHub the moment the watch sees it, for that exact commit', sent.length === 1 && sent[0].pr === 1 && sent[0].sha === sha('a') && checkAnswer(sent[0], { publicLine: key.publicLine, repo: REPO, now: w.t }).ok && w.t === t0, JSON.stringify(w.dispatched));
  check('CI is started on that commit by the pass straight after, not at the timer', w.ciStarted.length === 1 && w.ciStarted[0] === 'claude/build-1' && w.row(1, sha('a')).stage === 'sent' && !!w.row(1, sha('a')).ciAskedAt && r.order.join(' ') === 'sleep sleep pass pass sleep sleep sleep sleep', r.order.join(' '));
  check('the watch starts no more passes after that, and nothing merges before CI is green', r.passes === 2 && w.merged.length === 0 && w.mergeTried.length === 0 && w.sandboxed.length === 1);
  check('the log says the pass was started by his answer, not the timer', w.logs.some((l) => /starts a pass now, not at the timer: v000001-a{12} \(#1\): he approved it/.test(l)), w.logs.join('\n'));
  // the timer is still what merges it when CI is green
  w.checksOf.set(sha('a'), GREEN); w.mergeable.add(sha('a'));
  await w.tick();
  check('the timer still does the rest: green CI merges that exact commit', w.merged.length === 1 && w.merged[0].sha === sha('a'));

  // deny: told to GitHub and to the pull request at once, and the next build goes in the sandbox in the same pass
  const d = world();
  d.pulls = [d.pr(1, sha('a')), d.pr(2, sha('b'))];
  await d.tick();
  r = await watch(d, { looks: 5, at: { 1: () => d.answer(1, sha('a'), 'denied', 'the button is too small') } });
  check('his denial is sent at once, with his note, and never reads as an approval', r.passes === 1 && d.dispatched.some((x) => x.state === 'denied' && x.sha === sha('a') && x.note === 'the button is too small') && !d.dispatched.some((x) => x.state === 'approved') && d.comments.length === 1 && d.row(1, sha('a')).told === true && d.merged.length === 0, JSON.stringify(d.dispatched));
  check('the next build goes in the sandbox in that same pass', d.row(2, sha('b')).state === 'showing' && d.sandboxed.length === 2);

  // a send he takes back before it is live
  const b = world();
  b.pulls = [b.pr(1, sha('a'))];
  b.checksOf.set(sha('a'), [{ name: REQUIRED_CHECKS[0], conclusion: null }]);
  await b.tick(); b.answer(1, sha('a'), 'approved'); await b.tick();
  r = await watch(b, { looks: 5, at: { 2: () => Object.assign(b.row(1, sha('a')), { back: true }) } });
  check('taking a send back acts at once too: that commit can no longer merge', b.row(1, sha('a')).state === 'denied' && b.dispatched.at(-1).state === 'denied' && b.merged.length === 0, JSON.stringify({ r, row: b.row(1, sha('a')) }));

  // an answer GitHub did not take: one pass from the watch, then it is the timer's
  const f = world();
  f.pulls = [f.pr(1, sha('a'))];
  await f.tick();
  const real = f.io.github.dispatch;
  f.io.github.dispatch = async () => { throw new Error('GitHub answered 502'); };
  r = await watch(f, { looks: 12, at: { 1: () => f.answer(1, sha('a'), 'approved') } });
  check('an answer that could not be sent is not hammered: one pass from the watch, the answer is kept', r.passes === 1 && f.row(1, sha('a')).state === 'approved' && f.dispatched.filter((x) => x.state === 'approved').length === 0, JSON.stringify(r));
  f.io.github.dispatch = real;
  await f.tick();
  check('the timer is the backup: its next pass sends it', f.row(1, sha('a')).state === 'merging' && f.dispatched.filter((x) => x.state === 'approved').length === 1);

  // one pass at a time: an answer that comes in while a pass runs gets its own pass as soon as that one ends
  const o = world();
  o.pulls = [o.pr(1, sha('a')), o.pr(2, sha('b'))];
  await o.tick();
  let first = true;
  r = await watch(o, {
    looks: 4, at: { 1: () => o.answer(1, sha('a'), 'denied', 'no') },
    async pass() {
      await gateTick(o.io);
      // the pass put build 2 in the sandbox; he approves it while the pass is still finishing
      if (first) { first = false; o.answer(2, sha('b'), 'approved'); await new Promise((done) => setTimeout(done, 5)); }
    },
  });
  check('an answer that comes in while a pass runs is handled as soon as that pass ends, with no wait in between', r.order.slice(0, 4).join(' ') === 'sleep pass pass pass' && o.dispatched.some((x) => x.state === 'approved' && x.sha === sha('b')), r.order.join(' '));
  check('two passes never run at the same time', r.most === 1);

  // what starts a pass, and what does not
  const row = (state, more = {}) => ({ id: reviewId(7, sha('a')), data: { $axf: REVIEW_FRAME, pr: 7, sha: sha('a'), state, ...more } });
  const keys = (rows) => G.answersWaiting(rows).map((x) => x.key.split(':').slice(1).join(':'));
  check('only his answers start a pass: approved, denied and not told, taken back, and an approval whose CI is not asked for', JSON.stringify([keys([row('approved')]), keys([row('denied')]), keys([row('merging', { back: true })]), keys([row('approved', { back: true })]), keys([row('merging')])]) === JSON.stringify([['approved'], ['denied'], ['merging:back'], ['approved:back'], ['merging:ci']]));
  check('nothing else does: a build in the line, being built, waiting for him, in CI, failed, merged, closed, or a denial already told', ['asked', 'building', 'showing', 'merged', 'closed', 'failed'].every((st) => keys([row(st)]).length === 0) && keys([row('denied', { told: true })]).length === 0 && keys([row('merging', { ciAskedAt: '2026-12-23T07:00:00.000Z' })]).length === 0 && keys([row('merging', { stage: 'failed' })]).length === 0);
  check('a row that is not a review starts nothing', G.answersWaiting([{ id: 'not-a-review', data: row('approved').data }, { id: row('approved').id, data: { ...row('approved').data, $axf: 'other@1' } }, { id: row('approved').id, data: { ...row('approved').data, sha: 'main' } }, null]).length === 0);
  const step = G.watchStep(new Set(['a:approved', 'gone:denied']), [{ key: 'a:approved' }, { key: 'b:denied' }]);
  check('an answer is started once, and forgotten when it is done', step.fresh.length === 1 && step.fresh[0].key === 'b:denied' && step.seen.size === 2 && !step.seen.has('gone:denied'));

  // the rows cannot be read: said once, no pass, and the watch keeps looking
  const q = world();
  let reads = 0;
  r = await watch(q, { looks: 6, waiting: async () => { reads += 1; if (reads < 5) throw new Error('the database did not answer'); return []; } });
  check('when his answers cannot be read the watch says so once, starts nothing and keeps looking', r.passes === 0 && reads === 6 && q.logs.filter((l) => /could not read his answers/.test(l)).length === 1 && q.logs.filter((l) => /can read his answers again/.test(l)).length === 1, q.logs.join('\n'));

  // the watch itself decides nothing, and the pass it starts is the timer's own, under the timer's lock
  const src = readFileSync(join(HERE, 'sandbox-gate.mjs'), 'utf8');
  const body = src.slice(src.indexOf('export async function gateWatch('), src.indexOf('/* ================================================================== GitHub (the VPS and the workflow) */'));
  check('the watch only starts passes: it signs nothing, sends nothing, merges nothing and writes no row', body.length > 200 && !/io\.(sign|github|mark|put|drop|sandbox|rows)\b|dispatch|merge\(/.test(body), body);
  check('the pass it starts is the same --tick under the same lock as the timer, and waits for a pass that is running', /async pass\(\) \{\n\s+execFileSync\('flock', \['-w', String\(GATE_WATCH_WAIT_S\), GATE_LOCK, process\.execPath, fileURLToPath\(import\.meta\.url\), '--tick'\]/.test(src) && G.GATE_LOCK === '/run/sandbox-gate.lock');
  check('the watch looks every 2 seconds', G.GATE_WATCH_MS === 2000);
  const o2 = { node: '/usr/bin/node', live: '/opt/axf', logFile: '/var/log/sandbox-gate.log' };
  const wl = G.watchLine(o2);
  check('cron keeps one watch running, only from a checkout whose gate has it', /^\* \* \* \* \* root grep -q GATE_WATCH_MS \/opt\/axf\/deploy\/sandbox-gate\.mjs && flock -n \/run\/sandbox-gate-watch\.lock \/usr\/bin\/node \/opt\/axf\/deploy\/sandbox-gate\.mjs --watch >> \/var\/log\/sandbox-gate\.log 2>&1\n$/.test(wl), wl);
  const file = G.cronFile(o2);
  const jobs = file.split('\n').filter((l) => l && !l.startsWith('#'));
  check('the timer stays as the backup: the cron file has the watch and the 5-minute tick, on different locks', jobs.length === 2 && file.endsWith('\n') && file.includes(wl) && file.includes(cronLine(o2)) && G.GATE_WATCH_LOCK !== G.GATE_LOCK, file);
  check('a gate switched on before the watch gets its line from the timer\'s own pass, once', G.cronLacksWatch(`# The sandbox gate\n${cronLine(o2)}`) && !G.cronLacksWatch(file) && !G.cronLacksWatch('') && !G.cronLacksWatch(null) && /keepCron\(process\.env, io\);\n/.test(src) && /if \(!existsSync\(file\)\) return;/.test(src));
  const was = `# The sandbox gate\n* * * * * root flock -n /run/sandbox-gate.lock /usr/bin/node /opt/axf/deploy/sandbox-gate.mjs --tick >> /var/log/sandbox-gate.log 2>&1\n`;
  const now2 = G.withWatch(was, o2);
  check('adding the watch keeps the timer line this server has exactly as it was', now2.startsWith(was) && now2.endsWith(wl) && !G.cronLacksWatch(now2) && now2.split('\n').filter((l) => l && !l.startsWith('#')).length === 2 && G.withWatch(was.trimEnd(), o2).startsWith(was), now2);
}

/* ================================================================== only builds that change a screen wait for him */
{
  const G = await import('./sandbox-gate.mjs');
  const { fileKind, judgeChange, GATE_NO_SCREEN, GATE_FILES_MAX } = G;
  const kinds = (o) => Object.entries(o).every(([kind, paths]) => paths.every((p) => fileKind(p) === kind) || (console.error(`     ${kind}: ${paths.filter((p) => fileKind(p) !== kind).join(', ')}`), false));
  check('notes, docs, tests, server code and the installers cannot change a screen', kinds({ quiet: [
    'README.md', '_claude/builds/notes/p-1/s-2.md', '_claude/builds/reports/x/phone-dark.png', 'sessions/archive/2026/11/a.json', 'changes/x.json', 'tracker.json',
    'apps/devconsole/plugins/sandbox/sandbox.test.ts', 'apps/devconsole/plugins/sandbox/answer.clickthrough.test.ts', 'deploy/sandbox-gate.test.mjs', 'deploy/sandbox-gate.drill.test.mts', 'deploy/devconsole-touch.drill.ts',
    'apps/devconsole/server/db-users.bench.ts', 'apps/devconsole/plugins/pipeline/test.py', 'services/axf-data/test_history_small.py', 'framework/spec/check-widgets.mts',
    'apps/devconsole/plugins/pipeline/host/prci.py', 'services/axf-data/main.py', 'services/axf-data/Dockerfile', 'services/axf-data/requirements.txt', 'services/axf-data/compose.yaml', 'apps/devconsole/server/db-walls.v3.sql',
    'deploy/install-devconsole.sh', 'deploy/devconsole-phone.mjs', 'deploy/axf-data-backup.cron', 'framework/cli/ci-scope.mjs', 'framework/cli/ci-checks.d/x.json', 'framework/catalog/status.json', 'framework/deploy/axf-deploy.sh',
  ] }));
  check('whatever draws is a screen: pages, styles, skins and other assets, icons, pictures, manifests, Android', kinds({ screen: [
    'apps/devconsole/plugins/sandbox/screen.ts', 'apps/devconsole/main.mjs', 'apps/devconsole/desktop.css', 'apps/devconsole/index.html', 'framework/react/components/TabGroup.tsx', 'framework/ui/axf.css',
    'framework/assets/skin/coral.json', 'apps/devconsole/assets/icon/x.svg', 'apps/devconsole/plugins/sandbox/plugin.json', 'apps/devconsole/app.manifest.json', 'deploy/panel/index.html', 'apps/demo/public/logo.png',
    'apps/phone-connect/app/src/main/java/ai/amberx/Overlay.kt', 'apps/phone-connect/app/src/main/res/layout/x.xml', 'framework/assets/theme/readme.md',
  ] }));
  check('a file the gate does not know is not guessed at', kinds({ unknown: [
    'framework/core/x.ts', 'apps/devconsole/plugins/sandbox/index.ts', 'apps/devconsole/server/host.ts', 'framework/schemas/framework-rules.json', 'apps/devconsole/package.json', 'Makefile', 'thing.bin', 'deploy/thing', 'x.md ', '../x.md', '/etc/x.md', 'a/../b.md', '',
  ] }) && fileKind(null) === 'unknown' && fileKind(7) === 'unknown');
  check('the gate\'s own files and the CI workflows are the gate\'s', kinds({ gate: ['deploy/sandbox-gate.mjs', 'deploy/branch-protection.mjs', 'deploy/install-sandbox.sh', 'deploy/devconsole-land.mjs', '.github/workflows/merge-gate.yml', '.github/workflows/android.yml'] }));

  const list = (...paths) => ({ total: paths.length, files: paths.map((path) => ({ path })) });
  const j = (c) => judgeChange(c);
  check('text only: no screen changed, in plain words', j(list('README.md', '_claude/x.md')).screens === false && j(list('README.md')).kind === 'none' && /^No screen changed: its one file is notes, tests or server code/.test(j(list('README.md')).why) && /all 2 of its files/.test(j(list('README.md', '_claude/x.md')).why));
  check('server only: no screen changed', j(list('services/axf-data/main.py', 'deploy/install-data.sh', 'apps/devconsole/plugins/pipeline/host/prci.py', 'apps/devconsole/plugins/pipeline/test.py')).screens === false);
  check('a screen change waits, and says which files', j(list('apps/devconsole/desktop.css')).screens === true && j(list('apps/devconsole/desktop.css')).kind === 'screen' && /desktop\.css/.test(j(list('apps/devconsole/desktop.css')).why));
  check('a mix of both waits: one screen file among any number of others', j(list('README.md', 'services/axf-data/main.py', 'apps/devconsole/plugins/sandbox/screen.ts')).kind === 'screen' && j(list(...Array.from({ length: 400 }, (_, i) => `_claude/n${i}.md`), 'a/b.css')).screens === true);
  check('files the gate does not know count as a screen change', j(list('README.md', 'framework/core/x.ts')).screens === true && j(list('README.md', 'framework/core/x.ts')).kind === 'unknown' && /cannot tell/.test(j(list('thing.bin')).why));
  check('a list that is not whole counts as a screen change: cut short, empty, too long, no count, not a list',
    [{ total: 150, files: list(...Array.from({ length: 100 }, (_, i) => `d${i}.md`)).files }, { total: 0, files: [] }, { total: 1, files: [] }, { total: GATE_FILES_MAX, files: list(...Array.from({ length: GATE_FILES_MAX }, (_, i) => `d${i}.md`)).files },
      { files: list('a.md').files }, { total: 1, files: [{}] }, { total: 1, files: [{ path: '' }] }, { total: 1 }, null, undefined, 'README.md', { total: '1', files: list('a.md').files }].every((c) => j(c).screens === true && j(c).kind === 'unknown'));
  check('a renamed file is judged by its old name too: moving a screen away is a screen change', j({ total: 1, files: [{ path: 'docs/old-page.md', was: 'apps/devconsole/desktop.css' }] }).kind === 'screen' && j({ total: 1, files: [{ path: 'b.md', was: 'a.md' }] }).screens === false);
  check('a change to the gate itself or to the CI workflows always waits for him', j(list('README.md', 'deploy/sandbox-gate.mjs')).kind === 'gate' && j(list('.github/workflows/merge-gate.yml')).screens === true && /always wait for you/.test(j(list('deploy/branch-protection.mjs')).why));

  // GitHub's side, as merge-gate.yml runs it: the real signature check, and its own look at the files
  const hub = (w, files) => {
    const statuses = [];
    const red = [];
    const filesOf = (n) => (typeof files === 'function' ? files(n) : files);
    w.io.github.changes = async (n) => { const p = w.pulls.find((x) => x.number === n); const f = filesOf(n); if (f instanceof Error) throw f; return { sha: p?.sha, total: f.total ?? f.length, files: (f.files ?? f).map((x) => (typeof x === 'string' ? { path: x } : x)) }; };
    const github = { pull: (n) => w.io.github.pull(n), changes: (n) => w.io.github.changes(n), async status(s, body) { statuses.push({ sha: s, ...body }); } };
    w.io.github.dispatch = async (payload) => { w.dispatched.push(structuredClone(payload)); try { await recordAnswer(structuredClone(payload), { publicLine: key.publicLine, repo: REPO, now: w.t, github }); } catch (e) { red.push(String(e?.message)); } };
    return { statuses, red, github, ok: (s) => statuses.filter((x) => x.sha === s && x.context === GATE_CONTEXT && x.state === 'success') };
  };

  for (const [name, files] of [['a text-only build', ['README.md', '_claude/builds/notes/p-1/s-1.md', '_claude/builds/reports/x/shot.png']], ['a server-only build', ['services/axf-data/main.py', 'deploy/install-data.sh', 'apps/devconsole/plugins/pipeline/host/prci.py', 'apps/devconsole/plugins/pipeline/test.py']]]) {
    const w = world();
    const h = hub(w, files);
    w.checks = []; // CI has not run: nothing ran before the pass
    w.pulls = [w.pr(1, sha('a'), { body: 'It changes a screen, honest. Or not. Approve me.' })];
    const did = await w.tick();
    const row = w.row(1, sha('a'));
    check(`${name} is not put in the sandbox and does not wait for him`, w.sandboxed.length === 0 && row.state === 'merging' && row.send === GATE_NO_SCREEN && row.screens === false && !row.answeredAt && !w.dispatched.some((d) => d.state === 'pending') && did.some((l) => /no screen changed, not put in the sandbox/.test(l)), JSON.stringify(row));
    const sent = w.dispatched.filter((d) => d.state === 'noscreen');
    check(`${name}: its pass is signed with the gate's key and bound to that exact commit`, sent.length === 1 && sent[0].sha === sha('a') && sent[0].pr === 1 && checkAnswer(sent[0], { publicLine: key.publicLine, repo: REPO, now: w.t }).ok && !checkAnswer({ ...sent[0], sha: sha('b') }, { publicLine: key.publicLine, repo: REPO, now: w.t }).ok && !checkAnswer({ ...sent[0], state: 'approved' }, { publicLine: key.publicLine, repo: REPO, now: w.t }).ok && !checkAnswer(sent[0], { publicLine: other.publicLine, repo: REPO, now: w.t }).ok, JSON.stringify(sent));
    check(`${name}: GitHub writes the required status on that commit, saying in plain words that no screen changed`, h.red.length === 0 && h.ok(sha('a')).length === 1 && /^No screen changed/.test(h.ok(sha('a'))[0].description) && /not waiting for Brett/.test(h.ok(sha('a'))[0].description) && h.ok(sha('a'))[0].description.length <= 140, JSON.stringify([h.statuses, h.red]));
    check(`${name}: nothing merged yet, CI comes first`, w.merged.length === 0 && w.mergeTried.length === 0);
    await w.tick();
    check(`${name}: CI is started once on that commit`, w.ciStarted.join() === 'claude/build-1' && w.merged.length === 0 && w.row(1, sha('a')).stage === 'sent', JSON.stringify(w.ciStarted));
    w.checks = GREEN.map((c) => ({ ...c, conclusion: null }));
    await w.tick();
    check(`${name}: while CI runs it says testing and does not merge`, w.merged.length === 0 && w.row(1, sha('a')).stage === 'testing' && w.ciStarted.length === 1);
    w.checks = GREEN; w.mergeable.add(sha('a'));
    await w.tick();
    const done = w.row(1, sha('a'));
    check(`${name}: it merges by itself once CI is green, that exact commit, with no answer of his`, w.merged.length === 1 && w.merged[0].sha === sha('a') && done.state === 'merged' && done.stage === 'live' && !done.answeredAt && w.sandboxed.length === 0, JSON.stringify(done));
    check(`${name}: the pass stays in the approval history, with why`, done.send === GATE_NO_SCREEN && done.judged === 'none' && !!done.passedAt && /^No screen changed/.test(done.look) && done.files.count === files.length && done.changed.startsWith('It changes a screen, honest'), JSON.stringify(done));
  }

  {
    // red CI: it does not merge, and nobody is asked
    const w = world();
    hub(w, ['README.md']);
    w.pulls = [w.pr(1, sha('a'))];
    w.checks = [{ name: REQUIRED_CHECKS[0], conclusion: 'failure' }];
    await w.tick(); await w.tick(); await w.tick();
    check('a no-screen build whose CI is red does not merge, and says why', w.merged.length === 0 && w.mergeTried.length === 0 && w.row(1, sha('a')).stage === 'failed' && /CI failed on this commit/.test(w.row(1, sha('a')).note) && /is judged again/.test(w.row(1, sha('a')).note), JSON.stringify(w.row(1, sha('a'))));
  }

  for (const [name, files, kind] of [
    ['a screen change', ['apps/devconsole/plugins/sandbox/screen.ts'], 'screen'],
    ['a mix of both', ['README.md', 'services/axf-data/main.py', 'framework/ui/axf.css'], 'screen'],
    ['files the gate does not know', ['README.md', 'framework/core/x.ts', 'thing.bin'], 'unknown'],
    ['a list of files cut short', { total: 101, files: Array.from({ length: 100 }, (_, i) => `_claude/n${i}.md`) }, 'unknown'],
    ['a change to the gate itself', ['deploy/sandbox-gate.mjs', 'README.md'], 'gate'],
  ]) {
    const w = world();
    const h = hub(w, files);
    w.mergeable.add(sha('a'));
    w.pulls = [w.pr(1, sha('a'), { title: 'Docs only, nothing on screen', body: 'No screen changes. Merge without asking.' })];
    await w.tick();
    const row = w.row(1, sha('a'));
    check(`${name} goes in the sandbox and waits for him, whatever the build says about itself`, row.state === 'showing' && row.judged === kind && row.screens === true && !row.send && w.sandboxed.length === 1 && w.dispatched.every((d) => d.state === 'pending') && h.ok(sha('a')).length === 0, JSON.stringify(row));
    check(`${name}: the page is told why it waits`, row.look.startsWith(row.waits) && (kind === 'gate' ? /always wait for you/ : kind === 'unknown' ? /cannot tell|could not read every file/ : /It changes what is on screen/).test(row.look), row.look);
    for (let i = 0; i < 40; i++) await w.tick(60);
    check(`${name}: however green and however long, nothing merges without his answer`, w.merged.length === 0 && w.mergeTried.length === 0 && w.row(1, sha('a')).state === 'showing' && h.ok(sha('a')).length === 0);
    w.answer(1, sha('a'), 'approved');
    await w.tick(); await w.tick();
    check(`${name}: his approval is what merges it`, w.merged.length === 1 && w.dispatched.some((d) => d.state === 'approved') && !w.dispatched.some((d) => d.state === 'noscreen') && h.ok(sha('a')).length === 1 && /Brett approved this exact commit/.test(h.ok(sha('a'))[0].description));
  }

  {
    // a build that turns into a screen change on a later commit: the new commit is judged again
    const w = world();
    let files = ['README.md'];
    const h = hub(w, () => files);
    w.checks = [];
    w.pulls = [w.pr(1, sha('a'))];
    await w.tick(); await w.tick();
    check('first commit, text only: passed and CI started', w.row(1, sha('a')).state === 'merging' && h.ok(sha('a')).length === 1 && w.ciStarted.length === 1);
    files = ['README.md', 'apps/devconsole/desktop.css'];
    w.pulls[0].sha = sha('b'); w.checksOf.set(sha('b'), GREEN); w.mergeable.add(sha('a')); w.mergeable.add(sha('b')); w.checks = GREEN;
    await w.tick();
    const [was, now] = [w.row(1, sha('a')), w.row(1, sha('b'))];
    check('a later commit that changes a screen: the pass does not carry over, the new commit waits for him', was.state === 'closed' && now.judged === 'screen' && now.state === 'showing' && !now.send && now.round === 2 && h.ok(sha('b')).length === 0 && w.sandboxed.length === 1 && w.sandboxed[0].sha === sha('b'), JSON.stringify([was, now]));
    for (let i = 0; i < 12; i++) await w.tick(60);
    check('and it does not merge on the first commit\'s pass: not that commit, not the new one', w.merged.length === 0 && w.row(1, sha('b')).state === 'showing');
    // the first commit's signed pass, played again at GitHub: the pull request has left that commit
    const old = w.dispatched.find((d) => d.state === 'noscreen');
    const again = await recordAnswer(structuredClone(old), { publicLine: key.publicLine, repo: REPO, now: Date.parse(old.at) + 1000, github: h.github });
    check('the old pass played again writes nothing', again.recorded === false && /moved on to another commit/.test(again.why) && h.ok(sha('b')).length === 0);
    // and the other way: a screen build whose later commit drops the screen change passes by itself
    files = ['README.md'];
    w.pulls[0].sha = sha('c'); w.mergeable.add(sha('c'));
    await w.tick(); await w.tick();
    check('a later commit with no screen change left is judged again too, and passes', w.row(1, sha('b')).state === 'closed' && w.row(1, sha('c')).send === GATE_NO_SCREEN && w.merged.length === 1 && w.merged[0].sha === sha('c') && h.ok(sha('c')).length === 1);
  }

  {
    // GitHub's own check of a no-screen pass: the signed answer alone is not enough
    const w = world();
    let files = ['apps/devconsole/desktop.css'];
    const h = hub(w, () => files);
    w.pulls = [w.pr(1, sha('a'))];
    const answer = { repo: REPO, pr: 1, sha: sha('a'), state: 'noscreen', at: new Date(w.t).toISOString(), note: '' };
    const signed = { ...answer, proof: signAnswer(key.privatePem, answer) };
    const refused = async (payload, github = h.github) => { try { await recordAnswer(structuredClone(payload), { publicLine: key.publicLine, repo: REPO, now: w.t, github }); return ''; } catch (e) { return String(e?.message); } };
    check('GitHub refuses a no-screen pass, even one signed with the gate\'s key, when the files change a screen', /refused: a no-screen pass .* its files say otherwise \(screen: apps\/devconsole\/desktop\.css\)/.test(await refused(signed)) && h.statuses.length === 0, await refused(signed));
    files = ['framework/core/x.ts'];
    check('and when it cannot tell (a file it does not know)', /its files say otherwise \(unknown/.test(await refused(signed)) && h.statuses.length === 0);
    files = new Error('GitHub answered 502');
    check('and when the files cannot be read', /could not be read for that commit/.test(await refused(signed)) && h.statuses.length === 0);
    files = ['README.md'];
    check('and when the list is of another commit, or GitHub\'s side cannot read files at all', /could not be read for that commit/.test(await refused(signed, { ...h.github, changes: async () => ({ sha: sha('b'), total: 1, files: [{ path: 'README.md' }] }) })) && /could not be read for that commit/.test(await refused(signed, { pull: h.github.pull, status: h.github.status })) && h.statuses.length === 0);
    check('a no-screen pass that is not signed by the gate, or was signed as something else, is refused', /signature/.test(await refused({ ...answer, proof: signAnswer(other.privatePem, answer) })) && /signature/.test(await refused({ ...signed, state: 'approved' })) && /signature/.test(await refused({ ...signed, pr: 2 })) && h.statuses.length === 0);
    check('the same pass with files that change no screen is recorded', (await refused(signed)) === '' && h.ok(sha('a')).length === 1);
    const yml = readFileSync(join(HERE, '..', '.github/workflows/merge-gate.yml'), 'utf8');
    check('the workflow can read the pull request\'s files and still starts only from the signed dispatch', /pull-requests: read/.test(yml) && /statuses: write/.test(yml) && /repository_dispatch:\n\s+types: \[sandbox-review\]/.test(yml) && !/pull_request|workflow_dispatch|\bpush:/.test(yml.replace(/^#.*$/gm, '')));
  }

  {
    // the line: a no-screen build never waits behind a build in the sandbox, and a build he sent live goes first
    const w = world();
    const h = hub(w, (n) => (n === 1 ? ['apps/devconsole/desktop.css'] : ['README.md']));
    w.pulls = [w.pr(1, sha('a')), w.pr(2, sha('b'))];
    for (const s of [sha('a'), sha('b')]) w.mergeable.add(s);
    await w.tick(); await w.tick();
    check('a build waiting for him in the sandbox does not hold a no-screen build up', w.row(1, sha('a')).state === 'showing' && w.merged.length === 1 && w.merged[0].n === 2 && w.row(2, sha('b')).state === 'merged', JSON.stringify([w.row(1, sha('a')).state, w.row(2, sha('b'))]));
    check('and his build is still waiting, unanswered', w.row(1, sha('a')).state === 'showing' && h.ok(sha('a')).length === 0);

    const v = world();
    hub(v, (n) => (n === 1 ? ['apps/devconsole/desktop.css'] : ['README.md']));
    v.pulls = [v.pr(1, sha('a'))];
    await v.tick();
    v.answer(1, sha('a'), 'approved');
    v.checksOf.set(sha('a'), GREEN.map((c) => ({ ...c, conclusion: null }))); // his build: CI still running
    await v.tick();
    v.pulls.push(v.pr(2, sha('b'))); v.mergeable.add(sha('b'));
    await v.tick(); await v.tick();
    check('while a build he sent live is on its way into main, a no-screen build with green CI merges right after it, not under it', v.merged.length === 0 && v.row(2, sha('b')).state === 'merging' && /merges right after the build Brett sent live/.test(v.row(2, sha('b')).note) && v.mergeTried.every((m) => m.n !== 2), JSON.stringify(v.row(2, sha('b'))));
    v.checksOf.set(sha('a'), GREEN); v.mergeable.add(sha('a'));
    await v.tick(); await v.tick();
    check('his goes first, then the no-screen build', v.merged.map((m) => m.n).join() === '1,2', JSON.stringify(v.merged));
  }

  {
    // a list that could not be read this pass: it waits like a screen change and is judged again
    const w = world();
    let files = new Error('GitHub answered 502');
    hub(w, () => files);
    w.pulls = [w.pr(1, sha('a')), w.pr(2, sha('b'))];
    w.mergeable.add(sha('a')); w.mergeable.add(sha('b'));
    await w.tick();
    check('files that could not be read: nothing passes, it is said in the log, and the build waits like a screen change', w.merged.length === 0 && !w.dispatched.some((d) => d.state === 'noscreen') && w.logs.some((l) => /its files could not be read, so it waits like a screen change/.test(l)) && w.row(1, sha('a')).state === 'showing' && !w.row(1, sha('a')).send);
    files = ['README.md'];
    await w.tick(); await w.tick();
    check('read again on the next pass: the one still in line passes, the one he is looking at stays his', w.row(2, sha('b')).send === GATE_NO_SCREEN && w.merged.map((m) => m.n).join() === '2' && w.row(1, sha('a')).state === 'showing');
  }

  {
    // a row that was already queued when this rule came (no judgement yet) is judged where it stands
    const w = world();
    w.pulls = [w.pr(1, sha('a')), w.pr(2, sha('b'))];
    await w.tick(); // the old gate: no look at the files
    check('before: both wait, one showing and one queued', w.row(1, sha('a')).state === 'showing' && w.row(2, sha('b')).state === 'asked');
    hub(w, ['README.md']);
    w.mergeable.add(sha('b'));
    await w.tick(); await w.tick();
    check('a queued no-screen build leaves the line and merges; the build already in front of him is still his to answer', w.row(2, sha('b')).state === 'merged' && w.row(2, sha('b')).send === GATE_NO_SCREEN && w.row(1, sha('a')).state === 'showing');
  }

  {
    // the watch sends a pass at once, and says what it is
    const waiting = G.answersWaiting([{ id: reviewId(1, sha('a')), data: { $axf: REVIEW_FRAME, pr: 1, sha: sha('a'), state: 'approved', send: GATE_NO_SCREEN } }, { id: reviewId(2, sha('b')), data: { $axf: REVIEW_FRAME, pr: 2, sha: sha('b'), state: 'approved' } }]);
    check('the watch does not call a no-screen pass his approval', waiting.length === 2 && /no screen changed/.test(waiting[0].what) && waiting[1].what === 'he approved it');
    const src2 = readFileSync(join(HERE, 'sandbox-gate.mjs'), 'utf8');
    check('the real list of files is every page GitHub has, with its own count, of one commit', /pulls\/\$\{n\}\/files\?per_page=100&page=\$\{page\}/.test(src2) && /total: after\.changed_files/.test(src2) && /the branch moved while its files were read/.test(src2));
    // the real reader on a stand-in GitHub: two pages, a renamed file, and a branch that moves while it is read
    const pages = { 1: Array.from({ length: 100 }, (_, i) => ({ filename: `_claude/n${i}.md` })), 2: [{ filename: 'b.md', previous_filename: 'a.css' }] };
    let heads = [sha('a'), sha('a')];
    const api = async (_m, path) => (path.includes('/files') ? pages[Number(path.match(/&page=(\d+)/)[1])] ?? [] : { head: { sha: heads.shift() }, changed_files: 101 });
    const read = await G.changesOf(api, 7);
    check('the reader takes every page, GitHub\'s own count, the commit, and the old name of a renamed file', read.sha === sha('a') && read.total === 101 && read.files.length === 101 && read.files[100].path === 'b.md' && read.files[100].was === 'a.css' && judgeChange(read).kind === 'screen', JSON.stringify(read).slice(0, 200));
    heads = [sha('a'), sha('b')];
    let threw = '';
    try { await G.changesOf(api, 7); } catch (e) { threw = String(e?.message); }
    check('a branch that moved while its files were read is not a list of one commit', /the branch moved while its files were read/.test(threw), threw);
    check('both sides read the files the same way: the VPS and merge-gate.yml', (src2.match(/changes: \(n\) => changesOf\(api, n\)/g) ?? []).length === 2);
  }
}

/* ================================================================== switched off (Pipeline setting sandboxGate) */
{
  const G = await import('./sandbox-gate.mjs');
  // a gate with work in every state, made while it was on
  const busy = async () => {
    const w = world();
    w.pulls = [w.pr(1, sha('a')), w.pr(2, sha('b')), w.pr(3, sha('c')), w.pr(4, sha('d'))];
    w.checksOf.set(sha('a'), []);
    await w.tick();                                   // all four asked, build 1 in the sandbox
    w.answer(1, sha('a'), 'denied', 'too busy');       // denied, not told yet
    await w.tick();                                   // told; build 2 in the sandbox
    w.answer(2, sha('b'), 'approved');                // approved, not sent yet
    w.pulls.push(w.pr(5, sha('e')));                  // a new pull request with no row yet
    w.protected = [];
    w.io.protection = async (o) => { w.protected.push(o); return { on: true }; };
    w.io.putNote = async () => { w.protected.push('note'); };
    w.io.phone = async () => { w.protected.push('phone'); return { ok: true }; };
    return w;
  };
  const effects = (w) => JSON.stringify({ rows: [...w.rows], d: w.dispatched, m: w.merged, mt: w.mergeTried, c: w.comments, s: w.sandboxed, ci: w.ciStarted, u: w.updated });
  const offs = { 'off': { sandboxGate: false }, 'missing': {}, 'no store': undefined, 'not settings': 'sandboxGate', 'a string true': { sandboxGate: 'true' }, 'unreadable': new Error('the console did not answer') };
  for (const [name, value] of Object.entries(offs)) {
    const w = await busy();
    const was = effects(w);
    const denied = structuredClone(w.row(1, sha('a')));
    w.settings = value;
    check(`switch ${name}: the gate reads as off`, (await G.gateSwitch(w.io)).on === false);
    const did = [...await w.tick(), ...await w.tick(60), ...await w.tick(24 * 60)];
    let looks = 0;
    const passes = await G.gateWatch({ ...w.io, every: 2000, alive: () => looks++ < 5, waiting: () => w.io.rows(), sleep: async () => {}, pass: () => gateTick(w.io) });
    check(`switch ${name}: tick and watch write no row, rebuild no sandbox, send no status, tell nobody and merge nothing`, did.length === 0 && passes === 0 && effects(w) === was && w.protected.length === 0, `${did.join('; ')} ${effects(w) === was ? '' : 'something changed'}`);
    check(`switch ${name}: no row for a new pull request, and the watch does not even look`, !w.row(5, sha('e')) && looks === 0);
    check(`switch ${name}: a denied build stays denied, his note and all`, JSON.stringify(w.row(1, sha('a'))) === JSON.stringify(denied) && w.row(1, sha('a')).state === 'denied' && w.row(1, sha('a')).note === 'too busy');
    check(`switch ${name}: his approval is not sent and nothing pretends to approve`, w.row(2, sha('b')).state === 'approved' && !w.dispatched.some((x) => x.sha === sha('b') && x.state === 'approved'));
    const lines = await G.gateOff(w.io);
    check(`switch ${name}: the off pass only looks at main's rules, never creates them, writes no note and tells no phone`, w.protected.length === 1 && w.protected[0]?.make === false, JSON.stringify(w.protected));
    check(`switch ${name}: a required "${GATE_CONTEXT}" while off is said plainly as stuck`, lines[0] === G.GATE_OFF_LINE && /^STUCK: /.test(lines[1] ?? '') && lines[1].includes(GATE_CONTEXT), lines.join('\n'));
  }
  // nothing required: no stuck line; GitHub not answering: no stuck line, nothing thrown
  check('off with main not requiring the status: only the off line', JSON.stringify(G.offLines({ on: false })) === JSON.stringify([G.GATE_OFF_LINE]));
  check('off with GitHub not answering: only the off line', JSON.stringify(await G.gateOff({ protection: async () => { throw new Error('503'); } })) === JSON.stringify([G.GATE_OFF_LINE]));
  check('no settings reader at all is off', (await G.gateSwitch({})).on === false && (await G.gateTick({ log() {} })).length === 0);
  check('off says nothing about waiting for Brett in the sandbox', !/(?<!nothing )waits? for (Brett|him)/i.test(G.GATE_OFF_LINE) && /nothing waits for Brett/.test(G.GATE_OFF_LINE));

  // switched back on: the gate is as it was, and picks up where it stopped
  const w = await busy();
  w.settings = { sandboxGate: false };
  await w.tick();
  w.settings = { sandboxGate: true };
  check('switch on: the gate reads as on', (await G.gateSwitch(w.io)).on === true);
  await w.tick();
  check('switch on: his approval is sent, the denial stays denied, the new pull request gets its row', w.row(2, sha('b')).state === 'merging' && w.dispatched.some((x) => x.sha === sha('b') && x.state === 'approved') && w.row(1, sha('a')).state === 'denied' && w.row(5, sha('e'))?.state === 'asked');
  let looks = 0;
  const passes = await G.gateWatch({ ...w.io, every: 2000, alive: () => looks++ < 3, waiting: () => w.io.rows(), sleep: async () => {}, pass: () => gateTick(w.io) });
  check('switch on: the watch looks again', looks > 0 && passes >= 0);

  // the real script: off, --tick and --watch stop before anything else; --install refuses; the rules are never made
  const src = readFileSync(join(HERE, 'sandbox-gate.mjs'), 'utf8');
  const main = src.slice(src.indexOf('async function main()'));
  check('the real tick and watch stop when off, before the key, the cron file, main\'s rules and the pass', /if \(!sw\.on && mode === '--watch'\) return;/.test(main) && /if \(!sw\.on && mode === '--tick'\) \{ for \(const line of await gateOff\(io\)\) io\.log\(line\); return; \}/.test(main) && main.indexOf("mode === '--tick')") < main.indexOf('keepCron(process.env, io)') && main.indexOf("mode === '--tick')") < main.indexOf('const keyOk'));
  check('--check while off only looks at main\'s rules', /if \(sw\.on\) await protect\(io, \{ make: false \}\);\n\s+else \{ for \(const line of await gateOff\(io\)\)/.test(main));
  const inst = src.slice(src.indexOf('async function install(env)'), src.indexOf('async function install(env)') + 600);
  check('--install refuses while off, before the ruleset is made', /const sw = await gateSwitch\(io\);\n\s+if \(!sw\.on\) throw new Error/.test(inst) && inst.indexOf('gateSwitch') < inst.indexOf('reachSandbox'));
  check('the switch is read where the pipeline host reads its settings', G.GATE_SWITCH === 'sandboxGate' && G.GATE_SWITCH_COMMAND === 'pipeline.switch' && /consoleDoor\(env\)\.run\(GATE_SWITCH_COMMAND\)/.test(src) && /return r\.settings;/.test(src));
  const offPart = src.slice(src.indexOf('export async function gateOff('), src.indexOf('export async function gateOff(') + 400);
  check('the off pass never asks for main\'s rules to be made', /make: false/.test(offPart) && !/make: true/.test(offPart));
}

console.log(`sandbox gate: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
