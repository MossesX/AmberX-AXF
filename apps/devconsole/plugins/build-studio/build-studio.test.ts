/**
 * Build Studio in the Dev Console: plans, the orchestrator and the pipeline hook, end to end on the Dev Console's own
 * host parts (the folder reader, the plugin source, the app registry), with the store on axHub in memory.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/build-studio.test.ts
 *
 * Fails when:
 *   - the Dev Console app does not ship it, or its nav entry and menus (a submenu per group) are missing
 *   - a plan does not start planned, cannot be made, changed, copied, moved, removed and undone by a tap and by voice,
 *     or a step cannot be added, changed, moved, marked and removed
 *   - a person can move a build the pipeline has, the pipeline can move one backwards, or a move the contract does not
 *     name gets through (PIPELINE.md's table and the contract must say the same)
 *   - the queue is not emergency first then in order, a full queue takes one more, or a build moves past its group
 *   - the brake does not hold: paused or full and a build still starts, two builds on the same files start together,
 *     a step starts with no slot free, a fourth fix PR is taken, a test build lands
 *   - two steps that share a file land in one group, or a fix retests steps it does not touch
 *   - a step the pipeline takes has no model, a Sonnet or Haiku pick gets through, or its brief misses the rules, the
 *     files or "Done means"
 *   - a sub-step is not sent to the pipeline along with its step (its number, title and full text, none dropped), a
 *     plan copied as text leaves one out, or a step or plan with none is sent or copied any differently than before
 *   - recall of a running build moves it before the pipeline says it is stopped
 *   - the build steps the splitter made replace or change the plan's own steps, something runs, stops or is counted on
 *     the plan's steps while there are build steps, a planning step is dropped, or a recall leaves a build step behind
 *   - a loop is not caught, or a step is stopped just for running long
 *   - an archived plan is still a live row, comes back by itself, or is deleted on the first ask
 *   - anything is kept outside its own tables and settings on axHub, or one row is left after the app is uninstalled
 */
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../../../../framework/core/amberx-plugin-loader';
import { checkPlugins } from '../../../../framework/core/amberx-plugin-contract';
import { createAppRegistry } from '../../../../framework/core/amberx-apps';
import { readPluginFolders } from '../../server/files';
import { pluginSource } from '../../server/plugins';
import { CONTRACT, MODEL_POLICY } from './contract';
import * as FC from './forecast';
import * as M from './model';
import { forPipeline, stepBrief, withSubSteps } from './pipeline';
import { planText } from './screen';
import { KNOBS } from './rows';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
const ID = 'build-studio';
const OWNER = `plugins/${ID}`;

