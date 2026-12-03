/**
 * Revert a failed merge and hand the build to a Fable fix (lander: merge the original right after its fix lands).
 * Brett, Dec 2 2026 (voice): right after the original PR merges, a quick smoke test runs on main; when it fails, the
 * merge is reverted on main and the build goes to a Fable fix.
 *
 *   revertMergeOnMain({ git, mergeSha, build, reason })            → { revertSha, mergeSha, already }
 *     `git revert -m 1` of the original's merge commit on top of the newest main, in a temporary worktree, pushed as a
 *     plain fast-forward. It throws when the revert cannot be made or pushed; nothing is ever force-pushed. A merge
 *     that is reverted on main already (an earlier run got that far) is answered with that revert.
 *
 *   handToFableFix({ build, smoke, mergeSha, revertSha, deps })    → the fix build's id
 *     Asks the one build ID maker (framework/cli/build-id.mjs, through `deps.makeId`; no id is ever made here) for a fix
 *     build, files its record (pinned to Fable, `fixFor` set, linked on the original), and writes its brief from
 *     deploy/lander/fix-merge-brief.md: what was merged, which smoke checks failed with their output, the revert sha.
 *
 * Every git, store, maker and brief call is injected. The caller (run.mjs) sets the original's status, starts the fix
 * session and sends the alert.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as F from '../../framework/core/fix-pr.mjs';
import * as P2 from '../../framework/core/pipeline-status.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const FIX_MERGE_BRIEF_TEMPLATE = join(HERE, 'fix-merge-brief.md');
/** The model a merge fix is pinned to. */
export const FIX_MERGE_MODEL = 'Fable';
/** The fix build's one step (a hand build's step, as in fix-pr.mjs). */
export const STEP = 's1';
/** The status the original gets (set by the caller); named here for the notes and the brief. */
export const STATUS = 'fix-merge-failed';
/** How often the revert is made again when main moved under the push. */
export const PUSH_TRIES = 3;
const OUTPUT_MAX = 3000;
const IDENT = ['-c', 'user.name=AXF lander', '-c', 'user.email=lander@amberxai.com'];

const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);
const isSha = (v) => /^[0-9a-f]{7,64}$/i.test(str(v, 80));
const idOf = (b) => str(typeof b === 'object' && b ? b.id : b, 80).trim();
const oneLine = (v, n = 300) => str(v, n * 4).replace(/\s+/g, ' ').trim().slice(0, n);
const tail = (r, n = 300) => oneLine(str(r?.err || r?.out, 4000).slice(-n), n);

/** The revert commit's message. Its last line is what `git revert` writes, and how an earlier revert is found again. */
export function revertMessage({ mergeSha, build = '', reason = '' }) {
  const id = idOf(build);
  return [
    `Revert the merge of ${id || 'a build'} (${mergeSha.slice(0, 9)}): the post-merge smoke test failed`,
    '',
    ...(oneLine(reason, 600) ? [oneLine(reason, 600), ''] : []),
    `This reverts commit ${mergeSha}.`,
  ].join('\n');
}

/**
 * Revert the original's merge commit on main and push it.
 *   git        the lander's git runner: (args, { cwd, timeout }) → { code, out, err }
 *   mergeSha   the merge commit on main (7+ hex characters)
 *   build      the build (or its id) and `reason` (what the smoke test said): for the commit message
 *   remote / base   where main is (origin / main)
 *   tmp        makes the temporary folder the worktree lives in (tests)
 * → { revertSha, mergeSha (full), already }. Throws when the revert fails; never force-pushes.
 */
