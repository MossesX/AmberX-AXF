/**
 * The lander's side of the CI skip gate (ci-skip@1, main-hold@1; Brett, Nov 28 2026: "a gate/rule that decides when a
 * build may merge without CI", "after a CI skip, nothing new builds or lands until main is green again", "once main is
 * patched, every open build and branch re-pulls main before it continues building or lands").
 *
 * Brett, Dec 7 2026 (Tighten Up Watchdog review, rule 17): no automatic CI skips. No rule ever skips by itself; a skip
 * exists only when Brett asks for it for one head, with his own signed-in click in the console (Skip CI: the gate
 * plugin's person-only route `POST …/gate/ci-skip/<build>`, which writes the skip record this file reads).
 *
 * The lander never decides anything here, and neither does a rule. It reads the record and gathers what goes on it:
 *   makeCiSkip        → { decide, landed }: `decide` reads the skip record of the build's head (`ci-skip/skips`, one
 *                     document per build and head, through framework/core/data-files.mjs). A person's request for
 *                     exactly this head = land without waiting for CI; anything else = CI decides. With a request on
 *                     the record it asks the engine (framework/core/ci-skip.mjs evaluateCiSkip) which rule the build
 *                     matches and writes that beside the request, as what was known when it landed: the rule never
 *                     decides, and a request needs no matching rule. `landed` closes the record once the PR is merged
 *   gatherInputs      what the engine reads: the build (its steps in order, the PR, the head), every file the PR
 *                     changes against main, the files of each step (the builds store's list, else git), the CI runs
 *                     on the head with each failure traced to the changed files its log names
 *   readCiSkipSettings  the gate rule set's `ciSkip` section (gate-rules@1, the gate plugin's rules.json), read
 *                     defensively: no file, no section or a bad value = the gate on, both rules on. A `decide: 'auto'`
 *                     saved before Dec 7 2026 reads as 'ask': no setting makes a rule skip by itself
 *   fixedByVerdict    the verdict hook of fix-pr@1 (red CI is fixed by its own PR off main): for a build that lands on
 *                     top of its fix, the gate's own answer (gate-rules@1 `fixedByPr`) from the check runs on the
 *                     merged head. `fixed-by-pr` is the one verdict that lands such a build; it is never a skip, and a
 *                     fix build or a build with a fix chain never gets a CI skip (`decide` answers 'no' for them)
 *   defaultHold       the main hold, through its driver (framework/cli/main-hold.mjs): tick, blocks landing,
 *                     skip <build> --pr --sha, repull-needed <build>, repulled <build>
 *
 * A request holds for one head only: a new head needs a new request. Nothing waits for an answer any more: the lander
 * asks nobody and writes no question. Without a request a red head goes the usual way (the fix rule), a pending one
 * waits for CI. Whatever cannot be read counts against the skip: no record, a record for another head, a record no
 * person signed, a record that cannot be written back = CI decides. A checkout without the engine or the driver
 * behaves as it did before the gate: no skip, no hold.
 *
 * Environment: AXF_LANDER_CI_SKIP=off (no gate), AXF_LANDER_MAIN_HOLD=off (no hold), AXF_CI_SKIP_DIR (where the skip
 * records are kept; default <projects>/amberx-axf/_data/ci-skip/skips, the path data-store-paths.json maps to
 * `ci-skip/skips`), AXF_GATE_DIR (the gate plugin's data folder; default <console root>/.axf-console/plugins/gate).
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as DF from '../../framework/core/data-files.mjs';
import * as L from './lander-core.mjs';
import { CI_SKIP_DEFAULTS, FIXED_BY_PR, fixedByPr } from '../../framework/core/gate-rules.mjs';
import { lastFixPr } from '../../framework/core/fix-pr.mjs';
import { BY_REQUEST, personName } from '../../framework/core/ci-skip.mjs';

export const RECORD_FRAME = 'ci-skip-record@1';
/**
 * The state builds waited in while a rule's question was open (before Dec 7 2026). The lander puts no build in it any
 * more (`decide` never answers an open 'ask'); the tick still clears it from a build that carries it.
 */
