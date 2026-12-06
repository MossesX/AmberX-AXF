#!/usr/bin/env node
/**
 * Watchdog coverage: nothing that watches the pipeline may go blind or stop without being seen.
 *
 * Dec 5 2026 (Brett: "I didn't know the watchdog wasn't running."): the layer 2 watchdog logged "0 issue(s),
 * 0 action(s)" for a day behind a failed build, the overnight check-in was refused on every run by a gate that had no
 * list of standing sessions, the audits failed on every run, the recovery watchdog passed nothing for five days, and
 * none of it reached the phone. Each piece of the fix has its own tests; this check holds them together, so one of
 * them cannot be dropped, renamed or left without an alert while the others still pass:
 *
 *   1. layer 2    the pipeline watchdog's test covers a failed build holding the active place, the test runs green,
 *                 and CI runs it. The line pass itself is replayed here on a jam of this check's own making.
 *   2. standing   framework/schemas/standing-sessions.json lists the overnight check-in (claude-loop), and the build ID
 *                 session gate and the 20-minute session watchdog both read it through the one reader: the gate lets
 *                 the check-in start with no build behind it and refuses a look-alike.
 *   3. watchers   every watcher id of watchdog-status@1 (pipeline-layer2, session-watchdog, audit, recovery,
 *                 claude-loop) has a systems-check health@1 check that reads that watcher's own trace, has an auto-fix
 *                 and a notify type that pushes, or is recorded as retired in COVERAGE below. A watcher added to
 *                 watchdog-status without a row here fails.
 *   4. one list   no file keeps a second allowed-sessions list: no other standing-sessions document, no constant that
 *                 holds session names to allow or never touch, no code that names the sessions of two different
 *                 standing entries side by side. What is still there today is named in SECOND_LISTS, and a row that no
 *                 longer matches fails, so that ledger only shrinks.
 *
 * A part whose files are not in the tree is skipped and says so (the parts land together; `--strict` fails on a skip).
 * Inside a part nothing is optional: once the watcher table is there, a watcher with no health check fails.
 *
 *   node framework/spec/check-watchdog-coverage.mjs [--strict] [--json] [--root <dir>]
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : ''; };
const ROOT = resolve(opt('--root') || fileURLToPath(new URL('../..', import.meta.url)));
const at = (rel) => join(ROOT, rel);
const has = (rel) => existsSync(at(rel));
const read = (rel) => readFileSync(at(rel), 'utf8');
const load = (rel) => import(pathToFileURL(at(rel)).href);
const rel = (abs) => relative(ROOT, abs).split(sep).join('/');
const plugins = () => { try { return readdirSync(at(PLUGINS)).filter((n) => { try { return statSync(at(`${PLUGINS}/${n}`)).isDirectory(); } catch { return false; } }); } catch { return []; } };
/** The first plugin folder whose `file` matches `test` → its path, or ''. */
const pluginWith = (file, test) => { for (const n of plugins()) { const f = `${PLUGINS}/${n}/${file}`; if (has(f) && test.test(read(f))) return `${PLUGINS}/${n}`; } return ''; };

// ------------------------------------------------------------------ what this check holds

// The parts that live in console plugins are found by what they are, never by folder name (a plugin is removable):
// the line pass is the one layer 2 itself runs (LAYER2 exports LINE_PASS), watchdog-status is the plugin whose reader
// answers watchdog-status@1, and the health checks are in the plugin that provides axf.health@1.
const PLUGINS = 'apps/console-web/plugins';
const LAYER2 = 'deploy/watchdog/layer2.mjs';
const LINE_RUNNER = 'deploy/watchdog/line.test.mjs';
const CI = '.github/workflows/android.yml';

const LIST = 'framework/schemas/standing-sessions.json';
const READER = 'framework/core/standing-sessions.mjs';
const GATE = 'deploy/expected-state/expected-state.mjs';
const LAUNCHER = 'deploy/claude-headless.sh';
const SESSION_WATCHDOG = 'deploy/expected-state/watchdog-core.mjs';

const STATUS_SCHEMA = 'watchdog-status@1';
const HEALTH = 'axf.health@1';
const WATCHER_IDS = ['pipeline-layer2', 'session-watchdog', 'audit', 'recovery', 'claude-loop'];

