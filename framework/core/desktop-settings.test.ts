/**
 * desktop-settings@1: the top of the Settings place (Appearance in its own box, then Desktop settings, then every app
 * and plugin as before) and the desktop's own settings page.
 *
 *   npx -y tsx framework/core/desktop-settings.test.ts
 *
 * The order with no apps, with many and while searching; every way in (the place's row, by voice, the commands a
 * right-click on the desktop runs); every section does what it says through the desktop's own commands; a look
 * changes as it is picked; reset; Back; and a second user's choices stay apart from the first's.
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import { LOOK_ASSET_TYPES, LOOK_DOC, type LookAsset, type LookAssets } from './amberx-look';
import { createAppSettings } from './amberx-settings';
import { SHELL_STORE_OWNER, createAmberxShell, type ShellStore } from './amberx-shell';
import { createSkinPreview } from './amberx-skins';
import {
  APPEARANCE_ADDRESS, DESKTOP_SETTINGS_COMMANDS, DESKTOP_SETTINGS_DOC, DESKTOP_SETTINGS_LIST, DESKTOP_SETTINGS_OWNER, appearanceBox, desktopSettingsScreen, matches,
  type DesktopSettingsScreen,
} from './desktop-settings';
import { createSettingsPages, type SettingsOwner } from './settings-page';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = (name: string): Promise<any> => import(/* @vite-ignore */ `node:${name}`);

async function main() {
const fsNs = await node('fs');
const fs = fsNs.default ?? fsNs;
const path = await node('path');
const url = await node('url');
const here = path.dirname(url.fileURLToPath(import.meta.url));

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const byRef = new Map<string, LookAsset>();
for (const type of LOOK_ASSET_TYPES) {
  const dir = path.join(here, '../assets', type);
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!name.endsWith('.json')) continue;
    const a = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as LookAsset;
    byRef.set(`${type}/${a.id}`, a);
  }
}
const assets: LookAssets = (type, id) => byRef.get(`${type}/${id}`) ?? null;

/* ------------------------------------------------------------------ pure */

const levels = [{ id: 'simple', label: 'Simple', hint: '' }, { id: 'basic', label: 'Basic', hint: '' }, { id: 'developer', label: 'Developer', hint: '' }, { id: 'administrator', label: 'Administrator', hint: '' }] as const;
const bare = desktopSettingsScreen({ tiles: [], opens: [], level: 'basic', levelBar: true }, levels as any);
check('the page lists Desktop, Dock and Windows, and never Appearance', same(bare.sections.map((s) => s.label), ['Desktop', 'Dock', 'Windows']) && !JSON.stringify(bare).includes('"Appearance"'));
check('with no apps every section says so, and nothing can be pressed that does nothing', bare.sections[1]!.note && bare.sections[2]!.note && !bare.sections[0]!.settings.some((i) => i.key === 'desktop.reset') && bare.sections[0]!.settings.some((i) => i.kind === 'info'));
check('every setting it lists has a plain name, a level and a section', DESKTOP_SETTINGS_LIST.every((s) => /^[A-Z][a-z]/.test(s.label) && s.level && s.section));
check('the box: Default first, three sides, nothing else', (() => { const b = appearanceBox({ list: [{ id: 'harbor', name: 'Harbor', caption: '' }], inForce: { id: 'amberx-starter', name: 'Starter', picked: false, mode: 'system' } }); return b.skin.options![0]!.id === 'default' && b.skin.options![0]!.on && same(b.side.options!.map((o) => o.id), ['light', 'dark', 'system']) && b.side.options![2]!.on; })());
check('the default skin pinned to a side still reads as Default', appearanceBox({ list: [{ id: 'harbor', name: 'Harbor', caption: '' }], inForce: { id: 'amberx-starter', name: 'Starter', picked: true, mode: 'dark' } }).skin.value === 'default');
check('no skins here: the box says so and is locked', !!appearanceBox(null).locked && !!appearanceBox(null).skin.locked);
check('search words: every word must be there', matches({ label: 'Desktop settings', hint: 'icons dock' }, 'desktop dock') && !matches({ label: 'Desktop settings' }, 'notes') && matches({ label: 'x' }, ''));

