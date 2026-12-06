#!/usr/bin/env node
/**
 * The pre-flight a build step runs before it may finish (preflight@1; rules-first, Dec 5 2026). It runs the checks CI
 * would run over the files the step touched, and the generators whose output the step must commit, and records the
 * result on the step. A step that fails fixes it in the same session and runs it again: it does not finish red.
 *
 *   node framework/cli/preflight.mjs run --build <id> --step <sN> [--base main] [--dry-run] [--json]
 *   node framework/cli/preflight.mjs status --build <id> --step <sN> [--json]
 *
 * run
 *   1. reads the step's changed files: git diff against the merge base with <base> (committed or not), plus untracked
 *   2. picks the checks and generators with the check-rules@1 list (framework/core/check-rules.mjs selectFor: the
 *      axf-check@1 header of every check script says which paths it applies to and the exact command CI runs)
 *   3. runs each generator, and fails it when its outputs are then uncommitted or changed (commit what it wrote)
 *   4. runs each check's exact CI command, heavy ones through `node framework/cli/agent-slots.mjs heavy --`
 *   5. fails when a file it checked is not committed: the record is for HEAD, so HEAD must hold what was checked
 *   6. prints what failed with its file:line findings, and records the result on the step (recordPreflight)
 *
 * The record names the HEAD it was made for. A later commit makes it stale: run the pre-flight again, last thing.
 *
 * Options
 *   --base <ref>      the branch the step was cut from (default main; origin/<ref> is read too, the nearer one wins)
 *   --dry-run         print what would run; run nothing, record nothing
 *   --no-record       run everything, record nothing (a look before the real run; the dispatcher only reads the record)
 *   --json            one JSON object on stdout instead of text
 *   --root <dir>      another checkout (a sandbox, a test repo); default is this repo
 *   --timeout <sec>   the longest one command may run (default 1800)
 *
 * Exit codes: 0 green for the current HEAD and recorded (or a dry run), 1 red (run) or not green for HEAD (status),
 * 2 bad usage, or the pre-flight could not be run or recorded.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect, matches } from '../core/check-rules.mjs';
import { FRAME, HEAVY_PREFIX, COMMITTED_CHECK, HEADERS_CHECK, plan, isSessionFile, findingsOf, cleanOutput, tailOf, toRecord, freshness } from '../core/preflight.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const SLOTS = join(HERE, 'agent-slots.mjs');
const DEFAULT_TIMEOUT_S = 1800;

const USAGE = `usage:
  node framework/cli/preflight.mjs run --build <id> --step <sN> [--base main] [--dry-run] [--json]
  node framework/cli/preflight.mjs status --build <id> --step <sN> [--json]
options: --no-record  --root <dir>  --timeout <sec>`;

/** Split argv into a command and its flags. Throws on an option it does not know. */
export function parseArgs(argv) {
  const out = { cmd: null, build: null, step: null, base: 'main', dryRun: false, record: true, json: false, root: null, timeout: DEFAULT_TIMEOUT_S, help: false };
  const valued = { '--build': 'build', '--step': 'step', '--base': 'base', '--root': 'root', '--timeout': 'timeout' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    const name = eq > 0 ? a.slice(0, eq) : a;
    if (valued[name]) {
      const v = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (v == null || v === '') throw new Error(`${name} needs a value`);
      out[valued[name]] = v;
    } else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--no-record') out.record = false;
    else if (a === '--json') out.json = true;
    else if (a === '-h' || a === '--help' || a === 'help') out.help = true;
    else if (!out.cmd && !a.startsWith('-')) out.cmd = a;
    else throw new Error(`unknown option ${a}`);
  }
  out.timeout = Number(out.timeout);
  if (!Number.isFinite(out.timeout) || out.timeout <= 0) throw new Error('--timeout needs a number of seconds');
  return out;
}

// ---------------------------------------------------------------- git

