/**
 * The rows every Build Studio table draws for sub builds and the splitter's pieces (rows.ts, build-studio-rows@1) and
 * the drawn parts that wear them (screen/shared.ts). Pure: no store, no shell.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/rows.test.ts
 *
 * Fails when:
 *   - a parent that landed reads just "Landed", or its fold line is wrong while its sub build waits, runs, failed or landed
 *   - a sub build is not right under its build, joined, with the Sub build chip; a folded build shows its sub builds
 *   - a search or a sort splits a pair, or the partner of a hit is not drawn folded
 *   - a piece that covers two plan steps is counted twice, or not named under the second
 *   - a build with one step and one piece, or a stopped or landed build (keptPieces), reads wrong
 *   - the row data does not follow a piece's state as it changes
 *   - a piece row can be edited, moved or dragged, or is mixed up with his own sub-steps
 *   - a moved step is not greyed with "Moved to the sub build", why it failed and the press that opens the sub build
 *   - a drawn part is not a valid page@1 grid at phone or wide width
 */
import { pageProblems } from '../../../../framework/core/engines/page';
import type * as M from './model';
import * as P from './pieces';
import * as R from './rows';
import * as SH from './screen/shared';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}` : ''}`);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const plan = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `q${i + 1}`, title: `Plan step ${i + 1}`, text: '', status: 'todo' }));
const piece = (id: string, covers: string[], extra: M.Rec = {}) => ({ id, title: `Piece ${id}`, text: '', covers, status: 'todo', minutes: 10, after: [], ...extra });

const parent = (extra: M.Rec = {}): M.Item => ({
  id: 'p-1', kind: 'plan', title: 'Desktop windows', status: 'landed',
  steps: [{ id: 'q1', title: 'Windows', text: '', status: 'done' }, { id: 'q2', title: 'Title bar', text: '', status: 'failed', movedTo: 'p-2', movedWhy: 'CI red on the banner test' }, { id: 'q3', title: 'Snap', text: '', status: 'failed', movedTo: 'p-2', movedWhy: 'CI red on the banner test' }],
  ...extra,
});
const sub = (extra: M.Rec = {}): M.Item => ({
  id: 'p-2', kind: 'plan', title: 'Desktop windows: title bar', status: 'pending', parentId: 'p-1', subWaiting: true,
  origin: { failedStep: 'q2', why: 'CI red on the banner test', branch: 'claude/pv1-p-1', tries: [{ n: 1, did: 'Drew it', stopped: 'CI red', next: 'Banner frame' }] },
  steps: plan(1), ...extra,
});
const other = (extra: M.Rec = {}): M.Item => ({ id: 'p-9', kind: 'plan', title: 'Another build', status: 'queued', steps: plan(2), ...extra });

/** A drawing as the screen makes one, with only what the drawn parts read. */
const draw = (narrow: boolean, doc: M.Rec = { items: [] }): SH.Draw => ({
  ctx: {} as any, doc: doc as M.Doc, narrow, at: Date.parse('2027-01-01T10:00:00Z'), lock: undefined, apps: [], view: SH.defaultView(),
  live: { section: 'builds', item: null, steps: new Set(), apps: new Set(), archived: null, run: null, fix: null, app: null, dialog: null, q: {}, archiveLimit: 100, draft: null, open: new Set() },
});
/** A grid the way a screen would hand it to the port, in a page, so the framework's own page check reads it. */
const page = (columns: number, rows: M.Rec[]) => ({
  kind: 'page', screen: 'build-studio', title: 'Build Studio', address: SH.PAGE_ADDRESS,
  blocks: [{ kind: 'grid', id: 'g', label: 'Builds', columns: Array.from({ length: columns }, (_, i) => ({ id: `c${i}`, label: `Column ${i + 1}`, ...(i === 0 ? { size: 'main' } : {}) })), rows }],
});
/** A row as a screen's itemRow makes it (the cells of its columns), so the drawn parts decorate it. */
const screenRow = (d: SH.Draw, it: M.Item, columns: number): M.Rec => {
  const chip = { label: R.statusLabelOf(it.status), tone: 'success' };
  const all = [{ text: it.title, sub: 'A plugin' }, { chip }, { text: '1 of 2' }, { text: '12 min' }, { text: '' }, { text: '' }];
  return { id: it.id, cells: d.narrow ? [all[0], { chip }] : all.slice(0, columns), action: SH.act('open', 'Open', 'plan', { id: it.id, in: 'builds', toggle: true }), menu: [] };
};

