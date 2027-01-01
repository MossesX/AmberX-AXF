/**
 * Build Studio's screen tests, The dialogs: the columns dialog, the Queue full pop-up and Model assignment.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/dialogs.test.ts
 *
 * Its checks are phases of the one walk through the screen (screen/test-setup.ts, SEQUENCE); screen.test.ts runs them
 * with all the others. Run by itself, the walk runs up to its last phase and only its own checks are counted.
 *
 * Fails when a column cannot be hidden and brought back, a full queue is not asked about in the little pop-up, or Model assignment offers a model other than Fable or Opus;
 * or when archiving a build (on a store of its own in memory, drawn on a phone and wide) does not ask about a sub build
 * that is waiting, running or failed, asks about one that landed, does not name each and how it stands, lets a running
 * one be archived (stopped) without saying so, or an answer does not do what it says in the store's archive call, or
 * Cancel archives anything.
 */
import { ID, isMain, type Phases } from './test-setup';
import type { Item } from '../model';
import { createStore, type StoreContext } from '../store';
import { ARCHIVE_DIALOG, archiveAsks, archivePress, dialogOf } from './dialogs';
import { defaultView, type Draw } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const phases: Phases = {
  'columns': async (h) => {
    const { check, run, say, page, block, tap, inMenu, sound } = h;
    let p: any;
    await run('dialog', { dialog: 'columns' });
    p = await page();
    sound(p, 'columns dialog');
    const colField = block(p, 'form', 'columns').fields.find((f: any) => f.id === 'plans-model');
    await tap(colField.save, { shown: false });
    await run('dialog.close');
    p = await page();
    check('a column is hidden with a tick, and its cells go with it', colField.value === true && !block(p, 'grid', 'plans').columns.some((c: any) => c.id === 'model') && block(p, 'grid', 'plans').rows.every((r: any) => r.cells.length === block(p, 'grid', 'plans').columns.length));
    check('by voice: "show the column model" brings it back', (await say('show the column model')).ok && block(await page(), 'grid', 'plans').columns.some((c: any) => c.id === 'model'));
    check('every plan menu ends with Settings: the settings page and the columns', inMenu(block(await page(), 'grid', 'plans').rows[0].menu, 'settings', 'settings-page').command === 'amberx.settings.show' && !!inMenu(block(await page(), 'grid', 'plans').rows[0].menu, 'settings', 'columns'));
  },
  'queue-full': async (h) => {
    const { check, run, page, block, tap, inMenu, sound } = h;
    const { made, second, third } = h.s;
    let p: any;
    /* ---------------------------------------------------------------- queue full: the little pop-up */

    await run('queue-limit', { value: 1 });
    const q1 = await tap(inMenu(block(await page(), 'grid', 'plans').rows.find((r: any) => r.id === made.plan.id).menu, 'send', 'queue'));
    check('a tap queues a plan', q1.ok && q1.plan.status === 'queued', q1);
    const q2 = await tap(inMenu(block(await page(), 'grid', 'plans').rows.find((r: any) => r.id === second.plan.id).menu, 'send', 'queue'));
    check('a tap that finds the queue full is not a failure: it is asked', q2.ok && q2.full === true && q2.queued === false, q2);
    p = await page();
    sound(p, 'queue full');
    check('the little pop-up says the queue is full and offers a higher limit', p.dialog?.id === 'queue-full' && p.dialog.size === 'small' && /Queue full \(1 of 1\)/.test(p.dialog.title) && block(p, 'form', 'queue-full').fields[0].value === 2, p.dialog);
    const raised = await tap(block(p, 'form', 'queue-full').actions[0], { limit: 2 });
    p = await page();
    check('Raise and queue saves the limit, queues it and closes the pop-up', raised.ok && raised.plan.status === 'queued' && !p.dialog && (await run('queue.show', { by: 'test' })).limit.limit === 2, raised);
    check('over REST (no ask) a full queue is still refused', (await run('queue', { id: third.plan.id })).ok === false);
    await run('queue-limit', { value: 20 });
  },
  'models': async (h) => {
    const { check, run, page, block, sound } = h;
    const { second } = h.s;
    let p: any;
    /* ---------------------------------------------------------------- model assignment */

    const modelsOpened = await run('models', { id: second.plan.id });
    p = await page();
    sound(p, 'models dialog');
    check('Model assignment opens a dialog: the whole build, then every step', modelsOpened.ok && p.dialog?.id === 'models' && block(p, 'toolbar', 'models-build').groups[0].items.filter((i: any) => i.command === `${ID}.model.set`).length === 3 && block(p, 'form', 'models-steps').fields.length === 2, p.dialog?.id);
    check('only Fable and Opus (or the splitter) can be picked', block(p, 'form', 'models-steps').fields.every((f: any) => f.options.map((o: any) => o.id).join() === ',fable,opus'));
    await run('dialog.close');

    await archiveQuestion(check);
  },
};

