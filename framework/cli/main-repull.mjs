#!/usr/bin/env node
/**
 * main-repull — a build merges the patched main before it continues (main-hold@1; build ci-skip-gate, Brett,
 * Nov 28 2026: "Once main is patched, every open build and branch re-pulls (merges) main before it continues building
 * or lands.").
 *
 * Whether a build owes the merge is the hold's answer (framework/cli/main-hold.mjs `repull-needed <build>`, exit 4 =
 * owed); this file only asks, does the git work in the build's worktree and reports back (`repulled <build>`).
 * A checkout without main-hold.mjs has no hold: nothing is owed there.
 *
 *   node framework/cli/main-repull.mjs check <build> [--worktree <dir>] [--step <id>] [--json]
 *        exit 0 = nothing owed, 4 = this build merges main first (the reason is printed)
 *   node framework/cli/main-repull.mjs apply <build> [--worktree <dir>] [--step <id>] [--json]
 *        when the merge is owed: `git fetch origin main`, `git merge origin/main` into the branch checked out in the
 *        worktree (default: the current folder), then `main-hold.mjs repulled <build>`.
 *        exit 0 = merged, already merged, or nothing owed
 *        exit 5 = the merge stopped on conflicts. It is left in progress in the worktree, the build gets a note, and
 *                 stdout is the paragraph the session's brief starts with ("Resolve the merge of main first. …").
 *                 The same answer comes back while that merge is unfinished; once the session has committed it, the
 *                 next `apply` finds main merged and records it.
 *        exit 1 = the merge could not be tried (no git worktree, fetch failed, git refused); nothing is recorded
 *
 * deploy/claude-headless.sh runs `apply` before it starts or resumes a session on an existing build branch.
 *
 * Step worktrees (Pipeline 2.0): the hold keeps one "merged" mark per build, but every step of a build has its own
 * worktree. With --step, a worktree that does not contain the patched commit still merges main after a sibling step
 * has put the build's mark down.
 *
 * Environment:
 *   AXF_MAIN_REPULL_HOLD     the main-hold CLI to ask (default: main-hold.mjs next to this file; tests)
 *   AXF_MAIN_REPULL_ORCH     the orchestrator CLI the conflict note goes through (`act note <build> <text>`);
 *                            `off` = no note (default: the build-orchestrator plugin's orchestrator.mjs)
 *   AXF_MAIN_REPULL_REMOTE   the remote (default origin) · AXF_MAIN_REPULL_MAIN the branch on it (default main)
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');

/** `check`: the merge is owed (the same code as main-hold's `repull-needed`). */
export const EXIT_NEEDED = 4;
/** `apply`: the merge of main stopped on conflicts and waits for the session. */
export const EXIT_CONFLICT = 5;
/** The words the session's brief starts with after a conflict. */
export const RESOLVE_FIRST = 'Resolve the merge of main first.';

const str = (v, n = 300) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const holdCli = (env) => (env.AXF_MAIN_REPULL_HOLD ? resolve(env.AXF_MAIN_REPULL_HOLD) : join(HERE, 'main-hold.mjs'));
const orchCli = (env) => {
  if (env.AXF_MAIN_REPULL_ORCH === 'off') return '';
  return env.AXF_MAIN_REPULL_ORCH ? resolve(env.AXF_MAIN_REPULL_ORCH) : join(REPO, 'apps/console-web/plugins/build-orchestrator/orchestrator.mjs'); // axf-plugin:build-orchestrator
};
const remoteOf = (env) => env.AXF_MAIN_REPULL_REMOTE || 'origin';
const mainOf = (env) => env.AXF_MAIN_REPULL_MAIN || 'main';

function git(dir, args, { env = process.env, timeout = 120e3 } = {}) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: { ...env, GIT_TERMINAL_PROMPT: '0' }, timeout });
  return { ok: r.status === 0, status: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
const lastLine = (s) => str((s || '').split('\n').filter(Boolean).pop() || '', 400);

/** Run the main-hold CLI. → { missing } | { status, json, text } */
function hold(args, { env = process.env } = {}) {
  const cli = holdCli(env);
  if (!existsSync(cli)) return { missing: true };
  const r = spawnSync(process.execPath, [cli, ...args, '--json'], { encoding: 'utf8', env, timeout: 60e3 });
  let json = null;
  try { json = JSON.parse((r.stdout || '').trim().split('\n').pop() || 'null'); } catch { json = null; }
  return { status: r.status, json, text: lastLine(r.stderr) || lastLine(r.stdout) };
}

/** The worktree as git sees it. → { ok, dir, branch, merging } | { ok: false, error } */
export function worktreeOf(dir, { env = process.env } = {}) {
  const at = resolve(dir || process.cwd());
  if (!existsSync(at)) return { ok: false, error: `no folder ${at}` };
  const top = git(at, ['rev-parse', '--show-toplevel'], { env });
  if (!top.ok) return { ok: false, error: `${at} is not a git worktree` };
  const branch = git(at, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { env });
  const merging = git(at, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], { env }).ok;
  return { ok: true, dir: top.out, branch: branch.ok ? branch.out : '', merging };
}

