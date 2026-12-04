#!/usr/bin/env node
/**
 * expected-state — the one file on the VPS that says what may run right now, and the one command that reads and
 * changes it (expected-state@1, framework/spec/EXPECTED-STATE.md; the contract is expected-state-core.mjs).
 *
 * Brett never updates it: Claude and every session, launcher and dispatcher do, BEFORE they start, stop or change
 * anything that runs on the VPS. The watchdog compares what really runs against this file.
 *
 *   node deploy/expected-state/expected-state.mjs                         what may run now (get)
 *   … get [--full]                                                        --full: every entry with who, when, why, until
 *   … history [--limit n] [--since iso]                                   every change, newest first, word for word
 *   … check session|build <name>                                          exit 0 = allowed, 3 = not allowed
 *   … allow session|build <name-or-glob> [session|build <…> …] --why "…" [--until 30m|2h|7d|iso] [--label "…"]
 *   … disallow session|build <name-or-glob> [session|build <…> …] --why "…"
 *   … launch <build> --why "…" [--until …]        allow the build and its sessions (axf-<build>--*) in one change
 *   … finish <build> --why "…"                    take both off again
 *   … store [--expected n | --sync] [--tolerance n] [--key k --where w --mode m] --why "…"
 *                                                 the active builds store and how many builds it should hold
 *                                                 (--sync counts the live store)
 *   … seed --why "…"                              write the first document from seed.json (no-op when one exists)
 *   … reset --why "…" --confirm                   back to the seed: only the Pipeline Autofixer runs
 *   … path                                        where the file and its history live
 *   … watch [--limit n]                           the store watch's events, newest first (store-watch.mjs): rows nobody
 *                                                 asked for, quarantined, with the writer that added each
 *   … watch run [--dry-run]                       one store watch pass (axf-expected-state-store-watch.timer, every minute)
 *   … watchdog run|status|log|settings|restore    the watchdog (watchdog.mjs)
 *   … api <op>                                    the console routes: one JSON request on stdin, one JSON answer
 *
 *   --by <who> (default: AXF_SESSION, the tmux session, or user@host) · --source cli|api|mcp|voice|dispatcher|watchdog
 *   --json prints JSON. Exit 0 ok · 1 failed · 2 usage · 3 not allowed / refused.
 *
 * Files (AXF_EXPECTED_STATE_DIR; on the VPS /projects/amberx-axf/_data/expected-state, else ~/.axf/expected-state):
 *   state.json      the document (written whole, tmp + rename, under state.lock)
 *   history.jsonl   one expected-state-change@1 line per change, append-only: rev, when, who, why, the request word for
 *                   word, what it added and took off
 * Until a document exists, reads answer with the seed (seeded: false) so a fresh host is never "everything allowed".
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir, hostname, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as C from './expected-state-core.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(process.env.AXF_ROOT || join(HERE, '..', '..'));
export const SEED_FILE = join(HERE, 'seed.json');
export const STORE_DIR = Object.freeze({ env: 'AXF_EXPECTED_STATE_DIR', vps: '/projects/amberx-axf/_data/expected-state', fallback: '~/.axf/expected-state' });
export const FILES = Object.freeze({ state: 'state.json', history: 'history.jsonl', lock: 'state.lock' });
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 15_000;

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

export function storeDir(env = process.env) {
  if (env[STORE_DIR.env]) return resolve(env[STORE_DIR.env]);
  const projects = env.AXHUB_PROJECTS_DIR || '/projects';
  return existsSync(join(projects, 'amberx-axf', '_data')) ? join(projects, 'amberx-axf', '_data', 'expected-state') : join(homedir(), '.axf', 'expected-state');
}
export const files = (dir = storeDir()) => ({ dir, state: join(dir, FILES.state), history: join(dir, FILES.history), lock: join(dir, FILES.lock) });
export const seedDoc = () => C.normState(readJson(SEED_FILE) ?? {});

/** The document now → { state, seeded, path }. seeded false = no file yet: the answer is the seed. */
export function load({ dir = storeDir() } = {}) {
  const f = files(dir);
  const doc = readJson(f.state);
  return doc ? { state: C.normState(doc), seeded: true, path: f.state } : { state: seedDoc(), seeded: false, path: f.state };
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function withLock(dir, fn) {
  const f = files(dir);
  mkdirSync(dir, { recursive: true });
  try { chmodSync(dir, 0o2775); } catch { /* not ours to change */ }
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try { mkdirSync(f.lock); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - statSync(f.lock).mtimeMs > LOCK_STALE_MS) { rmdirSync(f.lock); continue; } } catch { continue; }
      if (Date.now() > until) throw new C.ExpectedStateError('locked', `the expected state is locked by another writer (${f.lock})`);
      sleep(40);
    }
  }
  try { return fn(f); } finally { try { rmdirSync(f.lock); } catch { /* already gone */ } }
}
function writeWhole(file, text) {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text, { mode: 0o664 });
  try { chmodSync(tmp, 0o664); } catch { /* keep the default */ }
  renameSync(tmp, file);
}

