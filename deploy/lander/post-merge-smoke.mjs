#!/usr/bin/env node
/**
 * The lander's post-merge smoke test: right after a build's original PR merges (its CI fix PR landed green), a quick
 * pass on the VPS main checkout says whether main still works. Four checks, each with its own timeout:
 *
 *   lander           node --test deploy/lander/test/*.test.mjs
 *   pipeline         node --test deploy/pipeline-status/*.test.mjs + the build orchestrator's pipeline test
 *   account-switch   node --test deploy/account-switch.test.mjs + the build orchestrator's split-switch test
 *   console-health   GET <console>/api/health answers { ok: true }
 *
 * The three test runs go through the heavy lock (`node framework/cli/agent-slots.mjs heavy -- …`), with every phone,
 * console and crew notification switched off. Nothing is written to disk: the result is returned (and printed by the
 * CLI). The caller (the lander) reverts the merge when `ok` is false.
 *
 *   runPostMergeSmoke({ cwd, run, fetchHealth, timeoutMs }) → { ok, checks: [{ name, ok, ms, output }] }
 *     cwd          the main checkout (default: this repo)
 *     run          async ({ cmd, args, cwd, env, timeoutMs }) → { code, output, timedOut }   (default: a real spawn)
 *     fetchHealth  async ({ timeoutMs }) → { ok, status, body }                                 (default: the console's /api/health)
 *     timeoutMs    one timeout for every check (default: each check's own)
 *
 *   node deploy/lander/post-merge-smoke.mjs [--json]     exit 0 on pass, 1 on fail
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const HEAVY = 'framework/cli/agent-slots.mjs';
export const OUTPUT_MAX = 4000;
export const HEALTH_TIMEOUT_MS = 10_000;

/** Notifications a test run must never send to the real phone, console or crew. */
export const QUIET_ENV = Object.freeze({
  AXF_LANDER_NOTIFY: 'off', AXF_PIPELINE_CONSOLE: 'off', AXF_LOGIN_NOTIFY: 'off', AXF_LOGIN_VERIFY: 'off',
  AXF_CREW_SAY: 'off', AXF_ACCOUNT_NOTIFY: 'off',
});

const testsIn = (cwd, dir) => {
  try { return readdirSync(join(cwd, dir)).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => join(dir, f)); } catch { return []; }
};
const theFile = (cwd, file) => (existsSync(join(cwd, file)) ? [file] : []);
/** A test a console plugin ships, found by its file name in whichever plugin folder holds it (never by folder name). */
export const PLUGINS = 'apps/console-web/plugins';
const pluginTest = (cwd, name) => {
  let dirs = []; try { dirs = readdirSync(join(cwd, PLUGINS)).sort(); } catch { return []; }
  return dirs.map((d) => join(PLUGINS, d, name)).filter((f) => existsSync(join(cwd, f)));
};

/** The test checks, in order: { name, files, timeoutMs }. Files are relative to `cwd`; a check with none fails. */
export function testChecks(cwd) {
  return [
    { name: 'lander', files: testsIn(cwd, 'deploy/lander/test'), timeoutMs: 8 * 60_000 },
    { name: 'pipeline', files: [...testsIn(cwd, 'deploy/pipeline-status'), ...pluginTest(cwd, 'pipeline.test.mjs')], timeoutMs: 4 * 60_000 },
    { name: 'account-switch', files: [...theFile(cwd, 'deploy/account-switch.test.mjs'), ...pluginTest(cwd, 'split-switch.test.mjs')], timeoutMs: 3 * 60_000 },
  ];
}

/** The command for one test check: node --test under the heavy lock. */
export const heavyCommand = (name, files) => ({ cmd: process.execPath, args: [HEAVY, 'heavy', '--label', `post-merge-smoke ${name}`, '--', process.execPath, '--test', ...files] });

const clip = (text) => {
  const t = String(text ?? '').trim();
  return t.length > OUTPUT_MAX ? `…${t.slice(-OUTPUT_MAX)}` : t;
};

