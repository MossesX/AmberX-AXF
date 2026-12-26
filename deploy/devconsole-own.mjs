#!/usr/bin/env node
/**
 * Everything on the new console becomes the owner's own account (amberx-db@1 version 5, `amberx_admin.own()`), on the
 * VPS: the backup, the rehearsal on a copy, the hand-over itself, the comparison and the way back. Run as root from
 * a checkout of AmberX-AXF.
 *
 *   node deploy/devconsole-own.mjs check    [--to sandbox|live]   what is there and whose it is; changes nothing
 *   node deploy/devconsole-own.mjs prepare  [--to …]              the backup, then the whole hand-over tried on a copy
 *   node deploy/devconsole-own.mjs move     [--to …] [--account <id or username>] [--stopped]
 *                                                                the hand-over (a prepare first, unless one passed in the last 30 minutes)
 *   node deploy/devconsole-own.mjs compare  [--to …]              what the console's id and the owner account hold now
 *   node deploy/devconsole-own.mjs back     [--to …] [--stopped]  the way back: every row under the console's id again
 *
 * What the hand-over is. Every row the new console has (apps, plugins, settings, file records, plans, the queue,
 * history and the archive) carries a user id in Postgres, and until now that id was `console`: saved before there
 * were accounts. `amberx_admin.own(<account>)` gives every one of those rows the owner account's id instead, in
 * every table of every schema, in one transaction. Only the user id changes: no row is copied, rewritten or
 * deleted, and no timestamp moves. Each table is read before and after (count and contents); one that does not
 * read the same stops the whole hand-over with nothing changed. From then on Postgres reads `console` as that
 * account, so the console's own work, the pipeline's tools and Brett's sign-in carry on with the same rows.
 *
 * The order, every time (`move`):
 *   1. look: the database's version, whether it was handed over already, which account it goes to
 *   2. backup: pg_dump of the whole database and the roles (no passwords), in a folder of its own
 *   3. rehearsal: that backup is restored into a throwaway Postgres container (the same image as the server, no
 *      port, removed afterwards), this checkout's set-up is run on it, and the hand-over is done there: count and
 *      contents of every table before and after, the admin's views, a second run that must change nothing, and the
 *      way back, which must read exactly as before. The real database is not touched by any of it.
 *   4. the console is stopped (unless the installer already stopped it: --stopped), so nothing is read or saved in
 *      the middle; Postgres refuses the hand-over while the console is connected. The last backup is taken now,
 *      with the console stopped: nothing saved before the hand-over is missing from it
 *   5. the hand-over, one transaction; then the count and contents now against the count and contents before
 *   6. the console is started again
 * Anything that fails before 5 leaves the database exactly as it was; 5 either happens whole or not at all.
 *
 * Run again it finds everything handed over, takes no backup, stops nothing and changes nothing. Rows saved under
 * the console's id afterwards (there should be none) are counted by `check` and swept in by the next `move`.
 *
 * The account. The owner account is the account of the hub admin who has signed in here (amberx-accounts@1: the
 * oldest open one, or the one named with --account). When no admin has signed in on this database yet, the
 * hand-over makes the account's id itself and the first hub admin to sign in is given that account. Brett signs in
 * on axHub exactly as before; nothing about signing in changes.
 *
 * The way back (`back`): `amberx_admin.disown()` gives the same rows the console's id again, compared the same
 * way. The backup of step 2 is the other way back: `pg_restore --clean` of `database.dump` (the folder's README has
 * the command). An older checkout put on this database gets the way back from the installer by itself.
 *
 * Nothing is printed, saved or put on a command line that is a secret: the backup holds the database (as every
 * backup of it does) and is readable by root only; the roles file is written without passwords.
 *
 * Environment (names only): AXF_DATA_DB (axf-data-db), AXF_DATA_PG_ADMIN (axf), DEVCONSOLE_OWN_BACKUPS
 *   (/root/hub/data/amberx-axf/backups), DEVCONSOLE_OWN_NAME (the console's container, when it is not the target's),
 *   DEVCONSOLE_OWN_DB (its database, likewise), DEVCONSOLE_OWN_SETUP (the set-up file, default this checkout's
 *   framework/core/amberx-db-schema.sql), DEVCONSOLE_OWN_IMAGE (the rehearsal's Postgres image, default the server's own)
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TARGETS = Object.freeze({
  sandbox: Object.freeze({ name: 'devconsole-sandbox', db: 'amberx_sandbox' }),
  live: Object.freeze({ name: 'devconsole', db: 'amberx' }),
});
/** The set-up version that has the hand-over (amberx-db.ts DB_SCHEMA_VERSION). */
export const OWN_VERSION = 5;
/** The shell's own rows (amberx-shell.ts SHELL_STORE_OWNER) and its accounts table (amberx-accounts.ts ACCOUNTS_TABLE). */
export const SHELL_OWNER = 'plugins/amberx-shell';
export const ACCOUNTS_TABLE = 'accounts';
export const ACCOUNT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** How long a rehearsal that passed counts for the hand-over that follows it. */
export const PREPARED_MS = 30 * 60_000;

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NAME_RE = /^[a-z][a-z0-9_-]{0,62}$/;

