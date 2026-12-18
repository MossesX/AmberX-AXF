// @ts-nocheck: a Node test, not part of the console's build
/**
 * Status animations self-test (Node, strip-types): the engine (every status covered, no two the same, CSS tokens only,
 * reduced motion, surfaces, live preview), the right-click menu (only what works on the clicked row, submenus), the
 * client other plugins import (nothing while the plugin is gone: no attributes, no menu items) and the live service.
 *
 *   node --experimental-strip-types apps/console-web/plugins/status-animations/test.mts
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACT, buildCss, defaultRows, duplicates, rowMenu, sameAs, selector, signature, contributedItems, contributedPageItems, type MenuItem, type State } from './web/engine.ts';
import { SERVICE, animAttrs, animItems, animPageItems, animService, ensureAnimations, statusKey } from './web/client.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
let ok = 0;
const check = (cond: unknown, msg: string) => { if (!cond) { console.error(`FAIL: ${msg}`); process.exit(1); } ok++; console.log(`  ✓ ${msg}`); };
const flat = (items: MenuItem[]): MenuItem[] => items.flatMap((i) => [i, ...flat(i.items ?? [])]);
console.log('status-animations self-test (engine, menu, client)');

/* ---------------------------------------------------------------- every status covered, every one different */
// Today's statuses, read from the pipeline's own contract (a test may name another plugin as data).
const pipeline = JSON.parse(readFileSync(join(HERE, '..', 'build' + '-studio', 'contract.json'), 'utf8')) as { statuses: { id: string }[]; stepStatuses: string[] };
const want = [...pipeline.statuses.map((s) => `build:${s.id}`), ...pipeline.stepStatuses.map((s) => `step:${s}`)];
const rows = defaultRows();
const ids = rows.map((r) => r.id);
check(want.every((w) => ids.includes(w)), `every build status and step status has an animation (${want.length}: ${want.filter((w) => !ids.includes(w)).join(', ') || 'none missing'})`);
check(ids.every((i) => want.includes(i)), 'no animation for a status that no longer exists (old names dropped)');
check(duplicates(rows).length === 0, 'no two statuses share an animation (signature: effect, colour, direction, glow, still look)');
check(new Set(rows.map((r) => signature(r.values))).size === rows.length, 'every signature is unique');
check(rows.some((r) => r.values.effect !== 'none') && rows.filter((r) => ['build:building', 'build:splitting', 'build:testing', 'build:landing', 'build:fix-pr', 'step:running'].includes(r.id)).every((r) => r.values.effect !== 'none'), 'statuses where work is under way move; resting ones keep a still look');
check(rows.every((r) => typeof r.values.speed === 'number' && typeof r.values.badge === 'boolean'), 'unset options inherit the global defaults');

/* ---------------------------------------------------------------- duplicates refused */
const state: State = { global: { ...CONTRACT.global }, statuses: rows, duplicates: [] };
const building = rows.find((r) => r.id === 'build:building')!;
check(sameAs(state, 'build:landing', { ...building.values })?.id === 'build:building', 'a pick that copies another status is caught (names the status it would look like)');
check(sameAs(state, 'build:landing', { speed: 300 }) === null, 'timing alone never makes two statuses the same');

/* ---------------------------------------------------------------- CSS: tokens only, surfaces, motion rules */
const css = buildCss(state);
check(!/#[0-9a-f]{3,8}\b|rgba?\(|\d+px|\d+rem|\d(\.\d+)?m?s\b(?![-\w])/i.test(css.replace(/@keyframes[^{]+/g, '')), 'the stylesheet has no fixed colours, px / rem sizes or fixed durations');
check(!/color-mix\([^)]*\s\d+%/.test(css), 'translucent colours mix with --fx-opacity-* (never a fixed percentage)');
check(css.includes('var(--fx-anim-sweep-dur)') && css.includes('--fx-opacity-muted'), 'durations follow the theme motion token, colours the opacity tokens');
check(css.includes('@media (prefers-reduced-motion: no-preference)') && css.includes("[data-fx-motion='reduced']"), 'motion only without reduced motion, and stops under the framework\'s reduced-motion mark');
for (const s of ['badge', 'dialog', 'grid'] as const) check(css.includes(selector('build:building', s)), `building plays on ${s}`);
const offSurface: State = { ...state, statuses: rows.map((r) => (r.id === 'build:building' ? { ...r, values: { ...r.values, grid: false } } : r)) };
check(!buildCss(offSurface).includes(selector('build:building', 'grid')) && buildCss(offSurface).includes(selector('build:building', 'badge')), 'a surface switched off gets nothing; the others keep playing');
const offAll: State = { ...state, global: { ...state.global, on: false } };
check(!buildCss(offAll).includes(selector('build:building', 'badge')), 'the plugin\'s on switch stops every badge and row');
const still: State = { ...state, global: { ...state.global, preview: false } };
check(!/data-axp-sa-preview="build:building"\][^\n]*animation/.test(buildCss(still)) && /data-axp-sa-preview="build:building"\][^\n]*animation/.test(buildCss(still, 'build:building')), 'live previews off = still; Preview plays just that one');
const faster: State = { ...state, statuses: rows.map((r) => (r.id === 'build:building' ? { ...r, values: { ...r.values, speed: 200 } } : r)) };
check(buildCss(faster) !== css, 'a change redraws the stylesheet (changes apply live)');

