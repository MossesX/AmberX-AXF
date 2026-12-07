#!/usr/bin/env node
/**
 * gate-rules@1 conformance: the default rule set (with its ciSkip section: when a build may land without CI), the
 * migration from today's push banner lander settings, the migration of a saved set (joinDefaults), evaluate
 * verdicts (green, red CI, UI Review held, code clash, draft, held by hand, a warn rule), lander-state@1 from the merge
 * queue, validation, and the schema snapshots. Also the merge right after a green fix PR (`fixed-by-pr` with no CI run),
 * the `post-merge-smoke` rule and its settings, and the outcome `fix-merge-failed`.
 *   node framework/spec/check-gate-rules.mjs           check
 *   node framework/spec/check-gate-rules.mjs --write   regenerate fixtures/gate-rules.json's expected outputs
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as G from '../core/gate-rules.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const FIX = join(ROOT, 'framework/spec/fixtures/gate-rules.json');
const WRITE = process.argv.includes('--write');
const rd = (p) => readFileSync(join(ROOT, p), 'utf8');
let n = 0; const t = (name, fn) => { try { fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const AT = '2026-11-15T12:00:00Z';

// ------------------------------------------------------------------ inputs

/** The push banner's config.json as the lander reads it on Nov 15 2026 (autoLand off since Nov 4, batch queue, UI hold on). */
const CONFIG_TODAY = { autoLand: false, landWaitUi: true, mergeQueue: true, queueMode: 'batch', queueDepth: 3, batchSize: 8, quietHours: { from: 23, to: 7 } };
/** The same file once build auto-lander-controls-in-the-gate-plugin (#705) lands: the one switch and serial mode. */
const CONFIG_705 = { autoLand: false, landWaitUi: true, mergeQueue: true, queueMode: 'batch', batchSize: 8, autoLander: { enabled: true, mode: 'serial' } };
/** UI hold switched off and the stack queue two deep, as a hand might set it. */
const CONFIG_HAND = { landWaitUi: false, queueMode: 'stack', queueDepth: 2, autoLander: { enabled: false, mode: 'merge-queue' } };
/** The auto-lander tuned by hand (Nov 16 2026 keys): five tries, two minutes before the second, no fix sessions. */
const CONFIG_AUTO = { autoLander: { enabled: true, mode: 'serial', maxAttempts: 5, backoffMin: 2, fix: false } };
/** A rule set saved before the auto-lander rule existed (the first eight defaults, rev 4). */
const SAVED_EIGHT = (() => { const s = G.defaultRuleSet({ at: AT }); return { ...s, rev: 4, rules: s.rules.filter((r) => r.id !== 'auto-lander' && r.id !== 'post-merge-smoke') }; })();
/** A rule set saved before the post-merge-smoke rule existed (Dec 2 2026): the nine rules before it, the auto-lander tuned by hand, rev 12. */
const SAVED_NINE = (() => { const s = G.defaultRuleSet({ at: AT }); return { ...s, rev: 12, updatedBy: 'brett', rules: s.rules.filter((r) => r.id !== 'post-merge-smoke').map((r) => (r.id === 'auto-lander' ? { ...r, settings: { ...r.settings, maxAttempts: 5 } } : r)) }; })();
/** The smoke rule as a hand might leave it: switched off with a 5 minute timeout; and with settings nobody should trust. */
const SMOKE_OFF_SET = (() => { const s = G.defaultRuleSet({ at: AT }); for (const r of s.rules) if (r.id === 'post-merge-smoke') { r.enabled = false; r.settings = { ...r.settings, timeoutMin: 5 }; } return s; })();
const SMOKE_BAD_SET = (() => { const s = G.defaultRuleSet({ at: AT }); for (const r of s.rules) if (r.id === 'post-merge-smoke') r.settings = { timeoutMin: 600, checks: ['console-health', 'nope', 'lander'] }; return s; })();
/** A rule set saved before the ciSkip section existed (Nov 28 2026): migrated from config.json, UI Review off, the batch queue tuned by hand, rev 7. */
const SAVED_NO_SKIP = (() => { const { ciSkip, ...s } = G.migrate(CONFIG_HAND, { at: '2026-11-20T09:00:00Z' }); return { ...s, rev: 7, updatedBy: 'brett', rules: s.rules.map((r) => (r.id === 'ci-green' ? { ...r, settings: { ...r.settings, noRunMin: 25 }, updatedBy: 'brett' } : r)) }; })();
/** A ciSkip section saved with only some of its keys: docs-only decided by the gate, a rule and a key added later, Opus for the fix; the rest is missing. */
const SAVED_PART_SKIP = { ...G.defaultRuleSet({ at: AT }), rev: 9, ciSkip: { enabled: false, rules: { 'docs-only': { decide: 'auto', paths: ['**/*.md'] }, 'generated-only': { decide: 'auto' } }, fixForwardModel: 'Opus', note: 'tuned Nov 28' } };
/** The size cap (Dec 5 2026: the default is 0 = no cap, one PR per build). A set with the auto-lander rule's settings changed. */
const capSet = (over, extra = {}) => { const s = G.defaultRuleSet({ at: AT }); return { ...s, rev: 14, ...extra, rules: s.rules.map((r) => (r.id === 'auto-lander' ? { ...r, settings: { ...r.settings, ...over } } : r)) }; };
/** Saved while 20,000 was the default; 20,000 Brett set by hand; another number set by hand with no name on it; a cap nobody should trust. */
const SAVED_CAP_OLD = capSet({ sizeCapLines: 20000 });
const SAVED_CAP_HAND_20K = capSet({ sizeCapLines: 20000, sizeCapSetBy: 'brett' }, { updatedBy: 'brett' });
const SAVED_CAP_HAND = capSet({ sizeCapLines: 6000 }, { updatedBy: 'brett' });
const SAVED_CAP_BAD = capSet({ sizeCapLines: -5 });
/** ciSkip sections that must not pass validation or must fall back to the safe side. */
const CI_SKIP_BAD = { enabled: 'yes', rules: { 'docs-only': { decide: 'always' }, 'Bad Id': { decide: 'auto' } }, holdMainUntilGreen: 0, fixForwardModel: 'Sonnet', repullAfterPatch: null };

