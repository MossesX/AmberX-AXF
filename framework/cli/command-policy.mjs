#!/usr/bin/env node
/**
 * axf command-policy — the command policy from the command line (command-policy@1): which policy every plugin command
 * gets, the policy one command would get through the general door (plugin_run), and whether axHub lists every tool the
 * console serves. Every command is an HTTP call to the console (AXF_CONSOLE_URL, default https://console.amberxai.com;
 * AXF_TOKEN), so the CLI answers exactly what REST, MCP and the console screen answer. Nothing here runs a command or
 * changes a policy.
 *
 *   axf command-policy list [--plugin <folder>] [--policy allow|at-once|veto|confirm] [--effect e] [--tag t] [--q words]
 *                           [--hold tagged|all] [--json]
 *                                       every plugin command with its effect, tags and policy (GET /api/command-policy)
 *   axf command-policy resolve <plugin> <command> [--args '<json>'] [--hold tagged|all] [--json]
 *                                       the policy one command gets and why (POST /api/command-policy/resolve);
 *                                       also <plugin>/<command>, or a tool name alone (plan_studio_2_build)
 *   axf command-policy reach [--force] [--json]
 *                                       tools the console serves against what axHub lists for it
 *                                       (GET /api/plugins/systems-check/tool-reach; --force measures now)
 *
 * Policies: allow (a read, runs at once) · at-once (a write that is not held) · veto (a write held for the veto
 * countdown: by default only VPS writes and account switches) · confirm (a delete, an irreversible or an unreadable
 * command: Brett approves it first). --hold all shows what every write on the countdown would look like.
 *
 * Exit codes: 0 done · 1 reach: the console serves tools axHub doesn't list · 2 bad usage · 3 the console did not answer,
 * refused the call, or (reach) one side could not be read.
 */
import { pathToFileURL } from 'node:url';

export const POLICIES = ['allow', 'at-once', 'veto', 'confirm'];
export const HOLDS = ['tagged', 'all'];
const POLICY_WORDS = { allow: 'allow', 'at-once': 'at once', veto: 'veto', confirm: 'confirm' };
const VALUE_FLAGS = new Set(['plugin', 'policy', 'effect', 'tag', 'q', 'hold', 'args']);
const BOOL_FLAGS = new Set(['json', 'force', 'help']);

export const USAGE = `axf command-policy list [--plugin <folder>] [--policy allow|at-once|veto|confirm] [--effect e] [--tag t] [--q words] [--hold tagged|all] [--json]
axf command-policy resolve <plugin> <command> [--args '<json>'] [--hold tagged|all] [--json]
axf command-policy reach [--force] [--json]`;

class UsageError extends Error {}

/** argv → {words, flags}. Unknown flags and a value flag without its value are usage errors. */
export function parseArgs(argv) {
  const words = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') { flags.help = true; continue; }
    if (!a.startsWith('--')) { words.push(a); continue; }
    const eq = a.indexOf('=');
    const name = eq < 0 ? a.slice(2) : a.slice(2, eq);
    if (BOOL_FLAGS.has(name)) { flags[name] = true; continue; }
    if (!VALUE_FLAGS.has(name)) throw new UsageError(`unknown flag --${name}`);
    const value = eq < 0 ? argv[++i] : a.slice(eq + 1);
    if (value === undefined || (eq < 0 && value.startsWith('--'))) throw new UsageError(`--${name} needs a value`);
    flags[name] = value;
  }
  return { words, flags };
}

/** The policy id for what was typed: "at once", "at_once" and "atonce" all read as at-once. */
export function policyId(value) {
  const v = String(value).trim().toLowerCase().replace(/[\s_]+/g, '-');
  const id = v === 'atonce' ? 'at-once' : v;
  if (!POLICIES.includes(id)) throw new UsageError(`--policy is one of ${POLICIES.join(', ')}`);
  return id;
}

function holdOf(flags) {
  if (flags.hold === undefined) return undefined;
  const h = String(flags.hold).trim().toLowerCase();
  if (!HOLDS.includes(h)) throw new UsageError(`--hold is one of ${HOLDS.join(', ')}`);
  return h;
}

