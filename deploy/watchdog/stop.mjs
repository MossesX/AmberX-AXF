/**
 * The pipeline's stop state, read (never written) for the starters that act on their own: the layer-2 and layer-3
 * watchdogs, the schedule installer and the fix-forward starter (framework/cli/main-hold.mjs).
 *
 * There is no stop flag of its own. A stop is what the pipeline's switches already record:
 *   a service switched off    deploy/pipeline-status/service-act.mjs (`axf pipeline service <id> off`, the Services
 *                             view, REST, MCP, voice): a cron job's lines carry the off mark, a timer is disabled, the
 *                             lander's `enabled` setting is false, and the switch is a line in the switch journal
 *   a service stopped by hand a cron file whose job lines are all commented out, a timer that is disabled or stopped,
 *                             a paused lander (deploy/lander/run.mjs pause)
 *   a stopped build           its hold on the build's own row (pipeline-status.mjs isHeld): deploy/watchdog/core.mjs
 *                             skips those builds one by one; nothing here repeats that
 *
 * The pipeline is stopped while its dispatcher (the orchestrator tick) is off: nothing is split, activated or sent to
 * a slot, so nothing else creates, starts, retries or relaunches work either. Each watcher also honours its own
 * switch and never turns another one back on.
 *
 *   serviceOff(id, { env })                  → { off, id, why, at, by }
 *   pipelineStop({ env, lander })            → { stopped, why, service, at, by }   (`lander: true` counts an off or
 *                                              paused lander too: a fix-forward that cannot land is not started)
 *   stopLine(who, stop)                      → the one line a starter logs instead of acting
 *
 * A scratch run (a test's own store, hold file or facts) never reads the host: it reads only the folders its
 * environment names (AXF_WATCHDOG2_CRON_DIR or AXF_CRON_DIR, AXF_PIPELINE_STATUS_DIR, AXF_LANDER_DIR).
 */
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { lastSwitch } from '../pipeline-status/paths.mjs';
import { KNOWN } from '../pipeline-status/services.mjs';
import { OFF_MARK } from '../pipeline-status/service-act.mjs';

/** The service whose switch stops the pipeline: the dispatcher. */
export const DISPATCHER = 'orchestrator-tick';
export const LANDER = 'lander';

const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const scratch = (env) => !!(env.AXF_WATCHDOG2_STORE || env.AXF_WATCHDOG2_L3_FACTS || env.AXF_MAIN_HOLD_FILE || env.AXF_MAIN_HOLD_CI || env.AXF_DATA_DIR === 'off');
const cronDirOf = (env) => env.AXF_WATCHDOG2_CRON_DIR || env.AXF_CRON_DIR || (scratch(env) ? '' : '/etc/cron.d');
const landerDirOf = (env) => env.AXF_LANDER_DIR || (scratch(env) ? '' : join(env.AXF_CONSOLE_ROOT || '/opt/axf', '.axf-console', 'lander'));
const journalOn = (env) => !!env.AXF_PIPELINE_STATUS_DIR || !scratch(env);
const systemdOn = (env) => !scratch(env) && env.AXF_WATCHDOG2_NO_SYSTEMCTL !== '1' && existsSync('/run/systemd/system');

