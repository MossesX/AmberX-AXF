#!/usr/bin/env node
/**
 * deploy/build-studio-copy.mjs: the parts that decide (which console, the timer's line, what is counted and what must
 * be the same). Nothing here reaches Docker, Postgres or a console; the copy itself is tested with the plugin
 * (its store.test.ts, in the plugin's folder of the new console) and was run on the VPS against the real store.
 *
 *   node deploy/build-studio-copy.test.mjs
 */
import { mkdtempSync, readFileSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CRON_EVERY_MIN, NEW_SCHEMA, NONE_NEW, OLD_COUNTS_SQL, SAME, TARGETS, countLines, cronFile, cronText, doneFile, envValue, main, newCountsSql, parseCounts, targetOf } from './build-studio-copy.mjs';

let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => { if (ok) passed++; else { failed++; console.log(`  ✗ ${name}${detail ? `: ${detail}` : ''}`); } };

// which console
check('the sandbox is the default, and it has its own database', targetOf([]).id === 'sandbox' && targetOf([]).db === 'amberx_sandbox' && targetOf(['--to', 'live']).db === 'amberx' && TARGETS.live.name === 'devconsole');
let refused = '';
try { targetOf(['--to', 'axf-console']); } catch (e) { refused = e.message; }
check('any other console is refused: nothing is ever copied into the old one', /sandbox or live/.test(refused), refused);

// the timer
const line = cronText(targetOf(['--to', 'live']), { node: '/usr/bin/node', script: '/opt/axf/deploy/build-studio-copy.mjs', log: '/var/log/x.log' });
check('the timer is one quick reading at a time, every few minutes, as root', line.includes(`*/${CRON_EVERY_MIN} * * * * root flock -n /run/devconsole-build-studio-copy.lock timeout 900 /usr/bin/node /opt/axf/deploy/build-studio-copy.mjs tick --to live >> /var/log/x.log 2>&1`) && line.includes('HOME=/root') && line.endsWith('\n'), line);
check('the timer names no secret and nothing of the old console', !/token|secret|bearer|axf-console/i.test(line));

// a sign-in is read from a file, never from the command line
check('a value is read from an env file, quotes off, the first one', envValue('# x\nA=1\nAMBERX_WALL_SECRET="abc=def"\nAMBERX_WALL_SECRET=other\n', 'AMBERX_WALL_SECRET') === 'abc=def' && envValue('A=1', 'B') === '');

// what is counted, and what "the same" means
check('the old side is only ever read', !/\b(insert|update|delete|drop|alter|truncate|create)\b/i.test(OLD_COUNTS_SQL));
check('the new side is counted in the plugin\'s own schema, and only read', newCountsSql().includes(`"${NEW_SCHEMA}".amberx_rows`) && !/\b(insert|update|delete|drop|alter|truncate|create)\b/i.test(newCountsSql()));
check('every row is checked to be an object with the owner field free, so a user id can be added to each', NONE_NEW.includes('rows that are not an object') && NONE_NEW.includes('rows that use the owner field') && newCountsSql().includes("data ? 'owner'"));
const there = parseCounts('plans\t31\nplan ids twice\t0\nsteps\t185\narchived rows\t2002\narchived ids twice\t0\ntest runs\t0\nundo list\t1\nstore revision\t2425\n');
const here = parseCounts('plans\t31\nplan ids twice\t0\nsteps\t185\narchived rows\t2002\narchived ids twice\t0\ntest runs\t0\nundo list\t1\nplans made here\t2\nrows that are not an object\t0\nrows that use the owner field\t0\na write cut off\t0\npieces left lying\t0\n');
const same = countLines(there, here);
check('the same counts on both sides read as the same', same.ok && same.lines.length === SAME.length + 2 + NONE_NEW.length && same.madeHere === 2 && same.revision === 2425, JSON.stringify(same));
check('one row lost is said', !countLines(there, { ...here, 'archived rows': 2001 }).ok && countLines(there, { ...here, 'archived rows': 2001 }).lines.find((l) => l.what === 'archived rows').same === false);
check('one step lost is said', !countLines(there, { ...here, steps: 184 }).ok);
check('an id there twice is said, on either side', !countLines({ ...there, 'archived ids twice': 1 }, here).ok && !countLines(there, { ...here, 'plan ids twice': 1 }).ok);
check('a write cut off, a piece left lying or a used owner field is said', !countLines(there, { ...here, 'a write cut off': 1 }).ok && !countLines(there, { ...here, 'pieces left lying': 1 }).ok && !countLines(there, { ...here, 'rows that use the owner field': 3 }).ok);
check('a new console with no rows yet differs from an old one with rows', !countLines(there, {}).ok);

// the timer is installed, and not put back once the switch was made
const dir = mkdtempSync(join(tmpdir(), 'bs-copy-test-'));
try {
  const env = { BUILD_STUDIO_COPY_CRON_DIR: dir, BUILD_STUDIO_COPY_STATE_DIR: dir, BUILD_STUDIO_COPY_LOG: join(dir, 'log') };
  const t = targetOf(['--to', 'sandbox']);
  const said = [];
  check('install writes the timer', (await main(['install', '--to', 'sandbox'], env, (l) => said.push(l))) === 0 && readFileSync(cronFile(t, dir), 'utf8').includes('tick --to sandbox'));
  check('uninstall removes it and says the rows stay', (await main(['uninstall', '--to', 'sandbox'], env, (l) => said.push(l))) === 0 && !existsSync(cronFile(t, dir)) && /rows stay/.test(said.at(-1)));
  writeFileSync(cronFile(t, dir), 'old line\n');
  writeFileSync(doneFile(t, dir), 'switched\n');
  check('after the switch an install removes the timer instead of putting it back', (await main(['install', '--to', 'sandbox'], env, (l) => said.push(l))) === 0 && !existsSync(cronFile(t, dir)) && /only the new store is in use/.test(said.at(-1)), said.at(-1));
  check('an unknown command changes nothing and says how', (await main(['wipe'], env, (l) => said.push(l))) === 2 && /backup \| copy \| compare/.test(said.at(-1)));
} finally { rmSync(dir, { recursive: true, force: true }); }

console.log(`build-studio-copy: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
