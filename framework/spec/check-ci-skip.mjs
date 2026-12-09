#!/usr/bin/env node
/**
 * ci-skip@1 checks: the CI skip engine (framework/core/ci-skip.mjs) against its fixture, so a port answers the same, and
 * the rules themselves (no rule, row or setting ever skips by itself: a skip exists only as a person's request for one
 * head; docs-only means every file, the last-step rule needs every earlier step green and every failure traced to the
 * last step's own files, whatever cannot be read counts against the skip, the registry is open), and the gate plugin's
 * person-only route that takes the request (`POST …/gate/ci-skip/<build>`, console action `gate.ci-skip`).
 *   node framework/spec/check-ci-skip.mjs            check
 *   node framework/spec/check-ci-skip.mjs --write    regenerate framework/spec/fixtures/ci-skip.json from the engine
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from '../core/ci-skip.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FIX = join(ROOT, 'framework/spec/fixtures/ci-skip.json');
let n = 0; let failed = 0;
const ok = (c, what) => { n++; if (!c) { failed++; console.error(`FAIL ${what}`); } };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);

const HEAD = 'dd9854b618458f8dda5df31b28d55c014a8cf967';
const OLD = 'c0bd40844aa0000000000000000000000000beef';
const MAIN = 'f69c53b63aa0000000000000000000000000cafe';

const FILES = [
  'README.md', './docs/guide.mdx', '_claude/THREADS.md', '_claude/builds/store.json', '_claude/memory/docs/ui-review/x/shots/after/a.png',
  'apps/console-web/docs/shots/home.png', 'framework/spec/CI-SKIP.md', 'notes.txt', '_claude/tools/report.py', 'docs/build.mjs',
  'framework/core/ci-skip.mjs', 'apps/console-web/src/app.css', 'package.json', '.github/workflows/android.yml', '.github/pull_request_template.md',
  'schemas/json/auto-lander-state.schema.json', 'framework/schemas/auto-lander.json', 'framework/spec/fixtures/ci-skip.json',
  'framework/assets/action-button/help.json', 'apps/demo/src/assets/logo.png', 'docs/assets/diagram.png', 'data/thing.json', 'LICENSE', '',
];

// PR 945's shape: three steps, the first two green, the whole-build run red on the last step's own files.
const BUILD = { id: 'build-profiles', pr: 945, headSha: HEAD, steps: ['s1', 's2', 's3'] };
const STEP_FILES = {
  s1: ['framework/core/profiles.mjs', 'framework/spec/check-profiles.mjs'],
  s2: ['apps/console-web/plugins/profiles/store.mjs'],
  s3: ['apps/console-web/plugins/profiles/view', 'apps/console-web/plugins/profiles/dialogs.mjs'],
};
const CHANGED = Object.values(STEP_FILES).flat();
const green = (step, name = 'checks') => ({ name, step, headSha: HEAD, status: 'completed', conclusion: 'success' });
const red = (step, failures, name = 'checks', conclusion = 'failure') => ({ name, step, headSha: HEAD, status: 'completed', conclusion, failures });
const LAST_FAIL = [{ check: 'profiles view test', file: 'apps/console-web/plugins/profiles/view/manager.mjs' }, { check: 'lint', file: 'apps/console-web/plugins/profiles/dialogs.mjs' }];
const PR945 = [green('s1'), green('s2'), red('', LAST_FAIL, 'build')];
const DOCS = ['README.md', '_claude/THREADS.md', 'docs/guide.md', '_claude/memory/docs/shots/a.png'];

const CASES = [
  { name: 'docs only: asks', input: { build: { id: 'notes', headSha: HEAD, steps: ['s1'] }, changedFiles: DOCS } },
  { name: 'docs only, rule set to auto (a setting from before Dec 7 2026): still only asks', input: { build: { id: 'notes', steps: ['s1'] }, changedFiles: DOCS, settings: { rules: { 'docs-only': { decide: 'auto' } } } } },
  { name: 'docs and one code file: no', input: { build: { id: 'notes' }, changedFiles: [...DOCS, 'framework/core/ci-skip.mjs'] } },
  { name: 'docs and a workflow, a schema, an asset: no', input: { build: { id: 'notes' }, changedFiles: [...DOCS, '.github/workflows/android.yml', 'schemas/json/x.schema.json', 'framework/assets/card/help.json', 'data/thing.json'] } },
  { name: 'a script inside _claude is code: no', input: { build: { id: 'notes' }, changedFiles: ['_claude/THREADS.md', '_claude/tools/report.py'] } },
  { name: 'no changed files: no', input: { build: { id: 'notes' }, changedFiles: [] } },
  { name: 'only the last step fails (PR 945): asks', input: { build: BUILD, changedFiles: CHANGED, stepFiles: STEP_FILES, ciRuns: PR945 } },
  { name: 'only the last step fails, rule set to auto: still only asks', input: { build: BUILD, changedFiles: CHANGED, stepFiles: STEP_FILES, ciRuns: PR945, settings: { rules: { 'last-step-only-failure': { decide: 'auto' } } } } },
  { name: 'the last step\'s own run is red, on its own files: asks', input: { build: BUILD, changedFiles: CHANGED, stepFiles: STEP_FILES, ciRuns: [green('s1'), green('s2'), red('s3', LAST_FAIL, 'checks', 'timed_out')] } },
  { name: 'step files read from the build\'s steps: asks', input: { build: { ...BUILD, steps: Object.entries(STEP_FILES).map(([id, files]) => ({ id, files })) }, changedFiles: CHANGED, ciRuns: PR945 } },
  { name: 'an earlier step is red: no', input: { build: BUILD, changedFiles: CHANGED, stepFiles: STEP_FILES, ciRuns: [green('s1'), red('s2', [{ check: 'store', file: STEP_FILES.s2[0] }]), red('', LAST_FAIL, 'build')] } },
  { name: 'an earlier step has no passed check: no', input: { build: BUILD, changedFiles: CHANGED, stepFiles: STEP_FILES, ciRuns: [green('s1'), red('', LAST_FAIL, 'build')] } },
  { name: 'a failure on an earlier step\'s file: no', input: { build: BUILD, changedFiles: CHANGED, stepFiles: STEP_FILES, ciRuns: [green('s1'), green('s2'), red('', [...LAST_FAIL, { check: 'engine', file: 'framework/core/profiles.mjs' }], 'build')] } },
  { name: 'a failure on a file the build did not change: no', input: { build: BUILD, changedFiles: CHANGED, stepFiles: STEP_FILES, ciRuns: [green('s1'), green('s2'), red('', [{ check: 'tsc', file: 'framework/core/index.ts' }], 'build')] } },
  { name: 'a failing file two steps changed: no', input: { build: BUILD, changedFiles: CHANGED, stepFiles: { ...STEP_FILES, s2: [...STEP_FILES.s2, 'apps/console-web/plugins/profiles/dialogs.mjs'] }, ciRuns: PR945 } },
  { name: 'a red run with no file named: no', input: { build: BUILD, changedFiles: CHANGED, stepFiles: STEP_FILES, ciRuns: [green('s1'), green('s2'), red('', [], 'build')] } },
  { name: 'CI still running: no', input: { build: BUILD, changedFiles: CHANGED, stepFiles: STEP_FILES, ciRuns: [green('s1'), green('s2'), { name: 'build', step: '', headSha: HEAD, status: 'in_progress' }] } },
  { name: 'a cancelled run is not a result: no', input: { build: BUILD, changedFiles: CHANGED, stepFiles: STEP_FILES, ciRuns: [green('s1'), green('s2'), { name: 'build', step: '', headSha: HEAD, status: 'completed', conclusion: 'cancelled' }] } },
  { name: 'everything green: no (nothing to skip)', input: { build: BUILD, changedFiles: CHANGED, stepFiles: STEP_FILES, ciRuns: [green('s1'), green('s2'), green('s3'), green('', 'build')] } },
  { name: 'a re-run turned the red green: no', input: { build: BUILD, changedFiles: CHANGED, stepFiles: STEP_FILES, ciRuns: [...PR945, green('', 'build')] } },
  { name: 'runs for another head do not count: no', input: { build: BUILD, changedFiles: CHANGED, stepFiles: STEP_FILES, ciRuns: PR945.map((r) => ({ ...r, headSha: OLD })) } },
  { name: 'another app\'s check and a skipped job are ignored: asks', input: { build: BUILD, changedFiles: CHANGED, stepFiles: STEP_FILES, ciRuns: [...PR945, { name: 'CodeRabbit', app: { slug: 'coderabbitai' }, headSha: HEAD, status: 'completed', conclusion: 'failure' }, { name: 'shots', step: '', headSha: HEAD, status: 'completed', conclusion: 'skipped' }] } },
  { name: 'a one-step build has no last step: no', input: { build: { ...BUILD, steps: ['s1'] }, changedFiles: STEP_FILES.s1, stepFiles: { s1: STEP_FILES.s1 }, ciRuns: [red('', [{ check: 'engine', file: STEP_FILES.s1[0] }], 'build')] } },
  { name: 'the last step\'s files not given: no', input: { build: BUILD, changedFiles: CHANGED, stepFiles: { s1: STEP_FILES.s1, s2: STEP_FILES.s2 }, ciRuns: PR945 } },
  { name: 'a run for a step the build does not have: no', input: { build: BUILD, changedFiles: CHANGED, stepFiles: STEP_FILES, ciRuns: [...PR945, green('s9')] } },
  { name: 'the matching rule is off: no', input: { build: BUILD, changedFiles: CHANGED, stepFiles: STEP_FILES, ciRuns: PR945, settings: { rules: { 'last-step-only-failure': { on: false } } } } },
  { name: 'the gate is off: no', input: { build: { id: 'notes' }, changedFiles: DOCS, settings: { enabled: false } } },
  { name: 'nothing given: no', input: {} },
];

const SETTINGS = [undefined, {}, { enabled: false }, { enabled: 'no', rules: { 'docs-only': { decide: 'auto', on: true }, 'last-step-only-failure': { on: false, decide: 'always' }, other: { decide: 'ask' }, junk: 'x', empty: {} } }];
const RECORDS = [
  { id: 'ci-skip-build-profiles-1', build: 'build-profiles', pr: 945, rule: 'last-step-only-failure', verdict: 'skip', decidedBy: 'brett', at: '2026-11-28T16:23:43Z', headSha: HEAD, mainSha: MAIN, reasons: ['Every CI failure is on the last step.'] },
  { build: 'notes', pr: '12', rule: 'docs-only', verdict: 'skip', decidedBy: 'rule', at: Date.parse('2026-11-28T17:00:00.000Z'), headSha: HEAD.toUpperCase(), mainSha: MAIN.slice(0, 9) },
  { build: 'notes', rule: 'docs-only', verdict: 'ask', decidedBy: 'brett', at: 'soon', headSha: 'not-a-sha', reasons: ['  one  ', '', 3, null] },
  { pr: 7, verdict: 'maybe', reasons: 'x' },
  { buildId: 'refused', verdict: 'no', decidedBy: 'brett', pr: -1 },
  null,
  { build: 'by-rule', verdict: 'skip', decidedBy: 'Rule', headSha: HEAD },
  { build: 'by-token', verdict: 'skip', decidedBy: 'console-token', headSha: HEAD },
  { build: 'unsigned', verdict: 'skip', headSha: HEAD },
];
// A person's request for one head (skipRequest): who asked, for which build and head, with what the rules said.
const REQUESTS = [
  { build: BUILD, by: 'Brett', at: '2026-12-08T10:00:00Z', mainSha: MAIN, why: 'The red check is the last step\'s own test; fix forward.', case: 6 },
  { build: 'notes', headSha: HEAD, pr: 12, by: 'Brett', at: '2026-12-08T10:05:00Z', case: 2 },
  { build: 'notes', headSha: HEAD, by: 'Brett' },
  { build: 'notes', headSha: HEAD, by: 'rule' },
  { build: 'notes', headSha: HEAD, by: 'console-token' },
  { build: 'notes', headSha: HEAD, by: '' },
  { build: 'notes', headSha: HEAD.slice(0, 12), by: 'Brett' },
  { build: '', headSha: HEAD, by: 'Brett' },
];
const requestOf = ({ case: i, ...given }) => C.skipRequest({ ...given, ...(i === undefined ? {} : { result: C.evaluateCiSkip(CASES[i].input) }) });

const fixture = {
  $axf: 'ci-skip-fixture@1', schema: C.SCHEMA, recordFrame: C.RECORD_FRAME, verdicts: C.VERDICTS, resultVerdicts: C.RESULT_VERDICTS, decides: C.DECIDES, defaultDecide: C.DEFAULT_DECIDE, byRequest: C.BY_REQUEST, notAPerson: C.NOT_A_PERSON,
  fileKinds: C.FILE_KINDS,
  rules: C.CI_SKIP_RULES.map(C.ruleInfo),
  files: FILES.map((path) => ({ path, kind: C.classifyFile(path) })),
  runs: [green('s1'), red('', LAST_FAIL, 'build'), red('s3', ['a/b.mjs'], 'checks', 'timed_out'), { name: 'build', status: 'queued' }, { name: 'build', status: 'completed', conclusion: 'cancelled' }, { name: 'build', status: 'completed' },
    { name: 'shots', status: 'completed', conclusion: 'skipped' }, { name: 'build', status: 'completed', conclusion: 'neutral' }, { name: 'CodeRabbit', app: { slug: 'coderabbitai' }, conclusion: 'failure' }, { name: 'build', head_sha: OLD, status: 'completed', conclusion: 'failure' }]
    .map((run) => ({ run, norm: C.normRun(run, { head: HEAD }) })),
  settings: SETTINGS.map((given) => ({ given: given ?? null, settings: C.normSettings(given), rules: C.effectiveRules(C.CI_SKIP_RULES, given).map(C.ruleInfo) })),
  cases: CASES.map(({ name, input }) => ({ name, input, checked: C.checkRules(input), result: C.evaluateCiSkip(input) })),
  records: RECORDS.map((given) => ({ given, record: C.normSkipRecord(given) })),
  recordsOf: [CASES[6], CASES[7], CASES[2]].map(({ name, input }) => ({ name, record: C.skipRecordOf(C.evaluateCiSkip(input), { build: input.build, mainSha: MAIN, at: '2026-11-28T16:23:43.000Z' }) })),
  requests: REQUESTS.map((given) => { const record = requestOf(given); return { given, record, allows: C.requestAllows(record, HEAD), allowsAnotherHead: C.requestAllows(record, OLD) }; }),
};
if (process.argv.includes('--write')) { writeFileSync(FIX, `${JSON.stringify(fixture, null, 1)}\n`); console.log(`wrote ${FIX}`); process.exit(0); }
let fx = null; try { fx = JSON.parse(readFileSync(FIX, 'utf8')); } catch { ok(false, `fixture ${FIX} missing: run with --write`); }
if (fx) eq(fx, JSON.parse(JSON.stringify(fixture)), 'the engine answers as its fixture says');

// ---- the rules themselves
const verdict = (name) => { const c = CASES.find((x) => x.name === name); ok(!!c, `case "${name}" exists`); return c ? C.evaluateCiSkip(c.input) : {}; };
const SHAPE = ['reasons', 'rule', 'verdict'];
for (const c of CASES) {
  const r = C.evaluateCiSkip(c.input);
  ok(JSON.stringify(Object.keys(r).sort()) === JSON.stringify(SHAPE) && C.VERDICTS.includes(r.verdict) && Array.isArray(r.reasons) && r.reasons.length > 0 && r.reasons.every((x) => typeof x === 'string' && x), `"${c.name}": { verdict, rule, reasons[] } with at least one reason`);
  ok((r.verdict === 'no') === (r.rule === ''), `"${c.name}": a rule is named exactly when one matched`);
  const want = / asks$/.test(c.name) ? 'ask' : 'no';
  eq(r.verdict, want, `"${c.name}"`);
}
eq(C.CI_SKIP_RULES.map((r) => [r.id, r.decide, r.on]), [['docs-only', 'ask', true], ['last-step-only-failure', 'ask', true]], 'the starting rules, both on, both decided by a person');

// rule 17 (Brett, Dec 7 2026): no automatic CI skips. No rule, row or setting skips by itself
eq([C.DECIDES, C.DEFAULT_DECIDE, C.RESULT_VERDICTS], [['ask'], 'ask', ['ask', 'no']], 'a rule only asks: there is no auto, and no evaluation answers skip');
ok(CASES.every((c) => C.evaluateCiSkip(c.input).verdict !== 'skip' && C.checkRules(c.input).every((x) => x.decide === 'ask')), 'nothing skips by itself, whatever the settings say');
ok(CASES.some((c) => Object.values(c.input.settings?.rules || {}).some((r) => r.decide === 'auto')), 'the cases include a rule set to auto');
eq([verdict('docs only: asks').rule, verdict('only the last step fails (PR 945): asks').rule], ['docs-only', 'last-step-only-failure'], 'each starting rule names itself');
eq(['README.md', '_claude/builds/store.json', 'apps/x/docs/shot.png', 'a/b/NOTES.MD'].map(C.classifyFile), ['docs', 'docs', 'docs', 'docs'], 'docs: *.md, _claude/**, docs folders');
eq(['_claude/tools/x.py', 'docs/x.mjs', '.github/workflows/a.yml', 'docs/x.schema.json', 'framework/assets/a/help.json', 'framework/core/x.mjs', 'data.json'].map(C.classifyFile), ['code', 'code', 'workflow', 'schema', 'asset', 'code', 'other'], 'code, schema, asset and workflow are never docs, wherever they sit; an unknown file is not docs');
ok(C.FILE_KINDS.every((k) => k === 'docs' || !C.evaluateCiSkip({ changedFiles: ['README.md', { code: 'a.mjs', schema: 'a.schema.json', asset: 'framework/assets/a.json', workflow: '.github/workflows/a.yml', other: 'a.bin' }[k]] }).rule), 'one file of any other kind ends docs-only');

// the registry is open: a rule is a row, the contract does not change
const never = { id: 'never', test: () => ({ match: false, reasons: ['Never.'] }) };
const always = { id: 'always', title: 'Always', decide: 'auto', test: () => ({ match: true, reasons: ['Always.'] }) };
eq(C.evaluateCiSkip({ build: { id: 'x' }, changedFiles: ['a.bin'], rules: [...C.CI_SKIP_RULES, always] }), { verdict: 'ask', rule: 'always', reasons: ['Always.'] }, 'an added rule qualifies a build like any other; a row that says auto still only asks');
eq(C.evaluateCiSkip({ changedFiles: DOCS, rules: [never, ...C.CI_SKIP_RULES, always] }).rule, 'docs-only', 'the first match in order is the rule named');
eq([C.defineRule(always).decide, C.effectiveRules([always], { rules: { always: { decide: 'auto' } } })[0].decide, C.normSettings({ rules: { always: { decide: 'auto', on: true } } }).rules], ['ask', 'ask', { always: { on: true } }], 'no row and no setting makes a rule decide by itself');
eq(C.evaluateCiSkip({ rules: [{ id: 'boom', test: () => { throw new Error('bad input'); } }] }), { verdict: 'no', rule: '', reasons: ['boom: The rule could not be tried: bad input.'] }, 'a rule that throws never skips');
eq(C.evaluateCiSkip({ rules: [] }), { verdict: 'no', rule: '', reasons: ['There is no CI skip rule.'] }, 'no rules, no skip');
eq([C.defineRule({ id: 'x' }), C.defineRule({ test() {} }), C.defineRule({ id: 'x', decide: 'yes', test() {} })?.decide], [null, null, 'ask'], 'a rule needs an id and a test; an unknown decide is ask');
eq(C.effectiveRules([always, { ...always, title: 'Second' }]).map((r) => r.title), ['Always'], 'the first row of an id is the rule');

// the record
const KEYS = ['id', 'build', 'pr', 'rule', 'verdict', 'decidedBy', 'at', 'headSha', 'mainSha', 'reasons'];
for (const r of RECORDS) eq(Object.keys(C.normSkipRecord(r)), KEYS, 'a skip record has exactly its ten fields, in order');
for (const r of RECORDS) eq(C.normSkipRecord(C.normSkipRecord(r)), C.normSkipRecord(r), 'normalising a record twice changes nothing');
eq(C.normSkipRecord(RECORDS[0]), { ...RECORDS[0], at: '2026-11-28T16:23:43.000Z' }, 'a full record comes back as given');
eq(C.normSkipRecord(null).verdict, 'no', 'an unreadable record never allows a skip');
eq(C.normSkipRecord(RECORDS[2]).decidedBy, '', 'an open ask has nobody who decided it');
ok(C.recordAllows(RECORDS[0], HEAD) && !C.recordAllows(RECORDS[0], OLD) && !C.recordAllows({ ...RECORDS[0], verdict: 'ask' }, HEAD) && !C.recordAllows({ ...RECORDS[0], headSha: '' }, ''), 'a record allows only a decided skip, and only for its own head');
eq(RECORDS.slice(-3).map((r) => { const x = C.normSkipRecord(r); return [x.verdict, x.decidedBy, C.recordAllows(r, HEAD)]; }), [['no', '', false], ['no', '', false], ['no', '', false]], 'a skip signed by a rule, the console token or nobody is no skip');
eq(C.normSkipRecord(RECORDS[1]).verdict, 'no', 'a skip a rule decided by itself (as before Dec 7 2026) allows nothing now');
for (const c of CASES) { const rec = C.skipRecordOf(C.evaluateCiSkip(c.input), { build: { ...c.input.build, headSha: HEAD }, mainSha: MAIN, at: '2026-11-28T17:00:00.000Z' }); ok(rec.verdict !== 'skip' && !C.recordAllows(rec, HEAD), `"${c.name}": the record of an evaluation never allows a skip`); }

// the request: the one thing that lets a head land without CI
const reqs = REQUESTS.map(requestOf);
eq(reqs.map((r) => (r ? [r.build, r.rule, r.verdict, r.decidedBy] : null)), [['build-profiles', 'last-step-only-failure', 'skip', 'Brett'], ['notes', 'by-request', 'skip', 'Brett'], ['notes', 'by-request', 'skip', 'Brett'], null, null, null, null, null],
  'a request is a person, a build and one full head; the rule the build matched goes on it, and it needs none');
eq(reqs.filter(Boolean).map((r) => [C.requestAllows(r, HEAD), C.requestAllows(r, OLD), C.requestAllows(r, HEAD.slice(0, 12)), C.requestAllows({ ...r, decidedBy: 'rule' }, HEAD), C.requestAllows({ ...r, verdict: 'ask' }, HEAD)]), Array(3).fill([true, false, false, false, false]),
  'a request allows exactly its own head, and only while a person\'s name is on it');
eq(reqs[0].reasons.slice(0, 2), ['The red check is the last step\'s own test; fix forward.', 'Brett asked for this head to land without CI.'], 'the person\'s own words come first, then who asked');
eq(reqs[1].reasons, ['Brett asked for this head to land without CI.', 'No CI skip rule matched: it lands on the request alone.'], 'a request on a build no rule matched says so');
ok(C.recordAllows === C.requestAllows, 'recordAllows is the same question');
eq(['Brett', ' brett ', 'rule', 'Lander', 'console-token', 'agent', '', null].map(C.personName), ['Brett', 'brett', '', '', '', '', '', ''], 'a rule, the lander, a token or an agent is never a person');

// the hosts: the lander reads requests only, and the gate plugin's route is the one place a request is written
const src = (rel) => { try { return readFileSync(join(ROOT, rel), 'utf8'); } catch { return ''; } };
const lander = src('deploy/lander/ci-skip.mjs').split('\n').filter((l) => !/^\s*(\*|\/\*|\/\/)/.test(l)).join('\n'); // the code, without its comments
if (lander) {
  ok(!/decide:\s*[^,}]*'auto'/.test(lander) && !/go\s*=\s*verdict === 'skip'/.test(lander) && !/decidedBy:[^,}]*'rule'/.test(lander), 'the lander: no rule decides by itself, and no record is signed by a rule');
  ok(/if \(decision !== 'approved'\) return no\(/.test(lander) && /go: true/.test(lander) && (lander.match(/go: true/g) || []).length === 1, 'the lander: one way to land without CI, behind a person\'s request for the head');
  ok(/personName/.test(lander), 'the lander: a request counts only with a person\'s name on it');
}
// the route file lives in whichever console plugin owns the gate: found by its name, never by a plugin folder
const PLUGINS = 'apps/console-web/plugins';
const routeOwner = (() => { try { return readdirSync(join(ROOT, PLUGINS)).find((d) => existsSync(join(ROOT, PLUGINS, d, 'server', 'ci_skip_route.py'))) || ''; } catch { return ''; } })();
const route = routeOwner ? src(`${PLUGINS}/${routeOwner}/server/ci_skip_route.py`) : '';
if (route) {
  ok(/@router\.post\("\/ci-skip\/\{build\}"\)/.test(route) && !/@router\.(get|put|patch|delete)\(/.test(route), 'the route: POST …/gate/ci-skip/<build>, and nothing else');
  ok(/ACTION = \{"id": "gate\.ci-skip"[^}]*"personOnly": True/.test(route), 'the route: console action gate.ci-skip, personOnly');
  const body = route.slice(route.indexOf('async def ci_skip_request'));
  const gate = body.indexOf('403, personOnly=True'); const write = body.indexOf('write_json');
  ok(gate > 0 && write > gate && body.indexOf('_deps["person"](request)') < gate, 'the route: the person check comes first; a caller that is not Brett\'s signed-in session is refused (403) before anything is read or written');
  ok(/HEAD_RE = re\.compile\(r"\^\[0-9a-f\]\{40\}\$"\)/.test(route), 'the route: a request names one full head');
  ok(route.includes(`BY_REQUEST = "${C.BY_REQUEST}"`) && route.includes(`RECORD_FRAME = "${C.RECORD_FRAME}"`) && C.NOT_A_PERSON.every((w) => route.includes(`"${w}"`)), 'the route writes the engine\'s record: the same frame, rule word and non-persons');
}

console.log(`${failed ? 'FAILED' : 'ok'} ci-skip@1: ${n - failed}/${n}`);
process.exit(failed ? 1 : 0);
