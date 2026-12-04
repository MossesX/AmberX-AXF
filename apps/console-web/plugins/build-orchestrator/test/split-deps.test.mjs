#!/usr/bin/env node
/**
 * The split fills the slots (Dec 4 2026): a step waits on another step only when it needs that step's output, and the
 * split records it on the step itself (`dependsOn` in the answer, `after` in the store). Everything else is independent,
 * with its own files, so the build takes as many slots as it has steps that can start. Until then the splitter prompt
 * made "the step right before it" the default and the rules fallback named nothing, so every build was one chain.
 *   - the prompts (builds@1 and Pipeline 2.0) ask for dependencies by output only, [] by default
 *   - parseSplit: a step that names nothing is independent, never "after the previous step"
 *   - rulesSplit / rulesDeps: independent lines are parallel with their own files; a real dependency is a chain
 *   - Pipeline 2.0 on a scratch store: Fable's design and the rules fallback both store `after` on every step
 *   node apps/console-web/plugins/build-orchestrator/test/split-deps.test.mjs
 */
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'axf-splitdeps-'));
const wt = join(tmp, 'wt'); mkdirSync(wt);
const launcher = join(tmp, 'launcher.sh');
writeFileSync(launcher, '#!/bin/bash\necho "started in $PWD"\n'); chmodSync(launcher, 0o755);
const answer = (name, steps) => { const f = join(tmp, `${name}.json`); writeFileSync(f, JSON.stringify({ steps })); return `cat >/dev/null; cat ${f}`; };
Object.assign(process.env, {
  AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off',
  AXF_PIPELINE_DIR: join(tmp, 'pipe'), AXF_DISPATCH_DIR: join(tmp, 'pipe'), AXF_SLOTS_DIR: join(tmp, 'slots'), AXF_SLOTS_TMUX: 'off', AXF_BUILD_LOCK_TMUX: 'off', AXF_BUILD_LOCK_PIDS: 'off',
  AXF_PIPELINE_LAUNCHER: launcher, AXF_PIPELINE_WORKTREES: wt, AXF_PIPELINE_WORKTREE_MODE: 'mkdir', AXF_PIPELINE_CONSOLE: 'off', AXF_CREW_SAY: 'off', AXF_BUILD_LIMIT: 'off',
  AXF_WATCHDOG2_DIR: join(tmp, 'wd2'), AXF_BUILD_ID_GATE: 'off', AXF_P2_SLOTS: '6',
  AXF_P2_ACCOUNTS: JSON.stringify([{ name: 'a', usable: true, free: 8, running: 0, usageLeft: 1 }]),
});
const BS = await import('../../../../../framework/cli/builds-store.mjs');
const core = await import('../../../../../framework/plan/builds-store-core.mjs');
const P2 = await import('../../../../../framework/core/pipeline-status.mjs');
const BP = await import('../../../../../framework/core/build-pipeline.mjs');
const PC = await import('../pipeline-core.mjs');
await import('../pipeline.mjs'); // binds pipeline2.mjs
const F = await import('../pipeline2.mjs');