export const ASK_STATE = 'ci-skip-ask';
/** The state of a build whose landing skips CI. */
export const SKIP_STATE = 'ci-skip';
/**
 * The starting rules, as the gate rule set carries them: each on, each 'ask' (a person decides; there is no other way).
 * Made from gate-rules@1 CI_SKIP_DEFAULTS (framework/core/gate-rules.mjs), the one list of them: the lander declares
 * no rule of its own.
 */
const startingRules = (d) => Object.freeze({ enabled: d.enabled, rules: Object.freeze(Object.fromEntries(Object.keys(d.rules).map((id) => [id, Object.freeze({ on: true, decide: 'ask' })]))) });
export const DEFAULT_SETTINGS = startingRules(CI_SKIP_DEFAULTS);

const str = (v, n = 300) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);
const shaOf = (v) => { const x = str(v, 64).trim().toLowerCase(); return /^[0-9a-f]{7,64}$/.test(x) ? x : ''; };
const envOf = (e, k) => (e[k] === undefined || e[k] === '' ? '' : e[k]);

// ------------------------------------------------------------------ the rule set's ciSkip section

/**
 * A `ciSkip` section → the engine's settings: { enabled, rules: { [ruleId]: { on, decide } } }. Every starting rule is
 * there; a rule the section adds is kept. Only an explicit `false` switches the gate or a rule off. `decide` is 'ask'
 * whatever the section says: nothing in a rule set lets a rule skip by itself.
 */
export function ciSkipSettings(section) {
  const x = obj(section); const given = obj(x.rules); const rules = {};
  for (const id of [...Object.keys(DEFAULT_SETTINGS.rules), ...Object.keys(given).filter((k) => !(k in DEFAULT_SETTINGS.rules))]) {
    const e = obj(given[id]);
    rules[str(id, 80)] = { on: e.on !== false && e.enabled !== false, decide: 'ask' };
  }
  return { enabled: x.enabled !== false, rules };
}

/** Where the gate plugin keeps its rule set (gate-store.mjs: <console root>/.axf-console/plugins/gate/rules.json). */ // axf-plugin:gate
export const gateRulesFile = (s, env = process.env) => join(envOf(env, 'AXF_GATE_DIR') || join(dirname(s.dataDir), 'plugins', 'gate'), 'rules.json');

/** The settings in force, from the gate rule set. Never throws: what cannot be read is the default. */
export function readCiSkipSettings(s, { env = process.env } = {}) {
  let doc = null;
  try { doc = DF.readJsonSync(gateRulesFile(s, env), null); } catch { doc = null; }
  return ciSkipSettings(obj(doc).ciSkip);
}

// ------------------------------------------------------------------ the inputs of one landing

/** Every path a branch changes against main, both sides of a rename (nothing left out: a tracking file is a changed file). */
export function changedPaths({ s, git, br }) {
  const r = git(['diff', '--name-status', '-M', `${s.remote}/${s.base}...${s.remote}/${br}`]);
  if (r.code) return [];
  const out = new Set();
  for (const line of r.out.split('\n')) { const [st, ...ps] = line.split('\t'); if (st) for (const p of ps) if (p) out.add(p); }
  return [...out];
}

/** The files a failing job's log names, among the files the PR changes (a bare file name is not evidence: paths only). */
export function filesNamed(log, changedFiles) {
  const text = String(log || ''); if (!text) return [];
  return list(changedFiles).filter((f) => f.includes('/') && text.includes(f));
}

/**
 * What the engine reads for one landing. → { build, changedFiles, stepFiles, ciRuns }
 *   build         { id, pr, headSha, steps: [{ id, files }] }, the steps of the PR in build order
 *   changedFiles  what the PR branch changes against main
 *   stepFiles     { [stepId]: [path] }: the step's own list in the builds store when it has one, else its branch's diff
 *   ciRuns        the head's check runs ('' step: they check the whole PR), each red one with the changed files its
 *                 log names (`failures`). CI runs once, on the PR, so when every failure is traced to a file the same
 *                 run is also read per step: a step none of whose own files failed passed, one whose files failed did
 *                 not (`attributed: true` marks these rows as the lander's reading, not a run of their own). A failure
 *                 no file can be tied to leaves the steps unread, which the engine counts against the skip.
 * `logOf(jobIds)` → the tail of those jobs' logs ('' when GitHub does not hand it over).
 */
