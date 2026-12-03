import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createClient } from '../../cli/client.mjs';
import { startStubServer } from '../../cli/test/stub-server.mjs';
import { actionInputSchema, actionToTool, paramSchema, toolNames } from '../schema.mjs';
import { createMcpServer, PROTOCOL_VERSIONS, URI } from '../server.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'axf-android-mcp.mjs');

let stub;
let nextId = 1;

function connect(options = {}) {
  const notifications = [];
  const server = createMcpServer({ client: createClient({ url: stub.url }), cacheMs: 0, notify: (n) => notifications.push(n), ...options });
  const call = async (method, params) => {
    const id = nextId++;
    const answer = await server.handle({ jsonrpc: '2.0', id, method, params });
    assert.equal(answer.id, id);
    return answer;
  };
  const ok = async (method, params) => {
    const answer = await call(method, params);
    assert.equal(answer.error, undefined, JSON.stringify(answer.error));
    return answer.result;
  };
  return { server, call, ok, notifications };
}

before(async () => {
  stub = await startStubServer();
});
after(async () => {
  await stub.close();
});
beforeEach(() => {
  stub.state.projects.clear();
  stub.requests.length = 0;
});

describe('schema generation', () => {
  it('maps every param type to JSON Schema', () => {
    assert.deepEqual(paramSchema({ name: 'a', type: 'string', description: 'App name' }), { type: 'string', description: 'App name' });
    assert.deepEqual(paramSchema({ name: 'a', type: 'integer', default: 3 }), { type: 'integer', default: 3 });
    assert.deepEqual(paramSchema({ name: 'a', type: 'number' }), { type: 'number' });
    assert.deepEqual(paramSchema({ name: 'a', type: 'boolean', default: false }), { type: 'boolean', default: false });
    assert.deepEqual(paramSchema({ name: 'a', type: 'object' }), { type: 'object' });
    assert.deepEqual(paramSchema({ name: 'a', type: 'array' }), { type: 'array' });
    assert.deepEqual(paramSchema({ name: 'a', type: 'any' }), {});
    assert.deepEqual(paramSchema({ name: 'a', type: 'string', enum: ['x', 'y'] }), { type: 'string', enum: ['x', 'y'] });
  });

  it('builds an input schema with required params and a project context', () => {
    const action = { id: 'shell.nav.set', params: [{ name: 'kind', type: 'string', required: true, enum: ['drawer', 'rail'] }, { name: 'labels', type: 'boolean', default: true }] };
    assert.deepEqual(actionInputSchema(action), {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['drawer', 'rail'] },
        labels: { type: 'boolean', default: true },
        projectId: { type: 'string', description: 'Project this action works on. Defaults to the project the MCP server was started with, if any.' },
      },
      additionalProperties: false,
      required: ['kind'],
    });
    const declared = actionInputSchema({ id: 'x', params: [{ name: 'projectId', type: 'string', required: true, description: 'Project id' }] });
    assert.deepEqual(declared.properties, { projectId: { type: 'string', description: 'Project id' } });
    assert.deepEqual(actionInputSchema({ id: 'x', params: [] }, { contextProject: false }), { type: 'object', properties: {}, additionalProperties: false });
  });

  it('gives every action a valid, unique, stable tool name', () => {
    const long = `plugin.${'x'.repeat(80)}`;
    const names = toolNames(['projects.create', 'projects_create', 'roll.all', 'a.b-c', long]);
    assert.equal(names.get('projects_create'), 'projects_create', 'an id that is already a valid name keeps it');
    assert.match(names.get('projects.create'), /^projects_create_[0-9a-f]{8}$/);
    assert.equal(names.get('roll.all'), 'roll_all');
    assert.equal(names.get('a.b-c'), 'a_b-c');
    assert.equal(new Set(names.values()).size, 5);
    for (const name of names.values()) assert.match(name, /^[a-zA-Z0-9_-]{1,64}$/);
    assert.deepEqual([...toolNames(['roll.all', long]).values()], [names.get('roll.all'), names.get(long)], 'names do not depend on the other ids');
  });

  it('describes a tool from its action', () => {
    const tool = actionToTool({ id: 'projects.delete', title: 'Delete project', description: '', category: 'projects', plugin: 'core', destructive: true, voice: ['delete this project'], params: [] }, 'projects_delete');
    assert.equal(tool.name, 'projects_delete');
    assert.equal(tool.description, 'Delete project Also said as: "delete this project". Destructive: confirm with the user before running.');
    assert.equal(tool.annotations.destructiveHint, true);
    assert.equal(tool._meta['android-builder/action'], 'projects.delete');
  });
});

