/**
 * The AmberX shell's speed and size budget, measured (amberx-budget@1): the shell stays slim.
 *
 *   (cd apps/devconsole && npm ci) && npx -y tsx framework/core/amberx-budget.test.ts
 *
 * Measures, with nothing written anywhere (the bundles are made in memory):
 *   - the shell as a phone downloads it: `amberx-shell.ts` and everything it carries, one minified bundle, its size
 *     gzipped and unpacked
 *   - the container's own program, built the way `apps/devconsole`'s build script builds it
 *   - the first answer (GET /api/shell: the desktop, the look, the apps, every command), gzipped
 *   - the time to read the bundle and start the shell up to a desktop: a new process each run, the middle run of
 *     several, multiplied by the phone's slowdown (`PHONE` in amberx-budget.ts)
 *
 * Fails when:
 *   - a size or the load time on the phone is over its budget (`BUDGET` in amberx-budget.ts), or could not be measured
 *   - the bundle does not start a shell with a desktop, a look and commands (a size of something that does not run
 *     is not a measure)
 *   - the gate itself does not bite: a number over the budget, or a missing one, must fail the verdict
 *   - the container is no longer built the way this check measures it
 *
 * Needs esbuild, the bundler `apps/devconsole` already builds with (its `npm ci`); `--json` prints the verdict.
 */
import { shellView } from '../../apps/devconsole/server/host';
import { BUDGET, BUDGET_FRAME, BUDGET_LABELS, PHONE, budgetReport, budgetVerdict, loadTime, type BudgetKey, type BudgetMeasure } from './amberx-budget';
import { createAmberxShell } from './amberx-shell';

const node = (m: string): Promise<any> => import(`node:${m}`);

/** How many times the start is timed; the middle one counts. */
const RUNS = 7;

/** Timed in a new process each run: reads the bundle from its input, then times reading the code and starting the shell. */
const TIMER = `
let code = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { code += d; });
process.stdin.on('end', async () => {
  const t0 = performance.now();
  const AX = new Function(code + '\\n;return AmberXShell;')();
  const t1 = performance.now();
  const shell = AX.createAmberxShell();
  const desktop = await shell.desktop();
  const skin = await shell.skin();
  const commands = shell.commands();
  const apps = shell.apps();
  const t2 = performance.now();
  process.stdout.write(JSON.stringify({ readMs: t1 - t0, startMs: t2 - t1, frame: shell.frame, desktop: !!desktop, skin: !!skin, commands: commands.length, apps: apps.length, engines: shell.engines.ids.length }));
});
`;

