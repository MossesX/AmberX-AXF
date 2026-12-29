#!/usr/bin/env node
/**
 * The reference copy of the original pipeline (the old console's build-orchestrator plugin at commit b55cb0029, and
 * every file it imports) is whole and unchanged, and nothing runs it.
 *
 *   node apps/devconsole/plugins/pipeline/reference/verify.mjs          the copy against MANIFEST.sha256
 *   node apps/devconsole/plugins/pipeline/reference/verify.mjs --git    the same, and both against the commit itself
 *
 * Checks, each one failing the run:
 *   1. every file the manifest names is in b55cb002/ under its original path plus ".ref", and its SHA-256 is the
 *      manifest's;
 *   2. b55cb002/ holds no other file, and none that does not end in ".ref" (so no scanner, test runner or import
 *      can pick one up as live code);
 *   3. no code of the pipeline plugin outside this folder names the copy (it is switched on and run by nothing);
 *   4. with --git (or when the commit is in this clone): every file's blob in the commit hashes to the manifest's
 *      value, and the manifest's list of the plugin's own files is the commit's whole folder. A clone that does not
 *      have the commit (CI's shallow one) says so and skips only this check, unless --git asked for it.
 *
 * It reads and hashes; it changes nothing.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const COMMIT = 'b55cb002901b284d022010985890bed846b795d8';
export const PLUGIN = 'apps/console-web/plugins/build-orchestrator';
const HERE = dirname(fileURLToPath(import.meta.url));
const COPY = join(HERE, 'b55cb002');
const PIPELINE = resolve(HERE, '..');
const REPO = resolve(HERE, '../../../../..');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));

/** The manifest: [{ path, sha }] in the order written. */
export function manifest() {
  return readFileSync(join(HERE, 'MANIFEST.sha256'), 'utf8').split('\n').filter(Boolean).map((line) => {
    const at = line.indexOf('  ');
    return { sha: line.slice(0, at), path: line.slice(at + 2) };
  });
}

/** The copy against the manifest. → problems (plain lines, [] when whole). */
export function checkCopy(list = manifest()) {
  const problems = [];
  const expected = new Set();
  for (const { path, sha: want } of list) {
    const file = join(COPY, `${path}.ref`);
    expected.add(file);
    if (!existsSync(file)) { problems.push(`missing: ${path}`); continue; }
    const got = sha(readFileSync(file));
    if (got !== want) problems.push(`different: ${path} (the copy is ${got.slice(0, 12)}, the original ${want.slice(0, 12)})`);
  }
  for (const file of walk(COPY)) {
    if (!file.endsWith('.ref')) problems.push(`not a reference file (no .ref ending): ${relative(HERE, file)}`);
    else if (!expected.has(file)) problems.push(`not in the manifest: ${relative(HERE, file)}`);
  }
  return problems;
}

/** Nothing of the plugin outside this folder names the copy. → problems. */
export function checkUnused() {
  const problems = [];
  const code = /\.(py|ts|tsx|mjs|js|cjs|json|sh)$/;
  const look = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (p !== HERE && e.name !== 'node_modules' && e.name !== '__pycache__') look(p); continue; }
      if (code.test(e.name) && /reference\/b55cb002|\.ref['"`]/.test(readFileSync(p, 'utf8'))) problems.push(`names the reference copy: ${relative(PIPELINE, p)}`);
    }
  };
  look(PIPELINE);
  return problems;
}

/** The manifest against the commit's own blobs. → { skipped } or { problems }. */
export function checkCommit(list = manifest()) {
  const git = (args) => execFileSync('git', args, { cwd: REPO, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
  try { git(['cat-file', '-e', `${COMMIT}^{commit}`]); } catch { return { skipped: `commit ${COMMIT.slice(0, 9)} is not in this clone` }; }
  const problems = [];
  const tree = new Map(git(['ls-tree', '-r', COMMIT]).toString().split('\n').filter(Boolean).map((l) => { const [meta, p] = l.split('\t'); return [p, meta.split(' ')[2]]; }));
  for (const { path, sha: want } of list) {
    const blob = tree.get(path);
    if (!blob) { problems.push(`not in the commit: ${path}`); continue; }
    const got = sha(git(['cat-file', 'blob', blob]));
    if (got !== want) problems.push(`the manifest is wrong for ${path} (the commit has ${got.slice(0, 12)})`);
  }
  const listed = new Set(list.map((x) => x.path));
  for (const p of tree.keys()) if (p.startsWith(`${PLUGIN}/`) && !listed.has(p)) problems.push(`a file of the original plugin is not in the manifest: ${p}`);
  return { problems };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const list = manifest();
  const problems = [...checkCopy(list), ...checkUnused()];
  const commit = checkCommit(list);
  if (commit.skipped && process.argv.includes('--git')) problems.push(`asked for --git, but ${commit.skipped}`);
  problems.push(...(commit.problems ?? []));
  for (const p of problems) console.error(`✗ ${p}`);
  const own = list.filter((x) => x.path.startsWith(`${PLUGIN}/`)).length;
  if (problems.length) { console.error(`✗ pipeline reference: ${problems.length} problem(s) in ${list.length} file(s)`); process.exit(1); }
  console.log(`✓ pipeline reference: ${list.length} files match their SHA-256 (${own} of the original plugin, ${list.length - own} it imports), nothing else in the folder, nothing names it; ${commit.skipped ? `not compared with the commit (${commit.skipped})` : `the commit ${COMMIT.slice(0, 9)} has the same ${list.length} hashes`}`);
}
