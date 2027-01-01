/**
 * desktop-settings@1: the top of the Settings place (Appearance in its own box, then Desktop settings, then every app
 * and plugin as before) and the desktop's own settings page.
 *
 *   npx -y tsx framework/core/desktop-settings.test.ts
 *
 * The order with no apps, with many and while searching; every way in (the place's row, by voice, the commands a
 * right-click on the desktop runs); every section does what it says through the desktop's own commands; a look
 * changes as it is picked; reset; Back; and a second user's choices stay apart from the first's. The desktop's menu
 * (desktop-menu@1): only what works now, every item a command the desktop has, by voice its own phrase.
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import { LOOK_ASSET_TYPES, LOOK_DOC, type LookAsset, type LookAssets } from './amberx-look';
import { createAppSettings } from './amberx-settings';
import { SHELL_STORE_OWNER, createAmberxShell, type ShellStore } from './amberx-shell';
import { createSkinPreview } from './amberx-skins';
import {
  APPEARANCE_ADDRESS, DESKTOP_MENU_FRAME, DESKTOP_RESET_CONFIRM, DESKTOP_SETTINGS_COMMANDS, DESKTOP_SETTINGS_LIST, DESKTOP_SETTINGS_OWNER, RETIRED_DESKTOP_SETTINGS_DOC, appearanceBox, desktopChanged, desktopMenu, desktopSettingsScreen, matches,
  type DesktopMenuItem, type DesktopSettingsScreen,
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


const bare = desktopSettingsScreen({ tiles: [] });
check('the page lists Desktop, Dock and Windows, and never Appearance', same(bare.sections.map((s) => s.label), ['Desktop', 'Dock', 'Windows']) && !JSON.stringify(bare).includes('"Appearance"'));
check('with no apps every section says so, and nothing can be pressed that does nothing', bare.sections[1]!.note && bare.sections[2]!.note && !bare.sections[0]!.settings.some((i) => i.key === 'desktop.reset') && bare.sections[0]!.settings.some((i) => i.kind === 'info'));
check('every setting it lists has a plain name and a section, and none has a level; the level toolbar and Where it opens are not on the list', DESKTOP_SETTINGS_LIST.every((s) => /^[A-Z][a-z]/.test(s.label) && s.section && !('level' in s)) && !DESKTOP_SETTINGS_LIST.some((s) => s.key === 'levelBar' || s.key === 'opens'));
check('the page has no level, no level toolbar and no Where it opens, and a state written before that still hands them over breaks nothing', !('level' in bare) && !('levelBar' in bare) && !('levels' in bare) && !('placement' in bare)
  && same(desktopSettingsScreen({ tiles: [], opens: [{ id: 'chimes', label: 'Chimes', now: 'dialog', choices: ['window', 'tab', 'dialog'], byDefault: 'window' }], level: 'simple', levelBar: false }, [{ id: 'simple' }]), bare));
check('the box: a skin\'s group goes with its choice, so the drop-down shows Professional and Fun', (() => { const b = appearanceBox({ list: [{ id: 'harbor', name: 'Harbor', caption: '', group: 'Professional' }, { id: 'diner', name: 'Diner', caption: '', group: 'Fun' }], inForce: { id: 'amberx-starter', name: 'Starter', picked: false, mode: 'system' } }); return b.skin.options![1]!.group === 'Professional' && b.skin.options![2]!.group === 'Fun' && b.skin.options![0]!.group === undefined; })());
check('the box: Default first, three sides, nothing else', (() => { const b = appearanceBox({ list: [{ id: 'harbor', name: 'Harbor', caption: '' }], inForce: { id: 'amberx-starter', name: 'Starter', picked: false, mode: 'system' } }); return b.skin.options![0]!.id === 'default' && b.skin.options![0]!.on && same(b.side.options!.map((o) => o.id), ['light', 'dark', 'system']) && b.side.options![2]!.on; })());
check('the default skin pinned to a side still reads as Default', appearanceBox({ list: [{ id: 'harbor', name: 'Harbor', caption: '' }], inForce: { id: 'amberx-starter', name: 'Starter', picked: true, mode: 'dark' } }).skin.value === 'default');
check('no skins here: the box says so and is locked', !!appearanceBox(null).locked && !!appearanceBox(null).skin.locked);
check('search words: every word must be there', matches({ label: 'Desktop settings', hint: 'icons dock' }, 'desktop dock') && !matches({ label: 'Desktop settings' }, 'notes') && matches({ label: 'x' }, ''));


/* ------------------------------------------------------------------ pure: the desktop's menu */