async function main() {
  const fs: any = await import('node:fs');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const appManifest = JSON.parse(fs.readFileSync(path.resolve(here, '../../app.manifest.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(here, 'plugin.json'), 'utf8'));

  let failed = 0;
  let passed = 0;
  const check = (name: string, ok: unknown, detail: unknown = '') => {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)}` : ''}`);
  };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  /* ---------------------------------------------------------------- the model by itself (pure) */

  const st = (id: string, files: string[] = [], extra: M.Rec = {}) => ({ id, title: id, files, ...extra });
  // no rounds (Dec 30 2026): inside one build only `after` holds a step; files and "no files" hold nothing
  check('two steps on one file share a group, and keep their order', same(M.parallelGroups([st('a', ['x.ts']), st('b', ['y.ts']), st('c', ['x.ts'])]), [['a', 'b', 'c']]));
  check('a step that lists no files does not run alone', same(M.parallelGroups([st('a', ['x.ts']), st('b'), st('c', ['y.ts'])]), [['a', 'b', 'c']]));
  check('a listed folder and a file in it share a group', same(M.parallelGroups([st('a', ['plugins/p/']), st('b', ['plugins/p/index.ts']), st('c', ['plugins/q/index.ts'])]), [['a', 'b', 'c']]));
  check('a build still in rounds keeps the old groups: a shared file or no files splits them',
    same(M.parallelGroups([st('a', ['x.ts']), st('b', ['y.ts']), st('c', ['x.ts'])], true), [['a', 'b'], ['c']]) && same(M.parallelGroups([st('a', ['x.ts']), st('b'), st('c', ['y.ts'])], true), [['a'], ['b'], ['c']])
    && same(M.parallelGroups([st('a', ['plugins/p/']), st('b', ['plugins/p/index.ts']), st('c', ['plugins/q/index.ts'])], true), [['a', 'c'], ['b']]));
  check('status and notes files are never a clash: three steps that all list them run side by side',
    same(M.parallelGroups([st('a', ['x.ts', '_claude/memory/STATUS.md', 'tracker.json']), st('b', ['y.ts', '_claude/memory/STATUS.md', '_claude/THREADS.md', 'changes/']), st('c', ['z.ts', '_claude/memory/decisions.md', 'sessions/2026/12/s.json', 'tracker.json'])]), [['a', 'b', 'c']]));
  check('a folder that holds a notes file does not meet it; a real file in it still does',
    !M.common(['_claude/'], ['_claude/THREADS.md', '_claude/builds/notes/p-1/s1.md']).size && M.common(['_claude/'], ['_claude/rules/RULES.md']).size === 1);
  check('a step goes after the group of a step it waits for, and only then', same(M.parallelGroups([st('a', ['x.ts']), st('b', ['y.ts'], { after: ['a'] })]), [['a'], ['b']])
    && same(M.parallelGroups([st('a'), st('b', [], { after: ['a'] }), st('c', [], { after: ['b'] }), st('d'), st('e', [], { after: ['a', 'd'] })]), [['a', 'd'], ['b', 'e'], ['c']])
    && same(M.parallelGroups([st('a', [], { after: ['b'] }), st('b', [], { after: ['a'] }), st('c', [], { after: ['c', 'nobody'] })]).flat().sort(), ['a', 'b', 'c']));
  // a waiting step says in one plain line what it waits for: the step whose work it needs, and nothing else
  const wl = (steps: M.Rec[], rounds = false) => Object.fromEntries(M.waitLines(steps, rounds));
  check('a shared file gives no wait line inside one build (a build still in rounds keeps its line)', same(wl([st('a', ['x.ts', 'k.ts']), st('b', ['y.ts']), st('c', ['x.ts', 'k.ts', 'z.ts'])]), {})
    && same(wl([st('a', ['plugins/p/']), st('b', ['plugins/p/index.ts'])]), {})
    && same(wl([st('a', ['x.ts', 'k.ts']), st('b', ['y.ts']), st('c', ['x.ts', 'k.ts', 'z.ts'])], true), { c: 'Waits for step 1: both change k.ts and 1 more' })
    && same(wl([st('a', ['plugins/p/']), st('b', ['plugins/p/index.ts'])], true), { b: 'Waits for step 1: both work in plugins/p/' }), wl([st('a', ['x.ts', 'k.ts']), st('b', ['y.ts']), st('c', ['x.ts', 'k.ts', 'z.ts'])]));
  check('a step that needs another step\'s work says so; a step that lists no files, and the step behind it, say nothing',
    same(wl([st('a', ['x.ts']), st('b', ['y.ts'], { after: ['a'] }), st('c'), st('d', ['z.ts'])]), { b: "Waits for step 1: it needs that step's work" })
    && same(wl([st('a', ['x.ts']), st('b', ['y.ts'], { after: ['a'] }), st('c'), st('d', ['z.ts'])], true),
      { b: "Waits for step 1: it needs that step's work", c: 'Waits for step 2: this step lists no files, so it runs alone', d: 'Waits for step 3: that step lists no files, so it runs alone' }), wl([st('a', ['x.ts']), st('b', ['y.ts'], { after: ['a'] }), st('c'), st('d', ['z.ts'])]));
  check('it names every step it still needs, never one that is done or skipped; steps due now, running or done say nothing',
    same(wl([st('a', ['x.ts'], { status: 'done' }), st('b', ['x.ts'], { status: 'running' }), st('c', ['x.ts'], { after: ['a', 'b'] }), st('d', ['q.ts'], { after: ['a'] }), st('e', [], { status: 'skipped' }), st('f', [], { after: ['e'] })]), { c: "Waits for step 2: it needs that step's work" })
    && same(wl([st('a'), st('b'), st('c'), st('d'), st('e', [], { after: ['a', 'b', 'c', 'd'] }), st('f', [], { after: ['a', 'b'] })]), { e: 'Waits for steps 1, 2, 3 and 1 more: it needs their work', f: 'Waits for steps 1 and 2: it needs their work' })
    && same(wl([st('a', ['x.ts'], { status: 'done' }), st('b', ['x.ts'], { status: 'done' })]), {}) && same(wl([st('a', ['x.ts']), st('b', ['x.ts'])]), {})
    && same(wl([st('a', ['x.ts'], { status: 'done' }), st('b', ['x.ts'], { status: 'running' }), st('c', ['x.ts']), st('d', ['q.ts'])], true), { c: 'Waits for step 2: both change x.ts' }),
    wl([st('a', ['x.ts'], { status: 'done' }), st('b', ['x.ts'], { status: 'running' }), st('c', ['x.ts'], { after: ['a', 'b'] }), st('d', ['q.ts'], { after: ['a'] })]));
  { // fill every free slot: a todo step starts when every step in its `after` list is done or skipped, in the plan's order
    const build = (steps: M.Rec[], extra: M.Rec = {}) => {
      const doc = M.openDoc(M.normalize({ items: [{ id: 'p-n', title: 'No rounds', app: 'devconsole', status: 'building', startedAt: '2026-12-30T10:00:00.000Z', noRounds: true, steps, ...extra }] }), { cap: 2, stepSlots: 6 } as any);
      return { doc, it: M.find(doc, 'p-n') };
    };
    const due = (it: M.Item) => M.dueSteps(it).filter((x) => (x.status || 'todo') === 'todo').map((x) => x.id);
    const waits = (doc: M.Doc, ids: string[]) => M.stepWaits(doc, 'p-n', ids);
    const six = build(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => st(id, [`${id}.ts`])));
    check('6 independent steps all start at once: one group, all 6 due, none waits, and all 6 take a slot',
      same(M.parallelGroups(M.runSteps(six.it)), [['a', 'b', 'c', 'd', 'e', 'f']]) && same(due(six.it), ['a', 'b', 'c', 'd', 'e', 'f']) && waits(six.doc, due(six.it)).length === 0
      && (() => { M.pipelineReport(six.doc, { id: 'p-n', steps: due(six.it).map((id) => ({ id, status: 'running' })) }); return M.stepSlots(six.doc).used === 6; })(), due(six.it));
    const slow = build([st('a', ['a.ts'], { status: 'running' }), st('b', ['b.ts'], { status: 'done' }), st('c', ['c.ts'], { after: ['b'] }), st('d', ['d.ts'], { after: ['a'] }), st('e', ['e.ts'])]);
    check('a slow step does not hold a step that does not need it: only the step that lists it in `after` waits',
      same(due(slow.it), ['c', 'e']) && waits(slow.doc, ['c', 'e']).length === 0 && same(Object.fromEntries(M.waitLines(M.runSteps(slow.it))), { d: "Waits for step 1: it needs that step's work" })
      && same(waits(slow.doc, ['d']).map((w) => [w.step, w.waitingOn.map((x: M.Rec) => [x.step, x.status, x.needs])]), [['d', [['a', 'running', true]]]])
      && M.waitsText(waits(slow.doc, ['d'])[0]!).includes("it needs that step's work"), [due(slow.it), waits(slow.doc, ['c', 'd', 'e'])]);
    check('a step that needs unfinished work is refused a start; the one beside it starts',
      (() => { try { M.pipelineReport(slow.doc, { id: 'p-n', steps: [{ id: 'd', status: 'running' }] }); return false; } catch (e) { return e instanceof M.Refused && e.message.startsWith(M.FILES_TAKEN); } })()
      && (() => { M.pipelineReport(slow.doc, { id: 'p-n', steps: [{ id: 'c', status: 'running' }, { id: 'e', status: 'running' }] }); return M.stepSlots(slow.doc).used === 3; })());
    const one = build([st('a', ['x.ts']), st('b', ['x.ts', 'plugins/p/']), st('c', ['plugins/p/index.ts'], { status: 'running' })]);
    check('two steps on one file both start: both due, neither waits (on each other or on the one running), no wait line',
      same(due(one.it), ['a', 'b']) && waits(one.doc, ['a', 'b']).length === 0 && M.waitLines(M.runSteps(one.it)).size === 0
      && (() => { M.pipelineReport(one.doc, { id: 'p-n', steps: [{ id: 'a', status: 'running' }, { id: 'b', status: 'running' }] }); return M.stepSlots(one.doc).used === 3; })(), waits(one.doc, ['a', 'b']));
    const bare = build([st('a', ['x.ts']), st('b'), st('c', ['y.ts'])]);
    check('a step with no files does not run alone: it is due with the others, and held by nothing', same(due(bare.it), ['a', 'b', 'c']) && waits(bare.doc, ['a', 'b', 'c']).length === 0 && M.waitLines(M.runSteps(bare.it)).size === 0);
    const prove = build([st('a', ['a.ts'], { status: 'done' }), st('b', ['b.ts'], { status: 'running' }), st('c', [], { status: 'skipped' }), st('p', ['a.ts'], { title: 'Prove it', after: ['a', 'b', 'c'] }), st('z', ['z.ts'])]);
    check('a "Prove it" step waits for every step before it; a step after it does not wait for it',
      same(due(prove.it), ['z']) && same(waits(prove.doc, ['p']).map((w) => w.waitingOn.map((x: M.Rec) => x.step)), [['b']]) && same(M.parallelGroups(M.runSteps(prove.it)), [['a', 'b', 'c', 'z'], ['p']])
      && (() => { M.find(prove.doc, 'p-n').steps[1]!.status = 'done'; return same(due(prove.it), ['p', 'z']) && waits(prove.doc, ['p']).length === 0; })(), due(prove.it));
    const bad = build([st('a', ['a.ts'], { status: 'failed' }), st('b', ['b.ts'], { status: 'running' }), st('c', ['c.ts'])]);
    check('a failed step stops new ones from starting while the running ones finish', same(M.dueSteps(bad.it).map((x) => x.id), ['b']));
    const old = build([st('a', ['x.ts'], { status: 'running' }), st('b', ['x.ts']), st('c'), st('d', ['y.ts'])], { noRounds: false });
    check('a build already running without noRounds finishes the old way: rounds, and a shared file holds a step', M.inRounds(old.it) && !M.inRounds(six.it)
      && same(due(old.it), []) && same(waits(old.doc, ['b']).map((w) => w.waitingOn.map((x: M.Rec) => [x.step, x.files])), [[['a', ['x.ts']]]]) && same(M.designView(old.it), null), [due(old.it), waits(old.doc, ['b'])]);
    const two = M.openDoc(M.normalize({ items: [
      { id: 'p-m', title: 'Ahead', app: 'devconsole', status: 'building', startedAt: '2026-12-30T09:00:00.000Z', noRounds: true, steps: [st('m', ['x.ts'], { status: 'running' })] },
      { id: 'p-n', title: 'No rounds', app: 'devconsole', status: 'building', startedAt: '2026-12-30T10:00:00.000Z', noRounds: true, steps: [st('a', ['x.ts']), st('b', ['y.ts'])] },
    ] }), { cap: 2, stepSlots: 6 } as any);
    // the same sample plans host/test_fill_slots.py hands runner.plan_steps: dueSteps gives the same steps to start
    const SAMPLES: [string, M.Rec[], string[]][] = [
      ['six independent', ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => st(id, [`${id}.ts`])), ['a', 'b', 'c', 'd', 'e', 'f']],
      ['a slow step', [st('a', ['a.ts'], { status: 'running' }), st('b', [], { status: 'done' }), st('c', [], { after: ['b'] }), st('d', [], { after: ['a'] }), st('e')], ['c', 'e']],
      ['one file, no files', [st('a', ['x.ts']), st('b', ['x.ts']), st('c')], ['a', 'b', 'c']],
      ['Prove it with no after', [st('a', [], { status: 'done' }), st('b', [], { status: 'running' }), st('c'), st('p', [], { title: 'Prove it on a phone' }), st('z')], ['c', 'z']],
      ['Prove it, all before done', [st('a', [], { status: 'done' }), st('b', [], { status: 'skipped' }), st('p', [], { title: 'Prove it' })], ['p']],
      ['a failed step', [st('a', [], { status: 'failed' }), st('b', [], { status: 'running' }), st('c')], []],
      ['an after naming no step', [st('a', [], { after: ['nobody'] }), st('b', [], { after: ['a'] })], ['a']],
    ];
    for (const [name, steps, want] of SAMPLES) check(`agreement with runner.plan_steps: ${name}`, same(due(build(steps).it), want), due(build(steps).it));
    { // the host reports noRounds: true with the move that starts a build; Build Studio keeps it, so the build runs by the new rule
      const d = M.openDoc(M.normalize({ items: [{ id: 'p-q', title: 'Fresh', app: 'devconsole', status: 'queued', steps: [st('a', ['x.ts']), st('b', ['x.ts'])] }] }), { cap: 2, stepSlots: 6 } as any);
      const it = M.pipelineReport(d, { id: 'p-q', status: 'splitting', noRounds: true });
      const late = build([st('a', ['x.ts'], { status: 'running' }), st('b', ['x.ts'])], { noRounds: false });
      M.pipelineReport(late.doc, { id: 'p-n', noRounds: true });
      check('Build Studio keeps noRounds: true from the move to splitting; a build already building keeps its rounds',
        it.build?.noRounds === true && !M.inRounds(it) && M.inRounds(late.it) && late.it.build?.noRounds !== true, [it.build, late.it.build]);
    }
    check('two different builds still never run on the same files at the same time', same(M.stepWaits(two, 'p-n', ['a', 'b']).map((w) => [w.step, w.waitingOn.map((x: M.Rec) => [x.id, x.step, x.files])]), [['a', [['p-m', 'm', ['x.ts']]]]]), M.stepWaits(two, 'p-n', ['a', 'b']));
  }
  // two steps that change the same file anyway: the clash is a line of the build's history, and what a step changed
  // beyond its forecast is kept for the next split of a similar step (forecast.ts)
  {
    const doc = M.normalize({ items: [
      { id: 'p-one', title: 'One', app: 'devconsole', status: 'building', steps: [{ id: 'a', title: 'Add the export button to the grid', files: ['grid.ts'], filesFrom: 'splitter', status: 'running' }, { id: 'b', title: 'Sort the grid', files: ['sort.ts'], filesFrom: 'splitter', status: 'running' }] },
      { id: 'p-two', title: 'Two', app: 'devconsole', status: 'queued', steps: [{ id: 'c', title: 'Add an export button to the list grid' }, { id: 'd', title: 'Write the help page' }, { id: 'e', title: 'Add the export button to the grid', files: ['only.ts'], filesFrom: 'plan' }] },
      { id: 'p-three', title: 'Three', app: 'expenses', status: 'queued', steps: [{ id: 'f', title: 'Add the export button to the grid' }] },
    ] });
    const it = M.pipelineReport(doc, { id: 'p-one', note: 'x', clash: { step: 'a', state: 'again', again: 1, kind: 'conflict', files: ['shared.ts'], with: ['b'], kept: 'abc', costS: 720, text: 'Clash: in plain words' } });
    const h = it.history[it.history.length - 1];
    check('a clash is a line of the build\'s history: what clashed, which step is kept, which runs again, the cost in time',
      h.from === 'building' && h.to === 'building' && h.why === 'Clash in shared.ts: step 1 runs again on top of step 2, which finished first and is kept. Cost: 12 min to do again (re-run 1, not a try).', h);
    check('the clash is kept on the build with its own words', it.build.clashes.length === 1 && it.build.clashes[0].text === 'Clash: in plain words' && it.build.clashes[0].costS === 720 && same(it.build.clashes[0].with, ['b']), it.build.clashes);
    M.pipelineReport(doc, { id: 'p-one', clash: { step: 'a', state: 'in', again: 1, tookS: 540 } });
    check('and so is the step that ran again being in, with what the re-run took', it.history[it.history.length - 1].why === 'Clash settled: step 1 ran again and is in. The re-run took 9 min (1 after a clash, not counted as a try).', it.history[it.history.length - 1]);
    const n = it.history.length;
    M.pipelineReport(doc, { id: 'p-one', clash: { step: 'nobody', state: 'again' } });
    M.pipelineReport(doc, { id: 'p-one', clash: { step: 'a', state: 'whatever' } });
    check('a clash that names no step of the build, or no known state, is not logged', it.history.length === n && it.build.clashes.length === 2);
    M.pipelineReport(doc, { id: 'p-one', steps: [{ id: 'a', status: 'done', files: ['grid.ts', 'shared.ts'], beyond: ['shared.ts'] }] });
    check('what a step changed beyond its forecast is kept on the step', same(it.steps[0].beyond, ['shared.ts']));
    check('nothing is known before anything was kept', same(FC.learned(doc, doc.items[1]!), {}) && FC.misses(doc).length === 0);
    FC.addMiss(doc, { title: it.steps[0].title, app: it.app, listed: ['grid.ts'], beyond: ['shared.ts'], build: it.id, step: 'a' });
    const got = FC.learned(doc, doc.items[1]!);
    check('the next split of a similar step knows better: a step with a like name gets the files that one changed beyond its forecast',
      same(Object.keys(got), ['c']) && same(got.c!.files, ['shared.ts']) && got.c!.like[0]!.title === 'Add the export button to the grid', got);
    check('a step that is not alike gets nothing, and a step whose files a person named is a fence, never a forecast', !got.d && !got.e);
    check('another app\'s steps are not alike, and a build never learns from itself', same(FC.learned(doc, doc.items[2]!), {}) && same(FC.learned(doc, doc.items[0]!), {}));
    FC.addMiss(doc, { title: it.steps[0].title, app: it.app, listed: ['grid.ts'], beyond: ['shared.ts', 'more.ts'], build: it.id, step: 'a' });
    check('the same step told again replaces its entry; nothing beyond the forecast keeps nothing',
      FC.misses(doc).length === 1 && same(FC.misses(doc)[0]!.beyond, ['shared.ts', 'more.ts']) && FC.addMiss(doc, { title: 'x', beyond: [], build: 'p', step: 's' }) === null);
    check('how alike two step names are', FC.alike('Add the export button to the grid', 'Add an export button to the list grid') >= FC.LIKE_MIN && FC.alike('Write the help page', 'Add the export button') === 0 && FC.alike('', 'x') === 0);
  }
  let clashes = 0;
  let seed = 7;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let n = 0; n < 500; n++) {
    const steps = Array.from({ length: 1 + rnd(8) }, (_, i) => st(`s${i}`, Array.from({ length: rnd(4) }, () => `f${rnd(6)}.ts`), { after: Array.from({ length: rnd(3) }, () => `s${rnd(8)}`).filter((a) => Number(a.slice(1)) < i) }));
    const byId = new Map(steps.map((x) => [x.id, x]));
    const groups = M.parallelGroups(steps);
    const where = new Map(groups.flatMap((g, k) => g.map((id) => [id, k] as [string, number])));
    if (groups.flat().length !== steps.length || new Set(groups.flat()).size !== steps.length) clashes++;
    for (const x of steps) {
      // a step sits right after the deepest step it waits for, and in the first group when it waits for none: files play no part
      if (where.get(x.id) !== Math.max(-1, ...x.after.map((a: string) => where.get(a)!)) + 1) clashes++;
    }
    for (const g of groups) if (g.join() !== [...g].sort((a, b) => steps.indexOf(byId.get(a)!) - steps.indexOf(byId.get(b)!)).join()) clashes++;
    // the old rounds, for a build still in rounds: no group holds two steps that share a file, or a step with no files beside another
    for (const g of M.parallelGroups(steps.map((x) => ({ ...x, after: [] })), true)) {
      for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) if (M.common(byId.get(g[i]!)!.files, byId.get(g[j]!)!.files).size || !byId.get(g[i]!)!.files.length) clashes++;
    }
  }
  check('500 random plans: a step sits right after the steps it waits for and nowhere else, order is kept, and the old rounds still keep shared files apart', clashes === 0, String(clashes));
  check('a fix retests only the steps whose files it touches (and one that lists none)', same(M.retestSteps([st('a', ['x.ts']), st('b', ['y.ts']), st('c')], ['x.ts']).map((x) => x.id), ['a', 'c']));
  check('a type is read from the title', M.inferType('Fix the crash') === 'fix' && M.inferType('Add a queue limit') === 'feature' && M.inferType('New app: Media Drop') === 'new-app' && M.inferType('Tidy') === '');
  check('an app is read from the files, then the title', M.appOfPath('apps/devconsole/plugins/build-studio/index.ts') === 'build-studio' && M.appOfPath('apps/devconsole/server/host.ts') === 'devconsole'
    && M.appOfPath('framework/core/x.ts') === 'framework' && M.inferApp({ title: 'New app: Media Drop', steps: [] }) === 'media-drop' && M.inferApp({ title: 'Something', steps: [{ files: ['framework/a.ts', 'framework/b.ts', 'deploy/x.sh'] }] }) === 'framework');
  check('the splitter picks Fable when a step might need it, Opus when it clearly does not, Fable when unsure', M.adviseModel({ title: 'Change the schema' }).model === 'fable'
    && M.adviseModel({ title: 'Rename the label' }).model === 'opus' && M.adviseModel({ title: 'Do the thing' }).model === 'fable');
  { // the splitter's own pick runs; a pick by hand wins; the word lists are only the fallback (Dec 29 2026)
    const mk = (extra: any = {}) => M.normStep({ id: 's1', title: 'Change the schema', text: '', ...extra });
    const picked = mk({ splitModel: 'Opus', splitModelWhy: 'one field\n renamed' });
    const sm = (it: any, st: any) => { const m = M.stepModel(it, st); return [m.model, m.source, m.why].join(' | '); };
    check('a step keeps the splitter\'s pick and its one line why; anything but Fable or Opus is no pick', picked.splitModel === 'opus' && picked.splitModelWhy === 'one field renamed'
      && mk({ splitModel: 'sonnet', splitModelWhy: 'x' }).splitModel === '' && mk({ splitModel: 'haiku' }).splitModelWhy === '' && mk().splitModel === '', picked);
    check('the splitter\'s pick is what runs, over the word lists', sm({}, picked) === 'opus | splitter | one field renamed' && M.stepModel({}, picked).suggestedBy === 'splitter', sm({}, picked));
    check('the word lists decide only when the splitter gave no pick', M.stepModel({}, mk()).source === 'auto' && M.stepModel({}, mk()).model === 'fable' && M.stepModel({}, mk()).suggestedBy === 'words', sm({}, mk()));
    check('a model set by hand always wins: on the step, else on the build', sm({ model: 'opus' }, { ...picked, splitModel: 'fable', model: 'fable' }).startsWith('fable | step |')
      && sm({ model: 'fable' }, picked).startsWith('fable | build |') && M.stepModel({ model: 'fable' }, picked).suggested === 'opus', sm({ model: 'fable' }, picked));
    const it: any = { id: 'p-x', title: 'X', model: '', steps: [picked, mk({ id: 's2' }), mk({ id: 's3', model: 'opus', splitModel: 'fable', splitModelWhy: 'a contract' }), mk({ id: 's4', model: 'opus' })] };
    const ml = M.modelLines(it);
    check('the split log says who picked each step\'s model: the splitter, the word lists (the fallback) or by hand', ml[0] === 'step 1 model: Opus 5.5 (the splitter picked: one field renamed)'
      && ml[1]!.startsWith('step 2 model: Fable 5.2 (the word lists picked, the splitter could not answer: "schema" might need')
      && ml[2] === 'step 3 model: Opus 5.5 (by hand: set by hand for this step; the splitter\'s pick was Fable 5.2: a contract)'
      && ml[3]!.startsWith('step 4 model: Opus 5.5 (by hand: set by hand for this step; the word lists\' pick was Fable 5.2: '), ml);
    const fp = forPipeline(it, []).steps as any[];
    check('the pipeline is handed who picked', same(fp.map((x) => [x.model, x.modelFrom, x.modelPick]), [['opus', 'splitter', ''], ['fable', 'auto', ''], ['opus', 'step', 'opus'], ['opus', 'step', 'opus']]) && fp[0].modelWhy === 'one field renamed', fp.map((x) => [x.model, x.modelFrom]));
    check('who picked, in words, for the step rows', M.pickedBy('splitter') === 'the splitter picked' && M.pickedBy('auto') === 'the word lists picked' && M.pickedBy('step') === 'set by hand for the step' && M.pickedBy('build') === 'set by hand for the build');
  }
  check('only Fable and Opus can be picked', same(M.MODELS, ['', 'fable', 'opus']) && same(Object.keys(MODEL_POLICY.labels).sort(), ['fable', 'opus']));
  const brief = stepBrief('Rules every build follows:\n1. One', { title: 'T', text: 'Do it', files: ['a.ts'], checks: ['It is fast'] });
  check('a brief is the rules, the step, its files, then Done means with the step\'s own checks first', brief.startsWith('Rules every build follows:') && brief.includes('Step: T\n\nDo it') && brief.includes('Files this step may touch:\n- a.ts')
    && brief.includes('Done means:\n1. It is fast\n2. Only the files this step lists changed'), brief);
  // a step tests only what it touched (Brett, Jan 1 2027): the brief names `tests --step`, never CI's whole set
  const OLD_TEST_LINE = 'The plugin or app tests that cover those files pass (`node framework/cli/ci-scope.mjs tests --run` runs exactly what CI runs for this change; never a whole-repo sweep), and nothing that passed before fails now.';
  check('the brief a step is sent tells it to run only the tests of the files it touched (ci-scope tests --step), in the foreground, once, never the whole set or what CI runs',
    brief.includes('3. Only the tests of the files this step touched pass: run `node framework/cli/ci-scope.mjs tests --step --run <the files this step touched>` and nothing more, in the foreground, once')
    && brief.includes('Never the whole set, never what CI runs, never against a second copy of main: the whole set runs once, on the PR, when every step is in.'), brief);
  check('and no longer the old line: no `ci-scope.mjs tests --run`, no "exactly what CI runs"',
    !brief.includes(OLD_TEST_LINE) && !brief.includes('ci-scope.mjs tests --run') && !brief.includes('exactly what CI runs') && CONTRACT.stepBrief.doneMeans.every((c) => !c.includes('ci-scope.mjs tests --run')), brief);

  // sub-steps under a step (Dec 30 2026): part of the brief, and of the plan as text; a step with none is as it was
  {
    const subs = [{ id: 'ss-1', title: 'Sub one', text: 'First line.\nIt must never be dropped.' }, { id: 'ss-2', title: 'Sub two', text: '' }, { id: 'ss-3', title: 'Sub three', text: 'Brett: "keep every one"' }];
    const plain = { id: 'q1', title: 'Plain step', text: 'Just this.', files: ['apps/x/a.ts'] };
    const withSubs = { id: 'q2', title: 'Step with sub-steps', text: 'The step\'s own text.', subSteps: subs };
    const bare = { id: 'q3', title: 'No text of its own', subSteps: [{ id: 'ss-4', title: 'Only child', text: 'Its text.' }] };
    const doc0 = M.openDoc(M.normalize({ items: [{ id: 'p-sub', title: 'Sub plan', notes: 'The notes.', status: 'queued', queueRank: 1, steps: [plain, withSubs, bare] }, { id: 'p-none', title: 'No subs', notes: ' Notes. ', status: 'queued', queueRank: 2, steps: [plain, { id: 'q9', title: 'Second', text: 'Line one\nLine two' }] }] }), { cap: 2, stepSlots: 6 } as any);
    const it = M.find(doc0, 'p-sub');
    const kept = JSON.stringify(it);
    const rules = [{ id: 'r', title: 'R', text: 'T' }];
    const out = forPipeline(it, rules);
    const [o1, o2, o3] = out.steps as any[];
    const head = CONTRACT.subSteps.brief.head;
    check('a step is numbered from its place, its sub-steps from it (2.1, 2.2), and its row can count them',
      same(M.numberedSubSteps(it.steps[1], 2).map((x) => [x.n, x.subStep.id]), [['2.1', 'ss-1'], ['2.2', 'ss-2'], ['2.3', 'ss-3']]) && M.subStepNumber(3, 0) === '3.1' && M.subStepNumber(3, 1) === '3.2'
      && M.subStepCount(it.steps[1]) === 3 && M.subStepCount(it.steps[0]) === 0 && M.subStepCount(null) === 0 && same(M.subStepsOf(it.steps[0]), []));
    const wanted = `The step's own text.\n\n${head}\n\n2.1 Sub one\nFirst line.\nIt must never be dropped.\n\n2.2 Sub two\n\n2.3 Sub three\nBrett: "keep every one"`;
    check('what the pipeline is sent has every sub-step along with its step: its number, title and full text, in the step\'s text, none dropped', o2.text === wanted && o3.text === `${head}\n\n3.1 Only child\nIts text.`, o2.text);
    check('and in the step\'s brief, between the step and Done means', o2.brief.includes(`Step: Step with sub-steps\n\n${wanted}\n\nDone means:`) && subs.every((u, i) => o2.brief.includes(`2.${i + 1} ${u.title}`) && o2.brief.includes(u.text)), o2.brief);
    check('the sub-steps go along in parts too, as they are kept', same(o2.subSteps.map((u: any) => [u.id, u.title, u.text]), subs.map((u) => [u.id, u.title, u.text])) && o3.subSteps.length === 1);
    check('handing a build over changes nothing of it: the step keeps its own text', JSON.stringify(it) === kept && it.steps[1].text === 'The step\'s own text.');
    const none = M.find(doc0, 'p-none');
    const sent = forPipeline(none, rules);
    const briefWas = (st: any) => `Rules every build follows (only rules that are on):\n1. R: T\n\nStep: ${st.title}\n\n${st.text}\n\n${(st.files ?? []).length ? `Files this step may touch:\n${st.files.map((f: string) => `- ${f}`).join('\n')}\n\n` : ''}Done means:\n${CONTRACT.stepBrief.doneMeans.map((c, i) => `${i + 1}. ${c}`).join('\n')}`;
    check('a step with no sub-steps is sent exactly as before: the same text, the same brief, no sub-step field',
      sent.steps.every((x: any, i: number) => x.text === none.steps[i].text && !('subSteps' in x) && x.brief === briefWas(none.steps[i]) && !x.brief.includes('Sub-steps')) && o1.text === 'Just this.' && !('subSteps' in o1) && o1.brief === briefWas(plain), sent.steps[0].brief);
    check('a brief made by itself reads the text it is given: with none, nothing about sub-steps', !stepBrief('', { title: 'T', text: 'Do it' }).includes('Sub-steps') && M.stepTextWithSubSteps({ text: 'Do it' }, 4) === 'Do it' && M.stepTextWithSubSteps({}, 4) === '' && withSubSteps(plain, 1) === plain);
    // once the splitter has made build steps, the plan's own steps go along as planSteps: they still hold every sub-step
    M.pipelineReport(doc0, { id: 'p-sub', status: 'splitting', design: { slots: 6, steps: [{ id: 's1', title: 'All of it', text: 'everything', files: ['apps/x/a.ts'], after: [], minutes: 10, covers: ['q1', 'q2', 'q3'] }] } });
    const made = forPipeline(it, rules);
    check('with build steps made, the plan\'s own steps still go along with every sub-step in their text',
      same(made.planSteps.map((x: any) => x.id), ['q1', 'q2', 'q3']) && made.planSteps[1].text === wanted && made.planSteps[2].text.includes('3.1 Only child\nIts text.') && made.planSteps[0].text === 'Just this.' && made.steps.length === 1 && !('subSteps' in made.steps[0]), made.planSteps[1]);
    check('the word lists read a step\'s sub-steps too: a sub-step that needs Fable makes its step need it',
      M.adviseModel({ title: 'Rename the label', text: '' }).model === 'opus' && M.adviseModel({ title: 'Rename the label', text: '', subSteps: [{ id: 'x', title: 'Change the schema', text: '' }] }).model === 'fable');

    const words = M.planAsText(it);
    check('copying a plan as text includes the sub-steps under their step, numbered from it',
      words === ['# Sub plan', 'The notes.', '1. Plain step\n   Just this.\n   Files: apps/x/a.ts',
        '2. Step with sub-steps\n   The step\'s own text.\n   2.1 Sub one\n       First line.\n       It must never be dropped.\n   2.2 Sub two\n   2.3 Sub three\n       Brett: "keep every one"',
        '3. No text of its own\n   3.1 Only child\n       Its text.'].join('\n\n'), words);
    check('a plan with no sub-steps copies as the same text as before (the screen\'s own words, to the letter)', M.planAsText(none) === planText(none) && M.planAsText(none) === '# No subs\n\nNotes.\n\n1. Plain step\n   Just this.\n   Files: apps/x/a.ts\n\n2. Second\n   Line one\n   Line two'
      && M.planAsText({ title: 'Empty' }) === planText({ title: 'Empty' }), M.planAsText(none));
  }
  const doc = fs.readFileSync(path.join(here, 'PIPELINE.md'), 'utf8');
  const table: Record<string, string[]> = {};
  for (const m of doc.matchAll(/^\| ([a-z-]+) \| ([a-z-]+(?:, [a-z-]+)*) \|$/gm)) if (M.STATUSES.includes(m[1]!)) table[m[1]!] = m[2]!.split(', ');
  check('PIPELINE.md and the contract name the same pipeline moves', same(table, CONTRACT.pipeline), table);

  // the build steps the splitter made are kept beside the plan's own steps, and they are what runs (Dec 29 2026)
  {
    const planSteps = [
      { id: 'q1', title: 'Make the grid', text: 'Brett: "keep it fast"', files: ['apps/x/'], model: 'fable' },
      { id: 'q2', title: 'Make the help page', text: 'the help' },
    ];
    const mk = () => M.openDoc(M.normalize({ items: [{ id: 'p-d', title: 'Designed', app: 'devconsole', status: 'queued', queueRank: 1, steps: planSteps }] }), { cap: 2, stepSlots: 6 } as any);
    const design = (extra: M.Rec = {}) => ({ slots: 6, steps: [
      { id: 's1', title: 'Grid model', text: 'the model', files: ['apps/x/model.ts'], after: [], minutes: 20, covers: ['q1'], modelPick: 'fable' },
      { id: 's2', title: 'Grid screen', text: 'the screen', files: ['apps/x/screen.ts'], after: ['s1'], why: 'it reads the model', minutes: 25, covers: ['q1'], splitModel: 'opus', splitModelWhy: 'screen work' },
      { id: 's3', title: 'Help page', text: 'the help', files: ['apps/x/help.md'], after: [], minutes: 10, covers: ['q2'], splitModel: 'opus', splitModelWhy: 'words only' },
    ], ...extra });
    const doc = mk();
    const before = JSON.stringify(M.find(doc, 'p-d').steps);
    const it = M.pipelineReport(doc, { id: 'p-d', status: 'splitting', design: design() });
    const bs: M.Step[] = it.buildSteps;
    check('a design is kept beside the plan: the plan\'s own steps stay as they were written, the build steps are stored with ids of their own',
      JSON.stringify(it.steps) === before && bs.length === 3 && bs.every((x) => /^s-[0-9a-f]{8}$/.test(x.id) && !['q1', 'q2'].includes(x.id)) && same(bs.map((x) => x.ref), ['s1', 's2', 's3']) && M.designed(it), bs);
    check('every build step is linked to the planning steps it covers, waits on the build step it was told to (by its new id), and keeps its minutes and why',
      same(bs.map((x) => x.covers), [['q1'], ['q1'], ['q2']]) && same(bs[1]!.after, [bs[0]!.id]) && bs[1]!.waitWhy === 'it reads the model' && bs[1]!.minutes === 25 && bs.every((x) => x.filesFrom === 'splitter' && x.status === 'todo'), bs);
    check('a model set by hand on a planning step stays by hand on the build step that does its work; the splitter\'s pick runs on the others',
      same(bs.map((x) => { const m = M.stepModel(it, x); return [m.model, m.source]; }), [['fable', 'step'], ['opus', 'splitter'], ['opus', 'splitter']]));
    const dv = M.designView(it)!;
    check('the build\'s row says how many steps the splitter made from how many and how many start at once',
      dv.made === 3 && dv.from === 2 && dv.atOnce === 2 && dv.slots === 6 && dv.groups === 2 && M.designSaid(it) === '3 build steps from 2, 2 start at once'
      && same(dv.covers.map((c: any) => [c.n, c.by, c.status]), [[1, [1, 2], 'todo'], [2, [3], 'todo']]), dv);
    check('the groups, the files a build holds and the steps due are the build steps\'', same(M.parallelGroups(M.runSteps(it)), [[bs[0]!.id, bs[2]!.id], [bs[1]!.id]])
      && same([...M.filesOf(it)].sort(), ['apps/x/help.md', 'apps/x/model.ts', 'apps/x/screen.ts']) && same(M.dueSteps(it).map((x) => x.id), [bs[0]!.id, bs[2]!.id]));
    const out = forPipeline(it, [{ id: 'r', title: 'R', text: 'T' }]);
    check('the pipeline is handed the build steps as the steps (each with its model and brief), and the plan\'s own beside them',
      same(out.steps.map((x: any) => x.id), bs.map((x) => x.id)) && out.steps.every((x: any) => x.brief.includes(`Step: ${x.title}`) && x.brief.includes('Where the splitter expects this step to work'))
      && same(out.steps.map((x: any) => [x.model, x.modelFrom]), [['fable', 'step'], ['opus', 'splitter'], ['opus', 'splitter']]) && same(out.planSteps.map((x: any) => x.id), ['q1', 'q2']) && !('buildSteps' in out) && !('brief' in bs[0]!), out.steps[0]);
    M.pipelineReport(doc, { id: 'p-d', status: 'building', split: { how: 'design', lines: ['design: Fable made 3 build steps'] } });
    M.pipelineReport(doc, { id: 'p-d', steps: [{ id: bs[0]!.id, status: 'running' }, { id: bs[2]!.id, status: 'running' }] });
    check('a step run is a build step\'s: it takes the slots, and the plan\'s steps are never run or reported on',
      same(M.stepRuns(doc).map((r) => [r.step, r.n]), [[bs[0]!.id, 1], [bs[2]!.id, 3]]) && M.stepSlots(doc).used === 2 && JSON.stringify(it.steps) === before
      && (() => { try { M.pipelineReport(doc, { id: 'p-d', steps: [{ id: 'q1', status: 'running' }] }); return false; } catch (e) { return e instanceof M.Refused; } })(), M.stepRuns(doc));
    bs[0]!.runAt = '2026-01-01T00:00:00.000Z'; // long past the step time cap
    M.stepKill(doc, 'p-d', '3', { by: 'Brett' });
    check('kill and keep going work on the build steps', same(M.kills(doc).map((k) => [k.step, k.n]), [[bs[2]!.id, 3]]) && !!bs[2]!.kill && M.stepKeep(doc, 'p-d', bs[0]!.id, { by: 'Brett' }).id === 'p-d');
    M.pipelineReport(doc, { id: 'p-d', steps: [{ id: bs[0]!.id, status: 'done', result: 'ok' }, { id: bs[2]!.id, status: 'failed' }] });
    check('a planning step\'s state is read from the build steps that do its work', same(M.designView(it)!.covers.map((c: any) => [c.status, c.done]), [['running', 1], ['failed', 0]]) && it.steps.every((x: any) => x.status === 'todo'));
    M.pipelineReport(doc, { id: 'p-d', status: 'fix-pr', fixPr: { number: 9, url: 'u', touches: ['apps/x/screen.ts'] } });
    check('a fix retests the build steps it touches', same(it.build.fixPrs[0].retest, [bs[1]!.id]), it.build.fixPrs);
    check('the split log\'s model lines are the build steps\'', it.build.split.lines.filter((ln: string) => /^step \d+ model: /.test(ln)).length === 3 && same(it.build.split.models.map((m: any) => m.step), bs.map((x) => x.id)), it.build.split);
    const kept = M.normalize(JSON.parse(JSON.stringify(M.closeDoc(doc))));
    check('read again from its rows, the build steps and the plan are both still there', same(M.find(kept, 'p-d').buildSteps.map((x: any) => [x.id, x.covers, x.status]), bs.map((x) => [x.id, x.covers, x.status])) && JSON.stringify(M.find(kept, 'p-d').steps) === before);
    // a recall of the running build: the pipeline reports it stopped, and the plan is back as it was
    M.recall(doc, 'p-d', 'planned', { by: 'Brett' });
    check('while it is being stopped the build steps still hold their slots', M.designed(it) && it.status === 'fix-pr' && !!it.stop);
    M.pipelineReport(doc, { id: 'p-d', status: 'planned', stopped: { stoppedRuns: [], closed: [], removed: [] } });
    check('a recall puts the plan back as it was written, with no build steps left over', it.status === 'planned' && !('buildSteps' in it) && !it.build.design && JSON.stringify(it.steps) === before && M.designView(it) === null && M.designSaid(it) === ''
      && !('buildSteps' in M.find(M.normalize(JSON.parse(JSON.stringify(M.closeDoc(doc)))), 'p-d')), it);

    // what is not taken: nothing in the plan may be dropped, and nothing changes on a refusal
    const no = (design_: unknown, prep: (d: M.Doc) => void = () => undefined, status = 'splitting'): string => {
      const d = mk();
      prep(d);
      const was = JSON.stringify(M.find(d, 'p-d'));
      try { M.pipelineReport(d, { id: 'p-d', ...(status ? { status } : {}), design: design_ }); return 'taken'; } catch (e) { return e instanceof M.Refused && !M.designed(M.find(d, 'p-d')) && JSON.stringify(M.find(d, 'p-d').steps) === JSON.parse(JSON.stringify(was)).steps ? String(e.message) : `not refused cleanly: ${e}`; }
    };
    const d0 = design();
    check('a design that covers no build step for a planning step is refused: nothing in the plan may be dropped', /step 2 \(Make the help page\) of the plan is covered by no build step/.test(no({ steps: d0.steps.slice(0, 2) })), no({ steps: d0.steps.slice(0, 2) }));
    check('a build step that covers a step of another plan, or none, is refused', /not a step of this plan/.test(no({ steps: [{ ...d0.steps[0], covers: ['q1', 'zz'] }, d0.steps[2]] })) && /does not say which/.test(no({ steps: [{ ...d0.steps[0], covers: [] }, d0.steps[2]] })));
    check('a build step that waits on a later one, has no title, or shares an id is refused', /not a build step before it/.test(no({ steps: [{ ...d0.steps[0], after: ['s3'] }, d0.steps[1], d0.steps[2]] }))
      && /has no title/.test(no({ steps: [{ ...d0.steps[0], title: ' ' }, d0.steps[2]] })) && /same id/.test(no({ steps: [d0.steps[0], { ...d0.steps[2], id: 's1' }] })) && /lists no steps/.test(no({ steps: [] })));
    check('build steps are taken only while the build is splitting and before any step has started', /while the build is splitting/.test(no(d0, undefined, 'building'))
      && /already started/.test(no(d0, (d) => { M.pipelineReport(d, { id: 'p-d', status: 'splitting' }); M.pipelineReport(d, { id: 'p-d', steps: [{ id: 'q2', status: 'running' }] }); }, '')), no(d0, undefined, 'building'));
    check('every refusal says the build steps were not taken (the pipeline then builds the plan\'s own steps, and says so loudly)', [no({ steps: [] }), no(d0, undefined, 'building'), no('x')].every((m) => m.includes('were not taken')));
    // a second design while nothing has started replaces the first (a split cut off half way and asked again)
    const d2 = mk();
    M.pipelineReport(d2, { id: 'p-d', status: 'splitting', design: design() });
    const again = M.pipelineReport(d2, { id: 'p-d', design: { steps: [{ id: 'x1', title: 'All of it', text: 't', covers: ['q1', 'q2'] }] } });
    check('a design reported again before anything started replaces the one before', again.buildSteps.length === 1 && again.build.design.steps === 1 && M.designSaid(again) === '1 build step from 2, 1 starts at once');
    // a build that fails keeps its build steps to show what failed; its plan is what is edited, and a recall clears them
    M.pipelineReport(d2, { id: 'p-d', status: 'failed', note: 'gave up' });
    const [, edited] = M.editStep(d2, 'p-d', '1', { title: 'Make the grid again' });
    check('a failed build still shows its build steps, and what is edited is the plan', M.designed(again) && edited.id === 'q1' && again.steps[0].title === 'Make the grid again' && again.buildSteps[0].title === 'All of it'
      && same(M.modelsView(again).steps.map((x: any) => x.id), ['q1', 'q2']));
    M.recall(d2, 'p-d', 'planned', { by: 'Brett' });
    const copy = M.duplicatePlan(d2, 'p-d');
    check('re-planning a failed build leaves no build steps, and a copy is the plan only', !('buildSteps' in again) && !again.build.design && !('buildSteps' in copy) && copy.steps.length === 2);
    // a build that was running before build steps were kept (or one the splitter fell back on) finishes the old way
    const old = M.openDoc(M.normalize({ items: [{ id: 'p-old', title: 'Old', status: 'building', steps: [{ id: 'oa', title: 'A', files: ['a.ts'], status: 'running' }, { id: 'ob', title: 'B', files: ['b.ts'] }] }] }), { cap: 2, stepSlots: 6 } as any);
    const oi = M.pipelineReport(old, { id: 'p-old', steps: [{ id: 'oa', status: 'done', result: 'ok' }, { id: 'ob', status: 'running' }] });
    check('a build with no build steps runs its plan\'s own steps, as before', !M.designed(oi) && M.designView(oi) === null && M.runSteps(oi) === oi.steps && same(oi.steps.map((x: any) => x.status), ['done', 'running']) && same(M.stepRuns(old).map((r) => r.step), ['ob'])
      && same(forPipeline(oi).steps.map((x: any) => x.id), ['oa', 'ob']) && !('planSteps' in forPipeline(oi)));
    M.recall(old, 'p-old', 'planned', { by: 'Brett' });
    M.pipelineReport(old, { id: 'p-old', status: 'planned', stopped: {} });
    check('and its recall puts its steps back to do, as before', oi.status === 'planned' && same(oi.steps.map((x: any) => [x.status, x.result]), [['todo', ''], ['todo', '']]));
    check('a plan that has not started never holds build steps', !('buildSteps' in M.normItem({ id: 'p-x', title: 'X', status: 'planned', steps: [{ id: 'a', title: 'A' }], buildSteps: [{ id: 'b', title: 'B', covers: ['a'] }] })));
  }

  /* ---------------------------------------------------------------- the Dev Console ships it */

  const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../framework/core/data-store.${'mjs'}`);
  const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const asked = new Set<string>();
  const store = (owner: string): PluginStore => { asked.add(owner); return ownerStore(data, owner); };
  const keysOf = async (owner: string): Promise<string[]> => (await ownerStore(data, owner).list()).items.map((i: { path: string }) => i.path);

  const folders = readPluginFolders(path.resolve(here, '..'));
  const kept = checkPlugins(folders);
  check('every Dev Console plugin folder keeps the contract', kept.ok, kept.problems.join('\n     '));
  check('the Dev Console app names Build Studio', appManifest.plugins.includes(ID));
  const shell = createAmberxShell({ store });
  const loader = createPluginLoader({ shell, source: pluginSource(folders), store });
  const apps = createAppRegistry({ shell, catalog: [appManifest], loader, store });
  const restored = await apps.restore();
  const app = apps.apps().find((a) => a.id === 'devconsole');
  check('it loads with the Dev Console app', restored.ok && !!app && app.loaded.includes(ID) && app.missing.length === 0, app);
  check('the app nav lists Build Studio', JSON.stringify(apps.nav('devconsole')).includes(`${ID}.open`));
  const menu: any = apps.menu('devconsole');
  const menuIds = (menu.menus ?? []).map((m: any) => m.label);
  check('the app menu groups its commands into submenus', ['Plans', 'Queue', 'Orchestrator', 'Archive', 'Apps', 'Pipeline', 'Testing'].every((g) => menuIds.includes(g)), menuIds);
  check('a command that needs words is left to voice, not put in a menu as a dead item', !JSON.stringify(menu).includes(`${ID}.plan.remove`) && JSON.stringify(menu).includes(`${ID}.orchestrator`));

  const run = (command: string, args: Record<string, unknown> = {}) => shell.run(`${ID}.${command}`, args) as Promise<any>;
  const say = (text: string) => shell.voice(text) as Promise<any>;
  const heard: Array<[string, any]> = [];
  for (const e of manifest.events) shell.on(`${ID}.${e.id}`, (d) => heard.push([e.id, d]));

  /* ---------------------------------------------------------------- the driver (its own test: driver.test.ts) */

  const early = await run('plan.add', { title: 'Too early' });
  check('it starts with its driver off: nothing is changed here while the old Build Studio drives', early.ok === false && early.code === 'invalid' && /old Build Studio is driving/.test(early.message), early);
  const driven = await run('driver.take', { snapshot: { state: { items: [], pipeline: { id: 'none', state: 'off' } } }, confirm: true, by: 'test' });
  check('with the old pipeline off, the driver is switched over; the rest of this test is what it does then', driven.ok && driven.switched === true && driven.driver.on === true, driven);

  /* ---------------------------------------------------------------- plans and steps */

  const empty = await say('build studio');
  check('with nothing in it, it says so and what to do next', empty.ok && empty.command === `${ID}.open` && /no plans yet/.test(empty.said) && /new plan/.test(empty.said), empty);
  const made = await say('new plan fix the crash in the queue');
  check('by voice: a new plan is planned, titled with a capital, typed from its title', made.ok && made.plan.status === 'planned' && made.plan.title === 'Fix the crash in the queue' && made.plan.type === 'fix', made);
  const port = await run('plan.add', { title: 'Port Build Studio', notes: 'apps/devconsole/plugins/build-studio/index.ts', steps: ['Copy the model', { title: 'Write the commands', files: ['apps/devconsole/plugins/build-studio/index.ts'] }], priority: 'P1' });
  check('a plan made with steps gets its app from the files it names', port.ok && port.plan.steps.length === 2 && port.plan.app === 'build-studio' && port.plan.priority === 'P1' && port.plan.type === 'feature', port);
  check('a plan with no title, a wrong type or a Sonnet model is refused', (await run('plan.add', {})).code === 'invalid' && (await run('plan.add', { title: 'x', type: 'chore' })).code === 'invalid' && (await run('plan.add', { title: 'x', model: 'sonnet' })).code === 'invalid');
  const step = await say('add step write the failing test to fix the crash');
  check('by voice: "add step <title> to <plan>"', step.ok && step.step.n === 1 && step.step.title === 'Write the failing test' && step.plan.id === made.plan.id, step);
  await run('step.add', { id: made.plan.id, title: 'Rename the label', files: ['a.ts'] });
  await run('step.add', { id: made.plan.id, title: 'Ship it', before: '1' });
  const shown = await say('show plan fix the crash');
  check('a step can go before another; the plan shows them in order with the model each runs on', same(shown.plan.steps.map((x: any) => x.title), ['Ship it', 'Write the failing test', 'Rename the label'])
    && shown.plan.steps.every((x: any) => ['fable', 'opus'].includes(x.runsOn.model)) && shown.plan.steps[2].runsOn.model === 'opus', shown.plan?.steps);
  const moved = await say('move step 1 of fix the crash down');
  const renamed = await say('rename step 3 of fix the crash to rename the button label');
  const done = await say('mark step 1 of fix the crash done');
  check('by voice: a step is moved, renamed and marked done', moved.ok && moved.step.n === 2 && renamed.ok && renamed.step.title === 'Rename the button label' && done.ok && done.step.done === true, [moved, renamed, done]);
  await say('mark step 1 of fix the crash not done');
  const gone = await say('remove step 2 of fix the crash');
  const back = await say('undo the last removal');
  check('a removed step comes back where it was with undo', gone.ok && gone.plan.steps.length === 2 && back.ok && back.kind === 'step' && (await run('plan', { id: made.plan.id })).plan.steps[1].title === 'Ship it', [gone, back]);
  const typed = await say('set the type of port build studio to feature');
  const apped = await say('set the app of port build studio to dev console');
  const prio = await say('set the priority of port build studio to p0');
  check('by voice: type, app (by its name on the list) and priority', typed.plan?.type === 'feature' && apped.plan?.app === 'devconsole' && prio.plan?.priority === 'P0', [typed, apped, prio]);
  const copy = await say('copy plan port build studio');
  check('a copy is a new planned plan with the same steps, none done', copy.ok && copy.plan.title === 'Port Build Studio (copy)' && copy.plan.status === 'planned' && copy.plan.steps.length === 2 && copy.plan.id !== port.plan.id, copy);
  const removed = await say('remove plan port build studio copy');
  const list1 = await say('show the plans');
  check('a removed plan is gone from the plans', removed.ok && list1.plans.length === 2 && !list1.plans.some((p: any) => p.id === copy.plan.id), list1);
  const undone = await say('undo the last removal');
  check('and comes back with undo', undone.ok && undone.kind === 'plan' && (await run('plans')).plans.length === 3, undone);
  await run('plan.remove', { id: undone.plan.id });
  const top = await say('move plan port build studio to the top');
  check('a plan moves in the list', top.ok && top.plan.place === 1 && (await run('plans')).plans[0].id === port.plan.id, top);
  const filtered = await run('plans', { type: 'fix' });
  check('the plans filter by type, app and words', filtered.plans.length === 1 && (await run('plans', { app: 'devconsole' })).plans.length === 1 && (await run('plans', { q: 'crash queue' })).plans.length === 1 && (await run('plans', { q: 'nothing like it' })).plans.length === 0, filtered);
  check('a plan nobody knows answers "not available"', (await run('plan', { id: 'nobody at all' })).code === 'not_available');
  const byApp = await say('plans by app');
  check('plans by app counts each app\'s plans', byApp.ok && byApp.apps.find((a: any) => a.id === 'devconsole')?.plans === 1 && byApp.apps.find((a: any) => a.id === 'framework')?.plans === 0, byApp.apps);

  /* ---------------------------------------------------------------- the app list */

  const seeded = await say('show the app list');
  check('the app list starts with its seed', same(seeded.apps.map((a: any) => a.id), ['framework', 'devconsole', 'media-drop']), seeded);
  const newApp = await run('plan.add', { title: 'New app: Voice Notes', notes: 'Notes you talk to.\nMore.' });
  const listed = await run('apps');
  check('a "new app" plan adds its app to the list, named from its title', newApp.plan.type === 'new-app' && newApp.plan.app === 'voice-notes' && listed.apps.find((a: any) => a.id === 'voice-notes')?.name === 'Voice Notes'
    && listed.apps.find((a: any) => a.id === 'voice-notes')?.description === 'Notes you talk to.', listed);
  const added = await say('add app expense tracker');
  const edited = await say('rename app expense tracker to expenses');
  const dropped = await say('remove app media drop');
  const after = await run('apps');
  check('an app is added, renamed and removed; a removed seed app is not put back', added.ok && added.app.id === 'expense-tracker' && edited.ok && edited.app.name === 'Expenses' && dropped.ok
    && !after.apps.some((a: any) => a.id === 'media-drop') && (await run('app.add', { name: 'Expense Tracker' })).code === 'invalid', after);
  await run('plan.remove', { id: newApp.plan.id });

  /* ---------------------------------------------------------------- sending, the queue and its limit */

  const bare = await run('plan.add', { title: 'No steps yet' });
  check('a plan with no steps cannot be queued', (await run('queue', { id: bare.plan.id })).code === 'invalid');
  await run('plan.remove', { id: bare.plan.id });
  const pended = await say('send plan port build studio to pending');
  check('by voice: a plan is pending', pended.ok && pended.plan.status === 'pending', pended);
  const queued = await say('queue plan port build studio');
  check('by voice: a plan is queued, and waits for a pipeline when none is there', queued.ok && queued.plan.status === 'queued' && queued.place.place === 1 && /Waiting for pipeline/.test(queued.said) && queued.plan.build.pipeline.state === 'waiting', queued);
  check('queueing is told to everyone', heard.some(([e, d]) => e === 'build.queued' && d.id === port.plan.id));
  const rushed = await say('rush plan fix the crash');
  const q1 = await say('show the queue');
  check('an emergency send goes to the front', rushed.ok && rushed.plan.emergency === true && same(q1.queue.map((x: any) => x.id), [made.plan.id, port.plan.id]), q1);
  const third = await run('plan.add', { title: 'Third thing', steps: [{ title: 'Do it', files: ['third.ts'] }] });
  const fourth = await run('plan.add', { title: 'Fourth thing', steps: [{ title: 'Do it', files: ['apps/devconsole/plugins/build-studio/index.ts'] }] });
  await run('queue', { id: third.plan.id });
  const front = await say('move build third thing to the front');
  check('a build moves in the queue, but never ahead of an emergency send', front.ok && front.place.place === 2 && (await run('queue.move', { id: third.plan.id, place: 1 })).code === 'invalid', front);
  check('only a queued build moves in the queue', (await run('queue.move', { id: fourth.plan.id, to: 'front' })).code === 'invalid');
  const limited = await say('set the queue limit to 3');
  const full = await run('queue', { id: fourth.plan.id });
  check('a full queue takes no more and says why', limited.ok && limited.changed.to === 3 && full.code === 'invalid' && /^Queue full \(3 of 3\)/.test(full.message), full);
  const raised = await run('queue', { id: fourth.plan.id, limit: 4 });
  check('raise and queue: the limit goes up and the plan is queued', raised.ok && raised.place.place === 4 && (await run('brake')).live.queueLimit.limit === 4, raised);
  check('a limit outside its range, or one that is no number, is refused', (await say('set the queue limit to lots')).code === 'invalid' && (await run('queue-limit', { value: 0 })).code === 'invalid' && (await run('builds-at-once', { value: 9 })).code === 'invalid');
  const lateStep = await run('step.add', { id: third.plan.id, title: 'One more', files: ['more.ts'] });
  check('a queued plan has not started: it can still be changed', lateStep.ok && lateStep.plan.status === 'queued' && (await run('step.remove', { id: third.plan.id, step: '2' })).ok);

  /* ---------------------------------------------------------------- the pipeline's side */

  const off = await say('pipeline status');
  check('with no pipeline it says so: off, queued builds wait', off.ok && off.pipeline.state === 'off' && off.pipeline.id === 'none' && off.queued === 4, off);
  const hello = await run('pipeline.hello', { adapter: 'pv1', label: 'Pipeline v1', state: 'ready', note: 'driver pass 12:00' });
  check('a pipeline that says hello is the pipeline', hello.ok && (await run('pipeline.status')).pipeline.id === 'pv1' && (await run('pipeline.status')).pipeline.state === 'ready', hello);
  const rules = [{ id: 'tokens', title: 'Tokens only', text: 'No hard-coded colours.', appliesTo: ['ui'] }, { id: 'cmd', title: 'Every action is a command', text: 'By voice too.', appliesTo: ['all'] }];
  const next = await run('pipeline.next', { limit: 5, rules });
  check('the pipeline is handed builds in queue order, up to builds at once', next.ok && same(next.builds.map((b: any) => b.id), [made.plan.id, third.plan.id]) && next.control.cap === 2 && next.control.room === 2, next.builds?.map((b: any) => b.title));
  const b0 = next.builds[0];
  check('every step it takes carries its model (never blank), who decided, Done means and a brief with the rules', b0.steps.every((x: any) => ['fable', 'opus'].includes(x.model) && ['step', 'build', 'auto'].includes(x.modelFrom) && x.modelWhy && x.doneMeans.length >= 4
    && x.brief.includes('1. Tokens only: No hard-coded colours.') && x.brief.includes(`Step: ${x.title}`) && x.brief.includes('Done means:')) && same(b0.rules.map((r: any) => r.id), ['tokens', 'cmd']), b0.steps?.[0]);
  check('the item itself is not changed by handing it over', !('brief' in (await run('plan', { id: made.plan.id })).plan.steps[0]));
  const s0 = b0.steps.map((x: any) => x.id);
  const paused = await say('pause the pipeline because main is red');
  const none = await run('pipeline.next', { limit: 5 });
  const refused = await run('pipeline.report', { id: made.plan.id, status: 'building' });
  check('paused: nothing is handed out and a build cannot start', paused.ok && paused.brake.paused && paused.brake.why === 'main is red' && none.builds.length === 0 && refused.code === 'invalid' && /paused: main is red/.test(refused.message), [none, refused]);
  await say('resume the pipeline');
  check('the pipeline cannot move a build backwards or by a move the contract does not name', (await run('pipeline.report', { id: made.plan.id, status: 'planned' })).code === 'invalid' && (await run('pipeline.report', { id: made.plan.id, status: 'landed' })).code === 'invalid'
    && (await run('pipeline.report', { id: 'nobody', status: 'building' })).code === 'not_available' && (await run('pipeline.report', {})).code === 'invalid');
  const split = await run('pipeline.report', { id: made.plan.id, status: 'splitting', split: { how: 'words', lines: ['step 1: a.ts'] }, steps: [{ id: s0[0], files: ['a.ts'], filesFrom: 'splitter', status: 'todo' }, { id: s0[1], files: ['b.ts'], filesFrom: 'splitter', status: 'todo' }] });
  check('a start report moves the build, stamps when it started and keeps the split log with each step\'s model', split.ok && split.build.status === 'splitting' && split.build.startedAt && split.build.build.split.lines.some((l: string) => /^step 1 model: /.test(l))
    && split.build.steps[0].filesFrom === 'splitter' && heard.some(([e, d]) => e === 'build.status' && d.to === 'splitting'), split.build?.build);
  { // the splitter reports its model pick with the step; it is kept, shown and run, until the step's words change
    const pk = await run('plan.add', { title: 'Pick plan', steps: ['Change the schema', 'Rename the label'] });
    const ids = pk.plan.steps.map((x: any) => x.id);
    const told = await run('pipeline.report', { id: pk.plan.id, steps: [{ id: ids[0], status: 'todo', splitModel: 'Opus', splitModelWhy: 'one field in one file' }, { id: ids[1], status: 'todo', splitModel: 'Haiku', splitModelWhy: 'tiny' }] });
    const got = (await run('plan', { id: pk.plan.id })).plan.steps;
    check('a report with the splitter\'s model pick: the step runs on it and says the splitter picked; Haiku is never kept', told.ok && got[0].runsOn.model === 'opus' && got[0].runsOn.source === 'splitter' && got[0].runsOn.why === 'one field in one file'
      && got[1].splitModel === '' && got[1].runsOn.source === 'auto', [told, got.map((x: any) => x.runsOn)]);
    const edited = await run('step.edit', { id: pk.plan.id, step: ids[0], text: 'And every table that reads it' });
    const after = (await run('plan', { id: pk.plan.id })).plan.steps[0];
    check('a step whose words were edited loses the splitter\'s pick (it was for the old words): the word lists stand in until the next split', edited.ok && after.splitModel === '' && after.runsOn.source === 'auto' && after.runsOn.model === 'fable', [edited, after.runsOn]);
    await run('plan.remove', { id: pk.plan.id, confirm: true });
  }
  await run('pipeline.report', { id: made.plan.id, status: 'building', branch: 'claude/fix', steps: [{ id: s0[0], status: 'running' }] });
  check('a person cannot recall, edit or archive a build by moving it: a started build is the pipeline\'s', (await run('pend', { id: made.plan.id })).code === 'invalid' && (await run('plan.remove', { id: made.plan.id })).code === 'invalid' && (await run('archive.add', { id: made.plan.id })).code === 'invalid');
  await run('pipeline.report', { id: third.plan.id, status: 'building' });
  const fullLine = await run('pipeline.report', { id: port.plan.id, status: 'building' });
  check('the line is full at builds at once: a third build cannot start', fullLine.code === 'invalid' && /full \(2 of 2 builds running\)/.test(fullLine.message), fullLine);
  const orch = await say('show the orchestrator');
  check('the orchestrator lists building first, then queued, with the brake', orch.ok && same(orch.builds.map((b: any) => b.status), ['building', 'building', 'queued', 'queued']) && orch.brake.active === 2 && orch.brake.room === 0 && orch.brake.stepSlots.used === 1, orch.builds);
  await say('set builds at once to 3');
  const held = await run('pipeline.next', { limit: 5 });
  check('two builds never fight over the same files: the one that clashes is held, and nothing behind it jumps it', held.builds.length === 1 && held.builds[0].id === port.plan.id && held.control.held.length === 1 && held.control.held[0].id === fourth.plan.id, held.builds?.map((b: any) => b.title));
  await run('pipeline.report', { id: port.plan.id, status: 'building' });
  await say('set builds at once to 4');
  const clash = await run('brake');
  check('a queued build that lists a file a running build lists is held, and its start is refused', clash.live.held.length === 1 && clash.live.held[0].id === fourth.plan.id && clash.live.startable === 0
    && (await run('pipeline.report', { id: fourth.plan.id, status: 'building' })).code === 'invalid', clash.live.held);
  await run('step-slots', { value: 1 });
  const noSlot = await run('pipeline.report', { id: made.plan.id, steps: [{ id: s0[1], status: 'running' }] });
  check('a step starts only in a free step slot', noSlot.code === 'invalid' && /every step slot is taken \(1 of 1/.test(noSlot.message), noSlot);
  await run('step-slots', { value: 6 });
  const slots = await say('show the step slots');
  check('the step slots say what is in each', slots.ok && slots.slots.total === 6 && slots.slots.used === 1 && slots.slots.slots[0].stepTitle === 'Write the failing test' && slots.slots.slots[1].empty === true, slots.slots);
  const sameFile = await run('pipeline.report', { id: third.plan.id, steps: [{ id: third.plan.steps[0].id, status: 'running', files: ['a.ts'] }] });
  check('never two step runs on the same file at once, across builds', sameFile.code === 'invalid' && sameFile.message.startsWith(M.FILES_TAKEN), sameFile);

  // the loop check: the same thing five times in a row stops the step; running long never does
  for (let i = 0; i < 4; i++) await run('pipeline.report', { id: made.plan.id, steps: [{ id: s0[0], status: 'running', doing: 'npm test' }] });
  check('four times the same thing is not a loop yet', (await run('pipeline.kills')).kills.length === 0);
  await run('pipeline.report', { id: made.plan.id, steps: [{ id: s0[0], status: 'running', doing: 'npm test' }] });
  const kills = await say('which steps must stop');
  check('the fifth is: the step is marked stuck, asked to stop, and everyone is told', kills.kills.length === 1 && kills.kills[0].reason === 'loop' && kills.kills[0].step === s0[0] && heard.some(([e, d]) => e === 'step.stuck' && d.step === s0[0])
    && (await run('pipeline.running')).kills.length === 1, kills);
  const failedStep = await run('pipeline.report', { id: made.plan.id, steps: [{ id: s0[0], status: 'failed', result: 'stopped: loop' }] });
  check('the pipeline reports it failed; the ask to stop is over and "stuck" stays to read', failedStep.ok && !failedStep.build.steps[0].kill && failedStep.build.steps[0].stuck?.what.includes('5 times'), failedStep.build?.steps?.[0]);
  await run('pipeline.report', { id: made.plan.id, steps: [{ id: s0[0], status: 'running' }] });
  const knobs = Object.fromEntries(KNOBS.map((k) => [k.key, k.default]));
  const late = M.openDoc(M.normalize({ items: [{ id: 'p-late', title: 'Late', status: 'building', steps: [{ id: 's1', title: 'Slow', status: 'running', runAt: '2026-12-25T10:00:00.000Z' }] }] }), knobs);
  const asks = M.timeCheck(late, '2026-12-25T10:31:00.000Z');
  const again = M.timeCheck(late, '2026-12-25T10:40:00.000Z');
  check('a step past its time cap is asked about once, then a cap later, and never stopped for it', asks.length === 1 && asks[0]!.kind === 'ask' && asks[0]!.minutes === 31 && again.length === 0 && !late.items[0]!.steps[0].kill
    && M.timeCheck(late, '2026-12-25T11:02:00.000Z').length === 1 && late.items[0]!.steps[0].overtime.asks === 2, asks);
  check('nothing is over time now, and the clock says so', (await say('check the step times')).did.length === 0);
  const killed = await say('kill step 1 of fix the crash');
  check('by voice: a running step is asked to stop; twice is refused', killed.ok && killed.plan.steps[0].kill.reason === 'asked' && (await run('step.kill', { id: made.plan.id, step: '1' })).code === 'invalid' && heard.some(([e]) => e === 'step.kill'), killed);

  // models by hand
  const lockedModel = await run('model.set', { id: made.plan.id, steps: { 1: 'opus' } });
  const setModel = await say('set the model of step 2 of fix the crash to fable');
  check('a model picked by hand wins; a running step keeps its model; the build is split again', lockedModel.code === 'invalid' && setModel.ok && setModel.resplit === true && setModel.models.steps[1].model === 'fable' && setModel.models.steps[1].source === 'step', [lockedModel, setModel]);
  check('Sonnet and Haiku are never a pick', (await run('model.set', { id: made.plan.id, model: 'sonnet' })).code === 'invalid' && (await say('set the model of fix the crash to haiku')).code === 'invalid');

  // through to landed
  await run('pipeline.report', { id: made.plan.id, steps: [{ id: s0[0], status: 'done', result: 'ok' }] });
  await run('pipeline.report', { id: made.plan.id, steps: [{ id: s0[1], status: 'running' }] });
  await run('pipeline.report', { id: made.plan.id, status: 'testing', pr: { number: 1300, url: 'https://example.test/pr/1300', base: 'main', state: 'open' }, ci: { state: 'running' }, steps: [{ id: s0[1], status: 'done' }] });
  const red = await run('pipeline.report', { id: made.plan.id, status: 'fix-pr', ci: { state: 'red' }, fixPr: { number: 1301, url: 'u', touches: ['b.ts'] } });
  check('CI red: a fix PR is listed on the build with only the steps it retests', red.ok && red.build.status === 'fix-pr' && red.build.pr === 1300 && same(red.build.build.fixPrs[0].retest, [s0[1]]), red.build?.build);
  await run('pipeline.report', { id: made.plan.id, fixPr: { number: 1302, url: 'u', touches: ['a.ts'] } });
  await run('pipeline.report', { id: made.plan.id, fixPr: { url: '', touches: [], state: 'abandoned' } });
  const capped = await run('pipeline.report', { id: made.plan.id, fixPr: { number: 1304, url: 'u', touches: [] } });
  check('a fourth fix PR is refused: the pipeline reports the build failed instead', capped.code === 'invalid' && /already had 3 fix PRs/.test(capped.message), capped);
  await run('pipeline.report', { id: made.plan.id, status: 'built', ci: { state: 'green' } });
  await run('pipeline.report', { id: made.plan.id, status: 'landing' });
  check('a build that is landing cannot be pulled back', (await run('recall', { id: made.plan.id })).code === 'invalid');
  const landed = await run('pipeline.report', { id: made.plan.id, status: 'landed', merged: { sha: 'abc123' } });
  check('landed: finished, merged, and out of the line', landed.ok && landed.build.status === 'landed' && landed.build.finishedAt && landed.build.build.merged.sha === 'abc123' && (await run('brake')).live.active === 2, landed.build?.build);

  // recall: before it starts, and while it runs
  const pulled = await say('recall plan fourth thing');
  check('a queued plan comes straight back', pulled.ok && pulled.plan.status === 'planned' && pulled.stopping === false && heard.some(([e, d]) => e === 'build.recalled' && d.id === fourth.plan.id), pulled);
  const stopping = await say('stop build third thing');
  check('a running build is only asked to stop: it keeps its status and its slot', stopping.ok && stopping.stopping === true && stopping.plan.status === 'building' && stopping.plan.stop.to === 'planned' && (await run('brake')).live.active === 2
    && heard.some(([e, d]) => e === 'build.stop.asked' && d.id === third.plan.id), stopping);
  check('while it is being stopped the pipeline may only report it stopped or failed', (await run('pipeline.report', { id: third.plan.id, status: 'testing' })).code === 'invalid' && (await run('recall', { id: third.plan.id })).code === 'invalid');
  const stoppedNow = await run('pipeline.report', { id: third.plan.id, status: 'planned', stopped: { stoppedRuns: ['run-1'], closed: ['PR 1310'], removed: ['claude/third'] } });
  check('stopped and cleared: back to planned with every step to do, what was removed kept once', stoppedNow.ok && stoppedNow.build.status === 'planned' && stoppedNow.build.steps.every((x: any) => x.status === 'todo') && same(stoppedNow.build.build.stopped.closed, ['PR 1310']) && !stoppedNow.build.stop, stoppedNow.build?.build);
  const failedBuild = await run('pipeline.report', { id: port.plan.id, status: 'failed', note: 'gave up' });
  const replanned = await run('recall', { id: port.plan.id });
  check('a failed build is re-planned by a person', failedBuild.ok && failedBuild.build.finishedAt && replanned.ok && replanned.plan.status === 'planned', replanned);

  /* ---------------------------------------------------------------- the test lane */

  const toTest = await say('send plan third thing to the test lane');
  const liveNext = await run('pipeline.next', { limit: 5 });
  const testNext = await run('pipeline.next', { limit: 5, lane: 'test' });
  check('the test lane has its own queue: the live line never lists a test build', toTest.ok && toTest.plan.lane === 'test' && !liveNext.builds.some((b: any) => b.id === third.plan.id) && same(testNext.builds.map((b: any) => b.id), [third.plan.id]) && testNext.control.cap === 1, [liveNext.builds, testNext.builds]);
  await say('pause the test lane');
  check('pausing the test lane leaves the live line alone', (await run('brake')).test.paused === true && (await run('brake')).live.paused === false && (await run('pipeline.next', { lane: 'test' })).builds.length === 0);
  await say('resume the test lane');
  await run('pipeline.report', { id: third.plan.id, status: 'building' });
  await run('pipeline.report', { id: third.plan.id, status: 'built', ci: { state: 'green' } });
  const noLand = await run('pipeline.report', { id: third.plan.id, status: 'landing' });
  check('a test build is over at built and never lands on main', noLand.code === 'invalid' && /never lands on main/.test(noLand.message) && (await run('brake')).test.active === 0, noLand);
  const runs = await say('show the test log');
  const oneRun = await run('test-log.run', { id: runs.rows?.[0]?.id });
  check('every trip of a test build is a run in the test log, with its events and how it ended', runs.ok && runs.total === 1 && runs.rows[0].state === 'built' && oneRun.ok && same(oneRun.run.events.map((e: any) => e.kind).filter((k: string) => k !== 'ci'), ['sent', 'status', 'status']), oneRun.run?.events);
  check('a lane nobody knows is refused, never read as the live one', (await run('pipeline.next', { lane: 'staging' })).code === 'invalid');
  await run('recall', { id: third.plan.id });

  /* ---------------------------------------------------------------- the archive */

  const archived = await say('archive plan fourth thing because it was merged into the port');
  const afterArchive = await run('plans', { status: 'all' });
  const arch = await say('show the archive');
  check('an archived plan leaves the live plans and is listed in the archive with why', archived.ok && !afterArchive.plans.some((p: any) => p.id === fourth.plan.id) && arch.total === 1 && arch.rows[0].title === 'Fourth thing' && arch.rows[0].reason === 'it was merged into the port'
    && !('item' in arch.rows[0]), arch);
  check('reading the live plans never reads the archive', !(await keysOf(OWNER)).some((k) => k.includes('/items/') && k.includes(fourth.plan.id)) && (await keysOf(OWNER)).some((k) => k.startsWith('tables/archive/')));
  const stepArch = await run('archive.add', { id: third.plan.id, step: '1', reason: 'not needed' });
  check('a single step can be archived out of a plan', stepArch.ok && stepArch.archived.kind === 'step' && stepArch.plan.steps === 0 && (await run('archive', { kind: 'step' })).total === 1, stepArch);
  const ask1 = await say('delete archived do it');
  const stillThere = (await run('archive')).total;
  const ask2 = await say('delete archived do it');
  check('deleting from the archive asks first and deletes on the second ask', ask1.ok && ask1.confirm === true && ask1.deleted === null && stillThere === 2 && ask2.ok && typeof ask2.deleted === 'string' && (await run('archive')).total === 1, [ask1, ask2]);
  const restoredPlan = await say('unarchive fourth thing');
  check('an archived plan comes back as a planned plan, and is gone from the archive', restoredPlan.ok && restoredPlan.plan.status === 'planned' && restoredPlan.plan.title === 'Fourth thing' && (await run('archive')).total === 0
    && (await run('plans')).plans.some((p: any) => p.id === restoredPlan.plan.id), restoredPlan);
  check('an empty archive says so, and one nobody knows answers "not available"', /empty/.test((await run('archive')).said) && (await run('archive.restore', { id: 'nobody' })).code === 'not_available');

  /* ---------------------------------------------------------------- kept on axHub only, and gone with the app */

  const mine = await keysOf(OWNER);
  const tables = new Set(manifest.tables.map((t: any) => t.id));
  check('every row is in a table its manifest names, in its own part of the store', mine.length > 0 && mine.every((k) => k === 'settings.json' || (k.startsWith('tables/') && tables.has(k.split('/')[1]))), mine);
  check('it asked the store for no part but its own', [...asked].every((o) => o === OWNER || o === 'plugins/sandbox' || o === 'plugins/amberx-shell' || o.startsWith('apps/')), [...asked]);
  const fresh = await say('reload build studio');
  check('read again from the rows, it is all still there', fresh.ok && fresh.plans === (await run('plans', { status: 'all' })).plans.length && fresh.plans >= 4, fresh);
  const overview = await say('open build studio');
  check('the overview counts what is where', overview.ok && overview.screen === ID && overview.counts.landed === 1 && overview.counts.planned >= 3 && overview.pipeline.id === 'pv1', overview.counts);
  check('the statuses and who moves them are there to read', (await say('build studio statuses')).statuses.length === 11);

  // sub-steps, end to end: saved with their step on axHub, and handed to the pipeline with it
  {
    const sp = await run('plan.add', { title: 'Sub-step plan', steps: [{ title: 'Outer step', text: 'Outer text.', files: ['apps/sub-step-plan/only.ts'], subSteps: [{ title: 'Inner one', text: 'Inner text one.' }, { title: 'Inner two', text: 'Inner text two.', subSteps: [{ title: 'Too deep' }] }] }] });
    const saved = (await run('plan', { id: sp.plan?.id })).plan?.steps?.[0];
    check('a plan made with sub-steps keeps them under their step, each with an id, and never a second level',
      sp.ok && saved?.subSteps?.length === 2 && saved.subSteps.every((u: any) => /^ss-[0-9a-f]{8}$/.test(u.id) && !('subSteps' in u)) && !JSON.stringify(saved).includes('Too deep'), saved);
    check('they are in the plan\'s own row on axHub: no row or table of their own', (await keysOf(OWNER)).filter((k) => k.includes(sp.plan?.id)).length === 1 && (await keysOf(OWNER)).every((k) => !k.includes('/ss-')), (await keysOf(OWNER)).filter((k) => k.includes(sp.plan?.id)));
    const queued = await run('queue', { id: sp.plan.id });
    const handed = await run('pipeline.next', { limit: 20, queued: true });
    const mine = [...(handed.builds ?? []), ...(handed.queued ?? [])].find((b: any) => b.id === sp.plan.id);
    check('the pipeline is handed every sub-step along with its step', queued.ok && !!mine && mine.steps[0].text === `Outer text.\n\n${CONTRACT.subSteps.brief.head}\n\n1.1 Inner one\nInner text one.\n\n1.2 Inner two\nInner text two.`
      && mine.steps[0].brief.includes('1.2 Inner two\nInner text two.') && mine.steps[0].subSteps.length === 2, mine?.steps?.[0] ?? [queued, handed.said]);
  }

  // sub-steps by voice and by axHub (Dec 30 2026): every action is a command, said or called as a tool, through the store
  {
    const SUB_CMDS = ['sub-step.add', 'sub-step.edit', 'sub-step.move', 'sub-step.remove', 'sub-step.undo'];
    const cmds = shell.commands(ID);
    check('every sub-step action is a registered command with an address, words to say and a group of its own (Steps)',
      SUB_CMDS.every((id) => { const c = cmds.find((x) => x.id === `${ID}.${id}`); return !!c && !!c.address && c.phrases.length > 0 && c.group === 'Steps'; }), cmds.filter((c) => c.id.includes('sub-step')));
    const { createShellMcp, toolName } = await import('../../../../framework/core/amberx-mcp');
    const { offeredOwners } = await import('../../server/hub-service');
    // the door the Dev Console's axHub service is (server/hub-service.ts), offering what the host offers
    const mcp = createShellMcp({ shell, service: { name: 'devconsole', version: 'test' }, owners: () => offeredOwners(shell) });
    const toolNames = new Set(mcp.tools().map((t) => t.name));
    const wanted = SUB_CMDS.map((id) => toolName(cmds.find((c) => c.id === `${ID}.${id}`)!));
    check('and each is an axHub tool, named like the step ones (build-studio_sub-step_add …), held for the veto like them',
      wanted.every((n) => toolNames.has(n)) && wanted[0] === 'build-studio_sub-step_add' && toolNames.has('build-studio_step_add')
      && wanted.every((n) => mcp.policy().confirm[n] === mcp.policy().confirm['build-studio_step_add']), [wanted, [...toolNames].filter((n) => n.includes('step'))]);
    const callTool = (name: string, args: Record<string, unknown>) => mcp.call(name, args) as Promise<any>;

    const sp = await run('plan.add', { title: 'Voice sub-steps', steps: ['First step', 'Second step', 'Third step'] });
    const pid = sp.plan.id;
    const subsOf = async (n: number) => ((await run('plan', { id: pid })).plan.steps[n - 1].subSteps ?? []).map((u: any) => u.title);
    const a1 = await say('add sub-step write the schema to step 2 of voice sub-steps');
    const a2 = await say('add sub step check the rows to step 2 of voice sub-steps');
    const a3 = await run('sub-step.add', { id: pid, step: '2', title: 'Ship it', text: 'All of it.', before: '1' });
    check('by voice and by REST: a sub-step is added under its step, numbered from it (2.1, 2.2), before another when asked',
      a1.ok && a1.subStep.n === '2.1' && a1.subStep.title === 'Write the schema' && a1.step.n === 2 && a2.ok && a2.subStep.n === '2.2' && a3.ok && a3.subStep.n === '2.1'
      && same(await subsOf(2), ['Ship it', 'Write the schema', 'Check the rows']) && a3.plan.steps[1].subSteps[0].text === 'All of it.' && /Sub-step 2\.1 of Voice sub-steps: Ship it/.test(a3.said), [a1, a2, a3]);
    const e1 = await say('rename sub-step 2.3 of voice sub-steps to check every row');
    const e2 = await run('sub-step.edit', { id: pid, subStep: '2.2', text: 'Every column too.' });
    const saved = (await run('plan', { id: pid })).plan.steps[1].subSteps;
    check('edited by its number: the title by voice, the text by a field ("2.2" names its step too)', e1.ok && e1.subStep.title === 'Check every row' && e1.subStep.n === '2.3' && e2.ok && saved[1].text === 'Every column too.' && saved[1].title === 'Write the schema', [e1, e2]);
    const m1 = await say('move sub-step 2.1 of voice sub-steps down');
    const m2 = await run('sub-step.move', { id: pid, step: '2', subStep: '3', delta: -1 });
    check('moved up and down under its step', m1.ok && m1.subStep.n === '2.2' && m2.ok && m2.subStep.n === '2.2' && same(await subsOf(2), ['Write the schema', 'Check every row', 'Ship it']), [m1, m2, await subsOf(2)]);
    const m3 = await say('move sub-step 2.3 of voice sub-steps to step 3');
    check('moved to another step by voice: it is numbered from its new step', m3.ok && m3.step.n === 3 && m3.subStep.n === '3.1' && same(await subsOf(3), ['Ship it']) && same(await subsOf(2), ['Write the schema', 'Check every row']), m3);
    const r1 = await say('remove sub-step 2.1 of voice sub-steps');
    check('removed: it is gone, and the answer offers its undo', r1.ok && r1.subStep.title === 'Write the schema' && r1.undo?.command === 'sub-step.undo' && same(await subsOf(2), ['Check every row']), r1);
    const u1 = await say('undo the sub-step removal');
    check('and comes back where it was with undo', u1.ok && u1.kind === 'sub-step' && u1.subStep.n === '2.1' && same(await subsOf(2), ['Write the schema', 'Check every row']) && /is back as 2\.1/.test(u1.said), u1);
    await run('sub-step.remove', { id: pid, step: '3', subStep: 'ship it' });
    const u2 = await say('undo the last removal');
    check('the one undo for every removal brings a sub-step back too', u2.ok && u2.kind === 'sub-step' && same(await subsOf(3), ['Ship it']), u2);
    await run('step.remove', { id: pid, step: '1' });
    const u3 = await say('undo the sub-step removal');
    check('the sub-step undo never brings back something else: the newest removal is a step, so it says so and changes nothing',
      !u3.ok && u3.code === 'invalid' && /undo the last removal/.test(u3.message) && (await run('plan', { id: pid })).plan.steps.length === 2, u3);
    await say('undo the last removal');

    // one level only: no command puts a sub-step under a sub-step
    const deep = [
      await say('add sub-step too deep to step 2.1 of voice sub-steps'),
      await say('add sub-step too deep to sub-step 2.1 of voice sub-steps'),
      await run('sub-step.add', { id: pid, step: '2.1', title: 'Too deep' }),
      await run('sub-step.add', { id: pid, step: '2', title: 'Has its own', subSteps: [{ title: 'Too deep' }] }),
      await say('move sub-step 2.1 of voice sub-steps to 2.2'),
      await run('sub-step.move', { id: pid, step: '2', subStep: '1', to: '3.1' }),
      await run('sub-step.edit', { id: pid, subStep: '2.1', subSteps: [{ title: 'Too deep' }] }),
    ];
    const after = (await run('plan', { id: pid })).plan;
    check('one level only: adding under a sub-step, moving under one or giving one sub-steps is refused with a clear message, and nothing changed',
      deep.every((x) => !x.ok && x.code === 'invalid' && /one level only/.test(x.message)) && !JSON.stringify(after).includes('Too deep') && same(await subsOf(2), ['Write the schema', 'Check every row']) && same(await subsOf(3), ['Ship it']), deep.map((x) => [x.ok, x.code, x.message]));
    const wrong = await run('sub-step.edit', { id: pid, step: '3', subStep: '2.1', title: 'X' });
    const nobody = await say('remove sub-step 2.9 of voice sub-steps');
    check('a sub-step number that names another step is refused; one nobody has answers "not available"', !wrong.ok && wrong.code === 'invalid' && /under step 2, not step 3/.test(wrong.message) && !nobody.ok && nobody.code === 'not_available', [wrong, nobody]);

    // the same actions as axHub tools: what Claude reaches through the hub
    const t1 = await callTool(wanted[0]!, { id: pid, step: '1', title: 'By the hub', text: 'Called as a tool.' });
    const t2 = await callTool(wanted[1]!, { id: pid, subStep: '1.1', title: 'By the hub, renamed' });
    const t3 = await callTool(wanted[2]!, { id: pid, subStep: '1.1', to: '2' });
    const t4 = await callTool(wanted[3]!, { id: pid, subStep: '2.3' });
    const t5 = await callTool(wanted[4]!, {});
    const t6 = await callTool(wanted[0]!, { id: pid, step: '1.1', title: 'Too deep' });
    check('as axHub tools: added, edited, moved to another step, removed and brought back, all through the store; one level only there too',
      t1?.ok && t1.subStep.n === '1.1' && t2?.ok && t2.subStep.title === 'By the hub, renamed' && t3?.ok && t3.subStep.n === '2.3' && t4?.ok && t5?.ok && t5.subStep.n === '2.3'
      && same(await subsOf(2), ['Write the schema', 'Check every row', 'By the hub, renamed']) && (await run('plan', { id: pid })).plan.steps[1].subSteps[2].text === 'Called as a tool.'
      && t6?.ok === false && /one level only/.test(JSON.stringify(t6)), [t1, t2, t3, t4, t5, t6]);

    // the step commands of today still work as they did
    const s1 = await say('add step fourth step to voice sub-steps');
    const s2 = await say('move step 4 of voice sub-steps up');
    const s3 = await say('rename step 3 of voice sub-steps to the fourth step');
    const s4 = await say('remove step 3 of voice sub-steps');
    const s5 = await say('undo the last removal');
    check('the step commands still answer as before', s1.ok && s1.step.n === 4 && s2.ok && s2.step.n === 3 && s3.ok && s3.step.title === 'The fourth step' && s4.ok && s5.ok && s5.kind === 'step' && s5.step.title === 'The fourth step'
      && s5.said === 'The step The fourth step is back in Voice sub-steps.' && !('subStep' in s5) && same(await subsOf(2), ['Write the schema', 'Check every row', 'By the hub, renamed']), [s1, s2, s3, s4, s5]);
    await run('plan.remove', { id: pid });
  }

  /* ---------------------------------------------------------------- the pod pool, the switch, the pod runner, the dispatch, the slot limit and the measuring, as the live console loads them
   * The real Build Studio and the real RunPod app, each loaded from its folder (index.ts and plugin.json) into the real
   * shell, on one store. Made up: RunPod itself (api.runpod.io) and the runner on each build pod, behind fetch. */
  {
    const image = JSON.parse(fs.readFileSync(path.resolve(here, '../../../../services/runpod-build-pod/image.json'), 'utf8'));
    const imageSetting = manifest.settings.find((x: any) => x.key === 'pods.image');
    check('the build pod image is one setting, and its value is the published name and stable tag of image.json', imageSetting?.type === 'text' && imageSetting.default === `${image.name}:${image.stableTag}`, imageSetting);
    const codeFiles: string[] = [];
    const walk = (dir: string) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (e.isDirectory()) walk(path.join(dir, e.name)); else if (/\.ts$/.test(e.name) && !/\.(?:test|proof)\.ts$/.test(e.name)) codeFiles.push(path.join(dir, e.name)); } };
    walk(here);
    const named = codeFiles.filter((f) => String(fs.readFileSync(f, 'utf8')).includes(image.name)).map((f) => path.relative(here, f));
    check('no code file of the plugin holds the image name: the setting is its one place', codeFiles.length > 10 && named.length === 0, named);
    for (const id of ['build-pods', 'step-runs', 'runpod-check']) check(`plugin.json names the table ${id}`, manifest.tables.some((t: any) => t.id === id));
    const checkCmd = manifest.commands.find((c: any) => c.id === 'slots.check');
    check('"check runpod" is a command with its voice phrase, and "show the runpod check" a read', checkCmd?.effect === 'change' && checkCmd.phrases.includes('check runpod') && manifest.commands.find((c: any) => c.id === 'slots.check.show')?.effect === 'read');
    const downstream = JSON.parse(fs.readFileSync(path.resolve(here, '../../../../deploy/axhub/devconsole.downstream.json'), 'utf8'));
    const offered = new Set<string>(downstream.tools ?? []);
    check('axHub is offered "check runpod", the read that lists the build pods and every other Build Studio command (deploy/axhub/devconsole.downstream.json)',
      ['build-studio_slots_check', 'build-studio_slots_check_show', 'build-studio_pipeline_pods', 'build-studio_slots_runpod', 'build-studio_slots_which'].every((t) => offered.has(t)) && manifest.commands.filter((c: any) => c.effect !== 'host').every((c: any) => offered.has(`build-studio_${c.id.replace(/\./g, '_')}`)),
      manifest.commands.filter((c: any) => c.effect !== 'host' && !offered.has(`build-studio_${c.id.replace(/\./g, '_')}`)).map((c: any) => c.id));
    const stepCommand = manifest.commands.find((c: any) => c.id === 'pipeline.step');
    check('the command the pipeline runs a step with is host only, and the one that lists the build pods is a read', stepCommand?.effect === 'host' && manifest.commands.find((c: any) => c.id === 'pipeline.pods')?.effect === 'read');
    check('the keys are secret settings: the pods\' own key and the registry token', ['pods.runnerToken', 'pods.registryToken'].every((k) => manifest.settings.find((x: any) => x.key === k)?.type === 'secret'));

    const CLAUDE_KEY = 'worker-sign-in-7Q2x9LmN4pR8sT1vZZ';
    const GH_KEY = 'app-token-5Yh3KdW8zB6cF0aEQQ';
    const OTHER_KEY = 'worker-sign-in-OTHER-3Jk8Ws1Xc';
    const REG_TOKEN = 'registry-read-token-9Pq2Lm7Xv';
    const RP_KEY = 'made-up-runpod-key-0123456789';
    const rp = { pods: [] as any[], made: [] as any[], balance: 40, down: false, registries: [] as any[], registryBodies: [] as any[], seen: [] as string[], n: 0 };
    const gh = { branches: new Map<string, string>(), seen: [] as string[], checkStep: 'done' as 'done' | 'hang' };
    const runners = new Map<string, { bootId: string; steps: Map<string, any>; starts: any[]; bearers: Set<string>; usage: any }>();
    const runnerOf = (pod: string) => { if (!runners.has(pod)) runners.set(pod, { bootId: `boot-${pod}`, steps: new Map(), starts: [], bearers: new Set(), usage: { cpuCores: 1.4, cpuPeak: 3.9, memGb: 2.1, seconds: 812.4, gpu: false, machine: { cores: 8, memGb: 16 }, samples: 163 } }); return runners.get(pod)!; };
    const res = (status: number, body?: unknown) => ({ status, ok: status < 400, text: async () => (body === undefined ? '' : JSON.stringify(body)), json: async () => body, body: null });
    const CPUS = [{ id: 'cpu5c', name: 'Compute', group: 'cpu5', vcpu: { min: 2, max: 32 }, ramGbPerVcpu: 2, price: { securePerVcpu: 0.03 }, availability: 'HIGH' }];
    const realFetch = (globalThis as any).fetch;
    (globalThis as any).fetch = async (u: string, init: any = {}) => {
      const at = new URL(String(u));
      const m = String(init.method ?? 'GET');
      const body = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : null;
      const bearer = String(init.headers?.authorization ?? init.headers?.Authorization ?? '');
      const onPod = at.hostname.match(/^([a-z0-9]+)-7300\.proxy\.runpod\.net$/);
      if (onPod) {
        const pod = rp.pods.find((x) => x.id === onPod[1]);
        if (!pod || pod.status !== 'RUNNING') throw new Error('the pod is not there');
        const r = runnerOf(onPod[1]!);
        const route = at.pathname;
        if (route === '/health') return res(200, { ok: true, $axf: 'runpod-step-runner@1', bootId: r.bootId, slots: 6, machine: { cores: 8, memGb: 16 } });
        r.bearers.add(bearer);
        if (bearer !== `Bearer ${pod.env?.AXF_POD_TOKEN}`) return res(401, { error: 'unauthorized' });
        const tell = (st: any) => ({ $axf: 'runpod-step-runner@1', id: st.id, state: st.state, ended: st.ended, why: st.why ?? '', exitCode: st.ended ? 0 : null, branch: st.branch, commit: st.commit ?? '', pushed: !!st.commit, left: 0, bootId: r.bootId, usage: st.usage ?? null });
        if (route === '/steps' && m === 'GET') return res(200, { steps: [...r.steps.values()].map(tell) });
        if (route === '/steps' && m === 'POST') {
          if (r.steps.has(body.id)) return res(409, { error: 'exists', bootId: r.bootId });
          r.starts.push(body);
          const st: any = { id: body.id, state: 'running', ended: false, branch: body.branch, usage: null, log: [`::axf-phase run`, `the step said its key: ${body.secrets?.GITHUB_TOKEN ?? ''}`, 'working'] };
          // the RunPod check's one tiny step: done at once, its branch pushed to the made-up GitHub
          if (/^runpod-check-/.test(body.id) && gh.checkStep === 'done') { st.state = 'done'; st.ended = true; st.commit = 'c4ec4c4ec4c4ec4c4ec4c4ec4c4ec4c4ec4c4ec4'; gh.branches.set(body.branch, st.commit); }
          r.steps.set(body.id, st);
          return res(202, tell(st));
        }
        const one = route.match(/^\/steps\/([^/]+)(\/log|\/stop)?$/);
        const st = one ? r.steps.get(decodeURIComponent(one[1]!)) : null;
        if (!one) return res(404, { error: 'unknown', bootId: r.bootId });
        if (!st) return res(404, { error: 'unknown', bootId: r.bootId });
        if (one[2] === '/log') { const from = Number(at.searchParams.get('from')) || 0; return res(200, { from, next: st.log.length, dropped: 0, lines: st.log.slice(from), ended: st.ended, state: st.state }); }
        if (one[2] === '/stop') { if (!st.ended) { st.state = 'stopped'; st.ended = true; st.usage = r.usage; } return res(200, tell(st)); }
        if (m === 'DELETE') { r.steps.delete(st.id); return res(200, { ok: true }); }
        return res(200, tell(st));
      }
      if (at.hostname === 'api.github.com') {
        // GitHub, as much as the RunPod check uses: a branch read back, and deleted
        gh.seen.push(`${m} ${at.pathname} ${bearer}`);
        const br = at.pathname.match(/^\/repos\/MossesX\/AmberX-AXF\/branches\/(.+)$/);
        if (br && m === 'GET') { const name = decodeURIComponent(br[1]!); return gh.branches.has(name) ? res(200, { name, commit: { sha: gh.branches.get(name) } }) : res(404, { message: 'Branch not found' }); }
        const ref = at.pathname.match(/^\/repos\/MossesX\/AmberX-AXF\/git\/refs\/heads\/(.+)$/);
        if (ref && m === 'DELETE') return gh.branches.delete(ref[1]!.split('/').map(decodeURIComponent).join('/')) ? res(204) : res(422, { message: 'Reference does not exist' });
        return res(404, { message: 'not made up' });
      }
      if (at.hostname !== 'api.runpod.io') return res(404, { error: 'not made up' });
      if (rp.down) throw new Error('connect ECONNREFUSED');
      const route = at.pathname;
      rp.seen.push(`${m} ${route}`);
      if (bearer !== `Bearer ${RP_KEY}`) return res(401, { error: 'unauthorized' });
      if (m === 'GET' && route === '/v2/pods') return res(200, { pods: rp.pods });
      if (m === 'POST' && route === '/v2/pods') {
        rp.made.push(body);
        // an image RunPod cannot pull: the pod exits before anything on it answers
        const pod = { id: `bp${++rp.n}x`, name: body.name, status: /not-pullable/.test(String(body.image)) ? 'EXITED' : 'RUNNING', cost: 0.24, cpu: body.cpu, image: body.image, env: body.env, ports: body.ports, memoryInGb: 16 };
        rp.pods.push(pod);
        return res(200, pod);
      }
      const one = route.match(/^\/v2\/pods\/([^/]+)(\/action)?$/);
      if (one) {
        const pod = rp.pods.find((x) => x.id === one[1]);
        if (!pod) return res(404, { error: 'not found' });
        if (one[2]) pod.status = body?.action === 'stop' ? 'EXITED' : 'RUNNING';
        return res(200, pod);
      }
      if (route === '/v2/catalog/cpus') return res(200, { cpus: CPUS });
      if (route === '/v2/catalog/gpus') return res(200, { gpus: [] });
      if (route === '/v2/billing/balance') return res(200, { balanceAmount: rp.balance, billingMode: 'PREPAID' });
      if (route === '/v2/account/limits') return res(200, { spendRate: { limit: null, current: 0 } });
      if (route === '/v2/registries' && m === 'GET') return res(200, { registries: rp.registries });
      if (route === '/v2/registries' && m === 'POST') { rp.registryBodies.push(body); const reg = { id: `reg${rp.registries.length + 1}`, name: body.name }; rp.registries.push(reg); return res(201, reg); }
      return res(404, { error: 'not made up' });
    };

    // the plugin's own timers never keep a process alive; this one does, so a wait that never ends is a failed test
    const alive = setInterval(() => undefined, 1000);
    try {
      const data2 = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
      const store2 = (owner: string): PluginStore => ownerStore(data2, owner);
      // Phone Connect is loaded too: the notice that the day's limit is reached goes out through its real `tell`
      const two = folders.filter((f: any) => appManifest.plugins.includes(f.folder) || f.folder === 'runpod' || f.folder === 'phone-connect');
      const answers: any[] = [];
      const boot = async () => {
        const sh = createAmberxShell({ store: store2 });
        const ld = createPluginLoader({ shell: sh, source: pluginSource(two), store: store2 });
        const a = await ld.load('runpod');
        const pc = await ld.load('phone-connect');
        // Build Studio belongs to the Dev Console app: it is loaded with it, as the live console does
        const ap = createAppRegistry({ shell: sh, catalog: [appManifest], loader: ld, store: store2 });
        const b: any = await ap.restore();
        b.loaded = ap.apps().find((x) => x.id === 'devconsole')?.loaded ?? [];
        const go = async (command: string, args: Record<string, unknown> = {}) => { const out: any = await sh.run(command, args); answers.push(out); return out; };
        return { sh, ld, ok: a.ok && pc.ok && b.ok && b.loaded.includes(ID), why: [a.ok, pc.ok, b], go, bs: (c: string, args: Record<string, unknown> = {}) => go(`${ID}.${c}`, args), step: (what: string, args: Record<string, unknown> = {}) => go(`${ID}.pipeline.step`, { do: what, ...args }) };
      };
      const until = async (fn: () => Promise<unknown> | unknown, ms = 6000): Promise<boolean> => { const end = Date.now() + ms; for (;;) { if (await fn()) return true; if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 15)); } };
      const everything = async (): Promise<string> => {
        const out: string[] = [];
        for (const owner of [OWNER, 'plugins/runpod']) for (const k of await (async () => (await ownerStore(data2, owner).list()).items.map((i: { path: string }) => i.path))()) out.push(`${owner}/${k} ${JSON.stringify(await ownerStore(data2, owner).value(k, null))}`);
        return out.join('\n');
      };

      let w = await boot();
      check('Build Studio and the RunPod app load from their folders into one shell', w.ok, w.why);
      check('the shell has the host command and the read command', !!w.sh.commands(ID).find((c) => c.id === `${ID}.pipeline.step`) && !!w.sh.commands(ID).find((c) => c.id === `${ID}.pipeline.pods`));
      await w.go(`${ID}.settings.set`, { key: 'pods.pollSeconds', value: 0.02 });
      await w.bs('driver.take', { snapshot: { state: { items: [], pipeline: { id: 'none', state: 'off' } } }, confirm: true, by: 'test' });
      const plan = await w.bs('plan.add', { title: 'Pods for real', steps: ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'] });
      const B = plan.plan.id as string;
      const S: string[] = plan.plan.steps.map((x: any) => x.id);
      await w.bs('queue', { id: B });
      await w.bs('pipeline.hello', { adapter: 'test', label: 'Test pipeline', state: 'ready' });
      await w.bs('pipeline.next', { limit: 1 });
      await w.bs('pipeline.report', { id: B, status: 'splitting' });
      await w.bs('pipeline.report', { id: B, status: 'building', branch: 'claude/pods' });
      const epoch = (await w.bs('pipeline.status')).driver.epoch;
      const job = (i: number, more: Record<string, unknown> = {}) => ({ build: B, step: S[i], epoch, repo: 'https://github.com/MossesX/AmberX-AXF.git', branch: `claude/pods-step-${i + 1}`, brief: `Do step ${i + 1}.`, model: 'opus', ...more });
      const keys = { CLAUDE_CODE_OAUTH_TOKEN: CLAUDE_KEY, GITHUB_TOKEN: GH_KEY };
      const usage = async () => (await w.go('runpod.power.sources')).history;

      /* ---- the VPS, as it starts out: the host runs the step, Build Studio places, counts and measures it */
      const bad = await w.step('dance');
      check('the host command says what it takes when asked for something else', bad.ok === false && bad.code === 'invalid' && /slots \| place \| run \| follow \| stop/.test(bad.message), bad);
      const s0 = await w.step('slots');
      check('with VPS slots on, the slots answer is the number set by hand or fewer, with its reason and the fixed top', s0.ok && s0.on === 'vps' && s0.atOnce >= 1 && s0.atOnce <= 6 && s0.top === 12 && typeof s0.limitWhy === 'string' && s0.waits === false, s0);
      const p0 = await w.step('place', job(0));
      check('place says where a step would go and starts nothing', p0.ok && p0.where === 'vps' && p0.waits === false && rp.made.length === 0 && (await w.step('list')).runs.length === 0, p0);
      const v1 = await w.step('run', job(0));
      check('on the VPS the step is placed and the host runs it, as it always did', v1.ok && v1.run.state === 'running' && v1.run.where === 'vps' && v1.run.runBy === 'host' && rp.made.length === 0, v1);
      check('where it runs is written on the step', (await w.bs('plan', { id: B })).plan.steps[0].place?.where === 'vps');
      const twice = await w.step('run', job(0));
      check('the same step sent again is not started twice', twice.ok && twice.already === true);
      const f1 = await w.step('follow', { build: B, step: S[0] });
      check('follow answers its state while it runs, with no report yet', f1.ok && f1.run.state === 'running' && f1.run.over === false && !('report' in f1), f1);
      const e1 = await w.step('ended', { build: B, step: S[0], state: 'done', exitCode: 0, usage: { cpuCores: 0.8, cpuPeak: 2.5, memGb: 1.7, seconds: 300, machine: { cores: 4, memGb: 16 } } });
      check('the host says it is over: done, with what to report for the step', e1.ok && e1.run.state === 'done' && e1.run.over && e1.report?.status === 'done' && e1.report.id === S[0], e1);
      await until(async () => (await usage()).count >= 1);
      const m1 = (await usage()).measurements.find((x: any) => x.step === S[0]);
      check('its measurement is in the power-usage table, with the model and the machine', !!m1 && m1.where === 'vps' && m1.model === 'opus' && m1.machine?.cores === 4 && m1.cpuCores === 0.8 && m1.memGb === 1.7 && m1.ended === 'done' && !m1.timeOnly, m1);
      const v2 = await w.step('run', job(1));
      const e2 = await w.step('ended', { build: B, step: S[1], state: 'failed', exitCode: 2, why: 'The tests failed.' });
      await until(async () => ((await usage()).timeOnly ?? []).length >= 1);
      const m2 = ((await usage()).timeOnly ?? []).find((x: any) => x.step === S[1]);
      check('a step whose CPU and memory nobody measured keeps a time-only row, with its model', v2.ok && e2.ok && e2.report?.status === 'failed' && !!m2 && m2.timeOnly === true && m2.model === 'opus' && m2.seconds > 0 && m2.cpuCores === 0 && m2.ended === 'failed', m2);
      check('and a time-only row is never counted into what a step is expected to use', (await usage()).count === 1 && (await usage()).measurements.every((x: any) => !x.timeOnly));

      /* ---- turning RunPod on: a key and a most-per-day limit first, then one real step on a real pod */
      const wait = async (i: number, more: Record<string, unknown> = {}) => w.step('run', job(i, { keys, ...more }));
      const bare = await w.bs('slots.runpod', { confirm: true, by: 'brett' });
      check('RunPod with no key and no limit: the press is the shell\'s "no", says both and that nothing started', bare.ok === false && /not connected yet/.test(bare.message) && /most-per-day limit/.test(bare.message) && /nothing was started/.test(bare.message) && rp.made.length === 0, bare);
      const needsPage = await w.bs('screen', { width: 1280, height: 800 });
      const pageBlocks = (pg: any): any[] => { const out: any[] = []; const walk = (bs: any[]) => { for (const x of bs ?? []) { out.push(x); if (x.kind === 'section') walk(x.blocks); } }; walk(pg.blocks); return out; };
      await w.bs('go', { to: 'pipeline' });
      const needsNote = pageBlocks(await w.bs('screen', { width: 1280, height: 800 })).find((x) => x.id === 'runpod-check');
      check('and the page says so too, with a button to RunPod\'s settings and the limit asked for right there', needsPage.ok && needsNote?.actions?.[0]?.command === 'runpod.connect.show' && needsNote.actions[0].label === 'Open RunPod settings' && pageBlocks(await w.bs('screen', { width: 1280, height: 800 })).some((x) => x.id === 'runpod-check-limit' && x.kind === 'form'), needsNote);
      const rpApp = await w.go('runpod.screen', { width: 1280, height: 800 }).catch(() => null);
      check('no key: the Connect screen was not opened by itself (RunPod opens on its tabs)', !rpApp || rpApp.ok === false || !/connect/i.test(String(rpApp.view ?? rpApp.section ?? '')), rpApp && { ok: rpApp.ok, view: rpApp.view, section: rpApp.section });
      check('a step sent meanwhile runs on the VPS', await (async () => { const x = await w.step('run', job(2)); const ok = x.ok && x.run.where === 'vps'; await w.step('ended', { build: B, step: S[2], state: 'done', exitCode: 0 }); return ok; })());
      const saved = await w.go('runpod.connect.save', { key: RP_KEY });
      check('(the RunPod key is put in through the RunPod app)', saved.ok && saved.done !== false, saved);
      const noLimit = await w.bs('slots.runpod', { confirm: true, by: 'brett' });
      check('the key in but no most-per-day limit: it asks for the number and starts nothing', noLimit.ok && noLimit.asks === 'mostPerDay' && /set the most per day to/.test(noLimit.said) && noLimit.switch.where === 'vps' && rp.made.length === 0, noLimit);
      await w.bs('slots.day-limit', { value: 5, by: 'brett' });
      const waitsKeys = await w.step('slots');
      check('the limit set: the check goes on by itself and asks the pipeline for its next step\'s keys (the switch is still on the VPS)', waitsKeys.ok && waitsKeys.check === 'wants-keys' && waitsKeys.switch === 'runpod' && (await w.bs('slots.which')).switch.where === 'vps', waitsKeys);
      // the RunPod app has no most-per-hour limit yet: the check pod is not started, and the check fails there
      const lentStep = await wait(2, { attempt: 2 });
      check('the next step brings its keys, and itself runs on the VPS', lentStep.ok && lentStep.run.where === 'vps' && lentStep.run.runBy === 'host', lentStep);
      await w.step('ended', { build: B, step: S[2], state: 'done', exitCode: 0 });
      check('with no most-per-hour limit on the RunPod app the check fails at the pod, says so, and RunPod stays off', await until(async () => { const c = (await w.bs('slots.check.show')).check; return c?.state === 'failed' && c.failedPart === 'pod' && /most-per-hour/i.test(c.parts[1].said); }) && (await w.bs('slots.which')).switch.where === 'vps' && rp.made.length === 0, (await w.bs('slots.check.show')).check);
      await w.go('runpod.connect.limit', { value: 2 });
      const heard = await w.sh.voice('check runpod') as any;
      check('"check runpod" by voice runs the same check: it waits for the keys again', heard.ok && heard.command === `${ID}.slots.check` && heard.check?.state === 'waiting' && /next step/.test(heard.said), heard);
      await w.bs('slots.runpod', { confirm: true, by: 'brett' });   // the switch turned on: RunPod goes on once it passed
      const lent2 = await wait(2, { attempt: 3 });
      await w.step('ended', { build: B, step: S[2], state: 'done', exitCode: 0 });
      const passedOk = await until(async () => (await w.bs('slots.check.show')).check?.state === 'passed');
      const cv = (await w.bs('slots.check.show')).check;
      check('the check passed: one small build pod ran one tiny step, its branch came back and was deleted, the pod stopped', lent2.ok && passedOk && cv.parts.every((x: any) => x.state === 'passed') && rp.made.length === 1 && rp.made[0].cpu?.vcpuCount === 2 && rp.pods[0].status === 'EXITED' && gh.branches.size === 0 && gh.seen.some((x) => x.startsWith('DELETE ')), cv?.parts?.map((x: any) => [x.id, x.state, x.said]));
      const checkStart = runnerOf(rp.pods[0].id).starts[0] ?? {};
      check('the check step went to the pod\'s runner with the step\'s own keys, and GitHub was asked with the step\'s GitHub key', same(checkStart.secrets, keys) && gh.seen.every((x) => x.endsWith(`Bearer ${GH_KEY}`)), gh.seen);
      check('RunPod is on now, and says when it was last checked', (await w.bs('slots.which')).switch.where === 'runpod' && /^Last checked .* UTC: passed\.$/.test(cv.lastChecked), cv.lastChecked);
      const shown = pageBlocks(await w.bs('screen', { width: 1280, height: 800 }));
      check('the page shows each part of the check in plain words, with the price', ((it: any[]) => it.length === 9 && it.slice(0, 7).every((x) => x.chip?.label === 'Passed' && x.value.length > 10) && /an hour/.test(it.find((x) => x.label === 'The check pod costs')?.value ?? '') && /^Last checked/.test(it.find((x) => x.label === 'Last checked')?.value ?? ''))(shown.find((x) => x.id === 'runpod-check-parts')?.items ?? []), shown.find((x) => x.id === 'runpod-check-parts'));
      check('no key is kept by the check', !(await everything()).includes(CLAUDE_KEY) && /runpod-check/.test(await everything()));
      // the image changed to one RunPod cannot pull: RunPod goes back to the VPS, is checked again, and fails there
      const madeBefore = rp.made.length;
      await w.go(`${ID}.settings.set`, { key: 'pods.image', value: 'ghcr.io/mossesx/not-pullable:1' });
      const afterImage = await w.step('slots');
      check('the image changed with RunPod on: back to the VPS, and the check asks for the next step\'s keys again', afterImage.ok && afterImage.check === 'wants-keys' && afterImage.on === 'vps' && (await w.bs('slots.which')).switch.where === 'vps' && (await w.bs('slots.check.show')).check.reason === 'the build pod image changed', afterImage);
      await wait(2, { attempt: 8 });
      await w.step('ended', { build: B, step: S[2], state: 'done', exitCode: 0 });
      check('the image cannot be pulled: the check fails at the runner, says so, the pod is stopped and RunPod stays off', await until(async () => (await w.bs('slots.check.show')).check?.state === 'failed') && await (async () => { const c = (await w.bs('slots.check.show')).check; return c.failedPart === 'runner' && /could not be pulled/.test(c.parts[2].said) && /Build pod image/.test(c.todo) && rp.made.length === madeBefore + 1 && rp.pods.every((x) => x.status === 'EXITED') && (await w.bs('slots.which')).switch.where === 'vps'; })(), (await w.bs('slots.check.show')).check);
      await w.go(`${ID}.settings.reset`, { key: 'pods.image' });
      const backOn = await w.bs('slots.runpod', { confirm: true, by: 'brett' });
      check('back on the image that passed, RunPod is turned on at once: no new check', backOn.ok && backOn.switch.where === 'runpod' && rp.made.length === madeBefore + 1, backOn);
      await w.bs('go', { to: 'builds' });
      rp.made.length = 0;   // the check pods are counted apart from the pool's pods below
      rp.pods.length = 0;

      /* ---- RunPod slots on: what is in the way says so, and the step waits */
      const noKeys = await w.step('run', job(2));
      check('a step for a build pod with no keys of its own is refused, and nothing starts', noKeys.ok === false && noKeys.code === 'invalid' && /CLAUDE_CODE_OAUTH_TOKEN/.test(noKeys.message) && rp.made.length === 0, noKeys);
      await w.bs('slots.day-limit', { value: 0, by: 'brett' });
      const w1 = await wait(2, { attempt: 4 });
      check('no most-per-day limit: the step waits and says to set it', w1.ok && w1.run.state === 'back' && w1.run.backInLine && /no most-per-day limit is set/i.test(w1.run.why) && rp.made.length === 0, w1);
      check('and the slots answer says why a step waits', await (async () => { const x = await w.step('slots'); return x.ok && x.waits === true && x.waitsCode === 'no_day_limit' && /most-per-day/.test(x.why) && x.switch === 'runpod' && x.top === null; })());
      await w.bs('slots.day-limit', { value: 5, by: 'brett' });
      rp.balance = 0;
      const w4 = await wait(2, { attempt: 5 });
      check('no credit: it says so and waits', w4.ok && w4.run.state === 'back' && /no credit/i.test(w4.run.why) && rp.made.length === 0, w4);
      rp.balance = 40;
      rp.down = true;
      const w5 = await wait(2, { attempt: 6 });
      check('RunPod not answering: it says so and waits', w5.ok && w5.run.state === 'back' && /not answering/i.test(w5.run.why) && rp.made.length === 0, w5);
      check('a step that waits is reported as to do again, never done or failed', [w1, w4, w5].every((x) => x.run.report?.status === 'todo' && x.run.done === false));

      /* ---- the fallback: RunPod down and "use the VPS when RunPod is down" on */
      await w.bs('slots.fallback', { on: true, by: 'brett' });
      const fb = await wait(2, { attempt: 7 });
      check('with the fallback on and RunPod down the step runs on the VPS', fb.ok && fb.run.state === 'running' && fb.run.where === 'vps' && fb.run.runBy === 'host' && rp.made.length === 0, fb);
      const fbSlots = await w.step('slots');
      check('and the slots are the VPS\'s while it lasts', fbSlots.ok && fbSlots.on === 'vps' && fbSlots.usingVps === true && fbSlots.switch === 'runpod', fbSlots);
      await w.step('ended', { build: B, step: S[2], state: 'done', exitCode: 0 });
      rp.down = false;
      await w.bs('slots.fallback', { on: false, by: 'brett' });

      /* ---- the switch on, RunPod there: the step is sent to a build pod */
      const r3 = await wait(3);
      check('with RunPod slots on the step is sent to a build pod', r3.ok && r3.run.state === 'running' && r3.run.where === 'runpod' && r3.run.runBy === 'console' && !!r3.run.pod && rp.made.length === 1, r3);
      const pod1 = rp.made[0];
      check('the pod is made from the image of the one setting, with the runner\'s port and a key of its own',
        pod1.image === `${image.name}:${image.stableTag}` && same(pod1.ports, ['7300/http']) && /^[0-9a-f]{48}$/.test(pod1.env?.AXF_POD_TOKEN ?? '') && pod1.cpu?.id === 'cpu5c' && !('registry' in pod1) && !('registryAuth' in pod1), { ...pod1, env: Object.keys(pod1.env ?? {}) });
      const podId = r3.run.pod as string;
      const started = await until(() => runnerOf(podId).starts.length === 1);
      const sent = runnerOf(podId).starts[0] ?? {};
      check('the pod\'s runner is sent the step: its repo, branch, brief, model and its own keys',
        started && sent.repo === 'https://github.com/MossesX/AmberX-AXF.git' && sent.branch === 'claude/pods-step-4' && sent.step === 'Do step 4.' && sent.model === 'opus' && same(sent.secrets, keys), { ...sent, secrets: Object.keys(sent.secrets ?? {}) });
      check('every call to the runner carries the pod\'s key from the secret store, and no other', same([...runnerOf(podId).bearers], [`Bearer ${pod1.env.AXF_POD_TOKEN}`]));
      check('where it runs is written on the step, with the pod', await (async () => { const pl = (await w.bs('plan', { id: B })).plan.steps[3].place; return pl?.where === 'runpod' && pl.pod === podId; })());
      const slotsNow = await w.bs('pipeline.slots');
      check('the step slots say where each step runs', slotsNow.ok && typeof slotsNow.slots.total === 'number', slotsNow.slots);
      const pods1 = await w.bs('pipeline.pods');
      check('the read command lists the build pods: the pod, its slots, its step and its price', pods1.ok && pods1.pods.length === 1 && pods1.pods[0].id === podId && pods1.pods[0].busy === 1 && pods1.pods[0].perHour === 0.24 && pods1.pods[0].slots >= 1 && pods1.image === `${image.name}:${image.stableTag}` && /build pod/.test(pods1.said), pods1);
      const said = await w.sh.voice('show the build pods') as any;
      check('and it is reached by voice', said.ok && Array.isArray(said.pods) && said.pods.length === 1, said);
      const rpSlots = await w.step('slots');
      check('on RunPod the slots answer comes from the power, with no fixed top', rpSlots.ok && rpSlots.on === 'runpod' && rpSlots.from === 'power' && rpSlots.top === null && rpSlots.atOnce >= 1 && /no fixed top/.test(rpSlots.said), rpSlots);
      await until(async () => (await w.step('follow', { build: B, step: S[3] })).lines?.length >= 3);
      const f3 = await w.step('follow', { build: B, step: S[3] });
      check('follow answers the pod step\'s log lines, and where to read on from', f3.ok && f3.run.state === 'running' && f3.lines.includes('working') && f3.next === f3.lines.length, f3);
      check('a key the step printed is blacked out of its log', f3.lines.some((l: string) => /the step said its key: \[hidden\]/.test(l)) && !JSON.stringify(f3).includes(GH_KEY));
      // a second step, with other keys, on the same pod: each gets its own and only its own
      const r4 = await wait(4, { keys: { CLAUDE_CODE_OAUTH_TOKEN: OTHER_KEY, GITHUB_TOKEN: GH_KEY } });
      await until(() => runnerOf(podId).starts.length === 2);
      check('a second step goes on the same pod (no second pod), and is sent its own keys only', r4.ok && r4.run.pod === podId && rp.made.length === 1 && runnerOf(podId).starts[1]?.secrets?.CLAUDE_CODE_OAUTH_TOKEN === OTHER_KEY && !JSON.stringify(runnerOf(podId).starts[0]).includes(OTHER_KEY) && !JSON.stringify(runnerOf(podId).starts[1]).includes(CLAUDE_KEY));

      /* ---- the screens show the real switch and slot numbers: the switch, the Orchestrator's slots, the slots dialog
       * and the Power tab, with two steps on a build pod (RunPod slots on, most per day $5) */
      {
        const deep = (blocks: any[]): any[] => (blocks ?? []).flatMap((b: any) => [b, ...deep(b.blocks ?? []), ...deep(b.detail ?? [])]);
        const find = (p: any, kind: string, id: string) => deep([...(p.blocks ?? []), ...(p.dialog?.blocks ?? [])]).find((b: any) => b.kind === kind && b.id === id);
        const fact = (b: any, label: string) => (b?.items ?? []).find((x: any) => x.label === label)?.value as string | undefined;
        const page = async () => (await w.bs('screen', { width: 1400 }));
        // the pipeline says the two steps on the pod are running, as it does for every step it starts
        await w.bs('pipeline.report', { id: B, steps: [{ id: S[3], status: 'running' }, { id: S[4], status: 'running' }] });
        const which = await w.bs('slots.which');
        const st = which.switch;
        check('slots.which answers the real switch: RunPod on, the build pod, its price an hour and the two steps on RunPod',
          which.ok && st.where === 'runpod' && st.pods === 1 && st.perHourNow === 0.24 && st.running.runpod === 2 && st.today.set && st.mostPerDay === 5 && st.waiting === false, st);
        await w.bs('go', { to: 'builds' });
        let p = await page();
        const swFacts = find(p, 'facts', 'slots-switch-facts');
        check('the switch over the Orchestrator\'s slots shows the same: RunPod, the pod, the price right now and the steps on each side',
          !!swFacts && /RunPod slots/.test(fact(swFacts, 'On now') ?? '') && new RegExp(`${st.slots} slots? on 1 build pod`).test(fact(swFacts, 'Slots') ?? '') && /\$0\.24 an hour/.test(fact(swFacts, 'Cost an hour while building') ?? '') && /0 steps on the VPS, 2 on RunPod/.test(fact(swFacts, 'Running now') ?? '') && /\$5 a day/.test(fact(swFacts, 'Most per day') ?? ''), swFacts?.items);
        const badges = find(p, 'badges', 'slots');
        const busy = (badges?.items ?? []).filter((b: any) => b.ticker);
        check('the Orchestrator\'s slots are the slot limit\'s number, and each step in one says it runs on RunPod on its pod',
          badges?.items.length === st.slots && busy.length === 2 && busy.every((b: any) => /runs on RunPod/.test(b.ticker) && b.ticker.includes(r3.run.podName || podId)), badges?.items.map((b: any) => b.ticker ?? b.text));
        const limNote = find(p, 'section', 'slot-limit');
        check('the step slots control is handed the pipeline\'s limiter: it shows the worked-out number, not "set by hand"', !!limNote && !/set by hand/.test(JSON.stringify(limNote)), limNote);
        const lim = await w.bs('slots.limit');
        check('slots.limit answers: the number the pipeline runs by, on RunPod, with why', lim.ok && lim.limit.on === 'runpod' && lim.limit.limit === st.slots && typeof lim.limit.why === 'string' && lim.limit.why.length > 0 && /no fixed top/i.test(lim.said), lim);
        check('and it is heard by voice', await (async () => { const v: any = await w.sh.voice('what is the slot limit and why'); return v.ok && v.limit?.limit === st.slots; })());
        check('and the pipeline\'s own slots answer has the same number', (await w.step('slots')).atOnce === st.slots);
        await w.bs('slots', { slot: 1 });
        p = await page();
        const nums = find(p, 'facts', 'slots-numbers');
        check('the slots dialog shows the same numbers: RunPod with its pod, the price an hour, spent today and the steps on each side',
          p.dialog?.id === 'slots' && find(p, 'grid', 'slots').rows.length === st.slots && /RunPod, 1 build pod/.test(fact(nums, 'Slots are on') ?? '') && /\$0\.24 an hour right now/.test(fact(nums, 'Cost an hour') ?? '') && /of \$5 \(UTC day\)/.test(fact(nums, 'Spent today') ?? '') && /0 steps on the VPS, 2 on RunPod/.test(fact(nums, 'Running now') ?? '') && new RegExp(`^${st.slots} slots?, automatic`).test(fact(nums, 'How many') ?? ''), nums?.items);
        const row1 = find(p, 'grid', 'slots').rows[0];
        check('a slot in use in the dialog says it runs on RunPod, on its build pod', /RunPod/.test(fact(deep(row1.detail).find((b: any) => b.kind === 'facts'), 'Runs on') ?? '') && (fact(deep(row1.detail).find((b: any) => b.kind === 'facts'), 'Runs on') ?? '').includes(r3.run.podName || podId), row1.detail);
        const free = find(p, 'grid', 'slots').rows.find((r: any) => /is free/.test(JSON.stringify(r.detail)));
        check('a free slot in the dialog says the next step goes to RunPod', !free || /on RunPod/.test(JSON.stringify(free.detail)), free?.detail);
        await w.bs('dialog.close');
        const power = async () => find(await w.go('runpod.power.view', { width: 1400 }), 'facts', 'slot-facts');
        let pf = await power();
        check('the Power tab shows the same side as the switch: slots are on RunPod, and the same two steps running', fact(pf, 'Slots are on') === 'RunPod' && /^2 of /.test(fact(pf, 'Steps running now') ?? ''), pf?.items);
        check('slots.which says at its top which side new steps go to, for the Power tab', which.side === 'runpod', which.side);

        /* one setting: his own number set in Build Studio is the Power tab's number and the limiter's */
        const own = await w.bs('slots.limit.set', { value: 3, by: 'brett' });
        pf = await power();
        check('slots.limit.set to 3: the limiter runs by 3, your own number', own.ok && own.limit.mode === 'own' && own.limit.limit === 3 && (await w.step('slots')).atOnce === 3, own);
        check('and the Power tab\'s own number is the same setting: 3, your own number', fact(pf, 'Slot limit') === '3' && fact(pf, 'How it is set') === 'Your own number', pf?.items);
        await w.bs('go', { to: 'builds' });
        p = await page();
        check('and the Orchestrator shows 3 slots, your number, with the switch saying 3', find(p, 'badges', 'slots')?.items.length === 3 && (await w.bs('slots.which')).switch.slots === 3, [find(p, 'badges', 'slots')?.items.length, (await w.bs('slots.which')).switch.slots]);
        const auto = await w.bs('slots.limit.automatic', { by: 'brett' });
        pf = await power();
        check('back to automatic in Build Studio: the Power tab is automatic again too', auto.ok && auto.limit.mode === 'automatic' && fact(pf, 'How it is set') === 'Automatic' && (await w.step('slots')).atOnce === st.slots, [auto.limit, pf?.items]);

        /* the phone notice: the day's limit reached goes out once */
        const rowPath = 'tables/state/slots-day.json';
        const day = await ownerStore(data2, OWNER).value(rowPath, null) as any;
        check('(the day\'s spending on build pods is a row of Build Studio\'s state on axHub)', day && typeof day.day === 'string', day);
        await ownerStore(data2, OWNER).set(rowPath, { ...day, base: 0, spent: 6, noticed: false });
        const tells = async () => ((await w.go('phone-connect.notices', { kind: 'note' })).notices ?? []).filter((n: any) => /slots-day-limit/.test(n.key));
        const hit1 = await wait(5);
        const hit2 = await wait(5);
        const told = await tells();
        check('the most per day reached: new steps wait and say so', hit1.ok && hit1.run.state === 'back' && /most-per-day limit is reached/i.test(hit1.run.why) && hit2.run.state === 'back', hit1);
        check('the phone is told once through Phone Connect, whoever asks and however many steps wait', told.length === 1 && /limit for today is reached/i.test(told[0].title) && /\$5/.test(told[0].title), told);
        const stDay = (await w.bs('slots.which')).switch;
        check('and the switch says it is reached and the phone was told', stDay.today.reached && stDay.today.noticed && stDay.waiting && stDay.code === 'day_limit', stDay.today);
        await w.bs('slots', {});
        p = await page();
        check('the slots dialog says why new steps wait: the most per day is reached', /most per day is reached/i.test(find(p, 'note', 'slots-wait')?.title ?? '') && /Reached/.test(JSON.stringify(find(p, 'facts', 'slots-numbers'))), find(p, 'note', 'slots-wait'));
        await w.bs('dialog.close');
        await w.bs('slots.day-limit', { value: 50, by: 'brett' });
        check('(a higher most per day lets steps start again)', (await w.bs('slots.which')).switch.waiting === false);
        check('and no second notice went out', (await tells()).length === 1);
      }

      /* ---- a console restart in the middle of a pod step */
      const before = runnerOf(podId).starts.length;
      await w.ld.unload(ID);
      await w.ld.unload('runpod');
      await w.ld.unload('phone-connect');
      check('stopping the console leaves the step running on its pod', runnerOf(podId).steps.get(sent.id)?.ended === false && rp.pods[0].status === 'RUNNING');
      w = await boot();
      check('the console comes up again', w.ok, w.why);
      const back3 = await until(async () => { const f = await w.step('follow', { build: B, step: S[3] }); return f.ok && f.run.state === 'running' && f.run.where === 'runpod'; });
      check('after the restart the running pod step is picked up again: still running, on the same pod, not started a second time', back3 && runnerOf(podId).starts.length === before && (await w.step('follow', { build: B, step: S[3] })).run.pod === podId);
      // it ends on the pod: the runner says done with a commit and what it used
      const st3 = runnerOf(podId).steps.get(sent.id);
      Object.assign(st3, { state: 'done', ended: true, commit: 'abc123def4567890', usage: runnerOf(podId).usage });
      const done3 = await until(async () => (await w.step('follow', { build: B, step: S[3] })).run.over === true);
      const f3b = await w.step('follow', { build: B, step: S[3] });
      check('when the pod says done, with a commit, the step is done and says what to report', done3 && f3b.run.state === 'done' && f3b.run.commit === 'abc123def4567890' && f3b.report?.status === 'done' && /RunPod/.test(f3b.report.result), f3b);
      await until(async () => (await usage()).measurements.some((x: any) => x.step === S[3]));
      const m3 = (await usage()).measurements.find((x: any) => x.step === S[3]);
      check('a pod step\'s measurement is what its runner reported, with the model, the pod and the machine', !!m3 && m3.where === 'pod' && m3.pod === podId && m3.model === 'opus' && m3.cpuCores === 1.4 && m3.cpuPeak === 3.9 && m3.memGb === 2.1 && m3.seconds === 812.4 && same(m3.machine, { cores: 8, memGb: 16 }) && m3.ended === 'done', m3);
      check('the runner forgot the finished step and the pod keeps its other one', !runnerOf(podId).steps.has(sent.id) && runnerOf(podId).steps.size === 1);

      /* ---- stop, a runner that reports no usage, a pod that dies */
      const stop4 = await w.step('stop', { build: B, step: S[4] });
      await until(async () => (await w.step('follow', { build: B, step: S[4] })).run.over === true);
      const f4 = await w.step('follow', { build: B, step: S[4] });
      check('stop ends a step on its pod: stopped, back to do, never done', stop4.ok && stop4.stopped === true && f4.run.state === 'stopped' && f4.report?.status === 'todo', f4);
      runnerOf(podId).usage = null;
      const r5 = await wait(5);
      await until(() => [...runnerOf(podId).steps.values()].some((x) => x.branch === 'claude/pods-step-6'));
      const st5 = [...runnerOf(podId).steps.values()].find((x) => x.branch === 'claude/pods-step-6');
      Object.assign(st5 ?? {}, { state: 'failed', ended: true, why: 'The run ended with code 1.' });
      await until(async () => (await w.step('follow', { build: B, step: S[5] })).run.over === true);
      await until(async () => ((await usage()).timeOnly ?? []).some((x: any) => x.step === S[5]));
      const m5 = ((await usage()).timeOnly ?? []).find((x: any) => x.step === S[5]);
      check('a pod step whose runner reported no usage keeps a time-only row, with the model, the pod and the machine', r5.ok && !!m5 && m5.timeOnly === true && m5.where === 'pod' && m5.pod === podId && m5.model === 'opus' && m5.machine?.cores === 8 && m5.ended === 'failed', m5);
      const r6 = await wait(6);
      await until(() => [...runnerOf(podId).steps.values()].some((x) => x.branch === 'claude/pods-step-7'));
      rp.pods.splice(0, 1);   // RunPod no longer has the pod
      const lost = await until(async () => (await w.step('follow', { build: B, step: S[6] })).run.over === true, 8000);
      const f6 = await w.step('follow', { build: B, step: S[6] });
      check('a pod that dies in the middle puts its step back in line: never done, to do again', r6.ok && lost && f6.run.state === 'back' && f6.run.backInLine === true && f6.report?.status === 'todo' && /back in line/.test(f6.run.why), f6);
      check('and once its step is back in line the dead pod\'s report is heard: none is left waiting', await until(async () => (await w.bs('pipeline.pods')).view.dead.length === 0 && (await w.bs('pipeline.pods')).pods.length === 0));

      /* ---- a private image: the pod is made with the registry sign-in from the secret store */
      await w.go(`${ID}.settings.set`, { key: 'pods.registryUser', value: 'MossesX' });
      await w.go(`${ID}.settings.set`, { key: 'pods.registryToken', value: REG_TOKEN });
      const r7 = await wait(6);
      check('with a registry token kept, a new pod is made with RunPod\'s registry sign-in', r7.ok && r7.run.where === 'runpod' && rp.made.length === 2 && rp.made[1].registry === 'reg1' && !('registryAuth' in rp.made[1]) && same(rp.registryBodies.map((b: any) => [b.username, b.password]), [['MossesX', REG_TOKEN]]), { made: rp.made.length, reg: rp.made[1]?.registry });
      await w.step('stop', { build: B, step: S[6] });
      await until(async () => (await w.step('follow', { build: B, step: S[6] })).run.over === true);

      /* ---- no key anywhere it does not belong */
      const kept = await everything();
      const secrets = [CLAUDE_KEY, GH_KEY, OTHER_KEY];
      check('a step\'s keys are in no row and no setting of either plugin', kept.length > 500 && secrets.every((k) => !kept.includes(k)), secrets.filter((k) => kept.includes(k)));
      check('and in no answer of any command', secrets.every((k) => !JSON.stringify(answers).includes(k)) && !JSON.stringify(answers).includes(pod1.env.AXF_POD_TOKEN) && !JSON.stringify(answers).includes(REG_TOKEN));
      check('the pods\' own key is kept only as the secret setting, never in a row of the pool or of a run', kept.split('\n').filter((l) => l.includes(pod1.env.AXF_POD_TOKEN)).every((l) => /settings/.test(l.split(' ')[0]!)), kept.split('\n').filter((l) => l.includes(pod1.env.AXF_POD_TOKEN)).map((l) => l.split(' ')[0]));
      check('the registry token went to RunPod and is kept only as the secret setting', kept.split('\n').filter((l) => l.includes(REG_TOKEN)).every((l) => /settings/.test(l.split(' ')[0]!)));
      const settingsShown = await w.go(`${ID}.settings`, { quiet: true });
      check('the settings list never shows a secret', !JSON.stringify(settingsShown).includes(pod1.env.AXF_POD_TOKEN) && !JSON.stringify(settingsShown).includes(REG_TOKEN));

      /* ---- the RunPod app not there: nothing breaks */
      await w.ld.unload('runpod');
      const alone = await w.step('slots');
      const alonePods = await w.bs('pipeline.pods');
      const aloneRun = await wait(6);
      check('with the RunPod app gone the commands still answer: the step slots set by hand hold, and a step still goes on the pod that is up',
        alone.ok && alone.from === 'setting' && alone.atOnce === 6 && alonePods.ok && alonePods.pods.length === 1 && aloneRun.ok && aloneRun.run.state === 'running' && aloneRun.run.where === 'runpod', [alone, aloneRun]);
      await w.step('stop', { build: B, step: S[6] });
      await until(async () => (await w.step('follow', { build: B, step: S[6] })).run.over === true);
      // the pod fills up, so the next step needs a new one: RunPod cannot be asked, and it says so and waits
      const full = (await w.bs('pipeline.pods')).pods[0].slots as number;
      for (let i = 0; i < full; i++) await wait(i);
      const aloneWait = await wait(full);
      check('and a step that needs a new pod waits, saying RunPod is not answering', aloneWait.ok && aloneWait.run.state === 'back' && /not answering/i.test(aloneWait.run.why), aloneWait);
      await w.ld.unload(ID);
    } finally {
      clearInterval(alive);
      (globalThis as any).fetch = realFetch;
    }
  }

  const uninstalled = await apps.uninstall('devconsole');
  await apps.idle();
  await loader.idle();
  check('uninstalling the app removes every command, phrase and nav entry of it', uninstalled.ok && shell.commands(ID).length === 0 && shell.match('show the plans')?.command !== `${ID}.plans` && loader.nav().every((n) => n.plugin !== ID), uninstalled);
  check('and every row and setting it ever saved', (await keysOf(OWNER)).length === 0, await keysOf(OWNER));
  const left = await loader.leftovers(ID);
  check('nothing of it is left', left.clean, left);
  apps.dispose();
  loader.dispose();

  console.log(`build-studio: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); proc.exit(1); });
