#!/usr/bin/env node
/* axf-check@1 {"id":"build-id","command":"node framework/spec/check-build-id.mjs","applies":["framework/core/build-id.mjs","framework/cli/build-id.mjs","framework/plan/builds-store-core.mjs","framework/plan/pending-core.mjs","framework/schemas/build-id.json","framework/spec/BUILD-ID.md","deploy/build-id/**","framework/spec/check-build-id.mjs"],"rules":[{"text":"A build id matches ^[a-z0-9][a-z0-9-]{0,39}$: at most 40 characters, the pattern the vps tools accept.","pattern":"framework/core/build-id.mjs"},{"text":"A collision gets a -2, -3 suffix and still fits 40 characters; legacy long or dotted ids get a valid alias that collides with nothing.","pattern":"framework/core/build-id.mjs"},{"text":"The builds store and the pending list never make an id: a record without one is refused, the same id twice is refused, findBuild answers to the alias.","pattern":"framework/plan/builds-store-core.mjs"},{"text":"gateBuildId refuses a missing id, a bad format, one not made by Plan Studio and a repeat; nothing is invented.","pattern":"framework/core/build-id.mjs"},{"text":"framework/schemas/build-id.json is current with the module.","pattern":"framework/schemas/build-id.json"}],"generates":[{"command":"node framework/cli/axf.mjs schemas","outputs":["framework/schemas/build-id.json"]}]} */
// build-id@1 — internal build names are at most 40 characters (vps.build_start / build_land / build_stop / build_clean
// accept only ^[a-z0-9][a-z0-9-]{0,39}$). Pure core and the framework stores' id makers; the orchestrator's own id
// makers and CLIs are checked by the plugin (its build-id.test.mjs).
//   node framework/spec/check-build-id.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as id from '../core/build-id.mjs';
import * as store from '../plan/builds-store-core.mjs';
import * as pending from '../plan/pending-core.mjs';

let n = 0; const t = (name, fn) => { try { fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };
const RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const LONG = 'One to-do notes and tasks plugin in the console, take it out of AmberX';
const TITLES = [
  LONG, 'axhub-raise-per-project-memory-file-cap-from-500-to-750', 'Internal build names: 40 characters max', 'x', '', '   ', '!!!',
  'Ünïcödé títle with àccents and a very long tail that goes on and on and on', 'a-'.repeat(60), 'supercalifragilisticexpialidocious-antidisestablishmentarianism',
  'The the the the the the the the the the the the the the the', '--leading and trailing dashes--', 'UPPER CASE 123 456 789 000 111 222 333 444',
  'Fix PR #557: professional skins (light & dark) — every skin ships both', 'x.android.modules', '0123456789012345678901234567890123456789012345',
];

t('pattern: the shared RE is the vps tools\' pattern', () => { assert.equal(String(id.BUILD_ID_RE), String(RE)); assert.equal(id.BUILD_ID_MAX, 40); });
t('shortBuildId: every title gives a valid name', () => { for (const s of TITLES) assert.match(id.shortBuildId(s), RE, JSON.stringify(s)); });
t('shortBuildId: random titles always give a valid name', () => {
  const chars = 'abcdefghijklmnopqrstuvwxyz ABC-_.:/0123456789éü  ';
  let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let i = 0; i < 2000; i++) { const len = Math.floor(rnd() * 160); let s = ''; for (let k = 0; k < len; k++) s += chars[Math.floor(rnd() * chars.length)]; assert.match(id.shortBuildId(s), RE, JSON.stringify(s)); }
});
t('shortBuildId: short titles are the plain slug; long ones keep key words and cut at a dash', () => {
  assert.equal(id.shortBuildId('Internal build names: 40 characters max'), 'internal-build-names-40-characters-max');
  assert.equal(id.shortBuildId(LONG), 'one-to-do-notes-tasks-plugin-console');
  assert.equal(id.shortBuildId('axhub-raise-per-project-memory-file-cap-from-500-to-750'), 'axhub-raise-per-project-memory-file-cap');
  assert.equal(id.shortBuildId('The the the the'), 'the-the-the-the', 'filler is dropped only when the slug is too long');
  assert.equal(id.shortBuildId('0123456789012345678901234567890123456789012345'), '0123456789012345678901234567890123456789', 'one word over 40 is cut mid-word');
  assert.equal(id.shortBuildId(''), 'build'); assert.equal(id.shortBuildId('!!!'), 'build');
});
t('uniqueBuildId: a collision gets -2, -3 and still fits 40', () => {
  const taken = new Set();
  const a = id.uniqueBuildId(LONG, taken); taken.add(a);
  const b = id.uniqueBuildId(`${LONG} again`, taken); taken.add(b);
  const c = id.uniqueBuildId(LONG, taken); taken.add(c);
  assert.equal(a, 'one-to-do-notes-tasks-plugin-console'); assert.equal(b, 'one-to-do-notes-tasks-plugin-console-2'); assert.equal(c, 'one-to-do-notes-tasks-plugin-console-3');
  const full = 'aaaa-bbbb-cccc-dddd-eeee-ffff-gggg-hhhh';
  const d = id.uniqueBuildId(full, new Set([full])); assert.match(d, RE); assert.ok(d.endsWith('-2')); assert.ok(d.length <= 40);
  const many = new Set(); for (let i = 0; i < 150; i++) { const x = id.uniqueBuildId(full, many); assert.match(x, RE); assert.ok(!many.has(x)); many.add(x); }
  assert.equal(id.uniqueBuildId('alpha', (x) => x === 'alpha'), 'alpha-2', 'a predicate works as `taken`');
});
t('planAliases: long and dotted ids get a valid alias that collides with nothing', () => {
  const builds = [{ id: 'one-to-do-notes-tasks-plugin-console' }, { id: 'one-to-do-notes-and-tasks-plugin-in-the-console-take-it-out-of-amberx' }, { id: 'x.android.modules' }, { id: 'ok-id' }, { id: 'had-one-already-but-it-is-a-very-long-identifier-now', alias: 'had-one' }];
  const p = id.planAliases(builds);
  assert.deepEqual(p.map((x) => x.id), ['one-to-do-notes-and-tasks-plugin-in-the-console-take-it-out-of-amberx', 'x.android.modules']);
  assert.equal(p[0].alias, 'one-to-do-notes-tasks-plugin-console-2'); assert.equal(p[1].alias, 'x-android-modules');
  for (const x of p) assert.match(x.alias, RE);
});

