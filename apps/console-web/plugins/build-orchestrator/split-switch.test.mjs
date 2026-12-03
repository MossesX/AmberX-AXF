// node --test apps/console-web/plugins/build-orchestrator/split-switch.test.mjs — the split call on an account limit
// (account-switch@1): no account with the model left = the build waits (one waiting record), and the next round does
// not call Claude again before the retry time. A fake `claude` in HOME/.local/bin; no network, no real accounts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const T = mkdtempSync(join(tmpdir(), 'axf-split-switch-'));
const bin = join(T, 'home', '.local', 'bin'); mkdirSync(bin, { recursive: true });
const calls = join(T, 'calls');
writeFileSync(join(bin, 'claude'), `#!/usr/bin/env bash\necho call >> "${calls}"\necho "Claude AI usage limit reached|4102444800"\nexit 1\n`); chmodSync(join(bin, 'claude'), 0o755);
// the split call runs inside the build's own tmux session: a fake tmux that runs the session's command to the end
writeFileSync(join(bin, 'tmux'), `#!/usr/bin/env bash\ncase "$1" in\n  new-session) shift; while [ $# -gt 0 ]; do case "$1" in -d) shift;; -s|-x|-y|-c) shift 2;; *) break;; esac; done; touch "${T}/live"; "$@"; rm -f "${T}/live"; exit 0;;\n  has-session) [ -f "${T}/live" ]; exit;;\n  *) exit 0;;\nesac\n`); chmodSync(join(bin, 'tmux'), 0o755);
// and only for an open build: the builds the expected-state check reads
writeFileSync(join(T, 'builds.json'), JSON.stringify({ builds: [{ id: 'b1', status: 'splitting' }] }));
// two saved subscription accounts: console (any model) and w1 (Opus only), so Fable has one account
const A = join(T, 'accounts'); const SH = join(T, 'claude-home'); const W = join(T, 'workers');
for (const d of [SH, W]) mkdirSync(d, { recursive: true });
const creds = (n) => JSON.stringify({ claudeAiOauth: { accessToken: `fake-${n}`, refreshToken: `fake-${n}-r` } });
for (const n of ['console', 'w1']) { mkdirSync(join(A, n), { recursive: true }); writeFileSync(join(A, n, '.credentials.json'), creds(n)); }
writeFileSync(join(A, '.active'), 'console\n'); writeFileSync(join(SH, '.credentials.json'), creds('console'));
writeFileSync(join(W, 'workers.json'), JSON.stringify({ $axf: 'claude-workers@1', workers: ['w1'], perAccount: { w1: { models: ['Opus'] } } }));
Object.assign(process.env, { HOME: join(T, 'home'), AXF_CLAUDE_ACCOUNTS: A, AXF_CLAUDE_HOME: SH, AXF_CLAUDE_GLOBAL: join(T, 'g.json'), AXF_CLAUDE_SEEN: join(W, 'seen.json'),
  AXF_CLAUDE_WORKERS: W, AXF_HEADLESS_DIR: join(T, 'headless'), AXF_ACCOUNT_SWITCH_DIR: join(T, 'switches'), AXF_WORKERS_ALIVE: '', AXF_DATA_DIR: 'off',
  AXF_ACCOUNT_NOTIFY: 'off', AXF_LOGIN_NOTIFY: 'off', AXF_LOGIN_VERIFY: 'off', AXF_CREW_SAY: 'off',
  AXF_EXPECTED_STATE_BUILDS: join(T, 'builds.json'), AXF_EXPECTED_STATE_DIR: join(T, 'expected-state'), AXF_PIPELINE_CONSOLE: 'off' });
delete process.env.AXF_PIPELINE_SPLITTER;

const { askSplitter } = await import('./pipeline.mjs');
const SW = await import('../../../../deploy/account-switch.mjs');

test('a split that hits a limit with no account left waits for one, on the same model, and is not asked again', () => {
  const a = askSplitter('split this', { splitProvider: 'claude' }, process.env, { build: 'b1', model: 'fable' });
  assert.ok(a.wait, `waits (${a.error})`);
  assert.match(a.error, /waiting for an account with fable/);
  const w = SW.waitingOf(SW.readSwitches(process.env));
  assert.ok(!SW.readSwitches(process.env).some((r) => r.to === 'w1'), 'never moved to the Opus-only account');
  assert.equal(w.length, 1); assert.equal(w[0].jobKind, 'split'); assert.equal(w[0].job, 'split-b1'); assert.equal(w[0].model, 'fable'); assert.equal(w[0].build, 'b1');
  const n = readFileSync(calls, 'utf8').trim().split('\n').length;
  const again = askSplitter('split this', { splitProvider: 'claude' }, process.env, { build: 'b1', model: 'fable' });
  assert.ok(again.wait);
  assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, n, 'no second call while it waits');
  assert.equal(SW.waitingOf(SW.readSwitches(process.env)).length, 1);
  assert.ok(existsSync(join(T, 'switches')));
});
