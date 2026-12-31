/**
 * The byte-for-byte proof for the split of screen.ts (build p-08dd0abc): every page Build Studio's screen draws, on one
 * fixed set of data, saved before the split and compared after it.
 *
 *   cd apps/devconsole/plugins/build-studio
 *   npx -y tsx screen-pages.proof.ts write > screen-pages.golden.json      saves the pages
 *   npx -y tsx screen-pages.proof.ts compare < screen-pages.golden.json    draws them again, byte for byte
 *
 * The script itself never touches a file: like every file in a plugin folder it may not reach the file system (rule
 * 14, enforced by store.test.ts), so write prints the golden document on stdout and compare reads it from stdin; the
 * shell's redirect does the saving. The summary goes to stderr.
 *
 * It uses only what screen.ts exports (createScreen and its commands, `after`, `queueFull`; SECTIONS; ScreenDeps), never
 * the inside of screen.ts, so it runs the same before and after the split. Everything that could differ between two
 * runs is fixed here: the clock (Date.now and `new Date()`), the ids (every record carries its own), the order (lists
 * are written out in order). The data is built in this file and imports nothing a split step moves.
 *
 * The page engine is a stand-in with the real engine's three values the screen reads (page@1, kind page, narrow under
 * 720 wide): a file in a plugin folder may not import the framework's engines (the plugin contract), and the proof
 * only needs the same engine on both sides.
 *
 * Not a registered check: the build's last step runs compare after the split, then removes the golden file, because
 * later builds change the screen on purpose.
 */
import { createScreen, SECTIONS, type ScreenDeps } from './screen';
import * as A from './apps';
import * as M from './model';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;

/* ---------------------------------------------------------------- a fixed clock */

const NOW = Date.parse('2026-12-30T15:00:00.000Z');
const RealDate = Date;
class FixedDate extends RealDate {
  constructor(...a: any[]) { if (a.length === 0) super(NOW); else super(...(a as [any])); }
  static now() { return NOW; }
}
(globalThis as any).Date = FixedDate;
const ago = (min: number) => new RealDate(NOW - min * 60_000).toISOString();

/* ---------------------------------------------------------------- the data */

const step = (id: string, title: string, more: Record<string, any> = {}) => ({ id, title, text: '', files: [], createdAt: ago(3000), updatedAt: ago(2000), ...more });
const hist = (from: string, to: string, min: number, by = 'brett', why = '') => ({ from, to, at: ago(min), by, why });