/** One change, under the lock: read, apply, write the document, append the history line → { state, entry, path }. */
export function commit(change, { dir = storeDir(), at = new Date().toISOString() } = {}) {
  return withLock(dir, (f) => {
    const doc = readJson(f.state);
    const full = change.op === 'seed' || change.op === 'reset' ? { ...change, seed: seedDoc() } : change;
    const lines = [];
    let base = doc ? C.normState(doc) : {};
    if (!doc && change.op !== 'seed') { // the first change on a host seeds the file first, as its own history line
      const first = C.apply({}, { op: 'seed', seed: seedDoc(), why: 'First document on this host, from deploy/expected-state/seed.json: only the Pipeline Autofixer runs.', by: 'seed', source: 'seed', said: 'seed' }, { at });
      base = first.state; lines.push(first.entry);
    }
    const out = C.apply(base, full, { at });
    lines.push(out.entry);
    writeWhole(f.state, `${JSON.stringify(out.state, null, 1)}\n`);
    appendFileSync(f.history, lines.map((l) => `${JSON.stringify(l)}\n`).join(''), { mode: 0o664 }); // axf-data: not data (the expected-state file's append-only change log, expected-state@1)
    try { chmodSync(f.history, 0o664); } catch { /* keep */ }
    return { state: out.state, entry: out.entry, path: f.state };
  });
}

