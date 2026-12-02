/**
 * `axf pipeline …` — the pipeline status from a shell: the same endpoint REST, MCP and voice read.
 *
 *   axf pipeline status [--json]                      the whole pipeline in one snapshot (GET /api/pipeline/status)
 *   axf pipeline events [--since <cursor>] [--limit n] [--build id] [--service s] [--json]
 *                                                     what happened (GET /api/pipeline/events)
 *   axf pipeline service [<id>] [--json]              every service, or one by id (GET /api/pipeline/service[/<id>])
 *   axf pipeline service <id> on|off|run [--yes]      its switch (POST /api/pipeline/service/<id>; off needs --yes)
 *   axf pipeline build <id> [--json]                  one build in detail (GET /api/pipeline/build/<id>)
 *   axf pipeline act <build> <hold|stop|release|retry|archive> [--why "…"] [--yes] [--json]
 *                                                     the Pipeline screen's drawer actions (the orchestrator's
 *                                                     POST /pipeline/act; stop and archive need --yes)
 *
 * It calls the console (AXF_CONSOLE_URL, default https://console.amberxai.com; AXF_TOKEN). On the VPS itself, with no
 * token at hand, `--local` (or AXF_PIPELINE_LOCAL=1) reads the same snapshot straight from deploy/pipeline-status,
 * which is what the console's route runs.
 */
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const STATUS_CLI = join(ROOT, 'deploy', 'pipeline-status', 'status.mjs');
const ORCH = 'build-orchestrator'; // axf-plugin:build-orchestrator
const ACT_PATH = `/api/plugins/${ORCH}/pipeline/act`;
const ACT_CLI = join(ROOT, 'apps', 'console-web', 'plugins', ORCH, 'pipeline2.mjs');
/** The drawer's actions (deploy/pipeline-status/core.mjs BUILD_ACTIONS). Queueing is not one: that stays Brett's own tap. */
export const ACTIONS = Object.freeze(['hold', 'stop', 'release', 'retry', 'archive']);
export const CONFIRM_ACTIONS = Object.freeze(['stop', 'archive']);
const SWITCH_CLI = join(ROOT, 'deploy', 'pipeline-status', 'service-act.mjs');
/** A service's switch (deploy/pipeline-status/service-act.mjs). Off stops something the pipeline runs on: it needs --yes. */
export const SERVICE_ACTIONS = Object.freeze(['on', 'off', 'run']);
const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);
export const SUBCOMMANDS = Object.freeze(['status', 'events', 'service', 'build', 'act']);

/** The REST path and query of a subcommand: one place, so the CLI cannot ask anything REST does not answer. */
export function requestOf(cmd, { id = '', since = '', limit = '', build = '', service = '', action = '', why = '', yes = false } = {}) {
  if (cmd === 'act') {
    if (!id || !ACTIONS.includes(action)) throw new Error(`usage: axf pipeline act <build> <${ACTIONS.join('|')}> [--why "…"] [--yes]`);
    if (CONFIRM_ACTIONS.includes(action) && !yes) throw new Error(`${action} takes a build out of the line: say --yes to go ahead`);
    return { method: 'POST', path: ACT_PATH, query: {}, body: { id, action, ...(why ? { why } : {}), ...(CONFIRM_ACTIONS.includes(action) ? { confirm: true } : {}) } };
  }
  if (cmd === 'status') return { path: '/api/pipeline/status', query: {} };
  if (cmd === 'events') return { path: '/api/pipeline/events', query: { ...(since ? { since } : {}), ...(limit ? { limit } : {}), ...(build ? { build } : {}), ...(service ? { service } : {}) } };
  if (cmd === 'service' && action) {
    if (!id || !SERVICE_ACTIONS.includes(action)) throw new Error(`usage: axf pipeline service <id> ${SERVICE_ACTIONS.join('|')} [--yes]`);
    if (action === 'off' && !yes) throw new Error('turning a service off stops something the pipeline runs on: say --yes to go ahead');
    return { method: 'POST', path: `/api/pipeline/service/${encodeURIComponent(id)}`, query: {}, body: { action, ...(action === 'off' ? { confirm: true } : {}) } };
  }
  if (cmd === 'service') return { path: `/api/pipeline/service${id ? `/${encodeURIComponent(id)}` : ''}`, query: {} };
  if (cmd === 'build' && id) return { path: `/api/pipeline/build/${encodeURIComponent(id)}`, query: {} };
  throw new Error(`usage: axf pipeline ${SUBCOMMANDS.join('|')} …`);
}

