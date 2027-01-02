/**
 * Only one pipeline ever drives: the old Build Studio keeps running the builds until the driver is switched over.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/driver.test.ts
 *
 * The old Build Studio is stood in for by what its own read-only answers hold (`state`, `archive`, `test-log`) and
 * an on / off pipeline; this Build Studio is the real plugin on the Dev Console's own host parts, its rows in a store
 * in memory. The relay (`relay.ts`) carries the readings between them, as it does for real.
 *
 * Fails when:
 *   - it does not start with its driver off, or with the driver off a plan can be changed here, a pipeline is handed a
 *     build, a report or a hello is taken, or the clock stops a step
 *   - a reading loses a plan, a build, a line of history, a queue place, an archived row or a test run, or holds one
 *     twice; reading the same thing again changes a row; a plan is in the live list and the archive at once
 *   - something is ever written to the old Build Studio
 *   - the driver can be taken while the old pipeline is on, from a reading that is not fresh, with no reading, on the
 *     first ask, or while a build is landing; or handed back while a pipeline is on here
 *   - two drivers can run at once: in 300 random runs of readings, switches, hellos, reports and takes, a build is
 *     handed out or moved here while the old one holds the driver, the driver moves while the side giving it up is
 *     on, or a pipeline from before a hand-over moves a build after it
 *   - a second process (its own copy of the rows) can move a build after the driver was handed back by the first
 *   - a build in progress does not survive the switch: its status, steps, results, PR, history or queue place differ,
 *     it cannot carry on from where it was, or it is lost or doubled on the way back
 *   - the switch cannot be done by voice
 *   - a step run from here is not measured: a step on the VPS writes no row, or not exactly one, with its CPU, memory,
 *     time, model, where it ran and the size of the machine; a failed step (or one whose run throws) writes none; a
 *     step on a pod writes none; an error in measuring fails or changes a step; a sampler is left after a step ends
 *   - a step can be run from here while the old one drives or by a pipeline from before a hand-over; a step does not
 *     run through the dispatch; where it runs (RunPod or VPS) is not written on the step before it starts, or its
 *     slot does not show it; a step whose pod died is reported done instead of back in line
 */
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../../../../framework/core/amberx-plugin-loader';
import { createAppRegistry } from '../../../../framework/core/amberx-apps';
import { readPluginFolders } from '../../server/files';
import { pluginSource } from '../../server/plugins';
import * as Dispatch from './dispatch';
import * as D from './driver';
import * as I from './importer';
import * as M from './model';
import * as Measure from './measure';
import * as Relay from './relay';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
const ID = 'build-studio';

