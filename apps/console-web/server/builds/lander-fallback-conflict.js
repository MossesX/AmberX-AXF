/**
 * Lander fallback: the conflict fix session.
 *
 * When the lander's fallback path merges a build's step branches (claude/<build>--sN) into land/<build> and one merge
 * stops on conflicts, the merge is left in progress in the land worktree and handed to a headless fix session. The
 * session runs in that worktree, resolves the listed files keeping both sides' intent and finishes the merge commit.
 * It never pushes: the lander pushes land/<build> itself once every step branch is merged.
 *
 * The session is started through the same launcher every pipeline fix session uses: deploy/claude-headless.sh (an
 * agent slot, a worker login, the console's Terminal), on the model the VPS triage gate assigns to lander fixes
 * (`fixModel` from deploy/lander/fix-session.mjs). Its name is lander-conflict-<build>-<n>: no `--`, no build id
 * env, so the dispatch gate does not take it for a build launch.
 *
 * resolveConflict waits for the session's session-end event (AXF_HEADLESS_DIR/events.jsonl) up to a timeout, then
 * checks the worktree itself: no unmerged paths, no merge in progress, no conflict markers left in the listed files,
 * nothing of them left uncommitted, and HEAD is a merge commit that contains the step branch. It never throws.
 *
 * Environment: AXF_LANDER_FIX_LAUNCHER (the launcher, default deploy/claude-headless.sh), AXF_HEADLESS_DIR (default
 * /var/tmp/axf-headless), AXF_LANDER_CONFLICT_TIMEOUT_MIN (default 45).
 */
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixModel } from '../../../../deploy/lander/fix-session.mjs';
import { MODEL_IDS } from '../../../../framework/core/model-policy.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
export const TIMEOUT_MIN = 45;
export const POLL_SEC = 15;
const CLAUDE_ARGS = ['--permission-mode', 'acceptEdits', '--allowedTools', 'Bash', 'Edit', 'Write', 'MultiEdit', 'Read', 'Grep', 'Glob'];
const str = (v, n = 300) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const slug = (v) => str(v, 60).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const MARKER = /^(<{7}(?: |$)|={7}$|>{7}(?: |$)|\|{7}(?: |$))/m;

/** The session's name: lander-conflict-<build>-<n>. Never `--`, so it is never read as a build step. */
export const conflictName = (buildId, n = 1) => `lander-conflict-${slug(buildId) || 'build'}-${Math.max(1, Number(n) || 1)}`;

/** The session's brief, pure. */
export function conflictBrief({ buildId, worktree, branch, stepBranch, files = [] }) {
  const list = files.length ? files.map((f) => `- \`${f}\``) : ['- (run `git diff --name-only --diff-filter=U` to list them)'];
  return [
    `# Resolve the merge of \`${stepBranch}\` into \`${branch}\``,
    '',
    `Build \`${buildId}\`. The lander's fallback is combining this build's step branches into \`${branch}\` and the merge of \`${stepBranch}\` stopped on conflicts. You run headless; nobody is watching.`,
    `Worktree: ${worktree} (the merge is in progress here; do not start a new one).`,
    '',
    '## Conflicted files',
    ...list,
    '',
    '## What to do',
    '- Resolve every conflicted file above. Keep both steps\' intent: each step of the build added its own work, so combine them; never drop one side to make the conflict go away.',
    '- Remove every conflict marker, `git add` each resolved file, then run the tests of the files you touched.',
    '- Finish the merge commit with `git commit --no-edit` (a merge commit, not a new branch, not a rebase).',
    '',
    '## Rules',
    `- Do not push. Do not open, merge or close a PR. Never touch main. The lander pushes \`${branch}\` itself.`,
    '- Never `git merge --abort`, reset or rebase: that throws the merge away.',
    '- Stay on the conflict: no refactors, no unrelated changes.',
    '- One session, no sub-agents. Heavy steps (npm/vite builds, Playwright) go through `node framework/cli/agent-slots.mjs heavy -- <cmd>`.',
    '- If it cannot be resolved, leave the merge as it is and end the session; say why in your last message.',
  ].join('\n');
}

