/**
 * expected-state-watchdog@1: the decisions of the watchdog that holds the VPS to the expected-state file
 * (framework/spec/EXPECTED-STATE.md, "The watchdog"). Pure: no IO, no clock of its own. The IO side is watchdog.mjs.
 *
 * Brett, Nov 29 2026: "You need to put a watchdog in the VPS to make sure this never happens again."
 *
 * One pass compares what runs (`observed`) with what may run (the expected-state document) and returns the actions:
 *
 *   observed = { at,
 *     sessions:  [{ name, createdAt }],                       live tmux sessions (only axf-* ones are judged)
 *     processes: [{ pid, args, session, container, startedAt }]   live `claude -p` processes; session = the tmux
 *                                                             session it runs in ('' = none), container = inside docker
 *     builds:    [{ id, status, flow }],                      every build in the store (only active ones are judged)
 *     storeCount, storeError }                                the store's build count (null + error when unreadable)
 *   last = { storeCount }                                     the previous pass (for the jump check)
 *
 *   action = { kind: 'kill-session' | 'kill-process' | 'park-build' | 'store-jump' | 'grace' | 'skip',
 *              target, why, build?, from?, pid?, protected? }
 *
 * Rules:
 *   - anything a protected entry allows, and anything with "pipeline-autofixer" in its name or command line, is never
 *     touched (a hard guard on top of the file, so a broken or replaced file still never stops the Pipeline Autofixer);
 *   - an axf-* session not on the list: killed; younger than `graceSec` it gets one pass of grace (a launcher that
 *     registers right after it starts);
 *   - a `claude -p` process: judged by its session; one outside any tmux session and outside docker is killed when it
 *     is older than the grace; one inside a container is only reported (the console's own runs);
 *   - a build in an active status not on the list: parked (archived, with the status it left in `archivedFrom`, so
 *     `restore` puts it back); a session of that build is killed with it;
 *   - the store: further than its tolerance from `expectedBuilds`, or from the previous pass's count, is a jump:
 *     flagged, never acted on.
 * Kinds of thing to judge are open: a new one is one more block in `decide()` and one more `kind` of action.
 */
import * as C from './expected-state-core.mjs';
import * as RC from './cause-core.mjs';

export const SCHEMA = 'expected-state-watchdog@1';
export const RUN_FRAME = 'expected-state-watchdog-run@1';
export const BY = 'expected-state-watchdog';
export const TRIGGERS = Object.freeze(['timer', 'path', 'launch', 'manual', 'install', 'guard']);
export const INTERVAL = Object.freeze({ min: 5, max: 20, default: 5 });
/** On by default; dry-run on by default until every launcher writes the file first (the PR says why). */
export const DEFAULT_SETTINGS = Object.freeze({ enabled: true, dryRun: true, intervalMin: INTERVAL.default, graceSec: 90, minGapSec: 30, notify: true,
  // the server watch (guard.mjs, server-core.mjs): disk, load, the console; cleanup = free disk / stop the cause by itself
  serverWatch: true, cleanup: true, diskPct: 85, loadFactor: 2 });
export const SETTING_KEYS = Object.freeze(Object.keys(DEFAULT_SETTINGS));
/** Session names the watchdog judges. Every other tmux session (Brett's own shells) is not its business. */
export const SESSION_PREFIX = 'axf-';
/** The hard guard: never touched, whatever the file says. */
export const NEVER_TOUCH = /pipeline-autofixer/i;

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

const ageSec = (since, at) => { const t = Date.parse(since || ''); return Number.isFinite(t) ? (Date.parse(at) - t) / 1000 : Infinity; };
const guarded = (state, kind, name, at) => NEVER_TOUCH.test(name) || C.isProtected(state, kind, name, at);

