/**
 * services.mjs — the pipeline's services as the VPS runs them (the `services` section of pipeline-snapshot@1).
 *
 * The lander, the watchdogs, the orchestrator tick, the overnight check-in, the gate drill, and every other axf timer
 * or cron job on the host: each with its state, its last run and result, its next run, where its settings are, and
 * the tail of its log. Read-only: systemctl show / list-timers, journalctl, the cron files and the log files are read;
 * nothing is started, stopped or changed here.
 *
 *   servicesNow(env, now) → [service]
 *   service = { id, label, about, kind: 'timer' | 'cron', unit, known,
 *               state: running | on | off | failed | missing | unknown, enabled: true | false | null,
 *               schedule, lastRun: { at, result: ok | failed | running | unknown, exit } | null, nextRun,
 *               settings: { cli, address, rest } | null, log: { source, lines: [text…] }, extra: { … } }
 *
 * KNOWN names the services the pipeline is made of (label, what it does, where its settings and log are). Every other
 * `axf-*` timer or cron job found on the host is listed too, under its unit name: a new one shows up by itself.
 * Test seams: AXF_SYSTEMCTL / AXF_JOURNALCTL (other binaries), AXF_SYSTEMD_DIR, AXF_CRON_DIR, AXF_LOG_DIR.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const mod = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);
export const LOG_LINES = 8;
const CARD = (id) => `view:pipeline/tab:pipeline.view=services/panel:service.${id}`;

/**
 * The services the pipeline is made of, in the order the Services view shows them. `unit` = a systemd timer + service
 * of that name, `cron` = a file in /etc/cron.d. `log` = its log file (else the unit's journal). `settings` = how its
 * settings are reached without the UI (cli), on the screen (address) and over REST (rest).
 */
export const KNOWN = Object.freeze([
  { id: 'lander', label: 'Lander', unit: 'axf-lander', log: 'axf-lander.log', about: 'Lands finished builds one at a time: one PR, main pulled in, CI once, merge.',
    settings: { cli: 'node deploy/lander/settings.mjs get', address: CARD('lander'), rest: 'GET /api/plugins/build-orchestrator/lander-settings' } }, // axf-plugin:build-orchestrator
  { id: 'orchestrator-tick', label: 'Orchestrator tick', cron: 'axf-orchestrator-tick', log: 'axf-orchestrator-tick.log', about: 'The dispatcher: splits builds, gives one the active place, sends steps to slots.',
    settings: { cli: 'node apps/console-web/plugins/build-orchestrator/pipeline.mjs settings', address: 'view:settings/tab:settings.tabs=plugins/subtab:settings.subtabs=build-orchestrator', rest: 'GET /api/plugins/build-orchestrator/pipeline/settings' } }, // axf-plugin:build-orchestrator
  { id: 'expected-state-watchdog', label: 'VPS watchdog', unit: 'axf-expected-state-watchdog', about: 'Stops sessions and claude processes that belong to no open build; flags missing infrastructure.',
    settings: { cli: 'node deploy/expected-state/watchdog.mjs status', address: 'view:expected-state', rest: 'GET /api/plugins/build-orchestrator/expected-state/watchdog' } }, // axf-plugin:build-orchestrator
  { id: 'expected-state-guard', label: 'VPS guard', unit: 'axf-expected-state-guard', about: 'Keeps the watchdog up and watches disk, load and the console.',
    settings: { cli: 'node deploy/expected-state/guard.mjs status', address: 'view:expected-state', rest: 'GET /api/plugins/build-orchestrator/expected-state/guard' } }, // axf-plugin:build-orchestrator
  { id: 'watchdog-l2', label: 'Pipeline watchdog', cron: 'axf-watchdog-l2', log: 'axf-watchdog-l2.log', about: 'Stuck statuses, dead sessions and usage limits: failed and retried forward.', settings: null },
  { id: 'watchdog-l3', label: 'Pipeline watchdog (layer 3)', unit: 'axf-watchdog-l3', about: 'Watches the watchdog: a layer 2 that stopped running is restarted.', settings: null },
  { id: 'build-watchdog', label: 'Recovery watchdog', cron: 'axf-build-watchdog', log: 'axf-build-watchdog.log', about: 'Rows left on a list after their PR merged or closed are cleaned. Build sessions are the pipeline watchdog\'s.',
    settings: { cli: 'node apps/console-web/plugins/build-orchestrator/watchdog.mjs settings', address: 'view:settings/tab:settings.tabs=plugins/subtab:settings.subtabs=build-orchestrator', rest: 'GET /api/plugins/build-orchestrator/recovery-watchdog/settings' } }, // axf-plugin:build-orchestrator
  { id: 'watchdog-audits', label: 'Watchdog audits', cron: 'axf-watchdog-audits', log: 'axf-watchdog-audits.log', about: 'Twice an hour: the slower consistency checks.', settings: null },
  { id: 'check-in', label: 'Overnight check-in', unit: 'claude-loop', about: 'A headless Claude session that checks the pipeline and repairs what it can. It never queues a build.',
    settings: { cli: 'node deploy/claude-loop/loop.mjs get', address: CARD('check-in'), rest: 'GET /api/plugins/build-orchestrator/check-in' } }, // axf-plugin:build-orchestrator
  { id: 'gate-drill', label: 'Gate drill', unit: 'axf-gate-drill', log: 'axf-gate-drill.log', about: 'Every night: each gate is proved in a sandbox; a miss alerts the phone.',
    settings: { cli: 'node deploy/gate-drill/drill.mjs last', address: CARD('gate-drill'), rest: 'GET /api/plugins/build-orchestrator/gate-drill' } }, // axf-plugin:build-orchestrator
  { id: 'pipeline-status', label: 'Pipeline status', unit: 'axf-pipeline-status', about: 'Writes this snapshot every minute.', settings: null },
  { id: 'reaper', label: 'Reaper', cron: 'axf-reaper', log: 'axf-reaper.log', about: 'Removes finished sessions, stale slots and leftover test processes.',
    settings: { cli: 'node framework/cli/reaper.mjs settings', address: '', rest: '' } },
  { id: 'tmux-keepalive', label: 'tmux keepalive', unit: 'tmux-keepalive', about: 'Keeps the always-on tmux server up in its own scope.', settings: null },
].map((s) => Object.freeze({ ...s, settings: s.settings ? Object.freeze(s.settings) : null })));