function fullDoc(): Record<string, any> {
  const items: any[] = [
    { id: 'p-planned', title: 'Add a search box to the plans', notes: 'Search by title and notes.\nKeep it on one line on a phone.', status: 'planned', type: 'feature', app: 'devconsole', priority: 'P2', scopes: ['ui'],
      createdAt: ago(4000), updatedAt: ago(300), statusAt: ago(4000),
      steps: [step('s-p1', 'Draw the search box', { text: 'A search field at the end of the filter bar.', files: ['apps/devconsole/plugins/build-studio/screen.ts'] }), step('s-p2', 'Match title and notes', { model: 'fable', checks: ['typing narrows the list'] }), step('s-p3', 'Write the test', { status: 'done', done: true })] },
    { id: 'p-planned-2', title: 'Fix the crash in the queue', notes: '', status: 'planned', type: 'fix', app: '', createdAt: ago(3500), updatedAt: ago(3400), statusAt: ago(3500), steps: [] },
    { id: 'p-pending', title: 'A very long plan name that goes on and on to show how a long title is cut in a row, a menu and a dialog of the screen without breaking anything', notes: 'Long text.', status: 'pending', type: 'refactor', app: 'molly', priority: 'P1', model: 'opus',
      createdAt: ago(5000), updatedAt: ago(200), statusAt: ago(180), steps: [step('s-pp1', 'Split the file'), step('s-pp2', 'Move the tests')] },
    { id: 'p-queued', title: 'Queue limit dialog', status: 'queued', type: 'feature', app: 'devconsole', createdAt: ago(6000), updatedAt: ago(100), statusAt: ago(90), sentAt: ago(90), queueRank: 1,
      steps: [step('s-q1', 'Show the dialog', { files: ['a.ts'] })], history: [hist('planned', 'pending', 120), hist('pending', 'queued', 90)] },
    { id: 'p-queued-em', title: 'Emergency: main is red', status: 'queued', emergency: true, type: 'fix', app: 'devconsole', createdAt: ago(60), updatedAt: ago(30), statusAt: ago(30), sentAt: ago(30), queueRank: 0,
      steps: [step('s-e1', 'Find the red check', { files: ['a.ts'] })] },
    { id: 'p-splitting', title: 'Skins for every asset', status: 'splitting', type: 'feature', app: 'devconsole', createdAt: ago(900), updatedAt: ago(20), statusAt: ago(20), sentAt: ago(40), startedAt: ago(20),
      steps: [step('s-sp1', 'Map the types'), step('s-sp2', 'Fill the themes')], build: { pipeline: { note: 'Splitting into parallel groups.' } } },
    { id: 'p-building', title: 'Split Build Studio\'s screen', status: 'building', type: 'refactor', app: 'devconsole', model: 'fable', createdAt: ago(2000), updatedAt: ago(5), statusAt: ago(70), sentAt: ago(120), startedAt: ago(110),
      steps: [step('s-b1', 'Move the parts', { text: 'One file per piece.' }), step('s-b2', 'Split the tests'), step('s-b3', 'Record the pages')],
      buildSteps: [
        { ...step('b-1', 'Move the plans part', { text: 'Plans and By app.', files: ['screen/plans.ts'], checks: ['same page'] }), status: 'running', runAt: ago(95), covers: ['s-b1'], minutes: 30, model: 'opus', result: 'Moved plansSection.\nRunning the tests.' },
        { ...step('b-2', 'Move the dialogs part', { files: ['screen/dialogs.ts'] }), status: 'running', runAt: ago(12), covers: ['s-b1'], minutes: 20, overtime: false, kill: { reason: 'loop', by: 'pipeline', at: ago(2) }, stuck: { what: 'The same error three times.' } },
        { ...step('b-3', 'Split the tests', { files: ['screen.test.ts'] }), status: 'done', done: true, covers: ['s-b2'], minutes: 15, result: 'Done.' },
        { ...step('b-4', 'Record the pages', { files: ['screen-pages.golden.json'] }), status: 'todo', covers: ['s-b3'], minutes: 10, after: ['b-1'], waitWhy: 'waits for the plans part' },
      ],
      build: { pr: { number: 1301, state: 'open', url: 'https://github.com/example/pr/1301' }, ci: { state: 'running' }, fixPrs: [{ number: 1302, state: 'merged' }], pipeline: { note: 'Two steps running.' },
        split: { lines: ['read 3 steps', 'made 4 build steps', '2 groups'] }, design: { from: 3, slots: 4, at: ago(110), by: 'splitter' } },
      history: [hist('planned', 'pending', 200), hist('pending', 'queued', 120), hist('queued', 'splitting', 110, 'pipeline'), hist('splitting', 'building', 70, 'pipeline', 'split in 2 groups')] },
    { id: 'p-overtime', title: 'Long running build', status: 'building', type: 'feature', app: 'molly', createdAt: ago(800), updatedAt: ago(1), statusAt: ago(300), startedAt: ago(300),
      steps: [{ ...step('s-o1', 'The slow step', { text: 'It runs past the cap.' }), status: 'running', runAt: ago(250), overtime: true }, step('s-o2', 'After it')] },
    { id: 'p-stopping', title: 'A build being stopped', status: 'building', stop: { to: 'planned', by: 'brett', at: ago(3), why: 'wrong plan' }, createdAt: ago(700), updatedAt: ago(3), statusAt: ago(60), startedAt: ago(60), steps: [step('s-st1', 'Something')] },
    { id: 'p-testing', title: 'Theme swap check', status: 'testing', type: 'fix', app: 'devconsole', createdAt: ago(700), updatedAt: ago(8), statusAt: ago(8), startedAt: ago(50),
      steps: [{ ...step('s-t1', 'Fix the colours'), status: 'done', done: true }], build: { pr: { number: 1290, state: 'open' }, ci: { state: 'running' } } },
    { id: 'p-fixpr', title: 'Data store moves', status: 'fix-pr', type: 'data', createdAt: ago(1700), updatedAt: ago(15), statusAt: ago(15), startedAt: ago(140),
      steps: [{ ...step('s-f1', 'Move the table'), status: 'done', done: true }], build: { pr: { number: 1288, state: 'open' }, ci: { state: 'red' }, fixPrs: [{ number: 1289, state: 'open' }] } },
    { id: 'p-built', title: 'Words fit on a phone', status: 'built', type: 'fix', app: 'devconsole', createdAt: ago(1500), updatedAt: ago(25), statusAt: ago(25), startedAt: ago(200),
      steps: [{ ...step('s-w1', 'Shorten the labels'), status: 'done', done: true }], build: { pr: { number: 1280, state: 'open' }, ci: { state: 'green' } } },
    { id: 'p-landing', title: 'Open once', status: 'landing', type: 'feature', createdAt: ago(1400), updatedAt: ago(2), statusAt: ago(2), startedAt: ago(180), steps: [{ ...step('s-l1', 'Only one window'), status: 'done', done: true }], build: { pr: { number: 1277, state: 'open' } } },
    { id: 'p-landed-new', title: 'Touch drill', status: 'landed', type: 'feature', app: 'devconsole', createdAt: ago(3000), updatedAt: ago(1), statusAt: ago(1), startedAt: ago(240), finishedAt: ago(1),
      steps: [{ ...step('s-ln1', 'Drill'), status: 'done', done: true }], build: { pr: { number: 1270, state: 'merged' }, ci: { state: 'passed' } }, history: [hist('landing', 'landed', 1, 'pipeline')] },
    { id: 'p-landed-old', title: 'Skins library', status: 'landed', type: 'feature', app: 'molly', createdAt: ago(9000), updatedAt: ago(5000), statusAt: ago(5000), startedAt: ago(5600), finishedAt: ago(5000), pr: 1200, steps: [{ ...step('s-lo1', 'Library'), status: 'done', done: true }] },
    { id: 'p-failed', title: 'Pipeline fixer step', status: 'failed', type: 'fix', app: 'devconsole', createdAt: ago(4000), updatedAt: ago(400), statusAt: ago(400), startedAt: ago(600), finishedAt: ago(400),
      steps: [step('s-x1', 'Make the fixer'), step('s-x2', 'Test it')],
      buildSteps: [{ ...step('bx-1', 'Fixer part', { files: ['fix.ts'] }), status: 'failed', covers: ['s-x1'], minutes: 20, result: 'Error: the test hangs.' }, { ...step('bx-2', 'Its test'), status: 'skipped', covers: ['s-x2'] }],
      build: { design: { from: 2, slots: 4, at: ago(600), by: 'splitter' }, pipeline: { note: 'Gave up after two fix runs.' } }, history: [hist('building', 'failed', 400, 'pipeline', 'two fix runs failed')] },
    { id: 'p-test-queued', title: 'Real lane proof', status: 'queued', lane: 'test', type: 'feature', app: 'devconsole', createdAt: ago(300), updatedAt: ago(50), statusAt: ago(50), sentAt: ago(50), steps: [step('s-tq1', 'Prove it')] },
    { id: 'p-test-building', title: 'Test lane build', status: 'building', lane: 'test', testRun: 'p-test-building-r1', testRuns: 1, type: 'feature', app: 'devconsole', createdAt: ago(400), updatedAt: ago(4), statusAt: ago(40), startedAt: ago(40),
      steps: [{ ...step('s-tb1', 'Run in the test lane', { files: ['x.ts'] }), status: 'running', runAt: ago(30), model: 'fable' }] },
    { id: 'p-test-planned', title: 'Test plan not sent', status: 'planned', lane: 'test', createdAt: ago(100), updatedAt: ago(100), statusAt: ago(100), steps: [] },
  ];
  return {
    rev: 7, items,
    apps: [
      { id: 'devconsole', name: 'Dev Console', description: 'The new console.', createdAt: ago(10000), updatedAt: ago(10000) },
      { id: 'molly', name: 'Molly', description: 'The phone app.', createdAt: ago(9000), updatedAt: ago(9000) },
      { id: 'empty-app', name: 'An app with no plans', description: '', createdAt: ago(8000), updatedAt: ago(8000) },
    ],
    undo: [{ kind: 'plan', item: { id: 'p-gone', title: 'Removed plan' }, at: ago(10) }],
    control: { paused: false, cap: 3, stepSlots: 4, stepCap: 45, queueLimit: 10 },
    laneControl: { test: { paused: false } },
    pipeline: { id: 'pv1', label: 'Pipeline v1', state: 'working', note: 'Building two steps.', at: ago(1) },
    driver: { holder: 'new', epoch: 2, at: ago(1000), by: 'brett', why: 'switch over', sync: { at: ago(1001), by: 'svc:sync', plans: 12, building: 2, queued: 1, pipeline: { id: 'pv1', label: 'Pipeline v1', state: 'working' } },
      log: [{ to: 'new', at: ago(3000), by: 'brett', why: 'first switch' }, { to: 'old', at: ago(2000), by: 'brett', why: 'back for a fix' }, { to: 'new', at: ago(1000), by: 'brett', why: 'switch over' }] },
    fixes: [
      { id: 'fx-1', title: 'Playwright not found', fails: 'Error: browserType.launch: Executable does not exist\nwhen the shots run', fix: 'Use the working Playwright copy.', app: 'devconsole', addedAt: ago(5000), addedBy: 'amber', updatedAt: ago(100), updatedBy: 'brett' },
      { id: 'fx-2', title: 'Disk full', fails: 'ENOSPC', fix: 'docker builder prune', app: '', addedAt: ago(4000), addedBy: 'amber', updatedAt: ago(4000), updatedBy: '' },
      { id: 'fx-3', title: 'Old app id', fails: 'unknown app', fix: 'Rename it.', app: 'gone-app', addedAt: ago(3000), addedBy: 'amber', updatedAt: ago(3000), updatedBy: 'amber' },
    ],
    fixesUndo: { id: 'fx-0', title: 'Removed fix', fails: 'x', fix: 'y', addedAt: ago(9000) },
  };
}

