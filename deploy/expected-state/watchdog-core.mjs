/**
 * expected-state-watchdog@1: the decisions of the watchdog that holds the VPS to the expected-state file
 * (framework/spec/EXPECTED-STATE.md, "The watchdog"). Pure: no IO, no clock of its own. The IO side is watchdog.mjs.
 *
 * Brett, Nov 29 2026: "You need to put a watchdog in the VPS to make sure this never happens again."
 *
 * One build ID (Brett, Nov 30 2026; framework/spec/BUILD-ID.md): there is no hand-kept list of allowed builds or
 * sessions any more. What may run is read from the builds store on every pass: a build that has an id and is not
 * complete may have sessions; an axf session or a claude process that belongs to no such build may not.
 *
 * One pass compares what runs (`observed`) with the builds and returns the actions:
 *
 *   observed = { at,
 *     sessions:  [{ name, createdAt }],                       live tmux sessions (only axf-* ones are judged)
 *     processes: [{ pid, args, session, container, startedAt }]   live `claude -p` processes; session = the tmux
 *                                                             session it runs in ('' = none), container = inside docker
 *     builds:    [{ id, alias, status, flow, pr, deleted, sessions: [name…] }],   every build in the store; `sessions` =
 *                                                             the session names its record carries (steps, last run)
 *     storeCount, storeError,                                 the store's build count (null + error when unreadable)
 *     storeProfile }                                          the active build store's id ('' = not known)
 *   last = { storeCount, storeProfile }                       the previous pass (for the jump check)
 *
 *   action = { kind: 'kill-session' | 'kill-process' | 'store-jump' | 'store-follow' | 'store-unreadable' | 'infra-missing' | 'grace' | 'skip',
 *              target, why, build?, pid?, protected? }
 *
 * Rules:
 *   - the Pipeline Autofixer is never touched: anything with "pipeline-autofixer" in its name or command line, and the
 *     sessions and builds of its own canary and fix runs (axf-autofix-*, autofix-*). A hard guard in the code;
 *   - an open build = it has an id, is not deleted, and is not complete (landed, complete, built), archived or rejected;
 *   - an axf-* session belongs to a build when its name is axf-<build id>--<agent> (or the build's alias, or a step
 *     session axf-<build id>-<step>--<agent>), when the build's record names the session, or when it is the lander's
 *     fix session for that build's PR (axf-lander-fix-pr<N>-…). A session that belongs to no open build is killed;
 *     younger than `graceSec` it gets one pass of grace (the launcher starts the session a moment before the record
 *     says so);
 *   - a `claude -p` process: judged by its session; one outside any tmux session and outside docker is killed when it
 *     is older than the grace; one inside a container is only reported (the console's own runs);
 *   - builds are never parked by this watchdog: a build that should not run is refused by the intake gate
 *     (framework/cli/build-gate.mjs), which parks it as Rejected, and its sessions then belong to no open build;
 *   - a builds store that cannot be read: NOTHING is stopped that pass (with no builds, every session would look
 *     orphaned) and the pass reports `store-unreadable`, which the IO side raises as a health@1 alert. Never silent;
 *   - the expected count follows the active build store (Dec 7 2026): when the active store is not the one the file's
 *     count was taken from, that is a switch, not a jump. The pass reports `store-follow` with the new store's count
 *     (the IO side writes it into the file) and the previous pass's count, from the other store, is not compared;
 *   - the store: further than its tolerance from `expectedBuilds`, or from the previous pass's count, is a jump:
 *     flagged, never acted on;
 *   - expected infrastructure (EXPECTED_INFRA: the lander's keep-tmux drop-in, the always-on tmux server and its
 *     timer, the overnight check-in's timer and its session axf-claude-loop--<agent>): listed as expected, never
 *     judged by build ID, never stopped, and flagged `infra-missing` when a pass finds one gone.
 * Kinds of thing to judge are open: a new one is one more block in `decide()` and one more `kind` of action.
 */
import * as C from './expected-state-core.mjs';
import * as RC from './cause-core.mjs';

