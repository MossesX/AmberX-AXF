/**
 * dead-line-pass — the Watchdog's "dead line" stage: nothing dead may hold the line (Brett, Dec 5 2026: "you need to
 * fix it. Put a rule in the VPS in the watchdog so it doesn't happen again.").
 *
 * Seen Dec 4-5 2026, for about a day, with every slot free and the dispatcher launching 0 each minute:
 *   1. a failed build held the active place. Its branch had no diff against main (the fix had landed in another PR),
 *      so it could never go green;
 *   2. a step said `building` with no session (its session ended with exit 129, hangup).
 *
 * The stage runs inside the watchdog pass that already exists (watchdog.mjs exports it as a watch; the build
 * watchdog's host pass runs every watch each cron minute). It decides nothing itself: the two rules are the pure cores
 * in ./rules/. Every pass:
 *
 *   dead holder   the build that holds the active place, how long it has held it and how many files its branch would
 *                 still bring to main go to checkDeadHolder (./rules/dead-holder.mjs):
 *                   close-landed  the build is marked landed through the builds store ("already landed: no diff against
 *                                 main"), with the commit on main that carried its work as the merge evidence. When the
 *                                 store's own guards refuse that (no PR on record), the build steps aside instead, so
 *                                 the line moves either way;
 *                   step-aside    the failed build keeps its failed status and its fix flow and gives up the active
 *                                 place (`aside: { at, by, why }`, the contract's mark in pipeline-status.mjs).
 *   ghost steps   the live tmux sessions and claude processes go to findGhostSteps (./rules/ghost-step.mjs). Each ghost
 *                 is reset: failed where it stood, then back to `ready` (not started) as the next attempt, its build
 *                 back in the dispatcher's line; its dead session's build lock is released. The dispatcher relaunches
 *                 it: this stage never starts a session, and never touches the Pipeline Autofixer.
 *
 * Each clear sends one phone alert through the console's alerts API (axf.notify@1; types watchdog.dead-holder-cleared
 * and watchdog.ghost-step-reset) and appends one row to the cleared log (data-store@1, the plugin's data folder).
 * A store or a session list that cannot be read clears nothing and alerts (at most once an hour).
 *
 * Settings (the plugin's settings document, read through data-store@1):
 *   watchdog.deadLine.enabled            default on
 *   watchdog.deadLine.deadHolderMinutes  default 5
 *   watchdog.deadLine.ghostStepMinutes   default 5
 *   watchdog.deadLine.alert              default on (off: the clear still happens and is logged, no alert)
 *
 * Files in the plugin's data folder (pluginData, data-store@1):
 *   settings.json           the settings document (flat keys, or under `values`)
 *   dead-line.json          watchdog-dead-line@1: the last pass (when, the active build and whether it is dead, the
 *                           ghost steps now, what is waiting to be cleared and since when, what could not be read)
 *   dead-line-cleared.jsonl one row per clear: { at, kind, buildId, stepId, action, reason, … }
 *
 * Everything that touches the machine is a dependency (`deps`), so a test plants a store, a session list and a notify
 * sink and runs the same pass: runDeadLine({ now, deps: { readStore, withStore, diffAgainstMain, listTmux,
 * listClaude, notify, readSettings, appendCleared, readState, writeState, expectedState, releaseLock } }).
 *
 * Env: AXF_WATCHDOG_DEAD_LINE=off (the stage does nothing), AXF_WATCHDOG_DEAD_LINE_REPO (the checkout git runs in),
 * AXF_WATCHDOG_DEAD_LINE_MAIN (the ref that stands for main, default origin/main), AXF_WATCHDOG_DEAD_LINE_FETCH=off
 * (no `git fetch`), AXF_WATCHDOG_NOTIFY_LOG (alerts to a file: tests), AXF_PIPELINE_CONSOLE (the console container,
 * `off` = no alerts), AXF_PIPELINE_WORKTREES (where step worktrees live).
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as P2 from '../../../../framework/core/pipeline-status.mjs';
import { pluginData } from '../../../../framework/core/data-files.mjs';

export const SCHEMA = 'watchdog-dead-line@1';
export const STAGE = 'dead-line';
export const BY = 'watchdog';
export const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(HERE, '../../../..');
/** This plugin's folder name (its data folder is named after it; never spelled out). */
export const FOLDER = basename(HERE);

export const KEYS = Object.freeze({
  enabled: 'watchdog.deadLine.enabled',
  deadHolderMinutes: 'watchdog.deadLine.deadHolderMinutes',
  ghostStepMinutes: 'watchdog.deadLine.ghostStepMinutes',
  alert: 'watchdog.deadLine.alert',
});
export const DEFAULTS = Object.freeze({ enabled: true, deadHolderMinutes: 5, ghostStepMinutes: 5, alert: true });
export const FILES = Object.freeze({ settings: 'settings.json', state: 'dead-line.json', cleared: 'dead-line-cleared.jsonl' });
export const TYPES = Object.freeze({ deadHolder: 'watchdog.dead-holder-cleared', ghostStep: 'watchdog.ghost-step-reset', unreadable: 'watchdog.dead-line-unreadable' });
export const ALERT_SOURCE = 'watchdog';
export const ALERT_LINK = '#/settings/plugins/watchdog?tab=dead-line';
/** An "I could not read it" alert is sent again at most this often. */
export const UNREADABLE_ALERT_MIN = 60;
/** Never touched, whatever else is true. */
export const NEVER_TOUCH = /pipeline-autofixer|^(axf-)?autofix-/i;

