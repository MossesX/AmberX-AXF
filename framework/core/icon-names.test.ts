/**
 * icon-names@1: the one list of icon names every pack draws.
 *
 *   npx -y tsx framework/core/icon-names.test.ts
 *
 * Fails when:
 *   - the list has fewer than 100 names, a name twice, a name that is not a lowercase word with dashes, or one with
 *     no plain name or group
 *   - one of the 12 names of the first packs, or a name the brief asked for, is gone
 *   - the new desktop's apps, plugins and dock buttons do not each have an icon of their own
 *   - the check (framework/spec/check-icon-packs.mjs) reads another list than this one
 *   - the format is no longer written down at the top of icon-names.ts
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time; the framework has no @types/node
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DESKTOP_ICONS, ICON_COUNT, ICON_GROUPS, ICON_LIST, ICON_NAME, ICON_NAMES, ICON_NAMES_FIRST, ICON_NAMES_MIN, iconGroup, iconLabel, iconListProblems, iconsIn, isIconName, missingIcons, sharedIcons,
} from './icon-names';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

/* eslint-disable @typescript-eslint/no-explicit-any */
async function main() {
// the packs' check is a plain .mjs file outside framework/core: loaded by its place in the repo
const checkFile: any = await import(/* @vite-ignore */ pathToFileURL(resolve(ROOT, 'framework/spec/check-icon-packs.mjs')).href);

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/* ------------------------------------------------------------------ the list */

check('the list has at least 100 names', ICON_COUNT >= 100 && ICON_NAMES_MIN === 100 && ICON_NAMES.length === ICON_LIST.length, ICON_COUNT);
check('no name is in it twice', new Set(ICON_NAMES).size === ICON_NAMES.length, ICON_NAMES.filter((n, i) => ICON_NAMES.indexOf(n) !== i));
check('every name is a lowercase word with dashes', ICON_NAMES.every((n) => ICON_NAME.test(n)), ICON_NAMES.filter((n) => !ICON_NAME.test(n)));
check('every name has a plain name and a group', ICON_LIST.every(([, label, group]) => label.trim() && ICON_GROUPS.some((g) => g.id === group)));
check('no two names share a plain name', new Set(ICON_LIST.map((r) => r[1])).size === ICON_LIST.length, ICON_LIST.map((r) => r[1]).filter((l, i, a) => a.indexOf(l) !== i));
check('the list finds nothing wrong with itself', iconListProblems().length === 0, iconListProblems());
check('the 12 names of the first packs stay', ICON_NAMES_FIRST.length === 12 && ICON_NAMES_FIRST.every(isIconName), ICON_NAMES_FIRST.filter((n) => !isIconName(n)));
const firstPack = JSON.parse(read('framework/assets/icon-pack/amberx-outline.json')) as { data: { glyphs: Record<string, unknown> } };
check('…they are the names a pack of before draws', Object.keys(firstPack.data.glyphs).every(isIconName), Object.keys(firstPack.data.glyphs).filter((n) => !isIconName(n)));

const asked = [
  // what an app is about
  'pipeline', 'users', 'skins', 'palette', 'rules', 'sandbox', 'gallery', 'photo', 'video', 'phone', 'automations', 'audit', 'chat', 'calendar', 'map', 'money', 'music', 'code', 'database', 'server', 'cloud',
  'robot', 'key', 'lock', 'shield',
  // actions
  'edit', 'trash', 'copy', 'share', 'download', 'upload', 'undo', 'redo', 'refresh', 'play', 'pause', 'stop', 'send', 'link', 'filter', 'sort', 'pin', 'star', 'heart', 'eye', 'drag',
  // states
  'done', 'failed', 'warning', 'waiting', 'running', 'info', 'offline',
  // the new desktop
  'build-studio', 'files', 'desktop', 'settings', 'edit-mode', 'checklist', 'approvals', 'dock', 'toolbar', 'more', 'dock-desktop', 'dock-edit', 'dock-skins', 'dock-settings',
];
check('every name the brief asked for is in the list', asked.every(isIconName), asked.filter((n) => !isIconName(n)));
check('arrows, window buttons and layout each have their names', iconsIn('arrow').length >= 8 && iconsIn('window').length >= 4 && iconsIn('layout').length >= 6);
check('every group holds names, and every name is in one', ICON_GROUPS.every((g) => iconsIn(g.id).length > 0) && ICON_GROUPS.reduce((sum, g) => sum + iconsIn(g.id).length, 0) === ICON_COUNT);
check('a name says what it is', iconLabel('build-studio') === 'Build Studio' && iconGroup('trash') === 'action' && iconLabel('nope') === '' && iconGroup('nope') === '' && !isIconName('nope') && !isIconName(7));

/* ------------------------------------------------------------------ what a pack lacks */

const full = Object.fromEntries(ICON_NAMES.map((n) => [n, { d: 'M1 1h2' }]));
const { pipeline: _gone, ...short } = full;
check('a full set of icons lacks nothing', missingIcons(full).length === 0);
check('a set without one name lacks exactly that one', same(missingIcons(short), ['pipeline']));
check('nothing at all lacks every name', missingIcons(null).length === ICON_COUNT && missingIcons({}).length === ICON_COUNT);
check('a doubled or badly written name is said', iconListProblems([...ICON_LIST, ['home', 'Home again', 'app'], ['Bad Name', 'x', 'app']]).length === 2 && iconListProblems(ICON_LIST.slice(0, 50)).some((p) => p.includes('at least 100')));

/* ------------------------------------------------------------------ the new desktop: one icon each */

const deskIcons = Object.entries(DESKTOP_ICONS).map(([id, icon]) => ({ id, icon }));
check('every icon of the desktop is in the list', deskIcons.every((a) => isIconName(a.icon)), deskIcons.filter((a) => !isIconName(a.icon)));
check('no two parts of the desktop share an icon', sharedIcons(deskIcons).length === 0, sharedIcons(deskIcons));
const plugins = ['build-studio', 'phone-connect', 'pipeline', 'rules', 'sandbox', 'skins', 'users', 'xgallery'];
check('every plugin of the new console has one', plugins.every((id) => DESKTOP_ICONS[id]), plugins.filter((id) => !DESKTOP_ICONS[id]));
check('Skins, Pipeline and Users no longer share the star', new Set([DESKTOP_ICONS.skins, DESKTOP_ICONS.pipeline, DESKTOP_ICONS.users]).size === 3 && ![DESKTOP_ICONS.skins, DESKTOP_ICONS.pipeline, DESKTOP_ICONS.users].includes('star'));
check('the dock\'s four own buttons each have one', ['dock:desktop', 'dock:edit', 'dock:skins', 'dock:settings'].every((id) => DESKTOP_ICONS[id]) && DESKTOP_ICONS['every-app'] === 'checklist');
check('apps that share an icon are found', same(sharedIcons([{ id: 'skins', icon: 'star' }, { id: 'pipeline', icon: 'star' }, { id: 'users', icon: 'star' }, { id: 'rules', icon: 'rules' }, { id: 'bare' }]), [{ icon: 'star', apps: ['skins', 'pipeline', 'users'] }]));

/* ------------------------------------------------------------------ the check reads this list; the format is written down */

check('the check reads the same names, in the same order', same(checkFile.iconNames(), ICON_NAMES) && checkFile.ICON_NAMES_MIN === ICON_NAMES_MIN);
const src = read('framework/core/icon-names.ts');
const head = src.slice(0, src.indexOf('export const'));
check('the format is written down at the top of icon-names.ts', ['READ THIS FIRST', '"parts"', '"license"', '"colors"', '"glow"', '"edge"', '"tokens"', 'main | second | glow | edge', 'check-icon-packs.mjs'].every((w) => head.includes(w)), 'a word of the format is gone from the comment at the top');

console.log(`icon-names: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
