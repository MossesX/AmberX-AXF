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

console.log(`build-studio self-test: ${ok} checks passed`);
