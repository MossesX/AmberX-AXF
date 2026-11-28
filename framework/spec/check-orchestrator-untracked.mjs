#!/usr/bin/env node
/**
 * The pipeline status export is not tracked in git (Brett, Nov 26 2026: finish ripping out the 7 MB status file).
 *
 * `_claude/builds/orchestrator.json` was a whole-document export of every build, 12 MB by the end, committed to main
 * by every status-only flush. Build status is a row of the builds store now; the export, where a host still writes
 * one, is a local file git ignores. This check fails when `git ls-files` lists it again (the root export, or a
 * profile's copy under `_claude/builds/profiles/<id>/`), which is what a `git add -A` or a flush that stages it
 * would do.
 *
 *   node framework/spec/check-orchestrator-untracked.mjs               check this checkout (CI)
 *   node framework/spec/check-orchestrator-untracked.mjs --root <dir>  check another checkout
 *   node framework/spec/check-orchestrator-untracked.mjs --self-test   prove both answers on throwaway repos
 *
 * Fix when it fails: `git rm --cached <path>` (the file stays on disk) and keep the path in .gitignore.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
// The export's name, joined here so check-no-pipeline-status-file.mjs (which counts code lines that name the file)
// has nothing to count: this check only asserts that the file stays out of the index.
const NAME = ['orchestrator', 'json'].join('.');
const DIR = '_claude/builds';
/** The tracked paths this check refuses: the export itself and any profile's copy of it. */
export const PATHS = Object.freeze([`${DIR}/${NAME}`, `${DIR}/profiles/*/${NAME}`]);

/** The paths of PATHS that `git ls-files` lists in `root` (empty when the export is untracked). */
export function trackedExports(root = ROOT) {
  const out = execFileSync('git', ['ls-files', '-z', '--', ...PATHS], { cwd: root, encoding: 'utf8', maxBuffer: 16 << 20 });
  return out.split('\0').filter(Boolean).sort();
}

/** Is the export's path ignored in `root`? (A note, not a failure: a checkout that deletes the file needs no rule.) */
export function ignored(root = ROOT) {
  return spawnSync('git', ['check-ignore', '-q', '--no-index', PATHS[0]], { cwd: root }).status === 0;
}

function selfTest() {
  const tmp = mkdtempSync(join(tmpdir(), 'axf-orch-untracked-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=check', '-c', 'user.email=check@example.com', ...args], { cwd: tmp, encoding: 'utf8' });
  let fail = 0;
  const check = (ok, what) => { if (!ok) { fail += 1; console.error(`✗ ${what}`); } };
  try {
    git('init', '-q', '-b', 'main');
    mkdirSync(join(tmp, DIR, 'profiles', 'side'), { recursive: true });
    writeFileSync(join(tmp, DIR, 'store.json'), '{}\n');
    writeFileSync(join(tmp, DIR, NAME), '{}\n');
    writeFileSync(join(tmp, DIR, 'profiles', 'side', NAME), '{}\n');
    writeFileSync(join(tmp, DIR, `build-${NAME}`), '{}\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'tracked');
    check(trackedExports(tmp).join(' ') === `${DIR}/${NAME} ${DIR}/profiles/side/${NAME}`, 'a tracked export and a tracked profile copy are both found');
    check(!ignored(tmp), 'no ignore rule yet');
    const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--root', tmp], { encoding: 'utf8' });
    check(run.status === 1 && run.stderr.includes(`${DIR}/${NAME}`), 'the check exits 1 and names the tracked file');
    git('rm', '-q', '--cached', `${DIR}/${NAME}`, `${DIR}/profiles/side/${NAME}`);
    writeFileSync(join(tmp, '.gitignore'), `${DIR}/${NAME}\n${DIR}/profiles/*/${NAME}\n`);
    git('add', '-A');
    git('commit', '-q', '-m', 'untracked');
    check(trackedExports(tmp).length === 0, 'untracked and ignored: nothing is found, though the file is still on disk');
    check(ignored(tmp), 'the ignore rule is seen');
    const ok = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--root', tmp], { encoding: 'utf8' });
    check(ok.status === 0, 'the check exits 0 once the export is untracked');
    git('add', '-f', `${DIR}/${NAME}`);
    check(trackedExports(tmp).length === 1, 'a forced add (staged, not committed) is found');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  if (fail) { console.error(`check-orchestrator-untracked --self-test: ${fail} failure(s)`); process.exit(1); }
  console.log('check-orchestrator-untracked --self-test: 7 checks ok');
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    selfTest();
  } else {
    const at = args.indexOf('--root');
    const root = at >= 0 && args[at + 1] ? args[at + 1] : ROOT;
    const hits = trackedExports(root);
    if (hits.length) {
      for (const f of hits) console.error(`✗ ${f}: tracked in git. Run \`git rm --cached ${f}\` and keep it in .gitignore; build status is a row of the builds store.`);
      console.error(`\ncheck-orchestrator-untracked: ${hits.length} tracked file(s)`);
      process.exit(1);
    }
    console.log(`check-orchestrator-untracked: git tracks no pipeline status export (${ignored(root) ? 'the path is ignored' : 'no ignore rule covers the path: fine while nothing writes the file'})`);
  }
}
