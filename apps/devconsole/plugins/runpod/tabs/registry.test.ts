/**
 * The tab plugins of the RunPod app are found and listed for Add tab (`registry.ts`), and a new one is made by the
 * create command from the template (`create-tab-plugin.mjs`, `template/`). Made-up answers only: the plugins are
 * made in a throwaway folder, the RunPod app is a stand-in on the made-up pods, and nothing reaches RunPod.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/tabs/registry.test.ts
 *
 * Fails when:
 *   - a plugin made with the create command breaks the shell's plugin contract, is not a tab plugin, or its pages are
 *     not pages every piece of which can be picked in edit mode
 *   - a made plugin the host loads is not found and listed under Add tab, or finding it took a change to the app
 *   - a plugin that is not a tab plugin is listed or complained about, a bad manifest is listed or refused without a
 *     plain reason, or a plugin that left is still listed
 *   - a made plugin, through the real shell, can see another plugin's pod, starts a pod without a yes, or breaks when
 *     the RunPod app is not there
 *   - its actions do not work by voice
 *   - the create command takes a name that cannot be an id, a taken name, or writes over a folder that is there
 */
import { createAmberxShell } from '../../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../../../../../framework/core/amberx-plugin-loader';
import { checkPlugin } from '../../../../../framework/core/amberx-plugin-contract';
import { ICON_NAMES } from '../../../../../framework/core/icon-names';
import { editPageProblems } from '../../../../../framework/core/edit-pages';
import { readPluginFolders } from '../../../server/files';
import { pluginSource } from '../../../server/plugins';
import { APP_COMMANDS, APP_ID, TAB_COMMANDS, createBrokerDoor, createMadeUpPods, tabPluginProblems } from './contract';
import { APPS_COMMAND, createTabRegistry } from './registry';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;

let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
};
const j = (v: unknown) => JSON.stringify(v);

