#!/usr/bin/env node
/**
 * service-act.mjs — a pipeline service's switch: turn it on, turn it off, run it now.
 *
 * The Services view's buttons, REST (POST /api/pipeline/service/<id>), the MCP command pipeline-service-act, the CLI
 * (`axf pipeline service <id> on|off|run`) and voice all end here, so one rule decides what a switch does:
 *
 *   lander      on / off = the lander's own `enabled` setting (deploy/lander/settings.mjs, its one writer); on also
 *               lifts a pause. run = a landing pass now (run.mjs run --request)
 *   check-in    on / off / run = the check-in's own switch (deploy/claude-loop/loop.mjs on | off | run)
 *   a timer     on = systemctl enable --now <unit>.timer; off = systemctl disable --now <unit>.timer;
 *               run = systemctl start --no-block <unit>.service
 *   a cron job  on / off = its job lines in /etc/cron.d/<name> are uncommented / commented out (`#off# `);
 *               run = the job's own command, started now in the background
 *
 * Only the pipeline's own services are switched (services.mjs OURS: axf-*, claude-loop, tmux-keepalive). Off needs
 * `confirm` (it stops something the pipeline runs on). Every switch is one line in the journal next to the snapshot
 * (service-actions.jsonl), which the activity feed can read.
 *
 * The host does the switching. In the console's container there is no systemd and no cron: a switch for a timer or a
 * cron job is filed as a request in the shared hub data folder and the host does it within seconds
 * (axf-pipeline-service-request.path starts `service-act.mjs requests`). The lander's and the check-in's switches are
 * settings, so those are done at once from either side.
 *
 *   node deploy/pipeline-status/service-act.mjs <id> on|off|run [--yes] [--by who] [--json]
 *   node deploy/pipeline-status/service-act.mjs requests [--json]       (the host: do what the console asked for)
 *
 * Test seams: AXF_SYSTEMCTL, AXF_SYSTEMD_DIR, AXF_CRON_DIR, AXF_PIPELINE_STATUS_DIR, AXF_PIPELINE_STATUS_HOST (1 | 0),
 * AXF_SERVICE_ACT_SPAWN=off (a cron job's run-now is recorded, not started).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { KNOWN, OURS, parseCron } from './services.mjs';
import { statusDir } from './status.mjs';

const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), '..', '..');
const mod = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);
export const ACTIONS = Object.freeze(['on', 'off', 'run']);
export const CONFIRM_ACTIONS = Object.freeze(['off']);
export const OFF_MARK = '#off# ';

export class ActError extends Error { constructor(m, code = 'invalid') { super(m); this.code = code; } }
const paths = (env = process.env) => { const d = statusDir(env); return { dir: d, requests: join(d, 'service-requests'), log: join(d, 'service-actions.jsonl') }; };
const systemdDir = (env) => env.AXF_SYSTEMD_DIR || '/etc/systemd/system';
const cronDir = (env) => env.AXF_CRON_DIR || '/etc/cron.d';

/** Is this the VPS host (where the timers and cron jobs are)? AXF_PIPELINE_STATUS_HOST says so, else the status timer's unit file does. */
export function onHost(env = process.env) {
  if (env.AXF_PIPELINE_STATUS_HOST === '1') return true;
  if (env.AXF_PIPELINE_STATUS_HOST === '0') return false;
  return existsSync(join(systemdDir(env), 'axf-pipeline-status.timer'));
}

/**
 * The service an id names → { id, label, kind: 'own' | 'timer' | 'cron', name }. The id is a KNOWN id, or the unit /
 * cron name of one of the pipeline's own (OURS). Anything else is refused: this never switches another unit.
 */
export function target(id) {
  const want = str(id, 120).replace(/\.timer$/, '').replace(/^cron:/, '');
  const k = KNOWN.find((x) => x.id === want || x.unit === want || x.cron === want);
  if (k) return { id: k.id, label: k.label, kind: ['lander', 'check-in'].includes(k.id) ? 'own' : k.unit ? 'timer' : 'cron', name: k.unit || k.cron };
  if (!OURS.test(want)) throw new ActError(`no pipeline service "${str(id, 80)}" (the services: ${KNOWN.map((x) => x.id).join(', ')})`, 'not_found');
  return { id: want, label: want, kind: '', name: want };
}

