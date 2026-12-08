#!/usr/bin/env node
/**
 * The checks of build watchdog-rule-support-builds (the builds behind the Tighten Up Watchdog rule decisions), run
 * together. The build's 40 steps were written side by side on their own branches, so a checkout may hold some of its
 * checks and not others: each check is reported as passed, failed or missing, and so is each part the build adds.
 *
 *   node framework/spec/check-watchdog-rule-support.mjs                  run every check that is present
 *   node framework/spec/check-watchdog-rule-support.mjs --strict         a missing check or part fails the run too
 *   node framework/spec/check-watchdog-rule-support.mjs --only ci-skip,features
 *   node framework/spec/check-watchdog-rule-support.mjs --list           what would run, nothing is started
 *   node framework/spec/check-watchdog-rule-support.mjs --json           the result as one JSON document
 *   node framework/spec/check-watchdog-rule-support.mjs --timeout 300    seconds a single check may take (default 240)
 *
 * After the checks it lists the seams between steps: places where one step's part has to be called by another step's
 * file. A seam is closed, open (both sides are here and nothing joins them) or not here yet. Read from the files, not run.
 *
 * Exit 0: every check that is present passed (with --strict: every check and part is present and passed, no seam open).
 * Exit 1: a check failed, or with --strict something is missing or open. Exit 2: bad arguments.
 *
 * Report: _claude/builds/reports/watchdog-rule-support-builds.md.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const BUILD = 'watchdog-rule-support-builds';

/**
 * The build's checks. `file` is run with node from the repo root; `steps` are the build steps the check covers;
 * `needs` are the files the check reads that the build adds (a check without them cannot say anything yet).
 */
export const CHECKS = [
  { id: 'watchdog-rules', label: 'Watchdog rules (watchdog-rules@1)', steps: ['s3'],
    file: 'framework/spec/check-watchdog-rules.mjs', needs: ['framework/core/watchdog-rules.mjs'] },
  { id: 'landing-line', label: 'Landing line and the one-try fix rule', steps: ['s9'],
    file: 'framework/spec/check-landing-line.mjs', needs: ['framework/spec/fixtures/landing-line.json'] },
  { id: 'ci-skip', label: 'CI skip: no automatic skips', steps: ['s11'],
    file: 'framework/spec/check-ci-skip.mjs', needs: ['apps/console-web/plugins/gate/server/ci_skip_route.py'] },
  { id: 'ci-skip-flow', label: 'CI skip flow on the lander', steps: ['s11'],
    file: 'framework/spec/check-ci-skip-flow.mjs', needs: [] },
  { id: 'lander-hooks', label: 'Lander hooks: step groups, main moved', steps: ['s12'],
    file: 'framework/spec/check-lander-hooks.mjs',
    needs: ['framework/core/step-groups.mjs', 'deploy/lander/hooks/step-groups.mjs', 'deploy/lander/hooks/main-moved.mjs'] },
  { id: 'completely-landed', label: 'Completely landed and the install check', steps: ['s13'],
    file: 'framework/spec/check-completely-landed.mjs',
    needs: ['framework/core/completely-landed.mjs', 'deploy/lander/hooks/install-check.mjs'] },
  { id: 'build-pipeline', label: 'Build pipeline: the queue action records who asked', steps: ['s6'],
    file: 'framework/spec/check-build-pipeline.mjs', needs: ['framework/spec/fixtures/build-pipeline.json'] },
  { id: 'pipeline-policy', label: 'Pipeline policy: one retry and one alert setting', steps: ['s7'],
    file: 'framework/spec/check-pipeline-policy.mjs', needs: ['framework/core/pipeline-policy.mjs'] },
  { id: 'emergency-builds', label: 'Emergency builds (emergency-builds@1)', steps: ['s8'],
    file: 'framework/spec/check-emergency-builds.mjs', needs: ['framework/core/emergency-builds.mjs'] },
  { id: 'features', label: 'Features table (features@1)', steps: ['s19'],
    file: 'framework/spec/check-features.mjs', needs: ['framework/core/features.mjs', 'framework/cli/features.mjs'] },
  { id: 'settings-store', label: 'Settings store (settings-store@1)', steps: ['s26'],
    file: 'framework/spec/check-settings-store.mjs', needs: ['framework/core/settings-store.mjs'] },
  { id: 'session-checkin', label: 'Session check-in: writes blocked until checked in', steps: ['s17'],
    file: 'framework/spec/check-session-checkin.mjs', needs: ['.claude/hooks/session-checkin.mjs'] },
  { id: 'agent-job', label: 'Agent jobs are builds store records', steps: ['s35'],
    file: 'framework/spec/check-agent-job.mjs', needs: [] },
  { id: 'rebuild-log', label: 'Rebuild log from the builds store', steps: ['s33'],
    file: 'framework/spec/check-rebuild-log.mjs', needs: ['framework/cli/rebuild-log.mjs'] },
  { id: 'builds-store', label: 'Builds store: the rule 25 fields', steps: ['s1'],
    file: 'framework/spec/check-builds-store.mjs', needs: [] },
];

