#!/usr/bin/env node
/* axf-check@1 {"id":"console-reach","command":"(cd apps/console-web && node ../../framework/cli/check-console-reach.mjs --require)","applies":["apps/console-web/src/**","apps/console-web/plugins/**","apps/console-web/scripts/reach-walk.mjs","framework/react/**","framework/libs/**","framework/spec/console-reach-baseline.json"],"rules":[{"text":"The reach walker (apps/console-web/scripts/reach-walk.mjs on the built console, with Playwright) finds no more unreachable, unlabeled, outranked or ambiguous names, or screens that fail to open, than framework/spec/console-reach-baseline.json allows (plus its tolerance). Counts only go down: lower them with --write-baseline after a real fix. CI runs it in the Theme swap step when ci-scope marks web or framework changed; without --require it skips when no built console or Playwright is there. Heavy: run it through agent-slots.","pattern":"framework/spec/console-reach-baseline.json"},{"text":"Every control on a console screen has an accessible name that is unique on its screen, so voice, MCP, REST and the CLI can reach it by name.","pattern":"aria-label"}],"generates":[]} */
/**
 * Console reach check (build whole-console-drivable-by-voice, s17): the reach walker as a CI ratchet.
 *
 * Runs apps/console-web/scripts/reach-walk.mjs on the built console (or reads a report it already wrote) and compares
 * its finding counts with framework/spec/console-reach-baseline.json. Counts only go down: a kind with more findings
 * than the baseline (plus its `tolerance`, a fraction: walks are timed, so a kind may sit a few percent over) fails; a
 * kind with fewer asks for the baseline to be lowered (--write-baseline).
 *
 *   node framework/cli/check-console-reach.mjs [--report <report.json>] [--write-baseline [--force]] [--json] [--require]
 *                                              [--dist <dir>] [--only <address prefix>] [--limit n] [--deep n] [--phone]
 *   axf console reach [same flags]                       · MCP console_reach · REST GET/POST /api/console-control/reach
 *
 * Without --report the walker runs first (it needs a built console and playwright: PLAYWRIGHT_DIR / PW_CHROMIUM as in
 * reach-walk.mjs). When neither is there the check is skipped (exit 0) unless --require is given. --only / --limit
 * walk part of the console: the result is printed but never compared with the baseline nor written to it.
 *
 * Exit: 0 at or under the baseline (or skipped), 1 over the baseline, 2 the walker could not run (--require).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const APP = join(ROOT, 'apps/console-web');
export const BASELINE = join(ROOT, 'framework/spec/console-reach-baseline.json');
export const WALKER = join(APP, 'scripts/reach-walk.mjs');
export const DEFAULT_REPORT = join(APP, '.reach-walk/report.json');
/** What the ratchet counts. failedScreens: screens the executor could not open. */
export const KINDS = ['unreachable', 'unlabeled', 'outranked', 'ambiguous', 'failedScreens'];

/** The counts the ratchet compares, from a reach-walk@1 report. */
export function countsOf(report) {
  const out = Object.fromEntries(KINDS.map((k) => [k, 0]));
  for (const i of report?.issues ?? []) if (i.kind in out) out[i.kind]++;
  out.failedScreens = Number(report?.failed ?? 0);
  return out;
}

/** Compare counts with a baseline: over (fails), under (lower it), and the verdict. */
export function compare(counts, baseline) {
  const base = baseline?.counts ?? {};
  const tol = Number(baseline?.tolerance ?? 0);
  const over = []; const under = [];
  for (const k of KINDS) {
    const b = base[k];
    if (b === undefined) { if (counts[k] > 0) over.push({ kind: k, now: counts[k], baseline: 0 }); continue; }
    // tolerance: a walk is timed (a screen that answers late checks fewer names), so a kind may sit a few percent over
    if (counts[k] > b + Math.ceil(b * tol)) over.push({ kind: k, now: counts[k], baseline: b });
    else if (counts[k] < b) under.push({ kind: k, now: counts[k], baseline: b });
  }
  return { ok: over.length === 0, over, under };
}

export function readBaseline(file = BASELINE) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

export function writeBaseline(counts, report, file = BASELINE) {
  const doc = {
    $axf: 'console-reach-baseline@1',
    note: 'Reach walker findings left in the console (apps/console-web/scripts/reach-walk.mjs). Counts only go down: CI fails when any kind goes over. Lower it after a real fix: node framework/cli/check-console-reach.mjs --write-baseline (or axf console reach --write-baseline).',
    at: new Date().toISOString().slice(0, 10),
    tolerance: readBaseline(file)?.tolerance ?? 0.03,
    walked: { targets: report?.targets ?? 0, opened: report?.opened ?? 0, elements: report?.elements ?? 0, checked: report?.reach?.checked ?? 0 },
    counts,
  };
  writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return doc;
}

