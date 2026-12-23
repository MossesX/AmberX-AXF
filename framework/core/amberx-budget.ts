/**
 * The AmberX shell's speed and size budget (amberx-budget@1): the shell stays slim.
 *
 * Two budgets, both measured in CI by `amberx-budget.test.ts`, and the build fails when either goes over:
 *
 *   size   what a phone downloads to get the shell (the shell and every engine it carries, as one minified bundle,
 *          gzipped as it goes over the wire, and unpacked as the phone has to read it), and what the shell's own
 *          container runs (`apps/devconsole`).
 *   load   how long a phone takes from a cold start to a desktop it can use: making the connection, downloading the
 *          bundle and the first answer (the desktop, the look, the apps and every command), then reading the code
 *          and starting the shell.
 *
 * The phone is a fixed profile (`PHONE`), not the machine the check runs on: a mid-range phone on a slow 4G
 * connection, the profile mobile page-speed tools use. The download part is worked out from the bytes, so it is the
 * same on every machine; the part the processor does is timed on the machine and multiplied by the phone's slowdown.
 *
 * Raising a budget is a decision, made here in one place and seen in the diff; nothing else holds a number.
 * This file is pure: it measures nothing and stores nothing.
 */

export const BUDGET_FRAME = 'amberx-budget@1';

/** The phone the load time is worked out for: a mid-range phone on slow 4G. */
export const PHONE = Object.freeze({
  label: 'mid-range phone, slow 4G',
  /** one round trip to the server, ms */
  rttMs: 150,
  /** download speed, kilobits per second */
  downKbps: 1600,
  /** round trips before the first byte of the first download: name lookup, connection, encryption, request */
  setupRoundTrips: 4,
  /** round trips for each further request on the same connection */
  requestRoundTrips: 1,
  /** how many times slower than the measuring machine the phone's processor is */
  cpuSlowdown: 4,
});

export type PhoneProfile = typeof PHONE;

/** The budget. Sizes in bytes, times in milliseconds. */
export const BUDGET = Object.freeze({
  /** the shell as a phone downloads it (minified, gzipped) */
  shellGzipBytes: 300 * 1024,
  /** the same bundle unpacked: what the phone reads and keeps in memory */
  shellRawBytes: 900 * 1024,
  /** the container's own program (`apps/devconsole` → dist/host.mjs), as built for the image */
  hostRawBytes: 1400 * 1024,
  /** the first answer (GET /api/shell) with nothing installed, gzipped */
  firstAnswerGzipBytes: 8 * 1024,
  /** cold start to a usable desktop on the phone */
  loadMs: 3000,
});

export type BudgetKey = keyof typeof BUDGET;

export const BUDGET_LABELS: Readonly<Record<BudgetKey, string>> = Object.freeze({
  shellGzipBytes: 'shell bundle, gzipped (what the phone downloads)',
  shellRawBytes: 'shell bundle, unpacked (what the phone reads)',
  hostRawBytes: 'container program (apps/devconsole)',
  firstAnswerGzipBytes: 'first answer, gzipped (desktop, look, apps, commands)',
  loadMs: 'load time on the phone (cold start to a usable desktop)',
});

/** What was measured. `cpuMs` is the time the measuring machine took to read the bundle and start the shell. */
export interface BudgetMeasure {
  shellGzipBytes: number;
  shellRawBytes: number;
  hostRawBytes: number;
  firstAnswerGzipBytes: number;
  cpuMs: number;
}

export interface LoadTime {
  /** making the connection and asking for the two downloads */
  connectMs: number;
  /** the bytes coming down */
  downloadMs: number;
  /** reading the code and starting the shell, on the phone's processor */
  cpuMs: number;
  totalMs: number;
}

const whole = (n: number): number => Math.round(n);
const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

