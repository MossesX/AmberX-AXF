#!/usr/bin/env node
/**
 * The install check (install-check@1): a lander hook of the stage `post-merge`. Rules 68 and 70 of the Tighten Up
 * Watchdog review (Brett, Dec 7 2026): a merge is not the end of a build. After the merge this check looks at the live
 * console / service and says whether what the build needs is installed there; the build has completely landed only
 * then (framework/core/completely-landed.mjs).
 *
 * What it checks, per target (default: `console`):
 *   deploy:<target>   the newest successful deploy of the target on the deploy log (deploy-log@1, written by every
 *                     install / update script) runs a commit that has the build's merge commit in it (git ancestry)
 *   console-health    the live console answers GET /api/health with { ok: true }
 * An install follows its merge by a little (the updater pulls main, rebuilds, restarts), so the check asks again every
 * 20 seconds until both pass or the wait is over (10 minutes by default). A deploy that is logged as failed after the
 * merge ends the wait at once.
 *
 * What it writes, on the build's store record, through the builds store (framework/cli/builds-store.mjs, the lander's
 * seam deploy/lander/store.mjs): `landed.mergedAt`, `landed.installedAt` (when this check ran) and `landed.installOk`.
 * A build with no merge on record is left alone: nothing is written, nothing is handed on.
 *
 * A failed install goes to the fix rule (deploy/lander/fix-pr.mjs `open`): a fix build off main with the failed checks
 * as its red checks, linked on the build, and its session started the way the lander starts every fix. One fix at a
 * time: a fix that is on its way is the answer and no second one is opened; when the fix rule says the one attempt is
 * used, nothing is opened. Run the check again once the fix has landed (the CLI below).
 *
 *   node deploy/lander/hooks/install-check.mjs <build> [--wait <minutes>] [--target <t>]… [--no-fix] [--dry-run] [--json]
 *     exit 0: installed · 1: the install failed · 2: nothing to check (no such build, no merge on record, bad usage)
 *
 * As a hook: `hook` names the stage, `run(ctx)` = installCheck. ctx = { build, store, env, now, waitMs, pollMs, sleep,
 * targets, readDeploys, contains, fetchHealth, findSha, handFix, fix, dry, log }; every IO call is injectable.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from '../../../framework/core/completely-landed.mjs';
import * as D from '../../../framework/core/deploy-log.mjs';
import { normFixFor } from '../../../framework/core/fix-pr.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const SCHEMA = 'install-check@1';
/** The hook's place in the lander: it runs after a merge. */
export const hook = Object.freeze({ id: 'install-check', stage: 'post-merge', rules: C.RULES, title: 'Install check after a merge' });
/** hooks@1 (deploy/lander/run.mjs loadHooks): the lander loads a hook by its `id`, `stage` and `run` exports. */
export const id = hook.id;
export const stage = hook.stage;
export const DEFAULT_TARGETS = Object.freeze(['console']);
export const WAIT_MS = 10 * 60_000;
export const POLL_MS = 20_000;
export const HEALTH_TIMEOUT_MS = 10_000;
export const HEALTH = 'console-health';

const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);
const line = (v, n = 300) => str(v, n * 4).replace(/\s+/g, ' ').trim().slice(0, n);
const short = (sha) => str(sha, 9);

/** The checkout the live console runs from. */
export const liveRoot = (env = process.env) => resolve(env.AXF_CONSOLE_ROOT || '/opt/axf');
/** The deploy log every install / update script appends to. */
export const deployLogFile = (env = process.env) => env.AXF_DEPLOY_LOG || join(liveRoot(env), '.axf-console', 'deploys', 'log.jsonl');
/** The deploy records on this host, oldest first ([] when there is no log yet). */
export function defaultReadDeploys(env = process.env) {
  try { return D.parseLog(readFileSync(deployLogFile(env), 'utf8')).records; } catch { return []; }
}

const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
const checkouts = (env) => [...new Set([liveRoot(env), ROOT])].filter((d) => existsSync(d));

