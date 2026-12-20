// @ts-nocheck: a Node test, not part of the console's build
/**
 * Build Studio slot badges and status animations self-test (Node, strip-types; run by test.py → run_slot_badges):
 * what each slot badge says (free, or what is going on in it, not just a timer), every status animating through the
 * provider of `axf.status-animations@1` on badges, slots-dialog rows and grid rows, menus taking contributions, and with
 * no provider (the plugin uninstalled or off) plain badges and no animation menu items.
 *
 *   node --experimental-strip-types apps/console-web/plugins/build-studio/test.mts
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANIM_SERVICE, MENUS_SERVICE, animAttrs, animProvider, buildKey, contributeMenu, contributedItems, paintGridRows, provideMenus, stepKey } from './web/anim.ts';
import { slotView, slotViews } from './web/slotinfo.ts';
import { STATUS_ORDER, defaultOrder, dropPlace, hiddenDiffers, nextHidden, queuePlaces, queuedAt, raisedLimit, shortStamp, statusRank, timesLine } from './web/orchorder.ts';
import { QUICK, QUICK_DEFAULT, QUICK_GROUPS, allQuick, bindQuickSource, nextPicked, pickedQuick, quickById, quickEntry, registryQuick, screenLinks, settingsSubmenu, type QuickView } from './web/settingsmenu.ts';
import { AUTO, BIT_TONES, STEP_TONE, draftCount, draftModel, findStep, modelLocked, modelMenu, modelText, openKey, openSteps, overTime, rowClick, runMarks, setAll, setOpen, slotOf, stagePick, stepBits, stepStatus } from './web/steprows.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
let ok = 0;
const check = (cond: unknown, msg: string) => { if (!cond) { console.error(`FAIL: ${msg}`); process.exit(1); } ok++; console.log(`  ✓ ${msg}`); };
const contract = JSON.parse(readFileSync(join(HERE, 'contract.json'), 'utf8')) as { statuses: { id: string }[]; stepStatuses: string[] };
const ALL = [...contract.statuses.map((s) => buildKey(s.id)), ...contract.stepStatuses.map((s) => stepKey(s))];
const g = globalThis as { __axfWebServices?: Record<string, unknown> };
console.log('build-studio self-test (slot badges, status animations, menu contributions)');

/* ---------------------------------------------------------------- what each slot says */
const now = Date.parse('2026-12-18T12:10:00Z');
const item = {
  id: 'b1', title: 'Add the thing', status: 'building', stepsDone: 2, startedAt: '2026-12-18T11:00:00Z', build: { pipeline: { note: 'step 3 is writing the server routes' } },
  steps: [{ id: 's1', status: 'done', files: [] }, { id: 's2', status: 'done', files: [] }, { id: 's3', status: 'running', title: 'Server', model: 'opus', result: '', files: ['server/a.py'] }, { id: 's4', status: 'todo', files: [] }],
};
const slots = [
  { slot: 1, id: 'b1', title: 'Add the thing', lane: 'live', step: 's3', stepTitle: 'Server', n: 3, since: '2026-12-18T12:05:30Z', model: 'opus', result: '' },
  { slot: 2, empty: true },
];
const views = slotViews(slots, (id) => (id === 'b1' ? item : null), now);
check(views.length === 2 && views[1].free && views[1].ticker === 'free' && views[1].status === null, 'a free slot reads "free" and has no status (plain badge)');
const v = views[0];
check(v.ticker.includes('Add the thing') && v.ticker.includes('step 3 of 4: Server') && v.ticker.includes('step 3 is writing the server routes') && v.ticker.includes('running 4m 30s'),
  `a busy slot scrolls what it is doing, not just a timer: "${v.ticker}"`);
check(v.status === 'step:running' && v.buildStatus === 'build:building' && v.pct === 50 && v.done === 2 && v.total === 4 && v.files[0] === 'server/a.py',
  'a busy slot knows its step status, build status, progress and files (the dialog row shows them)');
