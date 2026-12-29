#!/usr/bin/env node
/**
 * split-run.mjs — the one-shot split call, run inside the build's own split session (pipeline.mjs splitOnce starts it:
 * tmux session axf-<build>-split--splitter). The expected-state watchdog judges every `claude -p` by the tmux session
 * it runs in; a split call that ran as a bare child of the dispatcher belonged to no session and was stopped as a stray.
 *
 *   node split-run.mjs <dir>     <dir>/job.json = { args, input, env, cwd, timeoutMs } → <dir>/result.json =
 *                                { status, signal, stdout, stderr, error }
 * The job file carries the login's environment: it is deleted before the call starts. The result is written whole
 * (a temp file, then a rename), so the dispatcher never reads half an answer.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { process.stderr.write('usage: split-run.mjs <dir>\n'); process.exit(2); }
const jobFile = join(dir, 'job.json');
let out;
try {
  const job = JSON.parse(readFileSync(jobFile, 'utf8'));
  rmSync(jobFile, { force: true });
  const r = spawnSync('claude', job.args, { input: job.input, encoding: 'utf8', timeout: job.timeoutMs, env: job.env, cwd: job.cwd, maxBuffer: 8 * 1024 * 1024 });
  out = { status: r.status, signal: r.signal || '', stdout: r.stdout || '', stderr: r.stderr || '', error: r.error ? String(r.error.message) : '' };
} catch (e) {
  out = { status: null, signal: '', stdout: '', stderr: '', error: `the split job could not be read: ${String(e?.message ?? e).slice(0, 200)}` };
}
const tmp = join(dir, `result.${process.pid}.tmp`);
writeFileSync(tmp, JSON.stringify(out), { mode: 0o600 }); // axf-data: not data (the split call's one answer back to the waiting dispatcher, in its private temp folder)
renameSync(tmp, join(dir, 'result.json'));
