/**
 * Every app on the AmberX shell has a settings screen of its own, and what it picks is saved on axHub
 * (amberx-app-settings@1).
 *
 *   npx -y tsx framework/core/amberx-settings.test.ts
 *
 * Fails when:
 *   - an installed app has no settings screen, or it is not the default settings interface: Appearance (a skin
 *     dropdown and light or dark, nothing else), Notifications, About, Reset (an app opened on its own)
 *   - on the desktop (`desktop: true`) an app's settings show Appearance, an app wears a look of its own, a look it
 *     was given before is deleted (by the page, by voice or by Reset), or "dark mode" and "use the * skin" by voice
 *     are anything but the whole desktop's
 *   - Notifications is not made from the types the app's manifest lists, a type added later does not show up by
 *     itself, or a switch is kept anywhere but the app's own notification store
 *   - About does not say the app's name, version and build number
 *   - Reset changes anything before it was confirmed, or leaves a setting off its default after
 *   - the screen has no level toolbar (Simple / Basic / Developer / Administrator), or a setting does not show from
 *     its level up
 *   - something on the screen is not a registered command with an address and words to say, or cannot be done by voice
 *   - one app's pick changes another app
 *   - a setting is saved anywhere but Postgres on axHub, under `apps/<app>`: a default has no row, and the database
 *     is sent nothing but its own statements
 *   - what was saved is not what a restarted shell reads
 *   - uninstalling an app leaves a settings row, a notification store, or an open settings screen, behind
 *   - an app with a skin of its own is not drawn with it in its own window only
 *
 * Postgres here is a stand-in that knows the statements of `AMBERX_SQL` this needs and refuses any other.
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import { APP_FRAME, SETTINGS_OPEN_COMMAND, createAppRegistry, type AppManifest } from './amberx-apps';
import { AMBERX_DB_SCHEMA, AMBERX_SQL, DB_FRAME, DB_SETTINGS_PATH, createAmberxDb, type AmberxSql } from './amberx-db';
import { standInWalls } from './amberx-db-standin';
import { windowAddress } from './amberx-desktop';
import { LOOK_ASSET_TYPES, STARTER_SKIN, lookCss, shellLook, skinShips, windowScope, type LookAsset, type LookAssets } from './amberx-look';
import {
  APP_NOTIFICATIONS_DOC, APP_SETTINGS_ASSET, APP_SETTINGS_DOC, APP_SETTINGS_EVENT, APP_SETTINGS_FRAME, APP_SETTINGS_LEVEL, APP_SETTING_KEYS, PRESET_SKINS, SETTINGS_COMMANDS,
  appSettingsOwner, appSettingsScreen, createAppSettings, settingAddress, settingsAddress, type AppSettingsScreen, type SettingsItem,
} from './amberx-settings';
import { createAmberxShell } from './amberx-shell';
import { DEFAULT_SKIN_OPTION } from './engines/default-settings.mjs';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = (name: string): Promise<any> => import(/* @vite-ignore */ `node:${name}`);

// one async function: a .ts file with no module package around it may not await at the top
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

/* ------------------------------------------------------------------ the assets a look is made of (read only) */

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

/* ------------------------------------------------------------------ Postgres (a stand-in that knows only these statements) */

function postgres() {
  const settings = new Map<string, unknown>();
  const docs = new Map<string, unknown>();
  const written: string[] = [];
  const sent: Array<{ name: string; owner: string }> = [];
  const names = new Map<string, string>(Object.entries(AMBERX_SQL).map(([k, v]) => [v, k]));
  const k = (...parts: unknown[]) => parts.map(String).join('\u0000');
  const of = (m: Map<string, unknown>, owner: unknown) => [...m.keys()].filter((x) => x.split('\u0000')[0] === owner).sort();
  const ownerOf = (x: string) => x.split('\u0000')[0] ?? '';
  const inner = {
    async query(text: string, params: unknown[] = []) {
      if (AMBERX_DB_SCHEMA.includes(text)) return { rows: [] };
      const name = names.get(text);
      if (!name) throw new Error(`not a statement of ${DB_FRAME}: ${text}`);
      if (params.some((p) => p !== null && typeof p !== 'string')) throw new Error('every parameter is text');
      const [owner = '', a = '', b = ''] = params as string[];
      sent.push({ name, owner });
      switch (name) {
        case 'settingsAll': return { rows: of(settings, owner).map((x) => ({ key: x.split('\u0000')[1], value: settings.get(x) })) };
        case 'settingsReplace': { for (const x of of(settings, owner)) settings.delete(x); for (const [key, v] of Object.entries(JSON.parse(a))) settings.set(k(owner, key), v); return { rows: [] }; }
        case 'settingsClear': for (const x of of(settings, owner)) settings.delete(x); return { rows: [] };
        case 'docGet': return { rows: docs.has(k(owner, a)) ? [{ data: docs.get(k(owner, a)) }] : [] };
        case 'docPut': docs.set(k(owner, a), JSON.parse(b)); written.push(k(owner, a)); return { rows: [] };
        case 'docDelete': docs.delete(k(owner, a)); return { rows: [] };
        default: throw new Error(`the settings have no business sending ${name}`);
      }
    },
  };
  const sql: AmberxSql = standInWalls(inner);
  return {
    sql, sent,
    /** every settings row: [owner, key, value] */
    settings: () => [...settings.keys()].sort().map((x) => [...x.split('\u0000'), settings.get(x)]),
    docOwners: () => [...new Set([...docs.keys()].map(ownerOf))].sort(),
    /** every doc: [owner, name, data] */
    docs: () => [...docs.keys()].sort().map((x) => [...x.split('\u0000'), docs.get(x)]),
    /** every doc ever written: [owner, name] */
    docNames: () => written.map((x) => x.split('\u0000')),
  };
}