export async function gatherInputs({ s, git, b, pr, branch, head, steps = [], runs = [], logOf = async () => '' }) {
  const changedFiles = changedPaths({ s, git, br: branch });
  const stepFiles = {};
  for (const st of steps) {
    const stored = list(st.files).map((f) => str(f, 400)).filter(Boolean);
    const br = L.stepBranch(b, st);
    stepFiles[st.id] = stored.length ? stored : br && br !== branch ? changedPaths({ s, git, br }) : [];
  }
  const ours = list(runs).filter((r) => (r?.app?.slug || 'github-actions') === 'github-actions');
  const ciRuns = [];
  let traced = true; const failing = new Set();
  for (const r of ours) {
    const row = { name: str(r.name, 120), step: '', headSha: head, status: str(r.status, 40), conclusion: str(r.conclusion, 40), failures: [] };
    const red = r.status === 'completed' && !['success', 'neutral', 'skipped'].includes(r.conclusion);
    if (red) {
      let text = ''; try { text = Number(r.id) ? await logOf([Number(r.id)]) : ''; } catch { text = ''; }
      const named = filesNamed(text, changedFiles);
      row.failures = named.map((file) => ({ check: row.name, file }));
      if (!named.length) traced = false;
      for (const f of named) failing.add(f);
    }
    ciRuns.push(row);
  }
  const finished = ours.length > 0 && ours.every((r) => r.status === 'completed');
  if (finished && traced && failing.size && steps.length > 1) {
    const own = (f, files) => files.some((x) => f === x || f.startsWith(`${x}/`));
    for (const st of steps) {
      const hit = [...failing].filter((f) => own(f, stepFiles[st.id] || []));
      ciRuns.push({ name: 'CI on the PR, read per step', step: st.id, status: 'completed', conclusion: hit.length ? 'failure' : 'success', attributed: true, failures: hit.map((file) => ({ check: 'CI on the PR', file })) });
    }
  }
  return { build: { id: b.id, pr: Number(pr) || 0, headSha: head, steps: steps.map((st) => ({ id: st.id, files: stepFiles[st.id] || [] })) }, changedFiles, stepFiles, ciRuns };
}

// ------------------------------------------------------------------ the skip records

/** Where the skip records are kept (data-store-paths.json maps the folder to the `ci-skip/skips` keys). */
export function skipsDir({ env = process.env } = {}) {
  return envOf(env, 'AXF_CI_SKIP_DIR') || join(DF.roots(env).projects, 'amberx-axf', '_data', 'ci-skip', 'skips');
}
/** One record per build and head: a new head is a new decision. */
export const skipId = (build, head) => ['ci-skip', str(build, 80).replace(/[^A-Za-z0-9._-]+/g, '-'), shaOf(head).slice(0, 12)].filter(Boolean).join('-');
export const skipFile = (dir, build, head) => join(dir, `${skipId(build, head)}.json`);
/** The record of a build's head, or null. Never throws. */
export function readSkip(dir, build, head) {
  try { const r = DF.readJsonSync(skipFile(dir, build, head), null); return r && typeof r === 'object' ? r : null; } catch { return null; }
}
/** Write one record (the whole document). → '' or why it could not be written. */
export function writeSkip(dir, rec) {
  try { DF.writeJsonSync(skipFile(dir, rec.build, rec.headSha), rec); return ''; } catch (e) { return str(e?.message || e, 200); }
}

const YES = ['approved', 'approve', 'yes', 'skip'];
const NO = ['declined', 'denied', 'rejected', 'refused', 'no'];
/** Who signed a record: the person on its `decision`, else its `decidedBy`. '' for a rule, the lander, a token, a session. */
export const decidedBy = (rec) => personName(obj(obj(rec).decision).by) || personName(obj(rec).decidedBy);
/**
 * What a person decided on a record, for one head: 'approved' (they asked for the skip) | 'declined' | ''. Only a
 * record of exactly this head counts, and only one a person signed: a record signed by a rule, the lander, the console
 * token or nobody is no request, whatever its verdict says. Read from `decision` (a word, or { decision | verdict |
 * state, by }), else from the record's own verdict ('skip' = asked for, 'no' = refused).
 */