/* ---------------------------------------------------------------- the parent landed, the sub build waiting, running, failed, landed */
for (const [name, over, line, open] of [
  ['waiting', { status: 'pending', subWaiting: true }, '1 sub build, waiting for you', true],
  ['running', { status: 'building', subWaiting: false }, '1 sub build, running', false],
  ['failed', { status: 'failed', subWaiting: false }, '1 sub build, failed', false],
  ['landed', { status: 'landed', subWaiting: false }, '1 sub build, landed', false],
] as Array<[string, M.Rec, string, boolean]>) {
  const items = [sub(over), other(), parent()];
  const rows = R.buildRows(items);
  const p = rows.find((r) => r.id === 'p-1')!;
  check(`sub build ${name}: the parent's fold line reads "${line}"`, p.foldLine === line && same(p.subs, ['p-2']), p.foldLine);
  check(`sub build ${name}: the parent says "Landed, 2 steps moved to a sub build", never just Landed`, p.statusLabel === 'Landed' && p.statusWords === 'Landed, 2 steps moved to a sub build', p.statusWords);
  check(`sub build ${name}: open while it waits for him, else folded away (nothing kept)`, p.subsOpen === open && rows.some((r) => r.id === 'p-2') === open, rows.map((r) => r.id));
  if (open) {
    const at = rows.findIndex((r) => r.id === 'p-1');
    const s = rows[at + 1]!;
    check(`sub build ${name}: right under its build, set in, joined, with the Sub build chip`, s.id === 'p-2' && s.sub && s.depth === 1 && s.joined && s.last && s.chip === 'Sub build' && s.kind === R.SUB_BUILD_ROW_KIND && s.parentId === 'p-1', s);
    check(`sub build ${name}: each has its own status`, s.statusLabel === R.statusLabelOf('pending') && s.statusWords === s.statusLabel);
  }
}
{
  // folded and open as he left them (the part subbuilds.ts keeps on axHub)
  const items = [parent(), sub({ status: 'building', subWaiting: false })];
  const doc: M.Rec = { items, subFold: { open: ['p-1'], shut: [] } };
  check('a build he opened shows its running sub build', R.buildRows(items, { doc: doc as M.Doc }).map((r) => r.id).join() === 'p-1,p-2');
  doc.subFold = { open: [], shut: ['p-1'] };
  check('a build he folded hides it; the fold line still names it', R.buildRows(items, { doc: doc as M.Doc }).map((r) => r.id).join() === 'p-1' && R.buildRows(items, { doc: doc as M.Doc })[0]!.foldLine === '1 sub build, running');
  const orphan = R.buildRows([sub()]);
  check('a sub build whose parent is not in the list still shows, marked, not joined', orphan.length === 1 && orphan[0]!.sub && !orphan[0]!.joined && orphan[0]!.chip === 'Sub build');
  const two = R.buildRows([parent(), sub(), sub({ id: 'p-3', title: 'Snap again' })]);
  check('two sub builds: the line runs through the first and ends at the last', same(two.map((r) => [r.id, r.last]), [['p-1', false], ['p-2', false], ['p-3', true]]), two.map((r) => [r.id, r.last]));
}

/* ---------------------------------------------------------------- search, filters and sorting keep the pair */
{
  const items = [other(), parent(), sub({ status: 'landed', subWaiting: false })];
  const hitSub = R.buildRows(items, { match: (it) => /title bar/.test(it.title) });
  check('a hit on the sub build shows its build too, folded', same(hitSub.map((r) => [r.id, r.hit, r.partner]), [['p-1', false, true], ['p-2', true, false]]), hitSub.map((r) => [r.id, r.hit, r.partner]));
  const hitParent = R.buildRows(items, { match: (it) => it.id === 'p-1' });
  check('a hit on the build shows its sub build, folded, even when its sub builds are folded away', same(hitParent.map((r) => [r.id, r.partner]), [['p-1', false], ['p-2', true]]), hitParent.map((r) => r.id));
  const filtered = R.buildRows(items, { match: (it) => it.status === 'queued' });
  check('a filter that hits neither leaves the pair out', same(filtered.map((r) => r.id), ['p-9']));
  const open = { items, subFold: { open: ['p-1'], shut: [] } } as M.Rec as M.Doc;
  const byTitleDesc = R.buildRows(items, { doc: open, compare: (a, b) => b.title.localeCompare(a.title) });
  check('sorting moves the pair as one: the sub build follows its build', same(byTitleDesc.map((r) => r.id), ['p-1', 'p-2', 'p-9']), byTitleDesc.map((r) => r.id));
  const byTitleAsc = R.buildRows(items, { doc: open, compare: (a, b) => a.title.localeCompare(b.title) });
  check('the other way round too', same(byTitleAsc.map((r) => r.id), ['p-9', 'p-1', 'p-2']), byTitleAsc.map((r) => r.id));
  const both = R.buildRows(items, { match: (it) => it.id === 'p-2', compare: (a, b) => a.title.localeCompare(b.title) });
  check('search and sort together keep the pair', same(both.map((r) => r.id), ['p-1', 'p-2']));
}

