/**
 * The splitter's pieces (pieces.ts), by themselves: pure, no store, no screen.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/pieces.test.ts
 *
 * Fails when:
 *   - a piece that covers two plan steps is counted twice, does not stand under the first, or is not named under the other
 *   - a build with one step and one piece does not read as one of one
 *   - a stopped or a landed build loses its pieces, or they do not say how each one ended
 *   - a build being split does not say so, or its number is not there the moment the split is done
 *   - a piece with no covers is not on top, under "Getting ready"
 *   - the counts do not follow a piece's state as it changes (the live case)
 *   - the line is not in exactly the form "7 plan steps, 25 pieces: 8 done, 6 running, 11 to go"
 *   - pieces can be mistaken for his own sub-steps, or reading them changes the build
 */
import * as M from './model';
import * as P from './pieces';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;

let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)}` : ''}`);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const plan = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `q${i + 1}`, title: `Plan step ${i + 1}`, text: '', status: 'todo' }));
const piece = (id: string, covers: string[], extra: M.Rec = {}) => ({ id, title: `Piece ${id}`, text: '', covers, status: 'todo', minutes: 10, after: [], ...extra });
const build = (extra: M.Rec): M.Item => ({ id: 'p-1', kind: 'plan', title: 'A build', status: 'building', steps: plan(2), ...extra });

/* ---------------------------------------------------------------- a piece that covers two plan steps */
{
  const it = build({ steps: plan(3), buildSteps: [piece('a', ['q2', 'q1']), piece('b', ['q2']), piece('c', ['q3'], { status: 'done' })] });
  const r = P.buildPieces(it);
  const g = Object.fromEntries(r.groups.map((x) => [x.id, x]));
  check('a piece that covers two plan steps stands under the first of them in the plan\'s order', same(g.q1!.pieces.map((p) => p.id), ['a']) && r.pieces[0]!.under === 'q1' && same(r.pieces[0]!.alsoFor, ['q2']), r.pieces[0]);
  check('and is named under the other, never counted there', same(g.q2!.pieces.map((p) => p.id), ['b']) && same(g.q2!.named.map((p) => [p.id, p.counted, p.standsUnderN]), [['a', false, 1]]) && g.q2!.total === 1 && /stands under plan step 1/.test(g.q2!.named[0]!.words), g.q2);
  check('so the total is right: three pieces, not four', r.totals.pieces === 3 && r.groups.reduce((n, x) => n + x.total, 0) === 3, r.totals);
  check('no "Getting ready" group when every piece covers a plan step', !r.groups.some((x) => x.gettingReady) && r.groups.length === 3);
  check('a plan step whose pieces are all done is ticked off, and has its count in the plan\'s words', g.q3!.ticked && g.q3!.count === '1 of 1 piece done' && !g.q1!.ticked && g.q1!.count === '0 of 1 piece done');
}

/* ---------------------------------------------------------------- a build with one step and one piece */
{
  const it = build({ steps: plan(1), buildSteps: [piece('only', ['q1'], { status: 'running', model: 'opus', minutes: 25 })] });
  const r = P.buildPieces(it);
  check('one plan step and one piece: one group, one piece under it', r.groups.length === 1 && r.groups[0]!.total === 1 && r.groups[0]!.count === '0 of 1 piece done', r.groups);
  check('its line is singular', r.line === '1 plan step, 1 piece: 0 done, 1 running, 0 to go', r.line);
  const p = r.pieces[0]!;
  check('a piece has its state, model and minutes', p.state === 'running' && p.stateLabel === 'Running' && p.model === 'opus' && p.minutes === 25 && p.waits === '' && !('ended' in p), p);
}

/* ---------------------------------------------------------------- a piece with no covers: "Getting ready" */
{
  const it = build({ buildSteps: [piece('x', ['q1']), piece('shape', []), piece('y', ['q2']), piece('stray', ['zz'])] });
  const r = P.buildPieces(it);
  check('pieces the splitter made by itself stand on top, under "Getting ready"', r.groups[0]!.gettingReady && r.groups[0]!.title === 'Getting ready' && r.groups[0]!.n === 0 && same(r.groups[0]!.pieces.map((p) => p.id), ['shape', 'stray']), r.groups[0]);
  check('and are counted once in the build', r.totals.pieces === 4 && r.groups.reduce((n, x) => n + x.total, 0) === 4 && r.groups.length === 3);
}