/** Ask the console. → { status, body } (body = the JSON answer, or { ok: false, why }). */
export async function ask(req, { base = process.env.AXF_CONSOLE_URL || 'https://console.amberxai.com', token = process.env.AXF_TOKEN || '', fetch: f = globalThis.fetch } = {}) {
  const qs = new URLSearchParams(req.query).toString();
  const url = `${base.replace(/\/$/, '')}${req.path}${qs ? `?${qs}` : ''}`;
  try {
    const res = await f(url, { method: req.method || 'GET', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(req.body ? { 'content-type': 'application/json' } : {}) }, ...(req.body ? { body: JSON.stringify(req.body) } : {}) });
    const text = await res.text();
    let body; try { body = JSON.parse(text); } catch { body = { ok: false, why: `${res.status} from ${url}: ${text.slice(0, 200)}` }; }
    if (!res.ok && body && body.ok === undefined) body = { ok: false, why: str(body.detail || body.message || `HTTP ${res.status}`, 400) };
    return { status: res.status, body };
  } catch (e) { return { status: 0, body: { ok: false, why: `could not reach ${url}: ${str(e?.message ?? e, 200)}` } }; }
}

/** The same answer without the console: deploy/pipeline-status/status.mjs, which is what the console's route runs. */
export function askLocal(cmd, o = {}) {
  if (cmd === 'act') {
    const r = spawnSync(process.execPath, [ACT_CLI, 'act', String(o.id || ''), String(o.action || ''), '--by', process.env.AXF_ACTOR || 'cli', ...(o.why ? ['--why', String(o.why)] : []), '--json'], { encoding: 'utf8', timeout: 660e3 });
    let body = null; try { body = JSON.parse(str(r.stdout, 5e6).trim().split('\n').pop() || 'null'); } catch { body = null; }
    if (!body) return { status: 0, body: { ok: false, why: str((r.stderr || r.error?.message || 'no answer').trim().split('\n').pop(), 300) } };
    return { status: body.ok === false ? 400 : 200, body: body.ok === false ? { ok: false, why: str(body.error || body.why, 400) } : { ok: true, ...body } };
  }
  if (cmd === 'service' && o.action) {
    const r = spawnSync(process.execPath, [SWITCH_CLI, String(o.id || ''), String(o.action), '--by', process.env.AXF_ACTOR || 'cli', ...(o.yes ? ['--yes'] : []), '--json'], { encoding: 'utf8', timeout: 360e3 });
    let body = null; try { body = JSON.parse(str(r.stdout, 5e6).trim().split('\n').pop() || 'null'); } catch { body = null; }
    return body ? { status: body.ok ? 200 : 400, body } : { status: 0, body: { ok: false, why: str((r.stderr || r.error?.message || 'no answer').trim().split('\n').pop(), 300) } };
  }
  const args = cmd === 'status' ? [] : cmd === 'build' ? ['build', String(o.id || '')] : cmd === 'events' ? ['events', ...['since', 'limit', 'build', 'service'].flatMap((k) => (o[k] ? [`--${k}`, String(o[k])] : []))] : ['services'];
  const r = spawnSync(process.execPath, [STATUS_CLI, ...args, '--json'], { encoding: 'utf8', timeout: 120e3 });
  let body = null; try { body = JSON.parse(str(r.stdout, 5e7).trim().split('\n').pop() || 'null'); } catch { body = null; }
  if (!body) return { status: 0, body: { ok: false, why: str((r.stderr || r.error?.message || 'no answer').trim().split('\n').pop(), 300) } };
  if (cmd === 'service' && o.id) {
    const hit = (body.services ?? []).find((s) => s.id === o.id || s.unit === o.id || s.unit === `${o.id}.timer` || s.unit === `cron:${o.id}`);
    return hit ? { status: 200, body: { ok: true, service: hit, generatedAt: body.generatedAt, fresh: true, source: 'live' } } : { status: 404, body: { ok: false, why: `no service "${o.id}" (the services: ${(body.services ?? []).map((s) => s.id).join(', ')})` } };
  }
  return { status: 200, body: cmd === 'service' ? { ...body, fresh: true, source: 'live' } : body };
}