export const SCHEMA = 'expected-state-watchdog@1';
export const RUN_FRAME = 'expected-state-watchdog-run@1';
export const BY = 'expected-state-watchdog';
export const TRIGGERS = Object.freeze(['timer', 'path', 'launch', 'manual', 'install', 'guard']);
export const INTERVAL = Object.freeze({ min: 5, max: 20, default: 20 }); // Brett, Nov 30 2026: every 20 minutes
/** On by default; dry-run on by default until every launcher writes the file first (the PR says why). */
export const DEFAULT_SETTINGS = Object.freeze({ enabled: true, dryRun: true, intervalMin: INTERVAL.default, graceSec: 90, minGapSec: 30, notify: true,
  // the server watch (guard.mjs, server-core.mjs): disk, load, the console; cleanup = free disk / stop the cause by itself
  serverWatch: true, cleanup: true, diskPct: 85, loadFactor: 2 });
export const SETTING_KEYS = Object.freeze(Object.keys(DEFAULT_SETTINGS));
/** Session names the watchdog judges. Every other tmux session (Brett's own shells) is not its business. */
export const SESSION_PREFIX = 'axf-';
/** The hard guard: the Pipeline Autofixer and its own canary and fix runs are never touched, whatever else is true. */
export const NEVER_TOUCH = /pipeline-autofixer/i;
const AUTOFIX_SESSION = /^axf-autofix-/i;
const AUTOFIX_BUILD = /^autofix-/i;
/** Is this session, build or command line the Pipeline Autofixer's? */
export const isAutofixer = (kind, name) => { const n = String(name ?? ''); return NEVER_TOUCH.test(n) || (kind === 'session' && AUTOFIX_SESSION.test(n)) || (kind === 'build' && AUTOFIX_BUILD.test(n)); };

/**
 * Expected infrastructure (Dec 1 2026): the things the pipeline needs on the host that are not builds. The watchdog
 * lists each as expected, never stops any of them, and flags one that is missing (`infra-missing`, with the command
 * that puts it back). An open list: a new timer, drop-in or always-on session is one more entry.
 *   kind 'dropin'  a systemd drop-in file: <unit>.d/<file> containing `contains`
 *   kind 'unit'    a systemd unit that must be active (a scope, a service) or enabled (a timer: `enabled: true`)
 *   session        a tmux session the entry keeps alive: never judged, never stopped, whatever its name
 *   sessionPrefix  the name its headless sessions start with (the launcher adds --<agent>): never judged either
 */