const SNAPSHOTS = {
  green: { number: 701, title: 'Skins: hot-swap tokens', build: 'skins-hot-swap', branch: 'claude/skins-hot-swap', head: 'a701a701a701a701a701a701a701a701a701a701', ci: 'success', ui: '' },
  redCi: { number: 702, title: 'Help: coverage gate', build: 'help-coverage-gate', head: 'b702b702b702b702b702b702b702b702b702b702', ci: 'failure', failing: ['android / check-theme', 'android / conformance tests'], ui: '' },
  redCiSerial: { number: 702, head: 'b702b702b702b702b702b702b702b702b702b702', ci: 'failure', failing: ['android / check-controls'] },
  ciRunning: { number: 706, head: 'c706c706c706c706c706c706c706c706c706c706', ci: 'running' },
  uiWaiting: { number: 703, title: 'UI Review: phone shots', build: 'ui-review-phone-shots', head: 'c703c703c703c703c703c703c703c703c703c703', ci: 'success', ui: 'waiting' },
  uiChanges: { number: 703, head: 'c703c703c703c703c703c703c703c703c703c703', ci: 'success', ui: 'changes' },
  clash: { number: 704, title: 'Console: dock sizes', build: 'console-dock-sizes', head: 'd704d704d704d704d704d704d704d704d704d704', ci: 'none', conflicts: ['framework/ui/axf.css', 'apps/console-web/src/App.tsx'], dataConflicts: ['_claude/builds/store.json'] },
  dataClashOnly: { number: 707, head: 'e707e707e707e707e707e707e707e707e707e707', ci: 'success', dataConflicts: ['_claude/builds/store.json', 'framework/spec/fixtures/theme.json'] },
  draft: { number: 705, head: 'f705f705f705f705f705f705f705f705f705f705', ci: 'none', draft: true },
  heldByHand: { number: 701, head: 'a701a701a701a701a701a701a701a701a701a701', ci: 'success', landHeld: 'waiting for the skins build' },
  kicked: { number: 537, head: 'e537e537e537e537e537e537e537e537e537e537', ci: 'success', kicked: '#537 broke CI when tested on top of main (failed: android / conformance).' },
  directMerge: { number: 708, head: 'a708a708a708a708a708a708a708a708a708a708', ci: 'success', mergeVia: 'direct' },
  // Brett's one-merge override (gate-direct-merge@1): ordered for 708 at this head; then the head moves and it no longer covers it
  directMergeOverride: { number: 708, head: 'a708a708a708a708a708a708a708a708a708a708', ci: 'success', mergeVia: 'direct', override: { pr: 708, head: 'a708a708a708a708a708a708a708a708a708a708', by: 'Brett', why: 'hotfix for the console login', at: '2026-11-15T11:59:00Z', state: 'merged', mergeSha: 'b708b708b708b708b708b708b708b708b708b708' } },
  directMergeOverrideMoved: { number: 708, head: 'c708c708c708c708c708c708c708c708c708c708', ci: 'success', mergeVia: 'direct', override: { pr: 708, head: 'a708a708a708a708a708a708a708a708a708a708', by: 'Brett', why: 'hotfix for the console login', at: '2026-11-15T11:59:00Z' } },
  directMergeOverrideUnsigned: { number: 708, head: 'a708a708a708a708a708a708a708a708a708a708', ci: 'success', mergeVia: 'direct', override: { pr: 708, head: 'a708a708a708a708a708a708a708a708a708a708', by: '', why: 'a session says so' } },
  // red CI fixed by its own PR (fix-pr@1): 702's one run was red on check-theme and the conformance tests; fix PR #712 landed
  fixedByPr: { number: 702, title: 'Help: coverage gate', build: 'help-coverage-gate', head: 'c702c702c702c702c702c702c702c702c702c702', ci: 'running', fixedBy: { pr: 712, sha: 'f712f712f712f712f712f712f712f712f712f712', head: 'c702c702c702c702c702c702c702c702c702c702', checks: ['android / check-theme', 'android / conformance tests'], results: { 'android / check-theme': 'pass', 'android / conformance tests': 'pass' } } },
  fixNotMerged: { number: 702, head: 'b702b702b702b702b702b702b702b702b702b702', ci: 'failure', failing: ['android / check-theme'], fixedBy: { pr: 712, sha: '', head: '', checks: ['android / check-theme'], results: {} } },
  fixNotMergedIn: { number: 702, head: 'b702b702b702b702b702b702b702b702b702b702', ci: 'failure', failing: ['android / check-theme'], fixedBy: { pr: 712, sha: 'f712f712f712f712f712f712f712f712f712f712', head: 'c702c702c702c702c702c702c702c702c702c702', checks: ['android / check-theme'], results: { 'android / check-theme': 'pass' } } },
  fixStillRed: { number: 702, head: 'c702c702c702c702c702c702c702c702c702c702', ci: 'failure', failing: ['android / conformance tests'], fixedBy: { pr: 712, sha: 'f712f712f712f712f712f712f712f712f712f712', head: 'c702c702c702c702c702c702c702c702c702c702', checks: ['android / check-theme', 'android / conformance tests'], results: { 'android / check-theme': 'pass', 'android / conformance tests': 'fail' } } },
  fixChecksPending: { number: 702, head: 'c702c702c702c702c702c702c702c702c702c702', ci: 'running', fixedBy: { pr: 712, sha: 'f712f712f712f712f712f712f712f712f712f712', head: 'c702c702c702c702c702c702c702c702c702c702', checks: ['android / check-theme', 'android / conformance tests'], results: { 'android / check-theme': 'pass' } } },
  // merged right after the fix (Dec 2 2026, PR 1064 after fix PR 1068): the fix merged green, the original merges as it stands, no CI run on it
  afterFix: { number: 1064, title: 'CI scope: shallow clone', build: 'ci-scope-shallow-clone', head: 'a1064a1064a1064a1064a1064a1064a1064a1064a', ci: 'failure', failing: ['console / plugin tests'], fixedBy: { pr: 1068, sha: 'f1068f1068f1068f1068f1068f1068f1068f1068f', head: 'a1064a1064a1064a1064a1064a1064a1064a1064a', afterFix: true, checks: ['console / plugin tests'] } },
  afterFixHeadMoved: { number: 1064, head: 'b1064b1064b1064b1064b1064b1064b1064b1064b', ci: 'none', fixedBy: { pr: 1068, sha: 'f1068f1068f1068f1068f1068f1068f1068f1068f', head: 'a1064a1064a1064a1064a1064a1064a1064a1064a', afterFix: true, checks: ['console / plugin tests'] } },
  afterFixNotMerged: { number: 1064, head: 'a1064a1064a1064a1064a1064a1064a1064a1064a', ci: 'failure', failing: ['console / plugin tests'], fixedBy: { pr: 1068, sha: '', head: 'a1064a1064a1064a1064a1064a1064a1064a1064a', afterFix: true, checks: ['console / plugin tests'] } },
  // the smoke test on main after that merge: running, passed, and failed with the merge reverted and a Fable fix build on it
  smokeRunning: { number: 1064, head: 'a1064a1064a1064a1064a1064a1064a1064a1064a', ci: 'failure', fixedBy: { pr: 1068, sha: 'f1068f1068f1068f1068f1068f1068f1068f1068f', head: 'a1064a1064a1064a1064a1064a1064a1064a1064a', afterFix: true, checks: ['console / plugin tests'] }, smoke: { state: 'running', mergeSha: 'e1064e1064e1064e1064e1064e1064e1064e1064e' } },
  smokePassed: { number: 1064, head: 'a1064a1064a1064a1064a1064a1064a1064a1064a', ci: 'failure', fixedBy: { pr: 1068, sha: 'f1068f1068f1068f1068f1068f1068f1068f1068f', head: 'a1064a1064a1064a1064a1064a1064a1064a1064a', afterFix: true, checks: ['console / plugin tests'] }, smoke: { state: 'passed', mergeSha: 'e1064e1064e1064e1064e1064e1064e1064e1064e' } },
  smokeFailed: { number: 1064, build: 'ci-scope-shallow-clone', head: 'a1064a1064a1064a1064a1064a1064a1064a1064a', ci: 'failure', fixedBy: { pr: 1068, sha: 'f1068f1068f1068f1068f1068f1068f1068f1068f', head: 'a1064a1064a1064a1064a1064a1064a1064a1064a', afterFix: true, checks: ['console / plugin tests'] }, smoke: { state: 'failed', mergeSha: 'e1064e1064e1064e1064e1064e1064e1064e1064e', revertSha: 'd1064d1064d1064d1064d1064d1064d1064d1064d', failed: ['lander', 'console-health'], fixBuild: 'fix-ci-scope-shallow-clone-2' } },
  namedChecks: { number: 709, head: 'b709b709b709b709b709b709b709b709b709b709', ci: 'failure', failing: ['lint'], checks: { theme: 'pass', controls: 'pass', toolbars: 'fail', tests: 'pass' } },
};

/** The default set with UI Review as a warning and the toolbars rule off: a warn never blocks, an off rule is skipped. */
const SOFT_SET = (() => { const s = G.defaultRuleSet({ at: AT }); for (const r of s.rules) { if (r.id === 'ui-review') r.severity = 'warn'; if (r.id === 'toolbars') r.enabled = false; } return s; })();
/** Two rules handed to axf-molly. */
const SPLIT_SET = (() => { const s = G.defaultRuleSet({ at: AT }); for (const r of s.rules) if (r.id === 'ci-green' || r.id === 'tests') r.owner = 'axf-molly'; return s; })();

