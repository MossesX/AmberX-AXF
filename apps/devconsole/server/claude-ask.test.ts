/**
 * amberx.claude.ask (claude-ask.ts): a plugin loaded through the real shell asks Claude and gets the answer; Claude on
 * Brett's subscription only, never an API key.
 *
 *   npx -y tsx apps/devconsole/server/claude-ask.test.ts
 *
 * Claude is made up (a stand-in `run` and a stand-in sign-in), so nothing here reaches a real Claude or a real login.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAmberxShell } from '../../../framework/core/amberx-shell';
import { createPluginLoader } from '../../../framework/core/amberx-plugin-loader';
import { readPluginFolders } from './files';
import { pluginSource } from './plugins';
import { CLAUDE_ASK_SAID, claudeArgs, createClaudeAsk, readClaudeOutput, scrubSecrets, type ClaudeLogin, type RunClaude, type TakeLogin } from './claude-ask';
import { claudeThroughShell } from '../plugins/runpod/newpod/picker';

let passed = 0;
let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) { passed += 1; console.log(`  ok  ${name}`); } else { failed += 1; console.log(`  FAIL ${name}${detail === undefined ? '' : `\n       ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`); }
};

const SECRET_TOKEN = 'sk-ant-oat01-MADEUPTOKENMADEUPTOKENMADEUPTOKENMADEUP';
const SECRET_KEY = 'sk-ant-api03-MADEUPAPIKEYMADEUPAPIKEYMADEUPAPIKEY';

/** A made-up sign-in: one subscription account, and what it handed out. */
function madeUpLogin(o: { none?: boolean; accounts?: Array<{ account: string; kind: 'subscription' | 'api' }> } = {}) {
  const taken: string[] = [];
  const released: string[] = [];
  const list = o.accounts ?? [{ account: 'worker-one', kind: 'subscription' as const }];
  const take: TakeLogin = async ({ exclude }) => {
    if (o.none) return null;
    const a = list.find((x) => !exclude.includes(x.account));
    if (!a) return null;
    taken.push(a.account);
    const login: ClaudeLogin = { account: a.account, kind: a.kind, env: { CLAUDE_CONFIG_DIR: `/made-up/${a.account}`, CLAUDE_CODE_OAUTH_TOKEN: SECRET_TOKEN, ...(a.kind === 'api' ? { ANTHROPIC_API_KEY: SECRET_KEY } : {}) }, release: () => { released.push(a.account); } };
    return login;
  };
  return { take, taken, released };
}

/** A made-up Claude: answers what the test says, records how it was run. */
function madeUpClaude(answer: (o: Parameters<RunClaude>[0]) => Promise<{ code: number | null; stdout: string; timedOut: boolean }>) {
  const runs: Array<Parameters<RunClaude>[0]> = [];
  const run: RunClaude = async (o) => { runs.push(o); return answer(o); };
  return { run, runs };
}
const said = (text: string, isError = false) => JSON.stringify({ type: 'result', subtype: isError ? 'error' : 'success', is_error: isError, result: text });

// A key in this process's environment: the ask must never read or pass it.
process.env.ANTHROPIC_API_KEY = SECRET_KEY;
process.env.ANTHROPIC_AUTH_TOKEN = SECRET_KEY;
const envReads: string[] = [];
const realEnv = process.env;
process.env = new Proxy(realEnv, { get(t, k, r) { if (typeof k === 'string' && /ANTHROPIC/.test(k)) envReads.push(k); return Reflect.get(t, k, r); } });

