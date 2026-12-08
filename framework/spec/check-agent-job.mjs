/**
 * Agent jobs are builds store records (rule 57, Dec 7 2026): framework/cli/agent-job.mjs.
 *   - a job that does not change code is launched as before and gets one record (kind agent-job, jobType, agent, cost),
 *     closed with the actual cost when the sweep books the run;
 *   - a job type with `changesCode: true` is never launched from here: it is filed as a pending Pipeline 2.0 build
 *     (the pipeline splits, queues, builds and lands it), once per open job;
 *   - booked sessions (`book`, `assign`) add no record; landing is not a job type.
 * Runs against a scratch builds store and a stand-in for the plugin's job router (no session is started).
 *   node framework/spec/check-agent-job.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'axf-agent-job-'));
process.env.AXF_BUILDS_STORE = join(dir, 'store.json');
process.env.AXF_DATA_DIR = 'off';
process.env.AXF_BUILDS_LIVE = 'off';

const AJ = await import('../cli/agent-job.mjs');
const BS = await import('../cli/builds-store.mjs');
const core = await import('../plan/builds-store-core.mjs');
const { normalizeJobType } = await import('../core/engines/job-type-rules.mjs');

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const root = new URL('../../', import.meta.url);
/** The store names the rule's kind once its field list carries it (BUILD_KINDS); the other fields are kept either way. */
const KIND = core.BUILD_KINDS?.includes('agent-job') ? 'agent-job' : 'build';

/* ---- the real job types ---- */
const typeDir = new URL('framework/assets/job-type/', root);
const assets = readdirSync(typeDir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(new URL(f, typeDir), 'utf8')));
const TYPES = assets.map((a) => ({ id: a.id, name: a.name, data: normalizeJobType(a.data) }));
const type = (id) => TYPES.find((t) => t.id === id);
ok(!assets.some((a) => a.id === 'land-build'), 'landing is not a job type');
eq(TYPES.filter(AJ.changesCode).map((t) => t.id).sort(), ['ci-fix', 'feature-build', 'listener-qa', 'ops-fix'], 'the job types that change code');
ok(TYPES.filter(AJ.changesCode).every((t) => !t.data.readOnly), 'a job that changes code is never read-only');
ok(AJ.findJobs(), 'the job router is found by capability');

/* ---- the record (pure) ---- */
const AT = '2026-12-08T10:00:00.000Z';
const run = { kind: 'job', jobId: 'job-site-check-2026-12-08-1000', jobType: 'site-check', agent: 'paulie', model: 'opus', startedAt: AT, endedAt: '', status: 'running', session: 'paulie-site-check', reportPath: 'r/site-check.md', inputs: { sites: 'a.example' }, reportedCost: null, turns: 0 };
const rec = AJ.runRecord(run, type('site-check'), { agentName: 'Ping Paulie' });
eq([rec.id, rec.kind, rec.jobType, rec.agent, rec.status, rec.source, rec.startedAt], ['job-site-check-2026-12-08-1000', 'agent-job', 'site-check', 'paulie', 'archived', 'agent-job', AT], 'a run record: kind, job type, agent, at rest');
eq(rec.cost, { predictedUsd: 1 }, 'the predicted cost is the job type\'s cap');
ok(rec.title.includes('Ping Paulie') && rec.detail.includes('sites=a.example'), 'the record names the agent and the inputs');
ok(AJ.isOpenRun(rec), 'open until the run ends');
const done = AJ.closeRecord(rec, { ...run, endedAt: '2026-12-08T10:09:00.000Z', status: 'done', reportedCost: 0.4212, turns: 12 });
eq([done.finishedAt, done.cost, AJ.isOpenRun(done)], ['2026-12-08T10:09:00.000Z', { predictedUsd: 1, actualUsd: 0.4212 }, false], 'closed with the actual cost');
ok(/^Ended: done, \$0\.42, 12 turns\.$/.test(done.notes.at(-1).text), 'the closing note says how it ended');
eq(AJ.jobCost(0, null), null, 'no cost when nothing is known');
eq(AJ.recordIdOf('job-amberx-walkthrough-extra-long-name-2026-12-08-1000'), 'job-amberx-walkthrough-e-2026-12-08-1000', 'a long run id keeps its stamp');
ok(/^[a-z0-9][a-z0-9-]{0,39}$/.test(AJ.recordIdOf('Job_X!!')), 'a record id is always a build id');
const q = AJ.queuedRecord(type('ci-fix'), { id: 'fix-red-ci', values: { run: 'https://ci/1' }, brief: 'Fix it.', at: AT });
eq([q.status, q.flow, q.kind, q.jobType, q.queuedBy], ['pending', 'pipeline-2', 'agent-job', 'ci-fix', undefined], 'a code job waits as a pending Pipeline 2.0 build');
const qb = AJ.queuedRecord(type('ci-fix'), { id: 'fix-red-ci', values: {}, brief: 'Fix it.', at: AT, queuedBy: 'Brett', queuedSaid: 'fix main' });
eq([qb.status, qb.queuedBy, qb.queuedSaid, qb.queuedAt], ['pending', 'Brett', 'fix main', AT], 'who asked for it, in their words');
assert.throws(() => AJ.queuedBrief(type('ci-fix'), {}, AT), /--input run=/); n++;

