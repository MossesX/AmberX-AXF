/** Lifecycle hooks (plugin-lifecycle@1). The only data is the approval rules draft (data-store@1, in the data folder). */
import { existsSync } from 'node:fs';

export async function onInstall(ctx) { ctx.log(`ready: ${ctx.dataDir}; the Passes button appears on the banner on the next console load`); }
export async function onUninstall(ctx) { ctx.log("removing the approval rules draft; axHub's rules and passes are not touched"); }
export async function checks(ctx) { return [{ id: 'data-folder', ok: existsSync(ctx.dataDir), detail: ctx.dataDir }]; }
