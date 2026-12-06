#!/usr/bin/env node
/* axf-check@1 {"id":"preflight-plan","command":"node framework/spec/check-preflight.mjs","applies":["framework/core/preflight.mjs","framework/cli/preflight.mjs","framework/core/check-rules.mjs","framework/spec/check-preflight.mjs"],"rules":[{"text":"The pre-flight picks its checks and generators from the check-rules@1 list by the changed paths and runs the exact command CI runs; a heavy command goes through `node framework/cli/agent-slots.mjs heavy --`. It keeps no list of its own.","pattern":"framework/core/preflight.mjs"},{"text":"A pre-flight is green only when every check and every generator passed, no generated output is left uncommitted or changed, and every checked file is committed; the record names the HEAD it was made for and a later commit makes it stale.","pattern":"framework/cli/preflight.mjs"}]} */
// preflight@1 self-test: plan() on a fake check list (what a change picks, the order, heavy lines, one run for one
// command, generators, header problems, session files), the record and its freshness, the file:line findings, and
// the runner end to end in a sandbox repo (a red check with its finding, generated output left uncommitted, an
// uncommitted file, then green). Nothing here touches the builds store. Run: node framework/spec/check-preflight.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FRAME, HEAVY_PREFIX, COMMITTED_CHECK, HEADERS_CHECK, OUTPUT_MAX, plan, runLine, isSessionFile, findingsOf, cleanOutput, tailOf, toRecord, isGreen, freshness } from '../core/preflight.mjs';
import { parseArgs } from '../cli/preflight.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = join(ROOT, 'framework/cli/preflight.mjs');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`ok ${name}`); };
const ids = (p) => p.checks.map((c) => c.id);

// ------------------------------------------------------------------ a fake check list

const PAGES_GEN = { command: 'node framework/cli/settings-iface.mjs defaults --write', outputs: ['framework/assets/settings/**'] };
const LIST = {
  $axf: 'check-rules@1',
  checks: [
    { id: 'theme', file: 'framework/cli/check-theme.mjs', line: 2, command: 'node framework/cli/check-theme.mjs', applies: ['apps/**/*.css', 'apps/**/*.tsx'], rules: [{ text: 'Colours come from --fx-* tokens.', pattern: 'apps/**/*.css' }], generates: [], heavy: false },
    { id: 'plugin-pages', file: 'framework/cli/check-plugin-pages.mjs', line: 2, command: 'node framework/cli/check-plugin-pages.mjs', applies: ['apps/console-web/plugins/**'], rules: [{ text: "A console plugin's page lives under web/.", pattern: 'apps/console-web/plugins/*/web/**' }], generates: [PAGES_GEN], heavy: false },
    { id: 'design-language', file: 'framework/spec/check-design-language.mts', line: 2, command: 'npx -y tsx framework/spec/check-design-language.mts', applies: ['apps/console-web/plugins/**', 'framework/web/**'], rules: [{ text: 'Pages follow the design language.', pattern: 'apps/console-web/plugins/*/web/**' }], generates: [], heavy: false },
    { id: 'console-build', file: 'framework/cli/check-console-build.mjs', line: 2, command: 'npm --prefix apps/console-web run build && node framework/cli/check-console-build.mjs', applies: ['apps/console-web/**', '!apps/console-web/**/*.md'], rules: [{ text: 'The console builds.', pattern: 'apps/console-web/**' }], generates: [], heavy: true },
    { id: 'tracker', file: 'framework/cli/tracker.mjs', line: 2, command: 'node framework/cli/tracker.mjs --check', applies: ['framework/catalog/**'], rules: [{ text: 'The tracker is generated.', pattern: 'tracker.json' }], generates: [{ command: 'node framework/cli/tracker.mjs', outputs: ['tracker.json'] }], heavy: false },
    { id: 'theme-again', file: 'framework/spec/check-theme-again.mjs', line: 2, command: 'node  framework/cli/check-theme.mjs', applies: ['apps/**/*.css'], rules: [{ text: 'Same command, second header.', pattern: 'apps/**/*.css' }], generates: [], heavy: false },
    { id: 'always', file: 'framework/cli/check-tracking-files.mjs', line: 2, command: 'node framework/cli/check-tracking-files.mjs', applies: ['**'], rules: [{ text: 'No stray tracking files.', pattern: '**' }], generates: [], heavy: false },
  ],
  problems: [{ file: 'framework/cli/check-broken.mjs', line: 2, error: 'the header is not valid JSON' }],
};