export const EXPECTED_INFRA = Object.freeze([
  Object.freeze({ id: 'lander-keep-tmux', kind: 'dropin', unit: 'axf-lander.service', file: 'keep-tmux.conf', contains: 'KillMode=process',
    label: 'Lander drop-in keep-tmux.conf (KillMode=process)', why: 'without it the end of every lander tick kills the tmux sessions the tick started (fix sessions)', fix: 'bash deploy/install-console.sh (axf_lander_install)' }),
  Object.freeze({ id: 'tmux-keepalive', kind: 'unit', unit: 'tmux-keepalive.scope', session: 'keepalive',
    label: 'Always-on tmux server (tmux-keepalive.scope)', why: 'without it the first service to use tmux owns the server, and its cgroup kill takes every build session with it', fix: 'bash deploy/tmux-keepalive/keepalive.sh' }),
  Object.freeze({ id: 'tmux-keepalive-timer', kind: 'unit', unit: 'tmux-keepalive.timer', enabled: true,
    label: 'tmux keepalive timer (every 5 minutes)', why: 'it brings the always-on tmux server back after a reboot or a kill', fix: 'bash deploy/install-console.sh (axf_tmux_keepalive_install)' }),
  // the overnight check-in (deploy/claude-loop): its timer is expected, and its headless session (axf-claude-loop--<agent>)
  // belongs to no build on purpose: it is never judged by build ID and never stopped
  Object.freeze({ id: 'claude-loop', kind: 'unit', unit: 'claude-loop.timer', enabled: true, sessionPrefix: 'axf-claude-loop',
    label: 'Overnight check-in timer (claude-loop.timer)', why: 'without it nothing checks the pipeline between Brett\'s visits', fix: 'bash deploy/claude-loop/install.sh' }),
  // the gate drill (deploy/gate-drill): every night it proves each gate still catches what it must, in a sandbox
  Object.freeze({ id: 'gate-drill', kind: 'unit', unit: 'axf-gate-drill.timer', enabled: true,
    label: 'Gate drill timer (axf-gate-drill.timer, nightly)', why: 'without it a gate that stopped working is only found when something gets through', fix: 'bash deploy/gate-drill/install.sh' }),
  // the pipeline status writer (deploy/pipeline-status): the snapshot the Pipeline screen, REST, MCP and voice read
  Object.freeze({ id: 'pipeline-status', kind: 'unit', unit: 'axf-pipeline-status.timer', enabled: true,
    label: 'Pipeline status timer (axf-pipeline-status.timer, every minute)', why: 'without it the console shows a stale pipeline ("VPS not reachable")', fix: 'bash deploy/pipeline-status/install.sh' }),
]);
/** tmux sessions that are expected infrastructure: never judged, never stopped. */
export const EXPECTED_SESSIONS = Object.freeze(EXPECTED_INFRA.map((e) => e.session).filter(Boolean));
/** Session name prefixes of expected infrastructure: the name itself, or the launcher's --<agent> / -HHMMSS suffix on it. */
export const EXPECTED_SESSION_PREFIXES = Object.freeze(EXPECTED_INFRA.map((e) => e.sessionPrefix).filter(Boolean));
export const isExpectedSession = (name) => { const n = String(name ?? ''); return !!n && (EXPECTED_SESSIONS.includes(n) || EXPECTED_SESSION_PREFIXES.some((p) => n === p || (n.startsWith(p) && /^(--[A-Za-z0-9._-]+|-[0-9]{6})+$/.test(n.slice(p.length))))); };
/**
 * Expected infrastructure against what a pass observed. `seen` = [{ id, present: true | false | null, detail }]
 * (null or no entry = could not be checked on this host: nothing is concluded). → infra-missing actions. Pure.
 */
export function decideInfra(seen, expected = EXPECTED_INFRA) {
  const by = new Map((Array.isArray(seen) ? seen : []).filter((x) => x?.id).map((x) => [x.id, x]));
  const out = [];
  for (const e of expected) {
    const got = by.get(e.id);
    if (!got || got.present !== false) continue;
    out.push({ kind: 'infra-missing', target: `infra ${e.id}`, infra: e.id, label: e.label, fix: e.fix, why: `${e.label} is expected and is not there${got.detail ? ` (${String(got.detail).slice(0, 200)})` : ''}: ${e.why}. Put it back: ${e.fix}` });
  }
  return out;
}

/** Statuses of a build that is over or parked: its sessions have no business running. */
export const CLOSED = Object.freeze(['landed', 'complete', 'built', 'archived', 'rejected']);
/** An open build: it has an id, is not deleted, and is not complete, archived or rejected. The only thing that may own a session. */
export const isOpen = (b) => !!b && typeof b.id === 'string' && !!b.id && !b.deleted && !CLOSED.includes(String(b.status ?? ''));

const P2_ACTIVE = Object.freeze(['splitting', 'split', 'pulling-main', 'assigning-models', 'ready', 'sending', 'building', 'build-complete', 'merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main']);
/** Statuses that count as active: the contract's ACTIVE_STATUSES plus every Pipeline 2.0 status between pending and landed. */
export const ACTIVE = Object.freeze([...new Set([...C.ACTIVE_STATUSES, ...P2_ACTIVE])]);
export const isActive = (status) => ACTIVE.includes(String(status ?? ''));

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const bool = (v, d) => (typeof v === 'boolean' ? v : v === 'on' || v === 'true' ? true : v === 'off' || v === 'false' ? false : d);
const int = (v, d, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) && v !== '' && v !== null ? Math.min(hi, Math.max(lo, n)) : d; };

