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
 */
import { ID, isMain, type Phases } from './test-setup';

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
    check('an open plan is cards and its row of presses, nothing loose (the shared pieces: every part of it a card)', row.detail.every((b: any) => b.kind === 'section' || (b.kind === 'actions' && b.id === 'plan-acts')), row.detail.map((b: any) => `${b.kind}:${b.id ?? ''}`));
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
  },
};

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/plan-detail.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
