#!/usr/bin/env node
/**
 * axf — command-line driver for the AmberX AXF build engine.
 *
 *   axf init <dir> [--name "My App"] [--id my-app] [--template react-ts|next-ts|android-compose] [--targets web,desktop,android] [--boilerplate notes] [--libraries browser] [build options]
 *            project manifest: [--repo owner/name] [--repo-exists] [--visibility private] [--description "…"] [--kind app]
 *   axf project validate|init|list|rules|schema …   project manifests (same as node framework/cli/project.mjs)
 *   axf options [dir] [--framework] [build options]   show or change build options on an existing app
 *   axf claude-project [dir] [--where github,vps,device] [--port bake|rebuild|no] …   make any folder a Claude project
 *                               and give it a home (framework/cli/claude-project.mjs; also /claude-project in Claude Code)
 *
 *   build options (framework/schemas/build-options.json; --x = on, --x on|off, --no-x = off; new builds default every option off):
 *     --wrap-groups              every section / group gets a collapse toggle top-right (style-theme wrapGroups)
 *   axf validate [dir]          validate an app (or the framework's own assets with --framework)
 *   axf list [dir]              list assets by slot
 *   axf new-asset <type> <id> [--from <id>] [--name "Name"] [--dir .]
 *   axf schemas                 regenerate JSON Schemas in framework/schemas/json
 *   axf repo create <name> [--private|--public] [--description "…"]
 *                               new GitHub repo with the GitHub App's user token (framework/cli/github-app.mjs)
 *   axf data [status|backup|verify|mode <ns> <shadow|cutover|rollback|local>|drift <ns>|migrate|get <key>|list <ns>]   axf-data (framework/cli/data.mjs)
 *   axf shot <file> --name "…" --app A --screen S [--group "<name>"] [--source <ui-review-item@1 source>] [--by type:id]
 *                               save a non-review screenshot to UI Review → Screenshots (framework/cli/shot.mjs)
 *   axf templates               list app templates (react-ts, android-compose, …)
 *   axf new-module <name> [--label "Name"] [--capabilities a,b] [--depends-on id,id] [--no-compose]
 *                               scaffold framework/android/lib-<name> (Android port)
 *   axf new-demo <library>      create apps/demo-<library>, an Android app showcasing one library
 *   axf modules                 list Android framework modules
 *   axf boilerplates            list boilerplates (framework/boilerplates)
 *   axf dev [dir] [--port 7070] [--host 0.0.0.0] [--framework]   live-reload server: watches assets, pushes changes to devices
 *   axf focus <app> [route] [selector] [--note "…"]   Watch live: the screen + element this session is changing
 *                               (writes .axf-focus.json; the console's Watch live popup scrolls to and outlines it)
 *   axf serve [--port 7080] [--token secret]    HTTP driver for the build engine (the Dev Console / VPS)
 *   axf import-ui --name "Cupertino" --kit cupertino --source git --url https://github.com/x/y [--version 1.0] [--covers BUTTON,CHIP] [--apply apps/my-app]
 *                               port a third-party UI library: clone → refactor to AXF tokens → save as kit-<id> → apply to a project
 *   axf ported-kits             list kits produced by import-ui
 *   axf library-templates       list library templates (framework/library-templates)
 *   axf new-library <name> --template feature-screens [--ports android,web,python] [--label "…"] [--param k=v] [--features a,b]
 *   axf compile-library <slug> [--ports android,web,python]    type-check / compile each port of a library
 *   axf port-library <slug> --to web|android|python             generate another port of a library from its template
 *   axf remove-library <slug>                                   delete a template-generated library from every port
 *   axf libraries               list installable libraries (framework/android/<module>/library.json) and their parameters
 *   axf install <library> [appDir] [--param key=value …] [--yes]
 *                               add a library to an app: interactive wizard asks for the required parameters,
 *                               then writes manifest + gradle + App.kt + a generated <Name>Setup.kt
 *   axf host <list|status|restart|start|stop|run|action|mode|rollback|logs|settings> …   the console's host services
 *   axf create-app <dir> [--name "My App"] [--id x] [--boilerplate b] [--libraries a,b] [--developer]
 *   axf create-plugin <dir> [--name "My Plugin"] [--app <app id>] [--settings-style <style>] [--icon <name>]
 *                                   a new AmberX plugin (amberx-plugin@1; no --app = its own app on the desktop):
 *                                   no frame of its own, the default title bar, the Agent X settings style
 *   axf settings-styles             the seven settings styles a new app or plugin picks from
 *                               a new web app from the app-shell template: landing + loading screen, settings, its own
 *                               app menu and nav, light / dark on the default theme, a voice-command registry; refused
 *                               unless the new app has all of it (react-ts; Android twin deferred)
 *   axf app-shell [dir] [--json]  which parts of the app shell an app has (exit 1 when one is missing)
 *   axf app-rules [dir] [--json]  the framework rules that are on, checked on one app (exit 1 naming each broken rule)
 *   axf rules [list|show <ref>|brief [--scope ui,app]|checks <ref>|run <ref>|validate|check [<file>…] [--early] [--hook]] [--json]   the framework's own rules
 *                               (framework/schemas/framework-rules.json; same as node framework/cli/framework-rules.mjs)
 *                               `check` enforces them on a change: a broken rule that is on fails in plain words, naming the rule
 *   axf ci-scope parts <file>… | parts --range <a>..<b> | flag [get] [--mirror] | flag set <on|off> [--no-mirror] | flag sync   which CI parts a change touches, and the VPS switch runOnMainAfterMerge (same as node framework/cli/ci-scope.mjs)
 *                               (framework/cli/host-services.mjs: the host API socket, else loopback, else the console REST)
 *   axf control <op> <target> …  control@1 (framework/spec/CONTROL.md): tokens, AmberX items/lists, plans, builds
 *   axf token <set> <op> …       axf token layout set navWidth 200 · axf token theme reset accent · axf token slots set color-theme <id>
 *   axf note|todo|task|list|plan|build <op|verb> …   axf todo add "Buy milk" · axf todo done <id> · axf build step <id> s3
 *   axf pass grant [minutes] [--scope theme|style|layout|tokens]   timed veto pass, everything by default (Brett approves once)
 *                               (needs a plugin providing service:control@1, the Token control plugin; axf control help)  <!-- axf-plugin:token-control -->
 *   axf <word> …                 a word a plugin's "cli" map names besides its folder: found by scanning plugin manifests, never by folder name
 *   axf plugins [plugin]        every plugin's commands and reads (or one plugin's help)
 *   axf <plugin> <command> [--field value]…   run a plugin command or read (also axf plugin <plugin> <command>; needs
 *                               a plugin providing service:plugin-commands@1, the Plugin commands plugin)  <!-- axf-plugin:plugin-commands -->
 *   axf <plugin> <word> …        a plugin's own word commands when its plugin.json names a "cli" script that exports cliWords
 *   axf console open <screen> | dialog <id> | settings <tab> | action <id> [args…] | back | home | refresh [--hard] [--all] | where | list [kind] [words] | clients
 *                               load a screen in Brett's open console (needs a plugin providing service:console-commands@1);
 *                               refresh reloads it (--hard clears its caches first) and it comes back on the same screen, tabs and scroll
 *   axf console do|state|targets|search|focus|scroll|plugin enable|disable|voice …  [--json]
 *   axf console chrome get|set|reset|open <type> <id> [key] [value]   one chrome instance's Interface settings
 *   axf console place [get|restore] [--from loaded|saved]            the place kept for a reload: read it, or put it back
 *   axf console find|click|type|toggle|pick|menu|elements "<name>" …  the UI driver (ui-driver@1): anything on screen by what it says
 *                               console-control@1: drive any tab, setting, button, plugin, grid row or build step by address
 *                               (framework/cli/console-control.mjs → the console's /api/console-control routes)
 */
