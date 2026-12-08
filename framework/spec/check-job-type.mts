/**
 * job-type@1 (core/engines/job-type-rules.mjs): the type is registered (types, optional, late-optional, asset-types
 * order, never rolled), the fixture replays (normalize, errors, brief rendering, schedules), both validators give the
 * same messages, every starter validates, its brief only uses declared placeholders and its UI Review group carries a
 * timestamp, and the schema carries every field. Kotlin twin deferred (PORTING.md).
 *   npx -y tsx framework/spec/check-job-type.mts            (--write regenerates spec/fixtures/job-type.json)
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { validateAsset } from '../core/validate';
import { ASSET_TYPES, OPTIONAL_TYPES } from '../core/types';
import { JOB_ENUMS, jobInputs, jobTypeErrors, nextRun, normalizeJobType, placeholders, renderJobBrief, timeWords } from '../core/engines/job-type-rules.mjs';
import * as engine from '../cli/build-engine.mjs';

let n = 0;
const ok = (c: unknown, m: string) => { assert.ok(c, m); n++; };
const eq = (a: unknown, b: unknown, m: string) => { assert.deepEqual(a, b, m); n++; };
const root = new URL('../../', import.meta.url);
const read = (p: string) => JSON.parse(readFileSync(new URL(p, root), 'utf8'));

/* ---- registered everywhere ---- */
ok(ASSET_TYPES.includes('job-type'), 'job-type is an asset type');
ok(OPTIONAL_TYPES.includes('job-type'), 'job-type is optional (older apps still validate)');
const spec = read('framework/schemas/asset-types.json');
eq(Object.keys(spec.types), [...ASSET_TYPES], 'asset-types.json lists the types in the TS order (Kotlin reads the same file)');
eq(Object.keys(spec.types).at(-1), 'uac-policy', 'uac-policy stays last');
eq(spec.types['job-type'].enums.model, [...JOB_ENUMS.model], 'registry model enum = the rules file');
eq(spec.types['job-type'].roll, { slot: false, asset: false }, 'never rolled');