/* ------------------------------------------------------------------ a shell with two apps */

const pg = postgres();
const db = createAmberxDb({ sql: pg.sql });
const shell = createAmberxShell({ db });
// two presets, so a pick can be told from the default: the starter and one more skin the framework ships
const PRESETS = [STARTER_SKIN, 'clinic'];
// what an app's manifest says is asked every time: a notification type added later is there with no build
const manifests = new Map<string, Record<string, unknown>>();
const settings = createAppSettings({ shell, assets, presets: PRESETS, info: (id) => manifests.get(id) ?? null, build: () => '0123456789abcdef0123456789abcdef01234567' });
const NOTES_TYPES = [{ id: 'reminder', label: 'Reminders', hint: 'A note that is due.' }, { id: 'shared', label: 'Shared with me', default: false }];
manifests.set('notes', { name: 'Notes', version: '2.4.1', build: '318', notifications: NOTES_TYPES });
const TODO: AppManifest = { $axf: APP_FRAME, id: 'todo', name: 'To Do', version: '1.0.0', plugins: [] };
manifests.set('todo', TODO as unknown as Record<string, unknown>);
const registry = createAppRegistry({ shell, catalog: [TODO] });
check('an app installs', shell.install({ id: 'notes', label: 'Notes', kind: 'app' }).ok && (await registry.install(TODO)).ok);
const heard: any[] = [];
shell.on(`amberx.${APP_SETTINGS_EVENT}`, (d) => heard.push(d));

const { parseAddress } = shell.engines.get('console-control');
const { SETTINGS_LEVELS, SETTINGS_LEVEL_LABEL } = shell.engines.get('settingsui');
const parses = (address: string) => { try { parseAddress(address); return true; } catch { return false; } };
const screenOf = async (app: string) => (await settings.screen(app)) as AppSettingsScreen;
const itemOf = (s: AppSettingsScreen, key: string) => s.sections.flatMap((x) => x.settings).find((i) => i.key === key) as SettingsItem;
const rowsOf = (app: string) => pg.settings().filter((r) => r[0] === appSettingsOwner(app)).map((r) => r.slice(1));

/* ------------------------------------------------------------------ presets */

check('the preset themes are the skins the framework ships for it (the twenty-five of the skins library), each whole (light and dark), and the starter is not one of them', PRESET_SKINS.length === 25 && new Set(PRESET_SKINS).size === 25 && !PRESET_SKINS.includes(STARTER_SKIN) && PRESET_SKINS.every((id) => skinShips(assets, id)));
const shipped = createAppSettings({ shell: createAmberxShell(), assets });
check('by default the screen offers exactly the presets', same(shipped.presets().map((p) => p.id), [...PRESET_SKINS]) && shipped.presets()[0]!.name === assets('skin', PRESET_SKINS[0]!)!.name && shipped.presets()[0]!.caption.length > 0);
check('a preset the host does not ship is never offered', same(createAppSettings({ shell: createAmberxShell(), assets, presets: [STARTER_SKIN, 'not-shipped', STARTER_SKIN] }).presets().map((p) => p.id), [STARTER_SKIN]));
check('every preset has a light and a dark side', settings.presets().every((p) => { const l = shellLook(assets, null, p.id); return l.source === 'app' && l.skin.id === p.id && l.themes.light !== l.themes.dark && Object.keys(l.vars.light).length > 10 && same(Object.keys(l.vars.light).sort(), Object.keys(l.vars.dark).sort()); }));

/* ------------------------------------------------------------------ every app has the screen */

