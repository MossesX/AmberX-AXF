#!/usr/bin/env node
/**
 * Lander hook `step-groups` (stage pre-land): holds a PR that still has unmerged step groups.
 *
 * Brett, Dec 7 2026 (voice, the Tighten Up Watchdog review, rule 64): "build the missing gate check that holds a PR
 * with unmerged step groups; the splitter's free-slot line moves here from 74".
 *
 * Before the lander merges a build's PR into main it runs this hook. The hook reads the build's steps from the builds
 * store and asks git whether every step branch is in the PR's head (`git merge-base --is-ancestor`); the pure core
 * framework/core/step-groups.mjs decides. A step group that is not finished, failed, or finished and not in the PR
 * holds the PR, and the result says which steps. Git decides over the store's labels: a step marked `in-pr` whose
 * branch is not in the head is unmerged. With a size cap in force (`lander.sizeCapLines` > 0) a finished group outside
 * this PR lands in a later PR of the build and does not hold.
 *
 * The result also carries the splitter's free-slot line (moved here from rule 74): "The splitter cuts a build into as
 * many step groups as there are free slots; no two groups share a file", with the free slots and waiting groups of the
 * moment, and any two groups that do share a file.
 *
 * Hook contract (deploy/lander/hooks/README.md): `{ id, stage, run(ctx) }`. run(ctx) → { id, stage, ok, hold, result:
 * 'hold' | 'pass', reason, verdict, slots }. The hook never writes: the lander holds the build with `reason`.
 *   ctx.build       the build record, or its id (read from the store)       ctx.pr      the PR number (else the build's)
 *   ctx.repo        the checkout git runs in (else this file's repo)        ctx.head    the PR's head sha or ref
 *   ctx.inHead      { branch: true | false } instead of asking git (tests)  ctx.sizeCapLines, ctx.freeSlots  as named
 *   ctx.readBuild   (id) → build, instead of the builds store               ctx.git     (args) → { code, out, err }
 * A hook that cannot read the build does not hold (the lander's own checks stand): { hold: false, ok: false, reason }.
 *
 * Standalone:
 *   node deploy/lander/hooks/step-groups.mjs check <build> [--pr n] [--slots n] [--fetch] [--build-file f] [--json]
 * prints the verdict for one build. Exit 0 = may land, 1 = held, 2 = the check could not run. `--fetch` fetches origin
 * first; `--build-file` reads the build record from a JSON file instead of the store.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as G from '../../../framework/core/step-groups.mjs';

export const id = 'step-groups';
export const stage = 'pre-land';
export const rule = G.RULE;

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v) => { const x = Number(String(v ?? '').replace(/^#/, '')); return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0; };

function makeGit(cwd) {
  return (args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60000, maxBuffer: 16 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    return { code: r.status ?? 1, out: (r.stdout || '').trim(), err: (r.stderr || r.error?.message || '').trim() };
  };
}

/** The first of `refs` git can resolve to a commit, as a sha ('' when none). */
function resolveRef(git, refs) {
  for (const ref of refs.filter(Boolean)) {
    const r = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    if (r.code === 0 && r.out) return r.out.split('\n')[0];
  }
  return '';
}

/**
 * Ask git which step branches are in the PR's head. → { head, inHead: { branch: true | false } }. A branch git cannot
 * resolve (deleted after its merge, never pushed) is left out: the core then reads the store's label for it. No head,
 * no answer at all.
 */
export function branchesInHead({ git, build, head = '', remote = 'origin' }) {
  const prBranch = str(build?.branch, 200);
  const sha = resolveRef(git, [head, prBranch && `refs/remotes/${remote}/${prBranch}`, prBranch && `refs/heads/${prBranch}`]);
  if (!sha) return { head: '', inHead: {} };
  const inHead = {};
  for (const g of G.stepGroups(build)) for (const br of g.branches) {
    if (br === prBranch || Object.hasOwn(inHead, br)) continue;
    const tip = resolveRef(git, [`refs/remotes/${remote}/${br}`, `refs/heads/${br}`]);
    if (!tip) continue;
    const r = git(['merge-base', '--is-ancestor', tip, sha]);
    if (r.code === 0) inHead[br] = true; else if (r.code === 1) inHead[br] = false;
  }
  return { head: sha, inHead };
}

/** Free agent slots right now, from the agent cap (null when it cannot be read). */
export function freeSlotsNow(repo = REPO) {
  try {
    const r = spawnSync(process.execPath, [resolve(repo, 'framework', 'cli', 'agent-slots.mjs'), 'fill', '--json'], { cwd: repo, encoding: 'utf8', timeout: 20000 });
    const j = JSON.parse(r.stdout || 'null');
    const free = j?.slots?.hard?.free ?? j?.slots?.free;
    return Number.isFinite(Number(free)) ? Number(free) : null;
  } catch { return null; }
}

