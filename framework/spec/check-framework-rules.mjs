#!/usr/bin/env node
/**
 * framework-rules@1 (framework/schemas/framework-rules.json): the file is valid, every rule that is on names at least
 * one check, every check it names is in framework/cli/ci-checks.mjs (so CI runs it), the reader's scope filter and
 * brief behave, the CLI answers, a change's files pick the rules and checks they can break (early = the cheap ones the
 * PostToolUse hook runs as a file is written), a broken rule fails in plain words, and CI's sweep names it. Run in CI from the ci-checks registry.
 */
import { spawnSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brief, checksForFiles, failureMessage, findRule, loadRules, pluginsOf, rulesFor, rulesOfCheck, scopesFor, scopesOf, validateRules } from '../core/framework-rules.mjs';
import { CHECKS } from '../cli/ci-checks.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let n = 0;
const ok = (c, msg) => { n++; if (!c) { console.error(`check-framework-rules: FAIL ${msg}`); process.exit(1); } };

const doc = loadRules();
const ids = new Set(CHECKS.map((c) => c.id));
const problems = validateRules(doc, ids);
ok(!problems.length, `the rules file is valid:\n  ${problems.join('\n  ')}`);

// The rules Brett moved in (Dec 15 2026) are all here, and the plugin-folder rule carries its shared files.
for (const id of ['framework-engines-only', 'token-driven-styling', 'light-and-dark-themes', 'framework-default-theme',
  'landing-and-settings-screens', 'app-menu-only-what-it-needs', 'every-action-is-a-command', 'plugins-live-in-their-own-folder'])
  ok(findRule(doc, id), `rule ${id} is in the file`);
ok(findRule(doc, 'plugins-live-in-their-own-folder').sharedFiles?.length >= 4, 'the plugin-folder rule names its shared files');

// The validator catches what it should.
const bad = { $axf: 'framework-rules@1', rules: [{ id: 'x-rule', title: 'X', text: 't', why: 'w', on: true, appliesTo: ['ui'], checks: ['no-such-check'] }, { id: 'x-rule' }] };
const bp = validateRules(bad, ids);
ok(bp.some((p) => p.includes('no-such-check')), 'an unknown check is refused');
ok(bp.some((p) => p.includes('used twice')), 'a repeated id is refused');
ok(validateRules({ ...bad, rules: [{ ...bad.rules[0], checks: [] }] }).some((p) => p.includes('at least one check')), 'a rule that is on without a check is refused');

// One read: only rules that are on, for the build's scopes, in order.
const fake = { rules: [
  { id: 'a', title: 'A', text: 'a', on: true, appliesTo: ['all'] },
  { id: 'b', title: 'B', text: 'b', on: true, appliesTo: ['ui'] },
  { id: 'c', title: 'C', text: 'c', on: false, appliesTo: ['ui'] },
  { id: 'd', title: 'D', text: 'd', on: true, appliesTo: ['plugin'] },
] };
ok(rulesFor(fake).map((r) => r.id).join() === 'a,b,d', 'no scopes = every rule that is on');
ok(rulesFor(fake, 'ui').map((r) => r.id).join() === 'a,b', 'a UI build gets all + ui');
ok(rulesFor(fake, ['plugin']).map((r) => r.id).join() === 'a,d', 'a plugin build gets all + plugin');
ok(rulesFor(fake, 'ui').map((r) => r.n).join() === '1,2', 'each rule keeps its number');
ok(brief(rulesFor(fake, 'ui')).split('\n').length === 3 && brief([]) === '', 'brief = a header + one line per rule');
ok(findRule(fake, '2')?.id === 'b' && findRule(doc, 'own folder')?.id === 'plugins-live-in-their-own-folder', 'a rule is found by number or title words');

// The CLI reads the same file.
const cli = (...a) => spawnSync(process.execPath, [join(ROOT, 'framework/cli/framework-rules.mjs'), ...a, '--json'], { encoding: 'utf8' });
const list = JSON.parse(cli('list').stdout);
ok(list.ok && list.rules.length === doc.rules.length, 'framework-rules.mjs list answers every rule');
ok(JSON.parse(cli('validate').stdout).ok, 'framework-rules.mjs validate passes');
const b = JSON.parse(cli('brief', '--scope', 'plugin').stdout);
ok(b.rules.some((r) => r.id === 'plugins-live-in-their-own-folder') && !b.rules.some((r) => r.id === 'light-and-dark-themes'), 'brief --scope plugin filters');
ok(JSON.parse(cli('checks', 'every-action-is-a-command').stdout).checks.every((c) => c.run), 'checks resolves through ci-checks.mjs');
ok(cli('show', 'no-such-rule').status === 1, 'an unknown rule fails');

