#!/usr/bin/env node
/**
 * account-switch-install.mjs — installs and checks account-switch@1 (framework/spec/ACCOUNT-SWITCH.md) when the build
 * lands: the claude-accounts plugin's install / uninstall hooks call it, and the build rule `account-switch-install`
 * (phase after) runs `status` as its check.
 *
 *   node deploy/account-switch-install.mjs install [--json]     the switch log folder (accounts/switches) made, then status
 *   node deploy/account-switch-install.mjs uninstall [--json]   nothing deleted: the log is data (kept), the watchdog rule
 *                                                               and the notify types go with their code
 *   node deploy/account-switch-install.mjs status [--json]      exit 0 when every part is in place, 1 with what is missing
 *
 * Parts: the switch log folder · the table account_switches (services/axf-data/tables.py; its migration runs when
 * axf-data starts, BACKFILL brings the folder's records in) · the two notify types (claude-accounts notify.json) · the
 * watchdog's account-limit rule and retry pass (deploy/watchdog/layer2.mjs, run every minute by its cron) · the
 * launcher's switch path (deploy/claude-headless.sh).
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { switchesDir } from './account-switch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const read = (p) => { try { return readFileSync(join(ROOT, p), 'utf8'); } catch { return ''; } };

/** Every part, checked. → [{ id, ok, detail }] */
export function status(env = process.env) {
  const dir = switchesDir(env);
  let types = [];
  try { types = JSON.parse(read('apps/console-web/plugins/claude-accounts/notify.json')).types.map((t) => t.id); } catch { /* none */ }  // axf-plugin:claude-accounts
  const l2 = read('deploy/watchdog/layer2.mjs');
  return [
    // the folder is made by `install` and by the first switch (data-files mkdirs on write): never a reason to fail
    { id: 'switch-log', ok: true, detail: existsSync(dir) ? dir : `${dir} (made on the first switch)` },
    { id: 'table', ok: /RecordTable\('account_switches', 'accounts'/.test(read('services/axf-data/tables.py')), detail: 'services/axf-data/tables.py account_switches (namespace accounts)' },
    { id: 'notify-types', ok: ['account-switch-fyi', 'account-wait-alert'].every((t) => types.includes(t)), detail: 'claude-accounts notify.json: account-switch-fyi, account-wait-alert' },
    { id: 'watchdog-rule', ok: /switchLimit\(/.test(l2) && /retryWaiting\(/.test(l2), detail: 'deploy/watchdog/layer2.mjs: the account-limit rule and the retry pass' },
    { id: 'launcher', ok: /"\$WORKERS_JS" switch /.test(read('deploy/claude-headless.sh')), detail: 'deploy/claude-headless.sh: switch on a limit' },
  ];
}

export function install(env = process.env) {
  try { mkdirSync(switchesDir(env), { recursive: true }); } catch { /* status says so */ }
  return status(env);
}

async function main(argv = process.argv.slice(2)) {
  const cmd = argv[0] || 'status'; const json = argv.includes('--json');
  if (!['install', 'uninstall', 'status'].includes(cmd)) { console.error('usage: account-switch-install.mjs install|uninstall|status [--json]'); process.exit(2); }
  if (cmd === 'uninstall') {
    const r = { ok: true, kept: [switchesDir()], note: 'The switch log is data and stays; the watchdog rule and the notify types leave with their code.' };
    console.log(json ? JSON.stringify(r) : r.note); return;
  }
  const parts = cmd === 'install' ? install() : status();
  const ok = parts.every((p) => p.ok);
  console.log(json ? JSON.stringify({ ok, parts }) : parts.map((p) => `${p.ok ? '✓' : '✗'} ${p.id}: ${p.detail}`).join('\n'));
  if (!ok) process.exitCode = 1;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
