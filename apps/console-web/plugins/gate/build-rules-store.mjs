#!/usr/bin/env node
/**
 * The build rules store on axf-data (build-rules@1 through data-store@1, framework/spec/BUILD-RULES.md → Store).
 *
 * The store document (build-rules-store@1) is the key `plugins/gate/build-rules/store.json`: axf-data keeps it as one
 * Postgres row per rule (table `build_rules`, in tab order; rev, at, updatedBy and seededFrom in `store_heads`). The
 * engine (framework/core/build-rules.mjs) reads and writes it through framework/core/data-files.mjs, so the tab, REST,
 * MCP, the CLI, the dispatcher and the gate all follow the mode of that key without a change of their own:
 *
 *   local     the file only (what every caller did before)
 *   shadow    the file first, then the same document on axf-data; a failed mirror is a drift line, never an error
 *   cutover   axf-data only (`node framework/cli/data-mode.mjs cutover plugins/gate`, after the checks it runs itself)
 *
 *   node apps/console-web/plugins/gate/build-rules-store.mjs [status] [--json]   file, key, mode, rules here and on axf-data
 *   node apps/console-web/plugins/gate/build-rules-store.mjs plan                data-migrate's dry run for the namespace
 *   node apps/console-web/plugins/gate/build-rules-store.mjs copy                data-migrate apply: backup, copy, verify
 *   node apps/console-web/plugins/gate/build-rules-store.mjs verify              source against axf-data, nothing copied
 *   Exit 0 ok (status: the copy on axf-data matches, or the store is not mapped here) · 1 differs or failed · 2 usage.
 *
 * Nothing here changes a mode: moving the namespace to shadow or cutover stays with data-mode.mjs.
 */
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as BR from '../../../../framework/core/build-rules.mjs';
import * as files from '../../../../framework/core/data-files.mjs';

const ROOT = fileURLToPath(new URL('../../../..', import.meta.url));

export const STATUS_FRAME = 'build-rules-store-status@1';
/** The migration unit (what data-migrate and data-mode take) and the store document's key in it. */
export const NAMESPACE = 'plugins/gate';
export const STORE_KEY = `${NAMESPACE}/build-rules/store.json`;
/** The Postgres table axf-data keeps the document in: one row per rule. */
export const TABLE = 'build_rules';

/** The store file of a folder (default: the folder the engine decides). */
export const storePath = (dir = BR.storeDir()) => BR.storeFiles(dir).store;

const ruleIds = (doc) => (Array.isArray(doc?.rules) ? doc.rules.map((r) => r?.id) : []);
/** Two store documents hold the same content (key order and layout aside), the way data-migrate compares records. */
export const sameStore = (a, b) => !!a && !!b && files.canonical(a) === files.canonical(b);

/**
 * Where the store is and whether axf-data has the same document.
 * → build-rules-store-status@1 { path, key, mapped, mode, source, rev, rules, remote: { asked, reachable, forbidden, present, rev, rules, same, error }, ok, next }
 * `call` is the data-store@1 call (default data-files callSync); a store the path map does not map is never asked.
 */
