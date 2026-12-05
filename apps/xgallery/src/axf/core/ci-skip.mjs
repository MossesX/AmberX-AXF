/**
 * ci-skip@1 — when a build may land without CI. Pure: no IO, no git, no clock, no model.
 *
 * Brett, Nov 28 2026: a gate "that decides when a build may merge without CI. Starting rules: docs-only changes, and a
 * build whose only CI failure is on its last step (like PR 945). If main goes red after a skip, fix forward with a
 * Fable session. Skips are decided case by case for now; rules can grow later."
 *
 * The contract:
 *   CI_SKIP_RULES                     the rule registry, in order. Open: a rule is added by adding a row (defineRule),
 *                                     never by changing evaluateCiSkip or the shapes below.
 *   evaluateCiSkip({ build, changedFiles, stepFiles, ciRuns, rules, settings })
 *                                     → { verdict: 'skip' | 'ask' | 'no', rule, reasons[] }
 *   normSkipRecord(rec)               → skip record { id, build, pr, rule, verdict, decidedBy, at, headSha, mainSha,
 *                                     reasons }: what is stored when a skip is decided.
 *
 * A rule: { id, title, line, decide: 'ask' | 'auto', on, test(input) → { match, reasons[] } }.
 *   decide 'ask'   (the default) a matching build is offered for a skip and a person answers: verdict 'ask'.
 *   decide 'auto'  a matching build skips CI by the rule alone: verdict 'skip'.
 * No rule matched, the gate is off or the input cannot be judged: verdict 'no' (CI decides, as always). A rule only
 * ever says "this build qualifies"; it never says a build is safe. Whatever cannot be read counts against the skip.
 *
 * Inputs (the host gathers them; the engine only reads them):
 *   build         { id, pr?, headSha?, steps: [id | { id, files? }] } with the steps in build order
 *   changedFiles  every path the build changes against main (both sides of a rename)
 *   stepFiles     { [stepId]: [path] }: what each step changed (falls back to build.steps[].files)
 *   ciRuns        [{ name, step?, headSha?, status?, conclusion?, failures?: [{ check?, file }] }]: `step` names the
 *                 step a run checked ('' = the whole build); `failures` name the files a red run failed on
 *   settings      { enabled?, rules?: { [ruleId]: { on?, decide? } } }: what the operator changed from the defaults
 */

export const SCHEMA = 'ci-skip@1';
export const RECORD_FRAME = 'ci-skip-record@1';
export const VERDICTS = Object.freeze(['skip', 'ask', 'no']);
export const DECIDES = Object.freeze(['ask', 'auto']);
/** Skips are decided case by case until a rule is set to 'auto'. */
export const DEFAULT_DECIDE = 'ask';
/** What a changed file is, for the docs-only rule. Only 'docs' may skip. */
export const FILE_KINDS = Object.freeze(['docs', 'code', 'schema', 'asset', 'workflow', 'other']);

const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : v == null ? '' : String(v).slice(0, max));
const list = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sha = (v) => { const s = str(v, 64).trim().toLowerCase(); return /^[0-9a-f]{7,64}$/.test(s) ? s : ''; };
const sameSha = (a, b) => !!a && !!b && (a.startsWith(b) || b.startsWith(a));
const normPath = (p) => str(p, 400).trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
const paths = (v) => [...new Set(list(v).map(normPath).filter(Boolean))];
const some = (names, max = 5) => (names.length > max ? `${names.slice(0, max).join(', ')} and ${names.length - max} more` : names.join(', '));

// ------------------------------------------------------------------ what a file is

