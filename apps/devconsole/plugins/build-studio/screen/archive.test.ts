/**
 * Build Studio's screen tests, The archive: archived plans listed, searched, filtered, opened read-only, brought back, deleted for good (asked first).
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/archive.test.ts
 *
 * Its checks are phases of the one walk through the screen (screen/test-setup.ts, SEQUENCE); screen.test.ts runs them
 * with all the others. Run by itself, the walk runs up to its last phase and only its own checks are counted.
 *
 * Fails when the archive misses a row, opens one for editing, deletes on one ask, or Bring back and queue does not do both;
 * or, with sub builds (on a store of its own in memory, drawn on a phone and wide): a sub build archived with its build
 * is not set in under it, joined by a line, with the Sub build chip; the build's fold line or its words ("Landed, 2
 * steps moved to a sub build") are missing; a search or the order splits a pair, or a partner is not folded; a kept sub
 * build is not named and opened from its archived build, or no longer names that build; folded and open are not the
 * same after a reload.
 */
import { isMain, type Phases } from './test-setup';
import * as M from '../model';
import * as R from '../rows';
import * as SB from '../subbuilds';
import { createStore, type StoreContext } from '../store';
import { archiveSection } from './archive';
import { buildRow, defaultView, type Draw, type ScreenDeps } from './shared';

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

    await subBuildsInTheArchive(check);
  },
};

/* ---------------------------------------------------------------- sub builds in the archive */

/** A store of its own, on tables in memory; a reload is a new store on the same tables. */
function memoryStore() {
  const mem = new Map<string, Map<string, unknown>>();
  let tick = Date.parse('2027-01-01T10:00:00Z');
  const ctx = {
    settings: { all: async () => ({}), get: async () => undefined, set: async () => undefined },
    table: (id: string) => {
      const rows = mem.get(id) ?? mem.set(id, new Map()).get(id)!;
      return {
        get: async (r: string) => (rows.has(r) ? JSON.parse(JSON.stringify(rows.get(r))) : null), rows: async () => [...rows.keys()],
        put: async (r: string, d: unknown) => { rows.set(r, JSON.parse(JSON.stringify(d))); }, delete: async (r: string) => { rows.delete(r); },
      };
    },
  } as unknown as StoreContext;
  return () => createStore(ctx, { now: () => new Date((tick += 60_000)).toISOString() });
}

const step = (id: string, title: string, more: Record<string, unknown> = {}) => ({ id, title, text: `${title}.`, status: 'done', ...more });
const build = (id: string, title: string, status: string, moved: string | null, n = 1): any => ({
  id, title, status, notes: '', steps: [step(`${id}-s1`, 'Tables'), ...Array.from({ length: n }, (_, i) => step(`${id}-m${i + 1}`, `Moved ${i + 1}`, moved ? { status: 'failed', movedTo: moved, movedWhy: 'CI stayed red' } : {}))],
});
const sub = (id: string, parent: string, title: string, status: string): any => ({
  id, title, status, notes: '', parentId: parent, origin: { failedStep: `${parent}-m1`, why: 'CI stayed red', branch: `claude/${id}`, tries: [{ n: 1, did: 'ran it', stopped: 'red', next: 'smaller' }] },
  ...(status === 'planned' ? { subWaiting: true } : {}), steps: [step(`${id}-s1`, 'Moved 1', { status: status === 'landed' ? 'done' : 'todo' })],
});