const contains = (dir, sha, env) => git(dir, ['merge-base', '--is-ancestor', sha, 'HEAD'], { env }).status;

/**
 * Does this build merge main before it goes on?
 * → { needed, reason, patchedSha, hold: 'ok' | 'missing' | 'error', error }
 * `worktree` (a folder) names the branch for the hold and, with `step`, lets the answer see what the hold cannot: a
 * sibling step's mark does not cover a step worktree that lacks the patched commit.
 */
export function check(build, { worktree = '', step = '', env = process.env } = {}) {
  const id = str(build, 200).trim();
  if (!id) throw usage('check <build>');
  const wt = worktree ? worktreeOf(worktree, { env }) : null;
  const args = ['repull-needed', id];
  if (wt?.ok && wt.branch) args.push('--branch', wt.branch);
  const h = hold(args, { env });
  if (h.missing) return { needed: false, reason: '', patchedSha: '', hold: 'missing', error: '' };
  if (h.status !== 0 && h.status !== EXIT_NEEDED) return { needed: false, reason: '', patchedSha: '', hold: 'error', error: h.text || `main-hold exit ${h.status}` };
  const patchedSha = /^[0-9a-f]{7,64}$/.test(str(h.json?.patchedSha)) ? h.json.patchedSha : '';
  let needed = h.status === EXIT_NEEDED;
  let reason = needed ? str(h.json?.reason, 400) || 'Main was patched: merge main into this branch before it continues or lands.' : '';
  if (!needed && step && wt?.ok && patchedSha && contains(wt.dir, patchedSha, env) === 1) {
    needed = true;
    reason = `Main was patched (${patchedSha.slice(0, 9)}) and the worktree of step ${str(step, 60)} does not contain it yet.`;
  }
  return { needed, reason, patchedSha, hold: 'ok', error: '' };
}

/** One note on the orchestrator build; never fails the caller. */
function note(build, text, { env = process.env } = {}) {
  const cli = orchCli(env);
  if (!cli || !existsSync(cli)) return false;
  const r = spawnSync(process.execPath, [cli, 'act', 'note', build, text], { encoding: 'utf8', env, timeout: 60e3 });
  return r.status === 0;
}

const conflictFiles = (dir, env) => git(dir, ['diff', '--name-only', '--diff-filter=U'], { env }).out.split('\n').filter(Boolean);

function conflict(id, wt, files, env, { repeat = false } = {}) {
  const ref = `${remoteOf(env)}/${mainOf(env)}`;
  const shown = files.slice(0, 20).join(', ') + (files.length > 20 ? ` and ${files.length - 20} more` : '');
  const what = files.length ? `stopped on conflicts in ${shown}` : 'is still unfinished in the worktree';
  const noted = note(id, `Re-pull of main ${files.length ? `stopped on a merge conflict (${shown})` : 'is unfinished'}${wt.branch ? ` on ${wt.branch}` : ''}: the session resolves the merge of main first.`, { env });
  const brief = `${RESOLVE_FIRST} Main was patched after a CI skip, and every open build merges it before it continues. `
    + `\`git merge ${ref}\` ${what} (worktree ${wt.dir}${wt.branch ? `, branch ${wt.branch}` : ''}). `
    + `Resolve ${files.length ? 'them' : 'it'}, conclude the merge with \`git commit --no-edit\`, then run `
    + `\`node framework/cli/main-repull.mjs apply ${id} --worktree .\` so the merge is on record. Only then go on with the rest of this brief.`;
  return { ok: false, code: EXIT_CONFLICT, state: 'conflict', build: id, worktree: wt.dir, branch: wt.branch, files, repeat, noted, brief, line: brief };
}

/**
 * Merge the patched main into the build's branch in its worktree and tell the hold.
 * → { ok, code, state: 'not-needed' | 'merged' | 'up-to-date' | 'conflict' | 'held' | 'failed', line, … }
 * `held`: main's head is not green (main-hold `blocks pulling`), so nothing was merged; the next launch asks again.
 */
