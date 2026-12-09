#!/usr/bin/env node
/**
 * session-checkin@1: writes are blocked until the session has checked in (Tighten Up Watchdog rules 22, 23, 31).
 *
 * A Claude Code PreToolUse hook (registered in .claude/settings.json for Edit, Write, MultiEdit, NotebookEdit and Bash).
 * It refuses a write (exit 2, a plain message on stderr that says how to check in) until the session has a check-in
 * marker from `claude_session_start`. Reads always pass.
 *
 * Checked in means one of:
 *   - env AXF_SESSION_CHECKIN is set (anything but 0 / off / false / no): the launcher checked the session in;
 *   - `checkin.json` in the session's state dir: $AXF_SESSION_STATE_DIR, or <state root>/sessions/<session id>/ for
 *     the hook's session id, $CLAUDE_CODE_SESSION_ID or $AXF_SESSION (state root: $AXF_STATE_DIR, default ~/.axf);
 *   - env AXF_AGENT_BOOKED: a headless run whose launcher already assigned and booked its agent
 *     (deploy/claude-headless.sh), which is the headless form of the check-in.
 *
 * Passes without a marker:
 *   - the Pipeline Autofixer (AXF_SURFACE=autofixer, deploy/pipeline-autofixer/run.sh);
 *   - a console that cannot be reached, while GO-PASS.json on the repo's go-pass branch says go and has not expired.
 *
 * The same file is the check-in command (it is never blocked by the hook):
 *   node .claude/hooks/session-checkin.mjs start --client code --summary "<what this session is for>" [--agent <id>]
 *       calls the console's claude_session_start (POST session-start on the plugin's API, `apiPath`) and writes the marker
 *   node .claude/hooks/session-checkin.mjs mark --session <console session id>
 *       for a session that called the MCP tool `claude_session_start` itself: confirms it with the console, writes the marker
 *   node .claude/hooks/session-checkin.mjs status
 *       says whether this session is checked in and why
 *
 * Environment: AXF_CONSOLE_URL (default https://console.amberxai.com), AXF_TOKEN, and for tests
 * AXF_SESSION_CHECKIN_PROBE (up | down: skip the network probe), AXF_SESSION_CHECKIN_GO_PASS (a GO-PASS.json path
 * instead of the go-pass branch), AXF_SESSION_CHECKIN_NOW (ISO time: pins the clock).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MARKER = 'checkin.json';
export const SCHEMA = 'session-checkin@1';
export const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SELF = '.claude/hooks/session-checkin.mjs';
const ID = /^[A-Za-z0-9._-]{1,80}$/;
const OFF = new Set(['', '0', 'off', 'false', 'no']);

const nowOf = (env) => { const t = Date.parse(env.AXF_SESSION_CHECKIN_NOW || ''); return Number.isFinite(t) ? t : Date.now(); };
const consoleBase = (env) => (env.AXF_CONSOLE_URL || 'https://console.amberxai.com').replace(/\/+$/, '');
/** A route of the Claude session plugin on the console: the one place this file names the plugin's API. */
export const apiPath = (path = '') => `/api/plugins/claude-session${path}`;

/** Every folder a check-in marker for this session may be in, most specific first. */
export function stateDirs(env = process.env, sessionId = '') {
  const out = [];
  if (env.AXF_SESSION_STATE_DIR) out.push(resolve(env.AXF_SESSION_STATE_DIR));
  const root = resolve(env.AXF_STATE_DIR || join(env.HOME || homedir(), '.axf'));
  for (const id of [sessionId, env.CLAUDE_CODE_SESSION_ID, env.AXF_SESSION]) {
    if (id && ID.test(id)) { const d = join(root, 'sessions', id); if (!out.includes(d)) out.push(d); }
  }
  return out;
}

/** Why the session counts as checked in ('' = it has not checked in). */
export function checkedIn(env = process.env, sessionId = '') {
  if (!OFF.has(String(env.AXF_SESSION_CHECKIN ?? '').trim().toLowerCase())) return 'env AXF_SESSION_CHECKIN';
  for (const d of stateDirs(env, sessionId)) if (existsSync(join(d, MARKER))) return `marker ${join(d, MARKER)}`;
  if (env.AXF_AGENT_BOOKED) return 'the launcher booked this headless run (AXF_AGENT_BOOKED)';
  return '';
}

export const isAutofixer = (env = process.env) => env.AXF_SURFACE === 'autofixer';

// ---------------------------------------------------------------------------------------------- Bash: read or write?