async function storeBuild(buildId, repo) {
  const S = await import(pathToFileURL(resolve(repo, 'framework', 'cli', 'builds-store.mjs')).href);
  return S.readBuild(buildId);
}

async function sizeCap(ctx) {
  for (const v of [ctx.sizeCapLines, ctx.settings?.sizeCapLines, ctx.s?.sizeCapLines, ctx.config?.sizeCapLines]) if (v != null && Number.isFinite(Number(v))) return Number(v);
  try { const S = await import('../settings.mjs'); return Number(S.load().settings.sizeCapLines) || 0; } catch { return 0; }
}

/** The hook. Never throws and never writes. */
export async function run(ctx = {}) {
  const base = { id, stage, rule };
  try {
    const repo = str(ctx.repo || ctx.s?.repo, 500) || REPO;
    const given = ctx.build ?? ctx.b ?? ctx.buildId;
    const buildId = str(typeof given === 'object' && given ? given.id : given, 120);
    if (!buildId) return { ...base, ok: false, hold: false, result: 'pass', reason: 'no build given: nothing checked' };
    let build = typeof given === 'object' && given && Array.isArray(given.steps) ? given : null;
    if (!build) build = ctx.readBuild ? await ctx.readBuild(buildId) : await storeBuild(buildId, repo);
    if (!build) return { ...base, ok: false, hold: false, result: 'pass', build: buildId, reason: `no build ${buildId} in the builds store: nothing checked` };
    const pr = G.prOf(build, ctx.pr ?? ctx.prNumber);
    const seen = ctx.inHead ? { head: str(ctx.head, 64), inHead: ctx.inHead } : branchesInHead({ git: ctx.git || makeGit(repo), build, head: str(ctx.head ?? ctx.sha, 200), remote: str(ctx.remote, 80) || 'origin' });
    const cap = await sizeCap(ctx);
    const verdict = G.holdVerdict({ build, pr, inHead: seen.inHead, later: ctx.later, laterPrs: cap > 0 });
    const free = ctx.freeSlots !== undefined ? ctx.freeSlots : ctx.slots === false ? null : freeSlotsNow(repo);
    const slots = { ...G.slotLine({ build, freeSlots: free }), shared: G.sharedFiles(build) };
    return { ...base, ok: true, hold: verdict.hold, result: verdict.hold ? 'hold' : 'pass', reason: verdict.reason, build: verdict.build, pr: verdict.pr, head: seen.head, evidence: seen.head ? 'git' : 'store', verdict, slots };
  } catch (e) {
    return { ...base, ok: false, hold: false, result: 'pass', reason: `step-groups could not run: ${str(e?.message || e, 300)}` };
  }
}

export default { id, stage, run };

/** The verdict as plain lines. */
export function report(r) {
  const lines = [];
  if (!r.ok) return [`step-groups: ${r.reason}`];
  const v = r.verdict;
  lines.push(`${r.build}${r.pr ? ` · PR #${r.pr}` : ''}: ${r.hold ? 'HELD' : 'may land'} · ${v.merged} of ${v.total} step group(s) merged (read from ${r.evidence === 'git' ? `git, head ${r.head.slice(0, 9)}` : 'the store: no PR head in git'})`);
  if (r.hold) lines.push(`  ${r.reason}`);
  for (const g of v.groups) if (g.state !== 'merged') lines.push(`  ${g.state.padEnd(10)} ${g.steps.join(', ')}${g.why ? `: ${g.why}` : ''}`);
  lines.push(`  ${r.slots.line}`);
  for (const s of r.slots.shared) lines.push(`  shared file: ${s.a} and ${s.b} both touch ${s.file}`);
  return lines;
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  const flags = {}; const pos = [];
  for (let i = 0; i < rest.length; i++) { const a = rest[i]; if (a === '--json' || a === '--fetch') flags[a.slice(2)] = true; else if (a.startsWith('--')) flags[a.slice(2)] = rest[++i]; else pos.push(a); }
  if (cmd !== 'check' || !pos[0]) { console.error('usage: node deploy/lander/hooks/step-groups.mjs check <build> [--pr n] [--slots n] [--fetch] [--build-file f] [--json]'); return 2; }
  const ctx = { build: pos[0], pr: num(flags.pr) || undefined };
  if (flags['build-file']) { const b = JSON.parse(readFileSync(flags['build-file'], 'utf8')); ctx.build = b.build || b; }
  if (flags.slots !== undefined) ctx.freeSlots = Number(flags.slots);
  if (flags.repo) ctx.repo = resolve(flags.repo);
  if (flags.fetch) makeGit(ctx.repo || REPO)(['fetch', '--quiet', '--prune', 'origin']);
  const r = await run(ctx);
  console.log(flags.json ? JSON.stringify(r, null, 1) : report(r).join('\n'));
  return !r.ok ? 2 : r.hold ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