const MIN = 60e3;
const str = (v, n = 400) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const num = (v) => { const n = Number(String(v ?? '').replace(/^#/, '')); return Number.isInteger(n) && n > 0 ? n : 0; };
const iso = (ms) => new Date(ms).toISOString();
const errText = (e) => str(e?.message ?? e, 300);

/* ------------------------------------------------------------------ settings */

const bool = (v, d) => (v === true || v === 'true' || v === 'on' || v === 1 || v === '1' ? true : v === false || v === 'false' || v === 'off' || v === 0 || v === '0' ? false : d);
const minutes = (v, d) => { const n = typeof v === 'string' && v.trim() ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1440 ? n : d; };
const pick = (doc, key) => {
  if (!doc || typeof doc !== 'object') return undefined;
  for (const d of [doc, doc.values, doc.settings]) {
    if (!d || typeof d !== 'object') continue;
    if (key in d) return d[key] && typeof d[key] === 'object' && 'value' in d[key] ? d[key].value : d[key];
    const nested = key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), d);
    if (nested !== undefined) return nested;
  }
  return undefined;
};

/** The stage's settings from the plugin's settings document (pure): flat keys, `values`, or nested objects. */
export function normSettings(doc) {
  return {
    enabled: bool(pick(doc, KEYS.enabled), DEFAULTS.enabled),
    deadHolderMinutes: minutes(pick(doc, KEYS.deadHolderMinutes), DEFAULTS.deadHolderMinutes),
    ghostStepMinutes: minutes(pick(doc, KEYS.ghostStepMinutes), DEFAULTS.ghostStepMinutes),
    alert: bool(pick(doc, KEYS.alert), DEFAULTS.alert),
  };
}

/* ------------------------------------------------------------------ what runs on this machine */

/** Every live tmux session name; [] when no tmux server runs; null when tmux cannot be asked (never "all dead"). */
export function listTmux() {
  const r = spawnSync('tmux', ['ls', '-F', '#S'], { encoding: 'utf8', timeout: 10000 });
  if (r.error) return null;
  if (r.status === 0) return String(r.stdout || '').split('\n').map((l) => l.trim()).filter(Boolean);
  return /no server running|no sessions|No such file or directory|error connecting/i.test(String(r.stderr || '')) ? [] : null;
}

const CLAUDE_ARGS = /(^|[\s/])claude(-headless\.sh)?(\s|$)|@anthropic-ai\/claude/;
const envOf = (text, name) => { const m = new RegExp(`(?:^|\\0)${name}=([^\\0]*)`).exec(text); return m ? m[1] : ''; };

/**
 * Every live claude process (the claude binary and the headless launcher that wraps it):
 * [{ pid, args, build, step, session }], build / step / session from the process's own AXF_BUILD_ID / AXF_BUILD_STEP /
 * AXF_SESSION. null when the process table cannot be read.
 */
export function listClaude({ proc = '/proc' } = {}) {
  let pids = null;
  try { pids = readdirSync(proc).filter((d) => /^\d+$/.test(d)); } catch { pids = null; }
  if (pids && pids.length) {
    const out = [];
    for (const pid of pids) {
      let args = '';
      try { args = readFileSync(join(proc, pid, 'cmdline'), 'utf8').split('\0').filter(Boolean).join(' '); } catch { continue; }
      if (!args || !CLAUDE_ARGS.test(args)) continue;
      let env = '';
      try { env = readFileSync(join(proc, pid, 'environ'), 'utf8'); } catch { /* another user's process: its arguments still name it */ }
      out.push({ pid: Number(pid), args: str(args, 2000), build: envOf(env, 'AXF_BUILD_ID'), step: envOf(env, 'AXF_BUILD_STEP'), session: envOf(env, 'AXF_SESSION') });
    }
    return out;
  }
  const r = spawnSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8', timeout: 10000, maxBuffer: 32 * 1024 * 1024 });
  if (r.error || r.status !== 0) return null;
  return String(r.stdout || '').split('\n').map((l) => /^\s*(\d+)\s+(.*)$/.exec(l)).filter((m) => m && CLAUDE_ARGS.test(m[2]))
    .map((m) => ({ pid: Number(m[1]), args: str(m[2], 2000), build: '', step: '', session: '' }));
}

/* ------------------------------------------------------------------ the active build and its diff against main */

/** Statuses in which a build's branch is expected to carry its work: from build-complete to the end of the landing run. */
export const DIFF_FROM = Object.freeze(P2.BUILD_FLOW.slice(P2.BUILD_FLOW.indexOf('build-complete'), P2.BUILD_FLOW.indexOf('landed')));
/** Is the build far enough for an empty branch to mean "already landed"? (A build still building has no diff yet.) */
export const diffMeans = (b) => !!b && (DIFF_FROM.includes(b.status) || (b.status === P2.FAILED && DIFF_FROM.includes(b.failedFrom)));

/**
 * Since when the build has held the active place in the state the rule judges: a failed build since it failed (a
 * failure the next pass retries is over well before the threshold and never loses the place), any other build since
 * it entered the active run.
 */
export function activeSinceOf(b) {
  if (!b) return '';
  if (b.status === P2.FAILED) return str(b.statusAt, 40);
  const first = (Array.isArray(b.statusLog) ? b.statusLog : []).find((l) => P2.ACTIVE.includes(l?.status));
  return str(first?.at, 40) || str(b.statusAt, 40);
}

/** The branches a build's work lives on: its landing branch, its own branch, and every live step's branch. */
export function branchesOf(b) {
  const out = [];
  const add = (v) => { const s = str(v, 200).trim(); if (s && s !== 'main' && !out.includes(s)) out.push(s); };
  add(b?.landing?.branch); add(b?.id ? `lander/${b.id}` : ''); add(b?.branch);
  for (const s of P2.liveSteps(b)) add(s.branch);
  return out;
}

/** The PR numbers a build has on record, the most telling first. */
export function prsOf(b) {
  const out = [];
  const add = (v) => { const n = num(v); if (n && !out.includes(n)) out.push(n); };
  add(b?.landed?.pr); add(b?.landing?.lastMerge?.pr); add(b?.landing?.pr); add(b?.pr); add(b?.prNumber);
  for (const s of P2.liveSteps(b)) add(s.prNumber);
  return out;
}

const prOfSubject = (s) => { const m = /\(#(\d+)\)\s*$/.exec(str(s, 500)) || /^Merge pull request #(\d+)\b/.exec(str(s, 500)); return m ? num(m[1]) : 0; };

export function makeGit(cwd) {
  return (args, { timeout = 30000 } = {}) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });
    return { code: r.error ? 1 : (r.status ?? 1), out: String(r.stdout || '').trim(), err: String(r.stderr || r.error?.message || '').trim() };
  };
}