/** One pass → { actions, counts, store }. */
export function decide(state, observed, { settings = DEFAULT_SETTINGS, last = {}, blocks = null } = {}) {
  const s = normSettings(settings);
  const o = obj(observed); const at = o.at || new Date().toISOString();
  const actions = [];
  const parked = new Set();

  // builds first: a session of a parked build goes with it
  for (const b of Array.isArray(o.builds) ? o.builds : []) {
    if (!b?.id || !isActive(b.status)) continue;
    if (guarded(state, 'build', b.id, at)) { actions.push({ kind: 'skip', target: `build ${b.id}`, protected: true, why: 'protected: the Pipeline Autofixer\'s own' }); continue; }
    const v = C.allowed(state, 'build', b.id, at);
    if (v.allowed) continue;
    parked.add(b.id);
    actions.push({ kind: 'park-build', target: `build ${b.id}`, build: b.id, from: b.status, flow: b.flow || '', by: b.statusBy || '', why: `active (${b.status}) but ${v.reason}` });
  }

  const sessions = (Array.isArray(o.sessions) ? o.sessions : []).filter((x) => String(x?.name ?? '').startsWith(SESSION_PREFIX));
  const killed = new Set();
  for (const x of sessions) {
    if (guarded(state, 'session', x.name, at)) continue;
    const v = C.allowed(state, 'session', x.name, at);
    const build = buildOfSession(x.name);
    if (v.allowed && !parked.has(build)) continue;
    const why = parked.has(build) && v.allowed ? `its build ${build} is parked` : v.reason;
    // a launcher blocked from starting this same thing (expected-state-cause@1) gets no grace: it was told once already
    const blocked = blocks && x.launcher ? RC.blockOf(blocks, RC.attribute({ hint: x.launcher }).key, RC.thingOf({ build, session: x.name })) : null;
    if (!parked.has(build) && !blocked && ageSec(x.createdAt, at) < s.graceSec) { actions.push({ kind: 'grace', target: `session ${x.name}`, why: `${why}; started ${Math.round(ageSec(x.createdAt, at))} s ago, stopped on the next pass if still not allowed` }); continue; }
    killed.add(x.name);
    actions.push({ kind: 'kill-session', target: `session ${x.name}`, session: x.name, build, launcher: x.launcher || '', why: blocked ? `${why}; started again by ${blocked.launcher.key}, blocked since ${blocked.firstAt} (block ${blocked.id})` : why });
  }

  for (const p of Array.isArray(o.processes) ? o.processes : []) {
    if (!p?.pid || NEVER_TOUCH.test(`${p.args ?? ''} ${p.session ?? ''}`)) continue;
    if (p.session) {
      if (killed.has(p.session)) continue; // goes with its session
      if (!p.session.startsWith(SESSION_PREFIX) || guarded(state, 'session', p.session, at)) continue;
      const v = C.allowed(state, 'session', p.session, at);
      if (v.allowed && !parked.has(buildOfSession(p.session))) continue;
      if (sessions.some((x) => x.name === p.session)) continue; // the session's own verdict (grace or kill) covers it
      actions.push({ kind: 'kill-process', target: `claude -p ${p.pid}`, pid: p.pid, session: p.session, why: `runs in session ${p.session}: ${v.allowed ? 'its build is parked' : v.reason}` });
      continue;
    }
    if (p.container) { actions.push({ kind: 'skip', target: `claude -p ${p.pid}`, pid: p.pid, why: 'inside a container (the console\'s own run): reported, not stopped' }); continue; }
    if (ageSec(p.startedAt, at) < s.graceSec) { actions.push({ kind: 'grace', target: `claude -p ${p.pid}`, pid: p.pid, why: 'outside every tmux session; just started' }); continue; }
    actions.push({ kind: 'kill-process', target: `claude -p ${p.pid}`, pid: p.pid, session: '', args: p.args || '', why: 'a claude -p process outside every tmux session: nothing on the expected-state list runs it' });
  }

  let store = null;
  if (o.storeCount == null) store = { ok: null, error: String(o.storeError || 'the store did not answer') };
  else {
    store = C.storeCheck(state, o.storeCount);
    const prev = Number.isFinite(Number(last?.storeCount)) && last?.storeCount !== null ? Number(last.storeCount) : null;
    store.previous = prev;
    store.jump = prev !== null && Math.abs(store.actual - prev) > store.tolerance;
    if (!store.ok || store.jump) {
      const parts = [];
      if (!store.ok) parts.push(`${store.actual} builds where the file expects ${store.expected} (±${store.tolerance})`);
      if (store.jump) parts.push(`${store.actual - prev >= 0 ? '+' : ''}${store.actual - prev} since the last pass (${prev} → ${store.actual})`);
      actions.push({ kind: 'store-jump', target: `store ${store.where}:${store.key}`, why: parts.join('; '), expected: store.expected, actual: store.actual, previous: prev });
    }
  }

  const counts = { sessions: sessions.length, processes: (o.processes ?? []).length, active: (o.builds ?? []).filter((b) => isActive(b?.status)).length, builds: (o.builds ?? []).length };
  return { actions, counts, store };
}

/** What a pass saw running, each with its verdict (the console page's "allowed vs actually running"; the console runs
 *  in a container and cannot see the host's tmux, so it reads this from the last pass). Capped: SEEN_MAX per list. */