export function revertMergeOnMain({ git, mergeSha, build = '', reason = '', remote = 'origin', base = 'main', tries = PUSH_TRIES, tmp = () => mkdtempSync(join(tmpdir(), 'axf-revert-')), log = () => {} } = {}) {
  if (typeof git !== 'function') throw new Error('revertMergeOnMain needs the git runner');
  if (!isSha(mergeSha)) throw new Error(`revertMergeOnMain needs the merge commit's sha (got "${oneLine(mergeSha, 60)}")`);
  const id = idOf(build);
  const main = `refs/remotes/${remote}/${base}`;
  const fail = (what, r) => { throw Object.assign(new Error(`the merge ${str(mergeSha, 9)}${id ? ` of ${id}` : ''} was not reverted on ${base}: ${what}${r ? `: ${tail(r) || `git exit ${r.code}`}` : ''}`), { code: 'revert_failed' }); };
  const fetch = () => { const f = git(['fetch', '-q', remote, `+refs/heads/${base}:${main}`], { timeout: 180000 }); if (f.code) fail(`fetch ${remote} ${base}`, f); };

  let full = '';
  let rejected = null;
  for (let attempt = 1; attempt <= Math.max(1, tries); attempt++) {
    fetch();
    if (!full) {
      const v = git(['rev-parse', '-q', '--verify', `${mergeSha}^{commit}`]);
      if (v.code || !isSha(v.out)) fail('no such commit', v);
      full = v.out.trim().toLowerCase();
    }
    if (git(['merge-base', '--is-ancestor', full, main]).code) fail(`the commit is not on ${remote}/${base}`);
    // an earlier run made and pushed the revert, and stopped before it could say so
    const had = git(['log', '--format=%H', '--fixed-strings', `--grep=This reverts commit ${full}.`, `${full}..${main}`]);
    const before = had.code ? '' : had.out.split('\n').map((x) => x.trim()).filter(isSha)[0] || '';
    if (before) { log(`${id || full.slice(0, 9)}: the merge is reverted on ${base} already (${before.slice(0, 9)})`); return { revertSha: before, mergeSha: full, already: true }; }
    const parents = git(['rev-list', '--parents', '-n', '1', full]);
    if (parents.code) fail('the commit cannot be read', parents);
    const isMerge = parents.out.trim().split(/\s+/).length > 2;

    const dir = tmp(); const wt = join(dir, 'wt');
    const g = (a, o = {}) => git(a, { ...o, cwd: wt });
    try {
      const add = git(['worktree', 'add', '-q', '--detach', wt, main]);
      if (add.code) fail('worktree', add);
      // a squash or rebase merge has one parent: it is reverted as it is
      const rv = g([...IDENT, 'revert', '--no-commit', ...(isMerge ? ['-m', '1'] : []), full], { timeout: 180000 });
      if (rv.code) {
        const clash = g(['diff', '--name-only', '--diff-filter=U']).out.split('\n').filter(Boolean);
        g(['revert', '--abort']);
        fail(clash.length ? `${base} changed the same lines since (${clash.slice(0, 6).join(', ')}${clash.length > 6 ? `, and ${clash.length - 6} more` : ''})` : 'git revert', clash.length ? null : rv);
      }
      const c = g([...IDENT, 'commit', '-q', '-m', revertMessage({ mergeSha: full, build, reason })]);
      if (c.code) fail('nothing to commit, or the commit failed', c);
      const head = g(['rev-parse', 'HEAD']);
      if (head.code || !isSha(head.out)) fail('the revert commit cannot be read', head);
      const revertSha = head.out.trim().toLowerCase();
      // a plain push: a main that moved refuses it, and the revert is made again on the newer main
      const p = g(['push', '-q', remote, `${revertSha}:refs/heads/${base}`], { timeout: 90000 });
      if (!p.code) {
        git(['fetch', '-q', remote, `+refs/heads/${base}:${main}`], { timeout: 180000 });
        log(`${id || full.slice(0, 9)}: merge ${full.slice(0, 9)} reverted on ${base} (${revertSha.slice(0, 9)})`);
        return { revertSha, mergeSha: full, already: false };
      }
      rejected = p;
      log(`${id || full.slice(0, 9)}: the revert was not pushed (try ${attempt} of ${Math.max(1, tries)}): ${tail(p, 160)}`);
    } finally {
      git(['worktree', 'remove', '--force', wt]);
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* a temp folder: left to the system */ }
    }
  }
  return fail(`the push to ${base} was refused`, rejected);
}

