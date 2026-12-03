import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EXIT, main } from '../main.mjs';
import { startStubServer } from './stub-server.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'axf-android.mjs');

let server;
let home;

/** Run the CLI in-process against the stub. */
async function cli(args, { env = {}, stdin, url = server.url } = {}) {
  let stdout = '';
  let stderr = '';
  const code = await main(args, {
    stdout: { write: (t) => { stdout += t; } },
    stderr: { write: (t) => { stderr += t; } },
    env: { AXF_ANDROID_URL: url, AXF_ANDROID_HOME: home, ...env },
    readStdin: stdin === undefined ? undefined : () => stdin,
  });
  return { code, stdout, stderr, json: () => JSON.parse(stdout), error: () => JSON.parse(stderr).error };
}

const lastRequest = (method, pathPart) => server.requests.filter((r) => r.method === method && r.path.includes(pathPart)).at(-1);

before(async () => {
  server = await startStubServer();
});
after(async () => {
  await server.close();
});
beforeEach(() => {
  if (home) rmSync(home, { recursive: true, force: true });
  home = mkdtempSync(join(tmpdir(), 'axf-android-test-'));
  server.state.projects.clear();
  server.requests.length = 0;
});
after(() => rmSync(home, { recursive: true, force: true }));

describe('actions', () => {
  it('lists every action the server offers', async () => {
    const r = await cli(['actions']);
    assert.equal(r.code, EXIT.ok);
    assert.match(r.stdout, /^ACTION\s+TITLE\s+PARAMS/);
    assert.match(r.stdout, /wizard\.setBoilerplate\s+Pick a boilerplate\s+projectId=<string> boilerplate=<basic\|tabbed/);
    assert.match(r.stdout, /projects\.delete\s+Delete project \(destructive\)/);
    assert.match(r.stdout, /roll\.all .*\[seed=<integer>\]/);
  });

  it('prints the registry as JSON, with object-form params normalised', async () => {
    const r = await cli(['actions', '--json']);
    const list = r.json();
    assert.ok(Array.isArray(list));
    const nav = list.find((a) => a.id === 'shell.nav.set');
    assert.deepEqual(nav.params.map((p) => [p.name, p.type, p.required]), [['kind', 'string', true], ['labels', 'boolean', false], ['maxItems', 'integer', false]]);
    assert.equal(nav.plugin, 'shell');
  });

  it('filters by category and plugin on the server and by search text locally', async () => {
    const byCategory = (await cli(['actions', '--category', 'roll', '--json'])).json();
    assert.deepEqual(byCategory.map((a) => a.id), ['roll.all']);
    assert.equal(lastRequest('GET', '/api/actions').query.category, 'roll');

    const byPlugin = (await cli(['actions', '--plugin', 'wizard', '-j'])).json();
    assert.deepEqual(byPlugin.map((a) => a.id), ['wizard.setBoilerplate', 'features.add']);

    const bySearch = (await cli(['actions', '--search', 'surprise', '--json'])).json();
    assert.deepEqual(bySearch.map((a) => a.id), ['roll.all'], 'voice phrases are searched too');

    const none = await cli(['actions', '--search', 'zzz']);
    assert.match(none.stdout, /No actions match/);
  });

  it('describes one action with its params and a ready-to-run example', async () => {
    const r = await cli(['actions', 'show', 'wizard.setBoilerplate']);
    assert.equal(r.code, EXIT.ok);
    assert.match(r.stdout, /wizard\.setBoilerplate {2}Pick a boilerplate/);
    assert.match(r.stdout, /boilerplate\s+basic\|tabbed\|drawer\|chat\|map\|media\|dashboard\s+yes/);
    assert.match(r.stdout, /Run: axf-android run wizard\.setBoilerplate --param projectId=<string> --param boilerplate=basic/);
    assert.match((await cli(['actions', 'show', 'projects.delete'])).stdout, /Destructive: needs --yes/);
  });

  it('suggests close ids for an unknown action', async () => {
    const r = await cli(['actions', 'show', 'roll.everything']);
    assert.equal(r.code, EXIT.failed);
    assert.match(r.stderr, /There is no action "roll\.everything"\. Did you mean: roll\.all\?/);
  });
});

