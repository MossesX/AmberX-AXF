#!/usr/bin/env node
/* axf-check@1 {"id":"build-items","command":"node framework/spec/check-build-items.mjs","applies":["framework/cli/builds-store.mjs","framework/cli/build-items.mjs","apps/console-web/plugins/plan-studio-2/tree.mjs","services/axf-data/**","framework/spec/check-build-items.mjs"],"rules":[{"text":"The copy into the one build-item@1 table loses nothing: per-kind counts match and every field round-trips.","pattern":"framework/cli/build-items.mjs"},{"text":"In shadow mode the older stores stay the truth and every write is mirrored; verify reports zero drift before the cut.","pattern":"framework/cli/build-items.mjs"},{"text":"After the cut the builds store and Plan Studio 2.0 both read the table; Send to build is a status move on one row.","pattern":"apps/console-web/plugins/plan-studio-2/tree.mjs"},{"text":"One build store profile is active and every read is filtered by it; a write conflict on one row is detected; the way back to the older stores works.","pattern":"framework/cli/builds-store.mjs"}],"generates":[]} */
/**
 * The one table (build-item@1) end to end against a real axf-data (services/axf-data on a free port): the copy with
 * per-kind counts and a field-by-field round trip, shadow (older stores stay the truth, every write mirrored), verify
 * (zero drift), the cut, both readers on the table (builds store + Plan Studio 2.0), "Send to build" as a status move
 * on one row, build store profiles (one active, every read filtered by it), a write conflict on one row, and the way
 * back. Skipped with a note when Python or FastAPI is missing.
 *   node framework/spec/check-build-items.mjs
 */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
try { execFileSync('python3', ['-c', 'import fastapi, uvicorn, cryptography'], { stdio: 'ignore' }); }
catch { console.log('build-items: skipped (python3 with fastapi, uvicorn and cryptography is needed)'); process.exit(0); }