const mins = (sec) => (sec == null ? '?' : sec < 90 ? `${sec} s` : sec < 5400 ? `${Math.round(sec / 60)} min` : `${Math.round(sec / 3600)} h`);
const when = (iso) => (iso ? str(iso, 16).replace('T', ' ').slice(5) : '');
/** One service in a few lines. */
export function serviceText(s) {
  return [`${s.label} (${s.id}): ${s.state}${s.schedule ? ` · ${s.schedule}` : ''}`,
    `  last run: ${s.lastRun ? `${when(s.lastRun.at)} ${s.lastRun.result}` : 'never'}${s.nextRun ? ` · next: ${when(s.nextRun)}` : ''}`,
    ...(s.settings?.cli ? [`  settings: ${s.settings.cli}`] : []),
    ...(s.log?.lines?.length ? ['  log:', ...s.log.lines.map((l) => `    ${l}`)] : [])].join('\n');
}
/** What to print for an answer (plain lines). The snapshot's own summary comes from the core, so it reads the same everywhere. */
export async function textOf(cmd, body) {
  if (cmd === 'act') return body?.say || (body?.ok === false || !body?.id ? `refused: ${body?.why || body?.detail || body?.error || 'no answer'}` : `${body.id}: ${body.label}`);
  if (!body?.ok) return `failed: ${body?.why || body?.detail || 'no answer'}`;
  if (body.say && body.action) return body.say;
  if (cmd === 'status') {
    const { summaryLines } = await import('../../deploy/pipeline-status/core.mjs');
    return `${body.fresh === false ? `STALE: the VPS last wrote this ${mins(body.ageSec)} ago\n` : ''}${summaryLines(body.snapshot).join('\n')}`;
  }
  if (cmd === 'events') {
    const { eventLines } = await import('../../deploy/pipeline-status/events.mjs');
    return `${eventLines(body.events).join('\n') || 'nothing happened'}\n(cursor ${body.cursor})`;
  }
  if (body.build) { const b = body.build; return [`${b.number ? `${b.number} ` : ''}${b.title} (${b.id})`, `${b.label} · ${b.stage}${b.pr ? ` · ${b.pr}` : ''}${b.session ? ` · ${b.session}` : ''}`, ...(b.why ? [b.why] : []), ...(b.prUrl ? [b.prUrl] : []), 'History:', ...(b.history ?? []).slice(-8).map((h) => `  ${str(h.at, 16).replace('T', ' ')}  ${h.label}  ${h.by}${h.why ? `  ${h.why}` : ''}`), ...((b.log?.lines ?? []).length ? ['Log:', ...b.log.lines.slice(-8).map((l) => `  ${l}`)] : [])].join('\n'); }
  if (body.service) return serviceText(body.service);
  return (body.services ?? []).map((s) => `${str(s.label, 28).padEnd(28)} ${str(s.state, 8).padEnd(8)}${s.lastRun ? ` last ${when(s.lastRun.at)} ${s.lastRun.result}` : ' never ran'}${s.nextRun ? ` · next ${when(s.nextRun)}` : ''}`).join('\n');
}

export async function main(argv, { out = console.log, err = console.error, fetch: f = globalThis.fetch, env = process.env } = {}) {
  const json = argv.includes('--json'); const local = argv.includes('--local') || env.AXF_PIPELINE_LOCAL === '1';
  const flag = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? str(argv[i + 1], 600) : ''; };
  const valued = new Set(['--since', '--limit', '--build', '--service', '--why']);
  const [cmd = 'status', id = '', action = ''] = argv.filter((a, i) => !a.startsWith('--') && !valued.has(argv[i - 1]));
  if (!SUBCOMMANDS.includes(cmd)) { err(`usage: axf pipeline ${SUBCOMMANDS.join('|')} [--json] [--local]`); return 2; }
  const o = { id, action, why: flag('why'), yes: argv.includes('--yes'), since: flag('since'), limit: flag('limit'), build: flag('build'), service: flag('service') };
  let req; try { req = requestOf(cmd, o); } catch (e) { err(e.message); return 2; }
  const r = local ? askLocal(cmd, o) : await ask(req, { fetch: f, base: env.AXF_CONSOLE_URL || 'https://console.amberxai.com', token: env.AXF_TOKEN || '' });
  out(json ? JSON.stringify(r.body) : await textOf(cmd, r.body));
  return (cmd === 'act' ? r.status >= 200 && r.status < 300 && r.body?.ok !== false : r.body?.ok) ? 0 : 1;
}