/* ------------------------------------------------------------------ one desktop of one person */

function desktopOf() {
  const data = new Map<string, unknown>();
  const store = (owner: string): ShellStore & { list(o?: { prefix?: string; after?: string }): Promise<{ items: Array<{ path: string }>; next: string }> } => ({
    value: async (rel, fallback = null) => (data.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${owner}|${rel}`))) : fallback),
    set: async (rel, v) => { data.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
    delete: async (rel) => { data.delete(`${owner}|${rel}`); },
    list: async (o = {}) => ({ items: [...data.keys()].filter((k) => k.startsWith(`${owner}|${o.prefix ?? ''}`)).map((k) => ({ path: k.slice(owner.length + 1) })), next: '' }),
  });
  const shell = createAmberxShell({ store });
  const appSettings = createAppSettings({ shell, store, assets });
  const owners: SettingsOwner[] = [];
  let skins: ReturnType<typeof createSkinPreview> | null = null;
  const pages = createSettingsPages({ shell, settings: appSettings, owners: () => owners, store, skins: () => skins });
  skins = createSkinPreview({ shell, assets, store });
  const add = (id: string, label: string) => { shell.install({ id, label, kind: 'app' }); owners.push({ id, label, kind: 'app', manifest: { noSettings: `${label} has nothing to choose at all.` } }); };
  return { shell, pages, data, add, owners };
}

const A = desktopOf();
const run = (id: string, args: Record<string, unknown> = {}) => A.shell.run(id, args);
const page = async () => (await A.pages.desktop()) as DesktopSettingsScreen | null;

// no apps: the place has Appearance, then Desktop settings, and says nothing else is installed
let r = await A.shell.voice('all settings');
let place = (await A.pages.place()).screen!;
check('no apps: Appearance, then Desktop settings, alone', r.ok && place.appearance?.id === 'appearance' && same(place.rows.map((x) => x.id), [DESKTOP_SETTINGS_OWNER]) && !!place.empty, JSON.stringify(place.rows));
check('Appearance names no app or plugin, and its controls are right there', !!place.appearance!.skin.options?.length && place.appearance!.side.options!.length === 3);

// many apps: the two stay first whatever the order of the rest
for (const [id, label] of [['zebra', 'Zebra'], ['alpha', 'Alpha'], ['notes', 'Notes'], ['mail', 'Mail'], ['books', 'Books']]) A.add(id!, label!);
await A.shell.run('amberx.tile.first', { app: 'zebra' });
place = (await A.pages.place()).screen!;
check('many apps: Desktop settings first, then every app as before', place.rows[0]!.id === DESKTOP_SETTINGS_OWNER && same(place.rows.slice(1).map((x) => x.id).sort(), ['alpha', 'books', 'mail', 'notes', 'zebra']) && !!place.appearance);
check('every row has Open settings', place.rows.every((x) => x.open.label === 'Open settings'));

// searching: a word they do not have hides them like any row
r = await run('amberx.settings.all.find', { text: 'mail' });
place = (await A.pages.place()).screen!;
check('a search for an app hides Appearance and Desktop settings', r.ok && same(place.rows.map((x) => x.id), ['mail']) && !place.appearance && place.search.found === 1);
await run('amberx.settings.all.find', { text: 'desktop' });
place = (await A.pages.place()).screen!;
check('a search for "desktop" keeps Desktop settings', place.rows[0]!.id === DESKTOP_SETTINGS_OWNER);
await run('amberx.settings.all.find', { text: 'dark' });
place = (await A.pages.place()).screen!;
check('a search for "dark" keeps Appearance', !!place.appearance && place.rows.length === 0);
await run('amberx.settings.all.find', { text: 'zzzz' });
place = (await A.pages.place()).screen!;
check('nothing found says what was looked for and how to clear it', !!place.search.none && place.search.clear.args.text === '');
await run(place.search.clear.command, place.search.clear.args);
place = (await A.pages.place()).screen!;
check('clearing the search shows everything again', place.rows.length === 6 && !!place.appearance);

// every way in: the row, the command a right-click runs, voice
r = await run(place.rows[0]!.open.command, place.rows[0]!.open.args);
let p = await page();
check('the row opens the desktop settings, over the place (it stays under the dialog)', r.ok && !!p && p.label === 'Desktop settings' && !!(await A.pages.place()).screen);
check('the page has the level toolbar, search and a Back', p!.levelBar && p!.levels.length === 4 && !!(p as any).search && p!.close.label === 'Back');
r = await run(p!.close.command, p!.close.args);
check('Back closes it', r.ok && (await page()) === null);
r = await A.shell.voice('desktop settings');
check('"desktop settings" by voice opens it', r.ok && (r as any).command === `amberx.${DESKTOP_SETTINGS_COMMANDS.open}` && !!(await page()), JSON.stringify(r).slice(0, 200));
r = await A.shell.voice('appearance');
check('"appearance" by voice opens Settings at its Appearance', r.ok && (r as any).focus === `${APPEARANCE_ADDRESS}/setting:skin` && !!(await A.pages.place()).screen?.appearance && (await page()) === null, JSON.stringify(r).slice(0, 200));
check('both are commands with an address and words to say', Object.values(DESKTOP_SETTINGS_COMMANDS).every((id) => { const c = A.shell.commands().find((x) => x.id === `amberx.${id}`); return !!c && !!c.address && c.phrases.length > 0; }));
await run('amberx.desktop.settings');

// Desktop: which icons show, their order, put it back
p = (await page())!;
const item = (key: string) => p!.sections.flatMap((s) => s.settings as any[]).find((i) => i.key === key);
check('one switch per icon, on', ['alpha', 'books', 'mail', 'notes', 'zebra'].every((id) => item(`desktop.icon.${id}`)?.value === true));
r = await run(item('desktop.icon.mail').flip.command, item('desktop.icon.mail').flip.args);
p = (await page())!;
check('a flip hides the icon on the desktop itself, and says it differs with its own Reset', r.ok && !(await A.shell.desktop()).tiles.some((t) => t.id === 'mail') && item('desktop.icon.mail').changed && !!item('desktop.icon.mail').reset);
await run(item('desktop.icon.mail').reset.command, item('desktop.icon.mail').reset.args);
p = (await page())!;
check('its Reset shows it again', (await A.shell.desktop()).tiles.some((t) => t.id === 'mail') && !item('desktop.icon.mail').changed);
const order = item('desktop.order');
check('the order is a list of the icons as they are, Zebra first, so it differs from A to Z', order.kind === 'list' && order.rows[0].id === 'zebra' && order.changed);
const toEnd = order.rows[0].actions.find((a: any) => a.command === 'amberx.tile.last');
await run(toEnd.command, toEnd.args);
p = (await page())!;
check('To the end moves it on the desktop', (await A.shell.desktop()).tiles.at(-1)!.id === 'zebra' && !item('desktop.order').changed);
await run('amberx.tile.hide', { app: 'books' });
await run('amberx.tile.first', { app: 'notes' });
p = (await page())!;
check('the whole desktop back: asked first', !!item('desktop.reset').action.confirm);
r = await run(item('desktop.reset').action.command, item('desktop.reset').action.args);
check('then every icon shows again in A to Z order', r.ok && same((await A.shell.desktop()).tiles.map((t) => t.id), ['alpha', 'books', 'mail', 'notes', 'zebra']));

// Dock: what is pinned
p = (await page())!;
r = await run(item('desktop.pin.notes').flip.command, item('desktop.pin.notes').flip.args);
p = (await page())!;
check('a pin switch pins it in the dock', r.ok && (await A.shell.workspace()).dock.some((d) => d.id === 'notes' && d.pinned) && item('desktop.pin.notes').value === true && item('desktop.pin.notes').changed);

// Windows: no plugin on its own here, so nothing to choose
check('Windows says there is no choice where there is none', !!p.sections.find((s) => s.label === 'Windows')!.note);

// level, level toolbar, search, only what differs
await run('amberx.desktop.settings.level', { level: 'simple' });
p = (await page())!;
check('Simple hides the order (Basic) under More settings, and the level is kept on axHub', p.level === 'simple' && item('desktop.order')?.shown === false && (A.data.get(`${SHELL_STORE_OWNER}|${DESKTOP_SETTINGS_DOC}`) as any)?.level === 'simple');
await run('amberx.desktop.settings.levelbar', { on: false });
check('the level toolbar can be hidden', (await page())!.levelBar === false);
await run('amberx.desktop.settings.levelbar', { on: true });
await run('amberx.desktop.settings.level', { level: 'basic' });
check('back to the defaults leaves no row behind', !A.data.has(`${SHELL_STORE_OWNER}|${DESKTOP_SETTINGS_DOC}`));
await run('amberx.desktop.settings.find', { text: 'pinned' });
p = (await page())!;
check('search filters the page', (p as any).search.text === 'pinned' && p.sections.every((s) => s.label === 'Dock'), p.sections.map((s) => s.label).join());
await run('amberx.desktop.settings.find', { text: '' });
await run('amberx.desktop.settings.changed', { on: true });
p = (await page())!;
check('Changed only shows what differs: the pin', p.sections.flatMap((s) => s.settings).map((i) => i.key).join() === 'desktop.pin.notes');
await run('amberx.desktop.settings.changed', { on: false });

// Appearance: a look changes as it is picked
r = await run('amberx.appearance.skin', { skin: 'harbor' });
let look = (await A.pages.place()).screen!.appearance!;
check('a skin pick is the desktop\'s skin on axHub at once', r.ok && look.skin.value === 'harbor' && (A.data.get(`${SHELL_STORE_OWNER}|${LOOK_DOC}`) as any)?.skin?.id === 'harbor', JSON.stringify(r).slice(0, 200));
r = await run('amberx.appearance.side', { side: 'dark' });
look = (await A.pages.place()).screen!.appearance!;
check('Dark pins the dark side of it', r.ok && look.side.value === 'dark' && look.skin.value === 'harbor');
r = await A.shell.voice('make the desktop light');
look = (await A.pages.place()).screen!.appearance!;
check('by voice too', r.ok && look.side.value === 'light', JSON.stringify(r).slice(0, 200));
r = await run('amberx.appearance.skin', { skin: 'default' });
look = (await A.pages.place()).screen!.appearance!;
check('Default keeps the side that was worn', r.ok && look.skin.value === 'default' && look.side.value === 'light', JSON.stringify(look.skin.value) + look.side.value);
r = await run('amberx.appearance.side', { side: 'system' });
look = (await A.pages.place()).screen!.appearance!;
check('Follow the device with Default takes the pick away altogether', r.ok && look.side.value === 'system' && look.skin.value === 'default' && !(A.data.get(`${SHELL_STORE_OWNER}|${LOOK_DOC}`) as any)?.skin);

/* ------------------------------------------------------------------ a second person keeps their own */

const B = desktopOf();
B.add('notes', 'Notes');
await A.shell.run('amberx.appearance.skin', { skin: 'harbor' });
await A.shell.run('amberx.tile.hide', { app: 'notes' });
await B.shell.run('amberx.desktop.settings');
const pb = (await B.pages.desktop())!;
const bNotes = pb.sections.flatMap((s) => s.settings as any[]).find((i) => i.key === 'desktop.icon.notes');
await B.shell.run('amberx.settings.all');
check('a second user sees their own desktop: the first one\'s hidden icon and skin are not theirs', bNotes?.value === true && (await B.pages.place()).screen!.appearance!.skin.value === 'default' && !B.data.has(`${SHELL_STORE_OWNER}|${LOOK_DOC}`));
await B.shell.run('amberx.appearance.side', { side: 'dark' });
check('and what they pick stays theirs', (await B.pages.place()).screen!.appearance!.side.value === 'dark' && (await A.pages.place()).screen!.appearance!.side.value === 'system' && (A.data.get(`${SHELL_STORE_OWNER}|${LOOK_DOC}`) as any)?.skin?.id === 'harbor');

console.log(`desktop-settings: ${passed} passed, ${failed} failed`);
if (failed) (globalThis as any).process.exit(1);
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
