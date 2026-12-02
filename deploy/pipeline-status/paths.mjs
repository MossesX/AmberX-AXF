/**
 * paths.mjs — where the pipeline status keeps its files. Its own small file so a reader that only needs a path (the
 * VPS watchdog reading the service switch journal) does not load the snapshot code.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** The hub data folder the host and the console's container share (AXF_PIPELINE_STATUS_DIR overrides it). */
export function statusDir(env = process.env) {
  if (env.AXF_PIPELINE_STATUS_DIR) return resolve(env.AXF_PIPELINE_STATUS_DIR);
  const projects = env.AXHUB_PROJECTS_DIR || '/projects';
  return existsSync(join(projects, 'amberx-axf', '_data')) ? join(projects, 'amberx-axf', '_data', 'pipeline-status') : join(env.HOME || homedir(), '.axf', 'pipeline-status');
}
/** Service switch requests the console filed for the host, and the journal of every switch done. */
export const switchFiles = (env = process.env) => { const d = statusDir(env); return { dir: d, requests: join(d, 'service-requests'), log: join(d, 'service-actions.jsonl') }; };
/** The last switches, oldest first: [{ at, id, action, by, say | failed }]. */
export function recentSwitches(env = process.env, n = 50) {
  try { return readFileSync(switchFiles(env).log, 'utf8').split('\n').filter(Boolean).slice(-n).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
}
/** The last switch of one service that worked (its id as services.mjs names it), or null. */
export function lastSwitch(id, env = process.env) {
  return recentSwitches(env, 400).filter((x) => x.id === id && !x.failed && x.action !== 'run').pop() ?? null;
}
/**
 * Switch requests the host has not picked up after `afterSec`: [file name]. The host does a request within seconds
 * (axf-pipeline-service-request.path), so one that sits there means that unit is not installed or not running.
 */
export function waitingSwitches(env = process.env, now = Date.now(), afterSec = 120) {
  const dir = switchFiles(env).requests;
  try { return readdirSync(dir).filter((f) => f.endsWith('.json') && now - statSync(join(dir, f)).mtimeMs > afterSec * 1000).sort(); } catch { return []; }
}
/** The line a snapshot's `missing` carries for them, or ''. */
export function waitingSwitchesNote(env = process.env, now = Date.now()) {
  const w = waitingSwitches(env, now);
  return w.length ? `${w.length} service switch${w.length === 1 ? '' : 'es'} asked for on the console ${w.length === 1 ? 'has' : 'have'} not been done: the VPS is not picking them up (axf-pipeline-service-request.path; bash deploy/pipeline-status/install.sh puts it back)` : '';
}
