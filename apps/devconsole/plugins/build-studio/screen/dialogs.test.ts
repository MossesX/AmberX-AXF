/**
 * Build Studio's screen tests, The dialogs: the columns dialog, the Queue full pop-up and Model assignment.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/dialogs.test.ts
 *
 * Its checks are phases of the one walk through the screen (screen/test-setup.ts, SEQUENCE); screen.test.ts runs them
 * with all the others. Run by itself, the walk runs up to its last phase and only its own checks are counted.
 *
 * Fails when a column cannot be hidden and brought back, a full queue is not asked about in the little pop-up, or Model assignment offers a model other than Fable or Opus.
 */
import { ID, isMain, type Phases } from './test-setup';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const phases: Phases = {
  'columns': async (h) => {
    const { check, run, say, page, block, tap, inMenu, sound } = h;
    let p: any;
    await run('dialog', { dialog: 'columns' });
    p = await page();
    sound(p, 'columns dialog');
    const colField = block(p, 'form', 'columns').fields.find((f: any) => f.id === 'plans-model');
    await tap(colField.save, { shown: false });
    await run('dialog.close');
    p = await page();
    check('a column is hidden with a tick, and its cells go with it', colField.value === true && !block(p, 'grid', 'plans').columns.some((c: any) => c.id === 'model') && block(p, 'grid', 'plans').rows.every((r: any) => r.cells.length === block(p, 'grid', 'plans').columns.length));
    check('by voice: "show the column model" brings it back', (await say('show the column model')).ok && block(await page(), 'grid', 'plans').columns.some((c: any) => c.id === 'model'));
    check('every plan menu ends with Settings: the settings page and the columns', inMenu(block(await page(), 'grid', 'plans').rows[0].menu, 'settings', 'settings-page').command === 'amberx.settings.show' && !!inMenu(block(await page(), 'grid', 'plans').rows[0].menu, 'settings', 'columns'));
  },
  'queue-full': async (h) => {
    const { check, run, page, block, tap, inMenu, sound } = h;
    const { made, second, third } = h.s;
    let p: any;
    /* ---------------------------------------------------------------- queue full: the little pop-up */

    await run('queue-limit', { value: 1 });
    const q1 = await tap(inMenu(block(await page(), 'grid', 'plans').rows.find((r: any) => r.id === made.plan.id).menu, 'send', 'queue'));
    check('a tap queues a plan', q1.ok && q1.plan.status === 'queued', q1);
    const q2 = await tap(inMenu(block(await page(), 'grid', 'plans').rows.find((r: any) => r.id === second.plan.id).menu, 'send', 'queue'));
    check('a tap that finds the queue full is not a failure: it is asked', q2.ok && q2.full === true && q2.queued === false, q2);
    p = await page();
    sound(p, 'queue full');
    check('the little pop-up says the queue is full and offers a higher limit', p.dialog?.id === 'queue-full' && p.dialog.size === 'small' && /Queue full \(1 of 1\)/.test(p.dialog.title) && block(p, 'form', 'queue-full').fields[0].value === 2, p.dialog);
    const raised = await tap(block(p, 'form', 'queue-full').actions[0], { limit: 2 });
    p = await page();
    check('Raise and queue saves the limit, queues it and closes the pop-up', raised.ok && raised.plan.status === 'queued' && !p.dialog && (await run('queue.show', { by: 'test' })).limit.limit === 2, raised);
    check('over REST (no ask) a full queue is still refused', (await run('queue', { id: third.plan.id })).ok === false);
    await run('queue-limit', { value: 20 });
  },
  'models': async (h) => {
    const { check, run, page, block, sound } = h;
    const { second } = h.s;
    let p: any;
    /* ---------------------------------------------------------------- model assignment */

    const modelsOpened = await run('models', { id: second.plan.id });
    p = await page();
    sound(p, 'models dialog');
    check('Model assignment opens a dialog: the whole build, then every step', modelsOpened.ok && p.dialog?.id === 'models' && block(p, 'toolbar', 'models-build').groups[0].items.filter((i: any) => i.command === `${ID}.model.set`).length === 3 && block(p, 'form', 'models-steps').fields.length === 2, p.dialog?.id);
    check('polish: the models dialog has no bare grey lines', !p.dialog.blocks.some((b: any) => b.kind === 'text' && b.tone === 'muted'));
    check('only Fable and Opus (or the splitter) can be picked', block(p, 'form', 'models-steps').fields.every((f: any) => f.options.map((o: any) => o.id).join() === ',fable,opus'));
    await run('dialog.close');
  },
};

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/dialogs.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
