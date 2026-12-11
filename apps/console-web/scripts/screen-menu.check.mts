/**
 * src/control/screenMenu.ts: a plugin screen no menu item opens gets one under Plugins › Screens; reached ones don't;
 * the contribution's own items never count as reaching.   npx -y tsx apps/console-web/scripts/screen-menu.check.mts
 */
import assert from 'node:assert/strict';
import { menuNavTargets, missingScreenItems, reachedViews, screenMenuContribution, SCREEN_MENU_ID } from '../src/control/screenMenu';

const asset = { menus: [{ items: [{ id: 'a', action: 'nav:home' }, { id: 'sub', items: [{ id: 'b', action: 'nav:builds/tab:x' }] }] }] };
const contribs = [{ id: 'p.menu', module: 'p', items: [{ id: 'c', action: 'nav:sample-watch' }] }, { id: SCREEN_MENU_ID, module: 'x', items: [{ id: 'screens.ghost', action: 'nav:ghost' }] }];
assert.deepEqual([...menuNavTargets(asset.menus[0]!.items)].sort(), ['builds', 'home']);
const reached = reachedViews(asset, contribs);
assert.ok(reached.has('sample-watch') && reached.has('builds') && !reached.has('ghost'), 'own contribution never counts');
const items = missingScreenItems({ 'sample-watch': { title: 'Sample Watch' }, ghost: { title: 'Ghost', icon: 'box' }, alpha: { title: 'Alpha' }, blank: { title: '' } }, reached);
assert.deepEqual(items.map((i) => i.action), ['nav:alpha', 'nav:ghost'], 'missing ones, by title, untitled left out');
const c = screenMenuContribution(items)!;
assert.equal(c.menu, 'plugins');
assert.equal(screenMenuContribution([]), null);
console.log('✓ screen menu: 6 checks');
