#!/usr/bin/env node
/**
 * create-app (app shell): `axf create-app` makes a new app from the app-shell template and refuses to finish unless it
 * has the whole shell: landing + loading screen, settings (lib-settings), its own default app menu and nav named in the
 * manifest (app-menus@1), the default colour theme with its light / dark pair, and a voice-command registry.
 *
 * create-plugin (AmberX): `axf create-plugin` makes a new AmberX plugin (amberx-plugin@1; with no app, its own app on
 * the desktop) from the plugin template and refuses to finish unless it draws no frame of its own (the window, its
 * title bar and every dialog are the window and dialog library's), has the default banner title bar, starts with the
 * default settings style (Agent X) with the seven listed to pick from, names no level and has no setting for where it
 * opens. The whole contract is held by `framework/core/amberx-plugin-contract.test.ts`, which makes one too.
 *
 *   node framework/spec/check-create-app.mjs     makes an app in a temp folder, checks every shell part, then checks
 *                                                that appShellReport names each part once it is taken away; then the
 *                                                same for a plugin and pluginShapeReport
 *
 * edit-pages@1 (the template passes): the page a new app and a new plugin start with is a page@1 document where every
 * block, tab and tool has an id and a name. The check builds each made page and asks editPageProblems (from the
 * framework, not from the made copy), then runs the test each one is made with (src/page.test.ts in an app,
 * page.test.ts in a plugin), which must pass; a made page with a piece that has no id fails its test in plain words.
 */
import { existsSync, mkdtempSync, rmSync, readFileSync, writeFileSync, unlinkSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_SHELL_NEEDS, PLUGIN_SHAPE_NEEDS, appShellReport, createApp, createPlugin, pluginShapeReport, pluginTemplateInfo, settingsStyles } from '../cli/build-engine.mjs';
import { auditAppMenus } from '../core/engines/app-menus-rules.mjs';

