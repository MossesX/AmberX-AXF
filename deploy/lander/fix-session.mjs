/**
 * The lander's fix session (lander@1): the one hand-off the lander makes. A code conflict, red CI or failing build
 * rules on a PR go to a headless session on the model the VPS triage gate assigns (model-triage@1; its CI failures and
 * merge clashes rules send them to Fable),
 * started the way the dispatcher starts a step: deploy/claude-headless.sh, which takes a real slot (agent-slots) and
 * a real account (the worker logins) or queues for one. It does not go through the agent roster.
 *
 * The session works in a worktree of the PR branch that the lander cuts, and its brief names the PR, the branch, the
 * failing checks with their log tail, and one rule above the rest: push to this branch only. It never pushes to main
 * and never merges; the lander sees the push as a new head, runs CI on it and does the merge itself.
 *
 * The session is not a build launch: its name (lander-fix-pr<N>-<k>) is no build id and it carries no AXF_BUILD_ID, so
 * the dispatch gate (one way to start builds) has nothing to judge.
 *
 * Environment: AXF_LANDER_FIX_LAUNCHER (the launcher script, default deploy/claude-headless.sh), AXF_PIPELINE_WORKTREES
 * (where worktrees live, default /root/axf-builds).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODEL_IDS, MODEL_LABELS, modelKey } from '../../framework/core/model-policy.mjs';
import { triageLaunch } from '../../framework/cli/model-triage.mjs';
import { FIX_RULE_SAID, fixBuildId } from '../../framework/core/fix-pr.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The model a fix session runs on when the triage gate cannot answer. */
export const FIX_MODEL = 'fable';

/**
 * The model for a fix session: the VPS model triage gate's (model-triage@1, lane `lander-fix`; its CI failures and
 * merge clashes rules send these to Fable unless Brett changed them). The decision is logged by the gate.
 * → { key, why }
 */
export function fixModel({ name = '', build = '', title = '', kind = '', text = '' } = {}, { env = process.env } = {}) {
  try {
    const r = triageLaunch({ name, build, title, text, kind, lane: 'lander-fix' }, { env });
    if (MODEL_IDS[r.key]) return { key: r.key, why: r.decision.why };
  } catch { /* the gate could not answer: the fix still runs */ }
  return { key: FIX_MODEL, why: 'the triage gate did not answer' };
}
const CLAUDE_ARGS = ['--permission-mode', 'acceptEdits', '--allowedTools', 'Bash', 'Edit', 'Write', 'MultiEdit', 'Read', 'Grep', 'Glob'];
const str = (v, n = 300) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const slug = (v) => str(v, 80).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** The session's name: lander-fix-pr<N>-<k> (k = the PR's fix session number). Never a build id, never `--`. */
export const fixName = (pr, n = 1) => `lander-fix-pr${Number(pr) || 0}-${Math.max(1, Number(n) || 1)}`;
/** The worktree a build's fix sessions work in (one per build, reused; removed when the build lands). */
export const fixWorktree = (buildId, env = process.env) => join(env.AXF_PIPELINE_WORKTREES || '/root/axf-builds', `lander-fix-${slug(buildId)}`);

/**
 * The brief, pure. `f` = the failure record being fixed (kind, why, failing), `log` = the failing log's tail, `n` = this
 * PR's fix session number, `of` = how many it gets.
 */