/** A merge queue as the runner left it: one batch under test, one behind it with a data clash, one held by UI Review, one kicked, two landed. */
const QUEUE = {
  $axf: 'merge-queue@1', at: '2026-11-15T11:57:00Z', on: true, mode: 'batch',
  items: [
    { pr: 540, title: 'Skins: hot-swap tokens', url: 'https://github.com/MossesX/AmberX-AXF/pull/540', branch: 'claude/skins-hot-swap', head: 'a540a540a540a540a540a540a540a540a540a540', build: 'skins-hot-swap', state: 'testing', ci: 'running', startedAt: '2026-11-15T11:50:00Z', runUrl: 'https://github.com/MossesX/AmberX-AXF/actions/runs/9001', why: '' },
    { pr: 543, title: 'Notes: nested lists', url: 'https://github.com/MossesX/AmberX-AXF/pull/543', branch: 'claude/notes-nested', head: 'c543c543c543c543c543c543c543c543c543c543', build: 'notes-nested-lists', state: 'waiting', ci: '', why: 'conflicts in code with #540; goes in the next batch' },
    { pr: 539, title: 'Push banner: quiet hours', url: 'https://github.com/MossesX/AmberX-AXF/pull/539', branch: 'claude/quiet-hours', head: 'd539d539d539d539d539d539d539d539d539d539', build: 'push-quiet-hours', state: 'waiting', ci: '', why: '' },
  ],
  waiting: [
    { pr: 544, title: 'UI Review: phone shots', branch: 'claude/phone-shots', head: 'a544a544a544a544a544a544a544a544a544a544', build: 'ui-review-phone-shots', state: 'held', why: 'its screenshots wait for Brett in UI Review' },
    { pr: 537, title: 'Voice: wake word', branch: 'claude/wake-word', head: 'e537e537e537e537e537e537e537e537e537e537', build: 'voice-wake-word', state: 'kicked', why: 'kicked out: #537 broke CI when tested on top of main (failed: android / conformance). Push a fix and it rejoins by itself.' },
    { pr: 545, title: 'Draft: nothing yet', head: 'b545b545b545b545b545b545b545b545b545b545', state: 'held', why: 'it is a draft' },
    { pr: 535, title: 'Console: dock sizes', head: 'f535f535f535f535f535f535f535f535f535f535', build: 'console-dock-sizes', state: 'held', why: 'taken out of the queue by hand (waiting for the skins build)' },
  ],
  merged: [{ pr: 538, at: '2026-11-15T11:40:00Z' }, { pr: 536, at: '2026-11-15T11:40:00Z' }],
};
const CONTROL = { $axf: 'merge-queue-control@1', removed: { 535: { why: 'waiting for the skins build', head: 'f535f535f535f535f535f535f535f535f535f535' } } };
const RUNS = [
  { $axf: 'auto-lander-run@1', startedAt: '2026-11-15T11:51:00Z', finishedAt: '2026-11-15T11:51:20Z', result: 'idle', mode: 'batch', reason: 'queue-empty', reasonText: 'Nothing is ready to land.', landing: null, merged: [], waiting: 0 },
  { $axf: 'auto-lander-run@1', startedAt: '2026-11-15T11:54:00Z', finishedAt: '2026-11-15T11:54:30Z', result: 'landing', mode: 'batch', reason: 'ci-waiting', reasonText: 'Waiting for CI on the PR being landed.', landing: { pr: 540, title: 'Skins: hot-swap tokens', build: 'skins-hot-swap', ci: 'running' }, merged: [], waiting: 2 },
];

/** Direct merge orders and the PR as GitHub gives it (gate-direct-merge@1). */
const DM_ORDER = { pr: 708, head: 'a708a708a708a708a708a708a708a708a708a708', by: 'Brett', why: 'hotfix for the console login' };
const DM_PR = { number: 708, state: 'open', draft: false, merged: false, head: { sha: 'a708a708a708a708a708a708a708a708a708a708', repo: { full_name: 'o/r' } }, base: { ref: 'main', repo: { full_name: 'o/r' } } };
const DM_PR_BAD = { number: 708, state: 'closed', draft: true, merged: false, head: { sha: 'c708c708c708c708c708c708c708c708c708c708', repo: { full_name: 'fork/r' } }, base: { ref: 'dev', repo: { full_name: 'o/r' } } };
const IN = { DM_ORDER, DM_PR, DM_PR_BAD, CONFIG_TODAY, CONFIG_705, CONFIG_HAND, CONFIG_AUTO, SAVED_EIGHT, SAVED_NINE, SMOKE_OFF_SET, SMOKE_BAD_SET, SAVED_NO_SKIP, SAVED_PART_SKIP, SAVED_CAP_OLD, SAVED_CAP_HAND_20K, SAVED_CAP_HAND, SAVED_CAP_BAD, CI_SKIP_BAD, SNAPSHOTS, SOFT_SET, SPLIT_SET, QUEUE, CONTROL, RUNS, AT };

// ------------------------------------------------------------------ outputs

function run() {
  const set = G.defaultRuleSet({ at: AT });
  return {
    defaultRuleSet: set,
    migrate: { today: G.migrate(CONFIG_TODAY, { at: AT }), after705: G.migrate(CONFIG_705, { at: AT }), byHand: G.migrate(CONFIG_HAND, { at: AT }), auto: G.migrate(CONFIG_AUTO, { at: AT }), empty: G.migrate({}, { at: AT }) },
    joinDefaults: { savedEight: G.joinDefaults(SAVED_EIGHT, { at: AT }), complete: G.joinDefaults(set, { at: AT }), noSkip: G.joinDefaults(SAVED_NO_SKIP, { at: AT }), partSkip: G.joinDefaults(SAVED_PART_SKIP, { at: AT }), savedNine: G.joinDefaults(SAVED_NINE, { at: AT }), capOld: G.joinDefaults(SAVED_CAP_OLD, { at: AT }), capHand20k: G.joinDefaults(SAVED_CAP_HAND_20K, { at: AT }), capHand: G.joinDefaults(SAVED_CAP_HAND, { at: AT }) },
    sizeCap: { defaults: G.sizeCapFrom(set), old: G.sizeCapFrom(SAVED_CAP_OLD), oldJoined: G.sizeCapFrom(G.joinDefaults(SAVED_CAP_OLD, { at: AT })), hand: G.sizeCapFrom(SAVED_CAP_HAND), bad: G.sizeCapFrom(SAVED_CAP_BAD), noRule: G.sizeCapFrom(SAVED_EIGHT), nothing: G.sizeCapFrom(null), setTo: G.setSizeCap(set, 20000, { at: AT, by: 'brett' }), setBad: G.setSizeCap(set, 12.5, { at: AT, by: 'brett' }), badErrors: G.ruleSetErrors(SAVED_CAP_BAD) },
    postMergeSmoke: { defaults: G.postMergeSmokeFrom(set), off: G.postMergeSmokeFrom(SMOKE_OFF_SET), bad: G.postMergeSmokeFrom(SMOKE_BAD_SET), noRule: G.postMergeSmokeFrom(SAVED_NINE), nothing: G.postMergeSmokeFrom(null) },
    evaluateSmokeOff: { smokeFailed: G.evaluate(SMOKE_OFF_SET, SNAPSHOTS.smokeFailed, { at: AT }), afterFix: G.evaluate(SMOKE_OFF_SET, SNAPSHOTS.afterFix, { at: AT }) },
    waitingFixMergeFailed: G.normWaiting({ pr: 1064, build: 'ci-scope-shallow-clone', state: 'fix-merge-failed', rule: 'post-merge-smoke', reason: 'the smoke test on main failed right after its merge (lander, console-health): the merge is reverted and fix-ci-scope-shallow-clone-2 has it.', fixMergeFailure: { at: AT, mergeSha: 'e1064e1064e1064e1064e1064e1064e1064e1064e', revertSha: 'd1064d1064d1064d1064d1064d1064d1064d1064d', failed: ['lander', 'console-health', 'lander'], fixBuild: 'fix-ci-scope-shallow-clone-2' } }),
    ciSkip: { defaults: G.normCiSkip(undefined), bad: G.normCiSkip(CI_SKIP_BAD), badErrors: G.ciSkipErrors(CI_SKIP_BAD), notAnObject: G.ciSkipErrors([]), setErrors: G.ruleSetErrors({ ...set, ciSkip: { ...set.ciSkip, rules: { 'docs-only': { decide: 'auto' } } } }) },
    landerSettings: { today: G.landerSettingsFrom(CONFIG_TODAY), after705: G.landerSettingsFrom(CONFIG_705), byHand: G.landerSettingsFrom(CONFIG_HAND), empty: G.landerSettingsFrom({}) },
    evaluate: Object.fromEntries(Object.entries(SNAPSHOTS).map(([k, s]) => [k, G.evaluate(set, s, { at: AT })])),
    directMerge: {
      ruleOff: G.evaluate({ ...set, rules: set.rules.map((r) => (r.id === 'merge-queue-only' ? { ...r, enabled: false } : r)) }, SNAPSHOTS.directMerge, { at: AT }),
      orderErrors: { good: G.directMergeOrderErrors(DM_ORDER), empty: G.directMergeOrderErrors({}), shortSha: G.directMergeOrderErrors({ ...DM_ORDER, head: 'a708a70' }) },
      check: { good: G.directMergeCheck(DM_ORDER, DM_PR), bad: G.directMergeCheck(DM_ORDER, DM_PR_BAD), merged: G.directMergeCheck(DM_ORDER, { ...DM_PR, state: 'closed', merged: true }), none: G.directMergeCheck(DM_ORDER, null) },
      norm: { good: G.normDirectMerge({ ...DM_ORDER, at: AT, state: 'merged', mergeSha: 'b708' }), noBy: G.normDirectMerge({ ...DM_ORDER, by: '' }), notObject: G.normDirectMerge('708') },
    },
    evaluateSerial: G.evaluate(G.migrate(CONFIG_705, { at: AT }), SNAPSHOTS.redCiSerial, { at: AT }),
    evaluateBatch: G.evaluate(G.migrate(CONFIG_TODAY, { at: AT }), SNAPSHOTS.redCi, { at: AT }),
    evaluateSoft: { uiWaiting: G.evaluate(SOFT_SET, SNAPSHOTS.uiWaiting, { at: AT }), uiChanges: G.evaluate(SOFT_SET, SNAPSHOTS.uiChanges, { at: AT }), namedChecks: G.evaluate(SOFT_SET, SNAPSHOTS.namedChecks, { at: AT }) },
    evaluateSplit: { console: G.evaluate(SPLIT_SET, SNAPSHOTS.redCi, { owner: 'console', at: AT }), molly: G.evaluate(SPLIT_SET, SNAPSHOTS.redCi, { owner: 'axf-molly', at: AT }) },
    landerState: {
      running: G.landerStateFrom({ config: CONFIG_TODAY, queue: QUEUE, control: CONTROL, runs: RUNS, at: AT }),
      paused: G.landerStateFrom({ config: CONFIG_TODAY, queue: QUEUE, control: CONTROL, runs: RUNS, pause: { why: 'Brett is landing one by hand', by: 'brett', at: '2026-11-15T11:58:00Z' }, at: AT }),
      off: G.landerStateFrom({ config: CONFIG_HAND, queue: {}, runs: [{ startedAt: AT, finishedAt: AT, result: 'skipped', reason: 'switched-off' }], at: AT }),
      empty: G.landerStateFrom({ at: AT }),
    },
    ruleForWhy: Object.fromEntries(['', 'its screenshots wait for Brett in UI Review', 'UI Review holds it (changes)', 'it conflicts with main in code (framework/ui/axf.css)', 'conflicts in code with #540; goes in the next batch', 'its PR checks are red', 'its PR checks have not run yet', 'its batch went red: tested again in a smaller batch', 'it is a draft', 'it comes from a fork', "couldn't build its queue commit; tried again when its head or main changes", 'taken out of the queue by hand (x)', 'kicked out: #537 broke CI when tested on top of main.', 'the smoke test on main failed right after its merge (lander)'].map((w) => [w || '(empty)', G.ruleForWhy(w)])),
    errors: {
      goodSet: G.ruleSetErrors(set), badRule: G.ruleErrors({ id: 'Bad Id', kind: 'x', enabled: 'yes', severity: 'hard', owner: 'me', settings: [] }),
      dupIds: G.ruleSetErrors({ $axf: G.SET_FRAME, rev: 1, at: AT, rules: [set.rules[0], set.rules[0]] }), notASet: G.ruleSetErrors({ rev: -1, at: 'yesterday' }),
      goodState: G.landerStateErrors(G.landerStateFrom({ config: CONFIG_TODAY, queue: QUEUE, control: CONTROL, runs: RUNS, at: AT })),
      badState: G.landerStateErrors({ $axf: G.STATE_FRAME, at: AT, status: 'paused', paused: false, mode: 'merge-queue', lastRuns: [{ result: 'done', reason: 'why' }], waiting: [{ pr: 0, state: 'zzz', reason: '', rule: 'Bad Rule' }], landing: {} }),
    },
    norm: { rule: G.normRule({ id: 'x', kind: 'nope', severity: 'loud', owner: 'nobody', enabled: 'y', settings: null, source: 'config.json foo' }), run: G.normRun({ startedAt: AT, result: 'landed', mode: 'merge-queue', merged: [1, 0, -2, 'x', 5], reason: 'nope' }) },
  };
}
const actual = run();
if (WRITE) { writeFileSync(FIX, `${JSON.stringify({ $axf: 'gate-rules@1', note: 'Generated by framework/spec/check-gate-rules.mjs --write; every port replays `in` (configs, PR snapshots, rule sets, a merge queue) and must answer `out`.', in: IN, out: actual }, null, 1)}\n`); console.log(`wrote ${FIX}`); }
const fx = JSON.parse(readFileSync(FIX, 'utf8'));
t('fixture inputs are the ones in this file', () => assert.ok(same(fx.in, IN), 'inputs drifted: run with --write'));
for (const k of Object.keys(fx.out)) t(`fixture replay: ${k}`, () => assert.deepEqual(actual[k], fx.out[k]));

