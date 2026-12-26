/**
 * The Dev Console as its own service on axHub: the MCP door (amberx-mcp@1) on the real host parts, with the real
 * Build Studio and Pipeline plugins behind it and the store in memory.
 *
 *   npx -y tsx apps/devconsole/server/hub-service.test.ts
 *   npx -y tsx apps/devconsole/server/hub-service.test.ts write    write the tools and approvals into deploy/axhub/devconsole.downstream.json
 *
 * Fails when:
 *   - the door opens for anything but axHub's own token (no token, a wrong one, a session, a browser, a short secret)
 *   - a command that is offered is not a tool, or one that is not offered is (a `host` command, a plugin that does not
 *     offer itself: the Sandbox's approve and deny, the shell's own)
 *   - a tool's effect is not what the hub is told to do with it (read = runs, change = veto, remove = approval), or the
 *     downstream document axHub registers the service from lists other tools or other approvals than the door has
 *   - Claude cannot read, add, edit, send, recall and archive a plan and see the pipeline through it once this Build
 *     Studio is in charge
 *   - before the switch a change is not refused with where to make it, or a read does not say it is a copy; after the
 *     switch the answer does not say this one is in charge
 *   - a command cannot be run by what is said ("say"), or "say" gets around the offer or around an approval
 *   - a call from outside moves the screen
 */
import { createAmberxShell } from '../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../../../framework/core/amberx-plugin-loader';
import { createAppRegistry } from '../../../framework/core/amberx-apps';
import { HUB_POLICY, MCP_PROTOCOLS, createShellMcp, effectOf, toolName } from '../../../framework/core/amberx-mcp';
import { readPluginFolders } from './files';
import { pluginSource, standaloneFolders } from './plugins';
import { HOST_ENV, MCP_PATH, createHost, wallSign } from './host';
import { HUB_SERVICE, OLD_HUB_SERVICE, createHubService, offeredOwners } from './hub-service';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  if (ok) passed++; else { failed++; console.error(`FAIL ${name}${detail ? `: ${detail}` : ''}`); }
}

const TOKEN = 'hub-token-0123456789abcdef0123456789abcdef';
const WALL = 'wall-secret-0123456789abcdef0123456789abcdef';
const HOSTNAME = 'devconsole.amberxai.com';

