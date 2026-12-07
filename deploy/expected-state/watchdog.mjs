#!/usr/bin/env node
/**
 * expected-state watchdog: holds the VPS to the expected-state file (expected-state-watchdog@1; decisions in
 * watchdog-core.mjs, spec framework/spec/EXPECTED-STATE.md "The watchdog").
 *
 *   node deploy/expected-state/watchdog.mjs run [--trigger timer|path|launch|manual] [--dry-run] [--json]   one pass
 *   … status [--json]                         settings, the last pass, what is parked
 *   … log [--limit n] [--json]                the passes that did something, newest first
 *   … settings [--enabled on|off] [--dry-run on|off] [--interval 5-20] [--grace <s>] [--notify on|off] --why "…"
 *   … restore <build> --why "…"               undo a park: puts the build on the expected-state list (launch) and
 *                                             back to the status it was parked from
 *   … blocks [--all] [--json]                 launchers blocked from starting again what the watchdog stopped
 *   … clear <block id | launcher key | thing> --why "…"   lift a block (the fix landed)
 *   … gate [--pid <launcher pid>] [--session s] [--build b]   the launch gate: prints the launcher key; exit 3 = blocked
 *
 * Root cause (expected-state-cause@1, cause-core.mjs): every stop carries what launched it (a launch stamp, the parent
 * chain, the systemd unit, who made the build active). Out of dry run the launcher is blocked from starting the same
 * thing again (watchdog-blocks.json; claude-headless.sh asks `gate` before every session and stamps @axf_launcher on the
 * tmux session), a new block files a fix build pinned to Fable (on the expected-state list first, then queued in the
 * orchestrator), a block hit again is a note on that build, and a repeat offender is pushed to AmberX
 * (notify type expected-state.repeat). Test seams: AXF_WATCHDOG_HANDOFF_LOG=<file> records hand-offs instead of filing
 * them, AXF_EXPECTED_STATE_GATE_EVIDENCE=<json file> replaces the gate's parent chain.
 *
 * Triggers (deploy/expected-state/install.sh): axf-expected-state-watchdog.timer every 20 minutes (a `timer` pass skips
 * itself until `intervalMin` has passed since the last timer pass, so the setting 5–20 needs no unit rewrite),
 * axf-expected-state-watchdog.path on every change to /opt/axf's git refs (pulls, merges, checkouts) and
 * deploy/claude-headless.sh after every session launch (`launch`). Path and launch passes closer than `minGapSec` to
 * the last pass are skipped.
 *
 * What it does with a verdict: an axf-* session not allowed → `tmux kill-session`; a `claude -p` process → SIGTERM;
 * a build in an active status → archived with `archivedFrom` (parked; `restore` undoes it); a store jump → flagged;
 * another build store made active → the file's expected count follows it (a `store` change by the watchdog, in the
 * history, dry run or not: it stops nothing).
 * It never touches the Pipeline Autofixer (protected entries + a name guard). Every pass that found something is a line
 * in watchdog.jsonl beside the file, and one FYI goes to AmberX (POST /api/alerts, notify type expected-state.watchdog).
 * `enabled` off = no pass runs; `dryRun` on = every pass decides and reports, nothing is stopped or parked.
 *
 * Files (the expected-state folder): watchdog-settings.json · watchdog-last.json · watchdog.jsonl · watchdog-parked.json.
 * Test seams: AXF_EXPECTED_STATE_OBSERVED=<json file> replaces what is seen, AXF_EXPECTED_STATE_ACT_LOG=<file> records
 * the kills instead of doing them, AXF_EXPECTED_STATE_BUILDS=<json file> is a plain builds store (AXF_EXPECTED_STATE_PROFILE
 * names its build store), AXF_EXPECTED_STATE_NOW
 * pins the clock, AXF_PIPELINE_CONSOLE=off sends no FYI (AXF_WATCHDOG_NOTIFY_LOG=<file> records it).
 * Exit codes: 0 ok · 1 failed · 2 usage · 3 refused.
 */
import { lastSwitch } from '../pipeline-status/paths.mjs';
import { KNOWN as KNOWN_SERVICES } from '../pipeline-status/services.mjs';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as C from './expected-state-core.mjs';
import * as W from './watchdog-core.mjs';
import * as RC from './cause-core.mjs';
import * as S from './expected-state.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const FILES = Object.freeze({ settings: 'watchdog-settings.json', last: 'watchdog-last.json', log: 'watchdog.jsonl', parked: 'watchdog-parked.json', blocks: 'watchdog-blocks.json', lock: 'watchdog.lock',
  outbox: 'watchdog-outbox.jsonl', guard: 'guard-state.json', guardLog: 'guard.jsonl' });
export const wfiles = (dir = S.storeDir()) => Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, join(dir, f)]));

const readJson = (f, d = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
// axf-data: not data (host-local watchdog state beside the expected-state file, expected-state-watchdog@1: it must work when the data layer is the thing that broke)
function writeJson(f, v) { mkdirSync(dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, f); }
const nowIso = (env = process.env) => (Date.parse(env.AXF_EXPECTED_STATE_NOW || '') ? new Date(env.AXF_EXPECTED_STATE_NOW).toISOString() : new Date().toISOString());
const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 15000, ...opts });

/** The guard writes its state the same atomic way. */
export const writeState = (f, v) => writeJson(f, v);

export const loadSettings = (dir = S.storeDir()) => W.normSettings(readJson(wfiles(dir).settings, {}));

// ---------------------------------------------------------------- what runs (every outside read in one place)