describe('protocol', () => {
  it('initializes, negotiating the protocol version', async () => {
    const { ok } = connect();
    const result = await ok('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(result.protocolVersion, '2024-11-05');
    assert.deepEqual(result.capabilities, { tools: { listChanged: true }, resources: {} });
    assert.equal(result.serverInfo.name, 'android-builder');
    assert.match(result.instructions, /android-builder:\/\/projects/);
    assert.equal((await ok('initialize', { protocolVersion: '1999-01-01' })).protocolVersion, PROTOCOL_VERSIONS[0]);
  });

  it('answers ping, ignores notifications and rejects what it does not know', async () => {
    const { server, call, ok } = connect();
    assert.deepEqual(await ok('ping'), {});
    assert.equal(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), undefined);
    assert.equal(await server.handle({ jsonrpc: '2.0', method: 'notifications/unknown' }), undefined);
    assert.equal((await call('prompts/list')).error.code, -32601);
    assert.equal((await call('toString')).error.code, -32601);
    assert.deepEqual(await server.handle({ id: 5, method: 'ping' }), { jsonrpc: '2.0', id: 5, error: { code: -32600, message: 'Not a JSON-RPC 2.0 request' } });
    assert.equal(await server.handle({ jsonrpc: '2.0', id: 9, result: {} }), undefined, 'stray responses are dropped');
    assert.equal((await server.handleLine('{nope')).error.code, -32700);
    assert.equal(await server.handleLine('   '), undefined);
  });

  it('handles a batch', async () => {
    const { server } = connect();
    const answers = await server.handle([{ jsonrpc: '2.0', id: 'a', method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 'b', method: 'nope' }]);
    assert.deepEqual(answers.map((a) => [a.id, a.error?.code ?? 'ok']), [['a', 'ok'], ['b', -32601]]);
    assert.equal((await server.handle([])).error.code, -32600);
  });
});