async function main() {
  const fs: any = await import('node:fs');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const appManifest = JSON.parse(fs.readFileSync(path.resolve(here, '../../app.manifest.json'), 'utf8'));
  const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../framework/core/data-store.${'mjs'}`);

  let failed = 0;
  let passed = 0;
  const check = (name: string, ok: unknown, detail: unknown = '') => {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}` : ''}`);
  };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const folders = readPluginFolders(path.resolve(here, '..'));

  /** One process of the Dev Console on the given rows. Two of them on the same rows are two processes. */
  const consoleOn = async (data: any) => {
    const store = (owner: string): PluginStore => ownerStore(data, owner);
    const shell = createAmberxShell({ store });
    const loader = createPluginLoader({ shell, source: pluginSource(folders), store });
    const apps = createAppRegistry({ shell, catalog: [appManifest], loader, store });
    await apps.restore();
    const run = (command: string, args: Record<string, unknown> = {}) => shell.run(`${ID}.${command}`, args) as Promise<any>;
    const say = (text: string) => shell.voice(text) as Promise<any>;
    const heard: any[] = [];
    shell.on(`${ID}.driver.changed`, (d) => heard.push(d));
    return { shell, run, say, heard, rows: async () => (await ownerStore(data, `plugins/${ID}`).list()).items.map((i: { path: string }) => i.path) as string[] };
  };

  /* ---------------------------------------------------------------- the old Build Studio, stood in for */

  const T0 = '2026-12-25T09:00:00.000Z';
  const shown = { label: 'x', tone: 'info', stage: 'pipeline', next: [], editable: false, stepsDone: 1, models: { line: 'x' }, canAssign: true, wasSplit: true, canStop: true };
  const step = (id: string, title: string, status: string, files: string[], extra: any = {}) => ({ id, title, text: `Do ${title}`, status, done: status === 'done', files, model: '', createdAt: T0, updatedAt: T0, runsOn: { model: 'opus', source: 'auto' }, ...extra });
  const plan = (id: string, title: string, status: string, extra: any = {}) => ({
    id, kind: 'plan', title, notes: `Notes of ${title}`, status, type: 'feature', app: 'devconsole', priority: 'P1', model: '', tags: [], scopes: [], emergency: false, queueRank: 0, createdAt: T0, updatedAt: T0, statusAt: T0, by: 'Brett',
    steps: [step(`${id}-s1`, 'One', 'todo', [`${id}/a.ts`]), step(`${id}-s2`, 'Two', 'todo', [`${id}/b.ts`])],
    history: [{ at: T0, by: 'Brett', from: '', to: 'planned', why: 'new plan' }], build: {}, ...shown, ...extra,
  });
  const sent = (to: string) => [{ at: T0, by: 'Brett', from: '', to: 'planned', why: 'new plan' }, { at: T0, by: 'Brett', from: 'planned', to: 'queued', why: 'sent' }, ...(to === 'queued' ? [] : [{ at: T0, by: 'pipeline', from: 'queued', to, why: 'started' }])];
  const old = {
    on: true,
    writes: 0,
    items: [
      plan('p-plan', 'Tidy the settings', 'planned'),
      plan('p-pend', 'Add a grid', 'pending'),
      plan('p-q2', 'Queued second', 'queued', { queueRank: 2, sentAt: T0, history: sent('queued') }),
      plan('p-q1', 'Queued first', 'queued', { queueRank: 1, sentAt: T0, history: sent('queued') }),
      plan('p-rush', 'Rushed fix', 'queued', { queueRank: 3, emergency: true, sentAt: T0, history: sent('queued') }),
      plan('p-build', 'Port the grid', 'building', {
        queueRank: 0.5, sentAt: T0, startedAt: T0, history: sent('building'),
        steps: [step('g1', 'Model', 'done', ['grid/model.ts'], { result: 'the model is in', startedAt: T0, finishedAt: T0 }), step('g2', 'Screen', 'running', ['grid/screen.ts'], { startedAt: new Date().toISOString(), doing: 'drawing rows' }), step('g3', 'Tests', 'todo', ['grid/test.ts'])],
        build: { branch: 'claude/port-the-grid', pr: { number: 900, url: 'https://example.test/pr/900', base: 'main', state: 'open' }, ci: { state: 'green' }, split: { how: 'words', lines: ['3 steps'] }, pipeline: { adapter: 'pipeline-v1', state: 'queued' } },
      }),
      plan('p-done', 'Landed thing', 'landed', { finishedAt: T0, history: [...sent('building'), { at: T0, by: 'pipeline', from: 'landing', to: 'landed', why: 'merged' }] }),
    ] as any[],
    archive: [
      { id: 'bs-p-old1', kind: 'plan', title: 'Old plan one', status: 'planned', sourceSet: 'bs', sourceId: 'p-old1', archivedAt: T0, archivedBy: 'Brett', reason: 'done', item: { id: 'p-old1', title: 'Old plan one', steps: [] } },
      { id: 'orchestrator.build.77', kind: 'build-record', title: 'Old build 77', status: 'landed', sourceSet: 'orchestrator', sourceId: '77', archivedAt: T0, archivedBy: 'import', reason: '', item: { id: 'b-77', source: { raw: true } } },
      { id: 'bs-p-old2', kind: 'plan', title: 'Old plan two', status: 'planned', sourceSet: 'bs', sourceId: 'p-old2', archivedAt: T0, archivedBy: 'Brett', reason: '', item: { id: 'p-old2', title: 'Old plan two', steps: [] } },
    ] as any[],
    runs: [{ id: 'run-1', build: 'p-test', title: 'A test build', lane: 'test', state: 'built', startedBy: 'Brett', startedAt: T0, finishedAt: T0, updatedAt: T0, steps: 2, events: [{ at: T0, kind: 'sent' }, { at: T0, kind: 'status', to: 'built' }] }] as any[],
    state(): any {
      return {
        ok: true, rev: 41, items: JSON.parse(JSON.stringify(this.items)), queue: this.items.filter((it) => it.status === 'queued').map((it) => it.id),
        control: { paused: false, why: '', by: '', at: '', lane: 'live', cap: 3, stepSlots: { total: 8, used: 1 }, queueLimit: { limit: 30, count: 3 }, stepCap: { minutes: 45 }, loopCheck: { repeats: 6, errors: 3, stallMinutes: 90 } },
        testControl: { paused: true, why: 'testing the lane', by: 'Brett', at: T0 },
        pipeline: this.on ? { id: 'pipeline-v1', label: 'Pipeline v1', built: true, state: 'ready', note: '' } : { id: 'none', label: 'No pipeline', built: false, state: 'off', note: '' },
        apps: [{ id: 'devconsole', name: 'Dev Console', description: '', plans: 5 }, { id: 'expenses', name: 'Expenses', description: 'The tracker', plans: 0 }],
      };
    },
    /** The old console's read-only answers. Anything that is not a read is counted as a write to it. */
    async get(pathAsked: string): Promise<any> {
      const [p, query = ''] = pathAsked.split('?');
      const q = new URLSearchParams(query);
      if (p === 'state') return this.state();
      if (p === 'archive') { const o = Number(q.get('offset')) || 0; const l = Number(q.get('limit')) || 100; return { ok: true, rows: this.archive.slice(o, o + l).map(({ item: _item, ...r }) => r), total: this.archive.length }; }
      if (p!.startsWith('archive/')) return { ok: true, row: this.archive.find((r) => r.id === decodeURIComponent(p!.slice(8))) };
      if (p === 'test-log') return { ok: true, rows: this.runs.map(({ events: _e, ...r }) => r), total: this.runs.length };
      if (p!.startsWith('test-log/')) return { ok: true, run: this.runs.find((r) => r.id === decodeURIComponent(p!.slice(9))) };
      this.writes++;
      throw new Error(`not a read: ${pathAsked}`);
    },
  };
  const before = JSON.stringify([old.items, old.archive, old.runs]);

  /* ---------------------------------------------------------------- it starts with its driver off */

  const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const dc = await consoleOn(data);
  const io: Relay.RelayIo = { get: (p) => old.get(p), run: (c, a) => dc.shell.run(c, a) as Promise<any> };

  const first = await dc.run('driver');
  check('it starts with its driver off: the old Build Studio drives', first.ok && first.driver.on === false && first.driver.holder === 'old' && first.driver.status === 'Off' && first.driver.epoch === 0 && /old Build Studio drives/.test(first.said), first);
  check('before anything is read, it says the old one has not been read and what to do', first.driver.canSwitch === false && /not been read yet/.test(first.driver.blocked) && /relay/.test(first.driver.blocked), first.driver);
  const noRead = await dc.run('driver.take', { confirm: true });
  check('the driver cannot be taken with no reading of the old one', noRead.ok === false && noRead.code === 'invalid' && /not been read yet/.test(noRead.message), noRead);
  check('a reading that is not one is refused, and says what one is', (await dc.run('driver.sync', {})).code === 'invalid' && (await dc.run('driver.sync', { state: { items: 'x' } })).code === 'invalid'
    && (await dc.run('driver.sync', { state: { items: [{ id: 'a' }, { id: 'a' }] } })).code === 'invalid' && (await dc.run('driver.sync', { archive: [{ title: 'no id' }] })).code === 'invalid');

  /* ---------------------------------------------------------------- the same plans, queue, history and archive */

  const read1 = await Relay.sync(io);
  const all = async () => (await dc.run('plans', { status: 'all' })).plans as any[];
  const one = async (id: string) => (await dc.run('plan', { id })).plan;
  const plans1 = await all();
  check('every plan and build of the old one is here once, with its status', same(plans1.map((p) => [p.id, p.status]), old.items.map((it) => [it.id, it.status])), plans1.map((p) => [p.id, p.status]));
  check('the reading counts what it brought', read1.plans === 7 && read1.building === 1 && read1.queued === 3 && read1.archived === 3 && read1.testRuns === 1 && read1.pipeline === 'ready', read1);
  const q1 = await dc.run('queue.show');
  check('the queue is in the old one\'s order: the emergency first, then by place', same(q1.queue.map((b: any) => b.id), ['p-rush', 'p-q1', 'p-q2']), q1.queue?.map((b: any) => b.id));
  const b1 = await one('p-build');
  const oldBuild = old.items.find((it) => it.id === 'p-build');
  check('a build in progress is here as it is there: status, steps, results, branch, PR, CI, history', b1.status === 'building' && same(b1.steps.map((s: any) => [s.id, s.status, s.result]), [['g1', 'done', 'the model is in'], ['g2', 'running', ''], ['g3', 'todo', '']])
    && b1.build.branch === 'claude/port-the-grid' && b1.build.pr.number === 900 && b1.build.ci.state === 'green' && same(b1.history, oldBuild.history) && b1.startedAt === T0 && b1.steps[1].doing === 'drawing rows', b1);
  const kept: any = await ownerStore(data, `plugins/${ID}`).value('tables/items/p-build.json');
  const raw1 = JSON.stringify(kept ?? '');
  check('what the old console only shows about a plan is not kept', raw1.includes('"p-build"') && !/"tone"|"stepsDone"|"wasSplit"|"canAssign"|"runsOn"/.test(raw1), raw1.slice(0, 300));
  check('every line of history of every plan is here', (await Promise.all(old.items.map(async (it) => same((await one(it.id)).history, it.history)))).every(Boolean));
  const arch1 = await dc.run('archive', { limit: 500 });
  check('every archived row is here once, whole (an id with dots too)', arch1.total === 3 && same(arch1.rows.map((r: any) => r.id).sort(), old.archive.map((r) => r.id).sort())
    && same((await dc.run('archive.show', { id: 'orchestrator.build.77' })).row.item, { id: 'b-77', source: { raw: true } }), arch1);
  const run1 = await dc.run('test-log.run', { id: 'run-1' });
  check('every test run is here with its events', (await dc.run('test-log')).total === 1 && run1.run.events.length === 2 && run1.run.state === 'built', run1);
  const brake1 = await dc.run('brake');
  check('the brake is the old one\'s: its numbers and the test lane\'s pause', brake1.live.cap === 3 && brake1.live.stepSlots.total === 8 && brake1.live.queueLimit.limit === 30 && brake1.live.stepCap.minutes === 45 && brake1.test.paused === true && brake1.test.why === 'testing the lane', brake1);
  check('the old one\'s apps are on the app list', (await dc.run('apps')).apps.some((a: any) => a.id === 'expenses' && a.description === 'The tracker'));

  const rowsBefore = (await dc.rows()).filter((r) => !/state\/head\.json$/.test(r)).sort();
  const itemsBefore = JSON.stringify(await all());
  const read2 = await Relay.sync(io);
  const again = await dc.run('driver.sync', { state: old.state() });
  check('reading the same thing again adds nothing and changes no plan (none twice)', read2.archived === 0 && read2.testRuns === 0 && again.read.added === 0 && again.read.changed === 0 && again.read.same === 7 && again.read.removed === 0
    && JSON.stringify(await all()) === itemsBefore && same((await dc.rows()).filter((r) => !/state\/head\.json$/.test(r)).sort(), rowsBefore) && (await dc.run('archive')).total === 3, [read2, again.read]);

  // the old one moves on: a plan is archived there, one is brought back from its archive, one is removed, the build moves
  const gone = old.items.splice(old.items.findIndex((it) => it.id === 'p-plan'), 1)[0];
  old.archive.push({ id: 'bs-p-plan', kind: 'plan', title: gone.title, status: 'planned', sourceSet: 'bs', sourceId: 'p-plan', archivedAt: T0, archivedBy: 'Brett', reason: 'not now', item: gone });
  old.archive.splice(old.archive.findIndex((r) => r.id === 'bs-p-old2'), 1);
  old.items.unshift(plan('p-old2', 'Old plan two', 'planned'));
  old.items.splice(old.items.findIndex((it) => it.id === 'p-pend'), 1);
  oldBuild.steps[1] = { ...oldBuild.steps[1], status: 'done', done: true, result: 'the screen is in' };
  oldBuild.history.push({ at: T0, by: 'pipeline', from: 'building', to: 'building', why: 'step 2 done' });
  const held = JSON.stringify([old.items, old.archive, old.runs]);
  const read3 = await Relay.sync(io);
  const plans3 = await all();
  const arch3 = await dc.run('archive', { limit: 500 });
  const liveIds = new Set(plans3.map((p) => p.id));
  check('it follows the old one: gone there is gone here, new there is here, a moved build has moved', same(plans3.map((p) => p.id), old.items.map((it) => it.id)) && (await one('p-build')).steps[1].result === 'the screen is in' && (await one('p-build')).history.length === 4, plans3.map((p) => p.id));
  check('a plan is never in the live list and the archive at once', read3.archived === 1 && read3.archiveRemoved === 1 && same(arch3.rows.map((r: any) => r.id).sort(), old.archive.map((r) => r.id).sort())
    && arch3.rows.every((r: any) => !liveIds.has(String(r.sourceId)) || r.sourceSet !== 'bs'), [read3, arch3.rows.map((r: any) => r.id)]);

  /* ---------------------------------------------------------------- with the driver off, nothing is changed or handed out here */

  const refusedAll: Array<[string, any]> = [];
  for (const [c, a] of [
    ['plan.add', { title: 'Made too early' }], ['plan.edit', { id: 'p-q1', title: 'Renamed' }], ['plan.remove', { id: 'p-q1' }], ['step.add', { id: 'p-q1', title: 'Extra' }], ['queue', { id: 'p-old2' }], ['recall', { id: 'p-q1' }],
    ['queue.move', { id: 'p-q1', to: 'back' }], ['pause', {}], ['builds-at-once', { value: 1 }], ['step.kill', { id: 'p-build', step: 'g2' }], ['archive.add', { id: 'p-old2' }], ['archive.restore', { id: 'bs-p-old1' }],
    ['archive.delete', { id: 'bs-p-old1', confirm: true }], ['app.add', { name: 'Too Early' }], ['model.set', { id: 'p-q1', model: 'opus' }], ['undo', {}],
  ] as Array<[string, any]>) refusedAll.push([c, await dc.run(c, a)]);
  check('with the driver off no plan, queue, brake, archive or app is changed here, and each refusal says where they are changed', refusedAll.every(([, r]) => r.ok === false && r.code === 'invalid' && /old Build Studio is driving/.test(r.message)), refusedAll.filter(([, r]) => r.ok !== false || !/old Build Studio is driving/.test(r.message ?? '')).map(([c, r]) => [c, r.code, r.message]));
  const hello0 = await dc.run('pipeline.hello', { adapter: 'pipeline-2', label: 'Pipeline 2', state: 'ready' });
  const next0 = await dc.run('pipeline.next', { limit: 5 });
  const running0 = await dc.run('pipeline.running');
  const report0 = await dc.run('pipeline.report', { id: 'p-build', status: 'testing' });
  const start0 = await dc.run('pipeline.report', { id: 'p-q1', status: 'building' });
  check('with the driver off a pipeline here is handed nothing and can move nothing', hello0.ok === false && next0.ok && next0.builds.length === 0 && next0.driver.on === false && running0.builds.length === 0 && running0.kills.length === 0
    && report0.ok === false && /old Build Studio is driving/.test(report0.message) && start0.ok === false && (await dc.run('pipeline.status')).startable === 0, [hello0, next0.builds, running0.builds, report0, start0]);
  check('with the driver off the clock here stops no step', same((await dc.run('time-check')).did, []) && (await one('p-build')).status === 'building');
  check('all of that left every plan as it was, and nothing was written to the old Build Studio', same((await all()).map((p) => [p.id, p.status]), old.items.map((it) => [it.id, it.status])) && old.writes === 0);

  /* ---------------------------------------------------------------- the switch */

  const onStill = await dc.run('driver.take', { confirm: true });
  check('the driver cannot be taken while the old pipeline is on', onStill.ok === false && /old pipeline is still on \(Pipeline v1: ready\)/.test(onStill.message) && /switch it off in the old console/.test(onStill.message), onStill);
  const relayOn = await Relay.take(io, { yes: true });
  check('not through the relay either', relayOn.ok === false && (await dc.run('driver')).driver.on === false, relayOn);

  old.on = false; // Brett switches the old pipeline off, in the old console
  await Relay.sync(io);
  const syncedDoc: M.Doc = { rev: 0, items: [], driver: { holder: 'old', epoch: 0, sync: { at: new Date(Date.now() - D.SYNC_FRESH_MS - 60_000).toISOString(), pipeline: { state: 'off' } } } };
  check('a reading older than two minutes is not proof the old pipeline is off', /last read 3 minutes ago/.test(D.takeProblem(syncedDoc)) && D.takeProblem({ ...syncedDoc, driver: { ...syncedDoc.driver, sync: { at: new Date().toISOString(), pipeline: { state: 'off' } } } }) === '');
  check('nor is a reading that does not say what its pipeline is', /still on/.test(D.takeProblem({ rev: 0, items: [], driver: { sync: { at: new Date().toISOString() } } })) && I.read({ state: { items: [] } }).pipeline.state === 'unknown');
  check('the driver is never taken while a build is landing', /is landing on main/.test(D.takeProblem({ rev: 0, items: [{ id: 'x', title: 'X', status: 'landing' }], driver: { sync: { at: new Date().toISOString(), pipeline: { state: 'off' } } } })));

  const ask = await dc.say('switch the driver over');
  check('by voice: the first ask only says what would happen', ask.ok && ask.command === `${ID}.driver.take` && ask.switched === false && ask.confirm === true && /1 build in progress carries on/.test(ask.said) && /3 queued/.test(ask.said) && (await dc.run('driver')).driver.on === false, ask);
  const beforeSwitch = JSON.stringify(await Promise.all(old.items.map((it) => one(it.id).then((p) => ({ ...p, moves: undefined, canEdit: undefined, canStop: undefined, canAssign: undefined })))));
  const took = await dc.say('switch the driver over');
  check('by voice: said again, the driver is switched over', took.ok && took.switched === true && took.driver.on === true && took.driver.holder === 'new' && took.epoch === 1 && took.building.length === 1 && took.queued === 3 && /drives the builds now/.test(took.said), took);
  check('everyone is told the driver moved', dc.heard.length === 1 && dc.heard[0].holder === 'new' && dc.heard[0].epoch === 1, dc.heard);
  const afterSwitch = JSON.stringify(await Promise.all(old.items.map((it) => one(it.id).then((p) => ({ ...p, moves: undefined, canEdit: undefined, canStop: undefined, canAssign: undefined })))));
  check('the switch changed no plan or build: every one is as it was the moment before', afterSwitch === beforeSwitch);
  check('taking it again says it is already here', (await dc.run('driver.take', { confirm: true })).ok === false);
  const late = await dc.run('driver.sync', { state: old.state() });
  check('once this one drives, nothing is read over its rows from the old one', late.ok === false && /drives the builds now/.test(late.message) && JSON.stringify(await Promise.all(old.items.map((it) => one(it.id).then((p) => ({ ...p, moves: undefined, canEdit: undefined, canStop: undefined, canAssign: undefined }))))) === beforeSwitch, late);

  /* ---------------------------------------------------------------- a build in progress survives the switch */

  const hello1 = await dc.run('pipeline.hello', { adapter: 'pipeline-2', label: 'Pipeline 2', state: 'ready' });
  const running1 = await dc.run('pipeline.running');
  const mine = running1.builds.find((b: any) => b.id === 'p-build');
  check('the pipeline here is handed the build in progress as it was: its steps, what is done, its groups and briefs', hello1.ok && hello1.driver.epoch === 1 && running1.driver.on === true && running1.builds.length === 1 && !!mine
    && same(mine.steps.map((s: any) => [s.id, s.status]), [['g1', 'done'], ['g2', 'done'], ['g3', 'todo']]) && mine.steps.every((s: any) => s.brief.includes('Done means:') && ['fable', 'opus'].includes(s.model)) && same(mine.groups, [['g1', 'g2', 'g3']]), mine);
  const stale = await dc.run('pipeline.report', { id: 'p-build', epoch: 0, steps: [{ id: 'g3', status: 'running' }] });
  check('a pipeline from before the hand-over cannot move it', stale.ok === false && /handed over since this pipeline started/.test(stale.message), stale);
  const carry = await dc.run('pipeline.report', { id: 'p-build', epoch: 1, steps: [{ id: 'g3', status: 'running' }] });
  const finish = await dc.run('pipeline.report', { id: 'p-build', status: 'testing', steps: [{ id: 'g3', status: 'done', result: 'the tests pass' }], ci: { state: 'green' } });
  const b2 = await one('p-build');
  check('it carries on from where it was: its last step runs, it moves to testing, its history goes on', carry.ok && finish.ok && b2.status === 'testing' && b2.steps[2].result === 'the tests pass' && b2.steps[0].result === 'the model is in'
    && b2.build.pr.number === 900 && b2.build.branch === 'claude/port-the-grid' && b2.startedAt === T0 && b2.history.length === 5 && same(b2.history.slice(0, 4), oldBuild.history) && b2.history[4].to === 'testing', b2);
  const next1 = await dc.run('pipeline.next', { limit: 5 });
  check('the queue is handed out in the order it had: the emergency first', same(next1.builds.map((b: any) => b.id), ['p-rush', 'p-q1']) && next1.driver.epoch === 1, next1.builds?.map((b: any) => b.id));
  const madeHere = await dc.say('new plan made in the new console');
  check('now plans are changed here', madeHere.ok && madeHere.plan.status === 'planned' && (await dc.run('queue', { id: 'p-old2' })).ok, madeHere);

  /* ---------------------------------------------------------------- a second process cannot move a build after a hand-back */

  const other = await consoleOn(data); // its own copy of the rows, read while this one drove
  check('a second process sees the same driver', (await other.run('driver')).driver.on === true && (await other.run('pipeline.running')).builds.length === 1);
  const busy = await dc.run('driver.release', { confirm: true });
  check('the driver is not handed back while a pipeline is on here', busy.ok === false && /pipeline here is still on \(Pipeline 2: ready\)/.test(busy.message), busy);
  await dc.run('pipeline.hello', { adapter: 'pipeline-2', label: 'Pipeline 2', state: 'off', note: 'stopped for the hand-back' });
  const askBack = await dc.say('hand the driver back');
  const back = await dc.say('hand the driver back');
  check('by voice: asked twice, the driver is handed back, and what was made or moved here is listed for the old one', askBack.ok && askBack.switched === false && back.ok && back.switched === true && back.driver.on === false && back.epoch === 2
    && same(back.export.changed.map((c: any) => [c.id, c.change]).sort(), [['p-build', 'changed'], ['p-old2', 'changed'], [madeHere.plan.id, 'added']].sort()) && back.export.state.items.length === old.items.length + 1 && !JSON.stringify(back.export).includes('"mirror"'), back);
  const otherReport = await other.run('pipeline.report', { id: 'p-build', status: 'built' });
  const otherNext = await other.run('pipeline.next', { limit: 5 });
  const otherPlan = await other.run('plan.add', { title: 'From the other process' });
  check('the other process, still holding its old copy, can move nothing after the hand-back', otherReport.ok === false && /old Build Studio is driving/.test(otherReport.message) && otherNext.builds.length === 0 && otherPlan.ok === false && (await one('p-build')).status === 'testing', [otherReport, otherNext.builds, otherPlan]);
  check('a pipeline that kept the epoch it had is refused too, even after the driver is taken again', D.driverOf({ rev: 0, items: [], driver: { holder: 'new', epoch: 3 } }).epoch === 3
    && (() => { try { D.mustBeNow({ rev: 0, items: [], driver: { holder: 'new', epoch: 3 } }, 1); return false; } catch (e) { return (e as any).reason === D.DRIVER_MOVED; } })());

  // back under the old one: it reads again; the build it never saw move is as the old one has it, what was made here stays, once
  old.on = true;
  await Relay.sync(io);
  const plans5 = await all();
  check('handed back, a reading loses nothing and doubles nothing: the old one\'s plans once each, and the plan made here still there, once', plans5.filter((p) => p.id === madeHere.plan.id).length === 1 && new Set(plans5.map((p) => p.id)).size === plans5.length
    && same(plans5.filter((p) => p.id !== madeHere.plan.id).map((p) => p.id), old.items.map((it) => it.id)) && (await one('p-build')).status === 'building', plans5.map((p) => [p.id, p.status]));
  check('nothing was ever written to the old Build Studio, and it holds what it held', old.writes === 0 && JSON.stringify([old.items, old.archive, old.runs]) === held && before !== held);

  /* ---------------------------------------------------------------- two drivers can never run at once: 300 random runs */

  let seed = 20261225;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const broke: string[] = [];
  for (let n = 0; n < 300 && broke.length < 5; n++) {
    const doc: M.Doc = M.normalize({ rev: 0, items: [M.normItem({ id: 'b', title: 'B', status: 'building', steps: [{ id: 's', title: 'S', files: ['f.ts'] }] }), M.normItem({ id: 'q', title: 'Q', status: 'queued', steps: [] })] });
    let oldOn = true; // the old pipeline, as it really is
    let pipeHere = false; // a pipeline running against this Build Studio
    let clock = Date.parse('2026-12-25T12:00:00.000Z');
    const at = () => new Date(clock).toISOString();
    const trail: string[] = [];
    for (let i = 0; i < 40; i++) {
      clock += rnd(4) * 45_000;
      const op = rnd(8);
      const was = D.driverOf(doc);
      try {
        if (op === 0) { if (!D.drives(doc)) oldOn = !oldOn; trail.push(`old ${oldOn ? 'on' : 'off'}`); } // the old pipeline is only switched while the old one holds the driver: after the switch it stays off
        else if (op === 1) { I.mirror(doc, I.read({ state: { items: doc.items.filter((it) => it[I.MIRROR]), pipeline: { id: 'v1', label: 'v1', state: oldOn ? 'ready' : 'off' } } }), { at: at() }); trail.push('read'); }
        else if (op === 2) { D.take(doc, { by: 't', at: at() }); trail.push('take'); if (oldOn) broke.push(`run ${n}: the driver was taken while the old pipeline was on (${trail.join(', ')})`); }
        else if (op === 3) { D.release(doc, { by: 't', at: at() }); trail.push('release'); if (pipeHere) broke.push(`run ${n}: the driver was handed back while a pipeline was on here (${trail.join(', ')})`); }
        else if (op === 4) { D.mustDrive(doc, 'pipeline'); pipeHere = !pipeHere; doc.pipeline = { id: 'p2', label: 'P2', state: pipeHere ? 'ready' : 'off', at: at() }; trail.push(`here ${pipeHere ? 'on' : 'off'}`); }
        else if (op === 5) { D.mustDrive(doc, 'pipeline'); D.mustBeNow(doc, rnd(3) === 0 ? was.epoch - 1 : was.epoch); trail.push('report'); if (oldOn) broke.push(`run ${n}: a build was moved here while the old pipeline was on (${trail.join(', ')})`); }
        else if (op === 6) { D.mustDrive(doc, 'pipeline'); trail.push('next'); if (oldOn) broke.push(`run ${n}: a build was handed out here while the old pipeline was on (${trail.join(', ')})`); }
        else { D.mustDrive(doc, 'person'); trail.push('edit'); if (oldOn) broke.push(`run ${n}: a plan was changed here while the old one drove (${trail.join(', ')})`); }
      } catch (e) {
        if (!(e instanceof M.Refused)) broke.push(`run ${n}: ${String(e)}`);
        if (op === 5 && D.drives(doc) && D.driverOf(doc).epoch !== was.epoch) broke.push(`run ${n}: a refusal moved the driver`);
      }
      const d = D.driverOf(doc);
      if (d.holder === 'new' && oldOn) broke.push(`run ${n}: both drive at once (${trail.join(', ')})`);
      if (d.holder === 'old' && pipeHere && D.driverOf(doc).epoch === was.epoch + 1) broke.push(`run ${n}: handed back with a pipeline on here (${trail.join(', ')})`);
      if (d.epoch < was.epoch || (d.holder !== was.holder && d.epoch !== was.epoch + 1)) broke.push(`run ${n}: the epoch did not go up by one with the hand-over`);
      if (d.holder === 'old') pipeHere = pipeHere && false; // a pipeline here stops being handed anything: it idles
    }
  }
  check('300 random runs of readings, switches, hellos, reports and takes: never two drivers at once', broke.length === 0, broke.join('\n     '));

  // at the same moment: a switch, a reading, a report and a person's change all asked together still end in one holder and whole rows
  const data2 = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const dc2 = await consoleOn(data2);
  const io2: Relay.RelayIo = { get: (p) => old.get(p), run: (c, a) => dc2.shell.run(c, a) as Promise<any> };
  old.on = false;
  await Relay.sync(io2);
  const burst = await Promise.all([
    dc2.run('driver.take', { confirm: true }), dc2.run('driver.sync', { state: old.state() }), dc2.run('pipeline.report', { id: 'p-build', status: 'testing' }), dc2.run('plan.add', { title: 'In the burst' }),
    dc2.run('driver.sync', { state: old.state() }), dc2.run('pipeline.next', {}), dc2.run('driver.take', { confirm: true }),
  ]);
  const end = (await dc2.run('driver')).driver;
  const plansEnd = (await dc2.run('plans', { status: 'all' })).plans as any[];
  check('asked all at once, the switch happens exactly once and every plan is still there once', burst.filter((r, i) => (i === 0 || i === 6) && r.ok && r.switched).length === 1 && end.on === true && end.epoch === 1
    && new Set(plansEnd.map((p) => p.id)).size === plansEnd.length && old.items.every((it) => plansEnd.some((p) => p.id === it.id)), [burst.map((r) => [r.ok, r.code ?? '', r.switched ?? '']), end, plansEnd.length]);

  /* ---------------------------------------------------------------- the relay over HTTP: reads from the old one, commands to this one */

  const calls: Array<[string, string, string]> = [];
  const realFetch = (globalThis as any).fetch;
  (globalThis as any).fetch = async (u: string, init: any = {}) => {
    const at = new URL(u);
    calls.push([init.method ?? 'GET', at.origin, String(init.headers?.authorization ?? '')]);
    const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
    if (at.origin === 'http://old.test') {
      if ((init.method ?? 'GET') !== 'GET') { old.writes++; return answer({}, 405); }
      return answer(await old.get(at.pathname.replace(`/${Relay.OLD_PATH}/`, '') + at.search));
    }
    const body = JSON.parse(init.body);
    return answer(await dc2.shell.run(body.command, body.args));
  };
  try {
    const lines: string[] = [];
    const env = { BUILD_STUDIO_FROM_AUTH: 'Bearer from', BUILD_STUDIO_TO_AUTH: 'Bearer to' };
    const codeSync = await Relay.main(['sync', '--from', 'http://old.test/', '--to', 'http://new.test'], env, (l) => lines.push(l));
    const codeStatus = await Relay.main(['status', '--to', 'http://new.test'], env, (l) => lines.push(l));
    const codeNone = await Relay.main(['sync', '--to', 'http://new.test'], env, (l) => lines.push(l));
    check('the relay over HTTP only reads from the old console and only runs commands on this one, signed in from the environment', codeStatus === 0 && codeNone === 1 && calls.length > 0
      && calls.every(([m, o, a]) => (o === 'http://old.test' ? m === 'GET' && a === 'Bearer from' : m === 'POST' && a === 'Bearer to')) && old.writes === 0 && lines.some((l) => /drives the builds/.test(l)) && lines.some((l) => /--from/.test(l)), [codeSync, codeStatus, codeNone, lines]);
    check('a reading sent while this one drives is refused and says so (exit 1)', codeSync === 1 && lines.some((l) => /drives the builds now/.test(l)), lines);
  } finally { (globalThis as any).fetch = realFetch; }

  /* ---------------------------------------------------------------- a step runs through the dispatch, and says where */

  {
    const doc: M.Doc = M.normalize({ rev: 0, items: [M.normItem({ id: 'b', title: 'B', status: 'building', steps: [{ id: 's1', title: 'One', status: 'running', files: ['a.ts'] }, { id: 's2', title: 'Two', status: 'running', files: ['b.ts'] }, { id: 's3', title: 'Three', files: ['c.ts'] }] })] });
    const change = async <T>(fn: (d: M.Doc) => T): Promise<T> => fn(doc);
    const ran: string[] = [];
    const vps = { run: async (j: Dispatch.StepJob) => { ran.push(j.id); return { state: 'done' as const, exitCode: 0, why: '', left: 0 }; } };
    const jobOf = (step: string) => ({ id: `b/${step}`, build: 'b', step, repo: 'https://example.test/r.git', branch: `claude/b-${step}`, brief: 'Do it', model: 'opus', argv: ['true'] });
    const stepOf = (id: string) => M.runSteps(doc.items[0]!).find((x) => x.id === id)!;

    let refused = '';
    try { await D.runStep({ dispatch: Dispatch.createDispatch({ vps }), change }, jobOf('s1')); } catch (e: any) { refused = String(e?.reason); }
    check('while the old Build Studio drives, a step is not run from here: refused, nothing started, nothing written on it', refused === D.DRIVER_OFF && ran.length === 0 && D.placeOf(stepOf('s1')) === null, [refused, ran]);

    doc[D.DRIVER_PART] = { holder: 'new', epoch: 2, at: '2027-01-02T10:00:00.000Z', by: 'test', why: '' };
    let stale = '';
    try { await D.runStep({ dispatch: Dispatch.createDispatch({ vps }), change }, jobOf('s1'), { epoch: 1 }); } catch (e: any) { stale = String(e?.reason); }
    check('a pipeline from before a hand-over cannot run a step', stale === D.DRIVER_MOVED && ran.length === 0, [stale, ran]);

    let placedBeforeRun = false;
    const watching = { run: async (j: Dispatch.StepJob) => { placedBeforeRun = D.placeOf(stepOf('s1'))?.where === 'vps'; return vps.run(j); } };
    const out = await D.runStep({ dispatch: Dispatch.createDispatch({ vps: watching }), change }, jobOf('s1'), { epoch: 2 });
    const kept = D.placeOf(stepOf('s1'));
    check('a step runs through the dispatch: on the VPS as it starts out, and where it runs is written on the step before it starts', out.done && out.where === 'vps' && same(ran, ['b/s1']) && placedBeforeRun && kept?.where === 'vps' && kept.said === 'VPS' && !!kept.at && kept.pod === '', [out, kept]);
    check('its report says done only because it is', same([out.report.id, out.report.status], ['s1', 'done']) && /VPS/.test(out.report.result), out.report);

    // placed on RunPod: the step says RunPod and which pod
    const seat = { step: 'b-s2', pod: 'pod7', podName: 'axf-build-1', ready: true, started: false };
    const pods: any = { take: async () => ({ ok: true, data: seat }), seatOf: async () => seat, release: async () => ({ ok: true, data: { seated: true, pod: 'pod7' } }), tick: async () => ({ ready: [], dead: [], stopped: [] }), onDead: () => () => {} };
    const podStep = { id: 'b-s2', state: 'done', ended: true, why: '', exitCode: 0, branch: 'claude/b-s2', commit: 'abc1234567890def', pushed: true, left: 0, bootId: 'boot-1' };
    const runner: any = { start: async () => ({ ok: true, step: { ...podStep, state: 'running', ended: false, commit: '' } }), state: async () => ({ ok: true, step: podStep }), stop: async () => ({ ok: true, step: podStep }), forget: async () => ({ ok: true }) };
    const onPod = await D.runStep({ dispatch: Dispatch.createDispatch({ placement: () => 'runpod', vps, pods, runner, sleep: async () => {} }), change }, jobOf('s2'), { epoch: 2 });
    const kept2 = D.placeOf(stepOf('s2'));
    check('placed on RunPod, the step says RunPod and the pod, and comes back as its branch', onPod.done && onPod.where === 'runpod' && kept2?.where === 'runpod' && kept2.said === 'RunPod' && kept2.pod === 'pod7' && kept2.podName === 'axf-build-1' && /RunPod \(axf-build-1\).*claude\/b-s2 at abc123456789/.test(onPod.report.result) && same(ran, ['b/s1']), [onPod, kept2]);

    const slots = D.slotsWithPlace(doc, M.stepSlots(doc));
    const rows: any[] = slots.slots.filter((r: any) => !r.empty);
    check('each slot shows where its step runs: RunPod with its pod, or VPS', same(rows.map((r) => [r.step, r.where, r.whereSaid, r.pod]), [['s1', 'vps', 'VPS', ''], ['s2', 'runpod', 'RunPod', 'axf-build-1']]) && slots.used === 2 && slots.slots.some((r: any) => r.empty && !('where' in r)), rows);
    delete stepOf('s1').place;
    check('a step that started before places were kept shows VPS, where every step ran', D.slotsWithPlace(doc, M.stepSlots(doc)).slots[0].where === 'vps' && D.placeOf({ place: { where: 'moon' } }) === null);

    // the slot limit: a step takes a slot before anything starts and gives it back when it ends
    {
      const seen: string[] = [];
      let free = true;
      const slots: any = {
        take: async (id: string) => { seen.push(`take ${id}`); return free ? { ok: true, limit: 2, running: 1, on: 'vps' } : { ok: false, code: 'full', limit: 2, running: 2, on: 'runpod', why: 'Every step slot is taken (2 of 2). Automatic, from the power on RunPod. CPU runs out first. The step waits until one is free.' }; },
        release: (id: string) => { seen.push(`release ${id}`); },
      };
      let ran = 0;
      const counting: any = { run: async (job: any, o: any) => { ran += 1; await o.onPlaced({ where: 'vps', said: 'VPS', pod: '', podName: '' }); return { $axf: Dispatch.DISPATCH_SCHEMA, id: job.id, where: 'vps', said: 'VPS', pod: '', podName: '', state: 'done', done: true, backInLine: false, why: '', branch: job.branch, commit: '', pushed: false, exitCode: 0, left: 0 }; } };
      const ok = await D.runStep({ dispatch: counting, change, slots }, jobOf('s3'), { epoch: 2 });
      check('with a free slot the step takes it, runs, and gives it back when it ends', ok.done && ran === 1 && same(seen, ['take b/s3', 'release b/s3']), seen);
      free = false; seen.length = 0;
      const placedBefore = JSON.stringify(stepOf('s3').place);
      const held = await D.runStep({ dispatch: counting, change, slots }, jobOf('s3'), { epoch: 2 });
      check('with every slot taken nothing is started or placed: the step is back in line, to do, with the limit\'s reason', ran === 1 && held.state === 'back' && held.backInLine && !held.done && held.where === 'runpod' && held.said === 'RunPod' && held.report.status === 'todo' && /Every step slot is taken \(2 of 2\).*CPU runs out first/.test(held.report.result)
        && same(seen, ['take b/s3']) && JSON.stringify(stepOf('s3').place) === placedBefore, [held.report, seen]);
      const waits = Dispatch.waitingOutcome({ id: 'b/s3', branch: 'claude/b-s3' }, 'vps', '');
      check('a step held back by the limit is never done, and says it waits', waits.state === 'back' && !waits.done && waits.backInLine && waits.commit === '' && !waits.pushed && waits.where === 'vps' && /waits/.test(waits.why) && waits.$axf === Dispatch.DISPATCH_SCHEMA, waits);
      delete stepOf('s3').place;
    }

    // a pod that dies: the report puts the step back in line, never done
    const base = { $axf: Dispatch.DISPATCH_SCHEMA, id: 'b/s2', where: 'runpod' as const, said: 'RunPod', pod: 'pod7', podName: 'axf-build-1', branch: 'claude/b-s2', commit: '', pushed: false, exitCode: null, left: 0 };
    const back = D.stepReport('s2', { ...base, state: 'back', done: false, backInLine: true, why: 'RunPod says this pod stopped. The step is back in line.' });
    const bad = D.stepReport('s2', { ...base, state: 'timeout', done: false, backInLine: false, why: 'The step ran past its time limit and was ended.' });
    const stopped = D.stepReport('s2', { ...base, state: 'stopped', done: false, backInLine: false, why: '' });
    check('a step whose pod died is reported to do again, never done; a failed or timed-out one failed; a stopped one to do', back.status === 'todo' && /back in line/.test(back.result) && bad.status === 'failed' && stopped.status === 'todo', [back, bad, stopped]);
    M.pipelineReport(doc, { id: 'b', steps: [back] });
    check('reported, that step is in line again and not done, and still says where it last ran', stepOf('s2').status === 'todo' && stepOf('s2').done === false && D.placeOf(stepOf('s2'))?.where === 'runpod' && M.stepSlots(doc).used === 1, stepOf('s2'));
    let wrong = '';
    try { D.placeStep(doc, 'b', 's3', { where: 'moon' as any }); } catch (e: any) { wrong = String(e?.reason); }
    check('a place that is neither RunPod nor VPS is refused', wrong === 'invalid' && D.placeOf(stepOf('s3')) === null, wrong);
  }

  /* ---------------------------------------------------------------- what a step really uses is measured and kept */

  {
    const doc: M.Doc = M.normalize({ rev: 0, items: [M.normItem({ id: 'b', title: 'B', status: 'building', steps: ['s1', 's2', 's3', 's4', 's5'].map((id) => ({ id, title: id, status: 'running', files: [`${id}.ts`] })) })] });
    doc[D.DRIVER_PART] = { holder: 'new', epoch: 2, at: '2027-01-02T10:00:00.000Z', by: 'test', why: '' };
    const change = async <T>(fn: (d: M.Doc) => T): Promise<T> => fn(doc);
    const jobOf = (step: string, more: Record<string, unknown> = {}) => ({ id: `b/${step}`, build: 'b', step, repo: 'https://example.test/r.git', branch: `claude/b-${step}`, brief: 'Do it', model: 'fable', argv: ['true'], ...more });
    const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    const GB = 1024 ** 3;
    // the machine, made up: the step's two processes use more CPU at every look, and hold up to 3 GB between them
    let looks = 0;
    const watched: string[] = [];
    const sys: Measure.MeasureSys = {
      machine: () => ({ cores: 8, memGb: 32 }),
      watch: (mark) => { watched.push(mark); return async () => { looks++; return [{ pid: 10, cpuSeconds: looks * 0.02, memBytes: 2 * GB }, { pid: 11, cpuSeconds: looks * 0.01, memBytes: (looks === 2 ? 1 : 0.5) * GB }]; }; },
    };
    const rows: Measure.StepUse[] = [];
    const notes: string[] = [];
    const measure = Measure.createMeasure({ sys, write: (u) => { rows.push(u); }, note: (l) => notes.push(l), sampleMs: 10, firstMs: 0 });
    const vpsThat = (state: 'done' | 'failed' | 'stopped', ms = 80) => ({ run: async () => { await wait(ms); return { state, exitCode: state === 'done' ? 0 : 1, why: '', left: 0 }; } });

    const out = await D.runStep({ dispatch: Dispatch.createDispatch({ vps: vpsThat('done') }), change, measure }, jobOf('s1', { attempt: 1 }), { epoch: 2 });
    await measure.idle();
    const r = rows[0]!;
    check('a step on the VPS writes one row with CPU, memory and time', out.done && rows.length === 1 && r.cpuCores > 0 && r.cpuPeak >= r.cpuCores && r.memGb === 3 && r.seconds >= 0.07 && r.seconds < 5 && r.timeOnly === false && r.samples >= 2 && same(watched, ['b-s1']), [r, watched]);
    check('the row has the step\'s model, where it ran and the size of the machine', r.build === 'b' && r.step === 's1' && r.attempt === 1 && r.model === 'fable' && r.where === 'vps' && same(r.machine, { cores: 8, memGb: 32 }) && r.ended === 'done' && !!r.at, r);
    const after = looks;
    await wait(60);
    check('no sampler is left after the step ends', measure.sampling().length === 0 && looks === after, [measure.sampling(), looks, after]);

    const bad = await D.runStep({ dispatch: Dispatch.createDispatch({ vps: vpsThat('failed') }), change, measure }, jobOf('s2'), { epoch: 2 });
    const halted = await D.runStep({ dispatch: Dispatch.createDispatch({ vps: vpsThat('stopped') }), change, measure }, jobOf('s3'), { epoch: 2 });
    await measure.idle();
    check('a failed step still writes its row, and so does a stopped one', !bad.done && bad.report.status === 'failed' && halted.report.status === 'todo' && rows.length === 3 && rows[1]!.step === 's2' && rows[1]!.ended === 'failed' && rows[1]!.cpuCores > 0 && rows[1]!.memGb > 0 && rows[2]!.ended === 'stopped' && measure.sampling().length === 0, rows.slice(1));

    let thrown = '';
    try { await D.runStep({ dispatch: Dispatch.createDispatch({ vps: { run: async () => { await wait(30); throw new Error('the launcher fell over'); } } }), change, measure }, jobOf('s4'), { epoch: 2 }); } catch (e: any) { thrown = String(e?.message); }
    await measure.idle();
    check('a run that throws is measured as failed, its sampler is ended, and the error is the run\'s own', thrown === 'the launcher fell over' && rows.length === 4 && rows[3]!.step === 's4' && rows[3]!.ended === 'failed' && measure.sampling().length === 0, [thrown, rows[3]]);

    // on a pod: nothing is sampled here; the pod's runner reports no numbers today, so the row is time only
    const seat = { step: 'b-s5', pod: 'pod7', podName: 'axf-build-1', ready: true, started: false };
    const pods: any = { take: async () => ({ ok: true, data: seat }), seatOf: async () => seat, release: async () => ({ ok: true, data: { seated: true, pod: 'pod7' } }), tick: async () => ({ ready: [], dead: [], stopped: [] }), onDead: () => () => {} };
    const podStep = { id: 'b-s5', state: 'done', ended: true, why: '', exitCode: 0, branch: 'claude/b-s5', commit: 'abc1234567890def', pushed: true, left: 0, bootId: 'boot-1' };
    const runner: any = { start: async () => ({ ok: true, step: { ...podStep, state: 'running', ended: false, commit: '' } }), state: async () => ({ ok: true, step: podStep }), stop: async () => ({ ok: true, step: podStep }), forget: async () => ({ ok: true }) };
    const podMeasure = Measure.createMeasure({ sys, write: (u) => { rows.push(u); }, note: (l) => notes.push(l), machineOf: (p) => (p.pod === 'pod7' ? { cores: 16, memGb: 62 } : null) });
    const before = looks;
    const onPod = await D.runStep({ dispatch: Dispatch.createDispatch({ placement: () => 'runpod', vps: vpsThat('done'), pods, runner, sleep: () => wait(20) }), change, measure: podMeasure }, jobOf('s5'), { epoch: 2 });
    await podMeasure.idle();
    const pr = rows[4]!;
    check('a step on a pod writes one row: the pod, its size, the model, and the time only when its runner gives no numbers', onPod.done && rows.length === 5 && pr.where === 'pod' && pr.pod === 'pod7' && pr.timeOnly === true && pr.seconds > 0 && pr.cpuCores === 0 && pr.memGb === 0 && same(pr.machine, { cores: 16, memGb: 62 }) && pr.model === 'fable' && pr.ended === 'done' && looks === before && podMeasure.sampling().length === 0, pr);
    const told = Measure.createMeasure({ sys, write: (u) => { rows.push(u); } }).start(jobOf('s5'), { where: 'runpod', said: 'RunPod', pod: 'pod7', podName: 'axf-build-1' });
    told.end({ ...onPod, usage: { cpuCores: 3, cpuPeak: 7.5, memGb: 6, seconds: 300, machine: { cores: 16, memGb: 62 } } } as any);
    await wait(5);
    check('and the numbers the pod\'s runner reports when it does', rows.length === 6 && rows[5]!.timeOnly === false && rows[5]!.cpuCores === 3 && rows[5]!.cpuPeak === 7.5 && rows[5]!.memGb === 6 && rows[5]!.seconds === 300, rows[5]);

    // measuring goes wrong in every way: the step's result is what it is without measuring
    const plain = await D.runStep({ dispatch: Dispatch.createDispatch({ vps: vpsThat('done', 40) }), change }, jobOf('s1'), { epoch: 2 });
    const wrongs: Array<[string, D.RunIo['measure']]> = [
      ['it cannot start', { start: () => { throw new Error('measuring is broken'); } }],
      ['it cannot end', { start: () => ({ end: () => { throw new Error('measuring is broken'); } }) }],
      ['the machine cannot be read', Measure.createMeasure({ sys: { machine: () => { throw new Error('no size'); }, watch: () => async () => { throw new Error('no /proc'); } }, write: (u) => { rows.push(u); }, note: (l) => notes.push(l), sampleMs: 5, firstMs: 0 })],
      ['the row cannot be written', Measure.createMeasure({ sys, write: async () => { throw new Error('Postgres is away'); }, note: (l) => notes.push(l), sampleMs: 10, firstMs: 0 })],
    ];
    const kept = rows.length;
    for (const [what, m] of wrongs) {
      let err = '';
      let got: any = null;
      try { got = await D.runStep({ dispatch: Dispatch.createDispatch({ vps: vpsThat('done', 40) }), change, measure: m }, jobOf('s1'), { epoch: 2 }); } catch (e: any) { err = String(e?.message ?? e); }
      await wait(10);
      check(`a measuring error does not fail the step (${what}): it ends as it would have`, !err && same(got, plain), [err, got]);
    }
    check('what went wrong in measuring is noted, and the step that could not be sampled still has its time', notes.some((l) => /no longer sampled/.test(l)) && notes.some((l) => /size could not be read/.test(l)) && notes.some((l) => /not kept \(Postgres is away\)/.test(l)) && rows.length === kept + 1 && rows[kept]!.timeOnly === true && rows[kept]!.seconds > 0, [notes, rows.slice(kept)]);
    const idle = looks;
    await wait(60);
    check('after all of it nothing is sampling and nothing looks at the machine any more', wrongs.every(([, m]) => !('sampling' in m!) || (m as Measure.Measure).sampling().length === 0) && measure.sampling().length === 0 && looks === idle, [looks, idle]);
  }

  console.log(`build-studio driver: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); proc.exit(1); });