export function listSessions() {
  const r = sh('tmux', ['ls', '-F', '#{session_name}\t#{session_created}\t#{@axf_launcher}']);
  if (r.status !== 0) return [];
  return r.stdout.split('\n').filter(Boolean).map((l) => { const [name, t, launcher = ''] = l.split('\t'); return { name, createdAt: Number(t) ? new Date(Number(t) * 1000).toISOString() : '', launcher }; });
}

const CLAUDE_P = /(^|[\s/])claude(\s|$)(.*\s)?(-p|--print)(\s|=|$)/;
export function psRows() {
  const ps = sh('ps', ['-eo', 'pid=,ppid=,etimes=,args=']);
  if (ps.status !== 0) return [];
  return ps.stdout.split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), etimes: Number(m[3]), args: m[4] }));
}
/** The evidence of who started a process (expected-state-cause@1): its parents' command lines (nearest first), its unit, its stamp. */
export function launchEvidence(pid, rows = psRows()) {
  const by = new Map(rows.map((r) => [r.pid, r]));
  const chain = [];
  for (let p = by.get(pid)?.ppid, i = 0; p > 1 && i < 12; p = by.get(p)?.ppid, i += 1) { const r = by.get(p); if (!r) break; chain.push(r.args.slice(0, 300)); }
  let unit = ''; try { unit = (/0::\/(?:[^\n]*\/)?([^/\n]+\.(?:service|scope|timer))/.exec(readFileSync(`/proc/${pid}/cgroup`, 'utf8')) ?? [])[1] ?? ''; } catch { /* gone */ }
  let hint = ''; try { hint = (/(?:^|\0)AXF_LAUNCHER=([^\0]*)/.exec(readFileSync(`/proc/${pid}/environ`, 'utf8')) ?? [])[1] ?? ''; } catch { /* not ours to read */ }
  return { chain, unit, hint };
}
export function listProcesses(at) {
  const rows = psRows();
  if (!rows.length) return [];
  const parent = new Map(rows.map((r) => [r.pid, r.ppid]));
  const panes = new Map();
  const lp = sh('tmux', ['list-panes', '-a', '-F', '#{session_name}\t#{pane_pid}']);
  if (lp.status === 0) for (const l of lp.stdout.split('\n').filter(Boolean)) { const [s, p] = l.split('\t'); panes.set(Number(p), s); }
  const sessionOf = (pid) => { for (let p = pid, i = 0; p > 1 && i < 64; p = parent.get(p), i += 1) if (panes.has(p)) return panes.get(p); return ''; };
  const inContainer = (pid) => { try { return /docker|containerd|kubepods/.test(readFileSync(`/proc/${pid}/cgroup`, 'utf8')); } catch { return false; } };
  return rows.filter((r) => CLAUDE_P.test(r.args) && r.pid !== process.pid)
    .map((r) => ({ pid: r.pid, args: r.args.slice(0, 300), session: sessionOf(r.pid), container: inContainer(r.pid), startedAt: new Date(Date.parse(at) - r.etimes * 1000).toISOString(), ...launchEvidence(r.pid, rows) }));
}

export async function storeApi(env = process.env) {
  const f = env.AXF_EXPECTED_STATE_BUILDS;
  if (f) return { loadStore: () => readJson(f, { builds: [] }), withStore: (fn) => { const s = readJson(f, { builds: [] }); const r = fn(s); writeJson(f, r?.builds ? r : s); return r; }, count: () => (readJson(f, { builds: [] }).builds ?? []).length };
  const m = await import(pathToFileURL(join(S.ROOT, 'framework/cli/builds-store.mjs')).href);
  return { loadStore: m.loadStore, withStore: m.withStore, count: () => S.liveBuildCount() };
}

/** The active build store's id (build-store-profiles@1), '' when it cannot be told: the expected count then stays put. */
export async function activeStoreProfile(env = process.env) {
  if (env.AXF_EXPECTED_STATE_BUILDS || env.AXF_EXPECTED_STATE_COUNT) return String(env.AXF_EXPECTED_STATE_PROFILE || '').trim();
  try {
    const m = await import(pathToFileURL(join(S.ROOT, 'framework/cli/build-items.mjs')).href);
    return String(m.activeProfile(env) || '').trim();
  } catch { return ''; }
}

/**
 * Expected infrastructure as it is on this host (W.EXPECTED_INFRA) → [{ id, present: true | false | null, detail }].
 * A drop-in is read from the systemd folder ($AXF_SYSTEMD_DIR, default /etc/systemd/system); a unit is asked of
 * systemctl ($AXF_SYSTEMCTL names another binary). null = could not be checked (no systemd here): nothing is concluded.
 */
/** " (turned off by <who> at <when> …)" when the last switch of that timer on the Services view was off, else ''. */
function switchedOff(unit, env) {
  try {
    const name = String(unit).replace(/\.timer$/, '');
    const last = lastSwitch(KNOWN_SERVICES.find((k) => k.unit === name)?.id ?? name, env);
    return last?.action === 'off' ? `: turned off by ${String(last.by || 'somebody').slice(0, 60)} at ${String(last.at).slice(0, 16).replace('T', ' ')} UTC on Pipeline > Services (Turn on puts it back)` : '';
  } catch { return ''; }
}

