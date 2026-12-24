/**
 * Every app on the AmberX shell has a settings screen of its own, and what it picks is saved on axHub
 * (amberx-app-settings@1).
 *
 *   npx -y tsx framework/core/amberx-settings.test.ts
 *
 * Fails when:
 *   - an installed app has no settings screen, or its first section is not Appearance with the preset themes and the
 *     Override axHub switch
 *   - the screen has no level toolbar (Simple / Basic / Developer / Administrator), or a setting does not show from
 *     its level up
 *   - something on the screen is not a registered command with an address and words to say, or cannot be done by voice
 *   - a theme can be picked while the look comes from axHub, or one app's pick changes another app
 *   - a setting is saved anywhere but Postgres on axHub: one row per setting in `amberx_settings` under `apps/<app>`,
 *     a default has no row, and the database is sent nothing but its own statements
 *   - what was saved is not what a restarted shell reads
 *   - uninstalling an app leaves a settings row, or an open settings screen, behind
 *   - an app that overrides axHub is not drawn with its own theme in its own window only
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
  APP_SETTINGS_DOC, APP_SETTINGS_EVENT, APP_SETTINGS_FRAME, APP_SETTINGS_LEVEL, APP_SETTING_KEYS, PRESET_SKINS, SETTINGS_COMMANDS,
  appSettingsOwner, createAppSettings, settingAddress, settingsAddress, type AppSettingsScreen, type SettingsItem,
} from './amberx-settings';
import { createAmberxShell } from './amberx-shell';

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
        case 'docPut': docs.set(k(owner, a), JSON.parse(b)); return { rows: [] };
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
  };
}

/* ------------------------------------------------------------------ a shell with two apps */

const pg = postgres();
const db = createAmberxDb({ sql: pg.sql });
const shell = createAmberxShell({ db });
// two presets, so a pick can be told from the default: the starter and one more skin the framework ships
const PRESETS = [STARTER_SKIN, 'clinic'];
const settings = createAppSettings({ shell, assets, presets: PRESETS });
const TODO: AppManifest = { $axf: APP_FRAME, id: 'todo', name: 'To Do', plugins: [] };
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

check('the preset themes are the ten skins the framework ships for it, each whole (light and dark), and the starter is not one of them', PRESET_SKINS.length === 10 && new Set(PRESET_SKINS).size === 10 && !PRESET_SKINS.includes(STARTER_SKIN) && PRESET_SKINS.every((id) => skinShips(assets, id)));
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
check('the first section is Appearance: Override axHub and the preset themes', notes.sections[0]!.id === 'appearance' && notes.sections[0]!.label === 'Appearance' && same(notes.sections[0]!.settings.map((s) => [s.key, s.kind]), [[APP_SETTING_KEYS.override, 'switch'], [APP_SETTING_KEYS.theme, 'choice']]));
const themeItem = itemOf(notes, APP_SETTING_KEYS.theme);
check('the themes offered are the presets, the first one picked', same(themeItem.options!.map((o) => [o.id, o.on]), [[STARTER_SKIN, true], ['clinic', false]]) && themeItem.value === STARTER_SKIN);
check('Override axHub is off by default: the app follows axHub and wears no skin of its own', itemOf(notes, APP_SETTING_KEYS.override).value === false && notes.skin === null && same(await settings.skins(), {}));
check('while the look comes from axHub the themes are locked, with a note saying why', typeof themeItem.locked === 'string' && /axHub/.test(themeItem.locked!) && /Override axHub/.test(themeItem.locked!));
check('the level toolbar is there, on by default: Simple / Basic / Developer / Administrator', notes.levelBar === true && same(notes.levels.map((l) => l.label), ['Simple', 'Basic', 'Developer', 'Administrator']) && same(notes.levels.map((l) => l.id), [...SETTINGS_LEVELS]) && notes.levels.every((l) => l.label === SETTINGS_LEVEL_LABEL[l.id as keyof typeof SETTINGS_LEVEL_LABEL]));
check('it opens at Basic with every setting showing', notes.level === APP_SETTINGS_LEVEL && notes.levels.find((l) => l.on)!.id === 'basic' && notes.sections.every((s) => s.settings.every((i) => i.shown)));
check('the level toolbar can be hidden: it is a setting of the screen', itemOf(notes, APP_SETTING_KEYS.levelBar).kind === 'switch' && itemOf(notes, APP_SETTING_KEYS.levelBar).value === true);