import { join, relative } from 'node:path';
import { importUiLibrary, listPortedKits } from './ui-port.mjs';
import { compileLibrary, listLibraryTemplates, newLibrary, portLibrary, removeLibrary } from './library-templates.mjs';
import { installLibrary, installScript, libraryInfo, listLibraries, wizard } from './libraries.mjs';
import { OPTIONS, describeOptions, pickOptions } from './build-options.mjs';
import { APP_SHELL_NEEDS, FRAMEWORK_DIR, FRAMEWORK_VERSION, appOptions, appRulesReport, appShellReport, createApp, createPlugin, settingsStyles, init, listBoilerplates, listModules, listTemplates, loadAssets, newAsset, newDemoApp, newModule, spec, validateApp, writeSchemas } from './build-engine.mjs';
import { checkProject } from './project.mjs';

const [cmd, ...rest] = process.argv.slice(2);

// control@1 commands go to the plugin that provides the capability (never by folder name). `axf list <dir>` (assets)
// stays as it was: `axf list` routes to control only when its next word is a control op or a list verb.
const CONTROL_WORDS = new Set(['control', 'token', 'tokens', 'note', 'todo', 'task', 'plan', 'build', 'pass']);
const CONTROL_LIST_WORDS = new Set(['list', 'get', 'set', 'reset', 'add', 'remove', 'act', 'move', 'reorder', 'rename']);
if (CONTROL_WORDS.has(cmd) || (cmd === 'list' && CONTROL_LIST_WORDS.has(rest[0]))) {
  const { readdirSync, readFileSync: readText, existsSync: exists } = await import('node:fs');
  const { join: joinPath } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const plugins = joinPath(import.meta.dirname ?? new URL('.', import.meta.url).pathname, '../../apps/console-web/plugins');
  const dir = (exists(plugins) ? readdirSync(plugins) : []).sort().find((d) => {
    try { return JSON.parse(readText(joinPath(plugins, d, 'plugin.json'), 'utf8')).provides?.includes('service:control@1') && exists(joinPath(plugins, d, 'control.mjs')); } catch { return false; }
  });
  if (!dir) { console.error('no plugin provides control@1 (install the Token control plugin)'); process.exit(1); }
  const { main } = await import(pathToFileURL(joinPath(plugins, dir, 'control.mjs')).href);
  process.exit(await main([cmd, ...rest]));
}
// axf console reach: the reach walker + its CI ratchet (check-console-reach.mjs; MCP console_reach, REST /api/console-control/reach).
if (cmd === 'console' && rest[0] === 'reach') {
  const { main } = await import('./check-console-reach.mjs');
  process.exit(await main(rest.slice(1)));
}
// console commands (control@1 console domain) go to the plugin that provides console-commands@1 (never by folder name).
if (cmd === 'console' && ['do', 'state', 'targets', 'search', 'focus', 'scroll', 'plugin', 'voice', 'plugin-settings', 'toolbar', 'chrome', 'place', 'find', 'click', 'type', 'toggle', 'pick', 'menu', 'elements', 'resolve'].includes(rest[0] ?? '')) {
  const { main } = await import('./console-control.mjs');
  process.exit(await main(rest));
}
if (cmd === 'console') {
  const { readdirSync, readFileSync: readText, existsSync: exists } = await import('node:fs');
  const { join: joinPath } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const plugins = joinPath(import.meta.dirname ?? new URL('.', import.meta.url).pathname, '../../apps/console-web/plugins');
  const dir = (exists(plugins) ? readdirSync(plugins) : []).sort().find((d) => {
    try { return JSON.parse(readText(joinPath(plugins, d, 'plugin.json'), 'utf8')).provides?.includes('service:console-commands@1') && exists(joinPath(plugins, d, 'console.mjs')); } catch { return false; }
  });
  if (!dir) { console.error('no plugin provides console-commands@1 (install the Console commands plugin)'); process.exit(1); }
  const { main } = await import(pathToFileURL(joinPath(plugins, dir, 'console.mjs')).href);
  process.exit(await main(rest));
}
// `axf voice …` goes to the plugin that provides the voice listener (service:axf.wake-listener@1 with a cli.mjs), never
// by folder name: Claude mode on / off / status / test and the command history.
if (cmd === 'voice') {
  const { readdirSync, readFileSync: readText, existsSync: exists } = await import('node:fs');
  const { join: joinPath } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const plugins = joinPath(import.meta.dirname ?? new URL('.', import.meta.url).pathname, '../../apps/console-web/plugins');
  const dir = (exists(plugins) ? readdirSync(plugins) : []).sort().find((d) => {
    try { return JSON.parse(readText(joinPath(plugins, d, 'plugin.json'), 'utf8')).provides?.includes('service:axf.wake-listener@1') && exists(joinPath(plugins, d, 'cli.mjs')); } catch { return false; }
  });
  if (!dir) { console.error('no plugin provides the voice listener (service:axf.wake-listener@1)'); process.exit(1); }
  const { main } = await import(pathToFileURL(joinPath(plugins, dir, 'cli.mjs')).href);
  process.exit(await main(rest));
}
// plugin commands (control@1 plugins domain): `axf plugins [plugin]`, `axf plugin <plugin> <command> …`, and
// `axf <plugin> <command> …` for any console plugin whose folder isn't an axf command; they go to the plugin that
// provides plugin-commands@1 (never by folder name).
const AXF_COMMANDS = new Set(['init', 'create-app', 'create-plugin', 'settings-styles', 'app-shell', 'app-rules', 'claude-project', 'project', 'options', 'validate', 'list', 'new-asset', 'dev', 'focus', 'import-ui', 'ported-kits', 'library-templates', 'new-library', 'compile-library', 'port-library', 'remove-library', 'libraries', 'install', 'boilerplates', 'serve', 'templates', 'new-module', 'new-demo', 'modules', 'repo', 'shot', 'schemas']);
{
  const { readdirSync, readFileSync: readText, existsSync: exists } = await import('node:fs');
  const { join: joinPath } = await import('node:path');
  const plugins = joinPath(import.meta.dirname ?? new URL('.', import.meta.url).pathname, '../../apps/console-web/plugins');
  const isPlugin = cmd && !AXF_COMMANDS.has(cmd) && /^[a-z0-9][a-z0-9-]+$/.test(cmd) && exists(joinPath(plugins, cmd, 'plugin.json'));
  // a word no command or plugin folder has: the plugin whose "cli" map names it runs it 
  if (cmd && !AXF_COMMANDS.has(cmd) && !isPlugin && /^[a-z0-9][a-z0-9-]+$/.test(cmd) && exists(plugins)) {
    const { pathToFileURL } = await import('node:url');
    for (const d of readdirSync(plugins).sort()) {
      let own = '';
      try { const m = JSON.parse(readText(joinPath(plugins, d, 'plugin.json'), 'utf8')); own = d !== cmd && m.cli && typeof m.cli === 'object' ? m.cli[cmd] || '' : ''; } catch { continue; }
      const file = own && /^[\w./-]+\.mjs$/.test(own) && !own.includes('..') ? joinPath(plugins, d, own) : '';
      if (!file || !exists(file)) continue;
      const words = await import(pathToFileURL(file).href);
      if (!rest[0] || rest[0] === 'help' || rest[0] === '--help') { console.log(`axf ${cmd} ${(words.cliWords ?? []).join('|')} …`); process.exit(0); }
      if (words.cliWords?.includes(rest[0])) process.exit((await words.main(rest)) ?? process.exitCode ?? 0);
      console.error(`axf ${cmd}: ${rest[0]} is not one of ${(words.cliWords ?? []).join(', ')}`); process.exit(2);
    }
  }
  if (cmd === 'plugins' || cmd === 'plugin' || isPlugin) {
    const { pathToFileURL } = await import('node:url');
    const dir = (exists(plugins) ? readdirSync(plugins) : []).sort().find((d) => {
      try { return JSON.parse(readText(joinPath(plugins, d, 'plugin.json'), 'utf8')).provides?.includes('service:plugin-commands@1') && exists(joinPath(plugins, d, 'commands.mjs')); } catch { return false; }
    });
    // a plugin may name its own command-line script for word commands (plugin.json "cli": { "<folder>": "<file>.mjs" },
    // e.g. `axf <plugin> rules list`); its generated commands (`axf <plugin> <command-id> --field …`) stay with plugin-commands
    if (isPlugin && rest[0] && !rest[0].startsWith('--')) {
      let own = '';
      try { own = JSON.parse(readText(joinPath(plugins, cmd, 'plugin.json'), 'utf8')).cli?.[cmd] || ''; } catch { /* no manifest */ }
      const file = own && /^[\w./-]+\.mjs$/.test(own) && !own.includes('..') ? joinPath(plugins, cmd, own) : '';
      const words = file ? (await import(pathToFileURL(file).href)) : null;
      if (words?.cliWords?.includes(rest[0])) process.exit(await words.main(rest));
    }
    if (!dir) { console.error('no plugin provides plugin-commands@1 (install the Plugin commands plugin)'); process.exit(1); }
    const { main } = await import(pathToFileURL(joinPath(plugins, dir, 'commands.mjs')).href);
    process.exit(await main([cmd, ...rest]));
  }
}
const flags = {};
const args = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) {
    const key = rest[i].slice(2);
    const val = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
    flags[key] = key in flags ? [].concat(flags[key], val) : val;
  } else args.push(rest[i]);
}
// A boolean build option swallows the next word only when it is on/off; otherwise that word is a positional arg.
const ONOFF = /^(on|off|true|false|1|0|yes|no|enabled?|disabled?)$/i;
for (const [name, spec] of Object.entries(OPTIONS)) {
  if (spec.type !== 'boolean') continue;
  for (const key of [name, `no-${name}`]) {
    const v = flags[key];
    if (typeof v !== 'string' || (key === name && ONOFF.test(v))) continue;
    if (args.length) { console.error(`\x1b[31m✗ --${key} takes ${key === name ? 'on|off' : 'no value'} (got "${v}")\x1b[0m`); process.exit(1); }
    args.push(v); flags[key] = true; // `axf options --wrap-groups apps/x`: the word was the app dir
  }
}