describe('run', () => {
  it('runs an action, converting --param text to the declared types', async () => {
    const created = (await cli(['projects', 'create', 'Trail Mix', '--json'])).json();
    const r = await cli(['run', 'roll.all', '--param', 'seed=7', '--param', 'locks=theme.font,shell.nav', '--param', 'wildness=0.9', '--json']);
    assert.equal(r.code, EXIT.ok);
    assert.deepEqual(r.json(), { rolled: ['theme.colors'], seed: 7, wildness: 0.9 });
    assert.deepEqual(lastRequest('POST', '/api/actions/roll.all').body, {
      params: { seed: 7, locks: ['theme.font', 'shell.nav'], wildness: 0.9, projectId: created.project.id },
      projectId: created.project.id,
    });
  });

  it('accepts --name value shorthand, raw JSON with := and a whole --params object', async () => {
    const a = await cli(['run', 'projects.create', '--name', 'Carnival', '--theme-mode', 'full-changer', '--param', 'features:=[{"id":"gps-tracker"}]', '--json']);
    assert.equal(a.code, EXIT.ok, a.stderr);
    assert.equal(a.json().project.name, 'Carnival');
    assert.deepEqual(lastRequest('POST', '/api/actions/projects.create').body.params, { name: 'Carnival', themeMode: 'full-changer', features: [{ id: 'gps-tracker' }] });

    const b = await cli(['run', 'projects.create', '--params', '{"name":"Second","boilerplate":"tabbed"}', '-p', 'boilerplate=drawer', '--json']);
    assert.equal(b.json().project.boilerplate, 'drawer', '--param wins over --params');

    const c = await cli(['run', 'projects.create', '--params', '-', '--json'], { stdin: '{"name":"From stdin"}' });
    assert.equal(c.json().project.name, 'From stdin');
  });

  it('reads a param value from a file and builds nested values with dots', async () => {
    const id = (await cli(['projects', 'create', 'Files', '--json'])).json().project.id;
    const file = join(home, 'Main.kt');
    writeFileSync(file, 'fun main() = Unit\n');
    const w = await cli(['run', 'editor.writeFile', '-p', 'path=app/Main.kt', '-p', `content=@${file}`, '--json']);
    assert.deepEqual(w.json(), { path: 'app/Main.kt', bytes: 18, override: true });

    await cli(['run', 'features.add', '-p', 'feature=chat', '-p', 'config.encrypted=true', '-p', 'config.rooms.max=12', '--json']);
    assert.deepEqual(lastRequest('POST', '/api/actions/features.add').body.params, { feature: 'chat', config: { encrypted: true, rooms: { max: 12 } }, projectId: id });

    const any = await cli(['run', 'ai.edit.preview', '-p', 'prompt=add a map', '-p', 'options={"model":"stub"}', '--json']);
    assert.deepEqual(any.json().changeSet.options, { model: 'stub' }, 'an "any" param is JSON when it parses');
  });

  it('sends the current project as context to actions that do not declare projectId', async () => {
    const id = (await cli(['projects', 'create', 'Nav', '--json'])).json().project.id;
    const r = await cli(['run', 'shell.nav.set', '--kind', 'rail', '--labels', 'false', '--json']);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.deepEqual(lastRequest('POST', '/api/actions/shell.nav.set').body, { params: { kind: 'rail', labels: false }, projectId: id });
    assert.deepEqual(server.state.get(id).project.shell.nav, { kind: 'rail', labels: false });

    await cli(['projects', 'create', 'Other', '--no-save']);
    const other = [...server.state.projects.keys()].at(-1);
    await cli(['run', 'shell.nav.set', '--kind', 'tabs', '--project', other]);
    assert.equal(server.state.get(other).project.shell.nav.kind, 'tabs', '--project overrides the remembered one');
    await cli(['run', 'shell.nav.set', '--kind', 'drawer'], { env: { AXF_ANDROID_PROJECT: other } });
    assert.equal(server.state.get(other).project.shell.nav.kind, 'drawer', 'so does AXF_ANDROID_PROJECT');
  });

  it('refuses a destructive action without --yes and never calls the server', async () => {
    const id = (await cli(['projects', 'create', 'Keep me', '--json'])).json().project.id;
    const no = await cli(['run', 'projects.delete']);
    assert.equal(no.code, EXIT.usage);
    assert.match(no.stderr, /destructive\. Run it again with --yes/);
    assert.equal(lastRequest('POST', '/api/actions/projects.delete'), undefined);
    assert.ok(server.state.projects.has(id));

    const yes = await cli(['run', 'projects.delete', '--yes', '--json']);
    assert.deepEqual(yes.json(), { id, deleted: true });
  });

  it('prints text results as text and reports "Done." for empty ones', async () => {
    assert.equal((await cli(['run', 'app.about'])).stdout, 'Android Builder stub\n');
    assert.equal((await cli(['run', 'app.about', '--json'])).stdout, '"Android Builder stub"\n');
    server.addAction({ id: 'app.noop', title: 'Nothing', run: () => undefined });
    assert.equal((await cli(['run', 'app.noop'])).stdout, 'Done.\n');
    assert.equal((await cli(['run', 'app.noop', '--json'])).stdout, 'null\n');
    server.removeAction('app.noop');
  });

  it('picks up an action registered after start with no client change', async () => {
    server.addAction({ id: 'snapshots.save', title: 'Save a snapshot', plugin: 'snapshots', params: { label: 'string', pinned: 'boolean' }, run: (p) => ({ snapshot: p }) });
    const r = await cli(['run', 'snapshots.save', '--label', 'before roll', '--pinned', '--json']);
    assert.deepEqual(r.json(), { snapshot: { label: 'before roll', pinned: true } });
    server.removeAction('snapshots.save');
  });

  it('reports usage errors before calling the action', async () => {
    const bad = await cli(['run', 'roll.all', '-p', 'seed=lots']);
    assert.equal(bad.code, EXIT.usage);
    assert.match(bad.stderr, /Param "seed" must be an integer, got "lots"/);
    assert.equal(lastRequest('POST', '/api/actions/roll.all'), undefined);

    const unknown = await cli(['run', 'roll.all', '--sead', '3']);
    assert.equal(unknown.code, EXIT.usage);
    assert.match(unknown.stderr, /Unknown option --sead\. This action takes: projectId, seed, locks, wildness/);

    assert.equal((await cli(['run'])).code, EXIT.usage);
    assert.equal((await cli(['run', 'roll.all', '-p', 'noequals'])).code, EXIT.usage);
    assert.equal((await cli(['run', 'roll.all', '--params', '[1]'])).code, EXIT.usage);
    assert.equal((await cli(['run', 'features.add', '-p', '__proto__.x=1'])).code, EXIT.usage);
  });

  it('passes server errors through with their code, in text and in JSON', async () => {
    const text = await cli(['run', 'wizard.setBoilerplate', '-p', 'projectId=nope', '-p', 'boilerplate=castle']);
    assert.equal(text.code, EXIT.failed);
    assert.match(text.stderr, /axf-android: Action "wizard\.setBoilerplate": param "boilerplate" must be one of basic, tabbed/);
    assert.equal(text.stdout, '');

    const json = await cli(['run', 'wizard.setBoilerplate', '-p', 'boilerplate=tabbed', '--json']);
    assert.equal(json.code, EXIT.failed);
    assert.equal(json.stdout, '');
    assert.deepEqual(json.error(), { code: 'invalid_params', message: 'Action "wizard.setBoilerplate" needs param "projectId"', status: 400, param: 'projectId' });

    const crash = await cli(['run', 'app.crash', '--json']);
    assert.equal(crash.error().code, 'internal_error');
    assert.doesNotMatch(crash.stderr, /boom/);
  });
});

