#!/usr/bin/env node
/**
 * watchdog-rules@1 checks: the six watchdog rules of the Tighten Up Watchdog review (Brett, Dec 7 2026) as one pure
 * core, framework/core/watchdog-rules.mjs. Golden cases live in fixtures/watchdog-rules.json:
 *   `cases`       one rule's verdict() over a world { sessions, slots, logs, builds }
 *   `gates`       gate(): may a watcher take this action now
 *   `evaluations` evaluate(): all six rules over one world, per watcher
 *   `pushPlans`   pushPlan(): what goes to the phone at once and what goes in the batch
 * Worlds are written as a patch on the fixture's `base` world (lists replace, by key).
 *   node framework/spec/check-watchdog-rules.mjs            compare the engine with the fixture
 *   node framework/spec/check-watchdog-rules.mjs --write    regenerate the fixture's `out` blocks from the engine
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, 'fixtures/watchdog-rules.json');
const WRITE = process.argv.includes('--write');
const W = await import('../core/watchdog-rules.mjs');

let n = 0; let failed = 0;
const ok = (cond, what) => { n++; if (!cond) { failed++; console.error(`FAIL ${what}`); } };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);

const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8'));
eq(fixture.$axf, 'watchdog-rules-cases@1', 'fixture schema');
eq(fixture.engine, W.SCHEMA, 'the fixture names the engine');
const NOW = fixture.now;
const settings = W.normSettings(fixture.settings);
eq(settings, W.DEFAULTS, 'the fixture runs on the default settings');
eq(W.normSettings({ staleMin: -1, accountsMode: 'x', slotClearer: 'nobody' }), W.DEFAULTS, 'bad settings fall back to the defaults');
eq([settings.staleMin, settings.graceMin, settings.maxRetries, settings.cooldownMin], [20, 3, 3, 5], 'the watchdog settings Brett kept (review rules 77, 78, 79, 81)');
const world = (c) => ({ now: NOW, ...fixture.base, ...(c.world ?? {}) });
const optsOf = (c) => ({ ...(c.opts ?? {}), settings: { ...fixture.settings, ...(c.opts?.settings ?? {}) } });

// ---------------- the registry
eq(W.RULES.map((r) => [r.n, r.id]), [[1, 'real-state'], [2, 'no-progress'], [3, 'watch-the-watcher'], [4, 'no-junk-fixes'], [5, 'reason-to-spend'], [6, 'logged-and-pushed']], 'six rules, numbered as in the review');
for (const r of W.RULES) {
  ok(r.title && r.checks && typeof r.verdict === 'function', `rule ${r.id} has a title, what it checks and a verdict`);
  ok(r.said.includes('Dec 7 2026') && r.said.includes('keep'), `rule ${r.id} carries Brett's decision`);
  eq(W.ruleById(r.n), r, `rule ${r.n} by number`);
  eq(W.ruleById(r.id), r, `rule ${r.id} by id`);
  const empty = r.verdict({ now: NOW }, { watchers: [] });
  eq(empty, { rule: r.id, n: r.n, ok: true, findings: [] }, `rule ${r.id}: an empty world has no findings`);
}
for (const id of ['expected-state', 'build-id', 'pipeline', 'build-watchdog']) ok(W.WATCHER_IDS.includes(id), `watcher ${id} is covered`);
eq(new Set(W.WATCHER_IDS).size, W.WATCHER_IDS.length, 'watcher ids are unique');
ok(!W.WATCHER_IDS.includes(W.HEARTBEAT_CHECK), 'the heartbeat check is not one of the watchers it watches');
eq(W.SPEND_ACTIONS, ['retry', 'relaunch', 'switch-account', 'fix-session'], 'what spends Claude usage (rule 5)');
eq(W.URGENT_ACTIONS, ['give-up', 'fix-failed', 'line-stopped', 'watcher-down'], 'what needs Brett at once (rule 6)');
ok(W.CAUSES.own.every((c) => !W.OUTSIDE_CAUSES.includes(c)), 'a step\'s own failure is never an outside cause');
ok(W.CLOCK_MEASURES.every((m) => !W.PROGRESS_MEASURES.includes(m)), 'a clock is never a measure of progress');
eq(fixture.watchers, W.WATCHER_IDS, 'the fixture lists every watcher');

// ---------------- one rule over one world
const brief = (v) => ({ ok: v.ok, findings: v.findings.map((f) => `${f.level} ${f.code}${f.watcher ? ` @${f.watcher}` : ''}${f.action ? ` #${f.action}` : ''}${f.target ? ` ${f.target}` : ''}`) });
const seenCodes = new Set(); const seenRules = new Set();
for (const c of fixture.cases) {
  const r = W.ruleById(c.rule);
  ok(r, `case "${c.name}" names a rule`);
  if (!r) continue;
  const v = r.verdict(world(c), optsOf(c));
  const got = brief(v);
  if (WRITE) c.out = got; else eq(got, c.out, `case: ${c.name}`);
  seenRules.add(r.id);
  for (const f of v.findings) {
    seenCodes.add(`${f.rule}/${f.code}`);
    ok(f.rule === r.id && W.LEVELS.includes(f.level) && f.text, `${c.name}: finding ${f.code} is whole`);
  }
  eq(v.ok, !v.findings.some((f) => f.level === 'breach'), `${c.name}: ok exactly when nothing is breached`);
  eq(r.verdict(world(c), optsOf(c)), v, `${c.name}: the verdict is pure`);
}
eq([...seenRules].sort(), [...W.RULE_IDS].sort(), 'every rule has cases');
for (const code of fixture.codes) ok(WRITE || seenCodes.has(code), `a case shows finding ${code}`);
if (WRITE) fixture.codes = [...seenCodes].sort();
else eq([...seenCodes].sort(), fixture.codes, 'the fixture lists every finding its cases show');

// every watcher is judged the same way: a stop without evidence is a breach whoever does it
for (const id of W.WATCHER_IDS) {
  const v = W.evaluate({ now: NOW, logs: [{ kind: 'action', id: 'x', watcher: id, at: NOW, action: 'stop-session', target: { session: 's' }, reason: { cause: 'session-dead', text: 'dead' } }] }, { watchers: [] });
  ok(!v.ok && v.verdicts[0].findings.some((f) => f.code === 'stop-unchecked' && f.watcher === id), `rule 1 covers ${id}`);
}

// ---------------- gate: ask before acting
for (const c of fixture.gates) {
  const g = W.gate(c.action, world(c), optsOf(c));
  const got = { allow: g.allow, breaches: g.breaches.map((f) => `${f.rule}/${f.code}`) };
  if (WRITE) c.out = got; else eq(got, c.out, `gate: ${c.name}`);
  eq(g.allow, g.breaches.length === 0, `${c.name}: allowed exactly when nothing would be breached`);
  if (c.action.target?.session && !c.action.checked) eq(g.action.checked, W.normWorld({ logs: [{ kind: 'action', checked: W.evidence(c.action.target.session, world(c)) }] }).logs[0].checked, `${c.name}: the evidence is attached`);
  // an allowed action, logged as the gate returned it, passes rules 1, 2, 4 and 5 when replayed
  if (g.allow) {
    const after = { ...world(c), logs: [...(world(c).logs ?? []), g.action] };
    for (const id of ['real-state', 'no-progress', 'no-junk-fixes', 'reason-to-spend']) ok(!W.ruleById(id).verdict(after, optsOf(c)).findings.some((f) => f.action === g.action.id && f.level === 'breach'), `${c.name}: replays clean on ${id}`);
  }
}

// ---------------- all six rules, per watcher
for (const c of fixture.evaluations) {
  const e = W.evaluate(world(c), optsOf(c));
  const got = { ok: e.ok, breaches: e.breaches, due: e.due, noted: e.noted, byRule: Object.fromEntries(e.verdicts.map((v) => [v.rule, brief(v).findings])) };
  if (WRITE) c.out = got; else eq(got, c.out, `evaluation: ${c.name}`);
  eq(e.verdicts.map((v) => v.rule), W.RULE_IDS, `${c.name}: six verdicts in order`);
  eq(e.breaches + e.due + e.noted, e.verdicts.reduce((s, v) => s + v.findings.length, 0), `${c.name}: the counts add up`);
}

// ---------------- the phone
for (const c of fixture.pushPlans) {
  const got = W.pushPlan(world(c));
  if (WRITE) c.out = got; else eq(got, c.out, `push plan: ${c.name}`);
}

// ---------------- helpers
eq(W.minutesBetween('2026-12-08T10:00:00Z', '2026-12-08T10:20:59Z'), 20, 'whole minutes');
eq(W.minutesBetween('', NOW), null, 'no stamp, no minutes');
eq(W.isAlive(null, NOW), false, 'nothing checked is not alive');
eq(W.isAlive({ pid: true }, NOW), true, 'a process is alive');
eq(W.evidence('nobody', { now: NOW }).slot, null, 'evidence for a session nobody knows: looked, found no slot');
eq(W.evidence('nobody', { now: NOW }).known, false, 'a session the world does not list is unknown');

if (WRITE) { writeFileSync(FIXTURE, `${JSON.stringify(fixture, null, 2)}\n`); console.log(`watchdog-rules: fixture written (${fixture.cases.length} cases, ${fixture.gates.length} gates)`); }
if (failed) { console.error(`watchdog-rules: ${failed} of ${n} checks failed`); process.exit(1); }
console.log(`watchdog-rules: ${n} checks passed`);
