/**
 * The Skin Manager plugin (apps/devconsole/plugins/skins): a desktop plugin on its own, for everybody.
 *
 *   npx -y tsx apps/devconsole/plugins/skins/skins.test.ts
 *
 * Fails when:
 *   - the folder breaks the plugin contract, names an app, is not for everybody, or lists a setting without a plain
 *     name, a default and a level
 *   - its page is not a page@1 document a port can draw, or something pressed on it is not a registered command with
 *     an address; a state of it (the list, a skin tried on, the bigger look, a copy being changed, the question before
 *     deleting, nothing found, the skins away, a phone) is missing
 *   - the dock's Skins button and "skins" do not open it; it cannot be driven by voice
 *   - removed, the skin in use or the Skin list in Appearance goes with it; put back, it does not show the same list
 *   - it does not wear the shared pieces (the polish pass, build p-1bf9c395): its header is not the page head (also
 *     when the skins are away), facts or a grid sit bare outside a section card, the skin list has no empty state of
 *     its own, or the polish check (framework/libs/polish/check.ts) finds keyframes, times or sounds of its own in its
 *     files, with no known offenders list to hide behind
 */
import { SHELL_STORE_OWNER, ShellError, createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../../../../framework/core/amberx-plugin-loader';
import { checkPlugins } from '../../../../framework/core/amberx-plugin-contract';
import { LOOK_ASSET_TYPES, type LookAsset, type LookAssets } from '../../../../framework/core/amberx-look';
import { PRESET_SKINS } from '../../../../framework/core/amberx-settings';
import { createSkinPreview } from '../../../../framework/core/amberx-skins';
import { SKIN_MANAGER_APP, createSharedSkins, createSkinLibrary } from '../../../../framework/core/amberx-skin-library';
import { appearanceBox, desktopMenu } from '../../../../framework/core/desktop-settings';
import { pageActions, pageProblems, type PageDoc } from '../../../../framework/core/engines/page';
import { readPluginFolders } from '../../server/files';
import { pluginSource } from '../../server/plugins';
import { polishFindingsInText } from '../../../../framework/libs/polish/check';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;

async function main() {
  const fs: any = await import('node:fs');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const pluginsDir = path.resolve(here, '..');
  const repo = path.resolve(here, '../../../..');

  let failed = 0;
  let passed = 0;
  const check = (name: string, ok: unknown, detail = '') => {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
  };

  const byRef = new Map<string, LookAsset>();
  for (const type of LOOK_ASSET_TYPES) {
    const dir = path.join(repo, 'framework/assets', type);
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (!name.endsWith('.json')) continue;
      const a = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as LookAsset;
      byRef.set(`${type}/${a.id}`, a);
    }
  }
  const assets: LookAssets = (type, id) => byRef.get(`${type}/${id}`) ?? null;

  /* ---------------------------------------------------------------- the folder keeps the contract */

  const folders = readPluginFolders(pluginsDir);
  const mine = folders.find((f) => f.folder === 'skins');
  const m = mine?.manifest as any;
  check('the host finds the skins folder', !!mine);
  check('its test is not shipped as its code', mine && !Object.keys(mine.files).some((f) => f.endsWith('.test.ts')));
  check('every Dev Console plugin folder keeps the contract', checkPlugins(folders).ok, checkPlugins(folders).problems.join('\n     '));
  check('it stands on its own on the desktop, for everybody', m && m.app === undefined && m.audience === 'everyone' && m.single === true && typeof m.icon === 'string');
  check('every setting has a plain name, a type, a default, a level and a hint', Array.isArray(m?.settings) && m.settings.length >= 3 && m.settings.every((s: any) => s.key && s.label && s.type && s.default !== undefined && s.level && s.hint));
  check('it keeps nothing of its own: no tables', Array.isArray(m?.tables) && m.tables.length === 0);
  check('its code reaches the skins through the shell\'s commands only', !/from\s+['"][^'"]*(?:amberx-skin-library|amberx-skins|amberx-look)/.test(Object.values(mine?.files ?? {}).join('\n')));

  /* ---------------------------------------------------------------- a desktop with the plugin */

  const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../framework/core/data-store.${'mjs'}`);
  // what the owner shares: the console's own rows, one place every desktop reads
  const shareData = ownerStore(createDataStore({ backend: memoryBackend(), by: 'svc:test' }), SHELL_STORE_OWNER);
  let lastData: any = null;
  const ownerStoreList = async () => { const out: string[] = []; for (const o of ['plugins/skins', 'skins']) { try { const l = await ownerStore(lastData, o).list(); for (const i of l.items) out.push(`${i.path}=${JSON.stringify(await ownerStore(lastData, o).value(i.path, null))}`); } catch { /* none */ } } return out; };
  const make = (owner: boolean) => {
    const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
    if (owner) lastData = data;
    const store = (o: string): PluginStore => ownerStore(data, o);
    const shell = createAmberxShell({ store });
    const shared = createSharedSkins({ store: () => shareData as any, asConsole: (run) => run(), owner });
    const lib = createSkinLibrary({ shell, assets, owner, store: () => store(SHELL_STORE_OWNER) as any, shared, salt: () => 'q7w2' });
    const preview = createSkinPreview({ shell, assets, library: lib, store: (o) => store(o) as any });
    shell.install({ id: 'notes', label: 'Notes', kind: 'app' });
    const loader = createPluginLoader({ shell, source: pluginSource(folders.filter((f) => f.folder === 'skins')), store });
    return { shell, lib, preview, loader };
  };
  const d = make(true);
  const loaded = await d.loader.load('skins');
  check('the plugin loads on its own', loaded.ok, JSON.stringify(loaded));
  check('it is an app of its own on the desktop, with its page', d.shell.apps().some((a) => a.id === SKIN_MANAGER_APP && a.kind === 'app') && d.shell.commands().some((c) => c.id === 'skins.screen'));
  for (const c of d.shell.commands('skins')) check(`${c.id} has an address and words to say`, !!c.address && c.phrases.length > 0);

  const run = (command: string, args: Record<string, unknown> = {}) => d.shell.run(command, args) as Promise<any>;
  const page = async (width = 1200): Promise<PageDoc> => (await run('skins.screen', { width })) as unknown as PageDoc;
  const known = () => new Set(d.shell.commands().map((c) => c.id));
  const pressesOk = (doc: PageDoc) => pageActions(doc).filter((a) => !known().has(a.command) || !a.address);
  const block = (doc: PageDoc, kind: string) => doc.blocks.find((b: any) => b.kind === kind) as any;

  const p0 = await page();
  check('its page is a page@1 document a port can draw', pageProblems(p0).length === 0, pageProblems(p0).join('; '));
  check('every press on it is a registered command with its own address', pressesOk(p0).length === 0 && new Set(pageActions(p0).map((a) => a.address)).size === pageActions(p0).length, pressesOk(p0).map((a) => a.command).join(', '));
  const list = block(p0, 'skins');
  check('every skin is a card, in Professional and Fun', list && list.groups.map((g: any) => g.id).join() === 'professional,fun' && list.groups.flatMap((g: any) => g.cards).length === PRESET_SKINS.length && list.sheet.startsWith('skins.css'));
  check('each card has its name, its line, Use, Try on, Favorite and a menu of what works on it', list.groups[0].cards.every((c: any) => c.name && c.line && c.actions.some((a: any) => a.command === 'amberx.skins.use') && c.actions.some((a: any) => a.command === 'amberx.skins.try') && c.actions.some((a: any) => a.command === 'amberx.skins.favorite') && c.menu.length >= 5));
  check('the head says the skin in use; the toolbar has search and Light, Dark, Follow the device', /In use: /.test(block(p0, 'head').text) && JSON.stringify(block(p0, 'toolbar')).includes('"kind":"search"') && ['Light', 'Dark', 'Follow the device'].every((w) => JSON.stringify(block(p0, 'toolbar')).includes(`"label":"${w}"`)));
  check('the owner has For everybody: what a new account starts with', JSON.stringify(p0).includes('"id":"everybody"') && JSON.stringify(p0).includes('amberx.skins.starter'));
  check('on a phone it is drawn narrow', (await page(390)).narrow === true && (await page(1200)).narrow === false);

  /* ---------------------------------------------------------------- the dock's button, and voice */

  const dock = await d.preview.view();
  await run(dock.toggle.command, dock.toggle.args);
  check('the dock\'s Skins button opens the Skin Manager\'s window (not the old preview)', (await d.shell.workspace()).windows.some((w) => w.app === SKIN_MANAGER_APP && !w.minimized) && d.preview.trying() === null && (await d.preview.view()).open === false);
  const heard = await d.shell.voice('try on the coral skin') as any;
  check('"try on the coral skin" tries it on, by voice', heard.ok && d.lib.trying()?.skin === 'coral', JSON.stringify(heard).slice(0, 300));
  const p1 = await page();
  check('while trying on, a note says so with Keep and Put it back', JSON.stringify(block(p1, 'note')).includes('amberx.skins.keep') && JSON.stringify(block(p1, 'note')).includes('amberx.skins.putback') && pageProblems(p1).length === 0);
  check('"keep it" uses it', (await d.shell.voice('keep it') as any).ok && d.lib.trying() === null && (await d.preview.view()).inForce.id === 'coral');
  // a phrase two commands say word for word ("put it back": edit mode's reset of a piece, too) goes to the one it fits
  // now: with edit mode off, the skin tried on is put back
  const stub = d.shell.extend([{ id: 'edit-stub.reset', label: 'Put a piece back (edit mode, off)', phrases: ['put it back'], run: () => { throw new ShellError('invalid', 'Edit mode is off.'); } }]);
  await d.shell.voice('try on the sage skin');
  const back1 = await d.shell.voice('put it back') as any;
  check('"put it back" said while another command shares the phrase puts the skin back', stub.ok && back1.ok && d.lib.trying() === null && (await d.preview.view()).inForce.id === 'coral', JSON.stringify(back1).slice(0, 300));
  const p2 = await page();
  const coral = block(p2, 'skins').groups.flatMap((g: any) => g.cards).find((c: any) => c.id === 'coral');
  check('the one in use is marked, in words', coral.on === true && coral.chips.some((x: any) => x.label === 'In use') && !coral.actions.some((a: any) => a.command === 'amberx.skins.use'));
  check('Back to the default is offered once a skin is picked', JSON.stringify(block(p2, 'head')).includes('amberx.skins.reset'));

  /* ---------------------------------------------------------------- the dialogs */

  await run('amberx.skins.card', { skin: 'harbor' });
  const p3 = await page();
  check('the bigger look wears section cards: what it is made of and what it sets, no facts bare under the picture', p3.dialog?.blocks?.filter((b: any) => b.kind === 'facts').length === 0 && ['made-of', 'desk'].every((id) => p3.dialog.blocks.some((b: any) => b.kind === 'section' && b.id === id && b.title && b.blocks[0]?.kind === 'facts')), p3.dialog?.blocks?.map((b: any) => `${b.kind}:${b.id}`));
  check('a card opens to a bigger look: light and dark, its themes and what it sets on the desktop', p3.dialog?.id === 'look' && JSON.stringify(p3.dialog).includes('"size":"large"') && JSON.stringify(p3.dialog).includes('"label":"Light"') && JSON.stringify(p3.dialog).includes('Title bar') && pageProblems(p3).length === 0 && pressesOk(p3).length === 0);
  const made = await run('amberx.skins.copy', { skin: 'harbor', name: 'Mine' });
  // (`copy` in an answer is words the page puts on the clipboard: a new copy's id is `made`, never that)
  check('Make a copy answers with the new copy as `made`, and nothing for the clipboard', typeof made.made === 'string' && made.copy === undefined);
  const p4 = await page();
  check('Make a copy opens its editor: name, main color, corners, spacing, table rows, icon style, wallpaper', made.ok && p4.dialog?.id === 'edit' && ['Name', 'Main color', 'Corners', 'Spacing', 'Table rows', 'Icon style', 'Wallpaper'].every((w) => JSON.stringify(p4.dialog).includes(`"label":"${w}"`)) && pageProblems(p4).length === 0 && pressesOk(p4).length === 0, pageProblems(p4).join('; '));
  check('the editor shows a live picture of the copy', JSON.stringify(p4.dialog).includes(`"id":"${made.made}"`) && JSON.stringify(p4.dialog).includes('"kind":"skins"'));
  await run('amberx.skins.change', { copy: made.made, part: 'corners', value: 'square' });
  const p5 = await page();
  check('a changed part can be reset on its own, or every part', JSON.stringify(p5.dialog).includes('"id":"reset-corners"') && JSON.stringify(p5.dialog).includes('"id":"reset-all"'));
  // the editor by voice: the value names its part; a said name starts with a capital
  const said = [await d.shell.voice('make the main color meadow'), await d.shell.voice('set the corners to round'), await d.shell.voice('make the table rows shaded'), await d.shell.voice('call this skin mine by voice')] as any[];
  const ed = (await run('amberx.skins.library')).library?.edit;
  const part = (id: string) => ed?.parts.find((x: any) => x.id === id)?.value;
  check('by voice: "make the main color meadow", "set the corners to round", "make the table rows shaded"', said.every((r) => r.ok) && part('accent') === '#167e4d' && part('corners') === 'round' && part('rows') === 'shaded', said.map((r) => r.said ?? r.message)); // theme-ok: the colour a copy is given in a test
  check('by voice: a colour code works too, and a word on no list says what it takes', (await d.shell.voice('make the main color #0f766e') as any).ok && (await run('amberx.skins.library')).library?.edit?.parts.find((x: any) => x.id === 'accent')?.value === '#0f766e' && /none of the choices/.test((await d.shell.voice('make the main color fhqwhgads') as any).message ?? '')); // theme-ok: the colour a copy is given in a test
  check('by voice: a said name starts with a capital', ed?.copy?.name === 'Mine by voice', ed?.copy?.name);
  await run('amberx.skins.change', { copy: made.made, part: 'corners', value: 'square' });
  // deleting by voice: asked, then "confirm delete the skin" deletes it (a spare copy, so the rest of the test keeps Mine)
  const spare = await run('amberx.skins.copy', { skin: 'harbor', name: 'Spare' });
  const asked = await d.shell.voice('delete my spare copy') as any;
  const gone = await d.shell.voice('confirm delete the skin') as any;
  check('by voice: "delete my spare copy" asks, "confirm delete the skin" deletes it', asked.ok && gone.ok && !d.lib.listed().some((x) => x.id === spare.made), [asked.said ?? asked.message, gone.said ?? gone.message]);
  await run('amberx.skins.edit', { copy: made.made });
  await run('amberx.skins.ask', { copy: made.made });
  const p6 = await page();
  check('deleting asks first, in a small dialog, with Keep it', p6.dialog?.id === 'ask' && p6.dialog.size === 'small' && p6.dialog.close.label === 'Keep it' && JSON.stringify(p6.dialog.actions).includes('"confirm":true'));
  await run('amberx.skins.ask.close');
  await run('amberx.skins.edit.close');
  await run('amberx.skins.find', { text: 'nothing like this' });
  const p7 = await page();
  check('a search that finds nothing says so, with Clear the search', block(p7, 'skins').empty?.state === 'empty' && JSON.stringify(block(p7, 'skins').empty).includes('Clear the search') && pageProblems(p7).length === 0);
  await run('amberx.skins.find', { text: '' });

  /* ---------------------------------------------------------------- its settings */

  await run('skins.settings.set', { key: 'groups', value: false });
  await run('skins.settings.set', { key: 'showLines', value: false });
  const p8 = await page();
  check('Group the skins off: one list; lines off: no line', block(p8, 'skins').groups.length === 1 && block(p8, 'skins').groups[0].cards.every((c: any) => c.line === undefined));
  await run('skins.settings.reset', {});

  /* ---------------------------------------------------------------- Appearance agrees, and More skins */

  const box = appearanceBox({ list: d.preview.skins(), inForce: (await d.preview.view()).inForce }, { more: true });
  check('the Skin list in Appearance has the same skins, the copy included, and the one in use picked', same(box.skin.options!.slice(1).map((o) => o.id), d.lib.listed().map((s) => s.id)) && box.skin.options!.some((o) => o.id === made.made) && box.skin.value === 'coral');
  check('Appearance has More skins, which opens the Skin Manager', box.more?.command === 'amberx.open' && (box.more?.args as any).app === SKIN_MANAGER_APP);
  const menu = desktopMenu({ appearance: box, tiles: [], windows: 0 } as any);
  check('so does the desktop\'s hold menu', JSON.stringify(menu).includes('"id":"more-skins"'));

  /* ---------------------------------------------------------------- removed, and put back */

  const off = await d.loader.unload('skins');
  check('the plugin can be removed', off.ok && !d.shell.commands().some((c) => c.id.startsWith('skins.')));
  check('removed, the skin in use stays', (await d.preview.view()).inForce.id === 'coral');
  check('and the Skin list in Appearance still offers every skin, copies included', d.preview.skins().some((s) => s.id === made.made) && d.preview.skins().length === PRESET_SKINS.length + 1);
  check('and the dock\'s Skins button opens the preview again', (await run(dock.toggle.command, dock.toggle.args)).ok && (await d.preview.view()).open === true);
  await run('amberx.skins.close');
  const back = await d.loader.load('skins');
  const p9 = await page();
  check('put back, it shows the same list', back.ok && block(p9, 'skins').groups.flatMap((g: any) => g.cards).length === PRESET_SKINS.length + 1 && pageProblems(p9).length === 0);

  /* ---------------------------------------------------------------- uninstalled: nothing of it is left */

  await run('skins.settings.set', { key: 'showLines', value: false });
  await d.shell.run('amberx.open', { app: SKIN_MANAGER_APP });
  check('(its setting is saved before it is uninstalled)', JSON.stringify(await ownerStoreList()).includes('showLines'), JSON.stringify(await ownerStoreList()).slice(0, 300));
  const un = await d.loader.uninstall('skins');
  const left = d.shell.commands().filter((c) => c.id.startsWith('skins.')).map((c) => c.id);
  check('uninstalled, no command, icon or window of it is left', un.ok && left.length === 0 && !d.shell.apps().some((a) => a.id === SKIN_MANAGER_APP) && !(await d.shell.workspace()).windows.some((w) => w.app === SKIN_MANAGER_APP), JSON.stringify({ un, left }));
  const kept = await (d.loader as any).scan?.();
  check('and no setting of it is left', JSON.stringify(await (async () => { try { return await ownerStoreList(); } catch { return []; } })()).indexOf('showLines') === -1, JSON.stringify(kept ?? '').slice(0, 200));
  check('uninstalled, the skin in use and every copy stay (they are the framework\'s, not the plugin\'s)', (await d.preview.view()).inForce.id === 'coral' && d.preview.skins().some((s) => s.id === made.made));

  /* ---------------------------------------------------------------- a user, and the skins away */

  const u = make(false);
  await u.loader.load('skins');
  const pu = (await u.shell.run('skins.screen', { width: 1000 })) as any;
  check('a user\'s page has no For everybody section and no owner presses', pageProblems(pu).length === 0 && !JSON.stringify(pu).includes('"id":"everybody"') && !JSON.stringify(pu).includes('amberx.skins.offer') && !JSON.stringify(pu).includes('amberx.skins.starter'));
  check('a user sees none of the owner\'s copies unless he offers them', !JSON.stringify(pu).includes(made.made));
  const bare = createAmberxShell();
  const bareLoader = createPluginLoader({ shell: bare, source: pluginSource(folders.filter((f) => f.folder === 'skins')) });
  await bareLoader.load('skins');
  const pe = (await bare.run('skins.screen', {})) as any;
  check('with no skins here, its page says so and offers Try again', pageProblems(pe).length === 0 && pe.blocks.some((b: any) => b.kind === 'state' && b.state === 'error'));

  /* ---------------------------------------------------------------- the shared pieces (the polish pass) */

  for (const [name, doc] of [['the owner\'s list', await (async () => { await d.loader.load('skins'); return (await d.shell.run('skins.screen', { width: 1000 })) as any; })()], ['a user\'s list', pu], ['the skins away', pe]] as Array<[string, any]>) {
    check(`header: the shared page head comes first, once: ${name}`, doc.blocks?.[0]?.kind === 'head' && doc.blocks[0].title === 'Skins' && doc.blocks[0].text && doc.blocks.filter((b: any) => b.kind === 'head').length === 1, doc.blocks?.map((b: any) => b.kind));
    check(`cards: no grid or facts bare on the page, every section a titled card: ${name}`, !doc.blocks.some((b: any) => b.kind === 'grid' || b.kind === 'facts') && doc.blocks.filter((b: any) => b.kind === 'section').every((b: any) => b.title && b.blocks.length));
  }
  check('loading and empty: the skin list names its own empty state when nothing shows, never a blank list', block(p7, 'skins').groups.length === 0 && block(p7, 'skins').empty?.kind === 'state' && block(p7, 'skins').empty.title && block(p7, 'skins').empty.text);
  {
    const files = (fs.readdirSync(here) as string[]).filter((f) => /\.(?:ts|mjs|css|html)$/.test(f) && !/\.test\.|\.clickthrough\./.test(f));
    const findings = files.flatMap((f) => polishFindingsInText(`apps/devconsole/plugins/skins/${f}`, fs.readFileSync(path.join(here, f), 'utf8'), 'devconsole/plugins/skins'));
    check('the polish check finds no keyframes, times or sounds of its own in its files (no known offenders list)', files.includes('screen.ts') && !findings.length, JSON.stringify(findings));
  }

  console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ skins plugin: ${passed} checks`);
  if (failed) proc.exit(1);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

void main();