export function observeInfra(env = process.env, expected = W.EXPECTED_INFRA) {
  const sd = env.AXF_SYSTEMD_DIR || '/etc/systemd/system'; const sc = env.AXF_SYSTEMCTL || 'systemctl';
  const hasSystemd = !!env.AXF_SYSTEMD_DIR || existsSync(sd);
  return expected.map((e) => {
    try {
      if (e.kind === 'dropin') {
        if (!hasSystemd) return { id: e.id, present: null, detail: 'no systemd folder on this host' };
        const f = join(sd, `${e.unit}.d`, e.file);
        if (!existsSync(f)) return { id: e.id, present: false, detail: `${f} does not exist` };
        return readFileSync(f, 'utf8').includes(e.contains) ? { id: e.id, present: true, detail: f } : { id: e.id, present: false, detail: `${f} does not say ${e.contains}` };
      }
      const r = sh(sc, [e.enabled ? 'is-enabled' : 'is-active', e.unit]);
      if (r.error) return { id: e.id, present: null, detail: 'systemctl could not be run' };
      const word = String(r.stdout || '').trim().split('\n')[0] || 'unknown';
      // a timer somebody turned off on the Services view is still flagged, and the flag says who did it and how it comes back
      const off = r.status !== 0 && e.enabled ? switchedOff(e.unit, env) : '';
      return { id: e.id, present: r.status === 0, detail: `${e.unit} is ${word}${off}` };
    } catch (err) { return { id: e.id, present: null, detail: String(err?.message ?? err).slice(0, 200) }; }
  });
}

export async function observe(env = process.env) {
  const at = nowIso(env);
  if (env.AXF_EXPECTED_STATE_OBSERVED) return { at, ...readJson(env.AXF_EXPECTED_STATE_OBSERVED, {}) };
  const o = { at, sessions: listSessions(), processes: listProcesses(at), builds: [], storeCount: null, storeError: '', storeProfile: '', infra: observeInfra(env) };
  try {
    const api = await storeApi(env);
    // what the judgement needs of each build (build-id@1: a session may run only for a build that has an id and is not
    // complete): its id and alias, where it is, its PR (the lander's fix sessions) and the session names its record carries
    o.builds = (api.loadStore().builds ?? []).map((b) => ({ id: b.id, alias: b.alias || '', status: b.status, flow: b.flow || '', statusBy: b.statusBy || '', pr: String(b.pr ?? ''), deleted: b.deleted === true,
      sessions: [...new Set([b.pipeline?.session, b.pipeline?.lastRun?.session, ...(Array.isArray(b.steps) ? b.steps.map((x) => x?.tmux) : [])].filter((x) => typeof x === 'string' && x))] }));
    o.storeCount = env.AXF_EXPECTED_STATE_BUILDS ? o.builds.length : await api.count();
    o.storeProfile = await activeStoreProfile(env);
  } catch (e) { o.storeError = String(e?.message ?? e).slice(0, 300); }
  return o;
}

// ---------------------------------------------------------------- doing it

function actLog(env, a) { appendFileSync(env.AXF_EXPECTED_STATE_ACT_LOG, `${JSON.stringify(a)}\n`); return { ok: true }; } // axf-data: not data (test sink)

export function killSession(name, env = process.env) {
  if (env.AXF_EXPECTED_STATE_ACT_LOG) return actLog(env, { kill: 'session', name });
  const r = sh('tmux', ['kill-session', '-t', `=${name}`]);
  return r.status === 0 ? { ok: true } : { ok: false, error: (r.stderr || r.error?.message || '').trim().slice(0, 200) };
}

export function killProcess(pid, env = process.env) {
  if (env.AXF_EXPECTED_STATE_ACT_LOG) return actLog(env, { kill: 'process', pid });
  try { process.kill(pid, 'SIGTERM'); return { ok: true }; } catch (e) { return { ok: false, error: e.code === 'ESRCH' ? 'already gone' : String(e.message) }; }
}

/** Archive the build, remembering where it was (Pipeline 2.0: the contract's archive move). */
export async function parkBuild(a, { env = process.env, at } = {}) {
  const P2 = await import(pathToFileURL(join(S.ROOT, 'framework/core/pipeline-status.mjs')).href);
  const api = await storeApi(env);
  let err = '';
  api.withStore((s) => {
    const b = (s.builds ?? []).find((x) => x.id === a.build);
    if (!b) { err = 'not in the store any more'; return s; }
    if (!W.isActive(b.status)) { err = `no longer active (${b.status})`; return s; }
    const why = `expected-state watchdog: ${a.why}`;
    if (b.flow === P2.FLOW) {
      const t = P2.transition(b, P2.EXIT, { at, by: W.BY, why });
      if (!t.ok) { err = t.why; return s; }
      Object.assign(b, t.rec, { status: P2.EXIT });
    } else { b.archivedFrom = b.status; b.status = 'archived'; }
    b.notes = [...(Array.isArray(b.notes) ? b.notes : []), { text: `Parked by the expected-state watchdog (was ${a.from}): ${a.why}. Undo: node deploy/expected-state/watchdog.mjs restore ${b.id} --why "…"`, at }];
    return s;
  }, { by: W.BY, action: 'park' });
  return err ? { ok: false, error: err } : { ok: true };
}

// ---------------------------------------------------------------- root cause (expected-state-cause@1, cause-core.mjs)

export const loadBlocks = (dir = S.storeDir()) => RC.normBlocks(readJson(wfiles(dir).blocks, RC.emptyBlocks()));
const ORCH = () => join(S.ROOT, 'apps/console-web/plugins/build-orchestrator/orchestrator.mjs'); // axf-plugin:build-orchestrator