let notes = await screenOf('notes');
const todo = await screenOf('todo');
check('every installed app has a settings screen of its own', notes?.$axf === APP_SETTINGS_FRAME && notes.app === 'notes' && notes.label === 'Notes settings' && todo?.app === 'todo' && todo.label === 'To Do settings' && notes.address !== todo.address);
check('something that is not an installed app has none', (await settings.screen('nobody')) === null);
check('the screen is inside the app\'s window', notes.address === settingsAddress('notes') && notes.address.startsWith(`${windowAddress('notes')}/`) && notes.open === false);
check('the screen is the default settings interface: Appearance, Notifications, About, Reset, and nothing else', same(notes.sections.map((x) => [x.id, x.label]), [['appearance', 'Appearance'], ['notifications', 'Notifications'], ['about', 'About'], ['reset', 'Reset']]) && same(todo.sections.map((x) => x.id), notes.sections.map((x) => x.id)));
check('Appearance holds exactly two things: a skin dropdown and light or dark', same(notes.sections[0]!.settings.map((i) => [i.key, i.kind]), [[APP_SETTING_KEYS.skin, 'select'], [APP_SETTING_KEYS.mode, 'segmented']]));
const skinItem = itemOf(notes, APP_SETTING_KEYS.skin);
check('the dropdown lists Default and every skin the host ships, Default picked until a skin is', same(skinItem.options!.map((o) => [o.id, o.on]), [[DEFAULT_SKIN_OPTION, true], [STARTER_SKIN, false], ['clinic', false]]) && skinItem.value === DEFAULT_SKIN_OPTION && skinItem.locked === undefined);
check('no skin and no side is picked by default: the app wears what axHub names and follows the device', notes.skin === null && notes.mode === null && same(await settings.skins(), {}) && same(await settings.looks(), {}) && same(itemOf(notes, APP_SETTING_KEYS.mode).options!.map((o) => [o.id, o.label, o.on]), [['light', 'Light', false], ['dark', 'Dark', false]]));
check('there is no Override axHub switch and no theme grid any more', !JSON.stringify(notes).includes('Override axHub') && notes.sections.every((x) => x.settings.every((i) => (i.kind as string) !== 'choice')));
check('Notifications lists the types the app\'s manifest names, each on or off at its default', same(notes.sections[1]!.settings.map((i) => [i.key, i.kind, i.label, i.value]), [['notify.reminder', 'switch', 'Reminders', true], ['notify.shared', 'switch', 'Shared with me', false]]) && itemOf(notes, 'notify.reminder').hint === 'A note that is due.' && same(settings.notificationTypes('notes').map((t) => t.id), ['reminder', 'shared']));
check('an app with no notification types says so, in its own name', todo.sections[1]!.settings.length === 0 && todo.sections[1]!.note === 'To Do sends no notifications.' && notes.sections[1]!.note === undefined);
check('About says the app\'s name, version and build number', same(notes.sections[2]!.settings.map((i) => [i.label, i.kind, i.value]), [['Name', 'info', 'Notes'], ['Version', 'info', '2.4.1'], ['Build', 'info', '318']]));
check('an app with no build of its own shows the build of the host it runs in; nothing is made up', same(todo.sections[2]!.settings.map((i) => i.value), ['To Do', '1.0.0', '0123456']) && (() => { const s = appSettingsScreen({ id: 'x', label: 'X' }, { skin: '', mode: '', level: 'basic', levelBar: true, notifications: {} }, [], false, notes.levels.map((l) => ({ id: l.id as any, label: l.label, hint: l.hint ?? '' }))); const v = s.sections[2]!.settings[1]!; return v.value === '' && v.hint === 'Not set' && s.sections[0]!.settings[0]!.locked !== undefined; })());
const resetItem = itemOf(notes, 'reset');
check('Reset is one button that asks first', same(notes.sections[3]!.settings.map((i) => i.kind), ['action']) && resetItem.action!.command === 'amberx.settings.reset' && /Reset the settings of Notes\?/.test(resetItem.action!.confirm ?? ''));
check('every section and setting names its part of the settings-page asset', notes.asset === APP_SETTINGS_ASSET && notes.sections.every((x) => x.part === `${APP_SETTINGS_ASSET}#${x.id}` && x.settings.every((i) => i.part.startsWith(`${APP_SETTINGS_ASSET}#${x.id}.`))) && itemOf(notes, 'notify.shared').part === `${APP_SETTINGS_ASSET}#notifications.type`);
check('the level toolbar is there, on by default: Simple / Basic / Developer / Administrator', notes.levelBar === true && same(notes.levels.map((l) => l.label), ['Simple', 'Basic', 'Developer', 'Administrator']) && same(notes.levels.map((l) => l.id), [...SETTINGS_LEVELS]) && notes.levels.every((l) => l.label === SETTINGS_LEVEL_LABEL[l.id as keyof typeof SETTINGS_LEVEL_LABEL]));
check('it opens at Basic with every setting showing', notes.level === APP_SETTINGS_LEVEL && notes.levels.find((l) => l.on)!.id === 'basic' && notes.sections.every((s) => s.settings.every((i) => i.shown)));

// every press on the screen is a registered command with an address and words to say
const commands = new Map(shell.commands().map((c) => [c.id, c]));
const presses = (s: AppSettingsScreen) => [s.close, ...s.levels, ...s.sections.flatMap((x) => x.settings.flatMap((i) => [...(i.flip ? [i.flip] : []), ...(i.action ? [i.action] : []), ...(i.options ?? [])]))];
check('everything pressed on the screen is a registered command with words to say', presses(notes).length >= 10 && presses(notes).every((a) => (commands.get(a.command)?.phrases.length ?? 0) > 0 && commands.get(a.command)!.owner === 'amberx' && a.args.app === 'notes'), presses(notes).filter((a) => !commands.get(a.command)).map((a) => a.command).join(', '));
check('every press and every setting has an address console-control@1 takes, each its own', (() => { const all = [notes.address, ...presses(notes).map((a) => a.address), ...notes.sections.flatMap((x) => x.settings.map((i) => i.address))]; return all.every(parses) && new Set(presses(notes).map((a) => a.address)).size === presses(notes).length; })());
check('the settings commands are the shell\'s own, each with an address', Object.values(SETTINGS_COMMANDS).every((id) => commands.get(`amberx.${id}`)?.owner === 'amberx' && parses(commands.get(`amberx.${id}`)!.address)) && SETTINGS_OPEN_COMMAND === `amberx.${SETTINGS_COMMANDS.open}`);
check('a setting\'s address is under its screen', itemOf(notes, APP_SETTING_KEYS.skin).address === settingAddress('notes', APP_SETTING_KEYS.skin) && settingAddress('notes', 'x').startsWith(`${settingsAddress('notes')}/setting:`));
check('nothing is saved until something is picked', pg.settings().length === 0 && pg.docOwners().every((o) => !o.startsWith('apps/')));

