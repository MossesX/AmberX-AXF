/**
 * `amberx.claude.ask` (amberx-claude-ask@1): a plugin asks Claude one question and gets the words back, on Brett's
 * Claude subscription, never an API key.
 *
 *   const r = await ctx.run('amberx.claude.ask', { system, prompt, purpose: 'runpod.chat', answer: 'json' });
 *   // r.ok: { text, purpose }        r.ok === false: { code, message } in plain words
 *
 * This is the answer the RunPod plugin's door expects (apps/devconsole/plugins/runpod/newpod/picker.ts,
 * `claudeThroughShell`: `text` on the answer; its chat, chat/engine.ts, goes through the same door).
 *
 * Whose Claude: the host's saved Claude subscription logins, the same ones headless builds run on. The worker the
 * router picks takes the question (deploy/claude-workers.mjs `claim`, released when the answer is in), else the
 * console's own account; the login is taken the way deploy/claude-headless.sh takes it (deploy/claude-login.mjs
 * `snapshot`, then `release`), and `claude -p` runs with that login's config folder. Both scripts are only run,
 * never changed. A login that turns out to be an API-key account is refused and the next one is tried: this file
 * never reads ANTHROPIC_API_KEY (or ANTHROPIC_AUTH_TOKEN) and never passes one. The child's environment is made
 * from a short list of plain variables plus the login's own config folder and token, so nothing inherited can bill
 * a key.
 *
 * Nothing secret leaves: the log says what was asked for (the purpose), how long it took and how it ended, never a
 * token, an account's address or Claude's raw error output; an answer that fails says what happened in plain words.
 * A Claude that does not answer in time is stopped and answers with a plain message (no hang).
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLAUDE_ASK_COMMAND = 'amberx.claude.ask';
/** Opus only: the rules name no other model for the console's Claude (framework/core/model-policy.mjs). */
export const CLAUDE_ASK_MODEL = 'opus';
export const CLAUDE_ASK_TIMEOUT_MS = 120_000;
const PROMPT_CAP = 60_000;
const SYSTEM_CAP = 20_000;
const ANSWER_CAP = 40_000;

/** What the plain failures say. One place, the same words everywhere. */
export const CLAUDE_ASK_SAID = Object.freeze({
  noSignIn: 'Claude is not signed in on this server: no Claude subscription login is saved here, so it cannot answer. Sign a Claude subscription in on the server, then try again.',
  notHere: 'Claude cannot be reached from this server: its Claude sign-ins and the claude program are not here. Nothing was asked.',
  timeout: (ms: number) => `Claude did not answer within ${Math.round(ms / 1000)} seconds, so it was stopped and nothing was done. Try again in a minute.`,
  usage: 'Claude\'s usage limit is reached on every signed-in subscription, so it cannot answer now. Try again when the limit resets.',
  failed: 'Claude could not answer this time. Nothing was done; try again in a minute.',
  empty: 'Claude gave no answer. Try again, or say it another way.',
  noPrompt: 'Nothing to ask: the question (prompt) is empty.',
  busy: 'Claude is already answering as many questions as this server allows. Try again in a moment.',
});

export type ClaudeAskCode = 'invalid' | 'no_sign_in' | 'not_available' | 'timeout' | 'usage_limit' | 'failed';

export class ClaudeAskError extends Error {
  constructor(readonly code: ClaudeAskCode, message: string) { super(message); this.name = 'ClaudeAskError'; }
}

/** One login taken for one question. `env` holds only CLAUDE_CONFIG_DIR and, when the account has one, its OAuth token. */
export interface ClaudeLogin { account: string; kind: 'subscription' | 'api'; env: Record<string, string>; release(): void }
export type TakeLogin = (o: { session: string; exclude: readonly string[] }) => Promise<ClaudeLogin | null>;

export interface ClaudeRunResult { code: number | null; stdout: string; timedOut: boolean }
export type RunClaude = (o: { args: string[]; stdin: string; env: Record<string, string>; cwd: string; timeoutMs: number }) => Promise<ClaudeRunResult>;