const FRAMEWORK = join(dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const ok = (cond, msg) => { if (cond) console.log(`  ✓ ${msg}`); else { failed++; console.error(`  ✗ ${msg}`); } };
const tmp = mkdtempSync(join(tmpdir(), 'axf-create-app-'));
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
/** Runs a TypeScript file with tsx (as CI runs tests), from `cwd`. */
const tsx = (file, cwd) => spawnSync('npx', ['-y', 'tsx', file], { cwd, encoding: 'utf8', timeout: 240_000, env: { ...process.env, AXF_FRAMEWORK_CORE: '' } });
const said = (r) => `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? r.error.message : ''}`.trim();
/**
 * The problems editPageProblems (the framework's own, never the made copy) finds on each draw of a made page: `draws`
 * is TypeScript that sets `pages` (a list) from the made files. Also runs pageProblems on each.
 */
const pageProbe = (name, imports, draws) => {
  const file = join(tmp, `probe-${name}.mts`);
  const url = (f) => JSON.stringify(new URL(`file://${f}`).href);
  writeFileSync(file, [
    `import { editPageProblems, editScreenOf } from ${url(join(FRAMEWORK, 'core', 'edit-pages.ts'))};`,
    `import * as pageEngine from ${url(join(FRAMEWORK, 'core', 'engines', 'page.ts'))};`,
    ...imports.map(([what, f]) => `import ${what} from ${url(f)};`),
    'const pages: any[] = [];',
    draws,
    'console.log(JSON.stringify({ problems: pages.flatMap((p) => [...pageProblems(p), ...editPageProblems(p, [])]), ids: pages.map((p) => editScreenOf(p).parts.map((x) => x.id)) }));',
    'function pageProblems(p: any) { return pageEngine.pageProblems(p); }',
  ].join('\n'));
  const r = tsx(file, tmp);
  try { return JSON.parse(String(r.stdout).trim().split('\n').pop()); } catch { return { problems: [`the probe did not run: ${said(r).slice(0, 400)}`], ids: [] }; }
};

try {
  const dir = join(tmp, 'app');
  const res = createApp({ dir, name: 'Shell Check', log: () => {} });
  ok(res.report.ok, 'the new app validates');
  ok(res.shell.applies && res.shell.missing.length === 0, `the new app has the whole shell (${APP_SHELL_NEEDS.join(', ')})`);

  const m = readJson(join(dir, 'axf.manifest.json'));
  ok(m.defaults['nav-menu'] === 'default-shell-check-nav' && m.defaults['app-menu'] === 'default-shell-check-appmenu', 'the manifest names its own nav + app menu');
  const own = ['nav-menu', 'app-menu'].flatMap((t) => readdirSync(join(dir, 'src/assets', t)).map((n) => readJson(join(dir, 'src/assets', t, n))));
  // The shared menus baked with every app are the framework's (never offered), not the app's own.
  const sharedIds = ['nav-menu', 'app-menu'].flatMap((t) => readdirSync(join(FRAMEWORK, 'assets', t)).map((n) => `${t}/${n.slice(0, -5)}`));
  const audit = auditAppMenus('shell-check', { defaults: m.defaults, ownAssets: own, sharedIds });
  ok(audit.errors.length === 0, `app-menus@1 audit passes${audit.errors.length ? `: ${audit.errors.join('; ')}` : ''}`);
  ok(m.defaults['color-theme'] === 'fresh-light' && m.defaults['theme-switch'] === 'fresh-day-night', 'starts on the framework default theme with its light / dark switch');

  let threw = false;
  try { createApp({ dir: join(tmp, 'other'), name: 'X', template: 'android-compose', log: () => {} }); } catch { threw = true; }
  ok(threw, 'create-app refuses a template without the app shell');

  // Take each part away and the report names it.
  const cut = (need, fn) => { const undo = fn(); const r = appShellReport(dir); ok(r.missing.some((x) => x.need === need), `missing ${need} is reported`); undo(); };
  const edit = (f, from, to) => () => { const p = join(dir, f); const t = readFileSync(p, 'utf8'); writeFileSync(p, t.replace(from, to)); return () => writeFileSync(p, t); };
  cut('loading', edit('src/App.tsx', '<Loading />', 'null'));
  cut('commands', () => { const p = join(dir, 'src/commands.ts'); const t = readFileSync(p, 'utf8'); unlinkSync(p); return () => writeFileSync(p, t); });
  cut('appMenu', edit('axf.manifest.json', '"default-shell-check-appmenu"', '"standard-desktop"'));
  cut('themes', edit('axf.manifest.json', '"color-theme": "fresh-light"', '"color-theme": "nebula"'));
  cut('settings', edit('src/App.tsx', "'./axf/libs/settings'", "'./axf/libs/other'"));
  ok(appShellReport(dir).missing.length === 0, 'restored app has the whole shell again');

  // ---- edit-pages@1: the app's landing page has an id and a name on every piece, and its own test says so
  ok(existsSync(join(dir, 'src/page.ts')) && /homePage\(/.test(readFileSync(join(dir, 'src/views/Home.tsx'), 'utf8')), 'the new app starts with its landing page as a page@1 document (src/page.ts), drawn by Home');
  const appProbe = pageProbe('app', [['{ homePage }', join(dir, 'src/page.ts')]], "pages.push(homePage({ name: 'Shell Check', width: 400 }), homePage({ name: 'Other', width: 1400 }));");
  ok(appProbe.problems.length === 0, `the new app's page has an id and a name on every block, tab and tool (editPageProblems)${appProbe.problems.length ? `: ${appProbe.problems.join('; ')}` : ''}`);
  ok(appProbe.ids.length === 2 && appProbe.ids[0].length > 0 && JSON.stringify(appProbe.ids[0]) === JSON.stringify(appProbe.ids[1]), `its pieces have the same ids on every draw (${(appProbe.ids[0] ?? []).join(', ')})`);
  const appTest = tsx('src/page.test.ts', dir);
  ok(existsSync(join(dir, 'src/page.test.ts')) && appTest.status === 0 && /wired for edit mode/.test(said(appTest)), `the new app's own test (src/page.test.ts) asks editPageProblems and passes${appTest.status === 0 ? '' : `: ${said(appTest).slice(0, 600)}`}`);
  {
    const undo = edit('src/page.ts', "id: HOME_PIECES.project, ", '')();
    const r = tsx('src/page.test.ts', dir);
    ok(r.status !== 0 && /a block needs an id/.test(said(r)), 'a made app page with a section without an id fails its test, in plain words');
    undo();
  }

  // ---- create-plugin: a new AmberX plugin (or app) from the plugin template
  const SEVEN = ['agent-x', 'folder-tabs', 'side-tabs', 'two-rows', 'tiles', 'bottom-bar', 'columns'];
  const tpl = pluginTemplateInfo();
  ok(JSON.stringify(settingsStyles().map((x) => x.id)) === JSON.stringify(SEVEN) && tpl.settingsStyle === 'agent-x', 'the plugin template lists the seven settings styles to pick from, the Agent X style first as the default');
  ok(tpl.frame === 'framework/libs/windows', 'the plugin template uses the window and dialog library for its frame');
  const tplDir = join(FRAMEWORK, 'templates', tpl.id);
  const tplText = tpl.files.map((f) => readFileSync(join(tplDir, f), 'utf8')).join('\n');
  ok(!/"level"\s*:/.test(tplText) && !/opens ?in|where it opens|"placement"/i.test(tplText), 'the plugin template has no level and no Where it opens');

  const pdir = join(tmp, 'shell-check-plugin');
  const made = createPlugin({ dir: pdir, name: 'Shell Check Plugin', log: () => {} });
  ok(made.shape.missing.length === 0, `the new plugin has everything a plugin is born with (${PLUGIN_SHAPE_NEEDS.join(', ')})`);
  const pm = readJson(join(pdir, 'plugin.json'));
  ok(pm.$axf === 'amberx-plugin@1' && pm.id === 'shell-check-plugin' && pm.label === 'Shell Check Plugin' && pm.app === undefined && pm.audience === 'owner', 'with no app it stands as its own app, for the owner; its id is its folder');
  ok(JSON.stringify(pm.titleBar) === JSON.stringify({ left: ['logo-name'], middle: [], right: ['clock', 'account', 'gear'] }) && pm.dialog === undefined, 'it gets the default banner title bar (logo and name, clock, account icon, gear) and the default dialog');
  ok(Number.isInteger(pm.window?.minSize?.w) && Number.isInteger(pm.window?.minSize?.h), 'it says the smallest its window may be');
  ok(pm.settingsStyle === 'agent-x', 'it starts with the Agent X settings style');
  ok(pm.settings.length > 0 && pm.settings.every((x) => !('level' in x) && x.label && x.default !== undefined), 'its settings have a plain name and a default, and no level');
  ok(pm.commands.every((x) => x.phrases?.length) && pm.commands.some((x) => x.id === 'screen'), 'every action is a command with a spoken phrase, and its page is its screen command');
  ok(SEVEN.every((id) => readFileSync(join(pdir, 'README.md'), 'utf8').includes(`\`${id}\``)), 'its readme lists the seven settings styles');

  const styled = createPlugin({ dir: join(tmp, 'side-plugin'), app: 'shell-check', settingsStyle: 'side-tabs', log: () => {} });
  ok(styled.manifest.settingsStyle === 'side-tabs' && styled.manifest.app === 'shell-check' && styled.manifest.audience === undefined, 'a plugin of an app, in another of the seven styles');
  const refuses = (o, says) => { try { createPlugin({ dir: join(tmp, 'refused'), log: () => {}, ...o }); return false; } catch (e) { return says.test(e.message); } };
  ok(refuses({ settingsStyle: 'neon-tabs' }, /Settings style "neon-tabs" does not exist\. Pick one of: agent-x, /), 'create-plugin refuses a settings style that does not exist, and lists the seven');
  ok(refuses({ dir: join(tmp, 'Not An Id') }, /cannot be a plugin's id/), 'create-plugin refuses a folder name that cannot be an id');
  ok(refuses({ dir: pdir }, /not empty/), 'create-plugin never writes over a folder that has something in it');

  // Break each thing and the report names it.
  const pcut = (need, fn) => { const undo = fn(); const r = pluginShapeReport(pdir); ok(r.missing.some((x) => x.need === need), `plugin: ${need} is reported`); undo(); };
  const pedit = (f, from, to) => () => { const p = join(pdir, f); const t = readFileSync(p, 'utf8'); if (!t.includes(from)) throw new Error(`${f} has no ${from}`); writeFileSync(p, t.replace(from, to)); return () => writeFileSync(p, t); };
  pcut('manifest', pedit('plugin.json', '"id": "shell-check-plugin"', '"id": "other"'));
  pcut('frame', pedit('index.ts', 'export const commands = {', "export const frame = '<dialog open>';\nexport const commands = {"));
  pcut('frame', pedit('plugin.json', '"left": [', '"left": "logo-name", "was": ['));
  pcut('settingsStyle', pedit('plugin.json', '"settingsStyle": "agent-x"', '"settingsStyle": "neon-tabs"'));
  pcut('settingsStyle', pedit('plugin.json', '"id": "greet"', '"id": "settings.screen"'));
  pcut('noLevel', pedit('plugin.json', '"type": "text"', '"type": "text", "level": "basic"'));
  pcut('noOpensIn', pedit('plugin.json', '"key": "greeting"', '"key": "opensIn"'));
  pcut('commands', pedit('plugin.json', '"id": "greet"', '"id": "wave"'));
  ok(pluginShapeReport(pdir).missing.length === 0, 'restored plugin has everything again');

  // ---- edit-pages@1: the plugin's page has an id and a name on every piece, and its own test says so
  const stand = "const ctx = (s: any) => ({ id: 'shell-check-plugin', engines: { get: () => pageEngine }, settings: { get: async (k: string) => s[k] } });";
  const plugProbe = pageProbe('plugin', [['{ commands }', join(pdir, 'index.ts')]], `${stand}\npages.push(await commands.screen({ width: 400 }, ctx({ greeting: 'Hello' })), await commands.screen({ width: 1400 }, ctx({ greeting: 'Hi there' })), await commands.screen({ width: 1400 }, ctx({})));`);
  ok(plugProbe.problems.length === 0, `the new plugin's page has an id and a name on every block, tab and tool (editPageProblems)${plugProbe.problems.length ? `: ${plugProbe.problems.join('; ')}` : ''}`);
  ok(plugProbe.ids.length === 3 && plugProbe.ids[0].length > 0 && JSON.stringify(plugProbe.ids[0]) === JSON.stringify(plugProbe.ids[1]), `its pieces have the same ids on every draw (${(plugProbe.ids[0] ?? []).join(', ')})`);
  const plugTest = tsx(join(pdir, 'page.test.ts'), tmp);
  ok(existsSync(join(pdir, 'page.test.ts')) && plugTest.status === 0 && /wired for edit mode/.test(said(plugTest)), `the new plugin's own test (page.test.ts) asks editPageProblems and passes${plugTest.status === 0 ? '' : `: ${said(plugTest).slice(0, 600)}`}`);
  {
    const undo = pedit('index.ts', "{ kind: 'head', id: 'head', ", "{ kind: 'head', ")();
    const r = tsx(join(pdir, 'page.test.ts'), tmp);
    ok(r.status !== 0 && /a block needs an id/.test(said(r)), 'a made plugin page with a block without an id fails its test, in plain words');
    undo();
  }
} catch (e) {
  failed++;
  console.error(`  ✗ ${e.message}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `create-app: ${failed} failure(s)` : 'create-app: every new app is born with the app shell; every new plugin with no frame of its own, the default title bar and the Agent X settings style; both with a page wired for edit mode');
process.exit(failed ? 1 : 0);