// ------------------------------------------------------------------ plan()

t('no changed paths → nothing to run', () => {
  for (const paths of [[], null, undefined, '', ['', null, 7]]) {
    const p = plan(paths, LIST);
    assert.deepEqual(p, { paths: [], checks: [], generators: [], rules: [], problems: [] });
  }
});

t('a plugin page picks the plugin checks, light ones first by id, the heavy build last', () => {
  const p = plan(['apps/console-web/plugins/x-gallery/Gallery.tsx'], LIST);
  assert.deepEqual(ids(p), ['always', 'design-language', 'plugin-pages', 'theme', 'console-build']);
  assert.deepEqual(p.checks.map((c) => c.heavy), [false, false, false, false, true]);
  assert.deepEqual(p.checks.find((c) => c.id === 'plugin-pages').paths, ['apps/console-web/plugins/x-gallery/Gallery.tsx']);
  assert.equal(p.checks.find((c) => c.id === 'plugin-pages').file, 'framework/cli/check-plugin-pages.mjs');
});

t('command is the exact CI command; run puts a heavy one through the lock, each && part on its own', () => {
  const p = plan(['apps/console-web/src/App.tsx'], LIST);
  const light = p.checks.find((c) => c.id === 'theme'); const heavy = p.checks.find((c) => c.id === 'console-build');
  assert.equal(light.command, 'node framework/cli/check-theme.mjs');
  assert.equal(light.run, light.command);
  assert.equal(heavy.command, 'npm --prefix apps/console-web run build && node framework/cli/check-console-build.mjs');
  assert.equal(heavy.run, `${HEAVY_PREFIX} npm --prefix apps/console-web run build && ${HEAVY_PREFIX} node framework/cli/check-console-build.mjs`);
  assert.equal(HEAVY_PREFIX, 'node framework/cli/agent-slots.mjs heavy --');
  assert.equal(runLine('node a.mjs', false), 'node a.mjs');
  assert.equal(runLine(`${HEAVY_PREFIX} node a.mjs`, true), `${HEAVY_PREFIX} node a.mjs`, 'a command already under the lock is not wrapped twice');
  assert.equal(runLine('', true), '');
});

t('a path only one check names picks that check and the catch-all, nothing else', () => {
  assert.deepEqual(ids(plan(['framework/catalog/status.json'], LIST)), ['always', 'tracker']);
  assert.deepEqual(ids(plan(['README.md'], LIST)), ['always']);
  assert.deepEqual(ids(plan(['apps/console-web/README.md'], LIST)), ['always'], 'a !glob takes a path back out');
  assert.deepEqual(ids(plan(['README.md'], LIST.checks.filter((c) => c.id !== 'always'))), [], 'takes the bare checks array too');
});

t('generators: those of the picked checks, and any whose output was touched', () => {
  const page = plan(['apps/console-web/plugins/x-gallery/web/index.tsx'], LIST);
  assert.deepEqual(page.generators.map((g) => g.command), [PAGES_GEN.command]);
  assert.deepEqual(page.generators[0].outputs, PAGES_GEN.outputs);
  assert.deepEqual(page.generators[0].checks, ['plugin-pages']);
  const byHand = plan(['tracker.json'], LIST);
  assert.deepEqual(ids(byHand), ['always'], 'no check names tracker.json');
  assert.deepEqual(byHand.generators.map((g) => g.command), ['node framework/cli/tracker.mjs'], 'but its generator runs: a generated file edited by hand is caught');
  assert.deepEqual(byHand.generators[0].paths, ['tracker.json']);
  assert.deepEqual(plan(['README.md'], LIST).generators, []);
});