export function apply(build, { worktree = '', step = '', env = process.env } = {}) {
  const id = str(build, 200).trim();
  if (!id) throw usage('apply <build> [--worktree <dir>]');
  const dir = worktree || process.cwd();
  const c = check(id, { worktree: dir, step, env });
  const base = { build: id, hold: c.hold };
  if (c.hold === 'error') return { ...base, ok: false, code: 1, state: 'failed', line: `re-pull not tried: main-hold did not answer (${c.error})` };
  if (!c.needed) return { ...base, ok: true, code: 0, state: 'not-needed', line: c.hold === 'missing' ? 'no re-pull owed (no main-hold in this checkout)' : 'no re-pull owed' };

  const wt = worktreeOf(dir, { env });
  if (!wt.ok) return { ...base, ok: false, code: 1, state: 'failed', line: `re-pull not tried: ${wt.error}` };
  Object.assign(base, { worktree: wt.dir, branch: wt.branch });
  if (!wt.branch) return { ...base, ok: false, code: 1, state: 'failed', line: `re-pull not tried: ${wt.dir} is on a detached HEAD, not on the build's branch` };
  if (wt.merging) return { ...base, ...conflict(id, wt, conflictFiles(wt.dir, env), env, { repeat: true }) };

  const remote = remoteOf(env); const main = mainOf(env); const ref = `${remote}/${main}`;
  const fetched = git(wt.dir, ['fetch', '--quiet', remote, `+refs/heads/${main}:refs/remotes/${ref}`], { env, timeout: 300e3 });
  if (!fetched.ok) return { ...base, ok: false, code: 1, state: 'failed', line: `re-pull not tried: git fetch ${remote} ${main} failed (${lastLine(fetched.err) || `exit ${fetched.status}`})` };
  const before = git(wt.dir, ['rev-parse', 'HEAD'], { env }).out;
  const mainSha = git(wt.dir, ['rev-parse', ref], { env }).out;
  // main is checked before it is pulled (Brett, Dec 6 2026): the commit just fetched has a green CI run, or nothing is merged
  const gate = hold(['blocks', 'pulling', '--build', id, ...(mainSha ? ['--sha', mainSha] : [])], { env });
  if (!gate.missing && gate.status === EXIT_NEEDED) return { ...base, ok: false, code: 1, state: 'held', mainSha, line: `re-pull not done: ${str(gate.json?.reason, 300) || 'main is not green'}` };
  const merged = git(wt.dir, ['merge', '--no-edit', '-m', `Merge ${ref} into ${wt.branch} (re-pull after main was patched)`, ref], { env, timeout: 300e3 });
  if (!merged.ok) {
    const files = conflictFiles(wt.dir, env);
    const stillMerging = git(wt.dir, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], { env }).ok;
    if (files.length || stillMerging) return { ...base, mainSha, ...conflict(id, wt, files, env) };
    return { ...base, ok: false, code: 1, state: 'failed', mainSha, line: `re-pull failed: git merge ${ref} was refused (${lastLine(merged.err) || lastLine(merged.out) || `exit ${merged.status}`})` };
  }
  const head = git(wt.dir, ['rev-parse', 'HEAD'], { env }).out;
  const told = hold(['repulled', id], { env });
  const recorded = !told.missing && told.status === 0;
  const state = head === before ? 'up-to-date' : 'merged';
  const line = `${state === 'merged' ? `merged ${ref} (${mainSha.slice(0, 9)}) into ${wt.branch}` : `${wt.branch} already contains ${ref} (${mainSha.slice(0, 9)})`}`
    + (recorded ? '' : ` · not recorded on the hold (${told.missing ? 'main-hold is missing' : told.text || `exit ${told.status}`})`);
  return { ...base, ok: true, code: 0, state, mainSha, head, recorded, line };
}

const USAGE = 'check <build> [--worktree <dir>] [--step <id>] | apply <build> [--worktree <dir>] [--step <id>]   [--json]';
function usage(msg) { const e = new Error(`usage: main-repull.mjs ${msg}`); e.code = 2; return e; }

function parse(argv) {
  const f = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { f._.push(a); continue; }
    const [k, v] = a.slice(2).split(/=(.*)/s);
    if (v !== undefined) f[k] = v;
    else if (['worktree', 'step'].includes(k) && i + 1 < argv.length) { f[k] = argv[i + 1]; i += 1; } else f[k] = true;
  }
  return f;
}

/** Run one command. → the exit code. `out` prints a line. */
export function main(argv, { env = process.env, out = (l) => console.log(l) } = {}) {
  const f = parse(argv);
  const [cmd, build] = f._;
  const opts = { worktree: typeof f.worktree === 'string' ? f.worktree : '', step: typeof f.step === 'string' ? f.step : '', env };
  const say = (obj, plain) => out(f.json ? JSON.stringify(obj) : plain);
  if (cmd === 'check') {
    if (!build) throw usage('check <build> [--worktree <dir>] [--step <id>]');
    const r = check(build, opts);
    say(r, r.needed ? `yes: ${r.reason}` : r.hold === 'error' ? `no (main-hold did not answer: ${r.error})` : 'no');
    return r.hold === 'error' ? 1 : r.needed ? EXIT_NEEDED : 0;
  }
  if (cmd === 'apply') {
    if (!build) throw usage('apply <build> [--worktree <dir>] [--step <id>]');
    const r = apply(build, opts);
    say(r, r.line);
    return r.code;
  }
  throw usage(USAGE);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) {
    if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: false, error: str(e.message, 300) }));
    console.error(`main-repull: ${e.message}`);
    process.exitCode = e.code === 2 ? 2 : 1;
  }
}