const dir = mkdtempSync(join(tmpdir(), 'build-items-'));
const port = await new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
writeFileSync(join(dir, 'tokens.json'), JSON.stringify({ tokens: [{ id: 'o', sub: 'svc:orchestrator', sha256: createHash('sha256').update('tok').digest('hex'), grants: { '*': ['admin'] } }] }));
const srv = spawn('python3', ['-m', 'uvicorn', 'main:app', '--port', String(port), '--log-level', 'warning'], { cwd: join(ROOT, 'services/axf-data'), env: { ...process.env, AXF_DATA_DIR: join(dir, 'axf-data'), AXF_DATA_TOKENS_FILE: join(dir, 'tokens.json'), AXF_DATA_DSN: '' }, stdio: ['ignore', 'inherit', 'inherit'] });
const url = `http://127.0.0.1:${port}`;
for (let i = 0; i < 100; i += 1) { try { if ((await fetch(`${url}/v1/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }

const treeDir = join(dir, 'plan-tree');
Object.assign(process.env, {
  AXF_ROOT: dir, AXF_STATE: join(dir, '.axf-console/state.json'), AXF_BUILDS_STORE: join(dir, '_claude/builds/store.json'),
  AXF_DATA_URL: url, AXF_DATA_TOKEN: 'tok', AXF_BUILDS_LIVE: '0', AXF_BUILD_PROFILE: 'all', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0',
  AXF_PLAN_TREE_DIR: treeDir, AXF_PLAN_TREE_TABLE: '1', AXF_PLAN_BUILDS_TTL: '0', AXF_BUILD_ITEMS_CACHE: join(dir, 'cache'),
});
for (const k of ['AXF_ORCH_FILE', 'AXF_PENDING_FILE', 'AXF_BUILD_STORE_PROFILE', 'AXF_BUILD_ITEMS_MODE', 'AXF_BUILD_ID', 'AXF_BUILD_STEP']) delete process.env[k];
mkdirSync(join(dir, '_claude/builds'), { recursive: true }); mkdirSync(treeDir, { recursive: true });
const H = { authorization: 'Bearer tok', connection: 'close' };
// uvicorn closes idle keep-alive sockets while this process sits in a synchronous child call: ask again once
const ask = async (u) => { try { return await fetch(u, { headers: H }); } catch { return fetch(u, { headers: H }); } };
const remote = async (key) => { const r = await ask(`${url}/v1/${key}`); return r.status === 200 ? r.json() : null; };
const keysUnder = async (prefix) => (await (await ask(`${url}/v1/builds?prefix=${encodeURIComponent(prefix)}`)).json()).items.map((i) => i.path).sort();

let n = 0;
const t = async (name, fn) => { try { await fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); srv.kill(); throw e; } };
const io = await import('../cli/builds-store.mjs');
const items = await import('../cli/build-items.mjs');
const files = await import('../core/data-files.mjs');
const { runTable } = await import('../cli/data-mode.mjs');
const P = await import('../core/build-pipeline.mjs');
const profiles = await import('../cli/profiles.mjs');
const tree = await import('../../apps/console-web/plugins/plan-studio-2/tree.mjs');  // axf-plugin:plan-studio-2
const store = files.remoteStore();
const treeFile = join(treeDir, 'tree.json');
const table = (cmd, extra = {}) => runTable({ cmd, tree: treeFile, store, ...extra });
const add = (id, extra = {}) => io.withStore((s) => { s.builds.push({ id, title: `Build ${id}`, status: 'pending', profile: 'all', priority: 'P1', origin: { said: `please build ${id}`, at: '2026-11-01', by: 'Brett', source: 'voice' }, notes: [{ at: '2026-11-01T00:00:00.000Z', text: `note of ${id}` }], steps: [{ id: 's1', title: 'one', text: 'do one', model: 'Opus' }, { id: 's2', title: 'two', text: 'do two', model: 'Fable' }], ...extra }); return s; }, { by: 'test', action: 'add' });
const ids = (s) => s.builds.map((b) => b.id).sort();
const plan = (title, extra = {}) => tree.api({ op: 'add', kind: 'plan', title, ...extra }).item;

try {
  await t('the row status is worked out from the record (plan → pending → queued → building → built → landed)', async () => {
    assert.deepEqual(P.STORE_FLOW, ['plan', 'pending', 'queued', 'building', 'built', 'landed']);
    assert.equal(P.storeStatusOf(null), 'plan');
    for (const [st, want] of [['pending', 'pending'], ['split', 'pending'], ['queued', 'queued'], ['running', 'building'], ['landing', 'building'], ['merging-main', 'building'], ['built', 'built'], ['landed', 'landed'], ['complete', 'landed'], ['failed', 'failed'], ['archived', 'archived'], ['who-knows', 'pending']]) assert.equal(P.storeStatusOf({ status: st }), want, st);
    assert.equal(P.storeMoveOk('plan', 'pending'), true); assert.equal(P.storeMoveOk('built', 'queued'), false); assert.equal(P.storeMoveOk('building', 'failed'), true);
    assert.deepEqual(P.storeProjection([{ status: 'queued' }, { status: 'pending' }, { status: 'running' }, { status: 'queued', deleted: true }], 'queue').length, 1);
    const long = 'x'.repeat(79); assert.ok(items.segOf(long).length <= 64 && items.segOf(long) !== long); assert.equal(items.segOf('plain-id'), 'plain-id');
  });

  let p1; let p2;
  await t('local: the older stores, nothing in the table', async () => {
    add('b1'); add('b2', { status: 'queued' }); add('b3', { status: 'archived', planRef: 'gone' });
    p1 = plan('Plan one', { priority: 'P1' }); tree.api({ op: 'add', kind: 'step', title: 'first step', parent: p1.id }); tree.api({ op: 'add', kind: 'note', title: 'a note', parent: p1.id });
    p2 = plan('Plan two'); const inner = plan('Plan inside two', { parent: p2.id }); tree.api({ op: 'add', kind: 'step', title: 'inner step', parent: inner.id });
    tree.api({ op: 'add', kind: 'section', title: 'Loose section' });
    assert.equal(items.mode(), 'local');
    assert.deepEqual(await keysUnder('items/'), []);
    const r = tree.planRows(); assert.equal(r.table, false); assert.equal(r.total, 3); assert.deepEqual(r.counts, { plan: 3 });
  });

  await t('shadow: every build and plan copied, counts per kind equal, every record equal field by field', async () => {
    const r = await table('shadow');
    assert.equal(r.ok, true, r.reason); assert.equal(r.mode, 'shadow'); assert.equal(r.profile, 'default');
    assert.deepEqual(r.counts, { source: { plans: 3, builds: 3 }, table: { plans: 3, builds: 3 } });
    assert.equal(r.driftTotal, 0);
    assert.equal(items.mode(), 'shadow');
    const row = await remote('builds/items/default/b-b1.json');
    assert.equal(row.$axf, 'build-item@1'); assert.equal(row.kind, 'build'); assert.equal(row.status, 'pending'); assert.equal(row.profile, 'default');
    const raw = JSON.parse(readFileSync(process.env.AXF_BUILDS_STORE, 'utf8')).builds.find((b) => b.id === 'b1');
    assert.deepEqual(row.build, raw, 'the record is kept whole');
    assert.equal(row.build.origin.said, 'please build b1'); assert.equal(row.build.steps.length, 2); assert.equal(row.priority, 'P1'); assert.equal(row.build.notes[0].text, 'note of b1');
    const prow = await remote(`builds/items/default/p-${p1.id}.json`);
    assert.equal(prow.kind, 'plan'); assert.equal(prow.status, 'plan'); assert.equal(prow.plan.nodes.length, 2); assert.equal(prow.title, 'Plan one');
    assert.equal((await remote('builds/items/_store/active.json')).profile, 'default');
  });

  await t('shadow: the older stores stay the truth and every write is mirrored (zero drift)', async () => {
    add('b4');
    io.withStore((s) => { s.builds.find((b) => b.id === 'b1').status = 'queued'; return s; }, { by: 'test', action: 'queue' });
    tree.api({ op: 'rename', id: p1.id, title: 'Plan one, renamed' }); plan('Plan three');
    assert.deepEqual(ids(JSON.parse(readFileSync(process.env.AXF_BUILDS_STORE, 'utf8'))), ['b1', 'b2', 'b3', 'b4'], 'the file is still written');
    assert.equal((await remote('builds/items/default/b-b1.json')).status, 'queued');
    const v = await table('verify');
    assert.equal(v.ok, true, JSON.stringify(v.drift)); assert.deepEqual(v.counts.table, { plans: 4, builds: 4 });
  });

  await t('verify finds a row that drifted, shadow repairs it, the cut is refused while it differs', async () => {
    const key = 'builds/items/default/b-b2.json'; const cur = files.callSync({ op: 'get', key });
    files.callSync({ op: 'put', key, data: { ...cur.data, build: { ...cur.data.build, title: 'tampered' } }, ifMatch: cur.etag });
    const v = await table('verify');
    assert.equal(v.ok, false); assert.deepEqual(v.drift, [{ kind: 'build', id: 'b2', fields: ['title'] }]);
    const c = await table('cutover'); assert.equal(c.ok, false); assert.equal(items.mode(), 'shadow');
    const r = await table('shadow'); assert.equal(r.ok, true); assert.equal(r.copy.written, 1);
  });

  let legacyAtCut = '';
  await t('cutover: zero drift, then the table is the store for both readers; the older store is sealed', async () => {
    const r = await table('cutover');
    assert.equal(r.ok, true, r.reason); assert.equal(items.mode(), 'cutover'); assert.equal(io.tableOn(), true); assert.equal(tree.onTable(), true);
    legacyAtCut = readFileSync(process.env.AXF_BUILDS_STORE, 'utf8');
    assert.equal(JSON.parse(legacyAtCut).storeVersion, io.STORE_VERSION + 1, 'a checkout from before the table refuses to write the older store');
    const treeAtCut = readFileSync(treeFile, 'utf8');
    add('b5');
    tree.api({ op: 'add', kind: 'step', title: 'added after the cut', parent: p2.id });
    const proj = JSON.parse(readFileSync(process.env.AXF_BUILDS_STORE, 'utf8'));
    assert.deepEqual(ids(proj), ['b1', 'b2', 'b3', 'b4', 'b5'], 'the older store is a projection of the table for readers that have not moved');
    assert.equal(proj.storeVersion, io.STORE_VERSION + 1, 'and stays sealed: only the projection writes it');
    assert.equal(readFileSync(treeFile, 'utf8'), treeAtCut, 'the tree file is not written any more');
    assert.deepEqual(ids(io.loadStore()), ['b1', 'b2', 'b3', 'b4', 'b5']);
    assert.equal(io.readBuild('b5').title, 'Build b5');
    assert.equal(tree.load().items.filter((i) => i.kind === 'plan').length, 4);
    assert.ok(tree.load().items.some((i) => i.title === 'added after the cut'));
    assert.equal((await remote('builds/items/default/_head.json')).head.rev, io.loadStore().rev);
    const month = new Date().toISOString().slice(0, 7);
    const j = await (await ask(`${url}/v1/builds/journal/${month}?since=0`)).json();
    assert.equal(j.entries.at(-1).entry.builds[0].id, 'b5', 'the journal line of a table write');
  });

  await t('status-driven projections: Pending, Queue and Building are filters over the rows', async () => {
    io.withStore((s) => { s.builds.find((b) => b.id === 'b4').status = 'running'; return s; }, { by: 'test', action: 'run' });
    const rows = items.snapshot().items.map((i) => i.data);
    assert.deepEqual(P.storeProjection(rows, 'queue').map((r) => r.id).sort(), ['b1', 'b2']);
    assert.deepEqual(P.storeProjection(rows, 'building').map((r) => r.id), ['b4']);
    assert.deepEqual(P.storeProjection(rows, 'pending').map((r) => r.id), ['b5']);
    assert.equal(io.queryBuilds({ status: 'queued' }).total, 2);
  });

  await t('send to build is a status move on the plan\'s own row, not a copy', async () => {
    const before = (await keysUnder('items/default/')).length;
    const r = tree.api({ op: 'build', id: p1.id, said: 'build plan one' }); // build-id@1: the build is the plan's own id
    assert.equal(r.build.id, p1.id); assert.equal(p1.id, 'plan-one', 'the plan got its id from the one maker');
    assert.equal(r.ok, true);
    const row = await remote(`builds/items/default/p-${p1.id}.json`);
    assert.equal(row.kind, 'build'); assert.equal(row.status, 'pending'); assert.equal(row.buildId, p1.id); assert.equal(row.planRef, p1.id);
    assert.equal(row.plan.item.id, p1.id, 'the plan is still on the row'); assert.equal(row.build.origin.said, 'build plan one');
    assert.equal(await remote(`builds/items/default/b-${p1.id}.json`), null, 'no second row');
    assert.equal((await keysUnder('items/default/')).length, before, 'the row count did not change');
    assert.equal(io.readBuild(p1.id).planRef, '', 'no second id is stored');
    assert.ok(tree.load().items.some((i) => i.id === p1.id), 'Plan Studio still lists it (locked, read from the same row)');
    // the build moves on: the same row, a later status
    io.setFlowStatus(p1.id, 'splitting', { by: 'test', why: 'the orchestrator took it' });
    assert.equal((await remote(`builds/items/default/p-${p1.id}.json`)).status, 'building');
    // Plan Studio reads plans as rows: the sent one is the same row with a later status
    const pr = tree.api({ op: 'rows', status: '' });
    assert.equal(pr.table, true); assert.deepEqual(pr.counts, { plan: 3, building: 1 });
    assert.deepEqual(tree.planRows({ status: 'building' }).rows.map((x) => [x.id, x.build]), [[p1.id, p1.id]]);
    assert.equal(tree.planRows().rows.length, 3, 'status plan = the plans not sent yet');
    const c = items.countsOf(items.snapshot().items.map((i) => i.data));
    assert.equal(c.sent, 1); assert.equal(c.plans, 4); assert.equal(c.builds, 6); assert.equal(c.rows, 9);
  });

  await t('a row somebody else changed between read and write: re-read, both changes kept; other rows are not touched', async () => {
    let raced = false;
    const etagB2 = (await remote('builds/items/default/b-b2.json?meta=1'));
    io.withStore((s) => {
      if (!raced) { raced = true; const key = 'builds/items/default/b-b1.json'; const cur = files.callSync({ op: 'get', key }); files.callSync({ op: 'put', key, data: { ...cur.data, build: { ...cur.data.build, fromMolly: 'yes' } }, ifMatch: cur.etag }); }
      s.builds.find((b) => b.id === 'b1').title = 'ticked here'; return s;
    }, { by: 'test', action: 'tick' });
    const b1 = io.readBuild('b1');
    assert.equal(b1.title, 'ticked here'); assert.equal(b1.fromMolly, 'yes');
    assert.equal(raced, true);
    assert.deepEqual(await remote('builds/items/default/b-b2.json?meta=1'), etagB2);
  });

  await t('build store profiles: one active, every read filtered by it, switched and back', async () => {
    const made = items.createProfile({ name: 'Fresh', by: 'test' });
    assert.equal(made.id, 'fresh'); assert.equal(made.active, false); assert.equal(made.rows, 0);
    assert.throws(() => items.createProfile({ name: 'fresh' }), /exists/);
    assert.throws(() => items.switchProfile('nope'), /no build store profile/);
    assert.deepEqual(items.switchProfile('Fresh', { by: 'test' }), { $axf: 'build-store-profiles@1', active: 'fresh', from: 'default', changed: true });
    items.switchProfile('default', { by: 'test' });
    // the command every surface runs (CLI, REST, MCP, the console action): the same switch, and the projection follows
    const said = profiles.storeAct({ action: 'switch', id: 'fresh', by: 'test' });
    assert.equal(said.active, 'fresh'); assert.equal(said.say, 'Build store switched to fresh (was default).'); assert.equal(said.projected, 0);
    assert.deepEqual(ids(JSON.parse(readFileSync(process.env.AXF_BUILDS_STORE, 'utf8'))), [], 'the older store key shows the active profile only');
    assert.deepEqual(ids(io.loadStore()), [], 'a fresh profile has no builds');
    assert.equal(tree.load().items.length, 0, 'and no plans');
    add('only-fresh');
    assert.deepEqual(await keysUnder('items/fresh/'), ['items/fresh/_head.json', 'items/fresh/b-only-fresh.json']);
    assert.equal(items.copyRows('default', 'fresh', { pick: (r) => r.status === 'queued' }), 4, 'two queued builds, the head and the tree row');
    assert.deepEqual(ids(io.loadStore()), ['b1', 'b2', 'only-fresh']);
    const list = items.listProfiles();
    assert.equal(list.active, 'fresh'); assert.deepEqual(list.profiles.map((p) => [p.id, p.active, p.builds]), [['default', false, 6], ['fresh', true, 3]]);
    process.env.AXF_BUILD_STORE_PROFILE = 'default';
    assert.equal(io.loadStore().builds.length, 6, 'one process can read another profile');
    delete process.env.AXF_BUILD_STORE_PROFILE;
    assert.equal(profiles.storeAct({ action: 'switch', id: 'default', by: 'test' }).projected, 6);
    assert.equal(JSON.parse(readFileSync(process.env.AXF_BUILDS_STORE, 'utf8')).builds.length, 6);
    assert.equal(profiles.storeAct({ action: 'list' }).profiles.find((p) => p.active).id, 'default');
    assert.equal(profiles.storeAct({ action: 'get', id: 'fresh' }).profile.builds, 3);
    assert.throws(() => profiles.storeAct({ action: 'switch', id: 'nowhere' }), /no build store profile/);
    assert.equal(profiles.storeAct({ action: 'create', name: 'Copy target' }).created, 'copy-target');
    const copied = profiles.storeAct({ action: 'copy', id: 'default', to: 'copy-target', statuses: ['queued'], plans: ['Plan two'] });
    assert.equal(copied.rows, 5, 'two queued builds, one plan by title, the head and the tree row');
    assert.equal(io.loadStore().builds.length, 6);
    assert.equal(io.readBuild('only-fresh'), null, 'the other profile\'s build is not read');
    const moved = items.renameProfile('fresh', 'scratch'); assert.equal(moved.to, 'scratch');
    assert.deepEqual(await keysUnder('items/fresh/'), []); assert.equal((await keysUnder('items/scratch/')).length >= 5, true);
  });

  await t('rollback: the rows go back to the older stores, checked, then local', async () => {
    const want = io.loadStore();
    const r = await table('rollback', { profile: 'default' });
    assert.equal(r.ok, true, `${r.reason} ${JSON.stringify(r.drift)}`); assert.equal(items.mode(), 'local'); assert.equal(io.tableOn(), false);
    const back = JSON.parse(readFileSync(process.env.AXF_BUILDS_STORE, 'utf8'));
    assert.deepEqual(ids(back), ids(want)); assert.equal(back.storeVersion, io.STORE_VERSION);
    assert.equal(back.builds.find((b) => b.id === 'b1').fromMolly, 'yes');
    const tr = JSON.parse(readFileSync(treeFile, 'utf8'));
    assert.ok(tr.items.some((i) => i.title === 'added after the cut'));
    assert.deepEqual(ids(io.loadStore()), ids(want));
    add('after-rollback');
    assert.ok(ids(JSON.parse(readFileSync(process.env.AXF_BUILDS_STORE, 'utf8'))).includes('after-rollback'));
  });

  await t('the same moves when the older store already lives on axf-data (builds/store.json cut over, as on the VPS)', async () => {
    // put the older store on axf-data and flip its key, the way builds-data.mjs cutover leaves it
    const legacy = JSON.parse(readFileSync(process.env.AXF_BUILDS_STORE, 'utf8'));
    files.callSync({ op: 'put', key: 'builds/store.json', data: legacy, create: true });
    const modeFile = join(dir, '.axf-console/data-store/mode.json');
    const doc = JSON.parse(readFileSync(modeFile, 'utf8'));
    doc.namespaces.builds = { ...(doc.namespaces.builds ?? { mode: 'local', since: new Date().toISOString(), cursor: 0, manifest: '', drift: 0, lastDriftAt: '' }) };
    doc.namespaces.builds.keys = { ...(doc.namespaces.builds.keys ?? {}), 'store.json': { mode: 'cutover', since: new Date().toISOString(), by: 'svc:cli' }, 'journal/': { mode: 'cutover', since: new Date().toISOString(), by: 'svc:cli' } };
    writeFileSync(modeFile, JSON.stringify(doc)); await new Promise((r) => setTimeout(r, 20));
    assert.equal(io.storeMode(), 'cutover'); assert.equal(io.tableOn(), false);
    const before = ids(io.loadStore());
    const sh = await table('shadow'); assert.equal(sh.ok, true, `${sh.reason} ${JSON.stringify(sh.drift)}`);
    add('remote-shadow');
    assert.equal((await table('verify')).ok, true);
    const cut = await table('cutover'); assert.equal(cut.ok, true, cut.reason);
    assert.equal((await remote('builds/store.json')).storeVersion, io.STORE_VERSION + 1, 'sealed on axf-data');
    add('remote-cut');
    assert.deepEqual(ids(io.loadStore()), [...before, 'remote-shadow', 'remote-cut'].sort());
    const proj = await remote('builds/store.json');
    assert.ok(ids(proj).includes('remote-cut'), 'the older key is patched with the build the table write changed');
    assert.equal(proj.rev, io.loadStore().rev); assert.equal(proj.storeVersion, io.STORE_VERSION + 1);
    assert.equal((await remote('builds/items/default/b-remote-cut.json')).status, 'pending');
    const back = await table('rollback', { profile: 'default' }); assert.equal(back.ok, true, `${back.reason} ${JSON.stringify(back.drift)}`);
    const after = await remote('builds/store.json');
    assert.equal(after.storeVersion, io.STORE_VERSION); assert.deepEqual(ids(after), [...before, 'remote-shadow', 'remote-cut'].sort());
    add('remote-after'); assert.ok(ids(await remote('builds/store.json')).includes('remote-after'), 'writes go to the older store again');
  });

  console.log(`build-items: ${n} checks passed`);
} finally { srv.kill(); rmSync(dir, { recursive: true, force: true }); }
