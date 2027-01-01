/**
 * Build Studio's screen tests, Plan detail: an open plan's editor (name, notes, type, app, priority, model, the kind of build).
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/plan-detail.test.ts
 *
 * Its checks are phases of the one walk through the screen (screen/test-setup.ts, SEQUENCE); screen.test.ts runs them
 * with all the others. Run by itself, the walk runs up to its last phase and only its own checks are counted.
 *
 * Fails when an open plan is not its three containers (details folded under its title, the steps open with their
 * count, New step folded), a header opens or closes more than its own container, a container does not keep how he
 * left it through a live update, an open plan has no editor, a field is not saved when it is left, or the kind of build is not picked with a tap.
 *
 * And (build p-7955f404) when the plan's or the build's page still has a section of its own for the splitter's pieces,
 * a plan step does not have its pieces set in under it (a piece covering two stands under the first, named under the
 * other; one step with one piece; a stopped and a landed build with how each ended), the pieces line is missing or does
 * not count live, a live update or a new drawing folds what was open, a step that moved is not greyed with "Moved to the
 * sub build" and why with a tap that opens the sub build, a parent that landed says just Landed or does not list its sub
 * build (waiting, running, failed, landed) under the fold line, a sub build's page does not start with the build it came
 * from, the step that failed and each try (or offers to queue it when it is not waiting), or a try has no line.
 */
