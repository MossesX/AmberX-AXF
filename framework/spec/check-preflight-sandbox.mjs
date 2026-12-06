#!/usr/bin/env node
/* axf-check@1 {"id":"preflight-sandbox","command":"node framework/spec/check-preflight-sandbox.mjs","applies":["framework/core/check-rules.mjs","framework/core/preflight.mjs","framework/core/preflight-record.mjs","framework/cli/preflight.mjs","framework/cli/check-plugin-pages.mjs","framework/cli/settings-iface.mjs","framework/spec/check-settings-iface.mjs","framework/spec/check-preflight-sandbox.mjs"],"rules":[{"text":"A step finishes only on a green pre-flight recorded for its branch's current head: `node framework/cli/preflight.mjs run --build <id> --step <sN>` runs the CI checks for the files the step touched and the generators whose output it must commit.","pattern":"framework/cli/preflight.mjs"},{"text":"The dispatcher refuses `act step <id> <sN> done` on a red, missing or stale pre-flight.","pattern":"framework/core/preflight-record.mjs"},{"text":"The X Gallery slip (a console plugin's page outside web/, its generated settings default not committed) is caught by the pre-flight, before the step finishes.","pattern":"apps/console-web/plugins/**"}]} */
/**
 * The X Gallery slip, caught before the step finishes (B-0006, Dec 5 2026: a console plugin's page sat in the plugin's
 * top folder, where the plugin page check never reads, and its generated settings default was not committed; nothing
 * said so until the one CI run after all 22 steps).
 *
 * In a throwaway copy of this repo (a temp dir, its own git, a scratch builds store; nothing here is written to):
 *   1. a sandbox build with one running step adds a minimal console plugin (the template) with the slip planted:
 *      the page in the plugin's top folder instead of web/, no generated settings default;
 *   2. `node framework/cli/preflight.mjs run` for that step exits non-zero, names the plugin page check (DESIGN-LANGUAGE
 *      §12) with the plugin and the settings default with its generator, the recorded preflight@1 is red, and the
 *      orchestrator refuses `act step … done`;
 *   3. the page moves under web/, the generator runs, both are committed: the pre-flight is green for that head and
 *      the step can be ticked;
 *   4. a later commit makes the record stale: the tick is refused until the pre-flight runs again.
 *
 * Only the checks under test keep their header in the copy (KEEP below): the plugin page check and the settings
 * checks. The rest of the plugin checks need Playwright, a console build or the network, and this test has to give the
 * same answer on any machine. Every other part is the real thing: the real headers, selectFor, the real check
 * commands, the real generator, the real store code and the real orchestrator.
 *
 *   node framework/spec/check-preflight-sandbox.mjs            run (says so and exits 0 when the pre-flight is not in this tree yet)
 *   node framework/spec/check-preflight-sandbox.mjs --strict   a missing part is a failure
 *   node framework/spec/check-preflight-sandbox.mjs --keep     leave the sandbox on disk and print where it is
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from '../core/check-rules.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const strict = process.argv.includes('--strict');
const keep = process.argv.includes('--keep');
/** The checks that keep their header in the sandbox: the two the slip breaks and the one that names the generator. */
const KEEP = Object.freeze(['plugin-pages', 'settings-iface', 'plugin-settings']);
const BUILD = 'preflight-sandbox';
const STEP = 's1';
const BRANCH = `claude/${BUILD}--${STEP}`;
const PLUGINS = 'apps/console-web/plugins';
const PLUGIN = `${PLUGINS}/${BUILD}`;
const DEFAULT = `${PLUGIN}/assets/settings/default-${BUILD}.json`;

let n = 0; let failed = 0;
const ok = (c, what, detail = '') => { n++; if (!c) { failed++; console.error(`✗ ${what}${detail ? `\n    ${String(detail).trim().split('\n').slice(-12).join('\n    ')}` : ''}`); } else console.log(`  ✓ ${what}`); return !!c; };
const skip = (why) => { console.log(`${strict ? 'FAIL' : 'skipped'} preflight-sandbox: ${why}`); process.exit(strict ? 1 : 0); };

