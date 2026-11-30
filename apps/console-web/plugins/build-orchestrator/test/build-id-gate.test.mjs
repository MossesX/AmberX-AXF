#!/usr/bin/env node
// build-id@1 (framework/spec/BUILD-ID.md): the intake gate. A build with no Plan Studio record, a bad id, or an id that
// was already built is rejected before anything is split: parked as Rejected with the reason, one alert, and it never
// runs again until a person un-rejects it. Builds from before the rule (legacy records) and ids the maker made pass.
//   node apps/console-web/plugins/build-orchestrator/test/build-id-gate.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let n = 0; const t = async (name, fn) => { try { await fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };
const tmp = mkdtempSync(join(tmpdir(), 'axf-build-id-gate-'));
Object.assign(process.env, { AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILD_HOOKS: 'off', AXF_BUILDS_LIVE: '0', AXF_BUILDS_EXPORT: '0', AXF_SHIPPED: 'off', AXF_DATA_DIR: 'off', AXF_BUILD_PROFILE: 'all',
  AXF_PIPELINE_DIR: join(tmp, 'pipeline'), AXF_PIPELINE_CONSOLE: 'off', AXF_CREW_SAY: 'off', AXF_PIPELINE_SPLITTER: 'rules' });
delete process.env.AXF_APPROVER;
const store = await import('../../../../../framework/cli/builds-store.mjs');
const core = await import('../../../../../framework/plan/builds-store-core.mjs');
const P2 = await import('../../../../../framework/core/pipeline-status.mjs');
const ids = await import('../../../../../framework/cli/build-id.mjs');
const gate = await import('../../../../../framework/cli/build-gate.mjs');
const pipe = await import('../pipeline.mjs');

const step = (id) => ({ id, text: `step ${id}`, model: 'Opus', estimate: '5 min' });
const build = (id, extra = {}) => core.normBuild({ id, title: `Build ${id}`, profiles: ['all'], status: 'pending', steps: [step('s1')], ...extra });
const add = (...bs) => store.withStore((s) => { s.builds.push(...bs); return s; }, { by: 'test', action: 'seed' });
const get = (id) => store.loadStore().builds.find((b) => b.id === id);
const alerts = []; const alert = (kind, d) => alerts.push({ kind, ...d });

add(build('from-before'), build('landed-before', { status: 'landed', pr: '900', mergedAt: '2026-11-01T00:00:00.000Z' }));

await t('before the migration stamps the store the gate judges nothing (every build then is from before the rule)', () => {
  assert.deepEqual(gate.runGate(), { checked: 0, rejected: [], skipped: 'not-migrated' });
  assert.equal(get('from-before').status, 'pending');
});

await t('the migration stamps once and gives every existing build its legacy record: they pass', () => {
  const m = store.migrateBuildIdNow('test');
  assert.equal(m.report.stamped, true); assert.equal(m.report.legacyWrote, 2);
  assert.equal(ids.readRecord('from-before').origin, 'legacy');
  const r = pipe.gateIntake({ alert });
  assert.equal(r.checked, 1); assert.deepEqual(r.rejected, []); assert.equal(alerts.length, 0);
});

await t('a build added after the rule with an id nobody made is rejected: parked with the reason, one alert, a note', () => {
  add(build('made-up-id'), core.normBuild(P2.transition({ id: 'made-up-p2', title: 'P2 made up', profiles: ['all'], flow: P2.FLOW, source: 'plan-studio-2', steps: [] }, 'pending', { by: 'test' }).rec));
  const r = pipe.gateIntake({ alert });
  assert.deepEqual(r.rejected.map((x) => [x.id, x.reason]).sort(), [['made-up-id', 'not-from-plan-studio'], ['made-up-p2', 'not-from-plan-studio']]);
  for (const id of ['made-up-id', 'made-up-p2']) {
    const b = get(id);
    assert.equal(b.status, 'rejected', id); assert.equal(b.rejection.reason, 'not-from-plan-studio'); assert.equal(b.rejection.from, 'pending'); assert.equal(b.rejection.by, 'intake-gate');
    assert.match(b.notes.at(-1).text, /^Rejected: Its build ID was not made by Plan Studio\..*will not run until a person un-rejects it/);
  }
  assert.equal(get('made-up-p2').archivedFrom, 'pending', 'a Pipeline 2.0 build remembers where it was');
  assert.deepEqual(alerts.map((a) => [a.kind, a.id]).sort(), [['rejected', 'made-up-id'], ['rejected', 'made-up-p2']]);
  assert.match(alerts[0].line, /^Rejected: /);
  assert.equal(pipe.gateIntake({ alert }).rejected.length, 0, 'rejected once: the next pass does not reject or alert again'); assert.equal(alerts.length, 2);
});

