/**
 * desktop-look@1 and desk-look@1: where a window's buttons sit, how tall its bar is, the desktop's icons (size and
 * names) and the wallpaper, each person's own.
 *
 *   npx -y tsx framework/core/desktop-look.test.ts
 *
 * Pure: what is kept and how it is read back, the settings it adds to Desktop settings (Windows, Desktop, Wallpaper),
 * the desktop's menu items, a wallpaper as it shows (a picture that is gone shows the look's own and says so). Live:
 * every command by its args and by voice, kept as one row on axHub (none at the defaults), pictures from the person's
 * own files through the file store's commands (a fresh link, kept until shortly before it runs out), a picture that
 * left, the dark side's own wallpaper, Edit this (edit mode on with a piece picked) and a second person's look their own.
 */
import { DESKTOP_ADDRESS } from './amberx-desktop';
import { createAppSettings } from './amberx-settings';
import { SHELL_STORE_OWNER, createAmberxShell, type ShellStore } from './amberx-shell';
import {
  DESK_ICON_SIZES, DESK_LOOK_DEFAULTS, DESK_LOOK_DOC, WALL_DEFAULT, deskLookDiff, iconLookSettings, normalizeDeskLook, normalizePicture, normalizeWall,
  shownWall, wallOn, wallpaperSettings, windowLookSettings, type DeskLook, type DeskLookAt, type DeskLookState, type DeskLookView,
} from './desktop-look';
import { DESKTOP_SETTINGS_COMMANDS, desktopMenu, appearanceBox, desktopSettingAddress, desktopSettingsButton, desktopSettingsScreen, type DesktopMenuItem, type DesktopSettingsScreen } from './desktop-settings';
import { createSettingsPages, type SettingsOwner } from './settings-page';
import type { SettingsItem } from './amberx-settings';

