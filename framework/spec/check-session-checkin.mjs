#!/usr/bin/env node
/**
 * session-checkin@1 (.claude/hooks/session-checkin.mjs): writes are blocked until the session has checked in.
 * Covers the registration in .claude/settings.json, read / write classification (tools and Bash), every way a session
 * counts as checked in (env, marker file, launcher booking), the two passes (the Pipeline Autofixer; an unreachable
 * console with a valid go pass), the block message, the hook as a real process (stdin JSON, exit 0 / 2) and the
 * check-in commands against a local stand-in console.
 *   node framework/spec/check-session-checkin.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const HOOK = join(ROOT, '.claude/hooks/session-checkin.mjs');
const H = await import(HOOK);

let n = 0;
const ok = (cond, name) => { assert.ok(cond, name); n += 1; };
const eq = (a, b, name) => { assert.deepEqual(a, b, name); n += 1; };

const dir = mkdtempSync(join(tmpdir(), 'axf-session-checkin-'));
const state = join(dir, 'state');
/** A clean environment: nothing of the session that runs this check leaks into a case. */
const env = (extra = {}) => ({ PATH: process.env.PATH, HOME: dir, AXF_STATE_DIR: state, AXF_SESSION_CHECKIN_PROBE: 'up', ...extra });

// ---- registration
{
  const settings = JSON.parse(readFileSync(join(ROOT, '.claude/settings.json'), 'utf8'));
  const pre = settings.hooks?.PreToolUse || [];
  const entry = pre.find((e) => (e.hooks || []).some((h) => /session-checkin\.mjs/.test(h.command || '')));
  ok(entry, 'settings.json registers the hook under PreToolUse');
  const m = new RegExp(`^(${entry.matcher})$`);
  for (const t of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash']) ok(m.test(t), `the matcher covers ${t}`);
  for (const t of ['Read', 'Grep', 'Glob']) ok(!m.test(t), `the matcher leaves ${t} alone`);
  ok(entry.hooks.every((h) => h.type === 'command' && h.timeout > 0), 'a command hook with a timeout');
  ok((settings.hooks.SessionStart || []).length > 0, 'the SessionStart hooks are still there');
}

// ---- reads and writes
{
  for (const t of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) ok(H.isWrite(t, {}), `${t} writes`);
  for (const t of ['Read', 'Grep', 'Glob', 'WebFetch', 'TodoWrite']) ok(!H.isWrite(t, {}), `${t} is not blocked`);
  const reads = [
    'ls -la', 'cat package.json | head -20', 'git status', 'git -C /opt/axf log --oneline -5', 'git diff main...HEAD --stat',
    'git show origin/go-pass:GO-PASS.json', 'git fetch origin go-pass', 'git branch --show-current', 'git branch', 'git remote -v',
    'git stash list', 'git config --get user.name', 'grep -rn "a > b" src | wc -l', 'find . -name "*.mjs" -newer x', 'echo "$(git rev-parse HEAD)"',
    'cat a.json 2>/dev/null | jq .name', 'ls nope 2>&1 | tail -1', 'gh pr view 12 --json state', 'gh pr list', 'gh api repos/o/r/pulls',
    'sed -n 1,20p README.md', 'curl -s https://example.com/health', 'node --version', 'cd framework && ls', 'if [ -f a ]; then cat a; fi',
    'FOO=1 printenv FOO', 'test -d .git && echo yes || echo no', '',
  ];
  for (const c of reads) ok(!H.bashMutates(c), `read: ${c}`);
  const writes = [
    'rm -rf build', 'echo hi > a.txt', 'cat a >> b', 'git commit -m "x"', 'git push -u origin HEAD', 'git checkout -b x', 'git branch -D old',
    'git branch new-one', 'git stash', 'git config user.name x', 'git remote add o url', 'git tag v1', 'npm install', 'node build.mjs',
    'python3 -c "open(1)"', 'sed -i s/a/b/ f', 'find . -name "*.tmp" -delete', 'find . -exec rm {} \\;', 'mkdir -p a/b', 'touch a', 'mv a b',
    'cp a b', 'ls && rm a', 'ls; touch b', 'cat a | tee b', 'echo $(rm a)', 'echo `touch a`', 'gh pr merge 3', 'gh pr create --fill',
    'gh api -X POST repos/o/r/issues', 'curl -X POST https://x/y', 'curl -d a=1 https://x/y', 'curl -o f https://x/y', 'chmod +x a', 'ln -s a b',
    'xargs rm', 'bash -c "rm a"', 'sort -o out in', 'cat <<EOF\nx\nEOF', 'unknown-tool --flag', 'env X=1 node a.mjs', 'docker run x', 'kill 1',
  ];
  for (const c of writes) ok(H.bashMutates(c), `write: ${c}`);
  ok(H.isWrite('Bash', { command: 'rm a' }) && !H.isWrite('Bash', { command: 'ls' }), 'Bash is judged by its command');

  // the check-in is never blocked, and cannot carry a write along
  ok(!H.bashMutates('node .claude/hooks/session-checkin.mjs start --client code --summary "fix the lander"'), 'the start command passes');
  ok(!H.bashMutates('node .claude/hooks/session-checkin.mjs status'), 'the status command passes');
  ok(!H.bashMutates('node /opt/axf/.claude/hooks/session-checkin.mjs mark --session cs-1a2b'), 'the mark command passes');
  ok(!H.bashMutates('node framework/cli/axf.mjs claude-session start --client code --summary "x"'), 'axf claude-session start passes');
  ok(H.bashMutates('node .claude/hooks/session-checkin.mjs start --summary x && rm -rf .'), 'a check-in chained to a write is a write');
  ok(H.bashMutates('node .claude/hooks/session-checkin.mjs start --summary x > out'), 'a check-in redirected into a file is a write');
  ok(H.bashMutates('node .claude/hooks/session-checkin.mjs nuke'), 'only start, mark and status');
}

// ---- decide: blocked until checked in
const noNet = { consoleReachable: async () => true, readGoPass: () => null };
{
  const edit = { tool_name: 'Edit', tool_input: { file_path: 'a' }, session_id: 'sess-1' };
  let d = await H.decide(edit, env(), noNet);
  ok(!d.allow, 'Edit is refused before check-in');
  ok(/has not checked in/.test(d.message) && /claude_session_start/.test(d.message) && /session-checkin\.mjs start/.test(d.message), 'the message says how to check in');
  ok(/Reads still work/.test(d.message) && /Go pass/.test(d.message), 'the message says reads work and names the go pass');
  ok(!/[{}$]\w*undefined|\[object/.test(d.message), 'the message is plain');
  for (const t of ['Write', 'MultiEdit', 'NotebookEdit']) ok(!(await H.decide({ tool_name: t, session_id: 'sess-1' }, env(), noNet)).allow, `${t} is refused before check-in`);
  ok(!(await H.decide({ tool_name: 'Bash', tool_input: { command: 'git commit -m x' }, session_id: 'sess-1' }, env(), noNet)).allow, 'mutating Bash is refused before check-in');
  ok((await H.decide({ tool_name: 'Bash', tool_input: { command: 'git status' }, session_id: 'sess-1' }, env(), noNet)).allow, 'read-only Bash passes before check-in');
  ok((await H.decide({ tool_name: 'Read', tool_input: { file_path: 'a' }, session_id: 'sess-1' }, env(), noNet)).allow, 'Read passes before check-in');
  ok((await H.decide({ tool_name: 'Bash', tool_input: { command: 'node .claude/hooks/session-checkin.mjs start --summary "x"' }, session_id: 'sess-1' }, env(), noNet)).allow, 'the check-in command passes before check-in');

  // env marker
  ok((await H.decide(edit, env({ AXF_SESSION_CHECKIN: 'cs-abc' }), noNet)).allow, 'env AXF_SESSION_CHECKIN checks the session in');
  for (const v of ['', '0', 'off', 'false', 'no', ' OFF ']) ok(!(await H.decide(edit, env({ AXF_SESSION_CHECKIN: v }), noNet)).allow, `AXF_SESSION_CHECKIN=${JSON.stringify(v)} is not a check-in`);

  // marker file: by the hook's session id, by CLAUDE_CODE_SESSION_ID, by AXF_SESSION, by an explicit state dir
  mkdirSync(join(state, 'sessions', 'sess-2'), { recursive: true });
  writeFileSync(join(state, 'sessions', 'sess-2', H.MARKER), '{}');
  ok((await H.decide({ ...edit, session_id: 'sess-2' }, env(), noNet)).allow, 'a marker under the session id checks it in');
  ok(!(await H.decide(edit, env(), noNet)).allow, 'another session\'s marker does not');
  ok((await H.decide({ ...edit, session_id: '' }, env({ CLAUDE_CODE_SESSION_ID: 'sess-2' }), noNet)).allow, 'a marker under CLAUDE_CODE_SESSION_ID');
  ok((await H.decide({ ...edit, session_id: 'other' }, env({ AXF_SESSION: 'sess-2' }), noNet)).allow, 'a marker under AXF_SESSION');
  const own = join(dir, 'own-state'); mkdirSync(own); writeFileSync(join(own, H.MARKER), '{}');
  ok((await H.decide(edit, env({ AXF_SESSION_STATE_DIR: own }), noNet)).allow, 'a marker in AXF_SESSION_STATE_DIR');
  ok(!(await H.decide({ ...edit, session_id: '../../sess-2' }, env(), noNet)).allow, 'a session id that is not an id finds no marker');

  // a headless run the launcher booked
  ok((await H.decide(edit, env({ AXF_AGENT_BOOKED: 'job-1', AXF_SURFACE: 'pipeline' }), noNet)).allow, 'a launcher-booked headless run counts as checked in');
  ok(!(await H.decide(edit, env({ AXF_SURFACE: 'pipeline' }), noNet)).allow, 'a pipeline surface alone does not');
}

// ---- the two passes
{
  const edit = { tool_name: 'Write', tool_input: {}, session_id: 'sess-9' };
  ok((await H.decide(edit, env({ AXF_SURFACE: 'autofixer' }), noNet)).allow, 'the Pipeline Autofixer passes');
  ok(!(await H.decide(edit, env({ AXF_SURFACE: 'lander' }), noNet)).allow, 'another surface does not');

  const now = '2026-12-08T12:00:00.000Z';
  const good = { $axhub: 'go-pass@1', state: 'go', expiresAt: '2026-12-08T18:00:00.000Z' };
  const down = (pass) => ({ consoleReachable: async () => false, readGoPass: () => pass });
  const up = (pass) => ({ consoleReachable: async () => true, readGoPass: () => pass });
  const e = env({ AXF_SESSION_CHECKIN_NOW: now });
  ok((await H.decide(edit, e, down(good))).allow, 'console down + a valid go pass passes');
  ok(!(await H.decide(edit, e, up(good))).allow, 'a go pass does not replace the check-in while the console answers');
  const d = await H.decide(edit, e, down(null));
  ok(!d.allow && /cannot be reached and there is no valid go pass/.test(d.message), 'console down + no go pass is refused, and says so');
  ok(!(await H.decide(edit, e, down({ ...good, expiresAt: '2026-12-08T11:59:59.000Z' }))).allow, 'an expired go pass is refused');
  ok(!(await H.decide(edit, e, down({ ...good, state: 'stop' }))).allow, 'a pass that does not say go is refused');
  ok(!(await H.decide(edit, e, down({ state: 'go' }))).allow, 'a pass without an expiry is refused');
  ok(H.goPassValid(good, Date.parse(now)) && !H.goPassValid(null) && !H.goPassValid({ state: 'go', expiresAt: 'soon' }), 'goPassValid');

  // the pass file and the probe pins, as the real functions read them
  const passFile = join(dir, 'GO-PASS.json'); writeFileSync(passFile, JSON.stringify(good));
  eq(H.readGoPass({ AXF_SESSION_CHECKIN_GO_PASS: passFile }).state, 'go', 'readGoPass reads the pinned file');
  eq(H.readGoPass({ AXF_SESSION_CHECKIN_GO_PASS: join(dir, 'missing.json') }), null, 'a missing pass is no pass');
  ok(await H.consoleReachable({ AXF_SESSION_CHECKIN_PROBE: 'up' }) && !(await H.consoleReachable({ AXF_SESSION_CHECKIN_PROBE: 'down' })), 'the probe can be pinned');
  ok(!(await H.consoleReachable({}, { fetch: async () => { throw new Error('ECONNREFUSED'); } })), 'a refused connection = not reached');
  ok(!(await H.consoleReachable({}, { fetch: async () => ({ status: 502 }) })), 'a gateway error = not reached');
  ok(await H.consoleReachable({}, { fetch: async () => ({ status: 401 }) }), 'any other answer = reached');
}

// ---- the hook as a process: stdin JSON in, exit 0 (pass) or 2 (blocked, message on stderr)
const run = (payload, extra = {}, args = []) => spawnSync(process.execPath, [HOOK, ...args], { input: typeof payload === 'string' ? payload : JSON.stringify(payload), env: env(extra), encoding: 'utf8', cwd: dir });
{
  let r = run({ tool_name: 'Edit', tool_input: { file_path: 'x' }, session_id: 'proc-1' });
  eq(r.status, 2, 'blocked = exit 2');
  ok(/has not checked in/.test(r.stderr) && r.stdout === '', 'the message goes to stderr');
  eq(run({ tool_name: 'Read', tool_input: {}, session_id: 'proc-1' }).status, 0, 'a read = exit 0');
  eq(run({ tool_name: 'Bash', tool_input: { command: 'ls' }, session_id: 'proc-1' }).status, 0, 'read-only Bash = exit 0');
  eq(run({ tool_name: 'Bash', tool_input: { command: 'rm -rf x' }, session_id: 'proc-1' }).status, 2, 'mutating Bash = exit 2');
  eq(run({ tool_name: 'Edit', session_id: 'proc-1' }, { AXF_SESSION_CHECKIN: '1' }).status, 0, 'checked in by env = exit 0');
  eq(run({ tool_name: 'Edit', session_id: 'proc-1' }, { AXF_SURFACE: 'autofixer' }).status, 0, 'the Autofixer = exit 0');
  const passFile = join(dir, 'pass-live.json');
  writeFileSync(passFile, JSON.stringify({ state: 'go', expiresAt: new Date(Date.now() + 3600e3).toISOString() }));
  eq(run({ tool_name: 'Edit', session_id: 'proc-1' }, { AXF_SESSION_CHECKIN_PROBE: 'down', AXF_SESSION_CHECKIN_GO_PASS: passFile }).status, 0, 'console down + go pass = exit 0');
  writeFileSync(passFile, JSON.stringify({ state: 'go', expiresAt: new Date(Date.now() - 1000).toISOString() }));
  r = run({ tool_name: 'Edit', session_id: 'proc-1' }, { AXF_SESSION_CHECKIN_PROBE: 'down', AXF_SESSION_CHECKIN_GO_PASS: passFile });
  eq(r.status, 2, 'console down + expired pass = exit 2');
  eq(run('not json').status, 0, 'input that is not a hook call is not judged');
  eq(run('').status, 0, 'empty input is not judged');
}

// ---- the check-in commands against a stand-in console
{
  const calls = [];
  const srv = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, body, auth: req.headers.authorization || '' });
      const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url.startsWith('/off/')) return send(404, { detail: 'Not Found' });
      if (req.method === 'POST' && req.url === '/api/plugins/claude-session/session-start') {
        const b = JSON.parse(body);
        if (!['voice', 'chat', 'code', 'headless'].includes(b.client)) return send(400, { detail: 'client is one of voice, chat, code, headless' });
        return send(200, { session: 'cs-test1', client: b.client, summary: b.summary, status: 'asking', asking: true, agent: { id: 'amber', name: 'Amber', intro: 'I am Amber.' } });
      }
      if (req.method === 'GET' && req.url === '/api/plugins/claude-session/agent?session=cs-test1') return send(200, { session: 'cs-test1', status: 'set', agent: { id: 'amber', name: 'Amber' } });
      return send(404, { detail: 'no Claude session' });
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const cli = async (args, extra = {}) => { const out = []; const err = []; const code = await H.cli(args, env({ AXF_CONSOLE_URL: base, ...extra }), { out: (s) => out.push(s), err: (s) => err.push(s) }); return { code, out: out.join('\n'), err: err.join('\n') }; };
  const edit = (id) => ({ tool_name: 'Edit', tool_input: {}, session_id: id });

  // start: asks the console, writes the marker, the hook then lets writes through
  ok(!(await H.decide(edit('cli-1'), env(), noNet)).allow, 'cli-1 starts blocked');
  let r = await cli(['start', '--client', 'code', '--summary', 'check the hook'], { CLAUDE_CODE_SESSION_ID: 'cli-1', AXF_TOKEN: 'tok' });
  eq(r.code, 0, 'start exits 0');
  ok(/Checked in as Amber/.test(r.out) && /cs-test1/.test(r.out) && /AXF_AGENT=amber/.test(r.out), 'start says who the session is');
  const sent = calls.at(-1);
  eq([sent.method, sent.url, sent.auth], ['POST', '/api/plugins/claude-session/session-start', 'Bearer tok'], 'start calls claude_session_start with the token');
  eq(JSON.parse(sent.body), { client: 'code', summary: 'check the hook' }, 'start sends client and summary');
  const marker = JSON.parse(readFileSync(join(state, 'sessions', 'cli-1', H.MARKER), 'utf8'));
  eq([marker.$axf, marker.from, marker.session, marker.agent], [H.SCHEMA, 'claude_session_start', 'cs-test1', 'amber'], 'the marker records the check-in');
  ok(!('ticket' in marker) && !JSON.stringify(marker).includes('tok'), 'no secret in the marker');
  ok((await H.decide(edit('cli-1'), env(), noNet)).allow, 'after start, writes pass');
  eq(run({ tool_name: 'Write', session_id: 'cli-1' }).status, 0, 'after start, the hook process passes writes');
  ok(!(await H.decide(edit('cli-2'), env(), noNet)).allow, 'another session is still blocked');

  // start: the defaults and the refusals
  r = await cli(['start', '--summary', 'unattended'], { CLAUDE_CODE_SESSION_ID: 'cli-h', CLAUDE_CODE_SESSION_ATTENDED: '0' });
  eq(JSON.parse(calls.at(-1).body).client, 'headless', 'an unattended session checks in as headless');
  eq((await cli(['start', '--client', 'code'], { CLAUDE_CODE_SESSION_ID: 'cli-3' })).code, 2, 'start without a summary is a usage error');
  r = await cli(['start', '--client', 'robot', '--summary', 'x'], { CLAUDE_CODE_SESSION_ID: 'cli-3' });
  ok(r.code === 1 && /refused by the console \(HTTP 400\)/.test(r.err), 'a refusal by the console is said plainly');
  ok(!existsSync(join(state, 'sessions', 'cli-3', H.MARKER)), 'a refused check-in writes no marker');
  eq((await cli(['start', '--summary', 'x'])).code, 2, 'no session to mark is a usage error');
  eq((await cli(['bogus'])).code, 2, 'an unknown command is a usage error');

  // mark: a session that called the MCP tool itself
  r = await cli(['mark', '--session', 'cs-test1'], { AXF_SESSION: 'cli-4' });
  ok(r.code === 0 && existsSync(join(state, 'sessions', 'cli-4', H.MARKER)), 'mark confirms the session with the console and writes the marker');
  r = await cli(['mark', '--session', 'cs-nobody'], { AXF_SESSION: 'cli-5' });
  ok(r.code === 1 && !existsSync(join(state, 'sessions', 'cli-5', H.MARKER)), 'mark refuses a session the console does not know');
  eq((await cli(['mark'], { AXF_SESSION: 'cli-5' })).code, 2, 'mark needs a session');

  // the plugin is off: nothing to check in with
  r = await cli(['start', '--summary', 'x'], { AXF_CONSOLE_URL: `${base}/off`, CLAUDE_CODE_SESSION_ID: 'cli-6' });
  ok(r.code === 0 && /plugin is off/.test(r.out) && existsSync(join(state, 'sessions', 'cli-6', H.MARKER)), 'a console without the Claude sessions plugin marks the session');

  // status
  eq((await cli(['status'], { CLAUDE_CODE_SESSION_ID: 'cli-1' })).code, 0, 'status: checked in');
  r = await cli(['status'], { CLAUDE_CODE_SESSION_ID: 'cli-2' });
  ok(r.code === 1 && /not checked in/.test(r.out), 'status: not checked in');

  await new Promise((res) => srv.close(res));
  // the console is gone
  r = await cli(['start', '--summary', 'x'], { CLAUDE_CODE_SESSION_ID: 'cli-7' });
  ok(r.code === 1 && /cannot be reached/.test(r.err) && /Go pass/.test(r.err) && !existsSync(join(state, 'sessions', 'cli-7', H.MARKER)), 'an unreachable console: no marker, and the go pass is named');
}

rmSync(dir, { recursive: true, force: true });
console.log(`session-checkin@1: ${n} checks passed`);