export function fixBrief({ build, title = '', pr, branch, base = 'main', remote = 'origin', f = {}, log = '', n = 1, of = 2, worktree = '', model = FIX_MODEL }) {
  const src = f.of?.kind ? f.of : f;
  const failing = (src.failing || []).filter(Boolean);
  const task = src.kind === 'clash-main'
    ? [`Merging ${base} into \`${branch}\` conflicts in code. Run \`git fetch ${remote}\` and \`git merge ${remote}/${base}\` (never rebase), resolve every conflict keeping both sides' intent, run the tests of the files you touched, commit the merge.`]
    : src.kind === 'rules'
      ? [`The build rules fail at the gate on \`${branch}\`${failing.length ? `: ${failing.join(', ')}` : ''}.`, `Run them yourself: \`node apps/console-web/plugins/*/build-rules-runner.mjs run --build ${build} --phase gate --root . --json\`, fix what they name, commit.`]
      : [`CI is red on \`${branch}\`${failing.length ? `. Failing checks: ${failing.join('; ')}` : ''}.`, 'Find the cause in the log below, reproduce the failing check locally, fix the code (never the test, unless the test is what is wrong), commit.'];
  return [
    `# Fix PR #${pr} so it can land: ${str(title || build, 120)}`,
    '',
    `Build \`${build}\`. The lander (deploy/lander/run.mjs) could not land PR #${pr}. Fix session ${n} of ${of}, on ${(MODEL_LABELS[modelKey(model)] ?? MODEL_LABELS[FIX_MODEL]).split(' ')[0]}. You run headless; nobody is watching.`,
    `Branch: \`${branch}\` (the PR's branch)${worktree ? ` · worktree: ${worktree}` : ''}.`,
    '',
    '## What failed',
    str(src.why || f.why, 600) || 'See the failing checks.',
    ...(f.kind === 'fix-timeout' ? ['', 'A fix session before this one pushed nothing. Do not repeat it: start from the log.'] : []),
    '',
    '## What to do',
    ...task,
    ...(str(log).trim() ? ['', '## The failing log (tail)', '```', str(log, 6000).trim(), '```'] : []),
    '',
    '## Rules',
    `- Push to this branch only: \`git push ${remote} HEAD:${branch}\`. Never push to ${base}. Never force-push. Never open, merge or close a PR.`,
    '- The lander sees your push, runs CI on it and merges the PR itself. A push is the only thing it waits for.',
    '- One session, no sub-agents. Opus or Fable only. Heavy steps (npm/vite builds, Playwright) go through `node framework/cli/agent-slots.mjs heavy -- <cmd>`.',
    '- Stay on the failure: no refactors, no unrelated changes.',
    '- If it cannot be fixed, push nothing and end the session; say why in your last message. The lander then stops and reports to Brett.',
  ].join('\n');
}

/**
 * Cut (or refresh) the fix worktree at the PR branch's newest head, detached: the session pushes `HEAD:<branch>`.
 * A worktree left by an earlier session is reset to the branch (what that session did not push is dropped).
 * → { ok, dir } | { ok: false, why }
 */
export function cutFixWorktree({ git, remote = 'origin', branch, dir }) {
  const ref = `${remote}/${branch}`;
  if (git(['rev-parse', '-q', '--verify', `refs/remotes/${ref}`]).code) return { ok: false, why: `${branch} is not on GitHub` };
  if (existsSync(join(dir, '.git'))) {
    const r = git(['checkout', '-q', '-f', '--detach', ref], { cwd: dir });
    if (r.code) return { ok: false, why: `worktree ${dir}: ${r.err.slice(-200)}` };
    git(['clean', '-qfd'], { cwd: dir });
    return { ok: true, dir };
  }
  git(['worktree', 'prune']);
  const r = git(['worktree', 'add', '-q', '--detach', dir, ref], { timeout: 300000 });
  return r.code ? { ok: false, why: `worktree ${dir}: ${r.err.slice(-200)}` } : { ok: true, dir };
}

/**
 * Start a fix session. → { exit, session, why, queued }: exit 0 = it started (or waits for a slot in the launcher's own
 * queue, which starts it by itself); anything else = it did not start, `why` says so in one line.
 */