check(slotView({ ...slots[0], result: 'tests green, opening the PR' }, item, now).doing === 'tests green, opening the PR', "the step's own latest result wins over the pipeline note");
check(slotView({ ...slots[0], lane: 'test' }, item, now).ticker.includes('test lane'), 'a test-lane slot says so');
check(v.label === 's3/4 · Add the thing' && v.ticker.startsWith(v.label), `a busy badge leads with its step, then its build: "${v.label}"`);
{ // several builds at once: every slot says its own build and step, the free ones say free, nothing borrowed from slot 1
  const long = "James's hub access: Brett keeps full access (no lockout, no encryption), basic login protection and nightly backups";
  const other = { ...item, id: 'b2', title: 'Slot ticker shows every running build', stepsDone: 0, steps: [{ id: 't1', status: 'running', title: 'Trace it', files: [] }, { id: 't2', status: 'todo', files: [] }] };
  const big = { ...item, id: 'b3', title: long, stepsDone: 5, steps: Array.from({ length: 8 }, (_, i) => ({ id: `j${i + 1}`, status: i === 5 || i === 6 ? 'running' : i < 5 ? 'done' : 'todo', title: `J${i + 1}`, files: [] })) };
  const many = [
    { slot: 1, id: 'b3', title: long, lane: 'live', step: 'j6', stepTitle: 'J6', n: 6, since: '2026-12-18T12:00:00Z', model: 'opus', result: '' },
    { slot: 2, id: 'b3', title: long, lane: 'live', step: 'j7', stepTitle: 'J7', n: 7, since: '2026-12-18T12:01:00Z', model: 'opus', result: '' },
    { slot: 3, id: 'b2', title: other.title, lane: 'live', step: 't1', stepTitle: 'Trace it', n: 1, since: '2026-12-18T12:02:00Z', model: 'opus', result: '' },
    { slot: 4, empty: true }, { slot: 5, empty: true },
  ];
  const all = { b2: other, b3: big } as Record<string, typeof item>;
  const vs = slotViews(many, (id) => all[id] ?? null, now);
  check(vs.length === 5 && vs.filter((x) => !x.free).length === 3 && vs.slice(3).every((x) => x.free && x.label === 'free' && x.id === ''),
    'every running step has its own slot and the rest read free');
  check(vs[0].label.startsWith('s6/8 · ') && vs[1].label.startsWith('s7/8 · ') && vs[2].label === 's1/2 · Slot ticker shows every…' && new Set(vs.slice(0, 3).map((x) => x.label)).size === 3,
    `each busy slot leads with its own step and build: ${vs.slice(0, 3).map((x) => `"${x.label}"`).join(', ')}`);
  check(vs[0].short.length <= 32 && vs[0].short.endsWith('…') && vs[0].aria.includes(long) && vs[2].id === 'b2' && vs[2].total === 2 && vs[0].total === 8,
    'a long build title is cut on the badge but read out whole, and each slot counts its own build\'s steps');
}
{ // a slot freeing up and refilling with another build: each read of the pipeline gives fresh views, nothing kept from before
  const mk = (id: string, title: string, n: number) => ({ ...item, id, title, stepsDone: 0, steps: Array.from({ length: n }, (_, i) => ({ id: `${id}s${i + 1}`, status: 'running', title: `${title} ${i + 1}`, files: [] })) });
  const builds = { pa: mk('pa', 'Build A', 3), pb: mk('pb', 'Build B', 2), pc: mk('pc', 'Build C', 4) } as Record<string, typeof item>;
  const run = (slot: number, id: string, n: number) => ({ slot, id, title: builds[id].title, lane: 'live', step: `${id}s${n}`, stepTitle: `${builds[id].title} ${n}`, n, since: '2026-12-18T12:00:00Z', model: 'opus', result: '' });
  const look = (rows: Array<Record<string, unknown>>) => slotViews(rows as never, (id) => builds[id] ?? null, now).map((x) => (x.free ? 'free' : `${x.id}:${x.step}:${x.label}`));
  const t0 = look([run(1, 'pa', 1), run(2, 'pb', 1), run(3, 'pa', 2), { slot: 4, empty: true }]);
  check(t0.join('|') === 'pa:pas1:s1/3 · Build A|pb:pbs1:s1/2 · Build B|pa:pas2:s2/3 · Build A|free', `two builds at once: each slot its own build and step: ${t0.join(', ')}`);
  const t1 = look([run(1, 'pa', 1), run(2, 'pa', 2), { slot: 3, empty: true }, { slot: 4, empty: true }]);
  check(t1.join('|') === 'pa:pas1:s1/3 · Build A|pa:pas2:s2/3 · Build A|free|free', `B's step finishes: its slot reads free, nothing of B is left: ${t1.join(', ')}`);
  const t2 = look([run(1, 'pa', 1), run(2, 'pa', 2), run(3, 'pc', 4), { slot: 4, empty: true }]);
  const v3 = slotViews([run(3, 'pc', 4)] as never, (id) => builds[id] ?? null, now)[0];
  check(t2[2] === 'pc:pcs4:s4/4 · Build C' && v3.total === 4 && v3.aria.includes('Build C') && !v3.aria.includes('Build A') && t2[3] === 'free',
    `the freed slot refills with another build: it says that build, its step and its own step count: ${t2[2]}`);
}
{ // the badges re-read the pipeline: the reload notices control changes (who sits in which slot), the badges and dialog stay live
  const fs = await import('node:fs');
  const api = fs.readFileSync(new URL('./web/api.ts', import.meta.url), 'utf8');
  const sl = fs.readFileSync(new URL('./web/slots.tsx', import.meta.url), 'utf8');
  const orch = fs.readFileSync(new URL('./web/orchestrator.tsx', import.meta.url), 'utf8');
  check(/JSON\.stringify\(\[r\.rev, r\.items, r\.pipeline, r\.control,/.test(api), 'a reload that only moves the step slots still re-renders (control is in what it compares)');
  check(sl.includes('setInterval(read, ms)') && /SlotsDialog[\s\S]*useSlotsLive\(\)/.test(sl) && /function StepSlots[\s\S]*useSlotsLive\(\)/.test(orch)
    && orch.includes('<SlotBadge key={sl.slot} sl={sl}'),
    'the badge row and the slots dialog re-read the pipeline while on screen; each badge is keyed by its slot and drawn from that slot\'s row');
}

/* ---------------------------------------------------------------- no provider: plain badges, no animation menu items */
delete g.__axfWebServices?.[ANIM_SERVICE];
check(animProvider() === null, 'no provider while the status-animations plugin is uninstalled or off');
check(ALL.every((s) => Object.keys(animAttrs(s, 'badge')).length === 0 && Object.keys(animAttrs(s, 'grid')).length === 0), 'no provider: every badge and row is plain (no attributes)');
check(contributedItems({ kind: 'status', status: 'build:building' }).length === 0 && contributedItems({ kind: 'page', page: 'orchestrator' }).length === 0,
  'no provider: no animation menu items anywhere (nothing stale left behind)');

/* ---------------------------------------------------------------- a provider: every status animates */
const seen: string[] = [];
const provider = {
  version: 1,
  attrs: (status: string, surface: string) => { seen.push(`${status}@${surface}`); return { 'data-axf-anim': status, 'data-axf-anim-on': surface }; },
  items: (status: string) => [{ id: 'status-animations.item', label: 'Animation settings', icon: 'sparkles', action: `status-animations.open-status:${status}` }],
  pageItems: () => [{ id: 'status-animations.page', label: 'Animations…', icon: 'sparkles', action: 'status-animations.open' }],
  statuses: () => [], registerJump: () => () => {},
};
(g.__axfWebServices ??= {})[ANIM_SERVICE] = provider;
for (const surface of ['badge', 'dialog', 'grid'] as const) {
  check(ALL.every((s) => animAttrs(s, surface)['data-axf-anim'] === s && animAttrs(s, surface)['data-axf-anim-on'] === surface), `every status (${ALL.length}) animates on ${surface}s through the provider`);
}
check(animAttrs(null, 'badge') && Object.keys(animAttrs(null, 'badge')).length === 0, 'no status (a free slot) = no attributes');
const st = contributedItems({ kind: 'status', status: 'step:running' });
check(st.length === 1 && st[0].action === 'status-animations.open-status:step:running', "a status's menu gets the provider's own 'Animation settings' item");
check(contributedItems({ kind: 'page', page: 'orchestrator' })[0]?.label === 'Animations…', "the page's menu gets the provider's 'Animations…' item");

// the provider's own defaults cover every status Build Studio shows (read as data when that plugin is installed)
const defaults = join(HERE, '..', 'status' + '-animations', 'defaults.json');
if (existsSync(defaults)) {
  const d = JSON.parse(readFileSync(defaults, 'utf8')) as { statuses: Record<string, unknown> };
  check(ALL.every((s) => s in d.statuses), `the provider's defaults give every build and step status its own animation (${ALL.filter((s) => !(s in d.statuses)).join(', ') || 'none missing'})`);
}

/* ---------------------------------------------------------------- grid rows get (and lose) the attributes */
const mk = (id: string) => { const a = new Map<string, string>([['data-axf-row', id]]); return { getAttribute: (k: string) => a.get(k) ?? null, setAttribute: (k: string, val: string) => a.set(k, val), removeAttribute: (k: string) => a.delete(k), a }; };
const rows = [mk('b1'), mk('b2')];
const root = { querySelectorAll: () => rows };
paintGridRows(root, 'build-studio.orchestrator', (id) => (id === 'b1' ? 'build:building' : 'build:landed'));
check(rows[0].a.get('data-axf-anim') === 'build:building' && rows[1].a.get('data-axf-anim') === 'build:landed' && rows[0].a.get('data-axf-anim-on') === 'grid', 'grid rows animate as their build status');
paintGridRows(root, 'build-studio.slots', (id) => (id === 'b1' ? 'step:running' : null), 'dialog');
check(rows[0].a.get('data-axf-anim-on') === 'dialog' && !rows[1].a.has('data-axf-anim'), 'slots-dialog rows animate as their step; a free row loses its attributes');
delete g.__axfWebServices[ANIM_SERVICE];
paintGridRows(root, 'build-studio.orchestrator', () => 'build:building');
check(!rows[0].a.has('data-axf-anim') && !rows[0].a.has('data-axf-anim-on') && !rows[0].a.has('data-bs-anim-keys'), 'the provider gone: rows go plain on the next render');

/* ---------------------------------------------------------------- the generic contribution point */
const stop = provideMenus();
const svc = g.__axfWebServices[MENUS_SERVICE] as { contribute: typeof contributeMenu; items: typeof contributedItems };
check(!!svc && typeof svc.contribute === 'function', `Build Studio's menus take contributions by capability (${MENUS_SERVICE})`);
const off = svc.contribute('other-plugin', (t) => (t.kind === 'status' && t.status.startsWith('build:') ? [{ id: 'x', label: 'Other', action: 'other.do' }] : []));
check(svc.items({ kind: 'status', status: 'build:queued' }).some((i) => i.id === 'x') && !svc.items({ kind: 'status', status: 'step:todo' }).some((i) => i.id === 'x'), "a contributor's items show only where it says they work");
off();
check(svc.items({ kind: 'status', status: 'build:queued' }).length === 0, 'removing a contribution leaves nothing behind');
stop();
check(!(MENUS_SERVICE in g.__axfWebServices), 'the contribution point goes with Build Studio');

/* ---------------------------------------------------------------- steps as expandable rows (steprows.ts, steps.tsx) */
const plan = {
  id: 'p1', title: 'Steps as rows', steps: [
    { id: 's1', title: 'Write the engine', text: 'Pure functions first.', done: true, status: 'done', model: 'fable', files: ['web/steprows.ts', 'test.mts'], checks: ['tests pass'], result: 'Engine and tests landed, all green.', createdAt: '2026-12-18T10:00:00Z', updatedAt: '2026-12-18T11:00:00Z' },
    { id: 's2', title: 'Draw the rows', text: '', done: false, status: 'running', model: 'opus', files: [], checks: [], result: '', createdAt: '2026-12-18T10:00:00Z', updatedAt: '2026-12-18T11:30:00Z' },
    { id: 's3', title: 'Hook up voice', text: 'show step 3 of X', done: false, status: 'failed', model: '', files: ['web/index.tsx'], checks: [], result: 'Typecheck failed on index.tsx', createdAt: '2026-12-18T10:00:00Z', updatedAt: '2026-12-18T11:40:00Z' },
    { id: 's4', title: 'Shots', text: 'Desktop and phone.', done: false, status: 'todo', model: '', files: [], checks: [], result: '', createdAt: '2026-12-18T10:00:00Z', updatedAt: '2026-12-18T10:00:00Z' },
  ],
};
// collapsed by default: nothing open, and the second line is pieces with a tone each
let open: string[] = [];
check(openSteps(open, 'p1').length === 0, 'steps start collapsed (no row open)');
const b1 = stepBits(plan.steps[0], { now });
check(b1[0].id === 'status' && b1[0].tone === 'success' && b1.some((b) => b.id === 'model' && b.text === 'Fable') && b1.some((b) => b.id === 'files' && b.text === '2 files')
  && b1.some((b) => b.id === 'checks' && b.text === '1 check') && b1.some((b) => b.id === 'result' && b.tone === 'success'), `a done step's info line: ${b1.map((b) => `${b.id}=${b.text}`).join(' · ')}`);
const sl = slotOf([{ slot: 2, id: 'p1', step: 's2', since: '2026-12-18T12:05:30Z', lane: 'live' }, { slot: 3, empty: true }], 'p1', 's2');
const b2 = stepBits(plan.steps[1], { slot: sl, now });
check(b2[0].tone === 'accent' && b2.some((b) => b.id === 'slot' && b.text === 'slot 2') && b2.some((b) => b.id === 'time' && b.text === 'running 4m 30s'), 'a running step says its slot and how long it has run');
check(stepBits(plan.steps[2], { now }).find((b) => b.id === 'result')?.tone === 'danger' && stepBits(plan.steps[3], { now }).some((b) => b.id === 'text' && b.tone === 'muted'), "a failed step's result is in the error tone; a step to do shows the start of its text");
// the step time cap (a step is only marked and asked about, never stopped for it) and the loop marks
const runAt = new Date(now - 46 * 60000).toISOString();
const long = { ...plan.steps[1], runAt };
check(overTime(long, 30, now) !== null && overTime(long, 60, now) === null && overTime({ ...long, status: 'done' }, 30, now) === null && overTime(long, undefined, now) === null,
  'over time = running past the cap since its run started; a done step or an unknown cap never is');
const ob = stepBits(long, { now, capMin: 30 });
check(ob[1]?.id === 'overtime' && ob[1].tone === 'warning' && ob[1].text.startsWith('Over time · 46m') && ob[1].text.includes('of 30m'), `an over-time step's row says so right after its status: ${ob[1]?.text}`);
check(runMarks({ ...long, overtime: { since: runAt, asks: 1, askedAt: runAt, nextAt: runAt, answer: 'keep' } }, 30, now)[0].text.endsWith('keep going'), 'Keep going shows on the mark');
check(runMarks({ ...long, kill: { reason: 'loop', what: 'x', by: 'loop check', at: runAt, via: '' } }, 120, now).map((b) => b.id).join() === 'kill'
  && runMarks({ ...plan.steps[2], stuck: { what: 'hit the same error 3 times: ImportError', at: runAt } }, 30, now).some((b) => b.id === 'stuck' && b.tone === 'danger' && b.text.includes('Stuck in a loop: hit the same error')),
  'a step being stopped says so; one stuck in a loop says what it kept repeating');
check(new Set(b1.map((b) => b.tone)).size >= 3, 'the info line mixes several colours (tones), one per kind of piece');
check(stepStatus({ status: 'todo', done: true }) === 'done' && stepStatus({ status: 'running', done: false }) === 'running', 'a step ticked done reads done');
// tap expands; a second tap collapses; focus (a programmatic click) only opens
open = rowClick(open, 'p1', 's2', false);
check(openSteps(open, 'p1').join() === 's2', 'a tap on a row expands it');
open = rowClick(open, 'p1', 's2', false);
check(openSteps(open, 'p1').length === 0, 'a second tap collapses it');
open = rowClick(open, 'p1', 's3', true); open = rowClick(open, 'p1', 's3', true);
check(openSteps(open, 'p1').join() === 's3', 'focus opens a row and never folds an open one');
// expand all / collapse all, without touching another plan's rows
open = setOpen(open, 'p2', 's1', true);
open = setAll(open, plan, true);
check(openSteps(open, 'p1').length === 4 && open.includes(openKey('p2', 's1')), 'Expand all opens every step of that plan only');
open = setAll(open, plan, false);
check(openSteps(open, 'p1').length === 0 && openSteps(open, 'p2').join() === 's1', 'Collapse all closes every step of that plan only');
// focus / voice finds the right step: by number, id or words
check(findStep(plan, '3')?.id === 's3' && findStep(plan, 'step 3')?.id === 's3' && findStep(plan, 's2')?.id === 's2' && findStep(plan, 'voice')?.id === 's3' && findStep(plan, '9') === null,
  '"show step 3 of X" finds step 3 (by number, id or words)');
// the focus path in the grid: a programmatic click only opens; the console-control step address is the grid's rowKind
const stepsSrc = readFileSync(join(HERE, 'web/steps.tsx'), 'utf8');
check(/rowKind="step"/.test(stepsSrc) && /clickStepRow\(it\.id, st\.id, e\.detail === 0\)/.test(stepsSrc) && /renderDetail=/.test(stepsSrc),
  "steps are the framework grid's expandable step rows (…/row:<build>/step:<id>), and focus's click opens the right one");
// colours come from tokens: every tone has a rule reading a --fx-* token, and the row styles hold no literal colour
const css = readFileSync(join(HERE, 'web/build-studio.css'), 'utf8');
const tones = [...new Set([...BIT_TONES, ...Object.values(STEP_TONE)])];
check(tones.every((t) => new RegExp(`\\.axp-bs-bit\\[data-tone='${t}'\\] \\{ color: var\\(--fx-[a-z-]+\\); \\}`).test(css)), `every info tone is a theme token (${tones.join(', ')})`);
const rowCss = css.slice(css.indexOf('/* steps as expandable rows'), css.indexOf('.axp-bs-stepdetail__list'));
check(rowCss.length > 0 && !/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|\d+px|\d+rem|var\(--[a-z-]+,/.test(rowCss), 'step row styles: no literal colour, size or var() fallback');

/* ---------------------------------------------------------------- the Orchestrator table: status order, date and time, columns */
console.log('orchestrator table');
const B = (id: string, status: string, statusAt = '2026-12-18T12:00:00Z', queueRank?: number) => ({ id, status, statusAt, queueRank });
let orows = [B('p1', 'pending'), B('q2', 'queued'), B('l1', 'landed'), B('t1', 'testing'), B('m1', 'landing'), B('b1', 'building'), B('q1', 'queued'), B('f1', 'failed'), B('x1', 'stopping'), B('sp', 'splitting'), B('fx', 'fix-pr'), B('bt', 'built')];
const order = (rs: typeof orows, q: string[] = ['q1', 'q2']) => defaultOrder(rs, q).map((r) => r.id).join(' ');
check(order(orows) === 'sp b1 t1 fx bt m1 q1 q2 p1 x1 f1 l1', `default order: building, testing, merging, queued, pending, then the rest (${order(orows)})`);
check(defaultOrder(orows, []).map((r) => r.status).filter((x) => ['building', 'testing', 'landing', 'queued', 'pending'].includes(x)).join() === 'building,testing,landing,queued,queued,pending', 'the five named groups come top to bottom');
check(order([B('q2', 'queued'), B('q1', 'queued'), B('q3', 'queued', '2026-12-18T10:00:00Z', 9), B('q4', 'queued', '2026-12-18T09:00:00Z', 2)]) === 'q1 q2 q4 q3', 'inside a status: queue order (the queue list, then queue rank)');
check(statusRank('recalled') > statusRank('pending') && statusRank('something-new') >= STATUS_ORDER.length, 'stopping, failed, landed, recalled and unknown statuses go after pending');
// live: a status change moves the row on the next render (the grid recomputes from the items)
orows = orows.map((r) => (r.id === 'q1' ? { ...r, status: 'building' } : r.id === 't1' ? { ...r, status: 'built' } : r));
check(order(orows, ['q2']) === 'sp b1 q1 fx t1 bt m1 q2 p1 x1 f1 l1', `live reorder: a queued build that starts jumps to building; a tested one drops to merging (${order(orows, ['q2'])})`);
check(orows.length === 12 && orows[1].id === 'q2', 'the default order never changes the array it gets');
// a column header sorts by that column (status both ways), and "Default order" (sort none) puts it back
const orchSrc = readFileSync(join(HERE, 'web/orchestrator.tsx'), 'utf8');
check(/prefs\.sort \? sortBy\(builds, prefs\.sort,/.test(orchSrc) && /\n\s*: defaultOrder\(builds, queue\)/.test(orchSrc) && /id: 'status'[^\n]*sortable: true, sortValue: \(r\) => statusRank\(r\.status\)/.test(orchSrc),
  'a header sort wins while set; no sort = the default status order; Status sorts by the same rank both ways');
const sortedDesc = [...orows].sort((a, b) => (statusRank(a.status) - statusRank(b.status)) * -1).map((r) => r.status);
check(sortedDesc[0] === 'landed' && sortedDesc[sortedDesc.length - 1] === 'splitting', 'Status sorted the other way puts the rest first and building last');
const ctxSrc = readFileSync(join(HERE, 'web/ctxmenu.tsx'), 'utf8');
check(/'Default order \(by status\)'/.test(ctxSrc) && /act\('sort', ORCH, g\.sort\.col, 'none'\)/.test(ctxSrc), '"Default order" is on the header and the table menu while a column sort is on');
// the date and time column: Eastern, short, sortable
check(shortStamp('2026-12-18T21:17:00Z') === 'Dec 18, 4:17 PM' && shortStamp('') === '—' && shortStamp('nope') === '—', `date and time reads "Dec 18, 4:17 PM" in Eastern (${shortStamp('2026-12-18T21:17:00Z')})`);
check(/id: 'when', label: 'Date and time'[^\n]*sortable: true, sortValue: \(r\) => ts\(r\.statusAt\)/.test(orchSrc) && /shortStamp\(r\.statusAt\)/.test(orchSrc), 'the Date and time column shows when the build entered its status and sorts by it');
const hist = { sentAt: '2026-12-18T14:00:00Z', startedAt: '2026-12-18T15:00:00Z', finishedAt: '', history: [{ to: 'pending', at: '2026-12-18T13:00:00Z' }, { to: 'queued', at: '2026-12-18T14:05:00Z' }] };
check(queuedAt(hist) === '2026-12-18T14:05:00Z' && queuedAt({ sentAt: 'x' }) === 'x', 'queued at = the last move to queued, else when it was sent');
check(timesLine(hist).map((x) => `${x.label} ${x.text}`).join(' · ') === 'Queued Dec 18, 9:05 AM · Started Dec 18, 10:00 AM · Finished —', 'an expanded row shows queued, started and finished in Eastern');
check(/renderDetail=\{\(r\) => <><BuildTimes it=\{r\} \/>/.test(orchSrc), 'the expanded row renders those times above its steps');
// show / hide columns from the menu, remembered across a reload (the settings store round-trips through storage)
let store: Record<string, unknown> = {};
const reloadStore = () => { store = JSON.parse(JSON.stringify(store)); };
const key = 'build-studio.grid.orchestrator.hidden';
const dHidden = ['created', 'updated'];
const hiddenNow = () => (store[key] as string[] | undefined) ?? dHidden;
store[key] = nextHidden(hiddenNow(), 'model', 'toggle'); reloadStore();
check(hiddenNow().includes('model'), 'hide a column from the Columns submenu; it stays hidden after a reload');
store[key] = nextHidden(hiddenNow(), 'model', 'toggle'); reloadStore();
check(!hiddenNow().includes('model') && hiddenNow().join() === dHidden.join(), 'tap it again: shown again, and still shown after a reload');
store[key] = nextHidden(hiddenNow(), 'when', 'hide');
check(hiddenDiffers(dHidden, hiddenNow()) && nextHidden(hiddenNow(), '*', 'all').length === 0, 'Show all columns clears every hidden one; Reset is offered once they differ from the defaults');
delete store[key]; reloadStore();
check(hiddenNow().join() === dHidden.join() && !hiddenDiffers(dHidden, hiddenNow()), 'Reset columns clears the setting: back to the defaults (and no Reset offered then)');
check(/sub\('cols', 'Columns'/.test(ctxSrc) && /Show all columns/.test(ctxSrc) && /'Reset columns'/.test(ctxSrc) && /columnsSub\(ORCH\)/.test(ctxSrc) && /how === 'reset'\) \{ rt\.settings\.clear\(key\)/.test(readFileSync(join(HERE, 'web/index.tsx'), 'utf8')),
  'the Columns submenu (check marks, Show all, Reset) is on every header and the Orchestrator table; each item is a build-studio.col command');

// the right-click Settings submenu: picked quick settings on top, the settings screens, Customize menu always last
const ctl = { paused: false, cap: 2, capMin: 1, capMax: 5, stepSlots: { total: 4, min: 1, max: 12 }, stepCap: { minutes: 30, choices: [15, 30, 60] },
  loopCheck: { repeats: 3, errors: 5, stallMinutes: 20, limits: { repeats: { choices: [2, 3, 5] }, errors: { choices: [3, 5] }, stallMinutes: { choices: [10, 20, 30] } } } } as unknown as QuickView['control'];
const qv: QuickView = { tab: 'plans', control: ctl, showOff: true, byApp: false, pipeline: { id: 'pipeline-v1', label: 'Pipeline v1' } };
const sm = settingsSubmenu(qv, pickedQuick(undefined));
const smIds = (sm.items ?? []).map((x) => x.id);
check(sm.label === 'Settings' && smIds.slice(0, 4).join() === 'q-pipeline-paused,q-builds-at-once,q-step-slots,q-step-cap' && smIds[smIds.length - 1] === 'customize'
  && sm.items!.at(-1)!.action === 'build-studio.quick-settings' && sm.items!.at(-2)!.separator === true, `Settings: the default quick settings, then the screens, Customize menu last (${smIds.join()})`);
check(settingsSubmenu({ ...qv, control: undefined }, ['builds-at-once']).items!.map((x) => x.id)[0] === 's-build-studio' && settingsSubmenu(qv, []).items!.at(-1)!.id === 'customize',
  'nothing picked (or nothing known yet): no quick part, no leading divider, Customize menu still there');
const paused = quickEntry(QUICK.find((q) => q.id === 'pipeline-paused')!, qv)[0]!;
check(paused.label === 'Pipeline paused: off' && paused.action === 'build-studio.pipeline-pause', 'a switch flips in one tap (paused off → pause)');
const bao = quickEntry(QUICK.find((q) => q.id === 'builds-at-once')!, qv)[0]!;
check(bao.label === 'Builds at once: 2' && bao.items![0]!.action === 'build-studio.builds-at-once:3' && bao.items![1]!.action === 'build-studio.builds-at-once:1'
  && bao.items!.filter((x) => !x.separator).every((x) => x.action !== 'build-studio.builds-at-once:2'), 'a number: One more, One less, then the other values (never the one it has)');
const top = quickEntry(QUICK.find((q) => q.id === 'builds-at-once')!, { ...qv, control: { ...ctl!, cap: 5 } })[0]!;
check(!top.items!.some((x) => x.id.endsWith('-more')), 'no One more at the top of the range');
const capQ = quickEntry(QUICK.find((q) => q.id === 'step-cap')!, qv)[0]!;
check(capQ.label === 'Step time cap: 30 min' && capQ.items!.map((x) => x.action).join() === 'build-studio.step-cap:15,build-studio.step-cap:60', 'a picker lists its other choices');
check(quickEntry(QUICK.find((q) => q.id === 'loop-stall')!, qv)[0]!.items![0]!.action === 'build-studio.loop-check:stallMinutes:10', 'loop-check pickers set their own limit');
const links = screenLinks(qv).map((x) => x.action);
check(links.includes('settings.open:build-studio') && links.includes('build-studio.tab:orchestrator') && links.includes('build-studio.tab:rules') && !links.includes('build-studio.tab:plans')
  && links.includes('plugin-manager.open:build-studio') && links.includes('plugin.settings.open:pipeline-v1') && screenLinks({ ...qv, pipeline: { id: 'none' } }).at(-1)!.action === 'settings.open:plugins', 'the screens: Build Studio, Orchestrator, Plan Studio, rules, plugin, pipeline (not the tab already open; the pipeline is whichever plugin answers, Plugins when none does)');
check(nextPicked(['a'], 'nope').join() === 'a' && nextPicked(QUICK_DEFAULT, 'by-app').at(-1) === 'by-app' && !nextPicked(QUICK_DEFAULT, 'step-cap').includes('step-cap')
  && pickedQuick(['by-app', 'by-app', 'gone']).join() === 'by-app' && pickedQuick([]).length === 0, 'the picker: a new pick goes last, unknown and repeated ids are dropped, an empty pick stays empty');
check(/settingsGroup\(\)/.test(ctxSrc) && /groups\(targetMenu\(el\), settingsGroup\(\)\)/.test(ctxSrc), 'every Build Studio right-click menu ends with the Settings submenu');
const idxSrc = readFileSync(join(HERE, 'web/index.tsx'), 'utf8');
check(/'build-studio\.quick-settings'/.test(idxSrc) && /'build-studio\.quick-pick'/.test(idxSrc) && /\[QUICK_DIALOG\]/.test(idxSrc), 'Customize menu and each pick are commands; the picker is a dialog');

// the Customize menu picker: every setting from every screen Build Studio uses, read from the registry (new ones on their own)
const vals: Record<string, unknown> = { 'build-studio.sound': true, 'pipeline-v1.tries': 3, 'pipeline-v1.lane': 'live', 'build-studio.note': 'x' };
const src = { tabs: ['build-studio'], pipeline: 'pipeline-v1', get: (k: string) => vals[k] ?? null, groups: [
  { id: 'g1', label: 'Studio', tab: 'build-studio', settings: [{ key: 'build-studio.sound', label: 'Sound', kind: 'toggle' }, { key: 'build-studio.head', label: 'H', kind: 'section' }] },
  { id: 'g2', label: 'Pipe', tab: 'pipeline-v1', settings: [{ key: 'pipeline-v1.tries', label: 'Tries', kind: 'number', min: 1, max: 5 }, { key: 'pipeline-v1.lane', label: 'Lane', kind: 'choice', options: [{ value: 'live', label: 'Live' }, { value: 'test', label: 'Test' }] }] },
  { id: 'g3', label: 'Elsewhere', tab: 'general', module: 'build-studio', settings: [{ key: 'build-studio.note', label: 'Note', kind: 'text' }] },
  { id: 'g4', label: 'Other plugin', tab: 'general', module: 'other', settings: [{ key: 'other.x', label: 'X', kind: 'toggle' }] },
] } as unknown as Parameters<typeof registryQuick>[0];
const reg = registryQuick(src);
check(reg.map((q) => `${q.group}:${q.id}:${q.kind}`).join() === 'Build Studio:set:build-studio.sound:switch,Pipeline:set:pipeline-v1.tries:number,Pipeline:set:pipeline-v1.lane:pick,Plugin:set:build-studio.note:open',
  `registered settings: Build Studio's tab, the pipeline's, what the plugin adds elsewhere; no headings, no other plugin's (${reg.map((q) => q.id).join()})`);
check(quickEntry(reg[0]!, qv)[0]!.action === 'settings.set:build-studio.sound:false' && quickEntry(reg[1]!, qv)[0]!.items![0]!.action === 'settings.set:pipeline-v1.tries:4'
  && quickEntry(reg[2]!, qv)[0]!.label === 'Lane: Live' && quickEntry(reg[2]!, qv)[0]!.items!.map((x) => x.action).join() === 'settings.set:pipeline-v1.lane:test'
  && quickEntry(reg[3]!, qv)[0]!.action === 'settings.open:general', 'each changes in place through settings.set (a switch flips, a number steps, a choice lists the others), the rest opens its screen');
bindQuickSource(() => registryQuick(src));
check(allQuick().length === QUICK.length + reg.length && !!quickById('set:pipeline-v1.lane') && settingsSubmenu(qv, ['set:build-studio.sound']).items![0]!.id === 'q-set:build-studio.sound',
  'the picker offers them all and a checked one shows in the Settings submenu');
check(pickedQuick(['set:gone.later', 'nope']).join() === 'set:gone.later' && nextPicked([], 'set:x').join() === 'set:x', 'a registered pick is kept even while its plugin is off');
bindQuickSource(null);
check(QUICK_GROUPS.map((g) => g.id).join() === 'Build Studio,Orchestrator,Plan Studio,Rules,Plugin,Pipeline' && QUICK.every((q) => QUICK_GROUPS.some((g) => g.id === q.group)),
  'the picker\'s categories: every settings screen Build Studio uses');
const pickSrc = readFileSync(join(HERE, 'web/menupicker.tsx'), 'utf8');
check(/collapsible/.test(pickSrc) && /<Checkbox/.test(pickSrc) && /getRevision/.test(pickSrc) && /QuickSettingsDialog \} from '\.\/menupicker'/.test(readFileSync(join(HERE, 'web/page.tsx'), 'utf8'))
  && /build-studio\.quick-settings/.test(readFileSync(join(HERE, 'web/orchestrator.tsx'), 'utf8')), 'the picker: collapsible categories, a check box each, redrawn when settings change; opened from the Orchestrator too');

// queue control (Brett, Dec 18 2026): places, drag drops, the Queue full pop-up's start value, menu only on queued builds
{
  const qq = ['a', 'b', 'c', 'd'];
  const rows = [{ id: 'a', emergency: true }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  const pb = queuePlaces(qq, rows, 'c')!;
  check(pb.place === 3 && pb.size === 4 && pb.first === 2 && pb.last === 4, 'a plain build may take the places after the emergency sends');
  const pa = queuePlaces(qq, rows, 'a')!;
  check(pa.first === 1 && pa.last === 1 && queuePlaces(qq, rows, 'x') === null, 'an emergency send stays in its group; not queued = no places');
  check(dropPlace(qq, rows, 'd', 'b', 'before') === 2 && dropPlace(qq, rows, 'b', 'd', 'after') === 4, 'a drag onto another queued build gives its new place');
  check(dropPlace(qq, rows, 'd', 'a', 'before') === null && dropPlace(qq, rows, 'c', 'c', 'after') === null && dropPlace(qq, rows, 'c', 'b', 'after') === null && dropPlace(qq, rows, 'z', 'b', 'before') === null,
    'no move: past an emergency send, onto itself, onto its own place, or a build not in the queue');
  check(raisedLimit({ limit: 3, count: 3, max: 100 }) === 4 && raisedLimit({ limit: 2, count: 5, max: 100 }) === 6 && raisedLimit({ limit: 100, count: 100, max: 100 }) === 100,
    'the pop-up starts one past what is queued, never past the max');
  const ctxSrc = readFileSync(join(HERE, 'web/ctxmenu.tsx'), 'utf8');
  check(/if \(it\.status !== 'queued' \|\| !state\) return \[\]/.test(ctxSrc) && /\.\.\.\(q \? queueOrderItems\(it\) : \[\]\)/.test(ctxSrc) && /Move to front/.test(ctxSrc) && /Move to back/.test(ctxSrc),
    'Queue order (1 to N, Move to front / back) shows on queued builds only');
  const qf = readFileSync(join(HERE, 'web/queuefull.tsx'), 'utf8');
  const apiSrc = readFileSync(join(HERE, 'web/api.ts'), 'utf8');
  check(/Queue full \(\{ql\.count\} of \{ql\.limit\}\)/.test(qf) && /Raise and queue/.test(qf) && /Cancel/.test(qf) && /build-studio\.queue-raise:/.test(qf)
    && /queueLimit\?\.full\) \{ full\(\); return null; \}/.test(apiSrc) && /m\.startsWith\(QUEUE_FULL\)/.test(apiSrc), 'a full queue opens the small Queue full pop-up instead of queueing (state or the server\'s refusal)');
  const orch = readFileSync(join(HERE, 'web/orchestrator.tsx'), 'utf8');
  check(/onMove=/.test(orch) && /dropPlace\(/.test(orch) && /setting:build-studio\.queue-limit/.test(orch) && QUICK.some((x) => x.id === 'queue-limit'),
    'drag reorders the queue; Queue limit is a console-control setting and in the Customize menu picker');
}

// model assignment (Brett, Dec 19 2026): the context menu on a build and on a step opens the Model dialog; the dialog
// lists every step with the suggested model and why; picks are staged, a pick by hand wins over the splitter's
{
  const auto = (model: string, why: string) => ({ model, source: 'auto', why, suggested: model, suggestedWhy: why });
  const b = {
    id: 'b9', title: 'Models', model: '', stage: 'pipeline', canAssign: true, steps: [
      { id: 's1', title: 'Rename the labels', status: 'done', model: '', runsOn: auto('opus', '"renam" clearly doesn\'t need Fable') },
      { id: 's2', title: 'Change the schema', status: 'running', model: '', runsOn: auto('fable', '"schema" might need Fable') },
      { id: 's3', title: 'Wire the page', status: 'todo', model: '', runsOn: auto('fable', 'unsure, so Fable') },
    ],
  };
  const onBuild = modelMenu(b);
  check(onBuild[0].action === 'build-studio.models:b9' && onBuild.slice(1).map((e) => e.action).join() === 'build-studio.model:b9:fable,build-studio.model:b9:opus',
    'context menu on a build: Model assignment opens the Model dialog for that build, then the entire-build picks');
  const onStep = modelMenu(b, b.steps[2]);
  check(onStep[0].action === 'build-studio.models:b9:s3' && onStep.slice(1).map((e) => e.action).join() === 'build-studio.step-model:b9:s3:fable,build-studio.step-model:b9:s3:opus',
    'context menu on a step: Model assignment opens the Model dialog on that step of its build, then that step\'s picks');
  check(modelMenu(b, b.steps[1]).length === 1 && modelMenu(b, b.steps[0]).length === 1 && modelLocked(b, b.steps[1]) && !modelLocked({ ...b, stage: 'plan' }, b.steps[0]),
    'a step that is running or has run offers the dialog only (it keeps its model); a plan\'s steps are never locked');
  check(modelMenu({ ...b, canAssign: false }).length === 0 && modelMenu({ ...b, canAssign: false }, b.steps[2]).length === 0, 'nothing left to run (landing, landed): no Model assignment in the menu');
  check(modelMenu({ ...b, model: 'opus' }).slice(1).map((e) => e.id).join() === 'm-auto,m-fable', 'the pick already set is not offered again; auto (the splitter picks) is, once a model is set by hand');
  const ctx = readFileSync(join(HERE, 'web/ctxmenu.tsx'), 'utf8');
  const idx = readFileSync(join(HERE, 'web/index.tsx'), 'utf8');
  const dlg = readFileSync(join(HERE, 'web/steps.tsx'), 'utf8');
  check(/sub\('models', 'Model assignment'/.test(ctx) && (ctx.match(/modelItems\(it\)/g) ?? []).length === 1 && (ctx.match(/modelItems\(it, st\)/g) ?? []).length === 2,
    'the Model assignment submenu is on a plan or build, on a plan\'s step and on a build\'s step (Plans and the Orchestrator)');
  check(/actions\.register\('build-studio\.models',/.test(idx) && /startModels\(it, step\); rt\.openDialog\(DIALOGS\.models/.test(idx) && /\[DIALOGS\.models\]: \{ title: 'Model assignment'/.test(idx),
    'build-studio.models opens the Model dialog (a registered dialog) on the build clicked, or the build of the step clicked');
  check(['build-studio.model', 'build-studio.step-model', 'build-studio.models-scope', 'build-studio.models-pick', 'build-studio.models-apply', 'build-studio.models-cancel'].every((a) => idx.includes(`actions.register('${a}',`)),
    'every tap in the dialog and the menu is a registered action (voice, REST, MCP)');
  check(/label: 'Select for entire build'/.test(dlg) && /label: 'Select for step'/.test(dlg) && /<TabGroup<Scope> id="build-studio\.models\.scope"/.test(dlg) && /it\.steps\.map\(\(st, i\)/.test(dlg)
    && /Suggested: <b>\{modelName\(st\.runsOn\?\.suggested/.test(dlg) && /st\.runsOn\.suggestedWhy/.test(dlg) && /it\.models\?\.suggestedWhy/.test(dlg),
    'the dialog has Select for entire build and Select for step, lists every step, and shows the suggested model and why for each and for the build');
  check(/id: 'model', label: 'Model'/.test(dlg) && /SOURCE_WORDS\[st\.runsOn\.source\]/.test(dlg), 'each step\'s Model column shows the model it runs on and who decided');
  // staging picks: what Assign will send
  let d = { id: 'b9', steps: {} as Record<string, string> } as { id: string; build?: string; steps: Record<string, string> };
  check(draftCount(d) === 0 && draftModel(d, b, b.steps[2]).model === 'fable' && draftModel(d, b, b.steps[2]).source === 'auto', 'nothing picked: every step runs on the splitter\'s pick');
  d = stagePick(d, b, 'build', 'opus');
  check(d.build === 'opus' && draftCount(d) === 1 && b.steps.every((st) => draftModel(d, b, st).model === 'opus' && draftModel(d, b, st).source === 'build'), 'a pick for the entire build is the default for every step');
  d = stagePick(d, b, '3', 'fable');
  check(d.steps.s3 === 'fable' && draftCount(d) === 2 && draftModel(d, b, b.steps[2]).model === 'fable' && draftModel(d, b, b.steps[2]).source === 'step' && draftModel(d, b, b.steps[0]).model === 'opus',
    'a pick for one step (by its number) overrides the build\'s pick; the other steps keep the build\'s');
  d = stagePick(stagePick(d, b, 's3', AUTO), b, 'build', AUTO);
  check(draftCount(d) === 0 && d.build === undefined, 'picking what is already saved again stages nothing (Assign sends only real changes)');
  check(stagePick(d, b, 'nope', 'opus') === d, 'a step that is not in the build stages nothing');
  check(modelText({ model: '', runsOn: { ...b.steps[1].runsOn, source: 'auto' } }) === 'Fable · splitter\'s pick' && modelText({ model: 'opus', runsOn: { model: 'opus', source: 'step', why: '', suggested: 'fable', suggestedWhy: '' } }) === 'Opus · picked for this step'
    && stepBits({ ...plan.steps[3], runsOn: { model: 'opus', source: 'build', why: '', suggested: 'fable', suggestedWhy: '' } }, { now }).some((x) => x.id === 'model' && x.text === 'Opus · the build\'s pick' && x.tone === 'accent'),
    'a step row says the model it runs on and who decided: the splitter, the build\'s pick or a pick for this step');
}

console.log(`build-studio self-test: ${ok} checks passed`);
