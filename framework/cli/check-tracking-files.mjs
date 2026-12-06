#!/usr/bin/env node
/* axf-check@1 {"id":"tracking-files","command":"node framework/cli/check-tracking-files.mjs","applies":["_claude/builds/store.json","_claude/builds/origins.json","_claude/builds/journal/*.jsonl","framework/plan/pending.json","framework/plan/build-queue.json"],"rules":[{"text":"A PR branch never changes a tracking file (tracking-paths@1, framework/core/tracking-paths.mjs). Only builds-live status commits ([skip ci], only _claude/ files) may touch one; removing one is allowed. The builds store is a tracking file.","pattern":"_claude/builds/store.json"},{"text":"The build origins file is a tracking file: a build branch never changes it.","pattern":"_claude/builds/origins.json"},{"text":"Build journal parts are tracking files: a build branch never changes them.","pattern":"_claude/builds/journal/*.jsonl"},{"text":"The pending list and build-queue exports are tracking files: a build branch never changes them.","pattern":"framework/plan/{pending,build-queue}.json"}],"generates":[]} */
/**
 * CI guard (build stop-auto-lander-committing-tracking s11): a PR branch may not change tracking files
 * (framework/core/tracking-paths.mjs, tracking-paths@1: the builds store, orchestrator exports, origins, journal parts,
 * pending and build-queue exports). They carry live build status; builds-live publishes them on main as status-only
 * `[skip ci]` commits and the hub keeps the live copy. A build branch that carries them drags stale status into main
 * when it merges (PR 733: green → red).
 *
 *   node framework/cli/check-tracking-files.mjs [--base <ref>] [--head <ref>] [--json]
 *
 * Looks at what the branch changes against its merge-base with the base ref (so main merged in never counts). A
 * tracking file the branch changed fails unless every commit of the branch that touched it is a builds-live status
 * commit (`[skip ci]`, only _claude/ files). Removing a tracking file (the journal leaving git) is allowed.
 * On main itself, or without a base, there is nothing to compare: it passes and says so.
 *
 * The base is `--base <ref>`, else `AXF_CI_BASE`, else `origin/$GITHUB_BASE_REF`, else `origin/main`. It must already
 * be fetched: this script never fetches, deepens or unshallows, and reads only the history the clone has, so it is
 * correct on a shallow (`fetch-depth: N`) or partial (`filter: blob:none`) clone:
 *   - merge-base in the clone: the exact branch diff, merge-base against head. A commit at the shallow boundary has no
 *     parent to diff against, so it is never named and never excuses a file as a status commit.
 *   - merge-base cut off by the shallow boundary: a two-dot diff against the base tip, with a one-line notice on stderr.
 *     That diff also shows what the base changed since the branch was cut, so a file only fails when a commit the
 *     clone has (base..head, parents present) changed it; the rest cannot be pinned on the branch and pass.
 *   - head is a merge commit whose parents are cut off but one of them is the base tip (a depth-1 checkout of a PR
 *     merge ref): base tip against head is the exact branch diff, and every tracking file it changes fails.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTracking, trackingEntry, trackingPathspecs } from '../core/tracking-paths.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const STATUS_MARK = '[skip ci]';

const git = (args, cwd = ROOT) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }); return { code: r.status ?? 1, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() }; };

/** Is a commit a builds-live status commit: `[skip ci]` in its subject and only _claude/ files? */
export function isStatusCommit(subject, files) {
  return String(subject || '').includes(STATUS_MARK) && Array.isArray(files) && files.length > 0 && files.every((f) => /^_claude\//.test(f));
}

/**
 * The verdict from plain data (no git): `changed` = [{ status: 'M'|'A'|'D'|…, path }], `commitsOf(path)` =
 * [{ sha, subject, files }] (the branch's non-merge commits that touched it). → { ok, offending: [{ path, id, commits }] }
 */
export function verdict(changed, commitsOf) {
  const offending = [];
  for (const c of changed || []) {
    if (!isTracking(c.path) || c.status.startsWith('D')) continue;
    const bad = (commitsOf(c.path) || []).filter((x) => !isStatusCommit(x.subject, x.files));
    if (bad.length || !(commitsOf(c.path) || []).length) offending.push({ path: c.path, id: trackingEntry(c.path)?.id || '', commits: bad.map((x) => `${x.sha.slice(0, 8)} ${x.subject}`.slice(0, 120)) });
  }
  return { ok: !offending.length, offending };
}

/** The plain message for one offending file. */
export const messageFor = (o) => `${o.path} is a tracking file (${o.id}): a build branch must not change it${o.commits.length ? ` (changed by ${o.commits.join('; ')})` : ''}. Put it back to main's copy: git checkout origin/main -- ${o.path} && git commit -m "Drop tracking file changes"`;

/** The commits a shallow clone was cut at (their parents are not in the clone); empty in a full clone. */
function shallowBoundary(cwd) {
  if (git(['rev-parse', '--is-shallow-repository'], cwd).out !== 'true') return null;
  const p = git(['rev-parse', '--git-path', 'shallow'], cwd).out;
  try { return new Set(readFileSync(resolve(cwd, p), 'utf8').split('\n').map((l) => l.trim()).filter(Boolean)); } catch { return new Set(); }
}

/** The parents a commit object names, whether or not the clone has them (a shallow graft hides them from `git log`). */
function rawParents(rev, cwd) {
  const header = git(['cat-file', 'commit', rev], cwd).out.split('\n\n')[0];
  return header.split('\n').filter((l) => l.startsWith('parent ')).map((l) => l.slice(7).trim());
}

export function check({ base = '', head = 'HEAD', cwd = ROOT } = {}) {
  const branch = git(['rev-parse', '--abbrev-ref', head], cwd).out;
  const ref = base || process.env.AXF_CI_BASE || (process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : 'origin/main');
  if (!base && (branch === 'main' || process.env.GITHUB_REF === 'refs/heads/main')) return { ok: true, skipped: 'on main: nothing to compare' };
  const tip = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd);
  if (tip.code || !tip.out) return { ok: true, skipped: `no merge-base with ${ref}` };
  const boundary = shallowBoundary(cwd);
  const mb = git(['merge-base', tip.out, head], cwd);
  const exact = !mb.code && !!mb.out;
  if (!exact && !boundary) return { ok: true, skipped: `no merge-base with ${ref}` };
  // Exact: merge-base → head is the branch's own diff. Shallow without a merge-base: base tip → head (two-dot).
  const from = exact ? mb.out : tip.out;
  const lines = git(['diff', '--name-status', '--no-renames', from, head, '--', ...trackingPathspecs()], cwd).out.split('\n').filter(Boolean);
  let changed = lines.map((l) => { const [status, ...p] = l.split('\t'); return { status, path: p.join('\t') }; });
  // A commit at the shallow boundary has no parent in the clone: git shows it as adding every file, so it says nothing.
  const cache = new Map();
  const commitsOf = (path) => {
    if (!cache.has(path)) cache.set(path, git(['log', '--no-merges', '--format=%H%x09%s', `${from}..${head}`, '--', path], cwd).out.split('\n').filter(Boolean).map((l) => {
      const [sha, ...s] = l.split('\t');
      return { sha, subject: s.join('\t') };
    }).filter((c) => !boundary?.has(c.sha)).map((c) => ({ ...c, files: git(['diff-tree', '--no-commit-id', '--name-only', '-r', c.sha], cwd).out.split('\n').filter(Boolean) })));
    return cache.get(path);
  };
  if (exact) return { ...verdict(changed, commitsOf), base: ref, mergeBase: mb.out };
  // A depth-1 checkout of a PR merge commit: its parents are cut off, but the commit object still names them. When one
  // is the base tip, base tip → head is exactly the branch's diff; no branch commit is in the clone to excuse a file.
  if (rawParents(head, cwd).includes(tip.out)) return { ...verdict(changed, commitsOf), base: ref, mergeBase: tip.out };
  const all = changed.length;
  changed = changed.filter((c) => commitsOf(c.path).length);
  const notice = `check-tracking-files: shallow clone, merge-base with ${ref} not fetched: two-dot diff against the ${ref} tip (${all - changed.length} differing tracking file(s) not changed by any fetched branch commit: left to the base)`;
  return { ...verdict(changed, commitsOf), base: ref, mergeBase: '', notice };
}

function main(argv) {
  const json = argv.includes('--json');
  const opt = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] || '' : ''; };
  const r = check({ base: opt('base'), head: opt('head') || 'HEAD' });
  if (r.notice) console.error(r.notice);
  if (json) console.log(JSON.stringify(r));
  else if (r.skipped) console.log(`check-tracking-files: skipped (${r.skipped})`);
  else if (r.ok) console.log('check-tracking-files: ok (no tracking files changed on this branch)');
  else { for (const o of r.offending) console.error(`✗ ${messageFor(o)}`); console.error(`check-tracking-files: ${r.offending.length} tracking file(s) changed on this branch`); }
  if (!r.ok) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