/** The evidence for one action → what launched it. A session is judged by its launch stamp, else by who made its build active. */
export function causeOf(a, observed) {
  const o = observed ?? {};
  if (a.kind === 'kill-process') { const p = (o.processes ?? []).find((x) => x.pid === a.pid) ?? {}; return RC.attribute({ hint: p.hint, chain: p.chain, unit: p.unit, session: p.session }); }
  const s = a.session ? (o.sessions ?? []).find((x) => x.name === a.session) : null;
  const b = a.build ? (o.builds ?? []).find((x) => x.id === a.build) : null;
  return RC.attribute({ hint: s?.launcher || '', by: a.by || b?.statusBy || '' });
}

function orch(change, env) {
  const r = sh('node', [ORCH(), 'act', JSON.stringify(change), '--json'], { env, timeout: 60000 });
  let out = null; try { out = JSON.parse(r.stdout.trim().split('\n').pop() || 'null'); } catch { /* not json */ }
  return out?.ok ? { ok: true, out } : { ok: false, error: String(out?.error || r.stderr || r.error?.message || 'no answer').trim().slice(0, 300) };
}

/**
 * Hand a new block to a Fable fix session: file it in the orchestrator, queued, one step pinned to Fable. The fix build
 * gets its build ID from the one maker on the VPS (build-id@1: the change carries none and the orchestrator asks for
 * it), and it may run because it is an open build: nothing is put on a list. Test seam AXF_WATCHDOG_HANDOFF_LOG=<file>.
 */
export async function handOff(block, { env = process.env, dir, offense } = {}) {
  const { ref, ...change } = RC.fixBuild(block, { offense });
  if (env.AXF_WATCHDOG_HANDOFF_LOG) { appendFileSync(env.AXF_WATCHDOG_HANDOFF_LOG, `${JSON.stringify({ handoff: { ...change, ref } })}\n`); return { ok: true, build: ref }; } // axf-data: not data (test sink)
  const add = orch({ ...change, via: 'cli' }, env);
  const id = String(add.out?.build?.id ?? '');
  if (!add.ok || !id) return { ok: false, build: '', error: add.error || 'the orchestrator filed no build' };
  orch({ action: 'status', id, status: 'queued' }, env);
  return { ok: true, build: id };
}

/** A block hit again: one note on its fix build (the fix session sees every offense). */
export function noteFix(block, a, env = process.env) {
  if (!block.fix?.build) return { ok: false, error: 'no fix build' };
  const text = `Watchdog: ${block.launcher.key} started ${block.thing} again (${block.count}×) at ${block.lastAt}: ${a.why}`;
  if (env.AXF_WATCHDOG_HANDOFF_LOG) { appendFileSync(env.AXF_WATCHDOG_HANDOFF_LOG, `${JSON.stringify({ note: block.fix.build, text })}\n`); return { ok: true }; } // axf-data: not data (test sink)
  return orch({ action: 'note', id: block.fix.build, text }, env);
}

/** Root cause for the acting actions of a pass: blocks, fix hand-offs, notes, escalations. Mutates the actions (cause, handoff). */
async function rootCause(actions, observed, { dry, env, dir, at }) {
  const f = wfiles(dir);
  const stops = actions.filter((a) => ['kill-session', 'kill-process', 'park-build'].includes(a.kind));
  for (const a of stops) a.cause = causeOf(a, observed);
  if (dry || !stops.length) { for (const a of stops) a.handoff = 'would block it and hand it to a Fable fix build'; return { escalations: [] }; }
  // one cause per thing: a parked build and its killed session are one thing from one launcher
  const seen = new Set(); const causes = [];
  for (const a of stops) {
    const thing = RC.thingOf(a); const key = `${a.cause.key}|${thing}`;
    a.thing = thing;
    if (seen.has(key)) continue; seen.add(key);
    causes.push({ launcher: a.cause, thing, target: a.target, action: a.kind, why: a.why });
  }
  let { doc, fresh, again, repeats } = RC.record(loadBlocks(dir), causes, at);
  for (const b of fresh) {
    const a = stops.find((x) => x.thing === b.thing && x.cause.key === b.launcher.key);
    const h = await handOff(b, { env, dir, offense: a });
    if (h.ok) doc = RC.withFix(doc, b.id, h.build, at);
    for (const x of stops.filter((y) => y.thing === b.thing && y.cause.key === b.launcher.key)) { x.block = b.id; x.handoff = h.ok ? `blocked (${b.id}), handed to Fable fix build ${h.build}` : `blocked (${b.id}); the fix hand-off failed: ${h.error}`; }
  }
  for (const b of again) {
    const a = stops.find((x) => x.thing === b.thing && x.cause.key === b.launcher.key);
    const n = noteFix(doc.blocks[b.id], a, env);
    for (const x of stops.filter((y) => y.thing === b.thing && y.cause.key === b.launcher.key)) { x.block = b.id; x.handoff = `blocked launcher started it again (${b.count}×)${n.ok ? `, noted on ${b.fix?.build}` : ''}`; }
  }
  writeJson(f.blocks, doc);
  const escalations = repeats.map((b) => ({ block: b.id, sent: sendFyi(RC.escalationOf({ ...b, fix: doc.blocks[b.id]?.fix ?? b.fix }, { at }), env, { dir }) }));
  return { escalations };
}

/**
 * The launch gate (claude-headless.sh, before every session): who is launching (the caller's parent chain, AXF_LAUNCHER),
 * and may it start this build / session. → { launcher, thing, blocked: block | null, closed: { build, why } | null }.
 * A refusal is counted on the block. `closed`: the build the launch names (AXF_BUILD_ID) is in the store and is not
 * open (complete, archived, rejected or deleted), so no session is started for it, whoever asks (a session runs only
 * for an open build; Dec 3 2026: a build archived while its step was being launched got its session anyway). A build
 * the store does not know (a hand build gets its record after it starts) and an unreadable store refuse nothing here.
 */