/** The request a command line stands for: {method, path, body?}. Throws UsageError on a bad line. */
export function request(command, words, flags) {
  const hold = holdOf(flags);
  if (command === 'list') {
    if (words.length) throw new UsageError(`list takes no arguments (got ${words.join(' ')}): filter with --plugin, --policy, --effect, --tag, --q`);
    const q = new URLSearchParams();
    if (flags.plugin) q.set('plugin', flags.plugin);
    if (flags.policy !== undefined) q.set('policy', policyId(flags.policy));
    for (const k of ['effect', 'tag', 'q']) if (flags[k]) q.set(k, flags[k]);
    if (hold) q.set('hold', hold);
    const qs = q.toString();
    return { method: 'GET', path: `/api/command-policy${qs ? `?${qs}` : ''}` };
  }
  if (command === 'resolve') {
    let [plugin, cmd, ...rest] = words;
    if (rest.length) throw new UsageError(`resolve takes <plugin> <command> (got ${words.length} words)`);
    if (plugin && cmd === undefined) {
      // One word: <plugin>/<command>, or a tool name the console resolves by itself.
      const cut = plugin.indexOf('/');
      [plugin, cmd] = cut < 0 ? ['', plugin] : [plugin.slice(0, cut), plugin.slice(cut + 1)];
    }
    if (!cmd) throw new UsageError('resolve needs <plugin> <command>');
    const body = { plugin, command: cmd };
    if (flags.args !== undefined) {
      try { body.args = JSON.parse(flags.args); } catch { throw new UsageError('--args is JSON, e.g. --args \'{"id":"abc"}\''); }
    }
    if (hold) body.hold = hold;
    return { method: 'POST', path: '/api/command-policy/resolve', body };
  }
  if (command === 'reach') {
    if (words.length) throw new UsageError('reach takes no arguments');
    return { method: 'GET', path: `/api/plugins/systems-check/tool-reach${flags.force ? '?force=1' : ''}` };
  }
  throw new UsageError(command ? `unknown command ${command}` : 'which command? list, resolve or reach');
}