/**
 * The parts the build adds that have no check in the list above (their tests live with them): one file per step that
 * is only there once the step has landed. Reported as present or missing, never run.
 */
export const PARTS = [
  { step: 's2', label: 'Rule support tables in axf-data', file: 'services/axf-data/tables.py', has: 'rule_decision_log' },
  { step: 's8', label: 'Emergency build module', file: 'apps/console-web/plugins/build-orchestrator/emergency.mjs' },
  { step: 's10', label: 'Lander hook loader and hooks folder', file: 'deploy/lander/hooks/README.md' },
  { step: 's15', label: 'Headless brief writer', file: 'deploy/headless-brief.mjs' },
  { step: 's16', label: 'Session start contract', file: 'framework/spec/SESSION-START.md' },
  { step: 's20', label: 'Features viewer plugin', file: 'apps/console-web/plugins/features-viewer/plugin.json' },
  { step: 's25', label: 'Model triage settings plugin', file: 'apps/console-web/plugins/model-triage-settings/plugin.json' },
  { step: 's27', label: 'Settings store, server side', file: 'apps/console-web/server/settings_store.py' },
  { step: 's28', label: 'Rule decisions plugin: seed and server', file: 'apps/console-web/plugins/rule-decisions/plugin.json' },
  { step: 's29', label: 'Rule decisions grid', file: 'apps/console-web/plugins/rule-decisions/web/grid' },
  { step: 's30', label: 'Rule decision log and rule settings panels', file: 'apps/console-web/plugins/rule-decisions/web/log' },
  { step: 's31', label: 'Build rules store on data-store@1', file: 'apps/console-web/plugins/gate/build-rules-store.mjs' },
  { step: 's32', label: 'UI Review shots job', file: 'deploy/ui-review-shots.mjs' },
  { step: 's36', label: 'Build orchestrator context menu', file: 'apps/console-web/plugins/build-orchestrator/web/contextMenu.ts' },
  { step: 's36', label: 'Plan Studio 2.0 context menu', file: 'apps/console-web/plugins/plan-studio-2/web/contextMenu.ts' },
  { step: 's38', label: 'Secret scan workflow', file: '.github/workflows/secret-scan.yml' },
  { step: 's38', label: 'Main protection plan (not applied)', file: 'deploy/github/protect-main.mjs' },
];

const has = (rel, root) => existsSync(join(root, rel));
const text = (rel, root) => { try { return readFileSync(join(root, rel), 'utf8'); } catch { return ''; } };

/** Whether any file under `rel` (a file or a folder, node_modules and tests left out) matches `re`, `skip` files aside. */
export function mentions(rel, re, root = ROOT, { skip = [], ext = /\.(mjs|js|ts|tsx|py|sh|json|yml)$/ } = {}) {
  const at = join(root, rel);
  let st; try { st = statSync(at); } catch { return false; }
  if (st.isFile()) return !skip.includes(rel) && ext.test(rel) && re.test(text(rel, root));
  let names = []; try { names = readdirSync(at); } catch { return false; }
  return names.some((n) => !/^(node_modules|dist|test|tests|__pycache__)$/.test(n) && !/\.test\.[a-z]+$/.test(n) && mentions(`${rel}/${n}`, re, root, { skip, ext }));
}

