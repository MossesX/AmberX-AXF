/**
 * preflight@1 — what a build step must pass before it may finish (rules-first, Dec 5 2026; Brett: "It should go
 * without saying that you want to know the rules before you do the build").
 *
 * A step changed some files. The checks CI would run over those files, and the generators whose output it must
 * commit, are picked from the check-rules@1 list (framework/core/check-rules.mjs, read from the axf-check@1 header of
 * every check script) so the pre-flight runs the same commands CI runs: nothing is listed twice, nothing can drift.
 *
 * This module is pure: no file is read, nothing is spawned, no clock is read. The runner that reads git, runs the
 * commands and records the result is framework/cli/preflight.mjs.
 *
 *   plan(changedPaths, checkList)   → { paths, checks[], generators[], rules[], problems[] }: what to run, in order
 *   runLine(command, heavy)         → the shell line that runs a check (heavy ones through the agent-slots lock)
 *   isSessionFile(path)             → a file the session harness leaves in a worktree (never a change of the step)
 *   findingsOf(output)              → [{ file, line, col?, text }]: the file:line findings in a check's output
 *   cleanOutput(text) / tailOf(text, max)
 *   toRecord({ head, changed, checks, generators, at? })   → the preflight@1 record of a run
 *   isGreen(record)                 → every check and generator passed, nothing generated left uncommitted
 *   freshness(record, head)         → 'none' | 'red' | 'stale' | 'green': how the record stands against a HEAD
 */
import { selectFor } from './check-rules.mjs';

export const FRAME = 'preflight@1';
/** Heavy commands (npm/vite builds, Playwright) share a VPS-wide lock. */
export const HEAVY_PREFIX = 'node framework/cli/agent-slots.mjs heavy --';
/** The id of the check the runner adds when the files it checked are not all committed. */
export const COMMITTED_CHECK = 'worktree-committed';
/** The id of the check the runner adds when a changed check script carries a header that cannot be read. */
export const HEADERS_CHECK = 'check-headers';
/** How much of a failed check's output a record keeps (its tail: where a check says what is wrong). */
export const OUTPUT_MAX = 4000;

const posix = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
const uniq = (a) => [...new Set(a)];
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A file the session harness leaves untracked in a step's worktree: its brief, its lock and its logs (`.axf-*`, and
 * `*.log` / `*.jsonl` in the top folder). They are not a change of the step and are never committed.
 */
export function isSessionFile(path) {
  const p = posix(path);
  return !p.includes('/') && (/^\.axf-/.test(p) || /\.(log|jsonl)$/.test(p));
}

/** The shell line that runs one CI command. A heavy one goes through the lock, each `&&` part on its own. */
export function runLine(command, heavy = false) {
  const cmd = String(command ?? '').trim();
  if (!heavy || !cmd) return cmd;
  return cmd.split(/\s*&&\s*/).filter(Boolean).map((part) => (part.startsWith(HEAVY_PREFIX) ? part : `${HEAVY_PREFIX} ${part}`)).join(' && ');
}

/**
 * What a change to these paths must pass before the step may finish.
 *
 *   paths       the changed paths, repo-relative, each once, sorted (session files left out)
 *   checks      [{ id, command, run, heavy, file, line, paths, same? }]: light checks first, then heavy, each by id.
 *               `command` is the exact command CI runs, `run` the line the pre-flight runs. A check whose command is
 *               that of an earlier one carries `same: <that id>`: the command runs once and both take its result.
 *   generators  [{ command, outputs, checks, paths }]: run each, then its outputs must be committed and unchanged
 *   rules       [{ text, pattern, check, command, direct }]: the rules behind the picked checks, direct ones first
 *   problems    [{ file, line, error }]: check headers that cannot be read, in the files this step changed
 *
 * No paths, nothing to run. Takes the check-rules@1 list or its bare `checks` array.
 */
export function plan(changedPaths, checkList) {
  const given = typeof changedPaths === 'string' ? [changedPaths] : Array.isArray(changedPaths) ? changedPaths : [];
  const paths = uniq(given.filter((p) => typeof p === 'string').map(posix).filter(Boolean)).filter((p) => !isSessionFile(p)).sort(byText);
  const sel = paths.length ? selectFor(paths, checkList) : { checks: [], generators: [], rules: [] };
  const first = new Map();
  const checks = [...sel.checks]
    .sort((a, b) => Number(a.heavy === true) - Number(b.heavy === true) || byText(a.id, b.id))
    .map((c) => {
      const heavy = c.heavy === true;
      const key = String(c.command).replace(/\s+/g, ' ').trim();
      const same = first.get(key);
      if (same === undefined) first.set(key, c.id);
      return { id: c.id, command: c.command, run: runLine(c.command, heavy), heavy, file: c.file ?? '', line: c.line ?? 0, paths: c.paths ?? [], ...(same !== undefined ? { same } : {}) };
    });
  const generators = sel.generators.map((g) => ({ command: g.command, outputs: g.outputs ?? [], checks: g.checks ?? [], paths: g.paths ?? [] }));
  const changed = new Set(paths);
  const problems = (Array.isArray(checkList?.problems) ? checkList.problems : []).filter((p) => changed.has(posix(p?.file))).map((p) => ({ file: posix(p.file), line: p.line ?? 0, error: String(p.error ?? '') }));
  return { paths, checks, generators, rules: sel.rules ?? [], problems };
}

