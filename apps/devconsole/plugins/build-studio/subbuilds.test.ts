/**
 * Sub builds: the pure logic under the rows, screens, dialogs and voice commands (build-studio-subbuild@1).
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/subbuilds.test.ts
 *
 * Fails when:
 *   - a build's sub builds are not right under it, or a sub build whose parent is not in the list is lost or unmarked
 *   - the fold line of a parent that landed does not read "1 sub build, waiting for you" (running, failed, landed; more than one)
 *   - a parent whose steps moved reads just "Landed", or the count is wrong ("1 step", "2 steps")
 *   - a moved step does not say "Moved to the sub build" with why it failed and the id a tap opens
 *   - the head of a sub build's page loses the build it came from, the failed step or a try
 *   - a search hit on one of a pair does not show the other, folded; sorting splits a pair
 *   - folded or open is not kept over a reload (saved by the real store on Postgres, read by a fresh one)
 *   - archiving a parent does not name the sub builds that have not landed
 */
import { AMBERX_SQL, createAmberxDb } from '../../../../framework/core/amberx-db';
import { standInData, standInWalls } from '../../../../framework/core/amberx-db-standin';
import { createStore, type StoreContext } from './store';
import { partsOf } from './rows';
import * as S from './subbuilds';

let failed = 0;
const check = (what: string, ok: boolean, detail = '') => {
  if (ok) console.log(`ok   ${what}`);
  else { failed++; console.log(`FAIL ${what}${detail ? `\n     ${detail}` : ''}`); }
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const parent = (over: Partial<S.SubItem> = {}): S.SubItem => ({
  id: 'p-1', title: 'Desktop windows', status: 'landed',
  steps: [{ id: 's1', title: 'Windows', status: 'done' }, { id: 's2', title: 'Title bar', status: 'failed', movedTo: 'p-2', movedWhy: 'CI red on the banner test' }],
  ...over,
});
const sub = (over: Partial<S.SubItem> = {}): S.SubItem => ({
  id: 'p-2', title: 'Desktop windows: title bar', status: 'pending', parentId: 'p-1', subWaiting: true,
  origin: { failedStep: 's2', why: 'CI red on the banner test', branch: 'claude/pv1-p-1', tries: [
    { n: 2, did: 'Moved the title into the banner frame', stopped: 'The banner clipped on a phone', next: 'Size the sides to their content' },
    { n: 1, did: 'Drew the title bar in the window', stopped: 'CI red on the banner test', next: 'Put it in the banner frame' },
  ] },
  ...over,
});

async function main() {
  /* ---------------------------------------------------------------- pairs */
  const other: S.SubItem = { id: 'p-9', title: 'Other', status: 'queued' };
  const orphan: S.SubItem = { id: 'p-7', title: 'Orphan', status: 'building', parentId: 'p-gone' };
  const rows = S.pairRows([sub(), other, orphan, parent()]);
  check('each build has its sub builds right under it, reading only parentId', same(rows.map((r) => r.item.id), ['p-9', 'p-7', 'p-1', 'p-2']), JSON.stringify(rows.map((r) => r.item.id)));
  check('the sub build row is set in and marked', rows[3].sub && rows[3].depth === 1 && rows[3].parentId === 'p-1' && !rows[2].sub && S.SUB_CHIP === 'Sub build');
  check('a sub build whose parent is not in the list still shows, marked as a sub build', rows[1].item.id === 'p-7' && rows[1].sub && rows[1].parentId === 'p-gone');
  const loop = S.pairRows([{ id: 'a', parentId: 'b' }, { id: 'b', parentId: 'a' }]);
  check('a loop of parents still shows every build once', same(loop.map((r) => r.item.id).sort(), ['a', 'b']));

  /* ---------------------------------------------------------------- the parent landed; the sub build waiting, running, failed, landed */
  const cases: Array<[string, Partial<S.SubItem>, string]> = [
    ['waiting', { status: 'pending', subWaiting: true }, '1 sub build, waiting for you'],
    ['running', { status: 'building', subWaiting: false }, '1 sub build, running'],
    ['failed', { status: 'failed', subWaiting: false }, '1 sub build, failed'],
    ['landed', { status: 'landed', subWaiting: false }, '1 sub build, landed'],
  ];
  for (const [name, over, line] of cases) {
    const items = [parent(), sub(over)];
    check(`parent landed, sub build ${name}: the fold line reads "${line}"`, S.foldLine(items, 'p-1') === line, S.foldLine(items, 'p-1'));
    check(`parent landed, sub build ${name}: the parent reads "Landed, 1 step moved to a sub build", never just Landed`, S.parentStatusWords(parent(), 'Landed') === 'Landed, 1 step moved to a sub build');
    check(`parent landed, sub build ${name}: each has its own status`, S.subState(sub(over)) === name && parent().status === 'landed');
  }
  const many = [parent(), sub(), sub({ id: 'p-3', status: 'landed', subWaiting: false }), sub({ id: 'p-4', status: 'testing', subWaiting: false })];
  check('more than one: "3 sub builds: 1 waiting for you, 1 running, 1 landed"', S.foldLine(many, 'p-1') === '3 sub builds: 1 waiting for you, 1 running, 1 landed', S.foldLine(many, 'p-1'));
  check('two of one kind: "2 sub builds, running"', S.foldLine([parent(), sub({ status: 'building' }), sub({ id: 'p-3', status: 'fix-pr' })], 'p-1') === '2 sub builds, running');
  check('a build with none has no fold line', S.foldLine([other], 'p-9') === '');

  /* ---------------------------------------------------------------- one step moved and two */
  const two = parent({ steps: [...parent().steps!, { id: 's3', title: 'Settings', status: 'failed', movedTo: 'p-2', movedWhy: 'Timed out' }] });
  check('two steps moved: "Landed, 2 steps moved to a sub build"', S.parentStatusWords(two, 'Landed') === 'Landed, 2 steps moved to a sub build', S.parentStatusWords(two, 'Landed'));
  check('one step moved: "Landed, 1 step moved to a sub build"', S.parentStatusWords(parent(), 'Landed') === 'Landed, 1 step moved to a sub build');
  check('no step moved: just the status word', S.parentStatusWords(parent({ steps: [{ id: 's1' }] }), 'Landed') === 'Landed');
  const moved = S.movedStepWords(parent().steps![1]);
  check('a moved step says "Moved to the sub build", why it failed, and the id a tap opens', !!moved && moved.label === 'Moved to the sub build' && moved.why === 'Failed: CI red on the banner test' && moved.opens === 'p-2', JSON.stringify(moved));
  check('a step that did not move has no moved words', S.movedStepWords(parent().steps![0]) === null);

  /* ---------------------------------------------------------------- the head of a sub build's page */
  const head = S.subHead([parent(), sub()], sub());
  check('the head names the build it came from', !!head && head.parent.id === 'p-1' && head.parent.title === 'Desktop windows' && head.parent.found);
  check('the head names the step that failed and why', !!head && head.failedStep.id === 's2' && head.failedStep.title === 'Title bar' && head.why === 'CI red on the banner test' && head.branch === 'claude/pv1-p-1');
  check('the head holds each try in order: what it did, why it stopped, what the next does differently',
    !!head && same(head.tries.map((t) => t.n), [1, 2]) && head.tries[0].line === 'Try 1: Drew the title bar in the window; stopped: CI red on the banner test; next: Put it in the banner frame', JSON.stringify(head?.tries));
  check('the head of a build that is not a sub build is null', S.subHead([parent()], parent()) === null);
  check('a parent not in the list: the head still names its id', S.subHead([sub()], sub())?.parent.found === false && S.subHead([sub()], sub())?.parent.title === 'p-1');

  /* ---------------------------------------------------------------- search, filters and sorting keep the pair */
  const list = [other, parent(), sub()];
  const bySub = S.keepPairs(list, (it) => /title bar/i.test(String(it.title)));
  check('a search hit on the sub build shows the parent, folded', same(bySub.map((r) => [r.item.id, r.hit, r.folded]), [['p-1', false, true], ['p-2', true, false]]), JSON.stringify(bySub.map((r) => [r.item.id, r.hit, r.folded])));
  const byParent = S.keepPairs(list, (it) => it.id === 'p-1');
  check('a search hit on the parent shows the sub build, folded', same(byParent.map((r) => [r.item.id, r.hit, r.folded]), [['p-1', true, false], ['p-2', false, true]]), JSON.stringify(byParent.map((r) => [r.item.id, r.hit, r.folded])));
  const byFilter = S.keepPairs(list, (it) => it.status === 'pending');
  check('a status filter that takes only the sub build keeps its parent', same(byFilter.map((r) => r.item.id), ['p-1', 'p-2']));
  const sorted = S.sortPairs([{ id: 'z', title: 'Alpha' }, parent({ title: 'Middle' }), sub({ title: 'Aaa first' }), { id: 'y', title: 'Zed' }], (a, b) => String(a.title).localeCompare(String(b.title)));
  check('sorting moves the pair as one (the sub build stays under its parent)', same(sorted.map((r) => r.item.id), ['z', 'p-1', 'p-2', 'y']), JSON.stringify(sorted.map((r) => r.item.id)));

  /* ---------------------------------------------------------------- folded and open, kept after a reload */
  const waitingItems = [parent(), sub()];
  const doc: any = { rev: 0, items: waitingItems };
  check('nothing kept: open while a sub build waits for Brett', S.subsOpen(doc, waitingItems, 'p-1'));
  check('nothing kept: folded when none waits', !S.subsOpen(doc, [parent(), sub({ status: 'landed', subWaiting: false })], 'p-1'));
  check('folding answers folded', S.setSubsOpen(doc, waitingItems, 'p-1') === false && !S.subsOpen(doc, waitingItems, 'p-1'));
  check('the fold is a part of its own, so the store keeps it as a row', partsOf(doc).includes(S.FOLD_PART));

  const sd = standInData();
  const db = createAmberxDb({ sql: standInWalls({ query: (text: string, params: unknown[] = []) => sd.query(text, params) }) });
  await db.migrate();
  const OWNER = 'plugins/build-studio';
  const tableOf = (t: string) => { const d = db.table(OWNER, t); return { get: (r: string) => d.get(r, null), put: (r: string, v: unknown) => d.put(r, v), delete: (r: string) => d.delete(r), rows: () => d.ids() }; };
  const ctx = { table: tableOf, settings: db.settings(OWNER) } as unknown as StoreContext;
  const first = createStore(ctx);
  const start = await first.load();
  start.items = waitingItems.map((x) => ({ ...x }));
  S.setSubsOpen(start, start.items, 'p-1', false);
  S.setSubsOpen(start, start.items, 'p-9', true);
  await first.save(start);
  const back1 = await createStore(ctx).load();
  check('folded is kept after a reload (a fresh store reads it from Postgres)', !S.subsOpen(back1, back1.items as S.SubItem[], 'p-1'), JSON.stringify(back1[S.FOLD_PART]));
  S.setSubsOpen(back1, back1.items as S.SubItem[], 'p-1', true);
  await createStore(ctx).save(back1);
  const back2 = await createStore(ctx).load();
  check('open is kept after a reload', S.subsOpen(back2, back2.items as S.SubItem[], 'p-1') && same(S.foldKept(back2), { open: ['p-9', 'p-1'], shut: [] }), JSON.stringify(S.foldKept(back2)));
  const rowsNow = ((await sd.query(AMBERX_SQL.rowsOf, [OWNER]))?.rows ?? []).map((r: any) => `${r.tbl}/${r.id}`);
  check('the fold is a row in Postgres on axHub', rowsNow.includes(`state/k-${S.FOLD_PART}`), JSON.stringify(rowsNow));
  S.pruneFold(back2, (id) => id !== 'p-9');
  check('what is kept about a build that is gone is dropped', same(S.foldKept(back2), { open: ['p-1'], shut: [] }));

  /* ---------------------------------------------------------------- the parent archived */
  const arch = [parent(), sub(), sub({ id: 'p-3', status: 'landed', subWaiting: false }), sub({ id: 'p-4', status: 'failed', subWaiting: false })];
  check('archiving the parent names the sub builds that have not landed', same(S.unlandedSubs(arch, 'p-1').map((x) => x.id), ['p-2', 'p-4']));
  check('archiving a build whose sub builds all landed asks nothing', S.unlandedSubs([parent(), sub({ status: 'landed' })], 'p-1').length === 0);

  /* ---------------------------------------------------------------- voice and axHub */
  const said = S.subSentence([parent(), sub()], parent());
  check('a build\'s answer names its sub builds', said === 'It has 1 sub build: "Desktop windows: title bar" (p-2), waiting for you.', said);
  const saidSub = S.subSentence([parent(), sub()], sub());
  check('a sub build\'s answer names the build it came from', saidSub === 'It is a sub build of "Desktop windows" (p-1), waiting for your word to queue it.', saidSub);
  check('"the sub build" is the one waiting', S.theSubBuild(arch, 'p-1')?.id === 'p-2' && S.theSubBuild([other], 'p-9') === null);

  console.log(failed ? `\n${failed} failed` : '\nall passed');
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