/* ------------------------------------------------------------------ by voice */

const say = async (text: string) => (await shell.voice(text)) as any;
check('with no app on top, a command that names none says so', (await say('dark mode')).code === 'invalid' && (await say('open settings')).code === 'invalid');
check('an app that is not installed has no settings', (await shell.run('amberx.settings.open', { app: 'nobody' })).ok === false);

const opened = await say('notes settings');
check('by voice: "notes settings" opens the app\'s window on its settings screen', opened.ok === true && opened.command === 'amberx.settings.open' && opened.settings.open === true && opened.settings.app === 'notes' && shell.state().app === 'notes' && (await shell.workspace()).windows.some((w) => w.app === 'notes'), JSON.stringify(opened));
check('by voice: "open to do settings" opens the other app\'s, and each app\'s screen is its own', (await say('open to do settings')).settings?.app === 'todo' && (await screenOf('todo')).open && (await screenOf('notes')).open);
check('opening the screen saved nothing', pg.settings().length === 0);

await say('notes settings'); // notes on top again
const picked = await say('use the clinic skin');
check('by voice: "use the clinic skin" picks it for the app on top, at once', picked.ok === true && picked.command === 'amberx.settings.skin' && picked.app === 'notes' && picked.settings.skin === 'clinic' && itemOf(picked.settings, APP_SETTING_KEYS.skin).value === 'clinic', JSON.stringify(picked));
check('it is one row in amberx_settings under the app\'s own owner, and nothing else was saved', same(pg.settings(), [[appSettingsOwner('notes'), APP_SETTING_KEYS.skin, 'clinic']]) && appSettingsOwner('notes') === 'apps/notes' && APP_SETTINGS_DOC === DB_SETTINGS_PATH && pg.docOwners().every((o) => !o.startsWith('apps/')));
check('the app wears it in its own window, and the other app still wears what axHub names', same(await settings.skins(), { notes: 'clinic' }) && same(await settings.looks(), { notes: { skin: 'clinic', mode: null } }) && (await screenOf('todo')).skin === null && rowsOf('todo').length === 0);
check('picking an option of the dropdown runs the same command', await (async () => {
  const opt = itemOf(await screenOf('notes'), APP_SETTING_KEYS.skin).options!.find((o) => o.id === STARTER_SKIN)!;
  const r = (await shell.run(opt.command, opt.args)) as any;
  return r.ok === true && r.settings.skin === STARTER_SKIN && same(rowsOf('notes'), [[APP_SETTING_KEYS.skin, STARTER_SKIN]]);
})());
check('a skin that does not ship is refused and nothing changes', (await say('use the windows skin')).ok === false && (await shell.run('amberx.settings.skin', { app: 'notes', skin: 'windows' })).ok === false && same(rowsOf('notes'), [[APP_SETTING_KEYS.skin, STARTER_SKIN]]));
const darkened = await say('dark mode');
check('by voice: "dark mode" picks the dark side, saved as a row; the skin stays', darkened.ok === true && darkened.command === 'amberx.settings.mode' && darkened.settings.mode === 'dark' && darkened.settings.skin === STARTER_SKIN && same(rowsOf('notes'), [[APP_SETTING_KEYS.mode, 'dark'], [APP_SETTING_KEYS.skin, STARTER_SKIN]]) && same(itemOf(darkened.settings, APP_SETTING_KEYS.mode).options!.map((o: any) => o.on), [false, true]), JSON.stringify(darkened));
check('a press on Light runs the same command', await (async () => {
  const opt = itemOf(await screenOf('notes'), APP_SETTING_KEYS.mode).options!.find((o) => o.id === 'light')!;
  const r = (await shell.run(opt.command, opt.args)) as any;
  return r.settings.mode === 'light' && same(await settings.looks(), { notes: { skin: STARTER_SKIN, mode: 'light' } });
})());
check('a side that is neither light nor dark is refused', (await say('purple mode')).ok === false && (await shell.run('amberx.settings.mode', { app: 'notes', mode: 'system' })).ok === false && (await screenOf('notes')).mode === 'light');
const back = await say('use the default skin');
check('Default takes the skin pick away: the app wears what axHub names again, in the side it picked', back.ok === true && back.settings.skin === null && same(rowsOf('notes'), [[APP_SETTING_KEYS.mode, 'light']]) && same(await settings.looks(), { notes: { skin: null, mode: 'light' } }) && same(await settings.skins(), {}));
check('everyone is told when a setting changes', heard.length >= 5 && heard.every((h) => h.app === 'notes') && heard[heard.length - 1].values.mode === 'light');

/* ------------------------------------------------------------------ notifications: the app's own store */