/** Git ancestry: does `deploySha` have `mergeSha` in it? Asked of the live checkout first (it has what is deployed). */
export function defaultContains(env = process.env) {
  return (deploySha, mergeSha) => {
    for (const cwd of checkouts(env)) {
      const r = git(cwd, ['merge-base', '--is-ancestor', mergeSha, deploySha]);
      if (r.status === 0) return true;
      if (r.status === 1) return false; // both commits are known here and the merge is not in the deploy
    }
    return false;
  };
}

/** The merge commit of PR #pr on main, for a record that names the PR and not the commit ('' when it is not found). */
export function defaultFindSha(env = process.env) {
  return ({ pr }) => {
    const n = Number(pr) || 0; if (!n) return '';
    for (const cwd of checkouts(env)) {
      for (const ref of ['origin/main', 'main']) {
        const r = git(cwd, ['log', ref, '-n', '1', '--format=%H', '--fixed-strings', `--grep=Merge pull request #${n} `, `--grep=(#${n})`]);
        const sha = r.status === 0 ? str(r.stdout, 64).trim() : '';
        if (D.normSha(sha)) return sha;
      }
    }
    return '';
  };
}

/**
 * Is the merge live on one target? Pure over the deploy records. → { name, ok, pending, output }; `pending` = not
 * there yet, and a later look may find it (false once a deploy failed after the merge).
 */
export function deployCheck({ records = [], target = 'console', mergeSha = '', mergedAt = '', contains = () => false } = {}) {
  const name = `deploy:${target}`;
  const sha = D.normSha(mergeSha);
  if (!sha) return { name, ok: false, pending: false, output: 'the merge commit is not on record, so no deploy can be matched to it' };
  const of = D.sortDeploys(records).filter((d) => d.target === target);
  const has = (d) => D.sameSha(d.sha, sha) || contains(d.sha, sha) === true;
  const done = of.filter((d) => d.state === 'done').pop() || null;
  if (done && has(done)) return { name, ok: true, pending: false, output: `deploy ${done.id} (${done.at}) runs ${short(done.sha)}, which has the merge ${short(sha)}`, deploy: done.id, at: done.at };
  const last = of[of.length - 1] || null;
  if (last && last.state === 'failed' && (!mergedAt || last.at >= mergedAt) && (!done || last.at >= done.at)) {
    return { name, ok: false, pending: false, output: `the deploy of ${short(last.sha)} at ${last.at} failed${last.note ? `: ${line(last.note, 200)}` : ''}; ${done ? `the target still runs ${short(done.sha)}, without the merge ${short(sha)}` : 'the target has no successful deploy'}`, deploy: last.id, at: last.at };
  }
  return { name, ok: false, pending: true, output: done ? `the newest deploy (${done.id}, ${done.at}) runs ${short(done.sha)}, which does not have the merge ${short(sha)}` : `no successful deploy of ${target} is on the deploy log` };
}

async function healthCheck(fetchHealth, timeoutMs) {
  try {
    const h = await fetchHealth({ timeoutMs });
    return { name: HEALTH, ok: h?.ok === true, pending: h?.ok !== true, output: line(`HTTP ${h?.status ?? '?'} ${h?.body ?? ''}`, 300) };
  } catch (e) { return { name: HEALTH, ok: false, pending: true, output: line(e?.message || e, 300) || 'no answer' }; }
}

async function defaultFetchHealth(opts) {
  const { defaultFetchHealth: f } = await import('../post-merge-smoke.mjs');
  return f(opts);
}

/**
 * The hand-off of a failed install to the fix rule: fix-pr.mjs `open` (the build ID comes from the one maker), then the
 * fix build's session, started the way the lander starts it. → { ok, build, branch, attempt, created, started, session,
 * spent, why }. Never throws.
 */