const root = mkdtempSync(join(tmpdir(), 'claude-ask-test-'));
try {
  /* ------------------------------------------------------------ a plugin through the real shell */
  mkdirSync(join(root, 'asker'));
  writeFileSync(join(root, 'asker', 'plugin.json'), JSON.stringify({
    $axf: 'amberx-plugin@1', id: 'asker', label: 'Asker', version: '0.1.0', description: 'A plugin made for a test: it asks Claude.', icon: 'chat', audience: 'owner',
    noSettings: 'A plugin made for a test has no settings.',
    commands: [{ id: 'ask', label: 'Ask Claude', effect: 'read', takes: '{ prompt }', phrases: ['asker ask *'], group: 'Claude' }],
  }, null, 2));
  writeFileSync(join(root, 'asker', 'index.ts'), [
    'export const commands = {',
    '  async ask(args: Record<string, unknown>, ctx: { run(c: string, a?: Record<string, unknown>): Promise<unknown> }) {',
    "    return { got: await ctx.run('amberx.claude.ask', { system: 'Answer in JSON.', prompt: args.prompt, purpose: 'asker.test', answer: 'json' }) };",
    '  },',
    '};',
    '',
  ].join('\n'));

  const lines: string[] = [];
  const login = madeUpLogin();
  const claude = madeUpClaude(async (o) => ({ code: 0, stdout: said(`{"echo":${JSON.stringify(o.stdin)}}`), timedOut: false }));
  const ask = createClaudeAsk({ login: login.take, run: claude.run, markOut: () => undefined, log: (l) => lines.push(l), baseEnv: { PATH: '/usr/bin', HOME: '/made-up-home' } });
  const shell = createAmberxShell({});
  const loader = createPluginLoader({ shell, source: pluginSource(readPluginFolders(root), { root, claude: ask }) });
  const loaded: any = await loader.load('asker');
  check('a plugin made for the test loads through the real shell', loaded.ok, loaded);

  const r: any = await shell.run('asker.ask', { prompt: 'which GPU for a small model' });
  check('the plugin calls amberx.claude.ask and gets the made-up Claude\'s answer', r.ok && r.got?.ok === true && r.got?.text === '{"echo":"which GPU for a small model"}', r);
  check('the answer says what it was for', r.got?.purpose === 'asker.test');
  check('the question went in on stdin, the system prompt as the system prompt, on Opus, no tools', claude.runs[0]?.stdin === 'which GPU for a small model' && claude.runs[0]!.args.join(' ').includes('--system-prompt Answer in JSON.') && claude.runs[0]!.args.includes('opus') && claude.runs[0]!.args.includes('--tools'));
  check('the sign-in was given back after the answer', login.released.join() === 'worker-one', login.released);

  // the RunPod plugin's own door reads the answer the way it expects (text)
  const door = claudeThroughShell(async (c, a) => ((await shell.run('asker.ask', a ?? {})) as any).got);
  const viaDoor = await door({ system: 's', prompt: 'hello', purpose: 'runpod.chat' });
  check('RunPod\'s door (claudeThroughShell) reads the answer as it expects', viaDoor === '{"echo":"hello"}', viaDoor);

  /* ------------------------------------------------------------ never an API key */
  const env = claude.runs[0]!.env;
  check('the claude program gets no API key, whatever this process holds', !('ANTHROPIC_API_KEY' in env) && !('ANTHROPIC_AUTH_TOKEN' in env), Object.keys(env));
  check('it runs on the subscription\'s own config folder', env.CLAUDE_CONFIG_DIR === '/made-up/worker-one');
  check('the ask never read ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN from the environment', envReads.length === 0, envReads);

  const apiFirst = madeUpLogin({ accounts: [{ account: 'api-worker', kind: 'api' }, { account: 'sub-worker', kind: 'subscription' }] });
  const c2 = madeUpClaude(async () => ({ code: 0, stdout: said('fine'), timedOut: false }));
  const a2 = await createClaudeAsk({ login: apiFirst.take, run: c2.run, markOut: () => undefined, baseEnv: {} })({ prompt: 'x' });
  check('an API-key account is passed over for a subscription', a2.text === 'fine' && c2.runs.length === 1 && c2.runs[0]!.env.CLAUDE_CONFIG_DIR === '/made-up/sub-worker' && !('ANTHROPIC_API_KEY' in c2.runs[0]!.env), c2.runs.map((x) => x.env));
  const onlyApi = madeUpLogin({ accounts: [{ account: 'api-worker', kind: 'api' }] });
  const c3 = madeUpClaude(async () => ({ code: 0, stdout: said('should not run'), timedOut: false }));
  let onlyApiSaid = '';
  try { await createClaudeAsk({ login: onlyApi.take, run: c3.run, markOut: () => undefined, baseEnv: {} })({ prompt: 'x' }); } catch (e) { onlyApiSaid = (e as Error).message; }
  check('with only an API-key account, Claude is not run at all and it says so', c3.runs.length === 0 && onlyApiSaid === CLAUDE_ASK_SAID.noSignIn, onlyApiSaid);

  /* ------------------------------------------------------------ no sign-in, in plain words */
  const shell2 = createAmberxShell({});
  const noLogin = createClaudeAsk({ login: madeUpLogin({ none: true }).take, run: claude.run, markOut: () => undefined, baseEnv: {} });
  const loader2 = createPluginLoader({ shell: shell2, source: pluginSource(readPluginFolders(root), { root, claude: noLogin }) });
  await loader2.load('asker');
  const r4: any = await shell2.run('asker.ask', { prompt: 'x' });
  check('no sign-in: a plain no, in words', r4.ok && r4.got?.ok === false && r4.got?.message === CLAUDE_ASK_SAID.noSignIn && /not signed in/.test(r4.got.message), r4);

  const signedOut = madeUpClaude(async () => ({ code: 1, stdout: said('Not logged in · Please run /login', true), timedOut: false }));
  const marked: string[] = [];
  const r5 = await createClaudeAsk({ login: madeUpLogin().take, run: signedOut.run, markOut: (a, k) => marked.push(`${a}:${k}`), baseEnv: {} })({ prompt: 'x' }).then(() => '', (e) => (e as Error).message);
  check('a login that turns out signed out: the account is marked out and it says not signed in', r5 === CLAUDE_ASK_SAID.noSignIn && marked.join() === 'worker-one:auth', { r5, marked });

  const usage = madeUpClaude(async () => ({ code: 1, stdout: said('Claude AI usage limit reached|1767400000', true), timedOut: false }));
  const two = madeUpLogin({ accounts: [{ account: 'a', kind: 'subscription' }, { account: 'b', kind: 'subscription' }] });
  const r6 = await createClaudeAsk({ login: two.take, run: usage.run, markOut: () => undefined, baseEnv: {} })({ prompt: 'x' }).then(() => '', (e) => (e as Error).message);
  check('out of usage: the next account is tried, then a plain message', usage.runs.length === 2 && two.taken.join() === 'a,b' && r6 === CLAUDE_ASK_SAID.usage, { r6, taken: two.taken });

  /* ------------------------------------------------------------ Claude not answering: a plain message, no hang */
  const slow: RunClaude = (o) => new Promise((done) => { const t = setTimeout(() => done({ code: null, stdout: '', timedOut: true }), o.timeoutMs); void t; });
  const t0 = Date.now();
  const shell3 = createAmberxShell({});
  const slowAsk = createClaudeAsk({ login: madeUpLogin().take, run: slow, markOut: () => undefined, timeoutMs: 300, baseEnv: {}, log: (l) => lines.push(l) });
  const loader3 = createPluginLoader({ shell: shell3, source: pluginSource(readPluginFolders(root), { root, claude: slowAsk }) });
  await loader3.load('asker');
  const r7: any = await shell3.run('asker.ask', { prompt: 'x' });
  check('Claude not answering ends with a plain message, not a hang', r7.got?.ok === false && /did not answer within/.test(r7.got?.message ?? '') && Date.now() - t0 < 5000, r7);

  // the real runner stops a claude that never ends (a stand-in program that sleeps)
  const { runClaude } = await import('./claude-ask');
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nsleep 30\n', { mode: 0o755 });
  const t1 = Date.now();
  const stuck = await runClaude({ args: ['-p'], stdin: 'x', env: { PATH: `${bin}:/usr/bin:/bin` }, cwd: root, timeoutMs: 300 });
  check('the real runner stops a claude that does not end, in time', stuck.timedOut && Date.now() - t1 < 5000, stuck);

  const broken = madeUpClaude(async () => ({ code: 2, stdout: 'Error: something broke with token ' + SECRET_TOKEN, timedOut: false }));
  const r8 = await createClaudeAsk({ login: madeUpLogin().take, run: broken.run, markOut: () => undefined, baseEnv: {}, log: (l) => lines.push(l) })({ prompt: 'x' }).then(() => '', (e) => (e as Error).message);
  check('a Claude that fails: a plain message, never its raw output', r8 === CLAUDE_ASK_SAID.failed, r8);
  const empty = await createClaudeAsk({ login: madeUpLogin().take, run: claude.run, baseEnv: {} })({ prompt: '   ' }).then(() => '', (e) => (e as Error).message);
  check('an empty question is refused in words, nothing run', empty === CLAUDE_ASK_SAID.noPrompt);

  /* ------------------------------------------------------------ the host's sign-ins, through stand-in deploy scripts */
  {
    const { hostLogins } = await import('./claude-ask');
    const dep = join(root, 'deploy');
    mkdirSync(dep);
    const calls = join(root, 'calls.txt');
    writeFileSync(join(dep, 'claude-workers.mjs'), `import { appendFileSync } from 'node:fs';
const [cmd, ...rest] = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, 'workers ' + cmd + ' ' + rest.join(' ') + '\\n');
const ex = rest.includes('--exclude') ? rest[rest.indexOf('--exclude') + 1].split(',') : [];
if (cmd === 'claim') console.log(!ex.includes('api-one') ? 'run api-one api' : !ex.includes('sub-one') ? 'run sub-one subscription' : 'none all busy');
`);
    writeFileSync(join(dep, 'claude-login.mjs'), `import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const a = process.argv.slice(2); const f = (k) => a[a.indexOf('--' + k) + 1];
appendFileSync(${JSON.stringify(calls)}, 'login ' + a[0] + ' ' + (a[0] === 'snapshot' ? f('account') : '') + '\\n');
if (a[0] === 'snapshot') {
  const acc = f('account') === 'active' ? 'sub-one' : f('account');
  const d = join(f('dir'), '.axf-claude', f('session')); mkdirSync(d, { recursive: true });
  const api = acc.startsWith('api');
  writeFileSync(join(d, 'token.env'), api ? "unset CLAUDE_CODE_OAUTH_TOKEN\\nexport ANTHROPIC_API_KEY='${SECRET_KEY}'\\n" : "unset ANTHROPIC_API_KEY\\nexport CLAUDE_CODE_OAUTH_TOKEN='${SECRET_TOKEN}'\\n");
  console.log("login_dir='" + d + "' login_account='" + acc + "' login_email='x@example.com' login_source=saved login_token=1 login_kind=" + (api ? 'api' : 'subscription') + " login_config='/made-up/shared/" + acc + "'");
}
`);
    const take = hostLogins(dep);
    const first = await take({ session: 'ask-1', exclude: [] });
    check('the router\'s API-key worker is never used: the console\'s subscription is taken instead', first?.account === 'sub-one' && first.kind === 'subscription', first && { account: first.account, kind: first.kind });
    check('the login is the subscription\'s own config folder and OAuth token, never an API key', first?.env.CLAUDE_CONFIG_DIR === '/made-up/shared/sub-one' && first.env.CLAUDE_CODE_OAUTH_TOKEN === SECRET_TOKEN && !('ANTHROPIC_API_KEY' in (first?.env ?? {})), first && Object.keys(first.env));
    const second = await take({ session: 'ask-2', exclude: ['api-one'] });
    check('a subscription worker the router picks is taken', second?.account === 'sub-one' && second.env.CLAUDE_CONFIG_DIR === '/made-up/shared/sub-one');
    first?.release(); second?.release();
    const none = await take({ session: 'ask-3', exclude: ['api-one', 'sub-one'] });
    check('every account tried: none is handed out', none === null);
    check('reading the host\'s sign-ins read no API key from this process', envReads.length === 0, envReads);
    let gone = '';
    try { await hostLogins(join(root, 'nowhere'))({ session: 's', exclude: [] }); } catch (e) { gone = (e as Error).message; }
    check('no deploy scripts here: says Claude cannot be reached from this server', gone === CLAUDE_ASK_SAID.notHere, gone);
  }

  /* ------------------------------------------------------------ nothing secret in the log */
  const logText = lines.join('\n');
  check('the log has lines', lines.length >= 3, lines);
  check('nothing secret in the log (no token, no key, no sign-in, no config folder)', !logText.includes('sk-ant') && !logText.includes('MADEUP') && !logText.includes('/made-up') && !/worker-one/.test(logText), logText);
  check('the scrubber takes out tokens, keys and addresses', !/sk-ant|@example/.test(scrubSecrets(`CLAUDE_CODE_OAUTH_TOKEN=${SECRET_TOKEN} a@example.com ${SECRET_KEY}`)));

  /* ------------------------------------------------------------ pure pieces */
  {
    const { withClaudeAsk } = await import('./claude-ask');
    const ctx = Object.freeze({ id: 'x', run: async () => ({ ok: true }) });
    check('one context always gets the same wrapped context (plugins keep state by it)', withClaudeAsk(ctx, () => ask) === withClaudeAsk(ctx, () => ask));
  }
  check('reads a good answer', JSON.stringify(readClaudeOutput(said('hi'))) === JSON.stringify({ ok: true, text: 'hi' }));
  check('reads a usage limit', (readClaudeOutput(said('Claude AI usage limit reached|1', true)) as any).why === 'usage');
  check('reads not signed in', (readClaudeOutput(said('Invalid API key · Please run /login', true)) as any).why === 'auth');
  check('reads garbage as failed', (readClaudeOutput('nope') as any).why === 'failed');
  check('the arguments never ask for --bare (that mode takes only an API key)', !claudeArgs('s').includes('--bare'));
} finally {
  process.env = realEnv;
  rmSync(root, { recursive: true, force: true });
}

console.log(`${failed} failed, ${passed} passed`);
if (failed) process.exitCode = 1;
