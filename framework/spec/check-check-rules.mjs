#!/usr/bin/env node
/* axf-check@1 {"id":"check-rules","command":"node framework/spec/check-check-rules.mjs","applies":["framework/cli/check-*","framework/spec/check-*","framework/core/check-rules.mjs","framework/schemas/check-rules.json","framework/spec/check-rules-baseline.json",".github/workflows/**"],"rules":[{"text":"Every check script the CI workflow runs carries one axf-check@1 header in its leading comments: id, the exact CI command, the globs it applies to, its rules in plain words with their pattern, and the generators whose output a step commits.","pattern":"framework/{cli,spec}/check-*"},{"text":"A header is valid JSON; a glob that holds the star-slash pair is written with a JSON escape so the comment stays one comment.","pattern":"framework/{cli,spec}/check-*"},{"text":"A check script added to CI ships with its header: the baseline of scripts without one only shrinks.","pattern":"framework/spec/check-rules-baseline.json"}]} */
/**
 * check-rules@1 checks: the engine (framework/core/check-rules.mjs) on sample headers, globs, workflows and a scratch
 * repo, and the repo itself: every header reads, ids are unique, and no check script CI runs is without a header
 * unless framework/spec/check-rules-baseline.json still lists it.
 *   node framework/spec/check-check-rules.mjs            check
 *   node framework/spec/check-check-rules.mjs --write    drop baseline entries that gained a header (it never grows)
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from '../core/check-rules.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BASELINE = join(ROOT, 'framework/spec/check-rules-baseline.json');
const SCHEMA = JSON.parse(readFileSync(join(ROOT, 'framework/schemas/check-rules.json'), 'utf8'));
const write = process.argv.includes('--write');
let n = 0; let failed = 0;
const ok = (c, what) => { n++; if (!c) { failed++; console.error(`FAIL ${what}`); } };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const throws = (fn, re, what) => { let m = ''; try { fn(); } catch (e) { m = e.message; } ok(re.test(m), `${what}: threw ${JSON.stringify(m)}`); };

// Sample headers are put together here so that this file's own leading comments hold exactly one header.
const OPEN = '/' + '* '; const CLOSE = ' *' + '/';
const MARK = C.HEADER_FRAME;
const PAGES = { id: 'plugin-pages', command: 'node framework/cli/check-plugin-pages.mjs', applies: ['apps/console-web/plugins/**'], rules: [{ text: "A console plugin's page lives under web/", pattern: 'apps/console-web/plugins/*/web/**' }] };
const SETTINGS = { id: 'settings-iface', command: 'node framework/cli/settings-iface.mjs check', applies: ['apps/*/plugins/**', 'framework/assets/**', '!**/*.md'], rules: [{ text: 'Every plugin ships its locked settings default', pattern: 'apps/*/plugins/*/assets/settings/default-*.json' }], generates: [{ command: 'node framework/cli/settings-iface.mjs defaults --write', outputs: ['apps/*/plugins/*/assets/settings/default-*.json'] }] };
/** JSON as a step writes it inside a block comment: the star-slash pair escaped. */
const inComment = (o) => JSON.stringify(o).replace(/\*\//g, '*\\/');
const block = (o) => `${OPEN}${MARK} ${inComment(o)}${CLOSE}`;
const full = (h) => ({ id: h.id, command: h.command, applies: h.applies, rules: h.rules, generates: h.generates ?? [], heavy: false });

// ---------------------------------------------------------------- the header
{
  eq(C.FRAME, 'check-rules@1', 'frame');
  eq(MARK, 'axf-check@1', 'header frame');
  eq(C.parseHeader(`#!/usr/bin/env node\n${block(PAGES)}\nimport x from 'y';\n`), full(PAGES), 'block header after the shebang, escaped glob read back');
  ok(block(PAGES).indexOf('*/') === block(PAGES).length - 2, 'the escaped header is one comment (no early star-slash)');
  eq(C.parseHeader(`// ${MARK} ${JSON.stringify(PAGES)}\nconst a = 1;\n`), full(PAGES), 'line-comment header');
  eq(C.parseHeader(`${OPEN}${MARK} ${JSON.stringify(PAGES).replace(/\*/g, '\\u002a')}${CLOSE}\n`), full(PAGES), 'unicode-escaped stars');
  eq(C.parseHeader(`/** Docs first. */\n// a note\n${block(SETTINGS)}\n/** more docs */\nexport {};\n`), full(SETTINGS), 'header after other leading comments');
  const spread = `/**\n * ${MARK} {\n *   "id": "theme",\n *   "command": "node framework/cli/check-theme.mjs",\n *   "applies": ["apps/**"],\n *   "rules": [{ "text": "Tokens only", "pattern": "apps/**" }]\n * }\n */\n`;
  eq(C.parseHeader(spread)?.id, 'theme', 'a header spread over the lines of a doc comment');
  eq(C.parseHeader(`import a from 'b';\n${block(PAGES)}\n`), null, 'a header after code is not a header');
  eq(C.parseHeader(`const s = '${MARK} {}';\n`), null, 'the mark in code is not a header');
  eq(C.parseHeader('/** plain docs */\nexport {};\n'), null, 'no header → null');
  eq(C.parseHeader(''), null, 'empty source → null');
  const braces = { ...PAGES, rules: [{ text: 'Write views: { id: … } and "quotes" } safely', pattern: 'a/{b,c}/**' }] };
  eq(C.parseHeader(block(braces)).rules, braces.rules, 'braces and quotes inside a rule text');
  throws(() => C.parseHeader(`${OPEN}${MARK} {"id":"x", oops}${CLOSE}`), /not valid JSON/, 'bad JSON');
  throws(() => C.parseHeader(`${OPEN}${MARK} {"id":"x"${CLOSE}`), /no complete JSON object/, 'unclosed JSON');
  throws(() => C.parseHeader(`${OPEN}${MARK}${CLOSE}`), /no complete JSON object/, 'mark with no JSON');
  throws(() => C.parseHeader(block({ ...PAGES, id: 'Plugin Pages' })), /kebab-case/, 'id must be kebab-case');
  throws(() => C.parseHeader(block({ ...PAGES, command: '' })), /command is missing/, 'command is required');
  throws(() => C.parseHeader(block({ ...PAGES, applies: [] })), /applies is empty/, 'applies is required');
  throws(() => C.parseHeader(block({ ...PAGES, applies: ['!a/**'] })), /applies is empty/, 'applies of only exclusions');
  throws(() => C.parseHeader(block({ ...PAGES, rules: [] })), /rules is empty/, 'rules are required');
  throws(() => C.parseHeader(block({ ...PAGES, rules: [{ text: 'x' }] })), /no pattern/, 'a rule needs its pattern');
  throws(() => C.parseHeader(block({ ...PAGES, generates: [{ command: 'node gen.mjs' }] })), /no outputs/, 'a generator needs its outputs');
  const two = C.parseHeaders(`${block(PAGES)}\n${block(SETTINGS)}\nexport {};\n`);
  eq([two.headers.map((h) => h.id), two.headers.map((h) => h.line), two.errors], [['plugin-pages', 'settings-iface'], [1, 2], []], 'several headers in one script');
  const mixed = C.parseHeaders(`${block(PAGES)}\n${OPEN}${MARK} {bad}${CLOSE}\n`);
  eq([mixed.headers.length, mixed.errors.length, mixed.errors[0]?.line], [1, 1, 2], 'parseHeaders keeps the good header and names the bad line');
  eq(C.normHeader({ ...PAGES, heavy: true, applies: './apps/x/**' }).header.applies, ['apps/x/**'], 'a single glob string, ./ dropped');
  eq(C.normHeader({ ...PAGES, heavy: true }).header.heavy, true, 'heavy is kept');
  const req = SCHEMA.$defs.header.required;
  eq(req, ['id', 'command', 'applies', 'rules'], 'the schema requires what the engine requires');
  for (const k of req) ok(C.normHeader({ ...PAGES, [k]: undefined }).errors.length > 0, `engine refuses a header without ${k}`);
  ok(new RegExp(SCHEMA.$defs.id.pattern).test('plugin-pages') && !new RegExp(SCHEMA.$defs.id.pattern).test('Plugin Pages'), 'schema id pattern');
  eq(SCHEMA.properties.$axf.const, C.FRAME, 'schema frame');
}

// ---------------------------------------------------------------- globs
{
  const m = (g, p) => C.matches(g, p);
  ok(m('apps/console-web/plugins/**', 'apps/console-web/plugins/xgallery/index.tsx'), '** takes any depth');
  ok(m('apps/console-web/plugins/*/web/**', 'apps/console-web/plugins/xgallery/web/page.tsx'), '* is one segment');
  ok(!m('apps/console-web/plugins/*/web/**', 'apps/console-web/plugins/xgallery/index.tsx'), 'a page in the top folder is not under web/');
  ok(!m('apps/*/src/*.ts', 'apps/demo/src/a/b.ts'), '* does not cross a slash');
  ok(m('**/*.kt', 'A.kt') && m('**/*.kt', 'a/b/C.kt'), '**/ matches no folder and many');
  ok(m('apps/**/web/*.tsx', 'apps/web/a.tsx') && m('apps/**/web/*.tsx', 'apps/x/y/web/a.tsx'), '** in the middle');
  ok(m('**', 'anything/at/all.txt') && m('**', 'README.md'), '** is everything');
  ok(m('**/*.{ts,tsx,css}', 'a/b.tsx') && !m('**/*.{ts,tsx,css}', 'a/b.js'), 'brace alternatives');
  ok(m('framework/cli/check-?.mjs', 'framework/cli/check-a.mjs') && !m('framework/cli/check-?.mjs', 'framework/cli/check-ab.mjs'), '? is one character');
  ok(m('framework/core', 'framework/core/a/b.mjs') && m('framework/core/', 'framework/core/x.mjs') && !m('framework/core', 'framework/core-x/b.mjs'), 'a plain folder matches what is under it');
  ok(m('framework/cli/axf.mjs', 'framework/cli/axf.mjs') && !m('framework/cli/axf.mjs', 'framework/cli/axf.mjs.bak'), 'a plain file is exact');
  ok(m(['apps/**', '!apps/**/*.md'], 'apps/a/b.ts') && !m(['apps/**', '!apps/**/*.md'], 'apps/a/README.md'), '! takes paths back out');
  ok(!m(['!apps/**'], 'framework/x'), 'exclusions alone match nothing');
  ok(m('apps/x/**', './apps/x/a.ts') && m('apps/x/**', 'apps\\x\\a.ts'), './ and backslashes are normalised');
  ok(m('a.b/c+d/(e)/[f].ts', 'a.b/c+d/(e)/[f].ts') && !m('a.b/x.ts', 'aXb/x.ts'), 'regex characters are literal');
}

// ---------------------------------------------------------------- what CI runs
const WORKFLOW = `name: ci
on: { push: {} }
jobs:
  sweep:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: checks
        run: |
          node framework/cli/check-plugin-pages.mjs
          node framework/spec/check-gate.mjs                # gate@1
          node framework/cli/tracker.mjs --check && node framework/cli/settings-iface.mjs check --json
          npx -y tsx framework/spec/check-page-toolbars.mts   # every page toolbar
          # node framework/spec/check-commented-out.mjs
          node framework/spec/check-not-there.mjs
      - name: console
        working-directory: apps/console-web
        run: |
          node scripts/theme-swap.mjs
          (cd ../.. && node framework/cli/settings-iface.mjs defaults --write)
          node ../../framework/cli/shared-assets.mjs bake .
      - name: later
        run: node deploy/thing.test.mjs "\${{ github.sha }}" > out.txt
`;
{
  const there = new Set(['framework/cli/check-plugin-pages.mjs', 'framework/spec/check-gate.mjs', 'framework/cli/tracker.mjs', 'framework/cli/settings-iface.mjs', 'framework/spec/check-page-toolbars.mts', 'apps/console-web/scripts/theme-swap.mjs', 'framework/cli/shared-assets.mjs', 'deploy/thing.test.mjs', 'framework/spec/check-commented-out.mjs']);
  const got = C.ciCommands(WORKFLOW, (p) => there.has(p));
  eq(got.map((c) => c.command), [
    'node framework/cli/check-plugin-pages.mjs', 'node framework/spec/check-gate.mjs', 'node framework/cli/tracker.mjs --check', 'node framework/cli/settings-iface.mjs check --json',
    'npx -y tsx framework/spec/check-page-toolbars.mts', 'node apps/console-web/scripts/theme-swap.mjs', 'node framework/cli/settings-iface.mjs defaults --write', 'node framework/cli/shared-assets.mjs bake .',
    'node deploy/thing.test.mjs',
  ], 'the commands of a workflow: comments dropped, working-directory resolved, missing scripts skipped');
  eq(got.find((c) => /theme-swap/.test(c.command)).file, 'apps/console-web/scripts/theme-swap.mjs', 'a script under a working-directory is repo-relative');
  eq(C.ciCommands('      run: node a/b.mjs --x\n').map((c) => c.file), ['a/b.mjs'], 'without exists() paths are taken as written');
  eq(C.ciCommands(''), [], 'no workflow, no commands');
}

// ---------------------------------------------------------------- collect, on a scratch repo
const tmp = mkdtempSync(join(tmpdir(), 'axf-check-rules-'));
try {
  const put = (rel, text) => { mkdirSync(dirname(join(tmp, rel)), { recursive: true }); writeFileSync(join(tmp, rel), text); };
  put('.github/workflows/ci.yml', WORKFLOW);
  put('framework/cli/check-plugin-pages.mjs', `#!/usr/bin/env node\n${block(PAGES)}\nprocess.exit(0);\n`);
  put('framework/cli/settings-iface.mjs', `${block(SETTINGS)}\n`);
  put('framework/cli/tracker.mjs', `${block({ id: 'tracker', command: 'node framework/cli/tracker.mjs --check', applies: ['framework/catalog/status.json', 'tracker.json'], rules: [{ text: 'The tracker is generated', pattern: 'tracker.json' }], generates: [{ command: 'node framework/cli/tracker.mjs', outputs: ['tracker.json'] }] })}\n`);
  put('framework/cli/shared-assets.mjs', 'export {};\n');
  put('framework/cli/helper.mjs', '/** not a check, not in CI */\n');
  put('framework/spec/check-gate.mjs', '/** a check with no header yet */\n');
  put('framework/spec/check-page-toolbars.mts', `// ${MARK} ${JSON.stringify({ id: 'page-toolbars', command: 'npx -y tsx framework/spec/check-page-toolbars.mts', applies: ['apps/console-web/plugins/**'], heavy: true, rules: [{ text: "A page toolbar is drawn by its page under the plugin's web/", pattern: 'apps/console-web/plugins/*/web/**' }] })}\nexport {};\n`);
  put('framework/spec/check-offline.mjs', `${block({ ...PAGES, command: 'node framework/spec/check-offline.mjs' })}\n`); // same id as check-plugin-pages, not in CI
  put('framework/spec/notes.md', 'not a script\n');
  put('apps/console-web/scripts/theme-swap.mjs', `${block({ id: 'theme-swap', command: 'node apps/console-web/scripts/theme-swap.mjs', applies: ['apps/console-web/src/**'], rules: [{ text: 'Themes swap with no reload', pattern: 'apps/console-web/src/**' }] })}\n`);
  put('deploy/thing.test.mjs', 'export {};\n');
  const list = C.collect(tmp);
  eq(list.$axf, C.FRAME, 'collect: frame');
  eq(list.checks.map((c) => c.id), ['page-toolbars', 'plugin-pages', 'plugin-pages.spec', 'settings-iface', 'theme-swap', 'tracker'], 'collect: every header, by id, a taken id listed under <id>.<folder>');
  eq(list.checks.map((c) => c.file), ['framework/spec/check-page-toolbars.mts', 'framework/cli/check-plugin-pages.mjs', 'framework/spec/check-offline.mjs', 'framework/cli/settings-iface.mjs', 'apps/console-web/scripts/theme-swap.mjs', 'framework/cli/tracker.mjs'], 'collect: the check folders plus what CI runs elsewhere');
  ok(list.notes.length === 1 && /check-offline\.mjs:1: id "plugin-pages" is already used by framework\/cli\/check-plugin-pages\.mjs/.test(list.notes[0]), 'collect: the clash is noted');
  eq(list.missing, ['framework/spec/check-gate.mjs'], 'collect: a check script CI runs with no header is missing');
  eq(list.unlisted, ['framework/cli/shared-assets.mjs', 'deploy/thing.test.mjs'], 'collect: other CI scripts with no header are only listed');
  eq(list.problems, [], 'collect: no problems');
  eq(list.checks.map((c) => c.inCi), [true, true, false, true, true, true], 'collect: inCi');
  eq(list.checks[1].line, 2, 'collect: the header line');
  eq(list.generators, [{ command: 'node framework/cli/settings-iface.mjs defaults --write', outputs: ['apps/*/plugins/*/assets/settings/default-*.json'], checks: ['settings-iface'] }, { command: 'node framework/cli/tracker.mjs', outputs: ['tracker.json'], checks: ['tracker'] }], 'collect: generators');
  eq(JSON.stringify(C.collect(tmp)), JSON.stringify(list), 'collect: the same repo reads the same');
  for (const k of SCHEMA.required) ok(k in list, `collect: has ${k}`);
  for (const c of list.checks) for (const k of SCHEMA.$defs.check.required) ok(k in c, `collect: ${c.id} has ${k}`);

  // ---------------------------------------------------------------- select: the X Gallery slip
  const slip = ['apps/console-web/plugins/xgallery/index.tsx', 'apps/console-web/plugins/xgallery/plugin.json'];
  const sel = C.selectFor(slip, list);
  eq(sel.checks.map((c) => c.id), ['page-toolbars', 'plugin-pages', 'plugin-pages.spec', 'settings-iface'], 'select: a plugin page in the top folder picks the plugin checks');
  eq(sel.checks[1].paths, slip, 'select: each check says which paths picked it');
  eq(sel.generators.map((g) => g.command), ['node framework/cli/settings-iface.mjs defaults --write'], 'select: and the settings default generator');
  ok(sel.rules.some((r) => r.check === 'plugin-pages' && /lives under web\//.test(r.text) && r.pattern === 'apps/console-web/plugins/*/web/**' && r.direct === false), 'select: the web/ rule is in what the step reads');
  eq(JSON.stringify(C.selectFor(list, slip)), JSON.stringify(sel), 'select: (list, paths) reads the same');
  eq(JSON.stringify(C.selectFor(slip, list.checks)), JSON.stringify(sel), 'select: a bare array of checks reads the same');
  eq(C.selectFor(['apps/console-web/plugins/xgallery/web/page.tsx'], list).rules[0].direct, true, 'select: rules whose own pattern matches come first');
  eq(C.selectFor(['apps/console-web/plugins/x/README.md'], list).checks.map((c) => c.id), ['page-toolbars', 'plugin-pages', 'plugin-pages.spec'], 'select: an exclusion takes a path out');
  eq(C.selectFor(['tracker.json'], list).generators.map((g) => [g.command, g.paths]), [['node framework/cli/tracker.mjs', ['tracker.json']]], 'select: touching a generated file picks its generator');
  eq(C.selectFor('framework/catalog/status.json', list).checks.map((c) => c.id), ['tracker'], 'select: one path as a string');
  const none = C.selectFor([], list);
  eq([none.paths, none.checks, none.generators, none.rules], [[], [], [], []], 'select: no paths, nothing to pass');
  eq(C.selectFor(['docs/unknown.txt'], list).checks, [], 'select: a path no check names picks nothing');
  eq(C.selectFor(['./tracker.json', 'tracker.json'], list).paths, ['tracker.json'], 'select: paths are normalised and listed once');
  eq(C.selectFor(['a'], null).checks, [], 'select: no list');

  // ---------------------------------------------------------------- render
  const md = C.renderRules(list);
  ok(md.startsWith('# The rules CI checks\n') && md.includes(C.GENERATED_MARK) && md.endsWith('\n') && !md.endsWith('\n\n'), 'render: title, generated mark, one final newline');
  for (const c of list.checks) ok(md.includes(`## ${c.id}\n`) && md.includes(`\`${c.command}\``), `render: ${c.id} with its command`);
  ok(md.includes("- A console plugin's page lives under web/ (`apps/console-web/plugins/*/web/**`)"), 'render: each rule with its pattern');
  ok(md.includes('- Generated, commit the output: `node framework/cli/settings-iface.mjs defaults --write` → `apps/*/plugins/*/assets/settings/default-*.json`'), 'render: generators on their check');
  ok(md.includes('## Generated files\n') && md.includes('preflight.mjs run'), 'render: the generated files section and the pre-flight line');
  ok(/page-toolbars\.mts` \(heavy/.test(md), 'render: heavy is said');
  eq(C.renderRules(C.collect(tmp)), md, 'render: the same list renders the same text');
  ok(!/\d{4}-\d{2}-\d{2}|\d+:\d{2}/.test(md), 'render: no dates or times');
  const part = C.renderRules(list, { paths: slip });
  ok(part.startsWith('## Rules for the files this step touches\n') && part.includes('### plugin-pages\n') && !part.includes('theme-swap') && !part.includes('tracker.mjs'), 'render: only what the paths need');
  eq(C.renderRules(list, slip), part, 'render: paths given bare');
  ok(C.renderRules(list, { paths: ['docs/x.txt'] }).includes('No CI check names these paths.'), 'render: nothing for these paths');
  ok(C.renderRules({ checks: [] }).includes('No check carries an axf-check@1 header yet.'), 'render: an empty list');
  eq(C.renderRules(list, { paths: [] }), md, 'render: no paths is the whole list');

  // ---------------------------------------------------------------- a broken header is a problem, never a silent gap
  put('framework/spec/check-broken.mjs', `${OPEN}${MARK} {"id":"broken","command":"node framework/spec/check-broken.mjs","applies":[],"rules":[]}${CLOSE}\n`);
  put('framework/spec/check-gate.mjs', `${OPEN}${MARK} {"id": nope}${CLOSE}\n`);
  const bad = C.collect(tmp);
  eq(bad.problems.map((p) => [p.file, p.line]), [['framework/spec/check-broken.mjs', 1], ['framework/spec/check-broken.mjs', 1], ['framework/spec/check-gate.mjs', 1]], 'collect: each broken header is a problem with its file and line');
  eq(bad.missing, [], 'collect: a script with a broken header is a problem, not missing');
  eq(C.collect(join(tmp, 'nowhere')).checks, [], 'collect: an empty folder reads as an empty list');
} finally { rmSync(tmp, { recursive: true, force: true }); }

// ---------------------------------------------------------------- this repo
{
  const list = C.collect(ROOT);
  for (const p of list.problems) ok(false, `${p.file}:${p.line}  ${p.error}`);
  for (const note of list.notes) console.log(`note: ${note}`);
  eq(list.checks.map((c) => c.id).filter((id, i, a) => a.indexOf(id) !== i), [], 'ids are unique');
  ok(list.checks.some((c) => c.id === 'check-rules' && c.file === 'framework/spec/check-check-rules.mjs'), 'this script carries its own header');
  for (const c of list.checks) {
    ok(c.rules.length > 0 && c.applies.length > 0, `${c.file}: ${c.id} has rules and applies`);
    for (const g of [...c.applies, ...c.rules.map((r) => r.pattern), ...c.generates.flatMap((x) => x.outputs)]) { try { C.globToRegExp(g.replace(/^!/, '')); } catch (e) { ok(false, `${c.file}: ${c.id}: glob ${g} cannot be read (${e.message})`); } }
  }
  const base = JSON.parse(readFileSync(BASELINE, 'utf8'));
  eq(base.$axf, 'check-rules-baseline@1', 'baseline frame');
  const allowed = new Set(base.missing);
  const missing = new Set(list.missing);
  for (const f of list.missing) ok(allowed.has(f), `${f}: CI runs this check script and it has no axf-check@1 header. Add one in its leading comments (id, command, applies, rules; framework/schemas/check-rules.json)`);
  const stale = base.missing.filter((f) => !missing.has(f));
  if (write) {
    const next = { ...base, missing: base.missing.filter((f) => missing.has(f)) };
    writeFileSync(BASELINE, `${JSON.stringify(next, null, 1)}\n`);
    console.log(`baseline: ${stale.length} entr${stale.length === 1 ? 'y' : 'ies'} dropped, ${next.missing.length} left`);
  } else if (stale.length) console.log(`note: ${stale.length} baseline entr${stale.length === 1 ? 'y' : 'ies'} no longer needed (node framework/spec/check-check-rules.mjs --write)`);
  const md = C.renderRules(list);
  eq(C.renderRules(C.collect(ROOT)), md, 'the rules list renders the same twice');
  console.log(`${failed ? 'FAIL' : 'ok'} check-rules@1: ${n - failed}/${n} (${list.checks.length} check(s) with a header, ${list.missing.length} without, ${list.generators.length} generator(s))`);
}
process.exit(failed ? 1 : 0);