/* ---------------------------------------------------------------- a piece that covers two plan steps */
{
  const it = other({ status: 'building', steps: plan(3), buildSteps: [piece('a', ['q2', 'q1']), piece('b', ['q2'], { status: 'done' }), piece('c', ['q3'], { status: 'done' }), piece('shape', [])] });
  const t = R.stepRows(it);
  const by = Object.fromEntries(t.rows.map((r) => [r.id, r]));
  check('"Getting ready" on top, with the piece the splitter made by itself', t.rows[0]!.id === 'getting-ready' && t.rows[0]!.gettingReady && t.rows[0]!.kind === R.GROUP_ROW_KIND && t.rows[0]!.pieceRows.map((p) => p.piece).join() === 'shape', t.rows[0]);
  check('the piece stands under the first plan step it covers', same(by.q1!.pieceRows.map((p) => [p.piece, p.named]), [['a', false]]) && same((by.q1!.pieceRows[0] as R.PieceRowData).alsoFor, [2]), by.q1);
  check('and is named under the other, never counted there', same(by.q2!.pieceRows.map((p) => [p.piece, p.named]), [['b', false], ['a', true]]) && by.q2!.pieces!.total === 1 && by.q2!.pieces!.named === 1 && by.q2!.pieces!.count === '1 of 1 piece done' && by.q2!.pieces!.ticked, by.q2);
  check('so the total is right: four pieces, not five', t.line.totals.pieces === 4 && t.line.line === '3 plan steps, 4 pieces: 2 done, 0 running, 2 to go', t.line.line);
  check('the row ids are the steps table\'s own', by.q1!.pieceRows[0]!.id === 'piece-q1-a' && by.q2!.pieceRows[1]!.id === 'named-q2-a');
  check('a step with every piece done is ticked off; one with none done is not', by.q3!.pieces!.ticked && !by.q1!.pieces!.ticked && by.q1!.pieces!.count === '0 of 1 piece done');
}

/* ---------------------------------------------------------------- a build with one step and one piece */
{
  const it = other({ status: 'building', steps: plan(1), buildSteps: [piece('only', ['q1'], { status: 'running', model: 'opus', minutes: 25, slot: 2 })] });
  const t = R.stepRows(it);
  const p = t.rows[0]!.pieceRows[0] as R.PieceRowData;
  check('one step, one piece: one row with one piece under it, open while it runs', t.rows.length === 1 && t.rows[0]!.pieces!.open && t.rows[0]!.pieceRows.length === 1 && t.rows[0]!.pieces!.count === '0 of 1 piece done', t.rows);
  check('the piece has its state, slot, model and minutes, and is read only', p.state === 'running' && p.stateLabel === 'Running' && p.slot === 2 && p.model === 'opus' && p.minutes === 25 && p.readOnly === true && p.kind === 'piece' && p.ended === '', p);
  check('its line is singular', t.line.line === '1 plan step, 1 piece: 0 done, 1 running, 0 to go', t.line.line);
  const b = R.buildRows([it])[0]!;
  check('the build\'s row carries the same line', b.pieces.line === t.line.line);
}