export function decisionOf(rec, head) {
  const r = obj(rec);
  if (!shaOf(head) || shaOf(r.headSha) !== shaOf(head)) return '';
  if (!decidedBy(r)) return '';
  const d = r.decision;
  const word = str(typeof d === 'string' ? d : obj(d).decision ?? obj(d).verdict ?? obj(d).state, 40).trim().toLowerCase();
  if (YES.includes(word)) return 'approved';
  if (NO.includes(word)) return 'declined';
  return r.verdict === 'skip' ? 'approved' : r.verdict === 'no' ? 'declined' : '';
}

/** The engine (framework/core/ci-skip.mjs of the checkout the lander runs in), or null when it is not there. */
export async function loadEngine(repo) {
  const f = join(repo, 'framework', 'core', 'ci-skip.mjs');
  if (!existsSync(f)) return null;
  try { const m = await import(pathToFileURL(f).href); return typeof m.evaluateCiSkip === 'function' ? m : null; } catch { return null; }
}

/**
 * The gate, for the lander's tick. Injectable for tests: `evaluate` (the engine's evaluateCiSkip), `settings`, `dir`.
 *   decide({ git, b, pr, branch, head, steps, runs, ci, logOf, at })
 *     → { verdict: 'ask' | 'no', rule, reasons, decision: 'approved' | 'declined' | '', by, go, record }
 *     `go` = land without waiting for CI. True in one case only: a person's request for exactly this head is on the
 *     record (`decision: 'approved'`, `by` the person). It then answers verdict 'ask' with the rule the build matches
 *     ('by-request' when it matches none): the words the tick already reads as "a person approved it". No request:
 *     verdict 'no', whatever the rules say. The verdict is never 'skip': nothing is decided by a rule.
 *     `ci` is what CI says on the head (failure, running, none, missing), kept on the record.
 *   landed({ b, head, mergeSha, at })   the record after the merge: verdict 'skip', the merge commit, when
 */
export function makeCiSkip({ s, env = process.env, evaluate, settings, dir = skipsDir({ env }), log = () => {} } = {}) {
  if (envOf(env, 'AXF_LANDER_CI_SKIP') === 'off') return null;
  let engine;
  const evaluator = async () => {
    if (evaluate) return evaluate;
    if (engine === undefined) engine = await loadEngine(s.repo);
    return engine?.evaluateCiSkip || null;
  };
  return {
    dir,
    async decide({ git, b, pr, branch, head, steps = [], runs = [], ci = '', logOf, at }) {
      const old = readSkip(dir, b.id, head);
      const decision = decisionOf(old, head);
      const id = skipId(b.id, head);
      const no = (why) => ({ verdict: 'no', rule: '', reasons: [why], decision, by: decidedBy(old), go: false, record: old ? id : '' });
      // fix-pr@1 (Brett, Nov 30 2026: "never a hand fix, never a skip"): a fix build, and a build whose red CI is being
      // fixed by its own PR, never land without CI
      if (L.isFixBuild(b)) return no('A fix build never skips CI: it lands on one green run, or the next fix attempt goes out.');
      if (lastFixPr(b)) return no('Its red CI is fixed by its own PR: no CI skip for a build with a fix PR.');
      const ev = await evaluator();
      if (!ev) return no('The CI skip engine is not in this checkout.');
      const set = settings || readCiSkipSettings(s, { env });
      if (!set.enabled) return no('The CI skip gate is off.');
      // rule 17: no rule skips by itself, and nobody is asked. Only a person's request for this head lands it
      if (decision === 'declined') return no(`${decidedBy(old) || 'A person'} refused a CI skip on this head: CI decides.`);
      if (decision !== 'approved') return no('Nobody asked for a CI skip on this head: CI decides.');
      const by = decidedBy(old);
      // which rule the build matches is written beside the request; it changes nothing about the request
      let res = null;
      try { res = ev({ ...(await gatherInputs({ s, git, b, pr, branch, head, steps, runs, logOf })), settings: set }); } catch (e) { log(`${b.id}: the CI skip rules could not be tried (${str(e?.message || e, 200)}): the request stands`); }
      const matched = res?.verdict === 'ask' || res?.verdict === 'skip' ? str(res.rule, 80) : '';
      const rule = matched || BY_REQUEST;
      const reasons = [`${by} asked for ${shaOf(head).slice(0, 9)} to land without CI.`, ...(matched ? list(res.reasons) : ['No CI skip rule matched: it lands on the request alone.'])].map((x) => str(x, 400)).filter(Boolean).slice(0, 20);
      if (old.state !== SKIP_STATE || old.rule !== rule || old.ci !== ci) {
        const main = git(['rev-parse', '-q', '--verify', `refs/remotes/${s.remote}/${s.base}`]);
        const bad = writeSkip(dir, { $axf: RECORD_FRAME, ...old, id, build: b.id, pr: Number(pr) || old.pr || null, rule, verdict: 'skip', decidedBy: by, at: old.at || at, headSha: head, mainSha: shaOf(old.mainSha) || shaOf(main?.out), reasons, ci, branch, state: SKIP_STATE });
        if (bad) { log(`${b.id}: the skip record could not be written (${bad}): CI decides`); return no(`The skip record could not be written: ${bad}.`); }
      }
      return { verdict: 'ask', rule, reasons, decision, by, go: true, record: id };
    },
    landed({ b, head, mergeSha = '', at }) {
      const old = readSkip(dir, b.id, head);
      if (!old) return '';
      const by = decidedBy(old);
      if (!by) { log(`${b.id}: the skip record of ${shaOf(head).slice(0, 9)} carries no person's request: left as it is`); return ''; }
      const bad = writeSkip(dir, { ...old, verdict: 'skip', decidedBy: by, state: 'landed', mergeSha: str(mergeSha, 64), landedAt: at });
      if (bad) log(`${b.id}: the skip record could not be closed (${bad})`);
      return bad;
    },
  };
}