export function defaultFixSession(s, { env = process.env, launcher = env.AXF_LANDER_FIX_LAUNCHER || join(s.repo, 'deploy', 'claude-headless.sh') } = {}) {
  return ({ git, b, f, branch, pr, log = '', n = 1, of = 2 }) => {
    const name = fixName(pr, n);
    const dir = fixWorktree(b.id, env);
    const cut = cutFixWorktree({ git, remote: s.remote, branch, dir });
    if (!cut.ok) return { exit: 1, session: '', why: cut.why };
    const notes = join(s.dataDir, 'fix'); mkdirSync(notes, { recursive: true });
    const brief = join(notes, `${name}.md`);
    // axf-data: not data (a host-local brief for one headless session; build state is in the builds store)
    const src = f.of?.kind ? f.of : f;
    const m = fixModel({ name, build: b.id, title: `Fix PR #${pr} so it can land: ${str(b.title || b.id, 120)}`, kind: src.kind, text: str(src.why || f.why, 600) }, { env });
    writeFileSync(brief, `${fixBrief({ build: b.id, title: b.title, pr, branch, base: s.base, remote: s.remote, f, log, n, of, worktree: dir, model: m.key })}\n`);
    const args = ['--name', name, '--brief', brief, '--log', `${name}.log`, '--', '--model', MODEL_IDS[m.key], ...CLAUDE_ARGS];
    // AXF_MODEL_TRIAGED: the gate already answered for this launch, so the launcher does not ask it again
    const e = { ...env, HOME: env.HOME || homedir() || '/root', AXF_SURFACE: 'lander', AXF_MODEL: m.key, AXF_MODEL_TRIAGED: '1', AXF_AGENT_JOB: 'land-build' };
    for (const k of ['AXF_BUILD_ID', 'AXF_BUILD_STEP', 'AXF_DISPATCH_TOKEN', 'AXF_AGENT_BOOKED']) delete e[k];
    const r = spawnSync('bash', [launcher, ...args], { cwd: dir, encoding: 'utf8', timeout: 120e3, env: e });
    const text = `${r.stdout || ''}\n${r.stderr || ''}`;
    const session = /started (axf-\S+) in/.exec(text)?.[1] ?? /queued at position \d+ \((hl-[a-z0-9-]+)/.exec(text)?.[1] ?? '';
    const queued = /queued at position/.test(text);
    if (r.status !== 0 || (!session && !queued)) return { exit: r.status || 1, session: '', why: str(text.trim().split('\n').filter(Boolean).pop() || r.error?.message || 'the launcher printed nothing', 300) };
    return { exit: 0, session, why: '', queued, worktree: dir, model: m.key };
  };
}

// ------------------------------------------------------------------ fix-pr@1: the session of a fix build (red CI)

/** The worktree a fix build's session works in: its own, on fix/<build>-<n> (removed when the fix build lands). */
export const fixPrWorktree = (fixId, env = process.env) => join(env.AXF_PIPELINE_WORKTREES || '/root/axf-builds', slug(fixId));

/**
 * Cut (or reuse) the fix build's worktree on its own branch, which fix-pr.mjs cut from main on GitHub. A worktree left
 * by an earlier session of the same attempt is kept as it is (the session carries on). → { ok, dir } | { ok: false, why }
 */
export function cutFixPrWorktree({ git, remote = 'origin', branch, dir }) {
  const ref = `${remote}/${branch}`;
  git(['fetch', '-q', remote, `+refs/heads/${branch}:refs/remotes/${ref}`], { timeout: 180000 });
  if (git(['rev-parse', '-q', '--verify', `refs/remotes/${ref}`]).code) return { ok: false, why: `${branch} is not on GitHub` };
  if (existsSync(join(dir, '.git'))) return { ok: true, dir };
  git(['worktree', 'prune']);
  const r = git(['worktree', 'add', '-q', '-B', branch, dir, ref], { timeout: 300000 });
  return r.code ? { ok: false, why: `worktree ${dir}: ${r.err.slice(-200)}` } : { ok: true, dir };
}

/** The fix brief's template (deploy/lander/fix-brief.md): `{{name}}` placeholders, filled by fixPrBrief. */
export const FIX_BRIEF_TEMPLATE = join(HERE, 'fix-brief.md');
let briefMemo;
const template = () => (briefMemo ??= readFileSync(FIX_BRIEF_TEMPLATE, 'utf8'));

/**
 * The brief of a fix build's session, pure (the template with its placeholders filled). It carries the original build
 * id, the failed head and the red checks with their log, and says where the session works: on fix/<build>-<n>, cut from
 * main, only the fix, no feature work.
 *   orig = the original build, fixId / branch / n = the fix build, head = the failed head, failing = the red checks,
 *   log = the failing log's tail, links = the original's fixPrs (earlier attempts), originalBranch = the build's branch
 */
export function fixPrBrief({ orig, fixId, branch, n = 1, head = '', failing = [], why = '', log = '', pr = 0, base = 'main', remote = 'origin', worktree = '', model = FIX_MODEL, links = [], originalBranch = '', text = template() }) {
  const red = (Array.isArray(failing) ? failing : []).map((x) => str(x, 200)).filter(Boolean);
  const before = (Array.isArray(links) ? links : []).filter((l) => l && Number(l.attempt) < n);
  const earlier = before.length
    ? ['', '## Earlier fix attempts (do not repeat them)', ...before.map((l) => `- Attempt ${l.attempt}: \`${l.build}\`${l.pr ? ` (PR #${l.pr})` : ''} on \`${l.branch}\`: ${l.state === 'ci-red' ? 'its CI run was red; the PR was closed' : l.state === 'fix-landed' ? 'landed, and the build was still red on top of it' : l.state}.`), ''].join('\n')
    : '';
  const fill = {
    title: str(orig?.title || orig?.id, 160), original: str(orig?.id, 80), fixBuild: fixId, attempt: String(n), branch, base, remote,
    prLine: pr ? ` (PR #${pr})` : '', failedHead: str(head, 64) || '(unknown head)', worktree: worktree || '(this folder)',
    originalBranch: str(originalBranch || orig?.branch, 200) || `the branch of ${str(orig?.id, 80)}`,
    model: (MODEL_LABELS[modelKey(model)] ?? MODEL_LABELS[FIX_MODEL]).split(' ')[0], said: FIX_RULE_SAID,
    failedChecks: red.length ? red.map((x) => `- ${x}`).join('\n') : '- (not named: see the log)',
    why: str(why, 600), earlier, log: str(log, 6000).trim() || '(GitHub did not hand over the log: read the run on the failed head)',
  };
  // one pass: a value that itself holds `{{…}}` (a log line) is never filled again
  return text.replace(/\{\{([a-zA-Z]+)\}\}/g, (m, k) => (k in fill ? fill[k] : m));
}

/**
 * The expected-state file hears about the fix build before its session starts (expected-state@1: every launcher says
 * what it starts, and why, first). → { ok, why }. AXF_LANDER_EXPECTED_STATE=off skips it (tests, a host without it).
 */
export function expectFixBuild(s, { fixId, why, env = process.env } = {}) {
  if (env.AXF_LANDER_EXPECTED_STATE === 'off') return { ok: true, skipped: true, why: '' };
  const cli = join(s.repo, 'deploy', 'expected-state', 'expected-state.mjs');
  if (!existsSync(cli)) return { ok: true, skipped: true, why: '' };
  const r = spawnSync(process.execPath, [cli, 'launch', fixId, '--why', str(why, 400), '--by', 'lander', '--json'], { cwd: s.repo, encoding: 'utf8', timeout: 30000, env });
  return r.status === 0 ? { ok: true, why: '' } : { ok: false, why: str((r.stderr || r.stdout || '').trim().split('\n').filter(Boolean).pop() || r.error?.message || `expected-state exited ${r.status}`, 300) };
}

/**
 * Start the session of a fix build (fix-pr@1). → { exit, session, why, queued, worktree, model }: exit 0 = it started (or
 * waits for a slot in the launcher's own queue). The session is named after the fix build (`fix-<build>-<n>`, tmux
 * `axf-fix-…`), in a worktree on fix/<build>-<n>: the launcher's hand-build hooks carry the record on from there (the
 * session running = `building`; ended cleanly with commits = pushed, `build-complete`, over to the lander).
 * Before anything starts the expected-state file is told (`expected-state.mjs launch <fix build> --why …`); a launch it
 * cannot record does not start.
 */
export function defaultFixPrSession(s, { env = process.env, launcher = env.AXF_LANDER_FIX_LAUNCHER || join(s.repo, 'deploy', 'claude-headless.sh') } = {}) {
  return ({ git, orig, fix, branch, n = 1, head = '', failing = [], why = '', log = '', pr = 0 }) => {
    const fixId = str(fix?.id, 80) || fixBuildId(orig.id, n);
    const dir = fixPrWorktree(fixId, env);
    const cut = cutFixPrWorktree({ git, remote: s.remote, branch, dir });
    if (!cut.ok) return { exit: 1, session: '', why: cut.why };
    const m = fixModel({ name: fixId, build: fixId, title: `Fix CI: ${str(orig.title || orig.id, 120)}`, kind: 'ci-red', text: str(why, 600) }, { env });
    const notes = join(s.dataDir, 'fix'); mkdirSync(notes, { recursive: true });
    const brief = join(notes, `${fixId}.md`);
    // axf-data: not data (a host-local brief for one headless session; build state is in the builds store)
    writeFileSync(brief, `${fixPrBrief({ orig, fixId, branch, n, head, failing, why, log, pr, base: s.base, remote: s.remote, worktree: dir, model: m.key, links: orig.fixPrs || [], originalBranch: [...new Set([orig.branch, ...(orig.steps || []).map((x) => x?.branch), `lander/${orig.id}`].filter(Boolean))].slice(0, 6).join('`, `') })}\n`);
    const said = expectFixBuild(s, { fixId, why: `lander: fix attempt ${n} for ${orig.id}${pr ? ` (PR #${pr})` : ''}: its one CI run was red on ${str(head, 9) || 'its head'}; the fix goes out as its own PR on ${branch}`, env });
    if (!said.ok) return { exit: 1, session: '', why: `expected-state was not updated (${said.why}): nothing starts unannounced` };
    const args = ['--name', fixId, '--brief', brief, '--log', `${fixId}.log`, '--priority', 'urgent', '--', '--model', MODEL_IDS[m.key], ...CLAUDE_ARGS];
    // a hand build's launch: no build id, step or dispatch token of the lander's goes with it (the launcher files and
    // ends the record by the session's name). AXF_MODEL_TRIAGED: the gate already answered for this launch
    const e = { ...env, HOME: env.HOME || homedir() || '/root', AXF_SURFACE: 'lander', AXF_MODEL: m.key, AXF_MODEL_TRIAGED: '1', AXF_AGENT_JOB: 'land-build', AXF_ACTOR: 'lander' };
    for (const k of ['AXF_BUILD_ID', 'AXF_BUILD_STEP', 'AXF_DISPATCH_TOKEN', 'AXF_AGENT_BOOKED', 'AXF_SESSION']) delete e[k];
    const r = spawnSync('bash', [launcher, ...args], { cwd: dir, encoding: 'utf8', timeout: 180e3, env: e });
    const out = `${r.stdout || ''}\n${r.stderr || ''}`;
    const session = /started (axf-\S+) in/.exec(out)?.[1] ?? /queued at position \d+ \(([A-Za-z0-9._-]+)/.exec(out)?.[1] ?? '';
    const queued = /queued at position/.test(out);
    if (r.status !== 0 || (!session && !queued)) return { exit: r.status || 1, session: '', why: str(out.trim().split('\n').filter(Boolean).pop() || r.error?.message || 'the launcher printed nothing', 300) };
    return { exit: 0, session, why: '', queued, worktree: dir, model: m.key, brief };
  };
}

/**
 * A fix build is over (landed, or closed because its CI run was red): the expected-state file is told (`finish`), and
 * its worktree and local branch go. Best effort, never throws: → { ok, why }.
 */
export function defaultFixEnd(s, { env = process.env } = {}) {
  return ({ git, id, why = '' }) => {
    const out = { ok: true, why: '' };
    try {
      const cli = join(s.repo, 'deploy', 'expected-state', 'expected-state.mjs');
      if (env.AXF_LANDER_EXPECTED_STATE !== 'off' && existsSync(cli)) {
        const r = spawnSync(process.execPath, [cli, 'finish', id, '--why', str(why, 400) || `lander: fix build ${id} is over`, '--by', 'lander', '--json'], { cwd: s.repo, encoding: 'utf8', timeout: 30000, env });
        if (r.status !== 0) { out.ok = false; out.why = str((r.stderr || r.stdout || '').trim().split('\n').filter(Boolean).pop(), 300); }
      }
      const dir = fixPrWorktree(id, env);
      if (git && existsSync(join(dir, '.git'))) { git(['worktree', 'remove', '--force', dir]); git(['worktree', 'prune']); }
    } catch (e) { out.ok = false; out.why = str(e.message, 300); }
    return out;
  };
}