const look1 = appearanceBox({ list: [{ id: 'harbor', name: 'Harbor', caption: 'Blue' }], inForce: { id: 'harbor', name: 'Harbor', picked: true, mode: 'dark' } });
const tile = (id: string, label: string, shown = true, byDefault = true) => ({ id, label, shown, byDefault });
const ids = (items: DesktopMenuItem[]) => items.map((i) => i.id);
const flat = (items: DesktopMenuItem[]): DesktopMenuItem[] => items.flatMap((i) => [i, ...flat(i.items ?? [])]);
let dm = desktopMenu({ appearance: look1, tiles: [tile('a', 'Alpha'), tile('b', 'Books')], windows: 0 });
check('the menu: Appearance, Desktop settings, All settings, and nothing that does not work now', dm.$axf === DESKTOP_MENU_FRAME && same(ids(dm.items), ['appearance', 'desktop-settings', 'all-settings']), JSON.stringify(ids(dm.items)));
const look1Sub = dm.items[0]!.items!;
check('Appearance\'s submenu picks the skin and the side right there, the ones in force ticked', same(look1Sub.filter((i) => !i.separator).map((i) => [i.id, i.on]), [['skin-default', false], ['skin-harbor', true], ['side-light', false], ['side-dark', true], ['side-system', false]]) && look1Sub.some((i) => i.separator), JSON.stringify(look1Sub));
check('each choice runs the Appearance box\'s own command', look1Sub.filter((i) => !i.separator).every((i) => (i.id.startsWith('skin-') ? i.command === 'amberx.appearance.skin' : i.command === 'amberx.appearance.side')));
check('the label of a skin is its name, and a side says it in plain words', look1Sub.find((i) => i.id === 'skin-harbor')!.label === 'Harbor' && look1Sub.find((i) => i.id === 'side-system')!.label === 'Follow the device');
dm = desktopMenu({ appearance: look1, tiles: [tile('a', 'Alpha'), tile('b', 'Books', false), tile('c', 'Cards', false)], windows: 2 });
check('a hidden icon, a changed desktop and open windows: Show a hidden icon, Put the desktop back, Fit the windows, after a line', same(ids(dm.items), ['appearance', 'desktop-settings', 'all-settings', 'sep-more', 'show-hidden', 'reset', 'fit']), JSON.stringify(ids(dm.items)));
check('Show a hidden icon is a submenu of just the hidden ones', same(dm.items.find((i) => i.id === 'show-hidden')!.items!.map((i) => [i.label, i.command, i.args?.app]), [['Books', 'amberx.tile.show', 'b'], ['Cards', 'amberx.tile.show', 'c']]));
check('Put the desktop back as it was asks first', dm.items.find((i) => i.id === 'reset')!.confirm === DESKTOP_RESET_CONFIRM && dm.items.find((i) => i.id === 'reset')!.command === 'amberx.tiles.reset');
check('every id is unique across the submenus', new Set(flat(dm.items).map((i) => i.id)).size === flat(dm.items).length);
check('every item that is not a submenu or a line is a command', flat(dm.items).every((i) => i.separator || i.items || (typeof i.command === 'string' && i.command.startsWith('amberx.'))));
check('icons out of A to Z order: the desktop differs, and Put it back is offered', desktopChanged([tile('b', 'Books'), tile('a', 'Alpha')]) && ids(desktopMenu({ appearance: look1, tiles: [tile('b', 'Books'), tile('a', 'Alpha')], windows: 0 }).items).includes('reset'));
check('a plugin icon that is off by default is not a change, but it is offered under Show a hidden icon', !desktopChanged([tile('a', 'Alpha'), tile('p', 'Plug', false, false)]) && same(ids(desktopMenu({ appearance: look1, tiles: [tile('a', 'Alpha'), tile('p', 'Plug', false, false)], windows: 0 }).items), ['appearance', 'desktop-settings', 'all-settings', 'sep-more', 'show-hidden']));
check('no skins here: no Appearance submenu to pick from', !ids(desktopMenu({ appearance: appearanceBox(null), tiles: [], windows: 0 }).items).includes('appearance'));
check('no apps, no windows: only the settings', same(ids(desktopMenu({ appearance: look1, tiles: [], windows: 0 }).items), ['appearance', 'desktop-settings', 'all-settings']));