/** How long the phone takes: connection, download, then the processor's part. */
export function loadTime(m: Pick<BudgetMeasure, 'shellGzipBytes' | 'firstAnswerGzipBytes' | 'cpuMs'>, phone: PhoneProfile = PHONE): LoadTime {
  const connectMs = (phone.setupRoundTrips + phone.requestRoundTrips) * phone.rttMs;
  const bytesPerMs = (phone.downKbps * 1000) / 8 / 1000;
  const downloadMs = (m.shellGzipBytes + m.firstAnswerGzipBytes) / bytesPerMs;
  const cpuMs = m.cpuMs * phone.cpuSlowdown;
  return { connectMs: whole(connectMs), downloadMs: whole(downloadMs), cpuMs: whole(cpuMs), totalMs: whole(connectMs + downloadMs + cpuMs) };
}

export interface BudgetLine {
  key: BudgetKey;
  label: string;
  unit: 'bytes' | 'ms';
  measured: number;
  budget: number;
  /** how much of the budget is used, 0 to 1 and beyond */
  used: number;
  ok: boolean;
}

export interface BudgetVerdict {
  $axf: typeof BUDGET_FRAME;
  ok: boolean;
  phone: string;
  load: LoadTime;
  lines: BudgetLine[];
  /** one plain sentence per budget that is over, or per number that could not be measured */
  over: string[];
}

const kb = (n: number): string => `${(n / 1024).toFixed(1)} KB`;
export const budgetText = (n: number, unit: 'bytes' | 'ms'): string => (unit === 'bytes' ? kb(n) : `${whole(n)} ms`);

/** Measured against the budget. A number that is missing or not a number counts as over: nothing passes unmeasured. */
export function budgetVerdict(m: BudgetMeasure, budget: Readonly<Record<BudgetKey, number>> = BUDGET, phone: PhoneProfile = PHONE): BudgetVerdict {
  const load = loadTime(m, phone);
  const measured: Record<BudgetKey, number> = {
    shellGzipBytes: m.shellGzipBytes,
    shellRawBytes: m.shellRawBytes,
    hostRawBytes: m.hostRawBytes,
    firstAnswerGzipBytes: m.firstAnswerGzipBytes,
    loadMs: load.totalMs,
  };
  const lines: BudgetLine[] = [];
  const over: string[] = [];
  const cpuKnown = isCount(m.cpuMs) && m.cpuMs > 0;
  for (const key of Object.keys(budget) as BudgetKey[]) {
    const unit = key.endsWith('Ms') ? 'ms' : 'bytes';
    const got = measured[key];
    const known = isCount(got) && got > 0 && (key !== 'loadMs' || cpuKnown);
    const ok = known && got <= budget[key];
    lines.push({ key, label: BUDGET_LABELS[key], unit, measured: known ? got : NaN, budget: budget[key], used: known ? got / budget[key] : NaN, ok });
    if (!known) over.push(`${BUDGET_LABELS[key]}: not measured`);
    else if (!ok) over.push(`${BUDGET_LABELS[key]}: ${budgetText(got, unit)} is over the budget of ${budgetText(budget[key], unit)} by ${budgetText(got - budget[key], unit)}`);
  }
  return { $axf: BUDGET_FRAME, ok: over.length === 0, phone: phone.label, load, lines, over };
}

/** The verdict as a small table for a log. */
export function budgetReport(v: BudgetVerdict): string {
  const rows = v.lines.map((l) => {
    const got = Number.isFinite(l.measured) ? budgetText(l.measured, l.unit) : 'not measured';
    const pct = Number.isFinite(l.used) ? `${Math.round(l.used * 100)}%` : '-';
    return `  ${l.ok ? 'ok  ' : 'OVER'}  ${l.label}: ${got} of ${budgetText(l.budget, l.unit)} (${pct})`;
  });
  const l = v.load;
  return [
    `${BUDGET_FRAME} on a ${v.phone}`,
    ...rows,
    `  load time = connection ${l.connectMs} ms + download ${l.downloadMs} ms + processor ${l.cpuMs} ms`,
  ].join('\n');
}
