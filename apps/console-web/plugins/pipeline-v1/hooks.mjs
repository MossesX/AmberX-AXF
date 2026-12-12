/** Lifecycle hooks (plugin-lifecycle@1). Pipeline v1 keeps nothing of its own: every status lives in Build Studio's store, written only through its reports. */
import { existsSync } from 'node:fs';

export async function onInstall(ctx) { ctx.log('ready (off by default): Settings → Plugins → Pipeline v1'); }
export async function onUninstall(ctx) { ctx.log('nothing to remove: Build Studio keeps every status it reported'); }
export async function checks(ctx) { return [{ id: 'data-folder', ok: existsSync(ctx.dataDir), detail: ctx.dataDir }]; }
