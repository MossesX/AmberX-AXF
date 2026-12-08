#!/usr/bin/env node
/**
 * headless-brief@1 (deploy/headless-brief.mjs): the one brief a headless build session gets. The build's own info,
 * Brett's words, the step, the Claude settings in force, one rules block (build rules for the step + shared and
 * project rules, each rule once) and where the GitHub key is, by name only. Also the CLI on a test store.
 *
 *   node deploy/test-headless-brief.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as H from './headless-brief.mjs';
import { policyOf } from '../framework/core/headless-context.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let passed = 0;
const ok = (v, what) => { if (!v) { console.error(`✗ ${what}`); process.exit(1); } passed += 1; console.log(`  ✓ ${what}`); };
const count = (text, needle) => text.split(needle).length - 1;

const SECRET = 'ghs_TESTONLYnotARealToken0123456789abcdef';
const build = () => ({
  id: 'demo-build', title: 'Demo build', detail: 'Make the demo thing.', branch: 'lander/demo-build', pr: '42',
  origin: { said: 'Build the demo thing.\nDo it right.', source: 'voice', at: '2026-12-07T10:00:00Z', addenda: [{ said: 'Also the other thing.', source: 'chat', at: '2026-12-08T09:00:00Z' }] },
  steps: [
    { id: 's1', text: 'First step.', model: 'Opus', done: true, files: ['a.mjs'] },
    { id: 's2', uid: 'st-two', text: 'Second step.', model: 'Fable', files: ['b.mjs', 'c.mjs'], checks: ['node check-b.mjs'], branch: 'claude/demo-build--s2', worktree: '/tmp/wt/demo-build--s2' },
    { id: 's3', text: 'Third step.', model: 'Opus' },
  ],
});
const rules = {
  build: { blocks: { look: 'Look: tokens only.', api: 'API: everything has one.', checkpoints: '', rules: '## Rules for this job\n- Shared rule A.\n- Build rule B.' } },
  standing: '## Rules for this job\n## Rules brief\nYou run headless.\n- Shared rule A.\n- Project rule C.',
};

console.log('the step');
ok(H.pickStep(build(), 's3').id === 's3' && H.pickStep(build(), 'st-two').id === 's2', 'a step is found by its id or its uid');
ok(H.pickStep(build()).id === 's2', 'no step named: the first open one');
ok(H.pickStep({ id: 'x', steps: [{ id: 's1', done: true }, { id: 's2', status: 'completed' }] }) === null, 'nothing open: no step');
let threw = null; try { H.pickStep(build(), 's9'); } catch (e) { threw = e; }
ok(threw?.code === 2 && /no step s9/.test(threw.message), 'a wrong step name is refused (code 2)');
ok(H.branchOf(build(), build().steps[1]) === 'claude/demo-build--s2' && H.branchOf(build(), build().steps[2]) === 'lander/demo-build' && H.branchOf({ id: 'x' }, null) === 'claude/x', 'branch: the step\'s, else the build\'s, else claude/<id>');

console.log('the GitHub key');
const none = H.githubKeyLine({});
ok(none.includes(H.GITHUB_BROKER) && !/environment variable `/.test(none), 'no token variable set: the broker command is named');
const named = H.githubKeyLine({ GITHUB_TOKEN: SECRET });
ok(named.includes('`GITHUB_TOKEN`') && !named.includes(SECRET), 'a set variable is named, its value is not in the line');
ok(H.githubKeyLine({ GITHUB_TOKEN: SECRET, GH_TOKEN: 'ghp_anotherTESTONLYvalue000' }).includes('`GH_TOKEN`'), 'GH_TOKEN comes first when both are set');
ok(H.redact(`x ${SECRET} y ${SECRET}`, { GITHUB_TOKEN: SECRET }) === `x ${H.REDACTED} y ${H.REDACTED}`, 'redact replaces every copy of a token value');
ok(H.redact('abc', { GITHUB_TOKEN: 'abc' }) === 'abc', 'a value too short to be a token is left alone');

console.log('the settings');
const sl = H.settingsLines(policyOf(), { model: 'Fable' }).join('\n');
ok(/Brief only: on/.test(sl) && /Tools: Bash, Read, Edit, Write, Glob, Grep\./.test(sl) && /Not available: Agent, Workflow/.test(sl) && /MCP servers: none/.test(sl) && /Hooks: quiet/.test(sl) && /24000 characters/.test(sl) && /Model: Fable/.test(sl), 'defaults: brief only, the six tools, no sub-agents, no MCP, quiet hooks, the budget, the model');
const sl2 = H.settingsLines(policyOf({ 'headless.briefOnly': false, 'headless.mcp': 'axhub', 'headless.tools': 'default', 'headless.hooks': 'none', 'headless.briefBudgetChars': 9000 })).join('\n');
ok(/Brief only: off/.test(sl2) && /MCP servers: axhub/.test(sl2) && /whole set/.test(sl2) && /Hooks: none/.test(sl2) && /9000 characters/.test(sl2) && !/Model:/.test(sl2), 'the settings in force are the ones written');

console.log('the rules');
const rb = H.rulesBlock(rules);
ok(count(rb, '## Rules for this job') === 1 && rb.startsWith('## Rules for this job\n'), 'one rules heading, at the top of the block');
ok(rb.includes('Look: tokens only.') && rb.includes('API: everything has one.'), 'the Look and API lines are in');
ok(rb.includes('### Build rules for this step\n- Shared rule A.\n- Build rule B.'), 'build rules for the step come first');
ok(rb.includes('### Shared and project rules\nYou run headless.\n- Project rule C.') && count(rb, 'Shared rule A.') === 1, 'shared and project rules follow; a rule both carry is written once');
ok(!/^## (?!Rules for this job)/m.test(rb), 'no other second-level heading inside the block');
ok(H.rulesBlock({}) === '' && H.rulesBlock({ standing: '- Only C.' }) === '## Rules for this job\n### Shared and project rules\n- Only C.', 'nothing applies: no block; one part: only that part');

console.log('the brief');
const b = build();
const r = H.composeBrief({ build: b, step: b.steps[1], rules, env: { GITHUB_TOKEN: SECRET } });
ok(r.$axf === 'headless-brief@1' && r.id === 'demo-build' && r.step === 's2' && r.branch === 'claude/demo-build--s2', 'frame, id, step and branch come back');
ok(r.sections.join(' | ') === 'Brett said (verbatim) | Addendum 1 (Brett, 2026-12-08 (chat)) | Your step | The build | Claude settings in force | Rules for this job | GitHub key', 'sections, in order');
ok(r.text.startsWith('# Build: demo-build · step s2\n') && r.text.includes('Build: demo-build ("Demo build")') && r.text.includes('Step: s2 of 3 · model Fable') && r.text.includes('Branch: claude/demo-build--s2') && r.text.includes('Worktree: /tmp/wt/demo-build--s2') && r.text.includes('PR: #42'), 'the build\'s own info: id, title, step, model, branch, worktree, PR');
ok(r.text.includes('## Brett said (verbatim)\nSource: voice · At: 2026-12-07T10:00:00Z\n> Build the demo thing.\n> Do it right.'), 'Brett\'s words, verbatim, every line quoted');
ok(r.text.includes('> Also the other thing.'), 'the addendum is in');
ok(r.text.includes('## Your step\nSecond step.') && r.text.includes('Files: b.mjs, c.mjs.') && r.text.includes('Checks: node check-b.mjs') && !r.text.includes('First step.') && !r.text.includes('Third step.'), 'only this step: its text, files and checks');
ok(r.text.includes('## The build\nMake the demo thing.'), 'the build\'s detail is in');
ok(!r.text.includes(SECRET) && r.text.includes('`GITHUB_TOKEN`'), 'the GitHub key is named, never written');
ok(r.budget.ok && r.budget.chars === r.text.length && r.chars === r.text.length, 'the budget is measured on the whole brief');
const leaky = build(); leaky.detail = `Use ${SECRET} to push.`; leaky.steps[1].text = `Token ${SECRET}.`;
ok(!H.composeBrief({ build: leaky, step: leaky.steps[1], rules, env: { GITHUB_TOKEN: SECRET } }).text.includes(SECRET), 'a token value that got into the build record is redacted');
const small = H.composeBrief({ build: b, step: b.steps[1], rules, policy: policyOf({ briefBudgetChars: 1000 }) });
ok(!small.budget.ok && small.budget.warning && small.text.length > 1000 && small.text.includes('## GitHub key'), 'over the budget: flagged, the text is still whole');
const bare = H.composeBrief({ build: { id: 'bare' } });
ok(bare.text.includes('Step: none open') && bare.text.includes('Branch: claude/bare') && !bare.text.includes('## Your step') && !bare.text.includes('## Rules for this job') && bare.text.includes('## GitHub key'), 'a build with no step and no rules still gets its brief');
threw = null; try { H.composeBrief({}); } catch (e) { threw = e; }
ok(threw?.code === 2, 'no build: refused');

console.log('the CLI');
const dir = mkdtempSync(join(tmpdir(), 'axf-headless-brief-'));
try {
  const store = join(dir, 'store.json'); writeFileSync(store, JSON.stringify({ builds: [build()] }));
  const settings = join(dir, 'settings.json'); writeFileSync(settings, JSON.stringify({ values: { 'headless.briefBudgetChars': 150000, 'headless.hooks': 'none' } }));
  const env = { ...process.env, AXF_BUILDS_STORE: store, AXF_CLAUDE_SETTINGS_FILE: settings, AXF_BUILD_RULES_DIR: join(dir, 'rules'), AXF_RULES_BRIEFS_FILE: join(dir, 'rules-briefs.json'), GITHUB_TOKEN: SECRET };
  for (const k of ['GH_TOKEN', 'GITHUB_TOKEN_PAT', 'AXF_BUILD_STEP', 'AXF_BRIEF_ONLY']) delete env[k];
  const run = (args, e = env) => spawnSync(process.execPath, [join(HERE, 'headless-brief.mjs'), ...args], { encoding: 'utf8', env: e });
  let p = run(['demo-build', '--step', 's3']);
  ok(p.status === 0 && p.stdout.startsWith('# Build: demo-build · step s3\n') && p.stdout.includes('## Your step\nThird step.') && p.stdout.includes('Branch: lander/demo-build'), '<build> --step sN prints that step\'s brief');
  ok(p.stdout.includes('Hooks: none') && p.stdout.includes('150000 characters'), 'the Claude settings document is read');
  ok(p.stdout.includes('## Rules for this job') && count(p.stdout, '## Rules for this job') === 1, 'the rules stores are read into one rules block');
  ok(!(p.stdout + p.stderr).includes(SECRET) && p.stdout.includes('environment variable `GITHUB_TOKEN`'), 'the key\'s variable is named; its value is in neither stream');
  p = run(['demo-build']);
  ok(p.status === 0 && p.stdout.startsWith('# Build: demo-build · step s2\n'), 'no --step: the first open step');
  p = run(['demo-build'], { ...env, AXF_BUILD_STEP: 's3' });
  ok(p.status === 0 && p.stdout.startsWith('# Build: demo-build · step s3\n'), 'no --step: AXF_BUILD_STEP when the launcher set it');
  const outFile = join(dir, 'brief.md');
  p = run(['demo-build', '--step', 's2', '--out', outFile, '--json']);
  const j = JSON.parse(p.stdout);
  ok(p.status === 0 && j.ok && j.step === 's2' && j.out === outFile && readFileSync(outFile, 'utf8') === j.text && (statSync(outFile).mode & 0o777) === 0o600, '--out writes the brief (0600); --json answers with the same text');
  p = run(['no-such-build']);
  ok(p.status === 2 && /no build "no-such-build"/.test(p.stderr) && p.stdout === '', 'an unknown build: exit 2, nothing on stdout');
  p = run(['demo-build', '--step', 's9']);
  ok(p.status === 2 && /no step s9/.test(p.stderr), 'an unknown step: exit 2');
  p = run([]);
  ok(p.status === 2 && /usage:/.test(p.stderr), 'no build named: usage, exit 2');
} finally { rmSync(dir, { recursive: true, force: true }); }

console.log(`\nheadless-brief: ${passed} passed`);