/** The smoke result's checks in shape: [{ name, ok, output }]. */
export function smokeChecks(smoke) {
  return (Array.isArray(smoke?.checks) ? smoke.checks : []).filter((c) => c && typeof c === 'object')
    .map((c) => ({ name: oneLine(c.name ?? c.id ?? c.check, 80) || 'check', ok: c.ok === true, output: str(c.output ?? c.why ?? c.error, 200000).trim() }));
}
/** The last line of an output, its end when it is long. */
const lastLine = (text) => oneLine(String(String(text || '').trim().split('\n').filter((l) => l.trim()).at(-1) ?? '').slice(-160), 160);
/** A fence no line of the text can close. */
const fenced = (text) => { const ticks = '`'.repeat(Math.max(3, ...[...String(text).matchAll(/`{3,}/g)].map((m) => m[0].length + 1))); return `${ticks}\n${text}\n${ticks}`; };

let briefMemo;
const template = () => (briefMemo ??= readFileSync(FIX_MERGE_BRIEF_TEMPLATE, 'utf8'));

/**
 * The brief of a merge fix's session, pure (the template with its placeholders filled): what was merged, which smoke
 * checks failed with their output, the revert sha; fix only the break.
 */
export function fixMergeBrief({ build, fixId, branch = F.fixBranchName(fixId), n = 1, smoke = null, mergeSha = '', revertSha = '', pr = 0, files = [], base = 'main', remote = 'origin', model = FIX_MERGE_MODEL, text = template() } = {}) {
  const checks = smokeChecks(smoke);
  const failed = checks.filter((c) => !c.ok); const passed = checks.filter((c) => c.ok);
  const changed = (Array.isArray(files) ? files : []).map((f) => str(f, 300)).filter(Boolean);
  const fill = {
    title: oneLine(build?.title || idOf(build), 160), original: idOf(build), fixBuild: fixId, attempt: String(n), branch, base, remote, model,
    prLine: Number(pr) > 0 ? ` (PR #${Number(pr)})` : '',
    mergeSha: str(mergeSha, 64) || '(unknown merge)', revertSha: str(revertSha, 64) || '(unknown revert)',
    mergedFiles: changed.length
      ? ['Files the merge changed:', ...changed.slice(0, 40).map((f) => `- \`${f}\``), ...(changed.length > 40 ? [`- and ${changed.length - 40} more`] : [])].join('\n')
      : 'Read what it changed from the merge commit (see "Where you work").',
    failedChecks: failed.length ? failed.map((c) => `- \`${c.name}\`${lastLine(c.output) ? `: ${lastLine(c.output)}` : ''}`).join('\n') : '- (not named: the smoke test failed without naming a check; run it)',
    passedChecks: passed.length ? passed.map((c) => `\`${c.name}\``).join(', ') : 'none',
    output: failed.length
      ? failed.map((c) => `### ${c.name}\n\n${fenced(c.output ? (c.output.length > OUTPUT_MAX ? `…${c.output.slice(-OUTPUT_MAX)}` : c.output) : '(no output)')}`).join('\n\n')
      : '(no output: run `node deploy/lander/post-merge-smoke.mjs` at the merge)',
  };
  // one pass: a value that itself holds `{{…}}` (an output line) is never filled again
  return text.replace(/\{\{([a-zA-Z]+)\}\}/g, (m, k) => (k in fill ? fill[k] : m));
}

/**
 * The merge fix's record, pure: a Pipeline 2.0 hand build on its one Fable step, `fixFor` naming the original, the
 * merge that broke main (`failedHead`) and the failing smoke checks.
 */
export function fixMergeRecord(orig, { id, branch = F.fixBranchName(id), n = 1, mergeSha = '', revertSha = '', failing = [], pr = 0, at = new Date().toISOString(), by = 'lander' } = {}) {
  const title = `Fix merge: ${oneLine(orig.title || orig.id, 240)} (attempt ${n})`;
  const fixFor = F.normFixFor({ build: orig.id, attempt: n, failedHead: mergeSha, failedChecks: failing });
  const red = fixFor.failedChecks.join(', ') || 'see the brief';
  const why = `merge fix attempt ${n} for ${orig.id}`;
  const detail = [
    `Fix build for \`${orig.id}\`${pr ? ` (PR #${pr})` : ''}, attempt ${n}. Its merge into main (${str(mergeSha, 9)}) failed the post-merge smoke test: ${red}.`,
    `The merge is reverted on main (${str(revertSha, 9)}); \`${orig.id}\` is ${STATUS}.`,
    `The fix goes out as its own PR: branch \`${branch}\`, cut from main, only the break. The lander lands it, then lands \`${orig.id}\` on top.`,
  ].join('\n');
  const step = P2.transition({ id: STEP, text: title, title: `Fix what the merge of ${orig.id} broke`, phase: 1, model: FIX_MERGE_MODEL, branch }, 'building', { at, by, kind: 'step', why }).rec;
  return P2.transition({
    id, title, detail, source: 'lander', branch, createdAt: at, updatedAt: at, flow: P2.FLOW, priority: 'P0',
    hand: { at, by: str(by, 80) }, fixFor,
    notes: [{ text: `Fix build: opened by the lander for ${orig.id}${pr ? ` (PR #${pr})` : ''}, attempt ${n}, on ${branch} (off main). The merge ${str(mergeSha, 9)} failed the smoke test (${red}) and is reverted (${str(revertSha, 9)}).`, at, by }],
    steps: [step],
  }, 'building', { at, by, why }).rec;
}

/**
 * Hand a build whose merge was reverted to a Fable fix build. → the fix build's id.
 *   build      the original build's record ({ id, title, fixPrs, pr }) or its id (then read from deps.store)
 *   smoke      the post-merge smoke result: { ok, checks: [{ name, ok, output }] }
 *   mergeSha   the merge commit that broke main; revertSha = its revert on main
 *   deps       makeId      async ({ title, body }) → id: the one maker (fix-session.mjs defaultFixId). Required.
 *              store       the lander's seam: read(), create(record), write(id, change). Required.
 *              writeBrief  ({ id, build, text }) → path: where the fix session's brief goes. Required.
 *              files       (optional) the files the merge changed, for the brief
 *              pr          (optional) the original's PR number
 *              now / by / base / remote / template / log
 * It throws when the maker gives no id, the store does not keep the record, or the brief is not written; a hand-off
 * that already stands for this merge (an earlier run filed the fix build) is taken, and no second id is asked for.
 */
export async function handToFableFix({ build, smoke = null, mergeSha = '', revertSha = '', deps = {} } = {}) {
  const { makeId, store, writeBrief, files = [], now = () => new Date().toISOString(), by = 'lander', base = 'main', remote = 'origin', template: text, log = () => {} } = deps;
  if (typeof makeId !== 'function') throw new Error('handToFableFix needs deps.makeId: a build ID comes from the one maker (framework/cli/build-id.mjs), never from here');
  if (typeof store?.create !== 'function') throw new Error('handToFableFix needs deps.store with create()');
  if (typeof writeBrief !== 'function') throw new Error('handToFableFix needs deps.writeBrief');
  if (!isSha(mergeSha)) throw new Error('handToFableFix needs the merge commit\'s sha');
  if (!isSha(revertSha)) throw new Error('handToFableFix needs the revert commit\'s sha: a build is handed to a fix only after its merge is reverted');
  const all = typeof store.read === 'function' ? store.read() : [];
  const orig = all.find((b) => b.id === idOf(build)) || (typeof build === 'object' && build ? build : null);
  if (!orig?.id) throw new Error(`handToFableFix: no build ${idOf(build) || '<build>'}`);
  if (F.normFixFor(orig.fixFor)) throw new Error(`${orig.id} is a fix build: a merge fix is opened for the build it fixes (${F.normFixFor(orig.fixFor).build})`);

  const merge = str(mergeSha, 64).toLowerCase();
  const failing = smokeChecks(smoke).filter((c) => !c.ok).map((c) => `smoke: ${c.name}`);
  const pr = Number(deps.pr) || Number(String(orig.pr ?? '').replace(/^#/, '')) || 0;
  const at = now();
  // the fix build of this merge, when an earlier run filed it already
  let record = all.find((b) => { const ff = F.normFixFor(b.fixFor); return ff && ff.build === orig.id && ff.failedHead === merge && b.status !== 'archived' && b.archived !== true; }) || null;
  const n = record ? F.normFixFor(record.fixFor).attempt : F.nextFixAttempt(orig);
  if (!record) {
    const title = F.fixBuildTitle(orig.id, n);
    const id = str(await makeId({ title, body: `Fix build for ${orig.id}: its merge into ${base} (${merge.slice(0, 9)}) failed the post-merge smoke test (${failing.join(', ') || 'no check named'}) and was reverted (${str(revertSha, 9)}).` }), 80).trim();
    if (!id) throw new Error(`the build ID maker gave no id for "${title}": ${orig.id} was not handed to a fix`);
    const made = store.create(fixMergeRecord(orig, { id, n, mergeSha: merge, revertSha, failing, pr, at, by }));
    if (!made?.ok) throw new Error(`the fix build ${id} was not created: ${str(made?.why, 300) || 'the store refused it'}`);
    record = made.build || { id };
    log(`${orig.id}: merge fix build ${id} created (attempt ${n})`);
  }
  const id = record.id;
  const branch = str(record.branch, 200) || F.fixBranchName(id);
  // the link on the original: the lander's fix chain reads it (the fix lands, then the original lands on top)
  if (typeof store.write === 'function' && !F.normFixPrs(orig.fixPrs).some((l) => l.build === id)) {
    const w = store.write(orig.id, { fixPrs: F.withFixPr(orig.fixPrs, { build: id, pr: 0, branch, attempt: n, state: 'fix-pending', at }), note: `Lander: the merge ${merge.slice(0, 9)} failed the post-merge smoke test${failing.length ? ` (${failing.slice(0, 4).join(', ')})` : ''} and is reverted on ${base} (${str(revertSha, 9)}). Fix attempt ${n} goes out as its own PR (${id}, ${branch} off ${base}).` });
    if (w?.ok === false) throw new Error(`the fix build ${id} is filed, but its link on ${orig.id} was not written: ${str(w.why, 300)}`);
  }
  const brief = fixMergeBrief({ build: orig, fixId: id, branch, n, smoke, mergeSha: merge, revertSha: str(revertSha, 64).toLowerCase(), pr, files, base, remote, ...(text ? { text } : {}) });
  await writeBrief({ id, build: orig.id, branch, text: `${brief}\n` });
  return id;
}
