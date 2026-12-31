/**
 * Build Studio's screen tests, Plan detail: an open plan's editor (name, notes, type, app, priority, model, the kind of build).
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/plan-detail.test.ts
 *
 * Its checks are phases of the one walk through the screen (screen/test-setup.ts, SEQUENCE); screen.test.ts runs them
 * with all the others. Run by itself, the walk runs up to its last phase and only its own checks are counted.
 *
 * Fails when an open plan has no editor, a field is not saved when it is left, or the kind of build is not picked with a tap.
 */
import { ID, isMain, type Phases } from './test-setup';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const phases: Phases = {
  'editor': async (h) => {
    const { check, page, block, tap, sound } = h;
    const { made } = h.s;
    let p: any;
    p = await page();
    sound(p, 'plans, one open');
    let row = block(p, 'grid', 'plans').rows.find((r: any) => r.id === made.plan.id);
    check('the new plan is in the list and open, with its editor', row?.open === true && row.detail.some((b: any) => b.kind === 'form' && b.id === 'plan'), row);
    const editor = row.detail.find((b: any) => b.kind === 'form' && b.id === 'plan');
    check('the editor has the name, notes, type, app, priority and model, each saved when it is left', ['title', 'notes', 'type', 'app', 'priority', 'model'].every((id) => editor.fields.find((f: any) => f.id === id)?.save?.command === `${ID}.plan.edit`), editor.fields.map((f: any) => f.id));
    const renamed = await tap(editor.fields.find((f: any) => f.id === 'title').save, { title: 'Fix the queue crash' });
    check('a tap away from the name saves it', renamed.ok && renamed.plan.title === 'Fix the queue crash', renamed);
    await tap(editor.fields.find((f: any) => f.id === 'priority').save, { priority: 'P1' });
    const kind = row.detail.find((b: any) => b.kind === 'toolbar' && b.id === 'plan-kind');
    const scoped = await tap(kind.groups[0].items.find((i: any) => i.id === 'scope-ui'));
    check('the kind of build is picked with a tap', scoped.ok && scoped.plan.scopes.join() === 'ui', scoped.plan?.scopes);
  },
};

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/plan-detail.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
