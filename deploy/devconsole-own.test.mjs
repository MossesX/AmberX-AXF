#!/usr/bin/env node
/**
 * deploy/devconsole-own.mjs: everything on the new console handed to the owner's own account, the way the VPS does
 * it. The parts that decide are tested as they are; the rest runs for real against a throwaway Postgres 16 in
 * Docker with a stand-in for the console's container: the backup, the rehearsal on a copy (in a Postgres of its
 * own), the hand-over with the console stopped and started again, a second run, a row saved afterwards, a rehearsal
 * that fails, a console that is still connected, and the way back.
 *
 *   node deploy/devconsole-own.test.mjs          (needs docker; DEVCONSOLE_OWN_TEST_IMAGE, default postgres:16-alpine)
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACCOUNTS_TABLE, ACCOUNT_ID_RE, OWN_VERSION, PREPARED_MS, SHELL_OWNER, TARGETS, main, pickAccount, readme, sameRows, stateOf, targetOf } from './devconsole-own.mjs';

let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => { if (ok) passed++; else { failed++; console.log(`  ✗ ${name}${detail ? `: ${detail}` : ''}`); } };
const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(HERE, p), 'utf8');

/* ------------------------------------------------------------------ the parts that decide */
check('the sandbox is the default, and each console has its own database', targetOf([], {}).id === 'sandbox' && targetOf([], {}).db === 'amberx_sandbox' && targetOf(['--to', 'live'], {}).db === 'amberx' && TARGETS.live.name === 'devconsole');
let refused = '';
try { targetOf(['--to', 'axf-console'], {}); } catch (e) { refused = e.message; }
check('any other console is refused: nothing of the old console is ever touched', /sandbox or live/.test(refused) && !/axf-console|axfdata/.test(read('deploy/devconsole-own.mjs').replace(/^ \*.*$/gm, '')));
let badName = '';
try { targetOf(['--to', 'live'], { DEVCONSOLE_OWN_DB: 'amberx; DROP' }); } catch (e) { badName = e.message; }
check('a container or database handed in by the installer is a plain name', /plain names/.test(badName) && targetOf(['--to', 'live'], { DEVCONSOLE_OWN_NAME: 'devconsole-x', DEVCONSOLE_OWN_DB: 'amberx_x' }).db === 'amberx_x');

const acct = (id, username, role, since, extra = {}) => ({ $axf: 'amberx-account@1', id, username, uid: '', role, since, ...extra });
const A = [acct('id-user', 'sam', 'user', '2026-12-01T00:00:00Z'), acct('id-brett', 'brett', 'owner', '2026-12-02T00:00:00Z'), acct('id-late', 'dana', 'owner', '2026-12-20T00:00:00Z'), acct('id-gone', 'old', 'owner', '2026-11-01T00:00:00Z', { closed: { at: 'x', by: 'y', why: 'z' } })];
check('with one hub admin here, everything goes to that admin\'s account', pickAccount([A[0], A[1]]).account === 'id-brett' && pickAccount([A[0], A[1]]).ok && /the one hub admin/.test(pickAccount([A[0], A[1]]).why));
check('with several, to the one who signed in first, and it says so; a closed account is never picked', pickAccount(A).account === 'id-brett' && /first of 2 hub admins/.test(pickAccount(A).why));
check('with no admin here yet, the hand-over makes the account and the first admin to sign in is given it', pickAccount([A[0]]).account === '' && pickAccount([A[0]]).ok && pickAccount([]).ok && /first admin to sign in/.test(pickAccount([]).why));
check('an account can be named by its id or by its axHub username', pickAccount(A, 'dana').account === 'id-late' && pickAccount(A, 'id-late').account === 'id-late');
check('a user\'s account, a closed one and one that is not there are refused', !pickAccount(A, 'sam').ok && /a user on axHub/.test(pickAccount(A, 'sam').why) && !pickAccount(A, 'id-gone').ok && /closed/.test(pickAccount(A, 'id-gone').why) && !pickAccount(A, 'nobody').ok);
check('a row that is not an account, and the console\'s own id, are never picked', pickAccount([{ id: 'console', role: 'owner', username: 'x' }, { id: 'has space', role: 'owner' }, null, 'x']).account === '' && ACCOUNT_ID_RE.test(randomUUID()) && !ACCOUNT_ID_RE.test('console!'));