export function targetOf(argv, env = process.env) {
  const i = argv.indexOf('--to');
  const id = i >= 0 ? String(argv[i + 1] ?? '') : 'sandbox';
  if (!Object.hasOwn(TARGETS, id)) throw new Error(`--to is sandbox or live, not "${id}"`);
  const t = { id, ...TARGETS[id] };
  if (env.DEVCONSOLE_OWN_NAME) t.name = String(env.DEVCONSOLE_OWN_NAME);
  if (env.DEVCONSOLE_OWN_DB) t.db = String(env.DEVCONSOLE_OWN_DB);
  if (!NAME_RE.test(t.name) || !NAME_RE.test(t.db)) throw new Error('the container and the database are plain names');
  return t;
}
const flag = (argv, name) => { const i = argv.indexOf(name); return i >= 0 ? String(argv[i + 1] ?? '') : ''; };

/**
 * Which account everything goes to. `accounts` are the rows of the shell's accounts table (amberx-account@1).
 * Named: that account id, or the open account of that username. Not named: the open account of a hub admin, the
 * oldest when there are several; none here yet = '' (the hand-over makes the id, the first admin to sign in gets it).
 * A closed account, a user's account or one that is not there is refused. Pure.
 */
export function pickAccount(accounts, named = '') {
  const all = (Array.isArray(accounts) ? accounts : []).filter((a) => a && typeof a === 'object' && typeof a.id === 'string' && ACCOUNT_ID_RE.test(a.id) && a.id !== 'console');
  const open = all.filter((a) => !a.closed);
  const admins = open.filter((a) => a.role === 'owner').sort((x, y) => String(x.since ?? '').localeCompare(String(y.since ?? '')) || x.id.localeCompare(y.id));
  if (named) {
    const hit = all.find((a) => a.id === named) ?? open.find((a) => a.username === named);
    if (!hit) return { account: '', username: '', why: `no account "${named}" here: it is an account id, or the axHub username of somebody who has signed in`, ok: false };
    if (hit.closed) return { account: '', username: hit.username ?? '', why: `the account of ${hit.username} is closed`, ok: false };
    if (hit.role !== 'owner') return { account: '', username: hit.username ?? '', why: `${hit.username} is a user on axHub, not an admin: everything here goes to the owner's account`, ok: false };
    return { account: hit.id, username: hit.username ?? '', why: 'named', ok: true };
  }
  if (!admins.length) return { account: '', username: '', why: 'no hub admin has signed in here yet: the hand-over makes the account, and the first admin to sign in is given it', ok: true };
  const first = admins[0];
  return { account: first.id, username: first.username ?? '', why: admins.length === 1 ? 'the one hub admin who has signed in here' : `the first of ${admins.length} hub admins who signed in here (name another with --account)`, ok: true };
}

