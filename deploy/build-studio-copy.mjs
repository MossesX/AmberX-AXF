#!/usr/bin/env node
/**
 * Bringing Build Studio's store over to the new console (build-studio-handover@1), on the VPS: the backup, the copy,
 * the comparison and the timer that keeps the copy fresh until the switch. Run as root from a checkout of AmberX-AXF.
 *
 *   node deploy/build-studio-copy.mjs backup    [--to sandbox|live]   the old rows and the new console's rows, as they are now
 *   node deploy/build-studio-copy.mjs copy      [--to …]              a backup first, then one whole reading
 *   node deploy/build-studio-copy.mjs compare   [--to …]              every id, count and content, there against here
 *   node deploy/build-studio-copy.mjs tick      [--to …]              the timer's pass: a quick reading, said in one line
 *   node deploy/build-studio-copy.mjs install   [--to …]              /etc/cron.d/<console>-build-studio-copy, every 5 minutes
 *   node deploy/build-studio-copy.mjs uninstall [--to …]
 *   node deploy/build-studio-copy.mjs check     [--to …]              what it would use; changes nothing, shows no secret
 *
 * The Postgres server stays where it is (the data container's, `axf-data-db`). The old Build Studio's rows are in its
 * database `axfdata`, behind the data service; the new console's are in `amberx` (the sandbox's in `amberx_sandbox`),
 * in the plugin's own schema. The copy itself is the plugin's hand-over relay (`relay.ts` in the plugin's folder of
 * the new console, `RELAY` below): it reads the old rows through the data service and tells the new console through
 * its shell. This script only finds the two sides, backs up first, runs the relay, and counts the
 * rows in Postgres on both sides, so the comparison does not rest on the code that made the copy.
 *
 * The old rows are only ever read (GET to the data service, SELECT and pg_dump in Postgres). They are never changed
 * or deleted: they are the way back. After the switch (`relay.ts take`, by a person) only the new store is in use,
 * and the timer removes itself on its next pass.
 *
 * Sign-ins are read when a command runs and handed to the relay in its environment only: the wall secret from the
 * console's own state file (root only), the data service's token from the data container's env file for the old
 * console, the old console's token from its container. Nothing is printed, saved or put on a command line.
 *
 * Environment (names only): AXF_DATA_DB (axf-data-db), AXF_DATA_PG_ADMIN (axf), AXF_DATA_OLD_DB (axfdata),
 *   AXF_DATA_CONF (/root/hub/data/axf-data/conf), AXF_OLD_CONSOLE (axf-console), BUILD_STUDIO_COPY_BACKUPS
 *   (/root/hub/data/amberx-axf/backups), BUILD_STUDIO_COPY_CRON_DIR (/etc/cron.d), BUILD_STUDIO_COPY_LOG
 *   (/var/log/build-studio-copy.log), BUILD_STUDIO_COPY_STATE_DIR (the console's state folder: /etc/devconsole or
 *   /etc/devconsole-sandbox; the mark `build-studio-copy.done` is left there after the switch), BUILD_STUDIO_COPY_URL (the new console's address, when it is not its container),
 *   BUILD_STUDIO_COPY_WALL_FILE (the env file that holds its wall secret), BUILD_STUDIO_COPY_RELAY (the relay.ts to run),
 *   BUILD_STUDIO_COPY_DATA_URL / BUILD_STUDIO_COPY_OLD_URL (a rehearsal's stand-ins for the data service and the old
 *   console: taken only when they are on this machine, http://127.0.0.1:<port>)
 *
 * Roll back: node deploy/build-studio-copy.mjs uninstall   (the timer goes; rows stay as they are on both sides). The
 * copy in the new console is removed by restoring `new-before.sql.gz` of the backup, or left: while the old Build
 * Studio drives, the new one only shows it.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

export const TARGETS = Object.freeze({
  sandbox: Object.freeze({ name: 'devconsole-sandbox', db: 'amberx_sandbox', state: '/etc/devconsole-sandbox', copy: '/srv/devconsole-sandbox/repo' }),
  live: Object.freeze({ name: 'devconsole', db: 'amberx', state: '/etc/devconsole', copy: '' }),
});
/** The plugin's own schema in the new console's database (amberx-db@1: `ax_` + the owner, `/` as `$`, `-` as `_`). */
export const NEW_SCHEMA = 'ax_plugins$build_studio';
export const RELAY = 'apps/devconsole/plugins/build-studio/relay.ts'; // axf-not-plugin:build-studio (the new console's own plugin folder)
export const CRON_EVERY_MIN = 5;
/** Where the old pipeline keeps a fix library in a checkout (apps/console-web/plugins/pipeline-v1 → FIX_LIBRARY). The relay brings the one in the data service; these are files. */
export const FIX_LIBRARY_FILES = Object.freeze(['_claude/fix-library', '_claude/memory/docs/fix-library.md']);

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function targetOf(argv) {
  const i = argv.indexOf('--to');
  const id = i >= 0 ? String(argv[i + 1] ?? '') : 'sandbox';
  if (!Object.hasOwn(TARGETS, id)) throw new Error(`--to is sandbox or live, not "${id}"`);
  return { id, ...TARGETS[id] };
}