/** Unit and cron names that are the pipeline's: everything `axf-*`, plus the two that are not named that way. */
export const OURS = /^(axf-[\w.@-]+|claude-loop|tmux-keepalive)$/;

// ------------------------------------------------------------------ pure parts

/** "Tue 2026-12-01 23:39:51 UTC" (systemd's timestamp) → ISO, '' when it is empty, "n/a" or unreadable. */
export function parseSystemdTime(text) {
  const m = /(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.\d+)? ?(UTC|GMT)?/.exec(str(text, 80));
  if (!m) return '';
  const t = Date.parse(`${m[1]}T${m[2]}Z`);
  return Number.isFinite(t) ? new Date(t).toISOString() : '';
}
/** `systemctl show` output (Key=Value lines) → { Key: Value }. */
export const parseShow = (text) => Object.fromEntries(str(text, 1e5).split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));

/**
 * The next run of a cron line's schedule after `now`, for the simple shapes the host uses: every minute, every N
 * minutes, fixed minutes of every hour, one time of day. '' for anything else (not guessed).
 */
export function cronNext(expr, now = Date.now()) {
  const f = str(expr, 80).trim().split(/\s+/);
  if (f.length < 5 || f.slice(2, 5).some((x) => x !== '*')) return '';
  const [min, hour] = f;
  const base = new Date(now); base.setUTCSeconds(0, 0);
  const minutes = min === '*' ? null : /^\*\/(\d+)$/.test(min) ? Array.from({ length: 60 }, (_, i) => i).filter((i) => i % Number(min.slice(2)) === 0) : /^\d+(,\d+)*$/.test(min) ? min.split(',').map(Number) : undefined;
  if (minutes === undefined || (minutes && minutes.some((x) => x > 59))) return '';
  const hours = hour === '*' ? null : /^\d+$/.test(hour) ? [Number(hour)] : undefined;
  if (hours === undefined) return '';
  for (let i = 1; i <= 24 * 60 + 1; i++) {
    const t = new Date(base.getTime() + i * 60e3);
    if ((!minutes || minutes.includes(t.getUTCMinutes())) && (!hours || hours.includes(t.getUTCHours()))) return t.toISOString();
  }
  return '';
}
/** A cron file's text → { schedule, command, log } of its (first) job line. */
export function parseCron(text) {
  for (const line of str(text, 20000).split('\n')) {
    const l = line.trim();
    if (!l || l.startsWith('#') || /^[A-Z_]+=/.test(l)) continue;
    const f = l.split(/\s+/);
    if (f.length < 7) continue;
    const command = f.slice(6).join(' ');
    return { schedule: f.slice(0, 5).join(' '), command: str(command, 400), log: />>\s*(\S+\.log)\b/.exec(command)?.[1] ?? '' };
  }
  return null;
}
const SCHEDULE_WORDS = [[/^\* \* \* \* \*$/, 'every minute'], [/^\*\/(\d+) \* \* \* \*$/, (m) => `every ${m[1]} minutes`], [/^(\d+(?:,\d+)+) \* \* \* \*$/, (m) => `at :${m[1].split(',').map((x) => x.padStart(2, '0')).join(' and :')} every hour`], [/^(\d+) (\d+) \* \* \*$/, (m) => `every day at ${m[2].padStart(2, '0')}:${m[1].padStart(2, '0')} UTC`]];
export const scheduleWords = (expr) => { for (const [re, w] of SCHEDULE_WORDS) { const m = re.exec(str(expr, 80).trim()); if (m) return typeof w === 'function' ? w(m) : w; } return str(expr, 80); };

