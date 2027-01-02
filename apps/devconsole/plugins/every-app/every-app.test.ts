/**
 * Every App, end to end: the real host with the walls between users, the Dev Console app with Build Studio loaded the
 * way the console loads it, and Every App loaded on its own as the console loads a plugin that names no app. The rows
 * are in the host's database stand-in (Postgres on axHub in the console).
 *
 *   npx -y tsx apps/devconsole/plugins/every-app/every-app.test.ts
 *
 * Fails when:
 *   - the folder breaks the plugin contract (amberx-plugin@1), is not a plugin on its own with the icon "checklist"
 *     (a name no other app or plugin has), draws a settings screen or a frame of its own, or a setting has no plain
 *     name or default, or names a level
 *   - the starting lines are not there, or come back after Brett emptied the list
 *   - add, change, reorder, group, search, switch off, delete with undo, or what a line said before (and putting it
 *     back) do not do what they say, by a command and by voice ("every app gets a search box")
 *   - a user (not Brett) can read or change any of it, by a command or by voice
 *   - the lines that fit an app, a plugin or a picked one are wrong, or the builds' read goes on when the store cannot
 *     be read instead of failing loudly
 *   - Check does not ask a run on his subscription, or the page does not show which apps have a line and which do not
 *   - Plan the missing ones does not put them into a Build Studio plan, or that plan is queued
 *   - adding or changing a line starts a build, or anything of Build Studio's runs
 *   - its page is not a page@1 document in any state or size, a press is not a registered command, a tool is not in
 *     the one toolbar list (desktop-toolbar@1), or a text field of it is one that does not wrap
 *   - one row or command is left after it is uninstalled
 *   - it does not wear the shared pieces (the polish pass, build p-1bf9c395): its header is not the banner title bar,
 *     a grid is not in a section card or has no empty state of its own, a check that waits or runs does not show on
 *     the lines it reads as the shared status animation with its word, or the polish check (framework/libs/polish/
 *     check.ts) finds keyframes, times or sounds of its own in its files, with no known offenders list to hide behind
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { CONSOLE_PERSON, createAccounts, userIdOf, type Person } from '../../../../framework/core/amberx-accounts';
import { createAppRegistry } from '../../../../framework/core/amberx-apps';
import { createAmberxDb } from '../../../../framework/core/amberx-db';
import { standInData, standInWalls } from '../../../../framework/core/amberx-db-standin';
import { checkPlugins } from '../../../../framework/core/amberx-plugin-contract';
import { createPluginLoader } from '../../../../framework/core/amberx-plugin-loader';
import { SHELL_STORE_OWNER, createAmberxShell } from '../../../../framework/core/amberx-shell';
import { toolbarProblems, toolbarView } from '../../../../framework/core/desktop-toolbar';
import { ICON_NAMES } from '../../../../framework/core/icon-names';
import { pageActions, pageProblems } from '../../../../framework/core/engines/page';
import { loadHostFiles } from '../../server/files';
import { HOST_DOMAIN, HOST_ENV, createHost, wallSign, type HostRequest } from '../../server/host';
import { pluginSource } from '../../server/plugins';
import { createUserHost } from '../../server/user-desks';
import { EveryAppStoreError, STARTING_LINES, linesFor, type LinesReader } from './store';
import { toolsOf } from './screen';
import { polishFindingsInText } from '../../../../framework/libs/polish/check';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
const ID = 'every-app';
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)}` : ''}`);
}

const SECRET = 's'.repeat(40);
const NOW = 1_800_000_000;
const env = (n: string) => ({ [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1' } as Record<string, string>)[n];

async function world() {
  const asking = new AsyncLocalStorage<Person>();
  const sql = standInWalls(standInData());
  const db = createAmberxDb({ sql, user: () => userIdOf(asking.getStore()) });
  await asking.run(CONSOLE_PERSON, () => db.migrate());
  const as = <T>(p: Person, run: () => Promise<T>) => asking.run(p, run);
  const files = loadHostFiles();
  const shell = createAmberxShell({ db });
  const accounts = createAccounts({ store: () => db.store(SHELL_STORE_OWNER), cacheMs: 0 });
  const loader = createPluginLoader({ shell, source: pluginSource(files.plugins) });
  const apps = createAppRegistry({ shell, catalog: files.apps as any[], loader });
  const restored = await as(CONSOLE_PERSON, () => apps.restore());
  const people = createUserHost({ db, apps: files.apps, plugins: [], assets: files.assets, build: () => 'test', accounts, as });
  shell.extend(people.commands);
  const loaded = await as(CONSOLE_PERSON, () => loader.load(ID));
  const host = createHost({ shell, apps, env, now: () => NOW, page: files.page, assets: files.assets, accounts, users: people.users, as });

  const session = (user: string, role: 'admin' | 'user') => ({ host: HOST_DOMAIN, 'x-auth-via': 'session', 'x-auth-user': user, 'x-auth-role': role, 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, user, role, '*', HOST_DOMAIN, NOW), accept: 'application/json' });
  type Who = [string, 'admin' | 'user'];
  const call = async (who: Who, method: string, url: string, body?: unknown) => {
    const headers: Record<string, string> = session(who[0], who[1]);
    const r = await asking.exit(() => host.handle({ method, url, headers, body: body === undefined ? '' : JSON.stringify(body) } as HostRequest));
    let data: Record<string, any> = {};
    try { data = JSON.parse(r.body); } catch { data = { raw: r.body }; }
    return { status: r.status, data, body: r.body };
  };
  const run = async (who: Who, command: string, args: Record<string, unknown> = {}) => (await call(who, 'POST', '/api/shell/run', { command, args })).data;
  const say = async (who: Who, text: string) => (await call(who, 'POST', '/api/shell/voice', { text })).data;
  return { as, db, shell, accounts, loader, loaded, restored, apps, host, call, run, say, files };
}

const BRETT: [string, 'admin'] = ['brett', 'admin'];
const SAM: [string, 'user'] = ['sam', 'user'];

/** A stand-in table for the builds' read: rows by id. */
const tableOf = (rows: Record<string, unknown>): LinesReader => ({ rows: async () => Object.keys(rows), get: async (id: string) => rows[id] ?? null });
const line = (id: string, more: Record<string, unknown> = {}) => ({ $axf: 'every-app-line@1', id, name: id, text: `${id} text`, for: 'both', picked: [], on: true, group: 'General', order: 1, version: 1, createdAt: '2027-01-01T00:00:00.000Z', updatedAt: '2027-01-01T00:00:00.000Z', by: 'Brett', ...more });
const thrown = async (f: () => Promise<unknown>): Promise<any> => { try { await f(); return null; } catch (e) { return e; } };

