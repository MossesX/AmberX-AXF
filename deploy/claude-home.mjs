#!/usr/bin/env node
/**
 * claude-home.mjs — one home per Claude login (build account-failover-notify, Nov 8 2026, Brett: "each account's
 * credentials live in exactly ONE store; every token refresh from any build, console or session writes back to that
 * same place. No duplicate copies that can spend a refresh token and leave others dead.").
 *
 * Why (account-1, Nov 6-8 2026): account-1 was signed in on Nov 6 02:20 and saved to ~/.claude-accounts/account-1.
 * Until Nov 7 ~12:00 it was the active account, so every build ran on a copy of the *live* login (~/.claude) and every
 * renewal rotated the token there, never in the saved folder. Then another account was signed in over the live login:
 * account-1's newest token went with it, and its saved folder still held the Nov 6 token, spent hours earlier. On
 * Nov 8 every build routed to account-1 died in a second ("OAuth session expired and could not be refreshed").
 *
 * The rule now (on top of the shared login, Nov 14 2026): every build on a saved account runs in that account's one
 * config dir, <accounts>/.shared/<name>/, so Claude Code's own refresh lock keeps parallel builds on one rotating token;
 * every renewal is written back under the host-wide token lock (claude-token-save.mjs) to the account's saved login
 * <accounts>/<name>/.credentials.json and every other store of that login. This module keeps the books on top of that:
 *
 * Next to the saved login sits .home.json (login-home@1, hashes and times only, never a credential):
 *   { $axf, name, lineage: [sha256 prefixes, oldest first], current, expiresAt, lastRefreshAt, lastRefreshBy, updatedAt }
 * and `audit` lists every place a login is kept on this host and whether it is in step, so a duplicate that could spend a
 * refresh token shows up before it does.
 *
 *   node deploy/claude-home.mjs status [--json]          every login: current token hash, expiry, last refresh, by whom
 *   node deploy/claude-home.mjs audit [--json]           every place a login is kept on this host and whether it is in step
 *
 * Paths: AXF_CLAUDE_ACCOUNTS (default ~/.claude-accounts), AXF_CLAUDE_HOME (the live config dir, default ~/.claude),
 * AXF_CLAUDE_BUILDS (folders holding build copies,
 * comma list, default /root/axf-builds,/opt for the audit).
 */
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCHEMA = 'login-home@1';
export const META = '.home.json';
const LINEAGE_MAX = 64;
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export const tokenHash = (t) => (t ? createHash('sha256').update(String(t)).digest('hex').slice(0, 32) : '');
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const isFile = (f) => { try { return statSync(f).isFile(); } catch { return false; } };

export function homePaths(env = process.env) {
  const home = env.HOME || homedir();
  const liveDir = env.AXF_CLAUDE_HOME || env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  return {
    accounts: env.AXF_CLAUDE_ACCOUNTS || join(home, '.claude-accounts'),
    live: join(liveDir, '.credentials.json'),
    global: env.AXF_CLAUDE_GLOBAL || (env.AXF_CLAUDE_HOME || env.CLAUDE_CONFIG_DIR ? join(liveDir, '.claude.json') : join(home, '.claude.json')),
    builds: (env.AXF_CLAUDE_BUILDS || '/root/axf-builds,/opt').split(',').filter(Boolean),
  };
}

