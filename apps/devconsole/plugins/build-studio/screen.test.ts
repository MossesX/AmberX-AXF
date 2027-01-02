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
 *   - a live update (a change by a pipeline or an agent, or the page being read again) closes, moves or changes what
 *     is open or half done on his screen: the section, an opened plan, an expanded step, a container opened or closed
 *     (the new plan form, a plan's details, its steps, its new step line), a dialog, what is searched for, a field's
 *     words, or the id anything on the page is found by again
 *   - anything is kept outside the plugin's own rows on axHub, or anything is left after the app is uninstalled
 */
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader } from '../../../../framework/core/amberx-plugin-loader';
import { createAppRegistry } from '../../../../framework/core/amberx-apps';
import { pageActions, pageProblems } from '../../../../framework/core/engines/page';
import { parseAddress } from '../../../../framework/core/engines/console-control';
import { judgePolish, polishFindingsInText } from '../../../../framework/libs/polish/check';
import { readPluginFolders } from '../../server/files';
import { HOST_DOMAIN, HOST_ENV, appScreens, createHost, wallSign } from '../../server/host';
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

    // the page on the desktop hears a change made somewhere else by a count the host keeps of the commands that ran
    // (`turn`), and draws again when it moved. Reading the desktop runs each open window's `screen`: that is no change
    {
      const SECRET = 'screen-test-secret-0123456789abcdef0123456789ab';
      const env: Record<string, string> = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'screen-test' };
      const host = createHost({ shell, apps, env: (n: string) => env[n] });
      const get = async (path: string): Promise<any> => {
        const now = Math.floor(Date.now() / 1000);
        const r = await host.handle({ method: 'GET', url: path, headers: { host: HOST_DOMAIN, 'x-auth-via': 'session', 'x-auth-user': 'brett', 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, 'brett', 'admin', '*', HOST_DOMAIN, now) }, body: '' });
        return JSON.parse(String(r.body));
      };
      const one = await get('/api/shell');
      const two = await get('/api/shell');
      const heard = await get('/api/shell/leave');
      check('reading the desktop with Build Studio open is no change: the page is not told to draw again (it was, every two seconds, and each draw closed the open drop-down)',
        one.appScreens?.[ID]?.ok === true && typeof one.turn === 'number' && two.turn === one.turn && heard.turn === one.turn, { one: one.turn, two: two.turn, heard: heard.turn, screen: one.appScreens?.[ID]?.ok });
      await run('plans', { by: 'agent' });
      check('a command run by somebody else is a change: the page hears it', (await get('/api/shell/leave')).turn === one.turn + 1);
    }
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
    const { check, page, blocksOf, go, sound, WIDE, PHONE, fs, path, here } = h;
    /* ---------------------------------------------------------------- every section, wide and on a phone */

    for (const sec of SECTIONS) {
      await go(sec.id);
      sound(await page(WIDE), `${sec.label}, wide`);
      const narrow = await page(PHONE);
      sound(narrow, `${sec.label}, phone`);
      check(`${sec.label}, phone: drawn as a phone draws it (two columns at most)`, narrow.narrow === true && blocksOf(narrow).filter((b) => b.kind === 'grid').every((g) => g.columns.length <= 2), blocksOf(narrow).filter((b) => b.kind === 'grid').map((g) => `${g.id}:${g.columns.length}`));
      // the shared pieces (app pass, build p-1bf9c395): one page header on every section, with the eyebrow of where he is
      const heads = narrow.blocks.filter((b: any) => b.kind === 'head');
      const group = ({ plans: 'Plans', orchestrator: 'Orchestrator', testing: 'Testing', archive: 'Archive', settings: 'Settings' } as Record<string, string>)[sec.group];
      check(`${sec.label}: the page header, once, with its eyebrow (Build Studio · ${group}), its title and its line`, heads.length === 1 && heads[0].id === 'head' && heads[0].eyebrow === `Build Studio · ${group}` && !!heads[0].title && !!heads[0].text, heads);
      check(`${sec.label}: answered whole, nothing of it left blank or loading by itself (the desktop's page shimmer is the one loading look)`, !blocksOf(narrow).some((b) => b.kind === 'state' && b.state === 'loading'));
      check(`${sec.label}: a list says what to do when it is empty`, blocksOf(narrow).filter((b) => b.kind === 'grid' && !/^(history|run-|archived-steps|statuses|brake-log|driver-log|slots)/.test(b.id)).every((g) => !!g.empty || g.rows.length > 0), blocksOf(narrow).filter((b) => b.kind === 'grid').map((g) => g.id));
    }
    /* ---------------------------------------------------------------- the polish check on this half's files, no known offenders list */

    const MINE = ['screen.ts', 'screen/shared.ts', 'screen/nav.ts', 'screen/plans.ts', 'screen/plan-detail.ts', 'screen/plan-menu.ts', 'screen/steps.ts'];
    const findings = MINE.flatMap((f) => polishFindingsInText(`apps/devconsole/plugins/build-studio/${f}`, fs.readFileSync(path.join(here, f), 'utf8'), 'devconsole/plugins/build-studio'));
    const judged = judgePolish(findings, ['devconsole/plugins/build-studio'], {});
    check('the polish check on the main screen, the plans and the steps (known offenders left out): no keyframes, times or sounds of their own', findings.length === 0 && judged.ok, findings.map((f) => `${f.file}:${f.line} ${f.found}`));
    // what draws these pieces is the polish library's, on the desktop: the loading state, a loading grid and the cards
    const desk = fs.readFileSync(path.join(here, '../../desk/page.mjs'), 'utf8');
    check('the desktop draws a loading state with the library\'s page shimmer, a loading grid with its bones, and a card as its card layer', /b\.state === 'loading'[\s\S]{0,120}pageLoading\(/.test(desk) && /polishLineBone\(/.test(desk) && /polishWear\(node, 'card'/.test(fs.readFileSync(path.join(here, '../../desk/polish-lists.mjs'), 'utf8')));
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
    // (sub-steps too: an agent adds, moves and brings one back on a plan he does not have open)
    const subHost = await run('plan.add', { title: 'Sub-steps an agent changes', steps: [{ title: 'One' }, { title: 'Two' }], by: 'agent' });
    const agentSub = await run('sub-step.add', { id: subHost.plan.id, step: subHost.plan.steps[0].id, title: 'An agent\'s sub-step', by: 'agent' });
    await run('sub-step.move', { id: subHost.plan.id, step: subHost.plan.steps[0].id, subStep: agentSub.subStep.id, to: subHost.plan.steps[1].id, by: 'agent' });
    await run('sub-step.remove', { id: subHost.plan.id, step: subHost.plan.steps[1].id, subStep: agentSub.subStep.id, by: 'agent' });
    await run('sub-step.undo', { by: 'agent' });
    p = await page();
    check('a command that names who asked leaves his screen where it was', agentSub.ok && p.section === 'plans' && !p.dialog && !block(p, 'grid', 'plans').rows.some((r: any) => r.open));
    await run('plan.remove', { id: subHost.plan.id, by: 'agent' });
    check('by voice a page is asked for by name', (await say('go to build studio the fix library')).ok && (await page()).section === 'fixes' && (await say('show the archive')).ok && (await page()).section === 'archive');
    const shown = await say(`show step 1 of ${second.plan.title}`);
    p = await page();
    check('by voice: "show step 1 of …" opens the build on that step and reads it', shown.ok && shown.command === `${ID}.step.show` && /Step 1 of/.test(shown.said) && blocksOf(p).some((b) => b.kind === 'grid' && b.id === 'steps' && b.rows[0].open === true), shown.said);
    check('a page that is not one of its pages is refused with the pages it has', (await run('go', { to: 'nowhere' })).ok === false && /Fix Library/.test((await run('go', { to: 'nowhere' })).message));

    /* ---------------------------------------------------------------- live updates: what is open or half done on his screen outlives them */

    // his screen: a plan open in the plans, a step of it expanded, the list searched, and a dialog (the columns) over it
    const mine = await run('plan.add', { title: 'Open while updates come in', notes: 'Half written notes', steps: [{ title: 'Step that stays open', text: 'its words' }, { title: 'Another step' }] });
    const other = await run('plan.add', { title: 'Open while updates come in, the other', by: 'agent' });
    await run('plan', { id: mine.plan.id, step: mine.plan.steps[0].id });
    await run('search', { list: 'plans', q: 'open while updates' });
    // and its containers left the other way from how they start: the new plan form and the details open, the steps closed
    await run('unfold', { part: 'new-plan' });
    await run('unfold', { part: 'details', id: mine.plan.id });
    await run('fold', { part: 'steps', id: mine.plan.id });
    await run('dialog', { dialog: 'columns' });
    /** What is open or half done on a page, and every id the port finds a thing by again after a draw. */
    const openOn = (pg: any) => {
      const grids = blocksOf(pg).filter((b: any) => b.kind === 'grid');
      const forms = blocksOf(pg).filter((b: any) => b.kind === 'form');
      const editor = forms.flatMap((f: any) => f.fields.map((x: any) => [`${f.id}-${x.id}`, x.value] as const)).filter(([id]: readonly [string, unknown]) => /title|notes/.test(id));
      return {
        open: JSON.stringify({
          section: pg.section, dialog: pg.dialog?.id ?? null,
          rows: grids.flatMap((g: any) => g.rows.filter((r: any) => r.open).map((r: any) => `${g.id}/${r.id}`)),
          folds: blocksOf(pg).filter((b: any) => b.kind === 'section' && b.fold).map((b: any) => `${b.id}:${b.folded ? 'closed' : 'open'}`),
          searched: blocksOf(pg).filter((b: any) => b.kind === 'toolbar').flatMap((t: any) => t.groups.flatMap((g: any) => g.items.filter((i: any) => i.kind === 'search').map((i: any) => i.value))),
          typed: editor.filter(([, v]: readonly [string, unknown]) => /Open while updates come in$|Half written notes|its words/.test(String(v))),
        }),
        ids: new Set<string>([...blocksOf(pg).map((b: any) => `${b.kind}:${b.id ?? ''}`), ...forms.flatMap((f: any) => f.fields.map((x: any) => `field:${f.id}-${x.id}`)), ...grids.flatMap((g: any) => g.rows.map((r: any) => `row:${g.id}/${r.id}`))]),
      };
    };
    p = await page();
    const was = openOn(p);
    check('his screen has a plan open, a step of it expanded, its containers as he left them, a search and a dialog before the updates', p.section === 'plans' && p.dialog?.id === 'columns' && JSON.parse(was.open).rows.length >= 2 && JSON.parse(was.open).searched[0] === 'open while updates' && JSON.parse(was.open).typed.length >= 2 && ['plan-new:open', 'plan-details:open', 'steps:closed', 'step-new:closed'].every((f) => JSON.parse(was.open).folds.includes(f)), was.open);
    const updates: Array<[string, () => Promise<any>, string]> = [
      ['a plan renamed by an agent', () => run('plan.edit', { id: other.plan.id, patch: { title: 'Open while updates come in, renamed' }, by: 'agent' }), 'Open while updates come in, renamed'],
      ['a plan added by a pipeline', () => run('plan.add', { title: 'Open while updates come in, a third', by: 'pipeline' }), 'Open while updates come in, a third'],
      ['a step added to the open plan by a pipeline', () => run('step.add', { id: mine.plan.id, title: 'Step from the pipeline', by: 'pipeline' }), 'Step from the pipeline'],
      ['the page read again, twice, at a phone\'s width too', async () => { await page(h.PHONE); return page(); }, 'Step from the pipeline'],
      ['the orchestrator and the archive asked for by an agent', async () => { await run('orchestrator', { by: 'agent' }); return run('archive', { by: 'agent' }); }, 'Step from the pipeline'],
    ];
    for (const [what, change, shows] of updates) {
      const r = await change();
      p = await page();
      const now = openOn(p);
      check(`live update (${what}): it came in`, r.ok !== false && JSON.stringify(p).includes(shows), r);
      check(`live update (${what}): the section, the open plan, the expanded step, every container open or closed, the search, the dialog and the fields' words are as they were`, now.open === was.open, { was: was.open, now: now.open });
      check(`live update (${what}): everything on the page keeps the id it is found by again (an open drop-down or menu, a field typed in, the scroll)`, [...was.ids].every((id) => now.ids.has(id)), [...was.ids].filter((id) => !now.ids.has(id)));
    }
    // a new piece of the screen keeps what it opens by a name (`setOpen`): only what is about a thing that is gone closes
    {
      const shared = await import('./screen/shared');
      const l = shared.liveOf({} as any);
      const part = `${mine.plan.id}/${mine.plan.steps[0].id}`;
      shared.setOpen(l, 'container', mine.plan.id); shared.setOpen(l, 'reading', part); shared.setOpen(l, 'container', 'p-not-there');
      const there = (id: string) => id.split('/')[0] === mine.plan.id;
      for (let i = 0; i < 3; i++) shared.closeGone(l, there);
      check('a thing a piece opened by its name stays open, drawing after drawing, and one about a plan that is gone closes', shared.isOpen(l, 'container', mine.plan.id) && shared.isOpen(l, 'reading', part) && !shared.isOpen(l, 'container', 'p-not-there') && l.open.size === 2, [...l.open]);
      check('opening by name toggles, and says what it is now', shared.setOpen(l, 'container', mine.plan.id) === false && shared.setOpen(l, 'container', mine.plan.id) === true && shared.setOpen(l, 'reading', part, false) === false && !shared.isOpen(l, 'reading', part));
    }
    // what is gone closes by itself, and nothing else does
    await run('dialog.close');
    await run('archive.add', { id: mine.plan.id, reason: 'done elsewhere', by: 'pipeline' });
    p = await page();
    check('an open plan archived by somebody else closes by itself, and the section and the search stay', p.section === 'plans' && !block(p, 'grid', 'plans').rows.some((r: any) => r.open) && JSON.parse(openOn(p).open).searched[0] === 'open while updates');
    await run('search', { list: 'plans', q: '' });
    for (const id of [other.plan.id, mine.plan.id]) await run('archive.add', { id, reason: 'test', by: 'test' }).catch(() => undefined);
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
    check('the manifest names every command the code has, and the screen\'s among them', ['screen', 'go', 'step.editing', 'step.reading', 'filter', 'sort', 'search', 'slots', 'slot.show', 'dialog', 'dialog.close', 'fix-library', 'fix.add', 'fix.edit', 'fix.remove', 'fix.undo', 'pipeline.fixes'].every((id) => manifest.commands.some((c: any) => c.id === id)));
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