/** A cron file's job lines: { live, off } counts (comments, blank lines and VAR= lines are not jobs). Pure. */
export function cronJobs(text) {
  let live = 0; let off = 0;
  for (const raw of str(text, 1e6).split('\n')) {
    const marked = raw.startsWith(OFF_MARK);
    const l = (marked ? raw.slice(OFF_MARK.length) : raw).trim();
    const body = !marked && l.startsWith('#') ? l.replace(/^#+\s*/, '') : l;
    if (!body || /^[A-Z_]+=/.test(body) || body.split(/\s+/).length < 7 || !/^[\d*@]/.test(body)) continue;
    if (marked || l.startsWith('#')) off += 1; else live += 1;
  }
  return { live, off };
}
/** Is a cron file switched off: it has job lines and every one is commented out? Pure. */
export const cronIsOff = (text) => { const j = cronJobs(text); return j.off > 0 && j.live === 0; };
/** The same file text with its job lines switched off (the switch's own mark). Pure. */
export const cronOffText = (text) => str(text, 1e6).split('\n').map((line) => { const j = cronJobs(line); return j.live ? `${OFF_MARK}${line}` : line; }).join('\n');

function timerOff(unit, env) {
  if (!systemdOn(env)) return '';
  const r = spawnSync(env.AXF_SYSTEMCTL || 'systemctl', ['show', `${unit}.timer`, '-p', 'LoadState', '-p', 'UnitFileState', '-p', 'ActiveState'], { encoding: 'utf8', timeout: 15000 });
  if (r.error || r.status !== 0) return '';
  const p = Object.fromEntries(String(r.stdout || '').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
  if (p.LoadState !== 'loaded') return '';
  if (p.UnitFileState === 'disabled' || p.UnitFileState === 'masked') return `its timer is ${p.UnitFileState}`;
  return p.ActiveState === 'inactive' ? 'its timer is stopped' : '';
}

function landerOff(env) {
  const dir = landerDirOf(env);
  if (!dir) return '';
  const ctl = readJson(join(dir, 'control.json'));
  if (ctl?.paused === true) return `the lander is paused${ctl.pausedBy ? ` by ${str(ctl.pausedBy, 80)}` : ''}${ctl.why ? `: ${str(ctl.why, 160)}` : ''}`;
  return readJson(join(dir, 'config.json'))?.enabled === false ? 'the lander is switched off' : '';
}

/**
 * Is one pipeline service (an id of deploy/pipeline-status/services.mjs KNOWN) switched off or stopped by hand?
 * What the host shows wins over the journal: a cron file with a live job line, or a running timer, is on.
 * → { off, id, why, at, by }
 */
export function serviceOff(id, { env = process.env } = {}) {
  const k = KNOWN.find((x) => x.id === id || x.unit === id || x.cron === id) ?? { id, label: id };
  const last = journalOn(env) ? lastSwitch(k.id, env) : null;
  const sw = last?.action === 'off' ? last : null;
  const out = (why) => ({ off: !!why, id: k.id, why: why ? `${k.label} is off (${why})` : '', at: why ? str(sw?.at, 40) : '', by: why ? str(sw?.by, 80) : '' });
  const journal = sw ? `switched off${sw.by ? ` by ${str(sw.by, 80)}` : ''}${sw.at ? ` at ${str(sw.at, 40)}` : ''}` : '';
  if (k.id === LANDER) return out(landerOff(env) || journal);
  if (k.cron) {
    const dir = cronDirOf(env);
    let text = null; try { if (dir) text = readFileSync(join(dir, k.cron), 'utf8'); } catch { /* not installed here */ }
    if (text != null) return out(cronIsOff(text) ? journal || 'its cron job is commented out' : '');
    return out(journal);
  }
  if (k.unit && systemdOn(env)) { const t = timerOff(k.unit, env); return out(t ? journal || t : ''); }
  return out(journal);
}

/** Is the pipeline stopped? → { stopped, why, service, at, by } */
export function pipelineStop({ env = process.env, lander = false } = {}) {
  for (const id of lander ? [DISPATCHER, LANDER] : [DISPATCHER]) {
    const s = serviceOff(id, { env });
    if (s.off) return { stopped: true, why: s.why, service: s.id, at: s.at, by: s.by };
  }
  return { stopped: false, why: '', service: '', at: '', by: '' };
}

/** The one line a starter logs when it does nothing because of a stop. */
export const stopLine = (who, stop) => `${who}: the pipeline is stopped: ${stop?.why || 'a service is switched off'}. Nothing was created or started.`;