// ---------------- the stores' id makers
t('builds store: normBuild never makes an id (a record without one is refused); the title is kept whole; alias kept only when valid', () => {
  assert.throws(() => store.normBuild({ title: LONG }), (e) => e.code === 'no_build_id'); assert.equal(store.newBuildId, undefined);
  const b = store.normBuild({ id: id.makeBuildId({ title: LONG }).id, title: LONG }); assert.match(b.id, RE); assert.equal(b.title, LONG);
  assert.equal(store.normBuild({ id: 'a-very-long-old-identifier-made-before-the-forty-character-rule', alias: 'old-id', title: 't' }).alias, 'old-id');
  assert.equal(store.normBuild({ id: 'x', alias: 'Not Valid!', title: 't' }).alias, undefined);
  assert.equal(store.normBuild({ id: 'same', alias: 'same', title: 't' }).alias, undefined, 'an alias equal to the id is dropped');
});
t('builds store: findBuild answers to the alias', () => {
  const s = store.normalizeStore({ builds: [{ id: 'one-to-do-notes-and-tasks-plugin-in-the-console-take-it-out-of-amberx', alias: 'one-to-do-notes-tasks-plugin-console', title: LONG }] });
  assert.equal(store.findBuild(s, 'one-to-do-notes-tasks-plugin-console')?.title, LONG);
  assert.equal(store.findBuild(s, 'one-to-do-notes-and-tasks-plugin-in-the-console-take-it-out-of-amberx')?.title, LONG);
});
t('pending list: add takes the build ID as given and fails without one; the same id twice is refused; an item without an id is dropped on read', () => {
  assert.throws(() => pending.apply(pending.normalizeState({ items: [] }), { action: 'add', title: LONG }), (e) => e.code === 'no_build_id');
  assert.throws(() => pending.apply(pending.normalizeState({ items: [] }), { action: 'add', id: 'Not_An_Id', title: LONG }), (e) => e.code === 'no_build_id');
  const one = pending.apply(pending.normalizeState({ items: [] }), { action: 'add', id: 'from-plan-studio', title: LONG });
  assert.equal(one.item.id, 'from-plan-studio'); assert.equal(one.item.title, LONG);
  assert.throws(() => pending.apply(one.state, { action: 'add', id: 'from-plan-studio', title: LONG }), /already on the pending list/);
  assert.deepEqual(pending.normalizeState({ items: [{ title: 'no id' }, { id: 'kept', title: 'k' }] }).items.map((i) => i.id), ['kept']);
});

