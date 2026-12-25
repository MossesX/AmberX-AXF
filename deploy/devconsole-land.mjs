#!/usr/bin/env node
/**
 * The landing tick of the Dev Console (amberx-edit-landing@1): turns a landing asked in the selection matrix into a
 * pull request, and writes back what became of it. Run as root from the live checkout of AmberX-AXF, by cron.
 *
 *   node deploy/devconsole-land.mjs --tick      one pass: follow the landings in CI, then start the oldest one asked
 *   node deploy/devconsole-land.mjs --check     say what is waiting; changes nothing
 *   node deploy/devconsole-land.mjs --install   write the 5-minute cron line (/etc/cron.d/devconsole-land)
 *
 * A landing is a row a Dev Console wrote (the live one or the sandbox): owner `apps/<app>`, table `landings`, in the
 * `amberx` or `amberx_sandbox` database of the data container's Postgres. It holds the files the checked tweaks come
 * to (asset@1 documents under `apps/devconsole/assets/<type>/<id>.json`): what each holds on main now, and after.
 *
 * What the tick does with the oldest row asked:
 *   1. checks it again, as if nobody had (`checkLanding`): only those paths, only assets of those types (an app's
 *      layout, menus and containers, and the skin picked in the skin preview), each
 *      written exactly as a landing writes it. Anything else is `failed` and nothing is touched
 *   2. in its own clone ($LAND_HOME/repo, never the live checkout), makes branch `land/<app>-<id>` from a fresh main,
 *      and stops if main no longer holds what the console thought (`was`): somebody else landed in between
 *   3. writes the files, commits, pushes the branch and opens a pull request; the row becomes `ci` with its number
 * It never merges. CI runs on the pull request like on any other (every landed asset is validated there:
 * `framework/core/amberx-edit-land.test.ts`), and it merges only when CI passed. A later pass sees the pull request
 * merged (`merged`, with the commit) or closed (`failed`).
 *
 * Send it live (the sandbox's one switch): a landing that carries `send.live` was sent by Brett with the switch, and
 * that flip was his approval of exactly those tweaks. Nothing ran CI while they stayed in the sandbox; CI is started
 * here, when the branch is pushed. The row gets `head` (the commit this tick pushed) and `ciAskedAt`: the sandbox
 * gate (`deploy/sandbox-gate.mjs`) lets that exact commit through without asking him again, and merges it when CI is
 * green. If the code has to change to merge, the new commit is not `head`: it is shown in the sandbox and asked.
 *
 * Take it back: a landing with `undo` puts the files of an earlier one back (the same checks, the same way in). A
 * landing in CI that carries `back` is taken back before it is live: its pull request is closed and the row becomes
 * `cancelled`. If it merged first, the row says `merged` and the console asks for the undo instead.
 *
 * GitHub is reached with the token broker (`framework/cli/github-token.mjs`): no token is kept, printed or put on a
 * command line here. The test copy the sandbox runs off still never pushes: this clone is the tick's own.
 *
 * Environment (names only): AXF_DIR (the live checkout; this script's), LAND_HOME (/srv/devconsole-land), LAND_DBS
 *   ("amberx amberx_sandbox"), LAND_REPO (MossesX/AmberX-AXF), LAND_CRON_DIR (/etc/cron.d), LAND_LOG
 *   (/var/log/devconsole-land.log), AXF_DATA_DB (axf-data-db), AXF_DATA_PG_ADMIN (axf)
 *
 * Roll back: rm -f /etc/cron.d/devconsole-land   (rows stay as they are; rm -rf $LAND_HOME removes the clone)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const LAND_FRAME = 'amberx-edit-landing@1';
export const LAND_TABLE = 'landings';
/** The one folder a landing may write, and the asset types (its sub-folders). Same as `LANDED_DIR` / `LAND_TYPES`. */
export const LAND_DIR = 'apps/devconsole/assets';
export const LAND_TYPES = Object.freeze(['layout', 'app-menu', 'nav-menu', 'container', 'skin']);
export const LAND_MAX_FILES = 50;
export const LAND_MAX_FILE_BYTES = 64 * 1024;
/** A landing left `running` this long was cut off half way (a reboot): it is failed, and can be picked again. */
export const LAND_STUCK_MS = 30 * 60 * 1000;