/** Archived rows (the store's): plans, steps and build records, more than one page of them. */
function archiveRows(many: boolean): any[] {
  const rows: any[] = [
    { id: 'ar-plan', kind: 'plan', title: 'An archived plan', status: 'planned', sourceSet: 'build-studio', archivedAt: ago(700), archivedBy: 'brett', reason: 'not now',
      item: { id: 'p-old', title: 'An archived plan', type: 'feature', app: 'devconsole', notes: 'Its notes.', steps: [{ id: 'so-1', title: 'First', text: 'Do the first thing.\nThen more.', status: 'done' }, { id: 'so-2', title: 'Second', status: 'todo' }] } },
    { id: 'ar-step', kind: 'step', title: 'An archived step', sourceSet: 'build-studio', archivedAt: ago(600), archivedBy: 'amber', reason: '', plan: { id: 'p-planned', title: 'Add a search box to the plans' }, item: { id: 's-old', title: 'An archived step', text: 'Step text.' } },
    { id: 'ar-record', kind: 'build-record', title: 'An old build record', status: 'landed', sourceSet: 'old-console', archivedAt: ago(500), archivedBy: 'svc:import', reason: 'imported', item: { id: 'r-old', title: 'An old build record' } },
  ];
  if (many) for (let i = 0; i < 103; i++) rows.push({ id: `ar-n${String(i).padStart(3, '0')}`, kind: 'plan', title: `Archived plan ${i}`, status: 'planned', sourceSet: 'build-studio', archivedAt: ago(800 + i), archivedBy: 'brett', reason: '', item: { id: `p-n${i}`, title: `Archived plan ${i}` } });
  return rows;
}