export interface ClaudeAskOptions {
  /** the login for one question ('' = none saved); default: the host's worker sign-ins (deploy/claude-*.mjs) */
  login?: TakeLogin;
  /** runs `claude`; default: the claude program on PATH */
  run?: RunClaude;
  /** mark an account out (usage | auth) so the router skips it; default: deploy/claude-workers.mjs limit */
  markOut?: (account: string, kind: 'usage' | 'auth') => void;
  timeoutMs?: number;
  /** how many questions at once (default 3) */
  most?: number;
  log?: (line: string) => void;
  /** the plain variables a child gets (default: this process's PATH, HOME, LANG, TZ, TMPDIR) */
  baseEnv?: Record<string, string>;
}

export interface ClaudeAskArgs { system?: unknown; prompt?: unknown; purpose?: unknown; answer?: unknown }
export interface ClaudeAnswer { text: string; purpose: string }
export type ClaudeAsk = (args: ClaudeAskArgs) => Promise<ClaudeAnswer>;

const words = (v: unknown, cap: number) => (typeof v === 'string' ? v : '').slice(0, cap);
const purposeOf = (v: unknown) => (typeof v === 'string' ? v.replace(/[^a-zA-Z0-9._-]+/g, '').slice(0, 60) : '') || 'plugin';

/** Anything that looks like a credential, taken out of a line before it is logged. Pure. */
export function scrubSecrets(line: string): string {
  return String(line)
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, '[hidden]')
    .replace(/\b(?:ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN)\s*[=:]\s*\S+/g, 'a key=[hidden]')
    .replace(/\b(?:Bearer|token)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '[hidden]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[an address]')
    .replace(/[A-Za-z0-9_-]{40,}/g, '[hidden]');
}

/** How `claude -p --output-format json` ended, read from its output. Pure. */
export function readClaudeOutput(stdout: string): { ok: true; text: string } | { ok: false; why: 'usage' | 'auth' | 'failed' } {
  let last: Record<string, unknown> | null = null;
  const all = String(stdout).trim();
  const tries = [all, ...all.split('\n').reverse()];
  for (const t of tries) { try { const j = JSON.parse(t); if (j && typeof j === 'object' && !Array.isArray(j)) { last = j; break; } } catch { /* next */ } }
  if (!last) return { ok: false, why: 'failed' };
  const text = typeof last.result === 'string' ? last.result : '';
  const isError = last.is_error === true || (typeof last.subtype === 'string' && last.subtype !== 'success');
  const said = text.toLowerCase();
  if (isError || /^(?:claude ai usage limit reached|you've hit your limit|not logged in|invalid api key|oauth token has expired)/.test(said)) {
    if (/usage limit|hit your limit|rate limit|limit reached/.test(said)) return { ok: false, why: 'usage' };
    if (/not logged in|\/login|invalid api key|oauth|authenticat|unauthori[sz]ed|credential/.test(said)) return { ok: false, why: 'auth' };
    return { ok: false, why: 'failed' };
  }
  return text.trim() ? { ok: true, text } : { ok: false, why: 'failed' };
}

/** The `claude` arguments for one question: print mode, Opus, no tools, no MCP servers, no user settings or hooks. Pure. */
export function claudeArgs(system: string): string[] {
  return ['-p', '--output-format', 'json', '--model', CLAUDE_ASK_MODEL, '--tools', '', '--strict-mcp-config', '--setting-sources', 'project', '--no-session-persistence',
    ...(system ? ['--system-prompt', system] : [])];
}

const PLAIN_ENV = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'USER'];
const BILLING_ENV = /^(?:ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN)$/;

/** The plain variables a child starts from: read by name, so a key in this process's environment is never read. */
function plainEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of PLAIN_ENV) { const v = process.env[k]; if (typeof v === 'string' && v) out[k] = v; }
  return out;
}