const docsOf = (app: string) => pg.docs().filter((d) => d[0] === appSettingsOwner(app)).map((d) => d.slice(1));
check('nothing is in the notification store until a switch moves', docsOf('notes').length === 0 && (await settings.notificationAllowed('notes', 'reminder')) === true && (await settings.notificationAllowed('notes', 'shared')) === false);
const muted = await say('turn off reminders notifications');
check('by voice: "turn off reminders notifications" switches that type off', muted.ok === true && muted.command === 'amberx.settings.notify' && itemOf(muted.settings, 'notify.reminder').value === false && (await settings.notificationAllowed('notes', 'reminder')) === false, JSON.stringify(muted));
check('it is kept in the app\'s own notification store on axHub: only what differs from the default', same(docsOf('notes'), [[APP_NOTIFICATIONS_DOC, { reminder: false }]]) && same(rowsOf('notes'), [[APP_SETTING_KEYS.mode, 'light']]));
check('the switch itself runs the command with the value it flips to', await (async () => {
  const flip = itemOf(await screenOf('notes'), 'notify.shared').flip!;
  const r = (await shell.run(flip.command, flip.args)) as any;
  return flip.args.on === true && flip.label === 'Turn on Shared with me' && itemOf(r.settings, 'notify.shared').value === true && itemOf(r.settings, 'notify.shared').flip!.args.on === false && same(docsOf('notes'), [[APP_NOTIFICATIONS_DOC, { reminder: false, shared: true }]]);
})());
check('a type the app does not have is refused, and so is a word that is neither on nor off', (await shell.run('amberx.settings.notify', { app: 'notes', type: 'nope', on: false })).ok === false && (await say('turn sideways reminders notifications')).ok === false && (await settings.notificationAllowed('notes', 'nope')) === false);
check('an app with no notification types answers in plain words', ((await shell.run('amberx.settings.notify', { app: 'todo', type: 'x', on: true })) as any).message === 'To Do sends no notifications.');
// the app adds a type later: no build of the settings page, it is just there
manifests.set('notes', { ...manifests.get('notes'), notifications: [...NOTES_TYPES, { id: 'digest', label: 'Weekly digest' }] });
notes = await screenOf('notes');
check('a type the app adds later shows up by itself, at its default, and what was picked stays', same(notes.sections[1]!.settings.map((i) => [i.key, i.value]), [['notify.reminder', false], ['notify.shared', true], ['notify.digest', true]]));
check('by voice: "turn on all notifications" switches every type on', (await say('turn on all notifications')).ok === true && same(Object.values((await settings.values('notes')).notifications), [true, true, true]) && same(docsOf('notes'), [[APP_NOTIFICATIONS_DOC, { shared: true }]]));
check('back on its defaults the notification store holds nothing', (await shell.run('amberx.settings.notify', { app: 'notes', type: 'shared', on: false })).ok === true && docsOf('notes').length === 0);

/* ------------------------------------------------------------------ reset, after a question */

await shell.run('amberx.settings.notify', { app: 'notes', type: 'digest', on: false });
await shell.run('amberx.settings.skin', { app: 'notes', skin: 'clinic' });
const asked = await say('reset settings');
check('by voice: "reset settings" asks first and changes nothing', asked.ok === true && asked.needsConfirm === true && /Reset the settings of Notes\?/.test(asked.message) && /confirm reset settings/.test(asked.message) && rowsOf('notes').length === 2 && docsOf('notes').length === 1, JSON.stringify(asked));
const wiped = await say('confirm reset settings');
check('"confirm reset settings" puts every setting of the app back to its default: no row, no store', wiped.ok === true && wiped.reset === true && wiped.settings.skin === null && wiped.settings.mode === null && rowsOf('notes').length === 0 && docsOf('notes').length === 0 && same(Object.values((await settings.values('notes')).notifications), [true, false, true]), JSON.stringify([pg.settings(), pg.docs()]));
check('a press sends it again with confirm, and with nothing to reset it says so', await (async () => {
  await shell.run('amberx.settings.mode', { app: 'notes', mode: 'dark' });
  const a = itemOf(await screenOf('notes'), 'reset').action!;
  const first = (await shell.run(a.command, a.args)) as any;
  const second = (await shell.run(a.command, { ...a.args, confirm: true })) as any;
  const third = (await shell.run(a.command, { ...a.args, confirm: true })) as any;
  return first.needsConfirm === true && second.reset === true && rowsOf('notes').length === 0 && third.reset === false && /already/.test(third.message);
})());
check('naming the app works from anywhere: "use the clinic skin" for the app on top, "reset the settings of to do" for another', (await shell.run('amberx.settings.skin', { app: 'todo', skin: 'clinic' })).ok === true && same(rowsOf('todo'), [[APP_SETTING_KEYS.skin, 'clinic']]) && (await say('reset the settings of to do')).app === 'todo' && rowsOf('notes').length === 0);
check('what the Override axHub switch saved before still reads: an app that overrode keeps its theme, one that did not wears axHub\'s', await (async () => {
  const old = db.store(appSettingsOwner('todo'));
  await old.set(APP_SETTINGS_DOC, { 'appearance.override': true, 'appearance.theme': STARTER_SKIN });
  const kept = (await settings.values('todo')).skin === STARTER_SKIN;
  await old.set(APP_SETTINGS_DOC, { 'appearance.override': false, 'appearance.theme': STARTER_SKIN });
  const none = (await settings.values('todo')).skin === '';
  await shell.run('amberx.settings.skin', { app: 'todo', skin: 'clinic' });
  return kept && none && same(rowsOf('todo'), [[APP_SETTING_KEYS.skin, 'clinic']]);
})());