/**
 * A timer's state from what systemctl shows: `timer` = the .timer unit's properties, `service` = the .service's.
 * running (the service is at work now) > failed (its last run failed) > on (the timer is enabled and waiting) > off.
 */
export function timerState(timer, service) {
  if (!timer || timer.LoadState === 'not-found' || (!timer.UnitFileState && !timer.ActiveState)) return 'missing';
  if (['activating', 'active', 'reloading'].includes(service?.ActiveState)) return 'running';
  if (service?.Result && service.Result !== 'success') return 'failed';
  if (timer.ActiveState === 'active') return 'on';
  return timer.UnitFileState === 'enabled' || timer.ActiveState === 'inactive' || timer.UnitFileState === 'disabled' ? 'off' : 'unknown';
}

// ------------------------------------------------------------------ reading the host

const tailFile = (file, n = LOG_LINES) => {
  try {
    const st = statSync(file); const size = Math.min(st.size, 16384);
    const buf = readFileSync(file).subarray(st.size - size);
    return { lines: buf.toString('utf8').split('\n').map((l) => l.replace(/\x1b\[[0-9;]*m/g, '').trimEnd()).filter(Boolean).slice(-n).map((l) => str(l, 300)), mtime: st.mtime.toISOString() };
  } catch { return null; }
};

/** Every service on this host. `env` names the binaries and folders (the test seams above). */
export async function servicesNow(env = process.env, now = Date.now()) {
  const sc = env.AXF_SYSTEMCTL || 'systemctl'; const jc = env.AXF_JOURNALCTL || 'journalctl';
  const sd = env.AXF_SYSTEMD_DIR || '/etc/systemd/system'; const cronDir = env.AXF_CRON_DIR || '/etc/cron.d'; const logDir = env.AXF_LOG_DIR || '/var/log';
  const sh = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 15e3 }); return r.error ? null : { code: r.status, out: str(r.stdout, 1e5) }; };
  const hasSystemd = sh(sc, ['--version']) !== null;
  const timersOnDisk = (() => { try { return readdirSync(sd).filter((f) => f.endsWith('.timer')).map((f) => f.slice(0, -6)).filter((u) => OURS.test(u)); } catch { return []; } })();
  const cronsOnDisk = (() => { try { return readdirSync(cronDir).filter((f) => OURS.test(f)); } catch { return []; } })();
  const known = new Map(); for (const k of KNOWN) known.set(k.unit ? `timer:${k.unit}` : `cron:${k.cron}`, k);
  const wanted = [...KNOWN.map((k) => (k.unit ? { kind: 'timer', name: k.unit } : { kind: 'cron', name: k.cron })),
    ...timersOnDisk.filter((u) => !known.has(`timer:${u}`)).sort().map((u) => ({ kind: 'timer', name: u })),
    ...cronsOnDisk.filter((c) => !known.has(`cron:${c}`)).sort().map((c) => ({ kind: 'cron', name: c }))];
  const out = [];
  for (const w of wanted) {
    const k = known.get(`${w.kind}:${w.name}`) ?? null;
    const base = { id: k?.id ?? w.name, label: k?.label ?? w.name, about: k?.about ?? '', kind: w.kind, unit: w.kind === 'timer' ? `${w.name}.timer` : `cron:${w.name}`, known: !!k, settings: k?.settings ?? null, extra: {} };
    const logFile = k?.log ? join(logDir, k.log) : '';
    if (w.kind === 'timer') {
      if (!hasSystemd) { out.push({ ...base, state: 'unknown', enabled: null, schedule: '', lastRun: null, nextRun: '', log: { source: '', lines: [] } }); continue; }
      const t = parseShow(sh(sc, ['show', `${w.name}.timer`, '-p', 'LoadState,ActiveState,UnitFileState,LastTriggerUSec,NextElapseUSecRealtime,Description'])?.out);
      const s = parseShow(sh(sc, ['show', `${w.name}.service`, '-p', 'ActiveState,Result,ExecMainStatus,ExecMainStartTimestamp,ExecMainExitTimestamp'])?.out);
      const state = timerState(t, s);
      const startedAt = parseSystemdTime(s.ExecMainStartTimestamp) || parseSystemdTime(t.LastTriggerUSec);
      const running = state === 'running';
      const lastRun = startedAt ? { at: startedAt, result: running ? 'running' : s.Result === 'success' && String(s.ExecMainStatus ?? '0') === '0' ? 'ok' : s.Result ? 'failed' : 'unknown', exit: Number.isFinite(Number(s.ExecMainStatus)) ? Number(s.ExecMainStatus) : null } : null;
      // a calendar timer says its next run itself; a "every N after the last run" timer only in list-timers
      let nextRun = parseSystemdTime(t.NextElapseUSecRealtime);
      if (!nextRun && state !== 'missing') nextRun = parseSystemdTime(sh(sc, ['list-timers', `${w.name}.timer`, '--no-legend', '--all'])?.out.split('\n')[0] ?? '');
      const tail = logFile ? tailFile(logFile) : null;
      const journal = tail ? null : sh(jc, ['-u', `${w.name}.service`, '-n', String(LOG_LINES), '--no-pager', '-o', 'cat']);
      out.push({ ...base, state, enabled: state === 'missing' ? null : t.UnitFileState === 'enabled', schedule: str(t.Description, 120), lastRun, nextRun,
        log: tail ? { source: logFile, lines: tail.lines } : { source: journal ? `journalctl -u ${w.name}.service` : '', lines: journal && journal.code === 0 ? journal.out.split('\n').map((l) => l.trimEnd()).filter(Boolean).slice(-LOG_LINES).map((l) => str(l, 300)) : [] } });
      continue;
    }
    // a cron job: its file says the schedule and (usually) its log; the log's last write is its last run
    let text = ''; try { text = readFileSync(join(cronDir, w.name), 'utf8'); } catch { text = ''; }
    const job = text ? parseCron(text) : null;
    const file = logFile || job?.log || '';
    const tail = file ? tailFile(file) : null;
    out.push({ ...base, state: !text ? 'missing' : job ? 'on' : 'off', enabled: !text ? null : !!job, schedule: job ? scheduleWords(job.schedule) : '',
      lastRun: tail ? { at: tail.mtime, result: 'unknown', exit: null } : null, nextRun: job ? cronNext(job.schedule, now) : '',
      log: { source: file, lines: tail?.lines ?? [] } });
  }
  await addExtras(out, env);
  return out;
}