import { pageProblems } from '../../../../../framework/core/engines/page';
import { ID, isMain, type Phases } from './test-setup';
import { liveOf, defaultView, setContainer } from './shared';
import { foldPieces } from './steps';
import { itemDetail } from './plan-detail';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const phases: Phases = {
  'editor': async (h) => {
    const { check, run, page, block, tap, sound } = h;
    const { made } = h.s;
    let p: any;
    p = await page();
    sound(p, 'plans, one open');
    const rowOf = (pg: any) => block(pg, 'grid', 'plans').rows.find((r: any) => r.id === made.plan.id);
    let row = rowOf(p);
    const boxes = (r: any) => r.detail.filter((b: any) => b.kind === 'section' && b.fold);
    const box = (r: any, id: string) => boxes(r).find((b: any) => b.id === id);
    const folds = (r: any) => boxes(r).map((b: any) => `${b.id}:${b.folded ? 'closed' : 'open'}`).join();

    /* ---------------------------------------------------------------- an open plan is three containers, one under the other */
    check('an open plan is three containers in order: its details, its steps, the new step', row?.open === true && boxes(row).map((b: any) => b.id).join() === 'plan-details,steps,step-new' && row.detail.slice(0, 3).map((b: any) => b.id).join() === 'plan-details,steps,step-new', row?.detail?.map((b: any) => `${b.kind}:${b.id}`));
    check('the details are folded and the header is the plan\'s title; the steps are open with how many; New step is folded', folds(row) === 'plan-details:closed,steps:open,step-new:closed' && box(row, 'plan-details').title === made.plan.title && box(row, 'steps').title === 'Steps: none yet' && box(row, 'step-new').title === 'New step', boxes(row).map((b: any) => [b.id, b.title, b.folded, b.badge]));
    const details = box(row, 'plan-details');
    check('the details hold everything above the steps: the editor and the kind of build', details.blocks.map((b: any) => b.id).join() === 'plan,plan-kind' && !row.detail.some((b: any) => b.kind === 'form' && b.id === 'plan'), details.blocks.map((b: any) => b.id));
    check('New step holds the new step line, and the steps container does not', box(row, 'step-new').blocks.map((b: any) => b.id).join() === 'step-add' && box(row, 'steps').blocks.map((b: any) => b.id).join() === 'steps');
    await tap(details.fold);
    row = rowOf(await page());
    check('a press on the details\' header opens them only; the steps and New step stay as they were', folds(row) === 'plan-details:open,steps:open,step-new:closed', folds(row));
    await tap(box(row, 'steps').fold);
    row = rowOf(await page());
    check('a press on the steps\' header closes them only', folds(row) === 'plan-details:open,steps:closed,step-new:closed', folds(row));
    await tap(box(row, 'steps').fold);
    await tap(box(row, 'step-new').fold);
    row = rowOf(await page());
    check('and New step opens by itself', folds(row) === 'plan-details:open,steps:open,step-new:open', folds(row));
    await tap(box(row, 'step-new').fold);
    const shut = folds(rowOf(await page()));
    await tap(box(rowOf(h.lastPage), 'step-new').fold);
    row = rowOf(await page());
    check('a second press on a header opens what the first closed', shut === 'plan-details:open,steps:open,step-new:closed' && folds(row) === 'plan-details:open,steps:open,step-new:open', [shut, folds(row)]);
    const stale = await tap(box(row, 'step-new').fold);
    const again = await tap(box(row, 'step-new').fold);
    check('a press says which way it goes, so the same press twice (a double tap, a slow page) does not flip it back', stale.open === false && again.open === false);
    await tap(box(rowOf(await page()), 'step-new').fold);
    await page(); await page(h.PHONE); p = await page();
    check('the page read again (a live update, a phone\'s width) leaves every container as he left it', folds(rowOf(p)) === 'plan-details:open,steps:open,step-new:open', folds(rowOf(p)));
    const byAgent = await run('fold', { part: 'details', id: made.plan.id, by: 'agent' });
    check('a command that names who asked never opens or closes a container', byAgent.ok && byAgent.open === true && folds(rowOf(await page())) === 'plan-details:open,steps:open,step-new:open', byAgent);
    const said = await h.say('build studio close the new step line');
    const said2 = await h.say('unfold the new step line');
    check('by voice a container is opened and closed by name', said.ok && said.open === false && said2.ok && said2.open === true && folds(rowOf(await page())) === 'plan-details:open,steps:open,step-new:open', [said, said2]);

    /* ---------------------------------------------------------------- the details: every field saves as it did */
    row = rowOf(await page());
    const editor = box(row, 'plan-details').blocks.find((b: any) => b.kind === 'form' && b.id === 'plan');
    check('the editor has the name, notes, type, app, priority and model, each saved when it is left', ['title', 'notes', 'type', 'app', 'priority', 'model'].every((id) => editor.fields.find((f: any) => f.id === id)?.save?.command === `${ID}.plan.edit`), editor.fields.map((f: any) => f.id));
    const renamed = await tap(editor.fields.find((f: any) => f.id === 'title').save, { title: 'Fix the queue crash' });
    check('a tap away from the name saves it', renamed.ok && renamed.plan.title === 'Fix the queue crash', renamed);
    row = rowOf(await page());
    check('the details\' header follows the name, and the container stays open', box(row, 'plan-details').title === 'Fix the queue crash' && box(row, 'plan-details').folded === false, box(row, 'plan-details').title);
    await tap(editor.fields.find((f: any) => f.id === 'priority').save, { priority: 'P1' });
    const kind = box(row, 'plan-details').blocks.find((b: any) => b.kind === 'toolbar' && b.id === 'plan-kind');
    const scoped = await tap(kind.groups[0].items.find((i: any) => i.id === 'scope-ui'));
    check('the kind of build is picked with a tap', scoped.ok && scoped.plan.scopes.join() === 'ui', scoped.plan?.scopes);
    // folded again for the next phases, as a plan opens
    await tap(box(rowOf(await page()), 'plan-details').fold);
    await tap(box(rowOf(await page()), 'step-new').fold);
    check('the details and New step fold again', folds(rowOf(await page())) === 'plan-details:closed,steps:open,step-new:closed');
    pagePieces(check);
  },
};

/* ================================================================== the page: pieces, moved steps, sub builds, tries (p-7955f404) */

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Every block of an open plan's page: inside sections and containers, and the open rows of a grid. */
function blocksIn(bs: any[]): any[] {
  const out: any[] = [];
  const walk = (list: any[]) => { for (const b of list ?? []) { out.push(b); if (b.kind === 'section') walk(b.blocks); if (b.kind === 'grid') for (const r of b.rows) walk(r.detail ?? []); } };
  walk(bs);
  return out;
}
const find = (bs: any[], kind: string, id: string) => blocksIn(bs).find((b) => b.kind === kind && b.id === id);