// ------------------------------------------------------------------ the rules themselves

const ids = (s) => s.rules.map((r) => r.id);
t('the default set: ten rules in gate order, every one on and console; every gate rule blocks, the auto-lander policy is info', () => {
  assert.deepEqual(ids(actual.defaultRuleSet), ['merge-queue-only', 'ci-green', 'tests', 'theme', 'controls', 'toolbars', 'ui-review', 'clash', 'auto-lander', 'post-merge-smoke']);
  assert.ok(actual.defaultRuleSet.rules.every((r) => r.enabled && r.owner === 'console' && r.source));
  assert.ok(actual.defaultRuleSet.rules.every((r) => r.severity === (r.id === 'auto-lander' ? 'info' : 'block')));
  assert.deepEqual(actual.defaultRuleSet.rules.find((r) => r.id === 'auto-lander').settings, { maxAttempts: 3, backoff: { baseMin: 5, factor: 3, maxMin: 60 }, attemptTimeoutMin: 45, mergeMain: true, fixSessions: true, land: true, escalateTo: 'banner', sizeCapLines: 0 });
  assert.deepEqual(G.ruleSetErrors(actual.defaultRuleSet), []);
  assert.deepEqual(new Set(actual.defaultRuleSet.rules.map((r) => r.kind)), new Set(G.KINDS));
});
t('the default set carries ciSkip: on, docs-only and last-step-only-failure both ask, main held until green, Fable fixes forward, open builds re-pull', () => {
  const c = actual.defaultRuleSet.ciSkip;
  assert.deepEqual(c, { enabled: true, rules: { 'docs-only': { decide: 'ask' }, 'last-step-only-failure': { decide: 'ask' } }, holdMainUntilGreen: true, fixForwardModel: 'Fable', repullAfterPatch: true });
  assert.deepEqual(c, JSON.parse(JSON.stringify(G.CI_SKIP_DEFAULTS))); assert.deepEqual(actual.ciSkip.defaults, c); assert.deepEqual(Object.keys(c.rules), [...G.CI_SKIP_RULE_IDS]);
  assert.deepEqual(G.ciSkipErrors(c), []); assert.deepEqual(G.CI_SKIP_DECIDE, ['ask', 'auto']);
  for (const m of Object.values(actual.migrate)) assert.deepEqual(m.ciSkip, c); // config.json never carried a CI skip setting
  G.defaultRuleSet({ at: AT }).ciSkip.rules['docs-only'].decide = 'auto'; assert.equal(G.defaultRuleSet({ at: AT }).ciSkip.rules['docs-only'].decide, 'ask'); // a fresh copy every time
});
t('a set saved before ciSkip gains the defaults and loses nothing', () => {
  const j = actual.joinDefaults.noSkip; const { joinedSections, ciSkip, ...rest } = j;
  assert.deepEqual(joinedSections, ['ciSkip']); assert.equal(j.joinedDefaults, undefined); assert.deepEqual(ciSkip, actual.defaultRuleSet.ciSkip);
  assert.deepEqual(rest, G.normRuleSet(SAVED_NO_SKIP, AT)); assert.deepEqual(rest.rules, SAVED_NO_SKIP.rules); // every rule, setting, rev and migratedFrom as saved
  assert.equal(j.rev, 7); assert.equal(j.updatedBy, 'brett'); assert.equal(j.rules.find((r) => r.id === 'ci-green').settings.noRunMin, 25); assert.equal(j.rules.find((r) => r.id === 'ui-review').enabled, false);
  assert.deepEqual(j.migratedFrom, SAVED_NO_SKIP.migratedFrom); assert.deepEqual(G.ruleSetErrors(j), []);
  assert.deepEqual(Object.keys(j), Object.keys(G.normRuleSet({ ...SAVED_NO_SKIP, ciSkip: {} }, AT)).concat('joinedSections')); // the section sits where a saved one does
  const again = G.joinDefaults(j, { at: AT }); assert.equal(again.joinedSections, undefined); assert.deepEqual(again, G.normRuleSet(j, AT)); // joining twice changes nothing
  const both = G.joinDefaults({ ...SAVED_NO_SKIP, rules: SAVED_NO_SKIP.rules.filter((r) => r.id !== 'auto-lander') }, { at: AT }); assert.deepEqual(both.joinedDefaults, ['auto-lander']); assert.deepEqual(both.joinedSections, ['ciSkip']);
  assert.deepEqual(actual.joinDefaults.savedEight.ciSkip, actual.defaultRuleSet.ciSkip); assert.equal(actual.joinDefaults.savedEight.joinedSections, undefined);
});
t('a ciSkip section saved in part keeps every value it has and gains the rest', () => {
  const j = actual.joinDefaults.partSkip; const c = j.ciSkip;
  assert.equal(c.enabled, false); assert.equal(c.fixForwardModel, 'Opus'); assert.equal(c.note, 'tuned Nov 28');
  assert.deepEqual(c.rules, { 'docs-only': { decide: 'auto', paths: ['**/*.md'] }, 'last-step-only-failure': { decide: 'ask' }, 'generated-only': { decide: 'auto' } });
  assert.equal(c.holdMainUntilGreen, true); assert.equal(c.repullAfterPatch, true); assert.equal(j.joinedSections, undefined); assert.equal(j.rev, 9); assert.deepEqual(G.ruleSetErrors(j), []);
});
t('a bad ciSkip section is named field by field and normalises to the safe side', () => {
  assert.deepEqual(actual.ciSkip.bad, { enabled: true, rules: { 'docs-only': { decide: 'ask' }, 'last-step-only-failure': { decide: 'ask' } }, holdMainUntilGreen: true, fixForwardModel: 'Fable', repullAfterPatch: true });
  assert.equal(actual.ciSkip.badErrors.length, 7); assert.ok(actual.ciSkip.badErrors.some((e) => /fixForwardModel is one of Fable, Opus/.test(e))); assert.ok(actual.ciSkip.badErrors.some((e) => /last-step-only-failure is missing/.test(e)));
  assert.deepEqual(actual.ciSkip.notAnObject, ['ciSkip is an object']); assert.deepEqual(actual.ciSkip.setErrors, ['ciSkip.rules.last-step-only-failure is missing']);
});
t('migration from today: batch queue, autoLand off, UI hold on, every key named, nothing dropped', () => {
  const m = actual.migrate.today; const mq = m.rules.find((r) => r.id === 'merge-queue-only');
  assert.deepEqual(m.migratedFrom.keys, ['autoLand', 'landWaitUi', 'mergeQueue', 'queueMode', 'queueDepth', 'batchSize']);
  assert.deepEqual(mq.settings, { mode: 'batch', autoLand: false, directMerge: false, depth: 3, batchSize: 8 });
  assert.equal(m.rules.find((r) => r.id === 'ui-review').enabled, true); assert.equal(m.rules.find((r) => r.id === 'ci-green').settings.redJoins, true);
  assert.deepEqual(ids(m), ids(actual.defaultRuleSet)); assert.deepEqual(G.ruleSetErrors(m), []);
  assert.deepEqual(actual.landerSettings.today, { enabled: true, mode: 'batch', autoLand: false, waitUi: true, depth: 3, batchSize: 8 });
});
t('migration after #705: serial mode, CI judged on the head, red never joins', () => {
  const m = actual.migrate.after705;
  assert.equal(m.rules.find((r) => r.id === 'merge-queue-only').settings.mode, 'serial');
  assert.deepEqual(m.rules.find((r) => r.id === 'ci-green').settings, { on: 'head', redJoins: false, noRunMin: 10 });
  assert.deepEqual(actual.landerSettings.after705, { enabled: true, mode: 'serial', autoLand: false, waitUi: true, depth: 3, batchSize: 8 });
});
t('migration by hand: UI hold off becomes the ui-review rule off; the lander off is lander state, not a rule', () => {
  const m = actual.migrate.byHand;
  assert.equal(m.rules.find((r) => r.id === 'ui-review').enabled, false); assert.equal(m.rules.find((r) => r.id === 'merge-queue-only').settings.mode, 'stack');
  assert.equal(m.rules.find((r) => r.id === 'merge-queue-only').enabled, true); assert.equal(actual.landerSettings.byHand.enabled, false);
});
t('the auto-lander rule: the lander switch is its switch, the new keys tune it, the old mode flags never turn fixing off', () => {
  const al = (m) => m.rules.find((r) => r.id === 'auto-lander');
  assert.equal(al(actual.migrate.today).enabled, true); assert.deepEqual(al(actual.migrate.today).settings, al(actual.defaultRuleSet).settings); // autoLand false, mergeQueue on: still fixes and lands
  assert.equal(al(actual.migrate.byHand).enabled, false); // autoLander.enabled false
  const a = al(actual.migrate.auto); assert.equal(a.enabled, true); assert.equal(a.settings.maxAttempts, 5); assert.equal(a.settings.backoff.baseMin, 2); assert.equal(a.settings.fixSessions, false); assert.equal(a.settings.land, true);
  assert.deepEqual(actual.migrate.auto.migratedFrom.keys, ['autoLander.enabled', 'autoLander.mode', 'autoLander.maxAttempts', 'autoLander.backoffMin', 'autoLander.fix']);
  assert.equal(actual.evaluate.green.results.find((r) => r.id === 'auto-lander').verdict, 'pass'); assert.equal(actual.evaluate.redCi.results.find((r) => r.id === 'auto-lander').verdict, 'pass'); // a policy, never a gate
});
t('a saved eight-rule set gains the auto-lander rule on read; a complete set is returned as is', () => {
  const j = actual.joinDefaults.savedEight; assert.deepEqual(ids(j), ids(actual.defaultRuleSet)); assert.equal(j.rev, 4); assert.deepEqual(j.joinedDefaults, ['auto-lander', 'post-merge-smoke']); assert.equal(j.rules.at(-1).updatedBy, 'defaults'); assert.deepEqual(G.ruleSetErrors(j), []);
  assert.equal(actual.joinDefaults.complete.joinedDefaults, undefined); assert.deepEqual(ids(actual.joinDefaults.complete), ids(actual.defaultRuleSet));
  assert.equal(actual.joinDefaults.complete.joinedSections, undefined); assert.deepEqual(actual.joinDefaults.complete, actual.defaultRuleSet);
});
t('an empty config migrates to the defaults with no keys named', () => { assert.deepEqual(actual.migrate.empty.migratedFrom.keys, []); assert.deepEqual(actual.migrate.empty.rules.map((r) => r.settings), actual.defaultRuleSet.rules.map((r) => r.settings)); });