/* ---------------------------------------------------------------- the row menu: only what works there, in submenus */
const m1 = rowMenu(state, 'build:building', {});
const f1 = flat(m1);
const has = (id: string, list = f1) => list.some((i) => i.id === id);
check(has('preview') && has('copy') && has('off') && !has('on'), 'a playing status offers Preview, Copy, Turn off (not Turn on)');
check(!has('paste'), 'no Paste until something was copied from another status');
check(!has('reset-this') && has('reset-all'), 'reset this one only when it was changed; reset all is always there');
check(!has('jump'), 'no "show where it plays" until a page registered where statuses show');
check(['apply', 'swap', 'preset', 'reset'].every((id) => m1.find((i) => i.id === id)?.items?.length), 'apply, swap, presets and reset are submenus');
check(!f1.some((i) => i.id === 'swap-build:building'), 'swap never offers the row itself');
const presetIds = f1.filter((i) => i.id.startsWith('preset-') && i.action).map((i) => i.id.slice(7));
check(presetIds.length > 0 && presetIds.every((p) => !sameAs(state, 'build:building', { tint: 0, edge: false, bold: false, italic: false, dim: 0, ...CONTRACT.presets.find((x) => x.id === p)!.values })), 'only presets no other status already looks like are offered');
const m2 = flat(rowMenu({ ...state, statuses: rows.map((r) => (r.id === 'build:building' ? { ...r, changed: ['speed'], values: { ...r.values, on: false } } : r)) }, 'build:building',
  { clip: { from: 'build:testing', values: rows.find((r) => r.id === 'build:testing')!.values }, jumps: [{ id: 'grid', label: 'Orchestrator grid' }], open: true }));
check(has('on', m2) && !has('off', m2) && has('reset-this', m2) && has('jump-grid', m2) && has('paste', m2) && has('fold'.replace('fold', 'expand'), m2), 'off → Turn on; changed → reset this; registered page → jump; copied → Paste');
check(!has('paste-all', m2) && has('paste-motion', m2), 'paste parts that would copy another status\'s look are left out');
check(flat(rowMenu(state, 'build:nope')).length === 0, 'nothing for a status that does not exist');
check(f1.every((i) => i.separator || i.items || (i.action ?? '').startsWith('status-animations.')), 'every menu item is a status-animations command');

/* ---------------------------------------------------------------- what other plugins see */
check(contributedItems('build:building', true)[0]?.label === 'Animation settings' && contributedItems('build:building', true)[0]?.action === 'status-animations.open-status:build%3Abuilding', '"Animation settings" opens that status, expanded and in focus');
check(contributedItems('build:nope', false).length === 0, 'no item for a status it does not animate');
check(contributedPageItems()[0]?.action === 'status-animations.open', '"Animations…" opens the settings');
check(animService() === null && Object.keys(animAttrs('build:building', 'badge')).length === 0 && animItems('build:building').length === 0 && animPageItems().length === 0,
  'client with the plugin gone: no attributes, no menu items (nothing stale left in another plugin)');
let dispatched = '';
ensureAnimations({ actions: { get: () => undefined }, dispatch: (s) => { dispatched = s; return true; } });
check(dispatched === '', 'ensureAnimations does nothing when the plugin is not installed');
ensureAnimations({ actions: { get: (id) => (id === 'status-animations.load' ? {} : undefined) }, dispatch: (s) => { dispatched = s; return true; } });
check(dispatched === 'status-animations.load', 'ensureAnimations loads it when it is installed but not loaded yet');
check(statusKey('step', 'running') === 'step:running', 'status keys are <group>:<status>');

const fake = { version: 1, attrs: (s: string, surf: string) => ({ 'data-axf-anim': s, 'data-axf-anim-on': surf }), items: (s: string) => contributedItems(s, true), pageItems: contributedPageItems };
(globalThis as { __axfWebServices?: Record<string, unknown> }).__axfWebServices = { [SERVICE]: fake };
check(animAttrs('build:building', 'badge')['data-axf-anim'] === 'build:building' && animItems('build:building').length === 1 && animPageItems().length === 1, 'client with the plugin on: attributes and its items');
delete (globalThis as { __axfWebServices?: Record<string, unknown> }).__axfWebServices![SERVICE];
check(animItems('build:building').length === 0 && animPageItems().length === 0, 'uninstalled or turned off: every item it added is gone at once');

/* ---------------------------------------------------------------- code rules */
const read = (f: string) => readFileSync(join(HERE, f), 'utf8');
const client = read('web/client.ts');
check(!/^import /m.test(client), 'the client module imports nothing (any plugin can use it)');
const idx = read('web/index.tsx');
const actions = [...idx.matchAll(/actions\.register\('(status-animations\.[a-z-]+)'/g)].map((x) => x[1]);
const used = new Set([...read('web/engine.ts').matchAll(/act\('([a-z-]+)'/g)].map((x) => `status-animations.${x[1]}`));
check([...used].every((a) => actions.includes(a)), `every menu action is a registered command (${[...used].filter((a) => !actions.includes(a)).join(', ') || 'all'})`);
const panel = read('web/panel.tsx');
check(!/style=\{\{[^}]*(px|#|rgb)/.test(panel) && !/<button(?![^>]*data-fx-row)/.test(panel.replace(/<button ref=\{head\}[^>]*data-fx-row/, '')), 'panel: no hand-styled values; its only raw button is a whole tappable row');
console.log(`${ok} checks passed`);