/** Changes, newest first. */
export function history({ dir = storeDir(), limit = 100, since = '' } = {}) {
  let text = ''; try { text = readFileSync(files(dir).history, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) { if (!line.trim()) continue; try { const e = JSON.parse(line); if (!since || e.at >= since) out.push(e); } catch { /* a torn line is skipped */ } }
  return out.reverse().slice(0, Math.max(1, Math.min(Number(limit) || 100, 5000)));
}

/** How many builds the live store holds (AXF_EXPECTED_STATE_COUNT overrides: tests, a host without the store). */
export async function liveBuildCount() {
  if (process.env.AXF_EXPECTED_STATE_COUNT) return Number(process.env.AXF_EXPECTED_STATE_COUNT);
  const m = await import(pathToFileURL(join(ROOT, 'framework/cli/builds-store.mjs')).href);
  const n = Number(m.pipelineSummary()?.total);
  if (!Number.isFinite(n)) throw new C.ExpectedStateError('unavailable', 'the builds store did not answer with a count');
  return n;
}

/** Who is talking: --by, else the session's own name, else user@host. */
export function sender(env = process.env) {
  if (env.AXF_SESSION) return env.AXF_SESSION;
  if (env.TMUX) { try { const s = execFileSync('tmux', ['display-message', '-p', '#S'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); if (s) return s; } catch { /* no tmux */ } }
  let user = ''; try { user = userInfo().username; } catch { /* no passwd entry */ }
  return `${user || 'unknown'}@${hostname()}`;
}

const launchItems = (build, until) => [{ kind: 'build', match: build, until }, { kind: 'session', match: `axf-${build}--*`, until }];

/** One request (the CLI's and the console routes' shared path) → the answer object. Throws ExpectedStateError. */
export async function run(op, input = {}, { dir = storeDir(), at = new Date().toISOString() } = {}) {
  const meta = { why: input.why, by: input.by || sender(), source: input.source || 'cli', session: input.session ?? process.env.AXF_SESSION ?? '', build: input.buildId ?? process.env.AXF_BUILD_ID ?? '', host: hostname(), said: input.said || JSON.stringify({ op, ...input, said: undefined }) };
  const answer = (r) => ({ state: r.state, summary: C.summary(r.state, at), entry: r.entry, said: r.entry ? C.describe(r.entry) : '', path: r.path });
  switch (op) {
    case 'get': { const l = load({ dir }); return { state: l.state, summary: C.summary(l.state, at), seeded: l.seeded, path: l.path }; }
    case 'history': return { history: history({ dir, limit: input.limit, since: input.since }), path: files(dir).history };
    case 'check': {
      // build-id@1 (Nov 30 2026): no allowed list. A session may run when it belongs to a build that has an ID and is not
      // complete; a build may run when it is such a build. The Pipeline Autofixer always may. Read from the builds store
      if (!C.KINDS[input.kind] || !String(input.name ?? '').trim()) throw new C.ExpectedStateError('invalid', 'check session|build <name>');
      const l = load({ dir });
      const W = await import('./watchdog-core.mjs');
      const name = String(input.name).trim();
      if (W.isAutofixer(input.kind, name)) return { allowed: true, kind: input.kind, name, entry: null, build: '', reason: 'the Pipeline Autofixer is never touched', seeded: l.seeded, rev: l.state.rev };
      let builds;
      try { builds = (await (await import('./watchdog.mjs')).observe()).builds; if (!Array.isArray(builds)) builds = []; } catch (e) { throw new C.ExpectedStateError('unavailable', `the builds store cannot be read: ${String(e?.message ?? e).slice(0, 200)}`); }
      if (input.kind === 'build') { const b = builds.find((x) => x.id === name || (x.alias && x.alias === name)); const ok = W.isOpen(b); return { allowed: ok, kind: 'build', name, entry: null, build: b?.id ?? '', reason: b ? (ok ? `an open build (${b.status})` : `it is ${b.deleted ? 'deleted' : b.status}`) : 'no build has this ID', seeded: l.seeded, rev: l.state.rev }; }
      const own = W.ownerOf(name, builds);
      return { allowed: own.open || W.isAutofixer('build', own.build), kind: 'session', name, entry: null, build: own.build, reason: own.why, seeded: l.seeded, rev: l.state.rev };
    }
    case 'watch': return (await import('./store-watch.mjs')).events({ limit: input.limit });
    case 'path': return { ...files(dir), exists: existsSync(files(dir).state), seed: SEED_FILE };
    case 'allow': case 'disallow': return answer(commit({ ...meta, op, items: input.items, kind: input.kind, match: input.match, label: input.label, until: input.until }, { dir, at }));
    case 'launch': case 'finish': {
      const build = String(input.build || '').trim();
      if (!build || build.includes('*')) throw new C.ExpectedStateError('invalid', `${op} takes one build id`);
      return answer(commit({ ...meta, op: op === 'launch' ? 'allow' : 'disallow', items: launchItems(build, input.until), label: input.label }, { dir, at }));
    }
    case 'store': {
      const expectedBuilds = input.sync ? await liveBuildCount() : input.expectedBuilds;
      return answer(commit({ ...meta, op, expectedBuilds, tolerance: input.tolerance, key: input.key, where: input.where, mode: input.mode }, { dir, at }));
    }
    case 'replace': return answer(commit({ ...meta, op, sessions: input.sessions, builds: input.builds, store: input.store }, { dir, at }));
    case 'seed': {
      if (load({ dir }).seeded) { const l = load({ dir }); return { state: l.state, summary: C.summary(l.state, at), entry: null, said: 'already seeded', path: l.path, unchanged: true }; }
      return answer(commit({ ...meta, op, why: input.why || 'First document on this host.' }, { dir, at }));
    }
    case 'reset': {
      if (input.confirm !== true) throw new C.ExpectedStateError('confirm', 'reset drops every entry that is not in the seed: pass --confirm (confirm: true)');
      return answer(commit({ ...meta, op }, { dir, at }));
    }
    default: throw new C.ExpectedStateError('usage', `unknown command "${op}"`);
  }
}

const EXIT = { usage: 2, invalid: 2, confirm: 3, protected: 3, not_found: 3, retired: 3, unavailable: 4, unchanged: 0 };

export async function main(argv) {
  if (argv[0] === 'watchdog') return (await import('./watchdog.mjs')).main(argv.slice(1)); // `expected-state watchdog …` = watchdog.mjs
  const json = argv.includes('--json');
  if (argv[0] === 'watch') { // `expected-state watch …` = the store watch (store-watch.mjs)
    try { return await (await import('./store-watch.mjs')).main(argv.slice(1)); } catch (e) {
      if (!(e instanceof C.ExpectedStateError)) throw e;
      if (json) process.stdout.write(`${JSON.stringify({ ok: false, code: e.code, message: e.message })}\n`);
      process.stderr.write(`expected-state: ${e.message}\n`);
      return EXIT[e.code] ?? 1;
    }
  }
  const args = argv.filter((a) => a !== '--json');
  const flag = (name) => { const i = args.indexOf(name); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
  const bool = (name) => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
  const out = (o, text) => process.stdout.write(json ? `${JSON.stringify({ ok: true, ...o })}\n` : `${text}\n`);
  const said = `expected-state ${argv.filter((a) => a !== '--json').map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a)).join(' ')}`;
  const common = () => ({ why: flag('--why'), by: flag('--by'), source: flag('--source'), until: flag('--until'), label: flag('--label'), said });
  const cmd = args.shift() || 'get';
  try {
    if (cmd === 'api') { // the console routes: the request on stdin, always JSON out
      const op = args.shift() || 'get';
      let body = {}; try { body = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { throw new C.ExpectedStateError('invalid', 'the request is not JSON'); }
      const r = await run(op, { source: 'api', ...body, said: body.said || `${op} ${JSON.stringify({ ...body, said: undefined })}` });
      process.stdout.write(`${JSON.stringify({ ok: true, ...r })}\n`);
      return 0;
    }
    const pairs = () => { const items = []; while (args.length >= 2 && C.KINDS[args[0]]) items.push({ kind: args.shift(), match: args.shift() }); return items; };
    const text = (r) => `${r.said}\n${show(r.summary)}`;
    if (cmd === 'get') { const full = bool('--full'); const r = await run('get'); out(r, `${show(r.summary)}${r.seeded ? '' : '\n(no file yet: this is the seed)'}${full ? `\n${JSON.stringify(r.state, null, 1)}` : ''}\n${r.path}`); return 0; }
    if (cmd === 'history') { const r = await run('history', { limit: flag('--limit'), since: flag('--since') }); out(r, r.history.map((e) => `${C.describe(e)}\n    said: ${e.said}`).join('\n') || 'no changes yet'); return 0; }
    if (cmd === 'path') { const r = await run('path'); out(r, `${r.state}\n${r.history}`); return 0; }
    if (cmd === 'check') {
      const [kind, name] = args;
      if (!C.KINDS[kind] || !name) throw new C.ExpectedStateError('usage', 'check session|build <name>');
      const r = await run('check', { kind, name });
      process.stdout.write(json ? `${JSON.stringify({ ok: true, ...r })}\n` : `${kind} ${name}: ${r.allowed ? `may run (${r.reason})` : `may NOT run (${r.reason})`}\n`);
      return r.allowed ? 0 : 3;
    }
    if (cmd === 'allow' || cmd === 'disallow') {
      const c = common(); const items = pairs();
      if (!items.length || args.length) throw new C.ExpectedStateError('usage', `${cmd} session|build <name-or-glob> [session|build <…>] --why "…"`);
      const r = await run(cmd, { ...c, items }); out(r, text(r)); return 0;
    }
    if (cmd === 'launch' || cmd === 'finish') {
      const c = common(); const build = args.shift();
      if (!build) throw new C.ExpectedStateError('usage', `${cmd} <build> --why "…"`);
      const r = await run(cmd, { ...c, build }); out(r, text(r)); return 0;
    }
    if (cmd === 'store') {
      const c = common();
      const r = await run('store', { ...c, sync: bool('--sync'), expectedBuilds: flag('--expected'), tolerance: flag('--tolerance'), key: flag('--key'), where: flag('--where'), mode: flag('--mode') });
      out(r, text(r)); return 0;
    }
    if (cmd === 'seed') { const r = await run('seed', common()); out(r, text(r)); return 0; }
    if (cmd === 'reset') { const c = common(); const r = await run('reset', { ...c, confirm: bool('--confirm') }); out(r, text(r)); return 0; }
    throw new C.ExpectedStateError('usage', `unknown command "${cmd}" (get, history, check, allow, disallow, launch, finish, store, watch, seed, reset, path)`);
  } catch (e) {
    if (!(e instanceof C.ExpectedStateError)) throw e;
    if (e.code === 'unchanged') { out({ unchanged: true, message: e.message }, e.message); return 0; }
    process.stdout.write(json || cmd === 'api' ? `${JSON.stringify({ ok: false, code: e.code, message: e.message })}\n` : '');
    process.stderr.write(`expected-state: ${e.message}\n`);
    return EXIT[e.code] ?? 1;
  }
}

function show(s) {
  return [`May run now (rev ${s.rev}${s.updatedAt ? `, ${s.updatedAt} by ${s.updatedBy}` : ''}):`,
    '  builds and sessions: read from the builds store. A build with an ID that is not complete may run, and so may its sessions; nothing is kept on a list.',
    '  never touched: the Pipeline Autofixer and its own canary and fix runs',
    `  store:    ${s.store.where}:${s.store.key} (${s.store.mode}), ${s.store.expectedBuilds} builds ±${s.store.tolerance}`].join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e?.stack ?? e); process.exitCode = 1; });
}
