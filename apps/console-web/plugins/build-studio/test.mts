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
import { BIT_TONES, STEP_TONE, findStep, openKey, openSteps, rowClick, setAll, setOpen, slotOf, stepBits, stepStatus } from './web/steprows.ts';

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

console.log(`build-studio self-test: ${ok} checks passed`);