// ---- one build ID made on the VPS (framework/spec/BUILD-ID.md): the maker, provenance, the gate
t('schema file: framework/schemas/build-id.json is current (node framework/cli/axf.mjs schemas)', () => {
  const file = JSON.parse(readFileSync(new URL('../schemas/build-id.json', import.meta.url), 'utf8'));
  assert.deepEqual(file, JSON.parse(JSON.stringify(id.jsonSchema())));
});
t('makeBuildId: a valid id, never a taken one, with a plan-studio provenance record', () => {
  const a = id.makeBuildId({ title: LONG, via: 'button', by: 'Brett', at: '2026-11-30T00:00:00.000Z', host: 'vps' });
  assert.match(a.id, RE); assert.equal(a.record.$axf, 'build-id-record@1'); assert.equal(a.record.origin, 'plan-studio'); assert.equal(a.record.plan, a.id); assert.equal(a.record.via, 'button');
  const b = id.makeBuildId({ title: LONG, taken: new Set([a.id]) });
  assert.equal(b.id, `${a.id}-2`); assert.ok(id.isProvenanceOf(b.record, b.id)); assert.ok(!id.isProvenanceOf(b.record, a.id));
  assert.throws(() => id.makeBuildId({ title: '  ' }), /needs a title/); assert.throws(() => id.makeBuildId({ title: '!!!' }), /needs a title/);
});
t('gateBuildId: missing, bad format, not from Plan Studio, repeat; a made id passes; nothing is invented', () => {
  const { id: bid, record } = id.makeBuildId({ title: 'Gate me' });
  assert.deepEqual(id.gateBuildId(bid, { record }), { ok: true, id: bid });
  assert.equal(id.gateBuildId('', { record }).reason, 'missing-id'); assert.equal(id.gateBuildId(undefined).reason, 'missing-id');
  assert.equal(id.gateBuildId('Bad_ID', { record }).reason, 'bad-format'); assert.equal(id.gateBuildId('x'.repeat(41)).reason, 'bad-format');
  assert.equal(id.gateBuildId(bid).reason, 'not-from-plan-studio'); assert.equal(id.gateBuildId('other', { record }).reason, 'not-from-plan-studio');
  for (const status of id.LANDED_STATUSES) assert.equal(id.gateBuildId(bid, { record, build: { id: bid, status } }).reason, 'repeat', status);
  assert.equal(id.gateBuildId(bid, { record, build: { id: bid, status: 'pending', shipped: { at: 'x' } } }).reason, 'repeat');
  for (const status of ['pending', 'queued', 'running', 'failed', 'splitting']) assert.ok(id.gateBuildId(bid, { record, build: { id: bid, status } }).ok, status);
  assert.ok(id.gateBuildId(bid, { record, build: { id: bid, status: 'landed', deleted: true } }).ok);
});
t('legacy: a build from before the rule passes with its legacy record, long id included; a request can never get one', () => {
  const long = 'one-to-do-notes-and-tasks-plugin-in-the-console-take-it-out-of-amberx';
  const rec = id.legacyRecord({ id: long, title: LONG });
  assert.equal(rec.origin, 'legacy'); assert.equal(rec.via, 'migration'); assert.ok(id.gateBuildId(long, { record: rec }).ok);
  assert.equal(id.gateBuildId(long).reason, 'bad-format');
  assert.equal(id.normRecord({ id: long, origin: 'plan-studio' }), null);
  assert.equal(id.jsonSchema().$defs.create.properties.via.enum.includes('migration'), false);
});
t('rejection + resolveBuild: canonical record and line; id, then alias, then a stored planRef', () => {
  assert.equal(id.normRejection({ reason: 'nope' }), null);
  const r = id.normRejection({ reason: 'repeat', at: 'now', by: 'gate', from: 'pending' });
  assert.equal(r.detail, id.REJECT_REASONS.repeat); assert.match(id.rejectionLine(r), /^Rejected: A build with this ID was already built\.$/);
  const builds = [{ id: 'a', planRef: 'n1' }, { id: 'b', alias: 'bb' }, { id: 'n1' }];
  assert.equal(id.resolveBuild(builds, 'n1').id, 'n1'); assert.equal(id.resolveBuild(builds, 'bb').id, 'b'); assert.equal(id.resolveBuild([builds[0]], 'n1').id, 'a'); assert.equal(id.resolveBuild(builds, 'zz'), null);
});

