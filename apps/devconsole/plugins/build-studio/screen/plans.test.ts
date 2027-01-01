/**
 * Build Studio's screen tests, Plans: the new plan line, the list (filtered by status, type and app, searched, sorted, in his own order), and By app and the app list.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/plans.test.ts
 *
 * Its checks are phases of the one walk through the screen (screen/test-setup.ts, SEQUENCE); screen.test.ts runs them
 * with all the others. Run by itself, the walk runs up to its last phase and only its own checks are counted.
 *
 * Fails when a sub build is not set in under its build (joined by a line, the Sub build chip, a tap opens it), the build's row lacks its fold arrow and
 * fold line or says just Landed when steps moved, folded or open is lost over a reload, a search, filter or sort splits a pair, or a build's row
 * lacks its pieces line (counting live, while it is split, after a stop or a landing, one step and one piece); and when the new plan form is not one container, folded when Plans opens and opened and closed by its header; a plan cannot be made, sorted, filtered or searched by a tap, or the filters are not kept on axHub; By app or the app list misses an app, its plans or Add a feature.
 */
import { pageActions, pageProblems } from '../../../../../framework/core/engines/page';
import { standInData, standInWalls } from '../../../../../framework/core/amberx-db-standin';
import { createAmberxDb } from '../../../../../framework/core/amberx-db';
import { createStore, type StoreContext } from '../store';
import * as SB from '../subbuilds';
import { ID, OWNER, isMain, type Phases } from './test-setup';
import { liveOf, defaultView, PLAN_FILTERS, SUBS_FOLD } from './shared';
import { plansSection, byAppSection } from './plans';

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
    const addedApp = await tap(block(p, 'form', 'new-app').actions[0], { name: 'Expenses', description: 'The expense tracker' });
    p = await page();
    const appRow = block(p, 'grid', 'apps').rows.find((r: any) => r.id === addedApp.app?.id);
    check('an app is added, opens with its fields, and can be taken off (asked first)', addedApp.ok && appRow?.open === true && typeof inMenu(appRow.menu, 'remove').confirm === 'string', addedApp);
    await go('by-app');
    p = await page();
    sound(p, 'by app');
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

    /* ---------------------------------------------------------------- sub builds under their build, and the pieces line on every build (p-7955f404) */
    await subBuildsAndPieces(h);
  },
};