const DOC_EXT = new Set(['md', 'mdx', 'markdown', 'txt', 'rst', 'adoc']);
const CODE_EXT = new Set([
  'mjs', 'js', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx', 'kt', 'kts', 'java', 'py', 'sh', 'bash', 'ps1', 'go', 'rs', 'swift',
  'c', 'h', 'cpp', 'css', 'scss', 'less', 'html', 'htm', 'vue', 'svelte', 'sql', 'gradle', 'yml', 'yaml', 'toml', 'xml',
  'lock', 'properties', 'env', 'conf', 'ini', 'service',
]);
const CODE_NAMES = new Set(['dockerfile', 'makefile', 'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'tsconfig.json', '.gitignore', '.gitattributes', '.npmrc']);

/**
 * What one changed path is: 'docs' | 'code' | 'schema' | 'asset' | 'workflow' | 'other'.
 *   docs      *.md (and .mdx / .txt / .rst) anywhere outside .github/; anything else under _claude/ or a docs/ folder that is not code or
 *             a schema (screenshots, reports, notes, the JSON beside them)
 *   workflow  .github/**
 *   code      a source, style, script or build-config file, wherever it sits (also inside _claude/ and docs/)
 *   schema    *.schema.json, a schemas/ folder, the golden fixtures (framework/spec/fixtures/)
 *   asset     framework/assets/** and any assets/ folder
 *   other     everything else: not known to be docs, so it never skips
 */
export function classifyFile(path) {
  const p = normPath(path);
  if (!p) return 'other';
  const low = p.toLowerCase();
  const segs = low.split('/');
  const name = segs[segs.length - 1];
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  if (segs[0] === '.github') return 'workflow';
  if (DOC_EXT.has(ext)) return 'docs';
  if (CODE_EXT.has(ext) || CODE_NAMES.has(name)) return 'code';
  if (name.endsWith('.schema.json') || segs.slice(0, -1).includes('schemas') || low.startsWith('framework/spec/fixtures/')) return 'schema';
  const inDocs = segs[0] === '_claude' || segs.slice(0, -1).includes('docs');
  if (!inDocs && segs.slice(0, -1).includes('assets')) return 'asset';
  if (low.startsWith('framework/assets/')) return 'asset';
  return inDocs ? 'docs' : 'other';
}

// ------------------------------------------------------------------ what a CI run says

/**
 * What one CI run means for the head under test (the landing line's words, landing-line@1 classifyCheckRun):
 *   green | red | running | retry (cancelled, stale, no conclusion: not a result) | ignore (skipped, another app's
 *   check, a run for another head).
 */
export function classifyRun(run, { head = '' } = {}) {
  const app = str(run?.app?.slug ?? run?.app, 60) || 'github-actions';
  if (app !== 'github-actions') return 'ignore';
  const runHead = sha(run?.headSha ?? run?.head_sha ?? run?.head);
  if (sha(head) && runHead && !sameSha(runHead, sha(head))) return 'ignore';
  if (run?.status && run.status !== 'completed') return 'running';
  const c = str(run?.conclusion, 40);
  if (c === 'skipped') return 'ignore';
  if (c === 'success' || c === 'neutral') return 'green';
  if (['failure', 'timed_out', 'action_required', 'startup_failure'].includes(c)) return 'red';
  return 'retry';
}

/** One CI run, normalised: { name, step, headSha, status, conclusion, state, failures: [{ check, file }] }. */
export function normRun(run, { head = '' } = {}) {
  return {
    name: str(run?.name, 120),
    step: str(run?.step, 80),
    headSha: sha(run?.headSha ?? run?.head_sha ?? run?.head),
    status: str(run?.status, 40),
    conclusion: str(run?.conclusion, 40),
    state: classifyRun(run, { head }),
    failures: list(run?.failures).map((f) => (typeof f === 'string' ? { check: '', file: normPath(f) } : { check: str(f?.check ?? f?.name, 160), file: normPath(f?.file ?? f?.path) })),
  };
}

/** The runs that count: ours, on the head under test, the latest of each (step, name). */
function liveRuns(ciRuns, head) {
  const latest = new Map();
  for (const r of list(ciRuns).map((x) => normRun(x, { head }))) if (r.state !== 'ignore') latest.set(`${r.step}\u0000${r.name}`, r);
  return [...latest.values()];
}

const stepIds = (build) => list(build?.steps).map((s) => str(typeof s === 'string' ? s : s?.id, 80)).filter(Boolean);
function filesOfStep(build, stepFiles, id) {
  const given = obj(stepFiles)?.[id];
  if (Array.isArray(given)) return paths(given);
  const step = list(build?.steps).find((s) => obj(s) && str(s.id, 80) === id);
  return paths(step?.files);
}
/** A file is one of a step's when the step lists it, or lists the folder it sits in. */
const inFiles = (file, files) => files.some((f) => file === f || file.startsWith(`${f}/`));

// ------------------------------------------------------------------ the rules

/** docs-only: every changed file is docs. */
function testDocsOnly({ changedFiles }) {
  const files = paths(changedFiles);
  if (!files.length) return { match: false, reasons: ['No changed files were given, so there is nothing to judge.'] };
  const not = files.map((f) => ({ f, kind: classifyFile(f) })).filter((x) => x.kind !== 'docs');
  if (!not.length) return { match: true, reasons: [`Every changed file is docs (${plural(files.length, 'file')}): no code, schema, asset or workflow.`] };
  const kinds = FILE_KINDS.filter((k) => not.some((x) => x.kind === k));
  return {
    match: false,
    reasons: kinds.map((k) => { const hit = not.filter((x) => x.kind === k).map((x) => x.f); return `${plural(hit.length, 'changed file')} ${hit.length === 1 ? 'is' : 'are'} ${k === 'other' ? 'not known to be docs' : k}: ${some(hit)}.`; }),
  };
}

/**
 * last-step-only-failure: the build's only CI failures come from files its last step changed, and every earlier step's
 * checks passed (PR 945: the steps before the last were green, the one red check failed on the last step's own files).
 */
function testLastStepOnlyFailure({ build, stepFiles, ciRuns }) {
  const no = (...reasons) => ({ match: false, reasons });
  const steps = stepIds(build);
  if (steps.length < 2) return no('The build has fewer than two steps, so there is no "last step" apart from the whole build.');
  const last = steps[steps.length - 1];
  const earlier = steps.slice(0, -1);
  const runs = liveRuns(ciRuns, build?.headSha);
  if (!runs.length) return no('No CI run for this head was given.');
  const open = runs.filter((r) => r.state === 'running' || r.state === 'retry');
  if (open.length) return no(`CI has not finished: ${some(open.map((r) => `${r.name || 'run'} (${r.state === 'running' ? r.status || 'running' : r.conclusion || 'no result'})`))}.`);
  const red = runs.filter((r) => r.state === 'red');
  if (!red.length) return no('CI has no failure: there is nothing to skip.');
  const unknown = runs.filter((r) => r.step && !steps.includes(r.step));
  if (unknown.length) return no(`${plural(unknown.length, 'CI run')} ${unknown.length === 1 ? 'names' : 'name'} a step this build does not have: ${some([...new Set(unknown.map((r) => r.step))])}.`);
  const redEarly = [...new Set(red.filter((r) => earlier.includes(r.step)).map((r) => r.step))];
  if (redEarly.length) return no(`An earlier step failed its checks: ${some(redEarly)}.`);
  const unchecked = earlier.filter((id) => !runs.some((r) => r.step === id && r.state === 'green'));
  if (unchecked.length) return no(`Not every earlier step has a passed check: ${some(unchecked)}.`);
  const lastFiles = filesOfStep(build, stepFiles, last);
  if (!lastFiles.length) return no(`The files step ${last} changed were not given.`);
  const earlierFiles = earlier.flatMap((id) => filesOfStep(build, stepFiles, id));
  const failures = red.flatMap((r) => (r.failures.length ? r.failures : [{ check: r.name, file: '' }]).map((f) => ({ ...f, run: r.name })));
  const blind = failures.filter((f) => !f.file);
  if (blind.length) return no(`${plural(blind.length, 'failure')} could not be traced to a file: ${some([...new Set(blind.map((f) => f.check || f.run || 'run'))])}.`);
  const files = [...new Set(failures.map((f) => f.file))];
  const outside = files.filter((f) => !inFiles(f, lastFiles));
  if (outside.length) return no(`${plural(outside.length, 'failing file')} ${outside.length === 1 ? 'was' : 'were'} not changed by the last step (${last}): ${some(outside)}.`);
  const shared = files.filter((f) => inFiles(f, earlierFiles));
  if (shared.length) return no(`${plural(shared.length, 'failing file')} ${shared.length === 1 ? 'was' : 'were'} also changed by an earlier step: ${some(shared)}.`);
  return {
    match: true,
    reasons: [
      `Every CI failure (${plural(failures.length, 'failure')} in ${plural(red.length, 'run')}) is on files the last step (${last}) changed: ${some(files)}.`,
      `Every earlier step's checks passed (${some(earlier)}).`,
    ],
  };
}

/**
 * One rule, normalised: { id, title, line, decide, on, test }. `decide` defaults to 'ask', `on` to true. A row without
 * an id or a test is not a rule (null).
 */
export function defineRule(rule) {
  const id = str(rule?.id, 80).trim();
  if (!id || typeof rule?.test !== 'function') return null;
  return Object.freeze({
    id,
    title: str(rule.title, 120) || id,
    line: str(rule.line, 400),
    decide: DECIDES.includes(rule.decide) ? rule.decide : DEFAULT_DECIDE,
    on: rule.on !== false,
    test: rule.test,
  });
}

/** The registry, in the order the rules are tried. */
export const CI_SKIP_RULES = [
  defineRule({
    id: 'docs-only',
    title: 'Docs only',
    line: 'Every changed file is docs (*.md, _claude/**, docs folders): no code, schema, asset or workflow.',
    decide: 'ask',
    test: testDocsOnly,
  }),
  defineRule({
    id: 'last-step-only-failure',
    title: 'Only the last step fails',
    line: 'The build\'s only CI failures come from files changed by its last step, and every earlier step\'s checks passed.',
    decide: 'ask',
    test: testLastStepOnlyFailure,
  }),
];

/** A rule as data (no test function): what a view, a store or a port lists. */
export const ruleInfo = (r) => ({ id: r.id, title: r.title, line: r.line, decide: r.decide, on: r.on });

// ------------------------------------------------------------------ settings

/** Settings, normalised: { enabled, rules: { [ruleId]: { on?, decide? } } } holding only what differs from a default. */
export function normSettings(settings) {
  const rules = {};
  for (const [id, v] of Object.entries(obj(obj(settings)?.rules) || {})) {
    const row = {};
    if (typeof v?.on === 'boolean') row.on = v.on;
    if (DECIDES.includes(v?.decide)) row.decide = v.decide;
    if (Object.keys(row).length) rules[str(id, 80)] = row;
  }
  return { enabled: obj(settings)?.enabled !== false, rules };
}

/** The rules as they stand under the settings: each { …rule, on, decide } with the operator's changes applied. */
export function effectiveRules(rules = CI_SKIP_RULES, settings = {}) {
  const set = normSettings(settings);
  const seen = new Set();
  const out = [];
  for (const r of list(rules).map((x) => defineRule(x)).filter(Boolean)) {
    if (seen.has(r.id)) continue; // the first row of an id is the rule
    seen.add(r.id);
    out.push({ ...r, on: set.rules[r.id]?.on ?? r.on, decide: set.rules[r.id]?.decide ?? r.decide });
  }
  return out;
}

// ------------------------------------------------------------------ the decision

/**
 * Every rule against one build: [{ rule, on, decide, match, reasons[] }] in registry order. A rule that is off is not
 * tried; a rule that throws does not match.
 */
export function checkRules({ build, changedFiles, stepFiles, ciRuns, rules = CI_SKIP_RULES, settings = {} } = {}) {
  const input = { build: obj(build) || {}, changedFiles: paths(changedFiles), stepFiles: obj(stepFiles) || {}, ciRuns: list(ciRuns) };
  return effectiveRules(rules, settings).map((r) => {
    if (!r.on) return { rule: r.id, on: false, decide: r.decide, match: false, reasons: ['The rule is off.'] };
    let res = null;
    try { res = r.test(input); } catch (e) { res = { match: false, reasons: [`The rule could not be tried: ${str(e?.message || e, 200)}.`] }; }
    return { rule: r.id, on: true, decide: r.decide, match: res?.match === true, reasons: list(res?.reasons).map((x) => str(x, 400)).filter(Boolean) };
  });
}

/**
 * May this build land without CI? → { verdict: 'skip' | 'ask' | 'no', rule, reasons[] }.
 *   skip  a matching rule decides by itself (decide 'auto'): `rule` names it
 *   ask   a rule matches and a person decides (decide 'ask'): `rule` names it
 *   no    nothing matched (`rule` is ''): `reasons` say why each rule did not
 * A matching 'auto' rule wins over a matching 'ask' rule; otherwise the first match in registry order decides.
 */
export function evaluateCiSkip(input = {}) {
  const set = normSettings(input?.settings);
  if (!set.enabled) return { verdict: 'no', rule: '', reasons: ['The CI skip gate is off.'] };
  const checked = checkRules(input || {});
  const hits = checked.filter((c) => c.match);
  const hit = hits.find((c) => c.decide === 'auto') || hits[0];
  if (hit) return { verdict: hit.decide === 'auto' ? 'skip' : 'ask', rule: hit.rule, reasons: hit.reasons };
  if (!checked.length) return { verdict: 'no', rule: '', reasons: ['There is no CI skip rule.'] };
  return { verdict: 'no', rule: '', reasons: checked.flatMap((c) => c.reasons.map((r) => `${c.rule}: ${r}`)) };
}

// ------------------------------------------------------------------ the record

/**
 * A skip record, normalised: { id, build, pr, rule, verdict, decidedBy, at, headSha, mainSha, reasons }.
 *   verdict    what was decided: 'skip' (landed without CI), 'no' (the skip was refused), 'ask' (still open)
 *   decidedBy  who decided: 'rule' for an 'auto' rule, else the person's name; '' while it is open
 *   headSha    the build's head the decision is for; mainSha: main as it stood, which a fix-forward starts from
 * A record holds for one head only: a new head needs a new decision.
 */
export function normSkipRecord(rec) {
  const build = str(rec?.build ?? rec?.buildId, 80).trim();
  const headSha = sha(rec?.headSha);
  const pr = Number.isInteger(Number(rec?.pr)) && Number(rec?.pr) > 0 ? Number(rec.pr) : null;
  const verdict = VERDICTS.includes(rec?.verdict) ? rec.verdict : 'no';
  const t = typeof rec?.at === 'number' ? rec.at : Date.parse(str(rec?.at, 40));
  return {
    id: str(rec?.id, 120).trim() || ['ci-skip', build || (pr ? `pr${pr}` : ''), headSha.slice(0, 12)].filter(Boolean).join('-'),
    build,
    pr,
    rule: str(rec?.rule, 80).trim(),
    verdict,
    decidedBy: verdict === 'ask' ? '' : str(rec?.decidedBy, 80).trim(),
    at: Number.isFinite(t) ? new Date(t).toISOString() : '',
    headSha,
    mainSha: sha(rec?.mainSha),
    reasons: list(rec?.reasons).map((r) => str(r, 400).trim()).filter(Boolean).slice(0, 20),
  };
}

/** The record of one evaluation: what evaluateCiSkip answered for this build, ready to store. `at` comes from the host. */
export function skipRecordOf(result, { build, mainSha = '', at = '', decidedBy = '' } = {}) {
  const verdict = VERDICTS.includes(result?.verdict) ? result.verdict : 'no';
  return normSkipRecord({
    build: build?.id, pr: build?.pr, rule: result?.rule, verdict, at, headSha: build?.headSha, mainSha, reasons: result?.reasons,
    decidedBy: decidedBy || (verdict === 'ask' ? '' : 'rule'),
  });
}

/** Does a stored record allow this head to land without CI? Only a 'skip' for exactly this head does. */
export const recordAllows = (rec, headSha) => { const r = normSkipRecord(rec); return r.verdict === 'skip' && !!r.headSha && r.headSha === sha(headSha); };
