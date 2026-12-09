#!/usr/bin/env node
/**
 * Fix PRs (fix-pr@1): red CI is fixed by its own PR off main. Brett, Nov 30 2026 (voice): "a build runs CI once. If that
 * CI fails, the lander does NOT push fixes onto the build own branch and rerun CI there. Instead a fix session makes the
 * fix as its own small PR (its own branch off main, only the fix), runs CI once on that, and merges it by itself. Then
 * the original build lands on top without another full rerun of the failing cycle. A fix PR that fails gets another fix
 * session, same way, until it works; never a hand fix, never a skip."
 *
 * Rule 15 (Dec 7 2026, the Tighten Up Watchdog review) replaces the last sentence of that rule (`FIX_RULE`):
 *   - a fix starts right away: no backoff before its session, `open` answers `startNow`;
 *   - it lands before its build while the line holds: the original keeps its place and the fix goes in right ahead of
 *     it (`holdsLine`, `landsBefore`);
 *   - it gets ONE attempt. A failed fix stops: no attempt n + 1 is opened, the build is marked `failed` with the
 *     reason (`failure.retry: hold`, `failure.stopped`, `failure.fixFailed`) and Brett's phone is pinged once through
 *     the console's alert hub (`stopFailedFix`, `failFix`). `lander retry <build>` is the way on.
 *
 * This file is the lander's side of it (run.mjs calls it; nothing here merges anything):
 *   open     from a red CI verdict on a build: the fix build's record in the builds store (`fixFor` set, priority Urgent,
 *            `said` = Brett's rule, a hand build so the dispatcher never starts it and the lander lands it), the branch
 *            fix/<build>-<n> (`fixBranchName`) cut from origin/main on GitHub, and the link on the original's `fixPrs[]`. The fix
 *            build's ID is never made here (build-id@1): `id` is the one the lander asked the maker on the VPS for,
 *            with the words `fixBuildTitle` (usually fix-<build>-<n>). Once per
 *            attempt: a second call for the same attempt changes nothing. The session is started by `launch` (the
 *            fix brief, deploy/lander/fix-brief.md, through deploy/claude-headless.sh). A build whose fix failed gets
 *            no second one (rule 15): `open` stops it instead (`spent: true`) and opens nothing.
 *   stop     `stopFailedFix` / `failFix`: the one stop of a build whose fix failed. Marks it `failed` with the reason
 *            and sends the one phone alert (type `lander.fix-failed`). Once per failed fix: a second call changes
 *            nothing and sends nothing.
 *   sync     the links follow their fix builds: fix-pending → fix-open (the fix build finished: its PR) → fix-landed,
 *            or ci-red (its one CI run was red). Pure over the store's builds; the lander writes what changed.
 *   status   one build's fix PRs (fix-prs@1: the same record REST, MCP, the CLI and voice answer with)
 *   list     every build with a fix chain, the open ones first
 *   greenMerge  did a fix build's PR merge green (the lander's own merge on a green head)? The lander asks it before it
 *            merges the original right after its fix (merge-after-fix@1, run.mjs).
 *
 *   branch   the branch of a fix build: the one name the opener cuts, the fix session pushes to and the lander opens the
 *            PR on (`fixBranchName`, fix-branch@1). The record's own `branch` when the fix build is filed, else the name.
 *
 *   node deploy/lander/fix-pr.mjs status <build> [--json]
 *   node deploy/lander/fix-pr.mjs branch <fix build> [--json]            the fix build's branch (its record's)
 *   node deploy/lander/fix-pr.mjs branch <build> --attempt <n> [--json]  the branch of fix attempt n of <build>
 *   node deploy/lander/fix-pr.mjs list [--open] [--json]
 * Contract: framework/spec/LANDING-LINE.md ("Red CI: the fix goes out as its own PR"); records: framework/core/fix-pr.mjs.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as F from '../../framework/core/fix-pr.mjs';
import * as P2 from '../../framework/core/pipeline-status.mjs';
import * as L from './lander-core.mjs';
import { defaultSend } from './fix-merge-alert.mjs';

export const SCHEMA = 'fix-pr@1';
/** The fix build's one step (a hand build's step: hand-build@1). */
export const STEP = 's1';
/** The model label a fix build's step carries until the triage gate has answered for its session. */
export const FIX_STEP_MODEL = 'Fable';
const str = (v, n = 300) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const nowIso = () => new Date().toISOString();
const REPO_URL = (slug) => (slug ? `https://github.com/${slug}` : '');
const line1 = (v, n = 300) => str(v, 4000).replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * Rule 15 (Dec 7 2026), as data: a fix starts right away, lands before its build while the line holds, and gets one
 * attempt; a failed fix stops, marks the build `failed` and pings the phone once. Every part of this file reads it.
 */