// every press on the screen is a registered command with an address and words to say
const commands = new Map(shell.commands().map((c) => [c.id, c]));
const presses = (s: AppSettingsScreen) => [s.close, ...s.levels, ...s.sections.flatMap((x) => [...(x.reset ? [x.reset] : []), ...x.settings.flatMap((i) => [...(i.flip ? [i.flip] : []), ...(i.options ?? [])])])];
check('everything pressed on the screen is a registered command with words to say', presses(notes).length >= 10 && presses(notes).every((a) => (commands.get(a.command)?.phrases.length ?? 0) > 0 && commands.get(a.command)!.owner === 'amberx' && a.args.app === 'notes'), presses(notes).filter((a) => !commands.get(a.command)).map((a) => a.command).join(', '));
check('every press and every setting has an address console-control@1 takes, each its own', (() => { const all = [notes.address, ...presses(notes).map((a) => a.address), ...notes.sections.flatMap((x) => x.settings.map((i) => i.address))]; return all.every(parses) && new Set(presses(notes).map((a) => a.address)).size === presses(notes).length; })());
check('the settings commands are the shell\'s own, each with an address', Object.values(SETTINGS_COMMANDS).every((id) => commands.get(`amberx.${id}`)?.owner === 'amberx' && parses(commands.get(`amberx.${id}`)!.address)) && SETTINGS_OPEN_COMMAND === `amberx.${SETTINGS_COMMANDS.open}`);
check('a setting\'s address is under its screen', itemOf(notes, APP_SETTING_KEYS.override).address === settingAddress('notes', APP_SETTING_KEYS.override) && settingAddress('notes', 'x').startsWith(`${settingsAddress('notes')}/setting:`));
check('nothing is saved until something is picked', pg.settings().length === 0 && pg.docOwners().every((o) => !o.startsWith('apps/')));

/* ------------------------------------------------------------------ by voice */

const say = async (text: string) => (await shell.voice(text)) as any;
check('with no app on top, a command that names none says so', (await say('override axhub')).code === 'invalid' && (await say('open settings')).code === 'invalid');
check('an app that is not installed has no settings', (await shell.run('amberx.settings.open', { app: 'nobody' })).ok === false);

const opened = await say('notes settings');
check('by voice: "notes settings" opens the app\'s window on its settings screen', opened.ok === true && opened.command === 'amberx.settings.open' && opened.settings.open === true && opened.settings.app === 'notes' && shell.state().app === 'notes' && (await shell.workspace()).windows.some((w) => w.app === 'notes'), JSON.stringify(opened));
check('by voice: "open to do settings" opens the other app\'s, and each app\'s screen is its own', (await say('open to do settings')).settings?.app === 'todo' && (await screenOf('todo')).open && (await screenOf('notes')).open);
check('opening the screen saved nothing', pg.settings().length === 0);

const early = await say('use the clinic theme');
check('a theme cannot be picked while the look comes from axHub: it is one or the other', early.ok === false && early.code === 'invalid' && /Override axHub/.test(early.message) && pg.settings().length === 0, JSON.stringify(early));

await say('notes settings'); // notes on top again
const over = await say('override axhub');
check('by voice: "override axhub" switches it on for the app on top', over.ok === true && over.command === 'amberx.settings.override' && over.app === 'notes' && over.settings.skin === STARTER_SKIN, JSON.stringify(over));
check('it is one row in amberx_settings under the app\'s own owner, and nothing else was saved', same(pg.settings(), [[appSettingsOwner('notes'), APP_SETTING_KEYS.override, true]]) && appSettingsOwner('notes') === 'apps/notes' && APP_SETTINGS_DOC === DB_SETTINGS_PATH);
notes = await screenOf('notes');
check('now the themes are unlocked and the app wears the starter in its own window', itemOf(notes, APP_SETTING_KEYS.theme).locked === undefined && notes.skin === STARTER_SKIN && same(await settings.skins(), { notes: STARTER_SKIN }));
check('the other app still follows axHub', (await screenOf('todo')).skin === null && rowsOf('todo').length === 0);

const picked = await say('use the clinic theme');
check('by voice: "use the clinic theme" picks that preset', picked.ok === true && picked.command === 'amberx.settings.theme' && picked.settings.skin === 'clinic' && same(rowsOf('notes'), [[APP_SETTING_KEYS.override, true], [APP_SETTING_KEYS.theme, 'clinic']]), JSON.stringify(picked));
check('a press on a theme card runs the same command', (await shell.run('amberx.settings.theme', { app: 'notes', theme: STARTER_SKIN })).ok === true && same(rowsOf('notes'), [[APP_SETTING_KEYS.override, true]]));
check('a setting back on its default has no row', (await say('switch to the clinic theme')).ok === true && rowsOf('notes').length === 2 && (await say('pick the amberx starter theme')).ok === true && rowsOf('notes').length === 1);
check('a theme that is no preset is refused and nothing changes', (await say('use the windows theme')).ok === false && (await shell.run('amberx.settings.theme', { app: 'notes', theme: 'windows' })).ok === false && same(rowsOf('notes'), [[APP_SETTING_KEYS.override, true]]));
check('everyone is told when a setting changes', heard.length >= 4 && heard.every((h) => h.app === 'notes') && heard[heard.length - 1].values.override === true);