// ------------------------------------------------------------------ verdicts

const ev = actual.evaluate; const by = (v, id) => v.results.find((r) => r.id === id);
t('green: every rule passes, nothing holds it', () => { assert.equal(ev.green.pass, true); assert.equal(ev.green.blockedBy, ''); assert.ok(ev.green.results.every((r) => r.verdict === 'pass')); assert.deepEqual(ev.green.reasons, []); assert.equal(ev.green.$axf, G.VERDICT_FRAME); });
t('red CI in batch mode: the named checks fail, the whole run only holds, a fix is wanted, the headline is the failing check', () => {
  const b = actual.evaluateBatch;
  assert.equal(b.pass, false); assert.equal(b.held, false); assert.equal(b.agent, true);
  assert.equal(by(b, 'ci-green').verdict, 'hold'); assert.equal(by(b, 'theme').verdict, 'fail'); assert.equal(by(b, 'tests').verdict, 'fail'); assert.equal(by(b, 'controls').verdict, 'hold');
  assert.equal(b.blockedBy, 'tests');
});
t('the default set lands one at a time (merge queue off): red CI fails ci-green itself', () => {
  assert.equal(actual.defaultRuleSet.rules.find((r) => r.id === 'merge-queue-only').settings.mode, 'serial');
  assert.equal(by(ev.redCi, 'ci-green').verdict, 'fail'); assert.equal(ev.redCi.blockedBy, 'ci-green'); assert.equal(ev.redCi.agent, true);
  assert.equal(actual.landerSettings.empty.mode, 'serial');
});
t('red CI in serial mode: ci-green itself fails', () => { assert.equal(actual.evaluateSerial.pass, false); assert.equal(by(actual.evaluateSerial, 'ci-green').verdict, 'fail'); assert.equal(actual.evaluateSerial.blockedBy, 'ci-green'); assert.equal(by(actual.evaluateSerial, 'controls').verdict, 'fail'); });
t('CI running: a hold, not a failure, and no agent', () => { assert.equal(ev.ciRunning.held, true); assert.equal(ev.ciRunning.agent, false); assert.equal(ev.ciRunning.blockedBy, 'ci-green'); });
t('UI Review waiting holds; changes asked fails', () => {
  assert.equal(ev.uiWaiting.pass, false); assert.equal(ev.uiWaiting.held, true); assert.equal(ev.uiWaiting.blockedBy, 'ui-review'); assert.match(ev.uiWaiting.reasons[0], /waiting in UI Review/);
  assert.equal(ev.uiChanges.held, false); assert.equal(by(ev.uiChanges, 'ui-review').verdict, 'fail');
});
t('a code clash is the headline even though CI never ran; data clashes resolve by themselves', () => {
  assert.equal(ev.clash.pass, false); assert.equal(ev.clash.blockedBy, 'clash'); assert.equal(ev.clash.agent, true); assert.deepEqual(by(ev.clash, 'clash').files, ['framework/ui/axf.css', 'apps/console-web/src/App.tsx']);
  assert.equal(ev.dataClashOnly.pass, true); assert.match(by(ev.dataClashOnly, 'clash').reason, /resolve by themselves/);
});
t('a draft and a direct merge are refused by merge-queue-only', () => { assert.equal(ev.draft.blockedBy, 'merge-queue-only'); assert.equal(ev.directMerge.pass, false); assert.match(by(ev.directMerge, 'merge-queue-only').reason, /only the lander merges/); });
t("Brett's one-merge override passes that PR at that head only; a moved head or an unsigned record is refused", () => {
  assert.equal(ev.directMergeOverride.pass, true); assert.match(by(ev.directMergeOverride, 'merge-queue-only').reason, /one-merge override: Brett ordered/);
  assert.equal(ev.directMergeOverrideMoved.pass, false); assert.match(by(ev.directMergeOverrideMoved, 'merge-queue-only').reason, /only the lander merges/);
  assert.equal(ev.directMergeOverrideUnsigned.pass, false);
});
t('merge-queue-only switched off: a direct merge is not checked; orders and PR states are checked', () => {
  const d = actual.directMerge;
  assert.equal(d.ruleOff.pass, true); assert.equal(by(d.ruleOff, 'merge-queue-only').verdict, 'skip');
  assert.deepEqual(d.orderErrors.good, []); assert.equal(d.orderErrors.empty.length, 4); assert.match(d.orderErrors.shortSha[0], /full 40-character sha/);
  assert.deepEqual(d.check.good, { ok: true, reasons: [] });
  assert.equal(d.check.bad.ok, false); for (const w of [/closed/, /draft/, /not main/, /fork/, /order it again/]) assert.ok(d.check.bad.reasons.some((r) => w.test(r)), String(w));
  assert.match(d.check.merged.reasons.join(' '), /already merged/); assert.match(d.check.none.reasons.join(' '), /no such PR/);
  assert.equal(d.norm.good.$axf, G.DIRECT_MERGE_FRAME); assert.equal(d.norm.good.state, 'merged'); assert.equal(d.norm.noBy, null); assert.equal(d.norm.notObject, null);
});
t('holds by hand are not rules: every rule passes, the PR still does not land', () => {
  assert.equal(ev.heldByHand.pass, false); assert.equal(ev.heldByHand.blockedBy, 'hand:held'); assert.ok(ev.heldByHand.results.every((r) => r.verdict === 'pass')); assert.equal(ev.heldByHand.held, true);
  assert.equal(ev.kicked.blockedBy, 'hand:kicked'); assert.match(ev.kicked.reasons[0], /rejoins by itself/);
});
t("named check results win over the run's colour", () => { const v = ev.namedChecks; assert.equal(by(v, 'theme').verdict, 'pass'); assert.equal(by(v, 'toolbars').verdict, 'fail'); assert.equal(by(v, 'tests').verdict, 'pass'); assert.equal(v.blockedBy, 'ci-green'); // one at a time: the red run itself is the headline
});
t('fixed-by-pr: the fix is on main and the checks that were red are green on the merged head: it lands, with nothing else read', () => {
  const v = ev.fixedByPr;
  assert.equal(v.pass, true); assert.equal(v.blockedBy, ''); assert.equal(v.agent, false);
  assert.equal(by(v, 'ci-green').verdict, 'fixed-by-pr'); assert.match(by(v, 'ci-green').reason, /fix PR #712 is on main and the checks that were red are green on top of it/);
  for (const id of ['tests', 'theme', 'controls', 'toolbars']) assert.equal(by(v, id).verdict, 'fixed-by-pr', id);
  assert.deepEqual(v.fixedBy, { pr: 712, sha: 'f712f712f712f712f712f712f712f712f712f712', checks: ['android / check-theme', 'android / conformance tests'] });
  assert.ok(!('fixedBy' in ev.green) && !('fixedBy' in ev.redCi), 'absent on every other verdict');
  assert.ok(G.VERDICTS.includes('fixed-by-pr') && G.PASSING.includes('fixed-by-pr'));
});
t('fixed-by-pr is never given without a merged fix on the merged head: not merged holds, not merged in holds, red again fails', () => {
  assert.equal(ev.fixNotMerged.pass, false); assert.equal(by(ev.fixNotMerged, 'ci-green').verdict, 'hold'); assert.match(by(ev.fixNotMerged, 'ci-green').reason, /fix PR #712 is not on main yet/);
  assert.equal(by(ev.fixNotMergedIn, 'ci-green').verdict, 'hold'); assert.match(by(ev.fixNotMergedIn, 'ci-green').reason, /is not merged into its head yet/);
  assert.equal(ev.fixStillRed.pass, false); assert.equal(by(ev.fixStillRed, 'ci-green').verdict, 'fail'); assert.equal(ev.fixStillRed.agent, true); assert.match(by(ev.fixStillRed, 'ci-green').reason, /still red on top of fix PR #712 \(android \/ conformance tests\)\. The next fix PR is opened/);
  assert.equal(by(ev.fixChecksPending, 'ci-green').verdict, 'hold'); assert.equal(ev.fixChecksPending.held, true);
  for (const k of ['fixNotMerged', 'fixNotMergedIn', 'fixStillRed', 'fixChecksPending']) assert.ok(ev[k].results.every((r) => r.verdict !== 'fixed-by-pr'), k);
  assert.equal(G.fixedByPr(SNAPSHOTS.redCi), null, 'a red build with no fix on the record has no way through');
  assert.equal(by(G.evaluate(G.defaultRuleSet({ at: AT }), SNAPSHOTS.redCi, { at: AT }), 'ci-green').verdict, 'fail');
});
t('fixed-by-pr right after the fix: the fix merged green, so the original merges as it stands with no CI run and no check read', () => {
  const v = ev.afterFix;
  assert.equal(v.pass, true); assert.equal(v.blockedBy, ''); assert.equal(v.agent, false); assert.deepEqual(v.reasons, []);
  assert.equal(by(v, 'ci-green').verdict, 'fixed-by-pr'); assert.match(by(v, 'ci-green').reason, /fix PR #1068 merged green: it merges right after it as it stands, with no CI run on it\. The smoke test on main follows/);
  // the snapshot's CI is still the red run and names a failing plugin test: neither is read
  for (const id of ['tests', 'theme', 'controls', 'toolbars']) { assert.equal(by(v, id).verdict, 'fixed-by-pr', id); assert.match(by(v, id).reason, /right after its green fix PR/); }
  assert.deepEqual(v.fixedBy, { pr: 1068, sha: 'f1068f1068f1068f1068f1068f1068f1068f1068f', checks: ['console / plugin tests'], afterFix: true });
  assert.ok(!('afterFix' in ev.fixedByPr.fixedBy), 'after a clash the checks were read: not the right-after merge');
  assert.equal(by(v, 'post-merge-smoke').verdict, 'pass'); assert.match(by(v, 'post-merge-smoke').reason, /runs on main right after the merge/);
  assert.ok(!('outcome' in v));
  // a green CI run on the same head changes nothing about the word: it is still the fix that lets it through
  assert.equal(by(G.evaluate(G.defaultRuleSet({ at: AT }), { ...SNAPSHOTS.afterFix, ci: 'success', failing: [] }, { at: AT }), 'ci-green').verdict, 'fixed-by-pr');
});
t('right after the fix is still never given without a merged fix, or on a head other than the pinned one', () => {
  assert.equal(ev.afterFixNotMerged.pass, false); assert.equal(by(ev.afterFixNotMerged, 'ci-green').verdict, 'hold'); assert.match(by(ev.afterFixNotMerged, 'ci-green').reason, /fix PR #1068 is not on main yet/);
  assert.equal(ev.afterFixHeadMoved.pass, false); assert.equal(by(ev.afterFixHeadMoved, 'ci-green').verdict, 'hold'); assert.match(by(ev.afterFixHeadMoved, 'ci-green').reason, /not the head the merge is pinned to/);
  for (const k of ['afterFixNotMerged', 'afterFixHeadMoved']) assert.ok(ev[k].results.every((r) => r.verdict !== 'fixed-by-pr'), k);
  assert.equal(G.normFixedBy({ pr: 1, sha: 'x', head: 'y', afterFix: 'yes' }).afterFix, false, 'only a true flag counts');
});
t('post-merge-smoke: a named rule, on by default, with a timeout and the four checks as its settings', () => {
  const r = actual.defaultRuleSet.rules.find((x) => x.id === 'post-merge-smoke');
  assert.equal(G.POST_MERGE_SMOKE, 'post-merge-smoke'); assert.equal(r.kind, 'custom'); assert.equal(r.enabled, true); assert.equal(r.severity, 'block');
  assert.deepEqual(r.settings, { timeoutMin: 15, checks: ['lander', 'pipeline', 'account-switch', 'console-health'] }); assert.ok(r.description.length < G.TEXT_MAX, 'the description is not cut');
  assert.deepEqual(actual.postMergeSmoke.defaults, { enabled: true, timeoutMin: 15, timeoutMs: 900000, checks: ['lander', 'pipeline', 'account-switch', 'console-health'] });
  assert.deepEqual(actual.postMergeSmoke.off, { ...actual.postMergeSmoke.defaults, enabled: false, timeoutMin: 5, timeoutMs: 300000 });
  // a bad timeout falls back to the default and an unknown check is dropped; neither switches the smoke test off
  assert.deepEqual(actual.postMergeSmoke.bad, { enabled: true, timeoutMin: 15, timeoutMs: 900000, checks: ['lander', 'console-health'] });
  assert.deepEqual(actual.postMergeSmoke.noRule, actual.postMergeSmoke.defaults); assert.deepEqual(actual.postMergeSmoke.nothing, actual.postMergeSmoke.defaults);
  const props = G.jsonSchemas()['gate-rule.schema.json'].properties.settings.properties;
  assert.deepEqual([props.timeoutMin.minimum, props.timeoutMin.maximum], [1, 30]); assert.deepEqual(props.checks.items.enum, [...G.SMOKE_CHECKS]);
  for (const m of Object.values(actual.migrate)) assert.deepEqual(m.rules.find((x) => x.id === 'post-merge-smoke').settings, r.settings); // config.json never carried it
});
t('a set saved before post-merge-smoke gains the rule, switched on, and loses nothing', () => {
  const j = actual.joinDefaults.savedNine;
  assert.deepEqual(j.joinedDefaults, ['post-merge-smoke']); assert.deepEqual(ids(j), ids(actual.defaultRuleSet)); assert.equal(j.rev, 12); assert.equal(j.updatedBy, 'brett');
  assert.equal(j.rules.at(-1).enabled, true); assert.equal(j.rules.at(-1).updatedBy, 'defaults'); assert.equal(j.rules.find((r) => r.id === 'auto-lander').settings.maxAttempts, 5); assert.deepEqual(G.ruleSetErrors(j), []);
});
t('post-merge-smoke verdicts: nothing to hold before the merge, a hold while it runs, a pass, and a fail that is fix-merge-failed', () => {
  assert.equal(by(ev.green, 'post-merge-smoke').verdict, 'pass'); assert.match(by(ev.green, 'post-merge-smoke').reason, /only after a merge right after a fix PR/);
  assert.equal(by(ev.smokeRunning, 'post-merge-smoke').verdict, 'hold'); assert.equal(ev.smokeRunning.pass, false); assert.equal(ev.smokeRunning.held, true); assert.equal(ev.smokeRunning.blockedBy, 'post-merge-smoke'); assert.ok(!('outcome' in ev.smokeRunning));
  assert.equal(ev.smokePassed.pass, true); assert.equal(by(ev.smokePassed, 'post-merge-smoke').verdict, 'pass'); assert.ok(!('outcome' in ev.smokePassed));
  const f = ev.smokeFailed; const r = by(f, 'post-merge-smoke');
  assert.equal(f.pass, false); assert.equal(f.held, false); assert.equal(f.blockedBy, 'post-merge-smoke'); assert.equal(f.agent, true);
  assert.equal(r.verdict, 'fail'); assert.equal(r.outcome, 'fix-merge-failed'); assert.deepEqual(r.failed, ['lander', 'console-health']);
  assert.match(r.reason, /the smoke test on main failed right after its merge \(lander, console-health\)\. The merge is reverted on main \(d1064d106\) and Fable fix build fix-ci-scope-shallow-clone-2 has it\./);
  assert.equal(f.outcome, 'fix-merge-failed'); assert.deepEqual(f.fixMergeFailure, { mergeSha: 'e1064e1064e1064e1064e1064e1064e1064e1064e', revertSha: 'd1064d1064d1064d1064d1064d1064d1064d1064d', failed: ['lander', 'console-health'], fixBuild: 'fix-ci-scope-shallow-clone-2' });
  assert.deepEqual(G.OUTCOMES, ['fix-merge-failed']); assert.equal(G.FIX_MERGE_FAILED, 'fix-merge-failed');
  assert.equal(G.normSmoke({ state: 'odd' }), null); assert.equal(G.normSmoke(null), null);
});
t('post-merge-smoke switched off: the rule is skipped, the merge right after the fix still passes, and no outcome is named', () => {
  const o = actual.evaluateSmokeOff;
  assert.equal(by(o.smokeFailed, 'post-merge-smoke').verdict, 'skip'); assert.equal(o.smokeFailed.pass, true); assert.ok(!('outcome' in o.smokeFailed) && !('fixMergeFailure' in o.smokeFailed));
  assert.equal(o.afterFix.pass, true); assert.equal(by(o.afterFix, 'ci-green').verdict, 'fixed-by-pr');
});
t('lander-state: fix-merge-failed is a waiting state, a run reason and a run result with its record', () => {
  for (const st of ['merged-after-fix', 'smoke-running', 'fix-merge-failed']) assert.ok(G.WAITING_STATES.includes(st), st);
  assert.ok(G.RUN_REASONS.includes('smoke-running') && G.RUN_REASONS.includes('fix-merge-failed')); assert.ok(G.RUN_RESULTS.includes('reverted'));
  const w = actual.waitingFixMergeFailed;
  assert.equal(w.state, 'fix-merge-failed'); assert.equal(w.rule, 'post-merge-smoke');
  assert.deepEqual(w.fixMergeFailure, { at: AT, mergeSha: 'e1064e1064e1064e1064e1064e1064e1064e1064e', revertSha: 'd1064d1064d1064d1064d1064d1064d1064d1064d', failed: ['lander', 'console-health'], fixBuild: 'fix-ci-scope-shallow-clone-2' });
  assert.ok(!('fixMergeFailure' in G.normWaiting({ pr: 1, state: 'waiting', reason: 'x', fixMergeFailure: { failed: ['lander'] } })), 'no merge named: no record');
  const state = G.normLanderState({ at: AT, status: 'idle', paused: false, mode: 'serial', source: 'landing-line@1', lastRuns: [{ startedAt: AT, finishedAt: AT, result: 'reverted', reason: 'fix-merge-failed', reasonText: 'The smoke test on main failed: the merge of #1064 is reverted.', merged: [] }], waiting: [w] }, AT);
  assert.deepEqual(G.landerStateErrors(state), []); assert.equal(state.lastRuns[0].result, 'reverted'); assert.equal(state.lastRuns[0].reason, 'fix-merge-failed'); assert.deepEqual(state.waiting[0].fixMergeFailure, w.fixMergeFailure);
  assert.equal(G.ruleForWhy('the smoke test on main failed right after its merge (lander)'), 'post-merge-smoke');
  const ws = G.jsonSchemas()['lander-state.schema.json'].properties.waiting.items.properties; assert.ok(ws.state.enum.includes('fix-merge-failed')); assert.deepEqual(ws.fixMergeFailure.required, ['mergeSha']);
});
t('lander-state: a waiting PR may say where its fix stands and carry the chain', () => {
  const w = G.normWaiting({ pr: 702, state: 'fix-open', reason: 'its fix PR #712 is in CI', fixPrs: [{ build: 'fix-help-2', pr: 712, branch: 'fix/help-2', attempt: 2, state: 'fix-open', at: AT }, { build: 'fix-help-1', pr: 711, attempt: 1, state: 'ci-red' }, { pr: 9 }] });
  assert.equal(w.state, 'fix-open'); assert.deepEqual(w.fixPrs.map((l) => [l.attempt, l.pr, l.state]), [[1, 711, 'ci-red'], [2, 712, 'fix-open']]);
  assert.ok(!('fixPrs' in G.normWaiting({ pr: 1, state: 'waiting', reason: 'x' })));
  for (const st of ['fix-pending', 'fix-open', 'fix-landed', 'landing-on-fix']) assert.ok(G.WAITING_STATES.includes(st), st);
});
t('a warn rule never blocks and an off rule is skipped', () => {
  const s = actual.evaluateSoft;
  assert.equal(s.uiWaiting.pass, true); assert.deepEqual(s.uiWaiting.warnings, []); assert.equal(s.uiChanges.pass, true); assert.equal(s.uiChanges.warnings.length, 1);
  assert.equal(by(s.namedChecks, 'toolbars').verdict, 'skip'); assert.equal(s.namedChecks.blockedBy, 'ci-green');
});
t('rules handed to axf-molly are skipped on the console side and run on molly', () => {
  const c = actual.evaluateSplit.console; const m = actual.evaluateSplit.molly;
  assert.equal(by(c, 'ci-green').verdict, 'skip'); assert.match(by(c, 'ci-green').reason, /axf-molly/); assert.equal(by(c, 'theme').verdict, 'fail');
  assert.equal(by(m, 'ci-green').verdict, 'fail'); assert.equal(by(m, 'theme').verdict, 'skip');
});

// ------------------------------------------------------------------ lander state

t('lander-state from the merge queue: running on #540, every other PR waits with the rule that holds it', () => {
  const s = actual.landerState.running;
  assert.equal(s.status, 'running'); assert.equal(s.landing.pr, 540); assert.equal(s.mode, 'batch'); assert.equal(s.source, 'merge-queue@1');
  assert.deepEqual(s.waiting.map((w) => [w.pr, w.state, w.rule]), [[543, 'waiting', 'clash'], [539, 'waiting', ''], [544, 'held', 'ui-review'], [537, 'kicked', 'ci-green'], [545, 'held', 'merge-queue-only'], [535, 'held', '']]);
  assert.ok(s.waiting.every((w) => w.reason)); assert.deepEqual(s.landedRecently, [538, 536]); assert.equal(s.lastRuns.length, 2); assert.deepEqual(G.landerStateErrors(s), []);
});
t('paused by hand says who and why; off says off; nothing at all is idle', () => {
  assert.equal(actual.landerState.paused.status, 'paused'); assert.equal(actual.landerState.paused.pause.by, 'brett'); assert.deepEqual(G.landerStateErrors(actual.landerState.paused), []);
  assert.equal(actual.landerState.off.status, 'off'); assert.equal(actual.landerState.off.enabled, false); assert.equal(actual.landerState.off.mode, 'stack');
  assert.equal(actual.landerState.empty.status, 'idle'); assert.deepEqual(actual.landerState.empty.waiting, []); assert.deepEqual(G.landerStateErrors(actual.landerState.empty), []);
});

// ------------------------------------------------------------------ validation + snapshots

t('validation names every bad field', () => {
  assert.deepEqual(actual.errors.goodSet, []); assert.equal(actual.errors.badRule.length, 6); assert.ok(actual.errors.dupIds.some((e) => /appears twice/.test(e)));
  assert.deepEqual(actual.errors.goodState, []); assert.ok(actual.errors.badState.length >= 7);
  assert.deepEqual(actual.norm.rule, { $axf: G.RULE_FRAME, id: 'x', kind: 'custom', enabled: true, severity: 'block', owner: 'console', title: '', description: '', settings: {}, source: 'config.json foo' });
  assert.deepEqual(actual.norm.run.merged, [1, 5]); assert.equal(actual.norm.run.mode, 'batch'); assert.equal(actual.norm.run.reason, '');
});
t('schemas/gate-rules.json + schemas/json/gate-rule*.schema.json + lander-state.schema.json are current (run axf schemas)', () => {
  assert.ok(same(JSON.parse(rd('framework/schemas/gate-rules.json')), G.REGISTRY));
  for (const [name, s] of Object.entries(G.jsonSchemas())) assert.ok(same(JSON.parse(rd(`framework/schemas/json/${name}`)), s), name);
});
t('size cap: no cap by default (one PR per build); the setting stays so a cap can be turned back on', () => {
  assert.deepEqual(G.SIZE_CAP, { default: 0, min: 0, max: 10000000, oldDefaults: [20000] }); assert.deepEqual(G.REGISTRY.sizeCap, G.SIZE_CAP);
  assert.deepEqual(actual.sizeCap.defaults, { lines: 0, capped: false, setBy: '' });
  assert.deepEqual(G.AUTO_LANDER_RULE_SETTINGS, { ...G.AUTO_LANDER_SETTINGS, sizeCapLines: 0 });
  for (const m of Object.values(actual.migrate)) assert.equal(G.sizeCapFrom(m).lines, 0); // config.json never carried it
  assert.deepEqual(actual.sizeCap.hand, { lines: 6000, capped: true, setBy: '' });
  // a cap that cannot be read is no cap, and the set says so; a set with no auto-lander rule, or no set at all, is no cap
  assert.deepEqual(actual.sizeCap.bad, actual.sizeCap.defaults); assert.equal(actual.sizeCap.badErrors.length, 1); assert.match(actual.sizeCap.badErrors[0], /sizeCapLines is a whole number from 0 \(no cap\)/);
  assert.deepEqual(actual.sizeCap.noRule, actual.sizeCap.defaults); assert.deepEqual(actual.sizeCap.nothing, actual.sizeCap.defaults);
  // turning a cap back on names who did it
  const al = actual.sizeCap.setTo.rules.find((r) => r.id === 'auto-lander');
  assert.equal(al.settings.sizeCapLines, 20000); assert.equal(al.settings.sizeCapSetBy, 'brett'); assert.equal(al.updatedBy, 'brett'); assert.deepEqual(G.ruleSetErrors(actual.sizeCap.setTo), []);
  assert.deepEqual(G.sizeCapFrom(actual.sizeCap.setTo), { lines: 20000, capped: true, setBy: 'brett' });
  assert.deepEqual(actual.sizeCap.setBad, actual.defaultRuleSet); // not a whole number: nothing changes
  const props = G.jsonSchemas()['gate-rule.schema.json'].properties.settings.properties;
  assert.deepEqual([props.sizeCapLines.minimum, props.sizeCapLines.maximum, props.sizeCapLines.default], [0, 10000000, 0]);
});
t('size cap migration: a saved set still on the old 20,000 default moves to 0; a cap set by hand stays', () => {
  const al = (s) => s.rules.find((r) => r.id === 'auto-lander');
  const o = actual.joinDefaults.capOld;
  assert.deepEqual(actual.sizeCap.old, { lines: 20000, capped: true, setBy: '' }); assert.deepEqual(actual.sizeCap.oldJoined, { lines: 0, capped: false, setBy: '' });
  assert.deepEqual(o.sizeCapMigrated, { from: 20000, to: 0 }); assert.equal(al(o).updatedBy, 'defaults'); assert.equal(al(o).updatedAt, AT); assert.equal(o.rev, 14);
  // nothing else moved: every other rule and every other auto-lander setting is the saved one
  assert.deepEqual(o.rules.filter((r) => r.id !== 'auto-lander'), G.normRuleSet(SAVED_CAP_OLD, AT).rules.filter((r) => r.id !== 'auto-lander'));
  assert.deepEqual({ ...al(o).settings, sizeCapLines: 20000 }, al(SAVED_CAP_OLD).settings);
  const again = G.joinDefaults(o, { at: AT }); assert.equal(again.sizeCapMigrated, undefined); assert.equal(G.sizeCapFrom(again).lines, 0); // migrating twice changes nothing
  // 20,000 with Brett's name on it is his, not the old default
  const h = actual.joinDefaults.capHand20k; assert.equal(h.sizeCapMigrated, undefined); assert.deepEqual(G.sizeCapFrom(h), { lines: 20000, capped: true, setBy: 'brett' }); assert.deepEqual(h, G.normRuleSet(SAVED_CAP_HAND_20K, AT));
  // any other number was set by hand, named or not
  const k = actual.joinDefaults.capHand; assert.equal(k.sizeCapMigrated, undefined); assert.equal(G.sizeCapFrom(k).lines, 6000); assert.deepEqual(k, G.normRuleSet(SAVED_CAP_HAND, AT));
  // 20,000 set through setSizeCap survives the migration
  assert.equal(G.sizeCapFrom(G.joinDefaults(actual.sizeCap.setTo, { at: AT })).lines, 20000);
  // a rule saved before the setting existed gains the default, with every tuned setting kept and no migration reported
  const before = { ...actual.defaultRuleSet, rules: actual.defaultRuleSet.rules.map((r) => { if (r.id !== 'auto-lander') return r; const { sizeCapLines, ...st } = r.settings; return { ...r, settings: { ...st, maxAttempts: 5 } }; }) };
  const j = G.joinDefaults(before, { at: AT }); assert.equal(j.sizeCapMigrated, undefined); assert.deepEqual(al(j).settings, { ...al(actual.defaultRuleSet).settings, maxAttempts: 5 }); assert.equal(al(j).updatedBy, undefined);
});
t('PORTING.md lists the contract', () => assert.match(rd('framework/spec/PORTING.md'), /gate-rules@1/));
console.log(`check-gate-rules: ${n} checks passed`);
