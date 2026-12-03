import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHost, createServerHost, bootPlugins, staticSource } from '../index.mjs';
import { fsSource } from '../source-fs.mjs';
import { generateBuiltinManifest } from '../compile-builtins.mjs';
import { manifest } from './helpers.mjs';

const run = promisify(execFile);
const CLI = new URL('../compile-builtins.mjs', import.meta.url).pathname;

async function pluginsFolder(t, plugins) {
  const root = await mkdtemp(join(tmpdir(), 'ab-plugins-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [folder, files] of Object.entries(plugins)) {
    await mkdir(join(root, 'plugins', folder), { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      await writeFile(join(root, 'plugins', folder, name), typeof content === 'string' ? content : JSON.stringify(content, null, 2));
    }
  }
  return root;
}

const TREE = `export function register(host) {
  host.panes.add('tree', { title: 'Files', render() {}, defaultDock: 'left' });
  host.services.provide('tree.selection', { current: () => 'MainActivity.kt' });
}`;
const PREVIEW = `export function register(host) {
  host.panes.add('preview', { title: host.services.get('tree.selection').current(), render() {}, defaultDock: 'right' });
}`;
const PREVIEW_SERVER = `export function registerServer(host) {
  host.routes.add('GET', '/frame', () => ({ frame: 1 }));
}`;

const good = {
  preview: {
    'plugin.json': manifest('preview', { dependencies: ['tree'], contributes: { panes: ['preview'], routes: [{ path: '/frame' }] } }),
    'index.mjs': PREVIEW,
    'server.mjs': PREVIEW_SERVER,
  },
  tree: { 'plugin.json': manifest('tree', { contributes: { panes: ['tree'], services: ['tree.selection'] } }), 'index.mjs': TREE },
  _template: { 'plugin.json': manifest('template'), 'index.mjs': 'export function register() {}' },
  'not-a-plugin': { 'notes.txt': 'no plugin.json here' },
};

test('fsSource discovers plugin folders, skips templates, and loads both halves', async (t) => {
  const root = await pluginsFolder(t, {
    ...good,
    'bad-json': { 'plugin.json': '{ nope', 'index.mjs': '' },
    'wrong-id': { 'plugin.json': manifest('something-else'), 'index.mjs': 'export function register() {}' },
    'no-entry': { 'plugin.json': manifest('no-entry') },
    crashes: { 'plugin.json': manifest('crashes'), 'index.mjs': 'throw new Error("top-level crash");' },
  });
  const source = fsSource(join(root, 'plugins'));
  const host = createHost();
  const loader = await bootPlugins({ host, source });
  assert.deepEqual(Object.fromEntries(loader.list().map((p) => [p.id, p.status])), {
    tree: 'active', preview: 'active', crashes: 'failed', 'no-entry': 'failed', 'bad-json': 'invalid', 'wrong-id': 'invalid',
  });
  assert.equal(host.panes.get('preview').title, 'MainActivity.kt');
  assert.match(loader.get('crashes').reason, /top-level crash/);
  assert.match(loader.get('bad-json').reason, /not valid JSON/);
  assert.equal(host.diagnostics.list({ level: 'warn' }).length, 0);

  const server = createServerHost();
  const serverLoader = await bootPlugins({ host: server, source });
  assert.equal(serverLoader.get('preview').status, 'active');
  assert.deepEqual((await server.routes.handle({ method: 'GET', path: '/preview/frame' })).body, { frame: 1 });

  assert.deepEqual(await fsSource(join(root, 'missing')).discover(), []);
});

test('compile-builtins emits a static manifest module that boots without discovery', async (t) => {
  const root = await pluginsFolder(t, good);
  const outFile = join(root, 'build', 'builtin-plugins.client.mjs');
  const { stdout } = await run(process.execPath, [CLI, '--plugins', join(root, 'plugins'), '--out', outFile]);
  assert.match(stdout, /2 built-in plugin\(s\).*tree, preview/);

  const { builtinPlugins } = await import(pathToFileURL(outFile).href);
  assert.deepEqual(builtinPlugins.map((p) => p.manifest.id), ['tree', 'preview'], 'in load order');
  assert.equal(typeof builtinPlugins[0].module.register, 'function');
  const host = createHost();
  const loader = await bootPlugins({ host, source: staticSource(builtinPlugins) });
  assert.deepEqual(loader.list().map((p) => [p.id, p.status, p.builtin]), [['tree', 'active', true], ['preview', 'active', true]]);
  assert.deepEqual(host.panes.list().map((p) => p.id), ['tree', 'preview']);

  const serverOut = join(root, 'build', 'builtin-plugins.server.mjs');
  const generated = await generateBuiltinManifest({ pluginsDir: join(root, 'plugins'), outFile: serverOut, side: 'server' });
  assert.match(generated.code, /import \* as p1 from "\.\.\/plugins\/preview\/server\.mjs";/);
  assert.equal(generated.code.includes('index.mjs'), false, 'the server bundle never imports client code');
  await writeFile(serverOut, generated.code);
  const serverHost = createServerHost();
  await bootPlugins({ host: serverHost, source: staticSource((await import(pathToFileURL(serverOut).href)).builtinPlugins) });
  assert.deepEqual(serverHost.routes.list().map((r) => r.id), ['GET /frame']);

  const without = await generateBuiltinManifest({ pluginsDir: join(root, 'plugins'), outFile, exclude: ['preview'] });
  assert.deepEqual(without.plugins, ['tree']);
});

test('compile-builtins refuses to ship a broken set', async (t) => {
  const root = await pluginsFolder(t, {
    orphan: { 'plugin.json': manifest('orphan', { dependencies: ['missing'] }), 'index.mjs': 'export function register() {}' },
    'bad-manifest': { 'plugin.json': { id: 'bad-manifest' }, 'index.mjs': '' },
  });
  const outFile = join(root, 'build', 'out.mjs');
  await assert.rejects(generateBuiltinManifest({ pluginsDir: join(root, 'plugins'), outFile }), /bad-manifest: .*"name"/s);
  await assert.rejects(generateBuiltinManifest({ pluginsDir: join(root, 'plugins'), outFile, exclude: ['bad-manifest'] }), /orphan: Needs plugin "missing"/);
  await assert.rejects(run(process.execPath, [CLI, '--plugins', join(root, 'plugins'), '--out', outFile]), (e) => e.code === 1 && /Cannot compile/.test(e.stderr));
  await assert.rejects(run(process.execPath, [CLI]), (e) => e.code === 2);
});