/** Run the walker; answers { ran, code, report?, reason? }. */
export function walk({ out = DEFAULT_REPORT, dist, only, limit, deep, phone, quiet = true } = {}) {
  const a = [WALKER, '--out', out];
  if (dist) a.push('--dist', dist);
  if (only) a.push('--only', only);
  if (limit) a.push('--limit', String(limit));
  if (deep !== undefined) a.push('--deep', String(deep));
  if (phone) a.push('--phone');
  if (quiet) a.push('--quiet');
  const r = spawnSync(process.execPath, a, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 45 * 60_000 });
  if (r.status === 2) return { ran: false, code: 2, reason: (r.stderr || r.stdout || '').trim() };
  if (r.status !== 0 || !existsSync(out)) return { ran: false, code: r.status ?? 2, reason: (r.stderr || r.error?.message || 'walker failed').trim().slice(-600) };
  return { ran: true, code: 0, out, log: (r.stdout || '').trim(), report: JSON.parse(readFileSync(out, 'utf8')) };
}

/** The whole check as data (used by the CLI, `axf console reach`, MCP console_reach and REST). */
export function reach(opts = {}) {
  const partial = !!(opts.only || opts.limit);
  let report; let log = '';
  if (opts.report) {
    if (!existsSync(opts.report)) return { ok: false, skipped: true, code: 2, reason: `no report at ${opts.report}` };
    report = JSON.parse(readFileSync(opts.report, 'utf8'));
  } else {
    const w = walk(opts);
    if (!w.ran) return { ok: !opts.require, skipped: true, code: opts.require ? 2 : 0, reason: w.reason };
    report = w.report; log = w.log;
  }
  const counts = countsOf(report);
  const baseline = readBaseline();
  const res = { ok: true, partial, counts, baseline: baseline?.counts ?? null, at: report.at, walked: { targets: report.targets, opened: report.opened, failed: report.failed, elements: report.elements, checked: report.reach?.checked ?? 0 }, report: opts.report ?? opts.out ?? DEFAULT_REPORT, log };
  res.top = (report.issues ?? []).slice(0, 10).map((i) => ({ kind: i.kind, address: i.address, role: i.role, name: i.name, selector: i.selector, screens: i.screens?.length ?? 1 }));
  if (partial) return { ...res, code: 0, note: 'partial walk (--only / --limit): not compared with the baseline' };
  const c = compare(counts, baseline);
  if (opts.writeBaseline) {
    // a ratchet: the baseline is only lowered, never raised (--force for a deliberate reset, e.g. a walker change)
    if (baseline && !c.ok && !opts.force) return { ...res, ok: false, code: 1, over: c.over, under: c.under, note: 'refused: findings went up; fix them, or --force when the walker itself changed' };
    // each kind keeps the lower of the old baseline and this walk (a kind inside the tolerance never raises it)
    const lowered = opts.force || !baseline?.counts ? counts : Object.fromEntries(KINDS.map((k) => [k, Math.min(counts[k], baseline.counts[k] ?? counts[k])]));
    writeBaseline(lowered, report); return { ...res, code: 0, wrote: BASELINE };
  }
  return { ...res, ok: c.ok, code: c.ok ? 0 : 1, over: c.over, under: c.under };
}

const line = (r) => {
  if (r.skipped) return `console reach: skipped (${r.reason || 'walker unavailable'})`;
  const c = Object.entries(r.counts).map(([k, v]) => `${v} ${k}${r.baseline && r.baseline[k] !== undefined && !r.partial ? `/${r.baseline[k]}` : ''}`).join(', ');
  const head = `console reach: ${r.walked.opened}/${r.walked.targets} screens, ${r.walked.checked} names checked · ${c}`;
  if (r.wrote) return `${head}\nbaseline written → ${r.wrote}`;
  if (r.partial) return `${head}\n${r.note}`;
  const lines = [head];
  for (const o of r.over ?? []) lines.push(`  OVER  ${o.kind}: ${o.now} (baseline ${o.baseline}). See ${r.report.replace(/\.json$/, '.md')}`);
  for (const u of r.under ?? []) lines.push(`  lower ${u.kind}: ${u.now} (baseline ${u.baseline}). Run with --write-baseline`);
  lines.push(r.ok ? 'console reach: ok (at or under the baseline)' : 'console reach: FAILED (findings went up)');
  return lines.join('\n');
};

export async function main(argv = process.argv.slice(2)) {
  const flag = (k) => { const i = argv.indexOf(`--${k}`); return i < 0 ? undefined : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
  if (flag('help') || argv[0] === 'help') { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').replace(/^\/\* axf-check@1 .*\*\/\n/m, '').split('*/')[0]); return 0; }
  const r = reach({
    report: typeof flag('report') === 'string' ? resolve(flag('report')) : undefined,
    dist: typeof flag('dist') === 'string' ? resolve(flag('dist')) : undefined,
    only: typeof flag('only') === 'string' ? flag('only') : undefined,
    limit: Number(flag('limit')) || undefined,
    deep: flag('deep') !== undefined ? Number(flag('deep')) : undefined,
    phone: !!flag('phone'),
    require: !!flag('require'),
    writeBaseline: !!flag('write-baseline'),
    force: !!flag('force'),
  });
  if (flag('json')) console.log(JSON.stringify(r, null, 2)); else console.log(line(r));
  return r.code;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main());
