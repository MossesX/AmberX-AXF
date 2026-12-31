/**
 * Build Studio's screen on the new console, end to end on the Dev Console's own host parts with the store on axHub
 * in memory: the shell draws a plugin's page, and the page is built on the plugin's commands.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen.test.ts
 *
 * Runs every check of the screen once, in one walk through it. The checks of each piece of the screen are in a file of
 * their own in screen/ (plans, plan-detail, steps, plan-menu, orchestrator, testing, archive, settings, dialogs; each
 * can be run by itself), the shared setup and the order in screen/test-setup.ts; the checks of no one piece (the shell
 * drawing the page, the navigation, every section, who asked, the old screen's features, nothing left behind) are here.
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
import { createPluginLoader } from '../../../../framework/core/amberx-plugin-loader';
import { createAppRegistry } from '../../../../framework/core/amberx-apps';
import { pageActions, pageProblems } from '../../../../framework/core/engines/page';
import { parseAddress } from '../../../../framework/core/engines/console-control';
import { readPluginFolders } from '../../server/files';
import { appScreens } from '../../server/host';
import { pluginSource } from '../../server/plugins';
import { PAGE_ADDRESS, SECTIONS } from './screen';
import { ID, APP, OWNER, isMain, runSequence, type HostParts, type Phases, type TestFile } from './screen/test-setup';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;

/** The framework's and the host's parts the shared setup is built from (it may import nothing outside the folder). */
async function hostParts(): Promise<HostParts> {
  const fs: any = await import('node:fs');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const dataStore = await import(/* @vite-ignore */ `../../../../framework/core/data-store.${'mjs'}`);
  return { createAmberxShell, createPluginLoader, createAppRegistry, pageActions, pageProblems, readPluginFolders, pluginSource, dataStore, fs, path, here } as HostParts;
}

export const phases: Phases = {
  'host': async (h) => {
    const { check, run, say, shell, apps } = h;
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
  },
  'nav': async (h) => {
    const { check, page, sound, manifest } = h;
    let p: any;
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
  },
  'sections': async (h) => {
    const { check, page, blocksOf, go, sound, WIDE, PHONE } = h;
    /* ---------------------------------------------------------------- every section, wide and on a phone */

    for (const sec of SECTIONS) {
      await go(sec.id);
      sound(await page(WIDE), `${sec.label}, wide`);
      const narrow = await page(PHONE);
      sound(narrow, `${sec.label}, phone`);
      check(`${sec.label}, phone: drawn as a phone draws it (two columns at most)`, narrow.narrow === true && blocksOf(narrow).filter((b) => b.kind === 'grid').every((g) => g.columns.length <= 2), blocksOf(narrow).filter((b) => b.kind === 'grid').map((g) => `${g.id}:${g.columns.length}`));
      check(`${sec.label}: a list says what to do when it is empty`, blocksOf(narrow).filter((b) => b.kind === 'grid' && !/^(history|run-|archived-steps|statuses|brake-log|driver-log|slots)/.test(b.id)).every((g) => !!g.empty || g.rows.length > 0), blocksOf(narrow).filter((b) => b.kind === 'grid').map((g) => g.id));
    }
  },
  'who-asked': async (h) => {
    const { check, run, say, page, block, blocksOf, go } = h;
    const { second } = h.s;
    let p: any;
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
  },
  'old-screen': async (h) => {
    const { check, registered, manifest } = h;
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
  },
  'leftovers': async (h) => {
    const { check, keysOf, manifest, shell, apps, asked, fs, path, here } = h;
    /* ---------------------------------------------------------------- nothing kept outside axHub, nothing left behind */

    // screen.ts with every source file of screen/ (the parts the screen is split into; not the tests or their setup)
    const screenParts = fs.existsSync(path.join(here, 'screen')) ? fs.readdirSync(path.join(here, 'screen')).filter((f: string) => f.endsWith('.ts') && f !== 'test-setup.ts' && !f.endsWith('.test.ts')).sort().map((f: string) => `screen/${f}`) : [];
    const PARTS = ['shared', 'nav', 'plan-menu', 'plan-detail', 'steps', 'plans', 'orchestrator', 'testing', 'archive', 'settings', 'dialogs', 'commands'].map((f) => `screen/${f}.ts`);
    check('the check below reads every source file the screen is split into', PARTS.every((f) => screenParts.includes(f)), PARTS.filter((f) => !screenParts.includes(f)));
    const code = ['screen.ts', 'fixes.ts', 'index.ts', ...screenParts].map((f) => fs.readFileSync(path.join(here, f), 'utf8')).join('\n');
    check('the screen keeps nothing by itself: no file, no browser storage, no cookie', !/localStorage|sessionStorage|indexedDB|document\.cookie|node:fs|writeFile|require\(/.test(code));
    check('what it saves is in its own rows on axHub', (await keysOf(OWNER)).length > 0 && [...asked].every((o) => o === OWNER || o === 'plugins/amberx-shell' || o.startsWith('plugins/') || o.startsWith('apps/')), [...asked]);
    check('the manifest names every command the code has, and the screen\'s among them', ['screen', 'go', 'filter', 'sort', 'search', 'slots', 'slot.show', 'dialog', 'dialog.close', 'fix-library', 'fix.add', 'fix.edit', 'fix.remove', 'fix.undo', 'pipeline.fixes'].every((id) => manifest.commands.some((c: any) => c.id === id)));
    const un = await apps.uninstall(APP);
    await apps.idle();
    const left = await apps.leftovers(APP);
    check('uninstalling the app removes the plugin, its page, its commands and every row it saved', un.ok && left.clean && shell.commands(ID).length === 0 && (await keysOf(OWNER)).length === 0 && apps.page(APP) === null, { left, keys: await keysOf(OWNER), commands: shell.commands(ID).length });
    check('and nothing of its page is handed to the port any more', Object.keys(await appScreens(shell, [{ app: APP, width: 900, height: 600 }], apps)).length === 0);
  },
};

/** Every test file of the screen, imported here so this file runs them all. */
const FILE_PHASES: Record<TestFile, () => Promise<Phases>> = {
  'screen.test.ts': async () => phases,
  'screen/settings.test.ts': async () => (await import('./screen/settings.test')).phases,
  'screen/plans.test.ts': async () => (await import('./screen/plans.test')).phases,
  'screen/plan-detail.test.ts': async () => (await import('./screen/plan-detail.test')).phases,
  'screen/steps.test.ts': async () => (await import('./screen/steps.test')).phases,
  'screen/plan-menu.test.ts': async () => (await import('./screen/plan-menu.test')).phases,
  'screen/dialogs.test.ts': async () => (await import('./screen/dialogs.test')).phases,
  'screen/orchestrator.test.ts': async () => (await import('./screen/orchestrator.test')).phases,
  'screen/testing.test.ts': async () => (await import('./screen/testing.test')).phases,
  'screen/archive.test.ts': async () => (await import('./screen/archive.test')).phases,
};

/** The walk through the screen: every check (own = null), or one test file's by themselves. */
export async function runScreenTests(own: TestFile | null): Promise<void> {
  await runSequence({ parts: await hostParts(), load: (file) => FILE_PHASES[file](), own });
}

if (isMain(import.meta.url)) runScreenTests(null).catch((e) => { console.error(e); proc.exit(1); });