// ------------------------------------------------------------------ fixed-by-pr: the verdict hook

/** A check run's result in the gate's words (pass | fail | none), the newest run of a name winning. */
function checkResults(runs, names) {
  const want = new Map(names.map((n) => [str(n, 200).replace(/ \([a-z_]+\)$/, ''), n]));
  const newest = new Map();
  for (const r of list(runs)) {
    const n = str(r?.name, 200); if (!want.has(n)) continue;
    const cur = newest.get(n);
    if (!cur || str(r?.started_at, 40) > str(cur?.started_at, 40) || (str(r?.started_at, 40) === str(cur?.started_at, 40) && Number(r?.id || 0) >= Number(cur?.id || 0))) newest.set(n, r);
  }
  const out = {};
  for (const [n, given] of want) { const r = newest.get(n); out[given] = !r || r.status !== 'completed' ? 'none' : r.conclusion === 'success' ? 'pass' : r.conclusion === 'skipped' ? 'none' : 'fail'; }
  return out;
}

/**
 * The gate's verdict for a build that lands on top of its fix PR (fix-pr@1). `onFix` = the build's `landing.onFix`
 * ({ attempt, pr, sha (the fix's merge commit), checks (the checks that were red), head (the head main was merged
 * into), failedHead }), `runs` = every check run on `head`.
 * → { ok, verdict: 'fixed-by-pr' | 'hold' | 'fail', reason, checks, red: [names], pending: [names] }
 * `ok` only when the fix is merged, `head` is the merged head (never the head that was red), and every check that was
 * red is green on it. Checks outside that list are not read. With no check named, every check on the head is read: the
 * lander's own CI verdict decides and this hook only says so (`all: true`).
 */
export function fixedByVerdict({ b, head, runs = [], onFix = b?.landing?.onFix } = {}) {
  const f = obj(onFix);
  const checks = list(f.checks).map((c) => str(c, 160)).filter(Boolean);
  if (!Number(f.attempt)) return { ok: false, verdict: 'fail', reason: 'this build is not landing on top of a fix PR.', checks, red: [], pending: [] };
  if (str(head, 64) && str(head, 64) === str(f.failedHead, 64)) return { ok: false, verdict: 'hold', reason: `CI was red on ${str(head, 9)}: it is not read again on that head; main (with fix PR #${f.pr}) is merged in first.`, checks, red: [], pending: checks };
  if (!checks.length) return { ok: !!str(f.sha) && str(f.head, 64) === str(head, 64), verdict: str(f.sha) && str(f.head, 64) === str(head, 64) ? FIXED_BY_PR : 'hold', reason: 'the fix PR names no check: every check on the merged head is read.', checks, red: [], pending: [], all: true };
  const results = checkResults(runs, checks);
  const v = fixedByPr({ number: Number(L.prInFlight(b)) || 0, build: str(b?.id, 120), head: str(head, 64), ci: 'running', fixedBy: { pr: Number(f.pr) || 0, sha: str(f.sha, 64), head: str(f.head, 64), checks, results } });
  return { ok: v?.ok === true, verdict: v?.verdict || 'hold', reason: v?.reason || '', checks, red: checks.filter((c) => results[c] === 'fail'), pending: checks.filter((c) => results[c] === 'none') };
}