const fp = (tables) => ({ rows: Object.values(tables).reduce((n, t) => n + t.rows, 0), sum: JSON.stringify(tables), tables });
const one = fp({ 'plugins/build-studio amberx_rows': { rows: 2100, sum: 'aa' }, 'plugins/amberx-shell amberx_settings': { rows: 4, sum: 'bb' } });
check('the same count and contents in every table read as the same', sameRows(one, JSON.parse(JSON.stringify(one))).ok && sameRows(one, one).rows === 2104 && sameRows(one, one).tables === 2);
check('one row lost is said, with the table', !sameRows(one, fp({ ...one.tables, 'plugins/build-studio amberx_rows': { rows: 2099, sum: 'aa' } })).ok && /build-studio amberx_rows: 2100 rows before, 2099 after/.test(sameRows(one, fp({ ...one.tables, 'plugins/build-studio amberx_rows': { rows: 2099, sum: 'aa' } })).lines.join()));
check('one row changed is said, though the count is the same', !sameRows(one, fp({ ...one.tables, 'plugins/amberx-shell amberx_settings': { rows: 4, sum: 'cc' } })).ok && /do not read the same/.test(sameRows(one, fp({ ...one.tables, 'plugins/amberx-shell amberx_settings': { rows: 4, sum: 'cc' } })).lines.join()));
check('a table that is gone, a table that is new, and nothing at all are not the same', !sameRows(one, fp({ 'plugins/build-studio amberx_rows': one.tables['plugins/build-studio amberx_rows'] })).ok && !sameRows(fp({}), one).ok && !sameRows(null, null).ok && !sameRows(one, null).ok);
const note = readme({ id: 'live', name: 'devconsole', db: 'amberx' }, { at: '2026-12-26T16:00:00Z', db: 'axf-data-db', admin: 'axf' });
check('the backup says what is in it and both ways back', /database\.dump/.test(note) && /database-at-the-move\.dump/.test(note) && /devconsole-own\.mjs back --to live/.test(note) && /pg_restore -U axf -d amberx --clean --if-exists < database-at-the-move\.dump/.test(note) && /docker stop devconsole/.test(note) && !/password|secret|token/i.test(note.replace('no passwords', '')));
check('the hand-over comes with version 5 of the set-up, and a rehearsal counts for half an hour', OWN_VERSION === 5 && new RegExp(`VALUES \\('version', to_jsonb\\(${OWN_VERSION}\\)\\)`).test(read('framework/core/amberx-db-schema.sql')) && PREPARED_MS === 30 * 60_000);
check('the accounts are read where the console keeps them', new RegExp(`SHELL_STORE_OWNER = '${SHELL_OWNER}'`).test(read('framework/core/amberx-shell.ts')) && new RegExp(`ACCOUNTS_TABLE = '${ACCOUNTS_TABLE}'`).test(read('framework/core/amberx-accounts.ts')));
check('a rehearsal counts only for the hand-over it tried: the first one, or a sweep into one account', stateOf(null) === 'first' && stateOf({ account: 'abc' }) === 'sweep abc' && stateOf({}) === 'first');
const tool = read('deploy/devconsole-own.mjs');
check('the tool sends Postgres only the installer\'s own functions and reads: no table is written by its own SQL', !/\b(INSERT|UPDATE|DELETE|DROP|TRUNCATE|ALTER)\b/.test(tool.replace(/^ \*.*$/gm, '').replace(/CREATE DATABASE try/g, '')) && /amberx_admin\.own\(/.test(tool) && /amberx_admin\.disown\(\)/.test(tool));
const installer = read('deploy/install-devconsole.sh');
check('the installer prepares before it stops the console and hands over only while it is stopped', installer.indexOf('own_tool prepare') > 0 && installer.indexOf('own_tool prepare') < installer.indexOf('axf_stop_container "$NAME"\nif [ "$OWN_GO" = 1 ]') && installer.indexOf('own_tool move --stopped') > installer.indexOf('axf_stop_container "$NAME"\nif [ "$OWN_GO" = 1 ]') && installer.indexOf('own_tool move --stopped') < installer.indexOf('docker create "${RUN[@]}" "$IMAGE"'));

/* ------------------------------------------------------------------ for real: a Postgres, a stand-in console, the tool */
const IMAGE = process.env.DEVCONSOLE_OWN_TEST_IMAGE || 'postgres:16-alpine';
const tag = randomBytes(4).toString('hex');
const DBC = `own-test-db-${tag}`;
const CONSOLE = `own-test-console-${tag}`;
const DATABASE = 'amberx_t';
const LOGIN = 'amberx_t';
const LOGIN_PW = randomBytes(12).toString('hex');
const docker = (args, o = {}) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 512 * 1024 * 1024, ...o });
const sh = (ms) => execFileSync('sleep', [String(ms / 1000)]);
const sql = (text, database = DATABASE) => docker(['exec', '-i', DBC, 'psql', '-q', '-X', '-At', '-F', '\t', '--set', 'ON_ERROR_STOP=1', '-U', 'axf', '-d', database], { input: text }).trim();
const j = (text) => JSON.parse(sql(text));
const startedAt = (c) => docker(['inspect', '--format', '{{.State.StartedAt}} {{.State.Running}}', c]).trim();