/** A real spawn in its own process group, so a timeout stops the heavy wrapper and every test under it. */
export function defaultRun({ cmd, args, cwd, env, timeoutMs }) {
  return new Promise((done) => {
    let output = ''; let timedOut = false; let settled = false;
    const finish = (r) => { if (!settled) { settled = true; clearTimeout(timer); done(r); } };
    let child;
    try { child = spawn(cmd, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return done({ code: -1, output: String(e?.message || e), timedOut: false }); }
    const take = (d) => { output += d; if (output.length > OUTPUT_MAX * 4) output = output.slice(-OUTPUT_MAX * 2); };
    child.stdout.on('data', take); child.stderr.on('data', take);
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
      setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } }, 5000).unref();
    }, timeoutMs);
    child.on('error', (e) => finish({ code: -1, output: `${output}\n${e.message}`, timedOut }));
    child.on('close', (code, signal) => finish({ code: code ?? (signal ? 128 : -1), output, timedOut }));
  });
}

/** The console's /api/health, from the same base and token the lander's update notices use. */
export async function defaultFetchHealth({ timeoutMs, env = process.env, fetch: f = globalThis.fetch }) {
  const { consoleTarget } = await import('./run.mjs');
  const { dataDir } = await import('./settings.mjs');
  const t = consoleTarget({ dataDir: dataDir(env) }, env);
  if (!/^https?:\/\//.test(t.base)) return { ok: false, status: 0, body: 'no console address (AXF_CONSOLE_URL or DOMAIN in the console env file)' };
  const r = await f(`${t.base}/api/health`, { redirect: 'error', headers: { 'User-Agent': 'axf-lander', ...(t.token ? { Authorization: `Bearer ${t.token}` } : {}) }, signal: AbortSignal.timeout(timeoutMs) });
  const body = await r.text();
  let json = null; try { json = JSON.parse(body); } catch { /* not JSON */ }
  return { ok: r.ok && json?.ok === true, status: r.status, body };
}

const withTimeout = (p, ms, what) => {
  let timer;
  return Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`${what} timed out after ${ms} ms`)), ms); })]).finally(() => clearTimeout(timer));
};

export async function runPostMergeSmoke({ cwd = ROOT, run = defaultRun, fetchHealth = defaultFetchHealth, timeoutMs, env = process.env, now = () => Date.now() } = {}) {
  const checks = [];
  const runEnv = { ...env, ...QUIET_ENV };
  for (const c of testChecks(cwd)) {
    const t0 = now();
    const limit = timeoutMs ?? c.timeoutMs;
    if (!c.files.length) { checks.push({ name: c.name, ok: false, ms: 0, output: `no test files found for ${c.name} in ${cwd}` }); continue; }
    let r;
    try { r = await run({ ...heavyCommand(c.name, c.files), cwd, env: runEnv, timeoutMs: limit }); } catch (e) { r = { code: -1, output: String(e?.message || e) }; }
    const out = clip(r?.output);
    checks.push({
      name: c.name, ok: !r?.timedOut && r?.code === 0, ms: now() - t0,
      output: r?.timedOut ? `timed out after ${limit} ms${out ? `\n${out}` : ''}` : out,
    });
  }
  const t0 = now();
  const limit = Math.min(timeoutMs ?? HEALTH_TIMEOUT_MS, HEALTH_TIMEOUT_MS);
  try {
    const h = await withTimeout(Promise.resolve(fetchHealth({ timeoutMs: limit })), limit, 'console health');
    checks.push({ name: 'console-health', ok: h?.ok === true, ms: now() - t0, output: clip(`HTTP ${h?.status ?? '?'} ${h?.body ?? ''}`) });
  } catch (e) {
    checks.push({ name: 'console-health', ok: false, ms: now() - t0, output: clip(e?.message || e) });
  }
  return { ok: checks.every((c) => c.ok), checks };
}

/** One line per check, for the CLI and for alerts: "✓ lander 41.2s" / "✗ pipeline 3.0s: <last line>". */
export function summary(result) {
  return result.checks.map((c) => {
    const last = c.ok ? '' : `: ${String(c.output || '').trim().split('\n').filter(Boolean).slice(-1)[0] || 'failed'}`;
    return `${c.ok ? '✓' : '✗'} ${c.name} ${(c.ms / 1000).toFixed(1)}s${last}`;
  }).join('\n');
}

async function main(argv) {
  const json = argv.includes('--json');
  const result = await runPostMergeSmoke({ cwd: ROOT });
  if (json) console.log(JSON.stringify(result, null, 2));
  else console.log(`${summary(result)}\n${result.ok ? 'smoke test passed' : 'smoke test FAILED'} (${relative(process.cwd(), ROOT) || '.'})`);
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