export const FIX_RULE = Object.freeze({ rule: 15, at: '2026-12-07', attempts: 1, start: 'now', lands: 'before-build', line: 'holds', onFail: Object.freeze(['stop', 'mark-failed', 'alert-once']) });
/** How many fix attempts one red CI verdict gets. */
export const FIX_ATTEMPTS = FIX_RULE.attempts;
/** The phone alert of a failed fix (notify-types@1: source `pipeline`, key prefix `lander:fix-failed:`). */
export const FIX_FAILED_NOTIFY_TYPE = 'lander.fix-failed';
export const FIX_FAILED_KEY_PREFIX = 'lander:fix-failed:';
export const FIX_FAILED_SOURCE = 'pipeline';

/**
 * The branch of a fix build (fix-branch@1): the one maker, `framework/core/fix-pr.mjs`, exported here for the lander
 * and its shell callers (`fix-pr.mjs branch`). Pure, no I/O. `fixBranchName(build, attempt)` → `fix/<build>-<n>`;
 * `fixBranchName(fixBuildId)` → the same branch from the fix build's own id.
 */
export const fixBranchName = F.fixBranchName;
/**
 * The branch of a fix build as the store has it: the record's own `branch` (filed by `open`), else the link's on the
 * original, else the name. `attempt` set = `build` is the original; else `build` is the fix build. Reads only.
 * → { ok, build (the fix build's id, '' when not filed), branch, from: 'record' | 'link' | 'name' }
 */
export function branchOf({ store = null, build = '', attempt = 0 } = {}) {
  const id = str(build, 80); const n = Number(attempt) || 0;
  let all = []; try { all = store ? store.read() : []; } catch { all = []; }
  if (n) {
    const link = F.normFixPrs(all.find((b) => b.id === id)?.fixPrs).find((l) => l.attempt === n) || null;
    const rec = (link && all.find((b) => b.id === link.build)) || all.find((b) => { const ff = F.normFixFor(b.fixFor); return ff && ff.build === id && ff.attempt === n && b.status !== 'archived'; }) || null;
    if (str(rec?.branch, 200)) return { ok: true, build: rec.id, branch: str(rec.branch, 200), from: 'record' };
    if (link?.branch) return { ok: true, build: link.build, branch: link.branch, from: 'link' };
    return { ok: !!id, build: '', branch: fixBranchName(id, n), from: 'name' };
  }
  const rec = all.find((b) => b.id === id) || null;
  if (rec && isFixBuild(rec) && str(rec.branch, 200)) return { ok: true, build: rec.id, branch: str(rec.branch, 200), from: 'record' };
  return { ok: !!id, build: rec && isFixBuild(rec) ? rec.id : '', branch: fixBranchName(id), from: 'name' };
}

/** The original a build's fix chain belongs to: the build itself, or the build a fix build is for. */
export const originalId = (b) => F.normFixFor(b?.fixFor)?.build || str(b?.id, 80);
/** Is this build a fix build (it carries `fixFor`)? */
export const isFixBuild = (b) => !!F.normFixFor(b?.fixFor);

/**
 * The fix build's record, pure: a Pipeline 2.0 hand build (it runs beside the line, the dispatcher and the watchdog
 * never start it, the lander lands it) that is `building` on its one step, on fix/<build>-<n>.
 *   orig = the original build, id = the fix build's ID (from the maker), n = the attempt, head = the head whose CI run
 *   was red, failing = the red checks, why = the failure in one line, pr = the original's PR
 */