/* ---- the contract: computed here, replayed from the fixture ---- */
const AT = '2026-11-01T07:05:00.000Z';
const good = { specialty: 'site-checks', model: 'opus', budget: { tokens: 100000, maxTurns: 10 }, trigger: { kind: 'schedule', every: '6h' }, inputs: [{ id: 'sites', label: 'Sites', default: 'a.example b.example' }, { id: 'who', label: 'Who', required: true }], brief: 'Check {{sites}} for {{who}} on {{date}}.', outputs: { report: 'r/{{jobType}}/{{stamp}}.md', uiReviewGroup: 'Checks - {{when}}' } };
const cases: Record<string, [string, unknown]> = {
  ok: ['job-type', good],
  'not-an-object': ['job-type', 'nope'],
  'bad-core': ['job-type', { specialty: 'Site Checks', model: 'gpt', budget: { tokens: 5 }, trigger: { kind: 'cron' }, brief: '' }],
  'schedule-without-time': ['job-type', { ...good, trigger: { kind: 'schedule' } }],
  'event-without-name': ['job-type', { ...good, trigger: { kind: 'event' } }],
  'undeclared-placeholder': ['job-type', { ...good, brief: 'Do {{thing}} at {{when}}' }],
  'bad-outputs': ['job-type', { ...good, outputs: { report: '../../etc/passwd', uiReviewGroup: 'Shots' } }],
  'shadowed-input': ['job-type', { ...good, inputs: [{ id: 'date' }, { id: 'x' }, { id: 'x' }] }],
  'blocked-model': ['job-type', { ...good, model: 'sonnet' }],
  'other-type': ['button', { specialty: 'Nope' }],
  'skills-only': ['job-type', { ...good, specialty: undefined, skills: ['site-checks', 'screenshots'] }],
  'bad-skills': ['job-type', { ...good, skills: ['Site Checks'] }],
  'no-skill-at-all': ['job-type', { ...good, specialty: undefined }],
  'changes-code': ['job-type', { ...good, changesCode: true }],
  'bad-changes-code': ['job-type', { ...good, changesCode: 'yes' }],
  'changes-code-read-only': ['job-type', { ...good, changesCode: true, readOnly: true }],
};
const computed = {
  defaults: normalizeJobType(null),
  normalized: { good: normalizeJobType(good), junk: normalizeJobType({ specialty: 'X', model: 'gpt', budget: { tokens: 1.5 }, trigger: { kind: 'schedule', every: 'often' }, extra: true }), blocked: normalizeJobType({ ...good, model: 'sonnet' }), skills: normalizeJobType({ ...good, specialty: undefined, skills: ['site-checks', 'screenshots', 'site-checks'] }), changesCode: normalizeJobType({ ...good, changesCode: true }), changesCodeReadOnly: normalizeJobType({ ...good, changesCode: true, readOnly: true }) },
  errors: Object.fromEntries(Object.entries(cases).map(([k, [t, d]]) => [k, jobTypeErrors(t, d)])),
  inputs: { filled: jobInputs(normalizeJobType(good), { who: 'Brett', bogus: 'x' }), missing: jobInputs(normalizeJobType(good), {}) },
  time: timeWords(AT),
  brief: renderJobBrief(normalizeJobType({ ...good, readOnly: true, command: 'run {{sites}}' }), { sites: 'a.example', who: 'Brett' }, { at: AT, agent: 'paulie', agentName: 'Ping Paulie', jobType: 'site-check', jobName: 'Site health check', runId: 'job-1' }),
  next: {
    onDemand: nextRun({ kind: 'on-demand', every: '', at: '', event: '' }, '', AT),
    everyNever: nextRun({ kind: 'schedule', every: '6h', at: '', event: '' }, '', AT),
    everyAfter: nextRun({ kind: 'schedule', every: '6h', at: '', event: '' }, '2026-11-01T03:00:00.000Z', AT),
    dailyBefore: nextRun({ kind: 'schedule', every: '', at: '09:00', event: '' }, '2026-10-31T09:00:00.000Z', AT),
    dailyNever: nextRun({ kind: 'schedule', every: '', at: '06:00', event: '' }, '', AT),
  },
};
const FX = 'framework/spec/fixtures/job-type.json';
if (process.argv.includes('--write')) writeFileSync(new URL(FX, root), `${JSON.stringify({ $axf: 'fixture@1', about: 'job-type@1 rules (core/engines/job-type-rules.mjs); regenerate: npx -y tsx framework/spec/check-job-type.mts --write', at: AT, cases, ...computed }, null, 1)}\n`);
const fx = read(FX);
for (const k of Object.keys(computed) as (keyof typeof computed)[]) eq(computed[k], fx[k], `fixture: ${k}`);
eq(fx.errors.ok, [], 'a good job type has no errors');
ok(fx.errors['bad-core'].length >= 4, 'bad specialty, budget, trigger and brief are all named (the model enum is the registry\'s)');
ok(fx.errors['undeclared-placeholder'].some((e: string) => e.includes('{{thing}}')), 'undeclared placeholder named');
ok(fx.errors['bad-outputs'].length === 2, 'path escape + group without a timestamp');
eq(fx.errors['other-type'], [], 'other types are not checked');
ok(fx.errors['blocked-model'].length === 1 && /never Sonnet/.test(fx.errors['blocked-model'][0]), 'a Sonnet job type is refused by name (model policy: Opus or Fable only)');
eq(fx.errors['skills-only'], [], 'a job type may name its skills instead of a specialty');
ok(fx.errors['bad-skills'].length === 1 && /data\.skills/.test(fx.errors['bad-skills'][0]), 'bad skill ids named');
ok(fx.errors['no-skill-at-all'].some((e: string) => e.includes('data.specialty')), 'a job type with no skill at all is refused');
eq(fx.normalized.skills.skills, ['site-checks', 'screenshots'], 'skills deduped, order kept');
eq(fx.normalized.skills.specialty, 'site-checks', 'the home specialty defaults to the first skill');
eq(fx.normalized.good.skills, ['site-checks'], 'an older file needs its specialty only');
eq(fx.errors['changes-code'], [], 'a job type may say it changes code (rule 57)');
ok(fx.errors['bad-changes-code'].length === 1 && /data\.changesCode must be true or false/.test(fx.errors['bad-changes-code'][0]), 'changesCode is a boolean');
ok(fx.errors['changes-code-read-only'].length === 1 && /cannot both be true/.test(fx.errors['changes-code-read-only'][0]), 'a read-only job cannot change code');
eq([fx.defaults.changesCode, fx.normalized.good.changesCode, fx.normalized.changesCode.changesCode, fx.normalized.changesCodeReadOnly.changesCode], [false, false, true, false], 'changesCode: off by default, kept when set, never on a read-only job');
eq(fx.normalized.blocked.model, 'opus', 'a stored Sonnet job runs as Opus (coerced up, never down)');
eq(fx.defaults.model, 'opus', 'the default model is the policy default');
ok(JOB_ENUMS.model.every((m) => ['opus', 'fable'].includes(m)) && !JOB_ENUMS.model.includes('sonnet'), 'the model enum is the policy\'s allowed list');
eq(fx.inputs.missing.missing, ['who'], 'required input reported');
ok(fx.brief.text.includes('Read-only job') && fx.brief.report === 'r/site-check/2026-11-01-0705.md', 'brief: outputs and read-only line');
eq(fx.time.when, 'Nov 1 2:05 AM', 'Brett\'s clock (Rhode Island, EST after the DST change)');
eq(fx.next.everyNever, AT, 'a schedule that never ran is due now');
eq(fx.next.dailyBefore, '2026-11-01T09:00:00.000Z', 'daily: the next 09:00 after the last run');