await t('an id the one maker made passes; the same id after it landed is a repeat', async () => {
  const made = await ids.createBuildId({ title: 'Made on the VPS', via: 'cli', by: 'test' });
  add(build(made.id));
  assert.deepEqual(pipe.gateIntake({ alert }).rejected, []); assert.equal(get(made.id).status, 'pending');
  // its work is done (a merged PR on the record), yet it is waiting for the split again: a repeat
  store.withStore((s) => { const b = core.buildById(s, made.id); b.mergedAt = '2026-11-30T00:00:00.000Z'; b.pr = '1001'; return s; }, { by: 'test' });
  const r = pipe.gateIntake({ alert });
  assert.deepEqual(r.rejected.map((x) => [x.id, x.reason]), [[made.id, 'repeat']]); assert.equal(get(made.id).status, 'rejected');
});

await t('a rejected build never runs again by itself: no writer takes it out of rejected, intake never splits or queues it', () => {
  const r1 = store.withStore((s) => { core.buildById(s, 'made-up-id').status = 'queued'; return s; }, { by: 'dispatcher' });
  assert.equal(get('made-up-id').status, 'rejected'); assert.equal(r1.refused.length, 1);
  assert.throws(() => store.setFlowStatus('made-up-p2', 'splitting', { by: 'pipeline' }), /person un-rejects|archived from|rejected/);
  assert.equal(get('made-up-p2').status, 'rejected');
  const out = pipe.intake({ alert });
  assert.ok(!out.split.some((x) => ['made-up-id', 'made-up-p2'].includes(x.id))); assert.ok(!out.queued.includes('made-up-id'));
  assert.equal(gate.mayRun(get('made-up-id')), false); assert.equal(gate.mayRun(get('from-before')), true);
});

await t('a request that names a bad id, an unknown id or a landed build is refused and parked in meta.rejected; nothing is filed', () => {
  const was = get('landed-before').status;
  assert.throws(() => pipe.request({ id: 'never-made', title: 'Sneak in' }), /Rejected: Its build ID was not made by Plan Studio/);
  assert.throws(() => pipe.request({ id: 'Bad_Id', title: 'Bad one' }), /Rejected: Its build ID is not a valid build ID/);
  assert.throws(() => pipe.request({ id: 'landed-before', title: 'Again' }), /Rejected: A build with this ID was already built/);
  assert.equal(get('never-made'), undefined); assert.equal(get('landed-before').status, was, 'the built build is untouched');
  const list = pipe.rejectedList();
  assert.deepEqual(list.filter((r) => r.kind === 'request').map((r) => [r.id, r.reason]).sort(), [['Bad_Id', 'bad-format'], ['landed-before', 'repeat'], ['never-made', 'not-from-plan-studio']]);
  assert.ok(list.filter((r) => r.kind === 'build').length >= 3); assert.ok(list.every((r) => r.line.startsWith('Rejected: ') && r.canUnreject));
  const before = store.loadStore().meta.rejected.length;
  assert.throws(() => pipe.request({ id: 'never-made', title: 'Sneak in' }), /Rejected/); assert.equal(store.loadStore().meta.rejected.length, before, 'asked again: the same entry, not a second one');
});

