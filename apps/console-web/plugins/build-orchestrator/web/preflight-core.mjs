/**
 * A step's pre-flight result as the step row draws it (preflight@1; build rules-first-every-build-step-knows-runs, Dec 2026).
 *
 * The API (GET /api/plugins/build-orchestrator/preflight/<build>/<step>) answers the recorded run:
 *   { $axf: 'preflight@1', state: 'green'|'red'|'stale'|'none', at, head, changed: [path],
 *     checks: [{ id, command, ok, ms, output }], generators: [{ command, ok, dirty: [path] }] }
 * A step without a run answers state 'none' (or a 404, read as 'none'). This module only shapes that answer for the
 * screen (PreflightResult.tsx); it never decides green or red itself, except that a run that says green while a check or
 * a generator failed is shown red, so the chip can never be greener than the run.
 */

export const PREFLIGHT_SCHEMA = 'preflight@1';
export const PREFLIGHT_STATES = Object.freeze(['green', 'red', 'stale', 'none']);

/** The API path under the plugin's routes (pluginApi prefixes /api/plugins/build-orchestrator/). */
export const preflightPath = (build, step) => `preflight/${encodeURIComponent(build)}/${encodeURIComponent(step)}`;

/** The step row's pre-flight target as the screen marks it (data-axf-target). */
export const preflightTarget = (build, step) => `row:${build}/step:${step}/preflight`;

/**
 * The console-control address it registers under, relative to the step row's scope (the DataGrid's step:<sN> scope
 * inside row:<build>). console-control@1 grammar: only a button may follow a step, so the segment is button:preflight
 * (press re-reads the result, state returns it).
 */
export const PREFLIGHT_CONTROL = 'button:preflight';

const str = (v) => (typeof v === 'string' ? v : '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const list = (v) => (Array.isArray(v) ? v : []);
const paths = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : typeof v === 'string' && v ? [v] : []);

/** A preflight@1 answer (or nothing) → the view model. Unknown or broken input reads as 'none'. */
export function preflightView(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const checks = list(r.checks).filter((c) => c && typeof c === 'object').map((c, i) => ({
    id: str(c.id) || `check-${i + 1}`, command: str(c.command), ok: c.ok === true, ms: num(c.ms), output: str(c.output),
  }));
  const generators = list(r.generators).filter((g) => g && typeof g === 'object').map((g) => {
    const dirty = paths(g.dirty);
    return { command: str(g.command), ok: g.ok === true && !dirty.length, dirty };
  });
  const failed = checks.filter((c) => !c.ok);
  const dirty = generators.filter((g) => g.dirty.length);
  const brokenGen = generators.filter((g) => !g.ok);
  let state = PREFLIGHT_STATES.includes(r.state) ? r.state : 'none';
  if (state === 'none' && (checks.length || generators.length) && str(r.at)) state = failed.length || brokenGen.length ? 'red' : 'green';
  if (state === 'green' && (failed.length || brokenGen.length)) state = 'red';
  return {
    state, at: str(r.at), head: str(r.head), changed: paths(r.changed), checks, generators, failed, dirty,
    passed: checks.length - failed.length, total: checks.length,
  };
}

const CHIP = {
  green: { tone: 'success', label: 'Pre-flight green' },
  red: { tone: 'danger', label: 'Pre-flight red' },
  stale: { tone: 'warning', label: 'Pre-flight stale' },
  none: { tone: undefined, label: 'No pre-flight' },
};

/** The chip: tone (framework Chip tones) and its words. */
export function preflightChip(v) {
  const c = CHIP[v.state] ?? CHIP.none;
  const count = v.total ? ` · ${v.passed}/${v.total} checks` : '';
  return { tone: c.tone, label: `${c.label}${v.state === 'none' ? '' : count}` };
}

/** One plain line under the chip: what the state means for the step. */
export function preflightLine(v) {
  if (v.state === 'green') return v.dirty.length ? 'Checks passed, but a generator left output to commit.' : 'Every check for the files it touched passed. The step may finish.';
  if (v.state === 'red') return `${v.failed.length} check${v.failed.length === 1 ? '' : 's'} failed${v.dirty.length ? ` and ${v.dirty.length} generator${v.dirty.length === 1 ? '' : 's'} left output uncommitted` : ''}. The step fixes it in the same session before it may finish.`;
  if (v.state === 'stale') return `The branch moved on since this run${v.head ? ` (ran on ${v.head.slice(0, 9)})` : ''}. It runs again before the step may finish.`;
  return 'No pre-flight recorded yet. The step runs it before it may finish.';
}

/** "12 s", "850 ms", "2 min 5 s" for a check's time. */
export function fmtMs(ms) {
  if (ms === null || ms === undefined) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
}

/** "3 min ago" from an ISO time and now (ms). */
export function ranAgo(at, now = Date.now()) {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** The last lines of a failing output (the collapsed block shows these; the full text stays in the run record). */
export function outputTail(text, lines = 40) {
  const all = str(text).replace(/\s+$/, '').split('\n');
  return all.length > lines ? { text: all.slice(-lines).join('\n'), cut: all.length - lines } : { text: all.join('\n'), cut: 0 };
}

/**
 * Read one step's pre-flight through the plugin API client ({ call(path) }). A 404 (no run recorded, or the route not
 * deployed yet) reads as 'none'; any other failure is returned as { error }.
 */
export async function loadPreflight(api, build, step) {
  try {
    return { view: preflightView(await api.call(preflightPath(build, step))), error: '' };
  } catch (e) {
    if (e && e.status === 404) return { view: preflightView(null), error: '' };
    return { view: null, error: e instanceof Error ? e.message : String(e) };
  }
}
