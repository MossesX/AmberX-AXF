/**
 * Lifecycle hooks (plugin-lifecycle@1). The saved logins and the script live on the VPS host, not in this plugin, so
 * uninstalling leaves them there (plugin.json → lifecycle.keeps). The data folder holds only the email + plan last seen
 * per account.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const HERE = new URL('.', import.meta.url).pathname;
// account-switch@1: the switch log folder, the table, the notify types, the watchdog rule and the launcher's switch path
// (deploy/account-switch-install.mjs). A host without the deploy folder (a bare console) skips it.
const SWITCH = join(HERE, '..', '..', '..', '..', 'deploy', 'account-switch-install.mjs');
const accountSwitch = async () => (existsSync(SWITCH) ? import(SWITCH) : null);
export async function onInstall(ctx) {
  ctx.log('Claude accounts: needs the VPS host script /usr/local/bin/claude-account');
  const m = await accountSwitch();
  if (m) for (const p of m.install()) ctx.log(`account switch: ${p.ok ? 'ok' : 'MISSING'} ${p.id} (${p.detail})`);
}
export async function onUninstall(ctx) {
  ctx.log('Claude accounts removed; the saved logins stay on the VPS host in /root/.claude-accounts');
  ctx.log('Account switch: the switch log (accounts/switches) is data and stays; the watchdog rule and the notify types leave with their code.');
}
export async function checks() {
  const m = await accountSwitch();
  return [{ id: 'server', ok: existsSync(join(HERE, 'server/__init__.py')), detail: 'server/__init__.py' },
    ...(m ? m.status().map((p) => ({ id: `account-switch-${p.id}`, ok: p.ok, detail: p.detail })) : [])];
}
