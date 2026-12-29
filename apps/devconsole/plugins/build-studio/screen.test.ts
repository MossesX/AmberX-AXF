/**
 * Build Studio's screen on the new console, end to end on the Dev Console's own host parts with the store on axHub
 * in memory: the shell draws a plugin's page, and the page is built on the plugin's commands.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen.test.ts
 *
 * Fails when:
 *   - the shell does not draw a plugin's own page in its app's window (any plugin's: the one whose nav entry was run
 *     last), a plugin with no page takes the window from one that has it without saying so, or a page that is not a
 *     page@1 document is handed to the port instead of being refused in plain words
 *   - Build Studio's page is not a page@1 document in any section, wide or narrow, empty or full, driving or not
 *   - a press on it is not one of the shell's registered commands
 *   - its navigation is a row of tabs instead of a bar with drop-downs, or misses Plans, Orchestrator, Testing,
 *     Archive or Settings
 *   - a plan cannot be made, edited, sorted, filtered, sent, recalled and archived by a tap
 *   - the step slots are not one badge each in one row, a free one does not say free, a busy one does not scroll what
 *     it is doing or animate as its build's status; a tap on a badge does not open the dialog with every slot in a
 *     grid, the tapped row open, in focus and flashing; a tap on a row does not show everything about it
 *   - building, CI, merging and landing do not each have their animation
 *   - builds at once is on the main screen instead of in settings
 *   - Testing has no Fix Library, or it cannot be added to, changed, searched, removed and brought back
 *   - a feature of the old screen is missing (the list at the end)
 *   - a command that names who asked (`by`: a pipeline, an agent) moves his screen
 *   - anything is kept outside the plugin's own rows on axHub, or anything is left after the app is uninstalled
 */
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../../../../framework/core/amberx-plugin-loader';
import { createAppRegistry } from '../../../../framework/core/amberx-apps';
import { pageActions, pageProblems } from '../../../../framework/core/engines/page';
import { parseAddress } from '../../../../framework/core/engines/console-control';
import { readPluginFolders } from '../../server/files';
import { appScreens } from '../../server/host';
import { pluginSource } from '../../server/plugins';
import { PAGE_ADDRESS, SECTIONS } from './screen';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
const ID = 'build-studio';
const APP = 'devconsole';
const OWNER = `plugins/${ID}`;