const TEST_RUNS: any[] = [
  { id: 'p-test-building-r1', build: 'p-test-building', title: 'Test lane build', lane: 'test', state: 'running', startedBy: 'brett', startedAt: ago(40), finishedAt: '', steps: 1,
    events: [{ at: ago(40), by: 'brett', kind: 'sent', text: 'Sent to the test lane' }, { at: ago(35), by: 'pipeline', kind: 'status', status: 'building' }, { at: ago(30), kind: 'step' }] },
  { id: 'p-old-test-r2', build: 'p-old-test', title: 'An older test run', lane: 'test', state: 'built', startedBy: '', startedAt: ago(2000), finishedAt: ago(1900), steps: 3, events: [] },
  { id: 'p-old-test-r1', build: 'p-old-test', title: 'The first test run', lane: 'test', state: 'failed', startedBy: 'amber', startedAt: ago(3000), finishedAt: ago(2950), steps: 3, events: [{ at: ago(2950), kind: 'failed', note: 'CI red' }] },
  { id: 'p-odd-r1', build: 'p-odd', title: 'A run in an odd state', lane: 'test', state: 'paused', startedAt: ago(4000), finishedAt: '', steps: 0, events: [] },
];
const KNOB_LOG: any[] = [
  { key: 'buildsAtOnce', from: 2, to: 3, by: 'brett', at: ago(900), why: 'more room' },
  { key: 'stepSlots', from: 3, to: 4, by: 'brett', at: ago(800), why: '' },
  { key: 'unknownKnob', from: 1, to: 2, by: '', at: ago(700), why: 'an old key' },
];

/** The store, in memory: what the screen reads from it (the test log, the archive, the knob log). */
function fakeStore(o: { archive: any[]; runs: any[]; knobs: any[] }): any {
  const fold = (v: unknown) => String(v ?? '').toLowerCase();
  return {
    async testLogList(q: any = {}) { const rows = o.runs.slice(0, q.limit ?? 100); return { rows: rows.map(({ events: _e, ...r }) => r), total: o.runs.length }; },
    async testLogGet(id: string) { return o.runs.find((r) => r.id === id) ?? null; },
    async archiveList(q: any = {}) {
      const all = o.archive;
      const hit = all.filter((r) => (!q.q || fold(`${r.title} ${r.reason}`).includes(fold(q.q))) && (!q.kind || r.kind === q.kind) && (!q.source || r.sourceSet === q.source));
      const count = (k: string) => all.reduce((m: any, r: any) => { m[r[k]] = (m[r[k]] ?? 0) + 1; return m; }, {});
      const limit = q.limit ?? 100;
      return { rows: hit.slice(q.offset ?? 0, (q.offset ?? 0) + limit).map(({ item: _i, ...r }) => r), total: hit.length, offset: q.offset ?? 0, limit, counts: { sourceSet: count('sourceSet'), kind: count('kind') } };
    },
    async archiveGet(id: string) { return o.archive.find((r) => r.id === id) ?? null; },
    async knobLog() { return o.knobs; },
  };
}

/* ---------------------------------------------------------------- the cases */