/** The ask itself. Everything it stands on is handed in, so tests give it a made-up Claude. */
export function createClaudeAsk(o: ClaudeAskOptions = {}): ClaudeAsk {
  const log = (line: string) => { try { o.log?.(scrubSecrets(line)); } catch { /* a log line never stops an answer */ } };
  const take = o.login ?? hostLogins();
  const run = o.run ?? runClaude;
  const markOut = o.markOut ?? hostMarkOut;
  const timeoutMs = o.timeoutMs ?? CLAUDE_ASK_TIMEOUT_MS;
  const most = Math.max(1, o.most ?? 3);
  let asking = 0;
  let seq = 0;

  return async (args) => {
    const purpose = purposeOf(args?.purpose);
    const prompt = words(args?.prompt, PROMPT_CAP).trim();
    const system = words(args?.system, SYSTEM_CAP);
    if (!prompt) throw new ClaudeAskError('invalid', CLAUDE_ASK_SAID.noPrompt);
    if (asking >= most) throw new ClaudeAskError('failed', CLAUDE_ASK_SAID.busy);
    asking += 1;
    const started = Date.now();
    const session = `claude-ask-${process.pid}-${Date.now().toString(36)}-${(seq += 1)}`;
    const exclude: string[] = [];
    let usageHits = 0;
    try {
      // two tries at most: a second account when the first is out of usage or signed out
      for (let attempt = 0; attempt < 2; attempt += 1) {
        let login: ClaudeLogin | null;
        try { login = await take({ session: `${session}-${attempt}`, exclude }); } catch (e) {
          if (e instanceof ClaudeAskError) throw e;
          log(`claude.ask ${purpose}: no login could be taken`);
          throw new ClaudeAskError('not_available', CLAUDE_ASK_SAID.notHere);
        }
        if (!login) {
          if (usageHits) throw new ClaudeAskError('usage_limit', CLAUDE_ASK_SAID.usage);
          log(`claude.ask ${purpose}: no Claude sign-in`);
          throw new ClaudeAskError('no_sign_in', CLAUDE_ASK_SAID.noSignIn);
        }
        if (login.kind !== 'subscription') {
          // an API-key account bills per token: never used here
          try { login.release(); } catch { /* nothing to give back */ }
          exclude.push(login.account); attempt -= 1;
          if (exclude.length > 8) throw new ClaudeAskError('no_sign_in', CLAUDE_ASK_SAID.noSignIn);
          continue;
        }
        const env: Record<string, string> = { ...(o.baseEnv ?? plainEnv()) };
        for (const [k, v] of Object.entries(login.env)) if (!BILLING_ENV.test(k) && typeof v === 'string') env[k] = v;
        for (const k of Object.keys(env)) if (BILLING_ENV.test(k)) delete env[k];
        const cwd = mkdtempSync(join(tmpdir(), 'amberx-claude-ask-'));
        let r: ClaudeRunResult;
        try { r = await run({ args: claudeArgs(system), stdin: prompt, env, cwd, timeoutMs }); } catch {
          log(`claude.ask ${purpose}: the claude program could not be started`);
          throw new ClaudeAskError('not_available', CLAUDE_ASK_SAID.notHere);
        } finally {
          try { login.release(); } catch { /* the copy is cleaned on the next take */ }
          try { rmSync(cwd, { recursive: true, force: true }); } catch { /* temp folder */ }
        }
        if (r.timedOut) { log(`claude.ask ${purpose}: no answer in ${Math.round(timeoutMs / 1000)} s, stopped`); throw new ClaudeAskError('timeout', CLAUDE_ASK_SAID.timeout(timeoutMs)); }
        const read = readClaudeOutput(r.stdout);
        if (read.ok) {
          log(`claude.ask ${purpose}: answered in ${((Date.now() - started) / 1000).toFixed(1)} s`);
          return { text: read.text.slice(0, ANSWER_CAP), purpose };
        }
        if (read.why === 'failed') { log(`claude.ask ${purpose}: Claude failed (exit ${r.code ?? 'none'})`); throw new ClaudeAskError('failed', CLAUDE_ASK_SAID.failed); }
        log(`claude.ask ${purpose}: an account was ${read.why === 'usage' ? 'out of usage' : 'signed out'}, trying the next`);
        if (read.why === 'usage') usageHits += 1;
        try { markOut(login.account, read.why); } catch { /* the router learns it on its own */ }
        exclude.push(login.account);
      }
      throw usageHits ? new ClaudeAskError('usage_limit', CLAUDE_ASK_SAID.usage) : new ClaudeAskError('no_sign_in', CLAUDE_ASK_SAID.noSignIn);
    } finally { asking -= 1; }
  };
}

/* ---------------------------------------------------------------- the host's pieces (the deploy scripts, read only) */

/** The repo's deploy folder: AXF_DIR when set, else the checkout this file is in. */
function deployDir(): string {
  const fromEnv = process.env.AXF_DIR ? join(process.env.AXF_DIR, 'deploy') : '';
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  try { return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'deploy'); } catch { return ''; }
}