export async function gate({ pid = process.ppid, session = '', build = '', env = process.env, dir = S.storeDir(env) } = {}) {
  const ev = env.AXF_EXPECTED_STATE_GATE_EVIDENCE ? readJson(env.AXF_EXPECTED_STATE_GATE_EVIDENCE, {}) : launchEvidence(Number(pid));
  const launcher = RC.attribute({ ...ev, hint: env.AXF_LAUNCHER || ev.hint || '' });
  const thing = RC.thingOf({ build, session });
  const { state } = S.load({ dir });
  const at = nowIso(env);
  // build-id@1: no allowed list. A block lifts when the thing it stopped now belongs to an open build
  let builds = [];
  try { builds = (await observe(env)).builds; if (!Array.isArray(builds)) builds = []; } catch { /* the store away: the block stands */ }
  const named = build ? builds.find((b) => b && (b.id === build || (b.alias && b.alias === build))) : null;
  const closed = named && !W.isOpen(named) && !W.isAutofixer('build', named.id) && !(session && W.isAutofixer('session', session)) ? { build: named.id, why: `its build ${named.id} is ${named.deleted ? 'deleted' : named.status}` } : null;
  const allowedNow = Boolean((build && W.isOpen(builds.find((b) => b.id === build || b.alias === build))) || (session && W.ownerOf(session, builds).open));
  const blocked = RC.blockOf(loadBlocks(dir), launcher.key, thing, { allowedNow });
  if (blocked) {
    writeJson(wfiles(dir).blocks, RC.refused(loadBlocks(dir), blocked.id, at));
    // axf-data: not data (host-local watchdog state beside the expected-state file, expected-state-watchdog@1: it must work when the data layer is the thing that broke)
    appendFileSync(wfiles(dir).log, `${JSON.stringify({ $axf: 'expected-state-gate@1', at, launcher, thing, session, build, refused: blocked.id })}\n`);
  }
  // axf-data: not data (host-local watchdog state beside the expected-state file, expected-state-watchdog@1: it must work when the data layer is the thing that broke)
  if (closed && !blocked) appendFileSync(wfiles(dir).log, `${JSON.stringify({ $axf: 'expected-state-gate@1', at, launcher, thing, session, build, closed })}\n`);
  return { launcher, thing, blocked, closed };
}

export function clearBlocks(what, { why, by, dir = S.storeDir() } = {}) {
  const at = new Date().toISOString();
  const r = RC.clear(loadBlocks(dir), what, { by: by || S.sender(), why, at });
  writeJson(wfiles(dir).blocks, r.doc);
  // axf-data: not data (host-local watchdog state beside the expected-state file, expected-state-watchdog@1: it must work when the data layer is the thing that broke)
  appendFileSync(wfiles(dir).log, `${JSON.stringify({ $axf: 'expected-state-unblock@1', at, what, cleared: r.cleared, by: by || S.sender(), why })}\n`);
  return { cleared: r.cleared, blocks: RC.openBlocks(r.doc) };
}