export const SEEN_MAX = 200;
export function seenOf(state, observed, actions = []) {
  const o = obj(observed); const at = o.at || new Date().toISOString();
  const verdict = (target) => actions.find((a) => a.target === target);
  const one = (kind, name, target) => {
    if (guarded(state, kind, name, at)) return 'protected';
    const a = verdict(target);
    return a ? a.kind : (C.allowed(state, kind, name, at).allowed ? 'allowed' : 'not-allowed');
  };
  const sessions = (Array.isArray(o.sessions) ? o.sessions : []).filter((x) => String(x?.name ?? '').startsWith(SESSION_PREFIX)).slice(0, SEEN_MAX)
    .map((x) => ({ name: x.name, createdAt: x.createdAt || '', launcher: x.launcher || '', verdict: one('session', x.name, `session ${x.name}`) }));
  const builds = (Array.isArray(o.builds) ? o.builds : []).filter((b) => b?.id && isActive(b.status)).slice(0, SEEN_MAX)
    .map((b) => ({ id: b.id, status: b.status, verdict: one('build', b.id, `build ${b.id}`) }));
  const processes = (Array.isArray(o.processes) ? o.processes : []).filter((p) => p?.pid).slice(0, SEEN_MAX)
    .map((p) => ({ pid: p.pid, session: p.session || '', container: Boolean(p.container), verdict: NEVER_TOUCH.test(`${p.args ?? ''} ${p.session ?? ''}`) ? 'protected' : verdict(`claude -p ${p.pid}`)?.kind ?? 'allowed' }));
  return { sessions, builds, processes };
}

/** Actions that change something (what dry-run reports and what the FYI lists). */
export const acting = (actions) => actions.filter((a) => ['kill-session', 'kill-process', 'park-build'].includes(a.kind));

/** One plain line per action (the log, the CLI and the FYI use the same words). */
export function line(a, { dryRun = false } = {}) {
  const verb = { 'kill-session': 'stopped', 'kill-process': 'stopped', 'park-build': 'parked (archived)', 'store-jump': 'flagged a jump in', grace: 'gave grace to', skip: 'left alone' }[a.kind] ?? a.kind;
  const would = dryRun && ['kill-session', 'kill-process', 'park-build'].includes(a.kind) ? `would have ${verb}` : verb;
  return `${would} ${a.target}${a.from ? ` (was ${a.from})` : ''}: ${a.why}${a.cause ? ` · launched by ${a.cause.key}` : ''}${a.handoff ? ` · ${a.handoff}` : ''}${a.ok === false ? ` · FAILED: ${a.error || 'no answer'}` : ''}`;
}

/** The FYI for a pass (null = nothing to say). Source pipeline, key expected-state:watchdog:<at> (notify.json). */
export function alertOf(run) {
  const r = obj(run);
  const did = (r.actions ?? []).filter((a) => ['kill-session', 'kill-process', 'park-build', 'store-jump'].includes(a.kind));
  if (!did.length) return null;
  const stops = did.filter((a) => a.kind !== 'store-jump');
  const jump = did.find((a) => a.kind === 'store-jump');
  const head = stops.length ? `${r.dryRun ? 'would stop' : 'stopped'} ${stops.length} thing${stops.length === 1 ? '' : 's'} not on the expected-state list` : '';
  const blocks = new Set(stops.map((a) => a.block).filter(Boolean)).size;
  const fixes = new Set(stops.map((a) => /fix build (\S+)/.exec(a.handoff ?? '')?.[1]).filter(Boolean)).size;
  const rc = [blocks ? `blocked ${blocks} launcher${blocks === 1 ? '' : 's'}` : '', fixes ? `opened ${fixes} fix session${fixes === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
  const title = `Watchdog ${[head, rc, jump ? 'builds store jumped' : ''].filter(Boolean).join(' · ')}${r.dryRun ? ' (dry run)' : ''}`;
  return {
    source: 'pipeline', key: `expected-state:watchdog:${r.at}`, severity: jump || (!r.dryRun && stops.some((a) => a.ok === false)) ? 'warning' : 'info',
    link: 'view:expected-state',
    title, body: [...did.slice(0, 20).map((a) => `• ${line(a, { dryRun: r.dryRun })}`), did.length > 20 ? `… and ${did.length - 20} more in the watchdog log` : '',
      stops.length && !r.dryRun ? 'Undo a park: node deploy/expected-state/watchdog.mjs restore <build>' : ''].filter(Boolean).join('\n').slice(0, 1500),
    meta: { kind: 'expected-state.watchdog', trigger: String(r.trigger ?? ''), dryRun: Boolean(r.dryRun), count: did.length, targets: did.slice(0, 40).map((a) => a.target).join(', ').slice(0, 1500) }, // flat: the console refuses nested meta (422)
  };
}