export function normSettings(s) {
  const o = obj(s); const d = DEFAULT_SETTINGS;
  return { ...o, enabled: bool(o.enabled, d.enabled), dryRun: bool(o.dryRun, d.dryRun), intervalMin: int(o.intervalMin, d.intervalMin, INTERVAL.min, INTERVAL.max),
    graceSec: int(o.graceSec, d.graceSec, 0, 3600), minGapSec: int(o.minGapSec, d.minGapSec, 0, 600), notify: bool(o.notify, d.notify),
    serverWatch: bool(o.serverWatch, d.serverWatch), cleanup: bool(o.cleanup, d.cleanup), diskPct: int(o.diskPct, d.diskPct, 50, 99), loadFactor: int(o.loadFactor, d.loadFactor, 1, 10) };
}

/** A settings change → the new settings, or a refusal (intervalMin outside 5–20 is refused, not clamped). */
export function changeSettings(current, patch) {
  const p = obj(patch); const out = { ...normSettings(current) };
  for (const k of Object.keys(p)) if (!SETTING_KEYS.includes(k)) throw new C.ExpectedStateError('invalid', `unknown setting ${k} (one of ${SETTING_KEYS.join(', ')})`);
  if (p.intervalMin !== undefined) {
    const n = Number(p.intervalMin);
    if (!Number.isInteger(n) || n < INTERVAL.min || n > INTERVAL.max) throw new C.ExpectedStateError('invalid', `intervalMin must be a whole number of minutes from ${INTERVAL.min} to ${INTERVAL.max}`);
  }
  return normSettings({ ...out, ...p });
}

/** The build a session belongs to: axf-<build>--<agent> → <build> ('' when the name has no build part). */
export function buildOfSession(name) {
  const n = String(name ?? '');
  const cut = n.lastIndexOf('--');
  return n.startsWith(SESSION_PREFIX) && cut > SESSION_PREFIX.length ? n.slice(SESSION_PREFIX.length, cut) : '';
}

/** The name part of an axf session: axf-<this>--<agent>, or everything after axf- when there is no agent part. */
const partOf = (name) => { const n = String(name ?? ''); if (!n.startsWith(SESSION_PREFIX)) return ''; const cut = n.lastIndexOf('--'); return cut > SESSION_PREFIX.length ? n.slice(SESSION_PREFIX.length, cut) : n.slice(SESSION_PREFIX.length); };
const prOf = (b) => /(\d+)\s*$/.exec(String(b?.pr ?? ''))?.[1] ?? '';
/**
 * The build a session belongs to and whether that build is open. → { build: id | '', open, why }.
 * An exact name wins over a prefix, so a session of a finished build "foo-bar" is never taken for a step of an open "foo".
 */
export function ownerOf(name, builds) {
  const list = Array.isArray(builds) ? builds.filter((b) => b && typeof b.id === 'string' && b.id) : [];
  const part = partOf(name);
  const named = list.find((b) => Array.isArray(b.sessions) && b.sessions.includes(name));
  const exact = list.find((b) => b.id === part || (b.alias && b.alias === part));
  const fix = /^lander-fix-pr(\d+)(?:-|$)/.exec(part);
  const landing = fix ? list.filter((b) => prOf(b) === fix[1]) : [];
  const step = exact || !part ? null : list.filter((b) => part.startsWith(`${b.id}-`) || (b.alias && part.startsWith(`${b.alias}-`))).sort((a, b) => b.id.length - a.id.length)[0] ?? null;
  const owner = named ?? exact ?? landing.find(isOpen) ?? landing[0] ?? step ?? null;
  if (!owner) return { build: '', open: false, why: fix ? `no build has PR ${fix[1]}` : part ? `no build has the ID "${part}"` : 'its name names no build' };
  return { build: owner.id, open: isOpen(owner), why: isOpen(owner) ? `belongs to ${owner.id} (${owner.status})` : `its build ${owner.id} is ${owner.deleted ? 'deleted' : owner.status}` };
}

const ageSec = (since, at) => { const t = Date.parse(since || ''); return Number.isFinite(t) ? (Date.parse(at) - t) / 1000 : Infinity; };

/**
 * The expected count follows the active build store: null when the file's count was taken from the active store (or the
 * active store is not known), else { from, to, fromBuilds, builds } for the IO side to write into the file.
 */