async function main() {
  const fs = await node('fs');
  const path = await node('path');
  const url = await node('url');
  const zlib = await node('zlib');
  const cp = await node('child_process');
  const mod = await node('module');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const ROOT = path.resolve(here, '../..');
  const json = process.argv.includes('--json');

  let failed = 0;
  let passed = 0;
  function check(name: string, ok: unknown, detail = '') {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
  }

  /* ------------------------------------------------------------------ the gate bites (no measuring needed) */

  const fits: BudgetMeasure = { shellGzipBytes: 100_000, shellRawBytes: 300_000, hostRawBytes: 400_000, firstAnswerGzipBytes: 2_000, cpuMs: 50 };
  const keys = Object.keys(BUDGET) as BudgetKey[];
  check('the budget is amberx-budget@1 and cannot be changed in place', BUDGET_FRAME === 'amberx-budget@1' && Object.isFrozen(BUDGET) && Object.isFrozen(PHONE));
  check('it has a load-time budget on a phone and a bundle-size budget', BUDGET.loadMs > 0 && BUDGET.shellGzipBytes > 0 && BUDGET.shellRawBytes >= BUDGET.shellGzipBytes && PHONE.cpuSlowdown >= 1 && PHONE.rttMs > 0 && PHONE.downKbps > 0);
  check('every budget has a plain label', keys.every((k) => typeof BUDGET_LABELS[k] === 'string' && BUDGET_LABELS[k].length > 0));
  check('a measure inside the budget passes', budgetVerdict(fits).ok && budgetVerdict(fits).over.length === 0, budgetVerdict(fits).over.join('; '));
  const lt = loadTime({ shellGzipBytes: 200_000, firstAnswerGzipBytes: 0, cpuMs: 100 }, { ...PHONE, rttMs: 100, downKbps: 1600, setupRoundTrips: 4, requestRoundTrips: 1, cpuSlowdown: 4 });
  check('load time = connection + download + processor × the phone\'s slowdown', lt.connectMs === 500 && lt.downloadMs === 1000 && lt.cpuMs === 400 && lt.totalMs === 1900, JSON.stringify(lt));
  for (const k of keys.filter((x) => x !== 'loadMs') as Array<Exclude<BudgetKey, 'loadMs'>>) {
    const v = budgetVerdict({ ...fits, [k]: BUDGET[k] + 1 });
    check(`one byte over fails: ${k}`, !v.ok && v.over.length >= 1 && v.lines.find((l) => l.key === k)?.ok === false);
    check(`exactly on the budget passes: ${k}`, budgetVerdict({ ...fits, [k]: BUDGET[k] }, { ...BUDGET, loadMs: 1e9 }).ok);
    for (const bad of [NaN, 0, -1, undefined as never]) check(`not measured fails: ${k} = ${bad}`, !budgetVerdict({ ...fits, [k]: bad }).ok);
  }
  const slow = budgetVerdict({ ...fits, cpuMs: BUDGET.loadMs });
  check('a slow start fails the load time only', !slow.ok && slow.over.length === 1 && slow.lines.find((l) => l.key === 'loadMs')?.ok === false, slow.over.join('; '));
  check('a bigger download makes the load time longer', loadTime({ ...fits, shellGzipBytes: fits.shellGzipBytes * 2 }).totalMs > loadTime(fits).totalMs);
  check('a start that was not timed fails', !budgetVerdict({ ...fits, cpuMs: NaN }).ok && !budgetVerdict({ ...fits, cpuMs: 0 }).ok);
  check('the report names what is over', budgetReport(slow).includes('OVER') && !budgetReport(budgetVerdict(fits)).includes('OVER'));

  /* ------------------------------------------------------------------ measure */

  let esbuild: any = null;
  for (const from of ['apps/devconsole/package.json', 'apps/console-web/package.json']) {
    try { esbuild = mod.createRequire(path.join(ROOT, from))('esbuild'); break; } catch { /* the next place */ }
  }
  check('the bundler is installed', esbuild, 'run: (cd apps/devconsole && npm ci)');
  if (!esbuild) { console.log(`amberx-budget: ${passed} passed, ${failed} failed (nothing measured)`); process.exit(1); }

  const build = async (o: Record<string, unknown>): Promise<string> => {
    const r = await esbuild.build({ bundle: true, write: false, logLevel: 'silent', absWorkingDir: ROOT, ...o });
    return r.outputFiles[0].text as string;
  };
  const bytes = (s: string): number => Buffer.byteLength(s, 'utf8');
  const gzip = (s: string): number => zlib.gzipSync(Buffer.from(s, 'utf8'), { level: 9 }).length;

  // the shell as a phone gets it
  const phoneBundle = { entryPoints: ['framework/core/amberx-shell.ts'], platform: 'browser', target: 'es2022', minify: true };
  const shellJs = await build({ ...phoneBundle, format: 'esm' });
  // the same code in a form a new process can read from its input and time
  const timedJs = await build({ ...phoneBundle, format: 'iife', globalName: 'AmberXShell' });
  check('the timed bundle is the bundle the phone gets', Math.abs(bytes(timedJs) - bytes(shellJs)) < bytes(shellJs) * 0.01, `${bytes(timedJs)} vs ${bytes(shellJs)} bytes`);

  // the container's program, as its build script makes it
  const script = String(JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/devconsole/package.json'), 'utf8')).scripts?.build ?? '');
  const hostFlags = ['esbuild server/main.ts', '--bundle', '--platform=node', '--format=esm', '--target=node22', '--external:pg', '--outfile=dist/host.mjs'];
  check('the container is built the way this check measures it', hostFlags.every((f) => script.includes(f)) && script.split(/\s+/).length === hostFlags.length + 1, script);
  const hostJs = await build({ entryPoints: ['apps/devconsole/server/main.ts'], platform: 'node', format: 'esm', target: 'node22', external: ['pg'] });

  // the first answer
  const firstAnswer = JSON.stringify(await shellView(createAmberxShell()));

  // reading the code and starting the shell, a new process each run
  const runs: Array<{ readMs: number; startMs: number; frame: string; desktop: boolean; skin: boolean; commands: number; apps: number; engines: number }> = [];
  for (let i = 0; i < RUNS; i++) {
    const r = cp.spawnSync(process.execPath, ['-e', TIMER], { input: timedJs, encoding: 'utf8', maxBuffer: 1 << 26 });
    try { runs.push(JSON.parse(r.stdout)); } catch { check(`run ${i + 1} started the shell`, false, String(r.stderr || r.error || 'no answer').slice(0, 400)); }
  }
  check(`the start was timed ${RUNS} times`, runs.length === RUNS);
  const first = runs[0];
  check('the bundle starts a shell with a desktop, a look and commands', first && first.frame === 'amberx-shell@1' && first.desktop && first.skin && first.commands > 0 && first.engines > 0, JSON.stringify(first));
  const cpu = runs.map((r) => r.readMs + r.startMs).sort((a, b) => a - b);
  const cpuMs = cpu.length ? cpu[Math.floor(cpu.length / 2)] : NaN;

  const measure: BudgetMeasure = { shellGzipBytes: gzip(shellJs), shellRawBytes: bytes(shellJs), hostRawBytes: bytes(hostJs), firstAnswerGzipBytes: gzip(firstAnswer), cpuMs };
  const verdict = budgetVerdict(measure);

  /* ------------------------------------------------------------------ the budget */

  for (const l of verdict.lines) check(`inside the budget: ${l.label}`, l.ok, verdict.over.find((o) => o.startsWith(l.label)) ?? '');
  check('the verdict and its lines agree', verdict.ok === verdict.lines.every((l) => l.ok) && verdict.lines.length === keys.length);

  if (json) console.log(JSON.stringify({ ...verdict, measure, runs: cpu.map((n) => Math.round(n * 10) / 10) }, null, 2));
  else {
    console.log(budgetReport(verdict));
    console.log(`  processor: ${cpuMs.toFixed(1)} ms here (middle of ${cpu.length} runs, ${cpu[0]?.toFixed(1)} to ${cpu[cpu.length - 1]?.toFixed(1)} ms) × ${PHONE.cpuSlowdown} on the phone`);
  }
  console.log(`amberx-budget: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