export const cronFile = (t, dir = '/etc/cron.d') => join(dir, `${t.name}-build-studio-copy`);
/** Left in the console's state folder once the new Build Studio drives: the copy is over, and the timer is not put back. */
export const doneFile = (t, stateDir = t.state) => join(stateDir, 'build-studio-copy.done');

/** The timer: one quick reading every few minutes, one at a time, removed by the tick itself after the switch. Pure. */
export function cronText(t, o) {
  return [
    `# Build Studio's store, kept fresh in the new console (${t.name}) until the switch. deploy/build-studio-copy.mjs; removes itself after the switch.`,
    'SHELL=/bin/sh',
    'PATH=/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    'HOME=/root',
    `*/${CRON_EVERY_MIN} * * * * root flock -n /run/${t.name}-build-studio-copy.lock timeout 900 ${o.node} ${o.script} tick --to ${t.id} >> ${o.log} 2>&1`,
    '',
  ].join('\n');
}

/** A `KEY=value` file's value (the first one; quotes taken off). Pure. */
export function envValue(text, key) {
  for (const line of String(text ?? '').split('\n')) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (m && m[1] === key) return m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return '';
}

/** The SQL that counts what the old Build Studio holds, one `name<TAB>number` a line. Tables that do not exist count 0. Pure. */
export const OLD_COUNTS_SQL = `
SELECT 'plans', count(*) FROM build_studio_items WHERE section = 'items';
SELECT 'plan ids twice', count(*) - count(DISTINCT id) FROM build_studio_items WHERE section = 'items';
SELECT 'steps', count(*) FROM build_studio_steps WHERE section = 'items';
SELECT 'archived rows', count(*) FROM build_studio_archive;
SELECT 'archived ids twice', count(*) - count(DISTINCT id) FROM build_studio_archive;
SELECT 'test runs', CASE WHEN to_regclass('build_studio_test_log') IS NULL THEN 0 ELSE (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM build_studio_test_log', false, true, '')))[1]::text::bigint END;
SELECT 'undo list', coalesce(jsonb_array_length(CASE WHEN jsonb_typeof(head->'undo') = 'array' THEN head->'undo' ELSE '[]'::jsonb END), 0) FROM store_heads WHERE ns = 'plugins' AND path = 'build-studio/store.json';
SELECT 'store revision', (head->>'rev')::bigint FROM store_heads WHERE ns = 'plugins' AND path = 'build-studio/store.json';
`;