const PAGE_ENGINE = Object.freeze({ PAGE_CONTRACT: 'page@1', PAGE_KIND: 'page', pageNarrow: (w: unknown) => typeof w === 'number' && Number.isFinite(w) && w > 0 && w < 720 });
const WIDE = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 700 };

interface Case { name: string; data?: () => Record<string, any>; size?: Record<string, number>; archive?: 'none' | 'some' | 'many'; runs?: boolean; setup?: (t: Tools) => Promise<void> }
interface Tools { run(id: string, args?: Record<string, unknown>): Promise<any>; after(id: string, args: Record<string, unknown>, result: Record<string, unknown>): void; queueFull(id: string, emergency: boolean): void; doc(): any }

const lockedDoc = () => { const d = fullDoc(); d.driver = { holder: 'old', epoch: 1, at: ago(5000), by: 'brett', why: '', sync: null, log: [] }; return d; };
const pausedDoc = () => { const d = fullDoc(); d.control = { ...d.control, paused: true, why: 'main is red', by: 'brett', at: ago(15) }; d.laneControl = { test: { paused: true, why: 'testing the fixer' } }; d.pipeline = { id: 'pv1', label: 'Pipeline v1', state: 'stuck', note: 'No answer.', at: ago(90) }; return d; };
const emptyDoc = () => ({ rev: 1, items: [], apps: [], appsSeeded: ['devconsole', 'molly', 'voicevault', 'axhub', 'amberx', 'expenses', 'walkthrough-studio', 'phone-connect'], driver: { holder: 'new', epoch: 1, at: ago(10), by: 'brett', why: '' }, pipeline: { id: 'none', state: 'off' } });
const lonePlanDoc = () => ({ ...emptyDoc(), items: [{ id: 'p-lone', title: 'The only plan', status: 'planned', createdAt: ago(10), updatedAt: ago(10), statusAt: ago(10), steps: [step('s-lone', 'Its only step')] }] });

const openPlan = (t: Tools, id: string, where: string) => t.after('plan', { id, in: where }, { plan: t.doc().items.find((x: any) => x.id === id) });