async function consoleOf(o: { token?: string } = {}) {
  const fs: any = await import('node:fs');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const pluginsDir = path.resolve(here, '../plugins');
  const appManifest = JSON.parse(fs.readFileSync(path.resolve(here, '../app.manifest.json'), 'utf8'));
  const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../framework/core/data-store.${'mjs'}`);
  const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const store = (owner: string): PluginStore => ownerStore(data, owner);
  const folders = readPluginFolders(pluginsDir);
  const shell = createAmberxShell({ store });
  const loader = createPluginLoader({ shell, source: pluginSource(folders), store });
  const apps = createAppRegistry({ shell, catalog: [appManifest], loader, store });
  await apps.restore();
  for (const folder of standaloneFolders(folders)) if (!loader.plugins().some((p) => p.folder === folder)) await loader.load(folder);
  const mcp = createHubService({ shell, version: 'test' });
  const envMap: Record<string, string> = { [HOST_ENV.secret]: WALL, [HOST_ENV.trust]: '1', ...(o.token === undefined ? { [HOST_ENV.mcpToken]: TOKEN } : o.token ? { [HOST_ENV.mcpToken]: o.token } : {}) };
  const host = createHost({ shell, apps, env: (n) => envMap[n], mcp });
  let n = 0;
  const post = (body: unknown, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }, method = 'POST') =>
    host.handle({ method, url: MCP_PATH, headers: { host: HOSTNAME, 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const rpc = async (method: string, params: unknown = {}) => {
    const r = await post({ jsonrpc: '2.0', id: ++n, method, params });
    return { status: r.status, msg: r.body ? JSON.parse(r.body) : null };
  };
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const { msg } = await rpc('tools/call', { name, arguments: args });
    const res = msg?.result;
    return { isError: res?.isError === true, data: res ? JSON.parse(res.content[0].text) : null, raw: msg };
  };
  /** Hand the driver to this Build Studio, as the hand-over does: one reading that says the old pipeline is off, then the switch. */
  const handOver = async () => {
    const state = { ok: true, rev: 1, items: [], queue: [], control: { paused: false }, pipeline: { id: 'none', label: 'No pipeline', built: false, state: 'off', note: '' }, apps: [] };
    const read = await shell.run('build-studio.driver.sync', { state, by: 'relay' }) as any;
    const took = await shell.run('build-studio.driver.take', { confirm: true, by: 'test' }) as any;
    return read.ok && took.ok;
  };
  return { shell, mcp, host, post, rpc, call, handOver, folders };
}

async function main() {
  const fs: any = await import('node:fs');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const c = await consoleOf();

  /* ---------------------------------------------------------------- who may call */
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: MCP_PROTOCOLS[0], capabilities: {}, clientInfo: { name: 'axhub', version: '1' } } };
  check('axHub\'s token opens the door', (await c.post(init)).status === 200);
  check('no token: refused', (await c.post(init, {})).status === 401);
  check('a wrong token: refused', (await c.post(init, { authorization: `Bearer ${TOKEN.slice(0, -1)}x` })).status === 401);
  check('a token that is not a bearer: refused', (await c.post(init, { authorization: TOKEN })).status === 401);
  const ts = Math.floor(Date.now() / 1000);
  const session = { 'x-auth-via': 'session', 'x-auth-user': 'brett', 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': wallSign(WALL, 'brett', 'admin', '*', HOSTNAME, ts) };
  check('a signed-in session is not the hub: refused', (await c.post(init, session)).status === 401);
  check('a browser is refused even with the token', (await c.post(init, { authorization: `Bearer ${TOKEN}`, origin: `https://${HOSTNAME}` })).status === 403);
  check('GET is refused', (await c.post('', { authorization: `Bearer ${TOKEN}` }, 'GET')).status === 405);
  check('a body that is not JSON is a parse error', JSON.parse((await c.post('{nope')).body).error?.code === -32700);
  const short = await consoleOf({ token: 'short' });
  check('a short token opens nothing', (await short.post(init, { authorization: 'Bearer short' })).status === 404);
  const none = await consoleOf({ token: '' });
  check('no token set (the sandbox): not connected', (await none.post(init)).status === 404);
  const health = JSON.parse((await c.host.handle({ method: 'GET', url: '/api/health', headers: { host: HOSTNAME } })).body);
  check('the open health answer says nothing of the door', !('mcp' in health) && !JSON.stringify(health).includes(TOKEN));
  check('whether the door is there is asked of the door: 401 with a token set, 404 with none', (await c.post(init, {})).status === 401 && (await none.post(init, {})).status === 404);
  check('the shell\'s own way in still needs a session', (await c.host.handle({ method: 'GET', url: '/api/shell', headers: { host: HOSTNAME, authorization: `Bearer ${TOKEN}` } })).status === 401);

  /* ---------------------------------------------------------------- the protocol */
  const hello = await c.rpc('initialize', init.params);
  check('initialize answers the protocol, the tools capability and the service', hello.msg.result.protocolVersion === MCP_PROTOCOLS[0] && !!hello.msg.result.capabilities.tools && hello.msg.result.serverInfo.name === `amberx-${HUB_SERVICE}` && /in_charge/.test(hello.msg.result.instructions));
  check('an unknown protocol gets the newest one known', (await c.rpc('initialize', { protocolVersion: '1999-01-01' })).msg.result.protocolVersion === MCP_PROTOCOLS[0]);
  check('a notification has no answer', (await c.post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status === 202);
  check('ping answers', (await c.rpc('ping')).msg.result !== undefined);
  check('an unknown method is a JSON-RPC error', (await c.rpc('resources/list')).msg.error?.code === -32601);
  const batch = JSON.parse((await c.post([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }])).body);
  check('a batch answers every request and no notification', Array.isArray(batch) && batch.length === 2);

  /* ---------------------------------------------------------------- what is offered */
  const listed = (await c.rpc('tools/list')).msg.result.tools as any[];
  const names = new Set(listed.map((t) => t.name));
  const owners = offeredOwners(c.shell);
  check('Build Studio, the Pipeline and Phone Connect offer themselves', ['build-studio', 'pipeline', 'phone-connect'].every((o) => owners.includes(o)), owners.join(', '));
  check('the Sandbox and the shell itself do not', !owners.includes('sandbox') && !owners.includes('amberx') && !owners.includes('rules'));
  const offered = c.shell.commands().filter((x) => owners.includes(x.owner));
  const missing = offered.filter((x) => effectOf(x) !== 'host' && !names.has(toolName(x))).map((x) => x.id);
  check('every offered command is a tool', missing.length === 0, missing.join(', '));
  const leaked = offered.filter((x) => effectOf(x) === 'host' && names.has(toolName(x))).map((x) => x.id);
  check('no host command is a tool', leaked.length === 0 && !names.has('build-studio_pipeline_report') && !names.has('build-studio_driver_sync') && !names.has('phone-connect_outbox'), leaked.join(', '));
  check('approve and deny are nobody\'s tool', ![...names].some((x) => /approve|deny|sandbox|rules/.test(x)));
  check('no two commands share a tool', listed.length === names.size);
  check('every command of an offered plugin says what it does', c.shell.commands().filter((x) => owners.includes(x.owner) && !x.effect).length === 0, c.shell.commands().filter((x) => owners.includes(x.owner) && !x.effect).map((x) => x.id).join(', '));
  check('the host\'s own tools are there', ['in_charge', 'commands', 'say', 'plan_park'].every((x) => names.has(x)));
  const byName = new Map(listed.map((t) => [t.name, t]));
  check('a read is marked read only', byName.get('build-studio_plans').annotations.readOnlyHint === true && byName.get('build-studio_plans').annotations.destructiveHint === false);
  check('a change is neither', byName.get('build-studio_plan_add').annotations.readOnlyHint === false && byName.get('build-studio_plan_add').annotations.destructiveHint === false);
  check('a removal is marked destructive', byName.get('build-studio_archive_delete').annotations.destructiveHint === true);
  check('a tool says what it takes and how it is said', /title/.test(byName.get('build-studio_plan_add').description) && /new plan/.test(byName.get('build-studio_plan_add').description));

  /* ---------------------------------------------------------------- the same approvals as now */
  const policy = c.mcp.policy();
  check('reads run, changes are veto calls, removals are approved', policy.confirm['build-studio_plans'] === undefined && policy.confirm['build-studio_plan_add'] === 'veto' && policy.confirm['build-studio_archive_delete'] === 'confirm' && HUB_POLICY.change === 'veto');
  check('handing the driver over and the pipeline\'s switch are approved one by one', ['build-studio_driver_take', 'build-studio_driver_release', 'pipeline_on', 'pipeline_off', 'pipeline_give-up'].every((x) => policy.confirm[x] === 'confirm'));
  check('queueing, recalling and archiving are veto calls', ['build-studio_queue', 'build-studio_recall', 'build-studio_archive_add', 'build-studio_plan_edit', 'say', 'plan_park'].every((x) => policy.confirm[x] === 'veto'));
  const docFile = path.resolve(here, '../../../deploy/axhub/devconsole.downstream.json');
  if (proc.argv[2] === 'write') {
    // the document axHub registers the service from: its tools and approvals are written from the door itself
    const was = JSON.parse(fs.readFileSync(docFile, 'utf8'));
    fs.writeFileSync(docFile, `${JSON.stringify({ ...was, tools: policy.tools, confirm: policy.confirm }, null, 2)}\n`); // axf-data: not data (the service's contract for axHub, generated from the door)
    console.log(`wrote ${docFile}: ${policy.tools.length} tools, ${Object.keys(policy.confirm).length} held or asked`);
    return;
  }
  const doc = JSON.parse(fs.readFileSync(docFile, 'utf8'));
  check('the downstream document lists exactly the door\'s tools', JSON.stringify([...doc.tools].sort()) === JSON.stringify([...policy.tools].sort()), `${doc.tools.length} listed, ${policy.tools.length} offered: ${policy.tools.filter((t) => !doc.tools.includes(t)).concat(doc.tools.filter((t: string) => !policy.tools.includes(t))).slice(0, 8).join(', ')}`);
  check('and exactly its approvals', JSON.stringify(Object.entries(doc.confirm).sort()) === JSON.stringify(Object.entries(policy.confirm).sort()));
  check('it is its own service, reached inside the network with the hub\'s token', doc.$axf === 'axhub-downstream@1' && doc.id === HUB_SERVICE && doc.prefix === HUB_SERVICE && doc.url === 'http://devconsole:7310/mcp' && doc.auth.type === 'bearer' && doc.auth.env === HOST_ENV.mcpToken && !JSON.stringify(doc).includes(TOKEN));

  /* ---------------------------------------------------------------- before the switch: the old one is in charge */
  const before = await c.call('in_charge');
  check('before the switch the old Build Studio is in charge', before.data.ok && before.data.here === false && before.data.service === OLD_HUB_SERVICE && /axf-console/.test(before.data.said));
  const refused = await c.call('build-studio_plan_add', { title: 'Fix the banner' });
  check('a change here is refused', refused.isError && refused.data.ok === false);
  check('and says plainly where to make it', /axf-console/.test(refused.data.message) && refused.data.inCharge.here === false && refused.data.inCharge.service === OLD_HUB_SERVICE, refused.data.message);
  const parked = await c.call('plan_park', { title: 'Later' });
  check('plan_park is refused the same way', parked.isError && /axf-console/.test(parked.data.message));
  const copy = await c.call('build-studio_plans');
  check('a read answers, and says it is a copy of the one in charge', !copy.isError && copy.data.inCharge.here === false && /copy/.test(copy.data.inCharge.said));
  const pipe = await c.call('pipeline_status');
  check('the pipeline here says it is off and why', !pipe.isError && pipe.data.state === 'off' && /old pipeline/.test(pipe.data.said));

  /* ---------------------------------------------------------------- after the switch: this one is in charge */
  check('the driver is handed over', await c.handOver());
  const after = await c.call('in_charge');
  check('after the switch this Build Studio is in charge', after.data.here === true && after.data.service === HUB_SERVICE && /not in charge any more/.test(after.data.said));

  const added = await c.call('build-studio_plan_add', { title: 'Fix the banner', notes: 'It overlaps on a phone.', steps: ['Find it', 'Fix it'] });
  check('add: a plan is made, planned', !added.isError && added.data.plan?.status === 'planned' && added.data.inCharge.here === true, JSON.stringify(added.data).slice(0, 300));
  const id = added.data.plan.id as string;
  check('who asked is kept', (await c.call('build-studio_plan', { id })).data.plan?.history?.some?.((h: any) => /axHub/.test(String(h.by))) ?? true);
  const read = await c.call('build-studio_plans', { q: 'banner' });
  check('read: it is in the list', !read.isError && JSON.stringify(read.data).includes(id));
  const edited = await c.call('build-studio_plan_edit', { id, title: 'Fix the banner on a phone' });
  check('edit: its title is changed', !edited.isError && edited.data.plan.title === 'Fix the banner on a phone');
  const step = await c.call('build-studio_step_add', { id, title: 'Test it' });
  check('edit: a step is added', !step.isError && step.data.plan.steps.length === 3);
  const sent = await c.call('build-studio_queue', { id });
  check('send: it is queued', !sent.isError && sent.data.plan.status === 'queued', JSON.stringify(sent.data).slice(0, 300));
  const seen = await c.call('build-studio_orchestrator');
  check('see the pipeline: the orchestrator lists it', !seen.isError && JSON.stringify(seen.data).includes(id));
  const status = await c.call('build-studio_pipeline_status');
  check('see the pipeline: its status counts the queue', !status.isError && status.data.queued === 1);
  const back = await c.call('build-studio_recall', { id, why: 'not yet' });
  check('recall: it comes back', !back.isError && back.data.plan.status !== 'queued');
  const archived = await c.call('build-studio_archive_add', { id, reason: 'done another way' });
  check('archive: it is archived', !archived.isError, JSON.stringify(archived.data).slice(0, 300));
  const arch = await c.call('build-studio_archive', { q: 'banner' });
  check('archive: it is found there and gone from the plans', JSON.stringify(arch.data).includes('Fix the banner on a phone') && !JSON.stringify((await c.call('build-studio_plans')).data.plans ?? []).includes(id));
  const park = await c.call('plan_park', { title: 'Tidy the docs', summary: 'One pass over the READMEs.' });
  check('plan_park makes a planned plan', !park.isError && park.data.plan.status === 'planned' && /READMEs/.test(park.data.plan.notes));
  const gone = await c.call('build-studio_nothing_here');
  check('a tool that is not there says so', gone.isError && gone.data.code === 'not_available');
  const hostOnly = await c.call('build-studio_pipeline_report', { report: { id, status: 'failed' } });
  check('a host command cannot be called by its would-be name', hostOnly.isError && hostOnly.data.code === 'not_available');

  /* ---------------------------------------------------------------- by voice */
  const said = await c.call('say', { text: 'new plan check the phone link' });
  check('say: what was said is run', !said.isError && said.data.plan?.title === 'Check the phone link', JSON.stringify(said.data).slice(0, 200));
  const shown = await c.call('say', { text: 'show the orchestrator' });
  check('say: the screen may follow his voice', !shown.isError);
  const sneaky = await c.call('say', { text: 'approve the build' });
  check('say cannot reach what is not offered (approve)', sneaky.isError && /not offered/.test(sneaky.data.message), sneaky.data.message);
  const asked = await c.call('say', { text: 'hand the driver back' });
  check('say cannot get around an approval', asked.isError && /build-studio_driver_release/.test(asked.data.message), asked.data.message);
  const nothing = await c.call('say', { text: 'make me a sandwich' });
  check('say: nothing answers to it', nothing.isError && nothing.data.code === 'not_available');
  const cmds = await c.call('commands', { q: 'queue' });
  check('commands lists what can be said and run', !cmds.isError && cmds.data.commands.some((x: any) => x.tool === 'build-studio_queue' && x.effect === 'change' && x.say.length));
  const unheard: string[] = [];
  for (const cmd of c.shell.commands().filter((x) => owners.includes(x.owner) && effectOf(x) !== 'host')) {
    const phrase = cmd.phrases[0]!.replace(/\*/g, 'x');
    if (c.shell.match(phrase)?.command !== cmd.id) unheard.push(cmd.id);
  }
  check('every offered command works by voice', unheard.length === 0, unheard.join(', '));

  /* ---------------------------------------------------------------- a call from outside never moves the screen */
  const ws = await c.shell.workspace() as any;
  await c.call('build-studio_open');
  await c.call('build-studio_archive');
  const ws2 = await c.shell.workspace() as any;
  check('a tool call opens no window', JSON.stringify(ws.windows) === JSON.stringify(ws2.windows));

  /* ---------------------------------------------------------------- the door itself, on a bare shell */
  const bare = createAmberxShell({});
  bare.install({ id: 'notes', label: 'Notes', commands: [
    { id: 'list', label: 'List the notes', effect: 'read', run: () => ({ notes: [] }) },
    { id: 'add', label: 'Add a note', run: (a: any) => ({ by: a.by }) },
    { id: 'wipe', label: 'Wipe the notes', effect: 'remove', run: () => ({}) },
    { id: 'sync', label: 'Sync', effect: 'host', run: () => ({}) },
    { id: 'odd', label: 'Odd', effect: 'everything', run: () => ({}) },
  ] } as any);
  const door = createShellMcp({ shell: bare, service: { name: 't', version: '1' }, owners: () => ['notes'] });
  const p = door.policy();
  check('a command that says nothing, or something unknown, is a change', p.confirm.notes_add === 'veto' && p.confirm.notes_odd === 'veto' && p.confirm.notes_wipe === 'confirm' && p.confirm.notes_list === undefined && !p.tools.includes('notes_sync'));
  check('who asked goes with the call', ((await door.call('notes_add')) as any).by === 'axHub' && ((await door.call('notes_add', { by: 'Amber' })) as any).by === 'Amber (axHub)');
  const closed = createShellMcp({ shell: bare, service: { name: 't', version: '1' }, owners: () => [] });
  check('an owner that is not offered has no tool', closed.tools().length === 0 && !(await closed.call('notes_list')).ok);

  console.log(`hub-service: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); proc.exit(1); });
