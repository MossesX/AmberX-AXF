/**
 * Build Studio's screen tests, The archive: archived plans listed, searched, filtered, opened read-only, brought back, deleted for good (asked first).
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/archive.test.ts
 *
 * Its checks are phases of the one walk through the screen (screen/test-setup.ts, SEQUENCE); screen.test.ts runs them
 * with all the others. Run by itself, the walk runs up to its last phase and only its own checks are counted.
 *
 * Fails when the archive misses a row, opens one for editing, deletes on one ask, or Bring back and queue does not do both.
 */
import { isMain, type Phases } from './test-setup';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const phases: Phases = {
  'archive': async (h) => {
    const { check, run, page, block, tap, go, sound } = h;
    const { dup, tl } = h.s;
    let p: any;
    /* ---------------------------------------------------------------- the archive */

    await go('archive');
    p = await page();
    sound(p, 'archive');
    const arch = block(p, 'grid', 'archive');
    check('the archive lists what was archived, apart from the plans', arch.rows.length === 1 && arch.rows[0].cells[0].text === dup.plan.title, arch.rows.map((r: any) => r.cells[0].text));
    check('it is searched and filtered by kind', block(p, 'toolbar', 'archive').groups[0].items.some((i: any) => i.kind === 'search') && block(p, 'toolbar', 'archive').groups[0].items.some((i: any) => i.kind === 'select' && i.id === 'kind'));
    await tap(arch.rows[0].action);
    p = await page();
    const archRow = block(p, 'grid', 'archive').rows[0];
    const archActs = archRow.detail.find((b: any) => b.kind === 'actions').items;
    check('an archived row opens read-only, with bring back (as a plan, pending, queued), copy and delete for good', archRow.open === true && ['restore', 'restore-pending', 'restore-queued', 'text', 'delete'].every((id) => archActs.some((a: any) => a.id === id)) && !archRow.detail.some((b: any) => b.kind === 'form'), archActs.map((a: any) => a.id));
    check('delete for good is asked first', typeof archActs.find((a: any) => a.id === 'delete').confirm === 'string');
    const asked1 = await run('archive.delete', { id: archRow.id });
    check('and one ask alone deletes nothing', asked1.ok && asked1.confirm === true && asked1.deleted === null);
    const back = await tap(archActs.find((a: any) => a.id === 'restore-queued'));
    check('Bring back and queue does both in one go', back.ok && back.plan.status === 'queued' && (await run('archive', { by: 'test' })).total === 0, back);
    await run('archive.add', { id: tl.plan.id, by: 'test' }).catch(() => undefined);
  },
};

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/archive.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