export function followOf(check, active) {
  const to = String(active ?? '').trim();
  if (!to || !check || check.profile === to) return null;
  return { from: check.profile || '', to, fromBuilds: check.expected, builds: check.actual };
}

/** One pass → { actions, counts, store }. `state` = the expected-state document (only its store reference is read). */
export function decide(state, observed, { settings = DEFAULT_SETTINGS, last = {}, blocks = null } = {}) {
  const s = normSettings(settings);
  const o = obj(observed); const at = o.at || new Date().toISOString();
  const actions = [];
  const builds = Array.isArray(o.builds) ? o.builds : [];
  const sessions = (Array.isArray(o.sessions) ? o.sessions : []).filter((x) => String(x?.name ?? '').startsWith(SESSION_PREFIX) && !isExpectedSession(x?.name));
  // an unreadable store: nothing is judged (with no builds every session would look orphaned). Reported, never silent
  const blind = o.storeCount == null;
  const killed = new Set();

  if (!blind) {
    for (const x of sessions) {
      if (isAutofixer('session', x.name)) continue;
      const own = ownerOf(x.name, builds);
      if (own.open || isAutofixer('build', own.build)) continue;
      const why = own.build ? own.why : `${own.why}: it belongs to no open build`;
      // a launcher blocked from starting this same thing (expected-state-cause@1) gets no grace: it was told once already
      const blocked = blocks && x.launcher ? RC.blockOf(blocks, RC.attribute({ hint: x.launcher }).key, RC.thingOf({ build: own.build || buildOfSession(x.name), session: x.name })) : null;
      if (!blocked && ageSec(x.createdAt, at) < s.graceSec) { actions.push({ kind: 'grace', target: `session ${x.name}`, why: `${why}; started ${Math.round(ageSec(x.createdAt, at))} s ago, stopped on the next pass if it still belongs to no open build` }); continue; }
      killed.add(x.name);
      actions.push({ kind: 'kill-session', target: `session ${x.name}`, session: x.name, build: own.build || buildOfSession(x.name), launcher: x.launcher || '', why: blocked ? `${why}; started again by ${blocked.launcher.key}, blocked since ${blocked.firstAt} (block ${blocked.id})` : why });
    }

    for (const p of Array.isArray(o.processes) ? o.processes : []) {
      if (!p?.pid || NEVER_TOUCH.test(`${p.args ?? ''} ${p.session ?? ''}`)) continue;
      if (isExpectedSession(p.session)) continue; // expected infrastructure: never judged
      if (p.session) {
        if (killed.has(p.session)) continue; // goes with its session
        if (!p.session.startsWith(SESSION_PREFIX) || isAutofixer('session', p.session)) continue;
        const own = ownerOf(p.session, builds);
        if (own.open || isAutofixer('build', own.build)) continue;
        if (sessions.some((x) => x.name === p.session)) continue; // the session's own verdict (grace or kill) covers it
        actions.push({ kind: 'kill-process', target: `claude -p ${p.pid}`, pid: p.pid, session: p.session, why: `runs in session ${p.session}: ${own.why}` });
        continue;
      }
      if (p.container) { actions.push({ kind: 'skip', target: `claude -p ${p.pid}`, pid: p.pid, why: 'inside a container (the console\'s own run): reported, not stopped' }); continue; }
      if (ageSec(p.startedAt, at) < s.graceSec) { actions.push({ kind: 'grace', target: `claude -p ${p.pid}`, pid: p.pid, why: 'outside every tmux session; just started' }); continue; }
      actions.push({ kind: 'kill-process', target: `claude -p ${p.pid}`, pid: p.pid, session: '', args: p.args || '', why: 'a claude -p process outside every tmux session: it belongs to no build' });
    }
  } else {
    actions.push({ kind: 'store-unreadable', target: 'the builds store', why: `${String(o.storeError || 'the store did not answer').slice(0, 300)}: nothing was judged this pass (${sessions.length} axf session${sessions.length === 1 ? '' : 's'} left as they are)` });
  }

  let store = null;
  if (o.storeCount == null) store = { ok: null, error: String(o.storeError || 'the store did not answer') };
  else {
    store = C.storeCheck(state, o.storeCount);
    const active = String(o.storeProfile ?? '').trim();
    const follow = followOf(store, active);
    // the previous pass read another build store: its count says nothing about this one
    const sameStore = !active || !last?.storeProfile || last.storeProfile === active;
    const prev = sameStore && Number.isFinite(Number(last?.storeCount)) && last?.storeCount !== null && last?.storeCount !== undefined ? Number(last.storeCount) : null;
    store.previous = prev;
    if (active) store.active = active;
    if (follow) {
      Object.assign(store, { ok: true, jump: false, expected: store.actual, delta: 0, follow });
      actions.push({ kind: 'store-follow', target: `build store ${active}`, why: `the active build store is ${active} (${store.actual} builds); the file's count (${follow.fromBuilds}) was taken from ${follow.from || 'a store it did not name'}, so the expected count follows it to ${store.actual}`, expected: store.actual, actual: store.actual, previous: prev, from: follow.from, to: active });
    } else store.jump = prev !== null && Math.abs(store.actual - prev) > store.tolerance;
    if (!follow && (!store.ok || store.jump)) {
      const parts = [];
      if (!store.ok) parts.push(`${store.actual} builds where the file expects ${store.expected} (±${store.tolerance})`);
      if (store.jump) parts.push(`${store.actual - prev >= 0 ? '+' : ''}${store.actual - prev} since the last pass (${prev} → ${store.actual})`);
      actions.push({ kind: 'store-jump', target: `store ${store.where}:${store.key}`, why: parts.join('; '), expected: store.expected, actual: store.actual, previous: prev });
    }
  }

  // expected infrastructure (the lander drop-in, the always-on tmux server): flagged when missing, never stopped
  actions.push(...decideInfra(o.infra));

  const counts = { sessions: sessions.length, processes: (o.processes ?? []).length, active: builds.filter((b) => isActive(b?.status)).length, open: builds.filter(isOpen).length, builds: builds.length };
  return { actions, counts, store };
}