function pagePieces(check: (name: string, ok: unknown, detail?: unknown) => void): void {
  let n = 0;
  const at = Date.parse('2027-01-01T10:00:00Z');
  const draw = (items: any[], narrow = false, live = liveOf({ n: ++n } as any)): any => ({ ctx: {} as any, doc: { rev: 1, items } as any, live, view: defaultView(), narrow, at, lock: undefined, apps: [] });
  const page = (d: any, it: any, where = 'builds') => itemDetail(d, it, where as any);
  const valid = (blocks: any[]) => pageProblems({ kind: 'page', screen: 'build-studio', title: 't', address: 'view:x', blocks });
  const plan = (k: number, extra: any = {}) => Array.from({ length: k }, (_, i) => ({ id: `q${i + 1}`, title: `Plan step ${i + 1}`, text: '', status: 'done', ...(extra[`q${i + 1}`] ?? {}) }));
  const piece = (id: string, covers: string[], extra: any = {}) => ({ id, title: `Piece ${id}`, text: '', covers, status: 'todo', minutes: 10, after: [], ...extra });
  const steps = (bs: any[]) => find(bs, 'grid', 'steps');
  const ids = (g: any) => g.rows.map((r: any) => r.id);
  const rowOf = (g: any, id: string) => g.rows.find((r: any) => r.id === id);
  const lineOf = (bs: any[], id: string) => find(bs, 'note', `pieces-line-${id}`)?.text;
  const none = (bs: any[]) => !blocksIn(bs).some((b) => b.id === 'build-steps');

  /* ---------------------------------------------------------------- pieces under the plan steps, no section of their own */
  const two: any = { id: 'p-pg-1', kind: 'plan', title: 'Pieces build', status: 'building', startedAt: '2027-01-01T09:00:00Z', steps: plan(3, { q1: { status: 'todo' }, q2: { status: 'todo' }, q3: { status: 'todo' } }), buildSteps: [
    piece('a', ['q2', 'q1'], { status: 'running', minutes: 20 }), piece('b', ['q2'], { after: ['a'] }), piece('c', ['q3'], { status: 'done' }), piece('shape', [], { status: 'done' }),
  ] };
  for (const narrow of [false, true]) {
    const where = narrow ? 'on a phone' : 'wide';
    const d = draw([two], narrow);
    const bs = page(d, two);
    check(`page, ${where}: a page@1 document, and the pieces have no section of their own`, valid(bs).length === 0 && none(bs), valid(bs));
    const g = steps(bs);
    check(`page, ${where}: each plan step has its pieces set in under it, "Getting ready" on top; a piece that covers two stands under the first and is named under the other`,
      same(ids(g), ['getting-ready', 'piece-getting-ready-shape', 'q1', 'piece-q1-a', 'q2', 'piece-q2-b', 'named-q2-a', 'q3', 'piece-q3-c']), ids(g));
    check(`page, ${where}: every row has one cell per column`, g.rows.every((r: any) => r.cells.length === (narrow ? 2 : 3)), g.rows.map((r: any) => r.cells.length));
    check(`page, ${where}: the pieces line is on the page, counting each piece once`, lineOf(bs, two.id) === '3 plan steps, 4 pieces: 2 done, 1 running, 1 to go' && g.count === lineOf(bs, two.id), lineOf(bs, two.id));
    check(`page, ${where}: a plan step has its count and arrow, and is ticked off when all of its pieces are done`, /^▾ 0 of 1 piece done/.test(rowOf(g, 'q1').cells[0].sub) && /^▾ ✓ 1 of 1 piece done/.test(rowOf(g, 'q3').cells[0].sub) && rowOf(g, 'q3').pieces.ticked === true, [rowOf(g, 'q1').cells[0], rowOf(g, 'q3').cells[0]]);
    check(`page, ${where}: piece rows are read only (no open, edit or move)`, g.rows.filter((r: any) => r.kind === 'piece').every((r: any) => r.readOnly === true && !r.action && r.menu.every((m: any) => m.id === 'pieces-fold')));
  }
  {
    const plainPlan: any = { id: 'p-pg-0', kind: 'plan', title: 'Plain plan', status: 'planned', steps: plan(2, { q1: { status: 'todo' }, q2: { status: 'todo' } }) };
    const bs = page(draw([plainPlan]), plainPlan, 'plans');
    check('page: a plan with no pieces has no line and no piece rows; its steps are as they were', !find(bs, 'note', 'pieces-line-p-pg-0') && same(ids(steps(bs)), ['q1', 'q2']) && !('count' in steps(bs)) && none(bs), ids(steps(bs)));
  }
  {
    const one: any = { id: 'p-pg-2', kind: 'plan', title: 'One piece', status: 'building', steps: plan(1, { q1: { status: 'todo' } }), buildSteps: [piece('only', ['q1'], { status: 'running', minutes: 25 })] };
    const bs = page(draw([one]), one);
    check('page: a build with one step and one piece is one row under one step, one of one', same(ids(steps(bs)), ['q1', 'piece-q1-only']) && lineOf(bs, one.id) === '1 plan step, 1 piece: 0 done, 1 running, 0 to go', [ids(steps(bs)), lineOf(bs, one.id)]);
  }
  {
    const splitting: any = { id: 'p-pg-3', kind: 'plan', title: 'Being split', status: 'splitting', steps: plan(3, { q1: { status: 'todo' }, q2: { status: 'todo' }, q3: { status: 'todo' } }) };
    const d = draw([splitting]);
    const bs = page(d, splitting);
    check('page: while it is being split the line says so', lineOf(bs, splitting.id) === '3 plan steps, being split into pieces' && none(bs), lineOf(bs, splitting.id));
    splitting.status = 'building';
    splitting.buildSteps = [piece('a', ['q1']), piece('b', ['q2']), piece('c', ['q3']), piece('d', ['q3'])];
    splitting.build = { design: { made: 4 } };
    const after = page(d, splitting);
    check('page: the number is there the moment the split is done', lineOf(after, splitting.id) === '3 plan steps, 4 pieces: 0 done, 0 running, 4 to go', lineOf(after, splitting.id));
  }

  /* ---------------------------------------------------------------- stopped and landed: the kept pieces, with how each ended */
  {
    const stopped: any = { id: 'p-pg-4', kind: 'plan', title: 'Stopped build', status: 'planned', steps: plan(2, { q1: { status: 'todo' }, q2: { status: 'todo' } }),
      keptPieces: [piece('a', ['q1'], { status: 'done', ended: 'Done' }), piece('b', ['q1'], { status: 'running', ended: 'Stopped while running' }), piece('c', ['q2'])] };
    const d = draw([stopped]);
    let bs = page(d, stopped, 'plans');
    check('page, stopped: the plan\'s page keeps its pieces, folded, with the line', same(ids(steps(bs)), ['q1', 'q2']) && /^▸ 1 of 2 pieces done/.test(rowOf(steps(bs), 'q1').cells[0].sub) && lineOf(bs, stopped.id) === '2 plan steps, 3 pieces: 1 done, 1 running, 1 to go' && none(bs), [ids(steps(bs)), lineOf(bs, stopped.id)]);
    foldPieces(d.live, stopped, 'q1', true);
    bs = page(d, stopped, 'plans');
    check('page, stopped: opened, each piece says how it ended', /ended: Stopped while running/.test(rowOf(steps(bs), 'piece-q1-b').cells[0].sub) && /ended: Done/.test(rowOf(steps(bs), 'piece-q1-a').cells[0].sub) && !rowOf(steps(bs), 'piece-q1-b').anim);
    const landed: any = { id: 'p-pg-5', kind: 'plan', title: 'Landed build', status: 'landed', finishedAt: '2026-12-31T10:00:00Z', steps: plan(2), keptPieces: [piece('a', ['q1'], { status: 'done', ended: 'Landed' }), piece('b', ['q2'], { status: 'skipped' })] };
    const dl = draw([landed], true);
    foldPieces(dl.live, landed, 'q2', true);
    const bl = page(dl, landed);
    check('page, landed: readable, with how each ended, every plan step ticked off', valid(bl).length === 0 && /ended: Skipped/.test(rowOf(steps(bl), 'piece-q2-b').cells[0].sub) && rowOf(steps(bl), 'q1').pieces.ticked && rowOf(steps(bl), 'q2').pieces.ticked && lineOf(bl, landed.id) === '2 plan steps, 2 pieces: 2 done, 0 running, 0 to go', [ids(steps(bl)), lineOf(bl, landed.id)]);
  }

  /* ---------------------------------------------------------------- live updates with a row open; kept after a reload */
  {
    const it: any = { id: 'p-pg-6', kind: 'plan', title: 'Live build', status: 'building', steps: plan(2, { q1: { status: 'todo' }, q2: { status: 'todo' } }), buildSteps: [piece('a', ['q1'], { status: 'running' }), piece('b', ['q1'], { after: ['a'] }), piece('c', ['q2'])] };
    const d = draw([it]);
    foldPieces(d.live, it, 'q2', false);
    d.live.steps.add('q1');
    const before = page(d, it);
    it.buildSteps[0].status = 'done';
    it.buildSteps[1].status = 'running';
    const after = page(d, it);
    const g = steps(after);
    check('page, live: a piece\'s change shows in its row and the line without a reload; the open step stays open and the folded one folded', same(ids(steps(before)), ids(g)) && rowOf(g, 'q1').open === true && !ids(g).includes('piece-q2-c')
      && rowOf(g, 'piece-q1-a').cells.at(-1).chip.label === 'Done' && /^▾ 1 of 2 pieces done/.test(rowOf(g, 'q1').cells[0].sub) && lineOf(after, it.id) === '2 plan steps, 3 pieces: 1 done, 1 running, 1 to go', [ids(g), lineOf(after, it.id)]);
    // a reload: the document read again from the store (a copy), the same screen state
    const reloaded = JSON.parse(JSON.stringify(it));
    setContainer(d.live, 'steps', it.id, false);
    const again = page({ ...d, doc: { rev: 2, items: [reloaded] } }, reloaded);
    const box = again.find((b: any) => b.kind === 'section' && b.id === 'steps');
    setContainer(d.live, 'steps', it.id, true);
    const open2 = steps(page({ ...d, doc: { rev: 3, items: [reloaded] } }, reloaded));
    check('page: folded and open are kept after a reload (the steps box, the open step, the folded pieces)', box?.folded === true && rowOf(open2, 'q1').open === true && !ids(open2).includes('piece-q2-c') && ids(open2).includes('piece-q1-a'), [box?.folded, ids(open2)]);
  }

  /* ---------------------------------------------------------------- moved steps, the parent's words, its sub builds */
  const tries = [{ n: 1, did: 'wrote the grid model', stopped: 'the type check failed on the row shape', next: 'start from the shape in rows.ts' }, { n: 2, did: 'used the rows.ts shape', stopped: 'a test timed out', next: 'run the test alone with a time limit' }];
  const parentOf = (subStatus: string, extra: any = {}) => {
    const parent: any = { id: 'p-par', kind: 'plan', title: 'The port', status: 'landed', finishedAt: '2026-12-31T10:00:00Z', steps: [
      { id: 'q1', title: 'Make the grid', text: '', status: 'done' },
      { id: 'q2', title: 'Make the help page', text: '', status: 'failed', movedTo: 'p-sub', movedWhy: 'the help test failed' },
      { id: 'q3', title: 'Link the help', text: '', status: 'todo', movedTo: 'p-sub', movedWhy: 'it needs step "Make the help page", which failed: the help test failed' },
    ] };
    const sub: any = { id: 'p-sub', kind: 'plan', title: 'The port: Make the help page', status: subStatus, parentId: 'p-par', origin: { failedStep: 'q2', why: 'the help test failed', branch: 'claude/sub-p-sub', tries }, steps: [{ id: 'q2', title: 'Make the help page', text: '', status: 'todo' }, { id: 'q3', title: 'Link the help', text: '', status: 'todo' }], ...extra };
    return { parent, sub };
  };
  for (const [status, extra, words] of [['planned', { subWaiting: true }, 'waiting for you'], ['building', {}, 'running'], ['failed', {}, 'failed'], ['landed', {}, 'landed']] as const) {
    for (const narrow of [false, true]) {
      const where = `${narrow ? 'on a phone' : 'wide'}, the sub build ${words}`;
      const { parent, sub } = parentOf(status, extra);
      const d = draw([parent, sub], narrow);
      const bs = page(d, parent);
      check(`parent, ${where}: a page@1 document`, valid(bs).length === 0, valid(bs));
      const chip = (bs.find((b: any) => b.kind === 'facts') as any).items.find((f: any) => f.label === 'Status').chip;
      check(`parent, ${where}: it says "Landed, 2 steps moved to a sub build", never just Landed`, chip.label === 'Landed, 2 steps moved to a sub build', chip);
      const list = bs.find((b: any) => b.kind === 'section' && b.id === 'sub-builds');
      const row = list?.blocks[0].rows[0];
      check(`parent, ${where}: its sub build is listed under the fold line, with the Sub build chip, and a tap opens it`, list?.title === `1 sub build, ${words}` && row?.id === 'p-sub' && row.cells[0].chips[0].label === 'Sub build' && row.action.command === `${ID}.plan` && row.action.args.id === 'p-sub', [list?.title, row]);
      check(`parent, ${where}: only a sub build waiting for his word offers to queue it`, row.menu.some((m: any) => m.command === `${ID}.sub-build.queue`) === (words === 'waiting for you'), row.menu.map((m: any) => m.id));
      const g = steps(bs);
      const moved = rowOf(g, 'q2');
      check(`parent, ${where}: a moved step stays in the list, greyed, "Moved to the sub build" and why it failed`, same(ids(g), ['q1', 'q2', 'q3']) && moved.greyed === true && moved.cells[0].chips.some((c: any) => c.label === 'Moved to the sub build') && /Moved to the sub build · Failed: the help test failed/.test(moved.cells[0].sub) && !rowOf(g, 'q1').greyed, moved.cells[0]);
      check(`parent, ${where}: a tap on the moved step opens the sub build, in the list it is in`, moved.action.command === `${ID}.plan` && moved.action.args.id === 'p-sub' && moved.action.args.in === (status === 'planned' || status === 'failed' ? 'plans' : 'builds') && moved.menu[0].id === 'open-sub' && moved.menu.filter((m: any) => m.id === 'open-sub').length === 1, moved.action);
    }
  }

  /* ---------------------------------------------------------------- the sub build's page: where it came from, and each try */
  for (const narrow of [false, true]) {
    const where = narrow ? 'on a phone' : 'wide';
    const { parent, sub } = parentOf('planned', { subWaiting: true });
    const d = draw([parent, sub], narrow);
    const bs = page(d, sub, 'plans');
    check(`sub build, ${where}: a page@1 document`, valid(bs).length === 0, valid(bs));
    const head = bs[0];
    check(`sub build, ${where}: its page starts with the build it came from`, head?.kind === 'section' && head.id === 'sub-build-from' && head.title === 'Sub build of The port', head?.id);
    const facts = find(bs, 'facts', 'sub-build-facts').items;
    const fact = (l: string) => facts.find((f: any) => f.label === l)?.value;
    check(`sub build, ${where}: the step that failed, why, the branch and how many tries`, fact('Came from') === 'The port' && fact('The step that failed') === 'Make the help page' && fact('Why it failed') === 'the help test failed' && /claude\/sub-p-sub/.test(fact('Unfinished work')) && fact('Tries so far') === '2', facts);
    const lines = find(bs, 'facts', 'sub-build-tries').items;
    check(`sub build, ${where}: a line for each try: what it did, why it stopped, what the next one does differently`, lines.length === 2 && lines[0].label === 'Try 1' && lines[0].value === 'Did: wrote the grid model · Stopped: the type check failed on the row shape · Next: start from the shape in rows.ts' && lines[1].label === 'Try 2', lines);
    const waiting = find(bs, 'note', 'sub-build-waiting');
    check(`sub build, ${where}: while it waits for his word it says so and offers to queue it (the queue call, on his tap)`, /waits for your word/.test(waiting?.text) && waiting.actions[0].command === `${ID}.sub-build.queue` && waiting.actions[0].args.id === 'p-sub', waiting);
    const back = find(bs, 'actions', 'sub-build-acts').items[0];
    check(`sub build, ${where}: a tap opens the build it came from`, back.command === `${ID}.plan` && back.args.id === 'p-par' && back.args.in === 'builds', back);
  }
  {
    const { parent, sub } = parentOf('building');
    const bs = page(draw([parent, sub]), sub);
    check('sub build: once queued or running it no longer offers to queue it', !find(bs, 'note', 'sub-build-waiting') && !JSON.stringify(bs).includes('sub-build.queue'));
    const kept = parentOf('planned', { subWaiting: true, subQueue: { by: 'Brett' } });
    const bk = page(draw([kept.parent, kept.sub]), kept.sub, 'plans');
    check('sub build: with his word kept (the build has not landed) it says so and does not ask again', /Your word is kept/.test(find(bk, 'note', 'sub-build-waiting')?.text) && !JSON.stringify(bk).includes('sub-build.queue'));
  }
  {
    // the parent archived: the sub build still says where it came from, with nothing to open
    const { sub } = parentOf('planned', { subWaiting: true });
    const bs = page(draw([sub]), sub, 'plans');
    const facts = find(bs, 'facts', 'sub-build-facts').items;
    check('parent archived: the sub build\'s page still names it, says it is archived, and offers no dead tap', valid(bs).length === 0 && /p-par \(no longer in the lists: archived\)/.test(facts[0].value) && !find(bs, 'actions', 'sub-build-acts') && bs[0].title === 'Sub build of p-par', facts[0]);
    const { parent } = parentOf('planned');
    const bp = page(draw([parent]), parent);
    const moved = rowOf(steps(bp), 'q2');
    check('sub build archived: the parent\'s moved step stays greyed and says so, with no dead tap', moved.greyed === true && !moved.action && /the sub build is archived/.test(moved.cells[0].sub) && !bp.some((b: any) => b.id === 'sub-builds'), moved);
  }

  /* ---------------------------------------------------------------- tries on a step and on a piece */
  {
    const it: any = { id: 'p-pg-7', kind: 'plan', title: 'Tried build', status: 'building', steps: [{ id: 'q1', title: 'Do it', text: '', status: 'running', tries }], buildSteps: [] };
    const d = draw([it]);
    let g = steps(page(d, it));
    check('tries: a step with tries says how many on its row', /2 tries/.test(rowOf(g, 'q1').cells[0].sub), rowOf(g, 'q1').cells[0]);
    d.live.steps.add('q1');
    g = steps(page(d, it));
    const lines = rowOf(g, 'q1').detail.find((b: any) => b.id === 'tries-q1')?.items ?? [];
    check('tries: opened, a line for each try', lines.length === 2 && /^Did: used the rows.ts shape · Stopped: a test timed out · Next: run the test alone/.test(lines[1].value), lines);
    const pc: any = { id: 'p-pg-8', kind: 'plan', title: 'Tried pieces', status: 'building', steps: plan(1, { q1: { status: 'todo' } }), buildSteps: [piece('a', ['q1'], { status: 'running', tries: [tries[0]] })] };
    const bs = page(draw([pc]), pc);
    const sec = bs.find((b: any) => b.kind === 'section' && b.id === 'piece-tries');
    check('tries: a piece with tries has its lines on the page (its row is only read)', sec?.blocks[0].items[0].label === 'Piece 1' && sec.blocks[0].items[1].label === 'Try 1' && valid(bs).length === 0, sec);
  }
}

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/plan-detail.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