/** Send a request to the console. → {ok, status, data} or {ok: false, message}. */
export async function send(req, { base = process.env.AXF_CONSOLE_URL || 'https://console.amberxai.com', token = process.env.AXF_TOKEN || '', fetch: f = globalThis.fetch } = {}) {
  const url = `${base.replace(/\/$/, '')}${req.path}`;
  let res;
  let text;
  try {
    res = await f(url, {
      method: req.method,
      headers: { accept: 'application/json', 'x-axf-by': 'cli', ...(req.body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(req.body ? { body: JSON.stringify(req.body) } : {}),
    });
    text = await res.text();
  } catch (e) {
    return { ok: false, message: `could not reach ${url}: ${String(e?.cause?.message ?? e?.message ?? e).slice(0, 200)}` };
  }
  let data;
  try { data = JSON.parse(text); } catch { data = undefined; }
  if (!res.ok || data === undefined || data === null || typeof data !== 'object') {
    const detail = data && typeof data === 'object' ? (typeof data.detail === 'string' ? data.detail : data.message || JSON.stringify(data.detail ?? data)) : text;
    const hint = res.status === 401 || res.status === 403 ? ' (set AXF_TOKEN to the console token)' : res.status === 404 ? ' (this console does not serve the route yet)' : '';
    return { ok: false, status: res.status, message: `${res.status} from ${req.method} ${url}: ${String(detail).replace(/\s+/g, ' ').slice(0, 200)}${hint}` };
  }
  return { ok: true, status: res.status, data };
}

const pad = (s, n) => String(s ?? '').padEnd(n);
const word = (policy) => POLICY_WORDS[policy] ?? String(policy ?? '');
const tagsOf = (i) => (Array.isArray(i.tags) && i.tags.length ? i.tags.join(',') : '');

/** The list as lines: one row per command, then the counts per policy. */
export function listLines(doc) {
  const items = Array.isArray(doc.items) ? doc.items : [];
  const lines = [];
  if (doc.message) lines.push(doc.message);
  if (items.length) {
    const head = { plugin: 'PLUGIN', command: 'COMMAND', policy: 'POLICY', effect: 'EFFECT', tags: 'TAGS' };
    const rows = items.map((i) => ({ plugin: i.plugin, command: i.command, policy: word(i.policy), effect: i.effect, tags: tagsOf(i), title: i.title, off: i.enabled === false }));
    const w = Object.fromEntries(Object.keys(head).map((k) => [k, Math.max(head[k].length, ...rows.map((r) => String(r[k] ?? '').length))]));
    const line = (r) => `${pad(r.plugin, w.plugin)}  ${pad(r.command, w.command)}  ${pad(r.policy, w.policy)}  ${pad(r.effect, w.effect)}  ${pad(r.tags, w.tags)}`;
    lines.push(`${line(head)}  TITLE`);
    for (const r of rows) lines.push(`${line(r)}  ${r.title ?? ''}${r.off ? ' (plugin off)' : ''}`.trimEnd());
  }
  const by = {};
  for (const i of items) by[i.policy] = (by[i.policy] ?? 0) + 1;
  const counts = POLICIES.filter((p) => by[p]).map((p) => `${by[p]} ${word(p)}`).join(' · ');
  const total = typeof doc.total === 'number' && doc.total !== items.length ? ` of ${doc.total}` : '';
  lines.push(`${items.length}${total} command${items.length === 1 && !total ? '' : 's'}${counts ? `: ${counts}` : ''}${doc.hold ? ` (hold: ${doc.hold})` : ''}`);
  return lines;
}

/** One resolved command as lines. */
export function resolveLines(d) {
  const name = `${d.plugin || '?'}/${d.command || '?'}`;
  const lines = [`${name}: ${word(d.policy)}${d.policyWhy ? ` (${d.policyWhy})` : ''}`];
  lines.push(`  effect: ${d.effect ?? 'unknown'}${d.why ? ` (${d.why})` : ''}`);
  if (tagsOf(d)) lines.push(`  tags: ${d.tags.join(', ')}`);
  if (d.title) lines.push(`  title: ${d.title}`);
  if (d.tool) lines.push(`  tool: ${d.tool}`);
  if (d.hold) lines.push(`  hold: ${d.hold}`);
  if (d.enabled === false) lines.push('  the plugin is off');
  if (d.known === false) lines.push('  not a known command: what cannot be read asks for approval');
  return lines;
}

/** How many tools the console serves that axHub doesn't list. */
export function missingCount(d) {
  const names = Array.isArray(d.missing) ? d.missing.length : 0;
  const count = Number.isFinite(d.missingCount) ? d.missingCount : 0;
  const gap = Number.isFinite(d.served) && Number.isFinite(d.listed) ? d.served - d.listed : 0;
  return Math.max(names, count, gap, 0);
}

/** The exit code of a reach answer: 1 tools are missing, 3 a side could not be read, 0 axHub lists them all. */
export function reachCode(d) {
  if (missingCount(d) > 0) return 1;
  return d.error || d.ok === null || d.ok === undefined || !Number.isFinite(d.listed) ? 3 : 0;
}

/** A reach answer as lines. */
export function reachLines(d) {
  const n = missingCount(d);
  const lines = [];
  const at = d.checkedAt ? ` (checked ${d.checkedAt})` : '';
  if (n > 0) {
    lines.push(`axHub lists ${d.listed ?? '?'} of the ${d.served ?? '?'} tools the console serves: ${n} missing${d.since ? ` since ${d.since}` : ''}${at}`);
    const names = Array.isArray(d.missing) ? d.missing : [];
    for (const name of names) lines.push(`  ${name}`);
    if (n > names.length) lines.push(`  ${names.length ? `and ${n - names.length} more` : `${n} tool${n === 1 ? '' : 's'}`} not named by the console`);
  } else if (reachCode(d) === 0) {
    lines.push(`axHub lists all ${d.served} tools the console serves${at}`);
  } else {
    lines.push(`could not compare the console's tools with axHub's list${at}`);
    if (Number.isFinite(d.served)) lines.push(`  the console serves ${d.served} tools`);
  }
  if (d.error) lines.push(`  ${d.error}`);
  if (d.stale) lines.push('  axHub answered from its cache: it could not reach the console');
  const samples = Object.entries(d.samples && typeof d.samples === 'object' ? d.samples : {});
  if (samples.length) lines.push(`  sample tools: ${samples.map(([k, v]) => `${k} ${v}`).join(' · ')}`);
  return lines;
}

/** Run one command line. → the exit code. */
export async function run(argv, { out = console.log, err = console.error, ...net } = {}) {
  let req;
  let command;
  let flags;
  try {
    const parsed = parseArgs(argv);
    flags = parsed.flags;
    command = parsed.words[0];
    if (flags.help || command === 'help') { out(USAGE); return 0; }
    req = request(command, parsed.words.slice(1), flags);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    err(`${e.message}\n${USAGE}`);
    return 2;
  }
  const res = await send(req, net);
  if (!res.ok) {
    if (flags.json) out(JSON.stringify({ ok: false, message: res.message, ...(res.status ? { status: res.status } : {}) }, null, 2));
    else err(res.message);
    return 3;
  }
  const d = res.data;
  const lines = command === 'list' ? listLines(d) : command === 'resolve' ? resolveLines(d) : reachLines(d);
  out(flags.json ? JSON.stringify(d, null, 2) : lines.join('\n'));
  return command === 'reach' ? reachCode(d) : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await run(process.argv.slice(2));
}