// ------------------------------------------------------------------ the main hold

/** No hold: a checkout without the driver, or switched off. */
export const NO_HOLD = Object.freeze({
  on: false,
  tick: async () => ({ ok: true }),
  blocksLanding: async () => ({ held: false, why: '' }),
  skip: async () => ({ ok: true }),
  repullNeeded: async () => false,
  repulled: async () => ({ ok: true }),
});

const firstLine = (t) => String(t || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
const jsonOf = (t) => { try { const j = JSON.parse(String(t || '').trim()); return j && typeof j === 'object' ? j : null; } catch { return null; } };

/** `blocks landing` → { held, why }: exit 4 = held, exit 0 = free. Anything else is not an answer (error). Pure. */
export function readBlocks(r) {
  const j = jsonOf(r?.stdout);
  const why = str(j?.reason ?? j?.why ?? firstLine(r?.stdout) ?? '', 300);
  if (r?.status === 4) return { held: true, why: why || 'main is not green after a CI skip' };
  if (r?.status === 0) return { held: false, why: '' };
  return { held: false, why: '', error: str(firstLine(r?.stderr) || r?.error?.message || `exit ${r?.status ?? 'none'}`, 200) };
}
/** `repull-needed <build>` → true | false: the JSON answer, else the word it prints, else exit 4 (the driver's "yes"). Pure. */
export function readRepullNeeded(r) {
  const j = jsonOf(r?.stdout);
  for (const k of ['needed', 'repullNeeded', 'needsRepull', 'repull', 'value']) if (typeof j?.[k] === 'boolean') return j[k];
  const word = firstLine(r?.stdout).toLowerCase();
  if (/^(true|yes)\b/.test(word)) return true;
  if (/^(false|no)\b/.test(word)) return false;
  return r?.status === 4;
}

/**
 * The main hold through its driver (framework/cli/main-hold.mjs of the checkout the lander runs in), one child process
 * per call: a driver that crashes never takes the tick with it. → { on, tick, blocksLanding(build), skip(build, { pr,
 * sha }), repullNeeded(build), repulled(build) }.
 */
export function defaultHold(s, { env = process.env, log = () => {} } = {}) {
  const cli = join(s.repo, 'framework', 'cli', 'main-hold.mjs');
  if (envOf(env, 'AXF_LANDER_MAIN_HOLD') === 'off' || !existsSync(cli)) return NO_HOLD;
  const run = (args, timeout = 60000) => spawnSync(process.execPath, [cli, ...args, '--json'], { cwd: s.repo, encoding: 'utf8', timeout, maxBuffer: 16 << 20 });
  const done = (what, r) => {
    if (r.status === 0) return { ok: true };
    const why = str(firstLine(r.stderr) || r.error?.message || `exit ${r.status ?? 'none'}`, 200);
    log(`main hold: ${what} did not go through (${why})`);
    return { ok: false, why };
  };
  return {
    on: true,
    // the driver's tick reads main's CI and may start the one fix-forward session: it gets the time that takes
    tick: async () => done('tick', run(['tick'], 5 * 60e3)),
    blocksLanding: async (build) => { const a = readBlocks(run(['blocks', 'landing', '--build', build])); if (a.error) log(`main hold: blocks landing gave no answer (${a.error})`); return a; },
    skip: async (build, { pr, sha }) => done(`skip ${build}`, run(['skip', build, '--pr', String(pr), '--sha', sha])),
    repullNeeded: async (build) => readRepullNeeded(run(['repull-needed', build])),
    repulled: async (build) => done(`repulled ${build}`, run(['repulled', build])),
  };
}
