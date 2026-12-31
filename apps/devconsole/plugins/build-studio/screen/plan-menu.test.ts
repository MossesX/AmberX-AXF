/**
 * Build Studio's screen tests, The menus: a plan's right-click menu (send, recall, move, copy, archive, remove).
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/plan-menu.test.ts
 *
 * Its checks are phases of the one walk through the screen (screen/test-setup.ts, SEQUENCE); screen.test.ts runs them
 * with all the others. Run by itself, the walk runs up to its last phase and only its own checks are counted.
 *
 * Fails when a plan's menu holds what does not work on it, misses a group, or a press in it does not do what it says.
 */
import { isMain, type Phases } from './test-setup';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const phases: Phases = {
  'plan-menu': async (h) => {
    const { check, run, page, block, tap, inMenu } = h;
    const { second, third } = h.s;
    let p: any;
    let row: any;
    p = await page();
    row = block(p, 'grid', 'plans').rows.find((r: any) => r.id === second.plan.id);
    check('a plan\'s menu groups what works on it: send, model, move, copy, archive, remove', ['open', 'send', 'model', 'move', 'copy', 'archive', 'remove'].every((id) => row.menu.some((m: any) => m.id === id)) && !row.menu.some((m: any) => m.id === 'recall'), row.menu.map((m: any) => m.id));
    check('Send offers pending, the queue, an emergency and the test lane', ['pend', 'queue', 'emergency', 'test-lane'].every((id) => !!inMenu(row.menu, 'send', id)));
    const movedPlan = await tap(inMenu(row.menu, 'move', 'top'));
    check('a plan moves in the list by a tap', movedPlan.ok && movedPlan.plan.place === 1, movedPlan);
    const copied = await tap(inMenu(row.menu, 'copy', 'text'));
    check('Copy as text hands the words to the page\'s clipboard', copied.ok && typeof copied.copy === 'string' && copied.copy.includes('# Add a queue limit to Media Drop') && copied.copy.includes('1. Schema'), copied.copy);
    const pended = await tap(inMenu(row.menu, 'send', 'pend'));
    check('a tap sends a plan to pending', pended.ok && pended.plan.status === 'pending', pended);
    row = block(await page(), 'grid', 'plans').rows.find((r: any) => r.id === second.plan.id);
    check('a pending plan can be recalled, and queued', !!inMenu(row.menu, 'recall-planned') && !!inMenu(row.menu, 'send', 'queue') && !inMenu(row.menu, 'send', 'pend'), row.menu.map((m: any) => m.id));
    const recalled = await tap(inMenu(row.menu, 'recall-planned'));
    check('a tap recalls it', recalled.ok && recalled.plan.status === 'planned', recalled);
    const dup = await run('plan.duplicate', { id: second.plan.id, by: 'test' });
    row = block(await page(), 'grid', 'plans').rows.find((r: any) => r.id === dup.plan.id);
    const archived = await tap(inMenu(row.menu, 'archive'));
    check('a tap archives a plan: it leaves the list', archived.ok && !block(await page(), 'grid', 'plans').rows.some((r: any) => r.id === dup.plan.id), archived);
    const removed = await run('plan.remove', { id: third.plan.id });
    check('removing a plan hands back an Undo', removed.ok && removed.undo?.command === 'undo');
    await run('undo');
    Object.assign(h.s, { dup });
  },
};

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/plan-menu.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