describe('projects', () => {
  it('creates a project over the projects API and makes it current', async () => {
    const r = await cli(['projects', 'create', 'Family', 'Tracker', '--boilerplate', 'map', '--template', 'aurora', '--package', 'com.axf.family', '--theme-mode', 'full-changer', '--feature', 'group-chat', '--feature', 'gps-tracker:={"intervalSec":30}']);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(r.stdout, /Created Family Tracker \(family-tracker-\d+\): boilerplate map, template aurora, 2 features, rev 1\nIt is now the current project\./);
    assert.deepEqual(lastRequest('POST', '/api/projects').body, {
      name: 'Family Tracker', boilerplate: 'map', template: 'aurora', packageName: 'com.axf.family', themeMode: 'full-changer',
      features: [{ id: 'group-chat' }, { id: 'gps-tracker', config: { intervalSec: 30 } }],
    });
    const current = (await cli(['projects', 'current', '--json'])).json();
    assert.match(current.currentProject, /^family-tracker-/);
  });

  it('creates from a whole document', async () => {
    const r = await cli(['projects', 'create', '--doc', '-', '--json'], { stdin: JSON.stringify({ name: 'Imported', boilerplate: 'dashboard', shell: { nav: { kind: 'rail' } } }) });
    assert.equal(r.json().project.shell.nav.kind, 'rail');
    assert.equal((await cli(['projects', 'create'])).code, EXIT.usage);
  });

  it('lists projects and marks the current one', async () => {
    assert.match((await cli(['projects', 'list'])).stdout, /No projects yet/);
    await cli(['projects', 'create', 'One']);
    await cli(['projects', 'create', 'Two', '--boilerplate', 'tabbed']);
    const r = await cli(['projects']);
    assert.match(r.stdout, /ID\s+NAME\s+BOILERPLATE\s+TEMPLATE\s+FEATURES\s+REV\s+UPDATED/);
    assert.match(r.stdout, /\n {2}one-\d+\s+One\s+basic/);
    assert.match(r.stdout, /\n\* two-\d+\s+Two\s+tabbed\s+0\s+1\s+2026-12-03 10:00:00/);
    const json = (await cli(['projects', 'list', '--json', '--compact']));
    assert.equal(json.stdout.trim().split('\n').length, 1);
    assert.equal(json.json().projects.length, 2);
  });

  it('opens, shows, patches, duplicates and deletes', async () => {
    const a = (await cli(['projects', 'create', 'Alpha', '--json'])).json().project.id;
    const b = (await cli(['projects', 'create', 'Beta', '--json'])).json().project.id;

    const opened = await cli(['projects', 'open', a]);
    assert.match(opened.stdout, /^Opened Alpha/);
    assert.equal((await cli(['projects', 'current'])).stdout.trim(), a);
    assert.equal((await cli(['projects', 'show', '--json'])).json().project.id, a);
    assert.equal((await cli(['projects', 'show', b, '--json'])).json().project.id, b);

    const patched = await cli(['projects', 'patch', '--name', 'Alpha 2', '-p', 'shell.nav.kind=drawer', '-p', 'template:=null', '--rev', '1', '--json']);
    assert.equal(patched.code, EXIT.ok, patched.stderr);
    assert.equal(patched.json().rev, 2);
    const patch = lastRequest('PATCH', `/api/projects/${a}`);
    assert.deepEqual(patch.body, { shell: { nav: { kind: 'drawer' } }, template: null, name: 'Alpha 2' });
    assert.equal(patch.headers['if-match'], '"1"');

    const stale = await cli(['projects', 'patch', '--name', 'Late', '--rev', '1', '--json']);
    assert.equal(stale.code, EXIT.failed);
    assert.deepEqual(stale.error(), { code: 'conflict', message: `Project "${a}" has changed (now at rev 2)`, status: 409, rev: 2 });
    assert.equal((await cli(['projects', 'patch'])).code, EXIT.usage);

    const copy = (await cli(['projects', 'duplicate', '--name', 'Alpha copy', '--json'])).json();
    assert.equal(copy.project.name, 'Alpha copy');
    assert.notEqual(copy.project.id, a);

    const refused = await cli(['projects', 'delete', a]);
    assert.equal(refused.code, EXIT.usage);
    assert.ok(server.state.projects.has(a));
    const gone = await cli(['projects', 'delete', a, '--yes']);
    assert.equal(gone.stdout, `Deleted project ${a}\n`);
    assert.equal((await cli(['projects', 'current', '--json'])).json().currentProject, null, 'deleting the current project forgets it');

    const missing = await cli(['projects', 'open', 'ghost']);
    assert.equal(missing.code, EXIT.failed);
    assert.match(missing.stderr, /There is no project "ghost"/);
  });

  it('keeps a current project per server and forgets it on close', async () => {
    const id = (await cli(['projects', 'create', 'Here', '--json'])).json().project.id;
    assert.equal((await cli(['projects', 'current', '--json'], { url: 'http://127.0.0.1:1' })).json().currentProject, null);
    assert.equal((await cli(['projects', 'current', '--json'])).json().currentProject, id);
    await cli(['projects', 'close']);
    assert.equal((await cli(['projects', 'current', '--json'])).json().currentProject, null);
    const r = await cli(['projects', 'show']);
    assert.equal(r.code, EXIT.usage);
    assert.match(r.stderr, /Which project\?/);
  });

  it('generates and builds through whatever action the registry has for it', async () => {
    const id = (await cli(['projects', 'create', 'Ship it', '--json'])).json().project.id;
    const gen = await cli(['projects', 'generate', '--clean', '--json']);
    assert.equal(gen.code, EXIT.ok, gen.stderr);
    assert.deepEqual(gen.json(), { projectId: id, files: 42, clean: true });

    const build = await cli(['projects', 'build', id, '-p', 'variant=release']);
    assert.match(build.stdout, new RegExp(`^Build the APK \\(build\\.apk\\) for project ${id}\\n`));
    assert.match(build.stdout, /"apk": "\/api\/plugins\/build\/.*app-release\.apk"/);

    // Registry changes below happen on a server of their own.
    const other = await startStubServer();
    try {
      const pid = other.state.create({ name: 'Elsewhere' }).project.id;
      const on = (args) => cli([...args, '--project', pid], { url: other.url });
      other.addAction({ id: 'cloud.build', title: 'Cloud build', params: { projectId: 'string' }, run: () => ({ cloud: true }) });
      assert.deepEqual((await on(['projects', 'build', '--action', 'cloud.build', '--json'])).json(), { cloud: true });
      assert.equal((await on(['projects', 'build', '--json'])).json().variant, 'debug', 'the usual id wins over look-alikes');
      other.removeAction('build.apk');
      other.addAction({ id: 'local.build', title: 'Local build', run: () => null });
      const ambiguous = await on(['projects', 'build', '--json']);
      assert.equal(ambiguous.code, EXIT.failed);
      assert.deepEqual(ambiguous.error().candidates, ['cloud.build', 'local.build']);
      other.removeAction('cloud.build');
      other.removeAction('local.build');
      const none = await on(['projects', 'build']);
      assert.match(none.stderr, /This server has no action to build a project/);
      assert.equal((await on(['projects', 'build', '--action', 'nope.build'])).code, EXIT.failed);
    } finally {
      await other.close();
    }
  });
});

