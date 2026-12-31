/**
 * Build Studio's screen tests, Steps: a plan's steps as rows (add, edit, move, open and close, remove with Undo, files, model), and the build steps the splitter made beside the plan.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/steps.test.ts
 *
 * Its checks are phases of the one walk through the screen (screen/test-setup.ts, SEQUENCE); screen.test.ts runs them
 * with all the others. Run by itself, the walk runs up to its last phase and only its own checks are counted.
 *
 * Fails when a step cannot be added, edited, moved, opened, closed or removed by a tap; a wait line shows for steps that only share a file; the build steps the splitter made are not listed beside the plan's own steps, or a recalled plan keeps them.
 */
import { pageActions } from '../../../../../framework/core/engines/page';
import { ID, isMain, type Phases } from './test-setup';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const phases: Phases = {
  'steps': async (h) => {
    const { check, run, page, block, tap, inMenu, sound } = h;
    const { made } = h.s;
    let p: any;
    const stepForm = block(await page(), 'form', 'step-add');
    const s1 = await tap(stepForm.actions[0], { title: 'Find why it crashes' });
    const s2 = await tap(stepForm.actions[0], { title: 'Write the test' });
    check('steps are added on the line under them', s1.ok && s2.ok && s2.plan.steps.length === 2, s2);
    p = await page();
    {
      const boxOf = (id: string) => block(p, 'grid', 'plans').rows.find((r: any) => r.id === made.plan.id).detail.find((b: any) => b.kind === 'section' && b.id === id);
      check('the steps container\'s header says Steps and how many there are, and follows the adds', boxOf('steps').title === 'Steps' && boxOf('steps').badge === 2 && boxOf('steps').folded === false, boxOf('steps'));
      check('the line that adds a step is in the New step container', boxOf('step-new').blocks[0].id === 'step-add');
    }
    let steps = block(p, 'grid', 'steps');
    check('every step row says who picked its model (the word lists before a split, the splitter after, or by hand)', steps.rows.length > 0 && steps.rows.every((r: any) => {
      const who = ['the splitter picked', 'the word lists picked', 'set by hand for the step', 'set by hand for the build'];
      return r.cells.length === 3 ? who.includes(r.cells[1].sub) : who.some((w) => String(r.cells[0].sub).includes(`(${w})`));
    }), steps.rows.map((r: any) => r.cells.map((c: any) => c.sub)));
    check('the steps are rows; the one just added is open with its fields', steps.rows.length === 2 && steps.rows[1].open === true && steps.rows[1].detail.some((b: any) => b.kind === 'form'), steps.rows.map((r: any) => r.open));
    const stepMenu = steps.rows[1].menu;
    check('a step\'s menu holds only what works on it, in groups: done, add above or below, move, archive, remove', ['open', 'done', 'add', 'move', 'archive', 'remove'].every((id) => stepMenu.some((m: any) => m.id === id)) && inMenu(stepMenu, 'move', 'up') && !inMenu(stepMenu, 'move', 'down'), stepMenu.map((m: any) => m.id));
    const movedUp = await tap(inMenu(stepMenu, 'move', 'up'));
    check('a step moves by a tap', movedUp.ok && movedUp.step.n === 1, movedUp.step);
    await tap(steps.rows[0].action);
    const closedNow = block(await page(), 'grid', 'steps').rows.find((r: any) => r.id === steps.rows[0].id).open;
    await tap(steps.rows[0].action);
    p = await page();
    check('a tap on a step row closes it, and another opens it again', closedNow === false && block(p, 'grid', 'steps').rows.some((r: any) => r.id === steps.rows[0].id && r.open === true));
    const stepFields = block(p, 'grid', 'steps').rows.find((r: any) => r.id === steps.rows[0].id).detail.find((b: any) => b.kind === 'form').fields;
    const filed = await tap(stepFields.find((f: any) => f.id === 'files').save, { files: 'framework/core/a.ts\n framework/core/b.ts \n' });
    check('files typed one on a line are saved as a list', filed.ok && filed.plan.steps.find((x: any) => x.id === steps.rows[0].id).files.join() === 'framework/core/a.ts,framework/core/b.ts', filed.plan?.steps);
    const picked = await tap(stepFields.find((f: any) => f.id === 'model').save, { model: 'opus' });
    check('a step\'s model is picked in its row', picked.ok && picked.models.steps.find((x: any) => x.id === steps.rows[0].id).pick === 'opus', picked);
    await run('dialog', { dialog: 'step-new', id: made.plan.id, step: steps.rows[0].id, where: 'before' });
    p = await page();
    sound(p, 'new step dialog');
    check('Add a step above opens a small dialog for it', p.dialog?.id === 'step-new' && p.dialog.size === 'small' && /above/.test(p.dialog.title), p.dialog?.title);
    const above = await tap(block(p, 'form', 'step-new').actions[0], { title: 'Reproduce it', text: 'On a phone' });
    p = await page();
    check('the step lands where it was asked, and the dialog closes', above.ok && above.plan.steps.findIndex((x: any) => x.title === 'Reproduce it') < above.plan.steps.findIndex((x: any) => x.id === steps.rows[0].id) && !p.dialog, above.plan?.steps?.map((x: any) => x.title));
    const gone = await run('step.remove', { id: made.plan.id, step: above.step.id });
    check('removing a step hands back an Undo', gone.ok && gone.undo?.command === 'undo', gone.undo);
    check('and Undo is on the plans bar', pageActions(await page()).some((a) => a.command === `${ID}.undo`));
    await run('undo');

    // no rounds (Dec 30 2026): only a step whose work it needs makes a step wait; a file two steps both list holds neither
    {
      const ids = (await run('plan', { id: made.plan.id, by: 'test' })).plan.steps.map((x: any) => x.id);
      for (const x of ids) await run('step.edit', { id: made.plan.id, step: x, files: ['framework/core/shared.ts', `framework/core/${x}.ts`], by: 'test' });
      const rows = block(await page(), 'grid', 'steps').rows;
      check('steps that list the same file do not wait for each other: no wait line on any row', rows.length > 1 && rows.every((r: any) => !/Waits for/.test(r.cells[0].sub)), rows.map((r: any) => r.cells[0].sub));
      const heard = await run('step.show', { id: made.plan.id, step: ids[1] });
      check('and none is said by voice ("show step 2 of …")', /^Step 2 of /.test(heard.said) && !/Waits for/.test(heard.said), heard.said);
      if (!block(await page(), 'grid', 'steps').rows[1].open) await run('step.show', { id: made.plan.id, step: ids[1] });
    }
    for (const x of (await run('plan', { id: made.plan.id, by: 'test' })).plan.steps) await run('step.edit', { id: made.plan.id, step: x.id, files: [`framework/core/${x.id}.ts`], by: 'test' });
  },
  'designed': async (h) => {
    const { check, run, say, page, block, blocksOf, go, sound, WIDE, PHONE } = h;
    /* ---------------------------------------------------------------- the build steps the splitter made, beside the plan */

    {
      const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
      const dp = await run('plan.add', { title: 'Designed build', steps: [{ title: 'Make the grid', text: 'the whole grid' }, { title: 'Make the help page', text: 'the help' }] });
      const [q1, q2] = dp.plan.steps.map((x: any) => x.id);
      const sent = await run('emergency', { id: dp.plan.id });
      const took = await run('pipeline.report', { id: dp.plan.id, status: 'splitting', design: { slots: 6, steps: [
        { id: 's1', title: 'Grid model', text: 'the model', files: ['apps/x/model.ts'], minutes: 20, covers: [q1], splitModel: 'fable', splitModelWhy: 'a data model' },
        { id: 's2', title: 'Grid screen', text: 'the screen', files: ['apps/x/screen.ts'], after: ['s1'], why: 'it reads the model', minutes: 25, covers: [q1], splitModel: 'opus', splitModelWhy: 'screen work' },
        { id: 's3', title: 'Help page', text: 'the help', files: ['apps/x/help.md'], minutes: 10, covers: [q2], splitModel: 'opus', splitModelWhy: 'words only' },
      ] } });
      const built = await run('pipeline.report', { id: dp.plan.id, status: 'building', split: { how: 'design', lines: ['design: Fable made 3 build steps from the plan\'s 2 planning steps for 6 slots; 2 can start at once', 'plan step 1 (Make the grid) → build step 1, 2'] } });
      const bids: string[] = (built.build?.buildSteps ?? []).map((x: any) => x.id);
      check('(a designed build: sent, its build steps taken, building)', sent.ok && took.ok && built.ok && bids.length === 3, [sent.message, took.message, built.message]);
      await run('pipeline.report', { id: dp.plan.id, steps: [{ id: bids[0], status: 'running' }] });
      await go('builds');
      await run('plan', { id: dp.plan.id, in: 'builds' });
      for (const size of [WIDE, PHONE]) {
        const pg = await page(size);
        const where = size === WIDE ? 'wide' : 'on a phone';
        sound(pg, `a designed build, ${where}`);
        const r = block(pg, 'grid', 'builds').rows.find((x: any) => x.id === dp.plan.id);
        check(`${where}: the build's row says how many steps the splitter made from how many and how many start at once`, /3 build steps from 2, 2 start at once/.test(r.cells[0].sub), r.cells[0]);
        if (size === WIDE) check('its Steps cell counts the build steps', r.cells.some((c: any) => c.text === '0 of 3'), r.cells);
        const fact = r.detail.find((b: any) => b.kind === 'facts').items.find((f: any) => f.label === 'Build steps');
        check(`${where}: opened, it says the same in words, with the slots it was cut for`, /made 3 build steps from the plan's 2 steps\. 2 start at once \(cut for 6 step slots\); they run in 2 groups/.test(fact?.value ?? ''), fact);
        const bg = block(pg, 'grid', 'build-steps');
        const pgrid = block(pg, 'grid', 'steps');
        check(`${where}: the build steps are listed first, each with the plan's steps it does, its model and who picked it`, same(bg.rows.map((x: any) => x.id), bids) && /Does the plan's step 1/.test(bg.rows[0].cells[0].sub) && /the splitter picked/.test(bg.rows[0].cells[0].sub + JSON.stringify(bg.rows[0].cells[1])) && /Waits for step 1/.test(bg.rows[1].cells[0].sub)
          && bg.rows[0].anim === 'running' && bg.rows[0].menu.some((m: any) => m.id === 'kill'), bg.rows.map((x: any) => x.cells[0]));
        check(`${where}: the plan's own steps are below, as written, each with the build steps that do its work; nothing on them runs or is edited`, same(pgrid.rows.map((x: any) => x.id), [q1, q2]) && /Built by build steps 1, 2 \(0 of 2 done\)/.test(pgrid.rows[0].cells[0].sub) && /Built by build step 3/.test(pgrid.rows[1].cells[0].sub)
          && pgrid.rows.every((x: any) => x.menu.length === 1 && x.menu[0].id === 'open') && !blocksOf(pg).some((b) => b.kind === 'form' && b.id === 'step-add'), pgrid.rows.map((x: any) => x.cells[0]));
        const sl = blocksOf(pg).find((b) => b.kind === 'section' && b.id === 'split-log');
        check(`${where}: and the split log is on the build`, sl?.badge >= 2 && /design: Fable made 3 build steps/.test(sl.blocks[0].text) && /step 1 model: Fable/.test(sl.blocks[0].text) && sl.blocks[0].mono === true, sl);
      }
      const said1 = await say('show step 2 of Designed build');
      const pg = await page();
      check('by voice: "show step 2 of …" opens the build step and reads it', said1.ok && /^Build step 2 of Designed build: Grid screen\. It is /.test(said1.said) && block(pg, 'grid', 'build-steps').rows[1].open === true, said1.said);
      const facts2 = block(pg, 'grid', 'build-steps').rows[1].detail.find((b: any) => b.kind === 'facts').items;
      check('an open build step says which of the plan\'s steps it does, its planned time and why it waits', /It does the plan's step 1: 1\. Make the grid/.test(facts2.find((f: any) => f.label === 'From the plan')?.value ?? '') && facts2.find((f: any) => f.label === 'Planned time')?.value === '25 minutes'
        && /it reads the model/.test(facts2.find((f: any) => f.label === 'Waiting')?.value ?? ''), facts2);
      const said2 = await run('step.show', { id: dp.plan.id, step: q2 });
      check('a step of the plan opens too and says which build step does its work', said2.ok && /^Step 2 of the plan Designed build: Make the help page\. Build step 3 of the splitter's do its work/.test(said2.said) && block(await page(), 'grid', 'steps').rows[1].open === true, said2.said);
      const slot = (await run('pipeline.slots')).slots.slots.find((x: any) => x.id === dp.plan.id);
      check('the slot shows the build step that runs', slot?.step === bids[0] && slot.stepTitle === 'Grid model' && slot.n === 1, slot);
      check('the list of builds counts the build steps', (await run('plans', { status: 'all' })).plans.find((x: any) => x.id === dp.plan.id)?.steps === 3 && (await run('plans', { status: 'all' })).plans.find((x: any) => x.id === dp.plan.id)?.design === '3 build steps from 2, 2 start at once');
      await run('recall', { id: dp.plan.id, confirm: true });
      const back = await run('pipeline.report', { id: dp.plan.id, status: 'planned', stopped: {} });
      await go('plans');
      await run('plan', { id: dp.plan.id, in: 'plans' });
      const pl = await page();
      check('recalled, the plan is back as it was: its own two steps to edit, no build steps anywhere', back.ok && back.build.status === 'planned' && !('buildSteps' in back.build) && !block(pl, 'grid', 'build-steps') && same(block(pl, 'grid', 'steps').rows.map((x: any) => x.id), [q1, q2])
        && /2 steps/.test(block(pl, 'grid', 'plans').rows.find((x: any) => x.id === dp.plan.id).cells[0].sub), back.message);
      await run('plan.remove', { id: dp.plan.id });
    }
  },
};

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/steps.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