export function fixBuildRecord(orig, { id, branch = fixBranchName(id), n, head = '', failing = [], why = '', pr = 0, at = nowIso(), by = 'lander' } = {}) {
  const title = `Fix CI: ${str(orig.title || orig.id, 240)} (attempt ${n})`;
  const fixFor = F.normFixFor({ build: orig.id, attempt: n, failedHead: head, failedChecks: failing });
  const detail = [
    `Fix build for \`${orig.id}\`${pr ? ` (PR #${pr})` : ''}, attempt ${n}. Its one CI run was red on ${str(head, 9) || 'its head'}${fixFor.failedChecks.length ? `: ${fixFor.failedChecks.join(', ')}` : ''}.`,
    str(why, 600),
    `The fix goes out as its own PR: branch \`${branch}\`, cut from main, only the fix. The lander lands it with one CI run, then lands \`${orig.id}\` on top.`,
    `It starts right away, lands before \`${orig.id}\` while the line holds, and gets one attempt: a failed fix stops, \`${orig.id}\` is marked failed with the reason and Brett is pinged once.`,
  ].filter(Boolean).join('\n');
  const step = P2.transition({ id: STEP, text: title, title: `Fix the red checks of ${orig.id}`, phase: 1, model: FIX_STEP_MODEL, branch }, 'building', { at, by, kind: 'step', why: `fix attempt ${n} for ${orig.id}` }).rec;
  return P2.transition({
    id, title, detail, source: 'lander', branch, createdAt: at, updatedAt: at, flow: P2.FLOW, priority: 'P0',
    hand: { at, by: str(by, 80) }, fixFor,
    origin: { said: F.FIX_RULE_SAID, at: `${F.FIX_RULE_AT}T00:00:00.000Z`, source: 'voice', by: str(by, 120), verbatim: true },
    notes: [{ text: `Fix build: opened by the lander for ${orig.id}${pr ? ` (PR #${pr})` : ''}, attempt ${n}, on ${branch} (off main). Red checks: ${fixFor.failedChecks.join(', ') || 'see the log'}. It lands by itself, then ${orig.id} lands on top.`, at, by }],
    steps: [step],
  }, 'building', { at, by, why: `fix attempt ${n} for ${orig.id}` }).rec;
}

/**
 * Cut fix/<build>-<n> from origin/main on GitHub (the lander merges from GitHub, never from a folder). A branch that is
 * there already (an earlier tick got this far) is left as it is. → { ok, branch, sha, created } | { ok: false, why }
 */
export function cutFixBranch({ git, remote = 'origin', base = 'main', branch }) {
  const ref = (b) => git(['rev-parse', '-q', '--verify', `refs/remotes/${remote}/${b}`]);
  const f = git(['fetch', '-q', remote, `+refs/heads/${base}:refs/remotes/${remote}/${base}`], { timeout: 180000 });
  if (f.code) return { ok: false, why: `fetch ${remote} ${base}: ${str(f.err, 200)}` };
  git(['fetch', '-q', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], { timeout: 180000 });
  const have = ref(branch);
  if (!have.code && have.out) return { ok: true, branch, sha: have.out, created: false };
  const main = ref(base);
  if (main.code || !main.out) return { ok: false, why: `${remote}/${base} is not there` };
  const p = git(['push', '-q', remote, `${main.out}:refs/heads/${branch}`], { timeout: 90000 });
  if (p.code) return { ok: false, why: `push ${branch}: ${str(p.err, 200)}` };
  git(['fetch', '-q', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], { timeout: 180000 });
  return { ok: true, branch, sha: main.out, created: true };
}

/**
 * Open the fix for a red CI verdict on `build` (the original). → { ok, build (the fix build's id), branch, attempt,
 * created, link, record, why }. Idempotent per attempt: an attempt that is already on its way (fix-pending / fix-open)
 * is answered as it is, and a fix build that already stands for the attempt (an earlier tick got that far) is taken.
 * `id` = the build ID for a new fix build, asked of the one maker by the caller (`needsId` in the answer says one is
 * needed: call again with it). No id is ever made here.
 * Rule 15: a fix gets one attempt. When the fix for this red head has failed, nothing is opened: the build is stopped
 * (`stopFailedFix`) and the answer is { ok: false, spent: true, stopped, reason, alert, alerted (a promise: the one
 * phone alert) }. A fix that is opened answers `startNow: true`: its session starts with no backoff.
 *   resent  true: the build was stopped on its failed fix and Brett sent it again since (`lander retry <build>`). The
 *           new landing run has its own one attempt, on the same red head too: CI is never run again on a red head,
 *           so a re-sent build is red on the head its failed fix was for. The caller knows of the re-send (the
 *           runner's note of the stop); the link alone does not show it.
 *   send    overrides the alert hub call of that stop (tests); env AXF_LANDER_NOTIFY=off sends nothing
 *   store   the lander's seam: read(), write(id, change), create(record)
 *   git     the lander's git runner; `dry` cuts no branch and writes nothing
 */
export function open({ store, git, s = { remote: 'origin', base: 'main' }, build, id: givenId = '', head = '', failing = [], why = '', pr = 0, at = nowIso(), by = 'lander', dry = false, resent = false, log = () => {}, send, env = process.env } = {}) {
  const all = store.read();
  const orig = all.find((b) => b.id === (typeof build === 'string' ? build : build?.id));
  if (!orig) return { ok: false, why: `no build ${typeof build === 'string' ? build : build?.id || '<build>'}` };
  if (isFixBuild(orig)) return { ok: false, why: `${orig.id} is a fix build: a fix is opened for ${originalId(orig)}, never for a fix` };
  const last = F.lastFixPr(orig);
  // an attempt that is on its way is the answer: one fix at a time per build
  const live = last && ['fix-pending', 'fix-open'].includes(last.state) ? last : null;
  // rule 15: the one attempt is used. No attempt n + 1: the build stops, marked failed, one phone alert
  if (!live && !resent && spentFix(orig, { builds: all, head })) {
    const st = stopFailedFix({ store, build: orig.id, at, by, dry, log, send, env });
    return { ok: false, spent: true, stopped: st.stopped, build: st.fix, attempt: st.attempt, reason: st.reason, alert: st.alert, alerted: st.alerted, why: st.reason || st.why };
  }
  const n = live ? live.attempt : F.nextFixAttempt(orig);
  const checks = F.normFixFor({ build: orig.id, attempt: n, failedHead: head, failedChecks: failing }).failedChecks;
  // the fix build of this attempt, when it is there already: the link's, else an open record that names this attempt
  const standing = (live ? all.find((b) => b.id === live.build) : null)
    || all.find((b) => { const ff = F.normFixFor(b.fixFor); return ff && ff.build === orig.id && ff.attempt === n && b.status !== 'archived' && b.failure?.retry !== 'closed'; }) || null;
  // an archived fix build is over: it is never opened (or started) again; the lander closes the attempt on the link
  if (standing && (standing.status === 'archived' || standing.archived === true)) return { ok: false, archived: true, build: standing.id, attempt: n, why: `fix build ${standing.id} is archived: it is not started again` };
  const id = standing?.id || str(givenId, 80);
  if (!id) return { ok: false, needsId: true, title: F.fixBuildTitle(orig.id, n), attempt: n, why: `fix attempt ${n} needs a build ID from the maker (build-id@1)` };
  const branch = str(standing?.branch, 200) || live?.branch || fixBranchName(id);
  if (dry) return { ok: true, build: id, branch, attempt: n, created: !live, link: live || F.normFixPr({ build: id, pr: 0, branch, attempt: n, state: 'fix-pending', at }), startNow: true, dry: true };
  const cut = cutFixBranch({ git, remote: s.remote, base: s.base, branch });
  if (!cut.ok) return { ok: false, build: id, branch, attempt: n, why: cut.why };
  let record = standing;
  let created = false;
  if (!record) {
    if (typeof store.create !== 'function') return { ok: false, build: id, branch, attempt: n, why: 'the builds store cannot create a build (store.create is missing)' };
    const made = store.create(fixBuildRecord(orig, { id, branch, n, head, failing: checks, why, pr, at, by }));
    if (!made?.ok) return { ok: false, build: id, branch, attempt: n, why: `the fix build was not created: ${str(made?.why, 300) || 'the store refused it'}` };
    record = made.build; created = true;
    log(`${orig.id}: fix build ${id} created (attempt ${n}, ${branch} off ${s.base} at ${str(cut.sha, 9)})`);
  }
  const link = F.normFixPr({ build: id, pr: live?.pr || 0, branch, attempt: n, state: live?.state || 'fix-pending', at: live?.at || at });
  if (!live) {
    const w = store.write(orig.id, { fixPrs: F.withFixPr(orig.fixPrs, link), note: `Lander: CI was red on ${str(head, 9) || 'its head'}${checks.length ? ` (${checks.slice(0, 3).join(', ')})` : ''}: fix attempt ${n} goes out as its own PR (${id}, ${branch} off ${s.base}). Nothing is pushed onto this build's branch and CI is not run on it again.` });
    if (!w.ok) return { ok: false, build: id, branch, attempt: n, created, record, why: `the link was not written: ${str(w.why, 300)}` };
    if (!F.lastFixPr(w.build)) return { ok: false, build: id, branch, attempt: n, created, record, why: 'the builds store does not keep `fixPrs` (its builds@1 contract does not name it): update the checkout' };
  }
  return { ok: true, build: id, branch, attempt: n, created, link, record, sha: cut.sha, startNow: true, needsLook: n >= F.FIX_BANNER_AFTER, why: '' };
}

// ------------------------------------------------------------------ rule 15: one attempt, then the build stops

/**
 * The failed fix of a build, when its one attempt is used: the newest link, closed as `ci-red` (its CI run was red, it
 * could not land, or it was archived with nothing to land). null while a fix is on its way, once one has landed, and
 * for a build that never had one. `head` (the red head a new fix is asked for): a fix that failed for another head
 * does not count, so a build Brett re-sent gets its one attempt on a new red head. A head that is not known counts
 * as the same one. Pure.
 */
export function spentFix(orig, { builds = [], head = '' } = {}) {
  const last = F.lastFixPr(orig);
  if (!last || last.state !== 'ci-red') return null;
  const fix = (Array.isArray(builds) ? builds : []).find((b) => b?.id === last.build) || null;
  const was = F.normFixFor(fix?.fixFor)?.failedHead || '';
  const now = /^[0-9a-f]{7,64}$/i.test(String(head || '')) ? String(head).toLowerCase() : '';
  if (was && now && was !== now) return null;
  return last;
}

/** Why a fix failed, in one line: what the lander wrote on the fix build when it closed it, else the red run. Pure. */
export function fixFailReason(link, fix = null, why = '') {
  const pr = Number(link?.pr) || Number(String(fix?.pr || '').replace(/^#/, '')) || 0;
  const f = fix?.failure && typeof fix.failure === 'object' ? fix.failure : {};
  const said = line1(why, 300) || line1(f.why, 300) || line1(f.stopped, 300)
    || (fix && (fix.status === 'archived' || fix.archived === true) ? 'it was archived with nothing to land' : 'its one CI run was red');
  return `fix ${str(link?.build, 80) || 'build'}${pr ? ` (PR #${pr})` : ''} failed: ${said.replace(/[.\s]+$/, '')}. A fix gets one attempt: no second one is started.`;
}

/**
 * The store change that stops a build whose fix failed (pure): `failed`, held for Brett with the reason
 * (`failure.retry: hold`, `needsBrett`, `stopped`), and `failure.fixFailed` = { at, attempt, build, pr, why, alert: { at } }
 * (the alert's once-marker is written with the stop, before anything is sent, so one failed fix is one alert at most).
 * → { change, link, fix, reason } | null when the build has no failed fix, or is stopped for this one already.
 */
export function stopChange(orig, { builds = [], why = '', at = nowIso() } = {}) {
  const link = F.lastFixPr(orig);
  if (!link || link.state !== 'ci-red') return null;
  const f = orig?.failure && typeof orig.failure === 'object' ? orig.failure : {};
  if (orig.status === 'failed' && f.retry === 'hold' && Number(f.fixFailed?.attempt) === link.attempt) return null;
  const fix = (Array.isArray(builds) ? builds : []).find((b) => b?.id === link.build) || null;
  const reason = fixFailReason(link, fix, why);
  const pr = Number(link.pr) || 0;
  const { notBefore: _due, ...rest } = f;
  return {
    link, fix, reason,
    change: {
      status: 'failed',
      failure: { ...rest, kind: str(f.kind, 40) || 'ci-red', status: str(f.status, 40) || str(orig.status === 'failed' ? orig.failedFrom : orig.status, 40), at: str(f.at, 40) || at, retry: 'hold', needsBrett: true, stopped: reason, resume: 'same', notBefore: '', fixFailed: { at, attempt: link.attempt, build: link.build, pr, why: reason, alert: { at } } },
      note: `Lander: ${reason} This build is failed and stops here; Brett is told once. \`lander retry ${orig.id}\` sends it again.`,
    },
  };
}

/** The phone alert of a failed fix (pure): what broke and what was done, in plain lines. `build` = the original. */
export function fixFailedAlert({ build, link, reason = '', failing = [] } = {}) {
  const id = str(typeof build === 'object' && build ? build.id : build, 80);
  const title = line1(typeof build === 'object' && build ? build.title : '', 120) || id;
  const checks = [...new Set((Array.isArray(failing) ? failing : []).map((c) => line1(c, 80)).filter(Boolean))].slice(0, 6);
  const target = `row:${id}`;
  const n = Number(link?.attempt) || 1;
  return {
    source: FIX_FAILED_SOURCE, key: `${FIX_FAILED_KEY_PREFIX}${id}:${n}`, severity: 'error', link: target,
    title: `Fix failed, build stopped: ${title}`.slice(0, 200),
    body: [
      `What broke: ${line1(reason, 600) || 'the fix for its red CI run failed.'}`,
      checks.length ? `Red checks of the build: ${checks.join(', ')}.` : '',
      `What was done: ${id} is marked failed and stops. No second fix is started.`,
      `To send it again: lander retry ${id}`,
    ].filter(Boolean).join('\n').slice(0, 1500),
    meta: { kind: FIX_FAILED_NOTIFY_TYPE, build: id, target, status: 'failed', attempt: n, ...(link?.build ? { fixBuild: str(link.build, 80) } : {}), ...(Number(link?.pr) ? { pr: Number(link.pr) } : {}) },
  };
}

/** Send one alert through the console's alert hub. Never throws. → { sent, key, why? } */
export async function sendFixFailedAlert(alert, { send, env = process.env } = {}) {
  if (!alert?.meta?.build) return { sent: false, key: '', why: 'no build id' };
  if (!send && env.AXF_LANDER_NOTIFY === 'off') return { sent: false, key: alert.key, why: 'notify is off' };
  try {
    const ok = await (send ?? defaultSend(env))(alert);
    return ok ? { sent: true, key: alert.key } : { sent: false, key: alert.key, why: 'the console did not take it' };
  } catch (e) {
    return { sent: false, key: alert.key, why: str(e?.message || e, 200) || 'send failed' };
  }
}

/**
 * Stop a build whose fix failed (rule 15). The store write is done when this returns: the build is `failed` with the
 * reason and no fix is on its way. The one phone alert is on its way: `alerted` resolves to { sent, key, why? } and
 * never rejects. A build that is stopped for this fix already is left as it is and nothing is sent (`stopped: false`).
 * → { ok, stopped, build, fix, attempt, reason, alert, alerted, why }
 */
export function stopFailedFix({ store, build, why = '', at = nowIso(), by = 'lander', dry = false, log = () => {}, send, env = process.env } = {}) {
  const none = (w, more = {}) => ({ ok: false, stopped: false, build: str(typeof build === 'string' ? build : build?.id, 80), fix: '', attempt: 0, reason: '', alert: null, alerted: Promise.resolve({ sent: false, key: '', why: w }), why: w, ...more });
  let all = []; try { all = store.read(); } catch (e) { return none(`the builds store was not read: ${str(e?.message || e, 200)}`); }
  const orig = all.find((b) => b.id === (typeof build === 'string' ? build : build?.id));
  if (!orig) return none(`no build ${typeof build === 'string' ? build : build?.id || '<build>'}`);
  const link = F.lastFixPr(orig);
  if (!link || link.state !== 'ci-red') return none(`${orig.id} has no failed fix`);
  const c = stopChange(orig, { builds: all, why, at });
  const base = { ok: true, build: orig.id, fix: link.build, attempt: link.attempt };
  if (!c) return { ...base, stopped: false, reason: str(orig.failure?.stopped, 600), alert: null, alerted: Promise.resolve({ sent: false, key: '', why: 'already stopped for this fix: the alert went out once' }), why: '' };
  const alert = fixFailedAlert({ build: orig, link: c.link, reason: c.reason, failing: orig.failure?.failing || F.normFixFor(c.fix?.fixFor)?.failedChecks || [] });
  if (dry) return { ...base, stopped: true, dry: true, reason: c.reason, alert, alerted: Promise.resolve({ sent: false, key: alert.key, why: 'dry run' }), why: '' };
  const w = store.write(orig.id, c.change);
  if (!w?.ok) return { ...base, ok: false, stopped: false, reason: c.reason, alert, alerted: Promise.resolve({ sent: false, key: alert.key, why: 'the stop was not written' }), why: `the stop was not written: ${str(w?.why, 300) || 'the store refused it'}` };
  log(`${orig.id}: ${c.reason} Marked failed; one phone alert (${by}).`);
  const alerted = sendFixFailedAlert(alert, { send, env }).then((a) => { log(`${orig.id}: phone alert ${a.sent ? 'sent' : `not sent (${a.why || 'no answer'})`}`); return a; });
  return { ...base, stopped: true, reason: c.reason, alert, alerted, why: '' };
}

/** `stopFailedFix`, with the alert awaited. → the same answer, `alerted` = { sent, key, why? }. Never throws. */
export async function failFix(opts = {}) {
  const r = stopFailedFix(opts);
  return { ...r, alerted: await r.alerted };
}

/**
 * The builds the line holds for (rule 15): an original whose fix is on its way keeps its place, and its fix lands
 * right ahead of it. → [{ build, fix, attempt, state, branch }], in the order given. Pure.
 */
export function holdsLine(builds) {
  return (Array.isArray(builds) ? builds : []).filter((b) => b?.id && !isFixBuild(b) && !['landed', 'archived'].includes(b.status) && b.archived !== true).map((b) => {
    const l = F.lastFixPr(b);
    return l && ['fix-pending', 'fix-open'].includes(l.state) ? { build: b.id, fix: l.build, attempt: l.attempt, state: l.state, branch: l.branch } : null;
  }).filter(Boolean);
}
/** The build a fix build lands before (its original), '' for any other build. Pure. */
export const landsBefore = (b) => (isFixBuild(b) ? originalId(b) : '');

/**
 * Where a fix build stands, as its link says it: fix-pending (its session works), fix-open (finished: in the line, its
 * PR), fix-landed (on main), ci-red (its one CI run was red, or it was closed as red). Pure.
 */
export function linkStateOf(fix) {
  if (!fix) return 'fix-pending';
  if (fix.status === 'landed') return 'fix-landed';
  // closed by the lander (its one CI run was red, or it could not land): its one attempt is used (rule 15)
  if (fix.failure?.retry === 'closed') return 'ci-red';
  if (L.isLanding(fix)) return 'fix-open';
  return 'fix-pending';
}

/**
 * A fix build's merge, as the lander recorded it (merge-after-fix@1): is the fix PR on main, and did it get there
 * through a green CI run? This is where the "fix PR merged green" of Brett's rule (Dec 2 2026: "when a build's CI fix
 * PR merges green, merge the original PR right away") is read: the fix build is `landed`, its merge record names the
 * PR and the merge commit, and that merge was the lander's own (pinned to the head CI went green on). A merge by hand
 * counts only with CI `success` on it; a CI skip never counts. Pure.
 * → { merged, ciGreen, pr, mergeSha, at, why ('' when merged green) }
 */
export function greenMerge(fix, link = null) {
  const m = fix?.landing?.lastMerge && typeof fix.landing.lastMerge === 'object' ? fix.landing.lastMerge : {};
  const pr = Number(m.pr) || Number(fix?.landed?.pr) || Number(link?.pr) || 0;
  const mergeSha = str(m.sha || fix?.landed?.sha, 64);
  const merged = !!fix && fix.status === 'landed' && !!mergeSha;
  const ciGreen = merged && m.ciSkipped !== true && (m.byHand ? m.ci === 'success' : (fix.landed?.ci ?? 'success') === 'success');
  const why = !fix ? 'the fix build is not in the builds store' : !merged ? `${fix.id} has no merge on record` : !ciGreen ? `${fix.id} merged without a green CI run (${m.ciSkipped ? 'CI skip' : m.byHand ? `by hand, CI ${m.ci || 'unknown'}` : `CI ${fix.landed?.ci}`})` : '';
  return { merged, ciGreen, pr, mergeSha, at: str(m.at || fix?.landed?.mergedAt, 40), why };
}

/**
 * The links that no longer say what their fix builds say: → [{ id (the original), fixPrs (the whole list, to write),
 * changed: [{ attempt, from, to, pr }] }]. Only the newest link of a build moves; a link never leaves `fix-landed` or
 * `ci-red`. Pure.
 */
export function sync(builds, { at = nowIso() } = {}) {
  const by = new Map((Array.isArray(builds) ? builds : []).filter((b) => b?.id).map((b) => [b.id, b]));
  const out = [];
  for (const b of by.values()) {
    const links = F.normFixPrs(b.fixPrs); const last = links.at(-1);
    if (!last || ['fix-landed', 'ci-red'].includes(last.state)) continue;
    const fix = by.get(last.build);
    const to = linkStateOf(fix);
    const pr = Number(L.prInFlight(fix)) || Number(L.landingOf(fix).merged.at(-1)) || Number(String(fix?.pr || '').replace(/^#/, '')) || last.pr || 0;
    if (to === last.state && pr === last.pr) continue;
    out.push({ id: b.id, fixPrs: F.withFixPr(links, { ...last, state: to, pr, at: to === last.state ? last.at : at }), changed: [{ attempt: last.attempt, from: last.state, to, pr }] });
  }
  return out;
}

/** One build's fix PRs (fix-prs@1), or null when the build is not there. `slug` (owner/repo) makes the PR links. */
export function status({ store, build, slug = '' } = {}) {
  const all = store.read();
  const b = all.find((x) => x.id === build);
  if (!b) return null;
  const orig = isFixBuild(b) ? all.find((x) => x.id === originalId(b)) || null : b;
  const view = F.fixPrsView(b, { builds: all, repoUrl: REPO_URL(slug) });
  const onFix = !!b.landing?.onFix;
  // a fix build answers with the chain it is part of, so both ends show the same thing
  const chain = orig && orig !== b ? F.fixPrsView(orig, { builds: all, repoUrl: REPO_URL(slug) }).fixPrs : view.fixPrs;
  return { ok: true, ...view, state: F.fixFlowState(b, { onFix }), chain, original: orig ? orig.id : originalId(b), status: b.status };
}

/** Every build with a fix chain, the ones still on their way first, then the newest. `open`: only those. */
export function list({ store, slug = '', open: onlyOpen = false } = {}) {
  const all = store.read();
  const rows = all.filter((b) => F.normFixPrs(b.fixPrs).length).map((b) => {
    const v = F.fixPrsView(b, { builds: all, repoUrl: REPO_URL(slug) });
    return { build: b.id, title: v.title, status: b.status, state: F.fixFlowState(b, { onFix: !!b.landing?.onFix }), attempts: v.count, needsLook: v.needsLook, label: v.label, tone: v.tone, fixPrs: v.fixPrs, at: v.fixPrs.at(-1)?.at || '' };
  });
  const isOpen = (r) => r.status !== 'landed' && r.state !== '';
  return rows.filter((r) => !onlyOpen || isOpen(r)).sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || String(b.at).localeCompare(String(a.at)));
}

// ------------------------------------------------------------------ CLI

export async function main(argv) {
  const [cmd = 'list', ...rest] = argv;
  const json = rest.includes('--json');
  const print = (o, text) => console.log(json ? JSON.stringify(o) : text);
  if (cmd === 'branch') {
    // shell callers (the launcher, a session) read the same value Node callers do; the store is asked first, and a
    // host without one still gets the name
    const id = rest.find((x, i) => !x.startsWith('--') && rest[i - 1] !== '--attempt');
    const at = rest.indexOf('--attempt'); const n = at >= 0 ? Number(rest[at + 1]) : 0;
    if (!id || (at >= 0 && !(Number.isInteger(n) && n > 0))) { console.error('usage: fix-pr.mjs branch <fix build> [--json] | branch <build> --attempt <n> [--json]'); process.exitCode = 2; return; }
    let st = null;
    try { const { makeStore } = await import('./store.mjs'); const { settings } = await import('./run.mjs'); st = await makeStore({ repo: settings().repo }); } catch { st = null; }
    const r = branchOf({ store: st, build: id, attempt: n });
    return print({ $axf: 'fix-branch@1', ...r }, r.branch);
  }
  const { makeStore } = await import('./store.mjs');
  const { settings } = await import('./run.mjs');
  const s = settings();
  const store = await makeStore({ repo: s.repo });
  if (cmd === 'status') {
    const id = rest.find((x) => !x.startsWith('--'));
    const r = id ? status({ store, build: id, slug: s.slug }) : null;
    if (!r) { process.exitCode = 2; return print({ ok: false, error: `no build ${id || '<build>'}` }, `no build ${id || '<build>'}`); }
    const lines = [
      `${r.build}: ${r.fixFor ? `fixes ${r.fixFor.build} (attempt ${r.fixFor.attempt})` : r.count ? r.label : 'no fix PRs'}${r.state ? ` · ${F.FIX_STATE_LABEL[r.state]}` : ''}`,
      ...r.chain.map((l) => `  ${l.attempt}. ${l.build}${l.pr ? ` #${l.pr}` : ''} · ${l.branch} · ${l.label}${l.at ? ` · ${l.at}` : ''}`),
    ];
    return print(r, lines.join('\n'));
  }
  if (cmd === 'list') {
    const rows = list({ store, slug: s.slug, open: rest.includes('--open') });
    return print({ ok: true, $axf: 'fix-prs-list@1', builds: rows }, rows.map((r) => `${r.build} · ${r.label}${r.needsLook ? ' · needs a look' : ''}`).join('\n') || 'no build has a fix PR');
  }
  console.error('usage: fix-pr.mjs status <build> [--json] | list [--open] [--json] | branch <fix build> | branch <build> --attempt <n>');
  process.exitCode = 2;
}

// not awaited: main imports run.mjs, which imports this module; a top-level await here would wait on itself (exit 13)
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch((e) => { console.error(e?.message || String(e)); process.exitCode = 1; });