function cases(): Case[] {
  const out: Case[] = [];
  // every section, wide and on a phone, full; then empty; then while the old Build Studio drives; then paused
  for (const sec of SECTIONS) {
    for (const [sz, size] of [['wide', WIDE], ['phone', PHONE]] as const) {
      out.push({ name: `section ${sec.id}, full, ${sz}`, size, setup: async (t) => { await t.run('go', { to: sec.id }); } });
    }
    out.push({ name: `section ${sec.id}, empty, wide`, data: emptyDoc, archive: 'none', runs: false, setup: async (t) => { await t.run('go', { to: sec.id }); } });
  }
  for (const id of ['plans', 'builds', 'apps', 'archive', 'driver', 'pipeline']) out.push({ name: `section ${id}, old Build Studio drives, wide`, data: lockedDoc, setup: async (t) => { await t.run('go', { to: id }); } });
  for (const id of ['plans', 'builds', 'queue', 'test-lane', 'pipeline']) out.push({ name: `section ${id}, pipeline paused, wide`, data: pausedDoc, setup: async (t) => { await t.run('go', { to: id }); } });

  // plans: open, with every step open, new plan form, filters, sort, search, columns
  out.push({ name: 'plans, a planned plan open with its steps', setup: async (t) => { openPlan(t, 'p-planned', 'plans'); } });
  out.push({ name: 'plans, a planned plan open, every step open', setup: async (t) => { openPlan(t, 'p-planned', 'plans'); await t.run('steps.expand', { id: 'p-planned' }); } });
  out.push({ name: 'plans, a planned plan open, every step open, phone', size: PHONE, setup: async (t) => { openPlan(t, 'p-planned', 'plans'); await t.run('steps.expand', { id: 'p-planned' }); } });
  out.push({ name: 'plans, a plan with no steps open', setup: async (t) => { openPlan(t, 'p-planned-2', 'plans'); } });
  out.push({ name: 'plans, a failed plan open with the build steps of its last run', setup: async (t) => { await t.run('filter', { list: 'plans', key: 'status', value: 'done' }); openPlan(t, 'p-failed', 'plans'); await t.run('steps.expand', { id: 'p-failed' }); } });
  out.push({ name: 'plans, a plan open, old Build Studio drives', data: lockedDoc, setup: async (t) => { openPlan(t, 'p-planned', 'plans'); await t.run('steps.expand', { id: 'p-planned' }); } });
  out.push({ name: 'plans, the new plan form for a feature of an app', setup: async (t) => { await t.run('go', { to: 'plans', new: true, type: 'feature', app: 'molly' }); } });
  out.push({ name: 'plans, every status filter on', setup: async (t) => { for (const v of ['queued', 'pipeline', 'done']) await t.run('filter', { list: 'plans', key: 'status', value: v }); } });
  out.push({ name: 'plans, every status, phone', size: PHONE, setup: async (t) => { for (const v of ['queued', 'pipeline', 'done']) await t.run('filter', { list: 'plans', key: 'status', value: v }); } });
  out.push({ name: 'plans, filtered by type and app', setup: async (t) => { await t.run('filter', { list: 'plans', key: 'type', value: 'feature' }); await t.run('filter', { list: 'plans', key: 'app', value: 'devconsole' }); } });
  out.push({ name: 'plans, nothing matches', setup: async (t) => { await t.run('search', { list: 'plans', q: 'no plan has these words' }); } });
  out.push({ name: 'plans, sorted by title, last to first', setup: async (t) => { await t.run('sort', { by: 'title', dir: 'desc' }); } });
  out.push({ name: 'plans, sorted by status', setup: async (t) => { await t.run('sort', { by: 'status' }); } });
  out.push({ name: 'plans, columns hidden', setup: async (t) => { await t.run('column.hide', { list: 'plans', col: 'model' }); await t.run('column.hide', { list: 'builds', col: 'pr' }); } });

  // builds and the test lane: open, with the build steps open
  out.push({ name: 'builds, every status', setup: async (t) => { await t.run('go', { to: 'builds' }); await t.run('filter', { list: 'builds', key: 'status', value: 'done' }); } });
  out.push({ name: 'builds, a building build open, every step open', setup: async (t) => { openPlan(t, 'p-building', 'builds'); await t.run('steps.expand', { id: 'p-building' }); } });
  out.push({ name: 'builds, a building build open, every step open, phone', size: PHONE, setup: async (t) => { openPlan(t, 'p-building', 'builds'); await t.run('steps.expand', { id: 'p-building' }); } });
  out.push({ name: 'builds, a build running long open, its step open', setup: async (t) => { openPlan(t, 'p-overtime', 'builds'); await t.run('step.show', { id: 'p-overtime', step: 's-o1' }); } });
  out.push({ name: 'builds, a plan step of a designed build open', setup: async (t) => { openPlan(t, 'p-building', 'builds'); await t.run('step.show', { id: 'p-building', step: 's-b1' }); } });
  for (const id of ['p-testing', 'p-fixpr', 'p-built', 'p-landing', 'p-landed-new', 'p-landed-old', 'p-stopping', 'p-queued-em']) {
    out.push({ name: `builds, ${id} open`, setup: async (t) => { await t.run('filter', { list: 'builds', key: 'status', value: 'done' }); openPlan(t, id, 'builds'); } });
  }
  out.push({ name: 'builds, columns hidden', setup: async (t) => { await t.run('go', { to: 'builds' }); for (const c of ['steps', 'time', 'pr', 'when']) await t.run('column.hide', { list: 'builds', col: c }); } });
  out.push({ name: 'builds, nothing matches the filters', data: () => ({ ...emptyDoc(), items: [fullDoc().items.find((x: any) => x.id === 'p-landed-old')] }), setup: async (t) => { await t.run('go', { to: 'builds' }); } });
  out.push({ name: 'test lane, a test build open, every step open', setup: async (t) => { openPlan(t, 'p-test-building', 'test-lane'); await t.run('steps.expand', { id: 'p-test-building' }); } });
  out.push({ name: 'queue, a queued build open in the builds', setup: async (t) => { openPlan(t, 'p-queued', 'queue'); } });

  // by app, the app list, testing, the archive
  out.push({ name: 'by app, every app open', setup: async (t) => { await t.run('go', { to: 'by-app' }); for (const id of ['devconsole', 'molly', 'empty-app', 'none']) await t.run('app.show', { id }); } });
  out.push({ name: 'by app, every app open, phone', size: PHONE, setup: async (t) => { await t.run('go', { to: 'by-app' }); for (const id of ['devconsole', 'molly', 'none']) await t.run('app.show', { id }); } });
  out.push({ name: 'app list, an app open', setup: async (t) => { await t.run('app.open', { id: 'molly' }); } });
  out.push({ name: 'app list, an app open, old Build Studio drives', data: lockedDoc, setup: async (t) => { await t.run('app.open', { id: 'devconsole' }); } });
  out.push({ name: 'test runs, a run open', setup: async (t) => { await t.run('go', { to: 'test-runs' }); t.after('test-log.run', { id: 'p-test-building-r1' }, { run: { id: 'p-test-building-r1' } }); } });
  out.push({ name: 'test runs, a run with no events open, phone', size: PHONE, setup: async (t) => { await t.run('go', { to: 'test-runs' }); t.after('test-log.run', { id: 'p-old-test-r2' }, { run: { id: 'p-old-test-r2' } }); } });
  out.push({ name: 'fix library, a fix open', setup: async (t) => { await t.run('go', { to: 'fixes' }); t.after('fix.show', { id: 'fx-3' }, { fix: { id: 'fx-3' } }); } });
  out.push({ name: 'fix library, a search', setup: async (t) => { await t.run('search', { list: 'fixes', q: 'disk' }); } });
  out.push({ name: 'fix library, a search that finds nothing', setup: async (t) => { await t.run('search', { list: 'fixes', q: 'nothing like it' }); } });
  out.push({ name: 'archive, a plan open', setup: async (t) => { await t.run('go', { to: 'archive' }); t.after('archive.show', { id: 'ar-plan' }, { row: { id: 'ar-plan' } }); } });
  out.push({ name: 'archive, a step open, phone', size: PHONE, setup: async (t) => { await t.run('go', { to: 'archive' }); t.after('archive.show', { id: 'ar-step' }, { row: { id: 'ar-step' } }); } });
  out.push({ name: 'archive, more than one page', archive: 'many', setup: async (t) => { await t.run('go', { to: 'archive' }); } });
  out.push({ name: 'archive, more than one page, show more', archive: 'many', setup: async (t) => { await t.run('archive.more', {}); } });
  out.push({ name: 'archive, filtered by kind and source', setup: async (t) => { await t.run('go', { to: 'archive' }); await t.run('filter', { list: 'archive', key: 'kind', value: 'plan' }); await t.run('filter', { list: 'archive', key: 'source', value: 'build-studio' }); } });
  out.push({ name: 'archive, a search that finds nothing', setup: async (t) => { await t.run('search', { list: 'archive', q: 'nothing like it' }); } });

  // every dialog
  out.push({ name: 'dialog slots, slot 1 tapped', setup: async (t) => { await t.run('go', { to: 'builds' }); await t.run('slots', { slot: 1 }); } });
  out.push({ name: 'dialog slots, slot 1 tapped, phone', size: PHONE, setup: async (t) => { await t.run('go', { to: 'builds' }); await t.run('slots', { slot: 1 }); } });
  out.push({ name: 'dialog slots, every slot open', setup: async (t) => { await t.run('slots', {}); for (const n of [1, 2, 3, 4]) await t.run('slot.show', { slot: n }); } });
  out.push({ name: 'dialog slots, nothing running', data: emptyDoc, archive: 'none', runs: false, setup: async (t) => { await t.run('slots', { slot: 2 }); } });
  out.push({ name: 'dialog models, a planned plan', setup: async (t) => { t.after('models', { id: 'p-planned' }, { models: { id: 'p-planned' } }); } });
  out.push({ name: 'dialog models, a building build', setup: async (t) => { await t.run('go', { to: 'builds' }); t.after('models', { id: 'p-building' }, { models: { id: 'p-building' } }); } });
  out.push({ name: 'dialog models, a plan with no steps, old Build Studio drives', data: lockedDoc, setup: async (t) => { t.after('models', { id: 'p-planned-2' }, { models: { id: 'p-planned-2' } }); } });
  out.push({ name: 'dialog queue-full', setup: async (t) => { t.queueFull('p-pending', false); } });
  out.push({ name: 'dialog queue-full, emergency', setup: async (t) => { t.queueFull('p-pending', true); } });
  out.push({ name: 'dialog step-new, above a step', setup: async (t) => { openPlan(t, 'p-planned', 'plans'); await t.run('dialog', { dialog: 'step-new', id: 'p-planned', step: 's-p2', where: 'before' }); } });
  out.push({ name: 'dialog step-new, below a step', setup: async (t) => { openPlan(t, 'p-planned', 'plans'); await t.run('dialog', { dialog: 'step-new', id: 'p-planned', step: 's-p1', where: 'after' }); } });
  out.push({ name: 'dialog step-new, no step named', setup: async (t) => { await t.run('dialog', { dialog: 'step-new', id: 'p-planned-2' }); } });
  out.push({ name: 'dialog step-move', setup: async (t) => { openPlan(t, 'p-planned', 'plans'); await t.run('dialog', { dialog: 'step-move', id: 'p-planned', step: 's-p1' }); } });
  out.push({ name: 'dialog step-move, no other plan', data: lonePlanDoc, archive: 'none', runs: false, setup: async (t) => { await t.run('dialog', { dialog: 'step-move', id: 'p-lone', step: 's-lone' }); } });
  out.push({ name: 'dialog columns', setup: async (t) => { await t.run('column.hide', { list: 'plans', col: 'steps' }); await t.run('dialog', { dialog: 'columns' }); } });
  out.push({ name: 'dialog pause', setup: async (t) => { await t.run('go', { to: 'builds' }); await t.run('dialog', { dialog: 'pause' }); } });
  out.push({ name: 'dialog pause, phone', size: PHONE, setup: async (t) => { await t.run('dialog', { dialog: 'pause' }); } });
  return out;
}