/* ------------------------------------------------------------------ one desktop of one person */

function desktopOf(who: 'owner' | 'user' = 'owner') {
  const data = new Map<string, unknown>();
  const store = (owner: string): ShellStore & { list(o?: { prefix?: string; after?: string }): Promise<{ items: Array<{ path: string }>; next: string }> } => ({
    value: async (rel, fallback = null) => (data.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${owner}|${rel}`))) : fallback),
    set: async (rel, v) => { data.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
    delete: async (rel) => { data.delete(`${owner}|${rel}`); },
    list: async (o = {}) => ({ items: [...data.keys()].filter((k) => k.startsWith(`${owner}|${o.prefix ?? ''}`)).map((k) => ({ path: k.slice(owner.length + 1) })), next: '' }),
  });
  const shell = createAmberxShell({ store });
  const appSettings = createAppSettings({ shell, store, assets, desktop: true });
  const owners: SettingsOwner[] = [];
  let skins: ReturnType<typeof createSkinPreview> | null = null;
  // whose desktop it is: the owner's own, or a user's (who has no say over everybody else's tips)
  let usersSay: 'choice' | 'off' = 'choice';
  const policy = who === 'owner' ? { get: async () => usersSay, set: async (v: 'choice' | 'off') => { usersSay = v; return v; } } : { get: async () => usersSay };
  const pages = createSettingsPages({ shell, settings: appSettings, owners: () => owners, store, skins: () => skins, tips: { who, policy } });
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
check('the page has search and a Back, and no level toolbar', !('levelBar' in p!) && !('levels' in p!) && !('level' in p!) && !!(p as any).search && p!.close.label === 'Back');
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

// Windows: where the buttons of a window sit and how tall its bar is; nothing about where anything opens
check('Windows has the window buttons and bar, and no Where it opens', (() => { const w = p.sections.find((s) => s.label === 'Windows')!; return w.settings.length >= 2 && !w.settings.some((i) => /^desktop\.opens\./.test(i.key) || /where it opens/i.test(i.label)); })());

// no levels: every setting shows; a level saved before is not read and its row is removed
check('every setting of the page shows and none says a level', p.sections.every((sec) => sec.settings.every((i) => !('level' in i) && !('shown' in i))) && !!item('desktop.order'), JSON.stringify(p.sections.flatMap((sec) => sec.settings.filter((i) => 'level' in i || 'shown' in i).map((i) => i.key))));
{
  const ids = A.shell.commands().map((c) => c.id);
  check('there is no level command and no level toolbar command for the desktop settings', !ids.includes('amberx.desktop.settings.level') && !ids.includes('amberx.desktop.settings.levelbar') && !ids.includes('amberx.settings.opens') && !('level' in DESKTOP_SETTINGS_COMMANDS) && !('levelBar' in DESKTOP_SETTINGS_COMMANDS));
  const said = await A.shell.voice('desktop settings level simple');
  check('"desktop settings level simple" picks no level and saves nothing', (said as any).command !== 'amberx.desktop.settings.level' && !A.data.has(`${SHELL_STORE_OWNER}|${RETIRED_DESKTOP_SETTINGS_DOC}`), JSON.stringify(said).slice(0, 200));
  if (!(await page())) await run('amberx.desktop.settings');
  // saved before Dec 31 2026: the page at Simple with its level toolbar hidden
  await run('amberx.desktop.settings.close');
  A.data.set(`${SHELL_STORE_OWNER}|${RETIRED_DESKTOP_SETTINGS_DOC}`, { level: 'simple', levelBar: false });
  await run('amberx.desktop.settings');
  p = (await page())!;
  check('a level and a hidden toolbar saved before break nothing: the page is whole, the order (once Basic) shows, and the row is gone from axHub', !!item('desktop.order') && !('level' in p) && !A.data.has(`${SHELL_STORE_OWNER}|${RETIRED_DESKTOP_SETTINGS_DOC}`));
}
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

// "dark mode" and "use the harbor skin" by voice mean the whole desktop, with an app open on top too: no app is given a look
await run('amberx.open', { app: A.owners[0]!.id });
const topApp = A.owners[0]!.id;
r = await A.shell.voice('dark mode');
look = (await A.pages.place()).screen!.appearance!;
check('"dark mode" by voice, an app on top: the whole desktop goes dark, the app is given nothing', r.ok && (r as any).command === 'amberx.settings.mode' && (r as any).desktop === true && look.side.value === 'dark' && !A.data.has(`apps/${topApp}|settings.json`), JSON.stringify(r).slice(0, 200));
r = await A.shell.voice('use the harbor skin');
look = (await A.pages.place()).screen!.appearance!;
check('"use the harbor skin" by voice: the whole desktop wears it, its side kept', r.ok && (r as any).command === 'amberx.settings.skin' && look.skin.value === 'harbor' && look.side.value === 'dark' && (A.data.get(`${SHELL_STORE_OWNER}|${LOOK_DOC}`) as any)?.skin?.id === 'harbor' && !A.data.has(`apps/${topApp}|settings.json`), JSON.stringify(r).slice(0, 200));
check('no app on this desktop wears a look of its own, and no page of one has Appearance', same(await A.pages.looks(), {}) && (await A.pages.screen(topApp))!.sections.every((x) => x.id !== 'appearance' && x.settings.every((i) => !i.key.startsWith('appearance.'))));
r = await A.shell.voice('use the default skin');
await A.shell.voice('light mode');
await run('amberx.appearance.side', { side: 'system' });
look = (await A.pages.place()).screen!.appearance!;
check('"use the default skin" and back to follow the device: the pick is gone again', r.ok && look.skin.value === 'default' && look.side.value === 'system' && !(A.data.get(`${SHELL_STORE_OWNER}|${LOOK_DOC}`) as any)?.skin, `${String(look.skin.value)} ${String(look.side.value)}`);
await run('amberx.window.close', { app: topApp });

/* ------------------------------------------------------------------ the desktop's menu, live */

{
  await A.shell.run('amberx.tiles.reset');
  let m = await A.pages.desktopMenu();
  check('live: nothing hidden, nothing changed, no window: the look of the icons and the wallpaper, then the settings and the tips, then the way out (in the app)', same(ids(m.items), ['appearance', 'icon-size', 'icon-names', 'wallpaper', 'desktop-settings', 'all-settings', 'tips', 'sep-leave', 'leave']), JSON.stringify(ids(m.items)));
  await A.shell.run('amberx.tile.hide', { app: 'mail' });
  await A.shell.run('amberx.open', { app: 'notes' });
  m = await A.pages.desktopMenu();
  check('live: a hidden icon and an open window bring their items', same(ids(m.items), ['appearance', 'icon-size', 'icon-names', 'wallpaper', 'desktop-settings', 'all-settings', 'tips', 'sep-more', 'show-hidden', 'reset', 'fit', 'sep-leave', 'leave']), JSON.stringify(ids(m.items)));
  const known = new Map(A.shell.commands().map((c) => [c.id, c]));
  check('live: every item is a command this desktop has, with an address and words to say it by voice', flat(m.items).every((i) => i.separator || i.items || (known.has(i.command!) && !!known.get(i.command!)!.address && known.get(i.command!)!.phrases.length > 0)), flat(m.items).filter((i) => i.command && !known.has(i.command)).map((i) => i.command).join(','));
  const pick = (id: string) => flat(m.items).find((i) => i.id === id)!;
  let rr = await A.shell.run(pick('side-dark').command!, pick('side-dark').args);
  m = await A.pages.desktopMenu();
  check('live: Dark from the menu wears the dark side, and the menu ticks it', rr.ok && pick('side-dark').on === true && pick('side-system').on === false, JSON.stringify(rr).slice(0, 200));
  rr = await A.shell.run(pick('skin-harbor').command!, pick('skin-harbor').args);
  m = await A.pages.desktopMenu();
  check('live: a skin from the menu is worn, its side kept', rr.ok && pick('skin-harbor').on === true && pick('side-dark').on === true);
  rr = await A.shell.run(pick('show-mail').command!, pick('show-mail').args);
  m = await A.pages.desktopMenu();
  check('live: showing the hidden icon takes Show a hidden icon away', rr.ok && !ids(m.items).includes('show-hidden') && (await A.shell.desktop()).tiles.some((t) => t.id === 'mail'));
  rr = await A.shell.run(pick('fit').command!, pick('fit').args);
  check('live: Fit the windows runs', rr.ok, JSON.stringify(rr).slice(0, 200));
  await A.shell.run('amberx.tile.first', { app: 'zebra' });
  m = await A.pages.desktopMenu();
  check('live: icons moved out of A to Z order bring Put the desktop back', ids(m.items).includes('reset'));
  rr = await A.shell.run(pick('reset').command!, { ...pick('reset').args, confirm: true });
  m = await A.pages.desktopMenu();
  check('live: Put the desktop back as it was, then it is no longer offered', rr.ok && !ids(m.items).includes('reset'));
  rr = await A.shell.voice('fit the windows');
  check('live: by voice each item is the command it already has ("fit the windows")', rr.ok && (rr as any).command === 'amberx.windows.fit', JSON.stringify(rr).slice(0, 200));
  await A.shell.run('amberx.window.minimize', { app: 'notes' });
  check('live: with every window put away, Fit the windows is not offered', !ids((await A.pages.desktopMenu()).items).includes('fit'));
  await A.shell.run('amberx.window.close', { app: 'notes' });
  await A.shell.run('amberx.appearance.skin', { skin: 'default' });
  await A.shell.run('amberx.appearance.side', { side: 'system' });
}

/* ------------------------------------------------------------------ a second person keeps their own */

const B = desktopOf('user');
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

// what only the owner may set is decided by whose desktop it is, never by a level (Tips for users was Administrator)
{
  if (!(await page())) await run('amberx.desktop.settings');
  const mine = (await page())!.sections.flatMap((x) => x.settings as any[]);
  const theirs = (await B.pages.desktop())!.sections.flatMap((x) => x.settings as any[]);
  check('the owner has Tips for users on his page, with no level on it', mine.some((i) => i.key === 'desktop.desktop.tips.users' && !('level' in i) && !('shown' in i)), mine.map((i) => i.key).join(' '));
  check('a second user does not see it, and has their own tips switch', !theirs.some((i) => /tips\.users/.test(i.key) || /tips for users/i.test(i.label)) && theirs.some((i) => i.key === 'desktop.desktop.tips'), theirs.map((i) => i.key).join(' '));
  const tried = await B.shell.run('amberx.tips.users', { users: 'off' });
  check('and cannot change it: their desktop has no such command, by a press or by voice', !tried.ok && !B.shell.commands().some((c) => c.id === 'amberx.tips.users') && (await B.shell.voice('turn tips for users off') as any).command !== 'amberx.tips.users' && A.shell.commands().some((c) => c.id === 'amberx.tips.users'));
}
const bm = await B.pages.desktopMenu();
check('a second user\'s menu is their own: the first one\'s hidden icon is not in it', !flat(bm.items).some((i) => i.id === 'show-notes') && flat(bm.items).find((i) => i.id === 'side-dark')?.on === true);
console.log(`desktop-settings: ${passed} passed, ${failed} failed`);
if (failed) (globalThis as any).process.exit(1);
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
