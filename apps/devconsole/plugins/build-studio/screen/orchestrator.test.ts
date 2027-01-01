/**
 * Build Studio's screen tests, The orchestrator: the step slot badges, the slots dialog, the builds and their animations, the queue and the pause.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/orchestrator.test.ts
 *
 * Its checks are phases of the one walk through the screen (screen/test-setup.ts, SEQUENCE); screen.test.ts runs them
 * with all the others. Run by itself, the walk runs up to its last phase and only its own checks are counted.
 *
 * Fails when the step slots are not one badge each, a free one does not say free, a busy one does not scroll or animate; the slots dialog does not open on the tapped row; building, CI, merging and landing have no animation; builds at once is on the main screen; the queue or the pause does not work;
 * a sub build is not set in under its build (joined, Sub build chip, fold line, kept after a reload, the pair kept
 * together by filters and sorting), the parent says just Landed, a sub build waiting for Brett shows as queued, or an
 * open build's plan steps lack their pieces (count, tick, a piece for two steps, "Getting ready", the pieces line, live,
 * after a stop or a landing), on a phone or wide.
 */
import { pageActions, pageProblems } from '../../../../../framework/core/engines/page';
import * as M from '../model';
import * as SB from '../subbuilds';
import { buildsSection, queueSection, PIECES_IN_OPEN_BUILD } from './orchestrator';
import { liveOf, defaultView } from './shared';
import { foldPieces } from './steps';
import { ID, isMain, type Phases } from './test-setup';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const phases: Phases = {
  'orchestrator': async (h) => {
    const { check, run, say, page, block, blocksOf, tap, inMenu, go, sound } = h;
    const { made, second } = h.s;
    let p: any;
    /* ---------------------------------------------------------------- the orchestrator: slot badges, the dialog, the animations */

    await run('pipeline.hello', { adapter: 'test-pipeline', label: 'Test pipeline', state: 'working' });
    const report = (r: Record<string, unknown>) => run('pipeline.report', { report: r });
    await report({ id: made.plan.id, status: 'building' });
    const buildSteps = (await run('plan', { id: made.plan.id, by: 'test' })).plan.steps;
    await report({ id: made.plan.id, steps: [{ id: buildSteps[0].id, status: 'running' }] });
    await go('builds');
    p = await page();
    sound(p, 'orchestrator');
    const badges = block(p, 'badges', 'slots');
    const slotsTotal = (await run('pipeline.slots', {})).slots.total;
    check('the step slots are one badge each, in one row', badges.items.length === slotsTotal && slotsTotal === 6 && p.blocks.filter((b: any) => b.kind === 'badges').length === 1, badges.items.length);
    check('a free slot says free', badges.items.slice(1).every((b: any) => b.text === 'free' && !b.ticker && !b.anim), badges.items.slice(1));
    const busy = badges.items[0];
    check('a busy slot scrolls what it is doing across the badge', typeof busy.ticker === 'string' && busy.ticker.includes(buildSteps[0].title) && busy.ticker.includes('Fix the queue crash') && /step 1 of/.test(busy.ticker), busy);
    check('and animates as its build\'s status', busy.anim === 'building', busy.anim);
    check('the page asks to be read again by itself while something runs', p.refresh >= 2 && p.refresh <= 10, p.refresh);
    const noCap = ['plans', 'by-app', 'apps', 'builds', 'queue', 'test-lane', 'test-runs', 'fixes', 'archive'];
    let capOnScreen = false;
    for (const sec of noCap) { await go(sec); const x = await page(); if (pageActions(x).some((a) => [`${ID}.builds-at-once`, `${ID}.step-slots`].includes(a.command)) || blocksOf(x).some((b) => b.kind === 'form' && b.fields.some((f: any) => /builds at once/i.test(f.label)))) capOnScreen = true; }
    check('builds at once is not on the main screen: it lives in settings', !capOnScreen);
    await go('builds');

    const tapped = await tap(badges.items[1].action);
    p = await page();
    sound(p, 'slots dialog');
    const slotGrid = block(p, 'grid', 'slots');
    check('a tap on a badge opens a dialog with every slot in a grid', tapped.ok && p.dialog?.id === 'slots' && slotGrid.rows.length === slotsTotal, p.dialog?.id);
    check('the tapped row is open and flashing (and takes the keyboard); no other is', slotGrid.rows[1].open === true && slotGrid.rows[1].flash === true && slotGrid.rows.filter((r: any) => r.open).length === 1 && slotGrid.rows.filter((r: any) => r.flash).length === 1, slotGrid.rows.map((r: any) => [r.open, r.flash]));
    await tap(slotGrid.rows[0].action);
    p = await page();
    const openSlot = block(p, 'grid', 'slots').rows[0];
    const facts = openSlot.detail.find((b: any) => b.kind === 'facts').items.map((f: any) => f.label);
    check('a tap on a row shows everything about it: the build, the step, the lane, the model, since when, the files', openSlot.open === true && ['Build', 'Step', 'Lane', 'Model', 'Running since', 'Steps done', 'Files'].every((l) => facts.includes(l)), facts);
    const slotActs = openSlot.detail.find((b: any) => b.kind === 'actions').items;
    check('and what can be done about it: open the build, stop the step (asked first)', slotActs.some((a: any) => a.id === 'build') && typeof slotActs.find((a: any) => a.id === 'kill')?.confirm === 'string', slotActs.map((a: any) => a.id));
    await tap(slotGrid.rows[0].action);
    check('a second tap closes the row', block(await page(), 'grid', 'slots').rows[0].open === false);
    await tap(slotActs.find((a: any) => a.id === 'build'));
    p = await page();
    const buildRow = block(p, 'grid', 'builds').rows.find((r: any) => r.id === made.plan.id);
    check('Open the build closes the dialog and opens the build in the orchestrator, on that step', !p.dialog && p.section === 'builds' && buildRow?.open === true && block(p, 'grid', 'steps').rows.find((r: any) => r.id === buildSteps[0].id)?.open === true, [p.dialog?.id, p.section, buildRow?.open]);
    const buildFacts = buildRow.detail.find((b: any) => b.kind === 'facts').items.map((f: any) => f.label);
    check('an open build shows its status, times, lane, model and what happened', ['Status', 'Queued', 'Started', 'Finished', 'Lane', 'Model'].every((l) => buildFacts.includes(l)) && buildRow.detail.some((b: any) => b.kind === 'section' && b.id === 'history'), buildFacts);
    check('a running build can be stopped (asked first) and its running step too', typeof pageActions(p).find((a) => a.id === 'stop')?.confirm === 'string' && block(p, 'grid', 'steps').rows[0].menu.some((m: any) => m.id === 'kill'));
    const chipOf = async (id: string) => block(await page(), 'grid', 'builds').rows.find((r: any) => r.id === id)?.cells[1].chip;
    check('building has its animation', (await chipOf(made.plan.id)).anim === 'building');
    await report({ id: made.plan.id, steps: buildSteps.map((x: any) => ({ id: x.id, status: 'done' })) });
    await report({ id: made.plan.id, status: 'testing', ci: { state: 'running' } });
    check('CI has its animation, and says so in words', (await chipOf(made.plan.id)).anim === 'ci' && /CI/.test((await chipOf(made.plan.id)).label));
    await report({ id: made.plan.id, status: 'built' });
    await report({ id: made.plan.id, status: 'landing' });
    check('merging has its animation', (await chipOf(made.plan.id)).anim === 'merging' && (await chipOf(made.plan.id)).label === 'Merging');
    await report({ id: made.plan.id, status: 'landed' });
    await run('filter', { list: 'builds', key: 'status', value: 'done' });
    check('landing has its animation: a build that just landed lights up', (await chipOf(made.plan.id)).anim === 'landed' && (await chipOf(made.plan.id)).label === 'Landed');
    check('with nothing running every slot is free again', block(await page(), 'badges', 'slots').items.every((b: any) => b.text === 'free'));
    const spoken = await say('show slot 3');
    check('by voice: "show slot 3" opens the dialog on it and says what is there', spoken.ok && spoken.command === `${ID}.slots` && spoken.slot === 3 && /Slot 3 is free/.test(spoken.said) && (await page()).dialog?.id === 'slots', spoken);
    check('"close the slots" closes it', (await say('close the slots')).ok && !(await page()).dialog);

    await go('queue');
    p = await page();
    sound(p, 'queue');
    const qRow = block(p, 'grid', 'queue').rows.find((r: any) => r.id === second.plan.id);
    check('the queue lists what waits, in order, each with its moves', !!qRow && !!inMenu(qRow.menu, 'queue-move', 'front') && !!inMenu(qRow.menu, 'recall', 'recall-planned'), qRow?.menu?.map((m: any) => m.id));

    await run('dialog', { dialog: 'pause' });
    p = await page();
    sound(p, 'pause dialog');
    const paused = await tap(block(p, 'form', 'pause').actions[0], { why: 'main is red' });
    p = await page();
    check('Pause asks why in a small dialog, pauses, and closes', paused.ok && paused.brake.paused === true && !p.dialog, paused);
    const pausedNote = p.blocks.find((b: any) => b.kind === 'note' && b.id === 'paused');
    check('a paused pipeline says so over the page, with why and the way on', /main is red/.test(pausedNote?.text ?? '') && pausedNote.actions[0].command === `${ID}.resume`, pausedNote);
    await tap(pausedNote.actions[0]);

    /* ---------------------------------------------------------------- sub builds and the splitter's pieces (p-7955f404) */
    {
      const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
      const AT = '2027-01-01T09:00:00Z';
      let n = 0;
      const draw = (doc: any, narrow = false, live = liveOf({ n: ++n } as any), status: string[] = []) => {
        const view = defaultView();
        view.builds.status = status;
        return { ctx: {} as any, doc, live, view, narrow, at: Date.parse('2027-01-01T10:00:00Z'), lock: undefined, apps: [] } as any;
      };
      const reload = (doc: any) => M.normalize(JSON.parse(JSON.stringify(doc)));
      const grid = (blocks: any[], id: string) => blocks.find((b: any) => b.kind === 'grid' && b.id === id);
      const builds = (d: any) => grid(buildsSection(d, 'live', { pieces: true }), 'builds');
      const ids = (g: any) => g.rows.map((r: any) => r.id);
      const rowOf = (g: any, id: string) => g.rows.find((r: any) => r.id === id);
      const chipOf = (r: any) => r.cells.find((c: any) => c.chip)?.chip;
      const valid = (g: any) => pageProblems({ kind: 'page', screen: 'build-studio', title: 't', address: 'view:x', blocks: [g] });
      const walkDetail = (bs: any[], out: any[] = []): any[] => { for (const b of bs ?? []) { out.push(b); if (b.kind === 'section') walkDetail(b.blocks, out); } return out; };
      const stepsOf = (row: any) => walkDetail(row.detail ?? []).find((b: any) => b.kind === 'grid' && b.id === 'steps');
      const plan = (k: number, extra: any = {}) => Array.from({ length: k }, (_, i) => ({ id: `q${i + 1}`, title: `Plan step ${i + 1}`, text: '', status: 'done', ...(extra[`q${i + 1}`] ?? {}) }));
      const piece = (id: string, covers: string[], extra: any = {}) => ({ id, title: `Piece ${id}`, text: '', covers, status: 'todo', minutes: 10, after: [], ...extra });
      const parentOf = () => ({ id: 'p-par', kind: 'plan', title: 'The port', status: 'landed', statusAt: AT, finishedAt: AT, sentAt: AT,
        steps: plan(3, { q2: { status: 'failed', movedTo: 'p-sub', movedWhy: 'the grid test failed' }, q3: { status: 'todo', movedTo: 'p-sub', movedWhy: 'it needs step 2, which failed' } }) });
      const SUB_AS: Record<string, any> = {
        waiting: { status: 'planned', subWaiting: true }, running: { status: 'building', buildSteps: [piece('x', ['q2'], { status: 'running' })] },
        failed: { status: 'failed' }, landed: { status: 'landed', finishedAt: AT },
      };
      const subOf = (as: string) => ({ id: 'p-sub', kind: 'plan', title: 'The port: grid', statusAt: AT, sentAt: AT, parentId: 'p-par',
        origin: { failedStep: 'q2', why: 'the grid test failed', branch: 'claude/port-grid', tries: [{ n: 1, did: 'ran it', stopped: 'red', next: 'move it' }] },
        steps: [{ id: 'q2', title: 'Plan step 2', text: '', status: 'todo' }, { id: 'q3', title: 'Plan step 3', text: '', status: 'todo' }], ...SUB_AS[as] });
      const other = { id: 'p-other', kind: 'plan', title: 'Another build', status: 'building', statusAt: AT, sentAt: AT, steps: plan(1, { q1: { status: 'running' } }) };
      const WORDS: Record<string, string> = { waiting: 'waiting for you', running: 'running', failed: 'failed', landed: 'landed' };

      // the parent landed, its sub build waiting, running, failed and landed; phone and wide
      for (const narrow of [false, true]) {
        const where = narrow ? 'on a phone' : 'wide';
        for (const as of ['waiting', 'running', 'failed', 'landed']) {
          const doc = M.normalize({ items: [parentOf(), other, subOf(as)] });
          const d = draw(doc, narrow);
          if (as !== 'waiting') SB.setSubsOpen(doc, doc.items as any, 'p-par', true);
          const g = builds(d);
          const par = rowOf(g, 'p-par');
          const sub = rowOf(g, 'p-sub');
          check(`sub build ${as}, ${where}: it is a row set in right under the build it came from`, ids(g).indexOf('p-sub') === ids(g).indexOf('p-par') + 1 && sub.kind === 'sub-build' && sub.depth === 1 && sub.joined === true, ids(g));
          check(`sub build ${as}, ${where}: joined to it by a line, with a Sub build chip`, /^└─ /.test(sub.cells[0].text) && sub.cells[0].chips?.some((c: any) => c.label === 'Sub build'), sub.cells[0]);
          check(`sub build ${as}, ${where}: the build says "Landed, 2 steps moved to a sub build", never just Landed`, chipOf(par).label === 'Landed, 2 steps moved to a sub build', chipOf(par));
          check(`sub build ${as}, ${where}: the build's row has the arrow and says how many and how they stand`, par.cells[0].sub.startsWith(`▾ 1 sub build, ${WORDS[as]}`) && par.subs?.count === 1 && par.menu[0].id === 'subs-fold', par.cells[0].sub);
          check(`sub build ${as}, ${where}: each has its own status`, as === 'waiting' ? chipOf(sub).label === 'Waiting for you' && sub.waitsForHim === true : chipOf(sub).label !== chipOf(par).label && !/Queued/.test(chipOf(sub).label), chipOf(sub));
          check(`sub build ${as}, ${where}: a press opens the build it came from`, sub.menu.some((m: any) => m.id === 'parent-open' && m.args.id === 'p-par'), sub.menu.map((m: any) => m.id));
          check(`sub build ${as}, ${where}: every row has one cell per column and the grid is valid`, valid(g).length === 0 && g.rows.every((r: any) => r.cells.length === g.columns.length) && g.columns.length === (narrow ? 2 : 6), valid(g));
        }
      }
      {
        const doc = M.normalize({ items: [parentOf(), other, subOf('waiting')] });
        const q = queueSection(draw(doc));
        check('a sub build waiting for his word is not in the queue: it waits for him, under it', !ids(grid(q, 'queue')).includes('p-sub') && chipOf(rowOf(grid(q, 'queue-waiting'), 'p-sub')).label === 'Waiting for you'
          && rowOf(grid(q, 'queue-waiting'), 'p-sub').menu.some((m: any) => m.command === `${ID}.sub-build.queue`) && /sub build of "The port"/.test(rowOf(grid(q, 'queue-waiting'), 'p-sub').cells[0].sub), grid(q, 'queue-waiting'));
        const queued = M.normalize({ items: [parentOf(), { ...subOf('waiting'), status: 'queued', subWaiting: undefined, queueRank: 1 }] });
        const qg = grid(queueSection(draw(queued)), 'queue');
        check('a queued sub build in the queue is a sub build of its build, named', rowOf(qg, 'p-sub').kind === 'sub-build' && rowOf(qg, 'p-sub').cells[1].chips?.some((c: any) => c.label === 'Sub build') && /sub build of "The port"/.test(rowOf(qg, 'p-sub').cells[1].sub) && rowOf(qg, 'p-sub').cells[0].text === '1', rowOf(qg, 'p-sub').cells);
        const waitingWord = M.normalize({ items: [{ ...parentOf(), status: 'building' }, { ...subOf('waiting'), subWaiting: undefined, subQueue: { by: 'brett', at: AT } }] });
        check('his word given before the build landed: queued once it lands, never "Queued"', chipOf(rowOf(builds(draw(waitingWord)), 'p-sub')).label === 'Queued once its build lands');
      }

      // folded and open are kept after a reload
      {
        let doc: any = M.normalize({ items: [parentOf(), other, subOf('waiting')] });
        SB.setSubsOpen(doc, doc.items, 'p-par', false);
        doc = reload(doc);
        let g = builds(draw(doc));
        check('folded, the sub build is away and the arrow turns, after a reload too', !ids(g).includes('p-sub') && rowOf(g, 'p-par').cells[0].sub.startsWith('▸ 1 sub build, waiting for you') && rowOf(g, 'p-par').menu[0].args.open === true, ids(g));
        doc = M.normalize({ items: [parentOf(), other, subOf('running')] });
        check('a running sub build starts folded', !ids(builds(draw(doc))).includes('p-sub'));
        SB.setSubsOpen(doc, doc.items, 'p-par', true);
        doc = reload(doc);
        g = builds(draw(doc));
        check('opened, it stays open after a reload', ids(g).includes('p-sub') && rowOf(g, 'p-par').subs.open === true, ids(g));
      }

      // filters and sorting keep the pair together; the parent archived
      {
        const doc = M.normalize({ items: [other, { ...other, id: 'p-other2', title: 'Third build' }, parentOf(), subOf('running')] });
        const g = builds(draw(doc, false, undefined, ['pipeline']));
        check('a filter hit on the sub build shows its build too, folded, the pair together whatever the sort', ids(g).includes('p-par') && ids(g).indexOf('p-sub') === ids(g).indexOf('p-par') + 1 && rowOf(g, 'p-par').folded === true && !rowOf(g, 'p-par').detail, ids(g));
        const gone = M.normalize({ items: [other, subOf('waiting')] });
        const ga = builds(draw(gone));
        const alone = rowOf(ga, 'p-sub');
        check('the parent archived: the sub build still shows, a Sub build of its own, not joined', alone.kind === 'sub-build' && alone.joined === false && !/^[├└]/.test(alone.cells[0].text) && /sub build of p-par/.test(alone.cells[0].sub) && alone.cells[0].chips?.some((c: any) => c.label === 'Sub build'), alone.cells[0]);
      }

      // the open build's page: a moved step greyed, a tap opens the sub build
      {
        const doc = M.normalize({ items: [parentOf(), subOf('waiting')] });
        const d = draw(doc);
        d.live.item = 'p-par';
        const par = rowOf(builds(d), 'p-par');
        const moved = rowOf(stepsOf(par), 'q2');
        check('a step that moved stays in the list, greyed, says so and why, and a tap opens the sub build', moved.greyed === true && moved.cells[0].chips?.some((c: any) => c.label === 'Moved to the sub build') && /the grid test failed/.test(moved.cells[0].sub) && moved.action.args.id === 'p-sub', moved);
      }

      // the splitter's pieces under each plan step, with the build's pieces line
      for (const narrow of [false, true]) {
        const where = narrow ? 'on a phone' : 'wide';
        const it = { id: 'p-pc', kind: 'plan', title: 'Pieces build', status: 'building', statusAt: AT, sentAt: AT, steps: plan(3, { q1: { status: 'running' }, q2: { status: 'todo' }, q3: { status: 'todo' } }), buildSteps: [
          piece('a', ['q1', 'q2'], { status: 'running', runAt: '2027-01-01T09:50:00Z', model: 'fable', minutes: 20 }), piece('b', ['q2'], { after: ['a'] }), piece('c', ['q3'], { status: 'done' }), piece('shape', [], { status: 'done' })] };
        const doc = M.normalize({ items: [it] });
        const d = draw(doc, narrow);
        d.live.item = 'p-pc';
        const row = rowOf(builds(d), 'p-pc');
        const st = stepsOf(row);
        check(`pieces, ${where}: the build's row has the line, counting each piece once`, row.cells[0].sub.includes('3 plan steps, 4 pieces: 2 done, 1 running, 1 to go'), row.cells[0].sub);
        check(`pieces, ${where}: the open build's page starts with the line`, row.detail[0].kind === 'note' && row.detail[0].text === '3 plan steps, 4 pieces: 2 done, 1 running, 1 to go', row.detail[0]);
        check(`pieces, ${where}: each plan step has its pieces set in under it, open while it runs; "Getting ready" on top; a piece for two steps stands under the first and is named under the other`,
          same(ids(st), ['getting-ready', 'piece-getting-ready-shape', 'q1', 'piece-q1-a', 'q2', 'piece-q2-b', 'named-q2-a', 'q3', 'piece-q3-c']), ids(st));
        check(`pieces, ${where}: a plan step's row has the count and arrow, ticked off when all are done`, /▾ 0 of 1 piece done/.test(rowOf(st, 'q1').cells[0].sub) && /▾ ✓ 1 of 1 piece done/.test(rowOf(st, 'q3').cells[0].sub), [rowOf(st, 'q1').cells[0].sub, rowOf(st, 'q3').cells[0].sub]);
        check(`pieces, ${where}: a piece has its state, what it waits for, slot, model and minutes; read only`, chipOf(rowOf(st, 'piece-q1-a')).label === 'Running' && /20 min/.test(rowOf(st, 'piece-q1-a').cells[0].sub) && /Waits for piece 1/.test(rowOf(st, 'piece-q2-b').cells[0].sub)
          && st.rows.filter((r: any) => r.kind === 'piece').every((r: any) => r.readOnly === true && !r.action && r.menu.every((m: any) => m.id === 'pieces-fold')), rowOf(st, 'piece-q1-a').cells);
        const plain = rowOf(grid(buildsSection(d, 'live'), 'builds'), 'p-pc');
        check(`pieces, ${where}: until the fold press is registered the open build's steps are as before; the row keeps its line`, PIECES_IN_OPEN_BUILD || (!stepsOf(plain).rows.some((r: any) => r.kind === 'piece') && plain.detail[0].kind !== 'note' && plain.cells[0].sub.includes('3 plan steps, 4 pieces')), ids(stepsOf(plain)));
        check(`pieces, ${where}: no tab of their own`, !buildsSection(d, 'live').some((b: any) => b.kind === 'tabs' || /pieces/i.test(String(b.id ?? '')) && b.kind === 'grid'));
        // live updates while the row is open
        it.buildSteps[0].status = 'done';
        it.buildSteps[1].status = 'running';
        const doc2 = M.normalize({ items: [it] });
        d.doc = doc2;
        const row2 = rowOf(builds(d), 'p-pc');
        check(`pieces, ${where}: live, the line and the piece rows count on while the row stays open`, row2.open === true && row2.cells[0].sub.includes('3 plan steps, 4 pieces: 3 done, 1 running, 0 to go') && chipOf(rowOf(stepsOf(row2), 'piece-q2-b')).label === 'Running' && same(ids(stepsOf(row2)), ids(st)), row2.cells[0].sub);
      }
      {
        const one = M.normalize({ items: [{ id: 'p-one', kind: 'plan', title: 'One piece', status: 'building', statusAt: AT, steps: plan(1, { q1: { status: 'running' } }), buildSteps: [piece('only', ['q1'], { status: 'running' })] }] });
        const d = draw(one);
        d.live.item = 'p-one';
        const row = rowOf(builds(d), 'p-one');
        check('pieces: one plan step and one piece', row.cells[0].sub.includes('1 plan step, 1 piece: 0 done, 1 running, 0 to go') && same(ids(stepsOf(row)), ['q1', 'piece-q1-only']), ids(stepsOf(row)));
        const split = M.normalize({ items: [{ id: 'p-split', kind: 'plan', title: 'Being split', status: 'splitting', statusAt: AT, steps: plan(3, {}) }] });
        check('pieces: while it is being split the row says so', /being split/.test(rowOf(builds(draw(split)), 'p-split').cells[0].sub), rowOf(builds(draw(split)), 'p-split').cells[0].sub);
      }
      for (const [as, status, ended] of [['stopped', 'failed', 'Stopped while running'], ['landed', 'landed', 'Landed']] as const) {
        const it = { id: `p-${as}`, kind: 'plan', title: `A ${as} build`, status, statusAt: AT, finishedAt: AT, steps: plan(2), keptPieces: [piece('a', ['q1'], { status: 'done', ended: 'Done' }), piece('b', ['q2'], { status: status === 'landed' ? 'done' : 'running', ended })] };
        const doc = M.normalize({ items: [it] });
        const d = draw(doc);
        d.live.item = it.id;
        foldPieces(d.live, doc.items[0]!, 'q2', true);
        const row = rowOf(builds(d), it.id);
        check(`pieces, ${as}: the line is kept on its row and its pieces stay readable, with how each ended`, row.cells[0].sub.includes(`2 plan steps, 2 pieces: ${status === 'landed' ? '2 done, 0 running' : '1 done, 1 running'}`) && new RegExp(`ended: ${ended}`).test(rowOf(stepsOf(row), 'piece-q2-b').cells[0].sub) && !rowOf(stepsOf(row), 'piece-q2-b').anim, [row.cells[0].sub, ids(stepsOf(row))]);
      }
    }
  },
};

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/orchestrator.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