/* ---- both validators agree ---- */
for (const [k, [t, d]] of Object.entries(cases)) {
  if (t !== 'job-type' || k === 'not-an-object') continue; // junk data: each validator words it its own way
  const env = { $axf: 'asset@1', type: 'job-type', id: 'case-x', name: 'Case', version: '1.0.0', data: d };
  const core = validateAsset(env).errors;
  const be = engine.validateAsset(env).errors;
  for (const m of fx.errors[k]) { ok(core.some((e: string) => e.includes(m)), `core validator names "${m}" (${k})`); ok(be.some((e: string) => e.includes(m)), `build engine names "${m}" (${k})`); }
}

/* ---- starters ---- */
const dir = 'framework/assets/job-type/';
const starters = readdirSync(new URL(dir, root)).filter((f) => f.endsWith('.json')).map((f) => read(`${dir}${f}`));
ok(starters.length >= 6, 'six starter job types (the first crew)');
for (const a of starters) {
  eq(validateAsset(a).errors, [], `${a.id}: core validator`);
  eq(engine.validateAsset(a).errors, [], `${a.id}: build engine`);
  const d = normalizeJobType(a.data);
  const declared = new Set(d.inputs.map((i) => i.id));
  for (const p of placeholders(d.brief)) ok(declared.has(p) || ['date', 'when', 'stamp', 'agent', 'agentName', 'jobType', 'jobName', 'runId', 'report', 'group'].includes(p), `${a.id}: {{${p}}} declared`);
  if (d.readOnly) ok(!d.tools.some((t) => /^(Edit|Write)$/.test(t)), `${a.id}: read-only job gets no edit tools`);
}
eq(new Set(starters.map((a) => a.data.specialty)).size, starters.length, 'one home specialty per starter');
for (const a of starters) ok(normalizeJobType(a.data).skills.includes(normalizeJobType(a.data).specialty), `${a.id}: needs its home skill`);
// rule 57: the starters that change code say so (they run through the pipeline queue), and landing is not a job type
eq(starters.filter((a) => normalizeJobType(a.data).changesCode).map((a) => a.id).sort(), ['ci-fix', 'feature-build', 'listener-qa', 'ops-fix'], 'the starters that change code');
ok(!starters.some((a) => a.id === 'land-build' || a.data.specialty === 'landing'), 'landing is the lander\'s work, not a job type');

/* ---- schema ---- */
const schema = read('framework/schemas/json/job-type.schema.json');
for (const k of ['specialty', 'skills', 'model', 'budget', 'trigger', 'brief', 'inputs', 'outputs', 'readOnly', 'changesCode']) ok(schema.properties.data.properties[k], `schema has ${k}`);

console.log(`job-type: ${n} checks passed`);