/** Two fingerprints (`amberx_admin.fingerprint`) read the same: count, sum and every table. The lines say where not. Pure. */
export function sameRows(before, after) {
  const lines = [];
  const b = before?.tables ?? {};
  const a = after?.tables ?? {};
  for (const k of [...new Set([...Object.keys(b), ...Object.keys(a)])].sort()) {
    const x = b[k]; const y = a[k];
    if (!x || !y) lines.push(`${k}: ${x ? x.rows : 0} rows before, ${y ? y.rows : 0} after`);
    else if (x.rows !== y.rows) lines.push(`${k}: ${x.rows} rows before, ${y.rows} after`);
    else if (x.sum !== y.sum) lines.push(`${k}: the same ${x.rows} rows do not read the same`);
  }
  if (!lines.length && (before?.rows !== after?.rows || before?.sum !== after?.sum)) lines.push(`${before?.rows} rows before, ${after?.rows} after`);
  return { ok: lines.length === 0 && Number.isFinite(before?.rows), rows: Number(before?.rows ?? 0), tables: Object.keys(b).length, lines };
}

/** The backup folder's own note: what is in it and how it is put back. Pure. */
export function readme(t, o) {
  return [
    `Backup of the new console's database before everything in it is handed to the owner account (${t.name}, database ${t.db}).`,
    `Taken ${o.at} by deploy/devconsole-own.mjs.`,
    '',
    `database.dump   pg_dump -Fc of ${t.db}: every schema, table, row, rule and function, as the rehearsal had it`,
    'database-at-the-move.dump   the same, taken with the console stopped, right before the hand-over itself',
    'roles.sql       the roles the dump names (no passwords)',
    'before.txt      count and contents of every table as they were (amberx_admin.fingerprint)',
    'rehearsal.txt   the hand-over tried on a copy of this backup, line by line',
    'moved.txt       the hand-over itself, when it was done from this backup',
    '',
    'The quick way back keeps everything saved since: node deploy/devconsole-own.mjs back --to ' + t.id,
    `Putting this backup back loses what was saved after it. With the console stopped (docker stop ${t.name}):`,
    `  docker exec -i ${o.db} pg_restore -U ${o.admin} -d ${t.db} --clean --if-exists < database-at-the-move.dump`,
    `  docker start ${t.name}`,
    '',
  ].join('\n');
}

function vps(env = process.env) {
  const db = env.AXF_DATA_DB || 'axf-data-db';
  const admin = env.AXF_DATA_PG_ADMIN || 'axf';
  const backups = env.DEVCONSOLE_OWN_BACKUPS || '/root/hub/data/amberx-axf/backups';
  const setup = env.DEVCONSOLE_OWN_SETUP || join(HERE, 'framework/core/amberx-db-schema.sql');
  const docker = (args, o = {}) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 2048 * 1024 * 1024, ...o });
  /** psql in a container; `what` only tells a dry run's stand-in which question this is */
  const psqlIn = (container, user, database, sql, what = 'sql', more = []) => docker(['exec', '-i', container, 'psql', '-q', '-X', '-At', '-F', '\t', '--set', 'ON_ERROR_STOP=1', '-v', `amberx_own=${what}`, ...more, '-U', user, '-d', database], { input: sql });
  const psql = (database, sql, what) => psqlIn(db, admin, database, sql, what);
  const running = (container) => { try { return docker(['inspect', '--format', '{{.State.Running}}', container]).trim() === 'true'; } catch { return false; } };
  return { db, admin, backups, setup, docker, psql, psqlIn, running, env };
}
const errText = (e) => String(e?.stderr || e?.message || e).trim().split('\n').filter(Boolean).slice(0, 3).join(' ');
const json = (text) => { const s = String(text ?? '').trim(); if (!s) return null; try { return JSON.parse(s); } catch { return null; } };
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** What a database says about itself. Read only. */
export function look(v, database, psql = v.psql) {
  let version = 0;
  try { version = Number(psql(database, 'SELECT amberx_admin.ready();', 'ready').trim()) || 0; } catch { version = 0; }
  if (version < OWN_VERSION) return { version, owned: null, waiting: null, accounts: [] };
  const owned = json(psql(database, 'SELECT amberx_admin.owned();', 'owned'));
  const waiting = json(psql(database, `SELECT amberx_admin.fingerprint('console');`, 'waiting'));
  const accounts = String(psql(database, `SELECT data FROM public.amberx_rows WHERE owner = ${lit(SHELL_OWNER)} AND tbl = ${lit(ACCOUNTS_TABLE)} AND id LIKE 'a-%' ORDER BY id;`, 'accounts')).split('\n').map(json).filter(Boolean);
  return { version, owned: owned && typeof owned === 'object' && typeof owned.account === 'string' ? owned : null, waiting, accounts };
}

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
// axf-data: not data (a backup's own notes, written beside the dump by the installer's tool)
const note = (dir, name, lines) => { writeFileSync(join(dir, name), `${[].concat(lines).join('\n')}\n`, { mode: 0o600 }); };

