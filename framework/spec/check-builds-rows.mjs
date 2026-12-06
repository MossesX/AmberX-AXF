#!/usr/bin/env node
/* axf-check@1 {"id":"builds-rows","command":"node framework/spec/check-builds-rows.mjs","applies":["framework/cli/builds-store.mjs","framework/cli/data-call.mjs","apps/console-web/plugins/build-orchestrator/build-rows.mjs","services/axf-data/**","framework/spec/check-builds-rows.mjs"],"rules":[{"text":"On axf-data, readBuild, queryBuilds and pipelineSummary ask GET /v1/rows/builds for the rows they need and never read the whole store.","pattern":"framework/cli/builds-store.mjs"},{"text":"An axf-data from before the rows route falls back to the store's key, found out once and not asked again.","pattern":"framework/cli/builds-store.mjs"}],"generates":[]} */
/**
 * builds-store status reads are row queries (Nov 29 2026): on axf-data (cutover) readBuild, queryBuilds and
 * pipelineSummary ask GET /v1/rows/builds for the rows they need and never read the whole store; an axf-data from
 * before the route falls back to the store's key, found out once. Runs against a real axf-data (services/axf-data on a
 * free port) and counts every call the store makes. Skipped with a note when Python or FastAPI is missing.
 *   node framework/spec/check-builds-rows.mjs
 */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
try { execFileSync('python3', ['-c', 'import fastapi, uvicorn, cryptography'], { stdio: 'ignore' }); }
catch { console.log('builds-store row reads: skipped (python3 with fastapi, uvicorn and cryptography is needed)'); process.exit(0); }