/** A git runner in `cwd`. → { code, out, err } */
export function makeGit(cwd) {
  return (args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60e3 });
    return { code: r.status ?? 1, out: (r.stdout || '').trim(), err: (r.stderr || r.error?.message || '').trim() };
  };
}

/**
 * Start the session through deploy/claude-headless.sh in the worktree. → { ok, session, name, queued } | { ok: false, why }
 */
export function launchSession({ buildId, worktree, branch, stepBranch, files, n = 1 }, { env = process.env } = {}) {
  const launcher = env.AXF_LANDER_FIX_LAUNCHER || join(REPO, 'deploy', 'claude-headless.sh');
  const name = conflictName(buildId, n);
  // the brief sits outside the worktree: it is never committed with the merge
  const notes = join(env.AXF_LANDER_DATA || join(tmpdir(), 'axf-lander'), 'conflict');
  mkdirSync(notes, { recursive: true });
  const brief = join(notes, `${name}.md`);
  writeFileSync(brief, `${conflictBrief({ buildId, worktree, branch, stepBranch, files })}\n`);
  const m = fixModel({ name, build: buildId, title: `Resolve the merge of ${stepBranch} into ${branch}`, kind: 'clash', text: `conflicts in ${files.join(', ')}` }, { env });
  const args = ['--name', name, '--brief', brief, '--log', join(notes, `${name}.log`), '--', '--model', MODEL_IDS[m.key], ...CLAUDE_ARGS];
  const e = { ...env, HOME: env.HOME || homedir() || '/root', AXF_SURFACE: 'lander', AXF_MODEL: m.key, AXF_MODEL_TRIAGED: '1', AXF_AGENT_JOB: 'feature-build' };
  for (const k of ['AXF_BUILD_ID', 'AXF_BUILD_STEP', 'AXF_DISPATCH_TOKEN', 'AXF_AGENT_BOOKED', 'AXF_SESSION']) delete e[k];
  const r = spawnSync('bash', [launcher, ...args], { cwd: worktree, encoding: 'utf8', timeout: 180e3, env: e });
  const text = `${r.stdout || ''}\n${r.stderr || ''}`;
  const queued = /queued at position/.test(text);
  const session = /started (axf-\S+) in/.exec(text)?.[1] ?? /queued at position \d+ \(([A-Za-z0-9._-]+)/.exec(text)?.[1] ?? '';
  if (r.status !== 0 || !session) return { ok: false, name, why: str(text.trim().split('\n').filter(Boolean).pop() || r.error?.message || 'the launcher printed nothing') };
  return { ok: true, session, name, queued, model: m.key };
}

/** The tail of a file (the events log grows without bound). */
function tail(file, bytes = 1 << 20) {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally { closeSync(fd); }
}

/** The session-end event of the session named `name` since `since` (ms), or null. */
export function sessionEnd(name, since, { env = process.env } = {}) {
  const file = join(env.AXF_HEADLESS_DIR || '/var/tmp/axf-headless', 'events.jsonl');
  if (!existsSync(file)) return null;
  let hit = null;
  for (const line of tail(file).split('\n')) {
    if (!line.includes('"session-end"') || !line.includes(name)) continue;
    try {
      const ev = JSON.parse(line);
      if (ev.event === 'session-end' && ev.name === name && (Date.parse(ev.at) || 0) >= since) hit = ev;
    } catch { /* a torn line */ }
  }
  return hit;
}

/**
 * Wait until the session ends or the timeout passes. → { done: true, exit, kind } | { done: false } (timed out)
 */
export async function waitForSession({ name, since, timeoutMs, pollMs = POLL_SEC * 1000 }, { env = process.env, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const until = now() + timeoutMs;
  for (;;) {
    const ev = sessionEnd(name, since, { env });
    if (ev) return { done: true, exit: Number.isInteger(ev.exit) ? ev.exit : null, kind: ev.kind || '' };
    if (now() >= until) return { done: false };
    await sleep(Math.min(pollMs, Math.max(0, until - now())));
  }
}

/**
 * Check the worktree after the session. → { ok: true } | { ok: false, why }
 */
export function verifyMerge({ worktree, stepBranch, files = [] }, { git = makeGit(worktree) } = {}) {
  const unmerged = git(['diff', '--name-only', '--diff-filter=U']);
  if (unmerged.code) return { ok: false, why: `git diff: ${str(unmerged.err, 200)}` };
  if (unmerged.out) return { ok: false, why: `unmerged paths left: ${unmerged.out.split('\n').join(', ')}` };
  if (git(['ls-files', '-u']).out) return { ok: false, why: 'the index still holds unmerged entries' };
  if (!git(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).code) return { ok: false, why: 'the merge is still in progress: no merge commit' };
  const marked = [];
  for (const f of files) {
    const p = join(worktree, f);
    if (!existsSync(p)) continue; // resolved by deleting it
    try { if (MARKER.test(readFileSync(p, 'utf8'))) marked.push(f); } catch { marked.push(f); }
  }
  if (marked.length) return { ok: false, why: `conflict markers left in ${marked.join(', ')}` };
  if (files.length) {
    const dirty = git(['status', '--porcelain', '--', ...files]);
    if (dirty.out) return { ok: false, why: `resolved files not committed: ${dirty.out.split('\n').map((l) => l.slice(3)).join(', ')}` };
  }
  const parents = git(['rev-list', '--parents', '-n', '1', 'HEAD']);
  if (parents.code || parents.out.split(/\s+/).length < 3) return { ok: false, why: 'HEAD is not a merge commit' };
  if (git(['merge-base', '--is-ancestor', stepBranch, 'HEAD']).code) return { ok: false, why: `${stepBranch} is not merged into HEAD` };
  return { ok: true };
}

/**
 * Resolve a conflicted step-branch merge with a headless fix session. Never throws.
 * → { resolved: boolean, sessionId: string, error?: string }
 *
 * deps (all injectable for tests): launch, wait, verify, env, timeoutMs, now, sleep, n (this conflict's session number).
 */
export async function resolveConflict({ buildId, worktree, branch, stepBranch, files = [] } = {}, deps = {}) {
  let sessionId = '';
  try {
    if (!buildId || !worktree || !branch || !stepBranch) return { resolved: false, sessionId, error: 'buildId, worktree, branch and stepBranch are required' };
    if (!existsSync(worktree)) return { resolved: false, sessionId, error: `worktree ${worktree} does not exist` };
    const env = deps.env || process.env;
    const list = (Array.isArray(files) ? files : []).map((f) => str(f, 500)).filter(Boolean);
    const timeoutMs = deps.timeoutMs ?? (Number(env.AXF_LANDER_CONFLICT_TIMEOUT_MIN) || TIMEOUT_MIN) * 60e3;
    const now = deps.now || Date.now;
    const launch = deps.launch || launchSession;
    const wait = deps.wait || waitForSession;
    const verify = deps.verify || verifyMerge;
    const since = now();
    const started = await launch({ buildId, worktree, branch, stepBranch, files: list, n: deps.n || 1 }, { env });
    sessionId = str(started?.session);
    if (!started?.ok) return { resolved: false, sessionId, error: `fix session did not start: ${str(started?.why) || 'unknown'}` };
    const name = started.name || conflictName(buildId, deps.n || 1);
    const ended = await wait({ name, session: sessionId, since, timeoutMs }, { env, now, sleep: deps.sleep });
    if (!ended?.done) return { resolved: false, sessionId, error: `fix session timed out after ${Math.round(timeoutMs / 60e3)} min` };
    if (ended.exit != null && ended.exit !== 0) return { resolved: false, sessionId, error: `fix session failed (exit ${ended.exit}${ended.kind ? `, ${ended.kind}` : ''})` };
    const v = await verify({ worktree, stepBranch, files: list }, deps.git ? { git: deps.git } : {});
    return v?.ok ? { resolved: true, sessionId } : { resolved: false, sessionId, error: str(v?.why) || 'the merge could not be verified' };
  } catch (e) {
    return { resolved: false, sessionId, error: `resolveConflict: ${str(e?.message || e)}` };
  }
}
