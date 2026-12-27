/**
 * No Dev Console icon on the desktop: its plugins each have their own (Brett, Dec 26 2026).
 *
 *   npx -y tsx apps/devconsole/server/desktop-icons.test.ts
 *
 * On the Dev Console's real manifest and plugin folders, with the store on axHub in memory. Fails when:
 *   - a desktop that has the Dev Console's icon and its pin today still shows either after this build, or a new
 *     desktop gets one; or resetting the desktop brings the icon back
 *   - Build Studio or Sandbox has no icon of its own, or one of the ways in (its icon, the dock, its name by voice,
 *     its nav command by voice or REST, "open …", the Settings list) does not open it in its own window
 *   - "open the dev console" by voice no longer opens the app, or the app or anything it saved is gone
 *   - the Settings list still has the Dev Console's row, or lost a row of its plugins
 *   - a plugin added to the app later, with a page, does not get its own icon by itself
 *   - the Sandbox's page is not a page@1 document, or a press on it is not one of its registered commands
 */
import { createAmberxShell } from '../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginFolder, type PluginModule, type PluginStore } from '../../../framework/core/amberx-plugin-loader';
import { createAppRegistry } from '../../../framework/core/amberx-apps';
import { createAppSettings } from '../../../framework/core/amberx-settings';
import { createSettingsPages, type SettingsOwner } from '../../../framework/core/settings-page';
import { pageActions, pageProblems } from '../../../framework/core/engines/page';
import { readPluginFolders } from './files';
import { hostCommands, shellView } from './host';
import { pluginSource } from './plugins';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;

