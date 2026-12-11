/** Lifecycle hooks (plugin-lifecycle@1). The viewer only reads the features table; it keeps nothing but its data folder. */
import { existsSync } from 'node:fs';

export async function onInstall(ctx) { ctx.log(`ready: ${ctx.dataDir} (reads the features table, namespace features)`); }
export async function onUninstall(ctx) { ctx.log('removing the features viewer data folder; the features table is left as it is'); }
export async function checks(ctx) { return [{ id: 'data-folder', ok: existsSync(ctx.dataDir), detail: ctx.dataDir }]; }
