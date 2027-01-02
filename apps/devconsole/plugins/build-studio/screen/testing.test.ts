/**
 * Build Studio's screen tests, Testing: the test lane, the test runs and the Fix Library.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/testing.test.ts
 *
 * Its checks are phases of the one walk through the screen (screen/test-setup.ts, SEQUENCE); screen.test.ts runs them
 * with all the others. Run by itself, the walk runs up to its last phase and only its own checks are counted.
 *
 * Fails when the test lane or its runs are not listed; the Fix Library cannot be added to, changed, searched, removed and brought back, or a fix run does not read it.
 */
import { pageActions } from '../../../../../framework/core/engines/page';
import { ID, isMain, type Phases } from './test-setup';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const phases: Phases = {
  'testing': async (h) => {
    const { check, run, say, page, block, tap, inMenu, go, sound } = h;
    const { second } = h.s;
    let p: any;
    /* ---------------------------------------------------------------- testing: the test lane, the runs, the Fix Library */

    const tl = await run('plan.add', { title: 'Try the splitter', steps: ['One step'] });
    await tap(inMenu(block(await (async () => { await go('plans'); return page(); })(), 'grid', 'plans').rows.find((r: any) => r.id === tl.plan.id).menu, 'send', 'test-lane'));
    await go('test-lane');
    p = await page();
    sound(p, 'test lane');
    check('the test lane lists what was sent to it, with its own pause', block(p, 'grid', 'test-builds').rows.some((r: any) => r.id === tl.plan.id) && p.blocks.find((b: any) => b.kind === 'head').actions[0].command === `${ID}.test-lane.pause`);
    await go('test-runs');
    p = await page();
    sound(p, 'test runs');
    const runsHead = p.blocks.find((b: any) => b.kind === 'head');
    check('polish: the Test runs header says how many in a word', runsHead?.id === 'head' && runsHead.eyebrow === 'Build Studio · Testing' && /^\d+ runs?\. /.test(runsHead.text ?? ''), runsHead);
    const runs = block(p, 'grid', 'test-runs');
    check('every test run is listed', runs.rows.length >= 1 && runs.rows[0].cells[0].text === 'Try the splitter', runs.rows.length);
    await tap(runs.rows[0].action);
    check('a run opens to what happened in it', block(await page(), 'grid', 'test-runs').rows[0].open === true && block(await page(), 'grid', 'test-runs').rows[0].detail[0].kind === 'grid');

    await go('fixes');
    p = await page();
    sound(p, 'fix library, empty');
    check('an empty Fix Library says what it is for and what to do', block(p, 'grid', 'fixes').rows.length === 0 && /empty/.test(block(p, 'grid', 'fixes').empty.title));
    const fixHead = p.blocks.find((b: any) => b.kind === 'head');
    check('polish: the Fix Library header says it is empty in a word, and the new fix form sits in its own card', fixHead?.id === 'head' && fixHead.eyebrow === 'Build Studio · Testing' && fixHead.text.startsWith('Empty. ') && !p.blocks.some((b: any) => b.kind === 'form') && block(p, 'section', 'add-fix')?.blocks[0].id === 'new-fix', fixHead);
    const newFix = block(p, 'form', 'new-fix');
    const f1 = await tap(newFix.actions[0], { title: 'tracker.json out of date', fails: 'tracker --check: tracker.json is not in sync', fix: 'node framework/cli/tracker.mjs, then commit', app: 'framework' });
    const f2 = await tap(newFix.actions[0], { title: 'Star re-export of a .mjs links empty', fails: 'does not provide an export named', fix: 'Import the names one by one', app: '' });
    check('a fix is added on the line above the list', f1.ok && f2.ok && f1.fix.app === 'framework', [f1, f2]);
    check('the same fix twice is refused in plain words', (await tap(newFix.actions[0], { title: 'Tracker.json  out of date' })).ok === false);
    p = await page();
    sound(p, 'fix library');
    const fixRow = block(p, 'grid', 'fixes').rows.find((r: any) => r.id === f2.fix.id);
    check('the fix just added is open with its fields, each saved when it is left', fixRow.open === true && fixRow.detail[0].fields.every((f: any) => f.save.command === `${ID}.fix.edit`));
    const changed = await tap(fixRow.detail[0].fields.find((f: any) => f.id === 'fix').save, { fix: 'import * as, then hand the names on' });
    check('a fix is changed in place', changed.ok && changed.fix.fix === 'import * as, then hand the names on');
    await run('search', { list: 'fixes', q: 'tracker' });
    check('the library is searched', block(await page(), 'grid', 'fixes').rows.map((r: any) => r.id).join() === f1.fix.id);
    await run('search', { list: 'fixes', q: '' });
    const fixGone = await tap(inMenu(fixRow.menu, 'remove'));
    check('a fix is removed with an Undo, and the bar has it too', fixGone.ok && fixGone.undo?.command === 'fix.undo' && pageActions(await page()).some((a) => a.command === `${ID}.fix.undo`));
    check('Undo brings it back', (await run('fix.undo')).ok && block(await page(), 'grid', 'fixes').rows.length === 2);
    const brief = await run('pipeline.fixes', { id: second.plan.id });
    check('a fix run reads the library, the entries of the build\'s app first', brief.ok && brief.fixes.length === 2 && brief.brief.includes('What fixes it:') && brief.brief.indexOf('tracker.json') > -1, brief.brief);
    const found = await say('find a fix for tracker');
    check('by voice: "find a fix for tracker" answers with the fix', found.ok && found.command === `${ID}.fix-library` && /tracker\.json out of date/.test(found.said), found.said);
    Object.assign(h.s, { tl });
  },
};

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/testing.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
