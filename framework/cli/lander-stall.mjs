#!/usr/bin/env node
/**
 * lander-stall — the CLI view of lander stalls: a build whose lander pass prints the same line pass after pass with no
 * change (build lander-loops-main-not-merged-build-yet, Dec 5 2026: X Gallery's lander logged "main is not merged into
 * the build yet" every minute for twelve minutes after a failed fetch, kept the active place, and all six agent slots
 * sat free).
 *
 * The lander records a row per build each pass; the watchdog acts on a row that turned `stalled` and alerts the phone.
 * This file is the CLI parity of that record: read it, list it, clear it by hand.
 *
 *   node framework/cli/lander-stall.mjs status [build] [--json]   one build's row, or every stalled build
 *   … list [--all] [--json]                                       every row still open (--all: cleared ones too)
 *   … clear <build> [--by <who>] [--json]                         mark the stall cleared (the row stays, for history)
 *
 * Exit codes: 0 = no stall (for `status`: that build, or no build at all), 4 = a build is stalled, 2 = usage, 1 = error.
 * `list` exits 4 too when any listed row is stalled; `clear` exits 0 once the row is cleared.
 *
 * Rows: data-store namespace `lander/stalls`, one record per build (`lander/stalls/<build>.json`), read and written
 * only through framework/core/data-files.mjs, never as plain JSON files:
 *   { build, line, passes, since, lastSeenAt, state, action, alertedAt, clearedBy, clearedAt }
 *     line        the repeated lander line            passes      how many passes in a row printed it unchanged
 *     since       when the line first appeared        lastSeenAt  the last pass that printed it
 *     state       watching | stalled | cleared        action      what the watchdog did about it (null: nothing yet)
 *     alertedAt   when the phone was alerted          clearedBy / clearedAt   who cleared it and when
 *
 * Environment:
 *   AXF_LANDER_STALLS_DIR   the folder of rows (tests). Else <projects>/amberx-axf/_data/lander/stalls
 *   AXF_ACTOR               who clears, when --by is not given (default the OS user, else `cli`)
 */
import { join, resolve } from 'node:path';
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import * as DF from '../core/data-files.mjs';

export const NAMESPACE = 'lander/stalls';
export const STATES = ['watching', 'stalled', 'cleared'];
export const FIELDS = ['build', 'line', 'passes', 'since', 'lastSeenAt', 'state', 'action', 'alertedAt', 'clearedBy', 'clearedAt'];
export const EXIT_STALLED = 4;
const BUILD_ID = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,74}$/;
const USAGE = 'usage: lander-stall.mjs status [build] | list [--all] | clear <build> [--by <who>]  [--json]';

const str = (v, max = 500) => (typeof v === 'string' && v ? v.slice(0, max) : null);
const usage = (msg) => Object.assign(new Error(msg), { code: 2 });

/** The folder that holds one row per build (see Environment). */
export function stallsDir(env = process.env) {
  if (env.AXF_LANDER_STALLS_DIR) return resolve(env.AXF_LANDER_STALLS_DIR);
  return join(DF.roots(env).projects, 'amberx-axf', '_data', ...NAMESPACE.split('/'));
}
function rowFile(build, env) {
  if (!BUILD_ID.test(String(build || ''))) throw usage(`not a build id: ${String(build).slice(0, 80)}`);
  return join(stallsDir(env), `${build}.json`);
}

/** A stored row → the row shape, every field present (unknown fields dropped, bad values nulled). */
export function norm(doc, build = null) {
  const d = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
  const passes = Number(d.passes);
  return {
    build: str(d.build, 200) || build,
    line: str(d.line, 1000),
    passes: Number.isFinite(passes) && passes > 0 ? Math.floor(passes) : 0,
    since: str(d.since, 40),
    lastSeenAt: str(d.lastSeenAt, 40),
    state: STATES.includes(d.state) ? d.state : 'watching',
    action: str(d.action, 300),
    alertedAt: str(d.alertedAt, 40),
    clearedBy: str(d.clearedBy, 80),
    clearedAt: str(d.clearedAt, 40),
  };
}
export const isStalled = (row) => row?.state === 'stalled';

