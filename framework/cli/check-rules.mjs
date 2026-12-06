#!/usr/bin/env node
/**
 * The rules list CI enforces (check-rules@1), read from the axf-check@1 header of every check script. One true source:
 * the generated list every build reads before any code is written (_claude/rules/CHECK-RULES.md) and the checks a step
 * must pass before it may finish both come from framework/core/check-rules.mjs, which reads the headers.
 *
 *   node framework/cli/check-rules.mjs list [--json]                every check: id, command, the paths it applies to, its rules
 *   node framework/cli/check-rules.mjs for <path>… [--json]         the checks and generators a change to those paths must pass
 *   node framework/cli/check-rules.mjs for --changed [--base <ref>] [--json]   the same, for this branch's changes (git diff <base>...HEAD)
 *   node framework/cli/check-rules.mjs render [--stdout]            write the generated rules list (_claude/rules/CHECK-RULES.md)
 *   node framework/cli/check-rules.mjs --check                      exit 1 when the committed list differs from a fresh render
 *
 * Options: --root <dir> reads another checkout (a sandbox, a test repo); default is this repo.
 * Exit codes: 0 ok, 1 the committed list is stale or missing (--check), 2 bad usage or a header that cannot be read.
 * The list is generated: never edit CHECK-RULES.md by hand, change the header of the check and run `render`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect, selectFor, renderRules } from '../core/check-rules.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
/** The generated rules list, repo-relative. */
export const RULES_PATH = '_claude/rules/CHECK-RULES.md';

const USAGE = `usage:
  node framework/cli/check-rules.mjs list [--json]
  node framework/cli/check-rules.mjs for <path>… [--json]
  node framework/cli/check-rules.mjs for --changed [--base <ref>] [--json]
  node framework/cli/check-rules.mjs render [--stdout]
  node framework/cli/check-rules.mjs --check
options: --root <dir>`;

/** Split argv into a command, positional paths and flags. */
export function parseArgs(argv) {
  const out = { cmd: null, paths: [], json: false, check: false, stdout: false, changed: false, base: null, root: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--check') out.check = true;
    else if (a === '--stdout') out.stdout = true;
    else if (a === '--changed') out.changed = true;
    else if (a === '--base') out.base = argv[++i] ?? null;
    else if (a.startsWith('--base=')) out.base = a.slice(7);
    else if (a === '--root') out.root = argv[++i] ?? null;
    else if (a.startsWith('--root=')) out.root = a.slice(7);
    else if (a === '-h' || a === '--help' || a === 'help') out.help = true;
    else if (!out.cmd && !a.startsWith('--')) out.cmd = a;
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else out.paths.push(a);
  }
  if (out.check && !out.cmd) out.cmd = 'check';
  if (out.cmd === 'check') out.check = true;
  return out;
}

/** A fresh render of the whole list, and the list it came from. */
export function freshRender(root = REPO) {
  const list = collect(root);
  return { list, text: renderRules(list) };
}

/** Does the committed rules list match a fresh render? { ok, path, exists, expected, actual } */
export function checkRendered(root = REPO) {
  const { list, text } = freshRender(root);
  const path = join(root, RULES_PATH);
  const exists = existsSync(path);
  const actual = exists ? readFileSync(path, 'utf8') : null;
  return { ok: exists && actual === text, path, exists, expected: text, actual, list };
}

/** The paths this branch changed against base (default origin/main), committed and not. */
export function changedPaths(root = REPO, base = null) {
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  const ref = base || 'origin/main';
  const out = new Set();
  const diff = git('diff', '--name-only', `${ref}...HEAD`);
  if (diff.status !== 0) throw new Error(`git diff ${ref}...HEAD failed: ${(diff.stderr || '').trim()}`);
  for (const l of diff.stdout.split('\n')) if (l.trim()) out.add(l.trim());
  const st = git('status', '--porcelain', '--untracked-files=all');
  if (st.status === 0) {
    for (const l of st.stdout.split('\n')) {
      if (!l.trim()) continue;
      const p = l.slice(3).split(' -> ').pop().replace(/^"|"$/g, '');
      if (p) out.add(p);
    }
  }
  return [...out].sort();
}

const listIssues = (list) => {
  const L = [];
  for (const p of list.problems ?? []) L.push(`problem  ${p.file}${p.line ? `:${p.line}` : ''}: ${p.error}`);
  for (const f of list.missing ?? []) L.push(`missing  ${f}: CI runs it but it carries no axf-check@1 header`);
  for (const n of list.notes ?? []) L.push(`note     ${n}`);
  return L;
};