/** What only the service itself knows: the lander's switch and pause, the check-in's switch, the drill's last result. */
async function addExtras(list, env) {
  const by = new Map(list.map((s) => [s.id, s]));
  const part = async (id, fn) => { const s = by.get(id); if (!s) return; try { Object.assign(s.extra, await fn()); } catch { /* the service still shows without it */ } };
  await part('lander', async () => {
    const LS = await mod('deploy/lander/settings.mjs'); const cfg = LS.load(env).settings;
    let paused = false; try { paused = JSON.parse(readFileSync(join(LS.dataDir(env), 'control.json'), 'utf8')).paused === true; } catch { paused = false; }
    return { switch: cfg.enabled ? 'on' : 'off', paused, sizeCapLines: cfg.sizeCapLines };
  });
  await part('check-in', async () => { const L = await mod('deploy/claude-loop/loop.mjs'); const s = L.load(env); return { switch: s.checkinOn ? 'on' : 'off', everyMin: s.everyMin, model: s.claudeModel, account: s.claudeAccount }; });
  await part('gate-drill', async () => { const D = await mod('deploy/gate-drill/drill.mjs'); const r = D.lastRun(env); return r.ran ? { lastOk: r.ok === true, caught: r.caught, total: r.total, missed: (r.gates ?? []).filter((g) => !g.caught).map((g) => g.id), at: r.at } : { lastOk: null }; });
  // a service whose own switch is off is "off" whatever its timer says; a drill that missed a gate is "failed"
  for (const s of list) {
    if (s.extra.switch === 'off' && ['on', 'running'].includes(s.state)) s.state = 'off';
    if (s.extra.paused === true && s.state === 'on') s.state = 'off';
    if (s.id === 'gate-drill' && s.extra.lastOk === false && s.state === 'on') s.state = 'failed';
  }
}

/** A few plain lines per service (the CLI and voice). */
export function serviceLines(list) {
  const when = (iso) => (iso ? iso.slice(5, 16).replace('T', ' ') : '');
  return (list ?? []).map((s) => `${s.label.padEnd(26)} ${s.state.padEnd(8)}${s.lastRun ? ` last ${when(s.lastRun.at)} ${s.lastRun.result}` : ' never ran'}${s.nextRun ? ` · next ${when(s.nextRun)}` : ''}${s.schedule ? ` · ${s.schedule}` : ''}`);
}