/* ---------------------------------------------------------------- what a piece waits for, and its slot */
{
  const it = build({ buildSteps: [piece('a', ['q1'], { status: 'running' }), piece('b', ['q1'], { after: ['a'], waitWhy: 'it reads the model' }), piece('c', ['q2'], { status: 'running' })] });
  const doc: M.Doc = { rev: 1, items: [{ id: 'p-0', title: 'Other', status: 'building', steps: [{ id: 'o1', title: 'o', status: 'running', runAt: '2026-12-31T09:00:00Z' }] }, it] };
  (it.buildSteps as M.Rec[])[0]!.runAt = '2026-12-31T10:00:00Z';
  (it.buildSteps as M.Rec[])[2]!.runAt = '2026-12-31T11:00:00Z';
  const r = P.buildPieces(it, { doc });
  check('a piece says what it waits for and why', same(r.pieces[1]!.waitsFor.map((w) => w.n), [1]) && r.pieces[1]!.waits === 'Waits for piece 1 (Piece a): it reads the model', r.pieces[1]);
  check('a running piece has the step slot it runs in', r.pieces[0]!.slot === 2 && r.pieces[2]!.slot === 3 && r.pieces[1]!.slot === 0, r.pieces.map((p) => p.slot));
}

/* ---------------------------------------------------------------- live: the counts follow the states */
{
  const it = build({ buildSteps: [piece('a', ['q1']), piece('b', ['q1'], { after: ['a'] }), piece('c', ['q2'])] });
  const before = P.buildPieces(it);
  check('at the start nothing is done', before.line === '2 plan steps, 3 pieces: 0 done, 0 running, 3 to go', before.line);
  (it.buildSteps as M.Rec[])[0]!.status = 'running';
  const mid = P.buildPieces(it);
  check('a piece that starts counts as running', mid.line === '2 plan steps, 3 pieces: 0 done, 1 running, 2 to go' && mid.groups[0]!.running === 1, mid.line);
  (it.buildSteps as M.Rec[])[0]!.status = 'done';
  (it.buildSteps as M.Rec[])[1]!.status = 'running';
  const later = P.buildPieces(it);
  check('a piece that is done counts as done, and the one after it no longer waits', later.line === '2 plan steps, 3 pieces: 1 done, 1 running, 1 to go' && later.groups[0]!.count === '1 of 2 pieces done' && later.pieces[1]!.waits === '', later);
  (it.buildSteps as M.Rec[])[1]!.status = 'done';
  const ticked = P.buildPieces(it);
  check('the plan step is ticked off once all of its pieces are done', ticked.groups[0]!.ticked && ticked.groups[0]!.count === '2 of 2 pieces done' && !ticked.groups[1]!.ticked);
  check('while a build runs its groups are open', ticked.groups.every((g) => g.open && !g.foldChosen));
}

/* ---------------------------------------------------------------- the fold state is kept per build */
{
  const it = build({ buildSteps: [piece('a', ['q1']), piece('b', ['q2'])] });
  const other = { ...it, id: 'p-2' };
  const folds = P.setFold(undefined, it.id, 'q1', false);
  const r = P.buildPieces(it, { folds });
  check('a group he folded stays folded on that build only', !r.groups[0]!.open && r.groups[0]!.foldChosen && r.groups[1]!.open && P.buildPieces(other, { folds }).groups.every((g) => g.open));
  check('setting a fold leaves the old choices as they were', same(P.setFold(folds, it.id, 'q2', false), { 'p-1': { q1: false, q2: false } }) && same(folds, { 'p-1': { q1: false } }));
  check('clearing puts the build back on the default', same(P.clearFolds(folds, it.id), {}) && P.buildPieces(it, { folds: P.clearFolds(folds, it.id) }).groups.every((g) => g.open));
  const planned = build({ status: 'planned', keptPieces: [piece('a', ['q1'], { ended: 'Stopped' })] });
  check('a build that does not run is folded by default', P.buildPieces(planned).groups.every((g) => !g.open));
}

