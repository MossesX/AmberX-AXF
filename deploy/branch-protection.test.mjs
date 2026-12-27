#!/usr/bin/env node
/**
 * branch-protection: the ruleset the script would send, checked against the CI workflow. No network, no settings change.
 *
 *   node deploy/branch-protection.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTIONS_APP_ID, GATE_CHECK, REQUIRED_CHECKS, jobNames, jobsOf, missingChecks, notReporting, ruleset } from './branch-protection.mjs';
import { GATE_CONTEXT } from './sandbox-gate.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let n = 0; let failed = 0;
const ok = (c, msg) => { n += 1; if (c) console.log(`  ✓ ${msg}`); else { failed += 1; console.log(`  ✗ FAIL ${msg}`); } };

const yaml = readFileSync(join(HERE, '..', '.github/workflows/android.yml'), 'utf8');
const names = jobNames(yaml);
ok(names.length >= REQUIRED_CHECKS.length && names.includes('CI scope (what changed)'), `the workflow's job names are read (${names.length})`);
ok(missingChecks(yaml).length === 0, `every required check is a job of android.yml (${missingChecks(yaml).join('; ') || 'none missing'})`);
ok(JSON.stringify(missingChecks(yaml, ['No such job'])) === '["No such job"]', 'a renamed job is caught before it blocks every merge');
ok(JSON.stringify(jobNames('on: push\njobs:\n  a:\n    name: "Quoted: one"\n    steps:\n      - name: not a job\n  b:\n    runs-on: x\nother:\n  c:\n    name: nope\n')) === '["Quoted: one"]', 'job names: quotes stripped, step names and other sections ignored');

// the ruleset names only checks that really report on a build's commit: one that never reports blocks approved builds for good
ok(notReporting(yaml).length === 0, `every required check is reported on a build's branch: a named job, started by workflow_dispatch, no matrix, not kept to main (${notReporting(yaml).map((x) => `${x.check}: ${x.why}`).join('; ') || 'all report'})`);
ok(/^ {2}workflow_dispatch:/m.test(yaml) && !/^ {2}pull_request:/m.test(yaml), 'CI starts on a branch by workflow_dispatch (what the pipelines and the gate send); a pull request alone starts none');
const wf = (jobs, on = 'on:\n  push:\n    branches: [main]\n  workflow_dispatch:\n') => `name: x\n${on}jobs:\n${jobs}`;
ok(notReporting(wf('  a:\n    name: Build\n    runs-on: x\n'), ['Build']).length === 0 && notReporting(wf('  a:\n    name: Build\n    if: ${{ needs.s.outputs.web == \'true\' }}\n'), ['Build']).length === 0,
  'a job that only skips itself still reports (skipped counts as passed)');
ok(/no job/.test(notReporting(wf('  a:\n    name: Other\n'), ['Build'])[0]?.why ?? ''), 'a renamed or removed job is caught');
ok(/workflow_dispatch/.test(notReporting(wf('  a:\n    name: Build\n', 'on:\n  push:\n    branches: [main]\n'), ['Build'])[0]?.why ?? ''), 'a workflow that cannot be started on a branch is caught');
ok(/matrix/.test(notReporting(wf('  a:\n    name: Build\n    strategy:\n      matrix:\n        os: [a, b]\n'), ['Build'])[0]?.why ?? ''), 'a matrix job (its checks are named per leg) is caught');
ok(/push to main/.test(notReporting(wf("  a:\n    name: Build\n    if: ${{ github.event_name == 'push' && github.ref == 'refs/heads/main' }}\n"), ['Build'])[0]?.why ?? ''), 'a job kept to pushes on main is caught');
ok(jobsOf(yaml).find((j) => j.name === 'Close the CI build errors issue (main is green)') && !REQUIRED_CHECKS.includes('Close the CI build errors issue (main is green)') && !REQUIRED_CHECKS.includes('Always-on cheap checks (validate, tracker, CI scope)'),
  'jobs that do not report on every build (main only) are not required');

const r = ruleset();
const rule = (t) => r.rules.find((x) => x.type === t);
ok(r.enforcement === 'active' && r.target === 'branch' && r.conditions.ref_name.include.join() === '~DEFAULT_BRANCH', 'active, on the default branch');
ok(rule('required_status_checks').parameters.strict_required_status_checks_policy === true, 'the branch must be up to date before the merge');
ok(rule('required_status_checks').parameters.required_status_checks.length === REQUIRED_CHECKS.length + 1 && rule('required_status_checks').parameters.required_status_checks.every((c) => c.integration_id === ACTIONS_APP_ID && (REQUIRED_CHECKS.includes(c.context) || c.context === GATE_CHECK)), 'every required check must come from GitHub Actions');
ok(rule('required_status_checks').parameters.required_status_checks.some((c) => c.context === GATE_CHECK) && GATE_CHECK === GATE_CONTEXT && !names.includes(GATE_CHECK), "Brett's approval in the sandbox is required too (the gate's own status, never a job's name)");
ok(rule('pull_request')?.parameters.required_approving_review_count === 0 && !!rule('non_fast_forward') && !!rule('deletion'), 'PRs only (no approvals), no force push, no delete');
ok(r.bypass_actors.length === 0, 'nobody bypasses: no admin, no role, no user, no key');
ok(!rule('update'), 'no restrict-updates rule');

ok(ruleset({ enforcement: 'disabled' }).enforcement === 'disabled', 'the emergency path only switches enforcement');

const cli = (...args) => spawnSync(process.execPath, [join(HERE, 'branch-protection.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, AXF_GITHUB_ADMIN_TOKEN: '', AXF_GITHUB_REPO: 'example/none' } });
for (const cmd of ['apply', 'off']) { const c = cli(cmd); ok(c.status === 1 && /--yes/.test(c.stderr), `${cmd} without --yes changes nothing`); }

console.log(`${failed ? '✗' : '✓'} branch-protection: ${n - failed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
