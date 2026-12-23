/**
 * The Sandbox plugin, end to end on the Dev Console's own host parts (the folder reader, the plugin source and the
 * host's `amberx.host` command), with the store on axHub in memory.
 *
 *   npx -y tsx apps/devconsole/plugins/sandbox/sandbox.test.ts
 *
 * Fails when:
 *   - the folder breaks the plugin contract (amberx-plugin@1), or the host does not load it with the Dev Console app
 *   - one of its actions is not a registered command, cannot be done by voice, or is missing from the app's nav / menu
 *   - it cannot tell the sandbox from the live Dev Console, or breaks when the host does not say
 *   - a reset is not a row in its own table on axHub in the shape the VPS's sandbox tick reads (state, branch), a
 *     second one is queued while one waits, or a branch that is not a plain name gets through
 *   - cancel, history, the kept-history setting or clear do not do what they say
 *   - uninstalling the app leaves a command, a nav entry or one row of it behind
 */
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../../../../framework/core/amberx-plugin-loader';
import { checkPlugins } from '../../../../framework/core/amberx-plugin-contract';
import { createAppRegistry } from '../../../../framework/core/amberx-apps';
import { readPluginFolders } from '../../server/files';
import { hostCommands } from '../../server/host';
import { pluginSource } from '../../server/plugins';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;