/* ---- the command, on a stand-in router and a scratch store ---- */
const runs = []; const calls = [];
const jobs = {
  loadTypes: () => TYPES,
  list: () => TYPES.map((t) => ({ id: t.id, due: t.id === 'site-check' })),
  run(id, opts = {}) { calls.push(['run', id]); const jobId = `job-${id}-2026-12-08-10${String(runs.length).padStart(2, '0')}`; const r = { ...run, jobId, jobType: id, inputs: opts.inputs ?? {} }; runs.push(r); return { ok: true, run: r }; },
  async main(argv) {
    calls.push(['main', ...argv]);
    const pos = argv.filter((a, i) => !a.startsWith('--') && !['--input', '--name', '--agent'].includes(argv[i - 1]));
    if (pos[0] === 'book') runs.push({ ...run, jobId: 'job-feature-build-some-build-202612081000', jobType: 'feature-build', build: 'some-build' });
    else if (pos[0] === 'sweep') { for (const r of runs) if (!r.endedAt) Object.assign(r, { endedAt: '2026-12-08T10:30:00.000Z', status: 'done', reportedCost: 0.25, turns: 7 }); }
    else if (!['list', 'due', 'event', 'hire', 'assign'].includes(pos[0])) this.run(pos[0] === 'run' ? pos[1] : pos[0], {});
  },
};
let made = 0;
const deps = { jobs, loadRuns: () => runs, agents: { paulie: 'Ping Paulie' }, makeId: async ({ title }) => { made += 1; return { id: `agent-job-build-${made}`, title }; } };
const quiet = async (fn) => { const log = console.log; const lines = []; console.log = (...a) => lines.push(a.join(' ')); try { await fn(); } finally { console.log = log; } return lines; };
const builds = () => BS.loadStore().builds;
const find = (id) => builds().find((b) => b.id === id);

// a job that changes no code: launched, one record
let lines = await quiet(() => AJ.main(['site-check', '--input', 'sites=a.example'], deps));
eq(calls.filter((c) => c[0] === 'run'), [['run', 'site-check']], 'a job that changes no code is launched');
let b = find(runs[0].jobId);
ok(b, 'the launched job is a builds store record');
eq([b.kind, b.jobType, b.agent, b.status, b.source, b.cost], [KIND, 'site-check', 'paulie', 'archived', 'agent-job', { predictedUsd: 1 }], 'the record: kind, job type, agent, cost');
ok(lines.some((l) => l.includes(`builds store: ${b.id}`)), 'the command says which record it wrote');
ok(!core.cleanupScan(BS.loadStore()).findings.some((f) => f.id === b.id), 'a job at rest is no cleanup finding');