const READ_COMMANDS = new Set(['cat', 'head', 'tail', 'less', 'more', 'ls', 'pwd', 'echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'wc', 'uniq',
  'cut', 'tr', 'diff', 'cmp', 'stat', 'file', 'du', 'df', 'which', 'type', 'printenv', 'date', 'whoami', 'id', 'hostname', 'uname', 'ps', 'pgrep',
  'true', 'false', 'test', '[', '[[', 'cd', 'basename', 'dirname', 'realpath', 'readlink', 'jq', 'column', 'nl', 'tac', 'rev', 'sha256sum', 'md5sum',
  'sleep', 'tree', 'awk', 'nproc', 'free', 'uptime', ':']);
const GIT_READ = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'ls-remote', 'ls-tree', 'describe', 'blame', 'cat-file', 'grep',
  'shortlog', 'merge-base', 'rev-list', 'name-rev', 'for-each-ref', 'show-ref', 'count-objects', 'check-ignore', 'diff-tree', 'var', 'version',
  'help', 'fetch', 'whatchanged', 'show-branch']);
const GIT_BRANCH_READ = /^(-a|-r|-v|-vv|--list|--show-current|--all|--remotes|--contains|--merged|--no-merged)$/;
const GH_READ = new Set(['view', 'list', 'status', 'diff', 'checks', 'watch']);
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', 'time']);

/** Quoted text never holds an operator the split below should see: blank it. */
function unquote(cmd) {
  return cmd.replace(/\\./g, '__').replace(/'[^']*'/g, 'Q').replace(/"(?:[^"\\$`]|\\.)*"/g, 'Q');
}

function segmentMutates(seg) {
  let words = seg.trim().split(/\s+/).filter(Boolean);
  while (words.length && (KEYWORDS.has(words[0]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]))) words = words.slice(1);
  if (!words.length) return false;
  const [cmd, ...rest] = words;
  const flags = rest.filter((w) => w.startsWith('-'));
  const args = rest.filter((w) => !w.startsWith('-'));
  if (cmd === 'git') {
    let i = 0;   // skip global options: -C <dir>, -c <k=v>, --no-pager …
    while (i < rest.length && rest[i].startsWith('-')) i += (rest[i] === '-C' || rest[i] === '-c') ? 2 : 1;
    const sub = rest[i]; const tail = rest.slice(i + 1);
    if (GIT_READ.has(sub)) return false;
    if (sub === 'branch') return !(tail.length === 0 || tail.some((w) => GIT_BRANCH_READ.test(w)));
    if (sub === 'remote') return !(tail.length === 0 || ['-v', 'show', 'get-url'].includes(tail[0]));
    if (sub === 'config') return !tail.some((w) => /^(--get|--get-all|--get-regexp|-l|--list)$/.test(w));
    if (sub === 'stash' || sub === 'worktree') return tail[0] !== 'list';
    if (sub === 'tag') return !(tail.length === 0 || tail[0] === '-l' || tail[0] === '--list');
    if (sub === 'reflog') return !(tail.length === 0 || tail[0] === 'show');
    return true;
  }
  if (cmd === 'gh') {
    if (args[0] === 'api') return rest.some((w) => /^(-X|--method|-f|-F|--field|--raw-field|--input)/.test(w));
    return !GH_READ.has(args[1]);
  }
  if (cmd === 'find') return rest.some((w) => /^-(delete|exec|execdir|ok|okdir|fprint|fprintf|fls)$/.test(w));
  if (cmd === 'sed') return flags.some((w) => /^-[a-zA-Z]*i/.test(w) || w.startsWith('--in-place'));
  if (cmd === 'sort') return flags.some((w) => /^-[a-zA-Z]*o/.test(w) || w.startsWith('--output'));
  if (cmd === 'curl') return rest.some((w) => /^--(request|data|data-.*|form|form-string|upload-file|output|remote-name|json)$/.test(w) || /^-[a-zA-Z]*[XdFToO]/.test(w));
  if (cmd === 'command') return !(rest[0] === '-v' || rest[0] === '-V');
  if (cmd === 'env') return rest.length > 0;
  if (cmd === 'node' || cmd === 'python3' || cmd === 'python') return !(rest.length === 1 && /^(-v|-V|--version)$/.test(rest[0]));
  return !READ_COMMANDS.has(cmd);
}