/** One pass. → the run record (also written to watchdog-last.json; to watchdog.jsonl when it found something). */
export async function pass({ trigger = 'manual', dryRun = null, env = process.env, dir = S.storeDir(env) } = {}) {
  const f = wfiles(dir);
  const settings = loadSettings(dir);
  const at = nowIso(env);
  const last = readJson(f.last, {}) ?? {};
  const tr = W.TRIGGERS.includes(trigger) ? trigger : 'manual';
  if (!settings.enabled) return { $axf: W.RUN_FRAME, at, trigger: tr, skipped: 'the watchdog is off (settings --enabled on)' };
  const since = (t) => (Date.parse(at) - Date.parse(t || 0)) / 1000;
  if (tr === 'timer' && last.timerAt && since(last.timerAt) < settings.intervalMin * 60 - 30) return { $axf: W.RUN_FRAME, at, trigger: tr, skipped: `last timer pass ${Math.round(since(last.timerAt))} s ago, interval ${settings.intervalMin} min` };
  if ((tr === 'path' || tr === 'launch') && last.at && since(last.at) < settings.minGapSec) return { $axf: W.RUN_FRAME, at, trigger: tr, skipped: `last pass ${Math.round(since(last.at))} s ago` };

  mkdirSync(dir, { recursive: true });
  try { mkdirSync(f.lock); } catch { if (Date.now() - (statSync(f.lock, { throwIfNoEntry: false })?.mtimeMs ?? 0) < 5 * 60e3) return { $axf: W.RUN_FRAME, at, trigger: tr, skipped: 'another pass is running' }; }
  try {
    const dry = dryRun ?? settings.dryRun;
    const { state, seeded } = S.load({ dir });
    const observed = await observe(env);
    const d = W.decide(state, observed, { settings, last, blocks: loadBlocks(dir) });
    // the expected count follows the active build store: written into the file (history line, by the watchdog)
    if (d.store?.follow) {
      const fl = d.store.follow; const a = d.actions.find((x) => x.kind === 'store-follow');
      try {
        S.commit({ op: 'store', profile: fl.to, expectedBuilds: fl.builds, by: W.BY, source: 'watchdog', said: `watchdog pass (${tr}): active build store ${fl.to}`,
          why: `The active build store is ${fl.to} (${fl.builds} builds); the expected count was ${fl.fromBuilds}${fl.from ? ` from ${fl.from}` : ''}. The expected count follows the active store.` }, { dir, at });
        if (a) a.ok = true;
      } catch (e) { if (a) { a.ok = false; a.error = String(e?.message ?? e).slice(0, 200); } }
    }
    const parked = readJson(f.parked, {}) ?? {};
    for (const a of d.actions) {
      if (dry || !['kill-session', 'kill-process', 'park-build'].includes(a.kind)) continue;
      const r = a.kind === 'kill-session' ? killSession(a.session, env) : a.kind === 'kill-process' ? killProcess(a.pid, env) : await parkBuild(a, { env, at });
      a.ok = r.ok; if (!r.ok) a.error = r.error;
      if (a.kind === 'park-build' && r.ok) parked[a.build] = { from: a.from, flow: a.flow, at, why: a.why };
    }
    if (!dry) writeJson(f.parked, parked);
    const rc = await rootCause(d.actions, observed, { dry, env, dir, at });
    const run = { $axf: W.RUN_FRAME, at, trigger: tr, dryRun: dry, rev: state.rev, seeded, counts: d.counts, store: d.store, actions: d.actions.filter((a) => a.kind !== 'skip' || a.protected !== true) };
    run.lines = run.actions.map((a) => W.line(a, { dryRun: dry }));
    const found = run.actions.some((a) => a.kind !== 'skip');
    // axf-data: not data (host-local watchdog state beside the expected-state file, expected-state-watchdog@1: it must work when the data layer is the thing that broke)
    if (found) appendFileSync(f.log, `${JSON.stringify(run)}\n`);
    if (rc.escalations.length) run.escalations = rc.escalations;
    // one FYI per thing: a session still running (dry run) or still unlisted on the next pass is not told again
    const before = new Set(Array.isArray(last.targets) ? last.targets : []);
    const fresh = run.actions.filter((a) => ['kill-session', 'kill-process', 'park-build', 'store-jump', 'store-unreadable', 'infra-missing'].includes(a.kind) && !before.has(a.target));
    if (found && settings.notify && fresh.length) run.fyi = sendFyi(W.alertOf({ ...run, actions: fresh }), env, { dir });
    else if (found && settings.notify) run.fyi = { sent: false, why: 'nothing new since the last pass' };
    writeJson(f.last, { $axf: W.RUN_FRAME, at, trigger: tr, dryRun: dry, storeCount: d.store?.actual ?? last.storeCount ?? null, storeProfile: d.store?.active ?? (d.store?.ok === null ? last.storeProfile ?? '' : ''), timerAt: tr === 'timer' ? at : last.timerAt || '', found: run.actions.length, lines: run.lines.slice(0, 50), targets: run.actions.filter((a) => a.kind !== 'skip' && a.kind !== 'grace').map((a) => a.target).slice(0, 500), counts: d.counts, store: d.store,
      // an unreadable builds store is never silent: since when (the console's health@1 item `expected-state-store` reads this)
      storeUnreadableSince: d.store?.ok === null ? (last.storeUnreadableSince || at) : '', storeError: d.store?.ok === null ? String(d.store.error || '').slice(0, 300) : '',
      seen: W.seenOf(state, observed, d.actions) });
    return run;
  } finally { try { rmdirSync(f.lock); } catch { /* gone */ } }
}

/** One alert to the console (→ AmberX). One the console does not take (down, restarting) goes to the outbox beside the
 *  file and is sent by the next guard run that finds the console up (flushOutbox), so no alert is lost. */
export function sendFyi(alert, env = process.env, { dir = S.storeDir(env), queue = true } = {}) {
  const r = postAlert(alert, env);
  // axf-data: not data (host-local watchdog state beside the expected-state file, expected-state-watchdog@1: it must work when the data layer is the thing that broke)
  if (alert && !r.sent && queue && !r.refused && r.why !== 'AXF_PIPELINE_CONSOLE=off') { appendFileSync(wfiles(dir).outbox, `${JSON.stringify({ at: nowIso(env), alert })}\n`); r.queued = true; }
  return r;
}

/** Send what the outbox holds, oldest first; stops at the first refusal (the console is still away). → { sent, left } */
export function flushOutbox(env = process.env, dir = S.storeDir(env)) {
  const f = wfiles(dir).outbox;
  if (!existsSync(f)) return { sent: 0, left: 0 };
  const rows = readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  let i = 0;
  let dropped = 0;
  for (; i < rows.length; i++) {
    const r = postAlert({ ...rows[i].alert, body: `${rows[i].alert.body ?? ''}\n(held since ${rows[i].at}: the console was away)`.trim() }, env);
    if (r.refused) { dropped += 1; continue; } // the console will never take it: not a reason to hold the rest
    if (!r.sent) break;
  }
  const left = rows.slice(i);
  // axf-data: not data (host-local watchdog state beside the expected-state file, expected-state-watchdog@1: it must work when the data layer is the thing that broke)
  writeFileSync(f, left.map((x) => `${JSON.stringify(x)}\n`).join(''));
  return { sent: i - dropped, dropped, left: left.length };
}