const dir = mkdtempSync(join(tmpdir(), 'builds-rows-'));
const port = await new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
writeFileSync(join(dir, 'tokens.json'), JSON.stringify({ tokens: [{ id: 'o', sub: 'svc:orchestrator', sha256: createHash('sha256').update('tok').digest('hex'), grants: { '*': ['admin'] } }] }));
const srv = spawn('python3', ['-m', 'uvicorn', 'main:app', '--port', String(port), '--log-level', 'warning'], { cwd: join(ROOT, 'services/axf-data'), env: { ...process.env, AXF_DATA_DIR: join(dir, 'axf-data'), AXF_DATA_TOKENS_FILE: join(dir, 'tokens.json') }, stdio: ['ignore', 'inherit', 'inherit'] });
const url = `http://127.0.0.1:${port}`;
for (let i = 0; i < 100; i += 1) { try { if ((await fetch(`${url}/v1/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }

// every data call the store makes goes through this helper: it notes the call, then hands it to the real one. With
// AXF_ROWS_GONE=1 a row query is answered the way an axf-data from before the route answers it.
const log = join(dir, 'calls.jsonl');
const helper = join(dir, 'counting-call.mjs');
writeFileSync(helper, `import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
let input = ''; for await (const c of process.stdin) input += c;
const req = JSON.parse(input);
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ op: req.op, key: req.key ?? req.ns, id: req.id, fields: req.fields }) + '\\n');
if (req.op === 'rows' && process.env.AXF_ROWS_GONE === '1') { process.stdout.write(JSON.stringify({ ok: false, code: 'not_found', message: 'this axf-data has no row query (GET /v1/rows)', noRows: true }) + '\\n'); process.exit(0); }
const out = execFileSync(process.execPath, [${JSON.stringify(join(ROOT, 'framework/cli/data-call.mjs'))}], { input, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
process.stdout.write(out);
`);
Object.assign(process.env, {
  AXF_ROOT: dir, AXF_STATE: join(dir, '.axf-console/state.json'), AXF_BUILDS_STORE: join(dir, '_claude/builds/store.json'),
  AXF_DATA_URL: url, AXF_DATA_TOKEN: 'tok', AXF_BUILDS_LIVE: '0', AXF_BUILD_PROFILE: 'all', AXF_BUILD_HOOKS: 'off', AXF_DATA_CALL_SYNC: helper,
});
for (const k of ['AXF_ORCH_FILE', 'AXF_PENDING_FILE', 'AXF_BUILDS_ROWS', 'AXF_ROWS_GONE']) delete process.env[k];
mkdirSync(join(dir, '_claude/builds'), { recursive: true });
const modeFile = join(dir, '.axf-console/data-store/mode.json');
const setMode = (mode) => { mkdirSync(join(dir, '.axf-console/data-store'), { recursive: true }); writeFileSync(modeFile, JSON.stringify({ $axf: 'data-store-mode@1', mode: 'local', namespaces: { builds: { mode } } })); const t = new Date(Date.now() + Math.random() * 1e6); utimesSync(modeFile, t, t); };
const calls = () => { try { return readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const reset = () => writeFileSync(log, '');
const wholeReads = () => calls().filter((c) => c.op === 'get' && c.key === 'builds/store.json').length;
const rowReads = () => calls().filter((c) => c.op === 'rows').length;

let n = 0;
const t = async (name, fn) => { try { await fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); srv.kill(); throw e; } };
const io = await import('../cli/builds-store.mjs');
const STATUSES = ['pending', 'queued', 'running', 'pending', 'archived'];
const build = (i) => ({ id: `b${String(i).padStart(3, '0')}`, title: `Build ${i}`, status: STATUSES[i % STATUSES.length], profile: 'all', priority: 'normal', steps: [{ id: 's1', title: 'one', done: i % 2 === 0 }, { id: 's2', title: 'two', done: false }], notes: [{ text: `note ${i}`, at: '2026-11-29T00:00:00.000Z', by: 'test' }], ...(i % STATUSES.length === 2 ? { pipeline: { slot: `slot-${i}`, account: 'a1' } } : {}) });
const strip = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k === 'pipelineView' ? undefined : x)));

try {
  // 620 builds: the index takes two pages of 500, so paging is exercised
  setMode('shadow'); // shadow mirrors the store to axf-data, as the real cut-over did
  io.withStore((s) => { for (let i = 0; i < 620; i += 1) s.builds.push(build(i)); return s; }, { by: 'test', action: 'seed' });
  setMode('cutover');
  io.withStore((s) => { s.builds.push(build(620)); return s; }, { by: 'test', action: 'add' });
  assert.equal(io.storeMode(), 'cutover');
  process.env.AXF_BUILDS_ROWS = '0';
  const whole = { page: io.queryBuilds({ status: 'queued,running', limit: 20, offset: 40 }), all: io.queryBuilds({ limit: 7 }), sum: io.pipelineSummary(), one: io.readBuild('b042'), store: strip(io.loadStore()) };
  delete process.env.AXF_BUILDS_ROWS;

  await t('rowsOn: on axf-data the status reads are row queries', async () => { assert.equal(io.rowsOn(), true); });
  await t('readBuild: one row query, the build as the store holds it (steps and notes included), no whole-store read', async () => {
    reset();
    const b = io.readBuild('b042');
    assert.deepEqual(strip(b), strip(whole.one));
    assert.deepEqual(strip(b), whole.store.builds.find((x) => x.id === 'b042'));
    assert.equal(b.steps.length, 2); assert.equal(b.notes[0].text, 'note 42');
    assert.equal(wholeReads(), 0); assert.equal(rowReads(), 1);
    assert.deepEqual(calls()[0].id, ['b042']);
  });
  await t('readBuild: an unknown build is null, still without the store', async () => {
    reset();
    assert.equal(io.readBuild('nope'), null);
    assert.equal(wholeReads(), 0);
  });
  await t('the dispatcher (build-rows.mjs readBuild): a build by id, alias or pending id is row queries, never the store', async () => {
    io.withBuild('b007', (b) => { b.alias = 'seven-alias'; });
    const rowsMod = await import('../../apps/console-web/plugins/build-orchestrator/build-rows.mjs'); // axf-plugin:build-orchestrator
    reset();
    assert.equal(rowsMod.readBuild('b042').notes[0].text, 'note 42');
    assert.equal(rowReads(), 1);
    assert.equal(rowsMod.readBuild('seven-alias').id, 'b007');
    assert.equal(rowsMod.readBuild('no-such-build'), null);
    assert.equal(wholeReads(), 0);
    assert.equal(io.findBuildRow('seven-alias').alias, 'seven-alias');
    whole.store = (() => { process.env.AXF_BUILDS_ROWS = '0'; try { return strip(io.loadStore()); } finally { delete process.env.AXF_BUILDS_ROWS; } })();
    assert.deepEqual(strip(rowsMod.readBuild('seven-alias')), whole.store.builds.find((x) => x.id === 'b007'));
  });
  await t('queryBuilds: the same page, total, counts and order as the whole-store answer, from the index and one page of rows', async () => {
    reset();
    const got = io.queryBuilds({ status: 'queued,running', limit: 20, offset: 40 });
    const { rev: r1, ...a } = got; const { rev: r2, ...b } = whole.page;
    assert.deepEqual(a, b);
    assert.equal(got.items.length, 20); assert.ok(got.total > 200); assert.ok(Number.isInteger(r1) && r1 > 0);
    assert.equal(wholeReads(), 0);
    assert.equal(rowReads(), 3, 'two index pages (621 builds, 500 a page) and the page itself');
    const page = calls().at(-1);
    assert.equal(page.id.length, 20, 'only the 20 builds of the page are read in full');
  });
  await t('queryBuilds: no filter, a small page', async () => {
    reset();
    const { rev: _a, ...a } = io.queryBuilds({ limit: 7 }); const { rev: _b, ...b } = whole.all;
    assert.deepEqual(a, b);
    assert.equal(wholeReads(), 0);
  });
  await t('queryBuilds: rev moves when a build changes', async () => {
    const before = io.queryBuilds({ limit: 1 }).rev;
    io.withBuild('b001', (b) => { b.title = 'renamed'; });
    assert.ok(io.queryBuilds({ limit: 1 }).rev > before);
    assert.equal(io.readBuild('b001').title, 'renamed', 'the next row read sees the write');
    whole.sum = (() => { process.env.AXF_BUILDS_ROWS = '0'; try { return io.pipelineSummary(); } finally { delete process.env.AXF_BUILDS_ROWS; } })();
  });
  await t('pipelineSummary: counts, the queued and the running builds, without the store', async () => {
    reset();
    const got = io.pipelineSummary();
    const { rev: _a, at: at1, ...a } = got; const { rev: _b, at: at2, ...b } = whole.sum;
    assert.deepEqual(a, b);
    assert.ok(at1 && at1 <= at2, 'at is the newest build change (the store\'s own stamp is a head field no row carries)');
    assert.ok(got.running.length > 100 && got.running[0].slot.startsWith('slot-'));
    assert.equal(wholeReads(), 0);
  });
  await t('an axf-data without the row route: the store is read instead, and the route is not asked again', async () => {
    const fresh = await import(`../cli/builds-store.mjs?gone=${Date.now()}`);
    process.env.AXF_ROWS_GONE = '1';
    reset();
    const b = fresh.readBuild('b042');
    assert.deepEqual(strip(b), strip(whole.one));
    assert.equal(rowReads(), 1); assert.equal(wholeReads(), 1);
    const { rev: _a, ...a } = fresh.queryBuilds({ limit: 7 }); const { rev: _b, ...w } = whole.all;
    assert.deepEqual(a.total, w.total);
    assert.equal(rowReads(), 1, 'found out once: no second row query');
    assert.equal(fresh.rowsOn(), false);
    delete process.env.AXF_ROWS_GONE;
  });
  await t('AXF_BUILDS_ROWS=0 keeps the whole-store path', async () => {
    process.env.AXF_BUILDS_ROWS = '0'; reset();
    io.readBuild('b042');
    assert.equal(rowReads(), 0); assert.equal(wholeReads(), 1);
    delete process.env.AXF_BUILDS_ROWS;
  });
  await t('local mode never asks axf-data', async () => {
    setMode('local'); reset();
    assert.equal(io.rowsOn(), false);
    assert.equal(io.readBuild('b042').id, 'b042');
    assert.equal(calls().length, 0);
  });
  console.log(`builds-store row reads: ${n} checks passed`);
} finally { srv.kill(); rmSync(dir, { recursive: true, force: true }); }