/**
 * How many files the build's branches would still bring to main: for each branch that exists (local or on origin),
 * the files a merge of it into main would change (a squash merge, a cherry-pick or the same fix landed by another PR
 * all count as nothing left). 0 = nothing to merge.
 * → { files: n | null, why, branches: [name], main, mainSha, carriedBy: { sha, at, pr } | null }
 *   files null = unknown (no branch left, git failed): the rule then never calls the build empty.
 *   carriedBy  the newest commit on main that touched the files the branches changed: the commit that carried the work.
 */
export function diffAgainstMain(build, { env = process.env, git = null, fetch = true } = {}) {
  const g = git ?? makeGit(env.AXF_WATCHDOG_DEAD_LINE_REPO || REPO);
  const main = env.AXF_WATCHDOG_DEAD_LINE_MAIN || 'origin/main';
  const unknown = (why) => ({ files: null, why, branches: [], main, mainSha: '', carriedBy: null });
  const names = branchesOf(build);
  if (!names.length) return unknown('no branch on record');
  if (fetch && env.AXF_WATCHDOG_DEAD_LINE_FETCH !== 'off' && main.startsWith('origin/')) g(['fetch', '--quiet', '--prune', 'origin'], { timeout: 120000 });
  const head = g(['rev-parse', '-q', '--verify', `${main}^{commit}`]);
  if (head.code) return unknown(`${main} is not a commit here`);
  const tree = g(['rev-parse', '-q', '--verify', `${main}^{tree}`]);
  if (tree.code) return unknown(`${main} has no tree here`);
  const changed = new Set(); const touched = new Set(); const found = [];
  for (const name of names) {
    const tips = [...new Set([`refs/remotes/origin/${name}`, `refs/heads/${name}`].map((ref) => g(['rev-parse', '-q', '--verify', `${ref}^{commit}`])).filter((r) => !r.code && r.out).map((r) => r.out))];
    if (!tips.length) continue;
    found.push(name);
    for (const tip of tips) {
      const m = g(['merge-tree', '--write-tree', '--name-only', '--no-messages', head.out, tip], { timeout: 60000 });
      if (m.code !== 0 && m.code !== 1) return unknown(`git could not merge ${name} into ${main}: ${str(m.err, 160)}`);
      const merged = m.out.split('\n')[0];
      if (!/^[0-9a-f]{40,64}$/.test(merged)) return unknown(`git gave no merge result for ${name}`);
      if (merged !== tree.out) {
        const d = g(['diff', '--name-only', '--no-renames', tree.out, merged]);
        if (d.code) return unknown(`git could not diff ${name} against ${main}`);
        for (const f of d.out.split('\n').filter(Boolean)) changed.add(f);
        // a conflicted merge always leaves work main lacks, even when the written tree happens to match
        if (m.code === 1) for (const f of m.out.split('\n').slice(1).filter(Boolean)) changed.add(f);
      }
      const base = g(['merge-base', head.out, tip]);
      if (!base.code && base.out) { const t = g(['diff', '--name-only', '--no-renames', base.out, tip]); if (!t.code) for (const f of t.out.split('\n').filter(Boolean)) touched.add(f); }
    }
  }
  if (!found.length) return unknown('no branch of this build is left here');
  let carriedBy = null;
  if (!changed.size) {
    const files = [...touched].slice(0, 200);
    const l = g(['log', '-1', '--format=%H%x1f%cI%x1f%s', head.out, ...(files.length ? ['--', ...files] : [])]);
    if (!l.code && l.out) { const [sha, at, subject] = l.out.split('\x1f'); const t = Date.parse(at); carriedBy = { sha, at: Number.isFinite(t) ? iso(t) : '', pr: prOfSubject(subject) }; }
  }
  return { files: changed.size, why: '', branches: found, main, mainSha: head.out, carriedBy };
}

/* ------------------------------------------------------------------ the machine's side, as dependencies */

function worktreeOf(b, s, env) {
  return str(s?.worktree, 400) || join(env.AXF_PIPELINE_WORKTREES || '/root/axf-builds', `${b.id}--${s.id}`);
}

