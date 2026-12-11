#!/usr/bin/env node
/**
 * Model triage settings (rule 36): the pure core and the IO side on a scratch builds store and a scratch gate store.
 *
 *   node apps/console-web/plugins/model-triage-settings/test.mjs
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'mt-settings-'));
Object.assign(process.env, {
  AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off',
  AXF_MODEL_TRIAGE_DIR: join(tmp, 'gate'), AXF_MODEL_TRIAGE_SETTINGS_DIR: join(tmp, 'settings'), AXF_CLAUDE_SETTINGS_FILE: join(tmp, 'no-claude-settings.json'),
});
const C = await import('./core.mjs');
const M = await import('./triage.mjs');
const BS = await import('../../../../framework/cli/builds-store.mjs');
const core = await import('../../../../framework/plan/builds-store-core.mjs');

let n = 0; let failed = 0;
const ok = (c, what) => { n++; if (!c) { failed++; console.error(`✗ ${what}`); } else console.log(`  ✓ ${what}`); };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}${JSON.stringify(a) === JSON.stringify(b) ? '' : `: ${JSON.stringify(a)} != ${JSON.stringify(b)}`}`);
const throws = (fn, code, what) => { try { fn(); ok(false, what); } catch (e) { ok(e.code === code, `${what} (${e.code})`); } };

console.log('core');
eq(C.normSettings(null), { $axf: C.SCHEMA, mode: 'automatic', rev: 0, at: '', by: '', picks: {} }, 'nothing stored = automatic, no picks');
eq(C.normSettings({ mode: 'sideways', picks: { b1: { s1: 'sonnet', s2: { model: 'Fable' } }, '../x': { s1: 'opus' } } }).picks, { b1: { s2: { model: 'fable', by: '', at: '' } } }, 'a bad mode, a Sonnet pick and a bad id are dropped');
eq([C.modelKey('Opus'), C.modelKey('claude-fable-5-2'), C.modelKey('haiku'), C.modelKey('claude-sonnet-5-5')], ['opus', 'fable', '', ''], 'Opus or Fable only');
throws(() => C.normPick('sonnet'), 'invalid', 'a Sonnet pick is refused');
throws(() => C.normMode('auto'), 'invalid', 'the mode is automatic or manual');
let s = C.setPick(C.normSettings(null), 'b1', 's1', 'Fable', { by: 'Brett', at: 't1' });
eq([C.pickOf(s, 'b1', 's1'), s.rev, C.pickCount(s)], ['fable', 1, 1], 'a pick is recorded');
s = C.setPick(s, 'b1', 's1', 'auto', { by: 'Brett', at: 't2' });
eq([s.picks, s.rev], [{}, 2], 'auto takes the pick back');
s = C.setPick(C.setPick(C.normSettings(null), 'b1', 's1', 'opus'), 'b1', 's2', 'fable');
const b1 = { id: 'b1', status: 'building', steps: [{ id: 's1', triage: { model: 'Fable', rule: 'size' } }, { id: 's2', pin: 'Opus', pinBy: 'Brett' }, { id: 's3', pin: 'Fable', pinBy: `${C.PIN_BY}:Brett` }] };
eq(C.pinPlan(s, [b1]), [{ build: 'b1', step: 's3', pin: 'none' }], 'automatic: picks are not pinned; only the pin of this plugin comes off, Brett\'s own pin on s2 stays');
eq(C.pinPlan({ ...s, mode: 'automatic', picks: {} }, [b1]), [{ build: 'b1', step: 's3', pin: 'none' }], 'automatic: a pin this plugin set is taken back');
eq(C.pinPlan({ ...s, mode: 'manual' }, [b1]), [{ build: 'b1', step: 's1', pin: 'opus' }, { build: 'b1', step: 's2', pin: 'fable' }, { build: 'b1', step: 's3', pin: 'none' }], 'manual: every pick is pinned; a pin of ours without a pick comes off');
eq(C.pinPlan({ ...s, mode: 'manual' }, [{ ...b1, status: 'landed' }]), [], 'a landed build is left alone');
const row = C.stepRow(b1, b1.steps[1], s);
eq([row.pick, row.pin, row.ours, row.runs], ['fable', 'opus', false, 'opus'], 'a step row: the pin on the step is what it runs on');
eq(C.stepRow(b1, b1.steps[0], s).runs, 'fable', '… with no pin, the gate\'s model');
const groups = C.ruleGroups([{ id: 'ci-fix' }, { id: 'size' }, { id: 'designer' }, { id: 'new-rule' }]);
eq(groups.map((g) => [g.id, g.rules.map((r) => r.id)]), [['fixes', ['ci-fix']], ['shape', ['size']], ['judgement', ['designer']], ['other', ['new-rule']]], 'rule groups, with an unknown rule under Other');
eq(C.buildBranch([{ id: 'a', status: 'landed', steps: [] }, { id: 'b', status: 'pending', updatedAt: '1', steps: [{ id: 's1' }] }, { id: 'c', status: 'building', updatedAt: '2', steps: [] }], s).map((b) => b.id), ['c', 'b'], 'the tree: open builds, newest first');
ok(/Manual: Brett's pick stands on 2 steps/.test(C.modeLine('manual', 2)), 'the mode line says what stands');

console.log('IO (scratch stores)');
BS.withStore((st) => { st.builds.push(core.normBuild({ id: 'mt-build', title: 'Model triage test', status: 'building', steps: [{ id: 's1', title: 'Engine', model: 'Fable' }, { id: 's2', title: 'Button', model: 'Opus' }] })); return st; }, { by: 'test', action: 'seed' });
let r = await M.status();
eq([r.ok, r.mode, r.picks], [true, 'automatic', 0], 'status: automatic until Brett changes it');
ok(r.gate && r.gate.rules.length >= 10 && r.groups.length >= 3, 'status carries the gate\'s rules and their groups');
r = await M.tree();
ok(r.builds.some((b) => b.id === 'mt-build' && b.stepCount === 2), 'tree: the open build with its step count');
r = await M.setPick('mt-build', 's2', 'fable', 'Brett');
eq([r.pick, r.applied.length], ['fable', 0], 'automatic: a pick is kept, nothing is pinned');
eq(BS.readBuild('mt-build').steps[1].pin, undefined, '… the step has no pin');
r = await M.setMode('manual', 'Brett');
eq([r.mode, r.applied], ['manual', [{ build: 'mt-build', step: 's2', pin: 'fable' }]], 'manual: the pick is pinned at once');
let step = BS.readBuild('mt-build').steps[1];
eq([step.pin, step.pinBy.startsWith(C.PIN_BY)], ['Fable', true], '… the step carries the pin, set by this plugin');
r = await M.build('mt-build');
eq(r.rows.map((x) => [x.id, x.pick, x.runs]), [['s1', '', 'fable'], ['s2', 'fable', 'fable']], 'build: Brett\'s pick and what each step runs on');
r = await M.setPick('mt-build', 's1', 'opus', 'Brett');
eq([BS.readBuild('mt-build').steps[0].pin, r.message], ['Opus', 's1 runs on Opus (Brett\'s pick).'], 'manual: a new pick stands at once');
await M.setPick('mt-build', 's1', 'auto', 'Brett');
eq(BS.readBuild('mt-build').steps[0].pin, undefined, 'manual: taking a pick back takes its pin back');
r = await M.setMode('automatic', 'Brett');
eq([r.applied, BS.readBuild('mt-build').steps[1].pin, M.loadSettings().picks['mt-build'].s2.model], [[{ build: 'mt-build', step: 's2', pin: 'none' }], undefined, 'fable'], 'automatic: the pins come off, the pick is kept');
await M.setPick('mt-build', 's2', 'sonnet', 'Brett').then(() => ok(false, 'a Sonnet pick is refused'), (e) => ok(e.code === 'invalid', 'a Sonnet pick is refused'));
await M.setPick('mt-build', 's9', 'opus', 'Brett').then(() => ok(false, 'an unknown step'), (e) => ok(e.code === 'not_found', 'an unknown step is not_found'));
r = M.editRule('size', { enabled: false }, 'Brett');
eq([r.rule.id, r.rule.enabled], ['size', false], 'a rule edit goes to the gate\'s store');
throws(() => M.editRule('size', { model: 'haiku' }), 'invalid', 'a rule sends work to Opus or Fable only');

console.log(`\n${n - failed}/${n} passed`);
process.exit(failed ? 1 : 0);