/**
 * Who watches each watcher. One row per watcher id of watchdog-status@1:
 *   { health, reads }       the systems-check health@1 check that turns red when this watcher stops, and the trace of
 *                           the watcher (its cron, unit or last-pass file) that check must read itself;
 *   { retired, since }      the watcher was removed on purpose: why, and when. It needs no health check, and
 *                           watchdog-status must mark it optional, so "not installed" reads as retired, not missing.
 * The recovery watchdog (cron axf-build-watchdog) was kept on Dec 5 2026 for its rows watch, the one thing layer 2
 * does not do, so nothing is retired today.
 */
export const COVERAGE = Object.freeze({
  'pipeline-layer2': { health: 'watchdog-l2-pass', reads: 'axf-watchdog-l2' },
  'session-watchdog': { health: 'session-watchdog', reads: 'watchdog-last.json' },
  audit: { health: 'session-watchdog', reads: 'axf-watchdog-audits' },
  recovery: { health: 'recovery-watchdog', reads: 'axf-build-watchdog' },
  'claude-loop': { health: 'check-in-service', reads: 'claude-loop.service' },
});

/**
 * Second lists that are still in the tree, each { file, name, why }. Part 4 fails on any other, and on a row here that
 * no longer matches (the list was moved to the one true list: delete the row). Empty since Dec 6 2026: the last one,
 * layer 2's own pattern of sessions it never touches (deploy/watchdog/core.mjs), now asks the reader.
 */
export const SECOND_LISTS = Object.freeze([]);

// ------------------------------------------------------------------ the second-list detector (pure, self-tested below)