// ---------------------------------------------------------------- output

/** A command's output as plain text: no colour codes, no carriage-return overwrites, no trailing blank lines. */
export function cleanOutput(text) {
  return String(text ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r\n/g, '\n')
    .split('\n').map((l) => l.slice(l.lastIndexOf('\r') + 1).trimEnd()).join('\n')
    .replace(/\n+$/, '');
}

/** The last `max` characters of a text, cut at a line start when one is near. */
export function tailOf(text, max = OUTPUT_MAX) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  const cut = s.slice(s.length - max);
  const nl = cut.indexOf('\n');
  return `…${nl >= 0 && nl < 200 ? cut.slice(nl) : cut}`;
}

const SOURCE_EXT = 'mjs|mts|cjs|cts|js|jsx|ts|tsx|json|md|css|scss|html|svg|kt|kts|py|sh|yml|yaml|toml|xml|txt';
const FINDING_RE = new RegExp(`(?:^|[\\s('"\`\\[<=])((?:[\\w@.+-]+\\/)*[\\w@.+-]+\\.(?:${SOURCE_EXT})):(\\d+)(?::(\\d+))?(?![\\w.])`, 'g');

/**
 * The file:line findings in a check's output: [{ file, line, col?, text }], each place once, in the order printed.
 * `text` is the line of output the place was found on. Stack frames inside node itself and node_modules are left out.
 */
export function findingsOf(output, { max = 50 } = {}) {
  const out = []; const seen = new Set();
  for (const raw of cleanOutput(output).split('\n')) {
    const text = raw.trim();
    if (!text) continue;
    for (const m of text.matchAll(FINDING_RE)) {
      const file = posix(m[1]); const line = Number(m[2]);
      if (!line || file.includes('node_modules/') || text.includes('node:internal')) continue;
      const key = `${file}:${line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ file, line, ...(m[3] ? { col: Number(m[3]) } : {}), text: text.length > 300 ? `${text.slice(0, 299)}…` : text });
      if (out.length >= max) return out;
    }
  }
  return out;
}

// ---------------------------------------------------------------- the record

/** Did everything pass: every check ok, every generator ok with none of its output left uncommitted or changed? */
export function isGreen(record) {
  const r = record && typeof record === 'object' ? record : {};
  const checks = Array.isArray(r.checks) ? r.checks : []; const generators = Array.isArray(r.generators) ? r.generators : [];
  return checks.every((c) => c?.ok === true) && generators.every((g) => g?.ok === true && !(Array.isArray(g.dirty) && g.dirty.length));
}

/**
 * The preflight@1 record of one run, as the builds store keeps it on the step:
 *   { state: 'green' | 'red', at?, head, changed: <n>, checks: [{ id, command, ok, ms, output? }], generators: [{ command, ok, dirty: [paths] }] }
 * `changed` is the count of changed paths (a list is counted). Only a failed check keeps output, and only its tail.
 * A generator that left output uncommitted is not ok. `at` is kept when given: the store stamps it otherwise.
 */
export function toRecord({ head = '', changed = 0, checks = [], generators = [], at = '' } = {}) {
  const ms = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  const outChecks = (Array.isArray(checks) ? checks : []).map((c) => {
    const ok = c?.ok === true;
    const output = ok ? '' : tailOf(cleanOutput(c?.output));
    return { id: String(c?.id ?? ''), command: String(c?.command ?? ''), ok, ms: ms(c?.ms), ...(output ? { output } : {}) };
  });
  const outGens = (Array.isArray(generators) ? generators : []).map((g) => {
    const dirty = uniq((Array.isArray(g?.dirty) ? g.dirty : []).map(posix).filter(Boolean)).sort(byText);
    return { command: String(g?.command ?? ''), ok: g?.ok === true && !dirty.length, dirty };
  });
  const record = { state: 'red', ...(at ? { at: String(at) } : {}), head: String(head ?? ''), changed: Array.isArray(changed) ? changed.length : ms(changed), checks: outChecks, generators: outGens };
  record.state = isGreen(record) ? 'green' : 'red';
  return record;
}

/**
 * How a recorded pre-flight stands against a HEAD: 'none' (nothing recorded), 'red', 'stale' (green, but for another
 * commit: a later commit makes the record stale and the pre-flight runs again), 'green' (green for this HEAD).
 */
export function freshness(record, head) {
  if (!record || typeof record !== 'object' || (record.state !== 'green' && record.state !== 'red')) return 'none';
  if (record.state !== 'green' || !isGreen(record)) return 'red';
  const a = String(record.head ?? '').trim(); const b = String(head ?? '').trim();
  if (!a || !b) return 'stale';
  return a === b || (Math.min(a.length, b.length) >= 7 && (a.startsWith(b) || b.startsWith(a))) ? 'green' : 'stale';
}