/** The same, of the new console's rows: only what was read from the old one (`mirror`) is counted as a copy. Pure. */
export const newCountsSql = (schema = NEW_SCHEMA) => {
  const rows = `"${schema}".amberx_rows`;
  return `
SELECT 'plans', count(*) FROM ${rows} WHERE tbl = 'items' AND data->>'mirror' = 'true';
SELECT 'plan ids twice', count(*) - count(DISTINCT data->>'id') FROM ${rows} WHERE tbl = 'items';
SELECT 'steps', coalesce(sum(jsonb_array_length(CASE WHEN jsonb_typeof(data->'steps') = 'array' THEN data->'steps' ELSE '[]'::jsonb END)), 0) FROM ${rows} WHERE tbl = 'items' AND data->>'mirror' = 'true';
SELECT 'archived rows', count(*) FROM ${rows} WHERE tbl = 'archive' AND data->>'mirror' = 'true';
SELECT 'archived ids twice', count(*) - count(DISTINCT data->>'id') FROM ${rows} WHERE tbl = 'archive';
SELECT 'test runs', count(*) FROM ${rows} WHERE tbl = 'test-log';
SELECT 'undo list', coalesce((SELECT jsonb_array_length(data->'value') FROM ${rows} WHERE tbl = 'state' AND id = 'k-undo' AND jsonb_typeof(data->'value') = 'array'), 0);
SELECT 'plans made here', count(*) FROM ${rows} WHERE tbl = 'items' AND coalesce(data->>'mirror', '') <> 'true';
SELECT 'rows that are not an object', count(*) FROM ${rows} WHERE jsonb_typeof(data) <> 'object';
SELECT 'rows that use the owner field', count(*) FROM ${rows} WHERE data ? 'owner';
SELECT 'a write cut off', count(*) FROM ${rows} WHERE tbl = 'state' AND id = 'journal';
SELECT 'pieces left lying', count(*) FROM ${rows} WHERE tbl = 'state' AND id = 'k-inbox';
`;
};

/** `name<TAB>number` lines as an object. Pure. */
export function parseCounts(text) {
  const out = {};
  for (const line of String(text ?? '').split('\n')) {
    const i = line.lastIndexOf('\t');
    if (i > 0 && /^-?\d+$/.test(line.slice(i + 1).trim())) out[line.slice(0, i).trim()] = Number(line.slice(i + 1));
  }
  return out;
}

/** What must be the same on both sides, and what must be nothing. */
export const SAME = Object.freeze(['plans', 'steps', 'archived rows', 'test runs', 'undo list']);
export const NONE_OLD = Object.freeze(['plan ids twice', 'archived ids twice']);
export const NONE_NEW = Object.freeze(['plan ids twice', 'archived ids twice', 'rows that are not an object', 'rows that use the owner field', 'a write cut off', 'pieces left lying']);

/** The rows counted in Postgres on both sides, as lines to show; `ok` false when a count differs or something is there twice. Pure. */
export function countLines(there, here) {
  const lines = [];
  for (const k of SAME) lines.push({ what: k, there: there[k] ?? 0, here: here[k] ?? 0, same: (there[k] ?? 0) === (here[k] ?? 0) });
  for (const k of NONE_OLD) lines.push({ what: `${k} (old)`, there: there[k] ?? 0, here: 0, same: (there[k] ?? 0) === 0 });
  for (const k of NONE_NEW) lines.push({ what: `${k} (new)`, there: 0, here: here[k] ?? 0, same: (here[k] ?? 0) === 0 });
  return { ok: lines.every((l) => l.same), lines, madeHere: here['plans made here'] ?? 0, revision: there['store revision'] ?? 0 };
}

/* ================================================================== the VPS */

function vps(env = process.env) {
  const db = env.AXF_DATA_DB || 'axf-data-db';
  const admin = env.AXF_DATA_PG_ADMIN || 'axf';
  const oldDb = env.AXF_DATA_OLD_DB || 'axfdata';
  const conf = env.AXF_DATA_CONF || '/root/hub/data/axf-data/conf';
  const oldConsole = env.AXF_OLD_CONSOLE || 'axf-console';
  const docker = (args, o = {}) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 512 * 1024 * 1024, ...o });
  const psql = (database, sql) => docker(['exec', '-i', db, 'psql', '-q', '-X', '-At', '-F', '\t', '--set', 'ON_ERROR_STOP=1', '-U', admin, '-d', database], { input: sql });
  const dump = (database, args) => docker(['exec', db, 'pg_dump', '-U', admin, '-d', database, '--no-owner', ...args], { encoding: 'buffer' });
  const ipOf = (container, net = 'axf-data') => { try { return docker(['inspect', container, '--format', `{{with index .NetworkSettings.Networks "${net}"}}{{.IPAddress}}{{end}}`]).trim(); } catch { return ''; } };
  const file = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
  return { db, admin, oldDb, conf, oldConsole, docker, psql, dump, ipOf, file };
}

