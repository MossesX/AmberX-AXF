// @ts-nocheck: a Node test, not part of the console's build
/**
 * Self-test for the pure part of James's themes (web/pick.ts): which shipped assets are his themes, their order, and
 * which saved pick holds.   node --experimental-strip-types apps/console-web/plugins/hub-themes/test.mts
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_TAG, PICK_KEY, pickOf, shortName, themeLists } from './web/pick.ts';

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, 'assets', 'color-theme');
const shipped = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
let ok = 0;
const check = (cond: unknown, msg: string) => { if (!cond) { console.error(`FAIL: ${msg}`); process.exit(1); } ok++; console.log(`  ✓ ${msg}`); };

const lists = themeLists(shipped);
check(lists.light.length === 10 && lists.dark.length === 10, '20 themes listed: 10 light, 10 dark');
check(lists.light.every((t) => t.data.scheme === 'light') && lists.dark.every((t) => t.data.scheme === 'dark'), 'each theme sits under its own scheme');
check([lists.light, lists.dark].every((l) => l.map((t) => t.name).join() === [...l].map((t) => t.name).sort((a, b) => a.localeCompare(b)).join()), 'each list is sorted by name');
const foreign = { ...shipped[0], id: 'console-theme', tags: ['dark'] };
const other = { ...shipped[0], type: 'style-theme', id: 'x' };
check(themeLists([...shipped, foreign, other, null, 'x']).dark.length === 10 && themeLists([foreign]).dark.length === 0, `only colour themes tagged ${APP_TAG} count (a console theme never shows)`);
const ids = [...lists.light, ...lists.dark].map((t) => t.id);
check(new Set(ids).size === 20 && ids.every((id) => id.startsWith('hub-themes-')), 'every theme has its own id in the plugin\'s namespace');
check(pickOf(ids[3], ids) === ids[3], 'a saved pick that is one of the themes holds');
check(pickOf('console-theme', ids) === null && pickOf(null, ids) === null && pickOf(7, ids) === null, 'anything else saved means the app\'s own default');
check(PICK_KEY === 'axf.hub-themes.pick', 'the pick is saved under the plugin\'s own settings key');
check(lists.dark.every((t) => !/\((light|dark)\)/.test(shortName(t))), 'buttons show the theme\'s name without the scheme (the section says it)');
console.log(`hub-themes test.mts: ${ok} checks passed`);