let haveDocker = true;
try { docker(['version', '--format', '{{.Server.Version}}']); } catch { haveDocker = false; }
if (!haveDocker) { console.log('devconsole-own: docker is not here, so the hand-over could not be run for real'); process.exit(1); }

const work = mkdtempSync(join(tmpdir(), 'devconsole-own-'));
const backups = join(work, 'backups');
const env = { ...process.env, AXF_DATA_DB: DBC, AXF_DATA_PG_ADMIN: 'axf', DEVCONSOLE_OWN_BACKUPS: backups, DEVCONSOLE_OWN_NAME: CONSOLE, DEVCONSOLE_OWN_DB: DATABASE, DEVCONSOLE_OWN_IMAGE: IMAGE };
const run = async (...argv) => { const lines = []; const code = await main(argv, env, (l) => lines.push(String(l))); if (process.env.OWN_TRACE) console.log(lines.map((l) => `    | ${l}`).join('\n')); return { code, out: lines.join('\n') }; };
const folders = () => { try { return readdirSync(backups).sort(); } catch { return []; } };

try {
  docker(['run', '-d', '--rm', '--name', DBC, '-e', `POSTGRES_PASSWORD=${randomBytes(12).toString('hex')}`, '-e', 'POSTGRES_USER=axf', '-e', 'POSTGRES_DB=postgres', IMAGE]);
  docker(['run', '-d', '--name', CONSOLE, '--network', 'none', '--entrypoint', 'sleep', IMAGE, '3600']);
  for (let i = 0; ; i++) {
    let up = false;
    try { up = /PostgreSQL init process complete/.test(execFileSync('docker', ['logs', DBC], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) + '') || false; } catch { up = false; }
    if (!up) { try { up = /init process complete/.test(String(execFileSync('sh', ['-c', `docker logs ${DBC} 2>&1`], { encoding: 'utf8' }))); } catch { up = false; } }
    if (up) { try { if (sql('SELECT 1;', 'postgres') === '1') break; } catch { /* starting */ } }
    if (i > 240) throw new Error('the test\'s Postgres did not start');
    sh(500);
  }
  sql(`CREATE ROLE ${LOGIN} LOGIN PASSWORD '${LOGIN_PW}'; CREATE DATABASE ${DATABASE} OWNER ${LOGIN}; REVOKE ALL ON DATABASE ${DATABASE} FROM PUBLIC;`, 'postgres');
  docker(['exec', '-i', DBC, 'psql', '-q', '-X', '--set', 'ON_ERROR_STOP=1', '-v', `login=${LOGIN}`, '-U', 'axf', '-d', DATABASE], { input: read('framework/core/amberx-db-schema.sql') });

  // what a console has: through the same views the VPS's tools use, as the console's rows
  const BRETT = randomUUID();
  const SAM = randomUUID();
  const BS = 'plugins/build-studio';
  const put = (owner, tbl, id, data) => `INSERT INTO public.amberx_rows (owner, tbl, id, data) VALUES ('${owner}', '${tbl}', '${id}', '${JSON.stringify(data).replace(/'/g, "''")}'::jsonb);`;
  sql([
    put(SHELL_OWNER, ACCOUNTS_TABLE, `a-${BRETT}`, acct(BRETT, 'brett', 'owner', '2026-12-26T09:00:00Z')),
    put(SHELL_OWNER, ACCOUNTS_TABLE, `a-${SAM}`, acct(SAM, 'sam', 'user', '2026-12-26T10:00:00Z')),
    put(SHELL_OWNER, ACCOUNTS_TABLE, 'index', { ids: [BRETT, SAM] }),
    ...Array.from({ length: 30 }, (_, i) => put(BS, 'items', `p${i}`, { id: `p${i}`, title: `plan ${i}`, state: i === 0 ? 'building' : 'done', steps: [{ id: 's1', state: i === 0 ? 'running' : 'done' }] })),
    put(BS, 'state', 'queue', { order: ['p0'], running: 'p0' }),
    ...Array.from({ length: 40 }, (_, i) => put(BS, 'archive', `a${i}`, { id: `a${i}`, log: 'x'.repeat(30_000 + i) })),
    `INSERT INTO public.amberx_settings (owner, key, value) VALUES ('${SHELL_OWNER}', 'skin', '"soft-studio"'), ('${BS}', 'cap', '4');`,
    `INSERT INTO public.amberx_docs (owner, name, data) VALUES ('${SHELL_OWNER}', 'desktop.json', '{"tiles":["build-studio","users"]}');`,
    // what a user saved beside it, under the same ids
    `INSERT INTO "ax_plugins$amberx_shell".amberx_docs (owner, name, data, user_id) VALUES ('${SHELL_OWNER}', 'desktop.json', '{"tiles":["sam"]}', '${SAM}');`,
    `INSERT INTO "ax_plugins$build_studio".amberx_rows (owner, tbl, id, data, user_id) VALUES ('${BS}', 'items', 'p0', '{"of":"sam"}', '${SAM}');`,
  ].join('\n'));
  const before = j(`SELECT amberx_admin.fingerprint('console');`);
  const samBefore = j(`SELECT amberx_admin.fingerprint('${SAM}');`);
  const viewBefore = sql('SELECT md5(string_agg(owner || tbl || id || data::text || updated_at::text, \'\' ORDER BY owner, tbl, id)) FROM public.amberx_rows;');

  /* ---------------- look ---------------- */
  const looked = await run('check', '--to', 'live');
  check('check says it is not handed over, how much there is, and whose it would be; it changes nothing', looked.code === 0 && /not handed over\. 77 rows in 5 tables/.test(looked.out) && /the account of brett \(the one hub admin who has signed in here\)/.test(looked.out) && folders().length === 0 && sql('SELECT amberx_admin.owned() IS NULL;') === 't', looked.out);
  const wrong = await run('move', '--to', 'live', '--account', 'sam');
  const nobody = await run('move', '--to', 'live', '--account', 'nobody');
  check('a user\'s account, or nobody\'s, is refused before anything is backed up or stopped', wrong.code === 1 && /a user on axHub/.test(wrong.out) && nobody.code === 1 && folders().length === 0 && j(`SELECT amberx_admin.fingerprint('console');`).sum === before.sum);

  /* ---------------- a rehearsal that fails stops everything ---------------- */
  sql(`CREATE FUNCTION public.spoil() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id = 'p7' THEN NEW.data := '{"spoiled":true}'::jsonb; END IF; RETURN NEW; END $$; CREATE TRIGGER spoil BEFORE UPDATE ON "ax_plugins$build_studio".amberx_rows FOR EACH ROW EXECUTE FUNCTION public.spoil();`);
  const consoleWas = startedAt(CONSOLE);
  const spoiled = await run('move', '--to', 'live');
  check('a row that would change on the way is caught on the copy: nothing is handed over', spoiled.code === 1 && /the rehearsal failed\. The real database was not touched/.test(spoiled.out) && j(`SELECT amberx_admin.fingerprint('console');`).sum === before.sum && sql('SELECT amberx_admin.owned() IS NULL;') === 't', spoiled.out);
  check('and the console was never stopped for it', startedAt(CONSOLE) === consoleWas);
  check('the failed try left its backup and says why', folders().length === 1 && /^failed /.test(readFileSync(join(backups, folders()[0], 'rehearsal.txt'), 'utf8')) && /amberx_rows of "plugins\/build-studio" does not read the same/.test(readFileSync(join(backups, folders()[0], 'rehearsal.txt'), 'utf8')));
  sql(`DROP TRIGGER spoil ON "ax_plugins$build_studio".amberx_rows; DROP FUNCTION public.spoil();`);
  rmSync(join(backups, folders()[0]), { recursive: true });

  /* ---------------- a console that is still connected ---------------- */
  const held = spawn('docker', ['exec', '-e', `PGPASSWORD=${LOGIN_PW}`, DBC, 'psql', '-q', '-X', '-h', '127.0.0.1', '-U', LOGIN, '-d', DATABASE, '-c', 'SELECT pg_sleep(600)'], { stdio: 'ignore' });
  for (let i = 0; i < 100 && sql(`SELECT count(*) FROM pg_stat_activity WHERE usename = '${LOGIN}' AND datname = '${DATABASE}';`) === '0'; i++) sh(100);
  const connected = await run('move', '--to', 'live', '--stopped');
  check('told the console is stopped when it is not: Postgres refuses the hand-over and nothing changes', connected.code === 1 && /the console is connected/.test(connected.out) && /the database is as it was/.test(connected.out) && j(`SELECT amberx_admin.fingerprint('console');`).sum === before.sum && sql('SELECT amberx_admin.owned() IS NULL;') === 't', connected.out);
  sql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = '${LOGIN}';`);
  held.kill();
  for (let i = 0; i < 100 && sql(`SELECT count(*) FROM pg_stat_activity WHERE usename = '${LOGIN}' AND datname = '${DATABASE}';`) !== '0'; i++) sh(100);

  /* ---------------- the hand-over ---------------- */
  const moved = await run('move', '--to', 'live');
  const dir = join(backups, folders().at(-1) ?? 'none');
  check('the hand-over is done and says so', moved.code === 0 && /Done: 77 rows in 5 tables now belong to the owner account \(brett on axHub\)/.test(moved.out) && /Count and contents are the same as before; nothing is left under the console's id/.test(moved.out) && /The way back: node deploy\/devconsole-own\.mjs back --to live/.test(moved.out), moved.out);
  check('it used the backup and the rehearsal that had just passed for the refused try, and took no second one', /Using the backup and the rehearsal that passed a moment ago/.test(moved.out) && folders().length === 1);
  check('the backup: the whole database, the roles without a password, what was there, the rehearsal and the hand-over, for root only', ['database.dump', 'database-at-the-move.dump', 'roles.sql', 'README.txt', 'before.txt', 'rehearsal.txt', 'moved.txt'].every((f) => existsSync(join(dir, f))) && statSync(join(dir, 'database.dump')).size > 10_000 && (statSync(dir).mode & 0o077) === 0 && (statSync(join(dir, 'database.dump')).mode & 0o077) === 0 && !/PASSWORD/i.test(readFileSync(join(dir, 'roles.sql'), 'utf8')) && /^done /.test(readFileSync(join(dir, 'moved.txt'), 'utf8')));
  const rehearsal = readFileSync(join(dir, 'rehearsal.txt'), 'utf8');
  check('the rehearsal on the copy went through all of it: the hand-over, a second run and the way back', /^passed /.test(rehearsal) && /before: 77 rows in 5 tables/.test(rehearsal) && /after: the same 77 rows, and every table reads the same as before/.test(rehearsal) && /run a second time: nothing handed over, nothing changed/.test(rehearsal) && /the way back: the same 77 rows under the console's id again/.test(rehearsal) && !/FAILED|NOT THE SAME/.test(rehearsal), rehearsal);
  const after = j(`SELECT amberx_admin.fingerprint('${BRETT}');`);
  check('in the real database: Brett\'s account has the same count and contents, table by table', sameRows(before, after).ok && after.rows === 77 && j('SELECT amberx_admin.owned();').account === BRETT);
  check('nothing is left under the console\'s id, and what the user saved is the same to the byte', j(`SELECT amberx_admin.fingerprint('console');`).rows === 0 && j(`SELECT amberx_admin.fingerprint('${SAM}');`).sum === samBefore.sum);
  check('the views the pipeline\'s tools read show exactly the same rows', sql('SELECT md5(string_agg(owner || tbl || id || data::text || updated_at::text, \'\' ORDER BY owner, tbl, id)) FROM public.amberx_rows;') === viewBefore);
  check('the last backup was taken with the console stopped, right before the hand-over: it has every row, still under the console\'s id', statSync(join(dir, 'database-at-the-move.dump')).size > 10_000 && statSync(join(dir, 'database-at-the-move.dump')).mtimeMs >= statSync(join(dir, 'rehearsal.txt')).mtimeMs && statSync(join(dir, 'database-at-the-move.dump')).mtimeMs <= statSync(join(dir, 'moved.txt')).mtimeMs);
  check('the console was stopped for it and is running again', startedAt(CONSOLE) !== consoleWas && / true$/.test(startedAt(CONSOLE)) && /stopped for the hand-over/.test(moved.out) && /started again/.test(moved.out));
  check('no rehearsal container is left behind', !/devconsole-own-try/.test(docker(['ps', '-a', '--format', '{{.Names}}'])));

  /* ---------------- a build in progress carries on ---------------- */
  sql(`UPDATE public.amberx_rows SET data = jsonb_set(data, '{steps,0,state}', '"done"') WHERE owner = '${BS}' AND tbl = 'items' AND id = 'p0'; ${put(BS, 'runs', 'r1', { step: 's1' })}`);
  check('a build that was running: the pipeline\'s next writes land on the same rows, now the owner account\'s', j(`SELECT data FROM "ax_plugins$build_studio".amberx_rows WHERE user_id = '${BRETT}' AND tbl = 'items' AND id = 'p0';`).steps[0].state === 'done' && sql(`SELECT user_id FROM "ax_plugins$build_studio".amberx_rows WHERE tbl = 'runs';`) === BRETT && j(`SELECT amberx_admin.fingerprint('console');`).rows === 0 && j(`SELECT data FROM "ax_plugins$build_studio".amberx_rows WHERE user_id = '${SAM}' AND id = 'p0';`).of === 'sam');
  check('the console\'s own call, still saying console, reads and saves the same rows', j(`SELECT * FROM "ax_plugins$build_studio".amberx_do('rowGet', 'console', '${BS}', 'state', 'queue');`).data.running === 'p0' && sql(`SELECT count(*) FROM "ax_plugins$build_studio".amberx_do('rowPut', 'console', '${BS}', 'state', 'queue', '{"order":[],"running":null}');`) === '0' && sql(`SELECT user_id FROM "ax_plugins$build_studio".amberx_rows WHERE tbl = 'state' AND id = 'queue';`) === BRETT);

  /* ---------------- run again ---------------- */
  const startedBefore = startedAt(CONSOLE);
  const steady = j(`SELECT amberx_admin.fingerprint('${BRETT}');`);
  const again = await run('move', '--to', 'live');
  check('run again: it says everything is handed over, takes no backup, stops nothing and changes nothing', again.code === 0 && /everything already belongs to the owner account/.test(again.out) && /Nothing was changed/.test(again.out) && folders().length === 1 && startedAt(CONSOLE) === startedBefore && j(`SELECT amberx_admin.fingerprint('${BRETT}');`).sum === steady.sum);
  const prep = await run('prepare', '--to', 'live');
  check('and there is nothing to prepare', prep.code === 0 && /Nothing to prepare/.test(prep.out) && folders().length === 1);
  const other = await run('move', '--to', 'live', '--account', SAM);
  check('it is not handed to anybody else afterwards', other.code !== 0 || /already belongs/.test(other.out));
  const shown = await run('check', '--to', 'live');
  check('check says whose it is, since when and that nothing is under the console\'s id', shown.code === 0 && /everything belongs to the owner account \(brett on axHub\)/.test(shown.out) && /handed over then: 77 rows/.test(shown.out) && /Nothing is under the console's id/.test(shown.out), shown.out);

  /* ---------------- a row saved under the console's id afterwards ---------------- */
  sql(`INSERT INTO "ax_plugins$build_studio".amberx_rows (owner, tbl, id, data, user_id) VALUES ('${BS}', 'items', 'p-late', '{"late":true}', 'console');`);
  const waits = await run('check', '--to', 'live');
  check('a row saved under the console\'s id since is counted', /1 row\(s\) were saved under the console's id since/.test(waits.out));
  const backRefused = await run('back', '--to', 'live');
  check('the way back is not taken while such a row waits: it would be lost from view', backRefused.code === 1 && /run "move" first/.test(backRefused.out) && j('SELECT amberx_admin.owned();').account === BRETT, backRefused.out);
  const swept = await run('move', '--to', 'live');
  check('the next run sweeps it in, after a backup and a try on a copy of its own (the one from before the hand-over is not used again)', swept.code === 0 && /Done: 1 rows in 1 tables/.test(swept.out) && !/Using the backup/.test(swept.out) && /are swept into the owner account/.test(swept.out) && folders().length === 2 && j(`SELECT amberx_admin.fingerprint('console');`).rows === 0 && sql(`SELECT user_id FROM "ax_plugins$build_studio".amberx_rows WHERE id = 'p-late';`) === BRETT, swept.out);

  /* ---------------- the way back ---------------- */
  const owned = j(`SELECT amberx_admin.fingerprint('${BRETT}');`);
  const startedThen = startedAt(CONSOLE);
  const back = await run('back', '--to', 'live');
  const home = j(`SELECT amberx_admin.fingerprint('console');`);
  check('the way back: every row carries the console\'s id again, the same count and contents', back.code === 0 && /Count and contents are the same as before/.test(back.out) && sameRows(owned, home).ok && sql('SELECT amberx_admin.owned() IS NULL;') === 't' && j(`SELECT amberx_admin.fingerprint('${BRETT}');`).rows === 0, back.out);
  check('the console was stopped for it and started again, and the user\'s rows are still theirs', startedAt(CONSOLE) !== startedThen && / true$/.test(startedAt(CONSOLE)) && j(`SELECT amberx_admin.fingerprint('${SAM}');`).sum === samBefore.sum);
  const backAgain = await run('back', '--to', 'live');
  check('the way back run again changes nothing', backAgain.code === 0 && /nothing was handed over/.test(backAgain.out) && j(`SELECT amberx_admin.fingerprint('console');`).sum === home.sum);

  /* ---------------- nobody has signed in yet ---------------- */
  sql(`DELETE FROM public.amberx_rows WHERE owner = '${SHELL_OWNER}' AND tbl = '${ACCOUNTS_TABLE}';`);
  const fresh = await run('move', '--to', 'live', '--stopped');
  const made = j('SELECT amberx_admin.owned();');
  check('with no admin here yet the hand-over makes the owner account, for the first admin who signs in', fresh.code === 0 && /Done: \d+ rows/.test(fresh.out) && /^[0-9a-f-]{36}$/.test(made.account) && made.account !== BRETT && j(`SELECT amberx_admin.fingerprint('console');`).rows === 0, fresh.out);
  const freshCheck = await run('compare', '--to', 'live');
  check('and check says the first hub admin to sign in is given it', /no hub admin has signed in since: the first one is given it/.test(freshCheck.out));
  check('told the console was already stopped, the tool stopped and started nothing', !/stopped for the hand-over|started again/.test(fresh.out));

  /* ---------------- a database that is not set up for it ---------------- */
  sql(`UPDATE amberx_admin.meta SET value = to_jsonb(4) WHERE key = 'version';`);
  const old = await run('move', '--to', 'live');
  check('a database of the version before is left alone, and the tool says the installer sets it up', old.code === 3 && /is set up as version 4: the hand-over comes with version 5/.test(old.out) && /Nothing was changed/.test(old.out));
  check('no secret is ever printed', ![looked, moved, again, swept, back, fresh].some((r) => r.out.includes(LOGIN_PW) || /password|secret|token/i.test(r.out.replace(/the roles without passwords/g, ''))));
} finally {
  for (const c of [DBC, CONSOLE]) { try { docker(['rm', '-f', c]); } catch { /* never started */ } }
  rmSync(work, { recursive: true, force: true });
}

console.log(`devconsole-own: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
