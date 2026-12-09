#!/usr/bin/env node
/**
 * Lander hook `main-moved` (stage tick): main moved under an open PR → Brett's phone, at once.
 *
 * Brett, Dec 7 2026 (voice, the Tighten Up Watchdog review, rule 65): "if main moved under a PR, alert Brett's phone
 * at once with what moved, what changed, why, and which build, process or person did it".
 *
 * Every tick the hook reads where origin/main is and compares it with where main was when it last looked at each open
 * PR (the builds of the store that have a PR and are not landed). When main is somewhere else, it reads the commits in
 * between from git (first parent: what main itself took), says for each one who did it, and sends ONE alert through
 * the console's alert hub (POST /api/alerts → the notify registry → Phone Connect):
 *   what moved     main, from sha to sha, how many commits, and the open PRs it moved under
 *   what changed   the files, by area, and the ones each open PR also changes
 *   why            each commit's subject; for a build, the build's title
 *   who            a build (its number and title, merged by the lander or by hand, read from the builds store by PR
 *                  number or the lander's merge message), a process (the builds-live status publish, a bot), or a
 *                  person (the commit's author: a push or a PR that is no build's)
 * A move made only of status files (the builds-live status commits: tracking-paths@1, _claude/builds/, THREADS.md) is
 * not a move of the code a PR sits on: it is passed over without an alert, or the phone would ring on every status
 * write. The files decide that, never the commit message. A PR's own merge is not
 * a move under it. The first time the hook sees a PR it only notes where main is.
 *
 * State (host-local, not data): <lander data dir>/hooks/main-moved.json = { prs: { <build>: { pr, main, at } } }.
 * An alert the console did not take is sent again on the next tick (same key, the hub keeps one), five times at most.
 *
 * Hook contract (deploy/lander/hooks/README.md): `{ id, stage, run(ctx) }`. run(ctx) → { id, stage, ok, hold: false,
 * result: 'pass', main, moved: [{ from, to, prs, commits, quiet }], alerts: [{ key, sent, why }] }. It never holds a
 * build and never throws. ctx (all optional):
 *   ctx.repo    the checkout git runs in        ctx.builds   the store's builds (else read from the builds store)
 *   ctx.build   one build (record or id): only its PR is looked at      ctx.base   the main branch name (main)
 *   ctx.send    (alert) → truthy when sent (else the console)           ctx.stateFile, ctx.git, ctx.now   for tests
 *   ctx.dry     true: nothing is sent and no state is written
 * AXF_LANDER_NOTIFY=off: nothing is sent (the state still moves on).
 *
 * Standalone:
 *   node deploy/lander/hooks/main-moved.mjs check <build> [--from sha] [--fetch] [--send] [--build-file f] [--json]
 * says whether main moved under one build's PR and prints the alert. The base is `--from`, else where the hook last
 * saw main for that PR, else the commit the PR branch was cut from. It reads only: no state is written, and nothing
 * is sent without `--send`. Exit 0 = main did not move (or only status files did), 1 = it moved, 2 = could not run.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isTracking } from '../../../framework/core/tracking-paths.mjs';

export const id = 'main-moved';
export const stage = 'tick';
export const rule = 65;
export const NOTIFY_TYPE = 'lander.main-moved';
export const ALERT_SOURCE = 'pipeline';
export const KEY_PREFIX = 'lander:main-moved:';
export const FALLBACK_LINK = 'view:build-orchestrator';
export const MAX_TRIES = 5;
/** A build in one of these has no open PR, whatever its `pr` field still says. */
export const CLOSED_STATUSES = Object.freeze(['landed', 'complete', 'built', 'archived', 'cancelled', 'deleted']);

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const MAX_COMMITS = 6; const MAX_LOG = 200;
const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v) => { const x = Number(String(v ?? '').replace(/^#/, '')); return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0; };
const list = (v) => (Array.isArray(v) ? v : []);
const short = (sha) => str(sha, 64).slice(0, 9);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/* ------------------------------------------------------------------ pure */

/** The open PRs of the store: [{ build, number, title, pr, branch }], one per build that has a PR and is not landed. */
export function openPrs(builds) {
  const out = [];
  for (const b of list(builds)) {
    const pr = num(b?.pr);
    if (!b?.id || !pr || b.deleted || CLOSED_STATUSES.includes(str(b.status, 40))) continue;
    const l = b.landing || {};
    if (list(l.merged).map(num).includes(pr) || list(l.closed).map(num).includes(pr)) continue;
    out.push({ build: str(b.id, 120), number: str(b.number, 20), title: str(b.title, 120), pr, branch: str(b.branch, 200) });
  }
  return out;
}

/** `git log --format=<LOG_FORMAT> --name-only` → [{ sha, author, committer, at, subject, body, files }], newest first. */
export const LOG_FORMAT = '%x1e%H%x1f%an%x1f%cn%x1f%cI%x1f%s%x1f%b%x1d';
export function parseLog(text) {
  const out = [];
  for (const rec of String(text || '').split('\x1e')) {
    const [head, tail = ''] = rec.split('\x1d');
    const [sha, author, committer, at, subject, body = ''] = head.split('\x1f');
    if (!/^[0-9a-f]{7,64}$/.test(str(sha, 64))) continue;
    out.push({ sha: str(sha, 64), author: str(author, 80), committer: str(committer, 80), at: str(at, 40), subject: str(subject, 200), body: String(body || '').trim().slice(0, 2000), files: tail.split('\n').map((l) => l.trim()).filter(Boolean) });
  }
  return out;
}

/** The PR number a commit on main names: a merge commit's, or a squash's "(#n)". 0 = none. */
export function prOfCommit(c) {
  const s = str(c?.subject, 200);
  return num((s.match(/^Merge pull request #(\d+)\b/) || s.match(/\(#(\d+)\)\s*$/) || [])[1]);
}

const PROCESSES = [
  { re: /^Builds live:/i, name: 'builds-live', what: 'the builds store publishing status to main' },
  { re: /^Build [\w.-]+: (started|queued|landed)\b/i, name: 'builds-live', what: 'the builds store publishing status to main' },
  { re: /^Revert "/, name: 'revert', what: 'a revert' },
];
const BOT = /\[bot\]$|^github-actions$|^dependabot/i;

/**
 * Who moved main with this commit, and why. → { kind: 'build' | 'process' | 'person', name, line, why, build?, pr? }
 * `builds` = the store's builds: a commit is a build's when its PR number is that build's (its `pr`, a PR its landing
 * merged) or the lander's merge message names it ("(lander: <id>)").
 */
export function whoMoved(c, builds = []) {
  const pr = prOfCommit(c);
  const named = str((c.subject.match(/\(lander: ([\w.-]+)\)/) || [])[1], 120);
  const b = list(builds).find((x) => x?.id && (x.id === named || (pr && (num(x.pr) === pr || list(x.landing?.merged).map(num).includes(pr) || num(x.landed?.pr) === pr)))) || null;
  if (b) {
    const m = b.landing?.lastMerge || {};
    const hand = m.byHand === true && (!m.sha || m.sha === c.sha);
    const via = named || (m.sha === c.sha && !hand) ? 'merged by the lander' : hand ? 'merged by hand' : `merged by ${c.author || 'unknown'}`;
    const label = `${str(b.number, 20) ? `${str(b.number, 20)} ` : ''}${str(b.title, 90) || b.id}`;
    return { kind: 'build', name: b.id, build: b.id, pr, line: `build ${label}${pr ? ` (PR #${pr})` : ''}, ${via}`, why: str(b.title, 160) || c.subject };
  }
  const p = PROCESSES.find((x) => x.re.test(c.subject));
  if (p && p.name !== 'revert') return { kind: 'process', name: p.name, pr, line: `process ${p.name} (${p.what})`, why: c.subject };
  if (BOT.test(c.author)) return { kind: 'process', name: c.author, pr, line: `process ${c.author}`, why: c.subject };
  const who = c.author || c.committer || 'unknown';
  return { kind: 'person', name: who, pr, line: pr ? `${who}, PR #${pr} (no build in the store has it)` : `${who}, pushed straight to main (no PR)`, why: c.subject };
}

/** The files a status publish writes: the tracking files (tracking-paths@1) and the builds store's own exports. */
export const isStatusFile = (f) => isTracking(f) || /^_claude\/builds\//.test(f) || f === '_claude/THREADS.md';
/**
 * Is this commit a status publish and nothing else? Its files decide, not its message: every file must be a status
 * file. A commit git lists no files for is quiet only when it is the builds-live publish by its subject.
 */
export const quietCommit = (c) => (c.files.length ? c.files.every(isStatusFile) : PROCESSES.some((p) => p.name === 'builds-live' && p.re.test(c.subject)));

/** Files by top area, biggest first: "deploy/lander (4), framework/core (2)". */
export function areas(files, max = 5) {
  const by = new Map();
  for (const f of files) { const p = f.split('/'); const k = p.length > 2 ? p.slice(0, 2).join('/') : p.length > 1 ? p[0] : '(root)'; by.set(k, (by.get(k) || 0) + 1); }
  const rows = [...by.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return rows.slice(0, max).map(([k, n]) => `${k} (${n})`).join(', ') + (rows.length > max ? `, ${plural(rows.length - max, 'more area')}` : '');
}

/**
 * One move of main, read: what an alert says. `commits` newest first (parseLog), `prs` the open PRs it moved under
 * (each may carry `files`, what the PR itself changes), `builds` the store's builds.
 * → { from, to, rewritten, quiet, commits: [{ sha, subject, at, who, files }], files, prs: [{ …pr, overlap }] }
 * A PR's own merge is left out of `prs`; `quiet` = nothing but status files moved (no alert).
 */
export function readMove({ from, to, commits = [], prs = [], builds = [], rewritten = false } = {}) {
  const rows = list(commits).map((c) => ({ sha: c.sha, subject: c.subject, at: c.at, files: c.files.filter((f) => !isStatusFile(f)), quiet: quietCommit(c), who: whoMoved(c, builds) }));
  const loud = rows.filter((r) => !r.quiet);
  const files = [...new Set(loud.flatMap((r) => r.files))].sort();
  const mergedPrs = new Set(rows.map((r) => r.who.pr).filter(Boolean)); const mergedBuilds = new Set(rows.map((r) => r.who.build).filter(Boolean));
  const under = list(prs).filter((p) => !mergedPrs.has(p.pr) && !mergedBuilds.has(p.build)).map((p) => {
    const own = new Set(list(p.files)); return { build: p.build, number: p.number, title: p.title, pr: p.pr, overlap: files.filter((f) => own.has(f)) };
  });
  return { from: str(from, 64), to: str(to, 64), rewritten: !!rewritten, quiet: !rewritten && (!loud.length || !under.length), commits: loud, statusCommits: rows.length - loud.length, files, prs: under };
}

/** The alert for one move (pure). Phone-readable: the result first, then what, why and who per commit. */
export function movedAlert(move) {
  const prs = move.prs; const first = prs[0] || {};
  const prName = (p) => `PR #${p.pr}${p.number || p.title ? ` (${[p.number, p.title].filter(Boolean).join(' ')})` : ''}`;
  const title = prs.length === 1 ? `Main moved under PR #${first.pr}${first.number ? ` (${first.number})` : ''}` : `Main moved under ${prs.length} open PRs`;
  const lines = [];
  lines.push(`What moved: main ${short(move.from)} → ${short(move.to)}, ${plural(move.commits.length, 'commit')}${move.rewritten ? '. Main was REWRITTEN: the old tip is no longer in its history' : ''}. Under: ${prs.map(prName).join('; ')}.`);
  lines.push(`What changed: ${move.files.length ? `${plural(move.files.length, 'file')}: ${areas(move.files)}` : 'no file read'}.`);
  for (const p of prs) if (p.overlap.length) lines.push(`PR #${p.pr} changes ${plural(p.overlap.length, 'file')} main just changed: ${p.overlap.slice(0, 4).join(', ')}${p.overlap.length > 4 ? ` and ${p.overlap.length - 4} more` : ''}.`);
  lines.push('Why and who:');
  for (const c of move.commits.slice(0, MAX_COMMITS)) lines.push(`• ${short(c.sha)} ${str(c.subject, 110)}. By: ${c.who.line}.`);
  if (move.commits.length > MAX_COMMITS) lines.push(`• and ${move.commits.length - MAX_COMMITS} more`);
  const overlap = prs.some((p) => p.overlap.length);
  const by = [...new Set(move.commits.map((c) => `${c.who.kind}:${c.who.name}`))];
  return {
    source: ALERT_SOURCE, key: `${KEY_PREFIX}${move.to.slice(0, 12)}`, severity: move.rewritten || overlap ? 'error' : 'warning', link: first.build ? `row:${first.build}` : FALLBACK_LINK,
    title: title.slice(0, 200), body: lines.join('\n').slice(0, 1500),
    meta: { kind: NOTIFY_TYPE, rule, urgent: true, from: move.from, to: move.to, commits: move.commits.length, rewritten: move.rewritten, prs: prs.map((p) => p.pr), builds: prs.map((p) => p.build), by, ...(first.build ? { build: first.build, target: `row:${first.build}` } : {}) },
  };
}

/** The alert as POST /api/alerts takes it (http(s)://, view: and settings: links only; the row link rides in meta.target). */
export const hubPayload = (alert) => (/^(https?:\/\/|view:|settings:)/.test(alert.link || '') ? alert : { ...alert, link: FALLBACK_LINK, meta: { ...alert.meta, target: alert.meta?.target || alert.link } });

/* ------------------------------------------------------------------ IO */

function makeGit(cwd) {
  return (args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60000, maxBuffer: 64 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    return { code: r.status ?? 1, out: (r.stdout || '').replace(/\s+$/, ''), err: (r.stderr || r.error?.message || '').trim() };
  };
}
const revParse = (git, ref) => { const r = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]); return r.code === 0 ? r.out.split('\n')[0] : ''; };
const readJson = (f, d) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
// axf-data: not data (host-local runner state of one lander hook: where main was when each open PR was last looked at)
function writeJson(f, v) { mkdirSync(dirname(f), { recursive: true }); const t = `${f}.tmp-${process.pid}`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, f); }

export const stateFile = (e = process.env) => join(resolve(e.AXF_LANDER_DIR || join(e.AXF_CONSOLE_ROOT || '/opt/axf', '.axf-console', 'lander')), 'hooks', 'main-moved.json');

/** The commits main took from `from` to `to` (first parent, newest first), and whether main was rewritten. */
export function commitsBetween(git, from, to) {
  const rewritten = git(['merge-base', '--is-ancestor', from, to]).code === 1;
  const range = rewritten ? [to, `--max-count=${MAX_COMMITS}`] : [`${from}..${to}`, `--max-count=${MAX_LOG}`];
  const r = git(['log', '--first-parent', '--diff-merges=first-parent', '--name-only', `--format=${LOG_FORMAT}`, ...range]);
  return { rewritten, commits: r.code === 0 ? parseLog(r.out) : [], error: r.code === 0 ? '' : r.err };
}

/** The files a PR branch changes against main ([] when the branch is not in this checkout). */
export function prFiles(git, branch, main, remote = 'origin') {
  const head = branch ? revParse(git, `refs/remotes/${remote}/${branch}`) || revParse(git, `refs/heads/${branch}`) : '';
  if (!head) return [];
  const r = git(['diff', '--name-only', `${main}...${head}`]);
  return r.code === 0 ? r.out.split('\n').map((l) => l.trim()).filter((f) => f && !isStatusFile(f)) : [];
}

/** The console's alert hub, the way the lander's other alerts reach it (deploy/lander/fix-merge-alert.mjs). */
async function consoleSend(env) {
  const { defaultSend } = await import('../fix-merge-alert.mjs');
  const send = defaultSend(env);
  return (alert) => send(hubPayload(alert));
}

async function storeBuilds(repo) {
  const S = await import(pathToFileURL(resolve(repo, 'framework', 'cli', 'builds-store.mjs')).href);
  return (S.readStoreNow().builds || []).filter((b) => !b.deleted);
}

async function sendAlert(alert, { send, env, dry }) {
  if (dry) return { key: alert.key, sent: false, why: 'dry run' };
  if (!send && env.AXF_LANDER_NOTIFY === 'off') return { key: alert.key, sent: false, off: true, why: 'notify is off' };
  try { const ok = await (send ?? await consoleSend(env))(alert); return ok ? { key: alert.key, sent: true } : { key: alert.key, sent: false, why: 'the console did not take it' }; }
  catch (e) { return { key: alert.key, sent: false, why: str(e?.message || e, 200) || 'send failed' }; }
}

/** The hook. Never throws, never holds. */
export async function run(ctx = {}) {
  const base = { id, stage, rule, hold: false, result: 'pass' };
  try {
    const env = ctx.env || process.env;
    const repo = str(ctx.repo || ctx.s?.repo, 500) || REPO;
    const git = ctx.git || makeGit(repo);
    const remote = str(ctx.remote, 80) || 'origin'; const branch = str(ctx.base || ctx.s?.base, 80) || 'main';
    const main = revParse(git, `refs/remotes/${remote}/${branch}`) || revParse(git, `refs/heads/${branch}`);
    if (!main) return { ...base, ok: false, reason: `no ${remote}/${branch} in ${repo}: nothing checked`, moved: [], alerts: [] };
    const builds = ctx.builds || (ctx.store?.read ? await ctx.store.read() : await storeBuilds(repo));
    const one = ctx.build ?? ctx.buildId; const oneId = str(typeof one === 'object' && one ? one.id : one, 120);
    const prs = openPrs(builds).filter((p) => !oneId || p.build === oneId);
    const file = ctx.stateFile || stateFile(env);
    const state = readJson(file, null) || {}; const seen = state.prs && typeof state.prs === 'object' ? state.prs : {};
    const at = ctx.now || new Date().toISOString();
    const next = oneId ? { ...seen } : {}; // a whole pass forgets PRs that are no longer open
    const byFrom = new Map();
    for (const p of prs) {
      const rec = seen[p.build];
      if (!rec || num(rec.pr) !== p.pr || !rec.main) { next[p.build] = { pr: p.pr, main, at }; continue; }
      if (rec.main === main) { next[p.build] = rec; continue; }
      if (!byFrom.has(rec.main)) byFrom.set(rec.main, []);
      byFrom.get(rec.main).push({ ...p, rec });
    }
    const moved = []; const alerts = [];
    for (const [from, under] of byFrom) {
      const log = commitsBetween(git, from, main);
      const move = readMove({ from, to: main, commits: log.commits, builds, rewritten: log.rewritten, prs: under.map((p) => ({ ...p, files: prFiles(git, p.branch, main, remote) })) });
      let advance = true; let sent = null;
      if (!move.quiet) {
        sent = await sendAlert(movedAlert(move), { send: ctx.send, env, dry: ctx.dry });
        alerts.push(sent);
        advance = sent.sent || sent.off === true || Math.max(...under.map((p) => num(p.rec.tries))) + 1 >= MAX_TRIES;
      }
      for (const p of under) next[p.build] = advance ? { pr: p.pr, main, at } : { ...p.rec, tries: num(p.rec.tries) + 1 };
      moved.push({ from, to: main, quiet: move.quiet, rewritten: move.rewritten, prs: move.prs.map((p) => p.pr), commits: move.commits.map((c) => ({ sha: c.sha, subject: c.subject, by: c.who.line })), files: move.files.length, ...(sent ? { alert: sent.key, sent: sent.sent } : {}) });
    }
    if (!ctx.dry && JSON.stringify(next) !== JSON.stringify(seen)) writeJson(file, { $axf: 'lander-main-moved@1', updatedAt: at, prs: next });
    return { ...base, ok: true, main, open: prs.length, moved, alerts };
  } catch (e) {
    return { ...base, ok: false, reason: `main-moved could not run: ${str(e?.message || e, 300)}`, moved: [], alerts: [] };
  }
}

export default { id, stage, run };

/**
 * `check <build>`: did main move under this build's PR? Reads only. → { ok, build, pr, from, to, base, moved, quiet,
 * move, alert, sent? }
 */
export async function check(buildId, { from = '', repo = REPO, git = makeGit(repo), build = null, builds = null, send = null, doSend = false, env = process.env, remote = 'origin', branch = 'main', file = stateFile(env) } = {}) {
  const all = builds || (build ? [build] : await storeBuilds(repo));
  const b = build || all.find((x) => x.id === buildId);
  if (!b) return { ok: false, build: buildId, reason: `no build ${buildId} in the builds store` };
  const pr = num(b.pr);
  if (!pr) return { ok: false, build: b.id, reason: `${b.id} has no PR` };
  const main = revParse(git, `refs/remotes/${remote}/${branch}`) || revParse(git, `refs/heads/${branch}`);
  if (!main) return { ok: false, build: b.id, pr, reason: `no ${remote}/${branch} in ${repo}` };
  const head = b.branch ? revParse(git, `refs/remotes/${remote}/${b.branch}`) || revParse(git, `refs/heads/${b.branch}`) : '';
  const rec = readJson(file, null)?.prs?.[b.id];
  const cut = head ? git(['merge-base', main, head]).out.split('\n')[0] : '';
  const given = from ? revParse(git, from) : '';
  if (from && !given) return { ok: false, build: b.id, pr, reason: `no commit ${from}` };
  const start = given || (rec && num(rec.pr) === pr && rec.main) || cut;
  const baseIs = given ? '--from' : rec && num(rec.pr) === pr && rec.main ? 'where the hook last saw main' : 'where the PR branch was cut';
  if (!start) return { ok: false, build: b.id, pr, reason: `no base to compare with: ${b.branch || 'the PR branch'} is not in this checkout and the hook has not seen PR #${pr} yet (give --from <sha>)` };
  const open = !CLOSED_STATUSES.includes(str(b.status, 40));
  const out = { ok: true, build: b.id, pr, open, from: start, to: main, base: baseIs, moved: start !== main, quiet: true, move: null, alert: null };
  if (!out.moved) return out;
  const log = commitsBetween(git, start, main);
  const move = readMove({ from: start, to: main, commits: log.commits, builds: all, rewritten: log.rewritten, prs: [{ build: b.id, number: str(b.number, 20), title: str(b.title, 120), pr, branch: str(b.branch, 200), files: prFiles(git, b.branch, main, remote) }] });
  out.move = move; out.quiet = move.quiet;
  if (move.prs.length) out.alert = movedAlert(move);
  if (doSend && out.alert && !move.quiet) out.sent = await sendAlert(out.alert, { send, env, dry: false });
  return out;
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  const flags = {}; const pos = [];
  for (let i = 0; i < rest.length; i++) { const a = rest[i]; if (['--json', '--fetch', '--send'].includes(a)) flags[a.slice(2)] = true; else if (a.startsWith('--')) flags[a.slice(2)] = rest[++i]; else pos.push(a); }
  if (cmd !== 'check' || !pos[0]) { console.error('usage: node deploy/lander/hooks/main-moved.mjs check <build> [--from sha] [--fetch] [--send] [--build-file f] [--json]'); return 2; }
  const repo = flags.repo ? resolve(flags.repo) : REPO;
  if (flags.fetch) makeGit(repo)(['fetch', '--quiet', 'origin']);
  let build = null;
  if (flags['build-file']) { const j = JSON.parse(readFileSync(flags['build-file'], 'utf8')); build = j.build || j; }
  let r;
  try { r = await check(pos[0], { from: str(flags.from, 80), repo, build, doSend: !!flags.send }); } catch (e) { r = { ok: false, build: pos[0], reason: str(e?.message || e, 300) }; }
  if (flags.json) console.log(JSON.stringify(r, null, 1));
  else if (!r.ok) console.log(`main-moved: ${r.reason}`);
  else if (!r.moved) console.log(`${r.build} · PR #${r.pr}: main did not move (${short(r.to)}, compared with ${r.base})`);
  else if (r.quiet) console.log(`${r.build} · PR #${r.pr}: main moved ${short(r.from)} → ${short(r.to)} (compared with ${r.base}), ${r.move.prs.length ? `status files only (${plural(r.move.statusCommits, 'status commit')})` : 'by this PR\'s own merge'}: no alert`);
  else console.log(`${r.build} · PR #${r.pr}: MAIN MOVED (compared with ${r.base})${r.open ? '' : ' · the build is not open: the hook would not alert'}\n\n${r.alert.title}\n${r.alert.body}\n\n${r.sent ? (r.sent.sent ? `sent (${r.sent.key})` : `not sent: ${r.sent.why}`) : 'not sent (check reads only; --send sends it)'}`);
  return !r.ok ? 2 : r.moved && !r.quiet ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
