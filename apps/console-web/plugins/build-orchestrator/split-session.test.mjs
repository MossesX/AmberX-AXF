// node --test apps/console-web/plugins/build-orchestrator/split-session.test.mjs — the split call belongs to its build
// (build-id@1, expected-state-watchdog@1): Claude is asked only for a build with an ID that is not complete, and the
// call runs inside that build's own tmux session (axf-<build>-split--splitter), where the watchdog can see whose it is.
// Until Dec 3 2026 Pipeline 2.0 asked with no build named and the call ran outside every session: the watchdog stopped
// it as a stray. A fake `claude` and a fake `tmux` in HOME/.local/bin, the real expected-state check on a plain builds
// file; no network, no real accounts, no real tmux.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const T = mkdtempSync(join(tmpdir(), 'axf-split-session-'));
const bin = join(T, 'home', '.local', 'bin'); mkdirSync(bin, { recursive: true });
const calls = join(T, 'calls'); const live = join(T, 'live-session'); const tmuxLog = join(T, 'tmux-log');
// the fake claude answers and notes the session that was live while it ran ('' = outside every session)
writeFileSync(join(bin, 'claude'), `#!/usr/bin/env bash\ncat >/dev/null\necho "session=$(cat "${live}" 2>/dev/null)" >> "${calls}"\necho '{"type":"result","subtype":"success","is_error":false,"result":"{\\"steps\\":[]}"}'\n`);
// the fake tmux: new-session runs its command to the end (the session is live meanwhile), has-session says whether one is
writeFileSync(join(bin, 'tmux'), `#!/usr/bin/env bash
echo "$*" >> "${tmuxLog}"
case "$1" in
  new-session) shift; name=""
    while [ $# -gt 0 ]; do case "$1" in -d) shift;; -s) name="$2"; shift 2;; -x|-y|-c) shift 2;; *) break;; esac; done
    echo -n "$name" > "${live}"; "$@"; rm -f "${live}"; exit 0;;
  has-session) [ -f "${live}" ]; exit;;
  *) exit 0;;
esac
`);
for (const f of ['claude', 'tmux']) chmodSync(join(bin, f), 0o755);
const A = join(T, 'accounts'); const SH = join(T, 'claude-home'); const W = join(T, 'workers');
for (const d of [SH, W]) mkdirSync(d, { recursive: true });
const creds = JSON.stringify({ claudeAiOauth: { accessToken: 'fake', refreshToken: 'fake-r' } });
mkdirSync(join(A, 'console'), { recursive: true }); writeFileSync(join(A, 'console', '.credentials.json'), creds);
writeFileSync(join(A, '.active'), 'console\n'); writeFileSync(join(SH, '.credentials.json'), creds);
writeFileSync(join(W, 'workers.json'), JSON.stringify({ $axf: 'claude-workers@1', workers: [] }));
// the builds the expected-state check reads: one open, one complete
const builds = join(T, 'builds.json');
writeFileSync(builds, JSON.stringify({ builds: [{ id: 'open-build', status: 'splitting', flow: 'pipeline-2' }, { id: 'done-build', status: 'complete', flow: 'pipeline-2' }] }));
Object.assign(process.env, { HOME: join(T, 'home'), AXF_CLAUDE_ACCOUNTS: A, AXF_CLAUDE_HOME: SH, AXF_CLAUDE_GLOBAL: join(T, 'g.json'), AXF_CLAUDE_SEEN: join(W, 'seen.json'),
  AXF_CLAUDE_WORKERS: W, AXF_HEADLESS_DIR: join(T, 'headless'), AXF_ACCOUNT_SWITCH_DIR: join(T, 'switches'), AXF_WORKERS_ALIVE: '', AXF_DATA_DIR: 'off',
  AXF_ACCOUNT_NOTIFY: 'off', AXF_LOGIN_NOTIFY: 'off', AXF_LOGIN_VERIFY: 'off', AXF_CREW_SAY: 'off', AXF_PIPELINE_DIR: join(T, 'pipe'),
  AXF_BUILDS_STORE: join(T, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_SHIPPED: 'off',
  AXF_EXPECTED_STATE_BUILDS: builds, AXF_EXPECTED_STATE_DIR: join(T, 'expected-state'), AXF_PIPELINE_CONSOLE: 'off' });
delete process.env.AXF_PIPELINE_SPLITTER;

const PL = await import('./pipeline.mjs');
const F = await import('./pipeline2.mjs');
const asked = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean) : []);
const ask = (opts) => PL.askSplitter('split this', { splitProvider: 'claude' }, process.env, { model: 'fable', ...opts });

test('a split call that names no build is refused: Claude is never started', () => {
  const a = ask({});
  assert.match(a.error, /no split call: it names no build/);
  assert.equal(a.text, '');
  assert.deepEqual(asked(), [], 'no claude -p ran');
});

test('a split call for a build that is complete, or that the store does not have, is refused', () => {
  assert.match(ask({ build: 'done-build' }).error, /no split call: .*complete/);
  assert.match(ask({ build: 'never-sent' }).error, /no split call: .*no build has the ID/);
  assert.deepEqual(asked(), [], 'no claude -p ran');
});

test('a check that cannot answer refuses the call (nothing runs on a guess)', () => {
  const m = PL.maySplit('open-build', { ...process.env, AXF_EXPECTED_STATE_BUILDS: '', AXF_BUILDS_STORE: join(T, 'missing', 'store.json'), PATH: '/nonexistent' });
  assert.equal(m.ok, false);
  assert.deepEqual(asked(), []);
});

test('a split call for an open build runs inside that build\'s own session, and the session is closed after it', () => {
  assert.deepEqual(PL.maySplit('open-build'), { ok: true, session: 'axf-open-build-split--splitter', why: '' });
  const a = ask({ build: 'open-build' });
  assert.equal(a.error, '');
  assert.equal(a.text, '{"steps":[]}');
  assert.deepEqual(asked(), ['session=axf-open-build-split--splitter'], 'claude -p ran inside the build\'s split session, not outside every session');
  const log = readFileSync(tmuxLog, 'utf8').trim().split('\n');
  assert.ok(log.some((l) => l.startsWith('new-session -d -s axf-open-build-split--splitter ')), 'the session was started');
  assert.ok(log.includes('set-option -t axf-open-build-split--splitter @axf_slots off'), 'it holds no agent slot');
  assert.equal(log.at(-1), 'kill-session -t =axf-open-build-split--splitter', 'and it is closed when the call ends');
});

test('Pipeline 2.0 names the build it designs steps for (the old call named none and ran as a stray)', () => {
  rmSync(calls, { force: true });
  const d = F.designSteps({ id: 'open-build', title: 'Open build', steps: [], planning: [{ text: 'One planning step' }] }, { env: process.env });
  assert.deepEqual(asked(), ['session=axf-open-build-split--splitter'], `Fable was asked inside the build's session (${d.by}: ${d.why})`);
  rmSync(calls, { force: true });
  const closed = F.designSteps({ id: 'done-build', title: 'Done build', steps: [], planning: [{ text: 'One planning step' }] }, { env: process.env });
  assert.equal(closed.by, 'fallback');
  assert.match(closed.why, /no split call/);
  assert.deepEqual(asked(), [], 'nothing was started for a build that is complete');
});