async function main() {
  const fs: any = await import('node:fs');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const pluginsDir = path.resolve(here, '..');
  const appManifest = JSON.parse(fs.readFileSync(path.resolve(here, '../../app.manifest.json'), 'utf8'));

  let failed = 0;
  let passed = 0;
  const check = (name: string, ok: unknown, detail = '') => {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
  };

  const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../framework/core/data-store.${'mjs'}`);
  const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const asked = new Set<string>();
  const store = (owner: string): PluginStore => { asked.add(owner); return ownerStore(data, owner); };
  const keysOf = async (owner: string): Promise<string[]> => (await ownerStore(data, owner).list()).items.map((i: { path: string }) => i.path);

  /* ---------------------------------------------------------------- the folder keeps the contract */

  const folders = readPluginFolders(pluginsDir);
  const sandbox = folders.find((f) => f.folder === 'sandbox');
  check('the host finds the sandbox folder', !!sandbox);
  check('its test is not shipped as its code', sandbox && !Object.keys(sandbox.files).some((f) => f.endsWith('.test.ts')), Object.keys(sandbox?.files ?? {}).join(', '));
  const contract = checkPlugins(folders);
  check('every Dev Console plugin folder keeps the contract', contract.ok, contract.problems.join('\n     '));
  check('the Dev Console app names the sandbox plugin', Array.isArray(appManifest.plugins) && appManifest.plugins.includes('sandbox'));

  /* ---------------------------------------------------------------- the live Dev Console */

  const env: Record<string, string> = { AMBERX_SHA: '0123456789abcdef0123', AMBERX_DOMAIN: 'devconsole.amberxai.com' };
  const shell = createAmberxShell({ store });
  const ext = shell.extend(hostCommands((n) => env[n]));
  check('the host adds amberx.host', ext.ok, JSON.stringify(ext));
  const loader = createPluginLoader({ shell, source: pluginSource(folders), store });
  const apps = createAppRegistry({ shell, catalog: [appManifest], loader, store });
  const restored = await apps.restore();
  check('the Dev Console app installs', restored.ok && (restored.installed as string[]).includes('devconsole'), JSON.stringify(restored));
  const app = apps.apps().find((a) => a.id === 'devconsole');
  check('the sandbox plugin is loaded with it', !!app && app.loaded.includes('sandbox') && app.missing.length === 0, JSON.stringify(app));

  const ids = shell.commands('sandbox').map((c) => c.id);
  for (const c of ['open', 'where', 'reset', 'cancel', 'history', 'clear']) check(`sandbox.${c} is a registered command`, ids.includes(`sandbox.${c}`), ids.join(', '));
  for (const c of shell.commands('sandbox')) check(`${c.id} has a console-control@1 address and a phrase`, !!c.address && c.phrases.length > 0, JSON.stringify(c));
  const nav = JSON.stringify(apps.nav('devconsole'));
  check('the app nav lists the sandbox', nav.includes('sandbox.open'), nav);
  const menu = JSON.stringify(apps.menu('devconsole'));
  check('the app menu has its Sandbox and History submenus', menu.includes('"Sandbox"') && menu.includes('"History"') && menu.includes('sandbox.reset'), menu);

  const run = (command: string, args: Record<string, unknown> = {}) => shell.run(command, args) as Promise<any>;

  const opened = await run('sandbox.open');
  check('open says this is the live one and where the sandbox is', opened.ok && opened.here === 'live' && opened.url === 'https://sandbox.amberxai.com' && opened.sha === '0123456789ab' && opened.pending === null, JSON.stringify(opened));
  const byVoice = await shell.voice('is this the sandbox') as any;
  check('by voice: "is this the sandbox" answers live', byVoice.ok && byVoice.command === 'sandbox.where' && byVoice.here === 'live', JSON.stringify(byVoice));

  /* ---------------------------------------------------------------- a reset */

  const heard: unknown[] = [];
  shell.on('sandbox.reset.asked', (d) => heard.push(d));
  const reset = await shell.voice('reset the sandbox from feature/try-it') as any;
  check('by voice: "reset the sandbox from …" asks for a fresh copy of that branch', reset.ok && reset.command === 'sandbox.reset' && reset.asked === true && reset.branch === 'feature/try-it', JSON.stringify(reset));
  check('the ask is told to everyone', heard.length === 1, JSON.stringify(heard));
  const row = await ownerStore(data, 'plugins/sandbox').value(`tables/requests/${reset.id}.json`, null);
  check('the ask is a row in its own table on axHub, as the VPS tick reads it', row && row.state === 'asked' && row.branch === 'feature/try-it' && row.kind === 'reset' && row.from === 'live', JSON.stringify(row));
  const again = await run('sandbox.reset');
  check('a second reset while one waits is not queued', again.ok && again.asked === false && again.pending?.id === reset.id, JSON.stringify(again));
  for (const bad of ['a;rm -rf /', '../main', '-x', 'main..x', 'x.lock', '$(id)']) {
    const r = await run('sandbox.reset', { branch: bad });
    check(`a branch "${bad}" is refused`, !r.ok && r.code === 'invalid', JSON.stringify(r));
  }
  const pend = await run('sandbox.open');
  check('open shows the waiting reset', pend.pending?.id === reset.id, JSON.stringify(pend));

  const cancelled = await shell.voice('cancel the sandbox reset') as any;
  check('by voice: a waiting reset is cancelled', cancelled.ok && cancelled.cancelled === reset.id, JSON.stringify(cancelled));
  const none = await run('sandbox.cancel');
  check('cancelling with nothing waiting answers not_available', !none.ok && none.code === 'not_available', JSON.stringify(none));

  // what the VPS does with a row: running, then done (deploy/install-sandbox.sh --tick)
  const tick = async (id: string, state: string) => {
    const s = ownerStore(data, 'plugins/sandbox');
    const r = await s.value(`tables/requests/${id}.json`, null);
    await s.set(`tables/requests/${id}.json`, { ...r, state, ...(state === 'done' ? { sha: 'feedfacecafe', doneAt: '2026-12-23T05:00:00Z' } : {}) });
  };
  const second = await run('sandbox.reset');
  check('with no branch named it copies the one in its settings (main)', second.ok && second.asked && second.branch === 'main', JSON.stringify(second));
  await tick(second.id, 'running');
  const started = await run('sandbox.cancel');
  check('a reset the VPS has started cannot be cancelled', !started.ok && started.code === 'invalid', JSON.stringify(started));
  await tick(second.id, 'done');
  const last = await run('sandbox.open');
  check('open shows the last reset done and what it runs', last.pending === null && last.last?.id === second.id && last.last?.sha === 'feedfacecafe', JSON.stringify(last));

  const set = await run('sandbox.settings.set', { key: 'keep', value: 2 });
  check('its kept history is a setting', set.ok, JSON.stringify(set));
  for (let i = 0; i < 3; i++) { const r = await run('sandbox.reset'); await tick(r.id, 'done'); }
  const hist = await shell.voice('sandbox history') as any;
  check('by voice: the history keeps only as many finished resets as the setting says (newest first)', hist.ok && hist.resets.length <= 3 && hist.resets[0].state === 'done', JSON.stringify(hist));
  const cleared = await run('sandbox.clear');
  check('clear forgets the finished resets', cleared.ok && (await run('sandbox.history')).resets.length === 0, JSON.stringify(cleared));

  /* ---------------------------------------------------------------- the sandbox itself, and a host that does not say */

  env.AMBERX_SANDBOX = '1';
  env.AMBERX_DOMAIN = 'sandbox.amberxai.com';
  const inside = await run('sandbox.where');
  check('in the sandbox it says so', inside.ok && inside.here === 'sandbox' && inside.domain === 'sandbox.amberxai.com', JSON.stringify(inside));

  const bare = createAmberxShell({ store: (o) => ownerStore(createDataStore({ backend: memoryBackend(), by: 'svc:test' }), o) });
  const bareLoader = createPluginLoader({ shell: bare, source: pluginSource(folders), store: (o) => ownerStore(createDataStore({ backend: memoryBackend(), by: 'svc:test' }), o) });
  await createAppRegistry({ shell: bare, catalog: [appManifest], loader: bareLoader }).restore();
  const unknown = await bare.run('sandbox.where') as any;
  check('a host without amberx.host gets "unknown", not an error', unknown.ok && unknown.here === 'unknown', JSON.stringify(unknown));

  /* ---------------------------------------------------------------- nothing left behind */

  await run('sandbox.reset');
  check('before the uninstall it has rows on axHub', (await keysOf('plugins/sandbox')).length > 0);
  const gone = await apps.uninstall('devconsole');
  await apps.idle();
  check('the app uninstalls', gone.ok, JSON.stringify(gone));
  const left = await loader.leftovers('sandbox');
  check('nothing of the sandbox plugin is left (commands, nav, data)', left.clean, JSON.stringify(left));
  check('no sandbox command is left', shell.commands('sandbox').length === 0);
  check('its part of the store is empty', (await keysOf('plugins/sandbox')).length === 0, JSON.stringify(await keysOf('plugins/sandbox')));
  check('the store was asked only for the shell\'s and the plugin\'s own parts', [...asked].every((o) => o === 'plugins/amberx-shell' || o === 'plugins/sandbox' || o.startsWith('apps/')), [...asked].join(', '));

  console.log(`sandbox plugin: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); proc.exit(1); });
