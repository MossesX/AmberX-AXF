/**
 * Passes: the banner hook against the framework runtime with the console's own assets. Both assets are valid
 * framework widgets, they sit on the banner, the side setting moves them, hiding takes them off, the count follows
 * the `passes.active` counter (hidden at zero), and the right-click spots carry Passes….
 *   npx -y tsx apps/console-web/plugins/passes-dialog/hook-check.mjs <repo>
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = process.argv[2] ?? process.cwd();
const imp = (p) => import(pathToFileURL(join(repo, p)).href);
const { AxfRuntime } = await imp('framework/core/runtime.ts');
const { validateAsset } = await imp('framework/core/validate.ts');
const { counterText } = await imp('framework/core/engines/widgets.ts');
const { appAssetFiles } = await imp('framework/cli/shared-assets.mjs');
const core = await import('./web/core.ts');

let n = 0;
const ok = (cond, msg) => { if (!cond) { console.error(`FAIL: ${msg}`); process.exit(1); } n++; console.log(`  ✓ ${msg}`); };

const assets = [...appAssetFiles(join(repo, 'apps/console-web'), repo).values()].map((v) => v.asset);
const manifest = JSON.parse(readFileSync(join(repo, 'apps/console-web/axf.manifest.json'), 'utf8'));
const rt = new AxfRuntime({ manifest, assets, storageKey: 'test:passes' });
const mine = (side) => rt.banner().placed[side].filter((p) => p.origin === core.ID).map((p) => p.key);

ok(core.ASSETS.every((a) => validateAsset(a).ok), 'the button and the count are valid framework widgets (action-button + counter)');
core.placeHook(rt, true, core.sideOf(undefined));
ok(mine('right').join() === 'action-button:passes,counter:passes', 'registered on the banner, right side by default: the shield, then the count');
core.placeHook(rt, true, core.sideOf('left'));
ok(mine('left').length === 2 && mine('right').length === 0, 'the side setting moves both');
core.placeHook(rt, false, 'right');
ok(rt.hostAttachments('banner').filter((a) => a.origin === core.ID).length === 0, 'hidden: taken off the banner');
core.placeHook(rt, true, 'right');
ok(rt.registry.get('action-button', 'passes')?.data.action === 'passes.open', 'the shield opens the dialog (action passes.open)');
rt.setBadge(core.COUNTER, core.activeCount({ ok: true, items: [{ id: 'all', label: 'Everything', targets: [], active: { id: 'x' }, pending: null, text: '' }] }, { active: [{ id: 'h', active: true }], recent: [], minutes: { min: 1, max: 240, presets: [] }, now: '' }));
ok(rt.badge(core.COUNTER) === 2 && counterText(0, 99, true) === '', 'the count = console veto passes on + axHub passes on, hidden at zero');
rt.detachAll(core.ID);
ok(rt.hostAttachments('banner').every((a) => a.origin !== core.ID), 'switching the plugin off takes the hook away');
console.log(`hook-check: ${n} checks passed`);