// ---------------------------------------------------------------- what has to be in this tree
const NEEDS = ['framework/cli/preflight.mjs', 'framework/core/preflight.mjs', 'framework/core/preflight-record.mjs'];
const absent = NEEDS.filter((f) => !existsSync(join(ROOT, f)));
if (absent.length) skip(`${absent.join(', ')} ${absent.length === 1 ? 'is' : 'are'} not in this tree (built by other steps of the build)`);
const here = C.collect(ROOT);
const lacking = ['plugin-pages', 'settings-iface'].filter((id) => !here.checks.some((c) => c.id === id));
if (lacking.length) skip(`no axf-check@1 header with id ${lacking.join(' / ')} in this tree`);
const orchFolder = readdirSync(join(ROOT, PLUGINS)).find((f) => existsSync(join(ROOT, PLUGINS, f, 'orchestrator.mjs')));
if (!orchFolder) skip('no console plugin ships orchestrator.mjs');
const ORCH = `${PLUGINS}/${orchFolder}/orchestrator.mjs`;

// ---------------------------------------------------------------- the throwaway repo
const tmp = mkdtempSync(join(tmpdir(), 'axf-preflight-sandbox-'));
const box = join(tmp, 'repo');
const ENV = {
  ...process.env,
  AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off',
  AXF_PIPELINE_DIR: join(tmp, 'pipe'), AXF_DISPATCH_DIR: join(tmp, 'pipe'), AXF_SLOTS_DIR: join(tmp, 'slots'), AXF_SLOTS_TMUX: 'off', AXF_BUILD_LOCK_TMUX: 'off', AXF_BUILD_LOCK_PIDS: 'off',
  AXF_PIPELINE_WORKTREES: tmp, AXF_PIPELINE_WORKTREE_MODE: 'mkdir', AXF_PIPELINE_CONSOLE: 'off', AXF_CREW_SAY: 'off', AXF_BUILD_LIMIT: 'off', AXF_WATCHDOG2_DIR: join(tmp, 'wd2'),
  AXF_PIPELINE_LOCKED: '1', AXF_P2_LANDER: 'off', AXF_ACTOR: 'preflight-sandbox', AXF_BUILD: BUILD, AXF_STEP: STEP, AXF_BUILD_ID: BUILD, AXF_STEP_ID: STEP,
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0',
};
for (const k of ['AXF_ORCH_FILE', 'AXF_BUILDS_HOME', 'AXF_SESSION', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete ENV[k];
const sh = (cmd, args, cwd = box) => { const r = spawnSync(cmd, args, { cwd, env: ENV, encoding: 'utf8', timeout: 600_000, maxBuffer: 64 * 1024 * 1024 }); return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, stdout: r.stdout ?? '' }; };
const git = (...args) => { const r = sh('git', ['-c', 'user.name=preflight-sandbox', '-c', 'user.email=sandbox@invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args]); if (r.code) throw new Error(`git ${args.join(' ')}: ${r.out}`); return r.stdout.trim(); };
const node = (...args) => sh(process.execPath, args);
const put = (rel, text) => { mkdirSync(dirname(join(box, rel)), { recursive: true }); writeFileSync(join(box, rel), text); };
const read = (rel) => readFileSync(join(box, rel), 'utf8');
/** A script outside the repo copy (so it is never one of the step's changed files) that runs against the copy's own code. */
const tool = (name, body) => { const f = join(tmp, name); writeFileSync(f, `const at = (p) => import(${JSON.stringify(`${box}/`)} + p);\n${body}\n`); return (...args) => node(f, ...args); };

try {
  // this checkout as it stands: the commit, plus whatever is changed or new here and not ignored
  const rootGit = (...a) => { const r = spawnSync('git', a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); if (r.status) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return r.stdout; };
  rootGit('clone', '-q', '--shared', '--no-checkout', ROOT, box);
  git('checkout', '-q', '--detach', rootGit('rev-parse', 'HEAD').trim());
  const dirty = [...rootGit('diff', '--name-only', '-z', 'HEAD').split('\0'), ...rootGit('ls-files', '-z', '--others', '--exclude-standard').split('\0')].filter(Boolean);
  for (const rel of dirty) {
    if (existsSync(join(ROOT, rel))) { mkdirSync(dirname(join(box, rel)), { recursive: true }); copyFileSync(join(ROOT, rel), join(box, rel)); } else rmSync(join(box, rel), { force: true });
  }
  // only the checks under test keep their header
  const off = new Set(C.collect(box).checks.filter((c) => !KEEP.includes(c.id)).map((c) => c.file));
  const mark = new RegExp(`^(\\s*(?:\\/\\*+|\\/\\/+)[\\s*]*)${C.HEADER_FRAME}(?![\\w.-])`, 'gm');
  for (const rel of off) put(rel, read(rel).replace(mark, '$1axf-check-off@1'));
  const kept = C.collect(box);
  ok(kept.checks.length > 0 && kept.checks.every((c) => KEEP.includes(c.id)) && kept.problems.length === 0, `the sandbox holds only the checks under test (${kept.checks.map((c) => c.id).join(', ')})`, JSON.stringify(kept.problems));
  git('add', '-A', '.');
  git('commit', '-q', '--no-verify', '-m', 'sandbox: main');
  git('branch', '-f', 'main', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', 'main');
  git('checkout', '-q', '-b', BRANCH, 'main');

  // ---------------------------------------------------------------- the step's work, with the slip planted
  cpSync(join(box, PLUGINS, '_template'), join(box, PLUGIN), { recursive: true });
  const page = read(`${PLUGIN}/web/index.tsx`)
    .replace("const FOLDER = 'example'", `const FOLDER = '${BUILD}'`)
    .replace('<p className="fx-eyebrow">Plugin</p><h1>Example</h1></div>', '<p className="fx-eyebrow">System</p><h1>Example</h1><p className="fx-muted">A sandbox page for the pre-flight test.</p></div>');
  if (!page.includes(`const FOLDER = '${BUILD}'`) || !page.includes('A sandbox page for the pre-flight test.') || !/\bfunction ExampleView\(\) \{/.test(page) || !page.includes('\nexport const plugin')) throw new Error(`${PLUGINS}/_template/web/index.tsx no longer has the shape this test edits: update the sandbox plugin here`);
  put(`${PLUGIN}/plugin.json`, read(`${PLUGIN}/plugin.json`).replace('"builtWith": { "model": "", "builtAt": "" }', '"builtWith": { "model": "fable", "builtAt": "2026-12-05" }'));
  // the slip: the page (page head and all) in the plugin's top folder; web/index.tsx only wires it in
  const cut = page.indexOf('\nexport const plugin');
  const viewAt = page.indexOf('\nfunction ExampleView() {');
  const imports = page.slice(0, viewAt);
  const view = page.slice(viewAt, cut).replace('\nfunction ExampleView()', '\nexport function ExampleView()');
  const SLIP = `${PLUGIN}/page.tsx`; const FIXED = `${PLUGIN}/web/page.tsx`;
  put(SLIP, `${imports.replace("import { appMenu } from './menu';\n", '')}${view}`);
  put(`${PLUGIN}/web/index.tsx`, `import type { AxfWebLibrary } from '@console/axf/react/library';\nimport { PluginLifecyclePanel } from '@console/pluginLifecycle';\nimport { appMenu } from './menu';\nimport { ExampleView } from '../page';\n\nconst FOLDER = '${BUILD}';\n${page.slice(cut)}`);
  rmSync(join(box, PLUGIN, 'assets', 'settings'), { recursive: true, force: true }); // the generated default is not there
  git('add', '-A', '.');
  git('commit', '-q', '--no-verify', '-m', 'sandbox step: a console plugin, page in the top folder, no settings default');
  const changed = git('diff', '--name-only', 'main...HEAD').split('\n');
  ok(changed.includes(SLIP) && !changed.includes(DEFAULT), `the slip is planted (${SLIP}, no ${DEFAULT})`);

  // the rules a step reads first already say it
  const sel = C.selectFor(changed, kept);
  ok(sel.checks.some((c) => c.id === 'plugin-pages') && sel.checks.some((c) => c.id === 'settings-iface'), 'the changed paths pick the plugin page check and the settings check');
  ok(sel.rules.some((r) => r.check === 'plugin-pages' && /web\//.test(r.text)), 'the rules for those paths say a plugin page lives under web/');
  const gens = sel.generators.filter((g) => C.matches(g.outputs, DEFAULT));
  ok(gens.length >= 1, 'and name the generator that writes the settings default', JSON.stringify(sel.generators));

  // ---------------------------------------------------------------- the sandbox build: one step, building
  const seed = tool('seed.mjs', `
const BS = await at('framework/cli/builds-store.mjs'); const core = await at('framework/plan/builds-store-core.mjs'); const P2 = await at('framework/core/pipeline-status.mjs');
const [id, step, worktree, branch, file] = process.argv.slice(2);
BS.withStore((s) => { s.builds.push(core.normBuild(P2.transition({ id, title: 'Pre-flight sandbox', flow: P2.FLOW, steps: [P2.transition({ id: step, text: 'Add a console plugin', model: 'Fable', estimate: '5 min', files: [file] }, 'pending', { kind: 'step', by: 'test' }).rec] }, 'pending', { by: 'test' }).rec)); return s; }, { by: 'test' });
for (const to of P2.BUILD_FLOW.slice(1, P2.BUILD_FLOW.indexOf('building') + 1)) BS.setFlowStatus(id, to, { by: 'test' });
for (const to of P2.STEP_FLOW.slice(1, P2.STEP_FLOW.indexOf('building') + 1)) BS.setFlowStatus(id, to, { step, by: 'test', extra: { worktree, branch } });
const st = BS.loadStore().builds.find((b) => b.id === id).steps[0];
console.log(JSON.stringify({ status: st.status, worktree: st.worktree, branch: st.branch, done: !!st.done }));`);
  const seeded = seed(BUILD, STEP, box, BRANCH, `${PLUGIN}/**`);
  if (!ok(seeded.code === 0 && /"status":"building"/.test(seeded.stdout), 'a sandbox build with one building step is in the scratch store', seeded.out)) throw new Error('the sandbox build could not be seeded');
  const stepNow = tool('step.mjs', `
const BS = await at('framework/cli/builds-store.mjs'); const R = await at('framework/core/preflight-record.mjs');
const [id, step] = process.argv.slice(2);
const st = BS.loadStore().builds.find((b) => b.id === id).steps.find((x) => x.id === step);
console.log(JSON.stringify({ done: !!st.done, status: st.status, preflight: (await R.readPreflight(id, step)) ?? null }));`);
  const state = () => { const r = stepNow(BUILD, STEP); if (r.code) throw new Error(`reading the step: ${r.out}`); return JSON.parse(r.stdout.trim().split('\n').pop()); };
  const preflight = () => node('framework/cli/preflight.mjs', 'run', '--build', BUILD, '--step', STEP, '--base', 'main');
  const tick = () => node(ORCH, 'act', 'step', BUILD, STEP, 'done');
  const failedIds = (rec) => (rec?.checks ?? []).filter((c) => c.ok === false).map((c) => c.id);

  // no pre-flight yet: no tick
  let t = tick();
  ok(t.code !== 0 && /pre-?flight/i.test(t.out) && state().done === false, 'before any pre-flight the orchestrator refuses `act step … done`', t.out);

  // ---------------------------------------------------------------- red: caught before the step finishes
  let run = preflight();
  ok(run.code !== 0, 'the pre-flight exits non-zero on the slip', run.out);
  ok(/plugin-pages/.test(run.out) && run.out.includes(PLUGIN), `it names the plugin page check (the design-language check for plugin pages) with ${PLUGIN}`, run.out);
  ok((/settings-iface/.test(run.out) || run.out.includes(gens[0].command)) && run.out.includes(DEFAULT), `it names the missing settings default with its generator (${DEFAULT})`, run.out);
  let st = state();
  ok(st.preflight?.state === 'red', 'the recorded preflight@1 is red', JSON.stringify(st.preflight));
  ok(failedIds(st.preflight).includes('plugin-pages'), `the record lists the failed plugin page check (${failedIds(st.preflight).join(', ')})`);
  // the runner runs generators first, so the missing default shows as the generator's uncommitted output (a runner that only checks shows it as the failed settings check)
  ok(failedIds(st.preflight).includes('settings-iface') || (st.preflight?.generators ?? []).some((g) => g.ok === false && (g.dirty ?? []).includes(DEFAULT)), 'the record lists the settings default as generator output left uncommitted', JSON.stringify(st.preflight?.generators));
  ok(st.preflight?.head === git('rev-parse', 'HEAD'), "the record is for the step branch's head");
  t = tick();
  ok(t.code !== 0 && /pre-?flight/i.test(t.out), 'the orchestrator refuses `act step … done` on the red pre-flight', t.out);
  ok(state().done === false && state().status === 'building', 'the step is not ticked and stays building');

  // ---------------------------------------------------------------- the fix, in the same step
  renameSync(join(box, SLIP), join(box, FIXED));
  put(`${PLUGIN}/web/index.tsx`, read(`${PLUGIN}/web/index.tsx`).replace("from '../page'", "from './page'"));
  const gen = sh('bash', ['-c', gens[0].command]);
  ok(gen.code === 0 && existsSync(join(box, DEFAULT)), `the generator writes the settings default (${gens[0].command})`, gen.out);
  git('add', '-A', '.');
  git('commit', '-q', '--no-verify', '-m', 'sandbox step: the page under web/, the settings default generated');
  t = tick();
  ok(t.code !== 0 && state().done === false, 'the red record does not carry over to the fixed commit', t.out);
  run = preflight();
  ok(run.code === 0, 'the pre-flight is green once the page is under web/ and the default is committed', run.out);
  st = state();
  ok(st.preflight?.state === 'green' && failedIds(st.preflight).length === 0, 'the recorded preflight@1 is green', JSON.stringify(st.preflight));
  ok(st.preflight?.head === git('rev-parse', 'HEAD') && git('status', '--porcelain') === '', 'for the current head, with nothing left uncommitted');

  // ---------------------------------------------------------------- a later commit makes it stale
  put(`${PLUGIN}/web/page.tsx`, `${read(`${PLUGIN}/web/page.tsx`)}\n// one more change after the pre-flight\n`);
  git('commit', '-q', '--no-verify', '-am', 'sandbox step: a change after the pre-flight');
  t = tick();
  ok(t.code !== 0 && /stale|pre-?flight/i.test(t.out) && state().done === false, 'a commit after the pre-flight makes it stale: the tick is refused', t.out);
  run = preflight();
  ok(run.code === 0 && state().preflight?.head === git('rev-parse', 'HEAD'), 'the pre-flight runs green again for the new head', run.out);
  t = tick();
  ok(t.code === 0 && state().done === true, 'and the orchestrator ticks the step', t.out);
} catch (e) {
  failed++; console.error(`✗ ${e.stack || e.message}`);
} finally {
  if (keep) console.log(`sandbox kept at ${tmp}`); else rmSync(tmp, { recursive: true, force: true });
}
console.log(`${failed ? 'FAIL' : 'ok'} preflight-sandbox: ${n - failed}/${n}`);
process.exit(failed ? 1 : 0);