const c = { dim: (s) => `\x1b[2m${s}\x1b[0m`, ok: (s) => `\x1b[32m${s}\x1b[0m`, bad: (s) => `\x1b[31m${s}\x1b[0m`, warn: (s) => `\x1b[33m${s}\x1b[0m`, b: (s) => `\x1b[1m${s}\x1b[0m` };

function printReport(r) {
  for (const e of r.errors) console.log(c.bad(`  ✗ ${e}`));
  for (const w of r.warnings ?? []) console.log(c.warn(`  ! ${w}`));
  console.log(r.ok ? c.ok(`  ✓ valid — ${r.assets} assets`) : c.bad(`  ✗ ${r.errors.length} error(s)`));
}

try {
  switch (cmd) {
    case 'init': {
      if (!args[0]) throw new Error('Usage: axf init <dir> [--name "My App"]');
      console.log(c.b(`AmberX AXF ${FRAMEWORK_VERSION} — initializing ${args[0]}`));
      const res = init({
        dir: args[0],
        name: flags.name ?? 'AXF App',
        id: flags.id,
        template: flags.template ?? 'react-ts',
        targets: flags.targets ? String(flags.targets).split(',') : undefined,
        applicationId: flags['application-id'],
        modules: flags.modules ? String(flags.modules).split(',') : [],
        boilerplate: flags.boilerplate,
        // --developer [https://hub]: a developer app (settings + look from axHub's data server; waits for the hub)
        developer: flags.developer,
        // --libraries browser,other  (pre-build configuration; each library's defaults, or --param key=value for all)
        options: pickOptions(flags),
        project: {
          ...(flags.repo ? { owner: String(flags.repo).split('/')[0], repoName: String(flags.repo).split('/')[1] } : {}),
          ...(flags['repo-exists'] ? { repoExists: true } : {}),
          ...(flags.visibility ? { visibility: String(flags.visibility) } : {}),
          ...(flags.description ? { description: String(flags.description) } : {}),
          ...(flags.kind ? { kind: String(flags.kind) } : {}),
        },
        libraries: flags.libraries ? String(flags.libraries).split(',').map((l) => ({ library: l.trim(), params: Object.fromEntries([].concat(flags.param ?? []).map((kv) => { const [k, ...v] = String(kv).split('='); return [k, v.join('=')]; })) })) : [],
        log: (m) => console.log(c.dim(m)),
      });
      console.log(c.ok(`\n✓ ${res.manifest.app.name} (${res.manifest.app.id}) created`));
      console.log(`  project.manifest.json → hub folder /projects/${res.manifest.app.id}`);
      console.log(`  ${res.assets} assets · ${res.bakedFiles} baked framework files`);
      if (res.libraries?.length) console.log(`  libraries: ${res.libraries.map((l) => l.library).join(', ')}`);
      printReport(res.report);
      console.log(`\n  cd ${relative(process.cwd(), res.dir) || '.'} && ${res.next || 'npm install && npm run dev'}\n`);
      break;
    }
    case 'create-app': {
      if (!args[0]) throw new Error('Usage: axf create-app <dir> [--name "My App"] [--id x] [--boilerplate b] [--libraries a,b]');
      console.log(c.b(`AmberX AXF ${FRAMEWORK_VERSION} — creating app ${args[0]} from the app-shell template`));
      const res = createApp({
        dir: args[0],
        name: flags.name ?? 'AXF App',
        id: flags.id,
        boilerplate: flags.boilerplate,
        developer: flags.developer,
        options: pickOptions(flags),
        project: {
          ...(flags.repo ? { owner: String(flags.repo).split('/')[0], repoName: String(flags.repo).split('/')[1] } : {}),
          ...(flags.description ? { description: String(flags.description) } : {}),
        },
        libraries: flags.libraries ? String(flags.libraries).split(',').map((l) => ({ library: l.trim(), params: {} })) : [],
        log: (m) => console.log(c.dim(m)),
      });
      console.log(c.ok(`\n✓ ${res.manifest.app.name} (${res.manifest.app.id}) created with the app shell: ${res.shell.needs.join(', ')}`));
      printReport(res.report);
      console.log(`\n  cd ${relative(process.cwd(), res.dir) || '.'} && ${res.next || 'npm install && npm run dev'}\n`);
      break;
    }
    case 'create-plugin': {
      const styles = settingsStyles();
      const pick = `Settings styles: ${styles.map((x) => x.id).join(', ')} (the default is ${styles[0].id})`;
      if (!args[0]) throw new Error(`Usage: axf create-plugin <dir> [--name "My Plugin"] [--app <app id>] [--audience owner|everyone] [--settings-style <style>] [--icon <name>] [--description "…"]\n${pick}`);
      console.log(c.b(`AmberX AXF ${FRAMEWORK_VERSION} — creating plugin ${args[0]} from the plugin template`));
      const res = createPlugin({
        dir: args[0],
        name: flags.name === undefined ? undefined : String(flags.name),
        app: flags.app === undefined ? undefined : String(flags.app),
        audience: flags.audience === undefined ? undefined : String(flags.audience),
        settingsStyle: flags['settings-style'] === undefined ? undefined : String(flags['settings-style']),
        icon: flags.icon === undefined ? undefined : String(flags.icon),
        description: flags.description === undefined ? undefined : String(flags.description),
        model: flags.model === undefined ? undefined : String(flags.model),
        log: (m) => console.log(c.dim(m)),
      });
      console.log(c.ok(`\n✓ ${res.manifest.label} (${res.id}) created: ${res.shape.needs.join(', ')}`));
      console.log(c.dim(`  ${pick}`));
      console.log(`\n  ${res.next}\n`);
      break;
    }
    case 'settings-styles': {
      const styles = settingsStyles();
      if (flags.json) console.log(JSON.stringify({ default: styles[0].id, styles }, null, 2));
      else for (const x of styles) console.log(`${c.b(x.id.padEnd(14))} ${x.label}${x === styles[0] ? c.dim('  (the default)') : ''}`);
      break;
    }
    case 'app-shell': {
      const r = appShellReport(args[0] ?? '.');
      if (flags.json) console.log(JSON.stringify(r, null, 2));
      else if (!r.applies) console.log(c.dim(`app shell does not apply: ${r.why}`));
      else {
        const miss = new Set(r.missing.map((x) => x.need));
        for (const n of APP_SHELL_NEEDS) console.log(`${miss.has(n) ? c.bad('✗') : c.ok('✓')} ${n}`);
        for (const x of r.missing) console.log(c.bad(`  ${x.need}: ${x.message}`));
      }
      process.exitCode = r.applies && r.missing.length ? 1 : 0;
      break;
    }
    case 'app-rules': {
      const r = appRulesReport(args[0] ?? '.');
      if (flags.json) console.log(JSON.stringify(r, null, 2));
      else if (!r.applies) console.log(c.dim(`framework rules on an app do not apply: ${r.why}`));
      else {
        for (const x of r.rules) console.log(`${x.ok ? c.ok('✓') : c.bad('✗')} ${x.n}. ${x.title}`);
        for (const x of r.broken) console.error(c.bad(x.message));
      }
      process.exitCode = r.applies && !r.ok ? 1 : 0;
      break;
    }
    case 'claude-project': {
      const { run } = await import('./claude-project.mjs');
      await run(process.argv.slice(3));
      break;
    }
    case 'host': {
      // Host services (host-service@1): delegates to framework/cli/host-services.mjs (list, status, restart, mode, rollback, logs…).
      const { spawnSync } = await import('node:child_process');
      const r = spawnSync(process.execPath, [join(FRAMEWORK_DIR, 'cli/host-services.mjs'), ...process.argv.slice(3)], { stdio: 'inherit' });
      process.exitCode = r.status ?? 1;
      break;
    }
    case 'ci-scope': {
      // CI scope (ci-scope@1): delegates to framework/cli/ci-scope.mjs (parts of a change, the runOnMainAfterMerge switch).
      const { spawnSync } = await import('node:child_process');
      const r = spawnSync(process.execPath, [join(FRAMEWORK_DIR, 'cli/ci-scope.mjs'), ...process.argv.slice(3)], { stdio: 'inherit' });
      process.exitCode = r.status ?? 1;
      break;
    }
    case 'rules': {
      // Framework rules (framework-rules@1): delegates to framework/cli/framework-rules.mjs.
      const { spawnSync } = await import('node:child_process');
      const r = spawnSync(process.execPath, [join(FRAMEWORK_DIR, 'cli/framework-rules.mjs'), ...process.argv.slice(3)], { stdio: 'inherit' });
      process.exitCode = r.status ?? 1;
      break;
    }
    case 'project': {
      // Delegates to framework/cli/project.mjs (validate, init, list, rules, schema).
      const { spawnSync } = await import('node:child_process');
      const r = spawnSync(process.execPath, [join(FRAMEWORK_DIR, 'cli/project.mjs'), ...process.argv.slice(3)], { stdio: 'inherit' });
      process.exitCode = r.status ?? 1;
      break;
    }
    case 'options': {
      const given = pickOptions(flags);
      const r = appOptions({ dir: args[0] ?? '.', framework: !!flags.framework, options: given, log: (m) => console.log(c.dim(m)) });
      if (Object.keys(given).length) console.log(c.ok(`✓ ${r.changed.length} file(s) updated`));
      for (const o of describeOptions()) {
        const v = r.options[o.flag.slice(2)];
        console.log(`${c.b(o.flag.padEnd(16))} ${v === true ? c.ok('on ') : v === false ? c.dim('off') : c.warn(String(v))}  ${o.label} ${c.dim(`(${o.token}, default ${o.default ? 'on' : 'off'})`)}`);
      }
      break;
    }
    case 'validate': {
      if (flags.framework) {
        const list = [...loadAssets(`${FRAMEWORK_DIR}/assets`), ...loadAssets(`${FRAMEWORK_DIR}/android/assets`)];
        const errors = list.filter((a) => !a.result.ok).map((a) => `${relative(FRAMEWORK_DIR, a.file)}: ${a.result.errors.join('; ')}`);
        // The framework is a project too (the repo root's project.manifest.json).
        const project = checkProject(join(FRAMEWORK_DIR, '..'));
        errors.push(...project.validation.errors.map((e) => `project.manifest.json: ${e.message} [${e.rule}]`));
        const warnings = project.validation.warnings.map((w) => `project.manifest.json: ${w.message} [${w.rule}]`);
        printReport({ ok: !errors.length, errors, warnings, assets: list.length });
        process.exitCode = errors.length ? 1 : 0;
      } else {
        const r = validateApp(args[0] ?? '.');
        printReport(r);
        process.exitCode = r.ok ? 0 : 1;
      }
      break;
    }
    case 'list': {
      const list = loadAssets(`${args[0] ?? '.'}/src/assets`).filter((a) => a.result.ok);
      for (const type of Object.keys(spec.types)) {
        const items = list.filter((a) => a.raw.type === type);
        console.log(`${c.b(spec.types[type].label.padEnd(22))} ${items.map((a) => a.raw.id).join(', ') || c.dim('(none)')}`);
      }
      break;
    }
    case 'new-asset': {
      const [type, id] = args;
      if (!type || !id) throw new Error('Usage: axf new-asset <type> <id> [--from <id>]');
      const f = newAsset({ dir: flags.dir ?? '.', type, id, from: flags.from, name: flags.name });
      console.log(c.ok(`✓ created ${relative(process.cwd(), f)}`));
      break;
    }
    case 'dev': {
      const { startDevServer } = await import('./dev-server.mjs');
      startDevServer({ dir: args[0] ?? '.', port: Number(flags.port ?? 7070), host: flags.host ?? '0.0.0.0', framework: !!flags.framework });
      await new Promise(() => {});
      break;
    }
    case 'focus': {
      // Watch live: the session says which screen and element it is working on (.axf-focus.json in the checkout).
      const { writeFocus, TARGETS } = await import('./watch-live.mjs');
      const [app, route = '', selector = ''] = args;
      const { execSync } = await import('node:child_process');
      let top = '.';
      try { top = execSync('git rev-parse --show-toplevel', { encoding: 'utf8' }).trim(); } catch { /* not a checkout */ }
      const { focus, known } = writeFocus(flags.worktree ?? top, { app, route, selector, note: typeof flags.note === 'string' ? flags.note : '' });
      console.log(c.ok(`✓ focus → ${focus.app} ${focus.route || '/'} ${focus.selector || '(whole screen)'}`) + (known ? '' : c.warn(`  "${app}" is not a preview target (${TARGETS.map((t) => t.app).join(', ')})`)));
      break;
    }
    case 'import-ui': {
      if (!flags.name || !flags.source) throw new Error('Usage: axf import-ui --name "Name" --source git|local|maven|npm (--url … | --path … | --coordinate …) [--kit id] [--covers A,B] [--apply appDir]');
      const r = importUiLibrary({ name: flags.name, kitId: flags.kit, version: flags.version, source: { kind: flags.source, url: flags.url, path: flags.path, coordinate: flags.coordinate, ref: flags.ref }, covers: flags.covers ? String(flags.covers).split(',') : undefined, dir: flags.apply, overwrite: !!flags.overwrite, log: (m) => console.log(c.dim(m)) });
      console.log(c.ok(`✓ ${flags.name} → framework/android/${r.module} (ui-kit asset "${r.kitId}")${flags.apply ? ` · applied to ${flags.apply}` : ''}`));
      const ref = r.report.steps.find((s) => s.step === 'refactor');
      if (ref) console.log(c.dim(`  refactored ${ref.filesChanged} file(s): ${Object.entries(ref.totals).map(([k, v]) => `${k} ×${v}`).join(', ') || 'no token-mappable code'}${ref.unmapped.length ? `\n  unmapped roles: ${ref.unmapped.join(', ')}` : ''}`));
      break;
    }
    case 'ported-kits': {
      for (const k of listPortedKits()) console.log(`${c.b(k.module.padEnd(22))} ${k.name} ${c.dim(`← ${k.port?.source?.kind} ${k.port?.source?.url ?? k.port?.source?.coordinate ?? k.port?.source?.path ?? ''}`)}`);
      break;
    }
    case 'library-templates': {
      for (const t of listLibraryTemplates()) console.log(`${c.b(t.id.padEnd(20))} ${c.dim(t.category.padEnd(14))} ${t.name} — ${t.description}`);
      break;
    }
    case 'new-library': {
      if (!args[0]) throw new Error('Usage: axf new-library <name> --template <id> [--ports android,web,python]');
      const params = Object.fromEntries([].concat(flags.param ?? []).map((kv) => { const [k, ...v] = String(kv).split('='); return [k, v.join('=')]; }));
      const r = newLibrary({ name: args[0], label: flags.label, description: flags.description, template: flags.template ?? 'feature-screens', ports: flags.ports ? String(flags.ports).split(',') : ['android', 'web'], features: flags.features ? String(flags.features).split(',') : [], params, log: (m) => console.log(c.dim(m)) });
      console.log(c.ok(`✓ ${r.library.name} (${r.slug}): ${Object.keys(r.ports).join(', ')}`));
      break;
    }
    case 'compile-library': {
      if (!args[0]) throw new Error('Usage: axf compile-library <slug> [--ports android,web,python]');
      const r = compileLibrary({ slug: args[0], ports: flags.ports ? String(flags.ports).split(',') : undefined, log: (m) => console.log(c.dim(m)) });
      let failed = false;
      for (const [p, x] of Object.entries(r.results)) { console.log(`${p.padEnd(8)} ${x.status === 'passed' ? c.ok('passed') : x.status === 'failed' ? (failed = true, c.bad('failed')) : c.warn(x.status)}  ${c.dim(x.output.split('\n')[0] ?? '')}`); if (x.status === 'failed') console.log(x.output); }
      if (failed) process.exitCode = 1;
      break;
    }
    case 'port-library': {
      if (!args[0] || !flags.to) throw new Error('Usage: axf port-library <slug> --to web|android|python');
      const r = portLibrary({ slug: args[0], to: flags.to, log: (m) => console.log(c.dim(m)) });
      console.log(c.ok(`✓ ${r.library.name}: ${Object.keys(r.ports).join(', ')}`));
      break;
    }
    case 'remove-library': {
      if (!args[0]) throw new Error('Usage: axf remove-library <slug>');
      removeLibrary({ slug: args[0], log: (m) => console.log(c.dim(m)) }); console.log(c.ok(`✓ removed ${args[0]}`));
      break;
    }
    case 'libraries': {
      for (const l of listLibraries()) {
        console.log(`${c.b(l.module.replace(/^lib-/, '').padEnd(14))} ${c.dim(l.id.padEnd(28))} ${l.name}`);
        for (const p of l.params ?? []) console.log(c.dim(`    ${p.key.padEnd(18)} ${p.type.padEnd(7)} ${p.required ? 'required ' : ''}${p.default !== undefined ? `default ${JSON.stringify(p.default)}` : ''}`));
      }
      break;
    }
    case 'install': {
      if (!args[0]) throw new Error('Usage: axf install <library> [appDir] [--param key=value …] [--parts a,b] [--part a.key=value …] [--yes]');
      const lib = libraryInfo(args[0]);
      const preset = {};
      for (const kv of [].concat(flags.param ?? [])) { const [k, ...v] = String(kv).split('='); preset[k] = v.join('='); }
      // library@1 parts: --parts lists the parts to include (default: the library's defaults), --part sets one part's parameter
      if (flags.parts !== undefined || flags.part !== undefined) {
        const chosen = flags.parts !== undefined && flags.parts !== true ? String(flags.parts).split(',').map((x) => x.trim()).filter(Boolean) : (lib.parts ?? []).filter((x) => x.default !== false).map((x) => x.id);
        preset.parts = Object.fromEntries(chosen.map((id) => [id, {}]));
        for (const kv of [].concat(flags.part ?? [])) { const [k, ...v] = String(kv).split('='); const [pid, key] = k.split('.'); (preset.parts[pid] ??= {})[key] = v.join('='); }
      }
      const answers = flags.yes || !process.stdin.isTTY ? preset : await wizard(lib, preset);
      const r = installLibrary({ dir: args[1] ?? '.', library: lib.id, params: answers, log: (m) => console.log(c.dim(m)) });
      console.log(c.ok(`✓ installed ${lib.name} into ${relative(process.cwd(), r.dir) || '.'} (${r.changed.length} files)`));
      console.log(c.dim(installScript(lib, r.config)));
      break;
    }
    case 'boilerplates': {
      for (const b of listBoilerplates()) console.log(`${c.b(b.id.padEnd(14))} ${c.dim(b.category.padEnd(13))} ${b.name} — ${b.description}`);
      break;
    }
    case 'serve': {
      const { startBuildServer } = await import('./serve.mjs');
      startBuildServer({ port: Number(flags.port ?? 7080), token: flags.token, apps: flags.apps });
      await new Promise(() => {});
      break;
    }
    case 'templates': {
      for (const t of listTemplates()) console.log(`${c.b(t.id.padEnd(18))} ${t.label ?? ''} ${c.dim(`[${(t.targets ?? []).join(', ')}]`)}`);
      break;
    }
    case 'new-module': {
      if (!args[0]) throw new Error('Usage: axf new-module <name> [--label "Name"] [--capabilities a,b]');
      const r = newModule({ name: args[0], label: flags.label, capabilities: flags.capabilities ? String(flags.capabilities).split(',') : [], dependsOn: flags['depends-on'] ? String(flags['depends-on']).split(',') : [], compose: !flags['no-compose'], log: (m) => console.log(c.dim(m)) });
      console.log(c.ok(`✓ created ${relative(process.cwd(), r.dir)} (${r.moduleId})`));
      break;
    }
    case 'new-demo': {
      if (!args[0]) throw new Error('Usage: axf new-demo <library> [--name "Name"] [--dir apps/demo-x]');
      const res = newDemoApp({ library: args[0], name: flags.name, dir: flags.dir, log: (m) => console.log(c.dim(m)) });
      console.log(c.ok(`✓ ${res.manifest.app.name} created at ${relative(process.cwd(), res.dir)}`));
      printReport(res.report);
      break;
    }
    case 'modules': {
      for (const m of listModules()) console.log(`${c.b(m.name.padEnd(24))} ${c.dim(m.kind.padEnd(10))} ${m.description}`);
      break;
    }
    case 'repo': {
      // github-app@1: new repos with the GitHub App's user token (installation tokens can't create repos on a personal account)
      const [sub, name] = args;
      if (sub !== 'create' || !name) throw new Error('Usage: axf repo create <name> [--private (default) | --public] [--description "…"]');
      const { appDir, createRepo } = await import('./github-app.mjs');
      const r = await createRepo(appDir(), { name, private: !flags.public, description: typeof flags.description === 'string' ? flags.description : '' });
      console.log(c.ok(`✓ ${r.created ? 'created' : 'already there'}: ${r.fullName} (${r.private ? 'private' : 'public'}) ${r.htmlUrl}`));
      break;
    }
    case 'data': {
      // axf-data (data-store@1): status, backup, verify, mode, drift, migrate, get, list: framework/cli/data.mjs
      const { main: data } = await import('./data.mjs');
      process.exitCode = await data(process.argv.slice(3));
      break;
    }
    case 'shot': {
      // UI Review → Screenshots (not the approve / reject queue): framework/cli/shot.mjs, raw arguments passed through
      const { main: shot } = await import('./shot.mjs');
      await shot(process.argv.slice(3));
      break;
    }
    case 'schemas': {
      const files = writeSchemas();
      console.log(c.ok(`✓ wrote ${files.length} JSON Schemas`));
      break;
    }
    default:
      console.log(`AmberX AXF ${FRAMEWORK_VERSION}\n\nCommands: init, validate, list, new-asset, schemas, plugins, <plugin> <command>`);
  }
} catch (e) {
  console.error(c.bad(`✗ ${e.message}`));
  process.exitCode = 1;
}