async function main() {
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const flat = (items: DesktopMenuItem[]): DesktopMenuItem[] => items.flatMap((i) => [i, ...flat(i.items ?? [])]);
const PIC_A = 'a1b2c3d4e5f6g7h8i9j0k1';
const PIC_B = 'z9y8x7w6v5u4t3s2r1q0p9';

/* ------------------------------------------------------------------ pure: what is kept */

const d0 = normalizeDeskLook(null);
check('nothing kept = as it starts: buttons on the left, medium bar, medium icons with names, the look\'s own wallpaper for both', same(d0, DESK_LOOK_DEFAULTS) && d0.buttons === 'left' && d0.bar === 'medium' && d0.icons === 'medium' && d0.names && d0.wall.kind === 'look' && d0.dark === null);
check('anything unknown is its default', same(normalizeDeskLook({ buttons: 'top', bar: 9, icons: 'huge', names: 'no', wall: { kind: 'video', color: 'pink', fit: 'stretch', dim: 'max' }, dark: 'x' }), DESK_LOOK_DEFAULTS));
check('a picture wallpaper without a picture is the look\'s own', normalizeWall({ kind: 'picture' }).kind === 'look' && normalizeWall({ kind: 'picture', picture: { owner: 'apps/photos', id: 'bad id!' } }).kind === 'look');
check('a picture is named by its owner (an app\'s or a plugin\'s files) and id, never a path', !!normalizePicture({ owner: 'apps/photos', id: PIC_A, name: 'Beach.jpg' }) && !normalizePicture({ owner: '../etc', id: PIC_A }) && !normalizePicture({ owner: 'shared/files', id: PIC_A }) && normalizePicture({ owner: 'plugins/x', id: PIC_A })!.name === 'Picture');
check('the defaults keep no row; a change keeps only what differs', same(deskLookDiff(d0), {}) && same(deskLookDiff({ ...d0, bar: 'large', names: false }), { bar: 'large', names: false }));
check('a wallpaper keeps only what differs from the look\'s own', same(deskLookDiff({ ...d0, wall: { ...WALL_DEFAULT, kind: 'color', color: 'info' } }), { wall: { kind: 'color', color: 'info' } }));
check('a dark one of its own is kept even while it is the same', same(deskLookDiff({ ...d0, dark: { ...WALL_DEFAULT } }), { dark: {} }) && normalizeDeskLook({ dark: {} }).dark !== null);
const split: DeskLook = { ...d0, wall: { ...WALL_DEFAULT, kind: 'gradient', gradient: 'sea' }, dark: { ...WALL_DEFAULT, kind: 'color', color: 'bg' } };
check('the side worn: the dark one where there is one, else the one for both', wallOn(split, 'dark').kind === 'color' && wallOn(split, 'light').kind === 'gradient' && wallOn(d0, 'dark') === d0.wall);
const picWall = { ...WALL_DEFAULT, kind: 'picture' as const, picture: { owner: 'apps/photos', id: PIC_A, name: 'Beach' } };
check('a picture shows from its link', shownWall(picWall, { url: '/api/files/t' }).url === '/api/files/t' && shownWall(picWall, { url: '/api/files/t' }).kind === 'picture');
check('a picture that cannot be shown: the look\'s own, and why', (() => { const s = shownWall(picWall, { gone: 'gone' }); return s.kind === 'look' && s.gone === 'gone' && !s.url; })());

/* ------------------------------------------------------------------ pure: the settings */

const at: DeskLookAt = { setting: desktopSettingAddress, button: desktopSettingsButton, base: (key, level, section) => ({ key: `desktop.${key}`, level, shown: true, address: desktopSettingAddress(key), part: `settings-page:amberx.app-settings#desktop-${section}.${key}` }) };
const win = windowLookSettings(d0, at);
check('Windows: where Close, Minimize and Maximize sit (left or right), then the bar (small, medium, large)', same(win.map((s) => [s.key, s.kind, (s.options ?? []).map((o) => o.id)]), [['desktop.window.buttons', 'segmented', ['left', 'right']], ['desktop.window.bar', 'segmented', ['small', 'medium', 'large']]]));
check('each choice runs its command with its value, the one in force marked', win[0]!.options!.find((o) => o.on)!.id === 'left' && win[0]!.options![1]!.command === 'amberx.window.buttons' && same(win[0]!.options![1]!.args, { side: 'right' }) && same(win[1]!.options![2]!.args, { size: 'large' }));
check('every setting has a plain name, a level (Simple for these), an address and a part', [...win, ...iconLookSettings(d0, at)].every((s) => /^[A-Z]/.test(s.label) && s.level && s.address.startsWith(`${DESKTOP_ADDRESS}/dialog:desktop-settings/setting:`) && s.part.includes('#desktop-')));
const changedBar = windowLookSettings({ ...d0, bar: 'large', buttons: 'right' }, at) as unknown as Array<{ changed: boolean; default: string; reset?: { args: unknown } }>;
check('a changed one says what its default is and has its Reset', changedBar[0]!.changed && changedBar[0]!.default === 'On the left' && same(changedBar[0]!.reset?.args, { side: 'left' }) && changedBar[1]!.default === 'Medium' && same(changedBar[1]!.reset?.args, { size: 'medium' }));
const icons = iconLookSettings(d0, at);
check('Desktop: icon size (small, medium, large, extra large) and the names under them', same(icons.map((s) => s.key), ['desktop.desktop.icons', 'desktop.desktop.names']) && same(icons[0]!.options!.map((o) => o.label), ['Small', 'Medium', 'Large', 'Extra large']) && icons[1]!.kind === 'switch' && icons[1]!.value === true && same(icons[1]!.flip!.args, { on: false }));
const ws = (p: DeskLook, o: Partial<DeskLookState> = {}): SettingsItem[] => wallpaperSettings({ prefs: p, pictures: [], gone: {}, ...o }, at);
const keysOf = (l: SettingsItem[]) => l.map((s) => s.key);
check('Wallpaper as it starts: a preview, the kind, a different one for dark, put it back', same(keysOf(ws(d0)), ['desktop.wall.preview', 'desktop.wall.kind', 'desktop.wall.split', 'desktop.wall.reset']));
check('the kinds: the look\'s own, a colour, a gradient, a picture', same(ws(d0)[1]!.options!.map((o) => o.label), ['The look\'s own', 'A colour', 'A gradient', 'A picture']));
check('a colour: which of the look\'s colours, and how dim', same(keysOf(ws({ ...d0, wall: { ...WALL_DEFAULT, kind: 'color' } })).slice(1, 4), ['desktop.wall.kind', 'desktop.wall.color', 'desktop.wall.dim']));
check('a gradient: which one, and how dim', same(keysOf(ws({ ...d0, wall: { ...WALL_DEFAULT, kind: 'gradient' } })).slice(2, 4), ['desktop.wall.gradient', 'desktop.wall.dim']));
const pics = [{ owner: 'apps/photos', id: PIC_A, name: 'Beach' }, { owner: 'plugins/camera', id: PIC_B, name: 'Hills' }];
const pw = ws({ ...d0, wall: picWall }, { pictures: pics });
check('a picture: which one (from the person\'s files), how it fills the screen, how dim', same(keysOf(pw).slice(2, 5), ['desktop.wall.picture', 'desktop.wall.fit', 'desktop.wall.dim']) && same(pw[2]!.options!.map((o) => [o.label, o.on, o.args]), [['Beach', true, { kind: 'picture', owner: 'apps/photos', picture: PIC_A }], ['Hills', false, { kind: 'picture', owner: 'plugins/camera', picture: PIC_B }]]));
check('the fits: fill, fit, centre', same(pw[3]!.options!.map((o) => o.id), ['fill', 'fit', 'center']));
const none = ws(normalizeDeskLook({ wall: { kind: 'picture' } }));
check('(a saved picture wallpaper with no picture reads as the look\'s own)', none[1]!.value === 'look');
const nothing = wallpaperSettings({ prefs: { ...d0 }, pictures: [], gone: {} }, at);
check('nothing in the file store: no dead picture choice is offered until A picture is picked', !keysOf(nothing).includes('desktop.wall.picture'));
const sp = ws(split);
check('a different one for dark: light first, then the switch, then the dark one\'s own', same(keysOf(sp), ['desktop.wall.preview', 'desktop.wall.kind', 'desktop.wall.gradient', 'desktop.wall.dim', 'desktop.wall.split', 'desktop.wall.dark.kind', 'desktop.wall.dark.color', 'desktop.wall.dark.dim', 'desktop.wall.reset']) && /\(light\)$/.test(sp[1]!.label) && /\(dark\)$/.test(sp[5]!.label) && same(sp[5]!.options![0]!.args, { side: 'dark', kind: 'look' }) && sp[5]!.options![0]!.command === 'amberx.wallpaper.dark');
check('a side whose picture is gone says so where it is picked', /no longer/.test(ws({ ...d0, wall: picWall }, { pictures: [], gone: { light: 'It is no longer in your files.' } })[1]!.hint));
check('put the wallpaper back asks first', (ws(d0).at(-1) as unknown as { action: { confirm?: string } }).action.confirm?.startsWith('Put the wallpaper back'));

const levels = [{ id: 'simple', label: 'Simple', hint: '' }, { id: 'basic', label: 'Basic', hint: '' }, { id: 'developer', label: 'Developer', hint: '' }, { id: 'administrator', label: 'Administrator', hint: '' }] as const;
const page = desktopSettingsScreen({ tiles: [], opens: [], level: 'basic', levelBar: true, look: { prefs: d0, pictures: [], gone: {} } }, levels as unknown as Array<{ id: 'simple'; label: string; hint: string }>);
check('Desktop settings: Desktop, Wallpaper, Dock, Windows', same(page.sections.map((s) => s.label), ['Desktop', 'Wallpaper', 'Dock', 'Windows']));
check('Desktop starts with the icon size and names; Windows with the buttons and the bar', same(page.sections[0]!.settings.slice(0, 2).map((s) => s.key), ['desktop.desktop.icons', 'desktop.desktop.names']) && same(page.sections[3]!.settings.map((s) => s.key), ['desktop.window.buttons', 'desktop.window.bar']));

const menu = desktopMenu({ appearance: appearanceBox(null), tiles: [], windows: 0, look: { icons: 'large', names: true } });
check('the desktop\'s menu: Icon size (the one in force ticked), Names under the icons, Wallpaper…', same(menu.items.slice(0, 3).map((i) => i.id), ['icon-size', 'icon-names', 'wallpaper']) && same(menu.items[0]!.items!.map((i) => [i.id, i.on]), DESK_ICON_SIZES.map((s) => [`icons-${s}`, s === 'large'])) && menu.items[1]!.toggle && menu.items[1]!.on === true && menu.items[2]!.command === 'amberx.wallpaper.settings');
check('menu ids stay unique across its submenus', new Set(flat(menu.items).map((i) => i.id)).size === flat(menu.items).length);

/* ------------------------------------------------------------------ live: one person's desktop */

function deskOf(o: { files?: boolean } = {}) {
  const data = new Map<string, unknown>();
  const store = (owner: string): ShellStore & { list(o?: { prefix?: string }): Promise<{ items: Array<{ path: string }>; next: string }> } => ({
    value: async (rel, fallback = null) => (data.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${owner}|${rel}`))) : fallback),
    set: async (rel, v) => { data.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
    delete: async (rel) => { data.delete(`${owner}|${rel}`); },
    list: async (o2 = {}) => ({ items: [...data.keys()].filter((k) => k.startsWith(`${owner}|${o2.prefix ?? ''}`)).map((k) => ({ path: k.slice(owner.length + 1) })), next: '' }),
  });
  const shell = createAmberxShell({ store });
  const appSettings = createAppSettings({ shell, store });
  const owners: SettingsOwner[] = [];
  const pages = createSettingsPages({ shell, settings: appSettings, owners: () => owners, store });
  const add = (id: string, label: string) => { shell.install({ id, label, kind: 'app' }); owners.push({ id, label, kind: 'app', manifest: { noSettings: `${label} has nothing to choose.` } }); };
  const row = () => data.get(`${SHELL_STORE_OWNER}|${DESK_LOOK_DOC}`) as Record<string, unknown> | undefined;
  // the file store's own commands, as the person asking (amberx-files@1): what the look reads its pictures through
  // (Hills' links are short: they are never kept, so a picture that leaves is seen at once)
  const files: Record<string, Array<{ id: string; name: string; kind: string; state: string; versions: string[]; short?: boolean }>> = {
    'apps/photos': [{ id: PIC_A, name: 'Beach.jpg', kind: 'image', state: 'ready', versions: ['small', 'large'] }, { id: 'n0t1m4g3n0t1m4g3n0t1', name: 'Notes.pdf', kind: 'document', state: 'ready', versions: [] }, { id: 'up10ad1ngup10ad1ngup', name: 'Half.jpg', kind: 'image', state: 'uploading', versions: [] }],
    'apps/notes': [{ id: PIC_B, name: 'Hills.png', kind: 'image', state: 'ready', versions: [], short: true }],
  };
  let links = 0;
  if (o.files !== false) {
    const ok = shell.extend([
      { id: 'files.list', label: 'List files', group: 'Files', address: `${DESKTOP_ADDRESS}/function:files-list`, phrases: [], run: async (args) => ({ files: files[String(args.owner)] ?? [] }) },
      {
        id: 'files.link', label: 'Link', group: 'Files', address: `${DESKTOP_ADDRESS}/function:files-link`, phrases: [],
        run: async (args) => {
          const f = (files[String(args.owner)] ?? []).find((x) => x.id === args.id);
          if (!f) throw Object.assign(new Error('There is no such file here.'), { code: 'not_available' });
          if (args.version && !f.versions.includes(String(args.version))) throw Object.assign(new Error('no large version'), { code: 'not_available' });
          links++;
          return { url: `/api/files/tok-${f.id}-${links}${args.version ? `?v=${args.version}` : ''}`, expires: Math.floor(Date.now() / 1000) + (f.short ? 60 : Number(args.seconds ?? 300)) };
        },
      },
    ]);
    if (!ok.ok) throw new Error(ok.message);
  }
  return { shell, pages, add, row, data, files, links: () => links };
}

const A = deskOf();
A.add('photos', 'Photos');
A.add('notes', 'Notes');
const run = (id: string, args: Record<string, unknown> = {}) => A.shell.run(id, args);
const look = async () => (await A.pages.deskLook()) as DeskLookView;

let v = await look();
check('as it starts: the look\'s own wallpaper on both sides, and no row on axHub', v.walls.light.kind === 'look' && v.walls.dark.kind === 'look' && A.row() === undefined && same(v.prefs, DESK_LOOK_DEFAULTS));
let r = await run('amberx.window.buttons', { side: 'right' });
check('the buttons go to the right, kept as one row on axHub, and the answer has the look as it is now', r.ok && same(A.row(), { $axf: 'desk-look@1', buttons: 'right' }) && (r as unknown as { deskLook: DeskLookView }).deskLook.prefs.buttons === 'right');
r = await A.shell.voice('put the window buttons on the left');
check('by voice: "put the window buttons on the left" (back to the default: no row)', r.ok && r.command === 'amberx.window.buttons' && (await look()).prefs.buttons === 'left' && A.row() === undefined);
r = await A.shell.voice('move the close button to the right');
check('by voice: "move the close button to the right"', r.ok && (await look()).prefs.buttons === 'right');
r = await A.shell.voice('make the window bar large');
check('by voice: "make the window bar large"', r.ok && r.command === 'amberx.window.bar' && (await look()).prefs.bar === 'large');
r = await A.shell.voice('title bar slim');
check('in other words: "title bar slim" is small', r.ok && (await look()).prefs.bar === 'small');
r = await A.shell.voice('window bar gigantic');
check('a size it does not know says the three it has', !r.ok && r.code === 'invalid' && /Small, Medium, Large/.test(r.message));
r = await A.shell.voice('make the desktop icons extra large');
check('by voice: "make the desktop icons extra large" (not the dock\'s, not light or dark)', r.ok && r.command === 'amberx.desktop.icons' && (await look()).prefs.icons === 'xlarge');
r = await A.shell.voice('desktop icons small');
check('"desktop icons small"', r.ok && (await look()).prefs.icons === 'small');
r = await A.shell.voice('hide icon names');
check('"hide icon names"', r.ok && r.command === 'amberx.desktop.names' && (await look()).prefs.names === false);
r = await A.shell.voice('show the icon names');
check('"show the icon names"', r.ok && (await look()).prefs.names === true);
check('the dock\'s own phrase still means the dock: "make the dock icons small"', (await A.shell.voice('make the dock icons small')).command === 'amberx.dock.size');

r = await A.shell.voice('wallpaper blue');
check('a hue is not promised (every skin has its own): "wallpaper blue" names the look\'s colours instead', !r.ok && /Accent, Cool, Fresh, Warm, Bold, Soft, Plain/.test(r.message), String(r.message));
r = await A.shell.voice('wallpaper cool');
v = await look();
check('"wallpaper cool": the look\'s cool colour (a token, never a value)', r.ok && r.command === 'amberx.wallpaper' && v.prefs.wall.kind === 'color' && v.prefs.wall.color === 'info' && v.walls.dark.color === 'info');
r = await A.shell.voice('set the wallpaper to the sea gradient');
check('"set the wallpaper to the sea gradient"', r.ok && (await look()).prefs.wall.kind === 'gradient' && (await look()).prefs.wall.gradient === 'sea');
// A colour or A gradient pressed (no colour, no gradient named): the one it had, never a refusal that lists the choices
r = await A.shell.run('amberx.wallpaper', { kind: 'color' });
check('A colour pressed with nothing named picks the colour it had', r.ok && (await look()).prefs.wall.kind === 'color' && (await look()).prefs.wall.color === 'info', String(r.message));
r = await A.shell.run('amberx.wallpaper', { kind: 'gradient' });
check('A gradient pressed with nothing named picks the gradient it had', r.ok && (await look()).prefs.wall.kind === 'gradient' && (await look()).prefs.wall.gradient === 'sea', String(r.message));
r = await A.shell.voice('dim the wallpaper a lot');
check('"dim the wallpaper a lot"', r.ok && r.command === 'amberx.wallpaper.dim' && (await look()).prefs.wall.dim === 'strong');
r = await A.shell.voice('wallpaper fit the screen');
check('fitting is for a picture: said plainly for a gradient', !r.ok && /picture/.test(r.message));
r = await run('amberx.wallpaper.pictures');
check('the pictures it offers: the person\'s own images that are ready, from every app on their desktop, A to Z (no document, nothing half uploaded)', r.ok && same(((r as unknown as { pictures: Array<{ name: string; owner: string }> }).pictures).map((p) => [p.name, p.owner]), [['Beach.jpg', 'apps/photos'], ['Hills.png', 'apps/notes']]));
r = await A.shell.voice('wallpaper picture beach');
v = await look();
check('"wallpaper picture beach": the picture by its name, shown from its large version\'s link', r.ok && v.prefs.wall.kind === 'picture' && v.prefs.wall.picture?.id === PIC_A && v.walls.light.kind === 'picture' && /tok-.*\?v=large$/.test(v.walls.light.url ?? ''));
const firstUrl = v.walls.light.url;
v = await look();
check('the link is kept while it is good: the wallpaper does not load again on every draw', v.walls.light.url === firstUrl && A.links() === 1);
r = await run('amberx.wallpaper', { kind: 'picture', owner: 'apps/notes', picture: PIC_B });
v = await look();
check('a picture with no large version shows from the picture itself', r.ok && v.prefs.wall.picture?.id === PIC_B && /tok-z9/.test(v.walls.light.url ?? '') && !/\?v=/.test(v.walls.light.url ?? ''));
r = await run('amberx.wallpaper', { kind: 'picture', owner: 'apps/notes', picture: 'notthereatallnotthere' });
check('a picture that is not theirs is refused, nothing changed', !r.ok && (await look()).prefs.wall.picture?.id === PIC_B);
r = await A.shell.voice('wallpaper picture moon');
check('a picture it cannot find says which ones there are', !r.ok && /Beach\.jpg, Hills\.png/.test(r.message));
r = await A.shell.voice('centre the wallpaper');
check('"centre the wallpaper"', r.ok && (await look()).prefs.wall.fit === 'center');
A.files['apps/notes'] = [];
const B0 = await look();
check('the picture left their files: the look\'s own shows, and says why and what to do', B0.walls.light.kind === 'look' && !B0.walls.light.url && /no longer in your files.*Pick another picture/.test(B0.walls.light.gone ?? '') && B0.prefs.wall.picture?.id === PIC_B, JSON.stringify(B0.walls.light));

// the dark side
r = await A.shell.voice('use a different wallpaper for dark');
v = await look();
check('"use a different wallpaper for dark": the dark side gets its own (the same to start with)', r.ok && r.command === 'amberx.wallpaper.split' && v.prefs.dark !== null && v.prefs.dark.kind === v.prefs.wall.kind);
r = await A.shell.voice('dark wallpaper plain');
v = await look();
check('"dark wallpaper plain": only the dark one changes', r.ok && r.command === 'amberx.wallpaper.dark' && v.prefs.dark?.kind === 'color' && v.prefs.dark?.color === 'bg' && v.prefs.wall.kind === 'picture' && v.walls.dark.color === 'bg');
r = await A.shell.voice('the same wallpaper for light and dark');
check('"the same wallpaper for light and dark"', r.ok && (await look()).prefs.dark === null);
r = await A.shell.voice('put the wallpaper back');
check('"put the wallpaper back": the look\'s own, both sides, and the rest stays', r.ok && (await look()).prefs.wall.kind === 'look' && (await look()).prefs.icons === 'small');

// in Desktop settings
r = await A.shell.voice('wallpaper settings');
const ds = (await A.pages.desktop()) as DesktopSettingsScreen | null;
check('"wallpaper settings" opens Desktop settings, the keyboard on the kind in force', r.ok && !!ds && ds.sections.some((s) => s.label === 'Wallpaper') && /button:wall-kind-look$/.test(String((r as { focus?: string }).focus)));
const item = (key: string) => ds!.sections.flatMap((s) => s.settings as unknown as Array<Record<string, any>>).find((i) => i.key === key);
check('there: icon size and names, the window\'s buttons and bar, the wallpaper', ['desktop.desktop.icons', 'desktop.desktop.names', 'desktop.window.buttons', 'desktop.window.bar', 'desktop.wall.kind'].every((k) => !!item(k)) && item('desktop.desktop.icons')!.value === 'small' && item('desktop.desktop.icons')!.changed === true);
const pick = item('desktop.wall.kind')!.options.find((o: { id: string }) => o.id === 'picture');
r = await run(pick.command, pick.args);
check('A picture with nothing named: the first of the person\'s pictures, A to Z, and the list to change it', r.ok && (await look()).prefs.wall.kind === 'picture' && (await look()).prefs.wall.picture?.id === PIC_A);
const dsAfter = (await A.pages.desktop()) as DesktopSettingsScreen;
check('the page lists the person\'s pictures to pick from', dsAfter.sections.find((s) => s.label === 'Wallpaper')!.settings.some((s) => s.key === 'desktop.wall.picture' && (s.kind === 'select' || s.kind === 'info')));
await run(`amberx.${DESKTOP_SETTINGS_COMMANDS.close}`);
const dm = await A.pages.desktopMenu();
check('the desktop\'s menu has Icon size with Small ticked', dm.items.find((i) => i.id === 'icon-size')!.items!.find((i) => i.on)!.id === 'icons-small');

// a second person, and a host with no file store
const B = deskOf({ files: false });
B.add('notes', 'Notes');
check('a second person\'s look is their own', (await B.pages.deskLook()).prefs.icons === 'medium' && (await B.pages.deskLook()).prefs.buttons === 'left');
r = await B.shell.voice('wallpaper picture beach');
check('no file store here: a picture is not available, said plainly', !r.ok && r.code === 'not_available' && /No picture/.test(r.message));
r = await B.shell.run('amberx.wallpaper.pictures');
check('…and the list of pictures says there is no file store', !r.ok && /no file store/.test(r.message));
const sawPic = await A.pages.deskLook({ noPictures: true });
check('while somebody only looks at a desktop, a picture wallpaper is not handed on', sawPic.walls.light.url === undefined);

console.log(`desktop-look: ${passed} passed, ${failed} failed`);
if (failed) (globalThis as any).process.exitCode = 1;
}
void main();