/** Where the deploy scripts keep the sign-ins and the router's state: paths only, read by name (never a key). */
const SCRIPT_ENV = ['AXF_CLAUDE_ACCOUNTS', 'AXF_CLAUDE_HOME', 'AXF_CLAUDE_GLOBAL', 'AXF_CLAUDE_SEEN', 'AXF_CLAUDE_WORKERS', 'AXF_WORKERS_ALIVE', 'AXF_HEADLESS_DIR', 'AXF_SHARED_LOGIN', 'AXF_BUILD_PROFILE', 'CLAUDE_CONFIG_DIR'];
function scriptEnv(): Record<string, string> {
  const out = plainEnv();
  for (const k of SCRIPT_ENV) { const v = process.env[k]; if (typeof v === 'string' && v) out[k] = v; }
  return out;
}

/** The subscription's OAuth token from the login's token.env, when it has one; nothing else in that file is read. */
function oauthTokenOf(dir: string): string {
  let text = '';
  try { text = readFileSync(join(dir, 'token.env'), 'utf8'); } catch { return ''; }
  const m = /^export CLAUDE_CODE_OAUTH_TOKEN='((?:[^']|'\\'')*)'$/m.exec(text);
  return m ? m[1]!.replace(/'\\''/g, "'") : '';
}

/** Run a node script of deploy/, with the plain environment only; its output stays in this process. */
function nodeScript(script: string, args: string[], timeoutMs = 20_000): Promise<{ code: number | null; stdout: string }> {
  return new Promise((done) => {
    let stdout = '';
    const child = spawn(process.execPath, [script, ...args], { env: scriptEnv(), stdio: ['ignore', 'pipe', 'ignore'] });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    child.stdout.on('data', (b) => { stdout += String(b); });
    child.on('error', () => { clearTimeout(timer); done({ code: null, stdout: '' }); });
    child.on('close', (code) => { clearTimeout(timer); done({ code, stdout }); });
  });
}

/** The host's worker sign-ins: the router's pick (claim), else the console's own account; the login as the launcher takes it. */
export function hostLogins(dir = deployDir()): TakeLogin {
  const workers = join(dir, 'claude-workers.mjs');
  const logins = join(dir, 'claude-login.mjs');
  return async ({ session, exclude }) => {
    if (!dir || !existsSync(logins)) throw new ClaudeAskError('not_available', CLAUDE_ASK_SAID.notHere);
    let account = '';
    let claimed = false;
    if (existsSync(workers)) {
      const c = await nodeScript(workers, ['claim', '--session', session, '--name', 'claude-ask', '--model', CLAUDE_ASK_MODEL, ...(exclude.length ? ['--exclude', exclude.join(',')] : [])]);
      const m = /^run ([a-z0-9][a-z0-9-]{0,31}) (subscription|api)$/m.exec(c.stdout);
      if (m && m[2] === 'subscription') { account = m[1]!; claimed = true; }
      else if (/^(?:run|queue) /m.test(c.stdout)) { await nodeScript(workers, ['release', '--session', session]); }
    }
    const giveClaim = () => { if (claimed) { claimed = false; void nodeScript(workers, ['release', '--session', session]); } };
    const tryOne = async (asked: string): Promise<ClaudeLogin | null> => {
      const folder = mkdtempSync(join(tmpdir(), 'amberx-claude-login-'));
      const drop = () => { void nodeScript(logins, ['release', '--dir', folder, '--session', session]).finally(() => { try { rmSync(folder, { recursive: true, force: true }); } catch { /* temp */ } }); };
      const s = await nodeScript(logins, ['snapshot', '--dir', folder, '--session', session, '--account', asked, '--sh']);
      // login_dir='…' login_account='…' login_email='…' login_source=… login_token=0|1 login_kind=… login_config='…'
      const line = s.stdout.split('\n').reverse().find((l) => l.startsWith('login_dir=')) ?? '';
      const field = (k: string) => new RegExp(`(?:^| )${k}=(?:'([^']*)'|(\\S*))`).exec(line);
      const val = (k: string) => { const m = field(k); return m ? (m[1] ?? m[2] ?? '') : ''; };
      const name = val('login_account') || asked;
      const kind = val('login_kind');
      const config = val('login_config') || val('login_dir');
      // no login, an API-key account (billed per token) or one already tried: not used
      if (s.code !== 0 || !line || !config || kind !== 'subscription' || exclude.includes(name)) { drop(); return null; }
      const env: Record<string, string> = { CLAUDE_CONFIG_DIR: config };
      // only the subscription's own token
      if (val('login_token') === '1') { const t = oauthTokenOf(val('login_dir')); if (t) env.CLAUDE_CODE_OAUTH_TOKEN = t; }
      return { account: name, kind: 'subscription', env, release: () => { drop(); giveClaim(); } };
    };
    if (account) { const l = await tryOne(account); if (l) return l; giveClaim(); }
    return tryOne('active');
  };
}