/* ------------------------------------------------------------------ levels */

await say('notes settings');
const simple = await say('settings level simple');
check('by voice: "settings level simple" picks the level, saved as a row', simple.ok === true && simple.command === 'amberx.settings.level' && simple.settings.level === 'simple' && same(rowsOf('notes'), [[APP_SETTING_KEYS.level, 'simple']]));
check('at Simple the skin, light or dark, the notifications and Reset show and the build number is listed apart', itemOf(simple.settings, APP_SETTING_KEYS.skin).shown && itemOf(simple.settings, APP_SETTING_KEYS.mode).shown && itemOf(simple.settings, 'notify.reminder').shown && itemOf(simple.settings, 'reset').shown && itemOf(simple.settings, 'about.build').shown === false);
const admin = (await shell.run('amberx.settings.level', { app: 'notes', level: 'administrator' })) as any;
check('Administrator shows them all', admin.settings.sections.every((s: any) => s.settings.every((i: any) => i.shown)));
check('an older level name still reads; a level that is none is refused', ((await shell.run('amberx.settings.level', { app: 'notes', level: 'Pro' })) as any).settings.level === 'administrator' && (await shell.run('amberx.settings.level', { app: 'notes', level: 'wizard' })).ok === false);
check('back on Basic there is no row', (await say('set the settings level to basic')).ok === true && rowsOf('notes').length === 0);
const hidden = await say('hide the level toolbar');
check('by voice: "hide the level toolbar" hides it', hidden.ok === true && hidden.command === 'amberx.settings.levelbar' && hidden.settings.levelBar === false && same(rowsOf('notes'), [[APP_SETTING_KEYS.levelBar, false]]));
check('and "show the level toolbar" brings it back', (await say('show the level toolbar')).settings.levelBar === true && rowsOf('notes').length === 0);

/* ------------------------------------------------------------------ the app menu, closing, a restart */

const menu = registry.menu('todo')!;
const entry = menu.menus[0]!.items.find((i) => i.id === 'settings');
check('the app menu of an app holds its Settings entry, in the submenu named after it', menu.menus[0]!.label === 'To Do' && entry?.command === SETTINGS_OPEN_COMMAND && same(entry.args, { app: 'todo' }) && parses(entry.address));
const bareShell = createAmberxShell();
const bareRegistry = createAppRegistry({ shell: bareShell });
await bareRegistry.install(TODO);
check('a shell without app settings has no Settings entry', !bareRegistry.menu('todo')!.menus.flatMap((m) => m.items).some((i) => i.id === 'settings'));

const closed = await say('close notes settings');
check('by voice: "close notes settings" goes back to the app', closed.ok === true && closed.command === 'amberx.settings.close' && closed.settings.open === false && (await screenOf('todo')).open === true);
await shell.run('amberx.window.close', { app: 'todo' });
const views = await settings.views((await shell.workspace()).windows);
check('a port gets the screen of every app that has a window', same(Object.keys(views), ['notes']) && views.notes!.open === false);
check('a window that was closed takes its settings screen with it', (await screenOf('todo')).open === false);

const again = createAppSettings({ shell: (() => { const s = createAmberxShell({ db }); s.install({ id: 'todo', label: 'To Do', kind: 'app' }); return s; })(), assets, presets: PRESETS });
check('a restarted shell reads what was saved on axHub', (await again.values('todo')).skin === 'clinic' && same(await again.skins(), { todo: 'clinic' }));

/* ------------------------------------------------------------------ uninstalling leaves nothing */

manifests.set('todo', { ...TODO, notifications: [{ id: 'due', label: 'Due today' }] });
await shell.run('amberx.settings.notify', { app: 'todo', type: 'due', on: false });
await say('open to do settings');
check('before: the app has a row, a notification store and an open settings screen', rowsOf('todo').length === 1 && docsOf('todo').length === 1 && (await settings.leftovers('todo')).clean === false);
const gone = (await registry.uninstall('todo')) as any;
await settings.idle();
const left = await settings.leftovers('todo');
check('uninstalling an app removes its settings rows, its notification store and its screen', gone.ok === true && gone.leftovers.clean === true && rowsOf('todo').length === 0 && docsOf('todo').length === 0 && left.clean && left.saved === false && left.open === false && (await settings.screen('todo')) === null, JSON.stringify([left, pg.settings()]));
await shell.run('amberx.settings.mode', { app: 'notes', mode: 'dark' });
await shell.run('amberx.settings.notify', { app: 'notes', type: 'shared', on: true });
check('an app the shell removes itself leaves none either', (await shell.uninstall('notes')).ok === true && (await settings.leftovers('notes')).clean && pg.settings().length === 0 && pg.docs().every((d) => !String(d[0]).startsWith('apps/')));
check('installed again, the app starts on the defaults', (await registry.install(TODO)).ok === true && same(await settings.values('todo'), { skin: '', mode: '', level: 'basic', levelBar: true, notifications: { due: true } }));
check('Postgres was sent only the database\'s own statements, each under the shell\'s or an app\'s own owner', pg.sent.length > 30 && pg.sent.every((x) => x.owner === 'plugins/amberx-shell' || /^apps\/(notes|todo)$/.test(x.owner)), [...new Set(pg.sent.map((x) => x.owner))].join(', '));
check('settings rows and notification stores were only ever under apps/<app>', pg.sent.filter((x) => x.name.startsWith('settings')).every((x) => x.owner.startsWith('apps/')) && pg.docNames().filter((d) => d[1] === APP_NOTIFICATIONS_DOC).every((d) => String(d[0]).startsWith('apps/')));