/* ---------------------------------------------------------------- stopped and landed builds read from keptPieces */
{
  const kept = [piece('a', ['q1'], { status: 'done', ended: 'Done' }), piece('b', ['q2'], { status: 'running', ended: 'Stopped while running' }), piece('c', ['q2'])];
  const stopped = other({ status: 'failed', stop: true, steps: plan(2), keptPieces: kept });
  const t = R.stepRows(stopped);
  check('a stopped build keeps its pieces, from keptPieces', t.line.source === 'kept' && t.line.over && t.line.totals.pieces === 3, t.line);
  check('folded once it is over; the count is still there', !t.rows[0]!.pieces!.open && t.rows[0]!.pieceRows.length === 0 && t.rows[1]!.pieces!.count === '0 of 2 pieces done');
  const opened = R.stepRows(stopped, { folds: { 'p-9': { q2: true } } });
  const ended = opened.rows[1]!.pieceRows.map((p) => (p as R.PieceRowData).ended);
  check('opened, each piece says how it ended', same(ended, ['Stopped while running', 'Never started']), ended);
  const landed = other({ status: 'landed', steps: plan(2), keptPieces: [piece('a', ['q1'], { status: 'done' }), piece('b', ['q2'], { status: 'done' })] });
  const lt = R.stepRows(landed, { folds: { 'p-9': { q1: true } } });
  check('a landed build keeps its pieces, every step ticked', lt.line.source === 'kept' && lt.rows.every((r) => r.pieces!.ticked) && (lt.rows[0]!.pieceRows[0] as R.PieceRowData).ended === 'Done' && lt.line.line === '2 plan steps, 2 pieces: 2 done, 0 running, 0 to go', lt.line);
  const splitting = other({ status: 'splitting', steps: plan(7) });
  check('while it is being split it says so', R.piecesLineOf(splitting).line === '7 plan steps, being split into pieces' && R.piecesLineOf(splitting).splitting);
}

/* ---------------------------------------------------------------- the row data follows a piece's state */
{
  const it = other({ status: 'building', steps: plan(2), buildSteps: [piece('a', ['q1']), piece('b', ['q1'], { after: ['a'] }), piece('c', ['q2'])] });
  const at = (f: () => void) => { f(); return R.stepRows(it); };
  let t = R.stepRows(it);
  check('b waits for a', (t.rows[0]!.pieceRows[1] as R.PieceRowData).waits.startsWith('Waits for piece 1'), t.rows[0]!.pieceRows[1]);
  t = at(() => { (it.buildSteps as M.Rec[])[0]!.status = 'done'; (it.buildSteps as M.Rec[])[1]!.status = 'running'; });
  check('a done, b running: the count and the wait change with it', t.rows[0]!.pieces!.count === '1 of 2 pieces done' && (t.rows[0]!.pieceRows[1] as R.PieceRowData).waits === '' && t.line.line === '2 plan steps, 3 pieces: 1 done, 1 running, 1 to go', t.line.line);
  t = at(() => { (it.buildSteps as M.Rec[])[1]!.status = 'done'; });
  check('both done: the step is ticked off', t.rows[0]!.pieces!.ticked && !t.rows[1]!.pieces!.ticked);
  const f = { 'p-9': { q1: false } };
  check('a step he folded stays folded through a live update', R.stepRows(it, { folds: f }).rows[0]!.pieceRows.length === 0 && R.stepRows(it, { folds: f }).rows[1]!.pieceRows.length === 1);
}

/* ---------------------------------------------------------------- moved steps, and pieces never his own sub-steps */
{
  const it = parent({ steps: [...parent().steps!.slice(0, 2), { id: 'q3', title: 'Snap', text: '', status: 'todo', subSteps: [{ id: 'x1', title: 'His own' }] }] });
  const t = R.stepRows(it);
  check('a moved step stays in the list, greyed, with "Moved to the sub build", why and the id a tap opens', t.rows[1]!.greyed && same(t.rows[1]!.moved, { label: 'Moved to the sub build', why: 'Failed: CI red on the banner test', opens: 'p-2' }) && !t.rows[0]!.greyed, t.rows[1]);
  check('his own sub-steps are only counted on the step, never rows of the pieces', t.rows[2]!.ownSubSteps === 1 && t.rows[2]!.pieceRows.length === 0 && t.rows[2]!.pieces === null);
  check('piece rows are a kind of their own', (R.PIECE_ROW_KIND as string) !== R.SUB_STEP_ROW_KIND && R.PIECE_ROW_KIND === P.PIECE_KIND && R.SUB_STEP_ROW_KIND === P.SUB_STEP_KIND && R.isPieceRow({ kind: 'piece', readOnly: true }) && !R.isPieceRow({ kind: 'sub-step' }));
}