/* ---------------------------------------------------------------- archiving a build with a sub build: the question */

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

const STATES: Array<[string, string, string]> = [['waiting', 'planned', 'Waiting for you'], ['running', 'building', 'Running'], ['failed', 'failed', 'Failed'], ['landed', 'landed', 'Landed']];

async function archiveQuestion(check: (name: string, ok: unknown, detail?: unknown) => void): Promise<void> {
  const seed = async (subStatus: string | null) => {
    const S = memoryStore();
    await S().change((doc) => {
      doc.items.push({ id: 'p-a', title: 'Port the tables', status: 'landed', notes: '', steps: [{ id: 'p-a-s1', title: 'Tables', status: 'done' }, { id: 'p-a-s2', title: 'Rows', status: 'failed', movedTo: 'p-a-sub', movedWhy: 'CI stayed red' }] } as any);
      if (subStatus) doc.items.push({ id: 'p-a-sub', title: 'Port the tables, the rest', status: subStatus, notes: '', parentId: 'p-a', origin: { failedStep: 'p-a-s2', why: 'CI stayed red', branch: 'claude/p-a-sub', tries: [] }, ...(subStatus === 'planned' ? { subWaiting: true } : {}), steps: [{ id: 'x1', title: 'Rows', status: 'todo' }] } as any);
    });
    return S;
  };
  const drawOf = async (S: () => ReturnType<typeof createStore>, narrow: boolean) => {
    const doc = await S().load();
    const d = { ctx: {} as any, doc, live: { q: {}, archiveLimit: 100, archived: null, open: new Set(), dialog: { kind: ARCHIVE_DIALOG, id: 'p-a' } } as any, view: defaultView(), narrow, at: Date.parse('2027-01-01T12:00:00Z'), lock: undefined, apps: [] } as Draw;
    return { d, it: doc.items.find((x: Item) => x.id === 'p-a')!, dialog: dialogOf(d) as any };
  };
  const liveIds = async (S: () => ReturnType<typeof createStore>) => (await S().load()).items.map((x: Item) => x.id);
  const answer = (dialog: any, id: string) => dialog.blocks.find((b: any) => b.kind === 'actions' && b.id === 'archive-answer').items.find((a: any) => a.id === id);

  for (const narrow of [false, true]) {
    const at = narrow ? 'phone' : 'wide';
    for (const [state, status, words] of STATES) {
      const S = await seed(status);
      const { d, it, dialog } = await drawOf(S, narrow);
      const press = archivePress(d, it);
      if (state === 'landed') {
        check(`${at}: a build whose sub build landed is archived with no question`, archiveAsks(d.doc, 'p-a').length === 0 && dialog === null && press.command === `${ID}.archive.add` && press.args.id === 'p-a' && press.args.subBuilds === undefined, press);
        await S().archiveBuild(press.args.id, {});
        check(`${at}: and the landed sub build stays live, still naming it`, (await liveIds(S)).join() === 'p-a-sub', await liveIds(S));
        continue;
      }
      check(`${at}, sub build ${state}: Archive opens the question instead of archiving`, press.command === `${ID}.dialog` && press.args.dialog === ARCHIVE_DIALOG && press.args.id === 'p-a' && press.label === 'Archive…', press);
      const grid = dialog?.blocks.find((b: any) => b.kind === 'grid' && b.id === 'archive-subs');
      check(`${at}, sub build ${state}: the question names the sub build and how it stands`, dialog?.id === ARCHIVE_DIALOG && dialog.size === 'small' && /^Archive "Port the tables"\?$/.test(dialog.title) && grid.rows.length === 1 && grid.rows[0].cells[0].text === 'Port the tables, the rest' && grid.rows[0].cells[0].chips[0].label === 'Sub build' && grid.rows[0].cells[1].chip.label === words, dialog);
      check(`${at}, sub build ${state}: phone two columns, wide three, every row filled`, grid.columns.length === (narrow ? 2 : 3) && grid.rows.every((r: any) => r.cells.length === grid.columns.length));
      const withIt = answer(dialog, 'archive-with');
      const keep = answer(dialog, 'keep');
      const cancel = answer(dialog, 'cancel');
      check(`${at}, sub build ${state}: it offers to archive it with the build, keep it, or cancel`, withIt?.command === `${ID}.archive.add` && withIt.args.subBuilds === 'archive' && keep?.command === `${ID}.archive.add` && keep.args.subBuilds === 'keep' && cancel?.command === `${ID}.dialog.close` && !cancel.args, [withIt, keep, cancel]);
      const running = dialog.blocks.find((b: any) => b.id === 'archive-running');
      if (state === 'running') {
        check(`${at}: a running sub build is never stopped unsaid: the dialog says archiving does not stop it`, running?.kind === 'note' && running.tone === 'warning' && /does not stop it/.test(running.text) && /recall it first/.test(running.text), running);
        check(`${at}: taking a running sub build along is not offered until it is recalled; keeping it is`, typeof withIt.disabled === 'string' && /recall it first/.test(withIt.disabled) && !keep.disabled && keep.tone === 'primary' && /It runs on/.test(JSON.stringify(grid.rows[0].cells)));
      } else {
        check(`${at}, sub build ${state}: nothing runs, so nothing is said about stopping and both answers are open`, !running && !withIt.disabled && !keep.disabled && withIt.tone === 'primary');
      }
      // cancel and no answer: nothing is archived
      check(`${at}, sub build ${state}: with no answer the store's archive call refuses, so the question is needed`, await S().archiveBuild('p-a', {}).then(() => false, (e) => e?.code === 'conflict'));
      check(`${at}, sub build ${state}: Cancel archives nothing`, (await liveIds(S)).join() === 'p-a,p-a-sub' && (await S().archiveList()).total === 0);
      // the answers, through the store's archive call
      if (!narrow) {
        const kept = await S().archiveBuild(keep.args.id, { subBuilds: keep.args.subBuilds, by: 'brett' });
        const after = await S().load();
        check(`sub build ${state}: "Keep" archives only the build; the sub build stays, as it was, naming its build`, kept.keptSubBuilds.join() === 'p-a-sub' && after.items.map((x: Item) => x.id).join() === 'p-a-sub' && after.items[0]!.status === status && after.items[0]!.parentId === 'p-a' && (await S().parent('p-a-sub'))?.archived === true, kept);
        const S2 = await seed(status);
        if (state === 'running') {
          check('sub build running: archiving it along is refused by the store too (it would have to be stopped)', await S2().archiveBuild('p-a', { subBuilds: 'archive' }).then(() => false, (e) => e?.code === 'conflict') && (await liveIds(S2)).join() === 'p-a,p-a-sub');
        } else {
          const both = await S2().archiveBuild(withIt.args.id, { subBuilds: withIt.args.subBuilds, by: 'brett' });
          check(`sub build ${state}: "Archive it with the build" archives both in one go`, both.archived.map((r) => r.id).sort().join() === 'bs-p-a,bs-p-a-sub' && (await liveIds(S2)).length === 0, both);
        }
      }
    }
    const S = await seed(null);
    const { d, it, dialog } = await drawOf(S, narrow);
    const press = archivePress(d, it);
    check(`${at}: a build with no sub build is archived at once, no question`, dialog === null && press.command === `${ID}.archive.add` && press.label === 'Archive' && press.args.subBuilds === undefined);
  }
}

if (isMain(import.meta.url)) void import('../screen.test').then((s) => s.runScreenTests('screen/dialogs.test.ts')).catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