/* ------------------------------------------------------------------ no store, a store that is away */

const lone = createAmberxShell();
lone.install({ id: 'notes', label: 'Notes', kind: 'app' });
const loneSettings = createAppSettings({ shell: lone, assets });
check('no database: the screen is there on its defaults', (await loneSettings.screen('notes'))!.sections[0]!.id === 'appearance' && (await loneSettings.leftovers('notes')).saved === null);
check('no database: a change answers not_available and nothing is kept', (await lone.run('amberx.settings.mode', { app: 'notes', mode: 'dark' })).ok === false && ((await lone.run('amberx.settings.skin', { app: 'notes', skin: PRESET_SKINS[0] })) as any).code === 'not_available' && (await loneSettings.values('notes')).mode === '');
check('the settings commands are added once: a second set on one shell is refused', (() => { try { createAppSettings({ shell: lone, assets }); return false; } catch { return true; } })());

/* ------------------------------------------------------------------ the look of an app with a skin of its own */

const hub = { $axf: 'appearance@1', defaultSkin: { id: 'clinic' } };
const rootLook = shellLook(assets, hub);
const ownLook = shellLook(assets, hub, STARTER_SKIN);
check('an overriding app wears its own preset whatever axHub names', rootLook.skin.id === 'clinic' && rootLook.source === 'axhub' && ownLook.skin.id === STARTER_SKIN && ownLook.source === 'app' && ownLook.mode === 'system');
check('a pick the host does not ship falls back to what axHub names', shellLook(assets, hub, 'not-shipped').skin.id === 'clinic' && shellLook(assets, hub, null).skin.id === 'clinic');
const scoped = lookCss(ownLook, { scope: windowScope('notes') });
const starterLight = assets('color-theme', ownLook.themes.light)!.data.tokens as Record<string, string>;
const starterDark = assets('color-theme', ownLook.themes.dark)!.data.tokens as Record<string, string>;
check('its stylesheet is for its own window only, light and dark', !scoped.includes(':root') && scoped.split('[data-axf-window="notes"] {').length === 4 && scoped.includes(`--fx-bg: ${starterLight.bg};`) && scoped.split('@media (prefers-color-scheme: dark)')[1]!.includes(`--fx-bg: ${starterDark.bg};`));
check('the look everything else is drawn with is untouched', lookCss(rootLook) === lookCss(shellLook(assets, hub)) && !lookCss(rootLook).includes('data-axf-window'));
check('a scope that is not an app\'s window writes nothing', lookCss(ownLook, { scope: 'body, [data-axf-window="x"]' }) === '' && lookCss(ownLook, { scope: '[data-axf-window="x"] } html { display: none' }) === '');

/* ------------------------------------------------------------------ on the desktop: no Appearance, the look is the desktop's */