/** Code only: full-line comments are dropped (their line numbers are kept). */
export const codeLines = (text) => String(text).split('\n').map((l) => (/^\s*(\/\/|\*|\/\*|#|"""|''')/.test(l) ? '' : l));

/** A constant that holds session names to allow, expect or never touch: `const NEVER_TOUCH_SESSION = /…/`, `ALLOWED_SESSIONS = [`. */
const LIST_NAME = /(?:^|[\s(])(?:export\s+)?(?:const|let|var|readonly|declare|local)?\s*([A-Za-z_]*(?:ALLOW(?:ED)?|STANDING|NEVER_TOUCH|PROTECTED|EXEMPT|EXPECTED)_?SESSIONS?[A-Za-z_]*)\s*=\s*(?:\[|\(|\{|\/|r?['"`]|new\s+(?:RegExp|Set|Map)|Object\.freeze|frozenset|re\.compile)/i;

/** The session name each entry of the list would appear as in a private list: its pattern without `--<agent>` and `*`. */
export const literalsOf = (entries) => entries.map((e) => ({ id: e.id, owner: String(e.owner ?? ''), lit: String(e.pattern ?? '').replace('--<agent>', '').replaceAll('*', '') })).filter((x) => x.lit.length >= 6);

/**
 * What in one file looks like a list of sessions of its own → [{ line, name, why }].
 *   - a constant whose name says it holds sessions to allow / never touch;
 *   - the session names of two standing entries with different owners within `window` lines of code: one name is a
 *     launcher naming its own session, two side by side is a list.
 */
export function secondLists(text, entries, { window = 6 } = {}) {
  const lines = codeLines(text); const out = []; const lits = literalsOf(entries);
  // a function (`isStandingSession = (name) => …`) or a value that asks the one list's reader holds nothing
  const isFunction = (l) => /=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>|=\s*(?:async\s+)?function\b/.test(l) || /\b(?:isStandingSession|standingOf\w*)\(/.test(l);
  lines.forEach((l, i) => { const m = LIST_NAME.exec(l); if (m && !isFunction(l)) out.push({ line: i + 1, name: m[1], why: 'a constant that holds session names' }); });
  const hits = [];
  lines.forEach((l, i) => { const low = l.toLowerCase(); for (const x of lits) if (low.includes(x.lit.toLowerCase())) hits.push({ i, ...x }); });
  for (const a of hits) {
    const b = hits.find((h) => h.i >= a.i && h.i - a.i < window && h.owner !== a.owner && h.id !== a.id);
    if (b && !out.some((o) => o.line >= a.i + 1 && o.line <= b.i + 1)) out.push({ line: a.i + 1, name: `${a.lit} + ${b.lit}`, why: `names the sessions of two standing entries (${a.id}, ${b.id})` });
  }
  return out;
}

/** The files a private list could hide in: pipeline and console code, not tests, fixtures, docs or generated copies. */
const SCAN_DIRS = ['deploy', 'framework/cli', 'framework/core', 'framework/plan', 'apps/console-web/plugins', 'apps/console-web/server'];
const SKIP_DIR = /^(node_modules|dist|build|\.git|fixtures|__pycache__|assets|test|tests|gate-drill)$/;
const CODE_FILE = /\.(mjs|cjs|js|ts|tsx|py|sh|json)$/;
const TEST_FILE = /(\.test\.|\.spec\.|^test[-_.]|[-_]test\.|^conftest\.)/;
function walk(rel, out = []) {
  let names = []; try { names = readdirSync(at(rel)); } catch { return out; }
  for (const n of names) {
    const r = `${rel}/${n}`; let st; try { st = statSync(at(r)); } catch { continue; }
    if (st.isDirectory()) { if (!SKIP_DIR.test(n)) walk(r, out); } else if (CODE_FILE.test(n) && !TEST_FILE.test(n) && st.size < 2_000_000) out.push(r);
  }
  return out;
}

// ------------------------------------------------------------------ the parts

/** 1. Layer 2: a failed build holding the active place is covered, here and in the watchdog's own test. */
async function layer2() {
  // the line pass layer 2 runs on every pass, and the test next to it
  const linePass = has(LAYER2) ? String((await load(LAYER2)).LINE_PASS ?? '') : '';
  if (!linePass) return { skip: `layer 2 (${LAYER2}) has no line pass in this tree` };
  const LINE_PASS = rel(resolve(dirname(at(LAYER2)), linePass));
  assert.ok(has(LINE_PASS), `layer 2 runs ${LINE_PASS} on every pass, and it is not in the tree`);
  const LINE_TEST = `${dirname(LINE_PASS)}/test-${basename(LINE_PASS)}`;
  assert.ok(has(LINE_TEST), `${LINE_PASS} has no test next to it (${LINE_TEST})`);
  const src = read(LINE_TEST);
  assert.match(src, /['"]failed['"]/, `${LINE_TEST}: no fixture build is failed`);
  assert.match(src, /holder-failed/, `${LINE_TEST}: nothing asserts a failed holder of the active place is an issue (holder-failed)`);
  assert.match(src, /['"]split['"]/, `${LINE_TEST}: no fixture build waits at split behind the holder`);
  assert.match(src, /waiting-blocked/, `${LINE_TEST}: nothing asserts the builds stuck behind the holder are issues (waiting-blocked)`);
  assert.match(src, /scanned/, `${LINE_TEST}: nothing asserts how many builds a pass scanned`);

  // the same jam on a store of this check's own making: the rule holds whatever the test file says
  const W = await load(LINE_PASS); const P2 = await load('framework/core/pipeline-status.mjs');
  assert.equal(typeof W.scanLine, 'function', `${LINE_PASS} exports no scanLine`);
  const now = Date.parse('2026-12-05T21:32:00.000Z'); const ago = (min) => new Date(now - min * 60000).toISOString();
  const build = (id, status, min, extra = {}) => ({ id, title: id, flow: P2.FLOW, status, statusAt: ago(min), statusBy: 'check', attempt: 1, createdAt: ago(min + 5), updatedAt: ago(min), notes: [], steps: [], ...extra });
  const waits = [633, 1425, 1430, 1447, 1448];
  const jam = { builds: [build('B-0007', 'failed', 1440, { failedFrom: 'running-ci', attempt: 2 }), ...waits.map((m, i) => build(`B-010${i}`, 'split', m)), build('B-0001', 'landed', 3000)] };
  const r = W.scanLine(jam, { now });
  assert.equal(r.scanned, 6, 'a pass reads every open build, the holder included');
  assert.equal(r.holder?.id, 'B-0007', 'the failed build is seen as the holder of the active place');
  const kinds = r.issues.map((i) => `${i.kind}:${i.build}`).sort();
  assert.deepEqual(kinds, ['holder-failed:B-0007', ...waits.map((_, i) => `waiting-blocked:B-010${i}`)].sort(), 'a failed holder and the 5 builds stuck at split behind it are 6 issues in one pass');
  if (typeof W.tellHub === 'function') {
    const sent = []; const open = new Set();
    const hub = { sent, open: () => new Set(open), raise: (a) => { sent.push(a); open.add(a.key); return true; }, resolve: (ks) => { for (const k of ks) open.delete(k); return true; } };
    W.tellHub(r.issues, { hub }); W.tellHub(r.issues, { hub });
    assert.equal(sent.length, 6, 'each issue alerts once, the first time it is seen');
    assert.ok(sent.every((a) => /^watchdog:line:[a-z-]+:B-0/.test(a.key)), 'alerts are keyed by issue kind and build');
  }

  const t = spawnSync(process.execPath, ['--test', at(LINE_TEST)], { cwd: ROOT, encoding: 'utf8', timeout: 120_000, env: { ...process.env, AXF_PIPELINE_CONSOLE: 'off' } });
  assert.equal(t.status, 0, `${LINE_TEST} fails:\n${`${t.stdout}${t.stderr}`.split('\n').filter((l) => /^not ok|^# (pass|fail)/.test(l)).join('\n')}`);
  const passed = Number(/^# pass (\d+)/m.exec(t.stdout)?.[1] ?? 0);
  assert.ok(passed > 0, `${LINE_TEST} ran no test`);

  // CI runs it: by its own path, or through the watchdog's runner (deploy/watchdog/*.test.mjs imports it)
  const ci = has(CI) ? read(CI) : '';
  const direct = ci.includes(LINE_TEST);
  const viaRunner = has(LINE_RUNNER) && /LINE_PASS/.test(read(LINE_RUNNER)) && /await import\(/.test(read(LINE_RUNNER)) && /node --test ['"]?deploy\/watchdog\/(\*|line)\.test\.mjs/.test(ci);
  assert.ok(direct || viaRunner, `CI (${CI}) does not run ${LINE_TEST}`);
  return { say: `a failed holder and 5 builds at split are 6 issues in one pass, alerted once each; ${LINE_TEST} passes (${passed} tests) and CI runs it` };
}

/** 2. Standing sessions: the list has the check-in, and the gate and the session watchdog both read it. */
async function standing() {
  if (!has(LIST)) return { skip: `${LIST} is not in the tree` };
  const doc = JSON.parse(read(LIST));
  assert.equal(doc.$axf, 'standing-sessions@1', `${LIST}: $axf`);
  const loop = (doc.sessions ?? []).find((e) => e.id === 'claude-loop');
  assert.ok(loop, `${LIST} does not list claude-loop (the overnight check-in)`);
  assert.match(String(loop.pattern), /^axf-claude-loop/, `${LIST}: claude-loop's pattern must be the check-in's session name`);
  for (const e of doc.sessions) assert.ok(e.id && e.pattern && e.for && e.owner, `${LIST}: ${e.id || '(no id)'} needs id, pattern, for and owner`);

  assert.ok(has(READER), `${READER} (the one reader) is not in the tree`);
  const SS = await load(READER);
  assert.equal(SS.isStandingSession('axf-claude-loop--joey'), true, 'the reader knows the check-in by its session name');
  assert.equal(SS.isStandingSession('axf-claude-loop-fix--joey'), false, 'a look-alike is not a standing session');
  assert.deepEqual(SS.list().map((e) => e.id), doc.sessions.map((e) => e.id), 'the reader hands out the file, nothing more or less');

  // both read it through the reader, in code (not only in a comment)
  const importsReader = (rel) => codeLines(read(rel)).some((l) => /\bimport\b.*standing-sessions\.mjs|import\(.*standing-sessions\.mjs/.test(l));
  for (const rel of [GATE, SESSION_WATCHDOG]) { assert.ok(has(rel), `${rel} is not in the tree`); assert.ok(importsReader(rel), `${rel} does not read the standing sessions list (${READER})`); }
  const Wd = await load(SESSION_WATCHDOG);
  assert.equal(typeof Wd.isStandingSession, 'function', `${SESSION_WATCHDOG} exports no isStandingSession`);
  assert.equal(Wd.isStandingSession('axf-claude-loop--joey'), true, 'the session watchdog leaves the check-in alone');
  assert.equal(Wd.isStandingSession('axf-claude-loop-fix--joey'), false, 'the session watchdog still judges a look-alike');

  // the launcher asks the gate, and the gate answers from the list: the check-in may start with no build behind it
  assert.ok(has(LAUNCHER) && /expected-state\.mjs/.test(read(LAUNCHER)) && /check session/.test(read(LAUNCHER)), `${LAUNCHER} does not ask the gate (expected-state.mjs check session)`);
  const dir = mkdtempSync(join(tmpdir(), 'axf-watchdog-coverage-'));
  try {
    const observed = join(dir, 'observed.json');
    writeFileSync(observed, JSON.stringify({ sessions: [], processes: [], storeCount: 1, builds: [{ id: 'some-build', status: 'building' }] }));
    const check = (name) => spawnSync(process.execPath, [at(GATE), 'check', 'session', name], { cwd: ROOT, encoding: 'utf8', timeout: 60_000, env: { ...process.env, AXF_EXPECTED_STATE_DIR: dir, AXF_EXPECTED_STATE_OBSERVED: observed } });
    const yes = check('axf-claude-loop--joey');
    assert.equal(yes.status, 0, `the gate refuses the overnight check-in: ${yes.stdout}${yes.stderr}`);
    assert.match(yes.stdout, /may run/, 'the gate says the check-in may run');
    const no = check('axf-claude-loop-fix--joey');
    assert.equal(no.status, 3, `the gate lets a look-alike of the check-in start: ${no.stdout}${no.stderr}`);
    assert.match(no.stdout, /may NOT run/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  return { say: `${doc.sessions.length} standing sessions, claude-loop among them; the gate lets it start, refuses a look-alike, and the session watchdog reads the same list` };
}

/** 3. Every watcher of watchdog-status@1 has a health check that reads it, or is recorded as retired. */
async function watchers() {
  const statusPlugin = pluginWith('status.mjs', new RegExp(`SCHEMA\\s*=\\s*['"]${STATUS_SCHEMA}['"]`));
  if (!statusPlugin) return { skip: `no plugin answers ${STATUS_SCHEMA} in this tree` };
  const STATUS = `${statusPlugin}/status.mjs`;
  const SYSCHECK = pluginWith('server/health.py', new RegExp(`CAPABILITY\\s*=\\s*["']${HEALTH.replace('.', '\\.')}["']\\s*$`, 'm')) && plugins().map((n) => `${PLUGINS}/${n}`).find((d) => has(`${d}/server/__init__.py`) && /plugin_services\.provide\(\s*health\.CAPABILITY/.test(read(`${d}/server/__init__.py`)));
  assert.ok(SYSCHECK, `no plugin provides ${HEALTH}, so no watcher has a health check`);
  const S = await load(STATUS);
  const defs = S.WATCHERS; assert.ok(Array.isArray(defs) && defs.length, `${STATUS} exports no WATCHERS table`);
  const ids = defs.map((w) => w.id);
  for (const id of WATCHER_IDS) assert.ok(ids.includes(id), `${STATUS_SCHEMA} lost the watcher ${id}`);
  for (const id of ids) assert.ok(COVERAGE[id], `watcher ${id} has no row in COVERAGE (framework/spec/check-watchdog-coverage.mjs): give it a systems-check health check, or record it as retired`);
  for (const id of Object.keys(COVERAGE)) assert.ok(ids.includes(id), `COVERAGE names ${id}, which is not a watcher of watchdog-status@1 any more: remove the row`);

  const live = ids.filter((id) => !COVERAGE[id].retired);
  const serverDir = `${SYSCHECK}/server`;
  const py = live.length ? readdirSync(at(serverDir)).filter((n) => n.endsWith('.py') && !/^test_/.test(n)).map((n) => ({ name: n, text: read(`${serverDir}/${n}`) })) : [];
  const init = py.find((f) => f.name === '__init__.py')?.text ?? '';
  const types = has(`${SYSCHECK}/notify.json`) ? (JSON.parse(read(`${SYSCHECK}/notify.json`)).types ?? []) : [];
  const said = [];
  for (const id of ids) {
    const row = COVERAGE[id]; const def = defs.find((w) => w.id === id);
    if (row.retired) {
      assert.ok(String(row.retired).length > 20 && row.since, `${id}: a retired watcher says why and since when`);
      assert.equal(def.optional, true, `${id} is recorded as retired, but watchdog-status does not mark it optional: it would show as missing and stale`);
      said.push(`${id} retired`); continue;
    }
    const spec = new RegExp(`\\{[^{}\\n]*["']id["']\\s*:\\s*["']${row.health}["'][^\\n]*`);
    const file = py.find((f) => spec.test(f.text));
    assert.ok(file, `${id}: no systems-check health check with the id ${row.health} (${serverDir})`);
    const line = spec.exec(file.text)[0];
    assert.match(line, /["']run["']\s*:/, `${id}: health check ${row.health} has no run`);
    assert.match(line, /["']fix["']\s*:/, `${id}: health check ${row.health} has no auto-fix`);
    assert.ok(file.text.includes(row.reads), `${id}: health check ${row.health} (${file.name}) does not read the watcher's own trace (${row.reads})`);
    // what the health check reads is this watcher: the cron or unit watchdog-status reads it from
    const source = def.cron || (def.unit ? `${def.unit}.service` : '');
    if (source) assert.equal(row.reads, source, `${id}: watchdog-status reads it from ${source}, the health check from ${row.reads}`);
    const module = file.name.replace(/\.py$/, '');
    assert.match(file.text, /registry\.register\(|\.register\(\{/, `${file.name} never registers its checks with axf.health@1`);
    assert.ok(file.name === '__init__.py' || new RegExp(`\\b${module}\\.register\\(`).test(init) || new RegExp(`\\b${module}\\b`).test(init) && /register_builtins\(/.test(file.text), `${id}: ${file.name} is not registered when the plugin loads (${serverDir}/__init__.py)`);
    const type = types.find((t) => t?.match?.keyPrefix === `system:${row.health}`);
    assert.ok(type, `${id}: no notify type for health check ${row.health} (${SYSCHECK}/notify.json, keyPrefix system:${row.health})`);
    assert.equal(type.push, true, `${id}: notify type ${type.id} does not push to the phone`);
    said.push(`${id} → ${row.health}`);
  }
  return { say: said.join(', ') };
}

/** 4. One list: nothing else in the tree is, or keeps, a list of allowed sessions. */
async function oneList() {
  if (!has(LIST)) return { skip: `${LIST} is not in the tree` };
  const entries = JSON.parse(read(LIST)).sessions ?? [];
  const files = SCAN_DIRS.flatMap((d) => walk(d)).filter((f) => f !== LIST && f !== READER);
  const found = [];
  for (const rel of files) {
    const text = read(rel);
    if (rel.endsWith('.json')) {
      if (/"\$axf"\s*:\s*"standing-sessions@/.test(text) || /(^|\/)standing-sessions[^/]*\.json$/.test(rel)) found.push({ file: rel, line: 1, name: 'standing-sessions@1', why: 'a second standing-sessions document' });
      continue;
    }
    // an owner names its own session: only other entries' names count inside its folder
    const others = entries.filter((e) => !(String(e.owner).includes('/') && rel.startsWith(`${e.owner}/`)));
    for (const f of secondLists(text, others)) found.push({ file: rel, ...f });
  }
  const known = (f) => SECOND_LISTS.find((k) => k.file === f.file && (f.name === k.name || f.name.includes(k.name)));
  // a file on the ledger is known as a whole: its list shows up as the constant and as the names in it
  const fresh = found.filter((f) => !SECOND_LISTS.some((k) => k.file === f.file));
  const stale = SECOND_LISTS.filter((k) => !found.some((f) => known(f) === k));
  assert.deepEqual(fresh.map((f) => `${f.file}:${f.line} ${f.name}: ${f.why}`), [], `a second allowed-sessions list: standing sessions live in ${LIST} only, read through ${READER}`);
  assert.deepEqual(stale.map((k) => `${k.file} ${k.name}`), [], 'SECOND_LISTS names a list that is gone: delete its row');
  return { say: `${files.length} files read, no second list${SECOND_LISTS.length ? ` but the ${SECOND_LISTS.length} known (${SECOND_LISTS.map((k) => `${k.file} ${k.name}`).join(', ')})` : ''}`, known: SECOND_LISTS.map((k) => ({ file: k.file, name: k.name })) };
}

/** The detector's own rules: each one catches what it is for and lets through what it must. */
function selfTest() {
  const E = [
    { id: 'claude-loop', pattern: 'axf-claude-loop--<agent>', owner: 'deploy/claude-loop' },
    { id: 'pipeline-autofixer', pattern: '*pipeline-autofixer*', owner: 'deploy/pipeline-autofixer' },
    { id: 'pipeline-autofixer-runs', pattern: 'axf-autofix-*', owner: 'deploy/pipeline-autofixer' },
    { id: 'tmux-keepalive', pattern: 'keepalive', owner: 'deploy/tmux-keepalive' },
    { id: 'tiny', pattern: 'ab*', owner: 'deploy/tiny' },
  ];
  const names = (text) => secondLists(text, E).map((f) => f.name);
  assert.deepEqual(literalsOf(E).map((x) => x.lit), ['axf-claude-loop', 'pipeline-autofixer', 'axf-autofix-', 'keepalive'], 'a pattern too short to tell apart is not searched for');
  assert.deepEqual(names('export const NEVER_TOUCH_SESSION = /pipeline-autofixer|^axf-claude-loop(--|$)/i;'), ['NEVER_TOUCH_SESSION']);
  assert.deepEqual(names('const ALLOWED_SESSIONS = ["axf-x"];'), ['ALLOWED_SESSIONS']);
  assert.deepEqual(names('STANDING_SESSIONS = ("axf-x",)'), ['STANDING_SESSIONS']);
  assert.deepEqual(names('const allowedSessions = new Set(["a"]);'), ['allowedSessions']);
  assert.deepEqual(names('local EXPECTED_SESSION_PREFIXES=("axf-x")'), ['EXPECTED_SESSION_PREFIXES']);
  assert.deepEqual(names('const ok = [\n  "axf-claude-loop",\n  "keepalive",\n];'), ['axf-claude-loop + keepalive'], 'two entries side by side, with no telling name');
  assert.deepEqual(names('const SESSION_RE = /^axf-claude-loop(--[a-z]+)*$/;'), [], 'one name is a launcher naming its own session');
  assert.deepEqual(names('const a = "pipeline-autofixer";\nconst b = "axf-autofix-canary";'), [], 'two names of one owner are that owner\'s own');
  assert.deepEqual(names(`const a = "axf-claude-loop";${'\n'.repeat(8)}const b = "keepalive";`), [], 'far apart is not a list');
  assert.deepEqual(names('// const ALLOWED_SESSIONS = ["axf-claude-loop", "keepalive"];\n * axf-claude-loop, keepalive\n# keepalive axf-claude-loop'), [], 'comments are not code');
  assert.deepEqual(names('standingSessions: standingRows(standing, sessions),\nconst sessions = await list();'), [], 'a field that carries the one list is not a second one');
  assert.deepEqual(names('if (isStandingSession(name)) return "protected";'), []);
  assert.deepEqual(names('export const NEVER_TOUCH_SESSION = Object.freeze({ test: (name) => SS.isStandingSession(String(name)) });'), [], 'a value that asks the reader holds nothing');
  assert.deepEqual(names('export const isStandingSession = (name) => standingOf("session", name) !== null;'), [], 'a function that asks the list holds nothing');
}

// ------------------------------------------------------------------ run

const PARTS = [['layer 2', layer2], ['standing sessions', standing], ['watchers', watchers], ['one list', oneList]];

async function main() {
  const results = []; let failed = 0;
  try { selfTest(); results.push({ part: 'self-test', ok: true, say: 'the second-list detector catches each kind and lets the rest through' }); }
  catch (e) { failed += 1; results.push({ part: 'self-test', ok: false, error: e.message }); }
  for (const [part, fn] of PARTS) {
    try {
      const r = await fn();
      if (r.skip) { results.push({ part, ok: !flag('--strict'), skipped: r.skip }); if (flag('--strict')) failed += 1; } else results.push({ part, ok: true, ...r });
    } catch (e) { failed += 1; results.push({ part, ok: false, error: String(e?.message ?? e) }); }
  }
  const skipped = results.filter((r) => r.skipped).length;
  if (flag('--json')) console.log(JSON.stringify({ ok: failed === 0, root: ROOT, results }, null, 1));
  else {
    for (const r of results) (r.ok ? console.log : console.error)(`${r.ok ? (r.skipped ? '–' : '✓') : '✗'} ${r.part}: ${r.skipped ? `skipped, ${r.skipped}` : r.ok ? r.say : r.error}`);
    console.log(failed ? `watchdog-coverage: ${failed} part(s) failed` : `watchdog-coverage: ${results.length - skipped} part(s) hold${skipped ? `, ${skipped} skipped (not in this tree)` : ''}`);
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