const git = (root, ...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const nulList = (s) => String(s ?? '').split('\0').filter(Boolean);

/** The commit the worktree is on. Throws when the folder is not a git checkout with a commit. */
export function headOf(root = REPO) {
  const r = git(root, 'rev-parse', '--verify', 'HEAD');
  if (r.status !== 0) throw new Error(`cannot read HEAD in ${root}: ${(r.stderr || '').trim() || 'not a git checkout'}`);
  return r.stdout.trim();
}

/**
 * The commit the step's work starts from: the merge base of HEAD with <base>. Both the local branch and origin's are
 * read; when both give one, the nearer to HEAD wins (a local main that fell behind would count main's own commits as
 * the step's). Throws when neither gives one.
 */
export function mergeBase(root = REPO, base = 'main') {
  const refs = [...new Set(base.includes('/') ? [base] : [base, `origin/${base}`])];
  const found = [];
  for (const ref of refs) {
    const r = git(root, 'merge-base', 'HEAD', ref);
    if (r.status === 0 && r.stdout.trim()) found.push(r.stdout.trim());
  }
  if (!found.length) throw new Error(`no merge base of HEAD with ${refs.join(' or ')}: fetch it (git fetch origin ${base.replace(/^origin\//, '')}) or name the branch with --base`);
  if (found.length > 1 && found[0] !== found[1] && git(root, 'merge-base', '--is-ancestor', found[0], found[1]).status === 0) return found[1];
  return found[0];
}

/**
 * The step's files: { base, changed, uncommitted }.
 *   changed      every path that differs from the merge base, committed or not (a deleted or renamed-away path too),
 *                plus untracked files that are not ignored
 *   uncommitted  those of them HEAD does not hold as they are now: staged, modified, deleted or untracked
 * The session's own files (brief, lock, logs) are in neither.
 */
export function changedFiles(root = REPO, base = 'main') {
  const from = mergeBase(root, base);
  const run = (...args) => {
    const r = git(root, ...args);
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
    return nulList(r.stdout);
  };
  const keep = (list) => [...new Set(list)].filter((p) => !isSessionFile(p)).sort();
  const untracked = run('ls-files', '--others', '--exclude-standard', '-z');
  const changed = keep([...run('diff', '--name-only', '--no-renames', '-z', from), ...untracked]);
  const uncommitted = keep([...run('diff', '--name-only', '--no-renames', '-z', 'HEAD'), ...untracked]);
  return { base: from, changed, uncommitted };
}

/** Paths git reports as not committed (modified, staged, deleted, untracked), each once. */
function dirtyPaths(root) {
  const r = git(root, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames');
  if (r.status !== 0) throw new Error(`git status failed: ${(r.stderr || '').trim()}`);
  return [...new Set(nulList(r.stdout).map((e) => e.slice(3)).filter(Boolean))].sort();
}

// ---------------------------------------------------------------- running

/** Run one shell line from the repo root; stdout and stderr come back as one text, in order. */
function exec(root, line, timeoutS) {
  // the heavy lock is this checkout's: a sandbox root need not carry the framework CLI
  const cmd = existsSync(join(root, 'framework/cli/agent-slots.mjs')) ? line : line.split(HEAVY_PREFIX).join(`node ${JSON.stringify(SLOTS)} heavy --`);
  const t0 = Date.now();
  const r = spawnSync(`{ ${cmd} ; } 2>&1`, { cwd: root, shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 256 * 1024 * 1024, timeout: timeoutS * 1000, killSignal: 'SIGKILL', env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' } });
  const ms = Date.now() - t0;
  let output = cleanOutput(r.stdout);
  let code = r.status;
  if (r.error?.code === 'ETIMEDOUT' || (r.signal && code == null)) { code = 124; output += `${output ? '\n' : ''}preflight: stopped after ${Math.round(ms / 1000)}s (limit ${timeoutS}s${r.signal ? `, ${r.signal}` : ''})`; }
  else if (r.error) { code = 127; output += `${output ? '\n' : ''}preflight: could not run: ${r.error.message}`; }
  return { ok: code === 0, exit: code ?? 1, ms, output };
}

/**
 * Run a plan in a checkout. Generators first (a check may read what they write), then the checks, then the look at
 * what is left uncommitted. `say(line)` gets progress. Returns { head, checks[], generators[] } with, per check,
 * { id, command, heavy, paths, ok, exit, ms, output, findings } and, per generator, { command, outputs, ok, exit, ms, dirty, output }.
 */
export function runPlan(root, todo, { timeout = DEFAULT_TIMEOUT_S, say = () => {} } = {}) {
  const generators = [];
  for (const g of todo.generators) {
    say(`generate  ${g.command}`);
    const r = exec(root, g.command, timeout);
    const dirty = dirtyPaths(root).filter((p) => matches(g.outputs, p));
    const ok = r.ok && !dirty.length;
    generators.push({ command: g.command, outputs: g.outputs, checks: g.checks, ok, exit: r.exit, ms: r.ms, dirty, output: r.ok ? '' : r.output });
    say(`  ${ok ? 'ok' : 'FAILED'}  ${(r.ms / 1000).toFixed(1)}s${dirty.length ? `  ${dirty.length} output file(s) not committed` : ''}`);
  }
  const checks = []; const ran = new Map();
  for (const c of todo.checks) {
    const shared = c.same !== undefined ? ran.get(c.same) : null;
    if (!shared) say(`check     ${c.run}`);
    const r = shared ?? exec(root, c.run, timeout);
    ran.set(c.id, r);
    checks.push({ id: c.id, command: c.command, heavy: c.heavy, paths: c.paths, ok: r.ok, exit: r.exit, ms: shared ? 0 : r.ms, output: r.ok ? '' : r.output, findings: r.ok ? [] : findingsOf(r.output) });
    if (!shared) say(`  ${r.ok ? 'ok' : 'FAILED'}  ${(r.ms / 1000).toFixed(1)}s  ${c.id}`);
  }
  if (todo.problems.length) {
    const output = todo.problems.map((p) => `${p.file}:${p.line || 1}: ${p.error}`).join('\n');
    checks.push({ id: HEADERS_CHECK, command: 'node framework/cli/check-rules.mjs list', heavy: false, paths: [...new Set(todo.problems.map((p) => p.file))], ok: false, exit: 2, ms: 0, output, findings: findingsOf(output) });
  }
  // the record is for HEAD: what the checks read must be what HEAD holds (generated output is reported by its generator)
  const generated = (p) => generators.some((g) => matches(g.outputs, p));
  const left = dirtyPaths(root).filter((p) => !isSessionFile(p) && !generated(p));
  if (left.length) {
    const output = `${left.length} file(s) are not committed. The pre-flight is recorded for HEAD, so HEAD must hold what was checked:\ncommit them (or remove what is not part of the step), then run the pre-flight again.\n${left.map((p) => `  ${p}`).join('\n')}`;
    checks.push({ id: COMMITTED_CHECK, command: 'git status --porcelain', heavy: false, paths: left, ok: false, exit: 1, ms: 0, output, findings: [] });
  }
  return { head: headOf(root), checks, generators };
}

// ---------------------------------------------------------------- record

async function store() {
  try { return await import('../core/preflight-record.mjs'); } catch (e) { throw new Error(`the pre-flight record store could not be loaded (framework/core/preflight-record.mjs): ${e.message}`); }
}

// ---------------------------------------------------------------- output

/** One finding as a line: `file:line  what the check said` (the place is not said twice). */
const place = (f) => { const at = `${f.file}:${f.line}${f.col ? `:${f.col}` : ''}`; return f.text.startsWith(at) ? `${at}  ${f.text.slice(at.length).replace(/^[:\s]+/, '')}` : `${at}  ${f.text}`; };
const indent = (text, pad = '    ') => String(text).split('\n').map((l) => `${pad}${l}`).join('\n');

function printPlan(todo, o) {
  const L = [`pre-flight (dry run)${o.build ? ` · ${o.build} ${o.step ?? ''}` : ''} · ${todo.paths.length} changed file(s)`];
  for (const p of todo.paths) L.push(`  ${p}`);
  if (!todo.checks.length && !todo.generators.length) L.push('', 'No CI check or generator applies to these files: nothing to run.');
  if (todo.generators.length) { L.push('', 'Generators (run, then commit their output):'); for (const g of todo.generators) L.push(`  ${g.command}   → ${g.outputs.join(', ')}`); }
  if (todo.checks.length) { L.push('', 'Checks:'); for (const c of todo.checks) L.push(`  ${c.run}   # ${c.id}${c.same !== undefined ? ` (runs once, with ${c.same})` : ''}`); }
  for (const p of todo.problems) L.push('', `problem  ${p.file}:${p.line || 1}: ${p.error}`);
  console.log(L.join('\n'));
}

function printResult(res) {
  const L = [];
  for (const g of res.generators.filter((x) => !x.ok)) {
    L.push('', `FAILED generator  ${g.command}`);
    if (g.exit !== 0) L.push(`  exit ${g.exit}`, indent(tailOf(g.output, 3000)));
    if (g.dirty.length) {
      L.push('  its output is not committed, or the committed copy is out of date. Commit what it wrote:');
      for (const p of g.dirty) L.push(`    ${p}`);
    }
  }
  for (const c of res.checks.filter((x) => !x.ok)) {
    L.push('', `FAILED ${c.id}  ${c.command}${c.exit ? `  (exit ${c.exit})` : ''}`);
    if (c.paths?.length && c.id !== COMMITTED_CHECK) L.push(`  picked by: ${c.paths.slice(0, 6).join(', ')}${c.paths.length > 6 ? ` and ${c.paths.length - 6} more` : ''}`);
    for (const f of c.findings) L.push(`  ${place(f)}`);
    if (c.output) L.push(indent(tailOf(c.output, 3000)));
  }
  const bad = res.checks.filter((c) => !c.ok).length + res.generators.filter((g) => !g.ok).length;
  L.push('', `pre-flight ${res.state.toUpperCase()} · ${res.checks.length} check(s), ${res.generators.length} generator(s), ${res.changed.length} changed file(s) · HEAD ${res.head.slice(0, 9)}`);
  if (res.state === 'red') L.push(`${bad} failed. Fix it in this session, commit, and run the pre-flight again: a step does not finish red.`);
  if (res.recorded) L.push(`recorded on ${res.build} ${res.step}${res.state === 'green' ? ' (a later commit makes it stale: run it again after any commit)' : ''}`);
  else if (res.recordError) L.push(`NOT RECORDED: ${res.recordError}`);
  else L.push('not recorded (--no-record)');
  console.log(L.join('\n').replace(/^\n/, ''));
}

// ---------------------------------------------------------------- commands

async function run(o) {
  const root = o.root ? resolve(o.root) : REPO;
  const recording = o.record && !o.dryRun;
  if (recording && (!o.build || !o.step)) { console.error('run: --build <id> and --step <sN> say where the result is recorded'); console.error(USAGE); return 2; }
  let files; let todo;
  try {
    files = changedFiles(root, o.base);
    todo = plan(files.changed, collect(root));
  } catch (e) { console.error(`preflight: ${e.message}`); return 2; }

  if (o.dryRun) {
    if (o.json) console.log(JSON.stringify({ $axf: FRAME, dryRun: true, build: o.build, step: o.step, base: files.base, ...todo }, null, 2));
    else printPlan(todo, o);
    return 0;
  }

  const say = o.json ? () => {} : (l) => console.error(l);
  say(`pre-flight · ${todo.paths.length} changed file(s) · ${todo.checks.length} check(s), ${todo.generators.length} generator(s)`);
  let ran;
  try { ran = runPlan(root, todo, { timeout: o.timeout, say }); } catch (e) { console.error(`preflight: ${e.message}`); return 2; }
  const record = toRecord({ head: ran.head, changed: todo.paths, checks: ran.checks, generators: ran.generators });
  const res = { $axf: FRAME, build: o.build, step: o.step, base: files.base, head: ran.head, state: record.state, changed: todo.paths, checks: ran.checks, generators: ran.generators, recorded: false };

  if (recording) {
    try {
      const { recordPreflight } = await store();
      const saved = recordPreflight(o.build, o.step, record);
      res.recorded = true;
      if (saved?.step) res.step = saved.step;
      // the store has the last word: a record it holds as red is red
      if (saved?.preflight?.state === 'red') res.state = 'red';
    } catch (e) { res.recordError = e?.message ?? String(e); }
  }
  if (o.json) console.log(JSON.stringify(res, null, 2));
  else printResult(res);
  if (res.recordError) return 2;
  return res.state === 'green' ? 0 : 1;
}

async function status(o) {
  const root = o.root ? resolve(o.root) : REPO;
  if (!o.build || !o.step) { console.error('status: --build <id> and --step <sN>'); console.error(USAGE); return 2; }
  let record; let head;
  try {
    const { readPreflight } = await store();
    record = readPreflight(o.build, o.step);
    head = headOf(root);
  } catch (e) { console.error(`preflight: ${e.message}`); return 2; }
  const fresh = freshness(record, head);
  if (o.json) { console.log(JSON.stringify({ $axf: FRAME, build: o.build, step: o.step, head, status: fresh, preflight: record }, null, 2)); return fresh === 'green' ? 0 : 1; }
  const again = `node framework/cli/preflight.mjs run --build ${o.build} --step ${o.step}`;
  if (fresh === 'none') { console.log(`${o.build} ${o.step}: no pre-flight recorded. Run: ${again}`); return 1; }
  const L = [`${o.build} ${o.step}: pre-flight ${fresh.toUpperCase()} · ${record.at || '(no time)'} · ${record.checks.length} check(s), ${record.generators.length} generator(s), ${record.changed} changed file(s)`];
  if (fresh === 'stale') L.push(`recorded green for ${String(record.head).slice(0, 9) || '(no commit)'}, HEAD is now ${head.slice(0, 9)}: a later commit made it stale. Run: ${again}`);
  for (const g of record.generators.filter((x) => !x.ok)) { L.push(`FAILED generator  ${g.command}`); for (const p of g.dirty) L.push(`    ${p}`); }
  for (const c of record.checks.filter((x) => !x.ok)) {
    L.push(`FAILED ${c.id}  ${c.command}`);
    for (const f of findingsOf(c.output)) L.push(`  ${place(f)}`);
    if (c.output) L.push(indent(tailOf(c.output, 2000)));
  }
  if (fresh === 'red') L.push(`Fix it, commit, then run: ${again}`);
  console.log(L.join('\n'));
  return fresh === 'green' ? 0 : 1;
}

/** Run the CLI; resolves to the exit code. */
export async function main(argv = process.argv.slice(2)) {
  let o;
  try { o = parseArgs(argv); } catch (e) { console.error(e.message); console.error(USAGE); return 2; }
  if (o.help || !o.cmd) { (o.help ? console.log : console.error)(USAGE); return o.help ? 0 : 2; }
  if (o.cmd === 'run') return run(o);
  if (o.cmd === 'status') return status(o);
  console.error(`unknown command ${o.cmd}`);
  console.error(USAGE);
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