function postAlert(alert, env = process.env) {
  if (!alert) return { sent: false };
  if (env.AXF_WATCHDOG_NOTIFY_REFUSE) return { sent: false, why: 'the console did not answer' }; // test: the console is away
  if (env.AXF_WATCHDOG_NOTIFY_LOG) { appendFileSync(env.AXF_WATCHDOG_NOTIFY_LOG, `${JSON.stringify(alert)}\n`); return { sent: true, key: alert.key }; } // axf-data: not data (test sink)
  const name = env.AXF_PIPELINE_CONSOLE || 'axf-console';
  if (name === 'off') return { sent: false, why: 'AXF_PIPELINE_CONSOLE=off' };
  // -w: curl -s exits 0 on a 4xx too, so the answer's status decides (a 422 went unnoticed until Nov 30 2026)
  const cmd = `curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $AXF_TOKEN" -H "Content-Type: application/json" --data-binary @- "http://127.0.0.1:${env.AXF_CONSOLE_PORT || 7090}/api/alerts"`;
  const r = sh('docker', ['exec', '-i', name, 'sh', '-c', cmd], { input: JSON.stringify(alert), timeout: 30000 });
  const code = String(r.stdout ?? '').trim();
  if (!r.error && r.status === 0 && /^2\d\d$/.test(code)) return { sent: true, key: alert.key };
  return { sent: false, why: r.error || r.status !== 0 || !code || code === '000' ? 'the console did not answer' : `the console refused it (HTTP ${code})`, refused: /^4\d\d$/.test(code) };
}

export function changeSettings(patch, { why, by, dir = S.storeDir() } = {}) {
  if (String(why ?? '').trim().length < C.WHY_MIN) throw new C.ExpectedStateError('invalid', 'say why (--why "…"): every watchdog settings change carries its reason');
  const f = wfiles(dir);
  const before = loadSettings(dir);
  const next = W.changeSettings(before, patch);
  const at = new Date().toISOString();
  writeJson(f.settings, { ...next, at, by: by || S.sender(), why: String(why).trim() });
  // axf-data: not data (host-local watchdog state beside the expected-state file, expected-state-watchdog@1: it must work when the data layer is the thing that broke)
  appendFileSync(f.log, `${JSON.stringify({ $axf: 'expected-state-watchdog-settings@1', at, by: by || S.sender(), why, before: pick(before), after: pick(next) })}\n`);
  return next;
}
const pick = (s) => Object.fromEntries(W.SETTING_KEYS.map((k) => [k, s[k]]));

/** Undo a park: allow the build (and its sessions), then put it back to the status it left. */
export async function restore(build, { why, by, env = process.env, dir = S.storeDir(env) } = {}) {
  const id = String(build ?? '').trim();
  if (!id) throw new C.ExpectedStateError('usage', 'restore <build> --why "…"');
  if (String(why ?? '').trim().length < C.WHY_MIN) throw new C.ExpectedStateError('invalid', 'say why (--why "…"): a restore puts a build the watchdog parked back to the status it left');
  const f = wfiles(dir);
  const parked = readJson(f.parked, {}) ?? {};
  const P2 = await import(pathToFileURL(join(S.ROOT, 'framework/core/pipeline-status.mjs')).href);
  const api = await storeApi(env);
  let err = ''; let to = '';
  api.withStore((s) => {
    const b = (s.builds ?? []).find((x) => x.id === id);
    if (!b) { err = 'not in the store'; return s; }
    if (b.status !== 'archived') { err = `not archived (${b.status})`; return s; }
    to = b.archivedFrom || parked[id]?.from || '';
    if (!to) { err = 'no record of the status it was parked from'; return s; }
    if (b.flow === P2.FLOW) { const t = P2.transition(b, to, { by: W.BY, why: `restored: ${why}` }); if (!t.ok) { err = t.why; return s; } Object.assign(b, t.rec, { status: to }); }
    else { b.status = to; delete b.archivedFrom; }
    return s;
  }, { by: W.BY, action: 'restore' });
  if (err) throw new C.ExpectedStateError('not_found', `${id}: ${err}`);
  // build-id@1: no list to put it back on. An open build may run because it is one (its id, not complete)
  delete parked[id]; writeJson(f.parked, parked);
  // axf-data: not data (host-local watchdog state beside the expected-state file, expected-state-watchdog@1: it must work when the data layer is the thing that broke)
  appendFileSync(f.log, `${JSON.stringify({ $axf: 'expected-state-watchdog-restore@1', at: new Date().toISOString(), build: id, to, by: by || S.sender(), why })}\n`);
  return { build: id, status: to };
}

export function status({ dir = S.storeDir() } = {}) {
  const f = wfiles(dir);
  return { $axf: W.SCHEMA, settings: loadSettings(dir), last: readJson(f.last, null), parked: readJson(f.parked, {}) ?? {}, blocks: RC.openBlocks(loadBlocks(dir)), files: f };
}