/** Comment a cron file's job lines out (off) or back in (on). Pure. → { text, changed } */
export function cronSwitch(text, on) {
  let changed = 0;
  const out = str(text, 1e6).split('\n').map((line) => {
    if (on) { if (line.startsWith(OFF_MARK)) { changed += 1; return line.slice(OFF_MARK.length); } return line; }
    const l = line.trim();
    if (!l || l.startsWith('#') || /^[A-Z_]+=/.test(l) || l.split(/\s+/).length < 7) return line;
    changed += 1; return `${OFF_MARK}${line}`;
  }).join('\n');
  return { text: out, changed };
}

function record(entry, env) {
  const p = paths(env);
  // axf-data: not data (a host-local journal of switch presses beside the derived snapshot; trimmed by nobody, a line a press)
  try { mkdirSync(p.dir, { recursive: true }); appendFileSync(p.log, `${JSON.stringify(entry)}\n`); } catch { /* the switch still happened */ }
}
/** The last switches, oldest first (the activity feed and the tests read this). */
export function recent(env = process.env, n = 50) {
  try { return readFileSync(paths(env).log, 'utf8').split('\n').filter(Boolean).slice(-n).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
}

const node = (rel, args, env, timeout = 60e3) => {
  const r = spawnSync(process.execPath, [join(ROOT, rel), ...args, '--json'], { encoding: 'utf8', timeout, env });
  let out = null; try { out = JSON.parse(str(r.stdout, 1e6).trim().split('\n').pop() || 'null'); } catch { out = null; }
  if (!out || out.ok === false || (r.status !== 0 && out.ok !== true)) throw new ActError(str(out?.error || out?.message || out?.note || r.stderr || r.error?.message || 'it did not answer', 300).trim() || 'it did not answer', 'failed');
  return out;
};

/** The lander's and the check-in's own switches: settings, done from either side of the host / container line. */
async function actOwn(t, action, { by, env }) {
  if (t.id === 'lander') {
    if (action === 'run') { node('deploy/lander/run.mjs', ['run', '--request', '--by', by], env); return 'The lander takes a landing pass now.'; }
    const LS = await mod('deploy/lander/settings.mjs');
    LS.save({ enabled: action === 'on' }, { by, e: env });
    if (action === 'on') { try { node('deploy/lander/run.mjs', ['resume', '--by', by], env); } catch { /* not paused, or no control file: the setting is what counts */ } }
    return action === 'on' ? 'The lander is on: it lands on its next tick.' : 'The lander is off: its timer still ticks and every tick does nothing.';
  }
  const r = node('deploy/claude-loop/loop.mjs', [action, '--by', by], env, 330e3);
  return action === 'run' ? str(r.say, 200) || 'A check-in starts now.' : `The overnight check-in is ${action}.`;
}

/** A timer or a cron job, on the host. */
function actHost(t, action, { env }) {
  const sc = env.AXF_SYSTEMCTL || 'systemctl';
  const isTimer = t.kind === 'timer' || (!t.kind && existsSync(join(systemdDir(env), `${t.name}.timer`)));
  if (isTimer) {
    const args = action === 'on' ? ['enable', '--now', `${t.name}.timer`] : action === 'off' ? ['disable', '--now', `${t.name}.timer`] : ['start', '--no-block', `${t.name}.service`];
    const r = spawnSync(sc, args, { encoding: 'utf8', timeout: 60e3 });
    if (r.error || r.status !== 0) throw new ActError(`systemctl ${args.join(' ')} failed: ${str(r.stderr || r.error?.message, 240).trim() || `exit ${r.status}`}`, 'failed');
    return action === 'run' ? `${t.label} is started now.` : `${t.label} is ${action}: its timer is ${action === 'on' ? 'enabled and running' : 'disabled and stopped'}.`;
  }
  const file = join(cronDir(env), t.name);
  let text = ''; try { text = readFileSync(file, 'utf8'); } catch { throw new ActError(`${t.label} is not installed on this host (no ${file})`, 'not_found'); }
  if (action === 'run') {
    const job = parseCron(cronSwitch(text, true).text);
    if (!job) throw new ActError(`${t.label} has no job line to run`, 'failed');
    // cron's own escapes: \% is a percent sign, a bare % ends the command
    const command = job.command.replace(/\\%/g, '\u0000').split('%')[0].replace(/\u0000/g, '%');
    if (env.AXF_SERVICE_ACT_SPAWN !== 'off') spawn('/bin/sh', ['-c', command], { detached: true, stdio: 'ignore', cwd: ROOT }).unref();
    return `${t.label} is started now.`;
  }
  const sw = cronSwitch(text, action === 'on');
  if (sw.changed) { const tmp = join(dirname(file), `.${t.name}.tmp`); writeFileSync(tmp, sw.text, { mode: 0o644 }); renameSync(tmp, file); }
  return sw.changed ? `${t.label} is ${action}: its cron job is ${action === 'on' ? 'back in' : 'commented out'}.` : `${t.label} was ${action} already.`;
}

/**
 * One switch. → { ok: true, id, action, say, requested? }; throws ActError (code: invalid | not_found | confirm |
 * failed) with the reason. `requested` = the moment a request was filed for the host (the console's container).
 */
export async function act(id, action, { by = 'cli', confirm = false, env = process.env, at = new Date().toISOString() } = {}) {
  if (!ACTIONS.includes(action)) throw new ActError(`action is one of ${ACTIONS.join(', ')}`);
  const t = target(id);
  if (CONFIRM_ACTIONS.includes(action) && confirm !== true) throw new ActError(`turning ${t.label} off stops something the pipeline runs on: say confirm (--yes)`, 'confirm');
  const who = str(by, 80) || 'cli';
  if (t.kind === 'own') {
    const say = await actOwn(t, action, { by: who, env });
    record({ at, id: t.id, action, by: who, say }, env);
    return { ok: true, id: t.id, action, say };
  }
  if (!onHost(env)) {
    const p = paths(env); mkdirSync(p.requests, { recursive: true });
    const file = join(p.requests, `${at.replace(/[^\d]/g, '')}-${process.pid}-${t.id}.json`);
    // axf-data: not data (a request file the host consumes within seconds)
    writeFileSync(`${file}.tmp`, `${JSON.stringify({ id: t.id, action, by: who, at })}\n`); renameSync(`${file}.tmp`, file);
    return { ok: true, id: t.id, action, requested: at, say: `Asked the VPS to ${action === 'run' ? `run ${t.label} now` : `turn ${t.label} ${action}`}: it does so within seconds.` };
  }
  const say = actHost(t, action, { env });
  record({ at, id: t.id, action, by: who, say }, env);
  return { ok: true, id: t.id, action, say };
}

/** The host: do every request the console filed, oldest first. A request that fails is recorded and removed too. → [{ id, action, ok, say }] */
export async function runRequests(env = process.env) {
  const p = paths(env);
  let files = []; try { files = readdirSync(p.requests).filter((f) => f.endsWith('.json')).sort(); } catch { files = []; }
  const done = [];
  for (const f of files) {
    const file = join(p.requests, f);
    let req = null; try { req = JSON.parse(readFileSync(file, 'utf8')); } catch { req = null; }
    try { unlinkSync(file); } catch { /* gone already */ }
    if (!req || typeof req !== 'object') continue;
    try { const r = await act(req.id, req.action, { by: str(req.by, 80) || 'console', confirm: true, env: { ...env, AXF_PIPELINE_STATUS_HOST: '1' } }); done.push({ id: r.id, action: r.action, ok: true, say: r.say }); } catch (e) {
      record({ at: new Date().toISOString(), id: str(req.id, 80), action: str(req.action, 10), by: str(req.by, 80), failed: str(e?.message ?? e, 300) }, env);
      done.push({ id: str(req.id, 80), action: str(req.action, 10), ok: false, say: str(e?.message ?? e, 300) });
    }
  }
  return done;
}

async function main(argv) {
  const json = argv.includes('--json');
  const print = (o, text) => console.log(json ? JSON.stringify(o) : text);
  const bi = argv.indexOf('--by'); const by = bi >= 0 ? str(argv[bi + 1], 80) : process.env.AXF_ACTOR || 'cli';
  const [a = '', b = ''] = argv.filter((x, i) => !x.startsWith('--') && !(bi >= 0 && i === bi + 1));
  if (a === 'requests') {
    const done = await runRequests();
    // the screen shows the new state at once, not at the next minute
    if (done.length) { try { const S = await import('./status.mjs'); await S.writeSnapshot(); } catch { /* the timer writes it within the minute */ } }
    return print({ ok: true, done }, done.map((d) => `${d.ok ? 'done' : 'FAILED'} ${d.id} ${d.action}: ${d.say}`).join('\n') || 'nothing was asked for');
  }
  try {
    if (!a || !b) throw new ActError('usage: service-act.mjs <id> on|off|run [--yes] [--by who] [--json] | requests');
    const r = await act(a, b, { by, confirm: argv.includes('--yes') });
    return print(r, r.say);
  } catch (e) {
    if (!(e instanceof ActError)) throw e;
    process.exitCode = e.code === 'failed' ? 1 : 2;
    return print({ ok: false, code: e.code, why: e.message }, e.message);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) await main(process.argv.slice(2));