/** Where both sides are, and the relay's environment. The secrets stay in the returned `env` (never logged). */
export function sides(t, env = process.env) {
  const v = vps(env);
  const wallFile = env.BUILD_STUDIO_COPY_WALL_FILE || join(t.state, 'env');
  const wall = envValue(v.file(wallFile), 'AMBERX_WALL_SECRET');
  const port = envValue(v.file(join(t.state, 'env')), 'PORT') || '7310';
  const ip = env.BUILD_STUDIO_COPY_URL ? '' : v.ipOf(t.name);
  const to = env.BUILD_STUDIO_COPY_URL || (ip ? `http://${ip}:${port}` : '');
  // a rehearsal names stand-ins for the old side (a copy of the data service and of the old console, on this machine)
  const standIn = (u) => (/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(String(u ?? '')) ? String(u) : '');
  const dataStand = standIn(env.BUILD_STUDIO_COPY_DATA_URL);
  const oldStand = standIn(env.BUILD_STUDIO_COPY_OLD_URL);
  const dataUrl = dataStand || envValue(v.file(join(v.conf, 'env', 'host.env')), 'AXF_DATA_URL');
  const dataToken = dataStand ? 'stand-in' : envValue(v.file(join(v.conf, 'env', 'console.env')), 'AXF_DATA_TOKEN');
  // BUILD_STUDIO_COPY_NEW_ONLY: only the new console is looked for (the switch's look with nothing asked)
  const newOnly = env.BUILD_STUDIO_COPY_NEW_ONLY === '1';
  const oldIp = oldStand || newOnly ? '' : v.ipOf(v.oldConsole);
  let oldToken = oldStand ? 'stand-in' : '';
  if (!oldStand && !newOnly) try { oldToken = v.docker(['exec', v.oldConsole, 'printenv', 'AXF_TOKEN']).trim(); } catch { /* the old console is stopped: its pipeline reads as unknown */ }
  const from = oldStand || (oldIp && oldToken ? `http://${oldIp}:7090` : '');
  const relayDir = [dirname(env.BUILD_STUDIO_COPY_RELAY || ''), t.copy, HERE].filter(Boolean).find((d) => existsSync(env.BUILD_STUDIO_COPY_RELAY && d === dirname(env.BUILD_STUDIO_COPY_RELAY) ? env.BUILD_STUDIO_COPY_RELAY : join(d, RELAY)));
  const relay = env.BUILD_STUDIO_COPY_RELAY && existsSync(env.BUILD_STUDIO_COPY_RELAY) ? env.BUILD_STUDIO_COPY_RELAY : relayDir ? join(relayDir, RELAY) : '';
  const problems = [
    to ? '' : `the new console (${t.name}) is not running, and no address was given`,
    wall ? '' : `no wall secret in ${wallFile}`,
    dataUrl ? '' : `no data service address in ${join(v.conf, 'env', 'host.env')}`,
    dataToken ? '' : `no data service token in ${join(v.conf, 'env', 'console.env')}`,
    relay ? '' : `no ${RELAY} in a checkout here`,
  ].filter(Boolean);
  return {
    v, to, from, dataUrl, relay, problems,
    env: { BUILD_STUDIO_TO_WALL: wall, BUILD_STUDIO_DATA_AUTH: dataToken ? `Bearer ${dataToken}` : '', BUILD_STUDIO_FROM_AUTH: oldToken ? `Bearer ${oldToken}` : '' },
  };
}

/** Run the relay. Its lines go to `log`; returns its exit code. */
export function relay(s, verb, extra, log) {
  const args = ['-y', 'tsx', s.relay, verb, '--from-data', s.dataUrl, ...(s.from ? ['--from', s.from] : []), '--to', s.to, '--as', 'build-studio-copy', '--by', 'build-studio-copy', ...extra];
  const r = spawnSync('npx', args, { encoding: 'utf8', env: { ...process.env, ...s.env }, maxBuffer: 64 * 1024 * 1024, timeout: 45 * 60 * 1000 });
  for (const line of `${r.stdout ?? ''}${r.stderr ?? ''}`.split('\n')) if (line.trim()) log(line);
  return r.status ?? 1;
}

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