// the sweep books the run: the record is closed with the actual cost
await quiet(() => AJ.main(['sweep'], deps));
b = find(runs[0].jobId);
eq([b.finishedAt, b.cost, b.status], ['2026-12-08T10:30:00.000Z', { predictedUsd: 1, actualUsd: 0.25 }, 'archived'], 'closed by the sweep: finished, actual cost');
ok(b.notes.some((x) => /^Ended: done, \$0\.25/.test(x.text)), 'the closing note');
const rev = BS.loadStore().rev;
await quiet(() => AJ.main(['sweep'], deps));
eq(BS.loadStore().rev, rev, 'a closed job is not written again');

// a booked session belongs to its build: no record
await quiet(() => AJ.main(['book', '--name', 'some-build'], deps));
eq(builds().filter((x) => x.source === 'agent-job').length, 1, 'a booked headless session adds no record');

// a job that changes code: never launched, filed as a pending pipeline build, once
const launched = calls.filter((c) => c[0] === 'run').length;
lines = await quiet(() => AJ.main(['ci-fix', '--input', 'run=https://ci/1', '--json'], deps));
let r = JSON.parse(lines[0]);
eq([r.ok, r.queued, r.existing, r.build, r.status], [true, true, false, 'agent-job-build-1', 'pending'], 'a job that changes code goes to the pipeline');
eq(calls.filter((c) => c[0] === 'run').length, launched, 'and is not launched from here');
b = find('agent-job-build-1');
eq([b.kind, b.jobType, b.status, b.flow, b.source, b.cost], [KIND, 'ci-fix', 'pending', 'pipeline-2', 'agent-job', { predictedUsd: 8 }], 'the build: a pending Pipeline 2.0 record with its job type and predicted cost');
ok(b.detail.includes('CI on main is red: https://ci/1') && b.title.startsWith('Fix red CI on main: run=https://ci/1'), 'its detail is the brief, its title the job and its inputs');
lines = await quiet(() => AJ.main(['run', 'ci-fix', '--input', 'run=https://ci/1', '--json'], deps));
r = JSON.parse(lines[0]);
eq([r.existing, r.build, made], [true, 'agent-job-build-1', 1], 'the same open job is not filed twice');
lines = await quiet(() => AJ.main(['ci-fix', '--input', 'run=https://ci/2', '--dry-run', '--json'], deps));
r = JSON.parse(lines[0]);
eq([r.dry, r.queued, made, builds().filter((x) => x.jobType === 'ci-fix').length], [true, true, 1, 1], 'a dry run files nothing');

// who asked for it
lines = await quiet(() => AJ.main(['ops-fix', '--input', 'problem=disk full', '--queued-by', 'Brett', '--said', 'fix the disk', '--json'], deps));
r = JSON.parse(lines[0]); b = find(r.build);
eq([r.status, b.status, b.queuedBy, b.queuedSaid], ['pending', 'pending', 'Brett', 'fix the disk'], 'the record says who asked, with their words');
await assert.rejects(() => AJ.queueJob(type('ops-fix'), { inputs: { problem: 'x' }, queuedSaid: 'go', makeId: deps.makeId }), /--said needs --queued-by/); n++;
await assert.rejects(() => AJ.queueJob(type('site-check'), {}), /does not change code/); n++;

// an event: code jobs are filed, the others launched
lines = await quiet(() => AJ.main(['event', 'ci.main-red', '--run', '--input', 'run=https://ci/3', '--json'], deps));
r = JSON.parse(lines[0]);
eq(r.jobs.map((x) => [x.id, x.queued, x.status]), [['ci-fix', true, 'pending']], 'an event files its code job');
// due jobs: the scheduled read-only check is launched and recorded
lines = await quiet(() => AJ.main(['due', '--run', '--json'], deps));
r = JSON.parse(lines[0]);
eq(r.due.map((x) => [x.id, x.ok]), [['site-check', true]], 'a due job that changes no code is launched');
ok(find(runs.at(-1).jobId), 'and recorded');
ok(core.validateStore ? core.validateStore(BS.loadStore()).errors.length === 0 : true, 'the store is valid with agent jobs in it');

rmSync(dir, { recursive: true, force: true });
console.log(`agent-job: ${n} checks passed`);