export function defaultHandFix({ env = process.env } = {}) {
  return async ({ store, build, sha = '', failing = [], why = '', pr = 0, at, log = () => {} }) => {
    try {
      const [FP, FS, G, R] = await Promise.all([import('../fix-pr.mjs'), import('../fix-session.mjs'), import('../git.mjs'), import('../run.mjs')]);
      const s = R.settings();
      const g = G.makeGit(s.repo);
      const ask = { store, git: g, s, build: build.id, head: sha, failing, why, pr, at, by: hook.id, log, env };
      let o = FP.open(ask);
      if (o.needsId) {
        const id = str(await FS.defaultFixId(s, { env })({ title: o.title, body: `Fix build for ${build.id}${pr ? ` (PR #${pr})` : ''}: it merged (${short(sha) || 'merge commit unknown'}) and its install failed (${failing.join(', ') || 'no check named'}). Opened by the install check; the fix goes out as its own PR off ${s.base}.` }), 80).trim();
        if (!id) return { ok: false, why: 'the build ID maker gave no id for the fix build' };
        o = FP.open({ ...ask, id });
      }
      if (o.alerted) await o.alerted;
      if (!o.ok) return { ok: false, spent: o.spent === true, build: str(o.build, 80), attempt: o.attempt || 0, why: line(o.why, 400) || 'the fix was not opened' };
      const out = { ok: true, build: o.build, branch: o.branch, attempt: o.attempt, created: o.created === true, started: false, session: '', why: '' };
      // a fix that was open already has its session (or the lander's own tick starts it again): never a second one
      if (!o.created) return out;
      try { R.defaultExpectLaunch(s, { env })(o.build, `install check: fix for ${build.id}, its install failed after the merge`); } catch { /* best effort: the launch goes on */ }
      const job = FS.defaultFixPrSession(s, { env })({ git: g, orig: build, fix: o.record || { id: o.build }, branch: o.branch, n: o.attempt, head: sha, failing, why, log: why, pr }) || {};
      return { ...out, started: job.exit === 0, session: str(job.session, 120), why: job.exit === 0 ? '' : `the fix build is filed, its session did not start: ${line(job.why, 300) || 'the launcher failed'}` };
    } catch (e) { return { ok: false, why: line(e?.message || e, 400) || 'the hand-off failed' }; }
  };
}

const sleepMs = (ms) => new Promise((r) => { setTimeout(r, ms); });

/**
 * Run the install check for one build. → {
 *   $axf, ok (installed), build, stage, checked (false: nothing was looked at; `why` says so), merged, mergedAt, sha,
 *   installedAt, installOk, checks: [{ name, ok, output }], failing: [name], why, waitedMs,
 *   wrote: { ok, kept, why } | null, fix: { ok, build, … } | null, completelyLanded
 * }
 */
export async function installCheck({
  build, store, env = process.env, now = () => new Date().toISOString(), waitMs = WAIT_MS, pollMs = POLL_MS, sleep = sleepMs,
  targets = DEFAULT_TARGETS, readDeploys = () => defaultReadDeploys(env), contains = defaultContains(env), fetchHealth = defaultFetchHealth,
  findSha = defaultFindSha(env), handFix = defaultHandFix({ env }), fix = true, dry = false, log = () => {},
} = {}) {
  const id = str(typeof build === 'object' && build ? build.id : build, 80).trim();
  const base = { $axf: SCHEMA, ok: false, build: id, stage: hook.stage, checked: false, merged: false, mergedAt: '', sha: '', installedAt: '', installOk: null, checks: [], failing: [], why: '', waitedMs: 0, wrote: null, fix: null, completelyLanded: false };
  if (!id) return { ...base, why: 'no build named' };
  if (!store || typeof store.read !== 'function') return { ...base, why: 'the builds store is not there' };
  let all; try { all = store.read(); } catch (e) { return { ...base, why: `the builds store was not read: ${line(e?.message || e, 200)}` }; }
  const rec = all.find((b) => b.id === id);
  if (!rec) return { ...base, why: `no build ${id}` };
  const m = C.mergeOf(rec);
  if (!m.merged) return { ...base, completelyLanded: false, why: `${id} has no merge on record: there is nothing to have installed` };
  let sha = m.sha;
  if (!sha && m.pr) { try { sha = D.normSha(findSha({ pr: m.pr, build: rec })); } catch { sha = ''; } }

  // look, and look again until it is installed, a deploy failed, or the wait is over
  const list = [...new Set((Array.isArray(targets) && targets.length ? targets : DEFAULT_TARGETS).map((t) => D.normTarget(t)).filter(Boolean))];
  const t0 = Date.now();
  let checks = [];
  for (;;) {
    let records = []; try { records = readDeploys() || []; } catch { records = []; }
    checks = list.map((target) => deployCheck({ records, target, mergeSha: sha, mergedAt: m.mergedAt, contains }));
    // the console is asked once its deploy is there: before that it still runs the code from before the merge
    checks.push(checks.every((c) => c.ok) ? await healthCheck(fetchHealth, HEALTH_TIMEOUT_MS) : { name: HEALTH, ok: false, pending: true, output: 'not asked: the deploy is not there yet' });
    const left = waitMs - (Date.now() - t0);
    if (checks.every((c) => c.ok) || checks.some((c) => !c.ok && !c.pending) || left <= 0) break;
    await sleep(Math.max(0, Math.min(pollMs, left)));
  }
  const waitedMs = Date.now() - t0;
  const looked = checks.filter((c) => !(c.name === HEALTH && !c.ok && /^not asked/.test(c.output))).map(({ name, ok, output }) => ({ name, ok, output }));
  const verdict = C.installVerdict(looked);
  const at = now();
  const res = { ...base, ok: verdict.ok, checked: true, merged: true, mergedAt: m.mergedAt, sha, installedAt: at, installOk: verdict.ok, checks: looked, failing: verdict.failing, why: verdict.ok ? '' : `${verdict.why}${waitedMs >= waitMs && waitMs > 0 ? ` (after ${Math.round(waitedMs / 60_000)} min)` : ''}`, waitedMs };
  const patch = C.installPatch(rec, { ok: verdict.ok, at });
  log(`${id}: install ${verdict.ok ? 'ok' : `FAILED (${res.why})`} for the merge ${short(sha) || 'with no commit on record'}`);
  if (dry) return { ...res, completelyLanded: C.completelyLanded({ ...rec, landed: { ...(rec.landed || {}), ...patch.landed } }), dry: true };

  // the record: merged at, install checked at, install ok
  const was = C.installOf(rec);
  const say = verdict.ok
    ? `Install check: installed (${looked.map((c) => c.name).join(', ')}). The build has completely landed.`
    : `Install check: the install failed after the merge ${short(sha) || ''}: ${res.why}. The build has not completely landed.`;
  // one note per change of the answer, not one per look
  const change = { landed: patch.landed, ...(was.checked && was.ok === verdict.ok ? {} : { note: line(say, 1200) }) };
  let wrote;
  try {
    const w = store.write(id, change);
    const after = w?.build || store.read().find((b) => b.id === id) || null;
    const kept = after?.landed?.installOk === verdict.ok && !!after?.landed?.installedAt;
    wrote = { ok: w?.ok !== false && kept, kept, why: w?.ok === false ? line(w.why, 300) || 'the store refused the write' : kept ? '' : 'the builds store does not keep `landed.installOk` (its builds@1 contract does not name it): update the checkout' };
    res.completelyLanded = C.completelyLanded(after);
  } catch (e) { wrote = { ok: false, kept: false, why: `store write failed: ${line(e?.message || e, 300)}` }; }
  res.wrote = wrote;
  if (!wrote.ok) log(`${id}: the install result was not written: ${wrote.why}`);

  // a failed install goes to the fix rule; a fix build's failed install goes there for the build it fixes
  if (!verdict.ok && fix) {
    const forId = normFixFor(rec.fixFor)?.build || '';
    const orig = forId ? all.find((b) => b.id === forId) || null : rec;
    const failing = verdict.failing.map((n) => `install: ${n}`);
    const why = `The install check failed after the merge${sha ? ` ${short(sha)}` : ''}${forId ? ` of its fix ${id}` : ''}: ${res.why}`;
    if (!orig) res.fix = { ok: false, why: `${id} fixes ${forId}, which is not in the builds store` };
    else {
      try { res.fix = await handFix({ store, build: orig, sha, failing, why: line(why, 900), pr: forId ? C.mergeOf(orig).pr : m.pr, at, log }); }
      catch (e) { res.fix = { ok: false, why: line(e?.message || e, 300) || 'the hand-off failed' }; }
    }
    log(`${id}: ${res.fix?.ok ? `handed to the fix rule (${res.fix.build}${res.fix.created ? ', new' : ', already open'}${res.fix.started ? `, session ${res.fix.session || 'queued'}` : ''})` : `not handed to a fix: ${res.fix?.why || 'no answer'}`}`);
  }
  return res;
}

/** The hook's entry: the lander calls it with the merged build. */
export const run = installCheck;

/** The result in plain lines, for the CLI and for notes. */
export function summary(r) {
  if (!r.checked) return `${r.build || '<build>'}: not checked: ${r.why}`;
  return [
    ...r.checks.map((c) => `${c.ok ? '✓' : '✗'} ${c.name}${c.output ? `: ${c.output}` : ''}`),
    `${r.build}: merged ${r.mergedAt}${r.sha ? ` (${short(r.sha)})` : ''}, install ${r.ok ? 'ok' : 'FAILED'} at ${r.installedAt}${r.dry ? ' (dry run: nothing written)' : ''}`,
    ...(r.wrote && !r.wrote.ok ? [`not written: ${r.wrote.why}`] : []),
    ...(r.fix ? [r.fix.ok ? `fix: ${r.fix.build} (attempt ${r.fix.attempt}${r.fix.created ? '' : ', already open'}${r.fix.started ? `, session ${r.fix.session || 'queued'}` : ''})${r.fix.why ? ` · ${r.fix.why}` : ''}` : `fix: not opened: ${r.fix.why}`] : []),
    r.completelyLanded ? 'completely landed' : 'not completely landed',
  ].join('\n');
}

const USAGE = 'usage: install-check.mjs <build> [--wait <minutes>] [--target <t>]… [--no-fix] [--dry-run] [--json]';

export async function main(argv, { store, env = process.env, ...deps } = {}) {
  const takes = new Set(['--wait', '--target']);
  const id = argv.find((x, i) => !x.startsWith('--') && !takes.has(argv[i - 1]));
  const val = (flag) => argv.flatMap((x, i) => (x === flag && argv[i + 1] !== undefined ? [argv[i + 1]] : []));
  const wait = val('--wait').pop();
  const waitMin = wait === undefined ? WAIT_MS / 60_000 : Number(wait);
  if (!id || !Number.isFinite(waitMin) || waitMin < 0) { console.error(USAGE); process.exitCode = 2; return null; }
  const json = argv.includes('--json');
  let st = store;
  if (!st) {
    const [{ makeStore }, { settings }] = await Promise.all([import('../store.mjs'), import('../run.mjs')]);
    st = await makeStore({ by: hook.id, repo: settings().repo });
  }
  const targets = val('--target');
  const r = await installCheck({
    build: id, store: st, env, waitMs: waitMin * 60_000, ...(targets.length ? { targets } : {}), fix: !argv.includes('--no-fix'), dry: argv.includes('--dry-run') || argv.includes('--dry'),
    log: json ? () => {} : (l) => console.error(l), ...deps,
  });
  console.log(json ? JSON.stringify(r, null, 2) : summary(r));
  process.exitCode = !r.checked ? 2 : r.ok ? 0 : 1;
  return r;
}

// not awaited: main imports run.mjs, whose own imports must settle first (the same reason as in fix-pr.mjs)
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch((e) => { console.error(e?.message || String(e)); process.exitCode = 1; });