describe('tools', () => {
  it('lists one tool per action with a schema generated from its params', async () => {
    const { ok } = connect();
    const { tools } = await ok('tools/list');
    assert.equal(tools.length, 14);
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    assert.deepEqual(byName.wizard_setBoilerplate.inputSchema, {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id' },
        boilerplate: { type: 'string', description: 'Boilerplate id', enum: ['basic', 'tabbed', 'drawer', 'chat', 'map', 'media', 'dashboard'] },
      },
      additionalProperties: false,
      required: ['projectId', 'boilerplate'],
    });
    assert.equal(byName.wizard_setBoilerplate.description, 'Choose the starting point of the app. Also said as: "use the {boilerplate} boilerplate".');
    assert.deepEqual(Object.keys(byName.shell_nav_set.inputSchema.properties), ['kind', 'labels', 'maxItems', 'projectId']);
    assert.deepEqual(byName.shell_nav_set.inputSchema.properties.maxItems, { type: 'integer' });
    assert.deepEqual(byName.ai_edit_preview.inputSchema.properties.options, {});
    assert.equal(byName.projects_delete.annotations.destructiveHint, true);
    assert.equal(byName.roll_all.annotations.destructiveHint, false);
    for (const tool of tools) assert.match(tool.name, /^[a-zA-Z0-9_-]{1,64}$/);
  });

  it('runs a wizard flow end to end: create, pick, add, roll, generate, build', async () => {
    const { ok } = connect();
    const created = await ok('tools/call', { name: 'projects_create', arguments: { name: 'Family Tracker', boilerplate: 'map', themeMode: 'full-changer' } });
    assert.equal(created.isError, undefined);
    const id = created.structuredContent.project.id;
    assert.deepEqual(JSON.parse(created.content[0].text), created.structuredContent);

    await ok('tools/call', { name: 'wizard_setBoilerplate', arguments: { projectId: id, boilerplate: 'chat' } });
    await ok('tools/call', { name: 'features_add', arguments: { projectId: id, feature: 'group-tracker', config: { e2ee: true } } });
    await ok('tools/call', { name: 'shell_nav_set', arguments: { projectId: id, kind: 'bottom-bar' } });
    const doc = stub.state.get(id).project;
    assert.equal(doc.boilerplate, 'chat');
    assert.deepEqual(doc.features, [{ id: 'group-tracker', config: { e2ee: true } }]);
    assert.deepEqual(doc.shell.nav, { kind: 'bottom-bar', labels: true });
    assert.deepEqual(stub.requests.at(-1).body, { params: { kind: 'bottom-bar' }, projectId: id }, 'projectId travels as context when the action does not declare it');

    const rolled = await ok('tools/call', { name: 'roll_all', arguments: { projectId: id, seed: 4, locks: ['theme.font'] } });
    assert.deepEqual(rolled.structuredContent, { rolled: ['theme.colors', 'shell.nav'], seed: 4, wildness: 0.5 });
    assert.equal((await ok('tools/call', { name: 'projects_generate', arguments: { projectId: id } })).structuredContent.files, 42);
    assert.match((await ok('tools/call', { name: 'build_apk', arguments: { projectId: id, variant: 'release' } })).structuredContent.apk, /app-release\.apk$/);
  });

  it('uses the default project when a call names none', async () => {
    const id = stub.state.create({ name: 'Default' }).project.id;
    const { ok } = connect({ projectId: id });
    await ok('tools/call', { name: 'shell_nav_set', arguments: { kind: 'rail' } });
    assert.equal(stub.state.get(id).project.shell.nav.kind, 'rail');
    assert.equal((await ok('tools/call', { name: 'projects_generate' })).structuredContent.projectId, id);
    const other = stub.state.create({ name: 'Other' }).project.id;
    assert.equal((await ok('tools/call', { name: 'projects_generate', arguments: { projectId: other } })).structuredContent.projectId, other);
  });

  it('returns text and empty results as text content', async () => {
    const { ok } = connect();
    const about = await ok('tools/call', { name: 'app_about', arguments: {} });
    assert.deepEqual(about, { content: [{ type: 'text', text: 'Android Builder stub' }] });
    stub.addAction({ id: 'app.noop', title: 'Nothing', run: () => undefined });
    assert.deepEqual(await ok('tools/call', { name: 'app_noop' }), { content: [{ type: 'text', text: 'Done.' }] });
    stub.addAction({ id: 'app.list', title: 'List', run: () => [1, 2] });
    const list = await ok('tools/call', { name: 'app_list' });
    assert.equal(list.structuredContent, undefined, 'only objects are structured content');
    assert.deepEqual(JSON.parse(list.content[0].text), [1, 2]);
    stub.removeAction('app.noop');
    stub.removeAction('app.list');
  });

  it('reports an action failure as a tool error the model can read', async () => {
    const { ok } = connect();
    const bad = await ok('tools/call', { name: 'wizard_setBoilerplate', arguments: { projectId: 'p', boilerplate: 'castle' } });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /^invalid_params: Action "wizard\.setBoilerplate": param "boilerplate" must be one of basic, tabbed/);
    assert.deepEqual(bad.structuredContent.error, { code: 'invalid_params', message: bad.content[0].text.slice('invalid_params: '.length), status: 400, param: 'boilerplate' });

    const missing = await ok('tools/call', { name: 'projects_get', arguments: { projectId: 'ghost' } });
    assert.equal(missing.structuredContent.error.code, 'not_found');
    const crash = await ok('tools/call', { name: 'app_crash' });
    assert.equal(crash.structuredContent.error.code, 'internal_error');
    assert.doesNotMatch(crash.content[0].text, /boom/);
  });

  it('rejects unknown tools and malformed calls as protocol errors', async () => {
    const { call } = connect();
    const unknown = await call('tools/call', { name: 'no_such_tool', arguments: {} });
    assert.deepEqual(unknown.error, { code: -32602, message: 'Unknown tool: no_such_tool' });
    assert.equal((await call('tools/call', {})).error.code, -32602);
    assert.equal((await call('tools/call', { name: 'app_about', arguments: [] })).error.code, -32602);
    assert.equal((await call('tools/call', { name: 'shell_nav_set', arguments: { kind: 'rail', projectId: 7 } })).error.code, -32602);
  });

  it('offers tools for actions added later and announces the change', async () => {
    const { ok, call, notifications } = connect();
    await ok('initialize', { protocolVersion: PROTOCOL_VERSIONS[0] });
    await ok('tools/list');
    stub.addAction({ id: 'snapshots.restore', title: 'Restore a snapshot', plugin: 'snapshots', params: { snapshotId: { type: 'string', required: true } }, run: (p) => ({ restored: p.snapshotId }) });
    try {
      // Callable straight away, before the client lists again.
      const restored = await ok('tools/call', { name: 'snapshots_restore', arguments: { snapshotId: 's1' } });
      assert.deepEqual(restored.structuredContent, { restored: 's1' });
      assert.deepEqual(notifications, [{ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }]);
      await ok('tools/call', { name: 'snapshots_restore', arguments: { snapshotId: 's2' } });
      assert.equal(notifications.length, 1, 'one notification per change');
      assert.ok((await ok('tools/list')).tools.some((t) => t.name === 'snapshots_restore'));
    } finally {
      stub.removeAction('snapshots.restore');
    }
    assert.equal((await call('tools/call', { name: 'snapshots_restore', arguments: { snapshotId: 's3' } })).error.code, -32602, 'and gone again when the plugin is');
    assert.equal(notifications.length, 2);
  });

  it('can leave destructive actions out', async () => {
    const { ok, call } = connect({ allowDestructive: false });
    const { tools } = await ok('tools/list');
    assert.equal(tools.some((t) => t.name === 'projects_delete'), false);
    assert.equal(tools.length, 13);
    const id = stub.state.create({ name: 'Safe' }).project.id;
    assert.equal((await call('tools/call', { name: 'projects_delete', arguments: { projectId: id } })).error.code, -32602);
    assert.ok(stub.state.projects.has(id));
  });

  it('fails cleanly when the builder is down', async () => {
    const server = createMcpServer({ client: createClient({ url: 'http://127.0.0.1:1' }) });
    const list = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal(list.error.code, -32603);
    assert.match(list.error.message, /Cannot reach the Android Builder server/);
    assert.equal(list.error.data.code, 'unreachable');
    const called = await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'app_about' } });
    assert.equal(called.result.isError, true);
    assert.match(called.result.content[0].text, /^unreachable:/);
  });
});