t('two checks with one command: it runs once, the second takes the result of the first', () => {
  const p = plan(['apps/demo/src/x.css'], LIST);
  assert.deepEqual(ids(p), ['always', 'theme', 'theme-again']);
  assert.equal(p.checks.find((c) => c.id === 'theme').same, undefined);
  assert.equal(p.checks.find((c) => c.id === 'theme-again').same, 'theme');
});

t('paths are made repo-relative, each once, sorted; session files are not a change', () => {
  const p = plan(['./framework/catalog/status.json', 'framework\\catalog\\status.json', '/README.md', '.axf-brief.md', '.axf-build.lock', 'my-build--s9.jsonl', 'my-build--s9.log'], LIST);
  assert.deepEqual(p.paths, ['README.md', 'framework/catalog/status.json']);
  assert.deepEqual(plan(['.axf-brief.md', 'run.log'], LIST), { paths: [], checks: [], generators: [], rules: [], problems: [] });
  assert.equal(isSessionFile('.axf-brief.md'), true);
  assert.equal(isSessionFile('build--s9.jsonl'), true);
  assert.equal(isSessionFile('logs/run.log'), false, 'only in the top folder');
  assert.equal(isSessionFile('framework/assets/.axf-x.json'), false);
  assert.equal(isSessionFile('README.md'), false);
});

