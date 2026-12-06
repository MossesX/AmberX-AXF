#!/usr/bin/env node
/* axf-check@1 {"id":"ci-shallow-clone","command":"node framework/spec/check-ci-shallow-clone.mjs","applies":[".github/workflows/android.yml","framework/spec/check-ci-shallow-clone.mjs"],"rules":[{"text":"The CI scope job never checks out with fetch-depth: 0.","pattern":".github/workflows/android.yml"},{"text":"No workflow step runs git fetch or git pull with --unshallow.","pattern":".github/workflows/android.yml"},{"text":"The bounded fetch plus capped deepen gives the same changed-file list as a full clone; at the cap the two-dot fallback names every file the full clone names.","pattern":".github/workflows/android.yml"}],"generates":[]} */
/**
 * CI shallow-clone guard: the workflow never goes back to a full-history checkout for the changed-file list.
 *
 * Two rules on .github/workflows/android.yml, each failure names the line:
 *   1. the 'CI scope (what changed)' job never checks out with fetch-depth: 0 (that checkout alone took 9.5 min on
 *      PR 1072 and 15 min on PR 1073);
 *   2. no step anywhere in the file runs `git fetch` (or pull) with --unshallow (the sweep's unshallow was still
 *      running 18 min into the job on PR 1073).
 *
 * And a self-test of the replacement: a throwaway origin in a temp dir, cloned shallow (depth 2, blob:none), then a
 * bounded fetch of the base branch plus a capped deepen loop until `git merge-base` resolves. The changed-file list it
 * gives must equal the list from a full clone; when the cap is hit, the two-dot fallback must still name every file
 * the full clone names (a shallow clone may run more checks, never fewer).
 *
 *   node framework/spec/check-ci-shallow-clone.mjs               workflow rules + self-test
 *   node framework/spec/check-ci-shallow-clone.mjs --lint-only   workflow rules only
 *   node framework/spec/check-ci-shallow-clone.mjs --self-test   self-test only
 *   node framework/spec/check-ci-shallow-clone.mjs --file <yml>  check another workflow file
 *
 * Plain Node and git, no install.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const WORKFLOW = '.github/workflows/android.yml';
export const SCOPE_JOB = 'CI scope (what changed)';

/** A line without its comment (YAML and shell both use #): a full-line comment, or ` # …` to the end. */
export const code = (line) => (/^\s*#/.test(line) ? '' : line.replace(/\s#.*$/, ''));

/** The jobs of a workflow: [{ key, name, start, end }] with 1-based line numbers, `end` inclusive. */
export function jobsOf(text) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^jobs:\s*(#.*)?$/.test(l));
  if (at < 0) return [];
  const jobs = [];
  for (let i = at + 1; i < lines.length; i++) {
    if (/^\S/.test(lines[i]) && !/^#/.test(lines[i])) break; // the next top-level key ends `jobs:`
    const key = /^ {2}([A-Za-z_][\w-]*):\s*(#.*)?$/.exec(lines[i]);
    if (key) { if (jobs.length) jobs.at(-1).end = i; jobs.push({ key: key[1], name: key[1], start: i + 1, end: lines.length }); continue; }
    const name = /^ {4}name:\s*(.+?)\s*$/.exec(code(lines[i]));
    if (name && jobs.length) jobs.at(-1).name = name[1].replace(/^(['"])(.*)\1$/, '$2');
  }
  return jobs;
}

/** The rule failures of a workflow text: [{ line, rule, message }]. */
export function lint(text, { file = WORKFLOW } = {}) {
  const lines = text.split('\n');
  const out = [];
  const scope = jobsOf(text).find((j) => j.name === SCOPE_JOB);
  if (!scope) out.push({ line: 1, rule: 'scope-job', message: `${file}: no job named '${SCOPE_JOB}' (renamed? update SCOPE_JOB in this guard)` });
  else {
    for (let n = scope.start; n <= scope.end; n++) {
      if (/fetch-depth:\s*(['"]?)0\1\s*([,}]|$)/.test(code(lines[n - 1]))) {
        out.push({ line: n, rule: 'fetch-depth-0', message: `${file}:${n}: the '${SCOPE_JOB}' job checks out the whole history (fetch-depth: 0); use a shallow clone plus a bounded base fetch` });
      }
    }
  }
  // A command can run over several lines (`\` continuations): join them, report the line that says --unshallow.
  for (let i = 0; i < lines.length; i++) {
    if (!/--unshallow\b/.test(code(lines[i]))) continue;
    let first = i;
    while (first > 0 && /\\\s*$/.test(code(lines[first - 1]))) first--;
    const cmd = lines.slice(first, i + 1).map(code).join(' ');
    if (/\bgit\b[^|;&]*\b(fetch|pull)\b/.test(cmd) || first === i) {
      out.push({ line: i + 1, rule: 'unshallow', message: `${file}:${i + 1}: a step fetches with --unshallow (the whole history); fetch the base with a bounded depth instead` });
    }
  }
  return out;
}

// ── self-test ────────────────────────────────────────────────────────────────────────────────────────────────────

const GIT_ENV = {
  ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'guard', GIT_AUTHOR_EMAIL: 'guard@example.invalid', GIT_COMMITTER_NAME: 'guard', GIT_COMMITTER_EMAIL: 'guard@example.invalid',
};
function git(cwd, args, { allowFail = false } = {}) {
  const r = spawnSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' });
  if (r.error) throw r.error;
  if (r.status !== 0 && !allowFail) throw new Error(`git ${args.join(' ')} (in ${cwd}): ${r.stderr.trim().slice(-400)}`);
  return { code: r.status, out: r.stdout.trim() };
}
const names = (s) => s.split('\n').filter(Boolean).sort();

/**
 * The changed-file list the way the workflow gets it on a shallow clone: one bounded fetch of the base branch, then
 * deepen both sides a little at a time until the merge base is there (at most `maxRounds` rounds), then a diff from
 * the merge base. No merge base inside the cap = the two-dot diff against the base tip.
 * Returns { files, how: 'merge-base' | 'two-dot', rounds }.
 */
export function shallowChangedFiles(cwd, { base = 'main', head = 'HEAD', step = 2, maxRounds = 10 } = {}) {
  const baseRef = `refs/remotes/origin/${base}`;
  const spec = `+refs/heads/${base}:${baseRef}`;
  git(cwd, ['fetch', '-q', '--no-tags', '--filter=blob:none', '--depth=1', 'origin', spec]);
  const headBranch = git(cwd, ['rev-parse', '--abbrev-ref', head]).out;
  const headSpec = headBranch && headBranch !== 'HEAD' ? [`+refs/heads/${headBranch}:refs/remotes/origin/${headBranch}`] : [];
  let rounds = 0;
  let mb = git(cwd, ['merge-base', baseRef, head], { allowFail: true });
  while ((mb.code || !mb.out) && rounds < maxRounds) {
    rounds++;
    git(cwd, ['fetch', '-q', '--no-tags', '--filter=blob:none', `--deepen=${step}`, 'origin', spec, ...headSpec]);
    mb = git(cwd, ['merge-base', baseRef, head], { allowFail: true });
  }
  if (!mb.code && mb.out) return { files: names(git(cwd, ['diff', '--name-only', mb.out, head]).out), how: 'merge-base', rounds };
  return { files: names(git(cwd, ['diff', '--name-only', baseRef, head]).out), how: 'two-dot', rounds };
}

/** Build the throwaway origin: main with history, a branch cut from the middle of it, main moving on afterwards. */
function makeOrigin(dir) {
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'uploadpack.allowFilter', 'true']);
  git(dir, ['config', 'uploadpack.allowAnySHA1InWant', 'true']);
  const put = (path, body) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), body); };
  const commit = (msg) => { git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', msg]); };
  for (let i = 1; i <= 6; i++) { put(`docs/note-${i}.md`, `note ${i}\n`); put('framework/core/engine.mjs', `export const v = ${i};\n`); commit(`main ${i}`); }
  put('apps/web/old.css', 'a{}\n'); commit('main 7 (the fork point)');
  git(dir, ['checkout', '-q', '-b', 'feature']);
  put('apps/web/new.tsx', 'export {};\n'); commit('feature 1: add a file');
  put('framework/core/engine.mjs', 'export const v = 100;\n'); commit('feature 2: change a file');
  rmSync(join(dir, 'apps/web/old.css')); commit('feature 3: delete a file');
  put('docs/note-1.md', 'note 1, edited on the branch\n'); commit('feature 4: the head commit');
  git(dir, ['checkout', '-q', 'main']);
  for (let i = 8; i <= 12; i++) { put(`server/main-only-${i}.py`, `x = ${i}\n`); commit(`main ${i} (after the fork)`); }
  // A second head, the lander's shape: the branch with the latest main merged in.
  git(dir, ['checkout', '-q', '-b', 'feature-merged', 'feature']);
  git(dir, ['merge', '-q', '--no-ff', '-m', 'Merge main into feature', 'main']);
  git(dir, ['checkout', '-q', 'main']);
}

export function selfTest() {
  const results = [];
  const ok = (c, what) => results.push({ ok: !!c, what });
  const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);

  // The rules, on small workflow texts.
  const wf = (scopeWith, sweepRun) => [
    'name: CI', 'on:', '  push:', 'jobs:', '  ci-scope:', `    name: ${SCOPE_JOB}`, '    steps:', '      - uses: actions/checkout@v4',
    `        with: ${scopeWith}`, '  light:', '    name: Light', '    steps:', '      - uses: actions/checkout@v4', '        with: { fetch-depth: 0 }',
    '  engine:', '    name: Build engine sweep (Node)', '    steps:', `      - run: ${sweepRun}`, '',
  ].join('\n');
  const good = wf('{ fetch-depth: 2, filter: "blob:none" }   # not fetch-depth: 0', 'git fetch -q --no-tags --depth=1 origin main && node x.mjs   # no --unshallow here');
  eq(lint(good), [], 'a shallow workflow passes (comments and other jobs do not count)');
  eq(lint(wf('{ fetch-depth: 0 }', 'node x.mjs')).map((f) => [f.rule, f.line]), [['fetch-depth-0', 9]], "fetch-depth: 0 in the scope job fails with its line");
  eq(lint(wf("{ fetch-depth: '0', filter: x }", 'node x.mjs')).map((f) => f.rule), ['fetch-depth-0'], 'a quoted 0 fails too');
  eq(lint(wf('{ fetch-depth: 20 }', 'node x.mjs')), [], 'fetch-depth: 20 is not 0');
  eq(lint(wf('{ fetch-depth: 2 }', '(git fetch -q --unshallow origin || true) && node x.mjs')).map((f) => [f.rule, f.line]), [['unshallow', 18]], 'git fetch --unshallow fails with its line');
  eq(lint(wf('{ fetch-depth: 2 }', '|\n          git fetch -q \\\n            --unshallow origin')).map((f) => [f.rule, f.line]), [['unshallow', 20]], '--unshallow on a continuation line fails with its line');
  eq(lint(good.replace(SCOPE_JOB, 'Something else')).map((f) => f.rule), ['scope-job'], 'a missing scope job fails (the guard never passes on nothing)');
  eq(jobsOf(good).map((j) => [j.key, j.start, j.end]), [['ci-scope', 5, 9], ['light', 10, 14], ['engine', 15, 19]], 'job blocks and their lines');

  // The replacement, on a real (throwaway) repo.
  const tmp = mkdtempSync(join(tmpdir(), 'axf-shallow-'));
  try {
    const origin = join(tmp, 'origin');
    makeOrigin(origin);
    const url = pathToFileURL(origin).href;
    const expected = ['apps/web/new.tsx', 'apps/web/old.css', 'docs/note-1.md', 'framework/core/engine.mjs'];
    for (const branch of ['feature', 'feature-merged']) {
      const full = join(tmp, `full-${branch}`);
      git(tmp, ['clone', '-q', '--branch', branch, url, full]);
      const want = names(git(full, ['diff', '--name-only', git(full, ['merge-base', 'origin/main', 'HEAD']).out, 'HEAD']).out);
      eq(want, expected, `${branch}: the full clone's list is the branch's own four files`);

      const shallow = join(tmp, `shallow-${branch}`);
      git(tmp, ['clone', '-q', '--depth', '2', '--filter=blob:none', '--single-branch', '--branch', branch, url, shallow]);
      ok(git(shallow, ['rev-parse', '--is-shallow-repository']).out === 'true', `${branch}: the test clone is shallow`);
      ok(Number(git(shallow, ['rev-list', '--count', '--first-parent', 'HEAD']).out) === 2, `${branch}: depth 2`);
      const got = shallowChangedFiles(shallow);
      eq(got.how, 'merge-base', `${branch}: the merge base resolves inside the cap`);
      eq(got.files, want, `${branch}: shallow list equals the full clone's list`);
      ok(git(shallow, ['rev-parse', '--is-shallow-repository']).out === 'true', `${branch}: still shallow afterwards (never unshallowed)`);
      const total = Number(git(full, ['rev-list', '--count', '--all']).out);
      ok(Number(git(shallow, ['rev-list', '--count', '--all']).out) < total, `${branch}: fewer commits fetched than the full history has`);
      if (branch === 'feature') ok(got.rounds >= 1, 'feature: the merge base was outside depth 2, the deepen loop found it');
      if (branch === 'feature-merged') eq(got.rounds, 0, 'feature-merged: main merged in, the base fetch alone is enough');
    }
    // The cap hit: the two-dot fallback names at least every file the full clone names.
    const capped = join(tmp, 'shallow-capped');
    git(tmp, ['clone', '-q', '--depth', '2', '--filter=blob:none', '--single-branch', '--branch', 'feature', url, capped]);
    const fb = shallowChangedFiles(capped, { maxRounds: 0 });
    eq(fb.how, 'two-dot', 'cap hit: falls back to the two-dot diff');
    ok(expected.every((f) => fb.files.includes(f)), `cap hit: the fallback list holds every changed file (${JSON.stringify(fb.files)})`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return results;
}

// ── CLI ──────────────────────────────────────────────────────────────────────────────────────────────────────────

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const fileArg = args.includes('--file') ? args[args.indexOf('--file') + 1] : null;
  const file = fileArg || WORKFLOW;
  let n = 0; let failed = 0;
  if (!args.includes('--self-test')) {
    let text = null;
    try { text = readFileSync(resolve(ROOT, file), 'utf8'); } catch (e) { failed++; console.error(`FAIL ${file}: cannot read (${e.code || e.message})`); }
    n++;
    if (text !== null) for (const f of lint(text, { file })) { failed++; console.error(`FAIL ${f.message}`); }
  }
  if (!args.includes('--lint-only')) {
    let results;
    try { results = selfTest(); } catch (e) { results = [{ ok: false, what: `self-test: ${e.message}` }]; }
    for (const r of results) { n++; if (!r.ok) { failed++; console.error(`FAIL self-test: ${r.what}`); } }
  }
  if (failed) { console.error(`check-ci-shallow-clone: ${failed} failure(s)`); process.exit(1); }
  console.log(`check-ci-shallow-clone: ok (${n} checks)`);
}