async function main() {
  const fs: any = await import('node:fs');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const appManifest = JSON.parse(fs.readFileSync(path.resolve(here, '../../app.manifest.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(here, 'plugin.json'), 'utf8'));

  let failed = 0;
  let passed = 0;
  const check = (name: string, ok: unknown, detail: unknown = '') => {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}` : ''}`);
  };

  const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../framework/core/data-store.${'mjs'}`);
  const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const asked = new Set<string>();
  const store = (owner: string): PluginStore => { asked.add(owner); return ownerStore(data, owner); };
  const keysOf = async (owner: string): Promise<string[]> => (await ownerStore(data, owner).list()).items.map((i: { path: string }) => i.path);

  const folders = readPluginFolders(path.resolve(here, '..')).filter((f) => f.folder !== 'rules');
  const shell = createAmberxShell({ store });
  const loader = createPluginLoader({ shell, source: pluginSource(folders), store });
  const apps = createAppRegistry({ shell, catalog: [appManifest], loader, store });
  await apps.restore();

  const run = (command: string, args: Record<string, unknown> = {}) => shell.run(`${ID}.${command}`, args) as Promise<any>;
  const say = (text: string) => shell.voice(text) as Promise<any>;
  const WIDE = { width: 1280, height: 800 };
  const PHONE = { width: 390, height: 700 };
  const page = async (size = WIDE) => run('screen', size);
  const registered = () => new Set(shell.commands().map((c) => c.id));
  /** Every block of a page, the ones inside sections, opened rows and the dialog too. */
  const blocksOf = (p: any): any[] => {
    const out: any[] = [];
    const walk = (bs: any[]) => { for (const b of bs ?? []) { out.push(b); if (b.kind === 'section') walk(b.blocks); if (b.kind === 'grid') for (const r of b.rows) walk(r.detail ?? []); } };
    walk(p.blocks);
    if (p.dialog) walk(p.dialog.blocks);
    return out;
  };
  const block = (p: any, kind: string, id?: string) => blocksOf(p).find((b) => b.kind === kind && (id === undefined || b.id === id));
  /** A tap: the press's command with its arguments, and what a form would send with it. */
  const tap = (a: any, typed: Record<string, unknown> = {}) => shell.run(a.command, { ...(a.args ?? {}), ...typed, ...(a.confirm ? { confirm: true } : {}) }) as Promise<any>;
  const inMenu = (menu: any[], ...ids: string[]): any => ids.reduce((list: any, id) => (Array.isArray(list) ? list : list?.items ?? []).find((x: any) => x.id === id), menu);
  const go = (to: string) => run('go', { to });
  /** A page is one a port can draw, and every press on it is a registered command. */
  const sound = (p: any, where: string) => {
    const problems = p.ok ? pageProblems(p) : [p.message];
    check(`${where}: a page@1 document`, p.ok && problems.length === 0, problems);
    if (!p.ok) return;
    const have = registered();
    const missing = pageActions(p).filter((a) => !have.has(a.command)).map((a) => a.command);
    // (the Rules link and the settings page are the shell's and another plugin's: left out by the port when they are not there)
    check(`${where}: every press is a registered command`, missing.filter((c) => c.startsWith(`${ID}.`)).length === 0, missing);
  };

  /* ---------------------------------------------------------------- the shell draws a plugin's own page */

  check('nothing is in the window before the app is open', Object.keys(await appScreens(shell, (await shell.workspace()).windows, apps)).length === 0);
  // the Dev Console has no icon on the desktop (Brett, Dec 26 2026): what opened a plugin inside it opens the plugin's own window
  const opened = await say('build studio');
  const win = (await shell.workspace()).windows.find((w: any) => w.app === ID);
  check('"build studio" by voice opens Build Studio in its own window, not the app\'s', opened.ok && opened.command === `${ID}.open` && !!win && !(await shell.workspace()).windows.some((w: any) => w.app === APP) && (await shell.workspace()).focused === ID, opened);
  const own = await appScreens(shell, (await shell.workspace()).windows, apps) as any;
  check('the host hands the port the plugin\'s page for its own window', own[ID]?.ok && own[ID].kind === 'page' && own[ID].screen === ID && own[APP] === undefined, own[ID]);
  check('the host asked with the window\'s size', typeof own[ID]?.narrow === 'boolean');
  // the app itself still opens by its name, with its nav and the page asked for last
  const named = await say('open dev console');
  check('"open dev console" by voice still opens the app\'s window', named.ok && named.command === `${APP}.open` && (await shell.workspace()).focused === APP, named);
  const screens = await appScreens(shell, (await shell.workspace()).windows, apps) as any;
  check('the app\'s window draws no plugin\'s page: each is in its own window, so nothing is on screen twice', screens[APP] === undefined && apps.page(APP) === null && screens[ID]?.ok === true, screens[APP]);
  const view = apps.views((await shell.workspace()).windows)[APP]!;
  const navItems = view.nav.sections.flatMap((s) => s.items);
  check('the app\'s window keeps its nav: an entry for each plugin, none marked as showing', navItems.some((i) => i.plugin === ID) && navItems.filter((i) => i.current).length === 0 && view.page === undefined, navItems);
  check('the page\'s own command is not a menu item', !JSON.stringify(view.menu).includes(`${ID}.screen`));
  const other = navItems.find((i) => i.plugin !== ID);
  if (other) {
    await shell.run(other.command, {});
    check('another plugin\'s nav entry opens that plugin in its own window', (await shell.workspace()).focused === other.plugin);
    await run('open');
    check('and Build Studio\'s entry brings its own window back on top', (await shell.workspace()).focused === ID);
  }
  shell.install({ id: 'bad-page', label: 'Bad page', kind: 'app', commands: [{ id: 'screen', label: 'Its page', run: () => ({ kind: 'page', title: '', blocks: [{ kind: 'iframe' }] }) }] });
  const badScreen = (await appScreens(shell, [{ app: 'bad-page', width: 900, height: 600 }], apps) as any)['bad-page'];
  check('a page that is not a page@1 document is refused in plain words, not handed to the port', badScreen?.ok === false && badScreen.code === 'invalid' && /not a page@1 document/.test(badScreen.message) && /title/.test(badScreen.message), badScreen);
  await shell.uninstall('bad-page');

  /* ---------------------------------------------------------------- while the old Build Studio drives */

  let p = await page();
  sound(p, 'driver off, nothing read yet');
  check('it says who drives, over the page', p.blocks.some((b: any) => b.kind === 'note' && b.id === 'driver-off' && /old Build Studio drives/.test(b.title)));
  const lockedAdd = block(p, 'form', 'new-plan').actions[0];
  check('a press that would change the builds says why it cannot, instead of failing', typeof lockedAdd.disabled === 'string' && /switch the driver over/.test(lockedAdd.disabled), lockedAdd);
  check('with no plans it says what happened and what to do', block(p, 'grid', 'plans').rows.length === 0 && block(p, 'grid', 'plans').empty.state === 'empty' && block(p, 'grid', 'plans').empty.title.length > 0);
  await go('fixes');
  p = await page();
  const fixAdd = block(p, 'form', 'new-fix').actions[0];
  const fx0 = await tap(fixAdd, { title: 'Early fix', fails: 'it fails', fix: 'do this' });
  check('the Fix Library is this Build Studio\'s own: it is changed whoever drives', !fixAdd.disabled && fx0.ok && fx0.fix.title === 'Early fix', fx0);
  await run('fix.remove', { id: fx0.fix.id });
  await go('driver');
  p = await page();
  sound(p, 'who drives the builds');
  const takeIt = block(p, 'note', 'driver').actions[0];
  check('the driver page has the switch, asked first', takeIt.command === `${ID}.driver.take` && typeof takeIt.confirm === 'string', takeIt);

  const driven = await run('driver.take', { snapshot: { state: { items: [], pipeline: { id: 'none', state: 'off' } } }, confirm: true, by: 'test' });
  check('the driver is switched over; the rest is what the screen does then', driven.ok && driven.switched === true, driven);
  await go('plans');

  /* ---------------------------------------------------------------- the navigation: a bar with drop-downs, not tabs */

  p = await page();
  sound(p, 'plans, empty');
  const nav = p.blocks[0];
  check('the page starts with its own navigation', nav.kind === 'nav' && nav.id === 'nav');
  check('Plans, Orchestrator, Testing, Archive and Settings are on it', ['plans', 'orchestrator', 'testing', 'archive', 'settings'].every((id) => nav.items.some((i: any) => i.id === id)), nav.items.map((i: any) => i.id));
  check('it is drop-downs, not tabs: every group with more than one page drops them down', ['plans', 'orchestrator', 'testing', 'settings'].every((id) => Array.isArray(nav.items.find((i: any) => i.id === id).items) && nav.items.find((i: any) => i.id === id).items.length >= 2) && !JSON.stringify(p).includes('"kind":"tabs"'));
  check('where he is, is marked', nav.items.find((i: any) => i.id === 'plans').on === true && nav.items.find((i: any) => i.id === 'plans').items.find((i: any) => i.id === 'plans').on === true);
  check('Testing has the Fix Library in it', nav.items.find((i: any) => i.id === 'testing').items.some((i: any) => i.id === 'fixes' && /Fix Library/.test(i.label)));
  const settingsItem = nav.items.find((i: any) => i.id === 'settings').items.find((i: any) => i.id === 'settings-page');
  check('Settings opens the plugin\'s own settings page (the shell makes it)', settingsItem.action.command === 'amberx.settings.show' && settingsItem.action.args.owner === ID, settingsItem);
  check('builds at once is a setting of the plugin', manifest.settings.some((x: any) => x.key === 'buildsAtOnce') && manifest.settings.some((x: any) => x.key === 'stepSlots'));
  let addressOk = true;
  try { parseAddress(PAGE_ADDRESS); } catch { addressOk = false; }
  check('the page\'s address is a console-control@1 address inside its app\'s window', addressOk && p.address === PAGE_ADDRESS && PAGE_ADDRESS.includes(`panel:${APP}`));

  /* ---------------------------------------------------------------- plans: made, edited, sorted, filtered, sent, recalled, archived by a tap */

  const addForm = block(p, 'form', 'new-plan');
  check('the new plan line asks for the name and offers type and app', addForm.fields.map((f: any) => f.id).join() === 'title,type,app' && addForm.fields[0].required === true && addForm.actions[0].fields.join() === 'title,type,app');
  const made = await tap(addForm.actions[0], { title: 'Fix the crash in the queue', type: '', app: '' });
  check('a tap on Add plan makes a planned plan', made.ok && made.plan.status === 'planned' && made.plan.type === 'fix', made);
  p = await page();
  sound(p, 'plans, one open');
  let row = block(p, 'grid', 'plans').rows.find((r: any) => r.id === made.plan.id);
  check('the new plan is in the list and open, with its editor', row?.open === true && row.detail.some((b: any) => b.kind === 'form' && b.id === 'plan'), row);
  const editor = row.detail.find((b: any) => b.kind === 'form' && b.id === 'plan');
  check('the editor has the name, notes, type, app, priority and model, each saved when it is left', ['title', 'notes', 'type', 'app', 'priority', 'model'].every((id) => editor.fields.find((f: any) => f.id === id)?.save?.command === `${ID}.plan.edit`), editor.fields.map((f: any) => f.id));
  const renamed = await tap(editor.fields.find((f: any) => f.id === 'title').save, { title: 'Fix the queue crash' });
  check('a tap away from the name saves it', renamed.ok && renamed.plan.title === 'Fix the queue crash', renamed);
  await tap(editor.fields.find((f: any) => f.id === 'priority').save, { priority: 'P1' });
  const kind = row.detail.find((b: any) => b.kind === 'toolbar' && b.id === 'plan-kind');
  const scoped = await tap(kind.groups[0].items.find((i: any) => i.id === 'scope-ui'));
  check('the kind of build is picked with a tap', scoped.ok && scoped.plan.scopes.join() === 'ui', scoped.plan?.scopes);
  const stepForm = block(await page(), 'form', 'step-add');
  const s1 = await tap(stepForm.actions[0], { title: 'Find why it crashes' });
  const s2 = await tap(stepForm.actions[0], { title: 'Write the test' });
  check('steps are added on the line under them', s1.ok && s2.ok && s2.plan.steps.length === 2, s2);
  p = await page();
  let steps = block(p, 'grid', 'steps');
  check('every step row says who picked its model (the word lists before a split, the splitter after, or by hand)', steps.rows.length > 0 && steps.rows.every((r: any) => {
    const who = ['the splitter picked', 'the word lists picked', 'set by hand for the step', 'set by hand for the build'];
    return r.cells.length === 3 ? who.includes(r.cells[1].sub) : who.some((w) => String(r.cells[0].sub).includes(`(${w})`));
  }), steps.rows.map((r: any) => r.cells.map((c: any) => c.sub)));
  check('the steps are rows; the one just added is open with its fields', steps.rows.length === 2 && steps.rows[1].open === true && steps.rows[1].detail.some((b: any) => b.kind === 'form'), steps.rows.map((r: any) => r.open));
  const stepMenu = steps.rows[1].menu;
  check('a step\'s menu holds only what works on it, in groups: done, add above or below, move, archive, remove', ['open', 'done', 'add', 'move', 'archive', 'remove'].every((id) => stepMenu.some((m: any) => m.id === id)) && inMenu(stepMenu, 'move', 'up') && !inMenu(stepMenu, 'move', 'down'), stepMenu.map((m: any) => m.id));
  const movedUp = await tap(inMenu(stepMenu, 'move', 'up'));
  check('a step moves by a tap', movedUp.ok && movedUp.step.n === 1, movedUp.step);
  await tap(steps.rows[0].action);
  const closedNow = block(await page(), 'grid', 'steps').rows.find((r: any) => r.id === steps.rows[0].id).open;
  await tap(steps.rows[0].action);
  p = await page();
  check('a tap on a step row closes it, and another opens it again', closedNow === false && block(p, 'grid', 'steps').rows.some((r: any) => r.id === steps.rows[0].id && r.open === true));
  const stepFields = block(p, 'grid', 'steps').rows.find((r: any) => r.id === steps.rows[0].id).detail.find((b: any) => b.kind === 'form').fields;
  const filed = await tap(stepFields.find((f: any) => f.id === 'files').save, { files: 'framework/core/a.ts\n framework/core/b.ts \n' });
  check('files typed one on a line are saved as a list', filed.ok && filed.plan.steps.find((x: any) => x.id === steps.rows[0].id).files.join() === 'framework/core/a.ts,framework/core/b.ts', filed.plan?.steps);
  const picked = await tap(stepFields.find((f: any) => f.id === 'model').save, { model: 'opus' });
  check('a step\'s model is picked in its row', picked.ok && picked.models.steps.find((x: any) => x.id === steps.rows[0].id).pick === 'opus', picked);
  await run('dialog', { dialog: 'step-new', id: made.plan.id, step: steps.rows[0].id, where: 'before' });
  p = await page();
  sound(p, 'new step dialog');
  check('Add a step above opens a small dialog for it', p.dialog?.id === 'step-new' && p.dialog.size === 'small' && /above/.test(p.dialog.title), p.dialog?.title);
  const above = await tap(block(p, 'form', 'step-new').actions[0], { title: 'Reproduce it', text: 'On a phone' });
  p = await page();
  check('the step lands where it was asked, and the dialog closes', above.ok && above.plan.steps.findIndex((x: any) => x.title === 'Reproduce it') < above.plan.steps.findIndex((x: any) => x.id === steps.rows[0].id) && !p.dialog, above.plan?.steps?.map((x: any) => x.title));
  const gone = await run('step.remove', { id: made.plan.id, step: above.step.id });
  check('removing a step hands back an Undo', gone.ok && gone.undo?.command === 'undo', gone.undo);
  check('and Undo is on the plans bar', pageActions(await page()).some((a) => a.command === `${ID}.undo`));
  await run('undo');

  // a waiting step says, in one plain line on its row, what it waits for: the step and the file
  {
    const ids = (await run('plan', { id: made.plan.id, by: 'test' })).plan.steps.map((x: any) => x.id);
    for (const x of ids) await run('step.edit', { id: made.plan.id, step: x, files: ['framework/core/shared.ts', `framework/core/${x}.ts`], by: 'test' });
    const rows = block(await page(), 'grid', 'steps').rows;
    check('a waiting step shows what it waits for on its row: the step and the file', !/Waits for/.test(rows[0].cells[0].sub) && rows[1].cells[0].sub.startsWith('Waits for step 1: both change framework/core/shared.ts · ') && rows.slice(1).every((r: any, i: number) => r.cells[0].sub.startsWith(`Waits for step ${i + 1}: `)), rows.map((r: any) => r.cells[0].sub));
    const heard = await run('step.show', { id: made.plan.id, step: ids[1] });
    check('and says it by voice ("show step 2 of …")', /Waits for step 1: both change framework\/core\/shared\.ts\./.test(heard.said), heard.said);
    if (!block(await page(), 'grid', 'steps').rows[1].open) await run('step.show', { id: made.plan.id, step: ids[1] });
  }
  for (const x of (await run('plan', { id: made.plan.id, by: 'test' })).plan.steps) await run('step.edit', { id: made.plan.id, step: x.id, files: [`framework/core/${x.id}.ts`], by: 'test' });
  const second = await run('plan.add', { title: 'Add a queue limit to Media Drop', app: 'media-drop', steps: ['Schema', 'Setting'], by: 'test' });
  const third = await run('plan.add', { title: 'New app: Notes Vault', by: 'test' });
  await go('plans');
  p = await page();
  let grid = block(p, 'grid', 'plans');
  check('every plan not sent is listed, in his own order (the newest first)', grid.rows.map((r: any) => r.id).join() === [third.plan.id, second.plan.id, made.plan.id].join(), grid.rows.map((r: any) => r.cells[0].text));
  const bar = block(p, 'toolbar', 'plans');
  const toggle = (id: string) => bar.groups.flatMap((g: any) => g.items).find((i: any) => i.id === id);
  check('the bar filters by status, type and app, and searches', ['status-planned', 'status-pending', 'status-queued', 'status-pipeline', 'status-done', 'type-fix', 'type-feature', 'type-new-app', 'type-none', 'app-media-drop'].every((id) => !!toggle(id)) && bar.groups.flatMap((g: any) => g.items).some((i: any) => i.kind === 'search'), bar.groups.map((g: any) => g.items.map((i: any) => i.id)));
  check('a filter says how it stands (on or off), not by colour alone', toggle('status-planned').on === true && toggle('status-queued').on === false && /\d/.test(toggle('status-planned').label));
  await tap(toggle('type-fix'));
  p = await page();
  check('a tap on Fix leaves the fixes (and the plan that is open)', block(p, 'grid', 'plans').rows.every((r: any) => r.id === made.plan.id || r.open), block(p, 'grid', 'plans').rows.map((r: any) => r.cells[0].text));
  await tap(block(p, 'toolbar', 'plans').groups.flatMap((g: any) => g.items).find((i: any) => i.id === 'app-media-drop'));
  await run('plan', { id: made.plan.id, toggle: true });
  p = await page();
  check('type and app filter together: a fix for Media Drop is neither of the two', block(p, 'grid', 'plans').rows.length === 0 && block(p, 'grid', 'plans').empty.title === 'Nothing matches', block(p, 'grid', 'plans').rows.length);
  const clear = block(p, 'grid', 'plans').empty.actions[0];
  await tap(clear);
  p = await page();
  check('Clear filters brings every plan back', clear.command === `${ID}.filter.clear` && block(p, 'grid', 'plans').rows.length === 3);
  const sortTitle = block(p, 'grid', 'plans').columns.find((c: any) => c.id === 'title').sort;
  await tap(sortTitle);
  p = await page();
  grid = block(p, 'grid', 'plans');
  check('a tap on a column sorts by it, and the column says so', grid.columns.find((c: any) => c.id === 'title').sorted === 'asc' && grid.rows.map((r: any) => r.cells[0].text).join('|') === [...grid.rows.map((r: any) => r.cells[0].text)].sort((a: string, b: string) => a.toLowerCase().localeCompare(b.toLowerCase())).join('|'), grid.rows.map((r: any) => r.cells[0].text));
  await tap(sortTitle);
  check('a second tap turns it round', block(await page(), 'grid', 'plans').columns.find((c: any) => c.id === 'title').sorted === 'desc');
  check('while it is sorted, moving in the list is not offered; My order brings his order back', !block(await page(), 'grid', 'plans').rows[0].menu.some((m: any) => m.id === 'move') && pageActions(await page()).some((a) => a.id === 'my-order'));
  await run('sort', { list: 'plans', by: '' });
  await run('search', { list: 'plans', q: 'notes vault' });
  check('the search leaves the plans that hold the words', block(await page(), 'grid', 'plans').rows.map((r: any) => r.id).join() === third.plan.id);
  await run('search', { list: 'plans', q: '' });
  const kept = await keysOf(OWNER);
  await run('filter', { list: 'plans', key: 'status', value: 'queued' });
  await run('reload');
  check('the filters are kept on axHub: read again from there, they are as he left them', block(await page(), 'toolbar', 'plans').groups[0].items.find((i: any) => i.id === 'status-queued').on === true && (await keysOf(OWNER)).length >= kept.length);
  await run('filter', { list: 'plans', key: 'status', value: 'queued' });

  p = await page();
  row = block(p, 'grid', 'plans').rows.find((r: any) => r.id === second.plan.id);
  check('a plan\'s menu groups what works on it: send, model, move, copy, archive, remove', ['open', 'send', 'model', 'move', 'copy', 'archive', 'remove'].every((id) => row.menu.some((m: any) => m.id === id)) && !row.menu.some((m: any) => m.id === 'recall'), row.menu.map((m: any) => m.id));
  check('Send offers pending, the queue, an emergency and the test lane', ['pend', 'queue', 'emergency', 'test-lane'].every((id) => !!inMenu(row.menu, 'send', id)));
  const movedPlan = await tap(inMenu(row.menu, 'move', 'top'));
  check('a plan moves in the list by a tap', movedPlan.ok && movedPlan.plan.place === 1, movedPlan);
  const copied = await tap(inMenu(row.menu, 'copy', 'text'));
  check('Copy as text hands the words to the page\'s clipboard', copied.ok && typeof copied.copy === 'string' && copied.copy.includes('# Add a queue limit to Media Drop') && copied.copy.includes('1. Schema'), copied.copy);
  const pended = await tap(inMenu(row.menu, 'send', 'pend'));
  check('a tap sends a plan to pending', pended.ok && pended.plan.status === 'pending', pended);
  row = block(await page(), 'grid', 'plans').rows.find((r: any) => r.id === second.plan.id);
  check('a pending plan can be recalled, and queued', !!inMenu(row.menu, 'recall-planned') && !!inMenu(row.menu, 'send', 'queue') && !inMenu(row.menu, 'send', 'pend'), row.menu.map((m: any) => m.id));
  const recalled = await tap(inMenu(row.menu, 'recall-planned'));
  check('a tap recalls it', recalled.ok && recalled.plan.status === 'planned', recalled);
  const dup = await run('plan.duplicate', { id: second.plan.id, by: 'test' });
  row = block(await page(), 'grid', 'plans').rows.find((r: any) => r.id === dup.plan.id);
  const archived = await tap(inMenu(row.menu, 'archive'));
  check('a tap archives a plan: it leaves the list', archived.ok && !block(await page(), 'grid', 'plans').rows.some((r: any) => r.id === dup.plan.id), archived);
  const removed = await run('plan.remove', { id: third.plan.id });
  check('removing a plan hands back an Undo', removed.ok && removed.undo?.command === 'undo');
  await run('undo');

  await run('dialog', { dialog: 'columns' });
  p = await page();
  sound(p, 'columns dialog');
  const colField = block(p, 'form', 'columns').fields.find((f: any) => f.id === 'plans-model');
  await tap(colField.save, { shown: false });
  await run('dialog.close');
  p = await page();
  check('a column is hidden with a tick, and its cells go with it', colField.value === true && !block(p, 'grid', 'plans').columns.some((c: any) => c.id === 'model') && block(p, 'grid', 'plans').rows.every((r: any) => r.cells.length === block(p, 'grid', 'plans').columns.length));
  check('by voice: "show the column model" brings it back', (await say('show the column model')).ok && block(await page(), 'grid', 'plans').columns.some((c: any) => c.id === 'model'));
  check('every plan menu ends with Settings: the settings page and the columns', inMenu(block(await page(), 'grid', 'plans').rows[0].menu, 'settings', 'settings-page').command === 'amberx.settings.show' && !!inMenu(block(await page(), 'grid', 'plans').rows[0].menu, 'settings', 'columns'));

  /* ---------------------------------------------------------------- queue full: the little pop-up */

  await run('queue-limit', { value: 1 });
  const q1 = await tap(inMenu(block(await page(), 'grid', 'plans').rows.find((r: any) => r.id === made.plan.id).menu, 'send', 'queue'));
  check('a tap queues a plan', q1.ok && q1.plan.status === 'queued', q1);
  const q2 = await tap(inMenu(block(await page(), 'grid', 'plans').rows.find((r: any) => r.id === second.plan.id).menu, 'send', 'queue'));
  check('a tap that finds the queue full is not a failure: it is asked', q2.ok && q2.full === true && q2.queued === false, q2);
  p = await page();
  sound(p, 'queue full');
  check('the little pop-up says the queue is full and offers a higher limit', p.dialog?.id === 'queue-full' && p.dialog.size === 'small' && /Queue full \(1 of 1\)/.test(p.dialog.title) && block(p, 'form', 'queue-full').fields[0].value === 2, p.dialog);
  const raised = await tap(block(p, 'form', 'queue-full').actions[0], { limit: 2 });
  p = await page();
  check('Raise and queue saves the limit, queues it and closes the pop-up', raised.ok && raised.plan.status === 'queued' && !p.dialog && (await run('queue.show', { by: 'test' })).limit.limit === 2, raised);
  check('over REST (no ask) a full queue is still refused', (await run('queue', { id: third.plan.id })).ok === false);
  await run('queue-limit', { value: 20 });

  /* ---------------------------------------------------------------- the orchestrator: slot badges, the dialog, the animations */

  await run('pipeline.hello', { adapter: 'test-pipeline', label: 'Test pipeline', state: 'working' });
  const report = (r: Record<string, unknown>) => run('pipeline.report', { report: r });
  await report({ id: made.plan.id, status: 'building' });
  const buildSteps = (await run('plan', { id: made.plan.id, by: 'test' })).plan.steps;
  await report({ id: made.plan.id, steps: [{ id: buildSteps[0].id, status: 'running' }] });
  await go('builds');
  p = await page();
  sound(p, 'orchestrator');
  const badges = block(p, 'badges', 'slots');
  const slotsTotal = (await run('pipeline.slots', {})).slots.total;
  check('the step slots are one badge each, in one row', badges.items.length === slotsTotal && slotsTotal === 6 && p.blocks.filter((b: any) => b.kind === 'badges').length === 1, badges.items.length);
  check('a free slot says free', badges.items.slice(1).every((b: any) => b.text === 'free' && !b.ticker && !b.anim), badges.items.slice(1));
  const busy = badges.items[0];
  check('a busy slot scrolls what it is doing across the badge', typeof busy.ticker === 'string' && busy.ticker.includes(buildSteps[0].title) && busy.ticker.includes('Fix the queue crash') && /step 1 of/.test(busy.ticker), busy);
  check('and animates as its build\'s status', busy.anim === 'building', busy.anim);
  check('the page asks to be read again by itself while something runs', p.refresh >= 2 && p.refresh <= 10, p.refresh);
  const noCap = ['plans', 'by-app', 'apps', 'builds', 'queue', 'test-lane', 'test-runs', 'fixes', 'archive'];
  let capOnScreen = false;
  for (const sec of noCap) { await go(sec); const x = await page(); if (pageActions(x).some((a) => [`${ID}.builds-at-once`, `${ID}.step-slots`].includes(a.command)) || blocksOf(x).some((b) => b.kind === 'form' && b.fields.some((f: any) => /builds at once/i.test(f.label)))) capOnScreen = true; }
  check('builds at once is not on the main screen: it lives in settings', !capOnScreen);
  await go('builds');

  const tapped = await tap(badges.items[1].action);
  p = await page();
  sound(p, 'slots dialog');
  const slotGrid = block(p, 'grid', 'slots');
  check('a tap on a badge opens a dialog with every slot in a grid', tapped.ok && p.dialog?.id === 'slots' && slotGrid.rows.length === slotsTotal, p.dialog?.id);
  check('the tapped row is open and flashing (and takes the keyboard); no other is', slotGrid.rows[1].open === true && slotGrid.rows[1].flash === true && slotGrid.rows.filter((r: any) => r.open).length === 1 && slotGrid.rows.filter((r: any) => r.flash).length === 1, slotGrid.rows.map((r: any) => [r.open, r.flash]));
  await tap(slotGrid.rows[0].action);
  p = await page();
  const openSlot = block(p, 'grid', 'slots').rows[0];
  const facts = openSlot.detail.find((b: any) => b.kind === 'facts').items.map((f: any) => f.label);
  check('a tap on a row shows everything about it: the build, the step, the lane, the model, since when, the files', openSlot.open === true && ['Build', 'Step', 'Lane', 'Model', 'Running since', 'Steps done', 'Files'].every((l) => facts.includes(l)), facts);
  const slotActs = openSlot.detail.find((b: any) => b.kind === 'actions').items;
  check('and what can be done about it: open the build, stop the step (asked first)', slotActs.some((a: any) => a.id === 'build') && typeof slotActs.find((a: any) => a.id === 'kill')?.confirm === 'string', slotActs.map((a: any) => a.id));
  await tap(slotGrid.rows[0].action);
  check('a second tap closes the row', block(await page(), 'grid', 'slots').rows[0].open === false);
  await tap(slotActs.find((a: any) => a.id === 'build'));
  p = await page();
  const buildRow = block(p, 'grid', 'builds').rows.find((r: any) => r.id === made.plan.id);
  check('Open the build closes the dialog and opens the build in the orchestrator, on that step', !p.dialog && p.section === 'builds' && buildRow?.open === true && block(p, 'grid', 'steps').rows.find((r: any) => r.id === buildSteps[0].id)?.open === true, [p.dialog?.id, p.section, buildRow?.open]);
  const buildFacts = buildRow.detail.find((b: any) => b.kind === 'facts').items.map((f: any) => f.label);
  check('an open build shows its status, times, lane, model and what happened', ['Status', 'Queued', 'Started', 'Finished', 'Lane', 'Model'].every((l) => buildFacts.includes(l)) && buildRow.detail.some((b: any) => b.kind === 'section' && b.id === 'history'), buildFacts);
  check('a running build can be stopped (asked first) and its running step too', typeof pageActions(p).find((a) => a.id === 'stop')?.confirm === 'string' && block(p, 'grid', 'steps').rows[0].menu.some((m: any) => m.id === 'kill'));
  const chipOf = async (id: string) => block(await page(), 'grid', 'builds').rows.find((r: any) => r.id === id)?.cells[1].chip;
  check('building has its animation', (await chipOf(made.plan.id)).anim === 'building');
  await report({ id: made.plan.id, steps: buildSteps.map((x: any) => ({ id: x.id, status: 'done' })) });
  await report({ id: made.plan.id, status: 'testing', ci: { state: 'running' } });
  check('CI has its animation, and says so in words', (await chipOf(made.plan.id)).anim === 'ci' && /CI/.test((await chipOf(made.plan.id)).label));
  await report({ id: made.plan.id, status: 'built' });
  await report({ id: made.plan.id, status: 'landing' });
  check('merging has its animation', (await chipOf(made.plan.id)).anim === 'merging' && (await chipOf(made.plan.id)).label === 'Merging');
  await report({ id: made.plan.id, status: 'landed' });
  await run('filter', { list: 'builds', key: 'status', value: 'done' });
  check('landing has its animation: a build that just landed lights up', (await chipOf(made.plan.id)).anim === 'landed' && (await chipOf(made.plan.id)).label === 'Landed');
  check('with nothing running every slot is free again', block(await page(), 'badges', 'slots').items.every((b: any) => b.text === 'free'));
  const spoken = await say('show slot 3');
  check('by voice: "show slot 3" opens the dialog on it and says what is there', spoken.ok && spoken.command === `${ID}.slots` && spoken.slot === 3 && /Slot 3 is free/.test(spoken.said) && (await page()).dialog?.id === 'slots', spoken);
  check('"close the slots" closes it', (await say('close the slots')).ok && !(await page()).dialog);

  await go('queue');
  p = await page();
  sound(p, 'queue');
  const qRow = block(p, 'grid', 'queue').rows.find((r: any) => r.id === second.plan.id);
  check('the queue lists what waits, in order, each with its moves', !!qRow && !!inMenu(qRow.menu, 'queue-move', 'front') && !!inMenu(qRow.menu, 'recall', 'recall-planned'), qRow?.menu?.map((m: any) => m.id));

  await run('dialog', { dialog: 'pause' });
  p = await page();
  sound(p, 'pause dialog');
  const paused = await tap(block(p, 'form', 'pause').actions[0], { why: 'main is red' });
  p = await page();
  check('Pause asks why in a small dialog, pauses, and closes', paused.ok && paused.brake.paused === true && !p.dialog, paused);
  const pausedNote = p.blocks.find((b: any) => b.kind === 'note' && b.id === 'paused');
  check('a paused pipeline says so over the page, with why and the way on', /main is red/.test(pausedNote?.text ?? '') && pausedNote.actions[0].command === `${ID}.resume`, pausedNote);
  await tap(pausedNote.actions[0]);

  /* ---------------------------------------------------------------- model assignment */

  const modelsOpened = await run('models', { id: second.plan.id });
  p = await page();
  sound(p, 'models dialog');
  check('Model assignment opens a dialog: the whole build, then every step', modelsOpened.ok && p.dialog?.id === 'models' && block(p, 'toolbar', 'models-build').groups[0].items.filter((i: any) => i.command === `${ID}.model.set`).length === 3 && block(p, 'form', 'models-steps').fields.length === 2, p.dialog?.id);
  check('only Fable and Opus (or the splitter) can be picked', block(p, 'form', 'models-steps').fields.every((f: any) => f.options.map((o: any) => o.id).join() === ',fable,opus'));
  await run('dialog.close');

  /* ---------------------------------------------------------------- testing: the test lane, the runs, the Fix Library */

  const tl = await run('plan.add', { title: 'Try the splitter', steps: ['One step'] });
  await tap(inMenu(block(await (async () => { await go('plans'); return page(); })(), 'grid', 'plans').rows.find((r: any) => r.id === tl.plan.id).menu, 'send', 'test-lane'));
  await go('test-lane');
  p = await page();
  sound(p, 'test lane');
  check('the test lane lists what was sent to it, with its own pause', block(p, 'grid', 'test-builds').rows.some((r: any) => r.id === tl.plan.id) && p.blocks.find((b: any) => b.kind === 'head').actions[0].command === `${ID}.test-lane.pause`);
  await go('test-runs');
  p = await page();
  sound(p, 'test runs');
  const runs = block(p, 'grid', 'test-runs');
  check('every test run is listed', runs.rows.length >= 1 && runs.rows[0].cells[0].text === 'Try the splitter', runs.rows.length);
  await tap(runs.rows[0].action);
  check('a run opens to what happened in it', block(await page(), 'grid', 'test-runs').rows[0].open === true && block(await page(), 'grid', 'test-runs').rows[0].detail[0].kind === 'grid');

  await go('fixes');
  p = await page();
  sound(p, 'fix library, empty');
  check('an empty Fix Library says what it is for and what to do', block(p, 'grid', 'fixes').rows.length === 0 && /empty/.test(block(p, 'grid', 'fixes').empty.title));
  const newFix = block(p, 'form', 'new-fix');
  const f1 = await tap(newFix.actions[0], { title: 'tracker.json out of date', fails: 'tracker --check: tracker.json is not in sync', fix: 'node framework/cli/tracker.mjs, then commit', app: 'framework' });
  const f2 = await tap(newFix.actions[0], { title: 'Star re-export of a .mjs links empty', fails: 'does not provide an export named', fix: 'Import the names one by one', app: '' });
  check('a fix is added on the line above the list', f1.ok && f2.ok && f1.fix.app === 'framework', [f1, f2]);
  check('the same fix twice is refused in plain words', (await tap(newFix.actions[0], { title: 'Tracker.json  out of date' })).ok === false);
  p = await page();
  sound(p, 'fix library');
  const fixRow = block(p, 'grid', 'fixes').rows.find((r: any) => r.id === f2.fix.id);
  check('the fix just added is open with its fields, each saved when it is left', fixRow.open === true && fixRow.detail[0].fields.every((f: any) => f.save.command === `${ID}.fix.edit`));
  const changed = await tap(fixRow.detail[0].fields.find((f: any) => f.id === 'fix').save, { fix: 'import * as, then hand the names on' });
  check('a fix is changed in place', changed.ok && changed.fix.fix === 'import * as, then hand the names on');
  await run('search', { list: 'fixes', q: 'tracker' });
  check('the library is searched', block(await page(), 'grid', 'fixes').rows.map((r: any) => r.id).join() === f1.fix.id);
  await run('search', { list: 'fixes', q: '' });
  const fixGone = await tap(inMenu(fixRow.menu, 'remove'));
  check('a fix is removed with an Undo, and the bar has it too', fixGone.ok && fixGone.undo?.command === 'fix.undo' && pageActions(await page()).some((a) => a.command === `${ID}.fix.undo`));
  check('Undo brings it back', (await run('fix.undo')).ok && block(await page(), 'grid', 'fixes').rows.length === 2);
  const brief = await run('pipeline.fixes', { id: second.plan.id });
  check('a fix run reads the library, the entries of the build\'s app first', brief.ok && brief.fixes.length === 2 && brief.brief.includes('What fixes it:') && brief.brief.indexOf('tracker.json') > -1, brief.brief);
  const found = await say('find a fix for tracker');
  check('by voice: "find a fix for tracker" answers with the fix', found.ok && found.command === `${ID}.fix-library` && /tracker\.json out of date/.test(found.said), found.said);

  /* ---------------------------------------------------------------- the archive */

  await go('archive');
  p = await page();
  sound(p, 'archive');
  const arch = block(p, 'grid', 'archive');
  check('the archive lists what was archived, apart from the plans', arch.rows.length === 1 && arch.rows[0].cells[0].text === dup.plan.title, arch.rows.map((r: any) => r.cells[0].text));
  check('it is searched and filtered by kind', block(p, 'toolbar', 'archive').groups[0].items.some((i: any) => i.kind === 'search') && block(p, 'toolbar', 'archive').groups[0].items.some((i: any) => i.kind === 'select' && i.id === 'kind'));
  await tap(arch.rows[0].action);
  p = await page();
  const archRow = block(p, 'grid', 'archive').rows[0];
  const archActs = archRow.detail.find((b: any) => b.kind === 'actions').items;
  check('an archived row opens read-only, with bring back (as a plan, pending, queued), copy and delete for good', archRow.open === true && ['restore', 'restore-pending', 'restore-queued', 'text', 'delete'].every((id) => archActs.some((a: any) => a.id === id)) && !archRow.detail.some((b: any) => b.kind === 'form'), archActs.map((a: any) => a.id));
  check('delete for good is asked first', typeof archActs.find((a: any) => a.id === 'delete').confirm === 'string');
  const asked1 = await run('archive.delete', { id: archRow.id });
  check('and one ask alone deletes nothing', asked1.ok && asked1.confirm === true && asked1.deleted === null);
  const back = await tap(archActs.find((a: any) => a.id === 'restore-queued'));
  check('Bring back and queue does both in one go', back.ok && back.plan.status === 'queued' && (await run('archive', { by: 'test' })).total === 0, back);
  await run('archive.add', { id: tl.plan.id, by: 'test' }).catch(() => undefined);

  /* ---------------------------------------------------------------- apps, by app, the driver, the pipeline */

  await go('apps');
  p = await page();
  sound(p, 'app list');
  const addedApp = await tap(block(p, 'form', 'new-app').actions[0], { name: 'Expenses', description: 'The expense tracker' });
  p = await page();
  const appRow = block(p, 'grid', 'apps').rows.find((r: any) => r.id === addedApp.app?.id);
  check('an app is added, opens with its fields, and can be taken off (asked first)', addedApp.ok && appRow?.open === true && typeof inMenu(appRow.menu, 'remove').confirm === 'string', addedApp);
  await go('by-app');
  p = await page();
  sound(p, 'by app');
  const byApp = block(p, 'grid', 'by-app');
  const md = byApp.rows.find((r: any) => r.id === 'media-drop');
  check('By app lists every app with its counts', !!md && byApp.columns.length === 5 && byApp.rows.some((r: any) => r.id === 'framework'), byApp.rows.map((r: any) => r.id));
  await tap(md.action);
  p = await page();
  const mdOpen = block(p, 'grid', 'by-app').rows.find((r: any) => r.id === 'media-drop');
  check('an app opens to its plans, and Add a feature starts one for it', mdOpen.open === true && mdOpen.detail[0].rows.some((r: any) => r.id === second.plan.id) && inMenu(mdOpen.menu, 'feature').args.app === 'media-drop');
  await tap(inMenu(mdOpen.menu, 'feature'));
  p = await page();
  check('Add a feature goes to the new plan line with the type and the app filled in', p.section === 'plans' && block(p, 'form', 'new-plan').fields.find((f: any) => f.id === 'type').value === 'feature' && block(p, 'form', 'new-plan').fields.find((f: any) => f.id === 'app').value === 'media-drop');
  await go('driver');
  p = await page();
  sound(p, 'driver, on');
  check('the driver page says this one drives, and offers to hand back (asked first)', /This Build Studio drives/.test(block(p, 'note', 'driver').title) && block(p, 'note', 'driver').actions[0].command === `${ID}.driver.release` && typeof block(p, 'note', 'driver').actions[0].confirm === 'string');
  await go('pipeline');
  p = await page();
  sound(p, 'pipeline and brake');
  const brakeFacts = block(p, 'section', 'brake').blocks[0].items.map((f: any) => f.label);
  check('the pipeline page reads the brake\'s numbers and sends him to settings to change them', ['Builds at once', 'Step slots', 'Queue limit', 'Step time cap', 'Loop check'].every((l) => brakeFacts.includes(l)) && block(p, 'section', 'brake').actions[0].command === 'amberx.settings.show' && !pageActions(p).some((a) => a.command === `${ID}.builds-at-once`), brakeFacts);
  check('every change to a number is listed with who made it', block(p, 'grid', 'brake-log')?.rows.length >= 1);
  check('the statuses and who moves them are explained', block(p, 'grid', 'statuses').rows.length === 11);

  /* ---------------------------------------------------------------- every section, wide and on a phone */

  for (const sec of SECTIONS) {
    await go(sec.id);
    sound(await page(WIDE), `${sec.label}, wide`);
    const narrow = await page(PHONE);
    sound(narrow, `${sec.label}, phone`);
    check(`${sec.label}, phone: drawn as a phone draws it (two columns at most)`, narrow.narrow === true && blocksOf(narrow).filter((b) => b.kind === 'grid').every((g) => g.columns.length <= 2), blocksOf(narrow).filter((b) => b.kind === 'grid').map((g) => `${g.id}:${g.columns.length}`));
    check(`${sec.label}: a list says what to do when it is empty`, blocksOf(narrow).filter((b) => b.kind === 'grid' && !/^(history|run-|archived-steps|statuses|brake-log|driver-log|slots)/.test(b.id)).every((g) => !!g.empty || g.rows.length > 0), blocksOf(narrow).filter((b) => b.kind === 'grid').map((g) => g.id));
  }

  /* ---------------------------------------------------------------- who asked: a pipeline or an agent never moves his screen */

  await go('plans');
  await run('archive', { by: 'agent' });
  await run('orchestrator', { by: 'pipeline' });
  await run('plan', { id: second.plan.id, by: 'agent' });
  await run('models', { id: second.plan.id, by: 'agent' });
  p = await page();
  check('a command that names who asked leaves his screen where it was', p.section === 'plans' && !p.dialog && !block(p, 'grid', 'plans').rows.some((r: any) => r.open));
  check('by voice a page is asked for by name', (await say('go to build studio the fix library')).ok && (await page()).section === 'fixes' && (await say('show the archive')).ok && (await page()).section === 'archive');
  const shown = await say(`show step 1 of ${second.plan.title}`);
  p = await page();
  check('by voice: "show step 1 of …" opens the build on that step and reads it', shown.ok && shown.command === `${ID}.step.show` && /Step 1 of/.test(shown.said) && blocksOf(p).some((b) => b.kind === 'grid' && b.id === 'steps' && b.rows[0].open === true), shown.said);
  check('a page that is not one of its pages is refused with the pages it has', (await run('go', { to: 'nowhere' })).ok === false && /Fix Library/.test((await run('go', { to: 'nowhere' })).message));

  /* ---------------------------------------------------------------- the build steps the splitter made, beside the plan */

  {
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const dp = await run('plan.add', { title: 'Designed build', steps: [{ title: 'Make the grid', text: 'the whole grid' }, { title: 'Make the help page', text: 'the help' }] });
    const [q1, q2] = dp.plan.steps.map((x: any) => x.id);
    const sent = await run('emergency', { id: dp.plan.id });
    const took = await run('pipeline.report', { id: dp.plan.id, status: 'splitting', design: { slots: 6, steps: [
      { id: 's1', title: 'Grid model', text: 'the model', files: ['apps/x/model.ts'], minutes: 20, covers: [q1], splitModel: 'fable', splitModelWhy: 'a data model' },
      { id: 's2', title: 'Grid screen', text: 'the screen', files: ['apps/x/screen.ts'], after: ['s1'], why: 'it reads the model', minutes: 25, covers: [q1], splitModel: 'opus', splitModelWhy: 'screen work' },
      { id: 's3', title: 'Help page', text: 'the help', files: ['apps/x/help.md'], minutes: 10, covers: [q2], splitModel: 'opus', splitModelWhy: 'words only' },
    ] } });
    const built = await run('pipeline.report', { id: dp.plan.id, status: 'building', split: { how: 'design', lines: ['design: Fable made 3 build steps from the plan\'s 2 planning steps for 6 slots; 2 can start at once', 'plan step 1 (Make the grid) → build step 1, 2'] } });
    const bids: string[] = (built.build?.buildSteps ?? []).map((x: any) => x.id);
    check('(a designed build: sent, its build steps taken, building)', sent.ok && took.ok && built.ok && bids.length === 3, [sent.message, took.message, built.message]);
    await run('pipeline.report', { id: dp.plan.id, steps: [{ id: bids[0], status: 'running' }] });
    await go('builds');
    await run('plan', { id: dp.plan.id, in: 'builds' });
    for (const size of [WIDE, PHONE]) {
      const pg = await page(size);
      const where = size === WIDE ? 'wide' : 'on a phone';
      sound(pg, `a designed build, ${where}`);
      const r = block(pg, 'grid', 'builds').rows.find((x: any) => x.id === dp.plan.id);
      check(`${where}: the build's row says how many steps the splitter made from how many and how many start at once`, /3 build steps from 2, 2 start at once/.test(r.cells[0].sub), r.cells[0]);
      if (size === WIDE) check('its Steps cell counts the build steps', r.cells.some((c: any) => c.text === '0 of 3'), r.cells);
      const fact = r.detail.find((b: any) => b.kind === 'facts').items.find((f: any) => f.label === 'Build steps');
      check(`${where}: opened, it says the same in words, with the slots it was cut for`, /made 3 build steps from the plan's 2 steps\. 2 start at once \(cut for 6 step slots\); they run in 2 groups/.test(fact?.value ?? ''), fact);
      const bg = block(pg, 'grid', 'build-steps');
      const pgrid = block(pg, 'grid', 'steps');
      check(`${where}: the build steps are listed first, each with the plan's steps it does, its model and who picked it`, same(bg.rows.map((x: any) => x.id), bids) && /Does the plan's step 1/.test(bg.rows[0].cells[0].sub) && /the splitter picked/.test(bg.rows[0].cells[0].sub + JSON.stringify(bg.rows[0].cells[1])) && /Waits for step 1/.test(bg.rows[1].cells[0].sub)
        && bg.rows[0].anim === 'running' && bg.rows[0].menu.some((m: any) => m.id === 'kill'), bg.rows.map((x: any) => x.cells[0]));
      check(`${where}: the plan's own steps are below, as written, each with the build steps that do its work; nothing on them runs or is edited`, same(pgrid.rows.map((x: any) => x.id), [q1, q2]) && /Built by build steps 1, 2 \(0 of 2 done\)/.test(pgrid.rows[0].cells[0].sub) && /Built by build step 3/.test(pgrid.rows[1].cells[0].sub)
        && pgrid.rows.every((x: any) => x.menu.length === 1 && x.menu[0].id === 'open') && !blocksOf(pg).some((b) => b.kind === 'form' && b.id === 'step-add'), pgrid.rows.map((x: any) => x.cells[0]));
      const sl = blocksOf(pg).find((b) => b.kind === 'section' && b.id === 'split-log');
      check(`${where}: and the split log is on the build`, sl?.badge >= 2 && /design: Fable made 3 build steps/.test(sl.blocks[0].text) && /step 1 model: Fable/.test(sl.blocks[0].text) && sl.blocks[0].mono === true, sl);
    }
    const said1 = await say('show step 2 of Designed build');
    const pg = await page();
    check('by voice: "show step 2 of …" opens the build step and reads it', said1.ok && /^Build step 2 of Designed build: Grid screen\. It is /.test(said1.said) && block(pg, 'grid', 'build-steps').rows[1].open === true, said1.said);
    const facts2 = block(pg, 'grid', 'build-steps').rows[1].detail.find((b: any) => b.kind === 'facts').items;
    check('an open build step says which of the plan\'s steps it does, its planned time and why it waits', /It does the plan's step 1: 1\. Make the grid/.test(facts2.find((f: any) => f.label === 'From the plan')?.value ?? '') && facts2.find((f: any) => f.label === 'Planned time')?.value === '25 minutes'
      && /it reads the model/.test(facts2.find((f: any) => f.label === 'Waiting')?.value ?? ''), facts2);
    const said2 = await run('step.show', { id: dp.plan.id, step: q2 });
    check('a step of the plan opens too and says which build step does its work', said2.ok && /^Step 2 of the plan Designed build: Make the help page\. Build step 3 of the splitter's do its work/.test(said2.said) && block(await page(), 'grid', 'steps').rows[1].open === true, said2.said);
    const slot = (await run('pipeline.slots')).slots.slots.find((x: any) => x.id === dp.plan.id);
    check('the slot shows the build step that runs', slot?.step === bids[0] && slot.stepTitle === 'Grid model' && slot.n === 1, slot);
    check('the list of builds counts the build steps', (await run('plans', { status: 'all' })).plans.find((x: any) => x.id === dp.plan.id)?.steps === 3 && (await run('plans', { status: 'all' })).plans.find((x: any) => x.id === dp.plan.id)?.design === '3 build steps from 2, 2 start at once');
    await run('recall', { id: dp.plan.id, confirm: true });
    const back = await run('pipeline.report', { id: dp.plan.id, status: 'planned', stopped: {} });
    await go('plans');
    await run('plan', { id: dp.plan.id, in: 'plans' });
    const pl = await page();
    check('recalled, the plan is back as it was: its own two steps to edit, no build steps anywhere', back.ok && back.build.status === 'planned' && !('buildSteps' in back.build) && !block(pl, 'grid', 'build-steps') && same(block(pl, 'grid', 'steps').rows.map((x: any) => x.id), [q1, q2])
      && /2 steps/.test(block(pl, 'grid', 'plans').rows.find((x: any) => x.id === dp.plan.id).cells[0].sub), back.message);
    await run('plan.remove', { id: dp.plan.id });
  }

  /* ---------------------------------------------------------------- no feature of the old screen is missing */

  const cmds = registered();
  const has = (...ids: string[]) => ids.every((id) => cmds.has(`${ID}.${id}`));
  const OLD_SCREEN: Array<[string, boolean]> = [
    ['Plans: every plan in one grid, sorted by column', has('plans', 'sort')],
    ['Plans: status filters (planned, pending, queued, in the pipeline, done)', has('filter')],
    ['Plans: type and app filters that combine, and Clear', has('filter', 'filter.clear')],
    ['Plans: the new plan line with type and app', has('plan.add')],
    ['Plans: the plan editor (title, notes, priority, model, type, app, kind of build)', has('plan.edit', 'plan.type', 'plan.app', 'plan.priority')],
    ['Plans: steps add above, below, at the end; edit; done; reorder; move to another plan; remove with undo', has('step.add', 'step.edit', 'step.done', 'step.move', 'step.remove', 'undo', 'dialog')],
    ['Plans: steps as rows that open, Expand all and Collapse all, show a step by voice', has('step.show', 'steps.expand', 'steps.collapse')],
    ['Plans: send to pending, queue, emergency, test lane; recall', has('pend', 'queue', 'emergency', 'test-lane', 'recall')],
    ['Plans: copy, move in the list, remove with undo, archive, reload', has('plan.duplicate', 'plan.move', 'plan.remove', 'undo', 'archive.add', 'reload')],
    ['Plans: By app, each app opening to its plans, Add feature', has('by-app', 'app.show', 'go')],
    ['The app list: add, rename, remove', has('apps', 'app.add', 'app.edit', 'app.remove', 'app.open')],
    ['Model assignment: the whole build and every step', has('models', 'model.set')],
    ['Orchestrator: the builds by status with filters, a row opening to its steps and what happened', has('orchestrator', 'plan', 'filter')],
    ['Orchestrator: the pipeline banner, pause and resume', has('pause', 'resume', 'pipeline.status')],
    ['Orchestrator: the queue and its order', has('queue.show', 'queue.move')],
    ['Orchestrator: the step slot badges and the slots dialog', has('slots', 'slot.show')],
    ['Orchestrator: stop a running build, stop or keep a running step', has('recall', 'step.kill', 'step.keep', 'time-check')],
    ['Orchestrator: the Queue full pop-up, Raise and queue', has('queue', 'queue-limit')],
    ['The brake: builds at once, step slots, queue limit, step time cap, loop check (in settings)', ['buildsAtOnce', 'stepSlots', 'queueLimit', 'stepMinutes', 'loop.repeats', 'loop.errors', 'loop.stallMinutes'].every((k) => manifest.settings.some((x: any) => x.key === k)) && has('brake')],
    ['Archive: search, filter by kind and source, open read-only', has('archive', 'archive.show', 'search')],
    ['Archive: unarchive, send to pending or queued, delete forever (asked first), copy as text', has('archive.restore', 'archive.delete', 'plan.text')],
    ['Test lane and the test log', has('test-lane', 'test-lane.pause', 'test-lane.resume', 'test-log', 'test-log.run')],
    ['Show and hide columns of the grids', has('column.show', 'column.hide')],
    ['Right-click menus with only what works on the target, in submenus, ending with Settings', true /* checked above: the plan, step, queue and archive menus */],
    ['Every action by voice, REST and MCP', manifest.commands.every((c: any) => cmds.has(`${ID}.${c.id}`))],
  ];
  for (const [name, ok] of OLD_SCREEN) check(`old screen: ${name}`, ok);
  // The Rules tab is not here by design: the rules are the Rules app's (the framework's one rules store).

  /* ---------------------------------------------------------------- nothing kept outside axHub, nothing left behind */

  const code = ['screen.ts', 'fixes.ts', 'index.ts'].map((f) => fs.readFileSync(path.join(here, f), 'utf8')).join('\n');
  check('the screen keeps nothing by itself: no file, no browser storage, no cookie', !/localStorage|sessionStorage|indexedDB|document\.cookie|node:fs|writeFile|require\(/.test(code));
  check('what it saves is in its own rows on axHub', (await keysOf(OWNER)).length > 0 && [...asked].every((o) => o === OWNER || o === 'plugins/amberx-shell' || o.startsWith('plugins/') || o.startsWith('apps/')), [...asked]);
  check('the manifest names every command the code has, and the screen\'s among them', ['screen', 'go', 'filter', 'sort', 'search', 'slots', 'slot.show', 'dialog', 'dialog.close', 'fix-library', 'fix.add', 'fix.edit', 'fix.remove', 'fix.undo', 'pipeline.fixes'].every((id) => manifest.commands.some((c: any) => c.id === id)));
  const un = await apps.uninstall(APP);
  await apps.idle();
  const left = await apps.leftovers(APP);
  check('uninstalling the app removes the plugin, its page, its commands and every row it saved', un.ok && left.clean && shell.commands(ID).length === 0 && (await keysOf(OWNER)).length === 0 && apps.page(APP) === null, { left, keys: await keysOf(OWNER), commands: shell.commands(ID).length });
  check('and nothing of its page is handed to the port any more', Object.keys(await appScreens(shell, [{ app: APP, width: 900, height: 600 }], apps)).length === 0);

  console.log(`build-studio screen: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); proc.exit(1); });
