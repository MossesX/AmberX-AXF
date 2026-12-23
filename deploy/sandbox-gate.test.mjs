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
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GATE_CONTEXT, GATE_EVENT, GATE_FRESH_MS, GATE_PUBKEY_VAR, GATE_STUCK_MS, REVIEW_FRAME, checkAnswer, describeBuild, gateTick, newGateKey, proofText, publicLineOf, recordAnswer, reviewId, signAnswer, statusOf } from './sandbox-gate.mjs';
import { GATE_CHECK, ruleset } from './branch-protection.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let failed = 0; let passed = 0;
const check = (name, ok, detail = '') => { if (ok) { passed++; return; } failed++; console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`); };

const REPO = 'example/repo';
const sha = (c) => c.repeat(40);
const key = newGateKey();
const other = newGateKey();

/* ---- the stand-in: rows in memory, a GitHub that remembers what it was asked, a sandbox that takes minutes of nothing */
function world() {
  const w = {
    t: Date.parse('2026-12-23T07:00:00.000Z'), rows: new Map(), pulls: [], closed: new Map(), dispatched: [], merged: [], comments: [], sandboxed: [], logs: [],
    mergeable: new Set(), sandboxAnswer: null, files: ['framework/core/x.ts'], checks: [{ name: 'Light PR checks', conclusion: 'success' }],
  };
  w.io = {
    slug: REPO, db: 'amberx_sandbox', merge: true, now: () => w.t, log: (l) => w.logs.push(l),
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
      async checks() { return w.checks; },
      async dispatch(payload) { w.dispatched.push(structuredClone(payload)); },
      async merge(n, s) {
        const p = w.pulls.find((x) => x.number === n);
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
  check('it is showing, with what changed in plain words and the proof it works', one.state === 'showing' && one.changed === 'What build 1 does.' && one.proof === '1 of 1 checks passed.' && one.screens === false && /Nothing on screen changes/.test(one.look) && one.files.count === 1, JSON.stringify(one));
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
  check('the next build goes into the sandbox meanwhile', w.row(1, sha('1')).state === 'showing');
  await w.tick();
  check('while GitHub still waits on CI it stays approved and says why', w.merged.length === 0 && w.row(2, sha('b')).state === 'merging' && /not merged yet: Required status check/.test(w.row(2, sha('b')).note), JSON.stringify(w.row(2, sha('b'))));
  w.mergeable.add(sha('b'));
  await w.tick();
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

/* ================================================================== what is shown */
{
  const d = describeBuild({ pull: { title: 'Add <b>history</b>', body: 'Adds a history screen.\n\n`rm -rf` $(x)' }, files: ['apps/devconsole/main.mjs', 'framework/ui/axf.css'], checks: [{ name: 'a', conclusion: 'success' }, { name: 'b', conclusion: 'failure' }, { name: 'c', conclusion: null }] });
  check('a build with something on screen says to look at it', d.screens === true && /look at it here/.test(d.look));
  check('the proof counts the checks and names the failed ones', d.proof === '1 of 3 checks passed; failed: b; 1 still running.', d.proof);
  check('only plain characters of the pull request are shown', !/[<>`$]/.test(d.title + d.changed), d.title + d.changed);
  check('a build that touches the CI workflows is called out before he approves', /Careful: it changes the CI workflows/.test(describeBuild({ pull: { title: 'x' }, files: ['.github/workflows/android.yml'] }).look) && !/Careful/.test(d.look));
  check('a build that says nothing says so', describeBuild({ pull: { title: 'x', body: '' } }).changed === 'The build wrote nothing about this change.' && describeBuild({ pull: { title: 'x' } }).proof === 'No check has run on this commit yet.');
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

console.log(`sandbox gate: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