export function log({ dir = S.storeDir(), limit = 20 } = {}) {
  if (!existsSync(wfiles(dir).log)) return [];
  return readFileSync(wfiles(dir).log, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse().slice(0, Math.max(1, Number(limit) || 20));
}

// ---------------------------------------------------------------- CLI

export async function main(argv, env = process.env) {
  const [cmd = 'status', ...rest] = argv;
  const flag = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : undefined; };
  const has = (n) => rest.includes(n);
  const json = has('--json');
  const say = (o, text) => { console.log(json ? JSON.stringify(o, null, 1) : text); };
  if (cmd === 'api') { // the console routes: one JSON request on stdin, one JSON answer (as expected-state.mjs api)
    const op = rest[0];
    let input = {}; try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { /* empty */ }
    const ok = (o) => { console.log(JSON.stringify({ ok: true, ...o })); return 0; };
    try {
      if (op === 'status') return ok(status());
      if (op === 'log') return ok({ log: log({ limit: input.limit }) });
      if (op === 'settings') return ok({ settings: changeSettings(Object.fromEntries(Object.entries(input).filter(([k]) => W.SETTING_KEYS.includes(k))), { why: input.why, by: input.by }) });
      if (op === 'restore') return ok(await restore(input.build, { why: input.why, by: input.by, env }));
      if (op === 'blocks') { const doc = loadBlocks(); return ok({ blocks: input.all ? Object.values(doc.blocks) : RC.openBlocks(doc) }); }
      if (op === 'clear') { try { return ok(clearBlocks(input.what, { why: input.why, by: input.by })); } catch (e) { throw new C.ExpectedStateError(e.code || 'invalid', e.message); } }
      throw new C.ExpectedStateError('usage', `unknown watchdog api op "${op}" (status, log, settings, restore, blocks, clear)`);
    } catch (e) {
      if (!(e instanceof C.ExpectedStateError)) throw e;
      console.log(JSON.stringify({ ok: false, code: e.code, message: e.message })); return e.code === 'usage' || e.code === 'invalid' ? 2 : 3;
    }
  }
  try {
    if (cmd === 'run') {
      const r = await pass({ trigger: flag('--trigger') || 'manual', dryRun: has('--dry-run') ? true : null, env });
      say(r, r.skipped ? `skipped: ${r.skipped}` : [`${r.dryRun ? 'dry run' : 'pass'} (${r.trigger}, expected-state rev ${r.rev}): ${r.counts.sessions} axf sessions, ${r.counts.processes} claude -p, ${r.counts.active} active builds, store ${r.store?.actual ?? '?'}`, ...(r.lines.length ? r.lines.map((l) => `  ${l}`) : ['  everything running is on the list'])].join('\n'));
      return 0;
    }
    if (cmd === 'status') { const s = status(); say(s, [`watchdog ${s.settings.enabled ? 'on' : 'off'}${s.settings.dryRun ? ' · dry run' : ''} · every ${s.settings.intervalMin} min · grace ${s.settings.graceSec} s · FYI ${s.settings.notify ? 'on' : 'off'}`, s.last ? `last pass ${s.last.at} (${s.last.trigger}${s.last.dryRun ? ', dry run' : ''}): ${s.last.lines?.length ? s.last.lines.join(' | ') : 'all on the list'}` : 'no pass yet', `parked: ${Object.keys(s.parked).join(', ') || 'none'}`].join('\n')); return 0; }
    if (cmd === 'log') { const l = log({ limit: flag('--limit') }); say(l, l.map((r) => `${r.at} ${r.trigger ?? r.$axf}${r.dryRun ? ' (dry run)' : ''}: ${(r.lines ?? [r.why ?? '']).join(' | ')}`).join('\n') || 'nothing logged yet'); return 0; }
    if (cmd === 'settings') {
      const patch = {};
      if (flag('--enabled') !== undefined) patch.enabled = flag('--enabled');
      if (flag('--dry-run') !== undefined) patch.dryRun = flag('--dry-run');
      if (flag('--interval') !== undefined) patch.intervalMin = flag('--interval');
      if (flag('--grace') !== undefined) patch.graceSec = flag('--grace');
      if (flag('--notify') !== undefined) patch.notify = flag('--notify');
      if (!Object.keys(patch).length) { const s = loadSettings(); say(s, JSON.stringify(pick(s))); return 0; }
      const s = changeSettings(patch, { why: flag('--why'), by: flag('--by') });
      say(s, `watchdog settings: ${JSON.stringify(pick(s))}`); return 0;
    }
    if (cmd === 'restore') { const r = await restore(rest.find((x) => !x.startsWith('--') && x !== flag('--why') && x !== flag('--by')), { why: flag('--why'), by: flag('--by'), env }); say(r, `restored ${r.build} → ${r.status} (and on the expected-state list)`); return 0; }
    if (cmd === 'blocks') { const doc = loadBlocks(); const l = has('--all') ? Object.values(doc.blocks) : RC.openBlocks(doc); say({ blocks: l }, l.map(RC.blockLine).join('\n') || 'no launcher is blocked'); return 0; }
    if (cmd === 'clear') {
      const what = rest.find((x) => !x.startsWith('--') && x !== flag('--why') && x !== flag('--by'));
      let r; try { r = clearBlocks(what, { why: flag('--why'), by: flag('--by') }); } catch (e) { throw new C.ExpectedStateError(e.code || 'invalid', e.message); }
      say(r, `cleared ${r.cleared.join(', ')}: that launcher may start it again`); return 0;
    }
    if (cmd === 'gate') {
      const g = await gate({ pid: Number(flag('--pid')) || process.ppid, session: flag('--session') || '', build: flag('--build') || '', env });
      if (g.blocked) { say(g, `refused: ${g.launcher.key} may not start ${g.thing} again: the watchdog stopped it ${g.blocked.count}× (block ${g.blocked.id}${g.blocked.fix?.build ? `, fix build ${g.blocked.fix.build}` : ''}); clear: node deploy/expected-state/watchdog.mjs clear ${g.blocked.id} --why "…"`); return 3; }
      if (g.closed) { say(g, `refused: ${flag('--session') ? `session ${flag('--session')}` : g.thing} may not start: ${g.closed.why} (a session runs only for a build with a build ID that is not complete)`); return 3; }
      say(g, g.launcher.key); return 0;
    }
    console.error('usage: watchdog.mjs run|status|log|settings|restore|blocks|clear|gate (see the header)'); return 2;
  } catch (e) {
    if (e instanceof C.ExpectedStateError) { console.error(`watchdog: ${e.message}`); return e.code === 'usage' || e.code === 'invalid' ? 2 : 3; }
    throw e;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e?.stack ?? e); process.exitCode = 1; });
}