t('rules of the picked checks come along, the ones about the changed path first', () => {
  const p = plan(['apps/console-web/plugins/x-gallery/Gallery.tsx'], LIST);
  assert.ok(p.rules.some((r) => r.check === 'plugin-pages' && /lives under web\//.test(r.text)));
  const firstIndirect = p.rules.findIndex((r) => !r.direct);
  assert.ok(firstIndirect < 0 || p.rules.slice(firstIndirect).every((r) => !r.direct));
  assert.equal(p.rules.find((r) => r.check === 'plugin-pages').direct, false, 'the page is outside web/: the rule is not about where it is, but still applies');
});

t('a header that cannot be read is a problem only when its file is in the change', () => {
  assert.deepEqual(plan(['README.md'], LIST).problems, []);
  assert.deepEqual(plan(['framework/cli/check-broken.mjs'], LIST).problems, [{ file: 'framework/cli/check-broken.mjs', line: 2, error: 'the header is not valid JSON' }]);
});

t('plan is pure: the list and the paths are left as they were, the same input gives the same plan', () => {
  const before = JSON.stringify(LIST); const paths = ['framework/catalog/status.json', 'apps/demo/src/x.css'];
  const a = plan(paths, LIST); const b = plan(paths, LIST);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(LIST), before);
  assert.deepEqual(paths, ['framework/catalog/status.json', 'apps/demo/src/x.css']);
});

// ------------------------------------------------------------------ the record

t('toRecord: green only when every check and generator passed and nothing generated is left over', () => {
  const ok = toRecord({ head: 'abc1234def', changed: ['a', 'b'], checks: [{ id: 'theme', command: 'node x', ok: true, ms: 12.4, output: 'noise' }], generators: [{ command: 'node gen', ok: true, dirty: [] }] });
  assert.deepEqual(ok, { state: 'green', head: 'abc1234def', changed: 2, checks: [{ id: 'theme', command: 'node x', ok: true, ms: 12 }], generators: [{ command: 'node gen', ok: true, dirty: [] }] });
  assert.equal(toRecord({ head: 'h' }).state, 'green', 'nothing applied, nothing failed');
  const red = toRecord({ head: 'h', changed: 1, checks: [{ id: 'theme', command: 'node x', ok: false, ms: 5, output: '\u001b[31mapps/a.css:3: literal colour\u001b[0m\n' }] });
  assert.equal(red.state, 'red');
  assert.equal(red.checks[0].output, 'apps/a.css:3: literal colour', 'a failed check keeps its output, as plain text');
  const dirty = toRecord({ head: 'h', generators: [{ command: 'node gen', ok: true, dirty: ['b.json', 'a.json', 'a.json'] }] });
  assert.equal(dirty.state, 'red');
  assert.deepEqual(dirty.generators, [{ command: 'node gen', ok: false, dirty: ['a.json', 'b.json'] }]);
  assert.equal(toRecord({ at: '2026-12-06T00:00:00.000Z' }).at, '2026-12-06T00:00:00.000Z');
  assert.equal('at' in toRecord({}), false, 'the store stamps the time when none is given');
  const long = toRecord({ checks: [{ id: 'x', command: 'x', ok: false, output: `${'line\n'.repeat(5000)}the last line` }] });
  assert.ok(long.checks[0].output.length <= OUTPUT_MAX + 1 && long.checks[0].output.endsWith('the last line'), 'the tail is kept');
  assert.equal(isGreen({ checks: [{ ok: true }], generators: [{ ok: true, dirty: ['x'] }] }), false);
});

t('freshness: a green record is green only for the HEAD it was made for', () => {
  const green = toRecord({ head: 'a'.repeat(40) });
  assert.equal(freshness(green, 'a'.repeat(40)), 'green');
  assert.equal(freshness(green, 'a'.repeat(9)), 'green', 'a short sha of the same commit');
  assert.equal(freshness(green, 'b'.repeat(40)), 'stale', 'a later commit makes the record stale');
  assert.equal(freshness(green, ''), 'stale');
  assert.equal(freshness({ ...green, head: '' }, 'a'.repeat(40)), 'stale');
  assert.equal(freshness(toRecord({ head: 'a'.repeat(40), checks: [{ id: 'x', command: 'x', ok: false }] }), 'a'.repeat(40)), 'red');
  assert.equal(freshness({ state: 'green', head: 'a'.repeat(40), checks: [{ ok: false }], generators: [] }, 'a'.repeat(40)), 'red', 'green over a failed check is red');
  assert.equal(freshness(null, 'a'.repeat(40)), 'none');
  assert.equal(freshness({ state: 'pending' }, 'a'.repeat(40)), 'none');
});

// ------------------------------------------------------------------ findings

t('findingsOf: the file:line places in a check output, each once, in order', () => {
  const out = [
    'checking 12 plugins…',
    'apps/console-web/plugins/x-gallery/web/index.tsx:14: page head has no fx-eyebrow',
    '  ✗ (framework/web/theme.css:120:7) literal colour #fff',
    'apps/console-web/plugins/x-gallery/web/index.tsx:14: said twice',
    'listening on localhost:3000, see https://example.com:443/x',
    '    at run (node:internal/modules/run_main:128:12)',
    '    at file:///repo/node_modules/tsx/dist/loader.mjs:9:1',
    'settings.json:1 is missing a default',
  ].join('\n');
  assert.deepEqual(findingsOf(out), [
    { file: 'apps/console-web/plugins/x-gallery/web/index.tsx', line: 14, text: 'apps/console-web/plugins/x-gallery/web/index.tsx:14: page head has no fx-eyebrow' },
    { file: 'framework/web/theme.css', line: 120, col: 7, text: '✗ (framework/web/theme.css:120:7) literal colour #fff' },
    { file: 'settings.json', line: 1, text: 'settings.json:1 is missing a default' },
  ]);
  assert.deepEqual(findingsOf(''), []);
  assert.equal(findingsOf(Array.from({ length: 80 }, (_, i) => `a/b.mjs:${i + 1}: x`).join('\n')).length, 50);
  assert.equal(cleanOutput('a\r\nprogress 1\rprogress 2\rdone  \n\n'), 'a\ndone');
  assert.equal(tailOf('short', 10), 'short');
  assert.ok(tailOf('x'.repeat(50), 10).length <= 11);
});

// ------------------------------------------------------------------ the CLI

t('parseArgs: run and status, the options, bad input', () => {
  assert.deepEqual(parseArgs(['run', '--build', 'b1', '--step', 's9']), { cmd: 'run', build: 'b1', step: 's9', base: 'main', dryRun: false, record: true, json: false, root: null, timeout: 1800, help: false });
  const o = parseArgs(['run', '--build=b1', '--step=s2', '--base', 'release', '--dry-run', '--json', '--no-record', '--root', '/tmp/x', '--timeout', '60']);
  assert.deepEqual([o.build, o.step, o.base, o.dryRun, o.json, o.record, o.root, o.timeout], ['b1', 's2', 'release', true, true, false, '/tmp/x', 60]);
  assert.equal(parseArgs(['status', '--build', 'b', '--step', 's1']).cmd, 'status');
  assert.throws(() => parseArgs(['run', '--wat']), /unknown option/);
  assert.throws(() => parseArgs(['run', '--build']), /needs a value/);
  assert.throws(() => parseArgs(['run', '--timeout', 'soon']), /seconds/);
});

// a sandbox repo: one check with a header (a page must live under web/, a settings default must exist), one generator
const tmp = mkdtempSync(join(tmpdir(), 'axf-preflight-'));
const sh = (cmd, cwd = tmp) => { const r = spawnSync(cmd, { cwd, shell: true, encoding: 'utf8' }); assert.equal(r.status, 0, `${cmd}\n${r.stdout}${r.stderr}`); return r.stdout; };
const put = (rel, text) => { mkdirSync(dirname(join(tmp, rel)), { recursive: true }); writeFileSync(join(tmp, rel), text); };
const cli = (...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args, '--root', tmp], { cwd: ROOT, encoding: 'utf8' });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* text output */ }
  return { code: r.status, out: r.stdout, err: r.stderr, json };
};
try {
  put('framework/cli/check-pages.mjs', `#!/usr/bin/env node
/* axf-check@1 {"id":"pages","command":"node framework/cli/check-pages.mjs","applies":["plugins/**"],"rules":[{"text":"A page lives under web/.","pattern":"plugins/*\\/web/**"}],"generates":[{"command":"node framework/cli/gen-defaults.mjs","outputs":["defaults/**"]}]} */
import { readdirSync, existsSync } from 'node:fs';
let bad = 0;
for (const p of existsSync('plugins') ? readdirSync('plugins') : []) {
  for (const f of readdirSync('plugins/' + p)) if (f.endsWith('.tsx')) { console.error('plugins/' + p + '/' + f + ':1: a page lives under web/, not in the plugin folder'); bad++; }
  if (!existsSync('defaults/' + p + '.json')) { console.error('defaults/' + p + '.json is missing: run the generator'); bad++; }
}
process.exit(bad ? 1 : 0);
`);
  put('framework/cli/gen-defaults.mjs', `import { readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
mkdirSync('defaults', { recursive: true });
for (const p of existsSync('plugins') ? readdirSync('plugins') : []) writeFileSync('defaults/' + p + '.json', JSON.stringify({ plugin: p }) + '\\n');
`);
  put('README.md', 'sandbox\n');
  sh('git init -q -b main && git config user.email t@example.invalid && git config user.name t && git config commit.gpgsign false && git add -A && git commit -q -m base && git checkout -q -b step');

  t('sandbox: a step that changed nothing has nothing to run and is green', () => {
    const r = cli('run', '--no-record', '--json');
    assert.equal(r.code, 0, r.err);
    assert.deepEqual([r.json.$axf, r.json.state, r.json.changed, r.json.checks, r.json.generators, r.json.recorded], [FRAME, 'green', [], [], [], false]);
  });

  // the slip: the page in the plugin's top folder, the generated default never made
  put('plugins/gallery/Gallery.tsx', 'export default function Gallery() { return null; }\n');
  put('.axf-brief.md', 'the session brief\n');

  t('sandbox: --dry-run lists what would run and runs nothing', () => {
    const r = cli('run', '--dry-run', '--json');
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.json.paths, ['plugins/gallery/Gallery.tsx'], 'untracked files count, the session brief does not');
    assert.deepEqual(r.json.checks.map((c) => c.run), ['node framework/cli/check-pages.mjs']);
    assert.deepEqual(r.json.generators.map((g) => g.command), ['node framework/cli/gen-defaults.mjs']);
    assert.equal(sh('git status --porcelain -- defaults'), '', 'the generator did not run');
    assert.match(cli('run', '--dry-run').out, /node framework\/cli\/check-pages\.mjs {3}# pages/);
  });

  t('sandbox: the misplaced page and the missing generated default are caught, with file:line', () => {
    const r = cli('run', '--no-record', '--json');
    assert.equal(r.code, 1, r.err);
    assert.equal(r.json.state, 'red');
    const pages = r.json.checks.find((c) => c.id === 'pages');
    assert.equal(pages.ok, false);
    assert.deepEqual(pages.findings.map((f) => `${f.file}:${f.line}`), ['plugins/gallery/Gallery.tsx:1']);
    assert.deepEqual(r.json.generators.map((g) => [g.ok, g.dirty]), [[false, ['defaults/gallery.json']]], 'the generator wrote the default: it must be committed');
    assert.deepEqual(r.json.checks.find((c) => c.id === COMMITTED_CHECK).paths, ['plugins/gallery/Gallery.tsx']);
    const text = cli('run', '--no-record');
    assert.equal(text.code, 1);
    assert.match(text.out, /FAILED pages {2}node framework\/cli\/check-pages\.mjs/);
    assert.match(text.out, /plugins\/gallery\/Gallery\.tsx:1 {2}/);
    assert.match(text.out, /FAILED generator {2}node framework\/cli\/gen-defaults\.mjs[\s\S]*defaults\/gallery\.json/);
    assert.match(text.out, /pre-flight RED/);
  });

  t('sandbox: fixed but not committed is still red; committed is green for that HEAD', () => {
    sh('mkdir -p plugins/gallery/web && mv plugins/gallery/Gallery.tsx plugins/gallery/web/index.tsx');
    const loose = cli('run', '--no-record', '--json');
    assert.equal(loose.code, 1);
    assert.equal(loose.json.checks.find((c) => c.id === 'pages').ok, true);
    assert.deepEqual(loose.json.checks.filter((c) => !c.ok).map((c) => c.id), [COMMITTED_CHECK]);
    assert.equal(loose.json.generators[0].ok, false);
    sh('git add -A -- plugins defaults && git commit -q -m "gallery page"');
    const done = cli('run', '--no-record', '--json');
    assert.equal(done.code, 0, done.out + done.err);
    assert.equal(done.json.state, 'green');
    assert.equal(done.json.head, sh('git rev-parse HEAD').trim());
    assert.deepEqual(done.json.changed, ['defaults/gallery.json', 'plugins/gallery/web/index.tsx']);
    assert.deepEqual(done.json.generators.map((g) => [g.ok, g.dirty]), [[true, []]]);
  });

  t('sandbox: a generated file edited by hand is caught by its generator', () => {
    put('defaults/gallery.json', '{"plugin":"gallery","by":"hand"}\n');
    sh('git commit -q -am "edit a default by hand"');
    const r = cli('run', '--no-record', '--json');
    assert.equal(r.code, 1);
    assert.deepEqual(r.json.generators.map((g) => [g.ok, g.dirty]), [[false, ['defaults/gallery.json']]]);
    sh('git commit -q -am "regenerated"');
    assert.equal(cli('run', '--no-record', '--json').code, 0);
  });

  t('sandbox: a changed check script with a header that cannot be read fails the pre-flight', () => {
    put('framework/cli/check-other.mjs', '/* axf-check@1 {"id":"other","command": } */\n');
    sh('git add -A -- framework && git commit -q -m "a broken header"');
    const r = cli('run', '--no-record', '--json');
    assert.equal(r.code, 1);
    const bad = r.json.checks.find((c) => c.id === HEADERS_CHECK);
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.findings.map((f) => `${f.file}:${f.line}`), ['framework/cli/check-other.mjs:1']);
  });

  t('usage: run records on a step, so it needs --build and --step; no merge base is an error, not a pass', () => {
    assert.equal(cli('run').code, 2);
    assert.equal(cli('status').code, 2);
    assert.equal(cli('fly').code, 2);
    assert.equal(cli().code, 2);
    const r = cli('run', '--no-record', '--base', 'no-such-branch');
    assert.equal(r.code, 2);
    assert.match(r.err, /no merge base/);
  });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\ncheck-preflight: ${n} checks passed`);