function hostMarkOut(account: string, kind: 'usage' | 'auth'): void {
  const workers = join(deployDir(), 'claude-workers.mjs');
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(account) || !existsSync(workers)) return;
  void nodeScript(workers, ['limit', account, '--kind', kind]);
}

/** The claude program, stopped (its whole group) when it runs past the time. */
export const runClaude: RunClaude = (o) => new Promise((done, fail) => {
  let stdout = '';
  let timedOut = false;
  const child = spawn('claude', o.args, { env: o.env, cwd: o.cwd, stdio: ['pipe', 'pipe', 'ignore'], detached: true });
  const kill = () => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } } };
  const timer = setTimeout(() => { timedOut = true; kill(); }, o.timeoutMs);
  child.on('error', (e) => { clearTimeout(timer); fail(e); });
  child.stdout!.on('data', (b) => { if (stdout.length < 4 * ANSWER_CAP) stdout += String(b); });
  child.on('close', (code) => { clearTimeout(timer); done({ code, stdout, timedOut }); });
  child.stdin!.on('error', () => { /* it ended before reading */ });
  child.stdin!.end(o.stdin);
});

/* ---------------------------------------------------------------- how a plugin reaches it */

type RunFn = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
const FRAME = 'amberx-shell@1';

/** The shell's answer for an ask: `{ ok, text, purpose }`, or `{ ok: false, code, message }` in plain words. */
export async function answerAsk(ask: ClaudeAsk, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  try {
    const a = await ask(args);
    return { $axf: FRAME, ok: true, command: CLAUDE_ASK_COMMAND, text: a.text, purpose: a.purpose };
  } catch (e) {
    const code = e instanceof ClaudeAskError ? (e.code === 'invalid' ? 'invalid' : e.code === 'not_available' || e.code === 'no_sign_in' ? 'not_available' : 'failed') : 'failed';
    const message = e instanceof ClaudeAskError ? e.message : CLAUDE_ASK_SAID.failed;
    return { $axf: FRAME, ok: false, code, reason: e instanceof ClaudeAskError ? e.code : 'failed', message, command: CLAUDE_ASK_COMMAND };
  }
}

/**
 * A plugin's context with `amberx.claude.ask` answered: every other command goes to the shell as before. The context
 * keeps its keys (the contract's CONTEXT_KEYS); only `run` sees the one command first. The same context always gets
 * the same wrapped one back.
 */
const wrapped = new WeakMap<object, object>();
export function withClaudeAsk<T extends { run: RunFn }>(ctx: T, ask: () => ClaudeAsk): T {
  if (!ctx || typeof ctx !== 'object') return ctx;
  // one wrapped context per context: a plugin that keeps state by its context (a WeakMap) finds it again on every call
  const had = wrapped.get(ctx);
  if (had) return had as T;
  const run: RunFn = (command, args) => (command === CLAUDE_ASK_COMMAND ? answerAsk(ask(), args ?? {}) : ctx.run(command, args));
  // the shell's context is frozen: a new frozen one with the same keys, each read from the shell's, `run` our own
  const out = {} as T;
  for (const k of Reflect.ownKeys(ctx)) {
    const d = Object.getOwnPropertyDescriptor(ctx, k);
    Object.defineProperty(out, k, { enumerable: d?.enumerable ?? true, get: () => (k === 'run' ? run : Reflect.get(ctx, k)) });
  }
  Object.freeze(out);
  wrapped.set(ctx, out);
  return out;
}