/** What a pass saw running, each with its verdict (the console page's "allowed vs actually running"; the console runs
 *  in a container and cannot see the host's tmux, so it reads this from the last pass). Capped: SEEN_MAX per list. */
export const SEEN_MAX = 200;
export function seenOf(state, observed, actions = []) {
  const o = obj(observed);
  const all = Array.isArray(o.builds) ? o.builds : [];
  const verdict = (target) => actions.find((a) => a.target === target);
  const session = (name) => {
    if (isAutofixer('session', name)) return 'protected';
    const a = verdict(`session ${name}`);
    if (a) return a.kind;
    const own = ownerOf(name, all);
    return own.open || isAutofixer('build', own.build) ? 'allowed' : 'not-allowed';
  };
  const sessions = (Array.isArray(o.sessions) ? o.sessions : []).filter((x) => String(x?.name ?? '').startsWith(SESSION_PREFIX)).slice(0, SEEN_MAX)
    .map((x) => ({ name: x.name, createdAt: x.createdAt || '', launcher: x.launcher || '', build: ownerOf(x.name, all).build, verdict: session(x.name) }));
  // every open build that is at work: what may own a session right now
  const builds = all.filter((b) => b?.id && isActive(b.status) && isOpen(b)).slice(0, SEEN_MAX)
    .map((b) => ({ id: b.id, status: b.status, verdict: isAutofixer('build', b.id) ? 'protected' : 'allowed' }));
  const processes = (Array.isArray(o.processes) ? o.processes : []).filter((p) => p?.pid).slice(0, SEEN_MAX)
    .map((p) => ({ pid: p.pid, session: p.session || '', container: Boolean(p.container), verdict: NEVER_TOUCH.test(`${p.args ?? ''} ${p.session ?? ''}`) ? 'protected' : verdict(`claude -p ${p.pid}`)?.kind ?? 'allowed' }));
  // expected infrastructure, each with what this pass found (present: true | false | null = not checked)
  const got = new Map((Array.isArray(o.infra) ? o.infra : []).filter((x) => x?.id).map((x) => [x.id, x]));
  const infra = EXPECTED_INFRA.map((e) => ({ id: e.id, kind: e.kind, unit: e.unit, label: e.label, present: got.get(e.id)?.present ?? null, detail: String(got.get(e.id)?.detail ?? '').slice(0, 200), verdict: got.get(e.id)?.present === false ? 'missing' : 'expected' }));
  return { sessions, builds, processes, infra };
}