/** One build's row, or null when the lander never recorded one. */
export async function readStall(build, { env = process.env } = {}) {
  const doc = await DF.readJson(rowFile(build, env), null);
  return doc ? norm(doc, build) : null;
}

/** Every row, newest first. `all: false` leaves out cleared rows. */
export async function listStalls({ env = process.env, all = false } = {}) {
  const names = DF.listSync(stallsDir(env)).filter((n) => n.endsWith('.json'));
  const rows = [];
  for (const n of names) {
    const build = n.slice(0, -5);
    if (!BUILD_ID.test(build)) continue;
    const row = await readStall(build, { env });
    if (row && (all || row.state !== 'cleared')) rows.push(row);
  }
  return rows.sort((a, b) => String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || '')));
}

/** Mark a build's stall cleared by hand. → { row, changed }; a build with no row is an error. */
export async function clearStall(build, { env = process.env, by, now = new Date() } = {}) {
  const who = str(by, 80) || str(env.AXF_ACTOR, 80) || (() => { try { return userInfo().username; } catch { return null; } })() || 'cli';
  const out = { row: null, changed: false };
  await DF.updateJson(rowFile(build, env), (doc) => {
    if (!doc) return undefined;
    const row = norm(doc, build);
    if (row.state === 'cleared') { out.row = row; return undefined; }
    Object.assign(out, { row: { ...row, state: 'cleared', clearedBy: who, clearedAt: now.toISOString() }, changed: true });
    return out.row;
  }, null);
  if (!out.row) throw Object.assign(new Error(`${build}: no stall on record`), { code: 1 });
  return out;
}

const ago = (iso) => {
  const t = Date.parse(iso || ''); if (!Number.isFinite(t)) return '?';
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
};
const lineOf = (r) => `${r.build}: ${r.state}, ${r.passes} pass(es) since ${ago(r.since)} ago, last ${ago(r.lastSeenAt)} ago`
  + `${r.action ? `, action: ${r.action}` : ''}${r.alertedAt ? ', phone alerted' : ''}`
  + `${r.state === 'cleared' ? ` (cleared by ${r.clearedBy || '?'})` : ''}\n    "${r.line || ''}"`;

export async function main(argv, { env = process.env, log = console.log } = {}) {
  const json = argv.includes('--json');
  const all = argv.includes('--all');
  const byAt = argv.indexOf('--by');
  const by = byAt >= 0 ? argv[byAt + 1] : undefined;
  const pos = argv.filter((a, i) => !a.startsWith('--') && !(byAt >= 0 && i === byAt + 1));
  const [cmd, a1] = pos;
  const say = (obj, text) => log(json ? JSON.stringify(obj) : text);

  switch (cmd) {
    case 'status': {
      if (a1) {
        const row = await readStall(a1, { env });
        const stalled = isStalled(row);
        say({ ok: true, build: a1, stalled, row }, row ? lineOf(row) : `${a1}: no stall on record`);
        return stalled ? EXIT_STALLED : 0;
      }
      const rows = (await listStalls({ env })).filter(isStalled);
      say({ ok: true, stalled: rows.length > 0, rows }, rows.length ? rows.map(lineOf).join('\n') : 'no build is stalled');
      return rows.length ? EXIT_STALLED : 0;
    }
    case 'list': {
      const rows = await listStalls({ env, all });
      const stalled = rows.some(isStalled);
      say({ ok: true, stalled, rows }, rows.length ? rows.map(lineOf).join('\n') : 'no stall rows');
      return stalled ? EXIT_STALLED : 0;
    }
    case 'clear': {
      if (!a1) throw usage('clear <build> [--by <who>]');
      const r = await clearStall(a1, { env, by });
      say({ ok: true, build: a1, changed: r.changed, row: r.row }, r.changed ? `${a1}: stall cleared by ${r.row.clearedBy}` : `${a1}: already cleared`);
      return 0;
    }
    default: throw usage(USAGE);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const json = process.argv.includes('--json');
  main(process.argv.slice(2))
    .then(async (code) => { await DF.flush(); process.exitCode = code; })
    .catch((e) => {
      if (json) console.log(JSON.stringify({ ok: false, error: String(e.message).slice(0, 300) }));
      console.error(`lander-stall: ${e.message}`);
      process.exitCode = e.code === 2 ? 2 : 1;
    });
}