async function main() {
  const fs: any = await import('node:fs');
  const os: any = await import('node:os');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const { createTabPlugin, TEMPLATE_FILES, PLUGINS_DIR } = await import(/* @vite-ignore */ `./create-tab-plugin.${'mjs'}`);
  const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../../framework/core/data-store.${'mjs'}`);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runpod-tabs-'));
  try {
    /* -------------------------------------------------------------- the create command */

    check('a new tab plugin goes next to the RunPod app\'s own folder unless told otherwise', PLUGINS_DIR === path.resolve(here, '..', '..'), PLUGINS_DIR);
    const made = createTabPlugin({ name: 'echo-one', label: 'Brett\'s "Echo" `one` $5', description: 'Says back what it is told, on a pod of its own.', into: root });
    check('the create command makes the folder with the template\'s three files', made.id === 'echo-one' && j(fs.readdirSync(made.dir).sort()) === j([...TEMPLATE_FILES].sort()) && j([...TEMPLATE_FILES].sort()) === j(['README.md', 'index.ts', 'plugin.json']), j(fs.readdirSync(made.dir)));
    check('nothing of the template\'s blanks is left in what it made', TEMPLATE_FILES.every((f: string) => !/\{\{[A-Z_]+\}\}/.test(fs.readFileSync(path.join(made.dir, f), 'utf8'))));
    createTabPlugin({ name: 'echo-two', into: root });
    const refusals: Array<[string, Record<string, unknown>, RegExp]> = [
      ['no name', { into: root }, /Give the new tab plugin a name/],
      ['a name that cannot be an id', { name: 'AI Girlfriend', into: root }, /lower case letters, digits and dashes/],
      ['the app\'s own name', { name: 'runpod', into: root }, /is taken/],
      ['the shell\'s own name', { name: 'amberx', into: root }, /is taken/],
      ['a folder that is already there', { name: 'echo-one', into: root }, /already a "echo-one" folder/],
      ['an icon that is not a name', { name: 'echo-x', icon: 'Big Icon', into: root }, /not an icon name/],
      ['a plugins folder that is not there', { name: 'echo-x', into: path.join(root, 'nowhere') }, /no plugins folder/],
    ];
    const before = fs.readFileSync(path.join(made.dir, 'index.ts'), 'utf8');
    for (const [name, args, why] of refusals) {
      let said = '';
      try { createTabPlugin(args); } catch (e) { said = e instanceof Error ? e.message : String(e); }
      check(`the create command refuses ${name}, and says why`, why.test(said), said || 'it made one');
    }
    check('a refusal wrote over nothing and left nothing behind', fs.readFileSync(path.join(made.dir, 'index.ts'), 'utf8') === before && j(fs.readdirSync(root).sort()) === j(['echo-one', 'echo-two']), j(fs.readdirSync(root)));

    /* -------------------------------------------------------------- what it made keeps the shell's plugin contract */

    for (const f of readPluginFolders(root)) {
      const kept = checkPlugin(f, { lists: { icons: ICON_NAMES } });
      check(`${f.folder} keeps every rule of the shell's plugin contract`, kept.ok, kept.findings.map((x) => `[${x.rule}] ${x.message}`).join('\n     '));
      check(`${f.folder} is a tab plugin: its plugin.json names the four tab commands`, tabPluginProblems(f.manifest).length === 0, tabPluginProblems(f.manifest).join('\n     '));
      const m = f.manifest as any;
      check(`${f.folder} names no app and no other plugin: the host loads it from its folder alone`, m.app === undefined && m.audience === 'owner' && !/\bfrom\s+['"]/.test(f.files['index.ts'] ?? ''));
      check(`${f.folder}: every setting has a plain name, a type and a default`, m.settings.length > 0 && m.settings.every((s: any) => s.key && s.label && s.type && s.default !== undefined));
      check(`${f.folder}: every command has words to say`, m.commands.every((c: any) => c.label && c.phrases?.length));
    }
    check('the name keeps its quotes, in the manifest and in the code', (readPluginFolders(root)[0]!.manifest as any).label === 'Brett\'s "Echo" `one` $5');

    /* -------------------------------------------------------------- a stand-in RunPod app on the made-up pods */

    const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
    const store = (owner: string): PluginStore => ownerStore(data, owner);
    const shell = createAmberxShell({ store });
    const loader = createPluginLoader({ shell, store, source: () => pluginSource(readPluginFolders(root), { root })() });
    const registry = createTabRegistry({ run: (c, a) => shell.run(c, a) });
    let clock = Date.UTC(2027, 0, 2, 12, 0, 0);
    const pods = createMadeUpPods({ now: () => clock });
    const door = createBrokerDoor(pods);
    const appCommandsAsked: string[] = [];
    /** The stand-in app: the commands a tab plugin runs, and nothing that names a plugin. */
    const installApp = () => shell.install({
      id: APP_ID, label: 'RunPod', kind: 'app',
      commands: [
        { id: APP_COMMANDS.addTab, label: 'Add a tab', phrases: ['runpod add tab *'], run: (args) => { appCommandsAsked.push(String(args.plugin)); return { tab: `tab-of-${String(args.plugin)}` }; } },
        ...(['list', 'start', 'stop', 'price', 'time', 'logs', 'used'] as const).map((call) => ({ id: APP_COMMANDS[call], label: `Pod ${call}`, effect: 'host', run: async (args: Record<string, unknown>) => ({ answer: await door.run(call, args) }) })),
      ],
    });

    check('with no tab plugin loaded Add tab lists nothing, and nothing is refused', await (async () => { const r = await registry.find(); return r.tabs.length === 0 && r.refused.length === 0; })());
    const alone = await shell.run('echo-one.open').catch((e: unknown) => ({ ok: false, code: 'failed', message: String(e) }));
    check('a tab plugin that is not loaded answers not available and breaks nothing', !alone.ok && (alone as any).code === 'not_available', j(alone));

    for (const folder of ['echo-one', 'echo-two']) {
      const r = await loader.load(folder);
      check(`the host loads ${folder} from its folder alone`, r.ok, j(r));
    }
    const lone = await shell.run('echo-one.open');
    check('with the RunPod app missing, opening it says so and nothing breaks', lone.ok && lone.opened === false && /RunPod is not installed/.test(String(lone.said)), j(lone));
    check('the stand-in RunPod app installs', installApp().ok);

    /* -------------------------------------------------------------- found, and listed under Add tab */

    const found = await registry.find();
    check('both made plugins are found and listed under Add tab, by name', j(found.tabs.map((t) => t.plugin)) === j(['echo-one', 'echo-two']) && found.refused.length === 0, j(found));
    const first = registry.addTab()[0]!;
    check('an Add tab line has its name, its icon, what it needs in plain words, and the press that adds it', first.label === 'Brett\'s "Echo" `one` $5' && first.icon === 'server' && first.pods === 1 && first.needs === '1 pod: CPU, 2 cores, 4 GB memory, 10 GB disk' && first.command === `${APP_ID}.${APP_COMMANDS.addTab}` && j(first.args) === j({ plugin: 'echo-one' }) && first.description === 'Says back what it is told, on a pod of its own.', j(first));
    check('its manifest is kept checked: the pod, its ports, and how long it may sit idle', await (async () => { const m = registry.manifest('echo-one'); return !!m && m.pods[0]!.idleMinutes === 10 && m.pods[0]!.ports![0]!.port === 8000 && m.screen === TAB_COMMANDS.screen; })());
    check('the app itself and the shell\'s other apps are not tab plugins, and are passed over in silence', !found.tabs.some((t) => t.plugin === APP_ID) && registry.manifest(APP_ID) === null);
    check('the idle time is the plugin\'s setting: changed, the next find has the new one', await (async () => { const s = await shell.run('echo-one.settings.set', { key: 'idleMinutes', value: 25 }); await registry.find(); const ok = s.ok && registry.manifest('echo-one')!.pods[0]!.idleMinutes === 25; await shell.run('echo-one.settings.reset', { key: 'idleMinutes' }); await registry.find(); return ok && registry.manifest('echo-one')!.pods[0]!.idleMinutes === 10; })());

    // a new plugin lands later: its folder, and nothing else
    const appBefore = ['contract.ts', 'registry.ts'].map((f) => fs.readFileSync(path.join(here, f), 'utf8')).join('');
    createTabPlugin({ name: 'later-one', label: 'Later One', icon: 'cloud', into: root });
    check('a plugin that landed later loads', (await loader.load('later-one')).ok);
    const after = await registry.find();
    check('a new plugin shows under Add tab with no change to the app', j(after.tabs.map((t) => t.plugin)) === j(['echo-one', 'later-one', 'echo-two'].sort((x, y) => after.tabs.find((t) => t.plugin === x)!.label.localeCompare(after.tabs.find((t) => t.plugin === y)!.label))) && after.tabs.length === 3 && appBefore === ['contract.ts', 'registry.ts'].map((f) => fs.readFileSync(path.join(here, f), 'utf8')).join(''), j(after.tabs.map((t) => t.plugin)));
    check('the registry names no plugin: not in its code, not in the contract\'s', !/echo-|later-|girlfriend/i.test(appBefore));
    check('there is no limit: twenty more plugins are all listed', await (async () => {
      const many = createTabRegistry({ run: async (c) => (c === APPS_COMMAND ? { ok: true, apps: Array.from({ length: 23 }, (_x, i) => ({ id: `p${i}`, kind: 'app' })) } : { ok: true, manifest: { $axf: 'runpod-tab@1', plugin: c.split('.')[0], label: c.split('.')[0], pods: [], screen: 'tab.screen' } }) });
      return (await many.find()).tabs.length === 23;
    })());

    /* -------------------------------------------------------------- a bad manifest is refused with a plain reason */

    createTabPlugin({ name: 'broken-one', label: 'Broken One', into: root });
    const brokenFile = path.join(root, 'broken-one', 'index.ts');
    const brokenText = String(fs.readFileSync(brokenFile, 'utf8'));
    check('the made plugin has the line the test breaks', brokenText.includes('memoryGb: 4, diskGb: 10'));
    fs.rmSync(brokenFile);
    fs.appendFileSync(brokenFile, brokenText.replace('memoryGb: 4, diskGb: 10', 'memoryGb: \'lots\', diskGb: 10, runpodKey: \'rp_made_up\''));
    check('the plugin with the bad manifest loads like any plugin', (await loader.load('broken-one')).ok);
    const withBad = await registry.find();
    const refusal = withBad.refused.find((r) => r.plugin === 'broken-one');
    check('a bad manifest is refused: it is not under Add tab, and the others still are', !withBad.tabs.some((t) => t.plugin === 'broken-one') && withBad.tabs.length === 3 && registry.manifest('broken-one') === null, j(withBad.tabs.map((t) => t.plugin)));
    check('it is refused with plain reasons that name what is wrong', !!refusal && refusal.reasons.some((r) => /Pod "main" does not say how much memory it needs/.test(r)) && refusal.reasons.some((r) => /"runpodKey" is not something a pod can ask for/.test(r)), j(refusal));
    check('a plugin that says it is another is refused', await (async () => {
      const liar = createTabRegistry({ run: async (c) => (c === APPS_COMMAND ? { ok: true, apps: [{ id: 'liar' }] } : { ok: true, manifest: { ...registry.manifest('echo-one') } }) });
      const r = await liar.find();
      return r.tabs.length === 0 && /"liar" answered: a plugin names itself only/.test(r.refused[0]!.reasons.join(' '));
    })());
    check('a plugin whose tab command fails is refused with what it said, and one with no such command is passed over', await (async () => {
      const mixed = createTabRegistry({ run: async (c) => (c === APPS_COMMAND ? { ok: true, apps: [{ id: 'crashes' }, { id: 'plain' }] } : c.startsWith('crashes.') ? { ok: false, code: 'failed', message: 'It fell over.' } : { ok: false, code: 'not_available', message: 'no such command' }) });
      const r = await mixed.find();
      return r.tabs.length === 0 && r.refused.length === 1 && r.refused[0]!.plugin === 'crashes' && /It fell over/.test(r.refused[0]!.reasons[0]!);
    })());
    check('a plugin of an app says hello and is asked too; the app itself and a bad id are not taken', await (async () => {
      const r = createTabRegistry({ run: async (c) => (c === APPS_COMMAND ? { ok: true, apps: [] } : c === 'inside.tab' ? { ok: true, manifest: { $axf: 'runpod-tab@1', plugin: 'inside', label: 'Inside', pods: [], screen: 'tab.screen' } } : { ok: false, code: 'not_available', message: '' }) });
      return r.hello('inside') && !r.hello(APP_ID) && !r.hello('Not An Id') && (await r.find()).tabs.map((t) => t.plugin).join() === 'inside';
    })());
    await loader.uninstall('broken-one');
    check('a plugin that left is no longer listed or refused', await (async () => { const r = await registry.find(); return r.refused.length === 0 && r.tabs.length === 3; })());

    /* -------------------------------------------------------------- through the real shell: its own pods only */

    const page = shell.engines.get('page') as any;
    const open = async (plugin: string, tab: string) => {
      const o = pods.open(plugin, tab, registry.manifest(plugin)!);
      const told = await shell.run(`${plugin}.${TAB_COMMANDS.open}`, { tab, key: door.keyFor(plugin) });
      return o.ok && told.ok && told.opened === true;
    };
    check('two plugins each open a tab, and each is handed its own key', (await open('echo-one', 't1')) && (await open('echo-two', 't2')) && door.keyFor('echo-one') !== door.keyFor('echo-two'));
    const asked = await shell.run('echo-one.pod.start', { tab: 't1' });
    check('a press of Start asks first: nothing starts without a yes', asked.ok && asked.started === false && asked.waiting === true && /costs \$0\.10 an hour/.test(String(asked.said)) && pods.calls().started.length === 0 && pods.asks().length === 1, j(asked));
    await pods.yes(pods.asks()[0]!.id);
    const askedTwo = await shell.run('echo-two.pod.start', { tab: 't2' });
    check('the second plugin asks for its own', askedTwo.ok && pods.asks().length === 1 && pods.asks()[0]!.tab === 't2');
    await pods.yes(pods.asks()[0]!.id);
    check('both pods are running at once', pods.all().filter((p) => p.state === 'running').length === 2);

    clock += 4 * 60_000;
    const screen = await shell.run('echo-one.tab.screen', { tab: 't1', width: 1280 });
    check('the plugin brings its own screen: the page of its tab is a page', screen.ok && page.pageProblems(screen).length === 0, j(page.pageProblems(screen)));
    check('every piece of the tab\'s page can be picked in edit mode: an id and a name on each', editPageProblems(screen as any).length === 0, editPageProblems(screen as any).join('\n     '));
    const facts = ((screen as any).blocks as any[]).find((b) => b.kind === 'facts').items as Array<{ label: string; value: string }>;
    check('its page shows its own pod: state as a word, price, time, and when it stops', j(facts.map((f) => f.value)) === j(['Running', '$0.10 an hour', '$0.01', '4 minutes', '6 minutes']), j(facts));
    check('every press of the page is one of the plugin\'s own commands', (page.pageActions(screen) as any[]).length > 0 && (page.pageActions(screen) as any[]).every((a) => String(a.command).startsWith('echo-one.') && shell.commands().some((c: any) => c.id === a.command)), j(page.pageActions(screen)));
    const narrow = await shell.run('echo-one.tab.screen', { tab: 't1', width: 390 });
    check('on a phone the page is drawn narrow', narrow.ok && (narrow as any).narrow === true && (screen as any).narrow === false);

    // the second plugin asks about the first one's tab: with its own key it finds nothing, and cannot stop it
    const peek = await shell.run('echo-two.tab.open', { tab: 't1', key: door.keyFor('echo-two') });
    const peeked = await shell.run('echo-two.tab.screen', { tab: 't1' });
    const poke = await shell.run('echo-two.pod.stop', { tab: 't1' });
    check('a plugin cannot see another\'s pod: asked for the other\'s tab, its page has no pod to show', peek.ok && peeked.ok && page.pageProblems(peeked).length === 0 && (peeked as any).blocks[0].kind === 'state' && (peeked as any).blocks[0].state === 'error' && /no such pod/.test((peeked as any).blocks[0].text) && !j(peeked).includes('Running'), j((peeked as any).blocks));
    check('and it cannot stop it', poke.ok && poke.stopped === false && pods.all().find((p) => p.tab === 't1')!.state === 'running' && pods.calls().stopped.length === 0, j(poke));
    check('a tab that was never opened says so, with the way on', await (async () => { const r = await shell.run('echo-one.tab.screen', { tab: 'nope' }); return r.ok && page.pageProblems(r).length === 0 && (r as any).blocks[0].state === 'away' && (r as any).blocks[0].actions[0].command === 'echo-one.open'; })());

    // changing tabs: the page of one tab is asked, then the other's, then the first again. Neither pod stops.
    await shell.run('echo-two.tab.screen', { tab: 't2' });
    await shell.run('echo-one.tab.screen', { tab: 't1' });
    check('changing tabs stops neither pod and resets neither tab', pods.all().filter((p) => p.state === 'running').length === 2 && pods.calls().stopped.length === 0);
    const stopped = await shell.run('echo-one.pod.stop', { tab: 't1' });
    check('a press of Stop stops its own pod and no other', stopped.ok && stopped.stopped === true && pods.all().find((p) => p.tab === 't1')!.state === 'stopped' && pods.all().find((p) => p.tab === 't2')!.state === 'running');
    check('a closed tab forgets its key', await (async () => { const c = await shell.run('echo-one.tab.close', { tab: 't1' }); const r = await shell.run('echo-one.pod.start', { tab: 't1' }); return c.ok && c.closed === true && r.ok && r.started === false && /not open in RunPod/.test(String(r.said)); })());

    /* -------------------------------------------------------------- by voice, and on its own */

    const byVoice = await shell.voice('what does echo two need');
    check('by voice: "what does echo two need" answers what its pod needs', byVoice.ok && (byVoice as any).manifest?.plugin === 'echo-two' && (byVoice as any).manifest.pods.length === 1, j(byVoice));
    const openVoice = await shell.voice('new echo two tab');
    check('by voice: "new echo two tab" asks the app for a new tab of it', openVoice.ok && openVoice.opened === true && openVoice.tab === 'tab-of-echo-two' && appCommandsAsked.join() === 'echo-two', j(openVoice));
    const own = await shell.run('echo-two.screen', { width: 390 });
    check('opened on its own it says where it lives, with the way on, as a page that can be edited', own.ok && page.pageProblems(own).length === 0 && editPageProblems(own as any).length === 0 && (own as any).blocks[0].actions[0].command === 'echo-two.open', j(page.pageProblems(own)));

    /* -------------------------------------------------------------- uninstalled: nothing left */

    const gone = await loader.uninstall('echo-two');
    check('uninstalled, none of its commands is left and it is off Add tab', gone.ok && !shell.commands().some((c: any) => String(c.id).startsWith('echo-two.')) && !(await registry.find()).tabs.some((t) => t.plugin === 'echo-two'), j(gone));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  console.log(`runpod tab registry: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); proc.exit(1); });