/** One alert to the console's alerts API (axf.notify@1 decides the push). → true when the console took it. */
export function sendAlert(alert, env = process.env) {
  // axf-data: not data (a test hook: the alerts go to this file instead of the console)
  if (env.AXF_WATCHDOG_NOTIFY_LOG) { try { appendFileSync(env.AXF_WATCHDOG_NOTIFY_LOG, `${JSON.stringify(alert)}\n`); return true; } catch { return false; } }
  const name = env.AXF_PIPELINE_CONSOLE || 'axf-console';
  if (name === 'off') return false;
  const cmd = `curl -s -f -m 20 -X POST -H "Authorization: Bearer $AXF_TOKEN" -H "Content-Type: application/json" --data-binary @- "http://127.0.0.1:${env.AXF_CONSOLE_PORT || 7090}/api/alerts"`;
  // inside the console container (a Run now from the console): its own API; on the host: through the container
  const r = env.AXF_WATCHDOG_IN_CONSOLE === '1' && env.AXF_TOKEN
    ? spawnSync('sh', ['-c', cmd], { input: JSON.stringify(alert), encoding: 'utf8', timeout: 30000, env })
    : spawnSync('docker', ['exec', '-i', name, 'sh', '-c', cmd], { input: JSON.stringify(alert), encoding: 'utf8', timeout: 30000 });
  return !r.error && r.status === 0;
}

/**
 * Expected-state for a ghost reset: the reason goes on its record where it still keeps one, else the answer to "may
 * this build run" is read back (the allowed lists were removed Nov 30 2026: an open build with an ID may run, and the
 * expected-state watchdog judges by the builds store). → { ok, how, allowed?, reason }
 */
export async function expectedStateNote(buildId, reason) {
  let E = null;
  try { E = await import('../../../../deploy/expected-state/expected-state.mjs'); } catch (e) { return { ok: false, how: 'missing', reason: errText(e) }; }
  try {
    const r = await E.run('launch', { build: buildId, why: str(reason, 500), by: BY, source: 'watchdog', until: '2h' });
    return { ok: true, how: 'launch', allowed: true, reason: str(r?.said, 300) };
  } catch (e) {
    if (e?.code !== 'retired') return { ok: false, how: 'launch', reason: errText(e) };
  }
  try {
    const c = await E.run('check', { kind: 'build', name: buildId, by: BY, source: 'watchdog' });
    return { ok: true, how: 'check', allowed: c.allowed === true, reason: str(c.reason, 300) };
  } catch (e) { return { ok: false, how: 'check', reason: errText(e) }; }
}

/** The dependencies of a real pass on this machine. */
export function defaultDeps(env = process.env) {
  const data = pluginData(FOLDER, env);
  let store = null;
  const api = async () => (store ??= await import('../../../../framework/cli/builds-store.mjs'));
  return {
    readStore: async () => (await api()).loadStore(),
    withStore: async (fn, meta) => (await api()).withStore(fn, meta),
    diffAgainstMain: (build) => diffAgainstMain(build, { env }),
    listTmux: () => listTmux(),
    listClaude: () => listClaude(),
    notify: (alert) => sendAlert(alert, env),
    readSettings: async () => normSettings(await data.readJson(FILES.settings, {})),
    appendCleared: (row) => data.appendJsonl(FILES.cleared, row),
    readState: () => data.readJson(FILES.state, null),
    writeState: (doc) => data.writeJson(FILES.state, doc, 1),
    expectedState: (buildId, reason) => expectedStateNote(buildId, reason),
    releaseLock: async (b, s) => {
      const dir = worktreeOf(b, s, env);
      const L = await import('../../../../framework/cli/build-lock.mjs');
      if (existsSync(join(dir, L.LOCK_FILE))) L.release(`${b.id}--${s.id}`, { dir });
    },
  };
}

/* ------------------------------------------------------------------ pure: the writes */

const assign = (rec, next) => { for (const k of Object.keys(rec)) if (!(k in next)) delete rec[k]; Object.assign(rec, next); for (const k of Object.keys(rec)) if (rec[k] === undefined) delete rec[k]; };
const note = (b, text, at) => { b.notes = [...(Array.isArray(b.notes) ? b.notes : []), { text: str(text, 2000), at, by: BY }]; b.updatedAt = at; };
/** Every status change has its own moment (the store reads an unchanged statusAt as "not stamped"). */
const after = (rec, at) => (rec?.statusAt && at <= rec.statusAt ? iso(Date.parse(rec.statusAt) + 1) : at);
const findBuild = (store, id) => (Array.isArray(store?.builds) ? store.builds : []).find((x) => x && x.id === id && !x.deleted) ?? null;
const holds = (b) => P2.holdsPlace(b) && !P2.besideLine(b);
/** Stepped aside, as the status contract reads the mark (a failed build, marked at or after that failure). */
export const isAside = (b) => (typeof P2.isAside === 'function' ? P2.isAside(b) : !!b && b.status === P2.FAILED && !!b.aside && str(b.aside.at, 40) >= str(b.statusAt, 40));

/**
 * Close a build as already landed, in place (pure but for the record): status landed through the status contract, the
 * commit on main that carried its work as the merge evidence, one note. → { ok, why }
 */