describe('connection', () => {
  it('reports the server status', async () => {
    const r = await cli(['status', '--json']);
    assert.deepEqual(r.json(), { url: server.url, ok: true, actions: 14, projects: 0, currentProject: null });
  });

  it('sends the token as a bearer header and explains a refusal', async () => {
    const locked = await startStubServer({ tokens: { 'secret-token-0123456789': 'brett' } });
    try {
      const denied = await cli(['actions'], { url: locked.url });
      assert.equal(denied.code, EXIT.failed);
      assert.match(denied.stderr, /Sign in to use the Android Builder/);
      const ok = await cli(['actions', '--json'], { url: locked.url, env: { AXF_ANDROID_TOKEN: 'secret-token-0123456789' } });
      assert.equal(ok.code, EXIT.ok);
      assert.equal(locked.requests.at(-1).headers.authorization, 'Bearer secret-token-0123456789');
      const flag = await cli(['status', '--token', 'secret-token-0123456789', '--url', `${locked.url}/api/`]);
      assert.equal(flag.code, EXIT.ok, '--url may include a trailing /api/');
    } finally {
      await locked.close();
    }
  });

  it('exits 3 when the server cannot be reached', async () => {
    const r = await cli(['actions', '--json'], { url: 'http://127.0.0.1:1' });
    assert.equal(r.code, EXIT.unreachable);
    assert.equal(r.error().code, 'unreachable');
    assert.match(r.error().message, /Cannot reach the Android Builder server at http:\/\/127\.0\.0\.1:1/);
  });

  it('rejects a bad address, a bad timeout and unknown commands as usage errors', async () => {
    assert.equal((await cli(['actions'], { url: 'ftp://x' })).code, EXIT.usage);
    assert.equal((await cli(['actions', '--timeout', 'soon'])).code, EXIT.usage);
    assert.equal((await cli(['frobnicate'])).code, EXIT.usage);
    assert.equal((await cli(['projects', 'frobnicate'])).code, EXIT.usage);
    assert.equal((await cli(['actions', '--bogus'])).code, EXIT.usage);
    assert.equal((await cli([])).code, EXIT.usage);
  });

  it('prints help and version without a server', async () => {
    const help = await cli(['--help'], { url: 'http://127.0.0.1:1' });
    assert.equal(help.code, EXIT.ok);
    assert.match(help.stdout, /axf-android run <actionId>|run <actionId> \[--param k=v/);
    assert.match((await cli(['version'])).stdout, /^\d+\.\d+\.\d+\n$/);
  });

  it('works as an installed command', async () => {
    const { stdout } = await new Promise((resolve, reject) => {
      execFile(process.execPath, [BIN, 'run', 'app.about', '--json'], { env: { ...process.env, AXF_ANDROID_URL: server.url, AXF_ANDROID_HOME: home } }, (err, out, errOut) => (err ? reject(new Error(errOut || err.message)) : resolve({ stdout: out })));
    });
    assert.equal(stdout, '"Android Builder stub"\n');
  });
});