async function main() {
  const fs: any = await import('node:fs');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const appManifest = JSON.parse(fs.readFileSync(path.resolve(here, '../app.manifest.json'), 'utf8'));
  const folders = readPluginFolders(path.resolve(here, '../plugins'));
  const APP = 'devconsole';
  const PLUGINS = ['build-studio', 'sandbox'];

  let failed = 0;
  let passed = 0;
  const check = (name: string, ok: unknown, detail: unknown = '') => {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 900) : ''}`);
  };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  /** The store on axHub, in memory: one owner's part of it, as the shell and the plugins are handed it. */
  type Data = Map<string, unknown>;
  const ownerStore = (data: Data, owner: string) => ({
    value: async (rel: string, fallback: unknown = null) => (data.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${owner}|${rel}`))) : fallback),
    set: async (rel: string, v: unknown) => { data.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
    delete: async (rel: string) => { data.delete(`${owner}|${rel}`); },
    list: async (o: { prefix?: string } = {}) => ({ items: [...data.keys()].filter((k) => k.startsWith(`${owner}|${o.prefix ?? ''}`)).map((k) => ({ path: k.slice(owner.length + 1) })) }),
  });
  const newData = (): Data => new Map();

  /** A console on a store: the shell, the host's commands, the app with its plugins, and the settings pages. */
  const start = async (data: Data, manifest: any, more: PluginFolder[] = []) => {
    const store = (owner: string): PluginStore => ownerStore(data, owner) as unknown as PluginStore;
    const env: Record<string, string> = { AMBERX_SHA: '0123456789abcdef0123', AMBERX_DOMAIN: 'devconsole.amberxai.com' };
    const shell = createAmberxShell({ store });
    shell.extend(hostCommands((n) => env[n]));
    const all = [...folders, ...more];
    const shipped = pluginSource(folders);
    const loader = createPluginLoader({ shell, source: async () => [...(await shipped()), ...more], store });
    const apps = createAppRegistry({ shell, catalog: [manifest], loader, store });
    let late: ReturnType<typeof createSettingsPages> | null = null;
    const defaults = createAppSettings({ shell, store, desktop: true, sections: async (app, shown) => (late ? late.sections(app, shown) : []), listed: { changed: async (id) => (late ? late.listed.changed(id) : false), reset: async (id) => { await late?.listed.reset(id); } } });
    const manifestOf = (folder: string) => all.find((f) => f.folder === folder)?.manifest as any;
    const pages = createSettingsPages({
      shell, settings: defaults, store,
      owners: (): SettingsOwner[] => [
        ...apps.apps().map((a): SettingsOwner => ({ id: a.id, label: a.name, ...(a.icon ? { icon: a.icon } : {}), kind: 'app', manifest: a })),
        ...loader.plugins().map((p): SettingsOwner => ({ id: p.id, label: p.label, kind: 'plugin', ...(p.app ? { app: p.app } : {}), manifest: manifestOf(p.folder) ?? {} })),
      ],
    });
    late = pages;
    const restored = await apps.restore();
    const tiles = async () => (await shell.desktop()).tiles.map((t) => t.id);
    const dock = async () => (await shell.workspace()).dock.map((d) => d.id);
    const top = async () => (await shell.workspace()).focused;
    const closeAll = async () => { for (const w of (await shell.workspace()).windows) await shell.run('amberx.window.close', { app: w.app }); };
    return { shell, loader, apps, pages, restored, env, tiles, dock, top, closeAll, store };
  };

  /* ---------------------------------------------------------------- the manifest */

  check('the Dev Console\'s manifest takes its icon away, and the app holds Build Studio and Sandbox', appManifest.desktop === false && same([...appManifest.plugins].sort(), PLUGINS));
  for (const id of PLUGINS) {
    const m = folders.find((f) => f.folder === id)?.manifest as any;
    check(`${id} says its icon is on the desktop and has a page of its own`, m?.desktop === true && m.app === APP && m.commands.some((c: any) => c.id === 'screen') && !!m.nav?.command, m);
  }

  /* ---------------------------------------------------------------- a desktop that has the icon and the pin today */

  const oldData = newData();
  // as it shipped until now: the same manifest without `desktop`, and Sandbox with no icon of its own
  const { desktop: _gone, ...oldManifest } = appManifest;
  const before = await start(oldData, oldManifest);
  await before.shell.run('amberx.pin', { app: APP });
  await before.shell.run('amberx.pin', { app: 'build-studio' });
  await before.shell.run('amberx.tile.first', { app: APP });
  check('today: the Dev Console has its icon, first on the desktop, and its pin in the dock', before.restored.ok && (await before.tiles())[0] === APP && same(await before.dock(), [APP, 'build-studio']), [await before.tiles(), await before.dock()]);
  const fixed = await before.shell.run('build-studio.fix.add', { title: 'A fix written before the icon went', fails: 'x', fix: 'y' }) as any;
  check('Build Studio saves something before the icon goes', fixed.ok, fixed);
  await before.shell.run('sandbox.reset', { branch: 'main' });
  const savedBefore = async (d: Data) => Object.fromEntries(await Promise.all(['plugins/build-studio', 'plugins/sandbox'].map(async (o) => [o, (await ownerStore(d, o).list()).items.map((i: any) => i.path).sort()])));
  const kept = await savedBefore(oldData);
  before.shell.dispose();

  const c = await start(oldData, appManifest);
  check('after: the app is still installed with both plugins, and nothing was installed anew', c.restored.ok && c.restored.first === false && same(c.restored.installed, [APP]) && same(c.apps.apps()[0]!.loaded.sort(), PLUGINS) && c.apps.apps()[0]!.missing.length === 0, c.restored);
  const desk = await c.shell.desktop();
  check('the Dev Console\'s icon is gone from the desktop, shown or hidden', !desk.tiles.some((t) => t.id === APP) && !desk.hidden.some((t) => t.id === APP), desk);
  check('Build Studio and Sandbox each have their own icon', same(desk.tiles.map((t) => t.id).sort(), PLUGINS) && desk.tiles.every((t) => t.command === 'amberx.open' && t.address === `view:amberx-desktop/button:${t.id}` && !!t.icon), desk.tiles);
  check('its pin is gone from the dock; Build Studio\'s stays', same(await c.dock(), ['build-studio']), await c.dock());
  check('nothing the app or its plugins saved was touched', same(await savedBefore(oldData), kept) && kept['plugins/build-studio'].length > 0 && kept['plugins/sandbox'].length > 0, kept);
  check('the fix and the reset made before are still there', JSON.stringify(await c.shell.run('build-studio.fix-library')).includes('A fix written before the icon went') && ((await c.shell.run('sandbox.history')) as any).resets?.length === 1);
  const reset = await c.shell.voice('reset the desktop') as any;
  check('putting the desktop back as it was does not bring the icon back', reset.ok && reset.command === 'amberx.tiles.reset' && same((await c.tiles()).sort(), PLUGINS), await c.tiles());
  const pinNo = await c.shell.voice('pin dev console') as any;
  check('the Dev Console cannot be pinned or put on the desktop again; the answer says where its screens are', !pinNo.ok && pinNo.code === 'not_available' && /Build Studio and Sandbox each have their own/.test(pinNo.message) && !(await c.dock()).includes(APP) && !(await c.shell.voice('put dev console on the desktop') as any).ok && !(await c.tiles()).includes(APP), pinNo);

  /* ---------------------------------------------------------------- every way in */

  const view = async () => (await shellView(c.shell, c.apps)) as any;
  for (const [id, label, words] of [['build-studio', 'Build Studio', ['build studio', 'open build studio', 'show build studio']], ['sandbox', 'Sandbox', ['sandbox', 'open the sandbox', 'show the sandbox', 'open sandbox']]] as const) {
    const onlyOwn = async (how: string, r: any) => {
      const w = await c.shell.workspace();
      check(`${label}, ${how}: it opens in its own window, on top, and the Dev Console's window does not open`, r.ok && w.focused === id && w.windows.some((x) => x.app === id) && !w.windows.some((x) => x.app === APP), [r, w.windows.map((x) => x.app)]);
      await c.closeAll();
    };
    const tile = (await c.shell.desktop()).tiles.find((t) => t.id === id)!;
    await onlyOwn('its icon', await c.shell.run(tile.command, { app: tile.id }));
    for (const said of words) await onlyOwn(`"${said}" by voice`, await c.shell.voice(said));
    await onlyOwn('its nav command (a link, REST)', await c.shell.run(`${id}.open`, {}));
    if (id === 'sandbox') await c.shell.run('amberx.pin', { app: id });
    const inDock = (await c.shell.workspace()).dock.find((d) => d.id === id)!;
    await onlyOwn('its pin in the dock', await c.shell.run(inDock.command, { app: inDock.id }));
    // the page the host hands the port for that window
    await c.shell.run('amberx.open', { app: id });
    const v = await view();
    const screen = v.appScreens[id];
    check(`${label}: its window shows its own page`, screen?.ok && screen.kind === 'page' && screen.screen === id && pageProblems(screen).length === 0, screen ? pageProblems(screen) : 'no screen');
    check(`${label}: its window is called by its name, with its icon`, v.workspace.windows.some((w: any) => w.app === id && w.label === label && w.icon === tile.icon && w.address === `view:amberx-desktop/panel:${id}`));
    await c.closeAll();
  }
  const quiet = await c.shell.run('sandbox.open', { by: 'pipeline' });
  check('a command that names who asked (a pipeline, axHub) moves no window', quiet.ok && (await c.shell.workspace()).windows.length === 0);

  for (const said of ['open the dev console', 'open dev console', 'dev console']) {
    const r = await c.shell.voice(said) as any;
    const w = await c.shell.workspace();
    check(`"${said}" by voice still opens the Dev Console`, r.ok && w.focused === APP && w.windows.length === 1, r);
    if (said === 'dev console') {
      const v = await view();
      const mine = v.appViews[APP];
      check('its window still has its nav (Build Studio, Sandbox) and its menu, without Pin to the dock', same(mine.nav.sections.flatMap((s: any) => s.items.map((i: any) => i.plugin)).sort(), PLUGINS) && mine.menu.menus.length > 1 && !JSON.stringify(mine.menu).includes('"amberx.pin"'), mine.nav);
      check('while it is open it has a button in the dock (the way back to it), not a pin', v.workspace.dock.some((d: any) => d.id === APP && d.open && !d.pinned));
      check('no plugin\'s page is drawn in it: each is in its own window, so nothing is on screen twice', v.appScreens[APP] === undefined && mine.page === undefined);
    }
    await c.closeAll();
  }
  check('with its window closed nothing of it is in the dock', !(await c.dock()).includes(APP));

  /* ---------------------------------------------------------------- the desktop's Settings list */

  const placed = await c.shell.voice('all settings') as any;
  const rows: any[] = placed.place?.screen?.rows ?? [];
  check('the Settings list has no row for the Dev Console', placed.ok && rows.length > 0 && !rows.some((r) => r.id === APP), rows.map((r) => r.id));
  check('its plugins\' rows stay, each with the way to its page', PLUGINS.every((id) => rows.some((r) => r.id === id && r.kind === 'Plugin' && r.where === 'Part of Dev Console' && r.open?.command === 'amberx.settings.show' && r.open.args.owner === id)), rows);
  for (const id of PLUGINS) {
    const r = await c.shell.run('amberx.settings.show', { owner: id }) as any;
    check(`${id}: its row opens its settings page`, r.ok && r.owner === id && !!r.settings, r);
    const page = JSON.stringify(r.settings ?? {});
    check(`${id}: Show on desktop is on, as its default`, /"label":"Show on desktop","value":true,"changed":false,"default":"On"/.test(page), page.slice(0, 300));
    await c.closeAll();
  }
  const appPage = await c.shell.voice('dev console settings page') as any;
  check('the app\'s own settings page still opens by voice', appPage.ok && appPage.owner === APP, appPage);
  await c.closeAll();
  const off = await c.shell.run('amberx.settings.icon', { owner: 'sandbox', on: false }) as any;
  check('a plugin\'s icon can still be taken off by hand, and put back', off.ok && !(await c.tiles()).includes('sandbox') && ((await c.shell.run('amberx.settings.icon', { owner: 'sandbox', on: true })) as any).ok && (await c.tiles()).includes('sandbox'), off);

  /* ---------------------------------------------------------------- the Sandbox's page */

  const have = new Set(c.shell.commands().map((x) => x.id));
  const SHA = 'c3'.repeat(20);
  const sbx = ownerStore(oldData, 'plugins/sandbox');
  const pageNow = async (width = 1100) => c.shell.run('sandbox.screen', { width, height: 700 }) as Promise<any>;
  const held = async (name: string, p: any) => {
    check(`${name}: a page@1 document of the Sandbox`, p.ok && p.kind === 'page' && p.screen === 'sandbox' && p.asset === 'page:sandbox.status' && p.address === 'view:amberx-desktop/panel:sandbox/tab:page=sandbox' && pageProblems(p).length === 0, p.ok ? pageProblems(p) : p);
    const presses = pageActions(p);
    check(`${name}: every press is one of its registered commands`, presses.length > 0 && presses.every((a: any) => a.command.startsWith('sandbox.') && have.has(a.command)), presses.filter((a: any) => !have.has(a.command)).map((a: any) => a.command));
    return presses as any[];
  };
  const text = (p: any) => JSON.stringify(p.blocks);
  let p = await pageNow();
  let presses = await held('live, one reset waiting', p);
  check('live: it says which console this is, and Go to the sandbox is the main press', /This is the live console/.test(text(p)) && presses.some((a) => a.command === 'sandbox.visit' && a.tone === 'primary'));
  check('live: the waiting reset is said with its Cancel, and no second one can be asked', /A fresh test copy from main is asked for/.test(text(p)) && presses.some((a) => a.command === 'sandbox.cancel') && presses.some((a) => a.command === 'sandbox.reset' && !!a.disabled && !!a.confirm));
  check('live: with no build asked, it says so and what happens next', /No build is waiting for your answer/.test(text(p)) && !presses.some((a) => a.command === 'sandbox.approve'));
  check('it asks to be read again by itself while something is on its way', p.refresh === 5);
  const visit = await c.shell.voice('go to the sandbox') as any;
  check('"go to the sandbox" answers where it is, for the page to open', visit.ok && visit.command === 'sandbox.visit' && visit.openUrl === 'https://sandbox.amberxai.com' && /sandbox\.amberxai\.com/.test(visit.said), visit);
  await c.shell.run('sandbox.cancel');
  p = await pageNow();
  presses = await held('live, nothing waiting', p);
  check('a cancelled reset is in the history as a word, the form is free again, and Clear asks first', /"label":"Cancelled"/.test(text(p)) && presses.some((a) => a.command === 'sandbox.reset' && !a.disabled && a.fields?.includes('branch')) && presses.some((a) => a.command === 'sandbox.clear' && !!a.confirm) && p.refresh === 30);

  await sbx.set(`tables/reviews/v000001-${SHA.slice(0, 12)}.json`, { $axf: 'sandbox-review@1', kind: 'review', pr: 7, branch: 'claude/build-7', sha: SHA, state: 'showing', askedAt: '2026-12-26T06:00:00.000Z', round: 2, after: 'the button is too small', title: `A build with a very long name ${'that goes on '.repeat(40)}`, changed: 'Adds a page.', look: 'Look at the new page.', proof: '5 of 5 checks passed.', files: { count: 2, names: ['a.ts', 'b.ts'] } });
  await sbx.set('tables/reviews/v000002-b2b2b2b2b2b2.json', { $axf: 'sandbox-review@1', kind: 'review', pr: 8, branch: 'claude/build-8', sha: 'b2'.repeat(20), state: 'asked', askedAt: '2026-12-26T06:05:00.000Z', round: 1, title: 'Build 8' });
  p = await pageNow();
  presses = await held('live, a build waiting', p);
  check('live: the build shows with what changed, the proof and the queue, but is answered only in the sandbox', /Adds a page\./.test(text(p)) && /5 of 5 checks passed\./.test(text(p)) && /1 more build is queued/.test(text(p)) && /after you said: the button is too small/.test(text(p))
    && presses.filter((a) => ['sandbox.approve', 'sandbox.deny'].includes(a.command)).every((a) => /in the sandbox/.test(a.disabled ?? '')) && presses.filter((a) => a.command === 'sandbox.approve').length === 1, presses.filter((a) => a.command === 'sandbox.approve'));
  check('very long text is cut, never the page', !text(p).includes('that goes on '.repeat(30)));

  c.env.AMBERX_SANDBOX = '1'; c.env.AMBERX_DOMAIN = 'sandbox.amberxai.com'; c.env.AMBERX_SHA = SHA;
  p = await pageNow(400);
  presses = await held('the sandbox, on a phone', p);
  const approve = presses.find((a) => a.command === 'sandbox.approve');
  const deny = presses.find((a) => a.command === 'sandbox.deny');
  check('in the sandbox: it says so, Approve asks first and Deny takes the note', p.narrow === true && /This is the sandbox/.test(text(p)) && !!approve && !approve.disabled && !!approve.confirm && approve.tone === 'primary' && !!deny && !deny.disabled && deny.fields?.includes('note') && !presses.some((a) => a.command === 'sandbox.visit'), [approve, deny]);
  const denied = await c.shell.run(deny.command, { note: 'still too small' }) as any;
  p = await pageNow();
  await held('the sandbox, after an answer', p);
  check('the answer is in the list of builds approved and denied, as a word, with his note', denied.ok && /"label":"Denied"/.test(text(p)) && /You said: still too small/.test(text(p)) && /Nothing is ready for an answer yet/.test(text(p)));
  delete c.env.AMBERX_SANDBOX; c.env.AMBERX_DOMAIN = 'devconsole.amberxai.com'; c.env.AMBERX_SHA = '0123456789abcdef0123';

  /* ---------------------------------------------------------------- a new desktop, and a plugin added later */

  const later: PluginFolder = {
    folder: 'later', manifest: { $axf: 'amberx-plugin@1', id: 'later', label: 'Later', version: '0.1.0', icon: 'grid', app: APP, nav: { label: 'Later', command: 'open' }, noSettings: 'It has nothing to set.',
      commands: [{ id: 'open', label: 'Open Later', phrases: ['later'] }, { id: 'screen', label: 'The Later page', phrases: ['later page'] }] } as any,
    files: { 'index.ts': '' },
    load: (): PluginModule => ({ commands: { open: () => ({}), screen: () => ({ kind: 'page', screen: 'later', title: 'Later', address: 'view:amberx-desktop/panel:later', blocks: [{ kind: 'text', text: 'Later.' }] }) } }),
  };
  const fresh = await start(newData(), { ...appManifest, plugins: [...appManifest.plugins, 'later'] }, [later]);
  check('a new desktop: no icon and no pin of the Dev Console, an icon for each of its plugins', fresh.restored.ok && fresh.restored.first === true && same(await fresh.tiles(), ['build-studio', 'later', 'sandbox']) && (await fresh.dock()).length === 0, [fresh.restored, await fresh.tiles()]);
  check('a plugin added to it later, which says nothing of the desktop, got its own icon by itself', (fresh.loader.plugins().find((x) => x.id === 'later') as any)?.app === APP && (later.manifest as any).desktop === undefined && (await fresh.tiles()).includes('later'));
  const lateOpen = await fresh.shell.voice('later') as any;
  check('and it opens in its own window', lateOpen.ok && (await fresh.top()) === 'later');
  const gone = await fresh.shell.voice('confirm uninstall dev console') as any;
  check('the app can still be uninstalled by voice, and leaves nothing on the desktop', gone.ok && (await fresh.apps.leftovers(APP)).clean && (await fresh.tiles()).length === 0, gone);

  console.log(`desktop icons: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

void main();