const ID_RE = /^[0-9]{14}-[0-9]{4}$/;
const APP_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DB_RE = /^[a-z][a-z0-9_]{0,62}$/;
const plain = (s, max = 200) => String(s ?? '').replace(/[^A-Za-z0-9 .,:;#()'/_-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export const landBranch = (app, id) => `land/${app}-${id}`;

/**
 * A landing row checked as if nobody had checked it: what it may write and nothing more. Answers the files to write
 * (`{ path, was, now }`) or why it is refused. Pure.
 */
export function checkLanding(row, dir = LAND_DIR) {
  const no = (why) => ({ ok: false, why });
  if (!row || typeof row !== 'object' || row.$axf !== LAND_FRAME) return no('not a landing');
  if (typeof row.id !== 'string' || !ID_RE.test(row.id)) return no('not a landing id');
  if (typeof row.app !== 'string' || !APP_RE.test(row.app) || row.app.length > 64) return no('not an app id');
  if (!Array.isArray(row.files) || !row.files.length || row.files.length > LAND_MAX_FILES) return no(`a landing has 1 to ${LAND_MAX_FILES} files`);
  const seen = new Set();
  const files = [];
  for (const f of row.files) {
    if (!f || typeof f !== 'object' || typeof f.path !== 'string') return no('a file without a path');
    const m = new RegExp(`^${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(${LAND_TYPES.join('|')})/([a-z0-9]+(?:-[a-z0-9]+)*)\\.json$`).exec(f.path);
    if (!m) return no(`"${plain(f.path, 120)}" is not a file a landing may write`);
    const [, type, id] = m;
    if (!id.startsWith(`default-${row.app}-`)) return no(`${plain(f.path, 120)} is not an asset of ${row.app}`);
    if (seen.has(f.path)) return no(`${f.path} is named twice`);
    seen.add(f.path);
    for (const side of ['was', 'now']) {
      const text = f[side];
      if (text === null) continue;
      if (typeof text !== 'string' || Buffer.byteLength(text) > LAND_MAX_FILE_BYTES) return no(`${f.path}: not text of ${LAND_MAX_FILE_BYTES} bytes at most`);
      if (side === 'was') continue;
      let a = null;
      try { a = JSON.parse(text); } catch { return no(`${f.path}: not JSON`); }
      if (!a || typeof a !== 'object' || Array.isArray(a) || a.$axf !== 'asset@1' || a.type !== type || a.id !== id || !a.data || typeof a.data !== 'object') return no(`${f.path}: not a ${type} asset named as its file`);
      if (`${JSON.stringify(a, null, 2)}\n` !== text) return no(`${f.path}: not written as a landing writes it`);
    }
    if (f.was === null && f.now === null) return no(`${f.path}: nothing to do`);
    if (f.was === f.now) return no(`${f.path}: no change`);
    files.push({ path: f.path, was: f.was, now: f.now });
  }
  return { ok: true, files };
}

/** The commit message and the pull request's words: what is landed, from where. Only plain characters of the row. */
export function landWords(row) {
  const app = plain(row.appLabel || row.app, 64);
  const changes = (Array.isArray(row.changes) ? row.changes : []).slice(0, 200).map((c) => plain(c?.summary, 160)).filter(Boolean);
  const n = changes.length;
  const undo = typeof row.undo === 'string' && ID_RE.test(row.undo);
  const title = `${app}: ${undo ? 'take back' : 'land'} ${n} edit-mode ${n === 1 ? 'tweak' : 'tweaks'}`;
  const list = changes.map((c) => `- ${c}`).join('\n');
  const from = plain(row.from, 100);
  const how = undo ? `Taken back with the switch${from ? ` on ${from}` : ''}: the files go back to what they held before landing ${row.undo}` : `Picked in the selection matrix${from ? ` on ${from}` : ''}`;
  const sent = row.send?.live === true
    ? `\n\nBrett ${undo ? 'took these back' : 'sent these live'} with the sandbox's switch: that flip was his approval of exactly this commit, so the sandbox gate does not ask him again. CI was started when he flipped it; nothing merges until it is green. If the code has to change to merge, the new commit goes back to the sandbox and is asked.`
    : '';
  return {
    title,
    message: `${title}\n\n${how} (amberx-edit-landing@1, landing ${row.id}).\n${undo ? 'These tweaks are taken back' : 'Only these tweaks are in it'}:\n\n${list}\n`,
    body: `Edit-mode tweaks of **${app}**. ${how.replace(row.id, `\`${row.id}\``)} (amberx-edit-landing@1, landing \`${row.id}\`). ${undo ? 'These are taken back' : 'Only these are in it'}:\n\n${list}\n\nThe files are asset@1 documents under \`${LAND_DIR}\`: how the app ships once this is merged. CI validates each one (\`framework/core/amberx-edit-land.test.ts\`); it merges when CI passed, never before.${sent}\n`,
  };
}

/**
 * One pass. `io` is everything outside this process: `rows()` the open landings of every database, `mark(db, owner,
 * id, patch)`, `git(args)`, `repo` (the clone's folder), `github` (`pull(n)`, `open({ head, title, body })`,
 * `dispatch(ref)`), `log`, `now()`. Answers what it did, for the log and the test.
 */
export async function landTick(io) {
  const did = [];
  const rows = await io.rows();
  const stamp = () => new Date(io.now()).toISOString();

  // 1. the ones in CI: merged, closed, or still waiting. And the ones cut off half way.
  for (const r of rows.filter((x) => x.data.state === 'ci' || x.data.state === 'running')) {
    const d = r.data;
    try {
      if (d.state === 'running') {
        if (io.now() - Date.parse(d.at || d.askedAt || '') > LAND_STUCK_MS) { await io.mark(r.db, r.owner, r.id, { state: 'failed', note: 'the landing was cut off half way; pick the changes again', doneAt: stamp() }); did.push(`${r.id}: failed (stuck)`); }
        continue;
      }
      if (!Number.isInteger(d.pr) && d.back) { await io.mark(r.db, r.owner, r.id, { state: 'cancelled', note: 'taken back before it was live', doneAt: stamp() }); did.push(`${r.id}: taken back`); continue; }
      if (!Number.isInteger(d.pr)) { await io.mark(r.db, r.owner, r.id, { state: 'failed', note: 'no pull request was recorded', doneAt: stamp() }); did.push(`${r.id}: failed (no pull request)`); continue; }
      const pr = await io.github.pull(d.pr);
      if (pr.merged) { await io.mark(r.db, r.owner, r.id, { state: 'merged', sha: /^[0-9a-f]{40}$/.test(pr.sha ?? '') ? pr.sha : '', doneAt: stamp() }); did.push(`${r.id}: merged (#${d.pr})`); }
      else if (d.back) {
        // taken back before it was live: the pull request is closed, so that commit never merges
        if (pr.state !== 'closed') await io.github.close(d.pr, `Taken back in the Dev Console before it was live (landing \`${r.id}\`). Nothing of it merges.`);
        await io.mark(r.db, r.owner, r.id, { state: 'cancelled', note: 'taken back before it was live', doneAt: stamp() }); did.push(`${r.id}: taken back (#${d.pr} closed)`);
      }
      else if (pr.state === 'closed') { await io.mark(r.db, r.owner, r.id, { state: 'failed', note: `pull request #${d.pr} was closed without merging`, doneAt: stamp() }); did.push(`${r.id}: failed (#${d.pr} closed)`); }
    } catch (e) { io.log(`${r.id}: could not be followed: ${plain(e?.message)}`); }
  }

  // 2. the oldest one asked
  const next = rows.filter((x) => x.data.state === 'asked').sort((a, b) => String(a.data.askedAt).localeCompare(String(b.data.askedAt)) || a.id.localeCompare(b.id))[0];
  if (!next) return did;
  const fail = async (note) => { await io.mark(next.db, next.owner, next.id, { state: 'failed', note: plain(note), doneAt: stamp() }); did.push(`${next.id}: failed (${plain(note)})`); return did; };
  const checked = checkLanding(next.data);
  if (!checked.ok || next.data.id !== next.id || next.owner !== `apps/${next.data.app}`) return fail(checked.ok ? 'the row is not the landing it says it is' : checked.why);
  await io.mark(next.db, next.owner, next.id, { state: 'running', at: stamp() });
  const branch = landBranch(next.data.app, next.id);
  const words = landWords(next.data);
  let head = '';
  try {
    io.git(['fetch', '--quiet', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
    io.git(['checkout', '--quiet', '--force', '-B', branch, 'refs/remotes/origin/main']);
    io.git(['clean', '-qfdx']);
    // main must still hold what the console thought it did: otherwise somebody else landed in between
    for (const f of checked.files) {
      const at = join(io.repo, f.path);
      const have = existsSync(at) ? readFileSync(at, 'utf8') : null;
      if (have !== f.was) return fail(`main moved on: ${f.path} is not what this console ships. Update the console, then pick the changes again`);
    }
    for (const f of checked.files) {
      const at = join(io.repo, f.path);
      if (f.now === null) rmSync(at, { force: true });
      else { mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, f.now); }
    }
    io.git(['add', '-A', '--', ...checked.files.map((f) => f.path)]);
    io.git(['-c', 'user.name=AmberX Dev Console', '-c', 'user.email=amberx-devconsole@users.noreply.github.com', 'commit', '--quiet', '-m', words.message]);
    io.git(['push', '--quiet', '--force', 'origin', `refs/heads/${branch}:refs/heads/${branch}`]);
    // the commit that was pushed: the only one the sandbox gate lets through on his flip of the switch
    head = String(io.git(['rev-parse', 'HEAD']) ?? '').trim();
  } catch (e) { return fail(`the branch could not be made or pushed: ${plain(e?.message, 120)}`); }
  let pr;
  try { pr = await io.github.open({ head: branch, title: words.title, body: words.body }); } catch (e) { return fail(`the pull request could not be opened: ${plain(e?.message, 120)}`); }
  // CI runs now, not before: a push with the app's token may start no pull_request run, so it is asked for once on
  // the branch (the gate starts it itself if this did not work)
  let ciAskedAt = '';
  try { await io.github.dispatch(branch); ciAskedAt = stamp(); } catch (e) { io.log(`${next.id}: CI was not asked for by hand: ${plain(e?.message)}`); }
  await io.mark(next.db, next.owner, next.id, { state: 'ci', branch, pr: pr.number, url: pr.url, at: stamp(), ...(/^[0-9a-f]{40}$/.test(head) ? { head } : {}), ...(ciAskedAt ? { ciAskedAt } : {}) });
  did.push(`${next.id}: in CI (#${pr.number}, ${checked.files.length} file(s))`);
  return did;
}

/* ================================================================== the VPS (only below this line is anything real touched) */

function realIo(env) {
  const live = env.AXF_DIR || resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const home = env.LAND_HOME || '/srv/devconsole-land';
  const repo = join(home, 'repo');
  const slug = env.LAND_REPO || 'MossesX/AmberX-AXF';
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(slug)) throw new Error('LAND_REPO is not owner/name');
  const dbs = (env.LAND_DBS || 'amberx amberx_sandbox').split(/\s+/).filter((d) => DB_RE.test(d));
  const container = env.AXF_DATA_DB || 'axf-data-db';
  const admin = env.AXF_DATA_PG_ADMIN || 'axf';
  const broker = join(live, 'framework/cli/github-token.mjs');
  const log = (line) => console.log(`[devconsole-land] ${new Date().toISOString()} ${line}`);
  const psql = (db, sql) => execFileSync('docker', ['exec', '-i', container, 'psql', '-q', '-X', '-At', '-F', '\t', '--set', 'ON_ERROR_STOP=1', '-U', admin, '-d', db], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  // the token is asked for when it is needed and lives in this process only
  const token = () => execFileSync(process.execPath, [broker, 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const api = async (method, path, body) => {
    const res = await fetch(`https://api.github.com/repos/${slug}${path}`, {
      method, headers: { authorization: `Bearer ${token()}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'amberx-devconsole-land', ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} to ${method} ${path.split('?')[0]}`);
    return res.status === 204 ? {} : res.json();
  };
  return {
    repo, log, now: () => Date.now(),
    async rows() {
      const out = [];
      for (const db of dbs) {
        let text = '';
        // a database that is not there yet (the sandbox's before its first install) has no rows
        try { text = psql(db, `SELECT owner, id, data::text FROM amberx_rows WHERE tbl = '${LAND_TABLE}' AND owner LIKE 'apps/%' AND data->>'state' IN ('asked', 'running', 'ci') ORDER BY id;\n`); } catch { continue; }
        for (const line of text.split('\n')) {
          const [owner, id, ...rest] = line.split('\t');
          if (!owner || !ID_RE.test(id ?? '') || !/^apps\/[a-z0-9-]+$/.test(owner)) continue;
          try { out.push({ db, owner, id, data: JSON.parse(rest.join('\t')) }); } catch { /* not JSON: not a landing */ }
        }
      }
      return out;
    },
    async mark(db, owner, id, patch) {
      if (!DB_RE.test(db) || !/^apps\/[a-z0-9-]+$/.test(owner) || !ID_RE.test(id)) throw new Error('not a landing row');
      const json = JSON.stringify(patch);
      if (json.includes('$land$')) throw new Error('not a patch');
      psql(db, `UPDATE amberx_rows SET data = data || $land$${json}$land$::jsonb, updated_at = now() WHERE owner = '${owner}' AND tbl = '${LAND_TABLE}' AND id = '${id}';\n`);
    },
    git(args) {
      if (!existsSync(join(repo, '.git'))) {
        mkdirSync(home, { recursive: true, mode: 0o700 });
        execFileSync('git', ['clone', '--quiet', '--no-checkout', '--filter=blob:none', `https://github.com/${slug}.git`, repo], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: `!${process.execPath} ${broker} credential` } });
      }
      return execFileSync('git', ['-C', repo, '-c', `credential.helper=!${process.execPath} ${broker} credential`, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    },
    github: {
      async pull(n) { const p = await api('GET', `/pulls/${n}`); return { state: p.state, merged: p.merged === true, sha: p.merge_commit_sha }; },
      async open({ head, title, body }) {
        // a pull request already open for the branch (a pass that was cut off after the push) is the one
        const have = await api('GET', `/pulls?state=open&head=${encodeURIComponent(`${slug.split('/')[0]}:${head}`)}`);
        const p = Array.isArray(have) && have[0] ? have[0] : await api('POST', '/pulls', { title, head, base: 'main', body });
        return { number: p.number, url: p.html_url };
      },
      async dispatch(ref) { await api('POST', '/actions/workflows/android.yml/dispatches', { ref }); },
      // a landing taken back before it was live: say why on the pull request, then close it
      async close(n, why) {
        if (!Number.isInteger(n)) throw new Error('not a pull request');
        try { await api('POST', `/issues/${n}/comments`, { body: why }); } catch { /* the close is what counts */ }
        await api('PATCH', `/pulls/${n}`, { state: 'closed' });
      },
    },
  };
}

async function main() {
  const mode = process.argv[2] ?? '';
  const env = process.env;
  if (mode === '--install') {
    const live = env.AXF_DIR || resolve(dirname(fileURLToPath(import.meta.url)), '..');
    const dir = env.LAND_CRON_DIR || '/etc/cron.d';
    const logFile = env.LAND_LOG || '/var/log/devconsole-land.log';
    const line = `*/5 * * * * root flock -n /run/devconsole-land.lock ${process.execPath} ${join(live, 'deploy/devconsole-land.mjs')} --tick >> ${logFile} 2>&1\n`;
    writeFileSync(join(dir, 'devconsole-land'), line, { mode: 0o644 });
    console.log(`[devconsole-land] the landing tick runs every 5 minutes (${join(dir, 'devconsole-land')}); its log is ${logFile}`);
    return;
  }
  if (mode !== '--tick' && mode !== '--check') { console.error('usage: devconsole-land.mjs --tick | --check | --install'); process.exit(2); }
  const io = realIo(env);
  if (mode === '--check') {
    const rows = await io.rows();
    if (!rows.length) io.log('no landing is waiting');
    for (const r of rows) { const c = checkLanding(r.data); io.log(`${r.id} (${r.db}, ${r.owner}): ${r.data.state}${r.data.pr ? `, pull request #${r.data.pr}` : ''}${c.ok ? `, ${c.files.length} file(s)` : `, would be refused: ${c.why}`}`); }
    return;
  }
  for (const line of await landTick(io)) io.log(line);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(`[devconsole-land] ${e?.message ?? e}`); process.exit(1); });
}
