#!/usr/bin/env node
/**
 * standing-sessions@1: the one true list of standing sessions (framework/schemas/standing-sessions.json) and its reader
 * (framework/core/standing-sessions.mjs).
 *
 * Dec 5 2026: the 20-minute session watchdog kept the overnight check-in on a list of its own and the build ID session
 * gate had none, so the launcher refused every check-in ("may NOT run (no build has the ID claude-loop)", exit 3) and
 * the session that repairs the pipeline did not run for a day. This check holds the fix:
 *
 *   1. the list is valid: every entry has an id, a session name pattern, what it is for and who owns it;
 *   2. it lists the overnight check-in (axf-claude-loop--<agent>) and the Pipeline Autofixer;
 *   3. the reader answers by the pattern grammar (the launcher's --<agent> / -HHMMSS suffixes, `*`), and a look-alike
 *      name is not a standing session;
 *   4. the gate (deploy/expected-state/expected-state.mjs check) and the watchdog (watchdog-core.mjs decide) both read
 *      the list: each sample name may start and is left alone, with no build behind it;
 *   5. neither of them, nor the launcher, keeps a session list of its own.
 *
 *   node framework/spec/check-standing-sessions.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as SS from '../core/standing-sessions.mjs';
import * as W from '../../deploy/expected-state/watchdog-core.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
let n = 0; const t = (name, fn) => { try { fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };
const doc = JSON.parse(readFileSync(SS.LIST_FILE, 'utf8'));

t('the list is a valid standing-sessions@1: id, pattern, what it is for, who owns it', () => {
  assert.deepEqual(SS.validate(doc), { ok: true, errors: [] });
  assert.equal(doc.$axf, SS.SCHEMA);
  for (const e of SS.list()) { assert.ok(e.id && e.pattern && e.for.length > 20 && e.owner, e.id); assert.ok(!('re' in e), 'the reader hands out data, not its matchers'); }
  assert.deepEqual(SS.list().map((e) => e.id), doc.sessions.map((e) => e.id), 'list() is the file, in its order');
});

t('it lists the overnight check-in and the Pipeline Autofixer', () => {
  const by = Object.fromEntries(SS.list().map((e) => [e.id, e]));
  assert.equal(by['claude-loop']?.pattern, 'axf-claude-loop--<agent>');
  assert.ok(by['pipeline-autofixer'] && by['pipeline-autofixer-runs']);
  for (const e of SS.list()) if (e.owner.includes('/')) assert.ok(spawnSync('test', ['-e', join(ROOT, e.owner)]).status === 0, `${e.id}: its owner ${e.owner} is in the repo`);
});

t('validate names what is wrong with a list', () => {
  const bad = (sessions) => SS.validate({ $axf: SS.SCHEMA, sessions }).errors.join(' | ');
  const ok = { id: 'x', pattern: 'axf-x--<agent>', for: 'a thing', owner: 'deploy/x' };
  assert.equal(bad([ok]), '');
  assert.match(bad([{ ...ok, id: 'Bad Id' }]), /id must be/);
  assert.match(bad([ok, ok]), /used twice/);
  assert.match(bad([{ ...ok, pattern: '' }]), /pattern is missing/);
  assert.match(bad([{ ...ok, pattern: '*' }]), /matches every session/);
  assert.match(bad([{ ...ok, pattern: 'axf-<agent>-x' }]), /only placeholder/);
  assert.match(bad([{ ...ok, for: '' }]), /what the session is for/);
  assert.match(bad([{ ...ok, owner: '' }]), /who owns it/);
  assert.match(bad([{ ...ok, buildPattern: '*' }]), /not every build/);
  assert.match(SS.validate({ sessions: [] }).errors[0], /\$axf/);
  assert.equal(SS.validate({ $axf: SS.SCHEMA }).ok, false);
  assert.throws(() => SS.load({ $axf: SS.SCHEMA, sessions: [{ ...ok, owner: '' }] }), /standing sessions list/);
});

t('the reader: the launcher\'s suffixes match, a look-alike does not', () => {
  for (const name of ['axf-claude-loop', 'axf-claude-loop--joey', 'axf-claude-loop--joey-031500', 'axf-claude-loop-031500']) assert.equal(SS.standingOf(name)?.id, 'claude-loop', name);
  for (const name of ['axf-claude-loop-fix--joey', 'axf-claude-loopx--joey', 'axf-claude--joey', 'claude-loop', 'axf-my-autofix--x', 'axf-some-build--joey', '', null, undefined, 7]) assert.equal(SS.isStandingSession(name), false, String(name));
  assert.equal(SS.standingOf('axf-pipeline-autofixer-run--rhonda')?.id, 'pipeline-autofixer');
  assert.equal(SS.standingOf('axf-Pipeline-Autofixer-run')?.id, 'pipeline-autofixer', 'any case');
  assert.equal(SS.standingOf('axf-autofix-canary-20261130-005503--earl')?.id, 'pipeline-autofixer-runs');
  assert.equal(SS.standingOf('keepalive')?.id, 'tmux-keepalive'); assert.equal(SS.isStandingSession('keepalive-2'), false);
  assert.equal(SS.standingOfBuild('autofix-canary-1')?.id, 'pipeline-autofixer-runs'); assert.equal(SS.standingOfBuild('my-autofix'), null);
  assert.equal(SS.standingOfCommand('claude -p --model opus pipeline-autofixer brief')?.id, 'pipeline-autofixer'); assert.equal(SS.standingOfCommand('claude -p x'), null);
});

t('the reader is open: one more entry is one more standing session', () => {
  const rows = SS.load({ $axf: SS.SCHEMA, sessions: [...doc.sessions, { id: 'night-report', pattern: 'axf-night-report--<agent>', for: 'A made-up nightly report.', owner: 'deploy/night-report' }] });
  assert.equal(SS.standingOf('axf-night-report--amy', rows)?.id, 'night-report');
  assert.equal(SS.isStandingSession('axf-night-report--amy'), false, 'the real list does not know it');
  assert.equal(String(SS.compile('axf-a.b--<agent>')), String(/^axf-a\.b(?:--[A-Za-z0-9._-]+|-[0-9]{6})*$/));
  assert.ok(SS.compile('axf-*-x').test('axf-anything-x') && !SS.compile('axf-*-x').test('axf-anything-y'));
});

// one name per entry, as the launcher would make it
const sample = (e) => e.pattern.replace('--<agent>', '--joey').replace(/^\*/, 'axf-').replaceAll('*', 'x');
const AT = '2026-12-05T21:37:00.000Z'; const OLD = '2026-12-05T20:00:00.000Z';