function writeAtomic(file, doc) {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(doc), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

/** One writer per login at a time (a few ms; stale after 10 s). */
function withLock(dir, fn) {
  const f = join(dir, '.home.lock');
  const until = Date.now() + 10_000;
  for (;;) {
    try { closeSync(openSync(f, 'wx', 0o600)); break; } catch {
      try { if (Date.now() - statSync(f).mtimeMs > 10_000) { rmSync(f, { force: true }); continue; } } catch { continue; }
      if (Date.now() > until) throw new Error(`login home ${dir} is locked`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try { return fn(); } finally { rmSync(f, { force: true }); }
}

const credsFile = (p, name) => join(p.accounts, name, '.credentials.json');
const oauthOf = (f) => readJson(f)?.claudeAiOauth ?? null;

/** Saved logins that have a home with an OAuth pair. */
export function homes(env = process.env) {
  const p = homePaths(env);
  let names = []; try { names = readdirSync(p.accounts).filter((n) => NAME_RE.test(n)).sort(); } catch { /* none */ }
  return names.filter((n) => tokenHash(oauthOf(credsFile(p, n))?.refreshToken));
}

/** The home record, made from the credentials the first time it is read. */
export function meta(name, env = process.env) {
  const p = homePaths(env);
  const m = readJson(join(p.accounts, name, META));
  const o = oauthOf(credsFile(p, name));
  const cur = tokenHash(o?.refreshToken);
  const base = m?.$axf === SCHEMA ? m : { $axf: SCHEMA, name, lineage: [], current: '', expiresAt: 0, lastRefreshAt: '', lastRefreshBy: '', updatedAt: '' };
  if (cur && !base.lineage.includes(cur)) base.lineage = [...base.lineage, cur].slice(-LINEAGE_MAX);
  base.current = cur;
  base.expiresAt = Number(o?.expiresAt) || 0;
  return base;
}

/** Which saved login a token belongs to ('' = none). */
export function ownerOf(hash, env = process.env) {
  if (!hash) return '';
  for (const n of homes(env)) if (meta(n, env).lineage.includes(hash)) return n;
  return '';
}

/**
 * A renewal of login `name` was saved (claude-token-save.mjs, after the write-back read back OK): record it in the
 * home's books. `fresh` = the new OAuth pair, `chain` = the hashes it was rotated from, `by` = who renewed it (a build
 * session, the host sweep). Never writes a
 * credential. Returns false when `name` has no saved login.
 */
export function note(name, fresh, { by = '', chain = [], now = Date.now() } = {}, env = process.env) {
  if (!NAME_RE.test(name || '')) return false;
  const dir = join(homePaths(env).accounts, name);
  const h = tokenHash(fresh?.refreshToken);
  if (!h || !existsSync(dir)) return false;
  return withLock(dir, () => {
    const m = meta(name, env);
    const at = new Date(now).toISOString();
    writeAtomic(join(dir, META), { ...m, lineage: [...new Set([...m.lineage, ...chain.filter(Boolean)])].filter((x) => x !== h).concat(h).slice(-LINEAGE_MAX), current: h,
      expiresAt: Number(fresh.expiresAt) || m.expiresAt || 0, lastRefreshAt: at, lastRefreshBy: String(by || '').slice(0, 80), updatedAt: at });
    return true;
  });
}

/** Every login: hashes and times only. */
export function status(env = process.env) {
  return homes(env).map((name) => {
    const m = meta(name, env);
    return { name, current: m.current.slice(0, 12), expiresAt: m.expiresAt ? new Date(m.expiresAt).toISOString() : '', lastRefreshAt: m.lastRefreshAt, lastRefreshBy: m.lastRefreshBy, lineage: m.lineage.length };
  });
}

/**
 * Every place a login is kept on this host: its home, its shared build login, the live login, every build copy
 * still made the old way (.axf-claude/<session>), and
 * whether each is in step with its home. A copy that is 'behind' would spend an old token; 'foreign' holds a login no
 * home knows (a sign-in that was never saved).
 */
export function audit(env = process.env) {
  const p = homePaths(env);
  const rows = [];
  const place = (kind, file, session = '') => {
    const o = oauthOf(file); const h = tokenHash(o?.refreshToken);
    if (!h) return;
    const owner = ownerOf(h, env);
    const home = owner ? meta(owner, env) : null;
    const state = !owner ? 'foreign' : home.current === h ? ((Number(o.expiresAt) || 0) >= home.expiresAt ? 'in step' : 'behind') : 'behind';
    rows.push({ kind, file, session, owner, token: h.slice(0, 12), expiresAt: o.expiresAt ? new Date(o.expiresAt).toISOString() : '', state });
  };
  for (const n of homes(env)) place('home', credsFile(p, n));
  // the shared login of each account (claude-login.mjs sharedHome): the copy every build on it runs with
  let shared = []; try { shared = readdirSync(join(p.accounts, '.shared')).filter((n) => NAME_RE.test(n)); } catch { /* none */ }
  for (const n of shared) place('shared', join(p.accounts, '.shared', n, '.credentials.json'), n);
  place('live', p.live);
  for (const base of p.builds) {
    let ds = []; try { ds = readdirSync(base); } catch { continue; }
    for (const d of ds) {
      const f = join(base, d, '.axf-claude');
      let ss = []; try { ss = readdirSync(f); } catch { continue; }
      for (const s of ss) if (readJson(join(f, s, 'build-login.json'))?.$axf === 'build-login@1') place('build copy', join(f, s, '.credentials.json'), s);
    }
  }
  return rows;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const json = rest.includes('--json');
  if (cmd === 'status') {
    const s = status();
    console.log(json ? JSON.stringify(s) : s.map((r) => `${r.name.padEnd(16)} token ${r.current} · expires ${r.expiresAt || '?'} · last refresh ${r.lastRefreshAt || 'not seen yet'}${r.lastRefreshBy ? ` (${r.lastRefreshBy})` : ''}`).join('\n') || 'no saved logins');
  } else if (cmd === 'audit') {
    const a = audit();
    console.log(json ? JSON.stringify(a) : a.map((r) => `${r.state.padEnd(8)} ${r.kind.padEnd(10)} ${(r.owner || '?').padEnd(14)} ${r.token} ${r.session || r.file}`).join('\n') || 'no logins found');
  } else {
    console.error('usage: claude-home.mjs status|audit [--json]');
    process.exit(2);
  }
}