{
  const pg2 = postgres();
  const db2 = createAmberxDb({ sql: pg2.sql });
  const desk = createAmberxShell({ db: db2 });
  desk.install({ id: 'notes', label: 'Notes', kind: 'app' });
  // Notes was given a look of its own before the desktop set the look for everything on it
  const given = { [APP_SETTING_KEYS.mode]: 'dark', [APP_SETTING_KEYS.skin]: 'clinic' };
  await db2.store(appSettingsOwner('notes')).set(APP_SETTINGS_DOC, given);
  const rows2 = () => Object.fromEntries(pg2.settings().filter((r) => r[0] === appSettingsOwner('notes')).map((r) => r.slice(1)));
  const ds = createAppSettings({ shell: desk, desktop: true, assets, presets: PRESETS, info: () => ({ name: 'Notes', notifications: NOTES_TYPES }) });
  let scr = (await ds.screen('notes')) as AppSettingsScreen;
  const keysOf = (x: AppSettingsScreen) => x.sections.flatMap((sec) => sec.settings.map((i) => i.key));
  check('desktop: the app\'s settings are Notifications, About and Reset: no Appearance', ds.onDesktop === true && same(scr.sections.map((x) => x.id), ['notifications', 'about', 'reset']) && !keysOf(scr).some((k) => k.startsWith('appearance.')) && !JSON.stringify(scr.sections).includes('Appearance'), scr.sections.map((x) => x.id).join(','));
  check('desktop: the app wears no look of its own, whatever it was given', scr.skin === null && scr.mode === null && same(await ds.looks(), {}) && same(await ds.skins(), {}));
  check('desktop: what it was given is kept, as it was saved', same(await ds.ownLooks(), { notes: { skin: 'clinic', mode: 'dark' } }) && same(rows2(), given));
  check('desktop: Reset asks only about what it puts back', (() => { const c = itemOf(scr, 'reset').action!.confirm ?? ''; return /notifications and settings level/.test(c) && !/skin|light or dark/i.test(c); })());
  check('desktop: with only its kept look saved, there is nothing to reset', (await desk.run('amberx.settings.reset', { app: 'notes', confirm: true }) as any).reset === false && same(rows2(), given));

  // by voice the skin and the side are the desktop's: with no desktop look commands here it says where the look is
  await desk.run('amberx.open', { app: 'notes' });
  let v = (await desk.voice('dark mode')) as any;
  check('desktop: "dark mode" is not the app\'s any more; where the desktop has no look to set it says where it is set', v.ok === false && v.code === 'not_available' && /Appearance at the top of Settings/.test(v.message) && same(rows2(), given), JSON.stringify(v).slice(0, 200));
  const handed: unknown[] = [];
  desk.extend([
    { id: 'appearance.skin', label: 'Pick the desktop\'s skin', group: 'Settings', address: 'view:amberx-desktop/function:test-skin', phrases: [], run: async (args) => { handed.push(['skin', args.skin]); return { message: 'The desktop wears it.' }; } },
    { id: 'appearance.side', label: 'Light or dark for the desktop', group: 'Settings', address: 'view:amberx-desktop/function:test-side', phrases: [], run: async (args) => { handed.push(['side', args.side]); return { message: 'The desktop is dark.' }; } },
  ]);
  v = (await desk.voice('dark mode')) as any;
  check('desktop: "dark mode" by voice is the whole desktop\'s side', v.ok === true && v.command === 'amberx.settings.mode' && v.desktop === true && v.message === 'The desktop is dark.' && v.settings === undefined && same(handed, [['side', 'dark']]), JSON.stringify(v).slice(0, 200));
  v = (await desk.voice('use the clinic skin')) as any;
  check('desktop: "use the clinic skin" by voice is the whole desktop\'s skin', v.ok === true && v.command === 'amberx.settings.skin' && v.desktop === true && same(handed[1], ['skin', 'clinic']), JSON.stringify(v).slice(0, 200));
  v = (await desk.run('amberx.settings.skin', { app: 'notes', skin: DEFAULT_SKIN_OPTION })) as any;
  check('desktop: Default, and naming an app, are the desktop\'s too', v.ok === true && same(handed[2], ['skin', 'default']));
  check('desktop: a skin that does not ship and a side that is neither are refused as before', (await desk.voice('use the windows skin')).ok === false && (await desk.voice('purple mode')).ok === false && handed.length === 3);
  check('desktop: none of it touched what the app was given', same(rows2(), given) && same(await ds.looks(), {}));

  // Reset on the desktop puts the app's other settings back and leaves the look it was given
  await desk.run('amberx.settings.notify', { app: 'notes', type: 'shared', on: true });
  await desk.run('amberx.settings.level', { app: 'notes', level: 'developer' });
  const asked = (await desk.voice('reset settings')) as any;
  const wiped = (await desk.voice('confirm reset settings')) as any;
  check('desktop: Reset asks first, then puts the level and the notifications back and keeps the look the app was given', asked.needsConfirm === true && !/skin/i.test(asked.message) && wiped.reset === true && wiped.settings.level === APP_SETTINGS_LEVEL && same(rows2(), given) && pg2.docs().filter((d) => d[0] === appSettingsOwner('notes')).length === 0, JSON.stringify(rows2()));
  scr = (await ds.screen('notes')) as AppSettingsScreen;
  check('desktop: the page is the same after it all: no Appearance', same(scr.sections.map((x) => x.id), ['notifications', 'about', 'reset']));

  // the same rows, the app opened on its own (a restart with no desktop): it wears what it was given, and its settings keep Appearance
  ds.dispose();
  const alone = createAmberxShell({ db: db2 });
  alone.install({ id: 'notes', label: 'Notes', kind: 'app' });
  const as = createAppSettings({ shell: alone, assets, presets: PRESETS });
  const own = (await as.screen('notes')) as AppSettingsScreen;
  check('on its own: the app wears the look it was given, and its settings keep Appearance', as.onDesktop === false && own.sections[0]!.id === 'appearance' && own.skin === 'clinic' && own.mode === 'dark' && same(await as.looks(), { notes: { skin: 'clinic', mode: 'dark' } }) && same(await as.looks(), await as.ownLooks()));

  // a layout a skin rearranged: Light or dark moved into About is still not on the desktop's page
  const moved = createAppSettings({ shell: (() => { const x = createAmberxShell(); x.install({ id: 'notes', label: 'Notes', kind: 'app' }); return x; })(), desktop: true, layout: { sections: [{ id: 'about', label: 'This app', settings: ['about.name', 'appearance.mode'] }] } });
  const m = (await moved.screen('notes')) as AppSettingsScreen;
  check('desktop: wherever a skin moved Skin or Light or dark, neither is on the page', !keysOf(m).some((k) => k.startsWith('appearance.')) && !m.sections.some((x) => x.id === 'appearance') && m.sections[0]!.id === 'about', m.sections.map((x) => `${x.id}:${x.settings.map((i) => i.key).join('+')}`).join(' '));
}

console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ ${APP_SETTINGS_FRAME}: ${passed} checks`);
if (failed) (globalThis as any).process.exit(1);
}

void main();