async function main() {
  /* ------------------------------------------------------------------ the builds' read, on its own */
  const rows = {
    'l-all': line('l-all', { order: 1 }),
    'l-apps': line('l-apps', { for: 'apps', order: 2 }),
    'l-plugins': line('l-plugins', { for: 'plugins', order: 3 }),
    'l-picked': line('l-picked', { for: 'picked', picked: ['rules', 'users'], order: 4 }),
    'l-off': line('l-off', { on: false, order: 5 }),
    'l-gone': line('l-gone', { order: 6, deletedAt: '2027-01-01T00:00:01.000Z', deletedBy: 'Brett' }),
  };
  const ids = (ls: Array<{ id: string }>) => ls.map((l) => l.id).join(',');
  check('an app gets the lines for every app and for both, in order, and none that is off or deleted', ids(await linesFor(tableOf(rows), { kind: 'app', id: 'notes' })) === 'l-all,l-apps', ids(await linesFor(tableOf(rows), { kind: 'app', id: 'notes' })));
  check('a plugin gets the lines for every plugin and for both', ids(await linesFor(tableOf(rows), { kind: 'plugin', id: 'sandbox' })) === 'l-all,l-plugins');
  check('a picked one gets its picked line too', ids(await linesFor(tableOf(rows), { kind: 'plugin', id: 'rules' })) === 'l-all,l-plugins,l-picked' && ids(await linesFor(tableOf(rows), { kind: 'app', id: 'users' })) === 'l-all,l-apps,l-picked');
  const fit = (await linesFor(tableOf(rows), { kind: 'app', id: 'notes' }))[0]!;
  check('a build reads the name, what it is, who it is for and the group', fit.name === 'l-all' && fit.text === 'l-all text' && fit.for === 'both' && fit.group === 'General');
  rows['l-all'] = line('l-all', { order: 1, name: 'Changed just now' });
  check('it reads the store as it is at that moment', (await linesFor(tableOf(rows), { kind: 'app', id: 'notes' }))[0]!.name === 'Changed just now');
  const down = await thrown(() => linesFor({ rows: async () => { throw new Error('connection refused'); }, get: async () => null }, { kind: 'app', id: 'notes' }));
  check('a store that cannot be read fails loudly, and says a build waits', down instanceof EveryAppStoreError && down.code === 'store_unreadable' && /connection refused/.test(down.message) && /waits/.test(down.message) && /never goes on without/.test(down.message), down?.message);
  const rowDown = await thrown(() => linesFor({ rows: async () => ['l-all'], get: async () => { throw new Error('timeout'); } }, { kind: 'app', id: 'notes' }));
  check('a row that cannot be read fails loudly too', rowDown instanceof EveryAppStoreError && /timeout/.test(rowDown.message));
  const bad = await thrown(() => linesFor(tableOf({ ...rows, junk: { hello: 1 } }), { kind: 'app', id: 'notes' }));
  check('a row that is not a line fails loudly: never part of the list', bad instanceof EveryAppStoreError && /junk/.test(bad.message));
  check('no store handed in fails loudly', (await thrown(() => linesFor(null as any, { kind: 'app', id: 'x' }))) instanceof EveryAppStoreError);

  /* ------------------------------------------------------------------ the folder */
  const w = await world();
  const { run, say, call } = w;
  const folder = w.files.plugins.find((f: any) => f.folder === ID)!;
  check('the host finds the folder', !!folder);
  const report = checkPlugins(w.files.plugins.map((f: any) => ({ folder: f.folder, manifest: f.manifest, files: f.files, load: f.load })));
  check('every Dev Console plugin folder keeps the contract, this one too', report.ok, (report as any).problems);
  check('it loads on its own', w.loaded.ok, w.loaded);
  const man = folder.manifest as any;
  check('it is a plugin on its own, for the owner, in one window', man.app === undefined && man.audience === 'owner' && man.single === true);
  const tiles = (await w.as(CONSOLE_PERSON, () => w.shell.desktop())).tiles;
  check('it has its own icon on the desktop: checklist', tiles.some((t: any) => t.id === ID && t.icon === 'checklist') && ICON_NAMES.includes('checklist' as any), tiles.map((t: any) => `${t.id}:${t.icon}`));
  const others = [...w.files.plugins.filter((f: any) => f.folder !== ID).map((f: any) => (f.manifest as any).icon), ...(w.files.apps as any[]).map((a) => a.icon)];
  check('no other app or plugin has that icon', !others.includes('checklist'), others);
  check('its code is its own: index, screen and store, no test shipped as code', Object.keys(folder.files).sort().join(',') === 'index.ts,screen.ts,store.ts', Object.keys(folder.files));
  check('it draws no settings screen and no frame of its own', Object.values(folder.files).every((src: any) => !/settingsPage|kind:\s*'settings'|desktop-titlebar|drawTitleBar|window-frame/.test(src)));
  check('every command has words to say, and says what it does', man.commands.every((c: any) => Array.isArray(c.phrases) && c.phrases.length && ['read', 'change', 'remove', 'host'].includes(c.effect)), man.commands.filter((c: any) => !c.phrases?.length || !c.effect).map((c: any) => c.id));
  check('its page, the run\'s two commands and the dialog\'s close are never tools of axHub', ['screen', 'check.take', 'check.report', 'dialog.close'].every((id) => man.commands.find((c: any) => c.id === id)?.effect === 'host'));
  check('every action is through axHub too: the rest are read or change', man.commands.filter((c: any) => c.effect !== 'host').length >= 25);
  check('it lists its settings, each with a plain name, a default and a section (a level is read and ignored)', man.settings.length >= 3 && man.settings.every((s: any) => s.label && s.default !== undefined && s.section) && w.shell.commands().some((c) => c.id === `${ID}.settings`));
  check('it starts on a settings style the framework has', man.settingsStyle === 'agent-x');
  check('its title bar is the banner with its own live pieces', man.titleBar.middle.some((p: any) => p.kind === 'title') && man.titleBar.right.some((p: any) => p.kind === 'count') && man.titleBar.right.some((p: any) => p.kind === 'badge'));
  const registered = new Set(w.shell.commands(ID).map((c) => c.id));
  for (const c of man.commands) check(`${ID}.${c.id} is a registered command`, registered.has(`${ID}.${c.id}`));

  /* ------------------------------------------------------------------ the starting lines */
  let p = await run(BRETT, `${ID}.screen`, { width: 1200, height: 800 });
  check('its page is a page@1 document with its mapped asset', p.ok && p.kind === 'page' && p.screen === ID && p.asset === 'page:every-app.list' && !pageProblems(p).length, pageProblems(p));
  let all = (await run(BRETT, `${ID}.list`)).lines as any[];
  check('the starting lines are there, in order', all.length === STARTING_LINES.length && all.map((l) => l.id).join(',') === STARTING_LINES.map((l) => l.id).join(','), all?.map((l) => l.name));
  for (const words of ['floating window that goes full screen', 'banner title bar', 'seven styles', 'shared toolbar', 'drawn from the skin', 'by voice and through axhub', 'works on the phone', 'text always wraps']) {
    check(`a starting line says: ${words}`, all.some((l) => l.name.toLowerCase().includes(words)));
  }
  const wraps = all.find((l) => l.name === 'Text always wraps');
  check('"text always wraps" is a line, for every app and plugin, on', wraps && wraps.for === 'both' && wraps.on === true && /shared text field/.test(wraps.text), wraps);
  const editLine = all.find((l) => l.id === 'l-edit-mode');
  check('"Every piece of the screen can be changed in edit mode" is a shipped line, in those words, for every app and plugin, on', editLine && editLine.name === 'Every piece of the screen can be changed in edit mode' && editLine.for === 'both' && editLine.on === true && /"edit": \{ "fixed"/.test(editLine.text), editLine);
  const settingsLine = all.find((l) => l.id === 'l-settings-style');
  check('the settings line says the drop-down, the sections that fold, search and no levels', /Settings style drop-down/.test(settingsLine.text) && /fold/.test(settingsLine.text) && /search/.test(settingsLine.text) && /no levels/.test(settingsLine.text));
  check('the page shows them under their groups', ['g-window', 'g-settings', 'g-tools', 'g-look', 'g-voice', 'g-phone'].every((g) => p.blocks.some((b: any) => b.kind === 'section' && b.id === g)), p.blocks.map((b: any) => b.id));
  check('the title bar gets its live values', p.titleBar?.title === 'What every app gets' && p.titleBar.on.value === STARTING_LINES.length && p.titleBar.check.text === 'Not checked', p.titleBar);

  /* ------------------------------------------------------------------ adding never starts a build */
  const plansBefore = ((await run(BRETT, 'build-studio.plans')).plans ?? []).length;
  const ranOther: string[] = [];
  const stopWatch = w.shell.ran((command) => { if (!command.startsWith(`${ID}.`)) ranOther.push(command); });
  const typed = await run(BRETT, `${ID}.add`, { name: 'a help page', text: 'Every app has a help page that says what it does.', group: 'Help' });
  check('a line is added by typing, for every app and plugin', typed.ok && typed.line.name === 'A help page' && typed.line.for === 'both' && typed.line.group === 'Help' && typed.built === false, typed);
  const spoken = await say(BRETT, 'every app gets a search box');
  check('by voice: "every app gets a search box"', spoken.ok && spoken.line?.name === 'A search box' && spoken.line.for === 'both' && /gets this: a search box/i.test(spoken.line.text), spoken);
  const plug = await say(BRETT, 'every plugin gets an uninstall test');
  check('by voice: "every plugin gets …" is for every plugin', plug.ok && plug.line?.for === 'plugins' && plug.line.name === 'An uninstall test', plug);
  check('the same line twice is refused', (await run(BRETT, `${ID}.add`, { name: 'A search box' })).ok === false);
  stopWatch();
  check('adding a line never starts a build: nothing else ran, no plan was made', !ranOther.length && ((await run(BRETT, 'build-studio.plans')).plans ?? []).length === plansBefore, ranOther);

  /* ------------------------------------------------------------------ change, reorder, group, search, off */
  const renamed = await say(BRETT, 'rename line a search box to A search box at the top');
  check('change a line by voice: rename it', renamed.ok && renamed.line?.name === 'A search box at the top', renamed);
  const changed = await run(BRETT, `${ID}.change`, { line: 'a search box at the top', text: 'Every screen with a list has a search box in its toolbar.' });
  check('change what a line is', changed.ok && changed.line.text === 'Every screen with a list has a search box in its toolbar.' && changed.changed.join() === 'text', changed);
  all = (await run(BRETT, `${ID}.list`)).lines;
  const n = all.length;
  check('a new line goes at the end', all[n - 1].name === 'An uninstall test' && all[n - 2].name === 'A search box at the top');
  const up = await say(BRETT, 'move line a search box at the top up');
  all = (await run(BRETT, `${ID}.list`)).lines;
  check('reorder by voice: up one', up.ok && all[n - 3].name === 'A search box at the top' && all.map((l: any) => l.order).join() === all.map((_: any, i: number) => i + 1).join(), all.map((l: any) => l.name));
  await run(BRETT, `${ID}.move`, { line: 'a search box at the top', to: 1 });
  all = (await run(BRETT, `${ID}.list`)).lines;
  check('reorder: to the top', all[0].name === 'A search box at the top' && all[1].id === STARTING_LINES[0]!.id);
  const grouped = await say(BRETT, 'group line a search box at the top in the group tools');
  check('group a line by voice', grouped.ok && grouped.line?.group === 'Tools', grouped);
  p = await run(BRETT, `${ID}.screen`, { width: 1200 });
  const tools = p.blocks.find((b: any) => b.id === 'g-tools');
  check('it is shown under that group', tools && tools.blocks[0].rows.some((r: any) => r.cells[1].text === 'A search box at the top') && tools.badge === 2, tools);
  await run(BRETT, `${ID}.search`, { text: 'wraps' });
  p = await run(BRETT, `${ID}.screen`, { width: 1200 });
  const shownRows = p.blocks.filter((b: any) => b.kind === 'section').flatMap((b: any) => b.blocks.flatMap((g: any) => g.rows));
  check('search shows only the lines that match', shownRows.length === 1 && shownRows[0].cells[1].text === 'Text always wraps' && /wraps/.test(p.titleBar.title), shownRows.map((r: any) => r.cells[1].text));
  await run(BRETT, `${ID}.search`, { text: 'nothing like this' });
  p = await run(BRETT, `${ID}.screen`, { width: 1200 });
  check('a search that finds nothing says so, with the way back', p.blocks.some((b: any) => b.kind === 'state' && /No line matches/.test(b.title) && b.actions[0].command === `${ID}.search`) && !pageProblems(p).length);
  await say(BRETT, 'clear the line search');
  await say(BRETT, 'show the lines as one list');
  p = await run(BRETT, `${ID}.screen`, { width: 1200 });
  const allCard = p.blocks.find((b: any) => b.kind === 'section' && b.id === 'all');
  check('one list: a single grid with a group column, in one "All lines" card', allCard && allCard.badge === all.length && allCard.blocks.length === 1 && allCard.blocks[0].kind === 'grid' && allCard.blocks[0].id === 'lines' && allCard.blocks[0].columns.some((c: any) => c.id === 'group') && allCard.blocks[0].rows.length === all.length && !p.blocks.some((b: any) => b.kind === 'grid') && !pageProblems(p).length, p.blocks.map((b: any) => `${b.kind}:${b.id}`));
  await run(BRETT, `${ID}.group.by`, { by: 'group' });
  await say(BRETT, 'fold the group look');
  p = await run(BRETT, `${ID}.screen`, { width: 1200 });
  check('a group folds, and unfolds', p.blocks.find((b: any) => b.id === 'g-look')?.folded === true && (await say(BRETT, 'unfold the group look')).ok);

  const off = await say(BRETT, 'switch off line text always wraps');
  check('switch a line off by voice: it stays in the list', off.ok && off.line?.on === false && (await run(BRETT, `${ID}.list`)).lines.some((l: any) => l.name === 'Text always wraps'), off);
  const forApp = await run(BRETT, `${ID}.lines`, { app: 'notes' });
  check('a line that is off is for no build', forApp.ok && !forApp.lines.some((l: any) => l.id === 'l-text-wraps') && forApp.lines.some((l: any) => l.name === 'A help page'), forApp);
  await run(BRETT, `${ID}.on`, { line: 'text always wraps' });

  /* ------------------------------------------------------------------ fits: an app, a plugin, a picked one */
  await run(BRETT, `${ID}.add`, { name: 'A rules link', text: 'Links to the rules it follows.', for: 'picked', picked: 'build-studio, sandbox' });
  const fa = (await run(BRETT, `${ID}.lines`, { app: 'notes' })).lines.map((l: any) => l.name);
  const fp = (await run(BRETT, `${ID}.lines`, { plugin: 'rules' })).lines.map((l: any) => l.name);
  const fpk = (await say(BRETT, 'what does the plugin sandbox get')).lines?.map((l: any) => l.name) ?? [];
  check('an app gets what is for every app and both, not plugins only or picked', fa.includes('A help page') && fa.includes('Text always wraps') && !fa.includes('An uninstall test') && !fa.includes('A rules link'), fa);
  check('a plugin gets what is for every plugin and both', fp.includes('An uninstall test') && fp.includes('A help page') && !fp.includes('A rules link'), fp);
  check('a picked one gets its line, by voice too', fpk.includes('A rules link') && fpk.includes('An uninstall test'), fpk);

  /* ------------------------------------------------------------------ delete with undo; what it said before */
  const del = await say(BRETT, 'delete line a help page');
  all = (await run(BRETT, `${ID}.list`)).lines;
  check('delete a line by voice: it leaves the list', del.ok && !all.some((l: any) => l.name === 'A help page') && all.map((l: any) => l.order).join() === all.map((_: any, i: number) => i + 1).join(), del);
  p = await run(BRETT, `${ID}.screen`, { width: 1200 });
  const undoTool = p.blocks[0].groups.flatMap((g: any) => g.items).find((i: any) => i.id === 'undo');
  check('Undo is in the toolbar after a delete', undoTool && undoTool.command === `${ID}.undo`, p.blocks[0]);
  const back = await say(BRETT, 'bring the line back');
  check('undo brings it back', back.ok && back.line?.name === 'A help page' && (await run(BRETT, `${ID}.list`)).lines.some((l: any) => l.name === 'A help page'), back);
  check('with nothing deleted, undo says so and changes nothing', /no deleted line/.test((await run(BRETT, `${ID}.undo`)).said));

  const hist = await say(BRETT, 'what did line a search box at the top say before');
  check('what a line said before, by voice', hist.ok && hist.versions.length >= 4 && hist.versions.some((v: any) => v.name === 'A search box') && /Before, it said/.test(hist.said), hist.versions?.map((v: any) => `${v.v}:${v.action}:${v.name}`));
  p = await run(BRETT, `${ID}.screen`, { width: 1200 });
  check('its versions are in a dialog, with Put this back on older ones', p.dialog?.id === 'history' && p.dialog.blocks[0].rows.length === hist.versions.length && p.dialog.blocks[0].rows.slice(1).every((r: any) => r.action?.command === `${ID}.revert`) && !pageProblems(p).length, pageProblems(p));
  const first = hist.versions[hist.versions.length - 1];
  const rev = await run(BRETT, `${ID}.revert`, { line: 'a search box at the top', version: first.v });
  check('put back what it said first: its name and what it was', rev.ok && rev.line.name === 'A search box' && /gets this: a search box/i.test(rev.line.text), rev);
  check('and that is a version too', (await run(BRETT, `${ID}.history`, { line: 'a search box' })).versions[0].action === 'reverted');
  await run(BRETT, `${ID}.dialog.close`);

  /* ------------------------------------------------------------------ only Brett changes it */
  await call(SAM, 'GET', '/api/shell');
  await run(BRETT, 'amberx.users.open');
  const before = JSON.stringify((await run(BRETT, `${ID}.list`)).lines);
  const tries = [
    await run(SAM, `${ID}.add`, { name: 'Sam was here' }), await run(SAM, `${ID}.remove`, { line: 'a help page' }),
    await run(SAM, `${ID}.list`), await run(SAM, `${ID}.screen`, { width: 800 }), await run(SAM, `${ID}.check`),
    await say(SAM, 'every app gets sam was here'), await say(SAM, 'delete line a help page'),
  ];
  check('a user is refused every one of these', tries.every((t) => t.ok === false), tries.map((t) => t.code));
  check('and nothing changed', JSON.stringify((await run(BRETT, `${ID}.list`)).lines) === before);
  const samShell = (await call(SAM, 'GET', '/api/shell')).data;
  check('it is not in a user\'s shell at all', !(samShell.commands ?? []).some((c: any) => c.id.startsWith(`${ID}.`)) && !(samShell.desktop?.tiles ?? []).some((t: any) => t.id === ID));

  /* ------------------------------------------------------------------ check, and the plan */
  const asked = await run(BRETT, `${ID}.check`);
  check('Check asks a run on his subscription, on Opus, and builds nothing', asked.ok && asked.check.state === 'waiting' && asked.check.runsOn === 'subscription' && asked.check.model === 'opus' && asked.built === false, asked);
  check('a second press while one waits asks nothing new', /waiting for its run already/.test((await say(BRETT, 'check every app')).said));
  p = await run(BRETT, `${ID}.screen`, { width: 1200 });
  check('the page and the title bar say it is waiting', p.blocks.some((b: any) => b.id === 'check' && /waiting/.test(b.title)) && p.titleBar.check.text === 'Check waiting');
  {
    // loading, the shared way: each line the check reads shows it is waiting (status animation + its word), never a blank
    const rows = p.blocks.filter((b: any) => b.kind === 'section').flatMap((b: any) => b.blocks.flatMap((g: any) => g.rows));
    const onRows = rows.filter((r: any) => r.cells[3]?.chip?.label === 'On');
    const offRows = rows.filter((r: any) => r.cells[3]?.chip?.label === 'Off');
    check('while a check waits, every line it reads wears the waiting animation and says so in a word', onRows.length > 0 && onRows.every((r: any) => r.anim === 'waiting' && r.cells[4].chip.label === 'Check waiting' && r.cells[4].chip.anim === 'waiting'), onRows.map((r: any) => [r.id, r.anim, r.cells[4]?.chip]));
    check('a line that is off is not read by the check, so it does not wait', offRows.every((r: any) => r.anim === undefined && r.cells[4].chip.anim === undefined));
  }
  const taken = await run(BRETT, `${ID}.check.take`, { by: 'test run' });
  check('the run takes it with a brief: every line, the apps and the one way to answer', taken.ok && taken.check.id === asked.check.id && /l-text-wraps/.test(taken.brief) && /every-app\.check\.report/.test(taken.brief) && /Change nothing/.test(taken.brief) && taken.check.targets.some((t: any) => t.id === ID), taken.brief);
  check('nothing else waits', (await run(BRETT, `${ID}.check.take`)).check === null);
  const reported = await run(BRETT, `${ID}.check.report`, {
    id: asked.check.id,
    targets: [{ id: 'rules', label: 'Rules', kind: 'plugin' }],
    results: [
      { line: 'l-text-wraps', has: ['every-app', 'devconsole'], missing: ['rules', 'sandbox-nope'], notes: 'Rules draws a one-line field for its search.' },
      ...taken.check.lines.filter((l: any) => l.id !== 'l-text-wraps').map((l: any) => ({ line: l.id, has: ['every-app'], missing: [] })),
    ],
  });
  check('the run says what it found', reported.ok && /1 thing missing/.test(reported.said), reported);
  check('a second answer is not taken', (await run(BRETT, `${ID}.check.report`, { id: asked.check.id, results: [] })).ok === false);
  await run(BRETT, `${ID}.show`, { line: 'text always wraps' });
  p = await run(BRETT, `${ID}.screen`, { width: 1200 });
  const wrapRow = p.blocks.filter((b: any) => b.kind === 'section').flatMap((b: any) => b.blocks.flatMap((g: any) => g.rows)).find((r: any) => r.id === 'l-text-wraps');
  const apps = wrapRow?.detail?.find((b: any) => b.id === 'apps-l-text-wraps');
  check('each line shows which apps have it and which do not', wrapRow && wrapRow.cells[4].chip.label === 'Has 2' && wrapRow.cells[4].chips[0].label === 'Missing 1' && /Has it \(2 of \d+\): /.test(apps?.text) && /Every App/.test(apps.text) && /Dev Console/.test(apps.text) && /Missing it \(1\): Rules/.test(apps.text) && /one-line field/.test(apps.text), apps ?? wrapRow);
  check('the toolbar has Check with the count missing, and Plan the missing ones', p.blocks[0].groups.flatMap((g: any) => g.items).some((i: any) => i.id === 'check' && i.label === 'Check (1)') && p.blocks[0].groups.flatMap((g: any) => g.items).some((i: any) => i.id === 'plan' && i.command === `${ID}.plan`));
  check('the title bar says what is missing', p.titleBar.check.text === '1 missing' && p.titleBar.check.tone === 'warning');

  const early = await run(BRETT, `${ID}.plan`);
  check('while the old Build Studio drives, the plan is refused with its reason and nothing is planned', early.ok === false && /old Build Studio is driving/.test(early.message) && /Nothing was planned/.test(early.message), early);
  const driven = await run(BRETT, 'build-studio.driver.take', { snapshot: { state: { items: [], pipeline: { id: 'none', state: 'off' } } }, confirm: true, by: 'test' });
  check('(the test switches Build Studio\'s driver over)', driven.ok, driven);
  const queueBefore = JSON.stringify((await run(BRETT, 'build-studio.queue.show')));
  const planned = await say(BRETT, 'plan the missing ones');
  check('the button puts the missing ones into a Build Studio plan', planned.ok && planned.plan?.id && planned.plan.steps === 1 && planned.queued === false, planned);
  const bp = await run(BRETT, 'build-studio.plan', { id: planned.plan.id });
  check('the plan is saved as planned, with one step for Rules holding the line', bp.ok && bp.plan.status === 'planned' && /Rules: Text always wraps/.test(JSON.stringify(bp.plan.steps)) && /shared text field/.test(JSON.stringify(bp.plan.steps)), bp.plan ?? bp);
  check('and not queued', JSON.stringify((await run(BRETT, 'build-studio.queue.show'))) === queueBefore && !/queued/.test(String(bp.plan.status)));
  const one = await run(BRETT, `${ID}.plan`, { line: 'a help page' });
  check('a line nothing misses makes no plan', one.ok && /Nothing is missing/.test(one.said) && !one.plan);

  /* ------------------------------------------------------------------ the page in every state */
  const states: Array<[string, () => Promise<unknown>]> = [
    ['add form', () => run(BRETT, `${ID}.new`)],
    ['edit form', () => run(BRETT, `${ID}.edit`, { line: 'text always wraps' })],
    ['history', () => run(BRETT, `${ID}.history`, { line: 'text always wraps' })],
    ['plain', () => run(BRETT, `${ID}.dialog.close`)],
  ];
  for (const [name, go] of states) {
    await go();
    for (const width of [390, 1200, 2400]) {
      const doc = await run(BRETT, `${ID}.screen`, { width, height: 800 });
      check(`the page (${name}, ${width} wide) is a page@1 document`, doc.ok && !pageProblems(doc).length, pageProblems(doc));
      const presses = pageActions(doc);
      check(`every press of it (${name}, ${width} wide) is a registered command`, presses.length > 5 && presses.every((a) => registered.has(a.command)), presses.filter((a) => !registered.has(a.command)).map((a) => a.command));
      check(`no tool sits above the list but in its one toolbar (${name}, ${width})`, doc.blocks[0].kind === 'toolbar' && doc.blocks[0].id === 'main' && !doc.blocks.some((b: any) => b.kind === 'head' || b.kind === 'actions'));
      if (doc.dialog?.blocks?.[0]?.kind === 'form') {
        const fields = doc.dialog.blocks[0].fields;
        check(`every text field of the form wraps (${name})`, fields.every((f: any) => f.kind !== 'text') && fields.filter((f: any) => f.kind === 'area').length === 4, fields.map((f: any) => f.kind));
      }
      if (width === 390) check(`a phone gets fewer columns (${name})`, doc.narrow === true && doc.blocks.filter((b: any) => b.kind === 'section').every((s: any) => s.blocks.every((g: any) => g.columns.length === 3 && g.rows.every((r: any) => r.cells.length === 3))));
    }
  }
  const form = await (async () => { await run(BRETT, `${ID}.new`); return run(BRETT, `${ID}.screen`, { width: 1200 }); })();
  const save = form.dialog.blocks[0].actions[0];
  const viaForm = await run(BRETT, save.command, { ...(save.args ?? {}), name: 'a status word', text: 'Every status is a word as well as a colour.', for: 'both', group: 'Look', picked: '' });
  check('the form\'s Add sends what was typed', viaForm.ok && viaForm.line.name === 'A status word' && viaForm.line.group === 'Look', viaForm);

  // the tools, as the shared toolbar piece takes them
  const input = toolsOf({ ui: { open: '', search: 'x', groupBy: 'group', folded: [], dialog: null, said: '' }, lines: [], done: null, deleted: null });
  const problems = toolbarProblems(input, { place: 'top', commands: [...registered] });
  check('its tools are one desktop-toolbar@1 list: Add, Search, Group, Check', !problems.length && ['add', 'search', 'group-by', 'check'].every((id) => toolbarView(input as any, { place: 'top' }).groups.some((g: any) => g.tools.some((t: any) => t.id === id))), problems);

  // the list could not be read: the page says so and nothing breaks
  const tableDown = { rows: async () => { throw new Error('axHub did not answer'); } };
  const broken = await (await import('./screen')).pageOf({ width: 1200 }, { engines: w.shell.engines ?? { get: () => ({}) } } as any, { ui: { open: '', search: '', groupBy: 'group', folded: [], dialog: null, said: '' }, lines: null, error: 'axHub did not answer', latest: null, done: null, deleted: null, history: null, settings: {}, now: Date.now() });
  void tableDown;
  check('a list that could not be read is an error state with the way on', broken.blocks.some((b: any) => b.kind === 'state' && b.state === 'error' && /could not be read/.test(b.title) && b.actions.length) && broken.titleBar.check.text === 'Not read' && !pageProblems(broken).length, pageProblems(broken));

  // the starting lines do not come back once he emptied the list
  for (const l of (await run(BRETT, `${ID}.list`)).lines) await run(BRETT, `${ID}.remove`, { line: l.id });
  p = await run(BRETT, `${ID}.screen`, { width: 1200 });
  check('an emptied list stays empty, and says how to add', (await run(BRETT, `${ID}.list`)).lines.length === 0 && p.blocks.some((b: any) => b.kind === 'state' && b.id === 'empty') && !pageProblems(p).length);
  await run(BRETT, `${ID}.undo`);

  /* ------------------------------------------------------------------ the shared pieces (the polish pass) */
  p = await run(BRETT, `${ID}.screen`, { width: 1200 });
  const grids = (bs: any[]): any[] => bs.flatMap((b: any) => (b.kind === 'grid' ? [b] : b.kind === 'section' ? grids(b.blocks) : []));
  check('header: the window\'s banner title bar, never a head drawn on the page', p.titleBar?.title && p.titleBar.on?.label && p.titleBar.check?.text && !p.blocks.some((b: any) => b.kind === 'head'), p.titleBar);
  check('cards: every grid of the page sits in a section card', !p.blocks.some((b: any) => b.kind === 'grid') && grids(p.blocks).length >= 1 && p.blocks.filter((b: any) => b.kind === 'section' && !b.folded).every((b: any) => grids(b.blocks).length === 1), p.blocks.map((b: any) => `${b.kind}:${b.id}:${b.folded}`));
  check('loading: every grid of the page names its own empty state, never a blank grid', grids(p.blocks).every((g: any) => g.empty?.kind === 'state' && g.empty.state === 'empty' && g.empty.title && g.empty.text));
  const firstLine = (await run(BRETT, `${ID}.list`)).lines[0];
  await run(BRETT, `${ID}.history`, { line: firstLine?.id });
  const hd = await run(BRETT, `${ID}.screen`, { width: 1200 });
  check('loading: the versions grid of the history dialog names its empty state too', hd.dialog?.blocks?.[0]?.empty?.state === 'empty' && !pageProblems(hd).length, [hd.ok, hd.message, hd.dialog?.id, pageProblems(hd)]);
  await run(BRETT, `${ID}.dialog.close`);
  {
    // the polish check on this plugin's own files, with no known offenders list: nothing of its own
    const here = dirname(fileURLToPath(import.meta.url));
    const files = readdirSync(here).filter((f) => /\.(?:ts|mjs|css|html)$/.test(f) && !/\.test\./.test(f));
    const findings = files.flatMap((f) => polishFindingsInText(`apps/devconsole/plugins/every-app/${f}`, readFileSync(join(here, f), 'utf8'), 'devconsole/plugins/every-app'));
    check('the polish check finds no keyframes, times or sounds of its own in its files (no known offenders list)', files.includes('screen.ts') && !findings.length, findings);
  }

  /* ------------------------------------------------------------------ uninstalling leaves nothing */
  const un = await w.as(CONSOLE_PERSON, () => w.loader.uninstall(ID));
  const lo = await w.as(CONSOLE_PERSON, () => w.loader.leftovers(ID));
  check('uninstalling removes its commands, its icon and every row it saved', un.ok && lo.clean && !w.shell.commands(ID).length && !(await w.as(CONSOLE_PERSON, () => w.shell.desktop())).tiles.some((t: any) => t.id === ID), lo);
  check('Build Studio\'s plan is Build Studio\'s: it stays', (await run(BRETT, 'build-studio.plan', { id: planned.plan.id })).ok);

  console.log(`${failed ? 'FAILED' : 'ok'}: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); proc.exit(1); });