/* ---------------------------------------------------------------- drawing */

async function draw(c: Case): Promise<string> {
  let doc: any = null;
  const raw = (c.data ?? fullDoc)();
  const normal = (r: any) => A.normalizeApps(M.normalize(JSON.parse(JSON.stringify(r))));
  doc = normal(raw);
  const store = fakeStore({ archive: c.archive === 'none' ? [] : archiveRows(c.archive === 'many'), runs: c.runs === false ? [] : TEST_RUNS, knobs: c.runs === false ? [] : KNOB_LOG });
  const deps: ScreenDeps = {
    read: async () => normal(doc),
    change: async (_ctx, fn) => { const d = normal(doc); const out = fn(d); doc = d; return out; },
    store: () => store,
    driverSaid: (d) => `The driver is ${String(d.driver?.holder ?? 'old')}, epoch ${String(d.driver?.epoch ?? 0)}.`,
  };
  const scr = createScreen(deps);
  const ctx: any = { id: 'build-studio', engines: { get: (n: string) => { if (n !== 'page') throw new Error(`no engine ${n}`); return PAGE_ENGINE; } } };
  const t: Tools = {
    run: (id, args = {}) => { const fn = scr.commands[id]; if (!fn) throw new Error(`no screen command ${id}`); return Promise.resolve(fn(args, ctx)); },
    after: (id, args, result) => scr.after(ctx, id, args, result as any),
    queueFull: (id, emergency) => scr.queueFull(ctx, id, emergency),
    doc: () => normal(doc),
  };
  if (c.setup) await c.setup(t);
  const page = await scr.commands.screen!(c.size ?? WIDE, ctx);
  return JSON.stringify(page);
}