/* ---------------------------------------------------------------- the drawn parts, phone and wide */
for (const narrow of [false, true]) {
  const w = narrow ? 'phone' : 'wide';
  const cols = narrow ? 2 : 6;
  const items = [parent(), sub(), other()];
  const d = draw(narrow, { items });
  const rows = R.buildRows(items, { doc: d.doc });
  const drawn = rows.map((r) => SH.buildRow(d, screenRow(d, r.item, cols), r, 'builds'));
  check(`${w}: the build rows are a valid grid`, pageProblems(page(cols, drawn)).length === 0, pageProblems(page(cols, drawn)));
  const [p, s2] = drawn;
  check(`${w}: the parent's row has the fold arrow and line, and says its status words`, p!.cells[0].sub.startsWith('▾ 1 sub build, waiting for you') && p!.cells.some((c: M.Rec) => c.chip?.label === 'Landed, 2 steps moved to a sub build') && p!.menu[0].command === `build-studio.${SH.SUBS_FOLD}` && same(p!.menu[0].args, { id: 'p-1', open: false }), p);
  check(`${w}: the sub build is joined by a line, with the Sub build chip and a press to its build`, s2!.cells[0].text.startsWith('└─ ') && s2!.cells[0].chips.some((c: M.Rec) => c.label === 'Sub build') && s2!.sub && s2!.depth === 1 && s2!.menu[0].args.id === 'p-1', s2);
  const searched = R.buildRows(items, { doc: d.doc, match: (it) => it.id === 'p-2' }).map((r) => SH.buildRow(d, { ...screenRow(d, r.item, cols), open: true, detail: [{ kind: 'note', id: 'n', text: 'x' }] }, r));
  check(`${w}: the partner of a hit is drawn folded`, searched[0]!.folded && !searched[0]!.detail && !searched[1]!.folded && searched[1]!.detail, searched.map((r) => [r.id, r.folded]));

  const it = other({ status: 'building', steps: plan(2), buildSteps: [piece('a', ['q1', 'q2'], { status: 'running', model: 'opus', slot: 1 }), piece('b', ['q1'], { status: 'done' }), piece('ready', [])] });
  const table = R.stepRows(it);
  const stepCols = narrow ? 2 : 3;
  const grid = SH.stepTableRows(d, it.id, table, (st) => ({ id: st.id, cells: narrow ? [{ text: `${st.n}. ${st.title}` }, { chip: SH.stepChip({ status: st.status }) }] : [{ text: `${st.n}. ${st.title}` }, { text: '' }, { chip: SH.stepChip({ status: st.status }) }], menu: [] }), stepCols);
  check(`${w}: the steps table with its pieces is a valid grid`, pageProblems(page(stepCols, grid)).length === 0, pageProblems(page(stepCols, grid)));
  check(`${w}: "Getting ready" first, then each plan step with its pieces under it`, same(grid.map((r) => r.id), ['piece-group-getting-ready', 'piece-getting-ready-ready', 'q1', 'piece-q1-a', 'piece-q1-b', 'q2', 'named-q2-a']), grid.map((r) => r.id));
  const q1 = grid.find((r) => r.id === 'q1')!;
  check(`${w}: the plan step's row has the arrow and the count, and the fold press`, q1.cells[0].sub.startsWith('▾ 1 of 2 pieces done') && q1.menu[0].command === `build-studio.${SH.PIECES_FOLD_COMMAND}` && same(q1.menu[0].args, { id: 'p-9', step: 'q1', open: false }), q1);
  const pr = grid.filter((r) => r.kind === 'piece');
  check(`${w}: piece rows are read only: no open, no edit, move or drag, only the fold`, pr.length === 4 && pr.every((r) => r.readOnly && !r.action && !r.drag && r.menu.length === 1 && r.menu[0].id === 'pieces-fold'), pr);
  check(`${w}: a running piece shows its state, slot and model`, pr[1]!.anim === 'running' && pr[1]!.cells[0].text === '↳ Piece 1: Piece a' && /slot 1/.test(JSON.stringify(pr[1]!.cells)) && /Opus/.test(JSON.stringify(pr[1]!.cells)), pr[1]);
  const mv = SH.stepRow(d, { id: 'q2', cells: narrow ? [{ text: '2. Title bar' }, { chip: { label: 'Failed' } }] : [{ text: '2. Title bar' }, { text: '' }, { chip: { label: 'Failed' } }], menu: [] }, R.stepRows(parent()).rows[1]!, 'p-1', stepCols);
  check(`${w}: a moved step is greyed, says why, and a tap opens the sub build`, mv.greyed && mv.cells[0].sub.startsWith('Moved to the sub build · Failed: CI red') && mv.action.command === 'build-studio.plan' && mv.action.args.id === 'p-2' && mv.cells[0].chips.some((c: M.Rec) => c.label === 'Moved to the sub build'), mv);
  const note = SH.piecesLineNote(table.line, it.id);
  check(`${w}: the pieces line is a block of the build's page`, pageProblems({ ...page(1, []), blocks: [note] }).length === 0 && note.text === '2 plan steps, 3 pieces: 1 done, 1 running, 1 to go', note);
}

console.log(`rows.test.ts: ${passed} passed, ${failed} failed`);
if (failed) proc.exit(1);