t('the session watchdog reads the list: a standing session and its claude process are never stopped', () => {
  const names = SS.list().map(sample);
  const seen = { at: AT, storeCount: 26, builds: [], sessions: [...names, 'axf-claude-loop-fix--joey'].map((name) => ({ name, createdAt: OLD })),
    processes: names.map((session, i) => ({ pid: 100 + i, args: 'claude -p x', session, startedAt: OLD })) };
  const d = W.decide({}, seen);
  assert.deepEqual(d.actions.filter((a) => a.kind.startsWith('kill')).map((a) => a.target), ['session axf-claude-loop-fix--joey'], 'only the look-alike is stopped');
  for (const name of names) assert.ok(W.isStandingSession(name), name);
});

t('the build ID session gate reads the list: every standing session may start with no build behind it; a look-alike is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-standing-'));
  const observed = join(dir, 'observed.json');
  writeFileSync(observed, JSON.stringify({ sessions: [], processes: [], storeCount: 1, builds: [{ id: 'some-build', status: 'building' }] }));
  const check = (name) => spawnSync(process.execPath, [join(ROOT, 'deploy/expected-state/expected-state.mjs'), 'check', 'session', name], { encoding: 'utf8', env: { ...process.env, AXF_EXPECTED_STATE_DIR: dir, AXF_EXPECTED_STATE_OBSERVED: observed } });
  for (const e of SS.list()) { const r = check(sample(e)); assert.equal(r.status, 0, `${sample(e)}: ${r.stdout}${r.stderr}`); assert.match(r.stdout, /: may run \(/); }
  const loop = check('axf-claude-loop--joey'); assert.match(loop.stdout, /may run \(a standing session: claude-loop/);
  const no = check('axf-claude-loop-fix--joey'); assert.equal(no.status, 3); assert.match(no.stdout, /may NOT run \(no build has the ID "claude-loop-fix"\)/);
});

t('no second list: the gate, the watchdog and the launcher name no standing session in their code', () => {
  const code = (rel) => readFileSync(join(ROOT, rel), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|#)/.test(l)).join('\n');
  // session names of the list's own entries, as literals a private list would carry
  const literals = SS.list().map((e) => e.pattern.replace('--<agent>', '').replaceAll('*', '')).filter((s) => s.startsWith('axf-'));
  assert.ok(literals.includes('axf-claude-loop') && literals.includes('axf-autofix-'));
  for (const rel of ['deploy/expected-state/watchdog-core.mjs', 'deploy/expected-state/watchdog.mjs', 'deploy/expected-state/expected-state.mjs', 'deploy/claude-headless.sh']) {
    const text = code(rel);
    for (const lit of literals) assert.ok(!text.includes(lit), `${rel} names ${lit}: standing sessions live in framework/schemas/standing-sessions.json only`);
  }
  for (const rel of ['deploy/expected-state/watchdog-core.mjs', 'deploy/expected-state/expected-state.mjs']) assert.match(code(rel), /framework\/core\/standing-sessions\.mjs/, `${rel} reads the list through its reader`);
  assert.ok(!/NEVER_TOUCH|AUTOFIX_SESSION|EXPECTED_SESSION_PREFIXES|sessionPrefix/.test(code('deploy/expected-state/watchdog-core.mjs')), 'the watchdog keeps no session patterns of its own');
});

console.log(`standing-sessions: ${n} checks passed`);