await shell.run('amberx.settings.theme', { app: 'notes', theme: 'clinic' });
const followed = await say('follow axhub');
check('by voice: "follow axhub" switches the override off; the pick is kept for next time', followed.ok === true && followed.command === 'amberx.settings.follow' && followed.settings.skin === null && same(rowsOf('notes'), [[APP_SETTING_KEYS.theme, 'clinic']]) && same(await settings.skins(), {}));
check('the switch itself runs Override axHub with the value it flips to', await (async () => {
  const flip = itemOf(await screenOf('notes'), APP_SETTING_KEYS.override).flip!;
  const r = (await shell.run(flip.command, flip.args)) as any;
  const back = itemOf(r.settings, APP_SETTING_KEYS.override).flip!;
  return flip.args.on === true && r.settings.skin === 'clinic' && back.args.on === false;
})());
const reset = await say('reset appearance');
check('by voice: "reset appearance" restores the default: follows axHub, no pick, no row', reset.ok === true && reset.settings.skin === null && itemOf(reset.settings, APP_SETTING_KEYS.theme).value === STARTER_SKIN && pg.settings().length === 0, JSON.stringify(pg.settings()));
check('naming the app works from anywhere: "override axhub for to do"', (await say('override axhub for to do')).app === 'todo' && same(rowsOf('todo'), [[APP_SETTING_KEYS.override, true]]) && rowsOf('notes').length === 0);

/* ------------------------------------------------------------------ levels */

await say('notes settings');
const simple = await say('settings level simple');
check('by voice: "settings level simple" picks the level, saved as a row', simple.ok === true && simple.command === 'amberx.settings.level' && simple.settings.level === 'simple' && same(rowsOf('notes'), [[APP_SETTING_KEYS.level, 'simple']]));
check('at Simple the Appearance settings show and the Basic one is listed apart', itemOf(simple.settings, APP_SETTING_KEYS.override).shown && itemOf(simple.settings, APP_SETTING_KEYS.theme).shown && itemOf(simple.settings, APP_SETTING_KEYS.levelBar).shown === false);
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
check('a restarted shell reads what was saved on axHub', (await again.values('todo')).override === true && same(await again.skins(), { todo: STARTER_SKIN }));

/* ------------------------------------------------------------------ uninstalling leaves nothing */

await shell.run('amberx.settings.theme', { app: 'todo', theme: 'clinic' });
await say('open to do settings');
check('before: the app has rows and an open settings screen', rowsOf('todo').length === 2 && (await settings.leftovers('todo')).clean === false);
const gone = (await registry.uninstall('todo')) as any;
await settings.idle();
const left = await settings.leftovers('todo');
check('uninstalling an app removes its settings rows and its screen', gone.ok === true && gone.leftovers.clean === true && rowsOf('todo').length === 0 && left.clean && left.saved === false && left.open === false && (await settings.screen('todo')) === null, JSON.stringify([left, pg.settings()]));
await shell.run('amberx.settings.override', { app: 'notes', on: true });
check('an app the shell removes itself leaves none either', (await shell.uninstall('notes')).ok === true && (await settings.leftovers('notes')).clean && pg.settings().length === 0);
check('installed again, the app starts on the defaults', (await registry.install(TODO)).ok === true && same(await settings.values('todo'), { override: false, theme: STARTER_SKIN, level: 'basic', levelBar: true }));
check('Postgres was sent only the database\'s own statements, each under the shell\'s or an app\'s own owner', pg.sent.length > 30 && pg.sent.every((x) => x.owner === 'plugins/amberx-shell' || /^apps\/(notes|todo)$/.test(x.owner)), [...new Set(pg.sent.map((x) => x.owner))].join(', '));
check('settings rows were only ever under apps/<app>', pg.sent.filter((x) => x.name.startsWith('settings')).every((x) => x.owner.startsWith('apps/')));

/* ------------------------------------------------------------------ no store, a store that is away */

const lone = createAmberxShell();
lone.install({ id: 'notes', label: 'Notes', kind: 'app' });
const loneSettings = createAppSettings({ shell: lone, assets });
check('no database: the screen is there on its defaults', (await loneSettings.screen('notes'))!.sections[0]!.id === 'appearance' && (await loneSettings.leftovers('notes')).saved === null);
check('no database: a change answers not_available and nothing is kept', (await lone.run('amberx.settings.override', { app: 'notes' })).ok === false && ((await lone.run('amberx.settings.override', { app: 'notes' })) as any).code === 'not_available' && (await loneSettings.values('notes')).override === false);
check('the settings commands are added once: a second set on one shell is refused', (() => { try { createAppSettings({ shell: lone, assets }); return false; } catch { return true; } })());

/* ------------------------------------------------------------------ the look of an app that overrides axHub */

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

console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ ${APP_SETTINGS_FRAME}: ${passed} checks`);
if (failed) (globalThis as any).process.exit(1);
}

void main();