/* ---------------------------------------------------------------- a stopped and a landed build */
{
  const stopped = build({ status: 'planned', keptPieces: [piece('a', ['q1'], { status: 'done', ended: 'Done' }), piece('b', ['q2'], { status: 'running', ended: 'Stopped while running' }), piece('c', ['q2'])] });
  const r = P.buildPieces(stopped);
  check('a stopped build\'s pieces are read from keptPieces', r.source === 'kept' && r.over && !r.running && r.totals.pieces === 3, r);
  check('each says how it ended (what was kept, else read from its state)', same(r.pieces.map((p) => p.ended), ['Done', 'Stopped while running', 'Never started']), r.pieces.map((p) => p.ended));
  check('its line counts them as they ended', r.line === '2 plan steps, 3 pieces: 1 done, 1 running, 1 to go', r.line);
  const landed = build({ status: 'landed', buildSteps: [piece('a', ['q1'], { status: 'done' })], keptPieces: [piece('a', ['q1'], { status: 'done', ended: 'Landed' }), piece('b', ['q2'], { status: 'skipped' })] });
  const l = P.buildPieces(landed);
  check('a landed build reads its kept pieces, even with build steps left', l.source === 'kept' && same(l.pieces.map((p) => p.ended), ['Landed', 'Skipped']) && l.groups.every((g) => g.ticked), l);
  const landedLive = build({ status: 'landed', buildSteps: [piece('a', ['q1'], { status: 'done' }), piece('b', ['q2'], { status: 'todo' })] });
  check('a landed build with no kept pieces reads its build steps, and says how each ended', same(P.buildPieces(landedLive).pieces.map((p) => p.ended), ['Done', 'Not needed: the build landed']));
  const running = build({ buildSteps: [piece('a', ['q1'], { status: 'running' })], keptPieces: [piece('old', ['q1'], { status: 'failed', ended: 'Failed' })] });
  const rr = P.buildPieces(running);
  check('while a build runs the live pieces win over kept ones', rr.source === 'live' && same(rr.pieces.map((p) => p.id), ['a']) && !('ended' in rr.pieces[0]!));
}

/* ---------------------------------------------------------------- a build being split */
{
  const it = build({ status: 'splitting', steps: plan(7) });
  const r = P.buildPieces(it);
  check('while it is being split the line says so', r.splitting && r.source === 'none' && r.line === '7 plan steps, being split into pieces', r.line);
  it.buildSteps = Array.from({ length: 25 }, (_, i) => piece(`b${i + 1}`, [`q${(i % 7) + 1}`]));
  const done = P.buildPieces(it);
  check('the number is there the moment the split is done', !done.splitting && done.line === '7 plan steps, 25 pieces: 0 done, 0 running, 25 to go', done.line);
  check('a plan not sent yet says it has no pieces yet', P.piecesLine(build({ status: 'planned', steps: plan(2) })) === '2 plan steps, not split into pieces yet');
}

/* ---------------------------------------------------------------- the line's exact wording */
{
  const states = [...Array(8).fill('done'), ...Array(6).fill('running'), ...Array(11).fill('todo')];
  const it = build({ steps: plan(7), buildSteps: states.map((s, i) => piece(`b${i + 1}`, [`q${(i % 7) + 1}`], { status: s })) });
  check('the line is exactly "7 plan steps, 25 pieces: 8 done, 6 running, 11 to go"', P.piecesLine(it) === '7 plan steps, 25 pieces: 8 done, 6 running, 11 to go', P.piecesLine(it));
  check('a failed piece is still to go', P.lineOf({ planSteps: 2, pieces: 3, done: 1, running: 0, toGo: 2 }) === '2 plan steps, 3 pieces: 1 done, 0 running, 2 to go');
  check('the count in the plan\'s words', P.countWords(2, 3) === '2 of 3 pieces done' && P.countWords(0, 0) === '');
}

/* ---------------------------------------------------------------- read only, and not his sub-steps */
{
  const it = build({ steps: [{ id: 'q1', title: 'Mine', status: 'todo', subSteps: [{ id: 'u1', title: 'his own', text: '' }] }, plan(2)[1]], buildSteps: [piece('a', ['q1']), piece('b', ['q2'])] });
  const was = JSON.stringify(it);
  const r = P.buildPieces(it, { folds: P.setFold({}, it.id, 'q1', false) });
  check('reading pieces changes nothing on the build', JSON.stringify(it) === was);
  check('a piece is its own kind, read only, never one of his sub-steps', r.pieces.every((p) => P.isPiece(p) && p.kind === 'piece' && p.readOnly) && !P.isPiece(it.steps[0].subSteps[0]) && P.PIECE_KIND !== P.SUB_STEP_KIND);
  check('his sub-steps are not mixed in with the pieces', r.groups[0]!.pieces.every((p) => p.id !== 'u1') && r.totals.pieces === 2);
  check('piecesUnder finds one group', P.piecesUnder(it, 'q2')?.total === 1 && P.piecesUnder(it, 'nope') === null);
}

console.log(`pieces: ${passed} passed, ${failed} failed`);
if (failed) proc.exit(1);
