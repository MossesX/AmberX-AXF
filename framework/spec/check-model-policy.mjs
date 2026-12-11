#!/usr/bin/env node
// model-policy@1 — Opus or Fable only, never Sonnet (Brett, Nov 1 2026); Fable for anything that might need it, Opus only for
// work that clearly doesn't, unsure = Fable, an unknown model is an error (Brett, Nov 21 2026). One registry, every reader.
//   node framework/spec/check-model-policy.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as P from '../core/model-policy.mjs';
import { suggestModel } from '../cli/plan.mjs';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));
let n = 0; const t = (name, fn) => { try { fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };

t('the policy: Opus or Fable allowed, nothing else; default Opus, foundation Fable', () => {
  assert.deepEqual([...P.ALLOWED_MODELS], ['opus', 'fable']);
  assert.equal(P.DEFAULT_MODEL, 'opus'); assert.equal(P.FOUNDATION_MODEL, 'fable');
  assert.ok(P.ALLOWED_MODELS.every((m) => P.MODEL_TIERS.includes(m) && P.MODEL_IDS[m] && P.MODEL_LABELS[m]));
});
t('the snapshot Python readers use matches the registry (run axf schemas)', () => assert.deepEqual(read('framework/schemas/model-policy.json'), P.MODEL_POLICY));
t('modelKey reads every spelling', () => {
  assert.equal(P.modelKey('Opus'), 'opus'); assert.equal(P.modelKey('[Fable] do x'), 'fable'); assert.equal(P.modelKey('claude-sonnet-5-5'), 'sonnet'); assert.equal(P.modelKey('gpt'), '');
});
const FABLE_SPELLINGS = ['fable', 'Fable', 'FABLE', ' Fable ', '[Fable]', 'Fable 5.1', 'Fable 5.2', 'claude-fable-5-1', 'claude-fable-5-2', 'claude-fable-5-2[1m]', 'CLAUDE-FABLE-6-0', 'claude-fable-latest'];
const UNKNOWN_MODELS = ['gpt', 'gpt-5', 'nope', 'claude-3', 'auto', 'best', '<synthetic>', 'fabel', 'opsu'];
t('any spelling of Fable is Fable: key, step name, id, allowed, coerced', () => {
  for (const s of FABLE_SPELLINGS) {
    assert.equal(P.modelKey(s), 'fable', s); assert.equal(P.requireModel(s), 'fable', s); assert.equal(P.coerceModel(s), 'fable', s);
    assert.equal(P.stepModelName(s), 'Fable', s); assert.equal(P.modelId(s), 'claude-fable-5-2', s); assert.ok(P.modelAllowed(s), s); assert.equal(P.modelProblem(s), '', s);
  }
  for (const s of ['opus', 'Opus', 'OPUS', 'Opus 5.5', 'claude-opus-5-5', '[Opus]']) { assert.equal(P.requireModel(s), 'opus', s); assert.equal(P.stepModelName(s), 'Opus', s); assert.equal(P.modelId(s), 'claude-opus-5-5', s); }
  assert.deepEqual([...P.STEP_MODEL_NAMES], ['Opus', 'Fable']);
});
t('"Fable" resolves to the current Fable model, claude-fable-5-2 (not 5.1)', () => {
  assert.equal(P.MODEL_IDS.fable, 'claude-fable-5-2'); assert.equal(P.MODEL_LABELS.fable, 'Fable 5.2'); assert.equal(P.modelId('Fable'), 'claude-fable-5-2');
  assert.equal(P.modelId('claude-fable-5-1'), 'claude-fable-5-2', 'an old pinned id runs the current Fable');
  assert.ok(!JSON.stringify(P.MODEL_POLICY).includes('fable-5-1') && !JSON.stringify(P.MODEL_POLICY).includes('Fable 5.1'), 'no 5.1 left in the registry');
  assert.equal(read('framework/schemas/model-policy.json').ids.fable, 'claude-fable-5-2', 'the snapshot Python readers use');
});
t('an unknown model is an error, never a silent Opus', () => {
  for (const s of UNKNOWN_MODELS) {
    assert.equal(P.modelKey(s), '', s);
    for (const strict of [P.requireModel, P.modelId, P.stepModelName, (m) => P.requireModel('', { fallback: m }), (m) => P.stepModelName('', { fallback: m }), (m) => P.workModel('rename a file', { floor: m }), (m) => P.workModel('rename a file', { pin: m })]) {
      assert.throws(() => strict(s), (e) => e instanceof P.ModelError && e.code === 'model-unknown' && e.message.includes('not a Claude model'), s);
    }
    assert.notEqual(P.coerceModel(s), 'opus', `${s}: the tolerant reader never says Opus`); assert.equal(P.coerceModel(s), 'fable', s); assert.equal(P.coerceModel(s, 'opus'), 'fable', `${s}: a fallback is for a missing model only`);
    assert.ok(!P.modelAllowed(s), s); assert.match(P.modelProblem(s), /not a Claude model/, s);
    assert.equal(P.modelRank(s), -1); assert.equal(P.switchKind(s, 'Opus'), '');
  }
  for (const none of ['', '   ', null, undefined]) {
    assert.throws(() => P.requireModel(none), (e) => e instanceof P.ModelError && e.code === 'model-missing', 'no model is not Opus either');
    assert.throws(() => P.modelId(none), P.ModelError);
    assert.equal(P.requireModel(none, { fallback: 'Fable' }), 'fable'); assert.equal(P.coerceModel(none), 'opus', 'missing (not unknown) reads as the default'); assert.equal(P.coerceModel(none, 'fable'), 'fable');
    assert.equal(P.stepModelName(none), 'Fable', 'a step with no model and no words: unsure = Fable'); assert.equal(P.stepModelName(none, { text: 'rename the header' }), 'Opus'); assert.equal(P.stepModelName(none, { fallback: 'opus' }), 'Opus');
  }
});
t('blocked models are coerced UP to the cheapest allowed model, never down', () => {
  assert.equal(P.coerceModel('haiku'), 'opus'); assert.equal(P.coerceModel('sonnet'), 'opus'); assert.equal(P.coerceModel('opus'), 'opus'); assert.equal(P.coerceModel('fable'), 'fable');
  assert.equal(P.coerceModel(undefined, 'fable'), 'fable');
  assert.equal(P.modelId('Sonnet 5.5'), 'claude-opus-5-5'); assert.equal(P.requireModel('haiku'), 'opus'); assert.equal(P.stepModelName('Sonnet'), 'Opus');
});
t('modelProblem names the rule', () => {
  assert.equal(P.modelProblem('opus'), ''); assert.match(P.modelProblem('sonnet'), /never Sonnet 5\.5/); assert.match(P.modelProblem('gpt'), /not a Claude model/);
  assert.ok(!P.modelAllowed('haiku') && P.modelAllowed('Fable'));
});
t('foundation work goes to Fable', () => {
  assert.equal(P.modelForWork('new asset type + schema and migration'), 'fable'); assert.equal(P.modelForWork('kernel engine twin'), 'fable');
  assert.equal(P.modelForWork('tidy the settings page copy'), 'opus');
});
// Brett's model rule (Nov 21 2026): Fable for anything that might need it, Opus only when it clearly doesn't, unsure = Fable.
const FABLE_WORK = {
  audits: ['Audit the console plugins', 'Deep audit of the handoff path'],
  debugging: ['Debug the voice overlay', 'Fix the bug where the tab closes itself', 'The Send dialog crashes on empty plans', 'Find why step s3 is stuck', 'Failing test in check-card', 'Fix the regression in the nav'],
  'root-cause work': ['Root-cause the 502s on deploy', 'Find the root cause of the double commit', 'Investigate the slow first paint', 'Diagnose the heartbeat gap'],
  'pipeline / orchestrator / lander / builds-store code': ['Change the pipeline status rollup', 'Pipeline 2.0: retry ladder', 'Orchestrator brief gets the plan items', 'Dispatcher picks the account', 'Auto-lander re-checks main', 'Lander: hold on red', 'Builds store: status derivation', 'builds-store-core normStep', 'Watchdog requeue rule', 'Edit _claude/builds/store.json reader'],
  'merges and conflicts': ['Merge main into the branch', 'Resolve the merge conflict in ui.tsx', 'Fix conflicts after the rebase', 'Rebase onto main', 'Merge queue ordering'],
  'CI fixes': ['Fix CI', 'CI is red on main', 'ci: speed up the check job', 'Fix the GitHub Actions workflow', 'Add a workflow step for the spec checks'],
  security: ['Security review of the relay', 'Rotate the vault key', 'Auth for the phone pairing', 'Stop the API key leaking into logs', 'Secrets scan', 'Harden the access token check', 'Fix the permission check on approvals'],
  Android: ['Android: approvals screen', 'Kotlin twin of the validator', 'Fix the Gradle build', 'Sign the APK'],
  architecture: ['Architecture for live sync', 'Redesign the plugin loader', 'Refactor the session store', 'Rewrite the tab manager'],
  'judgment calls': ['Decide which store owns the status', 'Make the judgment call on retries', 'Weigh the trade-offs of polling', 'A decision on the cache key'],
  'foundation work': ['Write the JSON schema', 'New asset type', 'Data model for notes', 'Contract for the build hook', 'Kernel scheduler', 'Engine rules', 'Regenerate fixtures', 'Store migration', 'Cross-app protocol', 'The spec for plan-build'],
  'unsure (no word either way)': ['Add a button', 'Notes and tasks, round 2', 'Make the list faster', 'Phone connect tabs', 'Wire the Send dialog to the server', 'x', ''],
  'a Fable word next to an Opus word (might need it wins)': ['Rename the pipeline status field', 'Docs for the merge queue', 'Copy edit the security page', 'Move the files of the builds store', 'Simple styling fix that breaks on Android', 'Boilerplate for a new engine'],
};
const OPUS_WORK = {
  renames: ['Rename the Notes tab to Notebook', 'Renaming the helper to formatDate'],
  'copy edits': ['Copy edit the welcome page', 'Tidy the settings page copy', 'Fix the typo in the footer', 'Reword the empty state', 'Change the button label to Send'],
  'moving files': ['Move the files into src/lib', 'Move files to the shared folder', 'Moving the folder under web/'],
  'simple styling': ['Simple styling of the header', 'Fix the toolbar padding', 'Tweak the card margin and spacing', 'Change the badge colour', 'CSS for the chip row', 'Swap the icon'],
  docs: ['Update the README', 'Docs for the notes plugin', 'Write the documentation for skins', 'Add comments to the date helper', 'Changelog entry'],
  boilerplate: ['Boilerplate for the new plugin page', 'Scaffold the settings tab', 'Stub the empty page'],
};
t('Fable for anything that might need it; unsure = Fable', () => {
  for (const [kind, lines] of Object.entries(FABLE_WORK)) for (const text of lines) {
    const r = P.workModel(text); assert.equal(r.model, 'fable', `${kind}: "${text}" → ${r.model} (${r.why})`); assert.equal(P.modelForWork(text), 'fable'); assert.equal(P.stepModelName('', { text }), 'Fable');
  }
  assert.equal(P.MODEL_POLICY.work.unsure, 'fable'); assert.match(P.workModel('Add a button').why, /unsure/); assert.equal(P.workModel('Fix CI').word, 'ci');
});
t('Opus only for work that clearly does not need Fable', () => {
  for (const [kind, lines] of Object.entries(OPUS_WORK)) for (const text of lines) {
    const r = P.workModel(text); assert.equal(r.model, 'opus', `${kind}: "${text}" → ${r.model} (${r.why})`); assert.ok(r.word, 'names the word that decided'); assert.equal(P.stepModelName('', { text }), 'Opus');
  }
});
t('words match whole words only, in any case', () => {
  assert.equal(P.modelForWork('Change the special-case padding'), 'opus', '"spec" is not in "special"'); assert.equal(P.modelForWork('Rename the circle icon'), 'opus', '"ci" is not in "circle"');
  assert.equal(P.modelForWork('Reword the authors line'), 'opus', '"auth" is not in "authors"'); assert.equal(P.modelForWork('RENAME THE TAB'), 'opus'); assert.equal(P.modelForWork('FIX ci'), 'fable');
});
t('one word list: the registry holds it, the exports are built from it, and the snapshot carries it', () => {
  const w = P.MODEL_POLICY.work;
  assert.ok(Array.isArray(w.fable) && w.fable.length > 40 && Array.isArray(w.opus) && w.opus.length > 10);
  for (const frag of [...w.fable, ...w.opus]) assert.doesNotThrow(() => new RegExp(frag, 'i'), frag);
  assert.equal(new Set(w.fable).size, w.fable.length, 'no duplicate Fable words'); assert.equal(new Set(w.opus).size, w.opus.length, 'no duplicate Opus words');
  for (const frag of w.fable) assert.ok(P.FABLE_WORDS.source.includes(frag), frag);
  for (const frag of w.opus) assert.ok(P.OPUS_WORDS.source.includes(frag), frag);
  assert.equal(P.FOUNDATION_WORDS, P.FABLE_WORDS, 'the old name is the same list, not a second one');
  assert.deepEqual(read('framework/schemas/model-policy.json').work, w);
  for (const k of ['audits', 'debugging', 'root-cause', 'pipeline', 'orchestrator', 'lander', 'builds-store', 'merges', 'conflicts', 'CI', 'security', 'Android', 'architecture', 'judgment', 'renames', 'copy edits', 'moving files', 'styling', 'docs', 'boilerplate', 'Unsure = Fable', 'never a silent Opus']) assert.ok(P.MODEL_POLICY.rule.includes(k), `the rule names ${k}`);
});
t('a build-level model is a floor and a step pin is kept: words raise, nothing lowers', () => {
  assert.equal(P.modelForWork('Rename the tab', { floor: 'Fable' }), 'fable', '"all Fable" build'); assert.match(P.workModel('Rename the tab', { floor: 'FABLE' }).why, /build is set to Fable/);
  assert.equal(P.modelForWork('Rename the tab', { floor: 'opus' }), 'opus'); assert.equal(P.modelForWork('Fix CI', { floor: 'opus' }), 'fable', 'an Opus floor never lowers Fable work');
  assert.equal(P.modelForWork('Rename the tab', { floor: '' }), 'opus', 'no floor ("auto")'); assert.equal(P.modelForWork('Rename the tab', { pin: 'claude-fable-5-2' }), 'fable', 'a step pinned to Fable stays Fable');
  assert.equal(P.modelForWork('Fix CI', { pin: 'Opus' }), 'fable', 'an Opus pin on Fable work is raised');
  assert.equal(P.higherModel('Opus', 'fable'), 'fable'); assert.equal(P.higherModel('Fable', 'opus'), 'fable'); assert.equal(P.higherModel('', 'opus'), 'opus'); assert.equal(P.higherModel('gpt', ''), '');
});

// readers
t('the plan model picker never suggests Sonnet', () => {
  for (const f of [{ id: 'x.a', title: 'Icon pack', effort: 'S' }, { id: 'x.b', title: 'Kernel migration', area: 'Kernel' }, { id: 'x.c', title: 'Server auth' }, { id: 'x.d', title: 'Anything else' }]) {
    assert.ok(P.modelAllowed(suggestModel(f).model), `${f.title}: ${suggestModel(f).model}`);
  }
});
t('every agent roster runs only on allowed models', () => {
  // found, not named: a plugin is never referenced by folder outside itself (plugin-lifecycle@1); none installed = nothing to check
  const plugins = 'apps/console-web/plugins';
  const rosters = readdirSync(join(ROOT, plugins)).map((f) => `${plugins}/${f}/agents/roster.json`).filter((f) => existsSync(join(ROOT, f)));
  for (const f of rosters) for (const a of read(f).agents) for (const m of a.models) assert.ok(P.modelAllowed(m), `${f} ${a.id}: ${m}`);
});

// model switches (Brett, Nov 3 2026): "You can downgrade, but you can't upgrade."
t('one ordered ranking: Fable above Opus; upgrades need approval, downgrades are recorded', () => {
  assert.ok(P.modelRank('fable') > P.modelRank('opus')); assert.equal(P.modelRank('Opus 5.5'), P.MODEL_TIERS.indexOf('opus')); assert.equal(P.modelRank('gpt'), -1);
  assert.equal(P.switchKind('Opus', 'Fable'), 'upgrade'); assert.equal(P.switchKind('Fable', 'Opus'), 'downgrade'); assert.equal(P.switchKind('opus', 'Opus'), 'same'); assert.equal(P.switchKind('x', 'Opus'), '');
  assert.deepEqual([P.MODEL_POLICY.switches.upgrade, P.MODEL_POLICY.switches.downgrade], ['approval', 'record']);
});
console.log(`model-policy: ${n} checks passed`);