/** Sub builds set in under their build and the pieces line on every build's row, drawn as the Plans and By app lists draw them, phone and wide. */
async function subBuildsAndPieces(h: any): Promise<void> {
  const { check } = h;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const plan = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `q${i + 1}`, title: `Plan step ${i + 1}`, text: '', status: 'todo' }));
  const piece = (id: string, covers: string[], extra: any = {}) => ({ id, title: `Piece ${id}`, text: '', covers, status: 'todo', minutes: 10, after: [], ...extra });
  const parent = (extra: any = {}): any => ({
    id: 'p-1', kind: 'plan', title: 'Desktop windows', type: 'feature', status: 'landed', notes: '', updatedAt: '2027-01-01T08:00:00Z', pr: 41,
    steps: [{ id: 'q1', title: 'Windows', text: '', status: 'done' }, { id: 'q2', title: 'Title bar', text: '', status: 'failed', movedTo: 'p-2', movedWhy: 'CI red on the banner test' }, { id: 'q3', title: 'Snap', text: '', status: 'failed', movedTo: 'p-2', movedWhy: 'CI red on the banner test' }],
    ...extra,
  });
  const sub = (extra: any = {}): any => ({
    id: 'p-2', kind: 'plan', title: 'Title bar and snap', type: 'fix', status: 'pending', notes: '', updatedAt: '2027-01-01T09:00:00Z', parentId: 'p-1', subWaiting: true,
    origin: { failedStep: 'q2', why: 'CI red on the banner test', branch: 'claude/pv1-p-1', tries: [{ n: 1, did: 'Drew it', stopped: 'CI red', next: 'Banner frame' }] }, steps: plan(2), ...extra,
  });
  const other = (extra: any = {}): any => ({ id: 'p-9', kind: 'plan', title: 'Another plan', type: 'feature', status: 'planned', notes: '', updatedAt: '2027-01-01T07:00:00Z', steps: plan(1), ...extra });
  let n = 0;
  /** A drawing of Plans with every status shown (a landed build is in the list), as the screen makes one. */
  const draw = (items: any[], narrow = false, o: { doc?: any; q?: string; type?: string[]; sort?: string; dir?: 'asc' | 'desc' } = {}) => {
    const view = defaultView();
    view.plans.status = [...PLAN_FILTERS];
    if (o.type) view.plans.type = o.type;
    if (o.sort) { view.plans.sort = o.sort; view.plans.dir = o.dir ?? 'asc'; }
    const live = liveOf({ n: ++n } as any);
    live.section = 'plans';
    if (o.q) live.q.plans = o.q;
    return { ctx: {} as any, doc: o.doc ?? { rev: 1, items, apps: [] }, live, view, narrow, at: Date.parse('2027-01-01T10:00:00Z'), lock: undefined, apps: [] } as any;
  };
  const gridOf = (d: any) => plansSection(d).find((b: any) => b.kind === 'grid' && b.id === 'plans');
  const ids = (g: any) => g.rows.map((r: any) => r.id);
  const rowOf = (g: any, id: string) => g.rows.find((r: any) => r.id === id);
  const valid = (g: any) => pageProblems({ kind: 'page', screen: 'build-studio', title: 't', address: 'view:x', blocks: [g] });
  const chipOf = (r: any) => r.cells.map((c: any) => c.chip?.label).find(Boolean);

  // the parent landed; its sub build waiting, running, failed, landed: phone and wide
  for (const [name, over, line, open] of [
    ['waiting', { status: 'pending', subWaiting: true }, '1 sub build, waiting for you', true],
    ['running', { status: 'building', subWaiting: false }, '1 sub build, running', false],
    ['failed', { status: 'failed', subWaiting: false }, '1 sub build, failed', false],
    ['landed', { status: 'landed', subWaiting: false }, '1 sub build, landed', false],
  ] as Array<[string, any, string, boolean]>) {
    for (const narrow of [false, true]) {
      const where = `sub build ${name}, ${narrow ? 'on a phone' : 'wide'}`;
      const g = gridOf(draw([sub(over), other(), parent()], narrow));
      check(`${where}: Plans draws a valid grid, one cell per column`, valid(g).length === 0 && g.rows.every((r: any) => r.cells.length === g.columns.length), valid(g));
      const p = rowOf(g, 'p-1');
      check(`${where}: the build's row has the fold arrow and "${line}"`, p.cells[0].sub.startsWith(`${open ? '▾' : '▸'} ${line}`) && p.subs?.count === 1 && p.subs.open === open, p.cells[0]);
      check(`${where}: the build says "Landed, 2 steps moved to a sub build", never just Landed`, chipOf(p) === 'Landed, 2 steps moved to a sub build', p.cells);
      check(`${where}: the fold press is in the build's menu, a command with an address`, p.menu[0].command === `${ID}.${SUBS_FOLD}` && same(p.menu[0].args, { id: 'p-1', open: !open }), p.menu[0]);
      if (open) {
        check(`${where}: the sub build stands right under its build`, ids(g).length === 3 && ids(g).indexOf('p-2') === ids(g).indexOf('p-1') + 1, ids(g));
        const s2 = rowOf(g, 'p-2');
        check(`${where}: the sub build's row is set in, joined by a line, with the Sub build chip`, s2.depth === 1 && s2.sub === true && s2.joined === true && s2.cells[0].text.startsWith('└─ ') && s2.cells[0].chips.some((c: any) => c.label === 'Sub build'), s2.cells[0]);
        check(`${where}: it keeps its own status; a tap opens the sub build, and its menu goes to the build it came from`, chipOf(s2) !== chipOf(p) && s2.action.args.id === 'p-2' && s2.menu[0].id === 'parent-open' && s2.menu[0].args.id === 'p-1', [chipOf(s2), s2.action]);
      } else check(`${where}: folded away by default, the sub build's row is not drawn`, !ids(g).includes('p-2'), ids(g));
      if (!narrow) check(`${where}: each keeps its own steps count`, p.cells[2].text === '1 of 3' && (!open || rowOf(g, 'p-2').cells[2].text === '0 of 2'), p.cells);
    }
  }
  // the parent moves on (it is not landed): no "Landed" words; a sub build whose build is not in the list says whose it is
  {
    const g = gridOf(draw([sub()]));
    check('a sub build whose build is not in the list stands alone, marked a sub build of it', rowOf(g, 'p-2').cells[0].chips.some((c: any) => c.label === 'Sub build') && /sub build of p-1/.test(rowOf(g, 'p-2').cells[0].sub) && rowOf(g, 'p-2').joined === false, rowOf(g, 'p-2').cells[0]);
  }

  // folded and open kept after a reload: saved by the real store (Postgres on axHub), read by a fresh one
  {
    const sd = standInData();
    const db = createAmberxDb({ sql: standInWalls({ query: (text: string, params: unknown[] = []) => sd.query(text, params) }) });
    await db.migrate();
    const tableOf = (tb: string) => { const x = db.table(OWNER, tb); return { get: (r: string) => x.get(r, null), put: (r: string, v: unknown) => x.put(r, v), delete: (r: string) => x.delete(r), rows: () => x.ids() }; };
    const ctx = { table: tableOf, settings: db.settings(OWNER) } as unknown as StoreContext;
    const start: any = await createStore(ctx).load();
    start.items = [parent(), sub(), other()];
    check('(reload) nothing kept: open while the sub build waits', ids(gridOf(draw([], false, { doc: start }))).includes('p-2'));
    SB.setSubsOpen(start, start.items, 'p-1', false);
    await createStore(ctx).save(start);
    const back1: any = await createStore(ctx).load();
    let g = gridOf(draw([], false, { doc: back1 }));
    check('folded is kept after a reload: the sub build stays folded away, the arrow says so', !ids(g).includes('p-2') && rowOf(g, 'p-1').cells[0].sub.startsWith('▸ 1 sub build, waiting for you'), ids(g));
    SB.setSubsOpen(back1, back1.items, 'p-1', true);
    await createStore(ctx).save(back1);
    const back2: any = await createStore(ctx).load();
    g = gridOf(draw([], true, { doc: back2 }));
    check('open is kept after a reload (on a phone too)', ids(g).indexOf('p-2') === ids(g).indexOf('p-1') + 1 && rowOf(g, 'p-1').cells[0].sub.startsWith('▾ '), ids(g));
    // a landed sub build is folded by default; opened by him, it stays open after a reload
    back2.items = [parent(), sub({ status: 'landed', subWaiting: false })];
    SB.setSubsOpen(back2, back2.items, 'p-1', true);
    await createStore(ctx).save(back2);
    check('an opened build with a landed sub build stays open after a reload', ids(gridOf(draw([], false, { doc: await createStore(ctx).load() }))).includes('p-2'));
  }

  // search, filters and sorting keep the pair together: a hit on one shows the other, folded
  for (const narrow of [false, true]) {
    const where = narrow ? 'on a phone' : 'wide';
    const items = [other(), parent(), sub({ status: 'landed', subWaiting: false })]; // folded by default
    let g = gridOf(draw(items, narrow, { q: 'snap' }));
    check(`search, ${where}: a hit on the sub build shows its build too, folded`, same(ids(g), ['p-1', 'p-2']) && rowOf(g, 'p-1').folded === true && !rowOf(g, 'p-2').folded, ids(g));
    g = gridOf(draw(items, narrow, { q: 'desktop' }));
    check(`search, ${where}: a hit on the build shows its sub build too (even folded away), drawn folded`, same(ids(g), ['p-1', 'p-2']) && rowOf(g, 'p-2').folded === true && !rowOf(g, 'p-1').folded, ids(g));
    g = gridOf(draw(items, narrow, { type: ['fix'] }));
    check(`filter, ${where}: a type filter that fits only the sub build keeps its build with it`, same(ids(g), ['p-1', 'p-2']) && rowOf(g, 'p-1').folded === true, ids(g));
    const open = [other({ title: 'Zebra plan' }), parent(), sub()];
    for (const dir of ['asc', 'desc'] as const) {
      g = gridOf(draw(open, narrow, { sort: 'title', dir }));
      const order = ids(g);
      check(`sort by title ${dir}, ${where}: the pair moves as one, the sub build right under its build`, order.length === 3 && order.indexOf('p-2') === order.indexOf('p-1') + 1 && order[dir === 'asc' ? 2 : 0] === 'p-9', order);
    }
    g = gridOf(draw(open, narrow, { q: 'zebra' }));
    check(`search, ${where}: a hit on neither leaves the pair out`, same(ids(g), ['p-9']), ids(g));
  }

  // the pieces line on every build's row
  const lineOf = (g: any, id: string) => String(rowOf(g, id)?.cells[0].sub ?? '');
  for (const narrow of [false, true]) {
    const where = narrow ? 'on a phone' : 'wide';
    // a running build, counting live
    const run: any = other({ id: 'p-20', title: 'Running build', status: 'building', steps: plan(2), buildSteps: [piece('a', ['q1'], { status: 'running' }), piece('b', ['q1'], { after: ['a'] }), piece('c', ['q2'], { status: 'done' })] });
    const d = draw([run], narrow);
    check(`pieces, ${where}: a running build's row has the pieces line`, lineOf(gridOf(d), 'p-20').includes('2 plan steps, 3 pieces: 1 done, 1 running, 1 to go'), lineOf(gridOf(d), 'p-20'));
    run.buildSteps[0].status = 'done'; run.buildSteps[1].status = 'running';
    check(`pieces, ${where}: it counts live: the next drawing has the new numbers`, lineOf(gridOf(d), 'p-20').includes('2 plan steps, 3 pieces: 2 done, 1 running, 0 to go'), lineOf(gridOf(d), 'p-20'));
    // being split, then split
    const split: any = other({ id: 'p-21', title: 'Split build', status: 'splitting', steps: plan(3) });
    const ds = draw([split], narrow);
    check(`pieces, ${where}: while it is being split the row says so`, lineOf(gridOf(ds), 'p-21').includes('3 plan steps, being split into pieces'), lineOf(gridOf(ds), 'p-21'));
    Object.assign(split, { status: 'building', buildSteps: [piece('a', ['q1']), piece('b', ['q2']), piece('c', ['q3']), piece('d', ['q3'])] });
    check(`pieces, ${where}: the number is there the moment the split is done`, lineOf(gridOf(ds), 'p-21').includes('3 plan steps, 4 pieces: 0 done, 0 running, 4 to go'), lineOf(gridOf(ds), 'p-21'));
    // stopped (back to planned) and landed: read from the pieces it kept
    const stopped: any = other({ id: 'p-22', title: 'Stopped build', status: 'planned', steps: plan(2), keptPieces: [piece('a', ['q1'], { status: 'done', ended: 'Done' }), piece('b', ['q2'], { status: 'running', ended: 'Stopped while running' })] });
    const landed: any = other({ id: 'p-23', title: 'Landed build', status: 'landed', steps: plan(1), keptPieces: [piece('a', ['q1'], { status: 'done', ended: 'Landed' })] });
    const one: any = other({ id: 'p-24', title: 'One piece build', status: 'building', steps: plan(1), buildSteps: [piece('only', ['q1'], { status: 'running' })] });
    const g = gridOf(draw([stopped, landed, one], narrow));
    check(`pieces, ${where}: a stopped build still has its line`, /2 plan steps, 2 pieces: 1 done, 1 running, 0 to go/.test(lineOf(g, 'p-22')), lineOf(g, 'p-22'));
    check(`pieces, ${where}: a landed build still has its line`, /1 plan step, 1 piece: 1 done/.test(lineOf(g, 'p-23')), lineOf(g, 'p-23'));
    check(`pieces, ${where}: one step and one piece`, lineOf(g, 'p-24').includes('1 plan step, 1 piece: 0 done, 1 running, 0 to go'), lineOf(g, 'p-24'));
    check(`pieces, ${where}: a plan with no pieces has no pieces line`, !/piece/.test(lineOf(gridOf(draw([other()], narrow)), 'p-9')));
    check(`pieces, ${where}: the grid stays valid`, valid(g).length === 0, valid(g));
  }

  // By app: the same pairs in an app's plans
  {
    const d = draw([parent({ app: 'media-drop' }), sub({ app: 'media-drop' })]);
    d.live.apps.add('media-drop');
    const inner = byAppSection(d).find((b: any) => b.id === 'by-app').rows.find((r: any) => r.id === 'media-drop').detail[0];
    check('By app: an app\'s plans set the sub build in under its build, with the Sub build chip and the status words', same(inner.rows.map((r: any) => r.id), ['p-1', 'p-2']) && inner.rows[1].cells[0].chips.some((c: any) => c.label === 'Sub build')
      && inner.rows[0].cells.some((c: any) => c.chip?.label === 'Landed, 2 steps moved to a sub build') && valid(inner).length === 0, inner.rows.map((r: any) => r.cells[0]));
  }
}

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/plans.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