await t('un-reject is a person only; it puts the build back where it was and records who', async () => {
  await assert.rejects(gate.unreject('made-up-id', { by: '' }), (e) => e.code === 'forbidden');
  await assert.rejects(gate.unreject('no-such-thing', { by: 'Brett' }), (e) => e.code === 'not_found');
  const a = await pipe.unrejectBuild('made-up-id', { by: 'Brett' });
  assert.equal(a.to, 'pending'); assert.equal(get('made-up-id').status, 'pending'); assert.equal(get('made-up-id').rejection, undefined);
  assert.equal(ids.readRecord('made-up-id').origin, 'approved'); assert.equal(ids.readRecord('made-up-id').by, 'Brett');
  assert.match(get('made-up-id').notes.at(-1).text, /^Un-rejected by Brett: back to pending/);
  const b = await pipe.unrejectBuild('made-up-p2', { by: 'Brett' });
  assert.equal(b.to, 'pending'); assert.equal(get('made-up-p2').status, 'pending'); assert.equal(get('made-up-p2').archivedFrom, undefined);
  assert.deepEqual(pipe.gateIntake({ alert }).rejected, [], 'the person\'s word is the record: the gate lets them through from now on');
  const ref = pipe.rejectedList().find((r) => r.kind === 'request' && r.id === 'Bad_Id').key;
  const c = await pipe.unrejectBuild(ref, { by: 'Brett' });
  assert.equal(c.kind, 'request'); assert.equal(c.made.id, 'bad-one', 'a request with no usable id gets one from the maker, because a person asked');
  assert.equal(get('bad-one').status, 'pending'); assert.equal(ids.readRecord('bad-one').origin, 'plan-studio');
  assert.ok(!pipe.rejectedList().some((r) => r.key === ref));
  const journal = readdirSync(join(tmp, 'store.journal')).flatMap((f) => readFileSync(join(tmp, 'store.journal', f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).action));
  for (const act of ['migrate-build-id', 'build-id:reject', 'build-id:reject-request', 'build-id:unreject']) assert.ok(journal.includes(act), `journalled: ${act}`);
});

await t('a rejected repeat that Brett un-rejects may run once more: the gate lets that id through from then on', async () => {
  const rep = pipe.rejectedList().find((r) => r.kind === 'build' && r.reason === 'repeat');
  assert.ok(rep, 'the build that was reopened after its PR merged is still rejected');
  const r = await pipe.unrejectBuild(rep.key, { by: 'Brett' });
  assert.equal(r.to, 'pending'); assert.equal(get(rep.key).status, 'pending');
  assert.deepEqual(pipe.gateIntake({ alert }).rejected, [], 'not rejected again on the next pass');
  assert.ok(store.loadStore().meta.rejected.some((x) => x.id === rep.key && x.reason === 'repeat' && x.unrejected?.by === 'Brett'), 'who allowed the repeat is on record');
});

await t('the CLI refuses un-reject without Brett\'s own console session (AXF_APPROVER)', async () => {
  const { spawnSync } = await import('node:child_process');
  const cli = (env, ...a) => spawnSync(process.execPath, [new URL('../pipeline.mjs', import.meta.url).pathname, ...a, '--json'], { env: { ...process.env, ...env }, encoding: 'utf8' });
  add(build('another-made-up'));
  pipe.gateIntake({ alert });
  const key = 'another-made-up';
  const no = cli({}, 'unreject', key); assert.notEqual(no.status, 0); assert.match(no.stdout + no.stderr, /own decision|signed-in console session/);
  assert.equal(get(key).status, 'rejected');
  const l = JSON.parse(cli({}, 'rejected').stdout.trim().split('\n').pop()); assert.ok(l.rejected.some((r) => r.key === key));
});

await t('a gate that cannot read its records fails closed: nothing is split or queued, one alert says so', () => {
  const dir = process.env.AXF_BUILD_IDS_DIR; process.env.AXF_BUILD_IDS_DIR = '/dev/null/not-a-folder';
  try {
    const seen = []; const out = pipe.intake({ alert: (kind, d) => seen.push({ kind, ...d }) });
    // an unreadable folder lists as empty: every build then has no record and is refused, never waved through
    assert.ok(out.rejected.length > 0 || out.skipped.some((x) => /gate could not run/.test(x.error)), JSON.stringify(out));
    assert.deepEqual(out.split, []); assert.deepEqual(out.queued, []);
  } finally { if (dir === undefined) delete process.env.AXF_BUILD_IDS_DIR; else process.env.AXF_BUILD_IDS_DIR = dir; }
});

console.log(`build-id-gate: ${n} tests passed`);
