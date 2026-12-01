#!/usr/bin/env node
/**
 * status.mjs — the pipeline status snapshot, made on the VPS (pipeline-snapshot@1, core.mjs in this folder).
 *
 * One snapshot of the whole pipeline: every build on its stage (Pending through Installed on the VPS), the agent slot
 * lanes, the active build, every gate with its state and last trip, what is held, stopped or failed and for how long,
 * and `generatedAt` so a reader can tell fresh from stale. This file gathers the facts (the builds store, the agent
 * slots, the main hold, the model triage log, the watchdog's rules, the VPS checkout for "installed") and hands them
 * to the pure core.
 *
 *   node deploy/pipeline-status/status.mjs [--json]         the snapshot now (plain lines without --json)
 *   node deploy/pipeline-status/status.mjs write [--json]   make it and keep it as the last snapshot (the host's timer,
 *                                                           every minute: what a console in a container reads)
 *   node deploy/pipeline-status/status.mjs last [--json]    the kept snapshot with its age (fresh or stale)
 *   node deploy/pipeline-status/status.mjs services [--json]   the services section alone (services.mjs): the lander, the
 *                                                           watchdogs, the orchestrator tick, the check-in, the gate
 *                                                           drill and every axf timer and cron job, read now
 *
 *   node deploy/pipeline-status/status.mjs events [--since <cursor>] [--limit n] [--build id] [--service s] [--json]
 *                                                           the activity feed (events.mjs): what happened, from the builds
 *                                                           journal, the lander log and the watchdog log
 *
 * The kept snapshot lives in the hub data folder the host and the console both see
 * (<projects>/amberx-axf/_data/pipeline-status/snapshot.json; AXF_PIPELINE_STATUS_DIR). REST: GET /api/pipeline/status.
 * A part that cannot be read (the slots, the hold, the store) is named in `missing`; the rest is still answered.
 * Read-only: nothing here changes a build, a slot or a setting.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as C from './core.mjs';
import * as S from './services.mjs';
import * as E from './events.mjs';

export { SCHEMA, STAGES, freshness, snapshotOf, summaryLines } from './core.mjs';
const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), '..', '..');
const mod = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);

/** Where the kept snapshot lives: the hub data folder the host and the console's container share. */
export function statusDir(env = process.env) {
  if (env.AXF_PIPELINE_STATUS_DIR) return resolve(env.AXF_PIPELINE_STATUS_DIR);
  const projects = env.AXHUB_PROJECTS_DIR || '/projects';
  return existsSync(join(projects, 'amberx-axf', '_data')) ? join(projects, 'amberx-axf', '_data', 'pipeline-status') : join(env.HOME || homedir(), '.axf', 'pipeline-status');
}
export const snapshotFile = (env = process.env) => join(statusDir(env), 'snapshot.json');
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
// axf-data: not data (a derived, host-local picture of the pipeline, rewritten every minute; the builds store is the data)
function writeJson(f, v) { mkdirSync(dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v)}\n`); renameSync(t, f); }

/**
 * "Is this landed build installed on the VPS": is its merge commit in the checkout the VPS runs (AXF_CONSOLE_ROOT,
 * default /opt/axf)? → (build) => true | false | null (no merge commit on record, or no checkout here to ask).
 */
export function installedCheck(env = process.env) {
  const dir = env.AXF_PIPELINE_STATUS_CHECKOUT || env.AXF_CONSOLE_ROOT || (existsSync('/opt/axf/.git') ? '/opt/axf' : '');
  if (!dir || !existsSync(join(dir, '.git'))) return () => null;
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8', timeout: 10e3 });
  if (head.status !== 0) return () => null;
  const seen = new Map();
  return (b) => {
    const sha = str(b?.landed?.sha || b?.landing?.lastMerge?.sha, 64);
    if (!/^[0-9a-f]{7,64}$/.test(sha)) return null;
    if (!seen.has(sha)) {
      const r = spawnSync('git', ['merge-base', '--is-ancestor', sha, 'HEAD'], { cwd: dir, encoding: 'utf8', timeout: 10e3 });
      seen.set(sha, r.status === 0 ? true : r.status === 1 ? false : null);   // 128: the checkout does not have the commit yet
    }
    return seen.get(sha);
  };
}

/** Everything the snapshot is made of, each part read on its own: one that fails is named in `missing`. */
export async function gather(env = process.env, now = Date.now()) {
  const missing = []; const facts = { host: hostname(), missing };
  const tryPart = async (what, fn, fallback) => { try { return await fn(); } catch (e) { missing.push(`${what}: ${str(e?.message || e, 160)}`); return fallback; } };
  const builds = await tryPart('the builds store', async () => (await mod('framework/cli/builds-store.mjs')).loadStore().builds ?? [], []);
  const slots = await tryPart('the agent slots', async () => (await mod('framework/cli/agent-slots.mjs')).status(), null);
  facts.hold = await tryPart('the main hold', async () => (await mod('framework/cli/main-hold.mjs')).readHold({ env }), null);
  facts.triage = await tryPart('the model triage log', async () => (await mod('framework/cli/model-triage.mjs')).decisions({ limit: 40 }), null);
  facts.issues = await tryPart('the watchdog rules', async () => (await mod('deploy/watchdog/core.mjs')).findIssues({ builds }, { now }), []);
  facts.installed = await tryPart('the VPS checkout', async () => installedCheck(env), () => null);
  // the services section: every timer and cron job of the pipeline, as this host runs them
  facts.services = await tryPart('the services', async () => S.servicesNow(env, now), null);
  return { builds, slots, facts };
}

/** The snapshot now. */
export async function snapshot(env = process.env, now = Date.now()) {
  const g = await gather(env, now);
  return C.snapshotOf({ ...g, now });
}

/** Make the snapshot and keep it (the host's timer). → the snapshot */
export async function writeSnapshot(env = process.env, now = Date.now()) {
  const s = await snapshot(env, now);
  writeJson(snapshotFile(env), s);
  // the lander log's tail goes along, so the console's activity feed can read it (events.mjs)
  try { E.mirrorLanderLog(env); } catch { /* the feed says the lander log is not readable */ }
  return s;
}

/**
 * The kept snapshot with its age: { ok, snapshot, fresh, ageSec, source: 'host-file' }. Before the first write:
 * { ok: false, why }. A stale one is still answered (the reader shows "last data hh:mm"), marked `fresh: false`.
 */
export function lastSnapshot(env = process.env, now = Date.now()) {
  const s = readJson(snapshotFile(env));
  if (!s || s.$axf !== C.SCHEMA) return { ok: false, why: `no pipeline status has been written yet (${snapshotFile(env)}): the VPS writes one every minute (axf-pipeline-status.timer)`, source: 'host-file' };
  return { ok: true, snapshot: s, ...C.freshness(s, now), source: 'host-file' };
}

async function main(argv) {
  const json = argv.includes('--json');
  const valued = new Set(['--since', '--limit', '--build', '--service', '--source']);
  const [cmd = 'show'] = argv.filter((a, i) => !a.startsWith('--') && !valued.has(argv[i - 1]));
  const print = (o, text) => console.log(json ? JSON.stringify(o) : text);
  if (cmd === 'show') { const s = await snapshot(); return print({ ok: true, snapshot: s, fresh: true, ageSec: 0, source: 'live' }, C.summaryLines(s).join('\n')); }
  if (cmd === 'write') { const s = await writeSnapshot(); return print({ ok: true, snapshot: s, fresh: true, ageSec: 0, source: 'live', file: snapshotFile() }, `written ${snapshotFile()}\n${C.summaryLines(s).slice(0, 3).join('\n')}`); }
  if (cmd === 'services') { const list = await S.servicesNow(); return print({ ok: true, services: list, generatedAt: new Date().toISOString() }, S.serviceLines(list).join('\n')); }
  if (cmd === 'events') {
    // the activity feed (events.mjs): events [--since <cursor>] [--limit n] [--build id] [--service s]
    const flag = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? str(argv[i + 1], 600) : ''; };
    const r = await E.eventsSince(flag('since'), { limit: Number(flag('limit')) || undefined, build: flag('build'), service: flag('service'), source: flag('source') });
    return print({ ok: true, ...r }, `${E.eventLines(r.events).join('\n') || 'nothing happened'}\n(cursor ${r.cursor})`);
  }
  if (cmd === 'last') {
    const r = lastSnapshot();
    if (!r.ok) process.exitCode = 1;
    return print(r, r.ok ? `${r.fresh ? 'fresh' : 'STALE'} (${r.ageSec} s old)\n${C.summaryLines(r.snapshot).join('\n')}` : r.why);
  }
  process.exitCode = 2; print({ ok: false, error: `unknown command "${cmd}"` }, 'usage: status.mjs [--json] | write | last | services | events [--since c] [--limit n] [--build id] [--service s]');
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) await main(process.argv.slice(2));