/** Step 2: the dump of the whole database and the roles, in a folder of its own. Answers the folder. */
export function backup(t, v, log = console.log) {
  const dir = join(v.backups, `own-${t.id}-${stamp()}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const dump = v.docker(['exec', v.db, 'pg_dump', '-U', v.admin, '-d', t.db, '-Fc'], { encoding: 'buffer' });
  writeFileSync(join(dir, 'database.dump'), dump, { mode: 0o600 });
  const roles = v.docker(['exec', v.db, 'pg_dumpall', '-U', v.admin, '--roles-only', '--no-role-passwords']);
  writeFileSync(join(dir, 'roles.sql'), roles, { mode: 0o600 });
  note(dir, 'README.txt', readme(t, { at: new Date().toISOString(), db: v.db, admin: v.admin }));
  log(`Backup: ${dir} (database.dump ${(dump.length / 1048576).toFixed(1)} MB, the roles without passwords).`);
  return dir;
}

/**
 * Step 3: the hand-over tried on a copy. The backup is restored into a Postgres container of its own, this
 * checkout's set-up is run there, and everything the real hand-over does is done and compared, with the way back.
 * Answers { ok, lines, before, ms }. The container is removed whatever happens.
 */
export function rehearse(t, v, dir, account, log = console.log, state = 'first') {
  const lines = [`for: ${state}`];
  const say = (s) => { lines.push(s); log(`  ${s}`); };
  const image = v.env.DEVCONSOLE_OWN_IMAGE || (() => { try { return v.docker(['inspect', '--format', '{{.Config.Image}}', v.db]).trim(); } catch { return ''; } })() || 'postgres:16';
  const name = `devconsole-own-try-${process.pid}-${randomBytes(3).toString('hex')}`;
  const login = (() => { try { return v.psql(t.db, `SELECT value #>> '{}' FROM amberx_admin.meta WHERE key = 'login';`, 'login').trim(); } catch { return ''; } })() || t.db;
  if (!NAME_RE.test(login)) return { ok: false, lines: [`the database's login role could not be read`], before: null, ms: 0 };
  const q = (sql, what) => v.psqlIn(name, v.admin, 'try', sql, what);
  let ok = false;
  let before = null;
  let ms = 0;
  try {
    const id = v.docker(['run', '-d', '--rm', '--name', name, '--network', 'none', '-e', `POSTGRES_PASSWORD=${randomBytes(18).toString('hex')}`, '-e', `POSTGRES_USER=${v.admin}`, '-e', 'POSTGRES_DB=postgres', image]).trim();
    if (!/^[0-9a-f]{12,}$/.test(id)) throw new Error(`the rehearsal's Postgres (${image}) could not be started`);
    // the image sets itself up with a first Postgres and then starts the real one: wait for the second
    let up = false;
    for (let i = 0; i < 240 && !up; i++) {
      let said = '';
      try { said = execFileSync('docker', ['logs', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { said = String(e?.stdout ?? '') + String(e?.stderr ?? ''); }
      if (/PostgreSQL init process complete/.test(said)) { try { up = v.psqlIn(name, v.admin, 'postgres', 'SELECT 1;', 'up').trim() === '1'; } catch { up = false; } }
      if (!up) execFileSync('sleep', ['0.5']);
    }
    if (!up) throw new Error(`the rehearsal's Postgres (${image}) did not start`);
    // the roles the dump names: the admin is the copy's own first role, as on the server, so every grant is made as
    // it was; a role that is there already is skipped
    try { v.docker(['exec', '-i', name, 'psql', '-q', '-X', '-U', v.admin, '-d', 'postgres'], { input: readFileSync(join(dir, 'roles.sql'), 'utf8') }); } catch { /* a role that exists */ }
    v.psqlIn(name, v.admin, 'postgres', `CREATE DATABASE try OWNER ${login};`, 'make');
    v.docker(['exec', '-i', name, 'pg_restore', '-U', v.admin, '-d', 'try', '--exit-on-error'], { input: readFileSync(join(dir, 'database.dump')), encoding: 'buffer' });
    const was = Number(q('SELECT amberx_admin.ready();', 'ready').trim()) || 0;
    v.psqlIn(name, v.admin, 'try', readFileSync(v.setup, 'utf8'), 'setup', ['-v', `login=${login}`]);
    say(`a copy of ${t.db} restored into a Postgres of its own (${image}); this checkout's set-up run on it (version ${was} → ${Number(q('SELECT amberx_admin.ready();', 'ready').trim())})`);
    before = json(q(`SELECT amberx_admin.fingerprint('console');`, 'print'));
    // a database that was handed over before and has rows waiting under the console's id: the sweep is what is tried
    const ownedCopy = json(q('SELECT amberx_admin.owned();', 'owned'));
    if (ownedCopy && typeof ownedCopy.account === 'string') {
      const held = json(q(`SELECT amberx_admin.fingerprint(${lit(ownedCopy.account)});`, 'print'));
      const swept = json(q('SELECT amberx_admin.own();', 'own'));
      const now = json(q(`SELECT amberx_admin.fingerprint(${lit(ownedCopy.account)});`, 'print'));
      const none = json(q(`SELECT amberx_admin.fingerprint('console');`, 'print'));
      ok = swept.rows === before.rows && now.rows === held.rows + before.rows && none.rows === 0;
      say(ok ? `the ${before.rows} row(s) saved under the console's id since the hand-over are swept into the owner account: ${held.rows} rows before, ${now.rows} after, none left` : `the sweep of ${before.rows} row(s) did not add up (${held.rows} before, ${now.rows} after, ${none.rows} left)`);
      note(dir, 'rehearsal.txt', [ok ? `passed ${new Date().toISOString()}` : `failed ${new Date().toISOString()}`, ...lines]);
      return { ok, lines, before, ms };
    }
    const views = q('SELECT (SELECT count(*) FROM public.amberx_rows) + (SELECT count(*) FROM public.amberx_settings) + (SELECT count(*) FROM public.amberx_docs);', 'views').trim();
    const others = q(`SELECT coalesce(sum((amberx_admin.fingerprint(u) ->> 'rows')::bigint), 0) FROM (SELECT DISTINCT x AS u FROM amberx_admin.owners o, amberx_admin.users(o.owner) x WHERE x <> 'console') d;`, 'others').trim();
    say(`before: ${before.rows} rows in ${Object.keys(before.tables).length} tables under the console's id (${others} rows of other users)`);
    const t0 = Date.now();
    const moved = json(q(`SELECT amberx_admin.own(${account ? lit(account) : 'NULL'});`, 'own'));
    ms = Date.now() - t0;
    const after = json(q(`SELECT amberx_admin.fingerprint(${lit(moved.account)});`, 'print'));
    const cmp = sameRows(before, after);
    const left = json(q(`SELECT amberx_admin.fingerprint('console');`, 'print'));
    const viewsAfter = q('SELECT (SELECT count(*) FROM public.amberx_rows) + (SELECT count(*) FROM public.amberx_settings) + (SELECT count(*) FROM public.amberx_docs);', 'views').trim();
    const othersAfter = q(`SELECT coalesce(sum((amberx_admin.fingerprint(u) ->> 'rows')::bigint), 0) FROM (SELECT DISTINCT x AS u FROM amberx_admin.owners o, amberx_admin.users(o.owner) x WHERE x <> ${lit(moved.account)}) d;`, 'others').trim();
    const unwalled = q('SELECT count(*) FROM amberx_admin.unwalled();', 'unwalled').trim();
    say(`the hand-over: ${moved.rows} rows in ${moved.tables} tables given to the owner account, in ${ms} ms`);
    for (const l of cmp.lines) say(`NOT THE SAME: ${l}`);
    say(cmp.ok ? `after: the same ${after.rows} rows, and every table reads the same as before (timestamps included)` : 'after: not the same as before');
    const alias = q(`SELECT (SELECT count(*) FROM amberx_admin.owners) = (SELECT count(*) FROM amberx_admin.owners o WHERE pg_get_functiondef(to_regprocedure(format('%I.amberx_do(text,text,text,text,text,text)', o.schema_name))) LIKE '%p_user := %');`, 'alias').trim();
    const again = json(q('SELECT amberx_admin.own();', 'own'));
    const steady = json(q(`SELECT amberx_admin.fingerprint(${lit(moved.account)});`, 'print'));
    const second = again.already === true && again.rows === 0 && again.tables === 0 && sameRows(after, steady).ok;
    say(second ? 'run a second time: nothing handed over, nothing changed' : 'run a second time: SOMETHING CHANGED');
    const back = json(q('SELECT amberx_admin.disown();', 'disown'));
    const home = json(q(`SELECT amberx_admin.fingerprint('console');`, 'print'));
    const wayBack = sameRows(before, home).ok && back.rows === before.rows && q('SELECT amberx_admin.owned() IS NULL;', 'owned').trim() === 't';
    say(wayBack ? `the way back: the same ${home.rows} rows under the console's id again, reading exactly as before` : 'the way back: NOT the same as before');
    const checks = [
      [cmp.ok, 'count and contents'], [left.rows === 0, `nothing left under the console's id (${left.rows})`], [views === viewsAfter, `the pipeline's views show as many rows (${views} / ${viewsAfter})`],
      [others === othersAfter, `other users' rows (${others} / ${othersAfter})`], [unwalled === '0', 'every table still walled'], [alias === 't', `every schema reads the console's id as the owner account`], [second, 'a second run'], [wayBack, 'the way back'],
    ];
    for (const [good, what] of checks) if (!good) say(`FAILED: ${what}`);
    ok = checks.every(([good]) => good);
  } catch (e) {
    say(`the rehearsal could not be finished: ${errText(e)}`);
    ok = false;
  } finally {
    try { v.docker(['rm', '-f', name]); } catch { /* it never started */ }
  }
  note(dir, 'rehearsal.txt', [ok ? `passed ${new Date().toISOString()}` : `failed ${new Date().toISOString()}`, ...lines]);
  if (before) note(dir, 'before.txt', [`${before.rows} rows, sum ${before.sum}`, ...Object.entries(before.tables).map(([k, x]) => `${x.rows}\t${x.sum}\t${k}`)]);
  return { ok, lines, before, ms };
}

/**
 * What a rehearsal was for: the first hand-over, or the sweep of rows saved since into the account that has the
 * rest. A rehearsal counts only for the hand-over it tried. Pure.
 */
export const stateOf = (owned) => (owned && typeof owned.account === 'string' ? `sweep ${owned.account}` : 'first');

/** The newest backup folder of this target whose rehearsal passed within `PREPARED_MS` for this very state, or ''. */
export function prepared(t, v, state = 'first', now = Date.now()) {
  let names = [];
  try { names = readdirSync(v.backups).filter((n) => n.startsWith(`own-${t.id}-`)).sort().reverse(); } catch { return ''; }
  for (const n of names) {
    const f = join(v.backups, n, 'rehearsal.txt');
    try {
      const said = readFileSync(f, 'utf8').split('\n');
      if (/^passed /.test(said[0]) && said[1] === `for: ${state}` && now - statSync(f).mtimeMs < PREPARED_MS && existsSync(join(v.backups, n, 'database.dump')) && !existsSync(join(v.backups, n, 'moved.txt'))) return join(v.backups, n);
    } catch { /* not this one */ }
  }
  return '';
}

export async function main(argv, env = process.env, log = console.log) {
  const verb = argv[0] ?? '';
  if (!['check', 'prepare', 'move', 'compare', 'back'].includes(verb)) { log('usage: devconsole-own.mjs check | prepare | move | compare | back  [--to sandbox|live] [--account <id or username>] [--stopped]'); return 2; }
  const t = targetOf(argv, env);
  const v = vps(env);
  const stopped = argv.includes('--stopped');
  const named = flag(argv, '--account');
  const s = look(v, t.db);
  const where = `${t.name} (database ${t.db})`;
  if (s.version < OWN_VERSION) {
    // prepare is also how a hand-over is tried before the database itself has the set-up: the copy gets it
    if (verb !== 'prepare') { log(`${where} is set up as version ${s.version}: the hand-over comes with version ${OWN_VERSION} (the installer runs the set-up). Nothing was changed.`); return verb === 'check' || verb === 'compare' ? 0 : 3; }
  }
  const pick = pickAccount(s.accounts, named);
  const waiting = Number(s.waiting?.rows ?? 0);

  if (verb === 'check' || verb === 'compare') {
    if (s.owned) {
      const now = json(v.psql(t.db, `SELECT amberx_admin.fingerprint(${lit(s.owned.account)});`, 'print'));
      const holder = s.accounts.find((a) => a.id === s.owned.account);
      log(`${where}: everything belongs to the owner account${holder ? ` (${holder.username} on axHub)` : ' (no hub admin has signed in since: the first one is given it)'}, since ${s.owned.at}.`);
      log(`  handed over then: ${s.owned.rows} rows. The owner account has ${now.rows} rows in ${Object.keys(now.tables).length} tables now.`);
      log(waiting ? `  ${waiting} row(s) were saved under the console's id since: "move" sweeps them in.` : `  Nothing is under the console's id.`);
      return 0;
    }
    log(`${where}: not handed over. ${waiting} rows in ${Object.keys(s.waiting?.tables ?? {}).length} tables carry the console's id.`);
    log(pick.ok ? `  It would go to: ${pick.account ? `the account of ${pick.username}` : 'a new owner account'} (${pick.why}).` : `  ${pick.why}.`);
    return 0;
  }

  if (verb === 'prepare') {
    if (s.owned && !waiting) { log(`${where}: everything already belongs to the owner account. Nothing to prepare.`); return 0; }
    if (!pick.ok) { log(`Not prepared: ${pick.why}.`); return 1; }
    const dir = backup(t, v, log);
    log('Rehearsal on a copy:');
    const r = rehearse(t, v, dir, s.owned?.account ?? pick.account, log, stateOf(s.owned));
    log(r.ok ? `Rehearsal passed. The real database was not touched.` : `Rehearsal FAILED. The real database was not touched, and nothing will be handed over from this.`);
    return r.ok ? 0 : 1;
  }

  if (verb === 'move') {
    if (s.owned && !waiting) { log(`${where}: everything already belongs to the owner account (since ${s.owned.at}). Nothing was changed.`); return 0; }
    if (s.owned && named && pick.ok && pick.account !== s.owned.account) { log(`Not moved: everything already belongs to another account. The way back first: devconsole-own.mjs back --to ${t.id}.`); return 1; }
    if (!pick.ok) { log(`Not moved: ${pick.why}.`); return 1; }
    const account = s.owned?.account ?? pick.account;
    let dir = prepared(t, v, stateOf(s.owned));
    if (!dir) {
      dir = backup(t, v, log);
      log('Rehearsal on a copy:');
      if (!rehearse(t, v, dir, account, log, stateOf(s.owned)).ok) { log('Not moved: the rehearsal failed. The real database was not touched.'); return 1; }
    } else log(`Using the backup and the rehearsal that passed a moment ago: ${dir}`);
    const wasRunning = !stopped && v.running(t.name);
    if (wasRunning) { v.docker(['stop', t.name]); log(`${t.name} stopped for the hand-over.`); }
    let code = 1;
    try {
      // the last backup is taken with the console stopped, right before the change: nothing saved after it is missing
      const last = v.docker(['exec', v.db, 'pg_dump', '-U', v.admin, '-d', t.db, '-Fc'], { encoding: 'buffer' });
      writeFileSync(join(dir, 'database-at-the-move.dump'), last, { mode: 0o600 });
      const before = json(v.psql(t.db, `SELECT amberx_admin.fingerprint('console');`, 'print'));
      const held = s.owned ? json(v.psql(t.db, `SELECT amberx_admin.fingerprint(${lit(account)});`, 'print')) : null;
      const t0 = Date.now();
      const moved = json(v.psql(t.db, `SELECT amberx_admin.own(${account ? lit(account) : 'NULL'});`, 'own'));
      const ms = Date.now() - t0;
      const after = json(v.psql(t.db, `SELECT amberx_admin.fingerprint(${lit(moved.account)});`, 'print'));
      const left = json(v.psql(t.db, `SELECT amberx_admin.fingerprint('console');`, 'print'));
      // a first hand-over: the owner account reads exactly as the console's rows did. A sweep: it has that many more.
      const cmp = held ? { ok: after.rows === held.rows + before.rows, rows: before.rows, tables: Object.keys(before.tables).length, lines: [] } : sameRows(before, after);
      const good = cmp.ok && left.rows === 0 && moved.rows === before.rows;
      note(dir, 'moved.txt', [`${good ? 'done' : 'DONE BUT NOT THE SAME'} ${new Date().toISOString()}`, `${moved.rows} rows in ${moved.tables} tables, ${moved.backups} backups, in ${ms} ms`, `before: ${before.rows} rows, sum ${before.sum}`, `after: ${after.rows} rows, sum ${after.sum}`, `left under the console's id: ${left.rows}`, ...cmp.lines]);
      for (const l of cmp.lines) log(`NOT THE SAME: ${l}`);
      if (good) {
        log(`Done: ${moved.rows} rows in ${moved.tables} tables now belong to the owner account${pick.username ? ` (${pick.username} on axHub)` : ''}, in ${ms} ms. Count and contents are the same as before; nothing is left under the console's id.`);
        log(`The way back: node deploy/devconsole-own.mjs back --to ${t.id}   (backup: ${dir})`);
        code = 0;
      } else log(`The hand-over ran, and what is there now does not read the same as before. Look at ${join(dir, 'moved.txt')}; the way back: devconsole-own.mjs back --to ${t.id}, or the backup in that folder.`);
    } catch (e) {
      log(`Not moved: ${errText(e)}. The hand-over is one transaction, so the database is as it was.`);
    } finally {
      if (wasRunning) { try { v.docker(['start', t.name]); log(`${t.name} started again.`); } catch (e) { log(`${t.name} DID NOT START AGAIN: ${errText(e)}. Start it: docker start ${t.name}`); code = 1; } }
    }
    return code;
  }

  // back
  if (!s.owned) { log(`${where}: nothing was handed over. Nothing was changed.`); return 0; }
  const wasRunning = !stopped && v.running(t.name);
  if (wasRunning) { v.docker(['stop', t.name]); log(`${t.name} stopped for the way back.`); }
  let code = 1;
  try {
    if (waiting) throw new Error(`${waiting} row(s) were saved under the console's id since the hand-over; run "move" first, so nothing of them is lost`);
    const before = json(v.psql(t.db, `SELECT amberx_admin.fingerprint(${lit(s.owned.account)});`, 'print'));
    const moved = json(v.psql(t.db, 'SELECT amberx_admin.disown();', 'disown'));
    const after = json(v.psql(t.db, `SELECT amberx_admin.fingerprint('console');`, 'print'));
    const cmp = sameRows(before, after);
    for (const l of cmp.lines) log(`NOT THE SAME: ${l}`);
    log(cmp.ok ? `Back: ${moved.rows} rows carry the console's id again. Count and contents are the same as before.` : 'The way back ran, and what is there now does not read the same as before.');
    code = cmp.ok ? 0 : 1;
  } catch (e) {
    log(`Not put back: ${errText(e)}. Nothing was changed.`);
  } finally {
    if (wasRunning) { try { v.docker(['start', t.name]); log(`${t.name} started again.`); } catch (e) { log(`${t.name} DID NOT START AGAIN: ${errText(e)}. Start it: docker start ${t.name}`); code = 1; } }
  }
  return code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`failed: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; });
}