describe('resources', () => {
  it('lists the catalogue, the project list and one resource per project', async () => {
    const { ok } = connect();
    assert.deepEqual((await ok('resources/list')).resources.map((r) => r.uri), [URI.projects, URI.actions]);
    const a = stub.state.create({ name: 'Trail Mix', boilerplate: 'tabbed', features: [{ id: 'notepad' }] }).project.id;
    const { resources } = await ok('resources/list');
    assert.deepEqual(resources[2], {
      uri: `android-builder://projects/${a}`,
      name: `project-${a}`,
      title: 'Trail Mix',
      description: 'Project document for "Trail Mix", boilerplate tabbed, 1 features',
      mimeType: 'application/json',
      annotations: { lastModified: '2026-12-03T10:00:00.000Z' },
    });
    assert.deepEqual((await ok('resources/templates/list')).resourceTemplates.map((t) => t.uriTemplate), ['android-builder://projects/{projectId}']);
  });

  it('reads the project list, a project document and the action catalogue', async () => {
    const { ok } = connect();
    const id = stub.state.create({ name: 'Readable', boilerplate: 'drawer' }).project.id;
    const list = await ok('resources/read', { uri: URI.projects });
    assert.equal(list.contents[0].mimeType, 'application/json');
    assert.deepEqual(JSON.parse(list.contents[0].text).projects.map((p) => p.id), [id]);

    const doc = await ok('resources/read', { uri: URI.project(id) });
    assert.equal(doc.contents[0].uri, `android-builder://projects/${id}`);
    const body = JSON.parse(doc.contents[0].text);
    assert.equal(body.project.boilerplate, 'drawer');
    assert.equal(body.rev, 1);

    const actions = JSON.parse((await ok('resources/read', { uri: URI.actions })).contents[0].text);
    assert.equal(actions.length, 14);
    assert.deepEqual(actions.find((a) => a.id === 'roll.all').voice, ['roll it', 'surprise me']);
  });

  it('answers resource-not-found for unknown uris and projects', async () => {
    const { call } = connect();
    assert.equal((await call('resources/read', { uri: URI.project('ghost') })).error.code, -32002);
    assert.equal((await call('resources/read', { uri: 'android-builder://nowhere' })).error.code, -32002);
    assert.equal((await call('resources/read', { uri: 'file:///etc/passwd' })).error.code, -32002);
    assert.equal((await call('resources/read', { uri: 'android-builder://projects/a/../../actions' })).error.code, -32002);
    assert.equal((await call('resources/read', {})).error.code, -32602);
    assert.equal(stub.requests.filter((r) => r.path.includes('passwd')).length, 0);
  });
});

describe('stdio', () => {
  it('serves newline-delimited JSON-RPC as a process', async () => {
    const child = spawn(process.execPath, [BIN], { env: { ...process.env, AXF_ANDROID_URL: stub.url, AXF_ANDROID_TOKEN: '' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'projects_create', arguments: { name: 'Over stdio' } } });
    child.stdin.end();
    const code = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(code, 0, err);
    const answers = out.trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(answers.map((a) => a.id).sort(), [1, 2, 3], 'only responses on stdout, one per line');
    const byId = Object.fromEntries(answers.map((a) => [a.id, a.result]));
    assert.equal(byId[1].protocolVersion, '2025-06-18');
    assert.equal(byId[2].tools.length, 14);
    assert.equal(byId[3].structuredContent.project.name, 'Over stdio');
    assert.match(err, /\[android-builder-mcp\] serving http:\/\/127\.0\.0\.1:\d+/);
  });
});