export function status({ dir = BR.storeDir(), env = process.env, call = files.callSync } = {}) {
  const path = storePath(dir);
  const key = files.keyFor(path, env);
  const mapped = key === STORE_KEY;
  const mode = mapped ? files.modeOf(key, env) : 'local';
  const l = BR.load({ dir });
  const source = l.seeded ? 'seed' : l.empty ? 'empty' : 'live';
  const remote = { asked: false, reachable: false, forbidden: false, present: false, rev: null, rules: null, same: false, error: '' };
  if (mapped) {
    remote.asked = true;
    try {
      const rec = call({ op: 'get', key });
      remote.reachable = true;
      if (rec && rec.data && typeof rec.data === 'object') {
        remote.present = true; remote.rev = Number.isInteger(rec.data.rev) ? rec.data.rev : null; remote.rules = ruleIds(rec.data).length;
        // the seed is not a stored document: only a live store has a copy to compare
        remote.same = source === 'live' && sameStore(BR.normStore(rec.data, l.store.at), l.store);
      }
    } catch (e) { remote.forbidden = e.code === 'forbidden'; remote.error = `${e.code || 'error'}: ${String(e.message || e).slice(0, 200)}`; }
  }
  const copied = remote.present && remote.same;
  const next = !mapped ? 'This store folder is not on the path map: it stays a local file here.'
    : mode === 'cutover' ? (remote.reachable ? 'On axf-data: nothing to do.' : 'On axf-data, which cannot be reached: reads use the local read-only copy, writes wait.')
    : remote.forbidden ? `The axf-data token here has no grant on ${STORE_KEY}: its writes from here are drift lines, and a cutover waits for the grant.`
    : !remote.reachable ? 'axf-data cannot be reached: try again when it is up.'
    : source !== 'live' ? 'No live store yet (the seed answers): the first write creates it and mirrors it.'
    : !copied ? `Copy it: node apps/console-web/plugins/gate/build-rules-store.mjs copy`
    : mode === 'local' ? `Copied and equal. Next: node framework/cli/data-mode.mjs shadow ${NAMESPACE}`
    : `Mirrored and equal. Next, when the drift window is clean: node framework/cli/data-mode.mjs cutover ${NAMESPACE}`;
  return {
    $axf: STATUS_FRAME, path, key: mapped ? key : null, mapped, table: TABLE, namespace: NAMESPACE, mode, source, rev: l.store.rev, rules: l.store.rules.length, remote,
    ok: !mapped || mode === 'cutover' || source !== 'live' || copied, next,
  };
}

export function statusLines(s) {
  return [
    `build rules store: ${s.rules} rule(s), rev ${s.rev} (${s.source})`,
    `  file   ${s.path}`,
    `  key    ${s.mapped ? `${s.key} → table ${s.table}, one row per rule` : 'none (not on the path map here)'}`,
    `  mode   ${s.mode}`,
    ...(s.remote.asked ? [`  remote ${s.remote.forbidden ? `refused (${s.remote.error})` : !s.remote.reachable ? `unreachable (${s.remote.error})` : !s.remote.present ? 'no copy yet' : `${s.remote.rules} rule(s), rev ${s.remote.rev}, ${s.remote.same ? 'equal' : 'differs'}`}`] : []),
    `  ${s.next}`,
  ];
}

/** data-migrate for the namespace (plan | apply | verify), its own output and exit code. */
export function migrate(cmd, { env = process.env, args = [], stdio = 'inherit', cli = join(ROOT, 'framework/cli/data-migrate.mjs') } = {}) {
  if (!['plan', 'apply', 'verify'].includes(cmd)) throw new Error(`migrate: ${cmd} is not plan, apply or verify`);
  const r = spawnSync(process.execPath, [cli, cmd, NAMESPACE, ...args], { env, stdio, encoding: 'utf8' });
  return { code: r.status ?? 1, stdout: r.stdout || '', stderr: r.stderr || '' };
}

const USAGE = 'build-rules-store [status] [--json] | plan | copy | verify';

export function main(argv, { out = console.log, err = console.error, env = process.env } = {}) {
  const asJson = argv.includes('--json');
  const [cmd = 'status', ...rest] = argv.filter((a) => a !== '--json');
  if (cmd === 'status') {
    const s = status({ env });
    out(asJson ? JSON.stringify(s) : statusLines(s).join('\n'));
    return s.ok ? 0 : 1;
  }
  if (cmd === 'plan' || cmd === 'copy' || cmd === 'verify') return migrate(cmd === 'copy' ? 'apply' : cmd, { env, args: [...rest, ...(asJson ? ['--json'] : [])] }).code;
  err(USAGE);
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