// Enforcing: changed files → scopes → the rules that are on → their checks; a failure names the rule in plain words.
ok(scopesOf('README.md').length === 0 && scopesOf('_claude/THREADS.md').length === 0, 'docs and Claude files break no rule');
ok(scopesOf('apps/console-web/plugins/x/web/A.tsx').join() === 'plugin,ui,app', 'a plugin TSX file is plugin + ui + app');
ok(scopesOf('apps/console-web/vite.config.ts', doc).includes('plugin'), 'a shared file the plugin rule names counts as plugin');
ok(scopesOf('framework/schemas/framework-rules.json')[0] === 'all' && scopesOf('framework/cli/foo.mjs')[0] === 'all', 'the rules file and unknown framework code count as every rule');
ok(scopesOf('apps/console-web/server/main.py').includes('server'), 'Python server code is server');
ok(scopesFor(['README.md', 'framework/cli/foo.mjs']).join() === 'all', 'scopesFor folds to all');
ok(pluginsOf(['apps/console-web/plugins/a/x.py', 'apps/console-web/plugins/b/y.tsx', 'apps/console-web/plugins/a/z']).join() === 'a,b', 'touched plugin folders');
const reg = [{ id: 'c1', run: 'echo 1', always: true, what: 'one' }, { id: 'c2', run: 'echo 2' }, { id: 'c3', run: 'echo 3', always: true }];
const rdoc = { rules: [
  { id: 'r-ui', title: 'UI', text: 'ui text', on: true, appliesTo: ['ui'], checks: ['c1', 'c2'] },
  { id: 'r-pl', title: 'PL', text: 'pl text', on: true, appliesTo: ['plugin'], checks: ['c3', 'c1'], early: { c3: 'lc {plugin}' } },
  { id: 'r-off', title: 'Off', text: 'off', on: false, appliesTo: ['all'], checks: ['c2'] },
] };
const picked = (xs) => xs.map((x) => x.check).join();
ok(picked(checksForFiles(rdoc, ['README.md'], { checks: reg })) === '', 'no scope = nothing to run');
ok(picked(checksForFiles(rdoc, ['framework/react/A.tsx'], { checks: reg })) === 'c1,c2', 'a UI file runs the UI rule\'s checks');
ok(picked(checksForFiles(rdoc, ['framework/react/A.tsx'], { checks: reg, early: true })) === 'c1', 'early keeps only the cheap (always) checks');
ok(picked(checksForFiles(rdoc, ['framework/react/A.tsx'], { checks: reg, only: new Set(['c2']) })) === 'c2', 'only = CI\'s pick for the change');
const pl = checksForFiles(rdoc, ['apps/console-web/plugins/p1/a.py', 'apps/console-web/plugins/p2/b.py'], { checks: reg, early: true });
ok(pl.map((x) => x.run).join() === 'lc p1,lc p2,echo 1' && pl[0].check === 'c3:p1', 'a rule\'s early command runs once per touched plugin');
ok(checksForFiles(rdoc, ['framework/react/A.tsx'], { checks: reg }).every((x) => x.rule === 'r-ui' && x.n === 1), 'each check carries the rule it enforces');
ok(rulesOfCheck(rdoc, 'c2').map((r) => r.id).join() === 'r-ui' && rulesOfCheck(rdoc, 'c3:p1')[0].id === 'r-pl', 'which rules a check enforces (off rules left out)');
const fm = failureMessage({ rule: 'r-ui', n: 1, title: 'UI', text: 'ui text', check: 'c1', what: 'one', run: 'echo 1' }, 'x.tsx:3 literal colour');
ok(/Breaks rule 1, "UI"/.test(fm) && fm.includes('The rule: ui text') && fm.includes('x.tsx:3 literal colour') && fm.includes('Run it again: echo 1'), 'the failure message says rule, what it asks, what was found, how to rerun');
ok(validateRules({ ...rdoc, $axf: 'framework-rules@1', rules: [{ ...rdoc.rules[1], why: 'w', early: { nope: 'x' } }] }).some((p) => p.includes('"nope"')), 'an early command for a check the rule does not name is refused');

// The CLI's check: lists what a change runs, the hook passes a doc, and a written file that breaks a rule fails at once.
const list2 = JSON.parse(cli('check', 'apps/console-web/plugins/zz-probe/web/x.tsx', '--early', '--list').stdout);
ok(list2.checks.some((c) => c.check === 'check-theme' && c.rule === 'token-driven-styling') && list2.checks.some((c) => c.run === 'node framework/cli/plugin-lifecycle.mjs check zz-probe'), 'check --early --list picks the UI and plugin rules\' cheap checks');
ok(JSON.parse(cli('check', 'README.md', '--list').stdout).checks.length === 0, 'a doc runs no rule check');
const hook = (file, env = {}) => spawnSync(process.execPath, [join(ROOT, 'framework/cli/framework-rules.mjs'), 'check', '--hook'],
  { input: JSON.stringify({ tool_input: { file_path: file }, cwd: ROOT }), encoding: 'utf8', env: { ...process.env, ...env } });
ok(hook(join(ROOT, 'README.md')).status === 0 && hook('/tmp/elsewhere.tsx').status === 0, 'the hook ignores docs and files outside the repo');
const probe = join(ROOT, 'framework/templates/react-ts/src/views/RulesProbe.tsx');
writeFileSync(probe, 'export const P = () => <div style={{ color: "#ff0000" }}>x</div>;\n');   // axf-data: not data (test probe, removed below)
try {
  ok(hook(probe, { AXF_RULES_HOOK: 'off' }).status === 0, 'AXF_RULES_HOOK=off turns the hook off');
  const h = hook(probe);
  ok(h.status === 2 && /Breaks rule \d+, "Token-driven styling/.test(h.stderr) && h.stderr.includes('RulesProbe.tsx'), 'a written file with a hard-coded colour fails the hook at once, naming the rule');
} finally { rmSync(probe, { force: true }); }

// CI names the rule a failed sweep check enforces.
const { brokenRules } = await import('../cli/ci-scope.mjs');
ok(brokenRules('check-theme', ROOT).some((l) => l.includes('Token-driven styling')) && brokenRules('tracker-check', ROOT).length === 0, 'ci-scope names the rule behind a failed check');

// Wired into CI.
ok(ids.has('check-framework-rules') && ids.has('check-plugin-own-folder'), 'ci-checks.mjs runs this check and check-plugin-own-folder');

console.log(`check-framework-rules: ${n} checks passed (${doc.rules.length} rules)`);