export function applyCloseLanded(b, { at, reason, diff }) {
  if (!b) return { ok: false, why: 'no such build' };
  if (b.status === 'landed') return { ok: false, why: 'already landed' };
  if (!holds(b)) return { ok: false, why: `it no longer holds the active place (${str(b.status, 40)})` };
  const pr = prsOf(b)[0] || num(diff?.carriedBy?.pr);
  const sha = str(diff?.carriedBy?.sha || diff?.mainSha, 64);
  const text = `Watchdog (dead line): already landed: no diff against main${pr ? ` (PR #${pr})` : ''}${sha ? `, carried by ${sha.slice(0, 12)}` : ''}. ${reason}`;
  const t = P2.transition(b, 'landed', { at: after(b, at), by: BY, why: str(text, 300), reset: P2.gaveUp(b) });
  if (!t.ok) return { ok: false, why: t.why };
  assign(b, t.rec);
  const mergedAt = str(b.mergedAt, 40) || str(diff?.carriedBy?.at, 40) || at;
  const old = b.landed && typeof b.landed === 'object' ? b.landed : {};
  if (pr) b.pr = `#${pr}`;
  b.mergedAt = mergedAt;
  // the branch brings nothing to main, so main as it stands is the merged result (CI as the lander records a merge)
  b.landed = { ...old, pr: pr || old.pr || 0, sha: str(old.sha, 64) || sha, mergedAt, ci: 'success', ciAt: str(old.ciAt, 40) || mergedAt, alreadyLanded: true };
  if (!b.landedAt) b.landedAt = b.statusAt;
  delete b.failure; delete b.mergeLine; delete b.aside;
  if (b.landing && typeof b.landing === 'object') { b.landing = { ...b.landing, state: 'landed' }; delete b.landing.mergeLine; }
  note(b, text, at);
  return { ok: true, why: '', pr, sha };
}

/** A failed holder gives the active place up, in place: the contract's `aside` mark and one note. → { ok, why } */
export function applyStepAside(b, { at, reason }) {
  if (!b) return { ok: false, why: 'no such build' };
  if (b.status !== P2.FAILED) return { ok: false, why: `it is not failed (${str(b.status, 40)})` };
  if (isAside(b)) return { ok: false, why: 'it stepped aside already' };
  if (!P2.holdsActive(b) || P2.isHeld(b) || P2.besideLine(b)) return { ok: false, why: 'it does not hold the active place' };
  const when = after(b, at);
  b.aside = { at: when, by: BY, why: str(reason, 300) };
  note(b, `Watchdog (dead line): stepped aside: failed since ${str(b.statusAt, 40) || 'an unknown time'}${b.failedFrom ? ` (at ${P2.labelOf(b.failedFrom)})` : ''}. It keeps its failed status and its fix flow and gives up the active place, so the next build in line starts. ${reason}`, at);
  return { ok: true, why: '' };
}

/** A holder that is not failed fails where it stands (the first half of a step-aside for an empty branch). */
export function applyFail(b, { at, reason }) {
  if (!b) return { ok: false, why: 'no such build' };
  if (b.status === P2.FAILED) return { ok: true, why: '', same: true };
  const t = P2.transition(b, P2.FAILED, { at: after(b, at), by: BY, why: str(reason, 300) });
  if (!t.ok) return { ok: false, why: t.why };
  assign(b, t.rec);
  return { ok: true, why: '' };
}

const stepOf = (b, id) => (Array.isArray(b?.steps) ? b.steps : []).find((s) => s && s.id === id) ?? null;

/** A ghost step fails where it stood, in place (the first of its two writes: the store's flow is forward-only). */
export function applyGhostFail(b, stepId, { at, reason }) {
  const s = stepOf(b, stepId);
  if (!b || !s) return { ok: false, why: 'no such step' };
  if (s.status !== 'building') return { ok: false, why: `the step moved to ${str(s.status, 40) || '(none)'} since the read` };
  if (!P2.isP2(b)) {
    // a build outside the Pipeline 2.0 flow: the step goes straight back to not started, its build to the Queue
    s.status = 'pending'; s.statusAt = at; s.statusBy = BY; delete s.tmux; delete s.slot;
    if (['running', 'waiting', 'building'].includes(b.status)) b.status = 'queued';
    note(b, `Watchdog (dead line): step ${stepId} reset to not started and the build returned to the Queue. ${reason}`, at);
    return { ok: true, why: '', done: true, status: 'pending' };
  }
  const t = P2.transition(s, P2.FAILED, { at: after(s, at), by: BY, why: str(reason, 300), kind: 'step', extra: { tried: [...new Set([...(Array.isArray(s.tried) ? s.tried : []), s.account].filter(Boolean))].slice(-P2.TRIED_MAX) } });
  if (!t.ok) return { ok: false, why: t.why };
  assign(s, t.rec);
  return { ok: true, why: '', status: P2.FAILED };
}

/** The failed ghost goes back to `ready` (not started) as its next attempt, in place. → { ok, why, attempt } */
export function applyGhostReady(b, stepId, { at, reason }) {
  const s = stepOf(b, stepId);
  if (!b || !s) return { ok: false, why: 'no such step' };
  if (s.status !== P2.FAILED) return { ok: false, why: `the step moved to ${str(s.status, 40) || '(none)'} since it was failed` };
  const t = P2.transition(s, 'ready', { at: after(s, at), by: BY, why: str(reason, 300), kind: 'step', extra: { slot: undefined, tmux: undefined } });
  if (!t.ok) {
    note(b, `Watchdog (dead line): step ${stepId} had no live session and was failed, but it cannot be relaunched: ${t.why}`, at);
    return { ok: false, why: t.why, gaveUp: t.gaveUp === true };
  }
  assign(s, t.rec);
  note(b, `Watchdog (dead line): step ${stepId} reset to not started (attempt ${s.attempt}); the dispatcher relaunches it. ${reason}`, at);
  return { ok: true, why: '', attempt: s.attempt };
}

/* ------------------------------------------------------------------ the alerts and the log row */

const row = (at, kind, buildId, stepId, action, reason, extra = {}) => ({ $axf: 'watchdog-cleared@1', at, kind, buildId: str(buildId, 120), stepId: str(stepId, 40), action, reason: str(reason, 600), by: BY, ...extra });

export function alertOf(r) {
  const what = r.kind === 'ghost-step'
    ? { type: TYPES.ghostStep, title: `Watchdog reset a ghost step: ${r.buildId} ${r.stepId}`, tail: r.action === 'reset-relaunch' ? 'It is back at not started; the dispatcher relaunches it.' : 'It could not be relaunched: its attempts are used up. Retry the build to start it again.' }
    : { type: TYPES.deadHolder, title: r.action === 'close-landed' ? `Watchdog closed ${r.buildId}: already landed` : `Watchdog: ${r.buildId} stepped aside`, tail: r.action === 'close-landed' ? 'The active place is free; the next build in line starts.' : 'It keeps its failed status and its fix flow; the next build in line starts while it is fixed.' };
  return {
    source: ALERT_SOURCE, type: what.type, key: `${what.type}:${r.buildId}${r.stepId ? `:${r.stepId}` : ''}:${r.at}`, severity: 'warning', link: ALERT_LINK,
    title: str(what.title, 140), body: str(`${r.reason}\n${what.tail}${r.note ? `\n${r.note}` : ''}`, 1500),
    meta: { kind: what.type, type: what.type, build: r.buildId, step: r.stepId, action: r.action, minutesDead: r.minutesDead ?? null },
  };
}

/* ------------------------------------------------------------------ one pass */

/**
 * What the stage sees now; nothing changes. → { settings, builds, active, holder: { buildId, status, since, diffFiles,
 * dead, action, reason } | null, ghosts: [rule results], unreadable: [why], diff }
 */
export async function inspect({ now = Date.now(), deps, settings = null } = {}) {
  const unreadable = [];
  let S = settings;
  if (!S) { try { S = normSettings(await deps.readSettings()); } catch (e) { S = { ...DEFAULTS }; unreadable.push(`settings: ${errText(e)} (defaults used)`); } }
  let builds = null;
  try { const st = await deps.readStore(); builds = Array.isArray(st?.builds) ? st.builds : null; if (!builds) unreadable.push('the builds store has no builds list'); }
  catch (e) { unreadable.push(`the builds store cannot be read: ${errText(e)}`); }
  if (!builds) return { settings: S, builds: null, active: null, holder: null, ghosts: [], unreadable, storeUnreadable: true, diff: null };

  // a rule that cannot load judges nothing (and is said): the other one still runs
  let checkDeadHolder = null; let findGhostSteps = null;
  try { ({ checkDeadHolder } = await import('./rules/dead-holder.mjs')); } catch (e) { unreadable.push(`the dead-holder rule cannot load: ${errText(e)}`); }
  try { ({ findGhostSteps } = await import('./rules/ghost-step.mjs')); } catch (e) { unreadable.push(`the ghost-step rule cannot load: ${errText(e)}`); }

  // the dead holder
  const active = P2.activeBuild(builds).active;
  let holder = null; let diff = null;
  if (checkDeadHolder && active && !NEVER_TOUCH.test(str(active.id))) {
    const failed = active.status === P2.FAILED;
    if (diffMeans(active)) { try { diff = await deps.diffAgainstMain(active); } catch (e) { diff = { files: null, why: errText(e) }; } }
    const since = activeSinceOf(active);
    const v = checkDeadHolder({ build: { id: active.id, status: active.status }, activeSince: since, diffFilesAgainstMain: diff ? diff.files : null, now, settings: { deadHolderMinutes: S.deadHolderMinutes } });
    const empty = !!diff && diff.files === 0;
    holder = { buildId: active.id, status: str(active.status, 40), failedFrom: str(active.failedFrom, 40), since, diffFiles: diff ? diff.files : null, diffWhy: str(diff?.why, 200), dead: failed || empty, action: v.action, reason: v.reason };
  }

  // the ghost steps
  let tmux = null; let claude = null;
  try { tmux = await deps.listTmux(); } catch { tmux = null; }
  try { claude = await deps.listClaude(); } catch { claude = null; }
  const found = findGhostSteps ? findGhostSteps({ builds, tmuxSessions: tmux, claudeProcesses: claude, now, settings: { ghostStepMinutes: S.ghostStepMinutes } }) : [];
  if (found.unreadable) unreadable.push(str(found.why, 300) || 'the session lists cannot be read');
  const ghosts = [...found].filter((g) => !NEVER_TOUCH.test(str(g.buildId)) && !NEVER_TOUCH.test(str(g.session)));
  return { settings: S, builds, active, holder, ghosts, unreadable, storeUnreadable: false, diff };
}

/**
 * One pass of the stage. → { $axf, at, enabled, holder, ghosts, cleared: [rows], alerts, errors: [text],
 * unreadable: [text], pending: [{ kind, buildId, stepId, since }] }
 *   dry: true   decide only: nothing is written, nothing is sent (cleared rows come back with dry: true)
 */
export async function runDeadLine({ env = process.env, now = Date.now(), deps = null, dry = false, by = BY } = {}) {
  const D = { ...(deps && deps.partial !== true ? {} : defaultDeps(env)), ...(deps ?? {}) };
  const at = iso(now);
  const errors = []; const cleared = []; let alerts = 0;
  if (env.AXF_WATCHDOG_DEAD_LINE === 'off') return { $axf: SCHEMA, at, enabled: false, off: 'AXF_WATCHDOG_DEAD_LINE=off', holder: null, ghosts: [], cleared, alerts, errors, unreadable: [], pending: [] };

  let prev = null;
  try { prev = (await D.readState?.()) ?? null; } catch { prev = null; }
  const seen = await inspect({ now, deps: D });
  const S = seen.settings;
  const sinceOf = (kind, buildId, stepId = '') => (prev?.pending ?? []).find((p) => p.kind === kind && p.buildId === buildId && (p.stepId || '') === stepId)?.since || at;

  const send = async (alert) => {
    if (dry || !S.alert) return false;
    try { const ok = (await D.notify(alert)) !== false; if (ok) alerts += 1; return ok; } catch (e) { errors.push(`alert not sent: ${errText(e)}`); return false; }
  };
  const log = async (r) => {
    cleared.push(r);
    if (dry) return;
    r.notified = (await send(alertOf(r))) ? at : '';
    try { await D.appendCleared(r); } catch (e) { errors.push(`cleared log not written: ${errText(e)}`); }
  };
  const write = async (fn, action, noteText) => D.withStore((store) => { fn(store); return store; }, { by, action, note: noteText });
  const reread = async (id) => { try { return findBuild(await D.readStore(), id); } catch { return null; } };

  if (S.enabled && !seen.storeUnreadable) {
    // ---- the dead holder
    const h = seen.holder;
    if (h && h.action !== 'none') {
      try {
        let done = '';
        let noteText = '';
        if (h.action === 'close-landed') {
          if (dry) done = 'close-landed';
          else {
            let res = { ok: false, why: '' };
            await write((store) => { res = applyCloseLanded(findBuild(store, h.buildId), { at, reason: h.reason, diff: seen.diff }); }, 'watchdog:dead-line:close-landed', h.buildId);
            const b = await reread(h.buildId);
            if (res.ok && b?.status === 'landed') done = 'close-landed';
            else noteText = `It could not be closed as landed (${res.ok ? 'the store refused the landed write: no merged PR on record' : res.why}), so it stepped aside instead.`;
          }
        }
        if (!done) {
          // step aside: a failed holder as it is; an empty one the store would not close fails where it stands first
          if (dry) done = 'step-aside';
          else {
            let res = { ok: false, why: '' };
            const before = await reread(h.buildId);
            if (before && before.status !== P2.FAILED && h.action === 'close-landed') {
              await write((store) => { res = applyFail(findBuild(store, h.buildId), { at, reason: `Watchdog (dead line): its branch has no diff against main and it cannot be closed as landed. ${h.reason}` }); }, 'watchdog:dead-line:fail', h.buildId);
              if (!res.ok) throw new Error(`could not fail ${h.buildId}: ${res.why}`);
            }
            await write((store) => { res = applyStepAside(findBuild(store, h.buildId), { at, reason: h.reason }); }, 'watchdog:dead-line:step-aside', h.buildId);
            const b = await reread(h.buildId);
            if (res.ok && b && !holds(b)) done = 'step-aside';
            else throw new Error(res.ok ? `the store did not keep the step-aside mark on ${h.buildId}: it still holds the active place` : `${h.buildId} did not step aside: ${res.why}`);
          }
        }
        await log(row(at, 'dead-holder', h.buildId, '', done, h.reason, { status: h.status, failedFrom: h.failedFrom, diffFiles: h.diffFiles, since: h.since, ...(noteText ? { note: noteText } : {}), ...(dry ? { dry: true } : {}) }));
      } catch (e) { errors.push(`dead holder ${h.buildId}: ${errText(e)}`); }
    }

    // ---- the ghost steps
    for (const g of seen.ghosts) {
      if (dry) { cleared.push(row(at, 'ghost-step', g.buildId, g.stepId, 'reset-relaunch', g.reason, { minutesDead: g.minutesDead, session: g.session, dry: true })); continue; }
      try {
        const b0 = findBuild({ builds: seen.builds }, g.buildId); const s0 = stepOf(b0, g.stepId);
        // the session is gone for good: its build lock goes with it, or the relaunch is refused as "already has a live session"
        if (b0 && s0) { try { await D.releaseLock?.(b0, s0); } catch { /* the lock expires by itself */ } }
        let r1 = { ok: false, why: '' };
        await write((store) => { r1 = applyGhostFail(findBuild(store, g.buildId), g.stepId, { at, reason: g.reason }); }, 'watchdog:dead-line:ghost-fail', `${g.buildId}/${g.stepId}`);
        if (!r1.ok) { errors.push(`ghost ${g.buildId}/${g.stepId}: ${r1.why}`); continue; }
        let action = 'reset-relaunch'; let noteText = '';
        if (!r1.done) {
          let r2 = { ok: false, why: '' };
          await write((store) => { r2 = applyGhostReady(findBuild(store, g.buildId), g.stepId, { at, reason: g.reason }); }, 'watchdog:dead-line:ghost-reset', `${g.buildId}/${g.stepId}`);
          const s = stepOf(await reread(g.buildId), g.stepId);
          if (!r2.ok || (s && s.status !== 'ready')) { action = 'failed'; noteText = r2.ok ? 'The store refused the relaunch; the step stays failed for the watchdog\'s retry.' : r2.why; }
        }
        let expected = null;
        if (action === 'reset-relaunch' && D.expectedState) { try { expected = await D.expectedState(g.buildId, g.reason); } catch (e) { expected = { ok: false, how: 'error', reason: errText(e) }; } }
        if (expected && expected.ok && expected.allowed === false) noteText = `Expected-state says this build may not run (${expected.reason}): the dispatcher will not relaunch it until that changes.`;
        await log(row(at, 'ghost-step', g.buildId, g.stepId, action, g.reason, { minutesDead: g.minutesDead, session: g.session, lastSeenAt: g.lastSeenAt, ...(expected ? { expectedState: expected } : {}), ...(noteText ? { note: noteText } : {}) }));
      } catch (e) { errors.push(`ghost ${g.buildId}/${g.stepId}: ${errText(e)}`); }
    }
  }

  // ---- what could not be read: nothing was cleared for it; one alert, repeated at most hourly
  let unreadableAlertAt = str(prev?.unreadableAlertAt, 40);
  // (inside the console container the host's sessions are always out of sight: that is no news for the phone)
  const blind = env.AXF_WATCHDOG_IN_CONSOLE === '1' && !seen.storeUnreadable;
  if (S.enabled && seen.unreadable.length && !dry && !blind) {
    const last = Date.parse(unreadableAlertAt) || 0;
    if (now - last >= UNREADABLE_ALERT_MIN * MIN) {
      const ok = await send({ source: ALERT_SOURCE, type: TYPES.unreadable, key: `${TYPES.unreadable}:${at.slice(0, 13)}`, severity: 'error', link: ALERT_LINK,
        title: 'Watchdog dead line: could not read, nothing cleared',
        body: str(`${seen.unreadable.join('\n')}\nNothing was cleared this pass. A dead holder or a ghost step is not caught until this reads again.`, 1500),
        meta: { kind: TYPES.unreadable, type: TYPES.unreadable, what: seen.unreadable.slice(0, 5) } });
      if (ok) unreadableAlertAt = at;
    }
  }

  // ---- what is still waiting to be cleared (inside its threshold, or a clear that failed), and since when
  const did = new Set(cleared.filter((r) => !r.dry).map((r) => `${r.kind}|${r.buildId}|${r.stepId}`));
  const pending = [];
  if (S.enabled && seen.holder?.dead && !did.has(`dead-holder|${seen.holder.buildId}|`)) pending.push({ kind: 'dead-holder', buildId: seen.holder.buildId, stepId: '', since: sinceOf('dead-holder', seen.holder.buildId), reason: str(seen.holder.reason, 300) });
  if (S.enabled) for (const g of seen.ghosts) if (!did.has(`ghost-step|${g.buildId}|${g.stepId}`)) pending.push({ kind: 'ghost-step', buildId: g.buildId, stepId: g.stepId, since: sinceOf('ghost-step', g.buildId, g.stepId), reason: str(g.reason, 300) });

  const holderNow = seen.holder ? { ...seen.holder, cleared: did.has(`dead-holder|${seen.holder.buildId}|`) } : null;
  const result = {
    $axf: SCHEMA, at, by: str(by, 80), enabled: S.enabled, deadHolderMinutes: S.deadHolderMinutes, ghostStepMinutes: S.ghostStepMinutes,
    holder: holderNow, active: holderNow ? { buildId: holderNow.buildId, dead: holderNow.dead && !holderNow.cleared, action: holderNow.action, reason: holderNow.reason } : null,
    ghosts: seen.ghosts.map((g) => ({ buildId: g.buildId, stepId: g.stepId, minutesDead: g.minutesDead, session: g.session, reason: str(g.reason, 300), reset: did.has(`ghost-step|${g.buildId}|${g.stepId}`) })),
    cleared, alerts, errors, unreadable: seen.unreadable, pending,
  };
  if (!dry) {
    try {
      await D.writeState?.({ $axf: SCHEMA, lastPassAt: at, lastHostPassAt: at, lastBy: result.by, passes: (Number(prev?.passes) || 0) + 1, enabled: S.enabled, deadHolderMinutes: S.deadHolderMinutes, ghostStepMinutes: S.ghostStepMinutes,
        active: result.active, holder: holderNow, ghosts: result.ghosts.filter((g) => !g.reset), pending, unreadable: seen.unreadable, errors, unreadableAlertAt,
        lastCleared: cleared.length ? at : str(prev?.lastCleared, 40), clearedCount: (Number(prev?.clearedCount) || 0) + cleared.length });
    } catch (e) { errors.push(`state not written: ${errText(e)}`); }
  }
  return result;
}

/** The cleared log, newest first. */
export async function readCleared({ env = process.env, limit = 100 } = {}) {
  const text = String(await pluginData(FOLDER, env).readText(FILES.cleared, '') ?? '');
  const out = [];
  const lines = text.split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0 && out.length < Math.max(1, Math.min(1000, Number(limit) || 100)); i -= 1) { try { out.push(JSON.parse(lines[i])); } catch { /* a torn line */ } }
  return out;
}