/* ---------------------------------------------------------------- write and compare */

async function main() {
  const crypto: any = await import('node:crypto');
  const mode = String(proc.argv[2] ?? '');
  const usage = 'usage: screen-pages.proof.ts write > screen-pages.golden.json | compare < screen-pages.golden.json';
  if (mode !== 'write' && mode !== 'compare') { console.error(usage); proc.exit(2); }
  if (mode === 'compare' && proc.stdin.isTTY) { console.error(`compare reads the golden file from stdin\n${usage}`); proc.exit(2); }

  const list = cases();
  const names = new Set<string>();
  for (const c of list) { if (names.has(c.name)) throw new Error(`two cases are called "${c.name}"`); names.add(c.name); }
  const pages: Array<{ name: string; bytes: number; sha256: string; text: string }> = [];
  for (const c of list) {
    const text = await draw(c);
    const buf = Buffer.from(text, 'utf8');
    pages.push({ name: c.name, bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), text });
  }
  const total = pages.reduce((n, p) => n + p.bytes, 0);

  if (mode === 'write') {
    const body = `${JSON.stringify({ about: 'Build Studio screen pages before the split of screen.ts (build p-08dd0abc); compared by screen-pages.proof.ts compare, then removed.', pages: pages.length, bytes: total, items: pages }, null, 1)}\n`;
    await new Promise<void>((done, fail) => proc.stdout.write(body, (e: unknown) => (e ? fail(e) : done())));
    console.error(`wrote ${pages.length} pages, ${total} bytes, on stdout`);
    return;
  }

  let input = '';
  proc.stdin.setEncoding('utf8');
  for await (const chunk of proc.stdin) input += chunk;
  let saved: any;
  try { saved = JSON.parse(input); } catch { console.error(`stdin is not the golden file (not JSON)\n${usage}`); proc.exit(1); }
  const before = new Map<string, any>((saved.items ?? []).map((p: any) => [p.name, p]));
  let same = 0;
  let bad = 0;
  for (const p of pages) {
    const was = before.get(p.name);
    if (!was) { bad++; console.log(`missing  ${p.name}: drawn now, not in the golden file`); continue; }
    before.delete(p.name);
    if (was.text === p.text && was.sha256 === p.sha256) { same++; console.log(`same     ${p.name} (${p.bytes} bytes)`); continue; }
    bad++;
    let i = 0;
    while (i < was.text.length && i < p.text.length && was.text[i] === p.text[i]) i++;
    const at = (s: string) => JSON.stringify(s.slice(Math.max(0, i - 60), i + 60));
    console.log(`DIFFERENT ${p.name}: ${was.bytes} bytes before, ${p.bytes} now; first difference at character ${i}\n  before: ${at(was.text)}\n  now:    ${at(p.text)}`);
  }
  for (const name of before.keys()) { bad++; console.log(`missing  ${name}: in the golden file, not drawn now`); }
  console.log(`\n${pages.length} pages compared, ${same} the same, ${bad} different or missing; ${total} bytes now, ${saved.bytes} bytes saved.`);
  if (bad) proc.exit(1);
}

main().catch((e) => { console.error(e?.stack ?? e); proc.exit(1); });