/** Actions that change something (what dry-run reports and what the FYI lists). */
export const acting = (actions) => actions.filter((a) => ['kill-session', 'kill-process', 'park-build'].includes(a.kind));

/** One plain line per action (the log, the CLI and the FYI use the same words). */
export function line(a, { dryRun = false } = {}) {
  const verb = { 'kill-session': 'stopped', 'kill-process': 'stopped', 'park-build': 'parked (archived)', 'store-jump': 'flagged a jump in', 'store-follow': 'followed', 'store-unreadable': 'could not read', 'infra-missing': 'found missing', grace: 'gave grace to', skip: 'left alone' }[a.kind] ?? a.kind;
  const would = dryRun && ['kill-session', 'kill-process', 'park-build'].includes(a.kind) ? `would have ${verb}` : verb;
  return `${would} ${a.target}${a.from ? ` (was ${a.from})` : ''}: ${a.why}${a.cause ? ` · launched by ${a.cause.key}` : ''}${a.handoff ? ` · ${a.handoff}` : ''}${a.ok === false ? ` · FAILED: ${a.error || 'no answer'}` : ''}`;
}

/** The FYI for a pass (null = nothing to say). Source pipeline, key expected-state:watchdog:<at> (notify.json). */
export function alertOf(run) {
  const r = obj(run);
  const did = (r.actions ?? []).filter((a) => ['kill-session', 'kill-process', 'park-build', 'store-jump', 'store-unreadable', 'infra-missing'].includes(a.kind));
  if (!did.length) return null;
  const stops = did.filter((a) => !['store-jump', 'store-unreadable', 'infra-missing'].includes(a.kind));
  const gone = did.filter((a) => a.kind === 'infra-missing');
  const jump = did.find((a) => a.kind === 'store-jump');
  const blind = did.find((a) => a.kind === 'store-unreadable');
  const head = stops.length ? `${r.dryRun ? 'would stop' : 'stopped'} ${stops.length} thing${stops.length === 1 ? '' : 's'} that belong${stops.length === 1 ? 's' : ''} to no open build` : '';
  const blocks = new Set(stops.map((a) => a.block).filter(Boolean)).size;
  const fixes = new Set(stops.map((a) => /fix build (\S+)/.exec(a.handoff ?? '')?.[1]).filter(Boolean)).size;
  const rc = [blocks ? `blocked ${blocks} launcher${blocks === 1 ? '' : 's'}` : '', fixes ? `opened ${fixes} fix session${fixes === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
  const title = `Watchdog ${[head, rc, jump ? 'builds store jumped' : '', blind ? 'could not read the builds store: nothing was judged' : '', gone.length ? `${gone.length} expected thing${gone.length === 1 ? ' is' : 's are'} missing on the host (${gone.map((a) => a.infra).join(', ')})` : ''].filter(Boolean).join(' · ')}${r.dryRun && stops.length ? ' (dry run)' : ''}`;
  return {
    source: 'pipeline', key: `expected-state:watchdog:${r.at}`, severity: blind ? 'error' : jump || gone.length || (!r.dryRun && stops.some((a) => a.ok === false)) ? 'warning' : 'info',
    link: 'view:expected-state',
    title, body: [...did.slice(0, 20).map((a) => `• ${line(a, { dryRun: r.dryRun })}`), did.length > 20 ? `… and ${did.length - 20} more in the watchdog log` : '',
      stops.length && !r.dryRun ? 'Undo a park: node deploy/expected-state/watchdog.mjs restore <build>' : ''].filter(Boolean).join('\n').slice(0, 1500),
    meta: { kind: 'expected-state.watchdog', trigger: String(r.trigger ?? ''), dryRun: Boolean(r.dryRun), count: did.length, targets: did.slice(0, 40).map((a) => a.target).join(', ').slice(0, 1500) }, // flat: the console refuses nested meta (422)
  };
}