// ---- the IO side (framework/cli/build-id.mjs): the one place an id is made, its provenance records
{
  const dir = mkdtempSync(join(tmpdir(), 'axf-build-id-'));
  const env = { AXF_BUILD_IDS_DIR: dir, AXF_DATA_URL: 'off' };
  const io = await import('../cli/build-id.mjs');
  const builds = [{ id: 'taken-by-a-build', title: 'x' }, { id: 'long-legacy', alias: 'an-alias', title: 'y' }];
  const a = await io.createBuildId({ title: 'Taken by a build', via: 'cli', by: 'check', env, builds });
  const b = await io.createBuildId({ title: 'An alias', env, builds });
  const c = await io.createBuildId({ title: 'Taken by a build', env, builds });
  t('createBuildId: never a name in use (store id, alias, an earlier record); the record is stored', () => {
    assert.equal(a.id, 'taken-by-a-build-2'); assert.equal(b.id, 'an-alias-2'); assert.equal(c.id, 'taken-by-a-build-3');
    assert.deepEqual(io.readRecord(a.id, { env }), a.record); assert.equal(a.record.via, 'cli'); assert.equal(a.record.by, 'check');
    assert.equal(io.listRecords({ env }).length, 3); assert.equal(io.readRecord('nope', { env }), null); assert.equal(io.readRecord('../x', { env }), null);
  });
  await assert.rejects(io.createBuildId({ title: 'x', env: { AXF_BUILD_ID_MAKER: '0' }, builds }), /made on the VPS only/); n += 1;
  await assert.rejects(io.createBuildId({ title: 'x', via: 'migration', env, builds }), /migration/); n += 1;
  const st = await io.stateOf(a.id, { env, builds: [...builds, { id: a.id, status: 'landed', title: 'T' }] });
  const none = await io.stateOf('never-made', { env, builds });
  t('stateOf + gateOf: made / landed / the gate, from the records and the store', () => {
    assert.equal(st.made, true); assert.equal(st.landed, true); assert.equal(st.gate.reason, 'repeat'); assert.equal(st.status, 'landed');
    assert.equal(none.made, false); assert.equal(none.gate.reason, 'not-from-plan-studio'); assert.equal(none.status, '');
    assert.ok(io.gateOf(a.id, { env }).ok); assert.equal(io.gateOf('', { env }).reason, 'missing-id'); assert.equal(io.gateOf('taken-by-a-build', { env }).reason, 'not-from-plan-studio');
  });
  const dry = await io.migrateLegacy({ env, builds }); const done = await io.migrateLegacy({ apply: true, env, builds, now: () => '2026-11-30T00:00:00.000Z' }); const again = await io.migrateLegacy({ apply: true, env, builds });
  t('migrateLegacy: builds from before the rule get a legacy record once; they pass the gate', () => {
    assert.deepEqual(dry.wrote, ['taken-by-a-build', 'long-legacy']); assert.deepEqual(done.wrote, dry.wrote); assert.deepEqual(again.wrote, []); assert.equal(again.kept, 2);
    assert.equal(io.readRecord('long-legacy', { env }).origin, 'legacy'); assert.ok(io.gateOf('taken-by-a-build', { env }).ok);
  });
  t('setPlan: the only change a record gets', () => { assert.equal(io.setPlan(a.id, 'n42', { env }).plan, 'n42'); assert.equal(io.readRecord(a.id, { env }).plan, 'n42'); assert.equal(io.setPlan('nope', 'x', { env }), null); });
  const sync = io.requestBuildIdSync({ title: 'Made through the child process', env: { ...process.env, ...env, AXF_BUILDS_STORE: join(dir, 'store.json') } });
  t('requestBuildIdSync: the same maker for callers that cannot await', () => { assert.equal(sync.id, 'made-through-the-child-process'); assert.equal(io.readRecord(sync.id, { env }).origin, 'plan-studio'); });
  rmSync(dir, { recursive: true, force: true });
}

// ---- install on landing (deploy/build-id/install.sh): the watchdog's units, the migration, the console
{
  const { spawnSync } = await import('node:child_process');
  const sd = mkdtempSync(join(tmpdir(), 'axf-build-id-units-'));
  const root = new URL('../..', import.meta.url).pathname;
  const r = spawnSync('bash', [join(root, 'deploy/build-id/install.sh'), '--dry-run', '--dir', root, '--restart-console', 'my-console'], { encoding: 'utf8', env: { ...process.env, AXF_SYSTEMD_DIR: sd } });
  t('install.sh --dry-run: installs the watchdog units (20-minute timer, restarted), runs the migration, restarts the console when asked; changes nothing', () => {
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /build-id: watchdog units installed \(every 20 minutes\)/); assert.match(r.stdout, /systemctl restart axf-expected-state-watchdog\.timer/);
    assert.match(r.stdout, /node framework\/cli\/builds-store\.mjs migrate-build-id/); assert.match(r.stdout, /docker restart my-console/);
    assert.match(readFileSync(join(sd, 'axf-expected-state-watchdog.timer'), 'utf8'), /OnUnitActiveSec=20min/);
    assert.match(readFileSync(join(root, 'deploy/install-console.sh'), 'utf8'), /deploy\/build-id\/install\.sh" --dir "\$DIR"/, 'the console installer runs it on every deploy');
  });
  rmSync(sd, { recursive: true, force: true });
}

console.log(`build-id: ${n} checks passed`);
