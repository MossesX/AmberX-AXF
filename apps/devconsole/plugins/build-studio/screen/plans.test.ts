/**
 * Build Studio's screen tests, Plans: the new plan line, the list (filtered by status, type and app, searched, sorted, in his own order), and By app and the app list.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/plans.test.ts
 *
 * Its checks are phases of the one walk through the screen (screen/test-setup.ts, SEQUENCE); screen.test.ts runs them
 * with all the others. Run by itself, the walk runs up to its last phase and only its own checks are counted.
 *
 * Fails when the new plan form is not one container, folded when Plans opens and opened and closed by its header; a plan cannot be made, sorted, filtered or searched by a tap, or the filters are not kept on axHub; By app or the app list misses an app, its plans or Add a feature.
 */
import { pageActions } from '../../../../../framework/core/engines/page';
import { ID, OWNER, isMain, type Phases } from './test-setup';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const phases: Phases = {
  'plan-add': async (h) => {
    const { check, block, tap, page } = h;
    let p: any = h.lastPage; // the page the navigation's checks read last
    /* ---------------------------------------------------------------- plans: made, edited, sorted, filtered, sent, recalled, archived by a tap */

    // the whole new plan form is one container, closed when Plans opens: only its New plan header shows
    const box = () => block(h.lastPage, 'section', 'plan-new');
    check('Plans opens with the new plan form folded in its container: only the "New plan" header shows', box()?.title === 'New plan' && box().folded === true && box().fold?.command === `${ID}.fold` && box().fold.args.open === true && box().blocks.length === 1 && box().blocks[0].id === 'new-plan', box());
    check('the header names what it opens (the port draws it as a button that says whether it is open)', /new plan form/.test(box().fold.hint) && box().fold.label.startsWith('Open'));
    await tap(box().fold);
    await page();
    check('a press on the header opens it, and the press now closes it', box().folded === false && box().fold.args.open === false && box().fold.label.startsWith('Close'), box());
    await tap(box().fold);
    await page();
    check('a second press closes it again', box().folded === true);
    const head = h.lastPage.blocks.find((b: any) => b.kind === 'head');
    check('Plans has the page header (the shared piece): its eyebrow says where he is, the title, the counts under it', head?.id === 'head' && head.eyebrow === 'Build Studio · Plans' && head.title === 'Plans' && /planned, .* pending/.test(head.text), head);
    check('on Plans nothing is loose: the new plan form is in its card, the filters are the bar, the plans the grid', h.lastPage.blocks.every((b: any) => ['nav', 'note', 'head', 'section', 'toolbar', 'grid'].includes(b.kind)), h.lastPage.blocks.map((b: any) => b.kind));
    await tap(box().fold);
    p = await page();
    check('the new plan form folded or open stays the same form: its fields are there, nothing typed is dropped from it', box().folded === false && block(p, 'form', 'new-plan').fields.length === 3);
    const addForm = block(p, 'form', 'new-plan');
    check('the new plan line asks for the name and offers type and app', addForm.fields.map((f: any) => f.id).join() === 'title,type,app' && addForm.fields[0].required === true && addForm.actions[0].fields.join() === 'title,type,app');
    const made = await tap(addForm.actions[0], { title: 'Fix the crash in the queue', type: '', app: '' });
    check('a tap on Add plan makes a planned plan', made.ok && made.plan.status === 'planned' && made.plan.type === 'fix', made);
    check('and the form\'s container is left open, as he left it', block(await page(), 'section', 'plan-new').folded === false);
    Object.assign(h.s, { made });
  },
  'list': async (h) => {
    const { check, run, page, block, tap, go, keysOf } = h;
    const { made } = h.s;
    let p: any;
    const second = await run('plan.add', { title: 'Add a queue limit to Media Drop', app: 'media-drop', steps: ['Schema', 'Setting'], by: 'test' });
    const third = await run('plan.add', { title: 'New app: Notes Vault', by: 'test' });
    await go('plans');
    p = await page();
    let grid = block(p, 'grid', 'plans');
    check('every plan not sent is listed, in his own order (the newest first)', grid.rows.map((r: any) => r.id).join() === [third.plan.id, second.plan.id, made.plan.id].join(), grid.rows.map((r: any) => r.cells[0].text));
    const bar = block(p, 'toolbar', 'plans');
    const toggle = (id: string) => bar.groups.flatMap((g: any) => g.items).find((i: any) => i.id === id);
    check('the bar filters by status, type and app, and searches', ['status-planned', 'status-pending', 'status-queued', 'status-pipeline', 'status-done', 'type-fix', 'type-feature', 'type-new-app', 'type-none', 'app-media-drop'].every((id) => !!toggle(id)) && bar.groups.flatMap((g: any) => g.items).some((i: any) => i.kind === 'search'), bar.groups.map((g: any) => g.items.map((i: any) => i.id)));
    check('a filter says how it stands (on or off), not by colour alone', toggle('status-planned').on === true && toggle('status-queued').on === false && /\d/.test(toggle('status-planned').label));
    await tap(toggle('type-fix'));
    p = await page();
    check('a tap on Fix leaves the fixes (and the plan that is open)', block(p, 'grid', 'plans').rows.every((r: any) => r.id === made.plan.id || r.open), block(p, 'grid', 'plans').rows.map((r: any) => r.cells[0].text));
    await tap(block(p, 'toolbar', 'plans').groups.flatMap((g: any) => g.items).find((i: any) => i.id === 'app-media-drop'));
    await run('plan', { id: made.plan.id, toggle: true });
    p = await page();
    check('type and app filter together: a fix for Media Drop is neither of the two', block(p, 'grid', 'plans').rows.length === 0 && block(p, 'grid', 'plans').empty.title === 'Nothing matches', block(p, 'grid', 'plans').rows.length);
    const clear = block(p, 'grid', 'plans').empty.actions[0];
    await tap(clear);
    p = await page();
    check('Clear filters brings every plan back', clear.command === `${ID}.filter.clear` && block(p, 'grid', 'plans').rows.length === 3);
    const sortTitle = block(p, 'grid', 'plans').columns.find((c: any) => c.id === 'title').sort;
    await tap(sortTitle);
    p = await page();
    grid = block(p, 'grid', 'plans');
    check('a tap on a column sorts by it, and the column says so', grid.columns.find((c: any) => c.id === 'title').sorted === 'asc' && grid.rows.map((r: any) => r.cells[0].text).join('|') === [...grid.rows.map((r: any) => r.cells[0].text)].sort((a: string, b: string) => a.toLowerCase().localeCompare(b.toLowerCase())).join('|'), grid.rows.map((r: any) => r.cells[0].text));
    await tap(sortTitle);
    check('a second tap turns it round', block(await page(), 'grid', 'plans').columns.find((c: any) => c.id === 'title').sorted === 'desc');
    check('while it is sorted, moving in the list is not offered; My order brings his order back', !block(await page(), 'grid', 'plans').rows[0].menu.some((m: any) => m.id === 'move') && pageActions(await page()).some((a) => a.id === 'my-order'));
    await run('sort', { list: 'plans', by: '' });
    await run('search', { list: 'plans', q: 'notes vault' });
    check('the search leaves the plans that hold the words', block(await page(), 'grid', 'plans').rows.map((r: any) => r.id).join() === third.plan.id);
    await run('search', { list: 'plans', q: '' });
    const kept = await keysOf(OWNER);
    await run('filter', { list: 'plans', key: 'status', value: 'queued' });
    await run('reload');
    check('the filters are kept on axHub: read again from there, they are as he left them', block(await page(), 'toolbar', 'plans').groups[0].items.find((i: any) => i.id === 'status-queued').on === true && (await keysOf(OWNER)).length >= kept.length);
    await run('filter', { list: 'plans', key: 'status', value: 'queued' });
    Object.assign(h.s, { second, third });
  },
  'apps': async (h) => {
    const { check, run, page, block, tap, inMenu, go, sound } = h;
    const { second } = h.s;
    let p: any;
    /* ---------------------------------------------------------------- apps, by app, the driver, the pipeline */

    await go('apps');
    p = await page();
    sound(p, 'app list');
    // the shared pieces (app pass, build p-1bf9c395): the page header with its eyebrow, and the add line in a card of its own
    const appHead = p.blocks.find((b: any) => b.kind === 'head');
    check('the app list has the page header: its eyebrow says where he is, then the title and its line', appHead?.id === 'head' && appHead.eyebrow === 'Build Studio · Plans' && appHead.title === 'App list' && !!appHead.text, appHead);
    const appCard = p.blocks.find((b: any) => b.kind === 'section' && b.id === 'app-new');
    check('the line that adds an app is a card of its own, not a loose form on the page', appCard?.title === 'Add an app' && appCard.blocks.length === 1 && appCard.blocks[0].id === 'new-app' && !p.blocks.some((b: any) => b.kind === 'form'), p.blocks.map((b: any) => `${b.kind}:${b.id ?? ''}`));
    const addedApp = await tap(block(p, 'form', 'new-app').actions[0], { name: 'Expenses', description: 'The expense tracker' });
    p = await page();
    const appRow = block(p, 'grid', 'apps').rows.find((r: any) => r.id === addedApp.app?.id);
    check('an app is added, opens with its fields, and can be taken off (asked first)', addedApp.ok && appRow?.open === true && typeof inMenu(appRow.menu, 'remove').confirm === 'string', addedApp);
    await go('by-app');
    p = await page();
    sound(p, 'by app');
    const byHead = p.blocks.find((b: any) => b.kind === 'head');
    check('By app has the page header with its eyebrow', byHead?.id === 'head' && byHead.eyebrow === 'Build Studio · Plans' && byHead.title === 'Plans by app', byHead);
    const byApp = block(p, 'grid', 'by-app');
    const md = byApp.rows.find((r: any) => r.id === 'media-drop');
    check('By app lists every app with its counts', !!md && byApp.columns.length === 5 && byApp.rows.some((r: any) => r.id === 'framework'), byApp.rows.map((r: any) => r.id));
    await tap(md.action);
    p = await page();
    const mdOpen = block(p, 'grid', 'by-app').rows.find((r: any) => r.id === 'media-drop');
    check('an app opens to its plans, and Add a feature starts one for it', mdOpen.open === true && mdOpen.detail[0].rows.some((r: any) => r.id === second.plan.id) && inMenu(mdOpen.menu, 'feature').args.app === 'media-drop');
    await run('fold', { part: 'new-plan' });
    await tap(inMenu(mdOpen.menu, 'feature'));
    p = await page();
    check('Add a feature goes to the new plan line with the type and the app filled in, its container open', p.section === 'plans' && block(p, 'section', 'plan-new').folded === false && block(p, 'form', 'new-plan').fields.find((f: any) => f.id === 'type').value === 'feature' && block(p, 'form', 'new-plan').fields.find((f: any) => f.id === 'app').value === 'media-drop');
  },
};

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/plans.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