/** The check-in itself is never blocked: this file's own commands, and the framework's `claude-session start`. */
export function isCheckinCommand(command) {
  const c = String(command || '').trim();
  if (/[;&|`\n<>]|\$\(/.test(unquote(c))) return false;
  if (new RegExp(`^node\\s+(\\S*/)?${SELF.replace(/[.]/g, '\\.')}\\s+(start|mark|status)\\b`).test(c)) return true;
  return /^(node\s+\S*axf\.mjs|axf)\s+claude-session\s+(start|agent)\b/.test(c);
}

/**
 * True when a shell command may change something. Deliberately strict: a command passes as a read only when every part
 * of it is a known read-only command and nothing is redirected into a file; anything it does not know counts as a write.
 */
export function bashMutates(command) {
  const raw = String(command || '');
  if (!raw.trim()) return false;
  if (isCheckinCommand(raw)) return false;
  const c = unquote(raw).replace(/\d*>&\d+|&>\s*\/dev\/null|\d*>>?\s*\/dev\/null|<<<|<\s*\/dev\/null/g, ' ');
  if (/>|<</.test(c)) return true;   // a redirect into a file, or a here-document feeding something
  const parts = c.replace(/\$\(|`|\(|\)|\{\s|\s\}/g, ';').replace(/"/g, ' ').split(/&&|\|\||[;|&\n]/);
  return parts.some(segmentMutates);
}

/** Does this tool call write? Unknown tools are not this hook's business (it is registered for the writers only). */
export function isWrite(tool, input = {}) {
  if (WRITE_TOOLS.has(tool)) return true;
  if (tool === 'Bash') return bashMutates(input?.command);
  return false;
}

// ------------------------------------------------------------------------- the console and the go pass (the way out)

/** Can the console be reached? Any HTTP answer but a gateway error counts as reached. */
export async function consoleReachable(env = process.env, { fetch: f = globalThis.fetch, timeoutMs = 2500 } = {}) {
  const pinned = String(env.AXF_SESSION_CHECKIN_PROBE || '').toLowerCase();
  if (pinned === 'up') return true;
  if (pinned === 'down') return false;
  try {
    const r = await f(`${consoleBase(env)}${apiPath('/agent')}`, { signal: AbortSignal.timeout(timeoutMs), headers: env.AXF_TOKEN ? { authorization: `Bearer ${env.AXF_TOKEN}` } : {} });
    return ![502, 503, 504].includes(r.status);
  } catch { return false; }
}

/** go-pass@1: the pass counts while state is "go" and expiresAt is still ahead. */
export function goPassValid(pass, now = Date.now()) {
  const t = Date.parse(pass?.expiresAt || '');
  return !!pass && pass.state === 'go' && Number.isFinite(t) && t > now;
}

export function readGoPass(env = process.env, cwd = process.cwd()) {
  try {
    if (env.AXF_SESSION_CHECKIN_GO_PASS) return JSON.parse(readFileSync(env.AXF_SESSION_CHECKIN_GO_PASS, 'utf8'));
    const git = (args, timeout) => execFileSync('git', args, { cwd, timeout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    try { git(['fetch', '--quiet', 'origin', 'go-pass'], 8000); } catch { /* offline: the last fetched pass is what there is */ }
    return JSON.parse(git(['show', 'origin/go-pass:GO-PASS.json'], 4000));
  } catch { return null; }
}

// ------------------------------------------------------------------------------------------------------- the decision

export function blockMessage(tool) {
  return [
    `Blocked: this session has not checked in, so ${tool === 'Bash' ? 'commands that change something' : tool} cannot run yet. Reads still work.`,
    'Check in first, one of:',
    '  - call the console MCP tool claude_session_start with {client: "code" (or voice | chat | headless), summary: "<what this session is for>"},',
    `    then run: node ${SELF} mark --session <the session id it answered>`,
    `  - or run: node ${SELF} start --client code --summary "<what this session is for>"`,
    'Then run the same step again.',
    'If the console cannot be reached, tell Brett and ask for a go on axHub (Go pass); writes open while that pass is valid.',
  ].join('\n');
}

/** { allow, why, message? }: the whole rule; the slow checks (console probe, go pass) run only when nothing cheaper decides. */
export async function decide(payload = {}, env = process.env, deps = {}) {
  const tool = payload.tool_name || '';
  if (!isWrite(tool, payload.tool_input)) return { allow: true, why: 'read' };
  const why = checkedIn(env, payload.session_id || '');
  if (why) return { allow: true, why: `checked in: ${why}` };
  if (isAutofixer(env)) return { allow: true, why: 'the Pipeline Autofixer' };
  const reach = deps.consoleReachable || consoleReachable;
  if (!(await reach(env))) {
    const pass = (deps.readGoPass || readGoPass)(env, payload.cwd || process.cwd());
    if (goPassValid(pass, nowOf(env))) return { allow: true, why: `the console cannot be reached and the go pass is valid until ${pass.expiresAt}` };
    return { allow: false, why: 'not checked in; the console cannot be reached and there is no valid go pass', message: `${blockMessage(tool)}\nRight now the console cannot be reached and there is no valid go pass.` };
  }
  return { allow: false, why: 'not checked in', message: blockMessage(tool) };
}

// --------------------------------------------------------------------------------------------- the check-in commands

export function writeMarker(env, record) {
  const dirs = stateDirs(env);
  if (!dirs.length) throw new Error('no session to mark: set AXF_SESSION_STATE_DIR, or run inside a Claude Code session (CLAUDE_CODE_SESSION_ID) or a named one (AXF_SESSION)');
  const body = `${JSON.stringify({ $axf: SCHEMA, from: 'claude_session_start', at: new Date(nowOf(env)).toISOString(), ...record }, null, 1)}\n`;
  for (const d of dirs) { mkdirSync(d, { recursive: true }); writeFileSync(join(d, MARKER), body); }
  return dirs.map((d) => join(d, MARKER));
}

async function consoleCall(env, method, path, body, f = globalThis.fetch) {
  const r = await f(`${consoleBase(env)}${apiPath(path)}`, {
    method, signal: AbortSignal.timeout(15000),
    headers: { 'content-type': 'application/json', 'x-axf-by': 'cli', ...(env.AXF_TOKEN ? { authorization: `Bearer ${env.AXF_TOKEN}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, ok: r.ok, json, text };
}

function flagsOf(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) if (argv[i].startsWith('--')) { out[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i += 1] : 'true'; }
  return out;
}

/** start | mark | status. Returns the exit code; prints plain lines. */
export async function cli(argv, env = process.env, { fetch: f = globalThis.fetch, out = console.log, err = console.error } = {}) {
  const [cmd, ...rest] = argv;
  const flags = flagsOf(rest);
  if (cmd === 'status') {
    const why = checkedIn(env);
    out(why ? `checked in: ${why}` : isAutofixer(env) ? 'not checked in, and not needed: the Pipeline Autofixer' : 'not checked in: writes are blocked');
    return why || isAutofixer(env) ? 0 : 1;
  }
  if (cmd !== 'start' && cmd !== 'mark') { err(`usage: node ${SELF} start --client voice|chat|code|headless --summary "<text>" [--agent <id>] | mark --session <id> | status`); return 2; }
  let answer;
  try {
    if (!stateDirs(env).length) throw Object.assign(new Error('no session to mark: run inside a Claude Code session (CLAUDE_CODE_SESSION_ID), a named one (AXF_SESSION), or set AXF_SESSION_STATE_DIR'), { usage: true });
    if (cmd === 'start') {
      const client = flags.client || (env.CLAUDE_CODE_SESSION_ATTENDED === '0' ? 'headless' : 'code');
      if (!flags.summary || flags.summary === 'true') { err('start needs --summary "<what this session is for>"'); return 2; }
      answer = await consoleCall(env, 'POST', '/session-start', { client, summary: flags.summary, ...(flags.agent ? { agent: flags.agent } : {}), ...(flags.session ? { session: flags.session } : {}) }, f);
    } else {
      if (!flags.session || !ID.test(flags.session)) { err('mark needs --session <the id claude_session_start answered>'); return 2; }
      answer = await consoleCall(env, 'GET', `/agent?session=${encodeURIComponent(flags.session)}`, undefined, f);
    }
  } catch (e) {
    if (e?.usage) { err(e.message); return 2; }
    err(`The console cannot be reached (${consoleBase(env)}): ${e?.message || e}. Not checked in. Tell Brett and ask for a go on axHub (Go pass); writes open while that pass is valid.`);
    return 1;
  }
  if (answer.status === 404 && cmd === 'start') {   // the rule holds "when the Claude sessions plugin is on"
    const files = writeMarker(env, { session: '', agent: '', note: 'the Claude sessions plugin is off on this console: nothing to check in with' });
    out(`The Claude sessions plugin is off on this console, so there is no agent to check in as. Marked: ${files[0]}`);
    return 0;
  }
  if (!answer.ok || !answer.json) {
    err(`Check-in refused by the console (HTTP ${answer.status}): ${String(answer.json?.detail || answer.text || '').slice(0, 300)}`);
    return 1;
  }
  const a = answer.json;
  const agent = typeof a.agent === 'object' && a.agent ? a.agent : { id: a.agent || '' };
  const files = writeMarker(env, { session: a.session || flags.session || '', agent: agent.id || '', agentName: agent.name || '', status: a.status || '' });
  out(`Checked in${agent.name || agent.id ? ` as ${agent.name || agent.id}` : ''}${a.session ? ` (session ${a.session})` : ''}. Writes are open. Marker: ${files[0]}`);
  if (agent.intro || a.intro) out(String(agent.intro || a.intro));
  if (agent.id) out(`Work as this agent: AXF_AGENT=${agent.id}`);
  return 0;
}

// --------------------------------------------------------------------------------------------------------- the hook

async function readStdin() {
  if (process.stdin.isTTY) return '';
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  return s;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length) process.exit(await cli(argv));
  let payload;
  try { payload = JSON.parse(await readStdin()); } catch { process.exit(0); }   // not a hook call: nothing to judge
  const d = await decide(payload);
  if (d.allow) process.exit(0);
  process.stderr.write(`${d.message}\n`);
  process.exit(2);   // PreToolUse: exit 2 blocks the tool call and shows stderr to the session
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