async function subBuildsInTheArchive(check: (name: string, ok: unknown, detail?: unknown) => void): Promise<void> {
  const S = memoryStore();
  await S().change((doc) => {
    doc.items.push(
      build('p-port', 'Port the tables', 'landed', 'p-port-sub', 2), sub('p-port-sub', 'p-port', 'Port the tables, the rest', 'planned'),
      build('p-voice', 'Voice words', 'landed', 'p-voice-sub'), sub('p-voice-sub', 'p-voice', 'Voice words, again', 'building'),
      build('p-fail', 'Fail parent', 'landed', 'p-fail-sub'), sub('p-fail-sub', 'p-fail', 'Fail parent, second go', 'failed'),
      build('p-both', 'Both landed', 'landed', 'p-both-sub'), sub('p-both-sub', 'p-both', 'Both landed, the rest', 'landed'),
      build('p-old', 'An old plan', 'planned', null),
    );
  });
  const st = S();
  await st.archiveBuild('p-port', { subBuilds: 'archive', by: 'brett' }); // waiting: archived with it
  await st.archiveBuild('p-voice', { subBuilds: 'keep', by: 'brett' }); // running: kept, runs on
  await st.archiveBuild('p-old', { by: 'brett' });
  await st.archiveBuild('p-fail', { subBuilds: 'archive', by: 'brett' }); // failed: archived with it
  await st.archiveBuild('p-both', { by: 'brett' }); // landed: no question, the sub build stays

  const draw = async (narrow: boolean, q = '', store = S(), kind = ''): Promise<{ grid: any; d: Draw }> => {
    const doc = await store.load();
    const view = defaultView();
    view.archive.kind = kind;
    const d = { ctx: {} as any, doc, live: { q: q ? { archive: q } : {}, archiveLimit: 100, archived: null, open: new Set(), dialog: null } as any, view, narrow, at: Date.parse('2027-01-01T12:00:00Z'), lock: undefined, apps: [] } as Draw;
    const deps = { store: () => store } as unknown as ScreenDeps;
    const blocks = await archiveSection(d, deps);
    return { grid: blocks.find((b: any) => b.kind === 'grid' && b.id === 'archive'), d };
  };
  const ids = (g: any) => g.rows.map((r: any) => r.id);
  const rowOf = (g: any, id: string) => g.rows.find((r: any) => r.id === id);

  for (const narrow of [false, true]) {
    const at = narrow ? 'phone' : 'wide';
    const { grid } = await draw(narrow);
    const port = rowOf(grid, 'bs-p-port');
    check(`${at}: an archived build with its sub build archived with it shows the fold arrow and line, folded by default`, !!port && port.subs?.count === 1 && port.subs.open === false && /▸ 1 sub build, archived with it/.test(port.cells[0].sub) && !ids(grid).includes('bs-p-port-sub'), port?.cells[0]);
    check(`${at}: its words stay "Landed, 2 steps moved to a sub build", never just Landed`, narrow ? /Landed, 2 steps moved to a sub build/.test(port.cells[0].sub) : port.cells[2].text === 'Landed, 2 steps moved to a sub build', port.cells);
    check(`${at}: its menu has the fold press first`, port.menu[0].id === 'subs-fold' && port.menu[0].args.open === true && port.menu[0].args.id === 'p-port');
    const voice = rowOf(grid, 'bs-p-voice');
    check(`${at}: an archived build whose running sub build was kept says where it is and how it stands`, !!voice && /kept in Builds, running/.test(voice.cells[0].sub) && voice.subs.kept[0] === 'p-voice-sub', voice?.cells[0]);
    const opens = voice.menu.find((m: any) => m.id === 'sub-open-p-voice-sub');
    check(`${at}: and a tap opens the kept sub build in Builds`, !!opens && opens.command === 'build-studio.plan' && opens.args.id === 'p-voice-sub' && opens.args.in === 'builds', voice.menu.map((m: any) => m.id));
    const fail = rowOf(grid, 'bs-p-fail');
    check(`${at}: a failed sub build archived with its build is under it, folded`, /1 sub build, archived with it/.test(fail.cells[0].sub) && !ids(grid).includes('bs-p-fail-sub'));
    const both = rowOf(grid, 'bs-p-both');
    check(`${at}: a build whose sub build landed names it as kept in Builds, landed`, /kept in Builds, landed/.test(both.cells[0].sub), both.cells[0]);
    check(`${at}: a plan with no sub builds draws as before`, !rowOf(grid, 'bs-p-old').subs && !/sub build/.test(rowOf(grid, 'bs-p-old').cells[0].sub) && rowOf(grid, 'bs-p-old').menu[0].id === 'open');
    check(`${at}: every row keeps the grid's columns`, grid.rows.every((r: any) => r.cells.length === grid.columns.length) && grid.columns.length === (narrow ? 2 : 4));
  }

  // folded and open, kept after a reload
  await S().change((doc) => { SB.setSubsOpen(doc, doc.items as any, 'p-port', true); SB.setSubsOpen(doc, doc.items as any, 'p-fail', true); });
  for (const narrow of [false, true]) {
    const at = narrow ? 'phone' : 'wide';
    const { grid } = await draw(narrow, '', S()); // a new store: nothing remembered, read from the rows
    const i = ids(grid).indexOf('bs-p-port');
    const subRow = grid.rows[i + 1];
    check(`${at}: opened, after a reload the sub build is set in right under its build, joined by a line, with the Sub build chip`, subRow?.id === 'bs-p-port-sub' && subRow.sub === true && subRow.joined === true && subRow.depth === 1 && subRow.cells[0].text.startsWith('└─ ') && subRow.cells[0].chips?.[0]?.label === 'Sub build', subRow);
    check(`${at}: the build's arrow says open`, /▾ 1 sub build/.test(grid.rows[i].cells[0].sub) && grid.rows[i].menu[0].args.open === false);
    check(`${at}: an open failed sub build is under its build too`, ids(grid)[ids(grid).indexOf('bs-p-fail') + 1] === 'bs-p-fail-sub');
  }
  await S().change((doc) => { SB.setSubsOpen(doc, doc.items as any, 'p-port', false); });
  {
    const { grid } = await draw(false, '', S());
    check('folded again, after a reload it stays folded, and the other build stays open', !ids(grid).includes('bs-p-port-sub') && ids(grid).includes('bs-p-fail-sub'));
  }

  // search, filters and the order keep the pair together: a hit on one shows the other, folded
  for (const narrow of [false, true]) {
    const at = narrow ? 'phone' : 'wide';
    const bySub = (await draw(narrow, 'the rest')).grid;
    const pi = ids(bySub).indexOf('bs-p-port');
    check(`${at}: a search that hits only the sub build shows its build too, folded, right above it`, pi >= 0 && ids(bySub)[pi + 1] === 'bs-p-port-sub' && bySub.rows[pi].folded === true && bySub.rows[pi].open === false && !bySub.rows[pi + 1].folded, ids(bySub));
    const byParent = (await draw(narrow, 'port the tables')).grid;
    check(`${at}: a search on the build shows its sub build under it, even folded away`, ids(byParent)[ids(byParent).indexOf('bs-p-port') + 1] === 'bs-p-port-sub');
    const onlyFail = (await draw(narrow, 'second go')).grid;
    check(`${at}: a hit on the failed sub build shows its build, folded, and nothing else`, ids(onlyFail).join() === 'bs-p-fail,bs-p-fail-sub' && onlyFail.rows[0].folded === true, ids(onlyFail));
    const filtered = (await draw(narrow, '', S(), 'step')).grid;
    check(`${at}: a filter that fits neither shows neither`, filtered.rows.length === 0);
    const all = (await draw(narrow)).grid;
    const order = ids(all);
    check(`${at}: in the archive's order (newest first) every sub build comes right after its build`, ['p-port', 'p-fail'].every((p) => !order.includes(`bs-${p}-sub`) || order.indexOf(`bs-${p}-sub`) === order.indexOf(`bs-${p}`) + 1) && order.indexOf('bs-p-both') < order.indexOf('bs-p-old'), order);
  }

  // a kept sub build outside the archive still names its archived build
  const store = S();
  const parent = await store.parent('p-voice-sub');
  const live = await store.load();
  const rowData = R.buildRows(live.items, { doc: live }).find((r) => r.id === 'p-voice-sub')!;
  const d0 = { doc: live, narrow: false, at: 0, lock: undefined } as unknown as Draw;
  const drawn = buildRow(d0, { id: 'p-voice-sub', cells: [{ text: 'Voice words, again' }], menu: [] }, rowData);
  check('a kept sub build in Builds still names the build it came from, which is in the archive', parent?.archived === true && parent.item.id === 'p-voice' && /sub build of p-voice/.test(drawn.cells[0].sub) && drawn.cells[0].chips?.[0]?.label === 'Sub build', drawn.cells[0]);
  check('and it was not stopped by the archiving: it still runs', live.items.find((x: M.Item) => x.id === 'p-voice-sub')?.status === 'building');
  check('a landed sub build stays live when its build is archived, still naming it', live.items.find((x: M.Item) => x.id === 'p-both-sub')?.parentId === 'p-both');

  // the archived build opened: its moved steps greyed, each opening the sub build wherever it is
  {
    const store2 = S();
    const doc = await store2.load();
    const live2 = { q: {}, archiveLimit: 100, archived: 'bs-p-voice', open: new Set(), dialog: null } as any;
    const d = { ctx: {} as any, doc, live: live2, view: defaultView(), narrow: false, at: 0, lock: undefined, apps: [] } as Draw;
    const grid = (await archiveSection(d, { store: () => store2 } as unknown as ScreenDeps)).find((b: any) => b.kind === 'grid' && b.id === 'archive') as any;
    const row = rowOf(grid, 'bs-p-voice');
    const steps = row.detail.find((b: any) => b.kind === 'grid');
    const moved = steps.rows.find((r: any) => r.greyed);
    check('an archived build opened shows its moved step greyed, "Moved to the sub build" and why it failed, a tap opening the kept sub build', !!moved && moved.cells[1].chip.label === 'Moved to the sub build' && /CI stayed red/.test(moved.cells[0].sub) && moved.action.args.id === 'p-voice-sub' && moved.action.command === 'build-studio.plan', moved);
    const facts = row.detail.find((b: any) => b.kind === 'facts').items;
    check('and its facts say "Landed, 1 step moved to a sub build" and where the sub build is', facts.some((f: any) => f.value === 'Landed, 1 step moved to a sub build') && facts.some((f: any) => f.label === 'Sub builds' && /kept in Builds/.test(f.value)), facts);
    live2.archived = 'bs-p-port';
    const grid2 = (await archiveSection(d, { store: () => store2 } as unknown as ScreenDeps)).find((b: any) => b.kind === 'grid' && b.id === 'archive') as any;
    const moved2 = rowOf(grid2, 'bs-p-port').detail.find((b: any) => b.kind === 'grid').rows.filter((r: any) => r.greyed);
    check('a moved step whose sub build went to the archive with it opens that archived sub build', moved2.length === 2 && moved2.every((r: any) => r.action.command === 'build-studio.archive.show' && r.action.args.id === 'bs-p-port-sub'), moved2.map((r: any) => r.action));
  }
}

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/archive.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