let n = 0; let failed = 0;
const ok = (c, what) => { n++; if (!c) { failed++; console.error(`✗ ${what}`); } else console.log(`  ✓ ${what}`); };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}${JSON.stringify(a) === JSON.stringify(b) ? '' : `: ${JSON.stringify(a)} != ${JSON.stringify(b)}`}`);
const disjoint = (steps) => steps.every((a, i) => steps.every((b, j) => j <= i || !P2.filesOverlap(a.files, b.files)));
/** The steps a dispatcher may start now, by the store's own rule (build-pipeline@1 readySteps). */
const startable = (steps) => BP.readySteps({ steps }).map((s) => s.id);

console.log('the prompts: a dependency is another step\'s output, and [] is the default');
{
  const b = { id: 'p', title: 'Icon browser', detail: 'Add an icon browser.', planning: [{ text: 'List the packs' }] };
  for (const [name, p] of [['builds@1', PC.splitPrompt(b)], ['Pipeline 2.0', PC.p2SplitPrompt(b, { slots: 6 })]]) {
    ok(p.includes(PC.DEPENDS_RULE) && p.includes(PC.FILES_RULE), `${name}: the one dependency rule and the one files rule`);
    ok(/"dependsOn":\[\]/.test(p), `${name}: the JSON shape shows an independent step`);
    ok(!/by default that is the step right before it/.test(p) && !/one after another/.test(p), `${name}: no "previous step" default`);
  }
  ok(/whose output it needs/.test(PC.DEPENDS_RULE) && /is not a dependency/.test(PC.DEPENDS_RULE) && /starts at once in a free slot/.test(PC.DEPENDS_RULE), 'the rule: output only; plan order is not a dependency');
  ok(/their own files/.test(PC.FILES_RULE), 'the rule: independent steps have their own files');
}

console.log('parseSplit: independent work gives parallel steps with disjoint files; a real dependency gives a chain');
{
  const st = (text, files, dependsOn) => ({ text, model: 'Opus', estimate: '10 min', files, ...(dependsOn ? { dependsOn } : {}) });
  const free = PC.parseSplit(JSON.stringify({ steps: [st('Fix the lander merge wait', ['deploy/lander/run.mjs'], []), st('Fix the slot view', ['apps/console-web/plugins/agent-slots/']), st('Fix the screenshot capture', ['framework/cli/shot.mjs'])] }));
  eq(free.error, '', 'the answer passes');
  eq(free.steps.map((s) => s.dependsOn), [[], [], []], 'every step is independent, also the ones that named no dependsOn');
  ok(disjoint(free.steps), 'their files are disjoint');
  eq(startable(free.steps), ['s1', 's2', 's3'], 'all three can start at once');
  const chain = PC.parseSplit(JSON.stringify({ steps: [st('Add the pack schema', ['framework/schemas/pack.json'], []), st('Read packs through the schema in the store', ['framework/cli/packs.mjs'], ['s1']), st('Show the packs in the console', ['apps/console-web/plugins/packs/'], ['s2']), st('Unrelated: fix the toolbar label', ['apps/console-web/plugins/toolbar/'], [])] }));
  eq(chain.steps.map((s) => s.dependsOn), [[], ['s1'], ['s2'], []], 'the chain is recorded step by step, the unrelated step stays out of it');
  eq(startable(chain.steps), ['s1', 's4'], 'only the head of the chain and the independent step can start');
  eq(startable(chain.steps.map((s, i) => (i === 0 ? { ...s, done: true } : s))), ['s2', 's4'], 'the next link starts when the one before it is done');
}

console.log('rules fallback: no chain in step order');
{
  const free = PC.rulesSplit({ id: 'r1', title: 'Three fixes', detail: '1. Fix the merge wait in deploy/lander/run.mjs.\n2. Show every slot in apps/console-web/plugins/agent-slots/.\n3. Capture the main pane in framework/cli/shot.mjs.' });
  const work = free.slice(0, -1); const last = free.at(-1);
  eq(work.map((s) => s.dependsOn), [[], [], []], 'independent lines are independent steps (each with an explicit empty list)');
  eq(work.map((s) => s.files.length), [1, 1, 1], 'each step owns the path its line names');
  ok(disjoint(work), 'their files are disjoint');
  eq(startable(free), work.map((s) => s.id), 'all of them can start at once');
  eq(last.dependsOn, work.map((s) => s.id), 'only the closing tests + PR step waits, on all of them');
  ok(free.every((s) => Array.isArray(s.dependsOn)), 'no step is left to the implicit previous-step order');

  const chain = PC.rulesSplit({ id: 'r2', title: 'Packs', detail: '1. Rename the plugin tab in apps/console-web/plugins/packs/web/Tab.tsx.\n2. Add the packs reader in framework/cli/packs.mjs.\n3. Then list the packs it reads in the console.\n4. Add a test for the reader in framework/cli/packs.mjs.\n5. Document what step 1 renamed.' });
  const by = (re) => chain.find((s) => re.test(s.text));
  eq(by(/Rename/).dependsOn, [], 'a line that needs nothing is independent');
  eq(by(/Then list/).dependsOn, [by(/packs reader/).id], '"Then …" needs the line before it');
  eq(by(/Add a test/).dependsOn, [by(/packs reader/).id], 'a line that changes the same file waits on the earlier one');
  eq(by(/Document/).dependsOn, [by(/Rename/).id], '"step 1" names the step it needs');
  eq(startable(chain), [by(/Rename/).id, by(/packs reader/).id].sort(), 'the two independent heads start at once; their chains wait');
  eq(PC.splitCycle(chain), null, 'no cycle');
  ok(chain.every((s) => s.dependsOn.every((d) => Number(d.slice(1)) < Number(s.id.slice(1)))), 'a step never waits on a later one (Fable-first keeps the order of a chain)');
  eq(PC.pathsIn('Fix deploy/lander/run.mjs and the tests in deploy/lander/test/ (REST/MCP/CLI, and/or, Dec 3/4); see pipeline.mjs.'), ['deploy/lander/run.mjs', 'deploy/lander/test/', 'pipeline.mjs'], 'pathsIn: repo paths only');
}

console.log('Pipeline 2.0: the split stores each step\'s dependencies');
const get = (id) => BS.loadStore().builds.find((b) => b.id === id);
const send = (id, planning = []) => BS.withStore((s) => { s.builds.push(core.normBuild(P2.transition({ id, title: id, detail: 'A plan from Plan Studio.', flow: P2.FLOW, steps: [], planning }, 'pending', { by: 'test' }).rec)); return s; }, { by: 'test' });
const split = (id, splitter) => { const r = F.advance({ build: id, env: { ...process.env, AXF_PIPELINE_SPLITTER: splitter } }); return { r, b: get(id) }; };
{
  const d = (text, files, dependsOn) => ({ text, model: 'Opus', minutes: 10, files, ...(dependsOn ? { dependsOn } : {}) });
  send('free');
  const { b } = split('free', answer('free', [d('Fix the lander merge wait', ['deploy/lander/run.mjs'], []), d('Fix the slot view', ['apps/console-web/plugins/agent-slots/'], []), d('Fix the screenshot capture', ['framework/cli/shot.mjs']), d('Fix the store watch', ['deploy/expected-state/'], [])]));
  eq(b.steps.length, 4, 'independent work: four steps');
  eq(b.steps.map((s) => s.after), [[], [], [], []], 'each stored with an explicit empty dependency list');
  ok(disjoint(b.steps), 'and disjoint files');
  eq(startable(b.steps.map((s) => ({ id: s.id, after: s.after, files: s.files }))), ['s1', 's2', 's3', 's4'], 'so all four can take a slot at once');
  ok(b.notes.some((x) => /4 of 4 can start at once, 0 wait on another step's output/.test(x.text)), 'the split note says how many start at once');

  send('chain');
  const c = split('chain', answer('chain', [d('Add the pack schema', ['framework/schemas/pack.json'], []), d('Read packs through the schema', ['framework/cli/packs.mjs'], ['s1']), d('Show the packs in the console', ['apps/console-web/plugins/packs/'], ['s2']), d('Fix the toolbar label', ['apps/console-web/plugins/toolbar/'], [])])).b;
  eq(c.steps.map((s) => s.after), [[], ['s1'], ['s2'], []], 'a real dependency: the chain is stored step by step, the unrelated step is independent');
  eq(startable(c.steps.map((s) => ({ id: s.id, after: s.after, files: s.files }))), ['s1', 's4'], 'only the head of the chain and the independent step can start');

  send('joined');
  const j = split('joined', answer('joined', [d('Add the reader', ['framework/cli/packs.mjs'], []), d('Add the console list', ['apps/console-web/plugins/packs/'], ['s1']), d('Add the reader\'s cache', ['framework/cli/packs.mjs'], ['s1']), d('Add the settings row', ['apps/console-web/plugins/settings/'], ['s3'])])).b;
  eq(j.steps.length, 3, 'steps that share a file are one session (as before)');
  eq(j.steps.map((s) => s.after), [[], ['s1'], ['s1']], 'dependencies follow their steps into the joined part; one inside a part needs no record');

  send('bad');
  const bad = split('bad', answer('bad', [d('Add the reader', ['a/x.mjs'], ['s2']), d('Add the list', ['b/y.mjs'], [])])).b;
  ok(/depends on a later step/.test(bad.notes.map((x) => x.text).join('\n')), 'a design that waits on a later step is not used (the note says why)');
  eq(bad.split?.model, 'rules', 'the rules fallback split it instead');

  send('rules', [{ text: 'Fix the merge wait in deploy/lander/run.mjs', files: ['deploy/lander/run.mjs'] }, { text: 'Show every slot in the slot view', files: ['apps/console-web/plugins/agent-slots/'] }, { text: 'Then show why each slot waits', files: ['apps/console-web/plugins/slot-reasons/'] }]);
  const ru = split('rules', 'exit 1').b;
  eq(ru.split?.model, 'rules', 'no Fable: the rules fallback splits the plan');
  eq(ru.steps.map((s) => s.after), [[], [], ['s2']], 'the fallback: independent planning steps are independent, "Then …" waits on the one before it');
}
{
  const s = (needs, files) => ({ needs, files });
  const tied = F.dependentParts([s([], ['a']), s([0], ['b']), s([1], ['a'])]);
  eq([tied.parts.length, tied.after], [1, [[]]], 'dependentParts: two parts that need each other become one');
}

console.log(`\n${n - failed}/${n} passed`);
process.exit(failed ? 1 : 0);