/**
 * The seams between steps. `needs` are the files both sides bring: without them the seam is not here yet. `closed`
 * answers whether something joins the two sides in this checkout.
 */
export const SEAMS = [
  { id: 'install-check-hook', steps: ['s10', 's13'], label: 'The lander loads the install check as a post-merge hook',
    needs: ['deploy/lander/hooks/install-check.mjs', 'deploy/lander/hooks/README.md'],
    // the loader takes { id, stage, run } as named exports or as the default export
    closed: (root) => { const t = text('deploy/lander/hooks/install-check.mjs', root); return /^export default\b/m.test(t) || (/^export const id\b/m.test(t) && /^export const stage\b/m.test(t)); } },
  { id: 'settings-store-mounted', steps: ['s27'], label: 'The console mounts the settings store routes at boot',
    needs: ['apps/console-web/server/routes_settings_store.py'],
    closed: (root) => mentions('apps/console-web/server', /routes_settings_store/, root, { skip: ['apps/console-web/server/routes_settings_store.py', 'apps/console-web/server/settings_store.py'] }) },
  { id: 'ci-skip-route', steps: ['s11'], label: 'The gate plugin includes the person-only Skip CI route',
    needs: ['apps/console-web/plugins/gate/server/ci_skip_route.py'],
    closed: (root) => mentions('apps/console-web/plugins/gate/server', /ci_skip_route/, root, { skip: ['apps/console-web/plugins/gate/server/ci_skip_route.py'] }) },
  { id: 'queue-ask-callers', steps: ['s6', 's5'], label: 'The orchestrator queues through queueAsk (who asked, his words)',
    needs: ['framework/spec/fixtures/build-pipeline.json'],
    closed: (root) => mentions('apps/console-web/plugins/build-orchestrator', /\bqueueAsk\b/, root) || mentions('framework/cli', /\bqueueAsk\b/, root) },
  { id: 'watchdog-rules-watchers', steps: ['s3', 's4'], label: 'A watcher on the VPS judges with watchdog-rules@1',
    needs: ['framework/core/watchdog-rules.mjs'],
    closed: (root) => mentions('deploy', /watchdog-rules\.mjs/, root) || mentions('apps/console-web/plugins/build-orchestrator', /watchdog-rules\.mjs/, root) },
  { id: 'emergency-rule-dispatcher', steps: ['s8', 's5'], label: 'The dispatcher follows the emergency rule module',
    needs: ['apps/console-web/plugins/build-orchestrator/emergency.mjs'],
    closed: (root) => mentions('apps/console-web/plugins/build-orchestrator', /['"]\.\/emergency\.mjs['"]/, root, { skip: ['apps/console-web/plugins/build-orchestrator/emergency.mjs'] }) },
  { id: 'pipeline-policy-readers', steps: ['s7', 's4', 's5'], label: 'A doer outside the settings plugin reads pipeline-policy@1',
    needs: ['framework/core/pipeline-policy.mjs'],
    closed: (root) => mentions('deploy', /pipeline-policy\.mjs/, root) || mentions('apps/console-web/plugins/build-orchestrator', /pipeline-policy\.mjs/, root) },
  { id: 'lander-notify-types', steps: ['s9', 's12'], label: 'The lander\'s new alert types are declared in a notify.json',
    needs: ['deploy/lander/hooks/main-moved.mjs'],
    closed: (root) => mentions('apps/console-web/plugins', /lander\.main-moved/, root, { ext: /notify\.json$/ }) },
  { id: 'secret-scan-called', steps: ['s38'], label: 'CI calls the secret scan workflow',
    needs: ['.github/workflows/secret-scan.yml'],
    closed: (root) => mentions('.github/workflows', /secret-scan\.yml/, root, { skip: ['.github/workflows/secret-scan.yml'] }) || mentions('deploy/lander', /secret-scan/, root) },
  { id: 'ui-review-shots-scheduled', steps: ['s32'], label: 'Something on the VPS starts the UI Review shots job',
    needs: ['deploy/ui-review-shots.mjs'],
    closed: (root) => mentions('deploy', /ui-review-shots\.mjs/, root, { skip: ['deploy/ui-review-shots.mjs', 'deploy/test-ui-review-shots.mjs'], ext: /\.(mjs|sh|service|timer|json)$/ }) },
  { id: 'checks-in-ci', steps: ['s40'], label: 'CI runs this build\'s new checks',
    needs: ['framework/spec/check-watchdog-rules.mjs'],
    closed: (root) => { const y = text('.github/workflows/android.yml', root); return /check-watchdog-rule-support\.mjs/.test(y) || ['check-watchdog-rules', 'check-lander-hooks', 'check-completely-landed', 'check-pipeline-policy', 'check-emergency-builds', 'check-features', 'check-settings-store', 'check-session-checkin', 'check-rebuild-log'].every((c) => y.includes(`${c}.mjs`)); } },
];

/** One seam's state: `closed`, `open`, or `absent` while a side is not in this checkout. */
export function seamState(seam, root = ROOT) {
  const { closed, ...rest } = seam;
  if (seam.needs.some((f) => !has(f, root))) return { ...rest, status: 'absent' };
  let ok = false; try { ok = !!closed(root); } catch { ok = false; }
  return { ...rest, status: ok ? 'closed' : 'open' };
}

/** Where a check stands before it is run: `ready`, or `missing` with the files that are not in this checkout. */
export function presence(check, root = ROOT) {
  const absent = [check.file, ...(check.needs ?? [])].filter((f) => !has(f, root));
  return absent.length ? { state: 'missing', absent } : { state: 'ready', absent: [] };
}

/** The last line of a check's output that says something: its own summary on a pass, the reason on a failure. */
export function lastLine(text) {
  const lines = String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  return (lines.at(-1) ?? '').slice(0, 300);
}

/** The first line that names what failed (a ✗ line or an assertion), else the last line. */
export function failureLine(out, err) {
  const lines = `${err ?? ''}\n${out ?? ''}`.split('\n').map((l) => l.trim()).filter(Boolean);
  const hit = lines.find((l) => /^(✗|✖|not ok\b|FAIL\b|AssertionError|Error:)/.test(l));
  return (hit ?? lines.at(-1) ?? '').slice(0, 300);
}

/** Run one check. `run` is the process runner (spawnSync by default; a test passes its own). */
export function runCheck(check, { root = ROOT, timeoutSec = 240, run = spawnSync } = {}) {
  const p = presence(check, root);
  if (p.state === 'missing') return { id: check.id, label: check.label, steps: check.steps, file: check.file, status: 'missing', absent: p.absent };
  const at = Date.now();
  const r = run(process.execPath, [check.file], { cwd: root, encoding: 'utf8', timeout: timeoutSec * 1000, maxBuffer: 64 * 1024 * 1024 });
  const ms = Date.now() - at;
  const base = { id: check.id, label: check.label, steps: check.steps, file: check.file, ms };
  if (r.status === 0) return { ...base, status: 'pass', said: lastLine(r.stdout) || lastLine(r.stderr) };
  const timedOut = r.error?.code === 'ETIMEDOUT' || (r.signal === 'SIGTERM' && ms >= timeoutSec * 1000);
  return {
    ...base, status: 'fail', exit: r.status ?? null,
    said: timedOut ? `no answer in ${timeoutSec} s` : r.error ? String(r.error.message) : failureLine(r.stdout, r.stderr),
  };
}

/** Whether a part is in this checkout. `has` on a part is a word its file must contain (a file that existed before). */
export function partState(part, root = ROOT, read = null) {
  if (!has(part.file, root)) return { ...part, status: 'missing' };
  if (!part.has) return { ...part, status: 'present' };
  const text = read ? read(join(root, part.file)) : '';
  return { ...part, status: text.includes(part.has) ? 'present' : 'missing' };
}

/** The totals and the verdict of a run. Missing checks, missing parts and open seams fail only a strict run. */
export function summarize(checks, parts, { strict = false, seams = [] } = {}) {
  const count = (list, s) => list.filter((x) => x.status === s).length;
  const totals = {
    checks: checks.length, passed: count(checks, 'pass'), failed: count(checks, 'fail'), missing: count(checks, 'missing'),
    parts: parts.length, partsPresent: count(parts, 'present'), partsMissing: count(parts, 'missing'),
    seams: seams.length, seamsClosed: count(seams, 'closed'), seamsOpen: count(seams, 'open'),
  };
  const ok = totals.failed === 0 && (!strict || (totals.missing === 0 && totals.partsMissing === 0 && totals.seamsOpen === 0));
  return { ok, strict, totals };
}

function parseArgs(argv) {
  const o = { strict: false, json: false, list: false, only: null, timeoutSec: 240 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--strict') o.strict = true;
    else if (a === '--json') o.json = true;
    else if (a === '--list') o.list = true;
    else if (a === '--only') { o.only = String(argv[i += 1] ?? '').split(',').map((x) => x.trim()).filter(Boolean); if (!o.only.length) throw new Error('--only <id[,id…]>'); }
    else if (a === '--timeout') { o.timeoutSec = Number(argv[i += 1]); if (!(o.timeoutSec > 0)) throw new Error('--timeout <seconds>'); }
    else throw new Error(`unknown argument ${a}`);
  }
  if (o.only) { const bad = o.only.filter((id) => !CHECKS.some((c) => c.id === id)); if (bad.length) throw new Error(`no check named ${bad.join(', ')} (see --list)`); }
  return o;
}

const MARK = { pass: '✓', fail: '✗', missing: '·', present: '✓', ready: ' ', closed: '✓', open: '○', absent: '·' };

async function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
  const read = (f) => readFileSync(f, 'utf8');
  const chosen = o.only ? CHECKS.filter((c) => o.only.includes(c.id)) : CHECKS;
  const parts = o.only ? [] : PARTS.map((p) => partState(p, ROOT, read));
  const seams = o.only ? [] : SEAMS.map((x) => seamState(x));

  if (o.list) {
    const rows = chosen.map((c) => ({ id: c.id, label: c.label, steps: c.steps, file: c.file, ...presence(c) }));
    if (o.json) { console.log(JSON.stringify({ build: BUILD, checks: rows, parts, seams }, null, 1)); return; }
    for (const r of rows) console.log(`${MARK[r.state === 'ready' ? 'ready' : 'missing']} ${r.id.padEnd(18)} ${r.steps.join(',').padEnd(4)} ${r.file}${r.state === 'missing' ? `  (missing: ${r.absent.join(', ')})` : ''}`);
    return;
  }

  const results = [];
  for (const c of chosen) {
    const r = runCheck(c, { timeoutSec: o.timeoutSec });
    results.push(r);
    if (!o.json) {
      const tail = r.status === 'missing' ? `not in this checkout: ${r.absent.join(', ')}` : `${r.said}${r.ms != null ? ` (${(r.ms / 1000).toFixed(1)} s)` : ''}`;
      console.log(`${MARK[r.status]} ${r.status.padEnd(7)} ${r.id.padEnd(18)} ${r.steps.join(',').padEnd(4)} ${tail}`);
    }
  }
  const sum = summarize(results, parts, { strict: o.strict, seams });
  if (o.json) { console.log(JSON.stringify({ build: BUILD, ...sum, checks: results, parts, seams }, null, 1)); process.exit(sum.ok ? 0 : 1); }

  if (parts.length) {
    console.log('\nParts without a check of their own:');
    for (const p of parts) console.log(`${MARK[p.status]} ${p.status.padEnd(7)} ${p.step.padEnd(4)} ${p.label} (${p.file})`);
  }
  if (seams.length) {
    console.log('\nSeams between steps:');
    for (const x of seams) console.log(`${MARK[x.status]} ${(x.status === 'absent' ? 'not yet' : x.status).padEnd(7)} ${x.steps.join(',').padEnd(10)} ${x.label}`);
  }
  const t = sum.totals;
  console.log(`\n${BUILD}: ${t.passed} of ${t.checks} checks passed, ${t.failed} failed, ${t.missing} missing`
    + (parts.length ? `; ${t.partsPresent} of ${t.parts} parts present` : '')
    + (seams.length ? `; ${t.seamsOpen} seam(s) open` : '')
    + (sum.ok ? '' : o.strict && !t.failed ? ' (strict: something is missing or open)' : ''));
  for (const r of results.filter((x) => x.status === 'fail')) console.error(`✗ ${r.id}: node ${r.file} (exit ${r.exit ?? 'none'}) ${r.said}`);
  process.exit(sum.ok ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