/** The old rows and the new console's rows as they are now, in a folder of their own. Reads only. */
export function backup(t, env = process.env, log = console.log) {
  const v = vps(env);
  const root = env.BUILD_STUDIO_COPY_BACKUPS || '/root/hub/data/amberx-axf/backups';
  const dir = join(root, `build-studio-copy-${t.id}-${stamp()}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tables = v.psql(v.oldDb, "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'build_studio_%' ORDER BY 1;\n").split('\n').filter(Boolean);
  const put = (name, bytes) => { writeFileSync(join(dir, name), gzipSync(bytes), { mode: 0o600 }); return bytes.length; };
  const old = put('old-build-studio-tables.sql.gz', v.dump(v.oldDb, tables.flatMap((x) => ['-t', x])));
  const head = put('old-store-head.jsonl.gz', Buffer.from(v.psql(v.oldDb, "SELECT row_to_json(h)::text FROM store_heads h WHERE ns = 'plugins' AND (path LIKE 'build-studio/%' OR path LIKE 'pipeline-v1/fix-library/%');\n")));
  const recs = put('old-records.jsonl.gz', Buffer.from(v.psql(v.oldDb, "SELECT row_to_json(r)::text FROM records r WHERE ns = 'plugins' AND (path LIKE 'build-studio/%' OR path LIKE 'pipeline-v1/fix-library/%');\n")));
  let before = 0;
  try { before = put('new-before.sql.gz', v.dump(t.db, ['-n', NEW_SCHEMA])); } catch { log(`the new console's database (${t.db}) has no Build Studio rows yet: nothing of it to back up`); }
  writeFileSync(join(dir, 'README.txt'), [
    `Build Studio's store before it was copied to the new console (${t.name}, database ${t.db}). ${new Date().toISOString()}`,
    `old-build-studio-tables.sql.gz   pg_dump of ${tables.join(', ')} in ${v.oldDb} (restore: gunzip -c … | docker exec -i ${v.db} psql -U ${v.admin} -d <a scratch database>)`,
    'old-store-head.jsonl.gz          the store document\'s head (the brake, the undo list, the app list) as the data service keeps it',
    'old-records.jsonl.gz             any Build Studio record kept outside its tables (test runs before they had a table, the fix library)',
    `new-before.sql.gz                the new console's Build Studio schema before the copy (restore: gunzip -c … | docker exec -i ${v.db} psql -U ${v.admin} -d ${t.db})`,
    '',
  ].join('\n'), { mode: 0o600 });
  log(`backed up to ${dir}: the old tables (${tables.length}: ${old} bytes), the store's head (${head}), other records (${recs}), the new console's rows before (${before})`);
  return dir;
}

/** The rows counted in Postgres on both sides. */
export function counted(t, env = process.env) {
  const v = vps(env);
  const there = parseCounts(v.psql(v.oldDb, OLD_COUNTS_SQL));
  let here = {};
  try { here = parseCounts(v.psql(t.db, newCountsSql())); } catch { /* no schema yet: every count is 0 */ }
  return countLines(there, here);
}

const fixFiles = (dirs) => dirs.flatMap((d) => FIX_LIBRARY_FILES.map((p) => join(d, p))).filter((p) => existsSync(p) && (!p.endsWith('fix-library') || readdirSync(p).length > 0));

export async function main(argv, env = process.env, log = console.log) {
  const [verb = '', ...rest] = argv;
  if (!['backup', 'copy', 'compare', 'tick', 'install', 'uninstall', 'check'].includes(verb)) {
    log('build-studio-copy.mjs backup | copy | compare | tick | install | uninstall | check   [--to sandbox|live]');
    return verb ? 2 : 0;
  }
  const t = targetOf(rest);
  const cronDir = env.BUILD_STUDIO_COPY_CRON_DIR || '/etc/cron.d';
  const say = (line) => log(verb === 'tick' ? `${new Date().toISOString()} [${t.id}] ${line}` : line);

  const done = doneFile(t, env.BUILD_STUDIO_COPY_STATE_DIR || t.state);
  if (verb === 'install') {
    if (existsSync(done)) { rmSync(cronFile(t, cronDir), { force: true }); say(`the switch was made (${done}): only the new store is in use, so no timer is installed`); return 0; }
    const text = cronText(t, { node: process.execPath, script: join(HERE, 'deploy/build-studio-copy.mjs'), log: env.BUILD_STUDIO_COPY_LOG || '/var/log/build-studio-copy.log' });
    writeFileSync(cronFile(t, cronDir), text, { mode: 0o644 });
    say(`the timer is in ${cronFile(t, cronDir)}: a reading every ${CRON_EVERY_MIN} minutes until the switch`);
    return 0;
  }
  if (verb === 'uninstall') { rmSync(cronFile(t, cronDir), { force: true }); say(`the timer is removed (${cronFile(t, cronDir)}); the rows stay as they are`); return 0; }
  if (verb === 'backup') { backup(t, env, say); return 0; }

  const s = sides(t, env);
  if (verb === 'check') {
    say(`the new console: ${s.to || 'not found'} (${t.name}, database ${t.db}); the old rows: ${s.dataUrl || 'not found'} (database ${s.v.oldDb}); the old console: ${s.from || 'not answering (its pipeline reads as unknown)'}; the relay: ${s.relay || 'not found'}`);
    for (const p of s.problems) say(`cannot run: ${p}`);
    return s.problems.length ? 1 : 0;
  }
  if (s.problems.length) { for (const p of s.problems) say(`not run: ${p}`); return 1; }

  if (verb === 'tick') {
    // after the switch there is one store in use, the new one: the timer goes
    const lines = [];
    const code = relay(s, 'watch', ['--rounds', '1', '--quick'], (l) => lines.push(l));
    for (const l of lines) say(l);
    if (lines.some((l) => /drives the builds now: the copy is over/.test(l))) {
      rmSync(cronFile(t, cronDir), { force: true });
      try { writeFileSync(done, `${new Date().toISOString()} the new Build Studio drives: the copy from the old store is over\n`, { mode: 0o644 }); } catch { /* no state folder here: the next install asks the console again through its tick */ }
      say('the timer removed itself: only the new store is in use');
    }
    return code;
  }

  if (verb === 'copy') {
    backup(t, env, say);
    const code = relay(s, 'sync', [], say);
    if (code !== 0) return code;
  }
  // compare (also after a copy): the relay reads every row back and compares its content; then Postgres is counted
  const before = s.v.psql(s.v.oldDb, "SELECT count(*) || ':' || coalesce(md5(string_agg(id || md5(extra::text), '' ORDER BY id)), '') FROM build_studio_archive;\n").trim();
  const code = relay(s, 'compare', [], say);
  const after = s.v.psql(s.v.oldDb, "SELECT count(*) || ':' || coalesce(md5(string_agg(id || md5(extra::text), '' ORDER BY id)), '') FROM build_studio_archive;\n").trim();
  const c = counted(t, env);
  say('Counted in Postgres (not through the code that made the copy):');
  for (const l of c.lines) say(`${l.same ? 'same  ' : 'DIFFER'}  ${l.what}: ${l.there} there, ${l.here} here`);
  say(`${before === after ? 'same  ' : 'CHANGED'}  the old archive's rows before and after the reading (${before.split(':')[0]} rows, one mark of all of them)${before === after ? ': not touched' : ': they changed while it ran (somebody archived or deleted there); run it again'}`);
  if (c.madeHere) say(`${c.madeHere} plan${c.madeHere === 1 ? '' : 's'} made in the new console ${c.madeHere === 1 ? 'is' : 'are'} its own and not part of the copy`);
  const files = fixFiles([HERE, '/opt/axf']);
  if (files.length) say(`DIFFER  fix library files in a checkout that the copy does not bring: ${[...new Set(files)].join(', ')}`);
  else say('same    fix library files in a checkout: none (the old pipeline keeps no fix library on this machine)');
  const ok = code === 0 && c.ok && !files.length;
  say(ok ? `Nothing lost, nothing twice (the old store was at revision ${c.revision}).` : 'Not the same yet: see the lines above. A plan or a step that moved while it ran shows here; run it again.');
  return ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`failed: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; });
}
