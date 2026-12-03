/**
 * The phone alert for a failed fix merge (lander: merge the original right after its fix lands).
 *
 * When a build's CI fix PR merges green the lander merges the original PR at once and runs a quick smoke test on main.
 * When that smoke test fails the lander reverts the merge on main, sets the build to `fix-merge-failed`, hands it to a
 * Fable fix build, and calls alertFixMergeFailed() here: ONE alert through the console's alert hub (POST /api/alerts),
 * which asks the notify registry (axf.notify@1) and pushes it to the phone through Phone Connect. It says in plain
 * words what broke (the failing smoke checks) and what was done (reverted, new status, the fix build).
 *
 * Declared as type `lander.fix-merge-failed` in the build orchestrator's notify.json (notify-types@1: source pipeline,
 * key prefix lander:fix-merge-failed:), so the Notifications panel controls it. The deep link is `row:<build>`.
 * The systems check keeps a banner item while a build sits in the status (health@1 check `fix-merge-failed`).
 *
 *   fixMergeAlert({ build, failedChecks, revertSha, fixBuild })            → the alert (pure)
 *   alertFixMergeFailed({ build, failedChecks, revertSha, fixBuild, send }) → { sent, key, alert, why? } (never throws)
 *
 * `send(alert)` overrides the console call (tests, a caller with its own route); truthy = sent.
 * AXF_LANDER_NOTIFY=off = nothing is sent.
 */
import { spawnSync } from 'node:child_process';

export const NOTIFY_TYPE = 'lander.fix-merge-failed';
export const ALERT_SOURCE = 'pipeline';
export const KEY_PREFIX = 'lander:fix-merge-failed:';
export const STATUS = 'fix-merge-failed';
/** Where the hub opens the alert when it cannot follow a row link itself. */
export const FALLBACK_LINK = 'view:build-orchestrator';
const MAX_CHECKS = 8;

const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).replace(/\s+/g, ' ').trim().slice(0, n);
const idOf = (v) => str(typeof v === 'object' && v ? v.id ?? v.build ?? '' : v, 120);

/** One failing smoke check as a plain line: "name: why". Takes a string or { name | id | check, why | detail | error | summary }. */
export function checkLine(c) {
  if (typeof c === 'string') return str(c, 200);
  if (!c || typeof c !== 'object') return '';
  const name = str(c.name ?? c.id ?? c.check ?? c.label, 80);
  const why = str(c.why ?? c.detail ?? c.error ?? c.summary, 160);
  return name && why ? `${name}: ${why}` : name || why;
}

/** The alert (pure). `build` and `fixBuild` are ids or { id, title }. */
export function fixMergeAlert({ build, failedChecks = [], revertSha = '', fixBuild = '' } = {}) {
  const id = idOf(build);
  const title = str(typeof build === 'object' && build ? build.title : '', 120) || id;
  const fix = idOf(fixBuild);
  const sha = str(revertSha, 40);
  const lines = (Array.isArray(failedChecks) ? failedChecks : [failedChecks]).map(checkLine).filter(Boolean);
  const shown = lines.slice(0, MAX_CHECKS);
  if (lines.length > MAX_CHECKS) shown.push(`and ${lines.length - MAX_CHECKS} more`);
  const broke = shown.length ? `What broke: the smoke test on main failed right after the merge:\n${shown.map((l) => `• ${l}`).join('\n')}` : 'What broke: the smoke test on main failed right after the merge (no check named).';
  const done = [
    sha ? `the merge is reverted on main (${sha.slice(0, 10)})` : 'the merge is reverted on main',
    `the build's status is ${STATUS}`,
    fix ? `it is handed to Fable fix build ${fix}` : 'it is handed to a Fable fix build',
  ];
  const target = `row:${id}`;
  return {
    source: ALERT_SOURCE, key: `${KEY_PREFIX}${id}${sha ? `:${sha.slice(0, 12)}` : ''}`, severity: 'error', link: target,
    title: `Fix merge failed, reverted: ${title}`.slice(0, 200),
    body: `${broke}\nWhat was done: ${done.join('; ')}.`.slice(0, 1500),
    meta: { kind: NOTIFY_TYPE, build: id, target, status: STATUS, failed: lines.length, ...(sha ? { revertSha: sha } : {}), ...(fix ? { fixBuild: fix } : {}) },
  };
}

/**
 * The alert as the console's POST /api/alerts takes it: that route accepts http(s)://, view: and settings: links only,
 * so the row link travels in meta.target (console-control@1 address) and `link` opens the Pipeline screen.
 */
export function hubPayload(alert) {
  return /^(https?:\/\/|view:|settings:)/.test(alert.link || '') ? alert : { ...alert, link: FALLBACK_LINK, meta: { ...alert.meta, target: alert.meta?.target || alert.link } };
}

/**
 * The console's alert hub from the VPS. With AXF_CONSOLE_URL and AXF_TOKEN: straight to that console. Otherwise the
 * way the dispatcher does it: inside the console container (AXF_PIPELINE_CONSOLE names it; `off` = nothing is sent).
 */
export function defaultSend(env = process.env, { fetch: f = globalThis.fetch, spawn = spawnSync } = {}) {
  return async (alert) => {
    const body = JSON.stringify(hubPayload(alert));
    const base = str(env.AXF_CONSOLE_URL, 300).replace(/\/+$/, '');
    if (/^https?:\/\//.test(base) && env.AXF_TOKEN) {
      const r = await f(`${base}/api/alerts`, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', 'User-Agent': 'axf-lander', Authorization: `Bearer ${env.AXF_TOKEN}` }, body, signal: AbortSignal.timeout(20000) });
      return r.ok;
    }
    const name = env.AXF_PIPELINE_CONSOLE || 'axf-console';
    if (name === 'off') return false;
    const cmd = `curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $AXF_TOKEN" -H "Content-Type: application/json" --data-binary @- "http://127.0.0.1:${Number(env.AXF_CONSOLE_PORT) || 7090}/api/alerts"`;
    const r = spawn('docker', ['exec', '-i', name, 'sh', '-c', cmd], { input: body, encoding: 'utf8', timeout: 30e3 });
    return !r.error && r.status === 0 && /^2\d\d$/.test(String(r.stdout || '').trim());
  };
}

/**
 * Send the one alert for a failed fix merge. Never throws: a console that does not answer must not stop the lander
 * (the revert, the status and the fix build are already done; the systems check item still shows the build).
 */
export async function alertFixMergeFailed({ build, failedChecks = [], revertSha = '', fixBuild = '', send, env = process.env } = {}) {
  const alert = fixMergeAlert({ build, failedChecks, revertSha, fixBuild });
  if (!alert.meta.build) return { sent: false, key: '', alert, why: 'no build id' };
  if (!send && env.AXF_LANDER_NOTIFY === 'off') return { sent: false, key: alert.key, alert, why: 'notify is off' };
  try {
    const ok = await (send ?? defaultSend(env))(alert);
    return ok ? { sent: true, key: alert.key, alert } : { sent: false, key: alert.key, alert, why: 'the console did not take it' };
  } catch (e) {
    return { sent: false, key: alert.key, alert, why: str(e?.message || e, 200) || 'send failed' };
  }
}