function printList(list) {
  const L = [];
  for (const c of list.checks ?? []) {
    L.push(`${c.id}${c.heavy ? '  (heavy)' : ''}${c.inCi === false ? '  (not run by CI)' : ''}`);
    L.push(`  check:   ${c.command}`);
    L.push(`  applies: ${(c.applies ?? []).join(', ')}`);
    for (const g of c.generates ?? []) L.push(`  commits: ${g.command} → ${(g.outputs ?? []).join(', ')}`);
    for (const r of c.rules ?? []) L.push(`  - ${r.text}${r.pattern ? ` (${r.pattern})` : ''}`);
    L.push('');
  }
  if (!(list.checks ?? []).length) L.push('No check carries an axf-check@1 header yet.', '');
  L.push(`${(list.checks ?? []).length} check(s), ${(list.generators ?? []).length} generator(s)`);
  L.push(...listIssues(list));
  console.log(L.join('\n'));
}

function printFor(sel) {
  const L = [`paths: ${sel.paths.length ? sel.paths.join(', ') : '(none)'}`, ''];
  if (!sel.checks.length) L.push('No CI check applies to these paths.');
  else {
    L.push('Checks to run:');
    for (const c of sel.checks) L.push(`  ${c.heavy ? `node framework/cli/agent-slots.mjs heavy -- ${c.command}` : c.command}   # ${c.id} (${(c.paths ?? []).join(', ')})`);
  }
  if (sel.generators.length) {
    L.push('', 'Generators (run, then commit their output):');
    for (const g of sel.generators) L.push(`  ${g.command}   → ${(g.outputs ?? []).join(', ')}`);
  }
  if (sel.rules.length) {
    L.push('', 'Rules:');
    for (const r of sel.rules) L.push(`  ${r.direct ? '*' : '-'} ${r.text}${r.pattern ? ` (${r.pattern})` : ''}  [${r.check}]`);
  }
  console.log(L.join('\n'));
}

/** Run the CLI; returns the exit code. */
export function main(argv = process.argv.slice(2)) {
  let o;
  try { o = parseArgs(argv); } catch (e) { console.error(e.message); console.error(USAGE); return 2; }
  if (o.help || !o.cmd) { (o.help ? console.log : console.error)(USAGE); return o.help ? 0 : 2; }
  const root = o.root ? resolve(o.root) : REPO;

  if (o.cmd === 'list') {
    const list = collect(root);
    if (o.json) console.log(JSON.stringify(list, null, 2));
    else printList(list);
    return (list.problems ?? []).length ? 2 : 0;
  }

  if (o.cmd === 'for') {
    let paths = o.paths;
    if (o.changed) {
      try { paths = [...new Set([...paths, ...changedPaths(root, o.base)])]; } catch (e) { console.error(e.message); return 2; }
    }
    if (!paths.length) { console.error('for: give one or more paths, or --changed'); console.error(USAGE); return 2; }
    const sel = selectFor(paths, collect(root));
    if (o.json) console.log(JSON.stringify(sel, null, 2));
    else printFor(sel);
    return 0;
  }

  if (o.cmd === 'render') {
    const { list, text } = freshRender(root);
    for (const l of listIssues(list)) console.error(l);
    if (o.stdout) { process.stdout.write(text); return 0; }
    const path = join(root, RULES_PATH);
    const before = existsSync(path) ? readFileSync(path, 'utf8') : null;
    if (before === text) { console.log(`${RULES_PATH} is up to date (${(list.checks ?? []).length} checks)`); return 0; }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    console.log(`wrote ${RULES_PATH} (${(list.checks ?? []).length} checks)`);
    return 0;
  }

  if (o.cmd === 'check') {
    const r = checkRendered(root);
    for (const l of listIssues(r.list)) console.error(l);
    if (r.ok) { console.log(`${RULES_PATH} matches the check headers`); return 0; }
    console.error(r.exists
      ? `${RULES_PATH} differs from a fresh render: run \`node framework/cli/check-rules.mjs render\` and commit it (do not edit it by hand)`
      : `${RULES_PATH} is missing: run \`node framework/cli/check-rules.mjs render\` and commit it`);
    return 1;
  }

  console.error(`unknown command ${o.cmd}`);
  console.error(USAGE);
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
